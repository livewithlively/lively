// me_headless_login(자료 정리 승인을 AI 세션이 대신) 계약 (#5965) — DB · 러너 없이 서비스 seam 을 갈아 끼워 잰다.
//  실행: npm run build && node dist/capabilities/headless-login.test.js
//
//  엣지 표
//   H1 paste — 코드는 서비스에 그대로 넘어가고, 결과에는 없다
//   H2 paste 실패 — 서비스 오류 문장에 코드가 실려 와도(자리 셸 명령 등) 밖으로 나가는 문장엔 없다(# 앞뒤 조각까지)
//   H3 state — 저장돼 있고 실패가 없으면 stored:true · pending:false, 걸린 시도는 읽지 않는다
//   H4 state — 걸린 시도(주소 · 붙여넣기 대기) → pending:true · url · needs_paste
//   H5 state — 시도가 없다(끝남 문장) → pending:false · url 없음
//   H6 start — 주소가 찍힐 때까지 기다렸다가 url 과 함께 돌아온다 · restart 를 넘긴다
//   H7 막기 — 하네스 밖 400 · 앱 주체 403 · 신원 없음 401 · 빈 코드 400
//   H8 배선 — 등록부에 MCP 로 · 호출 기록에서 code 가 빠진다
//   H9 한 벌 — 화면 REST 와 이 도구가 같은 서비스를 부른다(routes.ts 에 발급 본문이 따로 없다)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeHeadlessLoginCapability, scrubCode, type HeadlessLoginDeps } from "./headless-login.js";
import { registry } from "./index.js";
import { SECRET_ARG_FIELDS, argsForLog } from "../org/policies/tool-log.js";
import type { LivelyUser } from "../context.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

const CODE = "Xy9kQ2-codeBody_7Zq#st4teP4rtABCD";
const user = { userId: "m-1", email: "m@example.invalid", scopes: ["memory"], projects: ["*"], tokenSource: "db" } as unknown as LivelyUser;

function fake(over: Partial<HeadlessLoginDeps> = {}) {
  const calls: { pasted: string[]; started: Array<{ restart?: boolean }>; stateReads: number } = { pasted: [], started: [], stateReads: 0 };
  const d: HeadlessLoginDeps = {
    start: async (_u, _h, o) => { calls.started.push(o); return { ok: true }; },
    state: async () => { calls.stateReads++; return { step: "open-url", url: "https://claude.ai/oauth/authorize?x=1", needsPaste: true }; },
    paste: async (_u, _h, c) => { calls.pasted.push(c); return { ok: true }; },
    cancel: async () => ({ ok: true }),
    status: async () => ({ harnesses: [{ key: "claude", connected: false, failure: null }, { key: "codex", connected: false, failure: null }] }),
    sleep: async () => undefined,
    ...over,
  };
  return { cap: makeHeadlessLoginCapability(d), calls };
}
const call = (cap: ReturnType<typeof makeHeadlessLoginCapability>, input: Record<string, unknown>, u: LivelyUser = user) =>
  cap.handler(input as never, u, { source: "mcp" } as never) as Promise<Record<string, unknown>>;

// H1
{
  const { cap, calls } = fake();
  const out = await call(cap, { action: "paste", harness: "claude", code: CODE });
  assert.deepEqual(calls.pasted, [CODE], "H1 코드는 서비스에 그대로 넘어간다");
  const text = JSON.stringify(out);
  for (const p of [CODE, ...CODE.split("#")]) assert.ok(!text.includes(p), `★ H1 결과에 코드(조각)가 있다: ${text}`);
  assert.equal(out.pasted, true);
  ok("H1 paste — 코드는 넘기고 결과엔 없다");
}

