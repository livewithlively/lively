// 메신저 어댑터의 꼴(#6668) — 보이는 일(engine · view)이 아는 것은 이 파일뿐이다. 슬랙의 메서드 · 블록 · 오류 이름은 어댑터 안에만 있다.
//  새 메신저를 더하려면 이 꼴을 채운다. 없는 기능은 caps 로 «없다» 고 말하면 대체 표시(진행 글 · 고쳐 쓰기 · 번호 답 · 중단 말)로 돈다.
import type { Caps, SessionStatus } from "./view.js";

/** 단추 · 선택지. token 은 표의 물음을 가리키는 추측할 수 없는 글이고, 뜻(무엇을 고르나 · 누가 누를 수 있나)은 표에만 있다. */
export type Controls =
  | { kind: "stop"; token: string }
  | { kind: "choice"; token: string; options: Array<{ label: string; description?: string }>; multiple: boolean; allowText: boolean }
  /** tone — yes 허락 · no 거절 · risky 되돌리기 어려운 일을 한다 · back 그만둔다 */
  | { kind: "approval"; token: string; options: Array<{ label: string; tone: "yes" | "no" | "risky" | "back" }> };

/** 보낼 글 하나 — 표준 마크다운. fields 는 «이름 · 값» 줄(승인 내용). */
export interface OutMessage {
  profile?: ReplyProfile;
  text: string;
  fields?: Array<{ name: string; value: string }>;
  controls?: Controls;
  /** 불러서 알릴 사람(메신저 식별자) — 답 글에는 쓰지 않는다. 우리가 정한 사람에게만 알림이 간다 */
  call?: { label: string; people: string[] };
  /** 이 글을 나중에 찾을 표식(무작위 글 — 사내 정보를 싣지 않는다) */
  mark?: string;
  /** 단추를 붙였다 떼는 글인가(진행 글 · 물음) — 처음부터 끝까지 같은 꼴로 보내야 고칠 때 앞 단추가 남지 않는다 */
  rich?: boolean;
}

/** 글이 놓일 자리. thread 가 null 이면 꼭대기에 쓴다. */
export interface ReplyProfile { name: string; image?: string }
export interface OutPlace { channel: string; thread: string | null; profile?: ReplyProfile }

/** 스레드의 앞 글 한 줄(메신저 서식을 푼 글). */
export interface PastLine { externalId: string | null; botId: string | null; mine: boolean; text: string; at: string }

export interface PersonFacts {
  name: string | null; email: string | null;
  /** 메신저가 확인한 이메일인가 */
  emailConfirmed: boolean;
  active: boolean; bot: boolean;
  /** 이 조직의 사람이 아닌가 — 다른 회사 사람 · 손님 계정 */
  outside: boolean;
}

/**
 * 설치 하나에 묶인 메신저. 실패는 모두 MessengerError 로 던진다.
 *  글을 올리는 함수는 올린 글의 자리(ref)를 돌려준다.
 */
