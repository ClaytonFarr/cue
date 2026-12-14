import AppKit
import Darwin

@MainActor
func chooseWorkerProject(_ window: NSWindow, preview: String) {
  func report(_ title: String, _ detail: String) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = detail
    alert.beginSheetModal(for: window)
  }
  // A helper update can change the preview before the signed shell is replaced.
  guard let url = Bundle.main.url(forResource: "WorkerSkill", withExtension: "md"),
    let bytes = try? Data(contentsOf: url), bytes == Data(preview.utf8) else {
    report("The skill has changed", "Use Copy Skill or update the Mac app before installing.")
    return
  }
  let panel = NSOpenPanel()
  panel.canChooseFiles = false
  panel.canChooseDirectories = true
  panel.prompt = "Install Skill"
  panel.message = "Choose a project folder. Cue will add .agents/skills/reporting-cue-decisions/SKILL.md without replacing existing files."
  panel.beginSheetModal(for: window) { result in
    guard result == .OK, let project = panel.url else { return }
    do {
      try installWorkerSkill(bytes, in: project)
      report("Worker skill installed", "Added to \(project.path). Review the file before sharing it with your team.")
    } catch {
      report("Could not add the skill", "Check for an existing skill, linked folders or missing write access. Cue won’t overwrite a file.")
    }
  }
}

// Keep each lookup relative to an open directory. A repository may contain links outside it.
func installWorkerSkill(_ bytes: Data, in project: URL) throws {
  let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
  var dir = open(project.path, flags)
  guard dir >= 0 else { throw CocoaError(.fileReadNoPermission) }
  defer { close(dir) }
  for name in [".agents", "skills", "reporting-cue-decisions"] {
    guard mkdirat(dir, name, 0o755) == 0 || errno == EEXIST else { throw CocoaError(.fileWriteNoPermission) }
    let child = openat(dir, name, flags)
    guard child >= 0 else { throw CocoaError(.fileWriteNoPermission) }
    close(dir)
    dir = child
  }
  let temp = UUID().uuidString
  let fd = openat(dir, temp, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o644)
  guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission) }
  defer { unlinkat(dir, temp, 0) }
  let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  try file.write(contentsOf: bytes)
  try file.close()
  guard linkat(dir, temp, dir, "SKILL.md", 0) == 0 else { throw CocoaError(.fileWriteFileExists) }
}
