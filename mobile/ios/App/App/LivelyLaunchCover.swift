import SwiftUI
import UIKit
import Capacitor

/// 앱을 켤 때의 화면 (#6916) — 시스템 첫 화면(LaunchScreen)의 로고를 같은 자리에서 이어받아 움직이다가, 워크스페이스가 다 그려지면 열린다.
///
/// 종전엔 이미 로그인한 사람에게도 앱 자체의 로그인 화면(www/index.html)이 먼저 보이고, 그 아래에 «여는 중» 한 줄이 붙었다.
/// 이 덮개는 그 화면 · 문서 넘어가기 · 웹의 부팅을 모두 가린다.
///
/// 언제 걷을지는 여기서 정하지 않는다 — 셸(lively-shell.js)이 `LivelyLaunch.hide` 로 알린다(워크스페이스가 그려졌다 · 로그인이 필요하다 · 열지 못했다).
/// 셸이 끝내 알리지 못할 때(웹뷰가 죽었다)만 `limit` 뒤에 스스로 걷는다. 셸이 기다리는 한도(main.mjs STUCK_MS + SHOWN_MS)보다 길다.
final class LivelyLaunch: ObservableObject {
    enum Stage { case waiting, opening, done }
    static let shared = LivelyLaunch()
    static let limit: TimeInterval = 25
    @Published private(set) var stage = Stage.waiting

    private init() {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit) { [weak self] in self?.hide() }
    }

    func hide() { if stage == .waiting { stage = .opening } }
    func finish() { stage = .done }
}

/// 셸이 부르는 다리 — `LivelyLaunch.hide()`. 이미 걷었으면 아무 일도 없다.
@objc(LivelyLaunchPlugin)
public class LivelyLaunchPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivelyLaunchPlugin"
    public let jsName = "LivelyLaunch"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise)]

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async { LivelyLaunch.shared.hide(); call.resolve() }
    }
}

/// 앱 화면 전체(상단 바 · 하단 독 · 시계 줄까지)를 덮는다. 기다리는 동안의 누름은 아래 화면으로 가지 않는다.
struct LivelyLaunchCover: View {
    @ObservedObject private var launch = LivelyLaunch.shared

    var body: some View {
        if launch.stage != .done {
            LivelyLaunchSurface(opening: launch.stage == .opening)
                .ignoresSafeArea()
                .allowsHitTesting(launch.stage == .waiting)
        }
    }
}

private struct LivelyLaunchSurface: UIViewRepresentable {
    let opening: Bool

    func makeUIView(context: Context) -> LivelyLaunchView { LivelyLaunchView() }
    func updateUIView(_ view: LivelyLaunchView, context: Context) {
        if opening { view.open { LivelyLaunch.shared.finish() } }
    }
}

/// 로고(후광)의 움직임. 수치의 정본은 브랜드 키트 v1(#4526) — 100칸 기준 점 13.5 · 안쪽 후광 25.07 · 바깥 후광 32.8, 숨은 안쪽이 1.14배.
///
/// 기다리는 동안: 후광 두 겹이 숨 쉬고, 숨의 끝에서 옅은 원 하나가 바깥으로 퍼진다.
/// 열릴 때: 후광이 점으로 모였다가, 점이 창이 되어 화면 끝까지 넓어지며 아래 화면이 드러난다. 후광은 그 가장자리를 앞서간다.
/// 움직임은 전부 Core Animation 이 그린다 — 웹 화면이 뜨느라 앱이 바빠도 끊기지 않는다.
final class LivelyLaunchView: UIView {
    static let markSize: CGFloat = 132                          // LaunchScreen.storyboard 의 로고 크기와 같다
    private static let unit = markSize / 65.6
    private static let dotR = 13.5 * unit, innerR = 25.07 * unit, outerR = 32.8 * unit
    private static let breath: CFTimeInterval = 1.8             // 들이쉬고 내쉬는 한 번
    private static let gather: CFTimeInterval = 0.15, spread: CFTimeInterval = 0.62

    private let back = CALayer()
    private let wave = CAShapeLayer(), outer = CAShapeLayer(), inner = CAShapeLayer(), dot = CAShapeLayer()
    private let hole = CAShapeLayer()
    private var opening = false
    private var strength: (inner: Float, outer: Float) = (0.2, 0.1)

