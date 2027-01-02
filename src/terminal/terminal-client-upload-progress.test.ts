// #5361 — 세션 화면(웹터미널) 파일 올리기 진행 표시 회귀 테스트.
// 신고(원준 2026-11-05): 257,607,548 바이트 녹화 mp4 를 세션 화면에 끌어다 놓자 «업로드 중…» 알림이 3초쯤 뜨고 사라졌고,
//  다 올라갈 때까지 아무 표시가 없었다. 올라가는지 몰라 같은 파일을 다시 놓았고, 두 업로드가 같은 이름 uploads/…mp4 로 가서
//  경로가 입력창에 두 번 들어갔다. 원인: toast() 는 2.8초 뒤 무조건 지운다 · fetch PUT 은 업로드 진행률을 주지 않는다 ·
//  겹치지 않는 이름은 다 올라간 파일 목록만 보고 골랐다(올리는 중인 파일은 아직 목록에 없다).
// 사양·엣지 표 — 케이스 이름이 곧 행이다:
//  U1~U6 순수 판정(web/standalone/upload-queue.ts): 같은 파일 표지 · 겹치지 않는 이름 · 장부(세우기·예약·빼기·busy) · 숫자·문장.
//  P1~P19 동작(단독 터미널 모듈 dist/standalone/terminal.js 를 가짜 DOM·가짜 XHR 로): 칸이 3초 뒤에도 남는다 · 퍼센트 ·
//   다 보낸 뒤 «마무리»(경계 크기·크기-1) · 끝나면 경로 한 번 + 즉시 걷힘 · 본문 없는 응답 폴백 · 같은 파일 다시 놓기 차단 ·
//   같은 이름 예약(목록 실패 포함) · 취소 · 실패 이유 · 네트워크 · 창 닫기 경고 · 데스크톱 앱 예외 · 여러 파일 · 기다리는 파일
//   취소 · 끝난 뒤 다시 놓기 · 폰 자리 · 파일 탐색기 · 요청 머리 · 판이 서기 전 붙여넣기 · 진행률 없는 XHR.
//  U7~U9·N1~N14 (#6694) 경로를 먼저 넣고 올린다: 붙여넣은 이미지의 이름·폴더 잇기·Enter 맡기(순수) · 붙여넣기 이벤트 안에서 곧바로
//   들어간다 · 다 올라가도 다시 안 넣는다 · 여러 파일 · 폴더를 모르면 종전대로 · 맡은 Enter 의 순서·취소·실패 · 폰 글 상자.
//   P1~P19 의 서버는 폴더를 모른다고 답한다(옛 노드) — 종전 순서(다 올린 뒤 넣기)가 그대로인지를 지킨다.
// fail-first: TERMJS_MOD=<고치기 전 산출 모듈(HEAD 의 web/standalone 컴파일본)> UPQ_MOD=<없는 경로> 로 돌리면 P11(데스크톱 앱
//  예외 — «걸지 않는다» 는 종전에도 참)을 뺀 전부가 빨간불이다.
// 실행: npm run build && node dist/terminal/terminal-client-upload-progress.test.js
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MOD_URL = pathToFileURL(process.env.TERMJS_MOD || path.resolve(here, "..", "standalone", "terminal.js")).href;
const UPQ_URL = pathToFileURL(process.env.UPQ_MOD || path.resolve(here, "..", "standalone", "upload-queue.js")).href;
let seq = 0;

type Listener = (ev: any) => void;

// 가짜 DOM 노드 — 모듈이 쓰는 만큼만(el() 의 className·textContent·setAttribute·append, 칸의 contains·remove·hidden·style·classList).
class FakeNode {
  tag: string;
  nodeType = 1;
  className = "";
  textContent = "";
  value = "";
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  files: any[] = [];
  hidden = false;
  focused = 0;
  parent: FakeNode | null = null;
  children: any[] = [];
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  cls = new Set<string>();
  ls = new Map<string, Listener[]>();
  classList = {
    add: (c: string): void => { this.cls.add(c); },
    remove: (c: string): void => { this.cls.delete(c); },
    toggle: (c: string, on?: boolean): void => { if (on === false || (on === undefined && this.cls.has(c))) this.cls.delete(c); else this.cls.add(c); },
    contains: (c: string): boolean => this.cls.has(c),
  };
  constructor(tag: string) { this.tag = tag; }
  setAttribute(k: string, v: unknown): void { this.attrs[k] = String(v); }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  addEventListener(type: string, fn: Listener): void { const a = this.ls.get(type) || []; a.push(fn); this.ls.set(type, a); }
  removeEventListener(type: string, fn: Listener): void { const a = this.ls.get(type) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }
  fire(type: string, ev: any = {}): any { ev.target = ev.target || this; for (const fn of [...(this.ls.get(type) || [])]) fn(ev); return ev; }
  click(): void { this.fire("click", { detail: 1, preventDefault() { /* noop */ } }); }
  focus(): void { this.focused++; }
  blur(): void { /* noop */ }
  append(...nodes: any[]): void {
    for (const n of nodes) {
      if (n && n.parent) n.parent.removeChild(n);
      if (n && typeof n === "object") n.parent = this;
      this.children.push(n);
    }
  }
  prepend(...nodes: any[]): void { for (const n of nodes.reverse()) { if (n && typeof n === "object") n.parent = this; this.children.unshift(n); } }
  removeChild(n: any): void { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); n.parent = null; }
  remove(): void { if (this.parent) this.parent.removeChild(this); }
  replaceChildren(...nodes: any[]): void { this.children = []; this.append(...nodes); }
  contains(n: any): boolean { for (let c = n; c; c = c.parent) if (c === this) return true; return false; }
  querySelector(): any { return null; }
  querySelectorAll(): any[] { return []; }
  find(pred: (n: FakeNode) => boolean): FakeNode | null {
    for (const c of this.children) {
      if (!(c instanceof FakeNode)) continue;
      if (pred(c)) return c;
      const d = c.find(pred); if (d) return d;
    }
    return null;
  }
  findAll(pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
    for (const c of this.children) { if (c instanceof FakeNode) { if (pred(c)) out.push(c); c.findAll(pred, out); } }
    return out;
  }
  /** 이 노드 아래 글 전부(브라우저 textContent 처럼 자손을 잇는다). */
  text(): string { return this.textContent + this.children.map((c: any) => (c instanceof FakeNode ? c.text() : (c && c.textContent) || "")).join(""); }
}

