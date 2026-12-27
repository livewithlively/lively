// 알림 판정·문구 — **데스크톱 앱 · 휴대폰 앱 · 서버 푸시가 함께 쓰는 한 벌** (#1842 → #6197).
//
// ── 왜 여기 있나 (#6197, 상민님 2026-12-14) ─────────────────────────────────────
//  «알림 등 데스크탑 앱, ios, 안드로이드가 공유해야 하는 기능들은 코드 구조상 중복 구현되지 않게.»
//  종전엔 이 판정이 데스크톱 앱(desktop/main/notify.mjs) 안에만 있었다. 휴대폰 푸시는 앱이 떠 있지 않을 때 와야 하므로
//  판정을 **서버**가 해야 하는데, 서버에 같은 규칙을 다시 적으면 «데스크톱 배너는 뜨는데 푸시는 안 온다(또는 말이 다르다)»
//  가 생긴다. 그래서 규칙을 여기 하나로 옮기고, 세 자리가 이 파일을 그대로 쓴다:
//   · 데스크톱 앱 — desktop/main/notify.mjs 가 다시 내보낸다(배너를 띄우고 누르는 일만 그 파일에 남았다).
//   · 서버 푸시 — src/push/*.ts 가 같은 함수로 사건을 고르고 같은 문구를 짓는다.
//   · 휴대폰 앱 — mobile/src 가 이 폴더를 번들에 넣는다(눌렀을 때 갈 화면의 검사).
//
// ── 이 파일의 규칙 ──────────────────────────────────────────────────────────────
//  · **순수 함수만** 둔다. Node·Electron·DOM·Capacitor 어느 것도 import 하지 않는다 — 세 실행 환경에서 같은 파일이 돈다.
//  · 확장자는 .mjs 다 — 어느 package.json 아래에 놓여도 ES 모듈로 읽힌다(데스크톱 설치본 · 서버 · 번들러).
//  · 고치면 kit/client-core/client-core.test.mjs 와 desktop/main/desktop-core.test.mjs(A·K·H 표)를 함께 본다.
//
// ★ 판정은 `agentState` 가 아니라 `awaiting`·`working` 을 본다 — 이게 이 파일의 핵심이자 유일한 함정이다.
//   `agentState` 는 **탭이 붙어 있을 때만** busy·waiting 을 준다(catalog.ts SessionInfo: "탭=온라인 규칙,
//   2026-07-23 상민님 확정" — 탭이 없으면 offline 이 덮는다). 그 값으로 알림을 만들면 **화면을 열어 둔 사람에게만**
//   알림이 가고, 자리를 뜬 사람(= 알림이 필요한 바로 그 사람)에겐 아무것도 안 뜬다. `awaiting`·`working` 은
//   같은 파일이 "접속 여부와 무관한 신호"라고 명시한 값이고, 회수(reaper)가 승인 대기 세션을 죽이지 않으려고
//   이미 이 값을 쓴다. 알림도 같은 진실을 봐야 한다.

/** 알림 종류 — 사용자가 켠 것만 뜬다(#1842 결정: 세 갈래). 서버 member_notify_pref 의 키와 같은 문자열이다(src/v6/notify-pref-store.ts). */
export const NOTIFY = {
  WAITING: "session_waiting",   // AI 가 내 결정을 기다린다(승인·선택) — 놓치면 AI 가 그대로 멈춰 선다
  DONE: "session_done",         // AI 가 시킨 일을 마쳤다 — 맡겨두고 딴 일 하던 사람에게
  PERSON: "person",             // 사람이 나를 불렀다(멘션·댓글·초대·앱 알림) — 판정은 서버(v6/notify-store.ts)가 한다
  // 세션 종료(정상·강제)는 **알리지 않는다**(원준 2026-08-24). 끝난 세션은 목록에서 확인하면 되고,
  //  배너로 부를 만큼 사람이 지금 해야 할 일이 없다. 알림은 '지금 나를 부르는 것'만 남긴다.
};

/** 기본 설정 — 사람이 끄기 전까지 셋 다 켠다. */
export const NOTIFY_DEFAULTS = { [NOTIFY.WAITING]: true, [NOTIFY.DONE]: true, [NOTIFY.PERSON]: true };

