// 앱 알림의 **판정과 정규화**(#1891). 순수 — DB·시계·네트워크를 모르고, 부르는 쪽이 값을 넣어 준다.
//
// 왜 순수로 떼어 뒀나: 여기 담긴 규칙(권한 fail-closed · 외부 href 차단 · 전이에만 반응 · 중복 억제)은
//  전부 "안 되면 조용히 안 되는" 종류라 실행 경로에 묻어 두면 회귀를 눈으로 못 잡는다.
//  실제 발송·저장은 src/apps/notify.ts, 자동 알림 배선은 src/terminal/sessions.ts 가 한다.

/** 알림 배너 한 줄이 감당하는 길이 — 넘으면 자른다(거부하지 않는다). OS 배너는 어차피 더 짧게 줄인다. */
export const NOTIFY_TITLE_MAX = 120;
export const NOTIFY_BODY_MAX = 400;
/** 같은 dedupe_key 를 이 시간 안에 다시 쏘면 새 알림을 만들지 않는다(하네스 상태 떨림 방어). */
export const NOTIFY_DEDUPE_COOLDOWN_MS = 60_000;

export type NotifyDenial =
  | "notify-app-required"          // 앱 신원이 없다 — 알림은 앱이 보내는 것이다
  | "notify-permission-missing"    // 매니페스트에 permissions.notifications 가 없다
  | "notify-grant-missing"         // 그 멤버의 활성 grant 가 없다
  | "notify-event-invalid"        // 사건 번호를 자르거나 비우면 서로 다른 알림이 하나로 묶인다
  | "notify-title-required";       // 제목이 비었다

/**
 * 이 호출이 알림을 쏠 수 있나. 허용이면 null, 아니면 사유.
 *
 * ⚠ **fail-closed** — 셋 중 하나라도 없으면 거부한다. "권한은 나중에" 로 열어 두면 그 나중이 오지 않고,
 *  그동안 아무 앱이나 사용자 이름으로 배너를 띄울 수 있게 된다.
 */
export function decideNotifyAllowed(input: {
  appId: string | null | undefined;
  declaresNotifications: boolean;
  hasActiveGrant: boolean;
  /** 이 앱이 제품 자신인가(source.kind === "builtin"). 빌트인은 동의를 따로 받지 않는다 — 아래 참조. */
  isBuiltin?: boolean;
}): NotifyDenial | null {
  if (!input.appId) return "notify-app-required";
  if (!input.declaresNotifications) return "notify-permission-missing";
  // ★ 빌트인은 grant 를 요구하지 않는다(2026-08-26 결정).
  //  grant 가 답하는 질문은 "**남의 앱**이 내 이름으로 행동해도 되나" 다. ai-session 은 남의 앱이 아니라
  //  지금 내가 쓰고 있는 화면 자체다 — 세션을 여는 데 동의가 필요 없는데 그 세션이 나를 부르는 데만
  //  동의를 요구하는 건 앞뒤가 맞지 않는다.
  //  ⚠ 그리고 실제로 죽어 있었다: 동의 창은 **런치패드에서 앱을 열 때만** 뜨는데 세션은 그 경로로 열리지
  //   않는다 → 아무도 ai-session grant 를 가진 적이 없고, 그래서 알림 이력이 한 사람(수동 부여)에게만
  //   쌓였다(dev 실측 2026-08-26: 조직 전체 grant 4건이 전부 테스트로 만든 것).
  //  끄는 수단은 [내 정보 ▸ 알림] 토글이 이미 준다(#1842 — "끌 수단 없는 알림은 만들지 않는다").
  //  서드파티(installed·git·path)는 그대로 fail-closed 다.
  if (!input.isBuiltin && !input.hasActiveGrant) return "notify-grant-missing";
  return null;
}

