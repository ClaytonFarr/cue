// swift-tools-version:5.9
// The thin Mac shell. Builds with the Command Line Tools alone (no Xcode): `pnpm shell:mac`.
import PackageDescription

let package = Package(
  name: "Cue",
  platforms: [.macOS(.v14)],
  targets: [
    // The app: window, menus, shortcut, notifications; it starts and stops the local helper.
    .executableTarget(name: "Cue", path: "Sources/App"),
  ]
)
