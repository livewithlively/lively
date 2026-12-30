import UIKit
import WebKit
import ImageIO

@available(iOS 26.0, *)
final class LivelyPhoneNavigationController: UINavigationController {
    override var childForStatusBarStyle: UIViewController? { topViewController }
    override var childForStatusBarHidden: UIViewController? { topViewController }
}

/// Where the system puts its bars (#6915). iPhone Duo keeps them in one column beside the page;
/// every other iPhone keeps them above and below it. Built with an SDK older than iOS 27.1,
/// or running on an older system, nothing is reported and the app behaves as before.
struct LivelyBarPlacement: Equatable {
    /// The system uses a vertical bar in the current posture.
    var side = false
    /// The display can fold, whether or not it is folded now.
    var folds = false
    /// The strip taken by a half-open hinge, in the web view's own coordinates.
    var fold: ClosedRange<CGFloat>?
    var name: String? { side ? "side" : folds ? "top" : nil }
}

/// Lies under the web view with the same frame, so the hinge is reported in page coordinates.
/// Apple delivers reserved-region changes during layout; reading them there keeps them current.
@available(iOS 26.0, *)
final class LivelyFoldProbe: UIView {
    private(set) var folds = false
    private(set) var fold: ClosedRange<CGFloat>?
    var onChange: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        let before = (folds, fold)
        read()
        if before.0 != folds || before.1 != fold { onChange?() }
    }

    private func read() {
#if compiler(>=6.4)
        guard #available(iOS 27.1, *) else { return }
        let regions = reservedRegions(kind: .division, options: .includeInactive)
        folds = !regions.isEmpty
        // Only an upright strip separates a list from its content. A sideways one crosses both.
        fold = regions.first { $0.isActive && $0.frame.height > $0.frame.width && $0.frame.minX > 0 && $0.frame.maxX < bounds.width }
            .map { $0.frame.minX...$0.frame.maxX }
#endif
    }
}

/// Dims the system chrome around the page. The page dims itself, so its frame stays clear.
@available(iOS 26.0, *)
final class LivelyDimView: UIControl {
    var hole: CGRect? { didSet { if hole != oldValue { setNeedsLayout() } } }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let hole else { layer.mask = nil; return }
        let mask = layer.mask as? CAShapeLayer ?? CAShapeLayer()
        let path = UIBezierPath(rect: bounds)
        path.append(UIBezierPath(rect: hole))
        mask.frame = bounds
        mask.fillRule = .evenOdd
        mask.path = path.cgPath
        layer.mask = mask
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        super.point(inside: point, with: event) && hole?.contains(point) != true
    }
}

final class LivelyPassView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { let h = super.hitTest(point, with: event); return h === self ? nil : h }
}

/// A single bridge view, constrained below system chrome except in a full-height terminal
/// and beside a vertical bar, where nothing lies above the page.
@available(iOS 26.0, *)
final class LivelyPhoneContentController: UIViewController {
    let bridge: LivelyBridgeViewController
    private var protectedTop: NSLayoutConstraint!
    private var terminalTop: NSLayoutConstraint!
    private var fullBleed = false
    private var terminal = false
    private var sideBars = false
    private var edgeConstraints: [NSLayoutConstraint] = []
    private var columnConstraints: [NSLayoutConstraint] = []
    private let probe = LivelyFoldProbe()
    var onPlacementChange: (() -> Void)? {
        get { probe.onChange }
        set { probe.onChange = newValue }
    }
    var statusStyle: UIStatusBarStyle = .default {
        didSet { setNeedsStatusBarAppearanceUpdate() }
    }

    init(bridge: LivelyBridgeViewController) {
        self.bridge = bridge
        super.init(nibName: nil, bundle: nil)
        definesPresentationContext = true
        extendedLayoutIncludesOpaqueBars = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override var preferredStatusBarStyle: UIStatusBarStyle { statusStyle }
    override var childForStatusBarHidden: UIViewController? { bridge }

    /// The page background (web --bg) until a page reports its own: the plain system black showed as a band above it.
    static let canvas = UIColor(named: "LaunchBackground") ?? .systemBackground

    override func loadView() { view = TapProbe.variant == 3 ? LivelyPassView() : UIView() }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.canvas
        addChild(bridge)
        bridge.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bridge.view)
        protectedTop = bridge.view.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor)
        terminalTop = bridge.view.topAnchor.constraint(equalTo: view.topAnchor)
        edgeConstraints = [
            bridge.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bridge.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ]
        // The system column takes a side inset. The page stops at it instead of running underneath.
        columnConstraints = [
            bridge.view.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            bridge.view.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
        ]
        NSLayoutConstraint.activate([protectedTop, bridge.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)] + edgeConstraints)
        bridge.didMove(toParent: self)

        probe.isUserInteractionEnabled = false
        probe.backgroundColor = .clear
        probe.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(probe, belowSubview: bridge.view)
        NSLayoutConstraint.activate([
            probe.topAnchor.constraint(equalTo: bridge.view.topAnchor),
            probe.leadingAnchor.constraint(equalTo: bridge.view.leadingAnchor),
            probe.trailingAnchor.constraint(equalTo: bridge.view.trailingAnchor),
            probe.bottomAnchor.constraint(equalTo: bridge.view.bottomAnchor),
        ])
    }

#if DEBUG
    var testPlacement: LivelyBarPlacement?
