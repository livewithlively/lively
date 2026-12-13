// 앱 창(데스크톱 앱 창 · 휴대폰 앱 웹뷰)이 **자기 안에서 열어도 되는 주소**의 규칙 (#6197).
//
//  앱 창은 우리 화면만 싣는다 — 계정 서버(로그인 뒤 워크스페이스로 넘기는 주소들)와 워크스페이스(`<slug>.<계정 서버 호스트>`).
//  그 밖의 주소(외부 링크 · 구글 로그인 · 문서 링크)는 시스템 브라우저로 보낸다. 우리 화면이 아닌 곳을 앱 창에 실으면
//  사람은 그 화면을 «라이블리 화면» 으로 믿고, 휴대폰 앱에선 그 화면이 앱의 기능(푸시 등록 · 알림)에 닿는다.
//
//  계정 서버의 주소는 셋으로 나뉘어 있다(lvly-cloud surfaces.ts #6051): 계정 화면 lvly.io · 운영 admin.lvly.io ·
//  기계 주소 app.lvly.io. 앱 창이 쓰는 것은 **기계 주소**와 **계정 주소**다(운영 화면은 앱 창에서 열지 않는다).
//  워크스페이스는 기계 주소의 하위 도메인이다(`lively-46e3.app.lvly.io`).
//
//  ⚠ 순수 함수다 — 휴대폰 앱의 웹뷰 설정(capacitor.config 의 allowNavigation)도 같은 규칙을 정적으로 적는다.
//   그 목록과 이 함수가 갈리면 웹뷰는 싣는데 앱 기능은 막히거나(그 반대도) 한다 — mobile 의 시험이 둘을 맞춘다.

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function hostOf(url) {
  try { return new URL(String(url || "")).host.toLowerCase(); } catch { return ""; }
}

/**
 * 이 주소를 앱 창 안에서 열어도 되나(순수).
 *  · https 만(개발용 localhost · 127.0.0.1 은 http 도) · 계정정보(user:pass@) 없음
 *  · 호스트가 계정 서버 기계 주소 · 계정 주소 · 기계 주소의 한 단계 하위 도메인(워크스페이스) 중 하나
 * @param {string} url
 * @param {{cloudUrl:string, accountUrl?:string}} cfg  cloudUrl = 기계 주소(https://app.lvly.io) · accountUrl = 계정 주소(https://lvly.io)
 */
export function isInAppUrl(url, cfg) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (u.username || u.password) return false;
  const cloud = hostOf(cfg && cfg.cloudUrl);
  if (!cloud) return false;
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(cloud);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return false;
  const host = u.host.toLowerCase();
  if (host === cloud) return true;
  const account = hostOf(cfg && cfg.accountUrl);
  if (account && host === account) return true;
  //  워크스페이스 — `<slug>.<기계 주소 호스트>` 한 단계만(포트까지 같아야 한다 · 더 깊은 하위 도메인은 우리 것이 아니다)
  if (host.endsWith("." + cloud)) return SLUG_RE.test(host.slice(0, -(cloud.length + 1)));
  return false;
}

/**
 * 휴대폰 앱 웹뷰 설정(capacitor.config server.allowNavigation)에 적을 호스트 목록(순수) — isInAppUrl 과 같은 규칙의 정적 모양.
 *  와일드카드는 한 단계(`*.app.lvly.io`)다.
 */
export function inAppHosts(cfg) {
  const out = [];
  const cloud = hostOf(cfg && cfg.cloudUrl).replace(/:\d+$/, "");
  const account = hostOf(cfg && cfg.accountUrl).replace(/:\d+$/, "");
  if (cloud) out.push(cloud, `*.${cloud}`);
  if (account && account !== cloud) out.push(account);
  return out;
}
