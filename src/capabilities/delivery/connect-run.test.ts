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
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HttpError } from "../../http-error.js";
import { CONNECT_RUN_LABEL, connectRunMemo, openConnectRun, stoppedOrGone, welcomeRebindOf, type ConnectRunDeps } from "./connect-run.js";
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
} = {}) {
  const log = { deliver: [] as Array<{ sid: string; text: string }>, open: [] as Array<{ text: string; harness: string }>, usable: 0 };
  const alive = new Set(o.alive ?? []);
  let n = 0;
  const deps: ConnectRunDeps = {
    deliver: async (sid, _uid, text) => {
      log.deliver.push({ sid, text });
      const f = o.fails?.[sid];
      if (f) throw f();
      if (!alive.has(sid)) throw NOT_FOUND();
      return { ok: true };
    },
    open: async (_u, text, harness) => {
      log.open.push({ text, harness });
      if (o.openThrows) throw o.openThrows;
      if (o.openDelayMs) await new Promise((r) => setTimeout(r, o.openDelayMs));
      const id = `box-u1-new${++n}`;
      alive.add(id);
      return { session_id: id, harness, session: { id } };
    },
    usable: async () => { log.usable++; return o.usable ?? ["claude"]; },
    launchable: async () => o.launchable ?? ["claude", "codex"],
    memo: o.memo ?? connectRunMemo(),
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
  assert.deepEqual(log.open, [{ text: "리니어 연결해 줘", harness: "codex" }]);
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
  assert.deepEqual(log.open, [{ text: "리니어 연결해 줘", harness: "claude" }]);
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
  assert.equal(CONNECT_RUN_LABEL, "가져오기");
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
