// #6787 — AI 가 승인 · 선택을 기다릴 때 세션 화면이 하는 일(web/session-chat.ts paintWait · paintState).
//  원준 2026-12-23: 안내 띠의 단추가 무엇을 하는지 알 수 없었고, 답을 고른 뒤에도 띠와 주황 점이 남았다.
//
//  규칙 표(장면 × 기대). 목록은 늘 «확인 필요» 다:
//   V1 터미널을 본다 · 액자의 말 없음(옛 서버)   → 안내 줄 없음 · 점은 주황
//   V2 〃 · 한 번도 일을 시작하지 못했다       → 단추 없는 한 줄
//   V3 대화를 본다                          → 한 줄 + [질문 보기] 하나 → 누르면 터미널이 열리고 줄이 걷힌다
//   V4 액자가 «묻는 창이 없다» 고 한다         → 점 · 줄이 바로 꺼진다 · 낡은 목록 행이 다시 와도 켜지지 않는다
//   V5 액자가 «떴다» 고 한다                  → 다시 주황(새 물음)
//   V6 액자가 «모른다» 고 한다(연결 끊김)       → 목록 값 그대로(주황)
//   V7 다른 세션 id 로 온 말                  → 무시한다
//   V8 화면을 닫는다                         → 액자의 말을 버린다(다시 열면 목록 값 그대로)
//   V9 AI 가 일하던 중에(대화 기록이 «도는 중») 물음이 떴다 → 점은 주황 · 시간이 지나도 주황 · 답하면 작업 중
//   V10 액자는 «떴다» 는데 목록은 기다림이 아니다(굳은 액자) → 목록을 따른다
//   터미널이 없는 화면의 단추 둘은 chat-node-coord-runtime.test.mjs H3 · P3 이 잰다.
//
//  서버와 터미널 액자만 가짜다. fail-first: `SRC_ROOT=<옛 트리>`. 크롬이 없는 면에서는 건너뛴다(종료코드 0).
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 확인 필요 안내 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "42-v2-panes.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const FRAME = `<!doctype html><meta charset="utf-8"><script>
  var id = new URLSearchParams(location.search).get('session');
  var say = function (o) { parent.postMessage(Object.assign({ id: id }, o), location.origin); };
  window.ask = function (state, busy, other) { say({ type: 'lively-term-ask', state: state, busy: !!busy, id: other || id }); };
  say({ type: 'lively-term-status', text: '연결됨', cls: 'ok', paneShell: false });
  setTimeout(function () { say({ type: 'lively-term-painted' }); }, 200);
