// #6565 — 휴대폰 공유 창의 묶음(public/app/share). 공유 창은 열 때마다 빈 저장소라, 처음 받는 양이 곧 기다리는 시간이다.
//  빌드한 파일을 그대로 내는 작은 서버에 진짜 브라우저로 `/ui/?share=1` 을 열어, 뜨는지 · 무엇을 얼마나 받는지 · 실패를 말하는지 본다.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { entryPage, SHARE_PAGE } from "../dist/web-assets.js";
import { styleList } from "./build-share-sheet.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const pub = path.resolve(import.meta.dirname, "..", "public");
const has = (rel) => existsSync(path.join(pub, rel));

// ── 어느 문서를 주나 ──
const all = () => true, none = () => false;
assert.equal(entryPage("1", all), SHARE_PAGE, "B1 공유 창");
assert.equal(entryPage("1", none), "index.html", "B2 묶음이 없는 판 — 전체 화면이 같은 공유 창을 그린다");
for (const v of [undefined, "", "0", "true", ["1"], ["1", "1"], { a: "1" }]) assert.equal(entryPage(v, all), "index.html", "B3 " + JSON.stringify(v));

// ── 묶음의 모양 ──
assert.ok(has(SHARE_PAGE), "묶음이 없다 — npm run build:web 을 먼저");
const html = readFileSync(path.join(pub, SHARE_PAGE), "utf8");
assert.ok(!html.includes("<!--PRELOAD-->"), "B4 채울 자리가 남아 있다");
const refs = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]);
assert.ok(refs.length >= 3, "B5 배선 — 문서가 싣는 것: " + refs);
for (const f of refs) assert.ok(has(f), "B5 없는 파일을 싣는다: " + f);
const styles = styleList(readFileSync(path.join(pub, "index.html"), "utf8"));
assert.ok(styles.length > 50, "B6 전체 화면의 스타일 목록을 못 읽었다: " + styles.length);
const sheet = refs.find((f) => /^app\/share\/share-[0-9a-f]{8}\.css$/.test(f));
assert.ok(sheet, "B6 스타일 이름에 지문이 없다: " + refs);
const css = readFileSync(path.join(pub, sheet), "utf8");
for (const m of css.matchAll(/url\(["']?((?!data:|#|https?:)[^"')]+)/g)) assert.ok(existsSync(path.join(pub, "app/share", m[1])), "B7 스타일이 없는 파일을 가리킨다: " + m[1]);

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 공유 창 묶음의 화면 검증을 건너뜁니다"); process.exit(0); }

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".woff2": "font/woff2" };
//  앱 다리를 흉내 낸다 — 문서보다 먼저 선다(앱도 문서 시작 때 넣는다).
const BRIDGE = `<script>window.__ops = []; window.webkit = { messageHandlers: { livelyShare: { postMessage: (m) => window.__ops.push(m.op) } } };
window.__livelyShare = { text: "https://example.com/x", files: [] };</script>`;
//  «그렸다» 를 받으면 화면에 실제로 보이는 것을 적는다. 기다리는 동안 진짜 요청을 끼워 가상 시계를 붙든다(headless-chrome.mjs 의 숨 고르기와 같은 까닭).
const PROBE = `<pre id="out">PENDING</pre><script>(async () => {
  for (let i = 0; i < 200 && !window.__ops.includes("ready"); i++) { await fetch("/tick"); await new Promise((r) => setTimeout(r, 20)); }
  const see = (q) => { const e = document.querySelector(q); if (!e) return null; const b = e.getBoundingClientRect(); return { text: e.value || e.textContent, seen: b.width > 0 && b.height > 0 }; };
  document.getElementById("out").textContent = JSON.stringify({ ops: window.__ops, head: see(".v2-share-t"), text: see(".v2-launch-in"), send: see(".v2-launch-send"),
    notice: see(".v2-relay-title"), wait: see("#share-wait-t"), waitClose: see("#share-wait-x"), closed: (document.getElementById("share-wait-x")?.click(), window.__ops.includes("close")), stray: document.body.firstChild && document.body.firstChild.nodeType === 3 ? document.body.firstChild.data.trim() : "" }) + "ENDRESULT";
})();</script>`;

/** 한 번 연다 — me 는 /api/ui/me 의 답(상태 · 몸). lost(파일, 몇 번째 여는 것) 가 참인 파일은 404 로 답한다. 받은 파일과 화면에 보인 것을 돌려준다. */
async function open(me, lost = () => false, first = "") {
  const got = []; let opens = 0;
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url, "http://x");
    if (u.pathname === "/tick") { setTimeout(() => s.end("ok"), 5); return; }
    if (u.pathname.startsWith("/api/")) {
      const hit = u.pathname === "/api/ui/me" ? me : { status: 200, body: {} };
      s.writeHead(hit.status, { "content-type": "application/json" }); s.end(JSON.stringify(hit.body)); return;
    }
    const rel = decodeURIComponent(u.pathname).replace(/^\/ui\//, "") || entryPage(u.searchParams.get("share"), has);
    const f = path.join(pub, rel);
    if (!f.startsWith(pub + path.sep) || !existsSync(f)) { s.writeHead(404); s.end(); return; }
    if (rel.endsWith(".html")) opens++;
    if (lost(rel, opens)) { s.writeHead(404); s.end(); return; }
    let body = readFileSync(f);
    got.push({ rel, gz: gzipSync(body).length });
    if (rel.endsWith(".html")) body = body.toString("utf8").replace(/<link[^>]+https:\/\/[^>]+>/g, "").replace("<head>", "<head>" + BRIDGE + first).replace("</body>", PROBE + "</body>");
    s.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); s.end(body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const dom = await dumpDom(chrome, { html: `<script>location.replace("http://127.0.0.1:${srv.address().port}/ui/?share=1")</script>`, serve: true, prefix: "share-bundle-" });
    const out = readOut(dom);
    assert.ok(out.text, "결과가 없다: " + out.out + " · 받은 것 " + got.map((g) => g.rel));
    return { got, opens, ...JSON.parse(out.text) };
  } finally { srv.closeAllConnections(); srv.close(); }
}

const isCode = (rel) => rel === "app/share/share-entry.js";
//  신원의 답이 매달린다 — 서버에서 늦추면 가상 시계가 그 요청을 기다리며 멈추므로 문서 안에서 매단다. 20초 한도는 0.3초로 당긴다.
const HANG = `<script>{ const st = window.setTimeout, ft = window.fetch; window.setTimeout = (f, ms, ...a) => st(f, ms === 20000 ? 300 : ms, ...a);
window.fetch = (u, o) => new URL(u, location.href).pathname === "/api/ui/me" ? new Promise(() => {}) : ft(u, o); }</script>`;
const [ok, out, down, flick, gone, bare, slow] = await Promise.all([
  open({ status: 200, body: { userId: "m-1", scopes: [] } }),
  open({ status: 401, body: { error: "unauthorized" } }),
  open({ status: 503, body: { error: "down" } }),
  open({ status: 200, body: { userId: "m-1", scopes: [] } }, (rel, n) => isCode(rel) && n === 1),
  open({ status: 200, body: { userId: "m-1", scopes: [] } }, isCode),
  open({ status: 200, body: { userId: "m-1", scopes: [] } }, (rel) => rel.endsWith(".css")),
  open({ status: 200, body: { userId: "m-1", scopes: [] } }, () => false, HANG),
]);

// R1 — 작은 홈이 서고, 앱에 «그렸다» 고 말하고, 받은 글이 실려 있다
assert.equal(ok.head?.seen, true, "R1 제목: " + JSON.stringify(ok));
assert.equal(ok.text?.text, "https://example.com/x");
assert.equal(ok.send?.seen, true);
assert.deepEqual(ok.ops, ["ready"]);
assert.equal(ok.stray, "", "R1 화면 맨 위에 문서의 메모가 글자로 샌다");
// R2 — 처음 받는 양. 2026-12-23 전체 화면은 660개 · 7.2MB 였고 이 묶음은 8개 · 0.43MB 다.
const names = ok.got.map((g) => g.rel), kb = Math.round(ok.got.reduce((n, g) => n + g.gz, 0) / 1024);
assert.ok(!names.includes("app/main.js"), "R2 전체 화면을 싣고 있다");
assert.ok(ok.got.length <= 14, `R2 파일 ${ok.got.length}개: ${names}`);
assert.ok(kb <= 600, `R2 압축 ${kb}KB — 공유 창이 무거워졌다. share-entry.ts 에서 닿는 import 를 본다`);
// R3 · R4 — 못 여는 까닭을 말한다
assert.equal(out.notice?.seen, true, "R3 " + JSON.stringify(out));
assert.match(out.notice.text, /로그인이 필요합니다/);
assert.ok(out.ops.includes("ready"));
assert.equal(down.notice?.seen, true, "R4 " + JSON.stringify(down));
assert.match(down.notice.text, /연결하지 못했습니다/);
assert.ok(down.ops.includes("ready"));
// R8 — 답이 매달리면 «여는 중» 에 머물지 않고 까닭을 말한다
assert.match(slow.notice?.text || "", /연결하지 못했습니다/, "R8 " + JSON.stringify(slow));
// R5 — 코드를 한 번 못 받으면 스스로 다시 열어 선다. R6 — 계속 못 받으면 되풀이하지 않고 까닭과 [닫기] 를 보인다. R7 — 스타일만 못 받으면 칸은 선다
assert.equal(ok.wait, null, "R1 «여는 중» 이 걷히지 않았다");
assert.deepEqual([ok.opens, flick.opens, gone.opens, bare.opens], [1, 2, 2, 2], "R5 여는 횟수");
assert.equal(flick.head?.seen, true, "R5 " + JSON.stringify(flick));
assert.equal(gone.wait?.seen, true, "R6 " + JSON.stringify(gone));
assert.match(gone.wait.text, /열지 못했습니다/);
assert.equal(gone.waitClose?.seen, true);
assert.equal(gone.closed, true, "R6 [닫기] 가 앱에 닿지 않는다");
assert.equal(bare.head?.text, "라이블리에 보내기", "R7 " + JSON.stringify(bare));
console.log(`ok  공유 창 묶음 — 파일 ${ok.got.length}개 · 압축 ${kb}KB · 로그인 풀림 · 서버 무응답 · 파일을 못 받음`);
