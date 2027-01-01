// 대화 · 실행 코어의 흐름(#6667) — 받기 → 차례대로 띄우기 → 기다림 · 추가 지시 · 중단 → 끝 → 내보내기 → 복구.
//  규칙 셋을 지킨다:
//   ① 상태는 그 대화의 행을 잠근 트랜잭션 안에서만 바꾸고, 사건도 그 안에서 함께 적는다. 바깥(정책 · 실행기 · 메신저)은 잠금 밖에서 부른다.
//   ② 끝은 한 번이다. 중단을 받은 실행은 그 뒤에 온 완료를 답으로 내지 않는다.
//   ③ 받은 것 · 띄운 것 · 전한 것을 완료로 말하지 않는다. 멈춤도 실행기가 멈췄다고 할 때 말한다.
//  타이머(later)는 빠르게 하려는 것이고, 프로세스가 죽어도 sweep 이 같은 일을 이어 한다.
import { createHash, randomUUID } from "node:crypto";
import { itemsPool, type Db } from "../db/client.js";
import { logger } from "../log.js";
import {
  CONTRACT_VERSION, inboundError, KEY_MAX, runModeOf, sameAudience, workError,
  type ActorRef, type ApprovalAsk, type ApprovalChoice, type ApprovalPayload, type Audience, type ChoicePayload, type DeliveryTarget, type ExecutionAvailability, type InboundRequest, type MessengerPort,
  type OutboundEvent, type OutboundPayloads, type PolicyInput, type PolicyPort, type ProgressStage, type ReceiveResult, type RefusalCode, type Requester, type RuntimePort, type TextPayload,
  type WorkRequest, type WorkResult, type WorkTrigger,
} from "./contract.js";
import type { StuckOwner } from "../ai-accounts/choose.js";
import type { AgentAccounts } from "./account.js";
import { sameAccount } from "./account-plan.js";
import type { Stranded } from "./run-guard.js";
import { SegmentStartError, type Placement, type SegmentEnd, type SegmentExecutor, type SegmentOutcome } from "./executor.js";
import { closedPolicy, currentWorkspaceId } from "./ports.js";
import {
  approvalAnswerText, choiceAnswerError, choiceAnswerText, choiceAskError, clipContext, composePrompt, composeResume, deliveryBackoffMs, deliveryExpireMs, draftPieces, inId, isRetryable, joinAnswers,
  mayCarryTranscript, outId, outputOf, pastLines, startBackoffMs, trimAnswers, CHOICE_WAIT_MS, MAX_OPEN_PER_CONVERSATION, PER_DAY_OUTSIDE, PER_DAY_SIGNAL, PER_HOUR_MEMBER, PER_HOUR_OTHER, START_ATTEMPTS_MAX, type ChoiceAsk,
} from "./plan.js";
import * as st from "./store.js";
import { canRelay, relayInstructions, startRelay, type Peer, type RelayMode } from "./relay.js";
import type { ConversationRow, RunRow, SegmentRow, Tx } from "./store.js";

export interface RuntimeDeps {
  policy(): PolicyPort;
  messenger(system: string): MessengerPort | null;
  executor: SegmentExecutor;
  /** 그 에이전트에 지정된 계정과, 이 요청에 지금 쓸 수 있나(use = 실제로 로그인할 계정). requester 가 null 이면 준비 여부만. not = 이 실행에서 이미 막힌 계정. */
  account: AgentAccounts["judge"];
  /** 요청자가 아니어도 이 실행을 멈출 수 있는 사람인가(그 에이전트의 책임자 · 관리자). 잠금을 쥔 연결(db)로 읽는다. */
  isManager(db: Db, memberId: string, agentKey: string | null): Promise<boolean>;
  /** 볼 자리가 없는 일이 AI 계정 때문에 멈췄다 — 고칠 수 있는 사람에게 알린다(ai-accounts/stopped). 기다리지 않는다. */
  stopped?(x: { agentKey: string; title: string | null; asker: string | null; code: string; message: string; fix: string | null; expired: readonly StuckOwner[] }): void;
  /** 지금 워크스페이스 문맥을 이어 조금 뒤에 돈다. */
  later(fn: () => Promise<unknown>, ms: number, signal?: AbortSignal): void;
  now(): number;
  /** 다른 컴퓨터로 옮긴 실행의 자리(#6704 run-place). 없으면 모든 구간이 실행 환경의 설정대로 돈다. */
  places?: {
    /** 다음 구간을 띄울 자리. "hold" 면 옮기는 사이라 띄우지 않는다(옮기는 쪽이 띄운다). null 이면 설정대로. */
    next(c: Db, run: RunRow): Promise<Placement | "hold" | null>;
    /** 이 구간은 옮기는 쪽이 닫나 — 그 프로세스가 끝났다고 실행까지 끝내지 않는다. */
    leaving(seg: SegmentRow): Promise<boolean>;
    /** 구간의 컴퓨터가 끝내 붙지 않거나 답이 끊겼다. 저장해 둔 지점에서, 또는 아직 시작하지 않은 일을 처음부터 중앙이 하게 됐으면 true. */
    strand(x: Stranded): Promise<boolean>;
  };
}

/** 띄우기 한 번을 쥐는 시간 · 사건 하나를 내보내는 동안 쥐는 시간(초). */
const LAUNCH_LEASE_SEC = 90;
const DELIVER_LEASE_SEC = 90;
/** 남이 쥐고 있어 돌아섰을 때 다시 보는 간격 — 쥔 쪽이 꺼지며 차지를 일찍 놓을 수 있어, 끝나는 때까지 한 번에 기다리지 않는다. */
const LEASE_RECHECK_MS = 3_000;
/** 진행 문구는 이 간격보다 자주 바꾸지 않는다. */
const PROGRESS_GAP_MS = 8_000;
/** 부분 답을 내는 동안 정책 전체(멈춤 · 거둠)를 다시 보는 간격. 답을 볼 범위는 이것과 상관없이 낼 때마다 새로 읽는다. */
const DRAFT_POLICY_MS = 10_000;

const refused = (code: RefusalCode, message: string): ReceiveResult => ({ status: "refused", code, message });
const short = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 400);
const sameActor = (a: Pick<ActorRef, "system" | "externalId">, b: Pick<ActorRef, "system" | "externalId">): boolean => a.system === b.system && a.externalId === b.externalId;
export const kst = (ms: number): string => new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

/** 추가 지시는 본인의 진행 중인 실행에만 붙인다. 중단 중이거나 담당이 바뀌면 신원과 권한을 새로 확인한다. */
export function followupStartsRun(
  run: Pick<RunRow, "ended_at" | "cancel_requested_at" | "requester_key" | "asked_agent"> & { agent: { key: string | null } | null },
  actor: ActorRef, assignedAgent?: string,
): boolean {
  return !!run.ended_at || !!run.cancel_requested_at || run.requester_key !== st.actorKey(actor)
    || (!!assignedAgent && assignedAgent !== (run.agent?.key ?? run.asked_agent));
}

/** 이 실행에서 이미 막힌 계정 — 다시 고르지 않는다. */
const spentSeats = (segments: readonly SegmentRow[]): string[] => segments.flatMap((s) => (s.outcome?.status === "failed" && s.outcome.seat ? [s.outcome.seat] : []));
/** 구독이 막혀 도구 하나 쓰지 않고 끝났거나, 저장된 것 없이 컴퓨터가 끊긴 구간 — 없던 것으로 친다. */
const untouched = (s: SegmentRow): boolean => (s.outcome?.status === "failed" && !!s.outcome.seat && s.outcome.touched === false) || (s.outcome?.status === "moved" && !s.outcome.touched);
const NOT_READY = "아직 준비 중이에요. 잠시 뒤 다시 보내 주세요.";
/** 답할 메신저의 자리가 없는 일(정기 업무 · 깨우기)이 도는 자리 — 사건은 실행 기록에만 남는다(live 가 받아 주는 쪽을 꽂는다). */
export const LIVELY = "lively";
export const WORK_INSTALLATION = "lively-work";
/** 일마다 제 대화다 — 번호가 길면 줄여 적되, 앞이 같은 두 번호가 한 대화로 합쳐지지 않게 한다. */
const workKey = (agentKey: string, eventId: string): string => { const k = `work:${agentKey}:${eventId}`; return k.length <= KEY_MAX ? k : `work:${agentKey}:${createHash("sha256").update(eventId).digest("hex")}`; };
export const workAudience = (agentKey: string): Audience => ({ scope: "group", placeKey: `lively:work:${agentKey}`.slice(0, KEY_MAX), memberId: null, hasExternal: false });
/** 되물을 자리가 없는 일인가 — 답할 대화가 없거나, 답을 부르는 쪽이 직접 전한다(WorkRequest.handed). */
const unplaced = (run: Pick<RunRow, "work" | "audience">): boolean => !!run.work && (!!run.work.handed || run.audience.placeKey.startsWith("lively:work:"));
const STOPPED = "멈췄어요.";

export async function overAsked(c: Db, who: ActorRef, installationId: string): Promise<string | null> {
  const cap = who.standing === "member" ? PER_HOUR_MEMBER : PER_HOUR_OTHER;
  if ((await st.newRunsLastHour(c, st.actorKey(who))) >= cap) return `한 시간에 ${cap}번까지 맡길 수 있어요. 잠시 뒤 다시 보내 주세요.`;
  const outside = who.kind === "person" && (who.standing === "external" || who.standing === "unknown");
  return outside && (await st.outsideLastDay(c, installationId)) >= PER_DAY_OUTSIDE ? "오늘은 더 받을 수 없어요. 내일 다시 보내 주세요." : null;
}

