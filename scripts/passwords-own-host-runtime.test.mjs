#!/usr/bin/env node
// 암호 관리 화면은 **자기 자리에만** 다시 그린다 — 실제 앱 화면(apps/builtin/passwords/ui/)을 묶어 진짜 DOM 에서 돌린다(#5999).
//  실행: node scripts/passwords-own-host-runtime.test.mjs
//
// 왜(운영 실측 · 윤상민 2026-12-15 «전체 화면이 암호 관리로 바뀌었고 … 연결 화면 + 브라우저는 사라져 있음 · 버그 너무 심각»):
//  셸은 탭마다 가운데 자리 하나에 화면을 갈아 그린다. 암호 관리 모듈은 마지막으로 그린 자리를 쥐고 있었고, «목록이 바뀌었다»
//  (lively:vault-changed — 웹 칸에서 로그인하고 [저장]을 누르면 온다)가 오면 그 자리가 문서에 있는지만 보고 다시 그렸다. 사람이 같은 탭에서
//  가져오기로 간 뒤였으면 가져오기(연결 창 · AI 브라우저)를 통째로 덮었다.
//
// 사양 — 엣지 표(자리 = 탭의 가운데 칸 하나 · 입력 = 그 자리에 지금 선 것 × 무엇이 그리려 하나):
//  | 자리에 선 것                 | 그리려는 것                       | 기대                                             | 행 |
//  | 암호 관리                    | 신호(lively:vault-changed)        | 다시 읽고 다시 그린다(종전 그대로)                | P1 |
//  | 다른 화면                    | 신호                              | 덮지 않는다 · 서버에 묻지 않는다                  | P2 |
//  | 다른 화면(읽는 사이에 섰다)  | 셸이 부른 그리기의 늦은 답        | 덮지 않는다                                      | P3 |
//  | 다른 화면(읽는 사이에 섰다)  | 셸이 부른 그리기의 늦은 오류      | 오류 화면으로 덮지 않는다                         | P4 |
//  | 다른 화면                    | 셸이 주소로 부른 그리기(돌아옴)   | 암호 관리가 선다 — 먼저 «불러오는 중» 으로 자리  | P5 |
//  | 암호 관리(돌아온 뒤)         | 신호                              | 다시 반응한다(가드가 화면을 영영 죽이지 않는다)   | P6 |
//  | (자리가 문서에서 떨어짐)     | 신호                              | 아무것도 하지 않는다(종전 그대로)                 | P7 |
//  | 빈 자리(셸이 막 비웠다)      | 신호                              | 그리지 않는다 — 새 판정이 «빈 자리» 를 만나는 행  | P8 |
//  | 암호 관리(입구 mount 로 섰다) | 같은 창의 주소가 ?item=<id> 로    | 다시 읽고 그 로그인을 연다                        | P9 |
//  | 암호 관리(입구 mount 로 섰다) | 다른 창의 주소가 바뀜             | 아무것도 하지 않는다                              | P9 |
//  | 읽는 사이 셸이 치웠다         | 늦은 답                           | 그리지 않는다                                     | P10 |
//
// 단언은 부작용으로 한다 — 그 자리의 맨 위 요소가 무엇인가 · 서버(/api/ui/vault/state)를 몇 번 불렀나. 배선: P1 이 «암호 관리가 실제로 섰고
//  서버를 불렀다» 를 먼저 본다(관측 장치가 죽어 있으면 나머지 행이 빈 채로 통과한다).
// 크롬이 없는 면에서는 건너뛴다(종료코드 0).
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { LIVELY_NAMES } from "./app-ui-load.mjs";
import { BREATHE_URL, dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { mount } from './apps/builtin/passwords/ui/main.ts'; export { renderPasswords } from './apps/builtin/passwords/ui/app.ts'; export { state } from './web/lib/state.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PW", write: false, platform: "browser", target: "es2020", logLevel: "silent", alias: LIVELY_NAMES, outdir: "out",
}).outputFiles.find((f) => f.path.endsWith(".js")).text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)).then(() => window.__breathe());
  const srv = { stateCalls: 0, hang: null, fail: false };
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const VSTATE = { me: "u1", via: "web", this_device: null, groups: [], legacy_teams: [], items: [{ id: "vi_a", owner: "group:g1", title: "깃허브", hosts: ["github.com"], ai_policy: "ask", note: null, fields: ["password"], username: null, updated_at: null, last_used_at: null, updated_by: null, store: "server" }], devices: [], tombstones: [], waiting_pairs: [] };
  window.fetch = async (url) => {
    const p = new URL(String(url), location.href).pathname.replace(/^\/[A-Z]:/, "");   // 윈도우의 file 주소는 드라이브가 앞에 붙는다
    if (p === "/api/ui/vault/state") {
      srv.stateCalls++;
      if (srv.hang) await srv.hang;
      return srv.fail ? J({ error: "서버가 거절했다" }, 500) : J(VSTATE);
    }
    return J({});
  };
  localStorage.setItem("lively_ui_token", "t");
  const PW = (new Function(document.getElementById("src").textContent + "\n;return PW;"))();
  PW.state.me = { email: "me@example.test", display_name: "김하나", userId: "u1", scopes: ["read", "write"], vault: true };
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 500) }; } };
  //  자리 = 탭의 가운데 칸. 다른 화면이 서는 것은 셸이 하는 일(replaceChildren)을 그대로 흉내 낸다.
  const mkHost = () => { const h = document.createElement("div"); h.className = "center"; document.getElementById("root").append(h); return h; };
  const other = (h) => { const o = document.createElement("div"); o.className = "cnh"; o.textContent = "가져오기 — 연결 창"; h.replaceChildren(o); return o; };
  const top = (h) => (h.firstElementChild ? h.firstElementChild.className : "");
  const isPw = (h) => /(^| )pw-app( |$)/.test(top(h));
  const changed = async () => { window.dispatchEvent(new CustomEvent("lively:vault-changed")); await sleep(120); };
  const settle = async (h) => { for (let i = 0; i < 60; i++) { if (isPw(h) && !/pw-app-msg/.test(top(h))) return; await sleep(20); } };

  const host = mkHost();
  await step("p1", async () => {
    await PW.renderPasswords(host); await settle(host);
    const first = { pw: isPw(host), msg: /pw-app-msg/.test(top(host)), calls: srv.stateCalls };
    await changed(); await settle(host);
    return { first, pw: isPw(host), calls: srv.stateCalls };
  });
  await step("p2", async () => {
    const o = other(host); const before = srv.stateCalls;
    await changed();
    return { top: top(host), same: host.firstElementChild === o, text: host.textContent, calls: srv.stateCalls - before };
  });
  await step("p5", async () => {
    //  셸이 주소로 다시 부른다(돌아옴) — 가져오기가 서 있던 자리다.
    let release; srv.hang = new Promise((r) => { release = r; });
    const p = PW.renderPasswords(host);
    await sleep(40);
    const during = { pw: isPw(host), msg: /pw-app-msg/.test(top(host)), text: host.textContent };
    release(); srv.hang = null; await p; await settle(host);
    return { during, pw: isPw(host), msg: /pw-app-msg/.test(top(host)) };
  });
  await step("p6", async () => {
    const before = srv.stateCalls;
    await changed(); await settle(host);
    return { pw: isPw(host), calls: srv.stateCalls - before };
  });
  await step("p8", async () => {
    //  셸이 다른 화면을 그리려고 자리를 막 비웠다(그 화면은 아직 서지 않았다).
    host.replaceChildren(); const before = srv.stateCalls;
    await changed();
    return { kids: host.childElementCount, calls: srv.stateCalls - before };
  });
  await step("p3", async () => {
    //  느린 서버 — 암호 관리를 읽는 사이 사람이 가져오기로 간다.
    const h = mkHost();
    let release; srv.hang = new Promise((r) => { release = r; });
    const p = PW.renderPasswords(h);
    await sleep(40);
    const o = other(h);
    release(); srv.hang = null; await p; await sleep(120);
    const r = { top: top(h), same: h.firstElementChild === o };
    h.remove();
    return r;
  });
  await step("p4", async () => {
    const h = mkHost();
    let release; srv.hang = new Promise((r) => { release = r; }); srv.fail = true;
    const p = PW.renderPasswords(h);
    await sleep(40);
    const o = other(h);
    release(); srv.hang = null; await p; await sleep(120); srv.fail = false;
    const r = { top: top(h), same: h.firstElementChild === o, text: h.textContent };
    h.remove();
    return r;
  });
  await step("p7", async () => {
    //  마지막으로 그린 자리가 문서에서 떨어졌다(탭을 닫았다) — 신호에 아무것도 하지 않는다.
    const h = mkHost();
    await PW.renderPasswords(h); await settle(h);
    const stood = isPw(h);
    h.remove();
    const before = srv.stateCalls;
    await changed();
    return { stood, calls: srv.stateCalls - before };
  });
  await step("p9", async () => {
    const h = mkHost(); let route = "#/passwords"; const hear = new Set();
    const off = PW.mount(h, { app: "passwords", shell: { route: () => route, classic: false, desk: { onData: (f) => { hear.add(f); return () => hear.delete(f); } } } });
    await settle(h);
    const stood = isPw(h); const before = srv.stateCalls;
    location.hash = "#/connect"; for (const f of hear) f(false); await sleep(80);
    const otherTab = srv.stateCalls - before;
    route = "#/passwords?item=vi_a"; location.hash = route; for (const f of hear) f(true); await sleep(80); await settle(h);
    const r = { stood, otherTab, calls: srv.stateCalls - before, open: h.firstElementChild.classList.contains("has-sel") };
    off(); route = "#/passwords"; location.hash = route; for (const f of hear) f(true); await sleep(80);
    r.kids = h.childElementCount; r.afterOff = srv.stateCalls - before - r.calls;
    h.remove();
    return r;
  });
  await step("p10", async () => {
    const h = mkHost();
    let release; srv.hang = new Promise((r) => { release = r; });
    const off = PW.mount(h, { app: "passwords", shell: { route: () => "#/passwords", classic: false } });
    const during = isPw(h);
    off();
    release(); srv.hang = null; await sleep(120);
    const r = { during, kids: h.childElementCount };
    h.remove();
    return r;
  });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<div id="toasts"></div><div id="root"></div>
