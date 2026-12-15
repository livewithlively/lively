import SwiftUI
import Capacitor
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> UIViewController {
        //  셸 주입 · 밀어서 뒤로 가기를 더한 화면(LivelyBridgeViewController.swift 머리말).
        let bridge = LivelyBridgeViewController()
        if #available(iOS 26.0, *), UIDevice.current.userInterfaceIdiom == .phone {
            return DockWorkspaceController(bridge: bridge)
        }
        return bridge
    }

    public func updateUIViewController(_ vc: UIViewController, context: Context) {}
}

@available(iOS 26.0, *)
private final class DockWorkspaceController: UIViewController {
    private let bridge: LivelyBridgeViewController

    init(bridge: LivelyBridgeViewController) {
        self.bridge = bridge
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var childForStatusBarStyle: UIViewController? { bridge }
    override var childForStatusBarHidden: UIViewController? { bridge }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(bridge)
        fill(view, with: bridge.view)
        bridge.didMove(toParent: self)
        guard let webView = bridge.webView else { return }

        let dock = LivelyDockController(webView: webView) { [weak bridge] url in
            guard url.scheme == "https", let host = url.host, url.path == "/ui" || url.path.hasPrefix("/ui/") else { return false }
            return bridge?.bridge?.config.shouldAllowNavigation(to: host) == true
        }
        let overlay = LivelyDockOverlay()
        fill(view, with: overlay)
        addChild(dock)
        fill(overlay, with: dock.view)
        overlay.tabBar = dock.tabBar
        dock.didMove(toParent: self)
    }

    private func fill(_ parent: UIView, with child: UIView) {
        child.translatesAutoresizingMaskIntoConstraints = false
        parent.addSubview(child)
        NSLayoutConstraint.activate([
            child.topAnchor.constraint(equalTo: parent.topAnchor),
            child.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
            child.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
            child.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
        ])
    }
}
