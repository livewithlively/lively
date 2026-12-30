// 고객 기기의 격리 실행 환경(게스트) (#6707)
//  라이블리 앱이 맥·윈도우 안에 작은 리눅스를 띄우고, 그 안의 노드 에이전트가 자기 노드로 붙는다. 세션을 다루는 길은 보통 노드와 같다.
//  다른 것은 수명이다. 쓰지 않으면 앱이 끄고, 세션을 열 일이 생기면 여기서 앱에 깨워 달라고 한다. 앱은 알림 스트림으로 듣고 상태를 REST 로 알린다.
//  상태의 뜻(#6705 · #6706 과 합의): ready 켜져 있음 · idle 꺼져 있지만 깨울 수 있음 · preparing 준비 중 · needs-consent 사람의 동의가 필요함 ·
//   needs-reboot 컴퓨터를 다시 시작해야 함 · unsupported 이 기기에서 쓸 수 없음 · off 사람이 껐거나 앱이 종료됨.
import { dataStores } from "../db/data-stores.js";
import crypto from "node:crypto";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { publishNotify } from "../v6/notify-bus.js";
import { hereSlug } from "../v6/notify-scope.js";
import { getMember, GUEST_TOKEN_LABEL, listTokens, mintToken, revokeToken } from "../org/store.js";
import { endNodeSessions, nodeOnline, nodeReady } from "./registry.js";
import { createNode, getNode, rotateNodeToken, type OrgNode } from "./store.js";

export const GUEST_STATES = ["ready", "idle", "preparing", "needs-consent", "needs-reboot", "unsupported", "off"] as const;
export type GuestState = typeof GUEST_STATES[number];
export interface GuestInfo {
  device: string; os: "darwin" | "win32"; state: GuestState; reason: string | null;
  /** 앱이 마지막으로 알린 시각(ISO). 앱이 죽으면 더는 갱신되지 않는다. */
  at: string;
  /** 준비 중일 때의 진행률(0~100). */
  percent?: number;
  /** 꺼져 있는 동안에도 «로그인됨» 을 알기 위해 남겨 둔 마지막 값. */
  logins?: Record<string, boolean>;
  /** 중앙의 로그인을 빌려 쓰는 AI(#6745 — own 은 여기서 직접 로그인한 것). */
  lent?: Record<string, "own" | "lent" | "none">;
}
/** 앱은 1분마다 알린다. 두 번 놓치면 앱이 없는 것으로 본다. */
export const GUEST_FRESH_MS = 150_000;
export const GUEST_WAKE_MS = 60_000;

const DEVICE = /^[0-9a-f]{16,64}$/;
/** (순수) 앱의 보고를 읽는다. 모르는 상태는 받지 않는다. */
export function parseGuestReport(b: Record<string, unknown>): Pick<GuestInfo, "state" | "reason" | "percent"> {
  const state = GUEST_STATES.find((s) => s === b.state);
  if (!state) throw new HttpError(400, "기기 상태를 읽지 못했습니다");
  const reason = typeof b.reason === "string" && /^[a-z0-9-]{1,60}$/.test(b.reason) ? b.reason : null;
  const percent = state === "preparing" && Number.isInteger(b.percent) && (b.percent as number) >= 0 && (b.percent as number) <= 100 ? b.percent as number : undefined;
  return { state, reason, ...(percent === undefined ? {} : { percent }) };
}
/** (순수) DB 의 칸을 읽는다. 게스트가 아닌 노드와 깨진 값은 null. */
export function guestOf(raw: unknown): GuestInfo | null {
  const g = raw as Partial<GuestInfo> | null;
  if (!g || typeof g !== "object" || !GUEST_STATES.includes(g.state as GuestState) || typeof g.at !== "string") return null;
  return g as GuestInfo;
}
/** (순수) 지금 깨울 수 있나. 앱이 살아 있고 게스트가 꺼져 있거나 잠깐 끊긴 상태다. */
export function guestWakeable(g: GuestInfo | null, now: number = Date.now()): boolean {
  //  서버에 붙지 못해 쉬고 있는 앱은 간격을 두고 다시 해 본다(길게는 10분). 이 알림이 왔으면 이제는 붙을 수 있으니, 사람이 부르면 바로 다시 켠다.
  const able = g?.state === "idle" || g?.state === "ready" || g?.state === "off" && g.reason === "server-unreachable";
  return !!g && able && now - Date.parse(g.at) < GUEST_FRESH_MS;
}

