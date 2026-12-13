// 앱 알림 — 데스크톱 앱의 몫 (#1842 → #6197).
//
//  «무엇을 · 언제 · 어떤 문구로» 알리나(판정·문구)는 **공유 클라이언트 코어**(kit/client-core/notify.mjs)에 있다 —
//  휴대폰 푸시를 짓는 서버(src/push)와 휴대폰 앱이 같은 파일을 쓴다(#6197 상민님 «공유해야 하는 기능은 중복 구현되지 않게»).
//  이 파일은 그 판정을 그대로 다시 내보내고(main.mjs · 시험이 종전 이름 그대로 쓴다), **데스크톱에만 있는 일**만 갖는다:
//   · 띄운 배너 객체를 쥐는 일(Electron GC — #3896)
//   · 배너를 눌렀을 때 앱 창을 어디로 보낼지(창이 싣는 주소 · 웹의 워크스페이스 선택 — #4054 · #5701)
//   · 데스크톱 앱이 붙는 실시간 스트림 주소
//  Electron 이 없다(시험에서 그대로 돌린다). main.mjs 가 배선하고 desktop-core.test.mjs 가 표로 못박는다.

import { webUiUrl } from "./web-shell.mjs";
import { notifyCore } from "./client-core.mjs";

export const {
  NOTIFY, NOTIFY_DEFAULTS, MAX_BANNERS, WS_NAME_MAX, SEEN_MAX, HASH_RE,
  snapshotSessions, diffSessions, wsLabelOf, bannerFor, digestFor, planBanners, sessionHash,
  pickPersonEvents, rememberSeen, personLink, planPersonBanners,
  phaseEventKind, streamEvent, parseSse, reconnectDelay, stableStream,
  enterUrlWith, tenantUrlWith,
} = notifyCore;

/**
 * 쥐고 있을 배너 수의 상한(#3896) — 끝없이 쌓이지 않게 하는 울타리다. 이보다 오래된 배너는 놓는다(놓인 배너는 눌러도 반응하지 않는다).
 *  50 인 까닭: Windows 알림 센터는 앱마다 최대 20개만 남기고(더 오래된 것은 밀려난다) 7일 뒤 만료한다
 *  (Microsoft Learn «Toast Notification and Action Center Overview for Windows 10»). 그래서 Windows 에선 알림 센터에서
 *  아직 누를 수 있는 배너를 전부 쥐고 있게 된다.
 */
export const BANNER_KEEP_MAX = 50;

/**
 * 띄운 배너 객체를 **쥔다**(#3896). 안 쥐면 GC 가 가져가고, 그 뒤에 누른 클릭은 조용히 사라진다(main.mjs showBanner 머리말).
 *  상한을 넘으면 가장 먼저 쥔 것부터 놓고 그 목록을 돌려준다.
 * @param {Set<object>} kept 쥐고 있는 배너(넣은 순서가 곧 오래된 순서)
 * @param {object} n 방금 띄운 배너(Electron Notification)
 * @param {number} [max] 상한 — 양의 정수가 아니면 BANNER_KEEP_MAX 로 본다
 * @returns {object[]} 이번에 놓은 배너
 */
export function keepBanner(kept, n, max = BANNER_KEEP_MAX) {
  if (!kept || !n) return [];
  const cap = Number.isInteger(max) && max > 0 ? max : BANNER_KEEP_MAX;
  kept.add(n);
  const out = [];
  while (kept.size > cap) {
    const old = kept.values().next().value;
    kept.delete(old);
    out.push(old);
  }
  return out;
}

