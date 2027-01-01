// 게이트웨이만 가진 능력의 **등록소** (#2165) — 노드 에이전트 번들에서 DB·자격 코드를 떼어내는 이음매.
//
// 왜 이게 필요한가. 노드 에이전트는 'DB 없음'이 계약인데, 노드가 도달하는 모듈(`terminal/sessions.ts`,
//  `project/project-provision.ts`)이 게이트웨이 전용 함수를 **정적으로 import** 하고 있었다. 런타임은 그 규칙을
//  지켰지만(노드는 그 분기를 안 타거나 `.catch` 로 넘어간다) **번들은 그 코드를 통째로 실어 날랐다** —
//  실측: GitHub App 서명·설치토큰 발급·멤버 시크릿 금고·OAuth 브로커가 멤버 PC 로 배포되는 번들에 들어 있었다.
//
// ⚠ `await import()` 로는 못 뗀다. esbuild 는 outfile 하나(코드 분할 없음)면 동적 import 를 같은 번들에
//  인라인한다(#2165 실측). 번들에서 빼는 유일한 길은 **정적 참조를 없애는 것** — 그래서 '부르는 쪽이 구현을
//  import 하는' 방향을 뒤집어, 게이트웨이가 부팅 때 자기 구현을 여기 꽂는다(`src/index.ts`).
//
// 계약:
//  · 노드에서는 **아무도 등록하지 않는다** → 값이 undefined → 호출부는 종전의 '없음' 분기를 탄다
//    (노드는 원래 그 분기를 타고 있었다. 이 파일은 그 사실을 타입으로 적었을 뿐이다).
//    예외 하나 — 고객 기기의 게스트(#6707)는 kitSeedDeps 를 등록한다. DB 없이, 같은 재료를 서버에서 받는 구현이다(node/guest-kit.ts).
//  · 게이트웨이에서 등록이 빠지면 **조용히 기능이 죽는다**(자격이 안 뿌려지고 clone 이 인증 없이 돈다).
//    그게 이 설계의 유일한 위험이라 두 겹으로 막는다 — ⓐ `gatewayCapability()` 가 게이트웨이에서만 크게 운다
//    ⓑ `scripts/gateway-capabilities-wired.test.mjs` 가 선언된 능력이 전부 index.ts 에서 등록되는지 소스로 못박는다.
//
// ⚠ 여기엔 **런타임 import 를 넣지 마라.** 타입 전용(`import type`)만 허용된다 — tsc 가 지우므로 번들 간선이
//  아니다(그 불변식은 scripts/node-agent-bundle-boundary.test.mjs 가 못박는다).

import type { GitCredentialSecret } from "../org/credentials/git-credential-store.js";   // 타입 전용 — 런타임 간선 아님
import type { ExecAt } from "../terminal/terminal-member-fs.js";                        // 타입 전용 — 런타임 간선 아님
import type { LivelyUser } from "../context.js";                                        // 타입 전용 — 런타임 간선 아님
import type { NodeOp } from "../node/protocol.js";                                       // 타입 전용 — 런타임 간선 아님
import type { SessionHostTargetWhy } from "../node/self-node.js";                        // 타입 전용 — 런타임 간선 아님
// ⚠ 위 「런타임 import 금지」의 유일한 예외(#2599 T2). exec-topology 는 **import 가 0 인 순수 잎**이고
//  이 번들에 이미 실려 있다(terminal-isolation·sessions·session-state 가 쓴다) — 즉 이 간선은 번들에
//  아무것도 더 끌어오지 않는다. 그 불변식(잎의 순수함)은 exec-topology-single-source 시험 S3 가 지킨다.
import { onNode } from "../exec-topology.js";

// 만들기 중 복원은 이미 있던 붙임과 이번에 추가한 붙임을 섞어 지우면 안 된다.
// 앱과 에이전트가 각각 실제로 추가한 행을 되돌리는 함수만 이 호출에 묶는다.
export type UndoSessionCarry = () => Promise<void>;
type CarryLinks = (fromId: string, toId: string, undo: UndoSessionCarry[]) => Promise<number>;
export interface SessionCarry { count: number; rollback: UndoSessionCarry }
export async function stageSessionCarry(from: string, to: string, apps: CarryLinks, agents?: CarryLinks): Promise<SessionCarry> {
  const undo: UndoSessionCarry[] = [];
  const appCount = await apps(from, to, undo);
  const agentCount = agents ? await agents(from, to, undo).catch(() => 0) : 0;
  return {
    count: appCount + agentCount,
    rollback: async () => { await Promise.all(undo.map(remove => remove())); },
  };
}

