import UIKit

/// UIKit tracks and draws the glass; the single web view still owns every page.
@available(iOS 26.0, *)
final class LivelyDockController: UITabBarController, UITabBarControllerDelegate {
    /// The last value is an SF Symbol, or an image in the asset catalog when Lively has its own
    /// icon for the page. "ProjectTab" is `proj` in web/lib/icon-paths.ts, the icon the pages use.
    static let pages = [
        ("home", "홈", "house.fill"),
        ("sessions", "세션", "bubble.left.and.bubble.right"),
        ("projects", "프로젝트", "ProjectTab"),
        ("sources", "자료", "folder"),
        ("search", "검색", "magnifyingglass"),
    ]
    var onSelect: ((String) -> Void)?
    private(set) var isShown = false

    init() {
        super.init(nibName: nil, bundle: nil)
        delegate = self
        viewControllers = Self.pages.map { _, title, icon in
            let page = UIViewController()
            page.view.backgroundColor = .clear
            page.view.isUserInteractionEnabled = false
            page.tabBarItem = UITabBarItem(title: title, image: UIImage(systemName: icon) ?? UIImage(named: icon), selectedImage: nil)
            return page
        }
        view.backgroundColor = .clear
        view.isHidden = true
        let mint = UIColor(red: 22.0 / 255, green: 199.0 / 255, blue: 154.0 / 255, alpha: 1)
        tabBar.tintColor = mint
        // A vertical tab bar ignores the bar's own tint and takes the controller's, which was system blue.
        view.tintColor = mint
        tabBarMinimizeBehavior = .never
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// The system slides its own bar; the overlay leaves only after that animation.
    func setShown(_ shown: Bool, animated: Bool) {
        guard shown != isShown || (!animated && view.isHidden == shown) else { return }
        isShown = shown
        if shown { view.isHidden = false }
        setTabBarHidden(!shown, animated: animated)
        guard !shown else { return }
        guard animated else { view.isHidden = true; return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            guard let self, !self.isShown else { return }
            self.view.isHidden = true
        }
    }

    func update(visible: Bool, page: String?, style: UIUserInterfaceStyle, animated: Bool = false) {
        overrideUserInterfaceStyle = style
        setShown(visible, animated: animated)
        if let page, let index = Self.pages.firstIndex(where: { $0.0 == page }) {
            if selectedViewController !== viewControllers?[index] { selectedIndex = index }
        } else {
            // UIKit 26 rejects a nil selected controller and ignores NSNotFound.
            // Match the web dock's home scope for apps without their own destination.
            if selectedIndex != 0 { selectedIndex = 0 }
        }
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        guard isShown, Self.pages.indices.contains(selectedIndex) else { return }
        onSelect?(Self.pages[selectedIndex].0)
    }
}

/// Let everything below receive touches outside the system tab bar's own controls.
final class LivelyDockOverlay: UIView {
    weak var dock: UITabBarController?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let old = TapProbe.variant == 0
        guard let tabBar = dock?.tabBar, !tabBar.isHidden, !tabBar.isDescendantHidden,
              tabBar.point(inside: convert(point, to: tabBar), with: event),
              let hit = super.hitTest(point, with: event), hit !== self, old || !isDockPage(hit) else { return nil }
        return hit
    }

    /// The dock's own page is empty, and it lies over the navigation controller. Beside the page
    /// (iPhone Duo, unfolded) the tab bar's frame spans the full height of the column while its tabs
    /// fill only the lower part, so a touch above them lands on that page: it belongs to the
    /// workspace, menu and profile buttons the navigation controller draws there (#7088).
    private func isDockPage(_ hit: UIView) -> Bool {
        guard let page = dock?.selectedViewController?.viewIfLoaded else { return false }
        return page.isDescendant(of: hit) || hit.isDescendant(of: page)
    }
}

private extension UIView {
    var isDescendantHidden: Bool { isHidden || (superview?.isDescendantHidden ?? false) }
}

