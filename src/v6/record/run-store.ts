// 실행 정책의 저장(#6666 · agent_run_policy) — 실행 하나가 누구의 부탁으로 · 어느 신원으로 · 어디에서 도는가.
//  접수 때 정해진 요청자 · 에이전트 · 대화 · 자리는 바뀌지 않는다. 바뀌는 것은 둘뿐이다: 신원(본인이 동의를 거두면 에이전트로 내려간다)과 답을 볼 범위(개인 자료를 읽으면 좁아진다).
//  읽은 값을 기억하지 않는다 — 실행을 닫거나 허용을 거둔 바로 다음 호출부터 막혀야 한다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import type { Audience, Requester, RunMode } from "../../agent-runtime/contract.js";
import { inId } from "../../agent-runtime/plan.js";
import type { Row } from "./service.js";
import type { WorkScope } from "../../agent-runtime/work-settings.js";

import type { SettingsReport } from "../../agent-runtime/settings-report.js";
export interface RunRow {
  runId: string;
  conversationId: string | null;
  agentId: number;
  mode: RunMode;
  identity: { kind: "member" | "agent"; memberId: string };
  requester: Requester;
  requesterKey: string;
  /** 본인 확인이 끝난 요청자일 때만. */
  requesterMember: string | null;
  audience: Audience;
  output: Audience;
  /** 이 실행이 읽은 개인 자료의 주인. */
  privateOwner: string | null;
  version: string;
  execution?: WorkScope;
  closed: boolean;
}

const COLS = `run_id, conversation_id, agent_id, mode, identity_kind, identity_member, requester, requester_key, requester_member, audience, output, private_owner, version, execution, closed_at`;
const viewOf = (r: Row): RunRow => ({
  runId: String(r.run_id), conversationId: r.conversation_id ?? null, agentId: Number(r.agent_id), mode: r.mode, identity: { kind: r.identity_kind, memberId: String(r.identity_member) },
  requester: r.requester, requesterKey: String(r.requester_key), requesterMember: r.requester_member ?? null, audience: r.audience, output: r.output,
  privateOwner: r.private_owner ?? null, version: String(r.version), closed: r.closed_at != null,
  ...(r.execution == null ? {} : {execution:r.execution}),
});

export async function loadRun(runId: string): Promise<RunRow | null> {
  const r = (await itemsPool.query(`SELECT ${COLS} FROM agent_run_policy WHERE run_id = $1`, [runId])).rows[0] as Row | undefined;
  return r ? viewOf(r) : null;
}

/** 그 실행을 맡은 에이전트의 키. */
export const runAgentKey = async (run: Pick<RunRow, "agentId">): Promise<string | null> =>
  ((await itemsPool.query("SELECT key FROM agent WHERE id=$1", [run.agentId])).rows[0] as { key: string } | undefined)?.key ?? null;

/**
 * 같은 신원과 자리에서만 판을 다시 쓴다. 동시에 들어온 판정도 이 조건을 건너뛰지 못한다.
 *  답을 볼 범위(output)는 개인 자료를 읽지 않은 실행만 자리를 따라간다 — 읽은 뒤에 좁아진 범위를 다시 부르기로 넓히지 못한다.
 */
export async function saveRun(r: Omit<RunRow, "output" | "privateOwner" | "closed"> & {settings?:SettingsReport}): Promise<RunRow | null> {
  const row = (await dataStores.agents(itemsPool).query(
    `INSERT INTO agent_run_policy(run_id, conversation_id, agent_id, mode, identity_kind, identity_member, requester, requester_key, requester_member, audience, output, version, execution, settings)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$10::jsonb,$11,$12::jsonb,$13::jsonb)
     ON CONFLICT (tenant_id, run_id) DO UPDATE SET version = EXCLUDED.version, execution = EXCLUDED.execution,
       settings = CASE WHEN agent_run_policy.settings->>'pendingHarness'='true' AND EXCLUDED.settings->>'harness' IS NOT NULL
         THEN EXCLUDED.settings ELSE COALESCE(agent_run_policy.settings, EXCLUDED.settings) END,
       output = CASE WHEN agent_run_policy.private_owner IS NULL THEN EXCLUDED.output ELSE agent_run_policy.output END, resolved_at = now()
      WHERE agent_run_policy.closed_at IS NULL AND agent_run_policy.agent_id = EXCLUDED.agent_id
        AND agent_run_policy.conversation_id IS NOT DISTINCT FROM EXCLUDED.conversation_id
        AND agent_run_policy.identity_kind = EXCLUDED.identity_kind AND agent_run_policy.identity_member = EXCLUDED.identity_member
        AND agent_run_policy.mode = EXCLUDED.mode AND agent_run_policy.audience = EXCLUDED.audience
        AND agent_run_policy.requester_key = EXCLUDED.requester_key
        AND (agent_run_policy.execution IS NULL OR agent_run_policy.execution = EXCLUDED.execution)
        AND agent_run_policy.requester_member IS NOT DISTINCT FROM EXCLUDED.requester_member
        AND (agent_run_policy.requester #- '{actor,displayName}') = (EXCLUDED.requester #- '{actor,displayName}')
     RETURNING ${COLS}`,
    [r.runId, r.conversationId, r.agentId, r.mode, r.identity.kind, r.identity.memberId, JSON.stringify(r.requester), r.requesterKey, r.requesterMember, JSON.stringify(r.audience), r.version, JSON.stringify(r.execution ?? {}), r.settings ? JSON.stringify(r.settings) : null])).rows[0] as Row | undefined;
  return row ? viewOf(row) : null;
}

