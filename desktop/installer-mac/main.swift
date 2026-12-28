// 라이블리 맥 설치 프로그램 (#6783 · 원준 2026-12-27)
//
// 왜 있나 — 끌어다 놓는 .dmg 는 설치가 얼마나 됐는지 아무에게도 알리지 못한다. 이 프로그램은 앱을 받아 응용 프로그램 폴더에 넣으면서
//  퍼센트를 자기 창에 보이고, 받기를 시작한 브라우저 화면에도 알린다(계정 서버 POST /dl/install).
//  윈도우의 설치 도우미(desktop/installer-helper)와 같은 자리다. 버전별 값이 없어 앱이 새로 나와도 이 파일은 그대로 쓴다.
//
// 브라우저 화면과 어떻게 짝짓나 — 화면은 받기마다 무작위 번호(pid)를 주소에 싣고, 맥은 «어디서 받았나» 를 받은 파일에 적어 둔다. 그 주소에서 번호를 읽는다.
//  번호를 못 읽으면 알리지 않고 설치만 한다. 보내는 것은 번호 · 단계 · 퍼센트뿐이다.
//
// 확인하는 것 — ① 매니페스트가 있으면 sha512  ② 앱의 서명(Developer ID · 팀 · 번들 식별자). 둘 중 하나라도 어긋나면 설치하지 않는다.
//
// 실행 인자
//   (없음)          창을 띄우고 설치한 뒤 앱을 연다
//   --probe         번호를 어디서 찾았는지만 적고 끝낸다
//   --log <파일>    기록 파일(기본 ~/Library/Logs/Lively Setup.log)
import AppKit
import CryptoKit
import SQLite3
import Security

// ── 고정값 (Info.plist — build.sh 가 운영과 QA 를 가른다) ──
enum Config {
  static func text(_ k: String) -> String { (Bundle.main.object(forInfoDictionaryKey: k) as? String) ?? "" }
  static let appName = text("LivelyAppName")          // Lively · Lively QA
  static let appId = text("LivelyAppId")              // io.lvly.desktop · io.lvly.desktop.qa
  static let team = text("LivelyTeam")
  static let base = text("LivelyDownloadBase")        // 릴리스의 자산 주소 앞부분
  static let manifest = text("LivelyManifest")        // latest-mac.yml. 비어 있으면(QA) dmg 이름이 고정이다
  static let releases = "https://api.github.com/repos/livewithlively/lively/releases?per_page=30"   // 최신 버전의 맥 파일이 아직 없을 때만 본다
  static let download = "https://github.com/livewithlively/lively/releases/download"
  static let dmg = text("LivelyDmg")
  static let site = text("LivelySite")                // https://lvly.io · https://qa.lvly.io
  static let page = text("LivelyPage")                // 직접 받는 곳
}

// ── 기록 ──
final class Log {
  private let h: FileHandle?
  private let q = DispatchQueue(label: "log")
  init(_ path: String?) {
    let p = path ?? NSHomeDirectory() + "/Library/Logs/Lively Setup.log"
    FileManager.default.createFile(atPath: p, contents: nil)
    h = FileHandle(forWritingAtPath: p)
  }
  func write(_ s: String) {
    let line = ISO8601DateFormatter().string(from: Date()) + " " + s + "\n"
    q.sync { h?.write(Data(line.utf8)) }
  }
}
let args = CommandLine.arguments
let log = Log(args.firstIndex(of: "--log").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil })

struct Stop: Error { let say: String; let why: String; var manual = false }

@discardableResult
func run(_ tool: String, _ a: [String]) throws -> Data {
  let p = Process(), out = Pipe(), err = Pipe()
  p.executableURL = URL(fileURLWithPath: tool); p.arguments = a; p.standardOutput = out; p.standardError = err; p.standardInput = FileHandle.nullDevice
  var e = Data()
  let g = DispatchGroup(); g.enter()
  DispatchQueue.global().async { e = err.fileHandleForReading.readDataToEndOfFile(); g.leave() }
  try p.run()
  let d = out.fileHandleForReading.readDataToEndOfFile(); g.wait(); p.waitUntilExit()
  if p.terminationStatus != 0 { throw Stop(say: "설치를 준비하다가 문제가 생겼어요. 다시 시도해 주세요.", why: "\(tool) \(p.terminationStatus): \(String(decoding: e, as: UTF8.self))") }
  return d
}
func xattr(_ path: String, _ name: String) -> Data? {
  let n = getxattr(path, name, nil, 0, 0, 0)
  guard n > 0 else { return nil }
  var d = Data(count: n)
  let got = d.withUnsafeMutableBytes { getxattr(path, name, $0.baseAddress, n, 0, 0) }
  return got == n ? d : nil
}

