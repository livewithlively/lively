// 새 PC 에서 라이블리 도구 설치를 먼저 권한다 (#6015 2026-12-10) — auto-tool.mjs 와 그 배선.
//  실행: node --test desktop/main/auto-tool.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  단언은 «물었나 · 깔았나(몇 번 · 무엇으로) · «나중에» 를 적었나 · 답이 무엇인가 · 기다림이 언제 끝나나» 로 한다. 실제 창 · 설치 · 네트워크는 없다(전부 주입).
//
//  행 번호는 사양의 엣지 표다:
//   A. 권할지 말지(autoToolPlan)
//    A1 계정 방식 · 명령어 없음 · 매인 곳 없음 · 미룸 아님 · 한가함 · 처음 → 권한다
//    A2 명령어 있음 → has-cli            A3 매인 곳이 다른 주소 · 못 읽는 주소 → bound-elsewhere
//    A4 경계 — 같은 출처(끝 빗금 · 경로 · 대소문자만 다름) · 빈 글 → 권한다
//    A5 «나중에» → skipped                A6 회사 서버 방식 → mode
//    A7 대상이 오류 · 빈 값 · 워크스페이스 번호 없음 → target(던지지 않는다)
//    A8 다른 작업 중 → busy               A9 이미 답을 들었다 → tried
//    A10 사유가 겹치면 위에서부터(tried > busy > target > mode > has-cli > skipped > bound-elsewhere)
//   B. 한 판의 순서(createAutoTool)
//    B1 [설치] → 잡기 → 물음 1번 → apply 1번(그때 본 대상) → 놓기 · {ran:true, ok:true}
//    B2 도는 중(묻는 중 포함)의 kick → 물음 · apply 여전히 1번(같은 판)
//    B3 끝난 뒤 kick → 다시 묻지 않는다(실패로 끝났어도)
//    B4 조건이 안 맞는 kick → 잡지도 묻지도 않는다 · 그 뒤 조건이 맞으면 묻는다
//    B5 바쁠 때 kick → 남의 «작업 중» 을 건드리지 않는다 · 한가해진 뒤 kick 에 묻는다
//    B6 wait — 도는 판 없음 → 곧바로       B7 wait — 도는 중 → 놓기까지 끝난 뒤
//    B8 apply 가 던진다(곧바로 · 나중에) · 빈 답 → kick 은 던지지 않고 {ran:true, ok:false, error} · 놓고 · 자리를 비운다
//    B9 **새로 들인 값이 비었을 때** — facts 가 던진다 · 빈 값 → 묻지 않는다 · 던지지 않는다
//    B10 ★ [나중에](Esc 포함) → apply 0번 · «나중에» 를 1번 적는다 · {ran:false, why:"declined"} · 그 실행에서 다시 묻지 않는다
//    B11 ★ 묻지 못했다 — 창이 안 보임(잡지도 않는다) / 창을 못 띄움 · 모르는 답 · 묻기가 던짐(잡았다가 놓는다)
//         → apply 0번 · «나중에» 0번 · 다음 kick 에 다시 묻는다
//    B12 «나중에» 적기 · 놓기 · 잡기 · 보이나 판정이 던져도 답은 그대로다(던지지 않는다 · 자리가 남지 않는다)
//    B13 ★ «작업 중» 은 판정과 같은 순간에 잡는다(kick 이 돌아오기 전) — 잡은 판마다 놓기는 한 번
//   G. (#6535) rearm — 로그아웃 뒤 다시 로그인한 사람에게 처음 설정을 다시 본다
//    G1 답을 들은 뒤(설치 · [취소]) rearm → 다시 묻는다 · «나중에» 표시는 그대로 판정한다
//    G2 도는 판 중의 rearm 은 그 판을 건드리지 않는다 · 한 번도 안 물은 판의 rearm 은 아무 일 없다
//    G3 확인 창이 떠 있는 동안의 rearm — 그 창의 답(설치 · 취소)은 «답을 들었다» 로 남지 않는다
//   E. (#6066) 앱에서 로그인한 판은 묻지 않는다
//    E1 askless 참 → 확인 창 없이 잡기 → 깔기 → 놓기 · 다시 하지 않는다 · 판정이 막으면 깔지 않는다
//    E2 askless 가 참이 아니거나 던진다 → 묻는다          E3 배선 — askless 는 asklessFor · 묻는 판엔 [취소] 가 있다
//    E4 asklessFor — 앱에서 시작한 로그인이 연 그곳만 참. 다른 곳 · 표식 없음 · 앱 로그인 아님 · 토큰 판 · 대상 오류 → 묻는다
//    E5 배선 — 그곳은 첫 입장이 적고(그 뒤 입장은 지운다), 로그인 판이 끝나면 · 링크가 오면 · 계정이 바뀌면 걷는다
//   C. C1 · C2 · N1 줄 목록(firstRunRows) — 명령어 · 작업 폴더 · 웹에서 이 PC 쓰기(#6004), 도구 줄 없음
//      C3 확인 창(autoToolConfirmSpec) — 기본 단추는 [나중에] · 워크스페이스를 적는다 · «화면이 요청한 작업» 꼬리가 없다
//   D. 배선(main.mjs)
//    D1 워크스페이스 화면을 실은 뒤 kick(기다리지 않는다)
//    D2 묻기는 워크스페이스 창에 붙인 네이티브 확인이고 단추 번호를 그대로 돌려준다 · 사실은 그때 다시 잰다(파일)
//    D3 applySetup 은 연결 줄이 있을 때만 도구 설치 · 연결   D4 로그인 저장 전에 «아직 그 워크스페이스인가»
//    D5 AI 로그인 · 설정 시작은 «작업 중» 판정 전에 기다린다   D6 깔 때는 tools: [] · firstRunRows · «나중에» 는 표시를 적는다
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { autoToolPlan, firstRunRows, createAutoTool, ANSWER_INSTALL, ANSWER_CANCEL, quietGuestOk } from "./auto-tool.mjs";
import { autoToolConfirmSpec, autoToolFailSpec, setupFailLogLine } from "./computer-bridge.mjs";

const GW = "https://ws-1.example.test";
const TARGET = { mode: "account", gateway: GW, workspaceId: "ws-1" };
const FRESH = { target: TARGET, cliFound: false, boundGateway: null, skipped: false, busy: false, tried: false };
const tick = (ms = 0) => new Promise((res) => setTimeout(res, ms));