/** 지금 도는 구간에 보낸 시작 글. 작업 행에 적힌 것이 실제로 보낸 글이다. 적힌 것이 없으면 null. */
export async function startTextOf(runId: string): Promise<string | null> {
  const run = inId("r", runId);
  if (run === null) return null;
  try {
    const text = (await itemsPool.query(`SELECT j.app_instructions AS text FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id
      WHERE s.run_id = $1 AND s.state <> 'ended' ORDER BY s.n DESC LIMIT 1`, [run])).rows[0]?.text;
    return typeof text === "string" && text ? text : null;
  } catch (e) { if (["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) return null; throw e; }   // 배포 중 — 칸이 아직 없다
}

/** 개인 자료를 읽었다고 적고 답을 볼 범위를 정한다. 이미 더 좁으면 그대로 둔다 — 넓히는 것은 공개를 허용했을 때(setOutput)뿐이다. */
export async function markPrivateRead(runId: string, owner: string, output: Audience, narrower: boolean): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `UPDATE agent_run_policy SET private_owner = $2, output = CASE WHEN $4::boolean OR private_owner IS NULL THEN $3::jsonb ELSE output END WHERE run_id = $1 AND closed_at IS NULL`,
    [runId, owner, JSON.stringify(output), narrower]);
}
/** 답을 볼 범위를 자리만큼 넓힌다 — 자료를 빌려준 본인이 공개를 허용했을 때만 부른다. */
export async function setOutput(runId: string, output: Audience): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE agent_run_policy SET output = $2::jsonb WHERE run_id = $1 AND closed_at IS NULL`, [runId, JSON.stringify(output)]);
}

/** 닫는다 — 이번에 닫았으면 true. 여러 번 불러도 처음의 까닭이 남는다. */
export async function closeRunRow(runId: string, why: string): Promise<boolean> {
  return ((await dataStores.agents(itemsPool).query(`UPDATE agent_run_policy SET closed_at = now(), closed_why = $2 WHERE run_id = $1 AND closed_at IS NULL`, [runId, why.slice(0, 200)])).rowCount ?? 0) > 0;
}

// ── 1:1 대화에서 내 권한으로 일해도 된다는 동의 ───────────────────────────────────────────────
export async function hasPersonalUse(agentId: number, memberId: string): Promise<boolean> {
  return !!(await itemsPool.query(`SELECT 1 FROM agent_personal_use WHERE agent_id = $1 AND member_id = $2 AND revoked_at IS NULL`, [agentId, memberId])).rows[0];
}
/** 본인이 켜고 끈다(부르는 쪽이 본인인지 확인한다). 바뀌었으면 true. */
export async function setPersonalUse(agentId: number, memberId: string, on: boolean): Promise<boolean> {
  if (!on) return ((await dataStores.agents(itemsPool).query(`UPDATE agent_personal_use SET revoked_at = now() WHERE agent_id = $1 AND member_id = $2 AND revoked_at IS NULL`, [agentId, memberId])).rowCount ?? 0) > 0;
  return ((await dataStores.agents(itemsPool).query(
    `INSERT INTO agent_personal_use(agent_id, member_id) VALUES ($1, $2)
     ON CONFLICT (agent_id, member_id) DO UPDATE SET granted_at = now(), revoked_at = NULL WHERE agent_personal_use.revoked_at IS NOT NULL`, [agentId, memberId])).rowCount ?? 0) > 0;
}

/** 실행이 가리키는 에이전트의 지금 행. */
export async function agentById(id: number): Promise<Row | null> {
  return ((await itemsPool.query(`SELECT * FROM agent WHERE id = $1`, [id])).rows[0] as Row | undefined) ?? null;
}
