import XCTest

/// #6761 — the same taps on the old and the new build. Coordinates, not identifiers: the
/// old build swaps its header for a web one, so its elements do not survive the first tap.
final class ChromeFlowTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "io.lvly.app")
    private var dir: String { ProcessInfo.processInfo.environment["SHOT_DIR"] ?? NSTemporaryDirectory() }

    private func shot(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/" + name + ".png"))
    }
    private func tap(_ x: CGFloat, _ y: CGFloat) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }
    private func rest(_ s: TimeInterval) { Thread.sleep(forTimeInterval: s) }
    private func ready() {
        app.launch()
        XCTAssertTrue(app.navigationBars.buttons.firstMatch.waitForExistence(timeout: 180), "system bar never appeared")
        rest(4)
    }

    func test1_warm() { ready(); shot("0-warm") }

    func test2_flow() {
        ready()
        let width = app.frame.width
        shot("1-home")
        tap(60, 90); rest(1.6); shot("2-workspace")
        tap(200, 170); rest(1.8); shot("3-workspace-closed")
        tap(width - 38, 90); rest(1.6); shot("4-avatar")
        tap(100, 200); rest(1.8); shot("5-avatar-closed")
        tap(width - 38, 90); rest(1.4)
        let settings = app.buttons["내 설정"].firstMatch
        if settings.exists { settings.tap(); rest(2); shot("6-settings") }
        print("BAR " + app.navigationBars.buttons.allElementsBoundByIndex.map { "\($0.label) \($0.frame)" }.joined(separator: " | "))
    }

    func test3_dark() {
        ready(); shot("7-dark-home")
        tap(app.frame.width - 38, 90); rest(1.6); shot("8-dark-avatar")
    }

    func test4_longName() {
        ready()
        let width = Int(app.frame.width)
        shot("9-long-\(width)")
        print("BAR " + app.navigationBars.buttons.allElementsBoundByIndex.map { "\($0.label) \($0.frame)" }.joined(separator: " | "))
        XCTAssertTrue(app.navigationBars.buttons.allElementsBoundByIndex.contains { $0.label.contains("이름이 아주 긴") }, "the long name never reached the bar")
        let avatar = app.navigationBars.buttons["내 프로필과 설정"]
        XCTAssertTrue(avatar.exists, "avatar folded at \(width)")
        guard avatar.exists else { return }
        avatar.tap(); rest(4); shot("9-long-\(width)-menu")
        XCTAssertTrue(app.buttons["내 설정"].firstMatch.exists, "menu did not open at \(width)")
    }
}