/** 한 번의 폴에서 개별 배너로 띄울 최대 수. 넘으면 한 장으로 묶는다(대량 전이가 알림 폭탄이 되지 않게). */
export const MAX_BANNERS = 3;

// 이름 없이 생성한 세션은 label 자체가 id다. 복원 전 번호도 걸러내되 «box-… 로그 확인» 같은 이름은 보존한다.
export function sessionNotifyName(id, ...candidates) {
  for (const candidate of candidates) {
    const name = String(candidate ?? "").trim();
    if (name && name !== id && !/^box-[a-z0-9-]+-[a-f0-9]{8}$/i.test(name)) return name;
  }
  return "";
}

/**
 * API 응답(`/api/ui/terminal/sessions`)에서 **판정에 필요한 값만** 뽑은 스냅샷.
 *  - 내 세션만 본다(`owned`) — 남의 세션 상태로 내 화면을 방해하지 않는다. 서버가 이미 사람 단위로 판정해 준다.
 *  - 셸 세션(harness=shell)은 제외 — AI 가 없으니 기다릴 사람도, 마칠 일도 없다(catalog.ts: exited 와 뜻이 다르다).
 * @returns {Map<string, {id:string,name:string,awaiting:boolean,working:boolean,helper?:boolean,machine?:boolean}>}
 */
export function snapshotSessions(sessions) {
  const out = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || !s.id || !s.owned) continue;
    if (s.harness === "shell") continue;
    out.set(String(s.id), {
      id: String(s.id),
      name: sessionNotifyName(s.id, s.title, s.label) || "이름 없는 세션",
      awaiting: !!s.awaiting,
      working: !!s.working,
      ...(s.helper === "connect" ? { helper: true } : {}),
      ...(s.task || s.kind === "auxiliary" ? { machine: true } : {}),   // #6832 — AI · 예약 작업이 연 세션
    });
  }
  return out;
}

/**
 * 스냅샷 두 장 → 알림 이벤트.
 *
 * | 이전 | 지금 | 이벤트 | 왜 |
 * |---|---|---|---|
 * | (스냅샷 없음) | * | **없음** | 콜드스타트 — 앱을 켠 순간 과거가 전부 알림으로 되살아나면 안 된다(#1571 실측 교훈) |
 * | awaiting=false | awaiting=true | WAITING | 사람의 결정을 기다리기 시작한 순간 |
 * | working=true | working=false | DONE | 돌던 작업이 멎었다. 단 같은 순간 awaiting 이면 WAITING 이 이긴다(그건 완료가 아니라 질문이다) |
 * | 목록에 없던 세션 | awaiting=true | WAITING | 새 세션이 곧장 승인부터 물을 수 있다(첫 툴 사용) |
 * | 목록에서 사라짐 | — | 없음 | 회수·정리는 사건이 아니다 |
 *
 * ⚠ 전이(edge)로만 만든다 — 상태(level)로 만들면 같은 대기가 폴링마다 다시 떠서 30초마다 같은 배너가 반복된다.
 * @param {Map|null} prev 직전 스냅샷(없으면 콜드스타트)
 * @param {Map} next 방금 받은 스냅샷
 * @param {object} [prefs] 유형별 on/off
 */
export function diffSessions(prev, next, prefs, ws = null) {
  if (!prev) return [];                                  // 콜드스타트: 기준선만 잡고 아무것도 알리지 않는다
  const on = { ...NOTIFY_DEFAULTS, ...(prefs || {}) };
  const where = wsLabelOf(ws);                           // #4054 — 폴링은 앱이 매인 워크스페이스의 목록이다
  const events = [];
  for (const [id, cur] of next) {
    const was = prev.get(id);
    // ① 대기 진입 — 새 세션이면 '대기 아님' 에서 온 것으로 본다(첫 관측이 이미 대기면 알린다)
    if (cur.awaiting && !(was && was.awaiting)) {
      if (on[NOTIFY.WAITING]) events.push({ kind: NOTIFY.WAITING, id, name: cur.name, ws: where });
      continue;                                          // 한 세션은 한 번에 한 사건만(대기가 완료를 이긴다)
    }
    if (!was) continue;                                  // 새 세션인데 대기도 아니면 알릴 것이 없다
    // ② 완료 — 돌던 게 멎었다
    // 첫 목록에 도우미 표시가 늦거나 일시적으로 사라져도 작업 완료를 알리지 않는다.
    // #6832 — AI · 예약 작업이 연 세션의 완료도 알리지 않는다(서버가 미는 길과 같은 규칙 — src/node/task-origin isMachineOpenedSession).
    if (!was.helper && !cur.helper && !was.machine && !cur.machine && was.working && !cur.working && !cur.awaiting) {
      if (on[NOTIFY.DONE]) events.push({ kind: NOTIFY.DONE, id, name: cur.name, ws: where });
    }
  }
  return events;
}

