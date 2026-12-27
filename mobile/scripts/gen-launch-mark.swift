// 아이폰 첫 화면의 로고(LaunchMark, #6916)를 짓는다 — gen-assets.mjs 가 부른다(맥에서 `swift gen-launch-mark.swift <imageset 폴더>`).
//  SVG 를 그대로 넣지 않는다: 자산 카탈로그가 SVG 의 색을 넓은 색 공간으로 읽어, 이어받는 덮개(LivelyLaunchCover.swift)보다
//  진하게 나왔다(시뮬레이터 실측 — 어두운 화면의 점이 #00E2A3 → #36DFA8 로 튄다). sRGB 를 새긴 PNG 는 두 화면의 색이 같다.
import CoreGraphics
import Foundation
import ImageIO

let out = URL(fileURLWithPath: CommandLine.arguments[1])
let space = CGColorSpace(name: CGColorSpace.sRGB)!
let size = 132.0, unit = size / 65.6
//  브랜드 키트 v1(#4526) — lively-symbol-color.svg · lively-symbol-dark.svg 의 값.
let looks: [(suffix: String, rgb: [CGFloat], inner: CGFloat, outer: CGFloat)] = [
    ("", [22, 199, 154], 0.2, 0.1),
    ("-dark", [54, 224, 168], 0.23, 0.11),
]
for look in looks {
    for scale in 1...3 {
        let px = Int(size) * scale
        let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        c.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        for (r, alpha) in [(32.8, look.outer), (25.07, look.inner), (13.5, 1.0)] {
            c.setFillColor(CGColor(colorSpace: space, components: look.rgb.map { $0 / 255 } + [alpha])!)
            c.fillEllipse(in: CGRect(x: size / 2 - r * unit, y: size / 2 - r * unit, width: r * unit * 2, height: r * unit * 2))
        }
        let url = out.appendingPathComponent("LaunchMark\(look.suffix)\(scale == 1 ? "" : "@\(scale)x").png")
        let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, c.makeImage()!, nil)
        guard CGImageDestinationFinalize(dest) else { fatalError("쓰지 못했다: \(url.path)") }
    }
}