// H2
{
  const { cap } = fake({ paste: async () => { throw Object.assign(new Error(`자리 명령 실패: printf '%s' '${CODE}' > /x/inp (${CODE.split("#")[1]})`), { status: 500 }); } });
  let msg = "";
  await assert.rejects(call(cap, { action: "paste", code: `  ${CODE}  ` }), (e: unknown) => { msg = String((e as Error).message); return (e as { status?: number }).status === 500; });
  for (const p of [CODE, ...CODE.split("#")]) assert.ok(!msg.includes(p), `★ H2 오류 문장에 코드(조각)가 있다: ${msg}`);
  assert.match(msg, /\[코드\]/, "H2 지운 자리 표식");
  assert.equal(scrubCode("abc", "ab"), "abc", "H2 4자 미만 조각은 지우지 않는다(오탐)");
  ok("H2 paste 실패 — 오류 문장에서 코드를 지운다");
}

// H3
{
  const { cap, calls } = fake({ status: async () => ({ harnesses: [{ key: "claude", connected: true, failure: null }] }) });
  const out = await call(cap, { action: "state" });
  assert.equal(out.stored, true); assert.equal(out.pending, false); assert.equal(out.url, undefined);
  assert.equal(calls.stateReads, 0, "H3 저장돼 있으면 걸린 시도를 읽지 않는다");
  ok("H3 state — 저장됨");
}

// H4
{
  const { cap } = fake();
  const out = await call(cap, { action: "state", harness: "claude" });
  assert.equal(out.stored, false); assert.equal(out.pending, true);
  assert.equal(out.url, "https://claude.ai/oauth/authorize?x=1"); assert.equal(out.needs_paste, true);
  ok("H4 state — 걸린 시도: 주소 · 붙여넣기 대기");
}

// H5
{
  const { cap } = fake({ state: async () => ({ step: "failed", error: "연결 시도가 끝났어요(취소됐거나 시간이 지났어요)." }) });
  const out = await call(cap, { action: "state" });
  assert.equal(out.pending, false); assert.equal(out.url, undefined); assert.equal(out.stored, false);
  assert.match(String(out.next), /action:start/);
  ok("H5 state — 걸린 시도 없음");
}

// H6
{
  let n = 0;
  const { cap, calls } = fake({ state: async () => (++n < 3 ? { step: "starting" } : { step: "open-url", url: "https://auth.openai.com/codex/device", code: "ABCD-1234" }) });
  const out = await call(cap, { action: "start", harness: "codex", restart: true });
  assert.deepEqual(calls.started, [{ restart: true }], "H6 restart 를 넘긴다");
  assert.equal(out.url, "https://auth.openai.com/codex/device"); assert.equal(out.code, "ABCD-1234"); assert.equal(out.pending, true);
  ok("H6 start — 주소가 찍힐 때까지 기다린다");
}

// H7
{
  const { cap, calls } = fake();
  const st = (s: number) => (e: unknown) => (e as { status?: number }).status === s;
  await assert.rejects(call(cap, { action: "state", harness: "grok" }), st(400), "H7 하네스 밖");
  await assert.rejects(call(cap, { action: "state" }, { ...user, appId: "x" } as unknown as LivelyUser), st(403), "H7 앱 주체");
  await assert.rejects(call(cap, { action: "state" }, { scopes: [] } as unknown as LivelyUser), st(401), "H7 신원 없음");
  await assert.rejects(call(cap, { action: "paste", code: "   " }), st(400), "H7 빈 코드");
  assert.deepEqual(calls.pasted, [], "H7 빈 코드는 서비스에 가지 않는다");
  ok("H7 막기 — 하네스 · 앱 주체 · 신원 · 빈 코드");
}

// H8
{
  const cap = registry.get("me_headless_login");
  assert.ok(cap && cap.expose.mcp, "H8 등록부에 MCP 로 있다");
  assert.equal(cap!.scope, null, "H8 구성원 누구나(로그인만) — 화면 REST 와 같다");
  assert.deepEqual(SECRET_ARG_FIELDS.me_headless_login, ["code"], "H8 code 는 호출 기록에서 뺀다");
  assert.ok(!JSON.stringify(argsForLog("me_headless_login", { action: "paste", code: CODE })).includes("codeBody"), "H8 기록에 코드가 남지 않는다");
  ok("H8 배선 — 등록부 · 호출 기록");
}

