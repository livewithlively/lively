// 이 컴퓨터에서 세션이 앉을 자리(#6705) — 수용량 · 예약 · 반납, 그리고 컨테이너로 뜬 세션의 멈춤 · 임대 · 끝내기.
//  exec@1(agent-runtime/execution-target.ts)의 자원 쪽이다. 노드 에이전트와 중앙 게이트웨이가 같은 함수를 부른다 — DB를 보지 않는다.
//  ① 세션 컨테이너로 띄우는 자리(매니지드 중앙, 맥·윈도우의 전용 가상머신): 브로커가 디스크에 적고 지킨다(lvly-cloud control/src/sessionseat.ts).
//  ② 하네스가 바로 뜨는 자리: 걸 수 있는 상한이 없다. 컴퓨터의 실제 여유로 답하고, 동시에 온 요청이 같은 여유를 두 번 쓰지 않게 예약만 기억한다.
//     멈춤과 끝내기는 프로세스를 직접 다루는 쪽(node/exec-seat.ts)이 한다. 여기서는 null을 돌려준다.
import { randomUUID } from "node:crypto";
import os from "node:os";
import { memAvailableMb, memTotalMb } from "../ops/host-mem.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { effectiveSessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { tenantSlug } from "./catalog.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, tmuxInSessionContainer, type SessionEnsureRequest } from "./session-tmux.js";

export interface SeatNeed { cpus?: number; memMb?: number }
/** 중앙에서 이 워크스페이스에 허용한 최대치(session-resources.centralLimits). 고객의 컴퓨터에는 걸지 않는다. */
export interface SeatLimits { memMb?: number; extraMb?: number; heldMb?: number }
export interface SeatReservation { id: string; attempt: string; expiresAt: number; cpus: number; memMb: number; requestMb: number }
export type ReserveReply =
  | { ok: true; at: number; reservation: SeatReservation }
  | { ok: false; at: number; code: "capacity" | "limit" | "conflict"; reason?: string; available?: { cpus: number; memMb: number };
      /** 상한을 걸 수 없는 자리의 «여유 부족»은 짐작이다. 새 세션을 띄울 때도 막지 않으므로, 메모리를 따로 청하지 않았으면 예약 없이 띄워도 된다. */
      soft?: true };
/** 그 자리가 지금 받을 수 있는 양. 하네스와 도구, 바깥 운영체제는 부르는 쪽이 안다. */
export interface SeatCapabilities {
  v: 1; at: number; state: "ready"; reason: null; os: NodeJS.Platform; isolated: boolean; features: string[];
  cpus: { total: number; maxPerSeat: number };
  memMb: { total: number; budget: number; reserved: number; free: number; maxPerSeat: number };
  defaults?: { cpus: number; memMb: number; requestMb: number };
  available: { cpus: number; memMb: number };
  seats: Array<{ attempt: string; session: string; state: string; cpus: number; memMb: number; requestMb: number; usedMb?: number | null; expiresAt?: number | null; leaseUntil?: number | null; held?: boolean }>;
}