export interface GatewayCapabilities {
  sessionAssets?: {
    /** 실행기의 재시작 복구 기록을 보호하는 중앙 저장소. 네이티브 노드는 사용자 홈을 쓴다. */
    controlRoot: () => string;
    resume: (sessionId: string, owner: string, harness: string, targetId?: string) => Promise<import("../agent-runtime/session-asset-plan.js").SessionAssetScope | undefined>;
    end: (sessionId: string, runId?: string) => Promise<void>;
    prepareEnd?: typeof import("../agent-runtime/session-termination.js").prepareSessionTermination;
  };
  /** 멤버의 등록 git 자격을 그 홈에 반영한다(세션 시작 경로). DB 를 탄다 → 게이트웨이 전용.
   *  #3668 T2 — 첫 인자는 실행 자리다(`{osUser, sessionId}` 면 `git config` 가 그 세션 컨테이너에서 돈다). */
  materializeMemberGit?: (at: ExecAt, memberId: string, opts?: { evenIfEmpty?: boolean }) => Promise<void>;
  /** 이 멤버/호스트의 git 자격을 해소한다(레지스트리·금고·GitHub App 폴백). DB 를 탄다 → 게이트웨이 전용. */
  resolveGitSecret?: (memberId: string | null, host: string, opts?: { repoFullName?: string | null }) => Promise<GitCredentialSecret | null>;
  /** 멤버 키트 시딩이 쓰는 바깥 데이터(멤버 조회 · 설치 번들 생성). DB·번들 생성을 탄다 → 게이트웨이 전용. */
  kitSeedDeps?: {
    getMember: (id: string) => Promise<{ scopes?: string[] | null } | null>;
    buildBundle: () => Promise<Buffer>;
    /** 게스트만 싣는다. 없으면 중앙 박스의 발급(mintCentralBoxToken)을 쓴다. */
    mintToken?: (memberId: string, scopes: string[], slug: string) => Promise<string>;
    /** 게스트만 싣는다. 앞서 심은 토큰이 아직 통하나 — 컴퓨터의 연결을 끊으면 서버가 회수한다. */
    alive?: (token: string) => Promise<boolean>;
  };
  /** 앱 세션 토큰 발급. DB 를 탄다 → 게이트웨이 전용(노드는 게이트웨이가 발급해 실어 보낸 토큰을 쓴다). */
  mintAppToken?: (memberId: string, appId: string, reason: string) => Promise<{ token: string }>;
  /** 앱 하네스 자산을 조직 저장소에서 읽어 물질화. DB 를 탄다 → 게이트웨이 전용(노드는 prepared 자산을 쓴다). */
  materializeAppAssets?: (sessionHome: string, appId: string, writer: unknown) => Promise<void>;
  /** 노드에 실어 보낼 자격 리스(조직 폴백 없음). DB 를 탄다 → 게이트웨이 전용. */
  leaseGitSecretForNode?: (requesterId: string, host: string, nodeKind: "worker" | "member") => Promise<GitCredentialSecret | null>;
  /** 이 사람이 세션에 넣을 비밀값을 저장해 두었나(#6811). DB 를 탄다 → 게이트웨이 전용(노드 세션에는 preissued.secrets 로 실어 보낸다). */
  memberHasSessionSecrets?: (memberId: string) => Promise<boolean>;
  /**
   * 하네스 바이너리를 돌릴 **세션 자리**(그 사람의 세션 컨테이너)를 확보·회수한다 (#3668 T3).
   *  세션 생성을 탄다(DB·키트 시딩·자격 물질화) → 게이트웨이 전용. 노드 에이전트에는 등록이 없어 undefined 이고,
   *  호출부(profiles.aiLoginCheck)는 '자리 없음' 분기로 종전 자리를 쓴다 — 노드는 원래 그 분기를 탔다.
   *  ⚠ 이 이음매가 없으면 profiles → ai-login-run → sessions 정적/동적 간선이 **노드 번들에 로그인 러너를 싣는다**
   *   (esbuild 는 outfile 하나면 `await import()` 도 인라인한다 — 이 파일 머리말).
   */
  harnessSeat?: {
    ensure: (user: LivelyUser, key: string) => Promise<string>;
    drop: (user: LivelyUser | null, key: string) => Promise<void>;
  };
  /**
   * 아웃박스가 한 걸음(보기·누르기·치기)을 **세션 호스트에 맡길 재료** (#2600 T2 d6 · #3773) — 호스트 고르기(사유 포함)·노드 RPC·목록 소유 판정.
   *  셋 다 `node/registry` 에 있고 registry 는 노드 연결·스냅샷·노드 스토어를 끌고 온다. 그런데 아웃박스(`session-outbox` → `outbox-exec`)는
   *  `terminal/sessions` 의 첫 지시 간선으로 노드 번들에 **부채로 실려 있어서**, registry 를 import 하는 순간 모듈 12개가 번들에 들어온다(실측).
   *  노드에서는 아웃박스가 돌지 않는다(DB 가 없어 행이 안 생긴다). 게이트웨이에서 등록이 빠지면 호스트를 못 골라 **종전 경로(게이트웨이 tmux)** 로
   *  배달한다 — 기능은 살아 있고 d6 계수만 줄지 않는다.
   */
  outboxHost?: {
    pick: (sessionId: string, op: NodeOp) => { host: string | null; why: SessionHostTargetWhy };
    rpc: (host: string, op: NodeOp, args: Record<string, unknown>) => Promise<unknown>;
    defersHere: () => boolean;
  };
  /**
   * 옮길 수 있는 세션이 지금 어디에 있나(#6704) — `{node}` = 중앙이 이어받을 수 있게 맡겨 둔 그 컴퓨터 · `"moving"` = 옮기는 사이(어디에도 떠 있지 않다) ·
   *  null = 종전 경로(중앙이거나 이 기능 밖의 세션). deliver 는 입력함의 말을 그 노드로, lost 는 꺼진 노드의 세션에 말을 걸었을 때다.
   *  이동 장부와 임대(DB)를 탄다 → 게이트웨이 전용. 입력함과 말 배달 모듈이 노드 번들에 실려 있어 직접 import 하면 이동 코드가 통째로 따라온다.
   *  등록이 없으면(노드) 그런 세션이 없는 것이고, 호출부는 종전 경로를 탄다.
   */
  trackedSession?: {
    at: (sessionId: string) => Promise<"moving" | { node: string } | null>;
    deliver: (sessionId: string, nodeId: string) => Promise<void>;
    lost: (sessionId: string) => Promise<void>;
    /** 옮긴 적이 있는 세션의 지금 자리(노드 번호, 중앙이면 빈 글). 옮긴 적이 없으면 null. */
    movedTo: (sessionId: string) => Promise<string | null>;
    /** 이 가운데 자리를 옮기기로 한 세션. 옮기는 쪽이 끝내므로 쉬는 하네스를 끄는 정비는 건드리지 않는다. */
    leaving: (sessionIds: string[]) => Promise<string[]>;
  };
  /**
   * 세션 작업 폴더의 공개범위 판정(#4687) — 공유 루트에서 고른 폴더가 안 보이거나 그 **아래**에 그 사람이 못 보는 곳
   *  (잠긴 프로젝트 폴더·잠긴 공유 폴더)이 있으면 던진다(404·403). DB 를 탄다 → 게이트웨이 전용.
   *  노드 에이전트에는 등록이 없어 undefined 이고 호출부(createSession)는 판정 없이 지나간다 — 노드 세션의 subpath 는
   *  그 컴퓨터의 경로라 서버의 공유 폴더와 뜻이 다르다(routes.ts 홈 입구의 #4551 노드 제외와 같은 판단).
   */
  assertSessionCwdVisible?: (user: LivelyUser, rootKey: string, subpath: string) => Promise<void>;
  /**
   * 세션에 붙인 앱 폴더(#4684) — createSession 이 세션 컨테이너를 청할 때 실을 «붙어 있어야 할 앱» 목록(붙은 앱 기록 × 붙인 사람의
   *  동의 × 앱 상태)과, 새 id 복원 때 옛 세션의 붙은 앱을 새 id 로 넘기기. DB 를 탄다 → 게이트웨이 전용.
   *  노드 에이전트에는 등록이 없어 undefined 이고 호출부는 목록을 싣지 않는다(브로커가 앱 폴더를 건드리지 않는다).
   */
  sessionAppFolders?: {
    listFor: (sessionId: string) => Promise<string[]>;
    carry: (fromId: string, toId: string) => Promise<SessionCarry>;
    /** 새 번호의 행이 선 뒤, 담당을 직접 고르지 않은 옛 대화를 맡던 담당을 적는다. carry 는 행이 서기 전에 불려 적을 자리가 없다. */
    carryHeld: (fromId: string, toId: string) => Promise<void>;
    /** 만든 직후 — 확보 응답의 앱 폴더 결과를 남기고(#4786 — 못 읽은 목록은 undefined), 실은 목록과 지금 목록이 다르면 한 번 더 맞춘다(기다리지 않는다). */
    afterCreate: (sessionId: string, sent: readonly string[] | undefined, madeApps?: unknown, ensureStartedAt?: number) => void;
  };
  /**
   * 이 워크스페이스가 구성원 AI 계정(Claude) 커넥터를 쓰나(#4213 T6 #4427 — org_runtime_config.allow_member_ai_connectors).
   *  «allowed» 가 아니면(blocked · unknown) createSession·대화 런타임이 claude 에 claude.ai 커넥터를 싣지 않는다 —
   *  판정은 terminal/claude-ai-connectors-policy.ts 한 곳(fail-closed). DB 를 탄다 → 게이트웨이 전용. 노드 에이전트에는 등록이 없어
   *  undefined 이고 그 판정은 «막지 않음» 이다 — 노드 세션은 그 사람 컴퓨터의 Claude 라 이 정책은 안내문으로만 닿는다.
   */
  memberAiConnectorsPolicy?: () => Promise<"allowed" | "blocked" | "unknown">;
  /**
   * 새 클라우드 컨테이너를 띄워도 되나(#6266 — 플랜의 주간 컴퓨팅 크레딧). 안 되면 402 를 던진다. 계정 서버에 묻는다 → 게이트웨이 전용.
   *  노드 에이전트에는 등록이 없어 undefined 다 — 사람 컴퓨터의 세션은 크레딧을 쓰지 않는다.
   */
  assertCloudCompute?: () => Promise<void>;
  /** 매니지드 코덱스가 회수 때 보관한 색인을 새 컨테이너에 복원한다. */
  restoreCodexCache?: (osUser: string, sessionId: string, conversation: string) => Promise<boolean>;
}

