// 켤 때의 화면을 언제 걷나 (#6916).
//
//  아이폰 앱은 켜지는 동안 네이티브 덮개(ios/App/App/LivelyLaunchCover.swift — 로고가 움직이는 화면)가 모든 문서를 가린다.
//  덮개는 스스로 판단하지 않는다. 셸이 문서마다 «사람이 볼 화면이 섰나» 를 보고 LivelyLaunch.hide 를 부른다:
//   · 시작 화면     — 갈 워크스페이스가 없거나(로그인 전 · 로그아웃 뒤) 워크스페이스를 열지 못했을 때.
//   · 워크스페이스   — 첫 화면이 다 그려졌을 때(아래 workspaceDrawn).
//   · 지나가는 주소  — 넘어가지 않고 멈춰 서면(PASSING_MS). 그 문서가 사람에게 하는 말을 가리지 않는다.
//  한도를 넘겨도 걷는다 — 덮개가 화면을 영영 가리는 일이 없어야 한다. 네이티브에도 따로 한도가 있다(LivelyLaunch.limit 25초).

/** 워크스페이스로 넘어가지 못하고 시작 화면에 이만큼 머물면 «열지 못했다» 고 말한다. */
export const STUCK_MS = 12000;
/** 워크스페이스 문서가 이만큼 지나도 첫 화면을 못 그리면 걷는다 — 웹의 부팅 화면이 10초부터 새로고침을 권한다(public/index.html .boot-hint). */
export const SHOWN_MS = 10000;
/** 화면은 드러났는데 «다 그렸다» 는 표시가 안 올 때 더 기다리는 시간 — 표시를 모르는 옛 웹과 상단 바를 쓰지 않는 화면이 여기 걸린다. */
export const SETTLE_MS = 1200;
/** 지나가는 주소(계정 서버의 입장 · 교환)가 다음 문서로 넘어갈 때까지 봐주는 시간. */
export const PASSING_MS = 1500;
/** 앉았다는 답이 오지 않아도 이만큼 지나면 웹의 그림을 다시 보인다(네이티브가 옮기는 시간은 0.62초). */
export const LAND_MS = 1500;
const STEP_MS = 40;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** check 가 참이 될 때까지, 길어야 ms 동안 기다린다. 참이 됐는지를 돌려준다. */
export async function until(check, ms) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= end) return false;
    await sleep(STEP_MS);
  }
  return true;
}

/**
 * 워크스페이스의 첫 화면이 다 그려질 때까지 — 웹 문서의 표시만 읽는다: #app · #gate(public/index.html) 와
 *  <html data-shell>(web/v2/main.ts — 셸을 세우기 시작하면 booting, 첫 화면까지 그리면 ready). 모두 합쳐 SHOWN_MS 를 넘기지 않는다.
 *  DOMContentLoaded 를 기다리지 않는다 — 웹의 모듈 수백 개를 다 받은 뒤에야 온다.
 *  bar = 아이폰 시스템 상단 바가 자리를 잡았나. 그 바를 쓰지 않는 기기(iOS 25 이하 · 아이패드)에서는 늘 참으로 준다.
 */
export async function workspaceDrawn(doc, bar) {
  const end = Date.now() + SHOWN_MS;
  const wait = (check, ms = SHOWN_MS) => until(check, Math.min(ms, end - Date.now()));
  const shown = (id) => { const el = doc.getElementById(id); return !!el && !el.hidden; };
  await wait(() => doc.getElementById("app") || doc.readyState !== "loading");
  //  웹 화면이 아니다 — 서버가 «다시 켜는 중입니다» 같은 안내를 같은 주소로 준 것이다. 곧바로 보여 준다.
  if (!doc.getElementById("app")) return;
  await wait(() => shown("app") || shown("gate"));
  if (!shown("app")) return;                                   // 로그인 문이거나 한도를 넘겼다
  const shell = () => doc.documentElement.dataset.shell;
  if (shell()) await wait(() => shell() === "ready");
  await wait(() => shell() === "ready" && bar(), SETTLE_MS);
}

/**
 * 홈의 보내기 단추에 있는 점(web/v2/launch-composer.ts) — 켤 때의 로고에서 떨어져 나온 점이 앉을 자리다. 두 점은 같은 브랜드 그림이다.
 *  화면에 없거나, 숨어 있거나, 다른 것(열린 창 · 스크롤)에 가렸으면 null — 그때는 덮개가 로고째로 옅어진다.
 */
export function launchSeat(doc) {
  for (const el of doc.querySelectorAll(".v2-phone-home-pulse")) {
    const { x, y, width, height } = el.getBoundingClientRect();
    if (width < 8 || height < 8) continue;
    const top = doc.elementFromPoint(x + width / 2, y + height / 2);
    //  단추 안의 무엇이든 — 보이지 않는 «보내는 중» 표시(.spin12)가 점 위에 겹쳐 있다.
    if (top && el.closest("button").contains(top)) return { el, at: { kind: "dot", x, y, width, height } };
  }
  return null;
}

/** 시작 화면(www/index.html)의 로고 — 덮개의 로고가 그 자리로 옮겨 간다. 웹 화면은 시계 줄 아래에서 시작해 두 로고의 자리가 다르다. */
export function logoSeat(doc) {
  const el = doc.getElementById("opening");
  const { x, y, width, height } = el.getBoundingClientRect();
  return width && height ? { el, at: { kind: "logo", x, y, width, height } } : null;
}
