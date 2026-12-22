import Foundation
import Security

/// 앱과 공유 확장(ShareExtension, #6565)이 함께 보는 «공유 창 몫» — 마지막 워크스페이스 주소 · 그 주소의 로그인 쿠키 · 실행 설정.
///
/// 공유 확장은 앱과 **다른 프로세스**라 앱 웹뷰의 쿠키 상자 · 웹 저장소를 보지 못한다. 그래서 앱이 워크스페이스에 닿을 때와 앱을 떠날 때
/// (셸 → LivelySharePlugin.save) 여기 옮겨 두고, 확장이 읽어 제 웹뷰에 심는다. 이 파일은 두 타깃(App · ShareExtension)에 함께 들어간다.
///  · 쿠키(로그인 열쇠) — 키체인. 접근 그룹 = 앱 그룹이라 이 앱과 그 확장만 읽는다. 이 기기에서만 · 잠금이 처음 풀린 뒤부터.
///  · 주소 · 실행 설정(비밀 아님) — 앱 그룹 UserDefaults.
/// 로그아웃하면(셸 → clear) 둘 다 지운다.
enum ShareStore {
    /// App.entitlements · ShareExtension.entitlements 의 앱 그룹과 같은 이름(mobile/test/config.test.mjs 가 셋을 맞춰 본다).
    static let appGroup = "group.io.lvly.app"
    private static let service = "io.lvly.app.share"
    private static let cookieAccount = "workspace-cookies"
    private static let urlKey = "share.workspace"
    private static let prefsKey = "share.prefs"

    struct Snapshot {
        let workspace: URL
        let cookies: [HTTPCookie]
        let prefs: [String: String]
    }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    /// 옮겨 둔다. 쿠키를 키체인에 못 두면 false(주소만 남기지 않는다 — 쿠키 없는 주소는 공유 창에서 로그인 화면만 띄운다).
    @discardableResult
    static func save(workspace: URL, cookies: [HTTPCookie], prefs: [String: String]) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: cookies.map(encode)) else { return false }
        let status = keychainSet(data)
        guard status == errSecSuccess else {
            NSLog("[lively-share] 키체인에 쿠키를 두지 못했다: OSStatus %d", status)
            return false
        }
        defaults?.set(workspace.absoluteString, forKey: urlKey)
        defaults?.set(prefs, forKey: prefsKey)
        return true
    }

    /// 공유 창이 읽는다 — 주소가 없거나 쿠키가 없으면(로그인한 적 없음 · 로그아웃) nil.
    static func load() -> Snapshot? {
        guard let raw = defaults?.string(forKey: urlKey), let url = URL(string: raw), url.scheme == "https", url.host != nil else { return nil }
        guard let data = keychainGet(),
              let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return nil }
        let cookies = list.compactMap(decode)
        guard !cookies.isEmpty else { return nil }
        let prefs = (defaults?.dictionary(forKey: prefsKey) as? [String: String]) ?? [:]
        return Snapshot(workspace: url, cookies: cookies, prefs: prefs)
    }

    static func clear() {
        SecItemDelete(baseQuery() as CFDictionary)
        defaults?.removeObject(forKey: urlKey)
        defaults?.removeObject(forKey: prefsKey)
    }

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
         kSecAttrAccount as String: cookieAccount,
         kSecAttrAccessGroup as String: appGroup]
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
