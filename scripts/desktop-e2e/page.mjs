// 데스크톱 앱 e2e 의 시험 페이지 — 앱 창이 워크스페이스 화면(/ui/)으로 싣는다.
//
//  진짜 가져오기 화면(web/v2/connect-hub.ts)을 이 커밋 소스로 묶어 띄우고, 사람 대신 Claude [연결] 을 누른 뒤 그 칸의 모습을
//  바뀔 때마다 시험용 게이트웨이(/e2e/report)로 보낸다. scripts/app-ai-login.test.mjs 와 같은 화면 · 같은 선택자다 —
//  다른 점은 하나: **앱 다리(window.livelyDesktop)가 가짜가 아니다.** 앱의 preload 가 준 진짜 다리를 그대로 부른다.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";

const CSS_FILES = ["01-base.css", "03-components.css", "06-learn.css", "41-onboarding.css", "57-connect-hub.css"];

/**
 * 페이지 안에서 도는 몰이꾼 — 문자열로 실린다(바깥 변수를 쓰지 않는다).
 *  plan.steps 마다: 화면을 새로 띄우고 → Claude [연결] → 끝(붙여넣기 칸 · [다시 시도])이나 제한 시간까지 지켜본다.
 *  결과(outcome): paste(서버 로그인 걸음에 닿음) · cancelled(취소했다는 말 + [다시 시도]) · failed([다시 시도]) · timeout · no-claude-item.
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
    bridge: { desktop: !!window.livelyDesktop, aiTool: typeof (c && c.aiTool), aiLogin: typeof (c && c.aiLogin) },
  });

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
  const claude = () => item(/Claude/);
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
    };
  };

  for (const s of plan.steps) {
    await mount();
    const first = claude();
    const go = first && first.querySelector(".ob-ai-go");
    if (!go) { await report({ kind: "step", id: s.id, outcome: "no-claude-item", ms: 0, view: first ? view(first) : null }); break; }
    go.click();
    const t0 = Date.now();
    let last = "", outcome = "timeout", v = null;
    while (Date.now() - t0 < s.timeoutMs) {
      v = view(claude());
      const key = JSON.stringify(v);
      if (key !== last) { last = key; await report({ kind: "snap", id: s.id, ms: Date.now() - t0, view: v }); }
      if (v.paste) { outcome = "paste"; break; }
      if (v.retry) { outcome = /취소/.test(v.fail || v.note || "") ? "cancelled" : "failed"; break; }
      await sleep(400);
    }
    await report({ kind: "step", id: s.id, outcome, ms: Date.now() - t0, view: v });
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
      contents: "import * as H from './web/v2/connect-hub.ts'; export const renderConnectHub = H.renderConnectHub, resetHubRun = H.resetHubRun; export { state } from './web/core.ts';",
      resolveDir: root, loader: "ts",
    },
    bundle: true, format: "iife", globalName: "HUB", write: false, platform: "browser", target: "es2020", logLevel: "silent",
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
