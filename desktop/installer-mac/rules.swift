// 판정 규칙 — 화면도 망도 쓰지 않는다. rules-test.swift 가 이 파일만 함께 컴파일해 점검한다.
import Foundation

enum Rules {
  /// 받기의 번호(계정 서버 control/src/appdl.ts PID_RE 와 같다).
  static func pid(from raw: String, site: String) -> String? {
    guard let u = URLComponents(string: raw), let s = URLComponents(string: site), u.scheme == s.scheme, u.host != nil, u.host == s.host, u.port == s.port, u.path == "/dl/desktop/mac-setup",
          let v = u.queryItems?.first(where: { $0.name == "pid" })?.value,
          v.range(of: "^[A-Za-z0-9_-]{16,64}$", options: .regularExpression) != nil else { return nil }
    return v
  }

  struct Asset: Equatable { let name: String; let sha512: String; let size: Int64 }
  /// electron-builder 가 올리는 latest-mac.yml 에서 .dmg 한 줄. 꼴이 어긋나면 nil — 해시를 모르는 파일은 받지 않는다.
  static func dmg(inManifest yml: String) -> Asset? {
    var name = "", sha = "", size: Int64 = 0
    func done() -> Asset? {
      guard name.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*\\.dmg$", options: .regularExpression) != nil,
            Data(base64Encoded: sha)?.count == 64, size > 0 else { return nil }
      return Asset(name: name, sha512: sha, size: size)
    }
    for line in yml.split(whereSeparator: \.isNewline) {
      let t = line.trimmingCharacters(in: .whitespaces)
      if t.hasPrefix("- url:") { if let a = done() { return a }; name = value(t); sha = ""; size = 0 }
      else if line.hasPrefix(" "), t.hasPrefix("sha512:") { sha = value(t) }
      else if line.hasPrefix(" "), t.hasPrefix("size:") { size = Int64(value(t)) ?? 0 }
      else if !line.hasPrefix(" "), let a = done() { return a }
    }
    return done()
  }
  private static func value(_ line: String) -> String {
    String(line[line.index(after: line.firstIndex(of: ":")!)...]).trimmingCharacters(in: CharacterSet(charactersIn: " '\""))
  }

  /// 새 버전이 올라가는 10분쯤은 «최신» 릴리스에 맥 파일이 아직 없다(2026-12-28 실측). 그때 설치할 판 — 맥 파일이 다 올라온 릴리스 가운데 가장 나중에 나온 것의 태그.
  static func readyTag(inReleases json: Data) -> String? {
    guard let all = try? JSONSerialization.jsonObject(with: json) as? [[String: Any]] else { return nil }
    return all.compactMap { r -> (at: String, tag: String)? in
      guard r["draft"] as? Bool == false, r["prerelease"] as? Bool == false, let at = r["published_at"] as? String,
            let tag = r["tag_name"] as? String, tag.range(of: "^v[0-9]+\\.[0-9]+\\.[0-9]+$", options: .regularExpression) != nil else { return nil }
      let up = ((r["assets"] as? [[String: Any]]) ?? []).filter { $0["state"] as? String == "uploaded" }.compactMap { $0["name"] as? String }
      return up.contains("latest-mac.yml") && up.contains { $0.hasSuffix(".dmg") } ? (at, tag) : nil
    }.max { $0.at < $1.at }?.tag
  }

  /// 퍼센트 — 받기가 80, 복사와 확인이 나머지. 끝났다고 알리기 전에는 99 를 넘지 않는다.
  static func percent(downloaded: Int64, of total: Int64) -> Int { total <= 0 ? 0 : Int(80 * min(downloaded, total) / total) }
  static func percent(copied: Int64, of total: Int64) -> Int { total <= 0 ? 80 : 80 + Int(18 * min(copied, total) / total) }

  /// `com.apple.quarantine` = 플래그;시각;받은 프로그램;기록 번호
  static func quarantineId(_ attr: String) -> String? {
    let p = attr.split(separator: ";", omittingEmptySubsequences: false)
    guard p.count >= 4, UUID(uuidString: String(p[3])) != nil else { return nil }
    return String(p[3])
  }
}
