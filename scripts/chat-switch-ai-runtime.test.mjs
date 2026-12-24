#!/usr/bin/env node
// 대화창 — 같은 세션 안에서 AI 를 바꾸면(#6520) 앞 대화가 **한 번만** 보인다. 런타임.
//
// 실측(QA 2026-12-25): 상단에서 Claude 를 Codex 로 바꾸고 새 AI 가 열리기를 기다리는 동안, 화면이 새 기록을 «맥락 압축» 으로 읽어 옛 대화 밑에
//  이어 붙였다. 새 AI 의 기록에는 앞 대화가 통째로 옮겨져 있어 같은 질문이 두 번 섰고 곁칸도 «질문 2» 가 됐다. 다시 열기가 늦거나 실패하면
//  그 화면이 그대로 남았다.
//
//  엣지 표:
//   S1  박스 기록 · AI 가 바뀌고 새 기록에 앞 대화가 있다        → 대화와 발자취 모두 한 번 · 새 기록에만 있는 답도 보인다
//   S2  박스 기록 · AI 는 그대로, 대화 id 만 바뀐다(맥락 압축)    → 종전대로 옛 대화를 두고 새 기록을 이어 붙인다
//   S3  중앙 기록(멤버 PC 세션) · 행이 새 대화 id 를 실어 온다     → 대화와 발자취 모두 한 번
//   S4  바꾼 뒤 새 기록이 더 자란다                              → 자란 줄만 더해진다
//
//  가짜는 «서버»(기록 · 큐 · 중앙 기록)뿐이다. 세션 화면은 실제 모듈(web/session-chat.ts)을 싣는다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없는 면에서는 조용히 건너뛴다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — AI 전환 대화창 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "40-v2.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const line = (o) => JSON.stringify(o) + "\n";
  const T = (m) => `2026-12-24T05:${m}Z`;
  //  Claude 줄에는 uuid 가 있고 Codex 를 옮긴 줄에는 없다(서버의 두 변환기와 같다) — 같은 말이라도 열쇠가 다르다.
  const user = (ts, text, uuid) => line({ type: "user", timestamp: ts, message: { role: "user", content: text }, ...(uuid ? { uuid } : {}) });
  const said = (ts, text, uuid) => line({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text }] }, ...(uuid ? { uuid } : {}) });
  const end = (ts) => line({ type: "system", subtype: "turn_duration", timestamp: ts, durationMs: 5000 });
  const CLAUDE = user(T("40:00"), "암호는 보라 고래야", "u1") + said(T("40:05"), "기억했어요", "a1") + end(T("40:05"));
  const CODEX = user(T("40:00"), "암호는 보라 고래야") + said(T("40:05"), "기억했어요") + end(T("40:05"));
  const MORE = user(T("50:00"), "암호가 뭐였지") + said(T("50:05"), "보라 고래예요") + end(T("50:05"));
  const COMPACTED = user(T("50:00"), "압축 뒤의 질문", "u2") + said(T("50:05"), "압축 뒤의 답", "a2") + end(T("50:05"));
  const BOX = {}, CENTRAL = {};      // id → { log, uuid, harness }
  const serve = (f, u) => {
    const n = f.log.length, from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, n) : 0;
    return new Response(f.log.slice(from), { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(n), "X-Log-From": String(from), "X-Log-To": String(n), "X-Session-Uuid": f.uuid, "X-Harness": f.harness } });
  };
  window.fetch = async (url) => {
    const u = new URL(String(url), location.href);
    const lg = /\/api\/ui\/v6\/sessions\/([^/]+)\/log$/.exec(u.pathname);
    if (lg) { const f = CENTRAL[decodeURIComponent(lg[1])]; return f ? serve(f, u) : J({ error: "아직 중앙 기록이 없습니다" }, 404); }
    const m = /\/api\/ui\/terminal\/sessions\/([^/]+)\/(transcript|outbox)$/.exec(u.pathname);
    if (!m) return J({ error: "no" }, 404);
    if (m[2] === "outbox") return J({ items: [] });
    const f = BOX[decodeURIComponent(m[1])];
    return f ? serve(f, u) : J({ error: "node", node: "pc" }, 409);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const now = Math.floor(Date.now() / 1000);
  const row = (id, raw, node) => ({ id, label: "전환 시험", live: true, alive: true, node: node || null, owned: true, stateKey: "idle", stateLabel: "쉬는 중", projectId: null, projectName: "",
    raw: { harness: "claude", chat: { read: true, answer: true }, agentState: "idle", working: false, lastActive: now - 30, restorable: false, ...raw } });
  //  발자취 그릇 — 실제 타임라인처럼 같은 id 는 합친다.
  const trailOf = () => { let m = new Map(); return { add: (it) => { m.set(it.id, it); }, addAll() {}, result() {}, setNote() {}, setMeta() {}, sortByTime() {}, clear: () => { m = new Map(); }, items: () => [...m.values()], root: document.createElement("div") }; };
  const mount = (r) => {
    const box = document.createElement("div");
    box.style.cssText = "position:relative;width:900px;height:500px;display:flex;flex-direction:column;background:#fff";
    document.body.append(box);
    const trail = trailOf();
    return { box, trail, h: SC.mountSessionChat(box, r, { terminalSrc: () => null, onResumed: () => {}, trail }) };
  };
  const count = (box, text) => box.querySelector(".livc-list, .sc-chat, .livc") ? box.innerText.split(text).length - 1 : -1;
  const says = (t, text) => t.items().filter((i) => i.kind === "say" && String(i.full || i.label).includes(text)).length;
  const look = (m) => ({ ask: count(m.box, "암호는 보라 고래야"), reply: count(m.box, "기억했어요"), trail: says(m.trail, "암호는 보라 고래야") });
  try {
    BOX.s1 = { log: CLAUDE, uuid: "c-1", harness: "claude" };
    BOX.s2 = { log: CLAUDE, uuid: "c-2", harness: "claude" };
    CENTRAL["c-3"] = { log: CLAUDE, uuid: "c-3", harness: "claude" };
    const s1 = mount(row("s1", { claudeSessionId: "c-1" }));
    const s2 = mount(row("s2", { claudeSessionId: "c-2" }));
    const s3 = mount(row("s3", { claudeSessionId: "c-3" }, "pc"));
    await sleep(1500);
    R.before = { s1: look(s1), s2: look(s2), s3: look(s3) };
    BOX.s1 = { log: CODEX, uuid: "x-1", harness: "codex" };
    BOX.s2 = { log: COMPACTED, uuid: "c-2b", harness: "claude" };
    CENTRAL["x-3"] = { log: CODEX, uuid: "x-3", harness: "codex" };
    s3.h.update(row("s3", { claudeSessionId: "x-3", harness: "codex" }, "pc"));
    await sleep(12000);
    R.after = { s1: look(s1), s3: look(s3), s2: { ...look(s2), added: count(s2.box, "압축 뒤의 답"), trailNew: says(s2.trail, "압축 뒤의 질문") } };
    BOX.s1 = { log: CODEX + MORE, uuid: "x-1", harness: "codex" };
    await sleep(8000);
    R.grown = { ...look(s1), added: count(s1.box, "보라 고래예요"), trailNew: says(s1.trail, "암호가 뭐였지") };
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-switch-ai-", virtualTimeBudget: 45000, args: ["--window-size=1200,1800"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const once = (x) => !!x && x.ask === 1 && x.reply === 1 && x.trail === 1;
check(R.before && once(R.before.s1) && once(R.before.s2) && once(R.before.s3), "배선 — 세 화면이 바꾸기 전 대화를 한 번씩 그렸다", R.before);
check(R.after && once(R.after.s1), "S1 AI 를 바꿔도 앞 대화와 발자취가 한 번만 선다", R.after && R.after.s1);
check(R.after && once(R.after.s2) && R.after.s2.added === 1 && R.after.s2.trailNew === 1, "S2 같은 AI 의 맥락 압축은 옛 대화를 두고 이어 붙인다", R.after && R.after.s2);
check(R.after && once(R.after.s3), "S3 멤버 PC 세션(중앙 기록)도 한 번만 선다", R.after && R.after.s3);
check(once(R.grown) && R.grown.added === 1 && R.grown.trailNew === 1, "S4 바꾼 뒤 자란 대화는 더해지고 앞 대화는 그대로 한 번", R.grown);
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
