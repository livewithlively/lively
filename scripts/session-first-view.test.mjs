// 세션 화면이 처음 보여 줄 보기 · 사람 말로 그리지 않을 글 · 대화창 스타일이 쓰는 색 토큰 — 소스로 재는 배선 시험.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const chat = read("web/session-chat.ts");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

{
  //  (#4940) 터미널이 본자리다. 화면이 명시로 대화를 요청한 자리(opts.chatHome)와 옛 킥오프만 대화로 연다.
  ok(/const chatHome = \(\): boolean => livKickoff\(\) \|\| !!opts\.chatHome;/.test(chat), "대화가 본자리인 화면은 명시 요청과 옛 킥오프뿐이다");
  ok(/const chatFirstView = chatHome\(\)[^;\n]{0,80};[\s\S]{0,600}setMode\(chatFirstView[^;\n]{0,40}\? 'chat' : 'term'\)/.test(chat), "첫 화면을 그 축으로 정한다");
  ok(/!modeChosen && [^;\n]{0,24}mode === 'chat' && !chatHome\(\)/.test(chat), "터미널로 되돌리는 분기가 대화가 본자리인 화면을 되돌리지 않는다(두 줄이 서로 밀치면 화면이 깜빡인다)");
  //  #6862 — 서버는 대화 모드를 말하지 않는다. 화면이 그 옛 필드를 다시 보면 값이 없어 늘 거짓이 되고, 되돌리기가 조용히 멈춘다.
  ok(!/chatMode|runtimeMode/.test(chat), "없앤 대화 모드 필드(chatMode · runtimeMode)를 보지 않는다");
  //  #4632 앱빌더 시험 세션은 터미널로 바로 열린다(원준 2026-10-16 «그냥 한 방에 터미널로») — 대화 겹으로 바꿔 보면 앱빌더가 넣은 첫 지시는
  //   사람 말로 그리지 않는다(«이거 안보여줄 수는 없나?»): 라이브(applyLine) · 되그리기(older) · 낙관 첫 말 · 되감기 넷 다.
  ok(!/trySess\(\)/.test(chat), "시험 세션을 대화 보기로 붙잡지 않는다(터미널이 본자리)");
  ok(/if \(isHiddenBrief\(text\)\) \{ cur = newRec\(null, o\.timestamp\); running = true; return; \}/.test(chat)
    && /if \(isHiddenBrief\(ut\)\) \{ b = \{ text: null,/.test(chat)
    && /opts\.firstPrompt && !isHiddenBrief\(String\(opts\.firstPrompt\)\)/.test(chat),
    "시험 세션의 첫 지시는 라이브 · 되그리기 · 낙관 첫 말 어디서도 말풍선이 되지 않는다");
  {
    const trail = readFileSync(join(root, "web/session-trail.ts"), "utf8");
    //  #4850 — 되감기의 제외 규칙(끊김·이어 가기·주입·시험 세션 첫 지시)을 notHumanSay 한 벌로 모았다(사람 말 줄 · 끼워 넣은 말 두 가지가 같이 쓴다).
    ok(/export const isHiddenBrief = \(t: string\): boolean => isTrySessionTitle\(t\);/.test(trail)
      && /export const notHumanSay = \(t: string\): boolean => [^\n]*\|\| isHiddenBrief\(t\);/.test(trail)
      && /if \(o\.isMeta \|\| !text\.trim\(\) \|\| notHumanSay\(text\)\) continue;/.test(trail)
      && /if \(!notHumanSay\(q\.text\)\) trailSay\(/.test(trail),
      "되감기(발자취)도 시험 세션의 첫 지시를 사람 말로 세우지 않는다 — 판정은 시험 세션 첫 지시 머리(lib/builder-flow TRY_TITLE_RE)");
  }
}

{
  //  ★ 2026-09-01 다크 모드 확인에서 잡은 함정: `--surface-1`·`--surface-2` 는 **이 레포에 정의된 적이
  //   없는 토큰**이다(쓰이기만 한다). 폴백 `#fff` 를 달아 두면 다크에서 **흰 배경 + 밝은 글자**가 되어
  //   그 화면이 통째로 안 읽힌다. 그래서 이 파일이 쓰는 토큰은 **양쪽 테마에 실재해야** 한다.
  //  ⚠ 토큰이 01-base 에만 있는 것은 아니다 — `--livc-mono` 는 35-liv.css 가 :root 에 얹는다.
  //   여기서 01-base 만 보면 «미정의» 라는 거짓 실패가 난다(그러면 다음 사람이 테스트를 지운다).
  const base = read("public/styles/01-base.css") + read("public/styles/35-liv.css");
  const dark = read("public/styles/90-dark.css");
  //  앞쪽 규칙은 화면이 값을 넣는 변수(--livc-fs · --sc-term-h)도 써서 이 잣대가 안 맞는다 — 설정 창부터 끝까지만 본다.
  const css = read("public/styles/36-chat.css"), from = css.indexOf("/* ── [⋯] 이 세션 설정 창");
  ok(from > 0, "배선 · 볼 구간을 찾았다");
  const mine = css.slice(from);
  const used = [...new Set([...mine.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]))];
  //  ⚠ 줄 앞 앵커(^)로 찾으면 안 된다 — `:root { --livc-mono: … }` 처럼 **한 줄에 몰아 쓴** 정의를
  //   놓치고 «미정의» 라는 거짓 실패가 난다(그러면 다음 사람이 이 테스트를 지운다).
  const defined = (src, t) => new RegExp(`[{;\\s]--${t}\\s*:`).test(src);
  const undef = used.filter((t) => !defined(base, t));
  ok(undef.length === 0, `★ 쓰는 토큰이 라이트 테마에 전부 정의돼 있다 (미정의: ${undef.join(", ") || "없음"})`);
  //  on-fill(칠한 위의 글자색)·livc-mono(글꼴)·ic-stroke(선 아이콘 굵기)·hd-r/hd-b(#5319 머리 줄 높이 — 크기)는 테마와 무관해 다크에서 다시 정의하지 않는다.
  const noDark = used.filter((t) => defined(base, t) && !defined(dark, t)
    && t !== "on-fill" && t !== "livc-mono" && t !== "ic-stroke" && t !== "hd-r" && t !== "hd-b");
  ok(noDark.length === 0, `★ 다크 테마에도 정의돼 있다 (미정의: ${noDark.join(", ") || "없음"})`);
  ok(!/surface-1|surface-2/.test(mine),
    "★ 정의된 적 없는 --surface-* 토큰을 안 쓴다 — #fff 폴백이 다크에서 흰 배경을 만든다");
}

console.log(`\n${pass} passed`);