// 가짜 XHR — 보낸 요청을 남기고, 시험이 진행률·응답·끊김을 손으로 일으킨다.
class FakeXHR {
  method = ""; url = ""; headers: Record<string, string> = {}; body: any = null;
  status = 0; responseText = "";
  upload: { onprogress: ((ev: any) => void) | null } | undefined = { onprogress: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null; onloadend: (() => void) | null = null;
  aborted = false; settled = false;
  static sink: (x: FakeXHR) => void = () => { /* makeCtx 가 갈아 끼운다 */ };
  static noUpload = false;
  constructor() { if (FakeXHR.noUpload) this.upload = undefined; }
  open(m: string, u: string): void { this.method = m; this.url = u; }
  setRequestHeader(k: string, v: string): void { this.headers[k] = v; }
  send(b: any): void { this.body = b; FakeXHR.sink(this); }
  abort(): void { if (this.settled) return; this.settled = true; this.aborted = true; this.onabort?.(); this.onloadend?.(); }
  progress(loaded: number, total = Number(this.body && this.body.size) || 0): void { this.upload?.onprogress?.({ lengthComputable: true, loaded, total }); }
  respond(status: number, json: unknown): void {
    if (this.settled) return;
    this.settled = true; this.status = status; this.responseText = json == null ? "" : JSON.stringify(json);
    this.onload?.(); this.onloadend?.();
  }
  netFail(): void { if (this.settled) return; this.settled = true; this.onerror?.(); this.onloadend?.(); }
}

interface Harness {
  mod: any;
  zone: FakeNode;             // 터미널 판(#panes) — 칸이 여기 선다
  main: FakeNode;             // #main — 폰 입력 바가 붙는 곳
  explorer: FakeNode;
  body: FakeNode;
  xhrs: FakeXHR[];            // 나간 올리기(PUT)
  puts: () => string[];       // 나간 PUT 의 URL(XHR·fetch 어느 길이든 — 고치기 전 모듈은 fetch 로 보낸다)
  lsCalls: () => number;      // 겹치는 이름을 보려고 목록을 읽은 횟수(배선 확인)
  sent: string[];             // PTY 로 나간 바이트
  toasts: () => string[];     // body 에 직접 뜬 알림 글
  winL: Map<string, Listener[]>;
  ls: string[];               // uploads/ 목록(이미 있는 이름)
}

interface CtxOpts { dir?: string; mobile?: boolean; desktopApp?: boolean; token?: string; lsFail?: boolean; noPanes?: boolean; noUploadProp?: boolean }

async function makeCtx(opts: CtxOpts = {}): Promise<Harness> {
  const g: any = globalThis;
  const def = (k: string, v: unknown): void => { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }); };
  const winL = new Map<string, Listener[]>();
  const sent: string[] = [];
  const xhrs: FakeXHR[] = [];
  const fetchPuts: string[] = [];
  let lsN = 0;
  const ls: string[] = [];
  const body = new FakeNode("body");
  //  파일 탐색기 목록 자리(loadDir 가 그린다 — 탐색기에 놓으면 먼저 목록을 연다).
  const byId: Record<string, FakeNode> = { "exp-list": new FakeNode("div"), "exp-path": new FakeNode("div") };
  def("window", g); def("self", g);
  def("livelyDesktop", opts.desktopApp ? { platform: "darwin" } : undefined);
  def("addEventListener", (type: string, fn: Listener) => { const a = winL.get(type) || []; a.push(fn); winL.set(type, a); });
  def("removeEventListener", (type: string, fn: Listener) => { const a = winL.get(type) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); });
  def("document", {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text, parent: null }),
    body,
    getElementById: (id: string) => byId[id] || null,
    querySelector: () => null,
    addEventListener() { /* noop */ }, removeEventListener() { /* noop */ },
    title: "", hidden: false,
  });
  def("navigator", { platform: "Win32", vendor: "Google Inc.", userAgent: "Mozilla/5.0 Chrome/126", userActivation: { isActive: false }, clipboard: {} });
  def("location", { search: "?session=t-5361" + (opts.mobile ? "&mobile=1" : ""), pathname: "/ui/terminal.html", protocol: "https:", host: "test", origin: "https://test", href: "https://test/ui/terminal.html" });
  const store: Record<string, string> = {};
  if (opts.token) store["lively_ui_token"] = opts.token;
  def("localStorage", { getItem: (k: string) => (k in store ? store[k] : null), setItem(k: string, v: string) { store[k] = v; }, removeItem(k: string) { delete store[k]; } });
  const session: Record<string, string> = {};
  def("sessionStorage", { getItem: (k: string) => (k in session ? session[k] : null), setItem(k: string, v: string) { session[k] = String(v); }, removeItem(k: string) { delete session[k]; } });
  def("isSecureContext", true);
  def("WebSocket", class { /* not used */ });
  def("ResizeObserver", class { observe() { /* noop */ } });
  def("BroadcastChannel", class { onmessage = null; });
  def("matchMedia", () => ({ matches: false, addEventListener() { /* noop */ } }));
  def("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
  def("scrollTo", () => { /* noop */ });
  def("TERMJS_BUILD", "test");
  //  목록(겹치는 이름 확인)은 ls 로 답한다(lsFail 이면 404 — 폴더 없음). 고치기 전 모듈은 PUT 을 fetch 로 보낸다 — 그 길은 세기만 하고 끝내지 않는다.
  def("fetch", (url: unknown, o?: any) => {
    const method = String((o && o.method) || "GET").toUpperCase();
    if (String(url).includes("/api/ui/v6/shell-prefs")) {   // 계정에 저장한 화면 설정(#6919)
      if (method === "POST") Object.assign(account, JSON.parse(o.body).patch);
      return Promise.resolve({ ok: !accountDown, status: accountDown ? 503 : 200, json: async () => accountDown ? { error: "x" } : { prefs: { ...account } } });
    }
    if (method === "GET" && /\/upload-root(\?|$)/.test(String(url)) && opts.dir) return Promise.resolve({ ok: true, status: 200, json: async () => ({ dir: opts.dir }) });
    if (method === "GET") {
      lsN++;
      if (opts.lsFail) return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: "디렉터리 없음" }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: ls.map((name) => ({ name, type: "file" })) }) });
    }
    fetchPuts.push(String(url));
    return new Promise(() => { /* 끝나지 않는다 */ });
  });
  FakeXHR.sink = (x) => { xhrs.push(x); };
  FakeXHR.noUpload = !!opts.noUploadProp;
  def("XMLHttpRequest", FakeXHR);

  const mod: any = await import(`${MOD_URL}?n=${++seq}`);
  const zone = new FakeNode("div");
  const main = new FakeNode("div");
  main.append(zone);
  const explorer = new FakeNode("aside");
  mod.__injectRefsForTest({
    ws: { readyState: 1, send: (s: string) => { try { sent.push(JSON.parse(s).d); } catch (_) { sent.push(s); } } },
    term: { cols: 80, rows: 24, textarea: new FakeNode("textarea"), modes: {}, buffer: { active: { type: "normal", length: 0, baseY: 0, cursorX: 0, cursorY: 0, getLine: () => null } } },
    fit: null,
    panesEl: opts.noPanes ? null : zone,
    explorerEl: explorer,
  });
  return {
    mod, zone, main, explorer, body, xhrs, sent, winL, ls,
    puts: () => [...xhrs.filter((x) => x.method === "PUT").map((x) => x.url), ...fetchPuts],
    lsCalls: () => lsN,
    toasts: () => body.children.filter((c: any) => c instanceof FakeNode && c.tag === "div" && c.className !== "upq").map((c: any) => c.text()),
  };
}

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, what: string, tries = 100): Promise<void> {
  for (let i = 0; i < tries && !pred(); i++) await tick();
  assert.ok(pred(), `기다렸지만 오지 않았다: ${what}`);
}
// 파일 흉내 — 브라우저 File 에서 모듈이 읽는 것만.
const file = (name: string, size: number, lastModified = 1_762_300_000_000, type = "video/mp4"): any => ({ name, size, lastModified, type });
const REC_NAME = "GMT20261105-021343_Recording_1920x1112.mp4";
const REC = (): any => file(REC_NAME, 257_607_548);
// 터미널에 끌어다 놓았다.
const dropOnTerm = (h: Harness, files: any[]): void => {
  h.zone.fire("drop", { dataTransfer: { types: ["Files"], files }, preventDefault() { /* noop */ } });
};
const panelIn = (root: FakeNode): FakeNode | null => root.find((n) => n.className === "upq");
const panel = (h: Harness): FakeNode | null => panelIn(h.zone);
const rows = (h: Harness, root: FakeNode = h.zone): FakeNode[] => root.findAll((n) => n.className === "upq-row");
const part = (row: FakeNode, cls: string): FakeNode => { const n = row.find((x) => x.className === cls); assert.ok(n, `줄에 ${cls} 가 없다`); return n!; };
const btnOf = (row: FakeNode): FakeNode => part(row, "upq-btn");
const pathsSent = (h: Harness): string[] => h.sent.filter((d) => /uploads[\\/]/.test(d));
const guards = (h: Harness): number => (h.winL.get("beforeunload") || []).length;

// ── 미니 async 러너 ──
const tests: Array<[string, () => Promise<void> | void]> = [];
const t = (name: string, fn: () => Promise<void> | void): void => { tests.push([name, fn]); };

