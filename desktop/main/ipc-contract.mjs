// 메인↔렌더러 IPC 채널 (#1541 T2) — **이름의 단일 출처**. 양쪽이 문자열을 따로 적으면 오타가 조용한 무동작이 된다
//  (렌더러는 아무 일도 안 일어난 것처럼 보이고, 메인은 아무 요청도 못 받은 것처럼 보인다).
import { normalizeGatewayInput } from "./gateway-input.mjs";

export const IPC = {
  // 렌더러 → 메인 (invoke, 응답 있음)
  GET_STATE: "lively:get-state",       // 현재 앱 상태 스냅샷
  RUN: "lively:run",                   // { kind: "setup"|"login"|"install"|"node-start"|"node-stop", opts }
  CANCEL: "lively:cancel",             // 진행 중인 CLI 취소
  ANSWER: "lively:answer",             // { id, value } — prompt 에 대한 사람의 답
  SET_GATEWAY: "lively:set-gateway",   // { url }
  OPEN_EXTERNAL: "lively:open-external", // { url } — 브라우저로 (렌더러에 shell 을 노출하지 않기 위해 메인 경유)
  SET_APP_AUTOLAUNCH: "lively:set-app-autolaunch", // { on } — 앱(리모컨)을 로그인 때 띄울지. 노드 자동시작과 별개 축.
  RETRY: "lively:retry",               // 방금 실패한 작업을 **그대로** 다시 — kind·opts 는 메인이 기억한다
  READ_LOG: "lively:read-log",         // { id } — 화이트리스트된 로그의 꼬리(log-view.mjs)
  CHECK_UPDATE: "lively:check-update", // 사람이 누른 '지금 확인' — 자동 6시간 주기와 같은 판정을 쓴다
  APPLY_UPDATE: "lively:apply-update", // 받아 둔 업데이트를 지금 적용 — 앱이 스스로 닫고·설치하고·다시 뜬다(update-policy 머리말)
  CLEANUP_STALE: "lively:cleanup-stale", // Windows: 다른 자리에 남은 옛 설치본 제거 + 바로가기·자동시작을 이 버전으로(win-stale-install.mjs)
  OPEN_APP: "lively:open-app",         // 라이블리 화면(웹 UI 창)을 연다 — 마법사의 '라이블리 열기'. 준비 안 됐으면 메인이 거절한다
  // 시작 카드의 [라이블리 클라우드로 로그인](#5430·#5520) — 앱 창에 계정 로그인 화면을 싣는다. 인자 없음.
  //  셀프호스팅 갈래(SET_GATEWAY)와 나란히 있어야 한다: 시작하자마자 클라우드 로그인으로 직행하면 주소 입력 입구가 사라진다.
  // 주소칸을 **타이핑하는 동안** 메인이 되비쳐 주는 값(#2044) — { url, cmd, error, hint }. 문자열 하나를 받아
  //  문자열들을 돌려줄 뿐 아무것도 실행하지 않는다. 렌더러가 정규화 규칙을 따로 적으면 정본이 둘이 되고,
  //  그 순간 "미리보기엔 되는데 [연결]은 안 되는" 상태가 생긴다 — 판단은 메인에만 둔다.
  GATEWAY_ADVICE: "lively:gateway-advice",
  // ── 새 시작 흐름(#5650) — 로그인 버튼은 로그인만, 설치는 «이 컴퓨터 설정» 에서 고른 것만 ──
  //  LOGIN_START   { mode:"cloud"|"gateway", url? } — 앱이 디바이스 코드 로그인을 직접 한다(device-login.mjs). 아무것도 안 깐다.
  //  LOGIN_CANCEL  기다리던 로그인을 멈춘다
  //  LOGIN_REOPEN  승인 주소를 브라우저로 다시 연다(주소는 메인이 기억한다 — 렌더러가 URL 을 넘기지 않는다)
  //  LOGIN_RESET   «다른 계정으로 로그인» — 메모리의 로그인을 버리고 처음 화면으로
  //  REDETECT      AI 도구를 다시 찾는다(«다시 찾기»)
  //  PICK_FOLDER   작업 폴더 고르기 — **경로는 메인이 네이티브 창으로 받는다**(렌더러가 경로를 정하지 않는다)
  //  APPLY_SETUP   { harnesses:[id], workRoot:boolean, node:boolean } — 고른 것을 설치한다. 폴더는 메인이 들고 있는 값
  //  SKIP_SETUP    설치 없이 웹 화면만 쓴다
  LOGIN_START: "lively:login-start",
  LOGIN_CANCEL: "lively:login-cancel",
  LOGIN_REOPEN: "lively:login-reopen",
  LOGIN_RESET: "lively:login-reset",
  REDETECT: "lively:redetect",
  PICK_FOLDER: "lively:pick-folder",
  APPLY_SETUP: "lively:apply-setup",
  SKIP_SETUP: "lively:skip-setup",
  SETUP: "lively:setup",               // 메인 → 렌더러: 새 시작 흐름의 화면 상태(setupView)

  // 메인 → 렌더러 (send, 단방향)
  STATE: "lively:state",               // 상태 스냅샷 갱신
  PROGRESS: "lively:progress",         // reduceProgress 결과
  LOG: "lively:log",                   // { stream:"stderr"|"raw", line }
};

