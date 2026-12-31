// 분산 노드(#869) — 게이트웨이측 노드 레지스트리.
// 노드 에이전트가 아웃바운드로 연결(/node/ws, Bearer 노드토큰)하는 단일 WSS 를 받아
//  ① RPC(세션 CRUD 등 타입드 ops — 임의 셸 없음) ② 상태 push 수신(3s 스냅샷)
//  ③ 브라우저 웹터미널 ↔ 노드 attach 채널 릴레이(raw 바이트 무디코드 — terminal-pty 원칙)
// 를 다중화한다. 정책(가시성·소유·초대 검증)은 전부 이쪽(게이트웨이)이 소유한다(F7 정책/실행 분리).
import { WebSocketServer, type WebSocket } from "ws";
import type { Server, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { logger } from "../log.js";
import { servedAgentVersion } from "./agent-bundle.js";   // #1713 — 노드에게 알려줄 서빙 번들 지문(단일 출처)
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import {
  NODE_WS_PATH, PROTO_VER, CLOSE_SELF_NODE, decodeChanFrame, parseMsg, nodeSessionVisible, projectNodeSession, nodeCaps, nodeHarnesses, harnessesFromUpdate, nodeLogins, NODE_BASELINE_OPS, NODE_BASELINE_HARNESSES,
  type NodeToGwMsg, type GwToNodeMsg, type NodeOp, type NodeResources, type TaskDoneMsg, type LeaseSeat,
} from "./protocol.js";
import { authNodeTokenDetailed, getNode, touchNode, appendNodeLinkEvent, type OrgNode } from "./store.js";
import { denialMessage, denialKey, shouldLogDenial, type NodeAuthOutcome } from "./auth-denial.js";   // #2161
import { clearNodeSessions, loadNodeStates, saveNodeState, sessionsDigest, shouldPersist } from "./node-state-store.js";
import { beatRefreshes } from "./state-freshness.js";   // #2600 T2 d6 — 박동은 스냅샷이 있을 때만 나이를 되돌린다
import { sharesGatewayTmux, hasSelfProbeCandidate, shouldMarkSelfNode, declaredSessionHost, nodeSnapshotSessions, nodeSnapshotVerdict, sessionHostVerdict, hostOwnedSnapshot, relayNodeId, remoteNodeCoordinate, sessionHostTarget, selfNodeMessage, SELF_NODE_REASON, type SessionHostTargetWhy } from "./self-node.js";
import { makeTmuxCallCensus, censusSite } from "../terminal/tmux-call-census.js";   // #2600 T2 d6 — 판정 계수(같은 세 칸: 슬러그·축·호출부)
import { selfNodePossible } from "../exec-topology.js";   // #2599 T2 — 「이 판정이 성립하는 배포인가」의 선결 조건
import { currentTenant, withTenant, type TenantContext } from "../org/tenant-context.js";
import { scopeKey, nodeUpgradeTenant } from "./registry-scope.js";
import { isStopKey } from "../terminal/stop-key.js";
import type { AttachSessionOptions, ControlMsg } from "../terminal/terminal-pty.js";
import { cleanModelMenus, type ModelMenus } from "../terminal/harness-models.js";   // #5962 — 노드가 보고한 모델 목록(남의 PC 값이라 거른다)

// 웹터미널 close 코드 확장(#869) — 로컬 4410(session-gone)/4403(no-access) 체계에 노드 사유를 더한다.
export const CLOSE_NODE_OFFLINE = 4462; // 노드 미연결(꺼짐·절전·네트워크) — 클라는 재시도 유지(일시 상태일 수 있음)

const RPC_TIMEOUT_MS = 15_000;   // create 가 mkdir·워크트리로 수 초 걸릴 수 있어 여유
// 노드 WSS liveness(#687 패턴) — §10 "온오프 즉각 인지": 정상 종료/절전은 close 이벤트로 즉시,
//  반쯤 열린 연결(VPN 절단 등)은 ping 무응답 1주기로 → 오프라인 인지 상한 ≈ 2×10s.
const HEARTBEAT_MS = 10_000;
const STATE_STALE_MS = 12_000;   // 상태 push(3s) 기준 신선 임계 — 넘으면 attach 정책 판정 전 RPC 로 재확인
const TOUCH_MIN_MS = 60_000;     // last_seen DB 갱신 스로틀

type LiveWS = WebSocket & { isAlive?: boolean };

interface Pending { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

interface NodeConn {
  node: OrgNode;
  ws: LiveWS;
  nextReq: number;
  pending: Map<number, Pending>;
  nextChan: number;
  chans: Map<number, { browser: WebSocket; opened: boolean }>;
  lastTouch: number;
  // 이 연결이 **언제 붙었나**(#2172) — '가장 최근에 켠 내 컴퓨터'를 새 세션의 기본 실행 노드로 고르기 위한 근거.
  //  last_seen(60s 스로틀)·상태 push(3s)는 온라인인 동안 계속 갱신돼 노드끼리 구분이 안 된다 — 필요한 건 '언제부터' 다.
  connectedAt: number;
  hasDocker: boolean;
  // 이 노드가 실제로 할 수 있는 op(#905 C4). hello 전에는 **기준선으로 시작한다** — hello 는 연결 직후 오지만
  //  그 사이 도착한 req 를 "미지원"으로 오판해 떨구면 안 되기 때문(구 노드도 기준선은 전부 한다).
  caps: Set<string>;
  //  #6827 — 이 연결이 마지막으로 올린 목록. 다음 목록과 견주어 혼자 사라진 세션을 찾는다. 연결 수명만 든다: 다시 붙은 뒤의 첫 목록은
  //   끊긴 사이의 일을 담고 있어 견줄 것이 없다(그 사이 끝난 것은 임대가 다룬다 — execution-watch).
  listed?: SessionInfo[];
  hello?: true;          // #6704 — hello 를 받았다. 그 전의 caps·하네스는 기준선이라 «못 한다» 는 근거로 쓰지 않는다.
  harnesses: string[];   // #1713 — 이 노드가 실제로 띄울 수 있는 하네스(hello 보고 · 미보고면 기준선)
  //  #5962 — 이 노드의 AI 가 실제로 고를 수 있는 모델(hello · models 보고). null = 모른다(구 번들 · 못 읽음) → 화면·검사는 카탈로그.
  models: ModelMenus | null;
  //  #6237 — 이 PC 의 AI 가 로그인돼 있나(hello · logins 보고 — 하네스 키 → 참 · 거짓, 없는 키 = 모름). null = 구 번들(모름).
  //   연결 수명만 든다(DB 에 적지 않는다) — 꺼진 PC 의 로그인은 쓸 데가 없고, 다시 붙으면 hello 가 새로 싣는다.
  logins: Record<string, boolean> | null;
  codexVersion?: string;   // 현 연결의 보고만 쓴다. 재연결 직후 이전 연결의 버전을 보여 주지 않는다.
  // 이 연결이 속한 테넌트(공유 게이트웨이). 업그레이드 헤더에서 한 번 정하고 연결 수명 내내 고정한다 —
  //  WS 이벤트 핸들러는 Express 를 안 타므로 요청 컨텍스트가 없다(아래 inTenant 가 이 값으로 다시 연다).
  //  단일 테넌트 배포에서는 null(종전 그대로 컨텍스트 없이 돈다).
  tenant: TenantContext | null;
}

// 노드 세션 스냅샷 — 노드가 끊겨도 유지해 '오프라인 노드의 세션'을 계속 보여준다.
//  res = 상시 노출 리소스(§10) — 스케줄러의 배치 입력(오프라인이면 후보 제외라 stale 무해).
// ★ #1834 — 이 Map 은 **정본이 아니라 캐시**다. 정본은 DB(org_node_state)이고 부팅 때 hydrateNodeStates 가
//  여기를 채운다. 종전엔 이게 유일한 저장소라 게이트웨이를 재배포할 때마다 노드 세션 목록이 통째로 비었고,
//  노드가 다시 붙을 때까지(최악 33초) 살아 있는 세션이 화면에서 사라졌다 — 그 빈 판을 본 세션 화면이
//  '이 세션은 없어졌다'로 오판해 다른 세션으로 갈아타는 사고까지 났다(web/v2/panes-parts.ts 주석).
//  조회는 계속 이 캐시가 답한다(동기 API 유지 — 목록 API 가 조회마다 DB 를 때리지 않는다).
interface NodeState { ts: number; sessions: SessionInfo[]; name: string; kind: string; owner: string; res: NodeResources | null;
  /** #2600 T2 — 선언된 세션 호스트인가. **상태와 함께 다닌다** — 면제가 «지금 연결돼 있나» 에 걸리면
   *  부팅 직후(연결 0) 판정에서 선언이 안 보여 sticky 오분류가 난다(node-state-store 의 같은 주석). */
  sessionHost: boolean }

// ── 인메모리 맵의 **테넌트 스코프** (#2044) ─────────────────────────────────
// 판정(나눠야 하는가·어느 스코프인가)은 순수 모듈 registry-scope.ts 가 소유한다 — 사연·불변식은 거기 머리말.
//  여기서는 그 키로 맵을 읽고 쓰기만 한다.

/** 맵 키 — 인자 없이 부르면 **지금 요청의 테넌트**, `t` 를 주면 그 테넌트(WS 이벤트는 요청 밖이라 연결이 들고 있다). */
function keyOf(nodeId: string, t?: TenantContext | null): string {
  return scopeKey(nodeId, (t === undefined ? currentTenant() : t)?.id ?? null);
}
/** 지금 스코프의 항목만 훑는다 — `[노드id, 값]`. 자가호스팅에선 전부가 한 스코프라 종전과 같다. */
function* inScope<V>(m: Map<string, V>): Generator<[string, V]> {
  const p = keyOf("");   // `<스코프><SEP>` = 이 스코프의 접두사
  for (const [k, v] of m) if (k.startsWith(p)) yield [k.slice(p.length), v];
}
/** 이 연결의 테넌트로 컨텍스트를 연다 — WS 핸들러는 Express 를 안 타 컨텍스트가 없다(단일 테넌트면 그대로 호출). */
function inTenant<T>(c: NodeConn, fn: () => T): T {
  return c.tenant ? withTenant(c.tenant, fn) : fn();
}

const conns = new Map<string, NodeConn>();
const states = new Map<string, NodeState>();
// 정본에 마지막으로 쓴 것 — 같은 목록을 3초마다 다시 쓰지 않기 위한 기억(node-state-store.shouldPersist).
const persisted = new Map<string, { digest: string; at: number }>();
/** 노드별 실행 OS(process.platform) — hello·연결 시 채우고 끊겨도 남긴다(#6314 세션 제목 Windows 판정). */
const platforms = new Map<string, string>();
function rememberPlatform(nodeId: string, platform: string | null | undefined): void {
  const p = String(platform || "").trim();
  if (p) platforms.set(keyOf(nodeId), p);
}
function platformOf(nodeId: string): string | null {
  return platforms.get(keyOf(nodeId))
    || conns.get(keyOf(nodeId))?.node.platform
    || null;
}
/** 세션 배지·화면용 — 기억된 실행 OS. 없으면 null(추측하지 않는다). */
export function nodePlatform(nodeId: string): string | null {
  return platformOf(nodeId);
}
/** DB·복원 목록이 채운 platform 을 동기 캐시에 남긴다(끊긴 노드 세션 배지용). */
export function rememberNodePlatform(nodeId: string, platform: string | null | undefined): void {
  rememberPlatform(nodeId, platform);
}

/**
 * 부팅 hydrate — 정본(org_node_state)에서 캐시를 채운다. **재배포가 목록에 보이지 않게 하는 자리**다.
 *
 * 이미 그 노드가 붙어 상태를 보고했으면 건너뛴다(라이브 보고가 정본보다 신선하다 — 부팅 레이스 안전).
 *  복구한 스냅샷의 ts 는 과거라, 그 노드에 attach 할 때는 nodeCanAttach 가 STATE_STALE_MS 로 걸러 노드에
 *  목록을 다시 물어본다(오래된 근거로 attach 를 통과시키지 않는다).
 */
export async function hydrateNodeStates(): Promise<number> {
  const rows = await loadNodeStates();
  let n = 0;
  //  #6704 — 옮겨 간 세션을 먼저 적는다. 못 읽으면 다음 이동 정비가 다시 채운다(execution-watch).
  await (await import("../agent-runtime/turn-transfer-store.js")).departures().then((all) => { for (const d of all) departNodeSession(d.node, d.run); })
    .catch((err) => logger.warn({ err }, "옮겨 간 세션 목록을 읽지 못함(비치명)"));
  for (const r of rows) {
    const k = keyOf(r.nodeId);
    if (states.has(k)) continue;
    states.set(k, { ts: r.reportedAt, sessions: r.sessions.filter((x) => isListedSession(x) && !departed.get(k)?.has(x.id)), name: r.name, kind: r.kind, owner: r.owner, res: r.res, sessionHost: r.sessionHost });
    persisted.set(k, { digest: sessionsDigest(r.sessions, r.res?.codex_version), at: r.reportedAt });
    n++;
  }
  logger.info({ nodes: n, sessions: rows.reduce((a, r) => a + r.sessions.length, 0) }, "노드 세션 스냅샷 복구(정본 org_node_state)");
  // 복구한 스냅샷으로 **그 자리에서** 자기노드를 판정한다(#2172). 종전엔 판정이 노드의 라이브 push 에만
  //  달려 있어서, 부팅~첫 push 사이에 게이트웨이 자신이 세션 생성 목록에 노출됐다. 그 근거(세션 목록)는
  //  방금 정본에서 읽어 왔으니 기다릴 이유가 없다. 비치명 — 못 해도 다음 push 가 다시 본다.
  await probeSelfNodes();
  return n;
}
let heartbeat: NodeJS.Timeout | null = null;

export interface NodePublic { id: string; name: string; kind: string; owner: string; online: boolean; lastStateTs: number | null; sessions: number; connectedAt: number | null; models?: ModelMenus | null; logins?: Record<string, boolean> | null }

// 관리/생성폼용 노드 현황(연결 관점) — DB 목록과 조인은 라우트가(여긴 라이브 연결만 안다).
export function liveNodes(): NodePublic[] {
  const out: NodePublic[] = [];
  const seen = new Set<string>();
  for (const [id, c] of inScope(conns)) {
    const st = states.get(keyOf(id));
    out.push({ id, name: c.node.name, kind: c.node.kind, owner: c.node.owner_member, online: true, lastStateTs: st?.ts ?? null, sessions: st?.sessions.length ?? 0, connectedAt: c.connectedAt, models: c.models, logins: c.logins });
    seen.add(id);
  }
  for (const [id, st] of inScope(states)) {
    if (seen.has(id)) continue;
    out.push({ id, name: st.name, kind: st.kind, owner: st.owner, online: false, lastStateTs: st.ts, sessions: st.sessions.length, connectedAt: null });
  }
  return out;
}

export function nodeCodexVersion(id: string): string | undefined { return conns.get(keyOf(id))?.codexVersion; }

export function nodeOnline(id: string): boolean { return conns.has(keyOf(id)); }
/** 마지막으로 끊긴 때. 이 서버가 뜬 뒤 붙은 적이 없으면 없다. */
const downAt = new Map<string, number>();
export const NODE_SETTLE_MS = 45_000;
/** 곧 다시 붙을 수 있는 동안인가(순수). down 이 없으면 서버가 뜬 때부터 센다 — 서버를 새로 올리면 모든 노드가 몇 초 끊겼다 붙는다(#6909). */
export const settlingAt = (online: boolean, down: number | undefined, boot: number, now: number): boolean => !online && now - (down ?? boot) < NODE_SETTLE_MS;
const bootAt = Date.now();
/** 막 끊겼다. 아직 사람에게 «끊겼다» 고 말할 때가 아니다. 붙어 있는지 묻는 자리는 nodeOnline 을 쓴다. */
export function nodeSettling(id: string): boolean { const k = keyOf(id); return settlingAt(conns.has(k), downAt.get(k), bootAt, Date.now()); }

/**
 * 이 테넌트의 노드들을 «게이트웨이가 세션 목록의 소유를 놓아도 되나» 의 입력 모양으로 (#2600 T2 d4).
 *  판정 자체는 순수 술어 `self-node.gatewayDefersToSessionHost` 가 한다 — 여기는 **재료만** 모은다.
 *
 * ⚠ 선언은 **상태 스냅샷**에서 읽는다(연결이 아니라). `NodeState.sessionHost` 머리말의 그 이유와 같다 —
 *  연결에서 읽으면 부팅 직후처럼 연결이 없는 순간에 선언이 안 보인다. 그리고 스냅샷이 아직 없는 노드는
 *  이 목록에 **안 들어간다** = 그 노드로는 소유를 놓지 않는다(fail-closed).
 */
export function sessionHostsInScope(now: number = Date.now()): Array<{ declared: boolean; online: boolean; stateAgeMs: number | null }> {
  return scopeNodeFacts(now).map(({ declared, online, stateAgeMs }) => ({ declared, online, stateAgeMs }));
}

/**
 * 이 스코프 노드들의 판정 재료 한 벌 — 선언·온라인·스냅샷 나이·세션 (#3892 리뷰).
 *  `sessionHostsInScope`·`nodeSessionsInScope`·`sessionHostSnapshotSessions` 가 같은 루프를 각자 들고 있었다 — 재료에 칸이
 *  늘면(`nodeSnapshotVerdict` 가 볼 값) 사본 중 하나만 고쳐지는 모양이 된다(#789 가 알림 스윕 사본 하나만 고쳐 겪은 그것). 여기 한 곳만 고친다.
 */
function scopeNodeFacts(now: number): Array<{ declared: boolean; online: boolean; stateAgeMs: number | null; sessions: readonly SessionInfo[] }> {
  const out: Array<{ declared: boolean; online: boolean; stateAgeMs: number | null; sessions: readonly SessionInfo[] }> = [];
  for (const [id, st] of inScope(states)) {
    out.push({ declared: declaredSessionHost({ session_host: st.sessionHost }), online: conns.has(keyOf(id)), stateAgeMs: now - st.ts, sessions: st.sessions });
  }
  return out;
}

/**
 * 이 노드의 세션 호스트 **선언을 메모리에서 내린다** — 브로커가 «내렸다» 고 알려 올 때. (#2600 T2 d5-b)
 *
 * ★ DB(`org_node.session_host`)만 내리면 부족하다. 목록 소유 판정이 읽는 것은 **상태 스냅샷**이고
 *  (`sessionHostsInScope` → `st.sessionHost`), 그 값은 이 프로세스 메모리에 산다. 거기를 안 내리면
 *  게이트웨이가 재시작할 때까지 그 행이 계속 «선언» 으로 남아 `every()` 를 깨뜨린다 — 고치려던 그
 *  증상이 그대로다.
 *
 * ⚠ 스냅샷 자체는 **지우지 않는다.** 세션 목록은 다른 자리(`nodeSnapshotSessions`)도 쓰고, 그 노드가
 *  아직 무언가를 들고 있을 수 있다. 여기서 내리는 것은 «주인 노릇» 한 가지뿐이다.
 *
 * @returns 실제로 내렸나(이미 선언이 아니거나 스냅샷이 없으면 false — 멱등)
 */
export function undeclareSessionHostState(nodeId: string, t?: TenantContext | null): boolean {
  const k = keyOf(nodeId, t);
  const st = states.get(k);
  if (!st || !st.sessionHost) return false;
  states.set(k, { ...st, sessionHost: false });
  return true;
}

/**
 * 이 노드 **하나**가 선언된 세션 호스트인가 — 좌표 접기(`self-node.sameTmuxCoordinate`)가 쓰는 재료 (#3745).
 *
 * `sessionHostsInScope` 는 «이 테넌트에 자격 있는 주인이 있나» 를 묻는 자리(목록 소유)라 id 를 안 돌려준다.
 *  여기는 반대로 «**이 좌표**가 세션 호스트를 가리키나» 다 — 박스 세션에 붙은 그 좌표는 다른 기계가 아니라
 *  같은 tmux 를 뜻하므로 릴레이 지시로 쓰지 않는다(사연은 그 술어 머리말).
 *
 * ⚠ 판정은 `declaredSessionHost` **한 곳**을 부른다(fail-closed — 모르는 노드는 false).
 * ⚠ 온라인·신선도를 **묻지 않는다.** 이 질문은 «지금 답할 수 있나» 가 아니라 «다른 기계인가» 이고,
 *  선언된 세션 호스트는 꺼져 있어도 다른 기계가 아니다. 목록 소유(`gatewayDefersToSessionHost`)가
 *  생사를 함께 보는 것과 갈리는 지점이라 여기 적어 둔다.
 */
export function isSessionHostNode(nodeId: string): boolean {
  const id = String(nodeId ?? "").trim();
  if (!id) return false;
  return declaredSessionHost({ session_host: states.get(keyOf(id))?.sessionHost });
}

/** 신선 임계 — 목록 소유 판정도 attach 정책과 **같은 자**를 쓴다(둘이 갈리면 «붙을 수는 있는데 목록엔 없다»가 난다). */
export const NODE_STATE_STALE_MS = STATE_STALE_MS;
/** RPC 한 번의 상한(`nodeRpc`) — 아웃박스 한 행이 sending 에 머무는 상한의 합(`sessions/outbox-exec.test` E15)이 이 값을 센다. */
export const NODE_RPC_TIMEOUT_MS = RPC_TIMEOUT_MS;

// 자동화 접수에는 도구 확인(최대 15초)과 터미널 시작이 포함된다. #21099는 26초 뒤 시작했다.
//  고객 기기의 격리 실행(#6707)은 느린 컴퓨터의 가상 머신이라 첫 세션이 오래 걸린다. 먼저 포기하면 실패로 답한 뒤에 세션이 생겨 남는다.
export function rpcTimeoutMs(op: NodeOp, nodeId = ""): number {
  if (GUEST_NODE_RE.test(nodeId) && GUEST_SLOW_OPS.has(op)) return 90_000;
  return op === "runAction" ? 45_000 : RPC_TIMEOUT_MS;
}
/** 사람의 컴퓨터 안에서 도는 격리 실행(#6707)의 번호인가. 등록이 지워진 것도 번호로 안다. */
export const isGuestNode = (nodeId: string): boolean => GUEST_NODE_RE.test(nodeId);
const GUEST_NODE_RE = /^guest-[0-9a-f]{16}$/, GUEST_SLOW_OPS: ReadonlySet<NodeOp> = new Set<NodeOp>(["create", "createAppSession", "forkSession"]);

/**
 * 판정 계수 창 — 이 값마다 «어느 테넌트에서, 어떤 사유로, 어느 호출부가» 물었는지 표로 낸다 (#2600 T2 d6).
 *  ⚠ 이 계수기는 tmux 호출용으로 만들었지만 세는 모양이 `(슬러그, 축, 호출부)` 라 그대로 쓴다 —
 *   여기서 «축» 은 동사가 아니라 **판정 사유**(`sessionHostVerdict.why`)다.
 */
const DEFERS_CENSUS_EVERY = 200;
const defersCensus = makeTmuxCallCensus(DEFERS_CENSUS_EVERY);

/**
 * **이 자리에서 게이트웨이가 세션 목록 소유를 놓나** — 스코프 수집 + 판정을 한 번에 (#2600 T2 d6).
 *
 * ── 왜 함수로 모았나 ─────────────────────────────────────────────────────────
 * `gatewayDefersToSessionHost(sessionHostsInScope(), NODE_STATE_STALE_MS)` 라는 **똑같은 한 줄이 세 곳**에
 *  있었다(목록 라우트·프로젝트 라우트·알림 스윕). 세 벌이면 하나만 고쳐지고 나머지가 남는다 — 이 프로젝트가
 *  이미 그 사고를 한 번 겪었다(#789 가 알림 스윕의 한 사본만 고쳤다).
 *
 * ── 그리고 계기가 필요하다 ──────────────────────────────────────────────────
 * 실측(2026-09-08): 같은 술어가 **알림 스윕에서는 참**(그 자리 tmux 호출 0)인데 **목록 라우트에서는 거짓**이라
 *  `list-sessions` 를 5~8/분 쳤다. 불리언만으로는 이유를 못 묻는다. 여기서 사유(`why`)와 **호출부**(스택)를
 *  함께 세면 그 어긋남이 로그에 그대로 나온다 — 「호출부 칸」이 tmux 계수에서 한 일과 같은 방식이다.
 *  계수가 실패해도 판정은 그대로 간다(비치명).
 */
export function gatewayDefersHere(now: number = Date.now()): boolean {
  const v = sessionHostVerdict(sessionHostsInScope(now), STATE_STALE_MS);
  recordDefers(v.why);
  return v.owns;
}

/** 판정 계수 한 칸 — 소유 판정을 묻는 자리는 전부 여기로 센다(호출부는 스택에서 뽑는다). 비치명. */
function recordDefers(why: string): void {
  try {
    const rows = defersCensus.record(currentTenant()?.slug, why, censusSite(new Error().stack));
    if (rows) logger.info({ defersCensus: { window: DEFERS_CENSUS_EVERY, rows } }, "세션 호스트 소유 판정 계수(창)");
  } catch { /* 계수 때문에 판정이 흔들리면 안 된다 */ }
}

/**
 * 이 테넌트의 **중앙(박스) 세션** — 소유가 넘어갔으면 선언된 세션 호스트 스냅샷의 합, 아니면 null (#2600 T2 d6).
 *  판정·합·«비면 모름» 규율은 순수 함수 `self-node.hostOwnedSnapshot` 이 하고, 여기는 **재료만** 모은다.
 *
 * ⚠ 판정과 합이 **같은 순간의 같은 재료**를 보게 한 번에 모은다(동기 — 그 사이에 스냅샷이 바뀔 틈이 없다).
 * ⚠ 사유는 소유 판정 계수에 같이 센다 — 소비자가 계속 tmux 를 친다면 «왜 못 넘겼나» 가 거기 나온다
 *  (`empty` = 판정은 ok 인데 호스트들이 본 세션이 0 — 모름으로 접었다).
 */
export function hostOwnedCentralSessions(now: number = Date.now()): SessionInfo[] | null {
  //  재료는 `scopeNodeFacts` 한 벌이다(#3892 리뷰 — 루프 사본이 늘면 칸이 늘 때 하나만 고쳐진다).
  const r = hostOwnedSnapshot(scopeNodeFacts(now), STATE_STALE_MS);
  recordDefers(r.why);
  return r.rows;
}

/**
 * **중앙(박스) 세션 목록**의 출처 한 곳 — 소유가 넘어갔으면 세션 호스트 스냅샷, 아니면 게이트웨이 tmux (#2600 T2 d6).
 *
 * ── 왜 한 곳인가 ─────────────────────────────────────────────────────────────
 * «지금 중앙 tmux 에 무엇이 있나» 를 묻는 자리가 이름만 다르게 여럿이다 — 자기노드 판정(`probeSelfNodes`)·
 *  관리자 세션 뷰(CP idle 이 60초마다)·desired 백필. 셋이 각자 `listSessionsRaw()` 를 부르면 d4 가 목록 라우트와
 *  알림 스윕을 옮긴 뒤에도 그 테넌트에 분당 ~50번 tmux 가 남는다(2026-09-11 계수 실측). 출처를 여기 하나로 두면
 *  «소유가 넘어간 테넌트에서 게이트웨이는 tmux 를 안 묻는다» 가 그 셋에 한 번에 선다(가드 S14).
 *
 * ⚠ 행은 호스트가 **같은 함수**(`listSessionsRaw({strict})`)로 만든 것 그대로다 — 필드가 같다.
 * ⚠ `strict` · `recent` 는 종전 경로로 떨어질 때만 뜻이 있다. 호스트 스냅샷은 애초에 strict 관측만 올라온다(가드 S11).
 */
export async function listCentralSessions(opts?: { strict?: boolean; recent?: boolean }): Promise<SessionInfo[]> {
  const owned = hostOwnedCentralSessions();
  if (owned) return owned;
  const { listSessionsRaw } = await import("../terminal/sessions.js");
  return listSessionsRaw(opts);
}

/**
 * 이 세션 호스트가 **지금 본** 세션 id — 그 노드 하나의 관측 (#2600 T2 d6, 세션 장부의 `live`).
 *  null = 이 스코프에 그 id 의 선언된 호스트가 없거나 · 끊겼거나 · 스냅샷이 없거나 낡았다(호출부는 종전 tmux).
 *  자격 판정은 목록 소유·알림 스윕과 **같은 술어**(`nodeSnapshotVerdict`, 선언 필수)다 — 자를 다시 쓰지 않는다.
 */
export function sessionHostLiveIds(nodeId: string, now: number = Date.now()): string[] | null {
  const k = keyOf(nodeId);
  const st = states.get(k);
  if (!st) return null;
  const v = nodeSnapshotVerdict({ declared: declaredSessionHost({ session_host: st.sessionHost }), online: conns.has(k), stateAgeMs: now - st.ts }, STATE_STALE_MS, true);
  return v.take ? st.sessions.map((s) => s.id) : null;
}

/**
 * 이 세션의 일을 맡을 **세션 호스트** — 호스트 id, 아니면 null(호출부는 종전 게이트웨이 경로) (#2600 T2 d6).
 *  판정은 순수 함수 `self-node.sessionHostTarget` 이 하고, 여기는 재료(스냅샷 좌표·선언·자격 관측·op 지원)만 모은다.
 *  사유는 소유 판정 계수에 `session:<사유>` 로 센다 — 맡기지 못하는 이유가 프로덕션 로그에 그대로 나온다.
 *  ⚠ 방금 만든 세션의 보고가 스냅샷보다 빠르면 `session:absent` 가 아니라 **`session:no-coordinate`** 로 센다(#3773 재검증) —
 *   좌표(`nodeOfSession`)와 관측(`sessionHostLiveIds`)이 같은 스냅샷 항목을 동기로 읽으므로 스냅샷에 없는 세션은 좌표부터 없다.
 *   그래서 그 창은 자가호스팅의 모든 세션(좌표 없음)과 같은 사유로 보인다 — 가르려면 `gatewayDefersHere()` 를 함께 본다.
 */
export function sessionHostFor(sessionId: string, op: NodeOp, now: number = Date.now()): string | null {
  return sessionHostTargetFor(sessionId, op, now).host;
}

/**
 * `sessionHostFor` 의 형제 — 호스트와 **맡기지 못한 사유**를 함께 돌려준다 (#2600 T2 d6 · #3773).
 *  사유로 갈라야 하는 호출부가 쓴다: 아웃박스는 `no-coordinate` ∧ 소유가 넘어간 테넌트면 새 세션의 좌표를 잠깐 기다린다(`sessions/outbox-exec`).
 *  판정·계수는 **이 한 곳**이다 — 두 함수가 각자 판정하면 같은 물음이 두 벌이 되고 계수도 두 번 센다.
 */
export function sessionHostTargetFor(sessionId: string, op: NodeOp, now: number = Date.now()): { host: string | null; why: SessionHostTargetWhy } {
  const r = sessionHostTarget({
    sessionId,
    nodeId: nodeOfSession(sessionId),
    isSessionHost: isSessionHostNode,
    liveIds: (id) => sessionHostLiveIds(id, now),
    supports: (id) => nodeSupports(id, op),
  });
  recordDefers(`session:${r.why}`);
  return r;
}

/**
 * 이 세션이 **정말 다른 기계의 것인가** — 노드 id 면 그 기계, null 이면 이 게이트웨이의 세션 (#2600 T2 d6).
 *  판정은 순수 함수 `self-node.remoteNodeCoordinate` 가 하고, 여기는 재료(스냅샷 좌표·선언·중앙 세션)만 모은다.
 *  대화창(`chat-routes`)과 대화 파일 감시자(`transcript-watch`)가 **같은 이 함수**를 부른다 — 두 벌이면 한쪽만 고쳐진다.
 * @param gone 게이트웨이 tmux 의 «그 세션 없음» 확답(소유가 안 넘어간 테넌트에서만 불린다 — 시험 seam 이 이걸 바꿔 끼운다)
 */
export async function remoteNodeOfSession(sessionId: string, gone: (id: string) => Promise<boolean>): Promise<string | null> {
  const nodeId = nodeOfSession(sessionId);
  if (!nodeId) return null;   // 좌표가 없다 — 중앙 세션 집합을 모을 이유도 없다(계수도 안 센다)
  const owned = isSessionHostNode(nodeId) ? null : hostOwnedCentralSessions();
  return remoteNodeCoordinate({
    sessionId, nodeId, isSessionHost: isSessionHostNode,
    centralIds: owned ? new Set(owned.map((s) => s.id)) : null,
    gone,
  });
}

/**
 * 이 테넌트의 노드들이 올린 세션 스냅샷 전량 — **가시성 필터 없이** (#2600 T2 d4).
 *  판정(무엇을 넣나)은 순수 술어 `self-node.nodeSnapshotSessions` 가 하고, 여기는 **재료만** 모은다.
 *
 * ⚠ 「모든 주인」을 봐야 하는 자리 전용이다(「답 기다림」 알림 스윕처럼) — 사람에게 보여 줄 목록에는
 *  쓰지 마라. 그쪽은 `nodeSessionsFor(viewer)` 가 가시성을 판정한다.
 */
export function nodeSessionsInScope(now: number = Date.now()): SessionInfo[] {
  const nodes = scopeNodeFacts(now);
  //  ★ 사유별 **세션 수**를 센다(아래 머리말) — 비치명이라 실패해도 목록은 그대로 나간다.
  try { recordSnapshotCensus(nodes, STATE_STALE_MS); } catch { /* 계수 때문에 목록이 흔들리면 안 된다 */ }
  return nodeSnapshotSessions(nodes, STATE_STALE_MS);
}

/**
 * 이 테넌트의 **선언된 세션 호스트**가 올린 세션 스냅샷 — 가시성 필터 없이 (#3892).
 *
 *  표식 되채우기 정비(`sessions/session-meta-heal-sweep.ts`) 전용이다. 세션 호스트엔 DB 가 없어 표식이 빈 판을 스스로
 *   못 고치고, 소유자 표식이 비면 `nodeSessionsFor(viewer)` 가 주인에게서도 그 행을 거른다 — 그래서 **가시성 필터 전**을 봐야 한다.
 *  ⚠ **선언된 호스트만**(`declaredOnly`) — 되채우기는 게이트웨이 tmux 경로로 나가는데, 그 길로 닿는 판은 매니지드 세션
 *   컨테이너뿐이다. 멤버 PC 노드의 판은 그 컴퓨터의 tmux 에 있어 게이트웨이가 칠 수 없다.
 *  ⚠ `nodeSessionsInScope` 를 거치지 않는다 — 그 안의 사유별 계수는 알림 스윕의 계기라 여기서 세면 숫자가 오염된다.
 */
export function sessionHostSnapshotSessions(now: number = Date.now()): SessionInfo[] {
  const nodes = scopeNodeFacts(now);
  return nodeSnapshotSessions(nodes, STATE_STALE_MS, true);
}

/** #5043 — 노드 하나의 스냅샷 재료(원격 PC 하네스 종료 규칙 전용). */
export interface NodeSnapshotFacts {
  nodeId: string;
  online: boolean;
  /** 마지막 상태 보고 뒤 지난 ms */
  stateAgeMs: number;
  /** 선언된 세션 호스트인가(매니지드 세션 컨테이너 — 그 세션은 중앙 규칙이 맡는다) */
  declared: boolean;
  /** 게이트웨이 자신이 도는 박스인가(같은 tmux — 그 세션은 중앙 경로가 맡는다, #2592) */
  self: boolean;
  sessions: readonly SessionInfo[];
}

/**
 * 이 테넌트의 노드별 스냅샷 — **가시성 필터 없이**, 노드 id 와 함께 (#5043 원격 PC 하네스 종료 규칙).
 *  `nodeSessionsInScope` 는 노드를 지우고 세션만 펼쳐 준다 — 끄기는 «그 세션이 어느 컴퓨터의 tmux 에 있나» 를 알아야 해서 따로 둔다.
 *  ⚠ 정비 전용이다(사람에게 보여 줄 목록에 쓰지 마라 — 그쪽은 `nodeSessionsFor(viewer)` 가 가시성을 판정한다).
 *  ⚠ 거르지 않는다 — 오프라인·낡음·세션 호스트·셀프 노드를 가르는 일은 부르는 쪽 판정(sessions/node-stop-rule.ts)이 사유와 함께 한다.
 */
/** #5043 — 이 노드가 마지막 스냅샷에서 «중앙 세션 호스트» 를 선언했나(모르면 false). 화면의 «적용 안 됨» 까닭에 쓴다 — 세션은 싣지 않는다. */
export function nodeDeclaresSessionHost(id: string): boolean {
  const st = states.get(keyOf(id));
  return !!st && declaredSessionHost({ session_host: st.sessionHost });
}

export function nodeSnapshotsInScope(now: number = Date.now()): NodeSnapshotFacts[] {
  const out: NodeSnapshotFacts[] = [];
  for (const [id, st] of inScope(states)) {
    out.push({
      nodeId: id, online: conns.has(keyOf(id)), stateAgeMs: now - st.ts,
      declared: declaredSessionHost({ session_host: st.sessionHost }), self: isSelfNode(id), sessions: st.sessions,
    });
  }
  return out;
}

/**
 * 스냅샷에서 **빠진 세션이 어느 사유로 빠졌나** 를 창 단위로 남긴다 (#3741 후속).
 *
 * ── 왜 (2026-09-09) ──────────────────────────────────────────────────────────
 * #3741 배포 뒤 카나리아에서 노드 스냅샷 합계 **29** 인데 스윕의 `observed` 는 최대 **12** 였다.
 *  «어디로 갔나» 를 밖에서 알 길이 없었다 — `nodeSnapshotSessions` 는 불리언으로 거르고 조용히
 *  버린다. 그래서 판정이 사유를 답하게 하고(`nodeSnapshotVerdict`), 여기서 그 사유별로 **세션 수**를
 *  누적한다. 노드 수가 아니라 **세션 수**인 이유가 질문 그 자체다: «29 중 17이 어디로 갔나».
 *
 * ⚠ 계수기는 tmux 계수·소유 판정 계수와 **같은 것**을 쓴다(세 칸: 슬러그·축·호출부). 축은 여기서
 *  «판정 사유» 이고, 세션 하나가 한 건이다. 창이 닫힐 때만 로그하고 그때 비운다 — 누적을 내면
 *  «지금도 빠지고 있나» 를 못 읽는다(그 사연은 `tmux-call-census` 머리말).
 */
const SNAPSHOT_CENSUS_EVERY = 500;
const snapshotCensus = makeTmuxCallCensus(SNAPSHOT_CENSUS_EVERY);
function recordSnapshotCensus(
  nodes: ReadonlyArray<{ declared: boolean; online: boolean; stateAgeMs: number | null; sessions: readonly unknown[] }>,
  staleMs: number,
): void {
  const slug = currentTenant()?.slug;
  const site = censusSite(new Error().stack);
  let rows: ReturnType<typeof snapshotCensus.record> = null;
  for (const n of nodes) {
    const why = nodeSnapshotVerdict(n, staleMs).why;
    //  세션이 0개인 노드도 **한 건은** 센다 — 그래야 «그 노드가 있었는데 세션이 없었다» 가 보인다.
    //   (없는 것을 지어내지 않되, 노드의 존재 자체는 사실이다.)
    const times = n.sessions.length || 1;
    for (let i = 0; i < times; i++) rows = snapshotCensus.record(slug, why, site) ?? rows;
  }
  if (rows) logger.info({ snapshotCensus: { window: SNAPSHOT_CENSUS_EVERY, rows } }, "노드 스냅샷 채택 사유 계수(창)");
}

/**
 * 지운 노드를 **이 프로세스의 기억에서도** 지운다(#3558). `store.deleteNode`(DB 3표) 직후에 부른다.
 *
 * 종전엔 삭제가 DB 만 지우고 여기 캐시는 그대로 뒀다. 그래서 **지운 노드가 게이트웨이 재시작 전까지 자기
 *  세션들을 계속 «소유»** 했다 — 스냅샷은 정본이 사라져도 메모리에 남고, 아래 셋이 전부 그 스냅샷을 읽는다:
 *   · `nodeOfSession()` 이 지운 노드를 답한다 → transcript·/seen·프롬프트가 **요청에 좌표가 없어도** 4462 → 503
 *   · `nodeSessionsFor()` 가 목록 행에 죽은 좌표를 실어 준다 → 새로고침해도 브라우저가 다시 `?node=<지운 노드>`
 *     로 붙어 2초마다 4462 를 맞는다(«이 세션의 노드가 연결돼 있지 않습니다 — 재연결 중…» 무한반복)
 *   · `liveNodes()` 가 지운 노드를 «오프라인» 으로 계속 보여준다
 *  즉 새로고침으로도 안 낫는다 — 좌표를 쥐고 있는 쪽이 브라우저가 아니라 **서버**이기 때문이다.
 *
 * 실측(2026-09-04, 매니지드 `lively-46e3`): 시험용 세션 호스트 노드 `t2607-sh` 를 지운 뒤 그 테넌트의 세션
 *  화면이 통째로 막혔다. 세션 호스트는 그 테넌트의 세션을 **전부** 스냅샷에 싣기 때문에 폭발반경이
 *  «그 노드의 세션» 이 아니라 **테넌트 전체**다.
 *
 * ⚠ 순서가 계약이다 — 연결을 **먼저** 떼고, 소켓을 **terminate** 한 뒤에 스냅샷을 지운다.
 *   · 연결을 먼저 떼면 곧 도착할 close 이벤트에서 `onNodeDisconnected` 가 «이미 교체됨» 으로 일찍 돌아가,
 *     방금 지운 행에 last_seen·연결이력을 되쓰지 않는다(그래서 정리는 여기서 직접 한다).
 *   · close 핸드셰이크를 기다리면 그 사이 도착한 상태 push 가 `applyState` 로 스냅샷을 **되살린다**.
 *
 * 다른 게이트웨이 프로세스가 그 노드를 물고 있었다면 그쪽 메모리까지는 못 지운다 — 캐시가 프로세스마다
 *  따로인 구조의 한계이고(맵 머리말), 노드는 한 게이트웨이에만 붙으므로 실무에서 그 창은 열리지 않는다.
 */
export function forgetNode(nodeId: string): void {
  const k = keyOf(nodeId);
  const c = conns.get(k);
  if (c) {
    conns.delete(k);
    for (const p of c.pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(new Error("node-offline"), { sent: true })); }   // 보낸 뒤 끊겼다 — 갔을 수 있다(#3773, nodeRpc 머리말)
    c.pending.clear();
    for (const { browser } of c.chans.values()) { try { browser.close(CLOSE_NODE_OFFLINE, "node-offline"); } catch { /* noop */ } }
    c.chans.clear();
    try { c.ws.terminate(); } catch { /* noop */ }
  }
  states.delete(k);
  persisted.delete(k);
}

/**
 * 그 노드가 꺼진 것이 확실할 때 부른다. 고객 기기의 격리 실행(#6707)은 앱이 «껐다» 고 알린다. 그 안의 세션도 모두 끝났다.
 *  그대로 두면 마지막으로 본 목록이 남아, 화면이 꺼진 노드에 재연결만 되풀이하고 «이어 열기»(게스트를 깨우는 길)로 가지 못한다.
 *  보통 노드에는 쓰지 않는다. 연결이 끊긴 것만으로는 세션이 끝났는지 알 수 없다(#835).
 */
export function endNodeSessions(nodeId: string): void {
  const k = keyOf(nodeId), st = states.get(k);
  try { conns.get(k)?.ws.terminate(); } catch { /* 이미 닫혔다 */ }   // 가상 머신이 통째로 꺼져 닫힘을 알리지 못한 연결
  if (st?.sessions.length) states.set(k, { ...st, sessions: [] });
  persisted.delete(k);
  void clearNodeSessions(nodeId).catch((err) => logger.warn({ err, node: nodeId }, "꺼진 노드의 스냅샷 정리 실패(비치명)"));
}
/** 앱이 껐다고 알려 온 격리 실행인가. 서버가 다시 떠도 알 수 있게 적어 둔 상태를 본다. */
async function nodeEnded(nodeId: string): Promise<boolean> {
  if (!GUEST_NODE_RE.test(nodeId)) return false;
  const { guestOf, guestStopped } = await import("./guest.js");
  const g = guestOf((await getNode(nodeId).catch(() => undefined))?.guest);
  return !!g && guestStopped(g);
}

// ── 게이트웨이 자신이 노드로도 등록된 경우(#2108) ──
//
// `lively node --daemon` 은 self-register 라, **게이트웨이가 도는 그 박스에서** 실행하면 평범한 member 노드로
//  목록에 들어온다. 게이트웨이엔 "이 노드가 나 자신인가"를 보는 눈이 없어 종전엔 그냥 남의 PC 처럼 다뤘다.
//  그런데 같은 박스면 **같은 tmux 서버**를 보므로(terminal/routes 344·project-routes 381 의 이중표기 주석이
//  이미 인정하는 사실) 한 세션이 두 경로로 접근된다: 박스 경로는 tmux 에 직접 물어 즉시 확답을 받고,
//  노드 경로는 3초 스냅샷을 거친다. 그래서 "중앙 컴퓨터로 고르면 열리는데 노드로 고르면 안 열린다"가 난다.
//  위탁 스케줄러에도 해롭다 — 같은 박스가 CENTRAL 과 원격 노드로 **두 번** 후보에 올라 용량이 이중계산된다.
//
// 판정은 **양성 확답만** 쓴다: 그 노드의 스냅샷 세션 id 중 하나가 **이 게이트웨이의 tmux 목록에도 있으면**
//  같은 tmux 서버다 = 자기 자신. 호스트명 비교 같은 대용물이 아니라 해로운 성질 그 자체를 재므로
//  ⓐ 오탐이 없고(원격 노드의 세션 id 가 이 박스 tmux 에 있을 수 없다) ⓑ 노드 에이전트 변경이 필요 없다
//  (구 번들에도 그대로 듣는다). 겹침이 없다고 '자신이 아니다'로 뒤집지는 않는다 — 세션이 하나도 없는
//  순간엔 볼 것이 없을 뿐이다(없음 ≠ 아니다). 그래서 한 번 선 판정은 유지한다(프로세스 재시작 시 재도출).
//
// 매니지드 공유 게이트웨이: 판정은 **박스 단위**이고 테넌트를 안 탄다 — 컨테이너 안에서 도는 노드는 어느
//  테넌트가 등록했든 자기 자신이 맞고(같은 tmux), 멤버의 개인 PC 는 이 박스 tmux 와 겹칠 수 없어 절대 안 걸린다.
//  겹친 id 자체는 어떤 응답에도 싣지 않는다(테넌트 간 노출 없음 — 노드마다 불리언 하나만 나간다).
//
// #2592 — 판정은 그대로 두고 **집행**을 늘렸다. 판정이 서는 순간 그 연결을 4409 로 끊는다(아래 probeSelfNodes).
//  판정을 DB 에 굳히지 않는 이유: 굳히면 «한 번 잘못 선 판정이 그 멤버의 PC 를 영원히 숨긴다» — #2108 이
//  호스트명 대용물을 거부한 것과 같은 비대칭이다. 프로세스가 새로 뜨면 첫 스냅샷에서 다시 도출된다(그 창은
//  아래 applyState 가 발견 기록을 판정 뒤로 미뤄 막는다).
const selfNodes = new Set<string>();          // states 와 같은 스코프 키

const SELF_PROBE_MS = 30_000;
/**
 * 판정 한 판이 목록 조회를 기다리는 상한 (#4135, 2026-09-28). 넘기면 그 판은 «판정 불가» 로 완결한다(tmux 를 못 본 것과 같은 갈래).
 *  왜: 판정의 약속은 프로세스에 하나(`selfProbing`)이고 applyState 는 그 약속이 끝난 뒤에야 스냅샷 구독자(발견 기록 · 세션 신원
 *  되채우기)를 부른다. 목록 조회가 한 번 안 끝나면 그 뒤의 **모든 노드의 모든 스냅샷**이 같은 약속에 매달려 구독자가 재시작 전까지
 *  안 불린다. 판정은 양성일 때만 표시하므로 상한으로 끊어도 거짓 판정은 생기지 않는다 — 다음 판(SELF_PROBE_MS 뒤)이 다시 본다.
 */
const SELF_PROBE_CAP_MS = 8_000;
let selfProbeAt = 0;
let selfProbing: Promise<void> | null = null;
const SELF_PROBE_TIMEOUT = "self-probe-timeout";
/** 지금 states 에 있는 것들을 판정 후보 형태로 — 순수 판정(hasSelfProbeCandidate)이 쓸 최소 형태만 넘긴다. */
function* selfProbeCandidates(): Generator<{ key: string; sessionCount: number; declared: boolean }> {
  //  `declared` 를 함께 넘긴다 — 선언된 세션 호스트는 후보가 아니다(면제가 tmux 를 묻기 **전에** 성립해야 한다).
  for (const [k, st] of states) {
    yield { key: k, sessionCount: st.sessions.length, declared: declaredSessionHost({ session_host: st.sessionHost }) };
  }
}
/**
 * 판정을 한 판 돌린다. **반환 프로미스는 «지금 낼 수 있는 판정이 다 났다»는 뜻**이다(#2592) —
 *  이미 도는 판정이 있으면 그것을, 스로틀·후보없음이면 즉시 완결을 준다. 호출부(applyState)가 이 값을
 *  기다린 뒤에야 발견 기록 구독자를 부르므로, «판정 서기 전 첫 스냅샷»이 DB 에 새는 창이 없다.
 */
function probeSelfNodes(): Promise<void> {
  if (selfProbing) return selfProbing;
  // ⚠ 순서가 중요하다 — **스로틀보다 먼저** 본다. 판정할 후보가 없으면 tmux 를 묻지도, 백오프를 쓰지도 않고
  //  물러난다. 부팅 직후가 정확히 그 상태이고(노드 WS 가 DB hydrate 보다 먼저 열린다), 종전엔 그 헛시도가
  //  30초를 먹어 그 동안 게이트웨이 자신이 목록에 남았다(#2172 실측 — 자기노드가 '내 노드' + 가장 최근
  //  연결이라 새 세션의 기본 실행 노드로까지 뽑혔다).
  if (!hasSelfProbeCandidate(selfProbeCandidates(), selfNodes)) return Promise.resolve();
  if (Date.now() - selfProbeAt < SELF_PROBE_MS) return Promise.resolve();
  selfProbeAt = Date.now();                   // 실패도 백오프시킨다(tmux 불통일 때 3초마다 재시도하지 않게)
  const run = (async () => {
    try {
      // strict — tmux 가 **답해서** 준 목록일 때만 쓴다. '못 봤다'를 빈 목록으로 접으면 판정 근거가 사라진다.
      //  #2600 T2 d6 — «게이트웨이 tmux 목록» 은 소유가 넘어간 테넌트면 선언된 세션 호스트 스냅샷의 합이다
      //   (listCentralSessions). 판정(sharesGatewayTmux)은 한 글자도 안 바뀐다 — **입력만** 같은 사실의 다른 출처다.
      //   ⚠ 이 판정을 `selfNodePossible()` 로 건너뛰지 않는다: 매니지드에서도 실제로 잡았다(2026-09-10 06:52Z, 선언이
      //    거둬졌는데 아직 붙어 있던 세션 호스트 둘). 종전엔 멤버 PC 가 영원히 후보라 30초마다 전 세션을 capture-pane 까지
      //    훑었다(2026-09-11 실측 분당 34 — 그 테넌트 tmux 호출의 절반).
      let cap: ReturnType<typeof setTimeout> | undefined;
      const listed = await Promise.race([
        listCentralSessions({ strict: true }),
        new Promise<never>((_, rej) => { cap = setTimeout(() => rej(new Error(SELF_PROBE_TIMEOUT)), SELF_PROBE_CAP_MS); cap.unref?.(); }),
      ]).finally(() => clearTimeout(cap));
      const mine = new Set(listed.map((s) => s.id));
      //  #6704 — 컴퓨터를 옮긴 세션은 같은 번호로 이쪽에 다시 뜬다. 꺼진 컴퓨터의 마지막 목록에는 그 번호가 남아 있어, 겹침을 근거로
      //   삼으면 이어받는 순간 그 컴퓨터를 «게이트웨이 자신» 으로 읽고 그 컴퓨터의 다른 세션까지 중앙 것으로 바꾼다. 이력을 못 읽으면 판정하지 않는다.
      for (const id of await (await import("../agent-runtime/turn-transfer-store.js")).movedRuns([...mine])) mine.delete(id);
      for (const [k, st] of states) {
        // #2600 T2 — **선언된 세션 호스트는 면제한다.** 그 노드는 게이트웨이와 같은 tmux 를 보는 것이
        //  정상이다(매니지드 세션 호스트는 같은 브로커 소켓으로 그 tmux 에 닿는다 — 그게 존재 이유다).
        //  ⚠ 판정(sharesGatewayTmux)은 손대지 않는다: 그 오탐 0 이 #2592 의 값어치라, «의도한 공유» 와
        //   «사고인 공유» 를 가르는 일은 **선언**이 한다. 선언은 admin 만 할 수 있다(node/routes.ts).
        //  ⚠ 여기서 건너뛰면 `selfNodes` 에 안 들어가고, 그러면 아래 소비처(relayNodeId 좌표 접기 ·
        //   nodeRelayAttach 거부 · hello 거부)가 **전부** 정상 동작한다 — 면제를 한 자리에만 둘 수 있는 이유다.
        if (!shouldMarkSelfNode({
          alreadyJudged: selfNodes.has(k),
          //  ★ **상태**에서 읽는다(연결이 아니라) — 부팅 직후 판정은 연결이 0인 채로 돈다.
          declaredSessionHost: st.sessionHost,
          gatewaySessionIds: mine,
          nodeSessionIds: st.sessions.map((s) => s.id),
        })) continue;
        selfNodes.add(k);
        //  로그엔 **맨 노드 id** 를 싣는다 — k 는 스코프 키라 앞에 구분자(NUL)가 붙어 나온다(실측 로그: node 값 앞의 \u0000).
        logger.warn({ node: conns.get(k)?.node.id ?? k },
          "이 노드는 게이트웨이 자신과 같은 tmux 를 씁니다 — 같은 박스입니다. 연결을 끊고 '중앙 컴퓨터'로 안내합니다");
        // #2592 — 판정이 선 바로 그 자리에서 **끊는다**. 두면 이 노드는 계속 스냅샷을 올리고(발견 기록·목록
        //  좌표의 원천), 화면이 그 좌표로 붙으면 릴레이 attach 가 열린다. 판정을 안 지나간 값이 하나도 없게
        //  하려면 원천을 닫는 것이 유일하게 확실하다. 아래 hello 도 같은 코드로 거부한다(재연결 즉시 종결).
        //  ⚠ 끊기 **전에** 구독자를 부른다 — 구독자(기존 행 정리)는 이 연결의 테넌트 컨텍스트가 필요하고,
        //   그 컨텍스트는 연결이 들고 있다(WS 이벤트엔 요청 컨텍스트가 없다 — inTenant 머리말).
        const c = conns.get(k);
        if (c) maybeCleanSelfNode(c);
        dropSelfNodeConn(k);
      }
    } catch (e) {
      //  tmux 를 못 봤다 = 판정 불가. 양성일 때만 표시하므로 조용히 넘어간다 — 단 **상한을 넘긴 판**은 적는다(구독자가 그만큼 늦게 불렸다).
      if ((e as Error)?.message === SELF_PROBE_TIMEOUT) {
        logger.warn({ waited_ms: SELF_PROBE_CAP_MS }, "셀프 노드 판정 — 세션 목록 조회가 상한 안에 끝나지 않았다. 이번 판은 판정 불가로 닫는다");
      }
    }
    finally { selfProbing = null; }
  })();
  selfProbing = run;
  return run;
}

/**
 * 이 셀프 노드가 남긴 거짓 좌표를 **이 프로세스에서 한 번** 치운다(#2592).
 *
 * 판정 시점과 hello 거부 시점 **양쪽에서** 부른다. 판정 한 곳만으로는 새는 자리가 실측으로 드러났다
 *  (2026-09-03 dev 라이브 검증): 부팅 경로에서 `hydrateNodeStates` 가 **구독이 걸리기 전에** 판정을 내면
 *  그 판정은 sticky 라 두 번 다시 서지 않고, 정리는 영원히 안 돈다. hello 는 그 뒤 반드시 지나는 자리다.
 *  (정리 자체는 멱등이지만 10초마다 SQL·tmux 를 때릴 이유가 없어 프로세스당 한 번으로 접는다.)
 *  #4135 이후 구독은 listen 직후(LISTEN_STEPS)에 걸려 hydrate 보다 늘 앞선다 — 그 순서 문제는 사라졌지만,
 *  hello 자리는 **정리가 실패했을 때의 재시도**(selfNodeCleaned.delete)로 여전히 필요하다.
 *
 * 왜 «구독 시점에 이미 선 판정을 재생» 이 아닌가: 재생에는 그 노드의 **테넌트 컨텍스트**가 없다(연결만이
 *  들고 있다). 컨텍스트 없이 부르면 공유 게이트웨이에서 RLS 가 조용히 0행을 만든다 — 돌았는데 아무 일도
 *  안 한 것이 제일 나쁘다. 연결이 있는 자리에서만 부른다.
 */
const selfNodeCleaned = new Set<string>();
function maybeCleanSelfNode(c: NodeConn): void {
  const k = keyOf(c.node.id, c.tenant);
  if (!selfNodeHandler || selfNodeCleaned.has(k)) return;
  selfNodeCleaned.add(k);
  inTenant(c, () => void Promise.resolve(selfNodeHandler?.(c.node.id)).catch((err) => {
    selfNodeCleaned.delete(k);   // 실패한 판은 안 한 것으로 — 다음 hello 가 다시 본다
    logger.warn({ err, node: c.node.id }, "셀프 노드 기존 행 정리 실패(비치명 — 다음 연결에 재시도)");
  }));
}

/** 셀프 노드로 판정된 연결을 종결 코드로 끊는다(#2592). 스코프 키로 받는다 — selfNodes·states·conns 가 같은 키다. */
function dropSelfNodeConn(key: string): void {
  const c = conns.get(key);
  if (!c) return;
  try { c.ws.close(CLOSE_SELF_NODE, SELF_NODE_REASON); } catch { /* 이미 닫힘 — close 이벤트가 정리한다 */ }
}

/**
 * 남이 «내가 그 게이트웨이 박스인가»를 물을 때의 판정(#2592 등록 프리플라이트) — 같은 술어·같은 확답 규율.
 *
 * 등록 시점엔 그 노드가 아직 스냅샷을 올린 적이 없어 probeSelfNodes 가 볼 것이 없다. 그래서 **묻는 쪽이**
 *  자기 tmux 세션 id 를 실어 보내고, 게이트웨이는 자기 목록과 겹치는지만 답한다(불리언 하나 — 겹친 id 는
 *  어떤 응답에도 싣지 않는다는 #2108 규율 그대로).
 */
export async function looksLikeGatewayBox(nodeSessionIds: readonly string[]): Promise<boolean> {
  if (!nodeSessionIds.length) return false;
  // #2599 T2 — 이 판정이 **성립하는 자리인가**는 실행 토폴로지가 답한다. 게이트웨이의 tmux 가 이 호스트에
  //  없으면(매니지드 중계·이 프로세스가 노드) 노드가 그것을 공유할 길이 없으므로, tmux 를 묻는 일 자체가
  //  낭비다. 증거 규칙(sharesGatewayTmux)과 사유 문구(selfNodeMessage)는 #2592 가 그대로 소유한다.
  if (!selfNodePossible()) return false;
  try {
    const { listSessionsRaw } = await import("../terminal/sessions.js");
    const mine = new Set((await listSessionsRaw({ strict: true })).map((s) => s.id));
    return sharesGatewayTmux(mine, nodeSessionIds);
  } catch { return false; }   // tmux 를 못 봤다 = 판정 불가(양성일 때만 참)
}
/** 이 노드가 **게이트웨이 자신이 도는 박스**인가(#2108). 확답으로 관측됐을 때만 true. */
export function isSelfNode(id: string): boolean { return selfNodes.has(keyOf(id)); }
/**
 * 세션 행의 자리가 구성원의 컴퓨터면 그 이름, 아니면 빈 문자열. 게이트웨이 자신과 세션 호스트에서 도는 세션은 중앙의 세션이다.
 *  대화 기록이 남는 이름과 옮기기가 기록을 찾는 이름이 이 함수 하나를 쓴다. 갈리면 기록이 있는데도 «아직 저장된 대화가 없다»가 된다(#6820).
 */
export function memberNode(nodeId: string | null | undefined): string {
  const id = relayNodeId(nodeId, isSelfNode);
  return id && !isSessionHostNode(id) ? id : "";
}
/** 테스트·부팅용 — 판정 캐시를 비운다(다음 스냅샷에서 다시 도출된다). */
export function resetSelfNodes(): void { selfNodes.clear(); selfProbeAt = 0; }

// 이 노드의 에이전트가 게이트웨이 서빙 번들보다 낡았나 — **에러 번역용**(#1541). op 미지원(caps)과 다른 축이다:
//  op 은 있는데(기준선 create 등) 그 구현이 새 규약(sessionDir 등)을 몰라 "허용되지 않은 루트" 류의 낯선 오류를
//  던지는 케이스가 실측됐다. 그때 사용자에게 "노드를 다시 시작하라"는 다음 행동을 줘야 한다(#1713 자가 갱신이
//  그 재시작 한 번으로 영구 부트스트랩된다). 라이브 hello 값 우선, 없으면(오프라인 직후) DB 기억을 본다.
export async function nodeAgentStale(id: string): Promise<boolean> {
  const served = servedAgentVersion();
  if (!served) return false;                                  // 서빙 번들을 모르면 판정하지 않는다(거짓 힌트 금지)
  // hello 가 touchNode 로 DB 에 남긴 값을 본다(라이브 conn 은 agentVer 를 안 들고 있다 — 저장은 DB 한 곳).
  const ver = (await getNode(id).catch(() => undefined))?.agent_ver ?? null;
  return !!ver && ver !== served;
}

// 뷰어에게 보이는 노드 세션들(개인 세션 규칙: 소유자 또는 초대 — 프로젝트 전체공개 규칙은 원격에 미적용, D2).
//  오프라인 노드 세션은 마지막 스냅샷으로 보여주되 라이브 신호(agentState·attached·working·awaiting)를 접는다
//  (projectNodeSession — 왜 넷 다인지의 사연은 그 함수 머리말, #2533).
//  ⚠ #2592 — **셀프 노드의 행에는 좌표를 안 싣는다**(node 를 통째로 뺀다). 좌표는 배지가 아니라 릴레이 지시이고
//   (relayNodeId 머리말), 셀프 노드의 좌표는 «같은 tmux 로 한 바퀴 돌아오라»는 거짓 좌표다. 행 자체는 남긴다 —
//   같은 박스이므로 그 세션은 local(중앙 tmux) 목록에도 반드시 있고, 병합이 local 을 이기게 두면 화면은 종전대로
//   한 장을 얻되 중앙 경로로 붙는다. 좌표만 떼는 이유는 행을 빼면 «remote 에만 보이던 행»이 사라질 여지가
//   남기 때문이다(가시성 술어가 두 목록에서 다르다 — D2 원격 미적용 규칙).
export interface NodeSessionInfo extends SessionInfo { node?: { id: string; name: string; online: boolean; settling?: true; platform?: string | null } }
export function nodeSessionsFor(viewer: string): NodeSessionInfo[] {
  const out: NodeSessionInfo[] = [];
  for (const [id, st] of inScope(states)) {
    const online = conns.has(keyOf(id));
    const self = isSelfNode(id);
    const platform = platformOf(id);
    for (const s of st.sessions) {
      if (!nodeSessionVisible(s, viewer)) continue;
      const row = projectNodeSession(s, online, viewer) as NodeSessionInfo;
      out.push(self ? row : { ...row, node: { id, name: st.name, online, ...(nodeSettling(id) ? { settling: true as const } : {}), platform } });
    }
  }
  return out;
}

// 이 세션이 어느 노드의 것인가 — 없으면 null(= 게이트웨이 로컬 세션이거나, 그 노드가 아직 상태를 안 올렸다).
//  주입(#1664)처럼 **세션 id 만 들고 오는 호출자**가 로컬/원격을 가르는 자리다. 스냅샷(3s push) 기준이라
//  방금 만든 세션은 잠깐 안 보일 수 있는데, 그때는 로컬로 폴백해 `has-session` 이 정직하게 실패한다
//  — 못 찾은 걸 '로컬에 있다'고 단정해 엉뚱한 세션에 키를 흘리는 일은 없다(id 가 겹칠 수 없으므로).
//  ⚠ #2592 — 셀프 노드는 답으로 내놓지 않는다(null = 중앙 세션). 이 함수의 뜻은 "어디로 **릴레이**할까"이고,
//   셀프 노드로 릴레이하는 것은 같은 tmux 를 한 바퀴 도는 것이다. 호출자(프롬프트 배달·kill·chatAnswer·meta)가
//   전부 이 한 자리를 지나므로, 여기서 접으면 그 경로 전체가 종전 중앙 경로로 정확히 되돌아간다.
export function nodeOfSession(sessionId: string): string | null {
  for (const [id, st] of inScope(states)) {
    if (!st.sessions.some((s) => s.id === sessionId)) continue;
    return isSelfNode(id) ? null : id;
  }
  return null;
}

// 노드 세션이 어느 하네스로 떴나(스냅샷 기준) — 모르면 ''. 노드 세션은 게이트웨이의 desired-state 미러에 없어서
//  (그 세션은 그 컴퓨터가 만든다) 하네스를 여기서만 알 수 있다. 모델·추론강도 바꾸기(#1758)가 '어떤 슬래시 명령을
//  칠까'를 정하려면 하네스가 있어야 한다 — 화면이 보낸 값을 믿지 않는다(남의 하네스 명령을 대신 치게 할 여지를 안 만든다).
export function nodeSessionHarness(nodeId: string, sessionId: string): string {
  return states.get(keyOf(nodeId))?.sessions.find((s) => s.id === sessionId)?.harness || "";
}

/**
 * 노드 세션의 표식(스냅샷의 @box_runtime 원시값) — 없앤 대화 모드로 열린 채 남은 세션을 가른다(terminal/legacy-chat-session.ts).
 *  그 표식은 **그 노드의 tmux** 에 있고 게이트웨이엔 없다. 그 행이 스냅샷에 **있나**까지 함께 준다(#5332) — «행 없음»(아직 안 올라옴)과
 *  «표식 없음» 은 다르다(deliver-prompt nodeSessionStamp).
 */
export function nodeSessionRuntimeRow(nodeId: string, sessionId: string): { row: boolean; stamp?: string } {
  const row = states.get(keyOf(nodeId))?.sessions.find((s) => s.id === sessionId) as { runtimeRaw?: unknown } | undefined;
  if (!row) return { row: false };
  const v = row.runtimeRaw;
  return typeof v === "string" && v ? { row: true, stamp: v } : { row: true };
}

// 이 노드가 op 를 할 수 있나(#905 C4) — hello.caps 가 근거, 안 보낸 구 노드는 v1 기준선.
//  provision-remote.ts(assertNodeUsable 의 requireProvision 게이트)가 배치 전 사전 조회로 쓴다 — 못 할 노드를
//   미리 걸러 사람 말로 안내한다. 강제 게이트는 nodeRpc 가 이미 한다(여긴 사전 조회용).
/** #6704 — 붙은 뒤 무엇을 할 수 있는지까지 알려 왔나. 붙은 직후 몇 초는 하네스를 찾느라 아직 모른다. */
export const nodeReady = (nodeId: string): boolean => conns.get(keyOf(nodeId))?.hello === true;
export function nodeSupports(nodeId: string, op: NodeOp): boolean {
  const c = conns.get(keyOf(nodeId));
  return !!c && c.caps.has(op);
}

/** 이 노드가 보고한 하네스 목록(#1713) — 연결이 없으면 null(모른다). 복제본을 어디서 띄울지 고를 때 그 AI 가 있는지 본다(#5925). */
export function nodeHarnessList(nodeId: string): string[] | null {
  const c = conns.get(keyOf(nodeId));
  return c ? [...c.harnesses] : null;
}

/** #6704 — 그 노드의 마지막 스냅샷에 있는 세션 행(없으면 undefined). */
export const nodeSessionRow = (nodeId: string, sessionId: string): SessionInfo | undefined => states.get(keyOf(nodeId))?.sessions.find((s) => s.id === sessionId);

/** #6704 — 그 노드에서 그 AI 가 로그인돼 있나. 모르면(꺼짐 · 구 번들 · 아직 안 잼) null 이다. */
export const nodeLoginOf = (nodeId: string, harness: string): boolean | null => conns.get(keyOf(nodeId))?.logins?.[harness] ?? null;

/** #5962 이 노드가 보고한 모델 목록 — 연결이 없거나 보고가 없으면 null(카탈로그로). 떠 있는 세션의 모델 전환 검사가 쓴다. */
export function nodeModelMenus(nodeId: string): ModelMenus | null {
  return conns.get(keyOf(nodeId))?.models ?? null;
}

// 타입드 RPC — 노드에 op 실행을 위임하고 결과를 기다린다. 노드 미연결이면 즉시 실패.
//  ★ 실패에는 **«보냈나»(`sent`)** 가 새겨져 있다 (#2600 T2 d6 · #3773). 같은 `node-offline` 이 반대 두 사실이었다 —
//   연결이 없어 **보내지 않았다**(아래 첫 줄)와 보낸 뒤 **끊겼다**(응답 대기 중 연결 해제·노드 삭제). 다시 해도 무해한 op 면
//   상관없지만, 치기(아웃박스)는 다시 보내면 같은 지시가 두 번 간다. 그래서 «안 갔다» 가 확실한 자리만 false 다:
//   연결 없음 · 미지원 op · ws.send 가 던짐 = false / 시간 초과 · 응답 전 끊김 · 노드가 실행하다 실패 = true.
//  ⚠ **메시지는 그대로다** — 호출부(deliver-prompt·routes·rpc-error·task-scheduler)가 문자열로 가른다. 읽는 쪽은 `rpc-error.rpcMaybeSent`.
export async function nodeRpc<T = unknown>(nodeId: string, op: NodeOp, args?: Record<string, unknown>, timeoutMs = rpcTimeoutMs(op, nodeId)): Promise<T> {
  const c = conns.get(keyOf(nodeId));
  if (!c) throw Object.assign(new Error("node-offline"), { sent: false });
  // 🔴 미지원 노드엔 **보내지 않는다**(#905 C4). 보내면 구 노드가 `unknown op: <op>` 라는 **문자열**을 돌려주고,
  //  호출자는 그걸 "실패"와 구별하지 못한다 — 기능이 없는 건지 하다 터진 건지 모른 채 재시도·오진이 쌓인다.
  //  여기가 단일 관문이라 모든 호출자가 자동으로 보호된다. 에러코드는 기계가 분기할 수 있게 고정 문자열.
  if (!c.caps.has(op)) throw Object.assign(new Error(`node-unsupported-op:${op}`), { sent: false });
  const id = c.nextReq++;
  const msg: GwToNodeMsg = { t: "req", id, op, args };
  const ends = endedByUs(op, args);
  if (ends) noteStopAsked(nodeId, ends);
  else if (op === "exec" && args?.op === "start") stopAsked.delete(stopKey(nodeId, String(args.session)));   // 사양을 바꿔 같은 번호로 다시 연다. 앞서 끄라고 한 것은 지난 판의 일이다.
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { c.pending.delete(id); reject(Object.assign(new Error("node-rpc-timeout"), { sent: true })); }, timeoutMs);
    c.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    try { c.ws.send(JSON.stringify(msg)); } catch (e) { clearTimeout(timer); c.pending.delete(id); reject(Object.assign(e instanceof Error ? e : new Error(String(e)), { sent: false })); }
  });
}