</script>`;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String((e.reason && e.reason.stack) || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  //  v9 · v10 은 도구를 부른 채 멈춘 대화 기록을 갖고 있다 — 승인 물음은 늘 이 모양에서 뜬다.
  const at = new Date().toISOString();
  const LINES = [{ type: "user", uuid: "a1", timestamp: at, message: { role: "user", content: "폴더를 봐 줘" } },
    { type: "assistant", uuid: "a2", timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } }].map((o) => JSON.stringify(o) + "\n").join("");
  window.fetch = async (u) => {
    const q = new URL(String(u), location.href), size = LINES.length;
    if (/\/sessions\/v(9|10)\/transcript/.test(q.pathname)) {
      const from = Math.min(Number(q.searchParams.get("from") || 0) || 0, size);
      return new Response(LINES.slice(from), { status: 200, headers: { "X-Log-Bytes": String(size), "X-Log-From": String(from), "X-Log-To": String(size), "X-Session-Uuid": "u-v9" } });
    }
    return new Response(JSON.stringify({ error: "no" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const row = (id, o = {}) => ({ id, label: "세션", live: true, alive: true, node: null, owned: true, stateKey: "waiting", stateLabel: "확인 필요", projectId: null, projectName: "",
    raw: { harness: "claude", chatMode: "tmux", agentState: "waiting", awaiting: true, claudeSessionId: "u-" + id, lastActive: Math.floor(Date.now() / 1000), ...o } });
  const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  const mount = (id, first = row(id)) => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:700px;flex-direction:column;background:#fff;display:flex";
    document.body.append(box);
    const h = SC.mountSessionChat(box, first, { onResumed: () => {}, terminalSrc: (t) => `frame.html?session=${encodeURIComponent(t.id)}&embed=1` });
    const wrap = box.querySelector(".sc-wrap");
    const look = () => {
      const bars = [...wrap.querySelectorAll(".sc-ask, .sc-wait")].filter(vis);
      const dot = box.querySelector(".sc-head .v2-dot");
      return { bars: bars.map((x) => ({ text: (x.querySelector(".sc-ask-t") || x).textContent, btns: [...x.querySelectorAll("button")].map((b) => b.textContent) })), dot: dot.className, label: dot.getAttribute("aria-label"), term: wrap.classList.contains("sc-mode-term") };
    };
    return { box, h, look, ask: async (...a) => { box.querySelector(".sc-term iframe").contentWindow.ask(...a); await sleep(50); },
      btn: (text) => [...wrap.querySelectorAll(".sc-ask button")].find((x) => x.textContent === text),
      menu: async (text) => {
        box.querySelector('button[aria-label="더 보기"]').click(); await sleep(300);
        const b = [...document.querySelectorAll(".v2set button")].find((x) => x.textContent.trim() === text);
        if (b) b.click(); await sleep(300);
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(100);
        return !!b;
      },
      done: () => { h.destroy(); box.remove(); } };
  };
  const scene = async (name, run) => { try { R[name] = await run(); } catch (e) { R[name] = { threw: String((e && e.stack) || e) }; } };
  await scene("v1", async () => { const v = mount("v1"); await sleep(1500); const r = v.look(); v.done(); return r; });
  await scene("v2", async () => { const v = mount("v2", row("v2", { lastActive: 0 })); await sleep(1500); const r = v.look(); v.done(); return r; });
  await scene("v3", async () => {
    const v = mount("v3"); await sleep(1500);
    const r = { picked: await v.menu("대화로") }; r.chat = v.look();
    const b = v.btn("질문 보기"); if (b) b.click(); await sleep(300); r.after = v.look(); v.done(); return r;
  });
  await scene("v4", async () => {
    const v = mount("v4"), r = {}; await sleep(1500);
    await v.ask("none", true, "other"); r.other = v.look();
    await v.ask("none", true); r.busy = v.look();
    v.h.update(row("v4")); await sleep(50); r.stale = v.look();
    await v.ask("none", false); r.idle = v.look();
    r.picked = await v.menu("대화로"); r.chat = v.look();
    await v.ask("open"); r.open = v.look();
    await v.ask("none", true); r.shut = v.look(); await v.ask(null); r.unknown = v.look();
    await v.ask("none", true); v.done();
    const w = mount("v4"); await sleep(300); r.again = w.look(); w.done(); return r;
  });
  await scene("v9", async () => {
    const v = mount("v9"), r = {}; await sleep(2500); r.before = v.look();
    await v.ask("open"); r.open = v.look();
    await sleep(25_000); r.later = v.look();
    await v.ask("none", true); r.answered = v.look(); v.done(); return r;
  });
  await scene("v10", async () => {
    const v = mount("v10", { ...row("v10", { agentState: "busy", awaiting: false }), stateKey: "busy", stateLabel: "작업 중" }); await sleep(2500);
    await v.ask("open"); const r = v.look(); v.done(); return r;
  });
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const files = mkdtempSync(path.join(tmpdir(), "session-ask-src-"));
const write = (name, text) => { const p = path.join(files, name); writeFileSync(p, text); return p; };
const page = `<!doctype html><html lang="ko"><head><meta charset="utf-8">${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}</head>
<body><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script></body></html>`;
let dom;
try {
  dom = await dumpDom(chrome, { html: page, serve: true, prefix: "session-ask-", virtualTimeBudget: 60000, timeoutMs: 60000, args: ["--window-size=1200,900"], copy: [...CSS, write("frame.html", FRAME)] });
} finally { rmSync(files, { recursive: true, force: true }); }
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, name, got) => { if (cond) { pass++; console.log(`ok    ${name}`); } else { fail++; console.log(`FAIL  ${name}\n      got ${JSON.stringify(got)}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const amber = (l) => !!l && / wait\b/.test(l.dot);
const off = (l) => !!l && !amber(l) && eq(l.bars, []);
if (R.fatal) check(false, "페이지가 끝까지 돌았다", R.fatal);
const { v1 = {}, v2 = {}, v3 = {}, v4 = {}, v9 = {}, v10 = {} } = R;
const ASK = { text: "AI가 답을 기다리고 있습니다.", btns: ["질문 보기"] };
check(v1.term && eq(v1.bars, []) && amber(v1), "V1 터미널을 보고 있으면 안내 줄이 없고 점만 주황이다", v1);
check(v2.term && eq(v2.bars, [{ text: "아래 질문에 답하면 첫 지시가 전달됩니다.", btns: [] }]) && amber(v2), "V2 시작하지 못한 세션은 단추 없는 한 줄로 말한다", v2);
check(v3.picked && !v3.chat.term && eq(v3.chat.bars, [ASK]) && amber(v3.chat), "V3 대화를 보고 있으면 한 줄과 [질문 보기] 하나가 선다", v3);
check(v3.after && v3.after.term && eq(v3.after.bars, []), "V3 [질문 보기] → 터미널이 열리고 줄이 걷힌다", v3.after);
check(amber(v4.other), "V7 다른 세션 id 로 온 말은 무시한다", v4.other);
check(off(v4.busy) && v4.busy.label === "작업 중", "V4 답을 고르면 점이 바로 꺼진다(턴이 돌면 작업 중)", v4.busy);
check(off(v4.stale), "V4 낡은 목록 행이 다시 와도 켜지지 않는다", v4.stale);
check(off(v4.idle) && v4.picked && !v4.chat.term && off(v4.chat), "V4 턴이 끝났어도 꺼진 채이고 대화 보기에도 줄이 없다", { idle: v4.idle, chat: v4.chat });
check(amber(v4.open) && eq(v4.open.bars, [ASK]), "V5 새 물음이 뜨면 다시 켜진다", v4.open);
check(off(v4.shut) && amber(v4.unknown) && eq(v4.unknown.bars, [ASK]), "V6 연결이 끊기면 목록 값으로 돌아간다", { shut: v4.shut, unknown: v4.unknown });
check(/ busy\b/.test(v9.before?.dot || ""), "V9 (전제) 대화 기록이 «도는 중» 이면 액자의 말이 없는 동안은 작업 중이다", v9.before);
check(amber(v9.open) && eq(v9.open.bars, []), "V9 일하던 중에 물음이 뜨면 점이 주황이다", v9.open);
check(amber(v9.later), "V9 답하지 않고 25초가 지나도 주황이다", v9.later);
check(off(v9.answered) && v9.answered.label === "작업 중", "V9 답을 고르면 작업 중으로 돌아간다", v9.answered);
check(off(v10) && v10.label === "작업 중", "V10 목록이 기다림이 아니라고 하면 액자의 «떴다» 만으로 켜지 않는다", v10);
check(amber(v4.again), "V8 화면을 닫으면 액자의 말을 버린다", v4.again);
check(eq(R.pageErrors, []), "페이지 오류 없음", R.pageErrors);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
