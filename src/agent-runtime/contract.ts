// 대화 · 실행 공통 규약(#6647) — 메신저(C) · 실행 코어(B) · 신원과 승인(A)이 함께 쓰는 형식과 순수 판정.
//  명세: 지식 liv-agent-implementation-6647 «세 작업이 공유할 첫 규약». 이 파일은 DB · 네트워크 · 슬랙을 모른다.
//
//  흐름:
//   C ── InboundRequest ──▶ B.receive ──▶ A.resolvePolicy ──▶ 실행기
//   C ◀── OutboundEvent ── B            ◀── A.authorize · decide
//
//  말뜻:
//   · 대화(conversation) — 사람에게 보이는 한 줄기. DM 하나 · 채널의 루트 글 하나와 그 답글. 실행이 여러 번 생긴다.
//   · 실행(run) — 맡긴 일 하나. 번호가 하나고 끝도 한 번이다. 선택 · 승인을 기다렸다 이어 가도 같은 실행이다.
//   · 구간(segment) — 실행을 실제로 돌린 프로세스 한 번. 기다렸다 다시 띄우면 구간이 늘어난다. C 와 A 는 몰라도 된다.
//   · 요청자 · 실행 신원 · 책임자 · 사용 계정은 서로 다른 칸이다(명세 «요청과 권한»). 한 칸에서 다른 칸을 짐작하지 않는다.
//   · 번호 — 실행 «r12» · 대화 «c3» · 기다리는 항목 «w7» 처럼 앞 글자가 붙은 글이다. 앱 실행 · 작업 컨테이너의 숫자 번호와 섞이지 않는다.

export const CONTRACT_VERSION = 1;

/** 실행 중 대화 상대가 다른 에이전트를 지정하거나 그 의견을 요청한다. */
export const CONVERSATION_AGENT_TOOL = "conversation_agent";
/** 도는 에이전트가 사람에게 고르기를 묻는 도구(capabilities/conversation-ask). */
export const CONVERSATION_ASK_TOOL = "conversation_ask";
/** 앱의 자격으로만 부르는 도구(capabilities/app-call) — 사람의 세션 도구 목록에는 싣지 않는다. */
export const APP_ONLY_TOOLS: readonly string[] = Object.freeze(["app_call", "app_call_get", "app_signal", "app_signal_get", "app_signal_cancel"]) as readonly string[];
/** 실행 토큰(도는 에이전트)에게만 뜻이 있는 도구 — 사람의 세션 도구 목록에는 싣지 않는다(boot/mcp-transport). access_request 는 신원 모듈의 «모자란 권한 청하기» 다. */
export const RUN_ONLY_TOOLS: readonly string[] = Object.freeze([CONVERSATION_ASK_TOOL, CONVERSATION_AGENT_TOOL, "access_request", "agent_memory_review", "agent_memory_feedback", "agent_memory_progress"]) as readonly string[];

// ── 사람과 자리 ─────────────────────────────────────────────────────────────────────────────

/**
 * 보낸 쪽. C 가 서명 · 설치를 확인한 뒤 서버에서 채운다. 글 본문이 주장하는 이름 · 식별자는 넣지 않는다.
 *  memberId 는 확인된 라이블리 구성원일 때만 채운다. 연결되지 않은 사람에게 남의 신원을 넣지 않는다.
 */
export interface ActorRef {
  /** 바깥 서비스 이름("slack" …) — 라이블리 안에서 보냈으면 "lively". */
  system: string;
  /** 그 서비스 안의 식별자. */
  externalId: string;
  kind: "person" | "bot" | "app" | "automation" | "agent";
  memberId: string | null;
  /**
   * member = 이 워크스페이스의 활성 구성원 · colleague = 같은 메신저 팀이지만 아직 가입 전 · external = 다른 조직 사람 · unknown = 확인하지 못함.
   *  모르면 unknown 이다. colleague 로 올려 적지 않는다.
   */
  standing: "member" | "colleague" | "external" | "unknown";
  /**
   * 구성원으로 이은 근거. proven = 관리자가 확인한 신원 표 · 본인 계정 증명 · matched = 같은 이메일 같은 짐작 · none = 잇지 못함.
   *  개인 권한 · 개인 설정은 proven 일 때만 쓴다(runModeOf).
   */
  assurance: "proven" | "matched" | "none";
  /** 화면 · 이름표에만 쓴다. 판정에 쓰지 않는다. */
  displayName?: string;
}

/** 답을 실제로 볼 수 있는 범위. 자료를 읽을 수 있는지와 별개다. */
export interface Audience {
  /** person = 한 사람만 보는 자리(DM) · group = 정해진 몇 사람(그룹 DM · 비공개 채널) · channel = 채널에 든 모두. */
  scope: "person" | "group" | "channel";
  /** 그 자리의 식별자(설치 안에서 하나). scope 가 같아도 자리가 다르면 다른 범위다. */
  placeKey: string;
  /** scope 가 person 일 때 그 사람(확인된 구성원) — 아니면 null. */
  memberId: string | null;
  /** 다른 조직 사람이 볼 수 있는 자리인가. 모르면 true(닫힌 쪽). */
  hasExternal: boolean;
}

/** 일을 맡긴 쪽 — 자동화는 만든 사람(createdBy)과 계기(trigger)를 따로 남긴다. */
export interface Requester {
  actor: ActorRef;
  trigger: "message" | "manual" | "schedule" | "event" | "app_call";
  createdBy: string | null;
  /** 앱이 맡겼으면 그 앱 id(서버가 확정한 값). */
  appId: string | null;
  /**
   * 이 일을 처음 시킨 구성원(서버가 확인한 id) — 예약이면 예약을 부탁한 사람, 앱의 부탁이면 그 앱을 쓴 사람이다. 사람이 시키지 않은 일이면 비운다. AI 계정을 고를 때만 쓴다(개인 권한을 열지 않는다).
   *  대화와 깨우기는 actor 로 알 수 있어 채우지 않는다.
   */
  asker?: string | null;
  /** 앱의 부탁인데 누가 시켰는지 모르거나 구성원이 아닌 사람이 시켰다. */
  outside?: boolean;
  /** 서버가 수신한 사건·업무 요청의 번호. 실행·재개 직전의 구독과 동의를 다시 본다. */
  signalId?: string;
  /** 전용 슬랙의 연결과 소유자를 서버가 확인한 뒤에만 설정한다. 계정 선택을 좁히고 도구를 끈다. */
  personalLiv?: { member: string; channel: string; scopeId?: string | null; provider: "anthropic" | "openai" };
}

/**
 * 도는 방식 — personal = 확인된 본인과의 1:1(그 사람 권한 · 그 사람 설정) · shared = 여럿이 보는 자리(에이전트 신원) · autonomous = 사람이 보고 있지 않은 업무(에이전트 신원).
 */
export type RunMode = "personal" | "shared" | "autonomous";

// ── C → B 입력 ─────────────────────────────────────────────────────────────────────────────

export type InboundKind = "message" | "followup" | "choice" | "approval" | "cancel";

export interface AttachmentRef { id: string; name: string; mime?: string; size?: number }

