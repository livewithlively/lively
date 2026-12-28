import UIKit
import WebKit
import Capacitor

/// 라이블리 앱의 웹뷰 화면 (#6197) — Capacitor 의 기본 화면에 여섯 가지만 더한다.
///
/// 1. 셸(public/lively-shell.js)을 **모든 문서 시작 때** 넣는다. 로그인 · 푸시 등록 · 알림을 눌렀을 때의 이동 같은 판단은 전부
///    그 스크립트에 있다 — 안드로이드(LivelyShellPlugin.java)도 같은 파일을 넣기만 한다. 판단을 Swift · Java 로 두 번 적지 않으려는 구조다.
///    Capacitor 의 플러그인 등록으로는 넣지 못한다: iOS 는 앱 안의 플러그인을 브리지가 선 **뒤에** 등록하고(capacitorDidLoad),
///    그때는 Capacitor 가 «문서 시작 때 넣을 스크립트» 를 더 받지 않는다(CapacitorBridge.injectScriptBeforeLoad · canInjectJS).
///    그래서 웹뷰의 사용자 스크립트로 직접 더한다 — 첫 화면은 이 함수 뒤(viewDidLoad)에 실리므로 첫 문서부터 들어간다.
///    셸은 우리 주소(계정 서버 · 워크스페이스)와 앱 자체 화면에서만 움직이고 그 밖의 문서에선 아무것도 하지 않는다.
/// 2. 화면 가장자리를 밀어 뒤로 가기 — 모바일 사파리에서 쓰던 그대로.
/// 3. 공유 창 준비 플러그인(LivelySharePlugin, #6565) — 앱 안에 둔 플러그인은 여기서 직접 등록한다.
/// 4. 켤 때의 덮개를 걷는 플러그인(LivelyLaunchCover.swift, #6916).
/// 5. 선택 탭 자리에 애플의 선택 탭을 세우는 것(LivelySegments.swift, #6920) — iOS 26 부터.
/// 6. 홈의 시키는 칸 바탕에 애플의 유리판을 까는 것(LivelyGlass.swift, #6920) — iOS 26 부터.
class LivelyBridgeViewController: CAPBridgeViewController {
    private var segments: AnyObject?
    private var glass: AnyObject?

    override open func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        LivelyWebView(frame: frame, configuration: configuration)
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(LivelySharePlugin())
        bridge?.registerPluginInstance(LivelyLaunchPlugin())
        if let url = Bundle.main.url(forResource: "lively-shell", withExtension: "js", subdirectory: "public"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            webView?.configuration.userContentController.addUserScript(script)
        } else {
            CAPLog.print("⚠ public/lively-shell.js 가 없다 — npm run build 뒤 npx cap sync 를 했나")
        }
        webView?.allowsBackForwardNavigationGestures = true
        if #available(iOS 26.0, *), let webView = webView as? LivelyWebView {
            let accepts: (URL) -> Bool = { [weak self] url in
                guard url.scheme == "https", let host = url.host, url.path == "/ui" || url.path.hasPrefix("/ui/") else { return false }
                return self?.bridge?.config.shouldAllowNavigation(to: host) == true
            }
            let segments = LivelySegments(webView: webView, acceptsURL: accepts)
            glass = LivelyGlass(webView: webView, acceptsURL: accepts)
            webView.retarget = { [weak segments, weak webView] hit, point, event in
                guard let segments, let webView else { return nil }
                return segments.target(under: hit, at: point, in: webView, with: event)
            }
            self.segments = segments
        }
    }
}
