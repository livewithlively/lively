// 자동 소환 v2 «우리 키»(#6183 · 2026-12-14) 와 배포별 기본값 — 사양: spec-default-on.md 엣지 표 1~15.
//  자격은 가짜 의존으로 주고, «무엇을 읽었나»(운영 워크스페이스 읽기 횟수)를 배선 단언으로 함께 본다.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PLATFORM_DAILY_CAP_DEFAULT, PLATFORM_KEY_WORKSPACE_DEFAULT, type PlatformKeyDeps, platformDailyCap, platformKeyWorkspace, platformQuotaUsed,
  platformTenant, resetPlatformKeyState, resolvePlatformKey, takePlatformQuota,
} from "./recall-v2-platform-key.js";
import { RECALL_V2_DEFAULT, RECALL_V2_MANAGED_DEFAULT, defaultRecallV2Config, parseRecallV2Config } from "./recall-v2-config.js";
import { noteSeenTenant, resetSeenTenants, seenTenantBySlug } from "../org/tenant-context.js";

const MANAGED = { LIVELY_TENANT_HEADER_SECRET: "s" } as NodeJS.ProcessEnv;
const SELF = {} as NodeJS.ProcessEnv;
const OP = { id: "00000000-0000-4000-8000-00000000000a", slug: "lively-46e3" };
const CUST = { id: "00000000-0000-4000-8000-00000000000b", slug: "acme-1234" };
const DAY = Date.parse("2026-12-14T03:00:00Z");

/** 가짜 의존 — 운영 워크스페이스를 몇 번 읽었나 센다. */
function deps(o: { managed?: boolean; ws?: string | null; op?: string | null; opThrows?: boolean; current?: typeof OP | null; operator?: typeof OP | null; cap?: number; nowMs?: number } = {}) {
  const reads = { op: 0 };
  const d: PlatformKeyDeps = {
    managed: o.managed ?? true,
    current: o.current === undefined ? CUST : o.current,
    operator: o.operator === undefined ? OP : o.operator,
    workspaceSecret: async () => (o.ws ? { secret: o.ws, meta: {} } : null),
    operatorSecret: async () => { reads.op++; if (o.opThrows) throw new Error("금고 못 읽음"); return o.op ? { secret: o.op, meta: { workspace_id: "wrkspc_op" } } : null; },
    cap: o.cap ?? 10,
    nowMs: o.nowMs ?? DAY,
  };
  return { d, reads };
}

// ── 1~4 배포별 기본값 ──
test("1 매니지드 · 저장값 없음 → on · decision", () => {
  assert.deepEqual(defaultRecallV2Config(MANAGED), RECALL_V2_MANAGED_DEFAULT);
  assert.deepEqual(parseRecallV2Config(null, defaultRecallV2Config(MANAGED)), { mode: "on", reader: "decision", immediate_gap: RECALL_V2_MANAGED_DEFAULT.immediate_gap, compare_rate: 0.1, judge_rate: 0.02 });
});

test("2 셀프호스트 · 저장값 없음 → off · auto", () => {
  assert.deepEqual(parseRecallV2Config(undefined, defaultRecallV2Config(SELF)), { mode: "off", reader: "auto", immediate_gap: RECALL_V2_DEFAULT.immediate_gap, compare_rate: 0, judge_rate: 0 });
});

test("3 매니지드 · mode=off 저장 → off(저장값이 이긴다)", () => {
  const c = parseRecallV2Config({ mode: "off" }, defaultRecallV2Config(MANAGED));
  assert.equal(c.mode, "off");
  assert.equal(c.reader, "decision", "저장 안 한 칸은 배포 기본값");
});

test("4 매니지드 · immediate_gap 만 저장 → on · decision · 그 gap", () => {
  assert.deepEqual(parseRecallV2Config({ immediate_gap: 0.05 }, defaultRecallV2Config(MANAGED)), { mode: "on", reader: "decision", immediate_gap: 0.05, compare_rate: 0.1, judge_rate: 0.02 });
});

// ── 5~11 고르기 ──
test("5 워크스페이스 키가 있으면 그 키 · workspace · 운영 워크스페이스는 안 읽는다", async () => {
  resetPlatformKeyState();
  const { d, reads } = deps({ ws: "ws-key", op: "op-key" });
  assert.deepEqual(await resolvePlatformKey("k", d), { key: "ws-key", source: "workspace", meta: {} });
  assert.equal(reads.op, 0);
  assert.equal(platformQuotaUsed("k", CUST.id, DAY), 0, "워크스페이스 키는 상한을 안 센다");
});

test("6 매니지드 · 워크스페이스 키 없음 · 운영 키 있음 → 운영 키 · platform(운영 자격의 meta 와 함께)", async () => {
  resetPlatformKeyState();
  const { d, reads } = deps({ op: "op-key" });
  assert.deepEqual(await resolvePlatformKey("k", d), { key: "op-key", source: "platform", meta: { workspace_id: "wrkspc_op" } });
  assert.equal(reads.op, 1);
  assert.equal(platformQuotaUsed("k", CUST.id, DAY), 1);
});

test("7 매니지드 · 둘 다 없음 → null", async () => {
  resetPlatformKeyState();
  assert.equal(await resolvePlatformKey("k", deps({}).d), null);
});

