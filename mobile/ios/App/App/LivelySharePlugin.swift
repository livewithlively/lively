import Foundation
import WebKit
import Capacitor

/// 공유 창 준비 (#6565) — 셸(lively-shell.js)이 워크스페이스에 닿을 때와 앱을 떠날 때 부른다(`LivelyShare.save`), 로그아웃 때 `clear`.
///
/// 쿠키 값은 스크립트에서 받지 않는다(로그인 쿠키는 HttpOnly 라 스크립트가 볼 수도 없다) — 이 웹뷰의 쿠키 상자에서 직접 읽어
/// 그 워크스페이스로 가는 것만 ShareStore 에 둔다. 주소는 **지금 웹뷰가 보고 있는 호스트**여야 받는다: 다른 호스트를 적어 보내
/// 그 호스트의 쿠키를 공유 창으로 빼돌리는 길을 막는다.
@objc(LivelySharePlugin)
public class LivelySharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivelySharePlugin"
    public let jsName = "LivelyShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    /// 키체인은 앱을 지워도 남는다 — 다시 깐 앱의 첫 실행에 지운다(안 그러면 로그인하기 전의 공유 창이 지우기 전 계정으로 열린다).
    public override func load() {
        let seen = "lively.share.installed"
        guard !UserDefaults.standard.bool(forKey: seen) else { return }
        ShareStore.clear()
        UserDefaults.standard.set(true, forKey: seen)
    }

    /// 셸이 넘기는 실행 설정 열쇠의 모양 — 셸(main.mjs SHARE_PREFS)과 같은 규칙. 그 밖의 열쇠는 버린다.
    private static func isPrefsKey(_ k: String) -> Bool {
        k == "lively_term_create_prefs" || k.hasPrefix("lively_term_create_prefs::") || k.hasPrefix("lively-central-notice-skip:")
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw), url.scheme == "https", let host = url.host else {
            call.reject("워크스페이스 주소가 아니다")
            return
        }
        var prefs: [String: String] = [:]
        for (k, v) in call.getObject("prefs") ?? [:] where Self.isPrefsKey(k) {
            if let s = v as? String { prefs[k] = s }
        }
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.bridge?.webView else { call.reject("웹뷰가 없다"); return }
            guard webView.url?.host?.lowercased() == host.lowercased() else { call.reject("지금 화면의 주소가 아니다"); return }
            webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
                let mine = cookies.filter { ShareStore.applies($0, to: host) }
                if ShareStore.save(workspace: url, cookies: mine, prefs: prefs) {
                    call.resolve(["cookies": mine.count])
                } else {
                    call.reject("공유 창 몫을 두지 못했다")
                }
            }
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        ShareStore.clear()
        call.resolve()
    }
}