/** message — 새로 맡기는 일 · followup — 도는(또는 줄 선) 실행에 보태는 말. */
export interface TextPayload {
  text: string;
  attachments?: AttachmentRef[];
  /** 사람이 이 에이전트를 직접 골랐으면 그 key. 없으면 대화에 정해 둔 에이전트, 그것도 없으면 워크스페이스 기본 에이전트. */
  agentKey?: string | null;
  /** 이번 요청에 지정한 담당자다. 대화의 기본 경로를 바꾸지 않는다. */
  assignedAgent?: string;
  /** 이 대화의 앞 글 가운데 B 가 아직 모르는 것(메신저에서 읽어 온 것 · 오래된 것부터). 지시가 아니라 자료로 다룬다. */
  context?: ContextLine[];
}
export interface ContextLine { who: string; standing: ActorRef["standing"] | "self" | "agent" | "bot"; text: string; at?: string }

/** 버튼 · 번호 답 — 기다리는 항목 하나에 묶인다. */
export interface ChoicePayload { waitId: string; optionIds: string[]; text?: string }

/** 이번만 = 이 실행이 끝날 때까지 · 이 대화 = 같은 요청자 · 에이전트 · 대화 · 대상 · 동작 · 공개 범위 안에서 · 계속 = 정식 변경 절차. */
export type ApprovalChoice = "once" | "conversation" | "always" | "deny";
export interface ApprovalPayload { waitId: string; approvalId: string; choice: ApprovalChoice }

export interface CancelPayload { reason?: string }

export interface InboundPayloads {
  message: TextPayload;
  followup: TextPayload;
  choice: ChoicePayload;
  approval: ApprovalPayload;
  cancel: CancelPayload;
}

/**
 * 식별자(workspaceId · installationId · conversationKey · eventId · actorRef · audience)는 모두 C 의 서버가 확인해서 채운다.
 *  workspaceId = 지금 워크스페이스의 id(ports.currentWorkspaceId). B 는 요청이 도는 워크스페이스와 다르면 받지 않는다.
 */
export type InboundRequest = {
  [K in InboundKind]: {
    v: typeof CONTRACT_VERSION;
    workspaceId: string;
    installationId: string;
    /** 메신저 종류 · 설치 · DM 대화 또는 채널과 최상위 글을 담은 열쇠. B 는 뜻을 풀지 않는다. */
    conversationKey: string;
    /** 원본 이벤트의 식별자. (워크스페이스 · 설치 · 이 값)으로 한 번만 받는다. 메신저가 다시 보내도 같은 값이어야 한다. */
    eventId: string;
    actorRef: ActorRef;
    audience: Audience;
    kind: K;
    payload: InboundPayloads[K];
    /** followup · choice · approval · cancel 이 가리키는 실행. 비면 그 대화에서 지금 열린 실행. */
    targetRunId?: string | null;
  };
}[InboundKind];

export type RefusalCode =
  | "bad_input" | "wrong_workspace" | "off"
  | "no_such_run" | "not_requester" | "not_allowed"
  | "policy_denied" | "policy_unavailable" | "account_unavailable" | "limit";

/** receive 의 답 — «받았다» 까지다. 일이 끝났다는 뜻이 아니다(끝은 completed · failed · cancelled 사건이 말한다). */
export type ReceiveResult =
  /** 새 실행이 생겼다. ahead = 이 대화에서 먼저 끝나야 하는 실행 수(0 이면 곧 시작한다). */
  | { status: "accepted"; conversationId: string; runId: string; ahead: number }
  /** 도는 실행에 말을 전했다(live) · 지금은 전할 수 없어 다음 실행으로 이어 간다(next — runId 가 그 새 실행). */
  | { status: "delivered"; conversationId: string; runId: string; how: "live" | "next" }
  /** 기다리던 선택 · 승인을 받았거나 중단 요청을 받았다. 중단은 cancelled 사건이 와야 끝난 것이다. */
  | { status: "recorded"; conversationId: string; runId: string }
  /** 이미 받은 이벤트다. 아무 일도 하지 않았다. */
  | { status: "duplicate"; conversationId: string | null; runId: string | null }
  /** 끝난 실행 · 지난 버튼 · 이미 답한 항목. 화면을 «지난 항목» 으로 바꾸면 된다. */
  | { status: "stale"; conversationId: string; runId: string | null; message: string }
  | { status: "refused"; code: RefusalCode; message: string; accountIssue?: AvailabilityCode };

// ── 대화의 말이 아닌 일 ──────────────────────────────────────────────────────────────────────

/** schedule = 정해 둔 때 · manual = 사람이 화면에서 깨움 · event = 연결된 앱의 신호(봇 글 …) · app_call = 앱의 부탁. */
export type WorkTrigger = Exclude<Requester["trigger"], "message">;

/**
 * 등록 에이전트에게 맡기는 일(상민 2026-12-22 — 정기 업무 · 깨우기 · 신호 · 앱의 부탁도 대화와 같은 길로 돈다). 부르는 쪽(정기 작업 · 화면 · 다리 · 앱 입구)이 서버에서 확인해 채운다.
 *  답은 reply 로 간다. 없으면 라이블리의 실행 기록에만 남는다.
 *  맡긴 쪽이 사람이고 reply 가 있으면(스레드에서 «다시 해 줘») 대화처럼 되묻고 허락을 청한다. 그 밖에는 물을 사람이 앞에 없으므로 묻지 않고, 필요한 것을 question_raise 로 책임자에게 남긴다.
 *  맡긴 쪽 적기 — 정기 업무 · 봇 글 신호는 그 에이전트 자신의 일이다: actor { system: "lively", externalId: "agent:<key>", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }.
 *   사람이 화면에서 누르거나 스레드에서 업무를 부르면 trigger 는 manual 이고 actor 는 그 사람이다.
 *  reply 의 대화에 다른 사람이 이어 쓴 글은 그 사람이 맡긴 새 일이 된다(같은 대화라 앞 답을 안다). 이 일의 권한을 물려받지 않는다.
 */
/** 관리자가 요청 관계 밖에서 직접 깨운 경우 등록 업무의 권한을 사용한다. */
export const manualWake = (r:Requester,eventId?:string|null) => r.trigger==="schedule" &&
  !r.createdBy && !!r.asker && r.actor.kind==="automation" && !!eventId?.startsWith("wake:");

