#!/usr/bin/env node
// 대화창 — 라이블리가 넣은 확인 글(«[라이블리 자동 확인] …»)은 사람 말풍선이 아니다(#6174 후속). 런타임.
//
//  오래 안 본 세션에 라이블리가 넣는 확인 글(서버 sessions/session-stop-rule.ts STALE_REMINDER_TEXT)이 세션 주인의 말풍선으로 섰다 —
//  사람이 하지 않은 말이 그 사람의 말로 보였다. 사양: 그 글은 구분선(펴면 글 전문)으로 서고, AI 의 답은 그 아래 말풍선 없는 턴에 선다.
//  통째로 숨기지 않는다 — 답만 덩그러니 서면 AI 가 왜 그 말을 했는지 알 수 없다. 머리말로 시작할 때만 그렇다(사람이 그 낱말을 쓴 말은 말풍선).
//
//  엣지 표:
//   K1  터미널 문법 · 첫 창(새 줄 길 — applyLine → applySay)          → 구분선 1 · 말풍선 아님 · 글 전문은 펴면 · 순서 앞 답 < 구분선 < 그 답 < 다음 사람 말
//   K2  대화 화면 문법(desktop look) · 같은 기록                       → 같다
//   K3  기록이 창(1.5MB)보다 길어 확인 글이 앞 창에 있다(지난 창 길 — loadOlder 묶음) → 같다
//   K4  사람이 그 낱말을 글 중간에 쓴 말                                → 말풍선 · 구분선 없음
//   W   페이지 예외 없음
//
//  가짜는 «서버»(기록)뿐이다 — 줄 경계 창 맞춤(src/terminal/harness-io/window.ts)을 그대로 흉내 낸다. 세션 화면은 실제 모듈(web/session-chat.ts)을 싣는다.
//  fail-first: `SRC_ROOT=<옛 트리>`(web/ · public/styles 가 있는 곳)로 옛 코드를 물리면 K1 · K2 · K3 가 빨갛다. 크롬이 없는 면에서는 조용히 건너뛴다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 확인 글 표시 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "40-v2.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

//  서버가 실제로 넣는 글 — 시험이 글을 따로 지어내면 머리말이 바뀌어도 초록이다. 빌드된 서버 모듈에서 읽는다(없으면 소스의 리터럴).
let REMINDER = null;
try { REMINDER = (await import(path.resolve(import.meta.dirname, "../dist/sessions/session-stop-rule.js"))).STALE_REMINDER_TEXT; } catch { /* 빌드 전 */ }
if (typeof REMINDER !== "string" || !REMINDER) { console.error("FAIL  서버의 확인 글(dist/sessions/session-stop-rule.js STALE_REMINDER_TEXT)을 못 읽었다 — npm run build 먼저"); process.exit(1); }

