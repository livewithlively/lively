import UIKit
import WebKit
import UniformTypeIdentifiers

/// 아이폰 공유 시트의 «Lively» (#6565).
///
/// 사진 · 파일 · 링크 · 글을 받아 공유 창 안에 **라이블리 홈의 시키는 칸**(웹 `/ui/?share=1`, web/v2/share-sheet.ts)을 띄운다.
/// 사람은 그 자리에서 프로젝트 · 선행 프로젝트를 고르고 지시를 적어 펄스 점을 누른다 — 세션이 열리고 창이 닫힌다. 앱은 열지 않는다.
///
/// 이 화면이 하는 일은 셋뿐이다. 칸 · 규칙은 전부 웹에 있다(홈과 같은 코드).
///  1. 받은 것을 임시 폴더로 옮긴다 — 파일 제공자의 파일은 콜백 안에서만 살아 있다.
///  2. 앱이 옮겨 둔 로그인 쿠키 · 실행 설정(ShareStore)을 제 웹뷰에 심고 워크스페이스의 공유 화면을 연다.
///  3. 문서가 «이 파일을 이 주소로» 라고 하면 파일 바이트를 올린다(큰 동영상을 웹뷰로 옮기지 않으려고) — 진행 · 결과는 'lively:share' 사건으로 돌려준다.
final class ShareViewController: UIViewController, WKNavigationDelegate {
    private struct Item { let id: String; let name: String; let size: Int64; let type: String; let file: URL }

