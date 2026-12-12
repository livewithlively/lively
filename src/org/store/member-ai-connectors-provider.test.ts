// 구성원 AI 계정 커넥터 기록의 **제공자 축** (#5999 · 설계 #4930 §3) — 가짜 저장으로(실제 Postgres 없이).
//  Claude 줄의 SQL 판정(트랜잭션 · ON CONFLICT · 옛 관측 가드)은 member-ai-connectors.pg-test.mjs 가 실제 Postgres 로 본다. 여기는
//  «제공자가 둘일 때 서로의 줄을 건드리지 않나 · ChatGPT 목록이 줄로 서나» 만 본다. 그 판정은 두 가지에 달려 있다 —
//  ① 받은 목록을 어느 세는 법으로 세나(connectorsOfProvider) ② SQL 이 provider 로 좁히나. 가짜 저장은 ②를 **SQL 글자에서 읽는다**:
//  문장에 provider 조건이 있을 때만 제공자로 좁히므로, 조건을 빼면 다른 제공자의 줄이 실제로 내려가고 시험이 빨개진다.
//
//  엣지 표(사양 → 시나리오)
//   R1 chatgpt 로 Slack connected 를 적으면 줄이 선다(확인 줄 ok · connected 1)
//   R2 chatgpt 기록은 Claude 줄을 건드리지 않는다(상태 · 시각 그대로)        R3 Claude 의 «빈 전체 목록» 은 chatgpt 줄을 내리지 않는다
//   R4 확인 줄도 제공자마다 따로다(한쪽 실패가 다른 쪽 확인을 덮지 않는다)
//   R5 chatgpt 목록에서 빠진 앱 → removed · 상태가 바뀐 줄만 status_at 이 움직인다
//   R6 external-policy(목록 없음) → 앱 줄 그대로 · 확인 줄에 사유 · connected 수 유지
//   R7 probe-output(끝 표식 없음 · 답 빠짐) → removed 가 없다
//   R8 표 밖 기본 앱만 있는 확인 → 줄 0개 · 확인 줄 ok(실패가 아니다)
//   R9 제공자를 생략하면 claude 다 — 쓰기 · 읽기 모두(«claude.ai » 앞머리 규칙 그대로 · chatgpt 줄은 안 보인다)
//   R10 조회에 provider 를 주면 그 제공자 것만
//   W1 스위치 칸 NULL → 코드 기본값(지금 거짓)      W2 명시 참 → 켜짐      W3 명시 거짓 → 꺼짐      W4 행 없음 → 코드 기본값
//   W5 읽기 실패 → 꺼짐(던지지 않는다 · 코드 기본값이 참인 판에서도)
//   W6 (순수) 코드 기본값이 참인 판에서도 NULL → 참 · 명시 거짓 → 거짓(명시값이 앞선다)
import assert from "node:assert/strict";
import { itemsPool } from "../../db/client.js";
import {
  CHATGPT_COLLECT_DEFAULT, chatgptCollectEffective, chatgptCollectEnabled, listMemberAiConnectors, recordMemberAiConnectors,
} from "./member-ai-connectors.js";
import { parseCodexProbeOutput } from "../../terminal/member-ai-connector-probe-codex.js";

// ── 가짜 저장 — 이 모듈이 내는 문장만 안다(모르는 문장은 던진다 — 조용히 빈 답을 주면 시험이 거짓으로 초록이 된다) ──────────
type Line = { member_id: string; provider: string; app: string; status: string; origin: string; first_seen_at: Date; seen_at: Date; status_at: Date };
type Scan = { member_id: string; provider: string; scanned_at: Date; origin: string; ok: boolean; error: string | null; connected: number };
const lines: Line[] = [];
const scans: Scan[] = [];
let runtimeRow: Record<string, unknown> | null | Error = { collect_chatgpt_enabled: null };
/** 문장에 provider 조건이 있을 때만 제공자로 좁힌다(머리말 ②). */
const narrows = (sql: string, re: RegExp): boolean => re.test(sql);