async function PAGE_MAIN(REMINDER) {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const line = (o) => JSON.stringify(o) + "\n";
  const T = (m) => `2026-12-13T05:${m}Z`;
  const user = (ts, text) => line({ type: "user", timestamp: ts, message: { role: "user", content: text } });
  const said = (ts, text) => line({ type: "assistant", timestamp: ts, message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }] } });
  const end = (ts) => line({ type: "system", subtype: "turn_duration", timestamp: ts, durationMs: 5000 });
  const ANSWER = "띄워 둔 작업 없음 — 확인 끝";
  const HEAD = user(T("40:00"), "배포 상태 알려 줘") + said(T("40:05"), "배포는 끝났습니다") + end(T("40:05"))
    + user(T("41:00"), REMINDER) + said(T("41:05"), ANSWER) + end(T("41:05"))
    + user(T("42:00"), "그럼 다음 일 하자");
  //  화면이 모르는 종류의 줄은 그리지 않는다(applyLine · 지난 창 묶음 모두 건너뛴다) — 바이트만 차지하는 덧줄로 쓴다.
  const TAIL = line({ type: "x-tail-pad", pad: "y".repeat(4000) }) + said(T("42:05"), "다음 일을 시작합니다") + end(T("42:05"));
  //  K3 — 확인 글이 앞 창에 있게. W = 대화창의 창 크기(web/session-chat.ts WINDOW — 바뀌면 아래 «배선 — K3» 가 빨개진다).
  //   덧줄 PAD 를 HEAD 와 합쳐 정확히 W 가 되게 하면: 첫 창(꼬리 W)의 시작이 PAD 안(TAIL 길이 > HEAD 길이)이라 줄 경계로 밀려 TAIL 만
  //   담고, 앞 창 하나([0, W))가 HEAD + PAD 를 통째로 가져온다 — 한 번에 머리까지 닿는다(넓혀 다시 읽기를 기다리지 않는다).
  const W = 1_500_000;
  const PAD = line({ type: "x-pad", pad: "x".repeat(W - HEAD.length - line({ type: "x-pad", pad: "" }).length) });
  if (HEAD.length + PAD.length !== W || TAIL.length <= HEAD.length) throw new Error(`K3 기록 모양이 틀렸다(HEAD ${HEAD.length} · PAD ${PAD.length} · TAIL ${TAIL.length})`);
  const MENTION = user(T("40:00"), "아까 온 [라이블리 자동 확인] 글은 뭐야?") + said(T("40:05"), "라이블리가 보낸 확인 글이에요") + end(T("40:05"));
  const LOGS = { "box-k1": HEAD + TAIL, "box-k2": HEAD + TAIL, "box-k3": HEAD + PAD + TAIL, "box-k4": MENTION };
  const reqs = {};
  //  줄 경계 창 — src/terminal/harness-io/window.ts readAlignedWindow 와 같은 규칙(바이트 대신 글자 칸).
  const aligned = (LOG, start, end, extendEnd) => {
    const size = LOG.length;
    start = Math.max(0, Math.min(start, size)); end = Math.max(start, Math.min(end, size));
    if (end <= start) return { from: start, to: start, text: "" };
    let s = start;
    if (s > 0 && LOG[s - 1] !== "\n") { const nl = LOG.indexOf("\n", s); if (nl < 0) return { from: start, to: start, text: "" }; s = nl + 1; }
    if (s >= end) return { from: Math.min(s, end), to: Math.min(s, end), text: "" };
    let e = end;
    if (extendEnd && e < size && LOG[e - 1] !== "\n") { const nl = LOG.indexOf("\n", e); e = nl < 0 ? size : nl + 1; }
    if (LOG[e - 1] !== "\n") { const last = LOG.lastIndexOf("\n", e - 1); if (last < s) return { from: s, to: s, text: "" }; e = last + 1; }
    return { from: s, to: e, text: LOG.slice(s, e) };
  };
  window.fetch = async (url) => {
    const u = new URL(String(url), location.href);
    const m = /\/api\/ui\/terminal\/sessions\/([^/]+)\/(transcript|outbox)$/.exec(u.pathname);
    if (!m) return J({ error: "no" }, 404);
    const sid = decodeURIComponent(m[1]);
    if (m[2] === "outbox") return J({ items: [] });
    const LOG = LOGS[sid];
    if (LOG == null) return J({ error: "대화 기록 파일을 찾지 못했습니다" }, 404);
    const q = u.searchParams;
    (reqs[sid] = reqs[sid] || []).push(q.toString().slice(0, 60));
    const w = q.has("tail") ? aligned(LOG, LOG.length - Number(q.get("tail")), LOG.length, false)
      : q.has("to") ? aligned(LOG, Number(q.get("from")) || 0, Number(q.get("to")), true)
      : aligned(LOG, Number(q.get("from")) || 0, LOG.length, false);
    return new Response(w.text, { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(LOG.length), "X-Log-From": String(w.from), "X-Log-To": String(w.to), "X-Session-Uuid": "uuid-" + sid } });
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const now = Math.floor(Date.now() / 1000);
  const row = (id) => ({ id, label: "배포 확인", live: true, alive: false, node: null, owned: true, stateKey: "restorable", stateLabel: "중단됨", projectId: null, projectName: "",
    raw: { harness: "claude", chatMode: "tmux", runtimeMode: "terminal", chat: { read: true, answer: true }, claudeSessionId: "uuid-" + id,
      agentState: "offline", working: false, lastActive: now - 30, restorable: true } });
  const mount = (id, opts) => {
    const box = document.createElement("div");
    box.style.cssText = "position:relative;width:900px;height:500px;display:flex;flex-direction:column;background:#fff";
    document.body.append(box);
    SC.mountSessionChat(box, row(id), { terminalSrc: () => null, onResumed: () => {}, ...(opts || {}) });
    return box;
  };
  const probe = (box) => {
    const divs = [...box.querySelectorAll(".livc-divider")].filter((d) => (d.querySelector("summary") || d).textContent.includes("라이블리 자동 확인"));
    const txt = box.innerText;
    return {
      divs: divs.length,
      body: divs[0] ? (divs[0].querySelector(".livc-divider-body") || { textContent: null }).textContent : null,
      bubbles: [...box.querySelectorAll(".livc-ask-text")].map((e) => e.textContent.trim()),
      leak: txt.includes("오랫동안 아무도 보지 않았습니다"),   // 접힌 글 전문은 화면 글(innerText)에 없어야 한다 — 펴야 보인다
      order: [txt.indexOf("배포는 끝났습니다"), txt.indexOf("라이블리 자동 확인"), txt.indexOf(ANSWER), txt.indexOf("그럼 다음 일 하자"), txt.indexOf("다음 일을 시작합니다")],
      tui: !!box.querySelector(".livc-tui"),
    };
  };
  try {
    const k1 = mount("box-k1");
    const k2 = mount("box-k2", { chatHome: true });
    const k3 = mount("box-k3");
    const k4 = mount("box-k4");
    //  다 그려질 때까지(앞 창이 붙는 것은 관찰자가 알린 뒤다) — 상한 안에서 기다린다. 다 그려진 뒤에도 잠깐 더 둬 늦게 오는 줄이 없게.
    const drawn = () => [k1, k2, k3].every((b) => b.innerText.includes("다음 일을 시작합니다") && b.innerText.includes("배포는 끝났습니다"))
      && k4.innerText.includes("라이블리가 보낸 확인 글이에요");
    for (let i = 0; i < 150 && !drawn(); i++) await sleep(100);
    await sleep(500);
    R.k1 = probe(k1); R.k2 = probe(k2); R.k3 = probe(k3); R.k4 = probe(k4);
    R.reqs = reqs;
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})(${JSON.stringify(REMINDER).replace(/</g, "\\u003c")}).catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-auto-check-", virtualTimeBudget: 30000, args: ["--window-size=1200,2400"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const HUMANS = ["배포 상태 알려 줘", "그럼 다음 일 하자"];
//  구분선 하나 · 펴면 서버의 글 전문 · 말풍선은 사람 말 둘뿐 · 접힌 글이 화면 글에 새지 않음 · 순서(앞 답 < 구분선 < 그 답 < 다음 사람 말 < 그 답)
const shown = (k) => !!k && k.divs === 1 && k.body === REMINDER && JSON.stringify(k.bubbles) === JSON.stringify(HUMANS) && !k.leak
  && k.order.every((i) => i >= 0) && k.order.every((i, j) => j === 0 || k.order[j - 1] < i);
