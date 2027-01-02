// 증류 앱이 코어에 내놓는 것 — 도구, 정기 작업, 코어가 알리는 사건, 코어가 묻는 조회.
//  증류 = 자료를 지식으로 만들기(증류기) · 지식에 카테고리 붙이기 · 지식 관리(관리기). 앱을 끄면 정기 작업과 사건이 멈추고, 수집과 검색은 그대로 돈다.
import type { BuiltinAppServer, EventPayload } from "../../../../src/apps/builtin-contract.js";
import type { Capability } from "../../../../src/capabilities/types.js";
import { upkeep } from "./agent/convert.js";
import { agentInCharge, dutiesOf, settleDuties } from "./agent/in-charge.js";
import { lively } from "./core.js";
import { ensureImportDistiller } from "./distill/default-on.js";
import { legacyDistillRules } from "./distill/distill-tools.js";
import { ensureFigmaCommentsDistiller } from "./distill/figma-preset.js";
import { applyLaneSkeleton } from "./distill/lane-skeleton.js";
import { ensureLocalFilesDistiller, ensureLocalFilesDistillerOnce } from "./distill/local-preset.js";
import { distillNumbers, filesBacklog } from "./distill/overview.js";
import { migrateDistillerPresetTextSafe } from "./distill/preset-text-migrate.js";
import { ensureZoteroPapersDistiller } from "./distill/zotero-preset.js";
import { runClassifyKnowledgeHeadless, runClassifyKnowledgeInject } from "./jobs/classify.js";
import { planDistillRun, runDistillHeadless, runDistillInject } from "./jobs/distill.js";
import { runManagers } from "./jobs/manage.js";
import { tidy } from "./lively-ai/batch.js";
import { wake } from "./lively-ai/wake.js";
import { initDistillAgent, initLivelyDistill } from "./schema.js";
import { openReviewHints } from "./store/managers.js";
import { distillAgentCapabilities } from "./tools/agent.js";
import { classifiersCapabilities } from "./tools/classifiers.js";
import { ingestDistillersCapabilities } from "./tools/ingest-distillers.js";
import { livelyAiCapabilities } from "./tools/lively-ai.js";
import { managersCapabilities } from "./tools/managers.js";

/**
 * 정기 작업. 자료를 지식으로 만드는 두 작업은 업무마다 누가 증류하는지 보고 갈라진다(#6128 lively-ai/use.ts) — 연결한 AI 계정으로 배치를 내거나,
 *  라이블리 AI와 주고받으며 이 게이트웨이 안에서 돌린다. 카테고리 붙이기와 관리기는 아직 AI 계정뿐이다.
 */
const jobs: NonNullable<BuiltinAppServer["jobs"]> = {
  distill_sources: (params, job) => runDistillInject(params, job.id, job.created_by ?? null),
  distill_sources_headless: (params, job) => runDistillHeadless(params, job.id, job.created_by ?? null),
  classify_knowledge: runClassifyKnowledgeInject,
  classify_knowledge_headless: (params, job) => runClassifyKnowledgeHeadless(params, job.id, job.created_by ?? null),
  run_managers: (params, job) => runManagers(params, job.id, job.created_by ?? null),
};

/** 수집기를 저장하면 그 자료를 받을 증류기를 꺼진 채로 준비한다. 증류기가 없으면 수집은 되는데 지식이 한 줄도 안 는다. 켜는 것은 표본을 본 사람이 한다. */
async function onCollectorSaved({ preset, actor }: EventPayload<"collector.saved">): Promise<void> {
  const ensure = preset === "figma" ? ensureFigmaCommentsDistiller : preset === "zotero" ? ensureZoteroPapersDistiller : null;
  if (!ensure) return;
  try { await ensure({ actor, source: "collector-upsert" }); }
  catch (err) { lively.log.warn(`${preset} 증류 업무 준비 실패(무시) — org_distill_duty_${preset}_ensure 로 다시 시도할 수 있다`, { err }); }
}