// ── U: 순수 판정 ─────────────────────────────────────────────────────────────
t("U1 같은 파일 표지 — 이름·크기·수정 시각·폴더가 모두 같아야 같은 파일이다 · 빈 값도 오류 없이", async () => {
  const q = await import(UPQ_URL);
  const a = file("a.mp4", 10, 111);
  assert.equal(q.uploadKey(a, "uploads"), q.uploadKey({ ...a }, "uploads"), "같은 값이면 같은 표지");
  assert.notEqual(q.uploadKey(a, "uploads"), q.uploadKey({ ...a, name: "b.mp4" }, "uploads"), "이름");
  assert.notEqual(q.uploadKey(a, "uploads"), q.uploadKey({ ...a, size: 11 }, "uploads"), "크기");
  assert.notEqual(q.uploadKey(a, "uploads"), q.uploadKey({ ...a, lastModified: 112 }, "uploads"), "수정 시각");
  assert.notEqual(q.uploadKey(a, "uploads"), q.uploadKey(a, "docs"), "폴더");
  assert.equal(typeof q.uploadKey({}, ""), "string", "빈 값");
  assert.equal(typeof q.uploadKey(null, ""), "string", "null");
});
t("U2 겹치지 않는 이름 — 비면 그대로 · 있으면 -2 · -2 도 있으면 -3 · 확장자 없음 · 점으로 시작 · 점 여럿", async () => {
  const q = await import(UPQ_URL);
  const S = (...a: string[]): Set<string> => new Set(a);
  assert.equal(q.freeUploadName("a.png", S()), "a.png");
  assert.equal(q.freeUploadName("a.png", S("a.png")), "a-2.png");
  assert.equal(q.freeUploadName("a.png", S("a.png", "a-2.png")), "a-3.png");
  assert.equal(q.freeUploadName("README", S("README")), "README-2");
  assert.equal(q.freeUploadName(".env", S(".env")), ".env-2");
  assert.equal(q.freeUploadName("a.tar.gz", S("a.tar.gz")), "a.tar-2.gz");
});
t("U3 장부 세우기 — 올리는 중 같은 파일은 새로 세우지 않고 그 일을 돌려준다 · 다른 폴더는 따로 · 빼면 다시 세운다", async () => {
  const q = await import(UPQ_URL);
  const b = new q.UploadBook();
  const f = file("a.mp4", 10, 111);
  const first = b.claim(f, "uploads", "a.mp4");
  assert.equal(first.dup, false);
  const again = b.claim({ ...f }, "uploads", "a.mp4");
  assert.equal(again.dup, true);
  assert.equal(again.job, first.job, "이미 올라가는 그 일");
  assert.equal(b.claim(f, "docs", "a.mp4").dup, false, "다른 폴더로는 따로 올린다");
  b.release(first.job);
  const third = b.claim(f, "uploads", "a.mp4");
  assert.equal(third.dup, false, "끝난 뒤 다시 놓으면 새로 올린다");
  assert.notEqual(third.job.id, first.job.id);
});
t("U4 이름 예약 — 함께 올라가는 같은 이름은 -2 · 잠정 이름은 막지 않는다 · 다른 폴더 · 목록+예약 · 뺀 이름은 풀린다 · 취소된 일은 예약하지 않는다", async () => {
  const q = await import(UPQ_URL);
  const b = new q.UploadBook();
  const A = b.claim(file("x.png", 1, 1), "uploads", "x.png").job;
  const B = b.claim(file("x.png", 2, 2), "uploads", "x.png").job;     // 같은 이름 · 다른 파일
  assert.equal(b.reserve(A, []), "x.png", "앞 것은 원래 이름(뒤 것의 잠정 이름은 막지 않는다)");
  assert.equal(b.reserve(B, []), "x-2.png", "올리는 중인 이름은 예약이다");
  const C = b.claim(file("x.png", 3, 3), "docs", "x.png").job;
  assert.equal(b.reserve(C, []), "x.png", "다른 폴더");
  const D = b.claim(file("x.png", 4, 4), "uploads", "x.png").job;
  assert.equal(b.reserve(D, ["x-3.png"]), "x-4.png", "서버 목록과 예약을 함께 피한다");
  b.release(A);
  const E = b.claim(file("x.png", 5, 5), "uploads", "x.png").job;
  assert.equal(b.reserve(E, []), "x.png", "다 올라가 빠진 이름은 풀린다(그 뒤엔 서버 목록이 막는다)");
  const F = b.claim(file("y.png", 6, 6), "uploads", "y.png").job;
  b.release(F);
  b.reserve(F, []);
  assert.equal(F.reserved, false, "취소된 일은 예약하지 않는다");
  const G = b.claim(file("y.png", 7, 7), "uploads", "y.png").job;
  assert.equal(b.reserve(G, []), "y.png");
});
t("U5 busy — 세운 것이 있으면 참 · 다 빼면 거짓(창 닫기 경고의 기준) · 두 번 빼도 무해", async () => {
  const q = await import(UPQ_URL);
  const b = new q.UploadBook();
  assert.equal(b.busy(), false);
  const A = b.claim(file("a", 1, 1), "uploads", "a").job;
  const B = b.claim(file("b", 1, 1), "uploads", "b").job;
  assert.equal(b.busy(), true);
  b.release(A); assert.equal(b.busy(), true, "하나 남았다");
  b.release(B); assert.equal(b.busy(), false);
  b.release(B); assert.equal(b.busy(), false, "두 번 빼도 무해");
});
t("U6 경계 숫자·문장 — 신고 파일 크기 · 단위 경계 · 다 보내기 전엔 100% 가 아니다 · 줄 문장은 어미까지 맺는다", async () => {
  const q = await import(UPQ_URL);
  assert.equal(q.fmtBytes(257_607_548), "245.7MB");
  assert.equal(q.fmtBytes(0), "0B");
  assert.equal(q.fmtBytes(1023), "1023B");
  assert.equal(q.fmtBytes(1024), "1KB");
  assert.equal(q.fmtBytes(1024 ** 3), "1.00GB");
  assert.equal(q.upPercent(0, 100), 0);
  assert.equal(q.upPercent(50, 100), 50);
  assert.equal(q.upPercent(99_999, 100_000), 99, "내림 — 다 보내기 전엔 100 을 말하지 않는다");
  assert.equal(q.upPercent(100, 100), 100);
  assert.equal(q.upPercent(150, 100), 100, "넘쳐도 100");
  const job = (state: string, extra: Record<string, unknown> = {}): any => ({ id: 1, key: "k", dir: "uploads", name: "a", reserved: true, size: 100, loaded: 0, state, error: "", note: "", ...extra });
  const texts = [
    q.upStatusText(job("wait")), q.upStatusText(job("send", { loaded: 40 })), q.upStatusText(job("send", { loaded: 100 })),
    q.upStatusText(job("done")), q.upStatusText(job("done", { note: "경로를 입력창에 넣었습니다." })),
    q.upStatusText(job("fail", { error: "파일이 너무 큽니다(1GB 초과)" })), q.upStatusText(job("fail")), q.upStatusText(job("cancel")),
  ];
  for (const s of texts) assert.match(s, /[다요](\(1GB 초과\))?\.$/, `어미로 끝나지 않은 문장: ${s}`);
  assert.equal(texts[1], "100B 중 40B를 올렸습니다.");
  assert.equal(texts[2], "다 보냈습니다. 저장을 마치는 중입니다.", "다 보냈으면 서버 저장을 기다린다고 말한다");
});

t("U7 클립보드 이름 — 브라우저가 붙인 이름만 바꾼다(사람이 지은 이름은 그대로) · 시각이 밀리초까지", async () => {
  const q = await import(UPQ_URL);
  for (const n of ["image.png", "IMAGE.JPEG", "pasted.png", "blob", "", undefined]) assert.equal(q.isClipboardName(n), true, String(n));
  for (const n of ["shot.png", "image-1.png", "my image.png", "pasted-note.txt", "blob.tar.gz"]) assert.equal(q.isClipboardName(n), false, n);
  assert.equal(q.clipboardImageName(new Date(2026, 11, 2, 3, 4, 5, 6), "png"), "image-20261202-030405-006.png");
});
t("U8 폴더 잇기 — 리눅스 · 윈도우 노드(역슬래시) · 끝 구분자 · 섞인 구분자", async () => {
  const q = await import(UPQ_URL);
  assert.equal(q.joinUploadPath("/w/uploads", "a.png"), "/w/uploads/a.png");
  assert.equal(q.joinUploadPath("/w/uploads/", "a.png"), "/w/uploads/a.png");
  assert.equal(q.joinUploadPath("C:\\w\\uploads", "a.png"), "C:\\w\\uploads\\a.png");
  assert.equal(q.joinUploadPath("C:/w\\uploads", "a.png"), "C:/w\\uploads/a.png");
});
t("U9 Enter 맡기 — 올리는 일이 없으면 안 맡는다 · 둘 다 끝나야 보낸다 · 같은 Enter 는 한 번 · 못 올리면 Enter 만 버린다 · Esc 는 삼키고 Ctrl+C 는 전한다", async () => {
  const q = await import(UPQ_URL);
  let h = new q.EnterHold();
  assert.deepEqual(h.offer("\r"), { act: "pass", send: ["\r"] });
  h.add(1); h.add(2);
  assert.equal(h.offer("a").act, "pass", "글은 그대로 나간다");
  assert.equal(h.offer("\x1b\r").act, "pass", "줄바꿈(Shift+Enter)은 맡지 않는다");
  assert.deepEqual(h.offer("\r"), { act: "hold", send: [] });
  assert.equal(h.offer("\r").act, "queue");
  assert.equal(h.offer("b").act, "queue");
  assert.equal(h.offer("\r").act, "queue");
  assert.deepEqual(h.settle(1, true), { act: "none", send: [] });
  assert.deepEqual(h.settle(1, true), { act: "none", send: [] }, "두 번 끝나도 무해");
  assert.deepEqual(h.settle(2, true), { act: "sent", send: ["\r", "b", "\r"] });
  assert.equal(h.holding(), false);
  h = new q.EnterHold(); h.add(1); h.add(2); h.offer("\r"); h.offer("b"); h.offer("\r");
  assert.deepEqual(h.settle(1, false), { act: "dropped", send: ["b"] }, "친 글은 잃지 않고 Enter 는 전부 버린다");
  assert.deepEqual(h.settle(2, true), { act: "none", send: [] });
  h = new q.EnterHold(); h.add(1); h.offer("\r"); h.offer("b");
  assert.deepEqual(h.offer("\x1b"), { act: "cancel", send: ["b"] });
  assert.equal(h.offer("\r").act, "hold", "거둔 뒤에도 아직 올리는 중이면 다시 맡는다");
  assert.deepEqual(h.offer("\x03"), { act: "cancel", send: ["\x03"] });
});