export function workBriefFor(req:WorkRequest,audience:Audience) {
  const {requester,agentKey,routine}=req,trigger=requester.trigger as WorkTrigger;
  return { agentKey, routine, trigger,
    request:{requester,audience,eventId:req.eventId,...(req.scheduleClaim ? {scheduleClaim:req.scheduleClaim} : {})},
    wokenBy:trigger==="manual" ? requester.actor.memberId : null,asked: !!req.text.trim(),
    ...(requester.signalId ? {signalId:requester.signalId} : {}) };
}

export async function workLimit(db:Db,req:WorkRequest,installationId:string) {
  const {requester,agentKey}=req, trigger=requester.trigger;
  return trigger === "manual" && requester.actor.kind === "person" ? overAsked(db,requester.actor,installationId)
    : trigger === "event" && (await st.signalsLastDay(db,agentKey)) >= PER_DAY_SIGNAL ?
      `이 에이전트가 오늘 신호로 깨어난 횟수가 상한(${PER_DAY_SIGNAL}번)에 닿았어요. 내일 다시 받아요.` : null;
}

export interface Runtime extends RuntimePort {
  /** 라이블리 안에서 사람이 멈춘다 — 그 대화로 들어온 중단과 같은 길을 탄다(맡긴 사람 · 책임자만). memberId 는 서버가 확인한 사람이다. */
  cancelFor(runId: string, memberId: string): Promise<ReceiveResult>;
  /** 부르는 쪽이 멈출 수 있는 사람인지 이미 본 일(앱 AI 실행의 취소)을 맡긴 쪽의 이름으로 멈춘다. */
  stopWork(runId: string): Promise<ReceiveResult>;
  /** 이 대화에서 다음 실행을 띄운다(도는 것이 있으면 아무것도 하지 않는다). */
  startNext(conversationId: number): Promise<void>;
  /** 못 보낸 사건을 차례대로 내보낸다. 보낸 수. */
  flush(conversationId: number): Promise<number>;
  /**
   * 이 프로세스가 곧 꺼진다 — 하던 일을 마치고 차지를 놓을 때까지 기다린다(최대 ms). 반이 지나면 새 차지(띄우기 · 보내기)를 잡지 않는다.
   *  차지를 쥔 채 사라지면 다른 게이트웨이가 그것이 끝날 때까지 이 대화의 답을 내지 못한다(실측 2026-12-21 — 롤과 겹친 답이 40초 늦었다).
   */
  close(ms: number): Promise<void>;
  /** 실행기가 «그 작업이 끝났다» 고 알린다. 몇 번 불러도 같다. */
  segmentEnded(ref: string): Promise<void>;
  /** 도는 구간의 박동 — 읽은 말을 적고, 더 넣을 말을 돌려준다(take 가 false 면 적기만). doing 은 사람에게 보여도 되는 문구다. */
  segmentTick(ref: string, t: { doing?: string | null; read?: readonly number[]; take?: boolean; draft?: readonly string[] }): Promise<{ inputs: Array<{ id: number; text: string }> }>;
  /**
   * 옮긴 실행을 새 자리에서 잇는다(#6704) — 앞 구간(from)을 닫고 그 자리에서 새 구간을 띄운다. 같은 시도로 몇 번 불러도 하나만 띄운다.
   *  read 는 이어 갈 기록에 이미 든 말이다. 그 밖에 앞 구간이 받아 간 말은 새 구간이 다시 받는다.
   */
  carry(runId: number, o: { from: number; outcome: Extract<SegmentOutcome, { status: "moved" }>; read: readonly number[]; at: Placement; /** 맡긴 사람에게 보일 진행 글 */ text: string; /** 대화를 잠근 다음 묻는다. 그 사이 접힌 이동이면 띄우지 않는다. */ still?: (c: Tx) => Promise<boolean> }): Promise<void>;
  /** 도는 에이전트가 사람에게 묻는다. */
  relay(runId: string, mode: RelayMode, key?: string): Promise<{ agents: Peer[] } | { relayed: true; note: string }>;
  askChoice(runId: string, ask: ChoiceAsk): Promise<{ waitId: string }>;
  askApproval(runId: string, ask: ApprovalAsk): Promise<{ waitId: string }>;
  /** 승인이 메신저 밖(웹 화면)에서 판정됐다. 기다리던 실행을 잇는다. 기다리는 것이 없으면 아무것도 하지 않는다. */
  approvalDecided(approvalId: string, outcome: ApprovalChoice | "expired"): Promise<void>;
  sweep(): Promise<void>;
}

/** 에이전트가 고쳐서 다시 할 수 있는 거절(도구 오류로 돌려준다). */
export class AskError extends Error {}

