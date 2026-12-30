// 가져오기에 일 맡기기(#5999 · 2026-12-12 상민 «리브는 제품에서 사라졌다») — me_connect_open 의 판정(openConnectRun).
//  의존을 주입해 **부작용(호출 기록)** 으로 잰다 — 무엇에 넣었고 무엇을 새로 열었나.
//  실행: npm run build && node dist/capabilities/delivery/connect-run.test.js
//  red 입증(신규 판정이라 mutation): 멈춤 판정을 «모든 실패» 로 · 한 줄 세우기 제거 · 멈춘 기억 지우기 제거 · recordAsLiv 빼기 — 각각 C7 · C11 · C8 · C16 이 빨갛다.
//
//  엣지 표(행마다 단언)
//   C1  인증 없음 → 401 · 아무것도 부르지 않음
//   C2  말 — text 가 비면 400 · job 은 connect 하나(liv 는 400) · text 도 job 도 없으면 connect 일감
//   C2b session_id 가 빈 문자열 → 없는 것과 같다(400 아님)
//   C3  ★ 맡길 세션이 없다 → 로그인한 AI 로 새로 연다(created) · 그 말이 첫 지시 · 기억해 두고 다음 맡기기는 거기 넣는다
//   C4  화면이 준 세션이 떠 있다 → 거기 넣는다 · 로그인 확인 · 열기 0회
//   C5  ★ 화면이 준 세션이 멈췄다(409 stopped:true) → 새로 연다 · replaced = 멈춘 세션
//   C6  화면이 준 세션이 없다 · 남의 것(404) → 새로 연다
//   C7  ★ 멈춤 밖의 실패(409 stopped:false — 그 컴퓨터가 답하지 않음 · 403 · 그 밖) → 던진다 · 새로 열지 않는다(넣은 척하지 않는다)
//   C8  로그인한 AI 가 없다 → ai:false · 열지 않는다 · 멈춘 기억은 지운다
//   C9  화면이 세션을 안 주면 기억한 세션에 넣는다 · 기억한 세션이 멈췄으면 새로 연다
//   C10 화면이 준 세션이 멈췄고 기억한 세션은 떠 있다 → 기억한 세션에 넣는다
//   C11 ★ 두 요청이 겹쳐도 세션은 하나 — 뒤 요청은 앞이 연 세션에 넣는다
//   C12 session_id 꼴이 아니면 400 · 아무것도 부르지 않음 / 정확히 200자는 꼴로는 통과
//   C13 열기가 실패하면 503 + 그 까닭(HttpError 는 그대로)
//   C14 워크스페이스마다 기억이 따로다
//   C15 기억은 시간이 지나면 잊는다(경계: ttl-1 남음 · ttl 잊음)
//   C16 ★ 리브 좌표를 쓰지 않는다 — 실제 배선이 recordAsLiv:false 로 열고, openLivSession 은 그때 좌표를 적지 않는다(소스 단언)
//  실행 컴퓨터(2026-12-12 상민 «연결된 노드 있는데 중앙에서 실행되면 안 되지») — chooseConnectPlace · nodeHarnessFor(P) · 문(C18~)
//   P1 노드 0 → 중앙 · P2 ★ 켜진 내 것 · P3 내 것 꺼짐 → 공유 · P4 내 것 > 공유 · P5 내 것끼리 세션 많은 쪽 · P6 세션 같으면 최근 연결
//   P7 셸만 있는 노드는 후보 아님 · P8 'central' → 중앙 · P9 설정 노드(켜짐) 우선 · P10~11b 설정 노드를 못 쓰면 규칙 + 까닭(offline · gone · no-ai)
//   P12 하네스는 로그인 순서 · P13 로그인 없음 → 그 PC 의 첫 AI · P14 교집합 없음 → 노드 첫 AI · P15 셸은 고르지 않는다
//   C18 ★ 내 컴퓨터가 켜져 있으면 거기서 연다 · C19 ★ 기억한 세션이 다른 자리 → 넣지 않고 새로(replaced) · C20 같은 자리면 거기 넣는다
//   C21 화면이 준 세션은 자리 무관 · C22 node 꼴 · C23 'central' · C24 설정 노드 꺼짐 → node_fell_back · C25 목록 실패 → 중앙
//   C26 화면이 준 다른 세션에 넣은 뒤엔 그 자리를 모른다 → 다음은 새로 · C27 노드 하네스 · C28 배선(소스) · C29 화면이 설정값을 보낸다(소스)
//  격리 리뷰(2026-12-12) 반영 — P16 공유 컴퓨터에 내 로그인이 없으면 null · C30 그때 중앙에서 · C31 로그인 하나도 없으면 ai:false(공유에서 멈추지 않게)
//   C32 고른 컴퓨터가 여는 순간 꺼졌다(409 · 404) → 중앙에서 한 번 더 · C33 중앙 하네스도 없으면 그 오류 그대로 · C34 그 밖의 오류(403)는 그대로
//   C35 컴퓨터 목록을 못 읽으면 기억한 세션을 버리지 않는다
//  연결이 끝나면 도우미를 닫는다(2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨?») — 문 me_connect_close(closeConnectRun). 판정 · 닫기 본체는 sessions/connect-helper-close.test.ts
//   red 입증(mutation — 고친 뒤 되돌렸다): not-helper 를 403 으로 안 던짐 → X3 · gone 을 already 로 안 접음 → X4 · 맡길 때 «방금 맡김» 을 안 적음 → X7
//   X1 인증 없음 → 401 · 닫기 0회   X2 session_id 꼴이 아니면 400 · 닫기 0회 / 빈 문자열은 없는 것과 같다
//   X3 ★ 내 도우미 기록에 없는 세션(남의 세션 · 내 일반 세션) → 403
//   X4 ★ 내 도우미가 닫혔다 → closed:true / 이미 멈춘 세션(gone) → 오류 없이 closed:true · already
//   X5 일하는 중 · 물음 · 방금 맡김 → closed:false · why · retry:true / 도우미 기록이 없다(none) · 내 것이 아님 → retry:false
//   X6 ★ 닫은 뒤 다음 맡기기는 새 세션을 연다(replaced = 닫은 세션) · 도우미 기록은 닫은 세션을 «지난 것» 으로 남겨 «도우미» 표시가 유지된다
//   X7 ★ 맡길 때마다 «방금 맡김» 을 적는다(넣었을 때 · 새로 열었을 때) — 닫기가 그 직후엔 물러나는 근거 · 맡기기와 닫기가 같은 줄(helperGate)
//   X8 배선(소스) — 문의 주소 · 실제 닫기는 내 도우미만(closeMyHelper) · 앱 맥락에서는 못 부른다
//  앞 일의 물음 내리기(2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») — clear_asks
//   C36 ★ 떠 있는 도우미의 열린 물음을 말을 넣기 전에 내린다 · canceled_asks   C37 clear_asks 가 없거나 참이 아니면 건드리지 않는다 · 내린 것 없으면 필드 없음
//   C38 ★ 멈춘 도우미가 갈음되면 그 물음도 내린다(새로 연 응답에도)   C39 내리기 실패는 비치명(말은 맡긴다)   C40 배선(소스)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HttpError } from "../../http-error.js";
import {
  CONNECT_HELPER_KEEP, CONNECT_RUN_LABEL, NODE_UNKNOWN, chooseConnectPlace, closeConnectRun, connectRunMemo, nextHelperRef, nodeHarnessFor, openConnectRun,
  stoppedOrGone, welcomeRebindOf, type ConnectRunDeps, type PlaceNode,
  connectTurn, endConnectStep, stepEndNext, asksSince, ASK_SINCE_SLACK_MS, type ConnectStepDeps,
} from "./connect-run.js";
import { noteStepSent, resetConnectSteps, stepKey, stepStateOf } from "../../sessions/connect-step.js";
import { CONNECT_HELPER_MARK, helperIdsOf, helperLogKeys, markHelperRows } from "../../sessions/connect-helper.js";
import { helperSentAt, resetHelperClose, type MyHelperClose } from "../../sessions/connect-helper-close.js";
import { LIV_JOBS } from "./liv-chat.js";

let pass = 0, fail = 0;
const t = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};

const user = { userId: "u1", email: "u1@example.invalid", scopes: ["memory"], projects: ["*"] } as never;
const STOPPED = () => new HttpError(409, "멈춘 세션이에요", { body: { stopped: true, canRevive: true, moved: false } });
const UNREACHABLE = () => new HttpError(409, "이 세션이 있는 컴퓨터가 답하지 않아요", { body: { stopped: false } });
const NOT_FOUND = () => new HttpError(404, "세션을 찾을 수 없습니다");

/** 호출 기록이 남는 가짜 의존. alive = 말을 받는 세션들 · fails = 세션마다 던질 오류. */
function fake(o: {
  alive?: string[]; fails?: Record<string, () => unknown>; usable?: string[]; launchable?: string[];
  openThrows?: unknown; tenant?: string; memo?: ConnectRunDeps["memo"]; openDelayMs?: number;
  nodes?: PlaceNode[]; nodesThrow?: boolean; openThrowsOn?: Record<string, () => unknown>;
  helper?: { id: string; node: string } | null; helperThrows?: boolean;
  /** 세션마다 열린 물음 id(clear_asks 가 내린다) · 내리기가 실패한다. */
  asks?: Record<string, string[]>; asksThrow?: boolean;
} = {}) {
  const log = { deliver: [] as Array<{ sid: string; text: string }>, open: [] as Array<{ text: string; harness: string; nodeId: string }>, usable: 0, nodes: 0, helperGet: 0, helperPut: [] as Array<{ id: string; node: string }>,
    cancel: [] as Array<{ uid: string; sid: string }>, order: [] as string[] };
  const alive = new Set(o.alive ?? []);
  const openAsks = new Map(Object.entries(o.asks ?? {}).map(([k, v]) => [k, v.slice()]));
  let n = 0;
  const deps: ConnectRunDeps = {
    deliver: async (sid, _uid, text) => {
      log.deliver.push({ sid, text });
      log.order.push("deliver:" + sid);
      const f = o.fails?.[sid];
      if (f) throw f();
      if (!alive.has(sid)) throw NOT_FOUND();
      return { ok: true };
    },
    open: async (_u, text, harness, nodeId) => {
      log.open.push({ text, harness, nodeId });
      if (o.openThrows) throw o.openThrows;
      const onNode = o.openThrowsOn?.[nodeId];
      if (onNode) throw onNode();
      if (o.openDelayMs) await new Promise((r) => setTimeout(r, o.openDelayMs));
      const id = `box-u1-new${++n}`;
      alive.add(id);
      return { session_id: id, harness, session: { id } };
    },
    usable: async () => { log.usable++; return o.usable ?? ["claude"]; },
    nodes: async () => { log.nodes++; if (o.nodesThrow) throw new Error("노드 목록 DB 오류"); return o.nodes ?? []; },
    helper: {
      get: async () => { log.helperGet++; if (o.helperThrows) throw new Error("기록 DB 오류"); return o.helper ?? null; },
      put: async (_u, id, node) => { log.helperPut.push({ id, node }); },
    },
    launchable: async () => o.launchable ?? ["claude", "codex"],
    memo: o.memo ?? connectRunMemo(),
    asks: {
      cancel: async (uid, sid) => {
        log.cancel.push({ uid, sid });
        log.order.push("cancel:" + sid);
        if (o.asksThrow) throw new Error("물음 DB 오류");
        const ids = openAsks.get(sid) ?? [];
        openAsks.delete(sid);
        return ids;
      },
    },
    tenant: () => o.tenant ?? "t1",
  };
  return { deps, log };
}
const status = async (p: Promise<unknown>): Promise<number | "ok"> => {
  try { await p; return "ok"; } catch (e) { return e instanceof HttpError ? e.status : -1; }
};

await t("C1 인증 없음 → 401 · 넣기 · 열기 · 로그인 확인 0회", async () => {
  const { deps, log } = fake();
  assert.equal(await status(openConnectRun({} as never, { text: "리니어 연결해 줘" }, deps)), 401);
  assert.deepEqual([log.deliver.length, log.open.length, log.usable], [0, 0, 0]);
});