<pre id="out">PENDING</pre>
<script id="src" type="text/plain">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
  const realFetch = window.fetch.bind(window);
  window.__breathe = () => realFetch("${BREATHE_URL}").then((r) => r.text()).catch(() => '');
  (${PAGE_MAIN.toString()})().catch((e) => { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; });
</script></body></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "passwords-own-host-", virtualTimeBudget: 20000, timeoutMs: 40000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) { console.error("페이지 예외:", R.error); process.exit(1); }

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e && e.message || e).split("\n").join("\n     ")}`); }
};
const got = (k) => { const r = R[k]; assert.ok(r, `${k} 결과가 없다`); assert.ok(!r.threw, `${k} 가 던졌다: ${r && r.threw}`); return r; };

t("P1 (대조 · 배선) 암호 관리가 서 있을 때 신호가 오면 다시 읽고 다시 그린다", () => {
  const r = got("p1");
  assert.deepEqual(r.first, { pw: true, msg: false, calls: 1 }, "시험 전제 — 암호 관리가 서지 않았거나 서버를 부르지 않았다");
  assert.deepEqual({ pw: r.pw, calls: r.calls }, { pw: true, calls: 2 }, "신호에 다시 읽지 않는다(목록이 낡는다)");
});
t("P2 ★ 그 자리에 다른 화면이 선 뒤 신호가 오면 그 화면을 덮지 않는다 · 서버에도 다시 묻지 않는다", () => {
  const r = got("p2");
  assert.equal(r.same, true, `★ 다른 화면(가져오기)이 사라졌다 — 지금 맨 위: «${r.top}» · 글: ${String(r.text).slice(0, 80)}`);
  assert.equal(r.top, "cnh");
  assert.equal(r.calls, 0, "보이지 않는 화면을 위해 서버에 묻는다");
});
t("P3 ★ 읽는 사이 다른 화면이 서면 답이 와도 그 화면을 덮지 않는다", () => {
  const r = got("p3");
  assert.deepEqual(r, { top: "cnh", same: true }, "★ 늦게 온 답이 지금 화면을 덮었다");
});
t("P4 ★ 읽는 사이 다른 화면이 섰고 서버가 거절해도 오류 화면으로 덮지 않는다", () => {
  const r = got("p4");
  assert.equal(r.same, true, `★ 오류 화면이 지금 화면을 덮었다 — ${String(r.text).slice(0, 80)}`);
});
t("P5 셸이 주소로 불러 그리면 다른 화면이 서 있던 자리여도 암호 관리가 선다 — 먼저 «불러오는 중»", () => {
  const r = got("p5");
  assert.deepEqual(r.during, { pw: true, msg: true, text: "불러오는 중…" }, "읽는 동안 앞 화면이 그대로 남아 있다(자리를 잡지 않았다)");
  assert.deepEqual({ pw: r.pw, msg: r.msg }, { pw: true, msg: false }, "★ 돌아왔는데 암호 관리가 서지 않는다");
});
t("P6 돌아온 뒤에는 다시 신호에 반응한다", () => {
  const r = got("p6");
  assert.deepEqual(r, { pw: true, calls: 1 });
});
t("P7 자리가 문서에서 떨어져 있으면 신호에 아무것도 하지 않는다", () => {
  const r = got("p7");
  assert.equal(r.stood, true, "시험 전제 — 떼기 전에 암호 관리가 서 있어야 한다");
  assert.equal(r.calls, 0);
});
t("P8 ★ 셸이 막 비운 자리에는 신호로 그리지 않는다(다른 화면이 서려는 자리다)", () => {
  const r = got("p8");
  assert.deepEqual(r, { kids: 0, calls: 0 }, "★ 빈 자리를 자기 자리로 보고 그렸다");
});
t("P9 같은 창의 주소가 ?item= 으로 바뀌면 그 로그인을 열고, 다른 창의 이동과 치운 뒤에는 읽지 않는다", () => {
  assert.deepEqual(got("p9"), { stood: true, otherTab: 0, calls: 1, open: true, kids: 0, afterOff: 0 });
});
t("P10 읽는 사이 셸이 치우면 늦은 답이 와도 그리지 않는다", () => {
  assert.deepEqual(got("p10"), { during: true, kids: 0 });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
