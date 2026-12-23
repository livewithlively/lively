// 기본 앱의 lively 손잡이에 붙는 코어 기능(#6759). 앱은 src/ 를 직접 가져오지 않고 여기 적힌 것만 쓴다.
//  앱을 옮기다 필요한 코어 기능이 생기면 여기에 한 줄을 더한다. 타입은 이 객체에서 나오므로 따로 적지 않는다.
//  여기에 워크스페이스의 상태를 담지 않는다. 게이트웨이 하나가 모든 워크스페이스를 처리하고, 지금 워크스페이스는 부를 때 정해진다.
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { permits } from "../auth/permissions.js";
import { APP_PRINCIPAL_REFUSAL, browserRelay, isAppPrincipal, relayKey } from "../browser/relay.js";
import { computerField, run as runBrowser } from "../capabilities/browser.js";
import { addRecordTools } from "../capabilities/record.js";
import { isPersonalLoginToken } from "../capabilities/record-identity.js";
import { itemsPool, withTx } from "../db/client.js";
import { runHttpProxyTool } from "../mcp/dynamic-tools.js";
import { encryptSecret, tryDecryptSecret } from "../org/credentials/secret-box.js";
import { getMemberPref, updateMemberPref } from "../org/store/apps.js";
import { getTool } from "../org/store/tools.js";
import { currentTenant } from "../org/tenant-context.js";
import { orgTimezone } from "../org/timezone.js";
import { agileEnabled } from "../v6/record/enabled.js";
import { call } from "../v6/record/index.js";
import { actorOf, agentByKey, canSeeRecord, day, fail, missing, steeredBy } from "../v6/record/service.js";
import { sourceVisWhere } from "../v6/source-store.js";
import { getTeam, memberTeams } from "../v6/team-store.js";
import { canSeeProjectRowVis, projectVisFor, projectVisPredicate } from "../v6/visibility.js";
import { setVaultEnabled, vaultEnabled } from "../vault/enabled.js";
import { hostAllowed, normalizeHost } from "./app-credential/plan.js";

const browserKey = (member: string): string => relayKey(currentTenant()?.slug, member);

export const coreFeatures = {
  /** 지금 워크스페이스의 데이터베이스. 앱 표는 자유롭게, 코어 표는 읽기만 한다. 코어 표에 쓰는 일은 코어 기능으로 한다. */
  db: itemsPool,
  withTx,
  workspaceId: currentWorkspaceId,

  // ── 누가 불렀나 ──
  /** 앱의 자격으로 온 요청인가. 사람의 것을 다루는 자리에서는 APP_PRINCIPAL_REFUSAL 로 거절한다. */
  isAppPrincipal, APP_PRINCIPAL_REFUSAL,
  /** 사람이 기기에서 로그인해 받은 토큰인가. */
  isPersonalLoginToken,
  /** 이 사람이 그 일을 할 권한이 있나. */
  permits,
  memberTeams, getTeam,

  // ── 볼 수 있는 것만 ──
  /** 자료(source s)를 이 사람이 볼 수 있는 것으로 좁히는 조건. 값은 넘긴 배열에 더해진다. */
  sourceVisWhere,
  /** 프로젝트 · 태스크를 볼 수 있나: of 사람의 범위를 읽고, sql 로 조건을 만들거나 canSee 로 하나를 본다. */
  projectVis: { of: projectVisFor, sql: projectVisPredicate, canSee: canSeeProjectRowVis },

  /** 워크스페이스의 시간대. 날을 가를 때 쓴다. */
  orgTimezone,
  /** 사람마다의 앱 설정(앱 id · 구성원 id). */
  memberPref: { get: getMemberPref, update: updateMemberPref },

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
    pick: (member: string, session: string | null, computer: string | null) => browserRelay.pick(browserKey(member), session, computer),
    /** 이 사람의 브라우저에 명령을 보내고 답을 기다린다(ms). */
    send: (member: string, command: Parameters<typeof browserRelay.send>[1], wait: number) => browserRelay.send(browserKey(member), command, wait),
  },

  /** 도구를 이름으로 찾는다 — 다른 앱의 도구를 지금 사람의 이름으로 부를 때. 권한은 그 도구가 스스로 본다. */
  toolNamed: async (name: string) => (await import("../capabilities/index.js")).registry.get(name),   // 도구 목록이 앱보다 늦게 다 찬다 — 부를 때 찾는다
  /** 워크스페이스에 등록한 외부 도구(슬랙 …)를 부른 사람의 자격으로 쓴다. */
  httpTool: { get: getTool, run: runHttpProxyTool },

  /** 에이전트 기록. addTools 로 앱의 도구를 기록 도구로 얹고, 그 몸통은 나머지를 함께 쓴다. */
  record: { addTools: addRecordTools, call, fail, missing, day, actorOf, agentByKey, canSeeRecord, steeredBy },
  /** 이 워크스페이스가 애자일을 쓰나. 스위치는 코어 설정 표에 있고 시더와 내 정보도 읽는다. */
  agileEnabled,
  /** 암호 관리의 워크스페이스 스위치. 코어 설정 표에 있고 시더와 내 정보도 읽는다. */
  vaultSwitch: { on: vaultEnabled, set: setVaultEnabled },
  /** 기본 앱 하나를 지금 깐다 — 스위치를 켠 자리에서. 부팅의 시딩은 꺼진 워크스페이스를 건너뛴다. */
  installBuiltin: async (id: string): Promise<"installed" | "unchanged" | "failed"> => {
    const { seedBuiltinApps } = await import("./seed.js");   // 부를 때 불러온다 — 등록부가 뜰 때 앱 설치 코어까지 끌어오지 않는다
    const r = await seedBuiltinApps(undefined, undefined, { only: [id] });
    const { getApp } = await import("../org/store/apps.js");
    return r.seeded.includes(id) || r.updated.includes(id) ? "installed" : (await getApp(id)) ? "unchanged" : "failed";
  },
};
export type CoreFeatures = typeof coreFeatures;
