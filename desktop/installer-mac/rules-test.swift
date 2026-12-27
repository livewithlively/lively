// swiftc rules.swift rules-test.swift -o /tmp/x && /tmp/x
import Foundation
@main struct T {
  static var bad = 0
  static func eq<V: Equatable>(_ got: V, _ want: V, _ what: String) { if got != want { bad += 1; print("✗ \(what): \(got) ≠ \(want)") } }
  static func main() {
    let P = "abcdefghij0123456789wxyz", site = "https://qa.lvly.io"
    let pid = { (s: String) in Rules.pid(from: s, site: site) }
    eq(pid("https://qa.lvly.io/dl/desktop/mac-setup?pid=\(P)"), P, "받기 주소")
    eq(pid("https://qa.lvly.io/dl/desktop/mac"), nil, "번호 없음")
    eq(pid("http://qa.lvly.io/dl/desktop/mac-setup?pid=\(P)"), nil, "https 가 아님")
    eq(pid("https://evil.example/dl/desktop/mac-setup?pid=\(P)"), nil, "다른 서버")
    eq(pid("https://qa.lvly.io.evil.example/dl/desktop/mac-setup?pid=\(P)"), nil, "비슷한 서버 이름")
    eq(pid("https://qa.lvly.io:444/dl/desktop/mac-setup?pid=\(P)"), nil, "다른 포트")
    eq(pid("https://qa.lvly.io/dl/desktop/win?pid=\(P)"), nil, "다른 파일")
    eq(pid("https://qa.lvly.io/dl/desktop/mac-setup?pid=short"), nil, "짧은 번호")
    eq(pid("https://qa.lvly.io/dl/desktop/mac-setup?pid=\(P)%22%7D"), nil, "번호에 못 쓰는 글자")

    let H = Data(repeating: 7, count: 64).base64EncodedString(), Z = Data(repeating: 9, count: 64).base64EncodedString()
    let yml = { (dmgSha: String, name: String) in "version: 1.2.3\nfiles:\n  - url: Lively-1.2.3-universal-mac.zip\n    sha512: \(Z)\n    size: 5\n  - url: \(name)\n    sha512: \(dmgSha)\n    size: 226557502\npath: Lively-1.2.3-universal-mac.zip\nsha512: \(Z)\nreleaseDate: '2026-12-26T03:07:15.970Z'\n" }
    eq(Rules.dmg(inManifest: yml(H, "Lively-1.2.3-universal.dmg")), Rules.Asset(name: "Lively-1.2.3-universal.dmg", sha512: H, size: 226557502), "dmg 의 해시(zip 의 것이 아니다)")
    eq(Rules.dmg(inManifest: yml("abcd", "Lively-1.2.3-universal.dmg")), nil, "해시가 아님")
    eq(Rules.dmg(inManifest: yml(H, "../x.dmg")), nil, "폴더를 벗어나는 이름")
    eq(Rules.dmg(inManifest: yml(H, "Lively.pkg")), nil, "dmg 가 없음")
    eq(Rules.dmg(inManifest: "Not Found"), nil, "매니페스트가 아님")

    eq(Rules.percent(downloaded: 0, of: 100), 0, "받기 0"); eq(Rules.percent(downloaded: 100, of: 100), 80, "받기 끝")
    eq(Rules.percent(downloaded: 300, of: 100), 80, "크기를 넘김"); eq(Rules.percent(downloaded: 5, of: 0), 0, "크기를 모름")
    eq(Rules.percent(copied: 0, of: 100), 80, "복사 0"); eq(Rules.percent(copied: 200, of: 100), 98, "복사 끝")

    let U = "1B2C3D4E-0000-4000-8000-00000000ABCD"
    eq(Rules.quarantineId("0083;6b311cd5;Chrome;\(U)"), U, "격리 기록 번호"); eq(Rules.quarantineId("0081;6b311cd5;Chrome;"), nil, "번호 없음"); eq(Rules.quarantineId(""), nil, "빈 값")
    print(bad == 0 ? "✓ 규칙 점검 통과" : "실패 \(bad)건"); exit(bad == 0 ? 0 : 1)
  }
}
