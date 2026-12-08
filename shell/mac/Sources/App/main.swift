import AppKit

//   AmpClient            the app (window, menus, shortcut, notifications). It starts the helper when it opens
//                        and stops it when it quits (Helper.swift).
//   AmpClient --status   prints each job of this copy: running, loaded, or not loaded
let args = CommandLine.arguments
if args.contains("--status") {
  for l in ["server", "runner", "voice"].map({ "\(Helper.prefix).\($0)" }) {
    print("\(l): \(Helper.running(l) ? "running" : Helper.loaded(l) ? "loaded, not running" : "not loaded")")
  }
  exit(0)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
