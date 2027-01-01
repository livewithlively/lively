// 위탁은 독립 실행용 스킬 묶음을 받지 않는다. 해당 구간에서 실제 확인할 수 있는
// 실행기·시간 상한·안내 전달 여부만 공개하고, 원문·경로·계정 번호는 저장하지 않는다.
import { z } from "zod";
import { interactiveHarness } from "./entry-settings.js";
import type { LaunchPlan } from "./launch-plan.js";
import { SETTING_FIELDS, SETTING_LAYERS } from "./setting-fields.js";
import { decided, decidedByAgent, settingsReport } from "./settings-report.js";
import { configuredFields } from "./execution-evidence.js";

const source = z.enum(SETTING_LAYERS);
const status = z.enum(["separate","absent","unsupported","resolved","enforced","adjusted"]);
export const delegatedSettings = z.object({
  kind:z.literal("delegated"),
  purpose:z.enum(["delegate","schedule","collect"]),
  guideRevision:z.string().regex(/^(?:0|[1-9][0-9]{0,14})$/),
  settingsRevision:z.string().regex(/^[a-f0-9]{24}$/),
  harness:interactiveHarness, ...configuredFields,
  timeoutSec:z.number().int().positive(),
  guideIncluded:z.boolean(),roleIncluded:z.boolean(),
  omitted:z.enum(["empty","size"]).optional(),
  sources:z.record(z.string().refine(k=>SETTING_FIELDS.some(f=>f.key===k)),source),
  decisions:z.record(z.string().regex(/^(?:[1-9][0-9]?|1[01][0-9]|120)$/),
    z.array(z.union([source,status])).min(1).max(2)),
});

/** texts — 지시에 실은 담당의 글. null 은 기본 담당을 따라 지시에 넣지 않았다는 뜻이다. 그때 역할은 대화의 시작 글이 따로 정한다. */
export function taskReport(plan:LaunchPlan, guideIncluded:boolean, texts:readonly ("role"|"workingStyle")[]|null, hasGuide:boolean) {
  const actual = guideIncluded || !hasGuide ? plan.settings.values :
    {...plan.settings.values,workspaceGuide:"",purposeGuides:{}};
  const report = settingsReport(plan,plan.settings,undefined,actual);
  return delegatedSettings.parse({
    ...report,
    // 지시와 담당의 글은 설정이 아니라 맡긴 일에 실려 있다.
    decisions:{...report.decisions,...decidedByAgent(plan.agentKey,texts ? [] : ["role"]),...decided("enforced",...(texts ?? [])),
      ...decided(plan.settings.values.purpose==="delegate" ? "request" : "enforced","prompt")},
    kind:"delegated",harness:plan.settings.values.harness,guideIncluded,roleIncluded:!!texts?.includes("role"),
    ...(!guideIncluded ? {omitted:hasGuide ? "size" : "empty"} : {}),
  });
}