// ── 받기의 번호 ──
/// 이 프로그램이 담긴 설치 파일(.dmg)과 그 볼륨. 맥은 받은 앱을 다른 자리로 옮겨 실행하므로 자기 경로로는 알 수 없다.
struct Image { let file: String; let mount: String }
func ownImage() -> Image? {
  guard let d = try? run("/usr/bin/hdiutil", ["info", "-plist"]),
        let o = try? PropertyListSerialization.propertyList(from: d, format: nil) as? [String: Any], let all = o["images"] as? [[String: Any]] else { return nil }
  let me = Bundle.main.bundleIdentifier, name = (Bundle.main.bundlePath as NSString).lastPathComponent
  for i in all.reversed() {
    for e in (i["system-entities"] as? [[String: Any]]) ?? [] {
      if let m = e["mount-point"] as? String, let f = i["image-path"] as? String, Bundle(path: m + "/" + name)?.bundleIdentifier == me { return Image(file: f, mount: m) }
    }
  }
  return nil
}
func pidFromImage(_ i: Image?) -> String? {
  guard let i, let d = xattr(i.file, "com.apple.metadata:kMDItemWhereFroms"),
        let urls = try? PropertyListSerialization.propertyList(from: d, format: nil) as? [String] else { return nil }
  return urls.lazy.compactMap { Rules.pid(from: $0, site: Config.site) }.first
}
/// 맥이 받은 파일마다 남기는 기록(QuarantineEventsV2) — 이 앱에 붙은 기록 번호 한 줄만 읽는다.
func pidFromRecord() -> String? {
  guard let a = xattr(Bundle.main.bundlePath, "com.apple.quarantine"), let id = Rules.quarantineId(String(decoding: a, as: UTF8.self)) else { return nil }
  var db: OpaquePointer?, st: OpaquePointer?
  defer { sqlite3_finalize(st); sqlite3_close(db) }
  let path = NSHomeDirectory() + "/Library/Preferences/com.apple.LaunchServices.QuarantineEventsV2"
  guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK,
        sqlite3_prepare_v2(db, "SELECT LSQuarantineDataURLString FROM LSQuarantineEvent WHERE LSQuarantineEventIdentifier = ?", -1, &st, nil) == SQLITE_OK else { return nil }
  sqlite3_bind_text(st, 1, id, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
  guard sqlite3_step(st) == SQLITE_ROW, let c = sqlite3_column_text(st, 0) else { return nil }
  return Rules.pid(from: String(cString: c), site: Config.site)
}

// ── 브라우저 화면에 알리기 ──
final class Reporter {
  private var pid: String?
  private let q = DispatchQueue(label: "report")
  private var last = -1, at = Date.distantPast
  func use(_ p: String?) { q.async { self.pid = p } }
  func running(_ pct: Int) {
    q.async {
      guard self.pid != nil, pct != self.last, Date().timeIntervalSince(self.at) > 0.6 else { return }
      self.last = pct; self.at = Date(); self.post(["phase": "running", "pct": pct], tries: 1)
    }
  }
  func failed(_ pct: Int) { q.async { self.post(["phase": "failed", "pct": pct], tries: 2) } }
  /// 끝난 소식은 닿을 때까지 기다린다(최대 15초쯤) — 이것이 가야 브라우저 화면이 다음으로 넘어간다.
  func done() { q.sync { post(["phase": "done"], tries: 3) } }
  func flush() { q.sync {} }
  private func post(_ body: [String: Any], tries: Int) {
    guard let pid, let u = URL(string: Config.site + "/dl/install") else { return }
    var r = URLRequest(url: u, timeoutInterval: 5)
    r.httpMethod = "POST"; r.setValue("application/json", forHTTPHeaderField: "content-type")
    r.httpBody = try? JSONSerialization.data(withJSONObject: body.merging(["pid": pid]) { a, _ in a })
    for _ in 0..<tries {
      let s = DispatchSemaphore(value: 0); var code = 0
      URLSession.shared.dataTask(with: r) { _, x, _ in code = (x as? HTTPURLResponse)?.statusCode ?? 0; s.signal() }.resume()
      s.wait()
      if code == 200 { return }
      if code == 404 { log.write("브라우저 화면이 이 번호를 모른다 — 더 알리지 않는다"); self.pid = nil; return }
      Thread.sleep(forTimeInterval: 0.5)
    }
  }
}

// ── 받기 ──
final class Download: NSObject, URLSessionDataDelegate {
  private let to: FileHandle, expect: Int64, step: (Int64, Int64) -> Void
  private var digest = SHA512(), got: Int64 = 0, total: Int64 = 0, error: Error?
  private let end = DispatchSemaphore(value: 0)
  private var task: URLSessionDataTask?
  init(to: FileHandle, expect: Int64, step: @escaping (Int64, Int64) -> Void) { self.to = to; self.expect = expect; self.step = step }
  func cancel() { task?.cancel() }
  func go(_ url: URL) throws -> (sha512: String, size: Int64) {
    let c = URLSessionConfiguration.ephemeral; c.timeoutIntervalForRequest = 30
    let s = URLSession(configuration: c, delegate: self, delegateQueue: nil)
    task = s.dataTask(with: url); task?.resume(); end.wait(); s.finishTasksAndInvalidate()
    if let error { throw error }
    return (Data(digest.finalize()).base64EncodedString(), got)
  }
  func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive r: URLResponse, completionHandler ok: @escaping (URLSession.ResponseDisposition) -> Void) {
    let code = (r as? HTTPURLResponse)?.statusCode ?? 0
    guard code == 200 else { error = Stop(say: "설치 파일을 내려주는 곳이 제대로 응답하지 않아요. 잠시 뒤 다시 시도해 주세요.", why: "HTTP \(code)", manual: true); ok(.cancel); return }
    total = expect > 0 ? expect : r.expectedContentLength; ok(.allow)
  }
  func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive d: Data) {
    do { try to.write(contentsOf: d) } catch { if self.error == nil { self.error = Stop(say: "디스크에 저장하지 못했어요. 남은 공간을 확인한 뒤 다시 시도해 주세요.", why: "\(error)") }; dataTask.cancel(); return }
    digest.update(data: d); got += Int64(d.count); step(got, total)
  }
  func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError e: Error?) {
    if error == nil, let e {
      error = (e as NSError).code == NSURLErrorCancelled ? e : Stop(say: "인터넷에 연결하지 못해 설치 파일을 받지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.", why: "\(e)", manual: true)
    }
    if error == nil, total > 0, got != total { error = Stop(say: "받은 파일이 올라온 파일과 달라서 설치를 멈췄어요. 다시 시도해 주세요.", why: "크기 \(got) ≠ \(total)") }
    end.signal()
  }
}

