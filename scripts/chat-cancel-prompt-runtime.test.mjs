#!/usr/bin/env node
// 대화창 — 올리는 중 보낸 글이 사라지지 않는다 · 사람이 Esc 로 거둔 말은 들어가지 않는다(#5835). 런타임.
//
// 신고(상민님 2026-11-30):
//  ① «대화창에서 프롬프트 입력하고 파일 드래그앤드랍으로 올린 뒤에 업로드 완료되기 전에 엔터 눌러서 프롬프트 보내면 업로드가 다 된 뒤에
//     보내달라 하면서 프롬프트 써 논 게 사라짐 — 프롬프트 사라지면 안 되지»
//  ② «대화창에서 프롬프트 입력하고 터미널로 넘어가기 전에 esc 로 프롬프트 취소하는 게 잘 안 먹는 것 같고, 터미널로 넘어간 뒤에 esc 눌러서
//     취소하려 하면 다시 자동 send 가 돼서 esc 한 3~4번 눌러야 멈춰 — 사용자가 명시적으로 esc 누르는 경우 프롬프트 안 가게»
//
//  사양(행위): 올리는 중엔 보내지 않되 친 글은 입력칸에 남는다. 사람이 명시로 거둔 말(대화창 Esc·멈춤 · 터미널에서 누른 Esc)은 그 뒤로
//   들어가지 않는다 — 아직 AI 입력칸에 안 닿은 말은 글을 돌려주고, 닿은 말은 Escape 로 끊되 글을 또 돌려주지는 않는다(터미널 입력칸에 있다).
//   터미널의 Esc 는 «이미 친 말» 만 거둔다 — 입력창을 기다리는 말(로그인 화면에서 누른 Esc)을 지우지 않는다.
//
//  엣지 표:
//   U1  파일 올리는 중 + 보내기                         → /prompt 0 · 입력칸에 글 그대로 · 알림
//   U2  올리는 중이 아님 + 보내기                       → /prompt 1 · 입력칸 비움(무회귀)
//   E1  보낸 말이 큐에서 대기 중 + 대화창 Esc           → /outbox/cancel{ids:[그 행]}(typed_only 없음) · 말풍선 걷힘 · 글이 입력칸으로 · Escape 키(/keys) 0
//   E2  이미 AI 입력칸에 닿은 말(typed) + 대화창 Esc    → 취소 + /keys interrupt 1 · 말풍선 걷힘 · 글은 돌려주지 않는다
//   E3  멈춘 세션을 되살리는 중(큐 행이 아직 없다) + Esc → 글이 입력칸으로 · 되살아난 뒤에도 /prompt 0
//   E4  거둘 말이 없음(큐가 이미 내려놓음) + Esc        → /outbox/cancel 0 · 종전대로 /keys interrupt
//   E5  Esc 뒤 입력칸에 그새 쓰던 글이 있음             → 거둔 글 + 줄바꿈 + 쓰던 글(어느 쪽도 잃지 않는다)
//   E6  오래 조용하던 세션(화면이 «도는 중» 아님) + Esc  → 그래도 대기 중인 말을 거둔다
//   E7  그 판에서 대화창 밖의 칸에서 누른 Esc          → 거두지 않는다
//   E8  Esc 를 연달아 누름(첫 답이 오기 전에 또)        → 안 친 말엔 /keys 0 · 글은 한 번만 돌아온다
//   E9  한글 조합 중의 Esc(«도는 중» 아님)             → 거두지 않는다
//   T1  터미널 액자의 Esc 알림 + 배달 중인 말           → /outbox/cancel{ids, typed_only:true} · 말풍선 걷힘 · /keys 0 · 글 돌려주지 않음
//   T2  터미널 액자의 Esc 알림 + 거둘 말 없음           → 요청 0
//   T3  다른 세션 id 의 Esc 알림                        → 요청 0
//   T4  터미널 Esc 인데 서버가 «친 말 없음»(빈 답)      → 말풍선 그대로
//
//  가짜는 «서버»(기록 · 큐 · 복원 · 프롬프트 · 키 · 취소)와 업로드(XHR)뿐이다. 세션 화면은 실제 모듈(web/session-chat.ts)을 싣는다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없는 면에서는 조용히 건너뛴다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 보낸 말 거두기 런타임 검증 미실행"); process.exit(0); }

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
  //  기록의 마지막 줄 시각이 «방금» 이면 보낸 뒤에도 화면이 «도는 중» 으로 남고, 오래됐으면(OLD — 2분 넘게 조용했다) 다음 읽기에서 마감한다.
  const logAt = (ms) => { const at = (d) => new Date(ms + d).toISOString(); return line({ type: "user", timestamp: at(0), message: { role: "user", content: "준비됐어?" } })
    + line({ type: "assistant", timestamp: at(5000), message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "준비됐어요" }] } })
    + line({ type: "system", subtype: "turn_duration", timestamp: at(5000), durationMs: 5000 }); };
  const FRESH = logAt(Date.now() - 20_000), OLD = logAt(Date.now() - 3_600_000);
  //  세션마다: 큐(행 배열) · 취소 답(typed 여부) · 복원을 붙들어 둘 약속.
  const QUEUE = {};        // sid → [{ id, status, text }]
  const TYPED = {};        // sid → 취소 답의 typed
  const CANCEL_NONE = {};  // sid → 취소가 아무것도 못 지운다(서버가 «친 말 없음»)
  const HOLD = {};         // sid → 복원 응답을 붙들어 두는 약속
  const posts = [];        // [세션, 무엇, body]
  let nextId = 100;
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href);
    const method = (init && init.method) || "GET";
    const m = /\/api\/ui\/terminal\/sessions\/([^/]+)\/(transcript|outbox|outbox\/cancel|prompt|restore|keys)$/.exec(u.pathname);
    if (!m) return J({ error: "no" }, 404);
    const sid = decodeURIComponent(m[1]);
    if (m[2] === "outbox" && method === "GET") return J({ items: QUEUE[sid] || [] });
    if (m[2] === "transcript") {
      const LOG = /^box-e6/.test(sid) ? OLD : FRESH;
      const from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, LOG.length) : 0;
      return new Response(LOG.slice(from), { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(LOG.length), "X-Log-From": String(from), "X-Log-To": String(LOG.length), "X-Session-Uuid": "uuid-" + sid } });
    }
    if (method !== "POST") return J({ error: "no" }, 404);
    let body = {};
    try { body = JSON.parse(String((init && init.body) || "{}")); } catch { /* 빈 본문 */ }
    posts.push([sid, m[2], body]);
    if (m[2] === "restore") { if (HOLD[sid]) await HOLD[sid]; return J({ ok: true, resumed: "precise", session: { id: sid, label: "시험" } }); }
    if (m[2] === "keys") return J({ ok: true });
    if (m[2] === "outbox/cancel") {
      if (CANCEL_NONE[sid]) return J({ ok: true, cancelled: [] });
      const ids = Array.isArray(body.ids) ? body.ids : (QUEUE[sid] || []).map((r) => r.id);
      const gone = (QUEUE[sid] || []).filter((r) => ids.includes(r.id));
      QUEUE[sid] = (QUEUE[sid] || []).filter((r) => !ids.includes(r.id));
      return J({ ok: true, cancelled: gone.map((r) => ({ id: r.id, text: r.text, typed: !!TYPED[sid] })) });
    }
    //  prompt — 큐에 넣는다(E4 는 곧바로 내려놓은 것으로: 큐에 안 남긴다).
    const id = nextId++;
    if (!/^box-e4/.test(sid)) (QUEUE[sid] = QUEUE[sid] || []).push({ id, status: TYPED[sid] ? "sending" : "queued", text: String(body.text || ""), last_error: null, created_at: new Date().toISOString() });
    return J({ ok: true, queued: true, outbox_id: id, seq: 1 });
  };
  //  업로드는 끝나지 않는다 — 올리는 중인 상태를 붙든다.
  window.XMLHttpRequest = class {
    constructor() { this.upload = {}; this.status = 0; this.responseText = ""; }
    open() {} setRequestHeader() {} send() {} abort() { if (this.onabort) this.onabort(); if (this.onloadend) this.onloadend(); }
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const now = Math.floor(Date.now() / 1000);
  const row = (id, alive, extra) => ({ id, label: "거두기 시험", live: true, alive, node: null, owned: true, stateKey: alive ? "idle" : "restorable",
    stateLabel: alive ? "쉬는 중" : "중단됨", projectId: null, projectName: "",
    ...(extra || {}),
    raw: { harness: "claude", chatMode: "tmux", runtimeMode: "terminal", chat: { read: true, answer: true }, claudeSessionId: "uuid-" + id,
      agentState: alive ? "idle" : "offline", working: false, lastActive: now - 30, restorable: !alive, ...(alive ? {} : { endNote: { why: "stop", at: now - 5 } }), ...((extra && extra.raw) || {}) } });
  const mount = (id, alive, opts) => {
    const box = document.createElement("div");
    box.style.cssText = "position:relative;width:900px;height:500px;display:flex;flex-direction:column;background:#fff";
    document.body.append(box);
    const h = SC.mountSessionChat(box, row(id, alive), { onResumed: () => {}, ...(opts || {}) });
    return { box, h };
  };
  const unmount = (m) => { try { m.h.destroy && m.h.destroy(); } catch { /* 이미 걷혔다 */ } m.box.remove(); };
  const input = (box) => [...box.querySelectorAll("textarea.livc-input")][0];
  const type = (box, text) => { const ta = input(box); ta.value = text; ta.dispatchEvent(new Event("input", { bubbles: true })); };
  const say = async (box, text, wait = 700) => { type(box, text); input(box).form.requestSubmit(); await sleep(wait); };
  const esc = async (wait = 700) => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await sleep(wait); };
  const of = (id, what) => posts.filter((p) => p[0] === id && p[1] === what);
  //  화면에 그 글이 보이는 횟수(말풍선) — 입력칸의 글(textarea 의 value)은 textContent 에 없다. 터미널 보기라 가려진 대화창도 센다.
  const bubbles = (box, text) => (box.textContent || "").split(text).length - 1;
  //  액자 **안에서** 부모로 보낸다(대화창은 출처·보낸 창을 확인한다).
  const frameSaysEsc = (box, id) => {
    const fr = box.querySelector("iframe.sc-term-frame");
    if (!fr) return false;
    fr.contentWindow.Function("parent.postMessage(" + JSON.stringify({ type: "lively-term-esc", id }) + ", '*')")();
    return true;
  };
  const noTerm = { terminalSrc: () => null };
  const term = { terminalSrc: () => "about:blank" };
  try {
    //  U1 — 파일을 붙여넣어 올리는 중(끝나지 않는다)에 보낸다.
    const u1 = mount("box-u1", true, noTerm);
    await sleep(500);
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEv, "clipboardData", { value: { items: [{ kind: "file", getAsFile: () => new File(["x".repeat(64)], "큰파일.bin") }] } });
    input(u1.box).dispatchEvent(pasteEv);
    await sleep(200);
    R.u1Chip = /큰파일/.test(u1.box.innerText);
    await say(u1.box, "올리는 중에 보낸 글");
    R.u1Prompt = of("box-u1", "prompt").length;
    R.u1Kept = input(u1.box).value;
    R.u1Toast = (document.getElementById("toasts").innerText || "");
    unmount(u1);

    //  U2 — 올리는 중이 아니면 종전대로 나간다.
    const u2 = mount("box-u2", true, noTerm);
    await sleep(500);
    await say(u2.box, "그냥 보낸 글");
    R.u2Prompt = of("box-u2", "prompt").length;
    R.u2Kept = input(u2.box).value;
    unmount(u2);

    //  E1 — 큐에서 대기 중인 말을 Esc 로 거둔다.
    const e1 = mount("box-e1", true, noTerm);
    await sleep(500);
    await say(e1.box, "거둘 말 E1");
    R.e1Drawn = bubbles(e1.box, "거둘 말 E1");
    await esc();
    R.e1Cancel = of("box-e1", "outbox/cancel").map((p) => p[2]);
    R.e1Keys = of("box-e1", "keys").length;
    R.e1Bubbles = bubbles(e1.box, "거둘 말 E1");
    R.e1Back = input(e1.box).value;
    R.e1Queue = (QUEUE["box-e1"] || []).length;
    unmount(e1);

    //  E2 — 이미 AI 입력칸에 닿은 말.
    TYPED["box-e2"] = true;
    const e2 = mount("box-e2", true, noTerm);
    await sleep(500);
    await say(e2.box, "거둘 말 E2");
    await esc();
    R.e2Cancel = of("box-e2", "outbox/cancel").length;
    R.e2Keys = of("box-e2", "keys").map((p) => p[2]);
    R.e2Bubbles = bubbles(e2.box, "거둘 말 E2");
    R.e2Back = input(e2.box).value;
    unmount(e2);

    //  E3 — 멈춘 세션을 되살리는 중에 Esc.
    let release;
    HOLD["box-e3"] = new Promise((z) => { release = z; });
    const e3 = mount("box-e3", false, noTerm);
    await sleep(500);
    await say(e3.box, "거둘 말 E3", 400);
    R.e3Restore = of("box-e3", "restore").length;
    await esc(400);
    R.e3Back = input(e3.box).value;
    R.e3Bubbles = bubbles(e3.box, "거둘 말 E3");
    release();
    await sleep(900);
    R.e3Prompt = of("box-e3", "prompt").length;
    R.e3BackAfter = input(e3.box).value;
    unmount(e3);

    //  E4 — 큐가 이미 내려놓은 말(목록에 없다)엔 거둘 것이 없다 → 종전대로 Escape 키.
    const e4 = mount("box-e4", true, noTerm);
    await sleep(500);
    await say(e4.box, "이미 들어간 말 E4", 900);
    await esc();
    R.e4Cancel = of("box-e4", "outbox/cancel").length;
    R.e4Keys = of("box-e4", "keys").map((p) => p[2]);
    unmount(e4);

    //  E5 — 거둘 때 입력칸에 그새 쓰던 글이 있다.
    const e5 = mount("box-e5", true, noTerm);
    await sleep(500);
    await say(e5.box, "거둘 말 E5");
    type(e5.box, "그새 쓰던 글");
    await esc();
    R.e5Back = input(e5.box).value;
    unmount(e5);

    //  E6 — 오래 조용하던 세션: 보낸 뒤 첫 읽기에서 화면이 «도는 중» 을 내린다. 그래도 Esc 는 대기 중인 말을 거둔다.
    const e6 = mount("box-e6", true, noTerm);
    await sleep(500);
    await say(e6.box, "거둘 말 E6", 4000);
    R.e6Busy = !!e6.box.querySelector(".livc-stop:not([hidden])") && e6.box.querySelector(".livc-stop").getClientRects().length > 0;
    input(e6.box).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await sleep(700);
    R.e6Cancel = of("box-e6", "outbox/cancel").length;
    R.e6Back = input(e6.box).value;
    //  E7 — 같은 판에서 다른 칸(이 대화창 밖의 입력칸)에서 누른 Esc 는 보낸 말을 거두지 않는다.
    await say(e6.box, "남을 말 E7", 4000);
    const other = document.createElement("input"); document.body.append(other); other.focus();
    other.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await sleep(600);
    R.e7Cancel = of("box-e6", "outbox/cancel").length;
    other.remove();
    unmount(e6);

    //  E8 — Esc 를 연달아 누른다(첫 거두기의 답이 오기 전에 또). 아직 안 친 말이다 — Escape 키가 pane 으로 가면 안 된다.
    const e8 = mount("box-e8", true, noTerm);
    await sleep(500);
    await say(e8.box, "거둘 말 E8");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await esc(900);
    R.e8Cancel = of("box-e8", "outbox/cancel").length;
    R.e8Keys = of("box-e8", "keys").length;
    R.e8Back = input(e8.box).value;
    unmount(e8);

    //  E9 — 한글 조합을 물리려 누른 Esc(«도는 중» 이 아닌 판)는 보낸 말을 거두지 않는다.
    const e9 = mount("box-e6-ime", true, noTerm);
    await sleep(500);
    await say(e9.box, "남을 말 E9", 4000);
    input(e9.box).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }));
    await sleep(600);
    R.e9Cancel = of("box-e6-ime", "outbox/cancel").length;
    R.e9Bubbles = bubbles(e9.box, "남을 말 E9");
    unmount(e9);

    //  T1 — 터미널 액자가 Esc 를 알린다(배달 중인 말이 있다).
    TYPED["box-t1"] = true;
    const t1 = mount("box-t1", true, term);
    await sleep(600);
    await say(t1.box, "터미널에서 끊을 말 T1");
    R.t1Drawn = bubbles(t1.box, "터미널에서 끊을 말 T1");
    R.t1Posted = frameSaysEsc(t1.box, "box-t1");
    await sleep(700);
    R.t1Cancel = of("box-t1", "outbox/cancel").map((p) => p[2]);
    R.t1Keys = of("box-t1", "keys").length;
    R.t1Bubbles = bubbles(t1.box, "터미널에서 끊을 말 T1");
    R.t1Back = input(t1.box).value;
    //  T2 — 거둘 말이 없을 때의 Esc 알림.
    const before = posts.length;
    frameSaysEsc(t1.box, "box-t1");
    await sleep(500);
    R.t2New = posts.length - before;
    unmount(t1);

    //  T3 — 다른 세션 id 의 알림.
    TYPED["box-t3"] = true;
    const t3 = mount("box-t3", true, term);
    await sleep(600);
    await say(t3.box, "남을 말 T3");
    frameSaysEsc(t3.box, "box-other");
    await sleep(500);
    R.t3Cancel = of("box-t3", "outbox/cancel").length;
    //  T4 — 같은 세션이지만 서버가 «친 말 없음»: 말풍선은 그대로다.
    CANCEL_NONE["box-t3"] = true;
    frameSaysEsc(t3.box, "box-t3");
    await sleep(600);
    R.t4Cancel = of("box-t3", "outbox/cancel").map((p) => p[2]);
    R.t4Bubbles = bubbles(t3.box, "남을 말 T3");
    unmount(t3);
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-cancel-prompt-", virtualTimeBudget: 60000, args: ["--window-size=1200,1600"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check(R.u1Chip === true, "배선 — 붙여넣은 파일이 올리는 중인 첨부로 섰다", R.u1Chip);
check(R.u1Prompt === 0 && R.u1Kept === "올리는 중에 보낸 글", "★ U1 올리는 중에 보내면 — 보내지 않고 입력칸의 글을 그대로 둔다", { prompt: R.u1Prompt, kept: R.u1Kept });
check(/올리는 중/.test(R.u1Toast || ""), "U1 왜 안 갔는지 알린다", R.u1Toast);
check(R.u2Prompt === 1 && R.u2Kept === "", "U2 올리는 중이 아니면 종전대로 보내고 입력칸을 비운다", { prompt: R.u2Prompt, kept: R.u2Kept });
check(R.e1Drawn >= 1, "배선 — 보낸 말이 대기 말풍선으로 섰다", R.e1Drawn);
check(R.e1Cancel && R.e1Cancel.length === 1 && Array.isArray(R.e1Cancel[0].ids) && R.e1Cancel[0].ids.length === 1 && !R.e1Cancel[0].typed_only && R.e1Queue === 0,
  "★ E1 대화창 Esc — 대기 중인 그 말을 큐에서 거둔다(typed_only 없음)", { cancel: R.e1Cancel, queue: R.e1Queue });
