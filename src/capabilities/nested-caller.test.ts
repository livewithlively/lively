// 순수 단위 체크(node:assert) — 세션 도구가 «세션 안에서 띄운 다른 AI» 의 호출을 바깥 세션에 적용하지 않는 판정(#6123).
//  사양(엣지 표 — 스크래치패드 spec.md C 절):
//   C1 ★실사고: Claude 박스 안의 Codex(MCP 신원 codex · 머리글 세션 = 그 박스)가 그 박스를 가리킴 → 적용 안 함(이유를 돌려준다)
//   C2 박스 하네스와 같은 AI(claude-code → claude) → 종전대로
//   C3 머리글 세션과 다른 세션을 **명시로** 가리킴 → 종전대로(세션 행도 안 읽는다)
//   C4 호출한 AI 를 모름(웹 REST — ctx.agent 없음) → 종전대로(세션 행도 안 읽는다)
//   C5 머리글 세션이 없음(세션 밖 호출) → 종전대로
//   C6 세션 행을 못 읽음(던짐) · C7 행이 없음 → 종전대로
//   C8 셸 박스 → 종전대로 · C9 모르는 하네스 이름 → 종전대로
//   C10 ★같은 하네스의 안쪽 실행(x-lively-nested — Claude 세션 안의 `claude -p`)이 머리글 세션을 가리킴 → 적용 안 함(세션 행을 안 읽는다)
//   C11 안쪽 실행이라도 다른 세션을 명시로 가리킴 → 종전대로
// 실행: npm run build && node dist/capabilities/nested-caller.test.js
import assert from "node:assert/strict";
import { foreignSessionCaller } from "./nested-caller.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

const BOX = "box-sangmin-yoon-370e8bc3";
const OTHER = "box-sangmin-yoon-27d1d2bf";
const stub = (harness: string | null) => { let calls = 0; const load = async (_id: string) => { calls++; return harness === null ? undefined : { harness }; }; return { load, calls: () => calls }; };

await t("C1 ★Claude 박스 안의 Codex 가 그 박스를 가리킴 → 적용 안 함 · 바깥·안쪽 이름을 말한다", async () => {
  const s = stub("claude");
  const r = await foreignSessionCaller(BOX, { agent: "codex", session: BOX }, s.load);
  assert.ok(r && r.note.includes("Codex") && r.note.includes("Claude Code"), JSON.stringify(r));
});
await t("C2 박스 하네스와 같은 AI(claude-code) → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "claude-code", session: BOX }, stub("claude").load), null);
});
await t("C3 다른 세션을 명시로 가리킴 → 종전대로 · 세션 행을 읽지 않는다", async () => {
  const s = stub("claude");
  assert.equal(await foreignSessionCaller(OTHER, { agent: "codex", session: BOX }, s.load), null);
  assert.equal(s.calls(), 0);
});
await t("C4 호출한 AI 를 모름(웹 REST) → 종전대로 · 세션 행을 읽지 않는다", async () => {
  const s = stub("claude");
  assert.equal(await foreignSessionCaller(BOX, { session: BOX }, s.load), null);
  assert.equal(await foreignSessionCaller(BOX, undefined, s.load), null);
  assert.equal(s.calls(), 0);
});
await t("C5 머리글 세션이 없음(세션 밖 호출) → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "codex" }, stub("claude").load), null);
});
await t("C6 세션 행을 못 읽음(던짐) → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "codex", session: BOX }, async () => { throw new Error("db down"); }), null);
});
await t("C7 세션 행이 없음 → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "codex", session: BOX }, stub(null).load), null);
});
await t("C8 셸 박스 → 종전대로(사람이 손으로 무엇이든 띄우는 자리)", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "codex", session: BOX }, stub("shell").load), null);
});
await t("C9 모르는 하네스 이름 → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(BOX, { agent: "gpt-cli", session: BOX }, stub("claude").load), null);
});

await t("C10 ★같은 하네스의 안쪽 실행(nested) → 적용 안 함 · 하네스를 비교하지 않는다(세션 행을 안 읽는다)", async () => {
  const s = stub("claude");
  const r = await foreignSessionCaller(BOX, { agent: "claude-code", session: BOX, nested: true }, s.load);
  assert.ok(r && /비대화 실행/.test(r.note), JSON.stringify(r));
  assert.equal(s.calls(), 0);
});
await t("C11 안쪽 실행이라도 다른 세션을 명시로 가리킴 → 종전대로", async () => {
  assert.equal(await foreignSessionCaller(OTHER, { agent: "claude-code", session: BOX, nested: true }, stub("claude").load), null);
});

console.log(`nested-caller tests passed (${pass})`);
