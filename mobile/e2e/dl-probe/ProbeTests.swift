import XCTest

final class ProbeTests: XCTestCase {
    private let spring = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var log = ""
    private var dir: String { ProcessInfo.processInfo.environment["SHOT_DIR"] ?? "/tmp" }
    override func setUp() { continueAfterFailure = true }
    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }
    private func say(_ s: String) { log += s + "\n"; print("PROBE " + s) }
    private func save(_ n: String) { try? log.write(toFile: dir + "/" + n + ".txt", atomically: true, encoding: .utf8) }
    private func shot(_ n: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/" + n + ".png")) }
    private func result(_ a: XCUIApplication) -> String {
        let e = a.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'R:'")).firstMatch
        return e.exists ? e.label : "(none)"
    }
    private func sheet(_ a: XCUIApplication) -> Bool { a.otherElements["ActivityListView"].exists || a.navigationBars["UIActivityContentView"].exists }
    private func act(_ a: XCUIApplication, _ labels: [String]) -> XCUIElement? {
        for l in labels {
            for q in [a.cells, a.buttons] { let e = q.matching(NSPredicate(format: "label == %@", l)).firstMatch; if e.exists { return e } }
        }
        return nil
    }
    private func close(_ a: XCUIApplication) {
        for l in ["닫기", "Close", "header.closeButton"] { let b = a.buttons[l].firstMatch; if b.exists && b.isHittable { b.tap(); pause(1.5); if !sheet(a) { return } } }
        if sheet(a) { a.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap(); pause(1.5) }
    }
    private func press(_ a: XCUIApplication, _ n: String, wait: TimeInterval, tag: String) -> Bool {
        let b = a.buttons[n].firstMatch
        guard b.waitForExistence(timeout: 10) else { say("\(tag) \(n): 단추 없음"); return false }
        b.tap()
        let end = Date().addingTimeInterval(wait + 12)
        while Date() < end { if sheet(a) || result(a).contains("err") { break }; pause(0.4) }
        pause(1)
        let cells = a.cells.allElementsBoundByIndex.prefix(40).map { $0.label }.filter { !$0.isEmpty }
        say("\(tag) \(n): sheet=\(sheet(a)) result=\(result(a)) cells=\(cells)")
        return sheet(a)
    }

    func test1_sheets() {
        let a = XCUIApplication(bundleIdentifier: "io.lvly.probe.nokey"); a.launch(); pause(4)
        let info = a.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'I:'")).firstMatch
        say(info.exists ? info.label : "info 없음"); shot("p0")
        for (n, w) in [("blobA", 0.0), ("pdf0", 0.0), ("hwp0", 0.0), ("html0", 0.0), ("csv0", 0.0), ("zip0", 0.0), ("md0", 0.0), ("mp40", 0.0), ("many0", 0.0), ("pdf3", 3.0), ("pdf45", 4.5), ("pdf7", 7.0), ("pdf20", 20.0), ("big", 0.0), ("frBlob", 0.0), ("frBuf", 0.0), ("png0", 0.0)] {
            let up = press(a, n, wait: w, tag: "nokey")
            if n == "pdf0" || n == "png0" || n == "big" { shot("s-\(n)") }
            if n == "png0" { try? a.debugDescription.write(toFile: dir + "/tree-png0.txt", atomically: true, encoding: .utf8) }
            if up { close(a); say("  닫은 뒤 result=\(result(a)) sheet=\(sheet(a)) state=\(a.state.rawValue)") }
            save("log1")
        }
    }
    private func saveImage(_ id: String, _ tag: String) {
        let a = XCUIApplication(bundleIdentifier: id); a.launch(); pause(4)
        guard press(a, "png0", wait: 0, tag: tag) else { save("log-" + tag); return }
        if act(a, ["이미지 저장", "Save Image"]) == nil { a.swipeUp(); pause(1.5) }
        if act(a, ["이미지 저장", "Save Image"]) == nil { for l in ["더 보기", "View More", "More"] { if let m = act(a, [l]), m.isHittable { m.tap(); pause(1.5); break } } }
        shot("save-" + tag + "-1")
        try? a.debugDescription.write(toFile: dir + "/tree-" + tag + ".txt", atomically: true, encoding: .utf8)
        if let s = act(a, ["이미지 저장", "Save Image"]) {
            say("\(tag): 이미지 저장 있음 hittable=\(s.isHittable)"); s.tap(); pause(3); shot("save-" + tag + "-2")
            for l in ["허용", "Allow", "전체 접근 허용", "추가만 허용", "OK", "확인"] { let b = spring.buttons[l].firstMatch; if b.exists { b.tap(); say("\(tag): 허용창 \(l)"); break } }
            pause(4); shot("save-" + tag + "-3")
            say("\(tag): 저장 뒤 state=\(a.state.rawValue) result=\(a.state == .runningForeground ? result(a) : "앱 꺼짐")")
        } else { say("\(tag): 이미지 저장 없음") }
        save("log-" + tag)
    }
    func test2_saveImageNoKey() { saveImage("io.lvly.probe.nokey", "nokey") }
    func test3_saveImageKey() { saveImage("io.lvly.probe.key", "key") }
    func test4_saveToFiles() {
        let a = XCUIApplication(bundleIdentifier: "io.lvly.probe.nokey"); a.launch(); pause(4)
        guard press(a, "pdf0", wait: 0, tag: "files") else { save("log-files"); return }
        let names = ["파일에 저장", "Save to Files"]
        if act(a, names) == nil { a.swipeUp(); pause(1.5) }
        if act(a, names) == nil { for l in ["더 보기", "View More", "More"] { if let m = act(a, [l]), m.isHittable { m.tap(); pause(1.5); break } } }
        shot("files-1")
        guard let s = act(a, names) else { say("files: 파일에 저장 없음"); save("log-files"); return }
        s.tap(); pause(6); shot("files-2")
        try? a.debugDescription.write(toFile: dir + "/tree-files.txt", atomically: true, encoding: .utf8)
        for l in ["저장", "Save", "열기"] { let b = a.buttons[l].firstMatch; if b.exists && b.isHittable { b.tap(); say("files: \(l) 누름"); break } }
        pause(5); shot("files-3"); say("files: result=\(result(a)) state=\(a.state.rawValue)"); save("log-files")
    }
}