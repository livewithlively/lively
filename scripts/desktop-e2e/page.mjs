// 데스크톱 앱 e2e 의 시험 페이지 — 앱 창이 워크스페이스 화면(/ui/)으로 싣는다.
//
//  진짜 가져오기 화면(apps/builtin/connect/ui/app.ts)을 이 커밋 소스로 묶어 띄우고, 사람 대신 Claude [연결] 을 누른 뒤 그 칸의 모습을
//  바뀔 때마다 시험용 게이트웨이(/e2e/report)로 보낸다. scripts/app-ai-login.test.mjs 와 같은 화면 · 같은 선택자다 —
//  다른 점은 하나: **앱 다리(window.livelyDesktop)가 가짜가 아니다.** 앱의 preload 가 준 진짜 다리를 그대로 부른다.
//  (#6237) 앱 안의 [연결] 은 이 PC 에 로그인한다(aiPcLogin — 없으면 설치 → 브라우저 로그인). 칸의 단계는 칸이 올리는
//   «ai-login-phase» 사건으로 센다(prep · install · login · done · failed · cancelled · code) — 짧게 지나가는 단계도 놓치지 않는다.
//   브라우저 로그인 단계(login)에 닿으면 사람 대신 그 로그인을 멈춘다(aiLoginCancel) — CI 에서는 브라우저에서 끝낼 사람이 없다.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { CONNECT_CSS, livelyNames } from "../app-ui-load.mjs";

const CSS_FILES = ["01-base.css", "03-components.css", "06-learn.css", "41-onboarding.css", CONNECT_CSS];

/**
 * 페이지 안에서 도는 몰이꾼 — 문자열로 실린다(바깥 변수를 쓰지 않는다).
 *  plan.steps 마다: (gate 가 있으면 시험이 문을 열 때까지 기다렸다가) 화면을 새로 띄우고 → 그 AI 의 [연결] → 끝이나 제한 시간까지 지켜본다.
 *   target = "claude"(기본) · "codex"(ChatGPT 칸). gate(#6250) = 시험이 걸음 사이에 PC 를 바꾼다(예: Claude Code 를 라이블리 밖에서 깐다).
 *  결과(outcome): login(이 PC 의 브라우저 로그인 단계에 닿음 — 그 뒤 멈춘다) · paste(서버 로그인 걸음에 닿음 — 종전 길) ·
 *   done · cancelled · failed · code(중앙 로그인으로 밀려남) · timeout · no-claude-item. phases = 칸이 지나간 단계(차례대로).
 */