// ── A. 깔지 말지 ──────────────────────────────────────────────────────────
test("A1 새 PC(계정 방식 · 명령어 없음 · 매인 곳 없음 · 한가함 · 처음) → 깐다", () => {
  assert.deepEqual(autoToolPlan(FRESH), { run: true });
});
test("A2 · N6 명령어가 있고 이 PC 가 이미 웹에서 이 PC 쓰기에 등록됐다 → 안 묻는다(꺼져 있으면 사람이 끈 것이다)", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered: true }), { run: false, why: "has-node" });
});
test("N5 ★ (#6004) 명령어는 있는데 노드가 등록된 적 없다 → 묻는다(같은 확인 창 · 같은 줄)", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered: false }), { run: true });
  //  다른 조건은 그대로 본다 — 다른 워크스페이스에 매임 · 취소해 둠.
  assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered: false, boundGateway: "https://other.example.test" }), { run: false, why: "bound-elsewhere" });
  assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered: false, skipped: true }), { run: false, why: "skipped" });
});
test("N7 · N8 명령어가 있는데 노드 상태를 모른다(새로 들인 값이 빔) · 이 PC 가 게이트웨이 박스다 → 안 묻는다", () => {
  for (const nodeRegistered of [undefined, null, "false", 0]) {
    assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered }), { run: false, why: "node-unknown" }, String(nodeRegistered));
  }
  assert.deepEqual(autoToolPlan({ ...FRESH, cliFound: true, nodeRegistered: false, nodeSelfBox: true }), { run: false, why: "self-box" });
  //  명령어가 없는 새 PC 는 노드 상태를 보지 않는다(명령어가 없으면 노드도 없다).
  assert.deepEqual(autoToolPlan({ ...FRESH, nodeRegistered: undefined }), { run: true });
  assert.deepEqual(autoToolPlan({ ...FRESH, nodeRegistered: true, nodeSelfBox: true }), { run: true });
});
test("A3 이 PC 가 다른 워크스페이스에 매여 있다 → 안 깐다(엉뚱한 곳으로 옮겨 매지 않는다)", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "https://other.example.test" }), { run: false, why: "bound-elsewhere" });
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "https://ws-1.example.test:8443" }), { run: false, why: "bound-elsewhere" }, "포트만 달라도 다른 곳이다");
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "http://ws-1.example.test" }), { run: false, why: "bound-elsewhere" }, "프로토콜만 달라도 다른 곳이다");
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "주소 아님" }), { run: false, why: "bound-elsewhere" }, "못 읽는 주소가 적혀 있는데 깐다(모르면 하지 않는다)");
});
test("A4 경계 — 매인 곳이 같은 주소면(끝 빗금 · 대소문자만 다름) 깐다", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: GW }), { run: true });
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "https://WS-1.example.test/" }), { run: true });
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "https://ws-1.example.test/ui/" }), { run: true }, "경로만 다르면 같은 곳이다");
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "" }), { run: true }, "빈 글은 «매인 곳 없음» 이다");
  assert.deepEqual(autoToolPlan({ ...FRESH, boundGateway: "  " }), { run: true }, "공백뿐인 글도 «매인 곳 없음» 이다");
});
test("A5 사람이 [취소](또는 설정 칸의 나중에 하기)를 눌러 두었다 → 안 깐다", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, skipped: true }), { run: false, why: "skipped" });
});
test("A6 회사 서버에 직접 로그인한 판 → 안 깐다", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, target: { mode: "token", gateway: GW } }), { run: false, why: "mode" });
  //  워크스페이스 번호가 딸려 와도 방식이 계정이 아니면 권하지 않는다(번호 유무가 아니라 방식을 본다).
  assert.deepEqual(autoToolPlan({ ...FRESH, target: { mode: "token", gateway: GW, workspaceId: "ws-1" } }), { run: false, why: "mode" });
});
test("A7 대상을 모른다(오류 · 빈 값 · 주소 없음 · 워크스페이스 번호 없음) → 안 깐다 · 던지지 않는다", () => {
  for (const target of [{ error: "워크스페이스를 먼저 연 뒤에 설정하세요." }, null, undefined, "x", {}, { mode: "account", gateway: "", workspaceId: "ws-1" }, { mode: "account", gateway: GW }, { mode: "account", gateway: GW, workspaceId: "" }]) {
    assert.deepEqual(autoToolPlan({ ...FRESH, target }), { run: false, why: "target" }, JSON.stringify(target));
  }
  assert.deepEqual(autoToolPlan(null), { run: false, why: "target" });
  assert.deepEqual(autoToolPlan(undefined), { run: false, why: "target" });
});
test("A8 다른 작업이 도는 중 → 안 깐다", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, busy: true }), { run: false, why: "busy" });
});
test("A9 이번 실행에서 이미 해 봤다 → 안 깐다", () => {
  assert.deepEqual(autoToolPlan({ ...FRESH, tried: true }), { run: false, why: "tried" });
});
test("A10 사유가 겹치면 위에서부터 하나만 말한다", () => {
  const all = { target: { mode: "token", gateway: GW }, cliFound: true, boundGateway: "https://other.example.test", skipped: true, busy: true, tried: true };
  assert.equal(autoToolPlan(all).why, "tried");
  assert.equal(autoToolPlan({ ...all, tried: false }).why, "busy");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false, target: null }).why, "target");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false }).why, "mode");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false, target: TARGET }).why, "node-unknown");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false, target: TARGET, nodeRegistered: true }).why, "has-node");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false, target: TARGET, cliFound: false }).why, "skipped");
  assert.equal(autoToolPlan({ ...all, tried: false, busy: false, target: TARGET, cliFound: false, skipped: false }).why, "bound-elsewhere");
});

// ── B. 한 판의 순서 ───────────────────────────────────────────────────────
/** 가짜 배선 — 무엇을 어떤 순서로 불렀는지 적는다. answer = 사람이 누른 단추, gate = apply 를 붙잡아 두는 문. */
function rig(over = {}) {
  const log = [];
  const s = { facts: { ...FRESH }, visible: true, answer: ANSWER_INSTALL, askGate: null, gate: null, result: { ok: true }, log };
  const slot = createAutoTool({
    facts: () => (typeof s.facts === "function" ? s.facts() : s.facts),
    visible: over.visible || (() => s.visible),
    hold: over.hold || (() => { log.push(["hold"]); }),
    ...(over.askless ? { askless: over.askless } : {}),
    confirm: over.confirm || (async (target) => { log.push(["confirm", target]); if (s.askGate) await s.askGate; return s.answer; }),
    declined: over.declined || (() => { log.push(["declined"]); }),
    apply: over.apply || (async (target) => { log.push(["apply", target]); if (s.gate) await s.gate; return s.result; }),
    release: over.release || (() => { log.push(["release"]); }),
  });
  const n = (k) => log.filter((e) => e[0] === k).length;
  return { s, slot, log, n };
}
const gate = () => { let open; const p = new Promise((res) => { open = res; }); return { p, open }; };