// ── #6827 혼자 사라진 세션 ──
//  노드의 목록에서 세션이 빠지는 까닭은 둘이다: 라이블리가 끄라고 했거나, 그 컴퓨터에서 스스로 끝났거나. 끈 자리는 노드의 답을 받은 **뒤에**
//  행을 고치므로(routes DELETE), 목록이 먼저 오면 행만 보고는 둘을 가를 수 없다. 그래서 끄라는 말이 나가는 이 관문에서 적어 둔다.
//  끄는 길이 몇이든(종료 · 보관 · 회수 · 이동) 여기를 지난다. 실패로 끝난 것도 지우지 않는다 — 끄려던 세션을 되살리느니 두는 쪽이 낫다.
const STOP_ASKED_MS = 10 * 60_000;
/** used는 그 말대로 사라진 것을 이미 보았다는 표시다. 같은 번호로 다시 왔다가 사라지면 그 까닭으로 치지 않는다. */
const stopAsked = new Map<string, { at: number; used?: true }>();
const stopKey = (nodeId: string, sessionId: string): string => `${keyOf(nodeId)}\0${sessionId}`;
/** 이 요청이 세션을 끝내는 것이면 그 세션 번호. */
function endedByUs(op: NodeOp, args?: Record<string, unknown>): string | null {
  const id = op === "kill" ? args?.id : op === "exec" && args?.op === "stop" ? args.session : null;
  return typeof id === "string" && id ? id : null;
}
/** 이 세션을 끝내기로 했다. 그 노드가 이미 «없다»고 답해 끄라는 말을 보내지 않는 자리도 알린다(routes DELETE). */
export function noteStopAsked(nodeId: string, sessionId: string): void {
  const now = Date.now();
  for (const [k, v] of stopAsked) if (now - v.at > STOP_ASKED_MS) stopAsked.delete(k);
  stopAsked.set(stopKey(nodeId, sessionId), { at: now });
}
/** 그때(since)부터 지금까지 이 세션을 끝내기로 한 적이 있나. */
export function stopWasAsked(nodeId: string, sessionId: string, since: number): boolean {
  return (stopAsked.get(stopKey(nodeId, sessionId))?.at ?? -Infinity) >= since;
}
let vanishedHandler: ((nodeId: string, gone: SessionInfo[]) => void) | null = null;
/**
 * 방금까지 이 연결의 목록에 있던 세션이 새 목록에서 빠졌고, 라이블리가 끄라고 한 적도 옮긴 적도 없을 때 부른다(그 연결의 테넌트 안에서, 바로).
 *  ⚠ 끝났다는 확답이 아니다. 노드가 자기 세션을 잠깐 못 보면 빈 목록이 온다 — 받는 쪽이 그 노드에 물어 확인한다(nodeSessionGone).
 */