await t("C2 말 — 빈 text 400 · job liv 400 · 둘 다 없으면 connect 일감", async () => {
  const a = fake();
  assert.equal(await status(openConnectRun(user, { text: "   " }, a.deps)), 400);
  assert.equal(await status(openConnectRun(user, { job: "liv" }, a.deps)), 400);
  assert.deepEqual([a.log.deliver.length, a.log.open.length], [0, 0]);
  const b = fake();
  const r = await openConnectRun(user, {}, b.deps);
  assert.ok(r.ai && r.created);
  assert.equal(b.log.open[0]!.text, LIV_JOBS.connect, "text 도 job 도 없으면 «가져오기» 일감이어야 한다");
});

await t("C2b session_id 가 빈 문자열이면 없는 것과 같다 — 400 이 아니라 새로 연다", async () => {
  const { deps, log } = fake();
  const r = await openConnectRun(user, { text: "x", session_id: "" }, deps);
  assert.ok(r.ai && r.created);
  assert.deepEqual([log.deliver.length, log.open.length], [0, 1]);
});

await t("C3 ★ 맡길 세션이 없다 → 새로 연다(그 말이 첫 지시) · 기억해 두고 다음은 거기 넣는다", async () => {
  const { deps, log } = fake({ usable: ["codex", "claude"] });
  const r1 = await openConnectRun(user, { text: "리니어 연결해 줘" }, deps);
  assert.ok(r1.ai);
  assert.deepEqual({ created: r1.created, sid: r1.session_id, harness: r1.harness, first: r1.initialPrompt, replaced: r1.replaced },
    { created: true, sid: "box-u1-new1", harness: "codex", first: "리니어 연결해 줘", replaced: undefined });
  assert.deepEqual(log.open, [{ text: "리니어 연결해 줘", harness: "codex", nodeId: "" }]);
  assert.equal(log.deliver.length, 0, "새로 열었는데 또 넣었다(첫 지시가 두 번 간다)");
  const r2 = await openConnectRun(user, { text: "노션 연결해 줘" }, deps);
  assert.ok(r2.ai);
  assert.deepEqual({ created: r2.created, sid: r2.session_id }, { created: false, sid: "box-u1-new1" });
  assert.deepEqual(log.deliver, [{ sid: "box-u1-new1", text: "노션 연결해 줘" }]);
  assert.equal(log.open.length, 1, "떠 있는 세션이 있는데 또 열었다");
});

await t("C4 화면이 준 세션이 떠 있다 → 거기 넣는다 · 로그인 확인 · 열기 0회", async () => {
  const { deps, log } = fake({ alive: ["box-u1-run"] });
  const r = await openConnectRun(user, { text: "리니어 연결해 줘", session_id: "box-u1-run" }, deps);
  assert.ok(r.ai);
  assert.deepEqual({ created: r.created, sid: r.session_id, href: r.href }, { created: false, sid: "box-u1-run", href: "#/s/box-u1-run" });
  assert.deepEqual([log.deliver.length, log.open.length, log.usable], [1, 0, 0]);
});

await t("C5 ★ 화면이 준 세션이 멈췄다 → 새로 연다 · replaced 는 멈춘 세션", async () => {
  const { deps, log } = fake({ fails: { "box-u1-old": STOPPED } });
  const r = await openConnectRun(user, { text: "리니어 연결해 줘", session_id: "box-u1-old" }, deps);
  assert.ok(r.ai);
  assert.deepEqual({ created: r.created, sid: r.session_id, replaced: r.replaced }, { created: true, sid: "box-u1-new1", replaced: "box-u1-old" });
  assert.deepEqual(log.open, [{ text: "리니어 연결해 줘", harness: "claude", nodeId: "" }]);
});

await t("C6 화면이 준 세션이 없다 · 남의 것(404) → 새로 연다", async () => {
  const { deps } = fake();
  const r = await openConnectRun(user, { text: "x 연결해 줘", session_id: "box-someone-else" }, deps);
  assert.ok(r.ai && r.created && r.replaced === "box-someone-else");
});

await t("C7 ★ 멈춤 밖의 실패 → 던진다 · 새로 열지 않는다", async () => {
  for (const [name, err] of [["unreachable", UNREACHABLE], ["403", () => new HttpError(403, "권한 없음")], ["plain", () => new Error("tmux 고장")]] as const) {
    const { deps, log } = fake({ fails: { "box-u1-run": err } });
    const s = await status(openConnectRun(user, { text: "x", session_id: "box-u1-run" }, deps));
    assert.notEqual(s, "ok", `${name}: 넣지 못했는데 성공으로 답했다`);
    assert.equal(log.open.length, 0, `${name}: 넣지 못한 말 대신 세션을 새로 열었다`);
  }
  assert.equal(stoppedOrGone(STOPPED()), true); assert.equal(stoppedOrGone(NOT_FOUND()), true);
  assert.equal(stoppedOrGone(UNREACHABLE()), false); assert.equal(stoppedOrGone(new Error("x")), false);
  //  이어진(moved) 세션도 «멈춤» 이다 — 넣기 통로가 같은 모양(409 stopped:true · moved:true)을 던진다. 새로 열어 말은 들어간다.
  assert.equal(stoppedOrGone(new HttpError(409, "이미 다른 세션으로 이어졌어요", { body: { stopped: true, canRevive: false, moved: true } })), true);
  assert.equal(stoppedOrGone(new HttpError(409, "그 밖의 충돌")), false, "몸통 없는 409 를 멈춤으로 본다");
});

await t("C8 로그인한 AI 가 없다 → ai:false · 열지 않는다 · 멈춘 기억은 지운다", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-old");
  const { deps, log } = fake({ usable: [], fails: { "box-u1-old": STOPPED }, memo });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.deepEqual(r, { ai: false, reason: "ai-not-connected" });
  assert.equal(log.open.length, 0);
  assert.equal(memo.get("t1|u1"), null, "멈춘 세션을 계속 기억한다");
  //  셸(shell)만 로그인돼 있어도 열지 않는다.
  const b = fake({ usable: ["shell"] });
  assert.deepEqual(await openConnectRun(user, { text: "x" }, b.deps), { ai: false, reason: "ai-not-connected" });
});

await t("C9 화면이 세션을 안 주면 기억한 세션에 넣고, 그 세션이 멈췄으면 새로 연다", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-mem");
  const a = fake({ alive: ["box-u1-mem"], memo });
  const r = await openConnectRun(user, { text: "x" }, a.deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-mem");
  const memo2 = connectRunMemo();
  memo2.set("t1|u1", "box-u1-mem");
  const b = fake({ fails: { "box-u1-mem": STOPPED }, memo: memo2 });
  const r2 = await openConnectRun(user, { text: "x" }, b.deps);
  assert.ok(r2.ai && r2.created && r2.replaced === "box-u1-mem");
  assert.equal(memo2.get("t1|u1"), r2.session_id, "새로 연 세션을 기억하지 않는다");
});

await t("C10 화면이 준 세션은 멈췄고 기억한 세션은 떠 있다 → 기억한 세션에 넣는다", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-mem");
  const { deps, log } = fake({ alive: ["box-u1-mem"], fails: { "box-u1-old": STOPPED }, memo });
  const r = await openConnectRun(user, { text: "x", session_id: "box-u1-old" }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-mem");
  assert.deepEqual(log.deliver.map((x) => x.sid), ["box-u1-old", "box-u1-mem"]);
  assert.equal(log.open.length, 0);
});

await t("C11 ★ 두 요청이 겹쳐도 세션은 하나 — 뒤 요청은 앞이 연 세션에 넣는다", async () => {
  const { deps, log } = fake({ openDelayMs: 30 });
  const [a, b] = await Promise.all([openConnectRun(user, { text: "a" }, deps), openConnectRun(user, { text: "b" }, deps)]);
  assert.ok(a.ai && b.ai);
  assert.equal(log.open.length, 1, "세션이 둘 섰다");
  assert.equal(a.session_id, b.session_id);
  assert.deepEqual(log.deliver, [{ sid: a.session_id, text: "b" }]);
});

await t("C12 session_id 꼴이 아니면 400 · 아무것도 부르지 않음 / 정확히 200자는 꼴로는 통과", async () => {
  const { deps, log } = fake();
  for (const bad of ["../etc", "a b", "x".repeat(201), "-lead"]) {
    assert.equal(await status(openConnectRun(user, { text: "x", session_id: bad }, deps)), 400, bad.slice(0, 20));
  }
  assert.deepEqual([log.deliver.length, log.open.length], [0, 0]);
  const ok = fake();
  const r = await openConnectRun(user, { text: "x", session_id: "b" + "x".repeat(199) }, ok.deps);
  assert.ok(r.ai && r.created, "200자 세션 id 를 꼴 오류로 막았다");
  assert.equal(ok.log.deliver.length, 1, "200자 세션 id 에 넣어 보지 않았다");
});

await t("C13 열기가 실패하면 503 + 까닭 · HttpError 는 그대로", async () => {
  const a = fake({ openThrows: new Error("자리 없음") });
  let msg = "", code: unknown = null;
  try { await openConnectRun(user, { text: "x" }, a.deps); } catch (e) { msg = (e as Error).message; code = (e as HttpError).status; }
  assert.equal(code, 503);
  assert.match(msg, /자리 없음/);
  const b = fake({ openThrows: new HttpError(429, "너무 많아요") });
  assert.equal(await status(openConnectRun(user, { text: "x" }, b.deps)), 429);
});

await t("C14 워크스페이스마다 기억이 따로다", async () => {
  const memo = connectRunMemo();
  const a = fake({ tenant: "t1", memo });
  const r1 = await openConnectRun(user, { text: "x" }, a.deps);
  assert.ok(r1.ai);
  const b = fake({ tenant: "t2", memo, alive: [r1.session_id] });
  const r2 = await openConnectRun(user, { text: "x" }, b.deps);
  assert.ok(r2.ai && r2.created, "다른 워크스페이스의 세션에 넣었다");
  assert.equal(b.log.deliver.length, 0);
});

await t("C15 기억은 시간이 지나면 잊는다(경계 ttl-1 남음 · ttl 잊음)", () => {
  let now = 1_000;
  const memo = connectRunMemo(() => now, 100);
  memo.set("k", "box-a");
  now += 99; assert.equal(memo.get("k"), "box-a");
  now += 1; assert.equal(memo.get("k"), null);
});

