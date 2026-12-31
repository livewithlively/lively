// 에이전트의 워크스페이스 스위치(#5827 · #6666) — 기본은 켜짐이다. 켠 워크스페이스에만 기본 에이전트 «리브» · 기록 도구 · 주소 · 「에이전트」 앱 · 결정권의 강제가 선다.
//  한 워크스페이스에서 먼저 써 본 뒤(대표 결정 2026-12-01) 모두에게 켰다(대표 결정 2026-12-21 — «모든 워크스페이스에서 켜고, 만들 때 리브가 기본으로 생기게»).
//   전부터 있던 워크스페이스는 org/schema/runtime-config.migrateAgentRecordDefault 가 한 번 켠다. 관리자가 직접 끈 곳은 그대로 둔다.
//  꺼진 워크스페이스에서는 담당의 기록 도구가 세션의 도구 목록에 실리지 않고, 기록 주소는 404 이고, 담당 화면이 닫히고, 자율 실행의 도구 상한은 종전 그대로다.
//   「에이전트」 앱에는 세션 목록 · 이력 · 지난 세션 · 자동화도 들어 있다(#6933). 그래서 앱은 꺼진 워크스페이스에도 깔고 이 화면들은 계속 연다(apps/product-packages.productStates).
//  끄는 것은 되돌리기다 — 기록은 그대로 남고 길만 닫힌다. 끈 동안에는 결정권의 강제(금지 도구 빼기)도 멈춘다. 다시 켜면 이어서 쓴다.
//  값은 org_runtime_config.agent_record 한 칸이다(워크스페이스마다 한 행). 그 표의 긴 읽기 · 쓰기 문장(org/store/runtime-config)에 끼우지 않고 여기서 따로 읽고 쓴다 —
//   새 판이 떴는데 칸이 아직 없는 DB 에서 다른 설정의 읽기가 «없는 칸» 으로 깨지지 않게(그때 이 스위치는 꺼짐으로 읽힌다).
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { audit } from "../../org/store/audit.js";

/** 「에이전트」 앱의 빌트인 패키지 id(apps/builtin/agent-record) — 필수 앱이라 스위치와 상관없이 깔린다(apps/seed). */
export const AGENT_RECORD_APP_ID = "agent-record";
/** 「애자일」 앱의 빌트인 패키지 id(apps/builtin/agile · #5975) — 제 스위치(agileEnabled)가 따로 있다. 기본은 켜짐이다. */
export const AGILE_APP_ID = "agile";
/** 「애자일」 의 AI 도구 — 계획 · 스크럼 · 회고. 이 앱을 쓰는 워크스페이스의 도구 목록에만 싣는다(정의는 apps/builtin/agile/server/specs.ts). */
export const isAgileTool = (name: string): boolean => /^(plan|scrum|retro)_/.test(name);

/** Postgres: 없는 칸(42703) · 없는 표(42P01) — 이 기능이 올라오기 전의 DB. */
const NOT_INSTALLED: ReadonlySet<string> = new Set(["42703", "42P01"]);

/**
 * 이 워크스페이스에서 에이전트가 켜져 있나. 설정 행이 없는 워크스페이스는 기본값(켜짐)이다.
 *  칸 · 표가 아직 없는 DB 는 꺼짐이다. 그 밖의 읽기 실패는 던진다 — 켜진 워크스페이스에서 잠깐의 읽기 실패가
 *  «꺼짐» 으로 읽혀 결정권의 강제가 조용히 빠지는 일이 없게. 보여 주기만 하는 자리(도구 목록 · 화면)는 agentRecordEnabledSafe 를 쓴다.
 */
export async function agentRecordEnabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT agent_record FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return r.rows.length === 0 || (r.rows[0] as { agent_record?: unknown }).agent_record === true;
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return false;
    throw e;
  }
}

/** 보여 주기만 하는 자리(세션의 도구 목록 · 내 정보 · 관리 화면의 목록)용 — 읽지 못하면 꺼짐으로 접는다(안 보일 뿐이다). */
export const agentRecordEnabledSafe = (): Promise<boolean> => agentRecordEnabled().catch(() => false);

/** 「애자일」 스위치에 적힌 값. 설정 행이 없는 워크스페이스는 기본값(켜짐)이고, 칸이 아직 없는 DB(롤 창)도 켜짐으로 읽는다 — 그때까지는 에이전트와 한 스위치였다. */
async function agileSwitch(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT agile FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return r.rows.length === 0 || (r.rows[0] as { agile?: unknown }).agile === true;
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return true;
    throw e;
  }
}
/**
 * 이 워크스페이스에서 「애자일」(계획 · 스크럼 · 회고 — #5975)을 쓰나. 계획의 기록이 에이전트 기록과 한 묶음이라 그 스위치가 켜진 곳에서만 뜻이 있다.
 *  에이전트를 모두에게 켤 때(2026-12-21) 스위치를 나누면서 쓰던 곳에만 남겼다가, 기본 앱으로 모두에게 켰다(#6805 · 대표 결정 2026-12-24).
 */