/** (순수) 쉬던 것이 지금 켜지는 중인가. 세션을 열면 켜질 때까지 기다린다(wakeGuest). 파일을 내려받는 중은 아니다. 그것은 몇 분이 걸린다. */
export const guestStarting = (g: GuestInfo | null, now: number = Date.now()): boolean =>
  g?.state === "preparing" && g.reason === "starting" && now - Date.parse(g.at) < GUEST_FRESH_MS;

/** (순수) 가상 머신이 꺼졌나. 그러면 그 안의 세션도 끝났다. 컴퓨터가 잠든 동안에는 멈춰 있을 뿐이고, 준비 중은 절전에서 돌아오는 길일 수 있어 세지 않는다. */
export function guestStopped(g: GuestInfo): boolean {
  return g.state !== "ready" && g.state !== "preparing" && g.reason !== "sleeping";
}
/** (순수) 끝난 격리 실행인가. 지웠거나(등록이 없다) 앱이 껐다고 알렸다. 잠들었거나 연결만 끊긴 것은 깨면 그 안의 세션이 이어지므로 아니다. */
export function guestEnded(id: string, node: Pick<OrgNode, "guest"> | undefined, online: boolean): boolean {
  if (online || !/^guest-[0-9a-f]{16}$/.test(id)) return false;
  const g = node && guestOf(node.guest);
  return node ? !!g && guestStopped(g) : true;
}

const REASONS: Record<string, string> = {
  "needs-consent": "이 컴퓨터에서 격리 실행을 아직 준비하지 않았습니다. 라이블리 앱의 «이 컴퓨터 설정»에서 준비할 수 있습니다.",
  "needs-reboot": "이 컴퓨터를 다시 시작하면 격리 실행 준비를 이어갑니다.",
  preparing: "이 컴퓨터에서 격리 실행을 준비하고 있습니다.",
  unsupported: "이 컴퓨터에서는 격리 실행을 쓸 수 없습니다.",
  off: "이 컴퓨터의 격리 실행이 꺼져 있습니다. 라이블리 앱을 켜 주세요.",
  disabled: "이 컴퓨터에서 격리 실행을 사용하지 않도록 설정했습니다. 라이블리 앱의 «이 컴퓨터 설정»에서 다시 켤 수 있습니다.",
  trouble: "이 컴퓨터의 격리 실행에 문제가 있습니다. 라이블리 앱의 «이 컴퓨터 설정»에서 확인해 주세요.",
};
const TROUBLE = ["start-failed", "download-failed", "server-unreachable", "disk-damaged"];
/** (순수) 못 쓰는 까닭 한 문장. 언제나 중앙에서 시작할 수 있다고 함께 말한다. */
export function guestUnavailableText(g: GuestInfo, now: number = Date.now()): string {
  const why = guestWakeable(g, now) ? "이 컴퓨터의 격리 실행을 깨우지 못했습니다." : REASONS[g.state !== "off" ? g.state : g.reason === "disabled" ? "disabled" : TROUBLE.includes(g.reason ?? "") ? "trouble" : "off"] ?? REASONS.off!;
  return `${why} 지금은 중앙 컴퓨터에서 시작할 수 있습니다.`;
}

/** (순수) 기기와 사람마다 노드 하나. 같은 기기에서 계정을 바꾸면 다른 노드가 된다. */
export function guestNodeId(device: string, member: string): string {
  if (!DEVICE.test(device)) throw new HttpError(400, "기기 번호 형식이 잘못되었습니다");
  return `guest-${crypto.createHash("sha256").update(`${device}:${member}`).digest("hex").slice(0, 16)}`;
}