/** 개행·탭·제어문자를 공백 한 칸으로 접는다 — OS 알림 배너가 여러 줄을 만나면 깨진다. */
function flatten(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * 알림 클릭이 향할 곳 — **우리 화면 안**만 받는다.
 *
 * ⚠ 외부 URL 을 그대로 두면 알림이 곧 피싱 경로가 된다("작업이 끝났어요" 배너를 누르면 남의 사이트).
 *  `//evil.tld`(스킴 상대)와 `javascript:` 도 같은 이유로 버린다. 버릴 때 **알림 자체는 살린다** —
 *  링크가 없다고 알림이 안 오는 건 사용자에게 더 나쁘다.
 */
export function safeHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const h = href.trim();
  if (!h) return null;
  // 브라우저가 / 뒤의 역슬래시를 / 로 바꾸거나 탭·개행을 지우면 외부 주소가 된다.
  if (h.includes("\\") || /[\t\r\n]/.test(h)) return null;
  if (h.startsWith("//")) return null;                 // 스킴 상대 = 외부
  if (!h.startsWith("#/") && !h.startsWith("/")) return null;  // 절대 URL·javascript: 등 전부 여기서 걸린다
  return h;
}

// ── 알림의 종류(kind)와 「확인할 것」 범위(scope) — #4180 ─────────────────────────────────
//  회의(2026-09-21 상민·원준): «세션 알림(완료됐어요/답을 기다려요)은 확인할 것에서 뺀다 — 하루에 세션 수십 개면 모든 답이
//  쌓여 무의미하다. 알림은 내용이 있어야 한다(누가 댓글을 달았다·나를 태그했다). 리브가 답하면 알림. 앱들도 보낼 것이다.»
//  그래서 알림은 **종류**를 갖고, 「확인할 것」(inbox)은 종류로 거른다. 배너(브라우저·데스크톱)는 전부(all) 본다 —
//  세션 대기 배너는 8/24 결정(«지금 내가 뭔가 해야 하는 순간»)대로 남는다. 두 표면이 같은 저장소를 다른 렌즈로 본다.
//  #3870 — invite: 누가 나를 세션에 초대했다(사람이 나를 지목한 일이라 「확인할 것」 에 선다 · terminal/session-invite.ts).
export const NOTIFY_KINDS = ["app", "session", "liv", "comment", "mention", "invite"] as const;
export type NotifyKind = typeof NOTIFY_KINDS[number];
/** 모르는 값은 'app' — 앱 토큰 경로는 종류를 못 정한다(서버 코드만 정한다). */
export function normalizeKind(v: unknown): NotifyKind {
  return typeof v === "string" && (NOTIFY_KINDS as readonly string[]).includes(v) ? (v as NotifyKind) : "app";
}
/** 「확인할 것」에 **안** 서는 종류 — 세션 대기·완료 하나뿐이다. 늘리려면 여기 한 줄. */
export const INBOX_HIDDEN_KINDS: readonly NotifyKind[] = ["session"];
export function inInbox(kind: string): boolean { return !(INBOX_HIDDEN_KINDS as readonly string[]).includes(kind); }
/** 조회 범위 — inbox(확인할 것 · 기본) / all(배너·전부). 모르는 값은 좁은 쪽(inbox). */
export type NotifyScope = "inbox" | "all";
export function normalizeScope(v: unknown): NotifyScope { return v === "all" ? "all" : "inbox"; }
/** actor(구성원 id) 다듬기 — 빈 값은 null, 길면 자른다. 형식은 검증하지 않는다(외부 미러 신원도 온다). */
export function normalizeActor(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim().slice(0, 120) : "";
  return s || null;
}

export interface NormalizedNotification {
  title: string;
  body: string | null;
  href: string | null;
  dedupeKey: string | null;
  eventId: string | null;
}

/** 저장 직전 모양으로 다듬는다. 사건 번호는 같은 사건인지 판정하므로 자르지 않는다. */
export function normalizeNotification(input: {
  title?: unknown; body?: unknown; href?: unknown; dedupe_key?: unknown; event_id?: unknown;
}): { ok: true; value: NormalizedNotification } | { ok: false; denial: NotifyDenial } {
  const title = flatten(typeof input.title === "string" ? input.title : "").slice(0, NOTIFY_TITLE_MAX);
  if (!title) return { ok: false, denial: "notify-title-required" };
  const bodyRaw = flatten(typeof input.body === "string" ? input.body : "").slice(0, NOTIFY_BODY_MAX);
  const key = typeof input.dedupe_key === "string" ? input.dedupe_key.trim().slice(0, 200) : "";
  const eventId = typeof input.event_id === "string" ? input.event_id.trim() : null;
  if (input.event_id !== undefined && (!eventId || eventId.length > 200 || eventId.includes("\0"))) {
    return { ok: false, denial: "notify-event-invalid" };
  }
  return {
    ok: true,
    value: { title, body: bodyRaw || null, href: safeHref(input.href), dedupeKey: key || null, eventId },
  };
}