await t("C16 ★ 리브 좌표를 쓰지 않는다 — 배선은 recordAsLiv:false · openLivSession 은 그때 좌표를 적지 않는다", () => {
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /openLivSession\(user, \{[^}]*label: CONNECT_RUN_LABEL[^}]*recordAsLiv: false[^}]*\}\)/, "가져오기 세션을 리브 좌표로 적는다");
  assert.doesNotMatch(run, /setLivSession\(|currentLivSessionId\(|ensureLivSession\(/, "가져오기가 리브 좌표를 읽거나 쓴다");
  const sess = readFileSync(new URL("../../../src/org/liv/session.ts", import.meta.url), "utf8");
  const open = sess.slice(sess.indexOf("export async function openLivSession"), sess.indexOf("export function serialByKey"));
  assert.match(open, /if \(o\.recordAsLiv !== false\) \{\s*const \{ setLivSession \}/, "recordAsLiv:false 여도 좌표를 적는다");
  assert.equal(CONNECT_RUN_LABEL, "연결 도우미");
});

await t("C17 ★ 처음 설정 2턴 묶음 — 묶인 세션이 갈음됐으면 새 세션으로 옮긴다 · 다른 세션 · 2턴 뒤 · connect 밖 · 같은 id 는 그대로", () => {
  const w = { flow: "connect", session_id: "box-a", distill_at: null, done_at: "x" };
  assert.deepEqual(welcomeRebindOf(w, "box-a", "box-b"), { ...w, session_id: "box-b" }, "★ 묶음이 멈춘 세션에 남아 2턴이 거기로 간다");
  assert.equal(welcomeRebindOf(w, "box-z", "box-b"), null, "다른 세션을 갈음했는데 묶음을 옮긴다");
  assert.equal(welcomeRebindOf({ ...w, distill_at: "2026-12-12" }, "box-a", "box-b"), null, "2턴이 이미 나갔는데 옮긴다");
  assert.equal(welcomeRebindOf({ ...w, flow: "files" }, "box-a", "box-b"), null);
  assert.equal(welcomeRebindOf(w, "box-a", "box-a"), null);
  assert.equal(welcomeRebindOf(null, "box-a", "box-b"), null);
  assert.equal(welcomeRebindOf(w, null, "box-b"), null);
  //  배선 — 처음 설정에서 갈음했으면 옮긴 뒤 묶는다(소스 단언).
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /if \(r\.created && r\.replaced\) await rebindWelcomeSession\(uid, r\.replaced, r\.session_id\);\s*await markWelcomeSession\(uid, r\.session_id\);/, "처음 설정에서 갈음해도 2턴 묶음을 옮기지 않는다");
});

// ── 실행 컴퓨터 ──
const N = (id: string, o: Partial<PlaceNode> = {}): PlaceNode =>
  ({ id, name: `${id}.local`, mine: true, online: true, sessions: 0, connectedAt: 1, harnesses: ["claude", "codex", "shell"], ...o });

await t("P1~P7 자동 규칙 — 노드 0 중앙 · 켜진 내 것 · 꺼지면 공유 · 내 것 우선 · 세션 많은 쪽 · 최근 연결 · 셸만은 후보 아님", () => {
  assert.equal(chooseConnectPlace([], "").nodeId, "", "P1 노드가 없으면 중앙");
  const p2 = chooseConnectPlace([N("mac")], "");
  assert.deepEqual([p2.nodeId, p2.nodeName, p2.fellBack], ["mac", "mac.local", null], "P2 ★ 켜진 내 컴퓨터에서");
  assert.equal(chooseConnectPlace([N("mine", { online: false }), N("shared", { mine: false })], "").nodeId, "shared", "P3 내 것이 꺼졌으면 공유");
  assert.equal(chooseConnectPlace([N("shared", { mine: false, sessions: 99, connectedAt: 9 }), N("mine")], "").nodeId, "mine", "P4 내 것이 공유보다 앞선다");
  assert.equal(chooseConnectPlace([N("a", { sessions: 3, connectedAt: 9 }), N("b", { sessions: 10, connectedAt: 1 })], "").nodeId, "b", "P5 내 것끼리 세션 많은 쪽");
  assert.equal(chooseConnectPlace([N("a", { connectedAt: 100 }), N("b", { connectedAt: 200 })], "").nodeId, "b", "P6 세션이 같으면 최근 연결");
  assert.equal(chooseConnectPlace([N("sh", { harnesses: ["shell"] })], "").nodeId, "", "P7 AI 를 못 띄우는 노드는 후보가 아니다");
});

await t("P7b ★ (#6707) 격리 실행이 기본이다 — 로그인된 것이 있으면 그 컴퓨터의 도우미는 거기서 · 직접 실행을 골랐으면 직접 · 로그인이 없거나 못 쓰면 종전대로", () => {
  const g = (o: Partial<PlaceNode> = {}) => N("guest-1", { guest: true, hostNode: "mac", logins: { claude: true }, ...o }), mac = (o: Partial<PlaceNode> = {}) => N("mac", { logins: { claude: true }, sessions: 23, connectedAt: 9, ...o });
  const at = (nodes: PlaceNode[], pref = "", local = "", direct = false) => chooseConnectPlace(nodes, pref, local, direct).nodeId;
  assert.equal(at([mac(), g()]), "guest-1", "자동"); assert.equal(at([mac(), g()], "mac"), "guest-1", "준비하기 전에 골라 둔 컴퓨터"); assert.equal(at([mac(), g()], "guest-1"), "guest-1");
  assert.equal(at([mac(), g()], "mac", "", true), "mac", "★ 사람이 고른 직접 실행을 바꾼다");
  assert.equal(at([mac(), g({ logins: { claude: false } })]), "mac", "★ 로그인 화면에서 멈출 자리를 고른다"); assert.equal(at([mac(), g({ logins: null })]), "mac"); assert.equal(at([mac(), g({ online: false })]), "mac", "처음 준비하는 중이거나 사람이 꺼 두었으면 종전대로");
  const other = N("pc", { logins: { claude: true }, sessions: 7 });
  assert.equal(at([other, mac(), g()]), "guest-1", "직접 실행의 세션도 그 컴퓨터의 것으로 센다"); assert.equal(at([other, mac(), g()], "", "pc"), "pc", "앞에 있는 컴퓨터가 먼저다"); assert.equal(at([other, mac({ sessions: 0 }), g()], "", "mac"), "guest-1", "앞에 있는 컴퓨터의 격리 실행");
  assert.equal(at([mac(), g({ mine: false })]), "mac", "남의 것을 쓴다"); assert.equal(at([g(), N("box", { mine: false, sessions: 99 })]), "guest-1");
});

await t("P7c ★ (#6707) 준비해 둔 격리 실행을 잠깐 못 쓰면 직접 실행으로 바꾸지 않는다 — 내 다른 컴퓨터나 중앙에서 열고 까닭을 남긴다 · 공유 컴퓨터로 새지 않는다", () => {
  const g = (o: Partial<PlaceNode> = {}) => N("guest-1", { guest: true, hostNode: "mac", online: false, kept: true, logins: { claude: true }, ...o }), mac = (o: Partial<PlaceNode> = {}) => N("mac", { name: "맥북", logins: { claude: true }, sessions: 23, ...o });
  const at = (nodes: PlaceNode[], pref = "", local = "", direct = false) => { const p = chooseConnectPlace(nodes, pref, local, direct); return [p.nodeId, p.fellBack?.why ?? null, p.fellBack?.name ?? null]; };
  assert.deepEqual(at([mac(), g()]), ["", "resting", "맥북 (격리 실행)"], "말없이 직접 실행에서 연다");
  assert.deepEqual(at([mac(), g(), N("box", { mine: false, sessions: 99 })]), ["", "resting", "맥북 (격리 실행)"], "공유 컴퓨터로 샌다");
  assert.deepEqual(at([mac(), g()], "mac"), ["", "offline", null], "골라 둔 컴퓨터도 같다"); assert.deepEqual(at([mac(), g()], "mac", "", true), ["mac", null, null], "사람이 고른 직접 실행은 그대로");
  const pc = N("pc", { logins: { claude: true }, sessions: 7 });
  assert.deepEqual(at([mac(), g(), pc]), ["pc", "resting", "맥북 (격리 실행)"], "내 다른 컴퓨터가 있으면 거기서"); assert.deepEqual(at([mac(), g(), pc], "", "pc"), ["pc", null, null], "앞에 있는 다른 컴퓨터에서 여는 사람에게 꺼 둔 컴퓨터의 얘기를 한다");
  assert.deepEqual(at([mac(), g({ logins: { claude: false } })]), ["mac", null, null], "로그인이 없으면 도우미는 종전대로"); assert.deepEqual(at([mac({ online: false }), g(), N("box", { mine: false })]), ["box", null, null], "컴퓨터가 꺼져 있으면 종전 규칙이다");
  assert.deepEqual(at([mac(), g(), g({ id: "guest-2", online: true })]), ["guest-2", null, null], "다시 설치해 켜져 있는 것이 먼저다");
});

await t("P8~P11b 설정값 — central 은 중앙 · 켜진 설정 노드 우선 · 못 쓰면 규칙으로 돌아오고 까닭(offline · gone · no-ai)", () => {
  assert.equal(chooseConnectPlace([N("mac")], "central").nodeId, "", "P8 늘 중앙을 골랐는데 노드에서 연다");
  assert.equal(chooseConnectPlace([N("mac", { sessions: 50 }), N("shared", { mine: false })], "shared").nodeId, "shared", "P9 설정 노드(1등 아님)를 따르지 않는다");
  const off = chooseConnectPlace([N("mac"), N("air", { online: false })], "air");
  assert.deepEqual([off.nodeId, off.fellBack], ["mac", { id: "air", why: "offline" }], "P10");
  const gone = chooseConnectPlace([N("mac")], "someone-elses");
  assert.deepEqual([gone.nodeId, gone.fellBack], ["mac", { id: "someone-elses", why: "gone" }], "P11");
  const noai = chooseConnectPlace([N("sh", { harnesses: ["shell"] })], "sh");
  assert.deepEqual([noai.nodeId, noai.fellBack], ["", { id: "sh", why: "no-ai" }], "P11b 규칙 자리가 없으면 중앙 + 까닭");
});

await t("P12~P15 노드 하네스 — 로그인 순서 · 로그인 없으면 그 PC 의 첫 AI · 교집합 없으면 노드 첫 AI · 셸은 고르지 않는다", () => {
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"] }), ["codex", "claude"]), "codex", "P12");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude"] }), []), "claude", "P13");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "shell"] }), ["grok"]), "claude", "P14");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["shell", "claude"] }), ["shell", "claude"]), "claude", "P15 셸을 AI 로 골랐다");
});

// ── (#6237) 내 컴퓨터의 AI 로그인 — 노드가 알린 표(logins). 내 PC 세션은 그 PC 의 평소 로그인으로 돈다(#1541) ──
//  상민 2026-12-14 «AI 로그인은 PC 에 한 번 · 이미 로그인된 노드면 로그인 과정 없이». 그 PC 에 로그인된 AI 가 먼저이고,
//  깔린 AI 가 모두 로그인 전이면 중앙(서버 로그인이 있을 때 — 바로 된다)으로 돌린다. 공유 컴퓨터는 그 표를 보지 않는다(그 PC 주인의 로그인).
await t("P16~P20 노드 하네스 × 로그인 — PC 에 로그인된 AI 먼저 · 모두 로그인 전이면 중앙(서버 로그인 있을 때) · 모름은 종전 · 공유는 종전", () => {
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"], logins: { claude: false, codex: true } }), ["claude", "codex"]), "codex",
    "P16 ★ 서버 로그인 순서(claude)보다 그 PC 에 로그인된 codex 가 먼저 — claude 로 열면 로그인 화면에서 멈춘다");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"], logins: { claude: false, codex: false } }), ["claude"]), null,
    "P17 ★ 그 PC 의 AI 가 모두 로그인 전 · 서버엔 claude 로그인 → null(중앙에서 연다)");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"], logins: { claude: false, codex: false } }), []), "claude",
    "P18 어디에도 로그인이 없다 → 그 PC 의 첫 AI(세션 안에서 로그인을 묻는다 · 종전과 같다)");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"], logins: null }), ["codex", "claude"]), "codex",
    "P19 로그인 표가 없는 노드(구 번들)는 종전 규칙 그대로");
  assert.equal(nodeHarnessFor(N("m", { harnesses: ["claude", "codex"], logins: { claude: false } }), ["claude"]), "codex",
    "P19b 잴 줄 모르는(표에 없는) AI 는 «모름» — 로그인 전으로 단정하지 않는다");
  assert.equal(nodeHarnessFor(N("s", { mine: false, harnesses: ["claude"], logins: { claude: true } }), []), null,
    "P20 공유 컴퓨터는 그 PC 의 로그인 표를 보지 않는다(내 자격이 없다 — 종전 null)");
  assert.equal(nodeHarnessFor(N("s", { mine: false, harnesses: ["claude"], logins: { claude: false } }), ["claude"]), "claude",
    "P20b 공유 컴퓨터 — 종전 그대로(서버 로그인 ∩ 그 노드)");
});

await t("P21~P22 자리 × 로그인 — 로그인된 내 PC 가 세션 많은 PC 보다 앞선다 · 모두 로그인 전인 내 PC 가 공유 컴퓨터로 새지 않는다", () => {
  const busy = N("busy", { sessions: 10, logins: { claude: false, codex: false } });
  const idle = N("idle", { sessions: 0, logins: { claude: true } });
  assert.equal(chooseConnectPlace([busy, idle], "").nodeId, "idle", "P21 ★ 로그인된 내 PC 를 고른다(세션 많은 쪽은 도우미가 로그인 화면에서 멈춘다)");
  assert.equal(chooseConnectPlace([busy, N("shared", { mine: false })], "").nodeId, "busy",
    "P22 로그인된 내 PC 가 없으면 종전 규칙(내 것 먼저) — 그다음 nodeHarnessFor 가 중앙으로 돌릴지 정한다");
  assert.equal(chooseConnectPlace([N("old", { logins: null }), N("new", { sessions: 5, logins: { claude: true } })], "").nodeId, "new",
    "P21b 표가 없는 PC(모름)도 후보 — 둘 다 후보면 종전 동률 깨기(세션 많은 쪽)");
});