async function PAGE_MAIN(plan) {
  const report = (o) => fetch("/e2e/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o) }).catch(() => {});
  const errors = [];
  const onErr = (m) => { errors.push(m); void report({ kind: "page-error", message: m }); };
  window.addEventListener("error", (e) => onErr(String((e && e.message) || e)));
  window.addEventListener("unhandledrejection", (e) => onErr("rej: " + String((e.reason && e.reason.message) || e.reason)));
  window.alert = () => {}; window.open = () => null;
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const c = window.livelyDesktop && window.livelyDesktop.computer;
  await report({
    kind: "boot", origin: location.origin, token: !!localStorage.getItem("lively_ui_token"),
    bridge: { desktop: !!window.livelyDesktop, aiTool: typeof (c && c.aiTool), aiLogin: typeof (c && c.aiLogin), aiPcLogin: typeof (c && c.aiPcLogin) },
  });
  //  칸이 단계를 바꿀 때마다 올리는 사건(web/ai-login-panel.ts AI_LOGIN_PHASE) — 걸음마다 새로 모은다.
  let phases = [];
  document.addEventListener("ai-login-phase", (e) => { const ph = e && e.detail && e.detail.phase; if (ph && phases[phases.length - 1] !== ph) phases.push(ph); }, true);
  const END = ["done", "failed", "cancelled", "code"];

  HUB.state.me = { email: "e2e@example.test", display_name: "시험", first_run: true, welcome_pending: true, scopes: ["read", "write"], workspace: { kind: "team", hub_url: location.origin } };
  let cur = null, host = null;
  const mount = async () => {
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } }
    if (host) host.remove();
    if (HUB.resetHubRun) HUB.resetHubRun();
    location.hash = "#/welcome"; await sleep(20);
    host = document.createElement("div"); document.getElementById("root").append(host);
    cur = HUB.renderConnectHub(host, { mode: "onboarding", pane: null, drive: null, onDone: () => {} });
    for (let i = 0; i < 200; i++) { if (host.querySelector("#cnhAiList .ob-ai-go, #cnhAiList .ob-ai-ok")) break; await sleep(50); }
    await sleep(200);
  };
  const shown = (n) => !!n && !n.hidden && n.getClientRects().length > 0;
  const item = (re) => Array.from(host.querySelectorAll("#cnhAiList .ob-ai-item")).find((x) => re.test(x.querySelector(".ob-oc-t") ? x.querySelector(".ob-oc-t").textContent : ""));
  //  (#6250) 걸음마다 누를 AI 칸 — Claude 칸 · ChatGPT 칸(Codex).
  const pickOf = (target) => () => item(target === "codex" ? /ChatGPT|Codex/ : /Claude/);
  const view = (it) => {
    const g = it && it.querySelector(".aiacct-login");
    const retryBtn = g && Array.from(g.querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent));
    return {
      panel: !!g,
      steps: g ? Array.from(g.querySelectorAll(".ob-gs")).map((s) => (s.querySelector(".ob-gs-t") || s).textContent.trim()) : [],
      states: g ? Array.from(g.querySelectorAll(".ob-gs")).map((s) => s.dataset.state || "") : [],
      inst: g && shown(g.querySelector(".ob-gs-inst"))
        ? { t: (g.querySelector(".ob-gs-inst-t > span") || {}).textContent || "", p: (g.querySelector(".ob-gs-inst-p") || {}).textContent || "" } : null,
      fail: shown(g && g.querySelector(".ob-gs-fail")) ? g.querySelector(".ob-gs-fail").textContent.trim() : null,
      note: g && g.querySelector(".aiacct-note") ? g.querySelector(".aiacct-note").textContent.trim() : "",
      skip: shown(g && g.querySelector(".aiacct-tool-skip")),
      retry: shown(retryBtn),
      paste: shown(g && g.querySelector(".ob-gs-paste, .aiacct-paste")),
      connected: !!(it && it.querySelector(".ob-ai-ok")),
      wait: !!(g && g.dataset.wait === "login"),
      ok: g && g.querySelector(".aiacct-ok") ? g.querySelector(".aiacct-ok").textContent.trim() : null,
      phases: phases.slice(),
    };
  };

  for (const s of plan.steps) {
    //  (#6250) 문 — 시험이 이 걸음 앞에서 PC 를 바꾸는 동안 기다린다(시험용 게이트웨이의 /e2e/gate). 안 열리면 이 걸음은 하지 않는다.
    if (s.gate) {
      const g0 = Date.now();
      let open = false;
      while (!open && Date.now() - g0 < (s.gateTimeoutMs || 15 * 60_000)) {
        try { open = (await (await fetch("/e2e/gate?name=" + encodeURIComponent(s.gate))).json()).open === true; } catch (_) { open = false; }
        if (!open) await sleep(1000);
      }
      await report({ kind: open ? "gate-open" : "gate-timeout", id: s.id, gate: s.gate, ms: Date.now() - g0 });
      if (!open) { await report({ kind: "step", id: s.id, outcome: "gate-timeout", ms: 0, view: null }); break; }
    }
    const claude = pickOf(s.target);
    await mount();
    phases = [];
    const first = claude();
    const go = first && first.querySelector(".ob-ai-go");
    if (!go) { await report({ kind: "step", id: s.id, outcome: "no-item", ms: 0, view: first ? view(first) : null }); break; }
    go.click();
    const t0 = Date.now();
    let last = "", outcome = "timeout", v = null, stopAt = 0, stopped = null;
    while (Date.now() - t0 < s.timeoutMs) {
      v = view(claude());
      const key = JSON.stringify(v);
      if (key !== last) { last = key; await report({ kind: "snap", id: s.id, ms: Date.now() - t0, view: v }); }
      if (v.paste) { outcome = "paste"; break; }
      //  (#6237) 이 PC 의 브라우저 로그인에 닿았다 — 앱이 CLI 에게서 로그인 주소를 받았는지 [브라우저 다시 열기] 로 확인하고(최대 10초 ·
      //   CLI 가 스스로 끝나면 그만), 사람 대신 멈춘다(브라우저에서 끝낼 사람이 없다). 그 뒤 칸이 끝을 보일 때까지(최대 60초) 본다.
      if (phases.includes("login") && !stopAt) {
        let reopen = null, tries = 0;
        for (; tries < 10 && !(reopen && reopen.ok === true) && !phases.some((ph) => END.includes(ph)); tries++) {
          await sleep(1000);
          try { reopen = await c.aiLoginReopen(); } catch (e) { reopen = { threw: String((e && e.message) || e) }; }
        }
        stopAt = Date.now();
        try { stopped = await c.aiLoginCancel(); } catch (e) { stopped = { threw: String((e && e.message) || e) }; }
        await report({ kind: "cancel-sent", id: s.id, ms: Date.now() - t0, reopen, tries, result: stopped, phases: phases.slice() });
      }
      const end = phases.find((ph) => END.includes(ph));
      if (end) { outcome = phases.includes("login") ? "login" : end; break; }
      if (stopAt && Date.now() - stopAt > 60_000) { outcome = "login-stuck"; break; }   // 멈추라 했는데 칸이 끝나지 않는다
      await sleep(250);
    }
    await sleep(300);
    v = view(claude());
    await report({ kind: "step", id: s.id, outcome, ms: Date.now() - t0, view: v, stopped });
    if (outcome !== s.expect) break;   // 기대와 다르면 다음 걸음은 의미가 없다
  }
  await report({ kind: "done", errors });
}

/**
 * @param {{ root:string, plan:{ steps:{ id:string, expect:string, timeoutMs:number }[] } }} o
 * @returns {{ html:string, css:string[] }}
 */
export function buildPage({ root, plan }) {
  const css = CSS_FILES.map((f) => join(root, "public", "styles", f)).filter(existsSync);
  const bundle = buildSync({
    stdin: {
      contents: "import * as H from './apps/builtin/connect/ui/app.ts'; export const renderConnectHub = H.renderConnectHub, resetHubRun = H.resetHubRun; export { state } from './web/core.ts';",
      resolveDir: root, loader: "ts",
    },
    bundle: true, format: "iife", globalName: "HUB", alias: livelyNames(root), write: false, platform: "browser", target: "es2020", logLevel: "silent",
  }).outputFiles[0].text;
  const html = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>Lively e2e</title>
${css.map((f) => `<link rel="stylesheet" href="/ui/${f.split(/[\\/]/).pop()}">`).join("\n")}
<style>html,body{margin:0;height:100%}#root{height:100vh}</style></head>
<body><div id="toasts"></div><div id="root"></div>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})(${JSON.stringify(plan)}).catch(function (e) { fetch('/e2e/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'fatal', message: String((e && e.stack) || e) }) }); });</script>
</body></html>`;
  return { html, css };
}
