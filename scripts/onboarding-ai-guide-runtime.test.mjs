#!/usr/bin/env node
// #5965 처음 설정 1단계(AI 계정) — 실제 브라우저에서 눌러 본다(apps/builtin/connect/ui/app.ts 의 onboarding 모드 · 줄은 web/v2/onboarding-ai.ts ·
//  로그인 칸은 web/ai-login-panel.ts 의 guide). 2026-12-09 원준:
//   «[연결]을 누르면 줄글 말고 번호 붙은 안내 · 코드 넣는 칸과 [붙여넣기]는 그 자리에» · «자리에 없을 때 승인 칸은 이 단계에서 뺀다» ·
//   «AI 하나 연결되면 잠깐 연결됨을 보이고 다음 단계로».
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   G1  ★ Claude [연결] → 줄 아래 번호 안내 3걸음(브라우저에서 로그인 · 권한 허용 · 코드 붙여넣기) · 코드 칸 + [붙여넣기] + [넣기]가 처음부터 ·
//       로그인 시작 1번(claude) · 클립보드는 아직 안 읽음 · 겹화살괄호 없음 · 아직 1단계
//   G2  주소가 오면 [브라우저 열기]가 그 주소로 선다(준비 중 글은 걷힘)
//   G3  ★ [붙여넣기]를 눌렀는데 못 읽음 → 조용히(알림 없음) 칸이 단축키 안내를 품고 값은 그대로
//   G4  ★ [붙여넣기] → 그때 한 번 읽어 칸을 채운다(보내지는 않는다)
//   G5  [넣기] → 붙여넣기 요청 1번(그 코드)
//   A1  ★ 로그인이 끝나 줄이 ✓ 연결됨 — 승인 칸(자리에 없을 때 · 승인하기) 없음 · 자동 정리 현황도 안 묻는다 · 그 순간은 아직 1단계
//   A2  ★ (#6065) 잠깐 뒤에도 같은 페이지에 남는다(넘길 단계가 없다)
//   A3  둘째 AI 를 이어도 같은 페이지
//   A4  ★ 처음부터 연결돼 있던 AI 는 밀지 않는다(돌아온 사람을 튕기지 않는다)
//   D1  Codex [연결] → 안내 3걸음 · 서버가 준 코드 + [복사] · 붙여넣는 칸 없음
//   F1  ★ (#6870) 서버가 시작을 거절(중앙 컴퓨터에 자리 없음) → 까닭과 [다시 시도] · «준비하는 중» 은 걷힌다 · 30초가 지나도 «늦네요» 로 덮지 않는다
//   F2  그 자리에서 [다시 시도] → 이번에는 열렸다 → 까닭이 걷히고 [브라우저 열기]가 선다
//  fail-first: SRC_ROOT=<옛 트리>(web/ · public/styles 가 있는 곳)로 고치기 전 코드를 물린다. 크롬이 없는 면에서는 건너뛴다(종료코드 0).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { CONNECT_CSS, livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 처음 설정 AI 단계 안내 런타임 검증 미실행"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "06-learn.css", "41-onboarding.css", CONNECT_CSS].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "import * as H from './apps/builtin/connect/ui/app.ts'; export const renderConnectHub = H.renderConnectHub, resetHubRun = H.resetHubRun; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", alias: livelyNames(ROOT), write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = { errors: [] };
  window.addEventListener("error", (e) => R.errors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => R.errors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const CODE = "kx9Q2-claude-auth-code#st4te";
  const srv = { claude: false, codex: false, pasted: [], starts: [], headless: 0, clipReads: 0, clipFail: false, refuse: null };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    let body = {}; if (post) { try { body = JSON.parse(String(init.body || "{}")); } catch (_) { /* 빈 몸 */ } }
    if (p === "/api/ui/me/ai-accounts") return J({ accounts: [
      { key: "claude", label: "Claude Code", scope: "member", installed: true, loggedIn: srv.claude, how: "file" },
      { key: "codex", label: "Codex", scope: "member", installed: true, loggedIn: srv.codex, how: "file" },
    ] });
    if (p === "/api/ui/me/ai-login/prepare") return J({ ok: true, state: "none" });
    if (p === "/api/ui/me/ai-login/start") { srv.starts.push(String(body.harness || "")); return srv.refuse ? J({ error: srv.refuse }, 503) : J({ ok: true }); }
    if (p === "/api/ui/me/ai-login/state") {
      const h = u.searchParams.get("harness");
      if (srv.refuse) return J({ loggedIn: false, step: "starting" });
      if (h === "claude") return J(srv.claude ? { loggedIn: true, exited: true, url: "https://claude.ai/oauth/authorize?code=true" }
        : { loggedIn: false, url: "https://claude.ai/oauth/authorize?code=true", needsPaste: true, step: "paste-code" });
      if (h === "codex") return J({ loggedIn: srv.codex, url: "https://auth.openai.com/codex/device", code: "GTMY-691A5", step: "open-url" });
      return J({ loggedIn: false });
    }
    if (p === "/api/ui/me/ai-login/paste") { srv.pasted.push(String(body.code || "")); srv.claude = true; return J({ ok: true }); }
    //  자동 정리 자격이 «필요 · 아직 없음» 인 서버(매니지드) — 종전 화면은 여기서 승인 칸을 그렸다.
    if (p === "/api/ui/me/headless") { srv.headless++; return J({ needed: true, harnesses: [{ key: "claude", label: "Claude Code", connected: false }, { key: "codex", label: "Codex", connected: false }] }); }
    if (p === "/api/ui/org/connect-status") return J({ prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null, apps: [] });
    if (p === "/api/ui/repos") return J({ repos: [] });
    if (p === "/api/ui/me/welcome") return J({ done: false, progress: null });
    return J({ ok: true });
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    readText: async () => { srv.clipReads++; if (srv.clipFail) throw new Error("NotAllowedError"); return "  " + CODE + "\n"; },
    writeText: async () => {},
  } });
  window.confirm = () => true; window.alert = () => {}; window.open = () => null;
  localStorage.setItem("lively_ui_token", "t");
  const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
  HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: true, scopes: ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" } };
  let cur = null; let host = null;
  const mount = async () => {
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
    if (HUB.resetHubRun) HUB.resetHubRun();
    document.getElementById("toasts").replaceChildren();
    location.hash = "#/welcome"; await sleep(10);
    host = document.createElement("div"); document.getElementById("root").append(host);
    cur = HUB.renderConnectHub(host, { mode: "onboarding", pane: null, drive: null, onDone: () => {} });
    for (let i = 0; i < 80; i++) { if (host.querySelector("#cnhAiList .ob-ai-go, #cnhAiList .ob-ai-ok")) break; await sleep(25); }
    await sleep(100);
    //  2026-12-10 — 처음 설정의 첫 단계는 파일 올리기다. 이 시험은 AI 계정 단계부터 본다 — [건너뛰기] 로 지난다.
  };
  const q = (s) => host.querySelector(s);
  //  (#6065) 가져오기는 한 페이지다 — «단계» 는 AI 칸이 보이나(ai)로 갈음한다. AI 를 이어도 다른 곳으로 넘어가지 않는다.
  const stage = () => { const p = q('.cnh-panel[data-sec="ai"]'); return p && p.getClientRects().length ? "ai" : null; };
  const item = (re) => Array.from(host.querySelectorAll("#cnhAiList .ob-ai-item")).find((x) => re.test(x.querySelector(".ob-oc-t") ? x.querySelector(".ob-oc-t").textContent : ""));
  const shown = (n) => !!n && !n.hidden && n.getClientRects().length > 0;
  const guide = (it) => {
    const g = it && it.querySelector(".ob-guide");
    return {
      steps: g ? Array.from(g.querySelectorAll(".ob-gs")).map((s) => (s.querySelector(".ob-gs-t") || s).textContent.trim()) : [],
      nums: g ? Array.from(g.querySelectorAll(".ob-gs-n")).map((s) => s.textContent.trim()) : [],
      input: shown(it && it.querySelector(".ob-gs-in")), clip: shown(it && it.querySelector(".ob-gs-clip")), put: shown(it && it.querySelector(".ob-gs-put")),
      clipText: it && it.querySelector(".ob-gs-clip") ? it.querySelector(".ob-gs-clip").textContent.trim() : null,
      putText: it && it.querySelector(".ob-gs-put") ? it.querySelector(".ob-gs-put").textContent.trim() : null,
      open: it && it.querySelector(".ob-gs-open") ? { shown: shown(it.querySelector(".ob-gs-open")), href: it.querySelector(".ob-gs-open").getAttribute("href") } : null,
      code: it && it.querySelector(".ob-guide .aiacct-code") ? it.querySelector(".ob-guide .aiacct-code").textContent.trim() : null,
      text: g ? g.innerText.replace(/\s+/g, " ") : "",
    };
  };
  const aiText = () => (q("#cnhAiList") ? q("#cnhAiList").innerText.replace(/\s+/g, " ") : "");
  const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 400) }; } };

  /* G1~G5 · A1~A3 — Claude 를 이 자리에서 연결한다 */
  await mount();
  await step("g1", async () => {
    const it = item(/Claude/);
    const go = it && it.querySelector(".ob-ai-go");
    if (go) go.click();
    await sleep(60);
    return { ...guide(it), starts: srv.starts.slice(), clipReads: srv.clipReads, stage: stage(), goHidden: !go || go.hidden };
  });
  await step("g2", async () => { await sleep(2500); return guide(item(/Claude/)); });
  await step("g3", async () => {
    const it = item(/Claude/); const inp = it.querySelector(".ob-gs-in");
    srv.clipFail = true;
    it.querySelector(".ob-gs-clip").click();
    await sleep(60);
    srv.clipFail = false;
    return { reads: srv.clipReads, value: inp.value, ph: inp.getAttribute("placeholder") || "", focus: document.activeElement === inp, toast: document.getElementById("toasts").textContent };
  });
  await step("g4", async () => {
    const it = item(/Claude/); const inp = it.querySelector(".ob-gs-in");
    it.querySelector(".ob-gs-clip").click();
    await sleep(60);
    return { reads: srv.clipReads, value: inp.value, pasted: srv.pasted.length };
  });
  await step("g5", async () => {
    item(/Claude/).querySelector(".ob-gs-put").click();
    await sleep(60);
    return { pasted: srv.pasted.slice() };
  });
  await step("a1", async () => {
    //  이 행은 «로그인 뒤» 만 본다 — 붙여넣기가 안 됐으면(고치기 전 화면) 브라우저 쪽에서 끝난 것으로 둔다(G5 가 따로 잡는다).
    srv.claude = true;
    //  다음 상태 조회(2초)가 «끝났다» 를 보고 → 칸이 접히고 → 0.8초 뒤 목록을 다시 읽어 줄이 ✓ 연결됨. 그 뒤 잠깐(넘기기 전) 화면을 본다.
    for (let i = 0; i < 200; i++) { if (q("#cnhAiList .ob-ai-ok")) break; await sleep(25); }
    await sleep(250);
    const it = item(/Claude/);
    return { ok: !!(it && it.querySelector(".ob-ai-ok")), stage: stage(), hl: !!q("#cnhAiList .ob-ai-hl"), text: aiText(), headless: srv.headless,
      just: !!(it && it.querySelector(".ob-ai-card.ob-ai-just")), guide: !!(it && it.querySelector(".ob-guide")) };
  });
  await step("a2", async () => {
    await sleep(1300);
    return { stage: stage(), hl: !!q("#cnhAiList .ob-ai-hl"), headless: srv.headless };
  });
  await step("a3", async () => {
    await sleep(60);
    const back = stage();
    //  돌아와서 둘째 AI(Codex)도 잇는다 — 첫 조회는 «아직», 그다음 브라우저에서 끝난 것으로 둔다.
    const it = item(/ChatGPT|Codex/); const go = it && it.querySelector(".ob-ai-go"); if (go) go.click();
    await sleep(100);
    srv.codex = true;
    for (let i = 0; i < 240; i++) { if (it && it.querySelector(".ob-ai-ok")) break; await sleep(25); }
    const second = !!(it && it.querySelector(".ob-ai-ok"));
    await sleep(2500);
    return { back, second, later: stage() };
  });

  /* A4 — 처음부터 연결돼 있던 AI */
  srv.claude = true; srv.starts = [];
  await mount();
  await step("a4", async () => { const s0 = stage(); await sleep(3000); return { s0, later: stage(), ok: !!q("#cnhAiList .ob-ai-ok") }; });

  /* D1 — Codex(보여 준 코드를 브라우저에 넣는 모양) */
  srv.claude = false; srv.codex = false; srv.starts = [];
  await mount();
  await step("d1", async () => {
    const it = item(/ChatGPT|Codex/);
    const go = it && it.querySelector(".ob-ai-go"); if (go) go.click();
    await sleep(2500);
    return { ...guide(it), starts: srv.starts.slice() };
  });

  /* F1 · F2 — 중앙 컴퓨터에 자리가 없어 로그인 자리를 못 연다(#6870) */
  srv.starts = []; srv.refuse = "지금 중앙 컴퓨터에 세션을 열 자리가 없습니다. 몇 분 뒤 다시 시도해 주세요.";
  await mount();
  await step("f1", async () => {
    const it = item(/Claude/); it.querySelector(".ob-ai-go").click();
    await sleep(1000); const soon = guide(it).text;
    await sleep(45000);
    return { soon, later: guide(it).text, starts: srv.starts.length };
  });
  await step("f2", async () => {
    const it = item(/Claude/);
    srv.refuse = null;
    Array.from(it.querySelectorAll(".ob-guide button")).find((b) => b.textContent.trim() === "다시 시도").click();
    await sleep(3000);
    return { ...guide(it), starts: srv.starts.length };
  });

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0;height:100%}#root{height:100vh}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;

