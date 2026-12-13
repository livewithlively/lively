// 셸의 판정 — «지금 문서가 무엇인가» · «처음 켰을 때 어디로 가나» (순수 · 시험은 test/pages.test.mjs).
//
//  셸은 웹뷰의 **모든 문서**에 들어가므로(LivelyShell 주입), 먼저 자기가 어디에 들었는지 안다:
//   · app       — 앱 자체 화면(www/index.html · iOS capacitor://localhost · 안드로이드 https://localhost). 로그인 단추가 여기 있다.
//   · login     — 계정 서버의 로그인 화면. 앱은 그 화면을 쓰지 않는다(로그인은 시스템 브라우저에서 한다) — 여기 닿았다는 것은
//                 계정 세션이 풀렸다는 뜻이다(만료 · 웹에서 로그아웃). 판정은 데스크톱과 같은 함수(account.mjs accountLoginNavigation).
//   · workspace — 워크스페이스 웹 화면(`<slug>.<계정 서버 호스트>/ui/…`). 푸시를 켜고, 다음에 켤 때 곧장 올 곳으로 기억한다.
//   · cloud     — 그 밖의 우리 주소(계정 서버의 입장 · 교환 같은 지나가는 주소, 워크스페이스의 /ui 밖 경로).
//   · foreign   — 우리 주소가 아니다. 셸은 아무것도 하지 않는다(그 문서에 앱 기능을 열지 않는다).
//  «우리 주소인가» 는 공유 코어의 isInAppUrl 하나로 가른다 — 웹뷰 설정(allowNavigation)도 같은 규칙에서 짓는다(scripts/gen-config.mjs).
import { isInAppUrl } from "../../../kit/client-core/app-links.mjs";
import { accountLoginNavigation } from "../../../kit/client-core/account.mjs";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const originOf = (raw) => { try { return new URL(String(raw || "")).origin; } catch { return ""; } };
const hostOf = (raw) => { try { return new URL(String(raw || "")).host.toLowerCase(); } catch { return ""; } };

/**
 * 지금 문서의 종류(순수).
 * @param {string} href location.href
 * @param {{cloudUrl:string, accountUrl:string}} cfg 이 빌드의 계정 서버 주소
 * @param {string[]} appOrigins 앱 자체 출처들(iOS capacitor://localhost · 안드로이드 https://localhost)
 * @returns {"app"|"login"|"workspace"|"cloud"|"foreign"}
 */
export function pageKind(href, cfg, appOrigins) {
  const origin = originOf(href);
  if (origin && origin !== "null" && (appOrigins || []).includes(origin)) return "app";
  //  사설 스킴(capacitor://localhost)은 브라우저마다 origin 을 "null" 로 주기도 한다 — 스킴 · 호스트로 한 번 더 본다.
  try {
    const u = new URL(String(href || ""));
    if (u.protocol === "capacitor:" && u.host === "localhost") return "app";
  } catch { /* 아래에서 foreign */ }
  if (!isInAppUrl(href, cfg)) return "foreign";
  if (accountLoginNavigation(href, [originOf(cfg.cloudUrl), originOf(cfg.accountUrl)])) return "login";
  if (workspaceHome(href, cfg)) {
    try { if (new URL(href).pathname.startsWith("/ui")) return "workspace"; } catch { /* 위에서 이미 걸렀다 */ }
  }
  return "cloud";
}

/**
 * 워크스페이스 화면이면 그 워크스페이스의 첫 화면 주소(다음에 켤 때 곧장 갈 곳) — 아니면 null(순수).
 *  `<slug>.<계정 서버 호스트>` 만 워크스페이스다(계정 서버 자신 · 계정 주소는 아니다).
 * @returns {{slug:string, url:string} | null}
 */
export function workspaceHome(href, cfg) {
  if (!isInAppUrl(href, cfg)) return null;
  const host = hostOf(href), cloud = hostOf(cfg.cloudUrl);
  if (!cloud || !host.endsWith("." + cloud)) return null;
  const slug = host.slice(0, -(cloud.length + 1));
  if (!SLUG_RE.test(slug)) return null;
  return { slug, url: `${originOf(href)}/ui/` };
}

/**
 * 앱을 켰을 때(앱 자체 화면) 어디로 갈지(순수). 차례: 눌린 알림이 가리키는 곳 → 지난번 워크스페이스 → 없음(시작 화면에 머문다).
 *  저장된 값이라도 **다시 본다** — 우리 주소가 아니면 쓰지 않는다(저장소가 깨졌어도 남의 사이트를 앱 안에서 열지 않는다).
 * @param {{tap?:string|null, last?:{url?:string}|null}} o
 * @param {{cloudUrl:string, accountUrl:string}} cfg
 * @returns {string|null}
 */
export function startTarget(o, cfg) {
  if (o && typeof o.tap === "string" && isInAppUrl(o.tap, cfg)) return o.tap;
  const last = o && o.last && typeof o.last.url === "string" ? o.last.url : null;
  if (last && workspaceHome(last, cfg)) return last;
  return null;
}

/**
 * 시작 화면이 보일 한 줄(순수) — 어디서 돌아왔는지(주소의 물음표 뒤)로 가른다. 글은 어미까지 끝맺는다.
 * @returns {string}
 */
export function startNotice(search) {
  const q = new URLSearchParams(String(search || ""));
  if (q.has("login_failed")) return "로그인하지 못했습니다. 다시 시도해 주세요.";
  if (q.has("signed_out")) return "로그인이 끝났습니다. 다시 로그인해 주세요.";
  if (q.has("login_expired")) return "로그인 시간이 지났습니다. 다시 시도해 주세요.";
  return "";
}

/** 로그인을 시작한 뒤 앱으로 돌아오기까지 기다리는 시간 — 넘으면 그 판의 열쇠를 버린다(오래된 코드로 로그인되지 않게). */
export const LOGIN_PENDING_MS = 15 * 60 * 1000;

/** 기다리던 로그인이 아직 살아 있나(순수). */
export function pendingAlive(pending, now = Date.now()) {
  return !!pending && typeof pending.state === "string" && typeof pending.verifier === "string"
    && Number.isFinite(pending.at) && now - pending.at >= 0 && now - pending.at <= LOGIN_PENDING_MS;
}

/**
 * 안드로이드 앞쪽 알림의 번호(순수) — 같은 사건(key)은 같은 번호라 두 번 와도 한 장으로 덮인다. 32비트 양수.
 */
export function localNotificationId(key) {
  let h = 0x811c9dc5;
  for (const ch of String(key || "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h & 0x7fffffff) || 1;
}