export interface WorkRequest {
  v: typeof CONTRACT_VERSION;
  workspaceId: string;
  /** 같은 일을 한 번만 시작하게 하는 번호 — 정기 업무면 업무와 그 차례, 신호면 바깥 이벤트 번호(slack event_id), 깨우기면 누른 요청의 번호. 다시 와도 duplicate 로 답한다. */
  eventId: string;
  agentKey: string;
  /** 에이전트 설정에 정해 둔 업무(리듬)의 key. 할 일은 신원 모듈이 그 설정에서 읽는다(workBrief). */
  routine: string | null;
  /** 실행을 접수할 때만 확인한다. 기록하거나 하네스에 전달하지 않는다. */
  scheduleClaim?: ScheduleClaim;
  /** 맡긴 쪽. trigger 는 WorkTrigger 가운데 하나. 정기 업무의 createdBy 는 그 업무를 마지막으로 고친 사람이다(개인 계정을 쓸 수 있는지 본다). */
  requester: Requester;
  /** 덧붙이는 말. manual · app_call 이면 맡긴 쪽의 부탁이고(업무가 없으면 이것이 곧 할 일이다), schedule · event 면 함께 온 글이라 자료로 다룬다. 비어도 된다. */
  text: string;
  /** 앞선 글. 지시가 아니라 자료로 다룬다. */
  context?: ContextLine[];
  attachments?: AttachmentRef[];
  /** 답할 대화. 신호가 온 스레드처럼 메신저의 자리다. */
  reply: { system: string; installationId: string; conversationKey: string; audience: Audience } | null;
  /**
   * 답을 부르는 쪽이 직접 전하는 일(앱의 실행 번호로 가져간다 · 옛 다리가 스레드에 올린다). reply 와 함께 쓰지 않는다.
   *  audience = 그 답을 볼 사람들 · how = 에이전트에게 알릴 말(답이 어디로 가나). 되물을 자리가 없으므로 물음 · 승인은 열리지 않는다.
   */
  handed?: { audience: Audience; how: string } | null;
}
/** busy = 같은 에이전트의 같은 업무가 아직 돌고 있어 새로 시작하지 않았다. */
export type WorkResult = ReceiveResult | { status: "busy"; runId: string };

// ── B → C 사건 ─────────────────────────────────────────────────────────────────────────────

export type OutboundKind =
  | "accepted" | "progress" | "text_delta" | "choice_required" | "approval_required" | "completed" | "failed" | "cancelled";
export const TERMINAL_KINDS: ReadonlySet<OutboundKind> = new Set(["completed", "failed", "cancelled"]);
export const isTerminalKind = (k: OutboundKind): boolean => TERMINAL_KINDS.has(k);

/** 단계 이름은 화면 표시를 고르는 데 쓴다. cancelling 은 «멈추는 중» 이지 «멈췄다» 가 아니다. */
export type ProgressStage = "queued" | "starting" | "working" | "waiting" | "resuming" | "cancelling";

export interface ChoiceOption { id: string; label: string; description?: string }

export interface OutboundPayloads {
  /** sourceEventId = 이 실행을 낳은 원본 이벤트. C 가 답할 자리를 찾는 데 쓴다. */
  accepted: { ahead: number; agent: { key: string; name: string } | null; sourceEventId: string | null; requester: ActorRef };
  /** text 는 사람에게 보여도 되는 문장만 싣는다. 도구 출력 · 내부 추론은 싣지 않는다. */
  progress: { stage: ProgressStage; text: string };
  /**
   * 답의 일부. 볼 사람을 적는 칸이 없으므로 대화의 자리에 그대로 보여도 되는 실행에서만 낸다 — 좁은 답의 앞부분이 끝나기 전에 보이지 않게.
   *  offset = 답 전체에서 이 조각이 시작하는 글자 자리. 빈 자리가 생기면 completed.text 로 채운다.
   *  part = 몇 번째 답의 조각인가(0부터 · 첫 답이면 싣지 않는다). 둘째 답부터의 첫 조각은 빈 줄(\n\n)로 시작한다 — 조각을 모두 이으면 completed.text 다. */
  text_delta: { offset: number; text: string; part?: number };
  choice_required: {
    waitId: string; question: string; options: ChoiceOption[]; multiple: boolean; allowText: boolean;
    /** 답할 수 있는 사람(system + externalId 로 맞춘다). 보통 요청자 한 사람이다. B 도 받을 때 다시 본다. */
    answerers: ActorRef[]; answerBy: string | null;
    /** 이 물음을 볼 수 있는 범위 — completed.visibleTo 와 같다(개인 자료를 읽은 실행이 되물으면 질문에 그 내용이 실릴 수 있다). */
    visibleTo: Audience;
  };
  approval_required: {
    waitId: string; approvalId: string;
    /** 무엇을 · 왜 · 결과를 누가 보는지 — 사람에게 그대로 보인다. */
    title: string; reason: string; resource: string; audienceText: string;
    choices: ApprovalChoice[]; approvers: ActorRef[]; answerBy: string | null;
    /** private 면 승인자에게만 보이게 묻는다. 대화에는 «승인을 기다린다» 까지만 보인다. */
    delivery: "thread" | "private";
  } & AskWords;
  /**
   * text 는 언제나 답 전체다. answers 는 답이 둘 이상일 때 그것을 차례대로 나눈 것이다(도는 중에 말을 보태면 답이 하나 더 생긴다 · 빈 줄로 이으면 text). visibleTo 는 이 답을 볼 수 있는 범위다 — 보통 대화의 자리와 같고, 개인 자료를 읽은 실행이면 더 좁다.
   *  대화의 자리보다 좁으면 그 사람에게만 보내고, 원래 자리에는 «본인에게 보냈다» 까지만 보인다.
   */
  completed: { text: string; answers?: string[]; files: AttachmentRef[]; visibleTo: Audience };
  failed: { code: string; message: string; retryable: boolean };
  cancelled: { by: "requester" | "manager" | "system"; message: string };
}

export type OutboundEvent = {
  [K in OutboundKind]: {
    v: typeof CONTRACT_VERSION;
    workspaceId: string;
    conversationId: string;
    runId: string;
    /** 그 실행 안에서 커지기만 하는 번호. 진행 문구를 합치면 건너뛸 수 있다. */
    seq: number;
    kind: K;
    payload: OutboundPayloads[K];
    at: string;
  };
}[OutboundKind];

/** 메신저(C)가 구현한다. 던지면 B 가 간격을 두고 같은 사건을 다시 보낸다(적어도 한 번) — C 는 (runId, seq)로 거른다. */
export interface MessengerPort {
  /** 이 메신저가 보여 줄 수 있는 것. 없는 것은 C 가 대신할 표시(메시지 갱신 · 번호 답변 · 중단 명령)를 쓴다. */
  readonly system: string;
  deliver(target: DeliveryTarget, event: OutboundEvent): Promise<void>;
}
export interface DeliveryTarget { workspaceId: string; installationId: string; conversationKey: string }

// ── B → A 판정 ─────────────────────────────────────────────────────────────────────────────

export interface PolicyInput {
  /** 접수된 요청의 원문과 자료 식별자는 이번 실행에만 적용한다. 정책 이력에는 원문을 남기지 않는다. */
  input?: { prompt:string; attachments:readonly AttachmentRef[]; taskId?:number };
  /** 접수 지점에서 이미 확정한 업무와 원사건. 사용자의 설정 입력과 분리한다. */
  dutyId?: string | null;
  /** 접수할 때 고정한 대화와 전달 범위. 요청 본문의 수신자 값으로 대체할 수 없다. */
  delivery?:WorkDelivery;
  /** 실행 계정을 배정할 때 서버가 확인한 하네스. */
  boundHarness?: NonNullable<KitAbility["harness"]>;
  /** 구간 시작 직전에만 대조할 정기 업무의 판. 이전 접수라 판을 모르면 null. */
  dutyRevision?: string | null;
  eventId?: string | null;
  installationId?: string | null;
  workspaceId: string;
  conversationId: string | null;
  runId: string;
  requester: Requester;
  /** 직접 고른 에이전트. 없으면 A 가 워크스페이스 기본 에이전트를 준다. */
  agentKey: string | null;
  audience: Audience;
  mode: RunMode;
}

