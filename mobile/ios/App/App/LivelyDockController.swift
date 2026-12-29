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

/// Let the web view receive touches everywhere outside the system tab bar.
final class LivelyDockOverlay: UIView {
    weak var tabBar: UITabBar?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let tabBar, !tabBar.isHidden, !tabBar.isDescendantHidden,
              tabBar.point(inside: convert(point, to: tabBar), with: event),
              let hit = super.hitTest(point, with: event), hit !== self else { return nil }
        return hit
    }
}

private extension UIView {
    var isDescendantHidden: Bool { isHidden || (superview?.isDescendantHidden ?? false) }
}