const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "ob-ai-guide-", virtualTimeBudget: 120000, timeoutMs: 120000, args: ["--window-size=1400,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, `장면이 죽었다: ${R.fatal}`);
const ok = (k) => { assert.ok(R[k] && !R[k].threw, `${k} 단계가 죽었다: ${R[k] && R[k].threw}`); return R[k]; };
const GUILLEMET = /[«»]/;

t("G1 ★ [연결] → 번호 안내 3걸음 · 코드 칸 + [붙여넣기] + [넣기] · 로그인 시작 1번 · 클립보드 안 읽음 · 아직 1단계", () => {
  const g = ok("g1");
  assert.deepEqual(g.starts, ["claude"], `로그인을 시작하지 않았다: ${JSON.stringify(g.starts)}`);
  assert.equal(g.goHidden, true, "[연결]이 남아 있다");
  assert.deepEqual(g.nums, ["1", "2", "3"], `★ 번호 붙은 안내가 없다(줄글 카드): ${JSON.stringify(g)}`);
  assert.deepEqual(g.steps, ["브라우저에서 로그인", "권한 승인 (Authorize)", "코드를 복사해 여기에 붙여넣기"]);
  assert.equal(g.input, true, "★ 코드 넣는 칸이 처음부터 보이지 않는다");
  assert.equal(g.clip, true, "★ [붙여넣기] 가 없다");
  assert.equal(g.clipText, "붙여넣기");
  assert.equal(g.put, true, "[넣기] 가 없다"); assert.equal(g.putText, "넣기");
  assert.equal(g.clipReads, 0, "★ 누르지도 않았는데 클립보드를 읽었다");
  assert.doesNotMatch(g.text, GUILLEMET, `안내에 겹화살괄호: ${g.text}`);
  assert.equal(g.stage, "ai");
});
t("G2 주소가 오면 [브라우저 열기]가 그 주소로 선다", () => {
  const g = ok("g2");
  assert.ok(g.open && g.open.shown, `[브라우저 열기]가 안 보인다: ${JSON.stringify(g.open)}`);
  assert.equal(g.open.href, "https://claude.ai/oauth/authorize?code=true");
  assert.doesNotMatch(g.text, /준비하는 중/, "주소가 왔는데 준비 중 글이 남았다");
});
t("G3 ★ [붙여넣기] 못 읽음 → 조용히 칸에 단축키 안내 · 값 그대로 · 알림 없음", () => {
  const g = ok("g3");
  assert.equal(g.reads, 1, "누른 순간 한 번 읽지 않았다");
  assert.equal(g.value, "", "못 읽었는데 칸이 바뀌었다");
  assert.match(g.ph, /(⌘V|Ctrl\+V)로 붙여넣어 주세요/, `단축키 안내가 없다: ${g.ph}`);
  assert.equal(g.focus, true, "칸에 손을 옮기지 않았다");
  assert.equal(g.toast, "", `★ 조용하지 않다(알림): ${g.toast}`);
});
t("G4 ★ [붙여넣기] → 그때 읽어 칸을 채운다 · 보내지는 않는다", () => {
  const g = ok("g4");
  assert.equal(g.reads, 2);
  assert.equal(g.value, "kx9Q2-claude-auth-code#st4te", "읽은 코드를 (앞뒤 공백을 걷어) 칸에 넣지 않았다");
  assert.equal(g.pasted, 0, "★ [넣기] 전에 보냈다");
});
t("G5 [넣기] → 붙여넣기 요청 1번(그 코드)", () => {
  assert.deepEqual(ok("g5").pasted, ["kx9Q2-claude-auth-code#st4te"]);
});
t("A1 ★ 로그인 끝 → ✓ 연결됨 · 승인 칸 없음 · 자동 정리 현황을 안 묻는다 · 그 순간은 아직 1단계", () => {
  const a = ok("a1");
  assert.equal(a.ok, true, `줄이 연결됨이 되지 않았다: ${a.text}`);
  assert.equal(a.guide, false, "연결됐는데 안내가 남았다");
  assert.equal(a.hl, false, "★ 승인 칸(.ob-ai-hl)을 그렸다");
  assert.doesNotMatch(a.text, /자리에 없을 때|승인하기|토큰을 직접/, `★ 자리에 없을 때 승인 안내가 남았다: ${a.text}`);
  //  자동 정리 자격 현황은 2단계 외부 앱 화면(apps/builtin/connect/ui/app.ts)이 «자료 정리 승인» 줄을 세울지 정하려고 읽는다 — 1단계 AI 줄은 그 칸을 그리지 않는다(hl).
  assert.equal(a.just, true, "막 연결한 줄을 표시하지 않았다");
  assert.equal(a.stage, "ai", "★ «연결됨» 을 보이기도 전에 넘어갔다");
});
t("A2 ★ (#6065) 잠깐 뒤에도 같은 페이지 — 넘길 단계가 없다(파일 · 쓰던 앱이 같은 화면에 있다)", () => {
  const a = ok("a2");
  assert.equal(a.stage, "ai", `★ AI 를 연결했더니 화면이 다른 곳으로 넘어갔다: ${a.stage}`);

});
t("A3 둘째 AI 를 이어도 같은 페이지", () => {
  const a = ok("a3");
  assert.equal(a.back, "ai", "배선 — AI 칸이 안 보인다");
  assert.equal(a.second, true, "배선 — 둘째 AI 가 연결되지 않았다");
  assert.equal(a.later, "ai", "★ 화면이 넘어갔다");
});
t("A4 ★ 처음부터 연결돼 있던 AI 는 밀지 않는다", () => {
  const a = ok("a4");
  assert.equal(a.ok, true, "배선 — 연결된 줄이 아니다");
  assert.equal(a.s0, "ai"); assert.equal(a.later, "ai", "★ 이미 연결된 사람을 튕겼다");
});
t("D1 Codex [연결] → 안내 3걸음 · 서버가 준 코드 + [복사] · 붙여넣는 칸 없음", () => {
  const d = ok("d1");
  assert.deepEqual(d.starts, ["codex"]);
  assert.deepEqual(d.steps, ["브라우저에서 로그인", "아래 코드 입력", "권한 허용"], `안내 걸음이 다르다: ${JSON.stringify(d)}`);
  assert.equal(d.code, "GTMY-691A5", "서버가 준 코드가 안 보인다");
  assert.equal(d.input, false, "코드를 보여 주는 모양인데 붙여넣는 칸이 있다");
  assert.equal(d.clip, false);
});
t("화면 오류 0", () => { assert.deepEqual(R.errors, []); });
t("F1 ★ 시작이 거절되면 까닭과 [다시 시도]를 말하고, «준비하는 중» · «늦네요» 로 덮지 않는다", () => {
  const f = ok("f1");
  assert.equal(f.starts, 1);
  for (const [when, text] of [["곧바로", f.soon], ["45초 뒤", f.later]]) {
    assert.match(text, /지금 중앙 컴퓨터에 세션을 열 자리가 없습니다\. 몇 분 뒤 다시 시도해 주세요\./, `${when}: 까닭이 없다 — ${text}`);
    assert.equal(text.split("다시 시도").length - 1, 2, `${when}: [다시 시도] 단추 하나와 그 말 한 번이어야 한다 — ${text}`);
    assert.doesNotMatch(text, /준비하는 중|늦네요/, `${when}: 시작하지도 못했는데 기다리라고 한다 — ${text}`);
  }
});
t("F2 자리가 난 뒤 [다시 시도] → 까닭이 걷히고 [브라우저 열기]가 선다", () => {
  const f = ok("f2");
  assert.equal(f.starts, 2);
  assert.ok(f.open && f.open.shown, "주소가 왔는데 [브라우저 열기]가 없다");
  assert.doesNotMatch(f.text, /자리가 없습니다|준비하는 중/);
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
