import SwiftUI
import UIKit
import Capacitor

/// 앱을 켤 때의 화면 (#6916) — 시스템 첫 화면(LaunchScreen)의 글자 로고를 같은 자리에서 이어받는다. 로고 끝의 점이 숨 쉬다가,
/// 워크스페이스가 다 그려지면 그 점이 홈의 보내기 단추로 날아가 앉으며 화면이 드러난다. 로그인 화면으로 열릴 때는 로고가 그 화면의 로고 자리로 옮겨 간다.
///
/// 종전엔 이미 로그인한 사람에게도 앱 자체의 로그인 화면(www/index.html)이 먼저 보이고, 그 아래에 «여는 중» 한 줄이 붙었다.
/// 이 덮개는 그 화면 · 문서 넘어가기 · 웹의 부팅을 모두 가린다.
///
/// 언제 걷을지, 무엇이 어디로 갈지는 여기서 정하지 않는다 — 셸(lively-shell.js)이 `LivelyLaunch.hide` 로 알린다(워크스페이스가 그려졌다 · 로그인이 필요하다 · 열지 못했다).
/// 셸이 끝내 알리지 못할 때(웹뷰가 죽었다)만 `limit` 뒤에 스스로 걷는다. 셸이 기다리는 한도(main.mjs STUCK_MS + SHOWN_MS)보다 길다.
final class LivelyLaunch: ObservableObject {
    enum Stage { case waiting, opening, done }
    static let shared = LivelyLaunch()
    static let limit: TimeInterval = 25
    @Published private(set) var stage = Stage.waiting
    /// 아래 화면에 있는 같은 그림의 자리(창 좌표). 점이나 로고가 그리로 옮겨 간다. 없으면 제자리에서 옅어진다.
    enum Seat { case dot(CGRect), logo(CGRect) }
    private(set) var seat: Seat?
    private var landed = false, waiters: [() -> Void] = []

    private init() {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit) { [weak self] in self?.hide() }
    }

    /// `then` 은 자리에 앉은 순간(자리가 없으면 옅어지기 시작할 때) 부른다 — 웹이 가려 둔 제 그림을 그때 다시 보인다.
    func hide(seat: Seat? = nil, then: @escaping () -> Void = {}) {
        if landed { then(); return }
        waiters.append(then)
        if stage == .waiting { self.seat = seat; stage = .opening }
    }
    func land() {
        landed = true
        let all = waiters
        waiters = []
        all.forEach { $0() }
    }
    func finish() { stage = .done }
}

/// 셸이 부르는 다리 — `LivelyLaunch.hide({ kind: "dot" | "logo", x, y, width, height })`. 자리는 웹 화면의 좌표이고 생략할 수 있다. 이미 걷었으면 아무 일도 없다.
@objc(LivelyLaunchPlugin)
public class LivelyLaunchPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivelyLaunchPlugin"
    public let jsName = "LivelyLaunch"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
    ]

    /// 아직 덮고 있나 — 이미 걷힌 뒤라면 셸이 제 그림을 숨기지 않는다(숨겼다 보이면 깜박인다).
    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["covered": LivelyLaunch.shared.stage == .waiting]) }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async { LivelyLaunch.shared.hide(seat: self.seat(call)) { call.resolve() } }
    }

    private func seat(_ call: CAPPluginCall) -> LivelyLaunch.Seat? {
        guard let web = bridge?.webView, web.window != nil,
              let x = call.getDouble("x"), let y = call.getDouble("y"),
              let width = call.getDouble("width"), let height = call.getDouble("height"), width > 0, height > 0 else { return nil }
        let inset = web.scrollView.adjustedContentInset        // 웹의 (0, 0) 은 이만큼 안쪽에서 시작한다
        let place = web.convert(CGRect(x: x + inset.left, y: y + inset.top, width: width, height: height), to: nil)
        return call.getString("kind") == "logo" ? .logo(place) : .dot(place)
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
        guard opening else { return }
        let launch = LivelyLaunch.shared
        view.open(seat: launch.seat, landed: { launch.land() }, completion: { launch.finish() })
    }
}