// ── 워크스페이스 표시 (#4054) ────────────────────────────────────────────────
// 신고(상민님 2026-09-17): "모든 알림에 대해 상단에 슬랙처럼 어느 워크스페이스의 알림인지 명시해야 할 것 같다."
//  한 사람이 워크스페이스 여럿에 속하고, 앱은 그 전부의 사건을 받는다(서버 notify-scope.ts). 배너가 워크스페이스를
//  말하지 않으면 사람은 «이게 어디 일이지»를 누르기 전엔 모르고, 앱은 어디로 가야 하는지 모른다.
//  그래서 **배너 맨 윗줄(제목)을 워크스페이스 이름**으로 쓰고, 무슨 일인지는 그 아래로 내린다. 휴대폰 푸시도 같다.

/** 배너 윗줄에 적을 워크스페이스 이름의 상한 — OS 가 제목을 한 줄로 자른다. */
export const WS_NAME_MAX = 60;

/**
 * 서버가 준 워크스페이스 표시를 **다시 본다**(순수). 모양이 아니면 null — 그때 배너·클릭은 종전 그대로다(구 게이트웨이).
 *  이름은 한 줄로 접어 자르고, 가는 길(via)은 셋 중 하나로 좁힌다. 입장 주소(enter)는 여기서 믿지 않는다 — 누를 때 enterUrlWith 가 본다.
 * @returns {{slug:string,name:string,current:boolean,via:"same"|"header"|"enter",enter?:string}|null}
 */
export function wsLabelOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = String(raw.slug ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return null;
  const via = raw.via === "enter" || raw.via === "header" ? raw.via : "same";
  const name = String(raw.name ?? "").replace(/\s+/g, " ").trim().slice(0, WS_NAME_MAX);
  const out = { slug, name, current: raw.current === true, via };
  if (via === "enter" && typeof raw.enter === "string") out.enter = raw.enter;
  if (via === "enter" && typeof raw.url === "string") out.url = raw.url;
  return out;
}

/** 무슨 일인지(종전 제목)와 그 내용(종전 본문). 본문 문구는 어미까지 끝맺는다(ui-copy-complete-sentence-endings). */
function eventText(event) {
  const name = String(event.name || "").slice(0, 120);
  if (event.kind === NOTIFY.WAITING) return { what: "확인을 기다려요", body: name + " — 눌러서 이어가세요.", short: name };
  if (event.kind === NOTIFY.DONE) return { what: "작업을 마쳤어요", body: name, short: name };
  if (event.kind === NOTIFY.PERSON) {
    const what = String(event.title || "라이블리"), body = String(event.body || "");
    return { what, body, short: body };
  }
  return { what: "라이블리", body: name, short: name };
}

/**
 * 워크스페이스 이름을 윗줄로 올린 모양. 부제를 그릴 수 있는 곳(macOS · iOS)은 부제로, 그 밖(Windows · 리눅스 · 안드로이드)은 본문 앞에 붙인다.
 *  Electron `subtitle` 은 macOS 전용이고, 안드로이드 알림에도 부제 칸이 없다.
 */
function withWorkspace(name, what, body, short, platform) {
  if (hasSubtitle(platform)) return { title: name, subtitle: what, body };
  return { title: name, body: short ? `${what} — ${short}` : what };
}

/** 이 OS 의 알림이 부제(제목 아래 한 줄)를 그리나 — macOS(darwin)와 iOS(ios)만. */
function hasSubtitle(platform) {
  return platform === "darwin" || platform === "ios";
}

