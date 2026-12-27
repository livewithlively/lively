import XCTest

/// 아이폰 공유 창(#6565)을 시뮬레이터에서 사람처럼 눌러 본다 — 사진 앱 · 사파리의 공유 시트 → «Lively» → 작은 홈 → 보내기.
///
///  앱(io.lvly.app)은 따로 깔아 둔다(.github/workflows/mobile-share-e2e.yml). 이 시험은 앱의 소스를 모른다 — 화면에 보이는 것만 누른다.
///  화면 사진은 SHOT_DIR 에 PNG 로 남긴다(시뮬레이터의 시험 프로세스는 맥의 폴더에 쓸 수 있다).
///  ⚠ 공개 저장소라 산출물을 누구나 볼 수 있다. 로그인 칸은 찍지 않고, 화면 구조를 적을 때 이메일은 가린다. xcresult 는 올리지 않는다(친 글자가 남는다).
final class ShareFlowTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "io.lvly.app")
    private let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var current: XCUIApplication?
    private var quiet = false   // 로그인 칸이 떠 있는 동안 — 실패해도 찍지 않는다

    private func env(_ k: String) -> String { ProcessInfo.processInfo.environment[k] ?? "" }

    override func setUp() { continueAfterFailure = false }

    override func tearDown() {
        guard let run = testRun, run.totalFailureCount > 0 else { return }   // hasSucceeded 는 시험이 끝나야 참이 된다 — 여기서 보면 통과한 시험도 실패로 남는다
        let who = name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.last ?? "test"
        if !quiet { shot("fail-\(who)") }
        if let c = current { dump("fail-\(who)", c) }
        if !quiet { dump("fail-\(who)-springboard", springboard) }
    }

    // ── 남기기 ────────────────────────────────────────────────────────────────

    private func shot(_ name: String) {
        guard !env("SHOT_DIR").isEmpty else { return }
        let url = URL(fileURLWithPath: env("SHOT_DIR")).appendingPathComponent(name + ".png")
        do { try XCUIScreen.main.screenshot().pngRepresentation.write(to: url) } catch { XCTFail("화면 사진을 못 남겼다: \(error)") }
    }

    private func dump(_ name: String, _ a: XCUIApplication) {
        guard !env("SHOT_DIR").isEmpty else { return }
        var s = a.debugDescription
        if !env("QA_EMAIL").isEmpty { s = s.replacingOccurrences(of: env("QA_EMAIL"), with: "<email>") }
        if !env("QA_PASSWORD").isEmpty { s = s.replacingOccurrences(of: env("QA_PASSWORD"), with: "<password>") }
        try? s.write(to: URL(fileURLWithPath: env("SHOT_DIR")).appendingPathComponent(name + ".txt"), atomically: true, encoding: .utf8)
    }

    private func note(_ name: String, _ s: String) {
        guard !env("SHOT_DIR").isEmpty else { return }
        try? s.write(to: URL(fileURLWithPath: env("SHOT_DIR")).appendingPathComponent(name + ".txt"), atomically: true, encoding: .utf8)
    }

    // ── 누르기 ────────────────────────────────────────────────────────────────

    /// 이 가운데 지금 누를 수 있는 단추 — 한국어 · 영어 시뮬레이터 모두.
    private func hittable(_ a: XCUIApplication, _ labels: [String]) -> XCUIElement? {
        for l in labels {
            let b = a.buttons.matching(NSPredicate(format: "label == %@ OR identifier == %@", l, l)).firstMatch
            if b.exists && b.isHittable { return b }
        }
        return nil
    }

    //  인텔 맥은 시뮬레이터가 느리다 — 기다리는 한도만 늘린다(먼저 되면 먼저 넘어간다).
    #if arch(x86_64)
    private let slow = 2.5
    #else
    private let slow = 1.0
    #endif

    private func appears(_ seconds: TimeInterval, _ check: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds * slow)
        while Date() < end {
            if check() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
        return false
    }

    private func waitFor(_ seconds: TimeInterval, _ what: String, _ check: () -> Bool) {
        if appears(seconds, check) { return }
        XCTFail("\(Int(seconds * slow))초 안에 보이지 않았다: \(what)")
    }

    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }

    /// 사진 앱에서 가장 최근 사진(시험이 넣은 것)을 열고 공유 시트를 띄운다.
    private func sharePhoto() {
        current = photos
        photos.terminate()
        photos.launch()
        let cells = photos.images.matching(NSPredicate(format: "label BEGINSWITH '사진' OR label BEGINSWITH 'Photo' OR label BEGINSWITH '스크린샷' OR identifier == 'PXGGridLayout-Info'"))
        waitFor(60, "사진 앱의 사진 목록") {
            //  처음 켠 사진 앱의 안내를 넘긴다.
            if let b = hittable(photos, ["계속", "Continue", "지금 안 함", "Not Now", "나중에"]) { b.tap(); return false }
            if let b = hittable(springboard, ["허용 안 함", "Don’t Allow", "Don't Allow"]) { b.tap(); return false }
            return cells.count > 0 || hittable(photos, shareLabels) != nil
        }
        //  사진 앱은 앞서 보던 사진을 편 채로 다시 켜지기도 한다 — 그 사진이 시험이 넣은 가장 최근 것이라 그대로 공유한다.
        if let b = hittable(photos, shareLabels) { b.tap(); return }
        //  «사진의 새로운 기능» 안내는 목록이 다 보인 뒤에 늦게 덮이기도 한다 — 잠시 두고 한 번 더 넘긴다.
        pause(4 * slow)
        if let b = hittable(photos, ["계속", "Continue"]) { b.tap(); pause(2) }
        //  사진 격자의 칸은 화면에 보여도 isHittable 이 거짓이다(iOS 26) — 자리로 고르고 자리를 누른다.
        let seen = photos.frame.insetBy(dx: 0, dy: 100)
        let all = cells.allElementsBoundByIndex.filter { !$0.frame.isEmpty && seen.contains(CGPoint(x: $0.frame.midX, y: $0.frame.midY)) }
        guard let newest = all.max(by: { ($0.frame.midY, $0.frame.midX) < ($1.frame.midY, $1.frame.midX) }) else { XCTFail("누를 사진이 없다"); return }
        let spot = photos.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: newest.frame.midX, dy: newest.frame.midY))
        spot.tap()
        pause(2)
        if hittable(photos, shareLabels) == nil && photos.tabBars.firstMatch.exists && photos.tabBars.firstMatch.isHittable { spot.tap() }   // 첫 누름이 먹지 않고 격자에 남아 있으면 한 번 더
        waitFor(20, "사진의 공유 단추") { hittable(photos, shareLabels) != nil }
        hittable(photos, shareLabels)?.tap()
    }

    private let shareLabels = ["공유", "Share", "PUOneUpBarButtonItemIdentifierShare", "square.and.arrow.up"]

    /// 떠 있는 공유 시트에서 «Lively» 를 고른다 — 앱 줄에 없으면 «더 보기» 에서.
    private func pickLively(_ host: XCUIApplication, sheetShot: String) {
        let lively = host.cells.matching(NSPredicate(format: "label BEGINSWITH 'Lively'")).firstMatch
        let anyApp = host.cells.matching(NSPredicate(format: "label IN %@", ["메시지", "Messages", "미리 알림", "Reminders", "메일", "Mail", "더 보기", "More", "메모", "Notes"])).firstMatch
        waitFor(30, "공유 시트의 앱 줄") { lively.exists || anyApp.exists }
        pause(1)
        for _ in 0..<6 where !(lively.exists && lively.isHittable) {
            let y = (lively.exists ? lively : anyApp).frame.midY
            let w = host.frame.width
            let from = host.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w * 0.85, dy: y))
            from.press(forDuration: 0.05, thenDragTo: host.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w * 0.25, dy: y)))
            pause(0.8)
        }
        if !(lively.exists && lively.isHittable) {
            let more = host.cells.matching(NSPredicate(format: "label IN %@", ["더 보기", "More"])).firstMatch
            if more.exists { more.tap(); pause(1.5) }
        }
        shot(sheetShot)
        dump(sheetShot, host)
        XCTAssertTrue(lively.exists && lively.isHittable, "공유 시트에 «Lively» 가 없다")
        lively.tap()
    }

    /// 우리 창의 단추 — 뒤에 가린 공유 시트에도 이름이 «닫기» 인 단추(header.closeButton)가 그대로 남아 있어, 이름만으로 고르면 그쪽을 누른다.
    private func ours(_ host: XCUIApplication, _ label: String) -> XCUIElement {
        host.buttons.matching(NSPredicate(format: "label == %@ AND identifier != 'header.closeButton'", label)).firstMatch
    }

    /// «Lively» 를 누른 뒤 작은 홈이 보일 때까지 — 걸린 초를 남긴다. 공유 창은 열 때마다 화면을 새로 받아, 느려지면 여기서 먼저 드러난다.
    private func waitMiniHome(_ host: XCUIApplication, timeNote: String) -> XCUIElement {
        let title = text(host, contains: "라이블리에 보내기"), from = Date()
        waitFor(60, "작은 홈의 제목") { title.exists }
        note(timeNote, String(format: "%.1f", Date().timeIntervalSince(from)))
        return title
    }

    private func text(_ host: XCUIApplication, contains s: String) -> XCUIElement {
        host.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    // ── 1. 로그인한 적이 없는 휴대폰 ───────────────────────────────────────────

    func test1_signedOutSheetSaysOpenTheApp() {
        sharePhoto()
        pickLively(photos, sheetShot: "e0-share-sheet")
        let msg = text(photos, contains: "라이블리 앱에서 먼저 로그인해 주세요")
        waitFor(30, "로그인 안내") { msg.exists }
        shot("e1-signed-out")
        dump("e1-signed-out", photos)
        let close = ours(photos, "닫기")
        XCTAssertTrue(close.exists)
        close.tap()
        waitFor(10, "공유 창이 닫힘") { !msg.exists }
        shot("e2-closed")
    }

    // ── 2. 앱에서 로그인 ──────────────────────────────────────────────────────

    func test2_signInToTheApp() throws {
        try XCTSkipIf(env("QA_EMAIL").isEmpty || env("QA_PASSWORD").isEmpty, "시험 계정이 없다")
        current = app
        app.launch()
        let start = app.buttons["라이블리에 로그인"].firstMatch
        waitFor(60, "앱 시작 화면") { start.exists && start.isHittable }
        shot("a0-app-start")
        quiet = true
        let email = app.textFields.firstMatch
        //  로그인 창(시스템 사파리 부품)이 빈 채로 멈추는 때가 있다(실행 51106571027 · 인텔 맥) — 앱을 다시 켜 새로 연다. 몇 번 만에 열렸는지는 남긴다.
        for n in 1...3 {
            start.tap()
            if appears(60, { email.exists }) { note("login-opens", "\(n)"); break }
            if n == 3 { XCTFail("세 번 열어도 보이지 않았다: 로그인 화면의 이메일 칸"); return }
            app.terminate()
            app.launch()
            waitFor(60, "앱 시작 화면") { start.exists && start.isHittable }
        }
        pause(1.5)
        if !focused(email) { email.tap(); pause(1) }
        email.typeText(env("QA_EMAIL"))
        let pw = app.secureTextFields.firstMatch
        //  키보드 위 띠가 비밀번호 칸을 가려 눌러도 초점이 안 갈 수 있다 — 차례로: 칸 누르기 · 띠의 ∨(다음 칸) · 엔터(빈 칸으로 초점이 간다).
        if pw.isHittable { pw.tap(); pause(0.8) }
        if !focused(pw) { app.coordinate(withNormalizedOffset: CGVector(dx: 94.0 / 402.0, dy: 505.0 / 874.0)).tap(); pause(0.8) }
        if !focused(pw) { email.typeText("\n"); pause(0.8) }
        XCTAssertTrue(focused(pw), "비밀번호 칸에 초점이 가지 않는다")
        pw.typeText(env("QA_PASSWORD") + "\n")
        //  로그인 → (이 계정으로 계속) → 앱으로 돌아와 워크스페이스. 처음 방문의 안내와 알림 허용을 넘긴다.
        let apps = app.buttons["모든 앱"].firstMatch, composer = app.textViews.firstMatch   // 폰 개편판에는 맨 윗줄의 [모든 앱] 이 없어 홈의 글 칸도 본다
        //  [끝내기] 가 맨 앞이다 — «처음 설정을 여기서 끝낼까요?» 가 떠도 뒤의 [나중에 할게요] 가 눌린다고 나와, 뒤에 두면 그것만 되풀이해 누른다.
        //  시험 서버가 다시 켜지는 중이거나 밀리면 «워크스페이스를 불러오는 중입니다» 에서 멈춘다(실행 51257225696 의 2번째 시도) — 앱을 껐다 켜기를 두 번까지. 횟수를 남긴다.
        let booting = text(app, contains: "워크스페이스를 불러오는 중입니다")
        var bootSince: Date?, reopened = 0
        defer { note("home-reopens", "\(reopened)") }
        waitFor(270, "워크스페이스 홈") {
            //  알림 허용 창이 먼저다 — 떠 있는 동안 뒤의 화면은 «불러오는 중» 에 머문다(실행 51263729046).
            if let b = hittable(springboard, ["허용", "Allow", "열기", "Open", "나중에", "지금 안 함", "Not Now"]) { b.tap(); return false }
            if booting.exists {
                let since = bootSince ?? Date()
                bootSince = since
                if reopened < 2 && Date().timeIntervalSince(since) > 45 * slow {
                    reopened += 1
                    shot("a1-stuck-\(reopened)")
                    app.terminate()
                    app.launch()
                    bootSince = nil
                }
                return false
            }
            bootSince = nil
            if let b = hittable(app, ["끝내기", "지금 안 함", "Not Now", "계속", "건너뛰기", "나중에 할게요", "닫기", "브라우저에서 사용"]) { b.tap(); return false }
            return (apps.exists && apps.isHittable) || (composer.exists && composer.isHittable)
        }
        quiet = false
        pause(4)
        if let b = hittable(springboard, ["허용", "Allow"]) { b.tap(); pause(1) }
        shot("a1-app-home")
        dump("a1-app-home", app)
        //  앱을 떠날 때 공유 창 몫을 다시 옮긴다.
        XCUIDevice.shared.press(.home)
        pause(3)
    }

    private func focused(_ e: XCUIElement) -> Bool { e.exists && (e.value(forKey: "hasKeyboardFocus") as? Bool ?? false) }

    // ── 3. 사진 → 작은 홈 → 보내기 ─────────────────────────────────────────────

    func test3_photoToMiniHomeAndSend() throws {
        try XCTSkipIf(env("QA_EMAIL").isEmpty, "시험 계정이 없다")
        sharePhoto()
        pickLively(photos, sheetShot: "b1-share-sheet")
        let title = waitMiniHome(photos, timeNote: "b2-open-seconds")
        pause(0.6)   // 창은 0.18초에 걸쳐 나타난다 — 바로 찍으면 하얗게 남는다
        shot("b2-mini-home")
        dump("b2-mini-home", photos)
        let titleTop = title.frame.minY
        let send = ours(photos, "보내기")
        XCTAssertTrue(send.exists, "보내기 단추")
        XCTAssertTrue(ours(photos, "취소").exists, "취소 단추")
        //  올리는 동안 타일의 ✕ 는 «올리기 취소», 다 올라가면 «첨부 빼기» 다 — 실패하면 타일이 사라져 여기서 걸린다.
        let uploaded = photos.buttons.matching(NSPredicate(format: "label BEGINSWITH '첨부 빼기'")).firstMatch
        waitFor(60, "사진이 다 올라감") { uploaded.exists }
        shot("b3-uploaded")
        let input = photos.textViews.firstMatch
        XCTAssertTrue(input.exists, "글 칸")
        input.tap()
        let said = "공유 시험 \(Int(Date().timeIntervalSince1970) % 1_000_000)"   // 앞선 시험이 만든 세션을 이번 것으로 읽지 않게 번호를 붙인다
        input.typeText("\(said): 이 사진 설명해 줘")
        pause(1)
        shot("b4-typed")
        dump("b4-typed", photos)
        let keyboard = photos.keyboards.firstMatch.exists
        let pushed = titleTop - title.frame.minY   // 키보드가 문서를 밀어 올린 만큼 — 판정은 맨 끝에서(보내기까지의 사진을 먼저 남긴다)
        send.tap()
        let done = text(photos, contains: "보냈어요")
        let login = photos.buttons["중앙 컴퓨터에 로그인"].firstMatch
        waitForAnswer("보냈어요 또는 AI 로그인 안내", noticeShot: "b5-central-notice") { done.exists || login.exists }
        if login.exists {
            //  시험 계정에는 AI 로그인이 없다 — 안내가 뜨고, 단추를 누르면 앱에서 하라고 말하고, 쓰던 글과 첨부는 남는다.
            pause(0.6)
            shot("b5-login-needed")
            login.tap()
            waitFor(10, "앱에서 로그인하라는 말") { text(photos, contains: "라이블리 앱을 열어").exists }
            shot("b5-login-told")
            dump("b5-login-told", photos)
            XCTAssertTrue(((input.value as? String) ?? "").contains(said), "쓰던 글이 사라졌다")
            //  로그인 여부를 서버가 알 수 없는 AI 로 바꾸면 그대로 보낸다(세션이 열리고 첫 지시가 실리는 데까지가 이 시험의 몫이다).
            pickAi("Antigravity")
            send.tap()
            waitForAnswer("보냈어요", noticeShot: "") { done.exists }
        }
        shot("b6-sent")
        waitFor(15, "공유 창이 닫힘") { !done.exists && !title.exists }
        shot("b7-closed")
        //  세션이 정말 생겼나 — 앱에서 본다.
        current = app
        app.activate()
        pause(6)
        shot("b8-app-after")
        dump("b8-app-after", app)
        let link = app.links.matching(NSPredicate(format: "label CONTAINS %@", said)).firstMatch
        let listed = { self.text(self.app, contains: said).exists || link.exists }
        if !appears(40, listed) {
            //  세션이 안 만들어진 것과, 만들어졌는데 홈만 안 맞춰진 것은 다른 고장이다 — [세션] 목록에서 가른다.
            shot("b9-home-without-it")
            hittable(app, ["세션"])?.tap()
            let made = appears(30, listed)
            shot("b9-session-list")
            dump("b9-session-list", app)
            XCTFail(made ? "세션은 만들어졌는데 앱 홈의 최근 세션에 보이지 않는다" : "세션 목록에도 보낸 것이 없다")
            return
        }
        shot("b9-app-session-listed")
        //  눌러서 연다 — 보낸 글과 사진이 그 세션에 실렸는지 눈으로 본다(시험 계정엔 AI 로그인이 없어 답까지는 못 본다).
        if link.exists && link.isHittable { link.tap() } else { text(app, contains: said).tap() }
        pause(20)
        shot("b10-session-opened")
        dump("b10-session-opened", app)
        XCTAssertTrue(keyboard, "화면 키보드가 뜨지 않아 밀림을 볼 수 없었다")
        XCTAssertLessThan(abs(pushed), 4, "키보드가 올라오면 공유 창의 제목과 [취소] 가 밀려 잘린다")
    }

    /// 보내기를 누른 뒤의 답을 기다린다 — 내 컴퓨터가 없는 계정에 뜨는 «중앙 컴퓨터에서 열려요» 안내는 넘긴다.
    private func waitForAnswer(_ what: String, noticeShot: String, _ check: () -> Bool) {
        waitFor(90, what) {
            if let b = hittable(photos, ["중앙 컴퓨터로 시작"]) {
                if !noticeShot.isEmpty { pause(0.6); shot(noticeShot) }
                b.tap(); pause(1); return false
            }
            return check()
        }
    }

    /// 작은 홈의 «실행 설정» 을 펴고 AI 를 고른다.
    private func pickAi(_ name: String) {
        photos.swipeUp()
        let toggle = photos.buttons["실행 설정"].firstMatch
        waitFor(10, "실행 설정") { toggle.exists && toggle.isHittable }
        toggle.tap()
        let box = photos.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '어느 회사 모델로'")).firstMatch
        waitFor(10, "AI 고르기 칸") { box.exists && box.isHittable }
        shot("b5-run-settings")
        box.tap()
        let item = photos.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND (elementType == %lu OR elementType == %lu)", name, XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.menuItem.rawValue)).firstMatch
        waitFor(10, "\(name) 선택지") { item.exists && item.isHittable }
        shot("b5-run-choices")
        item.tap()
        pause(1)
    }
    // ── 4. 사파리 주소 → 글 칸 ─────────────────────────────────────────────────

    func test4_safariLinkFillsTheText() throws {
        try XCTSkipIf(env("QA_EMAIL").isEmpty, "시험 계정이 없다")
        current = safari
        safari.activate()   // launch 는 사파리를 껐다 켜서, 방금 연 주소 대신 앞서 보던 탭이 되살아난다
        pause(3)
        waitFor(40, "사파리의 공유 단추") {
            if let b = hittable(safari, ["계속", "Continue", "닫기", "Close"]) { b.tap(); return false }
            return hittable(safari, ["공유", "Share", "ShareButton"]) != nil || hittable(safari, ["더 보기", "More", "MoreMenuButton"]) != nil
        }
        if hittable(safari, ["공유", "Share", "ShareButton"]) == nil { hittable(safari, ["더 보기", "More", "MoreMenuButton"])?.tap(); pause(1) }
        hittable(safari, ["공유", "Share", "ShareButton"])?.tap()
        pickLively(safari, sheetShot: "c0-share-sheet")
        let title = waitMiniHome(safari, timeNote: "c1-open-seconds")
        pause(1.5)
        shot("c1-link")
        dump("c1-link", safari)
        let input = safari.textViews.firstMatch
        XCTAssertTrue(((input.value as? String) ?? "").contains("example.com"), "글 칸에 주소가 없다: \(input.value ?? "")")
        ours(safari, "취소").tap()
        waitFor(10, "공유 창이 닫힘") { !title.exists }
        shot("c2-cancelled")
    }

    // ── 5 · 6. 앱 안의 «내려받기» → iOS 공유 창 → 파일에 저장 ────────────────────

    /// [자료] 탭에서 파일 하나를 골라 내려받는다.
    func test5_downloadFromSources() throws {
        try XCTSkipIf(env("QA_EMAIL").isEmpty, "시험 계정이 없다")
        openApp()
        hittable(app, ["자료"])?.tap()
        pause(8)
        shot("g1-sources")
        dump("g1-sources", app)
        //  줄은 role=listitem 인 링크라 «링크» 로 잡히지 않는다 — 줄 안의 파일 이름 글자를 누른다.
        let row = app.staticTexts.matching(NSPredicate(format: "label MATCHES[c] %@", fileName)).firstMatch
        waitFor(40, "[자료] 의 파일 줄") { row.exists && row.isHittable }
        row.tap()
        pause(4)
        dump("g2-source", app)
        download("g")
    }

    /// 사진을 붙여 보낸 세션의 자료 칸에서 그 사진을 내려받는다(3번 시험이 만든 세션).
    func test6_downloadFromSessionFiles() throws {
        try XCTSkipIf(env("QA_EMAIL").isEmpty, "시험 계정이 없다")
        openApp()
        hittable(app, ["홈"])?.tap()
        let link = app.links.matching(NSPredicate(format: "label CONTAINS '공유 시험'")).firstMatch
        waitFor(40, "홈의 최근 세션") { link.exists && link.isHittable }
        link.tap()
        waitFor(60, "세션 자료 단추") { hittable(app, ["세션 자료 열기"]) != nil }
        pause(3)
        hittable(app, ["세션 자료 열기"])?.tap()
        pause(5)
        shot("h1-session-files")
        dump("h1-session-files", app)
        //  iOS 는 길게 눌러도 메뉴가 뜨지 않는다 — 파일 칸의 오른쪽 위에 붙은 [⋯](«이름 더 보기»)로 연다.
        //  파일 칸은 안의 글과 단추가 한 덩어리로 읽혀 [⋯] 가 «버튼» 으로 따로 잡히지 않는다(실행 52111883191) — 덩어리 안의 자리를 누른다.
        let tile = app.descendants(matching: .any).matching(NSPredicate(format: "label MATCHES[c] %@ AND label ENDSWITH '더 보기'", ".*\\.(png|jpe?g|heic).*")).firstMatch
        waitFor(30, "자료 칸의 파일과 [⋯]") { tile.exists && tile.isHittable }
        tile.coordinate(withNormalizedOffset: CGVector(dx: 0.84, dy: 0.13)).tap()
        pause(1.5)
        dump("h2-menu", app)
        download("h")
    }

    private let fileName = ".*\\.(png|jpe?g|heic|pdf|md|txt|html|csv).*"

    /// 앱을 새로 켜 홈에 선다 — 앱은 마지막에 보던 자리에서 다시 열리고, 세션 화면에는 탭 막대가 없다(실행 52100454972).
    private func openApp() {
        current = app
        app.terminate()
        app.launch()
        waitFor(120, "앱의 탭 막대") {
            if let b = hittable(springboard, ["허용", "Allow", "나중에", "지금 안 함", "Not Now"]) { b.tap(); return false }
            let home = app.links["홈으로"].firstMatch
            if home.exists && home.isHittable { home.tap(); pause(2); return false }
            return hittable(app, ["자료"]) != nil
        }
        pause(3)
    }

    /// 보이는 [내려받기] 를 누르고, 공유 창에서 «파일에 저장» 을 끝까지 한다.
    private func download(_ tag: String) {
        let any = app.descendants(matching: .any).matching(NSPredicate(format: "label == '내려받기' OR label == '다운로드'")).firstMatch
        waitFor(30, "내려받기 단추") { any.exists && any.isHittable }
        shot("\(tag)2-before")
        any.tap()
        let toFiles = app.cells.matching(NSPredicate(format: "label IN %@", ["파일에 저장", "Save to Files"])).firstMatch
        let sheet = app.otherElements["ActivityListView"].firstMatch
        waitFor(40, "공유 창") {
            //  받는 데 오래 걸렸으면 [저장] 카드가 남는다 — 그것도 정상이다.
            if !sheet.exists, let b = hittable(app, ["저장"]) { shot("\(tag)3-card"); b.tap(); return false }
            return sheet.exists
        }
        pause(1.5)
        shot("\(tag)3-share-sheet")
        dump("\(tag)3-share-sheet", app)
        for _ in 0..<3 where !(toFiles.exists && toFiles.isHittable) { app.swipeUp(); pause(1) }
        waitFor(5, "공유 창의 «파일에 저장»") { toFiles.exists }
        toFiles.tap()
        pause(5)
        shot("\(tag)4-files")
        dump("\(tag)4-files", app)
        waitFor(20, "파일 앱의 [저장]") { hittable(app, ["저장", "Save"]) != nil }
        hittable(app, ["저장", "Save"])?.tap()
        waitFor(20, "저장하고 닫힘") { !sheet.exists && hittable(app, ["저장", "Save"]) == nil }
        pause(1)
        shot("\(tag)5-saved")
        XCTAssertEqual(app.state, .runningForeground, "저장한 뒤 앱이 꺼졌다")
        XCTAssertFalse(text(app, contains: "못했어요").exists, "저장하지 못했다는 알림이 떴다")
    }
}
