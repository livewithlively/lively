// 구성원 AI 계정 커넥터 확인의 **배선과 표면** (#5999 · 설계 #4930 §3) — 제공자 인자가 «어느 자리에서 어느 스크립트를 돌리고 어느 줄에
//  적나» 를 가르는지, 가짜 자리(run) · 가짜 저장으로 본다. 실제 Postgres · 실제 codex · 실제 세션 컨테이너에 붙지 않는다.
//  스크립트 문자열과 그 출력의 해석은 member-ai-connector-probe.test.ts(Claude) · member-ai-connector-probe-codex.test.ts(ChatGPT)가,
//  저장의 제공자 축은 org/store/member-ai-connectors-provider.test.ts 가 본다. 여기는 그 셋을 **잇는 자리**만 본다.
//
//  가짜 저장은 이 모듈들이 내는 문장만 안다(모르는 문장은 던진다) · 문장에 provider 조건이 있을 때만 제공자로 좁힌다 — 조건이나
//  인자를 빠뜨리면 다른 제공자의 줄이 실제로 섞이고 시험이 빨개진다. 낸 문장을 전부 적어 «기록을 건드리지 않았다» 를 센다.
//
//  엣지 표(사양 → 시나리오)
//   W1 제공자 생략 · claude → 자리 ac-claude · Claude 스크립트 그대로 · Claude 줄에 적힌다 · 건강 되살림은 connected 앱만
//      (전용 홈이 없어도 잰다 — 종전 동작)                W1b 전용 홈이 있으면 그 홈으로
//   W2 chatgpt + 스위치 꺼짐(NULL · 명시 거짓 · 못 읽음) → switch-off · 자리도 홈 판정도 안 부른다 · 쓰는 문장 0 · 정책이 꺼져 있어도 switch-off
//   W3 chatgpt + 켜짐 + 공유 홈(null · 판정이 던짐) → shared-home · 자리를 안 띄운다 · 쓰는 문장 0 · 다음 호출을 «최근» 으로 막지 않는다
//   W4 chatgpt + 켜짐 + 전용 홈 → 자리 ac-codex · codex 스크립트가 그 홈으로 · chatgpt 줄에 적힌다(표 밖 기본 앱은 없다) · Claude 줄은 그대로
//   W4b chatgpt + 켜짐 + 정책 꺼짐 → policy-off(두 제공자가 같은 정책 칸을 쓴다)
//   W5 Claude 확인 직후의 chatgpt 확인은 «최근» 으로 막히지 않는다 · 반대도 · 같은 제공자의 연속 호출은 막힌다(제공자마다)
//   W5b 겹친 요청 — 같은 제공자는 한 번만 돈다 · 다른 제공자는 저마다 돌고 **자기 제공자의 기록**을 받는다
//   W6 chatgpt 해석이 오류 사유(not-logged-in · probe-output)면 줄을 지우지 않고 확인 줄에 사유만 남는다
//   W6b chatgpt 줄이 있던 사람의 확인이 업무 앱 0개 → 첫 번째는 미확정(줄 그대로) · 두 번째에 removed
//      («원래 있던 것» 으로 chatgpt 기록을 넘겨야 선다 — Claude 기록을 넘기면 보호가 꺼져 첫 번째에 바로 내려간다)
//   W6c 자리가 던지면(용량 · 시간 초과) chatgpt 확인 줄에 사유 · Claude 확인 줄은 그대로
//   W7 chatgpt 확인은 chatgpt 칸만 푼다(#6533) — 로그인 전체 칸과 connected 앱 칸 · Claude 칸은 건드리지 않는다 · 목록을 못 읽었으면 아무 칸도 풀지 않는다
//   S1 (표면) provider 에 모르는 값 → 400 — 판정 함수 · REST 두 마운트(쿼리 · 본문) · MCP 스키마
//   S2 (표면) 생략 = claude — REST 입력에 provider 칸이 없고(종전 입력과 같다) · 보기 응답의 칸은 policy · members 둘뿐 · 기록은 Claude 것
//   S3 (표면) 보기 provider=chatgpt — 스위치 꺼짐이면 members 가 비고 skipped:'switch-off' · 켜지면 chatgpt 줄만
//   S4 (표면) 새로 확인 provider=chatgpt + 스위치 꺼짐 → skipped:'switch-off' · record.provider=chatgpt · 생략이면 record.provider=claude
//   C1 (스크립트) 첫 대기(initialize 뒤의 틈)를 인자로 바꿀 수 있다 · 기본은 1초(종전 문자열 그대로)
import assert from "node:assert/strict";
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { listMemberAiConnectors, recordMemberAiConnectors, type AiConnectorProvider } from "../org/store/member-ai-connectors.js";
import { loginHomeOf } from "./ai-login-run.js";
import { _resetProbeStateForTest, PROBE_SEAT_KEY, probeMemberAiConnectors, probeScript, UNCONFIRMED_EMPTY } from "./member-ai-connector-probe.js";
import { CODEX_PROBE_INIT_WAIT_S, CODEX_PROBE_SEAT_KEY, CODEX_PROBE_WAIT_S, codexProbeScript } from "./member-ai-connector-probe-codex.js";
import { aiConnectorProviderOf, memberAiConnectorCapabilities } from "../capabilities/member-ai-connectors.js";
import { restMounts } from "../capabilities/index.js";
import type { RestMount } from "../capabilities/types.js";