/**
 * 웹 UI 창(게이트웨이의 /ui/ 를 싣는 창) ↔ 메인 채널 (#1541 · web-shell.mjs).
 *  ⚠ 마법사 채널(IPC)과 **다른 preload·다른 접두(`lively-web:`)** 다 — 원격 페이지(웹 UI)에는 설치·노드를 움직이는
 *  IPC 를 절대 노출하지 않는다(웹 UI 의 XSS 한 방이 이 PC 의 CLI 실행으로 승격되면 안 된다). 원격 페이지에 주는
 *  다리는 아래 것들뿐이고, 하나같이 **인자 없는 단일 동작**이거나 메인이 형태를 강제하는 값이다:
 *   BOOT   preload 가 문서 시작 시점에 동기로 받는 값 — { origin, token, appVersion, platform } (web-shell.webBootPayload)
 *   LOGOUT 웹 UI 의 '로그아웃' 이 데스크톱 로그인(CLI 토큰)까지 끝내도록 — 안 이으면 웹은 localStorage 만 지우고
 *          다음 창 열기에서 토큰이 다시 주입돼 '로그아웃이 안 된다' 로 보인다
 */
export const IPC_WEB = {
  BOOT: "lively-web:boot",
  LOGOUT: "lively-web:logout",
  // 커스텀 타이틀바(#1541) — preload 가 페이지의 실제 배경/글자색을 읽어 보고하면, 메인이 Windows 의
  //  네이티브 창 버튼(WCO overlay) 색을 거기 맞춘다. 페이지(웹 UI)는 이 채널을 모른다 — preload 전용.
  TITLEBAR: "lively-web:titlebar",
  // 브라우저 서피스 확장(#1829) — 목록·설치·제거. **경로를 페이지가 정하지 못한다**:
  //  설치는 메인이 네이티브 파일 선택창을 띄우고 사람이 고른 파일만 받는다(위 머리말의 원칙 그대로 —
  //  웹 UI 의 XSS 한 방이 임의 파일을 확장으로 심을 수 있으면 안 된다). 제거는 우리 목록에 있는 id 만.
  EXT_LIST: "lively-web:ext-list",
  EXT_INSTALL: "lively-web:ext-install",
  EXT_REMOVE: "lively-web:ext-remove",
  // 앱 업데이트를 **메인 화면(웹 UI)에서** 알리고 적용한다 (#1838). 종전엔 받아 둔 업데이트의 입구가 트레이와
  //  마법사뿐이라, 라이블리 화면을 띄워 두고 일하는 사람에게는 아무 신호도 가지 않았다 — 창이 보이는 동안엔
  //  자동 적용도 하지 않으므로(창 앞에서 앱이 사라지면 고장으로 읽힌다) 업데이트가 무한정 앉아 있었다.
  //   UPDATE_STATE  지금 받아 둔 게 있나 — { ready, version, busy } (update-policy.webUpdateState)
  //   UPDATE_APPLY  지금 적용(앱이 스스로 닫고·설치하고·다시 뜬다) — 트레이 항목과 같은 경로
  //   UPDATE        메인 → 웹, 위 값이 바뀔 때마다(폴링을 시키지 않는다)
  //  ⚠ CLI 를 돌리는 통로가 아니다 — 인자가 없고, 하는 일은 '이 앱을 다시 시작' 하나뿐이다. 게이트웨이 출처에서
  //   온 요청만 받는 것은 다른 채널과 같다.
  UPDATE_STATE: "lively-web:update-state",
  UPDATE_APPLY: "lively-web:update-apply",
  UPDATE: "lively-web:update",
  // 웹 칸 탭 «초점 흉내»(#5577) — AI 가 쓰는 탭이 사람이 다른 데서 글을 치는 동안에도 초점을 가진 줄 알게(browser-surface
  //  createFocusKeeper). 인자는 그 탭의 webContents id 하나 — 메인이 «이 화면이 띄운 webview 게스트» 인지 확인한 뒤에만 건다.
  BROWSER_KEEP_FOCUS: "lively-web:browser-keep-focus",
  // 웹 칸 페이지 대화상자(#5883) — 페이지의 alert·confirm·prompt 를 앱 창 전체를 막는 시스템 창 대신 그 탭 위에(browser-surface
  //  createDialogBroker). 페이지가 정하는 값은 글뿐이고, 답은 그 대화상자를 받은 화면만 한다.
  //   BROWSER_DIALOG_READY   웹 UI 가 «이 화면이 대화상자를 받는다» 고 알린다(인자 없음). 안 알린 화면의 게스트는 종전 시스템 창.
  //   BROWSER_DIALOG         메인 → 웹 — { type: "open", id, guest, kind, message, default_text, origin, url, main_frame } · { type: "close", id, guest, reason }
  //   BROWSER_DIALOG_ANSWER  웹 → 메인 — { id, accept, text? } (사람이 누른 것이든 AI 의 browser_dialog 든 같은 통로)
  BROWSER_DIALOG_READY: "lively-web:browser-dialog-ready",
  BROWSER_DIALOG: "lively-web:browser-dialog",
  BROWSER_DIALOG_ANSWER: "lively-web:browser-dialog-answer",
  //  웹 칸 새 탭(#5918 · 원준 2026-12-07 «새 탭이 우리 앱 안에서 떠야하는데 밖에서 뜬다»):
  //   BROWSER_TAB_READY        웹 UI 가 «이 화면이 웹 칸 새 탭을 받는다» 고 알린다(인자 없음). 안 알린 화면의 게스트는 종전대로 시스템 브라우저.
  //   BROWSER_OPEN_TAB         메인 → 웹 — { id, guest, url, background } — 그 게스트(웹 칸) 옆에 새 탭으로 열어 달라
  //   BROWSER_OPEN_TAB_ANSWER  웹 → 메인 — { id, opened } — 못 열었으면(그 게스트를 모른다 등) 메인이 시스템 브라우저로 연다
  BROWSER_TAB_READY: "lively-web:browser-tab-ready",
  BROWSER_OPEN_TAB: "lively-web:browser-open-tab",
  BROWSER_OPEN_TAB_ANSWER: "lively-web:browser-open-tab-answer",
  // 암호 관리(#5918) — 이 컴퓨터의 열쇠(desktop/main/vault-device.mjs). 게이트웨이 화면만 부른다.
  //   VAULT_IDENTITY  { key_id, enc_pub, sign_pub, label } — 공개 열쇠만(등록할 때 화면이 서버에 올린다)
  //   VAULT_SIGN      { kind: "request", method, path, ts, body_sha } | { kind: "register", member, ts } → { sig } — 정해진 두 꼴에만 서명한다
  //   VAULT_FILL      { id: 탭 webContents id, sealed: { <key_id>: 상자 } } → { outcome, reason?, host? } — 값은 돌려주지 않는다
  VAULT_IDENTITY: "lively-web:vault-identity",
  VAULT_SIGN: "lively-web:vault-sign",
  VAULT_FILL: "lively-web:vault-fill",
  //   이 컴퓨터에만 두는 개인 로그인(desktop/main/vault-local.mjs) — 값은 앱이 직접 띄우는 창에서만 넣고 본다. 화면은 메타(값 없음) + 이 컴퓨터의 서명만 받는다.
  //   VAULT_SAVE      { id?: 탭 webContents id, member, title?, message? } → { outcome: saved|declined|refused|failed, meta?, sig?, where?, label?, reason? }
  //   VAULT_EDIT      { item, member } → 같은 꼴(보기 · 고치기 창)
  //   VAULT_LOCAL     { member, drop?: [item] } → { ok, items: [{ meta, sig }] } — drop 은 서버에서 지워진 칸(앱이 사람에게 묻고 지운다)
  //   VAULT_REMOVE    { item, member } → { ok, removed?, declined? } — 앱이 사람에게 묻는다
  //   VAULT_POLICY    { item, member, ai_policy } → { outcome, meta?, sig? } — 느슨하게 바꾸면 앱이 묻는다
  //   VAULT_FILL 에 { local: { item, key, member, field, policy } } 를 주면 이 컴퓨터의 칸에서 값을 고른다(잠긴 상자 대신)
  VAULT_SAVE: "lively-web:vault-save",
  VAULT_EDIT: "lively-web:vault-edit",
  VAULT_LOCAL: "lively-web:vault-local",
  VAULT_REMOVE: "lively-web:vault-remove",
  VAULT_POLICY: "lively-web:vault-policy",
  //  사람이 웹 칸에서 직접 로그인하면 «저장할까요?»(desktop/main/vault-autosave.mjs):
  //   VAULT_CONTEXT  { on, member, ws } → { ok, on } — 화면이 «이 사람 · 이 워크스페이스는 암호 관리가 켜져 있다» 를 알린다(꺼지면 on:false)
  //   VAULT_SAVED    메인 → 화면 이벤트 { meta, sig, where } — 저장 뒤 화면이 서버에 메타(값 없음)를 올린다
  VAULT_CONTEXT: "lively-web:vault-context",
  VAULT_SAVED: "lively-web:vault-saved",
  //   VAULT_PAIR     { op, pair_id, member, ws, … } — 다른 컴퓨터 승인(vault-pair-desk.mjs). 번호는 앱 창에만 — 화면에는 Y · 확인값 · 잠긴 꾸러미만 온다.
  //                    op = approve(A: 번호 창 → { y_a }) · answer(A: { y_b, mac_b } → { bundle, announce, announce_token } | { wrong }) ·
  //                         enter(B: 번호 넣는 창 → 사람이 넣으면 { y_b, mac_b }) · receive(B: { bundle } → { metas, count }) · status · alive · cancel
  //   VAULT_SYNC     { op: "sync", member, ws, inbox, active } → { done, outbox, token, metas, removed } · { op: "sent", token } — 믿는 컴퓨터끼리의 잠긴 우편
  VAULT_PAIR: "lively-web:vault-pair",
  VAULT_SYNC: "lively-web:vault-sync",
};

