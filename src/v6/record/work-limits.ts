// 업무·호출 미리보기와 실행이 작업 실행기와 같은 웍스 정책을 사용한다.
import { timeoutSecOf } from "../../agent-jobs/plan.js";
import { PLAIN_SETUP, type RunSetup } from "../../agent-runtime/contract.js";
import type { SettingLayer } from "../../agent-runtime/setting-fields.js";
import { effectiveSettings } from "../../agent-runtime/settings.js";
import { settingsRevision } from "../../agent-runtime/settings-report.js";
import { applyWorkSettings, workModelIssue, workNode, type WorkSettings } from "../../agent-runtime/work-settings.js";
import { normalizedTiming, type TriggerSpec } from "../../agent-runtime/work-trigger.js";
import { effectiveAgentJobPolicy, resolveAgentJobPolicy } from "../../org/policies/agent-job-policy.js";
import type { Routine } from "./agent-spec.js";
import { nodeUsable, runChoiceOf } from "./run-setup.js";
import { fail, type Q, type Row } from "./service.js";

export async function checkWorkNode(sponsor:string, node:string):Promise<void> {
  if (node==="workspace") return;
  if (!workNode.safeParse(node).success) return fail("invalid","실행할 컴퓨터를 다시 골라 주세요.");
  const actual=await (await import("../../node/store.js")).getNode(node.slice(5));
  if (!actual || !nodeUsable(actual,sponsor)) return fail("invalid","책임자가 현재 사용할 수 없는 컴퓨터입니다. 웍스나 다른 컴퓨터를 골라 주세요.");
}

// 앱이 보낸 사건 본문은 넣지 않는다. 서버가 판을 확인한 규칙을 미리보기와 실행에서 같이 쓴다.
export function routineSettings(base: RunSetup, duty?: Routine | null, rule?: TriggerSpec, cause?:string): WorkSettings {
  const work = applyWorkSettings(base, duty?.key ?? null, duty?.execution, duty?.timeout_min, rule?.execution);
  if (!duty) return work;
  const { layers } = work;
  layers.duty = { ...layers.duty, dutyEnabled: duty.enabled !== false, dutyState:"active", task:duty.task_md,
    ...(duty.task_id ? {project:"task:"+duty.task_id} : {}) };
  if (rule) {
    const { delaySeconds, retries, queueTimeoutSec, backoff } = normalizedTiming(rule);
    layers.product = { provenance:"proven",
      ...(rule.queue_timeout_sec === undefined ? { queueTimeoutSec } : {}),
      ...(rule.retry_seconds === undefined ? { backoff } : {}),
    };
    layers.trigger = {
      ...layers.trigger, triggerEnabled: rule.enabled, trigger: rule.kind === "request" ? "app_call" : "event",
      source: rule.app, event: rule.name, filter: rule.match, delaySeconds, retries,
      target:rule.duty, triggerState:"active", provenance:"proven",
      ...(rule.description ? {description:rule.description} : {}),
      ...(rule.active_window ? {activeWindow:rule.active_window} : {}),
      ...(rule.exceptions?.length ? {exceptions:rule.exceptions} : {}),
      ...(rule.debounce_seconds ? {debounce:rule.debounce_seconds} : {}),
      ...(rule.depends_on ? {dependsOn:{duty:rule.depends_on}} : {}),
      ...(rule.mapping ? {mapping:rule.mapping} : {}),
      ...(rule.dedupe_fields?.length ? {dedupeBy:rule.dedupe_fields.join(",")} : {}),
      ...(rule.dedupe_seconds != null ? {dedupeSeconds:rule.dedupe_seconds} : {}),
      ...(rule.priority != null ? {priority:String(rule.priority)} : {}),
      ...(rule.max_depth != null ? {maxDepth:rule.max_depth} : {}),
      ...(rule.queue_timeout_sec !== undefined ? { queueTimeoutSec } : {}),
      ...(rule.retry_seconds !== undefined ? { backoff } : {}),
    };
  } else if (duty.cron && (!cause || cause === "schedule")) {
    layers.trigger = { ...layers.trigger, schedule: duty.cron, trigger:"schedule", target:duty.key, triggerEnabled: duty.enabled !== false };
  }
  return { ...work, effective: effectiveSettings(layers) };
}

export function proposedWorkSettings(agent: Row, duty?: Routine | null, rule?: TriggerSpec) {
  return routineSettings({ ...PLAIN_SETUP, ...runChoiceOf(agent.run_setup) }, duty, rule);
}

const resumingAgent = (agent: Row, previous?: Row) =>
  (previous?.stage === "paused" || previous?.stage === "retired") &&
  ["learning","probation","working"].includes(agent.stage);