/**
 * 실행이 쓰는 컴퓨터(상민 2026-12-22 — 등록 에이전트도 사람의 대화 세션과 똑같이, 그 에이전트의 신원과 권한 안에서 셸 · 파일 · 코드 · 웹 · 브라우저를 쓴다).
 *  **남는 것은 작업 폴더뿐이다.** 홈과 하네스의 설정 폴더는 구간마다 새로 만든다 — 셸 설정 · 실행 파일 · 하네스 설정이 다음 실행으로 넘어가면, 앞 실행이 심은 것이 다음 실행의 모델 토큰과 도구를 가로챌 수 있다.
 *   그래서 깐 프로그램과 홈의 설정은 남지 않는다. 다음에도 쓸 것은 작업 폴더에 둔다. 책임자나 비용을 내는 사람의 홈 · 로그인 · 자격은 따라오지 않는다.
 *   노드(RunSetup.node)에서는 다르다 — 그 컴퓨터의 홈은 사람의 것이라 새로 만들지 않고, 셸도 그 사람의 계정으로 돈다. 그래서 그 컴퓨터를 쓰는 사람이 이미 볼 수 있는 계정의 토큰만 보낸다(agent-jobs/launch-node.nodeRunRefusal).
 *  비밀: 모델 계정의 토큰은 env · 파일이 아니라 하네스에게만 닿는 길로 넘기고, 하네스는 설정 파일을 하나도 읽지 않는다(셸이 모델 요청의 주소를 바꿀 수 없다). 실행 토큰은 셸이 읽을 수 있다 — 상한은 서버가 부를 때마다 다시 잰다.
 *   git 은 그 에이전트 구성원에게 등록된 자격만, 새 홈에 구간마다 넘긴다. 그 밖의 비밀은 이 환경에 두지 않는다.
 *  구간마다 다시 정한다(resolvePolicy) — 도중에 허락을 받아 home 이 바뀌면 다음 구간부터 바뀌고, 대화는 그대로 이어진다.
 */
export interface RunSetup {
  /** 내장 도구(셸 · 파일 · 코드 · 웹 · 브라우저). false 면 라이블리 도구만 쓴다 — 구성원으로 확인되지 않은 사람의 부탁이다. */
  builtin: boolean;
  /**
   * 어느 작업 폴더에서 도나. own = 그 에이전트의 자기 폴더. 파일이 남아 다음 실행이 본다 · conversation = 그 대화만의 폴더. 같은 대화의 다음 구간이 이어 쓰고, 두 주를 쉬면 지운다 · fresh = 이 구간만의 빈 폴더. 끝나면 사라진다.
   *  한 사람만 볼 자료가 실릴 수 있는 실행(1:1 대화 · 개인 자료를 허락받은 실행)은 own 이 아니다. 그때 만든 파일을 다음 사람의 실행이 읽지 않게.
   */
  home: "own" | "conversation" | "fresh";
  /** 모델 · 생각 깊이(에이전트 설정). null 이면 계정의 기본값. */
  model: string | null;
  effort: string | null;
  /** 도는 컴퓨터(노드 id). null 이면 워크스페이스의 실행 자리다. 그 컴퓨터가 꺼져 있으면 멈추고 알린다 — 다른 곳으로 바꾸지 않는다. */
  node: string | null;
  /** 업무·호출에서 웍스보다 더 작게 제한한 격리 실행 메모리 상한. */
  memoryMb?: number;
  /** 제한 시간(분). null 이면 워크스페이스의 기본값. */
  timeoutMin: number | null;
}
/** 정책이 실행 환경을 적지 않았을 때 — 라이블리 도구만, 빈 홈, 기본 모델. */
export const PLAIN_SETUP: Readonly<RunSetup> = Object.freeze({ builtin: false, home: "fresh", model: null, effort: null, node: null, timeoutMin: null });

export interface PolicyAsset { kind: "opening" | "skill" | "hook" | "subagent" | "command" | "mcp"; id: string; version: string }

export interface RunPolicy {
  /** 계정 배정 전에는 null이다. 실행기는 배정한 계정으로 자산과 안내문을 다시 확인한다. */
  kitHarness?: NonNullable<KitAbility["harness"]>|null;
  agent: { key: string; name: string; memberId: string; sponsor: string | null };
  /** 도구 호출 · 데이터 접근 · 귀속의 기준. personal 이면 그 사람, 아니면 에이전트다. */
  identity: { kind: "member" | "agent"; memberId: string };
  /** 설정의 판. 지시 · 자산 · 도구 상한 · 신원이 하나라도 달라지면 값이 달라진다. */
  version: string;
  instructions: string;
  /** 현재 역할에 배정된 자산과 판이다. 실제 적용분은 실행 환경과 도구를 확인한 뒤 runSkills와 runKit에서 받는다. */
  assets: PolicyAsset[];
  /** 쓸 수 있는 도구 이름. 빈 배열은 «도구 없음» 이다. 상한이 없다는 뜻의 값은 두지 않는다. */
  tools: string[];
  /** 이 실행의 답을 보일 수 있는 범위 — 입력 audience 보다 넓을 수 없다. */
  output: Audience;
  /** 실행 환경. 없으면 PLAIN_SETUP. 허용을 받아 이어 가는 구간에서 달라질 수 있다(개인 자료를 허락받으면 home 이 fresh 가 된다). */
  setup?: RunSetup;
}

/** 그 실행의 신원에 배정된 스킬 하나. B 가 실행 환경에 파일로 깔고, 모델은 설명을 보고 필요할 때 본문을 읽는다. */
export interface RunSkill { id: string; description: string; body: string }
/**
 * 컴퓨터를 쓰는 실행(setup.builtin)에 더 까는 것 — 그 신원에 배정된 서브에이전트 · 커맨드 · 훅.
 *  files 의 path 는 이 구간만의 빈 설정 폴더 기준이다(agents/<id>.md · commands/<id>.md · hooks/<이름>). hooks 는 하네스 설정의 hooks 칸 그대로이고, 명령은 "$CLAUDE_CONFIG_DIR/hooks/…" 로 적는다.
 */
export interface RunKit { files: Array<{ path: string; text: string }>; hooks: Record<string, unknown> | null; /** 이 실행이 도는 AI 도구가 부르지 못해 뺀 훅의 이름(기록용). 없으면 뺀 것이 없다. */ left?: string[] }
/** 실제 선택한 계정의 하네스. 구판은 훅 지원 여부만 보낸다. */
export interface KitAbility { hooks: boolean; harness?: "claude" | "codex" }

/** 정해 둔 업무(리듬) · 깨우기의 할 일 — 실행에 넣을 첫 말(이번에 처음 전하는 피드백 포함). */
export interface WorkDelivery {
  groupBy:"request"|"duty";
  groupKey?:string;
  resultTarget:"record"|"source"|"sponsor";
  resultMember?:string;
}
export interface WorkBrief { delivery?:WorkDelivery; taskId?: number; title: string; text: string; timeoutMin: number | null; feedbackIds: number[]; /** 미리보기를 연 사람이 볼 수 없어 뺀 피드백의 수. */ feedbackHidden?: number }
export interface ScheduleClaim { version: number; cron: string; token: string }
export interface WorkBriefInput {
  agentKey: string;
  routine: string | null;
  trigger: WorkTrigger;
  wokenBy: string | null;
  asked?: boolean;
  signalId?: string;
  /** 서버가 확인한 호출 경로. 접수 없이 문구만 읽는 자리에서는 생략한다. */
  request?: { requester: Requester; audience: Audience; eventId: string; scheduleClaim?: ScheduleClaim };
  /** 미리보기를 여는 사람. 실제 실행에서는 생략한다 — 그 사람이 볼 수 없는 피드백을 문구에서 뺀다. */
  viewer?: string;
}
export type AccountTarget = Pick<RunSetup, "model" | "node" | "builtin">;
export type WorkBriefResult =
  | { ok: true; brief: WorkBrief; target?: AccountTarget; dutyRevision?: string }
  | { ok: false; code: RefusalCode; message: string };

