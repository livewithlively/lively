// 기본 앱의 lively 손잡이에 붙는 코어 기능(#6759). 앱은 src/ 를 직접 가져오지 않고 여기 적힌 것만 쓴다.
//  앱을 옮기다 필요한 코어 기능이 생기면 여기에 더한다 — 맡은 일이 같은 묶음에 넣고, 이름은 코어의 함수 이름 그대로 둔다. 타입은 이 객체에서 나오므로 따로 적지 않는다.
//  여기에 워크스페이스의 상태를 담지 않는다. 게이트웨이 하나가 모든 워크스페이스를 처리하고, 지금 워크스페이스는 부를 때 정해진다.
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { singleShot } from "../ai-runs/anthropic.js";
import { workspaceAnthropicWorkspaceId, workspaceApiKey } from "../ai-runs/live.js";
import { permits } from "../auth/permissions.js";
import { APP_PRINCIPAL_REFUSAL, browserRelay, isAppPrincipal, relayKey } from "../browser/relay.js";
import { computerField, run as runBrowser } from "../capabilities/browser.js";
import { actorOf, restOnly, restWork, str } from "../capabilities/delivery/shared.js";
import { callAccountServer, type AccountCallOpts, type AccountPath } from "../capabilities/delivery/account-call.js";
import { citeFromBatch, closeSources, reopenSources, saveFromBatch } from "../capabilities/knowledge/batch-save.js";
import { assertKnowledgeAnnotatable, assertKnowledgeWritable } from "../capabilities/knowledge/shared.js";
import { addRecordTools } from "../capabilities/record.js";
import { isPersonalLoginToken } from "../capabilities/record-identity.js";
import { ANNOTATION_HEAD, NOTE_HEAD } from "../connectors/zotero.js";
import { itemsPool, one, q, withTx } from "../db/client.js";
import { runHttpProxyTool } from "../mcp/dynamic-tools.js";
import { closeAppTask, holdAppTask, openAppTask, takeAppTask } from "../node/app-task.js";
import { sendBoxAlert } from "../ops/alerts.js";
import { encryptSecret, tryDecryptSecret } from "../org/credentials/secret-box.js";
import { dropCronJobParam, insertCronJobIfAbsent, upsertCronJob, retextCronJobs, resumeLoginStoppedJobs } from "../org/cron-store.js";
import { setupHoldsDistill } from "../org/liv/setup-status.js";
import { buildWritingGuideBlock, isExemptKnowledge, ruleLevel } from "../org/policies/writing-format.js";
import { getMemberPref, updateMemberPref } from "../org/store/apps.js";
import { audit } from "../org/store/audit.js";
import { readSourceFile } from "../v6/source-artifact.js";
import { listIngestPolicies } from "../org/store/ingest.js";
import { listLivSecondTurnCandidates } from "../org/store/members.js";
import { getRuntimeConfig, getWritingFormat } from "../org/store/runtime-config.js";
import { getTool } from "../org/store/tools.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { orgTimezone } from "../org/timezone.js";
import {
  enqueueHeadlessTask, explicitRunner, HEADLESS_REQUESTER_MISSING, headlessHarness, headlessRun, injectToSession, resolveJobRunner, resolveSessionTmux,
} from "../scheduler/actions/_headless.js";
import { listCategories } from "../v6/category-store.js";
import { derivedEnforced, knowledgeForAllWhoSee } from "../v6/derived-visibility.js";
import { knowledgeVisWhere, knowledgeReferenceVisWhere } from "../v6/knowledge-common.js";
import { dismissManagerContradiction, linkManagerContradiction } from "../v6/knowledge-links.js";
import { hybridSearchKnowledge } from "../v6/knowledge-search.js";
import { listUnmappedKnowledge, moveKnowledgeCategory } from "../v6/knowledge-store.js";
import { sourceKindOf } from "../v6/mirror/mirror-source.js";
import { ensureAppAgent } from "../v6/record/app-agent.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { agentRecordEnabled, agentRecordEnabledSafe, agileEnabled } from "../v6/record/enabled.js";
import { call } from "../v6/record/index.js";
import * as records from "../v6/record/service.js";
import { distillableSql, ENTRY_GENERATED } from "../v6/source-group.js";
import { namedSources, readableSources } from "../v6/source-reading.js";
import {
  AUD_KEY_SQL, countUndistilledSources, listUndistilledSources, resolveSourceViewer, S_LIST_SEL, sourceVisSql, sourceVisWhere,
} from "../v6/source-store.js";
import { getTeam, memberTeams } from "../v6/team-store.js";
import { canSeeProjectRowVis, projectVisFor, projectVisPredicate, PUBLIC_VIEWER } from "../v6/visibility.js";
import { lintWriting } from "../v6/writing-lint.js";
import { setVaultEnabled, vaultAvailable } from "../vault/enabled.js";
import { hostAllowed, normalizeHost } from "./app-credential/plan.js";
import { notifyAdmins } from "./notify.js";