check(R.e1Bubbles === 0 && R.e1Back === "거둘 말 E1", "E1 말풍선을 걷고 글을 입력칸에 돌려준다", { bubbles: R.e1Bubbles, back: R.e1Back });
check(R.e1Keys === 0, "E1 아직 안 친 말엔 Escape 키를 보내지 않는다(뜨는 중인 하네스의 창이 닫힌다)", R.e1Keys);
check(R.e2Cancel === 1 && eq(R.e2Keys, [{ action: "interrupt" }]), "★ E2 이미 AI 입력칸에 닿은 말 — 거두고 Escape 도 보낸다", { cancel: R.e2Cancel, keys: R.e2Keys });
check(R.e2Bubbles === 0 && R.e2Back === "", "E2 말풍선을 걷고, 글은 돌려주지 않는다(터미널 입력칸에 있다)", { bubbles: R.e2Bubbles, back: R.e2Back });
check(R.e3Restore === 1, "배선 — 멈춘 세션에 말을 걸어 되살리는 중이다", R.e3Restore);
check(R.e3Back === "거둘 말 E3" && R.e3Bubbles === 0, "★ E3 되살리는 중 Esc — 말풍선을 걷고 글을 곧바로 입력칸에 돌려준다", { back: R.e3Back, bubbles: R.e3Bubbles });
check(R.e3Prompt === 0 && R.e3BackAfter === "거둘 말 E3", "★ E3 되살아난 뒤에도 그 말은 넣지 않는다", { prompt: R.e3Prompt, back: R.e3BackAfter });
check(R.e4Cancel === 0 && eq(R.e4Keys, [{ action: "interrupt" }]), "E4 거둘 말이 없으면 종전대로 Escape 키(멈춤)만 보낸다", { cancel: R.e4Cancel, keys: R.e4Keys });
check(R.e6Cancel === 1 && R.e6Back === "거둘 말 E6", "★ E6 화면이 «도는 중» 이 아니어도(오래 조용하던 세션) Esc 는 대기 중인 말을 거둔다", { cancel: R.e6Cancel, back: R.e6Back, busy: R.e6Busy });
check(R.e7Cancel === 1, "E7 그 판에서 대화창 밖의 칸에서 누른 Esc 는 보낸 말을 거두지 않는다", R.e7Cancel);
check(R.e8Cancel >= 1 && R.e8Keys === 0 && R.e8Back === "거둘 말 E8", "★ E8 Esc 를 연달아 눌러도 — 안 친 말엔 Escape 키가 가지 않고 글은 한 번만 돌아온다", { cancel: R.e8Cancel, keys: R.e8Keys, back: R.e8Back });
check(R.e9Cancel === 0 && R.e9Bubbles >= 1, "E9 한글 조합을 물리는 Esc 는 보낸 말을 거두지 않는다", { cancel: R.e9Cancel, bubbles: R.e9Bubbles });
check(R.e5Back === "거둘 말 E5\n그새 쓰던 글", "E5 그새 쓰던 글이 있으면 거둔 글을 그 앞에 둔다(어느 쪽도 잃지 않는다)", R.e5Back);
check(R.t1Posted === true && R.t1Drawn >= 1, "배선 — 터미널 액자가 붙었고 그 안에서 Esc 를 알렸다 · 보낸 말이 말풍선으로 서 있었다", { posted: R.t1Posted, drawn: R.t1Drawn });
check(R.t1Cancel && R.t1Cancel.length === 1 && R.t1Cancel[0].typed_only === true && Array.isArray(R.t1Cancel[0].ids) && R.t1Cancel[0].ids.length === 1,
  "★ T1 터미널에서 누른 Esc — 배달 중인 말을 «친 것만» 거둔다", R.t1Cancel);
check(R.t1Bubbles === 0 && R.t1Keys === 0 && R.t1Back === "", "T1 말풍선을 걷는다 · Escape 키를 또 보내지 않는다 · 글은 돌려주지 않는다", { bubbles: R.t1Bubbles, keys: R.t1Keys, back: R.t1Back });
check(R.t2New === 0, "T2 거둘 말이 없으면 Esc 알림에 아무 요청도 안 나간다", R.t2New);
check(R.t3Cancel === 0, "T3 다른 세션의 Esc 알림은 넘긴다", R.t3Cancel);
check(R.t4Cancel && R.t4Cancel.length === 1 && R.t4Bubbles >= 1, "T4 서버가 «친 말 없음» 이면 말풍선은 그대로다(입력창을 기다리는 말은 터미널 Esc 로 지우지 않는다)", { cancel: R.t4Cancel, bubbles: R.t4Bubbles });
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
