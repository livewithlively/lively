// 아이폰 첫 화면의 로고를 짓는다(#6916) — gen-assets.mjs 가 부른다(맥에서 `swift gen-launch-mark.swift <mobile 폴더>`).
//  원본은 브랜드 키트 v1(#4526)의 02-logo/lively-logo-signature-{color,dark}.svg 를 옮긴 assets/launch-logo(-dark).svg 다.
//   · LaunchMark    — 글자와 점. 시스템 첫 화면(LaunchScreen.storyboard)이 쓴다.
//   · LaunchLetters — 같은 그림에서 점만 뺀 것. 덮개(LivelyLaunchCover.swift)가 이 위에 움직이는 점을 그린다.
//  SVG 를 그대로 넣지 않는다: 자산 카탈로그가 SVG 의 색을 넓은 색 공간으로 읽어, 이어받는 덮개보다 진하게 나왔다
//  (시뮬레이터 실측 — 어두운 화면의 점이 #00E2A3 → #36DFA8 로 튄다). sRGB 를 새긴 PNG 는 두 화면의 색이 같다.
import AppKit

let root = URL(fileURLWithPath: CommandLine.arguments[1])
let size = CGSize(width: 168, height: 46)

func write(_ svg: String, _ url: URL, _ scale: Int) {
    let logo = NSImage(data: Data(svg.utf8))!
    let c = CGContext(data: nil, width: Int(size.width) * scale, height: Int(size.height) * scale, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: false)
    let h = size.width * logo.size.height / logo.size.width
    logo.draw(in: CGRect(x: 0, y: (size.height - h) / 2, width: size.width, height: h))
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, c.makeImage()!, nil)
    guard CGImageDestinationFinalize(dest) else { fatalError("쓰지 못했다: \(url.path)") }
}

for suffix in ["", "-dark"] {
    let svg = try! String(contentsOf: root.appendingPathComponent("assets/launch-logo\(suffix).svg"), encoding: .utf8)
    let dot = svg.range(of: "<g transform=")!                  // 점과 후광 묶음 — 글자 묶음 뒤에 온다
    let letters = String(svg[..<dot.lowerBound]) + "</svg>"
    for (name, art) in [("LaunchMark", svg), ("LaunchLetters", letters)] {
        for scale in 1...3 {
            write(art, root.appendingPathComponent("ios/App/App/Assets.xcassets/\(name).imageset/\(name)\(suffix)\(scale == 1 ? "" : "@\(scale)x").png"), scale)
        }
    }
}