const mini = N("mini", { sessions: 29, logins: { claude: true, codex: true } });
const book = N("book", { logins: { claude: false, codex: true } });
await t("P23 연결을 누른 내 컴퓨터의 로그인 우선, 명시한 실행 컴퓨터와 진행 중인 차례는 유지", async () => {
  const nodes = [mini, book];
  const { deps, log } = fake({ nodes, usable: ["claude", "codex"], helper: { id: "old", node: "mini" }, alive: ["old"] });
  const r = await openConnectRun(user, { text: "깃허브", local_node: "book", preferred_ai: "claude" }, deps);
  assert.ok(r.ai && r.created && r.replaced === "old");
  assert.deepEqual(log.open, [{ text: "깃허브", nodeId: "book", harness: "codex" }]);
  await openConnectRun(user, { text: "계속", session_id: r.session_id, local_node: "mini" }, deps);
  assert.equal(log.deliver[0].sid, r.session_id);
  assert.equal(chooseConnectPlace(nodes, "central", "book").nodeId, "");
  assert.equal(chooseConnectPlace(nodes, "mini", "book").nodeId, "mini");
  for (const x of [{ mine: false }, { online: false }, { logins: null }, { logins: { claude: false, codex: false } }]) {
    assert.equal(chooseConnectPlace([mini, { ...book, ...x }], "", "book").nodeId, "mini");
  }
  assert.equal(chooseConnectPlace([{ ...mini, logins: null }, book], "", "mini").nodeId, "book");
  assert.equal(nodeHarnessFor(mini, ["claude"], "codex"), "codex");
  assert.equal(nodeHarnessFor(mini, ["claude"], "shell"), "claude");
});

await t("P24 구독 오류 뒤 코덱스 재시도는 같은 지시를 새 세션에 한 번만 보낸다", async () => {
  const opts = { nodes: [mini, book], helper: { id: "old", node: "mini" }, alive: ["old"] };
  const input = { session_id: "old", retry_with: "codex", local_node: "book", text: "깃허브" };
  const { deps, log } = fake(opts);
  const r = await openConnectRun(user, input, deps);
  assert.ok(r.ai && r.created && r.replaced === "old");
  assert.equal(await status(openConnectRun(user, input, deps)), 409);
  assert.deepEqual(log.open, [{ text: "깃허브", nodeId: "book", harness: "codex" }]);
  assert.deepEqual(log.deliver, []);
  const no = fake({ ...opts, nodes: [N("mini", { logins: { claude: true, codex: false } })] });
  assert.equal(await status(openConnectRun(user, input, no.deps)), 409);
  assert.equal(no.log.open.length + no.log.deliver.length, 0);
  const central = fake({ ...opts, nodes: [], usable: ["claude", "codex"] });
  await openConnectRun(user, input, central.deps);
  assert.deepEqual(central.log.open, [{ text: "깃허브", nodeId: "", harness: "codex" }]);
  const pinned = fake({ ...opts, nodes: [mini, { ...book, logins: { codex: false } }], usable: ["codex"] });
  assert.equal(await status(openConnectRun(user, { ...input, node: "book" }, pinned.deps)), 409);
  assert.equal(pinned.log.open.length + pinned.log.deliver.length, 0);
  assert.equal(await status(openConnectRun(user, { ...input, retry_with: "shell" }, no.deps)), 400);
});

await t("C22 ★ 내 PC 의 AI 가 모두 로그인 전 · 서버엔 로그인 → 도우미는 중앙에서 연다(로그인 화면에서 멈추는 PC 대신)", async () => {
  const { deps, log } = fake({ usable: ["claude"], nodes: [N("pc", { harnesses: ["codex", "shell"], logins: { codex: false } })] });
  const r = await openConnectRun(user, { text: "노션 연결해 줘" }, deps);
  assert.ok(r.ai && r.created);
  assert.deepEqual(log.open.map((x) => [x.nodeId, x.harness]), [["", "claude"]], "로그인 전인 PC 의 codex 로 열었다");
});

await t("C23 내 PC 에 로그인된 AI 가 있으면 서버 로그인 없이도 그 PC 에서 그 AI 로 연다", async () => {
  const { deps, log } = fake({ usable: [], nodes: [N("pc", { harnesses: ["claude", "codex", "shell"], logins: { claude: false, codex: true } })] });
  const r = await openConnectRun(user, { text: "노션 연결해 줘" }, deps);
  assert.ok(r.ai && r.created);
  assert.deepEqual(log.open.map((x) => [x.nodeId, x.harness]), [["pc", "codex"]]);
});

await t("C18 ★ 내 컴퓨터가 켜져 있으면 새 가져오기 세션을 그 컴퓨터에서 연다 — 결과에 그 컴퓨터", async () => {
  const { deps, log } = fake({ nodes: [N("laibeulliui-macmini")] });
  const r = await openConnectRun(user, { text: "리니어 연결해 줘" }, deps);
  assert.ok(r.ai && r.created);
  assert.deepEqual(log.open.map((x) => x.nodeId), ["laibeulliui-macmini"], "★ 연결된 노드가 있는데 중앙에서 열었다");
  assert.deepEqual(r.ai && r.node, { id: "laibeulliui-macmini", name: "laibeulliui-macmini.local" });
});

await t("C19 ★ 기억한 세션이 중앙에 있는데 지금은 내 컴퓨터가 켜져 있다 → 넣지 않고 내 컴퓨터에서 새로 연다(replaced)", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-central", "");
  const { deps, log } = fake({ alive: ["box-u1-central"], nodes: [N("mac")], memo });
  const r = await openConnectRun(user, { text: "다음 앱" }, deps);
  assert.equal(log.deliver.length, 0, "다른 자리의 기억한 세션에 넣었다");
  assert.deepEqual(log.open.map((x) => x.nodeId), ["mac"]);
  assert.ok(r.ai && r.created && r.replaced === "box-u1-central");
  assert.deepEqual([memo.get("t1|u1"), memo.nodeOf("t1|u1")], [r.ai ? r.session_id : null, "mac"], "새 세션과 그 자리를 기억하지 않는다");
});

await t("C20 기억한 세션이 지금 자리와 같은 컴퓨터에 있으면 거기 넣는다 — 열기 0회", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-mac", "mac");
  const { deps, log } = fake({ alive: ["box-u1-mac"], nodes: [N("mac")], memo });
  const r = await openConnectRun(user, { text: "다음 앱" }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-mac");
  assert.deepEqual([log.deliver.length, log.open.length], [1, 0]);
  assert.equal(memo.nodeOf("t1|u1"), "mac", "다시 적으며 자리를 잃었다");
});

await t("C21 화면이 준 이번 차례의 세션은 자리와 무관하게 먼저 잇는다", async () => {
  const { deps, log } = fake({ alive: ["box-u1-central"], nodes: [N("mac")] });
  const r = await openConnectRun(user, { text: "다음 앱", session_id: "box-u1-central" }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-central");
  assert.deepEqual([log.deliver.length, log.open.length], [1, 0]);
});

await t("C22 node 꼴 — '' · 'central' · 노드 id 는 통과 / '../x' · 숫자 · 빈칸 섞인 값은 400(아무것도 부르지 않음)", async () => {
  for (const node of ["", "central", "laibeulliui-macmini"]) {
    const { deps } = fake();
    assert.equal(await status(openConnectRun(user, { text: "x", node }, deps)), "ok", `node=${JSON.stringify(node)}`);
  }
  for (const node of ["../x", 7, "a b"]) {
    const { deps, log } = fake();
    assert.equal(await status(openConnectRun(user, { text: "x", node } as never, deps)), 400, `node=${JSON.stringify(node)}`);
    assert.deepEqual([log.deliver.length, log.open.length, log.nodes, log.usable], [0, 0, 0, 0]);
  }
});

await t("C23 설정 'central' 이면 내 컴퓨터가 켜져 있어도 중앙 — 하네스는 중앙 규칙(로그인한 것 가운데 띄울 수 있는 첫째)", async () => {
  const { deps, log } = fake({ nodes: [N("mac", { harnesses: ["claude"] })], usable: ["codex", "claude"], launchable: ["claude", "codex"] });
  const r = await openConnectRun(user, { text: "x", node: "central" }, deps);
  assert.deepEqual(log.open.map((x) => [x.nodeId, x.harness]), [["", "codex"]]);
  assert.ok(r.ai && r.node === null);
});

await t("C24 설정 노드가 꺼져 있으면 규칙 자리에서 열고 그 사실(node_fell_back)을 돌려준다", async () => {
  const { deps, log } = fake({ nodes: [N("mac"), N("air", { online: false })] });
  const r = await openConnectRun(user, { text: "x", node: "air" }, deps);
  assert.deepEqual(log.open.map((x) => x.nodeId), ["mac"]);
  assert.ok(r.ai && r.created);
  assert.deepEqual(r.ai && r.node_fell_back, { id: "air", why: "offline" });
});

await t("C24b ★ (#6707) 도우미도 격리 실행에서 연다 · 사람이 직접 실행을 골랐으면 직접", async () => {
  const nodes = [N("mac", { logins: { claude: true } }), N("guest-1", { guest: true, hostNode: "mac", logins: { claude: true } })];
  for (const [input, want] of [[{ text: "x" }, "guest-1"], [{ text: "x", node: "mac" }, "guest-1"], [{ text: "x", node: "mac", direct: true }, "mac"], [{ text: "x", node: "mac", direct: "true" }, "guest-1"]] as const) {
    const { deps, log } = fake({ nodes }); await openConnectRun(user, input, deps); assert.deepEqual(log.open.map((x) => x.nodeId), [want], JSON.stringify(input));
  }
});

await t("C24c ★ (#6707) 앱을 꺼 격리 실행을 못 쓰면 중앙에서 열고 까닭을 돌려준다", async () => {
  const { deps, log } = fake({ nodes: [N("mac", { name: "맥북", logins: { claude: true } }), N("guest-1", { guest: true, hostNode: "mac", online: false, kept: true, logins: { claude: true } })] });
  const r = await openConnectRun(user, { text: "x" }, deps); assert.deepEqual(log.open.map((x) => x.nodeId), [""]); assert.ok(r.ai && r.created); assert.deepEqual([r.ai && r.node, r.ai && r.node_fell_back], [null, { id: "guest-1", name: "맥북 (격리 실행)", why: "resting" }]);
});

await t("C25 컴퓨터 목록을 못 읽으면 막지 않고 중앙에서 연다", async () => {
  const { deps, log } = fake({ nodesThrow: true });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.ok(r.ai && r.created && r.node === null);
  assert.deepEqual(log.open.map((x) => x.nodeId), [""]);
});

await t("C26 화면이 준 다른 세션에 넣은 뒤엔 그 자리를 모른다 — 다음 요청(세션 안 줌)은 그 세션에 넣지 않고 지금 자리에서 새로", async () => {
  const memo = connectRunMemo();
  const { deps, log } = fake({ alive: ["box-u1-screen"], nodes: [N("mac")], memo });
  await openConnectRun(user, { text: "a", session_id: "box-u1-screen" }, deps);
  assert.deepEqual([memo.get("t1|u1"), memo.nodeOf("t1|u1")], ["box-u1-screen", NODE_UNKNOWN]);
  const r = await openConnectRun(user, { text: "b" }, deps);
  assert.deepEqual(log.deliver.map((x) => x.sid), ["box-u1-screen"], "자리를 모르는 세션에 또 넣었다");
  assert.ok(r.ai && r.created);
  assert.deepEqual(log.open.map((x) => x.nodeId), ["mac"]);
});

await t("C27 노드에서 열 때 하네스 — 로그인 순서 [codex, claude] · 노드는 claude 만 → claude 로 그 노드에서", async () => {
  const { deps, log } = fake({ nodes: [N("mac", { harnesses: ["claude", "shell"] })], usable: ["codex", "claude"] });
  await openConnectRun(user, { text: "x" }, deps);
  assert.deepEqual(log.open.map((x) => [x.nodeId, x.harness]), [["mac", "claude"]]);
});

await t("C28 배선 — 실제 의존이 openLivSession 에 nodeId 를, openLivSession 이 launchSession 에 그 nodeId 를 넘긴다 · 후보에서 세션 호스트 · 게이트웨이 자신 · 남의 비공유 · 꺼 둔 노드를 뺀다", () => {
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /openLivSession\(user, \{ prompt: text, label: CONNECT_RUN_LABEL, harness, recordAsLiv: false, nodeId, tier: "distill" \}\)/, "nodeId 를 넘기지 않는다 · 또는 리브 대화 등급(sonnet)으로 연다");
  assert.match(run, /\.filter\(\(n\) => n\.enabled && !n\.session_host && !isSelfNode\(n\.id\) && nodeOpenTo\(n, userId\)\)/, "후보 필터가 바뀌었다");
  const liv = readFileSync(new URL("../../../src/org/liv/session.ts", import.meta.url), "utf8");
  const opts = [
    'nodeId: String(o.nodeId ?? "").trim(), invites: [],',
    'source: o.recordAsLiv === false || o.tier === "distill" ? "collect" : o.chat ? "web" : "onboarding"',
  ].join(" ");
  const launch = /^\s*const session = await launchSession\(user, \{[\s\S]*?^\s*\}, \{([\s\S]*?)\}\);/m.exec(liv);
  assert.equal(launch?.[1]?.trim().replace(/\s+/g, " "), opts,
    "고른 컴퓨터와 가져오기·웹 대화·첫 사용의 실행 출처를 launchSession에 넘겨야 한다");
});