// ── 가짜 저장 ────────────────────────────────────────────────────────────────
type Line = { member_id: string; provider: string; app: string; status: string; origin: string; first_seen_at: Date; seen_at: Date; status_at: Date };
type Scan = { member_id: string; provider: string; scanned_at: Date; origin: string; ok: boolean; error: string | null; connected: number };
const lines: Line[] = [];
const scans: Scan[] = [];
/** org_runtime_config 한 줄 — Error 면 읽기가 던진다. */
let runtimeRow: Record<string, unknown> | Error = { allow_member_ai_connectors: true, collect_chatgpt_enabled: null };
/** 낸 문장의 첫 낱말들(쓰기를 세려고). */
const sqlLog: string[] = [];
const narrows = (sql: string, re: RegExp): boolean => re.test(sql);

async function fakeQuery(sqlIn: unknown, p: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  sqlLog.push(sql);
  const done = (rows: Array<Record<string, unknown>> = []) => ({ rows, rowCount: rows.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return done();
  if (sql.startsWith("SELECT scanned_at FROM member_ai_connector_scan")) {
    const byProvider = narrows(sql, /provider=\$2/);
    return done(scans.filter((s) => s.member_id === p[0] && (!byProvider || s.provider === p[1])).map((s) => ({ scanned_at: s.scanned_at })));
  }
  if (sql.startsWith("INSERT INTO member_ai_connector_scan(")) {
    const [member_id, provider, scanned_at, origin, ok, error, connected] = p as [string, string, Date, string, boolean, string | null, number];
    const prev = scans.find((s) => s.member_id === member_id && s.provider === provider);
    if (!prev) scans.push({ member_id, provider, scanned_at, origin, ok, error, connected });
    else Object.assign(prev, { scanned_at, origin, ok, error, connected: ok ? connected : prev.connected });
    return done();
  }
  if (sql.startsWith("INSERT INTO member_ai_connector(")) {
    const [member_id, provider, app, status, origin, at] = p as [string, string, string, string, string, Date];
    const prev = lines.find((l) => l.member_id === member_id && l.app === app && l.provider === provider);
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
  if (sql === "SELECT collect_chatgpt_enabled FROM org_runtime_config WHERE id=1" || sql === "SELECT allow_member_ai_connectors FROM org_runtime_config WHERE id=1") {
    if (runtimeRow instanceof Error) throw runtimeRow;
    return done([runtimeRow]);
  }
  throw new Error(`가짜 저장이 모르는 문장: ${sql.slice(0, 120)}`);
}
(itemsPool as unknown as { query: unknown }).query = fakeQuery;
(itemsPool as unknown as { connect: unknown }).connect = async () => ({ query: fakeQuery, release: () => undefined });

/** 그 사이에 낸 «쓰는» 문장 — 트랜잭션 시작도 쓰기로 센다(기록 함수에 들어갔다는 뜻이다). */
const writesSince = (from: number): string[] => sqlLog.slice(from).filter((s) => /^(BEGIN|INSERT|UPDATE|DELETE)\b/.test(s));
const SWITCH_ON = { allow_member_ai_connectors: true, collect_chatgpt_enabled: true };
const SWITCH_NULL = { allow_member_ai_connectors: true, collect_chatgpt_enabled: null };

let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => {
  _resetProbeStateForTest();
  runtimeRow = SWITCH_NULL;
  await fn();
  pass++;
  console.log(`ok  ${name}`);
};

const user = (id: string): LivelyUser => ({ userId: id, email: "", scopes: [], projects: [] });
const one = async (memberId: string, provider: AiConnectorProvider) => (await listMemberAiConnectors({ memberId, provider, includeRemoved: true }))[0];
const apps = (v: { connectors: Array<{ app: string; status: string }> } | undefined): Array<[string, string]> => (v?.connectors ?? []).map((c) => [c.app, c.status]);
/** 줄의 전부(시각까지) — «그대로다» 를 글자로 견준다. */
const snapshot = (memberId: string, provider: string): string => JSON.stringify({
  lines: lines.filter((l) => l.member_id === memberId && l.provider === provider), scans: scans.filter((s) => s.member_id === memberId && s.provider === provider),
});

// ── 자리 출력 픽스처(가짜 값) ─────────────────────────────────────────────────
const CLAUDE_OUT = '@@auth\n{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.invalid"}\n\n@@list\n'
  + "claude.ai Slack: https://p.example.invalid - ✔ Connected\nclaude.ai Google Drive: https://p.example.invalid - ! Needs authentication\n"
  + "lively: /bin/lively mcp - ✔ Connected\n@@exit 0\n";
const SLACK = "asdk_app_69a1d78e929881919bba0dbda1f6436d", NOTION = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";
const DEFAULT_APP = { id: "connector_openai_hotline", runtimeName: "Hotline", enabled: true, callable: true };
const ACC = JSON.stringify({ id: 2, result: { account: { type: "chatgpt", email: null, planType: "edu", workspaceName: null }, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } });
const ACC_NONE = JSON.stringify({ id: 2, result: { account: null, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } });
const REQ = JSON.stringify({ id: 3, result: { requirements: { featureRequirements: { chronicle: false } } } });
const codexOut = (list: unknown[], o: { account?: string; exit?: boolean } = {}): string =>
  ["@@codex", REQ, JSON.stringify({ id: 4, result: { apps: list } }), o.account ?? ACC, ...(o.exit === false ? [] : ["@@exit 0"])].join("\n");
const work = (id: string, callable = true) => ({ id, runtimeName: "x", enabled: true, callable });
const CODEX_SLACK = codexOut([work(SLACK), DEFAULT_APP]);

type Call = { osUser: string | null; script: string; seat: string };
/** 가짜 자리 — 무엇이 넘어왔나 적고, 제공자에 맞는 출력을 준다(자리 이름으로 가른다). */
const seatOf = (calls: Call[], out: { claude?: string; chatgpt?: string } = {}) =>
  async (_u: LivelyUser, osUser: string | null, script: string, seat: string): Promise<string> => {
    calls.push({ osUser, script, seat });
    return seat === CODEX_PROBE_SEAT_KEY ? (out.chatgpt ?? CODEX_SLACK) : (out.claude ?? CLAUDE_OUT);
  };
const HOME_USER = "box_kim";
const dedicated = async (): Promise<string | null> => HOME_USER;
const shared = async (): Promise<string | null> => null;

await t("W1 제공자를 생략하거나 claude 면 종전 그대로다 — 자리 ac-claude · Claude 스크립트 · Claude 줄 · 건강 되살림은 connected 앱만", async () => {
  for (const [who, provider] of [["w1a", undefined], ["w1b", "claude"]] as const) {
    const calls: Call[] = [], marked: string[] = [];
    const r = await probeMemberAiConnectors(user(who), {
      ...(provider ? { provider } : {}), run: seatOf(calls), resolveOsUser: shared, markHealthy: async (m, c) => { marked.push(`${m}:${c}`); },
    });
    assert.deepEqual([r.probed, r.skipped, r.record.provider], [true, null, "claude"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].seat, PROBE_SEAT_KEY, "Claude 확인 자리가 아니다");
    assert.equal(calls[0].seat, "ac-claude");
    //  전용 홈이 없어도(공유 홈) 잰다 — 이 판이 Claude 쪽을 막지 않는다. 스크립트는 종전 함수가 낸 글자 그대로다.
    assert.equal(calls[0].osUser, null);
    assert.equal(calls[0].script, probeScript(loginHomeOf(null)), "Claude 스크립트가 종전과 다르다");
    assert.deepEqual(apps(r.record), [["Google Drive", "needs-auth"], ["Slack", "connected"]]);
    assert.deepEqual(apps(await one(who, "claude")), [["Google Drive", "needs-auth"], ["Slack", "connected"]]);
    assert.equal(await one(who, "chatgpt"), undefined, "chatgpt 쪽에 무언가 적혔다");
    assert.deepEqual(marked, [`${who}:Slack`]);
    assert.ok(!JSON.stringify(r.record).includes("someone@example.invalid"));
  }
});

await t("W1b claude — 전용 홈이 있으면 그 홈으로 돈다(종전 동작)", async () => {
  const calls: Call[] = [];
  await probeMemberAiConnectors(user("w1c"), { run: seatOf(calls), resolveOsUser: dedicated, markHealthy: async () => undefined });
  assert.deepEqual([calls[0].osUser, calls[0].script], [HOME_USER, probeScript(loginHomeOf(HOME_USER))]);
});

await t("W2 chatgpt + 스위치 꺼짐 → switch-off — 자리도 홈 판정도 부르지 않고 쓰는 문장이 0이다", async () => {
  await recordMemberAiConnectors({ memberId: "w2", origin: "probe", servers: [{ name: "claude.ai Slack", status: "connected" }] });
  const claudeBefore = snapshot("w2", "claude");
  const rows: Array<[string, Record<string, unknown> | Error]> = [
    ["칸이 NULL(코드 기본값 = 꺼짐)", SWITCH_NULL],
    ["명시 거짓", { allow_member_ai_connectors: true, collect_chatgpt_enabled: false }],
    ["정책까지 꺼져 있어도 switch-off 다(스위치를 먼저 본다)", { allow_member_ai_connectors: false, collect_chatgpt_enabled: null }],
  ];
  for (const [label, row] of rows) {
    _resetProbeStateForTest();
    runtimeRow = row;
    const calls: Call[] = [];
    let resolved = 0;
    const from = sqlLog.length;
    const r = await probeMemberAiConnectors(user("w2"), {
      provider: "chatgpt", run: seatOf(calls), resolveOsUser: async () => { resolved++; return HOME_USER; },
      markHealthy: async () => { throw new Error("건강을 건드렸다"); },
    });
    assert.deepEqual([r.probed, r.skipped], [false, "switch-off"], label);
    assert.equal(calls.length, 0, `${label} — 자리를 띄웠다`);
    assert.equal(resolved, 0, `${label} — 홈 판정까지 갔다`);
    assert.deepEqual(writesSince(from), [], `${label} — 기록을 건드렸다`);
    //  돌려주는 기록은 chatgpt 것(빈 기록)이다 — Claude 기록을 chatgpt 답으로 주지 않는다.
    assert.deepEqual([r.record.provider, r.record.scan, r.record.connectors], ["chatgpt", null, []], label);
  }
  assert.equal(snapshot("w2", "chatgpt"), JSON.stringify({ lines: [], scans: [] }));
  assert.equal(snapshot("w2", "claude"), claudeBefore);
});

await t("W2b chatgpt + 스위치를 못 읽음 → switch-off(꺼짐으로 본다 · 던지지 않는다)", async () => {
  runtimeRow = new Error("db down");
  const calls: Call[] = [];
  const from = sqlLog.length;
  //  스위치 칸만 못 읽는다(기록 표 읽기는 된다) — 읽기 실패를 «켜짐» 으로 접으면 자리가 뜬다.
  const r = await probeMemberAiConnectors(user("w2x"), { provider: "chatgpt", run: seatOf(calls), resolveOsUser: dedicated });
  assert.deepEqual([r.probed, r.skipped, calls.length, writesSince(from).length], [false, "switch-off", 0, 0]);
});

await t("W3 chatgpt + 켜짐 + 공유 홈 → shared-home — 자리를 띄우지 않고 쓰는 문장이 0이다", async () => {
  runtimeRow = SWITCH_ON;
  for (const [label, resolveOsUser] of [
    ["전용 홈이 없다(null)", shared],
    ["홈 판정이 던졌다 — 전용 홈이 아닌 것으로 본다", async (): Promise<string | null> => { throw new Error("id: no such user"); }],
  ] as const) {
    _resetProbeStateForTest();
    const calls: Call[] = [];
    const from = sqlLog.length;
    const r = await probeMemberAiConnectors(user("w3"), { provider: "chatgpt", run: seatOf(calls), resolveOsUser });
    assert.deepEqual([r.probed, r.skipped, r.record.provider], [false, "shared-home", "chatgpt"], label);
    assert.equal(calls.length, 0, `${label} — 공유 홈의 codex 를 쟀다`);
    assert.deepEqual(writesSince(from), [], `${label} — 기록을 건드렸다`);
  }
  //  건너뛴 호출은 «방금 쟀다» 가 아니다 — 전용 홈이 생긴 바로 다음 호출은 잰다.
  const calls: Call[] = [];
  const r = await probeMemberAiConnectors(user("w3"), { provider: "chatgpt", run: seatOf(calls), resolveOsUser: dedicated });
  assert.deepEqual([r.probed, r.skipped, calls.length], [true, null, 1]);
});

await t("W4 chatgpt + 켜짐 + 전용 홈 → 자리 ac-codex 에서 codex 스크립트가 그 홈으로 돌고 chatgpt 줄에 적힌다 · Claude 줄은 그대로", async () => {
  runtimeRow = SWITCH_ON;
  await recordMemberAiConnectors({ memberId: "w4", origin: "probe", servers: [{ name: "claude.ai Slack", status: "needs-auth" }, { name: "claude.ai Notion", status: "connected" }] });
  const claudeBefore = snapshot("w4", "claude");
  const calls: Call[] = [];
  const r = await probeMemberAiConnectors(user("w4"), { provider: "chatgpt", run: seatOf(calls), resolveOsUser: dedicated });
  assert.deepEqual([r.probed, r.skipped, r.record.provider], [true, null, "chatgpt"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].seat, CODEX_PROBE_SEAT_KEY, "ChatGPT 확인 자리가 아니다");
  assert.equal(calls[0].seat, "ac-codex");
  assert.equal(calls[0].osUser, HOME_USER);
  assert.equal(calls[0].script, codexProbeScript(loginHomeOf(HOME_USER)), "codex 스크립트가 그 사람 홈의 것이 아니다");
  assert.ok(calls[0].script.includes(`export HOME='${loginHomeOf(HOME_USER)}'`) && calls[0].script.includes("codex ") && !calls[0].script.includes("claude "));
  //  표 밖 기본 앱(Hotline)은 줄이 되지 않는다 — 해석기가 업무 앱 표를 지난 목록만 낸다.
  assert.deepEqual(apps(r.record), [["Slack", "connected"]]);
  assert.deepEqual([r.record.scan?.ok, r.record.scan?.error, r.record.scan?.connected, r.record.scan?.origin], [true, null, 1, "probe"]);
  assert.deepEqual(apps(await one("w4", "chatgpt")), [["Slack", "connected"]]);
  assert.equal(snapshot("w4", "claude"), claudeBefore, "Claude 줄이 바뀌었다");
});

await t("W4b chatgpt + 켜짐 + 정책 꺼짐 → policy-off(두 제공자가 같은 정책 칸을 쓴다) · 자리를 띄우지 않는다", async () => {
  runtimeRow = { allow_member_ai_connectors: false, collect_chatgpt_enabled: true };
  const calls: Call[] = [];
  const from = sqlLog.length;
  const r = await probeMemberAiConnectors(user("w4b"), { provider: "chatgpt", run: seatOf(calls), resolveOsUser: dedicated });
  assert.deepEqual([r.probed, r.skipped, r.record.provider, calls.length, writesSince(from).length], [false, "policy-off", "chatgpt", 0, 0]);
});

await t("W5 Claude 확인 직후의 chatgpt 확인은 «최근» 으로 막히지 않는다 · 반대도 · 같은 제공자의 연속 호출은 막힌다", async () => {
  runtimeRow = SWITCH_ON;
  const clock = 5_000_000;
  for (const [who, first, second] of [["w5a", "claude", "chatgpt"], ["w5b", "chatgpt", "claude"]] as const) {
    _resetProbeStateForTest();
    const calls: Call[] = [];
    const deps = { run: seatOf(calls), resolveOsUser: dedicated, now: () => clock, markHealthy: async () => undefined };
    const a = await probeMemberAiConnectors(user(who), { ...deps, provider: first });
    const b = await probeMemberAiConnectors(user(who), { ...deps, provider: second });
    assert.deepEqual([a.probed, a.skipped, a.record.provider], [true, null, first], `${first} 먼저`);
    assert.deepEqual([b.probed, b.skipped, b.record.provider], [true, null, second], `${first} 직후의 ${second} 가 막혔다`);
    assert.equal(calls.length, 2);
    //  같은 제공자를 15초 안에 다시 부르면 종전 규칙대로 막힌다 — 제공자마다, 그리고 돌려주는 것은 그 제공자의 기록이다.
    for (const provider of [first, second]) {
      const again = await probeMemberAiConnectors(user(who), { ...deps, provider });
      assert.deepEqual([again.probed, again.skipped, again.record.provider], [false, "recent", provider], provider);
      assert.deepEqual(apps(again.record), provider === "claude" ? [["Google Drive", "needs-auth"], ["Slack", "connected"]] : [["Slack", "connected"]]);
    }
    assert.equal(calls.length, 2, "«최근» 인데 자리를 다시 띄웠다");
    //  15초가 지나면 다시 잰다.
    const later = await probeMemberAiConnectors(user(who), { ...deps, provider: second, now: () => clock + 16_000 });
    assert.deepEqual([later.probed, calls.length], [true, 3]);
  }
});

await t("W5b 겹친 요청 — 같은 제공자는 한 번만 돌고, 다른 제공자는 저마다 돌아 자기 제공자의 기록을 받는다", async () => {
  runtimeRow = SWITCH_ON;
  const calls: Call[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((res) => { release = res; });
  const inner = seatOf(calls);
  const slow = async (u: LivelyUser, osUser: string | null, script: string, seat: string): Promise<string> => { await gate; return inner(u, osUser, script, seat); };
  const deps = { run: slow, resolveOsUser: dedicated, markHealthy: async () => undefined };
  const pc1 = probeMemberAiConnectors(user("w5c"), deps);
  const pc2 = probeMemberAiConnectors(user("w5c"), { ...deps, provider: "claude" });
  const pg1 = probeMemberAiConnectors(user("w5c"), { ...deps, provider: "chatgpt" });
  const pg2 = probeMemberAiConnectors(user("w5c"), { ...deps, provider: "chatgpt" });
  release();
  const [c1, c2, g1, g2] = await Promise.all([pc1, pc2, pg1, pg2]);
  assert.deepEqual(calls.map((c) => c.seat).sort(), [PROBE_SEAT_KEY, CODEX_PROBE_SEAT_KEY].sort(), "제공자마다 한 번씩 돌아야 한다");
  assert.deepEqual([c1.record.provider, c2.record.provider, g1.record.provider, g2.record.provider], ["claude", "claude", "chatgpt", "chatgpt"]);
  assert.deepEqual([c1.probed, g1.probed], [true, true]);
  assert.deepEqual(apps(g1.record), [["Slack", "connected"]]);
  assert.deepEqual(apps(c1.record), [["Google Drive", "needs-auth"], ["Slack", "connected"]]);
});

await t("W6 chatgpt 해석이 오류 사유면 줄을 지우지 않고 확인 줄에 사유만 남는다", async () => {
  runtimeRow = SWITCH_ON;
  const clock = { at: 9_000_000 };
  const probe = (who: string, out: string) => probeMemberAiConnectors(user(who), {
    provider: "chatgpt", run: seatOf([], { chatgpt: out }), resolveOsUser: dedicated, now: () => (clock.at += 20_000),
  });
  for (const [who, out, reason] of [
    //  로그인이 없으면 app/installed 가 오류가 아니라 빈 목록을 준다 — 목록으로 읽으면 줄이 전부 removed 가 된다.
    ["w6a", codexOut([], { account: ACC_NONE }), "not-logged-in"],
    ["w6b", codexOut([work(SLACK), work(NOTION)], { exit: false }), "probe-output"],
  ] as const) {
    const ok = await probe(who, codexOut([work(SLACK), work(NOTION, false)]));
    assert.deepEqual(apps(ok.record), [["Notion", "unknown"], ["Slack", "connected"]]);
    const linesBefore = JSON.stringify(lines.filter((l) => l.member_id === who));
    const r = await probe(who, out);
    assert.deepEqual([r.probed, r.record.scan?.ok, r.record.scan?.error], [true, false, reason], reason);
    assert.deepEqual(apps(r.record), [["Notion", "unknown"], ["Slack", "connected"]], `${reason} — 줄이 바뀌었다`);
    assert.equal(JSON.stringify(lines.filter((l) => l.member_id === who)), linesBefore, `${reason} — 줄의 시각이 움직였다`);
    //  connected 수는 지난 값을 지킨다(확인 실패가 «0개» 로 읽히지 않게).
    assert.equal(r.record.scan?.connected, 1);
  }
});

await t("W6b chatgpt 줄이 있던 사람의 확인이 업무 앱 0개 → 첫 번째는 미확정(줄 그대로) · 두 번째에 removed", async () => {
  runtimeRow = SWITCH_ON;
  const clock = { at: 12_000_000 };
  //  Claude 커넥터도 있는 사람이다 — «원래 있던 것» 을 Claude 기록으로 읽으면(제공자가 달라) 보호가 꺼진다.
  await recordMemberAiConnectors({ memberId: "w6c", origin: "probe", servers: [{ name: "claude.ai Slack", status: "connected" }] });
  const probe = (out: string) => probeMemberAiConnectors(user("w6c"), {
    provider: "chatgpt", run: seatOf([], { chatgpt: out }), resolveOsUser: dedicated, now: () => (clock.at += 20_000),
  });
  await probe(codexOut([work(SLACK), DEFAULT_APP]));
  const first = await probe(codexOut([DEFAULT_APP]));
  assert.deepEqual([first.record.scan?.ok, first.record.scan?.error], [false, UNCONFIRMED_EMPTY], "한 번에 전부 사라진 확인을 그대로 믿었다");
  assert.deepEqual(apps(first.record), [["Slack", "connected"]], "첫 번째 확인에 줄이 내려갔다");
  const second = await probe(codexOut([DEFAULT_APP]));
  assert.deepEqual([second.record.scan?.ok, second.record.scan?.error], [true, null]);
  assert.deepEqual(apps(second.record), [["Slack", "removed"]]);
  assert.deepEqual(apps(await one("w6c", "claude")), [["Slack", "connected"]], "Claude 줄이 따라 내려갔다");
});

await t("W6c 자리가 던지면(용량 · 시간 초과) chatgpt 확인 줄에 사유만 남고 Claude 확인 줄은 그대로다", async () => {
  runtimeRow = SWITCH_ON;
  await recordMemberAiConnectors({ memberId: "w6d", origin: "probe", servers: [{ name: "claude.ai Slack", status: "connected" }] });
  const claudeBefore = snapshot("w6d", "claude");
  const r = await probeMemberAiConnectors(user("w6d"), {
    provider: "chatgpt", resolveOsUser: dedicated, run: async () => { throw new Error("400 LVLY_NODE_CAPACITY no room"); },
  });
  assert.deepEqual([r.probed, r.record.provider, r.record.scan?.ok, r.record.scan?.error], [true, "chatgpt", false, "no-capacity"]);
  assert.equal(snapshot("w6d", "claude"), claudeBefore);
});

await t("W7 chatgpt 확인은 chatgpt 칸만 푼다 — 로그인 전체 칸과 connected 앱 칸 · 목록을 못 읽었으면 아무 칸도 풀지 않는다", async () => {
  runtimeRow = SWITCH_ON;
  const marked: string[] = [];
  const markHealthy = async (m: string, c: string, p: string): Promise<void> => { marked.push(`${m}:${p}:${c}`); };
  const r = await probeMemberAiConnectors(user("w7"), { provider: "chatgpt", run: seatOf([]), resolveOsUser: dedicated, markHealthy });
  assert.deepEqual(apps(r.record), [["Slack", "connected"]]);
  assert.deepEqual(marked, ["w7:chatgpt:*", "w7:chatgpt:Slack"], "ChatGPT 확인이 푼 칸");
  await probeMemberAiConnectors(user("w7b"), { provider: "chatgpt", run: async () => { throw new Error("400 LVLY_NODE_CAPACITY"); }, resolveOsUser: dedicated, markHealthy });
  assert.equal(marked.length, 2, "못 읽은 확인이 칸을 풀었다");
});

// ── 표면 ─────────────────────────────────────────────────────────────────────
const cap = (name: string) => {
  const c = memberAiConnectorCapabilities.find((x) => x.name === name);
  assert.ok(c, `${name} 이(가) 없다`);
  return c;
};
const mount = (name: string) => {
  const m = restMounts().find((x) => x.cap.name === name);
  assert.ok(m, `${name} 의 REST 마운트가 없다`);
  return m.mount;
};
const reqOf = (o: { query?: Record<string, unknown>; body?: Record<string, unknown> }) => ({ params: {}, headers: {}, query: o.query ?? {}, body: o.body ?? {} }) as never;
const status = (fn: () => unknown): number | undefined => { try { fn(); return undefined; } catch (e) { return (e as { status?: number }).status ?? -1; } };

await t("S1 provider 에 모르는 값 → 400 — 판정 함수 · REST 두 마운트 · MCP 스키마", async () => {
  for (const bad of ["codex", "openai", "Claude", "chatgpt ", 1, true, {}]) assert.equal(status(() => aiConnectorProviderOf(bad)), 400, JSON.stringify(bad));
  assert.equal(status(() => mount("member_ai_connectors").parse(reqOf({ query: { provider: "codex" } }))), 400);
  assert.equal(status(() => mount("member_ai_connectors_refresh").parse(reqOf({ body: { provider: "codex" } }))), 400);
  //  원래 마운트(감싸기 전)도 스스로 거절한다 — 마운트의 enum 검사에만 기대지 않는다.
  for (const c of [cap("member_ai_connectors"), cap("member_ai_connectors_refresh")]) {
    const raw = (c.expose.rest as RestMount[])[0];
    assert.equal(status(() => raw.parse(reqOf({ query: { provider: "codex" }, body: { provider: "codex" } }))), 400, c.name);
    const schema = z.object(c.input as never);
    assert.equal(schema.safeParse({ provider: "codex" }).success, false, `${c.name} — MCP 스키마가 모르는 제공자를 받았다`);
    for (const ok of [{}, { provider: "claude" }, { provider: "chatgpt" }]) assert.equal(schema.safeParse(ok).success, true, `${c.name} ${JSON.stringify(ok)}`);
  }
});

await t("S2 생략 = claude — REST 입력에 provider 칸이 없고 보기 응답은 policy · members 둘뿐이며 Claude 기록이다", async () => {
  assert.equal(aiConnectorProviderOf(undefined), "claude");
  assert.equal(aiConnectorProviderOf(""), "claude");
  assert.equal(aiConnectorProviderOf(null), "claude");
  //  생략한 요청의 입력은 이 인자가 생기기 전과 같다.
  assert.deepEqual(mount("member_ai_connectors_refresh").parse(reqOf({ body: {} })), {});
  assert.deepEqual(mount("member_ai_connectors").parse(reqOf({ query: { member_id: "s2", app: "Slack", include_removed: "1" } })),
    { member_id: "s2", app: "Slack", include_removed: true });
  assert.deepEqual(mount("member_ai_connectors").parse(reqOf({ query: { provider: "chatgpt" } })),
    { member_id: undefined, app: undefined, include_removed: undefined, provider: "chatgpt" });
  assert.deepEqual(mount("member_ai_connectors_refresh").parse(reqOf({ body: { provider: "chatgpt" } })), { provider: "chatgpt" });

  runtimeRow = SWITCH_ON;
  await recordMemberAiConnectors({ memberId: "s2", origin: "probe", servers: [{ name: "claude.ai Slack", status: "connected" }] });
  await recordMemberAiConnectors({ memberId: "s2", provider: "chatgpt", origin: "probe", servers: [{ name: "Notion", status: "connected" }] });
  const list = cap("member_ai_connectors").handler as (i: Record<string, unknown>, u: LivelyUser) => Promise<Record<string, unknown>>;
  for (const input of [{ member_id: "s2" }, { member_id: "s2", provider: "claude" }]) {
    const r = await list(input, user("s2")) as { policy: unknown; members: Array<{ provider: string; connectors: Array<{ app: string; status: string }> }> };
    assert.deepEqual(Object.keys(r).sort(), ["members", "policy"], "생략 응답에 칸이 늘었다");
    assert.deepEqual(r.policy, { allowed: true, state: "allowed" });
    assert.deepEqual(r.members.map((m) => [m.provider, apps(m)]), [["claude", [["Slack", "connected"]]]]);
  }
});

await t("S3 보기 provider=chatgpt — 스위치가 꺼져 있으면 members 가 비고 skipped:'switch-off' · 켜지면 chatgpt 줄만", async () => {
  const list = cap("member_ai_connectors").handler as (i: Record<string, unknown>, u: LivelyUser) => Promise<Record<string, unknown>>;
  //  s2 에는 위에서 적은 chatgpt 줄(Notion)이 남아 있다 — 켰다가 끈 워크스페이스의 모양이다.
  for (const row of [SWITCH_NULL, { allow_member_ai_connectors: true, collect_chatgpt_enabled: false }]) {
    runtimeRow = row;
    const from = sqlLog.length;
    const off = await list({ member_id: "s2", provider: "chatgpt" }, user("s2"));
    assert.deepEqual(off, { policy: { allowed: true, state: "allowed" }, members: [], skipped: "switch-off" });
    assert.ok(!sqlLog.slice(from).some((s) => /FROM member_ai_connector/.test(s)), "꺼져 있는데 기록 표를 읽었다");
  }
  runtimeRow = SWITCH_ON;
  const on = await list({ member_id: "s2", provider: "chatgpt" }, user("s2")) as { members: Array<{ provider: string; connectors: Array<{ app: string; status: string }> }> };
  assert.deepEqual(Object.keys(on).sort(), ["members", "policy"]);
  assert.deepEqual(on.members.map((m) => [m.provider, apps(m)]), [["chatgpt", [["Notion", "connected"]]]]);
  await assert.rejects(() => list({ provider: "codex" }, user("s2")), (e: unknown) => (e as { status?: number }).status === 400);
});

await t("S4 새로 확인 — provider=chatgpt + 스위치 꺼짐이면 skipped:'switch-off'(chatgpt 기록) · 생략이면 Claude 기록", async () => {
  const refresh = cap("member_ai_connectors_refresh").handler as (i: Record<string, unknown>, u: LivelyUser) => Promise<{ ok: boolean; probed: boolean; skipped: string | null; record: { provider: string } }>;
  runtimeRow = SWITCH_NULL;
  const from = sqlLog.length;
  const g = await refresh({ provider: "chatgpt" }, user("s4"));
  assert.deepEqual([g.ok, g.probed, g.skipped, g.record.provider], [true, false, "switch-off", "chatgpt"]);
  assert.deepEqual(writesSince(from), []);
  //  생략 — 정책을 꺼 두어 실제 자리를 띄우지 않고 «Claude 길로 갔다» 만 본다(스위치와 무관하게 정책 사유가 온다).
  runtimeRow = { allow_member_ai_connectors: false, collect_chatgpt_enabled: null };
  const c = await refresh({}, user("s4"));
  assert.deepEqual([c.ok, c.probed, c.skipped, c.record.provider], [true, false, "policy-off", "claude"]);
  await assert.rejects(() => refresh({ provider: "codex" }, user("s4")), (e: unknown) => (e as { status?: number }).status === 400);
});

await t("C1 첫 대기(initialize 뒤의 틈)를 인자로 바꿀 수 있다 — 기본은 1초(종전 문자열 그대로)", async () => {
  assert.equal(CODEX_PROBE_INIT_WAIT_S, 1);
  const base = codexProbeScript("/home/x");
  assert.ok(base.includes("; sleep 1; printf") && base.includes(`sleep ${CODEX_PROBE_WAIT_S})`));
  assert.equal(codexProbeScript("/home/x", CODEX_PROBE_WAIT_S, CODEX_PROBE_INIT_WAIT_S), base);
  const slow = codexProbeScript("/home/x", 12, 4);
  assert.ok(slow.includes("; sleep 4; printf") && slow.includes("sleep 12)") && !slow.includes("sleep 1;"), slow);
  //  숫자가 아닌 값 · 음수는 0 으로(셸 문자열에 그대로 실리지 않는다).
  assert.ok(codexProbeScript("/home/x", 8, Number.NaN).includes("; sleep 0; printf"));
  assert.ok(codexProbeScript("/home/x", 8, -3).includes("; sleep 0; printf"));
});

console.log(`\n${pass} passed`);