// 기존 에이전트의 다른 업무를 변경할 때는 그대로 남아 있던 구판의 조합까지 한꺼번에 고치도록 요구하지 않는다.
// 다시 켜거나 모델·읽기 전용·훅을 바꾸는 경우와 새 호출을 등록하는 경우는 새로 검사한다.
function unchangedWorkModel(agent: Row, duty: Routine, previous?: Row) {
  if (resumingAgent(agent,previous)) return false;
  const old = (previous?.routines as Routine[] | undefined)?.find(d => d.key === duty.key);
  return !!old && old.enabled !== false && old.execution?.readOnly === duty.execution?.readOnly &&
    JSON.stringify(old.execution?.hooks) === JSON.stringify(duty.execution?.hooks) &&
    old.execution?.node === duty.execution?.node &&
    old.execution?.resources?.memoryMb === duty.execution?.resources?.memoryMb &&
    runChoiceOf(previous?.run_setup).node === runChoiceOf(agent.run_setup).node &&
    old.execution?.model === duty.execution?.model &&
    (!!duty.execution?.model || runChoiceOf(previous?.run_setup).model === runChoiceOf(agent.run_setup).model);
}

export function checkedWorkSettings(agent: Row, duty: Routine, rule?: TriggerSpec, previous?: Row) {
  const work = proposedWorkSettings(agent,duty,rule);
  const issue = workModelIssue(work);
  if (duty.enabled !== false && issue && !unchangedWorkModel(agent,duty,previous)) return fail("invalid", issue);
  return work;
}

/** 에이전트 정의와 확정은 업무가 없는 경우에도 기본 모델을 확인한다. */
export function checkAgentModels(agent: Row, previous?: Row) {
  const model = runChoiceOf(agent.run_setup).model;
  if (resumingAgent(agent,previous) || runChoiceOf(previous?.run_setup).model !== model) {
    const issue = workModelIssue(proposedWorkSettings(agent));
    if (issue) fail("invalid",issue);
  }
  for (const duty of (agent.routines ?? []) as Routine[]) {
    if (duty.enabled !== false && (duty.execution?.model || model || duty.execution?.hooks?.length || duty.execution?.node || duty.execution?.resources || duty.execution?.readOnly)) checkedWorkSettings(agent,duty,undefined,previous);
  }
}

type LimitedWork = WorkSettings & { requestedTimeout?: { timeoutSec: number; source: SettingLayer } };

export async function limitedWorkSettings(work: WorkSettings, q?: Q): Promise<LimitedWork> {
  const requested = work.effective.values.timeoutSec, source = work.effective.sources.timeoutSec;
  if (!work.scope.dutyId && requested === undefined) return work;
  const policy = await effectiveAgentJobPolicy(async () => {
    // 미리보기는 이미 열린 기록 거래에서 읽는다. 실행 때는 작업 실행기와 같은 저장소를 쓴다.
    const raw = q ? (await q.one("SELECT agent_job_policy FROM org_runtime_config WHERE id=1"))?.agent_job_policy
      : await (await import("../../agent-jobs/store.js")).agentJobPolicyRow();
    return resolveAgentJobPolicy(raw);
  });
  const timeoutSec = timeoutSecOf(work.setup.timeoutMin, policy);

  // 업무와 호출 사이의 확대 금지는 원래 요청으로 먼저 판정한다. 상한을 먼저 적용하면
  // 둘 다 상한을 넘는 경우 호출이 업무보다 긴 시간을 지정해도 구분할 수 없다.
  const layers = structuredClone(work.layers);
  const limited=requested!==timeoutSec;
  if(limited) for (const layer of [layers.agent, layers.duty, layers.trigger]) if (layer) delete layer.timeoutSec;
  // 사건이 대기열에 들어가기 전 만료 시간과 실행 자리를 기다리는 시간은 각각 지킨다.
  const queueTimeoutSec=policy.queue_wait_min*60;
  layers.workspace={
    ...layers.workspace, concurrency:policy.max_running, retention:policy.transcript_keep_days,
    budget:{timeoutSec:policy.max_timeout_min*60,queueTimeoutSec,startTimeoutSec:policy.start_timeout_sec,
      silentSec:policy.silent_sec},
    ...(limited ? {timeoutSec}:{}),
    ...(layers.trigger?.queueTimeoutSec===undefined && layers.product?.queueTimeoutSec===undefined ? {queueTimeoutSec}:{}),
    ...(policy.memory_max_mb>0 ? {resources:{memoryMb:policy.memory_max_mb}} : {}),
  };
  // 시간 제한과 강제 예산을 두 번 입력하지 않는다. 실행기에서 같은 초 단위 상한이 적용된다.
  if (source && !limited && source !== "workspace" && layers[source]) {
    layers[source].budget={...(layers.workspace.budget as Record<string, number>),timeoutSec};
  }
  const applied = { ...work, layers, effective: effectiveSettings(layers) };
  // 미지정은 실행기에 그대로 넘긴다. 단건 요청의 시간을 웍스 기본값으로 제한하지 않는다.
  if (!limited || typeof requested !== "number" || !source) return applied;
  return { ...applied, setup:{ ...work.setup, timeoutMin:timeoutSec/60 }, requestedTimeout:{ timeoutSec:requested, source } };
}

export async function previewSettings(q: Q, work: WorkSettings | null) {
  if (!work) return { effective:null };
  const { effective, requestedTimeout } = await limitedWorkSettings(work,q);
  return { effective, settings_revision:settingsRevision(effective),
    ...(requestedTimeout ? { requested_timeout:requestedTimeout } : {}) };
}
