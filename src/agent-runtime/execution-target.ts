// #6704. 실행 자리 하나(중앙 브로커, 맥·윈도우 게스트, 노드의 네이티브 판)와 코어가 주고받는 규약 exec@1.
// 자원·예약의 뜻은 클라우드 control/src/linuxexecutor.ts의 ExecutionTarget이 정본이다. 한쪽만 고치지 않는다.
//
// 요청은 시도(attempt)로 멱등하다. 자리를 옮겨도 대화·실행 번호는 그대로이고 attemptId만 새로 받는다.
// 응답은 사람의 컴퓨터에서도 온다. 형식이 어긋나면 «모름»으로 읽는다. 모름을 «없음»이나 «끝남»으로 바꾸지 않는다.
import { z } from "zod";

export const EXEC_CONTRACT = 1;
export const EXEC_OPS = ["capabilities", "reserve", "release", "start", "stop", "observe", "renew",
  "prepareTransfer", "resume", "read", "put", "commit"] as const;
export type ExecOp = typeof EXEC_OPS[number];

export { LEASE_GRACE_MS, LEASE_MS, RENEW_MS } from "./lease-terms.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const at = z.number().int().positive();
const amount = z.number().finite().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const names = z.array(z.string().regex(/^[a-zA-Z0-9_.@-]{1,80}$/)).max(64);
const code = z.string().max(80).nullish();
const os = z.enum(["linux", "darwin", "win32"]);
const attempt = z.object({ runId: id, attemptId: id });
export type AttemptRef = z.infer<typeof attempt>;

// 상한(memMb)과 예약(requestMb)은 다르다. 수용 심사는 예약의 합으로 한다. CPU는 예약하지 않고 상한만 건다.
const spec = z.object({ cpus: amount, memMb: amount, requestMb: amount });
export type Spec = z.infer<typeof spec>;

export const execCapabilities = z.object({
  v: z.literal(EXEC_CONTRACT), at,
  // idle은 꺼져 있지만 동의가 있어 깨울 수 있는 상태, off는 동의가 없거나 해제한 상태다.
  state: z.enum(["ready", "idle", "preparing", "needs-consent", "needs-reboot", "unsupported", "off"]), reason: code,
  // os는 하네스가 도는 운영체제, hostOs는 그 컴퓨터의 운영체제다. 맥의 게스트는 os=linux, hostOs=darwin이다.
  os, hostOs: os, isolated: z.boolean(), harnesses: names, features: names,
  // 그 자리에서만 되는 일(연결한 폴더, 로그인한 브라우저 등). 이동 대상을 고를 때와 대기 사유를 말할 때 쓴다.
  tools: names.default([]),
  cpus: z.object({ total: amount, maxPerSeat: amount }),
  memMb: z.object({ total: amount, budget: amount, reserved: amount, free: amount, maxPerSeat: amount }),
  defaults: spec.optional(),
  seats: z.array(spec.extend({
    attempt, id, session: id, state: z.enum(["reserved", "starting", "running", "stopping", "unknown"]),
    usedMb: amount.nullish(), expiresAt: at.nullish(), leaseUntil: at.nullish(),
  })).max(256),
});
export type ExecCapabilities = z.infer<typeof execCapabilities>;

export interface ReserveRequest {
  attempt: AttemptRef; session: string; harness: string; ttlMs: number; features?: readonly string[];
  /** 빠진 값은 실행기의 기본값을 쓴다. */
  need: Partial<Spec>;
  /** 같은 자리에서 사양만 바꿀 때의 이전 시도. 늘어난 예약분만 심사하고, 이전 시도가 끝난 뒤에만 시작한다. */
  replaces?: string;
}
export const reserveReply = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), at, reservation: spec.extend({ id, attempt, expiresAt: at }) }),
  z.object({
    ok: z.literal(false), at, code: z.enum(["capacity", "limit", "not-ready", "retired", "conflict", "unsupported"]),
    available: z.object({ cpus: amount, memMb: amount }).optional(),
  }),
]);

export interface StartRequest {
  attempt: AttemptRef; reservation: string; session: string; harness: string; leaseMs: number;
  /** 하네스의 대화 번호. 실행 세션 번호와 다르다. */
  conversation: string;
  /** put·commit으로 미리 넣은 판. 다르면 시작하지 않는다. */
  transcript: { bytes: number; sha256: string }; files: { digest: string } | null;
  /** 신원·토큰·표식 등 그 자리에서만 쓰는 값. 장부와 로그에 남기지 않는다. */
  launch: Record<string, unknown>;
}
export const startReply = z.object({ state: z.enum(["running", "refused", "unknown"]), code });
// gone은 «이 시도는 다시는 아무것도 쓰지 못한다»는 확답이다. 실행기는 시도를 영구 폐기로 적은 다음에 끝낸다.
export const stopReply = z.object({ state: z.enum(["gone", "still", "unknown"]), code });
export const observeReply = z.object({
  state: z.enum(["running", "gone", "unknown"]), sealed: z.boolean().optional(), leaseUntil: at.nullish(), at,
});
export const renewReply = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), leaseUntil: at, at }),
  z.object({ ok: z.literal(false), code: z.enum(["expired", "gone", "unknown-attempt"]), at }),
]);