/**
 * 중복 억제 — 같은 key 의 직전 알림이 쿨다운 **안**이면 새로 만들지 않는다.
 *
 * 경계는 "정확히 쿨다운만큼 지났으면 허용"이다(`>=`). key 가 없으면 억제하지 않는다 —
 *  호출자가 억제를 원하지 않는다고 명시한 것으로 본다.
 */
export function shouldSuppressDuplicate(
  dedupeKey: string | null,
  lastSentAtMs: number | null,
  nowMs: number,
  cooldownMs: number = NOTIFY_DEDUPE_COOLDOWN_MS,
): boolean {
  if (!dedupeKey || lastSentAtMs === null) return false;
  return nowMs - lastSentAtMs < cooldownMs;
}

/**
 * 처음 보는 대기 세션을 «놓친 알림» 으로 볼 수 있는 최대 나이(초) — 마지막 작업 시각 기준 (#3741).
 *
 * 왜 30분인가: 이 유예가 **살리려는** 것은 «게이트웨이가 내려간 동안 새로 생긴 대기» 하나뿐이고,
 *  그 창은 롤·재시작 길이(분 단위)다. 30분이면 그걸 넉넉히 덮는다. 반대로 **막으려는** 것은 며칠씩
 *  대기 상태로 앉아 있던 노드 세션 수백 건이라, 두 모집단이 시간축에서 멀찍이 갈린다 — 임계값이
 *  민감하지 않다는 뜻이다(1분을 30분으로 바꿔도 결론이 안 바뀐다).
 */
export const AWAITING_FIRST_SIGHT_MAX_AGE_SEC = 30 * 60;

/**
 * ai-session 자동 알림(#1891) — "유저의 액션을 필요로 하는 상태"로 **전이**한 세션만 고른다.
 *
 * @param previous 직전 관측(세션 id → awaiting 이었나)
 * @param observed 이번 관측 — **이번에 보인 세션만** 담는다
 * @returns notify: 알림 보낼 세션 id · next: 다음 비교에 쓸 상태
 *
 * ⚠ 규칙 셋:
 *  · **전이에만 반응한다.** awaiting 이 유지되는 동안 매 폴링마다 쏘면 1분에 세 번 울린다.
 *  · **관측에서 사라진 세션의 상태는 지우지 않는다.** 잠깐 목록에 안 잡힌 것과 "사용자가 답을 했다"를
 *    구분할 수 없다. 지워 버리면 다시 나타날 때 false→true 로 읽혀 **알림이 중복**된다.
 *  · **첫 관측이 곧 전이는 아니다** (#3741) — 아래 머리말.
 *
 * ── 첫 관측 유예 (#3741, 2026-09-09) ─────────────────────────────────────────
 * 종전엔 «처음 보는 세션이 awaiting 이면 곧바로 알린다» 였다(`previous.get(id) ?? false`). 그건
 *  **게이트웨이가 죽어 있던 동안 놓친 알림**을 살리려는 의도였고, 보는 세션이 게이트웨이 자기 tmux
 *  뿐일 때는 옳았다 — 재기동 창은 분 단위라 «처음 봤다» 가 곧 «그 사이에 생겼다» 였다.
 *
 * 그 전제가 #3741 에서 깨진다. 스윕이 **노드 스냅샷까지** 보게 되면 여태 한 번도 이 스윕에
 *  들어온 적 없는 멤버 PC 세션이 한꺼번에 들어온다(실측 2026-09-08 `lively-46e3`: 456 중 **442**).
 *  그것들은 며칠씩 대기 상태로 앉아 있으므로, 유예가 없으면 **배포 직후 첫 스윕에 수백 건이**
 *  사람에게 간다. «놓친 알림 복구» 가 «알림 폭풍» 이 되는 지점이다.
 *
 * 그래서 첫 관측은 **마지막 작업 시각**으로 가른다 — 최근에 움직였으면 놓친 알림이고, 오래 멈춰
 *  있었으면 그냥 원래 그 상태였던 것이다. 나이를 모르면(값이 없거나 0) **안 알린다**: 이 유예가
 *  막으려는 것이 폭풍이므로 모르는 쪽은 조용한 편으로 붙인다.
 * ⚠ **전이(false→true)는 이 유예와 무관하다** — 나이가 아무리 오래돼도 알린다. 지금 막 대기가 된
 *  것이고, 그건 이 알림의 존재 이유 그 자체다.
 */
