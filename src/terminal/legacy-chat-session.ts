// 대화 모드로 열린 채 남은 세션을 알아보는 자리 (#6862) — **순수**(세션 표식만 읽는다).
//
//  대화 모드는 서버가 AI 를 직접 띄워 메시지를 주고받던 방식이다(#2055 codex app-server · #2439 그 밖의 하네스). 2026-12-24 에 없앴다.
//  그 방식으로 연 세션의 판(pane)에는 AI 대신 **셸**이 떠 있다. 코드를 지워도 이미 떠 있는 세션은 남으므로, 거기에 글자를 치면
//  사람의 말이 셸 명령으로 실행된다(#3982). 그래서 말을 넣는 자리는 전부 여기 먼저 묻고, 맞으면 치지 않고 사람에게 알린다.
//  목록에서는 이런 세션이 «종료됨» 으로 보인다(판에 하네스가 없다) — «이어서 대화하기» 로 같은 대화를 터미널 방식으로 연다.
//
//  판정은 세션이 태어날 때 tmux 옵션 `@box_runtime` 에 적은 표식으로 한다(session-meta-heal.ts).

/** 터미널 방식으로 연 codex 세션의 표식. 새 codex 세션은 전부 이 값을 적는다 — 아래 «표식 없음» 과 갈라야 한다. */
export const STAMP_TERMINAL = "terminal";
/**
 * 표식을 **못 읽었다**(세션이 없음 · 중계가 잠깐 끊김 · 노드 스냅샷에 그 행이 아직 없음). tmux 에 적히는 값이 아니다.
 *  «안 적힘» 과 다르다(#5332): 갓 만든 세션의 첫 말을 옛 세션으로 오인해 막으면 안 된다. 터미널 갈래는 화면에 입력창이 보일 때만 친다.
 */
export const STAMP_UNREAD = "unread";

export type SessionStamp = string | null | undefined;

/** 이 하네스의 새 세션에 적을 표식. codex 만 쓴다 — 그 밖의 하네스는 표식이 없는 것이 터미널 방식이다. */
export function stampForNew(harness: string): string | undefined {
  return harness === "codex" ? STAMP_TERMINAL : undefined;
}

/**
 * 대화 모드로 열린 세션인가.
 *  · "app-server" · "chat" 표식 → 그렇다.
 *  · 표식이 없는 codex → 그렇다. 표식을 적기 시작한 2026-09-25 전에는 codex 의 기본이 app-server 였다(#4135).
 */
export function openedInChatMode(o: { harness: string; stamp?: SessionStamp }): boolean {
  if (o.stamp === "app-server" || o.stamp === "chat") return true;
  return o.harness === "codex" && !o.stamp;
}

/** 그런 세션에 말을 걸었을 때 사람에게 보이는 말. */
export const CHAT_MODE_GONE = "이 세션은 더 이상 쓰지 않는 방식으로 열려 있어 말을 받을 수 없어요. 세션을 종료한 뒤 이어서 열면 같은 대화를 계속할 수 있어요.";
