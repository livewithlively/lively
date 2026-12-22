// #5577 — 윈도우 노드(psmux) 세션을 «터미널로 보기» 로 열면 빈 화면만 남던 버그.
//
//  실측(2026-12-22 · psmux 3.3.7 · 살아 있는 Claude 세션): 상태는 `alt=1 cmd=bash` 로 온다 — psmux 는 AI 가 도구를 돌리는 동안
//   pane_current_command 로 **그 자식**을 답한다. 화면은 그것을 «셸 팬» 으로 읽어 capture-pane 을 걸었고, psmux 는 %begin 만 보낸 뒤
//   제어 스트림을 통째로 멈췄다(이후 %output 0건 · 크기 변경 무응답). 같은 세션에 캡처 없이 크기만 바꾸면 화면 전체가 다시 왔다.
//
//  여기는 connectNow 를 그대로 돌려(가짜 WebSocket 뒤의 가짜 psmux) **무엇을 보내고 화면에 무엇이 남는가**를 본다.
//   P1~P4 AI 세션은 포그라운드가 셸로 보여도 캡처하지 않고 다시 그리게 한다      P5·P6 셸 세션은 종전대로 캡처로 복원한다
//   P7 셸 세션에서 사람이 띄운 전체 화면 앱                                      P8~P10 그래도 멈추면 캡처 없이 한 번 다시 붙는다
//   P11 늦게 온 캡처 · P12 tmux 는 종전 그대로
// 실행: npm run build && node scripts/terminal-psmux-restore.test.mjs
import assert from "node:assert/strict";
import { importTerminalModule } from "./standalone-terminal-env.mjs";

const LOST_MS = 150;                       // 제품은 2.5초 — 시험은 줄여서 돈다
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = new TextEncoder();
const def = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });

/** 세션 하나를 열고 settle 만큼 기다린 뒤 관측을 돌려준다.
 *  pane: 상태로 답할 값. onCap: "ok"(캡처를 준다) | "freeze"(%begin 뒤 스트림이 멈춘다) | 숫자(그 ms 뒤에 준다). */
async function open({ harness, mux = "psmux", alt = 0, cmd, flags = "any= btn= std= sgr=", onCap = "ok", settle = 500 }) {
  const socks = [];
  const screen = [];
  let focused = 0;
  class FakeWs {
    constructor() {
      this.readyState = 0; this.sent = []; this.frozen = false; this.h = 0; socks.push(this);
      setTimeout(() => { this.readyState = 1; this.onopen?.(); this.emit("\x1bP1000p%begin 1 1 0\r\n%end 1 1 0\r\n"); }, 1);
    }
    emit(s) { if (this.readyState === 1 && !this.frozen) this.onmessage?.({ data: enc.encode(s).buffer }); }
    send(raw) {
      const m = JSON.parse(raw); this.sent.push(m);
      if (this.frozen) return;                // 멈춘 스트림은 뒤에 온 명령에 아무 답도 하지 않는다
      const state = () => this.emit(`%begin 2 2 1\r\n__LTSTATE__ mux=${mux} alt=${alt} ${flags} cx=0 cy=0 cmd=${cmd}\r\n%end 2 2 1\r\n`);
      if (m.t === "st") setTimeout(state, 1);
      if (m.t === "cap") setTimeout(() => {
        state();
        if (onCap === "freeze") { this.emit("%begin 3 3 1\r\n"); this.frozen = true; return; }
        setTimeout(() => this.emit("%begin 3 3 1\r\nCAPTURED\r\n%end 3 3 1\r\n"), typeof onCap === "number" ? onCap : 1);
      }, 1);
      //  전체 화면 앱은 크기가 바뀌면 전부 다시 그린다(실측 — 82x34 로 줄이자 14KB 가 왔다).
      if (m.t === "r") { if (this.h && this.h !== m.r) this.emit("%output %1 REPAINT\r\n"); this.h = m.r; }
    }
    close() { if (this.readyState >= 2) return; this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1005 }), 1); }
  }
  const mod = await importTerminalModule({ search: "?session=t-5577" });
  def("WebSocket", FakeWs);
  def("fetch", async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({}), text: async () => "{}" }));
  def("requestAnimationFrame", (f) => setTimeout(f, 0));
  def("matchMedia", () => ({ matches: false }));
  const term = {
    cols: 80, rows: 24, options: {}, modes: { mouseTrackingMode: "none" },
    buffer: { active: { type: "normal", length: 0, baseY: 0, viewportY: 0, getLine: () => null } },
    write: (s) => screen.push(s), refresh() { /* noop */ }, resize() { /* noop */ }, focus() { focused++; },
  };
  mod.__injectRefsForTest({
    term, fit: { fit() { /* noop */ }, proposeDimensions: () => ({ cols: 80, rows: 24 }) },
    statusEl: { textContent: "", className: "" }, captureLostMs: LOST_MS,
    termMeta: harness === undefined ? null : { harness, termUi: {} },
  });
  await mod.connectNow();
  await sleep(settle);
  const out = {
    socks: socks.length, focused,
    caps: socks.map((s) => s.sent.filter((m) => m.t === "cap").length),
    lastCaps: socks.at(-1).sent.filter((m) => m.t === "cap").length,
    text: screen.join(""),
  };
  for (const s of socks) { s.onclose = null; s.close(); }
  return out;
}

