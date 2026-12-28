import UIKit
import WebKit

/// 웹 화면의 선택 탭 자리에 애플의 선택 탭을 세운다 (#6920).
///
/// 웹(web/lib/native-segment.ts)이 선택 탭마다 세로로 밀리는 빈 상자를 겹쳐 두면, WebKit 이 그 상자를 네이티브 스크롤 뷰로 만든다.
/// 상자 속의 높이가 곧 번호(code)라서 그 번호로 스크롤 뷰를 찾아 안에 UISegmentedControl 을 넣는다. 화면을 밀 때 따라 움직이고
/// 위에 뜬 창에 가려지는 일은 모두 WebKit 의 층이 한다. 고르기 · 이름 · 상태의 정본은 웹이고, 여기는 누른 번호만 돌려준다.
@available(iOS 26.0, *)
final class LivelySegments: NSObject, WKScriptMessageHandler {
    static let channel = "livelySegments"
    private static let codes = 20001...9_999_999

    private struct Item: Equatable { let title: String; let width: CGFloat; let dot: Bool }
    private struct Setup: Equatable {
        let code: Int, size: CGSize, dark: Bool, font: CGFloat, items: [Item], selected: Int, from: Int?

        init?(_ raw: [String: Any]) {
            func number(_ key: String, _ range: ClosedRange<Double>) -> CGFloat? {
                guard let value = (raw[key] as? NSNumber)?.doubleValue, value.isFinite, range.contains(value) else { return nil }
                return CGFloat(value)
            }
            guard let code = raw["code"] as? Int, LivelySegments.codes.contains(code),
                  let width = number("width", 40...2000), let height = number("height", 20...80),
                  let font = number("font", 9...30), let dark = raw["dark"] as? Bool, let selected = raw["selected"] as? Int,
                  let list = raw["items"] as? [[String: Any]], (2...8).contains(list.count), list.indices.contains(selected) else { return nil }
            let items = list.compactMap { entry -> Item? in
                guard let title = entry["title"] as? String, !title.isEmpty, title.count <= 40,
                      let width = (entry["width"] as? NSNumber)?.doubleValue, width.isFinite, (4...2000).contains(width) else { return nil }
                return Item(title: title, width: CGFloat(width), dot: entry["dot"] as? Bool == true)
            }
            guard items.count == list.count else { return nil }
            let from = raw["from"] as? Int
            self.code = code; size = CGSize(width: width, height: height); self.dark = dark; self.font = font
            self.items = items; self.selected = selected; self.from = from.flatMap { items.indices.contains($0) ? $0 : nil }
        }
    }
    private final class Slot {
        let control = LivelySegmentedControl()
        let frame: WKFrameInfo
        var setup: Setup
        init(frame: WKFrameInfo, setup: Setup) { self.frame = frame; self.setup = setup }
    }

    private weak var webView: WKWebView?
    private let acceptsURL: (URL) -> Bool
    private var slots: [Int: Slot] = [:]

    init(webView: WKWebView, acceptsURL: @escaping (URL) -> Bool) {
        self.webView = webView
        self.acceptsURL = acceptsURL
        super.init()
        webView.configuration.userContentController.add(LivelyWeakSegmentHandler(self), name: Self.channel)
    }