/** 렌더러가 요청할 수 있는 작업 — 화이트리스트. 임의 argv 를 렌더러가 만들지 못하게 한다. */
export const RUN_KINDS = ["setup", "login", "logout", "install", "update", "node-start", "node-stop", "status", "doctor", "setup-cloud"];

/** 다시 시도해도 **안전한** 작업인가 — 재시도 버튼은 이 목록에만 붙는다.
 *  로그아웃·정지처럼 상태를 되돌리는 것은 실패해도 자동 재시도를 권하지 않는다(사람이 다시 판단해야 한다). */
/** 메인만 부르는 작업(#5650 applySetup) — 렌더러의 RUN 화이트리스트(RUN_KINDS)와 **섞지 않는다**. */
export const INTERNAL_KINDS = ["login-token", "install-multi", "work-root-add"];

export const RETRYABLE_KINDS = ["setup", "login", "install", "update", "node-start", "status", "doctor", "setup-cloud"];

/**
 * 작업 종류 → CLI argv (순수). `--json-events` 는 runCli 가 붙인다.
 *
 * ⚠ **렌더러가 argv 를 만들지 않는다.** 여기서만 만든다 — 렌더러(웹 컨텐츠)가 인자를 조립할 수 있으면
 *  XSS 한 방이 `lively` 임의 실행으로 승격된다. opts 는 값만 받고 형태는 여기서 강제한다.
 */
