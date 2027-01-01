// #6999 — 로그인이 끊겨 AI 가 꺼졌을 때 세션 화면 맨 위에 서는 카드(web/session-login-bar.ts). 세션 화면(web/session-chat.ts)을 통째로 띄워 잰다.
//
//  규칙 표(장면 × 기대):
//   C1  AI 가 꺼진 채 6초가 지났다                    → 서버에 확인한다 · 확인하는 동안 꺼져 있다고 말한다
//   C1b 잠깐(3초) 꺼진 모습이었다가 켜졌다              → 확인하지 않는다
//   C1c 시작하지 못했다고 서버가 적었다(launch_fail)     → 기다리지 않고 확인한다
//   C2  켜져 있다 · 컴퓨터를 바꾸는 중 · 남의 세션 · 다른 AI → 확인하지 않는다 · 카드 없음
//   C3  끊겼다                                      → 그 말과 [ChatGPT 로그인] 하나
//   C4  로그인한 적이 없다                             → 그 말과 [ChatGPT 로그인] 하나
//   C5  로그인은 살아 있다                             → [다시 열기]
//   C6  확인하지 못했다(서버의 답 · 요청 실패)            → [다시 열기] 와 [ChatGPT 로그인]
//   C7  중앙에 로그인을 마쳤다                          → 세션을 한 번 보관하고 한 번 다시 연다 · 카드가 걷힌다
//   C8  다시 열지 못했다                               → 까닭과 [다시 열기] · 누르면 다시 연다 · 알림은 따로 띄우지 않는다
//   C9  AI 가 다시 켜졌다                              → 카드를 걷는다. 로그인하는 중이면 그대로 둔다
//   C10 시작하지 못하고 꺼진 세션을 열었다                → 같은 카드 · 다시 열 때 보관하지 않는다(이미 꺼졌다)
//   C11 쓰던 중에 로그인 오류가 떴다                     → 끊겼다고 확인될 때만 카드 · 새 답을 쓰기 시작하면 걷는다
//   C12 확인이 길어진다(checking)                      → 이어서 묻고 답이 오면 그 말로 바꾼다
//   C13 서버가 이 화면에서 살필 세션이 아니라고 한다(404)     → 카드 없음 · 다시 묻지 않는다
//   C14 그 컴퓨터에 로그인해야 하는 세션                  → 그 컴퓨터에 로그인을 시작한다 · 마치면 다시 연다. 연결되지 않은 컴퓨터면 까닭을 말한다
//   C15 로그인하다 [취소]                              → 앞의 카드로 돌아간다 · 다시 확인한다(로그인을 시작하면서 앞의 로그인이 지워졌다) · 다시 열지 않는다
//   C16 이어 열 대화가 없는 세션                         → «대화» 라고 하지 않는다
//   C17 다시 열린 직후의 늦은 목록 행(아직 꺼져 있다)        → 카드가 다시 서지 않는다
//   C18 카드가 서 있는데 컴퓨터를 바꾸기 시작했다            → 로그인하는 중이어도 카드를 걷는다 · 로그인이 끝나도 옮기는 세션을 끄지 않는다
//   C19 다시 열 때 서버에 청하는 것                      → 이어 열 대화가 있으면 하던 설정 그대로 · 없으면 대화 목록 대신 새 대화
//   C20 로그인이 없어 터미널에 로그인 고르기가 떴다            → 같은 카드 · 로그인을 마치면 보관하고 다시 연다
//   C21 서버는 시작하지 못했다는데 터미널에 입력칸이 떠 있다      → 사람이 그 셸에서 다시 켠 것이다. 카드를 걷는다 · 입력칸이 사라지면 다시 선다
//   C22 서버가 꺼진 것을 직접 본 세션의 터미널에 입력칸 모양이 남아 있다 → 지난 화면이다. 카드를 그대로 둔다
//   C23 입력칸이 떠 있던 세션이 꺼졌다가 또 시작하지 못했다       → 앞 터미널의 말로 카드를 막지 않는다
//
//  서버와 터미널 액자만 가짜다. 크롬이 없는 면에서는 건너뛴다(종료코드 0).
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 로그인 카드 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "42-v2-panes.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const FRAME = `<!doctype html><meta charset="utf-8"><script>
  var id = new URLSearchParams(location.search).get('session');
  var say = function (o) { parent.postMessage(Object.assign({ id: id }, o), location.origin); };
  window.login = function (seen) { say({ type: 'lively-term-login', seen: seen }); };
  say({ type: 'lively-term-status', text: '연결됨', cls: 'ok' });
  setTimeout(function () { say({ type: 'lively-term-painted' }); }, 200);
