// 기본 앱의 lively 손잡이에 붙는 코어 기능(#6759). 앱은 src/ 를 직접 가져오지 않고 여기 적힌 것만 쓴다.
//  앱을 옮기다 필요한 코어 기능이 생기면 여기에 더한다 — 맡은 일이 같은 묶음에 넣고, 이름은 코어의 함수 이름 그대로 둔다. 타입은 이 객체에서 나오므로 따로 적지 않는다.
//  여기에 워크스페이스의 상태를 담지 않는다. 게이트웨이 하나가 모든 워크스페이스를 처리하고, 지금 워크스페이스는 부를 때 정해진다.
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { singleShot } from "../ai-runs/anthropic.js";
import { workspaceAnthropicWorkspaceId, workspaceApiKey } from "../ai-runs/live.js";
import { actorOf, restOnly, restWork, str } from "../capabilities/delivery/shared.js";
import { assertKnowledgeAnnotatable, assertKnowledgeWritable } from "../capabilities/knowledge/shared.js";
import { ANNOTATION_HEAD, NOTE_HEAD } from "../connectors/zotero.js";
import { itemsPool, one, q, withTx } from "../db/client.js";
import { dropCronJobParam, insertCronJobIfAbsent, upsertCronJob } from "../org/cron-store.js";
import { setupHoldsDistill } from "../org/liv/setup-status.js";
import { buildWritingGuideBlock, isExemptKnowledge, ruleLevel } from "../org/policies/writing-format.js";
import { audit } from "../org/store/audit.js";
import { listIngestPolicies } from "../org/store/ingest.js";
import { listLivSecondTurnCandidates } from "../org/store/members.js";
import { getRuntimeConfig, getWritingFormat } from "../org/store/runtime-config.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import {
  enqueueHeadlessTask, explicitRunner, HEADLESS_REQUESTER_MISSING, headlessHarness, headlessRun, injectToSession, resolveJobRunner, resolveSessionTmux,
} from "../scheduler/actions/_headless.js";
import { listCategories } from "../v6/category-store.js";
import { derivedEnforced } from "../v6/derived-visibility.js";
import { knowledgeVisWhere } from "../v6/knowledge-common.js";
import { dismissManagerContradiction, linkManagerContradiction } from "../v6/knowledge-links.js";
import { hybridSearchKnowledge } from "../v6/knowledge-search.js";
import { listUnmappedKnowledge, moveKnowledgeCategory } from "../v6/knowledge-store.js";
import { sourceKindOf } from "../v6/mirror/mirror-source.js";
import { ENTRY_GENERATED } from "../v6/source-group.js";
import {
  AUD_KEY_SQL, countUndistilledSources, listUndistilledSources, resolveSourceViewer, S_LIST_SEL, sourceVisSql, sourceVisWhere,
} from "../v6/source-store.js";
import { PUBLIC_VIEWER } from "../v6/visibility.js";
import { lintWriting } from "../v6/writing-lint.js";

export const coreFeatures = {
  /** 지금 워크스페이스의 데이터베이스. 앱 표는 자유롭게, 코어 표는 읽기만 한다. 코어 표에 쓰는 일은 코어 기능으로 한다. */
  db: itemsPool,
  withTx, q, one,
  workspaceId: currentWorkspaceId,
  /** 지금 요청의 워크스페이스 맥락. 요청이 끝난 뒤에 이어 도는 일은 withTenant 로 이어 준다. */
  currentTenant, withTenant,
  /** 설정을 바꾼 기록을 남긴다. */
  audit,
  /** 도구와 REST 를 적는 틀, 부른 사람. */
  toolkit: { actorOf, restOnly, restWork, str },
  /** 자료. sourceVisSql · sourceVisWhere 는 볼 수 있는 것만 거르는 조건이고, ANNOTATION_HEAD · NOTE_HEAD 는 Zotero 자료 본문의 주석과 노트 머리글이다. */
  sources: {
    ENTRY_GENERATED, sourceKindOf, S_LIST_SEL, AUD_KEY_SQL, sourceVisSql, sourceVisWhere, resolveSourceViewer, PUBLIC_VIEWER,
    listUndistilledSources, countUndistilledSources, ANNOTATION_HEAD, NOTE_HEAD,
  },
  /** 지식과 분류. */
  knowledge: {
    knowledgeVisWhere, hybridSearchKnowledge, listUnmappedKnowledge, moveKnowledgeCategory, assertKnowledgeAnnotatable, assertKnowledgeWritable,
    linkManagerContradiction, dismissManagerContradiction, derivedEnforced, listCategories,
  },
  /** 조직의 서술 형식. */
  writing: { getWritingFormat, buildWritingGuideBlock, ruleLevel, isExemptKnowledge, lintWriting },
  /** 조직 설정과 처음 설정의 상태. */
  org: { getRuntimeConfig, listIngestPolicies, listLivSecondTurnCandidates, setupHoldsDistill },
  /** 정기 작업의 등록. 도는 일은 앱 서버의 jobs 에 적는다. */
  cron: { insertCronJobIfAbsent, upsertCronJob, dropCronJobParam },
  /** 사람의 AI 계정으로 도는 작업을 맡긴다. */
  tasks: {
    enqueueHeadlessTask, resolveJobRunner, explicitRunner, headlessRun, headlessHarness, HEADLESS_REQUESTER_MISSING, resolveSessionTmux, injectToSession,
  },
  /** 워크스페이스 API 키로 모델을 바로 부른다. */
  models: { singleShot, workspaceApiKey, workspaceAnthropicWorkspaceId },
};
export type CoreFeatures = typeof coreFeatures;