// 턴이 끝난 상태에서 새 입력을 막고 잰 값이다. 턴 중이면 busy로 거절한다. 되돌리려면 resume을 부른다.
const receipt = z.object({
  checkpointId: id, conversation: id,
  transcript: z.object({ bytes: z.number().int().positive(), sha256: digest }),
  files: z.object({ digest }).nullable(), runningJobs: z.number().int().nonnegative(),
  unknownWrites: z.number().int().nonnegative(), conflicted: z.boolean(),
});
export type ExecReceipt = z.infer<typeof receipt>;
export const prepareReply = z.discriminatedUnion("ok", [
  receipt.extend({ ok: z.literal(true), at }),
  z.object({ ok: z.literal(false), at, code: z.enum(["busy", "gone", "expired", "unmeasurable"]), reason: code }),
]);

export const partName = z.string().regex(/^(?:transcript|files|tool\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,199})$/);
export const readReply = z.object({ size: z.number().int().nonnegative(), data: z.string().max(4_000_000) });
export const putReply = z.object({ size: z.number().int().nonnegative() });
export const commitReply = z.object({ ok: z.boolean(), code });

export type Reply<T extends z.ZodType> = z.infer<T>;

/** 실행 자리 하나. 전달은 자리마다 다르다: 중앙은 프로세스 안이나 브로커 중계, 노드는 노드 연결을 지난다. */
export interface ExecutionTarget {
  capabilities(): Promise<ExecCapabilities>;
  reserve(q: ReserveRequest): Promise<Reply<typeof reserveReply>>;
  release(q: { attempt: AttemptRef; reservation: string }): Promise<void>;
  start(q: StartRequest): Promise<Reply<typeof startReply>>;
  stop(q: { attempt: AttemptRef }): Promise<Reply<typeof stopReply>>;
  observe(q: { attempt: AttemptRef }): Promise<Reply<typeof observeReply>>;
  renew(q: { attempt: AttemptRef; leaseMs: number }): Promise<Reply<typeof renewReply>>;
  prepareTransfer(q: { attempt: AttemptRef }): Promise<Reply<typeof prepareReply>>;
  resume(q: { attempt: AttemptRef }): Promise<void>;
  read(q: { attempt: AttemptRef; part: string; offset: number; len: number }): Promise<Reply<typeof readReply>>;
  put(q: { attempt: AttemptRef; reservation: string; part: string; offset: number; data: string }): Promise<Reply<typeof putReply>>;
  commit(q: { attempt: AttemptRef; reservation: string; part: string; bytes: number; sha256: string }): Promise<Reply<typeof commitReply>>;
}

const replies = {
  capabilities: execCapabilities, reserve: reserveReply, start: startReply, stop: stopReply, observe: observeReply,
  renew: renewReply, prepareTransfer: prepareReply, read: readReply, put: putReply, commit: commitReply,
} as const;

/** 닿지 못했거나 답을 읽지 못했다. 요청이 적용됐는지는 모른다. */
export class ExecUnreachable extends Error {
  constructor(readonly op: ExecOp, cause: unknown) { super(`exec-unreachable:${op}`, { cause }); }
}

export function executionTarget(send: (op: ExecOp, args: Record<string, unknown>) => Promise<unknown>): ExecutionTarget {
  const call = async <K extends keyof typeof replies>(op: K, args: object = {}): Promise<z.infer<(typeof replies)[K]>> => {
    let raw: unknown;
    try { raw = await send(op, { ...args }); } catch (e) { throw new ExecUnreachable(op, e); }
    const parsed = replies[op].safeParse(raw);
    if (!parsed.success) throw new ExecUnreachable(op, "invalid-reply");
    return parsed.data as z.infer<(typeof replies)[K]>;
  };
  const done = async (op: "release" | "resume", args: object) => {
    let raw: unknown;
    try { raw = await send(op, { ...args }); } catch (e) { throw new ExecUnreachable(op, e); }
    if ((raw as { ok?: unknown } | null)?.ok !== true) throw new ExecUnreachable(op, "not-confirmed");
  };
  return {
    capabilities: () => call("capabilities"), reserve: q => call("reserve", q), release: q => done("release", q),
    start: q => call("start", q), stop: q => call("stop", q), observe: q => call("observe", q), renew: q => call("renew", q),
    prepareTransfer: q => call("prepareTransfer", q), resume: q => done("resume", q),
    read: q => call("read", q), put: q => call("put", q), commit: q => call("commit", q),
  };
}
