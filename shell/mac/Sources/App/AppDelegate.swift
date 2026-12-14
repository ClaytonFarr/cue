import AppKit
import Carbon.HIToolbox
import UserNotifications
import WebKit

/// The page the shell shows. The helper serves it; the shell bundles no UI (docs: the shell boundary).
let appURL = URL(string: ProcessInfo.processInfo.environment["CUE_SHELL_URL"] ?? "http://127.0.0.1:4317/")!

/// The shell's log, beside the helper's logs: ~/.cue/logs/shell.log
private let logQueue = DispatchQueue(label: "cue-shell.log")
func shellLog(_ s: String) { logQueue.sync { writeLog(s) } } // one writer: callers run on several threads
private func writeLog(_ s: String) {
  let path = "\(cueHome)/logs/shell.log"
  let line = "\(ISO8601DateFormatter().string(from: Date())) [\(getpid())] \(s)\n"
  if let h = FileHandle(forWritingAtPath: path) ?? (FileManager.default.createFile(atPath: path, contents: nil) ? FileHandle(forWritingAtPath: path) : nil) {
    h.seekToEndOfFile()
    h.write(line.data(using: .utf8)!)
    try? h.close()
  }
}

/// The page reaches the shell only through `window.cueShell` (docs: intent, the shell contract).
/// The page checks that it exists, so the same UI still works in a browser tab.
let contractJS = """
(() => {
  const post = (m) => window.webkit.messageHandlers.cueShell.postMessage(m);
  window.cueShell = Object.freeze({
    version: 6,
    platform: 'mac',
    installWorkerSkill: (preview) => post({ op: 'installWorkerSkill', preview }),
    setVoiceState: (kind, state) => post({ op: 'voiceTurn', active: kind === 'coordinator' && ['hearing', 'working', 'speaking'].includes(state) }),
    openExternal: (url) => post({ op: 'openExternal', url: String(url) }),
    openWindow: (url) => post({ op: 'openWindow', url: String(new URL(url, location.href)) }),
    notify: (n) => post({ op: 'notify', title: String(n?.title ?? ''), body: String(n?.body ?? ''), url: n?.url ? String(n.url) : '' }),
    setBadge: (text) => post({ op: 'setBadge', text: text == null ? '' : String(text) }),
  });
  // The global shortcut arrives as an event: window.addEventListener('cue-shell-shortcut', (e) => e.detail.id)
})();
"""

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler,
  UNUserNotificationCenterDelegate, NSWindowDelegate
{
  var main: NSWindow!
  var mainView: WKWebView!
  var extra: [NSWindow] = []
  let config = WKWebViewConfiguration()
  var hotKey: EventHotKeyRef?
  var retry: Timer?
  var term: DispatchSourceSignal?

  // Set early, so a click on a notification that launched the app is not lost.
  func applicationWillFinishLaunching(_ n: Notification) { UNUserNotificationCenter.current().delegate = self }

  func applicationDidFinishLaunching(_ n: Notification) {
    buildMenu()
    // `kill` and `killall` (SIGTERM) quit as Cmd+Q does, so they stop the helper too.
    // Not from a main-queue block: terminate waits for the reply on the main queue, which would then never run.
    signal(SIGTERM, SIG_IGN)
    term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
    term?.setEventHandler {
      RunLoop.main.perform { NSApp.terminate(nil) }
      CFRunLoopWakeUp(CFRunLoopGetMain())
    }
    term?.resume()
    // --no-helper: the window only, such as for a dev server (CUE_SHELL_URL); the jobs stay as they are.
    // Off the main thread: a start can take seconds; the window waits for /api/health meanwhile.
    if !CommandLine.arguments.contains("--no-helper") {
      starting = true
      DispatchQueue.global(qos: .userInitiated).async {
        Helper.start().forEach { shellLog($0) }
        DispatchQueue.main.async {
          self.starting = false
          if self.quitPending { self.stopHelperAndQuit() }
        }
      }
    }

    let ucc = WKUserContentController()
    ucc.addUserScript(WKUserScript(source: contractJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    ucc.add(self, name: "cueShell")
    config.userContentController = ucc
    config.websiteDataStore = .default()
    config.preferences.setValue(true, forKey: "developerExtrasEnabled")

    main = makeWindow(title: appName, autosave: "CueMain")
    mainView = makeWebView(config, in: main)
    main.delegate = self
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(didWake(_:)),
      name: NSWorkspace.didWakeNotification, object: nil)
    load()
    show()

    registerHotKey()
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { ok, err in
      shellLog("notifications allowed: \(ok)\(err.map { " (\($0.localizedDescription))" } ?? "")")
    }
  }

  // The helper coalesces checks across windows. Wake hidden pages without bringing them forward.
  @objc func didWake(_ n: Notification) {
    guard !quitPending else { return }
    for window in [main!] + extra {
      guard let view = window.contentView as? WKWebView, sameOrigin(view.url) else { continue }
      view.evaluateJavaScript("window.dispatchEvent(new Event('cue-wake'))")
    }
  }

  // One token per page, not per state transition. A quiet window cannot release another's turn.
  private var turns: [ObjectIdentifier: NSObjectProtocol] = [:]
  private func setTurn(_ view: WKWebView, active: Bool) {
    let id = ObjectIdentifier(view)
    if active {
      guard !quitPending, turns[id] == nil else { return }
      turns[id] = ProcessInfo.processInfo.beginActivity(options: .idleSystemSleepDisabled, reason: "Cue voice turn")
    } else if let token = turns.removeValue(forKey: id) {
      ProcessInfo.processInfo.endActivity(token)
    }
  }

  // Closing the main window hides it; the app keeps running for the shortcut and notifications.
  func windowShouldClose(_ w: NSWindow) -> Bool {
    if w === main { main.orderOut(nil); return false }
    return true
  }
  func windowWillClose(_ n: Notification) {
    guard let window = n.object as? NSWindow else { return }
    if let view = window.contentView as? WKWebView { setTurn(view, active: false) }
    extra.removeAll { $0 === window }
  }
  func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool { show(); return true }
  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

  // Quitting the app (Cmd+Q, the Dock, or a logout) stops the helper: every job of this copy, so nothing runs
  // until the app opens again. A quit during the start waits for it, so no job is left starting.
  var starting = false
  var quitPending = false
  var stopping = false
  func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply {
    quitPending = true
    if !turns.isEmpty {
      shellLog("quit: interrupted coordinator voice turns: \(turns.count)")
      for token in turns.values { ProcessInfo.processInfo.endActivity(token) }
      turns.removeAll()
    }
    if CommandLine.arguments.contains("--no-helper") { return .terminateNow }
    if !starting { stopHelperAndQuit() }
    return .terminateLater
  }
  func stopHelperAndQuit() {
    guard !stopping else { return }
    stopping = true
    shellLog("quit: stopping the helper")
    DispatchQueue.global(qos: .userInitiated).async {
      Helper.stop().forEach { shellLog($0) }
      DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: true) }
    }
  }

  func show() {
    NSApp.unhide(nil)
    main.makeKeyAndOrderFront(nil)
    NSApp.activate() // macOS 14+: cooperative activation; a key press for this app counts as the user's intent
  }

  // MARK: Window and page

  /// The window title: the app's own name, Cue, or a test copy's Cue <instance> (build.sh, CFBundleDisplayName).
  let appName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Cue"
  func makeWindow(title: String, autosave: String?) -> NSWindow {
    let w = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    w.title = title
    w.minSize = NSSize(width: 640, height: 420)
    w.isReleasedWhenClosed = false
    w.tabbingMode = .disallowed
    if let autosave, !w.setFrameUsingName(autosave) { w.center() }
    if let autosave { w.setFrameAutosaveName(autosave) }
    return w
  }

  func makeWebView(_ c: WKWebViewConfiguration, in w: NSWindow) -> WKWebView {
    let v = WKWebView(frame: w.contentView!.bounds, configuration: c)
    v.autoresizingMask = [.width, .height]
    v.navigationDelegate = self
    v.uiDelegate = self
    v.allowsBackForwardNavigationGestures = true
    v.isInspectable = true
    w.contentView = v
    return v
  }

  func load() {
    retry?.invalidate()
    mainView.load(URLRequest(url: appURL))
  }

  /// The helper is starting (or restarting): show a short note and try again each second.
  func waitForHelper(_ v: WKWebView) {
    guard v === mainView else { return }
    v.loadHTMLString(
      "<html><body style=\"font:13px -apple-system;color:#888;display:grid;place-items:center;height:90vh\">Starting Cue…</body></html>",
      baseURL: nil)
    retry?.invalidate()
    retry = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in
      var r = URLRequest(url: appURL.appendingPathComponent("api/health"))
      r.timeoutInterval = 2
      URLSession.shared.dataTask(with: r) { _, resp, _ in
        DispatchQueue.main.async {
          if (resp as? HTTPURLResponse)?.statusCode == 200 { self?.load() } else { self?.waitForHelper(v) }
        }
      }.resume()
    }
  }

  func sameOrigin(_ u: URL?) -> Bool {
    guard let u else { return false }
    return u.scheme == appURL.scheme && u.host == appURL.host && u.port == appURL.port
  }

  func openOutside(_ u: URL) {
    guard ["http", "https", "mailto"].contains(u.scheme ?? "") else { return shellLog("refused to open \(u)") }
    shellLog("open outside \(u.absoluteString)")
    NSWorkspace.shared.open(u)
  }

  // Navigation: the app's own origin stays in the app; everything else goes to the default browser.
  func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let u = a.request.url
    if sameOrigin(u) || u?.scheme == "about" || u?.scheme == "blob" || u?.scheme == "data" { return decisionHandler(.allow) }
    if let u, a.targetFrame?.isMainFrame ?? true {
      // Links and window.open go outside; anything else that would leave the app (such as a file
      // dropped outside a drop zone) is blocked.
      if a.navigationType == .linkActivated || a.targetFrame == nil { openOutside(u) } else { shellLog("blocked \(u)") }
      return decisionHandler(.cancel)
    }
    decisionHandler(.allow) // a subframe (preview frames are same origin; others are the page's choice)
  }

  // window.open and target=_blank: the app's own pages (the editor) open as an app window.
  func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
    guard let u = a.request.url else { return nil }
    if !sameOrigin(u) { openOutside(u); return nil }
    let w = makeWindow(title: appName, autosave: u.query?.contains("edit=1") == true ? "CueEditor" : nil)
    w.delegate = self
    let nv = makeWebView(c, in: w)
    extra.append(w)
    w.makeKeyAndOrderFront(nil)
    return nv
  }

  func webViewDidClose(_ v: WKWebView) { v.window?.close() }

  func webView(_ v: WKWebView, didCommit n: WKNavigation!) {
    setTurn(v, active: false)
  }

  func webView(_ v: WKWebView, didFinish n: WKNavigation!) {
    if sameOrigin(v.url) { shellLog("loaded \(v.url?.absoluteString ?? "")") }
  }

  func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
    let ns = e as NSError
    // A cancelled or interrupted load (Cmd+R mid-load, a quick swipe) is not a helper outage.
    if ns.domain == NSURLErrorDomain, ns.code == NSURLErrorCancelled { return }
    if ns.domain == WKError.errorDomain || ns.domain == "WebKitErrorDomain", ns.code == 102 { return }
    shellLog("load failed: \(e.localizedDescription)")
    waitForHelper(v)
  }
  func webViewWebContentProcessDidTerminate(_ v: WKWebView) {
    setTurn(v, active: false)
    if v === mainView { load() } else { v.reload() }
  }

  // Puck voice: the app's own page may use the microphone (macOS asks once, for the app). Other origins are denied.
  func webView(_ v: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo,
    type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void)
  {
    let ok = type == .microphone && o.protocol == appURL.scheme && o.host == appURL.host && o.port == (appURL.port ?? 0)
    shellLog("microphone for \(o.host):\(o.port): \(ok ? "granted" : "denied")")
    decisionHandler(ok ? .grant : .deny)
  }

  // File inputs, alert and confirm need the app's help in a WKWebView.
  func webView(_ v: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    panel.canChooseDirectories = p.allowsDirectories
    panel.beginSheetModal(for: v.window!) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
  func webView(_ v: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert()
    a.messageText = m
    a.beginSheetModal(for: v.window!) { _ in completionHandler() }
  }
  func webView(_ v: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert()
    a.messageText = m
    a.addButton(withTitle: "OK")
    a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: v.window!) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  // MARK: The contract

  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    let o = m.frameInfo.securityOrigin
    guard m.frameInfo.isMainFrame, o.protocol == appURL.scheme, o.host == appURL.host, o.port == (appURL.port ?? 0),
      let b = m.body as? [String: Any], let op = b["op"] as? String else { return }
    switch op {
    case "installWorkerSkill":
      guard let window = m.webView?.window, window.attachedSheet == nil,
        let preview = b["preview"] as? String else { return }
      chooseWorkerProject(window, preview: preview)
    case "voiceTurn":
      guard let view = m.webView, view === mainView || extra.contains(where: { $0.contentView === view }),
        let active = b["active"] as? Bool else { return }
      setTurn(view, active: active)
    case "openExternal":
      if let s = b["url"] as? String, let u = URL(string: s) { openOutside(u) }
    case "openWindow":
      if let s = b["url"] as? String, let u = URL(string: s), sameOrigin(u) {
        let w = makeWindow(title: appName, autosave: nil)
        w.delegate = self
        makeWebView(config, in: w).load(URLRequest(url: u))
        extra.append(w)
        w.makeKeyAndOrderFront(nil)
      }
    case "notify":
      let content = UNMutableNotificationContent()
      content.title = b["title"] as? String ?? ""
      content.body = b["body"] as? String ?? ""
      if let u = b["url"] as? String, !u.isEmpty { content.userInfo = ["url": u] }
      UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { e in
        shellLog(e.map { "notify failed: \($0.localizedDescription)" } ?? "notified: \(content.title)")
      }
    case "setBadge":
      let t = b["text"] as? String ?? ""
      NSApp.dockTile.badgeLabel = t.isEmpty ? nil : t
    default:
      shellLog("unknown op \(op)")
    }
  }

  // Show banners while the app is in front too; a click brings the window back and opens the URL.
  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler h: @escaping (UNNotificationPresentationOptions) -> Void) {
    h([.banner, .sound])
  }
  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler h: @escaping () -> Void) {
    DispatchQueue.main.async {
      self.show()
      if let s = r.notification.request.content.userInfo["url"] as? String, let u = URL(string: s, relativeTo: appURL), self.sameOrigin(u.absoluteURL) {
        self.mainView.load(URLRequest(url: u.absoluteURL))
      }
      h()
    }
  }

  // MARK: Global shortcut

  /// Ctrl+Option+Cmd+A from any app: show the window, or hide the app when it is already in front.
  /// The page also gets an `cue-shell-shortcut` event, for later shortcuts such as dictation.
  func registerHotKey() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, ctx in
      // Carbon delivers hot keys on the main thread; act now, inside the key event, so macOS lets the app activate.
      Unmanaged<AppDelegate>.fromOpaque(ctx!).takeUnretainedValue().toggle()
      return noErr
    }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
    let id = EventHotKeyID(signature: OSType(0x4355_4553), id: 1) // "CUES"
    let s = RegisterEventHotKey(UInt32(kVK_ANSI_A), UInt32(cmdKey | optionKey | controlKey), id, GetApplicationEventTarget(), 0, &hotKey)
    shellLog(s == noErr ? "shortcut ready: Ctrl+Opt+Cmd+A" : "shortcut failed: \(s)")
  }

  func toggle() {
    shellLog("shortcut")
    if NSApp.isActive, main.isVisible, main.isKeyWindow { NSApp.hide(nil) } else { show() }
    mainView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('cue-shell-shortcut', { detail: { id: 'toggle' } }))")
  }

  // MARK: Menus

  /// AppKit sends Cmd+C, V, X, A and Z to the web view through these items, so they must exist.
  func buildMenu() {
    let bar = NSMenu()
    func menu(_ title: String, _ items: [NSMenuItem]) {
      let top = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      let m = NSMenu(title: title)
      items.forEach { m.addItem($0) }
      top.submenu = m
      bar.addItem(top)
    }
    func item(_ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
      i.keyEquivalentModifierMask = mods
      return i
    }
    let name = "Cue"
    menu(name, [
      item("About \(name)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
      .separator(),
      item("Settings…", #selector(openSettings), ","),
      .separator(),
      item("Hide \(name)", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
      .separator(),
      item("Quit \(name)", #selector(NSApplication.terminate(_:)), "q"),
    ])
    menu("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]),
      item("Delete", #selector(NSText.delete(_:)), ""),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    menu("View", [
      item("Back", #selector(WKWebView.goBack(_:)), "["),
      item("Forward", #selector(WKWebView.goForward(_:)), "]"),
      item("Reload", #selector(reloadPage), "r"),
      .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    let windowMenu = NSMenu(title: "Window")
    [
      item("Show Main Window", #selector(showMain), "0"),
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Zoom", #selector(NSWindow.performZoom(_:)), ""),
      item("Close", #selector(NSWindow.performClose(_:)), "w"),
    ].forEach { windowMenu.addItem($0) }
    let w = NSMenuItem(title: "Window", action: nil, keyEquivalent: "")
    w.submenu = windowMenu
    bar.addItem(w)
    NSApp.mainMenu = bar
    NSApp.windowsMenu = windowMenu
  }

  @objc func reloadPage() { (NSApp.keyWindow?.contentView as? WKWebView ?? mainView).reload() }
  @objc func showMain() { show() }
  /// Cmd+, : the page opens Settings (App.svelte). It also handles the key itself, so this only fires when the page lets it through.
  @objc func openSettings() {
    show()
    mainView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('cue-shell-shortcut', { detail: { id: 'settings' } }))")
  }
}
