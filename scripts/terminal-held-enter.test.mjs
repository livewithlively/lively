// #6933 — 담당이 바뀌어 다시 열어야 하는 대화의 터미널에서 Enter를 치면 서버가 넘기지 않고 알려 온다(서버의 submit-gate).
//  화면은 까닭과 할 일을 보이고, 그 신호를 터미널 글로 그리지 않는다. connectNow 를 그대로 돌려 본다.
// 실행: npm run build && node scripts/terminal-held-enter.test.mjs
import assert from "node:assert/strict";
import { importTerminalModule } from "./standalone-terminal-env.mjs";

const def = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), bytes = (s) => new TextEncoder().encode(s).buffer;
class Node {
  nodeType = 1;
  constructor() { this.kids = []; this.style = {}; this.dataset = {}; this.className = ""; this.offsetHeight = 0; }
  append(...k) { this.kids.push(...k.filter((x) => x != null)); }
  setAttribute() { /* noop */ } addEventListener() { /* noop */ } removeEventListener() { /* noop */ } remove() { this.gone = true; }
  querySelector() { return null; }
  get said() { return (this.textContent ?? "") + this.kids.map((k) => (typeof k === "string" ? k : k.said ?? k.textContent ?? "")).join(" "); }
}
const HELD = '{"t":"held"}\n';   // 서버가 보내는 글자 그대로(src/terminal/submit-gate.ts)
let sock;
class FakeWs {
  constructor() { sock = this; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: bytes("\x1bP1000p%begin 1 1 0\r\n%end 1 1 0\r\n") }); }, 1); }
  send() { /* noop */ }
  close() { this.readyState = 3; }
}
const mod = await importTerminalModule({ search: "?session=box-held-00000001" });
const body = new Node(), screen = [];
Object.assign(document, { body, createElement: () => new Node(), createTextNode: (t) => { const n = new Node(); n.textContent = t; return n; }, querySelector: () => null, getElementById: () => null });
def("WebSocket", FakeWs); def("matchMedia", () => ({ matches: false })); def("requestAnimationFrame", (f) => setTimeout(f, 0));
def("fetch", async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({}), text: async () => "{}" }));
mod.__injectRefsForTest({
  term: { cols: 80, rows: 24, options: {}, modes: { mouseTrackingMode: "none" }, buffer: { active: { type: "normal", length: 0, baseY: 0, viewportY: 0, getLine: () => null } }, write: (s) => screen.push(s), refresh() { /* noop */ }, resize() { /* noop */ }, focus() { /* noop */ } },
  fit: { fit() { /* noop */ }, proposeDimensions: () => ({ cols: 80, rows: 24 }) }, statusEl: { textContent: "", className: "" }, termMeta: { harness: "claude", termUi: {} },
});
await mod.connectNow(); await sleep(30);

assert.equal(body.kids.length, 0);
sock.onmessage({ data: HELD });
const said = body.kids.map((k) => k.said).join(" ");
for (const part of ["담당이 바뀌어 보내지 않았습니다", "세션 담당에서 대화를 다시 열어야 합니다", "쓴 글은 입력칸에 남아 있으니"]) assert.ok(said.includes(part), `화면에 «${part}» 가 있어야 한다: ${said}`);
console.log("ok  Enter를 넘기지 않은 까닭과 할 일을 보인다");
sock.onmessage({ data: bytes("%output %1 AFTER\r\n") });
assert.equal(screen.join(""), "AFTER");
console.log("ok  신호는 터미널 글로 그리지 않고, 뒤에 온 출력은 그대로 그린다");
process.exit(0);
