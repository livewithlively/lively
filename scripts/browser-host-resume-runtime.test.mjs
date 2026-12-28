#!/usr/bin/env node
// AI 브라우저 — 로그인을 넘긴 동안 줄이 끊기고 · 창이 닫히고 · 로그인이 끝나는 순서 (#6584 · 2026-12-28 QA 실측)
//
//  실측(QA · 피그마의 구글 로그인): 앞단이 스트림을 2분마다 끊어 넘김이 실패했고 · 구글 마무리 창이 탭을 닫아 빈 화면만 남은 채 AI 는 50초를 채웠고 ·
//   로그인을 마친 뒤에도 사람이 [완료]를 누르지 않으면 AI 는 다음 50초까지 몰랐다.
//
// 사양:
//  HR1 ★ 넘김을 기다리는 중 스트림이 끊기면 1초 안에 다시 붙고(resume=1) · 다시 밀린 같은 명령을 두 번 하지 않는다(부탁은 하나)
//  HR2 ★ 창이 스스로 닫히면 곧바로 page_closed 로 답하고 · 처음 연 주소로 돌아가 있고 · 사람의 단추는 남는다
//  HR3 ★ 로그인 화면을 벗어나 머물면 done · auto 로 답하고 단추를 걷는다 · 중간의 구글 화면에서는 답하지 않는다
//  HR4 ★ 화면이 미리 연 주소로 가라는 첫 이동은 다시 싣지 않는다 · 두 번째는 싣는다
//  HR5   답을 보내다 줄이 끊기면(TypeError) 들고 있다가 같은 명령이 다시 밀릴 때 보낸다 — 두 번 하지 않는다
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const entry = `export * from ${JSON.stringify(path.join(ROOT, "web/v2/browser-tabs.ts"))}; export { startBrowserHost } from ${JSON.stringify(path.join(ROOT, "web/v2/browser-host.ts"))};`;
const bundle = execFileSync(path.join(ROOT, "node_modules/.bin/esbuild"), ["--bundle", "--format=iife", "--global-name=BH", "--platform=browser", "--log-level=error", "--loader=ts", `--sourcefile=entry.ts`],
  { input: entry, cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const PAGE = `<!doctype html><meta charset="utf-8"><div id="app"></div><pre id="out">PENDING</pre>
<script>
  const streams = [], replies = []; let failReply = 0;
  const enc = new TextEncoder();
  window.fetch = async (url, o) => {
    url = String(url);
    if (url.includes('/browser/host/stream')) {
      let c; const body = new ReadableStream({ start(x) { c = x; } });
      streams.push({ url, at: Date.now(), push: (d) => c.enqueue(enc.encode('event: cmd\\ndata: ' + JSON.stringify(d) + '\\n\\n')), cut: () => c.error(new TypeError('network')) });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url.includes('/browser/host/reply')) {
      if (failReply > 0) { failReply--; throw new TypeError('Failed to fetch'); }
      replies.push({ at: Date.now(), ...JSON.parse(o.body) });
    }
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
</script>
<script>${bundle.replace(/<\/script/g, "<\\/script")}</script>
<script>
(async function(){
  const R = {}; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const S = 'box-test-00000001', LOGIN = 'https://www.figma.com/login', SET = 'https://www.figma.com/settings', FILES = 'https://www.figma.com/files/team/1/recents';
  //  webview 흉내 — 주소를 실으면 사건을 낸다. 로그인 전의 설정 화면은 로그인 화면으로 돌아간다(피그마와 같다).
  let signedIn = false; const loads = [];
  const wire = (t) => { const v = t.view; if (v.__w) return t; v.__w = 1; let u = v.getAttribute('src') || 'about:blank';
    v.getURL = () => u; v.getTitle = () => 't'; v.executeJavaScript = async () => null; v.canGoBack = () => false; v.sendInputEvent = async () => {};
    v.go = (x) => { u = x === SET && !signedIn ? LOGIN : x; v.dispatchEvent(new Event('did-start-loading')); v.dispatchEvent(new Event('did-navigate')); v.dispatchEvent(new Event('did-stop-loading')); };
    v.loadURL = async (x) => { loads.push(x); v.go(x); };
    v.dispatchEvent(new Event('dom-ready')); if (u !== 'about:blank') v.go(u); return t; };
  const cur = () => streams[streams.length - 1];
  const rep = (id) => replies.filter((r) => r.id === id);
  try {
    BH.startBrowserHost(); await sleep(50);
    const t0 = Date.now();
    R.pr = BH.primeTab(S, SET, t0); const t = wire(BH.getTab(S)); await sleep(20);
    const before = loads.length;
    cur().push({ id: 'n1', op: 'navigate', session: S, args: { url: SET }, ttl_ms: 30000 }); await sleep(400);
    R.hr4 = { url: rep('n1')[0]?.result?.url, note: !!rep('n1')[0]?.result?.note, reloaded: loads.length - before };
    cur().push({ id: 'n2', op: 'navigate', session: S, args: { url: SET }, ttl_ms: 30000 }); await sleep(400);
    R.hr4b = loads.length - before;
    await sleep(11000);
    //  HR1
    const cmd = { id: 'h1', op: 'handoff', session: S, args: { message: '로그인해 주세요', wait_seconds: 50, keep: true }, ttl_ms: 70000 };
    cur().push(cmd); await sleep(200);
    const ask = t.handoff, n = streams.length, cutAt = Date.now();
    cur().cut(); await sleep(1000);
    R.hr1 = { again: streams.length - n, ms: cur().at - cutAt, resume: /[?&]resume=1/.test(cur().url) };
    cur().push(cmd); await sleep(200);
    R.hr1.same = t.handoff === ask && !!ask; R.hr1.early = rep('h1').length;
    //  HR2
    const closeAt = Date.now(); t.view.dispatchEvent(new Event('close')); await sleep(300); wire(t); await sleep(50);
    const h1 = rep('h1');
    R.hr2 = { n: h1.length, ok: h1[0]?.ok, closed: h1[0]?.result?.page_closed, ms: (h1[0]?.at || 0) - closeAt, url: t.url, btn: !!t.handoff };
    //  HR3
    cur().push({ id: 'h2', op: 'handoff', session: S, args: { message: '구글로 로그인해 주세요', wait_seconds: 50, keep: true }, ttl_ms: 70000 }); await sleep(100);
    t.view.go('https://accounts.google.com/v3/signin'); await sleep(4000);
    R.hr3 = { mid: rep('h2').length };
    signedIn = true; const inAt = Date.now(); t.view.go(FILES); await sleep(4000);
    const h2 = rep('h2')[0]; R.hr3.r = { done: h2?.result?.done, auto: h2?.result?.auto, url: h2?.result?.url }; R.hr3.ms = (h2?.at || 0) - inAt; R.hr3.btn = !!t.handoff;
    //  HR5
    failReply = 1; const l5 = loads.length; const c5 = { id: 'n5', op: 'navigate', session: S, args: { url: SET }, ttl_ms: 30000 };
    cur().push(c5); await sleep(500); const none = rep('n5').length;
    cur().push(c5); await sleep(300);
    R.hr5 = { none, after: rep('n5').length, ok: rep('n5')[0]?.ok, loads: loads.length - l5 };
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + '\\nENDRESULT';
})();
</script>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "browser-host-resume-", virtualTimeBudget: 60000 });
const res = readOut(dom);
if (!res.text) { console.error("FAIL  결과를 못 읽었다:", String(res.out).slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.SHOW) console.log(JSON.stringify(R, null, 1));
if (R.error) { console.error("FAIL  페이지 오류:", R.error); process.exit(1); }
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("ok  " + name); } catch (e) { console.error("FAIL " + name + "\n  " + e.message); process.exitCode = 1; } };
t("HR1 ★ 줄이 끊겨도 곧바로 다시 붙고 부탁은 하나다", () => {
  assert.equal(R.hr1.again, 1, "★ 다시 붙지 않았다"); assert.ok(R.hr1.ms < 1000, `★ 다시 붙는 데 ${R.hr1.ms}ms`); assert.equal(R.hr1.resume, true);
  assert.equal(R.hr1.same, true, "★ 다시 밀린 명령이 부탁을 새로 띄웠다"); assert.equal(R.hr1.early, 0);
});
t("HR2 ★ 창이 닫히면 곧바로 알리고 처음 주소로 돌아간다", () => {
  assert.equal(R.hr2.n, 1, "★ 답이 없거나 두 번 갔다"); assert.equal(R.hr2.ok, true); assert.equal(R.hr2.closed, true); assert.ok(R.hr2.ms < 1000);
  assert.equal(R.hr2.url, "https://www.figma.com/login", "★ 빈 화면이 남았다"); assert.equal(R.hr2.btn, true);
});
t("HR3 ★ 로그인이 끝나면 [완료] 없이 이어 간다 — 구글 화면에서는 기다린다", () => {
  assert.equal(R.hr3.mid, 0, "★ 구글 화면을 끝으로 봤다"); assert.deepEqual(R.hr3.r, { done: true, auto: true, url: "https://www.figma.com/files/team/1/recents" });
  assert.ok(R.hr3.ms < 4000); assert.equal(R.hr3.btn, false, "끝났는데 «내 차례» 가 남았다");
});
t("HR4 ★ 미리 연 화면을 다시 싣지 않는다(두 번째는 싣는다)", () => {
  assert.equal(R.pr, true); assert.deepEqual(R.hr4, { url: "https://www.figma.com/login", note: true, reloaded: 0 }); assert.equal(R.hr4b, 1);
});
t("HR5 보내지 못한 답은 다시 밀릴 때 보낸다 — 두 번 하지 않는다", () => { assert.deepEqual(R.hr5, { none: 0, after: 1, ok: true, loads: 1 }); });
console.log(`\n${pass} 통과`);