</script>`;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String((e.reason && e.reason.stack) || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });

  //  세션마다 서버가 아는 것. calls 는 그 세션에 온 일의 차례다.
  const S = {};
  const server = (id, o = {}) => (S[id] = { id, state: "dead", seat: "central", node: null, asks: 0, answer: null, restoreFails: 0, calls: [], place: null, ...o });
  let live = null;                 // 지금 보고 있는 세션 — 로그인 길에는 세션 번호가 없다
  const login = { step: "", starts: 0, cancels: 0, loggedIn: true, exited: false, code: 1 };
  const device = { posts: [], state: "running" };
  let devices = [];
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), method = (init && init.method) || "GET", body = init && init.body ? JSON.parse(init.body) : {};
    if (u.pathname === "/api/ui/me/ai-accounts") return J({ accounts: [{ key: "codex", label: "ChatGPT", scope: "own", loggedIn: true }], devices });
    if (u.pathname === "/api/ui/me/ai-login/start") { login.starts++; login.restart = body.restart; return J({ ok: true }); }
    if (u.pathname === "/api/ui/me/ai-login/state") return J({ step: "wait", url: "https://example.test/device", code: "ABCD-EFGH", loggedIn: login.loggedIn, exited: login.exited, exitCode: login.exited ? login.code : null });
    if (u.pathname === "/api/ui/me/ai-login/cancel") { login.cancels++; return J({ ok: true }); }
    if (u.pathname === "/api/ui/me/ai-accounts/device") { device.posts.push(body); return J(device.state === "done" ? { state: "done" } : { state: "running", url: "https://example.test/device", code: "WXYZ-1234" }); }
    const m = /\/sessions\/([^/]+)(?:\/([\w-]+))?$/.exec(u.pathname);
    const s = m && S[decodeURIComponent(m[1])];
    if (!s) return J({ error: "no" }, 404);
    if (!m[2] && method === "DELETE") { s.calls.push("보관" + (u.searchParams.get("reclaim") === "1" ? "" : "(끝내기)") + (u.searchParams.get("reopen") === "1" ? "" : "(하던 요청 취소)") + (u.searchParams.get("node") ? "@" + u.searchParams.get("node") : "")); return s.deleteFails ? J({ error: "없음" }, s.deleteFails) : J({ ok: true }); }
    if (m[2] === "ai-login") {
      s.asks++;
      if (s.answer) return s.answer(s.asks);
      return J({ ai: "codex", state: s.state, seat: s.seat, ...(s.node ? { node: s.node } : {}) });
    }
    if (m[2] === "restore") { s.calls.push("다시 열기" + (body.fresh ? "(목록 대신 새 대화)" : "")); if (s.restoreFails-- > 0) return J({ error: "컴퓨터에 자리가 없습니다." }, 409); return J({ session: { id: s.id }, resumed: "precise" }); }
    if (m[2] === "place") return s.place ? J(s.place) : J({ error: "no" }, 404);
    if (m[2] === "outbox") return J({ items: [] });
    if (m[2] === "transcript" || m[2] === "log") return new Response("", { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": "0", "X-Log-From": "0", "X-Log-To": "0", "X-Session-Uuid": "u-" + s.id } });
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();

  const row = (id, o = {}) => {
    const alive = o.alive !== false;
    return { id, label: "세션", live: true, alive, node: o.node || null, owned: o.owned !== false, stateKey: alive ? "idle" : "restorable", stateLabel: alive ? "대기" : "중단됨", projectId: null,
      raw: { harness: o.harness || "codex", agentState: o.agent || "idle", ...(o.talk === false ? {} : { claudeSessionId: "u-" + id }), ...(o.end ? { endNote: { why: o.end } } : {}), ...(alive ? {} : { restorable: true }),
        ...(o.node ? { node: { id: o.node, name: "맥미니", online: true } } : {}) } };
  };
  const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  const toasts = () => document.getElementById("toasts").textContent;
  const mount = (id, first) => {
    document.getElementById("toasts").replaceChildren();
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:700px;flex-direction:column;background:#fff;display:flex";
    document.body.append(box);
    const v = { box, resumed: [] };
    v.h = SC.mountSessionChat(box, first, { onResumed: (x) => { v.resumed.push(x); }, terminalSrc: (t) => (t.live && t.alive ? `frame.html?session=${encodeURIComponent(t.id)}&embed=1` : null) });
    const card = () => box.querySelector(".sc-wrap > .sc-login");
    v.card = () => { const c = card(); return vis(c) ? { text: c.querySelector(".sc-wait-t").textContent, btns: [...c.querySelectorAll(".sc-wait-acts button")].map((b) => b.textContent) } : null; };
    v.body = () => { const b = card().querySelector(".sc-login-body"); return vis(b) ? b.textContent : ""; };
    v.click = (text) => { const b = [...card().querySelectorAll("button")].find((x) => x.textContent === text && vis(x)); if (b) b.click(); return !!b; };
    v.frame = () => box.querySelector(".sc-term iframe").contentWindow;
    v.done = () => { v.h.destroy(); box.remove(); };
    return v;
  };
  const scene = async (name, run) => { try { R[name] = await run(); } catch (e) { R[name] = { threw: String((e && e.stack) || e) }; } };
  const off = (id, o) => row(id, { agent: "exited", ...o });

  await scene("c1", async () => {
    const s = server("c1", { answer: async () => { await sleep(3000); return J({ ai: "codex", state: "dead", seat: "central" }); } }), v = mount("c1", off("c1")), r = {};
    await sleep(5000); r.before = { asks: s.asks, card: v.card() };
    await sleep(2000); r.checking = { asks: s.asks, card: v.card() };
    await sleep(3000); r.dead = v.card();
    v.done(); return r;
  });
  await scene("c1b", async () => {
    const s = server("c1b"), v = mount("c1b", off("c1b"));
    await sleep(3000); v.h.update(row("c1b")); await sleep(9000);
    const r = { asks: s.asks, card: v.card() }; v.done(); return r;
  });
  await scene("c1c", async () => {
    const s = server("c1c"), v = mount("c1c", off("c1c", { end: "launch_fail" }));
    await sleep(1000); const r = { asks: s.asks, card: v.card() }; v.done(); return r;
  });
  const MOVE = { place: { kind: "central" }, name: "중앙 컴퓨터", attempt: "a1", move: { id: "m1", stage: "stopped", to: { kind: "node", id: "n1" }, toName: "맥북", lost: false, since: Date.now(), held: null }, last: null, guard: null, choices: [] };
  await scene("c2", async () => {
    const r = {};
    for (const [name, first, o] of [["on", row("c2-on")], ["moving", off("c2-moving"), { place: MOVE }], ["other", off("c2-other", { owned: false })], ["claude", off("c2-claude", { harness: "claude" })], ["shell", off("c2-shell", { harness: "shell" })]]) {
      const s = server(first.id, o), v = mount(first.id, first);
      await sleep(9000); r[name] = { asks: s.asks, card: v.card() }; v.done();
    }
    return r;
  });
  await scene("says", async () => {
    const r = {};
    for (const [name, o, rowO] of [["none", { state: "none" }], ["alive", { state: "alive" }], ["unknown", { state: "unknown" }], ["error", { answer: () => J({ error: "x" }, 500) }], ["fresh", { state: "dead" }, { talk: false }]]) {
      const id = "c-" + name; server(id, o); const v = mount(id, off(id, { end: "launch_fail", ...rowO }));
      await sleep(6000); r[name] = v.card(); v.done();
    }
    return r;
  });
  await scene("c7", async () => {
    const s = server("c7"), v = mount("c7", off("c7", { end: "launch_fail" })), r = {};
    await sleep(1000); v.click("ChatGPT 로그인"); await sleep(1500);
    r.login = { card: v.card(), body: v.body(), starts: login.starts, restart: login.restart, calls: s.calls.slice() };
    v.h.update(row("c7")); await sleep(500); r.kept = v.card();                    // C9 — 로그인하는 중에는 걷지 않는다
    v.h.update(off("c7", { end: "launch_fail" })); await sleep(500);
    login.exited = true; login.code = 0;
    await sleep(3500); r.after = { calls: s.calls, card: v.card(), resumed: v.resumed };
    const asks = s.asks; v.h.update(off("c7", { end: "launch_fail" })); await sleep(3000); r.late = { asks: s.asks - asks, card: v.card() };   // C17
    login.exited = false; login.code = 1;
    v.done(); return r;
  });
  await scene("c8", async () => {
    const s = server("c8", { state: "alive", restoreFails: 1 }), v = mount("c8", off("c8", { end: "launch_fail" })), r = {};
    await sleep(1000); v.click("다시 열기"); await sleep(1500);
    v.h.update(row("c8", { alive: false, agent: "", end: "reclaim" })); await sleep(500);
    r.fail = { card: v.card(), toasts: toasts(), calls: s.calls.slice() };
    v.click("다시 열기"); await sleep(1500); r.again = { card: v.card(), calls: s.calls };
    v.done(); return r;
  });
  await scene("c8gone", async () => {
    const s = server("c8gone", { state: "alive", deleteFails: 404 }), v = mount("c8gone", off("c8gone", { end: "launch_fail" }));
    await sleep(1000); v.click("다시 열기"); await sleep(1500);
    const r = { calls: s.calls, card: v.card() }; v.done(); return r;
  });
  await scene("c9", async () => {
    server("c9"); const v = mount("c9", off("c9", { end: "launch_fail" })), r = {};
    await sleep(1000); r.before = v.card(); v.h.update(row("c9")); await sleep(300); r.after = v.card();
    v.done(); return r;
  });
  await scene("c10", async () => {
    const s = server("c10", { state: "alive" }), v = mount("c10", row("c10", { alive: false, agent: "", end: "launch_fail" })), r = {};
    await sleep(1000); r.card = v.card(); v.click("다시 열기"); await sleep(1500); r.calls = s.calls;
    v.done(); return r;
  });
  await scene("c11", async () => {
    const r = {};
    const s = server("c11"), v = mount("c11", row("c11")); await sleep(1500);
    r.quiet = { asks: s.asks, card: v.card() };
    v.frame().login("lost"); await sleep(1000); r.dead = v.card();
    v.frame().login(""); await sleep(300); r.scrolled = v.card();               // 글이 화면에서 벗어났을 뿐이다
    v.h.update(row("c11", { agent: "busy" })); await sleep(300); r.busy = v.card();
    v.done();
    const s2 = server("c11ok", { answer: async () => { await sleep(2000); return J({ ai: "codex", state: "alive", seat: "central" }); } }), w = mount("c11ok", row("c11ok")); await sleep(1500);
    w.frame().login("lost"); await sleep(1000); r.asking = w.card(); await sleep(2000); r.alive = { asks: s2.asks, card: w.card() };
    w.done(); return r;
  });
  await scene("c12", async () => {
    const s = server("c12", { answer: (n) => J({ ai: "codex", state: n < 3 ? "checking" : "dead", seat: "central" }) }), v = mount("c12", off("c12", { end: "launch_fail" })), r = {};
    await sleep(500); r.first = v.card(); await sleep(3500); r.last = v.card(); r.asks = s.asks;
    v.done(); return r;
  });
  await scene("c13", async () => {
    const s = server("c13", { answer: () => J({ error: "없음" }, 404) }), v = mount("c13", off("c13", { end: "launch_fail" }));
    await sleep(1000); for (let i = 0; i < 4; i++) { v.h.update(off("c13", { end: "launch_fail" })); await sleep(3000); }
    const r = { asks: s.asks, card: v.card() }; v.done(); return r;
  });
  await scene("c14", async () => {
    const r = {};
    devices = [{ id: "n1", name: "맥미니", online: true, remoteAi: true, harnesses: ["codex"], logins: { codex: false } }];
    const s = server("c14", { state: "none", seat: "device", node: "n1" }), v = mount("c14", off("c14", { end: "launch_fail", node: "n1" }));
    await sleep(1000); r.card = v.card(); v.click("ChatGPT 로그인"); await sleep(2500);
    r.login = { body: v.body(), node: device.posts.map((p) => p.node + ":" + p.action)[0], central: login.starts };
    device.state = "done"; await sleep(3000); r.after = { calls: s.calls, card: v.card() };
    v.done(); device.state = "running";
    devices = [{ id: "n1", name: "맥미니", online: false, remoteAi: true, harnesses: ["codex"], logins: null }];
    server("c14off", { state: "none", seat: "device", node: "n1" }); const w = mount("c14off", off("c14off", { end: "launch_fail", node: "n1" }));
    await sleep(1000); w.click("ChatGPT 로그인"); await sleep(1000); r.off = { body: w.body(), card: w.card() }; w.done();
    return r;
  });
  await scene("c15", async () => {
    const s = server("c15"), v = mount("c15", off("c15", { end: "launch_fail" })), r = {}, starts = login.starts;
    await sleep(1000); v.click("ChatGPT 로그인"); await sleep(1500); r.open = { body: v.body() !== "", started: login.starts - starts }; s.state = "none";
    v.click("취소"); await sleep(500); login.exited = true; login.code = 0; await sleep(4000); login.exited = false; login.code = 1;
    r.back = { card: v.card(), body: v.body(), calls: s.calls };
    v.done(); return r;
  });
  await scene("c18", async () => {
    const r = {};
    for (const [name, first, start] of [["login", off("c18-login", { end: "launch_fail" }), async (v) => { v.click("ChatGPT 로그인"); await sleep(1500); }], ["term", row("c18-term"), async (v) => { v.frame().login("lost"); await sleep(1000); }]]) {
      const s = server(first.id), v = mount(first.id, first), o = {};
      await sleep(1500); await start(v); o.before = v.card();
      s.place = MOVE; v.h.update(row(first.id, { alive: false, agent: "" })); await sleep(1500); o.moving = v.card();
      login.exited = true; login.code = 0; await sleep(4000); login.exited = false; login.code = 1;
      o.after = { card: v.card(), calls: s.calls }; r[name] = o; v.done();
    }
    return r;
  });
  await scene("c19", async () => {
    const r = {};
    for (const [name, o] of [["talk", {}], ["none", { talk: false }]]) {
      const s = server("c19-" + name, { state: "alive" }), v = mount("c19-" + name, off("c19-" + name, { end: "launch_fail", ...o }));
      await sleep(1000); v.click("다시 열기"); await sleep(1500); r[name] = [...s.calls, ...v.resumed.map(() => "새로 그림")]; v.done();
    }
    return r;
  });
  await scene("c20", async () => {
    const s = server("c20", { state: "none" }), v = mount("c20", row("c20", { agent: "waiting" })), r = {};
    await sleep(1500); v.frame().login("lost"); await sleep(1000); r.card = v.card();
    v.click("ChatGPT 로그인"); await sleep(1500); login.exited = true; login.code = 0; await sleep(3500); login.exited = false; login.code = 1;
    r.after = { calls: s.calls, card: v.card() }; v.done(); return r;
  });
  await scene("c21", async () => {
    const bad = () => off("c21", { end: "launch_fail" }), s = server("c21"), v = mount("c21", bad()), r = {};
    await sleep(1500); r.before = v.card();
    v.frame().login("on"); await sleep(300); r.on = v.card(); v.h.update(bad()); await sleep(8000); r.still = { card: v.card(), asks: s.asks };
    v.frame().login(""); await sleep(1000); r.gone = v.card();
    v.done(); return r;
  });
  await scene("c22", async () => {
    const v = (server("c22"), mount("c22", off("c22"))), r = {};
    await sleep(1500); v.frame().login("on"); await sleep(6500); r.card = v.card(); v.frame().login("on"); await sleep(300); r.after = v.card();
    v.done(); return r;
  });
  await scene("c23", async () => {
    const bad = () => off("c23", { end: "launch_fail" }), dead = () => row("c23", { alive: false, agent: "", end: "launch_fail" }), v = (server("c23"), mount("c23", bad())), r = {};
    await sleep(1500); v.frame().login("on"); await sleep(300); r.on = v.card();
    //  목록은 꺼진 줄을 되풀이해 준다. 화면은 두 번째부터 다시 켜졌다는 줄을 믿는다(applyRow 의 걸쇠).
    v.h.update(dead()); await sleep(1000); v.h.update(dead()); await sleep(500); r.dead = v.card();
    v.h.update(bad()); await sleep(1500); r.again = v.card(); r.framed = !!v.box.querySelector(".sc-term iframe");
    v.done(); return r;
  });
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const files = mkdtempSync(path.join(tmpdir(), "session-login-src-"));
const write = (name, text) => { const p = path.join(files, name); writeFileSync(p, text); return p; };
const page = `<!doctype html><html lang="ko"><head><meta charset="utf-8">${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}</head>
<body><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script></body></html>`;
let dom;
try {
  dom = await dumpDom(chrome, { html: page, serve: true, prefix: "session-login-", virtualTimeBudget: 460000, timeoutMs: 90000, args: ["--window-size=1200,900"], copy: [...CSS, write("frame.html", FRAME)] });
} finally { rmSync(files, { recursive: true, force: true }); }
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, name, got) => { if (cond) { pass++; console.log(`ok    ${name}`); } else { fail++; console.log(`FAIL  ${name}\n      got ${JSON.stringify(got)}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const is = (c, text, btns) => !!c && c.text === text && eq(c.btns, btns);
const LOGIN = "ChatGPT 로그인", OPEN = "다시 열기";
const CHECKING = "Codex가 꺼져 있습니다. ChatGPT 로그인 상태를 확인하고 있습니다.";
const DEAD = "ChatGPT 로그인이 끊겼습니다. 다시 로그인하면 이 대화를 이어서 엽니다.";
const NONE = "ChatGPT에 로그인되어 있지 않습니다. 로그인하면 이 대화를 이어서 엽니다.";
const ALIVE = "Codex가 꺼져 있습니다. ChatGPT 로그인은 되어 있습니다. [다시 열기]를 누르면 이 대화를 이어서 엽니다.";
const UNKNOWN = "Codex가 꺼져 있습니다. ChatGPT 로그인 상태는 확인하지 못했습니다. [다시 열기]를 누르세요. 그래도 꺼지면 ChatGPT에 로그인하세요.";
const { c1 = {}, c1b = {}, c1c = {}, c2 = {}, says = {}, c7 = {}, c8 = {}, c8gone = {}, c9 = {}, c10 = {}, c11 = {}, c12 = {}, c13 = {}, c14 = {}, c15 = {}, c18 = {}, c19 = {}, c20 = {}, c21 = {}, c22 = {}, c23 = {} } = R;
check(c1.before && c1.before.asks === 0 && c1.before.card === null, "C1 꺼진 지 6초가 안 됐으면 아직 묻지 않는다", c1);
check(c1.checking && c1.checking.asks === 1 && is(c1.checking.card, CHECKING, []), "C1 6초가 지나면 확인하고, 그동안 꺼져 있다고 말한다", c1.checking);
check(is(c1.dead, DEAD, [LOGIN]), "C3 끊겼으면 그렇게 말하고 로그인 단추 하나를 준다", c1.dead);
check(c1b.asks === 0 && c1b.card === null, "C1b 잠깐 꺼진 모습이었다가 켜졌으면 묻지 않는다", c1b);
check(c1c.asks === 1 && is(c1c.card, DEAD, [LOGIN]), "C1c 시작하지 못했다고 적혀 있으면 기다리지 않고 확인한다", c1c);
for (const k of ["on", "moving", "other", "claude", "shell"]) check(c2[k] && c2[k].asks === 0 && c2[k].card === null, `C2 카드 없음 — ${k}`, c2[k] ?? c2);
check(is(says.none, NONE, [LOGIN]), "C4 로그인한 적이 없다", says.none ?? says);
check(is(says.alive, ALIVE, [OPEN]), "C5 로그인은 살아 있다", says.alive);
check(is(says.unknown, UNKNOWN, [OPEN, LOGIN]) && eq(says.error, says.unknown), "C6 확인하지 못했다", [says.unknown, says.error]);
check(is(says.fresh, "ChatGPT 로그인이 끊겼습니다. 다시 로그인하면 이 세션을 다시 엽니다.", [LOGIN]), "C16 이어 열 대화가 없으면 대화라고 하지 않는다", says.fresh);
check(c7.login && is(c7.login.card, "ChatGPT에 로그인하세요. 로그인을 마치면 이 대화를 이어서 엽니다.", ["취소"]) && c7.login.starts === 1 && c7.login.restart === true && /ABCD-EFGH/.test(c7.login.body) && eq(c7.login.calls, []),
  "C7 누르면 중앙 로그인이 카드 안에서 시작된다(파일이 남아 있어도 끝난 것으로 보지 않는다)", c7.login ?? c7);