export function onNodeVanished(cb: (nodeId: string, gone: SessionInfo[]) => void): void { vanishedHandler = cb; }
function tellVanished(c: NodeConn, now: SessionInfo[]): void {
  const before = c.listed;
  c.listed = now;
  if (!before) return;
  const here = new Set(now.map((s) => s.id));
  const away = departed.get(keyOf(c.node.id, c.tenant));
  const gone = before.filter((s) => {
    if (here.has(s.id) || away?.has(s.id)) return false;
    const asked = stopAsked.get(stopKey(c.node.id, s.id));
    if (!asked || asked.used || Date.now() - asked.at > STOP_ASKED_MS) return true;
    asked.used = true;
    return false;
  });
  if (!gone.length || !vanishedHandler) return;
  try { vanishedHandler(c.node.id, gone); }
  catch (err) { logger.warn({ err, node: c.node.id }, "사라진 세션 알리기 실패(비치명)"); }
}

/**
 * 이 노드 세션이 **정말 끝났나** — 확답 only(#835). `true` 일 때만 '죽었다'로 다뤄도 된다.
 *
 * ⚠ **스냅샷 부재는 죽음의 근거가 아니다.** 상태 push 는 3초 주기(agent STATE_PUSH_MS)라 방금 만든
 *  살아 있는 세션이 그 창 동안 목록에서 통째로 빠진다(#2108 실측: hammurabi 5회 중 3회, macmini 45~143ms).
 *  그걸 죽음으로 읽으면 부팅 게이트가 갓 만든 세션을 복원으로 몰아 `--resume` 후보 0건 피커가 뜬다.
 *
 * @returns `true` 종료 확답 · `false` 살아 있음 확답 · `null` 판정 불가(노드 오프라인·무응답 — 죽음으로 접지 말 것)
 */
