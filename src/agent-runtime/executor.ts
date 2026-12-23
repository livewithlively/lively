// 실행기 — 구간 하나를 실제로 돌리는 쪽의 형식(#6667). 코어는 이 형식만 알고, 작업 컨테이너 · 가짜 실행기가 구현한다.
import type { Audience, Requester, RunAccountRef, RunMode, RunPolicy } from "./contract.js";

/** 옮긴 실행이 도는 자리(#6704). 실행 환경의 설정 대신 여기서 띄운다. */
export interface Placement {
  /** 노드의 번호. null 이면 이 배포의 자리(중앙)다. */
  node: string | null;
  /** 옮겨 온 시도의 번호(이동 장부). 같은 대화의 다음 실행이 자리만 따라왔으면 없다. */
  attempt?: string;
  /** 정해 둔 컴퓨터가 꺼져 있어 온 자리다. 이 실행만 여기서 돌고, 그 대화의 다음 실행은 정해 둔 컴퓨터를 다시 찾는다. */
  lost?: true;
  /** 이어 가는 AI 에게 앞에 붙여 주는 말. 옮긴 첫 구간에만 있다. */
  say?: string;
}
export interface SegmentStart {
  /** 이 구간의 열쇠. 같은 열쇠로 두 번 불러도 하나만 돈다. */
  key: string;
  /** 바깥 번호("r12") — 정책 모듈과 토큰이 쓰는 값. */
  runId: string;
  /** 대화의 바깥 번호("c12") — 그 대화만의 홈을 이어 쓴다. */
  conversationId: string;
  prompt: string;
  policy: RunPolicy;
  /** 이 구간이 모델에 로그인할 계정 — 정한 차례대로 고른 하나다(#6745). */
  account: RunAccountRef;
  requester: Requester;
  mode: RunMode;
  audience: Audience;
  /** 앞 구간의 대화 기록을 이으면 그 구간의 번호. */
  resumeRef: string | null;
  at: Placement | null;
  /** 제한 시간(분) — 그 업무에 정한 것, 없으면 실행 환경의 것. null 이면 실행기의 기본값. */
  timeoutMin: number | null;
  /** 실행 목록에 보일 이름. */
  title: string | null;
}

export type SegmentOutcome =
  /** answers = 턴마다 남긴 답(차례대로). 사람에게 물은 턴의 끝 글은 들어 있지 않다. 답을 나눠 주지 않는 실행기면 없다 — 그때는 text 가 답 하나다. */
  | { status: "done"; text: string; answers?: string[] }
  /**
   * 구독이 막혀 끝났으면(한도 · 로그인) seat = 그 구독이다. 그때만 두 칸을 더 싣는다: touched = 도구를 하나라도 썼나(처음부터 다시 해도 되는지 가른다 — 모르면 썼다고 적는다) ·
   *  answers = 막히기 전에 다 쓴 답.
   */
  | { status: "failed"; code: string; message: string; seat?: string; touched?: boolean; answers?: string[] }
  /** 다른 자리로 옮겨 다음 구간이 잇는다(#6704). touched 가 false 면 저장해 둔 것이 없다 — 그 구간은 없던 것으로 치고 다시 한다. */
  | { status: "moved"; touched: boolean; answers?: string[] }
  /** 실행기가 멈췄다. reason 이 있으면 사람이 누른 중단이 아니라 다른 까닭(권한이 거둬짐 등)이다. */
  | { status: "cancelled"; reason: string | null };

/** 실행기가 알린 끝. 옮긴 것은 실행기가 정하지 않는다. */
export type SegmentEnd = Exclude<SegmentOutcome, { status: "moved" }>;
/** ended 뒤에는 바뀌지 않는다 · gone = 그런 작업을 모른다(지워졌거나 노드가 사라졌다). */
export type SegmentLook = { state: "running" } | { state: "ended"; outcome: SegmentEnd } | { state: "gone" };

/** 띄우기 실패. retry 면 잠시 뒤 다시 해 볼 만하다(자리가 없음 · DB 가 잠깐 막힘). seat = 로그인을 빌리지 못한 구독. */
export class SegmentStartError extends Error {
  /** attempts = 이 까닭이면 몇 번까지 다시 해 보나(없으면 START_ATTEMPTS_MAX). 기다릴 사람이 없는 정해 둔 업무는 컴퓨터가 잠깐 끊긴 것을 더 오래 기다린다. */
  constructor(message: string, readonly retry: boolean, readonly code = "start_failed", readonly seat: string | null = null, readonly attempts: number | null = null) { super(message); }
}

export interface SegmentExecutor {
  readonly name: string;
  /** liveInput = 도는 중에 말을 더할 수 있다. */
  readonly can: { liveInput: boolean };
  /** 그 구간의 대화 기록을 지금 이을 수 있나(남아 있나). 아니면 새로 띄우고 대화에 보인 말만 싣는다. */
  resumable(ref: string): Promise<boolean>;
  /** 같은 열쇠로 다시 부르면 이미 띄운 것의 번호를 준다(두 번 띄우지 않는다). */
  start(s: SegmentStart): Promise<{ ref: string }>;
  look(ref: string): Promise<SegmentLook>;
  /** 멈추라고 한다. 멈췄다는 뜻이 아니다 — 멈춘 것은 look 이 ended 를 줄 때다. */
  cancel(ref: string, why: string): Promise<void>;
  /** 번호를 받아 적지 못한 채 접은 구간 — 이 열쇠로 띄운 것이 있으면 멈춘다. */
  abandon(key: string): Promise<void>;
}