// ── P: 동작 ──────────────────────────────────────────────────────────────────
t("P1 ★신고 — 큰 파일을 놓으면 터미널 판 오른쪽 아래 칸에 이름·크기가 뜨고, 3초(옛 알림 수명 2.8초)가 지나도 올리는 동안 남는다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.puts().length === 1, "PUT");
  assert.ok(h.lsCalls() >= 1, "배선: 겹치는 이름을 보려고 목록을 읽었다");
  const p = panel(h);
  assert.ok(p, "칸이 떠야 한다");
  assert.equal(p!.parent, h.zone, "칸은 터미널 판(#panes) 안이다");
  const [row] = rows(h);
  assert.equal(part(row, "upq-name").textContent, REC_NAME);
  assert.match(row.text(), /245\.7MB/, "크기를 말한다");
  await tick(3000);
  assert.ok(panel(h) && rows(h).length === 1, "3초가 지나도 칸이 남아 있다(옛 알림은 2.8초 뒤 사라졌다)");
  assert.equal(h.xhrs[0].settled, false, "전제: 아직 올리는 중");
  assert.equal(btnOf(row).textContent, "취소", "올리는 중엔 [취소]");
  assert.equal(btnOf(row).hidden, false);
});
t("P2 진행률 — 보낸 바이트가 오면 퍼센트·막대·«N 중 M를 올렸어요» 가 바뀐다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].progress(128_803_774);
  const [row] = rows(h);
  assert.equal(part(row, "upq-pct").textContent, "50%");
  assert.equal(part(row, "upq-bar").attrs["aria-valuenow"], "50");
  assert.equal(part(row, "upq-bar").children[0].style.width, "50%");
  assert.equal(part(row, "upq-sub").textContent, "245.7MB 중 122.8MB를 올렸습니다.");
});
t("P3 경계 — 크기만큼 다 보냈는데 서버 답이 오기 전엔 «저장을 마치는 중» 이고 [취소]를 감춘다(멈춰도 파일이 남을 수 있는 구간)", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].progress(257_607_548);
  const [row] = rows(h);
  assert.equal(part(row, "upq-pct").textContent, "100%");
  assert.equal(part(row, "upq-sub").textContent, "다 보냈습니다. 저장을 마치는 중입니다.");
  assert.equal(btnOf(row).hidden, true);
  assert.equal(pathsSent(h).length, 0, "서버 답 전엔 경로를 넣지 않는다");
});
t("P3b 경계 — 크기보다 1바이트 덜 보냈으면 99% 이고 [취소]가 보인다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].progress(257_607_547);
  const [row] = rows(h);
  assert.equal(part(row, "upq-pct").textContent, "99%");
  assert.equal(btnOf(row).hidden, false);
  assert.equal(btnOf(row).textContent, "취소");
});
t("P4 끝나면 — 경로가 입력창(PTY)에 정확히 한 번 · 그 순간 줄과 칸이 걷힌다(다 올린 줄을 남기지 않는다 #6526)", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].respond(200, { ok: true, path: "/work/shared/project/5133/uploads/" + REC_NAME });
  await until(() => pathsSent(h).length === 1, "경로 삽입");
  assert.equal(panel(h), null, "경로가 들어간 그 순간 줄과 칸이 걷힌다");
  assert.deepEqual(pathsSent(h), [" '/work/shared/project/5133/uploads/" + REC_NAME + "' "]);
  assert.equal(pathsSent(h).length, 1, "경로는 한 번뿐");
});
t("P4b 서버가 본문 없이 200 으로 답하면 — 종전처럼 상대경로 'uploads/<이름>' 을 넣는다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("shot.png", 10, 1, "image/png")]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].respond(200, null);
  await until(() => pathsSent(h).length === 1, "경로 삽입");
  assert.deepEqual(pathsSent(h), [" 'uploads/shot.png' "]);
});
t("P5 ★신고 — 올리는 중 같은 파일을 다시 놓으면 다시 올리지 않고 «이미 올리고 있는 파일» 이라고 알린다 · 끝나도 경로는 한 번", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.puts().length === 1, "첫 PUT");
  dropOnTerm(h, [REC()]);   // 같은 파일(이름·크기·수정 시각)을 다시 놓았다 — 브라우저는 새 File 객체를 준다
  await tick(30);
  assert.equal(h.puts().length, 1, `두 번째 업로드가 나갔다: ${JSON.stringify(h.puts())}`);
  assert.ok(h.toasts().some((s) => /이미 올리고 있는 파일입니다/.test(s) && s.includes(REC_NAME)), `알림: ${JSON.stringify(h.toasts())}`);
  assert.equal(rows(h).length, 1, "줄도 하나");
  assert.equal(rows(h)[0].cls.has("upq-flash"), true, "이미 올라가는 줄을 짚어 준다");
  h.xhrs[0].respond(200, { path: "/w/uploads/" + REC_NAME });
  await until(() => pathsSent(h).length === 1, "경로");
  await tick(20);
  assert.equal(pathsSent(h).length, 1, "경로가 입력창에 두 번 들어가지 않는다");
});
t("P6 ★신고 — 다른 파일이 같은 이름으로 함께 올라가면 두 번째는 겹치지 않는 이름(-2)으로 간다(목록이 비어 있어도)", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("rec.mp4", 100, 1)]);
  await until(() => h.puts().length === 1, "첫 PUT");
  dropOnTerm(h, [file("rec.mp4", 200, 2)]);
  await until(() => h.puts().length === 2, "둘째 PUT");
  assert.ok(h.puts()[0].includes(encodeURIComponent("uploads/rec.mp4")), h.puts()[0]);
  assert.ok(h.puts()[1].includes(encodeURIComponent("uploads/rec-2.mp4")), `둘째가 같은 이름으로 갔다: ${h.puts()[1]}`);
  assert.equal(part(rows(h)[1], "upq-name").textContent, "rec-2.mp4", "칸도 실제 이름을 보인다");
});
t("P6b 목록을 못 읽어도(폴더 없음) 함께 올라가는 같은 이름은 피한다", async () => {
  const h = await makeCtx({ lsFail: true });
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("rec.mp4", 100, 1)]);
  await until(() => h.puts().length === 1, "첫 PUT");
  dropOnTerm(h, [file("rec.mp4", 200, 2)]);
  await until(() => h.puts().length === 2, "둘째 PUT");
  assert.ok(h.lsCalls() >= 2, "배선: 목록을 읽으려 했다");
  assert.ok(h.puts()[1].includes(encodeURIComponent("uploads/rec-2.mp4")), `둘째: ${h.puts()[1]}`);
});
t("P7 [취소] — 보내던 요청을 끊고 줄을 걷는다 · 경로 0 · 실패로 말하지 않는다 · 창 닫기 경고를 거둔다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].progress(1000);
  assert.equal(guards(h), 1, "전제: 올리는 동안 경고가 걸려 있다");
  btnOf(rows(h)[0]).click();
  await tick(20);
  assert.equal(h.xhrs[0].aborted, true, "요청을 끊는다");
  assert.equal(panel(h), null, "줄과 칸이 걷힌다");
  assert.equal(pathsSent(h).length, 0);
  assert.ok(h.toasts().some((s) => /취소했습니다/.test(s)), "취소했다고 알린다");
  assert.ok(!h.toasts().some((s) => /못했(어요|습니다)|실패/.test(s)), "실패로 말하지 않는다");
  assert.equal(guards(h), 0, "창 닫기 경고를 거둔다");
});
t("P8 서버가 거절하면(413) — 이유와 함께 줄이 남는다(저절로 걷히지 않는다) · [닫기]로 걷힌다 · 경로 0", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.xhrs[0].respond(413, { error: "파일이 너무 큽니다(1GB 초과)" });
  await until(() => !!rows(h)[0] && rows(h)[0].attrs["data-state"] === "fail", "실패 줄");
  const [row] = rows(h);
  assert.equal(part(row, "upq-sub").textContent, "올리지 못했습니다. 파일이 너무 큽니다(1GB 초과).");
  await tick(120);   // 시간이 지나도
  assert.equal(rows(h).length, 1, "실패 줄은 사람이 닫을 때까지 남는다");
  assert.equal(btnOf(row).textContent, "닫기");
  btnOf(row).click();
  assert.equal(panel(h), null);
  assert.equal(pathsSent(h).length, 0);
  assert.equal(guards(h), 0);
});
t("P9 네트워크가 끊기면 «네트워크 연결이 끊겼습니다.» · 본문 없는 403 은 막은 곳(보안 프로그램)을 짚는다 · 앞 파일이 실패해도 다음은 간다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("a.mp4", 10, 1), file("b.mp4", 10, 2)]);
  await until(() => h.xhrs.length === 1, "첫 XHR");
  h.xhrs[0].netFail();
  await until(() => h.xhrs.length === 2, "둘째 XHR");
  h.xhrs[1].respond(403, null);
  await until(() => rows(h).length === 2 && rows(h).every((r) => r.attrs["data-state"] === "fail"), "두 줄 다 실패");
  assert.equal(part(rows(h)[0], "upq-sub").textContent, "올리지 못했습니다. 네트워크 연결이 끊겼습니다.");
  assert.match(part(rows(h)[1], "upq-sub").textContent, /서버 오류로 올리지 못했습니다\(403\)\..*보안 프로그램/);
});
t("P10 창 닫기 경고 — 올리는 동안 beforeunload 를 하나만 걸고(부르면 막는다) 다 끝나면 뗀다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  assert.equal(guards(h), 0, "올리기 전엔 없다");
  dropOnTerm(h, [REC()]);
  await until(() => h.xhrs.length === 1, "XHR");
  const ls = h.winL.get("beforeunload") || [];
  assert.equal(ls.length, 1, "올리는 동안 하나");
  const ev: any = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
  ls[0](ev);
  assert.equal(ev.defaultPrevented, true, "브라우저가 묻게 한다");
  assert.equal(ev.returnValue, "", "옛 브라우저용 returnValue");
  dropOnTerm(h, [file("other.png", 5, 9, "image/png")]);   // 둘째 파일이 와도 하나만
  await until(() => h.xhrs.length === 2, "둘째 XHR");
  assert.equal(guards(h), 1);
  h.xhrs[0].respond(200, { path: "/w/uploads/a.mp4" });
  await tick(20);
  assert.equal(guards(h), 1, "아직 하나가 남았다");
  h.xhrs[1].respond(200, { path: "/w/uploads/other.png" });
  await until(() => guards(h) === 0, "다 끝나면 뗀다");
});
t("P11 데스크톱 앱 안에서는 창 닫기 경고를 걸지 않는다(Electron 은 묻지 않고 조용히 닫기를 취소한다)", async () => {
  const h = await makeCtx({ desktopApp: true });
  h.mod.setupTermDrop();
  dropOnTerm(h, [REC()]);
  await tick(30);
  assert.equal(guards(h), 0);
});
t("P12 여러 파일을 한 번에 — 두 줄이 바로 뜨고(둘째는 «차례를 기다리고 있어요.») 하나씩 보낸다 · 경로는 놓은 순서", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("1.png", 10, 1, "image/png"), file("2.png", 20, 2, "image/png")]);
  await until(() => h.xhrs.length === 1, "첫 XHR");
  assert.equal(rows(h).length, 2, "둘 다 바로 보인다");
  assert.equal(part(rows(h)[1], "upq-sub").textContent, "차례를 기다리고 있습니다.");
  assert.equal(btnOf(rows(h)[1]).textContent, "취소");
  await tick(20);
  assert.equal(h.xhrs.length, 1, "하나씩 보낸다");
  h.xhrs[0].respond(200, { path: "/w/uploads/1.png" });
  await until(() => h.xhrs.length === 2, "둘째 XHR");
  assert.equal(rows(h).length, 1, "다 올린 파일 줄은 바로 빠지고 올리는 중인 것만 남는다");
  assert.equal(part(rows(h)[0], "upq-name").textContent, "2.png");
  h.xhrs[1].respond(200, { path: "/w/uploads/2.png" });
  await until(() => pathsSent(h).length === 2, "경로 둘");
  assert.deepEqual(pathsSent(h), [" '/w/uploads/1.png' ", " '/w/uploads/2.png' "]);
});
t("P13 기다리는 파일을 [취소]하면 그 파일은 보내지 않는다 · 앞 파일은 그대로 간다", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("1.png", 10, 1, "image/png"), file("2.png", 20, 2, "image/png")]);
  await until(() => h.xhrs.length === 1, "첫 XHR");
  btnOf(rows(h)[1]).click();
  assert.equal(rows(h).length, 1, "기다리던 줄이 걷힌다");
  h.xhrs[0].respond(200, { path: "/w/uploads/1.png" });
  await until(() => pathsSent(h).length === 1, "앞 파일 경로");
  await tick(30);
  assert.equal(h.xhrs.length, 1, "취소한 파일은 보내지 않는다");
  assert.deepEqual(pathsSent(h), [" '/w/uploads/1.png' "]);
});
t("P14 다 올린 뒤 같은 파일을 다시 놓으면 새로 올린다(장부에서 빠졌다) — 목록에 이미 있으니 -2", async () => {
  const h = await makeCtx();
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("rec.mp4", 100, 1)]);
  await until(() => h.xhrs.length === 1, "첫 XHR");
  h.xhrs[0].respond(200, { path: "/w/uploads/rec.mp4" });
  await until(() => pathsSent(h).length === 1, "첫 경로");
  h.ls.push("rec.mp4");
  dropOnTerm(h, [file("rec.mp4", 100, 1)]);
  await until(() => h.xhrs.length === 2, "둘째 XHR");
  assert.ok(h.xhrs[1].url.includes(encodeURIComponent("uploads/rec-2.mp4")), h.xhrs[1].url);
});
t("P15 폰 — 칸은 터미널 판(#panes) 안이라 입력 바(#mdock) 위에 서고, 다 올리면 경로는 글 상자로 간다", async () => {
  const h = await makeCtx({ mobile: true });
  h.mod.setupMobileDock(h.main);
  const dock = h.main.find((n) => n.attrs.id === "mdock");
  assert.ok(dock, "전제: 입력 바");
  void h.mod.attachFilesToAgent([file("IMG_0001.jpeg", 30, 5, "image/jpeg")]);
  await until(() => h.puts().length >= 1, "PUT");
  const p = panel(h);
  assert.ok(p, "칸이 떠야 한다");
  assert.equal(h.zone.contains(p), true, "판 안");
  assert.equal(dock!.contains(p), false, "입력 바 안이 아니다");
  h.xhrs[0].respond(200, { path: "/w/uploads/IMG_0001.jpeg" });
  const comp = h.main.find((n) => n.tag === "textarea");
  await until(() => !!comp && comp.value.includes("IMG_0001.jpeg"), "글 상자");
  assert.equal(pathsSent(h).length, 0, "PTY 로는 안 간다");
  assert.equal(panel(h), null, "다 올리면 칸이 걷힌다");
});
t("P16 파일 탐색기에 놓은 파일도 같은 칸에 줄이 서고 지금 폴더로 간다 · 끝나면 줄이 걷힌다 · 경로는 넣지 않는다", async () => {
  const h = await makeCtx();
  h.mod.setupDnd();
  h.explorer.fire("drop", { dataTransfer: { types: ["Files"], files: [file("doc.pdf", 50, 1, "application/pdf")] }, preventDefault() { /* noop */ } });
  await until(() => h.puts().length === 1, "PUT");
  assert.ok(h.puts()[0].includes("path=doc.pdf"), `지금 폴더(최상위)로: ${h.puts()[0]}`);
  assert.equal(rows(h).length, 1, "같은 칸");
  h.xhrs[0].respond(200, { ok: true });
  await until(() => !panel(h), "다 올리면 줄이 걷힌다");
  assert.equal(pathsSent(h).length, 0, "탐색기 업로드는 경로를 입력창에 넣지 않는다(종전 그대로)");
});
t("P17 요청 머리 — 본문은 octet-stream(.json 이 전역 json 파서에 먹히지 않게) · 토큰이 있으면 Bearer · 이 세션 주소", async () => {
  const h = await makeCtx({ token: "tok-5361" });
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("data.json", 10, 1, "application/json")]);
  await until(() => h.xhrs.length === 1, "XHR");
  const x = h.xhrs[0];
  assert.equal(x.method, "PUT");
  assert.equal(x.headers["Content-Type"], "application/octet-stream");
  assert.equal(x.headers["Authorization"], "Bearer tok-5361");
  assert.ok(x.url.startsWith("/api/ui/terminal/sessions/t-5361/file?path=") && x.url.includes(encodeURIComponent("uploads/data.json")), x.url);
});
// ── N: 경로를 먼저 넣고 올린다(#6694) ─────────────────────────────────────────
const DIR = "/work/shared/project/7/uploads";
const pasteEv = (f: any): any => ({ clipboardData: { items: [{ kind: "file", type: f.type, getAsFile: () => f }], getData: () => "" }, preventDefault() { /* noop */ }, stopImmediatePropagation() { /* noop */ } });
const clip = (n = 1): any => file("image.png", 12, n, "image/png");
//  폴더를 이미 받아 둔 화면 — 한 번 올려 폴더를 알게 한 뒤 기록을 비운다(실제로는 boot 이 받아 둔다).
async function warm(opts: CtxOpts = {}): Promise<Harness> {
  const h = await makeCtx({ dir: DIR, ...opts });
  h.mod.setupPaste(); h.mod.setupTermDrop();
  h.zone.fire("paste", pasteEv(clip(999)));
  await until(() => h.xhrs.length === 1, "첫 XHR");
  h.xhrs[0].respond(200, { path: placed(h)[0] });
  await until(() => !panel(h), "첫 올리기 끝");
  h.sent.length = 0; h.xhrs.length = 0;
  return h;
}
const placed = (h: Harness): string[] => pathsSent(h).map((s) => s.trim().slice(1, -1));
const key = (h: Harness, d: string): void => { h.mod.handleTermData(d); };
const okAll = (h: Harness, i: number): void => { h.xhrs[i].respond(200, { path: DIR + "/" + decodeURIComponent((/path=uploads%2F([^&]+)/.exec(h.xhrs[i].url) || [])[1]) }); };