    override init(frame: CGRect) {
        super.init(frame: frame)
        layer.addSublayer(back)
        for (disc, r) in [(wave, Self.outerR), (outer, Self.outerR), (inner, Self.innerR), (dot, Self.dotR)] {
            disc.path = Self.circle(r)
            layer.addSublayer(disc)
        }
        wave.opacity = 0
        hole.fillRule = .evenOdd
        recolor()
        isAccessibilityElement = true
        accessibilityLabel = "라이블리를 여는 중입니다."
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// 원은 모두 자기 층의 원점이 중심이다 — 화면이 돌아가면 층의 자리만 옮기면 된다.
    private static func circle(_ r: CGFloat) -> CGPath { CGPath(ellipseIn: CGRect(x: -r, y: -r, width: r * 2, height: r * 2), transform: nil) }
    private static func window(_ r: CGFloat) -> CGPath {
        let path = CGMutablePath()
        path.addRect(CGRect(x: -4000, y: -4000, width: 8000, height: 8000))
        path.addEllipse(in: CGRect(x: -r, y: -r, width: r * 2, height: r * 2))
        return path
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        back.frame = bounds
        for item in [wave, outer, inner, dot, hole] { item.position = CGPoint(x: bounds.midX, y: bounds.midY) }
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, !opening { breathe() }
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle { recolor() }
    }

    /// 어두운 바탕에서는 밝은 민트와 조금 진한 후광(브랜드 키트 lively-symbol-dark.svg).
    private func recolor() {
        let dark = traitCollection.userInterfaceStyle == .dark
        let mint = dark ? UIColor(red: 54 / 255, green: 224 / 255, blue: 168 / 255, alpha: 1) : UIColor(red: 22 / 255, green: 199 / 255, blue: 154 / 255, alpha: 1)
        strength = dark ? (0.23, 0.11) : (0.2, 0.1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        back.backgroundColor = (UIColor(named: "LaunchBackground") ?? .systemBackground).resolvedColor(with: traitCollection).cgColor
        for disc in [wave, outer, inner, dot] { disc.fillColor = mint.cgColor }
        if !opening { inner.opacity = strength.inner; outer.opacity = strength.outer }
        CATransaction.commit()
    }

    private func breathe() {
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        let now = CACurrentMediaTime()
        let inOut = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.55, 1)
        func breath(_ disc: CAShapeLayer, _ r: CGFloat, _ grow: CGFloat, _ fade: Float, _ delay: CFTimeInterval) {
            let size = CABasicAnimation(keyPath: "path")
            size.toValue = Self.circle(r * grow)
            let alpha = CABasicAnimation(keyPath: "opacity")
            alpha.toValue = disc.opacity * fade
            for a in [size, alpha] {
                a.duration = Self.breath / 2
                a.autoreverses = true
                a.repeatCount = .infinity
                a.timingFunction = inOut
                a.beginTime = disc.convertTime(now, from: nil) + delay
                a.isRemovedOnCompletion = false
                disc.add(a, forKey: "breath-\(a.keyPath ?? "")")
            }
        }
        breath(inner, Self.innerR, 1.14, 0.85, 0)
        breath(outer, Self.outerR, 1.2, 0.8, Self.breath * 0.1)

        let size = CAKeyframeAnimation(keyPath: "path")
        size.values = [Self.circle(Self.outerR * 1.18), Self.circle(Self.outerR * 1.18), Self.circle(Self.outerR * 2.6)]
        size.keyTimes = [0, 0.42, 1]
        size.timingFunctions = [CAMediaTimingFunction(name: .linear), CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)]
        let alpha = CAKeyframeAnimation(keyPath: "opacity")
        alpha.values = [0, 0, strength.outer * 0.8, 0]
        alpha.keyTimes = [0, 0.419, 0.42, 1]
        alpha.timingFunctions = [CAMediaTimingFunction(name: .linear), CAMediaTimingFunction(name: .linear), CAMediaTimingFunction(controlPoints: 0.33, 1, 0.68, 1)]
        for a in [size, alpha] {
            a.duration = Self.breath
            a.repeatCount = .infinity
            a.isRemovedOnCompletion = false
            wave.add(a, forKey: "wave-\(a.keyPath ?? "")")
        }
    }

    /// 걷는다 — 지금 보이는 크기에서 이어 간다(숨 쉬던 도중이어도 튀지 않는다).
    func open(completion: @escaping () -> Void) {
        guard !opening else { return }
        opening = true
        accessibilityViewIsModal = false
        guard !UIAccessibility.isReduceMotionEnabled, window != nil, bounds.width > 0 else {
            UIView.animate(withDuration: 0.2, animations: { self.alpha = 0 }, completion: { _ in completion() })
            return
        }
        let far = hypot(bounds.width, bounds.height) / 2 + 4    // 창이 네 귀퉁이를 모두 벗어나는 반지름
        let total = Self.gather + Self.spread, split = Self.gather / total
        let inOut = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.55, 1), out = CAMediaTimingFunction(controlPoints: 0.5, 0, 0.2, 1)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock(completion)
        func travel(_ disc: CAShapeLayer, gathered: CGPath, end: CGPath, alphas: [Float], times: [Double]) {
            let shown = disc.presentation()
            let size = CAKeyframeAnimation(keyPath: "path")
            size.values = [shown?.path ?? disc.path ?? gathered, gathered, end]
            size.keyTimes = [0, NSNumber(value: split), 1]
            size.timingFunctions = [inOut, out]
            let alpha = CAKeyframeAnimation(keyPath: "opacity")
            alpha.values = [shown?.opacity ?? disc.opacity] + alphas
            alpha.keyTimes = ([0] + times).map { NSNumber(value: $0) }
            disc.removeAllAnimations()
            disc.path = end
            disc.opacity = alphas.last ?? 0
            for a in [size, alpha] { a.duration = total; disc.add(a, forKey: a.keyPath) }
        }
        let r = Self.dotR
        travel(dot, gathered: Self.circle(r * 0.88), end: Self.circle(far * 1.1), alphas: [1, 0, 0], times: [split + (1 - split) * 0.3, split + (1 - split) * 0.75, 1])
        travel(inner, gathered: Self.circle(r * 1.25), end: Self.circle(far * 1.45), alphas: [strength.inner * 1.3, strength.inner * 1.3], times: [split, 1])
        travel(outer, gathered: Self.circle(r * 1.55), end: Self.circle(far * 1.9), alphas: [strength.outer * 1.2, strength.outer * 1.2], times: [split, 1])
        let last = wave.presentation()?.path ?? Self.circle(Self.outerR)
        travel(wave, gathered: last, end: last, alphas: [0, 0], times: [split, 1])
        hole.path = Self.window(0.01)
        layer.mask = hole
        travel(hole, gathered: Self.window(0.01), end: Self.window(far), alphas: [1], times: [1])
        CATransaction.commit()
    }
}
