// 위탁의 계정 이어 가기(#6830) — 언제 넘어가고 누구의 계정으로 가나. 틀렸을 때 나쁜 세 방향: 이미 일을 한 위탁을 안내 없이 처음부터 되풀이하는 것 · 쓰라고 한 적 없는 계정을 쓰는 것 · 남의 로그인을 다른 사람의 컴퓨터로 보내는 것.
import test from "node:test";
import assert from "node:assert/strict";
import { accountId, type Account, type Assigned, type Listed, type Pools } from "./choose.js";
import { canMove as canMoveAt, delegateCandidates, MAX_MOVES, moveCause, movesOf, resumeNote, workedIn, type DelegateAsk, type Move } from "./delegate.js";

const NOW = Date.UTC(2026, 11, 24, 6), UNTIL = NOW + 40 * 3_600_000;
const LIMIT = { limitedUntil: UNTIL, refusedAt: null }, REFUSED = { limitedUntil: null, refusedAt: NOW };
const acct = (id: string, provider: Account["provider"] = "anthropic"): Account => ({ kind: "login", provider, id });
const of = (id: string, o: Partial<Listed> = {}): Listed => ({ ...acct(id), owner: id, ...o });
const given = (x: Listed, only?: Assigned["only"]): Assigned => (only ? { account: x, only } : { account: x });
const pools = (o: Partial<Pools> = {}): Pools => ({ mine: [], assigned: [], workspace: [], ...o });
/** won 이 시켰고, won 의 컴퓨터(관리자)에서 돈다. */
const ask = (o: Partial<DelegateAsk> = {}): DelegateAsk => ({ requester: "won", cron: false, provider: "anthropic", place: { owner: "won", ownerIsAdmin: true }, ...o });
const list = (p: Pools, o: Partial<DelegateAsk> = {}): string => delegateCandidates(p, ask(o)).map((c) => `${c.why}:${c.account.id}`).join(" ");
const canMove = (t: Parameters<typeof canMoveAt>[0], sandboxed = false): boolean => canMoveAt(t, sandboxed);
const row = (o: Record<string, unknown> = {}): Parameters<typeof canMoveAt>[0] => ({ harness: "codex", exec_profile: null, ai_account: null, result: null, agent_run: "7", ...o });
const moved = (n: number): { account_moves: unknown[] } => ({ account_moves: Array.from({ length: n }, () => ({ code: "limit", until: null, said: null })) });

test("M1 · M9 잘 끝났거나 계정 탓이 아닌 실패면 넘어가지 않는다", () => {
  assert.equal(moveCause({ block: null, tools: 0, summary: "끝" }), null);
  assert.equal(moveCause({ block: undefined, tools: 0, summary: "빌드 실패" }), null);
});
test("M2 · M3 ★ 도구를 하나도 쓰지 못하고 한도나 로그인 때문에 끝났으면 넘어간다 — 한도는 풀리는 때를 남긴다", () => {
  assert.deepEqual(moveCause({ block: LIMIT, tools: 0, summary: "You've hit your usage limit" }), { code: "limit", until: new Date(UNTIL).toISOString() });
  assert.deepEqual(moveCause({ block: REFUSED, tools: 0, summary: "401" }), { code: "login", until: null });
  assert.deepEqual(moveCause({ block: { ...REFUSED, plan: true }, tools: 0, summary: "구독을 쓸 수 없음" }), { code: "plan", until: null });
});
test("M5 ★ 도구를 하나라도 쓴 뒤에 끊겼으면 넘어가되 «일을 하다 끊겼다»고 적는다 — 다음 판이 처음부터 되풀이하지 않게", () => {
  assert.deepEqual(moveCause({ block: LIMIT, tools: 1, summary: "You've hit your usage limit" }), { code: "limit", until: new Date(UNTIL).toISOString(), midway: true });
  assert.deepEqual(moveCause({ block: REFUSED, tools: 7, summary: "커밋까지 했습니다" }), { code: "login", until: null, midway: true });
});
test("M6 ★ 하네스가 한 줄도 내지 않았으면 아무 일도 하지 않은 것이다 — 로그인하지 않은 Codex 는 까닭을 stderr 에만 적는다", () => {
  assert.deepEqual(moveCause({ block: REFUSED, tools: null, summary: "" }), { code: "login", until: null });
});
test("M7 ★ 도구를 몇 번 썼는지 모르는 판이 한 줄이라도 냈으면 일을 한 것으로 본다", () => {
  assert.deepEqual(moveCause({ block: LIMIT, tools: null, summary: "You've hit your usage limit" }), { code: "limit", until: new Date(UNTIL).toISOString(), midway: true });
  assert.deepEqual([workedIn({ tools: null, summary: "x" }), workedIn({ tools: null, summary: "" }), workedIn({ tools: 0, summary: "x" }), workedIn({ tools: 1, summary: "" })], [true, false, false, true]);
});
test("M8 ★ 하네스가 끝낸 판이 아니면 넘어가지 않는다 — 시간 상한 · 무출력 · 노드 유실은 요약이 아예 없다", () => {
  for (const summary of [undefined, null]) { assert.equal(workedIn({ tools: null, summary }), null); assert.equal(moveCause({ block: LIMIT, tools: null, summary }), null); }
});

