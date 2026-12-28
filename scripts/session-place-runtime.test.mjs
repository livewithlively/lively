// #6706 — 세션의 컴퓨터를 바꾸는 동안 세션 화면이 하는 일(web/session-chat.ts askPlace · followPlace). 글은 session-place.test.mjs 가 잰다.
//
//  규칙 표(장면 × 기대):
//   P1  바꿀 수 없는 세션(404)                     → 줄도 되묻기도 없다(열 때 한 번)
//   P2  평소 세션                                  → 줄 없음 · 되묻지 않는다
//   P3  [⋯ ▸ 바꾸기] 로 맥북을 고른다               → POST {node} 한 번 · 기다리는 동안 [취소] · 떠나면 [취소] 없음
//        옮기는 중 액자가 «박스 없음»               → /restore 0 · «멈춘 세션» 이라 말하지 않는다 · 그동안 친 말은 곧바로 서버에 맡긴다
//        판 번호가 바뀐다                           → 새 액자가 맥북에 붙는다 · 맡긴 말을 또 보내지 않는다 · 대화는 한 벌 · 알림 한 번 · 줄이 걷힌다
//        늦은 목록 행(옛 컴퓨터 · 중단됨)           → 화면을 되돌리지 않는다 · 그 뒤로는 되묻지 않는다
//   P4  기다리는 동안 [취소]                        → DELETE 한 번 · 줄이 걷힌다 · 액자는 그대로
//   P5  바꾸는 도중에 연 화면                       → 첫 답으로 줄이 선다 · 멈춘 행이어도 «멈춘 세션» 이라 말하지 않는다 · 끝나면 붙는다
//   P6  예약까지만 들었는데 액자가 먼저 «박스 없음»   → 다음 답이 오기 전에 말을 해도 /restore 0(서버에 맡긴다) · 터미널을 골라 보던 사람은 끝나면 터미널로 돌아간다
//   P7  다른 창에서 바꿨다(이 화면은 모른다)          → 되살리기가 409 moving 으로 돌아온다 → 오류 알림 없음 · 친 말은 서버에 한 번 맡긴다
//   P8  컴퓨터가 꺼진 쉬던 세션                     → [중앙에서 이어가기] → POST {node:""} · 누른 순간 바꾸는 중이라 말한다 · 그때 보낸 말에 /restore 0(서버에 맡긴다) → 중앙에 붙는다
//   P9  고른 컴퓨터에서 못 열고 돌아왔다             → 새 액자가 다시 붙고 어디서 못 열었는지 말한다
//   P10 초대받은 사람                              → 자리를 묻지 않는다 · 목록의 컴퓨터가 바뀌면 따라간다
//   P11 대화창을 골라 보던 사람                     → 바꾼 뒤에도 대화창에 둔다
//   P12 숨은 화면                                  → 묻지 않다가 보이면 묻는다
//   P13 서버가 거절(409)                           → 서버의 말을 그대로 알린다 · 줄 없음
//   P14 바꾸는 중에 그만두게 됐다(판 그대로)          → 줄이 걷히고 맡긴 말을 또 보내지 않는다
//   P15 다른 창에서 바꿨고 되살리기가 끝까지 기다렸다   → «이미 떠 있다» 는 답에 새 자리로 붙는다 · 말은 한 번
//   P16 기록 자리를 모르던 컴퓨터의 세션이 중앙으로     → 새 자리에서 대화를 찾아 그린다
//   P18 멈추기 전 질문 카드의 [다시 열기] 를 바꾸는 중에 눌렀다 → /restore 0
//   P19 자리가 바뀐 줄 모르는 사이 기록이 먼저 «그 컴퓨터 것»(409) → 중앙 기록을 읽던 데부터(대화 한 벌)
//   P17 고르는 창이 떠 있는 동안 그 컴퓨터가 꺼졌다      → 까닭과 함께 잠기고 다른 것으로 바꿔 고르지 않는다 · 다시 켜지면 고를 수 있다
//   P20 쓰지 않아 꺼 둔 컴퓨터를 골랐다               → 켜는 동안 줄이 말한다 · 끝내 못 켜면 까닭이 줄에 남고 [닫기] 로 걷는다 · 다시 골라 되면 평소와 같다
//  #6895 — 쉬거나 꺼진 세션은 누른 순간부터 바꾸는 중이다(서버의 답 전에도 · 예약 단계라도 입력이 막혔으면):
//   P21 터미널로 보던 쉬는 세션                      → 곧바로 대화창 + 바꾸고 있다는 줄 · 보낸 말은 한 번 맡긴다 · 도착하면 터미널로 돌아간다
//   P22 꺼진 세션                                  → 누른 직후 보낸 말에 /restore 0(서버에 맡긴다) · 도착하면 그 자리에 붙는다
//   P23 서버가 거절했다(쉬던 세션)                    → 터미널로 돌아간다 · 까닭을 한 번 알린다
//   P24 서버가 거절했다(꺼진 세션)                    → 기다리던 말이 있으면 /restore 한 번 · 같은 말을 다시 맡기지 않는다. 없으면 되살리지 않는다
//   P25 답하는 중에 골랐다                           → 터미널을 그대로 쓴다 · 답이 끝나 입력이 막히면 그때 대화창으로
//   P26 입력이 막힌 뒤 [취소]                        → 쓰던 터미널로 돌아간다
//   P27 꺼진 세션의 예약이 다른 까닭으로 기다린다(안 막힘)  → 말을 걸면 평소처럼 되살린다
//   P30 컴퓨터가 꺼진 세션에 고르지 않고 말을 걸었다     → /restore 0(서버에 맡긴다) · 그 컴퓨터가 돌아오면 거기서 다시 열어 전한다(말은 한 번)
//   P31 쓰지 않아 꺼 둔 격리 실행의 세션에 말을 걸었다    → 평소처럼 되살린다(그 컴퓨터가 켜진다)
//   P32 끊긴 컴퓨터에서 고른 곳이 받지 못했다            → 끊겼다는 줄보다 그 까닭이 먼저다 · [닫기] 로 걷으면 끊겼다는 줄이 선다
//
//  서버와 터미널 액자만 가짜다. 액자는 시험이 부를 때 «박스 없음»(gone)을 알린다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없는 면에서는 건너뛴다(종료코드 0).
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 컴퓨터 바꾸기 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css", "42-v2-panes.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const FRAME = `<!doctype html><meta charset="utf-8"><script>
  var id = new URLSearchParams(location.search).get('session');
  var say = function (o) { parent.postMessage(Object.assign({ id: id }, o), location.origin); };
  window.gone = function () { say({ type: 'lively-term-gone', restorable: true, canRestore: true }); };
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
  const line = (o) => JSON.stringify(o) + "\n";
  const said = (role, text, ts) => line({ type: role, timestamp: ts, message: role === "user" ? { role, content: text } : { role, model: "claude-opus-4-1", content: [{ type: "text", text }] } });

  const C = { kind: "central" }, MAC = { kind: "node", id: "n-mac" };
  const NAMES = { "": "중앙 컴퓨터", "n-mac": "맥북" };
  const idOf = (p) => (p.kind === "node" ? p.id : "");
  //  세션마다 서버가 아는 것. 화면은 이것을 /place · /restore · /prompt · 기록 경로로만 본다.
  const S = {};
  const server = (id, o = {}) => (S[id] = { at: C, attempt: "a1", move: null, last: null, guard: null, macWhy: null, placeDelay: 0, picking: false, off: false, gets: 0, posts: [], deletes: 0, restores: 0, prompts: [], onPost: null, onRestore: null, queue: [], logs: [], reads: [],
    //  그 컴퓨터의 기록을 박스 경로로 물었을 때 — "ok" 직접 읽어 준다 · 409 옛 앱이라 못 읽는다("blind" 는 대화 번호도 모른다) · 404 아직 대화 번호를 모른다.
    node: "ok",
    text: said("user", "앞서 물은 말 " + id, "2026-12-20T01:00:00Z") + said("assistant", "앞서 받은 답 " + id, "2026-12-20T01:00:05Z"), ...o });
  const move = (stage, to = MAC, o = {}) => ({ id: "m1", stage, to, toName: NAMES[idOf(to)], lost: false, since: Date.now(), held: null, ...o });
  //  이동이 끝났다 — 자리와 판 번호가 함께 바뀐다.
  const land = (s, at, o = {}) => { const from = s.at; s.off = false; s.at = at; s.attempt += "+"; s.move = null; s.guard = null; s.last = { id: "m1", from, fromName: NAMES[idOf(from)], lost: false, at: Date.now(), ...o };
    deliver(s);
  };
  //  맡아 둔 말은 세션이 뜬 뒤 서버가 넣는다 — 기록에 그 말이 나타나고 큐에서 빠진다.
  const deliver = (s) => setTimeout(() => { for (const q of s.queue.splice(0)) s.text += said("user", q.text, new Date().toISOString()); }, 1000);
  //  지금 컴퓨터로는 말을 보내지 않는 때 — 고른 것을 서버가 알아보는 동안(whilePicking) · 입력을 막은 뒤 · 떠난 뒤 · 그 컴퓨터가 꺼졌을 때.
  const shut = (s) => s.off || s.picking || (!!s.move && (s.move.stage !== "reserved" || !!s.move.sealed));
  const answer = (s) => ({ place: s.at, name: NAMES[idOf(s.at)], attempt: s.attempt, move: s.move, last: s.last, guard: s.guard, ...(s.failed ? { failed: s.failed } : {}),
    choices: [C, MAC].map((p) => { const h = idOf(p) === idOf(s.at), no = p === MAC && s.macWhy; return { place: p, name: NAMES[idOf(p)], here: h, fit: !h && !no, why: h ? "here" : no || null, ...(p === MAC && s.macAsleep ? { asleep: true } : {}), os: "darwin", isolated: false, cpus: 1024, memMb: 1048576 }; }) });
  const windowed = (s, u) => {
    const from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, s.text.length) : 0;
    return new Response(s.text.slice(from), { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": String(s.text.length), "X-Log-From": String(from), "X-Log-To": String(s.text.length) } });
  };
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href), method = (init && init.method) || "GET";
    const m = /\/sessions\/([^/]+)\/(\w+)$/.exec(u.pathname);
    const sid = m ? decodeURIComponent(m[1]) : "", s = S[sid.replace(/^u-/, "")];
    if (!s) return J({ error: "no" }, 404);
    const body = init && init.body ? JSON.parse(init.body) : {};
    if (m[2] === "place") {
      if (method === "GET") { s.gets++; if (s.placeDelay) await sleep(s.placeDelay); return s.at ? J(answer(s)) : J({ error: "이 세션은 다른 컴퓨터로 옮길 수 없습니다" }, 404); }
      if (method === "DELETE") { s.deletes++; s.move = null; return J({ ok: true }); }
      s.posts.push(body); s.picking = true;
      try { return s.onPost ? await s.onPost(body) : J({ ok: true, status: "reserved" }); } finally { s.picking = false; }
    }
    if (m[2] === "restore") { s.restores++; return s.onRestore ? s.onRestore() : J({ session: { id: sid } }); }
    if (m[2] === "prompt") {                                          // 옮기는 사이면 적어 두고 받아 준다(deliverPromptForMember)
      const between = shut(s);
      s.prompts.push({ text: body.text, at: idOf(s.at), between });
      if (between) s.queue.push({ id: 100 + s.prompts.length, seq: s.prompts.length, text: body.text, status: "queued", kind: "prompt", attempts: 0, last_error: null, created_at: new Date().toISOString() });
      return J({ ok: true, ...(between ? { queued: true } : {}), outbox_id: 100 + s.prompts.length });
    }
    if (m[2] === "outbox") return J({ items: s.queue });
    if (m[2] === "transcript") {
      if (idOf(s.at) && s.node === 409) return J({ error: "node", uuid: "u-" + sid, node: idOf(s.at) }, 409);
      if (idOf(s.at) && s.node === "blind") return J({ error: "node" }, 409);
      if (idOf(s.at) && s.node === 404) return J({ error: "이 노드 세션의 대화 id를 아직 모릅니다" }, 404);
      s.reads.push({ from: u.searchParams.get("from"), at: idOf(s.at) });
      const r = windowed(s, u); r.headers.set("X-Session-Uuid", "u-" + sid); return r;
    }
    if (m[2] === "log") { s.logs.push({ from: u.searchParams.get("from"), node: u.searchParams.get("node") }); return windowed(s, u); }
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();

  const row = (id, o = {}) => {
    const at = o.at || "", alive = o.alive !== false;
    return { id, label: "세션", live: true, alive, node: at || null, owned: o.owned !== false, stateKey: o.busy ? "busy" : alive ? "idle" : "restorable", stateLabel: o.busy ? "작업 중" : alive ? "대기" : "중단됨", projectId: null, projectName: "",
      raw: { harness: "claude", agentState: o.busy ? "busy" : "idle", claudeSessionId: "u-" + id, ...(alive ? {} : { restorable: true }), ...(at ? { node: { id: at, name: NAMES[at], online: o.online !== false, ...(o.settling ? { settling: true } : {}) } } : {}) } };
  };
  const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  const toasts = () => document.getElementById("toasts").textContent;
  const mount = (id, first, o = {}) => {
    document.getElementById("toasts").replaceChildren();
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:700px;flex-direction:column;background:#fff;display:" + (o.hidden ? "none" : "flex");
    document.body.append(box);
    const h = SC.mountSessionChat(box, first, { onResumed: (x) => { v.resumed.push(x); },
      terminalSrc: (t) => (t.live && t.alive ? `frame.html?session=${encodeURIComponent(t.id)}&embed=1${t.node ? "&node=" + encodeURIComponent(t.node) : ""}` : null) });
    const wrap = box.querySelector(".sc-wrap");
    const v = {
      box, h, resumed: [],
      strip: () => { const b = [...wrap.children].filter((x) => x.classList.contains("sc-wait") && vis(x)); return b.map((x) => ({ text: x.querySelector(".sc-wait-t").textContent, btns: [...x.querySelectorAll("button")].map((y) => y.textContent) }))[0] || null; },
      btn: (text) => [...wrap.querySelectorAll(".sc-wait button")].find((x) => x.textContent === text),
      frame: () => box.querySelector(".sc-term iframe"),
      src: () => { const f = v.frame(); return f ? String(f.getAttribute("src")) : ""; },
      term: () => wrap.classList.contains("sc-mode-term"),
      note: () => { const n = box.querySelector(".livc-note"); return n && vis(n) ? n.textContent : ""; },
      chat: () => box.querySelector(".sc-chat").textContent,
      count: (t) => v.chat().split(t).length - 1,
      held: () => [...box.querySelectorAll(".dt-qstate")].map((e) => e.textContent).join(" | "),
      input: () => box.querySelector("textarea.livc-input"),
      send: (t) => { const i = v.input(); i.value = t; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); },
      gone: () => v.frame().contentWindow.gone(),
      done: () => { h.destroy(); box.remove(); },
    };
    return v;
  };
  const menu = async (v, text) => {
    v.box.querySelector('button[aria-label="더 보기"]').click();
    await sleep(300);
    const b = [...document.querySelectorAll(".v2set button")].find((x) => x.textContent.trim() === text);   // [화면] 칸에 있다 — 칸은 안 펴도 눌린다
    if (b) b.click();
    await sleep(300);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(100);
    return !!b;
  };
  //  [⋯ ▸ 사용하는 컴퓨터 ▸ 바꾸기] 로 맥북을 고른다. 누른 순간 돌아온다 — 서버의 답은 아직이다.
  const pickMac = async (v) => {
    v.box.querySelector('button[aria-label="더 보기"]').click(); await sleep(500);
    const l = [...document.querySelectorAll(".v2set .v2set-row")].find((x) => x.querySelector(".n") && x.querySelector(".n").textContent === "사용하는 컴퓨터");
    [...l.querySelectorAll("button")].find(vis).click(); await sleep(300);
    document.querySelector(".nkp-pop .fk-go").click(); await sleep(50);
  };
  const scene = async (name, run) => { try { R[name] = await run(); } catch (e) { R[name] = { threw: String((e && e.stack) || e) }; } };

  await scene("p1", async () => {
    const s = server("p1", { at: null }), v = mount("p1", row("p1"));
    await sleep(6000);
    const r = { strip: v.strip(), gets: s.gets, term: v.term() }; v.done(); return r;
  });
  await scene("p2", async () => {
    const s = server("p2"), v = mount("p2", row("p2"));
    await sleep(6000);
    const r = { strip: v.strip(), gets: s.gets, term: v.term() }; v.done(); return r;
  });
  await scene("p3", async () => {
    const s = server("p3"), v = mount("p3", row("p3")), r = {};
    s.onPost = () => { s.move = move("reserved"); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    r.prior = v.count("앞서 받은 답 p3"); r.src0 = v.src();
    v.box.querySelector('button[aria-label="더 보기"]').click();
    await sleep(500);
    const line = [...document.querySelectorAll(".v2set .v2set-row")].find((x) => x.querySelector(".n") && x.querySelector(".n").textContent === "사용하는 컴퓨터");
    const change = line && [...line.querySelectorAll("button")].find(vis);
    if (!change) { r.noButton = true; v.done(); return r; }
    change.click();
    await sleep(300);
    document.querySelector(".nkp-pop .fk-go").click();
    await sleep(700);
    r.posts = s.posts; r.reserved = v.strip(); r.stillThere = v.src() === r.src0;
    s.move = move("stopped");
    await sleep(1800);
    r.moving = v.strip();
    v.gone();
    await sleep(700);
    r.gone = { frame: v.src(), term: v.term(), text: v.note() + " " + v.chat() };
    v.send("바꾸는 중에 한 말");
    await sleep(2000);
    r.whileMoving = { prompts: s.prompts.slice(), held: v.held(), left: v.input().value };
    r.saidMoving = v.count("바꾸는 중에 한 말");
    land(s, MAC);
    await sleep(2500);
    r.toasts = toasts();                                       // 알림은 4초면 걷힌다
    v.h.update(row("p3", { alive: false }));                  // 목록은 늦다 — 옛 자리 · 중단됨
    await sleep(2500);
    r.after = { strip: v.strip(), src: v.src(), text: v.box.querySelector(".livc-note").textContent, prompts: s.prompts, prior: v.count("앞서 받은 답 p3"), said: v.count("바꾸는 중에 한 말"), reads: s.reads.filter((x) => x.at), logs: s.logs };
    const gets = s.gets;
    await sleep(15000);
    r.asksLater = s.gets - gets; r.term = v.term(); r.restores = s.restores; r.resumed = v.resumed;
    v.done(); return r;
  });
  await scene("p4", async () => {
    const s = server("p4", { move: move("reserved", MAC, { held: { code: "jobs", detail: { jobs: ["/bin/zsh(pgid 77)"] } } }) }), v = mount("p4", row("p4"));
    await sleep(1500);
    const r = { strip: v.strip() }, f = v.frame();
    const c = v.btn("취소"); if (c) c.click();
    await sleep(1000);
    r.after = v.strip(); r.deletes = s.deletes; r.sameFrame = !!f && v.frame() === f;
    v.done(); return r;
  });
  await scene("p5", async () => {
    const s = server("p5", { move: move("starting") }), v = mount("p5", row("p5", { alive: false }));
    await sleep(1500);
    const r = { strip: v.strip(), text: v.note() + " " + v.chat() };
    land(s, MAC);
    await sleep(3000);
    r.after = { strip: v.strip(), src: v.src(), term: v.term() }; r.restores = s.restores;
    v.done(); return r;
  });
  await scene("p6", async () => {
    const s = server("p6", { move: move("reserved") }), v = mount("p6", row("p6"));
    await sleep(1500);
    const r = { picked: await menu(v, "대화로") && await menu(v, "터미널로"), term0: v.term() };
    s.placeDelay = 1500; s.move = move("stopped"); v.gone();   // 화면이 아는 것은 아직 예약이다
    await sleep(200);
    v.send("틈에 한 말");
    await sleep(600);
    Object.assign(r, { restores: s.restores, text: v.note() + " " + v.chat() });
    s.placeDelay = 0;
    await sleep(1200);
    land(s, MAC);
    await sleep(12000);                                        // 말이 들어간 뒤(길어야 8초) 터미널로 넘긴다
    r.src = v.src(); r.restoresAfter = s.restores; r.term = v.term(); r.prompts = s.prompts;
    v.done(); return r;
  });
  await scene("p7", async () => {
    const s = server("p7"), v = mount("p7", row("p7", { alive: false }));
    s.onRestore = async () => { s.move = move("stopped"); await sleep(600); return J({ error: "이 세션을 다른 컴퓨터로 옮기고 있습니다.", moving: true }, 409); };
    await sleep(1500);
    v.send("다른 창에서 바꾸는 사이에 한 말");
    await sleep(2500);
    const r = { strip: v.strip(), toasts: toasts(), held: v.held(), left: v.input().value, prompts: s.prompts.length, restores: s.restores };
    land(s, MAC);
    await sleep(3500);
    r.after = { prompts: s.prompts, restores: s.restores, src: v.src(), strip: v.strip() };
    v.done(); return r;
  });
  await scene("p8", async () => {
    const s = server("p8", { at: MAC, off: true, node: 409, guard: { automatic: true, overdue: true, waiting: "idle" } }), v = mount("p8", row("p8", { at: "n-mac", online: false, alive: false }));
    s.onPost = async () => { await sleep(1500); s.move = move("reserved", C, { sealed: true, held: { code: "cut-off" } }); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    const r = { strip: v.strip() };
    const c = v.btn("중앙에서 이어가기"); if (c) c.click();
    await sleep(50);
    r.at0 = v.strip();
    v.send("누르자마자 한 말");
    await sleep(3500);
    r.posts = s.posts; r.soon = v.strip(); r.held = v.held();
    s.guard = { automatic: true, overdue: true, waiting: null }; s.move = move("starting", C, { lost: true });
    await sleep(2000);
    r.taking = v.strip();
    land(s, C, { lost: true });
    await sleep(2500);
    r.after = { strip: v.strip(), src: v.src(), toasts: toasts(), prior: v.count("앞서 받은 답 p8"), said: v.count("누르자마자 한 말") }; r.restores = s.restores; r.prompts = s.prompts; r.left = v.input().value;
    v.done(); return r;
  });
  await scene("p9", async () => {
    const s = server("p9", { move: move("starting") }), v = mount("p9", row("p9")), r = {};
    await sleep(1500);
    r.f = v.frame();
    s.move = move("starting", C, { id: "m2" });                // 고른 자리에서 못 열어 서버가 가는 곳을 바꿨다
    await sleep(2000);
    r.back = v.strip();
    land(s, C);
    await sleep(2500);
    r.newFrame = !!v.frame() && v.frame() !== r.f; r.src = v.src(); r.toasts = toasts(); r.f = null;
    v.done(); return r;
  });
  await scene("p10", async () => {
    const s = server("p10", { node: 409 }), v = mount("p10", row("p10", { owned: false }));
    await sleep(1500);
    s.at = MAC;
    v.h.update(row("p10", { owned: false, at: "n-mac" }));
    await sleep(20000);                                        // 쉬는 세션의 중앙 기록은 느슨히 묻는다
    const r = { gets: s.gets, src: v.src(), prior: v.count("앞서 받은 답 p10"), logs: s.logs }; v.done(); return r;
  });
  await scene("p11", async () => {
    const s = server("p11", { node: 404 }), v = mount("p11", row("p11"));
    await sleep(1500);
    const r = { picked: await menu(v, "대화로"), chat0: !v.term() };
    s.move = move("stopped"); v.h.update(row("p11", { alive: false }));
    await sleep(2000);
    land(s, MAC);
    await sleep(40000);                                        // 404 세 번 뒤에 물러난다
    r.term = v.term(); r.gets = s.gets; r.strip = v.strip(); r.prior = v.count("앞서 받은 답 p11"); r.logs = s.logs;
    v.done(); return r;
  });
  await scene("p12", async () => {
    const s = server("p12", { move: move("starting") }), v = mount("p12", row("p12"), { hidden: true });
    await sleep(4000);
    const r = { hidden: s.gets };
    v.box.style.display = "flex";
    document.dispatchEvent(new Event("visibilitychange"));     // 가상시간에선 관측기(IO · RO)가 안 돈다 — 보임 판정(web/lib/shown.ts)을 다시 재게 한다
    await sleep(1500);
    r.shown = s.gets; r.strip = v.strip(); v.done(); return r;
  });
  await scene("p13", async () => {
    const s = server("p13", { at: MAC, guard: { automatic: true, overdue: true, waiting: "idle" } }), v = mount("p13", row("p13", { at: "n-mac", online: false }));
    s.onPost = () => J({ error: "이 세션의 파일은 그 컴퓨터에만 있어요", status: "no" }, 409);
    await sleep(1500);
    const c = v.btn("중앙에서 이어가기"); if (c) c.click();
    await sleep(1000);
    const r = { posts: s.posts.length, toasts: toasts(), strip: v.strip(), again: !!v.btn("중앙에서 이어가기") && !v.btn("중앙에서 이어가기").disabled }; v.done(); return r;
  });
  await scene("p14", async () => {
    const s = server("p14", { move: move("stopped") }), v = mount("p14", row("p14"));
    await sleep(1500);
    v.send("맡긴 말");
    await sleep(1500);
    s.move = null;
    await sleep(6000);
    const r = { prompts: s.prompts.map((x) => x.text), restores: s.restores, strip: v.strip(), left: v.input().value };
    v.done(); return r;
  });
  await scene("p15", async () => {
    const s = server("p15"), v = mount("p15", row("p15", { alive: false }));
    s.onRestore = async () => { await sleep(2500); land(s, MAC); return J({ ok: true, already: true, id: "p15" }); };
    await sleep(1500);
    v.send("기다렸다 간 말");
    await sleep(6000);
    const r = { restores: s.restores, src: v.src(), prompts: s.prompts, toasts: toasts(), resumed: v.resumed, strip: v.strip(), left: v.input().value }; v.done(); return r;
  });
  await scene("p16", async () => {
    const first = row("p16", { at: "n-mac" }); delete first.raw.claudeSessionId;
    const s = server("p16", { at: MAC, node: "blind", move: move("starting", C) }), v = mount("p16", first);
    await sleep(2000);
    const r = { prior0: v.count("앞서 받은 답 p16") };
    land(s, C);
    await sleep(4000);
    r.prior = v.count("앞서 받은 답 p16"); r.src = v.src(); v.done(); return r;
  });
  await scene("p17", async () => {
    const s = server("p17"), v = mount("p17", row("p17"));
    s.onPost = () => { s.move = move("reserved"); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    const pop = () => document.querySelector(".nkp-pop");
    const look = () => { const o = pop() && pop().querySelector('.nkp-opt[data-v="n-mac"]'); return o ? { tag: o.querySelector(".nkp-tag").textContent, off: o.querySelector("input").disabled, on: o.querySelector("input").checked, go: !pop().querySelector(".fk-go").disabled, note: pop().querySelector(".nkp-note").textContent, focusIn: pop().contains(document.activeElement) } : null; };
    v.box.querySelector('button[aria-label="더 보기"]').click();
    await sleep(500);
    const b = [...document.querySelectorAll(".v2set .v2set-row")].flatMap((x) => (x.querySelector(".n") && x.querySelector(".n").textContent === "사용하는 컴퓨터" ? [...x.querySelectorAll("button")].filter(vis) : []))[0];
    if (!b) { v.done(); return { noButton: true }; }
    b.click();
    await sleep(300);
    const r = { first: look() };
    s.macWhy = "offline";
    await sleep(2000);
    r.off = look();
    pop().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await sleep(100);
    r.posts0 = s.posts.length; r.open = !!pop();
    s.macWhy = null;
    await sleep(2000);
    r.back = look();
    pop().querySelector('.nkp-opt[data-v="n-mac"] input').click();
    await sleep(100);
    r.chosen = look();
    pop().querySelector('.nkp-opt[data-v="n-mac"] input').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(800);
    r.posts = s.posts; r.closed = !pop(); v.done(); return r;
  });
  await scene("p18", async () => {
    const first = row("p18", { alive: false });
    first.raw.stopNote = { at: 5, why: "asking", harness: "codex", question: { kind: "permission", reappears: true, items: [{ text: "이 명령을 실행할까요?", options: [{ n: 1, label: "예" }] }] } };
    const s = server("p18", { move: move("stopped") }), v = mount("p18", first);
    await sleep(1500);
    const b = [...v.box.querySelectorAll(".sc-stopq button")].find(vis);
    if (b) b.click();
    await sleep(800);
    const r = { btn: b ? b.textContent : "", restores: s.restores, note: v.note() }; v.done(); return r;
  });
  await scene("p19", async () => {
    const s = server("p19", { node: 409 }), v = mount("p19", row("p19"));
    await sleep(1500);
    const r = { picked: await menu(v, "대화로") };
    await sleep(2500);
    const gets = s.gets;
    land(s, MAC);
    await sleep(16000);
    r.asked = s.gets - gets; r.prior = v.count("앞서 받은 답 p19"); r.logs = s.logs; v.done(); return r;
  });
  await scene("p20", async () => {
    const s = server("p20", { macAsleep: true }), v = mount("p20", row("p20")), r = {};
    const pick = async () => { await pickMac(v); await sleep(650); };
    s.onPost = async () => { await sleep(8000); return J({ error: "지금은 컴퓨터를 바꿀 수 없어요. 잠시 뒤 다시 해 주세요", status: "unavailable" }, 409); };
    await sleep(1500); await pick(); r.waking = v.strip();
    await sleep(9000); r.failed = v.strip();
    await sleep(15000); r.stays = v.strip();
    const c = v.btn("닫기"); if (c) c.click(); await sleep(200); r.closed = v.strip();
    s.onPost = async () => { await sleep(3000); s.move = move("reserved"); return J({ ok: true, status: "reserved" }); };
    await pick(); r.again = v.strip(); await sleep(4000); r.reserved = v.strip(); r.posts = s.posts; v.done(); return r;
  });
  const sealed = (o = {}) => move("reserved", MAC, { sealed: true, ...o });
  await scene("p21", async () => {
    const s = server("p21"), v = mount("p21", row("p21")), r = {};
    s.onPost = async () => { await sleep(1500); s.move = sealed(); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    r.term0 = v.term();
    await pickMac(v);
    r.at0 = { term: v.term(), strip: v.strip(), said: s.gets && s.posts.length };
    v.send("누르자마자 한 말");
    await sleep(700);
    r.held = v.held();
    await sleep(2500);
    r.sealed = { term: v.term(), strip: v.strip() };
    s.move = move("stopped"); v.gone();
    await sleep(2000);
    r.left = { term: v.term(), strip: v.strip(), note: v.note() };
    land(s, MAC);
    await sleep(6000);
    Object.assign(r, { term: v.term(), src: v.src(), strip: v.strip(), prompts: s.prompts, restores: s.restores, posts: s.posts, said: v.count("누르자마자 한 말") });
    v.done(); return r;
  });
  await scene("p22", async () => {
    const s = server("p22"), v = mount("p22", row("p22", { alive: false })), r = {};
    s.onPost = async () => { await sleep(1500); s.move = sealed(); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    r.note0 = v.note();
    await pickMac(v);
    r.at0 = { strip: v.strip(), note: v.note() };
    v.send("꺼진 세션에 한 말");
    await sleep(3000);
    r.sealed = { strip: v.strip(), held: v.held(), note: v.note() };
    land(s, MAC);
    v.h.update(row("p22", { at: "n-mac" }));
    await sleep(6000);
    Object.assign(r, { term: v.term(), src: v.src(), strip: v.strip(), prompts: s.prompts, restores: s.restores, said: v.count("꺼진 세션에 한 말") });
    v.done(); return r;
  });
  await scene("p23", async () => {
    const s = server("p23"), v = mount("p23", row("p23")), r = {};
    s.onPost = async () => { await sleep(1500); deliver(s); return J({ error: "그 컴퓨터에 지금 연결할 수 없어요", status: "no" }, 409); };
    await sleep(1500);
    const f = v.frame();
    await pickMac(v);
    r.chat = !v.term();
    v.send("거절되기 전에 한 말");
    await sleep(2000);
    r.toasts = toasts();
    await sleep(10000);
    Object.assign(r, { term: v.term(), strip: v.strip(), same: !!f && v.frame() === f, prompts: s.prompts.map((x) => x.text), restores: s.restores, said: v.count("거절되기 전에 한 말") });
    v.done(); return r;
  });
  await scene("p24", async () => {
    const r = {};
    for (const text of ["", "거절되면 여기서 답할 말"]) {
      const id = text ? "p24b" : "p24a", s = server(id), v = mount(id, row(id, { alive: false }));
      s.onPost = async () => { await sleep(1500); for (const q of s.queue) q.last_error = "session-gone-restorable"; return J({ error: "그 컴퓨터에 지금 연결할 수 없어요", status: "no" }, 409); };
      s.onRestore = () => { deliver(s); return J({ session: { id } }); };
      await sleep(1500);
      await pickMac(v);
      if (text) v.send(text);
      await sleep(8000);
      r[text ? "said" : "quiet"] = { restores: s.restores, prompts: s.prompts.map((x) => x.text), strip: v.strip(), left: v.input().value, shown: text ? v.count(text) : 0, note: v.note(), err: /보내지 못했/.test(v.chat()) };
      v.done();
    }
    return r;
  });
  await scene("p25", async () => {
    const s = server("p25"), v = mount("p25", row("p25", { busy: true })), r = {};
    s.onPost = async () => { await sleep(1500); s.move = move("reserved"); return J({ ok: true, status: "reserved" }); };
    await sleep(1500);
    await pickMac(v);
    r.at0 = { term: v.term(), strip: v.strip() };
    await sleep(3000);
    r.waiting = { term: v.term(), strip: v.strip() };
    s.move = sealed();
    await sleep(2000);
    r.sealed = { term: v.term(), strip: v.strip() };
    v.done(); return r;
  });
  await scene("p26", async () => {
    const s = server("p26", { move: sealed() }), v = mount("p26", row("p26")), r = {};
    await sleep(1500);
    r.before = { term: v.term(), strip: v.strip() };
    const c = v.btn("취소"); if (c) c.click();
    await sleep(1500);
    Object.assign(r, { term: v.term(), strip: v.strip(), deletes: s.deletes }); v.done(); return r;
  });
  await scene("p27", async () => {
    const s = server("p27", { move: move("reserved", MAC, { held: { code: "files", detail: { code: "network" } } }) }), v = mount("p27", row("p27", { alive: false })), r = {};
    s.onRestore = () => { s.move = null; return J({ session: { id: "p27" } }); };
    await sleep(1500);
    r.strip = v.strip();
    v.send("기다리는 예약에 한 말");
    await sleep(3000);
    Object.assign(r, { restores: s.restores, prompts: s.prompts.map((x) => x.text), err: /보내지 못했/.test(v.chat()), left: v.input().value }); v.done(); return r;
  });
  await scene("p28", async () => {                                    // #6909 잠깐 끊긴 것은 말하지 않는다
    server("p28", { at: MAC }); const v = mount("p28", row("p28", { at: "n-mac" })), r = {};
    await sleep(1500); r.chat = await menu(v, "대화로");
    v.h.update(row("p28", { at: "n-mac", online: false })); await sleep(5000); r.blip = v.strip();
    v.h.update(row("p28", { at: "n-mac" })); await sleep(20000); r.back = v.strip();
    v.h.update(row("p28", { at: "n-mac", online: false })); await sleep(15000); r.wait = v.strip();
    await sleep(6000); r.off = v.strip();                            // 목록이 더 오지 않아도 말한다
    v.h.update(row("p28", { at: "n-mac" })); await sleep(500); r.on = v.strip(); v.done(); return r;
  });
  await scene("p29", async () => {                                    // #6909 서버를 새로 올린 직후에 세션을 누른다
    const cut = { at: "n-mac", online: false, settling: true };
    server("p29", { at: MAC }); const v = mount("p29", row("p29", cut)), r = {};
    await sleep(1500); r.open = v.strip();
    v.h.update(row("p29", cut)); await sleep(1500); r.again = v.strip();
    v.h.update(row("p29", { at: "n-mac", online: false })); await sleep(1500); r.chat = await menu(v, "대화로"); await sleep(300); r.off = v.strip();
    v.h.update(row("p29", { at: "n-mac" })); await sleep(500); r.on = v.strip(); v.done(); return r;
  });
  const off = { at: "n-mac", online: false, alive: false }, kept = { automatic: true, overdue: true, waiting: "idle" };
  await scene("p30", async () => {
    const s = server("p30", { at: MAC, off: true, node: 409, guard: kept }), v = mount("p30", row("p30", off)), r = {};
    s.onRestore = () => { deliver(s); return J({ session: { id: "p30" } }); };
    await sleep(1500);
    v.send("꺼진 컴퓨터에 한 말");
    await sleep(3000);
    Object.assign(r, { held: v.held(), restores0: s.restores, left: v.input().value, err: /보내지 못했/.test(v.chat()) });
    s.off = false; s.guard = { ...kept, overdue: false, waiting: null };
    v.h.update(row("p30", { at: "n-mac", alive: false }));
    await sleep(6000);
    Object.assign(r, { restores: s.restores, prompts: s.prompts.map((x) => x.text), said: v.count("꺼진 컴퓨터에 한 말"), toasts: toasts() }); v.done(); return r;
  });
  await scene("p31", async () => {
    const s = server("p31", { at: MAC, macAsleep: true, node: 409, guard: { ...kept, overdue: false, waiting: null } }), v = mount("p31", row("p31", off));
    await sleep(1500);
    v.send("쉬는 격리 실행에 한 말");
    await sleep(3000);
    const r = { restores: s.restores, prompts: s.prompts.map((x) => x.text) }; v.done(); return r;
  });
  await scene("p32", async () => {
    server("p32", { at: MAC, off: true, node: 409, guard: { ...kept, waiting: "idle" }, failed: { id: "m9", to: C, toName: "", detail: { code: "files", detail: { code: "unsafe-path", path: "a:b.txt" }, there: true } } });
    const v = mount("p32", row("p32", off));
    await sleep(1500);
    const r = { why: v.strip() }, c = v.btn("닫기"); if (c) c.click();
    await sleep(100);
    r.closed = v.strip(); v.done(); return r;
  });
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const files = mkdtempSync(path.join(tmpdir(), "session-place-src-"));
const write = (name, text) => { const p = path.join(files, name); writeFileSync(p, text); return p; };
const page = `<!doctype html><html lang="ko"><head><meta charset="utf-8">${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}</head>
<body><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script></body></html>`;
let dom;
try {
  dom = await dumpDom(chrome, { html: page, serve: true, prefix: "session-place-", virtualTimeBudget: 420000, timeoutMs: 90000, args: ["--window-size=1200,900"], copy: [...CSS, write("frame.html", FRAME)] });
} finally { rmSync(files, { recursive: true, force: true }); }
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, name, got) => { if (cond) { pass++; console.log(`ok    ${name}`); } else { fail++; console.log(`FAIL  ${name}\n      got ${JSON.stringify(got)}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stopped = /멈춘|멈춰|중단된|말을 걸면/;
const QUEUED = "컴퓨터를 바꾸고 있습니다. 끝나면 이 말을 전달합니다.";
const NOW = "컴퓨터를 바꾸고 있습니다. 곧 맥북에서 이어 갑니다. 지금 보낸 말도 거기서 답합니다.";
if (R.fatal) check(false, "페이지가 끝까지 돌았다", R.fatal);
const { p1 = {}, p2 = {}, p3 = {}, p4 = {}, p5 = {}, p6 = {}, p7 = {}, p8 = {}, p9 = {}, p10 = {}, p11 = {}, p12 = {}, p13 = {}, p14 = {}, p15 = {}, p16 = {}, p17 = {}, p18 = {}, p19 = {}, p20 = {}, p21 = {}, p22 = {}, p23 = {}, p24 = {}, p25 = {}, p26 = {}, p27 = {}, p28 = {}, p29 = {}, p30 = {}, p31 = {}, p32 = {} } = R;