/// 글자 로고와 그 끝의 점(후광). 모양의 정본은 브랜드 키트 v1(#4526)의 가로 로고다 — 그림은 scripts/gen-launch-mark.swift 가 짓고 점만 여기서 그린다.
///
/// 기다리는 동안: 후광 두 겹이 숨 쉰다. 글자와 점은 서 있다.
/// 홈으로 걷을 때: 글자와 바탕이 옅어지고, 점은 보내기 단추의 점 자리로 옮겨 가 그 크기가 된다. 앉으면 후광이 한 번 번지고 웹의 점이 이어받는다.
/// 로그인 화면으로 걷을 때: 바탕이 옅어지며 글과 단추가 나타나고, 로고는 그 화면(www/index.html)의 로고 자리로 옮겨 간다.
/// 자리가 없으면(세션 화면 등) 통째로 옅어진다.
/// 움직임은 전부 Core Animation 이 그린다 — 웹 화면이 뜨느라 앱이 바빠도 끊기지 않는다.
final class LivelyLaunchView: UIView {
    static let logoSize = CGSize(width: 168, height: 46)        // LaunchScreen.storyboard · www/index.html 의 로고 크기와 같다
    private static let unit: CGFloat = 26.5185 * 168 / 7807.9    // 점은 100칸 그림이고, 로고 그림 안에서 이 배율로 놓인다
    private static let seatUnits: CGFloat = 65.6                 // 웹의 점 그림(viewBox 17.2 17.2 65.6 65.6)의 폭
    private static let dotOffset = CGPoint(x: 63.99, y: -2.85)   // 로고 한가운데에서 점의 중심까지
    private static let breath: CFTimeInterval = 2.0             // 들이쉬고 내쉬는 한 번
    private static let flight: CFTimeInterval = 0.62, settle: CFTimeInterval = 0.42