const ID1 = "0199f0e1-aaaa-7bbb-8ccc-000000000001", ID2 = "0199f0e1-aaaa-7bbb-8ccc-000000000002", mv = (o: Partial<Move> = {}): Move => ({ code: "limit", until: null, said: null, ...o });
test("R1 ★ 시작도 못 한 판만 있으면 안내가 없다 — 받은 지시로 처음부터 돈다", () => {
  assert.equal(resumeNote([], "codex"), null); assert.equal(resumeNote([mv(), mv({ code: "login" })], "claude"), null);
});
test("R2 ★ 일을 하다 끊겼으면 까닭 · 앞 대화의 기록 자리 · 되풀이하지 말 것을 알려 준다 — 하네스마다 기록의 자리가 다르다", () => {
  const codex = resumeNote([mv({ midway: true, conversation: ID1 })], "codex")!, claude = resumeNote([mv({ code: "login", midway: true, conversation: ID1 })], "claude")!;
  assert.match(codex, /한도가 차서/); assert.ok(codex.includes(`$HOME/.codex/sessions/*/*/*/rollout-*-${ID1}.jsonl`)); assert.match(codex, /되풀이하지 마세요/);
  assert.match(resumeNote([mv({ code: "plan", midway: true, conversation: ID1 })], "claude")!, /구독을 쓸 수 없게 되어 멈췄습니다/);
  assert.match(claude, /로그인이 끊겨서/); assert.ok(claude.includes(`\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/*/${ID1}.jsonl`)); assert.ok(!claude.includes(".codex"));
});
test("R3 ★ 여러 번 끊겼으면 끊긴 대화를 모두 적는다 — 시작도 못 한 판은 적지 않는다", () => {
  const t = resumeNote([mv({ midway: true, conversation: ID1 }), mv({ said: "시작 못 함" }), mv({ code: "login", midway: true, conversation: ID2 })], "codex")!;
  assert.deepEqual([...t.matchAll(/rollout-\*-([0-9a-f-]+)\.jsonl/g)].map((m) => m[1]), [ID1, ID2]); assert.match(t, /로그인이 끊겨서/, "마지막에 끊긴 까닭");
});
test("R4 대화 번호를 모르면 그렇다고 하고 폴더를 보게 한다", () => {
  for (const conversation of [null, undefined, ""]) { const t = resumeNote([mv({ midway: true, conversation: conversation as string | null })], "codex")!; assert.match(t, /찾지 못했습니다/); assert.ok(!t.includes("rollout")); }
});
test("X4 ★ 정리 업무도 잇는다 — 중앙 샌드박스에서 돈 판은 아니다(접수할 때 계정을 고르므로 다음 차례가 다시 고른다)", () => {
  assert.equal(canMove(row({ exec_profile: "context" })), true);
  assert.equal(canMove(row({ exec_profile: "context" }), true), false);
  //  중앙 샌드박스 — 접수할 때 고른 계정으로 돈 것만 잇는다. 아니면 다음 차례가 고른다.
  for (const [agent_run, ai_account, can] of [["7", "login:openai:kim", true], [null, "login:openai:kim", false], [undefined, "login:openai:kim", false], ["7", null, false], ["7", undefined, false]] as const) {
    assert.equal(canMove(row({ exec_profile: "context", agent_run, ai_account }), true), can, `${agent_run} ${ai_account}`);
  }
  assert.equal(canMove(row({ exec_profile: "app", agent_run: "7", ai_account: "login:openai:kim" }), true), false);
  assert.equal(canMove(row({ exec_profile: "context", agent_run: "7", ai_account: "login:openai:kim", result: { account_moves: Array.from({ length: MAX_MOVES }, () => ({ account: null, code: "limit", until: null })) } }), true), false, "상한만큼 이었으면 그만둔다");
  assert.equal(canMove(row(), true), false);
});
test("M15 ★ 앞 버전이 띄워 에이전트의 실행이 없는 판은 잇지 않는다 — 결과를 받는 길이 다르다. 그 자리에서 끝난다", () => {
  for (const agent_run of [null, undefined, ""]) for (const exec_profile of [null, "context"]) assert.equal(canMove(row({ agent_run, exec_profile })), false, `${agent_run} ${exec_profile}`);
});
test("M10 · M11 · X6 노드 작업 · 앱의 작업과 다른 하네스는 대상이 아니다", () => {
  assert.equal(canMove(row()), true); assert.equal(canMove(row({ harness: "claude" })), true); assert.equal(canMove(row({ exec_profile: undefined })), true, "실행 프로필 칸이 없는 옛 행도 보통 위탁이다");
  for (const p of ["action", "app"]) assert.equal(canMove(row({ exec_profile: p })), false, p);
  for (const h of ["antigravity", "grok", "action", "shell"]) assert.equal(canMove(row({ harness: h })), false, h);
});
test("M12 ★ 네 번까지만 넘어간다", () => {
  assert.equal(MAX_MOVES, 4);
  assert.deepEqual([0, 3, 4, 5].map((n) => canMove(row({ result: moved(n) }))), [true, true, false, false]);
});
test("M13 계정을 적을 칸이 아직 없는 행은 넘어가지 않는다 — 새 게이트웨이가 스키마보다 먼저 뜬다", () => {
  assert.equal(canMove(row({ ai_account: undefined })), false);
  assert.equal(canMove(row({ ai_account: "login:openai:kim" })), true, "이어 간 판도 또 넘어갈 수 있다");
});
test("M14 결과 칸이 비었거나 깨졌으면 넘어간 적이 없는 것이다", () => {
  for (const r of [null, undefined, {}, [], "x", 3, { account_moves: null }, { account_moves: "x" }, { account_moves: {} }]) { assert.deepEqual(movesOf(r), []); assert.equal(canMove(row({ result: r })), true); }
  assert.equal(movesOf(moved(2)).length, 2);
});