/**
 * 이벤트 → 배너 문구.
 *  · 워크스페이스 이름을 알면 **제목 = 워크스페이스**(#4054), 무슨 일인지는 부제(macOS · iOS) 또는 본문 앞.
 *  · 모르면 종전 모양 — 제목은 **무슨 일인지**(어느 세션인지는 본문). macOS·Windows 모두 제목을 굵게 한 줄로
 *    보여주므로, 세션 이름이 길면 제목에 두면 잘려서 무슨 일인지 자체를 잃는다.
 * @param {object} event  diffSessions·streamEvent·pickPersonEvents 가 만든 사건(`ws` 가 붙어 있을 수 있다)
 * @param {string} [platform]  process.platform 또는 "ios" · "android" — 부제를 쓸지 가른다
 */
export function bannerFor(event, platform = "linux") {
  const t = eventText(event);
  const ws = wsLabelOf(event.ws);
  if (ws && ws.name) return withWorkspace(ws.name, t.what, t.body, t.short, platform);
  return { title: t.what, body: t.body };
}

/** 묶음이 한 워크스페이스의 것인가 — 전부 같은 slug 이고 이름이 있으면 그 표시, 아니면 null. */
function oneWorkspace(events) {
  let first = null;
  for (const e of events) {
    const ws = wsLabelOf(e.ws);
    if (!ws || !ws.name) return null;
    if (!first) first = ws;
    else if (first.slug !== ws.slug) return null;
  }
  return first;
}

/** 여러 건을 한 장으로 묶을 때의 문구. 종류가 섞이면 '알림'으로 뭉뚱그리고, 워크스페이스가 섞이면 그 수를 말한다. */
export function digestFor(events, platform = "linux") {
  const n = events.length;
  const kinds = new Set(events.map((e) => e.kind));
  const base = kinds.size === 1 && kinds.has(NOTIFY.WAITING) ? { title: "확인을 기다려요", body: `세션 ${n}개가 내 결정을 기다리고 있어요.` }
    : kinds.size === 1 && kinds.has(NOTIFY.DONE) ? { title: "작업을 마쳤어요", body: `세션 ${n}개가 일을 끝냈어요.` }
      : { title: "라이블리", body: `새 알림이 ${n}개 있어요.` };
  const ws = oneWorkspace(events);
  if (ws) {
    const out = { title: ws.name, body: base.body };
    if (hasSubtitle(platform) && base.title !== "라이블리") out.subtitle = base.title;   // 부제는 무슨 일인지 말할 게 있을 때만
    return out;
  }
  const places = new Set(events.map((e) => wsLabelOf(e.ws)?.slug).filter(Boolean));
  if (places.size > 1) return { title: "라이블리", body: `워크스페이스 ${places.size}곳에서 새 알림이 ${n}개 왔어요.` };
  return base;
}

/** 배너를 몇 장 띄울지 — 적으면 개별로, 많으면 묶음 한 장으로. 순수 판정이라 표로 못박는다. */
export function planBanners(events, max = MAX_BANNERS, platform = "linux") {
  if (!events.length) return [];
  if (events.length <= max) return events.map((e) => ({ ...bannerFor(e, platform), event: e }));
  return [{ ...digestFor(events, platform), event: null }];
}

/**
 * 세션 화면으로 가는 해시. **id 를 검증한다** — 이 문자열은 웹 창의 주소로 들어가므로, 서버 응답을 그대로
 *  믿고 붙이면 게이트웨이가 깨졌을 때 임의 주소로 튄다. 세션 id 는 `box-<사람>-<hex>` 꼴이다.
 * @returns {string|null} 형식이 아니면 null(그 경우 호출부는 그냥 앱 창만 띄운다)
 */
export function sessionHash(id) {
  const s = String(id || "");
  return /^[A-Za-z0-9_.-]{1,120}$/.test(s) ? "#/s/" + s : null;
}