// ── 배너를 누르면 어디로 가나 (#4054) ─────────────────────────────────────────
// 신고(상민님 2026-09-17): "다른 워크스페이스 작업완료 알림을 누르면 워크스페이스가 전환되면서 가야 하는데,
//  보고 있는 워크스페이스에서 세션을 열려고 해서 안 열린다." 종전 클릭은 **언제나 지금 창에 해시만** 바꿨다.
//  사건의 워크스페이스(ws.via)가 길을 정한다:
//   · same   — 앱이 매인 워크스페이스. 창이 그 주소를 싣고 있으면 해시, 다른 곳을 싣고 있으면 그 주소로 다시 싣는다.
//   · header — 셀프호스트 다중: 주소는 같고 선택만 다르다. 창이 고른 워크스페이스가 같으면 해시, 아니면 `?lvly_ws=` 로 싣는다.
//   · enter  — 매니지드의 다른 워크스페이스: 주소가 다르고 이 앱의 로그인(토큰)은 매인 워크스페이스 하나뿐이다.
//     그래서 **브라우저**에서 연다. 먼저 그 워크스페이스의 웹 화면 주소(`ws.url` + 해시) — 브라우저에 그곳 로그인이 있으면
//     곧장, 없으면 그 화면의 게이트가 계정 서버 로그인을 거쳐 같은 해시로 되돌린다(#1771). 그 주소를 못 믿으면 계정 서버
//     입장 주소(`/ws/:id/enter?to=`)로 — 이것은 계정 서버 로그인이 없으면 «오류 (401)» 에서 멈추므로 대비책이다.
//     앱 창을 그 주소로 옮기지 않는 까닭: 앱 창은 매인 게이트웨이만 싣는 규약이고(web-shell.openTargetFor), 이 앱엔
//     그 워크스페이스의 로그인이 없다. 워크스페이스 레일의 전환도 앱 안에서는 같은 이유로 브라우저로 나간다.

/** 웹이 고른 워크스페이스를 담는 저장소 키 — web/lib/net.ts `WORKSPACE_KEY` 와 **같아야 한다**(desktop-core.test.mjs 가 맞춘다). */
export const WEB_WORKSPACE_KEY = "lively.workspace";

/** 앱 창의 웹이 지금 고른 워크스페이스를 읽는 한 줄(executeJavaScript). 못 읽으면 null — 그때는 주소로 다시 싣는다. */
export const READ_WEB_WORKSPACE_JS = `(() => { try { return localStorage.getItem(${JSON.stringify(WEB_WORKSPACE_KEY)}) || ""; } catch (e) { return null; } })()`;

/** 실시간 스트림 주소 — 다른 워크스페이스 사건까지 청한다(`all=1`, 서버 notify-routes.ts). */
export function streamUrl(gatewayUrl) {
  const gw = String(gatewayUrl || "").trim().replace(/\/+$/, "");
  return gw ? `${gw}/api/ui/notify/stream?all=1` : null;
}

/** 워크스페이스 선택값 정규화 — 비었으면 primary(웹 net.ts 와 같은 규약: 미선택 = primary). */
const selectedWs = (v) => (String(v ?? "").trim().toLowerCase() || "primary");

/**
 * 창이 매인 게이트웨이의 웹 화면(`<게이트웨이>/ui/…`)을 싣고 있나 — 출처만이 아니라 **경로 접두까지** 본다.
 *  경로 접두가 있는 게이트웨이(`https://corp.example.com/lively`)는 같은 출처에 다른 앱이 함께 설 수 있다 — 출처만 보면 그 앱을
 *  «이미 매인 곳» 으로 읽고 해시를 거기 꽂는다(#4054 리뷰).
 */
function showsUi(windowUrl, ui) {
  try {
    const w = new URL(String(windowUrl || "")), u = new URL(String(ui || ""));
    return w.origin === u.origin && w.pathname.startsWith(u.pathname);
  } catch { return false; }
}

/**
 * #5701 배너의 «그곳»(사건 표시 via:"same" 가 가리키는 워크스페이스) = **그 배너를 받아 온 게이트웨이**(순수 · 표 H1~H7).
 *  원준 2026-11-22: «내가 지금 접속해있는 다른 워크스페이스 작업 끝났다고 알림이 뜨는데 그거 눌러도 그 워크스페이스로 안가».
 *  앱 안 워크스페이스 전환(bd0af759) 뒤로 알림 스트림·폴은 **지금 보는 워크스페이스**(selected)에 붙는다(main.mjs notifyConnection).
 *  그런데 클릭 판정(clickTarget)엔 처음 로그인한 곳(bound = ~/.lively/gateway-url)을 매인으로 넘겨, 보는 워크스페이스의 «same» 배너를
 *  누르면 처음 곳 `/ui/#/s/<그 세션>` 을 실었다 — 그 세션이 없는 워크스페이스다.
 *  @param {object|null} event 배너의 사건 — 받을 때 main.mjs 가 받아 온 게이트웨이를 `gw` 로 붙인다
 *  @param {{selected?:string|null, bound?:string|null, cloud?:string|null}} ctx
 *   selected = 앱 화면의 워크스페이스(계정 서버 화면이면 cloud 와 같다) · bound = CLI·노드가 매인 곳 · cloud = 계정 서버
 *  @returns {string|null} 게이트웨이 주소(끝 '/' 없이) — 모르면 null
 */
