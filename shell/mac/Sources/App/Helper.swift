import Foundation
import ServiceManagement
import Darwin

/// Another copy on this Mac, such as a test install (server/config.ts, INSTANCE); empty for the usual copy.
/// Its app gets it from LSEnvironment in Info.plist (build.sh).
let cueInstance = ProcessInfo.processInfo.environment["CUE_INSTANCE"] ?? ""
private let instanceSuffix = cueInstance.isEmpty ? "" : ".\(cueInstance)"

/// The client's home outside Git (server/config.ts, PATHS.home).
let cueHome = ProcessInfo.processInfo.environment["CUE_HOME"]
  ?? NSHomeDirectory() + "/.cue" + (cueInstance.isEmpty ? "" : "-\(cueInstance)")

/// The job file the helper's install writes (server/supervisor.ts, `startJob`). It says what the job runs.
func jobSpecPath(_ label: String) -> String { "\(cueHome)/launchd/\(label).plist" }

/// The local helper lives with the app (docs: intent, Swift Mac shell). When the app opens, it starts the server
/// job from its job file; the server starts the runner (server/runner.ts) and, on a call, the voice job. launchd
/// restarts a job that crashes while it is loaded. When the app quits, it stops every job of this copy: server,
/// runner, voice and previews. The job files are in ~/.cue/launchd/, which launchd does not load at
/// login, so nothing runs until the app opens.
enum Helper {
  static let prefix = "com.cue\(instanceSuffix)"
  static let server = "\(prefix).server"
  static let uid = getuid()

  /// Shared with the launcher: app startup cannot adopt jobs while a dead owner's shutdown is in progress.
  /// flock releases automatically even when either process is killed; never unlink this lock file.
  static func ownershipLock() -> Int32? {
    do { try FileManager.default.createDirectory(atPath: "\(cueHome)/state", withIntermediateDirectories: true) }
    catch { return nil }
    let fd = open("\(cueHome)/state/app.lock", O_CREAT | O_RDWR, 0o600)
    guard fd >= 0 else { return nil }
    guard flock(fd, LOCK_EX) == 0 else { close(fd); return nil }
    return fd
  }

  /// At launch. A server that already runs (the app crashed, or `pnpm install-app` started it) is kept.
  static func start() -> [String] {
    guard let fd = ownershipLock() else { return ["could not lock app ownership"] }
    defer { close(fd) }
    var marker = stat()
    guard lstat("\(cueHome)/state/.cue-upgrade", &marker) != 0, errno == ENOENT else {
      return ["Could not confirm a completed Cue upgrade. Keep both copies offline and reconcile before starting Cue."]
    }
    var notes = retireLoginItems()
    // The launcher compares both values, so a reused pid is not mistaken for this app.
    let ps = Process()
    ps.executableURL = URL(fileURLWithPath: "/bin/ps")
    ps.arguments = ["-p", String(getpid()), "-o", "lstart="]
    ps.environment = ["LC_ALL": "C", "TZ": "UTC"]
    let pipe = Pipe()
    ps.standardOutput = pipe
    do {
      try ps.run()
      let start = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      ps.waitUntilExit()
      guard ps.terminationStatus == 0, !start.isEmpty else { return notes + ["could not read app start time"] }
      let state = URL(fileURLWithPath: "\(cueHome)/state", isDirectory: true)
      try FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
      let data = try JSONSerialization.data(withJSONObject: ["pid": getpid(), "start": start])
      try data.write(to: state.appendingPathComponent("app.pid"), options: .atomic)
    } catch { return notes + ["could not write app.pid: \(error)"] }
    guard FileManager.default.fileExists(atPath: jobSpecPath(server)) else {
      return notes + ["\(server): no job file; run `pnpm install-app` once"]
    }
    if loaded(server) {
      notes.append("\(server): already running")
    } else {
      launchctl(["bootstrap", "gui/\(uid)", jobSpecPath(server)])
      notes.append(waitRunning(server, seconds: 10) ? "\(server): started" : "\(server): COULD NOT START; see launchctl print gui/\(uid)/\(server)")
    }
    return notes
  }