// ── 사람 알림 (#1842 2차) ────────────────────────────────────────────────────
// 세션 알림과 **판정 위치가 다르다**: 세션은 스냅샷 두 장을 앱이 견주지만(서버엔 '전이'라는 개념이 없다),
//  사람 알림은 서버가 "since 이후 나에게 온 것"을 이미 골라 준다(/api/ui/notify/feed). 앱이 할 일은
//  ① 처음 켰을 땐 기준선만 잡고 ② 이미 띄운 것을 다시 안 띄우는 것, 둘뿐이다. 서버 푸시(src/push)도 같은 둘을 한다.
//
// ⚠ 커서(since)만으로는 중복을 못 막는다. 폴 경계에 걸친 사건은 두 번 잡힐 수 있고(같은 초에 들어온 것),
//  시계가 뒤로 갈 수도 있다. 그래서 **본 것의 key 를 따로 기억한다** — #1571 이 같은 이유로 커서를
//  신뢰의 근거로 쓰지 말라고 못박았다("중복 방지는 항상 유니크 인덱스가 책임진다").

/** 이미 띄운 사람 알림 key 를 기억하는 상한 — 넘으면 오래된 것부터 잊는다(메모리 상한). */
export const SEEN_MAX = 300;

/**
 * 서버 피드 → 배너로 띄울 것.
 * @param {Array} items /api/ui/notify/feed 의 items
 * @param {Set<string>|null} seen 이미 띄운 key(호출자가 들고 있다). **null 이면 콜드스타트** — 기준선만 잡는다
 * @param {object} [prefs] 유형별 on/off
 * @returns {Array} 배너로 만들 이벤트(호출자가 seen 에 넣는다)
 */
export function pickPersonEvents(items, seen, prefs, ws = null) {
  const on = { ...NOTIFY_DEFAULTS, ...(prefs || {}) };
  const rows = Array.isArray(items) ? items : [];
  if (!seen) return [];                              // 콜드스타트: 앱을 켠 순간 지난 24시간이 배너로 쏟아지면 안 된다
  if (!on[NOTIFY.PERSON]) return [];
  const where = wsLabelOf(ws);                       // #4054 — 이 피드는 앱이 매인 워크스페이스의 것이다
  const out = [];
  for (const it of rows) {
    const key = String(it && it.key || "");
    if (!key || seen.has(key)) continue;
    out.push({ kind: NOTIFY.PERSON, id: null, key, link: personLink(it && it.link),
      title: String(it.text && it.text.title || "라이블리"), body: String(it.text && it.text.body || ""), ws: where });
  }
  return out;
}

/** 본 key 를 기록하고 상한을 넘으면 오래된 것부터 버린다(Set 은 삽입 순서를 지킨다). */
export function rememberSeen(seen, events, max = SEEN_MAX) {
  for (const e of events) if (e.key) seen.add(e.key);
  while (seen.size > max) seen.delete(seen.values().next().value);
  return seen;
}

/**
 * 사람 알림이 가리키는 화면 해시. 서버가 준 값이라도 **형식을 다시 본다** — 그 문자열이 웹 창의 주소가 되므로,
 *  게이트웨이가 깨졌거나 중간에 바뀌었을 때 임의 주소로 튀는 길을 두지 않는다(sessionHash 와 같은 이유).
 * @returns {string|null} `#/…` 형태가 아니면 null → 호출부는 앱 창만 띄운다
 */
export function personLink(link) {
  const s = String(link || "");
  return HASH_RE.test(s) ? s : null;   // #4769 ?·=·& — 앱 알림은 #/open/<앱>?ch=…&m=…&t=… 로 그 자리를 가리킨다
}

/** 여러 건이면 개별 배너 대신 한 장으로 — 세션 쪽 planBanners 와 같은 규칙(워크스페이스 윗줄 포함)을 사람 알림에도 적용한다. */
export function planPersonBanners(events, max = MAX_BANNERS, platform = "linux") {
  if (!events.length) return [];
  if (events.length <= max) return events.map((e) => ({ ...bannerFor({ ...e, kind: NOTIFY.PERSON }, platform), event: e }));
  return [{ ...digestFor(events.map((e) => ({ ...e, kind: NOTIFY.PERSON })), platform), event: null }];
}

