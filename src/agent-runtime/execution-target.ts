// #6704. 실행 자리 하나(중앙, 노드의 네이티브 판, 맥·윈도우 게스트)와 코어가 주고받는 규약 exec@1.
// 자원·예약의 뜻은 클라우드 control/src/linuxexecutor.ts의 ExecutionTarget이 정본이다. 한쪽만 고치지 않는다.
//
// 요청은 시도(attempt)로 멱등하다. 자리를 옮겨도 대화·실행 번호는 그대로이고 시도만 새로 받는다.
// 응답은 사람의 컴퓨터에서도 온다. 형식이 어긋나면 «모름»으로 읽는다. 모름을 «없음»이나 «끝남»으로 바꾸지 않는다.
//
// 임대가 붙는 요청(adopt·start)에는 from이 있다. 직전 observe가 답한 그 컴퓨터 자신의 시각이고, 임대는 그때부터 센다.
// 잠든 사이 쌓였다가 늦게 닿은 요청은 이미 끝난 임대가 되므로 late로 거절한다.
import { z } from "zod";

export const EXEC_CONTRACT = 1;

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const at = z.number().int().positive();
const amount = z.number().finite().nonnegative();
const size = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const names = z.array(z.string().regex(/^[a-zA-Z0-9_.@-]{1,80}$/)).max(64);
const code = z.string().max(80).nullish();
const os = z.enum(["linux", "darwin", "win32"]);

// 상한(memMb)과 예약(requestMb)은 다르다. 수용 심사는 예약의 합으로 한다. CPU는 예약하지 않고 상한만 건다.
const spec = z.object({ cpus: amount, memMb: amount, requestMb: amount });

/** 대화 곁 파일의 이름. '/'로 나눈 상대 경로만 받는다. 다른 컴퓨터의 폴더 안에 그대로 쓰인다. */
export const sideName = z.string().min(1).max(300).refine(n =>
  !/[\\\0:]/.test(n) && n.split("/").every(p => p !== "" && p !== "." && p !== ".."));

const job = z.object({
  state: z.enum(["running", "done", "failed"]), code: z.string().max(400).nullish(), waitMs: z.number().int().min(0).max(5_000).optional(),
  result: z.object({ ok: z.boolean(), code, digest: digest.optional(), conflicts: z.array(z.string().max(4096)).max(10_000).optional(),
    /** 양쪽이 고쳐 이 자리의 것을 두고 새 판을 따로 둔 파일. */
    aside: z.array(z.string().max(4096)).max(50_000).optional(),
    /** 멈춰 둔 세션을 담는 동안 잠깐 이었다. 그 사이 원문이 바뀌었는지 다시 재야 한다. */
    woke: z.boolean().optional() }).passthrough().optional(),
});