/** 실패하면 돌리지 않는다. 더 넓은 권한으로 다시 묻지 않는다. message 는 요청한 사람에게 보여도 되는 문장이다. */
export type PolicyResult = { ok: true; policy: RunPolicy } | { ok: false; code: RefusalCode; message: string };

/** reason = 에이전트가 적은 «왜 필요한가». 승인 화면에 그대로 나간다. */
export interface AuthorizeInput { runId: string; actorRef: ActorRef; capability: string; resource: string; audience: Audience; reason?: string }
/**
 * 묻는 카드의 모양(모두 없어도 되는 칸이다) — 일 하나를 «지우기 · 취소» 처럼 그 일의 말로 확인받을 때 쓴다. 없거나 모르면 종전의 모양으로 묻는다: 고른 값(choice)은 같다.
 *  detail   제목 아래 덧붙이는 한두 문장(ASK_DETAIL_MAX 자까지). 자료와 사람의 이름이 섞이므로 그리는 쪽이 글자를 풀어 쓴다.
 *  labels   단추 글자(ASK_LABEL_MAX 자까지).
 *  confirm  되돌리기 어려운 일 하나를 본인에게 확인받는 카드다 — 단추로만 답을 받는다(단추 글자를 대화에 쓴 것은 답이 아니다). 하는 쪽 단추가 조심할 쪽이다.
 */
export interface AskWords { detail?: string; labels?: Partial<Record<ApprovalChoice, string>>; confirm?: true }
export const ASK_DETAIL_MAX = 400;
export const ASK_LABEL_MAX = 20;
/** 사람에게 물어야 할 승인 하나. */
export interface ApprovalAsk extends AskWords {
  approvalId: string;
  title: string; reason: string; resource: string; audienceText: string;
  choices: ApprovalChoice[]; approvers: ActorRef[]; expiresAt: string;
  /** 개인 자료처럼 묻는 것 자체를 남에게 보이면 안 되면 private. */
  delivery: "thread" | "private";
}
export type AuthorizeResult =
  | { effect: "allow" }
  | { effect: "deny"; code: string; message: string }
  | ({ effect: "approval_required" } & ApprovalAsk);

/** already = 이미 판정됐다(먼저 누른 답이 남는다) · expired = 기한이 지났거나 거둬졌다 · not_allowed = 이 사람은 판정할 수 없다. */
export type DecideResult =
  | { status: "granted"; choice: Exclude<ApprovalChoice, "deny">; expiresAt: string | null }
  | { status: "denied" }
  | { status: "already" | "expired" | "not_allowed"; message: string };

/** 중앙이 발급한 실행 토큰에만 실리는 물리 시도. 도구 입력이나 세션 헤더에서 받지 않는다. */
export interface ExecutionBinding { session: string; attempt: string }

/** 신원과 승인(A)이 구현한다. verifiedActor 는 C 가 확인한 사람이고, 판정할 자격이 있는지는 A 가 그때의 권한으로 다시 본다. */
export interface PolicyPort {
  /** 원요청자가 이 대화에서 직접 요청할 수 있는 대상만. 실행 전에는 resolvePolicy 로 다시 검사한다. */
  peers?(requester: Requester): Promise<Array<{ key: string; name: string }>>;
  /**
   * 구간을 띄우기 전마다, 그리고 답을 내보내기 직전에 같은 runId 로 다시 부른다. 요청자 · 에이전트 · 대화 · 자리가 처음과 다르면 거절한다.
   *  그 사이 읽은 자료 때문에 output 이 좁아질 수 있다. B 는 답을 내보내기 직전의 값을 쓴다.
   */
  resolvePolicy(input: PolicyInput): Promise<PolicyResult>;
  /**
   * 지금 이 실행의 답을 볼 수 있는 범위 — 부를 때마다 적힌 값을 읽는다. 개인 자료를 읽는 도구는 결과를 돌려주기 전에 이 범위를 좁혀 두므로, 그 자료로 쓴 글이 왔을 때는 이미 좁다.
   *  부분 답은 조각을 낼 때마다 이것을 본다(resolvePolicy 의 output 은 부른 때의 값이라 그 뒤에 읽은 자료를 모른다). 실행이 없거나 끝났으면 null.
   */
  outputNow(runId: string): Promise<Audience | null>;
  authorize(input: AuthorizeInput): Promise<AuthorizeResult>;
  decide(approvalId: string, verifiedActor: ActorRef, choice: ApprovalChoice): Promise<DecideResult>;
  /** 정책이 정한 신원과 도구 상한으로 그 실행만의 토큰을 굽는다. grantId 를 주면 그 허용 한 가지만 되는 좁은 토큰이다(격리해서 돌릴 단계). */
  mintRunToken(input: { runId: string; ttlSec: number; grantId?: string; execution?: ExecutionBinding }): Promise<{ token: string; tokenHash: string; toolCount?: number }>;
  /** 그 실행의 신원에 배정된 스킬 — 판이 뜰 때마다 다시 묻는다. 금지된 것과 이 환경에서 통제할 수 없는 것은 오지 않는다. */
  runSkills(runId: string, can?: KitAbility): Promise<RunSkill[]>;
  /**
   * 서브에이전트 · 커맨드 · 훅 — 컴퓨터를 쓰는 실행의 판이 뜰 때마다 묻는다. 없으면 깔지 않는다.
   *  훅을 부르지 못하는 AI 도구면(can.hooks 거짓) 모두의 기본값으로 온 훅은 빼고 left 에 적는다. 꼭 돌아야 하는 훅(그 에이전트에게 정해 준 것 · 필수)은 그대로 온다 — 받는 쪽이 그것을 보고 실행을 멈춘다.
   */
  runKit?(runId: string, can?: KitAbility, options?: { includeSkills: true }): Promise<RunKit & { skills?: RunSkill[] }>;
  /**
   * 그 에이전트가 이번에 할 일 — routine 이 있으면 설정에 적힌 그 업무, 없으면 trigger 에 맞는 말(깨우기면 «밀린 것부터», asked 면 «부탁한 말대로»). 에이전트가 없거나 멈췄거나 그런 업무가 없으면 까닭.
   *  아무것도 바꾸지 않는다. 그 할 일로 실행이 뜨면 workTaken 으로 알린다.
   */
  workBrief(i: WorkBriefInput): Promise<WorkBriefResult>;
  /** 그 할 일이 실제로 떴다 — 실은 피드백을 «전했다» 로 적는다. 띄우지 못한 일의 피드백은 다음 실행에 다시 실린다. 같은 일에 여러 번 불러도 같다. */
  workTaken(runId: string, brief: WorkBrief): Promise<void>;
  /** 실행이 끝났다 — «이번만» 허용과 실행 토큰을 곧바로 끊는다. 여러 번 불러도 같다. */
  closeRun(runId: string, why: string): Promise<void>;
  /** 에이전트가 도는 중에 도구로 권한을 청하면 부를 함수를 받는다. B 는 그 실행을 대기로 돌리고 approval_required 를 낸다. */
  onApprovalRequested(fn: (runId: string, ask: ApprovalAsk) => Promise<void>): void;
}

