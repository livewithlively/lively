// 휴대폰 앱의 세션 화면이 시스템 막대(상태 표시줄 · 내비 막대)와 겹치지 않는다(#6197, 상민 갤럭시 실측 2026-12-14).
//  안드로이드 앱 웹뷰(140+)는 화면을 막대 밑까지 그리고 막대 높이를 env(safe-area-inset-*) 로 **바깥 문서에만** 준다.
//  세션 화면은 떠 있는 머리줄(바깥)과 터미널 액자(안)로 되어 있어, 머리줄은 상태 표시줄 밑에, 액자 안 입력 줄은 내비 막대 밑에 깔렸다.
//  사양: 바깥이 아래 막대 높이를 재서 액자 문서의 --sa-b 로 넘기고(액자는 막대 밑까지 깔린 채 — 화면은 꽉 찬다), 터미널 입력 줄 · 시트는
//  그만큼 띄운다. 떠 있는 머리줄과 그 아래 안내 줄은 상태 표시줄 높이만큼 내린다. 잰 값이 없으면(데스크톱) 종전과 같다.
//  엣지 표 — 잰 값: 있음 · 0 · 소수 · NaN · 문서/바디 없음 / 배선: 액자 load · 크기 변경(키보드) · 화면 닫힘 / CSS: 머리줄 · 안내 줄 · 입력 줄 · 시트.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = join(root, "public/app/lib/safe-area.js");

/** env() 를 계산해 주는 문서 흉내 — 붙인 요소의 높이로 bottom 값을 돌려주고, 붙이고 떼는 것을 센다(배선 단언). */
function fakeDoc(height, { body = true } = {}) {
  const log = { appended: 0, removed: 0, css: "" };
  const doc = {
    createElement: () => {
      const el = { style: {}, getBoundingClientRect: () => ({ height }), remove: () => { log.removed++; } };
      Object.defineProperty(el.style, "cssText", { set(v) { log.css = v; }, get() { return log.css; } });
      return el;
    },
    body: body ? { appendChild: () => { log.appended++; } } : null,
  };
  return { doc, log };
}

test("SA1 잰 값 — env(safe-area-inset-bottom) 높이를 px 정수로 · 0/NaN/음수는 0 · 문서나 바디가 없으면 0 · 잰 요소는 떼어 낸다", { skip: !existsSync(mod) && "빌드 없음(public/app/lib/safe-area.js)" }, async () => {
  const { safeAreaBottomPx } = await import(mod);
  for (const [h, want] of [[24, 24], [47.6, 48], [0, 0], [Number.NaN, 0], [-3, 0]]) {
    const { doc, log } = fakeDoc(h);
    assert.equal(safeAreaBottomPx(doc), want, `높이 ${h}`);
    assert.equal(log.appended, 1, "잰 요소를 붙이지 않았다(값을 재지 않고 지어냈다)");
    assert.equal(log.removed, 1, "잰 요소를 떼어 내지 않았다");
    assert.match(log.css, /height:env\(safe-area-inset-bottom,0px\)/, "env(safe-area-inset-bottom) 으로 재지 않는다");
    assert.match(log.css, /position:fixed/);
  }
  assert.equal(safeAreaBottomPx(null), 0);
  assert.equal(safeAreaBottomPx(fakeDoc(24, { body: false }).doc), 0);
});

test("SA2 배선 — 세션 화면이 액자 load · 크기 변경(키보드) 때 잰 값을 액자 문서의 --sa-b 로 넘기고, 화면이 닫히면 귀를 뗀다", () => {
  const src = readFileSync(join(root, "web/session-chat.ts"), "utf8");
  assert.match(src, /import \{ safeAreaBottomPx \} from '\.\/lib\/safe-area\.js';/);
  assert.match(src, /const syncTermSafeArea = \(\): void => \{[\s\S]{0,300}termFrame\?\.contentDocument\?\.documentElement[\s\S]{0,120}setProperty\('--sa-b', `\$\{safeAreaBottomPx\(\)\}px`\)/, "액자 문서에 --sa-b 를 넣지 않는다");
  assert.match(src, /fr\.addEventListener\('load', \(\) => \{\s*syncTermSafeArea\(\);/, "액자가 (다시) 열릴 때 값을 넘기지 않는다");
  assert.match(src, /window\.addEventListener\('resize', syncTermSafeArea\);/, "키보드가 뜨고 질 때(크기 변경) 다시 재지 않는다");
  assert.match(src, /window\.removeEventListener\('resize', syncTermSafeArea\);/, "화면이 닫혀도 크기 변경 귀가 남는다");
});

test("SA3 터미널 — 입력 줄(#mdock) · 아래 시트(.msheet)는 --sa-b 를 먼저, 없으면 제 env() 를 쓴다(단독 탭은 종전 그대로)", () => {
  const html = readFileSync(join(root, "public/terminal.html"), "utf8");
  const mdock = /#mdock \{[^}]*\}/.exec(html)?.[0] ?? "";
  assert.match(mdock, /padding: 6px 8px calc\(6px \+ var\(--sa-b, env\(safe-area-inset-bottom\)\)\);/, `입력 줄이 바깥이 잰 값을 쓰지 않는다: ${mdock.slice(0, 160)}`);
  const sheet = /\.msheet \{[^}]*\}/.exec(html)?.[0] ?? "";
  assert.match(sheet, /padding-bottom: var\(--sa-b, env\(safe-area-inset-bottom\)\);/, "아래 시트가 바깥이 잰 값을 쓰지 않는다");
  assert.doesNotMatch(html, /padding[^;]*:[^;]*(?<!var\(--sa-b, )env\(safe-area-inset-bottom\)/, "--sa-b 를 거치지 않는 아래 여백이 남았다");
});

test("SA4 떠 있는 머리줄 · 그 아래 안내 줄은 상태 표시줄 높이만큼 내린다(폰 세션 화면)", () => {
  const css = readFileSync(join(root, "public/styles/50-mobile.css"), "utf8");
  assert.match(css, /\.sc-wrap > \.sc-head \{ position: absolute; z-index: 6; top: calc\(6px \+ env\(safe-area-inset-top, 0px\)\);/, "머리줄이 상태 표시줄 밑에 깔린다");
  assert.match(css, /\.sc-wrap > \.sc-wait \{ margin-top: calc\(56px \+ env\(safe-area-inset-top, 0px\)\); \}/, "이어서 여는 중 안내가 머리줄 밑에 가린다");
  assert.match(css, /\.sc-wrap > \.sc-wait\[hidden\] \+ \.sc-liv-askdock:not\(:empty\) \{ margin-top: calc\(56px \+ env\(safe-area-inset-top, 0px\)\); \}/);
});

test("SA5 터미널 글자는 시계 줄에서만 흐려진다 — 막은 상태 표시줄 높이만큼이고, 머리줄 아래에 깔리며, 누름을 막지 않는다(#6761)", () => {
  const css = readFileSync(join(root, "public/styles/50-mobile.css"), "utf8");
  const veil = /\.sc-mode-term::before \{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(veil, /height: max\(env\(safe-area-inset-top, 0px\), var\(--v2-native-safe-top, 0px\)\);/, "막 높이가 상태 표시줄 높이가 아니다");
  assert.match(veil, /pointer-events: none;/, "막이 터미널 누름을 가로챈다");
  assert.match(veil, /z-index: 5;/, "막이 머리줄(z 6)보다 위에 있다");
  assert.match(veil, /background: color-mix\(in srgb, var\(--bg\)/, "시계 색은 앱 테마를 따르는데 막은 다른 색이다");
});
