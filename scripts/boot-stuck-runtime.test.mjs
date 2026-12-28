// 첫 화면의 파일을 끝내 받지 못할 때 사람이 까닭 모를 기다리는 화면 앞에 남지 않는가(#6926) — 진짜 index.html 과 스타일을 크롬에서 돈다. 스크립트만 대역이다.
//  2026-12-25 GitHub 의 윈도우에서 «워크스페이스를 불러오는 중입니다» 가 7분 넘게 서 있었다. 움직임을 줄인 컴퓨터라 [다시 불러오기] 도 나오지 않았다.
//  장면 하나가 아래 표의 한 줄이다. 연 횟수와 누른 횟수는 서버와 바깥 창이 센다. 앞의 ★ 은 고치기 전 화면에서 빨간 줄이다(BOOT_ROOT 로 옛 나무를 주면 어느 줄이 빨간지 모두 찍는다).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from "./headless-chrome.mjs";
const OLD = process.env.BOOT_ROOT, ROOT = OLD || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const bad = [], row = (name, got, want) => { try { assert.deepEqual(got, want); } catch { bad.push(`${name}\n     지금 ${JSON.stringify(got)}\n     기대 ${JSON.stringify(want)}`); } };

// ── 시간의 경계 — 진짜 숫자(30초)로 본다. 시계를 대신 돌리므로 기다리지 않는다.
const js = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("lv:asset-reload"));
assert.ok(js, "자가복구 스크립트를 찾지 못했다");
/** receivedAt 초에 파일을 하나씩 받은 화면이 60초 안에 스스로 다시 여는 첫 시각(초). 열지 않으면 null. upAt 초에 화면이 선다 · desk 데스크톱 앱(load 는 오지 않는다) · tries 이미 다시 연 횟수. */
function firstReload(receivedAt = [], { upAt = Infinity, desk = false, tries = 0 } = {}) {
  let now = 0, first = null, received = () => {}; const jobs = new Map(), store = new Map([["lv:asset-reload", String(tries)]]), id = (() => { let n = 0; return () => ++n; })();
  const later = (every) => (f, ms = 0) => { const k = id(); jobs.set(k, { f, at: now + ms, every: every ? ms : 0 }); return k; }, drop = (k) => void jobs.delete(k);
  vm.runInNewContext(js, {
    window: { addEventListener() {}, ...(desk ? { livelyDesktop: {} } : {}) }, document: { hidden: false, readyState: desk ? "interactive" : "complete", getElementById: (x) => (x === "boot-splash" ? null : { hidden: x !== "app" || now < upAt * 1000 }), querySelectorAll: () => [] },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    PerformanceObserver: class { constructor(f) { received = f; } observe() {} }, location: { reload() { first ??= now / 1000; } }, console: { warn() {}, error() {} },
    setTimeout: later(false), setInterval: later(true), clearTimeout: drop, clearInterval: drop,
  });
  for (; now <= 60_000 && first === null; now += 500) {
    if (receivedAt.includes(now / 1000)) received();
    for (let d; (d = [...jobs].find(([, j]) => j.at <= now)); d[1].f()) if (d[1].every) d[1].at += d[1].every; else jobs.delete(d[0]);
  }
  return first;
}
const from = (at, s) => (s === null ? "열지 않음" : s > at + 28 && s <= at + 30 ? "30초" : `${s - at}초`);   // 2초마다 보므로 28초를 넘고 30초를 넘기지 않는다
row("★ E17 답이 없는 지 30초가 되면 연다", from(0, firstReload()), "30초");
row("★ E17 29초에 하나 받았으면 거기서부터 다시 센다", from(29, firstReload([29])), "30초");
row("E17 25초마다 하나씩이라도 받으면 열지 않는다", from(50, firstReload([25, 50])), "열지 않음");
//  판정한 뒤 다시 열기까지의 틈(세 번째는 3초 · 데스크톱 앱은 8초)에 늦은 답이 와서 화면이 섰으면 그대로 둔다.
row("★ E20 틈에 화면이 서지 않으면 연다", [firstReload([], { tries: 2 }), firstReload([], { desk: true })], [33, 38]);
row("E20 틈에 화면이 섰는데 다시 열었다", [firstReload([], { tries: 2, upAt: 32 }), firstReload([], { desk: true, upAt: 35 })], [null, null]);