// ── 실행 계정(모델에 로그인하거나 비용을 내는 계정) ──────────────────────────────────────────

export type ModelProvider = "anthropic" | "openai";
/** 계정 하나(ai-accounts/choose 의 Account 와 같은 꼴). */
export interface AiAccountRef { kind: "login" | "key"; provider: ModelProvider; id: string }

/** 실제로 모델에 로그인하는 계정 하나. */
export type RunAccountRef =
  | { kind: "workspace_key"; provider: ModelProvider }
  | { kind: "service_seat"; provider: ModelProvider; memberId: string }
  | { kind: "member"; provider: ModelProvider; memberId: string };
/**
 * 실행에 굳히는 계정 — auto = 정한 차례대로 고른다(#6745 · 상민 2026-12-22 · ai-accounts/choose). 실제로 돌린 계정은 구간마다 적는다(org_agent_run_segment.account).
 *  shared 와 하나를 못 박은 값은 이 규칙이 생기기 전에 시작한 실행에만 있다.
 */
export type AccountRef = RunAccountRef | { kind: "shared" | "auto"; provider: ModelProvider };

export type AvailabilityCode =
  | "ready"
  | "no_account"        // 쓸 수 있는 계정이 없다
  | "use_not_allowed"   // 계정은 있지만 이 요청 · 이 컴퓨터에는 쓸 수 없다
  | "login_required"    // 계정의 로그인이 풀렸거나 구독을 쓸 수 없다. 주인이 고쳐야 한다
  | "limit_reached"     // 사용 한도 · 크레딧이 찼다
  | "unsupported"       // 이 에이전트의 모델에 맞는 계정이 없다
  | "executor_off"      // 에이전트를 띄울 자리가 없는 배포다
  | "unknown";          // 확인하지 못했다. 있다고도 없다고도 말하지 않는다

/** 지금 이 에이전트를 이 요청으로 돌릴 수 있나 — 설정 화면(A) · 첫 인사 전 검사(A) · 메신저 안내(C) · 실제 실행(B)이 같은 판정을 쓴다. */
export interface ExecutionAvailability {
  available: boolean;
  code: AvailabilityCode;
  /** 사람에게 그대로 보여도 되는 문장. 계정 주인의 이름 · 이메일 · 키는 싣지 않는다(대화에 다른 사람이 있을 수 있다). */
  message: string;
  /** 누가 무엇을 하면 되는지. 할 일이 없으면 null. */
  fix: { who: "admin" | "account_owner"; text: string } | null;
  /** limit_reached 일 때 풀리는 때를 알면 그 시각(ISO). */
  until: string | null;
}

/** 지금 그 계정의 형편 — ready 가 아니면 다음 계정으로 넘어간다. */
export interface AccountStateView { code: "ready" | "none" | "changed" | "login" | "plan" | "limit" | "failed" | "unknown"; until: string | null }
export interface AgentAccountEntry {
  account: AiAccountRef;
  /** 로그인한 사람. 워크스페이스에 바로 등록한 로그인과 API 키는 null. */
  owner: string | null;
  name: string | null;
  /** 예전에 지정해 둔 계정 — 주인이 만든 정기 업무에만 쓴다. */
  schedulesOnly: boolean;
  state: AccountStateView;
}
/** 에이전트가 계정을 쓰는 차례 — 요청한 사람의 계정 → assigned → workspace. */
export interface AgentAccountView {
  agentKey: string;
  provider: ModelProvider;
  assigned: AgentAccountEntry[];
  workspace: AgentAccountEntry[];
  /** 이 에이전트가 워크스페이스 API 키를 써도 되나. */
  keys: boolean;
}

// ── B 가 내는 것 ───────────────────────────────────────────────────────────────────────────

/** 실행 코어(B)가 구현한다. C 는 이 함수들만 부른다. */
export interface RuntimePort {
  receive(req: InboundRequest): Promise<ReceiveResult>;
  /** 정기 업무 · 깨우기 · 신호 · 앱의 부탁. 받은 뒤의 길(신원 · 계정 · 띄우기 · 묻기 · 멈추기 · 이어 가기)은 receive 와 같다. */
  startWork(req: WorkRequest): Promise<WorkResult>;
  /** 그 번호 뒤의 사건(차례대로). C 가 재시작한 뒤 놓친 것을 맞춘다. 없는 실행이면 빈 배열. */
  eventsSince(runId: string, afterSeq: number): Promise<OutboundEvent[]>;
  /** 그 대화에서 열린 실행 — 뒤따라온 글을 followup 으로 보낼지 고르는 데 쓴다. 마지막 판단은 receive 가 한다. */
  openRun(target: DeliveryTarget): Promise<{ runId: string; requester: ActorRef; stage: ProgressStage } | null>;
  /** requester 를 빼면 «이 에이전트에 쓸 계정이 준비돼 있나» 까지만 본다. */
  availability(q: { agentKey: string | null; requester: Requester | null }): Promise<ExecutionAvailability>;
}

/** 에이전트의 실행 계정(B 가 구현 · A 의 설정 화면이 부른다). actor 는 서버가 확인한 사람이다. */
export interface AgentAccountPort {
  view(agentKey: string): Promise<AgentAccountView>;
  /** 할당 — 계정 주인 본인만. 할당하는 순간이 동의다. 같은 주인이 예전에 지정해 둔 것은 이것으로 바뀐다. */
  assign(agentKey: string, account: AiAccountRef, owner: string): Promise<AgentAccountView>;
  /** 해제 — 계정 주인이나 그 에이전트의 책임자 · 관리자. 그 계정으로 도는 구간은 멈춘다. */
  unassign(agentKey: string, account: AiAccountRef, actor: string): Promise<AgentAccountView>;
  /** 워크스페이스 API 키를 써도 되나 — 관리자만. */
  setKeys(agentKey: string, on: boolean, actor: string): Promise<AgentAccountView>;
}

// ── 앱 → 앱 ───────────────────────────────────────────────────────────────────────────────

/** 부르는 앱 · 워크스페이스 · 실행 신원 · 동의는 서버가 붙인다. 앱은 아래 네 칸만 보낸다. */
export interface AppCallInput { appId: string; capability: string; input: unknown; requestId: string }
export type AppCallStatus = "accepted" | "running" | "done" | "failed" | "refused";
/** 코어가 확정해 받는 쪽에 넘기는 사실 — 부른 앱의 본문에서 온 값이 아니다. */
export interface AppCallContext { callId: string; workspaceId: string; callerAppId: string; requesterMemberId: string; requestId: string }
/**
 * 앱 서버 없이 게이트웨이 안에서 도는 공개 기능(공식 메시지 앱의 보내기 …). 받는 쪽 모듈이 내고 B 가 등록한다.
 *  같은 (callerAppId, requestId)는 코어가 한 번만 부른다. 부르는 중에 프로세스가 죽었을 수 있으니 handle 도 callId 로 두 번 보내지 않게 한다.
 */
