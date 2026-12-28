import UIKit
import WebKit

/// 웹 화면의 칸 바탕에 애플의 유리판(UIGlassEffect)을 깐다 (#6920).
///
/// 자리를 찾는 법은 LivelySegments 와 같다 — 웹(web/lib/native-glass.ts)이 칸 안에 속 높이가 곧 번호(code)인 빈 상자를 두고,
/// 여기서 그 번호의 스크롤 뷰를 찾아 판을 넣는다. 상자가 글과 단추 뒤에 있으므로 판은 바탕만 맡는다. 손가락은 받지 않는다.
@available(iOS 26.0, *)
final class LivelyGlass: NSObject, WKScriptMessageHandler {
    static let channel = "livelyGlass"

    private struct Setup: Equatable {
        let code: Int, frame: CGRect, radius: CGFloat, dark: Bool

        init?(_ raw: [String: Any]) {
            func number(_ key: String, _ range: ClosedRange<Double>) -> CGFloat? {
                guard let value = (raw[key] as? NSNumber)?.doubleValue, value.isFinite, range.contains(value) else { return nil }
                return CGFloat(value)
            }
            guard let code = raw["code"] as? Int, LivelyWebSlot.codes.contains(code), let padX = number("padX", 0...60), let padY = number("padY", 0...60),
                  let width = number("width", 20...2000), let height = number("height", 20...1200),
                  let radius = number("radius", 0...200), let dark = raw["dark"] as? Bool else { return nil }
            self.code = code; self.dark = dark
            frame = CGRect(x: padX, y: padY, width: width, height: height)
            self.radius = min(radius, min(width, height) / 2)
        }
    }
    private final class Plate: UIVisualEffectView {
        var onDetach: (() -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil { onDetach?() }
        }
    }
    private final class Slot {
        let plate = Plate(effect: UIGlassEffect(style: .regular))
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
        webView.configuration.userContentController.add(LivelyWeakHandler(self), name: Self.channel)
    }

    deinit { webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.channel) }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.channel, let url = message.frameInfo.request.url, acceptsURL(url),
              let raw = message.body as? [String: Any], raw["version"] as? Int == 1, let code = raw["code"] as? Int else { return }
        slots = slots.filter { $0.value.plate.window != nil || $0.value.plate.superview == nil }
        if raw["type"] as? String == "remove" { slots.removeValue(forKey: code)?.plate.removeFromSuperview(); return }
        guard raw["type"] as? String == "set", let setup = Setup(raw) else { return }
        if let slot = slots[code] {
            slot.setup = setup
            if slot.plate.superview != nil { apply(setup, to: slot.plate) }
            return
        }
        guard slots.count < 12 else { return }
        let slot = Slot(frame: message.frameInfo, setup: setup)
        slots[code] = slot
        attach(slot, attempt: 0)
    }

    /// 웹의 층은 다음 화면 갱신 때 생긴다. 1초쯤 찾아보고 없으면 웹이 그린 유리를 그대로 쓰게 둔다.
    private func attach(_ slot: Slot, attempt: Int) {
        let code = slot.setup.code
        guard slots[code] === slot else { return }
        guard let scroll = LivelyWebSlot.find(code, in: webView) else {
            if attempt < 25 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in self?.attach(slot, attempt: attempt + 1) } }
            else { slots.removeValue(forKey: code) }
            return
        }
        scroll.panGestureRecognizer.isEnabled = false
        scroll.showsVerticalScrollIndicator = false
        let plate = slot.plate
        plate.isUserInteractionEnabled = false
        plate.accessibilityElementsHidden = true
        apply(slot.setup, to: plate)
        plate.onDetach = { [weak self, weak plate] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                guard let self, let plate, plate.window == nil, self.slots[code] === slot else { return }
                plate.removeFromSuperview()
                self.slots.removeValue(forKey: code)
                self.emit(slot, "lost")
            }
        }
        scroll.addSubview(plate)
        emit(slot, "ready")
    }

    private func apply(_ setup: Setup, to plate: UIVisualEffectView) {
        UIView.performWithoutAnimation {
            plate.overrideUserInterfaceStyle = setup.dark ? .dark : .light
            plate.frame = setup.frame
            plate.cornerConfiguration = .corners(radius: .fixed(setup.radius))
        }
    }

    private func emit(_ slot: Slot, _ type: String) {
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('lively:native-glass',{detail:{code:\(slot.setup.code),type:'\(type)'}}));0", in: slot.frame, in: .page, completionHandler: nil)
    }
}

/// 웹이 만든 빈 상자를 속 높이(번호)로 찾는다.
@available(iOS 26.0, *)
enum LivelyWebSlot {
    static let codes = 20001...9_999_999
    static func find(_ code: Int, in webView: WKWebView?) -> UIScrollView? {
        guard let root = webView?.scrollView else { return nil }
        var rest: [UIView] = root.subviews
        while let view = rest.popLast() {
            if let scroll = view as? UIScrollView, abs(scroll.contentSize.height - CGFloat(code)) < 1 { return scroll }
            rest.append(contentsOf: view.subviews)
        }
        return nil
    }
}

/// 웹뷰가 통로를 쥐고 있어도 화면이 풀려나게 약하게 잇는다.
@available(iOS 26.0, *)
final class LivelyWeakHandler: NSObject, WKScriptMessageHandler {
    private weak var target: (NSObject & WKScriptMessageHandler)?
    init(_ target: NSObject & WKScriptMessageHandler) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}
