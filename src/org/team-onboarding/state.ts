// 팀 랜딩 온보딩 — 진행 기록(#6584). 어느 걸음까지 했나 · 첫 인사를 올렸나 · 끝났나.
//  값은 org_runtime_config.team_onboarding 한 칸이다(워크스페이스마다 한 행 · agent_record 와 같은 까닭으로 따로 읽고 쓴다 — v6/record/enabled.ts 머리말).
//  ⚠ 문이 아니다 — «대상인가» 는 계정 서버의 표시다(flag.ts). 이 기록은 다시 불렀을 때 끝난 걸음을 건너뛰고, 인사를 한 번만 올리고,
//   끝난 뒤에는 다시 돌지 않게 하는 데만 쓴다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";

/** 걸음 이름 — 도구가 도는 차례 그대로. */
export const TEAM_ONBOARDING_STEPS = ["agent_record", "agent", "bridge", "greeting"] as const;
export type TeamOnboardingStep = (typeof TEAM_ONBOARDING_STEPS)[number];

export interface TeamOnboardingState {
  /** 걸음마다 끝난 시각(ISO) — 있으면 그 걸음은 다시 하지 않는다. */
  steps: Partial<Record<TeamOnboardingStep, string>>;
  agent_key: string | null;
  bridge_id: string | null;
  /**
   * 첫 인사 — 올리기 **전에** 자리를 잡는다(claimed_at). 올라갔으면 ts 가 붙는다. 올라갔는지 모르는 채(시간 초과 · 연결 끊김) 끝났으면
   *  자리만 남는다 — 그때는 다시 올리지 않는다(같은 인사가 두 번 올라가는 것보다 사람이 채널을 한 번 보는 쪽이 낫다).
   */
  greeting: { channel: string; claimed_at: string; ts: string | null; by: string } | null;
  started_at: string | null;
  started_by: string | null;
  done_at: string | null;
  done_by: string | null;
}

export const EMPTY_TEAM_ONBOARDING: TeamOnboardingState = Object.freeze({
  steps: {}, agent_key: null, bridge_id: null, greeting: null, started_at: null, started_by: null, done_at: null, done_by: null,
}) as TeamOnboardingState;

const NOT_INSTALLED: ReadonlySet<string> = new Set(["42703", "42P01"]);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** (순수) DB 의 값 → 기록. 모르는 꼴은 빈 기록으로 접는다(손으로 고친 행에도 깨지지 않게). */
export function teamOnboardingStateOf(raw: unknown): TeamOnboardingState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_TEAM_ONBOARDING, steps: {} };
  const o = raw as Record<string, unknown>;
  const steps: TeamOnboardingState["steps"] = {};
  const rs = o.steps && typeof o.steps === "object" && !Array.isArray(o.steps) ? (o.steps as Record<string, unknown>) : {};
  for (const k of TEAM_ONBOARDING_STEPS) { const at = str(rs[k]); if (at) steps[k] = at; }
  const g = o.greeting && typeof o.greeting === "object" && !Array.isArray(o.greeting) ? (o.greeting as Record<string, unknown>) : null;
  const greeting = g && str(g.channel) && str(g.claimed_at)
    ? { channel: str(g.channel)!, claimed_at: str(g.claimed_at)!, ts: str(g.ts), by: str(g.by) ?? "" } : null;
  return {
    steps, agent_key: str(o.agent_key), bridge_id: str(o.bridge_id), greeting,
    started_at: str(o.started_at), started_by: str(o.started_by), done_at: str(o.done_at), done_by: str(o.done_by),
  };
}

/** 지금 기록 — 칸 · 표가 아직 없는 DB(롤 창)와 시작한 적 없는 워크스페이스는 빈 기록. 그 밖의 읽기 실패는 던진다. */
export async function readTeamOnboarding(): Promise<TeamOnboardingState> {
  try {
    const r = await itemsPool.query(`SELECT team_onboarding FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return teamOnboardingStateOf((r.rows[0] as { team_onboarding?: unknown } | undefined)?.team_onboarding);
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return { ...EMPTY_TEAM_ONBOARDING, steps: {} };
    throw e;
  }
}

/**
 * 기록의 꼭대기 칸 몇 개를 덮는다(설정 행이 없으면 만든다) — 나머지 칸은 그대로다. 걸음 · 인사 칸은 아래 전용 함수가 쓴다
 *  (통째로 덮으면 그 사이 잡힌 인사 자리를 지운다).
 */
export async function patchTeamOnboarding(patch: Partial<Pick<TeamOnboardingState, "agent_key" | "bridge_id" | "started_at" | "started_by" | "done_at" | "done_by">>): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, team_onboarding) VALUES(1, $1::jsonb)
     ON CONFLICT (tenant_id, id) DO UPDATE SET team_onboarding = COALESCE(org_runtime_config.team_onboarding, '{}'::jsonb) || EXCLUDED.team_onboarding`, [JSON.stringify(patch)]);
}

/** 걸음 하나가 끝났다고 적는다 — 다른 걸음 · 다른 칸은 그대로. */
export async function markTeamOnboardingStep(step: TeamOnboardingStep, at: string): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, team_onboarding) VALUES(1, jsonb_build_object('steps', $1::jsonb))
     ON CONFLICT (tenant_id, id) DO UPDATE SET team_onboarding = jsonb_set(
       COALESCE(org_runtime_config.team_onboarding, '{}'::jsonb), '{steps}',
       COALESCE(org_runtime_config.team_onboarding->'steps', '{}'::jsonb) || $1::jsonb, true)`, [JSON.stringify({ [step]: at })]);
}

/**
 * 첫 인사의 자리를 잡는다 — **한 번만** 잡힌다(조건부 갱신 한 문장). 잡았으면 true, 이미 누가 잡았으면 false.
 *  두 호출이 겹쳐도 인사가 두 번 올라가지 않게 올리기 전에 이 자리를 먼저 잡는다.
 */
export async function claimGreeting(g: { channel: string; by: string; at: string }): Promise<boolean> {
  const claim = JSON.stringify({ channel: g.channel, claimed_at: g.at, ts: null, by: g.by });
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_runtime_config
        SET team_onboarding = jsonb_set(COALESCE(team_onboarding, '{}'::jsonb), '{greeting}', $1::jsonb, true)
      WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}
        AND (team_onboarding IS NULL OR team_onboarding->'greeting' IS NULL OR team_onboarding->'greeting' = 'null'::jsonb)`, [claim]);
  return (r.rowCount ?? 0) > 0;
}

/** 잡은 자리를 놓는다 — 슬랙이 «안 받았다» 고 분명히 답했을 때만(다시 부르면 올릴 수 있게). 모르는 실패에는 부르지 않는다. */
export async function releaseGreeting(): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `UPDATE org_runtime_config SET team_onboarding = team_onboarding - 'greeting'
      WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR} AND team_onboarding IS NOT NULL`);
}

/** 올라간 인사의 ts 를 적는다(잡아 둔 자리에). */
export async function setGreetingTs(ts: string | null): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `UPDATE org_runtime_config SET team_onboarding = jsonb_set(team_onboarding, '{greeting,ts}', to_jsonb($1::text), true)
      WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR} AND team_onboarding->'greeting' IS NOT NULL AND team_onboarding->'greeting' <> 'null'::jsonb`, [ts ?? ""]);
}