await t("C29 화면 — 가져오기 문을 부를 때 «실행 컴퓨터» 설정값을 node 로 보낸다(비어 있으면 안 보낸다)", () => {
  const web = readFileSync(new URL("../../../apps/builtin/connect/ui/run.ts", import.meta.url), "utf8");
  const body = web.slice(web.indexOf("export async function openConnectRun("), web.indexOf("export async function openConnectSession("));
  assert.match(body, /const pref = sessionDefaults\(\)\.nodeDefault; if \(pref\) \{ body\.node = prefNode\(pref\); if \(pref !== body\.node\) body\.direct = true; \}/, "설정값(노드 번호 · 직접 실행을 골랐는지)을 보내지 않는다");
  assert.ok(body.indexOf("body.node = prefNode(pref)") < body.indexOf("/api/ui/me/connect/open"), "보낸 뒤에 실었다");
});

await t("P16 공유 컴퓨터 — 내 로그인과 겹치는 하네스가 없으면 null(그 PC 의 첫 AI 를 고르지 않는다) · 겹치면 그것", () => {
  assert.equal(nodeHarnessFor(N("sh", { mine: false, harnesses: ["claude"] }), ["codex"]), null, "공유 컴퓨터에서 내 자격 없이 띄운다");
  assert.equal(nodeHarnessFor(N("sh", { mine: false, harnesses: ["claude"] }), []), null);
  assert.equal(nodeHarnessFor(N("sh", { mine: false, harnesses: ["claude", "codex"] }), ["codex"]), "codex");
  assert.equal(nodeHarnessFor(N("mine", { harnesses: ["claude"] }), []), "claude", "내 컴퓨터는 그 PC 의 로그인 — 바뀌면 안 된다");
});

await t("C30 켜진 것이 공유 컴퓨터뿐인데 내 로그인이 거기 없다 → 중앙에서 연다(중앙 규칙의 하네스)", async () => {
  const { deps, log } = fake({ nodes: [N("shared", { mine: false, harnesses: ["claude", "shell"] })], usable: ["codex"], launchable: ["claude", "codex"] });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.deepEqual(log.open.map((x) => [x.nodeId, x.harness]), [["", "codex"]], "공유 컴퓨터에서 내 자격 없이 열었다");
  assert.ok(r.ai && r.node === null);
});

await t("C31 ★ 로그인한 AI 가 하나도 없고 켜진 것이 공유 컴퓨터뿐 → ai:false(공유에서 로그인 없이 열어 멈추게 하지 않는다)", async () => {
  const { deps, log } = fake({ nodes: [N("shared", { mine: false })], usable: [] });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.deepEqual(r, { ai: false, reason: "ai-not-connected" });
  assert.equal(log.open.length, 0);
});

await t("C32 ★ 고른 컴퓨터가 여는 순간 꺼졌다(409 · 404) → 중앙에서 한 번 더 연다 · 기억 · 결과의 자리는 중앙", async () => {
  for (const err of [() => new HttpError(409, "노드가 오프라인입니다(에이전트 연결 대기)"), () => new HttpError(404, "노드 없음: mac")]) {
    const memo = connectRunMemo();
    const { deps, log } = fake({ nodes: [N("mac")], openThrowsOn: { mac: err }, memo });
    const r = await openConnectRun(user, { text: "x" }, deps);
    assert.deepEqual(log.open.map((x) => x.nodeId), ["mac", ""], "꺼진 컴퓨터에서 실패하고 끝냈다");
    assert.ok(r.ai && r.created && r.node === null);
    assert.equal(memo.nodeOf("t1|u1"), "", "중앙에서 열었는데 노드로 기억한다");
  }
});

await t("C33 고른 컴퓨터가 꺼졌는데 중앙에서 띄울 하네스도 없다 → 그 오류를 그대로(넣은 척 · 다른 자리 시도 없음)", async () => {
  const { deps, log } = fake({ nodes: [N("mac", { harnesses: ["claude"] })], usable: [], launchable: ["claude"], openThrowsOn: { mac: () => new HttpError(409, "노드가 오프라인입니다") } });
  assert.equal(await status(openConnectRun(user, { text: "x" }, deps)), 409);
  assert.deepEqual(log.open.map((x) => x.nodeId), ["mac"]);
});

await t("C34 고른 컴퓨터에서 그 밖의 오류(403 · 일반 오류) → 중앙으로 돌리지 않고 그대로 말한다", async () => {
  const a = fake({ nodes: [N("mac")], openThrowsOn: { mac: () => new HttpError(403, "본인 노드가 아닙니다") } });
  assert.equal(await status(openConnectRun(user, { text: "x" }, a.deps)), 403);
  assert.deepEqual(a.log.open.map((x) => x.nodeId), ["mac"]);
  const b = fake({ nodes: [N("mac")], openThrowsOn: { mac: () => new Error("relay 끊김") } });
  assert.equal(await status(openConnectRun(user, { text: "x" }, b.deps)), 503);
  assert.deepEqual(b.log.open.map((x) => x.nodeId), ["mac"]);
});

await t("C35 컴퓨터 목록을 못 읽으면 기억한 세션(내 컴퓨터)을 버리지 않고 거기 넣는다", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-mac", "mac");
  const { deps, log } = fake({ alive: ["box-u1-mac"], nodesThrow: true, memo });
  const r = await openConnectRun(user, { text: "다음 앱" }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-mac", "목록 실패로 내 컴퓨터의 세션을 버렸다");
  assert.deepEqual([log.deliver.length, log.open.length], [1, 0]);
});

// ── 연결 도우미(#5999 · 2026-12-12 상민 «연결 하나당 세션 하나씩 뜨기보다 연결 돕는 에이전트 하나») ──
//   D1 ★ 기억이 비었으면(게이트웨이가 다시 떴다) 도우미 자리에서 잇는다 — 새로 열지 않는다
//   D2 ★ 새로 열면 도우미 자리를 그 세션 · 그 컴퓨터로 적는다
//   D3 도우미 자리를 못 읽어도 막지 않는다(새로 연다)
//   D4 기억이 있으면 도우미 자리를 읽지 않는다(기록 DB 왕복 0)
//   D5 도우미 자리 갈기 — 지금 것을 맨 앞 · 겹치면 하나 · KEEP 개까지 · 비거나 없는 앞 자리
//   D6 목록 행 표시 — 도우미 id 만 helper:"connect" · 센 수
//   D7 배선 — 세션 목록이 보는 사람의 도우미 자리로 표시를 단다(소스)
await t("D1 ★ 기억이 비었으면(게이트웨이가 다시 떴다) 도우미 자리에서 잇는다 — 새로 열지 않는다", async () => {
  const { deps, log } = fake({ alive: ["box-u1-helper"], helper: { id: "box-u1-helper", node: "" } });
  const r = await openConnectRun(user, { text: "노션 연결해 줘" }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-helper", "★ 도우미가 있는데 새 세션을 열었다(사이드바에 세션이 또 선다)");
  assert.deepEqual([log.deliver.length, log.open.length, log.helperGet], [1, 0, 1]);
});

await t("D2 ★ 새로 열면 도우미 자리를 그 세션 · 그 컴퓨터로 적는다(멈춘 도우미를 갈음할 때도)", async () => {
  const a = fake({ nodes: [N("mac")] });
  const r = await openConnectRun(user, { text: "x" }, a.deps);
  assert.ok(r.ai && r.created);
  assert.deepEqual(a.log.helperPut, [{ id: r.ai ? r.session_id : "", node: "mac" }], "★ 새 도우미를 자리에 적지 않았다");
  const b = fake({ fails: { "box-u1-old": STOPPED }, helper: { id: "box-u1-old", node: "" } });
  const r2 = await openConnectRun(user, { text: "x" }, b.deps);
  assert.ok(r2.ai && r2.created && r2.replaced === "box-u1-old");
  assert.deepEqual(b.log.helperPut.map((x) => x.id), [r2.ai ? r2.session_id : ""], "멈춘 도우미를 갈음했는데 자리를 안 바꿨다");
});

await t("D3 도우미 자리를 못 읽어도 막지 않는다 — 새로 연다", async () => {
  const { deps, log } = fake({ helperThrows: true });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.ok(r.ai && r.created);
  assert.equal(log.open.length, 1);
});

await t("D4 기억이 있으면 도우미 자리를 읽지 않는다(기록 DB 왕복 0)", async () => {
  const memo = connectRunMemo();
  memo.set("t1|u1", "box-u1-mem", "");
  const { deps, log } = fake({ alive: ["box-u1-mem"], memo, helper: { id: "box-u1-other", node: "" } });
  const r = await openConnectRun(user, { text: "x" }, deps);
  assert.ok(r.ai && r.session_id === "box-u1-mem");
  assert.equal(log.helperGet, 0, "기억이 있는데 기록 DB 를 읽었다");
});

await t("D5 도우미 자리 갈기 — 지금 것을 맨 앞 · 겹치면 하나 · KEEP 개까지 · 앞 자리가 없거나 비어도", () => {
  assert.equal(CONNECT_HELPER_KEEP, 10);
  assert.deepEqual(nextHelperRef(null, "a", "mac", "T"), { id: "a", node: "mac", at: "T", ids: ["a"] });
  assert.deepEqual(nextHelperRef({ ids: ["b", "a", "c"] }, "a", "", "T").ids, ["a", "b", "c"], "★ 겹치는 id 를 두 번 적었다");
  const many = Array.from({ length: 12 }, (_, i) => `s${i}`);
  const r = nextHelperRef({ ids: many }, "new", "", "T");
  assert.equal(r.ids.length, 10, "KEEP 개를 넘겨 적었다");
  assert.deepEqual([r.ids[0], r.ids[9]], ["new", "s8"]);
  assert.deepEqual(nextHelperRef({ ids: ["", "x"] }, "y", "", "T").ids, ["y", "x"], "빈 id 를 남겼다");
});

await t("D6 목록 행 표시 — 열쇠(박스 id · 대화 uuid)가 도우미 것인 행만 helper:\"connect\" · 센 수 · 도우미 자리에서 id 고르기", () => {
  assert.equal(CONNECT_HELPER_MARK, "connect");
  const rows: Array<{ id: string; helper?: string }> = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(markHelperRows(rows, new Set(["b", "z"]), (r) => r.id), 1);
  assert.deepEqual(rows.map((r) => r.helper ?? null), [null, "connect", null]);
  //  기록 줄은 대화 uuid 로 — 박스 id 칸이 없다
  const logs: Array<{ session_id: string; helper?: string }> = [{ session_id: "conv-1" }, { session_id: "conv-2" }];
  assert.equal(markHelperRows(logs, new Set(["conv-2"]), (r) => r.session_id), 1);
  assert.deepEqual(logs.map((r) => r.helper ?? null), [null, "connect"]);
  //  열쇠가 문자가 아니면 달지 않는다
  assert.equal(markHelperRows([{ id: 1 as unknown as string }], new Set(["1"]), (r) => r.id), 0);
  //  도우미 자리 — 지금 것 + 지난 것 · 겹치면 하나 · 빈 값 · 문자 아닌 값은 뺀다 · 자리가 없으면 빈 목록
  assert.deepEqual(helperIdsOf({ id: "a", ids: ["b", "a", "", 3] }), ["a", "b"]);
  assert.deepEqual([helperIdsOf(null), helperIdsOf(undefined), helperIdsOf({})], [[], [], []]);
});

await t("D7 배선 — 세션 목록이 보는 사람의 도우미 자리(지금 것 · 지난 것)로 표시를 단다 · 실제 의존이 기록을 읽고 적는다", () => {
  const routes = readFileSync(new URL("../../../src/terminal/routes.ts", import.meta.url), "utf8");
  assert.match(routes, /const ids = helperIdsOf\(\(await getLivProfile\(idOf\(userOf\(req\)\)\)\)\?\.connect_helper\);/, "세션 목록이 도우미 자리를 안 읽는다");
  assert.match(routes, /if \(ids\.length\) markHelperRows\(merged, new Set\(ids\), \(s\) => s\.id\);/, "세션 목록이 도우미 표시를 안 단다");
  //  ★ 박스가 정리돼 대화 기록만 남아도 «기록» 줄로 다시 서지 않게 — 기록 목록도 그 박스들이 돌린 대화에 표시를 단다(격리 리뷰 2026-12-12)
  const logRoutes = readFileSync(new URL("../../../src/sessions/session-log-routes.ts", import.meta.url), "utf8");
  assert.match(logRoutes, /const ids = helperIdsOf\(\(await getLivProfile\(requester\)\)\?\.connect_helper\);\s*if \(ids\.length\) \{[\s\S]{0,200}?const convs = await convUuidsForBoxes\(ids\)\.catch\(\(\) => new Set<string>\(\)\);\s*markHelperRows\(rows, helperLogKeys\(ids, convs\), \(r\) => r\.session_id\);/, "★ 기록 목록이 도우미 대화에 표시를 안 단다(옛 도우미가 «기록» 줄로 다시 선다)");
  //  (격리 리뷰 2026-12-12) 기록 줄의 열쇠 — 대화 연결이 비어도 박스 id 로는 건다 · 빈 값은 뺀다 · 겹치면 하나.
  assert.deepEqual([...helperLogKeys(["box-a", "box-b"], new Set(["conv-1"]))].sort(), ["box-a", "box-b", "conv-1"]);
  assert.deepEqual([...helperLogKeys(["box-a"], new Set())], ["box-a"], "★ 대화 연결이 아직 없는 박스의 기록 줄이 사이드바에 다시 선다");
  assert.deepEqual([...helperLogKeys([], [])], []);
  assert.deepEqual([...helperLogKeys(["x", "", "x"], ["x", ""])], ["x"]);
  const early = [{ session_id: "box-a" }, { session_id: "other" }] as Array<{ session_id: string; helper?: string }>;
  assert.equal(markHelperRows(early, helperLogKeys(["box-a"], new Set()), (r) => r.session_id), 1);
  assert.deepEqual(early.map((r) => r.helper ?? null), [CONNECT_HELPER_MARK, null]);
  const state = readFileSync(new URL("../../../src/sessions/session-state.ts", import.meta.url), "utf8");
  assert.match(state, /SELECT conv_uuid FROM org_session_conv WHERE box_id = ANY\(\$1::text\[\]\)/, "박스들이 돌린 대화를 대화 사슬 표에서 찾지 않는다");
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /await setConnectHelper\(userId, nextHelperRef\(cur, id, node, new Date\(\)\.toISOString\(\)\)\);/, "새 도우미를 기록에 안 적는다");
  const label = readFileSync(new URL("../../../src/sessions/connect-helper.ts", import.meta.url), "utf8");
  assert.match(label, /export const CONNECT_HELPER_LABEL = "연결 도우미";/, "대기 알림이 알아보는 이름이 가져오기 세션 이름과 다르다");
  assert.match(run, /export const CONNECT_RUN_LABEL = CONNECT_HELPER_LABEL;/, "가져오기 세션 이름이 대기 알림과 같은 상수가 아니다");
  const members = readFileSync(new URL("../../../src/org/store/members.ts", import.meta.url), "utf8");
  assert.match(members, /WORKSPACE_SCOPED_KEYS = \[[^\]]*"connect_helper"[^\]]*\]/, "도우미 자리가 워크스페이스 층이 아니다(다른 워크스페이스의 세션을 가리킨다)");
});