t("N1 ★신고 — 이미지를 붙여넣으면 그 이벤트 안에서(다음 글자보다 먼저) 경로가 들어간다 · 그 뒤 친 글은 경로 뒤에 온전히 남는다", async () => {
  const h = await warm();
  key(h, "가");
  h.zone.fire("paste", pasteEv(clip()));
  key(h, "나"); key(h, "다");   // 한 틱도 안 기다렸다
  assert.equal(h.sent.length, 4, JSON.stringify(h.sent));
  assert.match(h.sent[1], /^ '\/work\/shared\/project\/7\/uploads\/image-\d{8}-\d{6}-\d{3}\.png' $/);
  assert.deepEqual([h.sent[0], h.sent[2], h.sent[3]], ["가", "나", "다"]);
  await until(() => h.xhrs.length === 1, "XHR");
  assert.ok(h.xhrs[0].url.includes(encodeURIComponent("uploads/" + placed(h)[0].split("/").pop())), "넣은 경로의 그 이름으로 올린다");
  okAll(h, 0);
  await until(() => !panel(h), "끝");
  assert.equal(h.sent.length, 4, "다 올라가도 다시 넣지 않는다");
});
t("N2 같은 순간 두 장을 붙여넣어도 이름이 겹치지 않는다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip(1))); h.zone.fire("paste", pasteEv(clip(2))); h.zone.fire("paste", pasteEv(clip(3)));
  assert.equal(new Set(placed(h)).size, 3, JSON.stringify(placed(h)));
  await until(() => h.xhrs.length === 3, "XHR");
});
t("N3 이름이 있는 여러 파일 — 겹치는 이름을 확인한 뒤 경로를 놓은 순서로 전부 먼저 넣고, 하나씩 올린다", async () => {
  const h = await warm();
  h.ls.push("a.png");
  dropOnTerm(h, [file("a.png", 1, 1, "image/png"), file("b.mp4", 2, 2)]);
  await until(() => h.xhrs.length === 1, "첫 XHR");
  assert.deepEqual(placed(h), [DIR + "/a-2.png", DIR + "/b.mp4"], "첫 파일이 올라가는 중에 두 경로가 다 있다");
  okAll(h, 0);
  await until(() => h.xhrs.length === 2, "둘째 XHR");
  okAll(h, 1);
  await until(() => !panel(h), "끝");
  assert.equal(placed(h).length, 2);
});
t("N4 폴더를 모르면(옛 노드 · 옛 서버) 종전대로 — 다 올린 뒤 서버가 준 경로를 한 번 넣는다", async () => {
  const h = await makeCtx();
  h.mod.setupPaste();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  assert.equal(pathsSent(h).length, 0);
  h.xhrs[0].respond(200, { path: "/w/uploads/x.png" });
  await until(() => pathsSent(h).length === 1, "경로");
  assert.deepEqual(placed(h), ["/w/uploads/x.png"]);
});
t("N5 윈도우 노드 — 역슬래시 경로로 들어가고 서버 답과 같으면 다시 넣지 않는다", async () => {
  const W = "C:\\Users\\me\\work\\uploads";
  const h = await makeCtx({ dir: W });
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("a b.png", 1, 1, "image/png")]);
  await until(() => h.xhrs.length === 1, "XHR");
  assert.deepEqual(placed(h), [W + "\\a_b.png"]);
  h.xhrs[0].respond(200, { path: W + "\\a_b.png" });
  await until(() => !panel(h), "끝");
  assert.equal(placed(h).length, 1);
});
t("N6 올리는 중 Enter — 맡아 두고 알린다 · 그 뒤 친 글은 줄 선다 · 다 올라가면 Enter 가 먼저, 글이 뒤에 나간다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "봐줘"); key(h, "\r"); key(h, "다음"); key(h, "\x1b[I");
  assert.deepEqual(h.sent.slice(1), ["봐줘", "\x1b[I"], "Enter 와 뒤 글은 아직 · 저절로 나가는 초점 보고는 지난다");
  assert.ok(h.toasts().some((s) => /다 올리면 바로 보내겠습니다/.test(s)));
  assert.match(part(rows(h)[0], "upq-sub").textContent, /다 올리면 바로 보내겠습니다\.$/);
  okAll(h, 0);
  await until(() => h.sent.length === 5, "보냄");
  assert.deepEqual(h.sent.slice(3), ["\r", "다음"]);
  key(h, "\r");
  await until(() => h.sent.length === 6, "그다음 Enter");
  assert.equal(h.sent[5], "\r", "올리는 것이 없으면 바로 나간다");
});
//  입력 줄이 놓인 자리(커서 줄)를 바꾼다 — 24줄 화면. 판은 창의 40..740 에 있다.
let account: Record<string, string> = {};   // 계정에 저장된 화면 설정
let accountDown = false;
let drawn: Array<() => void> = [];   // 화면에 글이 그려질 때를 듣는 것들
const caretAt = (h: Harness, row: number, mdock: any = null, more: any = {}): void => {
  (h.zone as any).getBoundingClientRect = () => ({ top: 40, bottom: 740, height: 700, left: 0, right: 900, width: 900 });
  (globalThis as any).innerHeight = 800;
  h.mod.__injectRefsForTest({ mdockEl: mdock, term: { cols: 80, rows: 24, onWriteParsed: (f: () => void) => { drawn.push(f); return { dispose: () => { drawn = drawn.filter((x) => x !== f); } }; }, textarea: new FakeNode("textarea"), modes: {}, buffer: { active: { type: "normal", length: 0, baseY: 0, cursorX: 0, cursorY: row, getLine: () => null } }, ...more } });
};
//  글이 있는 화면 — 80칸 24줄을 800x680 으로 그린다(한 줄 28.33px · 판 위쪽 50 에서 시작, 오른쪽 끝 890).
const drawnScreen = (lines: string[], row: number, view = 0): any => {
  const cell = (ch: string) => ({ getChars: () => ch, getWidth: () => 1, isBgDefault: () => true, isInverse: () => 0, isDim: () => 0 });
  return {
    element: { querySelector: () => ({ getBoundingClientRect: () => ({ top: 50, bottom: 730, height: 680, left: 90, right: 890, width: 800 }) }) },
    buffer: { active: { type: "alternate", length: 24, baseY: view, viewportY: 0, cursorX: 2, cursorY: row, getLine: (y: number) => ({ getCell: (x: number) => cell((lines[y - view] || "")[x] || " ") }) } },
  };
};
const RULE = "─".repeat(80);
/** Claude Code 화면 — 입력칸(가로줄 두 개 사이)이 top 행의 가로줄에서 시작하고 글이 n 줄이다. */
const claudeAt = (top: number, n = 1): string[] => { const l: string[] = []; l[top] = RULE; for (let i = 0; i < n; i++) l[top + 1 + i] = (i ? "  " : "❯ ") + "글"; l[top + 1 + n] = RULE; l[top + 2 + n] = "  ? for shortcuts"; return l; };
const ruleY = (row: number): number => 50 + (row + .5) * 680 / 24;
const toastBox = (h: Harness): FakeNode => h.body.children.filter((c: any) => c instanceof FakeNode && c.className !== "upq").at(-1) as FakeNode;
const num = (style: any, key: string): number => Number((String(style).match(new RegExp("(?:^|;)" + key + ":(-?[0-9.]+)px")) || [])[1]);
const lastToast = (h: Harness): string => { const n = h.body.children.filter((c: any) => c instanceof FakeNode && c.className !== "upq").at(-1); return String(n.attrs.style || n.style.cssText || ""); };
// 실제 앱의 출력이 도착한 뒤에만 접힘을 안다. 두 번 붙일 때 보내는 바이트에는 손대지 않는다.
t("V7 글이 실제로 접혔을 때만 입력칸 표시를 그대로 안내하고 두 번째 붙여넣기부터는 숨긴다", async () => {
  for (const [mark, hint] of [["[Pasted text #7 +65 lines]", "원문이 모두 표시됩니다"], ["[Pasted Content 2313 chars]", ""], ["[Pasted 2313 chars]", ""]]) {
    drawn = []; account = {};
    const h = await warm();
    let line = "❯ ";
    const active = { baseY: 0, cursorY: 20, get cursorX() { return line.length; }, getLine: (y: number) => ({ translateToString: () => y === 20 ? line : "" }) };
    caretAt(h, 20, null, { buffer: { active } });
    const paste = (s: string) => h.zone.fire("paste", { ...pasteEv(clip()), clipboardData: { items: [], getData: () => s } });
    paste("첫 줄\n둘째 줄"); line += "둘째 줄"; drawn[0]();
    assert.equal(h.toasts().length, 0);
    paste("x".repeat(2313));
    assert.equal(h.toasts().length, 0);
    line += mark; drawn[0](); await tick();
    assert.equal(part(toastBox(h), "tnote-h").text(), `붙여넣은 글이 길어 입력칸에는 ${mark}로 표시합니다`);
    assert.equal(part(toastBox(h), "tnote-d").text(), "AI에게는 전체 내용이 전달됩니다." + (hint && "\n같은 글을 바로 한 번 더 붙여넣으면 " + hint + "."));
    assert.equal(h.toasts().length, 1);
    if (hint.startsWith("원문")) {
      part(toastBox(h), "tnote-x").click();
      assert.deepEqual(account, {});
    } else {
      part(toastBox(h), "tnote-action").click();
      assert.deepEqual(account, { lively_paste_tip: "off" });
    }
    const n = h.sent.length;
    paste("x".repeat(2313));
    assert.ok(h.sent.length > n);
    assert.equal(drawn.length, 0);
    assert.equal(h.toasts().length, 1);
    h.zone.fire("paste", pasteEv(clip())); await until(() => h.xhrs.length === 1, "올리기");
    key(h, "\r"); assert.ok(h.toasts().length > 1); okAll(h, 0);
    await until(() => !panel(h), "끝");
  }
});