    private let back = UIView()
    private let letters = UIImageView(image: UIImage(named: "LaunchLetters"))
    private let mark = CALayer()
    private let outer = CAShapeLayer(), inner = CAShapeLayer(), dot = CAShapeLayer()
    private var opening = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        letters.contentMode = .center
        addSubview(back)
        addSubview(letters)
        for (disc, r) in [(outer, 32.8), (inner, 25.07), (dot, 13.5)] as [(CAShapeLayer, CGFloat)] {
            disc.path = CGPath(ellipseIn: CGRect(x: -r, y: -r, width: r * 2, height: r * 2), transform: nil)
            mark.addSublayer(disc)
        }
        //  세 축을 같은 배율로 — «transform.scale» 을 읽으면 세 축의 평균이 나온다. z 만 1 이면 날아가기 시작할 때 점이 커진다.
        mark.transform = CATransform3DMakeScale(Self.unit, Self.unit, Self.unit)
        layer.addSublayer(mark)
        recolor()
        isAccessibilityElement = true
        accessibilityLabel = "라이블리를 여는 중입니다."
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        back.frame = bounds
        letters.bounds = CGRect(origin: .zero, size: Self.logoSize)
        guard !opening else { return }                          // 옮겨 가는 중에는 갈 자리가 정해져 있다
        letters.center = CGPoint(x: bounds.midX, y: bounds.midY)
        still { mark.position = CGPoint(x: bounds.midX + Self.dotOffset.x, y: bounds.midY + Self.dotOffset.y) }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { return }
        for disc in [outer, inner, dot] { disc.contentsScale = traitCollection.displayScale }
        if !opening { breathe() }
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle { recolor() }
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
            for disc in [outer, inner, dot] { disc.fillColor = mint.cgColor }
            inner.opacity = dark ? 0.23 : 0.2
            outer.opacity = dark ? 0.11 : 0.1
        }
    }

    private func breathe() {
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        for (disc, grow, late) in [(inner, 1.16, 0), (outer, 1.34, 0.1)] as [(CAShapeLayer, CGFloat, Double)] {
            let size = CABasicAnimation(keyPath: "transform.scale")
            size.fromValue = 1
            size.toValue = grow
            size.duration = Self.breath / 2
            size.autoreverses = true
            size.repeatCount = .infinity
            size.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.55, 1)
            size.beginTime = disc.convertTime(CACurrentMediaTime(), from: nil) + late * Self.breath
            size.isRemovedOnCompletion = false
            disc.add(size, forKey: "breath")
        }
    }

    /// 지금 보이는 값에서 to 까지 — 시작을 늦춰도 그동안 제 모습을 지킨다.
    private func move(_ item: CALayer, _ key: String, to: CGFloat, over duration: CFTimeInterval, after delay: CFTimeInterval = 0, _ curve: CAMediaTimingFunction) {
        let a = CABasicAnimation(keyPath: key)
        a.fromValue = (item.presentation() ?? item).value(forKeyPath: key)
        a.toValue = to
        a.duration = duration
        a.beginTime = item.convertTime(CACurrentMediaTime(), from: nil) + delay
        a.fillMode = .backwards
        a.timingFunction = curve
        item.setValue(to, forKeyPath: key)
        item.add(a, forKey: "open-\(key)")
    }

    /// 걷는다 — 지금 보이는 크기에서 이어 간다(숨 쉬던 도중이어도 튀지 않는다).
    func open(seat: LivelyLaunch.Seat?, landed: @escaping () -> Void, completion: @escaping () -> Void) {
        guard !opening else { return }
        opening = true
        accessibilityViewIsModal = false
        guard let seat, window != nil, !UIAccessibility.isReduceMotionEnabled else {
            landed()
            UIView.animate(withDuration: 0.3, delay: 0, options: .curveEaseInOut, animations: { self.alpha = 0 }, completion: { _ in completion() })
            return
        }
        let out = CAMediaTimingFunction(controlPoints: 0.33, 1, 0.68, 1), inOut = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.55, 1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in
            landed()
            guard let self else { completion(); return }
            if case .dot = seat { self.touchDown(completion) } else {
                UIView.animate(withDuration: 0.12, animations: { self.alpha = 0 }, completion: { _ in completion() })
            }
        }
        move(back.layer, "opacity", to: 0, over: 0.32, after: 0.08, inOut)
        for disc in [inner, outer] {
            move(disc, "transform.scale", to: 1, over: 0.25, out)
            disc.removeAnimation(forKey: "breath")
        }
        let up = CAMediaTimingFunction(controlPoints: 0.35, 0, 0.1, 1)
        switch seat {
        case .dot(let place):
            let end = convert(place, from: nil)
            move(letters.layer, "opacity", to: 0, over: 0.18, out)
            //  가로보다 세로가 먼저 움직여 곧은 선이 아니라 살짝 휜 길로 간다.
            let across = CAMediaTimingFunction(controlPoints: 0.55, 0, 0.1, 1)
            move(mark, "position.y", to: end.midY, over: Self.flight, up)
            move(mark, "position.x", to: end.midX, over: Self.flight, across)
            move(mark, "transform.scale", to: end.width / Self.seatUnits, over: Self.flight, across)
        case .logo(let place):
            let end = convert(place, from: nil)
            for (item, dx, dy) in [(letters.layer, 0, 0), (mark, Self.dotOffset.x, Self.dotOffset.y)] as [(CALayer, CGFloat, CGFloat)] {
                move(item, "position.x", to: end.midX + dx, over: Self.flight, up)
                move(item, "position.y", to: end.midY + dy, over: Self.flight, up)
            }
        }
        CATransaction.commit()
    }

    /// 앉은 뒤 — 후광이 한 번 번지며 사라지고, 그 아래에서 웹의 점이 이어받는다.
    private func touchDown(_ completion: @escaping () -> Void) {
        let out = CAMediaTimingFunction(controlPoints: 0.33, 1, 0.68, 1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock(completion)
        move(outer, "transform.scale", to: 1.7, over: Self.settle, out)
        move(inner, "transform.scale", to: 1.35, over: Self.settle, out)
        move(mark, "opacity", to: 0, over: Self.settle, CAMediaTimingFunction(name: .easeIn))
        CATransaction.commit()
    }
}