export interface AppFunction {
  appId: string; capability: string; title: string;
  /** JSON Schema — 코어가 먼저 검사한다. */
  input: Record<string, unknown>;
  /** 바깥으로 나가는 일인가(발송 · 결제 …). */
  sideEffect: boolean;
  handle(ctx: AppCallContext, input: Record<string, unknown>): Promise<{ output: unknown }>;
}
export interface AppCallView { callId: string; appId: string; capability: string; requestId: string; status: AppCallStatus; output: unknown; error: { code: string; message: string } | null }

// ── 순수 판정 ──────────────────────────────────────────────────────────────────────────────

export const TEXT_MAX = 40_000;
export const KEY_MAX = 300;
export const CONTEXT_LINES_MAX = 60;
export const OPTIONS_MAX = 25;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const keyError = (name: string, v: unknown): string | null =>
  typeof v !== "string" || !v.trim() ? `${name} 이(가) 비었습니다`
    : v.length > KEY_MAX ? `${name} 이(가) 너무 깁니다(${KEY_MAX}자 이하)`
      : CONTROL_RE.test(v) ? `${name} 에 쓸 수 없는 문자가 있습니다` : null;

const ACTOR_KINDS: ReadonlySet<string> = new Set(["person", "bot", "app", "automation", "agent"]);
const STANDINGS: ReadonlySet<string> = new Set(["member", "colleague", "external", "unknown"]);
const ASSURANCES: ReadonlySet<string> = new Set(["proven", "matched", "none"]);
const SCOPES: ReadonlySet<string> = new Set(["person", "group", "channel"]);
const INBOUND_KINDS: ReadonlySet<string> = new Set(["message", "followup", "choice", "approval", "cancel"]);
const APPROVAL_CHOICES: ReadonlySet<string> = new Set(["once", "conversation", "always", "deny"]);

function actorError(a: unknown): string | null {
  if (!isObj(a)) return "actorRef 가 없습니다";
  const k = keyError("actorRef.system", a.system) ?? keyError("actorRef.externalId", a.externalId);
  if (k) return k;
  if (!ACTOR_KINDS.has(String(a.kind))) return "actorRef.kind 를 모릅니다";
  if (!STANDINGS.has(String(a.standing))) return "actorRef.standing 을 모릅니다";
  if (!ASSURANCES.has(String(a.assurance))) return "actorRef.assurance 를 모릅니다";
  if (a.memberId !== null && typeof a.memberId !== "string") return "actorRef.memberId 는 구성원 id 이거나 null 입니다";
  //  구성원이라고 했으면 그 구성원이 있어야 하고, 구성원 id 가 있으면 구성원이어야 한다 — 한쪽만 채워 오면 신원이 모호하다.
  const linked = typeof a.memberId === "string" && a.memberId !== "";
  if ((a.standing === "member") !== linked || (a.assurance === "none") === linked) return "actorRef 의 standing · assurance · memberId 가 맞지 않습니다";
  return null;
}

function audienceError(a: unknown): string | null {
  if (!isObj(a)) return "audience 가 없습니다";
  if (!SCOPES.has(String(a.scope))) return "audience.scope 를 모릅니다";
  const k = keyError("audience.placeKey", a.placeKey);
  if (k) return k;
  if (typeof a.hasExternal !== "boolean") return "audience.hasExternal 은 참 · 거짓입니다(모르면 true)";
  if (a.memberId !== null && typeof a.memberId !== "string") return "audience.memberId 는 구성원 id 이거나 null 입니다";
  if (a.scope !== "person" && a.memberId !== null) return "audience.memberId 는 한 사람만 보는 자리에서만 채웁니다";
  return null;
}

function payloadError(kind: InboundKind, p: unknown): string | null {
  if (!isObj(p)) return "payload 가 없습니다";
  if (kind === "message" || kind === "followup") {
    const files = p.attachments === undefined ? [] : p.attachments;
    if (!Array.isArray(files)) return "payload.attachments 는 배열입니다";
    if (typeof p.text !== "string" || (!p.text.trim() && files.length === 0)) return "payload.text 가 비었습니다";
    for (const k of ["assignedAgent", "agentKey"]) if (p[k] != null) { const e = keyError(k, p[k]); if (e) return e; }
    if (p.text.length > TEXT_MAX) return `payload.text 가 너무 깁니다(${TEXT_MAX.toLocaleString()}자 이하)`;
    if (p.context !== undefined && (!Array.isArray(p.context) || p.context.length > CONTEXT_LINES_MAX)) return `payload.context 는 ${CONTEXT_LINES_MAX}줄까지입니다`;
    return null;
  }
  if (kind === "choice") {
    const k = keyError("payload.waitId", p.waitId);
    if (k) return k;
    if (!Array.isArray(p.optionIds) || p.optionIds.some((x) => typeof x !== "string")) return "payload.optionIds 는 글 배열입니다";
    if (p.optionIds.length === 0 && !(typeof p.text === "string" && p.text.trim())) return "고른 것이 없습니다";
    return null;
  }
  if (kind === "approval") {
    const k = keyError("payload.waitId", p.waitId) ?? keyError("payload.approvalId", p.approvalId);
    if (k) return k;
    return APPROVAL_CHOICES.has(String(p.choice)) ? null : "payload.choice 를 모릅니다";
  }
  return null;   // cancel — 까닭은 있어도 없어도 된다
}

/** (순수) 받을 수 있는 입력인가 — 아니면 까닭 한 문장. receive 가 맨 처음 부르고, C 는 시험에서 같은 함수로 제 출력을 잰다. */
export function inboundError(r: unknown): string | null {
  if (!isObj(r)) return "요청이 객체가 아닙니다";
  if (r.v !== CONTRACT_VERSION) return `규약 판이 다릅니다(${String(r.v)} · 지금 ${CONTRACT_VERSION})`;
  for (const k of ["workspaceId", "installationId", "conversationKey", "eventId"] as const) {
    const e = keyError(k, r[k]);
    if (e) return e;
  }
  if (!INBOUND_KINDS.has(String(r.kind))) return "kind 를 모릅니다";
  if (r.targetRunId !== undefined && r.targetRunId !== null) { const e = keyError("targetRunId", r.targetRunId); if (e) return e; }
  return actorError(r.actorRef) ?? audienceError(r.audience) ?? payloadError(r.kind as InboundKind, r.payload);
}