export function bannerHome(event, ctx = {}) {
  const gwOf = (raw) => {
    try {
      const u = new URL(String(raw || ""));
      if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
      return (u.origin + u.pathname).replace(/\/+$/, "");
    } catch { return null; }
  };
  const cloud = gwOf(ctx.cloud), selected = gwOf(ctx.selected);
  return gwOf(event && event.gw)                                   // H1 받아 온 곳이 있으면 그곳
    || (selected && selected !== cloud ? selected : null)          // H2 지금 보는 워크스페이스(계정 서버 화면은 워크스페이스가 아니다 — H3)
    || gwOf(ctx.bound);                                           // H4 처음 로그인한 곳(종전)
}

/**
 * #5701 배너의 그곳을 앱 창에 다시 실을 때 앱의 «보는 워크스페이스»(selectedGatewayUrl)도 그리로 옮겨 적을까(순수 · 표 F1~F5).
 *  창만 그곳을 싣고 «보는 워크스페이스» 가 옛 곳에 남으면 알림 바인딩(notifyConnection)이 옛 곳에 붙은 채 어긋난다.
 *  그렇다고 아무 데로나 옮기면 안 된다 — 그곳의 웹 세션 쿠키가 없으면 창은 로그인 화면이고 알림 연결은 끊긴다(리뷰 #3).
 *  @param {string|null} gw 그곳(bannerHome) · @param {{selected?:string|null, hasSession?:boolean}} ctx
 */
export function shouldFollowGateway(gw, ctx = {}) {
  if (!gw || !ctx.selected) return false;                                   // F1 토큰 판(selected 없음) — 그 판의 배너는 전부 매인 곳에서 온다
  if (String(ctx.selected).replace(/\/+$/, "") === gw) return false;        // F2 이미 그곳
  return ctx.hasSession === true;                                            // F3 그곳 세션이 있을 때만 · F4 없으면 창만 싣는다
}

/**
 * 배너를 눌렀을 때 할 일(순수) — 사양 표 K1~K12.
 * @param {object|null} event 배너의 사건(묶음이면 null)
 * @param {{gatewayUrl?:string|null, windowUrl?:string|null, windowWs?:string|null, cpOrigins?:string[]}} ctx
 *   gatewayUrl = 앱이 매인 게이트웨이 · windowUrl = 앱 창이 지금 싣는 주소(없으면 null) ·
 *   windowWs = 앱 창의 웹이 고른 워크스페이스(모르면 null) · cpOrigins = 아는 계정 서버 출처
 * @returns {{how:"app"}|{how:"hash",hash:string}|{how:"load",url:string}|{how:"external",url:string}}
 */
export function clickTarget(event, ctx = {}) {
  const hash = event && event.id ? sessionHash(event.id) : (event && event.link ? personLink(event.link) : null);
  if (!hash) return { how: "app" };                                          // K1 갈 곳이 하나가 아니거나 형식이 아니다
  const ws = wsLabelOf(event.ws);
  if (!ws) return { how: "hash", hash };                                     // K2 구 게이트웨이 — 종전 그대로
  if (ws.via === "enter") {
    const url = tenantUrlWith(ws.url, ws.slug, hash, ctx.gatewayUrl) || enterUrlWith(ws.enter, hash, ctx.cpOrigins);
    return url ? { how: "external", url } : { how: "app" };                 // K5 · K5b · K6(엉뚱한 워크스페이스에서 열지 않는다)
  }
  const ui = webUiUrl(ctx.gatewayUrl);
  if (!ui) return { how: "hash", hash };                                     // 매인 곳을 모른다 — 종전 그대로
  const onUi = showsUi(ctx.windowUrl, ui);
  if (ws.via === "header") {
    if (onUi && ctx.windowWs != null && selectedWs(ctx.windowWs) === ws.slug) return { how: "hash", hash };   // K7
    return { how: "load", url: `${ui}?lvly_ws=${encodeURIComponent(ws.slug)}${hash}` };                        // K8
  }
  if (!ctx.windowUrl || onUi) return { how: "hash", hash };                // K3 · K9
  return { how: "load", url: ui + hash };                                    // K4 · K11 · K13 창이 매인 화면이 아닌 곳을 싣고 있다
}