export const agileEnabled = async (): Promise<boolean> => (await agentRecordEnabled()) && agileSwitch();
/** 이 워크스페이스의 에이전트가 늘 갖는 기록 도구 — 「애자일」 을 쓰지 않는 곳에서는 그 앱의 도구가 빠진다(사람의 AI 와 같다). */
export const recordToolsHere = async (names: readonly string[]): Promise<string[]> => ((await agileEnabled()) ? [...names] : names.filter((n) => !isAgileTool(n)));
/** 보여 주기만 하는 자리용 — 읽지 못하면 꺼짐으로 접는다. */
export const agileEnabledSafe = (): Promise<boolean> => agileEnabled().catch(() => false);
/** 「애자일」 을 쓰거나 그만 쓴다. 값이 바뀌었을 때만 감사 기록에 남긴다. 누가 바꿀 수 있는가는 부르는 쪽(capabilities/record-switch)이 본다. */
export async function setAgileEnabled(enabled: boolean, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null }): Promise<{ enabled: boolean; changed: boolean }> {
  const before = await agileSwitch();
  await dataStores.agents(itemsPool).query(`INSERT INTO org_runtime_config(id, agile) VALUES(1, $1) ON CONFLICT (tenant_id, id) DO UPDATE SET agile = EXCLUDED.agile`, [enabled]);
  if (before !== enabled) await audit("org_runtime_config", "1", "update", { agile: before }, { agile: enabled }, actor, source, meta);
  return { enabled, changed: before !== enabled };
}

/**
 * 스위치를 켜거나 끈다. 설정 행이 아직 없는 워크스페이스면 행을 만든다(다른 칸은 표의 기본값). 값이 바뀌었을 때만 감사 기록에 남긴다.
 *  누가 바꿀 수 있는가(관리자 · 앱의 자격은 안 됨)는 부르는 쪽(capabilities/record-switch)이 본다.
 */
export async function setAgentRecordEnabled(enabled: boolean, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null }): Promise<{ enabled: boolean; changed: boolean }> {
  const before = await agentRecordEnabled();
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, agent_record) VALUES(1, $1)
     ON CONFLICT (tenant_id, id) DO UPDATE SET agent_record = EXCLUDED.agent_record`, [enabled]);
  if (before !== enabled) await audit("org_runtime_config", "1", "update", { agent_record: before }, { agent_record: enabled }, actor, source, meta);
  //  #5827 4단계 — 에이전트를 붙인 대화 세션에 다시 싣는다(꺼지면 «그 에이전트로 일하지 않는다» · 켜지면 그 에이전트의 글 · 격리 리뷰 4단계 R2 N3). 비치명.
  if (before !== enabled) {
    await dataStores.agents(itemsPool).query(`UPDATE execution_session SET desired_revision = desired_revision + 1
                            WHERE id::text IN (SELECT session_id FROM org_session_agent WHERE detached_at IS NULL)`).catch(() => {});
  }
  return { enabled, changed: before !== enabled };
}

/**
 * (#6107) 관리자 세션의 바로 확정 — 켜져 있으면 관리자가 대화 세션에서 «바로 확정»(apply)으로 낸 변경안이 판정함을 거치지 않고 반영된다.
 *  값은 org_runtime_config.record_session_apply 한 칸이다(agent_record 와 같은 까닭으로 따로 읽고 쓴다). 기본 꺼짐.
 *  읽지 못하면(칸 · 표가 없는 DB 포함) 꺼짐이다 — 이 스위치는 꺼진 쪽(판정을 받는다)이 안전하다.
 */
export async function recordSessionApplyEnabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT record_session_apply FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return (r.rows[0] as { record_session_apply?: unknown } | undefined)?.record_session_apply === true;
  } catch { return false; }
}

/** (#6107) 관리자 세션의 바로 확정을 켜거나 끈다. 값이 바뀌었을 때만 감사 기록에 남긴다. 누가 바꿀 수 있는가(관리자 · 사람의 화면)는 부르는 쪽(capabilities/record-switch)이 본다. */
export async function setRecordSessionApply(enabled: boolean, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null }): Promise<{ enabled: boolean; changed: boolean }> {
  const before = await recordSessionApplyEnabled();
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, record_session_apply) VALUES(1, $1)
     ON CONFLICT (tenant_id, id) DO UPDATE SET record_session_apply = EXCLUDED.record_session_apply`, [enabled]);
  if (before !== enabled) await audit("org_runtime_config", "1", "update", { record_session_apply: before }, { record_session_apply: enabled }, actor, source, meta);
  return { enabled, changed: before !== enabled };
}