    private var items: [Item] = []
    private var sharedText = ""
    private var missed = 0   // 받지 못한 것(iCloud 에서 못 내려받음 · 폴더) — 말없이 빠지지 않게 화면이 말한다
    private var snapshot: ShareStore.Snapshot?
    private var webView: WKWebView?
    private var tmpDir: URL?
    private var uploads: [String: Task<Void, Never>] = [:]
    private var finished = false
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var panel: UIView?   // 안내 글 + [닫기]
    private let opened = Date()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
        spinner.startAnimating()
        //  여는 데 오래 걸리면(큰 동영상을 내려받는 중 · 느린 통신) 빠져나갈 단추를 함께 보인다. 여는 일은 계속한다.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self, !self.finished, self.spinner.isAnimating else { return }
            self.showPanel("아직 여는 중입니다.", detail: nil, below: self.spinner)
        }
        Task { @MainActor in
            guard let snap = ShareStore.load() else {
                showMessage("라이블리 앱에서 먼저 로그인해 주세요.", detail: "앱을 한 번 열어 워크스페이스에 들어가면 여기서 바로 보낼 수 있습니다.")
                return
            }
            snapshot = snap
            await openSheet(snap)
        }
    }

    // ── 1. 받은 것 ──────────────────────────────────────────────────────────────

    private func collect() async {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lively-share-" + UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        tmpDir = dir
        var texts: [String] = []
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        for p in providers {
            let isFile = p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || dataType(p) != nil
            //  웹 주소(사파리 등) — 파일이 아니면 글 칸에 싣는다.
            if !isFile, p.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let u = try? await p.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !u.isFileURL {
                texts.append(u.absoluteString)
                continue
            }
            //  글(메모 등)
            if !isFile, p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
               let s = await loadText(p) {
                texts.append(s)
                continue
            }
            if let f = await copyFile(p, into: dir) { items.append(f) } else { missed += 1 }
        }
        sharedText = texts.joined(separator: "\n")
    }

    /// 파일로 받을 형 — 데이터인 첫 형(사진이면 public.heic · public.jpeg …). 글 · 주소 형은 파일로 치지 않는다.
    private func dataType(_ p: NSItemProvider) -> String? {
        p.registeredTypeIdentifiers.first { id in
            guard let t = UTType(id) else { return false }
            return t.conforms(to: .data) && !t.conforms(to: .plainText) && !t.conforms(to: .url)
        }
    }

    private func loadText(_ p: NSItemProvider) async -> String? {
        guard let v = try? await p.loadItem(forTypeIdentifier: UTType.plainText.identifier) else { return nil }
        if let s = v as? String { return s }
        if let d = v as? Data { return String(data: d, encoding: .utf8) }
        return nil
    }

    private func copyFile(_ p: NSItemProvider, into dir: URL) async -> Item? {
        if let type = dataType(p) {
            return await withCheckedContinuation { (cont: CheckedContinuation<Item?, Never>) in
                _ = p.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                    guard let url else { cont.resume(returning: nil); return }
                    cont.resume(returning: Self.place(url, suggested: p.suggestedName, type: type, into: dir))
                }
            }
        }
        //  파일 앱이 주소로만 주는 경우 — 그 파일에 잠깐 들어갈 권한을 얻어 옮긴다.
        guard p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
              let url = try? await p.loadItem(forTypeIdentifier: UTType.fileURL.identifier) as? URL, url.isFileURL else { return nil }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let type = UTType(filenameExtension: url.pathExtension)?.identifier ?? UTType.data.identifier
        return Self.place(url, suggested: nil, type: type, into: dir)
    }

    /// 임시 폴더로 옮기고 이름 · 크기 · 형을 적는다. 폴더(패키지)는 받지 않는다 — 한 파일씩 올라간다.
    ///  nonisolated — 파일 제공자의 콜백(주 스레드가 아니다) 안에서 부른다. 그 콜백이 끝나면 원본 파일이 사라진다.
    nonisolated private static func place(_ src: URL, suggested: String?, type: String, into dir: URL) -> Item? {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: src.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        let ut = UTType(type)
        var name = (suggested?.isEmpty == false ? suggested! : src.lastPathComponent)
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        if (name as NSString).pathExtension.isEmpty, let ext = ut?.preferredFilenameExtension ?? (src.pathExtension.isEmpty ? nil : src.pathExtension) {
            name += "." + ext
        }
        var dest = dir.appendingPathComponent(name)
        var n = 2
        while FileManager.default.fileExists(atPath: dest.path) {
            let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
            dest = dir.appendingPathComponent(ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)")
            n += 1
        }
        do { try FileManager.default.copyItem(at: src, to: dest) } catch { return nil }
        let size = Int64((try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        return Item(id: UUID().uuidString, name: dest.lastPathComponent, size: size, type: ut?.preferredMIMEType ?? "", file: dest)
    }

    // ── 2. 공유 화면 ───────────────────────────────────────────────────────────

    /// 웹뷰를 세우고 쿠키를 심는 동안 받은 것을 함께 옮긴다 — 둘 다 끝나야 문서를 연다(받은 것의 목록이 문서 시작 때 들어간다).
    private func openSheet(_ snap: ShareStore.Snapshot) async {
        let cfg = WKWebViewConfiguration()
        //  앱 웹뷰와 섞이지 않는 일회용 저장소 — 심은 쿠키 · 실행 설정은 창이 닫히면 사라진다.
        cfg.websiteDataStore = .nonPersistent()
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        cfg.applicationNameForUserAgent = "LivelyMobile/\(version) LivelyShare"
        cfg.userContentController.add(WeakMessageHandler(self), name: "livelyShare")

        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.navigationDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = .systemBackground
        wv.alpha = 0
        view.insertSubview(wv, belowSubview: spinner)
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            //  키보드 위에서 끝난다 — 화면이 키보드 뒤까지 뻗어 있으면 글 칸을 누를 때 웹킷이 문서를 밀어 올려 [취소] 와 제목이 잘린다.
            //   키보드가 없을 때는 안전 영역의 아래 끝과 같다.
            wv.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        webView = wv
        var comps = URLComponents(url: snap.workspace, resolvingAgainstBaseURL: false)
        comps?.queryItems = [URLQueryItem(name: "share", value: "1")]
        comps?.fragment = nil
        guard let url = comps?.url else { showMessage("워크스페이스 주소 형식이 올바르지 않습니다.", detail: nil); return }
        let planting = Task { @MainActor in await self.plant(snap.cookies, in: cfg.websiteDataStore) }
        await collect()
        trace("받은 것 \(items.count)개 · 글 \(sharedText.isEmpty ? "없음" : "있음")")
        await planting.value
        trace("쿠키 \(snap.cookies.count)개를 심었다")
        guard !finished else { return }
        cfg.userContentController.addUserScript(WKUserScript(source: bootScript(snap), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        wv.load(URLRequest(url: url))
    }

    /// 로그인 쿠키를 심는다 — **웹뷰를 세운 뒤에** 부른다. 저장소는 쓰는 웹뷰가 생겨야 서는데, 그 전에 setCookie 의 답을 기다리면
    /// 답이 오지 않아 창이 로딩 표시에 멈춘다(WebKit 185483 · 시험 실행 51116366483 의 사파리 공유). 답이 늦어도 3초 뒤에는 화면을 연다.
    private func plant(_ cookies: [HTTPCookie], in store: WKWebsiteDataStore) async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let once = Once { cont.resume() }
            let all = DispatchGroup()
            for c in cookies {
                all.enter()
                store.httpCookieStore.setCookie(c) { all.leave() }
            }
            all.notify(queue: .main) { once.fire() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { once.fire() }
        }
    }

    /// 어디까지 왔는지 기기 기록에 남긴다 — 개수와 걸린 시간만. 이름 · 주소 · 쿠키는 적지 않는다.
    private func trace(_ step: String) {
        NSLog("%@", "[lively-share] \(step) · \(Int(Date().timeIntervalSince(opened) * 1000))ms")
    }

    /// 문서 시작 때 넣는다 — 실행 설정(홈과 같은 기본값으로 서게)과 받은 것의 목록. 파일 바이트는 넣지 않는다.
    private func bootScript(_ snap: ShareStore.Snapshot) -> String {
        let payload: [String: Any] = [
            "files": items.map { ["id": $0.id, "name": $0.name, "size": $0.size, "type": $0.type] },
            "text": sharedText,
            "missed": missed,
        ]
        let json = Self.json(payload) ?? "{\"files\":[],\"text\":\"\"}"
        let prefs = Self.json(snap.prefs) ?? "{}"
        return """
        (function(){
          try { var p = \(prefs); for (var k in p) { if (Object.prototype.hasOwnProperty.call(p, k)) localStorage.setItem(k, p[k]); } } catch (e) {}
          Object.defineProperty(window, '__livelyShare', { value: Object.freeze(\(json)), configurable: false, writable: false });
        })();
        """
    }

    private static func json(_ v: Any) -> String? {
        guard let d = try? JSONSerialization.data(withJSONObject: v) else { return nil }
        return String(data: d, encoding: .utf8)
    }

    /// 워크스페이스 밖으로는 나가지 않는다 — 공유 창은 그 한 장만 쓴다.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let host = snapshot?.workspace.host?.lowercased(), let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "about" || (url.scheme == "https" && url.host?.lowercased() == host) { decisionHandler(.allow) } else { decisionHandler(.cancel) }
    }

    /// 서버가 오류로 답하면(502 · 404) 그 문서를 드러내지 않는다 — 우리 문서가 아니라 [닫기] 도 없다.
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard navigationResponse.isForMainFrame, let status = (navigationResponse.response as? HTTPURLResponse)?.statusCode, status >= 400 else { return .allow }
        showMessage("라이블리에 연결하지 못했어요.", detail: "서버 오류로 보내지 못했습니다(\(status)). 잠시 뒤 다시 공유해 주세요.")
        return .cancel
    }

    /// 문서를 다 받았다 — 칸이 서는 것은 신원을 물은 뒤라 조금 늦다. 잠깐 «그렸다» 를 기다리고, 그래도 없으면 그대로 드러낸다(문서에 «여는 중» 과 [닫기] 가 있다).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.reveal() }
    }

    /// 웹 화면을 드러낸다 — 문서가 «그렸다»(ready)고 할 때, 또는 다 받고도 그 말이 없을 때.
    private func reveal() {
        guard let wv = webView, wv.superview != nil, wv.alpha == 0 else { return }
        trace("화면이 열렸다")
        spinner.stopAnimating()
        panel?.removeFromSuperview()
        UIView.animate(withDuration: 0.18) { wv.alpha = 1 }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView.superview != nil else { return }   // 이미 까닭을 말하고 걷었다(위의 오류 답 — 막은 것도 실패로 온다)
        showMessage("라이블리에 연결하지 못했어요.", detail: error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showMessage("라이블리에 연결하지 못했어요.", detail: error.localizedDescription)
    }

    /// 메모리가 모자라면 iOS 가 웹 화면만 먼저 끈다 — 흰 창으로 남기지 않는다.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showMessage("화면이 멈췄습니다.", detail: "닫고 다시 공유해 주세요.")
    }

    // ── 3. 문서와 주고받기 ──────────────────────────────────────────────────────

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let host = snapshot?.workspace.host?.lowercased(),
              message.frameInfo.securityOrigin.host.lowercased() == host,
              let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
        switch op {
        case "ready":
            reveal()
        case "upload":
            if let id = body["id"] as? String, let raw = body["url"] as? String, let url = URL(string: raw) { startUpload(id: id, to: url) }
        case "cancel-upload":
            if let id = body["id"] as? String { uploads.removeValue(forKey: id)?.cancel() }
        case "sent":
            //  «보냈어요» 를 잠깐 보인 뒤 닫는다.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { [weak self] in self?.finish(done: true) }
        case "close":
            finish(done: false)
        default:
            break
        }
    }

    private func startUpload(id: String, to url: URL) {
        guard uploads[id] == nil, let item = items.first(where: { $0.id == id }), let snap = snapshot else { return }
        guard url.scheme == "https", let host = url.host, host.lowercased() == snap.workspace.host?.lowercased(), url.path.hasPrefix("/api/ui/") else {
            emit(["id": id, "ok": false, "error": "파일을 올릴 주소가 이 워크스페이스의 주소와 다릅니다"])
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "PUT"
        req.httpShouldHandleCookies = false   // 확장의 쿠키 저장소는 비어 있다 — 앱이 옮겨 둔 것을 손으로 싣는다
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        for (k, v) in HTTPCookie.requestHeaderFields(with: snap.cookies.filter { ShareStore.applies($0, to: host) }) {
            req.setValue(v, forHTTPHeaderField: k)
        }
        let watch = UploadProgress { [weak self] pct in self?.emit(["id": id, "pct": pct]) }
        uploads[id] = Task { @MainActor [weak self] in
            do {
                let (data, resp) = try await URLSession.shared.upload(for: req, fromFile: item.file, delegate: watch)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                if (200..<300).contains(status) {
                    self?.emit(["id": id, "ok": true, "body": json ?? [:]])
                } else {
                    let why = (json?["error"] as? String) ?? ""
                    let msg = status == 401 ? "로그아웃되었습니다. 라이블리 앱을 열어 다시 로그인해 주세요"
                        : status == 413 ? "파일이 너무 큽니다"
                        : "서버 오류로 파일을 올리지 못했습니다(\(status))" + (why.isEmpty ? "" : " " + why)
                    self?.emit(["id": id, "ok": false, "error": msg])
                }
            } catch {
                if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
                self?.emit(["id": id, "ok": false, "error": error.localizedDescription])
            }
            self?.uploads.removeValue(forKey: id)
        }
    }

    /// 문서에 알린다 — window 의 'lively:share' 사건.
    private func emit(_ detail: [String: Any]) {
        guard let json = Self.json(detail) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('lively:share', { detail: \(json) }));", completionHandler: nil)
    }

    // ── 끝내기 ─────────────────────────────────────────────────────────────────

    private func finish(done: Bool) {
        guard !finished else { return }
        finished = true
        uploads.values.forEach { $0.cancel() }
        uploads.removeAll()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "livelyShare")
        if let d = tmpDir { try? FileManager.default.removeItem(at: d) }
        if done {
            extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        } else {
            extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
        }
    }

    /// 웹 화면을 띄울 수 없을 때의 한 장 — 까닭과 [닫기].
    private func showMessage(_ title: String, detail: String?) {
        trace("안내를 띄웠다")
        spinner.stopAnimating()
        webView?.removeFromSuperview()
        showPanel(title, detail: detail, below: nil)
    }

    /// 안내 글과 [닫기] — anchor 가 있으면 그 아래, 없으면 창 가운데.
    private func showPanel(_ title: String, detail: String?, below anchor: UIView?) {
        panel?.removeFromSuperview()
        let t = UILabel()
        t.text = title
        t.font = .systemFont(ofSize: 17, weight: .semibold)
        t.textAlignment = .center
        t.numberOfLines = 0
        let d = UILabel()
        d.text = detail
        d.font = .systemFont(ofSize: 14)
        d.textColor = .secondaryLabel
        d.textAlignment = .center
        d.numberOfLines = 0
        d.isHidden = detail == nil
        var bc = UIButton.Configuration.filled()
        bc.title = "닫기"
        bc.baseBackgroundColor = UIColor(red: 0x16 / 255.0, green: 0xC7 / 255.0, blue: 0x9A / 255.0, alpha: 1)
        let b = UIButton(configuration: bc, primaryAction: UIAction { [weak self] _ in self?.finish(done: false) })
        let stack = UIStackView(arrangedSubviews: [t, d, b])
        stack.axis = .vertical
        stack.spacing = 12
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        panel = stack
        NSLayoutConstraint.activate([
            anchor.map { stack.topAnchor.constraint(equalTo: $0.bottomAnchor, constant: 20) } ?? stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
        ])
    }
}