// ── 연결이 끝나면 도우미를 닫는다 — 문(me_connect_close) ─────────────────────────────────────────────

/** 닫기 본체의 가짜 — 부른 기록을 남기고 정해 둔 결말을 돌려준다. */
function closer(answer: (sessionId: string | null) => MyHelperClose) {
  const calls: Array<{ userId: string; sessionId: string | null; key: string }> = [];
  return { calls, d: { close: async (userId: string, sessionId: string | null, key: string) => { calls.push({ userId, sessionId, key }); return answer(sessionId); }, tenant: () => "t1" } };
}

await t("X1 인증 없음 → 401 · X2 session_id 꼴이 아니면 400 — 닫기 0회 / 빈 문자열은 없는 것과 같다", async () => {
  const c = closer(() => ({ id: "box-h", closed: true }));
  assert.equal(await status(closeConnectRun({} as never, { session_id: "box-h" }, c.d)), 401);
  assert.equal(await status(closeConnectRun(user, { session_id: "../etc" }, c.d)), 400);
  assert.equal(await status(closeConnectRun(user, { session_id: 7 }, c.d)), 400);
  assert.equal(c.calls.length, 0, "거절한 요청인데 닫기를 불렀다");
  await closeConnectRun(user, { session_id: "" }, c.d);
  await closeConnectRun(user, null, c.d);
  assert.deepEqual(c.calls, [{ userId: "u1", sessionId: null, key: "t1|u1" }, { userId: "u1", sessionId: null, key: "t1|u1" }]);
});

await t("X3 ★ 내 도우미 기록에 없는 세션 → 403", async () => {
  const c = closer((sid) => ({ id: sid ?? "", closed: false, why: "not-helper" }));
  assert.equal(await status(closeConnectRun(user, { session_id: "box-u2-theirs" }, c.d)), 403, "★ 남의 세션 · 일반 세션을 이 문으로 닫으려는데 거절하지 않는다");
  assert.deepEqual(c.calls.map((x) => x.sessionId), ["box-u2-theirs"]);
});

await t("X4 ★ 닫혔다 → closed:true / 이미 멈춘 세션 → 오류 없이 closed:true · already", async () => {
  const ok = closer((sid) => ({ id: sid ?? "box-h", closed: true, quietSec: 12 }));
  assert.deepEqual(await closeConnectRun(user, { session_id: "box-h" }, ok.d), { closed: true, session_id: "box-h" });
  const gone = closer((sid) => ({ id: sid ?? "box-h", closed: false, why: "gone" }));
  assert.deepEqual(await closeConnectRun(user, { session_id: "box-h" }, gone.d), { closed: true, session_id: "box-h", already: true }, "★ 이미 멈춘 세션을 오류 · 미완으로 돌려준다");
});

await t("X5 일하는 중 · 물음 · 방금 맡김 → 닫지 않고 다시 불러 보라고 / 기록 없음 · 내 것이 아님 → 다시 불러도 같다", async () => {
  //  handoff — 사람이 로그인 넘김을 하는 중(격리 리뷰 2026-12-14) · unseen — 목록에 안 보이는데 «없다» 확답이 없다 · unknown — 판정 재료를 못 읽었다
  for (const why of ["working", "handoff", "background", "scheduled", "asking", "ask-open", "queued", "just-sent", "viewing", "view-unknown", "unobserved", "jobs", "jobs-unknown", "unseen", "unknown", "failed"] as const) {
    const c = closer(() => ({ id: "box-h", closed: false, why }));
    assert.deepEqual(await closeConnectRun(user, { session_id: "box-h" }, c.d), { closed: false, session_id: "box-h", why, retry: true }, why);
  }
  for (const why of ["not-mine", "no-state", "kind", "second-turn"] as const) {
    const c = closer(() => ({ id: "box-h", closed: false, why }));
    assert.deepEqual(await closeConnectRun(user, { session_id: "box-h" }, c.d), { closed: false, session_id: "box-h", why, retry: false }, why);
  }
  const none = closer(() => ({ id: "", closed: false, why: "none" }));
  assert.deepEqual(await closeConnectRun(user, {}, none.d), { closed: false, session_id: null, why: "none", retry: false });
});

await t("X6 ★ 닫은 뒤 다음 맡기기는 새 세션을 연다 · 닫은 세션은 도우미 기록에 «지난 것» 으로 남는다", async () => {
  resetHelperClose();
  //  도우미 box-u1-new1 이 떠 있다 → 닫는다(닫힌 세션은 말을 받지 못한다 — 넣기가 409 stopped)
  const stopped = new Set<string>();
  const { deps, log } = fake({ helper: null });
  const realDeliver = deps.deliver;
  deps.deliver = async (sid, uid, text) => { if (stopped.has(sid)) { log.deliver.push({ sid, text }); throw STOPPED(); } return realDeliver(sid, uid, text); };
  const first = await openConnectRun(user, { text: "슬랙 연결해 줘" }, deps);
  assert.ok(first.ai && first.created);
  const helperId = first.ai ? first.session_id : "";
  const c = closer((sid) => { stopped.add(sid ?? helperId); return { id: sid ?? helperId, closed: true }; });
  assert.deepEqual(await closeConnectRun(user, { session_id: helperId }, c.d), { closed: true, session_id: helperId });
  //  다음 연결 — 화면은 이번 차례의 세션(닫힌 것)을 그대로 준다
  const next = await openConnectRun(user, { text: "노션 연결해 줘", session_id: helperId }, deps);
  assert.ok(next.ai && next.created, "★ 닫힌 도우미를 «살아 있다» 로 보고 거기 넣었다");
  assert.notEqual(next.ai && next.session_id, helperId);
  assert.equal(next.ai && next.replaced, helperId);
  assert.equal(log.open.length, 2);
  //  기록 — 새 세션이 지금 것, 닫은 세션은 지난 것으로 남는다 → 세션 목록 · 기록 목록의 «도우미» 표시가 그대로다
  assert.deepEqual(log.helperPut.map((x) => x.id), [helperId, next.ai ? next.session_id : ""]);
  const ref = nextHelperRef(nextHelperRef(null, helperId, "", "T1"), next.ai ? next.session_id : "", "", "T2");
  assert.deepEqual(ref.ids, [next.ai ? next.session_id : "", helperId]);
  const rows: Array<{ id: string; helper?: string }> = [{ id: helperId }, { id: "box-u1-normal" }];
  markHelperRows(rows, new Set(helperIdsOf(ref)), (r) => r.id);
  assert.deepEqual(rows.map((r) => r.helper ?? null), [CONNECT_HELPER_MARK, null], "★ 닫은 도우미의 줄이 «도우미» 표시를 잃었다(사이드바에 다시 선다)");
});

await t("X7 ★ 맡길 때마다 «방금 맡김» 을 적는다(넣었을 때 · 새로 열었을 때) · 맡기기와 닫기가 같은 줄", async () => {
  resetHelperClose();
  const before = Date.now();
  const { deps } = fake({ alive: ["box-u1-live"] });
  await openConnectRun(user, { text: "x", session_id: "box-u1-live" }, deps);
  assert.ok(helperSentAt("t1|u1", "box-u1-live") >= before, "★ 떠 있는 도우미에 말을 넣고도 «방금 맡김» 을 안 적었다");
  const b = fake({ tenant: "t2" });
  const r = await openConnectRun(user, { text: "y" }, b.deps);
  assert.ok(r.ai && helperSentAt("t2|u1", r.session_id) >= before, "★ 새로 연 도우미에 «방금 맡김» 을 안 적었다");
  assert.equal(helperSentAt("t2|u1", "box-u1-live"), 0, "워크스페이스가 다른데 맡긴 때가 섞였다");
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /const opening = helperGate;/, "맡기기가 닫기와 다른 줄에 선다 — 맡기는 사이에 닫힐 수 있다");
});