export interface SeatDeps {
  /** 브로커에 자리 요청 하나를 보낸다. 브로커가 없는 자리면 null이다. */
  broker: ((session: string, seat: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  freeMb(): Promise<number>;
  totalMb: number; cores: number; now(): number;
}
/** 예약의 대상이 없는 요청(수용량)도 세션 번호 자리를 채워야 한다. 만들지 않으므로 아무 세션도 가리키지 않는다. */
const NO_SESSION = "box-seat";
async function live(): Promise<SeatDeps> {
  const slug = tenantSlug();
  const here = { freeMb: memAvailableMb, totalMb: memTotalMb(), cores: os.cpus().length, now: Date.now };
  if (!tmuxInSessionContainer(slug)) return { broker: null, ...here };
  const p = await effectiveSessionMemoryPolicy(() => getRuntimeConfig().then((c) => c.session_memory_policy));
  const base = { osUser: "", cwd: "", tmux: "inside" as const, memMb: p.per_session_max_mb > 0 ? p.per_session_max_mb : p.per_session_high_mb, memRequestMb: p.per_session_request_mb };
  return { ...here, broker: async (sessionId, seat) => {
    // noCreate: 자리 요청을 모르는 옛 브로커가 이것을 보통 기동으로 읽고 컨테이너를 만들거나 지우지 못하게 한다.
    const r = await ensureSessionContainerViaRelay(sessionEnsureArgv(slug), { ...base, sessionId, seat, noCreate: true } as SessionEnsureRequest, { timeoutMs: 30_000 });
    // 그런 브로커의 답을 성공으로 읽지 않는다.
    if (r.created || !r.seat || typeof r.seat !== "object") throw new Error("이 컴퓨터의 실행기가 자리 예약을 모르는 옛 판입니다");
    return r.seat as Record<string, unknown>;
  } };
}

/** 컴퓨터를 쓰는 사람의 몫으로 남겨 두는 메모리(MiB). 자원 조회(local-resources)와 같은 값이다. */
const HOST_RESERVE_MB = 1024;
/** 사양을 말하지 않은 예약이 차지하는 것으로 치는 양(MiB). 하네스 하나가 쓰는 보통의 양이다. */
const PLAIN_SEAT_MB = 1024;
const TTL_MS = 120_000, MAX_TTL_MS = 60 * 60_000;
/** 띄운 뒤에도 이만큼은 자리를 쥐고 있는 것으로 센다. 하네스가 메모리를 쓰기 시작해 컴퓨터의 여유에 드러날 때까지다. */
const SETTLE_MS = 60_000;
interface NativeSeat extends SeatReservation { session: string; taken?: boolean }
const native = new Map<string, NativeSeat>();
const activeNative = (nowMs: number): NativeSeat[] => {
  for (const [id, s] of native) if (s.expiresAt <= nowMs) native.delete(id);
  return [...native.values()];
};
const nativeFree = async (d: SeatDeps): Promise<number> =>
  Math.max(0, Math.floor(await d.freeMb()) - HOST_RESERVE_MB - activeNative(d.now()).reduce((n, s) => n + s.requestMb, 0));

export async function seatCapabilities(o: { limits?: SeatLimits } = {}, deps?: SeatDeps): Promise<SeatCapabilities> {
  const d = deps ?? await live();
  if (d.broker) {
    const c = await d.broker(NO_SESSION, { op: "capabilities", ...(o.limits ? { limits: o.limits } : {}) }) as unknown as SeatCapabilities;
    // 시도를 밝히지 않고 뜬 세션도 자리를 차지한다. 규약은 시도를 요구하므로 세션 번호로 채운다.
    return { ...c, seats: (c.seats ?? []).map((s) => ({ ...s, attempt: s.attempt ?? s.session, cpus: s.cpus ?? 0 })) };
  }
  const free = await nativeFree(d), budget = Math.max(0, d.totalMb - HOST_RESERVE_MB);
  return {
    v: 1, at: d.now(), state: "ready", reason: null, os: process.platform, isolated: false, features: ["reserve"],
    cpus: { total: d.cores, maxPerSeat: d.cores }, memMb: { total: d.totalMb, budget, reserved: Math.max(0, budget - free), free, maxPerSeat: budget },
    available: { cpus: d.cores, memMb: free },
    seats: activeNative(d.now()).filter((s) => !s.taken).map((s) => ({ attempt: s.attempt, session: s.session, state: "reserved", cpus: s.cpus, memMb: s.memMb, requestMb: s.requestMb, expiresAt: s.expiresAt })),
  };
}

/** 자리 하나를 잡는다. 같은 시도로 다시 부르면 같은 번호를 준다. */
export async function reserveSeat(q: { attempt: string; session: string; need: SeatNeed; ttlMs?: number; limits?: SeatLimits }, deps?: SeatDeps): Promise<ReserveReply> {
  const d = deps ?? await live(), cpus = q.need.cpus ?? 0, memMb = q.need.memMb ?? 0;
  if (d.broker) {
    return await d.broker(q.session, { op: "reserve", attempt: q.attempt, session: q.session, need: { cpus, memMb }, ...(q.ttlMs ? { ttlMs: q.ttlMs } : {}), ...(q.limits ? { limits: q.limits } : {}) }) as unknown as ReserveReply;
  }
  // 여유를 읽고 기록하는 사이에 다른 요청이 끼지 않게, 읽은 뒤에는 기다리지 않고 바로 적는다.
  const freeRaw = Math.floor(await d.freeMb()), at = d.now(), expiresAt = at + Math.min(q.ttlMs ?? TTL_MS, MAX_TTL_MS);
  const mine = activeNative(at).find((s) => s.attempt === q.attempt && !s.taken);
  if (mine) {
    if (mine.session !== q.session || mine.cpus !== cpus || mine.memMb !== memMb) return { ok: false, at, code: "conflict" };
    mine.expiresAt = expiresAt;
    return { ok: true, at, reservation: { id: mine.id, attempt: mine.attempt, expiresAt, cpus, memMb, requestMb: mine.requestMb } };
  }
  const free = Math.max(0, freeRaw - HOST_RESERVE_MB - activeNative(at).reduce((n, s) => n + s.requestMb, 0)), requestMb = memMb || PLAIN_SEAT_MB;
  const available = { cpus: d.cores, memMb: free };
  if (cpus > d.cores || memMb > d.totalMb - HOST_RESERVE_MB) return { ok: false, at, code: "limit", available };
  if (requestMb > free) return { ok: false, at, code: "capacity", reason: "node-memory", available, ...(memMb ? {} : { soft: true as const }) };
  const id = `rs.native.${randomUUID().replaceAll("-", "")}`;
  native.set(id, { id, attempt: q.attempt, session: q.session, expiresAt, cpus, memMb, requestMb });
  return { ok: true, at, reservation: { id, attempt: q.attempt, expiresAt, cpus, memMb, requestMb } };
}

/** 예약을 반납한다. 이미 없어도 된다. */
export async function releaseSeat(q: { attempt: string; reservation: string }, deps?: SeatDeps): Promise<{ ok: true }> {
  const d = deps ?? await live();
  if (d.broker) await d.broker(NO_SESSION, { op: "release", attempt: q.attempt, reservation: q.reservation });
  else if (native.get(q.reservation)?.attempt === q.attempt && !native.get(q.reservation)?.taken) native.delete(q.reservation);
  return { ok: true };
}

/** 바로 뜨는 세션이 예약을 쓴다. 한 번만 쓸 수 있고, 반납했거나 만료된 번호로 늦게 온 기동이면 던진다. */
export function takeNativeSeat(seat: { reservation: string; attempt: string }, session: string, nowMs = Date.now()): void {
  const mine = activeNative(nowMs).find((s) => s.id === seat.reservation);
  if (!mine || mine.taken || mine.attempt !== seat.attempt || mine.session !== session) throw new Error("예약한 자리가 없습니다. 다시 예약하세요");
  mine.taken = true;
  mine.expiresAt = nowMs + SETTLE_MS;
}

/** exec@1의 자원 연산. 노드 에이전트와 중앙 자리가 같은 자리에서 부른다. */
export function seatOp(op: "capabilities" | "reserve" | "release", a: Record<string, unknown>): Promise<unknown> {
  const limits = a.limits as SeatLimits | undefined;
  if (op === "capabilities") return seatCapabilities({ limits });
  if (op === "release") return releaseSeat({ attempt: String(a.attempt), reservation: String(a.reservation) });
  return reserveSeat({ attempt: String(a.attempt), session: String(a.session), need: (a.need ?? {}) as SeatNeed, ttlMs: Number(a.ttlMs) || undefined, limits });
}

// ── 컨테이너로 뜬 세션의 실행권 ── 브로커가 없는 자리면 null이다.
export type TenureReply = { ok: boolean; code?: string; at?: number; until?: number | null };
/**
 * 세션 전체를 멈추거나 잇는다. 여러 번 불러도 같고, 멈춘 채 다시 부르면 기한(3분)을 새로 센다. 기한이 지나면 저절로 잇는다.
 *  임대가 끝나 멈춘 세션은 새 임대만 푼다. attempt를 주면 그 시도의 것일 때만 따른다.
 */
export async function holdSeat(q: { session: string; on: boolean; attempt?: string }, deps?: SeatDeps): Promise<TenureReply | null> {
  const d = deps ?? await live();
  return d.broker ? await d.broker(q.session, { op: "hold", on: q.on, ...(q.attempt ? { attempt: q.attempt } : {}) }) as TenureReply : null;
}
/**
 * 이 시도가 until(그 컴퓨터의 시각)까지 이어 쓸 수 있게 한다. 지나면 브로커가 스스로 멈춘다. 앞서 받은 더 긴 임대를 줄이지 않는다.
 *  null이면 임대를 없앤다. from은 이 답을 청한 시각이다. 없앨 때는 꼭 준다 — 늦게 온 해제가 끝난 임대를 풀지 못하게 브로커가 순서를 본다.
 */
export async function leaseSeat(q: { session: string; attempt: string } & ({ until: number; from?: number } | { until: null; from: number }), deps?: SeatDeps): Promise<TenureReply | null> {
  const d = deps ?? await live();
  return d.broker ? await d.broker(q.session, { op: "lease", attempt: q.attempt, until: q.until, ...(q.from ? { from: q.from } : {}) }) as TenureReply : null;
}
/** 이 시도를 영구 폐기하고 끝낸다. 어느 컴퓨터에도 남지 않았음을 확인했을 때만 gone이다. still이면 다시 묻는다. */
export async function endSeat(q: { session: string; attempt: string }, deps?: SeatDeps): Promise<{ state: "gone" | "still" } | null> {
  const d = deps ?? await live();
  if (!d.broker) return null;
  return { state: (await d.broker(q.session, { op: "end", attempt: q.attempt })).state === "gone" ? "gone" : "still" };
}