#endif
    var placement: LivelyBarPlacement {
#if DEBUG
        if let testPlacement { return testPlacement }
#endif
        var side = false
#if compiler(>=6.4)
        if #available(iOS 27.1, *) { side = traitCollection.verticalBarEdge != .unspecified }
#endif
        return LivelyBarPlacement(side: side, folds: probe.folds, fold: probe.fold)
    }

    /// Follows the system bars when the device opens, closes or turns.
    func setSideBars(_ side: Bool) {
        loadViewIfNeeded()
        guard sideBars != side else { return }
        sideBars = side
        NSLayoutConstraint.deactivate(side ? edgeConstraints : columnConstraints)
        NSLayoutConstraint.activate(side ? columnConstraints : edgeConstraints)
        placeTop()
    }

    /// The empty bar still takes a strip off the top safe area beside a vertical bar (#7016).
    /// Following that safe area left a mint band above every page.
    private func placeTop() {
        let full = terminal || sideBars
        guard fullBleed != full else { return }
        protectedTop.isActive = false
        terminalTop.isActive = false
        (full ? terminalTop : protectedTop).isActive = true
        fullBleed = full
    }

    func setTerminal(_ terminal: Bool, headerVisible: Bool, animated: Bool = false) {
        loadViewIfNeeded()
        let moves = fullBleed != (terminal || sideBars)
        defer {
            // The page slides with the bar instead of jumping to its new top edge.
            // Only this container is laid out; UIKit keeps ownership of the bar.
            if moves && animated {
                UIView.animate(withDuration: UINavigationController.hideShowBarDuration, delay: 0,
                               options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) { self.view.layoutIfNeeded() }
            }
        }
        self.terminal = terminal
        placeTop()
        // A little breathing room below the system bar also continues the web's mint tone.
        // With the bars beside the page there is nothing above it to keep clear of.
        let extra: CGFloat = headerVisible && !terminal && !sideBars ? 8 : 0
        if additionalSafeAreaInsets.top != extra { additionalSafeAreaInsets.top = extra }
    }
}

/// Versioned phone chrome. No credentials, native result store, or extra web views.
@available(iOS 26.0, *)
final class LivelyPhoneChromeController: NSObject, WKScriptMessageHandler, UISearchResultsUpdating, UISearchBarDelegate, UISearchControllerDelegate {
    private static let channel = "livelyPhoneChrome"
    private weak var webView: WKWebView?
    private weak var navigation: UINavigationController?
    private weak var content: LivelyPhoneContentController?
    private weak var dock: LivelyDockController?
    private let acceptsURL: (URL) -> Bool
    private var observations: [NSKeyValueObservation] = []
    private var keyboardObservers: [NSObjectProtocol] = []
    private var documentId: String?
    private var lastSeq = -1
    private var generation = 0
    private var headerWanted = false
    private var terminal = false
    private var placement = LivelyBarPlacement()
    /// A terminal covers bars above it. A column beside it stays.
    private var headerAllowed: Bool { !terminal || placement.side }
    private var applyingState = false
    private var hasAppliedState = false
    private var applyingSearch = false
    private var searchOpen = false
    private var closingSearch = false
    private var searchDismissing = false
    private var searchSettlementPending = false
    private var searchTransitionGeneration = 0
    private var searchActivationPending = false
    private var searchNeedsFocus = false
    private var latestState: State?
    private var lastFocusSeq = -1
    private var lastNativeEditSeq = 0
    private var keyboardFrame: CGRect = .null
    private var readySignature = ""
    private var lastHeader: Header?
    private var barColor: UIColor?
    private var shownDim: Dim?
    private let faceImages = NSCache<NSString, UIImage>()
    private let workspace = LivelyWorkspaceButton()
    private var profileItem: UIBarButtonItem?
    private var workspaceItem: UIBarButtonItem?
    private var workspaceSideItem: UIBarButtonItem?
    private let dimView = LivelyDimView()
    private var dimAbovePage: NSLayoutConstraint?
    private var dimWholeScreen: NSLayoutConstraint?
    private var menuItem: UIBarButtonItem?
#if DEBUG
    // A headless native harness supplies only the asynchronous JS boundary. State
    // validation, adoption, UIKit application, cancellation, and resets stay real.
    var testDocumentURL: URL?
    var testVerifyDocument: ((String, @escaping (Bool) -> Void) -> Void)?
    var testEventSink: ((String, [String: Any]) -> Void)?
    var testSearchController: UISearchController { search }
    var testSearchDismissing: Bool { searchDismissing }
    var testState: (documentId: String?, seq: Int, terminal: Bool, searchOpen: Bool, closing: Bool) {
        (documentId, lastSeq, terminal, searchOpen, closingSearch)
    }
    func testReceiveState(_ body: [String: Any], sourceURL: URL) { receiveState(body, sourceURL: sourceURL) }
    func testNavigate() { resetDocument() }
#endif

    private var currentDocumentURL: URL? {
#if DEBUG
        if let testDocumentURL { return testDocumentURL }
#endif
        return webView?.url
    }

    private lazy var search: LivelyPhoneSearchController = {
        let controller = LivelyPhoneSearchController(searchResultsController: nil)
        controller.obscuresBackgroundDuringPresentation = false
        controller.hidesNavigationBarDuringPresentation = true
        controller.searchResultsUpdater = self
        controller.searchBar.delegate = self
        controller.delegate = self
        controller.searchBar.placeholder = "검색"
        controller.searchBar.searchTextField.returnKeyType = .search
        controller.searchBar.searchTextField.autocapitalizationType = .none
        controller.searchBar.searchTextField.autocorrectionType = .no
        controller.onHardwareKey = { [weak self] key, modifiers in self?.hardwareKey(key, modifiers: modifiers) }
        return controller
    }()