/**
 * 게이트웨이 주소 검사 — **한 자리에서만** 한다(setup·login 이 같은 자를 쓰게).
 * 빈 값·공백만 = 미입력(저장된 주소를 쓴다). 그 외엔 http(s) 형식이어야 하고, 셸/인자로 샐 문자를 배제한다
 * (부트스트랩은 이 주소를 `sh -c` 문자열에 넣는다 — 거기서 한 번 더 막지만, 애초에 여기서 걸러야 한다).
 */
function gateway(o) {
  // 사람의 입력을 먼저 **해석**하고(스킴 보정·`/ui` 말미 제거 등 — gateway-input.mjs), 그 다음에 형식을 강제한다.
  //  해석과 강제를 한 함수에 섞지 않는 이유: 강제는 보안 경계(셸 문자열로 들어간다)라 좁아야 하고,
  //  해석은 사람을 돕는 일이라 관대해야 한다. 종전엔 강제만 있어서 `acme.app.lvly.io` 가 거절됐다(#1771 §6).
  const gw = normalizeGatewayInput(o.gateway);
  if (!gw) return "";
  if (!/^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(gw)) throw new Error("게이트웨이 주소 형식이 올바르지 않습니다.");
  return gw;
}

/**
 * 설치할 AI 하네스 (#2255) — 온보딩에서 고른 것을 `setup`/`install` 에 실어 보낸다.
 *
 * ⚠ **허용목록으로만 통과시킨다.** 이 값은 렌더러가 준다. 자유문자열이면 그게 곧 인자 주입면이고
 *  (`--harness "x --gateway http://evil"`), 위 머리말의 «렌더러가 argv 를 만들지 않는다» 가 무너진다.
 * ⚠ 목록이 kit/hooks/harness-registry.mjs 의 HARNESS_IDS 와 **같아야** 한다. 앱은 그 파일을 import 할 수
 *  없으므로(패키징 경계가 다르다) 여기 사본을 두고 desktop-core.test.mjs 가 두 목록의 일치를 못박는다.
 * ⚠ 값이 없으면 인자를 **안 붙인다** — 그러면 CLI 가 게이트웨이에서 온보딩 선택을 직접 읽는다(정본은 CLI 다).
 */