export async function nodeSessionGone(nodeId: string, sessionId: string): Promise<boolean | null> {
  if (!conns.has(keyOf(nodeId))) return await nodeEnded(nodeId) ? true : null;   // 오프라인 — 물어볼 곳이 없다. 꺼졌다고 알려 온 노드만 확답이 있다(#6707)
  const st = states.get(keyOf(nodeId));
  // 신선한 스냅샷에 있으면 그것만으로 살아있음 확답(RPC 아낌). 없을 때만 노드에 직접 묻는다.
  if (st && Date.now() - st.ts <= STATE_STALE_MS && st.sessions.some((s) => s.id === sessionId)) return false;
  return await nodeRpc<boolean>(nodeId, "gone", { id: sessionId }).catch(() => null);
}

/**
 * 그 노드에 세션 목록을 지금 다시 받아, 이 세션이 거기 있나 답한다. 방금 만든 세션은 노드의 다음 보고가 오기 전까지 목록에 없다.
 *  찾는 세션이 있을 때만 받은 목록을 새 스냅샷으로 삼는다. 노드가 자기 세션을 잠깐 못 보면 빈 목록이 오는데, 그것으로 알던 세션을 지우지 않는다.
 */
export async function nodeHasSession(nodeId: string, sessionId: string): Promise<boolean> {
  const conn = conns.get(keyOf(nodeId));
  if (!conn) return false;
  const list = await nodeRpc<SessionInfo[]>(nodeId, "list");
  if (!list.some((s) => s.id === sessionId)) return false;
  applyState(conn, list);
  return true;
}

