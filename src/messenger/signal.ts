// 메신저에서 온 일 하나의 공통 꼴(#6668) — 받는 코드(슬랙 …)가 자기 이벤트를 이 꼴로 바꾸고, 그 뒤(decide · engine)는 메신저를 모른다.
//  여기 담는 식별자는 전부 받는 코드가 서명 · 설치를 확인한 이벤트에서 꺼낸 것이다. 글 본문이 주장하는 것은 text 에만 있다.
import type { AttachmentRef } from "../agent-runtime/contract.js";

/** 보낸 사람(메신저 안의 식별자). bot = 봇 · 워크플로가 쓴 글이다 — 안내를 보낼 사람이 없고, 요청자로 적지 않는다. */
export interface Sender { externalId: string; bot?: true }

export interface SignalPlace {
  channel: string;
  /** person = 그 사람과의 1:1 · group = 비공개 채널 · 그룹 DM · channel = 공개 채널. null 이면 이벤트가 말하지 않았다(받는 코드가 물어 채운다). */
  scope: "person" | "group" | "channel" | null;
  /** 이 글의 자리(슬랙 ts). 글이 아닌 일(중단)은 null */
  ts: string | null;
  /** 스레드 안이면 꼭대기 글. 꼭대기 글 자신이면 null */
  root: string | null;
  /** 다른 조직 사람이 볼 수 있는 자리인가. null 이면 모른다 */
  external: boolean | null;
}

export type Signal =
  /** 사람이 쓴 새 글. */
  | {
    kind: "post"; place: SignalPlace; sender: Sender; text: string;
    /** 이 봇을 부른 글인가(멘션 · DM) */
    called: boolean;
    /** 다른 사람 · 다른 봇만 부른 글인가 — 스레드 안에서 우리에게 한 말이 아니다 */
    forOthers: boolean;
    attachments: AttachmentRef[];
  }
  /** 우리가 그린 단추를 누름. token 은 단추에 실은 값(추측할 수 없는 글)이고 뜻은 표에만 있다. */
  | { kind: "press"; place: SignalPlace; sender: Sender; token: string; act: "pick" | "submit" | "stop"; index: number | null; selected: number[] }
  /** 메신저가 주는 중단(슬랙의 중단 단추). stoppedStreams 는 메신저가 이미 멈춘 글들. */
  | { kind: "stop"; place: SignalPlace; sender: Sender; stoppedStreams: string[] };

/** 이 일이 속한 대화의 자리 — DM 이면 그 DM, 아니면 스레드(꼭대기 글이면 그 글이 꼭대기다). */
export function rootOf(p: SignalPlace): string | null {
  return p.scope === "person" ? null : p.root ?? p.ts;
}