/// 한 번만 부른다 — 답과 시간 한도 가운데 먼저 온 쪽. 주 스레드에서만 쓴다.
private final class Once: @unchecked Sendable {
    private var run: (() -> Void)?
    init(_ run: @escaping () -> Void) { self.run = run }
    func fire() { let r = run; run = nil; r?() }
}

/// 올리기 진행 — 보낸 바이트를 0~100 으로. 같은 정수는 다시 알리지 않는다.
private final class UploadProgress: NSObject, URLSessionTaskDelegate {
    private let onPct: (Int) -> Void
    private var last = -1
    init(_ onPct: @escaping (Int) -> Void) { self.onPct = onPct }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        let pct = Int(Double(totalBytesSent) / Double(totalBytesExpectedToSend) * 100)
        guard pct != last else { return }
        last = pct
        DispatchQueue.main.async { self.onPct(pct) }
    }
}

/// 웹뷰의 메시지 처리기는 처리기를 꽉 쥔다 — 화면을 약하게 쥐는 대리인을 끼운다(안 그러면 화면이 풀리지 않는다).
///  @MainActor — 웹킷이 주 스레드에서 부르고, 받는 화면(UIViewController)도 주 스레드 것이다.
@MainActor
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: ShareViewController?
    init(_ target: ShareViewController) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.receive(message)
    }
}