export const HARNESS_IDS = ["claude", "codex", "opencode", "antigravity", "grok", "cursor"];
function harnessArgs(o) {
  const h = String(o.harness || "").trim().toLowerCase();
  if (!h) return [];
  if (!HARNESS_IDS.includes(h)) throw new Error(`알 수 없는 AI: ${o.harness}`);
  return ["--harness", h];
}

/** 여러 하네스(#5650) — 허용목록만, 순서·중복 정리. 하나라도 모르는 값이면 거절한다(조용히 빼면 사람이 고른 게 사라진다). */
export function harnessList(v) {
  const arr = Array.isArray(v) ? v : [];
  const out = [];
  for (const x of arr) {
    const h = String(x || "").trim().toLowerCase();
    if (!HARNESS_IDS.includes(h)) throw new Error(`알 수 없는 AI: ${x}`);
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

/** 작업 폴더 경로 — 메인이 네이티브 선택창에서 받은 값이지만 argv 로 나가므로 형태를 한 번 더 강제한다. */
export function workRootPath(p) {
  const s = String(p || "");
  const abs = /^\//.test(s) || /^[A-Za-z]:[\\/]/.test(s);
  if (!abs || s.length > 1024 || /[\u0000-\u001f"]/.test(s)) throw new Error("작업 폴더 경로가 올바르지 않습니다.");
  return s;
}

/**
 * 라이블리 클라우드 주소 (#2044 · #3968) — **`setup --cloud` 를 붙이는 곳과 CLI 를 받아오는 곳이 같은 값을 봐야 한다.**
 *
 * 클라우드 경로는 CLI 가 없는 PC 에서도 시작된다(그게 이 경로의 요지다). 그때 앱은 이 주소의 부트스트랩
 *  (`<cloud>/cli`)으로 CLI 를 손에 쥔 뒤 `setup --cloud` 를 몬다 — 두 자리가 다른 주소를 보면, 개발용
 *  덮어쓰기를 켠 사람이 **로컬 CP 로 로그인하면서 CLI 는 운영에서 받아 오는** 어긋남이 생긴다.
 *
 * ⚠ 기본값은 kit/cli/lively.mjs 의 `DEFAULT_CLOUD_URL` 과 **같아야** 한다. 앱은 그 파일을 import 할 수
 *  없으므로(패키징 경계 — HARNESS_IDS 와 같은 사정) 여기 사본을 두고 desktop-core.test.mjs 가 일치를 못박는다.
 */
export const DEFAULT_CLOUD_URL = "https://app.lvly.io";
export function cloudUrl(env = process.env) {
  const c = String(env.LIVELY_CLOUD_URL || "").trim().replace(/\/+$/, "");
  if (!c) return DEFAULT_CLOUD_URL;
  // 이 값은 부트스트랩에서 `sh -c` 문자열에 들어간다 — 게이트웨이 주소와 같은 자로 막는다.
  if (!/^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(c)) throw new Error("LIVELY_CLOUD_URL 형식이 올바르지 않습니다.");
  return c;
}

export function argvFor(kind, opts) {
  const o = opts || {};
  switch (kind) {
    // setup = 로그인 + 키트 설치(순서·조건의 정본은 CLI 다 — 앱이 다시 판단하지 않는다).
    case "setup": { const gw = gateway(o); return [...(gw ? ["setup", "--gateway", gw] : ["setup"]), ...harnessArgs(o)]; }
    // 클라우드 설치(#2044) — 주소를 **안 받는다**. CLI 가 라이블리 클라우드에 붙어 워크스페이스를 알아 온다.
    //  값을 인자로 노출하지 않는 이유: 이 경로의 요지가 "사람도 앱도 주소를 모른다" 이고, 렌더러가 임의
    //  클라우드 주소를 넣을 수 있으면 그건 다시 주소 입력이다(개발용 덮어쓰기는 env LIVELY_CLOUD_URL).
    case "setup-cloud": {
      // 형식 강제는 cloudUrl() 한 자리에서 한다 — 앱이 **CLI 를 받아오는 주소**와 같은 자를 써야 한다(#3968).
      const explicit = String(process.env.LIVELY_CLOUD_URL || "").trim();
      const c = cloudUrl();
      return [...(explicit ? ["setup", "--cloud", c] : ["setup", "--cloud"]), ...harnessArgs(o)];
    }
    case "login": { const gw = gateway(o); return gw ? ["login", "--gateway", gw] : ["login"]; }
    // 로그아웃은 게이트웨이 인자를 받지 않는다 — 지금 로그인된 곳에서 나가는 것이지 '어디서' 를 고르는 게 아니다.
    case "logout": return ["logout"];
    case "install": return ["install", ...harnessArgs(o)];
    // ── 새 시작 흐름(#5650)의 내부 작업 — **렌더러의 RUN 으로는 못 부른다**(RUN_KINDS 에 없다). 메인 applySetup 만 쓴다.
    //  토큰은 argv 가 아니라 env(LIVELY_TOKEN)로 넘긴다 — argv 는 같은 PC 의 다른 사용자에게 `ps` 로 보인다.
    case "login-token": { const gw = gateway(o); if (!gw) throw new Error("게이트웨이 주소가 없습니다."); return ["login", "--gateway", gw, "--use-env-token"]; }
    case "install-multi": {
      const list = harnessList(o.harnesses);
      if (!list.length) throw new Error("연결할 AI 도구를 하나 이상 고르세요.");
      return ["install", "--harness", list.join(","), "--only", "--yes"];
    }
    case "work-root-add": return ["work-root", "add", workRootPath(o.path)];
    // 키트 갱신 — **앱 자신의 자동 업데이트와 다른 축**이다(그건 electron-updater 가 앱 바이너리를 바꾼다).
    case "update": return ["update"];
    case "node-start": return ["node", "--daemon"];
    case "node-stop": return ["node", "stop"];
    case "status": return ["status", "--json"];
    case "doctor": return ["doctor", "--json"];
    default: throw new Error(`알 수 없는 작업: ${kind}`);
  }
}