/** 선언된 능력 이름 — 배선 가드가 이 목록으로 index.ts 를 검사한다(추가하면 가드가 자동으로 요구한다). */
export const GATEWAY_CAPABILITY_NAMES = ["materializeMemberGit", "resolveGitSecret", "leaseGitSecretForNode", "memberHasSessionSecrets", "kitSeedDeps", "mintAppToken", "materializeAppAssets", "harnessSeat", "outboxHost", "assertSessionCwdVisible", "sessionAppFolders", "sessionAssets", "memberAiConnectorsPolicy", "assertCloudCompute", "restoreCodexCache"] as const;

const caps: GatewayCapabilities = {};

/** 게이트웨이 부팅이 자기 구현을 꽂는다. 노드는 부르지 않는다(게스트의 kitSeedDeps 만 예외 — 머리말). */
export function registerGatewayCapabilities(impl: GatewayCapabilities): void {
  Object.assign(caps, impl);
}

/**
 * 능력 하나를 꺼낸다. 없으면 undefined — 호출부는 '없음' 분기를 타야 한다(던지지 않는다).
 *  게이트웨이인데 없으면 **한 번 크게 운다**: 등록을 빠뜨린 사고는 조용하면 몇 주 안 들킨다
 *  (자격이 안 뿌려져도 세션은 뜨고, 공개 레포는 그냥 clone 된다 — 사설 레포에서만 터진다).
 */
const warned = new Set<string>();
export function gatewayCapability<K extends keyof GatewayCapabilities>(name: K): GatewayCapabilities[K] {
  const fn = caps[name];
  if (!fn && !onNode() && !warned.has(name as string)) {
    warned.add(name as string);
    console.error(`[gateway-capabilities] '${String(name)}' 이 등록되지 않았다 — 게이트웨이인데 이 능력이 없으면 `
      + "git 자격이 조용히 빠진다(사설 레포 clone·세션 자격 주입 실패). src/index.ts 의 registerGatewayCapabilities 를 확인하라.");
  }
  return fn;
}