let pass = 0;
const row = async (name, opts, want) => {
  const got = await open(opts);
  for (const [k, v] of Object.entries(want)) {
    if (k === "shows") assert.ok(got.text.includes(v), `${name}: 화면에 ${v} 가 있어야 한다 — ${JSON.stringify(got)}`);
    else assert.deepEqual(got[k], v, `${name}: ${k} — ${JSON.stringify(got)}`);
  }
  pass++; console.log(`ok  ${name}`);
};
const failed = [];
const check = (...a) => row(...a).catch((e) => { failed.push(a[0]); console.log(`not ok  ${e.message}`); });

const repaint = { socks: 1, caps: [0], shows: "REPAINT" };
await check("P1 Claude 세션 · 도구 실행 중(alt=1 cmd=bash) — 신고된 상태", { harness: "claude", alt: 1, cmd: "bash", onCap: "freeze" }, repaint);
await check("P2 Claude 세션 · 일반 화면으로 그리는 판(alt=0 cmd=bash)", { harness: "claude", alt: 0, cmd: "bash", onCap: "freeze" }, repaint);
await check("P3 Codex 세션 · 도구가 powershell.exe", { harness: "codex", alt: 1, cmd: "powershell.exe", onCap: "freeze" }, repaint);
await check("P4 옛 노드 번들(mux 를 안 알려 줌) · Claude 세션 · cmd=cmd", { harness: "claude", mux: "", alt: 1, cmd: "cmd", onCap: "freeze" }, repaint);
await check("P5 셸 세션 · 맨 프롬프트는 캡처로 복원한다", { harness: "shell", cmd: "powershell" }, { socks: 1, shows: "CAPTURED" });
await check("P6 세션 종류를 못 받음 · 맨 프롬프트도 캡처로 복원한다", { cmd: "cmd.exe" }, { socks: 1, shows: "CAPTURED" });
await check("P7 셸 세션에서 사람이 띄운 전체 화면 앱(alt=1 cmd=bash)", { harness: "shell", alt: 1, cmd: "bash", onCap: "freeze" }, repaint);
await check("P8 그래도 멈추면 캡처 없이 다시 붙어 화면을 채운다", { harness: "shell", cmd: "bash", onCap: "freeze", settle: 900 }, { socks: 2, lastCaps: 0, shows: "REPAINT" });
await check("P9 다시 붙기는 한 번이다 — 되풀이하지 않는다", { harness: "shell", cmd: "bash", onCap: "freeze", settle: 1600 }, { socks: 2 });
await check("P10 저절로 다시 붙을 때 초점을 빼앗지 않는다", { harness: "shell", cmd: "bash", onCap: "freeze", settle: 900 }, { socks: 2, focused: 1 });
await check("P11 늦게 온 캡처는 기다린다 — 다시 붙지 않는다", { harness: "shell", cmd: "powershell", onCap: LOST_MS - 70 }, { socks: 1, shows: "CAPTURED" });
await check("P12 tmux 는 AI 세션이라도 종전대로 캡처한다", { harness: "claude", mux: "tmux", alt: 1, cmd: "bash", flags: "any=0 btn=0 std=0 sgr=0" }, { socks: 1, shows: "CAPTURED" });

console.log(`\n${pass} passed${failed.length ? ` · ${failed.length} failed` : ""}`);
process.exit(failed.length ? 1 : 0);