const browserKey = (member: string): string => relayKey(currentTenant()?.slug, member);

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
  /** 자료. sourceVisSql · sourceVisWhere 는 볼 수 있는 것만, distillableSql 은 증류에 보낼 것만 거르는 조건이고, readableSources 는 AI 에 줄 자료의 시각과 멘션을 읽을 수 있게 풀고 namedSources 는 멘션만 푼다. ANNOTATION_HEAD · NOTE_HEAD 는 Zotero 자료 본문의 주석과 노트 머리글이다. */
  sources: {
    ENTRY_GENERATED, sourceKindOf, S_LIST_SEL, AUD_KEY_SQL, sourceVisSql, sourceVisWhere, resolveSourceViewer, PUBLIC_VIEWER,
    distillableSql, listUndistilledSources, countUndistilledSources, readableSources, namedSources, ANNOTATION_HEAD, NOTE_HEAD,
    /** 자료의 원본을 바이트로. 볼 수 있는 자료인지는 부르는 쪽이 확인한다. */
    readSourceFile,
  },
  /** 지식과 분류. */
  knowledge: {
    knowledgeVisWhere, knowledgeReferenceVisWhere, hybridSearchKnowledge, listUnmappedKnowledge, moveKnowledgeCategory, assertKnowledgeAnnotatable, assertKnowledgeWritable,
    linkManagerContradiction, dismissManagerContradiction, derivedEnforced, listCategories,
    /** 배치의 글 하나를 knowledge_save 와 같은 길로 저장한다. 근거만 이을 때는 citeFromBatch. */
    saveFromBatch, citeFromBatch,
    /** 글을 일부만 저장한 자료를 증류의 대기열이 다시 보게 하고(reopen), 다 다루면 그 표시를 지운다(close). */
    reopenSources, closeSources,
    /** 이 자료들을 볼 수 있는 사람이 모두 볼 수 있는 지식만. */
    knowledgeForAllWhoSee,
  },
  /** 프로젝트 · 태스크를 볼 수 있나: projectVisFor 로 사람의 범위를 읽고, projectVisPredicate 로 조건을 만들거나 canSeeProjectRowVis 로 하나를 본다. */
  projects: { projectVisFor, projectVisPredicate, canSeeProjectRowVis },
  /** 조직의 서술 형식. */
  writing: { getWritingFormat, buildWritingGuideBlock, ruleLevel, isExemptKnowledge, lintWriting },
  /** 조직 설정과 처음 설정의 상태. 날은 orgTimezone 으로 가른다. */
  org: { getRuntimeConfig, orgTimezone, listIngestPolicies, listLivSecondTurnCandidates, setupHoldsDistill },
  /** 정기 작업의 등록. 도는 일은 앱 서버의 jobs 에 적는다. */
  cron: { insertCronJobIfAbsent, upsertCronJob, dropCronJobParam, retextCronJobs, resumeLoginStoppedJobs },
  /** 사람의 AI 계정으로 도는 작업을 맡긴다. */
  tasks: {
    enqueueHeadlessTask, resolveJobRunner, explicitRunner, headlessRun, headlessHarness, HEADLESS_REQUESTER_MISSING, resolveSessionTmux, injectToSession,
  },
  /** 앱이 게이트웨이 안에서 스스로 돌리는 작업의 행. 본문은 여기 적지 않는다(node/app-task.ts). */
  appTasks: { open: openAppTask, hold: holdAppTask, take: takeAppTask, close: closeAppTask },
  /** 매니지드의 계정 서버를 이 워크스페이스로 부른다. 셀프호스팅이면 null. */
  accountServer: (path: AccountPath, body: unknown, o: AccountCallOpts) => callAccountServer(path, body, o),
  /** 앱의 이름으로 관리자 모두에게 알린다. 매니페스트에 알림 권한(permissions.notifications)을 선언해야 나간다. */
  notifyAdmins,
  /** 앱의 일을 맡을 에이전트. agentRecordEnabled 는 이 워크스페이스가 에이전트 기능을 쓰나(Safe 는 읽지 못하면 아니라고 답한다). */
  agents: { agentRecordEnabled, agentRecordEnabledSafe, ensureAppAgent, readDefaultAgent,
    isHumanSurface: async (...args: Parameters<typeof import("../capabilities/record-identity.js").isHumanSurface>) =>
      (await import("../capabilities/record-identity.js")).isHumanSurface(...args) },
  /** 서버 관리자가 받는 경보. 사람이 봐야 하는 어긋남에만 쓴다. */
  sendBoxAlert,
  /** 워크스페이스 API 키로 모델을 바로 부른다. */
  models: { singleShot, workspaceApiKey, workspaceAnthropicWorkspaceId },

  // ── 누가 불렀나 ──
  /** 앱의 자격으로 온 요청인가. 사람의 것을 다루는 자리에서는 APP_PRINCIPAL_REFUSAL 로 거절한다. */
  isAppPrincipal, APP_PRINCIPAL_REFUSAL,
  /** 사람이 기기에서 로그인해 받은 토큰인가. */
  isPersonalLoginToken,
  /** 이 사람이 그 일을 할 권한이 있나. */
  permits,
  memberTeams, getTeam,

  /** 사람마다의 앱 설정(앱 id · 구성원 id). */
  getMemberPref, updateMemberPref,

  /** 값을 잠가 저장한다. 연 값은 기록 · 오류 글 · 답에 싣지 않는다. */
  encryptSecret, tryDecryptSecret,
  /** 넣어도 되는 사이트 적기와 맞추기. 앱 자격(org_app_credential)과 같은 규칙이다. */
  normalizeHost, hostAllowed,

  /** 사람과 AI 가 같이 쓰는 데스크톱 앱의 브라우저. */
  browser: {
    computerField, run: runBrowser,
    /** 이 사람의 브라우저가 연결된 컴퓨터들. */
    computers: (member: string) => browserRelay.hostsFor(browserKey(member)),
    /** 명령이 갈 컴퓨터. 고를 수 없으면 null. */
    pick: async (member: string, session: string | null, computer: string | null) => {
      await browserRelay.recall(browserKey(member), session);   // 서버가 다시 떴으면 이 세션이 쓰던 컴퓨터를 되살린다(#6921)
      return browserRelay.pick(browserKey(member), session, computer);
    },
    /** 이 사람의 브라우저에 명령을 보내고 답을 기다린다(ms). */
    send: (member: string, command: Parameters<typeof browserRelay.send>[1], wait: number) => browserRelay.send(browserKey(member), command, wait),
  },

  tools: {
    /** 도구를 이름으로 찾는다 — 다른 앱의 도구를 지금 사람의 이름으로 부를 때. 권한은 그 도구가 스스로 본다. */
    named: async (name: string) => (await import("../capabilities/index.js")).registry.get(name),   // 도구 목록이 앱보다 늦게 다 찬다 — 부를 때 찾는다
    /** 워크스페이스에 등록한 외부 도구(슬랙 …)를 부른 사람의 자격으로 쓴다. */
    getTool, runHttpProxyTool,
  },

  /** 에이전트 기록. addRecordTools 로 앱의 도구를 기록 도구로 얹고, 그 몸통은 나머지를 함께 쓴다. */
  record: {
    addRecordTools: addRecordTools.bind(null, ""), call, fail: records.fail, missing: records.missing, day: records.day, actorOf: records.actorOf,
    agentByKey: records.agentByKey, canSeeRecord: records.canSeeRecord, steeredBy: records.steeredBy,
  },
  /** 이 워크스페이스가 애자일을 쓰나. 스위치는 코어 설정 표에 있고 시더와 내 정보도 읽는다. */
  agileEnabled,
  /** 암호 관리의 워크스페이스 스위치. 코어 설정 표에 있고 시더와 내 정보도 읽는다. */
  vaultSwitch: { on: vaultAvailable, set: setVaultEnabled },
  /** 기본 앱 하나를 지금 깐다 — 스위치를 켠 자리에서. 부팅의 시딩은 꺼진 워크스페이스를 건너뛴다. */
  installBuiltin: async (id: string): Promise<"installed" | "unchanged" | "failed"> => {
    const { seedBuiltinApps, builtinInstallResult } = await import("./seed.js");   // 부를 때 불러온다 — 등록부가 뜰 때 앱 설치 코어까지 끌어오지 않는다
    const r = await seedBuiltinApps(undefined, undefined, { only: [id] });
    return builtinInstallResult(id, r);
  },
};
export type CoreFeatures = typeof coreFeatures;

/** 앱이 선언하는 표와 도구는 서버가 설치 시 판정한 제품에 귀속된다. */
export function coreFeaturesFor(owner: string): CoreFeatures {
  return { ...coreFeatures, record: { ...coreFeatures.record, addRecordTools: addRecordTools.bind(null, owner) } };
}