// attach 가부 판정(정책 — 게이트웨이 소유). 스냅샷이 신선하면 그걸로, 아니면 노드에 목록을 재조회.
export async function nodeCanAttach(nodeId: string, sessionId: string, viewer: string):
  Promise<{ ok: true } | { ok: false; code: number; reason: string }> {
  const conn = conns.get(keyOf(nodeId));
  if (!conn) return await nodeEnded(nodeId) ? { ok: false, code: 4410, reason: "session-gone" } : { ok: false, code: CLOSE_NODE_OFFLINE, reason: "node-offline" };
  let st = states.get(keyOf(nodeId));
  if (!st || Date.now() - st.ts > STATE_STALE_MS) {
    try {
      const sessions = await nodeRpc<SessionInfo[]>(nodeId, "list");
      st = applyState(conn, sessions);
    } catch { return { ok: false, code: CLOSE_NODE_OFFLINE, reason: "node-offline" }; }
  }
  const s = st.sessions.find((x) => x.id === sessionId);
  if (!s) {
    // 스냅샷에 없음 — 진짜 종료인지 노드에 확답을 구한다(#835 '확답 only' 원칙: 판정불가를 gone 으로 넘기지 않는다).
    const gone = await nodeRpc<boolean>(nodeId, "gone", { id: sessionId }).catch(() => false);
    return gone ? { ok: false, code: 4410, reason: "session-gone" } : { ok: false, code: 4403, reason: "no-access" };
  }
  if (!nodeSessionVisible(s, viewer)) return { ok: false, code: 4403, reason: "no-access" };
  return { ok: true };
}