test("B1 [설치] → 한 번 묻고 한 번 깐다 — 그때 본 대상이 그대로 가고, 묻기 전에는 깔지 않는다", async () => {
  const { slot, log } = rig();
  assert.deepEqual(await slot.kick(), { ran: true, ok: true });
  assert.deepEqual(log, [["hold"], ["confirm", TARGET], ["apply", TARGET], ["release"]], "순서가 잡기 → 묻기 → 깔기 → 놓기가 아니다");
  assert.equal(slot.running(), false, "끝났는데 자리가 남았다");
});
test("B2 도는 중에 또 불러도 한 번만 묻고 한 번만 깐다 — 묻는 창이 떠 있는 동안에도", async () => {
  const asking = rig();
  const q = gate(); asking.s.askGate = q.p;
  const a = asking.slot.kick(); const b = asking.slot.kick();
  await tick();
  assert.equal(asking.slot.running(), true);
  assert.deepEqual([asking.n("hold"), asking.n("confirm")], [1, 1], "확인 창을 겹쳐 띄웠다");
  q.open();
  assert.deepEqual([await a, await b], [{ ran: true, ok: true }, { ran: true, ok: true }]);
  const installing = rig();
  const g = gate(); installing.s.gate = g.p;
  const c = installing.slot.kick(); await tick(); const d = installing.slot.kick(); await tick();
  assert.deepEqual([installing.n("confirm"), installing.n("apply")], [1, 1], "겹쳐 깔았다");
  g.open(); await c; await d;
  assert.deepEqual([installing.n("hold"), installing.n("confirm"), installing.n("apply"), installing.n("release")], [1, 1, 1, 1]);
});
test("B3 끝난 뒤에는 다시 묻지 않는다 — 실패로 끝났어도(입장할 때마다 되풀이하지 않는다)", async () => {
  const ok = rig();
  await ok.slot.kick();
  assert.deepEqual(await ok.slot.kick(), { ran: false, why: "tried" });
  assert.deepEqual([ok.n("confirm"), ok.n("apply"), ok.n("hold")], [1, 1, 1]);
  const bad = rig(); bad.s.result = { ok: false, error: "네트워크에 연결하지 못했습니다." };
  assert.deepEqual(await bad.slot.kick(), { ran: true, ok: false, error: "네트워크에 연결하지 못했습니다." });
  assert.deepEqual(await bad.slot.kick(), { ran: false, why: "tried" });
  assert.deepEqual([bad.n("confirm"), bad.n("apply")], [1, 1], "실패한 설치를 같은 실행에서 다시 묻거나 되풀이했다");
});
test("B4 조건이 안 맞으면 잡지도 묻지도 않는다 — «해 봤다» 로 치지 않아 조건이 맞게 바뀌면 그때 묻는다", async () => {
  const { s, slot, n } = rig();
  s.facts = { ...FRESH, target: { error: "워크스페이스를 먼저 연 뒤에 설정하세요." } };
  assert.deepEqual(await slot.kick(), { ran: false, why: "target" });
  s.facts = { ...FRESH, cliFound: true, nodeRegistered: true };
  assert.deepEqual(await slot.kick(), { ran: false, why: "has-node" });
  assert.deepEqual([n("hold"), n("confirm"), n("apply"), n("release")], [0, 0, 0, 0], "명령어가 이미 있는 PC 에 물었다");
  s.facts = { ...FRESH };
  assert.deepEqual(await slot.kick(), { ran: true, ok: true });
  assert.deepEqual([n("confirm"), n("apply")], [1, 1]);
});
test("B5 바쁠 때는 미룬다 — 남의 «작업 중» 을 잡지도 놓지도 않는다. 한가해진 뒤의 입장에서 묻는다", async () => {
  const { s, slot, n } = rig();
  s.facts = { ...FRESH, busy: true };
  assert.deepEqual(await slot.kick(), { ran: false, why: "busy" });
  assert.deepEqual([n("hold"), n("confirm"), n("release")], [0, 0, 0], "다른 작업이 도는 중인데 그 표시를 건드렸다");
  s.facts = { ...FRESH };
  assert.deepEqual(await slot.kick(), { ran: true, ok: true });
  assert.deepEqual([n("confirm"), n("apply")], [1, 1]);
});
test("B6 wait — 도는 판이 없으면 곧바로 끝난다", async () => {
  const { slot } = rig();
  let done = false;
  await Promise.race([slot.wait().then(() => { done = true; }), tick(50)]);
  assert.equal(done, true);
});
test("B7 wait — 도는 중이면 설치가 끝나고 «작업 중» 을 놓은 뒤에 끝난다", async () => {
  const { s, slot, log } = rig();
  const g = gate(); s.gate = g.p;
  void slot.kick();
  let done = false;
  const w = slot.wait().then(() => { done = true; });
  await tick(20);
  assert.equal(done, false, "설치가 끝나기 전에 기다림이 풀렸다");
  g.open(); await w;
  assert.equal(done, true);
  assert.deepEqual(log.map((e) => e[0]), ["hold", "confirm", "apply", "release"], "놓기 전에 기다림이 풀렸다 — 기다리던 쪽이 «작업 중» 에 걸린다");
  assert.equal(slot.running(), false);
});
test("B8 설치가 던져도 kick 은 던지지 않는다 — 실패로 답하고, «작업 중» 을 놓고, 자리를 비운다", async () => {
  const sync = rig({ apply: () => { throw new Error("곧바로 던짐"); } });
  assert.deepEqual(await sync.slot.kick(), { ran: true, ok: false, error: "곧바로 던짐" });
  assert.equal(sync.slot.running(), false, "던진 뒤에 자리가 남았다 — 기다리는 쪽이 영영 걸린다");
  assert.equal(sync.n("release"), 1, "던진 판의 «작업 중» 을 놓지 않는다");
  const late = rig({ apply: async () => { await tick(); throw new Error("나중에 던짐"); } });
  const k = late.slot.kick();
  await tick(); await late.slot.wait();
  assert.deepEqual(await k, { ran: true, ok: false, error: "나중에 던짐" });
  assert.deepEqual([late.slot.running(), late.n("release")], [false, 1]);
  const odd = rig(); odd.s.result = null;
  assert.deepEqual(await odd.slot.kick(), { ran: true, ok: false, error: "라이블리 도구를 설치하지 못했습니다." }, "답이 비었는데 성공으로 읽는다");
});
test("B9 사실을 못 구하면(던짐 · 빈 값) 묻지 않는다 · 던지지 않는다", async () => {
  const { s, slot, n } = rig();
  s.facts = () => { throw new Error("계정 서버 주소가 올바르지 않습니다."); };
  assert.deepEqual(await slot.kick(), { ran: false, why: "target" });
  s.facts = () => null;
  assert.deepEqual(await slot.kick(), { ran: false, why: "target" });
  assert.deepEqual([n("hold"), n("confirm"), n("apply")], [0, 0, 0]);
});
test("B10 ★ [나중에] → 깔지 않는다 · «나중에» 를 한 번 적는다 · 그 실행에서 다시 묻지 않는다", async () => {
  const { s, slot, log, n } = rig();
  s.answer = ANSWER_CANCEL;
  assert.deepEqual(await slot.kick(), { ran: false, why: "declined" });
  assert.deepEqual(log, [["hold"], ["confirm", TARGET], ["declined"], ["release"]], "거절했는데 깔았거나 «나중에» 를 적지 않았다");
  assert.deepEqual(await slot.kick(), { ran: false, why: "tried" });
  assert.deepEqual([n("confirm"), n("apply"), n("declined")], [1, 0, 1], "거절한 사람에게 같은 실행에서 또 물었다");
  assert.deepEqual([ANSWER_INSTALL, ANSWER_CANCEL], [0, 1], "단추 번호가 확인 창(C3)의 순서와 어긋난다");
});
test("B11 ★ 묻지 못했으면 깔지도 «나중에» 를 적지도 않는다 — 다음 입장에서 다시 묻는다", async () => {
  //  창이 안 보인다 — 잡지도 묻지도 않는다
  const hidden = rig(); hidden.s.visible = false;
  assert.deepEqual(await hidden.slot.kick(), { ran: false, why: "unseen" });
  assert.deepEqual(hidden.log, [], "안 보이는 창에 «작업 중» 을 잡거나 확인을 띄웠다");
  hidden.s.visible = true;
  assert.deepEqual(await hidden.slot.kick(), { ran: true, ok: true }, "창이 안 보였던 것을 «해 봤다» 로 쳤다");
  //  창을 못 띄웠다 · 모르는 답 · 묻기가 던졌다 — 사람이 답한 것이 아니다. 잡았던 «작업 중» 은 놓는다.
  for (const [name, confirm] of [
    ["창을 못 띄움(null)", async () => null],
    ["오류 번호(-1)", async () => -1],
    ["모르는 단추(2)", async () => 2],
    ["글자 0", async () => "0"],
    ["참", async () => true],
    ["빈 답", async () => undefined],
    ["던짐", async () => { throw new Error("창이 사라졌습니다."); }],
  ]) {
    const calls = [];
    let blind = true;
    const slot = createAutoTool({
      facts: () => ({ ...FRESH }), visible: () => true, hold: () => { calls.push("hold"); },
      confirm: async (t) => { calls.push("confirm"); return blind ? confirm(t) : ANSWER_INSTALL; },
      declined: () => { calls.push("declined"); }, apply: async () => { calls.push("apply"); return { ok: true }; }, release: () => { calls.push("release"); },
    });
    assert.deepEqual(await slot.kick(), { ran: false, why: "unseen" }, name);
    assert.deepEqual(calls, ["hold", "confirm", "release"], `${name} — 사람이 답하지 않았는데 깔거나 «나중에» 를 적었다(또는 «작업 중» 을 놓지 않았다)`);
    assert.equal(slot.running(), false, name);
    blind = false;
    assert.deepEqual(await slot.kick(), { ran: true, ok: true }, `${name} — 묻지 못한 것을 «해 봤다» 로 쳤다`);
    assert.equal(calls.filter((c) => c === "apply").length, 1, name);
  }
});
test("B12 «나중에» 적기 · 놓기 · 잡기 · 보이나 판정이 던져도 답은 그대로다(던지지 않는다 · 자리가 남지 않는다)", async () => {
  const a = rig({ declined: () => { throw new Error("디스크가 가득 찼습니다."); } }); a.s.answer = ANSWER_CANCEL;
  assert.deepEqual(await a.slot.kick(), { ran: false, why: "declined" });
  assert.deepEqual([a.n("apply"), a.n("release")], [0, 1]);
  const b = rig({ release: () => { throw new Error("상태를 읽지 못했습니다."); } });
  assert.deepEqual(await b.slot.kick(), { ran: true, ok: true });
  assert.equal(b.slot.running(), false, "놓다가 던진 뒤에 자리가 남았다");
  const c = rig({ hold: () => { throw new Error("잡지 못했습니다."); } });
  assert.deepEqual(await c.slot.kick(), { ran: false, why: "unseen" });
  assert.deepEqual([c.n("confirm"), c.n("apply"), c.slot.running()], [0, 0, false], "«작업 중» 을 못 잡았는데 물었다");
  const d = rig({ visible: () => { throw new Error("창이 없습니다."); } });
  assert.deepEqual(await d.slot.kick(), { ran: false, why: "unseen" });
  assert.deepEqual(d.log, []);
  const e = rig({ visible: () => "yes" });
  assert.deepEqual(await e.slot.kick(), { ran: false, why: "unseen" }, "참이 아닌 값을 «보인다» 로 읽는다");
});
test("B13 ★ «작업 중» 은 판정과 같은 순간에 잡는다 — kick 이 돌아왔을 때 이미 잡혀 있고, 묻기는 그 뒤다", async () => {
  const { s, slot, log, n } = rig();
  const q = gate(); s.askGate = q.p;
  const k = slot.kick();
  assert.deepEqual(log, [["hold"]], "한 틱 뒤에 잡는다 — 그 사이 시작한 다른 동작의 표시를 덮어쓴다");
  assert.equal(slot.running(), true, "잡았는데 자리가 비어 있다 — 겹쳐 묻는다");
  await tick();
  assert.equal(n("confirm"), 1);
  q.open(); await k;
  assert.deepEqual([n("hold"), n("release")], [1, 1], "잡은 판마다 놓기는 한 번이다");
});
//  G. (#6535) 로그아웃 뒤 다시 로그인한 사람의 CLI 로그인은 처음 설정이 잇는다 — «이번 실행에서 답을 들었다» 는 앞사람의 답이다.
test("G1 ★ 답을 들은 뒤에는 묻지 않다가, rearm(로그아웃) 뒤의 kick 에서는 다시 묻고 깐다", async () => {
  const { slot, n } = rig();
  await slot.kick();
  assert.deepEqual(await slot.kick(), { ran: false, why: "tried" });
  slot.rearm();
  assert.deepEqual(await slot.kick(), { ran: true, ok: true }, "로그아웃 뒤 다음 로그인에서 처음 설정을 다시 보지 않는다");
  assert.deepEqual([n("confirm"), n("apply")], [2, 2]);
  //  [취소] 로 답한 판도 같다 — 그 답은 앞사람의 것이다(«나중에» 파일은 판정의 사실이라 rearm 이 지우지 않는다).
  const d = rig(); d.s.answer = ANSWER_CANCEL;
  await d.slot.kick(); d.slot.rearm(); d.s.answer = ANSWER_INSTALL;
  assert.deepEqual(await d.slot.kick(), { ran: true, ok: true });
  const skip = rig(); skip.s.answer = ANSWER_CANCEL;
  await skip.slot.kick(); skip.slot.rearm(); skip.s.facts = { ...FRESH, skipped: true };
  assert.deepEqual(await skip.slot.kick(), { ran: false, why: "skipped" }, "rearm 이 «나중에» 표시까지 무시한다");
});
test("G2 도는 판 중의 rearm 은 그 판을 건드리지 않는다 — 한 번만 깐다 · 한 번도 안 물은 판의 rearm 은 아무 일 없다", async () => {
  const { s, slot, n } = rig();
  const g = gate(); s.gate = g.p;
  const k = slot.kick(); await tick();
  slot.rearm();
  const again = slot.kick();   // 도는 판이 있으면 그 판을 돌려준다
  g.open();
  assert.deepEqual([await k, await again], [{ ran: true, ok: true }, { ran: true, ok: true }]);
  assert.deepEqual([n("confirm"), n("apply")], [1, 1], "도는 중의 rearm 으로 겹쳐 깔았다");
  const fresh = rig();
  fresh.slot.rearm();
  assert.deepEqual([fresh.n("hold"), fresh.n("confirm")], [0, 0], "rearm 만으로 무언가를 했다");
  assert.deepEqual(await fresh.slot.kick(), { ran: true, ok: true });
});
test("G3 ★ 확인 창이 떠 있는 동안 rearm(로그아웃) → 그 창의 답은 «답을 들었다» 로 남지 않는다 — 다음 kick 에 다시 묻는다(격리 리뷰)", async () => {
  for (const answer of [ANSWER_INSTALL, ANSWER_CANCEL]) {
    const { s, slot, n } = rig();
    const q = gate(); s.askGate = q.p; s.answer = answer;
    const k = slot.kick(); await tick();
    assert.equal(n("confirm"), 1);
    slot.rearm();          // 창이 떠 있는 동안 로그아웃
    q.open(); await k;
    s.askGate = null; s.answer = ANSWER_INSTALL;
    assert.deepEqual(await slot.kick(), { ran: true, ok: true }, `로그아웃 전에 뜬 창의 답(${answer})이 다음 로그인의 처음 설정을 막았다`);
    assert.equal(n("confirm"), 2);
  }
});

