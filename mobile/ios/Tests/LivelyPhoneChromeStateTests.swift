import XCTest
import UIKit
import WebKit

// The actual native controller/container/dock compile into this hostless XCTest
// bundle. Only Capacitor's app boot and the asynchronous JS reply are substituted.
final class LivelyBridgeViewController: UIViewController {
    let webView = WKWebView(frame: .zero)
    override func loadView() { view = webView }
}

@available(iOS 26.0, *)
final class LivelyPhoneChromeStateTests: XCTestCase {
    private final class Fixture {
        let url = URL(string: "https://unit.app.lvly.io/ui/")!
        let bridge = LivelyBridgeViewController()
        let content: LivelyPhoneContentController
        let navigation: LivelyPhoneNavigationController
        let dock = LivelyDockController()
        let controller: LivelyPhoneChromeController
        var replies: [(String, (Bool) -> Void)] = []
        var events: [(String, [String: Any])] = []

        init() {
            content = LivelyPhoneContentController(bridge: bridge)
            navigation = LivelyPhoneNavigationController(rootViewController: content)
            navigation.setNavigationBarHidden(true, animated: false)
            content.loadViewIfNeeded()
            controller = LivelyPhoneChromeController(webView: bridge.webView, navigation: navigation, content: content, dock: dock) { url in
                url.scheme == "https" && url.host == "unit.app.lvly.io" && url.path.hasPrefix("/ui")
            }
            controller.testDocumentURL = url
            controller.testVerifyDocument = { [weak self] id, reply in self?.replies.append((id, reply)) }
            controller.testEventSink = { [weak self] event, detail in self?.events.append((event, detail)) }
        }

        func send(_ seq: Int, id: String = "doc-a", terminal: Bool = false, search: Bool = false, theme: String = "light",
                  dock: Bool = true, workspaceOpen: Bool? = nil, dim: [String: Any]? = nil, menu: [String: Any]? = nil, workspace: String = "Lively", sideOpen: Bool? = nil) {
            let face: [String: Any] = ["text": "L", "background": "#153D33", "foreground": "#FFFFFF"]
            var profile: [String: Any] = ["name": "내 프로필", "face": face]
            profile["menu"] = menu
            var header: [String: Any] = ["background": "#D0F5EB", "workspace": ["name": workspace, "face": face], "profile": profile, "canSide": true, "canAside": true]
            header["sideOpen"] = sideOpen
            var state: [String: Any] = [
                "version": 1, "type": "state", "documentId": id, "seq": seq,
                "theme": theme, "headerVisible": true, "dockVisible": dock, "terminal": terminal, "page": "home",
                "header": header,
                "search": ["open": search, "query": "", "placeholder": "검색", "focusSeq": seq, "editSeq": 0],
            ]
            state["workspaceOpen"] = workspaceOpen
            state["dim"] = dim
            controller.testReceiveState(state, sourceURL: url)
        }
    }