// 브라우저 WS ↔ 노드 attach 채널 릴레이. 정책 판정(nodeCanAttach)은 호출자(terminal-pty 업그레이드)가 끝냈다.
//  브라우저→노드: 텍스트(JSON 제어 i/r/cap)를 ctl 로 포워딩(노드가 안전한 tmux 명령으로 번역 — 명령 구성은 서버측 불변).
//  노드→브라우저: 바이너리 채널 프레임의 payload 를 그대로 send(무디코드 — 멀티바이트 경계 보존).
export function nodeRelayAttach(nodeId: string, sessionId: string, browser: WebSocket, through?: AttachSessionOptions["through"]): void {
  // #2592 — 셀프 노드로는 **릴레이하지 않는다**. 호출부가 좌표를 이미 접으므로(relayNodeId) 여기 오면 배선 사고다.
  //  조용히 릴레이해 주면 그게 바로 이 프로젝트가 닫는 구멍(같은 tmux 를 노드 WS 로 한 바퀴 도는 attach)이라,
  //  통과시키느니 사유를 남기고 닫는다 — 화면은 좌표 없는 URL 로 다시 붙어 중앙 경로로 열린다.
  if (isSelfNode(nodeId)) {
    logger.error({ node: nodeId, session: sessionId }, `셀프 노드로 attach 릴레이가 들어왔다(배선 사고) — ${selfNodeMessage(nodeId)}`);
    try { browser.close(CLOSE_SELF_NODE, SELF_NODE_REASON); } catch { /* noop */ }
    return;
  }
  const c = conns.get(keyOf(nodeId));
  if (!c) { try { browser.close(CLOSE_NODE_OFFLINE, "node-offline"); } catch { /* noop */ } return; }
  // WS liveness(#687·#869) — 이게 없으면 게이트웨이 heartbeat 가 **살아있는** 노드-릴레이 브라우저도 매 주기 isAlive=false
  //  로 보고 terminate → 30s 마다 재연결·재attach 를 유발한다. 그 churn 이 노드에서 pty 를 반복 spawn/정리하게 만들고,
  //  노드-pty 가 fd 를 완전히 안 닫아(#869 실측: revoked CHR 누적) EMFILE 로 붕괴한다. 브라우저 자동 pong 으로 생존 갱신.
  (browser as { isAlive?: boolean }).isAlive = true;
  browser.on("pong", () => { (browser as { isAlive?: boolean }).isAlive = true; });
  const chan = c.nextChan++;
  c.chans.set(chan, { browser, opened: false });
  const cleanup = (notifyNode: boolean): void => {
    if (!c.chans.has(chan)) return;
    c.chans.delete(chan);
    if (notifyNode) { try { c.ws.send(JSON.stringify({ t: "close", chan } satisfies GwToNodeMsg)); } catch { /* noop */ } }
  };
  const pass = (m: ControlMsg): void => {
    try { c.ws.send(JSON.stringify({ t: "ctl", chan, m } satisfies GwToNodeMsg)); } catch { /* 노드 끊김 — close 에서 정리 */ }
  };
  const take = through?.(pass) ?? pass;
  browser.on("message", (raw) => {
    let m: ControlMsg;
    try { m = JSON.parse(String(raw)) as ControlMsg; } catch { return; }
    take(m);
    if (isStopKey(m)) inTenant(c, () => stopKeyHandler?.(sessionId));
  });
  browser.on("close", () => cleanup(true));
  browser.on("error", () => cleanup(true));
  try { c.ws.send(JSON.stringify({ t: "open", chan, session: sessionId } satisfies GwToNodeMsg)); }
  catch { cleanup(false); try { browser.close(CLOSE_NODE_OFFLINE, "node-offline"); } catch { /* noop */ } }
}

// ⚠ 노드 id 가 아니라 **연결**을 받는다(#2044) — 스코프(테넌트)를 연결이 들고 있고, 상태 push 는 요청 밖(WS
//  이벤트)이라 currentTenant() 로는 알 수 없다. 두 호출부 모두 연결이 있는 자리다.
/**
 * 박동 적용 — 이 노드의 스냅샷 나이만 되돌린다 (#2600 T2 d6).
 *
 * ⚠ **스냅샷이 없으면 아무것도 하지 않는다**(`state-freshness.beatRefreshes`). 박동은 «지난번에 보낸 그 목록이
 *  지금도 그대로» 라는 뜻이라, 보낸 적이 없으면 가리킬 목록이 없다. 그때 새 항목을 만들면 «본 적 없는 노드»가
 *  세션 0개짜리 신선한 스냅샷을 가진 것이 되고, 목록 소유 판정이 그 빈 스냅샷으로 소유를 넘긴다.
 */
function applyBeat(c: NodeConn): void {
  const k = keyOf(c.node.id, c.tenant);
  const prev = states.get(k);
  if (!beatRefreshes(prev)) return;
  states.set(k, { ...prev!, ts: Date.now() });
  replaySnapshotOnBeat(c.node.id, k, prev!.sessions);
}

/**
 * 박동에도 스냅샷 구독자를 부른다 — 노드마다 `BEAT_REPLAY_MS` 에 한 번 (#4135, 2026-09-28).
 *
 * 왜: 노드는 세션 목록이 **바뀔 때만** 전체 상태를 보내고 그 밖에는 박동만 보낸다. 구독자(세션 신원 되채우기)의 «10분 뒤 다시 판정» ·
 *  «실패 뒤 다시 시도» 는 다음 전체 상태가 와야 돌았다 — 목록이 안 바뀌는 컴퓨터에서는 그 «다음» 이 오지 않는다.
 *  매니지드 실측: 게이트웨이가 다시 뜬 뒤 공용 맥미니의 세션 12개가 신원 없이 37분을 돌았다. 누군가 세션에 붙어 목록이 바뀐 뒤에야 심겼다.
 * 구독자는 기억(이미 본 세션 · 방금 판정한 세션)으로 거르므로 바뀐 것이 없는 판은 DB 도 노드 RPC 도 부르지 않는다.
 * 판정(probeSelfNodes)을 기다린 뒤에 부르는 순서는 applyState 와 같다.
 */
const BEAT_REPLAY_MS = 30_000;
const beatReplayAt = new Map<string, number>();
function replaySnapshotOnBeat(nodeId: string, k: string, sessions: SessionInfo[]): void {
  if (!nodeSessionsHandler) return;
  const now = Date.now();
  if (now - (beatReplayAt.get(k) ?? 0) < BEAT_REPLAY_MS) return;
  beatReplayAt.set(k, now);
  void probeSelfNodes().then(() => {
    if (nodeSessionsHandler) { try { void nodeSessionsHandler(nodeId, sessions); } catch { /* 구독자 사고가 박동을 막지 않는다 */ } }
  });
}

// #6472 노드 자동화는 org_task와 taskdone으로 추적한다. 일반 위탁과 달리
// 사람이 이어 열 수 없으므로 실시간 목록, 발견 기록, 재시작 때 읽는 옛 목록에서 모두 뺀다.
export function isListedSession(s: Pick<SessionInfo, "harness">): boolean {
  return s.harness !== "action";
}

// #6704 — 이 노드에서 다른 자리로 옮겨 간 세션. 끊긴 노드의 마지막 목록이나, 돌아온 노드가 끝내기 전에 올리는 목록에 그 번호가 남아 있어도
//  «그 노드의 세션» 으로 읽지 않는다 — 읽으면 말이 옛 자리로 가고, 화면에 같은 세션이 둘 보인다. 정본은 인계 장부이고 이것은 그 사본이다.
const departed = new Map<string, Set<string>>();
export function departNodeSession(nodeId: string, sessionId: string): void {
  const k = keyOf(nodeId);
  departed.set(k, (departed.get(k) ?? new Set()).add(sessionId));
  const st = states.get(k);
  if (st) st.sessions = st.sessions.filter((s) => s.id !== sessionId);
}
/** 그 세션이 다시 이 노드로 왔다. */
export function arriveNodeSession(nodeId: string, sessionId: string): void { departed.get(keyOf(nodeId))?.delete(sessionId); }

