import XCTest

/// 앱의 모든 화면을 시뮬레이터에서 띄워 찍는다(#6915). 화면 자료는 시험 서버(replay/serve.js)가 준다 — 실제 계정과 서버는 쓰지 않는다.
///  장면을 고르고 움직이는 일은 시험 서버가 화면에 넣은 driver.js 가 한다. 여기서는 순서를 정하고, 시스템 단추를 누르고, 찍는다.
final class ScreenTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "io.lvly.app")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private func env(_ k: String) -> String { ProcessInfo.processInfo.environment[k] ?? "" }
    private struct Scene: Decodable { let id: String; let term: Bool; let theme: String; let route: String; let menu: String? }
    private struct State: Decodable { let done: Bool; let fail: String?; let miss: [String]? }
    private struct Now: Decodable { let n: Int; let id: String }

    override func setUp() { continueAfterFailure = true }

    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }
    private func get<T: Decodable>(_ path: String, _ t: T.Type) -> T? {
        guard let url = URL(string: env("CTL") + path) else { return nil }
        var out: T?; let done = expectation(description: path)
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 15)) { d, _, e in
            if let d { out = try? JSONDecoder().decode(T.self, from: d) } else { print("GET \(path) \(String(describing: e))") }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 20); return out
    }
    private func shot(_ name: String) {
        let dir = URL(fileURLWithPath: env("SHOT_DIR"))
        // 접는 아이폰은 화면이 둘이고 main 은 늘 바깥 화면이다 — 앱이 보이는 화면을 찍는다.
        try? app.screenshot().pngRepresentation.write(to: dir.appendingPathComponent(name + ".png"))
        if name == "home" || name == "session" { for (i, s) in XCUIScreen.screens.enumerated() { try? s.screenshot().pngRepresentation.write(to: dir.appendingPathComponent("\(name)-screen\(i).png")) } }
    }
    private func note(_ name: String, _ s: String) { try? s.write(to: URL(fileURLWithPath: env("SHOT_DIR")).appendingPathComponent(name + ".txt"), atomically: true, encoding: .utf8) }
    private func answerAlerts() {
        for l in ["허용", "Allow", "열기", "Open"] { let b = springboard.buttons[l]; if b.exists && b.isHittable { b.tap(); pause(0.8) } }
    }
    private func waitDone(_ n: Int, _ phase: String, _ seconds: Double) -> State? {
        let end = Date().addingTimeInterval(seconds); var s: State?
        while Date() < end { s = get("/__ctl/state?n=\(n)&phase=\(phase)", State.self); if s?.done == true { return s }; pause(0.4) }
        return s
    }

    func testScreens() throws {
        app.launch(); pause(4); answerAlerts(); shot("entry")
        app.open(URL(string: "lively://open?ws=00000000-0000-4000-8000-000000000001")!); pause(6); answerAlerts(); pause(2)
        note("screens", "count=\(XCUIScreen.screens.count) app=\(app.frame)\n" + app.debugDescription)
        guard let all = get("/__ctl/list", [Scene].self) else { shot("fail-list"); XCTFail("시험 서버에서 장면 목록을 받지 못했다"); return }
        let only = Set(env("ONLY").split(separator: ",").map(String.init)); var log: [String] = []
        for s in all where s.route != "ENTRY" && (only.isEmpty || only.contains(s.id)) {
            guard let now = get("/__ctl/scene?id=" + (s.id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? s.id), Now.self) else { log.append("\(s.id) scene?"); continue }
            var st = waitDone(now.n, "done", 45)
            if st?.done != true {   // 화면이 답하지 않는다 — 앱을 다시 열어 한 번 더
                shot("stuck-\(s.id)"); app.terminate(); app.open(URL(string: "lively://open?ws=00000000-0000-4000-8000-000000000001")!); pause(4); answerAlerts(); st = waitDone(now.n, "done", 45)
            }
            answerAlerts()
            if s.menu == "profile" { let b = app.navigationBars.buttons["한도윤"].firstMatch; if b.waitForExistence(timeout: 5) { b.tap() } else { let c = app.buttons["한도윤"].firstMatch; if c.exists { c.tap() } else { log.append("\(s.id) no profile button") } }; pause(1.2) }
            if s.id.hasPrefix("search-") {   // 이용자처럼 시스템 검색칸에 직접 친다
                let f = app.searchFields.firstMatch
                if f.waitForExistence(timeout: 4) { f.tap(); f.typeText("겨울"); pause(1.6) } else { log.append("\(s.id) no native search field") }
            }
            pause(0.7); shot(s.id)
            if ["home", "session", "projects"].contains(s.id) {   // 맨 위 12pt 를 눌러 본다 — 상단 바가 터치를 가로채면 웹에 닿지 않는다
                // 앱 좌표는 돌린 화면에서 어긋난다 — 웹 화면을 기준으로 누른다. 45pt 는 견줄 자리다.
                let web = app.webViews.firstMatch.coordinate(withNormalizedOffset: .zero)
                for (x, y) in [(180.0, 45.0), (180.0, 12.0), (320.0, 12.0), (500.0, 12.0), (560.0, 22.0)] { web.withOffset(CGVector(dx: x, dy: y)).tap(); pause(0.5) }
            }
            _ = get("/__ctl/report?phase=final", [String: String].self); _ = waitDone(now.n, "final", 10)
            log.append("\(s.id) done=\(st?.done ?? false) fail=\(st?.fail ?? "-") miss=\(st?.miss?.joined(separator: " ") ?? "") nav=\(app.navigationBars.firstMatch.exists ? "\(app.navigationBars.firstMatch.frame)" : "-") tab=\(app.tabBars.firstMatch.exists ? "\(app.tabBars.firstMatch.frame)" : "-") web=\(app.webViews.firstMatch.frame)")
            note("log", log.joined(separator: "\n"))
            if s.menu != nil { app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.7)).tap(); pause(0.6) }
        }
        XCTAssertTrue(log.allSatisfy { $0.contains("done=true") }, "끝나지 않은 장면이 있다")
    }

    private func both(_ name: String) {
        let dir = URL(fileURLWithPath: env("SHOT_DIR"))
        for (i, s) in XCUIScreen.screens.enumerated() where i == XCUIScreen.screens.count - 1 { try? s.screenshot().pngRepresentation.write(to: dir.appendingPathComponent("\(name)-s\(i).png")) }
    }

    /// 듀오 옆 열의 단추를 사람 손가락 자리로 누르고 무엇이 열리는지 적는다(#7088).
    func testColumnTaps() throws {
        app.launchEnvironment["LV_VARIANT"] = env("LV_VARIANT"); app.launch(); pause(6); answerAlerts()
        app.open(URL(string: "lively://open?ws=00000000-0000-4000-8000-000000000001")!); pause(6); answerAlerts(); pause(2)
        var log: [String] = []
        func say(_ s: String) { log.append(s); note("taps", log.joined(separator: "\n")) }
        guard let now = get("/__ctl/scene?id=home", Now.self) else { XCTFail("scene"); return }
        say("home done=\(waitDone(now.n, "done", 90)?.done ?? false)"); _ = app.webViews.firstMatch.waitForExistence(timeout: 60); say("web=\(app.webViews.firstMatch.frame)")
        answerAlerts(); both("0-home")
        let web = app.webViews.firstMatch.coordinate(withNormalizedOffset: .zero)
        func at(_ x: CGFloat, _ y: CGFloat) { web.withOffset(CGVector(dx: x, dy: y)).tap() }
        for (key, label, expect) in [("menu", "탐색과 앱 메뉴", "모든 앱 찾기"), ("face", "내 프로필과 설정", "사용 가이드"), ("ws", "봄날커피 워크스페이스 전환", "")] {
            let b = app.buttons[label].firstMatch
            guard b.exists else { say("\(key) 단추 없음"); continue }
            let f = b.frame; at(f.midX, f.midY); pause(1.6); both("1-\(key)")
            say("\(key) frame=\(f) opened=\(expect.isEmpty ? "-" : String(app.buttons[expect].firstMatch.exists || app.staticTexts[expect].firstMatch.exists))")
            if key == "ws" { at(f.midX, f.midY) } else { at(420, 640) }; pause(1.2)
        }
        for (key, label) in [("sessions", "세션"), ("projects", "프로젝트"), ("sources", "자료"), ("search", "검색"), ("home", "홈")] {
            let f = app.toolbars.buttons[label].firstMatch.exists ? app.toolbars.buttons[label].firstMatch.frame : app.buttons[label].firstMatch.frame
            at(f.midX, f.midY); pause(2); both("2-\(key)"); say("tab \(key) frame=\(f)")
        }
        if let s = get("/__ctl/scene?id=session", Now.self) {
            _ = waitDone(s.n, "done", 60); both("3-session")
            let b = app.webViews.buttons["사이드바 접기"].firstMatch
            say("fold exists=\(b.exists) frame=\(b.exists ? "\(b.frame)" : "-")")
            if b.exists { at(b.frame.midX, b.frame.midY); pause(1.2); both("3-session-folded"); say("after fold open=\(app.webViews.buttons["사이드바 펴기"].firstMatch.exists)") }
        }
    }

    /// 일반 아이폰 — 하단 탭과 상단 단추가 종전처럼 눌리는지, 막대 옆 빈 곳을 누르면 누가 받는지 적는다(#7088).
    func testPhoneTaps() throws {
        app.launchEnvironment["LV_VARIANT"] = env("LV_VARIANT"); app.launch(); pause(6); answerAlerts()
        app.open(URL(string: "lively://open?ws=00000000-0000-4000-8000-000000000001")!); pause(6); answerAlerts(); pause(2)
        var log: [String] = []
        func say(_ s: String) { log.append(s); note("taps", log.joined(separator: "\n")) }
        guard let now = get("/__ctl/scene?id=home", Now.self) else { XCTFail("scene"); return }
        say("home done=\(waitDone(now.n, "done", 90)?.done ?? false)"); _ = app.webViews.firstMatch.waitForExistence(timeout: 60)
        answerAlerts(); both("0-home"); let size = app.frame.size; say("app=\(size) web=\(app.webViews.firstMatch.frame)")
        func at(_ x: CGFloat, _ y: CGFloat) { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap() }
        for (key, label, expect) in [("menu", "탐색과 앱 메뉴", "모든 앱 찾기"), ("face", "내 프로필과 설정", "사용 가이드"), ("ws", "봄날커피 워크스페이스 전환", "")] {
            let b = app.buttons[label].firstMatch
            guard b.exists else { say("\(key) 단추 없음"); continue }
            let f = b.frame; at(f.midX, f.midY); pause(1.6); both("1-\(key)")
            say("\(key) frame=\(f) opened=\(expect.isEmpty ? "-" : String(app.buttons[expect].firstMatch.exists || app.staticTexts[expect].firstMatch.exists))")
            if key == "ws" { at(f.midX, f.midY) } else { at(size.width / 2, size.height * 0.6) }; pause(1.4)
        }
        for (key, label) in [("sessions", "세션"), ("projects", "프로젝트"), ("sources", "자료"), ("home", "홈"), ("search", "검색")] {
            let b = app.tabBars.buttons[label].firstMatch; guard b.exists else { say("tab \(key) 없음"); continue }
            let f = b.frame; at(f.midX, f.midY); pause(2); say("tab \(key) frame=\(f) selected=\(b.exists && b.isSelected)"); both("2-\(key)")
        }
    }
}