    /// The controller finishes a dismissal on a later main-queue turn. One slow turn can use up
    /// a fixed delay before that work runs, so wait for the work itself, with a limit.
    private func settle(_ f: Fixture, file: StaticString = #filePath, line: UInt = #line) {
        let limit = Date(timeIntervalSinceNow: 3)
        while f.controller.testSearchDismissing, Date() < limit { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)) }
        XCTAssertFalse(f.controller.testSearchDismissing, "dismissal never settled", file: file, line: line)
    }

    func testConsecutiveStatesBeforeFirstDocumentVerificationKeepNewestState() {
        let f = Fixture()
        f.send(1)
        f.send(2, terminal: true)
        XCTAssertEqual(f.replies.count, 2)
        f.replies[0].1(true)
        f.replies[1].1(true)
        XCTAssertEqual(f.controller.testState.seq, 2)
        XCTAssertTrue(f.controller.testState.terminal)
        XCTAssertEqual(f.content.statusStyle, .darkContent)
        f.send(3, terminal: true, theme: "dark")
        f.replies[2].1(true)
        XCTAssertEqual(f.content.statusStyle, .lightContent)
    }

    func testOutOfOrderVerificationCannotRollBackNewerState() {
        let f = Fixture()
        f.send(1)
        f.send(2, terminal: true)
        f.replies[1].1(true)
        f.replies[0].1(true)
        XCTAssertEqual(f.controller.testState.seq, 2)
        XCTAssertTrue(f.controller.testState.terminal)
    }

    func testSameURLReloadRejectsOldPendingCompletionAndAcceptsNewDocument() {
        let f = Fixture()
        f.send(9, terminal: true)
        f.controller.testNavigate() // Same URL, new JS world.
        f.send(1, id: "doc-b")
        f.replies[0].1(true) // Even a formerly valid reply is now from an invalidated generation.
        XCTAssertNil(f.controller.testState.documentId)
        f.replies[1].1(true)
        XCTAssertEqual(f.controller.testState.documentId, "doc-b")
        XCTAssertEqual(f.controller.testState.seq, 1)
        XCTAssertFalse(f.controller.testState.terminal)
    }

    func testCurrentJSDocumentMismatchNeverAdoptsState() {
        let f = Fixture()
        f.send(1)
        f.replies[0].1(false)
        XCTAssertNil(f.controller.testState.documentId)
        XCTAssertEqual(f.controller.testState.seq, -1)
    }

    func testNativeSearchCancellationEmitsScopedCloseAndAcceptsConsecutiveCloseState() {
        let f = Fixture()
        f.send(1, search: true)
        f.send(2, search: false)
        f.replies[0].1(true)
        XCTAssertTrue(f.controller.testState.searchOpen)
        f.controller.searchBarCancelButtonClicked(UISearchBar())
        XCTAssertTrue(f.controller.testState.closing)
        let close = f.events.last { $0.0 == "lively:native-phone-search" && $0.1["action"] as? String == "close" }
        XCTAssertEqual(close?.1["documentId"] as? String, "doc-a")
        f.replies[1].1(true)
        XCTAssertEqual(f.controller.testState.seq, 2)
        // The web ACK can arrive while UIKit is still removing its search row.
        let search = f.controller.testSearchController
        XCTAssertTrue(f.content.navigationItem.searchController === search)
        search.isActive = false
        f.controller.didDismissSearchController(search)
        XCTAssertTrue(f.content.navigationItem.searchController === search)
        settle(f)
        XCTAssertNil(f.content.navigationItem.searchController)
        XCTAssertFalse(f.controller.testState.searchOpen)
        XCTAssertFalse(f.controller.testState.closing)
    }

    // #6761: the bar used to leave whenever a sheet opened, and the page jumped 62pt.
    func testWorkspaceSheetKeepsBarAndOnlyPutsDockAway() {
        let f = Fixture()
        f.send(1); f.replies[0].1(true)
        XCTAssertFalse(f.navigation.isNavigationBarHidden)
        XCTAssertTrue(f.dock.isShown)
        f.send(2, dock: false, workspaceOpen: true, dim: ["color": "#15233B", "alpha": 0.42]); f.replies[1].1(true)
        XCTAssertFalse(f.navigation.isNavigationBarHidden)
        XCTAssertFalse(f.dock.isShown)
        XCTAssertEqual(f.content.additionalSafeAreaInsets.top, 8)
        f.send(3); f.replies[2].1(true)
        XCTAssertTrue(f.dock.isShown)
        XCTAssertFalse(f.dock.view.isHidden)
    }

    func testWorkspaceCapsuleHoldsFaceNameAndUsesSystemGlass() throws {
        let f = Fixture()
        f.send(1); f.replies[0].1(true)
        let item = try XCTUnwrap(f.content.navigationItem.leftBarButtonItem)
        XCTAssertFalse(item.hidesSharedBackground)
        let button = try XCTUnwrap(item.customView as? LivelyWorkspaceButton)
        XCTAssertEqual(button.name.text, "Lively")
        XCTAssertEqual(button.name.font.pointSize, 22, accuracy: 4)
        XCTAssertNotNil(button.face.image)
    }

    func testLongWorkspaceNameLeavesRoomForMenuAndAvatar() throws {
        for width: CGFloat in [375, 402, 440] {
            let f = Fixture()
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 874))
            window.rootViewController = f.navigation
            window.isHidden = false
            f.send(1, workspace: "이름이 아주 긴 워크스페이스 이름이 아주 긴 워크스페이스"); f.replies[0].1(true)
            f.controller.geometryDidChange()
            window.layoutIfNeeded()
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
            let bar = f.navigation.navigationBar
            let items = try XCTUnwrap(f.content.navigationItem.rightBarButtonItems)
            let name = try XCTUnwrap(f.content.navigationItem.leftBarButtonItem?.frame(in: bar))
            let avatar = try XCTUnwrap(items[0].frame(in: bar), "avatar folded away at \(width)")
            let menu = try XCTUnwrap(items[1].frame(in: bar), "menu folded away at \(width)")
            print("LONGNAME \(width) name=\(name) menu=\(menu) avatar=\(avatar)")
            XCTAssertLessThan(name.maxX, menu.minX, "\(width)")
            XCTAssertLessThanOrEqual(menu.maxX, avatar.minX + 1, "\(width)")
            XCTAssertLessThanOrEqual(avatar.maxX, width, "\(width)")
            window.isHidden = true
        }
    }

    func testAvatarUsesSystemMenuFromPageAndStaysAButtonForOlderPages() throws {
        let f = Fixture()
        f.send(1); f.replies[0].1(true)
        let avatar = try XCTUnwrap(f.content.navigationItem.rightBarButtonItems?.first)
        XCTAssertNil(avatar.menu)
        XCTAssertNotNil(avatar.action)
        f.send(2, menu: ["title": "검토 사용자", "subtitle": "runtime@example.test", "items": [
            ["action": "settings", "title": "내 설정", "symbol": "gearshape"], ["action": "guide", "title": "사용 가이드", "symbol": "book"],
        ]])
        f.replies[1].1(true)
        XCTAssertNil(avatar.action)
        let groups = try XCTUnwrap(avatar.menu?.children as? [UIMenu])
        XCTAssertEqual(groups.map { $0.children.map(\.title) }, [["검토 사용자"], ["내 설정", "사용 가이드"]])
        XCTAssertTrue(groups.allSatisfy { $0.options.contains(.displayInline) })
        f.send(3, menu: ["title": "검토 사용자", "subtitle": "", "items": [["action": "javascript:x", "title": "x", "symbol": "x"]]])
        f.replies[2].1(true)
        XCTAssertNil(avatar.menu)
    }

    func testExternalPageUsesHomeInsteadOfLeavingPreviousSystemDockSelection() {
        let dock = LivelyDockController()
        dock.update(visible: true, page: "sources", style: .light)
        XCTAssertEqual(dock.selectedIndex, 3)
        XCTAssertNotNil(dock.tabBar.selectedItem)
        dock.update(visible: true, page: nil, style: .light)
        XCTAssertEqual(dock.selectedIndex, 0)
        XCTAssertTrue(dock.selectedViewController === dock.viewControllers?.first)
        XCTAssertTrue(dock.tabBar.selectedItem === dock.viewControllers?.first?.tabBarItem)
        dock.update(visible: true, page: "home", style: .light)
        XCTAssertEqual(dock.selectedIndex, 0)
        XCTAssertNotNil(dock.tabBar.selectedItem)
    }

    func testCompletedDismissalResetInSameTurnReschedulesSettlementForNewDocument() {
        let f = Fixture()
        f.send(1, search: true)
        f.replies[0].1(true)
        let search = f.controller.testSearchController
        search.isActive = false
        // Keep a real UIWindow association while exercising a completed UIKit
        // delegate callback. No visible or key window is needed for this race.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.addSubview(search.searchBar)
        XCTAssertNotNil(search.searchBar.window)
        f.controller.didDismissSearchController(search)
        f.controller.testNavigate()
        f.send(1, id: "doc-b", terminal: true)
        f.replies[1].1(true)
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !f.controller.testSearchDismissing && f.controller.testState.documentId == "doc-b" && f.controller.testState.terminal
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 2), .completed)
        XCTAssertFalse(f.controller.testSearchDismissing)
        XCTAssertEqual(f.controller.testState.documentId, "doc-b")
        XCTAssertEqual(f.controller.testState.seq, 1)
        XCTAssertTrue(f.controller.testState.terminal)
    }

    func testCancelAckThenReopenBeforeDidDismissEmitsOneCloseAndKeepsReopen() {
        let f = Fixture()
        f.send(1, search: true)
        f.replies[0].1(true)
        let search = f.controller.testSearchController
        f.controller.searchBarCancelButtonClicked(search.searchBar)
        f.send(2, search: false)
        f.replies[1].1(true)
        f.send(3, search: true)
        f.replies[2].1(true)
        search.isActive = false
        f.controller.didDismissSearchController(search)
        settle(f)
        XCTAssertEqual(f.events.filter { $0.0 == "lively:native-phone-search" && $0.1["action"] as? String == "close" }.count, 1)
        XCTAssertEqual(f.controller.testState.seq, 3)
        XCTAssertTrue(f.controller.testState.searchOpen)
        XCTAssertTrue(f.content.navigationItem.searchController === search)
    }

    private func lastReady(_ f: Fixture) -> [String: Any]? { f.events.last { $0.0 == "lively:native-phone-ready" }?.1 }

    func testPhonesWithoutAFoldNeverMentionBars() {
        let f = Fixture()
        f.send(1)
        f.replies[0].1(true)
        XCTAssertNotNil(lastReady(f))
        XCTAssertNil(lastReady(f)?["bars"])
        XCTAssertNil(lastReady(f)?["fold"])
    }

    func testSideBarsKeepTheHeaderOverATerminalAndReturnOnUnfold() {
        let f = Fixture()
        f.send(1, terminal: true)
        f.replies[0].1(true)
        XCTAssertTrue(f.navigation.isNavigationBarHidden)
        let capsule = f.content.navigationItem.leftBarButtonItem
        XCTAssertNotNil(capsule?.customView)

        f.content.testPlacement = LivelyBarPlacement(side: true, folds: true, fold: nil)
        f.controller.geometryDidChange()
        XCTAssertFalse(f.navigation.isNavigationBarHidden)
        XCTAssertNil(f.content.navigationItem.leftBarButtonItem?.customView)
        XCTAssertNotNil(f.content.navigationItem.leftBarButtonItem?.image)
        XCTAssertEqual(f.content.navigationItem.leftBarButtonItem?.title, "Lively")
        XCTAssertEqual(f.content.additionalSafeAreaInsets.top, 0)
        XCTAssertEqual(lastReady(f)?["bars"] as? String, "side")
        XCTAssertNil(lastReady(f)?["fold"])

        f.content.testPlacement = LivelyBarPlacement(side: false, folds: true, fold: nil)
        f.controller.geometryDidChange()
        XCTAssertTrue(f.navigation.isNavigationBarHidden)
        XCTAssertTrue(f.content.navigationItem.leftBarButtonItem === capsule)
        XCTAssertEqual(lastReady(f)?["bars"] as? String, "top")
    }

    /// #7016: the bar's background showed as a mint band across the top of every page on an open iPhone Duo.
    func testSideBarsLeaveNoBandAboveThePage() throws {
        let f = Fixture()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 951, height: 669))
        window.rootViewController = f.navigation
        window.isHidden = false
        defer { window.isHidden = true }
        // Stands in for the strip the system takes at the top; without it both layouts would start at zero.
        f.navigation.additionalSafeAreaInsets.top = 24
        let mint = UIColor(red: 208.0 / 255, green: 245.0 / 255, blue: 235.0 / 255, alpha: 1)
        func top() -> CGFloat { f.navigation.view.layoutIfNeeded(); f.content.view.layoutIfNeeded(); return f.bridge.view.convert(f.bridge.view.bounds, to: nil).minY }
        func bar() -> UINavigationBarAppearance { f.navigation.navigationBar.standardAppearance }

        f.send(1)
        f.replies[0].1(true)
        XCTAssertGreaterThan(top(), 0)
        XCTAssertEqual(bar().backgroundColor, mint)

        f.content.testPlacement = LivelyBarPlacement(side: true, folds: true, fold: nil)
        f.controller.geometryDidChange()
        XCTAssertEqual(top(), 0)
        XCTAssertNil(bar().backgroundColor)
        XCTAssertNil(bar().backgroundEffect)
        XCTAssertEqual(f.content.view.backgroundColor, mint)

        // A terminal and a page change must not bring it back.
        f.send(2, terminal: true); f.replies[1].1(true)
        XCTAssertEqual(top(), 0)
        f.send(3, theme: "dark"); f.replies[2].1(true)
        XCTAssertEqual(top(), 0)
        XCTAssertNil(bar().backgroundColor)

        f.content.testPlacement = LivelyBarPlacement(side: false, folds: true, fold: nil)
        f.controller.geometryDidChange()
        XCTAssertGreaterThan(top(), 0)
        XCTAssertEqual(bar().backgroundColor, mint)
    }

    func testHalfOpenHingeReachesThePageOnce() {
        let f = Fixture()
        f.send(1)
        f.replies[0].1(true)
        f.content.testPlacement = LivelyBarPlacement(side: true, folds: true, fold: 455.5...495.5)
        f.controller.geometryDidChange()
        f.controller.geometryDidChange()
        let sent = f.events.filter { $0.0 == "lively:native-phone-ready" && $0.1["fold"] != nil }
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual((sent.first?.1["fold"] as? [String: Double])?["start"], 455.5)
        XCTAssertEqual((sent.first?.1["fold"] as? [String: Double])?["end"], 495.5)
    }

    func testDimAroundThePageLeavesThePageTouchable() {
        let dim = LivelyDimView(frame: CGRect(x: 0, y: 0, width: 466, height: 678))
        dim.hole = CGRect(x: 0, y: 0, width: 382, height: 678)
        dim.layoutIfNeeded()
        XCTAssertFalse(dim.point(inside: CGPoint(x: 100, y: 300), with: nil))
        XCTAssertTrue(dim.point(inside: CGPoint(x: 424, y: 300), with: nil))
        dim.hole = nil
        XCTAssertTrue(dim.point(inside: CGPoint(x: 100, y: 300), with: nil))
    }

    func testMenuOffersToPutTheStandingListAway() {
        let f = Fixture()
        let first = { f.content.navigationItem.rightBarButtonItems?.last?.menu?.children.first?.title }
        f.send(1); f.replies[0].1(true)
        XCTAssertEqual(first(), "탐색 열기")
        f.send(2, sideOpen: true); f.replies[1].1(true)
        XCTAssertEqual(first(), "사이드바 접기")
        f.send(3, sideOpen: false); f.replies[2].1(true)
        XCTAssertEqual(first(), "탐색 열기")
    }
}