await t("X8 배선 — 문의 주소 · 실제 닫기는 내 도우미만 · 앱 맥락에서는 못 부른다", () => {
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /restRead\("me_connect_close", "연결 도우미 닫기",[\s\S]{0,700}?\[\{ method: "POST", paths: \["\/api\/ui\/me\/connect\/close"\]/, "문의 주소가 화면이 부르는 주소와 다르다");
  assert.match(run, /closeConnectRun\(user, input, \{ close: \(userId, sessionId, key\) => closeMyHelper\(userId, sessionId, \{\}, key\), tenant: realDeps\.tenant \}\)/, "★ 문이 내 도우미 닫기(closeMyHelper)가 아닌 다른 길로 세션을 끈다");
  assert.doesNotMatch(run, /killSession|reapCentralSession|deleteSessionState/, "문이 세션을 직접 끈다 — 기록 대조를 건너뛸 수 있다");
  const ctx = readFileSync(new URL("../../../src/apps/app-context.ts", import.meta.url), "utf8");
  assert.match(ctx, /\["me_connect_close", NEW_TOKEN_OR_RUN_WHY\]/, "앱 맥락에서 구성원의 세션을 끌 수 있다");
  const hub = readFileSync(new URL("../../../apps/builtin/connect/ui/app.ts", import.meta.url), "utf8");
  assert.match(hub, /api\('\/api\/ui\/me\/connect\/close', \{ method: 'POST', body: JSON\.stringify\(\{ session_id: sid \}\) \}\)/, "화면이 닫기 문을 부르지 않는다");
  //  화면의 «일하는 중» 은 세션 목록의 행 그대로다(턴 · 질문 · 띄운 작업) — 가져오기의 drive.ts 가 셸의 목록에서 읽는다.
  const drive = readFileSync(new URL("../../../apps/builtin/connect/ui/drive.ts", import.meta.url), "utf8");
  assert.match(drive, /busy: \(sid\) => \{[\s\S]{0,400}?return !!\(r\.working \|\| r\.harnessWorking \|\| r\.awaiting \|\| r\.background\);/, "화면이 «일하는 중» 을 모른다");
});

//  앞 일의 물음 내리기(2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») — RDS 를 하던 도우미에 조테로를 맡겼더니
//   «이번에 연결할 RDS 는 어느 것인가요?» 가 조테로 창 아래에 그대로 떴다. 화면이 새 칸을 맡길 때 clear_asks 를 준다.
await t("C36 ★ clear_asks — 떠 있는 도우미의 열린 물음을 말을 넣기 전에 내리고 canceled_asks 로 돌려준다", async () => {
  const { deps, log } = fake({ alive: ["box-u1-helper"], asks: { "box-u1-helper": ["ask-rds-1", "ask-rds-2"] } });
  const r = await openConnectRun(user, { text: "조테로 연결해 줘", session_id: "box-u1-helper", clear_asks: true }, deps);
  assert.ok(r.ai && !r.created && r.session_id === "box-u1-helper");
  assert.deepEqual(r.ai ? r.canceled_asks : null, ["ask-rds-1", "ask-rds-2"], "★ 내린 물음을 화면에 알려 주지 않았다");
  assert.deepEqual(log.cancel, [{ uid: "u1", sid: "box-u1-helper" }], "이 사람 · 그 세션의 물음만 내려야 한다");
  assert.deepEqual(log.order, ["cancel:box-u1-helper", "deliver:box-u1-helper"], "★ 말을 넣은 뒤에 내렸다 — 새 말을 받은 AI 가 건 물음까지 내릴 수 있다");
});

await t("C37 clear_asks 가 없거나 참이 아니면(이어서 하기 · AI에게 부탁하기) 물음을 건드리지 않는다 · 내린 것이 없으면 canceled_asks 도 없다", async () => {
  const a = fake({ alive: ["box-u1-helper"], asks: { "box-u1-helper": ["ask-1"] } });
  const r = await openConnectRun(user, { text: "이어서 해 줘", session_id: "box-u1-helper" }, a.deps);
  assert.ok(r.ai && !("canceled_asks" in r));
  assert.deepEqual(a.log.cancel, [], "★ 같은 일을 잇는 말인데 걸어 둔 물음을 내렸다");
  const b = fake({ alive: ["box-u1-helper"] });
  const r2 = await openConnectRun(user, { text: "x", session_id: "box-u1-helper", clear_asks: true }, b.deps);
  assert.ok(r2.ai && !("canceled_asks" in r2), "내린 것이 없는데 빈 목록을 실었다");
  assert.equal(b.log.cancel.length, 1);
  const c = fake({ alive: ["box-u1-helper"], asks: { "box-u1-helper": ["ask-1"] } });
  await openConnectRun(user, { text: "x", session_id: "box-u1-helper", clear_asks: "yes" }, c.deps);
  assert.deepEqual(c.log.cancel, [], "참(true)이 아닌 값을 켜짐으로 읽었다");
});

await t("C38 ★ 멈춘 도우미가 새 세션으로 갈음되면 그 세션의 물음도 내린다(답할 곳이 없다) · 새로 연 응답에도 실린다", async () => {
  const { deps, log } = fake({ fails: { "box-u1-old": STOPPED }, asks: { "box-u1-old": ["ask-old"] } });
  const r = await openConnectRun(user, { text: "노션 연결해 줘", session_id: "box-u1-old", clear_asks: true }, deps);
  assert.ok(r.ai && r.created && r.replaced === "box-u1-old");
  assert.deepEqual(r.ai ? r.canceled_asks : null, ["ask-old"]);
  assert.deepEqual(log.order, ["cancel:box-u1-old", "deliver:box-u1-old"]);
  assert.equal(log.open.length, 1);
});

await t("C39 물음 내리기가 실패해도 말은 맡긴다(비치명) · 내린 것이 없으니 canceled_asks 없음", async () => {
  const { deps, log } = fake({ alive: ["box-u1-helper"], asks: { "box-u1-helper": ["ask-1"] }, asksThrow: true });
  const r = await openConnectRun(user, { text: "x", session_id: "box-u1-helper", clear_asks: true }, deps);
  assert.ok(r.ai && !r.created && !("canceled_asks" in r));
  assert.deepEqual(log.deliver.map((x) => x.sid), ["box-u1-helper"], "★ 물음 DB 오류로 연결 자체를 못 맡겼다");
});

await t("C40 배선 — 실제 내리기는 세션 요청 표면과 같은 길(cancelOpenAsks + 알림) · 문이 clear_asks 를 받는다 · 화면이 새 칸에 clear_asks 를 준다", () => {
  const run = readFileSync(new URL("../../../src/capabilities/delivery/connect-run.ts", import.meta.url), "utf8");
  assert.match(run, /cancelOpenAsks\(userId, sessionId\);[\s\S]{0,200}?publishAsk\(userId, \{ kind: "canceled", id, session: sessionId/, "★ 내린 물음을 화면에 알리지 않는다 — 카드가 다음 되묻기(15초)까지 남는다");
  assert.match(run, /clear_asks: z\.boolean\(\)\.optional\(\)/, "문의 입력에 clear_asks 가 없다");
  const own = readFileSync(new URL("../../../apps/builtin/connect/ui/run.ts", import.meta.url), "utf8");
  assert.match(own, /if \(o\.clearAsks\) body\.clear_asks = true;/, "화면 → 문 배선이 clear_asks 를 싣지 않는다");
  const hub = readFileSync(new URL("../../../apps/builtin/connect/ui/app.ts", import.meta.url), "utf8");
  assert.match(hub, /drive!\.start\([^;]*planSay\(it\)\), \{ fromWelcome: firstRun, sessionId: RUN\.sessionId, clearAsks: true(?:, step: stepOf\(it\))? \}\)/, "★ 새 칸을 맡길 때 앞 일의 물음을 내려 달라고 하지 않는다");
});

// ── (상민 2026-12-17) 연결 한 칸의 끝 · 턴 끝 판정 — 판정 본체는 sessions/connect-step.test.ts ──────────────────────────────
//  red 입증(mutation — 고친 뒤 되돌렸다): ① 맡길 때 칸을 안 적으면(sentStep 제거) O1 · O2 빨강 ② app 비교를 빼면 E2 빨강
//   ③ 물음 읽기 실패를 «붙든다» 로 접으면 U4 빨강 ④ 칸이 없을 때도 물음을 읽으면 U1 의 DB 0회가 빨강.
//   E1 인증 없음 401 · outcome 잘못 400 · 세션 없음 400 — 적지 않는다
//   E2 ★ 지금 칸 PostgreSQL 인데 app=MySQL → 409(지금 칸 이름) · 적지 않는다(다음 칸이 덩달아 건너뛰어지지 않게)
//   E3 app 생략 → 지금 칸의 끝으로 적는다 · 남은 칸 · 다음 할 일(다음 앱 이름)
//   E4 안쪽 실행(다른 AI) → 적지 않는다 · ignored
//   E5 칸 없는 세션 → 적되 «창은 따로 넘기지 않는다»
//   U1 칸 없음 → hold false · 물음을 묻지 않는다(DB 0회)
//   U2 ★ 칸 열림 · 물음 0 · 넘김 없음 → hold true + reason(칸 이름)
//   U3 물음 1 · 넘김 대기 → hold false
//   U4 ★ 물음을 못 읽음 → hold false · unknown(모르면 붙들지 않는다)
//   U5 끝 뒤 → ended · hold false · 물음을 묻지 않는다
//   U6 남의 세션 → 칸 없음 / session_id 꼴 아님 · 비었음 → 400
//   O1 ★ 차례 칸을 떠 있는 세션에 넣으면 그 세션에 지금 칸 · O2 새로 연 세션에 지금 칸 · O3 차례 없는 맡김(step 없음) → 칸 없음
function stepFake(o: { asks?: number; asksThrow?: boolean; handoff?: boolean; foreign?: boolean; tenant?: string } = {}) {
  const log = { asks: 0, since: [] as number[] };
  const deps: ConnectStepDeps = {
    tenant: () => o.tenant ?? "t1",
    openAsks: async (_m, _s, since) => { log.asks++; log.since.push(since); if (o.asksThrow) throw new Error("물음 DB 오류"); return o.asks ?? 0; },
    handoffWait: () => !!o.handoff,
    foreign: async () => (o.foreign ? { note: "안쪽 실행 — 적용하지 않았습니다" } : null),
  };
  return { deps, log };
}
const ctxOf = (session: string) => ({ session }) as never;
const SID = "box-u1-step";

await t("E1 인증 없음 401 · outcome 잘못 400 · 세션 없음 400 · ★ 앱 이름 없음 400 — 적지 않는다", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: ["MySQL"] });
  const { deps } = stepFake();
  assert.equal(await status(endConnectStep({} as never, { outcome: "skipped" }, ctxOf(SID), deps)), 401);
  assert.equal(await status(endConnectStep(user, { outcome: "stop" }, ctxOf(SID), deps)), 400);
  assert.equal(await status(endConnectStep(user, { outcome: "skipped" }, undefined, deps)), 400);
  assert.equal(await status(endConnectStep(user, { outcome: "skipped", session_id: "bad id!" }, undefined, deps)), 400);
  assert.equal(await status(endConnectStep(user, { outcome: "skipped" }, ctxOf(SID), deps)), 400, "★ 앱 이름 없는 끝을 받았다 — 어느 칸의 끝인지 모른다(늦게 오면 다음 칸에 붙는다)");
  assert.equal(await status(endConnectStep(user, { app: "  ", outcome: "skipped" }, ctxOf(SID), deps)), 400);
  assert.equal(stepStateOf(stepKey("t1", "u1", SID)).ended, null, "거절한 요청이 끝을 적었다");
});

await t("E2 ★ 지금 칸이 아닌 앱의 끝 → 409 · 지금 칸 이름 · 적지 않는다", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "MySQL", left: ["Google Cloud SQL"] });
  const { deps } = stepFake();
  let msg = "";
  try { await endConnectStep(user, { app: "PostgreSQL", outcome: "skipped" }, ctxOf(SID), deps); } catch (e) { assert.ok(e instanceof HttpError); assert.equal(e.status, 409); msg = e.message; }
  assert.match(msg, /«MySQL»/, "지금 칸을 알려 주지 않았다");
  assert.match(msg, /app:"MySQL"/, "정확한 이름으로 다시 부르는 길을 알려 주지 않았다");
  assert.equal(stepStateOf(stepKey("t1", "u1", SID)).ended, null, "★ 지난 칸의 건너뜀이 지금 칸(MySQL)에 붙었다 — 창이 MySQL 까지 건너뛴다");
  //  (격리 리뷰) 창의 칸 닫기가 다음 칸을 맡기는 말보다 늦게 닿았다 — 앞 칸 이름이 다음 칸 이름에 품겨 있어도 붙지 않는다.
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "Cloud SQL for PostgreSQL", left: [] });
  assert.equal(await status(endConnectStep(user, { app: "PostgreSQL", outcome: "skipped" }, undefined, { ...deps }).catch((e) => { throw e; })), 400, "세션 없이(웹) 세션 id 도 없으면 400");
  assert.equal(await status(endConnectStep(user, { app: "PostgreSQL", outcome: "skipped", session_id: SID }, undefined, deps)), 409, "★ 품는 이름의 다음 칸에 앞 칸의 끝이 붙었다");
  assert.equal(stepStateOf(stepKey("t1", "u1", SID)).ended, null);
});