// ── C. 줄 목록 ────────────────────────────────────────────────────────────
test("E1 ★ (#6066) 앱에서 로그인한 판(askless) → 묻지 않고 곧바로 깐다 — 잡기 → 깔기 → 놓기 · 그 실행에서 다시 하지 않는다", async () => {
  const r = rig({ askless: () => true });
  assert.deepEqual(await r.slot.kick(), { ran: true, ok: true });
  assert.deepEqual(r.log, [["hold"], ["apply", TARGET], ["release"]], "묻지 않는 판에서 확인 창을 띄웠거나 순서가 다르다");
  assert.deepEqual(await r.slot.kick(), { ran: false, why: "tried" }, "한 실행에서 두 번 깐다");
  //  조건이 안 맞으면 묻지 않는 판이어도 깔지 않는다(판정이 먼저다).
  const no = rig({ askless: () => true }); no.s.facts = { ...FRESH, skipped: true };
  assert.deepEqual(await no.slot.kick(), { ran: false, why: "skipped" });
  assert.equal(no.n("apply"), 0);
});
test("E2 ★ (#6066) askless 가 참이 아니거나(거짓 · 참 같은 값 · 없음) 던지면 묻는다 — 모르면 묻는다", async () => {
  for (const askless of [() => false, () => "true", () => 1, () => { throw new Error("x"); }, undefined]) {
    const r = rig(askless ? { askless } : {});
    await r.slot.kick();
    assert.equal(r.n("confirm"), 1, `묻지 않았다: ${String(askless)}`);
  }
});
test("C1 · C2 · N1 (#6004) 밟는 줄은 명령어 · 작업 폴더 · 웹에서 이 PC 쓰기(그 순서) — 도구 줄은 없다", () => {
  const rows = firstRunRows({ workRoot: "~/workspace" });
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [["cli", "wait"], ["workroot", "wait"], ["node", "wait"]], "처음 설치가 웹에서 이 PC 쓰기를 켜지 않는다");
  assert.ok(rows.every((r) => typeof r.label === "string" && r.label.length > 0));
  assert.equal(rows[1].label, "작업 폴더 등록 · ~/workspace");
  assert.notEqual(firstRunRows(), firstRunRows(), "같은 배열을 돌려주면 한 판의 표시가 다음 판에 남는다");
  //  새로 들인 값이 비었을 때 — 경로를 모르면 경로만 빼고 줄은 그대로다(«undefined» 를 적지 않는다).
  for (const workRoot of [undefined, null, "", "  "]) {
    const r = firstRunRows({ workRoot });
    assert.deepEqual(r.map((x) => x.id), ["cli", "workroot", "node"]);
    assert.equal(r[1].label, "작업 폴더 등록", String(workRoot));
  }
});

