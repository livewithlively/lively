// 리브 세션의 이름 — 서버가 세션을 열 때 붙이고 사람이 사이드바에서 보는 글자다. 가져오기가 없는 잎 모듈이라 스키마 준비(org/schema)도 읽는다.

/** 처음 설정 킥오프가 여는 세션(#1631). web/session-chat.ts 가 같은 글자로 이 세션을 알아본다(liv-kickoff-chat-view 시험이 맞춘다). */
export const LIV_SESSION_LABEL = "리브의 처음 설정 점검";
/**
 * 리브 세션(#4032). (#4970) 화면은 이 글자로 리브 세션을 알아보지 않는다 — 셸이 리브 좌표(liv_profile.liv_session)로 알아본다.
 *  서버의 리브 답 알림(answer-notify)이 좌표를 못 읽을 때의 보조 단서로만 쓴다.
 */
export const LIV_CHAT_LABEL = "리브와 대화";

/** 2026-12-28 전에 붙이던 이름 → 지금 이름(#6915). 저장된 이름은 서버가 뜰 때 바꾼다. 도는 세션의 tmux 표식에는 옛 이름이 남을 수 있어 알아보기도 한다. */
export const OLD_LIV_LABELS: Readonly<Record<string, string>> = {
  "리브 — 처음 설정 점검": LIV_SESSION_LABEL,
  "리브 — 대화": LIV_CHAT_LABEL,
};

/** (순수) 서버가 붙인 리브 세션 이름인가 — 옛 이름도 받는다. */
export function isLivLabel(label: string): boolean {
  return label === LIV_CHAT_LABEL || label === LIV_SESSION_LABEL || Object.hasOwn(OLD_LIV_LABELS, label);
}
