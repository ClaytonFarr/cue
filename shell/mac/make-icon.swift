// Draws the app icon (1024 px PNG): Cue's mark, the Talk waveform from Home's rail icon, as five white bars on a dark
// tile, like the favicon (ui/public/favicon.svg; the large drawing is the same bars on a 64-unit grid).
//   swift make-icon.swift out.png
import AppKit

let size: CGFloat = 1024
let img = NSImage(size: NSSize(width: size, height: size))
img.lockFocus()
let inset: CGFloat = 100 // macOS icon grid: the tile leaves a margin for the shadow
let tile = NSRect(x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset)
NSColor(white: 0.08, alpha: 1).setFill()
NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185).fill()
// Bars on the tile's 64-unit grid: left edge, bottom, height; 5.5 wide with round ends.
let unit = tile.width / 64
NSColor.white.setFill()
for (x, y, h) in [(10.25, 24.75, 14.5), (19.75, 18.25, 27.5), (29.25, 11.25, 41.5), (38.75, 18.25, 27.5), (48.25, 24.75, 14.5)] as [(CGFloat, CGFloat, CGFloat)] {
  let bar = NSRect(x: tile.minX + x * unit, y: tile.minY + y * unit, width: 5.5 * unit, height: h * unit)
  NSBezierPath(roundedRect: bar, xRadius: 2.75 * unit, yRadius: 2.75 * unit).fill()
}
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
