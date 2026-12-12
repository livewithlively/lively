// 에이전트 기록의 워크스페이스 스위치(#5827) — 기본은 꺼짐이다. 켠 워크스페이스에서만 기록 도구 · 주소 · 「에이전트」 앱 · 결정권의 강제가 선다.
//  왜: 새 표면을 한 워크스페이스에서 먼저 써 본 뒤 넓힌다(대표 결정 2026-12-01). 머지된 코드는 일일 반영으로 모든 워크스페이스에 배포되므로,
//   켜는 시점은 워크스페이스가 정한다(지식 연결 루프 스위치 ontology_loops 와 같은 방식).
//  꺼진 워크스페이스는 이 기능이 들어오기 전과 같다 — 표는 부팅 때 만들어지지만 비어 있고, 도구는 세션의 도구 목록에 실리지 않고, 주소는 404 이고,
//   앱은 앱 찾기에 없고 빌트인 앱 행도 깔리지 않고, 자율 실행의 도구 상한은 종전 그대로다.
//  끄는 것은 되돌리기다 — 기록은 그대로 남고 길만 닫힌다. 끈 동안에는 결정권의 강제(금지 도구 빼기)도 멈춘다. 다시 켜면 이어서 쓴다.
//  값은 org_runtime_config.agent_record 한 칸이다(워크스페이스마다 한 행). 그 표의 긴 읽기 · 쓰기 문장(org/store/runtime-config)에 끼우지 않고 여기서 따로 읽고 쓴다 —
//   새 판이 떴는데 칸이 아직 없는 DB 에서 다른 설정의 읽기가 «없는 칸» 으로 깨지지 않게(그때 이 스위치는 꺼짐으로 읽힌다).
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { audit } from "../../org/store/audit.js";

/** 「에이전트」 앱의 빌트인 패키지 id(apps/builtin/agent-record) — 스위치가 켜진 워크스페이스에만 깔린다(apps/seed). */
export const AGENT_RECORD_APP_ID = "agent-record";
/** 「애자일」 앱의 빌트인 패키지 id(apps/builtin/agile · #5975) — 계획의 기록이 에이전트 기록과 같은 스위치 아래 있어 함께 깔린다. */
export const AGILE_APP_ID = "agile";

/** Postgres: 없는 칸(42703) · 없는 표(42P01) — 이 기능이 올라오기 전의 DB. */
const NOT_INSTALLED: ReadonlySet<string> = new Set(["42703", "42P01"]);

/**
 * 이 워크스페이스에서 에이전트 기록이 켜져 있나.
 *  칸 · 표가 아직 없는 DB, 설정 행이 없는 워크스페이스는 꺼짐이다. 그 밖의 읽기 실패는 던진다 — 켜진 워크스페이스에서 잠깐의 읽기 실패가
 *  «꺼짐» 으로 읽혀 결정권의 강제가 조용히 빠지는 일이 없게. 보여 주기만 하는 자리(도구 목록 · 화면)는 agentRecordEnabledSafe 를 쓴다.
 */
export async function agentRecordEnabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT agent_record FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return (r.rows[0] as { agent_record?: unknown } | undefined)?.agent_record === true;
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return false;
    throw e;
  }
}

/** 보여 주기만 하는 자리(세션의 도구 목록 · 내 정보 · 관리 화면의 목록)용 — 읽지 못하면 꺼짐으로 접는다(안 보일 뿐이다). */
export const agentRecordEnabledSafe = (): Promise<boolean> => agentRecordEnabled().catch(() => false);

/**
 * 스위치를 켜거나 끈다. 설정 행이 아직 없는 워크스페이스면 행을 만든다(다른 칸은 표의 기본값). 값이 바뀌었을 때만 감사 기록에 남긴다.
 *  누가 바꿀 수 있는가(관리자 · 앱의 자격은 안 됨)는 부르는 쪽(capabilities/record-switch)이 본다.
 */
export async function setAgentRecordEnabled(enabled: boolean, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null }): Promise<{ enabled: boolean; changed: boolean }> {
  const before = await agentRecordEnabled();
  await itemsPool.query(
    `INSERT INTO org_runtime_config(id, agent_record) VALUES(1, $1)
     ON CONFLICT (tenant_id, id) DO UPDATE SET agent_record = EXCLUDED.agent_record`, [enabled]);
  if (before !== enabled) await audit("org_runtime_config", "1", "update", { agent_record: before }, { agent_record: enabled }, actor, source, meta);
  //  #5827 4단계 — 에이전트를 붙인 대화 세션에 다시 싣는다(꺼지면 «그 에이전트로 일하지 않는다» · 켜지면 그 에이전트의 글 · 격리 리뷰 4단계 R2 N3). 비치명.
  if (before !== enabled) {
    await itemsPool.query(`UPDATE execution_session SET desired_revision = desired_revision + 1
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
  await itemsPool.query(
    `INSERT INTO org_runtime_config(id, record_session_apply) VALUES(1, $1)
     ON CONFLICT (tenant_id, id) DO UPDATE SET record_session_apply = EXCLUDED.record_session_apply`, [enabled]);
  if (before !== enabled) await audit("org_runtime_config", "1", "update", { record_session_apply: before }, { record_session_apply: enabled }, actor, source, meta);
  return { enabled, changed: before !== enabled };
}