    init(webView: WKWebView, navigation: UINavigationController, content: LivelyPhoneContentController,
         dock: LivelyDockController, acceptsURL: @escaping (URL) -> Bool) {
        self.webView = webView
        self.navigation = navigation
        self.content = content
        self.dock = dock
        self.acceptsURL = acceptsURL
        super.init()
        faceImages.countLimit = 8
        configureHeader()
        content.onPlacementChange = { [weak self] in
            // Reported from inside a layout pass; the bars are changed after it.
            DispatchQueue.main.async { self?.placementDidChange() }
        }
        dock.onSelect = { [weak self] page in TapProbe.log("DOCK \(page)"); self?.emit("lively:native-dock-select", detail: ["page": page]) }
        // Deliberately no livelyPhoneDock: old web builds keep their compatible web dock.
        webView.configuration.userContentController.add(LivelyWeakChromeHandler(self), name: Self.channel)
        observations.append(webView.observe(\.url, options: [.old, .new]) { [weak self] _, change in
            guard Self.documentURL(change.oldValue ?? nil) == Self.documentURL(change.newValue ?? nil) else {
                self?.resetDocument(); return
            }
        })
        observations.append(webView.observe(\.isLoading, options: [.new]) { [weak self] _, change in
            if change.newValue == true { self?.resetDocument() }
        })
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            keyboardObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                self.keyboardFrame = name == UIResponder.keyboardWillHideNotification ? .null :
                    (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .null
                self.reportReady()
            })
        }
    }

    deinit {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.channel)
        keyboardObservers.forEach(NotificationCenter.default.removeObserver)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.channel, message.frameInfo.isMainFrame,
              let sourceURL = message.frameInfo.request.url,
              let raw = message.body as? [String: Any] else { return }
        receiveState(raw, sourceURL: sourceURL)
    }

    private func receiveState(_ raw: [String: Any], sourceURL: URL) {
        guard acceptsURL(sourceURL),
              let currentURL = currentDocumentURL, acceptsURL(currentURL),
              Self.documentURL(sourceURL) == Self.documentURL(currentURL),
              let state = State(raw),
              documentId != state.documentId || state.seq > lastSeq else { return }
        let receivedGeneration = generation
        // Comparing in the current JS world also rejects late messages from a same-URL reload.
        verifyDocument(state.documentId) { [weak self] valid in
            guard let self, self.generation == receivedGeneration,
                  valid, Self.documentURL(self.currentDocumentURL) == Self.documentURL(currentURL),
                  self.documentId != state.documentId || state.seq > self.lastSeq else { return }
            if self.documentId != state.documentId {
                // Adoption clears the previous UI, but pending states already
                // verified against this same navigation generation remain valid.
                self.resetDocument(invalidatePending: false)
                self.documentId = state.documentId
            }
            self.apply(state)
        }
    }

    private func verifyDocument(_ id: String, completion: @escaping (Bool) -> Void) {
#if DEBUG
        if let testVerifyDocument { testVerifyDocument(id, completion); return }
#endif
        webView?.callAsyncJavaScript("return window.__livelyPhoneDocumentId === documentId", arguments: ["documentId": id], in: nil, in: .page) { result in
            if case .success(let value) = result { completion(value as? Bool == true) }
            else { completion(false) }
        }
    }

    private func apply(_ state: State) {
        guard let navigation, let content, let dock else { return }
        lastSeq = state.seq
        latestState = state
        TapProbe.log("STATE seq=\(state.seq) ws=\(state.workspaceOpen) sameHeader=\(lastHeader == state.header)")
        if !state.search.open { closingSearch = false }
        // UIKit owns the bar throughout its dismissal animation. Coalesce web
        // echoes until that transition has completely left its delegate stack.
        guard !searchDismissing, !searchSettlementPending else { return }
        let wantsSearch = state.search.open && state.headerVisible && !state.terminal && !placement.side
        if !wantsSearch && search.isActive {
            beginSearchDismissal()
            return
        }
        applyingState = true
        terminal = state.terminal
        let animated = hasAppliedState && navigation.view.window != nil && !UIAccessibility.isReduceMotionEnabled
        hasAppliedState = true
        headerWanted = state.headerVisible && headerAllowed
        let style: UIUserInterfaceStyle = state.theme == "dark" ? .dark : .light
        navigation.overrideUserInterfaceStyle = style
        let statusStyle: UIStatusBarStyle = style == .dark ? .lightContent : .darkContent
        if content.statusStyle != statusStyle { content.statusStyle = statusStyle }
        if lastHeader != state.header {
            updateHeader(state.header)
            lastHeader = state.header
        }
        workspace.setOpen(state.workspaceOpen, animated: animated)
        setDim(headerWanted ? state.dim : nil, animated: animated)
        content.setTerminal(terminal, headerVisible: headerWanted, animated: animated)
        // An active UISearchController hides/restores the title row itself.
        if !search.isActive, navigation.isNavigationBarHidden != !headerWanted {
            navigation.setNavigationBarHidden(!headerWanted, animated: animated)
        }
        dock.update(visible: state.dockVisible, page: state.page, style: style, animated: animated)
        applySearch(state.search)
        // Never force synchronous UINavigationBar layout from a WebKit reply:
        // search cancellation can be in the middle of updating the same bar.
        navigation.view.setNeedsLayout()
        applyingState = false
        reportReady()
    }

    private func resetDocument(invalidatePending: Bool = true) {
        if invalidatePending { generation += 1 }
        let dismissalAlreadyCompleted = searchSettlementPending
        searchTransitionGeneration += 1
        searchActivationPending = false
        searchNeedsFocus = false
        latestState = nil
        searchSettlementPending = false
        documentId = nil
        hasAppliedState = false
        lastSeq = -1
        lastFocusSeq = -1
        lastNativeEditSeq = 0
        readySignature = ""
        headerWanted = false
        terminal = false
        closingSearch = false
        searchOpen = false
        if dismissalAlreadyCompleted {
            // didDismiss has run; its old queued task is being invalidated. Even
            // with a search bar still in a window, no second delegate callback
            // will arrive, so queue the completed work in the new generation.
            settleSearchDismissal()
        } else if search.isActive || searchDismissing {
            beginSearchDismissal()
        } else if content?.navigationItem.searchController != nil {
            content?.navigationItem.searchController = nil
        }
        dock?.setShown(false, animated: false)
        workspace.setOpen(false, animated: false)
        setDim(nil, animated: false)
        if !searchDismissing { navigation?.setNavigationBarHidden(true, animated: false) }
        content?.setTerminal(false, headerVisible: false)
        for view in [content?.view, navigation?.view, navigation?.parent?.view] { view?.backgroundColor = LivelyPhoneContentController.canvas }
        lastHeader = nil
    }

    private func configureHeader() {
        guard let item = content?.navigationItem else { return }
        // One system glass capsule holds the round face, the name and the chevron.
        // The bar draws it, exactly as it draws the capsule around the menu and avatar.
        workspace.addTarget(self, action: #selector(openWorkspace), for: .touchUpInside)
        let workspaceItem = UIBarButtonItem(customView: workspace)
        self.workspaceItem = workspaceItem
        item.leftBarButtonItem = workspaceItem
        // The vertical bar skips custom views and text-only items, so it gets the round face alone.
        workspaceSideItem = UIBarButtonItem(title: "워크스페이스", image: UIImage(), target: self, action: #selector(openWorkspace))
        dimView.alpha = 0
        dimView.isHidden = true
        dimView.accessibilityElementsHidden = true
        dimView.addTarget(self, action: #selector(dismissOverlay), for: .touchUpInside)

        // A plain bar item, not a custom view: only then does the system grow the glass
        // capsule itself into the menu and shrink it back.
        let profileItem = UIBarButtonItem(image: UIImage(), style: .plain, target: self, action: #selector(openProfile))
        profileItem.sharesBackground = true
        self.profileItem = profileItem
        let menu = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: UIMenu())
        menu.accessibilityLabel = "탐색과 앱 메뉴"
        menu.sharesBackground = true
        menuItem = menu
        item.rightBarButtonItems = [profileItem, menu]
        item.largeTitleDisplayMode = .never
        item.hidesSearchBarWhenScrolling = false
        item.preferredSearchBarPlacement = .integratedButton
        item.searchBarPlacementAllowsToolbarIntegration = false
    }

    private func updateHeader(_ header: Header) {
        guard let navigation, let content else { return }
        workspace.set(face: image(for: header.workspace.face), name: header.workspace.name)
        workspace.accessibilityLabel = "\(header.workspace.name) 워크스페이스 전환"
        workspaceSideItem?.image = image(for: header.workspace.face)
        workspaceSideItem?.title = header.workspace.name
        workspaceSideItem?.accessibilityLabel = workspace.accessibilityLabel
        updateProfile(header.profile)
        let tint = navigation.overrideUserInterfaceStyle == .dark ? UIColor.white : UIColor(red: 0.06, green: 0.19, blue: 0.15, alpha: 1)
        workspace.tintColor = tint
        navigation.navigationBar.tintColor = tint
        var actions: [UIMenuElement] = []
        if header.canSide {
            // An unfolded iPhone keeps the list on screen, so the same entry puts it away.
            actions.append(menuAction(header.sideOpen ? "사이드바 접기" : "탐색 열기", symbol: header.sideOpen ? "sidebar.left" : "line.3.horizontal", action: "menu"))
        }
        actions.append(menuAction("모든 앱 찾기", symbol: "square.grid.2x2", action: "apps"))
        if header.canAside { actions.append(menuAction("곁칸 열기", symbol: "sidebar.right", action: "aside")) }
        menuItem?.menu = UIMenu(children: actions)
        let color = Self.color(header.background) ?? .systemBackground
        barColor = color
        paintBar()
        content.view.backgroundColor = color
        navigation.view.backgroundColor = color
        navigation.parent?.view.backgroundColor = color
    }

    /// Above the page the bar carries the header colour. A vertical bar keeps none: up to iOS 27.2 its
    /// background is drawn as a horizontal strip over the top of the page instead of behind the column
    /// (developer.apple.com/forums/thread/849632). The view behind the page already colours the column.
    private func paintBar() {
        guard let navigation, let barColor else { return }
        let appearance = UINavigationBarAppearance()
        if placement.side { appearance.configureWithTransparentBackground() }
        else { appearance.configureWithOpaqueBackground(); appearance.backgroundColor = barColor }
        appearance.shadowColor = .clear
        navigation.navigationBar.standardAppearance = appearance
        navigation.navigationBar.scrollEdgeAppearance = appearance
        navigation.navigationBar.compactAppearance = appearance
        navigation.navigationBar.compactScrollEdgeAppearance = appearance
    }

    /// The web page owns the entries. Pages from before the menu existed send none, and
    /// the avatar then stays a plain button that opens the page's own panel.
    private func updateProfile(_ profile: Identity) {
        guard let item = profileItem else { return }
        let avatar = image(for: profile.face)
        item.image = avatar
        item.accessibilityLabel = profile.name
        guard let menu = profile.menu else {
            item.menu = nil
            item.target = self
            item.action = #selector(openProfile)
            return
        }
        item.target = nil
        item.action = nil
        let me = UIAction(title: menu.title, subtitle: menu.subtitle.isEmpty ? nil : menu.subtitle, image: avatar) { [weak self] _ in self?.emitAction("profile-open") }
        item.menu = UIMenu(children: [
            UIMenu(options: .displayInline, children: [me]),
            UIMenu(options: .displayInline, children: menu.items.map { menuAction($0.title, symbol: $0.symbol, action: $0.action) }),
        ])
    }

    private func menuAction(_ title: String, symbol: String, action: String) -> UIAction {
        UIAction(title: title, image: UIImage(systemName: symbol)) { [weak self] _ in self?.emitAction(action) }
    }
    @objc private func openWorkspace() { emitAction("workspace") }
    @objc private func openProfile() { emitAction("profile") }
    @objc private func dismissOverlay() { emitAction("dismiss") }

    /// A web dialog dims the page only as far as the web view reaches. Continue the
    /// same colour over the bar and status area so neither has to be taken away.
    private func setDim(_ dim: Dim?, animated: Bool) {
        guard dim != shownDim else { return }
        shownDim = dim
        if dimView.superview == nil, let navigationView = navigation?.view, let host = navigationView.superview, let page = content?.bridge.view {
            dimView.translatesAutoresizingMaskIntoConstraints = false
            host.insertSubview(dimView, aboveSubview: navigationView)
            NSLayoutConstraint.activate([
                dimView.topAnchor.constraint(equalTo: host.topAnchor),
                dimView.leadingAnchor.constraint(equalTo: host.leadingAnchor),
                dimView.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            ])
            dimAbovePage = dimView.bottomAnchor.constraint(equalTo: page.topAnchor)
            dimWholeScreen = dimView.bottomAnchor.constraint(equalTo: host.bottomAnchor)
        }
        placeDim()
        if let dim {
            dimView.backgroundColor = dim.color.withAlphaComponent(dim.alpha)
            dimView.isHidden = false
        }
        let changes = { self.dimView.alpha = dim == nil ? 0 : 1 }
        let finish: (Bool) -> Void = { _ in if self.shownDim == nil { self.dimView.isHidden = true } }
        guard animated else { changes(); finish(true); return }
        UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction], animations: changes, completion: finish)
    }
    /// Above the page the shade ends at its top edge. Beside it the shade surrounds the page and
    /// covers the tab column too, because that column stays on screen under a dialog.
    private func placeDim() {
        guard let host = dimView.superview, let navigationView = navigation?.view, let page = content?.bridge.view else { return }
        (placement.side ? dimAbovePage : dimWholeScreen)?.isActive = false
        (placement.side ? dimWholeScreen : dimAbovePage)?.isActive = true
        if placement.side { host.bringSubviewToFront(dimView) } else { host.insertSubview(dimView, aboveSubview: navigationView) }
        dimView.hole = placement.side ? page.convert(page.bounds, to: host) : nil
    }

    private func placementDidChange() {
        guard let content else { return }
        let next = content.placement
        guard next != placement else { return }
        let moved = next.side != placement.side
        placement = next
        if moved {
            content.setSideBars(next.side)
            paintBar()
            content.navigationItem.leftBarButtonItem = next.side ? workspaceSideItem : workspaceItem
            if let latest = latestState { apply(latest) }
        }
        placeDim()
        reportReady()
    }

    private func emitAction(_ action: String) {
        TapProbe.log("EMIT \(action) visible=\(actualHeaderVisible) wanted=\(headerWanted) hidden=\(navigation?.isNavigationBarHidden ?? true)")
        guard actualHeaderVisible else { return }
        emit("lively:native-phone-action", detail: ["action": action])
    }

    private func applySearch(_ state: SearchState) {
        let shouldOpen = state.open && headerWanted && !terminal
        if !shouldOpen {
            searchOpen = false
            closingSearch = false
            if content?.navigationItem.searchController != nil {
                content?.navigationItem.searchController = nil
            }
            lastFocusSeq = max(lastFocusSeq, state.focusSeq)
            return
        }
        if closingSearch && state.focusSeq > lastFocusSeq { closingSearch = false }
        guard !closingSearch else { return }
        let firstOpen = !searchOpen
        searchOpen = true
        applyingSearch = true
        let field = search.searchBar.searchTextField
        // A causal edit ACK prevents an older web echo from deleting newer native text.
        if state.editSeq >= lastNativeEditSeq, field.markedTextRange == nil, field.text != state.query {
            field.text = state.query
        }
        if search.searchBar.placeholder != state.placeholder { search.searchBar.placeholder = state.placeholder }
        if content?.navigationItem.searchController !== search { content?.navigationItem.searchController = search }
        applyingSearch = false
        requestSearchActivation(focus: firstOpen || state.focusSeq > lastFocusSeq)
        lastFocusSeq = max(lastFocusSeq, state.focusSeq)
    }

    private func requestSearchActivation(focus: Bool) {
        searchNeedsFocus = searchNeedsFocus || focus
        guard !searchActivationPending else { return }
        searchActivationPending = true
        let transitionGeneration = searchTransitionGeneration
        let id = documentId
        DispatchQueue.main.async { [weak self] in
            guard let self, self.searchTransitionGeneration == transitionGeneration, self.documentId == id else { return }
            self.searchActivationPending = false
            guard self.searchOpen, self.headerWanted, !self.searchDismissing, !self.searchSettlementPending, !self.closingSearch else { return }
            if !self.search.isActive {
                // A newly attached integrated search button must first enter the bar's
                // layout. This initial layout is outside the WebKit reply and
                // never runs during presentation or dismissal.
                self.navigation?.view.layoutIfNeeded()
                self.applyingSearch = true
                self.search.isActive = true
                self.applyingSearch = false
            }
            DispatchQueue.main.async { [weak self] in self?.focusSearchIfRequested() }
        }
    }

    func didPresentSearchController(_ searchController: UISearchController) { focusSearchIfRequested() }

    private func focusSearchIfRequested() {
        guard searchNeedsFocus, searchOpen, search.isActive, headerWanted,
              !searchDismissing, !searchSettlementPending, !closingSearch else { return }
        if search.searchBar.searchTextField.becomeFirstResponder() { searchNeedsFocus = false }
    }

    func updateSearchResults(for searchController: UISearchController) {
        guard !applyingSearch, searchOpen, !closingSearch else { return }
        sendQuery(action: "query")
    }

    private func sendQuery(action: String) {
        let field = search.searchBar.searchTextField
        let query = field.text ?? ""
        guard query.utf16.count <= 4096 else { return }
        lastNativeEditSeq += 1
        emit("lively:native-phone-search", detail: [
            "action": action, "query": query, "composing": field.markedTextRange != nil, "editSeq": lastNativeEditSeq,
        ])
    }

    func searchBarSearchButtonClicked(_ searchBar: UISearchBar) {
        guard searchOpen, searchBar.searchTextField.markedTextRange == nil else { return }
        sendQuery(action: "submit")
        searchBar.searchTextField.resignFirstResponder()
    }

    func searchBarCancelButtonClicked(_ searchBar: UISearchBar) { closeFromNative() }
    func willDismissSearchController(_ searchController: UISearchController) {
        searchDismissing = true
        if searchOpen && !applyingSearch && !closingSearch { closeFromNative() }
    }
    func didDismissSearchController(_ searchController: UISearchController) {
        if searchOpen && !applyingSearch && !closingSearch { closeFromNative() }
        searchOpen = false
        settleSearchDismissal()
    }

    private func beginSearchDismissal() {
        searchOpen = false
        searchNeedsFocus = false
        searchDismissing = true
        applyingSearch = true
        if search.isActive { search.isActive = false }
        applyingSearch = false
        // Detached unit fixtures have no UIKit presentation to finish.
        if search.searchBar.window == nil { settleSearchDismissal() }
    }

    private func settleSearchDismissal() {
        guard !searchSettlementPending else { return }
        searchSettlementPending = true
        let transitionGeneration = searchTransitionGeneration
        DispatchQueue.main.async { [weak self] in
            guard let self, self.searchTransitionGeneration == transitionGeneration else { return }
            // Removing searchController inside didDismiss reenters UIKit's bar
            // transition. Wait until the next main run loop before detaching it.
            if self.content?.navigationItem.searchController === self.search {
                self.content?.navigationItem.searchController = nil
            }
            self.searchDismissing = false
            self.searchSettlementPending = false
            if let latest = self.latestState { self.apply(latest) }
            else { self.navigation?.setNavigationBarHidden(true, animated: false) }
            self.reportReady()
        }
    }

    private func closeFromNative() {
        guard searchOpen, !closingSearch else { return }
        // Close the logical session now. A web ACK may clear closingSearch before
        // didDismiss; that completion must not emit a second close into a reopen.
        searchOpen = false
        searchNeedsFocus = false
        closingSearch = true
        searchDismissing = true
        emit("lively:native-phone-search", detail: ["action": "close"])
    }

    private func hardwareKey(_ key: String, modifiers: UIKeyModifierFlags) {
        guard searchOpen, search.searchBar.searchTextField.markedTextRange == nil else { return }
        // Return from a hardware keyboard follows desktop selection/open semantics.
        emit("lively:native-phone-search", detail: [
            "action": "key", "key": key, "composing": false, "editSeq": lastNativeEditSeq,
            "shiftKey": modifiers.contains(.shift), "altKey": modifiers.contains(.alternate),
            "ctrlKey": modifiers.contains(.control), "metaKey": modifiers.contains(.command),
        ])
    }

    func geometryDidChange() {
        if let width = navigation?.view.bounds.width {
            // Room for the menu and avatar capsule plus both margins. With less, the bar folds
            // the avatar into its own overflow button, so a long name must give way first.
            workspace.maximumWidth = max(120, width - 184)
        }
        placementDidChange()
        if placement.side { placeDim() }
        reportReady()
    }

    private var actualHeaderVisible: Bool {
        headerWanted && headerAllowed && navigation?.view.window != nil &&
            (navigation?.isNavigationBarHidden == false || search.isActive || searchDismissing)
    }

    private func reportReady() {
        guard !applyingState, documentId != nil, let webView else { return }
        let safeTop = webView.window?.safeAreaInsets.top ?? 0
        let intersection = keyboardFrame.isNull ? CGRect.null : webView.bounds.intersection(webView.convert(keyboardFrame, from: nil))
        let inset = intersection.isNull ? 0 : max(0, intersection.height)
        let signature = "\(documentId ?? "")|\(actualHeaderVisible)|\(terminal)|\(safeTop)|\(inset)|\(placement.name ?? "")|\(placement.fold.map { "\($0.lowerBound)-\($0.upperBound)" } ?? "")"
        guard signature != readySignature else { return }
        readySignature = signature
        var detail: [String: Any] = [
            "version": 1, "headerVisible": actualHeaderVisible, "terminal": terminal,
            "safeAreaTop": safeTop, "keyboardInset": inset,
        ]
        // A page that learns the bar position lays itself out for a folding display (web/v2/native-bars.ts).
        if let bars = placement.name {
            detail["bars"] = bars
            if let fold = placement.fold { detail["fold"] = ["start": Double(fold.lowerBound), "end": Double(fold.upperBound)] }
        }
        emit("lively:native-phone-ready", detail: detail)
    }

    private func emit(_ event: String, detail: [String: Any]) {
        guard let documentId, let webView, let url = currentDocumentURL, acceptsURL(url) else { return }
        var scoped = detail
        scoped["documentId"] = documentId
#if DEBUG
        if let testEventSink { testEventSink(event, scoped); return }
#endif
        webView.callAsyncJavaScript("if (window.__livelyPhoneDocumentId === documentId) window.dispatchEvent(new CustomEvent(event, {detail}))",
                                   arguments: ["documentId": documentId, "event": event, "detail": scoped], in: nil, in: .page, completionHandler: nil)
    }

    private static func documentURL(_ url: URL?) -> URLComponents? {
        guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.fragment = nil
        return parts
    }

    /// Faces are always round in the bar, concentric with the capsule around them.
    private func image(for face: Face) -> UIImage {
        let key = "\(face.text)|\(face.background)|\(face.foreground)|\(face.image ?? "")" as NSString
        if let cached = faceImages.object(forKey: key) { return cached }
        var photo: UIImage?
        if let source = face.image, let comma = source.firstIndex(of: ","),
           let data = Data(base64Encoded: String(source[source.index(after: comma)...])), data.count <= 196608,
           let imageSource = CGImageSourceCreateWithData(data as CFData, nil),
           let props = CGImageSourceCopyPropertiesAtIndex(imageSource, 0, nil) as? [CFString: Any],
           let width = props[kCGImagePropertyPixelWidth] as? Int, let height = props[kCGImagePropertyPixelHeight] as? Int,
           width > 0, height > 0, width <= 4096, height <= 4096, width * height <= 16777216,
           let thumbnail = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 108,
           ] as CFDictionary) { photo = UIImage(cgImage: thumbnail) }
        let size = CGSize(width: 34, height: 34)
        let result = UIGraphicsImageRenderer(size: size).image { _ in
            let bounds = CGRect(origin: .zero, size: size)
            UIBezierPath(ovalIn: bounds).addClip()
            (Self.color(face.background) ?? .darkGray).setFill()
            UIRectFill(bounds)
            if let photo {
                let scale = max(size.width / photo.size.width, size.height / photo.size.height)
                let imageSize = CGSize(width: photo.size.width * scale, height: photo.size.height * scale)
                photo.draw(in: CGRect(x: (size.width - imageSize.width) / 2, y: (size.height - imageSize.height) / 2, width: imageSize.width, height: imageSize.height))
            } else {
                let text = face.text as NSString
                let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: face.text.count > 1 ? 13 : 18, weight: .semibold), .foregroundColor: Self.color(face.foreground) ?? UIColor.white]
                let measured = text.size(withAttributes: attrs)
                text.draw(at: CGPoint(x: (size.width - measured.width) / 2, y: (size.height - measured.height) / 2), withAttributes: attrs)
            }
        }.withRenderingMode(.alwaysOriginal)
        faceImages.setObject(result, forKey: key)
        return result
    }

    private static func color(_ value: String) -> UIColor? {
        guard value.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil,
              let n = UInt32(value.dropFirst(), radix: 16) else { return nil }
        return UIColor(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
    }

    private struct Face: Equatable {
        let image: String?
        let text: String
        let background: String
        let foreground: String
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let text = d["text"] as? String, text.count <= 3,
                  let background = d["background"] as? String, color(background) != nil,
                  let foreground = d["foreground"] as? String, color(foreground) != nil else { return nil }
            if let image = d["image"] as? String, image.count <= 262144,
               image.range(of: "^data:image/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$", options: .regularExpression) != nil {
                self.image = image
            } else { self.image = nil }
            self.text = text; self.background = background; self.foreground = foreground
        }
    }
    private struct Menu: Equatable {
        struct Item: Equatable { let action: String; let title: String; let symbol: String }
        let title: String
        let subtitle: String
        let items: [Item]
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let title = d["title"] as? String, !title.isEmpty, title.count <= 256,
                  let subtitle = d["subtitle"] as? String, subtitle.count <= 256,
                  let rows = d["items"] as? [[String: Any]], rows.count <= 8 else { return nil }
            var items: [Item] = []
            for row in rows {
                guard let action = row["action"] as? String, action.range(of: "^[a-z-]{1,32}$", options: .regularExpression) != nil,
                      let title = row["title"] as? String, !title.isEmpty, title.count <= 64,
                      let symbol = row["symbol"] as? String, symbol.count <= 64 else { return nil }
                items.append(Item(action: action, title: title, symbol: symbol))
            }
            self.title = title; self.subtitle = subtitle; self.items = items
        }
    }
    private struct Identity: Equatable {
        let name: String
        let face: Face
        let menu: Menu?
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let name = d["name"] as? String, !name.isEmpty, name.count <= 256,
                  let face = Face(d["face"]) else { return nil }
            self.name = name; self.face = face; self.menu = Menu(d["menu"])
        }
    }
    private struct Header: Equatable {
        let background: String
        let workspace: Identity
        let profile: Identity
        let canSide: Bool
        let canAside: Bool
        let sideOpen: Bool
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let background = d["background"] as? String, color(background) != nil,
                  let workspace = Identity(d["workspace"]), let profile = Identity(d["profile"]),
                  let canSide = d["canSide"] as? Bool, let canAside = d["canAside"] as? Bool else { return nil }
            self.background = background; self.workspace = workspace; self.profile = profile
            self.canSide = canSide; self.canAside = canAside
            self.sideOpen = d["sideOpen"] as? Bool ?? false
        }
    }
    private struct Dim: Equatable {
        let color: UIColor
        let alpha: CGFloat
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let value = d["color"] as? String, let color = LivelyPhoneChromeController.color(value),
                  let alpha = (d["alpha"] as? NSNumber)?.doubleValue, alpha > 0, alpha <= 1 else { return nil }
            self.color = color; self.alpha = alpha
        }
    }
    private struct SearchState {
        let open: Bool
        let query: String
        let placeholder: String
        let focusSeq: Int
        let editSeq: Int
        init?(_ raw: Any?) {
            guard let d = raw as? [String: Any], let open = d["open"] as? Bool,
                  let query = d["query"] as? String, query.utf16.count <= 4096,
                  let placeholder = d["placeholder"] as? String, placeholder.count <= 160,
                  let focusSeq = d["focusSeq"] as? Int, focusSeq >= 0,
                  let editSeq = d["editSeq"] as? Int, editSeq >= 0 else { return nil }
            self.open = open; self.query = query; self.placeholder = placeholder
            self.focusSeq = focusSeq; self.editSeq = editSeq
        }
    }
    private struct State {
        let documentId: String
        let seq: Int
        let theme: String
        let headerVisible: Bool
        let dockVisible: Bool
        let terminal: Bool
        let workspaceOpen: Bool
        let dim: Dim?
        let page: String?
        let header: Header
        let search: SearchState
        init?(_ d: [String: Any]) {
            guard d["version"] as? Int == 1, d["type"] as? String == "state",
                  let documentId = d["documentId"] as? String, !documentId.isEmpty, documentId.count <= 128,
                  let seq = d["seq"] as? Int, seq >= 0,
                  let theme = d["theme"] as? String, ["dark", "light"].contains(theme),
                  let headerVisible = d["headerVisible"] as? Bool, let dockVisible = d["dockVisible"] as? Bool,
                  let terminal = d["terminal"] as? Bool, let header = Header(d["header"]), let search = SearchState(d["search"]) else { return nil }
            self.documentId = documentId; self.seq = seq; self.theme = theme
            self.headerVisible = headerVisible; self.dockVisible = dockVisible; self.terminal = terminal
            self.header = header; self.search = search
            // Added after version 1 shipped; an older page simply omits them.
            self.workspaceOpen = d["workspaceOpen"] as? Bool ?? false
            self.dim = Dim(d["dim"])
            self.page = (d["page"] as? String).flatMap { p in LivelyDockController.pages.contains(where: { $0.0 == p }) ? p : nil }
        }
    }
}