check(c7.kept && /로그인하세요/.test(c7.kept.text), "C9 로그인하는 중에는 AI 가 켜져도 걷지 않는다", c7.kept);
check(c7.after && eq(c7.after.calls, ["보관", OPEN]) && c7.after.card === null && eq(c7.after.resumed, []), "C7 로그인을 마치면 한 번 보관하고 한 번 다시 연다 · 카드가 걷히고 화면을 새로 그리지 않는다", c7.after);
check(c7.late && c7.late.asks === 0 && c7.late.card === null, "C17 막 다시 연 세션의 늦은 행으로는 카드가 다시 서지 않는다", c7.late);
check(c8.fail && is(c8.fail.card, "이 대화를 다시 열지 못했습니다. 컴퓨터에 자리가 없습니다.", [OPEN]) && c8.fail.toasts === "", "C8 다시 열지 못한 까닭을 카드에 남긴다", c8.fail ?? c8);
check(c8.again && c8.again.card === null && eq(c8.again.calls, ["보관", OPEN, OPEN]), "C8 [다시 열기] 를 누르면 다시 연다(꺼진 뒤에는 보관하지 않는다)", c8.again);
check(eq(c8gone.calls, ["보관", OPEN]) && c8gone.card === null, "C8 그사이 이미 꺼진 세션이어도 다시 연다", c8gone);
check(is(c9.before, DEAD, [LOGIN]) && c9.after === null, "C9 AI 가 다시 켜지면 걷는다", c9);
check(is(c10.card, ALIVE, [OPEN]) && eq(c10.calls, [OPEN]), "C10 시작하지 못하고 꺼진 세션 — 보관하지 않고 다시 연다", c10);
check(c11.quiet && c11.quiet.asks === 0 && c11.quiet.card === null && is(c11.dead, DEAD, [LOGIN]) && is(c11.scrolled, DEAD, [LOGIN]) && c11.busy === null, "C11 쓰던 중에 끊겼다고 확인되면 카드 · 새 답을 쓰기 시작하면 걷는다", c11);
check(c11.asking === null && c11.alive && c11.alive.asks === 1 && c11.alive.card === null, "C11 살아 있으면 확인하는 동안에도 카드가 없다", [c11.asking, c11.alive]);
check(is(c12.first, CHECKING, []) && is(c12.last, DEAD, [LOGIN]) && c12.asks === 3, "C12 확인이 길어지면 이어서 묻는다", c12);
check(c13.asks === 1 && c13.card === null, "C13 살필 세션이 아니면 다시 묻지 않는다", c13);
check(is(c14.card, NONE, [LOGIN]) && c14.login && c14.login.node === "n1:login" && c14.login.central === 1 && /맥미니에서 ChatGPT 로그인하기/.test(c14.login.body) && /WXYZ-1234/.test(c14.login.body), "C14 그 컴퓨터에 로그인을 시작한다", c14.login ?? c14);
check(c14.after && eq(c14.after.calls, ["보관@n1", OPEN]) && c14.after.card === null, "C14 마치면 다시 연다", c14.after);
check(c14.off && /맥미니에 연결되어 있지 않습니다/.test(c14.off.body) && eq(c14.off.card.btns, ["취소"]), "C14 연결되지 않은 컴퓨터면 까닭을 말한다", c14.off);
check(c15.open && c15.open.body && c15.open.started === 1 && c15.back && is(c15.back.card, NONE, [LOGIN]) && c15.back.body === "" && eq(c15.back.calls, []), "C15 [취소] 하면 다시 확인한 답으로 돌아가고 다시 열지 않는다", c15);
for (const k of ["login", "term"]) check(c18[k] && c18[k].before && c18[k].moving === null && c18[k].after.card === null && eq(c18[k].after.calls, []), `C18 컴퓨터를 바꾸기 시작하면 걷고, 옮기는 세션을 끄지 않는다 — ${k}`, c18[k] ?? c18);
check(eq(c19.talk, ["보관", OPEN]) && eq(c19.none, ["보관", OPEN + "(목록 대신 새 대화)", "새로 그림"]), "C19 이어 열 대화가 있으면 하던 설정 그대로, 없으면 목록 대신 새 대화로 연다", c19);
check(is(c20.card, NONE, [LOGIN]) && c20.after && eq(c20.after.calls, ["보관", OPEN]) && c20.after.card === null, "C20 로그인 고르기가 떠도 같은 카드로 로그인하고 다시 연다", c20);
check(is(c21.before, DEAD, [LOGIN]) && c21.on === null && c21.still && c21.still.card === null && c21.still.asks === 1, "C21 터미널에 입력칸이 떠 있으면 시작하지 못했다는 카드를 걷는다", c21);
check(is(c21.gone, DEAD, [LOGIN]), "C21 그 입력칸이 사라지면 다시 선다", c21.gone);
check(is(c22.card, DEAD, [LOGIN]) && is(c22.after, DEAD, [LOGIN]), "C22 꺼진 것을 서버가 직접 봤으면 터미널에 남은 화면으로 걷지 않는다", c22);
check(c23.on === null && is(c23.dead, DEAD, [LOGIN]) && c23.framed && is(c23.again, DEAD, [LOGIN]), "C23 앞 터미널의 말이 다음 카드를 막지 않는다", c23);
check(!(R.pageErrors || []).length, "E 페이지 오류 없음", R.pageErrors);
console.log(`\nsession-login-bar-runtime: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