/** 등록하거나 다시 등록한다. 게스트를 켤 때마다 부르고, 그때마다 토큰을 새로 준다. 토큰은 게스트의 메모리에만 둔다. */
export async function enrollGuest(member: string, b: Record<string, unknown>): Promise<{ node: OrgNode; token: string }> {
  const device = String(b.device ?? "");
  const id = guestNodeId(device, member);
  const os = b.os === "darwin" || b.os === "win32" ? b.os : null;
  if (!os) throw new HttpError(400, "맥과 윈도우만 지원합니다");
  const name = String(b.name ?? "").replace(/[\0-\x1f\x7f]/g, " ").trim().slice(0, 80) || (os === "darwin" ? "내 맥" : "내 윈도우");
  const existing = await getNode(id);
  if (existing && existing.owner_member !== member) throw new HttpError(403, "다른 사람의 기기입니다");
  if (existing && !existing.enabled) throw new HttpError(403, "연결을 끊은 컴퓨터입니다. [전체 설정]의 [내 컴퓨터]에서 [다시 연결 허용]을 눌러 주세요.");
  const { node, token } = existing ? await rotateNodeToken(id, member) : await createNode({ id, name: `${name} (격리)`, kind: "member", owner: member }, member);
  const host = typeof b.host_node === "string" && (await getNode(b.host_node))?.owner_member === member ? b.host_node : null;
  const info: GuestInfo = { ...(guestOf(node.guest)?.logins ? { logins: guestOf(node.guest)!.logins } : {}), device, os, state: "preparing", reason: "starting", at: new Date().toISOString() };
  const r = await dataStores.runtime(itemsPool).query(`UPDATE org_node SET guest=$2::jsonb, host_node=$3, updated_at=now() WHERE id=$1 RETURNING *`, [id, JSON.stringify(info), host]);
  //  한 컴퓨터의 격리 실행은 하나다. 앱의 자료를 지우고 다시 설치하면 기기 번호가 새로 생겨 옛 노드가 남는데, 그것을 이 컴퓨터의 것으로 보면 꺼진 자리를 고르게 된다.
  if (host) await dataStores.runtime(itemsPool).query(`UPDATE org_node SET host_node=NULL, updated_at=now() WHERE host_node=$1 AND id<>$2 AND owner_member=$3 AND guest IS NOT NULL`, [host, id, member]);
  return { node: r.rows[0] as OrgNode, token };
}

/**
 * (순수) 에이전트에 정해 둔 컴퓨터에서 그 작업을 돌릴 자리(상민 2026-12-23 «에이전트가 실행되는 작업 컨테이너는 샌드박스에서»). 격리 실행을 준비한 컴퓨터면 그 안이다.
 *  지금 꺼져 있어도 그 자리다. 말없이 격리 밖에서 돌리지 않고, 켜질 때까지 기다리게 한다. 처음 준비하는 중이거나 사람이 꺼 두었으면 종전대로 그 컴퓨터에서 돈다.
 *  격리 실행은 주인의 것이다. 함께 쓰라고 연 컴퓨터를 고른 남의 에이전트는 그 안에 들이지 않는다.
 */
export function jobSeatOf(nodes: readonly OrgNode[], id: string, sponsor: string | null): string {
  const host = nodes.find((n) => n.id === id);
  if (!host || guestOf(host.guest) || !sponsor || host.owner_member !== sponsor) return id;
  return nodes.find((n) => n.enabled && n.host_node === id && n.owner_member === sponsor && !!n.last_seen && !!n.agent_caps?.includes("runJob")
    && !!guestOf(n.guest) && guestOf(n.guest)!.reason !== "disabled")?.id ?? id;
}
/**
 * (순수) 에이전트의 실행을 옮길 때 자리로 보일 컴퓨터인가(#6706). 위와 같은 까닭으로 책임자 자신의 격리 실행만 보인다. 남이 함께 쓰라고 연 격리 실행에도 들이지 않는다.
 *  격리 실행이 아닌 컴퓨터는 책임자가 정해 두었거나(home) 지금 도는 곳, 옮기는 중이면 떠나온 곳(at)일 때만 보인다. 떠나온 곳은 새 자리와 중앙이 모두 안 될 때 돌아갈 곳이다.
 */
export function runSeatOffered(n: OrgNode, o: { sponsor: string | null; home: string | null; at: readonly (string | null)[] }): boolean {
  if (!n.enabled || n.session_host) return false;
  const g = guestOf(n.guest);
  return g ? g.state !== "unsupported" && !!o.sponsor && n.owner_member === o.sponsor : n.id === o.home || o.at.includes(n.id);
}

