import UIKit
import WebKit

/// UIKit renders and tracks the glass itself. The five controllers only supply tab
/// items. The workspace keeps its single web view and its existing navigation stack.
@available(iOS 26.0, *)
final class LivelyDockController: UITabBarController, UITabBarControllerDelegate, WKScriptMessageHandler {
    private static let channel = "livelyPhoneDock"
    private static let pages = [
        ("home", "홈", "house.fill"),
        ("sessions", "세션", "bubble.left.and.bubble.right"),
        ("projects", "프로젝트", "scope"),
        ("sources", "자료", "folder"),
        ("wiki", "위키", "book"),
    ]

    private weak var webView: WKWebView?
    private var urlObservation: NSKeyValueObservation?
    private let acceptsURL: (URL) -> Bool

    init(webView: WKWebView, acceptsURL: @escaping (URL) -> Bool) {
        self.webView = webView
        self.acceptsURL = acceptsURL
        super.init(nibName: nil, bundle: nil)
        delegate = self
        viewControllers = Self.pages.map { _, title, symbol in
            let page = UIViewController()
            page.view.backgroundColor = .clear
            page.view.isUserInteractionEnabled = false
            page.tabBarItem = UITabBarItem(title: title, image: UIImage(systemName: symbol), selectedImage: nil)
            return page
        }
        view.backgroundColor = .clear
        view.isHidden = true
        tabBar.tintColor = UIColor(red: 22.0 / 255, green: 199.0 / 255, blue: 154.0 / 255, alpha: 1)
        tabBarMinimizeBehavior = .never
        webView.configuration.userContentController.add(WeakDockMessageHandler(dock: self), name: Self.channel)
        urlObservation = webView.observe(\.url, options: [.old, .new]) { [weak self] _, change in
            // Hash navigation stays in one document. Any other navigation must
            // wait for the new workspace to send its first dock state.
            guard let old = change.oldValue ?? nil, let new = change.newValue ?? nil,
                  var oldDocument = URLComponents(url: old, resolvingAgainstBaseURL: false),
                  var newDocument = URLComponents(url: new, resolvingAgainstBaseURL: false) else {
                self?.view.isHidden = true
                return
            }
            oldDocument.fragment = nil
            newDocument.fragment = nil
            if oldDocument != newDocument { self?.view.isHidden = true }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.channel, message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, acceptsURL(url),
              let state = message.body as? [String: Any], let visible = state["visible"] as? Bool else { return }
        let theme = state["theme"] as? String
        overrideUserInterfaceStyle = theme == "dark" ? .dark : .light
        view.isHidden = !visible
        if let page = state["page"] as? String, let index = Self.pages.firstIndex(where: { $0.0 == page }),
           selectedIndex != index {
            selectedIndex = index
        }
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        guard let webView, let url = webView.url, acceptsURL(url), Self.pages.indices.contains(selectedIndex) else { return }
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('lively:native-dock-select', { detail: page }))",
            arguments: ["page": Self.pages[selectedIndex].0], in: nil, in: .page, completionHandler: nil
        )
    }
}

@available(iOS 26.0, *)
private final class WeakDockMessageHandler: NSObject, WKScriptMessageHandler {
    weak var dock: LivelyDockController?
    init(dock: LivelyDockController) { self.dock = dock }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        dock?.userContentController(controller, didReceive: message)
    }
}

/// Let the web view receive touches everywhere outside the system tab bar.
final class LivelyDockOverlay: UIView {
    weak var tabBar: UITabBar?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let tabBar, !tabBar.isHidden, tabBar.point(inside: convert(point, to: tabBar), with: event),
              let hit = super.hitTest(point, with: event), hit !== self else { return nil }
        return hit
    }
}
