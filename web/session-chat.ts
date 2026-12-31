// session-chat.ts — 세션 화면의 가운데(#1719): 라이브 AI 세션(또는 그 기록)을 **터미널 대신 대화창**으로.
//
//  ── 무엇 ──
//  공용 대화창(web/chat-view.ts — 리브와 같은 그림)에 **세션의 대화 파일**을 실어 준다.
//   · 읽기: 박스 세션은 GET terminal/sessions/:id/transcript(박스의 대화 파일을 창으로, 0.7초 폴링) · 노드 세션·기록만 남은 세션은 중앙 기록
//     (v6/sessions/:uuid/log). **둘 다 공통 ChatLine ndjson**(#1746 — 서버 하네스 어댑터가 claude·grok·agy 원문을 한 모양으로 번역, 이 파일은
//     하네스를 모른다). 창은 서버가 줄 경계로 맞춰 준다(X-Log-From/To 가 다음 경계). 못 읽는 하네스는 409 + 행의 chat.read=false → 터미널 안내.
//   · 보내기: POST terminal/sessions/:id/prompt(#1664 — 터미널에서 치는 것과 같은 주입). Claude Code 는 도는 중에 친
//     글을 **큐에 쌓아** 다음 턴으로 받으므로 도는 동안에도 보낼 수 있다(리브와 다른 점).
//   · 멈춤/승인: POST …/keys {action: interrupt|approve|deny} — 키는 서버 어댑터가 정한다. 못 누르는 하네스(chat.answer=false)엔 버튼을 안 둔다.
//   · 끝난 세션(중단됨·종료됨·기록만): 입력칸 대신 [이어서 대화하기] — 복원(restore)/이어받기(resume)로 새 라이브 세션을 만들어
//     그 화면으로 간다(같은 대화 uuid 를 잇는다).
//
//  ── Claude Code(데스크톱)와 맞추려 한 것 ──
//   턴 = 내 말 + 그 아래 AI 가 한 모든 것 / 도구 호출은 `읽기 src/x.ts` 식 이름+대상 한 줄, 펼치면 입출력 원문 / 생각은 접힌 카드 /
//   돌 때 경과 시간 줄 + Esc 로 멈춤 / 답을 읽고 있으면 스크롤을 뺏지 않음 / 확인(승인) 대기는 배너로 / 긴 기록은 꼬리부터,
//   위로 올리면 이전 대화가 저절로 이어 붙음(#3778 — 종전엔 꼭대기의 단추를 눌러야 했다) / 질문 목차 / 코드 복사 / 터미널은 **버리지 않고** 토글(승인 대화상자 등 터미널이 맞는 순간이 있다).
//
//  ── 안 하는 것 ──
//   대화 uuid 를 추측하지 않는다(서버 원칙) — 매핑이 없으면 '기록 아직 없음'으로 말하고 터미널을 권한다.
import { anchoredPopover, api, apiUrl, el, personDisplayName, personFace, replaceKids, sayPlain, spin12, state, sv, toast, TOKEN_KEY } from './core.js';
import { copyText } from './v2/ctx-menu.js';
import { noteSubmitted } from './session-submitted.js';
import { faceRoster } from './lib/face-roster.js';   // #3870 — 얼굴 줄 = 초대 명단(보는 사람은 진하게)
import { ICONS, MOBILE_HOME_PATH } from './lib/icon-paths.js';   // #4233 선 아이콘 한 벌
import { josa } from './lib/studio-flow.js';
import { safeAreaBottomPx } from './lib/safe-area.js';   // #6197 — 액자 안 터미널에 아래 시스템 막대 높이를 넘긴다
import { isIdLabel, isSessionTitle, sessNameFace } from './lib/sess-name.js';   // #3870 — 세션 이름 규칙 한 벌(사이드바 행과 같은 것)
import { sessWork } from './v2/sess-merge.js';
import { SESS_STATES } from './session-status.js';
import { taskMarkOf, machineOpenedWhy } from './lib/liv-work.js';   // #5579 — AI · 예약 작업이 연 세션의 «열린 까닭» 한 문장
import { remoteNodeOf } from './lib/node-coord.js';
import { computerLabel } from './lib/node-platform.js';   // 돌아가는 컴퓨터는 id 가 아니라 컴퓨터 이름으로   // #4904 — 노드 좌표가 «정말 다른 컴퓨터» 인가(세션 호스트는 아니다)
import { creditText, killedText, specChoices, specOutcome, usageText, type SpecReport } from './lib/session-spec.js';   // #6705 — «CPU와 메모리» 줄
import { openNodePick, pickRunNode } from './v2/node-pick.js';   // #6024 AI 전환 때 «어느 컴퓨터에서 열까요»
import { canChangePlace, failLine, moveInProgress, movingSaid, offLine, offSettled, OFF_QUIET_MS, phoneTermErr, rejoinLine, pickedLine, placeDone, placeElsewhere, placeId, placeLine, foldedLine, placeNote, placeRows, takeoverDue, wakeLine, type PlaceLine, type PlaceMove, type SessionPlace } from './v2/session-place.js';   // #6706 세션이 도는 컴퓨터
import { bornLater, latchAfterRow, stoppedCanRevive } from './lib/stop-latch.js';   // #5620 — 멈춘 세션에 친 첫 말이 묻히지 않게
import { createChatView, TERM_PREFS_EVENT, type ChatTurn, type ChatView } from './chat-view.js';
import { ccModelName, ctxFeed, ctxNew, ctxTokens, lineNotice, parseTaskNotification, taskNoticeSegs, turnEndOf, type TuiSeg } from './chat-tui.js';   // #4707 tui 환영 상자의 모델 이름 · 보조 에이전트 완료 알림 한 줄
import { parseTermPrefs, serializeTermPrefs, TERM_CURSORS, TERM_FONTS, TERM_PREFS_KEY, TERM_THEMES, type TermPrefs } from './lib/term-prefs.js';   // #4707 웹 터미널 설정 = 대화창 설정
import { CODEX_AUTO_NAME } from './standalone/codex-theme.js';
import { composerAttach } from './v2/compose-attach.js';
import { registerSessionInput, putIntoSession, SESSION_INPUT_EVENT } from './v2/sess-input.js';   // #4135 곁칸이 이 세션 입력칸에 글을 넣는 다리

//  #4594 — 같은 오리진 신호 `lively:compose-draft` {session, text}: 앱 화면(app-ui.ts — 멈춘 세션에 보내려다 409 draft)·앱 탭 ⋯ 메뉴
//   («AI에게 고치기»)가 **그 세션의 입력칸에 글을 넣어 둔다**(보내지 않는다 — 사람이 읽고 보낸다). 넣는 법은 세션 화면이 뜰 때
//   registerSessionInput 에 올려 둔 것(대화창이면 글칸 끝에, 터미널이면 붙여넣기)을 그대로 쓴다. 창에 한 번만 건다(화면은 여럿 뜬다).
if (typeof window !== 'undefined' && !(window as unknown as { __lvComposeDraft?: boolean }).__lvComposeDraft) {
  (window as unknown as { __lvComposeDraft?: boolean }).__lvComposeDraft = true;
  window.addEventListener('lively:compose-draft', (e: Event) => {
    const d = ((e as CustomEvent<{ session?: unknown; text?: unknown }>).detail ?? {}) as { session?: unknown; text?: unknown };
    const sid = String(d.session ?? ''), text = String(d.text ?? '');
    if (sid && text) putIntoSession([sid], text);
  });
}
import { CHAT_FONT_KEY, CHAT_FONT_LABELS, nextFontStep, parseFontStep } from './chat-font.js';
import { toolLabel } from './session-tool-labels.js';
// #1850 기록 완전 삭제 — 확인창·실행·토스트의 단일 정의(#1582 규약).
import { confirmSessionTrash, confirmSessionTrashLive, eulReul, leaveInvitedSession, sessionNames, sessionTrashOp } from './session-actions.js';
import { AUTO_CHECK_LABEL, AUTO_CHECK_RE, CONTINUED_RE, INJECTED_RE, INTERRUPT_RE, isHiddenBrief, trailMsg, trailSay, type TrailWidget } from './session-trail.js';
import { offeredAis, sessionHandoffContext, switchesInPlace } from './session-handoff-context.js';
import { createLoginBar } from './session-login-bar.js';   // #6999 로그인이 끊겨 AI 가 꺼졌을 때의 카드
import { confirmDialog } from './ui-primitives.js';
import { onSessionEvents } from './session-events.js';   // #3699 대화 파일 통보(되묻기 → 밀어주기)
import { effortChoices, effortKo, findHarness, flagChoices, prettyModel, providerLabel, runCatalogAt, type RunHarness } from './v2/run-picker.js';
import { rememberCreated } from './v2/created-cache.js';
import { rememberFirstPrompt, rememberUnsentDraft, takeFirstPrompt } from './v2/quick-session.js';   // #2439 — 되살린 세션의 첫 지시 낙관 렌더   // #1820 — 되살린 세션을 라우트가 곧바로 그릴 수 있게 · #3891 못 간 말은 옮겨 간 화면 입력칸으로
import { withRetry } from './lib/restore-retry.js';   // #3891 — 복원 요청은 끊김에만 짧게 다시 묻는다(서버 복원이 멱등이라 안전)
import { echoedInTurns, promptHead, sameSaid, unconfirmedRow } from './lib/outbox-echo.js';   // #4819 — 기록이 이미 보여 준 말은 «미확인» 대기 말풍선으로 다시 올리지 않는다
import { queuedSay, sayIdOf, sayOrderTs } from './lib/queued-say.js';   // #4850 — 일하는 중에 친 사람 말(끼워 넣기 줄)도 사람 말 줄처럼 그린다
import { canForceRestore, RESTORE_FORCE_LABEL } from './lib/restore-force.js';   // #3870 — «force 로 풀리는 모름» 인지는 서버가 말한다
import { stopNoteOf, stopNoteWhy, stopAnswerPrompt, stopFreeAnswerPrompt, loadComposeDraft, moveComposeDraft, saveComposeDraft, stopDraftSeen, markStopDraftSeen, type StopNote } from './lib/stop-note.js';   // #4695 T5 — 끄기 전에 남긴 쪽지 · 세션별 쓰던 글
import { endedSessPhrase, endedInError, sessLikeOfFacts, type EndFactsMsg } from './session-end-copy.js';   // #4783 — 꺼진 세션을 누가 끝냈나로 부른다
import { olderLoader, olderNext, olderRequest } from './lib/older-autoload.js';   // #3778 «위로 더» 는 단추가 아니라 스크롤이 부른다
import { watchShown } from './lib/shown.js';   // #5398 — 이 화면이 지금 보이나(숨은 탭 · 셸이 숨긴 세션) — 다시 보이면 따라잡는다
// #3778 — 「지금 보고 있는 사람」·[공유] 는 **세션의 머리줄**에 산다. 종전엔 셸 문패(v2/panes.ts)에 있었는데,
//  그 줄의 왼쪽은 프로젝트 이름이라 한 줄이 두 주체를 번갈아 말했다 — 「공유」가 프로젝트 공유로 읽혔다.
//  세션은 이미 자기 머리줄을 갖고 있다(여기) — 이름·하네스·⋯ 가 다 여기 있으니 공유도 여기가 집이다.
import { askOpen, askSaid, noteAsk, settleAsk } from './ask-answered.js';   // #6787 답을 고른 순간 «확인 필요» 를 끈다
import { onViewers, viewersOf, viewersFresh, noteActivity, SESSION_VIEW_EVENT, type Viewer } from './v2/presence.js';
import { PHONE_MQ } from './lib/phone-layout.js';
import { touchOnly } from './lib/touch-only.js';
import { openSharePopover, shareSessOf } from './v2/share-session.js';
import { headGrip } from './v2/head-grip.js';   // #5319 — 큰 머리 아랫선 손잡이(곁칸 머리 줄과 같은 높이를 민다)


// ── 자동복원 연쇄 상한 판정 (#1820 후속) — 순수 함수(스토리지·DOM 의존 없음) ────────────────────
// 자동복원은 성공하면 새 세션으로 주소를 옮기고, 그때 화면이 새로 떠 화면 단위 가드가 리셋된다. 되살린
//  세션이 또 죽어 있으면 연쇄가 끝나지 않는다(실측 2026-08-25 매니지드: 컨테이너가 사라진 뒤 무한 반복).
//  그래서 '최근 창(sessionStorage) 안에서 자동복원을 몇 번 했나'로 상한을 건다.
//  · 창(WINDOW) 밖이면 새 창을 연다 — 한참 뒤의 정상적인 자동복원까지 막지 않는다.
//  · 창 안에서 MAX 회까지만 허용 — 그 뒤엔 사람이 버튼을 누르게 한다(막다른 길을 만들지 않는다).
export const AUTO_RESUME_MAX = 2;
export const AUTO_RESUME_WINDOW_MS = 60_000;
export function judgeAutoResume(
  rec: { n: number; at: number } | null | undefined,
  now: number,
): { allow: boolean; next: { n: number; at: number } } {
  const n = rec && Number.isFinite(rec.n) ? Number(rec.n) : 0;
  const at = rec && Number.isFinite(rec.at) ? Number(rec.at) : 0;
  // 창이 없거나 지났으면 새 창 — 첫 시도로 센다.
  if (!n || !at || now - at > AUTO_RESUME_WINDOW_MS) return { allow: true, next: { n: 1, at: now } };
  if (n < AUTO_RESUME_MAX) return { allow: true, next: { n: n + 1, at } };
  return { allow: false, next: { n, at } };   // 상한 — 기록은 그대로 둔다(창이 지나면 저절로 풀린다)
}

export interface SessionChatTarget {
  id: string; label: string; live: boolean; alive: boolean; node: string | null; owned: boolean;
  stateKey: string; stateLabel: string; projectId: number | null; projectName: string;
  raw: any;                                   // 라이브 행(harness·agentState·awaiting·restorable·claudeSessionId) 또는 기록 행
  logId?: string | null; logNode?: string | null;   // 중앙 기록 좌표(대화 uuid) — 라이브 행에 접힌 기록
  logTitle?: string | null;
}
export interface SessionChatHandle {
  /** 이 화면(터미널 프레임 포함)이 붙어 있는 **세션 id** — 마운트 때 정해진다.
   *  겉(주소·탭 제목)과 속(프레임)이 어긋난 상태에서 목록 갱신이 남의 세션 정보를 상단바에 덧칠하지 않도록,
   *  update 를 부르는 쪽이 이 값으로 대상을 확인한다(v2/main.ts).
   *  #6165 — 되살리기가 새 id 를 만들고 이 화면이 그 자리에서 이어 가면(onRekeyed) 그때 한 번 그 id 로 바뀐다 — 겉도 같은 때 바뀐다. */
  readonly id: string;
  update(t: SessionChatTarget): void;
  /** #4996 지금 이 화면으로 터미널을 보고 있나 — 열람 도장이 싣는다(다른 사람이 들어올 때 대화창으로 비켜 설지의 재료).
   *  숨겨 붙인 액자(#4794)·아직 안 붙인 액자는 «대화» 다(사람이 보고 있는 것이 대화창이다). */
  viewMode(): 'term' | 'chat';
  /** #4996 셸이 뒤에 두었던 이 탭을 다시 켰다(새로 그리지 않고) — 그새 다른 사람이 터미널을 쥐었을 수 있어 처음 열 때의 판정을 다시 한다. */
  reshown(): void;
  /** #4996 이 화면이 방금 같은 id 로 되살렸다(reviveInPlace) — 목록은 아직 «중단됨» 이어도(최대 8초 늦다) 박스는 산다.
   *  셸의 열람 도장이 목록 대신 이 값을 본다. 안 보면 되살린 사람이 그동안 «아무도 안 본다» 로 남아 나중 사람이 터미널을 뺏는다. */
  revivedHere(): boolean;
  /** 우패널이 스스로 파일 탐색기를 닫았을 때 상단바 [파일] 불을 맞춘다(#1744 — 토글은 하나여야 한다). */
  setFilesOn(on: boolean): void;
  destroy(): void;
}

// 세션 메뉴는 열린 대화와 지난 세션 목록에 모두 있다. 대화가 열려 있다면 그 화면에서
// 작성 중인 글을 보존하고 기존 복원 절차를 거친다. 목록에서 열 때도 같은 보관 조건을 보낸다.
// agent 가 없으면 담당은 그대로 두고 바꾼 대화 설정만 적용한다.
type AgentReopen = { agent?: string; archived: boolean };
type AgentScreen = { id: () => string; visible: () => boolean; reopen: (change: AgentReopen) => Promise<void> };
const agentScreens = new Set<AgentScreen>();
const changingAgent = new Set<string>();
const agentDrafts = new Map<string, string>();
const cannotReopen = (message: string) => Object.assign(new Error(message), { agentHint: message });
const lookAgain = (change: AgentReopen): string => change.agent === undefined ? '새로고침한 뒤 확인하세요.' : '세션 담당을 다시 확인하세요.';
const agentBusy = () => cannotReopen('보내는 중이거나 진행 중인 요청이 있습니다. 답변을 마친 뒤 대화를 다시 여세요.');
type AgentTarget = Pick<SessionChatTarget, 'id' | 'stateKey' | 'node' | 'raw'>;
// 이어 열 대화가 있는데 fresh 를 주면 그 대화에서 바꿔 쓰던 모델이 세션을 만들 때의 것으로 돌아간다(reopenSameTalk 와 같다).
const noTalkYet = (target: AgentTarget): boolean => !target.raw?.claudeSessionId;
async function archiveForAgent(target: AgentTarget, change: AgentReopen): Promise<void> {
  if (change.archived) return;
  if (target.stateKey === 'busy' || target.stateKey === 'waiting') throw agentBusy();
  const query = new URLSearchParams({ reclaim: '1', ...(change.agent === undefined ? { restart: '1' } : { handoff: '1', agent: change.agent }) });
  const node = remoteNodeOf(target.node);
  if (node) query.set('node', node);
  const result = await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}?${query}`, { method: 'DELETE' });
  if (result?.ok !== true) throw cannotReopen('대화를 보관했는지 확인하지 못했습니다. ' + lookAgain(change));
}

export async function reopenForAgent(target: AgentTarget, change: AgentReopen, open: (id: string) => void): Promise<void> {
  const id = target.id;
  if (changingAgent.has(id)) throw cannotReopen('이 대화를 이미 다시 열고 있습니다.');
  changingAgent.add(id);
  try {
    const screens = [...agentScreens].filter(chat => chat.id() === id);
    const chat = screens.find(screen => screen.visible()) ?? screens[0];
    if (chat) { await chat.reopen(change); return; }
    await archiveForAgent(target, change);
    const result = await withRetry(() => api(`/api/ui/terminal/sessions/${encodeURIComponent(id)}/restore`, {
      method: 'POST', body: JSON.stringify(noTalkYet(target) ? { fresh: true } : {}),
    }));
    if (!result?.session?.id) throw cannotReopen('대화를 다시 열었는지 확인하지 못했습니다. ' + lookAgain(change));
    rememberCreated(result.session);
    open(result.session.id);
  } finally { changingAgent.delete(id); }
}

const WINDOW = 1_500_000;          // 첫 로드·위로 더 불러오기 한 번에 읽는 바이트(긴 세션은 30MB — 꼬리부터)
const POLL_RUN_MS = 700;           // 도는 중(블록 단위로 즉시 쌓인다 — 이 값이 체감 지연)
const POLL_IDLE_MS = 3000;         // 살아 있고 안 도는 중(다음 지시를 터미널에서 칠 수도 있다)
const POLL_SAFETY_MS = 30_000;     // #3699 서버가 밀어 주는 동안의 **안전망** 주기(통보를 놓쳐도 여기서 따라잡는다)
const POLL_LOG_MS = 8000;          // 중앙 기록(턴 단위 — 자주 봐도 안 늘어난다)
const POLL_LOG_LIVE_MS = 3000;     // 중앙 기록인데 살아서 도는 노드 세션(#1744) — 턴 끝나 올라오는 순간을 놓치지 않게 조금 촘촘히
// 사람 말 걸러내기 규칙(INJECTED/INTERRUPT/CONTINUED)의 정본은 session-trail.ts 다 — 타임라인 되감기와 같은 자를 써야 한다.

// ── 원문 읽기(ndjson + 워터마크 헤더) ────────────────────────────────────────────────────────
interface RawChunk { status: number; text: string; bytes: number; from: number; to: number; uuid?: string; prev?: string; harness?: string }
async function rawGet(path: string): Promise<RawChunk> {
  const headers: Record<string, string> = {};
  const tok = localStorage.getItem(TOKEN_KEY); if (tok) headers.Authorization = 'Bearer ' + tok;
  const res = await fetch(apiUrl(path), { headers, credentials: 'same-origin' });
  const text = res.ok ? await res.text() : '';
  if (!res.ok) {
    let msg = ''; let j: any = null; try { j = await res.json(); msg = j?.error || ''; } catch { /* */ }
    const e: any = new Error(msg || `요청 실패 (${res.status})`); e.status = res.status;
    if (j && typeof j === 'object') { if (j.uuid) e.uuid = String(j.uuid); if (j.node) e.node = String(j.node); }   // 409 node(#1744) — 서버가 알려 주면 대화 uuid·노드
    throw e;
  }
  const n = (h: string): number => { const v = Number(res.headers.get(h)); return Number.isFinite(v) ? v : 0; };
  return { status: res.status, text, bytes: n('X-Log-Bytes'), from: n('X-Log-From'), to: n('X-Log-To') || (n('X-Log-From') + text.length), uuid: res.headers.get('X-Session-Uuid') || undefined, prev: res.headers.get('X-Prev-Session') || undefined, harness: res.headers.get('X-Harness') || undefined };
}
type Source = { kind: 'box'; id: string } | { kind: 'log'; sid: string; node: string };
const srcPath = (s: Source, q: Record<string, string | number>): string => {
  const qs = new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]));
  return s.kind === 'box'
    ? `/api/ui/terminal/sessions/${encodeURIComponent(s.id)}/transcript?${qs}`
    : `/api/ui/v6/sessions/${encodeURIComponent(s.sid)}/log?node=${encodeURIComponent(s.node)}&fmt=chat&${qs}`;   // fmt=chat: 공통 ChatLine(원본 바이트 아님)
};

/** #4443 머리줄 [붙은 앱] 배선: 무엇이 붙었는지(제목 · 붙은 수 · 아이콘)와 그 앱 탭을 여는 함수. 셸이 세션마다 만든다.
 *  watch 는 붙은 목록이 바뀔 때마다 부른다(null = 붙은 앱 없음). 돌려주는 함수로 끊는다. */
export interface SessAppDoor {
  watch(fn: (d: { title: string; count: number; icon: SVGElement | null } | null) => void): () => void;
  open(): void;
}

//  #1631 — 서버 킥오프 세션 이름(src/org/liv/labels.ts LIV_SESSION_LABEL)과 **글자가 같아야** 이 세션을 알아본다(둘이 갈리면 숨김·로딩이 조용히 꺼진다 — liv-kickoff-chat-view 시험이 잠근다).
//   ⚠ SessionInfo 에 kind 가 안 실려 지금은 이름으로 가른다 — 사람이 다른 세션을 이 이름으로 바꾸면 그 세션도 첫 말을 숨긴다(막다른 길은 아님, [터미널로 보기]로 원문). kind 가 프런트까지 오면 그걸로 바꾼다.
//   (#4970) 처음 설정은 이제 킥오프를 열지 않는다 — 이 이름은 이미 진행 중인 리브 2턴(재개 세션)이 쓰는 동안만 남긴다(2턴과 함께 걷는다).
//   리브 세션 자체(#4032 «리브와 대화»)는 이름으로 알아보지 않는다 — 셸이 리브 좌표로 알아본다(#4970 «리브 = 세션 하나» — 사람이 이름을
//   바꿔도 리브 세션은 리브 세션이다). 보기는 일반 세션이다(#4940 — chatHome 을 안 준다). AI 가 건 요청(옛 리브 물음 카드)은 이 화면이 아니라
//   곁칸 «요청» 칸에 뜬다(#5713 — 어느 세션이든, v2/session-ask-pane.ts).
const LIV_KICKOFF_LABEL = '리브의 처음 설정 점검';
//   (#6915) 저장된 이름은 서버가 바꾼다. 도는 세션의 tmux 표식에는 옛 이름이 남을 수 있어 함께 알아본다.
const LIV_KICKOFF_LABEL_OLD = '리브 — 처음 설정 점검';
const isLivKickoff = (label: string): boolean => label === LIV_KICKOFF_LABEL || label === LIV_KICKOFF_LABEL_OLD;
/** 보낸 말이 대화 기록에 사람 말로 나타나나 — 슬래시 명령(`/compact`)·셸(`!ls`)은 하네스가 그 자리에서 실행하고 사람 말 줄로 안 남는다(에코 없음). */
const echoable = (t: string): boolean => !/^[/!]/.test(t.trim());

/**
 * 이 세션 대화창을 터미널 문법(tui)으로 그리나 (#4707, #6446). 코덱스와 클로드는 글꼴·보기 설정을 함께 쓴다.
 *
 *  세션 화면은 같은 세션을 터미널과 대화 두 겹으로 보여 준다 — 대화 겹이 터미널과 같은 글자·같은 줄 문법이어야 두 겹을 오가도
 *  같은 세션으로 읽힌다. 그래서 세션 화면은 tui 가 기본이다.
 *  ⚠ **대화가 본자리인 화면(chatHome)과 옛 킥오프 세션만 예외**(종전 desktop 문법): «터미널이 낯선 사람에게 대화로 보여 준다» 가
 *   그 화면들의 존재 이유였다(원준 2026-09-14 «가입 온보딩 때 처음에 만들어 주는 세션은 대화로 보기 형식으로 기본»).
 *   리브 세션은 #4940(상민님 2026-10-23 «그냥 터미널로 열면 되잖아»)부터 그 예외가 아니다 — 셸이 chatHome 을 안 주므로 tui 로 그리고,
 *   하네스가 뜨면 일반 세션처럼 터미널로 넘어간다. 옛 킥오프 이름은 진행 중인 리브 2턴과 함께 걷힌다.
 */
export function sessionChatLook(label: string, chatHome: boolean): 'tui' | 'desktop' {
  return chatHome || isLivKickoff(String(label || '')) ? 'desktop' : 'tui';
}

// ── 마운트 ────────────────────────────────────────────────────────────────────────────────
// opts.firstPrompt — 홈 입력창(#1719 v2/quick-session)이 방금 연 세션의 첫 지시. 서버가 하네스 입력창이 뜬 뒤 실제로 넣으므로
//  여기서는 **낙관적으로 그 턴을 먼저 그리고**(보낸 것과 같은 모양) 대화 파일에 나타나면 그 턴을 재사용한다(pendingSent 규약).
// opts.onPickProject — [⋯ ▸ 프로젝트] 를 눌렀을 때 검색 드롭다운을 여는 콜백(#1749, v2/main.ts 가 준다).
//  붙이기·떼기의 실행·갱신은 그쪽 몫이고, 여기는 바뀐 target 을 update() 로 받는다(메뉴는 열 때마다 다시 그린다).
// opts.onRename — 제목을 눌러 이름을 고쳤을 때 서버에 반영하는 콜백(#1719). 실패는 throw 로 알려 주면 여기서 말한다.
export interface SessionChatOpts {
  /** [⋯ ▸ 보관] — 세션 탭 줄을 없애면서(원준 2026-08-20) 보관의 입구가 여기로 옮겨 왔다. 실행은 main.ts 가 쥔다. */
  onArchive?: () => void;
  /**
   * 이 세션에 붙일 터미널 주소 — **값이 아니라 물음**이다(호출자가 `지금의 행`으로 답한다).
   *
   * ⚠ 왜 함수인가 (2026-09-08 상민님 신고 · 재현 완료). 종전엔 마운트 시점에 한 번 계산한 **문자열**이었고
   *  `isBox` 도 `first.live` 로 얼어 있었다. 그런데 터미널로 가는 문이 전부 이 둘 뒤에 있다(모드 전환·iframe
   *  생성·[⋯ ▸ 보기]·«터미널에서 답하기»·update 의 되돌리기). 그래서 **마운트되는 그 한 틱**에 행이 잠깐
   *  «중단됨»으로 보이면(매니지드의 허브 stall·node 플랩·목록 8초 지연에서 실제로 일어난다) 그 탭은
   *  행이 건강해진 뒤에도 **영구히 대화창에 갇혔다** — 터미널도 없고, 수기로 돌아갈 메뉴조차 없었다
   *  (`update()` 는 target 만 갱신하고, panes-parts 의 mountStage 는 `mounted.ok` 라 다시 안 붙인다).
   *  판정 규칙 자체는 여전히 **한 곳**(v2/views.ts)에 있다 — 여기는 그걸 «지금» 다시 물을 뿐이다.
   */
  terminalSrc?: ((s: SessionChatTarget) => string | null) | null;
  openHref?: string | null;
  firstPrompt?: string | null;
  /** 이 화면이 방금 새로 만든 세션인가(v2/quick-session takeJustSpawned) — 기록이 없다는 것을 이미 안다. 그러면 첫 지시(firstPrompt)를
   *  기록 읽기가 403/404 로 돌아오기를 기다리지 않고 화면을 세우는 그 프레임에 그린다(Emil 안 13). 되살린 세션은 false. */
  fresh?: boolean;
  /** #3891 — 사람이 친 글인데 **전달하지 못한 것**. 입력칸에 되돌려 둔다(보낸 척 그리지 않는다 — firstPrompt 와 반대).
   *  멈춘 세션에서 보내 되살렸는데 말 전달만 실패한 경우, 옮겨 간 이 화면이 그 글을 받는다(reviveWithPrompt). */
  draft?: string | null;
  trail?: TrailWidget | null;
  onPickProject?: (anchor: HTMLElement) => void;
  /** 이 세션의 소속을 바꿀 수 있나(#3870 — 주인·초대받은 사람). 없으면 종전대로 주인만(target.owned). 판정은 셸의 한 술어(v2/views canMoveSess). */
  canPickProject?: (t: SessionChatTarget) => boolean;
  /** 이 세션에서 나갈 수 있나(#3870 — 초대받은 사람만). 없으면 아무에게도 안 세운다(fail-closed). 판정은 셸의 한 술어(v2/views isInvitedSess). */
  canLeave?: (t: SessionChatTarget) => boolean;
  onRename?: (label: string) => Promise<void>;
  canRename?: (t: SessionChatTarget) => boolean;
  /** 상단바 [파일] — 우패널을 '타임라인 ↔ 파일 탐색기'로 갈아 끼운다(#1744). 켜진 뒤 상태를 돌려준다. */
  onToggleFiles?: () => boolean;
  /** 머리줄 [자료](#4088 후속, 2026-09-23) — 칸 셸의 곁칸에서 자료 칸(프로젝트 없는 세션은 세션 폴더 칸)을 켠다. 폰에선 그 서랍이 열린다. 없으면 단추도 없다. */
  onOpenFiles?: () => void;
  /** [자료] 단추의 글자 — 프로젝트 없는 세션은 '세션 파일'. */
  filesLabel?: string;
  /** #4443 머리줄 [붙은 앱]. 이 세션에 붙은 앱이 있으면 서고, 누르면 곁칸의 그 앱 탭을 연다(폰: 서랍). 좁은 폭(≤900)에서만 보인다.
   *  넓은 폭은 곁칸에 그 탭이 늘 보이고, 좁은 폭은 곁칸이 서랍에 접혀 있어 이 단추가 아니면 앱이 붙은 줄을 모른다. 셸(panes.ts)이 준다. 없으면 단추도 없다. */
  appDoor?: SessAppDoor;
  /** 폰 머리줄의 ≡(#4229 후속) — 셸의 사이드바 서랍을 연다. 폰 세션 화면은 맨 윗줄(☰)을 걷으므로 이게 그 입구다. 없으면 단추도 없다. */
  onOpenSidebar?: () => void;
  /** 늘 서 있는 사이드바(펼친 접는 아이폰 #6915)의 접힘을 듣는다 — 펴짐 true · 접힘 false · 서랍이면 null. */
  watchSidebar?: (fn: (open: boolean | null) => void) => () => void;
  /** 팝아웃 창(?solo=1)이면 true — [새 창] 대신 [전체 화면으로]를 둔다(#1744). */
  solo?: boolean;
  /**
   * 열자마자 되살린다 (#1820) — 박스가 없어졌지만 좌표가 남아 있고 내가 주인인 세션. 판정은 호출자가
   *  `shouldRestoreOnOpen`(web/session-status.ts)으로 한다. 실패하면 기록 화면 + [이어서 대화하기]로 되돌아간다.
   */
  autoResume?: boolean;
  /** 이 화면이 지금 사람 눈에 보이나(#1834 후속) — **자동** 복원은 보이는 화면에서만 한다.
   *  셸의 탭은 숨어도 DOM 이 살아 있어(v2/tabs.ts 'DOM 유지형') 프레임이 계속 돈다. 숨은 탭이 스스로
   *  세션을 되살리면 사람이 보지도 않은 채 새 세션이 생기고, 아래 onResumed 가 없던 시절엔 지금 보고 있는
   *  탭의 주소까지 그리로 끌려갔다. 사람이 그 탭을 열 때 되살리면 된다(그때 renderSession 이 다시 판정한다).
   *  미지정이면 종전대로(항상 허용) — 팝아웃 창·단독 페이지는 그 화면이 곧 보이는 화면이다. */
  isVisible?: () => boolean;
  /** 복원으로 **새 세션**이 생겼다 — 라우팅은 호출자(탭)가 한다(#1834 후속).
   *  ⚠ 미지정이면 이 화면이 전역 주소를 바꾼다. 셸 안에서는 그게 곧 **활성 탭의 주소**라, 숨은 탭에서 일어난
   *   복원이 지금 보고 있는 탭을 남의 새 세션으로 끌고 갔다. 셸(v2/main.ts)은 이 콜백으로 **그 탭만** 옮긴다. */
  onResumed?: (newId: string) => void;
  /** #6165 — 되살리기가 **새 세션 id** 를 만들었고, 이 화면이 다시 만들어지지 않고 그 자리에서 그 세션을 이어 간다(adoptRevivedId 머리말).
   *  호출자(탭)는 화면을 다시 그리지 말고 **겉만** 새 id 로 맞춘다 — 주소 · 탭 · 목록 행(row = 복원 응답의 세션 전문) · 곁칸.
   *  겉을 못 맞추면 **false** 를 돌려준다(그 탭이 이 세션을 보고 있지 않다 등) — 그러면 이 화면은 아무것도 바꾸지 않고 종전대로 옮겨 간다(onResumed).
   *  미지정이면 종전대로 onResumed 로 옮겨 간다(화면을 다시 그린다). */
  onRekeyed?: (oldId: string, newId: string, row: unknown) => boolean | void;
  /** 이 화면은 **대화 보기가 본자리**다 — 세션 이름·런타임과 무관하게 대화창으로 연다. 터미널은 [보기]로 여전히 열린다.
   *  (#4032 리브 탭 → #4970 리브 세션이 쓰던 옵션 — #4940 부터 리브 세션은 일반 세션 보기라 셸이 주지 않는다.) */
  chatHome?: boolean;
  /** #4996 — 터미널로 열기 전에 «다른 사람이 이 세션을 터미널로 보고 있나» 를 열람 도장(v2/presence.ts)으로 확인한다.
   *  도장을 찍는 셸(v2/main.ts markViewedSessionSeen)이 있는 화면만 켠다 — 없는 화면(앱 시험 세션)은 답이 안 와 기다리기만 한다. */
  awaitViewers?: boolean;
  /** 기록을 못 읽는 답(403 · 404)에 촘촘히 되묻지 않는다 — 셸 목록 밖의 세션 화면(앱빌더 ③ 시험 세션, 점검 3-12)이 켠다.
   *  MISSING_GRACE 번 이어지면 안전망 주기(POLL_SAFETY_MS)로 물러난다 — 멈추지는 않는다(뜨는 중인 세션은 그 답이 «아직 없음» 이다).
   *  읽히면 · 통보가 오면 다시 촘촘히. 죽은 세션의 403 만 그만 묻는다. 일반 세션 화면은 종전대로 묻는다. */
  slowOnMissing?: boolean;
  /** #5319 머리줄 [복제] — 이 세션의 대화를 아는 새 세션을 하나 더 만든다(셸 forkSession). 프로젝트 문패에 있던 [세션 복제]가
   *  세션 머리줄로 내려왔다(원준 2026-11-04 v2 확정안 — 문패는 프로젝트만, 세션에 하는 일은 세션 머리줄). canFork 가 참일 때만 선다. */
  onFork?: (anchor: HTMLElement) => void;
  canFork?: (t: SessionChatTarget) => boolean;
  /** 세션 정보의 [세션 담당] · [실행 이력] — 셸이 우클릭 메뉴와 같은 판정(ctx-shell sessionDoors)으로 준다. 없는 동작은 줄을 세우지 않는다. */
  doors?: (t: SessionChatTarget) => { agent?: () => void; runs?: () => void };
  /** #5319 머리줄 [옮기기] — 이 세션을 다른 프로젝트로 옮기거나 뗀다(셸 프로젝트 옮기기 창). 문패의 [세션 옮기기]가 내려왔다. */
  onMove?: () => void;
  canMove?: (t: SessionChatTarget) => boolean;
  /** [옮기기] 글자 — 프로젝트 없는 세션은 «프로젝트에 붙이기». */
  moveLabel?: string;
  /** #5319 큰 머리 — 세션 이름이 이 화면의 제목이다(크게), 번호(#nnnn) · 연결 상태 · [화면 복구]는 이름 아래 한 줄로 내린다. 칸 셸만 켠다. */
  bigHead?: boolean;
}
const MISSING_GRACE = 10;
export function mountSessionChat(host: HTMLElement, first: SessionChatTarget, opts: SessionChatOpts): SessionChatHandle {
  let target = first;
  // 보내지 않은 초안은 전송 실패와 구분한다. 저장소 길이 제한과 앞뒤 공백 제거가 적용되기 전 글을 한 번만 넘긴다.
  const agentDraft = agentDrafts.get(first.id);
  agentDrafts.delete(first.id);
  if (agentDraft && !opts.draft) opts = { ...opts, draft: agentDraft };
  // ── 터미널이 지금 이 세션에 붙나 — **매 물음마다 지금의 행으로** 답한다(opts.terminalSrc 머리말) ──
  //  ⚠ 얼리지 마라. 여기 세 술어가 터미널로 가는 모든 문의 자물쇠라, 한 번 잘못 잠기면 그 탭은 대화창에
  //   갇힌 채 스스로 못 빠져나온다(2026-09-08 재현: blip 한 틱 → 40초 정상 폴링에도 복구 안 됨).
  const isBox = (): boolean => target.live;     // 라이브 행(박스) — 죽었어도(restorable) 박스다
  const termUrl = (): string | null => (opts.terminalSrc ? opts.terminalSrc(target) : null);
  const hasTerm = (): boolean => !!termUrl() && isBox() && !termBlank();
  // ── ★ #3847 — **프레임이 서버에게 직접 들은 «박스 없음»은 목록보다 정확하다.** ─────────────────
  //  목록의 라이브 판정은 tmux **관측**이라 흔들린다: 중계가 못 보면 DB desired 행이 관측 없는 라이브 행으로
  //  나가고(#2544 observed:false), 회수 직후엔 한동안 라이브로 남는다(실측 2026-09-10: 같은 목록이 3분 사이
  //  라이브 168/중단 10 → 라이브 24/중단 154 로 뒤집혔다). 그 틱에 세션을 열면 이 화면은 «살아 있다» 고 믿어
  //  터미널을 얹고, 프레임은 **단건 메타(tmux has-session 확답)** 로 «중단됨» 을 받아 배너를 띄운다 —
  //  사람이 보는 것은 «멈춰 있는 세션이에요 … [여기서 이어서 열기]» 한 줄뿐이고 대화도 입력창도 없었다
  //  (상민님 신고 2026-09-10). 두 답이 갈릴 때 맞는 쪽은 프레임이다.
  //  ⚠ 그래도 **얼리지 않는다**(2026-09-08 교훈 — 위 hasTerm 머리말): 행이 다시 «살아 있다» 고 오면
  //   update() 가 이 걸쇠를 푼다. 자동으로 터미널에 되돌아가지 않을 뿐, 수기 전환의 문은 그대로 열려 있다.
  //  ⚠ 이 주석은 신호 이름을 **글자 그대로 적지 않는다** — 그 이름의 첫 출현을 «핸들러의 자리» 로 삼는 가드가
  //   있다(scripts/session-open-restore.test.mjs ⑦-b). 여기 적으면 그 가드가 엉뚱한 블록을 잰다.
  let goneByFrame = false;                      // 프레임이 «이 박스 없다» 고 알려 왔다(아래 onTermMsg 의 gone 신호)
  let goneCanRestore = false;                   //  그때 함께 온 «되살릴 수 있다»(서버 메타 canRestore)
  //  #5620 — 그 «없다» 를 들은 시각과, 그 뒤 목록이 «멈춤» 을 실어 온 적이 있나. 목록 행이 걸쇠를 풀어도 되는지는 이 둘이 정한다(lib/stop-latch.ts).
  let goneAt = 0;
  let listSawGone = false;
  let goneBorn: unknown = 0;                    //  #6827 — 그때 목록이 알던, 그 판이 뜬 시각
  //  #5580 후속 — 세션이 꺼질 때 **끝나지 않았던** 마지막 턴(그 턴의 끝 줄 turn_duration 이 없다). 끝난 사유가 고장으로 확인되면
  //   그 턴 끝에 «일하던 중에 끊겼다» 를 단다(markCut). 사유는 늦게 올 수 있다 — 서버는 사라진 세션을 3분 뒤에야 lost 로 적는다.
  let cutTurn: ChatTurn | null = null;
  let frameEnd: EndFactsMsg | null = null;      //  액자가 서버에게 들은 끝난 사유(dropTermFrame) — 목록 행보다 먼저 올 수 있다
  //  ⚠ 자동 되돌리기는 **한 번은 다시 시도한다**. 아래 update() 의 되돌리기 줄은 «한 틱 blip 에서 스스로
  //   빠져나오는 유일한 출구»(2026-09-08)이기도 해서, 프레임이 한 번 죽었다고 영영 닫으면 관측이 회복돼도
  //   그 탭은 터미널을 잃는다. 두 번째로 같은 말을 들으면(= 정말 죽은 세션이다) 그때 자동은 멈춘다 —
  //   안 그러면 목록이 흔들릴 때마다 터미널↔대화를 오가며 화면이 깜빡인다. 수기 전환은 언제나 열려 있다.
  let termGoneN = 0;                            //  프레임이 «박스 없음» 을 말한 횟수
  const dead = (): boolean => goneByFrame || !target.live || !target.alive || !!target.raw?.restorable;
  const canType = (): boolean => !dead();
  /**
   * 이 멈춘 세션을 **말을 거는 것만으로** 되살릴 수 있나 (#2439 ②③).
   *  되살릴 좌표(desired-state)가 있고 · 내 것이고 · 휴지통이 아니어야 한다 — 서버 `/restore` 의 판정과 같은 축이다.
   *  이게 참이면 입력창을 **살려 둔다**: 사람이 «멈춤» 을 읽고 그 자리에서 이어 말할 수 있어야, 읽는 화면과
   *  일하는 화면이 갈리지 않는다.
   */
  //  ⚠ #3847 — 되살릴 근거도 **프레임이 들은 값**을 함께 본다. 목록이 아직 «살아 있다» 고 우기는 동안 그 행엔
  //   restorable 이 없어(라이브 행이니까) 이 술어가 거짓이 되고, 그러면 멈춘 세션인데 입력창이 막힌 화면이 된다.
  const canRevive = (): boolean => dead() && isBox() && (!!target.raw?.restorable || goneCanRestore) && !!target.owned && !target.raw?.trashedAt;
  const caps = (): { read: boolean; answer: boolean } => (target.raw?.chat && typeof target.raw.chat === 'object') ? { read: target.raw.chat.read !== false, answer: target.raw.chat.answer !== false } : { read: true, answer: true };   // 서버 harness-io 능력(행의 chat) — 없으면(구 서버) 둘 다 있는 것으로
  //  #4904 — «그 컴퓨터(멤버 PC)» 갈래(전달 큐 · 문구 · 지켜볼 곳 · 도는 컴퓨터 표시)는 전부 이 값으로 가른다. 멈춤 · 승인은 그 컴퓨터로도 보낸다(#6707).
  //   살아 있는 매니지드 세션의 행엔 세션 호스트 좌표(`sesshost-…`)가 실리는데, 그건 이 게이트웨이의 세션이다(web/lib/node-coord.ts 머리말).
  //   종전엔 그 좌표만 보고 멈춤 · 승인 단추를 막고 전달 큐를 안 물었다 — 서버는 같은 좌표를 이미 접어 받아 준다(#2600 T2 d6).
  //   ⚠ 좌표 **값** 자체가 필요한 자리(중앙 기록 좌표 logSrc · 서버의 409 `node` 응답)는 그대로 target.node 를 싣는다 — 접는 것은 서버가 한다.
  const remoteNode = (): string | null => remoteNodeOf(target.node);
  /** 그 세션이 있는 컴퓨터가 꺼져 있다고 목록이 말하나. 매니지드 세션의 좌표(세션 호스트)는 배포 때마다 잠깐 끊긴다 — 사람의 컴퓨터가 아니라 세지 않는다. */
  const computerOff = (t: SessionChatTarget): boolean => !!remoteNodeOf(t.node) && t.raw?.node?.online === false;
  const canKeys = (): boolean => canType() && caps().answer;

  // 헤더 — 이 세션의 **한 줄 신원**(지금 하는 일 · 상태 · 프로젝트 · 하네스)과 **이 세션에 하는 모든 일**이 여기 모인다.
  //  #1744 로 터미널 페이지의 상단바(파일 탐색기 · 질문 · 화면 복구 · 환경 설정 · 사용법 · 프로젝트 페이지)를 여기로
  //  합쳤다 — 종전엔 세션 화면 안에 터미널 프레임이 뜨면 상단바가 위아래로 둘이었다. 터미널 쪽 것은 사라지고
  //  그 기능은 [파일]·[목차]와 [⋯] 메뉴(터미널 조작)로 이 한 줄에 들어온다.
  // 상태는 **점 하나로만** 말한다(원준 2026-08-26: "세션 상태 보이는데, 이거 그냥 안보이게 해").
  //  글자('대기 중'·'작업 중'…)는 뺐다 — 색이 이미 같은 말을 하고, 이 줄에서 사람이 가장 자주 읽는 것은 세션 이름이다.
  //  ⚠ 정보를 없애지는 않는다: 라벨을 점에 얹어 hover(title)·스크린리더(aria-label)로 그대로 읽힌다.
  const dot = el('span', { class: 'v2-dot', role: 'img' });
  // 상단은 저장된 세션 이름을 우선한다(#6315). 이름이 없으면 pane 제목 → 대화 제목 → 하네스를 쓴다.
  // 이름 고치기(#1719)는 제목 또는 [⋯ ▸ 세션 이름 바꾸기]에서 같은 편집기를 연다.
  const titleHost = el('span', { class: 'sc-titlebox' });
  let titleText = target.label;
  //  사람이 지은 이름인가(lib/sess-name.ts human) — 여기서 방금 고쳤으면 목록이 따라오기 전에도 참이다.
  let titleHuman = target.raw?.labelSource === 'human';
  let renaming = false;
  // 이름은 실행 상태와 무관한 세션 기록이다. 중단된 세션도 서버가 저장된 이름을 고친다.
  const canRename = (): boolean => !!opts.onRename && (opts.canRename ? opts.canRename(target) : target.owned)
    && (target.live || !!target.raw?.restorable);
  // 이름을 안 주고 만든 세션은 이름이 **id 그대로**다(sessions.ts: label = cleanLabel(input.label) || id).
  //  그건 이름이 아니므로 화면에 쓰지 않는다 — 사이드바(side.ts isIdLabel)와 같은 판정.
  const idLabel = (x: string): boolean => isIdLabel(String(x || '').trim()) && !isSessionTitle(x, target.id, target.raw?.labelSource);
  // 이름 판정과 이름 없는 세션의 대체는 공통 규칙을 쓴다. 상단에서는 프로젝트명 생략을 적용하지 않는다.
  // #6315 — 에이전트가 저장한 이름도 프로젝트명과 같으면 남긴다.
  const face = () => sessNameFace({
    id: target.id, label: titleText, labelSource: target.raw?.labelSource,
    work: sessWork(target, target.projectName),
    harness: String(target.raw?.harness || ''),
    human: titleHuman,
  }, '');
  const penIc = (): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'sc-title-pen', 'aria-hidden': 'true' }, sv('path', { d: 'M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z' }));
  //  이름 뒤의 번호 — 이 세션이 맡은 태스크 번호다(세션 = 태스크, #4084). 프로젝트 문패의 `#번호` 와 같은 꼴로 적는다
  //   (원준 2026-10-10: «세션 제목 뒤에도 프로젝트처럼 #nnnn 해서 세션 번호 같이 적어 달라»). 태스크가 없는 세션(프로젝트 밖)은 안 적는다.
  function paintTitle(): void {
    if (renaming) return;
    paintTitleName();
    const no = Number(target.raw?.taskNo || 0);
    const noEl = no > 0 ? el('span', { class: 'sc-title-no mono', text: '#' + no, title: '이 세션이 맡은 태스크 번호입니다.' }) : null;
    //  #5319 큰 머리도 번호는 **이름 바로 뒤**다(원준 2026-11-05 «#nnnn 이거는 세션 이름 바로 옆에») — 종전 v2 는 이름 아랫줄로 내렸다.
    if (noEl) titleHost.append(noEl);
  }
  function paintTitleName(): void {                    // 고치는 중엔 손대지 않는다(20초 폴링이 입력 중인 칸을 지우면 안 된다)
    const tip = [idLabel(titleText) ? '' : titleText, target.id].filter(Boolean).join(' · ');   // 이름 없는 세션은 id 를 두 번 쓰지 않는다
    const f = face();
    const name = f.named ? f.main : '';
    const job = !f.named && !f.untitled ? f.main : '';
    // 유효한 저장 이름이 있으면 그 이름, 없으면 '지금 하는 일'을 표시한다.
    if (name) {
      titleHost.replaceChildren(
        canRename()
          ? el('button', { class: 'sc-title sc-title-btn', type: 'button', title: '세션 이름 바꾸기', onclick: () => startRename() },
            el('span', { class: 'sc-title-t', text: name }), penIc())
          : el('b', { class: 'sc-title', title: tip, text: name }));
      // ⚠ pane 제목을 이름 **옆에** 덧붙이지 않는다(원준 2026-08-27 "이건 어디서 나온 말이지? 필요없는 말").
      //  pane 제목은 하네스가 첫 화제로 한 번 찍는 도장이라 긴 세션에선 낡은 말이고, 이름이 이미 세션을
      //  말하는 줄에 낡은 부제까지 서면 소음이다. 이름이 없을 때만(아래) 그 도장이 제목 노릇을 한다.
      return;
    }
    if (job) {
      if (!canRename()) { titleHost.replaceChildren(el('b', { class: 'sc-title', title: tip, text: job })); return; }
      // 앱의 좁은 창에서는 연필이 숨기도 한다. 제목 자체를 한 번 눌러 열 수 있게 한다.
      titleHost.replaceChildren(el('button', { class: 'sc-title sc-title-btn', type: 'button',
        title: '세션 이름 바꾸기', onclick: () => startRename() },
        el('span', { class: 'sc-title-t', text: job }), penIc()));
      return;
    }
    const t = f.main;   // 하네스 이름 또는 «이름 없는 세션» — 사이드바와 같은 글
    titleHost.replaceChildren(canRename()
      ? el('button', { class: 'sc-title sc-title-btn', type: 'button', title: '세션 이름 바꾸기', onclick: () => startRename() },
        el('span', { class: 'sc-title-t', text: t }),
        // 연필은 손을 올렸을 때만 나타난다 — 늘 보이면 머리줄의 조작부가 하나 늘고, 아예 없으면 고칠 수 있다는 걸 아무도 모른다.
        penIc())
      : el('b', { class: 'sc-title', title: tip, text: t }));
  }
  function startRename(): void {
    if (renaming || !canRename()) return;
    renaming = true;
    const host2 = titleHost;   // 고치는 자리는 언제나 제목 — pane 이름이 떠 있어도 그 자리에 이름 입력칸이 열린다
    const input = el('input', { class: 'sc-title-in', type: 'text', maxlength: '80', value: idLabel(titleText) ? '' : titleText, placeholder: '세션 이름', 'aria-label': '세션 이름', spellcheck: 'false' }) as HTMLInputElement;
    let closed = false;
    const done = (): void => { renaming = false; paintTitle(); };
    const cancel = (): void => { if (closed) return; closed = true; done(); };
    const save = async (): Promise<void> => {
      if (closed) return;
      const to = input.value.replace(/\s+/g, ' ').trim();
      if (!to || to === titleText) { cancel(); return; }
      closed = true;
      input.disabled = true;
      try {
        await opts.onRename!(to);
        titleText = to;
        titleHuman = true;
        toast('세션 이름을 바꿨습니다.');
      } catch (e: any) {
        toast('이름을 바꾸지 못했습니다. ' + (e && e.message ? e.message : e), true);
      }
      done();
    };
    input.onkeydown = (e: KeyboardEvent) => {
      if (e.isComposing) return;             // 한글 조합 중의 Enter 는 확정이지 저장이 아니다
      if (e.key === 'Enter') { e.preventDefault(); void save(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    };
    input.onblur = () => { void save(); };   // 다른 데를 누르면 그대로 저장(취소는 Esc)
    host2.replaceChildren(input);
    input.focus();
    input.select();
  }
  paintTitle();
  // 겉에 둘 것 = **화면이 깨졌을 때 손이 바로 가야 하는 것**(화면 복구) 하나다. 보기 전환·목차처럼 가끔 쓰는
  //  것은 [⋯] 안으로 내린다(상민님 2026-08-19) — 종전엔 반대라 복구가 메뉴 두 단계 뒤에 있었다.
  //  ★ [환경 설정]은 2026-09-11 에 겉에서 **뺐다**(원준: «화면 복구가 중요한거야»). 글꼴·테마·커서·스크롤은
  //   한 번 정하면 다시 안 여는 값이라 겉에 상주할 이유가 없다. [⋯ ▸ 터미널] 에 이미 같은 줄이 있어
  //   **기능은 그대로**고 줄만 돌려준다. 반면 [화면 복구]는 연결 상태와 한 덩어리로 끝까지 남는다 —
  //   «지금 어떤가»와 «그걸 고치는 단추»는 같이 있어야 서로를 설명한다.
  //  ⚠ 종전의 `sc-act-dup`(= [⋯] 안에 사본이 있으니 좁아지면 먼저 접는다)은 **뗐다**(원준 2026-09-10):
  //   이 둘은 폭으로 사라지지 않는다. 자주 쓰는 것을 먼저 접는 순서가 뒤집혀 있었다(36-chat.css 사다리 주석).
  const chatBadge = el('span', { class: 'sc-beta', text: '베타', hidden: true, title: '대화 화면은 베타입니다. 표시가 어긋나면 터미널로 보세요' });
  const fixBtn = el('button', { class: 'btn-text sc-act', type: 'button', text: '화면 복구', title: '화면이 깨지거나 어긋났을 때 재연결로 복구합니다', onclick: () => termAct('reconnect') }) as HTMLButtonElement;
  // 상단바 통합(#1744) — 터미널 페이지가 갖고 있던 것들이 이 줄로 온다: [파일](우패널 탐색기) · 연결 상태 · [⋯](터미널 조작).
  const filesBtn = el('button', { class: 'btn-text sc-act', type: 'button', text: '파일', title: '이 세션의 작업 폴더를 오른쪽 패널에서 봅니다(업로드·다운로드)', onclick: () => {
    const on = opts.onToggleFiles ? opts.onToggleFiles() : false;
    filesBtn.classList.toggle('sc-act-on', on);
  } }) as HTMLButtonElement;
  //  [자료](#4088 후속, 원준 2026-09-23: "터미널 세션하고 나서 자료같은거 생기면 그 터미널 세션에서 자료를 바로 보러가고 다운받거나
  //   뷰어 할 수 있는게 있으면 좋겠는데") — 칸 셸의 머리줄에서 곁칸의 자료 칸을 켠다(폰: 오른쪽 서랍이 열린다). 종전엔 폰에서
  //   자료로 가는 입구가 맨 윗줄의 [타임라인] 단추뿐이었고, 그 이름으론 아무도 자료를 거기서 찾지 않았다.
  //   위 [파일](onToggleFiles)은 팝아웃(우패널) 것이라 둘이 같이 뜨지 않는다.
  const filesGoBtn = el('button', { class: 'btn-text sc-act sc-act-files', type: 'button', title: '이 세션의 자료를 엽니다', 'aria-label': '세션 자료 열기',
    onclick: () => { if (opts.onOpenFiles) opts.onOpenFiles(); } },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-act-ic', 'aria-hidden': 'true' },
      sv('path', { d: ICONS.folder })),   // #4233 — 우측 사이드바 「자료」 탭과 같은 둥근 폴더(원준 2026-10-04)
    el('span', { class: 'sc-files-label', text: opts.filesLabel || '자료' })) as HTMLButtonElement;
  //  #4443 [붙은 앱](원준 10-08 «이런 곁칸도 모바일에서 좀 대응되게»). 폰에서 붙은 앱으로 가는 길이 [자료] → 서랍의 탭 하나뿐이었다.
  //   붙은 목록이 오면 그 앱의 아이콘 · 이름으로 선다(여럿이면 «앱 n개»). 넓은 폭에선 CSS 가 숨긴다(36-chat.css .sc-act-app).
  const appDoor = opts.appDoor;
  const appGoBtn = appDoor ? el('button', { class: 'btn-text sc-act sc-act-app', type: 'button', hidden: true, onclick: () => appDoor.open() }) as HTMLButtonElement : null;
  const paintAppDoor = (d: { title: string; count: number; icon: SVGElement | null } | null): void => {
    if (!appGoBtn) return;
    appGoBtn.hidden = !d;
    if (!d) { replaceKids(appGoBtn); return; }
    //  여럿이면 보이는 글자가 «앱 n개» 다. 이름표가 «붙은 앱 앱 n개» 로 겹치지 않게 수로 말한다(보이는 글자는 이름표 안에 그대로 든다).
    const one = d.count <= 1;
    appGoBtn.title = one ? `이 세션에 추가한 앱 「${d.title}」을(를) 사이드바에서 엽니다` : `이 세션에 추가한 앱 ${d.count}개를 사이드바에서 엽니다`;
    appGoBtn.setAttribute('aria-label', one ? `추가한 앱 ${d.title} 열기` : `추가한 앱 ${d.count}개 열기`);
    replaceKids(appGoBtn, d.icon, el('span', { class: 'sc-act-app-t', text: d.title }));
  };
  //  let — 그 자리에서 새 id 를 이어받으면(#6165 adoptRevivedId) 새 세션의 붙은 목록으로 다시 건다.
  let offAppDoor = appDoor && appGoBtn ? appDoor.watch(paintAppDoor) : null;
  //  #6165 — [새 창으로 열기] 주소는 붙일 때의 세션 id 로 만들어져 온다. 그 자리에서 새 id 를 이어받은 뒤엔 그 id 로 연다(꺼진 옛 세션이 아니라).
  const hrefNow = (href: string): string => (target.id === first.id ? href : href.split(encodeURIComponent(first.id)).join(encodeURIComponent(target.id)));
  const termStatusEl = el('span', { class: 'sc-termstat', hidden: true });
  // 런타임 신원 — 하네스 · 모델 · 추론강도 · 노드를 **한 덩어리**로 묶은 알약(#1719, 원준님 2026-08-21).
  //  종전엔 이 넷이 각각 다른 옷을 입고(하네스·모델은 mono, 상태·노드는 sans) 가운뎃점으로만 이어져
  //  '애매하게 다른' 줄이었다. 구분은 글꼴이 아니라 **묶음**으로 한다 — 머리줄에 남는 축은 이제 둘뿐이다:
  //  자주 바뀌는 **상태**(점+라벨)와, 잘 안 바뀌는 **무엇으로 도는가**(이 알약).
  // 살아 있지 않거나 남의 세션이면 읽기 전용으로 남고, 내가 만든 라이브 세션은 바로 아래 실행 설정 선택기가 대신한다.
  const runEl = el('span', { class: 'sc-run', hidden: true });
  const moreBtn = el('button', { class: 'btn-text sc-act', type: 'button', glyph: '⋯', title: '이 세션에 할 수 있는 것들', 'aria-label': '더 보기', onclick: () => openMore() }) as HTMLButtonElement;
  //  #4229 후속(원준 2026-09-26) — 폰의 세션 화면은 맨 위 줄(≡·검색)을 걷고 터미널이 화면을 다 쓴다. 사이드바는 이 단추로 연다
  //   (셸의 ☰ 과 같은 서랍 — 셸이 준 onOpenSidebar). 사이드바가 없는 화면(팝아웃·클래식)엔 단추가 없다. 데스크톱에선 CSS 가 숨긴다.
  const openSidebar = opts.onOpenSidebar;
  const sideBtn = openSidebar ? el('button', { class: 'sc-side', type: 'button', 'aria-label': '사이드바 열기', title: '사이드바 열기', onclick: () => openSidebar() },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-side-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M4 7h16M4 12h16M4 17h16' })),
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-side-ic sc-side-ic--fold', 'aria-hidden': 'true' }, sv('path', { d: ICONS.panel }))) as HTMLButtonElement : null;
  //  펼친 접는 아이폰(#6915)에서는 사이드바가 늘 서 있다 — 같은 단추가 그 칸을 접고 펴며, 그림은 데스크톱의 사이드바 단추와 같다(52-fold.css).
  const offSidebar = sideBtn ? opts.watchSidebar?.((open) => {
    const label = open === null ? '사이드바 열기' : open ? '사이드바 접기' : '사이드바 펴기';
    sideBtn.setAttribute('aria-label', label); sideBtn.title = label;
    if (open === null) sideBtn.removeAttribute('aria-expanded'); else sideBtn.setAttribute('aria-expanded', String(open));
  }) : undefined;
  const phoneHome = openSidebar ? el('a', { class: 'sc-phone-home', href: '#/', 'aria-label': '홈으로' },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-phone-home-ic', 'aria-hidden': 'true' },
      sv('path', { d: MOBILE_HOME_PATH }))) : null;
  // ★ 프로젝트 이름은 이 줄에 두지 않는다(원준님 2026-08-20) — 세션 이름을 걷어낸 것과 **같은 이유**다.
  //  그 이름은 화면에 이미 있다: 왼쪽 사이드바의 고정된 프로젝트 줄과 우패널 머리의 사실 줄(v2-sfacts). 머리줄에
  //  한 번 더 적으면 같은 말이 세 자리를 차지하고, 길면(실측: 40자 넘는 프로젝트명) 조작부까지 밀어냈다.
  //  붙이기·바꾸기·떼기(#1749)는 사라지지 않고 [⋯ ▸ 이 세션] 으로 내려간다 — 세션 이름 바꾸기와 같은 자리다.
  paintTitle();
  // ── 함께 보는 사람(#2116 → #3778) ─────────────────────────────────────────────
  //  얼굴 스택이 **곧 공유 입구**다 — 따로 [공유] 글자 버튼을 두지 않는다(구글 문서·피그마의 그 관습).
  //  ⚠ 혼자여도 숨기지 않는다(원준 2026-08-26, 문패에 있던 시절의 결정을 그대로 잇는다): 얼굴 줄이 **늘 그
  //   자리에 있다**는 사실 자체가 «여기 사람이 보인다»를 말한다 — 있다 없다 하면 아무도 그 자리를 안 쳐다본다.
  //  마지막 칩 [＋] 가 «부를 수 있다»를 말한다 — 얼굴만 있으면 눌러 볼 생각을 안 한다.
  const FACE_MAX = 3;   // 넘으면 접는다 — 네 번째부터는 이름이 아니라 '몇 명 더'가 알고 싶은 것이다
  const facesEl = el('button', { class: 'sc-faces', type: 'button', hidden: true }) as HTMLButtonElement;
  function paintFaces(): void {
    const sh = shareSessOf(target);
    // 공유할 대상이 없으면(기록만 남은 행 등) 자리를 비운다 — 눌러서 "무엇을?"이 되지 않게.
    if (!sh) { facesEl.hidden = true; return; }
    //  초대 명단(소유자 + 초대받은 사람)이 줄이다 — 지금 보고 있는 사람은 진하게, 아직 안 보는 사람은 흐리게(lib/face-roster).
    const vs = viewersOf(target.id);
    const all = faceRoster(sh.owner, sh.invites, vs, String((state.me as any)?.userId || ''), personDisplayName);
    const shown = all.slice(0, FACE_MAX);
    const rest = all.length - shown.length;
    const roster = all.map((f) => f.name + (f.here ? '' : ' (안 보는 중)')).join(', ');
    facesEl.title = sh.owned
      ? '초대한 사람: ' + roster + '\n눌러서 함께 볼 사람을 고릅니다'
      : '이 세션을 볼 수 있는 사람: ' + roster;
    facesEl.setAttribute('aria-label', sh.owned ? '함께 볼 사람 고르기' : '볼 수 있는 사람 보기');
    //  ⚠ 여기서 DOM 의 replaceChildren 을 직접 부르지 않는다 — el() 과 달리 null 을 안 걸러 문자열 "null" 이
    //   텍스트 노드로 박힌다(실측 2026-09-10: 보는 사람이 하나뿐이라 rest 가 0 이던 화면에 «null» 이 찍혔다).
    //   replaceKids 가 el() 과 **같은 자식 규칙**으로 그 자리를 받는다(lib/dom.ts).
    replaceKids(facesEl,
      ...shown.map((v) => personFace(v.id, v.here ? 'sc-face' : 'sc-face sc-face-off', v.name)),
      rest > 0 ? el('span', { class: 'sc-face sc-face-more', text: '+' + rest }) : null,
      el('span', { class: 'sc-face sc-face-add', glyph: '＋' }));
    facesEl.hidden = false;
  }
  //  저장하면 명단을 바로 줄에 반영한다 — 사이드바 목록을 다시 받을 때까지 옛 명단이 남지 않게.
  facesEl.onclick = () => {
    const sh = shareSessOf(target);
    if (sh) openSharePopover(facesEl, sh, (invites) => { try { (target.raw ||= {}).invites = invites; } catch (_) { /* 읽기 전용이면 다음 목록 갱신이 맞춘다 */ } paintFaces(); });
  };
  paintFaces();
  //  얼굴 줄이 바뀌면 **이 세션 것일 때만** 다시 그린다(presence 가 '바뀐 것'만 알려준다).
  const offViewers = onViewers((sid) => { if (sid === target.id) { paintFaces(); settleTermHold(); releaseYield(); } });   // #4996 — 기다리던 얼굴 줄이면 판정도

  //  ★ 연결 상태와 [화면 복구] 는 **한 덩어리**다(원준 2026-09-10) — «지금 어떤가»와 «그걸 고치는 단추»라
  //   서로를 설명한다. 테두리 하나를 같이 쓰므로 손을 얹으면 둘이 함께 뜬다.
  const fixPair = el('span', { class: 'sc-pair' }, termStatusEl, el('span', { class: 'sc-pair-sep', 'aria-hidden': 'true' }), fixBtn);
  //  #5319 [복제] · [옮기기] — 프로젝트 문패에서 내려왔다(문패는 프로젝트를 말하고, 세션에 하는 일은 세션 머리줄이 쥔다).
  //   [자료] 와 같은 글자 단추(.sc-act). 누가 볼 수 있나는 셸의 술어(canFork · canMove)가 정하고, 행이 바뀔 때마다 다시 잰다(paintActs).
  const forkBtn = opts.onFork ? el('button', { class: 'btn-text sc-act sc-act-fork', type: 'button', hidden: true,
    title: '지금까지의 대화를 아는 새 세션을 하나 더 만듭니다. 이 세션은 그대로 남습니다.', 'aria-label': '이 세션 복제하기',
    onclick: (e: MouseEvent) => opts.onFork!(e.currentTarget as HTMLElement) },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-act-ic', 'aria-hidden': 'true' }, sv('path', { d: ICONS.copy })),
    el('span', { text: '복제' })) as HTMLButtonElement : null;
  const moveText = opts.moveLabel || '옮기기';
  const moveBtn = opts.onMove ? el('button', { class: 'btn-text sc-act sc-act-move', type: 'button', hidden: true,
    title: moveText === '옮기기' ? '이 세션을 다른 프로젝트로 옮기거나 프로젝트에서 뗍니다' : '이 세션을 프로젝트에 붙입니다',
    'aria-label': moveText === '옮기기' ? '이 세션을 다른 프로젝트로 옮기기' : '이 세션을 프로젝트에 붙이기',
    onclick: () => opts.onMove!() },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-act-ic', 'aria-hidden': 'true' }, sv('path', { d: ICONS.sessMove })),
    el('span', { text: moveText })) as HTMLButtonElement : null;
  //  #5319 3-B(원준 2026-11-06 «복제나 옮기기를 좀 하나로 묶어서 하고 그거 누르면 그 다음에 둘 중 하나를 고르게») — 둘 다 되면
  //   [복제·옮기기 ▾] 한 단추가 서고, 누르면 두 줄 메뉴(이름 + 한 줄 설명)에서 고른다. 하나만 되면 그 단추가 메뉴 없이 그대로 선다.
  //   이름은 안에 든 둘을 그대로 말한다 — «세션 ▾» 은 바로 옆 [⋯](이 세션에 할 수 있는 것들)와 같은 말이라 메뉴가 둘로 읽혔다(목업 v3).
  const subSep = el('span', { class: 'sc-sub-sep', 'aria-hidden': 'true' });   // 둘째 줄 «얼굴 · 자료 │ 복제·옮기기» 의 금 — paintActs 가 켜고 끈다
  const duoBtn = forkBtn && moveBtn ? el('button', { class: 'btn-text sc-act sc-act-duo', type: 'button', hidden: true,
    title: '이 세션을 복제하거나 다른 프로젝트로 옮깁니다', 'aria-haspopup': 'menu', 'aria-label': '복제 · 옮기기',
    onclick: () => openDuo() },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-act-ic', 'aria-hidden': 'true' }, sv('path', { d: ICONS.copy })),
    el('span', { class: 'sc-act-duo-t', text: '복제·옮기기' })) as HTMLButtonElement : null;
  let duoClose: (() => void) | null = null;
  let duoPanel: HTMLElement | null = null;
  function openDuo(): void {
    if (!duoBtn) return;
    if (duoPanel?.isConnected) { duoClose?.(); return; }   // 다시 누르면 닫는다
    const pick = (run: () => void) => () => { duoClose?.(); run(); };
    const row = (icon: string, name: string, desc: string, run: () => void): HTMLElement =>
      el('button', { class: 'sc-duo-it', type: 'button', role: 'menuitem', onclick: pick(run) },
        sv('svg', { viewBox: '0 0 24 24', class: 'sc-duo-ic', 'aria-hidden': 'true' }, sv('path', { d: icon })),
        el('span', { class: 'sc-duo-tx' }, el('b', { text: name }), el('span', { text: desc }))) as HTMLElement;
    const panel = el('div', { class: 'sc-duo-pop', role: 'menu', 'aria-label': '복제 · 옮기기' },
      row(ICONS.copy, '복제', '지금까지의 대화를 아는 세션을 하나 더', () => opts.onFork!(duoBtn)),
      row(ICONS.sessMove, moveText, moveText === '옮기기' ? '다른 프로젝트로 옮기거나 프로젝트에서 뺍니다' : '이 세션을 프로젝트에 연결합니다', () => opts.onMove!())) as HTMLElement;
    duoPanel = panel;
    duoClose = anchoredPopover(duoBtn, panel);
    //  단추가 오른쪽 끝이라 판의 오른쪽 끝을 단추에 맞춘다(왼쪽에 맞추면 곁칸 위로 넘어간다).
    const r = duoBtn.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(r.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8)) + 'px';
    (panel.querySelector('button') as HTMLButtonElement | null)?.focus();
  }
  function paintActs(): void {
    const f = !!opts.canFork?.(target), m = !!opts.canMove?.(target);
    const duo = !!duoBtn && f && m;
    if (duoBtn) duoBtn.hidden = !duo;
    if (forkBtn) forkBtn.hidden = !f || duo;
    if (moveBtn) moveBtn.hidden = !m || duo;
    subSep.hidden = !(f || m);   // 둘째 줄 왼쪽 «얼굴 · 자료 │ 복제·옮기기» 의 세로 금 — 오른쪽이 비면(남의 세션) 금도 없다
  }
  paintActs();
  const readPath = sv('path', { d: ICONS.expand });
  const readBtn = el('button', { type: 'button', class: 'btn-text sc-act sc-read',
    title: '메뉴와 입력창 접기', 'aria-label': '메뉴와 입력창 접기', 'aria-expanded': 'true',
    onclick: () => setReading(!wrap.classList.contains('sc-reading')) },
    sv('svg', { viewBox: '0 0 24 24', class: 'sc-act-ic', 'aria-hidden': 'true' }, readPath)) as HTMLButtonElement;
  const headR = el('div', { class: 'sc-head-r' },
    opts.onOpenFiles ? filesGoBtn : null,
    appGoBtn,
    opts.onToggleFiles ? filesBtn : null,
    duoBtn, forkBtn, moveBtn,
    opts.bigHead ? null : fixPair,   // 보이기는 setMode 가 정한다 — 늦게 붙는 터미널에도 자리가 남게 항상 DOM 에 둔다(큰 머리면 이름 아랫줄)
    moreBtn, readBtn);
  //  #3784 — 머리줄 우클릭 = 이 세션의 메뉴(사이드바 행과 같은 것). 표만 단다 — 셸 배선이 읽는다.
  //  #5319 큰 머리(4차 1안, 원준 2026-11-05) — 두 줄 격자. 왼쪽 위 [● 이름 #번호 · 얼굴 · 배지], 왼쪽 아래 [연결 상태 | 화면 복구 · 노드],
  //   오른쪽 위 [자료 · 복제 · 옮기기 · ⋯], 오른쪽 아래 [모델 · 추론강도](runTop — 아래에서 맨 뒤에 붙인다). 하네스 고르기는 [⋯ ▸ 이 세션 설정] 에만.
  //  #5319 3-B(원준 2026-11-06) — 넓은 화면(>900)의 큰 머리는 두 줄이다:
  //   첫 줄  [● 이름 #번호] ……………………… [연결 상태 | 화면 복구] [⋯]
  //   둘째 줄 [얼굴 ＋] [자료] │ [복제·옮기기 ▾] ……… [모델 · 추론강도]
  //   자주 누르는 [화면 복구] 가 오른쪽 위다(원준 «마우스가 주로 오른쪽에서 놀거같으니까 자주 누르는 버튼은 오른쪽에») — 처음 3-B 는
  //   [복제·옮기기] 가 오른쪽 위, 연결 상태가 둘째 줄 왼쪽이었다. 폰(≤900)은 머리가 떠 있는 한 줄이라 종전 자리(얼굴 = 이름 옆,
  //   자료·복제·옮기기 = 오른쪽 단추 군, 연결 상태 = 아랫줄)로 되돌린다 — 폭이 문턱을 넘나들면 그때 옮긴다(placeHead).
  const topRow = el('div', { class: 'sc-head-top' }, dot, titleHost, facesEl, chatBadge);
  const subLead = el('span', { class: 'sc-sub-lead' });
  const subActs = el('span', { class: 'sc-sub-acts' });
  const metaEl = el('span', { class: 'sc-meta' }, runEl);
  //  ⚠ fixPair(연결 칩 · 화면 복구)는 **큰 머리일 때만** 여기 — 작은 머리는 headR 에 이미 들어 있고, el() 이 자식을 **옮기므로** 여기 넣으면
  //   붙지 않는 subEl 로 떨어져 칩이 DOM 에서 사라진다(scripts/term-warm-runtime.test.mjs W18 이 잡았다).
  const subEl = el('div', { class: 'sc-sub' }, subLead, subSep, subActs, ...(opts.bigHead ? [fixPair] : []), metaEl);
  const phoneHeadMq = window.matchMedia('(max-width: 640px)');
  const wideMq = opts.bigHead && typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 901px)') : null;
  const leadParts = (): HTMLElement[] => [opts.onOpenFiles ? filesGoBtn : null, appGoBtn].filter((n): n is HTMLButtonElement => !!n);
  const sessActs = (): HTMLElement[] => [duoBtn, forkBtn, moveBtn].filter((n): n is HTMLButtonElement => !!n);
  function placeHead(): void {
    if (!wideMq) { if (phoneHeadMq.matches) head.append(fixPair); else headR.insertBefore(fixPair, moreBtn); return; }
    if (wideMq.matches) { subLead.append(facesEl, ...leadParts()); subActs.append(...sessActs()); headR.insertBefore(fixPair, moreBtn); }
    else {
      topRow.insertBefore(facesEl, chatBadge);
      headR.prepend(...leadParts());
      for (const b of sessActs()) headR.insertBefore(b, moreBtn);
      subEl.insertBefore(fixPair, metaEl);
    }
    if (phoneHeadMq.matches) head.append(fixPair);
  }
  phoneHeadMq.addEventListener('change', placeHead);
  wideMq?.addEventListener('change', placeHead);
  const head = el('div', { class: 'sc-head' + (opts.bigHead ? ' sc-head--big' : ''), 'data-ctx': 'session', 'data-sid': first.id },
    opts.bigHead
      ? el('div', { class: 'sc-head-l' },
        sideBtn, phoneHome,
        el('div', { class: 'sc-head-main' }, topRow, subEl))
      : el('div', { class: 'sc-head-l' },
        //  ★ 얼굴 스택은 **세션 이름 바로 오른쪽**이다(원준 2026-09-10) — «이 세션은 무엇이고 누가 보나»가
        //   한 덩어리로 읽힌다. 종전엔 오른쪽 조작부에 섞여 있어 조작 단추처럼 보였다.
        sideBtn, phoneHome, dot, titleHost, facesEl, chatBadge,
        el('span', { class: 'sc-meta' }, runEl)),
    headR);
  placeHead();

  const chatHost = el('div', { class: 'sc-chat' });
  const termHost = el('div', { class: 'sc-term', hidden: true });
  const waitBar = el('div', { class: 'sc-ask', role: 'status', hidden: true });   // #6787 — 답을 기다린다는 안내(paintState 가 채운다)
  //  #6706 — 이 세션의 컴퓨터를 바꾸는 중이거나 그 컴퓨터가 끊겼을 때의 한 줄(paintPlace). 보기를 오가도 늘 머리줄 아래에 있다.
  const placeBar = el('div', { class: 'sc-wait', role: 'status', hidden: true });
  //  #6999 — AI 가 로그인 탓에 꺼졌을 때 그 사실과 로그인을 여기서 받는다(session-login-bar). 행이 바뀔 때마다 paintState 가 알린다.
  const loginBar = createLoginBar({
    row: () => ({ id: target.id, harness: String(target.raw?.harness || ''), mine: isBox() && !!target.owned && !target.raw?.trashedAt, moving: moving(), alive: !dead(),
      agentState: String(target.raw?.agentState || ''), endWhy: String(target.raw?.endNote?.why || ''), talk: !!target.raw?.claudeSessionId }),
    reopen: reopenSameTalk,
  });
  const wrap = el('div', { class: 'sc-wrap' }, head, waitBar, placeBar, loginBar.bar, chatHost) as HTMLElement;
  wrap.append(termHost);
  host.replaceChildren(wrap);

  // ── 사용하는 컴퓨터(#6706) — 이 세션이 지금 도는 자리와 진행 중인 바꾸기. 묻고 따라가는 일은 아래 askPlace · followPlace.
  let place: SessionPlace | null = null;       // 마지막으로 들은 답. 주인이 아니거나 바꿀 수 없는 세션이면 null
  let placeAttempt = '';                       // 이 화면이 붙어 있는 판 — 답의 번호가 이것과 다르면 세션이 다른 자리에서 새로 떴다
  let placeAsked: PlaceMove | null = null;     // 처음 본 바꾸기 — 고른 자리에서 못 열고 다른 데서 열렸으면 그렇게 말한다
  let placeMoving = false;                     // 서버가 «바꾸는 중» 이라며 되살리기를 돌려보냈다 — 다음 답이 올 때까지
  let placePick: { node: string; sent: boolean } | null = null;   // 쉬는 세션의 컴퓨터를 막 골랐다 — 서버에 건 뒤(sent) 첫 답이 올 때까지
  let placeAlive = false;                      // 마지막으로 자리를 들을 때 세션이 떠 있었다
  let placeUntil = 0;                          // 이때까지는 곧 달라질 답이다 — 조용해도 되묻는다
  let placeSaid: PlaceLine | null = null;      // 꺼 둔 컴퓨터를 켜는 중이거나 끝내 못 바꾼 까닭 — 서버가 모르는 것이라 화면이 들고 있는다
  let foldedSeen = '';                         // 떠나지 못하고 접힌 이동 가운데 [닫기] 로 치운 것
  let placeView: (() => void) | null = null;   // 컴퓨터를 보여 주는 창이 떠 있다 — 그동안 되묻고 답마다 부른다
  let placeTimer = 0;
  let seenOn = '';                            // 이 화면이 붙어 있는 것을 본 컴퓨터(#6909 offSettled)
  let offMoved = false;                        // 끊긴 동안 보는 화면이 바뀌었다
  let offAt = 0, offTimer = 0;                 // 그 컴퓨터가 끊긴 것을 처음 본 때
  let placeSeq = 0;
  let placeShown = '';
  /** 방금 따라간 자리. 목록은 최대 8초 늦어 옛 컴퓨터를 실어 온다 — 그 행을 고쳐 받는다(atPlace). */
  let followed: { from: string; at: string; name: string; t: number } | null = null;
  const nodeAt = (t: SessionChatTarget): string => remoteNodeOf(t.node) || '';
  /** 바꾸는 중인가 — 그동안은 어디에도 떠 있지 않은 것이 정상이다. 되살리지 않고, 멈춘 세션이라 말하지 않고, 친 말은 서버에 맡긴다.
   *  예약 단계라도 서버가 지금 컴퓨터의 입력을 막았으면(sealed) 바꾸는 중이다. 막지 않았으면 턴이나 작업이 끝나기를 기다리는 것이라 하던 대로 쓴다.
   *  예약만 들은 판도 그 뒤에 세션이 꺼졌으면 이미 떠난 것이다 — 액자가 «없다» 고 알리는 때가 다음 답보다 빠르다. 끊긴 컴퓨터 대신 이어받는 중(lost)이어도 같다. */
  const moving = (): boolean => placeMoving || !!placePick || (!!place?.move && (place.move.stage !== 'reserved' || !!place.move.sealed || place.move.lost || (placeAlive && dead())));
  /** 세션이 있는 컴퓨터가 꺼져 있어도 보낸 말을 서버가 받아 두는 세션인가(#6895). 다른 컴퓨터가 이어받거나 그 컴퓨터가 돌아오면 전한다. 되살리기는 그 컴퓨터를 켜야 해서 안 된다.
   *  쓰지 않아 꺼 둔 격리 실행은 되살리면 켜진다. */
  const serverKeeps = (): boolean => computerOff(target) && !!place?.guard?.automatic && !place.choices.some((c) => c.here && c.asleep);

  // 실행 설정 — 트랜스크립트 줄에서 현재 모델·추론강도를 읽고(user.permissionMode · assistant.message.model · assistant.effort),
  // 상단 선택기로 바꾼다. 런타임 변경을 지원하는 CLI 는 그 자리에서 바꾸고, 지원하지 않는 CLI·다른 하네스는 같은 폴더와
  // 최근 대화를 넘긴 새 프로세스로 이어 연다. 구현 방식과 무관하게 사용자는 여기서 고른 뒤 곧바로 이어 입력한다.
  const chipMode = el('span', { class: 'dt-chip', hidden: true });
  const chipProv = el('span', { class: 'dt-chip sc-ax-h', hidden: true });
  const selHarness = el('select', { class: 'dt-chip dt-chip-sel sc-run-harness sc-ax-h', hidden: true, 'aria-label': 'AI 종류' }) as HTMLSelectElement;
  const chipModel = el('span', { class: 'dt-chip sc-ax-me', hidden: true });
  const chipEffort = el('span', { class: 'dt-chip sc-ax-me', hidden: true });
  const selModel = el('select', { class: 'dt-chip dt-chip-sel sc-ax-me', hidden: true, 'aria-label': '모델' }) as HTMLSelectElement;
  const selEffort = el('select', { class: 'dt-chip dt-chip-sel sc-ax-me', hidden: true, 'aria-label': '추론강도' }) as HTMLSelectElement;
  // 터미널 보기에서도 항상 보이는 상단 실행 설정. **제목 오른쪽, 세션 조작 왼쪽** — 머리줄 하나에 같이 선다
  //  (원준 2026-08-25 "여전히 두 줄이잖아"). 종전엔 폭이 좁아질 때 겹칠까 봐 아예 둘째 줄을 강제(flex 1 1 100%)
  //  했는데, 그러면 넓은 화면에서도 늘 두 줄이었다. 지금은 들어가면 한 줄, 안 들어가면 저절로 다음 줄로 접힌다
  //  (.sc-head 가 flex-wrap 이라 겹칠 일은 없다 — 좁아지면 제목이 먼저 …로 줄고, 그 다음에 이 묶음이 내려간다).
  //  ★ 이 묶음에 이름을 둔다 — [⋯] 설정 창이 열릴 때 **선택기를 복제하지 않고 그 자리로 데려갔다가**
  //   닫을 때 여기로 되돌리기 때문이다(openMore). 배선이 하나뿐이라 두 자리가 갈릴 일이 없다.
  const runTop = el('span', { class: 'dt-chips sc-run-top' }, chipProv, selHarness, chipModel, selModel, chipEffort, selEffort) as HTMLElement;
  //  #5319 큰 머리는 오른쪽 둘째 줄(조작 단추 아래)이라 맨 뒤 — 초점 순서도 위 줄 다음이 된다.
  if (opts.bigHead) head.append(runTop, headGrip()); else head.insertBefore(runTop, headR);
  const chip = (n: HTMLElement, v: string, tip?: string): void => { n.textContent = v; if (tip && tip !== v) n.title = tip; else n.removeAttribute('title'); n.hidden = !v; };
  const MODE_KO: Record<string, string> = { default: '기본', auto: '자동', acceptEdits: '수정 자동승인', bypassPermissions: '전부 자동', plan: '계획', dontAsk: '묻지 않음' };
  // 세션 도중 `/model` 로 모델을 바꾸면 그 사실이 사용자 줄에 남는다("Set model to <b>Opus 5 (1M context)</b> and saved …", ANSI 굵기 포함).
  //  `assistant.message.model` 만 보면 **'마지막 응답에 쓰인 모델'** 이라, 바꾼 뒤 아직 답이 없는 세션은 옛 모델을 가리킨다
  //  (실측 2026-08-18: 한 대화 파일에 claude-fable-5 206줄 + claude-opus-5 233줄 — 터미널은 Opus 인데 칩은 Fable).
  //  줄 순서대로 덮으므로 둘 중 **나중에 나온 사실**이 이긴다. 아래 드롭다운(#1758)의 '지금'도 같은 사실을 따른다 —
  //  내가 방금 고른 값이 여기로 되돌아오는 것이 그 변경이 실제로 먹혔다는 유일한 증거다.
  const SET_MODEL_RE = /Set model to\s+(.+?)(?:\s+and saved\b|$)/i;
  const setModel = (full: string): void => setObserved('model', full.replace(/\s*\([^)]*\)\s*$/, '').trim() || full, full);
  // ⚠ 하네스가 **스스로 만들어 끼운 줄**은 모델이 아니다. Claude Code 는 그런 줄의 model 에 `<synthetic>` 을 적는다 —
  //  실측(2026-08-21, 최근 대화 80개): `<synthetic>` 45줄, 본문은 전부 "You've hit your session limit · resets …"
  //  같은 **자기 안내문**이었다. 그대로 받으면 안내 한 줄이 진짜 모델을 덮어써 머리줄에 '<synthetic>' 이 뜬다
  //  (원준님 신고). 꺾쇠로 감싼 값은 제공자의 모델 id 가 아니라 하네스의 표식이므로 통째로 무시한다 —
  //  이렇게 하면 모르는 제공자(grok·gemini…)의 진짜 id 는 그대로 통과한다(허용목록으로 좁히지 않는 이유).
  //  덮어쓰지 않을 뿐 **지우지도 않는다** — 안내가 떴다고 세션이 쓰던 모델이 바뀐 것은 아니다.
  const realModelId = (m: string): boolean => !!m.trim() && !/^<.*>$/.test(m.trim());

  // 안내와 질문 카드가 앉는 자리 — 대화 목록과 달리 **스크롤에 안 떠내려간다**(입력칸 바로 위).
  const liveDock = el('div', { class: 'cxl-dock' });
  let fontStep = parseFontStep(localStorage.getItem(CHAT_FONT_KEY));   // 글자 크기(#2055) — 지난번에 고른 값

  // 이 화면도 새 세션 입력창과 같은 첨부 통로를 쓴다. 파일을 붙여넣었을 때 경로 문자열만 보내고
  // 바이트가 빠지지 않도록, 세션의 프로젝트 폴더 또는 개인 uploads/에 먼저 올린다.
  const attachments = composerAttach({ projectId: () => Number(target.projectId) || 0 });

  // 대화창 ————
  // 세션의 터미널에 맞춘다. 리브 대화 화면은 그대로 둔다.
  const look = sessionChatLook(first.label, !!opts.chatHome);
  const codexStatus = look === 'tui' && first.raw?.harness === 'codex' ? el('span', { class: 'cx-status' }) : null;
  const view: ChatView = createChatView(chatHost, {
    who: { me: '나', ai: 'AI' },
    // ⚠ '그 컴퓨터로 전달'은 **정말 다른 컴퓨터일 때만** 맞는 말이다(remoteNode).
    placeholder: remoteNode() ? '이 세션에 보내기(그 컴퓨터로 전달)' : '이 세션에 보내기',
    toolLabel,
    thinking: 'fold',
    sendWhileBusy: true,
    style: look,
    codex: !!codexStatus,
    //  tui 에선 권한 모드를 상태 줄이 Claude Code 문법(`⏵⏵ accept edits on`)으로 말한다(setPermissionMode) — 같은 사실을 칩으로 또 쓰지 않는다.
    bar: { left: codexStatus, right: look === 'tui' ? null : el('span', { class: 'dt-chips' }, chipMode) },
    compose: { chips: attachments.chips, button: attachments.btn, fileInput: attachments.fileIn },
    canSendEmpty: () => !!attachments.tail(),
    pathSession: () => target.id,                 // #5650 답 글 속 세션 폴더 경로(`docs/a.md`)를 이 세션 폴더에서 연다
    askHost: liveDock,                            // 스크롤에 떠내려가지 않는 입력칸 바로 위
    //  #5835 — 올리는 중엔 보내지 않는다(아직 안 올라간 파일이 지시에서 조용히 빠진다). 이 판정은 **입력칸을 비우기 전**에 한다 —
    //   종전엔 onSend 안에서 돌아가, 대화창이 이미 비운 입력칸의 글이 사라졌다(상민님 2026-11-30 신고).
    beforeSend: () => {
      if (changingAgent.has(target.id)) {
        toast('새 담당으로 대화를 여는 중입니다. 열린 뒤 보내세요.');
        return false;
      }
      if (!attachments.busy()) return true;
      toast('파일을 올리고 있습니다. 다 올라가면 보내 주세요. 쓰던 글은 그대로 있습니다.');
      return false;
    },
    onSend: async (text) => {
      //  #4695 T5 — 보낸 글은 더 이상 «쓰던 글» 이 아니다(세션별 기억을 비운다). 못 보내 입력칸으로 돌아오면 그때 다시 기억한다.
      window.clearTimeout(composeTimer); saveComposeDraft(target.id, '');
      //  끄기 전에 답을 기다리던 질문이 떠 있으면, 입력칸에 직접 쓴 글은 그 질문의 답이다 — AI 는 그 질문을 기억하지 못하므로 질문을 붙여 보낸다.
      const q = stopQuestionOpen();
      if (q && text.trim()) { text = stopFreeAnswerPrompt(q, text); stopAnsweredAt = stopCardAt; clearStopCard(); }
      await sendPrompt(text + attachments.tail(), () => attachments.clear());
    },
    // ★ 항상 준다 — **판단은 누를 때** 한다. 종전엔 여기서 한 번 정하고 끝이라, 화면을 열 때 아직 세션 행이
    //  안 와 있으면(방금 만든 세션) 멈춤 버튼과 Esc 가 **그 화면에서 영영 사라졌다**(실측 2026-08-26 사용자 신고).
    //  누를 자리가 없는 세션이면 stopTurn 이 그 자리에서 사실대로 말한다 — 죽은 버튼보다 낫다.
    onStop: (by) => stopTurn(by),
    escActive: () => true,
    escPending: () => cancellable().length > 0,   // #5835 — «도는 중» 이 아니어도 아직 안 들어간 내 말이 있으면 Esc 가 거둔다
    opening: null,
  });
  //  #3891 — 전달하지 못한 글은 입력칸으로 돌아온다(opts.draft 머리말). 높이도 글에 맞춘다(입력 이벤트가 맞춘다).
  if (opts.draft && !view.input.value) {
    view.input.value = opts.draft;
    view.input.dispatchEvent(new Event('input'));
  }
  //  #4695 T5 ⑤ — 입력칸의 쓰던 글을 **세션별로** 기억한다(하네스 상태 무관). 종전엔 다른 세션에 다녀오면 사라졌다.
  //   돌려 둔 글(opts.draft)이 먼저다 — 그게 없을 때만 기억해 둔 글을 채운다. 기억은 이 사람·이 브라우저의 것이다(web/lib/stop-note.ts).
  let composeTimer = 0;
  if (!view.input.value) {
    const kept = loadComposeDraft(first.id);
    if (kept) { view.input.value = kept; view.input.dispatchEvent(new Event('input')); }
  }
  view.input.addEventListener('input', () => {
    window.clearTimeout(composeTimer);
    composeTimer = window.setTimeout(() => saveComposeDraft(target.id, view.input.value), 400);
  });
  attachments.wirePaste(view.input);
  attachments.wireDrop(view.root, view.root);

  /**
   * **대화창이 이 세션의 본자리인가** — 어느 탭으로 열지를 정한다.
   *
   *  판정: 터미널이 본자리다. 화면이 대화를 요청한 자리(opts.chatHome)와 가입 온보딩의 리브 세션만 대화로 연다.
   *  (#1631, 원준 2026-09-14) «가입 온보딩 때 처음에 만들어 주는 세션은 대화로 보기 형식으로 기본» — 처음 설정이 끝나면 서버가 여는
   *   리브 킥오프 세션(src/org/liv/labels.ts LIV_SESSION_LABEL)은 터미널이 아니라 대화창으로 연다. 알아보는 자는 세션 이름이다
   *   (서버 상수와 같은 글자 — liv-kickoff-chat-view 시험이 둘을 맞춘다). 사람이 이름을 바꾸면 여느 세션처럼 터미널이 기본으로 돌아간다.
   */
  //  옛 킥오프 세션 이름(LIV_KICKOFF_LABEL)은 파일 머리(mountSessionChat 위)에 있다 — 대화창 문법을 고르는 자리가
  //   대화창을 만들기 **전**에 그 이름을 봐야 해서 올렸다(#4707). 규칙·사연은 그 자리 주석 그대로다.
  const livKickoff = (): boolean => isLivKickoff(String(target.label || ''));
  const chatHome = (): boolean => livKickoff() || !!opts.chatHome;

  // 하네스·모델·추론강도 바꾸기 — 홈 입력창과 같은 서버 카탈로그를 쓴다(목록 두 벌 금지).
  // 런타임 명령이 확인된 축은 POST …/runtime, 나머지는 POST …/handoff 로 같은 작업 자리의 새 프로세스를 연다.
  let hcat: RunHarness | null = null;          // 이 세션의 하네스 카탈로그 행(제공자 이름 · 선택지 · 바꿀 수 있나)
  let hcats: RunHarness[] = [];
  let obsModel = ''; let obsModelTip = ''; let obsEffort = '';   // 대화 파일이 말한 **실제** 값 — 드롭다운의 '지금'은 이걸 따른다
  let switching = false;
  //  방금 여기서 바꾼 값 — 대화 파일이 따라오기 전까지 «지금» 자리에 선다(원준 2026-10-10: «Model, Effort 가 바로 반영이 안 된다»).
  //   관측(obsModel·obsEffort)은 다음 턴이 돌아야 바뀌어서, 그 사이 다시 그릴 때마다 선택기가 옛 값으로 돌아갔다.
  //   was = 바꿀 때의 관측값. 관측이 그 뒤로 달라지면 그쪽이 사실이므로 이 값은 버린다.
  const picked: Partial<Record<'model' | 'effort', { v: string; was: string }>> = {};
  const nowVal = (a: 'model' | 'effort'): string => {
    const obs = a === 'model' ? obsModel : obsEffort;
    const pk = picked[a];
    if (pk && pk.was !== obs) delete picked[a];
    return picked[a]?.v || obs || startFlag(a);
  };
  //  obj = 목적격 조사까지 붙인 형태('모델을'·'추론강도를') — 받침 유무로 갈리는데 축이 둘뿐이라 표에 그대로 적는다.
  const AXIS = {
    model: { flag: '--model', ko: '모델', obj: '모델을' },
    effort: { flag: '--effort', ko: '추론강도', obj: '추론강도를' },
  } as const;
  type Axis = keyof typeof AXIS;
  const canSwitch = (a: Axis): boolean =>
    !!hcat && canType() && target.owned && flagChoices(hcat, AXIS[a].flag).length > 0;
  // ★ '지금 무엇으로 도는가'의 두 번째 근거 — 세션을 **열 때 실제로 넘긴 값**(서버가 @box_flags 에 적어 목록에 실어 준다).
  //  대화 파일 관측(obsModel·obsEffort)이 정본이지만 그건 **한 턴은 돌아야** 생긴다. 방금 연 세션이 그 사이
  //  '모델 · 지난번 그대로' 라고만 적혀 있던 것이 원준님 2026-08-25 신고다 — 지난번이 뭐였는지는 화면이 알면서
  //  안 적은 셈이라, 관측이 오기 전까지 이 값을 대신 세운다. 둘 다 없으면(플래그 없이 연 세션) 그때만 'AI 기본값'.
  const startFlag = (a: Axis): string => {
    const f = (target.raw && (target.raw as any).flags) || null;
    return f && typeof f === 'object' ? String(f[AXIS[a].flag] || '') : '';
  };

  //  optLabel = 드롭다운 선택지 문구(모델은 **값 그대로** — 홈 입력창과 같은 말이어야 하고, antigravity 처럼
  //   'claude-…'/'gemini-…' 로 제공자가 갈리는 목록은 접두어를 지우면 무엇인지 알 수 없다).
  //  showLabel = 관측값('지금 · …') 문구 — 하네스가 뱉는 긴 id 라 읽기 좋게 다듬는다.
  let runInModal = false;   // 선택기를 설정 창에 데려와 있는 동안(openMore borrowRun) — 이름표 없이 그린다
  function paintAxis(a: Axis, box: HTMLSelectElement, span: HTMLElement, observed: string,
                     optLabel: (v: string) => string, showLabel: (v: string) => string): void {
    void observed;
    const known = nowVal(a);                         // 방금 바꾼 값 > 관측 > 열 때 지정 — 어느 쪽이든 '지금 이걸로 돈다'는 사실이다
    const shown = known ? showLabel(known) : '';
    if (!canSwitch(a)) { box.hidden = true; chip(span, shown, a === 'model' ? (obsModelTip || known) : undefined); return; }
    span.hidden = true;
    const choices = a === 'effort' ? effortChoices(hcat, selModel.value) : flagChoices(hcat, AXIS[a].flag);
    // 관측값이 선택지 중 하나를 품고 있으면 그 칸을 고른 것으로 본다. 영숫자만 남겨 비교한다 — 관측값은
    //  'claude-opus-4-5-…' 로도 오고 화면용으로 다듬은 'Grok 4.6' 으로도 와서, 하이픈·공백을 그대로 두면 서로 안 닿는다.
    const nz = (x: string): string => x.toLowerCase().replace(/[^a-z0-9]/g, '');
    //  #5332 — 같은 값이 먼저, 그다음 «품고 있나». 종전엔 품고 있나만 봐서 'xhigh' 가 목록 앞의 'high' 에 먼저 닿아 «높음» 으로 보였다
    //   (바꿨는데 안 바뀐 것처럼 보인다). 품는 후보가 여럿이면 가장 긴 것이 그 값이다(xhigh ⊃ high).
    const nk = known ? nz(known) : '';
    const hit = (nk && (choices.find((c) => nz(c) === nk)
      || choices.filter((c) => nk.includes(nz(c))).sort((x, y) => nz(y).length - nz(x).length)[0])) || '';
    const keep = box.value;   // 방금 고른 값이 아직 기록에 안 나타났을 수 있다 — 관측이 따라오면 그게 이긴다
    // 빈 칸의 문구는 **지금 화면이 아는 것**을 그대로 말한다 — 고른 값이 있으면 그 칸이 대신 서므로(box.value=hit)
    //  이 문구는 '안 바꾸기' 뜻이고, 아는 게 없으면 '지난번'이 아니라 **AI 기본값**이라고 적는다(이미 도는 세션에
    //  '지난번 그대로'는 어느 시점을 가리키는지 알 수 없는 말이다).
    box.replaceChildren(
      el('option', { value: '' }, hit ? '그대로 두기' : shown ? (runInModal ? shown : `지금 · ${shown}`) : `${AXIS[a].ko} · AI 기본값`),
      ...choices.map((c) => el('option', { value: c }, optLabel(c))));
    box.value = hit || (choices.includes(keep) ? keep : '');
    box.title = shown ? `지금 이 세션의 ${AXIS[a].ko}: ${shown}. 눌러서 바꿉니다.`
      : `이 세션은 ${AXIS[a].ko}를 지정하지 않고 열려 AI 가 자기 설정대로 씁니다. 한 턴 돌면 실제 값이 여기 뜹니다.`;
    box.hidden = false;
  }
  function paintRun(): void {
    if (codexStatus) {
      const id = nowVal('model').replace(/^gpt-/i, 'GPT-').replace(/-astra$/i, '-Astra');
      const model = [id, nowVal('effort')].filter(Boolean).join(' ');
      const cwd = codexStatus.dataset.cwd || target.raw?.cwd;
      codexStatus.replaceChildren(el('span', { class: 'cx-model', text: model || 'Codex' }));
      if (cwd) codexStatus.append(' · ', el('span', { class: 'cx-cwd', text: String(cwd) }));
      if (titleText && !idLabel(titleText)) codexStatus.append(' · ', el('span', { class: 'cx-title', text: titleText }));
    }
    //  #6520 — 꺼진 세션에서도 고른다(한도가 끝나 멈춘 AI 의 대화를 다른 AI 로 잇는 것이 이 선택기의 첫째 쓸모다). 내는 AI 는 offeredAis 가 정한다.
    const others = offeredAis(hcats, hcat?.key, canType());
    //  지금 도는 것은 늘 목록에 있어야 한다(#6920) — 셸로 연 세션은 offeredAis 가 셸을 빼서, 고른 값이 없는 빈 칸에 화살표만 남았다.
    const listed = hcat && !others.some((h) => h.key === hcat!.key) ? [hcat, ...others] : others;
    const canHandoff = target.owned && !!hcat && (canType() || canRevive()) && others.length > 1;
    if (canHandoff) {
      const keep = selHarness.value || hcat?.key || '';
      selHarness.replaceChildren(...listed.map((h) => el('option', { value: h.key }, runInModal && h.key !== 'shell' ? `${providerLabel(h)} ${h.label}` : h.label)));
      selHarness.title = `지금 이 세션의 AI는 ${hcat!.label}입니다. 골라서 바꿉니다.`;
      selHarness.value = listed.some((h) => h.key === keep) ? keep : (hcat?.key || '');
      selHarness.hidden = false; chipProv.hidden = true;
    } else {
      selHarness.hidden = true; chip(chipProv, hcat ? (runInModal ? `${providerLabel(hcat)} ${hcat.label}` : hcat.label) : '');
    }
    //  선택지 문구 — 모델은 읽을 수 있게 다듬고(긴 id 그대로면 칸이 …로 잘려 무엇인지 못 읽는다), 추론강도는
    //   고른 뒤에도 축 이름을 달고 다닌다('매우 높음' 만 남으면 무엇의 값인지 줄에서 안 읽힌다 — 원준 2026-08-25).
    paintAxis('model', selModel, chipModel, obsModel, prettyModel, prettyModel);
    //   #5577(원준 2026-12-18) — 설정 창 «사용하는 AI» 한 줄에서는 세 칸 모두 이름표 없이 값만 쓴다(한 칸만 이름표가 붙으면 꼴이 갈린다).
    //    머리줄에서는 종전대로 축 이름을 단다(무엇의 값인지 줄에서 읽혀야 한다 — 위 2026-08-25).
    paintAxis('effort', selEffort, chipEffort, obsEffort, (v) => (runInModal ? effortKo(v) : '추론강도 · ' + effortKo(v)), effortKo);
    paintRunHead();
  }
  //  알약 내용 — 왼쪽부터 '무엇이(하네스) · 어떤 모델로 · 어느 강도로'.
  //   · 모델·추론강도는 **이 세션에 대해 아는 값만** 적는다 — 대화 파일 관측이 먼저고, 없으면 열 때 넘긴 플래그다.
  //     둘 다 없으면(플래그 없이 연 세션) 그 칸을 비운다: 빈 자리가 틀린 값보다 낫다(카탈로그 기본값을 적으면
  //     실제로 도는 것과 어긋난다 — 하네스가 자기 설정으로 뜬 것을 화면이 알 길이 없다).
  //   · 그 둘은 **터미널을 보고 있을 때만** 넣는다(대화 모드는 입력창 아래 바가 같은 사실을 이미 말한다).
  //   · ★ 어느 컴퓨터에서 도는지(노드)는 **머리줄에 싣지 않는다**(#5577, 원준 2026-11-17 «화면에 칩을 띄우지 마. 그거는
  //     들어가서 보면 돼»). 종전엔 멤버 PC 세션에만 노드 칩이 서고 중앙 컴퓨터 세션엔 안 서서(#4904), 칩이 없는 것이
  //     «중앙이라서» 인지 «칸이 좁아서» 인지 화면에서 갈리지 않았다. 그 사실은 [⋯ ▸ 이 세션 설정] 의 «돌아가는 컴퓨터»
  //     줄 하나가 말한다 — 중앙 컴퓨터 세션도 «중앙 컴퓨터» 로 적는다(openMore).
  function paintRunHead(): void {
    // ⭐ 상단 선택기가 서면 **그것이 말하는 것만** 뺀다 — 알약을 통째로 숨기는 이른 반환을 두지 않는다(#1870 회귀 형태).
    //  ★ '윗줄이 이미 말한 축'의 판정은 **선택기만이 아니라 읽기 전용 칩도** 본다(원준 2026-08-27 "Anthropic ·
    //   Claude Code 위에 이상한 도형이랑 겹치네"). 남의 세션·멈춘 세션엔 선택기 대신 칩이 서는데, 종전엔
    //   selectorsUp 만 봐서 알약이 하네스·모델·강도를 한 벌 더 썼다 — 넓은 화면에선 같은 말이 두 번, 좁은
    //   화면에선 알약이 20px 원(패딩+테두리만 남은 껍데기)으로 눌려 칩 글자 위에 겹쳤다(그 '이상한 도형').
    const said = (span: HTMLElement, sel: HTMLSelectElement): boolean => !span.hidden || !sel.hidden;
    //  #4794 — «터미널을 보고 있나» 는 모드로 본다(sc-mode-term). termHost.hidden 은 숨겨 붙이는 동안(sc-term-warm)에도 거짓이다.
    //   ⚠ `mode` 변수를 쓰지 않는다 — 그건 아래(setMode 근처)에 선언돼 마운트 중 이른 호출에서 TDZ 가 된다(wrap 은 위에 있다).
    const onTerm = wrap.classList.contains('sc-mode-term');
    const vals: string[] = [
      said(chipProv, selHarness) ? '' : String(target.raw?.harness || ''),
      !said(chipModel, selModel) && onTerm ? ((m) => (m ? prettyModel(m) : ''))(nowVal('model')) : '',
      !said(chipEffort, selEffort) && onTerm ? ((e) => (e ? effortKo(e) : ''))(nowVal('effort')) : '',
    ].filter((v) => !!v);
    runEl.replaceChildren(...vals.flatMap((v, i) => {
      const cell = el('span', { text: v });
      return i ? [el('span', { class: 'sc-sep', text: '·' }), cell] : [cell];
    }));
    runEl.title = onTerm && (obsModel || obsEffort)
      ? '이 세션에서 쓰는 AI입니다. 모델이나 추론 강도를 바꾸려면 ‘대화’의 입력창 아래에서 고르거나, 터미널에서 /model 또는 /effort를 입력하세요.'
      : '이 세션에서 쓰는 AI입니다.';
    runEl.hidden = !vals.length;
  }
  //  tip = 칩에 걸 원문(줄인 모델 이름의 전체). 드롭다운이 서는 세션에선 칩이 숨으므로 안 쓰인다.
  function setObserved(a: Axis, v: string, tip?: string): void {
    if (a === 'model') { if (obsModel === v && obsModelTip === (tip || '')) return; obsModel = v; obsModelTip = tip || ''; }
    else { if (obsEffort === v) return; obsEffort = v; }
    paintRun();
  }
  // 새 하네스는 원 하네스의 사설 트랜스크립트 형식을 읽지 못한다. 화면이 이미 받은 공통 ChatLine에서
  // 사람 말과 AI의 최종 텍스트만 추려 전달한다. 도구 원문·생각은 부피가 크고 다음 AI가 이어 일하는 데 불필요하다.
  function handoffContext(): string {
    return sessionHandoffContext(recs);
  }
  //  #6024 — 이어 열기 전에 «어느 컴퓨터에서 열까요»(v2/node-pick.ts). 기본은 지금 이 세션이 도는 자리 · 그 AI 가 없는 컴퓨터는 잠근다.
  //   고를 컴퓨터가 중앙뿐이면 묻지 않고 node 를 안 싣는다(서버가 원래 자리로 — 종전). 그만두면 false(부르는 쪽이 고른 티를 되돌린다).
  async function handoff(next: RunHarness, flags: Record<string, string>, anchor: HTMLElement | null, note: string): Promise<boolean> {
    const node = await pickRunNode(anchor, { title: `${next.label}로 이어 열기`, name: String(target.label || ''), go: '이어 열기', harness: next.key, here: remoteNode() || '' });
    if (node === null) return false;
    view.setNote(note);
    const body = { harness: next.key, flags, context: handoffContext(), ...(typeof node === 'string' ? { node } : {}) };
    const r: any = await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/handoff`, { method: 'POST', body: JSON.stringify(body) });
    if (!r?.session?.id) throw new Error('전환된 세션 id를 받지 못했습니다.');
    rememberCreated(r.session);
    if (opts.onResumed) opts.onResumed(String(r.session.id));
    else location.hash = '#/s/' + encodeURIComponent(String(r.session.id));
    return true;
  }
  /** #6520 — 같은 세션 안에서 AI 를 바꾼다: 서버가 대화 기록을 새 AI 의 형식으로 옮기고 지금 AI 를 멈추면, 그 대화를 새 AI 로 다시 연다.
   *  원래 AI 가 한도에 걸렸거나 꺼졌어도 된다. 일하는 중이면 그 일이 멈추므로 먼저 묻는다. 그만두면 false. */
  async function switchAi(next: RunHarness): Promise<boolean> {
    if (canType() && running && !await confirmDialog({
      title: `일을 멈추고 ${next.label}로 바꿀까요?`,
      message: `${hcat?.label || '지금 AI'}가 아직 작업하고 있습니다. 바꾸면 하던 작업은 멈추고, 여기까지의 대화를 ${next.label}가 이어받습니다.`,
      confirmText: '멈추고 바꾸기',
    })) return false;
    view.setNote(`대화를 ${next.label}로 옮기고 있습니다…`);
    await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/switch-ai`, { method: 'POST', body: JSON.stringify({ harness: next.key }) });
    //  장부는 이미 새 AI 다 — 다시 열기가 실패해도 화면이 옛 AI 를 가리키지 않게 한다.
    target = { ...target, raw: { ...(target.raw || {}), harness: next.key } };
    hcat = next;
    if (!await resumeSession(null, { canRestore: true, fresh: true })) throw new Error(`${next.label}로 바꿨지만 다시 열지 못했습니다. 아래에 글을 보내면 ${next.label}로 다시 열립니다.`);
    return true;
  }
  async function switchAxis(a: Axis, box: HTMLSelectElement): Promise<void> {
    const v = box.value;
    if (!v) { paintRun(); return; }                       // '지난번 그대로'(빈 값)는 되돌릴 명령이 없다 — 표시만 원복
    // 앞 변경이 아직 도는 중(확인·재시도까지 몇 초 걸린다) — 조용히 되돌리지 않고 왜 안 먹었는지 말한다.
    if (switching) { paintRun(); view.setNote('앞의 변경을 보내고 있습니다. 끝나면 다시 골라 주세요.'); return; }
    switching = true; box.disabled = true;
    try {
      // 런타임 명령이 실증된 하네스는 그 자리에서, 나머지는 같은 폴더의 새 프로세스로 즉시 넘긴다.
      // 사용자가 보는 조작과 결과는 동일하다: 이 선택창에서 고르고, 곧바로 이어 입력한다.
      if (!hcat) throw new Error('현재 AI 설정을 찾지 못했습니다.');
      if (!hcat.runtime?.[a]) {
        const flags: Record<string, string> = {};
        if (selModel.value) flags['--model'] = selModel.value;
        // 모델을 바꾸는 순간 기존 추론강도가 새 모델에서 유효하지 않을 수 있다(예: Sol Ultra → Luna).
        // 새 모델 카탈로그에 그대로 있는 값만 함께 넘기고, 아니면 하네스 기본으로 접는다.
        const effort = selEffort.value;
        const effortModel = a === 'model' ? v : selModel.value;
        if (effort && effortChoices(hcat, effortModel).includes(effort)) flags['--effort'] = effort;
        flags[AXIS[a].flag] = v;
        if (!(await handoff(hcat, flags, box, `${AXIS[a].obj} 바꿔 이어 여는 중…`))) paintRun();   // 창에서 그만뒀다 — 고른 티를 되돌린다
        return;
      }
      //  #5332 — 두 축을 한 줄로 바꾸는 하네스(codex)는 모델만 바꾸면 추론강도가 그 모델의 기본으로 돌아간다(실측). 그래서 모델을 바꿀 때
      //   지금 강도가 새 모델에서도 유효하면 함께 싣는다(서버가 `/model <모델> --reasoning=<강도>` 한 줄로 친다). 유효하지 않으면 모델만 —
      //   그 모델의 기본 강도로 뜬다(예: Sol Ultra → Luna).
      const body: Record<string, string> = { [a]: v };
      if (a === 'model' && hcat.runtime?.both) {
        const keep = nowVal('effort');
        if (keep && effortChoices(hcat, v).includes(keep)) body.effort = keep;
      }
      const r = await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/runtime`, { method: 'POST', body: JSON.stringify(body) }) as { pending?: boolean; relaunch?: boolean };
      // 값은 「」로 감싼다 — 'sonnet'처럼 한글이 아닌 값에 조사를 직접 붙이면 읽는 소리에 따라 '로/으로'가 갈려
      //  어느 쪽을 써도 어색해진다. 「」 뒤의 '으로'는 그 문제를 안 만든다(session-form 의 「지난번 그대로」와 같은 표기).
      //  pending = 아직 큐에 있다(세션이 로그인·대화상자에 멈춰 있는 경우) — '바꿨다'고 말하지 않는다.
      const said = a === 'model' ? prettyModel(v) : effortKo(v);
      //  #5332 — 서버가 «이 Codex 는 그 자리에서 못 바꾼다(0.166 미만)» 고 답했다: 새 설정은 이미 장부에 적혔다. 지금 판을 보관하고
      //   **같은 대화를** 그 설정으로 다시 연다(복원이 `codex resume <대화>` 로 띄운다). 대화를 정확히 모르면 피커 대신 새 대화(fresh).
      //   보관·복원은 [종료]→[이어서 열기] 와 같은 길이라 노드·중앙을 가리지 않는다.
      if (r?.relaunch) {
        view.setNote(`${AXIS[a].obj} ${josa(`「${said}」`, '으로')} 바꿔 같은 대화를 다시 여는 중… (이 Codex는 실행 중에 바꿀 수 없습니다)`);
        const nd = remoteNode();
        await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}?reclaim=1${nd ? '&node=' + encodeURIComponent(nd) : ''}`, { method: 'DELETE' });
        const moved = await resumeSession(null, { canRestore: true, fresh: true });
        if (!moved) throw new Error(`${AXIS[a].obj} 바꾼 설정으로 다시 열지 못했습니다. [이어서 열기]를 누르면 고른 설정으로 열립니다.`);
        return;
      }
      const msg = r?.pending
        ? `${AXIS[a].obj} ${josa(`「${said}」`, '으로')} 바꾸도록 예약했습니다. AI 입력창이 열리면 적용됩니다.`
        : `${AXIS[a].obj} ${josa(`「${said}」`, '으로')} 바꿨습니다.`;
      view.setNote(msg);
      if (!r?.pending) {
        picked[a] = { v, was: a === 'model' ? obsModel : obsEffort };
        if (body.effort && a === 'model') picked.effort = { v: body.effort, was: obsEffort };
        paintRun();
      }
      // 내가 띄운 안내만 지운다 — 그 사이에 다른 안내가 올라왔으면 그걸 지우면 안 된다(먼저 건 타이머가 나중 걸 지웠다).
      window.setTimeout(() => { if (!destroyed && view.noteEl.textContent === msg) view.setNote(''); }, 3000);
    } catch (e: any) {
      view.setNote(e?.message || `${AXIS[a].obj} 바꾸지 못했습니다.`);
      paintRun();                                          // 실패했으면 고른 티를 남기지 않는다
    } finally { switching = false; box.disabled = false; }
  }
  selModel.addEventListener('change', () => { void switchAxis('model', selModel); });
  selEffort.addEventListener('change', () => { void switchAxis('effort', selEffort); });
  selHarness.addEventListener('change', () => {
    const next = findHarness(hcats, selHarness.value);
    if (!next || next.key === hcat?.key || switching) { paintRun(); return; }
    switching = true; selHarness.disabled = true; selModel.disabled = true; selEffort.disabled = true;
    void (switchesInPlace(hcat?.key, next.key) ? switchAi(next) : handoff(next, {}, selHarness, `${next.label}로 이어 여는 중…`))
      .then((went) => { if (!went) { selHarness.value = hcat?.key || ''; paintRun(); } })   // 창에서 그만뒀다
      .catch((e: any) => { view.setNote(e?.message || '다른 AI로 전환하지 못했습니다.'); selHarness.value = hcat?.key || ''; paintRun(); })
      .finally(() => { switching = false; selHarness.disabled = false; selModel.disabled = false; selEffort.disabled = false; });
  });
  //  #5962 — 그 세션이 도는 컴퓨터(멤버 PC · 아니면 중앙)의 모델 목록을 입힌 카탈로그. 카탈로그엔 늦게 들어오는 새 모델(gpt-6.2-sol)도 그 컴퓨터의 codex 가 알면 고를 수 있다.
  const loadCatalog = (): void => { void runCatalogAt(remoteNode() || '').then((hs) => { hcats = hs; hcat = findHarness(hs, String(target.raw?.harness || '')); paintRun(); }); };
  loadCatalog();

  // 상태 표시(헤더 점·라벨·확인 대기 배너·끝난 세션 바) ————
  const dotCls = (k: string): string => k === 'busy' ? 'busy' : k === 'waiting' ? 'wait' : (k === 'done' || k === 'idle') ? 'done' : '';
  let running = false;                        // 대화 파일 기준 '지금 턴이 도는 중'
  /**
   * 안내가 할 말 (#6787 — 종전 «확인이 필요해요» 띠와 단추 셋을 걷었다. 원준 2026-12-23 «버튼 자체가 뭘 하는 것인지도 모르겠음»).
   *  · 터미널을 보고 있으면 **아무것도 띄우지 않는다** — 질문과 선택지가 바로 그 화면에 있다. 기다린다는 사실은 주황 점이 말한다.
   *    딱 하나, 한 번도 일을 시작하지 못한 세션(#3870 — 신뢰 확인 · 로그인 · 이어받기 목록에 서 있다)은 단추 없는 한 줄로 말한다:
   *    그 화면은 내 지시에 대한 물음이 아니라서, 답하지 않으면 첫 지시가 안 들어간다는 것을 화면만 보고는 알 수 없다.
   *  · 대화를 보고 있으면 질문이 안 보인다 — 그 질문으로 데려가는 단추 하나. 거기서 읽고 고른다(여기서 대신 고르지 않는다 — 종전
   *    «기본 선택으로 답하기» 는 무엇을 고르는지 모른 채 누르는 단추였다).
   *  · 터미널이 없는 화면(앱 시험 세션 등)에서는 데려갈 곳이 없다. 답할 수 있는 단추 둘을 하는 일 그대로 적는다.
   *  ⚠ 상태가 바뀌면 글도 바뀐다(종전엔 처음 그린 글이 그대로 남았다) — 그래서 kind 가 달라질 때 새로 그린다.
   */
  const paintWait = (): void => {
    const row = settleAsk(target.raw, askSaid(target.id));
    const waiting = !dead() && (!running || askOpen(target.raw, target.id)) && (!!row?.awaiting || row?.agentState === 'waiting');
    const notStarted = !target.raw?.lastActive;
    const kind = !waiting ? '' : mode === 'term' ? (notStarted ? 'start-term' : '') : hasTerm() ? (notStarted ? 'start' : 'ask') : canKeys() ? 'keys' : 'plain';
    waitBar.hidden = !kind;
    if (kind !== waitBar.dataset.kind) {
      waitBar.dataset.kind = kind;
      const btn = (text: string, onclick: () => void, main = false): HTMLElement => el('button', { class: 'btn btn-sm ' + (main ? 'btn-primary' : 'btn-ghost'), type: 'button', text, onclick });
      const words = kind === 'start-term' ? '아래 질문에 답하면 첫 지시가 전달됩니다.'
        : kind === 'start' ? '세션을 시작하려면 먼저 답해야 하는 질문이 있습니다.'
        : 'AI가 답을 기다리고 있습니다.';
      waitBar.replaceChildren(...(!kind ? [] : [
        el('span', { class: 'sc-ask-t', text: words }),
        //  termAct 는 터미널이 닫혀 있으면 열고, 액자가 뜨면 커서까지 놓는다(막다른 단추 금지 — #3870).
        kind === 'ask' || kind === 'start' ? btn('질문 보기', () => termAct('focus'), true) : null,
        kind === 'keys' ? btn('기본 답 고르기', () => sendKey('approve', false, 'button')) : null,
        kind === 'keys' ? btn('질문 취소하기', () => sendKey('deny', false, 'button')) : null,
      ].filter((x): x is HTMLElement => !!x)));
    }
  };
  const paintState = (): void => {
    // ★ 승인 대기가 무엇보다 먼저다 — 그게 있으면 세션은 **사람을 기다리는 중**이고, 그걸 모르면 아무것도 안 도는
    //  화면을 '작업 중'으로 읽게 된다(그 상태로 몇 분을 기다린 것이 #2055 의 출발점이다).
    //  터미널 세션은 액자가 «묻는 창이 떠 있다» 고 할 때가 그렇다(#6787 askOpen) — 기록만 보면 일하던 중이라 «작업 중» 으로 읽힌다.
    const asking = !dead() && askOpen(target.raw, target.id);
    //  #6787 — 터미널 액자가 «묻는 창이 없다» 고 말하면 목록의 «확인 필요» 보다 그 말이 먼저다(ask-answered.ts).
    const row = settleAsk(target.raw, askSaid(target.id));
    const settled = target.stateKey === 'waiting' && row !== target.raw;
    const k = asking ? 'waiting' : running && !dead() ? 'busy' : settled ? (row.working ? 'busy' : 'idle') : target.stateKey;
    dot.className = 'v2-dot ' + dotCls(k);
    // 라벨은 화면에서 뺐지만(원준 2026-08-26) 사라지지는 않는다 — 점에 얹어 hover·스크린리더로 그대로 읽힌다.
    const stateLabel = asking ? '확인 대기' : running && !dead() ? '작업 중' : moving() ? '컴퓨터를 바꾸는 중' : settled ? SESS_STATES[k].label : target.stateLabel;
    dot.title = stateLabel;
    dot.setAttribute('aria-label', stateLabel);
    // ⚠ '대화가 지금 흐르고 있으면' 안내를 내린다(paintWait 의 !running) — 훅의 waiting 보고는 사람이 터미널에서 답한 뒤 **다음 훅 보고**
    //  (PostToolUse — 긴 도구면 그 도구가 끝날 때)까지 남는다(실측 2026-08-18: 답했는데 배너가 계속 떠 있음 신고).
    //  트랜스크립트에 새 줄이 흐른다는 건 대화상자가 이미 닫혔다는 뜻이다 — 목록 폴링보다 빠르고 확실한 신호.
    paintWait();
    if (dead()) { paintDeadFooter(); applyStopNote(); } else { clearStopCard(); clearDeadFooter(); }
    loginBar.row();
  };

  // ── #4695 T5 — 하네스를 끄기 전에 남긴 쪽지(서버 sessions/session-stop-rule.ts → 행 stopNote) ─────────────────────────
  //  ① 쓰다 만 글 → 입력칸(사람이 지운 뒤 다시 채우지 않는다 — 쪽지마다 한 번) ② 답을 기다리던 질문 → 입력칸 바로 위 카드.
  //  카드는 **멈춘 세션에서만** 선다 — 다시 살아나면(되살렸거나 다른 곳에서 열었다) 걷는다(paintState). 남의 세션엔 안 선다(canRevive).
  let stopCard: HTMLElement | null = null;
  let stopCardAt = 0;
  //  답을 이미 보낸(또는 열기를 누른) 쪽지 — 보내는 동안 목록 갱신(3초)이 같은 멈춘 행을 주면 카드가 되살아나 같은 답이 두 번 갈 수 있었다(격리 리뷰).
  //   쪽지는 끈 시각(at)으로 갈린다 — 다음에 꺼서 새로 남긴 쪽지는 다시 보인다.
  let stopAnsweredAt = 0;
  function clearStopCard(): void { if (stopCard) { stopCard.remove(); stopCard = null; } }
  /** 지금 답을 기다리는 질문 카드의 질문(없으면 null) — 입력칸에 직접 쓴 답을 그 질문에 붙여 보낼 때 쓴다. */
  function stopQuestionOpen(): StopNote['question'] | null {
    if (!stopCard || !stopCard.isConnected) return null;
    const note = stopNoteOf(target.raw?.stopNote);
    return note?.question && !note.question.reappears ? note.question : null;
  }
  /** 쪽지를 화면에 되돌린다(여러 번 불러도 같다). 돌려준 것 — draft: 입력칸을 채웠나. */
  function applyStopNote(): { draft: boolean } {
    const note = stopNoteOf(target.raw?.stopNote);
    if (!note || !canRevive() || destroyed) return { draft: false };
    let draft = false;
    if (note.draft && !view.input.value && !stopDraftSeen(target.id, note.at)) {
      view.input.value = note.draft;
      view.input.dispatchEvent(new Event('input'));   // 높이 맞춤 + 세션별 쓰던 글로도 기억
      markStopDraftSeen(target.id, note.at);
      draft = true;
    }
    if (note.question && note.at !== stopAnsweredAt && (!stopCard || stopCardAt !== note.at)) {
      clearStopCard();
      stopCard = renderStopQuestion(note);
      stopCardAt = note.at;
      liveDock.prepend(stopCard);
      //  질문은 대화창에서 답한다 — 사람이 직접 고른 화면이 아니면 대화로 옮긴다(멈춘 세션은 어차피 터미널이 없다).
      if (!modeChosen && mode === 'term') setMode('chat');
    }
    return { draft };
  }
  /** 답을 기다리던 질문 카드. claude 는 다시 열어도 그 질문 창이 안 뜬다 → 고른 답을 «앞서 물은 … 에 대한 답» 으로 보내 되살린다.
   *  codex 는 다시 열면 같은 창이 다시 뜬다(reappears) → 열기만 하고 그 창에서 답하게 한다. */
  function renderStopQuestion(note: StopNote): HTMLElement {
    const q = note.question!;
    const title = q.kind === 'permission' ? '실행 허락을 기다리던 질문입니다' : q.kind === 'plan' ? '계획 승인을 기다리던 질문입니다' : '답을 기다리던 질문입니다';
    const body = el('div', { class: 'sc-wait-t sc-stopq-t' }, el('b', { text: title }));
    const items = q.items.map((it) => {
      const box = el('div', { class: 'sc-stopq-item' });
      if (it.header) box.append(el('div', { class: 'sc-stopq-h', text: it.header }));
      if (it.text) box.append(el('div', { class: 'sc-stopq-q', text: it.text }));
      return box;
    });
    if (q.target) body.append(el('code', { class: 'sc-stopq-target', text: q.target }));
    body.append(...items);
    const acts = el('div', { class: 'sc-wait-acts sc-stopq-acts' });
    const card = el('div', { class: 'sc-wait sc-stopq' }, el('span', { class: 'v2-dot wait', 'aria-hidden': 'true' }), body, acts);
    if (q.reappears) {
      //  codex — 다시 열면 같은 승인 창이 다시 뜬다(실측 0.162.1). 고른 답을 미리 받아 둘 이유가 없다 — 열고 그 창에서 답한다.
      body.append(el('div', { class: 'sc-stopq-hint', text: '다시 열면 같은 창이 다시 나옵니다. 그 창에서 답해 주세요.' }));
      acts.append(el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: '이어서 열고 답하기',
        onclick: () => { stopAnsweredAt = note.at; clearStopCard(); view.setNote('세션을 다시 열고 있습니다. 열리면 같은 질문이 다시 나옵니다.'); void resumeSession(null, { canRestore: true }); } }));
      return card;
    }
    const picks = q.items.map(() => ({ labels: [] as string[] }));
    const send = (): void => {
      const text = stopAnswerPrompt(q, picks);
      if (!text) { toast('답을 하나 이상 골라 주세요.'); return; }
      stopAnsweredAt = note.at;
      clearStopCard();
      void sendPrompt(text);
    };
    //  질문이 하나이고 하나만 고르는 것이면 누르는 즉시 보낸다. 여럿이거나 여러 개 고르기면 골라 두었다가 [답 보내기].
    const instant = q.items.length === 1 && !q.items[0].multi;
    q.items.forEach((it, i) => {
      const row = el('div', { class: 'sc-stopq-opts' }) as HTMLElement;
      for (const op of it.options) {
        const b = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: op.label, title: op.desc || op.label }) as HTMLButtonElement;
        b.addEventListener('click', () => {
          if (instant) { picks[i].labels = [op.label]; send(); return; }
          const cur = picks[i].labels;
          const on = cur.includes(op.label);
          picks[i].labels = it.multi ? (on ? cur.filter((x) => x !== op.label) : [...cur, op.label]) : (on ? [] : [op.label]);
          for (const sib of Array.from(row.querySelectorAll('button'))) sib.classList.toggle('btn-primary', picks[i].labels.includes(sib.textContent || ''));
        });
        row.append(b);
      }
      items[i].append(row);
    });
    if (!instant) acts.append(el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: '답 보내기', onclick: send }));
    if (q.items.some((it) => it.free)) body.append(el('div', { class: 'sc-stopq-hint', text: '고를 것이 없으면 아래 입력칸에 답을 써서 보내세요. 이 질문의 답으로 전달됩니다.' }));
    return card;
  }
  let deadFooterOn = false;
  let deadNote = '';                            // 꺼졌다고 알린 글 — 다시 살아나면 이것만 걷는다
  const sayDead = (text: string): void => { deadNote = text; view.setNote(text); };
  /** #6827 — 꺼졌다고 세운 것을 걷는다. 그 컴퓨터가 같은 번호로 다시 열었거나, 꺼졌다는 관측이 잠깐이었다. 그새 선 다른 안내는 둔다. */
  function clearDeadFooter(): void {
    if (!deadFooterOn) return;
    deadFooterOn = false;
    view.setFooter(null);
    if (view.noteEl.textContent === deadNote) view.setNote('');
  }
  const paintDeadFooter = (): void => {
    if (deadFooterOn || moving()) return; deadFooterOn = true;   // #6706 — 바꾸는 중에 꺼져 있는 것은 멈춘 것이 아니다(placeBar 가 말한다)
    //  #4783 — 서버가 끝낸 자리에서 적은 사유가 있으면 그 말이 먼저다(사람이 끝냄 · 시스템이 꺼 둠 · 고장). 없으면 종전 말.
    const why = endedSessPhrase(target.raw) || (target.stateKey === 'exited_user' ? '내가 종료한 세션' : target.stateKey === 'oom_killed' ? '메모리 부족으로 끝난 세션' : target.stateKey === 'restorable' ? '중단된 세션' : '기록만 남은 세션');
    //  ★ #2439 ②③ — **되살릴 수 있으면 입력창을 덮지 않는다.**
    //   setFooter 는 입력 폼을 통째로 숨긴다(chat-view.ts). 그래서 멈춘 세션은 «읽기만 되는 화면» 이었고,
    //   도는 세션과 화면이 갈렸다. 이제 그 자리에 말을 걸 수 있다 — 보내면 되살아나고 그 말이 첫 지시가 된다.
    //   되살릴 수 없는 세션(남의 것·휴지통·좌표 없음)만 종전대로 footer 로 사실을 말한다(막다른 입력창을 두지 않는다).
    if (canRevive()) {
      view.setFooter(null);
      //  #4695 T5 — 하네스 종료 규칙이 끈 세션이면 쪽지로 왜 꺼졌는지 말하고, 쓰다 만 글·답을 기다리던 질문을 되돌린다(applyStopNote).
      const restored = applyStopNote();
      const note = stopNoteOf(target.raw?.stopNote);
      sayDead(restored.draft ? '보내지 못한 글을 입력칸에 되돌려 놓았습니다. 보내면 이 세션이 다시 열리고 글이 전달됩니다.'
        : note && !endedInError(target.raw) ? `${stopNoteWhy(note)}. 아래에 글을 보내면 다시 실행해 답합니다.`   // 고장으로 끝났으면 쪽지보다 그 사유가 먼저다(sessEndKind 와 같은 차례)
        : `${why}입니다. 아래에 글을 보내면 다시 열립니다.`);   // 해요체 · «—» 없이(점검 7-1)
      view.busy(false);
      return;
    }
    const btn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '이어서 대화하기' }) as HTMLButtonElement;
    btn.addEventListener('click', () => { void resumeSession(btn); });
    //  #6089 — 종전 문구(대화를 그대로 잇는다는 약속)는 원본이 다른 컴퓨터(노드)면 사실이 아니었다(중앙에 대화 없는 새 세션이 열렸다).
    //   이제 서버가 그 대화가 있던 컴퓨터에서 잇고, 못 하면 이유를 말한다 — 문구도 그 사실만 말한다(해요체 · «—» 없이).
    view.setFooter(el('div', { class: 'sc-bar' },
      el('span', { class: 'sc-bar-t', text: `${why}입니다. 대화가 있던 컴퓨터에서 다시 엽니다.` }), btn));
    view.busy(false);
    // ★ #2439 — **보기만 해서는 되살리지 않는다.** 이게 이 프로젝트의 첫 요구사항이다(상민님):
    //  «중단된 세션 눌러서 보려고 하기만 해도 복구가 필요하니까 세션 컨테이너 하나가 떠야 한다 —
    //   실제 뜨는 시점은 프롬프트를 보낸 시점이면 좋겠다».
    //  종전(#1820)엔 «이 화면에 온 것 자체가 쓰겠다는 뜻» 이라 보고 열자마자 되살렸다. 그 전제가 맞으려면
    //  읽는 화면과 일하는 화면이 갈려 있어야 하는데(그래서 그때는 맞았다), 이제 **한 화면**이라
    //  «읽으러 왔다» 와 «일하러 왔다» 가 겉으로 구분되지 않는다. 그러면 읽기만 해도 컨테이너가 뜬다.
    //  → 되살릴 수 있으면 **기다린다.** 말을 걸거나(sendPrompt) 터미널을 열면 그때 되살아난다.
    //  ⚠ 되살릴 수 **없는** 세션은 종전대로다 — 그건 기다릴 이유가 없다(막다른 화면을 오래 두지 않는다).
    if (opts.autoResume && !canRevive() && !resumeAuto && visibleNow() && autoResumeAllowed()) {
      resumeAuto = true;
      view.setNote('세션을 이어서 여는 중…');
      void resumeSession(btn);
    }
  };

  // 화면 모드 — 기본은 **터미널**(상민님 지시 2026-08-18: 대화창이 미완성이라 공 들이기 전엔 터미널이 정답).
  //  '대화 (베타)' 버튼으로 스왑한다. 스왑이어도 양쪽 다 DOM 에 남는다(터미널 WS·대화 폴링 유지 — 숨겼다 보였다).
  //  터미널이 없는 세션(노드·기록 전용)은 종전대로 대화가 기본이고 버튼도 없다.
  let termFrame: HTMLIFrameElement | null = null;
  let termInk = false;                 // 지금 액자가 무언가 그렸다(lively-term-painted)
  /** #6827 **컴퓨터가 꺼져 있고 그려 둔 화면도 없다** — 지금은 볼 터미널이 없다(hasTerm). 서버는 그 컴퓨터의 마지막 목록을 그대로 보여 주므로 행은 살아 있는
   *  모습인데, 터미널로 열면 액자가 다시 붙기만 되풀이해 가운데가 하얗게 비었다. 그동안 대화를 보이고 컴퓨터가 돌아오면 터미널로 간다. 그린 화면은 그대로 둔다. */
  function termBlank(): boolean { return computerOff(target) && !(termFrame && termInk); }
  let mode: 'term' | 'chat' = 'chat';
  let modeChosen = false;              // 사람이 [보기] 메뉴에서 직접 골랐나 — 그 뒤엔 화면이 스스로 안 바꾼다
  //  ★ #4794 — **말을 보낸 직후엔 하네스가 화면을 그릴 때까지 대화창에 머문다**(상민님 2026-10-16: «대화창에서 프롬프트를
  //   보내면 터미널로 넘어가는데, 하네스 내용이 보이기까지 2~3초 빈 터미널이 보인다 — 내용이 보이는 순간 넘기는 게 낫다»).
  //   말을 보내 되살린 세션(reviveWithPrompt)·홈 입력창이 연 세션은 firstPrompt 를 들고 이 화면에 온다. 그때 액자를
  //   **숨긴 채 대화창 자리에 같은 크기로** 먼저 붙여 두고(startTermWarm), 액자가 «하네스가 처음 그렸다»(lively-term-painted)를
  //   알리면 그때 터미널로 넘긴다. 크기를 미리 맞추는 이유: display:none 인 액자는 fit 이 안 돼 크기를 못 알리고
  //   (terminal.ts canReportSize), 넘기는 순간 크기가 바뀌면 하네스가 화면을 다시 그린다.
  //   신호가 끝내 안 오면(하네스가 안 뜸) 상한 뒤 종전처럼 넘긴다 — 터미널에서 무슨 일인지 보이게. 상한은 넉넉히 둔다:
  //   하네스 기동이 느린 날은 15~20초도 걸렸다(매니지드 실측 2026-10-16) — 상한이 짧으면 그날 종전의 빈 터미널이 그대로 돌아온다.
  //   막힌 경우는 따로 빨리 드러난다 — 세션이 없어지면 액자가 알려 대화창으로(#3847) · 끝남(status end)은 곧바로 터미널 · 연결 오류는 머리줄 칩.
  //   ⚠ 사람이나 다른 갈래가 화면을 정하면(setMode) 숨겨 붙이던 판은 거기서 끝난다 — 신호가 와도 화면을 뺏지 않는다.
  //  ★ 넘기는 때는 «그렸다» 하나가 아니라 **«그렸다» + «보낸 말이 실제로 들어갔다»** 다(상민님 2026-10-16: «프롬프트가 실제로
  //   전송된 시점에 전환하는 게 좋지 않을지»). 그린 순간 넘기면 그때 서버(아웃박스)는 아직 그 말을 입력창에 치는 중이다(매니지드 실측:
  //   첫 그림 뒤 3~4초에 들어갔다) — 사람이 그 사이 터미널에 치면 두 글이 섞이고, 말이 끝내 안 들어간 판에선 빈 입력칸만 보고 모른다.
  //   «들어갔다» = 서버(아웃박스)가 그 말을 입력칸에 다 치고 Enter 까지 눌렀다(세션 상태 통로의 outbox.typed) — 또는, 그 알림을 못 받았으면
  //   대화 기록에 그 말이 나타났다(대기 말풍선의 에코 — 아래 pending 매칭). 에코는 늦다: Claude Code 는 제출 훅을 다 돈 뒤에야 그 말을
  //   모델 요청과 함께 기록에 적는다(매니지드 실측 2026-10-16: 제출 10.57초 · 기록 14.51초). 그린 뒤 기다리는 동안은 0.7초마다 읽는다(schedule).
  //   그린 뒤 WARM_DELIVERY_GRACE_MS 안에 안 들어가면 그때 넘긴다 — 로그인·신뢰·경고 창처럼 입력을 못 받는 화면은 터미널에서 봐야 한다.
  //   ⚠ 에코를 볼 수 있는 곳은 박스 대화 파일뿐이다 — 중앙 기록(노드 세션)은 턴이 끝나야 자라고(#1744), 지켜보는 곳이 없으면(src 없음)
  //    아무도 안 읽는다. 둘 다 기다리면 유예를 통째로 쓴다. 빗금 명령(/compact)·셸 모드(!ls)도 기다리지 않는다 — 기록엔 다른 모양
  //    (<command-name> 등)으로 적혀 대기 말풍선과 안 맞는다.
  const TERM_WARM_MAX_MS = 25_000;
  const WARM_DELIVERY_GRACE_MS = 8_000;
  let termWarm: { timer: number; ro: ResizeObserver | null; painted: boolean; grace: number } | null = null;
  //  말을 보내 연 화면의 그 말(대기 말풍선) — 기록에 나타나면(에코) 들어간 것이다. 기록을 아직 읽는 중이면(opening) 말풍선 전이라 firstPrompt 로 본다.
  let warmPrompt: Pending | null = null;
  //  서버가 그 말을 다 치고 Enter 까지 눌렀다(outbox.typed) — 사람에게 «보냈다» 는 이때다(onOutboxTyped).
  let warmTyped = false;
  //  말을 보내 연 화면인데 아직 숨겨 붙이지 못했다(열 때 목록 행이 한 틱 늦어 터미널이 없었다) — 터미널이 처음 생기면 그때 숨겨 붙인다(update).
  let warmOwed = false;
  //  ★ #5809 — 넘길 때가 됐는데 사람이 입력칸에 쓰는 중이라 대화창에 붙들어 둔 판(endTermWarm). **그 글을 보내면 터미널로 넘긴다**
  //   (상민님 2026-11-26: «대화창에서 프롬프트를 보내면 하네스가 뜨고 바로 터미널로 넘어가야 하는데 어쩔 때는 하네스가 떴는데도 안 넘어간다 —
  //   프롬프트를 보내고 하네스를 띄우기 전에 하나 더 보내면 이러는 것 같다»). 종전엔 붙들 때 «대화창을 고른 것»(modeChosen)으로만 적어,
  //   쓰던 글을 보낸 뒤에도 사람이 [터미널로] 를 누르기 전까지 영영 대화창이었다. 되살리는 동안 한 번 더 보낸 말은 입력칸으로 되돌아오므로
  //   (reviveWithPrompt 의 reviving 갈래) 그 판이 늘 여기에 걸렸다.
  //   사람이 [보기]에서 화면을 직접 고르면(setMode) 이 붙듦은 끝난다 — 그 뒤엔 고른 화면에 머문다.
  let composeHeld = false;
  let termDropped = false;             // #6706 — 보던 터미널이 걷혀 대화창에 있다(고른 것이 아니다) — 컴퓨터를 바꾼 뒤 터미널로 돌아간다
  //  ★ #4996 — **다른 사람이 이 세션을 터미널로 보고 있으면 대화창으로 연다**(상민님 2026-10-25: «터미널 화면을 동시에 두 명이 보면
  //   한 명 화면이 깨진다 — 다른 사람이 이미 보고 있으면 대화창으로 보여 주고, 그 사람이 프롬프트를 보내면 그때는 깨지더라도 터미널로.
  //   대화 UI 는 답이 끝나기 전 중간 과정을 못 보니까»). tmux 창 크기는 하나뿐이고 window-size latest 라 나중에 붙은 터미널이 창을
  //   자기 크기로 바꾼다(#252 — 먼저 보던 사람의 화면이 깨진다). 대화창은 tmux 에 안 붙어 다툼이 없다.
  //   재료는 열람 도장의 얼굴 줄(v2/presence.ts — term = 그 사람이 터미널로 보고 있고 손길이 있다). **사람 단위**다 — 같은 사람의 여러 탭은
  //   따로 다루지 않는다(상민님: «같은 사람이 동시에 두 개를 보진 않으니까»).
  //   액자가 붙는 순간 창 크기가 바뀌므로 판정은 **붙이기 전에** 한다 — 그 세션의 얼굴 줄이 막 온 게 아니면 첫 도장 응답을 잠깐
  //   (VIEWERS_WAIT_MS) 기다린다. 답이 끝내 안 오면 종전대로 터미널을 붙인다(모르면 막지 않는다).
  //   비켜 선 화면에서 말을 보내면 그때 터미널로 넘긴다 — #4794 숨겨 붙이기(그 말이 들어간 뒤 넘김). 사람이 [터미널로] 를 고르면 곧바로다.
  const VIEWERS_WAIT_MS = 1200;
  let termHold: number | null = null;   // 판정을 기다리는 중(타이머) — 그동안 액자를 붙이지 않는다(ensureTermFrame)
  let yieldTerm = false;               // 다른 사람이 터미널을 쥐고 있어 대화창으로 비켜 섰다 — 말을 보내면 터미널로 넘긴다
  const termHolder = (): Viewer | null => {
    const me = String((state.me as any)?.userId || '');
    return viewersOf(target.id).find((v) => v.term && v.id !== me) || null;
  };
  /** #4996 판정 — 기다리던 얼굴 줄이 왔다(또는 기다림이 끝났다). 다른 사람이 터미널을 쥐고 있으면 비켜 서고, 아니면 이제 액자를 붙인다. */
  function settleTermHold(): void {
    if (termHold === null) return;
    clearTimeout(termHold); termHold = null;
    if (destroyed || mode !== 'term') return;
    //  답이 시한 안에 안 왔으면 떠나기 전에 들은 낡은 줄로 판정하지 않는다(그 사람은 이미 나갔을 수 있다) — 모르면 막지 않는다.
    const h = viewersFresh(target.id) ? termHolder() : null;
    if (h && !modeChosen) {
      yieldTerm = true;
      //  다시 켠 탭(reshown)은 액자가 이미 붙어 있다 — 걷어서 처음 열 때 비켜 선 판과 같게 한다. 남겨 두면 tmux 에 붙은 채이고,
      //   이미 한 번 그려 «그렸다»(lively-term-painted)를 다시 알리지 않아 말을 보낸 뒤 넘김이 25초 시한까지 밀린다(격리 리뷰 재현).
      if (termFrame) { termFrame.remove(); termFrame = null; termReady = false; termQueue = []; termStatusEl.textContent = ''; termStatusEl.hidden = true; noteAsk(target.id, null); }
      setMode('chat');
      view.setNote(`${h.name}님이 이 세션을 터미널로 보고 있어 대화 화면으로 보여 드립니다. 글을 보내면 터미널로 바뀝니다.`);
      return;
    }
    ensureTermFrame();
    emitView();   // 판정을 기다리던 액자가 지금 붙었다 — 이때 «터미널로 본다» 가 된다(setMode 는 이미 지나갔다)
  }
  /** #4996 셸이 뒤에 두었던 이 탭을 다시 켰다 — 떠나 있는 동안 다른 사람이 터미널을 쥐었을 수 있다. 그러면 지금은 그 사람이 먼저다
   *  (먼저 보던 사람의 화면이 깨지지 않게 — 끝단 실측: 처음 열 때만 판정해 돌아온 사람이 곧바로 터미널을 다시 잡았다).
   *  처음 열 때와 같은 판정을 하되, 판정이 날 때까지 «대화로 본다» 고 알린다(viewNow — termHold 중엔 chat) — 셸이 곧이어 찍는 도장이
   *  «터미널» 로 나가 상대가 이 사람을 쥔 사람으로 읽지 않게. 액자는 그대로 보인다 — 가려도 tmux 크기 다툼은 못 막고(액자는 가려져도
   *  맞춰 그린다), 아무도 없는 흔한 판에 탭을 켤 때마다 터미널이 한 박자 비어 보인다. 비켜 서면 그때 걷는다(settleTermHold).
   *  사람이 고른 화면(modeChosen)은 건드리지 않는다. */
  function reshown(): void {
    if (destroyed || !opts.awaitViewers || modeChosen || yieldTerm || termWarm || termHold !== null || mode !== 'term' || !termFrame) return;
    termHold = window.setTimeout(settleTermHold, VIEWERS_WAIT_MS);
    emitView();
    if (viewersFresh(target.id)) settleTermHold();   // 얼굴 줄을 막 들었다(떠나지 않은 채 밀려 왔다) — 기다릴 것 없이 지금 판정
  }
  /** #4996 터미널을 쥐고 있던 사람이 나갔다(또는 대화로 옮겼다) — 비켜 선 판을 푼다. 쓰는 중이 아니면 본자리(터미널)로 돌아간다. */
  function releaseYield(): void {
    if (!yieldTerm || destroyed || termHolder()) return;
    yieldTerm = false;
    view.setNote('');
    const composing = document.activeElement === view.input && !!view.input.value.trim();
    if (!modeChosen && !composing && mode === 'chat' && hasTerm()) setMode('term');
  }
  /** #4996 비켜 서 있던 화면에서 말을 보냈다 — 이제 터미널로(그 말이 들어간 뒤 — #4794). 먼저 보던 사람의 화면은 이때 깨질 수 있다(상민님 결정). */
  function takeTermAfterSend(pd: Pending): void {
    yieldTerm = false;
    view.setNote('');
    warmPrompt = pd; warmTyped = false;
    startTermWarm();
  }
  /** #5809 쓰는 중이라 대화창에 붙들어 둔 판(composeHeld)에서 그 글을 보냈다 — 이제 터미널로(그 말이 들어간 뒤 — #4794).
   *  액자는 이미 붙어 있고 이미 그렸다 — «그렸다» 알림은 다시 오지 않으므로 그린 것으로 치고, 말이 들어가기만 기다린다(길어야 WARM_DELIVERY_GRACE_MS). */
  function takeTermAfterHeld(pd: Pending | null): void {
    composeHeld = false;
    //  넘길 수 없는 판(대화가 본자리 · 터미널이 없음)이면 «대화창에 머문다» 를 풀지 않는다 — 풀면 다음 목록 갱신의 자동 되돌리기가 화면을 가져간다.
    if (destroyed || mode !== 'chat' || chatHome() || !hasTerm()) return;
    modeChosen = false;
    if (yieldTerm) { yieldTerm = false; view.setNote(''); }
    if (!pd) { setMode('term'); focusTermIfHere(); return; }   // 기다릴 말이 없다(답을 여기서 못 읽는 하네스) — 곧바로
    warmPrompt = pd; warmTyped = false;
    startTermWarm();
    onWarmPainted();
  }
  function ensureTermFrame(): void {
    const src0 = termUrl();
    if (termFrame || !src0 || termHold !== null) return;   // #4996 — 다른 사람이 터미널을 쥐고 있나 판정하기 전엔 안 붙인다
    termFrame = el('iframe', { class: 'sc-term-frame', src: src0, title: '터미널', allow: 'clipboard-read; clipboard-write' }) as HTMLIFrameElement;
    //  #4996 — 액자 안의 손길(치기·누르기·휠)은 부모 창에 안 올라온다 — 같은 출처라 여기서 받아 «보고 있다» 의 재료로 알린다(v2/presence.ts activeNow).
    const fr = termFrame; termInk = false;
    fr.addEventListener('load', () => {
      syncTermSafeArea();
      try {
        const w = fr.contentWindow;
        if (w) for (const t of ['keydown', 'pointerdown', 'wheel', 'touchstart']) w.addEventListener(t, noteActivity, { capture: true, passive: true });
      } catch { /* 다른 출처면 못 받는다 — 초점(hasFocus)이 대신 말한다 */ }
    });
    termHost.append(fr);
  }
  /** #4794 숨은 액자의 자리를 대화창 자리에 맞춘다 — 넘길 때 액자 크기가 그대로여야 하네스가 다시 그리지 않는다. */
  function placeWarmTerm(): void {
    termHost.style.top = chatHost.offsetTop + 'px';
    termHost.style.height = chatHost.offsetHeight + 'px';
  }
  /** #4794 터미널 액자를 숨긴 채 먼저 붙인다(termWarm 머리말). 대화창은 그대로 보인다. */
  function startTermWarm(): void {
    if (termWarm || destroyed || !hasTerm()) return;
    ensureTermFrame();
    if (!termFrame) return;
    warmOwed = false;
    let ro: ResizeObserver | null = null;
    try { ro = new ResizeObserver(placeWarmTerm); ro.observe(chatHost); } catch { ro = null; }
    termWarm = { timer: window.setTimeout(() => endTermWarm(true), TERM_WARM_MAX_MS), ro, painted: false, grace: 0 };
    wrap.classList.add('sc-term-warm');
    //  숨은 액자로 클릭·Tab 이 들어가지 않게(inert). ⚠ 액자 스스로 거는 초점(붙자마자 term.focus — terminal.ts onopen)은 inert 로
    //   못 막는다(실측 2026-10-16 Chromium 151) — 액자가 이 표식·visibility 를 읽고 참는다(terminal.ts frameHiddenNow).
    termHost.toggleAttribute('inert', true);
    placeWarmTerm();
    termHost.hidden = false;
  }
  /** #4794 터미널에 초점을 준다 — 단 사람이 **이 화면 밖**(사이드바 검색 · [⋯] 설정 창 등)에 초점을 두고 있으면 빼앗지 않는다.
   *  넘기는 때가 마운트 직후가 아니라 하네스가 그린 때(몇 초 뒤)라, 그사이 사람은 다른 데서 무언가를 치고 있을 수 있다. */
  function focusTermIfHere(): void {
    const a = document.activeElement;
    //  ⚠ 초점이 **이 화면 밖**(곁칸 «요청» 칸의 비밀 값 입력칸 등 — #5713)에 있으면 아래 조건이 넘기지 않는다. 넘기면 이어 치는 비밀 값이
    //   하네스 입력칸으로 간다(#4940 격리 리뷰 실측 — 그때는 물음 카드가 이 화면 안에 있어 따로 막았다).
    if (!a || a === document.body || wrap.contains(a)) termSend('focus');
  }
  /** #4794 보낸 말이 아직 하네스에 안 들어갔나 — 서버가 «다 쳤다»(outbox.typed)를 알려 왔으면 들어갔다. 아니면 대기 말풍선이 에코를
   *  기다리는 중이거나, 기록을 아직 읽는 중이라 말풍선을 그리기 전이다.
   *  ⚠ 기록 읽기가 끝났는데도 firstPrompt 가 남는 판(못 읽는 하네스 · 그때 세션이 아직 안 떠 있었음)은 기다릴 근거가 없다 — opening 으로 가른다. */
  function deliveryPending(): boolean {
    if (warmTyped) return false;
    if (opening && firstPrompt) return echoable(firstPrompt);
    return !!warmPrompt && pending.includes(warmPrompt) && echoable(warmPrompt.text) && src?.kind === 'box';
  }
  /** #4794 액자가 «처음 그렸다» 를 알렸다 — 보낸 말도 들어갔으면 넘기고, 아니면 들어갈 때까지(최대 WARM_DELIVERY_GRACE_MS) 기다린다. */
  function onWarmPainted(): void {
    const w = termWarm;
    if (!w || w.painted) return;
    w.painted = true;
    if (!deliveryPending()) { endTermWarm(true); return; }
    w.grace = window.setTimeout(() => endTermWarm(true), WARM_DELIVERY_GRACE_MS);
    pokePoll();   // 지금 한 번 읽고, 그 뒤로는 촘촘히(schedule) — 걸려 있던 주기가 3초일 수 있다
  }
  /** #4794 서버가 말을 다 치고 Enter 까지 눌렀다(outbox.typed) — 기다리던 그 말이면 «보냈다». 같은 말 판정의 머리(promptHead — 서버
   *  typedHead 와 같은 글자)를 그대로 견준다. 다른 말(다른 탭에서 보낸 것 등)이면 넘어간다 — 그땐 에코·유예가 넘긴다. */
  function onOutboxTyped(head: string): void {
    const want = warmPrompt?.text ?? firstPrompt;
    if (warmTyped || !want || !head || promptHead(want) !== head) return;
    warmTyped = true;
    warmSwitchIfDelivered();
  }
  /** #4794 하네스가 이미 그렸고 보낸 말도 들어갔으면 이제 넘긴다 — 읽기(poll)가 끝날 때마다 · 기록 열기(open)가 끝났을 때 다시 본다
   *  (에코 · 지켜보는 곳이 바뀜 · 대기 말을 지움 — 무엇이 «들어갔나» 를 바꿨든). 안 그렸으면 그린 때 넘긴다. */
  function warmSwitchIfDelivered(): void {
    if (termWarm && termWarm.painted && !deliveryPending()) endTermWarm(true);
  }
  /** #4794 숨겨 붙이던 판을 끝낸다. show = 터미널로 넘길 때가 됐다(그렸고 보낸 말이 들어갔다 · 그린 뒤 유예 · 상한 · 액자가 끝났다고 함). */
  function endTermWarm(show: boolean): void {
    const w = termWarm;
    if (!w) return;
    termWarm = null;
    clearTimeout(w.timer);
    clearTimeout(w.grace);
    w.ro?.disconnect();
    wrap.classList.remove('sc-term-warm');
    termHost.toggleAttribute('inert', false);
    termHost.style.top = ''; termHost.style.height = '';
    //  입력칸에 무언가 쓰는 중이면 화면을 뺏지 않는다 — **대화창을 고른 것으로 친다**(modeChosen). 안 그러면 다음 목록 갱신의
    //   자동 되돌리기(update)가 쓰던 화면을 터미널로 가져간다. 터미널은 붙은 채 [보기]로 언제든 열린다.
    const composing = document.activeElement === view.input && !!view.input.value.trim();
    if (show && composing) { modeChosen = true; composeHeld = true; }
    //  대화가 본자리인 세션(chatHome)이면 넘기지 않는다 — 열 때는 행이 얇아 몰랐다가 그새 알게 됐을 수 있다(update 의 되돌리기와 같은 축).
    if (show && !destroyed && !modeChosen && mode === 'chat' && hasTerm() && !chatHome()) {
      setMode('term');
      focusTermIfHere();   // 처음부터 터미널로 연 화면처럼 바로 칠 수 있게 — 숨은 동안엔 액자가 스스로 초점을 안 잡았다(frameHiddenNow)
      return;
    }
    termHost.hidden = mode !== 'term';
  }

  /** 사람이 누른 «터미널로» — 고른 화면으로 적는다(modeChosen). ⚠ setMode('term') 만 부르면 다음 목록 갱신이 chatHome()(킥오프 세션)을 보고
   *   곧바로 대화창으로 되돌린다(원준님 2026-10-30 «터미널로 보기를 눌러도 조금 있으면 다시 대화창이 됨»). [보기] 메뉴와 같은 규약이다. */
  function openTermChosen(): void { modeChosen = true; setMode('term'); }
  function setMode(m: 'term' | 'chat'): void {
    //  #4794 — 화면을 누가 정했다(사람 · 다른 갈래) — 숨겨 붙이던 판은 여기서 끝난다.
    const wasWarm = !!termWarm;
    if (wasWarm) endTermWarm(false);
    composeHeld = false;   // #5809 — 화면이 정해졌다. 쓰는 중이라 붙들어 둔 판은 여기서 끝난다
    termDropped = false;
    if (m === 'term' && !hasTerm()) m = 'chat';
    //  #4996 — 터미널로 가면 비켜 선 판은 끝난다(사람이 골랐거나 보낸 말이 들어갔다). 대화로 가면 판정을 기다릴 일이 없다.
    if (m === 'term' && yieldTerm) { yieldTerm = false; view.setNote(''); }
    if (m === 'chat' && termHold !== null) { clearTimeout(termHold); termHold = null; }
    if (m === 'term') warmOwed = false;
    //  #3847 — 터미널을 **여는 쪽으로** 갈 때는 프레임 걸쇠를 푼다. 여기까지 온 것은 «지금 이 세션의 터미널을
    //   보겠다» 는 뜻이고(자동 되돌리기는 아래 termGoneOnce 가 따로 막는다), 그 뒤에도 박스가 없으면 프레임이
    //   다시 알려 와 같은 자리로 내려앉는다 — 사람을 대화창에 가두지 않는 것이 2026-09-08 의 교훈이다.
    if (m === 'term') goneByFrame = false;
    //  ★ #2439 — **터미널을 여는 것도 «쓰겠다»** 다. 보기만 할 때는 안 되살리지만(위 autoResume 주석),
    //   터미널 탭은 그 자체가 «이 세션에서 무언가 하겠다» 라 그 자리에서 되살린다.
    //   ⚠ 되살리지 않으면 빈 터미널(붙을 tmux 가 없는 iframe)이 뜬다 — 그게 진짜 막다른 길이다.
    if (m === 'term' && canRevive() && !moving() && !resumeAuto && autoResumeAllowed()) {
      resumeAuto = true;
      view.setNote('세션을 이어서 여는 중…');
      void resumeSession(null, { canRestore: true });
    }
    if (m !== mode && computerOff(target)) offMoved = true;   // #6909 — 끊긴 동안 화면이 바뀌었으면 까닭을 곧바로 말한다
    mode = m;
    //  #4707 tui — 확인 대기 배너는 대화를 볼 때 **입력칸 바로 위**(Claude Code 가 승인 창을 그리는 자리)에 선다.
    //   터미널을 볼 때는 종전 자리(머리줄 아래)로 돌아간다 — 그때 대화창은 숨어 있다.
    if (look === 'tui') {
      if (m === 'chat') { if (waitBar.parentElement !== liveDock) liveDock.prepend(waitBar); }
      else if (waitBar.parentElement !== wrap) wrap.insertBefore(waitBar, chatHost);
    }
    if (m === 'term') ensureTermFrame();
    wrap.classList.toggle('sc-mode-term', m === 'term');
    paintWait();   // #6787 — 안내는 보는 화면마다 다르다(터미널에선 걷고 대화에선 세운다)
    paintPlace();  // #6827 — 컴퓨터가 끊겼다는 줄도 같다
    termHost.hidden = m !== 'term';
    chatHost.hidden = m === 'term';
    //  #4707 — tui 대화창은 터미널과 같은 얼굴이라 «베타» 표지를 달지 않는다(두 보기를 오갈 때 머리줄이 달라지면 그게 곧 이질감이다).
    chatBadge.hidden = m !== 'chat' || look === 'tui';
    //  ★ 판정을 «터미널을 보고 있나(m)» 에서 «터미널이 있나(hasTerm)» 로 옮긴다(원준 2026-09-10:
    //   «환경설정은 중요한거같아»). 종전엔 대화로 보기만 해도 [화면 복구]·[환경 설정]·연결 상태가 통째로
    //   사라졌다 — 폭과 무관하게. 터미널이 있으면 그 조작은 보고 있지 않아도 할 수 있어야 한다.
    //   터미널이 아예 없는 세션에서는 그대로 숨는다(죽은 단추를 만들지 않는다).
    const t = hasTerm();
    fixBtn.hidden = !t;
    termStatusEl.hidden = !t || !termStatusEl.textContent;             // 연결 상태도 마찬가지(#1744)
    fixPair.hidden = fixBtn.hidden && termStatusEl.hidden;
    paintRunHead();                                                   // 모델·추론강도도 마찬가지 — 터미널을 볼 때만 머리줄에 선다
    if (m === 'chat') { view.scrollToBottom(); if (!touchOnly()) view.input.focus(); pokePoll(); }   // 가려진 동안 느슨했던 폴을 그 자리에서 따라잡는다
    //  #4794 — 숨어서 붙은 액자는 붙을 때 제 터미널에 초점을 안 줬다(terminal.ts frameHiddenNow). 보이게 되는 지금 준다 —
    //   처음부터 터미널로 연 화면과 같게(그때는 액자가 붙자마자 스스로 잡는다).
    if (m === 'term' && wasWarm) focusTermIfHere();
    emitView();
  }
  /** #4996 사람이 지금 보는 것 — 터미널 모드이고 액자가 붙어 있어야(숨겨 붙인 판이 아니고) «터미널» 이다(handle.viewMode 머리말). */
  function viewNow(): 'term' | 'chat' { return mode === 'term' && !!termFrame && !termWarm && termHold === null ? 'term' : 'chat'; }
  /** #4996 보는 것이 바뀌었으면 셸에 알린다(곧바로 열람 도장 — 다른 사람이 옛 값으로 판정하지 않게). 바뀌는 자리가 여럿이다 —
   *  모드를 바꿀 때(setMode)뿐 아니라 판정을 기다리다 액자를 붙인 때(settleTermHold)·액자를 걷은 때(dropTermFrame · 되살리기)도. */
  let reportedView: 'term' | 'chat' = 'chat';
  function emitView(): void {
    const v = viewNow();
    if (v === reportedView) return;
    reportedView = v;
    try { window.dispatchEvent(new CustomEvent(SESSION_VIEW_EVENT, { detail: { id: target.id } })); } catch { /* noop */ }
  }

  /**
   * 터미널 액자를 걷고 **대화 화면으로 내려앉는다** (#3847) — 프레임이 «이 박스 없다» 고 알렸을 때.
   *
   *  왜 걷나: 그 액자는 이미 자기 배너('멈춰 있는 세션이에요 …')를 띄운 죽은 화면이고, 그 위에 덮여 대화도
   *   입력창도 이 화면의 안내(setNote — 예: «자동 이어받기를 여러 번 시도했어요»)도 보이지 않는다.
   *   남겨 두면 [보기 ▸ 터미널] 로 돌아갈 때 같은 배너가 다시 뜬다.
   *  왜 지우나(숨기지 않고): 되살아나면 새 세션 id 로 화면이 새로 뜨고, 사람이 다시 터미널을 고르면 그때
   *   지금의 주소로 새로 만든다(termUrl 은 «값이 아니라 물음» 이다) — 낡은 액자를 들고 있을 이유가 없다.
   */
  function dropTermFrame(canRestore: boolean, end?: EndFactsMsg | null): void {
    goneCanRestore = goneCanRestore || canRestore;
    if (goneByFrame && !termFrame) return;       // 이미 걷었다(부팅 게이트와 4410 이 둘 다 알릴 수 있다)
    termGoneN += 1;                              // ⚠ **실제로 걷은 횟수**만 센다 — 한 프레임의 중복 신고로 상한을 태우지 않는다
    goneByFrame = true;
    goneAt = Date.now(); listSawGone = false;    // #5620 — 이 뒤에 오는 목록 행만 이 말을 뒤집을 수 있다
    goneBorn = target.raw?.created;
    if (end) frameEnd = end;
    if (running && cur) cutTurn = cur.t;         // 끝나지 않은 턴 — 고장으로 끝났으면 아래 markCut 이 마감하며 표시한다
    if (termFrame) { termFrame.remove(); termFrame = null; }
    termReady = false; termQueue = []; noteAsk(target.id, null);
    termStatusEl.textContent = ''; termStatusEl.hidden = true;
    const hadTerm = termDropped || mode === 'term';
    setMode('chat');                             // ⚠ setMode('chat') 은 걸쇠를 건드리지 않는다(푸는 것은 'term' 쪽뿐)
    termDropped = hadTerm;
    paintState();                                // 상태점·끝난 세션 안내를 지금 사실로 다시 그린다
    rereadIfEmpty();                             // #6827 — 살아 있다고 알던 때 못 읽은 화면이면 꺼진 세션으로 다시 읽는다
    //  ⚠ paintDeadFooter 는 화면당 한 번만 그린다 — 두 번째로 걷힌 경우(사람이 수기로 열었다가 또 죽은 경우)에도
    //   무슨 일이 났는지는 말해야 한다.
    //  #4783 — 액자가 서버에게 들은 끝난 사유(end)로 부른다 — 없으면 목록 행의 것, 그것도 없으면 종전 말(«멈춰 있는»).
    const phrase = endedSessPhrase(end ? sessLikeOfFacts(end) : null) || endedSessPhrase(target.raw);
    const name = phrase || '멈춰 있는 세션';
    if (!moving()) sayDead(canRevive() ? `${name}입니다. 아래에 글을 보내면 다시 열립니다.` : `${name}입니다. 대화 기록만 남아 있습니다.`);
    markCut();
    void askPlace();   // #6706 — 다른 창에서 컴퓨터를 바꿨거나 중앙이 이어받는 중일 수 있다
    emitView();   // #4996 — setMode('chat') 은 액자를 걷기 전에 불렸다(위) — 걷은 지금 다시 잰다
  }

  // ── 곁칸 → 이 세션 입력칸(#4135 «프로젝트» 앱의 [본문 넣기]) — **넣기만 하고 보내지 않는다**(사람이 읽고 보낸다).
  //  지금 보이는 쪽의 입력칸에 넣는다: 터미널이면 붙여넣기(여러 줄은 bracketed paste — 줄바꿈이 전송이 되지 않게),
  //  대화창이면 그 글칸 끝에. 터미널 프레임이 아직 안 떴으면 뜰 때까지 담아 둔다(termQueue).
  const offSessInput = registerSessionInput(() => [target.id, target.logId, target.raw?.claudeSessionId, ...((target as any).altIds || [])], (text) => {
    //  넣었다고 이 화면 안에서 알린다 — 세션이 카드로 떠 있으면 카드가 펴지고 또렷해진다(side-card.ts).
    try { view.input.dispatchEvent(new CustomEvent(SESSION_INPUT_EVENT, { bubbles: true })); } catch { /* noop */ }
    if (mode === 'term' && hasTerm()) {
      if (termReady) termSend('paste', text); else termQueue.push({ cmd: 'paste', text });
      return true;
    }
    const cur = view.input.value;
    //  같은 글을 거푸 넣으면 한 번만 — 멈춘 리브 세션에 [연결 도와줘]를 두 번 누르면 같은 말이 입력칸에 쌓였다(격리 리뷰). 끝이 같을 때만 건너뛴다.
    if (!cur.trimEnd().endsWith(text.trim())) view.input.value = cur.trim() ? cur.replace(/\s+$/, '') + '\n\n' + text : text;
    view.input.dispatchEvent(new Event('input'));
    try { view.input.focus(); view.input.setSelectionRange(view.input.value.length, view.input.value.length); } catch { /* 가려진 입력칸 */ }
    return true;
  }, (text) => sendHere(text));
  /**
   * #4970 — 이 대화창으로 **보내기까지**(오른쪽 «리브» 칸의 [제가 해 드릴게요] · 리브 물음 카드의 «저장했어요» 한 마디). 보냈으면 true.
   *  · 대화창일 때만 — 터미널 쪽이면 false(부르는 쪽이 서버로 넣는 길을 탄다 · 터미널에 Enter 까지 쳐 넣으면 사람이 고칠 틈이 없다).
   *  · 사람이 쓰던 글이 있으면 덮지 않는다 — false(격리 리뷰: 덮으면 쓰던 글이 사라진다). 파일을 올리는 중이거나 붙여 둔 파일이 있어도 false
   *    (올리는 중이면 보내기가 그 자리에서 멈추고, 붙여 둔 파일은 이 말과 함께 나가 버린다).
   */
  function sendHere(text: string): boolean {
    if (destroyed || mode !== 'chat' || view.input.disabled || view.input.value.trim() || attachments.busy() || attachments.tail()) return false;
    view.input.value = text;
    view.input.dispatchEvent(new Event('input'));
    view.form.requestSubmit();
    return true;
  }
  // ── 터미널 프레임과의 다리(#1744) ────────────────────────────────────────────────────────
  //  상단바를 합쳤으므로 '터미널이 하던 일'을 여기서 눌러 저기서 실행한다. 같은 오리진 프레임이라 postMessage 한 줄이면
  //  된다(프레임 안 코드를 여기로 복제하지 않는다 — 복제하면 두 벌이 갈린다). 프레임은 연결 상태도 되돌려 보내
  //  '연결 중…/연결됨'이 이 한 줄에 뜬다. 오리진·출처(source)를 둘 다 확인한다.
  const TERM_MSG = 'lively-term';
  let termReady = false;                       // 프레임이 첫 신호(상태)를 보냈나 — 그 전에 보낸 명령은 사라진다
  let termQueue: Array<{ cmd: string; text?: string }> = [];
  let resumeAuto = false;                      // #1820 — 자동 복원을 이미 걸었나(한 화면에서 한 번만)
  // ── 자동복원 연쇄 상한 (#1820 후속 · 실측 2026-08-25 매니지드) ──────────────────────────────
  // 위 resumeAuto 는 **화면 단위** 가드다. 그런데 자동복원은 성공하면 새 세션 id 로 주소를 옮기고, 그러면
  //  화면이 새로 떠 가드가 리셋된다. 되살린 세션이 또 죽어 있으면(컨테이너가 사라진 뒤·노드가 없어진 뒤)
  //  그 연쇄가 끝나지 않는다 — 사용자에겐 '이어받기'가 무한히 반복되는 화면으로 보인다.
  //  #1820 이 스스로 적어 둔 불변식("자동이 막다른 길을 만들지 않는다")을 지키려면 **화면을 넘어 사는**
  //  상한이 필요하다. 창을 닫으면 리셋되는 sessionStorage 에 '최근 창 안의 자동복원 횟수'를 센다.
  //  ⚠ 사람이 버튼을 누른 복원은 세지 않는다 — 상한은 '자동'에만 건다(사람은 언제든 다시 시도할 수 있어야 한다).
  const AUTO_RESUME_KEY = 'lively_auto_resume';
  function autoResumeAllowed(): boolean {
    let rec: { n: number; at: number } | null = null;
    try { rec = JSON.parse(sessionStorage.getItem(AUTO_RESUME_KEY) || 'null'); } catch { rec = null; }
    const d = judgeAutoResume(rec, Date.now());
    try { sessionStorage.setItem(AUTO_RESUME_KEY, JSON.stringify(d.next)); } catch { /* 스토리지가 막힌 브라우저 — 상한만 못 셀 뿐 동작은 같다 */ }
    if (!d.allow) view.setNote('자동으로 다시 여는 데 여러 번 실패했습니다. [이어서 대화하기]를 눌러 주세요.');
    return d.allow;
  }

  // ── 이동(moved) 연쇄 상한 (#2231 후속 · 2026-09-04 실측) ──────────────────────────────────
  //  #2231 은 이동에 자동복원 상한을 **일부러** 안 걸었다("이건 시도가 아니라 이동이다"). 한 홉이면 그 말이 맞다.
  //  그런데 옮겨 간 자리가 죽어 있으면 거기서 자동 이어받기가 돌고, 그 결과가 또 이동이면 홉이 이어진다 —
  //  이동↔복원이 번갈아 도는 동안 **어느 상한도 세지 않아** 화면이 영원히 리로드된다(상민님 신고: 사이드바의
  //  옛 세션을 누르면 「이미 이어져 있어요」가 반복되며 무한 리로드).
  //  ⚠ 기록은 자동복원과 **따로** 둔다 — 한쪽이 다른 쪽 예산을 먹으면 정상적인 한 번의 이동이 막힌다.
  const MOVED_HOP_KEY = 'lively_moved_hop';
  function movedHopAllowed(): boolean {
    let rec: { n: number; at: number } | null = null;
    try { rec = JSON.parse(sessionStorage.getItem(MOVED_HOP_KEY) || 'null'); } catch { rec = null; }
    const d = judgeAutoResume(rec, Date.now());
    try { sessionStorage.setItem(MOVED_HOP_KEY, JSON.stringify(d.next)); } catch { /* 스토리지가 막힌 브라우저 — 상한만 못 셀 뿐 동작은 같다 */ }
    if (!d.allow) view.setNote('이어진 세션 사이를 계속 오가고 있어 자동 이동을 멈췄습니다. 목록에서 다시 열어 주세요.');
    return d.allow;
  }

  /** 지금 이 화면이 보이나 — **자동** 복원의 전제(opts.isVisible 주석). 사람이 버튼을 누른 복원은 이걸 안 본다. */
  const visibleNow = (): boolean => !opts.isVisible || opts.isVisible();
  function termSend(cmd: string, text?: string): void {
    if (!termFrame || !termFrame.contentWindow) return;
    try { termFrame.contentWindow.postMessage({ type: TERM_MSG, cmd, ...(text != null ? { text } : {}) }, location.origin); } catch { /* 프레임이 닫혔다 */ }
  }
  /** 터미널이 있어야 하는 동작 — 닫혀 있으면 먼저 연다(막다른 버튼 금지). 아직 안 뜬 프레임이면 뜰 때까지 담아 둔다. */
  function termAct(cmd: string): void {
    if (!hasTerm()) { toast('이 세션에는 터미널이 없습니다.'); return; }
    if (mode !== 'term') openTermChosen();
    if (termReady) termSend(cmd); else termQueue.push({ cmd });
  }
  const onTermMsg = (ev: MessageEvent): void => {
    if (ev.origin !== location.origin || !termFrame || ev.source !== termFrame.contentWindow) return;
    const m: any = ev.data;
    // #1820 — 프레임이 "이 세션 박스가 없다"고 알려 왔다. 되살리기는 **셸이** 한다 — 프레임이 스스로 되살려
    //  자기 주소만 갈아타면 셸 주소·탭 제목·사이드바는 옛 세션 그대로인 어긋난 화면이 된다(#1808 사고).
    //  여기서 부르는 resumeSession 은 [이어서 대화하기]와 같은 경로라 주소(#/s/<새 id>)까지 함께 옮긴다.
    if (m && m.type === 'lively-term-gone' && String(m.id || '') === target.id) {
      // #2231 — 프레임이 "이 세션은 이미 이어졌고 새 id 는 이것"이라고 말해 왔다. 되살릴 것이 없으니
      //  **자리만 옮긴다**(자동복원 상한도 쓰지 않는다 — 이건 시도가 아니라 이동이다).
      const mv = String(m.movedTo || '');
      if (mv && mv !== target.id) {
        if (!movedHopAllowed()) return;   // #2231 후속 — 이동이 연쇄가 되면 무한이다(위 movedHopAllowed 머리말)
        toast('이 대화는 이미 다른 세션으로 이어졌습니다. 그 세션으로 옮겼습니다.');
        if (opts.onResumed) opts.onResumed(mv); else location.hash = '#/s/' + encodeURIComponent(mv);
        return;
      }
      //  ★ #3847 — **액자를 걷고 대화로 내려앉는다**(자세한 이유는 dropTermFrame). 자동복원을 걸든 안 걸든
      //   **먼저** 내린다 — 복원이 막히는 경우(연쇄 상한 · 이미 restorable 을 알아 «보기만 해서는 안 되살린다»
      //   로 기다리는 경우)가 정확히 사람이 배너 한 줄에 갇히던 자리다.
      dropTermFrame(!!m.canRestore, m.end && typeof m.end === 'object' ? (m.end as EndFactsMsg) : null);
      //  ⚠ 여기도 «보기만 해서는 안 되살린다»(위 주석) — 되살릴 수 있으면 말을 걸 때까지 기다린다.
      if (m.canRestore && !canRevive() && !moving() && !resumeAuto && visibleNow() && autoResumeAllowed()) { resumeAuto = true; view.setNote('세션을 이어서 여는 중…'); void resumeSession(null, { canRestore: true }); }
      return;
    }
    //  #4794 — 숨겨 붙여 둔 액자가 «하네스가 처음 그렸다» 를 알렸다 → 이제 터미널로 넘긴다(termWarm 머리말).
    if (m && m.type === 'lively-term-submitted' && m.id === target.id) { noteSubmitted(target.id); return; }
    if (m && m.type === 'lively-term-painted') { if (String(m.id || '') === target.id) { termInk = true; if (termWarm) onWarmPainted(); } return; }
    //  #5835 — 사람이 터미널에서 Esc 를 눌렀다. 대화창에서 보낸 말이 아직 배달 중이면(쳤는데 확인 전) 그 말을 거둔다 — 안 그러면 서버의
    //   제출 지킴이가 Esc 로 입력칸에 되돌아온 글에 Enter 를 다시 누른다. 거둘 말이 없으면 아무 요청도 안 나간다.
    if (m && m.type === 'lively-term-esc') { if (String(m.id || '') === target.id) void cancelUndelivered('term'); return; }
    //  #6787 — 묻는 창이 떴다 · 닫혔다. 답을 고른 순간 안내와 주황 점을 끈다(셸은 ASK_EVENT 로 목록을 맞춘다).
    if (m && m.type === 'lively-term-ask') {
      if (String(m.id || '') !== target.id) return;
      noteAsk(target.id, m.state === 'open' || m.state === 'none' ? { state: m.state, busy: !!m.busy } : null);
      paintState();
      return;
    }
    //  #6999 — 로그인이 없거나 끊긴 화면이 떴다 · 입력칸이 떠 있다.
    if (m && m.type === 'lively-term-login') { if (String(m.id || '') === target.id) loginBar.term(m.seen); return; }
    //  폰 — 터미널의 글 상자에 쓰는 중이면 아래 탭 바를 걷는다(50-mobile.css .sc-kb). 이 화면이 사라지면 표시도 같이 사라진다.
    if (m && m.type === 'lively-term-composer') { wrap.classList.toggle('sc-kb', !!m.focus); return; }
    if (!m || m.type !== 'lively-term-status') return;
    if (!termReady) { termReady = true; const q = termQueue; termQueue = []; for (const c of q) termSend(c.cmd, c.text); }
    termStatusEl.textContent = matchMedia('(max-width: 640px)').matches && m.cls === 'err' ? phoneTermErr(String(m.text || '')) : String(m.text || '');
    termStatusEl.title = String(m.text || '');   // 좁은 칸에선 …로 줄어든다(36-chat.css #5319) — 손을 얹으면 전체 글
    termStatusEl.className = 'sc-termstat' + (m.cls ? ' ' + String(m.cls).replace(/[^a-z]/g, '') : '');
    const stCls = m.cls ? String(m.cls).replace(/[^a-z]/g, '') : '';
    //  #4794 — 숨겨 붙이는 동안 액자가 «끝났다»(end — 종료 배너)를 말하면 기다리지 않고 터미널로 넘긴다(그 배너를 봐야 한다 · 종전 화면).
    //   연결 오류(err — 재연결 중 · 연결할 수 없음)는 넘기지 않되 머리줄 칩으로는 보인다 — 숨긴 채 상한까지 침묵하지 않게.
    //   (재연결은 시도마다 err 를 다시 붙이므로 err 로 넘기면 한 번의 끊김에도 빈 터미널이 뜬다.)
    if (termWarm && stCls === 'end') endTermWarm(true);
    termStatusEl.hidden = termHost.hidden || (!!termWarm && stCls !== 'err') || !termStatusEl.textContent;
    head.dataset.term = stCls || 'wait';
  };
  window.addEventListener('message', onTermMsg);
  //  #6197 — 휴대폰 앱(안드로이드 웹뷰 140+ · Capacitor SystemBars «native» + viewport-fit=cover)은 시스템 막대 밑까지 그리고, 막대 높이는
  //   env(safe-area-inset-*) 로 **바깥 문서에만** 준다(상민 갤럭시 실측 2026-12-14: 액자 안 터미널의 아래 입력 줄이 내비 막대 밑에 깔렸다 —
  //   바깥 화면의 맨 윗줄은 멀쩡했다). 바깥이 잰 아래 값을 액자 문서의 --sa-b 로 넘긴다 — 터미널이 그만큼 입력 줄을 띄운다(terminal.html #mdock).
  //   액자가 막대 밑까지 그대로 깔리니 화면은 위아래로 꽉 찬다(막대 자리도 입력 줄 바탕색이다). 키보드가 뜨고 지면 크기가 바뀌어 다시 잰다.
  const syncTermSafeArea = (): void => {
    try {
      const root = termFrame?.contentDocument?.documentElement;
      if (root) root.style.setProperty('--sa-b', `${safeAreaBottomPx()}px`);
      root?.classList.toggle('sc-reading', wrap.classList.contains('sc-reading'));
    } catch { /* 다른 출처의 액자면 못 넣는다 — 그쪽은 제 env() 를 쓴다 */ }
  };
  function setReading(on: boolean): void {
    wrap.classList.toggle('sc-reading', on);
    readBtn.title = on ? '메뉴와 입력창 펼치기' : '메뉴와 입력창 접기';
    readBtn.setAttribute('aria-label', readBtn.title);
    readBtn.setAttribute('aria-expanded', String(!on));
    readPath.setAttribute('d', on ? 'M21 9h-6V3 M3 15h6v6 M15 9l7-7 M9 15l-7 7' : ICONS.expand);
    syncTermSafeArea();
  }
  const resetReading = (): void => setReading(false);
  phoneHeadMq.addEventListener('change', resetReading);
  window.addEventListener('resize', syncTermSafeArea);

  // ── [⋯] — 겉에 두기엔 가끔 쓰는 것들. 열 때마다 지금 상태로 다시 그린다(보기 전환 라벨이 모드를 따른다). ──
  // 휴지통으로 보내기(#3778, 원준 2026-09-20 «삭제 경로는 전부 휴지통으로») — 종전엔 이 자리가 [대화 기록 완전 삭제]였다:
  //  휴지통을 거치지 않고 그 자리에서 대화 전문·만든 지식·자료까지 영구히 지웠고(되돌릴 수 없음), 도는 세션에도 열려 있었다.
  //  완전 삭제는 휴지통 안에서만(#1851 의 사슬: 도는 세션 → 보관 → 휴지통 → 완전 삭제). 확인창·실행은 사이드바 휴지통 단추와 같은 정의.
  async function trashThis(): Promise<void> {
    const name = target.label || target.id;
    //  #5577 — 도는 세션도 여기서 지운다. 사이드바 우클릭(side.ts doTrash)과 같은 길: 멈춘다는 것을 늘 묻고 stopLive 로 보낸다.
    const live = !!(target.live && target.alive);
    if (!await (live ? confirmSessionTrashLive({ title: `「${name}」${eulReul(name)} 멈추고 휴지통으로 보낼까요?` })
      : confirmSessionTrash({ title: `「${name}」${eulReul(name)} 휴지통으로 보낼까요?` }))) return;
    try {
      let r = await sessionTrashOp('trash', sessionNames({ id: target.id, logId: target.logId || null }), live ? { stopLive: true } : {});
      //  화면은 끝난 세션으로 알았는데 서버는 돈다고 한다(목록이 한 박자 늦다) — 사이드바와 같이 그 자리에서 멈출지 묻고 다시 보낸다.
      //   꺼진 컴퓨터라 멈출 수 없는 세션은 서버가 받지 않고 이유를 돌려준다(session-trash-ops liveTrashRefusal) — 그 이유를 그대로 말한다.
      if (!live && !r.done.length && r.skipped.some((x) => /돌고 있는/.test(x.why || ''))) {
        if (!await confirmSessionTrashLive({ title: `「${name}」${eulReul(name)} 멈추고 휴지통으로 보낼까요?` })) return;
        r = await sessionTrashOp('trash', sessionNames({ id: target.id, logId: target.logId || null }), { stopLive: true });
      }
      if (!r.done.length) { toast('휴지통으로 보내지 못했습니다. ' + (r.skipped[0]?.why || '')); return; }
      toast('휴지통으로 보냈습니다. 휴지통에서 되돌릴 수 있습니다');
      window.dispatchEvent(new CustomEvent('lively:session-purged', { detail: { id: target.id } }));   // 목록을 다시 받게 하는 같은 신호(v2/main.ts v2Refresh)
    } catch (e: any) { toast('휴지통으로 보내지 못했습니다. ' + (e?.message || '')); }
  }

  // ── [⋯] = 이 세션의 설정 창 (#3778, 원준 2026-09-10) ────────────────────────
  //  종전엔 드롭다운 한 장에 11줄이 세 구역으로 섞여 있었다. 되돌릴 수 없는 [대화 기록 완전 삭제]가
  //  [링크 복사] 바로 위에 **평범한 줄**로 앉아 있었고, 정작 자주 쓰는 것과 한 번 정하면 끝인 것이
  //  같은 무게로 나열됐다. 원준님 지시: «드롭다운이 아니라 모달로, 좀 제대로된 설정 창이 나오게 …
  //  기능단위로 다 쪼개서 카테고라이즈부터 다시해서».
  //
  //  문법은 **좌하단 프로필 창과 같은 것**을 쓴다(v2/me-modal.ts) — 그래서 클래스도 그대로 `.v2me-*` 다.
  //   같은 문법이라는 사실을 사람이 모양으로 먼저 읽고, 우리는 셸을 두 벌 만들지 않는다.
  //
  //  ★ [이 세션] 의 «무엇으로 도나» 줄은 **선택기를 복제하지 않는다** — 머리줄의 그것을 잠시 데려왔다가 닫을 때 되돌린다.
  //   (종전엔 [실행] 이라는 따로 된 칸이었다 — 2026-09-19 [이 세션] 아래로 합쳤다.)
  //   복제하면 paintAxis/switchAxis 배선이 두 벌이 되어 언젠가 갈린다. 그리고 이 구역이 있어야
  //   좁은 칸(≤620px, 칩이 물러난 상태)에서도 모델·추론강도를 바꿀 수 있다 — 사다리가 만든 구멍을 여기서 받는다.
  /**
   * [⋯ ▸ 화면] 줄들(#4707, 상민님 «웹터미널의 설정이 똑같이 대화화면에도 적용되도록해»).
   *  웹 터미널의 환경 설정 창과 **같은 칸·같은 저장소**(localStorage lively_term_prefs)다 — 여기서 바꾸면 대화창은 그 자리에서(TERM_PREFS_EVENT),
   *  이 세션의 터미널 액자는 storage 신호로 따라온다(web/standalone/terminal.ts). 저장하지 않는 칸(폰 입력 줄·줄 선택)은 건드리지 않는다.
   */
  function termLookRows(): HTMLElement[] {
    const read = (): TermPrefs => { let s: string | null = null; try { s = localStorage.getItem(TERM_PREFS_KEY); } catch { s = null; } return parseTermPrefs(s); };
    const save = (mut: (p: TermPrefs) => void): void => {
      const p = read(); mut(p);
      try { localStorage.setItem(TERM_PREFS_KEY, serializeTermPrefs(p)); }
      catch { toast('이 브라우저에는 설정을 저장할 수 없습니다. 비공개 창이면 저장이 막혀 있습니다.', true); return; }
      window.dispatchEvent(new CustomEvent(TERM_PREFS_EVENT));
    };
    const p0 = read();
    //  #5577(원준 2026-12-18 장표 2안) — 줄은 이름과 조작부뿐이다. 설명 줄을 달지 않는다(이름만으로 뜻이 서게).
    const ctl = (label: string, control: HTMLElement): HTMLElement =>
      el('div', { class: 'v2set-row' }, el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: label })), control);
    const pick = (opts: Array<[string, string]>, cur: string, on: (v: string) => void, aria: string): HTMLSelectElement => {
      //  저장값이 목록 밖(옛 판이 쓰던 글꼴 등)이면 그 값도 한 칸으로 세운다 — 고른 적 없는 값으로 슬쩍 바꾸지 않는다.
      const all = opts.some(([v]) => v === cur) ? opts : [[cur, cur] as [string, string], ...opts];
      const s = el('select', { class: 'v2set-sel', 'aria-label': aria }, ...all.map(([v, t]) => el('option', { value: v }, t))) as HTMLSelectElement;
      s.value = cur;
      s.addEventListener('change', () => on(s.value));
      return s;
    };
    //  숫자 칸은 셋 다 − n + 한 모양이다(글자 크기 · 휠 속도 · 트랙패드 민감도). 범위 밖으로는 안 간다.
    const stepper = (v0: number, min: number, max: number, d: number, aria: string, on: (n: number) => void): HTMLElement => {
      let v = v0;
      const vEl = el('span', { class: 'v2set-stepv', text: String(v) });
      const go = (k: number): void => {
        const n = Math.round(Math.max(min, Math.min(max, v + k * d)) * 100) / 100;
        if (n === v) return;
        v = n; vEl.textContent = String(v); on(v);
      };
      return el('div', { class: 'v2set-step', role: 'group', 'aria-label': aria },
        el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'aria-label': aria + ' 낮추기', text: '−', onclick: () => go(-1) }), vEl,
        el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'aria-label': aria + ' 높이기', glyph: '+', onclick: () => go(1) }));
    };
    //  순서(원준 2026-12-18): 색상 테마 · 커서 모양 · 글꼴 · 글자 크기 · 마우스 휠 속도 · 트랙패드 민감도.
    return [
      ctl('색상 테마',
        pick(TERM_THEMES.map((t) => [t.key, codexStatus && t.key === 'auto' ? CODEX_AUTO_NAME : t.name] as [string, string]), p0.theme, (v) => save((p) => { p.theme = v; }), '색상 테마')),
      ctl('커서 모양',
        pick(TERM_CURSORS.map((c) => [c.v, c.label] as [string, string]), p0.cursorStyle, (v) => save((p) => { p.cursorStyle = v === 'block' || v === 'underline' ? v : 'bar'; }), '커서 모양')),
      ctl('글꼴',
        pick(TERM_FONTS.map((f) => [f.v, f.label] as [string, string]), p0.fontFamily, (v) => save((p) => { p.fontFamily = v; }), '글꼴')),
      ctl('글자 크기', stepper(p0.fontSize, 9, 30, 1, '글자 크기', (n) => save((p) => { p.fontSize = n; }))),
      //  손가락 기기에는 마우스도 트랙패드도 없다 — 쓸 수 없는 칸은 세우지 않는다(#6920). 펼친 화면은 폭이 넓어 폭으로 가르면 다시 나왔다.
      phoneNow() || touchOnly() ? null : ctl('마우스 휠 속도', stepper(p0.scrollSpeed, 1, 12, 1, '마우스 휠 속도', (n) => save((p) => { p.scrollSpeed = n; }))),
      phoneNow() || touchOnly() ? null : ctl('트랙패드 민감도', stepper(p0.padGain, 0.5, 6, 0.5, '트랙패드 민감도', (n) => save((p) => { p.padGain = n; }))),
    ].filter((x): x is HTMLElement => !!x);
  }

  let moreOpen = false;   // 두 번 열면 창 둘이 **같은 선택기**를 서로 뺏어간다(아래 ★ 이주) — 한 번에 하나만.
  function openMore(): void {
    if (moreOpen) return;
    moreOpen = true;
    const opener = document.activeElement as HTMLElement | null;
    const back = el('div', { class: 'v2me-back' });
    const panel = el('section', { class: 'v2me v2set', role: 'dialog', 'aria-modal': 'true', 'aria-label': '이 세션 설정' });
    let closed = false;
    //  [이 세션] 은 창을 열면 바로 보이는 칸이라, 창을 열 때마다 선택기가 머리줄을 떠난다. 그 동안 머리줄 묶음의
    //  **폭을 붙잡아 둔다** — 안 그러면 뒤에서 제목이 그 폭만큼 늘었다가, 닫을 때 다시 줄어드는 게 어두운 막 너머로 보인다.
    const runHost = el('div', { class: 'v2set-run' });
    const borrowRun = (): void => {
      if (runHost.contains(selModel)) return;
      const w = runTop.getBoundingClientRect().width;
      if (w > 0) runTop.style.minWidth = w + 'px';
      runHost.append(chipProv, selHarness, chipModel, selModel, chipEffort, selEffort);
      runInModal = true; paintRun();
    };
    const returnRun = (): void => {
      runTop.append(chipProv, selHarness, chipModel, selModel, chipEffort, selEffort);
      runTop.style.minWidth = '';
      if (runInModal) { runInModal = false; paintRun(); }
    };
    const close = (): void => {
      if (closed) return;
      closed = true; moreOpen = false; placeView = null;
      //  데려온 선택기를 **먼저** 제자리로(패널을 지우면 같이 사라진다).
      returnRun();
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      if (opener && document.contains(opener)) opener.focus();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (document.body.lastElementChild !== back) return;   // 안쪽에 또 창이 떠 있으면 그쪽이 먼저 먹는다
      e.stopPropagation(); close();
    };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (e: MouseEvent) => { if (e.target === back) close(); });

    const ic = (d: string[]): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2me-nav-ic', 'aria-hidden': 'true' },
      ...d.map((x) => sv('path', { d: x })));
    //  #5577(원준 2026-12-18, 장표 «세션 더보기 모달» 2안 채택) — 줄 하나 = 이름(왼쪽) + 값·단추(오른쪽) 한 줄.
    //   설명 줄은 누르면 무슨 일이 생기는지 이름만으로 모를 때만 둔다(보관 · 삭제 · 나가기). 덧말·비유·꺾쇠·줄표를 쓰지 않는다.
    //   점검표: 지식 ui-design-no-ai-tone-checklist.
    const row = (label: string, desc: string, act: string, onClick: () => void, danger?: boolean, value?: string): HTMLElement =>
      el('div', { class: 'v2set-row' + (danger ? ' danger' : '') },
        el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: label }), desc ? el('span', { class: 'm', text: desc }) : null),
        value != null ? el('span', { class: 'v2set-v', text: value, title: value }) : null,
        el('button', { class: 'btn btn-sm' + (danger ? ' v2set-danger' : ' btn-ghost'), type: 'button', text: act,
          onclick: () => { if (!danger) close(); onClick(); } }));
    //  값만 있는 줄(바꿀 수 없는 사실) — 꼬리표를 달지 않는다. act = 물어본 뒤에야 설 수 있는 단추.
    const info = (label: string, value: string, act?: HTMLElement): HTMLElement =>
      el('div', { class: 'v2set-row' },
        el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: label })),
        el('span', { class: 'v2set-v', text: value, title: value }), act);

    //  #6705 — 이 세션의 CPU와 메모리. 창을 열 때 한 번 묻고, 답이 온 뒤에 줄을 채운다. 못 물으면 줄을 걷는다(모르는 값을 보이지 않는다).
    const specRow = (): HTMLElement => {
      const value = el('span', { class: 'v2set-v', text: '확인 중' });
      const box = el('div', { class: 'v2set-row v2set-row-spec' }, el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: 'CPU와 메모리' })), value);
      const url = `/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/resources`;
      const paint = (r: SpecReport): void => {
        const { choices, current } = specChoices(r);
        if (r.enforced === false) { value.textContent = usageText(r) || '상한 없음'; return; }
        if (!choices.length) { box.remove(); return; }
        value.textContent = usageText(r);
        const below = [creditText(r), killedText(r, Date.now())].filter(Boolean);
        const sel = el('select', { class: 'v2set-sel', 'aria-label': 'CPU와 메모리 사양' }, ...choices.map((c) => el('option', { value: c.key }, c.label))) as HTMLSelectElement;
        sel.value = current;
        sel.addEventListener('change', async () => {
          const pick = choices.find((c) => c.key === sel.value);
          if (!pick || pick.key === current) return;
          sel.disabled = true;
          try {
            const next = await api(url, { method: 'POST', body: JSON.stringify(pick.need ? { action: 'resize', version: r.version, ...pick.need } : { action: 'release', version: r.version }) }) as SpecReport;
            const said = specOutcome(next); toast(said.text, !said.ok);
          } catch (e) { toast('사양을 바꾸지 못했습니다. ' + ((e as Error)?.message || ''), true); }
          //  화면의 값은 요청이 아니라 다시 물은 실제 값이다.
          void load();
        });
        box.querySelectorAll('select, .v2set-below').forEach((x) => x.remove());
        box.append(sel, ...below.map((text) => el('div', { class: 'v2set-below', text })));
      };
      const load = async (): Promise<void> => {
        try { const r = await api(url) as SpecReport; if (r.status === 'unavailable' || r.status === 'unsupported') box.remove(); else paint(r); }
        catch { box.remove(); }
      };
      void load();
      return box;
    };

    type Sub = { key: string; label: string; kids: (HTMLElement | null)[] };
    const secs: Array<{ key: string; label: string; icon: string[]; kids: (HTMLElement | null)[]; subs?: Sub[]; danger?: boolean }> = [];
    //  #6706 — 컴퓨터를 바꿀 수 있는 세션이면 «사용하는 컴퓨터» 줄에 [바꾸기] 가 선다. 물어봐야 아는 일이라 창이 떠 있는 동안 답에 맞춘다.
    const placeBtn = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: '바꾸기', onclick: () => { close(); void changePlace(); } }) as HTMLButtonElement;
    const paintPlaceBtn = (): void => { placeBtn.hidden = !canChangePlace(place); };
    placeView = paintPlaceBtn; paintPlaceBtn(); void askPlace();

    // ── 세션 정보 — 이 세션이 무엇인지 보고 바꾼다 ──
    const doors = opts.doors?.(target) ?? {};
    //  사용하는 AI 줄은 머리줄의 선택기를 데려온다(위 ★). 데려온 동안만 축 이름표 없이 그린다(paintRun · runInModal).
    secs.push({ key: 'sess', label: '세션 정보', icon: ['M4 5.5h16v13H4z', 'M4 9.5h16'], kids: [
      canRename() ? row('세션 이름', '', '바꾸기', () => startRename(), false, idLabel(titleText) ? '이름 없음' : titleText) : null,
      opts.onPickProject && (opts.canPickProject ? opts.canPickProject(target) : target.owned)
        ? row('프로젝트', '', target.projectId ? '바꾸기' : '연결', () => opts.onPickProject!(moreBtn), false,
            target.projectId ? (target.projectName || '이름 없는 프로젝트') : '없음')
        : null,
      //  #6761 — 폰 머리줄에는 [복제] 단추가 없다(50-mobile.css). 같은 입구를 여기 둔다.
      opts.onFork && phoneHeadMq.matches && opts.canFork?.(target) ? row('세션 복제', '', '복제', () => opts.onFork!(moreBtn)) : null,
      //  세션 카드(#3870) 상태에서는 머리줄이 좁아 [자료] 단추를 숨긴다(45-v2-side-swap.css). 같은 입구를 여기 둔다.
      opts.onOpenFiles && wrap.closest('.pn-body.cm') ? row(opts.filesLabel || '자료', '', '열기', () => opts.onOpenFiles!()) : null,
      doors.agent ? row('세션 담당', '', '열기', doors.agent) : null,
      el('div', { class: 'v2set-row v2set-row-run' }, el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: '사용하는 AI' })), runHost),
      //  이 세션이 도는 컴퓨터 — 이 사실을 말하는 유일한 자리다(머리줄엔 싣지 않는다 · #5577). 그래서 모든 세션에 선다.
      //   멤버 PC 세션은 그 컴퓨터 이름, 아니면 «중앙 컴퓨터»(web/v2/run-prefs.ts 의 실행 위치 이름 그대로).
      info('사용하는 컴퓨터', computerLabel(target.node, (target.raw?.node as { name?: string } | null | undefined)?.name), placeBtn),
      isBox() && target.owned && target.live && target.alive ? specRow() : null,
      //  #5579 — 세션 안의 AI(위탁)나 예약 작업이 연 세션에만 선다. 무엇을 맡겼는지는 서버가 주인에게만 싣는다(task-origin.ts).
      ((mk) => (mk ? el('div', { class: 'v2set-row' },
        el('div', { class: 'v2set-t' }, el('span', { class: 'n', text: '열린 까닭' }), el('span', { class: 'm', text: mk }))) : null))(
        machineOpenedWhy({ task: taskMarkOf(target.raw?.task), kind: target.raw?.kind })),
      row('질문 목록', '', '열기', () => openIndex()),
      doors.runs ? row('실행 이력', '', '열기', doors.runs) : null,
      //  원준 2026-12-18 — 링크 복사는 이 세션의 주소라 세션 정보에 둔다(종전엔 공유 탭).
      row('링크 복사', '', '복사', async () => {
        if (await copyText(location.href)) toast('링크를 복사했습니다.');   // 못 했으면 copyText 가 까닭을 알린다
      }),
    ] });

    // ── 화면 — 하위 분류 둘(터미널 · 글자와 색). 종전의 보기 · 화면 · 터미널 세 탭을 합쳤다(#5577). ──
    //  «환경 설정» 은 대화창이 터미널 모양(tui)일 때 «글자와 색» 과 같은 설정(같은 저장소)이라 그때는 세우지 않는다.
    //   tui 가 아니면 «글자와 색» 엔 대화창 글자 크기뿐이고, 터미널 설정은 «터미널 설정» 단추로 연다.
    const termKids: (HTMLElement | null)[] = [
      hasTerm() ? (mode === 'term'
        ? row('대화로 보기 (베타)', '', '대화로', () => { modeChosen = true; setMode('chat'); })
        : row('터미널로 보기', '', '터미널로', () => { modeChosen = true; setMode('term'); })) : null,
      //  손가락만 있는 기기에는 새 창이 없다(ctx-registry 와 같은 규칙).
      opts.openHref && (opts.solo || !touchOnly()) ? row(opts.solo ? '전체 화면으로 열기' : '새 창에서 열기', '', '열기',
        () => { window.open(hrefNow(opts.openHref!), '_blank', 'noopener'); }) : null,
      hasTerm() ? row('화면 복구', '', '복구', () => termAct('reconnect')) : null,
      //  폰은 터미널 쪽 창이 폰 전용 시트다(#4229 후속) — 입력 줄 같은 폰 전용 칸이 거기 있어 늘 세운다.
      hasTerm() && (phoneNow() || look !== 'tui') ? row('터미널 설정', '', '열기', () => termAct('settings')) : null,
      hasTerm() ? row(phoneNow() ? '폰에서 쓰는 법' : '사용법 안내', '', '보기', () => termAct('help')) : null,
    ];
    //  tui 대화창의 글자 크기는 웹 터미널 설정이 정한다 — 대화창만의 배율을 따로 두면 두 보기가 다시 갈라진다(#4707).
    const lookKids: (HTMLElement | null)[] = look === 'tui' ? termLookRows() : [
      row('글자 크기', '', '다음 크기', () => {
        fontStep = nextFontStep(fontStep);
        view.setFontStep(fontStep);
        toast(`글자 크기를 [${CHAT_FONT_LABELS[fontStep]}](으)로 바꿨습니다.`);
      }, false, CHAT_FONT_LABELS[fontStep] ?? '보통'),
    ];
    secs.push({ key: 'view', label: '화면', icon: ['M4 5.5h16v10H4z', 'M9 19.5h6', 'M12 15.5v4'], kids: [], subs: [
      { key: 'view-term', label: hasTerm() ? '터미널' : '창', kids: termKids },
      { key: 'view-look', label: '글자와 색', kids: lookKids },
    ] });

    // ── 사람 — 이 세션에 사람을 부르고(초대) 초대받은 사람은 나간다. 원준 2026-12-18 이름 «공유» → «사람». ──
    const sh = shareSessOf(target);
    secs.push({ key: 'ppl', label: '사람', icon: ['M12 12.2a4.1 4.1 0 1 0 0-8.2 4.1 4.1 0 0 0 0 8.2', 'M4.6 20.2a7.4 7.4 0 0 1 14.8 0'], kids: [
      sh ? row(sh.owned ? '공유' : '함께 보는 사람', '', sh.owned ? '초대' : '보기',
        () => { const s2 = shareSessOf(target); if (s2) openSharePopover(facesEl, s2); }) : null,
      //  #3870 — 초대받은 사람만 나간다(만든 사람에겐 이 줄이 없다 · 서버도 거절한다).
      opts.canLeave?.(target)
        ? row('이 세션에서 나가기', '내 목록에서 빠집니다. 다시 보려면 만든 사람이 다시 초대해야 합니다.', '나가기',
            () => { close(); void leaveInvitedSession({ id: target.id, label: target.label }); }, true)
        : null,
    ] });

    // ── 정리 — 지우는 동작은 맨 아래 따로 ──
    //  지난 세션의 앞으로 이름은 «보관된 세션»(원준 2026-12-18, #6550)이지만 화면 이름이 아직 «지난 세션»이라 그 이름을 쓴다.
    //   지난 세션 화면은 사이드바가 아니라 앱 찾기에서 연다(#5568).
    const tidy: (HTMLElement | null)[] = [
      opts.onArchive && target.owned && target.live && !target.raw?.restorable
        ? row('보관', '실행을 멈춥니다. 에이전트의 지난 세션에서 대화를 이어서 열 수 있습니다.', '보관', () => opts.onArchive!()) : null,
      //  도는 세션도 지운다 — 사이드바 우클릭과 같은 길(멈춘다는 것을 늘 묻고 stopLive 로 보낸다 · trashThis).
      target.owned ? row('휴지통으로', '이 세션을 휴지통으로 옮깁니다. 휴지통에서 되돌릴 수 있습니다.', '옮기기', () => void trashThis(), true) : null,
    ];
    if (tidy.some(Boolean)) secs.push({ key: 'tidy', label: '정리', icon: [ICONS.trash], kids: tidy, danger: true });

    // ── 셸 ──
    //  폰(#6920) — 탭은 공통 선택 탭(v2set-nav) 한 줄로 서고, 하위 분류는 탭 줄에 끼지 않고 본문 맨 위에 선다.
    //   종전엔 하위 분류가 탭 줄 가운데로 끼어들어 [화면] 을 누르면 머리가 세 줄로 깨졌다.
    const phone = phoneHeadMq.matches;
    const navEl = el('nav', { class: 'v2me-nav' + (phone ? ' v2set-nav' : ''), 'aria-label': '설정 항목' });
    const contEl = el('div', { class: 'v2me-cont' });
    const btns = new Map<string, HTMLElement>();
    const panes = new Map<string, HTMLElement>();
    const parentOf = new Map<string, string>();      // 하위 분류 key → 그 탭 key
    const subBoxes = new Map<string, HTMLElement>(); // 탭 key → 하위 분류 묶음
    const show = (k: string): void => {
      const top = parentOf.get(k) || k;
      btns.forEach((b, key) => {
        const on = key === k;
        //  폰은 두 줄이 따로 서므로 위 탭도 켜진 채 둔다. 컴퓨터의 세로 목록은 하위 분류를 보는 동안 그 탭을 굵게만 한다.
        const lit = on || (phone && key === top);
        b.classList.toggle('on', lit); b.setAttribute('aria-current', String(lit));
        b.classList.toggle('pa', !phone && key === top && key !== k);
      });
      subBoxes.forEach((box, key) => { box.hidden = key !== top; });
      panes.forEach((pn, key) => { pn.hidden = key !== k; });
      //  선택기는 [세션 정보] 를 볼 때만 데려온다 — 다른 칸을 보는 동안 머리줄이 비어 있으면 뒤가 허전하다.
      if (k === 'sess') borrowRun();
      else returnRun();
      contEl.scrollTop = 0;
    };
    const paneOf = (kids: (HTMLElement | null)[]): HTMLElement =>
      el('div', { class: 'v2me-pane v2set-pane', hidden: true }, ...kids.filter(Boolean) as HTMLElement[]);
    for (const sec of secs) {
      const subs = (sec.subs || []).filter((x) => x.kids.some(Boolean));
      if (sec.subs ? !subs.length : !sec.kids.some(Boolean)) continue;   // 줄이 하나도 없는 탭은 세우지 않는다
      const many = subs.length > 1;
      const first = many ? subs[0].key : sec.key;
      const b = el('button', { class: 'v2me-nav-b' + (sec.danger ? ' v2me-nav-out' : ''), type: 'button', onclick: () => show(first) },
        ic(sec.icon), el('span', { text: sec.label }), many ? el('i', { class: 'v2me-nav-chev', 'aria-hidden': 'true' }) : null);
      btns.set(sec.key, b);
      if (sec.danger && !phone) navEl.append(el('div', { class: 'v2me-nav-sp' }));
      navEl.append(b);
      if (many) {
        const box = el('div', { class: phone ? 'v2set-seg' : 'v2me-nav-subs', role: 'group', 'aria-label': sec.label + ' 하위 항목', hidden: true });
        if (phone) contEl.append(box);
        for (const sub of subs) {
          const sb = el('button', { class: 'v2me-nav-b v2me-nav-sub', type: 'button', onclick: () => show(sub.key) }, el('span', { text: sub.label }));
          btns.set(sub.key, sb);
          parentOf.set(sub.key, sec.key);
          box.append(sb);
          const pane = paneOf(sub.kids); panes.set(sub.key, pane); contEl.append(pane);
        }
        subBoxes.set(sec.key, box);
        if (!phone) navEl.append(box);
      } else {
        const pane = paneOf(subs.length ? subs[0].kids : sec.kids); panes.set(sec.key, pane); contEl.append(pane);
      }
    }
    //  머리: 제목 = 태스크 번호 + 세션 이름(머리줄과 같은 번호) · 아래 줄 = 프로젝트 이름.
    //   종전 아래 줄의 «#세션 id 앞 8글자» 는 뺐다 — 같은 사람의 세션은 앞부분이 모두 같아(box-<사람>-) 구별에 쓸 수 없었다.
    const nm = face().main;   // 머리줄·사이드바와 같은 이름(#3870)
    const no = Number(target.raw?.taskNo || 0);
    panel.append(
      el('header', { class: 'v2me-h' },
        el('div', { class: 'v2me-h-txt' },
          el('div', { class: 'v2me-h-name', text: (no > 0 && !matchMedia('(max-width: 640px)').matches ? '#' + no + ' ' : '') + nm }),
          target.projectName ? el('div', { class: 'v2me-h-sub sc-settings-sub', text: target.projectName }) : null),
        el('button', { class: 'v2me-x', type: 'button', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: close },
          sv('svg', { viewBox: '0 0 24 24', class: 'v2me-x-ic', 'aria-hidden': 'true' },
            sv('path', { d: 'M6 6l12 12' }), sv('path', { d: 'M18 6 6 18' })))),
      el('div', { class: 'v2me-body' }, navEl, contEl));
    back.append(panel);
    document.body.append(back);
    show(secs[0].key);
  }

  // ── 대화 파일 → 대화창 ────────────────────────────────────────────────────────────────
  //  evs — 이 턴에 그린 기록 줄(도구 결과 · 답 · 완료 알림 · 턴 끝 줄 · 중단 줄)을 그린 순서대로 적어 둔다.
  //   위 창을 붙일 때 화면 맨 위의 «이어짐» 턴은 지우고 이 목록으로 새 턴에 다시 그린다(loadOlder 의 고아 합치기).
  //   ⚠ 턴 안에 줄을 그리는 자리는 여기에 적어야 한다 — 안 적은 줄은 그다음 합칠 때 화면에서 사라진다(#5809: 한 턴이 창 셋 이상에 걸치면
  //    위로 올릴 때마다 그 턴의 아래쪽 내용이 지워져 머리 창의 내용만 남았다).
  interface Rec { t: ChatTurn; evs: any[] }
  const recs: Rec[] = [];                     // 화면 순서(위→아래)
  let cur: Rec | null = null;
  //  #4707 tui — 문맥 토큰 셈(쉬는 동안의 안내 `new task? /clear to save 550.8k tokens` 의 수). 앞에서부터 차례로 먹인다.
  let ctx = ctxNew();
  let src: Source | null = null;
  let loadedFrom = 0; let loadedTo = 0;
  // 노드(멤버 PC) 세션의 중앙 기록 좌표(#1744) — 행이 아는 대화 uuid(logId·claudeSessionId) 또는 서버 409 `node` 응답이 준 uuid(nodeHint).
  //  없으면 null(추측 금지). 노드 세션은 박스 대화 파일이 그 컴퓨터에 있어(409 node) 이 중앙 기록으로만 읽는다 — 박스 경로를 폴링하지 않는다.
  let nodeHint: { uuid: string; node: string } | null = null;
  const logSrc = (): Source | null => {
    const sid = String(target.logId || target.raw?.claudeSessionId || nodeHint?.uuid || '');
    if (!sid) return null;
    return { kind: 'log', sid, node: String(target.logNode ?? nodeHint?.node ?? target.node ?? '') };
  };
  const sameSrc = (a: Source | null, b: Source | null): boolean => !!a && !!b && a.kind === b.kind && (a.kind === 'box' ? a.id === (b as { id: string }).id : a.sid === (b as { sid: string }).sid && a.node === (b as { node: string }).node);
  // 맥락 압축 사슬 — Claude Code 는 압축 때 새 uuid 의 새 파일을 연다(서버 findPrevTranscript 주석). curUuid = 지금 자라는 파일,
  //  oldestUuid/oldestPrev = 화면 맨 위 창이 속한 파일과 그 이전 파일(있으면 [압축 전 대화 불러오기]).
  let curUuid: string | null = null; let oldestUuid: string | null = null; let oldestPrev: string | null = null;
  let curHarness: string | null = null;       // #6520 — 지금 그려 둔 기록을 쓴 AI(X-Harness)
  let carry = '';                             // 잘린 마지막 줄(다음 폴에서 이어 붙인다)
  // 낙관적으로 그린 내 말들 — 서버 아웃박스(#1753)와 짝. 파일에 그 글이 나타나면(에코) 그 턴을 재사용하고 목록에서 뺀다.
  //  obId 로 서버 큐 행과 연결 — 새로고침해도 큐(GET outbox)에서 되살아나 "다 날아감"이 없다. state = 말풍선 밑 상태 줄.
  interface Pending {
    text: string; t: ChatTurn; obId?: number; state: HTMLElement;
    /** #3689 — «이어서 열기» 줄은 한 번만 그린다(3초 폴링마다 새 버튼을 끼우면 누른 버튼의 진행 상태가 덮인다). */
    restoreMsg?: HTMLElement; restoreBtn?: HTMLButtonElement; restoring?: boolean;
    /** #3752 ④ — 서버가 «상태를 확인하지 못했다»(409)고 답한 뒤, 사람이 한 번 더 눌러 강제 복원을 고른 상태. */
    forceRestore?: boolean;
    /** #4819 — 서버 큐가 마지막으로 알려 준 그 행의 상태·사유. 같은 글의 말풍선이 여럿일 때 기록의 에코를 어디에 이을지 가른다. */
    status?: string; err?: string | null;
    /** #4850 — 기록에 그 말이 나타날 때까지 맨 아래에 붙들렸나(view.turn pinned). 에코 없는 말(슬래시 명령·셸)은 안 붙든다. */
    pinned?: boolean;
    /** #5835 — 아직 서버에 넣는 중인가(POST …/prompt 가 돌고 있다 · 세션을 되살리는 중이다). 이때 거두면 큐 행이 아직 없다. */
    posting?: boolean;
    /** #5835 — 사람이 거뒀다(Esc·멈춤). 넣는 중이던 길은 이 표식을 보고 넣지 않거나, 넣자마자 거둔다. */
    cancelled?: boolean;
    /** #5835 — 거두는 요청이 나가 있다(답을 기다리는 중). 그새 또 누른 Esc 가 같은 말을 두 번 거두려 들지 않게 한다. */
    cancelling?: boolean;
    /** #5835 — 서버 큐가 이 행을 내려놓았다(전달됨·보냄) — 더는 거둘 수 없다. 다시 보내기로 큐에 돌아오면 풀린다. */
    settled?: boolean;
  }
  const pending: Pending[] = [];
  //  #4819 — 기록이 이미 보여 준 말의 큐 행 id(낙관 말풍선이 기록에 이어졌거나, 그려 둔 기록에 행보다 뒤에 적힌 같은 말이 있다).
  //   서버가 아직 «쳤다» 쪽 상태(전달하는 중 · 미확인)로 줘도 다시 대기 말풍선으로 올리지 않는다 — 종전엔 기록에 이어진 말풍선이
  //   pending 에서 빠지고 나면 3초 폴링이 그 행을 «처음 보는 행» 으로 읽어 맨 아래에 같은 말을 또 그렸다(회수 뒤 다시 열 때도 같은 길).
  const echoedOb = new Set<number>();
  //  #4850 — 이미 그린 사람 말의 정체성(사람 말 줄 uuid · 끼워 넣기 줄 source_uuid — Claude Code 가 한 말을 가리키는 열쇠 하나).
  //   같은 열쇠가 다시 오면 그리지 않는다. 사람이 같은 글을 다시 보낸 것은 열쇠가 달라 두 번 선다(터미널도 두 번 보인다).
  const saidIds = new Set<string>();
  let outboxTimer: number | null = null;
  let firstPrompt: string | null = opts.firstPrompt && !isHiddenBrief(String(opts.firstPrompt)) ? String(opts.firstPrompt) : null;   // 홈 입력창의 첫 지시(한 번만 그린다 · 시험 세션의 첫 지시는 안 그린다)
  //  Emil 안 13 — 방금 만든 세션(opts.fresh)의 첫 지시를 기록 읽기 전에 미리 그린 말풍선. firstPrompt 는 그대로 두어(첫 읽기가 끝날 때까지
  //   «들어갔나»(deliveryPending) · 터미널 예열 판정이 종전대로 그 글을 본다) 첫 읽기의 갈래가 이 말풍선을 이어받는다.
  let firstDrawn: Pending | null = null;
  //  #1631 (원준 2026-09-15) — 리브 킥오프 세션은 서버가 첫 지시를 넣는다. 그 지시는 사람이 쓴 게 아니라 화면에 안 보이게 하고(사람 말풍선·발자취 모두), 답만 보인다.
  let kickoffOpened = false;
  let pollTimer: number | null = null;
  let poking = false;                         // 깨워 둔 폴이 아직 안 돌았나(pokePoll — 밀어내기 방지)
  let missing = 0;                            // 못 읽은 답(403 · 404)이 이어진 수 — slowOnMissing 이면 MISSING_GRACE 뒤로 느슨하게 묻는다
  let destroyed = false;
  let lastLineAt = 0;
  //  ★ #3699 — 서버가 «대화 파일이 자랐다» 를 밀어 주고 있나. 참일 때만 폴을 안전망 주기로 늦춘다.
  //   ⚠ 낙관적으로 켜지 않는다(기본 거짓): 못 미는 배포(노드 세션·못 읽는 하네스·중계 실패)에서 늦추면
  //    통보는 안 오는데 되묻지도 않아 대화가 그냥 30초씩 밀린다 — 자원을 아끼려다 화면을 망가뜨리는 교환이다.
  let watchLive = false;

  // 낙관 말풍선(원본) ↔ 트랜스크립트 에코(주입본) 매칭은 sameSaid(web/lib/outbox-echo — 정확일치만 믿지 않는 까닭·펴기 규칙은 그 머리말).
  // 장 제목·붙여넣기 가리기·답 뽑기의 정본은 session-trail.ts(sayParts·trailSay·trailMsg) — 라이브와 되감기가 같은 규칙을 쓴다.
  function userText(o: any): { text: string; results: any[] } {
    const c = o?.message?.content;
    if (typeof c === 'string') return { text: c, results: [] };
    if (!Array.isArray(c)) return { text: '', results: [] };
    return { text: c.filter((b: any) => b && b.type === 'text').map((b: any) => String(b.text ?? '')).join('\n'), results: c.filter((b: any) => b && b.type === 'tool_result') };
  }
  //  pinned — #4850 아직 기록에 안 들어간 대기 말풍선(맨 아래에 붙들림). 그 밖의 새 턴은 그 말풍선들 위에 선다 — recs 도 화면(view.turn)과 같은 순서로.
  const newRec = (text: string | null, ts?: string, at?: 'end' | 'start', pinned?: boolean): Rec => {
    const r = { t: view.turn(text, { ts, at, pinned }), evs: [] as any[] };
    if (at === 'start') recs.unshift(r);
    else {
      const i = pinned ? -1 : recs.findIndex((x) => pending.some((p) => p.pinned && p.t === x.t));
      if (i < 0) recs.push(r); else recs.splice(i, 0, r);
    }
    return r;
  };

  /** 한 줄을 (끝에) 반영한다. 되그리기·라이브 둘 다 이 함수 하나. */
  function applyLine(o: any): void {
    if (!o || typeof o !== 'object' || o.isSidechain) return;
    //  #4850 — 가장 늦은 줄 시각만 든다. 끼워 넣은 말의 시각은 «친 때» 라 앞선 줄보다 이르다 — 그대로 덮으면 «오래 조용함» 판정(도는 턴 마감)이 앞당겨진다.
    if (o.timestamp) { const ms = new Date(o.timestamp).getTime(); if (Number.isFinite(ms) && ms > lastLineAt) lastLineAt = ms; }
    if (look === 'tui') ctxFeed(ctx, o);
    //  #4707 — Claude Code 2.1.299 는 권한 모드를 사람 말 줄이 아니라 따로 `{"type":"permission-mode","permissionMode":"auto"}` 줄에 적는다
    //   (긴 턴 중간부터 읽은 창엔 사람 말 줄이 없어 모드를 영영 몰랐다 — 상태 줄의 `⏵⏵ auto mode on` 이 비었다, 실측).
    if (o.type === 'permission-mode') {
      if (o.permissionMode) { chip(chipMode, MODE_KO[String(o.permissionMode)] || String(o.permissionMode)); view.setPermissionMode(String(o.permissionMode)); }
      return;
    }
    //  #4707 tui — 도는 동안 도착한 «끝났다» 알림은 사람 말 줄이 아니라 끼워 넣기 줄(attachment · queued_command)로 적힌다.
    //   터미널은 그 자리(지금 턴 안)에 같은 한 줄을 그린다 — 셈(bgDone)도 여기서 지운다(안 지우면 `Waiting for …` 가 영영 남는다).
    if (o.type === 'attachment') {
      //  #4850 — 일하는 중에 친 사람 말도 이 꼴로만 적힌다. 터미널은 그 자리(도구 결과 다음 · 답 앞)에 첫 지시와 똑같은 `❯ 말` 로
      //   그린다(라이브·다시 열기 모두 — 2.1.301 실측) — 사람 말 줄과 같은 길로 보낸다(대기 말풍선 잇기 · 발자취 · 같은 말 한 번).
      const q = queuedSay(o);
      if (q) { applySay(o, q.text, q.id); return; }
      const n = look === 'tui' ? lineNotice(o) : null;
      if (n) {
        view.bgDone(n.taskId);
        if (!cur) cur = newRec(null, o.timestamp);
        cur.evs.push(o); view.notice(cur.t, n.segs, n.tone);
      }
      return;
    }
    if (o.type === 'user') {
      if (o.permissionMode) { chip(chipMode, MODE_KO[String(o.permissionMode)] || String(o.permissionMode)); view.setPermissionMode(String(o.permissionMode)); }
      const { text, results } = userText(o);
      const sm = SET_MODEL_RE.exec(text.replace(/\u001b\[[0-9;]*m/g, ''));   // ANSI 굵기를 걷어내고 본다
      if (sm && sm[1]) setModel(sm[1].trim());
      //  toolUseResult — 하네스가 결과와 함께 적은 구조화 값(Read 의 줄 수 · Edit 의 패치 · Task 의 도구 수…). tui 결과 줄이 그 수를 쓴다(#4707).
      //   permissionDecision — 자동 모드 판정기가 허락한 호출이면 tui 가 `⎿  Allowed by auto mode classifier` 를 단다(Claude Code 와 같다).
      if (results.length) { if (!cur) cur = newRec(null); cur.evs.push(o); view.event(cur.t, { type: 'user', message: { content: results }, toolUseResult: o.toolUseResult, permissionDecision: o.permissionDecision }); trailResults(results); }
      if (o.isMeta) return;
      applySay(o, text, sayIdOf(o));
      return;
    }
    if (o.type === 'assistant') {
      if (codexStatus && o.cwd && codexStatus.dataset.cwd !== o.cwd) { codexStatus.dataset.cwd = String(o.cwd); paintRun(); }
      if (o.message?.model && realModelId(String(o.message.model))) setModel(codexStatus ? String(o.message.model) : prettyModel(String(o.message.model)));
      if (o.effort) setObserved('effort', String(o.effort));
      if (!cur) cur = newRec(null);
      cur.t.work.querySelector('.sc-liv-boot')?.remove();   // #1631 킥오프 로딩 걷기 — 첫 답이 온다
      cur.evs.push(o); view.event(cur.t, o);
      if (codexStatus && o.message?.content?.[0]?.type === 'tool_activity' && o.message.content[0].name === 'agent_completed') return;
      running = true;
      if (trail) trailMsg(trail, o, 'end');
      return;
    }
    if (o.type === 'system') {
      // 턴의 끝 — turn_duration(소요 시간)·stop_hook_summary(Stop 훅 요약) 둘 다 턴이 끝난 뒤에만 찍힌다(둘 중 하나만 있어도 마감).
      if (o.subtype === 'turn_duration' || o.subtype === 'stop_hook_summary') { if (cur) { cur.evs.push(o); view.settle(cur.t, turnEndOf(o)); } running = false; idleFrom(o); }
      // 공통 ChatLine(#1746) — 중단(사용자가 끊음)·맥락 압축(어댑터가 system 줄로 올린다. claude 는 위의 사용자 줄 표식으로도 온다).
      else if (o.subtype === 'interrupted') { if (cur) { cur.evs.push(o); view.settle(cur.t, { interrupted: true }); } running = false; idleFrom(o); }
      else if (o.subtype === 'compact') { view.divider('대화 요약. 이전 대화를 요약해 계속합니다', typeof o.text === 'string' ? o.text : undefined, 'end', 'compact'); cur = newRec(null); running = true; }
      // ★ 하네스가 올린 오류 — **반드시 보이게** 하고 턴을 마감한다. 삼키면 화면이 «작업 중» 에 갇힌다
      //  (실측 2026-08-27: codex 401 이 그렇게 «10초 생각중 → 죽은 세션» 으로 보였다).
      else if (o.subtype === 'error') { view.divider('오류', typeof o.text === 'string' ? o.text : undefined, 'end', 'error'); if (cur) view.settle(cur.t, {}); running = false; }
      return;
    }
  }
  /**
   * 사람 말 한 마디를 반영한다 — 사람 말 줄(type:user)의 글과, 일하는 중에 친 말의 끼워 넣기 줄(#4850)이 이 한 길로 온다.
   *  id = 그 말의 정체성(사람 말 줄 uuid · 끼워 넣기 줄 source_uuid). 이미 그린 열쇠면 다시 그리지 않는다.
   */
  function applySay(o: any, text: string, id: string): void {
    if (!text.trim()) return;
    //  중단 줄도 그 턴의 evs 에 적는다(Rec 머리말) — 도구 결과가 함께 든 줄은 applyLine 이 이미 적었다(두 번 적으면 합칠 때 결과가 두 번 선다).
    if (INTERRUPT_RE.test(text)) { if (cur) { if (o?.type === 'user' && cur.evs[cur.evs.length - 1] !== o) cur.evs.push(o); view.settle(cur.t, { interrupted: true }); } running = false; idleFrom(o); return; }
    if (CONTINUED_RE.test(text)) { view.divider('대화 요약. 이전 대화를 요약해 계속합니다', text, 'end', 'compact'); cur = newRec(null); running = true; return; }
    //  #4707 tui — 보조 에이전트·백그라운드 작업의 «끝났다» 알림. 사람 말은 아니지만 터미널은 한 줄로 보인다:
    //   `● Agent "기록: …" finished · 1m 1s`(2.1.299 실측). 그 알림이 새 턴을 연다 — 뒤따르는 답이 그 아래에 선다(터미널과 같은 순서).
    if (look === 'tui') {
      const tn = parseTaskNotification(text);
      if (tn) {
        view.bgDone(tn.taskId);
        cur = newRec(null, o.timestamp); running = true;
        cur.t.root.dataset.notice = '1';
        view.notice(cur.t, taskNoticeSegs(tn), /^(failed|killed|error)/i.test(tn.status) ? 'err' : 'ok');
        return;
      }
    }
    if (INJECTED_RE.test(text)) return;                       // 슬래시 명령·리마인더 — 사람 말이 아니다
    //  #4850 — 같은 말(같은 열쇠)은 한 번만. 겹쳐 읽은 창이나 한 말이 두 꼴로 적힌 기록이 같은 말을 두 번 세우지 않게 한다.
    if (id) { if (saidIds.has(id)) return; saidIds.add(id); }
    //  #6174 — 라이블리가 넣은 확인 글. 사람 말풍선이 아니라 구분선으로 세우고(글은 펴서 본다), 답은 그 아래 말풍선 없는 턴에 선다.
    if (AUTO_CHECK_RE.test(text)) { view.divider(AUTO_CHECK_LABEL, text, 'end'); cur = newRec(null, o.timestamp); running = true; return; }
    //  #4632 앱빌더 시험 세션의 첫 지시 — 말풍선 · 발자취 없이 턴만 연다(AI 의 첫 답이 그 아래에 선다).
    if (isHiddenBrief(text)) { cur = newRec(null, o.timestamp); running = true; return; }
    //  #1631 — 킥오프 세션의 **첫 지시**(서버가 넣은 것)는 사람 말풍선으로도 발자취로도 그리지 않는다. 그 위엔 «살펴보는 중» 을 띄우고,
    //   답(assistant)이 오면 assistant 분기가 로딩을 걷고 그 자리에 이어진다. 이후 사람이 직접 친 말은 kickoffOpened 로 통과한다.
    if (livKickoff() && !kickoffOpened) {
      kickoffOpened = true;
      cur = newRec(null, o.timestamp); running = true; view.running(cur.t);
      cur.t.work.append(el('div', { class: 'sc-liv-boot', role: 'status', 'aria-live': 'polite' },
        spin12(16, 'sc-liv-boot-spin'),   // 고리 → 12막대 한 벌(Emil 안 15)
        el('span', { text: '리브가 워크스페이스를 맞추고 있습니다. 답하신 내용과 올려 주신 자료를 읽고 있습니다.' })));
      return;
    }

    // 타임라인(우패널)의 장(章) 머리 — 이 지시 아래로 그동안의 일이 묶인다(#1719 C안).
    //  ★ 고장이었던 자리(#1819 원준 2026-08-21 신고 "질문을 훨씬 많이 했는데 2개만 보인다"):
    //   이 줄이 **아래 pending 매칭보다 뒤에** 있었다. 웹 입력칸으로 보낸 지시는 낙관 말풍선과 이어지며
    //   그 자리에서 return 하므로 **타임라인에 영영 안 들어왔다.** 답(assistant)은 pending 과 무관하게 들어오니
    //   결과는 두 겹으로 나빴다 — ① 내가 시킨 것이 사라지고 ② 주인 없는 답들이 '질문 없는 장' 하나로 뭉쳐,
    //   열 턴이 한 줄로 보였다. 그래서 **어느 경로로 오든 먼저 넣는다**(같은 열쇠는 add 가 알아서 합친다).
    //  #4850 — 끼워 넣은 말의 장은 정렬 시각을 앞선 줄들의 가장 늦은 시각과 견준다(그 줄의 시각은 «친 때» — 발자취가 시간순으로 다시 세울 때
    //   앞 턴의 일이 이 장으로 넘어오지 않게 · 얇은 판 되감기 replayTrail 과 같은 규칙).
    if (trail) trailSay(trail, o.type === 'attachment' ? { ...o, timestamp: sayOrderTs(o.timestamp, lastLineAt) } : o, text, 'end');

    // 내가 보낸(또는 큐에 있던) 말이 파일에 나타났다 → 낙관적으로 그린 그 턴을 그대로 쓴다(두 번 그리지 않는다)
    //  #4819 — 같은 글의 말풍선이 여럿이면 «쳤을 수 있는» 쪽(상태 모름 · 전달하는 중 · 미확인)에 먼저 잇는다. 치지도 않은 실패(not-ready 등)·
    //   대기 중(queued) 말풍선에 이으면 그 실패가 가려지고 진짜 짝은 상태 없는 고아로 남는다(격리 리뷰 재현 — 같은 글 두 행).
    //  #4850 — 일하는 중에 보낸 말은 끼워 넣기 줄로 나타난다 — 같은 규칙으로 잇는다. 이은 말풍선은 맨 아래 붙듦을 놓고 **이 자리**(지금까지
    //   쌓인 것의 맨 끝 — 하던 일의 출력 다음)에 선다. 그 뒤의 출력이 그 아래로 온다 — 다시 열었을 때·터미널과 같은 순서다.
    const typedMaybe = (pd: Pending): boolean => !pd.status || pd.status === 'sending' || unconfirmedRow({ status: pd.status, last_error: pd.err });
    //  #4850 — 도는 턴 한가운데 끼워 넣은 말이면 도는 표시(스피너)를 지금 그 말의 턴으로 넘긴다. 읽기가 끝난 뒤에 넘기면(poll) 같은 읽기에서
    //   턴이 끝났을 때(턴 끝 줄이 새 턴을 마감) 앞 턴의 표시가 영영 남는다 — 터미널도 끼워 넣은 말 아래에서 계속 돈다.
    const prev = cur;
    const passSpinner = (next: Rec): void => { if (running && prev && prev !== next && prev.t.live) view.running(next.t); };
    let pi = pending.findIndex((pd) => typedMaybe(pd) && sameSaid(pd.text, text));
    if (pi < 0) pi = pending.findIndex((pd) => sameSaid(pd.text, text));
    if (pi >= 0) {
      const pd = pending[pi]; dropPending(pd);
      if (pd.obId) echoedOb.add(pd.obId);                      // #4819 — 기록에 나타난 행 — 큐가 «쳤다» 쪽 상태면 다시 올리지 않는다(syncOutbox)
      pd.state.remove();                                       // '전달 대기' 줄은 물러난다 — 기록에 적힌 것이 곧 전달이다
      view.setNote('');                                        // '여는 중·아직 안 나타남' 안내도 그 순간 물러난다
      const rec = recs.find((r) => r.t === pd.t);
      if (rec) { passSpinner(rec); cur = rec; rec.t.ts = o.timestamp; running = true; return; }
    }
    const rec = newRec(text, o.timestamp);
    passSpinner(rec);
    cur = rec; running = true;
  }
  /**
   * #4707 tui — 턴이 끝났다(끊김 포함): 그 시각과 지금까지의 문맥 토큰을 화면에 알린다 — 75분 쉬면 `new task? /clear …` 가 선다.
   *  끝난 세션엔 세우지 않는다 — 그 안내는 살아 있는 Claude Code 가 그리는 것이고, 끝난 세션엔 /clear 를 칠 자리가 없다.
   */
  function idleFrom(o: { timestamp?: unknown }): void {
    if (look !== 'tui') return;
    const at = Date.parse(String(o?.timestamp ?? ''));
    view.idle(Number.isFinite(at) && !dead() ? { at, tokens: ctxTokens(ctx) } : null);
  }
  // 발자취(우패널) — 이 세션이 읽고 쓴 것. tool_use → 항목, tool_result → 그 항목의 본문. 대화창과 같은 줄에서 함께 뽑는다.
  const trail = opts.trail || null;
  const trailOut = (b: any): string => typeof b.content === 'string' ? b.content
    : Array.isArray(b.content) ? b.content.map((c: any) => (c && c.type === 'text' ? String(c.text ?? '') : '')).join('\n') : '';
  function trailResults(results: any[]): void {
    if (!trail) return;
    for (const b of results) if (b?.tool_use_id) trail.result(String(b.tool_use_id), trailOut(b), !!b.is_error);
  }

  // ── 아웃박스(#1753) — 전달 대기·실패의 화면 짝 ─────────────────────────────────────────
  /**
   * 낙관 턴 + 말풍선 밑 상태 줄 한 벌. 서버 큐 행(obId)과 연결되면 새로고침에도 큐에서 되살아난다.
   *  #4850 — 말풍선은 기록에 그 말이 나타날 때까지 맨 아래에 붙들린다(pinned). 하네스가 다른 턴을 도는 중이면(일하는 중에 보냄) 그 턴이
   *   계속 «지금 턴» 이다 — Claude Code 는 이 말을 그 턴의 다음 틈(도구 결과 다음 · 턴 끝)에 끼워 넣으므로, 그때까지의 출력은 이 말 **위**에
   *   쌓여야 다시 열었을 때·터미널과 같은 순서다. 종전엔 보내는 순간 이 말풍선이 지금 턴이 되어 하던 일의 출력이 내 말 아래에 붙었고,
   *   다시 열면 그 출력이 말 위로 옮겨 가 있었다. 쉬는 중이면 이 말이 곧 새 턴이다 — 종전처럼 지금 턴으로 삼고 도는 표시를 단다.
   */
  function addPending(text: string, obId?: number): Pending {
    const behind = running && !!cur;            // 도는 턴이 있다 — 이 말은 그 턴의 다음 틈을 기다린다
    //  기록에 사람 말로 나타날 말만 붙든다 — 슬래시 명령·셸은 끝내 안 나타나(에코 없음) 붙들면 맨 아래에 영영 남아 그 뒤의 구분선·답보다
    //   아래로 밀린다(`/compact` 가 압축 구분선 밑에 서는 꼴). 그런 말은 종전처럼 보낸 자리에 둔다.
    const pinned = echoable(text);
    const rec = newRec(text, new Date().toISOString(), 'end', pinned);
    const state = el('div', { class: 'dt-qstate' });
    rec.t.ask?.append(state);
    const pd: Pending = { text, t: rec.t, obId, state, pinned };
    pending.push(pd);
    if (!behind) { cur = rec; running = true; view.running(rec.t); }
    view.busy(true);
    watchOutbox();
    return pd;
  }
  /** 대기 목록에서 뺀다 — 맨 아래 붙듦도 놓는다(#4850). 놓인 턴은 아직 붙들린 말풍선들 바로 위로 가고, recs 도 화면과 같은 순서로 옮긴다. */
  function dropPending(pd: Pending): void {
    const i = pending.indexOf(pd);
    if (i < 0) return;
    pending.splice(i, 1);
    if (!pd.pinned) return;
    view.unpin(pd.t);
    const ri = recs.findIndex((r) => r.t === pd.t);
    const fi = recs.findIndex((r) => pending.some((p) => p.pinned && p.t === r.t));
    if (ri >= 0 && fi >= 0 && fi < ri) { const [r] = recs.splice(ri, 1); recs.splice(fi, 0, r); }
  }
  /** #4850 — 이 말풍선이 도는 다른 턴 뒤에서 기다리는 중인가(일하는 중에 보냈고 아직 기록에 안 들어갔다). 기록에 나타날 말(붙든 것)만 —
   *  슬래시 명령·셸은 끝내 안 나타나 대기 목록에 남으므로, 나중에 아무 턴이나 돌 때 옛 `/compact` 밑에 «다음 틈» 이 켜지던 것을 막는다. */
  const waitingBehind = (pd: Pending): boolean => !!pd.pinned && running && !!cur && cur.t !== pd.t && pending.includes(pd);
  //  #4850 — 하네스에 넣었는데 하던 일이 아직 돈다(Claude Code 가 대기 줄에 세워 둔 상태 — 다음 도구 결과 다음이나 턴 끝에 들어간다). 서버 큐 상태가 아니라 화면의 판단이라 QSTATE_TEXT 밖에 둔다.
  const BEHIND_TEXT = '전달했습니다. AI가 하던 작업 중간에 읽습니다';
  const QSTATE_TEXT: Record<string, string> = {
    queued: '전달 대기 중입니다. AI 입력창이 열리면 전달됩니다',
    sending: '전달하는 중…',
  };
  /** #3689 — 이만큼 **연속으로** 못 닿고 있으면 «복원이 필요할 수 있어요 — 이어서 열기» 를 낸다. 노드 재기동·허브 재접속 창(초~1분)은 지나고,
   *  사람이 «응답이 없다» 로 겪기 시작하는 자리. 서버 큐는 그대로 24시간(UNREACHABLE_TTL) 들고 있는다 — 여기서 주는 건 선택지다. */
  const UNREACHABLE_SUGGEST_MS = 3 * 60_000;
  function paintQState(pd: Pending, row: { status: string; last_error: string | null; created_at: string; stalled_since?: string | null } | null): void {
    //  큐에서 사라짐(delivered/sent) — 에코가 곧 마감한다. 하던 턴 뒤에서 기다리는 말이면 그 사실을 말한다(#4850 — 빈 줄이면 안 간 것처럼 보인다).
    if (!row) { pd.state.textContent = waitingBehind(pd) ? BEHIND_TEXT : ''; return; }
    if (row.status === 'failed') {
      const why = row.last_error === 'not-ready' ? '입력창이 열리지 않았습니다(로그인이나 오류 화면)'
        : row.last_error === 'session-gone' ? '세션이 그사이 닫혔습니다'
        // #2154 ② — 큐가 오래 들고 있다가 끝낸 두 경우. 어느 쪽도 '입력창' 이야기가 아니다.
        : row.last_error === 'unreachable' ? '세션이 있는 컴퓨터에 연결하지 못했습니다'
        : row.last_error === 'session-gone-restorable' ? '세션이 닫힌 지 오래됐습니다. 세션을 열면 다시 보낼 수 있습니다'
        : (row.last_error || '알 수 없는 이유');
      const retry = el('button', { class: 'btn-text dt-qact', type: 'button', text: '다시 보내기', onclick: () => { void outboxAct(pd, 'retry'); } });
      const drop = el('button', { class: 'btn-text dt-qact', type: 'button', text: '지우기', onclick: () => { void outboxAct(pd, 'discard'); } });
      pd.state.replaceChildren(el('span', { class: 'dt-qfail', text: `전달하지 못했습니다. ${why} ` }), retry, drop);
      if (pd.t === cur?.t) { running = false; view.settle(pd.t); view.busy(false); }
      return;
    }
    // 보냈는데 **기록에서 확인되지 않음**(sent·echo-unconfirmed) — 안 들어갔을 수 있다(antigravity 인증 거부 실측:
    //  거부돼 사라졌는데 화면은 '보낸 걸로' 떠 영영 답을 못 받았다). 사실대로 말하고 재시도·지우기를 준다.
    if (row.status === 'sent') {
      const retry = el('button', { class: 'btn-text dt-qact', type: 'button', text: '다시 보내기', onclick: () => { void outboxAct(pd, 'retry'); } });
      const drop = el('button', { class: 'btn-text dt-qact', type: 'button', text: '지우기', onclick: () => { void outboxAct(pd, 'discard'); } });
      pd.state.replaceChildren(el('span', { class: 'dt-qfail', text: '보냈지만 세션 기록에서 확인되지 않았습니다. 전달되지 않았을 수 있습니다 ' }), retry, drop);
      if (pd.t === cur?.t) { running = false; view.settle(pd.t); view.busy(false); }
      return;
    }
    if (row.status === 'queued' && moving()) { pd.state.textContent = movingSaid(place); return; }
    if (row.status === 'queued' && serverKeeps()) { pd.state.textContent = '전달 대기 중입니다. 다른 컴퓨터에서 이어 가거나 그 컴퓨터가 다시 연결되면 전달합니다'; return; }
    // 대기 중인데 **입력창이 문제가 아닌** 두 경우(#2154 ②) — 사실대로 말한다. 종전 문구('입력창이 뜨면 들어갑니다')는
    //  닿지도 못하는 상태에서 사람을 엉뚱한 곳(터미널 로그인)으로 보낸다.
    if (row.status === 'queued' && row.last_error === 'unreachable') {
      //  #3689 — 오래 못 닿고 있다: 서버는 이 세션이 desired-state 에 있고 tmux 확답을 못 받는 상태임을 안다(stalled_since).
      //   «닿는 대로 들어갑니다» 를 24시간 들고 있지 않고, 사람에게 «이어서 열기» 를 준다. 확답 규율(#835)은 그대로 —
      //   서버가 «아직 살아 있다(모름)» 고 답하면(already) 그 말을 그대로 전한다(복원됐다고 꾸미지 않는다).
      const since = Date.parse(row.stalled_since || row.created_at);
      const stalledMs = Number.isFinite(since) ? Date.now() - since : 0;
      if (stalledMs >= UNREACHABLE_SUGGEST_MS) {
        const mins = Math.max(1, Math.floor(stalledMs / 60_000));
        const msg = `전달 대기 중입니다. 세션이 있는 컴퓨터에 ${mins}분째 연결되지 않습니다. 이 세션을 복원해야 할 수 있습니다. `;
        //  ★ 버튼은 **한 번만** 만든다 — 이 함수는 3초 폴링마다 불린다. 매번 새 버튼을 끼우면 사람이 누른 버튼(여는 중…·disabled)이
        //   다음 폴링에 멀쩡한 새 버튼으로 덮여 두 번 눌리고 /restore 가 두 번 나간다(diff-reviewer 지적). 글자(분)만 갱신한다.
        //   다른 상태로 넘어가 이 줄이 지워지면(isConnected=false) 다음에 다시 만든다.
        if (pd.restoreMsg && pd.restoreBtn && pd.restoreBtn.isConnected) { pd.restoreMsg.textContent = msg; return; }
        const msgEl = el('span', { text: msg });
        const btn = el('button', { class: 'btn-text dt-qact', type: 'button', text: '이어서 열기', onclick: () => { void restoreUnreachable(pd); } }) as HTMLButtonElement;
        pd.restoreMsg = msgEl; pd.restoreBtn = btn;
        pd.state.replaceChildren(msgEl, btn);
        return;
      }
      pd.state.textContent = '전달 대기 중입니다. 세션이 있는 컴퓨터에 지금 연결되지 않습니다. 연결되면 바로 전달합니다';
      return;
    }
    if (row.status === 'queued' && row.last_error === 'session-gone-restorable') {
      pd.state.textContent = '전달 대기 중입니다. 세션이 닫혀 있습니다. 세션을 열면 전달됩니다';
      return;
    }
    // 오래 못 들어가고 있다(로그인·대화상자 의심) — 글자만 두지 않는다: 눌러서 그 화면(터미널)을 바로 연다(막다른 안내 금지).
    //  터미널은 이 페이지 아래 분할로 열리므로 '웹 안에서' 로그인까지 끝낼 수 있다.
    const stuck = row.status === 'queued' && row.last_error === 'not-ready' && Date.now() - Date.parse(row.created_at) > 60_000;
    if (stuck) {
      pd.state.replaceChildren(
        el('span', { text: '전달 대기 중입니다. 입력창이 아직 열리지 않았습니다. 로그인이 필요할 수 있습니다. ' }),
        ...(hasTerm() ? [el('button', { class: 'btn-text dt-qact', type: 'button', text: '터미널 열기', onclick: openTermChosen })] : []));
      maybeAutoOpenTerminal();
      return;
    }
    pd.state.textContent = QSTATE_TEXT[row.status] || '';
  }
  // 세션이 멈춰 있고 **보여줄 대화도 없으면** 터미널 분할을 한 번 자동으로 연다 — 로그인 화면은 터미널에만 있는데,
  //  빈 채팅만 두면 사람이 볼 수 있는 게 없다(실측 신고). 대화가 이미 있으면 자동으로 열지 않는다(읽던 화면을 뺏지 않는다).
  let autoTermOpened = false;
  function maybeAutoOpenTerminal(): void {
    if (autoTermOpened || destroyed || !hasTerm() || termGoneN > 0) return;   // #3847 — 박스가 없다고 들은 화면은 자동으로 안 연다
    if (mode === 'term') { autoTermOpened = true; return; }        // 이미 터미널이 떠 있다 — 로그인 화면이 보인다
    if (curUuid || recs.some((r) => r.evs.length)) return;        // 대화가 보이고 있다 — 알림 줄이면 충분
    autoTermOpened = true;
    openTermChosen();   // 로그인 화면을 보라고 연 것이다 — 목록 갱신이 대화창으로 되돌리면 그 화면을 다시 잃는다
    view.setNote('세션에 글을 전달할 수 없어 터미널을 열었습니다. 로그인처럼 필요한 단계를 여기서 끝내면 대기 중인 지시를 전달합니다.');
  }
  /** #3689 — 오래 못 닿는 세션을 사람이 되살린다. 복원은 지금 서빙 노드에 다시 앉힌다(routes.ts) — #4694 이후 대개 **같은 id** 라
   *  대기 중인 지시(큐)가 그 id 에 그대로 있다. 새 id 로 열리는 경우(강제 복원 등)는 서버가 큐를 그 세션으로 승계한다. */
  async function restoreUnreachable(pd: Pending): Promise<void> {
    const btn = pd.restoreBtn;
    if (!btn || pd.restoring) return;                 // 진행 중이면 두 번 나가지 않는다(버튼 재생성과 무관한 두 번째 가드)
    pd.restoring = true;
    const orig = btn.textContent;
    //  #3752 ④ — 다음 문구. 강제로 고른 상태면 그 자리를 유지한다(finally 가 여기로 되돌린다).
    let restoreTo = orig;
    btn.disabled = true; btn.textContent = '여는 중…';
    try {
      //  #3752 ④ — 기본은 종전 그대로 확답만 믿는다. force 는 **사람이 한 번 더 누른 뒤**에만 붙는다(아래 409 갈래).
      const q = pd.forceRestore ? '?force=1' : '';
      const r: any = await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/restore${q}`, { method: 'POST', body: '{}' });
      if (r?.session) rememberCreated(r.session);
      const next = String(r?.session?.id || r?.movedTo || '');
      //  ★ #6165 — 같은 대화를 잇는 세션이 떴으면(같은 id 든 새 id 든) 이 화면이 그 자리에서 이어 간다 — 종전엔 알림과 함께 탭을 다시 그렸다.
      //   대기 중이던 지시(이 말풍선)는 그대로 «전달 대기» 로 남고, 서버가 그 큐를 새 세션으로 넘겼으면 아래 syncOutbox 가 그 행에 잇는다.
      //   이어받지 못하는 판(새 대화로 열림 · 이미 다른 데서 이어짐 · 세션 id 에 묶인 층 · 겉을 못 맞춤)은 아래 종전 길로 간다.
      if (r?.session && next && (r?.resumed === undefined || r?.resumed === 'precise') && !r?.movedTo
        && (next === target.id ? inPlaceOk() : adoptableHere() && adoptRevivedId(next, r.session))) {
        pd.restoreMsg = undefined; pd.restoreBtn = undefined; pd.forceRestore = false;
        reviveInPlace(pd);
        if (!src) src = remoteNode() ? logSrc() : { kind: 'box', id: target.id };
        if (src) schedule();
        void syncOutbox();
        return;
      }
      if (next && next !== target.id) {
        //  #3870 — 서버가 «이어받을 대화가 그 기계에 없어 새 대화로 열었다»(resumed:'fresh') 고 말할 수 있다.
        //   그때 «이어받기 세션» 이라고 하면 사람은 옛 대화가 붙어 있는 줄 알고 그 위에서 말을 잇는다.
        toast(r?.resumed === 'fresh'
          ? '그 컴퓨터에 이전 대화 기록이 없어 새 대화로 열었습니다. 대기 중이던 지시는 그 세션에 전달합니다.'
          : '대화를 이어받은 세션을 열었습니다. 대기 중이던 지시는 그 세션에 전달합니다.');
        if (opts.onResumed) opts.onResumed(next); else location.hash = '#/s/' + encodeURIComponent(next);
        return;
      }
      //  #4694 — **같은 id 로 다시 띄웠다**(새 세션이 아니라 이 세션 그대로). 종전 판정(`next !== target.id`)은 이걸 실패로 읽어
      //   «지금은 복원할 수 있는 상태가 아니에요» 를 띄웠다 — 실제로는 세션이 떠 있는데. 대기 중이던 지시는 이 id 의 큐에 그대로 있다.
      if (r?.session && next === target.id) {
        toast(r?.resumed === 'fresh'
          ? '이전 대화 기록이 없어 새 대화로 열었습니다. 대기 중이던 지시를 곧 전달합니다.'
          : '세션을 다시 열었습니다. 대기 중이던 지시를 곧 전달합니다.');
        if (opts.onResumed) opts.onResumed(next);   // 셸이 이 탭을 살아 있는 세션으로 다시 그린다(주소는 그대로라 hashchange 가 없다)
        return;
      }
      //  already — 서버가 이 세션을 «아직 살아 있다(못 닿을 뿐)» 로 본다. 못 닿는 것과 끝난 것은 다르다 — 사실대로 말한다.
      toast(r?.already ? '서버에는 이 세션이 아직 실행 중으로 나옵니다. 연결만 안 되는 것일 수 있으니 잠시 뒤 다시 눌러 주세요.' : '지금은 복원할 수 있는 상태가 아닙니다.');
    } catch (e: any) {
      //  #3752 ④ — 409 = «그 컨테이너의 상태를 확인하지 못했다». 종전 서버는 이 경우를 «살아 있다»(already)로 접었고,
      //   그래서 이 버튼이 «잠시 뒤 다시 눌러 주세요» 만 반복했다 — 샌드박스가 무응답이면 사람이 개입하기 전엔
      //   스스로 돌아오지 않으므로 그 «잠시 뒤» 는 영영 오지 않는다(실측 #3688).
      //   이제 서버가 사실대로 409 를 주니, **사람에게 고르게 한다**: 한 번 더 누르면 강제로 되살린다.
      //   ⚠ 두 번 누르게 하는 것이 곧 확인이다 — 옛 세션이 실은 살아 있을 수도 있음을 알고 새로 여는 선택이라
      //    자동으로 대신 골라 주지 않는다.
      //  ⚠ #3870 — 판정을 `status === 409` 에서 **서버가 실은 canForce** 로 좁혔다. 같은 라우트의 409 중
      //   노드 오프라인·노드 무응답·노드 직접생성(좌표 없음)은 force 로 풀리지 않는다 — 종전 검사는 그 셋에도
      //   버튼을 내밀어, 한 번 더 눌러도 같은 거절이 돌아오는 헛 선택지를 만들었다.
      if (waitForPlace(e)) return;   // #6706 — 이 말은 큐에 그대로 있다. 바꾼 자리에 들어간다
      if (canForceRestore(e) && !pd.forceRestore) {
        pd.forceRestore = true;
        restoreTo = RESTORE_FORCE_LABEL;
        toast('이 세션이 있는 곳의 상태를 확인할 수 없습니다. 한 번 더 누르면 대화를 이어받아 새 세션으로 엽니다.');
      } else {
        toast('세션을 열지 못했습니다. ' + (e?.message || ''));
      }
    } finally {
      pd.restoring = false;
      btn.disabled = false; btn.textContent = restoreTo;
    }
  }
  async function outboxAct(pd: Pending, act: 'retry' | 'discard'): Promise<void> {
    if (!pd.obId) return;
    try {
      await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/outbox/${pd.obId}/${act}`, { method: 'POST', body: '{}' });
      if (act === 'discard') {
        dropPending(pd);
        pd.t.root.remove(); const ri = recs.findIndex((r) => r.t === pd.t); if (ri >= 0) recs.splice(ri, 1);
        if (cur?.t === pd.t) cur = null;                         // 지운 턴에 다음 줄이 붙지 않게 — 다음 답은 새 턴을 연다
      } else { pd.state.textContent = QSTATE_TEXT.queued; if (!waitingBehind(pd)) view.running(pd.t); }   // #4850 — 도는 턴 뒤에서 기다리면 그 턴의 표시는 그대로
      void syncOutbox();
    } catch (e: any) { toast('보낸 글을 처리하지 못했습니다. ' + (e?.message || '')); }
  }
  /** 서버 큐와 화면을 맞춘다 — 몰랐던 행(다른 탭·홈 첫 지시)은 턴으로 올리고, 아는 행은 상태 줄만 갱신. */
  async function syncOutbox(): Promise<void> {
    //  #4904 — 멤버 PC 세션만 건너뛴다(그 세션의 말은 큐 없이 그 컴퓨터로 곧장 간다). 세션 호스트 좌표가 실린 매니지드 행은
    //   이 게이트웨이의 큐를 쓴다 — 종전엔 그 좌표 때문에 여기서 돌아가, 전달 실패 · 미확인 · 다른 탭에서 보낸 대기 말이 안 그려졌다.
    if (destroyed || !isBox() || (remoteNode() && !place?.guard && !moving())) return;   // #6706 — 중앙이 이어받을 수 있는 세션의 말은 다른 컴퓨터에서 돌아도 중앙이 받아 둔다
    let items: any[] = [];
    try { items = ((await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/outbox`)) as any).items || []; }
    catch { return; }
    for (const row of items) {
      //  #4819 — 기록에 이어진 말풍선의 행은, 서버 상태가 «쳤다» 쪽(전달하는 중 · 미확인)일 때만 건너뛴다. 대기(queued)·치지도 않은
      //   실패는 기록의 같은 글과 모순이다 — 그땐 서버를 믿고 그린다(실패가 조용히 사라지지 않게 — 격리 리뷰 재현).
      if (echoedOb.has(Number(row.id)) && (row.status === 'sending' || unconfirmedRow(row))) continue;
      let pd = pending.find((x) => x.obId === row.id) || pending.find((x) => !x.obId && sameSaid(x.text, String(row.text)));
      //  #4819 — 말풍선이 아직 없는 «미확인» 행인데 그 말이 이미 그린 기록에 있다 — 서버의 «미확인» 은 친 뒤 15초 창의 판정일 뿐이다
      //   (Claude Code 는 UserPromptSubmit 훅이 끝난 뒤에야 적는다). 맨 아래에 또 그리지 않는다. 판정 규칙(같은 말 · 증거 창)은 서버와 같다
      //   (web/lib/outbox-echo.ts). 낙관 말풍선(아직 기록에 안 이어진 턴)은 기록이 아니라 세지 않는다.
      if (!pd && unconfirmedRow(row) && echoedInTurns(row, recs.filter((r) => !pending.some((p) => p.t === r.t)).map((r) => r.t))) {
        echoedOb.add(Number(row.id));
        continue;
      }
      if (!pd) pd = addPending(String(row.text), Number(row.id));
      pd.obId = Number(row.id);
      pd.status = String(row.status ?? ''); pd.err = row.last_error ?? null; pd.settled = false;
      paintQState(pd, row);
    }
    for (const pd of pending) if (pd.obId && !items.some((r) => Number(r.id) === pd.obId)) { pd.settled = true; paintQState(pd, null); }
    if (pending.some((x) => x.obId)) watchOutbox(); else stopWatchOutbox();
  }
  function watchOutbox(): void {
    if (outboxTimer || destroyed) return;
    outboxTimer = window.setInterval(() => { if (!document.hidden) void syncOutbox(); }, 3000);
  }
  function stopWatchOutbox(): void { if (outboxTimer) { clearInterval(outboxTimer); outboxTimer = null; } }

  function applyText(text: string): number {
    const chunk = carry + text;
    const lines = chunk.split('\n');
    carry = lines.pop() ?? '';                 // 마지막 조각(개행 없이 끝남)은 다음에
    let n = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      applyLine(o); n++;
    }
    return n;
  }

  /** 미리 그린 첫 지시 말풍선을 걷는다(Emil 안 13 — 기록이 이미 있는 판). 걷는 방식은 outboxAct 의 discard 와 같다. */
  function unDrawFirst(): void {
    const pd = firstDrawn; firstDrawn = null;
    if (!pd) return;
    dropPending(pd);
    pd.t.root.remove(); const ri = recs.findIndex((r) => r.t === pd.t); if (ri >= 0) recs.splice(ri, 1);
    if (cur?.t === pd.t) { cur = null; running = false; }
    if (warmPrompt === pd) warmPrompt = null;
  }
  /** 첫 로드 — 어디서 읽을지 정하고 꼬리 창을 그린다. (뒤늦게 대화 uuid 를 알게 되면 update() 가 다시 부른다 — 노드 세션 #1744) */
  let opening = false;
  let openAgain = false;                      // 읽는 사이 세션이 꺼졌거나 기록의 자리가 바뀌었다 — 이 읽기가 비면 한 번 더 읽는다(#6827)
  /** again — 사정이 그대로인데 답을 못 받아 다시 읽는다. 선 안내를 그대로 두고 답이 온 다음에 바꾼다. 지웠다 다시 세우면 깜빡인다(#6827). */
  async function open(again = false): Promise<void> {
    if (opening) { openAgain = true; return; }
    opening = true; openAgain = false;
    if (reopenTimer) { clearTimeout(reopenTimer); reopenTimer = null; }
    //  #4794 — 읽는 동안 하네스가 그렸으면 «들어갔나» 를 미뤄 뒀다(deliveryPending) — 다 읽었으니 다시 본다.
    try { await openInner(again); } finally { opening = false; warmSwitchIfDelivered(); }
    if (openAgain && unread() && !destroyed) void open();
  }
  // ── 못 읽은 화면을 굳히지 않는다(#6827) ──
  //  사람의 컴퓨터에서 도는 세션은 그 컴퓨터가 바쁘거나 막 끊겼을 때 잠깐 못 읽는다. 종전엔 그 한 번으로 «아직 중앙 기록이 없어요»를 세우고 다시 읽지 않아,
  //   세션이 꺼진 뒤에도 «지금 진행은 터미널로 보세요»가 남았다(2026-12-24 신고: 격리 실행에서 일하다 꺼진 세션). 잠깐의 실패면 간격을 넓혀 가며 다시
  //   읽고, 가장 긴 간격으로 이어 간다. 세션이 꺼지거나 켜질 때, 기록의 자리가 바뀔 때, 화면이 다시 보일 때는 곧바로 읽는다.
  const REOPEN_MS = [3_000, 5_000, 10_000, 20_000, 40_000, 60_000, 120_000, 180_000];
  let reopenN = 0;
  let reopenTimer: number | null = null;
  let askedLog: Source | null = null;         // 마지막으로 열 때 후보에 넣은 기록의 자리. 목록이 같은 자리를 또 실어 온 것은 바뀐 사정이 아니다
  /** 아직 아무 대화도 못 읽은 화면인가. */
  const unread = (): boolean => loadedTo === 0 && !curUuid;
  /** 잠깐의 실패인가 — 답을 못 받았다(연결 · 시간 초과 · 5xx). «없다» · «권한 없음» 과 다르다. */
  const passing = (e: any): boolean => { const st = Number(e?.status) || 0; return st === 0 || st === 408 || st === 429 || st >= 500; };
  function reopenSoon(): void {
    if (destroyed || reopenTimer) return;
    reopenTimer = window.setTimeout(() => {
      reopenTimer = null;
      if (destroyed || !unread()) return;
      if (document.hidden) reopenSoon(); else void open(true);
    }, REOPEN_MS[Math.min(reopenN++, REOPEN_MS.length - 1)]);
  }
  /** 사정이 바뀌었다 — 아직 못 읽은 화면이면 처음부터 다시 읽는다. */
  function rereadIfEmpty(again = false): void { if (!destroyed && unread()) { reopenN = 0; void open(again); } }
  async function openInner(again: boolean): Promise<void> {
    const dropEmpty = (): void => { view.list.querySelector('.sc-empty')?.remove(); };   // 다시 여는 경우(대화 uuid 를 뒤늦게 앎, #1744) — 지난 '아직 없음' 안내는 물러난다
    if (!again) { dropEmpty(); if (!deadFooterOn) view.setNote(''); }   // 꺼졌으니 말을 걸라는 안내는 다시 읽어도 사실이다(#6827)
    const tries: Source[] = [];
    if (isBox()) {
      // ⚠ 노드가 붙어 있어도 **박스 경로를 먼저 물어본다**(#2055 실측 2026-08-26). 종전엔 '노드 세션은 늘 409'
      //  라는 전제로 건너뛰었는데, **게이트웨이 박스가 노드로도 등록된 배포**에서는 이 박스의 로컬 세션까지
      //  node 가 붙는다 — 그때 박스 경로를 안 물으면 대화가 로컬 파일에 멀쩡히 있는데도 화면이 중앙 기록(아직
      //  빈)만 보고 **영영 빈 채로 남는다**. 저쪽 컴퓨터 것이면 서버가 그대로 409 'node' 를 주고, 아래 루프가
      //  그 응답으로 중앙 기록 후보를 잇는다 — 비용은 첫 열기 때 요청 한 번이다.
      tries.push({ kind: 'box', id: target.id });
      const ls = logSrc(); if (ls) tries.push(ls);
    } else {
      tries.push({ kind: 'log', sid: target.id, node: String(target.node ?? '') });
    }
    askedLog = tries.find((t) => t.kind === 'log') ?? null;
    let chunk: RawChunk | null = null; const errs: any[] = [];
    for (const s of tries) {
      try { chunk = await rawGet(srcPath(s, { tail: WINDOW })); src = s; break; }
      catch (e: any) {
        errs.push(e); if (![403, 404, 409].includes(Number(e?.status)) && !passing(e)) break;   // '없음·권한 아직 없음·딴 컴퓨터' 와 잠깐의 실패(#6827)는 다음 후보로
        if (s.kind === 'box' && Number(e?.status) === 409 && e?.message === 'node' && e?.uuid) {   // 서버가 대화 uuid 를 알려 줬다 — 그 중앙 기록을 후보에 잇는다
          nodeHint = { uuid: String(e.uuid), node: String(e.node || target.node || '') };
          const ls = logSrc(); if (ls && !tries.some((t) => sameSrc(t, ls))) { tries.push(ls); askedLog = ls; }
        }
      }
    }
    if (destroyed) return;
    dropEmpty();
    //  #6827 — 그 컴퓨터가 잠깐 답하지 못해 중앙 기록으로 보이는 화면은 그 컴퓨터를 다시 물어본다(poll). 중앙에는 끝난 턴까지만 있다.
    boxLater = !!chunk && src?.kind === 'log' && tries[0]?.kind === 'box' && passing(errs[0]);
    if (!chunk) {
      // 기록이 아직 없다(첫 대화 전) 또는 못 읽는다 — 그 자리에 말한다. 라이브면 입력칸은 살아 있다(첫 지시를 여기서 보낼 수 있다).
      //  박스 후보가 404 였으면 그게 사실(파일이 아직 없다)이다 — 그 뒤 중앙 기록 후보의 403(행이 아직 없다)을 앞세우지 않는다.
      const boxErr = errs.find((e) => tries[errs.indexOf(e)]?.kind === 'box');
      const lastErr = boxErr ?? errs[errs.length - 1];
      const missingAt = (e: any): boolean => [403, 404].includes(Number(e?.status));
      const notYet = !errs.length || errs.every(missingAt);
      //  #6827 — 컴퓨터가 꺼져 있고 중앙은 기록이 없다고 답했다(첫 턴을 마치기 전이다). 어디에 있고 언제 보이는지 말한다. 남의 세션이면 볼 권한이 없는 것일 수 있어 단정하지 않는다.
      const logErr = errs.find((e) => tries[errs.indexOf(e)]?.kind === 'log');
      const onlyThere = !!remoteNode() && !!target.owned && computerOff(target) && (!logErr || missingAt(logErr));
      const unreadable = Number(lastErr?.status) === 409 && lastErr?.message !== 'node' && !!lastErr?.message;   // 409 = 'node'(그 컴퓨터) 또는 못 읽는 하네스(문장, #1746 — 폴링 무의미)
      // 어디를 지켜볼까 — 박스 세션은 박스 파일, 노드 세션은 중앙 기록(대화 uuid 를 알 때만; 모르면 update() 가 가져올 때).
      //  ⚠ 노드 세션에 박스 경로를 걸면 409 node 가 영원히 반복된다(실측 #1744: '진행을 따라가지 못하고…' 가 그 증상).
      //  ⚠ 지켜볼 곳은 **방금 실제로 읽힌 곳**(src)을 먼저 쓴다 — node 가 붙었다고 중앙 기록으로 못박으면
      //   로컬 파일로 읽히는 세션(위 주석의 배포)이 갱신을 못 받는다.
      const watch = (): Source | null => src ?? (remoteNode() ? logSrc() : { kind: 'box', id: target.id });
      // 홈 입력창이 방금 연 세션 — 첫 지시는 서버(또는 노드)가 넣는 중이다. '아직 없음' 대신 그 턴을 도는 모양으로 먼저 그린다.
      if (notYet && firstPrompt && canType()) {
        const pd = firstDrawn ?? addPending(firstPrompt); firstPrompt = null; firstDrawn = null;   // 박스면 서버 큐가 obId 를 붙인다(syncOutbox); 노드면 큐 없이 로컬 주입 · 미리 그렸으면 그것을 잇는다(Emil 안 13)
        warmPrompt = pd;                                           // #4794 — 이 말이 들어가야 터미널로 넘긴다(termWarm 머리말)
        if (remoteNode()) pd.state.textContent = '그 컴퓨터로 전달했습니다. 답이 끝나면 여기에 보입니다.';
        view.scrollToBottom();
        view.setNote('세션을 열고 있습니다. AI가 켜지면 첫 지시를 전달합니다.');
        paintState();
        src = watch(); if (src) schedule();
        void syncOutbox();
        return;
      }
      // ⚠ 압축(Compacting) 탓을 하지 않는다 — 압축은 새 uuid 파일로 이어지고 폴링이 그 전환을 따라간다(아래 poll()). 여기 닿는
      //  '기록 없음'의 실제 원인은 대부분 ① 방금 연 세션(하네스 부팅 전) ② 로그인·신뢰 대화상자에 멈춤 — 둘 다 **터미널에만 보인다**.
      //  그래서 문구가 터미널을 가리키고, 버튼도 이 경우에 항상 둔다(막다른 안내 금지 — 확인할 길을 같이 준다).
      const busyMsg = errs.some(passing) && !destroyed
        ? (remoteNode() ? '이 세션이 있는 컴퓨터가 응답하지 않아 대화를 불러오지 못했습니다. 다시 불러오고 있습니다.' : '대화를 불러오지 못했습니다. 다시 불러오고 있습니다.')
        : null;
      const nodeMsg = remoteNode() && canType()
        ? (tries.length ? '아직 대화 기록이 없습니다. 그 컴퓨터의 세션은 답이 끝날 때마다 기록이 올라옵니다. 지금 진행 상황은 터미널에서 볼 수 있습니다.'
          : '아직 대화 기록이 없습니다. 첫 답이 끝나면 여기에 보입니다. 지금은 터미널에서 볼 수 있습니다.')
        : null;
      const msg = livKickoff() && notYet ? (canType() ? '리브가 워크스페이스를 맞추고 있습니다. 답하신 내용과 올려 주신 자료를 읽고 있습니다.'
          : '리브가 워크스페이스를 확인하다 멈췄습니다. 터미널로 보기에서 이유를 볼 수 있습니다.')
        : onlyThere ? `이 대화는 ${computerLabel(target.node, target.raw?.node?.name)}에만 저장되어 있습니다. 그 컴퓨터가 켜지면 여기에 보입니다.`
        : busyMsg ? busyMsg
        : nodeMsg ? nodeMsg
        : !tries.length ? '아직 여기서 대화를 읽을 수 없습니다. 첫 답이 끝나면 보입니다. 지금은 터미널에서 볼 수 있습니다.'
        //  ⚠ 죽은 세션에 «찾지 못했어요» 로 끝내지 않는다(#1631) — 하네스가 죽어도 래퍼는 **그 pane 에 사유를 적고
        //   세션을 살려 둔다**(catalog.ts harnessExitNotice: «이 세션은 살아 있습니다»). 실측 2026-08-31: 온보딩
        //   킥오프가 첫 실행 «폴더를 신뢰합니까?» 에 걸려 죽었고, 그 물음이 pane 에 그대로 떠 있었는데 화면은
        //   그걸 안 보여 줬다. 답이 한 화면 뒤에 있는데 사람은 «기록을 못 찾았다» 만 읽는다.
        : notYet ? (canType() ? '아직 대화 기록이 없습니다. 세션을 방금 열었다면 곧 여기에 보입니다. 계속 비어 있으면 로그인이나 확인 창에서 멈춘 것일 수 있습니다. 터미널에서 확인해 보세요.'
          : '이 세션의 대화 기록을 아직 불러오지 못했습니다. 이전에 대화한 컴퓨터의 연결 상태를 확인해 주세요.')
        : unreadable ? String(lastErr.message)
        //  #6827 — 꺼진 세션에는 «첫 턴이 끝나면» 이 오지 않는다.
        : lastErr?.status === 409 && dead() && target.owned && remoteNode() ? `이 대화는 ${computerLabel(target.node, target.raw?.node?.name)}에만 저장되어 있습니다. 여기서는 바로 읽지 못합니다.`
        : lastErr?.status === 409 ? '이 세션의 대화 파일은 그 컴퓨터에 있어 여기서 바로 읽지 못합니다. 첫 답이 끝나면 여기에 보입니다.'
        : `대화 기록을 불러오지 못했습니다. ${lastErr?.message || ''}`;
      //  ⚠ 안내가 «터미널 화면에 이유가 적혀 있다» 고 말했으면 **그 길도 줘야 한다**(#1631). 종전엔 살아 있는
      //   세션에만 버튼을 뒀는데, 정작 그 안내가 필요한 것은 **죽은 세션**이다(래퍼가 사유를 pane 에 적어 두고
      //   세션은 살려 둔다 — catalog.ts). 말만 하고 길이 없으면 막다른 길이다.
      view.list.append(el('div', { class: 'livc-open sc-empty' }, el('p', { text: msg }),
        hasTerm() ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: canType() ? '터미널로 보기' : '터미널에서 이유 보기', onclick: openTermChosen }) : null));
      paintState();
      // 라이브면 기록이 생기는 순간을 잡는다 — 박스는 파일, 노드는 중앙 기록(uuid 를 알 때만). 못 읽는 하네스면 기다려도 안 온다(폴링 X).
      //  잠깐의 실패면 후보를 처음부터 다시 읽는다(#6827) — 한 자리만 지켜보면 다른 자리가 살아나도 모른다.
      if (busyMsg) { src = null; reopenSoon(); }
      else if (canType() && !unreadable) { src = watch(); if (src) schedule(); }
      void syncOutbox();   // ⚠ 기록이 아직 없어도 큐엔 내 말이 있을 수 있다(다른 탭에서 보냄·막힌 세션) — 대기 말풍선을 되살린다
      return;
    }
    reopenN = 0;
    unDrawFirst();   // 미리 그린 첫 지시(Emil 안 13)는 기록이 없다는 판단 위에 섰다 — 기록이 있으면 걷고 아래 종전 갈래가 정한다
    loadedFrom = chunk.from; loadedTo = chunk.to;      // 서버가 줄 경계로 맞춘 창 — 첫 줄 버리기·조각 이어붙이기가 필요 없다(#1746 window.ts)
    curUuid = chunk.uuid || null; curHarness = chunk.harness || null; oldestUuid = curUuid; oldestPrev = chunk.from === 0 ? (chunk.prev || null) : null;
    if (chunk.from === 0) noteBannerFrom(chunk.text);
    applyText(chunk.text);
    olderBar();
    finishReplay();
    //  #4794 — 말을 보내 되살린 화면(firstPrompt + 이미 있는 기록): 그 말은 아직 기록에 없다(되살아난 하네스가 뜨면 들어간다).
    //   옮겨 오기 전 화면이 그리던 대기 말풍선을 여기서도 그린다 — 안 그리면 하네스가 그릴 때까지 대화창에 머무는 동안(termWarm)
    //   방금 보낸 말이 사라져 보인다(매니지드 실측 2026-10-16: 되살린 뒤 6초 동안 그 말이 대화창에 없었다).
    //   아래 syncOutbox 는 큐 응답이 와야 그린다(그 사이가 빈다) · 멤버 PC 세션은 큐를 아예 안 묻는다 · 터미널로 넘길 말(warmPrompt)도 여기서 정한다.
    //   큐 행은 같은 글(sameSaid)의 이 말풍선에 잇는다 — 두 번 서지 않는다.
    //   기록의 마지막 사람 말이 이미 그것이면(그새 들어갔다) 그리지 않는다. 나중에 기록에 나타나면 이 턴을 그대로 쓴다(pendingSent 규약).
    if (firstPrompt && canType()) {
      const lastAsk = [...recs].reverse().find((r) => r.t.text);
      if (!lastAsk || !sameSaid(String(lastAsk.t.text), firstPrompt)) {
        const pd = addPending(firstPrompt);
        pd.state.textContent = QSTATE_TEXT.queued;
        warmPrompt = pd;                                           // #4794 — 이 말이 들어가야 터미널로 넘긴다(termWarm 머리말)
      }
      firstPrompt = null;
    }
    view.scrollToBottom();
    paintState();
    void syncOutbox();   // 큐에 남은 내 말(다른 탭·홈 첫 지시·재시작 전) — 새로고침에도 대기 말풍선으로 되살아난다
    schedule();
  }
  function finishReplay(): void {
    // 창 안에서 끝나지 않은 마지막 턴 — 지금 도는 중이면 라이브 표시, 아니면(죽었거나 오래됐으면) 조용히 마감.
    //  ⚠ 중앙 기록(노드 세션, src.kind==='log')은 **턴 종료 표시(turn_duration·stop_hook_summary)가 안 담긴다** — 그건 claude 가
    //   Stop 훅 캡처 뒤에 .jsonl 에 쓰기 때문(#1744 실측: 중앙 로그에 그 줄이 0개). 그래서 '최근에 줄이 왔으니 도는 중'
    //   휴리스틱(staleMs<120s)을 로그 소스엔 쓰지 않는다 — 세션이 idle(하네스가 markActive 로 보고) 이면 그 턴은 끝난 것이다.
    const staleMs = Date.now() - lastLineAt;
    const busy = !!(target.raw?.working || target.raw?.agentState === 'busy');
    const looksLive = running && !dead() && (busy || (src?.kind !== 'log' && staleMs < 120_000));
    if (cur && looksLive) { view.running(cur.t); view.busy(true); }
    else {
      if (running && cur && dead()) cutTurn = cur.t;   // 꺼진 세션의 끝나지 않은 마지막 턴 — 고장으로 끝났으면 아래 markCut 이 표시한다
      running = false; recs.forEach((r) => view.settle(r.t)); view.busy(false);
      markCut();
    }
    paintTitle();
  }
  /**
   * #5580 후속 — 끝나지 않은 채 세션이 꺼진 턴에 «일하던 중에 끊겼다» 를 단다. 조건 셋이 다 서야 한다:
   *  ① 그 턴이 정말 안 끝났다(cutTurn — 끝 줄 turn_duration·stop_hook_summary 가 없다) ② 끝 줄을 믿을 수 있는 기록이다(박스 파일 —
   *   중앙 기록은 그 줄을 안 담아 모든 턴이 안 끝난 것처럼 보인다, finishReplay 머리말) ③ 고장으로 끝났다(사람이 끝냈거나 시스템이
   *   쉬는 세션을 끈 것은 아니다 — 사유를 모르면 단정하지 않는다). 사유가 늦게 오면(목록 행 · 액자) 그때 다시 부른다.
   */
  function markCut(): void {
    if (!cutTurn || src?.kind !== 'box' || !dead()) return;
    if (!endedInError(target.raw) && !(frameEnd && endedInError(sessLikeOfFacts(frameEnd)))) return;
    if (cur && cur.t === cutTurn) { running = false; view.busy(false); }   // 액자가 먼저 알려 온 판 — 아직 «도는 중» 이던 턴을 여기서 마감한다
    view.settle(cutTurn, { cut: true });
    cutTurn = null;
  }

  // 위로 더 — [from-WINDOW, from) 창을 읽어 **턴 단위로 거꾸로** 앞에 끼운다(보고 있던 자리는 그대로).
  //  ★ #3778 — 부르는 것은 단추가 아니라 **스크롤**이다. 맨 위 표지가 화면 두 장 앞까지 오면 알아서 불러 붙인다
  //   (lib/older-autoload.ts). 종전엔 꼭대기에 닿은 뒤 단추를 눌러야 해서 읽기가 거기서 끊겼다.
  let olderEl: HTMLElement | null = null;
  let olderStalls = 0;    // 창이 한 바이트도 못 올라간 횟수 — olderRequest 가 창을 넓히고, 그래도 안 되면 그 줄을 건너뛴다
  let olderGen = 0;       // clearAll 마다 +1 — 비우기 전에 떠난 요청이 새 목록에 옛 대화를 끼우지 않게
  const olderAuto = olderLoader(view.list, () => loadOlder());
  function olderBusyKids(): Node[] {
    return [spin12(12, 'sc-older-spin'),
      el('span', { class: 'sc-older-t', text: loadedFrom > 0 ? '이전 대화 불러오는 중…' : '압축 전 대화 불러오는 중…' })];
  }
  // ── tui 환영 상자(#4707) — Claude Code 가 세션을 열 때 그리는 첫 화면. **대화의 맨 처음**을 읽었을 때만 맨 위에 선다 ──
  //  재료는 대화 파일의 첫 줄들(그 세션을 연 순간의 작업 폴더·하네스 버전·모델). 줄마다 version 을 적는 것은 Claude Code 뿐이라,
  //  그 값이 없으면(다른 하네스) 상자를 그리지 않는다 — 남의 첫 화면을 지어내지 않는다.
  let bannerInfo: { cwd: string; version: string; model: string } | null = null;
  function noteBannerFrom(text: string): void {
    let cwd = '', version = '', model = '';
    let n = 0;
    for (const line of text.split('\n')) {
      if (++n > 400 || (cwd && version && model)) break;
      if (!line.trim()) continue;
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      if (!cwd && o?.cwd) cwd = String(o.cwd);
      if (!version && o?.version) version = String(o.version);
      if (!model && o?.type === 'assistant' && realModelId(String(o?.message?.model || ''))) model = String(o.message.model);
    }
    bannerInfo = version || codexStatus ? { cwd, version, model } : null;
    if (codexStatus && cwd && !codexStatus.dataset.cwd) { codexStatus.dataset.cwd = cwd; paintRun(); }
  }
  function paintBanner(): void {
    if (look !== 'tui') return;
    if (loadedFrom > 0 || oldestPrev || !bannerInfo) { view.banner(null); return; }
    if (codexStatus) {
      view.banner({ title: 'OpenAI Codex', version: bannerInfo.version, cwd: bannerInfo.cwd, welcome: '' });
      return;
    }
    const me = (state.me || {}) as { display_name?: string; userId?: string };
    const name = String(me.display_name || personDisplayName(String(me.userId || '')) || '').trim();
    view.banner({
      title: 'Claude Code', version: bannerInfo.version, welcome: name ? `Welcome back ${name}!` : 'Welcome back!',
      model: bannerInfo.model ? ccModelName(bannerInfo.model) : undefined, cwd: bannerInfo.cwd || undefined, mascot: true,
    });
  }
  function olderBar(): void {
    olderEl?.remove();
    paintBanner();
    // ⚠ 타임라인 범위는 이제 이 창과 무관하다(#1819) — 얇은 판으로 **세션 전체**를 따로 붓는다(loadThinTrail).
    if (loadedFrom <= 0 && !oldestPrev) { olderEl = null; olderAuto.watch(null); return; }
    //  표지는 «불러오는 중» 한 가지 얼굴이다 — 사람이 위로 올리는 중이면 보이기 한 장 전에 이미 불렀다(#4996 — 올리기 전엔 안 부른다).
    //   글자는 0.6초 넘게 머물 때만 드러난다(36-chat.css) — 대개는 보이기 전에 붙고 걷힌다.
    const bar = el('div', { class: 'sc-older', role: 'status' }, ...olderBusyKids()) as HTMLElement;
    olderEl = bar;
    view.list.prepend(bar);
    olderAuto.watch(bar);
  }
  /** 실패 — 표지에 적고 멈춘다(되묻기 폭주 금지). 그 자리를 떠났다 돌아오거나 [다시 시도] 로 다시 부른다. */
  function olderFailed(why: string): void {
    const bar = olderEl;
    if (!bar) return;
    const retry = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '다시 시도' }) as HTMLButtonElement;
    retry.addEventListener('click', () => { bar.classList.remove('sc-older-fail'); replaceKids(bar, ...olderBusyKids()); olderAuto.retry(); });
    bar.classList.add('sc-older-fail');   // #4996 — 불러오는 중은 늦게 드러나지만(36-chat.css) 실패는 곧바로 보인다
    replaceKids(bar, el('span', { class: 'sc-older-t', text: '이전 대화를 불러오지 못했습니다.', title: sayPlain(why) }), retry);
  }
  async function loadOlder(): Promise<boolean> {
    if (loadedFrom <= 0 && !oldestPrev) return false;
    if (!src) { olderFailed('읽을 곳을 아직 모릅니다.'); return false; }
    const gen = olderGen;
    // 같은 파일의 앞 창, 또는(파일 머리에 닿았으면) 압축 전 파일의 꼬리 창.
    const intoPrev = loadedFrom <= 0 && !!oldestPrev;
    const prevFrom = loadedFrom;
    const r = olderRequest(loadedFrom, olderStalls, WINDOW);
    const q: Record<string, string | number> = intoPrev ? { uuid: oldestPrev as string, tail: WINDOW } : { from: r.from, to: r.to };
    if (!intoPrev && src.kind === 'box' && oldestUuid && oldestUuid !== curUuid) q.uuid = oldestUuid;
    let chunk: RawChunk;
    try { chunk = await rawGet(srcPath(src, q)); }
    catch (e: any) { if (!destroyed && gen === olderGen) olderFailed(e?.message || '이전 대화를 불러오지 못했습니다.'); return false; }
    if (destroyed || gen !== olderGen) return false;
    //  한 바이트도 못 올라갔다 — 청한 구간이 한 줄의 꼬리 안이었다(olderRequest 머리말). 같은 요청을 되풀이하지 않고
    //   다음 번엔 넓히거나 건너뛴다. 표지는 그대로라 로더가 «아직 그 거리 안인가» 를 다시 묻고 곧바로 이어 부른다.
    const step = olderNext(prevFrom, olderStalls, chunk.from);
    if (!intoPrev && !step.moved) { olderStalls = step.stalls; return true; }
    olderStalls = 0;
    const from = chunk.from;                     // 서버가 줄 경계로 맞춘 창(#1746) — 첫 줄 버리기 없음
    if (intoPrev) { oldestUuid = oldestPrev; oldestPrev = null; }
    if (from === 0) oldestPrev = chunk.prev || null;
    const text = chunk.text;
    if (from === 0) noteBannerFrom(text);              // 대화의 맨 처음에 닿았다 — 환영 상자의 재료(#4707). 그리는 것은 olderBar 가 한다

    // 줄 → 턴 묶음(사람 말 기준). 첫 묶음은 사람 말 없는 이어짐일 수 있다.
    //  head — 턴 머리가 된 사람 말 줄(사람 말 줄 · 끼워 넣기 줄). 발자취의 장 열쇠가 그 줄의 uuid 라 라이브·얇은 판과 같은 장이 된다.
    type Bundle = { text: string | null; ts?: string; lines: any[]; kind: 'turn' | 'cont' | 'divider'; raw?: string; label?: string; notice?: { text: TuiSeg[]; tone: 'ok' | 'err'; taskId: string }; head?: any };
    const bundles: Bundle[] = [];
    let b: Bundle | null = null;
    let lastMs = -Infinity;   // #4850 — 앞선 줄(사람 말·답·시스템)의 가장 늦은 시각 — 끼워 넣은 말 장의 정렬 시각(sayOrderTs)
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      if (!o || o.isSidechain) continue;
      if (o.type === 'user' || o.type === 'assistant' || o.type === 'system') { const ms = Date.parse(String(o.timestamp ?? '')); if (Number.isFinite(ms) && ms > lastMs) lastMs = ms; }
      //  #4850 — 일하는 중에 친 사람 말(끼워 넣기 줄)도 사람 말 줄처럼 턴 머리다(applyLine 과 같은 규칙 — 판정은 lib/queued-say 한 벌).
      const q = o.type === 'attachment' ? queuedSay(o) : null;
      if (o.type === 'user' || q) {
        const { text: ut, results } = q ? { text: q.text, results: [] as any[] } : userText(o);
        //  #4707 tui — 완료 알림은 새 턴을 연다(applyLine 과 같은 규칙 — isMeta·빈 줄은 알림이 아니다).
        const tn = look === 'tui' && !results.length && !o.isMeta ? parseTaskNotification(ut) : null;
        if (tn) { b = { text: null, ts: o.timestamp, lines: [], kind: 'cont', notice: { text: taskNoticeSegs(tn), tone: /^(failed|killed|error)/i.test(tn.status) ? 'err' : 'ok', taskId: tn.taskId } }; bundles.push(b); continue; }
        if (results.length) { if (!b) { b = { text: null, lines: [], kind: 'cont' }; bundles.push(b); } b.lines.push(o); }
        if (o.isMeta || !ut.trim() || INTERRUPT_RE.test(ut) || INJECTED_RE.test(ut)) { if (INTERRUPT_RE.test(ut) && b) b.lines.push(o); continue; }
        //  #4850 — 같은 말(같은 열쇠)은 한 번만 — 아래 창에 이미 그렸거나 이 창에서 앞서 나왔다(applyLine 과 같다).
        const sid = q ? q.id : sayIdOf(o);
        if (sid) { if (saidIds.has(sid)) continue; saidIds.add(sid); }
        if (isHiddenBrief(ut)) { b = { text: null, ts: o.timestamp, lines: [], kind: 'cont' }; bundles.push(b); continue; }   // 시험 세션의 첫 지시 — 말풍선 없이(applyLine 과 같다)
        //  #6174 — 라이블리의 확인 글: 구분선 + 말풍선 없는 턴(applySay 와 같다).
        if (AUTO_CHECK_RE.test(ut)) { bundles.push({ text: null, lines: [], kind: 'divider', raw: ut, label: AUTO_CHECK_LABEL }); b = { text: null, ts: o.timestamp, lines: [], kind: 'cont' }; bundles.push(b); continue; }
        if (CONTINUED_RE.test(ut)) { bundles.push({ text: null, lines: [], kind: 'divider', raw: ut }); b = { text: null, lines: [], kind: 'cont' }; bundles.push(b); continue; }
        b = { text: ut, ts: o.timestamp, lines: [], kind: 'turn', head: q ? { ...o, timestamp: sayOrderTs(o.timestamp, lastMs) } : o }; bundles.push(b);
      } else if (o.type === 'attachment') {
        //  도는 동안 끼워 넣은 완료 알림 — 그 턴 안에 둔다(그릴 때 셈도 지운다).
        if (look === 'tui' && lineNotice(o)) { if (!b) { b = { text: null, lines: [], kind: 'cont' }; bundles.push(b); } b.lines.push(o); }
      } else if (o.type === 'system' && o.subtype === 'compact') {
        bundles.push({ text: null, lines: [], kind: 'divider', raw: typeof o.text === 'string' ? o.text : undefined }); b = { text: null, lines: [], kind: 'cont' }; bundles.push(b);
      } else if (o.type === 'assistant' || (o.type === 'system' && (o.subtype === 'turn_duration' || o.subtype === 'stop_hook_summary' || o.subtype === 'interrupted'))) {
        if (!b) { b = { text: null, lines: [], kind: 'cont' }; bundles.push(b); }
        b.lines.push(o);
      }
    }
    // 발자취 — 이 창의 **지시·답·도구 사용을 한 줄로** 모았다가 위(오래된 쪽)에 거꾸로 끼운다.
    //  ⚠ #1819 — 종전엔 도구 사용을 전부 넣은 뒤 지시를 그 앞에 몰아넣었다. 결과 목록에선 안 보이던 고장이지만
    //   질문·대답 장(章)에서는 치명적이다: 되그린 창의 지시가 죄다 맨 위로 몰려 묶음이 통째로 깨진다.
    const olderOps: Array<() => void> = []; const olderResults: any[] = [];
    for (const bd of bundles) {
      if (bd.text && bd.text.trim()) {
        //  #4850 — 장 머리의 열쇠는 그 말 줄(head)의 uuid 다(라이브 applySay · 얇은 판 replayTrail 과 같은 열쇠 — 같으면 위젯이 한 장으로 합친다).
        //   종전엔 묶음 안의 첫 user 줄(= 그 턴의 첫 도구 결과 줄)을 머리로 잡아 열쇠가 달랐고, 같은 지시가 발자취에 두 번 설 수 있었다.
        const head = bd.head || {};
        olderOps.push(() => { if (trail) trailSay(trail, head, String(bd.text), 'start'); });
      }
      for (const o of bd.lines) {
        if (o.type === 'assistant') olderOps.push(() => { if (trail) trailMsg(trail, o, 'start'); });
        else if (o.type === 'user') { const { results } = userText(o); if (results.length) olderResults.push(...results); }
      }
    }
    // 화면 맨 위가 '이어짐'(사람 말 없음)이었으면 그 내용은 이 창의 마지막 턴에 속한다 — 합친다.
    const firstRec = recs[0];
    let orphan: Rec | null = null;
    //  ⚠ 완료 알림이 연 턴(#4707 tui)은 «중간부터 읽은 턴»이 아니라 그 자체로 턴의 시작이다 — 합치지 않는다(합치면 알림 줄이 사라진다).
    if (firstRec && !firstRec.t.ask && !firstRec.t.root.dataset.notice && bundles.length && bundles[bundles.length - 1].kind !== 'divider') { orphan = firstRec; }
    //  턴에 기록 줄 하나를 그리고 그 턴의 evs 에 적는다 — 이 창의 줄도, 합치는 고아의 줄도 이 한 길로 그린다(Rec 머리말 · #5809).
    const paint = (rec: Rec, o: any): void => {
      rec.evs.push(o);
      if (o.type === 'user') { const { text: ut, results } = userText(o); if (results.length) view.event(rec.t, { type: 'user', message: { content: results }, toolUseResult: o.toolUseResult, permissionDecision: o.permissionDecision }); if (INTERRUPT_RE.test(ut)) view.settle(rec.t, { interrupted: true }); }
      else if (o.type === 'assistant') view.event(rec.t, o);
      else if (o.type === 'attachment') { const n = lineNotice(o); if (n) { view.bgDone(n.taskId); view.notice(rec.t, n.segs, n.tone); } }
      else if (o.type === 'system') view.settle(rec.t, o.subtype === 'interrupted' ? { interrupted: true } : turnEndOf(o));
    };
    view.prependKeepingView(() => {
      const savedCur = cur;
      for (let i = bundles.length - 1; i >= 0; i--) {
        const bd = bundles[i];
        if (bd.kind === 'divider') { if (bd.label) view.divider(bd.label, bd.raw, 'start'); else view.divider('대화 요약. 이전 대화를 요약해 계속합니다', bd.raw, 'start', 'compact'); continue; }
        const rec = newRec(bd.text, bd.ts, 'start');
        cur = rec;
        //  알림 묶음 — 셈도 지운다. 묶음은 새 것부터 그리므로 알림이 그 에이전트를 띄운 줄보다 먼저 온다(chat-view 의 bgFinished 가 받아 준다).
        if (bd.notice) { rec.t.root.dataset.notice = '1'; view.bgDone(bd.notice.taskId); view.notice(rec.t, bd.notice.text, bd.notice.tone); }
        for (const o of bd.lines) paint(rec, o);
        if (i === bundles.length - 1 && orphan) {
          // 고아 이어짐의 이벤트를 이 턴 뒤에 다시 그리고 고아는 치운다. 고아가 '지금 도는 턴'이었으면 그 표시(깜빡임·경과 줄)도 옮긴다.
          //  ⚠ 다시 그린 줄도 이 턴의 evs 에 적힌다(paint) — 이 턴이 그다음 창에서 또 고아가 되면 그 목록으로 다시 그린다(#5809).
          const wasLive = !!orphan.t.live;
          for (const o of orphan.evs) paint(rec, o);
          orphan.t.root.remove(); recs.splice(recs.indexOf(orphan), 1);
          if (savedCur === orphan) cur = rec;
          if (wasLive) { view.running(rec.t); continue; }   // 도는 턴은 마감하지 않는다
        }
        view.settle(rec.t);
      }
      cur = savedCur && recs.includes(savedCur) ? savedCur : cur;
      loadedFrom = chunk.from;                  // 서버가 맞춘 경계(요청한 from 이 줄 중간이면 다음 줄부터)
      olderBar();
    });
    for (let i = olderOps.length - 1; i >= 0; i--) olderOps[i]();
    trailResults(olderResults);   // 오류 표시는 **항목이 다 들어간 뒤** 얹는다(id 로 찾으므로 순서가 뒤집히면 못 찾는다)
    return true;
  }

  // 폴링 — 도는 중이면 촘촘히, 아니면 느슨히. 탭이 숨어 있으면 건너뛴다.
  function schedule(): void {
    if (destroyed || !src) return;
    if (pollTimer) clearTimeout(pollTimer);
    poking = false;                           // 타이머를 걷었으면 «깨워 둠» 도 함께 푼다(아래 조기반환 포함)
    //  ⚠ **죽은 세션에는 촘촘한 주기를 쓰지 않는다**(#1631, 2026-08-31 실측). `running` 은 대화 파일이 자라는 것으로
    //   마감되는데, 대화가 **한 번도 없었던** 세션은 그 마감 경로(아래 `running && cur && !dead()`)에 애초에 못 들어간다
    //   — `cur` 이 없기 때문이다. 그래서 즉사한 세션의 화면이 404 를 초당 1.4회로 **영원히** 되물었다
    //   (8초에 11회·콘솔 에러 200+ 누적). 살아 있지 않으면 촘촘할 이유가 없다.
    let ms = src.kind === 'log' ? (running && !dead() ? POLL_LOG_LIVE_MS : POLL_LOG_MS) : (running && !dead()) ? POLL_RUN_MS : POLL_IDLE_MS;
    //  ★ 대화창이 **가려져 있으면**(터미널을 보는 중) 촘촘히 읽지 않는다(2026-09-08 실측, #3656). 박스 세션의 폴 한 번은
    //   매니지드에서 멤버 실행환경 exec(stat·구간읽기) 이고, 도는 중 0.7초 주기는 노드에 초당 ~4회 runsc exec 를 걸어
    //   2vCPU 노드를 포화시켰다 — 사람은 그 순간 터미널로 같은 스트림을 보고 있었다. 가려진 동안은 유휴 주기로 두고,
    //   다시 대화창을 열면 setMode 가 pokePoll 로 그 자리에서 따라잡는다(읽던 화면을 뺏지 않는다).
    if (mode === 'term' && src.kind === 'box') ms = Math.max(ms, POLL_IDLE_MS);
    //  ★ #3699 — 서버가 밀어 주고 있으면 되묻기는 **안전망**으로 물러난다(자원 절감은 여기서 나온다).
    //   통보가 오면 그 자리에서 pokePoll 이 읽으므로 체감은 오히려 빨라진다. 안 늦추고 통보만 더하면
    //   왕복이 늘 뿐이고, 통보 없이 늦추기만 하면 대화가 느려진다 — 둘은 같이 가야 뜻이 있다.
    if (watchLive && src.kind === 'box') ms = Math.max(ms, POLL_SAFETY_MS);
    //  #4794 — 하네스가 그렸고 보낸 말이 «들어갔나»(에코)만 남았으면 촘촘히 읽는다 — 터미널로 넘기는 때가 이 읽기에 걸려 있다.
    //   되살린 세션은 기록의 마지막 줄이 오래돼 «도는 중» 이 첫 폴에서 접히고(poll 의 120초 유예) 3초 주기로 물러나며,
    //   통보(watchLive)는 새 컨테이너의 감시자가 서기 전엔 안 온다. 길어야 유예(8초)라 위 두 절감의 범위 밖이다.
    if (termWarm?.painted && deliveryPending() && src.kind === 'box') ms = Math.min(ms, POLL_RUN_MS);
    //  점검 3-12 — 셸 목록 밖의 화면이 못 읽는 기록을 유예(MISSING_GRACE 번) 넘게 받았으면 안전망 주기로만 묻는다(통보 · pokePoll 은 그대로 깨운다).
    if (opts.slowOnMissing && missing >= MISSING_GRACE) ms = Math.max(ms, POLL_SAFETY_MS);
    //  죽은 세션에는 **애초에 물을 것이 없다.** 중앙 기록은 더 안 늘고(옛 조건), 박스 파일은 대화가
    //   한 번도 없었으면(loadedTo === 0) 그 파일이 **생길 일 자체가 없다** — 세션이 죽었으니까.
    //   그런데도 3초마다 물어서 404 를 영원히 하나씩 뱉었다(#1631, 2026-08-31 실측: 즉사한 리브 세션 화면).
    //   ⚠ catch 의 notYet 이 `st === 404 && src.kind === 'box'` 를 **조건 없이** '아직 없음' 으로 봐 실패
    //    카운터를 리셋한다 — 그래서 기존 실패 경로로는 절대 멈추지 않는다. 여기서 끊어야 한다.
    //   ⚠ 영구 정지가 아니다: 죽었다는 판정은 **틀릴 수 있다**(3초 스냅샷 지연을 죽음으로 읽은 #2108).
    //    되살아나면 update() 가 다시 켠다(아래 wasDead 전이).
    //   예외는 boxLater 하나다(#6827). 그 컴퓨터가 잠깐 답하지 못한 것이라 더 물어보되, 스무 번이면 그만둔다(backToBox).
    if (dead() && !running && (src.kind === 'log' || loadedTo === 0) && !boxLater) return;
    pollTimer = window.setTimeout(() => { void poll(); }, ms);
  }
  /** 지금 읽어 오라 — 실시간 층(#2055)·대화 파일 통보(#3699)가 '파일이 자랐다'고 알려 줄 때. 몰아치면 한 번으로 합친다. */
  function pokePoll(): void {
    if (destroyed || !src) return;
    //  ★ 이미 깨워 뒀으면 **다시 미루지 않는다**(#3699). 종전엔 부를 때마다 타이머를 새로 걸었는데,
    //   통보가 120ms 보다 촘촘히 오면 읽는 시각이 매번 뒤로 밀려 **영영 안 읽는다**. 합치는 것과
    //   미루는 것은 다르다 — 여기서 필요한 것은 «120ms 안에 한 번» 이지 «마지막 통보로부터 120ms» 가 아니다.
    if (poking) return;
    poking = true;
    missing = 0;                              // 파일이 자랐다는 통보 — 다시 촘촘히 묻는다
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = window.setTimeout(() => { poking = false; void poll(); }, 120);
  }
  let fails = 0;
  const LAG_NOTE = '진행 상황을 받지 못하고 있습니다. 다시 연결하는 중…';
  let lagging = false;                        // 위 안내를 세웠다 — 다시 읽히면 걷는다(#6827 — 종전엔 읽힌 뒤에도 남았다)
  let boxLater = false;                       // 그 컴퓨터가 잠깐 답하지 못해 중앙 기록으로 보이는 중이다(openInner)
  let boxTries = 0;
  /** 중앙 기록으로 물러나 있던 화면이 그 컴퓨터를 다시 물어본다(#6827). 두 자리의 오프셋은 같은 원문의 바이트라 읽던 자리부터 잇는다(adoptRevivedId 와 같다). */
  async function backToBox(): Promise<void> {
    const at = loadedTo;
    try {
      await rawGet(srcPath({ kind: 'box', id: target.id }, { from: at }));
      if (destroyed || !boxLater || !src || src.kind !== 'log' || loadedTo !== at) return;
      adoptedLog = { src, to: at }; adoptMiss = 0; boxLater = false;
      src = { kind: 'box', id: target.id };
    } catch (e: any) { if (!passing(e) || ++boxTries >= 20) boxLater = false; }   // «없다» 고 답했거나 오래 답이 없다 — 중앙 기록을 그대로 쓴다
  }
  async function poll(): Promise<void> {
    if (destroyed || !src) return;
    if (document.hidden) { schedule(); return; }
    if (opening) { schedule(); return; }      // 기록을 다시 여는 중 — 그 읽기가 그린다(겹쳐 읽으면 같은 줄이 두 번 선다, 아래 ★)
    if (boxLater) { await backToBox(); if (destroyed || !src) return; }
    const src0 = src, from0 = loadedTo;
    try {
      let c = await rawGet(srcPath(src, { from: loadedTo }));
      fails = 0; missing = 0;
      if (destroyed) return;
      if (lagging) { lagging = false; if (view.noteEl.textContent === LAG_NOTE) view.setNote(''); }
      //  ★ 겹친 읽기는 버린다(#4794 시험 W26 이 드러냄). 깨운 읽기(pokePoll — 통보 · 하네스가 그린 순간)는 도는 읽기를 기다리지 않아
      //   같은 자리부터 두 번 읽을 수 있고, 둘 다 그리면 같은 줄이 두 번 선다(보낸 말이 두 번 보였다). 이 읽기가 도는 사이 다른 읽기가
      //   그 자리를 이미 그렸으면(오프셋·지켜보는 곳이 움직였다) 이 답은 낡았다. 다만 이 답에 **더 새 줄**이 실려 있었을 수 있다 —
      //   버리되 곧 다시 읽는다(통보가 살아 있으면 다음 주기는 30초 뒤다). 지켜보는 곳까지 보는 이유: 갈아탄 뒤 옛 곳의 답을 새 곳에 그리면
      //   새 곳의 첫 읽기가 엉뚱한 오프셋에서 시작한다.
      if (src !== src0 || loadedTo !== from0) { pokePoll(); return; }
      if (adoptedLog && src.kind === 'box') adoptedLog = null;   // #6165 — 이어받은 새 세션의 박스 경로가 읽혔다 — 물러날 자리는 더 필요 없다
      //  #6520 — 이 세션의 AI 가 바뀌었다(이 화면 · 다른 창 · 다른 기기에서 골랐다). 새 AI 의 기록에는 앞 대화가 옮겨져 있어, 압축처럼 이어 붙이면
      //   같은 말이 두 번 선다. 비우고 그 기록을 처음부터 연다.
      if (c.harness && curHarness && c.harness !== curHarness) {
        const note = switching ? view.noteEl.textContent || '' : '';   // «옮기고 있어요» 는 새 AI 가 열릴 때까지 남긴다(open 이 안내를 비운다)
        clearAll(); await open();
        if (note && switching && !destroyed) view.setNote(note);
        return;
      }
      if (src.kind === 'box' && c.uuid && curUuid && c.uuid !== curUuid) {
        // 맥락 압축 — 박스가 새 uuid 의 새 파일로 넘어갔다. 화면을 비우지 않는다(지금까지가 곧 '압축 전 대화'다). 새 파일을 0 부터 이어 읽는다 —
        //  그 첫 줄(compact_boundary + 요약)이 곧 구분선으로 그려진다.
        curUuid = c.uuid; loadedTo = 0; carry = '';
        ctx = ctxNew(); view.idle(null);   // #4707 — 새 기록(압축·/clear)은 문맥을 새로 센다. 지난 파일의 «쉬는 동안의 안내» 는 걷는다.
        c = await rawGet(srcPath(src, { from: 0 }));
        if (destroyed) return;
        if (src !== src0 || loadedTo !== 0) { pokePoll(); return; }   // 그새 다른 읽기가 새 파일을 그렸다 — 위 ★ 와 같다
      } else if (c.bytes < loadedTo) {     // 같은 파일이 줄었다(교체됨) — 처음부터 다시
        clearAll(); await open(); return;
      }
      if (!curHarness && c.harness) curHarness = c.harness;
      if (!curUuid && c.uuid) { curUuid = c.uuid; oldestUuid = c.uuid; }   // 열 때는 파일이 없었다가 지금 생겼다
      if (loadedTo === 0 && c.from === 0 && c.prev && !oldestPrev && oldestUuid === c.uuid) { oldestPrev = c.prev; olderBar(); }
      if (c.text) {
        view.list.querySelector('.sc-empty')?.remove();   // 파일이 생겼다 — '아직 없음' 안내는 물러난다
        const wasRunning = running;
        applyText(c.text);
        loadedTo = c.to;
        if (running && cur) { if (!wasRunning || !cur.t.live) view.running(cur.t); view.busy(true); }
        if (!running) { if (cur) view.settle(cur.t); view.busy(false); }
        view.scroll(); paintState(); paintTitle();
      } else if (running && cur && !dead()) {
        // 새 줄이 없는데 도는 중 표시 — 마감 조건: 세션이 idle(하네스 보고) + 조용함. 유예는 소스별로 다르다.
        //  · 중앙 기록(노드 세션): 턴 경계로만 자라고 종료 표시가 안 담기므로(#1744), idle 이면 짧게(6초) 기다렸다 마감한다.
        //  · 박스 파일: 스트리밍이라 잠깐 조용할 수 있어 보수적으로 120초(터미널에서 Esc 했거나 죽은 경우 대비).
        const idle = !(target.raw?.working || target.raw?.agentState === 'busy');
        const graceMs = src.kind === 'log' ? 6_000 : 120_000;
        if (idle && Date.now() - lastLineAt > graceMs) { running = false; view.settle(cur.t); view.busy(false); paintState(); }
      }
    } catch (e: any) {
      fails++;
      const st = Number(e?.status);
      // '아직 없음'은 실패가 아니다 — 박스 파일은 첫 대화 뒤 생기고, 중앙 기록은 살아있는 세션이면 첫 턴이 끝나야 올라온다.
      const notYet = (st === 404 && src.kind === 'box') || ((st === 404 || st === 403) && src.kind === 'log' && !dead());
      //  셸 목록 밖의 화면(slowOnMissing)은 못 읽는 기록을 촘촘히 되묻지 않는다(점검 3-12) — 유예 뒤로는 안전망 주기로 물러난다(schedule).
      //   멈추지는 않는다: 뜨는 중인 세션은 403 · 404 가 «아직 없음» 이고(위 notYet), 매니지드 첫 부팅은 30초를 넘기기도 한다. 죽은 세션의 403 만 끝이다.
      if (opts.slowOnMissing && (st === 403 || st === 404)) {
        if (st === 403 && dead()) { src = null; return; }
        missing++;
      }
      //  #6165 — 이어받은 새 세션의 박스 경로가 거듭 «없다» 면(그 컴퓨터가 이 세션의 대화를 아직 못 찾는다) 이어받기 전에 읽던 중앙 기록으로
      //   돌아간다 — 읽던 자리 그대로. 다시 만든 화면이 열 때 하던 물러남(openInner 의 후보 순서)과 같다. 안 하면 이 화면은 404 만 되묻는다.
      if (adoptedLog && src.kind === 'box' && st === 404 && loadedTo === adoptedLog.to && ++adoptMiss >= 3) { src = adoptedLog.src; adoptedLog = null; fails = 0; }
      else if (notYet) { fails = 0; }
      else if (st === 409 && src.kind === 'box' && e?.message === 'node') {
        // 노드(그 컴퓨터) 세션(#1744) — 박스 경로는 영원히 409 다. 서버가 준 uuid(또는 행의 것)로 중앙 기록으로 갈아탄다. 모르면 멈춘다
        //  (update() 가 목록에서 uuid 를 가져오면 다시 연다). 종전엔 이 409 를 세 번 세고 '진행을 따라가지 못하고…' 를 영영 띄웠다.
        if (e?.uuid) nodeHint = { uuid: String(e.uuid), node: String(e.node || target.node || '') };
        const ls = logSrc();
        if (!ls) { src = null; return; }
        //  #6165 — 그 자리에서 이어받기 전에 이미 그려 둔 그 중앙 기록이면 읽던 자리에서 잇는다(adoptedLog 머리말 — 처음부터 읽으면 대화가 두 벌 선다).
        //  #6706 — 읽던 대화가 그대로 다른 컴퓨터로 갔을 때도 같다(대화 id 가 같다). 화면이 자리를 다시 묻기 전에 이 답이 먼저 올 수 있다.
        if ((adoptedLog && sameSrc(adoptedLog.src, ls) && loadedTo === adoptedLog.to) || (ls.kind === 'log' && ls.sid === curUuid && loadedTo > 0)) { src = ls; fails = 0; }
        else { src = ls; loadedFrom = loadedTo = 0; carry = ''; fails = 0; }   // 다른 파일 — 오프셋은 처음부터
        adoptedLog = null;
      }
      else if (st === 409 && src.kind === 'box' && e?.message) { src = null; return; }   // 못 읽는 하네스 — 더 안 묻는다(#1746)
      else if (fails === 3) { lagging = true; view.setNote(LAG_NOTE); }
    }
    warmSwitchIfDelivered();   // #4794 — 이 읽기로 «들어갔나» 가 바뀌었을 수 있다. 화면을 먼저 정해야 아래 주기가 그 화면에 맞는다
    schedule();
  }
  function clearAll(): void {
    recs.splice(0); cur = null; carry = ''; loadedFrom = loadedTo = 0; running = false; ctx = ctxNew(); view.idle(null); saidIds.clear();
    view.list.replaceChildren(); olderEl = null; olderAuto.watch(null); olderGen++; olderStalls = 0;
    trail?.clear();
  }

  // ── 보내기·키·이어받기 ──────────────────────────────────────────────────────────────
  async function sendPrompt(text: string, onSent?: () => void): Promise<void> {
    //  ★ #2439 ②③ — 멈춘 세션에 말을 걸면 **그것이 켜는 신호**다. 세션이 뜨는 시점이 «열어볼 때» 가 아니라
    //   «말을 걸 때» 가 된다(윤상민: "실제 뜨는 시점은 프롬프트를 보낸 시점이면 좋겠는데").
    //  #6895 — 컴퓨터를 바꾸는 중이거나 그 컴퓨터가 꺼져 있으면 되살리지 않는다. 서버가 받아 두었다가 이어 가는 자리에 전한다.
    if (!canType() && !moving() && !(canRevive() && serverKeeps())) {
      if (canRevive()) await reviveWithPrompt(text); else toast('끝난 세션입니다. [이어서 대화하기]로 새 세션을 열어 보내세요.');
      return;
    }
    // 낙관적으로 그리고 **서버 큐에 넣는다**(#1753). 배달자가 입력창을 확인하고 넣고 에코로 delivered 를 확정한다 —
    //  로그인·대화상자에 멈춘 세션이어도 유실되지 않고, 새로고침해도 큐에서 되살아난다. 미제출 Enter 재시도도 배달자 몫.
    view.removeOpening(); view.list.querySelector('.sc-empty')?.remove();
    const pd = addPending(text);
    view.scrollToBottom();
    pd.posting = true;
    try {
      const r = await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/prompt`, { method: 'POST', body: JSON.stringify({ text }) }) as { outbox_id?: number; transport?: string; fallback?: string; steered?: boolean; queued?: boolean };
      pd.posting = false;
      if (r?.outbox_id) pd.obId = Number(r.outbox_id);
      //  #5835 — 넣는 사이에 사람이 거뒀다(말풍선은 이미 걷고 글은 입력칸에 돌려줬다) — 방금 생긴 큐 행을 거둔다. 첨부는 돌려준 글에 꼬리로 들어 있다.
      if (pd.cancelled) { onSent?.(); if (r?.outbox_id) await cancelLateRow(target.id, Number(r.outbox_id)); return; }
      noteSubmitted(target.id);
      view.setNote('');
      if (!caps().read) {   // 큐엔 들어갔지만(배달자가 전달) 답은 여기 안 온다(파서 전) — 도는 척 두지 않고 그 자리에 말한다
        dropPending(pd);
        pd.state.textContent = ''; running = false; view.settle(pd.t); view.busy(false);
        view.setNote('보냈습니다. 이 AI의 답은 아직 여기에 표시되지 않습니다. 터미널에서 보세요.'); onSent?.();
        //  #4996 — 비켜 서 있었으면 답을 볼 곳은 터미널뿐이다 — 기다릴 말(에코)이 없으니 곧바로 넘긴다.
        if (moving()) return;   // #6706 — 아래와 같다
        if (yieldTerm && !modeChosen) setMode('term');
        else if (composeHeld) takeTermAfterHeld(null);   // #5809 — 쓰는 중이라 붙들어 둔 판에서 보냈다
        return;
      }
      // ⚠ 이 말은 **정말 다른 컴퓨터일 때만** 맞다.
      //  #5620 — 큐에 들어갔으면(queued) 그 컴퓨터로 간 것이 아니다 — 그때는 큐의 상태 줄(syncOutbox)이 사실을 말한다.
      if (remoteNode() && !r?.queued) pd.state.textContent = '그 컴퓨터로 전달했습니다. 답이 끝나면 여기에 보입니다.';   // 노드 세션(#1744): 큐 없이 곧장 넣었다
      // 어디를 지켜볼까 — 박스 파일, 노드면 중앙 기록(uuid 를 알 때만; 모르면 update() 가 가져올 때). ⚠ 노드에 박스 경로를 걸면 409 반복.
      if (!src) src = remoteNode() ? logSrc() : { kind: 'box', id: target.id };   // src 가 이미 정해졌으면 그대로(위 watch 주석)
      if (src) schedule();
      void syncOutbox();
      onSent?.();
      if (place?.guard?.overdue) { placeUntil = Date.now() + PLACE_SOON_MS; void askPlace(); }   // #6706 — 끊긴 컴퓨터의 세션에 말을 걸었다: 중앙이 이어받는다
      if (moving()) return;   // #6706 — 붙어 있는 것은 옛 자리의 터미널이다. 새 자리에서 뜨면 넘긴다(followPlace)
      //  #4996 — 다른 사람이 터미널을 쥐고 있어 대화창으로 비켜 서 있었다 — 말을 보냈으니 이제 터미널로(중간 과정은 터미널에서만 보인다).
      if (yieldTerm && !modeChosen) takeTermAfterSend(pd);
      //  #5809 — 넘길 때 쓰는 중이라 대화창에 붙들어 둔 판이었다 — 그 글을 보냈으니 이제 터미널로(이 말이 들어간 뒤).
      else if (composeHeld) takeTermAfterHeld(pd);
    } catch (e: any) {
      pd.posting = false;
      if (pd.cancelled) return;   // #5835 — 이미 거둔 말이다(글은 입력칸에 있다) — 실패를 또 말하지 않는다
      //  #5620 — 서버가 «멈춘 세션이라 넣지 않았다 — 되살리면 들어간다» 고 답했다(이 화면은 아직 살아 있다고 믿던 틈). 그 자리에서
      //   되살려 **이 말을** 넣는다 — 방금 그린 말풍선을 그대로 잇는다(같은 말이 두 개 서지 않게). 이미 되살리는 중이면 아래 실패 길로.
      if (stoppedCanRevive(e) && !reviving && !destroyed) { await reviveWithPrompt(text, pd); return; }
      //  #4850 — 도는 턴 뒤에서 기다리던 말이면 그 턴은 계속 돈다(도는 표시를 끄지 않는다). 말풍선은 붙듦을 놓고 그 자리에 실패를 남긴다.
      const behind = waitingBehind(pd);
      dropPending(pd);
      pd.state.remove();
      if (!behind) { running = false; view.settle(pd.t); view.busy(false); }
      view.error(pd.t, `보내지 못했습니다. ${e?.message || ''}`);
      view.input.value = text;               // 친 글은 돌려준다
      view.input.dispatchEvent(new Event('input'));   // #4695 — 돌려준 글도 세션별로 다시 기억한다
    }
  }
  // ── 보낸 말 거두기(#5835) ─────────────────────────────────────────────────────────────
  //  신고(상민님 2026-11-30): «대화창에서 프롬프트 입력하고 터미널로 넘어가기 전에 esc 로 프롬프트 취소하는 게 잘 안 먹는 것 같고, 터미널로
  //   넘어간 뒤에 esc 눌러서 취소하려 하면 다시 자동 send 가 돼서 esc 한 3~4번 눌러야 멈춰 — 사용자가 명시적으로 esc 누르는 경우 프롬프트 안 가게».
  //  원인 둘: ① 대화창의 Esc 는 pane 에 Escape 키만 보냈다 — 큐(아웃박스)의 행은 그대로라, 하네스가 뜨면 그 말이 들어갔다
  //   ② 터미널에서 제출 직후(제출 훅이 도는 동안) Esc 를 누르면 Claude Code 가 그 말을 입력칸에 되돌려 놓는데, 서버의 제출 지킴이가
  //   그것을 «미제출로 남은 글» 로 읽고 Enter 를 다시 눌렀다(행당 3번 — src/terminal/submit-check.ts).
  //  규칙: 사람이 명시로 거둔 말은 그 뒤로 들어가지 않는다 — 서버 큐의 행을 지운다(POST …/outbox/cancel · 배달자는 행이 없는 것을 보고 손을 뗀다).
  //   · 대화창의 Esc·멈춤('chat') — 아직 확인 안 된 내 말 전부. 아직 안 쳤으면 글을 입력칸에 돌려주고, 이미 AI 입력칸에 닿았으면(typed)
  //     Escape 도 보낸다(그 글은 터미널 입력칸에 남는다 — 여기 또 돌려주면 다시 보낼 때 두 번 들어간다).
  //   · 터미널에서 누른 Esc('term' — 액자가 알린다, lively-term-esc) — **이미 치기 시작한 말만**. 입력창을 기다리는 말(로그인 화면에서
  //     메뉴를 닫으려 누른 Esc)까지 지우면 사람의 말을 잃는다. Escape 자체는 사람이 이미 눌렀다.
  /** 아직 AI 가 받았다는 확인이 없어 거둘 수 있는 대기 말풍선. 실패·미확인 행은 제자리의 [지우기]가 맡는다. */
  const cancellable = (): Pending[] => pending.filter((p) => !p.cancelled && !p.cancelling && (p.obId ? !p.settled && p.status !== 'failed' && p.status !== 'sent' : !!p.posting));
  /** 넣는 사이에 거둔 말의 방금 생긴 큐 행을 거둔다 — 못 거두면 그 말은 들어간다. 조용히 넘기지 않는다(글은 이미 입력칸에 돌려줬다 — 다시 보내면 두 번 간다). */
  async function cancelLateRow(sessionId: string, id: number): Promise<void> {
    let ok = false;
    try { ok = (await cancelRows(sessionId, [id])).length > 0; } catch { ok = false; }
    if (!ok && !destroyed) toast('보내기를 취소하지 못했습니다. 글은 그대로 전달됩니다. 입력칸에 되돌려 놓은 글을 다시 보내면 두 번 전달됩니다.', true);
  }
  async function cancelRows(sessionId: string, ids: number[], typedOnly = false): Promise<Array<{ id: number; typed: boolean }>> {
    const r = await api(`/api/ui/terminal/sessions/${encodeURIComponent(sessionId)}/outbox/cancel`,
      { method: 'POST', body: JSON.stringify({ ids, ...(typedOnly ? { typed_only: true } : {}) }) }) as { cancelled?: Array<{ id: number; typed?: boolean }> };
    return (r?.cancelled || []).map((c) => ({ id: Number(c.id), typed: !!c.typed }));
  }
  /** 거둔 말풍선을 걷는다. giveBack = 그 글을 입력칸에 돌려준다(아직 AI 입력칸에 안 닿은 말). */
  function withdrawPending(pd: Pending, giveBack: boolean): void {
    pd.cancelled = true;
    //  이 말이 들어가길 기다려 터미널로 넘기려던 판이면 접는다 — 먼저 접어야 «기다릴 말이 없다» 로 읽혀 터미널로 넘어가지 않는다(deliveryPending).
    if (warmPrompt === pd) {
      endTermWarm(false); warmOwed = false; warmPrompt = null;
      if (mode === 'chat') modeChosen = true;   // 돌려 둔 글이 보이는 대화창에 머문다(undeliveredInPlace 와 같다)
    }
    const behind = waitingBehind(pd);
    if (!behind) { running = false; view.settle(pd.t); }
    dropPending(pd);
    pd.t.root.remove(); const ri = recs.findIndex((r) => r.t === pd.t); if (ri >= 0) recs.splice(ri, 1);
    if (cur?.t === pd.t) cur = null;
    if (!running && !pending.length) view.busy(false);
    if (!giveBack) return;
    const typing = view.input.value;
    view.input.value = typing.trim() ? `${pd.text}\n${typing}` : pd.text;   // 그새 쓰던 글이 있으면 그 앞에 — 어느 쪽도 잃지 않는다
    view.input.dispatchEvent(new Event('input'));
  }
  /** 아직 안 들어간 내 말을 거둔다. 돌려주는 값 = 거둔 것이 있나(있으면 대화창의 Esc 는 여기서 끝난다 — 도는 턴은 다음 Esc 가 멈춘다). */
  async function cancelUndelivered(from: 'chat' | 'term', by?: string): Promise<boolean> {
    if (destroyed) return false;
    const cand = cancellable();
    //  거두는 요청이 이미 나가 있다(Esc 를 연달아 눌렀다) — 이 Esc 도 그 거두기로 친다. 여기서 거짓을 주면 멈춤 길이 pane 에 Escape 를
    //   보낸다 — 아직 안 친 말이었으면 뜨는 중인 하네스의 신뢰·로그인 창이 그 키에 닫힌다(격리 리뷰).
    if (!cand.length) return from === 'chat' && pending.some((p) => p.cancelling);
    let n = 0; let typedN = 0;
    //  아직 서버에 넣는 중인 말(되살리는 중 · POST 중)은 큐 행이 없다 — 표식만 남기면 그 길이 넣지 않거나 넣자마자 거둔다(sendPrompt · reviveWithPrompt).
    if (from === 'chat') for (const pd of cand) if (!pd.obId) { withdrawPending(pd, true); n++; }
    const rows = cand.filter((p) => !!p.obId);
    if (rows.length) {
      let got: Array<{ id: number; typed: boolean }> = [];
      for (const p of rows) p.cancelling = true;
      try { got = await cancelRows(target.id, rows.map((p) => Number(p.obId)), from === 'term'); }
      catch (e: any) { if (from === 'chat') toast(`보내기를 취소하지 못했습니다. ${e?.message || ''}`.trim()); }
      finally { for (const p of rows) p.cancelling = false; }
      for (const c of got) {
        const pd = rows.find((p) => p.obId === c.id);
        if (!pd || !pending.includes(pd)) continue;
        //  터미널에서 끊은 말·이미 AI 입력칸에 닿은 말은 여기 돌려주지 않는다 — 그 글은 터미널 입력칸에 있다.
        withdrawPending(pd, from === 'chat' && !c.typed);
        n++; if (c.typed) typedN++;
      }
      //  이미 친 말이면 Escape 도 보낸다 — 그새 제출됐으면 그 턴을 끊는다(입력칸에만 있으면 아무 일도 없다). 안 친 말엔 보내지 않는다:
      //   뜨는 중인 하네스의 신뢰·로그인 창에 Escape 가 가면 그 창이 닫힌다.
      if (from === 'chat' && typedN && canKeys()) await sendKey('interrupt', true, by);
    }
    if (!n) return false;
    void syncOutbox();
    if (from === 'chat') {
      view.setNote(typedN ? '보내기를 멈췄습니다. 글이 이미 AI 입력칸에 들어가 있어 터미널 입력칸에 남아 있을 수 있습니다.' : '보내기를 취소했습니다. 쓰던 글은 입력칸에 되돌려 놓았습니다.');
      window.setTimeout(() => { if (!destroyed) view.setNote(''); }, typedN ? 6000 : 3500);
      try { view.input.focus({ preventScroll: true }); } catch { /* 가려진 입력칸 */ }
    }
    return true;
  }
  /** 돌던 턴을 멈춘다. */
  async function stopTurn(by: string): Promise<void> {
    //  #5835 — 아직 AI 에게 안 들어간 내 말이 있으면 Esc·멈춤은 **그 말을 거두는 것**이다(Claude Code 도 Esc 가 대기 중인 말부터 입력칸으로 되돌린다).
    //   종전엔 여기서 pane 에 Escape 만 보냈다 — 하네스가 아직 뜨는 중이면 그 키는 갈 곳이 없고, 큐는 그대로라 말은 결국 들어갔다.
    if (await cancelUndelivered('chat', by)) return;
    if (canKeys()) { await sendKey('interrupt', false, by); return; }
    view.setNote('멈출 답변이 없습니다.');
    window.setTimeout(() => { if (!destroyed) view.setNote(''); }, 2500);
  }
  // 동작(승인·거부·중단)을 보낸다 — 어느 키인지는 서버의 하네스 어댑터가 정한다(#1746). 대신 못 누르는 하네스면 서버가 409 로 말한다.
  async function sendKey(action: 'approve' | 'deny' | 'interrupt', quiet = false, by?: string): Promise<void> {
    try {
      await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/keys`, { method: 'POST', body: JSON.stringify({ action, by }) });
      if (action !== 'interrupt') noteSubmitted(target.id);
      if (quiet) return;
      view.setNote(action === 'interrupt' ? '멈추라고 보냈습니다.' : action === 'deny' ? '질문을 취소했습니다.' : '기본 답을 골랐습니다.');
      window.setTimeout(() => { if (!destroyed) view.setNote(''); }, 2500);
    } catch (e: any) { if (!quiet) view.setNote(e?.message || '키를 보내지 못했습니다.'); }
  }
  /**
   * 멈춘 세션에 **말로** 말을 걸었다 (#2439 ②③) — 되살리고, 그 말을 되살아난 세션의 첫 지시로 넘긴다.
   *
   *  순서가 중요하다: 되살리기 → **말 전달** → 화면 이동. 옮겨 간 뒤에 넣으면 이 컴포넌트가 destroy 된 뒤라
   *  실패해도 아무도 모른다. 그래서 resumeSession 의 `beforeRoute` 훅에서 보낸다.
   *
   *  전달은 종전 프롬프트 통로(`POST …/prompt`)를 그대로 쓴다 — 되살아난 세션의 하네스 입력창이 아직 안 떴어도
   *  서버 아웃박스가 들고 있다가 넣는다(#1753). 여기서 «떴는지» 를 화면이 판정하지 않는다.
   *  그리고 `rememberFirstPrompt` 로 새 세션 화면이 그 말을 낙관적으로 그리게 한다 — 옮겨 가는 순간 방금 친
   *  말이 사라지면 사람은 그게 갔는지 알 수 없다.
   *
   *  ★ #3891 — **어느 칸에서 끊겨도 친 말을 잃지 않는다.** 실측(2026-09-11 08:45Z 매니지드): 롤이 복원 요청을 중간에
   *   잘랐는데 종전 화면은 그 실패를 삼키고 «세션을 이어서 여는 중…» 에 멈췄다 — 보낸 말은 한 번도 안 갔고, 서버엔
   *   이미 뜬 세션이 따로 남아 사이드바에 같은 세션이 두 줄 섰다(아래 catch 는 resumeSession 이 오류를 삼켜 닿지 않았다).
   *   · 복원이 끝내 실패 → 여기 남는다: 말풍선에 «못 보냈다» · 친 글은 입력칸으로 · 도는 표시를 내린다.
   *   · 복원은 됐는데 말 전달만 실패 → **그래도 옮겨 간다**(여기 남으면 두 줄·갇힘이 그대로다). 그 글은 옮겨 간
   *     화면의 입력칸에 돌려 둔다. 전달을 다시 쏘지는 않는다 — 응답만 잃은 경우 같은 말이 두 번 들어간다.
   *   · 되살리는 중에 또 보내면 **이 화면에서는** 복원을 하나 더 띄우지 않는다 — 친 글은 입력칸에 돌려준다.
   *     (다른 탭·액자·대기 지시의 [강제로 되살리기]처럼 다른 자리에서 같은 세션 복원이 겹치는 것은 서버가 한 줄로
   *     세워 막는다 — routes.ts restoreSerial. 이 깃발은 이 화면의 재전송만 맡는다.)
   */
  let reviving = false;
  //  #4996 — 이 화면이 같은 id 로 되살린 시각. 그 뒤 잠깐 동안 목록이 실어 오는 «중단됨» 행은 되살리기 **전** 사실이다(목록 반영은
  //   최대 8초 늦다 — v2/main.ts seedCreated 머리말). 그 행을 그대로 받으면 방금 붙인 터미널을 다시 잃는다. 정말 죽었으면 액자가 알린다(#3847).
  let revivedAt = 0;
  const REVIVE_TRUST_MS = 30_000;
  const aliveRow = (t: SessionChatTarget): SessionChatTarget =>
    ({ ...t, alive: true, stateKey: 'idle', raw: { ...(t.raw || {}), restorable: false, endNote: null, observed: true } });
  /** #6165 이 화면이 새 id 를 그 자리에서 이어받을 수 있나 — 겉을 맞춰 줄 호출자가 있다(onRekeyed). */
  const adoptableHere = (): boolean => !!opts.onRekeyed && inPlaceOk();
  /** 이 화면이 다시 만들어지지 않고 되살아난 세션을 이어 갈 수 있나. */
  const inPlaceOk = (): boolean => !destroyed;
  //  #6165 — 이어받기 전에 그려 둔 중앙 기록의 자리. 새 세션의 박스 경로가 «그 컴퓨터 것»(409 node)이라고 답해 중앙 기록으로 물러날 때,
  //   같은 기록이면 처음(0)부터가 아니라 여기서 잇는다(poll) — 처음부터 다시 읽으면 화면의 대화가 한 벌 더 선다.
  let adoptedLog: { src: Source; to: number } | null = null;
  let adoptMiss = 0;   // 이어받은 뒤 새 박스 경로가 «없다»(404) 고 답한 수 — 세 번이면 읽던 중앙 기록으로 돌아간다(poll)
  /**
   * #6165 되살리기가 만든 **새 세션 id 를 이 화면이 이어받는다** — 같은 대화를 잇는 새 박스다(서버가 `--resume` 으로 띄웠다).
   *  화면의 대화 · 스크롤 · 보낸 말풍선은 그대로 두고 «어느 세션인가» 만 바꾼다. 그 뒤는 같은 id 로 되살아난 판과 같다(reviveInPlace).
   *   · 행(target) — 새 id. 복원 응답의 전문을 얹는다(곧 목록 갱신이 정본 행을 실어 온다 — update).
   *   · 세션 상태 통로(대화 파일 통보 · «다 쳤다») — 새 id 로 다시 건다.
   *   · 지켜볼 기록 — 새 세션의 박스 경로. **읽던 자리(loadedTo)는 그대로다**: 같은 대화 파일이고, 중앙 기록은 그 파일을 바이트 그대로 올린 것이라
   *     자리가 같다. 파일이 다르면 폴링이 알아챈다(줄었으면 처음부터 다시 · 대화 id 가 바뀌었으면 새 파일로 — poll).
   *   · 겉(주소 · 탭 · 목록 · 곁칸) — 호출자가 맞춘다(onRekeyed). 화면은 다시 그리지 않는다.
   */
  function adoptRevivedId(newId: string, row: unknown): boolean {
    const oldId = target.id;
    //  겉부터 맞춘다 — 못 맞추면(false · 던짐) 이 화면은 **아무것도 바꾸지 않은 채** 종전 길로 간다(알림 + onResumed — 옮겨 간 화면이 첫 지시를 받는다).
    //   먼저 바꾸고 나서 못 맞추면 셸이 이 화면을 부수고 다시 그리는데, 그 화면은 방금 보낸 말을 모른다(격리 리뷰).
    try { if (opts.onRekeyed?.(oldId, newId, row) === false) return false; } catch { return false; }
    moveComposeDraft(oldId, newId, view.input.value);   // #6591 — 쓰던 글도 새 id 로(저장 자리가 세션 id 다)
    const more = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    //  노드 좌표는 **새 박스가 뜬 자리**다(복원 응답의 node — 그 컴퓨터면 {id,…}, 중앙이면 없음). 옛 행의 좌표를 물려 쓰면, 그 컴퓨터에 있던
    //   세션을 중앙에서 이은 판(또는 그 반대)에서 터미널이 엉뚱한 자리로 붙는다. 중앙 기록 좌표(logNode)는 옛 좌표를 굳혀 둔다 —
    //   그 기록은 옛 좌표 아래에 있고, 박스 경로가 막혔을 때 물러날 자리다(adoptedLog).
    const nd = more.node;
    const newNode = nd && typeof nd === 'object' ? (String((nd as { id?: unknown }).id || '') || null) : nd ? String(nd) : null;
    const keepLogNode = target.logNode ?? nodeHint?.node ?? target.node ?? '';
    target = { ...target, id: newId, node: newNode, logNode: keepLogNode, raw: { ...(target.raw || {}), ...more, id: newId } };
    head.dataset.sid = newId;
    offEvents(); offEvents = onSessionEvents(newId, onSessEvent, { anchor: wrap });
    watchLive = false;   // 새 세션의 감시자는 아직 안 섰다 — 설 때 통로가 알린다(transcript.watch). 그때까지 안전망 주기로 늦추지 않는다
    if (src) {
      adoptedLog = src.kind === 'log' ? { src, to: loadedTo } : null; adoptMiss = 0;
      src = { kind: 'box', id: newId };
      missing = 0; fails = 0;
    }
    //  머리줄 [붙은 앱] — 그 문은 세션마다 붙은 목록을 지켜본다. 새 세션의 목록으로 다시 건다(셸은 위에서 이미 새 id 를 안다).
    if (appDoor && appGoBtn) { offAppDoor?.(); offAppDoor = appDoor.watch(paintAppDoor); }
    return true;
  }
  /** #4996 같은 id 로 되살아났다 — 화면을 다시 만들지 않고 여기서 이어 간다(resumeSession stayIfSame 머리말).
   *  다시 마운트된 화면이 하던 일(#4794)을 그대로 한다: 보낸 말풍선을 «전달 대기» 로 · 그 말이 들어가야 넘긴다(warmPrompt) ·
   *  터미널은 숨긴 채 먼저 붙인다(warmOwed → applyRow 가 startTermWarm). */
  function reviveInPlace(pd: Pending | null, toTerm = false): void {
    revivedAt = Date.now();
    goneByFrame = false; goneCanRestore = false; termGoneN = 0; deadFooterOn = false;
    //  죽은 박스에 붙어 있던 액자는 걷는다 — 되살린 박스엔 새 액자가 붙는다(다시 마운트된 화면과 같다).
    if (termFrame) { termFrame.remove(); termFrame = null; termReady = false; termQueue = []; noteAsk(target.id, null); emitView(); }
    composeHeld = false;
    //  ★ #6165 — **말 없이 되살린 판**(터미널을 골랐다 · 액자가 «없다» 고 알려 자동으로 되살렸다 · 질문 카드에서 다시 열었다 · [이어서 대화하기]).
    //   종전엔 이 판들이 전부 탭을 통째로 다시 그렸다(resumeSession → onResumed). 이제 그 자리에서 살아 있는 세션으로 바꾼다:
    //   대화창을 보고 있었으면 터미널을 숨겨 붙였다가 하네스가 그린 순간 넘기고(#4794 — 기다릴 말이 없으니 그린 때가 곧 넘길 때다),
    //   터미널을 보고 있었으면(사람이 [터미널로] 를 골랐다) 새 박스의 액자를 그 자리에 붙인다.
    //   자동 복원 걸쇠(resumeAuto — 한 화면에서 한 번)도 푼다: 이 화면이 이어서 살므로 다음에 또 꺼지면 다시 되살릴 수 있어야 한다
    //   (연쇄는 화면을 넘는 창 · 상한 autoResumeAllowed 가 막는다).
    if (!pd && toTerm) {
      resumeAuto = false;
      modeChosen = false; warmPrompt = null; warmTyped = false;
      view.setNote(''); view.setFooter(null);
      warmOwed = mode !== 'term';
      applyRow(aliveRow(target));
      reattachTermHere();
      return;
    }
    //  #5835 — 되살리는 사이에 사람이 그 말을 거뒀다(pd 없음): 세션은 다시 떴지만 넣을 말이 없다. 돌려 둔 글이 보이는 대화창에 머문다.
    if (!pd) { modeChosen = true; warmPrompt = null; warmOwed = false; applyRow(aliveRow(target)); return; }
    modeChosen = false;   // 말을 보냈다 = 하네스가 뜨면 터미널로(다시 마운트된 화면은 늘 이 값으로 섰다)
    view.setNote('');
    pd.state.textContent = QSTATE_TEXT.queued;
    //  #6165 — 터미널을 보던 중에 되살린 판([이어서 열기] 를 누른 살아 있다고 알려진 세션)은 숨겨 붙일 일이 없다 — 그 자리에 새 액자를 붙인다.
    warmPrompt = pd; warmTyped = false; warmOwed = mode !== 'term';
    applyRow(aliveRow(target));
    reattachTermHere();
  }
  /** #6165 터미널을 보던 화면이 그 자리에서 되살렸다 — 위에서 걷은 액자 자리에 되살아난 박스의 액자를 붙인다(안 붙이면 빈 터미널 칸만 남는다). */
  function reattachTermHere(): void {
    if (mode !== 'term' || termFrame || !hasTerm()) return;
    ensureTermFrame();
    termHost.hidden = false;
    emitView();
  }
  /** #4996 되살렸는데 그 말만 못 넣었다 — 다시 마운트된 화면의 «못 간 글» 갈래(opts.draft)와 같다: 말풍선을 걷고 입력칸에 돌려 두고 대화창에 머문다. */
  function undeliveredInPlace(pd: Pending, text: string): void {
    endTermWarm(false); warmOwed = false; warmPrompt = null;
    modeChosen = true;   // 돌려 둔 글이 보이는 대화창에 머문다 — 목록 갱신의 자동 되돌리기가 터미널로 가져가지 않게
    dropPending(pd);
    pd.state.remove(); running = false;
    view.settle(pd.t); view.busy(false);
    view.error(pd.t, '보내지 못했습니다. 세션은 다시 열었지만 글을 전달하지 못했습니다. 쓴 글은 입력칸에 되돌려 놓았습니다.');
    giveBack(text);
  }
  /** 못 간 글을 입력칸에 돌려준다 — 그사이 쓰던 글이 있으면 그 앞에 붙인다(종전엔 그때 못 간 글을 버렸다, #6591). */
  function giveBack(text: string): void {
    view.input.value = view.input.value.trim() ? `${text}\n${view.input.value}` : text;
    view.input.dispatchEvent(new Event('input'));
  }
  /** #6591 되살리는 동안 이어서 보낸 말들 — 앞의 말이 들어간 뒤 순서대로 넣는다(deliverReviveLater). */
  const reviveLater: Array<{ text: string; pd: Pending }> = [];
  /** 줄 선 말을 되살아난 세션에 넣는다. 하나라도 못 넣으면 거기서 멈추고 **남은 글을 돌려준다**(순서를 뒤집지 않는다). */
  async function deliverReviveLater(newId: string): Promise<string> {
    while (reviveLater.length) {
      const { text, pd } = reviveLater[0]!;
      if (pd.cancelled) { reviveLater.shift(); continue; }   // 사람이 거둔 말(글은 이미 입력칸에 있다)
      try {
        const r = await api(`/api/ui/terminal/sessions/${encodeURIComponent(newId)}/prompt`, { method: 'POST', body: JSON.stringify({ text }) }) as { outbox_id?: number };
        pd.posting = false; reviveLater.shift();
        if (!pd.cancelled) noteSubmitted(newId);
        if (r?.outbox_id) pd.obId = Number(r.outbox_id);
        if (pd.cancelled) { if (r?.outbox_id) await cancelLateRow(newId, Number(r.outbox_id)); } else pd.state.textContent = '전달 대기 중입니다. AI 입력창이 열리면 전달됩니다';
      } catch { return takeReviveLater(); }
    }
    return '';
  }
  /** 줄 선 말풍선을 걷고 그 글을 한 덩이로 돌려준다(없으면 빈 글). */
  function takeReviveLater(): string {
    const left = reviveLater.splice(0).filter((x) => !x.pd.cancelled);
    for (const { pd } of left) { pd.posting = false; dropPending(pd); pd.state.remove(); view.settle(pd.t); view.error(pd.t, '보내지 못했습니다. 쓴 글은 입력칸에 되돌려 놓았습니다.'); }
    return left.map((x) => x.text).join('\n');
  }
  async function reviveWithPrompt(text: string, drawn?: Pending): Promise<void> {
    const inQueue = !!drawn?.obId;   // 이미 서버의 줄에 있는 말이다(바꾸지 못하고 끝난 뒤 — backHere). 다시 넣지 않고, 되살린 자리에서 그 줄을 전하게 한다
    if (reviving) {
      //  #6591 — 되돌려 보내지 않고 줄을 세운다. 종전엔 입력칸으로 튕기고 알림만 띄웠는데, 곧 화면이 터미널로 넘어가며 그 글이 가려졌다.
      const later = drawn ?? addPending(text);
      later.posting = true;
      later.state.textContent = '세션을 다시 열고 있습니다. 열리면 앞의 글에 이어 전달합니다.';
      reviveLater.push({ text, pd: later });
      view.scrollToBottom();
      return;
    }
    reviving = true;
    view.removeOpening(); view.list.querySelector('.sc-empty')?.remove();
    //  #5620 — 보통 보내기가 그린 말풍선(drawn)이 있으면 그것을 잇는다 — 서버가 «멈춘 세션» 이라고 돌려보낸 말이다.
    const pd = drawn ?? addPending(text);
    pd.posting = true;   // #5835 — 되살리는 동안 Esc 로 거둘 수 있다(아래 beforeRoute 가 그 표식을 보고 넣지 않는다)
    //  #4695 T5 — 하네스 종료 규칙이 끈 세션에 말을 걸면 여기로 온다(컨테이너 → tmux → 하네스 이어 열기 → 전달). 운영 p50 약 5초다.
    //  꺼져 있는 격리 실행(#6707)은 가상 머신부터 켠다.
    const asleep = target.raw?.node?.online === false && String(target.raw.node.id).startsWith('guest-');
    pd.state.textContent = asleep ? '그 컴퓨터에서 세션을 실행할 준비를 하고 있습니다. 끝나면 이 글을 전달합니다. 보통 30초 걸립니다.' : 'AI를 다시 실행하고 있습니다. 실행되면 이 글을 전달합니다. 보통 5초 걸립니다.';
    view.scrollToBottom();
    let routed = false;
    //  줄 선 말을 넣고, 못 넣은 글은 사람이 보는 입력칸으로 — 이 화면이 이어 가면 여기, 옮겨 가면 그 화면(kept = 이미 그리로 보낸 글).
    const sendLater = async (newId: string, stay: boolean, kept: string): Promise<void> => {
      const queued = reviveLater.length > 0;
      const left = await deliverReviveLater(newId);
      if (queued && stay && !destroyed) void syncOutbox();   // 방금 넣은 말풍선을 서버 큐 행에 잇는다
      if (!left) return;
      if (stay) { modeChosen = true; giveBack(left); } else rememberUnsentDraft(newId, [kept, left, kept ? '' : view.input.value].filter((x) => x.trim()).join('\n'));
    };
    try {
      routed = await resumeSession(null, {
        canRestore: true,
        stayIfSame: true,
        onRetry: () => { if (!destroyed) pd.state.textContent = '연결이 잠깐 끊겨 다시 여는 중…'; },
      }, async (newId, stay) => {
        //  #4996 — 같은 id 로 되살아났으면 이 화면이 그대로 이어 간다(reviveInPlace) — 옮겨 갈 화면에 첫 지시를 맡기지 않는다.
        //  #5835 — 되살리는 사이에 사람이 이 말을 거뒀다(Esc) — 세션은 다시 떴지만 **이 말은 넣지 않는다.** 글은 이미 입력칸에 돌려줬다
        //   (옮겨 가는 판이면 옮겨 간 화면의 입력칸으로 — opts.draft).
        if (pd.cancelled) { if (stay) reviveInPlace(null); else rememberUnsentDraft(newId, text); await sendLater(newId, stay, stay ? '' : text); return; }
        if (stay) reviveInPlace(pd); else rememberFirstPrompt(newId, text);
        try {
          const r = inQueue ? null : await api(`/api/ui/terminal/sessions/${encodeURIComponent(newId)}/prompt`, { method: 'POST', body: JSON.stringify({ text }) }) as { outbox_id?: number };
          pd.posting = false;
          if (r?.outbox_id) pd.obId = Number(r.outbox_id);
          //  #5835 — 넣는 사이에 거뒀다 — 방금 생긴 큐 행을 거둔다. 옮겨 가는 판이면 그 화면이 간 것처럼 그리지 않게 첫 지시도 걷는다.
          if (pd.cancelled) {
            if (!stay) { takeFirstPrompt(newId); rememberUnsentDraft(newId, text); }
            if (r?.outbox_id) await cancelLateRow(newId, Number(r.outbox_id));
            await sendLater(newId, stay, stay ? '' : text);
            return;
          }
          noteSubmitted(newId);
          //  #4996 — 그 자리에서 이어 가는 화면은 이 말을 서버 큐 행에 잇고(대기·실패·다시 보내기 줄) 지켜볼 곳을 정해 읽기를 건다 —
          //   보통 보내기(sendPrompt)와 같다. 다시 마운트되던 시절엔 새 화면의 open() 이 syncOutbox 로 이 일을 했다.
          if (stay && !destroyed) {
            if (!src) src = remoteNode() ? logSrc() : { kind: 'box', id: target.id };
            if (src) schedule();
            void syncOutbox();
          }
          await sendLater(newId, stay, '');
        } catch (e: any) {
          pd.posting = false;
          if (pd.cancelled) { if (!stay) { takeFirstPrompt(newId); rememberUnsentDraft(newId, text); } await sendLater(newId, stay, stay ? '' : text); return; }   // #5835 — 이미 거둔 말
          const all = [text, takeReviveLater()].filter(Boolean).join('\n');   // 뒤의 말만 먼저 보내지 않는다(순서)
          if (stay) { undeliveredInPlace(pd, all); return; }
          takeFirstPrompt(newId);              // 안 간 말을 간 것처럼 그리지 않는다
          rememberUnsentDraft(newId, [all, view.input.value].filter((x) => x.trim()).join('\n'));   // 그사이 쓰던 글도 함께 · 옮겨 간 화면의 입력칸으로(opts.draft)
          toast(`세션은 열었지만 보낸 글을 전달하지 못했습니다. 입력칸에 되돌려 놓았습니다. ${e?.message || ''}`.trim());
        }
      });
    } finally { reviving = false; }
    if (!routed && !destroyed && moving()) { if (inQueue) { pd.posting = false; void syncOutbox(); } else reviveLater.unshift({ text, pd }); await sendLater(target.id, true, ''); return; }   // #6706 — 컴퓨터를 바꾸는 중이라 되살리지 않았다. 그대로 보내면 서버가 적어 두었다가 새 자리에 넣는다
    pd.posting = false;
    const leftover = takeReviveLater();   // #6591 — 못 열었으면(또는 전달이 끝난 틈에 줄을 섰으면) 줄 선 말도 함께 돌려준다
    if (routed && leftover && !destroyed) giveBack(leftover);
    if (routed || destroyed) return;
    if (pd.cancelled) { if (leftover) giveBack(leftover); return; }   // #5835 — 사람이 이미 거둔 말이다(말풍선은 걷었고 글은 입력칸에 있다)
    if (inQueue) { if (leftover) giveBack(leftover); void syncOutbox(); return; }   // 그 말은 줄에 그대로 있다 — 돌려주면 두 번 간다
    //  못 열었다 — 사유는 resumeSession 이 토스트로 이미 말했다. 여기서는 **그 말이 안 갔다는 사실**을 제자리에 남긴다.
    dropPending(pd);
    pd.state.remove(); running = false;
    view.settle(pd.t); view.busy(false);
    view.error(pd.t, '세션을 열지 못해 보내지 못했습니다. 쓴 글은 입력칸에 되돌려 놓았습니다.');
    giveBack([text, leftover].filter(Boolean).join('\n'));
  }

  /**
   * 이 세션을 되살려(또는 그 대화를 이어받아) 새 세션으로 옮겨 간다. btn 없이도 부를 수 있다 — 자동 복원 경로(#1820).
   *  돌려주는 값 = **옮겨 갔나**(#3891) — 부른 쪽이 실패를 제자리에서 마감할 수 있게 한다. 종전엔 실패를 토스트로
   *  삼키고 아무것도 안 돌려줘서, 말로 되살리던 화면(reviveWithPrompt)이 «여는 중…» 에 영영 멈췄다.
   */
  async function resumeSession(btn?: HTMLButtonElement | null, hint?: { canRestore?: boolean; onRetry?: () => void; stayIfSame?: boolean; fresh?: boolean; newSession?: boolean; onError?: (why: string) => void; agentChange?: boolean }, beforeRoute?: (newId: string, stay: boolean) => Promise<void>): Promise<boolean> {
    if (changingAgent.has(target.id) && !hint?.agentChange) return false;
    //  #6706 — 컴퓨터를 바꾸는 중이다. 되살리면 같은 대화가 두 곳에서 돈다 — 끝나면 이 화면이 따라간다(followPlace).
    if (moving()) { view.setNote(''); return false; }
    const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '여는 중…'; }
    try {
      let nextId = '';
      let moved = '';                            // #2231 — 이 세션은 이미 이어졌다(서버가 알려준 새 id)
      let revivedInPlace = false;                // #4694 — 서버가 새 세션이 아니라 **이 id 그대로** 다시 띄웠다
      let resumedOn = '';                        // #6089 — 서버가 그 대화가 있던 컴퓨터(노드)에서 이었다(그 이름)
      let resumeWarning = '';                    // #6101 — 열긴 했지만 사람이 알아야 할 것(그 대화가 다른 창에 열려 있는지 못 쟀다 등)
      let liveAt: string | null = null;          // #6123 — 그 대화가 이미 도는 라이블리 세션의 이름(서버 mode=open) — 새로 띄우지 않고 그리로 간다
      let restoredRow: unknown = null;           // #6165 — 복원이 방금 띄운 세션의 전문(새 id 를 그 자리에서 이어받을 때 목록 행이 된다)
      let restoredFresh = false;                 // #3870 — 이어받을 대화가 없어 새 대화로 열었다(화면의 대화와 다른 대화다)
      // ⚠ hint.canRestore — **프레임이 방금 서버에게 들은 말**이다(lively-term-gone). 종전엔 이 분기가 목록 행의
      //  restorable 만 봤는데, 목록은 좌표를 접으면서 그 값을 못 받는 경우가 있다(session-merge.ts) — 그래서
      //  되살릴 좌표(desired-state)가 멀쩡히 있는 세션이 **대화록 기반 이어받기**로 흘렀고, 서버는 그 대화의 cwd 를
      //  자기 공유 루트 아래에서 못 찾아 "원본 실행 경로를 찾지 못해…" 라며 **빈 새 세션**을 만들었다
      //  (2026-08-26 상민님 신고 · session-log-routes.ts 폴백). 목록이 조용해도 프레임이 말했으면 그 말을 믿는다.
      //  /restore 는 이미 살아 있으면 already:true 로 되돌려주므로(routes.ts), 잘못 들어가도 새 세션을 만들지 않는다.
      if (isBox() && (target.raw?.restorable || hint?.canRestore)) {
        //  ★ #3891 — **끊긴 실패에만** 짧게 다시 묻는다(restore-retry.ts). 수 초짜리 이 요청은 롤 교대에 잘린다.
        //   다시 물어도 안전한 건 서버 복원이 같은 대화를 둘로 만들지 않아서다(restore-adopt.ts) — 아래 이어보기엔 안 건다.
        const r: any = await withRetry(
          //  #5332 — fresh: 이어 열 대화를 정확히 모르면 피커 대신 새 대화(드롭다운의 «새 설정으로 이어 열기» — routes freshInsteadOfPicker).
          () => api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/restore`, { method: 'POST', body: hint?.fresh ? '{"fresh":true}' : '{}' }),
          { stop: () => destroyed, onRetry: () => { hint?.onRetry?.(); if (btn) btn.textContent = '다시 여는 중…'; } });
        if (hint?.agentChange && !r?.session?.id) throw cannotReopen('대화를 다시 열었는지 확인하지 못했습니다. 새로고침한 뒤 확인하세요.');
        if (r?.session) rememberCreated(r.session);
        if (r?.already) void askPlace();   // #6706 — 다른 창에서 컴퓨터를 바꾼 사이였을 수 있다(서버는 끝나기를 기다렸다 답한다). 그러면 새 자리로 따라간다
        //  «같은 대화를 이었다» 는 서버가 그 대화를 짚어 띄웠을 때(precise)뿐이다 — 새 대화(fresh)도, 대화 고르기 화면(picker — 사람이 다른 대화를
        //   고를 수 있다)도 화면의 대화와 다른 대화일 수 있다. 옛 서버는 이 칸을 안 싣는다(그때는 종전 판정대로 이은 것으로 본다).
        restoredRow = r?.session ?? null; restoredFresh = r?.resumed !== undefined && r?.resumed !== 'precise';
        // #2231 — `movedTo` = "그 id 는 이미 이어졌고, 대화는 이 새 세션에서 돌고 있다". 종전엔 이 경우 서버가
        //  404(`복원할 세션 상태가 없습니다`)를 냈고 화면은 거기서 멈췄다 — 낡은 탭·두 번째로 누른 칸이 전부
        //  막다른 길이었다. 이제는 그 새 id 로 **옮겨 간다**(아래 공통 라우팅). 새로고침을 시킬 이유가 없다.
        moved = String(r?.movedTo || '');
        nextId = String(r?.session?.id || moved || (r?.already ? target.id : ''));
        revivedInPlace = !!r?.session && nextId === target.id;
      } else {
        const sid = !isBox() ? target.id : String(target.logId || target.raw?.claudeSessionId || '');
        const node = !isBox() ? String(target.node ?? '') : String(target.logNode ?? '');
        if (!sid) throw new Error('이어받을 대화 id 를 모릅니다.');
        //  #6089 — 대화 없는 새 세션은 사람이 [대화 없이 새 세션 열기]를 눌렀을 때만 청한다(newSession). 서버는 그 밖엔 만들지 않는다.
        const r: any = await api(`/api/ui/v6/sessions/${encodeURIComponent(sid)}/resume?node=${encodeURIComponent(node)}`, { method: 'POST', body: JSON.stringify(hint?.newSession ? { newSession: true } : {}) });
        if (r?.session) rememberCreated(r.session);
        //  #6165 — 서버가 **같은 대화를** 새 박스에서 이었다(mode=resume). 이 화면이 박스 행이면 그 박스를 그 자리에서 이어받는다(아래).
        //   기록만 남은 대화의 화면(박스 행이 아니다)은 종전대로 옮겨 간다 — 그 화면은 살아 있는 세션의 화면과 틀이 다르다.
        if (r?.mode === 'resume' && r?.session && isBox()) restoredRow = r.session;
        //  #6123 — 그 대화는 이미 그 컴퓨터의 라이블리 세션 안에서 돈다 — 서버가 그 세션을 알려 준다(새 세션은 없다). 그리로 옮겨 간다.
        if (r?.mode === 'open' && r?.open?.id) liveAt = String(r.open.label || '');
        nextId = String(r?.session?.id || (r?.mode === 'open' ? r?.open?.id : '') || '');
        resumedOn = r?.mode === 'resume' && r?.node?.name ? String(r.node.name) : '';
        resumeWarning = r?.warning ? String(r.warning) : '';
        if (r?.mode === 'fallback' && r?.reason) toast(String(r.reason));
      }
      if (!nextId) throw new Error('새 세션 번호를 받지 못했습니다.');
      // 이미 이어져 있던 것과 지금 새로 이어받은 것은 사람에게 **다른 사실**이다 — 문구를 가른다.
      //  #4917 — 서버가 «아직 살아 있다(already)» 고만 답하고 새로 띄운 것이 없으면 이어받은 게 아니다. 종전엔 그때도
      //   «이어받기 세션을 열었어요» 가 떠, 사람은 열렸다는데 화면이 그대로인 세션 앞에서 같은 말을 계속 보냈다.
      const stillHere = nextId === target.id && !revivedInPlace;
      //  ★ #4996 — **같은 id 로 되살렸으면 화면을 다시 만들지 않는다**(상민님 2026-10-25: «하네스 꺼졌을 때 대화창에서 보내면 우하단에
      //   문구가 뜨면서 한 번 새로고침된다 — 애초에 새로고침이 왜 되나»). 종전엔 새 id 가 생기던 시절(#4694 이전)의 길 그대로
      //   셸에 옮겨 가기를 맡겼고, 셸은 주소가 같아도 탭을 통째로 다시 그렸다(v2/main.ts resumedInTab → renderRoute): 대화창이 부서지고
      //   기록을 처음부터 다시 읽고(이전 대화 불러오기가 또 돈다) 같은 대화창으로 다시 섰다. 말로 되살린 화면(stayIfSame)은
      //   그 자리에서 이어 간다 — 부른 쪽이 행을 «살아 있음» 으로 바꾸고 터미널을 숨겨 붙인다(reviveInPlace). 알림도 안 띄운다 —
      //   방금 보낸 말풍선이 이미 «준비 중 → 전달 대기» 로 같은 말을 한다.
      //   서버가 «아직 살아 있다(already)» 고 답한 판도 같은 길이다 — 그 행은 살아 있는 것이 맞고 말은 그대로 큐로 간다.
      if (hint?.stayIfSame && nextId === target.id && !moved) {
        if (beforeRoute) await beforeRoute(nextId, true);
        return true;
      }
      //  ★ #6165 — **새 id 로 되살아나도 화면을 다시 만들지 않는다**(상민님 2026-12-12: «프롬프트 보내면 새로고침 한 번 되고 그다음에 터미널로
      //   전환된다 — 대화형에서 터미널로 한 번만 넘어가는 게 좋다»). 그 컴퓨터(노드)의 세션 · 강제 복원은 서버가 새 id 를 만든다(routes.ts 복원
      //   머리말 #4694 «그 밖은 새 id»). 종전엔 그때마다 우하단 알림과 함께 셸이 탭을 통째로 다시 그렸다 — 위 #4996 이 같은 id 에서 없앤 그 새로고침이
      //   노드 세션에는 그대로 남아 있었다. 같은 대화를 잇는 새 세션이면 이 화면이 그 id 를 이어받아(adoptRevivedId) 위와 같은 길로 간다.
      //   이어받지 않는 판은 종전대로 옮겨 간다: 이미 다른 데서 이어진 세션(moved) · 새 대화로 열린 판(fresh — 화면의 대화가 그 세션 것이 아니다) ·
      //   세션 id 에 묶인 층이 선 화면(adoptableHere).
      //   말을 보내 되살린 판(stayIfSame)뿐 아니라 **말 없이 되살린 판도 같다**(터미널을 골랐다 · 자동 복원 · 질문 카드 · [이어서 대화하기] —
      //   reviveInPlace 의 toTerm). 같은 id 로 되살아난 판도 이제 그 자리에서 잇는다 — 종전엔 말을 보낸 판만 그랬고 나머지는 «세션을 다시 띄웠어요»
      //   알림과 함께 다시 그렸다. 다만 세션 id 에 묶인 층(Codex 실시간 층 · 작업 도크)이 선 화면은 다시 그려야 그 층이 새로 선다(inPlaceOk).
      //   설정을 바꿔 다시 여는 판(hint.fresh — 그 자리에서 못 바꾸는 Codex 의 모델 · 추론 바꾸기)은 종전대로 다시 그린다 — 머리줄의 고른 값이 새로 서야 한다.
      const sameConv = !moved && !!restoredRow && !restoredFresh && liveAt === null && !hint?.fresh && !hint?.agentChange;
      if (sameConv && (nextId === target.id ? inPlaceOk() : adoptableHere() && adoptRevivedId(nextId, restoredRow))) {
        //  같은 id 로 되살아난 판도 복원 응답의 전문을 행에 얹는다(새 id 는 adoptRevivedId 가 얹었다) — 곧 목록 갱신이 정본 행을 실어 온다.
        if (nextId === target.id && restoredRow && typeof restoredRow === 'object') target = { ...target, raw: { ...(target.raw || {}), ...(restoredRow as Record<string, unknown>) } };
        if (resumeWarning) toast(resumeWarning);
        if (beforeRoute) await beforeRoute(nextId, true); else reviveInPlace(null, true);
        return true;
      }
      toast(liveAt !== null ? `이 대화는 이미 ${liveAt ? `${liveAt} ` : ''}세션에서 실행 중입니다. 그 세션을 열었습니다.`
        : moved && moved !== target.id ? '이 대화는 이미 다른 세션으로 이어졌습니다. 그 세션으로 옮겼습니다.'
        : revivedInPlace ? '세션을 다시 열었습니다. 대화를 계속할 수 있습니다.'
        : stillHere ? '서버에는 이 세션이 아직 실행 중으로 나와 그대로 다시 연결합니다. 화면이 바뀌지 않으면 잠시 뒤 다시 보내 주세요.'
        : resumedOn ? `${resumedOn}에서 이 대화를 다시 열었습니다.`
        : '이어받기 세션을 열었습니다.');
      if (resumeWarning) toast(resumeWarning);
      //  ⚠ 라우팅 **전에** 훅을 부른다(#2439) — 되살린 세션에 말을 넣는 일이 여기서 일어나야 한다. 옮겨 간 뒤에
      //   넣으면 이 컴포넌트는 이미 destroy 된 뒤라 실패해도 아무도 모른다.
      if (beforeRoute) await beforeRoute(nextId, false);
      if (nextId !== target.id) moveComposeDraft(target.id, nextId, view.input.value);   // #6591 — 옮겨 간 화면이 쓰던 글을 이어받게
      // 라우팅은 호출자(탭)에게 — 전역 주소를 여기서 바꾸면 숨은 탭의 복원이 활성 탭을 끌고 간다(opts.onResumed 주석).
      if (opts.onResumed) opts.onResumed(nextId);
      else location.hash = '#/s/' + encodeURIComponent(nextId);
      return true;
    } catch (e: any) {
      if (hint?.agentChange) throw e; // 담당 창이 원인을 표시하고, 보관 여부와 복구 권한을 다시 읽는다.
      if (waitForPlace(e)) { if (btn) { btn.disabled = false; btn.textContent = orig; } return false; }
      if (hint?.onError) hint.onError(e?.message || ''); else toast('이어서 대화할 세션을 만들지 못했습니다. ' + (e?.message || ''));
      //  #6089 — 그 대화가 있던 컴퓨터에서 못 열었고(꺼짐 · 열려 있음 · 파일 없음 …) 같은 프로젝트에 새 세션을 둘 자리가 있으면,
      //   [대화 없이 새 세션 열기]를 옆에 둔다. 종전엔 서버가 이걸 묻지 않고 만들었다 — 이제 사람이 고른다.
      if (btn && !hint?.newSession && e?.body?.canNewSession === true) offerNewSession(btn);
      // ⚠ **자동** 복원 실패는 잠근 채로 둔다(#1834 후속) — 종전엔 여기서 풀어 줘, 실패가 반복되는 동안
      //  (노드가 잠깐 오프라인인 때 등) 같은 화면이 계속 되살리기를 시도했다. 사람이 버튼을 누르면 다시 된다.
      if (btn) { resumeAuto = false; btn.disabled = false; btn.textContent = orig || '이어서 대화하기'; }
      return false;
    }
  }

  /** #6999 — 로그인 카드의 다시 열기. AI 만 꺼진 세션이면 보관한 뒤 같은 대화로 띄운다(설정을 바꿔 다시 여는 것과 같은 길 #5332). */
  async function reopenSameTalk(): Promise<void> {
    if (moving()) throw new Error('이 세션의 컴퓨터를 바꾸고 있습니다. 끝나면 같은 대화가 이어집니다.');
    if (!dead()) {
      const nd = remoteNode();
      await api(`/api/ui/terminal/sessions/${encodeURIComponent(target.id)}?reclaim=1${nd ? '&node=' + encodeURIComponent(nd) : ''}`, { method: 'DELETE' })
        .catch((e) => { if (e?.status !== 404) throw e; });   // 이미 꺼졌다
    }
    let why = '';
    //  fresh 는 이어 열 대화가 없을 때만 — 대화 목록 대신 새 대화로 연다. 대화가 있는데 주면 그 대화에서 바꿔 쓰던 모델이 세션을 만들 때의 것으로 돌아간다(restoreModelPlan).
    if (!await resumeSession(null, { canRestore: true, fresh: !target.raw?.claudeSessionId, onError: (m) => { why = m; } })) throw new Error(why);
  }

  async function reopenWithAgent(change: AgentReopen): Promise<void> {
    if (!isBox()) throw cannotReopen('기록만 남은 대화입니다. 지난 세션에서 원래 대화를 열어 주세요.');
    if (moving()) throw cannotReopen('이 세션의 컴퓨터를 바꾸고 있습니다. 끝나면 다시 여세요.');
    if (attachments.busy()) throw cannotReopen('파일을 올리고 있습니다. 다 올라가면 다시 여세요.');
    if (switching || reviving) throw cannotReopen('이 대화의 실행 설정을 바꾸고 있습니다. 끝나면 다시 여세요.');
    if ((!change.archived && running) || cancellable().length) throw agentBusy();
    const id = target.id;
    switching = true;
    try {
      // 대화를 다시 그리기 전 입력칸을 보존한다. 첨부는 평소 보내기와 같은 경로 표기로만 이어 두고 보내지 않는다.
      const keep = (next?: string): void => {
        const text = view.input.value + attachments.tail();
        window.clearTimeout(composeTimer);
        saveComposeDraft(id, text);
        if (text && next) agentDrafts.set(next, text);
      };
      keep();
      await archiveForAgent(target, change);
      if (destroyed || id !== target.id) throw cannotReopen('보고 있는 대화가 바뀌었습니다. 원래 대화에서 다시 여세요.');
      // 이전 담당의 도구 기록을 그대로 보여 주지 않도록 설정 변경과 같이 화면을 다시 연다.
      if (!await resumeSession(null, { canRestore: true, fresh: noTalkYet(target), agentChange: true },
        async next => keep(next))) throw cannotReopen('이 세션의 컴퓨터를 바꾸고 있습니다. 끝나면 다시 여세요.');
    } finally { switching = false; }
  }

  /** #6089 — 이어 열기에 실패한 바에 [대화 없이 새 세션 열기]를 한 번만 단다(같은 프로젝트 폴더 · 이전 대화는 이어지지 않는다). */
  function offerNewSession(btn: HTMLButtonElement): void {
    const bar = btn.parentElement;
    if (!bar || bar.querySelector('.sc-new-session')) return;
    const b = el('button', { class: 'btn btn-sm sc-new-session', type: 'button', text: '대화 없이 새 세션 열기',
      title: '같은 프로젝트에 새 세션을 엽니다. 이전 대화는 이어지지 않습니다.' }) as HTMLButtonElement;
    b.addEventListener('click', () => { void resumeSession(b, { newSession: true }); });
    bar.append(b);
  }

  // ── 사용하는 컴퓨터(#6706) — 묻기 · 한 줄 안내 · 바꾸기 · 따라가기 ─────────────────────────────────
  //  세션은 번호도 대화도 그대로인 채 도는 컴퓨터만 바뀐다: 사람이 [⋯] 에서 고르거나, 쓰던 컴퓨터가 끊겨 중앙이 이어받는다.
  //  서버의 답을 사람 말로 옮기는 것은 v2/session-place.ts 가 하고, 여기는 언제 묻고 언제 다시 붙나만 정한다.
  //   · 묻기 — 화면을 열 때 · 다시 보일 때 · 목록이나 터미널이 «달라졌다» 고 할 때 한 번. 바꾸는 중이거나 컴퓨터를 보여 주는 창이 떠 있으면 되묻는다.
  //   · 따라가기 — 판 번호(attempt)가 바뀌면 세션이 새로 뜬 것이다. 다른 컴퓨터일 수도, 못 열고 돌아온 같은 컴퓨터일 수도 있다. 둘 다 다시 붙어야 한다.
  const PLACE_POLL_MS = 1500;
  const PLACE_SOON_MS = 10_000;
  const placeUrl = (): string => `/api/ui/terminal/sessions/${encodeURIComponent(target.id)}/place`;
  /** 지금 어디서 도는지 묻는다. 주인만 답을 받는다. 안 보이는 화면은 묻지 않는다 — 다시 보일 때 묻는다(shownWatch). */
  async function askPlace(): Promise<void> {
    window.clearTimeout(placeTimer);
    if (destroyed || !target.owned || !isBox() || !shownWatch.shown()) return;
    const seq = ++placeSeq;
    let v: SessionPlace | null | undefined;
    //  404 = 바꿀 수 없는 세션이다. 그 밖의 실패는 못 물은 것이라 아는 것을 그대로 둔다.
    try { const r = await api(placeUrl()); v = Array.isArray(r?.choices) ? r as SessionPlace : null; }
    catch (e: any) { v = Number(e?.status) === 404 ? null : undefined; }
    if (destroyed || seq !== placeSeq) return;
    if (v !== undefined) applyPlace(v);
    if (moving() || place?.move || (placeView && place) || takeoverDue(place) || Date.now() < placeUntil) placeTimer = window.setTimeout(() => { void askPlace(); }, PLACE_POLL_MS);
  }
  function applyPlace(v: SessionPlace | null): void {
    const was = moving();
    place = v; placeMoving = false; placeAlive = !dead();
    if (placePick?.sent) placePick = null;                // 고른 것이 적힌 뒤의 답이다
    //  처음 듣는 답이면 견줄 판이 없다 — 행이 늦어 옛 컴퓨터에 붙은 화면만 가려낸다.
    const went = !!v && (placeAttempt ? v.attempt !== placeAttempt : placeElsewhere(v, nodeAt(target)));
    if (v && went && !moving()) {
      const said = placeAttempt ? placeDone(v, placeAsked) : '';
      placeAttempt = v.attempt; placeAsked = null; placeUntil = 0;
      followPlace(placeId(v.place), v.name);
      if (said) toast(said);
    } else {
      if (!went) placeAttempt = v?.attempt ?? '';
      movingTurned(was);
    }
    //  고른 자리에서 못 열면 서버는 가는 곳을 바꿔 새 이동을 건다 — 떠난 판이 같은 동안은 처음 고른 자리를 들고 있는다.
    placeAsked = v?.move ? placeAsked ?? v.move : null;
    paintPlace();
    placeView?.();
  }
  /** 바꾸는 중이 되었거나 끝났으면(자리는 그대로) 화면을 맞춘다. 새 자리에서 떴으면 followPlace 가 한다. */
  function movingTurned(was: boolean): void {
    if (was === moving()) return;
    clearDeadFooter(); view.setNote(''); paintState();
    if (was) backHere(); else leaveTerm();
    if (pending.some((p) => p.obId)) void syncOutbox();   // 말풍선 아래의 글도 달라진다
  }
  /** 바꾸는 동안 터미널에 친 글은 서버를 거치지 않아 옛 자리에서 돌거나 사라진다. 그동안은 대화창을 보인다 — 여기 보낸 말은 서버가 받아 두었다가 새 자리에 전한다. */
  function leaveTerm(): void {
    if (mode === 'term') setMode('chat');
    else if (termWarm || composeHeld) { endTermWarm(false); composeHeld = false; }   // 터미널로 넘어가려던 판이다
    else return;
    termDropped = true;
  }
  /** 서버의 줄에서 전달을 기다리는 말. 끝내 못 간 것은 제자리에서 [다시 보내기] 를 기다린다. */
  const waitingSaid = (): Pending | null => pending.find((p) => p.obId && !p.settled && !p.cancelled && p.status !== 'failed' && p.status !== 'sent') ?? null;
  /** 바꾸지 못하고 끝났다(거절 · 취소 · 접힘). 그동안 보낸 말은 하던 자리에서 처리한다: 꺼진 세션이면 다시 열어 전하고, 떠 있으면 서버가 이미 전했으니 보던 터미널로 돌아간다. 컴퓨터가 꺼져 있으면 서버가 들고 있는다. */
  function backHere(): void {
    const said = waitingSaid();
    if (dead()) { if (said && canRevive() && !serverKeeps() && !reviving) void reviveWithPrompt(said.text, said); return; }
    if (!termDropped || mode !== 'chat' || !hasTerm()) return;
    if (document.activeElement === view.input && view.input.value.trim()) { termDropped = false; modeChosen = true; composeHeld = true; }   // 쓰던 글을 보내면 그때 넘긴다(endTermWarm 과 같다)
    else if (chatHome()) openTermChosen();                // 대화가 본자리인 세션의 터미널은 사람이 골라 본 것이다
    else takeTermAfterHeld(said);
  }
  /** 되살리기가 «바꾸는 중» 이라며 돌아왔나 — 오류가 아니라 기다리라는 말이다. 주인이 아니면 자리를 물을 수 없어 언제 끝날지 모른다(서버의 말을 그대로 보인다). */
  function waitForPlace(e: unknown): boolean {
    if (!target.owned || !moveInProgress(e)) return false;
    placeMoving = true; deadFooterOn = false;
    view.setNote('');
    void askPlace();
    return true;
  }
  function paintPlace(): void {
    //  #6827 — 서버가 이어받기를 말해 줄 것이 없는 세션(이어받지 않는 세션 · 남의 세션)도 컴퓨터가 끊겼으면 말한다. 터미널을 볼 때는 액자가 제 머리줄에
    //   말하므로 세우지 않는다 — 줄이 서면 터미널이 줄어, 연결이 잠깐 끊길 때마다 하네스가 화면을 다시 그린다.
    //  #6909 — 잠깐 끊긴 것은 말하지 않는다. 그동안 목록이 안 와도 때가 되면 다시 그린다.
    const off = computerOff(target);
    if (!off) { offAt = 0; offMoved = false; window.clearTimeout(offTimer); if (remoteNode() && target.raw?.node?.online === true) seenOn = nodeAt(target); }
    else if (!offAt) { offAt = Date.now(); window.clearTimeout(offTimer); offTimer = window.setTimeout(() => { if (!destroyed) paintPlace(); }, OFF_QUIET_MS); }
    const tell = target.raw?.node?.settling ? (offMoved ? rejoinLine : null) : offMoved || offSettled(seenOn === nodeAt(target), offAt, Date.now()) ? offLine : null;
    const cut = mode === 'chat' && off && !dead() && tell ? tell(nodeAt(target), String(target.raw?.node?.name || '')) : null;
    const picked = placePick && !place?.move ? placeSaid ?? pickedLine(place, placePick.node) : null;   // 막 고른 것이 앞선다. 끊긴 컴퓨터에서 골랐으면 끊겼다는 줄이 아직 서 있다
    const folded = !place?.move && place?.failed?.id !== foldedSeen ? place?.failed?.id : undefined;   // 끊긴 컴퓨터의 줄보다 고른 것이 안 된 까닭이 먼저다. 닫으면 그 줄이 선다
    const l = picked ?? (folded ? foldedLine(place) : null) ?? placeLine(place) ?? placeSaid ?? cut, now = JSON.stringify(l);
    if (now === placeShown) return;                       // 되물을 때마다 다시 그리면 누르려던 단추가 바뀐다
    placeShown = now;
    placeBar.hidden = !l;
    if (!l) return;
    const act = (text: string, run: () => Promise<void>): HTMLElement => {
      const b = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text }) as HTMLButtonElement;
      b.addEventListener('click', () => { b.disabled = true; void run().finally(() => { b.disabled = false; }); });
      return b;
    };
    const acts = [l.beside && act('새 폴더에 담아 바꾸기', besidePlace), l.act === 'cancel' && act('취소', cancelPlace),
      l.act === 'central' && act('중앙에서 이어가기', () => setPlace('')), l.act === 'close' && act('닫기', async () => { if (folded) foldedSeen = folded; sayPlace(null); })].filter((b): b is HTMLElement => !!b);
    replaceKids(placeBar,
      el('span', { class: 'v2-dot ' + ((place?.move ? !place.move.held : placePick) ? 'busy' : 'wait'), 'aria-hidden': 'true' }),
      el('div', { class: 'sc-wait-t' }, el('b', { text: l.head }), ' ' + l.text),
      acts.length ? el('div', { class: 'sc-wait-acts' }, ...acts) : null);
  }
  const sayPlace = (l: PlaceLine | null): void => { placeSaid = l; paintPlace(); };
  async function changePlace(): Promise<void> {
    if (!place) return;
    const rows = placeRows(place);
    const to = await openNodePick(moreBtn, {
      title: '컴퓨터 바꾸기', name: face().main, label: '어느 컴퓨터에서 이어갈까요', go: '바꾸기',
      rows, pick: rows.find((r) => !r.off)?.v ?? null, note: () => (place ? placeNote(place) : ''),
      live: (paint) => { placeView = () => { if (place) paint(placeRows(place)); }; void askPlace(); return () => { placeView = null; }; },
    });
    if (to !== null) await setPlace(to);
  }
  /** 답하는 중이 아니다 — 꺼져 있거나, 답을 마치고 쉰다. 모르겠으면 아니라고 한다(서버의 답을 기다린다). */
  const resting = (): boolean => dead() || (!running && (target.stateKey === 'idle' || target.stateKey === 'done') && !askOpen(target.raw, target.id));
  /** 고른 컴퓨터로 바꾸기를 건다('' = 중앙). 답하는 중이면 서버가 그 턴이 끝날 때까지 기다린다.
   *  쉬는 세션이면 누른 순간부터 바꾸는 중이다 — 서버도 그때부터 지금 컴퓨터로 말을 보내지 않는다(execution-watch whilePicking). 그 컴퓨터가 끊겨 있어도 같다. */
  async function setPlace(node: string): Promise<void> {
    const waking = wakeLine(place, node);   // 꺼 둔 격리 실행이면 서버가 켜질 때까지 답하지 않는다(#6707)
    const pick = place && resting() ? { node, sent: false } : null;
    foldedSeen = place?.failed?.id ?? foldedSeen;   // 다시 골랐다 — 앞에서 안 된 까닭은 더 볼 것이 없다
    if (pick) { const was = moving(); placePick = pick; movingTurned(was); }
    sayPlace(waking);
    try {
      await api(placeUrl(), { method: 'POST', body: JSON.stringify({ node }) });
      if (pick) pick.sent = true;
      placeUntil = Date.now() + PLACE_SOON_MS;
      sayPlace(null);
    } catch (e: any) {
      const why = e?.message || '잠시 뒤 다시 해 주세요.';
      if (pick && placePick === pick) { placePick = null; movingTurned(true); }
      if (waking) sayPlace(failLine(why)); else { paintPlace(); toast('컴퓨터를 바꾸지 못했습니다. ' + why, true); }
    }
    await askPlace();
  }
  /** 양쪽에서 고친 파일은 받는 쪽의 것을 두고, 이 대화의 것은 새 폴더에 담아 바꾼다. 합치는 일은 옮긴 뒤 AI에게 알려 준다. */
  async function besidePlace(): Promise<void> {
    try { await api(placeUrl(), { method: 'POST', body: JSON.stringify({ beside: true }) }); placeUntil = Date.now() + PLACE_SOON_MS; }
    catch (e: any) { toast('컴퓨터를 바꾸지 못했습니다. ' + (e?.message || ''), true); }
    await askPlace();
  }
  async function cancelPlace(): Promise<void> {
    try { await api(placeUrl(), { method: 'DELETE' }); }
    catch (e: any) { toast('컴퓨터 바꾸기를 취소하지 못했습니다. ' + (e?.message || ''), true); }
    await askPlace();
  }
  /**
   * 세션이 다른 자리에서(또는 같은 컴퓨터에서 새로) 떴다 — 화면은 그대로 두고 붙는 자리만 바꾼다. 그 뒤는 같은 id 로 되살아난 판과 같다(reviveInPlace).
   *  기록은 읽던 자리에서 잇는다 — 대화 파일이 바이트 그대로 따라와 어디서 읽든 자리가 같다. 새 자리의 박스 경로를 먼저 보고, 막히거나(409)
   *   아직 없으면(404) 같은 대화의 중앙 기록으로 물러난다(adoptedLog — #6165 adoptRevivedId 와 같은 길).
   *  끊긴 컴퓨터에서 하던 일이 빠져 더 짧아졌으면 폴링이 알아채고 처음부터 다시 그린다(poll).
   */
  function followPlace(at: string, name: string): void {
    followed = { from: nodeAt(target), at, name, t: Date.now() };
    target = atPlace(target);
    const stay = mode === 'chat' && modeChosen && !termDropped;   // 대화창을 골라 보던 사람은 대화창에 둔다
    endTermWarm(false); resumeAuto = false;                       // 옛 자리에 숨겨 붙이던 판이 남아 있으면 새 액자가 안 붙는다
    if (src || loadedTo > 0) {
      const sid = src?.kind === 'log' ? src.sid : curUuid;
      adoptedLog = sid ? { src: { kind: 'log', sid, node: at }, to: loadedTo } : null; adoptMiss = 0;
      src = { kind: 'box', id: target.id }; missing = 0; fails = 0;
    }
    nodeHint = null;   // 옛 컴퓨터의 기록 자리다(logSrc 가 이 값을 본다)
    //  세션 상태 통로는 옛 자리를 보고 있다 — 새 id 로 다시 건다.
    offEvents(); offEvents = onSessionEvents(target.id, onSessEvent, { anchor: wrap }); watchLive = false;
    view.setNote(''); view.setFooter(null);
    reviveInPlace(stay ? null : waitingSaid(), !stay);   // 바꾸는 사이에 보낸 말이 있으면 그 말이 들어간 뒤 터미널로
    loadCatalog();
    if (src) pokePoll(); else void open();   // 아직 읽을 곳을 모르던 화면이다 — 새 자리에서 처음부터 찾는다
    void syncOutbox();
  }
  const atPlace = (t: SessionChatTarget): SessionChatTarget => (!followed || followed.from === followed.at || Date.now() - followed.t > REVIVE_TRUST_MS || nodeAt(t) !== followed.from ? t
    : { ...t, node: followed.at || null, logNode: followed.at, raw: { ...(t.raw || {}), node: followed.at ? { id: followed.at, name: followed.name, online: true } : null } });
  /** 목록이 새 행을 실어 왔다 — 도는 자리가 달라졌을 수 있으면 다시 묻는다: 컴퓨터가 바뀌었다 · 방금 멎었다 · 그 컴퓨터가 꺼져 있다. */
  function placeAfterRow(was: SessionChatTarget, wasDead: boolean): void {
    const went = nodeAt(was) !== nodeAt(target), turned = computerOff(was) !== computerOff(target);
    //  자리는 주인만 물을 수 있다. 초대받은 사람은 목록을 따라간다.
    if (went && !target.owned) { if (!dead()) followPlace(nodeAt(target), String(target.raw?.node?.name || '')); return; }
    if (went || turned || (!wasDead && dead()) || (place && (computerOff(target) || place.guard?.overdue))) void askPlace();
    if (turned && !computerOff(target) && dead() && !moving()) backHere();   // 꺼져 있던 컴퓨터가 돌아왔다 — 서버가 들고 있던 말을 거기서 다시 열어 전한다(#6895)
  }

  // 목차 — 이 창에서 읽은 질문들. 누르면 그 턴으로.
  function openIndex(): void {
    const qs = recs.filter((r) => r.t.text);
    // dash-pop-panel — 배경·테두리·그림자는 이 클래스가 준다(anchoredPopover 는 위치만 잡는다). 없으면 글자가 본문 위에 투명하게 겹친다.
    const panel = el('div', { class: 'dash-pop-panel sc-idx' },
      el('div', { class: 'sc-idx-h', text: qs.length ? `질문 ${qs.length}개${loadedFrom > 0 ? ' · 불러온 범위 안' : ''}` : '이 창에 질문이 없습니다' }),
      ...qs.map((r, i) => el('button', { class: 'sc-idx-item', type: 'button', title: r.t.text, onclick: () => { close(); r.t.root.scrollIntoView({ behavior: 'smooth', block: 'start' }); r.t.root.classList.add('sc-flash'); setTimeout(() => r.t.root.classList.remove('sc-flash'), 1800); } },
        el('span', { class: 'sc-idx-n', text: String(i + 1) }), el('span', { class: 'sc-idx-t', text: r.t.text.length > 90 ? r.t.text.slice(0, 90) + '…' : r.t.text }))));
    const close = anchoredPopover(moreBtn, panel);   // 목차는 [⋯] 안으로 들어갔다 — 앵커도 그 버튼이다
  }

  //  ── 대화 파일 통보(#3699) ──────────────────────────────────────────────────────
  //  되묻기(폴링)를 밀어주기로 바꾸는 자리. 서버의 감시자가 «오프셋 N 까지 자랐다» 를 보내면 그 자리에서
  //   한 번 읽는다 — 내용은 안 실려 온다(대화의 정본은 파일이다. 두 곳에서 그리면 같은 말이 두 번 뜬다).
  //  ⚠ **하네스·모드를 안 가리고 연다.** 폴링이 노드를 갉는 주범이 바로 터미널 모드로 열어 둔 박스
  //   세션이다(#3656 이 그 절반만 덜어냈다).
  //  #5398 — 이 화면이 안 보이면(숨은 탭 · 셸이 숨긴 세션) 연결을 끊어 둔다(session-events.ts ★). 다시 붙는 순간 서버가
  //   감시 상태(transcript.watch)를 첫머리에 다시 준다 — 아래가 그것을 «끊긴 동안 자란 것을 지금 따라잡는다» 로 읽는다.
  const onSessEvent = (ev: unknown): void => {
    const e = ev as { t?: string; size?: number; live?: boolean };
    if (e?.t === 'transcript.grew') { pokePoll(); return; }
    if (e?.t === 'outbox.typed') { onOutboxTyped(String((ev as { head?: unknown }).head ?? '')); return; }   // #4794 — 서버가 말을 다 쳤다
    if (e?.t === 'transcript.watch') {
      const next = e.live === true;
      const changed = next !== watchLive;
      watchLive = next;
      //  ★ #5398 — 켜져 있다는 말은 **붙을 때마다** 온다(연결 첫머리). 값이 같아도 한 번 따라잡는다: 끊겨 있던 동안
      //   (숨은 화면 · 재접속)의 `transcript.grew` 는 받지 못했고, 그대로 두면 안전망 주기(30초)까지 화면이 묵는다.
      //   pokePoll 은 몰아치면 한 번으로 합치고, 읽은 뒤의 주기는 schedule() 이 바뀐 watchLive 로 정한다.
      if (next) { pokePoll(); return; }
      if (!changed) return;
      //  꺼졌다 — 촘촘한 주기로 곧바로 되돌아간다(통보가 끊긴 채 30초를 기다리면 안 된다). 걸린 타이머를 다시 건다.
      if (pollTimer) clearTimeout(pollTimer);
      poking = false;
      schedule();
    }
  };
  //  let — 그 자리에서 새 id 를 이어받으면(#6165 adoptRevivedId) 그 세션의 통로로 다시 건다.
  let offEvents = onSessionEvents(target.id, onSessEvent, { anchor: wrap });
  //  #5398 — 화면이 다시 보이는 순간 한 번 읽는다. 숨은 탭은 폴을 건너뛰므로(poll 의 document.hidden) 그대로 두면 다음 주기까지
  //   묵는다. 감시가 켜진 세션은 위 transcript.watch 도 같은 일을 하지만, 못 미는 세션(노드 · 못 읽는 하네스)은 이것뿐이다.
  //  #6706 — 도는 자리도 같다: 안 보이는 동안은 묻지 않으므로 다시 보일 때 한 번 묻는다.
  const shownWatch = watchShown(wrap, (shown) => { if (shown) { if (reopenTimer) rereadIfEmpty(true); pokePoll(); void askPlace(); } });

  // 기본 화면 — 터미널이 기본이다. 예외(화면이 대화를 요청한 자리)는 chatHome()에 둔다.
  //  ★ #3847 — **«모른다» 는 세션은 터미널로 열지 않는다.** 매니지드 중계가 tmux 를 못 보면 서버는 DB desired
  //   행을 observed:false 로 내보낸다(#2544 — «죽었다» 가 아니라 «모른다»). 그 행엔 restorable 이 없어 이 화면은
  //   «살아 있다» 로 읽고 터미널을 얹었고, 프레임은 곧 «중단됨» 배너를 띄웠다 — 사람이 본 것은 그 배너뿐이었다.
  //   모를 때는 대화로 연다: 기록이 보이고, 말을 걸면 그때 되살아난다(살아 있었다면 그대로 배달된다).
  //   ⚠ 터미널로 가는 문은 그대로다([⋯ ▸ 터미널로 보기]) — 첫 화면만 바꾼다.
  //  ★ #3891 — **전달하지 못한 글을 들고 왔으면(opts.draft) 그 글이 보이는 대화로 연다.** 터미널이 첫 화면이면 입력칸이
  //   숨어서 «입력칸에 다시 넣어 두었어요» 가 거짓말이 된다. 사람이 고른 것으로 친다(modeChosen) — 행이 오갈 때
  //   화면이 스스로 터미널로 되돌려 글을 다시 가리지 않게. 터미널로 가는 문은 그대로다.
  const draftBack = !!opts.draft && view.input.value === opts.draft;
  if (draftBack) modeChosen = true;
  //  ★ #4794 — 말을 보내 연 화면(firstPrompt — 되살린 세션 · 홈 입력창이 연 세션)은 하네스가 그릴 때까지 대화창에 두고,
  //   터미널은 숨긴 채 먼저 붙인다(termWarm 머리말). 그 밖은 종전 그대로다.
  const chatFirstView = chatHome() || target.raw?.observed === false || draftBack;
  const warmFirst = !chatFirstView && !!firstPrompt;
  //  #4996 — 터미널로 열 화면이면 액자를 붙이기 전에 «다른 사람이 터미널로 보나» 를 본다(yieldTerm 머리말). 얼굴 줄이 막 왔으면 아래에서 곧바로.
  const holdForViewers = !!opts.awaitViewers && !chatFirstView && !warmFirst && hasTerm();
  if (holdForViewers) termHold = window.setTimeout(settleTermHold, VIEWERS_WAIT_MS);
  setMode(chatFirstView || warmFirst ? 'chat' : 'term');
  if (warmFirst) { warmOwed = true; startTermWarm(); }   // 터미널이 아직 없으면 그냥 돌아온다 — update() 가 생길 때 건다

  //  Emil 안 13 — 홈 입력창이 방금 만든 세션(opts.fresh)은 기록이 없다는 것을 이미 안다. 기록 읽기가 403/404 로 돌아오기를 기다리지 않고
  //   내 첫 지시 말풍선을 화면을 세우는 이 프레임에 세운다. 첫 읽기의 «아직 없음» 갈래가 이 말풍선을 이어받는다(firstDrawn).
  //   ⚠ 위 warmFirst 판정 뒤에 둔다 — 그 판정이 firstPrompt 를 본다(그래서 firstPrompt 는 비우지 않는다).
  if (firstPrompt && opts.fresh && canType()) { firstDrawn = addPending(firstPrompt); warmPrompt = firstDrawn; }
  void open();
  //  open() 은 시작하자마자 안내를 비운다 — 그 뒤에 적어야 남는다.
  if (firstDrawn) view.setNote('세션을 열고 있습니다. AI가 켜지면 첫 지시를 전달합니다.');
  if (draftBack && !agentDraft) view.setNote('보내지 못한 글을 입력칸에 되돌려 놓았습니다. 보내면 이 세션에 전달됩니다.');
  //  비켜 선다는 안내도 open() 이 안내를 비운 뒤에 적어야 남는다 — 그래서 막 온 얼굴 줄의 판정은 여기서 한다.
  if (holdForViewers && viewersFresh(target.id)) settleTermHold();
  void askPlace();   // #6706 — 컴퓨터를 바꾸는 도중에 연 화면일 수 있다

  /** 목록이 실어 온 행을 이 화면에 반영한다(셸의 update) — #4996 같은 id 로 되살린 화면도 이 길로 «살아 있음» 을 받는다(reviveInPlace). */
  function applyRow(t: SessionChatTarget): void {
    const wasDead = dead();
    const wasOff = computerOff(target);
    target = t;
    //  #3847 — 행이 다시 «살아 있다» 고 오면 프레임 걸쇠를 푼다. **얼리지 않는다**(2026-09-08 교훈):
    //   관측이 회복된 것일 수 있고, 그 판정의 정본은 목록이다. 다시 죽어 있으면 프레임이 다시 알려 온다.
    //  #5620 — 단 **그 말보다 먼저 만들어진 낡은 행**으로는 풀지 않는다. 세션이 멈춘 뒤 약 15초 동안 목록은 그 세션을 «살아 있다» 로
    //   내는데, 종전엔 그 행이 곧바로 걸쇠를 풀어 «아래에 말을 걸면 이어서 열려요» 를 보고 친 말이 되살리기 대신 멈춘 세션의 큐에
    //   묻혔다(«두 번 쳐야 한다»). 목록이 «멈춤» 을 한 번 실어 왔거나(따라잡았다) 충분히 지난 뒤에만 «살아 있음» 을 믿는다.
    //  #6827 — 그 컴퓨터가 같은 번호로 새로 띄운 판이면 낡은 행이 아니다. 깜빡임을 막으려고 센 횟수도 지난 판의 것이다.
    if (goneByFrame && t.live && t.alive && !t.raw?.restorable && bornLater(goneBorn, t.raw?.created)) { goneByFrame = false; termGoneN = 0; }
    if (goneByFrame) {
      const l = latchAfterRow({ gone: true, at: goneAt, listSaw: listSawGone }, !!(t.live && t.alive && !t.raw?.restorable), Date.now());
      goneByFrame = l.gone; listSawGone = l.listSaw;
    }
    head.dataset.sid = t.id;   // #3784 우클릭 메뉴가 읽는 세션 id — 겉(머리줄)이 다른 세션으로 바뀌면 같이 바뀐다
    //  #6520 — AI 는 이 세션이 도는 채로 바뀔 수 있다(다른 창 · 다른 기기에서 골랐다). 행이 말하는 AI 와 다르면 다시 읽는다.
    if (t.raw?.harness && hcat?.key !== String(t.raw.harness)) { void runCatalogAt(remoteNodeOf(t.node) || '').then((hs) => { hcat = findHarness(hs, String(target.raw?.harness || t.raw.harness)); paintRun(); }); }
    paintRun();                                 // 세션이 끝나면 드롭다운은 물러나고 사실 표시(칩)만 남는다
    if (t.label && !idLabel(t.label)) { titleText = t.label; titleHuman = t.raw?.labelSource === 'human'; }
    paintTitle();                               // pane 이름은 턴마다 바뀌고, 살아있음·소유가 바뀌면 '고칠 수 있는 이름'인지도 바뀐다
    paintState();
    paintFaces();                               // 소유·초대·세션 id 가 바뀌면 얼굴 줄과 그 뒤의 공유 대상도 함께 바뀐다
    paintActs();                                // #5319 [복제] · [옮기기] — 살아 있음 · 소유가 바뀌면 설 수 있는지도 바뀐다
    if (!wasDead && dead()) { if (running && cur) cutTurn = cur.t; running = false; if (cur) view.settle(cur.t); rereadIfEmpty(); }
    else if (wasOff && !computerOff(t)) rereadIfEmpty();   // 대화가 있는 컴퓨터가 켜졌다(#6827)
    if (wasDead && !dead()) { cutTurn = null; if (reopenTimer) rereadIfEmpty(true); }   // 되살아났다 — 이어서 도는 턴은 끊긴 게 아니다. 답을 기다리던 화면은 지금 읽는다(#6827)
    markCut();                                   // 끝난 사유가 이번 행에 처음 실려 왔을 수 있다(lost 는 3분 뒤에 적힌다)
    //  #4783 — 목록이 **끝난 사유**까지 실어 오면(서버가 끝낸 자리에서 적은 확정 사실 — 흔들리는 관측이 아니다) 액자의 신호를
    //   기다리지 않고 걷는다. 액자는 이제 어떤 끝이든 알려 오지만(handOffToShell), 그 신호가 늦거나 빠진 판에도 조작 못 하는 터미널이 남지 않게.
    //   ⚠ 사유는 판이 설 때 지워지고 끄기 직전에만 적히므로 살아 있는 행엔 없다 — 이 줄이 도는 세션의 터미널을 걷는 일은 없다.
    if (mode === 'term' && termFrame && !t.alive && t.raw?.endNote?.why) dropTermFrame(!!t.raw?.restorable && !!t.owned, null);
    //  ↔ 반대 방향(#1631) — 죽은 줄 알았는데 살아 있었다(#2108: 3초 스냅샷 지연을 죽음으로 읽는다).
    //   schedule() 이 죽은 세션에서 멈추므로 **여기서** 다시 켜 준다. 이 한 줄이 없으면 그 화면은 영영
    //   멈춘 채로 남는다 — 404 를 줄이려다 화면을 얼리는 것은 더 나쁜 교환이다.
    if (wasDead && !dead() && !pollTimer && src) schedule();
    //  이름은 목록이 나중에 실어 올 수 있다(옛 킥오프 세션) — 대화가 본자리면 그때 대화로 옮긴다(사람이 직접 고른 뒤에는 건드리지 않는다).
    if (!modeChosen && mode === 'term' && chatHome()) setMode('chat');
    if (!modeChosen && mode === 'term' && termBlank()) setMode('chat');   // #6827 — 액자는 숨은 채 다시 붙기를 기다린다
    // 반대 방향 — 터미널이 본자리인데 대화에 내려앉아 있으면 되돌린다.
    //  ⚠ 이 줄은 **한 틱 blip 에서 스스로 빠져나오는 유일한 출구**다
    //   (2026-09-08): 마운트 순간 행이 잠깐 «중단됨»이면 위 setMode 가 조용히 대화로 내렸는데, hasTerm() 이
    //   얼어 있던 종전엔 여기도 함께 막혀 그 탭이 영영 갇혔다. 이제 행이 건강해지는 다음 폴링에 돌아온다.
    //  ⚠ #3847 — 다만 프레임이 «박스 없음» 을 **두 번** 말한 뒤에는 자동으로 되돌리지 않는다(termGoneN 머리말).
    //  ⚠ #4794 — 숨겨 붙이는 동안(termWarm)은 여기서 넘기지 않는다 — 넘기는 때는 액자가 «그렸다» 고 알릴 때다.
    //   말을 보내 연 화면인데 열 때 터미널이 없었으면(목록 한 틱 지연) 곧바로 넘기지 않고 지금 숨겨 붙인다(warmOwed).
    if (termWarm && chatHome()) endTermWarm(false);
    if (warmOwed && !moving() && !modeChosen && mode === 'chat' && !chatHome() && hasTerm()) startTermWarm();
    //   말로 되살리는 중(reviving)에도 넘기지 않는다 — 곧 새 화면(같은 id 로 다시 마운트)이 숨겨 붙였다가 그린 순간 넘긴다. 그 사이 목록이 «살아 있다» 를
    //   먼저 실어 오면 종전엔 이 줄이 옛 화면을 빈 터미널로 넘겼고, 다시 마운트되며 대화창으로 돌아갔다가 또 터미널로 갔다(매니지드 실측 2026-10-16).
    //   #5620 — 걸쇠가 서 있는 동안(낡은 «살아 있음» 행)에도 넘기지 않는다 — 넘기면 죽은 터미널에 다시 붙었다 걷히며 깜빡이고 그 사이 걸쇠가 풀린다.
    //   #6458 — 입력칸에 쓰는 중이면 넘기지 않는다(말을 보낸 뒤 넘기는 갈래 · 숨겨 붙인 판을 끝내는 갈래와 같은 규칙). 넘기면 대화창이 숨으며
    //   입력칸이 초점을 잃어 아이폰 자판이 내려간다. 다 쓰고 보내거나 비우면 다음 목록 갱신이 넘긴다.
    const composingNow = document.activeElement === view.input && !!view.input.value.trim();
    if (!composingNow && !moving() && !goneByFrame && !termWarm && !reviving && !yieldTerm && !modeChosen && termGoneN < 2 && mode === 'chat' && !chatHome() && hasTerm()) setMode('term');
    paintPlace();   // #6827 — 컴퓨터가 끊겼거나 돌아왔다
    // 노드 세션(#1744) — 열 때는 대화 uuid 를 몰랐는데 목록 갱신이 가져왔다(행 claudeSessionId·logId): 이제 중앙 기록을 연다.
    //  같은 세션인데 uuid 가 바뀌었으면(/clear·압축) 새 기록으로 갈아탄다.
    const ls = logSrc();
    if (!destroyed && ls) {
      //  #4904 — 멤버 PC 세션만이다. 세션 호스트 좌표의 매니지드 행은 박스 기록을 지켜보고(watch), 그래도 src 가 비었으면
      //   그건 못 읽는 하네스(409)라 다시 열어도 같은 답이다 — 종전엔 그 좌표 때문에 목록 갱신마다 다시 열었다.
      //  #6827 — 꺼진 세션도 같다. 화면이 목록보다 먼저 물어 못 읽었으면 목록이 알려 준 자리에서 읽는다. 물어본 자리를 또 실어 온 것이면 여기서
      //   또 열지 않는다. 답을 못 받은 화면은 제 간격으로 다시 읽고(reopenSoon), 못 읽는 하네스는 다시 물어도 같은 답이다.
      if (!src && !!remoteNode() && !sameSrc(askedLog, ls)) { if (canType()) void open(); else rereadIfEmpty(); }
      //  #6827 — 대화는 같은데 기록의 자리(컴퓨터 이름)를 이제 알았다. 아직 아무것도 못 읽었으면 그 자리에서 읽는다. 읽던 화면은 그대로 둔다.
      else if (src && src.kind === 'log' && ls.kind === 'log' && src.sid === ls.sid && src.node !== ls.node && unread()) { src = null; rereadIfEmpty(); }
      else if (src && src.kind === 'log' && isBox() && ls.kind === 'log' && src.sid !== ls.sid) { src = ls; loadedFrom = loadedTo = 0; carry = ''; ctx = ctxNew(); view.idle(null); if (pollTimer) clearTimeout(pollTimer); schedule(); }
    }
  }
  /** #4996 되살린 직후의 «중단됨» 행은 되살리기 전 사실이다(revivedAt 머리말) — 그동안은 살아 있는 것으로 받는다. 옛 컴퓨터를 실어 온 행도 고쳐 받는다(#6706). */
  const trustRevived = (row: SessionChatTarget): SessionChatTarget => {
    const t = atPlace(row);
    return (revivedAt && Date.now() - revivedAt < REVIVE_TRUST_MS && t.id === target.id && (!t.alive || t.raw?.restorable) && !goneByFrame) ? aliveRow(t) : t;
  };

  const agentScreen: AgentScreen = { id: () => target.id, visible: visibleNow, reopen: reopenWithAgent };
  agentScreens.add(agentScreen);
  return {
    get id() { return target.id; },   // #6165 — 그 자리에서 새 id 를 이어받으면(adoptRevivedId) 그 id
    setFilesOn(on) { filesBtn.classList.toggle('sc-act-on', !!on); },
    update(t) { const was = target, wasDead = dead(); applyRow(trustRevived(t)); placeAfterRow(was, wasDead); },
    viewMode() { return viewNow(); },
    reshown() { reshown(); },
    revivedHere() { return !destroyed && revivedAt > 0 && Date.now() - revivedAt < REVIVE_TRUST_MS && !goneByFrame; },
    destroy() { destroyed = true; loginBar.destroy(); if (reopenTimer) clearTimeout(reopenTimer); if (termFrame) noteAsk(target.id, null); window.clearTimeout(placeTimer); window.clearTimeout(offTimer); if (termHold !== null) clearTimeout(termHold); endTermWarm(false); offSessInput(); if (pollTimer) clearTimeout(pollTimer); olderAuto.destroy(); stopWatchOutbox(); offEvents(); shownWatch.stop(); offViewers(); offSidebar?.(); offAppDoor?.(); wideMq?.removeEventListener('change', placeHead);
    phoneHeadMq.removeEventListener('change', placeHead); phoneHeadMq.removeEventListener('change', resetReading);
    agentScreens.delete(agentScreen);
    duoClose?.(); window.removeEventListener('message', onTermMsg); window.removeEventListener('resize', syncTermSafeArea); view.destroy(); },
  };
}


/** 지금 폰 폭인가(≤640, 50-mobile.css 폰 블록과 같은 문턱) — ⋯ 설정 창의 터미널 줄 이름을 폰 시트에 맞춘다(#4229 후속). */
function phoneNow(): boolean { try { return window.matchMedia(PHONE_MQ).matches; } catch { return false; } }
