// 설치 디스크 창의 배경 — 글 한 줄. 레포에 그림 파일을 두지 않으려고 빌드할 때 그린다(tools-gen-icon.mjs 와 같은 까닭).
import AppKit
let W = 540.0, H = 340.0, out = CommandLine.arguments[1]
func draw(_ k: Double, _ path: String) {
  let r = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(W * k), pixelsHigh: Int(H * k), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  r.size = NSSize(width: W, height: H)
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: r)
  NSColor.white.setFill(); NSRect(x: 0, y: 0, width: W, height: H).fill()
  let s = NSAttributedString(string: "아이콘을 두 번 눌러 설치해 주세요", attributes: [.font: NSFont.systemFont(ofSize: 20, weight: .bold), .foregroundColor: NSColor(srgbRed: 0x15 / 255, green: 0x23 / 255, blue: 0x3B / 255, alpha: 1)])
  s.draw(at: NSPoint(x: (W - s.size().width) / 2, y: H - 66))
  try! r.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}
draw(1, out + "/background.png"); draw(2, out + "/background@2x.png")
