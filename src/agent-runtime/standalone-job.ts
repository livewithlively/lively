// 한 번 실행하는 작업의 판정은 원래 작업에만 남긴다. 대화와 위탁은 각각의 구간에 남긴다.
import type { AgentJobRow } from "../agent-jobs/store.js";
import type { Effort } from "../agent-jobs/runner.js";
import { explainGuide, type Guide } from "./guidance.js";
import { settingField } from "./setting-fields.js";
import { effectiveSettings } from "./settings.js";
import { settingsReport } from "./settings-report.js";

interface JobOptions {
  guide: Guide | null;
  system: string | null;
  mcpOnly: boolean;
  effort: Effort | null;
  toolCeiling: string[] | null;
  toolCount?: number;
  recordAgent: string | null;
}

export function standaloneOpening(job: AgentJobRow, options: JobOptions) {
  const { system, mcpOnly, effort } = options;
  const purpose = job.app_id ? "app" : "manual";
  const identity = options.recordAgent ? "agent" : job.app_id ? "app" : "member";
  // 형식을 지켜 글만 반환하는 단발 호출은 앱이 준 원문과 형식을 그대로 유지한다.
  const guide = job.bare ? null : options.guide;
  const opening = guide ? explainGuide(guide, purpose, [], system ? [system] : []) : null;
  const guideFields = guide ? { workspaceGuide: guide.common, purposeGuides: guide.purposes } : {};
  const ceiling = job.bare ? [] : options.toolCeiling;
  const settings = effectiveSettings({
    product: { identity, isolation: "isolated", ...(guide?.revision === "0" ? guideFields : {}) },
    workspace: {
      ...(guide?.revision !== "0" ? guideFields : {}),
      ...(ceiling !== null ? { tools: ceiling } : {}),
      ...(job.bare || mcpOnly ? { shell: [] } : {}),
    },
    trigger: { purpose, trigger: purpose, source: job.app_id ? "app" : "member" },
    request: {
      harness: job.harness, ...(job.model ? { model: job.model } : {}), ...(effort ? { effort } : {}),
      ...(job.project_id ? { project: String(job.project_id) } : {}), timeoutSec: job.timeout_sec,
      continuation: job.resume_job_id ? "resume" : "new",
    },
  });
  // 도구 상한은 실제 허용 개수와 구별한다. 계정 이름과 작업 경로, 요청과 앱 지시를 복제하지 않는다.
  const tools = job.bare ? 0 : options.toolCount;
  const counts = tools === undefined ? {} : { tools };
  const summary = settingsReport({ settings, revision: guide?.revision ?? "0" }, settings, counts, {
    harness: job.harness, account: job.account_kind,
  });
  if (job.prompt) summary.decisions[settingField("prompt")!.id] = ["request"];
  const report = {
    ...summary, identity, account: job.account_kind, mcp_only: !job.bare && mcpOnly,
    ...(ceiling === null ? {} : { tool_limit: new Set(ceiling).size }),
    parts: [
      ...(opening?.parts.map(({ id, source }) => ({ id, source })) ?? []),
      ...(system ? [{ id: "앱 지시", source: "app" }] : []),
    ],
    excluded: opening?.excluded ?? [{ id: "시작 안내", reason: "single_call" }],
  };
  return { system: opening?.text ? [opening.text, system].filter(Boolean).join("\n\n") : system, report };
}

export type StandaloneJobReport = ReturnType<typeof standaloneOpening>["report"] & { received?: true };