const kitLabel = (id: string): string => GUEST_TOKEN_LABEL + id;
/** 그 게스트의 세션이 쓸 구성원 토큰. 중앙 세션의 토큰과 같이 권한은 언제나 그 사람의 지금 권한을 따른다. 앞서 준 것은 회수한다. */
export async function mintGuestKitToken(node: Pick<OrgNode, "id" | "owner_member">): Promise<string> {
  const member = await getMember(node.owner_member);
  if (!member) throw new HttpError(404, "구성원을 찾지 못했습니다");
  await revokeGuestKitTokens(node.id, node.owner_member);
  const { token } = await mintToken({ userId: node.owner_member, memberId: node.owner_member, scopes: member.scopes ?? [], label: kitLabel(node.id), followMemberScopes: true }, node.owner_member, "guest-kit");
  return token;
}
/** 연결을 끊거나 지운 컴퓨터에 남은 토큰을 회수한다. */
export async function revokeGuestKitTokens(id: string, actor?: string): Promise<void> {
  for (const t of await listTokens()) if (!t.revoked_at && t.label === kitLabel(id)) await revokeToken(t.token_hash, actor, "guest-kit");
}

type GuestListener = (nodeId: string, guest: GuestInfo) => void;
const listeners = new Set<GuestListener>();
/** 기기 상태가 바뀔 때 듣는다(#6706 — 옮길 자리를 다시 계산하고 화면에 알린다). 돌려준 함수를 부르면 그만 듣는다. */
export function onGuestReport(cb: GuestListener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

/** 앱의 상태 보고. 주인만 할 수 있다. */
export async function reportGuest(member: string, id: string, b: Record<string, unknown>): Promise<void> {
  const next = { ...parseGuestReport(b), at: new Date().toISOString() };
  //  percent 는 준비 중일 때만 뜻이 있다. 지난 값을 지우고 새 값을 얹는다.
  const r = await dataStores.runtime(itemsPool).query(
    `UPDATE org_node SET guest=(guest - 'percent') || $3::jsonb, updated_at=now() WHERE id=$1 AND owner_member=$2 AND guest IS NOT NULL RETURNING guest, enabled`,
    [id, member, JSON.stringify(next)]);
  if (!r.rowCount) throw new HttpError(404, "등록하지 않은 기기입니다");
  if (!r.rows[0].enabled) throw new HttpError(403, "연결을 끊은 컴퓨터입니다. [전체 설정]의 [내 컴퓨터]에서 [다시 연결 허용]을 눌러 주세요.");
  const guest = guestOf(r.rows[0].guest);
  if (guest && guestStopped(guest)) endNodeSessions(id);
  if (guest) for (const cb of listeners) try { cb(id, guest); } catch (err) { logger.warn({ err, node: id }, "기기 상태를 듣는 쪽이 실패했다"); }
}
/** 붙어 있는 동안 알린 로그인 표를 남긴다. 꺼진 뒤에도 «로그인 필요» 를 바르게 말하기 위해서다. 자격은 싣지 않는다. */
export async function rememberGuestLogins(id: string, logins: Record<string, boolean | null>): Promise<void> {
  const known = Object.fromEntries(Object.entries(logins).filter(([, v]) => typeof v === "boolean"));
  await dataStores.runtime(itemsPool).query(`UPDATE org_node SET guest=jsonb_set(guest, '{logins}', $2::jsonb) WHERE id=$1 AND guest IS NOT NULL`, [id, JSON.stringify(known)]);
}

/** 중앙의 로그인을 빌려준 것을 남긴다(#6745). 화면이 «내 계정을 쓴다» 고 말하는 근거다. */
export async function rememberGuestLent(id: string, lent: Record<string, string>): Promise<void> {
  await dataStores.runtime(itemsPool).query(`UPDATE org_node SET guest=jsonb_set(guest, '{lent}', $2::jsonb) WHERE id=$1 AND guest IS NOT NULL`, [id, JSON.stringify(lent)]);
}

function tell(node: OrgNode, kind: "wake" | "harness", ai?: string): number {
  const ts = Date.now();
  return publishNotify({ ws: hereSlug(), member: node.owner_member }, { type: "device", kind, node: node.id, ...(ai ? { ai } : {}), key: `dv:${node.id}:${kind}:${ts}`, ts });
}
const waking = new Map<string, Promise<boolean>>();
/** 앱의 알림 통로는 앱을 막 켰거나 서버가 다시 뜬 뒤 잠깐 끊겨 있다. 한 번만 부르면 그 말은 사라진다. 켜질 때까지 이만큼마다 다시 부른다(앱은 여러 번 들어도 한 번만 켠다). */
const WAKE_AGAIN_MS = 5_000;
/** 듣는 곳이 하나도 없을 때 앱이 다시 붙기를 기다리는 시간. 조금 전까지 상태를 알려 온 앱일 때만 기다린다(guestWakeable). */
const WAKE_LISTEN_MS = 10_000;
/**
 * 앱에 깨워 달라고 하고 쓸 수 있을 때까지 기다린다. 같은 게스트를 여러 번 불러도 한 번만 깨운다. 앱이 켤 수 없다고 알려 오면 더 기다리지 않는다.
 *  붙은 것만 보면 안 된다. 무엇을 할 수 있는지는 붙고 조금 뒤에 알려 오고, 그 전에는 옛 노드로 보여 첫 지시와 이동이 다른 길로 가거나 거절된다.
 */
export function wakeGuest(node: OrgNode, timeoutMs: number = GUEST_WAKE_MS, againMs: number = WAKE_AGAIN_MS): Promise<boolean> {
  const key = `${hereSlug()}:${node.id}`;
  const had = waking.get(key);
  if (had) return had;
  const job = (async () => {
    if (nodeReady(node.id)) return true;
    const said = guestOf(node.guest);
    if (!nodeOnline(node.id) && !guestWakeable(said) && !guestStarting(said)) return false;
    const from = Date.now(); let heard = false, next = from;
    while (Date.now() - from < timeoutMs) {
      if (!nodeOnline(node.id) && Date.now() >= next) {
        const g = next === from ? null : guestOf((await getNode(node.id).catch(() => null))?.guest);
        if (g && g.state !== "preparing" && !guestWakeable(g)) return false;
        heard = tell(node, "wake") > 0 || heard;
        if (!heard && Date.now() - from >= WAKE_LISTEN_MS) return false;
        next = Date.now() + (heard ? againMs : Math.min(1000, againMs));
      }
      await new Promise((r) => setTimeout(r, 250));
      if (nodeReady(node.id)) return true;
    }
    return false;
  })().finally(() => waking.delete(key));
  waking.set(key, job);
  return job;
}
/**
 * 곧 세션을 열 것 같으니 미리 켜 둔다(사람이 새 세션에 글을 쓰기 시작했다). 기다리지 않고, 켜지 못해도 말하지 않는다. 세션을 열 때 다시 켜고 그때 까닭을 말한다.
 *  쓰지 않으면 앱이 10분 뒤에 도로 끈다.
 */
export async function warmGuest(member: string, id: string): Promise<void> {
  const n = await getNode(id);
  if (!n?.enabled || n.owner_member !== member || !guestOf(n.guest)) throw new HttpError(404, "등록하지 않은 기기입니다");
  void wakeGuest(n).catch((err) => logger.warn({ err, node: id }, "격리 실행을 미리 켜지 못했다"));
}
/** 꺼 둔 게스트면 깨운다. 깨우지 못하면 까닭과 «중앙에서 시작할 수 있다» 를 함께 던진다. 게스트가 아니면 아무것도 하지 않는다. */
export async function ensureGuestAwake(node: OrgNode | null | undefined): Promise<boolean> {
  const guest = guestOf(node?.guest);
  if (!node || !guest) return false;
  if (await wakeGuest(node)) return true;
  const said = guestOf((await getNode(node.id).catch(() => null))?.guest) ?? guest;   // 켜려다 안 된 까닭을 앱이 방금 알려 왔을 수 있다
  throw new HttpError(409, guestUnavailableText(said), { body: { code: "guest-unavailable", state: said.state, reason: said.reason } });
}
/** 게스트에 AI 도구를 설치해 달라고 앱에 알린다. 설치는 앱이 사람의 동의를 받고 한다. */
export const askGuestHarness = (node: OrgNode, ai: string): boolean => tell(node, "harness", ai) > 0;