check(R.k1 && R.k1.tui && R.k1.order[0] >= 0 && R.k1.order[4] >= 0, "배선 — 터미널 문법 화면이 기록의 답을 그렸다", R.k1);
check(R.k3 && JSON.stringify((R.reqs["box-k3"] || []).slice(0, 2)) === JSON.stringify(["tail=1500000", "from=0&to=1500000"]), "배선 — K3 는 꼬리 창(TAIL 만) 뒤에 앞 창 하나(from=0&to=W)로 머리까지 읽었다", R.reqs && R.reqs["box-k3"]);
check(shown(R.k1), "K1 터미널 문법 · 첫 창 — 확인 글은 구분선(펴면 전문) · 말풍선 아님 · 그 답은 구분선 아래", R.k1);
check(R.k2 && !R.k2.tui && shown(R.k2), "K2 대화 화면 문법 — 같다", R.k2);
check(shown(R.k3), "K3 앞 창으로 읽힌 확인 글 — 같다", R.k3);
check(R.k4 && R.k4.divs === 0 && JSON.stringify(R.k4.bubbles) === JSON.stringify(["아까 온 [라이블리 자동 확인] 글은 뭐야?"]), "K4 사람이 그 낱말을 글 중간에 쓴 말은 말풍선 · 구분선 없음", R.k4);
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