// H9
{
  const routes = readFileSync(new URL("../../src/terminal/routes.ts", import.meta.url), "utf8");
  for (const fn of ["headlessLoginStart(", "headlessLoginState(", "headlessLoginPaste(", "headlessLoginCancel(", "headlessStatusOf("]) {
    assert.ok(routes.includes(fn), `H9 routes.ts 가 서비스 ${fn} 를 부르지 않는다`);
  }
  for (const own of ["readHeadlessLogin(", "storeHeadlessCredential(", "startHeadlessLogin(", "pasteHeadlessLogin("]) {
    assert.ok(!routes.includes(own), `★ H9 routes.ts 에 발급 본문(${own})이 따로 남았다 — 두 벌이 된다`);
  }
  ok("H9 한 벌 — 화면 REST 와 도구가 같은 서비스");
}

// ── H9b(#6830) 승인은 되어 있는데 그 계정의 구독을 쓸 수 없다 — 다시 받는 것만으로는 풀리지 않으니 사람에게 구독부터 확인하게 한다 ──
{
  const of = async (plan: boolean) => String((await call(fake({ status: async () => ({ harnesses: [{ key: "claude", connected: true, failure: { at: "2026-12-28T04:00:00Z", reason: "auth_failure", message: "m", task_id: 1, ...(plan ? { plan: true } : {}) } }] }) as never }).cap, { action: "state" })).next);
  const plan = await of(true), login = await of(false);
  assert.match(plan, /구독을 쓸 수 없습니다.*결제.*restart:true/, "★ H9b 구독이 막혔는데 승인만 다시 받으라고 한다"); assert.match(login, /저장된 승인이 실패하고 있습니다.*restart:true/); assert.doesNotMatch(login, /구독/);
  ok("★ H9b 구독이 막힌 계정 — 구독부터 확인하게 한다");
}

// ── H10(#5999 결정 8) 이 사람의 승인이 쓰이지 않으면 묻지 않는다 — 걸린 시도도 읽지 않는다(자리를 깨우지 않는다) ──
{
  const st = (row: Record<string, unknown>, runner: Record<string, unknown> | null = { member: "boss", name: "보스" }) =>
    fake({ status: async () => ({ harnesses: [{ key: "claude", connected: false, failure: null, ...row }], runner }) as never });
  const a = st({ needed: false, need_reason: "runner_covers" });
  const ra = await call(a.cap, { action: "state" }) as Record<string, unknown>;
  assert.equal(ra.needed, false); assert.equal(ra.need_reason, "runner_covers"); assert.equal(ra.stored, false); assert.equal(ra.pending, false);
  assert.match(String(ra.next), /승인은 필요 없습니다.*실행 계정\(보스\).*start 하지 않습니다/, "★ H10 다음 걸음이 승인을 시작하라고 한다");
  assert.equal(a.calls.stateReads, 0, "★ H10 필요 없는데 걸린 시도를 읽었다(자리를 깨운다)");
  const b = st({ needed: false, need_reason: "runner_not_ready" });
  const rb = await call(b.cap, { action: "state" }) as Record<string, unknown>;
  assert.match(String(rb.next), /이 사람의 승인으로는 풀리지 않습니다.*그 계정의 승인이 없거나/, "H10 실행 계정의 승인이 없으면 그 사람이 해야 한다고 말한다");
  const c = st({ needed: true, need_reason: "no_runner" });
  const rc = await call(c.cap, { action: "state" }) as Record<string, unknown>;
  assert.equal(rc.needed, true); assert.equal(c.calls.stateReads, 1, "필요하면 종전대로 걸린 시도를 읽는다");
  assert.ok(!/필요 없습니다/.test(String(rc.next)));
  //  옛 상태(칸 없음)는 종전 그대로 — needed 를 지어내지 않는다.
  const d = fake();
  const rd = await call(d.cap, { action: "state" }) as Record<string, unknown>;
  assert.ok(!("needed" in rd) && d.calls.stateReads === 1);
  ok("H10 승인이 쓰이지 않는 구성원에게는 묻지 않는다 · 필요하면 종전대로");
}

console.log(`\n${pass} passed`);
