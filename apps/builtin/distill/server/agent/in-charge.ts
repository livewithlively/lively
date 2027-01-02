// 증류를 맡은 에이전트(#6744) — 누가 맡았나, 무엇을 맡았나, 에이전트가 멈추면 그 업무를 쉬게 한다.
//  업무 = 증류기 한 줄(자료를 지식으로) · 카테고리 붙이기 한 줄 · 맡은 증류기가 없는 자료를 기본 기준으로 정리하는 «기본 업무».
//
//  에이전트가 멈추면 켜진 업무를 끄고 자동 정지 표식을 남긴다. 실행 계정의 로그인이 끊겼을 때와 같은 표식이라(lanes.ts isAutoDisabledLane)
//   그 업무의 자료는 다른 업무나 기본 업무로 가지 않고 기다리고, 담당 에이전트를 모르는 옛 버전으로 되돌려도 그대로 기다린다.
//  에이전트 기능을 끈 워크스페이스에서는 에이전트의 멈춤을 보지 않는다. 거기에는 에이전트를 다시 일하게 할 화면이 없다(쉬던 업무도 다시 켠다).
//
//  새 칸과 표(schema.ts)는 업데이트 직후 잠깐 없을 수 있다. 그때는 «맡은 에이전트가 없다» 로 읽는다 — 증류는 그대로 돈다.
import type { AgentDuty } from "../../../../../src/apps/builtin-contract.js";
import { audit, itemsPool, lively } from "../core.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";
import { isAutoDisabledLane } from "../distill/lanes.js";

export const DUTY_TABLES = ["org_distiller", "org_classifier"] as const;
export type DutyTable = (typeof DUTY_TABLES)[number];
export const dutyUpdate:Readonly<Record<DutyTable,string>>=Object.freeze({
  org_distiller:"UPDATE org_distiller t SET ",
  org_classifier:"UPDATE org_classifier t SET ",
});

/** 업무를 쉬게 한 까닭. 이 글이 그대로 표식이다 — 다시 일할 때 이 글이 적힌 업무만 켠다(로그인이 끊겨 멈춘 업무와 사람이 끈 업무는 두고). */
export const HELD_BY_AGENT = "담당 에이전트가 멈춰 있어 기다립니다";

const absent = (e: unknown): boolean => ["42P01", "42703"].includes(String((e as { code?: string })?.code));
/** 표나 칸이 아직 없으면 none. */
async function orNone<T>(none: T, run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (e) { if (absent(e)) return none; throw e; }
}

/** member = 이 에이전트의 구성원 신원(화면이 얼굴을 그린다). */
export interface InCharge { key: string; name: string; stage: string; member: string | null }
/** 담당 에이전트가 멈춰 기다리는 업무인가. */
export const isHeld = (duty: { enabled?: unknown; last_summary?: unknown }): boolean =>
  duty.enabled !== true && isAutoDisabledLane(duty as Parameters<typeof isAutoDisabledLane>[0]) && (duty.last_summary as { auto_disabled_reason?: unknown }).auto_disabled_reason === HELD_BY_AGENT;
/** 정비가 맡긴 사람을 채운 메일 업무(convert.ts mailOwner) — 업무 번호 → 채운 사람. */
export const filledMailOwners = (): Promise<Map<number, string>> => orNone(new Map(), async () =>
  new Map(((await itemsPool.query(`SELECT id, mail_owner FROM org_distiller WHERE mail_owner IS NOT NULL`)).rows as Array<{ id: unknown; mail_owner: string }>).map((r) => [Number(r.id), r.mail_owner])));
/** 이 워크스페이스의 증류를 맡은 에이전트. */
export const agentInCharge = (): Promise<InCharge | null> => orNone(null, async () =>
  ((await itemsPool.query(`SELECT d.agent_key AS key, coalesce(a.name,d.agent_key) AS name, coalesce(a.stage,'retired') AS stage, a.member_id AS member FROM org_distill_agent d LEFT JOIN agent a ON a.key = d.agent_key WHERE d.id = 1 AND d.agent_key IS NOT NULL`)).rows[0] as InCharge | undefined) ?? null);

/** 맡은 에이전트의 key — 업무가 쓸 AI 계정을 고를 때 이 에이전트에 할당된 것을 본다(#6830). 못 읽으면 없는 것으로 본다 — 계정 하나를 덜 보는 것이 증류를 멈추는 것보다 낫다. */
export const agentKeyInCharge = (): Promise<string | null> => agentInCharge().then((a) => a?.key ?? null, (err) => { lively.log.warn("담당 에이전트를 읽지 못해 할당된 AI 계정 없이 고른다", { err }); return null; });