export interface MessengerAdapter {
  readonly system: string;
  /** 한 글에 담는 글자 수(여유를 둔 값) */
  readonly partMax: number;
  caps(): Caps;
  /** 기능 하나가 막혔다 — 한동안 쓰지 않는다. */
  disable(feature: keyof Caps, why: string): void;
  session(at: OutPlace, status: SessionStatus, o: { title?: string; initiator?: string | null }): Promise<void>;
  post(at: OutPlace, m: OutMessage): Promise<string>;
  edit(at: OutPlace, ref: string, m: OutMessage): Promise<void>;
  remove(at: OutPlace, ref: string): Promise<void>;
  /** recipient — 채널에서 이어 쓰기를 볼 사람(슬랙은 채널이면 필수). */
  streamStart(at: OutPlace, text: string, recipient: string | null): Promise<string>;
  streamAppend(at: OutPlace, ref: string, text: string): Promise<void>;
  streamStop(at: OutPlace, ref: string, text: string, status: SessionStatus): Promise<void>;
  /** 그 사람에게만 보이는 안내(1:1 자리면 보통 글). */
  whisper(at: OutPlace, externalId: string, text: string): Promise<void>;
  /** 그 사람들 가운데 이 자리에 있는 이가 있나 — 볼 권한이 없으면 false, 잠깐 막힌 것이면 던진다. */
  anyoneIn(channel: string, externalIds: readonly string[]): Promise<boolean>;
  /** 그 사람과의 1:1 자리에 올린다. */
  direct(externalId: string, m: OutMessage): Promise<{ channel: string; ref: string }>;
  /** 그 사람과의 1:1 자리 — 올렸는지 모르는 글을 찾아볼 때만 묻는다. 아직 없거나 볼 수 없으면 null. */
  directPlace(externalId: string): Promise<string | null>;
  /** since 무렵부터 이 봇이 올린 글 가운데 표식이 같은 것(표식을 못 싣는 글은 앞머리로). known 은 이미 자리를 아는 글이라 뺀다. 없으면 null. */
  find(at: OutPlace, q: { mark: string; head: string; since: number; known: string[] }): Promise<string | null>;
  /** 받았다는 표시(반응). 못 달아도 일은 그대로라 던지지 않는다. */
  ack(at: OutPlace, ref: string): Promise<void>;
  /** 답 글을 이 메신저가 제대로 그리게 다듬는다. more 면 뒤에 글이 더 온다 — 그때의 결과는 전체 결과의 앞부분이어야 한다(아직 모양이 정해지지 않은 끝은 빼고 준다). */
  tidy(markdown: string, more: boolean): string;
  /** 그 글로 가는 주소. 만들 수 없으면 null. */
  linkTo(at: OutPlace, ref: string): Promise<string | null>;
  /** 메신저 서식을 푼 글 — 이 봇을 부른 표시는 떼고, 남을 부른 것은 이름으로. */
  readable(text: string): Promise<string>;
  /** 스레드의 앞 글(오래된 것부터) — before 앞까지. */
  past(at: OutPlace, before: string, limit: number): Promise<PastLine[]>;
  person(externalId: string): Promise<PersonFacts>;
  /** 이메일로 사람 찾기 — 보낼 자리를 찾을 때만 쓴다(신원 판정에 쓰지 않는다). 없으면 null */
  byEmail(email: string): Promise<string | null>;
  /** 채널 · 사람 주소의 꼴인가(주소록 검사) */
  addressKind(address: string): "person" | "place" | null;
  /** 그 자리의 종류 — 이벤트가 말하지 않은 것만 묻는다. 모르면 닫힌 쪽(group · external true). */
  placeOf(channel: string): Promise<{ scope: "person" | "group" | "channel"; external: boolean }>;
}

/**
 * 메신저가 받지 않은 까닭 — 어떻게 이어 갈지로 가른다.
 *  unsupported — 그 기능이 없다(권한 · 요금제 · 앱 설정). feature 를 끄고 대체 표시로 다시 한다. here 면 이 자리에서만 안 된다(설치 전체를 끄지 않는다).
 *  retry — 잠깐 막혔다(속도 · 고장 · 토큰을 가는 중). afterMs 뒤에 다시 한다. 메신저가 분명히 받지 않은 것이라 다시 보내도 둘이 되지 않는다.
 *  unknown — 답을 받지 못했다(시간 초과 · 끊김). 올라갔을 수도 있다. 새 글이면 찾아본 뒤 다시 한다.
 *  closed — 이어 쓰던 글이 이미 닫혔다(메신저의 시간 상한 · 사람이 중단).
 *  streaming — 아직 이어 쓰는 중인 글이라 고칠 수 없다(닫고 나서 고친다).
 *  gone — 그 글이 없다. 고치거나 지울 것이 없다.
 *  refused — 다시 보내도 같다(채널 없음 · 봇이 빠짐).
 */
export type MessengerErrorKind = "unsupported" | "retry" | "unknown" | "closed" | "streaming" | "gone" | "refused";
export class MessengerError extends Error {
  constructor(readonly kind: MessengerErrorKind, message: string, readonly o: { feature?: keyof Caps; here?: boolean; afterMs?: number; code?: string } = {}) { super(message); this.name = "MessengerError"; }
}