test("C3 ★ 확인 창 — 한 줄로 무엇이 되는지만(작은 부연 글 없음) · [나중에] 없음 · 앱에서 로그인했으면 [설정하기] 하나", () => {
  const own = autoToolConfirmSpec({ canCancel: false });
  assert.deepEqual(own.buttons, ["설정하기"], "앱의 [로그인하기] 로 로그인했는데 미룰 단추가 있다");
  assert.deepEqual([own.defaultId, own.cancelId], [ANSWER_INSTALL, ANSWER_INSTALL]);
  assert.equal(own.message, "이 PC에서 라이블리 AI를 쓸 수 있게 설정합니다");
  assert.equal(own.detail, undefined, "작은 부연 글이 있다");
  //  N2 — 링크로 로그인된 계정(또는 모름) · 기본값: [취소] 가 있고 Enter · Esc 가 [취소] 다(링크 하나로 남의 워크스페이스에 매이지 않게).
  for (const spec of [autoToolConfirmSpec({ canCancel: true }), autoToolConfirmSpec(), autoToolConfirmSpec({})]) {
    assert.deepEqual(spec.buttons, ["설정하기", "취소"]);
    assert.equal(spec.buttons[ANSWER_INSTALL], "설정하기"); assert.equal(spec.buttons[ANSWER_CANCEL], "취소");
    assert.deepEqual([spec.defaultId, spec.cancelId], [ANSWER_CANCEL, ANSWER_CANCEL], "링크로 들어온 판에서 엔터 · Esc 가 설치로 간다");
    assert.equal(spec.message, own.message); assert.equal(spec.detail, undefined);
  }
  for (const spec of [own, autoToolConfirmSpec()]) {
    assert.ok(!spec.buttons.includes("나중에"), "[나중에] 가 남았다");
    assert.ok(!/«|»|워크스페이스 화면이 요청한/.test(spec.message), "화면 글에 겹화살괄호 · 화면이 청했다는 꼬리");
  }
});

// ── D. 배선 ───────────────────────────────────────────────────────────────
const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
const fnOf = (head) => { const at = main.indexOf(head); assert.ok(at > 0, `${head} 를 찾지 못했다`); return main.slice(at, main.indexOf("\n}\n", at)); };

