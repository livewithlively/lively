// 증류 앱이 쓰는 코어 기능. 앱의 다른 파일은 코어 기능을 여기서만 가져온다(타입은 src/ 에서 바로 가져온다).
//  값은 앱이 뜰 때 index.ts 가 채운다. 파일이 읽히는 순간에 이 값을 쓰는 파일(도구 목록, 자료 칸 이름)이 있어, index.ts 는 채운 뒤에 나머지를 불러온다.
import type { BuiltinLively } from "../../../../src/apps/builtin-contract.js";

export let lively = {} as BuiltinLively;
export let { db: itemsPool, q, one, withTx, audit, currentTenant, withTenant } = {} as BuiltinLively;
export let { actorOf, restOnly, restWork, str } = {} as BuiltinLively["toolkit"];
export let {
  ENTRY_GENERATED, sourceKindOf, S_LIST_SEL, AUD_KEY_SQL, sourceVisSql, sourceVisWhere, resolveSourceViewer, PUBLIC_VIEWER,
  distillableSql, listUndistilledSources, countUndistilledSources, readableSources, namedSources, ANNOTATION_HEAD, NOTE_HEAD, readSourceFile,
} = {} as BuiltinLively["sources"];
export let {
  knowledgeVisWhere, knowledgeReferenceVisWhere, hybridSearchKnowledge, listUnmappedKnowledge, moveKnowledgeCategory, assertKnowledgeAnnotatable, assertKnowledgeWritable,
  linkManagerContradiction, dismissManagerContradiction, derivedEnforced, listCategories, knowledgeForAllWhoSee, saveFromBatch, citeFromBatch, reopenSources, closeSources,
} = {} as BuiltinLively["knowledge"];
export let { getWritingFormat, buildWritingGuideBlock, ruleLevel, isExemptKnowledge, lintWriting } = {} as BuiltinLively["writing"];
export let { getRuntimeConfig, orgTimezone, listIngestPolicies, listLivSecondTurnCandidates, setupHoldsDistill } = {} as BuiltinLively["org"];
export let { insertCronJobIfAbsent, upsertCronJob, dropCronJobParam } = {} as BuiltinLively["cron"];
export let {
  enqueueHeadlessTask, resolveJobRunner, explicitRunner, headlessRun, headlessHarness, HEADLESS_REQUESTER_MISSING, resolveSessionTmux, injectToSession,
} = {} as BuiltinLively["tasks"];
export let { singleShot, workspaceApiKey, workspaceAnthropicWorkspaceId } = {} as BuiltinLively["models"];

export function connectCore(core: BuiltinLively): void {
  lively = core;
  ({ db: itemsPool, q, one, withTx, audit, currentTenant, withTenant } = core);
  ({ actorOf, restOnly, restWork, str } = core.toolkit);
  ({
    ENTRY_GENERATED, sourceKindOf, S_LIST_SEL, AUD_KEY_SQL, sourceVisSql, sourceVisWhere, resolveSourceViewer, PUBLIC_VIEWER,
    distillableSql, listUndistilledSources, countUndistilledSources, readableSources, namedSources, ANNOTATION_HEAD, NOTE_HEAD, readSourceFile,
  } = core.sources);
  ({
    knowledgeVisWhere, knowledgeReferenceVisWhere, hybridSearchKnowledge, listUnmappedKnowledge, moveKnowledgeCategory, assertKnowledgeAnnotatable, assertKnowledgeWritable,
    linkManagerContradiction, dismissManagerContradiction, derivedEnforced, listCategories, knowledgeForAllWhoSee, saveFromBatch, citeFromBatch, reopenSources, closeSources,
  } = core.knowledge);
  ({ getWritingFormat, buildWritingGuideBlock, ruleLevel, isExemptKnowledge, lintWriting } = core.writing);
  ({ getRuntimeConfig, orgTimezone, listIngestPolicies, listLivSecondTurnCandidates, setupHoldsDistill } = core.org);
  ({ insertCronJobIfAbsent, upsertCronJob, dropCronJobParam } = core.cron);
  ({
    enqueueHeadlessTask, resolveJobRunner, explicitRunner, headlessRun, headlessHarness, HEADLESS_REQUESTER_MISSING, resolveSessionTmux, injectToSession,
  } = core.tasks);
  ({ singleShot, workspaceApiKey, workspaceAnthropicWorkspaceId } = core.models);
}
