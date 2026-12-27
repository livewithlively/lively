#!/usr/bin/env node
// 사람의 컴퓨터에서 돌던 세션의 대화창이 한 번 못 읽었다고 빈 채로 굳지 않는다(#6827). 런타임.
//
// 신고(2026-12-24): 격리 실행에서 일하다 꺼진 세션을 열자 «아직 중앙 기록이 없어요 — … 지금 진행은 터미널로 보세요»와 «진행을 따라가지
// 못하고 있어요 — 다시 붙는 중…»만 보였다. 대화는 그 컴퓨터에도 중앙에도 있었다. 화면이 놓친 것은 넷이다.
//  ① 그 컴퓨터가 잠깐 답하지 못하면(504) 중앙 기록을 찾아보지도 않았다
//  ② 못 읽은 다음에는 세션이 꺼진 것을 알아도 다시 읽지 않아, 꺼진 세션에 «지금 진행은 터미널로 보세요»가 남았다
//  ③ 목록이 기록의 바른 자리를 뒤늦게 알려 줘도 대화 번호가 같으면 무시했다
//  ④ «다시 붙는 중…»은 다시 읽힌 뒤에도 걷히지 않았다
//
//  사양(행마다 장면 하나)
//   A1 살아 있음, 그 컴퓨터 504, 중앙 기록 있음 → 중앙 기록을 곧바로 보인다. 빈 안내가 없다
//   A2 A1에서 그 컴퓨터가 다시 답한다 → 읽던 자리부터 이어 새 줄을 보인다. 앞 대화가 두 번 서지 않는다
//   B1 살아 있음, 그 컴퓨터 504, 중앙 기록도 없음 → «기록이 없다»고 하지 않고 그 컴퓨터가 답하지 않는다고 말한다
//   B2 B1에서 그 컴퓨터가 다시 답한다 → 사람이 누르지 않아도 대화가 보인다. 안내는 걷힌다
//   C1 살아 있다고 알던 때 아무것도 못 읽었고 곧 꺼진 것으로 바뀐다. 이제는 읽힌다 → 대화가 보이고 «터미널로 보세요»가 걷힌다
//   C2 C1인데 꺼진 뒤에도 잠깐 504다 → 답하는 대로 보인다
//   C3 C1과 C2에서 꺼졌으니 말을 걸면 이어서 열린다는 안내는 다시 읽는 동안에도, 읽은 다음에도 남는다. 처음부터 꺼져 있던 세션(F2)도 같다
//   D1 중앙 기록을 엉뚱한 이름으로 물어 403을 받았다. 목록이 바른 이름을 알려 준다 → 그 자리에서 읽어 보인다
//   D2 이미 읽은 화면에 목록이 다른 이름을 알려 준다 → 앞 대화가 두 번 서지 않는다
//   D3 꺼진 세션이고 그 컴퓨터도 꺼져 있다. 엉뚱한 이름으로 물어 403을 받은 다음 목록이 온다 → 자리가 그대로면 되묻지 않고, 바른 이름이 오면
//      거기서 읽는다. 남의 세션이어도, 대화 번호를 그제야 알았어도 같다. 신고된 화면이 이 순서였다(목록이 화면보다 늦게 왔다)
//   D4 살아 있는데 대화를 읽을 수 없는 하네스다 → 목록이 와도 되묻지 않는다
//   E1 읽다가 세 번 이어 실패하면 «다시 붙는 중…»을 보인다      E2 다시 읽히면 걷는다      E3 그새 다른 안내가 섰으면 그것은 두고 둔다
//   F1 정말 기록이 없는 살아 있는 세션 → 전과 같은 안내(첫 턴이 끝나면 보인다)      F2 꺼졌고 어디에도 없다 → 전과 같은 안내, 되묻기를 멈춘다
//   F3 꺼졌고 계속 504다 → 되묻기가 드물어지고, 가장 긴 간격으로 이어 간다. 다시 불러오고 있다는 안내가 사실이다
//   G1 일하던 중 꺼졌다가 같은 번호로 다시 열렸다 → «중단된 세션이에요 … 말을 걸면 이어서 열려요»가 걷히고 이어서 읽는다
//   G2 G1이 또 꺼진다 → 그 안내가 다시 선다      G3 그새 다른 안내가 섰으면 그것은 두고 둔다
//   G4 남의 세션이 꺼졌다가 다시 열렸다 → 입력칸 자리에 선 «이어서 대화하기»가 걷히고 처음 모습으로 돌아온다
//   H1 살아 있고 계속 504인데 목록은 몇 초마다 새로 온다 → 목록이 올 때마다 다시 읽지 않는다. 안내도 깜빡이지 않는다
//   H2 H1에서 목록이 기록의 자리를 새로 알려 준다 → 그때는 곧바로 읽는다
//   H3 꺼졌고 계속 504라 되묻기가 드물어진 세션이 같은 번호로 다시 열렸다 → 간격을 기다리지 않고 읽는다
//  컴퓨터가 통째로 꺼졌다. 목록은 마지막으로 본 대로라 세션이 살아 있는 것처럼 온다. 종전엔 터미널로 열려 가운데가 하얗게 비었다
//   J1 그런 세션을 연다 → 대화창으로 열려 직전 대화가 보이고, 연결이 끊겼다고 한 줄로 말한다. 남의 세션이어도 같다
//   J2 그 컴퓨터가 돌아온다 → 누르지 않아도 터미널로 간다. 그 줄은 걷힌다
//   J3 보고 있던 터미널의 컴퓨터가 꺼진다 → 터미널을 그대로 둔다. 줄도 세우지 않는다(줄이 서면 터미널 크기가 바뀐다)
//   J4 아직 아무것도 그리지 못한 터미널의 컴퓨터가 꺼진다 → 대화창으로 옮긴다. 돌아오면 터미널로 간다
//   J5 꺼진 동안 그린 것이 없으면 터미널로 가는 단추가 없다. 이미 그린 터미널로는 갈 수 있고, 사람이 고른 화면은 목록이 또 와도 그대로 둔다
//   J6 첫 턴을 마치기 전이라 중앙에 기록이 없다 → 어디에 있고 언제 보이는지 말한다. 터미널을 보라고 하지 않는다. 남의 세션이면 단정하지 않는다
//   J7 J6의 컴퓨터가 돌아온다 → 대화창도 다시 읽는다
//
//  가짜는 «서버»뿐이고 세션 화면은 실제 모듈(web/session-chat.ts)이다. fail-first: SRC_ROOT=<옛 트리>. 크롬이 없으면 건너뛴다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 다시 읽기 런타임 검증 미실행"); process.exit(0); }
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
  //  가상 시계는 응답 읽기 같은 진짜 비동기를 기다려 주지 않는다. 화면이 따라올 틈을 주며 기다린다(headless-chrome BREATHE_URL).
  const realFetch = window.fetch.bind(window);
  const settle = async (ms) => { const step = Math.max(200, ms / 8); for (let t = 0; t < ms; t += step) { await sleep(step); await realFetch("__LV_BREATHE_URL__").catch(() => {}); } };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  const line = (o) => JSON.stringify(o) + "\n";
  const user = (text) => line({ type: "user", timestamp: "2026-12-24T04:40:00Z", message: { role: "user", content: text } });
  const said = (text) => line({ type: "assistant", timestamp: "2026-12-24T04:40:05Z", message: { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text }] } });
  const END = line({ type: "system", subtype: "turn_duration", timestamp: "2026-12-24T04:40:06Z", durationMs: 6000 });
  const OLD = user("깃허브 로그인을 같이 쓰고 싶어") + said("앞서 한 답입니다") + END, MORE = user("진행해") + said("마지막까지 한 일입니다");
  const GUEST = "guest-0a1b2c3d4e5f6071";
  const BOX = {}, LOG = {}, hits = {};          // 세션마다: 그 컴퓨터가 할 답 · 중앙이 할 답. 숫자면 그 상태로 실패하고 글이면 그 대화다
  const give = (v, u, id) => {
    if (v.why) return J({ error: v.why }, 409);
    if (typeof v === "number") return J({ error: v === 504 ? "노드 응답 시간 초과" : v === 409 ? "node" : "이 세션 로그를 볼 권한이 없습니다" }, v);
    const from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, v.length) : 0;
    return new Response(v.slice(from), { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(v.length), "X-Log-From": String(from), "X-Log-To": String(v.length), "X-Session-Uuid": "conv-" + id } });
  };
  window.fetch = async (url) => {
    const u = new URL(String(url), location.href);
    const lg = /\/api\/ui\/v6\/sessions\/conv-([^/]+)\/log$/.exec(u.pathname), bx = /\/api\/ui\/terminal\/sessions\/([^/]+)\/transcript$/.exec(u.pathname);
    if (/\/outbox$/.test(u.pathname)) return J({ items: [] });
    const id = decodeURIComponent((lg || bx || [])[1] || "");
    if (!id) return J({ error: "no" }, 404);
    const h = hits[id] ||= { box: 0, log: 0, nodes: [] };
    if (bx) { h.box++; return give(BOX[id], u, id); }
    h.log++; h.nodes.push(u.searchParams.get("node"));
    const v = LOG[id]; return give(typeof v === "function" ? v(u.searchParams.get("node")) : v, u, id);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  const row = (id, alive, top) => ({ id, label: "인증 공유 방식", live: true, alive, node: GUEST, owned: true, stateKey: alive ? "busy" : "restorable", stateLabel: alive ? "일하는 중" : "중단됨",
    projectId: null, projectName: "", raw: { harness: "claude", chatMode: "tmux", runtimeMode: "terminal", chat: { read: true, answer: true }, claudeSessionId: "conv-" + id,
      agentState: alive ? "busy" : "offline", working: alive, restorable: !alive, ...(alive ? {} : { lastRun: { at: 1, run: "working" } }) }, ...(top || {}) });
  const mount = (id, box, log, alive, top, term) => {
    BOX[id] = box; LOG[id] = log;
    const el = document.createElement("div");
    el.style.cssText = "position:relative;width:900px;height:500px;display:flex;flex-direction:column;background:#fff";
    document.body.append(el);
    const h = SC.mountSessionChat(el, row(id, alive, top), { terminalSrc: () => term ? "about:blank" : null, onResumed: () => {} });
    const text = () => el.innerText;
    return { id, h, el, text, n: (s) => text().split(s).length - 1, empty: () => (el.querySelector(".sc-empty") || {}).textContent || "", hits: () => ({ ...(hits[id] || {}) }) };
  };
  const LAG = "진행 상황을 받지 못하고";
  try {
    const a = mount("a", 504, OLD, true), a3 = mount("a3", 504, OLD, false), b = mount("b", 504, 403, true), c1 = mount("c1", 404, 403, true), c2 = mount("c2", 504, 403, true);
    const d1 = mount("d1", 409, (node) => (node === "" ? OLD : 403), true), d2 = mount("d2", 409, OLD, true);
    const e = mount("e", OLD, 403, true), e3 = mount("e3", OLD, 403, true);
    const f1 = mount("f1", 404, 403, true), f2 = mount("f2", 404, 403, false), f3 = mount("f3", 504, 403, false);
    const h1 = mount("h1", 504, 403, true), h2 = mount("h2", 504, 403, true, { raw: { ...row("h2", true).raw, claudeSessionId: null } }), h3 = mount("h3", 504, 403, false);
    //  첫 턴을 마치기 전에 끊겨 중앙에 기록이 없고, 그 컴퓨터도 꺼져 있다
    const pc = (id, online, alive = false) => ({ raw: { ...row(id, alive).raw, node: { id: GUEST, name: "시험 맥 (격리)", online, platform: "linux" } } });
    const i1 = mount("i1", 409, 403, false, pc("i1", false)), i2 = mount("i2", 409, 403, true, pc("i2", true, true));
    //  꺼진 세션의 기록이 다른 이름(중앙)으로 남아 있다
    const named = (node) => (node === "" ? OLD : 403), noId = { raw: { ...pc("d3c", false).raw, claudeSessionId: null } };
    const d4 = mount("d4", { why: "이 하네스의 대화는 여기서 보여 주지 못해요." }, 403, true);
    const d3 = ["d3", "d3b", "d3c"].map((id) => mount(id, 409, named, false, id === "d3c" ? noId : { ...pc(id, false), owned: id !== "d3b" }));
    const g = mount("g", OLD, 403, true), g3 = mount("g3", OLD, 403, true), g4 = mount("g4", OLD, 403, true, { owned: false });
    const STOPPED = "아래에 글을 보내면 다시 열립니다", foot = (m) => ({ form: !m.el.querySelector("form").hidden, again: [...m.el.querySelectorAll(".sc-bar button")].some((b) => b.textContent === "이어서 대화하기") });
    await settle(1200);
    R.g0 = { note: g.text().includes(STOPPED), g4: foot(g4) };
    R.a1 = { old: a.n("앞서 한 답입니다"), empty: a.empty() };
    R.b1 = { empty: b.empty() };
    R.c1a = { empty: c1.empty() };
    R.d1a = { old: d1.n("앞서 한 답입니다"), empty: d1.empty() };
    R.d3a = d3.map((m) => ({ old: m.n("앞서 한 답입니다"), empty: m.empty() }));
    const d3n = d3.map((m) => m.hits().box), d4n = d4.hits().box;
    for (let k = 0; k < 3; k++) { for (const m of d3) m.h.update(row(m.id, false, m.id === "d3c" ? noId : { ...pc(m.id, false), owned: m.id !== "d3b" })); d4.h.update(row("d4", true)); await settle(200); }
    R.d3n = d3.map((m, i) => m.hits().box - d3n[i]); R.d4 = { empty: d4.empty(), again: d4.hits().box - d4n };
    R.i1 = { empty: i1.empty(), live: i2.empty() };
    const i1n = i1.hits().box; for (let k = 0; k < 3; k++) i1.h.update(row("i1", false, pc("i1", false)));
    await settle(400); R.i1.again = i1.hits().box - i1n;
    BOX.i1 = OLD; i1.h.update(row("i1", false, pc("i1", true)));
    //  컴퓨터가 꺼진 세션. 서버는 그 컴퓨터에 물을 수 없어 503으로 답하고, 목록의 행은 살아 있는 모습 그대로다
    const off = (id) => pc(id, false, true), on = (id) => pc(id, true, true);
    const jt = (id, log, top) => mount(id, 503, log, true, top, true);
    const seen = (m) => ({ term: m.el.querySelector(".sc-wrap").classList.contains("sc-mode-term"), frames: m.el.querySelectorAll("iframe.sc-term-frame").length, old: m.n("앞서 한 답입니다"), read: m.el.textContent.split("앞서 한 답입니다").length - 1, empty: m.empty(), button: !!m.el.querySelector(".sc-empty button"),
      line: [...m.el.querySelectorAll(".sc-wait")].filter((x) => !x.hidden).map((x) => x.textContent).join(" | ") });
    const paints = (m) => m.el.querySelector("iframe.sc-term-frame").contentWindow.Function("parent.postMessage({type:'lively-term-painted',id:'" + m.id + "'},'*')")();
    const j1 = jt("j1", OLD, off("j1")), j1b = jt("j1b", OLD, { ...off("j1b"), owned: false }), j3 = jt("j3", OLD, on("j3")), j4 = jt("j4", OLD, on("j4")), j5 = jt("j5", OLD, off("j5")), j6 = jt("j6", 403, off("j6")), j6b = jt("j6b", 403, { ...off("j6b"), owned: false });
    await settle(1200);
    R.j1 = seen(j1); R.j1b = seen(j1b); R.j6 = seen(j6); R.j6b = seen(j6b); R.j3a = seen(j3); R.j4a = seen(j4);
    const pick = async (m, name) => {
      m.el.querySelector('button[aria-label="더 보기"]').click(); await settle(400);
      const b = [...document.querySelectorAll("button")].filter((x) => x.textContent.trim() === name).pop();
      if (b) b.click(); else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await settle(400); return !!b;
    };
    paints(j3); R.j5a = { picked: await pick(j5, "터미널로") };
    for (const m of [j3, j4, j5]) m.h.update(row(m.id, true, off(m.id)));
    await settle(400); R.j3 = seen(j3); R.j4 = seen(j4); R.j5a = { ...seen(j5), ...R.j5a };
    const list = async (m) => { m.h.update(row(m.id, true, off(m.id))); await settle(400); return seen(m); };
    R.j5b = { picked: await pick(j3, "대화로"), ...await list(j3) }; R.j5c = { picked: await pick(j3, "터미널로"), ...await list(j3) };
    BOX.j6 = OLD; for (const m of [j1, j4, j6]) m.h.update(row(m.id, true, on(m.id)));
    await settle(1200); R.j2 = seen(j1); R.j4b = seen(j4); R.j7 = seen(j6);
    for (const m of [j1, j1b, j3, j4, j5, j6, j6b]) { m.h.destroy(); m.el.remove(); }
    R.f1 = { empty: f1.empty() };
    R.f2 = { empty: f2.empty() };
    //  그 컴퓨터가 다시 답한다
    BOX.a = OLD + MORE; BOX.b = OLD + MORE;
    //  목록이 «꺼졌다»고 알려 온다. c1은 이제 읽히고 c2는 아직 504다
    BOX.c1 = OLD + MORE; c1.h.update(row("c1", false)); c2.h.update(row("c2", false));
    g.h.update(row("g", false)); g3.h.update(row("g3", false)); g4.h.update(row("g4", false, { owned: false }));
    //  목록이 기록의 자리를 알려 온다
    d1.h.update(row("d1", true, { logNode: "" })); d2.h.update(row("d2", true, { logNode: "" }));
    for (const m of d3) m.h.update(row(m.id, false, { ...pc(m.id, false), owned: m.id !== "d3b", logNode: "" }));
    //  읽던 세션이 이어서 실패한다
    BOX.e = 504; BOX.e3 = 504;
    await settle(1500);
    R.c1b = { more: c1.n("마지막까지 한 일입니다"), old: c1.n("앞서 한 답입니다"), empty: c1.empty(), text: c1.text().includes("터미널에서 볼 수 있습니다") };
    R.c3 = { read: c1.text().includes(STOPPED), waiting: c2.text().includes(STOPPED), mounted: f2.text().includes(STOPPED) };
    R.i3 = { old: i1.n("앞서 한 답입니다"), empty: i1.empty() };
    R.d1b = { old: d1.n("앞서 한 답입니다"), empty: d1.empty(), nodes: d1.hits().nodes };
    R.d2 = { old: d2.n("앞서 한 답입니다") };
    R.d3b = d3.map((m) => ({ old: m.n("앞서 한 답입니다"), empty: m.empty() }));
    BOX.c2 = OLD + MORE;
    R.g1a = { note: g.text().includes(STOPPED), g4: foot(g4) };
    g3.el.querySelector(".livc-note").textContent = "멈추라고 보냈습니다.";
    //  그 컴퓨터에서 같은 번호로 다시 열렸다. 이으라는 말이 기록에 오르기 전이다
    g.h.update(row("g", true)); g3.h.update(row("g3", true)); g4.h.update(row("g4", true, { owned: false }));
    await settle(400);
    R.g1b = { note: g.text().includes(STOPPED), kept: g3.text().includes("멈추라고 보냈습니다."), g4: foot(g4) };
    BOX.g = OLD + said("다시 열려 이어서 한 일입니다");
    await settle(14000);
    R.g1c = { read: g.n("다시 열려 이어서 한 일입니다"), old: g.n("앞서 한 답입니다") };
    g.h.update(row("g", false)); await settle(400);
    R.g2 = { note: g.text().includes(STOPPED) };
    R.a2 = { more: a.n("마지막까지 한 일입니다"), old: a.n("앞서 한 답입니다") };
    R.b2 = { more: b.n("마지막까지 한 일입니다"), old: b.n("앞서 한 답입니다"), empty: b.empty() };
    R.c2 = { more: c2.n("마지막까지 한 일입니다"), empty: c2.empty() };
    R.d2b = { old: d2.n("앞서 한 답입니다") };
    R.e1 = { lag: e.text().includes(LAG), lag3: e3.text().includes(LAG) };
    e3.el.querySelector(".livc-note").textContent = "멈추라고 보냈습니다.";   // 그새 다른 일이 제 안내를 세웠다
    BOX.e = OLD + MORE; BOX.e3 = OLD + said("더한 답입니다");   // 새 사람 말이 오면 어떤 안내든 걷는 것은 원래 동작이다. 여기서는 답만 는다
    await settle(8000);
    R.e2 = { lag: e.text().includes(LAG), more: e.n("마지막까지 한 일입니다") };
    R.e3 = { kept: e3.text().includes("멈추라고 보냈습니다."), read: e3.n("더한 답입니다") };
    //  목록은 4초마다 온다. 그 사이 안내가 사라진 적이 있는지도 본다
    let blank = 0; const eye = new MutationObserver(() => { if (!h1.empty()) blank++; }); eye.observe(h1.el, { childList: true, subtree: true });
    const h1n = h1.hits().box;
    for (let i = 0; i < 25; i++) { h1.h.update(row("h1", true)); await settle(4000); }
    eye.disconnect(); R.h1 = { asked: h1.hits().box - h1n, blank, empty: h1.empty() };
    const h2n = h2.hits().log || 0; LOG.h2 = OLD; h2.h.update(row("h2", true)); await settle(1000);
    R.h2 = { before: h2n, old: h2.n("앞서 한 답입니다") };
    BOX.h3 = OLD; await settle(1000); R.h3 = { before: h3.n("앞서 한 답입니다") }; h3.h.update(row("h3", true)); await settle(1000); R.h3.after = h3.n("앞서 한 답입니다");
    const [f2n, f3n] = [f2.hits().box, f3.hits().box];
    for (const m of [a, b, c1, c2, d1, d2, ...d3, d4, e, e3, f1, i1, i2, g, g3, g4, h1, h2, h3]) { m.h.destroy(); m.el.remove(); }   // 여기부터는 f2와 f3뿐이다. 다 두면 십여 분어치 되묻기가 실시간 상한을 넘는다
    await sleep(60000);
    R.f2b = { more: f2.hits().box - f2n, empty: f2.empty() };
    const mid = f3.hits().box;
    f2.h.destroy(); f2.el.remove();
    await sleep(400000);   // 되묻는 간격을 다 더하면 7분 남짓이다
    const late = f3.hits().box, a3n = { ...a3.hits() };
    await sleep(200000);   // 가장 긴 간격보다 길게 본다
    R.a3 = { old: a3.n("앞서 한 답입니다"), box: a3n.box, log: a3n.log, boxAfter: a3.hits().box - a3n.box, logAfter: a3.hits().log - a3n.log };
    R.f3 = { first: f3n, minute: mid - f3n, ten: late - mid, after: f3.hits().box - late, empty: f3.empty() };
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

//  움직임은 끈다. 가상 시간 십여 분어치를 프레임마다 그리면 느린 컴퓨터에서 실시간 상한을 넘는다.
const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}*,*::before,*::after{animation:none!important;transition:none!important}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-reread-", virtualTimeBudget: 1_200_000, timeoutMs: 40_000, args: ["--window-size=1200,1600"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));
let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const is = (x, want) => !!x && Object.entries(want).every(([k, v]) => x[k] === v);
check(is(R.a1, { old: 1, empty: "" }), "A1 ★ 그 컴퓨터가 잠깐 답하지 못하면 중앙 기록을 곧바로 보인다", R.a1);
check(is(R.a2, { more: 1, old: 1 }), "A2 ★ 그 컴퓨터가 다시 답하면 읽던 자리부터 잇는다. 앞 대화가 두 번 서지 않는다", R.a2);
check(R.a3 && R.a3.old === 1 && R.a3.box > 5 && R.a3.box <= 21 && R.a3.boxAfter === 0 && R.a3.logAfter === 0, "A3 ★ 꺼진 세션이면 그 컴퓨터를 스무 번까지만 다시 물어보고 멈춘다", R.a3);
check(R.b1 && /답하지 않/.test(R.b1.empty) && !/중앙 기록이 없/.test(R.b1.empty), "B1 읽지 못한 것을 «기록이 없다»고 하지 않는다", R.b1);
check(is(R.b2, { more: 1, old: 1, empty: "" }), "B2 ★ 다시 답하면 누르지 않아도 대화가 보인다", R.b2);
check(R.c1a && /터미널에서 볼 수 있습니다/.test(R.c1a.empty), "C1 (배선) 살아 있는 동안에는 터미널로 보라고 한다", R.c1a);
check(is(R.c1b, { more: 1, old: 1, empty: "", text: false }), "C1 ★ 꺼진 것을 알면 다시 읽어 대화를 보이고 «터미널로 보세요»를 걷는다", R.c1b);
check(is(R.c2, { more: 1, empty: "" }), "C2 꺼진 뒤에 잠깐 못 읽어도 답하는 대로 보인다", R.c2);
check(is(R.c3, { read: true, waiting: true, mounted: true }), "C3 ★ 말을 걸면 이어서 열린다는 안내는 다시 읽어도 남는다", R.c3);
check(R.d1a && R.d1a.old === 0, "D1 (배선) 엉뚱한 이름으로 물으면 못 읽는다", R.d1a);
check(is(R.d1b, { old: 1, empty: "" }), "D1 ★ 목록이 기록의 자리를 알려 주면 거기서 읽는다", R.d1b);
check(is(R.d2, { old: 1 }) && is(R.d2b, { old: 1 }), "D2 이미 읽은 화면에서는 앞 대화가 두 번 서지 않는다", { a: R.d2, b: R.d2b });
check(R.d3a && R.d3a.every((x) => x.old === 0 && x.empty) && JSON.stringify(R.d3n) === "[0,0,0]", "D3 (배선) 꺼진 세션도 엉뚱한 이름으로 물으면 못 읽고, 자리가 그대로면 목록이 와도 되묻지 않는다", { a: R.d3a, n: R.d3n });
check(R.d3b && R.d3b.every((x) => x.old === 1 && !x.empty), "D3 ★ 꺼진 세션도 목록이 기록의 자리를 늦게 알려 주면 거기서 읽는다", R.d3b);
check(R.d4 && R.d4.empty && R.d4.again === 0, "D4 대화를 읽을 수 없는 하네스면 목록이 와도 되묻지 않는다", R.d4);
check(is(R.e1, { lag: true, lag3: true }), "E1 세 번 이어 실패하면 다시 붙는 중이라고 알린다", R.e1);
check(is(R.e2, { lag: false, more: 1 }), "E2 ★ 다시 읽히면 그 안내를 걷는다", R.e2);
check(is(R.e3, { kept: true, read: 1 }), "E3 그새 선 다른 안내는 걷지 않는다", R.e3);
check(R.f1 && /아직 대화 기록이 없습니다/.test(R.f1.empty), "F1 정말 기록이 없는 세션의 안내는 전과 같다", R.f1);
check(R.f2 && /아직 불러오지 못했습니다/.test(R.f2.empty) && is(R.f2b, { more: 0 }), "F2 꺼졌고 어디에도 없으면 되묻지 않는다", { a: R.f2, b: R.f2b });
check(R.f3 && R.f3.minute <= 8 && R.f3.ten <= 20 && R.f3.after >= 1 && R.f3.after <= 2 && /다시 불러오고 있습니다/.test(R.f3.empty), "F3 꺼졌고 계속 답이 없으면 되묻기가 드물어지고, 가장 긴 간격으로 이어 간다", R.f3);
check(is(R.g0, { note: false }) && is(R.g1a, { note: true }) && R.g1a.g4.again, "G1 (배선) 꺼지면 말을 걸라고 한다", { a: R.g0, b: R.g1a });
check(is(R.g1b, { note: false }), "G1 ★ 같은 번호로 다시 열리면 꺼졌다는 안내를 걷는다", R.g1b);
check(is(R.g1c, { read: 1, old: 1 }), "G1 다시 열린 다음의 답을 이어서 읽는다", R.g1c);
check(is(R.g2, { note: true }), "G2 ★ 또 꺼지면 다시 알린다", R.g2);
check(is(R.g1b, { kept: true }), "G3 그새 선 다른 안내는 걷지 않는다", R.g1b);
check(R.g0 && R.g1b && JSON.stringify(R.g1b.g4) === JSON.stringify(R.g0.g4), "G4 ★ 남의 세션도 다시 열리면 입력칸 자리가 처음으로 돌아온다", { a: R.g0, b: R.g1b });
check(R.i1 && /시험 맥 \(격리\)에만 저장/.test(R.i1.empty) && /켜지면/.test(R.i1.empty) && !/첫 답이 끝나면/.test(R.i1.empty), "I1 ★ 그 컴퓨터에만 있는 꺼진 세션의 대화는 어디에 있고 언제 보이는지 말한다", R.i1);
check(R.i1 && R.i1.again === 0, "I1 컴퓨터가 꺼져 있는 동안에는 목록이 와도 되묻지 않는다", R.i1);
check(R.i1 && R.i1.live && !/에만 저장/.test(R.i1.live), "I2 살아 있는 세션의 안내는 전과 같다", R.i1);
check(is(R.i3, { old: 1, empty: "" }), "I3 ★ 그 컴퓨터가 켜지면 누르지 않아도 대화가 보인다", R.i3);
check(R.h1 && R.h1.asked >= 1 && R.h1.asked <= 6 && R.h1.blank === 0 && /다시 불러오고 있습니다/.test(R.h1.empty), "H1 ★ 목록이 올 때마다 다시 읽지 않고, 안내가 깜빡이지 않는다", R.h1);
check(is(R.h2, { before: 0, old: 1 }), "H2 목록이 기록의 자리를 새로 알려 주면 곧바로 읽는다", R.h2);
check(is(R.h3, { before: 0, after: 1 }), "H3 답을 기다리던 세션이 다시 열리면 곧바로 읽는다", R.h3);
const CUT = /시험 맥 \(격리\) 연결이 끊겼습니다\. 다시 연결되면 그대로 이어집니다\./;
check(is(R.j1, { term: false, frames: 0, old: 1, empty: "" }) && CUT.test(R.j1.line), "J1 ★ 컴퓨터가 꺼진 세션을 열면 직전 대화가 보이고, 연결이 끊겼다고 말한다", R.j1);
check(is(R.j1b, { term: false, old: 1 }) && CUT.test(R.j1b.line), "J1 남의 세션이어도 같다", R.j1b);
check(is(R.j2, { term: true, frames: 1, line: "" }), "J2 ★ 그 컴퓨터가 돌아오면 누르지 않아도 터미널로 가고 그 줄은 걷힌다", R.j2);
check(is(R.j3a, { term: true, frames: 1 }) && is(R.j3, { term: true, frames: 1, line: "" }), "J3 보고 있던 터미널은 그대로 두고 줄도 세우지 않는다", { a: R.j3a, b: R.j3 });
check(is(R.j4a, { term: true, frames: 1 }) && is(R.j4, { term: false, old: 1 }) && CUT.test(R.j4.line), "J4 ★ 아직 그리지 못한 터미널이면 대화창으로 옮긴다", { a: R.j4a, b: R.j4 });
check(is(R.j4b, { term: true, frames: 1, line: "" }), "J4 돌아오면 터미널로 간다", R.j4b);
check(is(R.j5a, { picked: false, term: false, old: 1 }), "J5 꺼진 동안 그린 것이 없으면 터미널로 가는 단추가 없다", R.j5a);
check(is(R.j5b, { picked: true, term: false, old: 1 }) && CUT.test(R.j5b.line) && is(R.j5c, { picked: true, term: true, frames: 1, line: "" }), "J5 이미 그린 터미널은 꺼진 동안에도 오갈 수 있고, 고른 화면은 목록이 또 와도 그대로다", { b: R.j5b, c: R.j5c });
check(is(R.j6, { term: false, button: false }) && /시험 맥 \(격리\)에만 저장/.test(R.j6.empty) && /켜지면/.test(R.j6.empty), "J6 ★ 중앙에 기록이 없으면 어디에 있고 언제 보이는지 말한다. 터미널을 보라고 하지 않는다", R.j6);
check(R.j6b && R.j6b.empty && !/에만 저장/.test(R.j6b.empty), "J6 남의 세션이면 어디에 있는지 단정하지 않는다", R.j6b);
check(is(R.j7, { term: true, empty: "", read: 1 }), "J7 돌아오면 대화창도 다시 읽는다", R.j7);
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