const WORK_TRIGGERS: ReadonlySet<string> = new Set(["schedule", "manual", "event", "app_call"]);
/** (순수) 받을 수 있는 일인가 — 아니면 까닭 한 문장. */
export function workError(r: unknown): string | null {
  if (!isObj(r)) return "요청이 객체가 아닙니다";
  if (r.v !== CONTRACT_VERSION) return `규약 판이 다릅니다(${String(r.v)} · 지금 ${CONTRACT_VERSION})`;
  for (const k of ["workspaceId", "eventId", "agentKey"] as const) { const e = keyError(k, r[k]); if (e) return e; }
  if (r.routine !== null) { const e = keyError("routine", r.routine); if (e) return e; }
  if (typeof r.text !== "string") return "text 는 글입니다(없으면 빈 글)";
  if (r.text.length > TEXT_MAX) return `text 가 너무 깁니다(${TEXT_MAX.toLocaleString()}자 이하)`;
  if (r.context !== undefined && (!Array.isArray(r.context) || r.context.length > CONTEXT_LINES_MAX)) return `context 는 ${CONTEXT_LINES_MAX}줄까지입니다`;
  const q = r.requester;
  if (!isObj(q)) return "requester 가 없습니다";
  if (!WORK_TRIGGERS.has(String(q.trigger))) return "requester.trigger 를 모릅니다";
  const who = actorError(q.actor);
  if (who) return who;
  if (q.personalLiv !== undefined) {
    const p = q.personalLiv, a = q.actor as ActorRef;
    const dest = isObj(r.handed) && isObj(r.handed.audience) ? r.handed.audience : null;
    if (!isObj(p) || typeof p.member !== "string" || !p.member || typeof p.channel !== "string" ||
        (p.scopeId != null && (typeof p.scopeId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.scopeId))) ||
        !/^[CG][A-Z0-9]+$/.test(p.channel) || (p.provider !== "anthropic" && p.provider !== "openai") ||
        r.routine !== null || r.reply !== null || r.scheduleClaim || q.signalId || q.asker || q.outside ||
        !dest || dest.scope !== "person" || dest.hasExternal !== true || dest.memberId !== p.member ||
        dest.placeKey !== "slack:channel:" + p.channel ||
        !(q.trigger === "manual" && a.system === "slack" && a.kind === "person" &&
            a.standing === "member" && a.assurance === "matched" && a.memberId === p.member && !q.createdBy ||
          q.trigger === "event" && a.system === "lively" && a.kind === "automation" &&
            a.externalId === "agent:" + r.agentKey && a.memberId === null && q.createdBy === p.member))
      return "개인용 리브의 요청자와 수신자를 확인할 수 없습니다.";
  }
  if (q.trigger === "manual" && (q.actor as { kind?: unknown }).kind !== "person") return "깨우기는 사람이 합니다";
  if ((q.trigger === "app_call") !== (typeof q.appId === "string" && q.appId !== "")) return "requester.appId 는 앱의 부탁에만, 그때는 반드시 채웁니다";
  if (r.handed != null) {
    if (!isObj(r.handed) || r.reply !== null) return "handed 는 reply 가 없을 때만 씁니다";
    if (typeof r.handed.how !== "string" || !r.handed.how.trim() || r.handed.how.length > 1000) return "handed.how 는 답이 어디로 가는지 적은 글입니다(1,000자까지)";
    return audienceError(r.handed.audience);
  }
  if (r.reply === null) return null;
  if (!isObj(r.reply)) return "reply 는 대화의 자리이거나 null 입니다";
  for (const k of ["system", "installationId", "conversationKey"] as const) { const e = keyError(`reply.${k}`, r.reply[k]); if (e) return e; }
  return audienceError(r.reply.audience);
}

/** (순수) 두 범위가 같은 자리인가. */
export const sameAudience = (a: Audience, b: Audience): boolean =>
  a.scope === b.scope && a.placeKey === b.placeKey && a.memberId === b.memberId && a.hasExternal === b.hasExternal;

/**
 * (순수) from 자리에서 나온 맥락을 to 자리로 가져가도 되나 — 같은 자리일 때만 된다.
 *  채널에서 나온 말을 그 채널에 든 사람의 DM 으로 가져가는 것도 하지 않는다. 그 사람이 지금도 채널에 있는지 여기서는 모르기 때문이다.
 *  바깥 사람이 새로 들어온 자리(hasExternal 이 켜짐)는 같은 자리여도 앞 맥락을 잇지 않는다.
 */
export function mayCarryContext(from: Audience, to: Audience): boolean {
  if (from.scope !== to.scope || from.placeKey !== to.placeKey || from.memberId !== to.memberId) return false;
  return from.hasExternal || !to.hasExternal;
}

/**
 * (순수) 요청자와 자리로 도는 방식을 정한다 — 본인으로 증명된 사람이 혼자 보는 자리일 때만 personal 이다.
 *  이메일만 맞은 사람(matched)의 DM 은 shared 다: 에이전트 신원으로 돌고 개인 설정 · 개인 자료를 싣지 않는다.
 */
export function runModeOf(requester: Requester, audience: Audience): RunMode {
  if (requester.trigger === "schedule" || requester.trigger === "event") return "autonomous";
  const a = requester.actor;
  const own = audience.scope === "person" && !audience.hasExternal && a.kind === "person" && a.standing === "member" && a.assurance === "proven"
    && !!a.memberId && audience.memberId === a.memberId;
  return own ? "personal" : "shared";
}

/** 받는 쪽(C)이 화면을 그릴 때 들고 있는 실행 하나의 모습. */
export interface RunView {
  runId: string; lastSeq: number; stage: ProgressStage; note: string; text: string;
  /** 부분 답이 중간에 빠졌나 — completed 가 오면 전체로 바뀐다. */
  gap: boolean;
  waiting: { kind: "choice" | "approval"; waitId: string } | null;
  ended: "completed" | "failed" | "cancelled" | null;
}
export const emptyRunView = (runId: string): RunView => ({ runId, lastSeq: 0, stage: "queued", note: "", text: "", gap: false, waiting: null, ended: null });

/**
 * (순수) 사건 하나를 실행 모습에 적용한다. applied 가 false 면 화면을 바꾸지 않는다.
 *  duplicate = 이미 본 번호 · ended = 끝난 뒤에 온 것(늦은 부분 답 · 두 번째 끝) · other_run = 다른 실행의 것.
 */
export function applyEvent(view: RunView, e: OutboundEvent): { view: RunView; applied: true } | { view: RunView; applied: false; why: "duplicate" | "ended" | "other_run" } {
  if (e.runId !== view.runId) return { view, applied: false, why: "other_run" };
  if (view.ended) return { view, applied: false, why: "ended" };
  if (e.seq <= view.lastSeq) return { view, applied: false, why: "duplicate" };
  const next: RunView = { ...view, lastSeq: e.seq };
  switch (e.kind) {
    case "accepted": next.stage = "queued"; break;
    case "progress": next.stage = e.payload.stage; next.note = e.payload.text; if (e.payload.stage !== "waiting") next.waiting = null; break;
    case "text_delta":
      next.stage = "working"; next.waiting = null;
      if (e.payload.offset === view.text.length) next.text = view.text + e.payload.text; else next.gap = true;
      break;
    case "choice_required": next.stage = "waiting"; next.waiting = { kind: "choice", waitId: e.payload.waitId }; break;
    case "approval_required": next.stage = "waiting"; next.waiting = { kind: "approval", waitId: e.payload.waitId }; break;
    case "completed": next.text = e.payload.text; next.gap = false; next.waiting = null; next.ended = "completed"; break;
    case "failed": next.note = e.payload.message; next.waiting = null; next.ended = "failed"; break;
    case "cancelled": next.note = e.payload.message; next.waiting = null; next.ended = "cancelled"; break;
  }
  return { view: next, applied: true };
}
