#!/usr/bin/env node
// 대화창 — Esc 는 사람이 보고 있는 세션 하나만, 멈추려고 눌렀을 때만 멈춘다(#6844). 런타임.
//
// 신고(상민님 2026-12-24): «이거 왜 내가 멈춤신호 보내지도 않았는데 클로드코드에 esc 누른것처럼 interupted가 되냐 한 순간에 여러 세션에 그럼»
//  · «이젠 막 /rewind 도 떠있어». 세션 화면은 다른 세션으로 옮겨 가도 떠 있는데, 도는 턴이 있으면 어디서 누른 Esc 든 화면마다 멈춤을 보냈다.
//
//  엣지 표(세션은 모두 도는 중):
//   A   보는 세션 1 · 숨은 세션 4(대화 · 대화 · 터미널 · 보낸 말 대기) + Esc → 보는 세션만 /keys 1 · 숨은 세션은 요청 0
//   B   확인 창이 떠 있을 때 Esc                         → 창만 닫힌다 · /keys 0. 한 번 더 누르면 1
//   C   초점이 입력칸에 있는데 공용 창이 떠 있을 때 Esc     → 창만 닫힌다 · /keys 0
//   D   팝오버가 떠 있을 때 Esc                           → 팝오버만 닫힌다 · /keys 0
//   E   툴팁만 떠 있을 때 Esc                             → /keys 1 (툴팁은 사람이 닫으려던 것이 아니다)
//   F1  대화창 밖의 글칸에서 Esc                          → /keys 0
//   F2  대화창 밖의 단추(사이드바 줄 등)에 초점 + Esc       → /keys 1
//   G   누르고 있어 반복된 Esc                            → /keys 1
//   H   앞 멈춤의 답이 오기 전에 다시 누른 Esc              → 그것도 보낸다(그새 보낸 새 말을 멈추려는 것일 수 있다. 겹친 것은 서버가 한 번만 누른다)
//   I   한글 조합 중의 Esc                               → /keys 0
//   J   보이는 대화창 둘                                  → 하나만. 손댄 쪽이 있으면 그쪽
//   K   터미널로 보는 중 + 문서에서 Esc                    → /keys 0 (터미널 안에서 누른 Esc 는 터미널로 간다)
//   L   멈춤 단추                                        → /keys 1
//   M   요청에 무엇으로 눌렀는지가 실린다(서버 기록용)
//   N   숨은 탭의 화면이 같은 Esc 로 제 줄을 접는다          → /keys 1 (사람 눈에는 아무것도 닫히지 않았다)
//   O   창이 스스로 숨는다(hidden)                       → 창만 닫힌다 · /keys 0
//   P   숨은 탭의 검토 대기 화면                          → 고른 것이 있어도 Esc 는 세션을 멈추고, 글자 키로 승인하지 않는다
//   Q   Esc 로 닫히지 않는 것이 화면을 다 덮었다(가입 안내)   → /keys 0. 일부만 덮었거나 누를 수 없는 층이면 1
//
//  가짜는 서버(fetch)뿐이다. 세션 화면 · 창 · 팝오버 · 툴팁은 실제 모듈을 싣는다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없으면 조용히 건너뛴다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — Esc 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "40-v2.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const js = buildSync({
  stdin: { contents: `export { mountSessionChat } from './web/session-chat.ts'; export { confirmDialog, overlay } from './web/ui-primitives.ts';
    export { anchoredPopover } from './web/lib/overlay.ts'; export { mountTips } from './web/v2/tip.ts'; export { reviewQueuePanel } from './web/review.ts';`, resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const line = (o) => JSON.stringify(o) + "\n", now = new Date().toISOString();
  //  끝나지 않은 턴 — 도구를 부른 채다.
  const LOG = line({ type: "user", uuid: "u1", timestamp: now, message: { role: "user", content: "이 일을 해 줘" } })
    + line({ type: "assistant", uuid: "a1", timestamp: now, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } });
  let posts = [], replyMs = 0;
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), m = /\/sessions\/([^/]+)\/(.+)$/.exec(u.pathname), sid = m ? decodeURIComponent(m[1]) : "";
    if (init && init.method === "POST") {
      posts.push([sid, m ? m[2] : u.pathname, JSON.parse(String(init.body || "{}"))]);
      if (m && m[2] === "outbox/cancel") return J({ ok: true, cancelled: [{ id: 7, text: "대기 중인 말", typed: true }] });
      if (replyMs) await sleep(replyMs);
      return J({ ok: true });
    }
    if (m && m[2] === "transcript") {
      const from = Math.min(Number(u.searchParams.get("from")) || 0, LOG.length);
      return new Response(LOG.slice(from), { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(LOG.length), "X-Log-From": String(from), "X-Log-To": String(LOG.length), "X-Session-Uuid": "uuid-" + sid, "X-Harness": "claude" } });
    }
    if (u.searchParams.get("lifecycle") === "pending") return J({ entries: [{ name: "k1", title: "대기 지식", updated_at: now }] });
    if (m && m[2] === "outbox") return J({ items: sid === "hid-queued" ? [{ id: 7, text: "대기 중인 말", status: "sending" }] : [] });
    return J({});
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const tab = (id, o = {}) => {
    const box = document.createElement("div");
    box.style.cssText = "position:relative;width:900px;height:420px;background:#fff"; box.hidden = !!o.hidden;
    document.body.append(box);
    SC.mountSessionChat(box, { id, label: id, live: true, alive: true, node: null, owned: true, stateKey: "working", stateLabel: "", projectId: 1, projectName: "p",
      raw: { id, harness: "claude", chat: { read: true, answer: true }, chatMode: "tmux", runtimeMode: "terminal", working: true, agentState: "busy", claudeSessionId: "uuid-" + id } },
      { terminalSrc: () => (o.term ? "about:blank" : null), firstPrompt: o.queued || null, isVisible: () => !box.hidden, onResumed: () => {} });
    return box;
  };
  const input = (box) => box.querySelector("textarea.livc-input");
  const press = (at, more) => (at || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...(more || {}) }));
  const put = (text) => { const d = document.createElement("div"); d.textContent = text; document.body.append(d); return d; };
  /** 그 동작을 하고 나간 요청 — [세션, 길] 만. */
  const sent = async (act, wait = 400) => { posts = []; await act(); await sleep(wait); return posts.map((p) => p[0] + " " + p[1]); };
  const noFocus = () => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); };
  try {
    const see = tab("see");
    for (const [id, o] of [["hid-1", {}], ["hid-2", {}], ["hid-term", { term: true }], ["hid-queued", { queued: "대기 중인 말" }]]) tab(id, { hidden: true, ...o });
    await sleep(2500);
    R.wired = [...document.querySelectorAll(".livc-wrap")].filter((w) => w.querySelector(".tui-esc:not([hidden]), .livc-stop:not([hidden])")).length;
    noFocus();
    R.a = await sent(() => press());
    R.by = posts.filter((p) => p[1] === "keys").map((p) => p[2]);

    let answer = "아직";
    void SC.confirmDialog({ title: "지울까요?" }).then((v) => { answer = v; });
    await sleep(50);
    R.bOpen = !!document.querySelector(".ov-confirm-back");
    R.b = await sent(() => press(document.activeElement));
    R.bAnswer = answer;
    noFocus();
    R.bAgain = await sent(() => press());

    input(see).focus();
    SC.overlay("공용 창", document.createElement("p"));
    input(see).focus();
    R.cOpen = !!document.querySelector(".ov-back");
    R.c = await sent(() => press(input(see)));
    R.cLeft = !!document.querySelector(".ov-back:not(.ov-confirm-back):not([data-closing]):not(.ov-out)");

    const btn = document.createElement("button"); btn.textContent = "단추"; document.body.append(btn); btn.focus();
    const pop = document.createElement("div"); pop.id = "pop-body"; pop.textContent = "팝오버";
    SC.anchoredPopover(btn, pop);
    await sleep(50);
    R.dOpen = !!document.getElementById("pop-body");
    R.d = await sent(() => press(btn));
    R.dLeft = !!document.getElementById("pop-body");

    SC.mountTips();
    const tipped = document.createElement("button"); tipped.title = "이름 — 설명"; tipped.textContent = "툴팁";
    const bar = document.createElement("div"); bar.className = "v2-topbar"; bar.append(tipped); document.body.append(bar);
    noFocus(); tipped.focus(); await sleep(700);
    R.eOpen = !!document.querySelector('[role="tooltip"][data-open]');
    R.e = await sent(() => press(tipped));

    const other = document.createElement("input"); document.body.append(other); other.focus();
    R.f1 = await sent(() => press(other));
    btn.focus();
    R.f2 = await sent(() => press(btn));

    noFocus();
    R.g = await sent(async () => { press(); for (let i = 0; i < 5; i++) { await sleep(120); press(null, { repeat: true }); } });
    replyMs = 900;
    R.h = await sent(async () => { press(); await sleep(300); press(); }, 1500);
    replyMs = 0;
    R.i = await sent(() => press(input(see), { isComposing: true }));

    noFocus();
    const runs = put("펼친 줄"); runs.hidden = true;
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") { runs.replaceChildren(); runs.className = "folded"; } });
    R.n = await sent(() => press());
    R.nFolded = !runs.textContent;
    const self = put("스스로 숨는 창");
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !self.hidden) { self.hidden = true; self.replaceChildren(); } });
    R.o = await sent(() => press());
    R.oHid = self.hidden;

    const rev = put("");
    await SC.reviewQueuePanel(rev);
    const letter = (k) => press(null, { key: k });
    letter("x"); R.pRow = rev.querySelectorAll(".rq-row").length; const picked = () => rev.querySelectorAll(".rq-chk:checked").length;
    R.pPicked = picked();
    rev.hidden = true;
    R.p = await sent(() => press());
    R.pKept = picked();
    R.pLetter = await sent(() => letter("a"));
    rev.hidden = false;
    R.pShown = await sent(() => letter("a"));
    rev.remove();

    const cover = put("가입 안내"), at = "position:fixed;z-index:9999;background:#fff;"; noFocus();
    cover.style.cssText = at + "inset:0";
    R.q = await sent(() => press());
    cover.style.cssText = at + "inset:0;pointer-events:none";
    R.qThru = await sent(() => press());
    cover.style.cssText = at + "left:300px;top:100px;width:300px;height:200px";
    R.qPart = await sent(() => press());
    cover.remove();

    const see2 = tab("see-2");
    await sleep(2500); noFocus();
    R.j0 = await sent(() => press());
    input(see2).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    R.j2 = await sent(() => press());
    input(see).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    R.j1 = await sent(() => press());

    see2.hidden = true;
    const stopBtn = see.querySelector(".tui-esc:not([hidden])") || see.querySelector(".livc-stop");
    R.l = await sent(() => stopBtn.click());
    R.lBy = posts.filter((p) => p[1] === "keys").map((p) => p[2]);

    see.hidden = true;
    const term = tab("see-term", { term: true });
    await sleep(2500); noFocus();
    R.kTerm = !!term.querySelector("iframe.sc-term-frame") && !input(term)?.getClientRects().length;
    R.k = await sent(() => press());
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}[hidden]{display:none!important}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${js.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-esc-visible-", virtualTimeBudget: 60000, args: ["--window-size=1200,1600"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
const is = (got, want, n) => check(JSON.stringify(got) === JSON.stringify(want), n, got);
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const ONE = ["see keys"];
is(R.wired, 5, "배선 — 다섯 세션이 모두 도는 중이다");
is(R.a, ONE, "★ A 보는 세션만 멈춘다. 숨은 세션 넷에는 아무 요청도 안 나간다");
check(R.bOpen && R.bAnswer === false, "배선 — 확인 창이 떴고 Esc 로 닫혔다", { open: R.bOpen, answer: R.bAnswer });
is(R.b, [], "★ B 확인 창을 닫은 Esc 는 세션을 멈추지 않는다");
is(R.bAgain, ONE, "B 창이 닫힌 뒤 다시 누른 Esc 는 멈춘다");
check(R.cOpen && !R.cLeft, "배선 — 공용 창이 떴고 Esc 로 닫혔다", { open: R.cOpen, left: R.cLeft });
is(R.c, [], "★ C 초점이 입력칸에 있어도 창을 닫은 Esc 는 세션을 멈추지 않는다");
check(R.dOpen && !R.dLeft, "배선 — 팝오버가 떴고 Esc 로 닫혔다", { open: R.dOpen, left: R.dLeft });
is(R.d, [], "★ D 팝오버를 닫은 Esc 는 세션을 멈추지 않는다");
check(R.eOpen, "배선 — 툴팁이 떠 있다", R.eOpen);
is(R.e, ONE, "E 툴팁만 떠 있으면 Esc 는 멈춘다");
is(R.f1, [], "F1 대화창 밖의 글칸에서 누른 Esc 는 세션을 멈추지 않는다");
is(R.f2, ONE, "F2 대화창 밖의 단추에 초점이 있어도 Esc 는 보는 세션을 멈춘다");
is(R.g, ONE, "★ G 누르고 있어 반복된 Esc 는 한 번이다");
is(R.h, [...ONE, ...ONE], "★ H 앞 멈춤의 답을 기다리는 동안 누른 Esc 를 버리지 않는다");
is(R.i, [], "I 한글 조합을 물리는 Esc 는 세션을 멈추지 않는다");
check((R.j0 || []).length === 1, "J 보이는 대화창이 둘이어도 Esc 한 번에 하나만 멈춘다", R.j0);
is(R.j2, ["see-2 keys"], "J 마지막에 손댄 쪽이 멈춘다(둘째)");
is(R.j1, ONE, "J 마지막에 손댄 쪽이 멈춘다(첫째)");
is(R.l, ONE, "L 멈춤 단추는 그 세션을 멈춘다");
check(R.kTerm, "배선 — 터미널로 보고 있다", R.kTerm);
is(R.k, [], "K 터미널로 보는 동안 문서에서 누른 Esc 는 세션을 멈추지 않는다");
check(R.nFolded, "배선 — 숨은 화면이 같은 Esc 로 바뀌었다", R.nFolded);
is(R.n, ONE, "★ N 숨은 탭의 화면이 바뀌었을 뿐이면 Esc 는 멈춘다");
check(R.oHid, "배선 — 창이 스스로 숨었다", R.oHid);
is(R.o, [], "★ O 스스로 숨는 창을 닫은 Esc 는 세션을 멈추지 않는다");
check(R.pRow === 1 && R.pPicked === 1, "배선 — 검토 대기 한 줄을 골랐다", { row: R.pRow, picked: R.pPicked });
is(R.p, ONE, "★ P 숨은 탭의 검토 화면에 고른 것이 있어도 Esc 는 보는 세션을 멈춘다");
check(R.pKept === 1, "P 숨은 화면의 고른 것은 그대로다", R.pKept);
is(R.pLetter, [], "★ P 다른 탭에서 친 글자가 숨은 검토 화면의 항목을 승인하지 않는다");
is(R.pShown, [" /api/ui/knowledge/k1/lifecycle"], "배선 — 보이는 검토 화면에서는 그 글자가 승인한다");
is(R.q, [], "★ Q Esc 로 닫히지 않는 것이 화면을 다 덮고 있으면 뒤의 세션을 멈추지 않는다");
is(R.qThru, ONE, "Q 누를 수 없는 층이 덮은 것은 가린 것으로 보지 않는다");
is(R.qPart, ONE, "Q 일부만 덮은 것은 가린 것으로 보지 않는다");
is(R.by, [{ action: "interrupt", by: "esc-synthetic:body" }], "M Esc 로 보낸 멈춤에는 어디서 눌렸는지가 실린다");
is(R.lBy, [{ action: "interrupt", by: "button" }], "M 단추로 보낸 멈춤은 단추라고 실린다");
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