const MIX = pools({ mine: [of("own-1", { owner: "won" }), of("won")], assigned: [given(of("won-a", { owner: "won" }))], workspace: [of("team", { owner: null })] });
test("Q1 ★ 사람이 시켰으면 시킨 사람의 계정(정한 차례) → 할당된 계정 → 워크스페이스 계정", () => {
  assert.equal(list(MIX), "requester:own-1 requester:won assigned:won-a workspace:team");
});
test("Q2 ★ 정기 작업이면 할당된 계정 → 워크스페이스 계정 → 돌리기로 정해 둔 사람의 기본 로그인. 나중에 더한 계정은 할당해야 쓴다", () => {
  assert.equal(list(MIX, { cron: true }), "assigned:won-a workspace:team requester:won");
});
test("Q3 ★ API 키는 어느 자리에서도 쓰지 않는다", () => {
  const key: Listed = { kind: "key", provider: "anthropic", id: "workspace" }, p = pools({ mine: [key], assigned: [given(key)], workspace: [key] });
  assert.equal(list(p), ""); assert.equal(list(p, { cron: true }), "requester:won");
});
test("Q4 같은 회사의 로그인만 — 위탁은 이미 그 AI 로 정해져 있다", () => {
  const p = pools({ mine: [of("won"), of("won", acct("won", "openai"))], workspace: [of("won", acct("own-codex-1", "openai"))].map((x) => ({ ...x, owner: "won" })) });
  assert.equal(list(p, { provider: "openai" }), "requester:won workspace:own-codex-1");
  assert.deepEqual(delegateCandidates(p, ask({ provider: "openai", cron: true })).map((c) => accountId(c.account)), ["login:openai:own-codex-1", "login:openai:won"]);
});
test("Q5 ★ 주인이 있는 로그인은 그 사람의 컴퓨터로만 — 시킨 사람 자신의 것도 남의 컴퓨터로는 보내지 않는다", () => {
  const p = pools({ mine: [of("won")], assigned: [given(of("kim"))], workspace: [of("sang")] });
  assert.equal(list(p), "requester:won"); assert.equal(list(p, { place: { owner: "sang", ownerIsAdmin: true } }), "workspace:sang");
  assert.equal(list(p, { place: { owner: "kim", ownerIsAdmin: false }, cron: true }), "assigned:kim"); assert.equal(list(p, { place: { owner: null, ownerIsAdmin: false }, cron: true }), "");
});
test("Q6 ★ 주인이 없는 워크스페이스 로그인은 관리자의 컴퓨터로만", () => {
  const p = pools({ workspace: [of("shared-claude-1", { owner: null })] });
  assert.equal(list(p, { place: { owner: "sang", ownerIsAdmin: true } }), "workspace:shared-claude-1"); assert.equal(list(p, { place: { owner: "kim", ownerIsAdmin: false } }), "");
});
test("Q7 예전 방식의 지정은 그 주인이 만든 에이전트의 정기 업무에만 허락한 것이다 — 위탁에는 쓰지 않는다", () => {
  const p = pools({ assigned: [given(of("won-old", { owner: "won" }), { owner: "won", ownSchedules: true })] });
  assert.equal(list(p), ""); assert.equal(list(p, { cron: true }), "requester:won");
});
test("Q8 정기 작업에서 정해 둔 사람의 로그인이 할당도 돼 있으면 두 자리에 든다 — 할당이 뜻을 잃었을 때 예비 자리에서 다시 본다", () => {
  const p = pools({ assigned: [given(of("won", { ref: "acct:old" }))] });
  assert.deepEqual(delegateCandidates(p, ask({ cron: true })).map((c) => [c.why, c.account.id, c.ref]), [["assigned", "won", "acct:old"], ["requester", "won", null]]);
});