test("8 셀프호스트 · 워크스페이스 키 없음 → null · 운영 워크스페이스를 안 읽는다", async () => {
  resetPlatformKeyState();
  const { d, reads } = deps({ managed: false, op: "op-key" });
  assert.equal(await resolvePlatformKey("k", d), null);
  assert.equal(reads.op, 0);
});

test("9 하루 상한 N — N 번째까지 되고 N+1 번째는 null · 다음 날(UTC) 다시 된다", async () => {
  resetPlatformKeyState();
  const day1 = deps({ op: "op-key", cap: 3 }).d;
  for (let i = 1; i <= 3; i++) assert.equal((await resolvePlatformKey("k", day1))?.source, "platform", `${i} 번째`);
  assert.equal(await resolvePlatformKey("k", day1), null, "4 번째");
  assert.equal((await resolvePlatformKey("k", deps({ op: "op-key", cap: 3, nowMs: DAY + 24 * 3600_000 }).d))?.source, "platform", "다음 날");
  //  경계 — 상한 0 은 한 번도 안 된다.
  assert.equal(await resolvePlatformKey("k", deps({ op: "op-key", cap: 0, current: { id: "c0", slug: "c0" } }).d), null);
});

test("10 운영 읽기가 던지면 null(조용히 다른 길로)", async () => {
  resetPlatformKeyState();
  assert.equal(await resolvePlatformKey("k", deps({ op: "op-key", opThrows: true }).d), null);
  assert.equal(platformQuotaUsed("k", CUST.id, DAY), 0, "못 쓴 키는 상한을 안 센다");
});

test("11 지금 워크스페이스가 운영 워크스페이스면(키 없음) null · 다시 읽지 않는다", async () => {
  resetPlatformKeyState();
  const { d, reads } = deps({ op: "op-key", current: OP });
  assert.equal(await resolvePlatformKey("k", d), null);
  assert.equal(reads.op, 0);
});

// ── 12~13 운영 워크스페이스 · 테넌트 ──
test("12 LIVELY_PLATFORM_KEY_WORKSPACE — 빈 값은 기본 slug · off/none 은 끔 · 대소문자 무시", () => {
  assert.equal(platformKeyWorkspace({ LIVELY_PLATFORM_KEY_WORKSPACE: "" }), PLATFORM_KEY_WORKSPACE_DEFAULT);
  assert.equal(platformKeyWorkspace({}), PLATFORM_KEY_WORKSPACE_DEFAULT);
  assert.equal(platformKeyWorkspace({ LIVELY_PLATFORM_KEY_WORKSPACE: "off" }), null);
  assert.equal(platformKeyWorkspace({ LIVELY_PLATFORM_KEY_WORKSPACE: " None " }), null);
  assert.equal(platformKeyWorkspace({ LIVELY_PLATFORM_KEY_WORKSPACE: "Other-ws" }), "other-ws");
  assert.equal(platformDailyCap({}), PLATFORM_DAILY_CAP_DEFAULT);
  assert.equal(platformDailyCap({ LIVELY_PLATFORM_KEY_DAILY_CAP: "-1" }), PLATFORM_DAILY_CAP_DEFAULT);
  assert.equal(platformDailyCap({ LIVELY_PLATFORM_KEY_DAILY_CAP: "0" }), 0);
});

test("13 운영 테넌트 — 못 익혔으면 null · 다른 slug 요청은 안 익힌다 · 그 slug 요청을 보면 익힌다 · env id 가 이긴다", () => {
  resetSeenTenants();
  assert.equal(platformTenant({}), null);
  noteSeenTenant(CUST);
  assert.equal(platformTenant({}), null);
  noteSeenTenant(OP);
  assert.deepEqual(platformTenant({}), OP);
  assert.deepEqual(seenTenantBySlug(OP.slug), OP);
  assert.deepEqual(platformTenant({ LIVELY_PLATFORM_KEY_TENANT_ID: "env-id" }), { id: "env-id", slug: OP.slug });
  assert.equal(platformTenant({ LIVELY_PLATFORM_KEY_WORKSPACE: "off" }), null, "끄면 익힌 것도 안 쓴다");
  noteSeenTenant({ id: "", slug: "x" });
  assert.equal(seenTenantBySlug("x"), null, "빈 id 는 안 익힌다");
  resetSeenTenants();
});

// ── 14~15 상한 세기 ──
test("14 peek(상태 화면)은 상한을 안 센다 · 상한이 찼어도 «있다» 고 답한다", async () => {
  resetPlatformKeyState();
  const { d } = deps({ op: "op-key", cap: 1 });
  assert.equal((await resolvePlatformKey("k", d, { peek: true }))?.source, "platform");
  assert.equal(platformQuotaUsed("k", CUST.id, DAY), 0);
  assert.equal((await resolvePlatformKey("k", d))?.source, "platform");
  assert.equal(await resolvePlatformKey("k", d), null);
  assert.equal((await resolvePlatformKey("k", d, { peek: true }))?.source, "platform");
});

test("15 칸(결정모델 · API 키)과 워크스페이스마다 상한을 따로 센다", () => {
  resetPlatformKeyState();
  assert.equal(takePlatformQuota("openrouter_api_key", "w1", 1, DAY), true);
  assert.equal(takePlatformQuota("openrouter_api_key", "w1", 1, DAY), false);
  assert.equal(takePlatformQuota("anthropic_api_key", "w1", 1, DAY), true, "다른 칸");
  assert.equal(takePlatformQuota("openrouter_api_key", "w2", 1, DAY), true, "다른 워크스페이스");
});
