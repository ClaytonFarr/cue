// Draws the app icon (1024 px PNG): Amp's dark tile with "amp" in white, like the favicon.
//   swift make-icon.swift out.png
import AppKit

let size: CGFloat = 1024
let img = NSImage(size: NSSize(width: size, height: size))
img.lockFocus()
let inset: CGFloat = 100 // macOS icon grid: the tile leaves a margin for the shadow
let tile = NSRect(x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset)
NSColor(white: 0.08, alpha: 1).setFill()
NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185).fill()
let font = NSFont.systemFont(ofSize: 330, weight: .semibold)
let text = NSAttributedString(string: "amp", attributes: [.font: font, .foregroundColor: NSColor.white, .kern: -8])
let t = text.size()
text.draw(at: NSPoint(x: (size - t.width) / 2, y: (size - t.height) / 2 + 20))
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
