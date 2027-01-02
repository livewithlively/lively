// #6565 — 아이폰 앱에서 «내려받기» 를 누르면 파일이 iOS 공유 창으로 간다. 진짜 브라우저에서 진짜 코드로 눌러 본다.
//  앱의 웹뷰는 <a download> 를 받아 주지 않아 어느 자리의 내려받기든 아무 일이 없었다(원준 2026-12-27).
//  여기서 못 보는 것: iOS 가 실제로 공유 창을 띄우는 것 — 시뮬레이터 시험(mobile/e2e/ios-share)이 본다. 여기서는 navigator.share 에 무엇이 가는지까지다.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from "./headless-chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");
let fail = 0;
const ok = (cond, name, got) => { console.log(`${cond ? "ok  " : "FAIL"} ${name}${cond ? "" : " — " + JSON.stringify(got)}`); if (!cond) fail++; };
const same = (got, want, name) => { let e = null; try { assert.deepEqual(got, want); } catch (x) { e = x; } ok(!e, name, got); };

// ── 글자로 보는 것 ──────────────────────────────────────────────────────────
//  21 화면 코드는 누르기 전에 a 를 문서에 붙인다 — 안 붙이면 document 의 click 이 오지 않아 저장으로 못 잇는다.
const walk = (d) => readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d + "/" + e.name) : /\.(ts|html)$/.test(e.name) ? [d + "/" + e.name] : []));
const files = [...walk("web"), ...walk("apps/builtin")].map((f) => [f, read(f)]);
const makers = files.filter(([, s]) => /\bel\('a', \{[^}\n]*\bdownload:/.test(s) || /\.download = /.test(s));
ok(makers.length >= 6, "21 내려받기 자리를 찾는다(못 찾으면 이 시험이 아무것도 안 본다)", makers.map((x) => x[0]));
for (const [f, s] of makers) {
  for (const m of s.matchAll(/\bel\('a', \{[^}\n]*\bdownload:|\.download = /g)) {
    const near = s.slice(m.index, m.index + 420), at = near.search(/\ba\.click\(\)/);
    ok(at > 0 && /body\.append(Child)?\(a\)/.test(near.slice(0, at)), `21 ${f} — 문서에 붙인 뒤 누른다`, near.slice(0, 160));
  }
}
const RT = read("web/v2/app-ui-runtime.ts");
ok(/installPhoneSave\(\);/.test(read("web/main.ts")) && /installPhoneSave\(\);/.test(read("web/standalone/terminal.entry.ts")), "12 셸과 터미널이 부팅 때 단다");
ok(/NSPhotoLibraryAddUsageDescription/.test(read("mobile/ios/App/App/Info.plist")), "아이폰 앱에 «사진에 저장» 을 묻는 문구가 있다(없으면 공유 창의 [이미지 저장] 이 사진 보관함 «전체» 접근을 묻는다 — iOS 26 실측)");

// ── 브라우저에서 보는 것 ────────────────────────────────────────────────────
const chrome = findChrome();
if (!chrome) { console.log("skip 브라우저 시험 미실행 — Chrome 이 없습니다."); process.exit(fail ? 1 : 0); }

const bundle = async (contents, globalName) => (await build({
  stdin: { contents, resolveDir: root }, bundle: true, write: false, format: "iife", globalName, legalComments: "none",
  plugins: [{ name: "core", setup(b) {   // core 배럴은 화면 모듈을 통째로 끌고 온다 — 내려받기가 쓰는 넷만 진짜로 준다
    b.onResolve({ filter: /\/core\.js$/ }, () => ({ path: "core", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ resolveDir: path.join(root, "web"),
      contents: "export { el } from './lib/dom.js'; export { toast } from './lib/overlay.js'; export const TOKEN_KEY = 't', api = async () => ({});" }));
  } }],
})).outputFiles[0].text.replace(/<\/script/g, "<\\/script");
const shellJs = await bundle("export * from './web/lib/phone-save.ts'; export { authDownload } from './web/projects/files-upload.ts';", "SHELL");
const termJs = await bundle("export * from './web/standalone/phone-save.ts';", "TERM");
const runtime = (await import("data:text/javascript;base64," + Buffer.from(RT.replace(/^import .*$/gm, "")).toString("base64"))).APP_RUNTIME_JS;

/** 페이지 안에서 돈다 — 결과를 { 이름: 값 } 으로 모은다. */
async function page() {
  const R = {}, calls = [], sleep = (n) => new Promise((r) => setTimeout(r, n));
  let mode = "ok", hold = null;
  const err = (n) => new DOMException("시험", n);
  if (window.NO_SHARE) Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  else Object.defineProperty(navigator, "share", { configurable: true, value: async ({ files }) => {
    calls.push(await Promise.all(files.map(async (f) => [f.name, f.type, await f.text()])));
    if (mode === "hold") return new Promise((r) => { hold = r; });
    if (mode !== "ok") throw mode === "TypeError" ? new TypeError("시험") : err(mode);
  } });
  const take = () => calls.splice(0), text = (q) => document.querySelector(q)?.textContent || "", card = () => document.querySelector(".dl-ready");
  const cardBtn = (t) => [...card().querySelectorAll("button")].find((b) => b.textContent === t);
  const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await sleep(30); await sleep(40); };
  let stopped = null;
  addEventListener("click", (e) => { if (e.target.closest?.("a")) { stopped = e.defaultPrevented; e.preventDefault(); } });
  const link = (href, name) => { const a = document.createElement("a"); a.href = href; if (name !== null) a.download = name; document.body.append(a); a.click(); a.remove(); return stopped; };
  const blobUrl = (s, type = "text/plain") => URL.createObjectURL(new Blob([s], { type }));
  const android = /Android/.test(navigator.userAgent) && /LivelyMobile/.test(navigator.userAgent);
  if (android && !window.NO_SHARE) {
    Object.defineProperty(navigator, "share", { value: undefined });
    window.livelyApp = { saveFile: async (file) => {
      calls.push([[file.name, file.type, await file.text()]]);
      if (mode === "fail") throw new Error("저장 공간 부족");
      return mode !== "cancel";
    } };
  }
  if (window.BRIDGE && !android) {
    window.livelyApp = { saveFile: async (file) => {
      R.bridgeCalls = (R.bridgeCalls || 0) + 1;
      await navigator.share({ files: [file] });
      return true;
    } };
  }
  SHELL.installPhoneSave();

  R.stop1 = link(blobUrl("가나", "application/pdf"), "보고서.pdf");
  if (R.stop1) await until(() => calls.length || (window.NO_SHARE && text("#toasts")));
  else await sleep(120);   // 브라우저는 저장 창을 호출하지 않는다.
  R.r1 = take(); R.card1 = !!card();
  if (window.BRIDGE && !android) return R;
  if (android) {
    if (window.NO_SHARE || !R.stop1) { R.notice = !!text("#toasts"); return R; }
    mode = "cancel"; link(blobUrl("원문"), "보존.txt"); await until(card); R.cancel = take();
    mode = "fail"; cardBtn("저장").click(); await until(() => text("#toasts").includes("저장 공간 부족")); R.fail = take();
    mode = "ok"; cardBtn("저장").click(); await until(() => !card()); R.retry = take();
    for (const k of ["board", "term"]) {
      const f = document.createElement("iframe"); f.src = k + ".html";
      await new Promise((r) => { f.onload = r; document.body.append(f); });
      f.contentWindow.run(k + ".txt"); await until(() => calls.length); R[k] = take(); f.remove();
    }
    R.frame = await appFrame();
    return R;
  }
  if (window.NO_SHARE) return R;
  if (!R.stop1) { R.frame = await appFrame(); return R; }   // 보통 브라우저 — 여기까지만

  mode = "NotAllowedError"; link(blobUrl("늦음"), "늦음.txt"); await until(card); R.r4a = take(); R.r4card = card().textContent;
  mode = "ok"; cardBtn("저장").click(); await until(() => !card()); R.r4b = take(); R.r4left = !!document.querySelector(".dl-list");
  mode = "AbortError"; link(blobUrl("x"), "닫음.txt"); await until(() => calls.length); R.r5 = [take().length, !!card(), text("#toasts")];
  mode = "NotAllowedError"; link(blobUrl("x"), "남음.txt"); await until(card); take(); mode = "AbortError"; cardBtn("저장").click(); await until(() => calls.length); R.r23 = [take().length, card()?.querySelector(".up-prog-label").textContent]; cardBtn("닫기").click();
  mode = "TypeError"; link(blobUrl("x"), "못함.txt"); await until(() => text("#toasts")); R.r19 = [take().length, !!card(), /저장하지 못했습니다/.test(text("#toasts"))];
  document.querySelector("#toasts").replaceChildren();

  mode = "ok"; const realFetch = window.fetch, slow = {};
  window.fetch = (u, o) => (slow[u] !== undefined ? new Promise((r) => setTimeout(() => r(new Response(new Blob([u], { type: "text/plain" }), { headers: { "X-File-Size": String(u.length) } })), slow[u])) : realFetch(u, o));
  slow["/a"] = 10; slow["/b"] = 900;
  void SHELL.authDownload("/a", "가.txt"); void SHELL.authDownload("/b", "나.txt");
  await until(() => calls.length); R.r6 = take().map((c) => c.map((f) => [f[0], f[2]]));

  slow["/c"] = 10; slow["/d"] = 3000; { const t0 = performance.now();
    void SHELL.authDownload("/c", "작음.txt"); void SHELL.authDownload("/d", "큼.txt");
    await until(() => calls.length); R.r22 = [performance.now() - t0 < 2600, take().map((c) => c.map((f) => f[0]))]; await until(() => calls.length); R.r22b = take().map((c) => c.map((f) => f[0])); }

  mode = "hold"; link(blobUrl("먼저"), "먼저.txt"); await until(() => calls.length); take();
  mode = "InvalidStateError"; link(blobUrl("나중"), "나중.txt"); await until(card); take(); hold(); await until(() => /나중/.test(card()?.textContent || "")); R.r7 = card()?.querySelector(".up-prog-label").textContent;
  cardBtn("닫기").click(); R.r20 = [!!card(), !!document.querySelector(".dl-list")];
  mode = "ok"; link(blobUrl("다시"), "다시.txt"); await until(() => calls.length); R.r20b = take().map((c) => c.map((f) => f[0]));

  link("/file.csv", "기록.csv"); await until(() => calls.length); R.r8 = take();
  link("/file.csv", ""); await until(() => calls.length); R.r8name = take().map((c) => c[0][0]);
  window.fetch = async () => new Response("x", { headers: { "Content-Disposition": "attachment; filename=\"a.txt\"; filename*=UTF-8''" + encodeURIComponent("서버 이름.txt") } });
  link("/s/abc", ""); await until(() => calls.length); R.r8cd = take().map((c) => c[0][0]);
  { const a = document.createElement("a"); a.target = "_blank"; a.href = "/api/ui/notion-assets/abc.hwp"; document.body.append(a); a.click(); const s1 = stopped; await until(() => calls.length); const got = take().map((c) => c[0][0]);
    a.href = "/api/ui/me"; a.click(); await sleep(150); R.r24 = [s1, got, stopped, take().length]; a.remove(); }
  window.fetch = realFetch;
  await sleep(300); document.querySelector("#toasts").replaceChildren();
  link("/none.csv", "없음.csv"); await until(() => /못했습니다/.test(text("#toasts"))); R.r9 = [take().length, /파일을 받지 못했습니다/.test(text("#toasts"))];
  { const u = blobUrl("거둠"); link(u, "거둠.txt"); URL.revokeObjectURL(u); await until(() => calls.length); R.r10 = take(); }
  R.r11 = ["a/b:c.txt", "가".repeat(200) + ".hwp", "😀".repeat(200) + ".png", "계약\u202efdp.exe", "\u0001줄\n바꿈.md", "", "..", ".숨김", "점.이.여럿.pdf"].map(SHELL.phoneFileName);
  R.r17 = link("#x", null); await sleep(100); R.r17n = take().length;

  const frame = async (src) => { const f = document.createElement("iframe"); f.src = src; document.body.append(f); await new Promise((r) => { f.onload = r; }); return f; };
  for (const k of ["board", "term"]) { const f = await frame(k + ".html"); f.contentWindow.run(k + ".txt"); await until(() => calls.length); R["r12" + k] = [take(), f.contentWindow.shared]; f.remove(); }
  window.dispatchEvent(new MessageEvent("message", { origin: "https://evil.example", data: { type: SHELL.SAVE_MSG, name: "x", blob: new Blob(["x"]) } })); await sleep(120); R.r13 = take().length;
  R.frame = await appFrame();
  return R;

  /** 붙은 앱 — 셸의 다리(web/v2/app-ui.ts)가 하는 일(이 프레임에서 온 ui/saveFile 을 저장)만 흉내 내고, 액자 안은 진짜 SDK 다. */
  async function appFrame() {
    const out = {}, f = document.createElement("iframe");
    f.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-downloads");
    let sent = 0, info = null, opened = null;
    addEventListener("message", (e) => { if (e.source !== f.contentWindow) return; if (e.data?.method === "ui/saveFile") { sent++; SHELL.savePhoneFile(e.data.params.name, e.data.params.blob); } if (e.data?.method === "ui/openExternal") opened = e.data.params.url; if (e.data?.info) info = e.data.info; });
    f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'"><script>window.__c = URL.createObjectURL; window.__k = HTMLAnchorElement.prototype.click;<\/script><script>${window.RUNTIME}<\/script><script>
      function go(n) {
        if (n === "named" || n === "tail") window.fetch = function (u) { return Promise.resolve(new Response(u, { headers: n === "named" ? { "Content-Disposition": "attachment; filename*=UTF-8" + "\u0027\u0027" + encodeURIComponent("서버가 준 이름.pdf") } : {} })); };
        if (n === "named" || n === "tail" || n === "blocked") { var s = document.createElement("a"); s.href = "https://files.example/s/%EA%B0%80.csv?x=1"; s.download = ""; document.body.append(s); s.click(); s.remove(); return; }
        var a = document.createElement('a'), u = n === 'data' ? 'data:text/csv;charset=utf-8,' + encodeURIComponent('가,나') : n === 'b64' ? 'data:image/png;base64,' + btoa('PNG+/') : URL.createObjectURL(new Blob([n], { type: 'text/plain' }));
        a.href = u; a.download = n + '.txt';
        if (n === 'loose') a.click(); else if (n === 'event') a.dispatchEvent(new MouseEvent('click')); else { document.body.append(a); a.click(); a.remove(); }
        URL.revokeObjectURL(u);
      }
      addEventListener('message', function (e) { if (e.data.go) go(e.data.go); if (e.data.ask) parent.postMessage({ info: [URL.createObjectURL === window.__c, HTMLAnchorElement.prototype.click === window.__k] }, '*'); });
    <\/script>`;
    document.body.append(f); await new Promise((r) => { f.onload = r; });
    f.contentWindow.postMessage({ ask: 1 }, "*"); await until(() => info); out.native = info;
    if (info[0]) return out;
    for (const n of ["attached", "loose", "event", "data", "b64"]) { f.contentWindow.postMessage({ go: n }, "*"); await until(() => calls.length); out[n] = take(); }
    out.sent = sent;
    f.contentWindow.postMessage({ go: "blocked" }, "*"); await until(() => opened); out.opened = [opened, take().length];
    for (const n of ["named", "tail"]) { f.contentWindow.postMessage({ go: n }, "*"); await until(() => calls.length); out[n] = take().map((c) => c[0][0]); }
    return out;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "phone-save-src-"));
const run = async (ua, noShare = false, bridge = false) => {
  const inner = (js, call) => `<!doctype html><meta charset="utf-8"><body><script>window.shared = 0; Object.defineProperty(navigator, "share", { configurable: true, value: async () => { window.shared++; } });</script><script>${js}</script><script>${call}
    window.run = (n) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([n], { type: "text/plain" })); a.download = n; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(a.href); };</script>`;
  writeFileSync(path.join(dir, "board.html"), inner(shellJs, "SHELL.installPhoneSave();"));
  writeFileSync(path.join(dir, "term.html"), inner(termJs, "TERM.installPhoneSave();"));
  writeFileSync(path.join(dir, "file.csv"), "a,b");
  const html = `<!doctype html><meta charset="utf-8"><body><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><div id="toasts"></div><pre id="out">PENDING</pre><script>${shellJs}</script><script>window.NO_SHARE = ${noShare}; window.BRIDGE = ${bridge}; window.RUNTIME = ${JSON.stringify(runtime).replace(/<\//g, "<\\/")};</script><script>
    (${page})().catch((e) => ({ error: String(e && e.stack || e) })).then((r) => { document.getElementById("out").textContent = JSON.stringify(r) + "ENDRESULT"; document.getElementById("pending").removeAttribute("src"); });</script>`;
  const o = readOut(await dumpDom(chrome, { html, serve: true, realTime: true, prefix: "phone-save-", timeoutMs: 60000, copy: ["board.html", "term.html", "file.csv"].map((n) => path.join(dir, n)), args: ua ? [`--user-agent=${ua}`] : [] }));
  assert.notEqual(o.text, null, "페이지가 결과를 내지 않았다 " + o.out);
  const r = JSON.parse(o.text); assert.ok(!r.error, r.error); return r;
};
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LivelyMobile/2.0.1";
try {
  const next = await run(IPHONE, false, true);
  same([next.bridgeCalls, next.r1], [1, [[["보고서.pdf", "application/pdf", "가나"]]]], "아이폰도 앱의 공통 저장 기능을 먼저 쓴다");
  const r = await run(IPHONE);
  same([r.stop1, r.r1, r.card1], [true, [[["보고서.pdf", "application/pdf", "가나"]]], false], "1 누르면 공유 창에 그 파일이 한 번 간다 · 원래 이동은 막는다");
  same(r.r4a, [[["늦음.txt", "text/plain", "늦음"]]], "4 늦게 끝난 파일도 먼저 공유 창을 불러 본다");
  ok(/늦음\.txt/.test(r.r4card) && /저장을 눌러 주세요/.test(r.r4card), "4 거절되면 [저장] 카드가 남는다", r.r4card);
  same([r.r4b, r.r4left], [[[["늦음.txt", "text/plain", "늦음"]]], false], "4 [저장] 을 누르면 그 파일이 간다 · 카드가 사라진다");
  same(r.r5, [1, false, ""], "5 사람이 닫으면 오류도 카드도 없다");
  same(r.r23, [1, "남음.txt"], "23 카드에서 연 공유 창을 닫으면 카드는 남는다");
  same(r.r19, [1, false, true], "19 못 받는 파일이면 말하고 카드를 남기지 않는다");
  same(r.r6, [[["가.txt", "/a"], ["나.txt", "/b"]]], "6 함께 받은 파일은 공유 창 한 번에 모두 간다");
  same([r.r22, r.r22b], [[true, [["작음.txt"]]], [["큼.txt"]]], "22 큰 파일 하나가 다 받은 파일을 붙잡지 않는다");
  same(r.r7, "나중.txt", "7 공유 창이 떠 있는 동안 온 파일은 카드로 남는다");
  same([r.r20, r.r20b], [[false, false], [["다시.txt"]]], "20 [닫기] 는 버린다 · 다음 내려받기는 된다");
  same(r.r8, [[["기록.csv", "application/octet-stream", "a,b"]]], "8 서버 주소는 받아서 넘긴다");
  same([r.r8name, r.r8cd], [["file.csv"], ["서버 이름.txt"]], "8 이름이 비면 서버가 준 이름 · 주소의 끝 이름");
  same(r.r24, [true, ["서버 이름.txt"], false, 0], "24 지식 문서 속 첨부 링크도 저장한다 · 다른 서버 주소 링크는 그대로");
  same(r.r9, [0, true], "9 서버가 거절하면 말한다 · 공유 창은 열지 않는다");
  same(r.r10, [[["거둠.txt", "text/plain", "거둠"]]], "10 곧바로 거둔 blob 주소도 받는다");
  same(r.r11, ["a_b_c.txt", "가".repeat(60) + ".hwp", "😀".repeat(60) + ".png", "계약_fdp.exe", "_줄_바꿈.md", "download", "download", "숨김", "점.이.여럿.pdf"], "11 이름을 쓸 수 있게 고친다");
  same([r.r17, r.r17n], [false, 0], "17 보통 링크는 건드리지 않는다");
  for (const k of ["board", "term"]) same(r["r12" + k], [[[[k + ".txt", "text/plain", k + ".txt"]]], 0], `12 액자(${k}) 안의 내려받기를 바깥 화면이 저장한다`);
  same(r.r13, 0, "13 다른 출처의 부탁은 무시한다");
  const t = (n, s = n, ty = "text/plain") => [[[n + ".txt", ty, s]]];
  same([r.frame.native, r.frame.attached, r.frame.loose, r.frame.event], [[false, false], t("attached"), t("loose"), t("event")], "14 붙은 앱 — 붙인 a · 안 붙인 a.click() · dispatchEvent");
  same([r.frame.data, r.frame.b64, r.frame.sent], [t("data", "가,나", "text/csv;charset=utf-8"), t("b64", "PNG+/", "image/png"), 5], "15 붙은 앱 — data: 주소");
  same([r.frame.opened, r.frame.named, r.frame.tail], [["https://files.example/s/%EA%B0%80.csv?x=1", 0], ["서버가 준 이름.pdf"], ["가.csv"]], "25 붙은 앱의 서버 주소 — 막히면 사파리로 · 받으면 서버가 준 이름, 없으면 주소의 끝 이름");
  const uaApp = IPHONE.replace("iPhone; CPU iPhone OS 26_3 like Mac OS X", "Linux; Android 16; Pixel 9");
  const android = await run(uaApp);
  same([android.stop1, android.r1, android.card1], [true, r.r1, false], "안드로이드 공유 API 없이 저장 창에 파일을 한 번 전달한다");
  same([android.cancel, android.fail, android.retry], Array(3).fill(t("보존", "원문")), "취소와 쓰기 오류 뒤에 같은 자료로 재시도한다");
  same([android.board, android.term, android.frame?.loose, android.frame?.data], [t("board", "board.txt"), t("term", "term.txt"), r.frame.loose, r.frame.data], "안드로이드 보드·터미널·붙은 앱에서 저장한다");
  const old = await run(uaApp, true);
  same([old.notice, old.r1], [true, []], "저장 창이 없는 옛 앱은 안내한다");
  for (const [ua, name] of [[null, "2 · 16 보통 브라우저"], ["Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140", "안드로이드 브라우저"]]) {
    const q = await run(ua);
    same([q.stop1, q.r1, q.frame.native], [false, [], [true, true]], `${name} — 가로채지 않는다 · SDK 가 함수를 바꾸지 않는다`);
  }
  const n = await run(IPHONE, true);
  same([n.stop1, n.r1], [false, []], "18 공유 창이 없는 옛 아이폰 — 가로채지 않는다");
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(fail ? `실패 ${fail}` : "두 앱의 파일 저장 시험 통과");
process.exitCode = fail ? 1 : 0;