test("D1 워크스페이스 화면을 실은 뒤에 설치를 권한다 — 입장은 그것을 기다리지 않는다", () => {
  const fn = fnOf("async function enterWorkspaceInApp(");
  const load = fn.indexOf("await appWin.loadURL(exchange.href);"), kick = fn.indexOf("kickAutoTool();");
  assert.ok(load > 0 && kick > load, "화면을 싣기 전에 걸거나 걸지 않는다");
  assert.ok(!/await\s+kickAutoTool\(\)/.test(fn), "입장이 설치가 끝나길 기다린다");
});
test("D1b ★ 화면이 스스로 새로고침해 첫 싣기가 밀린 것(ERR_ABORTED)은 입장 실패가 아니다 — 계정 홈으로 되돌리지 않고 이어 간다", () => {
  const fn = fnOf("async function enterWorkspaceInApp(");
  const at = fn.indexOf("await appWin.loadURL(exchange.href);"), caught = fn.slice(at, fn.indexOf("resetNotifyBinding();", at));
  assert.match(caught, /catch \(e\) \{[\s\S]*if \(!loadReplaced\(e\)\) throw e;/, "밀린 싣기를 실패로 던진다 — 「라이블리 화면을 열지 못했습니다」 창이 뜬다");
  assert.match(caught, /if \(superseded\(\) \|\| !appWin \|\| appWin\.isDestroyed\(\)\) throw enterError\("superseded"/, "닫힌 창이나 뒤의 입장을 이어 만진다");
  const src = main.slice(main.indexOf("const loadReplaced = ")); const loadReplaced = new Function(src.slice(0, src.indexOf("\n")) + " return loadReplaced;")();
  assert.equal(loadReplaced(Object.assign(new Error("ERR_ABORTED (-3) loading 'https://x/'"), { code: "ERR_ABORTED", errno: -3 })), true);
  for (const e of [Object.assign(new Error("ERR_FAILED (-2)"), { code: "ERR_FAILED", errno: -2 }), Object.assign(new Error("x"), { code: "ERR_CONNECTION_REFUSED", errno: -102 }), new Error("x"), null]) assert.equal(loadReplaced(e), false);
});
test("D2 · D6 묻기는 워크스페이스 창에 붙인 네이티브 확인이다 — 사실은 그때 다시 재고, 깔 때는 도구 목록이 비고 줄은 firstRunRows 다", () => {
  const at = main.indexOf("const autoTool = createAutoTool({");
  assert.ok(at > 0, "권하는 자리가 없다");
  const blk = main.slice(at, main.indexOf("\n});\n", at));
  //  판단 · 순서(보이나 → 잡기 → 묻기 → 깔기 → 놓기)는 auto-tool.mjs 가 한다(B 행). 여기는 그 칸들에 무엇을 이었나만 본다.
  assert.match(blk, /visible: \(\) => appWinVisible\(\) && !appWin\.isMinimized\(\),/, "숨긴 · 내린 창에도 묻는다");
  assert.match(blk, /hold: \(\) => \{ computerBusy = "tool-install"; pushComputerChange\(\); \},/);
  assert.match(blk, /confirm: \(\) => dialog\.showMessageBox\(appWin, autoToolConfirmSpec\(\{ canCancel: true \}\)\)\.then\(\(r\) => r\.response, \(\) => null\),/,
    "네이티브 확인이 아니거나, 누른 단추 번호를 그대로 돌려주지 않는다(창 오류를 [취소] 로 읽으면 사람이 고르지 않은 취소가 남는다) · 또는 묻는 판에 [취소] 가 없다");
  //  E3 (#6066) 묻지 않는 판은 앱의 로그인 하나뿐이다 — 다른 값(링크 · 다시 켬)이면 묻는다.
  assert.match(blk, /askless: \(target\) => asklessFor\(\{ accountByApp, appLoginGateway, target \}\),/, "묻지 않는 판이 그 로그인이 연 곳에 묶여 있지 않다");
  assert.match(blk, /declined: \(\) => markSetupLater\(\),/, "[취소] 를 적지 않는다");
  //  N5 — 노드 상태: 이번 실행에서 읽은 적이 없으면 null(모름 → 묻지 않는다). 게이트웨이 박스면 묻지 않는다.
  assert.match(blk, /nodeRegistered: nodeKnown \? !!state\.nodeRegistered : null,/);
  assert.match(blk, /nodeSelfBox: state\.nodeSelfBox === true,/);
  assert.match(blk, /await applySetup\(\{ tools: \[\], target, rows: firstRunRows\(\{ workRoot: tildePath\(WORK_ROOT\) \}\), still \}\);/);
  assert.match(blk, /still = \(\) => sameLoginTarget\(target, aiLoginTargetNow\(\)\);/, "까는 사이에 워크스페이스를 옮긴 것을 모른다");
  //  격리 실행의 묻지 않는 준비(#6707)는 여기서만 시작하고, 해도 되는지는 quietGuestOk 가 정한다(G1 이 표로 본다). 까기 전에 적어 둔 사람과 견준다.
  assert.match(blk, /const before = accountEmail,[^\n]*\n\s+const r = await applySetup\(/, "까는 사이에 사람이 바뀐 것을 모른다");
  assert.match(blk, /if \(quietGuestOk\(\{ fresh, before, now: accountEmail, sameTarget: still\(\) \}\)\) await guest\?\.begin\(target\.gateway\);\n\s+return r;/);
  assert.equal(main.split("guest?.begin(").length - 1, 1, "묻지 않는 준비를 시작하는 자리가 둘이다");
  assert.match(blk, /if \(computerBusy === "tool-install"\) computerBusy = null;/, "끝난 뒤에도 «작업 중» 이 남는다(또는 남의 표시를 지운다)");
  //  사실은 그 자리에서 다시 잰다(파일 유무) — 30초 폴링의 옛 값으로 판단하지 않고, 입장마다 상태 전체를 다시 읽지도 않는다.
  assert.match(blk, /cliFound: !!locateCli\(existsSync\),/);
  assert.match(blk, /skipped: existsSync\(SETUP_SKIPPED_FILE\),/);
  //  (#6535) 매인 곳은 살아 있는 연결(CLI 로그인 · 노드 · 여러 곳 목록)이 있을 때만 — 로그아웃이 남긴 gateway-url 한 줄로는 «다른 곳» 이 아니다.
  assert.match(blk, /boundGateway: pcLive\(\) \? readTrim\(join\(LIVELY_DIR, "gateway-url"\)\) : null,/);
  //  «다른 작업» 은 이 컴퓨터의 작업(명령어 실행 · 설정 칸의 동작 · AI 로그인)이다. 로그인 · 앱 주소 처리 중은 넣지 않는다 —
  //   처음 온 사람은 바로 그 흐름 안에서 들어오므로, 넣으면 정작 그 사람에게 권하지 않는다.
  assert.match(blk, /busy: !!\(running \|\| computerBusy \|\| aiLoginSlot\.current\(\)\)/, "다른 작업이 도는 중에도 묻는다");
  assert.ok(!/signingIn|linkBusy/.test(blk), "로그인 · 앱 주소 처리 중이라고 미룬다 — 처음 온 사람이 그 흐름으로 들어온다");
  const kick = main.slice(main.indexOf("function kickAutoTool() {"), main.indexOf("function markSetupLater() {"));
  assert.ok(kick.includes("void autoTool.kick().then(reportAutoToolFail") && !kick.includes("refreshState"), "입장마다 상태 전체를 다시 읽는다 · 결과를 버린다");
  //  «나중에» 표시는 설정 칸의 [나중에 하기] 와 같은 파일이다 — 적는 자리는 하나.
  assert.equal(main.split("writeFileSync(SETUP_SKIPPED_FILE").length - 1, 1, "«나중에» 를 적는 자리가 둘이다");
  //  applySetup 을 부르는 자리는 셋(설정 · AI 로그인의 도구 설치 · 이 자리)이고 셋 다 네이티브 확인 뒤다(desktop-core.test.mjs CB14 가 수를 못박는다).
  assert.equal(main.split("applySetup(").length - 1, 4);
});
test("G1 ★ 격리 실행을 묻지 않고 준비할 판 — 라이블리가 없던 컴퓨터에서 같은 사람이 같은 곳에 있을 때만", () => {
  const ok = { fresh: true, before: "kim@example.com", now: "kim@example.com", sameTarget: true };
  assert.equal(quietGuestOk(ok), true);
  for (const [why, o] of [
    ["명령어를 이미 쓰던 컴퓨터(노드만 새로 켠다)", { fresh: false }], ["판정을 모른다", { fresh: undefined }], ["까는 사이에 다른 사람이 로그인했다", { now: "lee@example.com" }],
    ["까는 사이에 로그아웃했다", { now: null }], ["처음부터 누구인지 몰랐다", { before: null, now: null }], ["빈 글", { before: "", now: "" }], ["다른 워크스페이스로 옮겼다", { sameTarget: false }],
  ]) assert.equal(quietGuestOk({ ...ok, ...o }), false, `묻지 않고 준비한다: ${why}`);
  assert.equal(quietGuestOk(), false);
});
test("G2 ★ 까는 일은 «라이블리가 없던 컴퓨터인가» 를 판정한 때의 사실로 받는다 — 깔고 나면 언제나 명령어가 있다", async () => {
  for (const [cliFound, fresh] of [[false, true], [true, false], [undefined, false]]) {
    const got = [], { s, slot } = rig({ apply: async (_t, o) => { got.push(o); return { ok: true }; } }); Object.assign(s.facts, { cliFound, nodeRegistered: false });
    await slot.kick(); assert.deepEqual(got, [{ fresh }], String(cliFound));
  }
});
test("D7 ★ [취소] 를 줄 판 — 앱의 로그인(loginStart)이면 없음 · 앱 주소가 계정을 들여오거나 바꾸면 있음 · 로그아웃 · 다시 켬도 있음", () => {
  assert.match(main, /^let accountByApp = false;$/m, "앱을 다시 켜서 누가 로그인했는지 모를 때 [취소] 없이 묻는다");
  const ls = fnOf("async function loginStart(");
  const plant = ls.indexOf("await switchAccountSession("), mark = ls.indexOf("accountByApp = true;"), ok = ls.indexOf("if (!state.accountLoggedIn) return fail(");
  assert.ok(plant > 0 && ok > plant && mark > ok, "세션을 심고 확인하기 전에 «앱에서 로그인함» 으로 적는다");
  assert.equal(main.split("accountByApp = true;").length - 1, 1, "앱의 로그인 말고도 [취소] 를 빼는 자리가 있다");
  const dl = fnOf("async function routeDeepLink(");
  const before = dl.indexOf("const before = state.accountLoggedIn ? accountEmail : null;"), sw = dl.indexOf("await switchAccountSession(x.session);");
  assert.ok(before > 0 && sw > before, "링크가 계정을 바꾸기 전의 계정을 적어 두지 않는다");
  assert.match(dl, /if \(!before \|\| before\.toLowerCase\(\) !== String\(x\.account\.email \|\| ""\)\.toLowerCase\(\)\) \{ accountByApp = false;/, "링크가 들여온 계정에 [취소] 없이 묻는다");
  assert.match(main, /if \(!next\.accountLoggedIn && selectedGatewayUrl\) \{[^\n]*accountByApp = false;/, "로그아웃 뒤에도 앱 로그인으로 친다");
});
test("D8 노드 상태가 처음 읽히는 순간 다시 본다 — 입장 때 몰라서 미룬 PC 에 묻는다(한 번만)", () => {
  const fn = fnOf("async function refreshNodeStatus(");
  const patch = fn.indexOf("patchState({ nodeRegistered: !!n.registered"), kick = fn.indexOf("if (!nodeKnown) { nodeKnown = true; try { kickAutoTool(); }");
  assert.ok(patch > 0 && kick > patch, "읽은 값을 적기 전에 묻거나, 처음 읽힐 때 다시 보지 않는다");
  assert.ok(fn.indexOf("if (!r.ok || !n) { publishState(); return; }") < kick, "못 읽었는데 «읽었다» 로 친다");
  assert.equal(main.split("nodeKnown = true").length - 1, 1);
});
test("D3 · D4 applySetup — 연결 줄이 있을 때만 도구를 깔고, 로그인 저장 전에 «아직 그 워크스페이스인가» 를 본다", () => {
  const fn = fnOf("async function applySetup(");
  const guard = fn.indexOf('if (hasRow("connect")) {'), inst = fn.indexOf('start("install-multi"');
  assert.ok(guard > 0 && inst > guard, "연결 줄이 없어도 도구 설치를 밟는다");
  const still = fn.indexOf("if (still && !still())"), save = fn.indexOf('start("login-token"');
  assert.ok(still > 0 && save > still, "워크스페이스가 바뀌었는데도 로그인 정보를 저장한다");
  assert.ok(fn.indexOf("await ensureCli(") < still, "명령어를 깔기도 전에 판정한다(오래 걸리는 것은 설치다)");
});
test("D4b 새 PC 자동 설정은 도구 연결 줄이 없어도 키트 복구를 먼저 밟는다", () => {
  const fn = fnOf("async function applySetup(");
  const connectEnd = fn.indexOf('\n  }\n\n  // 새 PC 자동 설정');
  const repair = fn.indexOf("await repairSetupKit(rows");
  const workroot = fn.indexOf('if (hasRow("workroot")) {');
  assert.ok(connectEnd > 0 && repair > connectEnd && workroot > repair,
    "키트 복구가 도구 연결 조건 안에 있어 새 PC 자동 설정에서 실행되지 않는다");
});
test("D5 AI 로그인 · 설정 시작은 «작업 중» 으로 거절하기 전에 앱이 권한 설치(묻는 중 포함)를 기다린다", () => {
  for (const head of ["async function computerAiLogin(", "async function computerSetupApply("]) {
    const fn = fnOf(head);
    const wait = fn.indexOf("await autoTool.wait();"), busy = fn.indexOf("COMPUTER_BUSY");
    assert.ok(wait > 0 && busy > wait, `${head} — 앱이 권한 설치를 기다리지 않고 거절한다`);
  }
});

test("E4 ★ (#6066 격리 리뷰) 묻지 않는 곳은 앱에서 시작한 로그인이 연 그 워크스페이스 하나뿐", async () => {
  const { asklessFor } = await import("./auto-tool.mjs");
  const A = "https://a.lvly.io", B = "https://b.lvly.io";
  const at = (g) => ({ mode: "account", gateway: g, workspaceId: "w" });
  assert.equal(asklessFor({ accountByApp: true, appLoginGateway: A, target: at(A) }), true);
  for (const [why, o] of [
    ["로그인 뒤 링크가 다른 곳을 열었다", { accountByApp: true, appLoginGateway: A, target: at(B) }],
    ["그 로그인의 입장이 아니다(표식 없음)", { accountByApp: true, appLoginGateway: null, target: at(A) }],
    ["빈 표식", { accountByApp: true, appLoginGateway: "", target: at(A) }],
    ["앱의 로그인이 아니다", { accountByApp: false, appLoginGateway: A, target: at(A) }],
    ["참 같은 값", { accountByApp: 1, appLoginGateway: A, target: at(A) }],
    ["회사 서버 토큰 판", { accountByApp: true, appLoginGateway: A, target: { mode: "token", gateway: A } }],
    ["대상 오류", { accountByApp: true, appLoginGateway: A, target: { error: "x", mode: "account", gateway: A } }],
    ["대상 없음", { accountByApp: true, appLoginGateway: A, target: null }],
    ["인자 없음", undefined],
  ]) assert.equal(asklessFor(o), false, `묻지 않는다: ${why}`);
});

test("E5 ★ (#6066 격리 리뷰) 그 곳 표식의 수명 — 첫 입장이 적고 · 로그인 판 끝 · 링크 · 계정 바뀜에 걷는다", () => {
  const src = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(src, /accountByApp = true;[^\n]*\n\s*appLoginArmed = true;/, "앱 로그인이 표식을 켜지 않는다");
  assert.match(src, /appLoginGateway = appLoginArmed \? target\.gatewayUrl : null;\s*\n\s*appLoginArmed = false;\s*\n\s*kickAutoTool\(\);/, "입장이 그곳을 적고 끄지 않는다");
  assert.match(src, /\} finally \{ signingIn = false; appLoginArmed = false; \}/, "로그인 판이 끝나도 표식이 남는다");
  const link = src.slice(src.indexOf("async function routeDeepLink"));
  assert.ok(link.indexOf("appLoginArmed = false; appLoginGateway = null;") > 0 && link.indexOf("appLoginArmed = false; appLoginGateway = null;") < link.indexOf("if (linkBusy) return;"), "링크가 와도 표식이 남는다");
  assert.match(src, /accountByApp = false; appLoginArmed = false; appLoginGateway = null; enteredWorkspaces\.clear\(\);/, "로그아웃해도 표식이 남는다");
  assert.match(src, /\{ accountByApp = false; appLoginArmed = false; appLoginGateway = null; \}/, "링크가 계정을 바꿔도 표식이 남는다");
});

//   F. (#6095) 앱이 시작한 이 PC 설정이 실패하면 사람에게 알리고 기록을 남긴다
//    F1 실패(ran · !ok) → 알림 창 · 사유를 그대로 · 다시 할 곳을 말한다      F2 성공 · 안 돎(묻지 않음 · 취소) · 빈 답 → null(창 없음)
//    F3 ★ 새로 들인 값이 빈 때 — 사유가 비었다 · 문자열이 아니다 → 빈 창이 아니라 «확인하지 못했다»
//    F4 사유의 토큰 꼴은 가린다(창 · 기록 둘 다)                              F5 기록 한 줄 — 시각 · 무엇 · 사유(줄바꿈은 한 줄로) · 잘못된 시각
//    F6 배선 — 입장 직후 kick 의 결과를 받아 기록(늘) · 창(보일 때만) / 설정 칸 동작 실패도 기록 / 켜기 · 끄기 뒤 «내 컴퓨터» 목록을 다시 읽는다
test("F1 실패한 이 PC 설정 → 알림 창에 사유와 다시 할 곳", () => {
  const why = "psmux(윈도우용 tmux) 자동 설치에 실패했습니다.";
  const spec = autoToolFailSpec({ ran: true, ok: false, error: why });
  assert.ok(spec, "실패인데 창이 없다");
  assert.equal(spec.message, "이 PC 설정을 마치지 못했습니다");
  assert.ok(spec.detail.startsWith(why), "사유가 창에 없다");
  assert.match(spec.detail, /설정 > 내 컴퓨터/, "다시 할 곳을 말하지 않는다");
  assert.equal(spec.reason, why);
  assert.deepEqual(spec.buttons, ["확인"]);
  assert.ok(!/[«»]/.test(spec.message + spec.detail), "겹화살괄호");
});
test("F2 성공 · 안 돎 · 빈 답이면 창이 없다", () => {
  for (const r of [{ ran: true, ok: true }, { ran: false, why: "declined" }, { ran: false, why: "unseen" }, { ran: false, why: "has-node" }, null, undefined, "x", {}]) {
    assert.equal(autoToolFailSpec(r), null, JSON.stringify(r));
  }
});
test("F3 사유가 비었거나 문자열이 아니어도 빈 창을 띄우지 않는다", () => {
  for (const error of ["", "   ", undefined, null, 42]) {
    const spec = autoToolFailSpec({ ran: true, ok: false, error });
    assert.ok(spec && spec.reason && spec.reason.trim(), `사유가 빈 창: ${String(error)}`);
    assert.ok(spec.detail.startsWith(spec.reason));
  }
});
test("F4 사유 속 토큰 꼴은 창 · 기록 모두 가린다", () => {
  const tok = "lvk_" + "a1B2c3D4e5F6g7H8";
  const spec = autoToolFailSpec({ ran: true, ok: false, error: `노드 등록 실패 ${tok}` });
  assert.ok(!spec.detail.includes(tok) && !spec.reason.includes(tok), "창에 토큰이 보인다");
  assert.ok(!setupFailLogLine(new Date(0), "이 PC 설정", `x ${tok}`).includes(tok), "기록에 토큰이 남는다");
});
test("F5 기록 한 줄 — 시각 · 무엇 · 사유, 줄바꿈은 한 줄로", () => {
  const at = new Date("2026-12-11T07:00:00Z");
  const line = setupFailLogLine(at, "이 PC 설정", "첫 줄\r\n  둘째 줄\n\n");
  assert.equal(line, "2026-12-11T07:00:00.000Z 이 PC 설정 실패: 첫 줄 / 둘째 줄\n");
  assert.equal(line.split("\n").length, 2, "한 건이 여러 줄이다");
  assert.match(setupFailLogLine(new Date("x"), "node-start", ""), /^1970-01-01T00:00:00\.000Z node-start 실패: 이유 없음\n$/);
  assert.match(setupFailLogLine(undefined, undefined, undefined), /^1970-01-01T00:00:00\.000Z 작업 실패: 이유 없음\n$/);
});
test("F6 배선 — 결과를 버리지 않는다 · 설정 칸 실패도 기록 · 켜기 뒤 목록 다시 읽기", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const rep = main.slice(main.indexOf("function reportAutoToolFail("), main.indexOf("function appendSetupLog("));
  assert.ok(rep.length > 0, "reportAutoToolFail 이 없다");
  const a = rep.indexOf("autoToolFailSpec(r)"), l = rep.indexOf("appendSetupLog("), v = rep.indexOf("appWinVisible()"), d = rep.indexOf("dialog.showMessageBox(appWin");
  assert.ok(a >= 0 && l > a && v > l && d > v, "판정 → 기록(늘) → 창이 보일 때만 알림 순서가 아니다");
  assert.ok(!rep.includes("webProgress("), "applySetup 이 이미 보낸 실패 줄을 또 보낸다");
  assert.match(main, /const SETUP_LOG_FILE = join\(LIVELY_DIR, "logs", "desktop-setup\.log"\);/);
  const run = main.slice(main.indexOf("async function computerRun("), main.indexOf("async function computerRun(") + 900);
  assert.equal(run.split("appendSetupLog(name").length - 1, 2, "설정 칸 동작의 실패(답 · 던짐)를 둘 다 기록하지 않는다");
  const web = readFileSync(fileURLToPath(new URL("../../web/v2/me-computer.ts", import.meta.url)), "utf8");
  const sn = web.slice(web.indexOf("async function setNode("), web.indexOf("let settled:"));
  assert.ok(sn.indexOf("void loadPcs()") > sn.indexOf("nodeOp = null;"), "켜기 · 끄기 뒤 «내 컴퓨터» 목록을 다시 읽지 않는다");
});