/** 증류가 켜져 있는데 아직 한 번도 돌지 않았고, 담당을 정한 적도 없나. 이미 증류하던 웍스는 여기에 들지 않는다. */
const UNSTARTED = `EXISTS (SELECT 1 FROM org_cron WHERE enabled AND action IN ('distill_sources_headless', 'classify_knowledge_headless'))
  AND NOT EXISTS (SELECT 1 FROM org_distill_agent) AND NOT EXISTS (SELECT 1 FROM org_distiller_seen) AND NOT EXISTS (SELECT 1 FROM org_stranded_seen)
  AND NOT EXISTS (SELECT 1 FROM org_classifier_seen) AND NOT EXISTS (SELECT 1 FROM knowledge_source) AND NOT EXISTS (SELECT 1 FROM org_task WHERE exec_profile = 'context')`;
/** 새 웍스의 증류는 기본 에이전트가 맡고 시작한다. 이미 증류하던 웍스의 담당은 관리자가 정한다. 던지지 않는다. */
export async function startWithDefault(): Promise<void> {
  try {
    await orNone(undefined, async () => {
      if (!(await itemsPool.query(`SELECT 1 WHERE ${UNSTARTED}`)).rows.length || !(await lively.agents.agentRecordEnabled())) return;
      const agent = await lively.agents.readDefaultAgent();
      if (agent?.stage !== "working") return;
      const made = await itemsPool.query(`INSERT INTO org_distill_agent(id, agent_key, set_by) SELECT 1, $1, 'system' WHERE ${UNSTARTED} ON CONFLICT DO NOTHING RETURNING id`, [agent.key]);
      if (made.rows.length) await audit("org_distill_agent", "1", "insert", null, { agent_key: agent.key }, undefined, "distill-agent");
    });
  } catch (err) { lively.log.warn("새 웍스의 증류를 기본 에이전트에 맡기지 못했다 — 정비가 다시 한다", { err }); }
}
/** 이번에 낼 배치를 맡을 에이전트. */
export async function agentForRun(): Promise<string | null> { await startWithDefault(); return agentKeyInCharge(); }

/** 멈춰 있는 담당 에이전트 — 있으면 기본 업무도 쉰다. 못 읽으면 쉬지 않는다(증류를 멈추는 쪽이 더 나쁘다). */
export async function pausedAgent(): Promise<InCharge | null> {
  try {
    const a = await agentInCharge();
    return a?.stage === "retired" || a?.stage === "paused" && (await lively.agents.agentRecordEnabledSafe()) ? a : null;
  } catch (err) { lively.log.warn("담당 에이전트를 읽지 못해 그대로 증류한다", { err }); return null; }
}

/** 살아 있는 업무(행 별명 t) — 켜져 있거나, 저절로 멈춰 제 몫을 붙들고 있다. 폐지된 재분류 모드는 켜져 있어도 하는 일이 없다. */
const HOLDS = `(t.enabled OR COALESCE(t.last_summary->'auto_disabled' = 'true'::jsonb, false))`;
export const LIVE_DUTY: Record<DutyTable, string> = { org_distiller: HOLDS, org_classifier: `(${HOLDS} AND t.target <> 'low_confidence')` };
/** 기본 업무(맡은 증류기가 없는 자료를 기본 기준으로 정리)가 있나 — 증류 정기 작업이 켜져 있으면 있다. */
export const DEFAULT_DUTY = `EXISTS (SELECT 1 FROM org_cron WHERE enabled AND action IN ('distill_sources', 'distill_sources_headless'))`;

/** 이 에이전트가 맡은 일. 기본 업무는 증류 정기 작업이 켜져 있고 워크스페이스의 증류를 맡았을 때 있다. */
export const dutiesOf = (agent: string): Promise<AgentDuty[]> => orNone([], async () => {
  const label = `COALESCE(NULLIF(btrim(t.label), ''), t.key)`, login = `(NOT t.enabled AND t.last_summary->>'auto_disabled_reason' IS DISTINCT FROM $2)`;
  const { rows } = await itemsPool.query(`
    SELECT 1 AS part, t.priority, t.id, 'distiller:' || t.key AS key, ${label} AS label, ${LIVE_DUTY.org_distiller} AS on, ${login} AS login, NULL::text AS note, t.key AS lane FROM org_distiller t WHERE t.agent_key = $1
    UNION ALL
    SELECT 2, t.priority, t.id, 'category:' || t.key, ${label}, ${LIVE_DUTY.org_classifier}, ${login}, '카테고리 붙이기', t.key FROM org_classifier t WHERE t.agent_key = $1
    UNION ALL
    SELECT 3, 0, 0, 'default', '남은 자료를 기본 기준으로 정리', true, false, NULL, NULL
     WHERE EXISTS (SELECT 1 FROM org_distill_agent WHERE id = 1 AND agent_key = $1) AND ${DEFAULT_DUTY}
    ORDER BY part, priority DESC, id`, [agent, HELD_BY_AGENT]);
  return (rows as Array<{ key: string; label: string; on: boolean; login: boolean; note: string | null; lane: string | null }>).map((r) => ({
    key: r.key, label: r.label, on: r.on, ...(r.note ? { note: r.note } : {}), ...(r.on && r.login ? { stopped: "실행 계정의 로그인이 끊겨 멈춤" } : {}),
    href: "#/context/distill" + (r.key.startsWith("distiller:") ? "/" + encodeURIComponent(r.lane!) : ""),
  }));
});

