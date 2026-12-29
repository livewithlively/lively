// 화면 파일을 받다 끊겼을 때 스스로 다시 받는가 — public/index.html 의 두 인라인 스크립트를 진짜 크롬에서 돈다(#6783).
//  QA 실측 2026-12-25: 파일 600여 개 중 9~13개가 504 로 끊겼다. 스크립트가 하나라도 끊기면 «불러오는 중» 에서 넘어가지 않고, 스타일이 끊기면 모양이 깨진 채 뜬다.
//   R1 다 받으면 다시 열지 않는다 · R2 ★ 스크립트가 세 번까지 끊겨도 열린다 · R3 ★ 계속 끊기면 세 번에서 멈춘다(무한 새로고침 금지)
//   R4 ★ 스타일이 끊기면 그 장만 같은 자리에 다시 받는다(순서가 곧 계약이다 · 페이지는 다시 열지 않는다) · R5 스타일도 세 번에서 멈춘다 · R6 스타일 지킴이는 <link> 보다 먼저 선다
//   R7 ★ 데스크톱 앱에서는 첫 화면이 다 실린 뒤에 다시 연다 — 먼저 열면 앱이 «화면을 열지 못했습니다» 창을 띄운다(원준 QA 2026-12-28)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const inline = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => ({ at: m.index, js: m[1] }));
const css = inline.find((s) => s.js.includes("'stylesheet'")), mod = inline.find((s) => s.js.includes("lv:asset-reload"));
assert.ok(mod, "스크립트 자가복구를 찾지 못했다");
assert.ok(css && css.at < HTML.indexOf('<link rel="stylesheet"'), "R6 ★ 스타일 지킴이가 <link> 보다 뒤에 있다 — 끊긴 소식을 못 듣는다");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
//  장면마다 몇 번 끊을지 — 끊는 횟수를 다 쓰면 준다.
const CASES = { ok: { js: 0, css: 0 }, js3: { js: 3, css: 0 }, jsAlways: { js: 99, css: 0 }, css2: { js: 0, css: 2 }, cssAlways: { js: 0, css: 99 }, desk: { js: 1, css: 0 } };
const seen = Object.fromEntries(Object.keys(CASES).map((k) => [k, { page: 0, js: 0, css: 0 }]));
const answer = (q, r) => {
  const [, k, f] = new URL(q.url, "http://x").pathname.split("/"), c = CASES[k], n = seen[k];
  const send = (code, type, body) => { r.writeHead(code, { "content-type": type, "cache-control": "no-store" }); r.end(body); };
  if (k === "hold") { setTimeout(() => { r.writeHead(200, { "access-control-allow-origin": "*", "cache-control": "no-store" }); r.end("ok"); }, 100); return; }
  if (!c) return send(404, "text/plain", "");
  if (f === "slow.png") { setTimeout(() => { n.slow ??= Date.now(); send(404, "text/plain", ""); }, 1200); return; }
  if (f === "") { n.page++; if (n.page === 2) n.again = Date.now(); return send(200, "text/html", `<!doctype html>${k === "desk" ? '<script>window.livelyDesktop={}</script><img src="slow.png">' : ""}<script>${css.js}</script><link rel="stylesheet" href="a.css"><link rel="stylesheet" href="b.css"><p id="p">x</p><div id="app" hidden></div><script>${mod.js}</script><script type="module" src="m.js"></script>`); }
  if (f === "a.css") { n.css++; return n.css <= c.css ? send(504, "text/plain", "Gateway Timeout") : send(200, "text/css", "p{color:rgb(1,1,1);width:77px}"); }
  if (f === "b.css") return send(200, "text/css", "p{color:rgb(2,2,2)}");
  if (f === "m.js") return send(200, "text/javascript", "import './n.js';");
  if (f === "n.js") { n.js++; return n.js <= c.js ? send(504, "text/plain", "Gateway Timeout") : send(200, "text/javascript", `document.getElementById('app').hidden=false;const say=()=>{const s=getComputedStyle(document.getElementById('p'));parent.postMessage({k:${JSON.stringify(k)},color:s.color,width:s.width},'*')};say();setInterval(say,200);`); }
  return send(404, "text/plain", "");
};
//  장면마다 서버를 따로 둔다 — 횟수를 적는 sessionStorage 는 출처마다 하나라, 한 주소를 나눠 쓰면 장면끼리 횟수가 섞인다.
const servers = await Promise.all(Object.keys(CASES).map(async (k) => { const s = createServer(answer); await new Promise((ok) => s.listen(0, "127.0.0.1", ok)); return [k, s, `http://127.0.0.1:${s.address().port}`]; }));
const base = servers[0][2];
const page = `<!doctype html><pre id="out">PENDING</pre>${servers.map(([k, , at]) => `<iframe src="${at}/${k}/"></iframe>`).join("")}<script>
const R={};addEventListener('message',(e)=>{R[e.data.k]=e.data});
//  액자는 진짜 시계로 돈다 — 요청 하나가 0.1초씩 붙드는 자리를 거듭 불러 실시간으로 기다린다(가상 시계는 순식간에 앞서간다). 다시 여는 틈(0 · 1 · 3초)을 다 지난 뒤에 적는다.
(async()=>{for(let i=0;i<75;i++){await fetch("${base}/hold").catch(()=>0);await new Promise((r)=>setTimeout(r,1))}document.getElementById('out').textContent=JSON.stringify(R)+'ENDRESULT'})();</script>`;
const got = readOut(await dumpDom(chrome, { html: page, prefix: "asset-retry-", virtualTimeBudget: 60000, timeoutMs: 30000 }));
for (const [, s] of servers) { s.closeAllConnections(); s.close(); }
assert.ok(got.text, `화면이 답을 남기지 않았다: ${got.out}`); const R = JSON.parse(got.text);
const fine = (k) => ({ k, color: "rgb(2, 2, 2)", width: "77px" });
assert.deepEqual([R.ok, seen.ok.page], [fine("ok"), 1], "R1 끊기지 않았는데 다시 열었다");
assert.deepEqual([R.js3, seen.js3.page], [fine("js3"), 4], "R2 ★ 스크립트가 끊기자 열리지 않는다");
assert.deepEqual([R.jsAlways, seen.jsAlways.page], [undefined, 4], "R3 ★ 계속 끊기는데 멈추지 않는다");
assert.deepEqual([R.css2, seen.css2.page, seen.css2.css], [fine("css2"), 1, 3], "R4 ★ 끊긴 스타일을 다시 받지 않거나 순서가 바뀌었다");
assert.deepEqual([R.cssAlways?.width === "77px", seen.cssAlways.page, seen.cssAlways.css], [false, 1, 4], "R5 스타일을 끝없이 다시 받는다");
assert.deepEqual([R.desk, seen.desk.page], [fine("desk"), 2], "R7 앱에서 다시 열리지 않는다");
assert.ok(seen.desk.again >= seen.desk.slow, "R7 ★ 앱에서 첫 화면이 다 실리기 전에 새로고침했다");
console.log("asset-retry-runtime: R1~R7 통과");