export function pickAwaitingTransitions(
  previous: ReadonlyMap<string, boolean>,
  observed: ReadonlyArray<{ id: string; awaiting: boolean; lastActive?: number }>,
  nowSec: number = Math.floor(Date.now() / 1000),
  firstSightMaxAgeSec: number = AWAITING_FIRST_SIGHT_MAX_AGE_SEC,
): { notify: string[]; next: Map<string, boolean> } {
  const next = new Map(previous);
  const notify: string[] = [];
  for (const s of observed) {
    const seen = previous.has(s.id);
    const was = previous.get(s.id) ?? false;
    //  전이는 무조건. 첫 관측은 «최근에 움직였나» 를 통과해야 한다(머리말).
    if (s.awaiting && !was && (seen || freshEnoughForFirstSight(s.lastActive, nowSec, firstSightMaxAgeSec))) {
      notify.push(s.id);
    }
    next.set(s.id, s.awaiting);
  }
  return { notify, next };
}

/**
 * 처음 보는 대기 세션을 «놓친 알림» 으로 볼 만큼 최근인가 (순수).
 *
 *  · 값이 없거나 0 이면 **아니다** — 0 은 «한 번도 안 움직였다»(tmux `@box_last_busy` 미설정)이지
 *    «방금» 이 아니다. 노드 스냅샷 세션에 이 값이 비어 오는 경우가 여기로 온다.
 *  · 경계는 **포함**이다(신선도 판정의 다른 자리와 같은 관례).
 *  · 미래 시각(시계 어긋남)은 «최근» 으로 본다 — 음수 나이를 «오래됨» 으로 읽으면 정상 세션이 조용해진다.
 */
export function freshEnoughForFirstSight(
  lastActiveSec: number | undefined | null, nowSec: number, maxAgeSec: number,
): boolean {
  if (!lastActiveSec) return false;
  return nowSec - lastActiveSec <= maxAgeSec;
}

// ── 사람이 앱마다 끈 알림(#4769, 원준 2026-10-17 «사람마다 자기의 앱 종류마다 알림이 올지 말지를 한 워크스페이스 안에서 끄고 킬 수 있도록») ──
//  매니페스트 선언 · grant 와는 다른 축이다: grant 는 «이 앱이 내 이름으로 행동해도 되나», 이것은 «이 앱이 나를 불러도 되나».
//  [나 ▸ 알림] 의 앱 줄이 끄면 member_notify_pref.prefs.apps 에 `{ <앱 id>: false }` 로 적힌다 — **꺼진 앱만** 적는다(기본은 켜짐이라
//  켠 앱을 적으면 앱이 늘수록 설정이 자란다). 빌트인(제품 자신)은 종류 토글(session_waiting · session_done · person)이 맡으므로 여기 안 걸린다.
export const NOTIFY_APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** 저장할 꼴로 정리 — false 인 앱 id 만 남긴다(true · 모르는 값 · 앱 id 꼴이 아닌 키는 버린다). 객체가 아니면 빈 표. */
export function normalizeAppMutes(src: unknown): Record<string, false> {
  const out: Record<string, false> = {};
  if (!src || typeof src !== "object" || Array.isArray(src)) return out;
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    const id = String(k).trim();
    if (v === false && NOTIFY_APP_ID_RE.test(id)) out[id] = false;
  }
  return out;
}

/** 이 사람이 이 앱의 알림을 껐나. 빌트인은 늘 false(종류 토글이 맡는다). 표가 없으면 안 끈 것. */
export function isAppMutedByMember(apps: Record<string, unknown> | null | undefined, appId: string, isBuiltin = false): boolean {
  if (isBuiltin) return false;
  return !!apps && typeof apps === "object" && apps[appId] === false;
}