    deinit { webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.channel) }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.channel, let url = message.frameInfo.request.url, acceptsURL(url),
              let raw = message.body as? [String: Any], raw["version"] as? Int == 1, let code = raw["code"] as? Int else { return }
        slots = slots.filter { $0.value.control.window != nil || $0.value.control.superview == nil }
        if raw["type"] as? String == "remove" { slots.removeValue(forKey: code)?.control.removeFromSuperview(); return }
        guard raw["type"] as? String == "set", let setup = Setup(raw) else { return }
        if let slot = slots[code] {
            let before = slot.setup
            slot.setup = setup
            if slot.control.superview != nil { apply(setup, to: slot.control, before: before) }
            return
        }
        guard slots.count < 40 else { return }
        let slot = Slot(frame: message.frameInfo, setup: setup)
        slots[code] = slot
        attach(slot, attempt: 0)
    }

    /// 웹의 층은 다음 화면 갱신 때 생긴다. 1초쯤 찾아보고 없으면 웹이 그린 것을 그대로 쓰게 둔다.
    private func attach(_ slot: Slot, attempt: Int) {
        let code = slot.setup.code
        guard slots[code] === slot else { return }
        guard let scroll = scrollView(code) else {
            if attempt < 25 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in self?.attach(slot, attempt: attempt + 1) } }
            else { slots.removeValue(forKey: code) }
            return
        }
        scroll.panGestureRecognizer.isEnabled = false
        scroll.showsVerticalScrollIndicator = false
        let control = slot.control
        //  읽어 주는 이름과 상태는 웹의 단추가 이미 낸다. 같은 것을 두 번 읽지 않게 한다.
        control.accessibilityElementsHidden = true
        apply(slot.setup, to: control, before: nil)
        control.addAction(UIAction { [weak self, weak control] _ in
            guard let self, let control else { return }
            self.emit(slot, "select", index: control.selectedSegmentIndex)
        }, for: .valueChanged)
        control.onDetach = { [weak self, weak control] in
            //  웹이 층을 다시 짤 때 잠깐 떨어지기도 한다. 조금 뒤에도 돌아오지 않았으면 웹 부품으로 되돌린다.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                guard let self, let control, control.window == nil, self.slots[code] === slot else { return }
                control.removeFromSuperview()
                self.slots.removeValue(forKey: code)
                self.emit(slot, "lost")
            }
        }
        scroll.addSubview(control)
        emit(slot, "ready")
    }

    private func apply(_ setup: Setup, to control: LivelySegmentedControl, before: Setup?) {
        control.overrideUserInterfaceStyle = setup.dark ? .dark : .light
        if before?.items.map(\.title) != setup.items.map(\.title) {
            UIView.performWithoutAnimation {
                if control.numberOfSegments == setup.items.count {
                    for (i, item) in setup.items.enumerated() { control.setTitle(item.title, forSegmentAt: i) }
                } else {
                    control.removeAllSegments()
                    for (i, item) in setup.items.enumerated() { control.insertSegment(withTitle: item.title, at: i, animated: false) }
                }
            }
        }
        if before?.font != setup.font {
            control.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: setup.font, weight: .medium)], for: .normal)
            control.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: setup.font, weight: .semibold)], for: .selected)
        }
        if before?.items != setup.items || before?.size != setup.size {
            let total = max(1, setup.items.reduce(0) { $0 + $1.width })
            for (i, item) in setup.items.enumerated() { control.setWidth(item.width / total * setup.size.width, forSegmentAt: i) }
            control.frame = CGRect(origin: .zero, size: setup.size)
            control.showDots(setup.items.map(\.dot), titles: setup.items.map(\.title), widths: setup.items.map { $0.width / total * setup.size.width }, font: setup.font)
        }
        if before == nil { control.selectedSegmentIndex = setup.from ?? setup.selected }
        guard control.selectedSegmentIndex != setup.selected else { return }
        let move = { control.selectedSegmentIndex = setup.selected; control.layoutIfNeeded() }
        if before == nil {
            //  웹이 묶음을 새로 그린 경우 — 직전 자리에서 이어서 미끄러진다.
            DispatchQueue.main.async { UIView.animate(withDuration: 0.38, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0, animations: move) }
        } else {
            UIView.animate(withDuration: 0.38, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0, options: [.beginFromCurrentState, .allowUserInteraction], animations: move)
        }
    }

    private func scrollView(_ code: Int) -> UIScrollView? {
        guard let root = webView?.scrollView else { return nil }
        var rest: [UIView] = root.subviews
        while let view = rest.popLast() {
            if let scroll = view as? UIScrollView, abs(scroll.contentSize.height - CGFloat(code)) < 1 { return scroll }
            rest.append(contentsOf: view.subviews)
        }
        return nil
    }

    /// WebKit 이 고른 자리가 우리 상자면 그 안의 부품에 손가락을 넘긴다. 위에 창이 떠 있으면 WebKit 이 다른 것을 고르므로 넘어오지 않는다.
    func target(under hit: UIView?, at point: CGPoint, in view: UIView, with event: UIEvent?) -> UIView? {
        guard let hit, let slot = slots.values.first(where: { slot in slot.control.superview.map { hit === $0 || hit.isDescendant(of: $0) } == true }) else { return nil }
        return slot.control.hitTest(slot.control.convert(point, from: view), with: event)
    }

    private func emit(_ slot: Slot, _ type: String, index: Int? = nil) {
        let detail = "{code:\(slot.setup.code),type:'\(type)'" + (index.map { ",index:\($0)" } ?? "") + "}"
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('lively:native-segment',{detail:\(detail)}));0", in: slot.frame, in: .page, completionHandler: nil)
    }
}

@available(iOS 26.0, *)
final class LivelySegmentedControl: UISegmentedControl {
    var onDetach: (() -> Void)?
    private var dots: [UIView] = []

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { onDetach?() }
    }

    /// 이름 곁의 점(아직 안 적은 스크럼). 애플 부품에는 없는 표시라 위에 얹는다.
    func showDots(_ on: [Bool], titles: [String], widths: [CGFloat], font: CGFloat) {
        dots.forEach { $0.removeFromSuperview() }
        dots = []
        var x: CGFloat = 0
        for (i, width) in widths.enumerated() {
            if on[i] {
                let text = (titles[i] as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: font, weight: .semibold)]).width
                let dot = UIView(frame: CGRect(x: min(x + width - 9, x + width / 2 + text / 2 + 2), y: bounds.height / 2 - 11, width: 6, height: 6))
                dot.backgroundColor = UIColor(red: 22 / 255, green: 199 / 255, blue: 154 / 255, alpha: 1)
                dot.layer.cornerRadius = 3
                dot.isUserInteractionEnabled = false
                addSubview(dot)
                dots.append(dot)
            }
            x += width
        }
    }
}

/// 웹뷰의 손가락을 위의 부품에 넘기는 자리.
final class LivelyWebView: WKWebView {
    var retarget: ((UIView?, CGPoint, UIEvent?) -> UIView?)?
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return retarget?(hit, point, event) ?? hit
    }
}

@available(iOS 26.0, *)
private final class LivelyWeakSegmentHandler: NSObject, WKScriptMessageHandler {
    private weak var target: LivelySegments?
    init(_ target: LivelySegments) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}