check(p1.strip === null && p1.gets === 1 && p1.term, "P1 바꿀 수 없는 세션(404) → 줄 없음 · 열 때 한 번만 묻는다", p1);
check(p2.strip === null && p2.gets === 1 && p2.term, "P2 평소 세션 → 줄 없음 · 되묻지 않는다", p2);
check(eq(p3.posts, [{ node: "n-mac" }]) && p3.stillThere === true, "P3 [바꾸기] → 고른 컴퓨터로 한 번 청한다 · 아직 지금 자리에서 쓴다", { posts: p3.posts, no: p3.noButton, threw: p3.threw });
check(p3.reserved && /기다리고 있습니다/.test(p3.reserved.text) && /맥북에서 이어 갑니다/.test(p3.reserved.text) && eq(p3.reserved.btns, ["취소"]), "P3 기다리는 동안 → 한 줄과 [취소]", p3.reserved);
check(p3.moving && /컴퓨터를 바꾸고 있습니다/.test(p3.moving.text) && eq(p3.moving.btns, []), "P3 떠난 뒤 → [취소] 가 없다", p3.moving);
check(p3.gone && p3.gone.frame === "" && !p3.gone.term && !stopped.test(p3.gone.text) && p3.restores === 0 && eq(p3.resumed, []), "P3 옮기는 중 «박스 없음» → 스스로 되살리지 않고 멈춘 세션이라 말하지 않는다", { gone: p3.gone, restores: p3.restores, resumed: p3.resumed });
check(p3.whileMoving && eq(p3.whileMoving.prompts, [{ text: "바꾸는 중에 한 말", at: "", between: true }]) && p3.whileMoving.held === QUEUED && p3.whileMoving.left === "", "P3 그동안 친 말은 곧바로 서버에 맡기고 전달을 기다린다고 보인다", p3.whileMoving);
const a3 = p3.after || { prompts: [] };
check(/node=n-mac/.test(a3.src || "") && !/node=/.test(p3.src0 || "x") && a3.strip === null && p3.term === true && !stopped.test(a3.text), "P3 끝나면 새 액자가 맥북에 붙는다 · 늦은 목록 행이 되돌리지 않는다", { src0: p3.src0, src: a3.src, strip: a3.strip, term: p3.term, text: a3.text });
check(a3.prompts.length === 1 && p3.saidMoving === 1 && a3.said === 1, "P3 끝난 뒤 맡긴 말을 또 보내지 않는다 · 대화에 한 번만 선다", { prompts: a3.prompts, said: [p3.saidMoving, a3.said] });
check(p3.prior === 1 && a3.prior === 1 && (a3.reads || []).length > 0 && a3.reads.every((x) => Number(x.from) > 0) && eq(a3.logs, []), "P3 기록은 새 자리에서 읽던 데부터 잇는다 — 대화가 두 벌 서지 않는다", { prior: [p3.prior, a3.prior], reads: a3.reads, logs: a3.logs });
check((String(p3.toasts || "").match(/맥북에서 이어 갑니다/g) || []).length === 1, "P3 알림은 한 번", p3.toasts);
check(p3.asksLater === 0, "P3 끝난 뒤로는 되묻지 않는다", p3.asksLater);
check(p4.strip && /작업\(zsh\)이 끝나면/.test(p4.strip.text) && p4.after === null && p4.deletes === 1 && p4.sameFrame === true, "P4 [취소] → DELETE 한 번 · 줄이 걷히고 쓰던 터미널은 그대로", p4);
check(p5.strip && /컴퓨터를 바꾸고 있습니다/.test(p5.strip.text) && !stopped.test(p5.text), "P5 도중에 연 화면 → 줄이 서고 멈춘 세션이라 말하지 않는다", { strip: p5.strip, text: p5.text });
check(p5.after && /node=n-mac/.test(p5.after.src) && p5.after.strip === null && p5.after.term && p5.restores === 0, "P5 끝나면 그 자리에 붙는다", { after: p5.after, restores: p5.restores });
check(p6.restores === 0 && p6.restoresAfter === 0 && !stopped.test(p6.text || "멈춘") && /node=n-mac/.test(p6.src || "") && eq(p6.prompts, [{ text: "틈에 한 말", at: "", between: true }]), "P6 예약까지만 들은 화면도 «박스 없음» 에 되살리지 않는다 · 그 틈에 한 말은 서버에 맡긴다", p6);
check(p6.picked && p6.term0 && p6.term === true, "P6 터미널을 골라 보던 사람은 끝나면 터미널로 돌아간다", { picked: p6.picked, term0: p6.term0, term: p6.term });
check(p7.strip && !/옮기고 있습니다|못했/.test(p7.toasts) && p7.left === "" && p7.prompts === 1, "P7 되살리기가 «바꾸는 중» 으로 돌아오면 → 오류가 아니라 기다린다 · 친 말은 그대로", p7);
check(p7.after && eq(p7.after.prompts, [{ text: "다른 창에서 바꾸는 사이에 한 말", at: "", between: true }]) && p7.after.restores === 1 && /node=n-mac/.test(p7.after.src) && p7.after.strip === null, "P7 그 말은 서버에 한 번 맡기고 · 끝나면 새 자리에 붙는다", p7.after);
check(p8.strip && /맥북 연결이 끊겼습니다/.test(p8.strip.text) && eq(p8.strip.btns, ["중앙에서 이어가기"]) && eq(p8.posts, [{ node: "" }]), "P8 끊긴 컴퓨터의 쉬던 세션 → [중앙에서 이어가기]", { strip: p8.strip, posts: p8.posts });
check(p8.at0 && p8.at0.text === NOW.replace("맥북", "중앙 컴퓨터"), "P8 누른 순간부터 끊겼다는 줄 대신 바꾸고 있다고 말한다", p8.at0);
check(p8.soon && /맥북 연결이 끊겼습니다\. 잠시 뒤에도 연결되지 않으면 마지막으로 저장된 곳부터 중앙 컴퓨터에서/.test(p8.soon.text) && eq(p8.soon.btns, ["취소"]) && p8.taking && /이어받고 있습니다/.test(p8.taking.text), "P8 곧 이어받는다고 말하고 · 이어받는 중이면 그렇게 말한다", { soon: p8.soon, taking: p8.taking });
check(p8.restores === 0 && eq(p8.prompts, [{ text: "누르자마자 한 말", at: "n-mac", between: true }]) && p8.held === QUEUED && p8.left === "", "P8 그때 보낸 말은 꺼진 컴퓨터에서 되살리지 않고 서버에 맡긴다", { restores: p8.restores, prompts: p8.prompts, held: p8.held, left: p8.left });
check(p8.after && p8.after.strip === null && p8.after.src && !/node=/.test(p8.after.src) && /맥북 연결이 끊겨 중앙 컴퓨터에서 이어 갑니다/.test(p8.after.toasts) && p8.after.prior === 1 && p8.after.said === 1, "P8 중앙에 붙는다 · 대화는 한 벌", p8.after);
check(p9.back && /세션을 다시 열고 있습니다/.test(p9.back.text) && p9.newFrame === true && p9.src && !/node=/.test(p9.src) && /맥북에서 열지 못해 중앙 컴퓨터에서 이어 갑니다/.test(p9.toasts), "P9 고른 컴퓨터에서 못 열었다 → 원래 자리의 새 터미널에 다시 붙고 그 사실을 말한다", p9);
check(p20.waking && p20.waking.text === "컴퓨터를 켜고 있습니다. 켜지는 대로 맥북에서 이어 갑니다." && eq(p20.waking.btns, []), "P20 꺼 둔 컴퓨터를 고르면 켜는 동안 그렇게 말한다", p20);
check(p20.failed && /바꾸지 못했습니다\. 지금은 컴퓨터를 바꿀 수 없어요/.test(p20.failed.text) && eq(p20.failed.btns, ["닫기"]) && eq(p20.stays, p20.failed) && p20.closed === null, "P20 끝내 못 바꾸면 까닭이 남아 있고 닫을 수 있다", p20);
check(eq(p20.again, p20.waking) && p20.reserved && /기다리고 있습니다/.test(p20.reserved.text) && eq(p20.posts, [{ node: "n-mac" }, { node: "n-mac" }]), "P20 다시 골라 되면 평소의 줄로 바뀐다", p20);
const onMac = (logs) => (logs || []).length > 0 && logs.every((x) => x.node === "n-mac" && Number(x.from) > 0);
check(p10.gets === 0 && /node=n-mac/.test(p10.src || "") && p10.prior === 1 && onMac(p10.logs), "P10 초대받은 사람 → 자리를 묻지 않고 목록을 따라간다 · 그 컴퓨터가 기록을 못 주면(409) 중앙 기록을 읽던 데부터", p10);
check(p11.picked && p11.chat0 && p11.term === false && p11.strip === null, "P11 대화창을 골라 보던 사람은 대화창에 둔다", p11);
check(p11.prior === 1 && onMac(p11.logs), "P11 새 자리의 기록이 아직 없으면(404) 중앙 기록을 읽던 데부터 — 대화는 한 벌", { prior: p11.prior, logs: p11.logs });
check(p12.hidden === 0 && p12.shown > 0 && !!p12.strip, "P12 숨은 화면은 묻지 않다가 보이면 묻는다", p12);
check(p13.posts === 1 && /그 컴퓨터에만 있어요/.test(p13.toasts) && p13.strip && p13.again, "P13 서버가 거절하면 그 이유를 말하고 다시 누를 수 있다", p13);
check(eq(p14.prompts, ["맡긴 말"]) && p14.restores === 0 && p14.strip === null && p14.left === "", "P14 바꾸기가 그만두어지면 줄이 걷히고 맡긴 말을 또 보내지 않는다", p14);
check(p15.restores === 1 && /node=n-mac/.test(p15.src || "") && eq(p15.prompts, [{ text: "기다렸다 간 말", at: "n-mac", between: false }]) && /^맥북에서 이어 갑니다\.$/.test(p15.toasts.trim()) && eq(p15.resumed, []) && p15.strip === null && p15.left === "", "P15 바꾸기가 끝나기를 기다린 되살리기 → 새 자리에 붙고 말은 한 번 간다", p15);
check(p16.prior0 === 0 && p16.prior === 1 && p16.src && !/node=/.test(p16.src), "P16 기록 자리를 모르던 화면 → 새 자리에서 대화를 찾아 그린다", p16);
check(p17.first && p17.first.on && p17.first.go && p17.first.focusIn && p17.off && p17.off.tag === "꺼져 있음" && p17.off.off && !p17.off.go && p17.off.focusIn && /바꿀 수 있는 컴퓨터가 없습니다/.test(p17.off.note) && p17.posts0 === 0 && p17.open, "P17 창이 떠 있는 동안 꺼진 컴퓨터 → 까닭과 함께 잠기고 Enter 로도 못 고른다", { first: p17.first, off: p17.off, posts0: p17.posts0, open: p17.open, no: p17.noButton, threw: p17.threw });
check(p17.back && !p17.back.off && !p17.back.on && !p17.back.go && p17.chosen && p17.chosen.on && p17.chosen.go && eq(p17.posts, [{ node: "n-mac" }]) && p17.closed, "P17 다시 켜지면 직접 골라 Enter 로 바꾼다 · 한 번만 청한다", { back: p17.back, chosen: p17.chosen, posts: p17.posts, closed: p17.closed });
check(p18.btn && p18.restores === 0 && !/다시 여는 중/.test(p18.note), "P18 바꾸는 중에 누른 [다시 열기] 도 되살리지 않는다", p18);
check(p19.picked && p19.asked === 0 && p19.prior === 1 && onMac(p19.logs), "P19 기록이 먼저 자리를 알렸다 → 중앙 기록을 읽던 데부터 · 대화는 한 벌", p19);
const line = (x, text, btns) => !!x && !!x.strip && x.strip.text === text && eq(x.strip.btns, btns);
check(p21.term0 && line(p21.at0, NOW, []) && p21.at0.term === false && p21.held === QUEUED, "P21 쉬는 세션 → 누르자마자 대화창과 바꾸고 있다는 줄 · 그때 보낸 말은 새 자리를 기다린다", p21);
check(line(p21.sealed, NOW, ["취소"]) && p21.sealed.term === false && line(p21.left, NOW, []) && !stopped.test(p21.left.note), "P21 서버가 받은 뒤에도 같은 말 · 떠나기 전까지 [취소]", { sealed: p21.sealed, left: p21.left });
check(p21.term === true && /node=n-mac/.test(p21.src || "") && p21.strip === null && eq(p21.prompts, [{ text: "누르자마자 한 말", at: "", between: true }]) && p21.restores === 0 && p21.said === 1 && eq(p21.posts, [{ node: "n-mac" }]), "P21 도착하면 터미널로 돌아간다 · 말은 한 번", p21);
check(stopped.test(p22.note0 || "") && line(p22.at0, NOW, []) && !stopped.test(p22.at0.note) && line(p22.sealed, NOW, ["취소"]) && p22.sealed.held === QUEUED, "P22 꺼진 세션 → 누르자마자 바꾸고 있다고 말하고 멈췄다는 안내를 걷는다", p22);
check(p22.restores === 0 && eq(p22.prompts, [{ text: "꺼진 세션에 한 말", at: "", between: true }]) && /node=n-mac/.test(p22.src || "") && p22.term === true && p22.strip === null && p22.said === 1, "P22 옛 자리에서 되살리지 않는다 · 말은 한 번 · 도착하면 터미널로", p22);
check(p23.chat && p23.term === true && p23.same && p23.strip === null && /지금 연결할 수 없어요/.test(p23.toasts || "") && eq(p23.prompts, ["거절되기 전에 한 말"]) && p23.restores === 0 && p23.said === 1, "P23 거절되면 쓰던 터미널로 돌아간다 · 그 사이 한 말은 한 번", p23);
check(p24.quiet && p24.quiet.restores === 0 && p24.quiet.strip === null && stopped.test(p24.quiet.note), "P24 꺼진 세션이 거절되면 말이 없을 때는 되살리지 않는다", p24.quiet);
check(p24.said && p24.said.restores === 1 && eq(p24.said.prompts, ["거절되면 여기서 답할 말"]) && p24.said.left === "" && p24.said.shown === 1 && !p24.said.err, "P24 기다리던 말이 있으면 원래 자리에서 다시 열어 전한다 · 다시 맡기지 않는다", p24.said);
check(p25.at0 && p25.at0.term && p25.at0.strip === null && p25.waiting && p25.waiting.term && /기다리고 있습니다/.test((p25.waiting.strip || {}).text) && line(p25.sealed, NOW, ["취소"]) && p25.sealed.term === false, "P25 답하는 중에 고르면 터미널을 그대로 쓰다가 입력이 막히면 대화창으로", p25);
check(p26.before && p26.before.term === false && p26.term === true && p26.strip === null && p26.deletes === 1, "P26 입력이 막힌 뒤 [취소] → 쓰던 터미널로 돌아간다", p26);
check(p28.chat && [p28.blip, p28.back, p28.wait, p28.on].every((x) => x === null) && p28.off && /맥북 연결이 끊겼습니다/.test(p28.off.text), "P28 잠깐 끊긴 컴퓨터는 말하지 않는다 · 20초 이어지면 말하고 돌아오면 걷는다", p28);
check([p29.open, p29.again].every((x) => !/끊겼/.test(x?.text || "")) && /맥북 연결이 끊겼습니다/.test(p29.off?.text || "") && p29.on === null, "P29 서버가 다시 뜬 직후에 연 세션은 끊겼다고 하지 않는다 · 정말 안 돌아오면 말한다", p29);
check(p27.strip && /기다리고 있습니다/.test(p27.strip.text) && p27.restores === 1 && eq(p27.prompts, ["기다리는 예약에 한 말"]) && !p27.err && p27.left === "", "P27 안 막힌 예약이 기다리는 꺼진 세션은 말을 걸면 되살아난다", p27);
check(p30.restores0 === 0 && /^전달 대기 중입니다\. 다른 컴퓨터에서 이어 가거나/.test(p30.held || "") && p30.left === "" && !p30.err, "P30 꺼진 컴퓨터의 세션에 한 말은 되돌려 보내지 않고 서버에 맡긴다", p30);
check(p30.restores === 1 && eq(p30.prompts, ["꺼진 컴퓨터에 한 말"]) && p30.said === 1, "P30 그 컴퓨터가 돌아오면 거기서 다시 열어 전한다 · 말은 한 번", p30);
check(p32.why && /바꾸지 못했습니다\. 다른 컴퓨터에서 만들 수 없는 이름의 파일이 있습니다: a:b\.txt\./.test(p32.why.text) && eq(p32.why.btns, ["닫기"]) && p32.closed && /맥북 연결이 끊겼습니다/.test(p32.closed.text) && eq(p32.closed.btns, ["중앙에서 이어가기"]),
  "P32 고른 곳이 받지 못한 까닭이 끊겼다는 줄보다 먼저다", p32);
check(p31.restores === 1, "P31 쓰지 않아 꺼 둔 격리 실행은 평소처럼 되살린다", p31);
check(!(R.pageErrors || []).length, "E 페이지 오류 없음", R.pageErrors);
console.log(`\nsession-place-runtime: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
