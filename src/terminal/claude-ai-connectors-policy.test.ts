// claude.ai 커넥터를 막나 — 판·대화 런타임이 같이 쓰는 판정 (#4213 T6 #4427 · codex 는 #6302). 게이트웨이 능력을 갈아 끼워 표를 돈다.
//
//  엣지 표 — B1 claude 아닌 하네스 → 안 막음(정책이 막음이어도) · B2 능력 없음(노드) → 안 막음 · B3 allowed → 안 막음
//   B4 blocked → 막음 · B5 unknown(못 읽음) → 막음(fail-closed) · B6 능력이 던짐 → 막음(fail-closed) · B7 빈 하네스 키 → 안 막음
import assert from "node:assert/strict";
import { registerGatewayCapabilities } from "../sessions/gateway-capabilities.js";
import { claudeAiConnectorsBlocked, memberAiConnectorsBlocked } from "./claude-ai-connectors-policy.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const policy = (v: "allowed" | "blocked" | "unknown" | Error | undefined): void => registerGatewayCapabilities({
  memberAiConnectorsPolicy: v === undefined ? undefined : async () => { if (v instanceof Error) throw v; return v; },
});

await t("B1 claude 가 아닌 하네스는 정책이 막음이어도 안 막는다", async () => {
  policy("blocked");
  for (const h of ["codex", "grok", "antigravity", "opencode", "shell"]) assert.equal(await claudeAiConnectorsBlocked(h), false, h);
});
await t("B2 능력이 없으면(노드 에이전트) 안 막는다 — 그 사람 컴퓨터의 Claude 는 안내문만", async () => {
  policy(undefined);
  assert.equal(await claudeAiConnectorsBlocked("claude"), false);
});
await t("B3 allowed → 안 막는다", async () => {
  policy("allowed");
  assert.equal(await claudeAiConnectorsBlocked("claude"), false);
});
await t("B4 blocked → 막는다", async () => {
  policy("blocked");
  assert.equal(await claudeAiConnectorsBlocked("claude"), true);
});
await t("B5 unknown(정책을 못 읽음) → 막는다(fail-closed)", async () => {
  policy("unknown");
  assert.equal(await claudeAiConnectorsBlocked("claude"), true);
});
await t("B6 능력이 던지면 → 막는다(fail-closed)", async () => {
  policy(new Error("pool timeout"));
  assert.equal(await claudeAiConnectorsBlocked("claude"), true);
});
await t("B7 빈 하네스 키는 claude 로 추측하지 않는다", async () => {
  policy("blocked");
  assert.equal(await claudeAiConnectorsBlocked(""), false);
});

// ── #6302 — 구성원 AI 계정 커넥터 판정(memberAiConnectorsBlocked) — 정책 칸은 두 제공자를 함께 다룬다(org/store/member-ai-connectors.ts).
//  엣지 표 — M1 codex blocked → 막음(ChatGPT 앱) · M2 codex allowed → 안 막음 · M3 codex unknown → 막음(fail-closed)
//   M4 codex 능력 없음(노드) → 안 막음(claude 와 같은 «자기 PC 는 안내문만») · M5 codex 능력이 던짐 → 막음
//   M6 끌 값이 없는 하네스(grok·antigravity·opencode·cursor·shell·빈 키) → 막음이어도 false
//   M7 claude 는 두 이름(claudeAiConnectorsBlocked · memberAiConnectorsBlocked)이 같은 답 — 대화 런타임과 판이 갈리지 않게
await t("M1 codex + blocked → 막는다(ChatGPT 에 연결한 앱을 싣지 않는다)", async () => {
  policy("blocked");
  assert.equal(await memberAiConnectorsBlocked("codex"), true);
});
await t("M2 codex + allowed → 안 막는다", async () => {
  policy("allowed");
  assert.equal(await memberAiConnectorsBlocked("codex"), false);
});
await t("M3 codex + unknown(정책을 못 읽음) → 막는다(fail-closed)", async () => {
  policy("unknown");
  assert.equal(await memberAiConnectorsBlocked("codex"), true);
});
await t("M4 codex + 능력 없음(노드 에이전트) → 안 막는다", async () => {
  policy(undefined);
  assert.equal(await memberAiConnectorsBlocked("codex"), false);
});
await t("M5 codex + 능력이 던짐 → 막는다(fail-closed)", async () => {
  policy(new Error("pool timeout"));
  assert.equal(await memberAiConnectorsBlocked("codex"), true);
});
await t("M6 끌 값이 없는 하네스는 막음이어도 false — 모르는 플래그를 붙여 판을 죽이지 않는다", async () => {
  policy("blocked");
  for (const h of ["grok", "antigravity", "opencode", "cursor", "shell", ""]) assert.equal(await memberAiConnectorsBlocked(h), false, h || "(빈 키)");
});
await t("M7 claude 는 두 이름이 같은 답이다(allowed · blocked · unknown · 능력 없음 · 던짐)", async () => {
  for (const v of ["allowed", "blocked", "unknown", undefined, new Error("x")] as const) {
    policy(v);
    assert.equal(await memberAiConnectorsBlocked("claude"), await claudeAiConnectorsBlocked("claude"), String(v));
  }
});

console.log(`\n${pass} passed`);
