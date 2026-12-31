// 읽기 전용 수집은 일반 대화 도구를 받지 않는다. 허용된 커넥터 이름은 수집기가 로그인과 대조하고 게이트에서 다시 검사한다.
import type { CollectMode } from "../org/collect/collect-plan.js";
import type { CollectJob } from "../terminal/collect-run-script.js";
import { explainGuide, type Guide } from "./guidance.js";
import { settingField } from "./setting-fields.js";
import { effectiveSettings } from "./settings.js";
import { settingsReport } from "./settings-report.js";

export function collectOpening(input: CollectJob, mode: CollectMode, guide: Guide, scheduled: boolean) {
  const opening = explainGuide(guide, "collect", [], [input.prompt]);
  const text = { workspaceGuide: guide.common, purposeGuides: guide.purposes };
  const trigger = scheduled ? "schedule" : "manual";
  const settings = effectiveSettings({
    product: { identity: "member", readOnly: true, ...(guide.revision === "0" ? text : {}) },
    workspace: {
      ...(guide.revision !== "0" ? text : {}),
      tools: [], shell: [],
      // 수집 전용의 빈 목록은 로그인에 연결된 모든 커넥터다. 일반 세션의 명시적 전체 해제와 구분한다.
      ...(input.apps.length ? { apps: input.apps } : {}),
    },
    trigger: { purpose: "collect", trigger, source: "collect:" + mode },
    request: {
      harness: "claude", model: input.model, timeoutSec: input.timeoutSec,
      calls: { turns: input.maxTurns }, continuation: "new",
    },
  });
  const summary = settingsReport({settings, revision:guide.revision}, settings, {tools:0}, {
    harness: "claude", account: "subscription",
  });
  summary.decisions[settingField("prompt")!.id] = [mode === "probe" ? "request" : "enforced"];
  const settingsRevision = summary.settingsRevision!;
  const job = { ...input, settingsRevision, prompt: [opening.text, input.prompt].filter(Boolean).join("\n\n") };
  const report = {
    ...summary, settingsRevision, mode, trigger, maxTurns: input.maxTurns, delivery:"prepared" as const,
    parts: opening.parts.map(({id,source})=>({id,source})), excluded: opening.excluded,
  };
  return {job, report, opening, settings};
}

export type CollectSettings = ReturnType<typeof collectOpening>["report"];
