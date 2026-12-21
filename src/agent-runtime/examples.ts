// 대화 · 실행 규약의 공용 시험 예시(#6647 명세 «공용 시험 예시») — A · B · C 의 시험이 같은 사람 · 자리 · 이벤트를 쓴다. 제품 코드는 부르지 않는다.
//  W1 의 같은 설치에 개인 DM D1 과 채널 스레드 T1 이 있고 U1 · U2 가 참여한다. W2 에도 같은 바깥 번호가 있다(섞이면 안 된다).
import {
  CONTRACT_VERSION,
  type ActorRef, type ApprovalAsk, type ApprovalChoice, type Audience, type AuthorizeInput, type AuthorizeResult, type DecideResult, type DeliveryTarget, type InboundKind, type InboundPayloads,
  type InboundRequest, type MessengerPort, type OutboundEvent, type PolicyInput, type PolicyPort, type PolicyResult,
} from "./contract.js";

export const W1 = "00000000-0000-4000-8000-0000000000a1";
export const W2 = "00000000-0000-4000-8000-0000000000a2";
export const INSTALL = "liv-slack";

const person = (externalId: string, memberId: string, displayName: string): ActorRef =>
  ({ system: "slack", externalId, kind: "person", memberId, standing: "member", assurance: "proven", displayName });

export const U1 = person("U0000001", "u1", "유하나");
export const U2 = person("U0000002", "u2", "유두리");
/** 같은 팀이지만 아직 라이블리에 가입하지 않은 사람. */
export const U3_COLLEAGUE: ActorRef = { system: "slack", externalId: "U0000003", kind: "person", memberId: null, standing: "colleague", assurance: "none", displayName: "유세찬" };
/** 다른 조직 사람. */
export const U4_EXTERNAL: ActorRef = { system: "slack", externalId: "U0000004", kind: "person", memberId: null, standing: "external", assurance: "none", displayName: "바깥 손님" };
/** 이메일만 맞은 사람 — 개인 권한을 쓰지 않는다. */
export const U1_MATCHED: ActorRef = { ...U1, assurance: "matched" };

/** U1 과의 1:1 DM */
export const D1: Audience = { scope: "person", placeKey: "slack:dm:D0000001", memberId: "u1", hasExternal: false };
/** 채널 C1 의 루트 글 하나(스레드) */
export const T1: Audience = { scope: "channel", placeKey: "slack:channel:C0000001", memberId: null, hasExternal: false };
export const KEY_D1 = "slack:dm:D0000001";
export const KEY_T1 = "slack:thread:C0000001:1700000000.000100";
export const KEY_T2 = "slack:thread:C0000001:1700000999.000200";

/** 입력 하나 — 안 준 칸은 «W1 · T1 · U1» 이다. */
export function inbound<K extends InboundKind>(kind: K, payload: InboundPayloads[K], o: {
  eventId: string; workspaceId?: string; installationId?: string; conversationKey?: string; actorRef?: ActorRef; audience?: Audience; targetRunId?: string | null;
}): InboundRequest {
  return {
    v: CONTRACT_VERSION, workspaceId: o.workspaceId ?? W1, installationId: o.installationId ?? INSTALL, conversationKey: o.conversationKey ?? KEY_T1,
    eventId: o.eventId, actorRef: o.actorRef ?? U1, audience: o.audience ?? T1, kind, payload, targetRunId: o.targetRunId ?? null,
  } as InboundRequest;
}

export const LIV = { key: "liv", name: "리브", memberId: "agent-liv", sponsor: "u1" } as const;

