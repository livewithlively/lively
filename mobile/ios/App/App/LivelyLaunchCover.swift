import SwiftUI
import UIKit
import Capacitor

/// 앱을 켤 때의 화면 (#6916) — 시스템 첫 화면(LaunchScreen)의 글자 로고를 같은 자리에서 이어받는다. 기다리는 동안 로고 끝의 점에서
/// 옅은 원이 번져 나가고, 볼 화면이 서면 로고가 옅어진 뒤 그 화면이 드러난다. 로고는 자리를 옮기지 않는다.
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

/// 글자 로고와 그 끝의 점(후광). 모양의 정본은 브랜드 키트 v1(#4526)의 가로 로고다 — 그림은 scripts/gen-launch-mark.swift 가 짓고 점만 여기서 그린다.
///
/// 기다리는 동안: 후광 두 겹이 점에서 번져 나가며 옅어지기를 되풀이한다. 가만히 선 로고가 그 움직임의 한 순간이라, 첫 화면에서 튀지 않고 이어진다.
/// 걷을 때: 로고가 먼저 옅어지고 바탕이 뒤따른다. 시작 화면의 로고는 자리가 조금 달라, 함께 옅어지면 로고가 둘로 비친다.
/// 움직임은 전부 Core Animation 이 그린다 — 웹 화면이 뜨느라 앱이 바빠도 끊기지 않는다.
final class LivelyLaunchView: UIView {
    static let logoSize = CGSize(width: 168, height: 46)        // LaunchScreen.storyboard · www/index.html 의 로고 크기와 같다
    private static let unit: CGFloat = 26.5185 * 168 / 7807.9    // 점은 100칸 그림이고, 로고 그림 안에서 이 배율로 놓인다
    private static let dotOffset = CGPoint(x: 63.99, y: -2.85)   // 로고 한가운데에서 점의 중심까지
    private static let core: CGFloat = 13.5, reach: CGFloat = 46 // 점의 반지름 · 원이 번져 나가 사라지는 반지름(100칸 그림의 칸)
    private static let ripple: CFTimeInterval = 2.2              // 한 번 번지는 시간. www/index.html 의 --ripple 과 같다

    private let back = UIView(), logo = UIView()
    private let letters = UIImageView(image: UIImage(named: "LaunchLetters"))
    private let mark = CALayer()
    private let dot = CAShapeLayer()
    private let halos: [(disc: CAShapeLayer, radius: CGFloat)] = [(CAShapeLayer(), 32.8), (CAShapeLayer(), 25.07)]
    private var opening = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        letters.contentMode = .center
        addSubview(back)
        addSubview(logo)
        logo.addSubview(letters)
        for (disc, r) in halos + [(dot, Self.core)] {
            disc.path = CGPath(ellipseIn: CGRect(x: -r, y: -r, width: r * 2, height: r * 2), transform: nil)
            mark.addSublayer(disc)
        }
        mark.transform = CATransform3DMakeScale(Self.unit, Self.unit, 1)
        logo.layer.addSublayer(mark)
        recolor()
        isAccessibilityElement = true
        accessibilityLabel = "라이블리를 여는 중입니다."
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        back.frame = bounds
        logo.frame = bounds
        letters.bounds = CGRect(origin: .zero, size: Self.logoSize)
        letters.center = CGPoint(x: bounds.midX, y: bounds.midY)
        still { mark.position = CGPoint(x: bounds.midX + Self.dotOffset.x, y: bounds.midY + Self.dotOffset.y) }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { return }
        for disc in halos.map(\.disc) + [dot] { disc.contentsScale = traitCollection.displayScale }
        spread()
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        guard previous?.userInterfaceStyle != traitCollection.userInterfaceStyle else { return }
        recolor()
        if window != nil { spread() }
    }

    private func still(_ change: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        change()
        CATransaction.commit()
    }

    /// 어두운 바탕에서는 밝은 민트와 조금 진한 후광(assets/launch-logo-dark.svg).
    private func recolor() {
        let dark = traitCollection.userInterfaceStyle == .dark
        let mint = dark ? UIColor(red: 54 / 255, green: 224 / 255, blue: 168 / 255, alpha: 1) : UIColor(red: 22 / 255, green: 199 / 255, blue: 154 / 255, alpha: 1)
        back.backgroundColor = UIColor(named: "LaunchBackground") ?? .systemBackground
        still {
            for disc in halos.map(\.disc) + [dot] { disc.fillColor = mint.cgColor }
            halos[0].disc.opacity = dark ? 0.11 : 0.1
            halos[1].disc.opacity = dark ? 0.23 : 0.2
        }
    }

    /// 두 원이 점의 크기에서 시작해 reach 까지 커지며 옅어진다. 가만히 선 로고의 크기와 진하기를 지나는 순간부터 시작한다.
    ///  크기는 1-(1-t)², 진하기는 (1-t)³ 으로 변한다 — 아래 두 곡선이 정확히 그 식이다.
    private func spread() {
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        for (disc, radius) in halos {
            let left = ((Self.reach - radius) / (Self.reach - Self.core)).squareRoot()   // 그 순간에 남은 몫(1 → 0)
            let size = CABasicAnimation(keyPath: "transform.scale")
            size.fromValue = Self.core / radius
            size.toValue = Self.reach / radius
            size.timingFunction = CAMediaTimingFunction(controlPoints: 1 / 3, 2 / 3, 2 / 3, 1)
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = CGFloat(disc.opacity) / (left * left * left)
            fade.toValue = 0
            fade.timingFunction = CAMediaTimingFunction(controlPoints: 1 / 3, 1, 2 / 3, 1)
            let wave = CAAnimationGroup()
            wave.animations = [size, fade]
            for item in [size, fade, wave] { item.duration = Self.ripple }
            wave.repeatCount = .infinity
            wave.beginTime = disc.convertTime(CACurrentMediaTime(), from: nil) - Double(1 - left) * Self.ripple
            wave.isRemovedOnCompletion = false                  // 앱이 뒤로 갔다 와도 이어진다
            disc.add(wave, forKey: "spread")
        }
    }

    /// 걷는다 — 원은 번지던 그대로 로고와 함께 옅어진다.
    func open(completion: @escaping () -> Void) {
        guard !opening else { return }
        opening = true
        accessibilityViewIsModal = false
        UIView.animate(withDuration: 0.22, delay: 0, options: .curveEaseInOut, animations: { self.logo.alpha = 0 })
        UIView.animate(withDuration: 0.3, delay: 0.18, options: .curveEaseInOut, animations: { self.back.alpha = 0 }, completion: { _ in completion() })
    }
}