const replies = {
  capabilities: z.object({
    v: z.literal(EXEC_CONTRACT), at,
    // idle은 꺼져 있지만 동의가 있어 깨울 수 있는 상태, off는 동의가 없거나 해제한 상태다.
    state: z.enum(["ready", "idle", "preparing", "needs-consent", "needs-reboot", "unsupported", "off"]), reason: code,
    // os는 하네스가 도는 운영체제, hostOs는 그 컴퓨터의 운영체제다. 맥의 게스트는 os=linux, hostOs=darwin이다.
    os, hostOs: os.optional(), isolated: z.boolean(), harnesses: names.default([]), features: names,
    // 그 자리에서만 되는 일(연결한 폴더, 로그인한 브라우저 등). 이동 대상을 고를 때와 대기 사유를 말할 때 쓴다.
    tools: names.default([]),
    cpus: z.object({ total: amount, maxPerSeat: amount }),
    memMb: z.object({ total: amount, budget: amount, reserved: amount, free: amount, maxPerSeat: amount }),
    defaults: spec.optional(),
    // 지금 예약할 수 있는 사양의 최대치. 예약되는 양이 상한보다 작아 free보다 클 수 있다.
    available: z.object({ cpus: amount, memMb: amount }),
  }),
  reserve: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), at, reservation: spec.extend({ id, attempt: id, expiresAt: at }) }),
    z.object({
      ok: z.literal(false), at, code: z.enum(["capacity", "limit", "not-ready", "retired", "conflict", "unsupported"]), reason: code,
      available: z.object({ cpus: amount, memMb: amount }).optional(),
      /** 여유가 모자라 보이지만 막을 근거는 아니다. 예약 없이 띄워도 된다. */
      soft: z.literal(true).optional(),
    }),
  ]),
  release: z.object({ ok: z.literal(true) }),
  adopt: z.object({ ok: z.boolean(), code, at, marked: z.literal(false).optional() }),
  start: z.object({ state: z.enum(["running", "refused", "unknown"]), code, reason: z.string().max(400).nullish() }),
  // gone은 «이 시도는 다시는 아무것도 쓰지 못한다»는 확답이다. 실행기는 시도를 영구 폐기로 적은 다음에 끝낸다.
  stop: z.object({ state: z.enum(["gone", "still", "unknown"]) }),
  observe: z.object({
    state: z.enum(["running", "gone", "unknown"]), at,
    /** 하네스가 살아 있나. 런처 셸만 남은 판이면 false다. */
    harness: z.boolean().optional(), dir: z.string().max(4096).nullish(), leaseUntil: at.nullish(),
    sealed: z.boolean().optional(), frozen: z.enum(["lease", "move"]).nullish(),
  }),
  // 턴이 끝난 상태에서 새 입력을 막고 잰 값이다. 턴 중이면 busy로 거절한다. 되돌리려면 resume을 부른다. peek이면 막지 않고 재기만 한다.
  prepareTransfer: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true), at, checkpointId: id, conversation: id, name: z.string().max(300).optional(),
      /** 이 대화의 기록을 끈 표식이 있는지 보았고, 없다. 볼 줄 모르는 옛 노드는 싣지 않는다. */
      marked: z.literal(false).optional(),
      /** 쉬느라 하네스를 꺼 둔 세션이다. 도는 것이 없어 멈춰 두지 않았다. */
      rest: z.boolean().optional(),
      transcript: z.object({ bytes: z.number().int().positive(), sha256: digest }),
      side: z.object({ digest, files: z.array(z.object({ name: sideName, size, sha256: digest })).max(5_000) }),
      runningJobs: size, unknownWrites: size, conflicted: z.boolean(),
    }),
    z.object({
      ok: z.literal(false), at, code: z.enum(["busy", "gone", "expired", "unmeasurable"]), reason: code,
      jobs: z.array(z.string().max(200)).max(20).optional(),
    }),
  ]),
  resume: z.object({ ok: z.boolean() }),
  read: z.object({ size, data: z.string().max(4_000_000) }),
  put: z.object({ size }),
  commit: z.object({ ok: z.boolean(), code, file: z.string().max(4096).optional() }),
  // 작업 폴더를 담거나 푸는 일. 오래 걸릴 수 있어 시작만 시키고 filesStatus로 묻는다. 같은 job은 한 번만 돈다.
  files: job, filesStatus: job,
} as const;
export type ExecOp = keyof typeof replies;
export type ExecReply<K extends ExecOp> = z.infer<(typeof replies)[K]>;
export type ExecCapabilities = ExecReply<"capabilities">;

/** 닿지 못했거나 답을 읽지 못했다. 요청이 적용됐는지는 모른다. */
export class ExecUnreachable extends Error {
  constructor(readonly op: string, cause: unknown) { super(`exec-unreachable:${op}`, { cause }); }
}

/** 자리 하나를 부르는 손. 전달은 자리마다 다르다: 중앙은 프로세스 안이나 브로커 중계, 노드는 노드 연결을 지난다. */
export type SeatCall = <K extends ExecOp>(op: K, args: Record<string, unknown>, timeoutMs?: number) => Promise<ExecReply<K>>;
export function seatCall(send: (op: ExecOp, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>): SeatCall {
  return async (op, args, timeoutMs) => {
    let raw: unknown;
    try { raw = await send(op, args, timeoutMs); } catch (e) { throw new ExecUnreachable(op, e); }
    const parsed = replies[op].safeParse(raw);
    if (!parsed.success) throw new ExecUnreachable(op, "invalid-reply:" + parsed.error.issues[0]?.path.join("."));
    return parsed.data as never;
  };
}