t("V8 다시 보지 않기는 계정을 따른다 · 다른 기기에서 껐거나 껐는지 알 수 없으면 안내하지 않는다", async () => {
  for (const [saved, down, shown] of [[{}, false, 1], [{ lively_paste_tip: "off" }, false, 0], [{}, true, 0]] as const) {
    drawn = []; account = { ...saved }; accountDown = down;
    try {
      const h = await warm();
      let line = "❯ ";
      caretAt(h, 20, null, { buffer: { active: { baseY: 0, cursorY: 20, get cursorX() { return line.length; }, getLine: (y: number) => ({ translateToString: () => y === 20 ? line : "" }) } } });
      h.zone.fire("paste", { ...pasteEv(clip()), clipboardData: { items: [], getData: () => "x".repeat(2313) } });
      line += "[Pasted text #1 +65 lines]"; drawn[0](); await tick();
      assert.equal(h.toasts().length, shown, JSON.stringify({ saved, down }));
    } finally { accountDown = false; account = {}; }
  }
});

t("V1 화면을 읽지 못하는데 입력 줄이 아래에 있으면 칸과 알림은 위에 선다 — 치던 글을 덮지 않는다", async () => {
  for (const row of [23, 12]) {
    const h = await warm(); caretAt(h, row);
    h.zone.fire("paste", pasteEv(clip()));
    await until(() => h.xhrs.length === 1, "XHR");
    assert.equal(panel(h)!.attrs["data-side"], "top", "줄 " + row);
    key(h, "\r");
    assert.match(lastToast(h), /top:52px/); assert.doesNotMatch(lastToast(h), /bottom:/);
    okAll(h, 0); await until(() => !panel(h), "끝");
  }
});
t("V2 입력 줄이 위에 있으면(막 연 세션) 아래에 선다 · 폰의 글 상자가 있으면 판 아래쪽 · 글 상자를 껐으면 커서를 따른다", async () => {
  for (const [row, mdock, side] of [[0, null, "bottom"], [11, null, "bottom"], [23, { hidden: false }, "bottom"], [23, { hidden: true }, "top"]] as Array<[number, any, string]>) {
    const h = await warm(); caretAt(h, row, mdock);
    h.zone.fire("paste", pasteEv(clip()));
    await until(() => h.xhrs.length === 1, "XHR");
    assert.equal(panel(h)!.attrs["data-side"], side, "줄 " + row + " " + JSON.stringify(mdock));
    okAll(h, 0); await until(() => !panel(h), "끝");
  }
});
t("V3 못 올린 줄이 남은 동안 입력 줄이 내려오면 위로 비킨다 · 알림은 떠 있는 칸을 피한다", async () => {
  drawn = [];
  const h = await warm(); caretAt(h, 3);
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  (panel(h) as any).getBoundingClientRect = () => ({ height: 80 });
  key(h, "\r");
  assert.match(lastToast(h), /bottom:160px/, "창 800 - 판 끝 740 + 12 + 칸 80 + 8");
  h.xhrs[0].respond(500, { error: "x" });
  await until(() => panel(h)!.find((n) => n.attrs["data-state"] === "fail") != null, "실패 줄");
  assert.equal(panel(h)!.attrs["data-side"], "bottom");
  caretAt(h, 20); assert.equal(drawn.length, 1); drawn[0]();
  assert.equal(panel(h)!.attrs["data-side"], "top", "위로 비킨다");
  caretAt(h, 3); drawn[0]();
  assert.equal(panel(h)!.attrs["data-side"], "top", "다시 내려오지 않는다");
  btnOf(rows(h)[0]).fire("click", {});
  assert.equal(panel(h), null);
  toastBox(h).find((n) => n.className === "tnote-x")!.click();
  assert.equal(drawn.length, 0, "칸과 알림을 걷으면 듣기도 멈춘다");
});
t("V4 입력칸이 있으면 칸과 알림은 그 위 가로줄 바로 위, 오른쪽 끝에 선다", async () => {
  const h = await warm(); (globalThis as any).innerWidth = 1000; caretAt(h, 20, null, drawnScreen(claudeAt(19), 20));
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  const p = panel(h)!; assert.equal(p.attrs["data-side"], "input");
  assert.equal(num(p.attrs.style, "bottom"), 740 - ruleY(19) + 8); assert.equal(num(p.attrs.style, "right"), 10);
  (p as any).getBoundingClientRect = () => ({ height: 80 });
  key(h, "\r");
  assert.equal(num(lastToast(h), "bottom"), 800 - ruleY(19) + 8 + 88, "올리는 칸 위에 선다"); assert.equal(num(lastToast(h), "right"), 110);
  assert.match(lastToast(h), /--cut:-8px/, "가로줄 아래는 잘라 낸다"); assert.doesNotMatch(lastToast(h), /top:/);
  okAll(h, 0); await until(() => !panel(h), "끝");
});
t("V5 떠 있는 동안 입력칸이 자라면 따라 올라간다 · 다시 그리는 사이 가로줄이 없는 것은 따르지 않는다", async () => {
  drawn = [];
  const h = await warm(); (globalThis as any).innerWidth = 1000; caretAt(h, 20, null, drawnScreen(claudeAt(19), 20));
  h.zone.fire("paste", pasteEv(clip())); await until(() => h.xhrs.length === 1, "XHR"); key(h, "\r");
  caretAt(h, 20, null, drawnScreen(claudeAt(15, 5), 20)); drawn[0]();
  assert.equal(num(lastToast(h), "bottom"), 800 - ruleY(15) + 8); assert.equal(num(panel(h)!.attrs.style, "bottom"), 740 - ruleY(15) + 8);
  caretAt(h, 23, null, drawnScreen([], 23)); drawn[0]();
  assert.equal(num(lastToast(h), "bottom"), 800 - ruleY(15) + 8, "그대로 있는다");
  okAll(h, 0); await until(() => !panel(h), "끝");
});
t("V6 입력칸 위에 자리가 없거나 지난 대화를 올려 보는 중이면 판 아래쪽이다 · 가로줄이 없는 앱은 글을 치는 첫 행 위다", async () => {
  const place = async (lines: string[], row: number, view = 0, viewportY = 0): Promise<any> => {
    const h = await warm(), scr = drawnScreen(lines, row, view); scr.buffer.active.viewportY = viewportY; (globalThis as any).innerWidth = 1000; caretAt(h, row, null, scr);
    h.zone.fire("paste", pasteEv(clip())); await until(() => h.xhrs.length === 1, "XHR");
    const at = { side: panel(h)!.attrs["data-side"], bottom: num(panel(h)!.attrs.style, "bottom") }; okAll(h, 0); await until(() => !panel(h), "끝"); return at;
  };
  assert.equal((await place(claudeAt(2), 3)).side, "bottom", "위에 두 줄뿐이다");
  assert.equal((await place(claudeAt(19), 20, 30, 0)).side, "bottom", "30줄 위를 보고 있다");
  assert.equal((await place(claudeAt(19), 20, 30, 30)).side, "input");
  const codex: string[] = []; codex[18] = "› 첫 줄"; codex[19] = "  둘째 줄";
  assert.deepEqual(await place(codex, 19), { side: "input", bottom: 740 - (50 + 18 * 680 / 24) + 8 }, "여러 줄이면 첫 줄 위");
  assert.deepEqual(await place(["$ ls"], 23), { side: "input", bottom: 740 - (50 + 23 * 680 / 24) + 8 }, "셸은 커서 줄 위");
  assert.equal((await place(["$ "], 0)).side, "bottom", "막 연 셸");
});
t("N7 경계 — 올리기가 끝난 뒤 · 경로를 먼저 넣지 않은 올리기(탐색기) 중의 Enter 는 맡지 않는다", async () => {
  const h = await warm();
  h.mod.setupDnd();
  h.explorer.fire("drop", { dataTransfer: { types: ["Files"], files: [file("doc.pdf", 50, 1, "application/pdf")] }, preventDefault() { /* noop */ } });
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "\r");
  assert.deepEqual(h.sent, ["\r"]);
});
t("N8 두 파일을 올리는 중 Enter — 앞 것만 끝나면 아직 · 둘 다 끝나야 보낸다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip(1))); h.zone.fire("paste", pasteEv(clip(2)));
  await until(() => h.xhrs.length === 2, "XHR");
  key(h, "\r");
  okAll(h, 0); await tick(20);
  assert.equal(h.sent.includes("\r"), false);
  okAll(h, 1);
  await until(() => h.sent.includes("\r"), "보냄");
  assert.equal(h.sent.filter((d) => d === "\r").length, 1);
});
t("N9 맡은 동안 못 올렸다 — Enter 를 보내지 않는다 · 친 글은 입력창에 남는다 · 줄과 알림이 경로를 지우라고 말한다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "\r"); key(h, "글");
  h.xhrs[0].respond(413, { error: "파일이 너무 큽니다(1GB 초과)" });
  await until(() => h.sent.includes("글"), "글");
  await tick(120);
  assert.equal(h.sent.includes("\r"), false, "없는 파일을 가리키는 글을 보내지 않는다");
  assert.ok(h.toasts().some((s) => /다 올리지 못해 보내지 않았습니다/.test(s)));
  assert.equal(part(rows(h)[0], "upq-sub").textContent, "올리지 못했습니다. 파일이 너무 큽니다(1GB 초과). 입력창에 넣은 경로는 지워 주세요.");
  key(h, "\r");
  assert.equal(h.sent.at(-1), "\r", "그 뒤 Enter 는 막지 않는다");
});
t("N10 맡은 동안 Esc — 보내기만 거둔다(AI 에게 Esc 가 안 간다) · 올리기는 이어진다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "\r"); key(h, "\x1b");
  assert.equal(h.sent.length, 1, JSON.stringify(h.sent));
  assert.equal(h.xhrs[0].aborted, false);
  assert.doesNotMatch(part(rows(h)[0], "upq-sub").textContent, /바로 보내겠습니다/);
  okAll(h, 0); await until(() => !panel(h), "끝"); await tick(100);
  assert.equal(h.sent.length, 1, "거둔 Enter 는 나중에도 안 나간다");
});
t("N11 [취소] — 터미널 줄에 남은 경로를 지워 달라고 말한다 · 맡은 Enter 는 버린다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "\r");
  btnOf(rows(h)[0]).click();
  await tick(20);
  assert.equal(h.sent.includes("\r"), false);
  assert.ok(h.toasts().some((s) => /취소했습니다.*경로는 지워 주세요/.test(s)), JSON.stringify(h.toasts()));
});
t("N12 폰 — 고른 사진의 경로가 올라가기 전에 글 상자에 들어가고, 못 올리면 그 경로만 지운다(쓰던 글 보존)", async () => {
  const h = await makeCtx({ mobile: true, dir: DIR });
  h.mod.setupMobileDock(h.main);
  const comp = h.main.find((n) => n.tag === "textarea")!;
  comp.value = "이거"; comp.selectionStart = comp.selectionEnd = 2;
  void h.mod.attachFilesToAgent([file("1.jpg", 30, 5, "image/jpeg"), file("2.jpg", 30, 6, "image/jpeg")]);
  await until(() => h.xhrs.length === 1, "XHR");
  assert.equal(comp.value, "이거 '" + DIR + "/1.jpg'  '" + DIR + "/2.jpg' ");
  h.xhrs[0].netFail();
  await until(() => h.xhrs.length === 2, "둘째");
  assert.equal(comp.value, "이거 '" + DIR + "/2.jpg' ");
  assert.equal(part(rows(h)[0], "upq-sub").textContent, "올리지 못했습니다. 네트워크 연결이 끊겼습니다.", "지웠으니 지워 달라고 하지 않는다");
  assert.equal(pathsSent(h).length, 0);
});
t("N13 폰 — 올리는 중 [보내기]: 글은 터미널로 가고 Enter 는 다 올라간 뒤에 나간다", async () => {
  const h = await makeCtx({ mobile: true, dir: DIR });
  h.mod.setupMobileDock(h.main);
  void h.mod.attachFilesToAgent([file("1.jpg", 30, 5, "image/jpeg")]);
  await until(() => h.xhrs.length === 1, "XHR");
  h.mod.__injectRefsForTest({ echoWaitMs: 30 });
  const send = h.main.find((n) => /(^|\s)msend(\s|$)/.test(n.className))!;
  send.fire("touchstart", { touches: [{ clientX: 9, clientY: 9 }], preventDefault() { /* noop */ } });
  send.fire("touchend", { changedTouches: [{ clientX: 9, clientY: 9 }], preventDefault() { /* noop */ } });
  await tick(150);
  assert.equal(h.sent.join("").includes("1.jpg"), true, JSON.stringify(h.sent));
  assert.equal(h.sent.includes("\r"), false, "아직");
  okAll(h, 0);
  await until(() => h.sent.includes("\r"), "보냄");
});
t("N14 연 뒤 세션 폴더가 바뀌었다 — 서버가 다른 경로로 답하면 맞는 경로를 다시 넣고 맡은 Enter 는 버린다", async () => {
  const h = await warm();
  h.zone.fire("paste", pasteEv(clip()));
  await until(() => h.xhrs.length === 1, "XHR");
  key(h, "\r");
  h.xhrs[0].respond(200, { path: "/new/uploads/z.png" });
  await until(() => placed(h).length === 2, "새 경로");
  await tick(120);
  assert.equal(placed(h)[1], "/new/uploads/z.png");
  assert.equal(h.sent.includes("\r"), false);
});