/** 고정 정책 — 자리에 따라 신원만 갈린다. 시험이 바꿔 가며 거절 · 판 바뀜 · 승인을 만든다. */
export class FixedPolicy implements PolicyPort {
  readonly seen: PolicyInput[] = [];
  version = "v1";
  tools: string[] = ["knowledge_search", "knowledge_get"];
  /** 있으면 모든 resolvePolicy 가 이 답을 준다(정책 철회 · 판정 실패). */
  refuse: Extract<PolicyResult, { ok: false }> | null = null;
  /** capability → 답. 없으면 상한(tools) 안이면 허용, 밖이면 거절. */
  readonly rules = new Map<string, AuthorizeResult>();
  readonly decided = new Map<string, ApprovalChoice>();
  approvers: string[] = [U1.externalId];
  /** 구운 토큰 · 닫은 실행 — 시험이 «끝나면 끊겼나» 를 본다. */
  readonly minted: Array<{ runId: string; token: string; tokenHash: string; grantId: string | null }> = [];
  readonly closed: string[] = [];
  private ask: ((runId: string, ask: ApprovalAsk) => Promise<void>) | null = null;

  async resolvePolicy(input: PolicyInput): Promise<PolicyResult> {
    this.seen.push(input);
    if (this.refuse) return this.refuse;
    const personal = input.mode === "personal" && !!input.requester.actor.memberId;
    return { ok: true, policy: {
      agent: { ...LIV }, identity: personal ? { kind: "member", memberId: input.requester.actor.memberId! } : { kind: "agent", memberId: LIV.memberId },
      version: `${this.version}:${personal ? input.requester.actor.memberId : "agent"}`, instructions: "맡은 일을 한다.", assets: [], tools: [...this.tools], output: input.audience,
    } };
  }
  async authorize(input: AuthorizeInput): Promise<AuthorizeResult> {
    return this.rules.get(input.capability) ?? (this.tools.includes(input.capability) ? { effect: "allow" } : { effect: "deny", code: "not_in_ceiling", message: "이 실행이 쓸 수 있는 도구가 아닙니다" });
  }
  async decide(approvalId: string, who: ActorRef, choice: ApprovalChoice): Promise<DecideResult> {
    if (!this.approvers.includes(who.externalId)) return { status: "not_allowed", message: "승인할 수 있는 사람이 아닙니다" };
    if (this.decided.has(approvalId)) return { status: "already", message: "이미 판정한 요청입니다" };
    this.decided.set(approvalId, choice);
    return choice === "deny" ? { status: "denied" } : { status: "granted", choice, expiresAt: null };
  }
  async mintRunToken(i: { runId: string; ttlSec: number; grantId?: string }): Promise<{ token: string; tokenHash: string }> {
    const n = this.minted.length + 1;
    const t = { runId: i.runId, token: `token-${i.runId}-${n}`, tokenHash: `hash-${i.runId}-${n}`, grantId: i.grantId ?? null };
    this.minted.push(t);
    return { token: t.token, tokenHash: t.tokenHash };
  }
  async closeRun(runId: string): Promise<void> { if (!this.closed.includes(runId)) this.closed.push(runId); }
  onApprovalRequested(fn: (runId: string, ask: ApprovalAsk) => Promise<void>): void { this.ask = fn; }
  /** 도는 에이전트가 권한을 청한 것처럼 만든다. */
  async requestApproval(runId: string, ask: ApprovalAsk): Promise<void> { await this.ask?.(runId, ask); }
}

/** 받은 사건을 모아 두는 메신저. failNext 를 올리면 그만큼 보내기가 실패한다(다시 보내기 시험). */
export class MemoryMessenger implements MessengerPort {
  readonly system = "slack";
  readonly sent: Array<{ target: DeliveryTarget; event: OutboundEvent }> = [];
  failNext = 0;
  async deliver(target: DeliveryTarget, event: OutboundEvent): Promise<void> {
    if (this.failNext > 0) { this.failNext--; throw new Error("메신저가 잠깐 답하지 않는다"); }
    this.sent.push({ target, event });
  }
  /** 그 실행의 사건 종류를 차례대로. */
  kinds(runId: string): string[] { return this.sent.filter((s) => s.event.runId === runId).map((s) => s.event.kind); }
}