// ── 확인과 복사 ──
func checkSignature(_ app: URL) throws {
  var code: SecStaticCode?, req: SecRequirement?, err: Unmanaged<CFError>?
  let rule = "identifier \"\(Config.appId)\" and anchor apple generic and certificate leaf[subject.OU] = \"\(Config.team)\""
  guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
        SecRequirementCreateWithString(rule as CFString, [], &req) == errSecSuccess, let req else { throw Stop(say: "받은 파일을 확인하지 못해 설치를 멈췄어요. 다시 시도해 주세요.", why: "서명을 읽지 못했다", manual: true) }
  let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
  if SecStaticCodeCheckValidityWithErrors(code, flags, req, &err) != errSecSuccess {
    throw Stop(say: "받은 파일이 라이블리가 만든 것인지 확인하지 못해 설치를 멈췄어요.", why: "서명 — \(err.map { "\($0.takeRetainedValue())" } ?? "")", manual: true)
  }
}
/// step 이 false 를 주면 복사를 그만둔다.
final class CopyCount { var done: Int64 = 0; let total: Int64; let step: (Int64, Int64) -> Bool; init(_ t: Int64, _ s: @escaping (Int64, Int64) -> Bool) { total = t; step = s } }
func treeSize(_ u: URL) -> Int64 {
  var n: Int64 = 0
  if let e = FileManager.default.enumerator(at: u, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) {
    for case let f as URL in e { let v = try? f.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]); if v?.isRegularFile == true { n += Int64(v?.fileSize ?? 0) } }
  }
  return n
}
func copyApp(_ from: URL, _ to: URL, _ step: @escaping (Int64, Int64) -> Bool) throws {
  let count = CopyCount(treeSize(from), step), st = copyfile_state_alloc()
  defer { copyfile_state_free(st) }
  let cb: copyfile_callback_t = { what, stage, _, src, _, ctx in
    if what == COPYFILE_RECURSE_FILE, stage == COPYFILE_FINISH, let src, let ctx {
      var s = stat(); let c = Unmanaged<CopyCount>.fromOpaque(ctx).takeUnretainedValue()
      if lstat(src, &s) == 0 { c.done += Int64(s.st_size) }
      if !c.step(c.done, c.total) { return COPYFILE_QUIT }
    }
    return stage == COPYFILE_ERR ? COPYFILE_QUIT : COPYFILE_CONTINUE
  }
  copyfile_state_set(st, UInt32(COPYFILE_STATE_STATUS_CB), unsafeBitCast(cb, to: UnsafeRawPointer.self))
  copyfile_state_set(st, UInt32(COPYFILE_STATE_STATUS_CTX), Unmanaged.passUnretained(count).toOpaque())
  let r = withExtendedLifetime(count) { copyfile(from.path, to.path, st, copyfile_flags_t(COPYFILE_ALL | COPYFILE_RECURSIVE | COPYFILE_NOFOLLOW)) }
  if r != 0 { throw Stop(say: "응용 프로그램 폴더에 넣지 못했어요. 디스크 공간을 확인한 뒤 다시 시도해 주세요.", why: "copyfile \(errno)", manual: true) }
}