function applyState(c: NodeConn, snapshot: SessionInfo[], res?: NodeResources | null): NodeState {
  const nodeId = c.node.id;
  const k = keyOf(nodeId, c.tenant);
  const away = departed.get(k);
  const sessions = snapshot.filter((s) => isListedSession(s) && !away?.has(s.id));
  const prev = states.get(k);
  const st: NodeState = {
    ts: Date.now(), sessions,
    name: c.node.name ?? prev?.name ?? nodeId,
    kind: c.node.kind ?? prev?.kind ?? "member",
    owner: c.node.owner_member ?? prev?.owner ?? "",
    res: res ?? prev?.res ?? null,
    //  #2600 T2 — 살아 있는 연결에선 그 행이 가장 신선하다. 앞선 스냅샷 값은 **되돌리지 않는다**:
    //   선언은 등록에서만 켜지므로(UPDATE 경로 없음) 연결이 «모른다» 고 답할 일이 없고, 굳이 폴백을
    //   두면 «모름» 이 «선언 취소» 로 읽힐 자리가 생긴다.
    sessionHost: declaredSessionHost(c.node) || prev?.sessionHost === true,
  };
  states.set(k, st);
  beatReplayAt.set(k, st.ts);   // 전체 상태가 구독자를 부른다 — 박동의 되부르기는 여기서부터 다시 센다
  // #2022 — 처음 보는 세션이 있으면 그 자리에서 기억한다(구독자가 판단·기록, 여기선 알리기만).
  //  best-effort: 실패해도 스냅샷 반영은 그대로 간다(이 함수는 라이브 목록의 정본을 세우는 자리다).
  //  ★ #2592 — **판정(probeSelfNodes)이 끝난 뒤에** 부른다. 종전엔 둘을 나란히 띄웠는데, 판정은 tmux 왕복이라
  //   늘 늦게 끝나서 **셀프 노드의 첫 스냅샷이 판정 전에 DB 로 들어갔다**(dev 실측 org_session_state 의 셀프
  //   discovered 행 286개의 출처 중 하나가 이 순서다 — 게이트웨이가 재배포될 때마다 그 창이 다시 열린다).
  //   판정은 후보가 없거나 스로틀이면 즉시 완결하므로(probeSelfNodes 반환값의 계약) 정상 경로의 비용은 0 이다.
  //  판정이 **끝나지 않는** 일은 없다 — probeSelfNodes 가 목록 조회에 상한(SELF_PROBE_CAP_MS)을 두고, 넘기면 «판정 불가» 로 완결한다.
  void probeSelfNodes().then(() => {   // #2108 — 이 노드가 게이트웨이 자신인가(스로틀·비치명, 위 주석)
    if (nodeSessionsHandler) { try { void nodeSessionsHandler(nodeId, sessions); } catch { /* 구독자 사고가 스냅샷을 막지 않는다 */ } }
  });
  // 정본(org_node_state)으로 흘려보낸다(#1834) — 이 게이트웨이가 재배포로 죽어도 다음 부팅이 여기서 목록을 되찾는다.
  //  세션 목록이 바뀌었을 때 즉시, 그대로면 최소 간격마다(node-state-store.shouldPersist). 비치명 —
  //  실패하면 기억을 지워 다음 보고(3초 뒤)가 곧바로 다시 시도한다.
  const digest = sessionsDigest(sessions, st.res?.codex_version);
  if (shouldPersist(persisted.get(k), digest, st.ts)) {
    persisted.set(k, { digest, at: st.ts });
    void saveNodeState(nodeId, sessions, st.res, st.ts).catch((err) => {
      persisted.delete(k);
      logger.warn({ err, node: nodeId }, "노드 스냅샷 정본 저장 실패(비치명 — 다음 보고에 재시도)");
    });
  }
  return st;
}

// 위탁 태스크 종결 훅(P2) — 스케줄러가 구독(순환 import 회피: registry 는 태스크 로직을 모른다).
let taskDoneHandler: ((nodeId: string, m: TaskDoneMsg) => void) | null = null;
export function onTaskDone(cb: (nodeId: string, m: TaskDoneMsg) => void): void { taskDoneHandler = cb; }

// hello 훅(#6097) — 노드가 (재)접속해 hello 를 마칠 때마다 부른다(버전·능력 무관). 위탁 스케줄러가 그 노드의
//  running 위탁에 watchTask 를 다시 보낸다 — 에이전트가 tick 안에 재접속하면(자가갱신 등) 오프라인 판정이 없어
//  재장전이 안 일어나고, 노드의 추적 목록이 비어 taskdone 이 안 와서 timeout 까지 멈췄다.
//  onNodeReady(worker 복구 전용 · worker caps 최신 번들만)와 따로 둔다 — 단일 슬롯이라 섞으면 한쪽이 덮인다.
type LeaseHandler = (nodeId: string, seats: LeaseSeat[]) => Promise<{ ok: string[]; gone: string[]; free: string[] } | null>;
let nodeLeaseHandler: LeaseHandler | null = null;
/** #6704 — 임대 판정을 맡을 쪽을 건다(execution-watch). */
export function onNodeLease(cb: LeaseHandler): void { nodeLeaseHandler = cb; }
let stopKeyHandler: ((sessionId: string) => void) | null = null;
/** #6706 — 화면의 터미널에서 멈추는 키(Esc · Ctrl-C)를 쳤을 때 부른다. 하네스는 사람이 멈춘 것을 알려 오지 않는다. */
export function onStopKey(cb: (sessionId: string) => void): void { stopKeyHandler = cb; }
let nodeHelloHandler: ((nodeId: string) => void | Promise<void>) | null = null;
export function onNodeHello(cb: (nodeId: string) => void | Promise<void>): void { nodeHelloHandler = cb; }
// 능력 훅(#6097) — hello 와 capsUpdate 때 그 노드가 선언한 능력으로 부른다. 노드 작업 기본 켬(저장소 자동 정리)이 이걸로 «이 노드가
//  정리를 할 줄 안다» 를 처음 알게 된다. kit 은 번들과 따로 갱신되므로 hello 만으로는 늦게 배운 능력을 놓친다(capsUpdate 도 부른다).
let nodeCapsHandler: ((nodeId: string, caps: string[]) => void | Promise<void>) | null = null;
export function onNodeCaps(cb: (nodeId: string, caps: string[]) => void | Promise<void>): void { nodeCapsHandler = cb; }

// worker 복구 훅 — registry가 앱/DB 계층을 import하지 않게 단일 콜백으로 역전한다.
// 최신 에이전트 hello가 확정된 뒤 호출돼, 연결 단절 때 fail-closed 정지한 AppInstance worker를 다시 맞춘다.
let nodeReadyHandler: ((nodeId: string) => void | Promise<void>) | null = null;
export function onNodeReady(cb: (nodeId: string) => void | Promise<void>): void { nodeReadyHandler = cb; }
// #2022 — 노드가 올린 세션 스냅샷 구독(순환 import 회피: registry 는 DB 계층을 모른다 — onTaskDone·onWorkerState 와 같은 역전).
//  구독자(terminal/node-session-state)가 처음 보는 세션의 desired-state 를 적는다 — 그 컴퓨터에서 직접 띄운 세션이
//  노드가 꺼지는 순간 어디에도 없는 세션이 되던 것을 막는다.
let nodeSessionsHandler: ((nodeId: string, sessions: SessionInfo[]) => void | Promise<void>) | null = null;
export function onNodeSessions(cb: (nodeId: string, sessions: SessionInfo[]) => void | Promise<void>): void { nodeSessionsHandler = cb; }
// #2592 — 어떤 노드가 «게이트웨이 자신»으로 **새로 판정됐다**. 그 순간까지 그 노드 이름으로 쌓인 거짓 좌표
//  (org_session_state.node_id)를 치우는 구독자가 붙는다. 부팅 훅이 아니라 이 훅인 이유: 판정은 관측이라
//  부팅 시점엔 아직 없고, 게이트웨이가 재배포될 때마다 새로 도출된다(멱등이라 매번 돌아도 무해).
let selfNodeHandler: ((nodeId: string) => void | Promise<void>) | null = null;
export function onSelfNodeJudged(cb: (nodeId: string) => void | Promise<void>): void { selfNodeHandler = cb; }
let workerStateHandler: ((nodeId: string, snapshot: unknown) => void | Promise<void>) | null = null;
export function onWorkerState(cb: (nodeId: string, snapshot: unknown) => void | Promise<void>): void { workerStateHandler = cb; }

// 스케줄러용 원격 노드 뷰(§10) — 온라인 노드만(오프라인은 후보 자체가 아님).
// 스케줄러가 여기서 얻는 것은 **지금 붙어 있는가 + 그 머신의 리소스**뿐이다(liveness). 소유자·공유·활성 같은
//  정책 필드는 일부러 안 싣는다(#1540) — c.node 는 **연결 시점 스냅샷**이라, 관리자가 공유를 끈 뒤에도 그 노드가
//  재연결하기 전까지 옛 값을 들고 있다. 정책은 스케줄러가 매 tick DB(listNodes)에서 다시 읽는다.
export interface RemoteSchedulable { id: string; hasDocker: boolean; res: NodeResources | null }
export function schedulableRemotes(): RemoteSchedulable[] {
  const out: RemoteSchedulable[] = [];
  for (const [id, c] of inScope(conns)) {
    // #2108 — 게이트웨이 자신인 노드는 후보에서 뺀다. CENTRAL 후보가 이미 그 박스를 대표하므로, 두면
    //  같은 머신이 두 번 올라 용량(capCentral + task-slots)이 이중계산되고 실행 경로만 원격으로 돌아간다.
    if (isSelfNode(id)) continue;
    const st = states.get(keyOf(id));
    out.push({ id, hasDocker: c.hasDocker, res: st?.res ?? null });
  }
  return out;
}

function onNodeMessage(c: NodeConn, raw: unknown, isBinary: boolean): void {
  if (isBinary) {
    // 노드 → 브라우저 PTY 데이터. 페어된 브라우저가 없으면(이미 닫힘) 조용히 버린다.
    const f = decodeChanFrame(raw as Buffer);
    if (!f) return;
    const pair = c.chans.get(f.chan);
    if (!pair) return;
    try { pair.browser.send(f.payload); } catch { /* 브라우저 끊김 — close 이벤트가 정리 */ }
    return;
  }
  const m = parseMsg<NodeToGwMsg>(raw);
  if (!m) return;
  // ★ 여기부터는 DB 를 만진다(상태 저장·touchNode·worker 복구) — WS 이벤트라 요청 컨텍스트가 없으므로
  //  이 연결의 테넌트로 다시 연다(#2044). 위 바이너리 릴레이는 DB 를 안 만져 컨텍스트 밖에 둔다(핫패스).
  inTenant(c, () => onNodeControlMsg(c, m));
}

