// Electron 판 고정 (#6595) — 웹 칸에서 한글 입력기 연결이 끊기는 판을 싣지 않는다. 순수 판정(Electron 없음) — 시험: electron-pin.test.mjs.
//
//  장원준 2026-12-19(앱 0.1.458 · Electron 43.10.0 · 맥 두벌식): AI 가 browser_act 로 채운 구글 폼 탭에서 사람이 칸을 눌러 한글을 치자
//   «안녕» 이 «ㅇㅏㄴㄴㅕㅇ» 로 들어갔고, 조금 뒤 저절로 정상이 됐다.
//
//  원인 (하네스 desktop/tools/ime-probe 실측 · Chromium 소스 · 지식 webview-hangul-ime-electron-43-10-6595):
//   · Electron 43.10.0 이 들인 Chromium 수정 «Validate view focus before updating TextInputManager active view»(cfa51540e478) 뒤로,
//     **초점을 쥐지 않은** 웹 칸 게스트가 보낸 글 칸 상태는 저장만 되고 활성 화면이 되지 않는다
//     (content/browser/renderer_host/text_input_manager.cc UpdateTextInputState 의 IsViewFocused).
//     그 뒤 사람이 그 칸을 눌러 게스트가 같은 상태를 다시 보내면 저장된 값과 같아 «바뀐 것 없음» 으로 계산되고,
//     RenderWidgetHostViewMac::OnUpdateTextInputStateCalled 가 일찍 돌아가 맥 화면의 입력 종류가 «없음» 으로 남는다.
//     -[RenderWidgetHostViewCocoa inputContext] 는 그때 nil 이라 키가 입력기를 거치지 않고, 자판 배열의 글자(두벌식이면 낱자모)가 그대로 들어간다.
//   · 게스트가 초점 없이 글 칸 상태를 보내는 길: AI 의 누르기 뒤 초점 지킴이(web/v2/browser-focus-guard.ts)가 초점을 사람 자리로 돌려준 때,
//     그리고 페이지가 스스로 칸에 초점을 둔 때(자동 초점 — AI 없이도 난다). 초점 흉내(Emulation.setFocusEmulationEnabled)는 켜든 끄든 같다.
//   · 셸의 글 칸에 갔다가 돌아오면 풀린다(그 사이 게스트의 저장된 상태가 «없음» 으로 되돌려진다) — «조금 뒤 저절로 정상».
//   · Chromium main 은 고쳤다(활성 화면이 바뀌면 changed = true · SyncActiveViewWithFocus). 43.10.1 · 43-x-y 가지 · 45.8.2 에는 아직 없다.
//
//  그래서 회귀 직전 판으로 **정확히** 고정한다. `^` · `~` 범위는 다음 설치 때 회귀가 든 판으로 저절로 올라간다.
//   판을 바꾸려면 desktop/tools/ime-probe 로 그 판을 재고 아래 표에 적는다 — 재지 않은 판은 싣지 않는다.

/**
 * 잰 판 — desktop/tools/ime-probe(2026-12-19, 맥 arm64). «게스트 칸에 초점이 먼저 들어간 뒤 사람이 그 칸을 눌렀을 때» 맥 화면의 입력 종류.
 *  ok = 글 칸(1 — 입력기 연결 있음) · broken = 없음(0 — 입력기 연결 없음).
 */
export const ELECTRON_IME_MEASURED = Object.freeze({
  "43.3.0": "ok",
  "43.9.2": "ok",
  "43.10.0": "broken",
  "43.10.1": "broken",
  "45.8.2": "broken",
});

/** #6477 — 보안 키가 PIN 을 요구할 때 앱이 꺼지던 오류의 수정은 43.7.6 부터 들어 있다. 그 아래로는 내리지 않는다. */
export const ELECTRON_MIN_VERSION = "43.7.6";

const EXACT = /^(\d+)\.(\d+)\.(\d+)$/;

/** a 가 b 보다 낮은 판인가 — 숫자로 견준다(글자로 견주면 43.10.0 이 43.9.2 보다 낮아진다). 둘 다 정확한 판이어야 한다. */
export function versionBelow(a, b) {
  const x = EXACT.exec(String(a ?? ""));
  const y = EXACT.exec(String(b ?? ""));
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d < 0;
  }
  return false;
}

/**
 * 싣는 Electron 판의 문제 목록 — 비면 실어도 된다. 던지지 않는다.
 *  declared = desktop/package.json 의 선언 · lockDeclared = package-lock.json 뿌리의 선언 · installed = 잠금 파일이 실제로 까는 판.
 *  'range' 정확한 판이 아니다 · 'lock-declared' 잠금 선언이 다르다 · 'lock-installed' 까는 판이 다르다 ·
 *  'ime-broken' 입력기 연결이 끊기는 판 · 'unmeasured' 재지 않은 판 · 'too-old' ELECTRON_MIN_VERSION 미만.
 * @returns {string[]}
 */
export function electronPinProblems({ declared, lockDeclared, installed } = {}) {
  const out = [];
  const spec = typeof declared === "string" ? declared : "";
  const real = typeof installed === "string" ? installed : "";
  if (!EXACT.test(spec)) out.push("range");
  if (lockDeclared !== spec) out.push("lock-declared");
  if (real !== spec) out.push("lock-installed");
  const measured = ELECTRON_IME_MEASURED[real];   // 표에 없는 이름(객체의 타고난 이름 포함)은 "ok" 가 아니라 재지 않은 판이다
  if (measured === "broken") out.push("ime-broken");
  else if (measured !== "ok") out.push("unmeasured");
  if (versionBelow(real, ELECTRON_MIN_VERSION)) out.push("too-old");
  return out;
}