/// 받기 → 확인 → 넣기. 진행은 step 으로만 말한다(글, 퍼센트).
final class Installer {
  let step: (String, Int) -> Void
  private var dl: Download?
  private(set) var cancelled = false
  init(step: @escaping (String, Int) -> Void) { self.step = step }
  func cancel() { cancelled = true; dl?.cancel() }
  private func alive() throws { if cancelled { throw CancellationError() } }

  private func asset(_ manifest: String) -> Rules.Asset? {
    URL(string: manifest).flatMap { try? String(contentsOf: $0, encoding: .utf8) }.flatMap(Rules.dmg(inManifest:))
  }

  func go() throws -> URL {
    let fm = FileManager.default, work = fm.temporaryDirectory.appendingPathComponent("lively-setup-" + UUID().uuidString)
    try fm.createDirectory(at: work, withIntermediateDirectories: true)
    let mount = work.appendingPathComponent("mnt"), file = work.appendingPathComponent("app.dmg")
    var mounted = false
    defer { if mounted { _ = try? run("/usr/bin/hdiutil", ["detach", mount.path, "-force"]) }; try? fm.removeItem(at: work) }

    step("파일을 받고 있어요", 0)
    var name = Config.dmg, sha: String?, size: Int64 = 0, base = Config.base
    if !Config.manifest.isEmpty {
      var found = asset(Config.manifest)
      if found == nil, let u = URL(string: Config.releases), let list = try? Data(contentsOf: u), let tag = Rules.readyTag(inReleases: list) {
        base = Config.download + "/" + tag; found = asset(base + "/latest-mac.yml"); log.write("최신 버전에 맥 파일이 아직 없다 — \(tag) 를 설치한다")
      }
      guard let a = found else {
        throw Stop(say: "최신 버전 정보를 읽지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.", why: "매니페스트", manual: true) }
      name = a.name; sha = a.sha512; size = a.size
    }
    fm.createFile(atPath: file.path, contents: nil)
    let h = try FileHandle(forWritingTo: file)
    let d = Download(to: h, expect: size) { got, total in
      self.step("파일을 받고 있어요 · \(got / 1_000_000)MB" + (total > 0 ? " / \(total / 1_000_000)MB" : ""), Rules.percent(downloaded: got, of: total))
    }
    dl = d; try alive()
    let r = try d.go(URL(string: base + "/" + name)!)
    try h.close(); try alive()
    log.write("받음 \(name) \(r.size) 바이트 · sha512 \(r.sha512)")
    if let sha, sha != r.sha512 { throw Stop(say: "받은 파일이 올라온 파일과 달라서 설치를 멈췄어요. 다시 시도해 주세요.", why: "sha512 가 다르다") }

    step("응용 프로그램 폴더에 넣고 있어요", 80)
    try run("/usr/bin/hdiutil", ["attach", file.path, "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount.path]); mounted = true
    let src = mount.appendingPathComponent(Config.appName + ".app")
    let apps = fm.isWritableFile(atPath: "/Applications") ? URL(fileURLWithPath: "/Applications") : fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications")
    try fm.createDirectory(at: apps, withIntermediateDirectories: true)
    //  옆자리에 다 넣고 확인한 뒤에 이름을 바꾼다 — 도중에 멈춰도 쓰던 앱이 깨지지 않는다.
    let dest = apps.appendingPathComponent(Config.appName + ".app"), staged = apps.appendingPathComponent("." + Config.appName + "-" + UUID().uuidString + ".app")
    defer { try? fm.removeItem(at: staged) }
    do { try copyApp(src, staged) { n, t in self.step("응용 프로그램 폴더에 넣고 있어요", Rules.percent(copied: n, of: t)); return !self.cancelled } } catch { try alive(); throw error }
    step("마무리하고 있어요", 99)
    try checkSignature(staged)
    try alive(); try quitRunning()
    if fm.fileExists(atPath: dest.path) { _ = try fm.replaceItemAt(dest, withItemAt: staged) } else { try fm.moveItem(at: staged, to: dest) }
    log.write("설치함 \(dest.path)")
    return dest
  }
  /// 쓰던 라이블리가 켜져 있으면 닫는다. 닫히지 않으면 사람에게 맡긴다.
  private func quitRunning() throws {
    let on = NSRunningApplication.runningApplications(withBundleIdentifier: Config.appId)
    on.forEach { $0.terminate() }
    for _ in 0..<75 { if on.allSatisfy(\.isTerminated) { return }; Thread.sleep(forTimeInterval: 0.2) }
    throw Stop(say: "켜져 있는 라이블리를 종료한 뒤 다시 시도해 주세요.", why: "실행 중인 앱이 닫히지 않는다")
  }
}

// ── 창 ──
let MINT = NSColor(srgbRed: 0x16 / 255, green: 0xC7 / 255, blue: 0x9A / 255, alpha: 1), INK = NSColor(srgbRed: 0x15 / 255, green: 0x23 / 255, blue: 0x3B / 255, alpha: 1)
final class Ring: NSView {
  var pct = 0 { didSet { needsDisplay = true; setAccessibilityValue(pct) } }
  override func draw(_ r: NSRect) {
    let c = NSPoint(x: bounds.midX, y: bounds.midY), rad = min(bounds.width, bounds.height) / 2 - 8
    let t = NSBezierPath(); t.appendArc(withCenter: c, radius: rad, startAngle: 0, endAngle: 360); t.lineWidth = 13; NSColor(srgbRed: 0.933, green: 0.941, blue: 0.953, alpha: 1).setStroke(); t.stroke()
    if pct > 0 { let v = NSBezierPath(); v.appendArc(withCenter: c, radius: rad, startAngle: 90, endAngle: 90 - 3.6 * CGFloat(pct), clockwise: true); v.lineWidth = 13; MINT.setStroke(); v.stroke() }
    let s = NSAttributedString(string: "\(pct)%", attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 30, weight: .heavy), .foregroundColor: INK]), z = s.size()
    s.draw(at: NSPoint(x: c.x - z.width / 2, y: c.y - z.height / 2))
  }
}
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 316), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
  let ring = Ring(frame: NSRect(x: 120, y: 106, width: 140, height: 140))
  let head = NSTextField(labelWithString: ""), sub = NSTextField(wrappingLabelWithString: "")
  let again = NSButton(title: "다시 시도", target: nil, action: nil), manual = NSButton(title: "직접 받기", target: nil, action: nil)
  let reporter = Reporter()
  var job: Installer?, image: Image?, pct = 0, leaving = false

  func applicationDidFinishLaunching(_ n: Notification) {
    win.title = "라이블리 설치"; win.delegate = self; win.isReleasedWhenClosed = false; win.backgroundColor = .white; win.appearance = NSAppearance(named: .aqua)
    head.frame = NSRect(x: 20, y: 262, width: 340, height: 26); head.alignment = .center; head.font = .systemFont(ofSize: 18, weight: .bold); head.textColor = INK
    sub.frame = NSRect(x: 30, y: 54, width: 320, height: 40); sub.alignment = .center; sub.font = .monospacedDigitSystemFont(ofSize: 13, weight: .regular); sub.textColor = NSColor(srgbRed: 0.36, green: 0.39, blue: 0.45, alpha: 1)
    again.frame = NSRect(x: 194, y: 16, width: 110, height: 30); manual.frame = NSRect(x: 76, y: 16, width: 110, height: 30)
    for b in [again, manual] { b.bezelStyle = .rounded; b.target = self; b.isHidden = true }
    again.action = #selector(start); manual.action = #selector(byHand); again.keyEquivalent = "\r"
    ring.setAccessibilityRole(.progressIndicator); ring.setAccessibilityLabel("설치 진행률")
    for v in [ring, head, sub, again, manual] as [NSView] { win.contentView?.addSubview(v) }
    let menu = NSMenu(), item = NSMenuItem(), inner = NSMenu(); item.submenu = inner; menu.addItem(item)
    inner.addItem(withTitle: "설치 그만두기", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"); NSApp.mainMenu = menu
    win.center(); win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    DispatchQueue.global().async {
      let i = ownImage(), a = pidFromImage(i), b = a ?? pidFromRecord()
      log.write("받기의 번호 — 설치 파일 \(a != nil ? "O" : "X") · 맥의 기록 \(a == nil ? (b != nil ? "O" : "X") : "안 봄")")
      self.reporter.use(b); DispatchQueue.main.async { self.image = i }
    }
    start()
  }
  @objc func start() {
    head.stringValue = "라이블리를 설치하고 있어요"; again.isHidden = true; manual.isHidden = true; ring.isHidden = false
    let j = Installer { text, p in
      self.reporter.running(p)
      DispatchQueue.main.async { if self.pct != p || self.sub.stringValue != text { self.pct = p; self.ring.pct = p; self.sub.stringValue = text } }
    }
    job = j
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let app = try j.go()
        DispatchQueue.main.async { self.pct = 100; self.ring.pct = 100; self.head.stringValue = "설치가 끝났어요"; self.sub.stringValue = "라이블리를 열고 있어요" }
        self.reporter.done()
        DispatchQueue.main.async { self.job = nil; if self.leaving { NSApp.reply(toApplicationShouldTerminate: true) } else { self.open(app) } }
      } catch {
        if j.cancelled { self.reporter.failed(self.pct); self.reporter.flush(); DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: true) }; return }
        let s = error as? Stop ?? Stop(say: "설치하다가 문제가 생겼어요. 다시 시도해 주세요.", why: "\(error)", manual: true)
        log.write("멈춤 — \(s.why)"); self.reporter.failed(self.pct)
        DispatchQueue.main.async { self.job = nil; if self.leaving { NSApp.reply(toApplicationShouldTerminate: true); return }; self.head.stringValue = "설치가 멈췄어요"; self.sub.stringValue = s.say; self.again.isHidden = false; self.manual.isHidden = !s.manual }
      }
    }
  }
  func open(_ app: URL) {
    NSWorkspace.shared.openApplication(at: app, configuration: .init()) { _, e in
      if let e { log.write("앱을 열지 못했다 — \(e)") }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.eject(); NSApp.terminate(nil) }
    }
  }
  /// 다 쓴 설치 디스크를 꺼낸다. 이 프로그램이 거기서 돌고 있으므로 끝난 뒤에 꺼내게 맡긴다.
  /// 설치 디스크를 꺼낸다. Finder 가 그 디스크를 읽는 중이면 한 번에 꺼내지지 않는다(2026-12-28 네 번 중 한 번) — 스무 초 동안 다시 해 본다.
  func eject() {
    guard let m = image?.mount else { return }
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/sh"); p.arguments = ["-c", "for i in 1 2 3 4 5 6 7 8 9 10; do sleep 2; /usr/bin/hdiutil detach \"$1\" >/dev/null 2>&1 && break; [ -d \"$1\" ] || break; done", "sh", m]; try? p.run()
  }
  @objc func byHand() { if let u = URL(string: Config.page) { NSWorkspace.shared.open(u) } }
  func windowShouldClose(_ w: NSWindow) -> Bool { NSApp.terminate(nil); return false }
  func applicationShouldTerminate(_ a: NSApplication) -> NSApplication.TerminateReply {
    //  도중에 닫으면 받던 파일과 넣다 만 앱을 치우고 나서 끝낸다.
    guard let job else { return .terminateNow }
    if !leaving { leaving = true; win.orderOut(nil); job.cancel() }
    return .terminateLater
  }
}

if args.contains("--probe") {
  let i = ownImage()
  log.write("자기 자리 \(Bundle.main.bundlePath)"); log.write("설치 파일 \(i?.file ?? "못 찾음") · 볼륨 \(i?.mount ?? "-")")
  log.write("격리 표시 \(xattr(Bundle.main.bundlePath, "com.apple.quarantine").map { String(decoding: $0, as: UTF8.self) } ?? "없음")")
  log.write("설치 파일에서 \(pidFromImage(i) ?? "못 찾음")"); log.write("맥의 기록에서 \(pidFromRecord() ?? "못 찾음")")
  exit(0)
}
let app = NSApplication.shared, delegate = App()
app.setActivationPolicy(.regular); app.delegate = delegate; app.run()