// ── 실시간 스트림 (#1842 3차) ────────────────────────────────────────────────
// 30초 폴링으로는 "AI 를 여러 개 병렬로 돌리다 끝나는 것마다 바로 받는다"가 성립하지 않는다. 게이트웨이는
//  하네스 훅 보고를 받는 순간 이미 그 사실을 아니까(#1221), 그 순간을 SSE 로 밀어 준다(/api/ui/notify/stream).
//  서버 푸시(src/push)는 **같은 사건을 같은 자리에서** 받아 아래 streamEvent 로 고른다 — 데스크톱과 휴대폰이 같은 사건에만 운다.
//
// ⚠ 신호원이 둘이 됐다 — **같은 사건을 다른 축으로 표현한다.** 헷갈리면 중복 배너가 된다:
//   · 스트림: 하네스가 보고한 **실행 단계 전이**(busy·waiting·idle). 사건이 일어난 그 순간.
//   · 폴링:  세션 목록의 **awaiting·working 플래그**. 30초마다 스냅샷 두 장을 견준 결과.
//  그래서 **스트림이 붙어 있는 동안 폴링은 배너를 만들지 않는다**(스냅샷 갱신만 계속한다 — 연결이 끊기면
//  폴링이 그 자리에서 이어받아야 하므로 기준선은 늘 최신이어야 한다). 데스크톱 main.mjs 가 그 게이팅을 한다.

/**
 * 실행 단계 전이 → 알림 종류. **판정은 여기 한 곳**이다(서버 버스는 사실만 싣고 해석하지 않는다).
 *
 * | prev | phase | 결과 | 왜 |
 * |---|---|---|---|
 * | ≠waiting | waiting | WAITING | 사람의 결정을 기다리기 시작했다 |
 * | busy | idle | DONE | 돌던 작업이 끝났다 — **이게 병렬 세션에서 가장 자주 기다리는 신호다** |
 * | (없음) | idle | 없음 | 첫 보고가 idle 이면 '끝난 것'이 아니라 그냥 쉬고 있는 것이다 |
 * | idle | busy | 없음 | 일을 시작한 건 알릴 일이 아니다 |
 * | 같은 값 | 같은 값 | 없음 | 하트비트(서버가 애초에 전이로 안 친다) |
 */
export function phaseEventKind(prev, phase) {
  if (phase === "waiting" && prev !== "waiting") return NOTIFY.WAITING;
  if (phase === "idle" && prev === "busy") return NOTIFY.DONE;
  return null;
}

/** 스트림 이벤트 → 배너로 만들 사건(끈 종류·이미 본 key 는 거른다). 없으면 null. */
export function streamEvent(ev, seen, prefs) {
  if (!ev || ev.type !== "session" || !ev.id) return null;
  const kind = phaseEventKind(ev.prev ?? null, ev.phase);
  if (!kind) return null;
  const on = { ...NOTIFY_DEFAULTS, ...(prefs || {}) };
  if (!on[kind]) return null;
  const key = String(ev.key || `s:${ev.id}:${ev.phase}`);
  if (seen && seen.has(key)) return null;              // 재연결 직후 같은 사건이 다시 올 수 있다
  return { kind, id: String(ev.id), key, name: sessionNotifyName(ev.id, ev.name) || "이름 없는 세션", ws: wsLabelOf(ev.ws) };
}

/**
 * SSE 바이트 조각 → 이벤트. 프레임은 빈 줄로 끝나므로 **마지막 미완성 프레임은 버퍼에 남긴다**
 *  (그걸 그냥 파싱하면 반쪽 JSON 을 만나 조용히 사건을 잃는다).
 * @returns {{events: object[], rest: string}}
 */
export function parseSse(buffer) {
  const parts = String(buffer || "").split("\n\n");
  const rest = parts.pop() ?? "";                       // 마지막 조각은 아직 안 끝났다
  const events = [];
  for (const frame of parts) {
    const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) continue;                                // 주석(`: ping`)·이벤트명만 있는 프레임
    try { events.push(JSON.parse(data)); } catch { /* 깨진 프레임 하나가 스트림을 끊지 않는다 */ }
  }
  return { events, rest };
}

/** 재연결 대기(ms) — 지수 백오프에 상한. 게이트웨이가 재시작 중일 때 초당 재접속으로 때리지 않는다. */
export function reconnectDelay(attempt) {
  const n = Math.max(0, Number(attempt) || 0);
  return Math.min(30_000, 1_000 * Math.pow(2, Math.min(n, 5)));   // 1s 2 4 8 16 32→30s 상한
}

