import { nodeOpenTo, nodeHostProfile } from "../node/node-access.js";
// 내 컴퓨터의 AI 로그인 (#6237) — AI 계정 목록(GET /api/ui/me/ai-accounts)의 줄마다 «켜 둔 내 컴퓨터에서 로그인돼 있나» 를 싣는다. 순수.
//
//  목록의 loggedIn 은 **중앙 컴퓨터(서버의 내 홈)** 의 로그인이다 — 그 뜻은 그대로 둔다(중앙 세션 · 자료 정리 · AI 계정 커넥터가 그 칸을 본다).
//  내 컴퓨터에서 여는 세션은 그 PC 의 평소 로그인으로 돈다(node-access nodeHostProfile #1541). 노드가 그 로그인을 재서 알리고(harness-login.ts),
//  여기서 줄마다 한 칸(pc)으로 접는다. 가져오기의 «연결됨» · 새 세션의 AI 기본값이 중앙 또는 내 컴퓨터를 함께 본다.
//  pc 요약은 내 기기만 본다. 공유받은 컴퓨터의 로그인은 기기별로 요청한 멤버만 조회한다.

export interface PcNode {
  name: string;
  /** 내 소유인가 */
  mine: boolean;
  online: boolean;
  /** 그 컴퓨터가 띄울 수 있는 하네스(노드 보고 · 미보고면 기준선) */
  harnesses: readonly string[];
  /** 그 컴퓨터의 AI 로그인 표(노드 보고) — null = 구 번들(모름) */
  logins: Readonly<Record<string, boolean>> | null;
}

/** 줄의 pc 칸 — loggedIn: 참(어느 내 컴퓨터에서든 로그인됨) · 거짓(켜 둔 내 컴퓨터 모두 로그인 전) · null(모름). node: 그 컴퓨터 이름. */
export interface PcLogin { loggedIn: boolean | null; node: string }

/** 배터리 · 덮개(#6555) — 연결 프로그램이 잰 값(keep_awake.hardware). 둘 다 참·거짓일 때만 싣는다(꺼져 있어도 마지막 보고가 남는다). */
export interface PcHardware { battery: boolean; lid: boolean }
function hardwareOf(keepAwake: { hardware?: { battery?: unknown; lid?: unknown } | null } | null | undefined): { hardware?: PcHardware } {
  const hw = keepAwake?.hardware;
  return hw && typeof hw.battery === "boolean" && typeof hw.lid === "boolean" ? { hardware: { battery: hw.battery, lid: hw.lid } } : {};
}

/** Import exposes accessible computers and measured facts, never node credentials. */
export function pcDevicesOf(member: string,
  nodes: readonly { id: string; name: string; owner_member: string; shared?: boolean; kind?: string; enabled: boolean; agent_harnesses: string[] | null;
    keep_awake?: { hardware?: { battery?: unknown; lid?: unknown } | null } | null; host_node?: string | null }[],
  live: readonly { id: string; online: boolean; logins?: Record<string, boolean> | null }[],
): Array<{ id: string; name: string; shared?: boolean; mine?: boolean; memberProfile?: boolean; online: boolean; harnesses: string[] | null; logins: Record<string, boolean> | null; hardware?: PcHardware; hostNode?: string }> {
  if (!member) return [];
  const byId = new Map(live.map((n) => [n.id, n]));
  return nodes.filter((n) => nodeOpenTo(n, member) && (n.enabled || n.owner_member === member)).map((n) => {
    const mine = n.owner_member === member;
    const memberProfile = !nodeHostProfile({ ...n, kind: n.kind ?? "member" }, member);
    const online = n.enabled && byId.get(n.id)?.online === true;
    return { id: n.id, name: n.name, online, ...(n.kind ? { mine, shared: !!n.shared, memberProfile } : {}), harnesses: n.agent_harnesses,
      logins: online && !memberProfile ? byId.get(n.id)?.logins ?? null : null, ...hardwareOf(n.keep_awake),
      ...(mine && n.host_node ? { hostNode: n.host_node } : {}) };   // 내 컴퓨터 안의 격리 실행이면 그 컴퓨터(#6707)
  });
}

/**
 * 켜 둔 내 컴퓨터 가운데 그 AI 를 띄울 수 있는 것들로 판정한다. 그런 컴퓨터가 없으면 null(칸을 싣지 않는다).
 *  · 하나라도 로그인돼 있으면 참(그 컴퓨터 이름).
 *  · 모르는 컴퓨터(구 번들 · 그 AI 를 잴 줄 모름)가 하나라도 있으면 null — 그 컴퓨터는 로그인돼 있을 수 있다(«로그인 전» 으로 단정하지 않는다).
 *  · 모두 로그인 전이라고 알렸으면 거짓.
 */
export function pcLoginOf(key: string, nodes: readonly PcNode[]): PcLogin | null {
  const mine = nodes.filter((n) => n.mine && n.online && n.harnesses.includes(key));
  if (!mine.length) return null;
  const yes = mine.find((n) => n.logins?.[key] === true);
  if (yes) return { loggedIn: true, node: yes.name };
  const unknown = mine.find((n) => !n.logins || typeof n.logins[key] !== "boolean");
  if (unknown) return { loggedIn: null, node: unknown.name };
  return { loggedIn: false, node: mine[0]!.name };
}


/** The stored owner and the connected computer must both match the caller. */
export function personalPc(member: string, row: { enabled: boolean; kind: string; owner_member: string } | null | undefined,
  peer: { online: boolean; owner: string; kind: string } | undefined, central: boolean): boolean {
  return !!member && !central && !!row?.enabled && row.kind === "member" && row.owner_member === member
    && !!peer?.online && peer.kind === "member" && peer.owner === member;
}


/** Decide the profile from the current database row and live connection, never from client input. */
export function pcOperation(member: string,
  row: { enabled: boolean; kind: string; owner_member: string; shared?: boolean } | null | undefined,
  peer: { online: boolean; owner: string; kind: string } | undefined, central: boolean): "pcAi" | "pcAiMember" | null {
  if (personalPc(member, row, peer, central)) return "pcAi";
  if (central || !row?.enabled || !row.shared || !nodeOpenTo(row, member) || !peer?.online ||
      peer.owner !== row.owner_member || peer.kind !== row.kind || !["worker", "member"].includes(row.kind)) return null;
  return "pcAiMember";
}