/// Test branch only (#7088): records where a finger lands in the side column.
enum TapProbe {
    static let variant: Int = {
        let d = UserDefaults.standard
        if let v = ProcessInfo.processInfo.environment["LV_VARIANT"], let n = Int(v) { d.set(n, forKey: "lv.variant") }
        return d.integer(forKey: "lv.variant")
    }()
    private static let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("probe.txt")
    static func log(_ s: String) {
        let line = String(format: "%.2f ", CACurrentMediaTime()) + s + "\n"
        if let h = try? FileHandle(forWritingTo: file) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close() }
        else { try? line.write(to: file, atomically: true, encoding: .utf8) }
    }
    static func name(_ v: UIView) -> String {
        let f = v.convert(v.bounds, to: nil)
        return "\(String(describing: type(of: v)).prefix(70))[\(Int(f.minX)),\(Int(f.minY)),\(Int(f.width)),\(Int(f.height))\(v.isUserInteractionEnabled ? "" : " noUI")]"
    }
    static func chain(_ v: UIView?) -> String {
        var out: [String] = [], c = v
        while let x = c { out.append(name(x)); c = x.superview }
        return out.joined(separator: " < ")
    }
    static weak var root: UIView?
    static weak var overlay: LivelyDockOverlay?
    static weak var bar: UITabBar?
    static weak var nav: UINavigationController?
    static func tree(_ v: UIView, _ depth: Int = 0, _ max: Int = 16) -> String {
        var s = String(repeating: " ", count: depth) + name(v) + (v.isHidden ? " HIDDEN" : "") + ((v.gestureRecognizers ?? []).isEmpty ? "" : " G:" + v.gestureRecognizers!.map { String(describing: type(of: $0)) }.joined(separator: ",")) + "\n"
        if depth < max, !(String(describing: type(of: v)).hasPrefix("WK")) { for c in v.subviews { s += tree(c, depth + 1, max) } }
        return s
    }
    static func install() {
        swizzle(UIWindow.self, #selector(UIWindow.sendEvent(_:)), #selector(UIWindow.lv_sendEvent(_:)))
        swizzle(UIControl.self, #selector(UIControl.sendAction(_:to:for:)), #selector(UIControl.lv_sendAction(_:to:for:)))
        var last = ""
        Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { _ in
            guard let root, let w = root.window else { return }
            var s = "WIN \(Int(w.bounds.width))x\(Int(w.bounds.height)) bar=\(bar.map(name) ?? "-") barHidden=\(bar?.isHidden ?? false) navbar=\(nav.map { name($0.navigationBar) } ?? "-") navHidden=\(nav?.isNavigationBarHidden ?? false)"
            if w.bounds.width > w.bounds.height {
                for y in [148, 208, 260, 320, 414, 464, 514, 564, 614] {
                    let p = CGPoint(x: w.bounds.width - 48, y: CGFloat(y))
                    s += "\n  y\(y) window=\(chain(w.hitTest(p, with: nil)))\n    overlay=\(overlay.flatMap { $0.hitTest($0.convert(p, from: nil), with: nil) }.map { chain($0) } ?? "nil")"
                }
                s += "\nTREE\n" + tree(w)
            }
            if s != last { last = s; log(s) }
        }
    }
    private static func swizzle(_ c: AnyClass, _ a: Selector, _ b: Selector) {
        guard let x = class_getInstanceMethod(c, a), let y = class_getInstanceMethod(c, b) else { return }
        method_exchangeImplementations(x, y)
    }
}
extension UIWindow {
    @objc func lv_sendEvent(_ e: UIEvent) {
        if e.type == .touches { for t in e.allTouches ?? [] where t.phase != .moved && t.phase != .stationary {
            TapProbe.log("TOUCH phase=\(t.phase.rawValue) at=\(t.location(in: nil)) win=\(type(of: self)) view=\(TapProbe.chain(t.view))\n    gestures=\((t.gestureRecognizers ?? []).map { "\(type(of: $0)):\($0.state.rawValue)" }.joined(separator: ", "))")
        } }
        lv_sendEvent(e)
        if e.type == .touches { for t in e.allTouches ?? [] where t.phase == .ended || t.phase == .cancelled {
            TapProbe.log("AFTER phase=\(t.phase.rawValue) gestures=\((t.gestureRecognizers ?? []).map { "\(type(of: $0)):\($0.state.rawValue)" }.joined(separator: ", "))")
        } }
    }
}
extension UIControl {
    @objc func lv_sendAction(_ a: Selector, to t: Any?, for e: UIEvent?) {
        TapProbe.log("ACTION \(a) control=\(type(of: self)) target=\(t.map { "\(type(of: $0))" } ?? "nil")")
        lv_sendAction(a, to: t, for: e)
    }
}