  /// At quit (also at logout): stops this copy's jobs, the server last, and waits until they are gone.
  static func stop() -> [String] {
    guard let fd = ownershipLock() else { return ["could not lock app ownership"] }
    defer { close(fd) }
    // The server first: while it runs it can still load the runner or the voice job.
    let order = ["server", "preview.", "voice", "runner"]
    let all = jobs().sorted { a, b in
      let rank = { (l: String) in order.firstIndex { String(l.dropFirst(prefix.count + 1)).hasPrefix($0) } ?? 0 }
      return rank(a) < rank(b)
    }
    for l in all { launchctl(["bootout", "gui/\(uid)/\(l)"]) }
    // A job the server loaded while it stopped (such as the runner during a quit at start) goes too.
    let end = Date().addingTimeInterval(10)
    while case let left = jobs(), !left.isEmpty, Date() < end {
      left.forEach { launchctl(["bootout", "gui/\(uid)/\($0)"]) }
      usleep(200_000)
    }
    let left = jobs()
    if left.isEmpty { try? FileManager.default.removeItem(atPath: "\(cueHome)/state/app.pid") }
    return ["stopped: \(all.joined(separator: ", "))" + (left.isEmpty ? "" : "; STILL LOADED: \(left.joined(separator: ", "))")]
  }

  /// This copy's loaded jobs: the server, runner, voice and preview jobs under its label prefix. Another copy's
  /// labels have one more part (`com.cue.<instance>.server`), so they never match.
  static func jobs() -> [String] {
    launchctl(["list"]).out.split(separator: "\n").compactMap { line in
      guard let label = line.split(separator: "\t").last.map(String.init), label.hasPrefix(prefix + ".") else { return nil }
      let rest = label.dropFirst(prefix.count + 1)
      let ok = ["server", "runner", "voice"].contains(rest) || (rest.hasPrefix("preview.d-") && !rest.dropFirst(8).contains("."))
      return ok ? label : nil
    }
  }

  /// Before 2026-11-30 the server and runner were the app's login items (SMAppService with amc-job). `pnpm shell:mac`
  /// turns them off with the old app before it replaces it (build.sh); this is the fallback for an app updated
  /// another way. Their marker file goes too.
  static func retireLoginItems() -> [String] {
    var notes: [String] = []
    for label in [server, "\(prefix).runner"] {
      let svc = SMAppService.agent(plistName: "\(label).plist")
      if svc.status == .enabled || svc.status == .requiresApproval {
        do { try svc.unregister(); notes.append("\(label): old login item turned off") } catch {
          notes.append("\(label): could not turn off the old login item: \(error.localizedDescription)")
        }
      } else if managedByApp(label) {
        // The old bundle's plist is gone, so SMAppService no longer finds the item; stop its job instead. Its entry
        // may stay in System Settings > General > Login Items, where it can no longer start anything (no amc-job).
        launchctl(["bootout", "gui/\(uid)/\(label)"])
        notes.append("\(label): stopped the old login item's job; turn off any Amp Client entry left in System Settings > General > Login Items")
      } else { continue }
      // Unregistering stops the job; wait, so the server then starts from its job file, not as the old login item.
      let end = Date().addingTimeInterval(10)
      while managedByApp(label), Date() < end { usleep(100_000) }
    }
    try? FileManager.default.removeItem(atPath: "\(cueHome)/state/shell-login-items-off")
    return notes
  }

  static func loaded(_ label: String) -> Bool { launchctl(["print", "gui/\(uid)/\(label)"]).code == 0 }
  static func managedByApp(_ label: String) -> Bool {
    launchctl(["print", "gui/\(uid)/\(label)"]).out.contains("managed_by = com.apple.xpc.ServiceManagement")
  }
  static func running(_ label: String) -> Bool {
    // "state = running", not just a pid: a spawn attempt that launchd then refuses shows a pid briefly.
    launchctl(["print", "gui/\(uid)/\(label)"]).out.contains("\n\tstate = running")
  }
  static func waitRunning(_ label: String, seconds: Double) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while !running(label) { if Date() > end { return false }; usleep(200_000) }
    return true
  }

  @discardableResult
  static func launchctl(_ args: [String]) -> (code: Int32, out: String) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    p.arguments = args
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    do { try p.run() } catch { return (1, "\(error)") }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self))
  }
}