/** 담당 에이전트의 단계에 업무를 맞춘다. 몇 번을 불러도 같다. */
export async function settleDuties(): Promise<void> {
  const agentsOn = await lively.agents.agentRecordEnabled();
  await orNone(undefined, async () => {
    let changed = 0;
    for (const table of DUTY_TABLES) {
      const hold = agentsOn && await itemsPool.query(
        dutyUpdate[table] + `enabled = false, updated_at = now(),
                last_summary = (CASE WHEN jsonb_typeof(t.last_summary) = 'object' THEN t.last_summary ELSE '{}'::jsonb END) || $1::jsonb
           FROM agent a WHERE a.key = t.agent_key AND a.stage IN ('paused','retired') AND t.enabled RETURNING t.id`,
        [JSON.stringify({ auto_disabled: true, auto_disabled_reason: HELD_BY_AGENT })]);
      const resume = await itemsPool.query(
        dutyUpdate[table] + `enabled = true, updated_at = now(), last_summary = t.last_summary - 'auto_disabled' - 'auto_disabled_reason'
          WHERE NOT t.enabled AND t.last_summary->'auto_disabled' = 'true'::jsonb AND t.last_summary->>'auto_disabled_reason' = $1
            AND NOT (EXISTS (SELECT 1 FROM agent a WHERE a.key = t.agent_key AND (a.stage = 'retired' OR ($2::boolean AND a.stage = 'paused')))) RETURNING t.id`, [HELD_BY_AGENT, agentsOn]);
      for (const [rows, enabled] of [[hold ? hold.rows : [], false], [resume.rows, true]] as Array<[Array<{ id: unknown }>, boolean]>) {
        changed += rows.length;
        for (const r of rows) await audit(table, String(r.id), "update", { enabled: !enabled }, { enabled, why: HELD_BY_AGENT }, undefined, "distill-agent");
      }
    }
    if (changed) { bumpCoverageVersion(); lively.log.info("담당 에이전트의 단계에 맞춰 증류 업무를 쉬게 하거나 다시 켰다", { duties: changed }); }
  });
}

/**
 * 방금 저장한 업무를 담당 에이전트에게 맡긴다. 저장은 이미 끝났으므로 실패해도 던지지 않는다(정비가 다시 잇는다).
 *  쉬는 업무는 이미 꺼져 있어, 저장 화면이 늘 함께 보내는 «꺼짐» 과 끄라는 말을 값으로는 가를 수 없다. 켜고 끔만 보낸 저장을 끄라는 말로 읽는다
 *  (reset_seen: false 는 도구가 늘 채우는 기본값이라 보낸 것으로 세지 않는다).
 */
export async function takeOn(table: DutyTable, id: number, input: object): Promise<void> {
  try {
    await orNone(undefined, async () => {
      const sent = Object.entries(input).filter(([k, v]) => v !== undefined && k !== "id" && k !== "key" && !(k === "reset_seen" && v === false));
      if (sent.length === 1 && sent[0][0] === "enabled" && sent[0][1] === false) {
        await itemsPool.query(dutyUpdate[table] + `last_summary = last_summary - 'auto_disabled' - 'auto_disabled_reason' WHERE id = $1 AND last_summary->>'auto_disabled_reason' = $2`, [id, HELD_BY_AGENT]);
      }
      await itemsPool.query(dutyUpdate[table] + `agent_key = d.agent_key FROM org_distill_agent d WHERE t.id = $1 AND t.agent_key IS NULL AND d.id = 1`, [id]);
    });
    await settleDuties();
  } catch (err) { lively.log.warn("저장한 증류 업무를 담당 에이전트에 잇지 못했다 — 정비가 다시 잇는다", { err }); }
}
