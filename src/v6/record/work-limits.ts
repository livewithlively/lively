// 업무·호출 미리보기와 실행이 작업 실행기와 같은 웍스 정책을 사용한다.
import { timeoutSecOf } from "../../agent-jobs/plan.js";
import { PLAIN_SETUP, type RunSetup } from "../../agent-runtime/contract.js";
import type { SettingLayer } from "../../agent-runtime/setting-fields.js";
import { effectiveSettings } from "../../agent-runtime/settings.js";
import { settingsRevision } from "../../agent-runtime/settings-report.js";
import { applyWorkSettings, workModelIssue, type WorkSettings } from "../../agent-runtime/work-settings.js";
import { normalizedTiming, type TriggerSpec } from "../../agent-runtime/work-trigger.js";
import { effectiveAgentJobPolicy, resolveAgentJobPolicy } from "../../org/policies/agent-job-policy.js";
import type { Routine } from "./agent-spec.js";
import { runChoiceOf } from "./run-setup.js";
import { fail, type Q, type Row } from "./service.js";

// 앱이 보낸 사건 본문은 넣지 않는다. 서버가 판을 확인한 규칙을 미리보기와 실행에서 같이 쓴다.
export function routineSettings(base: RunSetup, duty?: Routine | null, rule?: TriggerSpec): WorkSettings {
  const work = applyWorkSettings(base, duty?.key ?? null, duty?.execution, duty?.timeout_min, rule?.execution);
  if (!duty) return work;
  const { layers } = work;
  layers.duty = { ...layers.duty, dutyEnabled: duty.enabled !== false };
  if (rule) {
    const { delaySeconds, retries, queueTimeoutSec, backoff } = normalizedTiming(rule);
    layers.product = {
      ...(rule.queue_timeout_sec === undefined ? { queueTimeoutSec } : {}),
      ...(rule.retry_seconds === undefined ? { backoff } : {}),
    };
    layers.trigger = {
      ...layers.trigger, triggerEnabled: rule.enabled, trigger: rule.kind === "request" ? "app_call" : "event",
      source: rule.app, event: rule.name, filter: rule.match, delaySeconds, retries,
      ...(rule.queue_timeout_sec !== undefined ? { queueTimeoutSec } : {}),
      ...(rule.retry_seconds !== undefined ? { backoff } : {}),
    };
  } else if (duty.cron) {
    layers.trigger = { ...layers.trigger, schedule: duty.cron, triggerEnabled: duty.enabled !== false };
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
    if (duty.enabled !== false && (duty.execution?.model || model || duty.execution?.hooks?.length)) checkedWorkSettings(agent,duty,undefined,previous);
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
  if (requested === timeoutSec) return work;
  // 업무와 호출 사이의 확대 금지는 원래 요청으로 먼저 판정한다. 상한을 먼저 적용하면
  // 둘 다 상한을 넘는 경우 호출이 업무보다 긴 시간을 지정해도 구분할 수 없다.
  const layers = structuredClone(work.layers);
  for (const layer of [layers.agent, layers.duty, layers.trigger]) if (layer) delete layer.timeoutSec;
  layers.workspace = { ...layers.workspace, timeoutSec };
  const applied = { ...work, layers, effective: effectiveSettings(layers) };
  // 미지정은 실행기에 그대로 넘긴다. 단건 요청의 시간을 웍스 기본값으로 제한하지 않는다.
  if (typeof requested !== "number" || !source) return applied;
  return { ...applied, setup:{ ...work.setup, timeoutMin:timeoutSec/60 }, requestedTimeout:{ timeoutSec:requested, source } };
}

export async function previewSettings(q: Q, work: WorkSettings | null) {
  if (!work) return { effective:null };
  const { effective, requestedTimeout } = await limitedWorkSettings(work,q);
  return { effective, settings_revision:settingsRevision(effective),
    ...(requestedTimeout ? { requested_timeout:requestedTimeout } : {}) };
}