t("P18 터미널 판이 서기 전(판 없음)에 이미지를 붙여넣어도 칸은 body 에 서고 오류 없이 올라간다", async () => {
  const h = await makeCtx({ noPanes: true });
  h.mod.setupPaste();   // 판이 없으면 body 에서 받는다(종전)
  const ev: any = { clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file("image.png", 12, 7, "image/png") }], getData: () => "" }, preventDefault() { /* noop */ }, stopImmediatePropagation() { /* noop */ } };
  h.body.fire("paste", ev);
  await until(() => h.puts().length === 1, "PUT");
  assert.ok(panelIn(h.body), "칸이 body 에 선다");
  h.xhrs[0].respond(200, { path: "/w/uploads/image.png" });
  await until(() => pathsSent(h).length === 1, "경로");
});
t("P19 진행률을 주지 않는 XHR(upload 없음)이어도 올라가고 경로가 들어간다", async () => {
  const h = await makeCtx({ noUploadProp: true });
  h.mod.setupTermDrop();
  dropOnTerm(h, [file("a.png", 10, 1, "image/png")]);
  await until(() => h.xhrs.length === 1, "XHR");
  assert.equal(h.xhrs[0].upload, undefined, "전제: 진행률 없음");
  assert.equal(part(rows(h)[0], "upq-pct").textContent, "0%");
  h.xhrs[0].respond(200, { path: "/w/uploads/a.png" });
  await until(() => pathsSent(h).length === 1, "경로");
});

// 화면 핸들러(async)가 던진 오류는 테스트 함수 밖에서 터진다 — 파일 전체를 죽이지 말고 그 행의 실패로 센다.
const stray: unknown[] = [];
process.on("unhandledRejection", (e) => { stray.push(e); });

async function main(): Promise<void> {
  let pass = 0; const fails: Array<[string, unknown]> = [];
  for (const [name, fn] of tests) {
    stray.length = 0;
    try {
      await fn();
      await tick(10);
      if (stray.length) throw new Error(`처리되지 않은 오류: ${(stray[0] as Error)?.message || String(stray[0])}`);
      pass++; console.log(`ok  ${name}`);
    } catch (e) { fails.push([name, e]); console.error(`FAIL ${name}\n  ${(e as Error)?.message}`); }
  }
  console.log(`\n${pass}/${tests.length} pass${fails.length ? ` · ${fails.length} FAIL` : ""}`);
  setTimeout(() => process.exit(fails.length ? 1 : 0), 50); // 알림 타이머(2.8초)가 프로세스를 붙들지 않게
}
void main();