export function createRuntime(d: RuntimeDeps): Runtime {
  const progressAt = new Map<number, { text: string; at: number }>();
  const policyOk = new Map<number, { segment: number; at: number; ok: boolean }>();

  /** 하고 있거나 곧 할 일의 수. 꺼질 때 이것이 빌 때까지 기다린다(close). */
  let doing = 0, closeAt: number | null = null;
  const closed = (): boolean => closeAt !== null && d.now() >= closeAt;
  const during = async <T>(fn: () => Promise<T>): Promise<T> => { doing++; try { return await fn(); } finally { doing--; } };
  const soon = (fn: () => Promise<unknown>): void => { doing++; d.later(async () => { try { await fn(); } finally { doing--; } }, 0); };
  const after = (ms: number, fn: () => Promise<unknown>): void => d.later(() => during(fn), ms);
  /** 남이 차지를 쥐고 있어 돌아선 일 — 조금 뒤 다시 본다. 쥔 쪽이 꺼졌으면 잇고, 끝냈으면 할 일이 없어 그친다. 정비는 요청이 와야 돌아 그것만 믿지 않는다. 같은 일은 하나만 건다. */
  const rechecks = new Set<string>();
  const again = (what: string, fn: () => Promise<unknown>): void => {
    const key = `${currentWorkspaceId()} ${what}`;
    if (rechecks.has(key)) return;
    rechecks.add(key);
    after(LEASE_RECHECK_MS, () => { rechecks.delete(key); return fn(); });
  };

  const push = (conversationId: number): void => {
    soon(() => startNext(conversationId));
    soon(() => flush(conversationId));
  };
  const policyInput = (run: RunRow, launching = false): PolicyInput => ({
    workspaceId: currentWorkspaceId(), conversationId: outId("c", run.conversation_id), runId: outId("r", run.id), requester: run.requester,
    agentKey: run.asked_agent ?? run.agent?.key ?? null, audience: run.audience, mode: run.mode,
    dutyId: run.work?.routine ?? null, eventId: run.source_event,
    ...(run.work?.delivery ? {delivery:run.work.delivery} : {}),
    ...(run.account ? {boundHarness:run.account.provider==="openai" ? "codex" as const : "claude" as const} : {}),
    input:{ prompt:run.prompt, attachments:run.attachments, ...(run.work?.taskId ? {taskId:run.work.taskId} : {}) },
    // 이미 마친 일의 답은 지금의 공개 범위를 따르고, 새 구간은 접수한 업무와도 일치해야 한다.
    ...(launching && (run.requester.trigger === "schedule" || run.work?.dutyRevision) ? { dutyRevision: run.work?.dutyRevision ?? null } : {}),
  });

  // ── 받기 ────────────────────────────────────────────────────────────────────────────────
  interface Handled { result: ReceiveResult; runId: number | null; stop?: number[] }

  async function receive(req: InboundRequest): Promise<ReceiveResult> {
    const bad = inboundError(req);
    if (bad) return refused("bad_input", bad);
    if (req.workspaceId !== currentWorkspaceId()) return refused("wrong_workspace", "다른 워크스페이스의 요청입니다");
    if (d.policy() === closedPolicy) return refused("policy_unavailable", NOT_READY);
    try {
      if (req.kind === "approval") return await receiveApproval(req);
      const done = await st.withTx(async (c) => {
        const inbound = await st.claimInbound(c, req);
        if (inbound === null) return null;
        const conv = await st.openConversation(c, { ...req, system: req.actorRef.system });
        const h = await handle(c, conv, req);
        await st.finishInbound(c, inbound, conv.id, h.runId, h.result);
        return { conv, h };
      });
      if (!done) return await duplicateOf(req);
      for (const runId of done.h.stop ?? []) soon(() => stopSegments(runId));
      push(done.conv.id);
      return done.h.result;
    } catch (e) {
      if (st.notMigrated(e)) return refused("off", NOT_READY);
      throw e;
    }
  }
  async function duplicateOf(req: { installationId: string; eventId: string }): Promise<ReceiveResult> {
    const p = await st.priorInbound(itemsPool, req);
    return { status: "duplicate", conversationId: p?.conversationId == null ? null : outId("c", p.conversationId), runId: p?.runId == null ? null : outId("r", p.runId) };
  }

  /** 계정 때문에 멈춘 일을 알린다 — 정해 둔 때나 신호로 돌고 답할 자리도 없는 것만. 대화 · 화면에서 시킨 일은 그 자리에서 까닭을 말한다. */
  function tellStop(r: Requester, placed: boolean, x: { agentKey: string | null; title: string | null; stop: { code: string; message: string; fix?: ExecutionAvailability["fix"] }; expired?: StuckOwner[] | undefined }): void {
    if (placed || !x.agentKey || (r.trigger !== "schedule" && r.trigger !== "event")) return;
    d.stopped?.({ agentKey: x.agentKey, title: x.title, asker: r.asker ?? null, code: x.stop.code, message: x.stop.message, fix: x.stop.fix?.text ?? null, expired: x.expired ?? [] });
  }
  /**
   * 정기 업무 · 깨우기 · 신호 · 앱의 부탁 — 할 일을 신원 모듈에서 받아 실행 하나를 만든다. 그 뒤의 길은 대화의 말과 같다.
   *  지금 돌릴 수 없는 것(멈춘 에이전트 · 없는 업무 · 쓸 수 없는 계정)은 실행으로 남기지 않고 까닭을 돌려준다. 정기 업무라면 다음 차례에 다시 본다.
   */
  async function startWork(req: WorkRequest): Promise<WorkResult> {
    const bad = workError(req);
    if (bad) return refused("bad_input", bad);
    if (req.workspaceId !== currentWorkspaceId()) return refused("wrong_workspace", "다른 워크스페이스의 요청입니다");
    if (d.policy() === closedPolicy) return refused("policy_unavailable", NOT_READY);
    const { requester, agentKey, routine } = req;
    const at = req.reply ?? { system: LIVELY, installationId: WORK_INSTALLATION, conversationKey: workKey(agentKey, req.eventId), audience: req.handed?.audience ?? workAudience(agentKey) };
    const b = await d.policy().workBrief(workBriefFor(req,at.audience));
    if (!b.ok) return refused(b.code, b.message);
    if (!req.reply && !req.handed && b.brief.delivery?.groupKey) at.conversationKey=b.brief.delivery.groupKey;
    const { availability: can, expired } = await d.account({ agentKey, requester, target: b.target });
    if (!can.available) tellStop(requester, !!(req.reply || req.handed), { agentKey, title: b.brief.title, stop: can, expired });
    if (!can.available) return { status: "refused", code: "account_unavailable",
      message: [can.message, can.fix?.text].filter(Boolean).join(" "),
      ...(requester.personalLiv ? { accountIssue: can.code } : {}) };
    const from = { installationId: at.installationId, eventId: req.eventId };
    const signalClosed = Symbol("signalClosed");
    try {
      const done = await st.withTx(async (c) => {
        const inbound = await st.claimInbound(c, { ...from, kind: "work" });
        if (inbound === null) return null;
        const busy = routine === null ? null : await st.openWork(c, agentKey, routine);
        if (busy !== null) { await st.forgetInbound(inbound, c); return { busy }; }
        const over = await workLimit(c,req,at.installationId);
        if (over) { await st.forgetInbound(inbound, c); return { over }; }
        const conv = await st.openConversation(c, { ...at, kind: "work" });
        //  이 스레드에 부르지 않고 이어 쓴 글도 이 에이전트가 받는다. 이미 다른 에이전트와 나누던 대화면 그대로 둔다 — 이 일만 이 에이전트가 하고, 대화의 상대는 바뀌지 않는다.
        if (req.reply && !conv.agent_key) await st.pinAgent(c, conv.id, agentKey);
        const open = await st.openRuns(c, conv.id);
        if (open.length >= MAX_OPEN_PER_CONVERSATION) { await st.forgetInbound(inbound, c); return { full: open.length }; }
        const run = await st.insertRun(c, {
          conversationId: conv.id, sourceEvent: req.eventId, requester, mode: req.reply || req.handed ? runModeOf(requester, at.audience) : "autonomous", audience: at.audience, askedAgent: agentKey, prompt: req.text,
          attachments: req.attachments ?? [], context: req.context ?? [], work: { agentKey, routine, ...(b.brief.delivery ? {delivery:b.brief.delivery} : {}), ...(b.brief.taskId ? {taskId:b.brief.taskId} : {}), ...(b.dutyRevision ? { dutyRevision: b.dutyRevision } : {}), title: b.brief.title, text: b.brief.text, timeoutMin: b.brief.timeoutMin, feedbackIds: b.brief.feedbackIds, ...(req.handed ? { handed: req.handed.how.trim() } : {}) },
        });
        if (requester.signalId !== undefined && (requester.signalId !== req.eventId ||
            !await st.acceptSignal(c, requester.signalId, agentKey, routine, outId("r",run.id)))) throw signalClosed;
        const ahead = open.filter((r) => r.state !== "waiting").length;
        await st.emit(c, run, "accepted", { ahead, agent: null, sourceEventId: req.eventId, requester: requester.actor });
        const result: ReceiveResult = { status: "accepted", conversationId: outId("c", conv.id), runId: outId("r", run.id), ahead };
        await st.finishInbound(c, inbound, conv.id, run.id, result);
        return { result, conv: conv.id, run: run.id };
      });
      if (!done) return await duplicateOf(from);
      if ("busy" in done) return { status: "busy", runId: outId("r", done.busy!) };
      if ("over" in done) return refused("limit", done.over!);
      if ("full" in done) return refused("limit", `이 대화에 아직 끝나지 않은 일이 ${done.full}개 있어요. 끝난 뒤 다시 보내 주세요.`);
      push(done.conv);
      return done.result;
    } catch (e) {
      if (e === signalClosed) return refused("not_allowed", "중지되었거나 처리 시간이 지난 호출입니다.");
      //  배포 중 — 새 칸이 아직 없다. 꺼져 있는 것("off")과 가른다: 곧 되므로 부르는 쪽이 같은 번호로 다시 부른다.
      if (st.notMigrated(e)) return refused("policy_unavailable", NOT_READY);
      throw e;
    }
  }

  async function handle(c: Tx, conv: ConversationRow, req: Exclude<InboundRequest, { kind: "approval" }>): Promise<Handled> {
    if (req.kind === "message") return newRun(c, conv, req, req.payload);
    if (req.kind === "followup") return followup(c, conv, req);
    if (req.kind === "choice") return choice(c, conv, req);
    return cancel(c, conv, req);
  }

  /** 이 사람이 더 맡길 수 없으면 그 까닭 — 한 사람의 한 시간 몫, 구성원이 아닌 사람들의 하루 몫(그 연결 전체). */
  async function newRun(c: Tx, conv: ConversationRow, req: InboundRequest, p: TextPayload): Promise<Handled> {
    const open = await st.openRuns(c, conv.id);
    if (open.length >= MAX_OPEN_PER_CONVERSATION) return { runId: null, result: refused("limit", `이 대화에 아직 끝나지 않은 일이 ${open.length}개 있어요. 끝난 뒤 다시 보내 주세요.`) };
    const over = await overAsked(c, req.actorRef, conv.installation_id);
    if (over) return { runId: null, result: refused("limit", over) };
    const requester: Requester = { actor: req.actorRef, trigger: "message", createdBy: null, appId: null };
    const asked = p.assignedAgent || p.agentKey?.trim() || conv.agent_key;
    if (!p.assignedAgent && p.agentKey?.trim()) await st.pinAgent(c, conv.id, p.agentKey.trim());
    const run = await st.insertRun(c, {
      conversationId: conv.id, sourceEvent: req.eventId, requester, mode: runModeOf(requester, req.audience), audience: req.audience, askedAgent: asked, prompt: p.text,
      attachments: p.attachments ?? [], context: p.context ?? [],
    });
    const ahead = open.filter((r) => r.state !== "waiting").length;
    await st.emit(c, run, "accepted", { ahead, agent: null, sourceEventId: req.eventId, requester: req.actorRef });
    return { runId: run.id, result: { status: "accepted", conversationId: outId("c", conv.id), runId: outId("r", run.id), ahead } };
  }

  /** 가리킨 실행(없으면 이 대화에서 지금 도는 · 기다리는 · 줄 선 것 가운데 먼저 생긴 것). 다른 대화의 번호면 null. */
  async function target(c: Tx, conv: ConversationRow, targetRunId: string | null | undefined): Promise<RunRow | null> {
    if (!targetRunId) return (await st.openRuns(c, conv.id))[0] ?? null;
    const id = inId("r", targetRunId);
    const run = id === null ? null : await st.getRun(c, id);
    return run && run.conversation_id === conv.id ? run : null;
  }

  async function followup(c: Tx, conv: ConversationRow, req: Extract<InboundRequest, { kind: "followup" }>): Promise<Handled> {
    const run = await target(c, conv, req.targetRunId);
    if (!run || followupStartsRun(run, req.actorRef, req.payload.assignedAgent)) return newRun(c, conv, req, req.payload);
    const ids = { conversationId: outId("c", conv.id), runId: outId("r", run.id) };
    //  버튼 대신 말로 답했다 — 보기에 맞는지 따지지 않고 그 말을 그대로 전한다. 승인은 말로 대신하지 못한다(누가 무엇을 허용했는지 남아야 한다).
    const w = run.state === "waiting" && req.payload.text.trim() ? await st.openWait(c, run.id) : null;
    if (w?.kind === "choice" && w.state === "open") return recordChoice(c, conv, run, w, { waitId: outId("w", w.id), optionIds: [], text: withFiles(req.payload) }, req.actorRef);
    const busy = run.state === "running" || run.state === "starting";
    if (busy && !d.executor.can.liveInput) {
      const next = await newRun(c, conv, req, { ...req.payload, assignedAgent: req.payload.assignedAgent ?? (run.asked_agent ? run.agent?.key ?? run.asked_agent : undefined) });
      return next.result.status === "accepted" ? { ...next, result: { status: "delivered", conversationId: ids.conversationId, runId: next.result.runId, how: "next" } } : next;
    }
    await st.addInput(c, run.id, "followup", withFiles(req.payload), req.payload.attachments ?? []);
    return { runId: run.id, result: { status: "delivered", ...ids, how: "live" } };
  }

  /** 답 · 버튼이 가리키는 기다림. 다른 대화 · 다른 실행의 것이면 null. */
  async function waitFor(c: Tx, conv: ConversationRow, waitId: string, targetRunId: string | null | undefined): Promise<{ w: st.WaitRow; run: RunRow } | null> {
    const id = inId("w", waitId);
    const w = id === null ? null : await st.getWait(c, id);
    const run = w ? await st.getRun(c, w.run_id) : null;
    if (!w || !run || run.conversation_id !== conv.id) return null;
    return targetRunId && targetRunId !== outId("r", run.id) ? null : { w, run };
  }
  const staleOf = (conv: ConversationRow, run: RunRow | null, message: string): Handled =>
    ({ runId: run?.id ?? null, result: { status: "stale", conversationId: outId("c", conv.id), runId: run ? outId("r", run.id) : null, message } });
  const lapsed = (w: st.WaitRow, run: RunRow): boolean => !!run.ended_at || !!run.cancel_requested_at || w.state !== "open" || new Date(w.answer_by).getTime() <= d.now();

  async function choice(c: Tx, conv: ConversationRow, req: Extract<InboundRequest, { kind: "choice" }>): Promise<Handled> {
    const f = await waitFor(c, conv, req.payload.waitId, req.targetRunId);
    if (!f || f.w.kind !== "choice") return { runId: null, result: refused("no_such_run", "이 대화의 질문이 아니에요") };
    if (lapsed(f.w, f.run)) return staleOf(conv, f.run, "이미 지난 질문이에요");
    return answerChoice(c, conv, f.run, f.w, req.payload, req.actorRef);
  }
  async function answerChoice(c: Tx, conv: ConversationRow, run: RunRow, w: st.WaitRow, p: ChoicePayload, who: ActorRef): Promise<Handled> {
    if (!sameActor(run.requester.actor, who)) return { runId: run.id, result: refused("not_allowed", "이 질문은 일을 맡긴 사람이 답할 수 있어요") };
    const bad = choiceAnswerError(w.ask as unknown as ChoiceAsk, p);
    return bad ? { runId: run.id, result: refused("bad_input", bad) } : recordChoice(c, conv, run, w, p, who);
  }
  async function recordChoice(c: Tx, conv: ConversationRow, run: RunRow, w: st.WaitRow, p: ChoicePayload, who: ActorRef): Promise<Handled> {
    await st.setWait(c, w.id, ["open"], "answered", { by: st.actorKey(who), value: { optionIds: p.optionIds, text: p.text ?? null } });
    await resumeWith(c, run, "choice", choiceAnswerText(w.ask as unknown as ChoiceAsk, p));
    return { runId: run.id, result: { status: "recorded", conversationId: outId("c", conv.id), runId: outId("r", run.id) } };
  }
  /** 답을 실행에 넣는다 — 기다리던 실행이면 이어 갈 차례에 세우고, 아직 도는 중이면 도는 실행이 읽는다. */
  async function resumeWith(c: Tx, run: RunRow, kind: "choice" | "approval", text: string): Promise<void> {
    await st.addInput(c, run.id, kind, text);
    if (run.state !== "waiting") return;
    await st.setRunState(c, run.id, "resuming");
    await st.emit(c, run, "progress", { stage: "resuming", text: "이어서 하고 있어요" });
  }

  /** 라이블리 안에서 누른 중단 — 그 대화로 들어온 중단과 같은 길을 탄다. who = 누구의 이름으로. */
  async function cancelHere(runId: string, who: (run: RunRow) => ActorRef): Promise<ReceiveResult> {
    const id = inId("r", runId), run = id === null ? null : await st.getRun(itemsPool, id), conv = run && (await st.getConversation(run.conversation_id));
    if (!run || !conv) return refused("no_such_run", "그 번호의 일이 없어요");
    return receive({
      v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), installationId: conv.installation_id, conversationKey: conv.conversation_key, eventId: `lively:${randomUUID()}`, audience: conv.audience,
      actorRef: who(run), kind: "cancel", payload: {}, targetRunId: runId,
    });
  }
  async function cancel(c: Tx, conv: ConversationRow, req: Extract<InboundRequest, { kind: "cancel" }>): Promise<Handled> {
    const runs = req.targetRunId ? [await target(c, conv, req.targetRunId)].filter((r): r is RunRow => !!r) : await st.openRuns(c, conv.id);
    if (req.targetRunId && !runs.length) return { runId: null, result: refused("no_such_run", "이 대화의 일이 아니에요") };
    const open = runs.filter((r) => !r.ended_at);
    if (!open.length) return staleOf(conv, runs[0] ?? null, "이미 끝난 일이에요");
    const stop: number[] = [];
    let hit: RunRow | null = null;
    for (const run of open) {
      const m = req.actorRef, asked = run.requester.actor;
      //  본인으로 증명된 같은 구성원이면 다른 자리(라이블리의 실행 목록)에서 눌러도 맡긴 사람이다.
      const mine = run.requester_key === st.actorKey(m) || (m.assurance === "proven" && asked.assurance === "proven" && !!m.memberId && m.memberId === asked.memberId);
      const manager = !mine && m.assurance === "proven" && !!m.memberId && (await d.isManager(c, m.memberId, run.agent?.key ?? run.asked_agent));
      if (!mine && !manager) continue;
      hit ??= run;
      await stopRun(c, run, mine ? "requester" : "manager", stop);
    }
    if (!hit) return { runId: open[0]!.id, result: refused("not_requester", "일을 맡긴 사람이나 책임자가 멈출 수 있어요") };
    return { runId: hit.id, stop, result: { status: "recorded", conversationId: outId("c", conv.id), runId: outId("r", hit.id) } };
  }
  async function stopRun(c: Tx, run: RunRow, by: OutboundPayloads["cancelled"]["by"], stop: number[]): Promise<void> {
    const first = !run.cancel_requested_at;
    if (run.relay?.child && run.state === "waiting") {
      const child = await st.getRun(c, run.relay.child);
      if (child?.relay?.returnTo === run.id && !child.ended_at && child.conversation_id === run.conversation_id) {
        await st.requestCancel(c, run.id, by);
        await stopRun(c, child, by, stop);
      }
    }
    await st.requestCancel(c, run.id, by);
    //  프로세스가 없는 실행은 멈출 것이 없다 — 곧바로 끝이다. 도는 실행은 실행기가 멈췄다고 할 때 끝난다.
    if (run.state === "running" || run.state === "starting") {
      if (first) await st.emit(c, run, "progress", { stage: "cancelling", text: "멈추는 중이에요" });
      stop.push(run.id);
    } else await st.endRun(c, run, "cancelled", { by, message: STOPPED });
  }
  /** 토큰부터 끊는다 — 프로세스가 멎기 전에도 더는 도구를 부르지 못하게. */
  async function stopSegments(runId: number): Promise<void> {
    await d.policy().closeRun(outId("r", runId), "cancelled").catch((e) => logger.warn({ run: runId, err: short(e) }, "[agent-runtime] 중단한 실행의 토큰을 끊지 못했다 — 끝날 때 다시 끊는다"));
    for (const s of await st.segmentsOf(itemsPool, runId)) if (s.state === "running" && s.exec_ref) {
      await d.executor.cancel(s.exec_ref, STOPPED);
      if (d.places) await segmentEnded(s.exec_ref);   // 옮기는 사이라 작업이 이미 끝나 있으면 끝났다는 알림이 다시 오지 않는다
    }
  }

  /** 승인 — 판정은 신원 모듈의 일이라 잠금 밖에서 묻는다. 묻는 동안 그 항목은 deciding 이다. */
  async function receiveApproval(req: Extract<InboundRequest, { kind: "approval" }>): Promise<ReceiveResult> {
    const p: ApprovalPayload = req.payload;
    const begun = await st.withTx(async (c) => {
      const inbound = await st.claimInbound(c, req);
      if (inbound === null) return null;
      const conv = await st.openConversation(c, { ...req, system: req.actorRef.system });
      const f = await waitFor(c, conv, p.waitId, req.targetRunId);
      let h: Handled | null = null;
      if (!f || f.w.kind !== "approval" || f.w.approval_id !== p.approvalId) h = { runId: null, result: refused("no_such_run", "이 대화의 승인 요청이 아니에요") };
      else if (lapsed(f.w, f.run)) h = staleOf(conv, f.run, "이미 지난 승인 요청이에요");
      if (h) { await st.finishInbound(c, inbound, conv.id, h.runId, h.result); return { h, conv }; }
      await st.setWait(c, f!.w.id, ["open"], "deciding");
      return { inbound, conv, wait: f!.w, run: f!.run };
    });
    if (!begun) return duplicateOf(req);
    if ("h" in begun) return begun.h!.result;
    const { inbound, conv, wait, run } = begun as { inbound: number; conv: ConversationRow; wait: st.WaitRow; run: RunRow };
    let verdict;
    try { verdict = await d.policy().decide(p.approvalId, req.actorRef, p.choice); }
    catch (e) {
      logger.warn({ run: run.id, err: short(e) }, "[agent-runtime] 승인을 판정하지 못했다 — 다시 누를 수 있게 되돌린다");
      await st.setWait(itemsPool, wait.id, ["deciding"], "open");
      await st.forgetInbound(inbound);
      return refused("policy_unavailable", "지금 처리하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    }
    const result = await st.withTx(async (c): Promise<ReceiveResult> => {
      await st.lockConversation(c, conv.id);
      const ids = { conversationId: outId("c", conv.id), runId: outId("r", run.id) };
      const end = async (r: ReceiveResult): Promise<ReceiveResult> => { await st.finishInbound(c, inbound, conv.id, run.id, r); return r; };
      if (verdict.status === "not_allowed") { await st.setWait(c, wait.id, ["deciding"], "open"); return end(refused("not_allowed", verdict.message)); }
      const outcome: ApprovalChoice | "already" | "expired" = verdict.status === "granted" ? verdict.choice : verdict.status === "denied" ? "deny" : verdict.status;
      const now = await st.getRun(c, run.id);
      if (!(await st.setWait(c, wait.id, ["deciding"], outcome === "expired" ? "expired" : "answered", { by: st.actorKey(req.actorRef), value: { choice: outcome } })) || !now || now.ended_at || now.cancel_requested_at) {
        return end({ status: "stale", ...ids, message: "이미 지난 승인 요청이에요" });
      }
      if (outcome === "expired") {
        await resumeWith(c, now, "approval", approvalAnswerText(String(wait.ask.title ?? ""), "deny", wait.ask.confirm === true));
        return end({ status: "stale", ...ids, message: verdict.status === "expired" ? verdict.message : "기한이 지났어요" });
      }
      if (outcome !== "deny" && outcome !== "already") await st.countApproval(c, run.id);
      await resumeWith(c, now, "approval", approvalAnswerText(String(wait.ask.title ?? ""), outcome, wait.ask.confirm === true));
      return end({ status: "recorded", ...ids });
    });
    push(conv.id);
    return result;
  }

  // ── 띄우기 ──────────────────────────────────────────────────────────────────────────────
  async function startNext(conversationId: number): Promise<void> {
    if (closed()) return;
    const seg = await st.withTx(async (c) => {
      if (!(await st.lockConversation(c, conversationId))) return null;
      const open = await st.openRuns(c, conversationId);
      if (open.some((r) => r.state === "starting" || r.state === "running")) return null;
      //  답을 받아 이어 갈 실행이 새 일보다 먼저다.
      const run = open.find((r) => r.state === "resuming") ?? open.find((r) => r.state === "queued");
      if (!run) return null;
      const at = (await d.places?.next(c, run)) ?? null;
      if (at === "hold") return null;
      const s = await st.insertSegment(c, run.id, run.state === "queued" ? "start" : "continue", d.executor.name, LAUNCH_LEASE_SEC, at);
      await st.setRunState(c, run.id, "starting");
      if (run.state === "queued") await st.emit(c, run, "progress", { stage: "starting", text: "시작하고 있어요" });
      return s;
    });
    if (!seg) return;
    soon(() => flush(conversationId));
    await launch(seg);
  }
  const carry: Runtime["carry"] = async (runId, o) => {
    const known = await st.getRun(itemsPool, runId);
    if (!known) return;
    const put = await st.withTx(async (c) => {
      await st.lockConversation(c, known.conversation_id);
      const run = await st.getRun(c, runId), open = (await st.segmentsOf(c, runId)).find((s) => s.state !== "ended");
      if (!run || run.ended_at || run.cancel_requested_at || (o.at.attempt ? open?.moved?.attempt === o.at.attempt : open?.id !== o.from)) return null;
      if (o.still && !(await o.still(c))) return null;
      if (open?.id === o.from) {
        await st.endSegment(c, open.id, o.outcome);
        await st.unreadInputs(c, runId, open.id, o.read);
        if (o.outcome.answers?.length) await st.holdAnswer(c, runId, joinAnswers([run.held_text ?? "", ...o.outcome.answers]));
      } else if (open) await st.dropSegment(c, runId, open.id);   // 붙지 않는 컴퓨터에서 띄우려던 구간이다
      const s = await st.insertSegment(c, runId, "move", d.executor.name, LAUNCH_LEASE_SEC, o.at);
      await st.setRunState(c, runId, "starting");
      await st.emit(c, run, "progress", { stage: "resuming", text: o.text });
      return { s, late: open && !open.exec_ref ? open : null };
    });
    if (!put) return;
    if (put.late) await d.executor.abandon(segmentKey(put.late));   // 번호를 받지 못한 채 줄에 남은 작업이 있을 수 있다
    soon(() => flush(known.conversation_id));
    await launch(put.s);
  };

  async function launch(seg: SegmentRow): Promise<void> {
    try { await tryLaunch(seg); }
    catch (e) {
      //  정책 · DB · 실행기가 잠깐 막힌 것 — 더 넓은 권한으로 다시 묻지 않고, 같은 물음을 간격을 두고 다시 한다.
      const err = e instanceof SegmentStartError ? e : new SegmentStartError(short(e), true);
      if (err.retry && seg.attempts < (err.attempts ?? START_ATTEMPTS_MAX)) {
        const wait = startBackoffMs(seg.attempts);
        logger.warn({ segment: seg.id, run: seg.run_id, attempt: seg.attempts, err: err.message }, "[agent-runtime] 띄우지 못했다 — 잠시 뒤 다시 한다");
        await st.postponeSegment(seg.id, wait);
        after(wait + 50, () => relaunch(seg.id));
        return;
      }
      if (err.code === "executor_off" && await stranded(seg)) return;
      logger.warn({ segment: seg.id, run: seg.run_id, attempt: seg.attempts, err: err.message }, "[agent-runtime] 띄우지 못해 끝낸다");
      await settle(seg.id, { status: "failed", code: err.code, message: err.retry && err.code !== "executor_off" ? "지금은 시작하지 못했어요. 잠시 뒤 다시 보내 주세요." : err.message, ...(err.seat ? { seat: err.seat, touched: false } : {}) });
    }
  }
  /** 그 컴퓨터가 끝내 붙지 않거나 답이 끊겼다 — 앞 지점까지 저장해 두었거나 아직 시작하지 않았으면 중앙에서 한다(#6704). */
  async function stranded(seg: SegmentRow): Promise<boolean> {
    const run = d.places ? await st.getRun(itemsPool, seg.run_id) : null;
    if (!run || run.ended_at || run.cancel_requested_at) return false;
    try {
      //  한 번도 뜨지 못한 실행에는 맡은 에이전트가 아직 적혀 있지 않다 — 지금의 정책에 묻는다.
      const pr = run.agent ? null : await d.policy().resolvePolicy(policyInput(run));
      return await d.places!.strand({ id: run.id, segment: seg.id, moved: seg.moved, agent: run.agent?.key ?? (pr?.ok ? pr.policy.agent.key : null) });
    } catch (e) { logger.warn({ run: run.id, err: short(e) }, "[agent-runtime] 중앙에서 잇지 못했다"); return false; }
  }
  async function relaunch(segmentId: number): Promise<void> {
    if (closed()) return;
    const s = await st.reclaimSegment(segmentId, LAUNCH_LEASE_SEC);
    if (s) return launch(s);
    if ((await st.getSegment(itemsPool, segmentId))?.state === "starting") again(`launch:${segmentId}`, () => relaunch(segmentId));
  }

  /**
   * 계정이 막혀 끝난 구간 — 정한 차례의 다음 계정으로 이어 갈 수 있나(ai-accounts/choose). 한 실행에서 같은 계정을 두 번 쓰지 않는다. 이미 도구를 썼는데 그 기록을 이을 수 없으면
   *  이어 가지 않는다 — 처음부터 다시 하면 보낸 글 · 고친 것을 되풀이한다. 어느 컴퓨터에서 도는지는 띄울 때 다시 본다.
   *  go = 이어 간다 · why = 쓸 계정이 하나도 남지 않은 까닭(그 구간의 실패 글 대신 말한다). 까닭을 모르면 비워, 그 구간의 실패 글을 그대로 말한다.
   */
  async function nextSeat(run: RunRow, seg: SegmentRow, o: SegmentEnd): Promise<{ go: boolean; why?: ExecutionAvailability; expired?: StuckOwner[] }> {
    if (o.status !== "failed" || !o.seat || run.ended_at || run.cancel_requested_at) return { go: false };
    if (o.touched !== false && !(seg.exec_ref && (await d.executor.resumable(seg.exec_ref)))) return { go: false };
    const pr = await d.policy().resolvePolicy(policyInput(run, true));
    if (!pr.ok) return { go: false };
    const next = await d.account({ agentKey: pr.policy.agent.key, requester: run.requester, bound: run.account,
      not: [...spentSeats(await st.segmentsOf(itemsPool, run.id)), o.seat], builtin: pr.policy.setup?.builtin === true, target: pr.policy.setup });
    return next.availability.available ? { go: true } : { go: false, ...(next.availability.code === "unknown" ? {} : { why: next.availability }), ...(next.expired ? { expired: next.expired } : {}) };
  }

  async function tryLaunch(seg: SegmentRow): Promise<void> {
    const run = await st.getRun(itemsPool, seg.run_id);
    if (!run || run.ended_at || run.cancel_requested_at) return settle(seg.id, { status: "cancelled", reason: null });
    if (run.work && !run.work.taskBasis && (run.work.taskId || run.requester.signalId)) {
      // 적지 못해도 일은 시작한다. 끝난 뒤 마지막 수정 시각으로 판단하고, 달라졌으면 사람이 검토한다.
      await import("../apps/task-results.js").then((m) => m.rememberTask(run)).catch((e) => logger.warn({ run: run.id, err: short(e) }, "시작할 때의 과업 내용을 적지 못했습니다."));
    }
    let pr = await d.policy().resolvePolicy(policyInput(run, true));
    if (!pr.ok) return settle(seg.id, { status: "failed", code: pr.code, message: pr.message });
    const before = (await st.segmentsOf(itemsPool, run.id)).filter((s) => s.id !== seg.id);
    const acc = await d.account({ agentKey: pr.policy.agent.key, requester: run.requester, bound: run.account, not: spentSeats(before), builtin: pr.policy.setup?.builtin === true, target: pr.policy.setup });
    // 제공사가 바뀌면 새 요청부터 적용한다. 앞 구간의 계정과 실행 기록은 넘기지 않는다.
    if (run.account && (run.account.kind === "auto" ? !sameAccount(run.account, acc.account) : run.account.provider !== acc.account.provider)) {
      return settle(seg.id, { status: "failed", code: "account_changed", message: "그 사이 이 에이전트의 모델이 바뀌어 이어 가지 않았어요. 다시 맡겨 주세요." });
    }
    if (!acc.availability.available || !acc.use) tellStop(run.requester, !unplaced(run), { agentKey: pr.policy.agent.key, title: run.work?.title ?? null, stop: acc.availability, expired: acc.expired });
    if (!acc.availability.available || !acc.use) return settle(seg.id, { status: "failed", code: acc.availability.code, message: acc.availability.message });

    // 자동 계정의 하네스는 처음 정책을 물었을 때 확정되지 않았다. 파일과 안내문을 같은 계정으로 다시 판정한다.
    const boundHarness=acc.use.provider==="openai" ? "codex" : "claude";
    if (pr.policy.kitHarness===null || (pr.policy.kitHarness && pr.policy.kitHarness!==boundHarness)) {
      const initial=pr.policy;
      pr=await d.policy().resolvePolicy({...policyInput(run,true),boundHarness});
      if (!pr.ok) return settle(seg.id,{status:"failed",code:pr.code,message:pr.message});
      const checked=pr.policy;
      if (initial.agent.key!==checked.agent.key || checked.kitHarness!==boundHarness ||
          initial.setup?.model!==checked.setup?.model || initial.setup?.node!==checked.setup?.node ||
          initial.setup?.builtin!==checked.setup?.builtin) {
        return settle(seg.id,{status:"failed",code:"policy_denied",message:"계정을 배정하는 동안 실행 설정이 바뀌었습니다. 다시 요청해 주세요."});
      }
    }
    //  신원 · 계정이 같고 도구가 줄지 않았을 때만 앞 구간의 기록(보이지 않은 글 포함)을 잇는다. 아니면 대화에 보인 말만 싣는다.
    //   구독이 막혀 한 일 없이 끝난 구간은 없던 것으로 친다. 도구를 쓴 뒤 막힌 구간은 그 기록을 이을 수 있을 때만 이어 한다(그 사이 권한이 줄었으면 여기서 멈춘다).
    const prev = before.filter((s) => s.exec_ref && !untouched(s)).at(-1) ?? null;
    const same = !!prev && mayCarryTranscript({ tools: prev.tools, identity: prev.identity, account: run.account }, { tools: pr.policy.tools, identity: pr.policy.identity, account: run.account?.kind === "auto" ? acc.account : run.account });
    // Claude의 실행 기록을 다른 제공사에 넘기거나 이미 도구를 쓴 실패 구간을 처음부터 재실행하지 않는다.
    const resume = same && acc.use.provider === "anthropic" && (await d.executor.resumable(prev!.exec_ref!));
    if (prev?.outcome?.status === "failed" && !resume) return settle(seg.id, { status: "failed", code: prev.outcome.code, message: prev.outcome.message });
    if (prev?.outcome?.status === "moved" && !resume) return settle(seg.id, { status: "failed", code: "executor_lost", message: "컴퓨터를 옮겼지만 앞에서 하던 기록을 이을 수 없어 멈췄어요. 어디까지 됐는지 확인한 뒤 다시 맡겨 주세요." });
    const own = same && prev.outcome?.status === "done" && prev.outcome.text ? [{ who: "나", standing: "self" as const, text: prev.outcome.text }] : [];
    const inputs = await st.inputsOf(itemsPool, run.id, resume);
    const requestText = resume ? composeResume(inputs) : composePrompt({
      requester: run.requester, audience: run.audience, mode: run.mode, text: run.prompt, attachments: run.attachments, nowText: kst(d.now()),eventId:run.source_event,
      past: [...clipContext(run.context), ...pastLines(await st.pastRuns(run.conversation_id, run.id, pr.policy.agent.key, !run.asked_agent), run.audience), ...own],
      inputs: inputs.map((x) => ({ kind: x.kind, text: x.text })), work: run.work ? { ...run.work, placed: !unplaced(run) } : null,
    });
    const instructions = resume && !run.relay?.answer ? "" : relayInstructions(run);
    const say = seg.moved?.say ?? "";
    const prompt = [...(resume ? [say, requestText] : [requestText, say]), instructions].filter(Boolean).join("\n\n");
    const { ref } = await d.executor.start({
      key: segmentKey(seg), runId: outId("r", run.id), conversationId: outId("c", run.conversation_id), prompt, policy: pr.policy, account: acc.use, requester: run.requester, mode: run.mode, audience: run.audience, at: seg.moved, resumeRef: resume ? prev!.exec_ref : null,
      timeoutMin: run.work?.timeoutMin && pr.policy.setup?.timeoutMin
        ? Math.min(run.work.timeoutMin,pr.policy.setup.timeoutMin) : run.work?.timeoutMin ?? pr.policy.setup?.timeoutMin ?? null, title: run.work ? `${pr.policy.agent.name} · ${run.work.title}` : null,
    });
    const late = await st.withTx(async (c) => {
      await st.lockConversation(c, run.conversation_id);
      if (!(await st.segmentStarted(c, seg.id, ref, pr.policy, resume ? prev!.exec_ref : null))) return (await st.getSegment(c, seg.id))?.state === "ended";
      await st.bindRun(c, run.id, pr.policy, acc.account);
      await st.loadInputs(c, run.id, seg.id, inputs.map((x) => x.id));
      await st.setRunState(c, run.id, "running");
      return false;
    });
    //  띄우는 사이 구간이 끝났다(임대가 지나 다른 쪽이 끝냈다) — 번호가 적히지 않아 아무도 이 작업을 찾지 못한다. 지금 거둔다.
    if (late) return d.executor.abandon(segmentKey(seg));
    if (acc.note) await st.noteAccount(seg.id, acc.note).catch((e) => logger.warn({ segment: seg.id, err: short(e) }, "[agent-runtime] 고른 계정을 기록하지 못했다"));
    //  정해 둔 업무의 첫 구간이 떴다 — 함께 실은 피드백은 이제 전한 것이다. 뜨지 못한 일의 피드백은 다음 차례에 다시 실린다.
    if (run.work && !prev) { const w = run.work; soon(() => d.policy().workTaken(outId("r", run.id), { title: w.title, text: w.text, timeoutMin: w.timeoutMin, feedbackIds: w.feedbackIds ?? [] })); }
    //  적기 전에 이미 끝났거나 중단을 받았을 수 있다(그때의 알림은 번호를 못 찾아 버려졌다) — 한 번 맞춰 본다.
    await segmentEnded(ref);
  }

  // ── 끝 ──────────────────────────────────────────────────────────────────────────────────
  async function segmentEnded(ref: string): Promise<void> {
    const seg = await st.segmentByRef(d.executor.name, ref).catch((e) => { if (st.notMigrated(e)) return null; throw e; });
    if (seg && seg.state === "running") await reconcile(seg);
  }
  async function reconcile(seg: SegmentRow): Promise<void> {
    const look = await d.executor.look(seg.exec_ref!);
    if (look.state === "ended") return settle(seg.id, look.outcome);
    //  실행기가 그 작업을 모른다 — 이미 한 일(글 보내기 등)이 있을 수 있어 다시 띄우지 않는다.
    if (look.state === "gone") return settle(seg.id, { status: "failed", code: "executor_lost", message: "실행하던 컴퓨터와 연결이 끊겨 결과를 확인하지 못했어요. 어디까지 됐는지 확인한 뒤 다시 맡겨 주세요." });
    const run = await st.getRun(itemsPool, seg.run_id);
    if (run?.cancel_requested_at) await d.executor.cancel(seg.exec_ref!, STOPPED);
  }

  /** 구간의 끝을 실행에 반영한다 — 이어 가거나(안 읽힌 말) · 기다리거나(열린 질문) · 끝낸다. 몇 번 불러도 한 번만 먹는다. */
  async function settle(segmentId: number, outcome: SegmentEnd): Promise<void> {
    const seg = await st.getSegment(itemsPool, segmentId);
    const before = seg ? await st.getRun(itemsPool, seg.run_id) : null;
    if (!seg || !before || seg.state === "ended") return;
    const moving = async (): Promise<boolean> => !before.cancel_requested_at && !!(await d.places?.leaving(seg));   // 옮기는 쪽이 이 구간을 닫고 새 자리에서 잇는다(#6704)
    if (await moving()) return;
    //  끝났다는 알림과 정비가 같은 끊김을 함께 볼 수 있다 — 여기서 잇지 못했어도 그사이 다른 쪽이 잇기 시작했으면 실패로 끝내지 않는다.
    if (outcome.status === "failed" && (outcome.code === "executor_lost" || outcome.code === "executor_off") && (await stranded(seg) || await moving())) return;
    if (!seg.exec_ref) await d.executor.abandon(segmentKey(seg));
    //  답을 내기 직전의 정책으로 볼 수 있는 범위를 다시 정한다 — 그 사이 권한이 거둬졌으면 답을 내지 않는다.
    const pr = outcome.status === "done" && !before.ended_at && !before.cancel_requested_at ? await d.policy().resolvePolicy(policyInput(before)) : null;
    const next = await nextSeat(before, seg, outcome).catch((e) => { logger.warn({ run: before.id, segment: seg.id, err: short(e) }, "[agent-runtime] 다음 계정을 고르지 못했다 — 실패로 끝낸다"); return { go: false, why: undefined, expired: undefined }; });
    let ended = false;
    await st.withTx(async (c) => {
      await st.lockConversation(c, before.conversation_id);
      if (!(await st.endSegment(c, seg.id, outcome))) return;
      const run = await st.getRun(c, seg.run_id);
      if (!run || run.ended_at) return;
      if (run.cancel_requested_at) return void (await st.endRun(c, run, "cancelled", { by: (run.cancel_by as OutboundPayloads["cancelled"]["by"] | null) ?? "system", message: STOPPED }));
      if (outcome.status === "cancelled") return void (await st.endRun(c, run, "cancelled", { by: "system", message: outcome.reason ?? STOPPED }));
      const fail = async (code: string, message: string): Promise<void> => { await st.endRun(c, run, "failed", { code, message, retryable: isRetryable(code) }); };
      if (outcome.status === "failed" && !next.go) ended = true;
      if (outcome.status === "failed" && !next.go) return next.why ? fail(next.why.code, next.why.message) : fail(outcome.code, outcome.message);
      const asked = await st.openWait(c, run.id);
      if (outcome.status === "failed") {
        if (outcome.touched === false) await st.unreadInputs(c, run.id, seg.id);
        else if (outcome.answers?.length) await st.holdAnswer(c, run.id, joinAnswers([run.held_text ?? "", ...outcome.answers]));
        if (asked) return st.setRunState(c, run.id, "waiting");
        await st.setRunState(c, run.id, "resuming");
        return st.emit(c, run, "progress", { stage: "resuming", text: "이어서 하고 있어요" });
      }
      if ((await st.inputsOf(c, run.id, true)).length) {
        // 인계 여부를 정하는 동안 사용자가 뜻을 바꿨으면 최신 지시부터 다시 읽는다.
        if (run.relay?.pending) await st.setRelay(c, run.id, { trail: run.relay.trail });
        await st.holdAnswer(c, run.id, joinAnswers([run.held_text ?? "", ...(outcome.answers ?? (asked ? [] : [outcome.text]))]));
        await st.setRunState(c, run.id, "resuming");
        return st.emit(c, run, "progress", { stage: "resuming", text: "이어서 보낸 말을 처리하고 있어요" });
      }
      if (asked) return st.setRunState(c, run.id, "waiting");
      if (!pr) return fail("policy_unavailable", NOT_READY);
      if (!pr.ok) return fail(pr.code, pr.message);
      const visibleTo = outputOf(pr.policy.output, run.audience, run.requester_member);
      if (!visibleTo) return fail("policy_denied", "답을 누구에게 보여도 되는지 확인하지 못해 보내지 않았어요.");
      if (run.relay?.pending) return startRelay(c, run, visibleTo);
      const answers = trimAnswers([...heldAnswers(run, await st.segmentsOf(c, run.id), seg.id), ...(outcome.answers ?? [outcome.text])]);
      await st.endRun(c, run, "completed", {
        text: joinAnswers(answers) || outcome.text.trim() || "답을 남기지 않고 끝났어요. 다시 맡겨 주세요.", ...(answers.length > 1 ? { answers } : {}), files: [], visibleTo,
      });
    });
    //  계정 때문에 끝났다 — 남은 계정이 없거나(why), 계정이 막혔는데 이을 수 없었다(seat).
    if (ended && outcome.status === "failed" && (next.why || outcome.seat)) tellStop(before.requester, !unplaced(before), { agentKey: before.agent?.key ?? before.asked_agent, title: before.work?.title ?? null, stop: next.why ?? outcome, expired: next.expired });
    progressAt.delete(seg.run_id);
    policyOk.delete(seg.run_id);
    soon(() => closePolicy(seg.run_id));
    push(before.conversation_id);
  }
  async function closePolicy(runId: number): Promise<void> {
    const run = await st.getRun(itemsPool, runId);
    if (!run?.ended_at) return;
    let linked = true;
    if (run.work && (run.work.taskId || run.requester.signalId)) {
      try {
        await (await import("../apps/task-results.js")).linkTaskResult(run);
      } catch (e) {
        linked = false;
        logger.warn({ run: runId, err: short(e) }, "과업 결과를 다음 정비에서 다시 연결합니다.");
      }
    }
    // 증빙을 저장하지 못해도 토큰과 한시 허용은 즉시 거둔다. 정비 시 닫힌 권한으로는 결과만 남길 수 있다.
    await d.policy().closeRun(outId("r", runId), run.state);
    if (linked) await st.markPolicyClosed(runId);
  }

  /**
   * 앞 구간들이 남긴 답(구간의 끝에 적혀 있다). 답을 나눠 주지 않던 판이 끝낸 구간이 섞였으면 이어 붙여 둔 글(held_text) 하나로 친다.
   *  구독이 막혀 끝난 구간은 그 기록을 이어 갈 때만 센다 — 한 일이 없던 것으로 친 구간의 답은 다음 구간이 다시 쓴다.
   */
  function heldAnswers(run: RunRow, segments: readonly SegmentRow[], now: number): string[] {
    const past = segments.filter((s) => s.id !== now), done = past.flatMap((s) => (s.outcome?.status === "done" ? [s.outcome] : []));
    if (!done.every((o) => o.answers)) return trimAnswers([run.held_text ?? ""]);
    return trimAnswers(past.flatMap((s) => (s.outcome && s.outcome.status !== "cancelled" && !untouched(s) ? s.outcome.answers ?? [] : [])));
  }

  // ── 도는 중 ─────────────────────────────────────────────────────────────────────────────
  /**
   * 부분 답을 대화의 자리에 보여도 되나 — 답을 볼 범위가 그 자리와 같을 때만(좁은 답의 앞머리가 끝나기 전에 새지 않게). 못 정하면 보이지 않는다.
   *  ★ 범위는 매번 새로 읽는다. 도는 중에 개인 자료를 읽는 순간 좁아지고, 그때 허락이나 구간이 새로 생기지는 않는다(앞서 받아 둔 허용이면 묻지도 않는다) — 기억해 두면 그 사이에 쓴 글이 샌다.
   */
  async function mayShowNow(seg: SegmentRow): Promise<boolean> {
    const run = await st.getRun(itemsPool, seg.run_id);
    if (!run || run.ended_at || run.cancel_requested_at) return false;
    const closed = (e: unknown): null => { logger.warn({ run: run.id, err: short(e) }, "[agent-runtime] 부분 답을 보여도 되는지 정하지 못했다 — 끝난 뒤에 보인다"); return null; };
    let had = policyOk.get(run.id);
    if (had?.segment !== seg.id || d.now() - had.at >= DRAFT_POLICY_MS) {
      const pr = await d.policy().resolvePolicy(policyInput(run)).catch(closed);
      policyOk.set(run.id, had = { segment: seg.id, at: d.now(), ok: !!pr?.ok });
    }
    const now = had.ok ? await d.policy().outputNow(outId("r", run.id)).catch(closed) : null;
    return !!now && sameAudience(now, run.audience);
  }
  /** 아직 안 보인 답을 사건으로 낸다. 사람에게 물은 것이 열려 있으면 그 턴의 글은 답이 아니다. 낸 조각 수. */
  async function showDraft(c: Tx, run: RunRow, seg: SegmentRow, draft: readonly string[]): Promise<number> {
    if (await st.openWait(c, run.id)) return 0;
    const pieces = draftPieces([...heldAnswers(run, await st.segmentsOf(c, run.id), seg.id), ...trimAnswers(draft)], await st.lastDelta(c, run.id));
    for (const p of pieces) await st.emit(c, run, "text_delta", p);
    return pieces.length;
  }
  async function segmentTick(ref: string, t: { doing?: string | null; read?: readonly number[]; take?: boolean; draft?: readonly string[] }): Promise<{ inputs: Array<{ id: number; text: string }> }> {
    const seg = await st.segmentByRef(d.executor.name, ref);
    if (!seg || seg.state !== "running") return { inputs: [] };
    const last = progressAt.get(seg.run_id);
    const say = t.doing && t.doing !== last?.text && d.now() - (last?.at ?? 0) >= PROGRESS_GAP_MS ? t.doing : null;
    const show = !!t.draft?.length && (await mayShowNow(seg));
    const out = await st.withTx(async (c) => {
      //  실행의 행을 먼저 잠근다 — 띄우기 · 끝내기와 같은 차례(실행 → 말)로 잡고, 두 박동이 같은 조각을 함께 내지 않게.
      if (say || show) await st.lockRunning(c, seg.run_id);
      await st.markRead(c, seg.run_id, seg.id, t.read ?? []);
      const run = await st.getRun(c, seg.run_id);
      if (!run || run.ended_at || run.cancel_requested_at) return { conv: null, shown: 0, inputs: [] };
      if (run.relay?.returnTo || run.relay?.pending) return { conv: null, shown: 0, inputs: [] };
      if (say) await st.emit(c, run, "progress", { stage: "working", text: say });
      const shown = show ? await showDraft(c, run, seg, t.draft!) : 0;
      return { conv: run.conversation_id, shown, inputs: d.executor.can.liveInput && t.take !== false ? await st.takeInputs(c, seg.run_id, seg.id) : [] };
    });
    if (say && out.conv) progressAt.set(seg.run_id, { text: say, at: d.now() });
    if (out.conv && (say || out.shown)) soon(() => flush(out.conv!));
    return { inputs: out.inputs.map((x) => ({ id: x.id, text: x.text })) };
  }

  async function openRunOf(runId: string): Promise<RunRow> {
    const id = inId("r", runId);
    const run = id === null ? null : await st.getRun(itemsPool, id);
    if (!run || run.ended_at) throw new AskError("없는 실행이거나 이미 끝난 실행입니다");
    return run;
  }
  async function relay(runId: string, mode: RelayMode, key?: string) {
    const source = await openRunOf(runId);
    if (!canRelay(source) || !source.agent || source.state !== "running") throw new AskError("지금 이 대화에서는 인계하거나 자문을 요청할 수 없습니다.");
    const agents = (await d.policy().peers?.(source.requester) ?? [])
      .filter(a => a.key !== source.agent!.key && !source.relay?.trail.includes(a.key));
    if (mode === "list") return { agents };
    const dest = agents.find(a => a.key === key);
    if (!dest) throw new AskError("그 대상을 부를 수 없습니다. 목록에서 요청자가 부를 수 있는 다른 에이전트를 확인하세요.");
    await st.withTx(async c => {
      const conv = await st.lockConversation(c, source.conversation_id);
      if (!conv) throw new AskError("대화가 끝났습니다.");
      const run = await st.getRun(c, source.id);
      if (!run || run.state !== "running" || run.cancel_requested_at || !canRelay(run) || run.relay?.pending || await st.openWait(c, run.id))
        throw new AskError("이미 인계 중이거나 대화를 넘길 수 없는 상태입니다.");
      const over = await overAsked(c, run.requester.actor, conv.installation_id);
      if (over) throw new AskError(over);
      await st.setRelay(c, run.id, { trail: run.relay?.trail ?? [], pending: { key: dest.key, name: dest.name, mode } });
    });
    return { relayed: true as const, note: "요청을 받았습니다. 지금 턴을 끝내세요." };
  }

  async function ask(run0: RunRow, put: (c: Tx, run: RunRow) => Promise<st.WaitRow>): Promise<{ waitId: string }> {
    const w = await st.withTx(async (c) => {
      await st.lockConversation(c, run0.conversation_id);
      const run = (await st.getRun(c, run0.id))!;
      if (run.ended_at || run.cancel_requested_at || (run.state !== "running" && run.state !== "starting")) throw new AskError("지금은 물을 수 없습니다. 하던 말을 마치세요.");
      if (run.relay?.pending || run.relay?.returnTo) throw new AskError("인계나 자문 중에는 추가 질문을 열 수 없습니다.");
      if (await st.openWait(c, run.id)) throw new AskError("이미 사람에게 물은 것이 있습니다. 하던 말을 마치고 답을 기다리세요.");
      return put(c, run);
    });
    soon(() => flush(run0.conversation_id));
    return { waitId: outId("w", w.id) };
  }
  async function askChoice(runId: string, a: ChoiceAsk): Promise<{ waitId: string }> {
    const bad = choiceAskError(a);
    if (bad) throw new AskError(bad);
    const run0 = await openRunOf(runId);
    if (run0.requester.actor.kind !== "person" || unplaced(run0)) throw new AskError("이 실행에는 물어볼 사람이 없습니다. 지금 아는 것으로 판단해 하세요.");
    //  물음도 답과 같은 범위로만 보인다 — 개인 자료를 읽은 실행의 물음이 채널에 뜨지 않게.
    const pr = await d.policy().resolvePolicy(policyInput(run0));
    if (!pr.ok) throw new AskError(pr.message);
    const visibleTo = outputOf(pr.policy.output, run0.audience, run0.requester_member);
    if (!visibleTo) throw new AskError("이 물음을 누구에게 보여도 되는지 확인하지 못했습니다. 묻지 말고 지금 아는 것으로 하세요.");
    return ask(run0, async (c, run) => {
      const by = new Date(d.now() + CHOICE_WAIT_MS);
      const w = await st.insertWait(c, run.id, "choice", a, null, by);
      await st.emit(c, run, "choice_required", { waitId: outId("w", w.id), ...a, answerers: [run.requester.actor], answerBy: by.toISOString(), visibleTo });
      return w;
    });
  }
  const askApproval = async (runId: string, a: ApprovalAsk): Promise<{ waitId: string }> => ask(await openRunOf(runId), async (c, run) => {
    const { approvalId, expiresAt, ...shown } = a;
    const w = await st.insertWait(c, run.id, "approval", a, approvalId, new Date(expiresAt));
    await st.emit(c, run, "approval_required", { waitId: outId("w", w.id), approvalId, ...shown, answerBy: expiresAt });
    return w;
  });

  async function approvalDecided(approvalId: string, outcome: ApprovalChoice | "expired"): Promise<void> {
    const w = await st.waitByApproval(approvalId);
    const run0 = w ? await st.getRun(itemsPool, w.run_id) : null;
    if (!w || !run0) return;
    await st.withTx(async (c) => {
      await st.lockConversation(c, run0.conversation_id);
      //  deciding 이면 버튼을 누른 쪽이 지금 판정을 받는 중이다 — 그쪽이 잇는다.
      if (!(await st.setWait(c, w.id, ["open"], outcome === "expired" ? "expired" : "answered", { by: "lively", value: { choice: outcome } }))) return;
      const run = await st.getRun(c, w.run_id);
      if (!run || run.ended_at || run.cancel_requested_at) return;
      if (outcome !== "deny" && outcome !== "expired") await st.countApproval(c, run.id);
      await resumeWith(c, run, "approval", approvalAnswerText(String(w.ask.title ?? ""), outcome === "expired" ? "deny" : outcome, w.ask.confirm === true && outcome !== "expired"));
    });
    push(run0.conversation_id);
  }

  // ── 내보내기 ────────────────────────────────────────────────────────────────────────────
  async function flush(conversationId: number): Promise<number> {
    const conv = await st.getConversation(conversationId);
    const m = conv ? d.messenger(conv.system) : null;
    if (!conv || !m) return 0;   // 메신저가 아직 없다 — 사건은 남고, 꽂히면 정비가 내보낸다
    const to: DeliveryTarget = { workspaceId: currentWorkspaceId(), installationId: conv.installation_id, conversationKey: conv.conversation_key };
    let sent = 0;
    for (;;) {
      if (closed()) return sent;
      if (!(await st.takeDelivery(conversationId, DELIVER_LEASE_SEC))) {
        if (await st.nextPending(to.workspaceId, conversationId)) again(`deliver:${conversationId}`, () => flush(conversationId));
        return sent;
      }
      let wait: number | null = null;
      try {
        while (!closed()) {
          const p = await st.nextPending(to.workspaceId, conversationId);
          if (!p) break;
          if (p.waitMs > 0) { wait = p.waitMs; break; }
          await st.extendDelivery(conversationId, DELIVER_LEASE_SEC);
          try { await m.deliver(to, p.event); await st.markDelivered(p.rowId); sent++; }
          catch (e) {
            const giveUp = p.ageMs >= deliveryExpireMs(p.event.kind);
            const back = giveUp ? null : deliveryBackoffMs(p.attempts + 1);
            logger.warn({ run: p.event.runId, seq: p.event.seq, kind: p.event.kind, attempt: p.attempts + 1, giveUp, err: short(e) }, "[agent-runtime] 사건을 보내지 못했다");
            await st.markDeliveryFailed(p.rowId, short(e), back);
            if (back !== null) { wait = back; break; }
          }
        }
      } finally { await st.dropDelivery(conversationId); }
      if (wait !== null) { after(wait + 50, () => flush(conversationId)); return sent; }
      //  차례를 놓는 사이에 적힌 사건은 그쪽의 flush 가 «남이 쥐고 있다» 며 돌아갔다 — 한 번 더 본다.
      if (!(await st.nextPending(to.workspaceId, conversationId))) return sent;
    }
  }

  // ── 복구 ────────────────────────────────────────────────────────────────────────────────
  async function expire(w: st.WaitRow): Promise<void> {
    const run0 = await st.getRun(itemsPool, w.run_id);
    if (!run0) return;
    await st.withTx(async (c) => {
      await st.lockConversation(c, run0.conversation_id);
      if (!(await st.setWait(c, w.id, ["open"], "expired"))) return;
      const run = await st.getRun(c, w.run_id);
      if (run && run.state === "waiting") await st.endRun(c, run, "failed", { code: "answer_timeout", message: "답을 기다리다 시간이 지나 멈췄어요. 필요하면 다시 맡겨 주세요.", retryable: true });
    });
    push(run0.conversation_id);
  }
  /** 정비 한 판 — 프로세스가 죽어 놓친 일을 잇는다. 하나가 실패해도 나머지를 한다. */
  const sweep = (): Promise<void> => during(async () => {
    const each = async <T>(what: string, items: readonly T[], fn: (x: T) => Promise<unknown>): Promise<void> => {
      for (const x of items) await fn(x).catch((e) => logger.warn({ what, err: short(e) }, "[agent-runtime] 정비에서 하나를 처리하지 못했다 — 다음 판에 다시 본다"));
    };
    try {
      await st.reopenStuckDecisions();
      await import("./transfer-control.js").then(m => m.recoverTransfers()).catch(() => logger.warn("이동 복구를 다음 정비로 미룹니다"));
      await each("질문 기한", await st.overdueWaits(), expire);
      await each("구간", await st.openSegments(d.executor.name), (s) => (s.state === "starting" ? relaunch(s.id) : reconcile(s)));
      await each("줄", await st.stalledConversations(), startNext);
      await each("사건", await st.undeliveredConversations(), flush);
      await each("정책 닫기", await st.unclosedPolicies(), closePolicy);
      await import("../apps/product-outbox.js").then(m => m.drainProductEvents());
      await import("../apps/product-events.js").then(m => m.checkOverdueTasks())
        .catch(() => logger.warn("과업 기한 확인을 다음 정비로 미룹니다."));
      await import("./event-queue.js").then(m => m.deliverSignals(startWork,undefined,d.later));
    } catch (e) { if (!st.notMigrated(e)) throw e; }
  });

  return {
    async close(ms) {
      closeAt = Math.min(closeAt ?? Infinity, d.now() + ms / 2);   // 종료 신호가 두 번 와도 늦어지지 않게
      for (const end = Date.now() + ms; doing > 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    },
    receive, startWork, startNext, carry, flush, segmentEnded, segmentTick, relay, askChoice, askApproval, approvalDecided, sweep,
    async eventsSince(runId, afterSeq): Promise<OutboundEvent[]> { const id = inId("r", runId); return id === null ? [] : st.eventsAfter(currentWorkspaceId(), id, afterSeq); },
    async openRun(t) {
      const conv = await st.findConversation(t.installationId, t.conversationKey);
      const run = conv ? (await st.openRuns(itemsPool, conv.id))[0] : undefined;
      return run ? { runId: outId("r", run.id), requester: run.requester.actor, stage: stageOf(run) } : null;
    },
    availability: async (q) => (await d.account(q)).availability,
    cancelFor: (runId, memberId) => cancelHere(runId, () => ({ system: "lively", externalId: memberId, kind: "person", memberId, standing: "member", assurance: "proven" })),
    stopWork: (runId) => cancelHere(runId, (run) => run.requester.actor),
  };
}

const segmentKey = (s: Pick<SegmentRow, "id">): string => `s${s.id}`;
const withFiles = (p: TextPayload): string => [p.text, (p.attachments ?? []).length ? `(붙인 파일: ${p.attachments!.map((f) => f.name).join(", ")})` : ""].filter(Boolean).join("\n");
const stageOf = (r: RunRow): ProgressStage =>
  r.cancel_requested_at ? "cancelling" : r.state === "running" ? "working" : r.state === "waiting" || r.state === "resuming" || r.state === "starting" ? r.state : "queued";