// ── 나머지 줄 — 진짜 크롬
const UP = { up: true, hint: false, n: null }, GAVE = { up: false, hint: true, said: true, spin: false }, WAITS = { up: false, hint: true, said: false, spin: true };
const QUICK = [["[0, 1000, 3000]", "[0, 100, 200]"], ["STALL = 30000, TICK = 2000", "STALL = 1500, TICK = 150"], ["}, 3000);", "}, 300);"]];
const SOON = [["10s forwards", "1s forwards"]], LATE = [["10s forwards", "90s forwards"]];   // LATE 에서 보이는 단추는 기다려서 나온 것이 아니다
//  fail 그 번째까지의 화면에 파일 하나를 504 로 준다 · hang 그 번째까지는 답하지 않는다 · drip 260개를 준 뒤 0.3초에 하나씩 이만큼 이어서 준다 · none 다 주는데 화면을 세우지 않는다
//  held 그 번째까지는 스타일 한 장에 답하지 않는다 · still 움직임을 줄인 컴퓨터 · away 보고 있지 않은 탭 · block 횟수를 적을 수 없다 · blind 받은 것을 셀 수 없다 · press 그 번째 화면에서 단추가 보이면 누른다
const CASES = {
  E1: ["다 받았는데 다시 열었거나, 선 화면에 단추가 남았다", { edit: SOON }, UP, 1],
  E2: ["움직임을 줄인 컴퓨터의 선 화면에 단추가 남았다", { edit: SOON, still: true }, UP, 1],
  E3: ["로그인 화면이 섰는데 다시 열었거나 단추가 남았다", { edit: SOON, gate: true }, UP, 1],
  E4: ["세 번 끊기고 온 파일을 받지 못했거나 횟수를 지우지 않았다", { edit: LATE, fail: 3 }, UP, 4],
  E5: ["★ 계속 끊기는데 그만뒀다고 말하지 않거나 단추가 바로 보이지 않는다", { edit: LATE, fail: 99 }, GAVE, 4],
  E6: ["★ 움직임을 줄인 컴퓨터에서 E5", { edit: LATE, fail: 99, still: true }, GAVE, 4],
  E7: ["★ 답이 오지 않는데 스스로 다시 열지 않거나 그만뒀다고 말하지 않는다", { edit: LATE, hang: 99 }, GAVE, 4],
  E8: ["★ 한 번 답이 없었을 때 스스로 돌아오지 않는다", { edit: LATE, hang: 1 }, UP, 2],
  E9: ["★ 파일은 다 왔는데 서지 않는 화면을 두거나 끝없이 다시 연다", { edit: LATE, none: true }, GAVE, 4],
  E10: ["조금씩 받고 있는데 다시 열었다", { edit: LATE, drip: 12 }, UP, 1],
  E11: ["기다리는 동안 단추가 나오지 않거나 벌써 그만뒀다고 말한다", { edit: SOON, hang: 99, real: true }, WAITS, 1],
  E12: ["★ 움직임을 줄인 컴퓨터에서 E11", { edit: SOON, hang: 99, real: true, still: true }, WAITS, 1],
  E13: ["★ 단추를 눌러도 횟수를 처음부터 세지 않는다", { edit: LATE, fail: 6, press: 4 }, UP, 7, 1],
  E14: ["보고 있지 않은 탭을 다시 열었거나 단추가 없다", { edit: SOON, hang: 99, away: true }, WAITS, 1],
  E15: ["★ 횟수를 적을 수 없을 때 스스로 다시 열었거나, 단추를 바로 보이지 않거나, 눌러도 열리지 않는다", { edit: LATE, fail: 1, press: 1, block: true }, { ...UP, n: "막힘" }, 2, 1],
  E16: ["받은 것을 셀 수 없을 때 다시 열었거나 단추가 없다", { edit: SOON, hang: 99, blind: true }, WAITS, 1],
  E18: ["★ 스타일 한 장이 답이 없자 하얗게 서 있거나, 화면을 통째로 다시 열었거나, 그 장을 끝내 받지 못했다", { edit: LATE, held: 1 }, { ...UP, sheet: true }, 1],
  E19: ["★ 스타일 한 장이 끝내 답이 없자 화면이 서지 않는다", { edit: LATE, held: 99 }, { ...UP, sheet: false }, 1],
};
const chrome = findChrome();
if (!chrome) { assert.deepEqual(bad, []); console.log("boot-stuck-runtime: E17 · E20 통과 · skip  나머지는 크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const change = (text, pairs) => pairs.reduce((t, [from, to]) => { if (!OLD) assert.ok(t.includes(from), `바꿀 곳을 찾지 못했다: ${from}`); return t.split(from).join(to); }, text);
const STILL = [["(prefers-reduced-motion: reduce)", "all"]], CAP = /class="boot-cap">([^<]+)</.exec(HTML)[1].trim(), SHEET = "styles/59-setup-film.css";
//  moves 는 관측 장치가 살아 있는지 보는 것이다 — 움직임을 끄는 전역 규칙이 이 장면에 정말 걸렸는가.
const probe = (k, c, page) => `<script>${c.away ? "Object.defineProperty(document,'hidden',{get:()=>true});" : ""}${c.blind ? "window.PerformanceObserver=undefined;" : ""}${c.block ? "Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('막힘','SecurityError')}});" : ""}
{let pressed=false;const $=(q)=>document.querySelector(q);setInterval(()=>{const h=$('.boot-hint'),s=$('.spin12'),i=$('.spin12 > i');if(!h||!s||!i||document.readyState==='loading')return;const c=getComputedStyle(h),hint=c.visibility==='visible'&&+c.opacity>.9,cap=$('.boot-cap').textContent.trim();
let n;try{n=sessionStorage.getItem('lv:asset-reload')}catch{n='막힘'}
parent.postMessage({k:'${k}',up:!$('#app').hidden||!$('#gate').hidden,hint,said:!!cap&&cap!==${JSON.stringify(CAP)},spin:getComputedStyle(s).display!=='none',n,sheet:[...document.querySelectorAll('link[href*="${SHEET}"]')].some((l)=>l.sheet),moves:getComputedStyle(i).animationName!=='none'},'*');
if(hint&&!pressed&&${page === c.press}){pressed=true;parent.postMessage({k:'${k}',press:true},'*');h.click()}},50)}</script>`;
const TYPE = { ".css": "text/css", ".js": "text/javascript" }, pages = {}, asks = {}, servers = [], many = Array.from({ length: 260 }, (_, i) => `import './m${i}.js';`).join("");   // 브라우저가 받은 것을 적어 두는 칸(250개)보다 많다
for (const [k, [, c]] of Object.entries(CASES)) {
  pages[k] = asks[k] = 0; const html = change(HTML.replace(/<link[^>]*href="https:[^>]*>/g, ""), [...(c.real ? [] : QUICK), ...c.edit, ...(c.still ? STILL : [])]);
  const s = createServer((q, r) => {
    const p = new URL(q.url, "http://x").pathname.slice(1), send = (code, type, body, cache = "no-store") => { r.writeHead(code, { "content-type": type, "cache-control": cache }); r.end(body); };
    if (p === "") { pages[k]++; return send(200, "text/html; charset=utf-8", html.replace("<head>", `<head>${probe(k, c, pages[k])}`)); }
    if (p === "app/main.js") return send(200, TYPE[".js"], `${c.drip ? `${many}import './d1.js';` : "import './a.js';"}${c.none ? "" : `document.querySelector('${c.gate ? "#gate" : "#app"}').hidden=false;`}`);
    if (p === "app/a.js") return pages[k] <= (c.hang ?? 0) ? undefined : pages[k] <= (c.fail ?? 0) ? send(504, "text/plain", "Gateway Timeout") : send(200, TYPE[".js"], "export {};");
    const d = /^app\/d(\d+)\.js$/.exec(p); if (d) return void setTimeout(() => send(200, TYPE[".js"], +d[1] < c.drip ? `import './d${+d[1] + 1}.js';` : "export {};"), 300);
    const f = path.join(ROOT, "public", p); if (!p.startsWith("styles/") || !existsSync(f)) return send(p.endsWith(".js") ? 200 : 404, TYPE[".js"], "");
    if (c.held && p === SHEET && ++asks[k] <= c.held) return;
    const css = readFileSync(f, "utf8"); send(200, TYPE[".css"], c.still ? css.split(STILL[0][0]).join(STILL[0][1]) : css, "max-age=600");
  });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok)); servers.push([k, s]);
}
//  다 기대대로 될 때까지(늦어도 16초) 기다린 다음 2초를 더 본다 — 그만둔 뒤에 또 여는지 보려는 것이다. 액자는 모두 화면 안에 둔다(밖에 있으면 크롬이 움직임을 멈춘다).
//   결과를 적을 때 액자를 걷는다 — 답이 없는 액자가 남아 있으면 바깥 창의 load 가 오지 않아 크롬이 상한(30초)까지 기다린다.
const page = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><pre id="out" style="position:absolute;left:-9999px">PENDING</pre>${servers.map(([, s]) => `<iframe style="width:220px;height:170px;border:0" src="http://127.0.0.1:${s.address().port}/"></iframe>`).join("")}<script>
const W=${JSON.stringify(Object.fromEntries(Object.entries(CASES).map(([k, [, , want]]) => [k, want])))},R={},P={},sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
addEventListener('message',({data:d})=>{if(d.press)P[d.k]=(P[d.k]||0)+1;else R[d.k]=d});
const done=()=>Object.entries(W).every(([k,w])=>R[k]&&Object.keys(w).every((x)=>R[k][x]===w[x]));
(async()=>{for(let i=0;i<160&&!done();i++)await sleep(100);await sleep(2000);document.getElementById('out').textContent=JSON.stringify({R,P})+'END'+'RESULT';for(const f of [...document.querySelectorAll('iframe')])f.remove();document.getElementById('pending').removeAttribute('src')})();</script>`;
const got = readOut(await dumpDom(chrome, { html: page, prefix: "boot-stuck-", serve: true, realTime: true, timeoutMs: 30000, args: ["--window-size=1400,900"] }));
for (const [, s] of servers) { s.closeAllConnections(); s.close(); }
assert.ok(got.text, `화면이 답을 남기지 않았다: ${got.out}`); const { R, P } = JSON.parse(got.text);
for (const [k, [why, c, want, opens, presses = 0]] of Object.entries(CASES)) {
  if (!R[k]) { bad.push(`${k} ${why}\n     하얗게 서서 답하지 않았다 · 연 횟수 ${pages[k]}`); continue; }   // 스타일이 붙들리면 문서를 다 읽지 못해 아무것도 알리지 못한다
  assert.equal(R[k].moves, !c.still, `${k} 움직임을 끄는 전역 규칙이 장면과 다르다 — 이 장면은 아무것도 보지 못했다`);
  row(`${k} ${why}`, { ...Object.fromEntries(Object.keys(want).map((x) => [x, R[k][x]])), opens: pages[k], presses: P[k] ?? 0 }, { ...want, opens, presses });
}
assert.equal(bad.length, 0, `${bad.length}줄이 기대와 다르다\n  ${bad.join("\n  ")}`);
console.log("boot-stuck-runtime: E1~E20 통과");