/// Round face, name and chevron in one control. It has no background of its own:
/// the navigation bar supplies the system glass capsule.
@available(iOS 26.0, *)
final class LivelyWorkspaceButton: UIControl {
    let face = UIImageView()
    let name = UILabel()
    private let chevron = UIImageView(image: UIImage(systemName: "chevron.down", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)))
    private lazy var widthLimit = widthAnchor.constraint(lessThanOrEqualToConstant: 240)
    private var isOpen = false
    var maximumWidth: CGFloat {
        get { widthLimit.constant }
        set { if widthLimit.constant != newValue { widthLimit.constant = newValue } }
    }

    init() {
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityTraits = .button
        // The bar has a fixed height, so the name grows with Dynamic Type only as far as it fits.
        name.font = UIFontMetrics(forTextStyle: .title2).scaledFont(for: .systemFont(ofSize: 22, weight: .bold), maximumPointSize: 26)
        name.adjustsFontForContentSizeCategory = true
        name.lineBreakMode = .byTruncatingTail
        name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        chevron.setContentCompressionResistancePriority(.required, for: .horizontal)
        chevron.setContentHuggingPriority(.required, for: .horizontal)
        let row = UIStackView(arrangedSubviews: [face, name, chevron])
        row.alignment = .center
        row.spacing = 8
        row.setCustomSpacing(6, after: name)
        row.isUserInteractionEnabled = false
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            face.widthAnchor.constraint(equalToConstant: 34),
            face.heightAnchor.constraint(equalToConstant: 34),
            heightAnchor.constraint(equalToConstant: 44),
            row.centerYAnchor.constraint(equalTo: centerYAnchor),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 5),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            widthLimit,
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? 0.6 : 1 }
    }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        name.textColor = tintColor
        chevron.tintColor = tintColor
    }

    func set(face image: UIImage, name text: String) {
        face.image = image
        name.text = text
    }

    func setOpen(_ open: Bool, animated: Bool) {
        guard open != isOpen else { return }
        isOpen = open
        accessibilityValue = open ? "펼쳐짐" : nil
        // Just short of a half turn both ways, so opening and closing retrace the same path.
        let turn = { self.chevron.transform = open ? CGAffineTransform(rotationAngle: -.pi + 0.001) : .identity }
        guard animated else { turn(); return }
        UIView.animate(withDuration: 0.3, delay: 0, options: [.beginFromCurrentState, .curveEaseInOut], animations: turn)
    }
}

