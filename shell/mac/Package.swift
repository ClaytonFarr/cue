// swift-tools-version:5.9
// The thin Mac shell. Builds with the Command Line Tools alone (no Xcode): `pnpm shell:mac`.
import PackageDescription

let package = Package(
  name: "AmpClient",
  platforms: [.macOS(.v14)],
  targets: [
    // The app: window, menus, shortcut, notifications; it starts and stops the local helper.
    .executableTarget(name: "AmpClient", path: "Sources/App"),
  ]
)