/** 제어 메시지(비바이너리) 처리 — **호출부가 이미 테넌트 컨텍스트를 열어 두었다**(onNodeMessage). */
function onNodeControlMsg(c: NodeConn, m: NodeToGwMsg): void {
  if (m.t === "res") {
    const p = c.pending.get(m.id);
    if (!p) return;
    c.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.data);
    else p.reject(Object.assign(new Error(m.error || "node-op-failed"), { sent: true }));   // 노드가 받아 실행하다 실패했다 — 갔다(#3773)
    return;
  }
  if (m.t === "state") {
    c.codexVersion = m.res?.codex_version;
    tellVanished(c, applyState(c, Array.isArray(m.sessions) ? m.sessions : [], m.res ?? null).sessions);
    const now = Date.now();
    if (now - c.lastTouch > TOUCH_MIN_MS) { c.lastTouch = now; void touchNode(c.node.id).catch(() => { /* 비치명 */ }); }
    return;
  }
  //  박동 — «봤는데 지난번 그대로다» (#2600 T2 d6). 스냅샷의 **나이만** 되돌린다(내용은 그대로다).
  //   정본(org_node_state)에는 쓰지 않는다: 정본의 쓸모는 재부팅 복구인데, 게이트웨이가 다시 뜨면 노드가
  //   곧바로 재접속해 force push 를 하므로 그 자리를 박동으로 메울 이유가 없다.
  //  #5962 — 노드의 codex 가 새 모델 목록을 받았다. 다음 생성폼(config)부터 그 목록이 보인다.
  if (m.t === "models") {
    c.models = cleanModelMenus(m.models);
    return;
  }
  if (m.t === "beat") {
    applyBeat(c);
    return;
  }
  //  #6704 — 그 PC 가 맡은 시도의 임대 갱신. 판정은 구독자(DB)가 하고 여기는 답만 나른다. 답하지 못하면 보내지 않는다 —
  //   PC 는 임대가 끝나면 멈추고, 다음 청에 답이 오면 잇는다. 모르는 것을 «끝내라» 로 말하지 않는다.
  if (m.t === "lease") {
    const at = Number(m.at);
    const seats = (Array.isArray(m.seats) ? m.seats : []).slice(0, 256)
      .filter((x) => typeof x?.run === "string" && typeof x?.attempt === "string" && x.run.length <= 128 && x.attempt.length <= 128)
      .map((x) => ({ run: x.run, attempt: x.attempt, ...(x.off === true ? { off: true as const } : {}), ...(x.blind === true ? { blind: true as const } : {}) }));
    if (!nodeLeaseHandler || !Number.isSafeInteger(at) || !seats.length) return;
    void Promise.resolve(nodeLeaseHandler(c.node.id, seats)).then((v) => {
      if (v) c.ws.send(JSON.stringify({ t: "leased", at, ...v } satisfies GwToNodeMsg));
    }).catch((err) => logger.warn({ err, node: c.node.id }, "임대 갱신을 판정하지 못했다 — 다음 청에 다시 본다"));
    return;
  }
  if (m.t === "hello") {
    // 🔴 프로토콜 버전 대조(#905 C4) — 여태 안 봤다. 다르면 프레임 해석이 어긋나므로 **붙여두면 안 된다**:
    //  조용히 오동작하느니 끊고 로그를 남긴다(노드는 백오프 재접속하므로, 업데이트되면 알아서 복귀한다).
    if (m.ver !== PROTO_VER) {
      logger.warn({ node: c.node.id, nodeVer: m.ver, gatewayVer: PROTO_VER, agentVer: m.agentVer },
        "노드 프로토콜 버전 불일치 — 연결 거부(노드 에이전트를 업데이트해야 한다)");
      try { c.ws.close(4426, `proto-ver-mismatch:${PROTO_VER}`); } catch { /* noop */ }
      return;
    }
    // #2592 — 이미 «게이트웨이 자신»으로 판정된 노드는 여기서 끊는다(재연결해도 결과가 같은 종결 코드).
    //  probeSelfNodes 가 판정 순간에도 끊지만, 그 판정은 이 프로세스 안에서만 산다 — 재연결·게이트웨이 재시작
    //  뒤 첫 연결은 이 자리를 지나므로 여기에도 같은 술어가 있어야 «생성만 막고 나머지는 샌다»가 재발하지 않는다.
    //  ⚠ helloOk 를 **먼저** 보낸다: 구 번들은 그 값으로 스스로 최신 번들을 받아 재기동하고(#1713), 그 새 번들이
    //   이 코드를 종결로 알아 재연결 루프를 끝낸다. 순서를 뒤집으면 구 번들은 영원히 붙었다 끊었다 한다.
    if (isSelfNode(c.node.id)) {
      try { c.ws.send(JSON.stringify({ t: "helloOk", agentVerLatest: servedAgentVersion(), lease: true } satisfies GwToNodeMsg)); } catch { /* noop */ }
      logger.warn({ node: c.node.id, agentVer: m.agentVer }, `노드 연결 거부 — ${selfNodeMessage(c.node.id)}`);
      maybeCleanSelfNode(c);   // 정리가 실패했던 경우의 재시도 자리(구독은 #4135 이후 늘 hydrate 보다 먼저 걸린다) — 위 머리말
      try { c.ws.close(CLOSE_SELF_NODE, SELF_NODE_REASON); } catch { /* noop */ }
      return;
    }
    c.hasDocker = !!m.hasDocker;
    c.hello = true;
    c.caps = nodeCaps(m.caps);   // 미전송(구 노드) → v1 기준선. 기준선 밖 op 는 선언한 노드에만 간다.
    // #1713 — 이 PC 에서 실제로 띄울 수 있는 하네스. 미전송(구 번들) → 기준선(claude·codex·shell)으로 본다.
    //  세션 폼이 이 값으로 선택지를 거른다 — 없는 하네스를 고르고 [생성하기] 뒤에 502 를 보던 것을 사전에 막는다.
    c.harnesses = nodeHarnesses(m.harnesses);
    c.models = cleanModelMenus(m.models);   // #5962 — 미보고(구 번들)면 null
    c.logins = m.logins === undefined ? null : nodeLogins(m.logins);   // #6237 — 미보고(구 번들) · 꼴이 틀림이면 null(모름)
    // #6314 — 실행 OS 를 연결 수명·끊김 뒤에도 세션 배지가 읽게 기억한다(DB touch 와 별개로 동기 캐시).
    if (m.platform) c.node.platform = m.platform;
    rememberPlatform(c.node.id, m.platform || c.node.platform);
    // #1849 — 잠자기 억제 결과도 함께 기록한다(미보고면 COALESCE 가 기존 값을 지키고, 그건 '모름'으로 남는다).
    void touchNode(c.node.id, {
      platform: m.platform, agentVer: m.agentVer, host: m.host, caps: [...c.caps], harnesses: [...c.harnesses],
      keepAwake: m.keepAwake,
    }).catch(() => { /* 비치명 */ });
    // #1713 — "지금 서빙 중인 번들의 지문". 노드가 이걸 받아 자기와 비교해 스스로 갱신한다.
    //  구 노드는 모르는 t 를 무시하므로 안전하다(무회귀).
    try { c.ws.send(JSON.stringify({ t: "helloOk", agentVerLatest: servedAgentVersion(), lease: true } satisfies GwToNodeMsg)); }
    catch { /* 전송 실패는 비치명 — 다음 재연결에 다시 알린다 */ }
    if (c.node.guest && c.caps.has("lendLogin")) void import("../ai-accounts/guest-login.js").then(async (m) => (await m.guestLogins()).attached(c.node.id, c.node.owner_member))
      .catch((err) => logger.warn({ err, node: c.node.id }, "격리 실행에 중앙의 로그인을 주지 못했다(비치명 — 세션을 만들 때 다시 준다)"));   // #6745
    void Promise.resolve(nodeHelloHandler?.(c.node.id)).catch((err) =>
      logger.warn({ err, node: c.node.id }, "노드 hello 후속 처리 실패(비치명 — 다음 재연결이 재시도)"));
    void Promise.resolve(nodeCapsHandler?.(c.node.id, [...c.caps])).catch((err) =>
      logger.warn({ err, node: c.node.id }, "노드 능력 후속 처리 실패(비치명 — 다음 재연결이 재시도)"));
    const latest = servedAgentVersion();
    if (c.caps.has("startWorker") && c.caps.has("stageWorkerChunk") && (!latest || m.agentVer === latest)) {
      void Promise.resolve(nodeReadyHandler?.(c.node.id)).catch((err) =>
        logger.warn({ err, node: c.node.id }, "노드 worker 복구 실패(비치명 — 다음 재연결/조회가 재시도)"));
    }
    return;
  }
  if (m.t === "taskdone") {
    try { taskDoneHandler?.(c.node.id, m); } catch { /* 스케줄러 오류는 태스크 1건에 한정 */ }
    return;
  }
  if (m.t === "keepAwake") {
    void touchNode(c.node.id, { keepAwake: m.status }).catch(() => { /* 다음 hello 에서 재보고 */ });
    return;
  }
  //  #6097 — hello 뒤 능력이 바뀌었다(노드 kit 갱신으로 새 노드 작업을 알게 됨 등). hello 와 같은 규칙으로 받아 DB 미러까지 갱신한다 —
  //   스케줄러는 연결이 아니라 DB(org_node.agent_caps)를 읽는다. 없으면 kit 이 갱신돼도 재연결 전까지 «작업 모름» 으로 남는다.
  if (m.t === "capsUpdate") {
    c.caps = nodeCaps(Array.isArray(m.caps) ? m.caps.filter((x) => typeof x === "string") : null);
    void touchNode(c.node.id, { caps: [...c.caps] }).catch(() => { /* 비치명 — 다음 hello 가 다시 싣는다 */ });
    void Promise.resolve(nodeCapsHandler?.(c.node.id, [...c.caps])).catch((err) =>
      logger.warn({ err, node: c.node.id }, "노드 능력 후속 처리 실패(비치명 — 다음 재연결이 재시도)"));
    return;
  }
  //  #6218 — hello 뒤 이 PC 에 AI 가 새로 깔렸다(앱의 처음 설정은 노드를 먼저 켜고 AI 를 나중에 깐다). hello 와 같은 규칙으로 받아
  //   DB 미러까지 갱신한다 — 새 세션 칸(/terminal/config 의 nodes)은 연결이 아니라 DB(org_node.agent_harnesses)를 읽는다.
  //   이게 없으면 노드가 다시 붙을 때까지 «셸만» 으로 남아 홈이 그 컴퓨터를 «AI를 못 찾음» 으로 잠갔다.
  //  ⚠ 꼴이 틀린 알림은 아무것도 바꾸지 않는다(harnessesFromUpdate 머리말 — 기준선으로 읽으면 «모른다» 가 «둘 다 있다» 가 된다).
  if (m.t === "harnesses") {
    const next = harnessesFromUpdate(m.harnesses);
    if (!next) return;
    c.harnesses = next;
    void touchNode(c.node.id, { harnesses: [...c.harnesses] }).catch(() => { /* 비치명 — 다음 hello 가 다시 싣는다 */ });
    logger.info({ node: c.node.id, harnesses: c.harnesses }, "노드가 띄울 수 있는 AI 가 바뀌었다(연결 중 알림)");
    return;
  }
  //  #6237 — hello 뒤 이 PC 의 AI 로그인이 바뀌었다(로그인 · 로그아웃 · 새로 깔린 AI 를 처음 쟀다). 연결에만 든다(DB 미러 없음 —
  //   새 세션 칸 · 연결 도우미 · AI 계정 목록이 liveNodes 로 읽는다). 꼴이 틀린 알림은 아무것도 바꾸지 않는다.
  if (m.t === "logins") {
    const next = nodeLogins(m.logins);
    if (!next) return;
    c.logins = next;
    if (c.node.guest) void import("./guest.js").then((m) => m.rememberGuestLogins(c.node.id, next)).catch(() => { /* 다음 알림이 다시 남긴다 */ });   // #6707
    if (c.node.guest && c.caps.has("lendLogin")) void import("../ai-accounts/guest-login.js").then(async (m) => (await m.guestLogins()).reported(c.node.id, c.node.owner_member, next))
      .catch((err) => logger.warn({ err, node: c.node.id }, "격리 실행에서 지워진 중앙의 로그인을 되돌리지 못했다(비치명 — 세션을 만들 때 다시 준다)"));   // #6999
    logger.info({ node: c.node.id, logins: c.logins }, "이 PC 의 AI 로그인이 바뀌었다(연결 중 알림)");
    return;
  }
  if (m.t === "workerState") {
    void Promise.resolve(workerStateHandler?.(c.node.id, m.snapshot)).catch((err) =>
      logger.warn({ err, node: c.node.id }, "원격 worker 상태 저장 실패(다음 push/조회에서 재시도)"));
    return;
  }
  if (m.t === "opened") {
    const pair = c.chans.get(m.chan);
    if (pair) pair.opened = true;
    return;
  }
  if (m.t === "openfail") {
    const pair = c.chans.get(m.chan);
    c.chans.delete(m.chan);
    if (pair) { try { pair.browser.close(m.code || 4403, m.reason || "no-access"); } catch { /* noop */ } }
    return;
  }
  if (m.t === "close") {
    const pair = c.chans.get(m.chan);
    c.chans.delete(m.chan);
    if (pair) { try { pair.browser.close(); } catch { /* noop */ } }
    return;
  }
}

function onNodeDisconnected(c: NodeConn): void {
  const k = keyOf(c.node.id, c.tenant);
  if (conns.get(k) !== c) return; // 이미 새 연결로 교체됨(재연결 레이스) — 새 연결을 건드리지 않는다
  conns.delete(k);
  downAt.set(k, Date.now());
  for (const p of c.pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(new Error("node-offline"), { sent: true })); }   // 보낸 뒤 끊겼다 — 갔을 수 있다(#3773, nodeRpc 머리말)
  c.pending.clear();
  for (const { browser } of c.chans.values()) { try { browser.close(CLOSE_NODE_OFFLINE, "node-offline"); } catch { /* noop */ } }
  c.chans.clear();
  // last_seen·이력 둘 다 테넌트 컨텍스트가 필요하다(close 이벤트 = 요청 밖) — 없으면 RLS 가 막아 조용히 안 써진다.
  //  #1849 의 연결 이력(appendNodeLinkEvent)도 같은 이유로 이 안에 있어야 한다.
  inTenant(c, () => {
    void touchNode(c.node.id).catch(() => { /* 비치명 */ });
    // #1849 — 이력에 남긴다. 로그 파일에만 있던 시절엔 "왜 끊기나"를 사람이 ssh 로 grep 해야 했다.
    void appendNodeLinkEvent(c.node.id, "down").catch(() => { /* 비치명 — 이력 때문에 정리 경로가 죽으면 안 된다 */ });
  });
  logger.info({ node: c.node.id, tenant: c.tenant?.slug }, "노드 연결 해제");
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

// 인증 거부 로그(#2161) — 같은 토큰의 같은 사유는 쿨다운으로 접는다(노드는 거부돼도 백오프로 계속
//  재접속하므로, 매 시도를 다 찍으면 진짜 신호가 묻힌다). 첫 건은 반드시 남긴다.
//  ⚠ 평문 토큰은 절대 싣지 않는다 — 지문(해시 앞 12자)과 사유만.
const denialLoggedAt = new Map<string, number>();
export function resetNodeAuthDenialLog(): void { denialLoggedAt.clear(); }   // 테스트용
export function logNodeAuthDenial(outcome: Extract<NodeAuthOutcome<OrgNode>, { ok: false }>, tenant: string | null): void {
  const key = denialKey(outcome.fingerprint, outcome.reason);
  const now = Date.now();
  if (!shouldLogDenial(denialLoggedAt.get(key), now)) return;
  denialLoggedAt.set(key, now);
  logger.warn({ reason: outcome.reason, token: outcome.fingerprint, tenant },
    `노드 연결 거부 — ${denialMessage(outcome)}`);
}

// /node/ws 업그레이드 — Authorization: Bearer <노드토큰> 을 org_node 매칭으로 검증(스코프 불요·표면 최소).
//  같은 노드가 재연결하면 구 연결을 교체한다(반쯤 열린 구 소켓이 새 연결을 가리지 않게).
export function setupNodeUpgrade(server: Server): void {
  startHeartbeat();
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try { url = new URL(req.url || "", "http://localhost"); } catch { return; }
    if (url.pathname !== NODE_WS_PATH) return; // 다른 업그레이드(/terminal/ws)는 미관여
    // ★★ 업그레이드는 Express 미들웨어를 **안 탄다** — 테넌트 컨텍스트(tenant-middleware)가 여기엔 없다(#2044).
    //  판정은 registry-scope.nodeUpgradeTenant 가 소유한다(사연은 거기 주석). 요지: 컨텍스트 없이
    //  authNodeToken 을 부르면 공유 게이트웨이에서 RLS 가 쿼리를 오류내고, 그 오류가 store 의 fail-closed
    //  catch 에 삼켜져 **'토큰 불일치'** 로 둔갑해 매니지드에서는 노드가 영원히 못 붙는다.
    const verdict = nodeUpgradeTenant(req.headers as Record<string, string | string[] | undefined>);
    if (!verdict.ok) {
      logger.warn({ reason: verdict.reason, detail: verdict.detail }, "노드 업그레이드 거부 — 테넌트 해소 실패");
      socket.destroy();
      return;
    }
    const tenant = verdict.tenant;
    const open = <T>(fn: () => T): T => (tenant ? withTenant(tenant, fn) : fn());
    void open(async () => {
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const outcome = await authNodeTokenDetailed(token);
      if (!outcome.ok) {
        // ★ 종전엔 여기서 **말없이** socket.destroy() 만 했다(#2161) — 사람에게 남는 것은 caddy 의 502 뿐이라,
        //  원인을 짚는 데 패킷캡처와 DB 대조까지 갔다. 거부는 조용해도 되지만 **기록까지 조용하면 안 된다**.
        logNodeAuthDenial(outcome, tenant?.slug ?? null);
        socket.destroy();
        return;
      }
      const node = outcome.node;
      wss.handleUpgrade(req, socket, head, (ws) => {
        const k = keyOf(node.id, tenant);
        const prev = conns.get(k);
        if (prev) { logger.info({ node: node.id }, "노드 재연결 — 구 연결 교체"); try { prev.ws.terminate(); } catch { /* noop */ } onNodeDisconnected(prev); }
        // caps 는 **기준선으로 시작**한다 — hello 가 오기 전에도 v1 op 는 보낼 수 있어야 한다(구 노드와 동일 취급).
        //  hello 를 받으면 그 노드가 선언한 실제 목록으로 교체된다.
        const c: NodeConn = {
          node, ws: ws as LiveWS, nextReq: 1, pending: new Map(), nextChan: 1, chans: new Map(),
          lastTouch: Date.now(), connectedAt: Date.now(), hasDocker: false, caps: new Set(NODE_BASELINE_OPS), harnesses: [...NODE_BASELINE_HARNESSES], models: null, logins: null,
          tenant,
        };
        rememberPlatform(node.id, node.platform);   // DB 에 있던 platform 을 끊김 뒤 세션 배지용으로(#6314)
        conns.set(k, c);
        (ws as LiveWS).isAlive = true;
        ws.on("pong", () => { (ws as LiveWS).isAlive = true; });
        ws.on("message", (raw, isBinary) => onNodeMessage(c, raw, isBinary));
        ws.on("close", () => onNodeDisconnected(c));
        ws.on("error", () => onNodeDisconnected(c));
        inTenant(c, () => {
          void touchNode(node.id).catch(() => { /* 비치명 */ });
          void appendNodeLinkEvent(node.id, "up").catch(() => { /* 비치명 */ });   // #1849
        });
        logger.info({ node: node.id, kind: node.kind, owner: node.owner_member, tenant: tenant?.slug }, "노드 연결");
      });
    });
  });
  logger.info(`node registry mounted (ws ${NODE_WS_PATH})`);
}

// 노드 WSS liveness(#687 동일 패턴) — pong 없는 연결을 terminate → close 경로가 정리를 돌린다.
function startHeartbeat(): void {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    for (const c of conns.values()) {
      if (c.ws.isAlive === false) { try { c.ws.terminate(); } catch { /* noop */ } continue; }
      c.ws.isAlive = false;
      try { c.ws.ping(); } catch { /* noop */ }
    }
  }, HEARTBEAT_MS);
  if (heartbeat.unref) heartbeat.unref();
}