@available(iOS 26.0, *)
private final class LivelyWeakChromeHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LivelyPhoneChromeController?
    init(_ owner: LivelyPhoneChromeController) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.userContentController(userContentController, didReceive: message)
    }
}

/// Key commands apply only to physical keyboards. The onscreen Search key keeps its delegate action.
@available(iOS 26.0, *)
private final class LivelyPhoneSearchController: UISearchController {
    var onHardwareKey: ((String, UIKeyModifierFlags) -> Void)?
    override var keyCommands: [UIKeyCommand]? {
        let field = searchBar.searchTextField
        guard isActive, field.markedTextRange == nil else { return [] }
        var result: [UIKeyCommand] = []
        let bits: [UIKeyModifierFlags] = [.shift, .alternate, .control, .command]
        let combinations = (0..<16).map { mask in bits.enumerated().reduce(UIKeyModifierFlags()) { value, part in mask & (1 << part.offset) == 0 ? value : value.union(part.element) } }
        for input in [UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow, UIKeyCommand.inputEscape, "\r"] {
            for modifiers in combinations { result.append(command(input, modifiers: modifiers)) }
        }
        result.append(command("\t", modifiers: []))
        result.append(command("\t", modifiers: .shift))
        result.append(command("n", modifiers: .control))
        result.append(command("p", modifiers: .control))
        if (field.text ?? "").isEmpty {
            result.append(command(UIKeyCommand.inputLeftArrow, modifiers: []))
            result.append(command(UIKeyCommand.inputRightArrow, modifiers: []))
        }
        return result
    }
    private func command(_ input: String, modifiers: UIKeyModifierFlags) -> UIKeyCommand {
        let command = UIKeyCommand(input: input, modifierFlags: modifiers, action: #selector(handleKey(_:)))
        command.wantsPriorityOverSystemBehavior = true
        return command
    }
    @objc private func handleKey(_ command: UIKeyCommand) {
        guard searchBar.searchTextField.markedTextRange == nil, let input = command.input else { return }
        let key = [UIKeyCommand.inputUpArrow: "ArrowUp", UIKeyCommand.inputDownArrow: "ArrowDown",
                   UIKeyCommand.inputLeftArrow: "ArrowLeft", UIKeyCommand.inputRightArrow: "ArrowRight",
                   UIKeyCommand.inputEscape: "Escape", "\t": "Tab", "\r": "Enter"][input] ?? input
        onHardwareKey?(key, command.modifierFlags)
    }
}
