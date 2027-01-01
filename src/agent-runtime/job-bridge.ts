// 작업 컨테이너의 작업(agent-jobs) 쪽에서 에이전트 실행을 묻는 자리(#6667) — 돌려도 되나 · 판의 env · 도구 토큰 · 끝 알림.
//  agent-jobs/live.ts 가 이 함수들만 부른다. 대화 실행의 작업은 구간 번호(org_agent_job.run_segment)로, 등록 에이전트의 작업은 record_agent 로 알아본다.
import { dataStores } from "../db/data-stores.js";
import { logger } from "../log.js";
import { runnerMeasurements } from "./execution-evidence.js";
import { accessOnlyCodexAuth, parseCodexAuth } from "../org/credentials/codex-auth.js";
import type { AgentJobRow } from "../agent-jobs/store.js";
import { preparedSettings, type PreparedSettings } from "../agent-jobs/prepared.js";
import { agentJobMcpOnly, agentJobNode, agentJobRecordAgent, agentJobRunSegment, agentJobSharedSeat } from "../agent-jobs/store.js";
import { CONFIG_DIR_PLACEHOLDER, TOKEN_UNTIL_ENV, type RunnerJob } from "../agent-jobs/runner.js";
import { itemsPool, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import type { AgentAccounts } from "./account.js";
import { accountOfJob, failureText } from "./job-executor.js";
import type { KitAbility, RunSkill } from "./contract.js";
import { doingText, inId, outId } from "./plan.js";
import { policyPort } from "./ports.js";
import type { Runtime } from "./runtime.js";
import { getRun, getSegment, setProxyToken } from "./store.js";

type HomeFile = NonNullable<RunnerJob["home"]>[number];
type Job = Pick<AgentJobRow, "id" | "account_kind" | "account_member" | "harness">;
const accountOf = async (job: Job): Promise<ReturnType<typeof accountOfJob>> => accountOfJob(job, job.account_kind === "subscription" && (await agentJobSharedSeat(job.id)));

/** 이 에이전트 작업을 아직 돌려도 되나 — 그 계정의 할당이나 승격이 풀렸거나 주인이 나갔으면 던진다(배차 직전 · 도는 동안 감시가 부른다). lending = 토큰을 주기 직전. */
export async function assertAccountStillAllowed(job: Job, agentKey: string, accounts: Pick<AgentAccounts, "stopReason">, lending = false): Promise<void> {
  const seg = await segmentOfJob(job.id), run = seg ? await getRun(itemsPool, inId("r", seg.runId)!) : null;
  const why = await accounts.stopReason({ agentKey, account: await accountOf(job), requester: run?.requester ?? null, ...(lending ? { lending } : {}) });
  if (why) throw new HttpError(409, why);
}

/**
 * 구독으로 도는 홈 없는 작업의 판 env — 그 계정의 접근 토큰만 빌리고 설정 폴더는 비어 있다. 토큰은 판의 하네스 env 에만 있고 작업 행 · 명령줄 · 로그에 남지 않는다.
 *  빌리지 못하면 던진다(그 작업은 돌지 않는다) — 다른 계정이나 공용 키로 바꾸지 않는다.
 */
export async function leasedEnv(memberId: string, lease: (memberId: string) => Promise<string | null>, until: number | null = null): Promise<Record<string, string>> {
  const token = await lease(memberId);
  if (!token) throw new Error("AI 연결 필요 — 지정한 계정의 Claude 로그인을 빌리지 못했습니다");
  return {
    CLAUDE_CODE_OAUTH_TOKEN: token, ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_BASE_URL: "", CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER,
    DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    //  몇 시간짜리 토큰이면 끝나는 때를 판에 알린다 — 그 전에 새 토큰을 청한다(runner TOKEN_UNTIL_ENV).
    ...(until !== null ? { [TOKEN_UNTIL_ENV]: String(until) } : {}),
  };
}

/** 코덱스 실행 전용. 갱신 자격과 API 키는 내보내지 않는다. 만료 전에 끝낼 수 없는 작업은 시작하지 않는다. */
export function codexScheduleEnv(raw: string | undefined, timeoutSec: number, now = Date.now()): Record<string, string> {
  const info = parseCodexAuth(raw);
  const auth = info?.mode === "chatgpt" && raw ? JSON.parse(raw) : null;
  const t = auth?.tokens;
  if (auth?.auth_mode !== "chatgpt" || typeof t?.id_token !== "string" || !t.id_token || !info?.accessExp || info.accessExp <= now + (timeoutSec + 60) * 1000) {
    throw new Error("환경설정의 AI 계정에서 ChatGPT 에 다시 로그인해 주세요. 작업이 끝날 때까지 유효한 로그인이 필요합니다.");
  }
  return {
    CODEX_HOME: CONFIG_DIR_PLACEHOLDER,
    LVLY_JOB_CODEX_AUTH: accessOnlyCodexAuth(raw)!,
    OPENAI_API_KEY: "", CODEX_API_KEY: "", OPENAI_BASE_URL: "", CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "",
  };
}

/** 대화 실행의 작업이면 그 구간. 아니면 null. */
export async function segmentOfJob(jobId: number): Promise<{ segmentId: number; runId: string } | null> {
  const id = await agentJobRunSegment(jobId);
  const s = id === null ? null : await getSegment(itemsPool, id);
  return s ? { segmentId: s.id, runId: outId("r", s.run_id) } : null;
}
/** 이 작업의 도구 토큰 — 신원 모듈이 그 실행에 정한 신원과 지금의 도구 상한으로 굽는다. */
export async function mintConversationToken(runId: string, ttlSec: number, session?: string | null) {
  const execution = await (await import("./transfer-control.js")).executionBinding(runId, session);
  return policyPort().mintRunToken({ runId, ttlSec, ...(execution ? { execution } : {}) });
}

/** 중복 통지와 종료 뒤에 늦게 온 응답으로 앞서 기록한 구간을 바꾸지 않는다. */
export async function recordPreparedJob(jobId: number, report: PreparedSettings): Promise<void> {
  const data = preparedSettings.parse(report);
  await dataStores.agents(itemsPool).query(`UPDATE org_agent_run_segment s SET applied_settings=$2::jsonb
    || jsonb_strip_nulls(jsonb_build_object('configuredModel',j.model, 'effort',j.effort,
         'location',CASE WHEN j.node_id IS NULL THEN 'workspace' ELSE 'node' END))
    FROM org_agent_job j WHERE j.id=$1 AND j.run_segment=s.id AND j.tenant_id=s.tenant_id
      AND j.status='running' AND s.state IN ('starting','running') AND s.applied_settings IS NULL`,
    [jobId, JSON.stringify(data)]);
}

/** 이미 인증한 구간에 한해, 청구액과 구분되는 실행기 보고 수치를 보존한다. */
export async function recordJobMeasurements(job:Pick<AgentJobRow,"id"|"result">,db:Db=itemsPool):Promise<void> {
  if (!job.result) return;
  const measurements = runnerMeasurements(job.result);
  if (!Object.keys(measurements).length) return;
  await dataStores.agents(db).query(`UPDATE org_agent_run_segment s
    SET applied_settings=s.applied_settings || $2::jsonb
    FROM org_agent_job j WHERE j.id=$1 AND j.run_segment=s.id AND j.tenant_id=s.tenant_id
      AND j.status IN ('done','failed','canceled','timeout') AND j.result IS NOT NULL
      AND s.applied_settings->'received'='true'::jsonb AND NOT (s.applied_settings ? 'measured')`,
    [job.id,JSON.stringify({ ...measurements, measured:true })]);
}

/** 준비만 마치고 응답이 유실된 경우와 구분한다. 여러 콜백이 겹쳐도 한 번만 확정한다. */
export async function confirmPreparedJob(jobId: number, db: Db = itemsPool): Promise<void> {
  const changed = await dataStores.agents(db).query(`UPDATE org_agent_run_segment s
    SET applied_settings = s.applied_settings || '{"received":true}'::jsonb
    FROM org_agent_job j WHERE j.id=$1 AND j.run_segment=s.id AND j.tenant_id=s.tenant_id
      AND j.status='running' AND s.state IN ('starting','running')
      AND s.applied_settings IS NOT NULL AND NOT (s.applied_settings ? 'received')`,[jobId]);
  if (!changed.rowCount) {
    await dataStores.agents(db).query(`UPDATE org_agent_job
      SET standalone_settings=standalone_settings || '{"received":true}'::jsonb
      WHERE id=$1 AND run_segment IS NULL AND status='running'
        AND standalone_settings IS NOT NULL AND NOT (standalone_settings ? 'received')`, [jobId]);
  }
}
/**
 * 스킬의 설명을 모두 합쳐 이만큼까지 싣는다 — 설명은 모든 요청에 실리고 본문은 부를 때만 온다. 고르게 나눠 자른다(하네스에 맡기면 뒤의 스킬은 이름만 남는다).
 *  실측(2026-12-21, 매니지드 QA · claude 2.1.351): 자르지 않으면 기본 스킬만으로 4만 자가 매번 실렸다.
 */
export const SKILL_LISTING_CHARS = 6000;
/** 스킬 → 판이 깔 파일. 이름과 설명만 머리글로 싣는다. 사람의 작업 세션을 보고 쓴 절차도 있어, 내장 도구가 없는 실행이면 여기에 없는 도구를 만났을 때 할 일을 앞에 적는다. */
export function skillFiles(skills: readonly RunSkill[], computer = false): Array<{ path: string; text: string }> {
  const max = Math.max(60, Math.min(600, Math.floor(SKILL_LISTING_CHARS / Math.max(skills.length, 1))));
  const short = (d: string): string => { const t = d.replace(/\s+/g, " ").trim(); return t.length <= max ? t : `${t.slice(0, max - 1)}…`; };
  return skills.map((s) => ({ path: `skills/${s.id}/SKILL.md`, text: `---\nname: ${JSON.stringify(s.id)}\ndescription: ${JSON.stringify(short(s.description))}\n---\n\n${computer ? "" : `${NO_TOOLS_HERE}\n\n`}${s.body.trim()}\n` }));
}
const NO_TOOLS_HERE = "(이 실행에는 셸 · 파일 · 웹 도구가 없다. 아래 절차가 그것을 시키면 라이블리 도구로 할 수 있는 단계만 하고, 하지 못한 단계는 답에 적는다.)";
/**
 * 대화 실행의 작업에 깔 것 — 그 실행의 신원에 배정된 스킬. 컴퓨터를 쓰는 실행이면 서브에이전트 · 커맨드 · 훅과 브라우저도.
 *  내장 도구가 없는 실행에는 스킬만 온다(서브에이전트 · 커맨드 · 훅은 셸과 파일을 전제로 쓴 것이다). 훅을 부르지 못하는 AI 도구면 기본값으로 온 훅은 빼고 left 에 적는다.
 */
export async function conversationKit(jobId: number, can: KitAbility = { hooks: true }): Promise<{ files: Array<{ path: string; text: string }>; hooks: Record<string, unknown> | null; browser: { keep: boolean } | null; home?: HomeFile[]; left?: string[] }> {
  const s = await segmentOfJob(jobId);
  if (!s) return { files: [], hooks: null, browser: null };
  const p = policyPort(), computer = !(await agentJobMcpOnly(jobId));
  if (!computer) return { files: skillFiles(await p.runSkills(s.runId, can)), hooks: null, browser: null };
  // 스킬을 고른 뒤 배정이 바뀌어 짝훅만 빠지지 않도록 같은 조회에서 만든 묶음을 쓴다.
  const more = (await p.runKit?.(s.runId, can, { includeSkills:true })) ?? { files: [], hooks: null };
  const skills = skillFiles(more.skills ?? await p.runSkills(s.runId, can), true);
  //  git 자격은 홈이 새로 만들어지는 컨테이너에만 넘긴다 — 노드의 홈은 사람의 것이고, 거기에는 그 컴퓨터에 이미 있는 자격이 있다.
  const [{ memberOfAgentKey }, { gitHomeFiles }] = await Promise.all([import("../v6/record/agent-member.js"), import("../org/credentials/git-credential-materialize-gateway.js")]);
  const member = (await agentJobNode(jobId)) ? null : await memberOfAgentKey(await agentJobRecordAgent(jobId));
  //  앱이 부탁한 일에는 자격을 싣지 않는다 — 답을 앱이 받아 가므로 부탁 글로 토큰을 꺼낼 수 있다(capabilities/agent-git). 실행이 없으면 싣지 않고, 읽다가 실패하면 그 작업이 뜨지 않는다.
  const run = member ? await getRun(itemsPool, inId("r", s.runId)!) : null, keys = !!run && run.requester.trigger !== "app_call";
  return { files: [...skills, ...more.files], hooks: more.hooks, browser: { keep: true }, ...(more.left?.length ? { left: more.left } : {}), ...(member ? { home: await gitHomeFiles(member, keys) } : {}) };
}
/** 공용 키로 도는 구간의 프록시 토큰을 새로 달고 그 env 를 준다. */
export async function conversationProxyEnv(segmentId: number, at: { gateway: string; workspace: string | null }): Promise<Record<string, string>> {
  const [{ newProxyToken }, { proxyEnv }] = await Promise.all([import("../ai-runs/live.js"), import("../ai-runs/service.js")]);
  const t = newProxyToken();
  if (!(await setProxyToken(segmentId, t.hash))) throw new Error("끝난 구간입니다");
  return proxyEnv(t.token, at);
}

export async function tickConversation(jobId: number, t: { read: number[]; tool: string | null; take: boolean; draft?: string[] }, rt: Pick<Runtime, "segmentTick">): Promise<Array<{ id: number; text: string }>> {
  return (await rt.segmentTick(String(jobId), { read: t.read, doing: t.tool ? doingText(t.tool) : null, take: t.take, draft: t.draft })).inputs;
}

/** 판의 마지막 보고를 받았다 — 에이전트 작업이면 계정의 막힘을 적고(지우고), 대화 실행이면 곧바로 답을 내보낸다. */
export async function jobReported(job: AgentJobRow, rt: Pick<Runtime, "segmentEnded">, accounts: Pick<AgentAccounts, "note">): Promise<void> {
  try { await recordJobMeasurements(job); }
  catch { logger.warn({ job: job.id }, "[agent-job] 구간의 모델과 사용량을 기록하지 못했습니다"); }
  if (await agentJobRecordAgent(job.id)) await accounts.note(await accountOf(job), { ok: job.status === "done", text: failureText(job) });
  await rt.segmentEnded(String(job.id));
}