await t("E3 지금 칸의 끝 · 남은 칸 · 다음 할 일 / 대소문자만 다른 이름은 같은 앱 · 줄인 이름(postgres)은 409", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: ["MySQL", "Google Cloud SQL"] });
  const { deps } = stepFake();
  const r = await endConnectStep(user, { app: "PostgreSQL", outcome: "skipped", why: "회사 안에서만 접속을 받는다" }, ctxOf(SID), deps);
  assert.deepEqual({ app: r.app, left: r.left, outcome: r.outcome }, { app: "PostgreSQL", left: ["MySQL", "Google Cloud SQL"], outcome: "skipped" });
  assert.match(r.next, /«MySQL»를 곧 맡깁니다/, "다음 앱을 알려 주지 않았다");
  assert.deepEqual(stepStateOf(stepKey("t1", "u1", SID)).ended && { o: stepStateOf(stepKey("t1", "u1", SID)).ended!.outcome, why: stepStateOf(stepKey("t1", "u1", SID)).ended!.why },
    { o: "skipped", why: "회사 안에서만 접속을 받는다" });
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: [] });
  assert.equal(await status(endConnectStep(user, { app: "postgres", outcome: "done" }, ctxOf(SID), deps)), 409, "줄인 이름을 받았다(정확한 이름으로 다시 부르게 한다)");
  const d = await endConnectStep(user, { app: "postgresql", outcome: "done" }, ctxOf(SID), deps);
  assert.equal(d.app, "PostgreSQL");
  assert.equal(stepStateOf(stepKey("t1", "u1", SID)).ended?.outcome, "done");
  assert.match(stepEndNext({ label: "슬랙", left: [] }, "skipped"), /«슬랙»을 «건너뜀» 으로 두고 차례를 마칩니다/);
  assert.match(stepEndNext({ label: "PostgreSQL", left: ["깃허브"] }, "done"), /다음 앱 «깃허브»로 넘어갑니다/);
});

await t("E4 안쪽 실행(다른 AI) → 적지 않는다 · ignored", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: [] });
  const r = await endConnectStep(user, { outcome: "skipped" }, ctxOf(SID), stepFake({ foreign: true }).deps);
  assert.equal(r.ignored, true);
  assert.equal(stepStateOf(stepKey("t1", "u1", SID)).ended, null, "안쪽 실행이 바깥 세션의 칸을 끝냈다");
});

await t("E5 칸 없는 세션 → 적되 «창은 따로 넘기지 않는다»", async () => {
  resetConnectSteps();
  const r = await endConnectStep(user, { app: "노션", outcome: "skipped" }, ctxOf(SID), stepFake().deps);
  assert.deepEqual({ app: r.app, left: r.left }, { app: null, left: [] });
  assert.match(r.next, /창은 따로 넘기지 않습니다/);
});

await t("U1 칸 없음 → hold false · 물음을 묻지 않는다(DB 0회)", async () => {
  resetConnectSteps();
  const { deps, log } = stepFake({ asks: 0 });
  const r = await connectTurn(user, { session_id: SID }, deps);
  assert.deepEqual({ hold: r.hold, why: r.why, step: r.step }, { hold: false, why: "no-step", step: null });
  assert.equal(log.asks, 0, "가져오기 칸이 없는 세션인데 물음 DB 를 읽었다(모든 턴 끝마다)");
});

await t("U2 ★ 칸 열림 · 물음 0 · 넘김 없음 → hold true + reason", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: ["MySQL"] });
  const { deps, log } = stepFake({ asks: 0 });
  const r = await connectTurn(user, { session_id: SID }, deps);
  assert.equal(r.hold, true, "★ 물을 칸도 끝도 없이 턴을 끝내는데 붙들지 않았다 — 창이 «확인이 필요해요» 에서 멈춘다");
  assert.equal(r.why, "open-step");
  assert.match(r.reason ?? "", /«PostgreSQL — 확인이 필요해요»/);
  assert.match(r.reason ?? "", /남은 앱\(MySQL\)/);
  assert.equal(log.asks, 1);
  assert.equal(log.since[0], stepStateOf(stepKey("t1", "u1", SID)).step!.at - ASK_SINCE_SLACK_MS, "★ 앞 칸에서 걸어 둔 카드까지 이 칸의 물음으로 센다");
});

await t("U3 요청 카드가 열려 있다 · 넘김 대기 → hold false", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "MySQL", left: [] });
  const a = await connectTurn(user, { session_id: SID }, stepFake({ asks: 1 }).deps);
  assert.deepEqual({ hold: a.hold, why: a.why, reason: a.reason }, { hold: false, why: "ask-open", reason: undefined });
  const h = await connectTurn(user, { session_id: SID }, stepFake({ asks: 0, handoff: true }).deps);
  assert.deepEqual({ hold: h.hold, why: h.why }, { hold: false, why: "handoff" });
});

await t("U4 ★ 물음을 못 읽음 → hold false · unknown", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "MySQL", left: [] });
  const r = await connectTurn(user, { session_id: SID }, stepFake({ asksThrow: true }).deps);
  assert.deepEqual({ hold: r.hold, why: r.why }, { hold: false, why: "unknown" }, "★ 모르면서 붙들었다 — 카드를 건 도우미의 턴을 잘못 붙든다");
});

await t("U5 끝 뒤 → ended · hold false · 물음을 묻지 않는다", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: ["MySQL"] });
  await endConnectStep(user, { app: "PostgreSQL", outcome: "skipped", why: "막힘" }, ctxOf(SID), stepFake().deps);
  const { deps, log } = stepFake();
  const r = await connectTurn(user, { session_id: SID }, deps);
  assert.deepEqual({ hold: r.hold, why: r.why, outcome: r.ended?.outcome, label: r.ended?.label, why2: r.ended?.why },
    { hold: false, why: "ended", outcome: "skipped", label: "PostgreSQL", why2: "막힘" });
  assert.equal(log.asks, 0);
});

await t("U6 남의 세션 → 칸 없음 / session_id 꼴 아님 · 비었음 → 400 / 인증 없음 401", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u2", SID), { label: "PostgreSQL", left: [] });
  const r = await connectTurn(user, { session_id: SID }, stepFake().deps);
  assert.equal(r.step, null, "남(u2)의 칸을 읽었다");
  assert.equal(r.hold, false);
  assert.equal(await status(connectTurn(user, { session_id: "bad id!" }, stepFake().deps)), 400);
  assert.equal(await status(connectTurn(user, {}, stepFake().deps)), 400);
  assert.equal(await status(connectTurn({} as never, { session_id: SID }, stepFake().deps)), 401);
});

await t("O1 ★ 차례 칸을 떠 있는 세션에 넣으면 그 세션에 지금 칸 · O3 차례 없는 맡김은 칸 없음", async () => {
  resetConnectSteps();
  const { deps } = fake({ alive: ["box-u1-live"] });
  await openConnectRun(user, { text: "라이블리 liv-connect-db 스킬로 PostgreSQL 데이터베이스를 연결해 줘.", session_id: "box-u1-live",
    step: { label: "PostgreSQL", left: ["MySQL", "Google Cloud SQL"] } }, deps);
  assert.deepEqual(stepStateOf(stepKey("t1", "u1", "box-u1-live")).step && { label: stepStateOf(stepKey("t1", "u1", "box-u1-live")).step!.label, left: stepStateOf(stepKey("t1", "u1", "box-u1-live")).step!.left },
    { label: "PostgreSQL", left: ["MySQL", "Google Cloud SQL"] }, "★ 맡긴 칸을 적지 않았다 — 턴 끝 훅이 붙들 칸이 없다");
  resetConnectSteps();
  const b = fake({ alive: ["box-u1-live"] });
  await openConnectRun(user, { text: "라이블리 liv-connect 스킬로 노션을 ChatGPT 로 연결해 줘.", session_id: "box-u1-live" }, b.deps);
  assert.equal(stepStateOf(stepKey("t1", "u1", "box-u1-live")).step, null, "차례 없는 연결인데 칸을 적었다 — 그 대화의 턴을 붙든다");
});

await t("O2 새로 연 세션에 지금 칸", async () => {
  resetConnectSteps();
  const { deps } = fake();
  const r = await openConnectRun(user, { text: "x", step: { label: "MySQL", left: [] } }, deps);
  assert.ok(r.ai && r.created);
  assert.equal(stepStateOf(stepKey("t1", "u1", r.session_id)).step?.label, "MySQL", "★ 새로 연 세션에 칸을 적지 않았다");
});

//  (격리 리뷰 2026-12-17) 지난 칸이 남아 그 뒤의 턴을 붙들지 않는다 — 도우미 닫기 · 차례 없는 맡김에서 칸을 걷는다 · 앞 칸의 카드는 세지 않는다.
await t("X9 ★ 도우미를 닫으면(닫음 · 이미 멈춤) 그 세션의 칸을 걷는다 · 닫지 못했으면 둔다", async () => {
  for (const [ans, kept] of [[{ closed: true, id: SID }, false], [{ closed: false, id: SID, why: "gone" }, false], [{ closed: false, id: SID, why: "working" }, true]] as const) {
    resetConnectSteps();
    noteStepSent(stepKey("t1", "u1", SID), { label: "PostgreSQL", left: ["MySQL"] });
    await closeConnectRun(user, { session_id: SID }, { close: async () => ans as unknown as MyHelperClose, tenant: () => "t1" });
    assert.equal(!!stepStateOf(stepKey("t1", "u1", SID)).step, kept, `★ 닫기 답 ${JSON.stringify(ans)} 뒤 칸이 ${kept ? "사라졌다" : "남았다 — 같은 세션의 다음 턴을 지난 칸으로 붙든다"}`);
  }
});
await t("O4 ★ 차례 없는 말을 맡기면(말 걸기 · [ChatGPT 로 연결]) 그 세션의 남은 칸을 걷는다", async () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", "box-u1-live"), { label: "PostgreSQL", left: ["MySQL"] });
  const { deps } = fake({ alive: ["box-u1-live"] });
  await openConnectRun(user, { text: "라이블리 liv-connect 스킬로 외부 앱 연결 도와줘.", session_id: "box-u1-live" }, deps);
  assert.equal(stepStateOf(stepKey("t1", "u1", "box-u1-live")).step, null, "★ 차례 없는 말이 들어갔는데 지난 칸이 남았다 — 그 턴을 지난 칸으로 붙든다");
  const t2 = await connectTurn(user, { session_id: "box-u1-live" }, stepFake().deps);
  assert.equal(t2.hold, false);
});
await t("A1 ★ 앞 칸에서 건 카드는 세지 않는다 — 맡긴 때 · 여유(5초) 경계 · 시각을 못 읽은 줄은 센다", () => {
  const since = Date.parse("2026-12-17T10:00:00.000Z");
  const rows = [
    { created_at: "2026-12-17T09:50:00.000Z" },   // 앞 칸의 카드 — 안 센다
    { created_at: new Date(since).toISOString() },   // 경계 — 센다
    { created_at: new Date(since - 1).toISOString() },   // 경계 1ms 앞 — 안 센다
    { created_at: "2026-12-17T10:00:03.000Z" },   // 이 칸의 카드 — 센다
    { created_at: "모름" },                          // 시각을 못 읽음 — 센다(모르면 붙들지 않는다)
  ];
  assert.equal(asksSince(rows, since), 3);
  assert.equal(asksSince([], since), 0);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