async function onWelcomeCategories({ actor, created, drawers, cadence }: EventPayload<"welcome.categories">): Promise<void> {
  //  올린 자료가 지식이 되게 켠다. 로컬 자료 증류기는 첫 업로드 때 꺼진 채로 만들어져 있고(local-preset.ts), 카테고리를 정한 이 자리가 승인이다.
  //   카테고리를 하나도 안 만든 사람에게는 켜지 않는다 — 승인한 적이 없다. 실패해도 처음 설정은 끝난다. 나중에 관리 화면에서 켤 수 있다.
  if (created) {
    try { await ensureLocalFilesDistiller({ enable: true, actor, requester: actor, source: "welcome" }); }
    catch (err) { lively.log.warn("처음 설정에서 로컬 증류 업무를 켜지 못했습니다", { err }); }
  }
  //  레인 뼈대(#1631) — 카테고리(만든 것 + 이미 있던 것)마다 꺼진 증류기 초안과 나머지를 받는 레인 하나. 리브(2턴)가 표본을 읽고 이 초안을 채운다.
  try { await applyLaneSkeleton({ drawers, cadence, actor }); }
  catch (err) { lively.log.warn("처음 설정에서 업무 뼈대를 만들지 못했습니다", { err }); }
}

/** 업무 도구는 예전에 «증류기» 도구였다. 옛 이름으로 부르는 스킬과, 옛 이름으로 저장된 도구 설정을 계속 받는다(옛 이름은 새 이름으로 읽는다). */
const withFormerName = (t: Capability): Capability => t.name.startsWith("org_distill_duty_") ? { ...t, formerly: [t.name.replace("org_distill_duty_", "org_distiller_")] } : t;

export const server: BuiltinAppServer = {
  tools: [...distillAgentCapabilities, ...livelyAiCapabilities, ...ingestDistillersCapabilities, ...classifiersCapabilities, ...managersCapabilities].map(withFormerName),
  jobs,
  events: {
    "collect.enabled": ({ app, actor, source, via }) => ensureImportDistiller(app, actor, source, via),
    "collector.saved": onCollectorSaved,
    "file.ingested": ({ uploader }) => ensureLocalFilesDistillerOnce(uploader),
    "welcome.categories": onWelcomeCategories,
    "workspace.upkeep": async () => { await tidy(); await wake(); await upkeep(); },
    "agent.stage": () => settleDuties(),
    "agent.duties": ({ agent }) => dutiesOf(agent),
  },
  functions: {
    "distill.numbers": () => distillNumbers(),
    "distill.filesBacklog": async () => ({ left: await filesBacklog() }),
    "distill.runPlan": ({ action, params, createdBy }) => planDistillRun(action, params, createdBy),
    "distill.legacyTaskRules": ({ marker }) => legacyDistillRules(marker),
    "distill.stillAssigned": async ({ key }) => {
      const who = await agentInCharge();
      return !!who && who.key === key && who.stage !== "retired" &&
        (who.stage !== "paused" || !(await lively.agents.agentRecordEnabled()));
    },
    "knowledge.reviewHints": ({ name }) => openReviewHints(name),
  },
  //  꺼진 동안 앱을 연결하거나 파일을 올려도 증류기와 자동 실행은 준비해 둔다. 정기 작업은 멈춰 있으니 배치는 다시 켠 뒤에 나간다.
  //  에이전트를 멈추거나 물러나게 하는 일도 그대로 받는다 — 앱을 다시 켰을 때 쉬어야 할 업무가 돌지 않게.
  whileOff: ["collect.enabled", "collector.saved", "file.ingested", "welcome.categories", "distill.legacyTaskRules", "agent.stage", "agent.duties"],
  //  프리셋 레인(내 컴퓨터 · GitHub · 피그마)에 저장된 옛 문구를 글자 그대로 같을 때만 새 문구로 옮긴다(#4824). 사람이 고친 줄은 그대로다.
  boot: { schema: async () => { await initDistillAgent(); await initLivelyDistill(); }, migrate: migrateDistillerPresetTextSafe },
};
