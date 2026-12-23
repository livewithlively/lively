import Foundation
import Security

/// 앱과 공유 확장(ShareExtension, #6565)이 함께 보는 «공유 창 몫» — 마지막 워크스페이스 주소 · 그 주소의 로그인 쿠키 · 실행 설정.
///
/// 공유 확장은 앱과 **다른 프로세스**라 앱 웹뷰의 쿠키 상자 · 웹 저장소를 보지 못한다. 그래서 앱이 워크스페이스에 닿을 때와 앱을 떠날 때
/// (셸 → LivelySharePlugin.save) 여기 옮겨 두고, 확장이 읽어 제 웹뷰에 심는다. 이 파일은 두 타깃(App · ShareExtension)에 함께 들어간다.
/// 셋을 한 덩이로 키체인에 둔다 — 두 타깃의 권한 파일이 가리키는 함께 쓰는 묶음(keychain-access-groups)이라 이 앱과 그 확장만 읽는다.
/// 묶음 이름을 여기 적지 않는다: 적지 않으면 권한 파일의 맨 앞 묶음에 넣고, 읽을 때는 볼 수 있는 묶음을 모두 찾는다(이름 앞의 팀 표지가 서명마다 달라 코드에 못 박을 수 없다).
/// 이 기기에서만 · 잠금이 처음 풀린 뒤부터 읽힌다. 로그아웃하면(셸 → clear) 지운다. 앱을 지웠다 다시 깔면 첫 실행이 지운다(LivelySharePlugin.load).
/// ⚠ 다시 깔고 앱을 한 번도 열지 않은 채 공유하면 지우기 전 로그인이 보인다 — 확장은 앱이 열렸는지 알 길이 없다.
enum ShareStore {
    private static let service = "io.lvly.app.share"
    private static let account = "workspace"

    struct Snapshot {
        let workspace: URL
        let cookies: [HTTPCookie]
        let prefs: [String: String]
    }

    /// 옮겨 둔다. 키체인에 못 두면 false.
    @discardableResult
    static func save(workspace: URL, cookies: [HTTPCookie], prefs: [String: String]) -> Bool {
        let all: [String: Any] = ["workspace": workspace.absoluteString, "prefs": prefs, "cookies": cookies.map(encode)]
        guard let data = try? JSONSerialization.data(withJSONObject: all) else { return false }
        let status = keychainSet(data)
        if status != errSecSuccess { NSLog("[lively-share] 키체인에 공유 창 몫을 두지 못했다: OSStatus %d", status) }
        return status == errSecSuccess
    }

    /// 공유 창이 읽는다 — 옮겨 둔 것이 없거나 살아 있는 쿠키가 없으면(로그인한 적 없음 · 로그아웃) nil.
    static func load() -> Snapshot? {
        guard let data = keychainGet(), let all = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = all["workspace"] as? String, let url = URL(string: raw), url.scheme == "https", url.host != nil else { return nil }
        let cookies = (all["cookies"] as? [[String: Any]] ?? []).compactMap(decode)
        guard !cookies.isEmpty else { return nil }
        return Snapshot(workspace: url, cookies: cookies, prefs: all["prefs"] as? [String: String] ?? [:])
    }

    static func clear() { SecItemDelete(baseQuery() as CFDictionary) }

    /// 이 쿠키가 그 호스트로 가는가 — 쿠키의 도메인 맞추기(RFC 6265 5.1.3). «.example.com» 은 그 아래 호스트 전부, 점이 없으면 그 호스트만.
    static func applies(_ cookie: HTTPCookie, to host: String) -> Bool {
        let d = cookie.domain.lowercased(), h = host.lowercased()
        if d.hasPrefix(".") { return h == String(d.dropFirst()) || h.hasSuffix(d) }
        return h == d
    }

    // ── 쿠키 ↔ JSON ──
    private static func encode(_ c: HTTPCookie) -> [String: Any] {
        var d: [String: Any] = ["name": c.name, "value": c.value, "domain": c.domain, "path": c.path, "secure": c.isSecure, "httpOnly": c.isHTTPOnly]
        if let e = c.expiresDate { d["expires"] = e.timeIntervalSince1970 }
        if let s = c.sameSitePolicy { d["sameSite"] = s.rawValue }
        return d
    }

    private static func decode(_ d: [String: Any]) -> HTTPCookie? {
        guard let name = d["name"] as? String, let value = d["value"] as? String, let domain = d["domain"] as? String else { return nil }
        var p: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: (d["path"] as? String) ?? "/"]
        if (d["secure"] as? Bool) == true { p[.secure] = "TRUE" }
        if (d["httpOnly"] as? Bool) == true { p[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
        if let e = d["expires"] as? Double {
            if e <= Date().timeIntervalSince1970 { return nil }   // 지난 쿠키는 심지 않는다
            p[.expires] = Date(timeIntervalSince1970: e)
        }
        if let s = d["sameSite"] as? String { p[.sameSitePolicy] = s }
        return HTTPCookie(properties: p)
    }

    // ── 키체인 ──
    private static func baseQuery() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    private static func keychainSet(_ data: Data) -> OSStatus {
        let attrs: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(baseQuery() as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var add = baseQuery()
            for (k, v) in attrs { add[k] = v }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        return status
    }

    private static func keychainGet() -> Data? {
        var q = baseQuery()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status != errSecSuccess && status != errSecItemNotFound { NSLog("[lively-share] 키체인을 읽지 못했다: OSStatus %d", status) }
        return status == errSecSuccess ? out as? Data : nil
    }
}