/**
 * 방금 끊긴 스트림이 **백오프를 되돌려도 되는 연결이었나** (#2041).
 *
 * ⚠ 웹 셸에서 같은 코드 모양이 실제로 폭주를 냈다(브라우저 실측 2026-08-26): 붙는 데 성공한 순간
 *  재시도 횟수를 0 으로 되돌렸더니, 서버가 붙자마자 끊는 상황에서 **20초에 19번** 재접속했다
 *  (연결 성공 → 즉시 종료 → 백오프 0 → 1초 뒤 또). 지수 백오프를 써 놓고 매번 첫 칸으로 돌아간 것이다.
 *  그래서 '붙었나'가 아니라 **'붙어서 얼마나 살았나'**로 판정한다 — 잠깐 살다 죽은 연결은 실패의 한 종류다.
 *
 * ⚠ 같은 규칙이 웹에도 한 벌 있다(web/v2/sse.ts `stableConnection`, 같은 값). 웹은 번들러 없이 tsc 산출물을 그대로
 *  서빙해 이 폴더를 import 하지 못한다 — 고칠 땐 둘 다 본다.
 */
export function stableStream(connectedMs) {
  return (Number(connectedMs) || 0) >= 10_000;
}

// ── 누르면 갈 주소의 검사 (#4054) ─────────────────────────────────────────────
//  서버가 준 값이라도 **다시 본다**. 그 문자열은 사람의 창(데스크톱 앱 · 브라우저 · 휴대폰 앱 웹뷰)이 열 주소가 된다.

/** 화면 해시의 모양 — `#/` 로 시작하고 쓸 수 있는 글자만. #4769 앱 알림의 물음표 뒤 값까지. */
export const HASH_RE = /^#\/[A-Za-z0-9/_.:%?=&-]{1,240}$/;
const ENTER_PATH_RE = /^\/ws\/[0-9a-fA-F-]{36}\/enter$/;

/**
 * 계정 서버 입장 주소 + 착지 해시 → 열 주소(순수). 서버가 준 값이라도 **다시 본다**:
 *  출처가 아는 계정 서버(cpOrigins) 중 하나 · 경로 `/ws/<uuid>/enter` · 쿼리·조각·계정정보 없음 · 해시는 화면 해시 모양.
 * @param {string} enter 계정 서버가 준 입장 주소
 * @param {string} hash  `#/…` 착지 해시(sessionHash·personLink 결과)
 * @param {string[]} cpOrigins 아는 계정 서버 출처들(예: https://app.lvly.io)
 * @returns {string|null}
 */
export function enterUrlWith(enter, hash, cpOrigins) {
  let u;
  try { u = new URL(String(enter || "")); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!(Array.isArray(cpOrigins) ? cpOrigins : []).includes(u.origin)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (!ENTER_PATH_RE.test(u.pathname)) return null;
  if (!HASH_RE.test(String(hash || ""))) return null;
  return `${u.origin}${u.pathname}?to=${encodeURIComponent(hash)}`;
}

/**
 * 다른 워크스페이스의 웹 화면 주소 + 착지 해시 → 열 주소(순수). 서버가 준 값이라도 **다시 본다**:
 *  호스트가 정확히 `<그 워크스페이스 slug>.<매인 게이트웨이 호스트의 상위 도메인>` 이고(형제 테넌트만),
 *  스킴·포트가 매인 게이트웨이와 같고, 경로가 `/ui/` 이며 쿼리·조각·계정정보가 없을 때만.
 * @returns {string|null}
 */
export function tenantUrlWith(url, slug, hash, gatewayUrl) {
  let u, gw;
  try { u = new URL(String(url || "")); gw = new URL(String(gatewayUrl || "")); } catch { return null; }
  const labels = gw.hostname.toLowerCase().split(".");
  if (labels.length < 3) return null;                                   // 상위 도메인이 한 칸이면 형제를 가를 수 없다
  const want = `${String(slug || "").toLowerCase()}.${labels.slice(1).join(".")}`;
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(String(slug || ""))) return null;
  if (u.protocol !== gw.protocol || u.port !== gw.port || u.hostname.toLowerCase() !== want) return null;
  if (u.hostname.toLowerCase() === gw.hostname.toLowerCase()) return null;   // 매인 곳은 이 길로 오지 않는다
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/ui/") return null;
  if (!HASH_RE.test(String(hash || ""))) return null;
  return `${u.origin}/ui/${hash}`;
}