async function fakeQuery(sqlIn: unknown, p: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  const done = (rows: Array<Record<string, unknown>> = []) => ({ rows, rowCount: rows.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return done();
  if (sql.startsWith("SELECT scanned_at FROM member_ai_connector_scan")) {
    const byProvider = narrows(sql, /provider=\$2/);
    return done(scans.filter((s) => s.member_id === p[0] && (!byProvider || s.provider === p[1])).map((s) => ({ scanned_at: s.scanned_at })));
  }
  if (sql.startsWith("INSERT INTO member_ai_connector_scan(")) {
    const [member_id, provider, scanned_at, origin, ok, error, connected] = p as [string, string, Date, string, boolean, string | null, number];
    const byProvider = narrows(sql, /ON CONFLICT \(tenant_id, member_id, provider\)/);
    const prev = scans.find((s) => s.member_id === member_id && (!byProvider || s.provider === provider));
    if (!prev) scans.push({ member_id, provider, scanned_at, origin, ok, error, connected });
    else Object.assign(prev, { scanned_at, origin, ok, error, connected: ok ? connected : prev.connected });
    return done();
  }
  if (sql.startsWith("INSERT INTO member_ai_connector(")) {
    const [member_id, provider, app, status, origin, at] = p as [string, string, string, string, string, Date];
    const byProvider = narrows(sql, /ON CONFLICT \(tenant_id, member_id, provider, app\)/);
    const prev = lines.find((l) => l.member_id === member_id && l.app === app && (!byProvider || l.provider === provider));
    if (!prev) lines.push({ member_id, provider, app, status, origin, first_seen_at: at, seen_at: at, status_at: at });
    else Object.assign(prev, { status, origin, seen_at: at, status_at: prev.status === status ? prev.status_at : at });
    return done();
  }
  if (sql.startsWith("UPDATE member_ai_connector SET status='removed'")) {
    const [member_id, provider, origin, at, keep] = p as [string, string, string, Date, string[]];
    const byProvider = narrows(sql, /member_id=\$1 AND provider=\$2/);
    for (const l of lines) {
      if (l.member_id !== member_id || (byProvider && l.provider !== provider) || l.status === "removed" || keep.includes(l.app)) continue;
      Object.assign(l, { status: "removed", origin, status_at: at });
    }
    return done();
  }
  if (sql.startsWith("SELECT s.member_id")) {
    const byProvider = narrows(sql, /s\.provider=\$1/);
    return done(scans.filter((s) => (!byProvider || s.provider === p[0]) && (p[1] == null || s.member_id === p[1]))
      .sort((a, b) => a.member_id.localeCompare(b.member_id)).map((s) => ({ ...s })));
  }
  if (sql.startsWith("SELECT c.member_id")) {
    const byProvider = narrows(sql, /c\.provider=\$1/);
    return done(lines.filter((l) => (!byProvider || l.provider === p[0]) && (p[1] == null || l.member_id === p[1])
      && (p[2] == null || l.app.toLowerCase() === String(p[2]).toLowerCase()) && (p[3] === true || l.status !== "removed"))
      .sort((a, b) => a.member_id.localeCompare(b.member_id) || a.app.localeCompare(b.app)).map((l) => ({ ...l })));
  }
  if (sql === "SELECT collect_chatgpt_enabled FROM org_runtime_config WHERE id=1") {
    if (runtimeRow instanceof Error) throw runtimeRow;
    return done(runtimeRow ? [runtimeRow] : []);
  }
  throw new Error(`가짜 저장이 모르는 문장: ${sql.slice(0, 120)}`);
}
(itemsPool as unknown as { query: unknown }).query = fakeQuery;
(itemsPool as unknown as { connect: unknown }).connect = async () => ({ query: fakeQuery, release: () => undefined });

let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
//  지난 시각이어야 한다 — 저장은 앞날 관측 시각을 지금으로 당긴다(pg-test R16).
const at = (min: number): Date => new Date(Date.UTC(2026, 9, 16, 0, min, 0));
const S = (name: string, status: string) => ({ name, status });
const byApp = (v: { connectors: Array<{ app: string; status: string; status_at: string; seen_at: string }> } | undefined) =>
  Object.fromEntries((v?.connectors ?? []).map((c) => [c.app, c]));
const one = async (memberId: string, provider?: "claude" | "chatgpt") => (await listMemberAiConnectors({ memberId, provider, includeRemoved: true }))[0];

// ── codex 확인 출력 픽스처(0.172.0 실측 모양 · 가짜 값) — 해석기에서 저장까지 한 줄로 잇는다 ───────────────────────
const SLACK = "asdk_app_69a1d78e929881919bba0dbda1f6436d", NOTION = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";
const DEFAULTS = ["connector_20205bf7d4e99a89d7154bb849718324", "connector_openai_chatgpt_pets", "connector_openai_hotline"].map((id) => ({ id, runtimeName: id, enabled: true, callable: true }));
const ACC = JSON.stringify({ id: 2, result: { account: { type: "chatgpt", email: null, planType: "edu", workspaceName: null }, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } });
const REQ = JSON.stringify({ id: 3, result: { supportsIndependentSpeedModes: true, requirements: { featureRequirements: { chronicle: false } } } });
const probeOut = (apps: unknown[] | null, o: { exit?: boolean; featureApps?: boolean } = {}): string => [
  "@@codex",
  o.featureApps === false ? JSON.stringify({ id: 3, result: { requirements: { featureRequirements: { apps: false } } } }) : REQ,
  ...(apps === null ? [] : [JSON.stringify({ id: 4, result: { apps } })]),
  ACC,
  ...(o.exit === false ? [] : ["@@exit 0"]),
].join("\n");
const recordProbe = async (memberId: string, minute: number, out: string) => {
  const parsed = parseCodexProbeOutput(out);
  return recordMemberAiConnectors({ memberId, provider: "chatgpt", origin: "probe", at: at(minute), servers: parsed.servers, error: parsed.error });
};

await t("R1 chatgpt 로 Slack connected 를 적으면 줄이 선다", async () => {
  const v = await recordMemberAiConnectors({ memberId: "m1", provider: "chatgpt", origin: "probe", at: at(1), servers: [S("Slack", "connected")] });
  assert.equal(v.provider, "chatgpt");
  assert.deepEqual(v.connectors.map((c) => [c.app, c.status]), [["Slack", "connected"]]);
  assert.deepEqual([v.scan?.ok, v.scan?.error, v.scan?.connected], [true, null, 1]);
  assert.deepEqual(lines.map((l) => [l.member_id, l.provider, l.app, l.status]), [["m1", "chatgpt", "Slack", "connected"]]);
});

await t("R2 chatgpt 기록은 Claude 줄을 건드리지 않는다 — 상태도 시각도 그대로", async () => {
  await recordMemberAiConnectors({ memberId: "m2", origin: "probe", at: at(1), servers: [S("claude.ai Slack", "connected"), S("claude.ai Notion", "needs-auth"), S("lively", "connected")] });
  const before = byApp(await one("m2", "claude"));
  await recordMemberAiConnectors({ memberId: "m2", provider: "chatgpt", origin: "probe", at: at(2), servers: [S("Slack", "unknown")] });
  const claude = await one("m2", "claude"), chatgpt = await one("m2", "chatgpt");
  assert.deepEqual(byApp(claude), before, "Claude 줄이 바뀌었다");
  assert.deepEqual(claude.connectors.map((c) => [c.app, c.status]), [["Notion", "needs-auth"], ["Slack", "connected"]]);
  assert.deepEqual(chatgpt.connectors.map((c) => [c.app, c.status]), [["Slack", "unknown"]]);
});

await t("R3 Claude 의 «빈 전체 목록» 은 chatgpt 줄을 내리지 않는다(반대 방향)", async () => {
  await recordMemberAiConnectors({ memberId: "m2", origin: "probe", at: at(3), servers: [] });
  assert.deepEqual((await one("m2", "claude")).connectors.map((c) => [c.app, c.status]), [["Notion", "removed"], ["Slack", "removed"]]);
  const chatgpt = await one("m2", "chatgpt");
  assert.deepEqual(chatgpt.connectors.map((c) => [c.app, c.status]), [["Slack", "unknown"]]);
  assert.equal(chatgpt.connectors[0].status_at, at(2).toISOString(), "chatgpt 줄의 시각이 움직였다");
});

await t("R4 확인 줄도 제공자마다 따로다 — 한쪽의 실패가 다른 쪽 확인을 덮지 않는다", async () => {
  await recordMemberAiConnectors({ memberId: "m2", provider: "chatgpt", origin: "probe", at: at(4), servers: null, error: "not-logged-in" });
  const claude = await one("m2", "claude"), chatgpt = await one("m2", "chatgpt");
  assert.deepEqual([claude.scan?.ok, claude.scan?.error, claude.scan?.scanned_at], [true, null, at(3).toISOString()]);
  assert.deepEqual([chatgpt.scan?.ok, chatgpt.scan?.error, chatgpt.scan?.scanned_at], [false, "not-logged-in", at(4).toISOString()]);
  assert.equal(scans.filter((s) => s.member_id === "m2").length, 2);
});

await t("R5 chatgpt 목록에서 빠진 앱은 removed · 상태가 바뀐 줄만 status_at 이 움직인다", async () => {
  await recordProbe("m3", 1, probeOut([...DEFAULTS, { id: SLACK, enabled: true, callable: true }, { id: NOTION, enabled: true, callable: true }]));
  const v = await recordProbe("m3", 2, probeOut([...DEFAULTS, { id: SLACK, enabled: true, callable: true }]));
  const a = byApp(v);
  assert.deepEqual([a.Slack.status, a.Slack.status_at, a.Slack.seen_at], ["connected", at(1).toISOString(), at(2).toISOString()]);
  assert.deepEqual([a.Notion.status, a.Notion.status_at, a.Notion.seen_at], ["removed", at(2).toISOString(), at(1).toISOString()]);
  //  켜져 있는데 부를 수 없게 되면 unknown — 줄은 남고 상태만 바뀐다.
  const w = byApp(await recordProbe("m3", 3, probeOut([...DEFAULTS, { id: SLACK, enabled: true, callable: false }])));
  assert.deepEqual([w.Slack.status, w.Slack.status_at], ["unknown", at(3).toISOString()]);
});

await t("R6 external-policy 면 앱 줄은 그대로 · 확인 줄에 사유 — 전부 꺼짐 · 요구사항 apps=false 둘 다", async () => {
  await recordProbe("m4", 1, probeOut([...DEFAULTS, { id: SLACK, enabled: true, callable: true }]));
  const allOff = [...DEFAULTS, { id: SLACK }].map((x) => ({ ...x, enabled: false, callable: false }));
  for (const [minute, out] of [[2, probeOut(allOff)], [3, probeOut([...DEFAULTS, { id: SLACK, enabled: true, callable: true }], { featureApps: false })]] as const) {
    const v = await recordProbe("m4", minute, out);
    assert.deepEqual([v.scan?.ok, v.scan?.error, v.scan?.connected], [false, "external-policy", 1], `${minute}분`);
    assert.deepEqual(v.connectors.map((c) => [c.app, c.status, c.status_at]), [["Slack", "connected", at(1).toISOString()]], `${minute}분`);
  }
});

await t("R7 probe-output(끝 표식 없음 · 답 빠짐)이면 removed 가 없다", async () => {
  await recordProbe("m5", 1, probeOut([{ id: SLACK, enabled: true, callable: true }, { id: NOTION, enabled: true, callable: true }]));
  //  잘린 출력 — Notion 줄이 안 온 목록을 «전부» 로 읽으면 Notion 이 removed 가 된다.
  for (const [minute, out] of [[2, probeOut([{ id: SLACK, enabled: true, callable: true }], { exit: false })], [3, probeOut(null)]] as const) {
    const v = await recordProbe("m5", minute, out);
    assert.deepEqual([v.scan?.ok, v.scan?.error], [false, "probe-output"], `${minute}분`);
    assert.deepEqual(v.connectors.map((c) => [c.app, c.status]), [["Notion", "connected"], ["Slack", "connected"]], `${minute}분`);
  }
});

await t("R8 표 밖 기본 앱만 있는 확인은 줄 0개 · 확인 줄은 ok 다", async () => {
  const v = await recordProbe("m6", 1, probeOut(DEFAULTS));
  assert.deepEqual(v.connectors, []);
  assert.deepEqual([v.scan?.ok, v.scan?.error, v.scan?.connected], [true, null, 0]);
  assert.equal(lines.filter((l) => l.member_id === "m6").length, 0);
});

await t("R9 제공자를 생략하면 claude 다 — 쓰기도 읽기도", async () => {
  const v = await recordMemberAiConnectors({ memberId: "m7", origin: "probe", at: at(1), servers: [S("claude.ai Slack", "connected"), S("Slack", "connected"), S("lively", "connected")] });
  assert.equal(v.provider, "claude");
  assert.deepEqual(v.connectors.map((c) => c.app), ["Slack"], "«claude.ai » 앞머리가 붙은 것만");
  assert.deepEqual(lines.filter((l) => l.member_id === "m7").map((l) => l.provider), ["claude"]);
  await recordMemberAiConnectors({ memberId: "m7", provider: "chatgpt", origin: "probe", at: at(2), servers: [S("Notion", "connected")] });
  const [dflt] = await listMemberAiConnectors({ memberId: "m7" });
  assert.equal(dflt.provider, "claude");
  assert.deepEqual(dflt.connectors.map((c) => c.app), ["Slack"], "생략한 조회에 chatgpt 줄이 섞였다");
});

await t("R10 조회에 provider 를 주면 그 제공자 것만", async () => {
  const [v] = await listMemberAiConnectors({ memberId: "m7", provider: "chatgpt" });
  assert.equal(v.provider, "chatgpt");
  assert.deepEqual(v.connectors.map((c) => c.app), ["Notion"]);
  assert.deepEqual((await listMemberAiConnectors({ provider: "chatgpt", app: "slack" })).map((x) => x.member_id).sort(), ["m1", "m2", "m3", "m4", "m5"]);
});

await t("W1 스위치 칸이 NULL 이면 코드 기본값이다(지금 거짓)", async () => {
  runtimeRow = { collect_chatgpt_enabled: null };
  assert.equal(CHATGPT_COLLECT_DEFAULT, false);
  assert.equal(await chatgptCollectEnabled(), false);
});
await t("W2 명시 참이면 켜짐", async () => {
  runtimeRow = { collect_chatgpt_enabled: true };
  assert.equal(await chatgptCollectEnabled(), true);
});
await t("W3 명시 거짓이면 꺼짐", async () => {
  runtimeRow = { collect_chatgpt_enabled: false };
  assert.equal(await chatgptCollectEnabled(), false);
});
await t("W4 행이 없으면 코드 기본값이다", async () => {
  runtimeRow = null;
  assert.equal(await chatgptCollectEnabled(), CHATGPT_COLLECT_DEFAULT);
});
await t("W5 읽지 못하면 꺼짐 — 던지지 않고, 코드 기본값이 참인 판에서도 꺼짐이다(fail-closed)", async () => {
  runtimeRow = new Error("connection refused");
  assert.equal(await chatgptCollectEnabled(), false);
  assert.equal(await chatgptCollectEnabled({ codeDefault: true }), false);
  //  같은 판에서 읽히기만 하면 NULL 은 참 · 명시 거짓은 거짓이다(읽기 실패만 꺼짐으로 접는다).
  runtimeRow = { collect_chatgpt_enabled: null };
  assert.equal(await chatgptCollectEnabled({ codeDefault: true }), true);
  runtimeRow = { collect_chatgpt_enabled: false };
  assert.equal(await chatgptCollectEnabled({ codeDefault: true }), false);
});
await t("W6 코드 기본값이 참인 판에서도 — NULL 은 참 · 명시 거짓은 거짓(명시값이 앞선다)", async () => {
  assert.equal(chatgptCollectEffective(null, true), true);
  assert.equal(chatgptCollectEffective(undefined, true), true);
  assert.equal(chatgptCollectEffective(false, true), false);
  assert.equal(chatgptCollectEffective(true, false), true);
  //  참·거짓이 아닌 값(글자 «true» 등)은 명시값이 아니다.
  assert.equal(chatgptCollectEffective("true", false), false);
  assert.equal(chatgptCollectEffective(0, true), true);
});

console.log(`\n${pass} passed`);
