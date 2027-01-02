// 중앙 박스 — 단독 전체화면 터미널 워크스페이스(새 탭). xterm.js + 서버 node-pty(tmux).
// 좌측 접이식 파일 익스플로러(업/다운로드) · 탭 구조(터미널 + 파일 미리보기) · 보기설정(폰트/테마/크기).
// 인증: 세션 쿠키(메인 UI 이메일+비번 로그인) OR localStorage 토큰(에이전트) — 둘 다 수용(서버 sessionOrBearer).
//  진입 시 /api/ui/me 로 실제 인증을 확인(토큰 유무로 막지 않음) → ticket 쿠키 발급 → WS. md 렌더는 md.js 재사용.
// (#1313 R51) 손편집 public/terminal.js 를 그대로 옮긴 TS 소스 — 산출물은 esbuild iife 번들 public/terminal.js.
//  부팅 호출(boot())은 번들 엔트리 terminal.entry.ts 에 있다(이 모듈을 import 하는 것만으로 부팅되지 않게 —
//  테스트가 브라우저 없이 순수 판정 함수를 직접 import 할 수 있는 이유).
'use strict';

import { sessionFontSize } from './session-font.js';
import { el, renderMarkdown } from './md.js';
import { CODEX_AUTO_NAME, codexTheme } from './codex-theme.js';
import { liteMenu } from './ctx-lite.js';   // #3784 터미널 우클릭 메뉴(의존 0 — 이 번들은 셸 밖에서 뜬다)
import { isTerminalOmniChord, OMNI_MSG, OMNI_CLOSED_MSG } from './omni-chord.js';   // #4530 ⌘K 판정 — 한글 자판에서도(정본 web/lib/omni-chord.ts 의 사본)
import { decideKey, UndoStack, countTyped, isCaretMove, SEQ, nativeUndoOk } from './line-edit.js'; // #3778 입력줄 선택·되돌리기(순수 판정) · #3864 앱 되돌리기 판 판정
import {                                  // #4406 Claude Code 입력칸 선택 — 범위는 웹, 지우기는 앱(순수 판정)
  findBox, move, rangeCells, cellsToRange, selText as appSelText, dragSeq, clickSeq, pressPlan, highlightMatches, scanHighlight,
  boxFingerprint, cmpPos as asCmp, lineEnd, decideAppSelKey, isTypingKey, versionAtLeast, APP_SELECT_MIN, // asCmp — #1155 의 cmpPos({x,y})와 다른 자리 모양({row,col})
  inputEdge,
} from './app-select.js';
import type { Screen as AsScreen, Box as AsBox, Pos as AsPos, Motion as AsMotion } from './app-select.js';
import { EnterHold, UploadBook, clipboardImageName, fmtBytes, isClipboardName, joinUploadPath, upPercent, upStatusText } from './upload-queue.js';   // #5361 올리기 진행 표시 — 같은 파일·이름 예약(순수 판정)
import { toastKind, toastLife, toastSplit, toastTidy } from './toast-text.js';   // #6919 알림 글 다듬기(정본 web/lib/toast-text.ts 의 사본)
import { uiPaneLink } from './ui-link.js';   // #5583 우리 화면의 자료 링크(#/f · #/k/)는 새 탭이 아니라 곁칸에서(정본 web/lib/ui-link.ts 의 사본)
import { pathMatches as pathMatchesPure, pathLinkTarget, isPathLink, knowledgeCandidates, knowledgeMatches } from './path-link.js';   // #5650 경로·지식 이름 판정 — 대화 화면(web/lib/path-link.ts 사본)과 한 규칙
import type { UpJob } from './upload-queue.js';
import { findInputBox, paletteColor } from './input-fold.js';   // #5820 폰 — Claude Code 빈 입력칸 접기(순수 판정)
import { askRuleOf, readAsk, type AskRule } from './ask-screen.js';   // #6787 묻는 창이 떠 있나 — 세션 화면에 바로 알린다(규칙은 서버 하네스 어댑터)
import { loginOnScreen, loginLostRuleOf, type LoginLostRule, type LoginSeen } from './login-lost.js';   // #6999 로그인이 없거나 끊겼나 — 규칙은 위와 같이 서버가 보낸다
import { codexQuestion, questionShortcut, QUESTION_LEFT, QUESTION_RIGHT, type CodexQuestion } from './codex-questions.js';

// xterm.js 는 CDN 클래식 스크립트로 먼저 로드된다(terminal.html) — 번들 대상이 아니라 전역으로 온다.
declare const Terminal: any;
declare const FitAddon: any;
declare const WebglAddon: any;

// 터미널 속 링크 열기(#1541 → #4083) — 어디서 열지는 linkOpenTarget 한 곳이 정한다.
//  · 브라우저에선 **새 탭**이 기본이다 — 같은 게이트웨이의 /ui/ 화면 링크도(#4083, 아래 linkOpenTarget 머리말).
//  · 데스크톱 앱은 브라우저 탭이 없다 — /ui/ 화면 링크는 종전대로 부모 셸의 해시를 바꿔 **앱 안에서** 연다
//    (window.open 이면 메인의 창 규칙 web-shell.openTargetFor 가 같은 출처 = 앱 창 하나 더 / 외부 = 시스템 브라우저).
//  · 미리보기·아티팩트 주소는 곁칸의 웹 칸으로 보낸다(아래 openLinkFromTerminal).
const URL_PROSE_BRACKETS: Readonly<Record<string, string>> = {
  '(': ')', '[': ']', '（': '）', '「': '」', '『': '』', '〈': '〉', '《': '》', '【': '】',
};

// 라이블리가 만든 화면 주소만 한국어 조사 규칙을 적용한다. 외부 주소의 경로·쿼리는 그대로 둔다.
const UI_LINK = /^(?:https?:\/\/)?[^/?#]+(?:\/preview\/[^/?#]+)?\/ui\/(?:index\.html)?(?:\?[^#]*)?#\//i;
const KOREAN_ENDING = /^(?:(?:에서|으로|에게|한테|로)(?:부터|까지)?|부터|까지|보다|처럼|하고|이랑|이나|[은는이가을를의에와과도만께랑]|에선|입니다|이에요|예요|에요|이라서)(?:는|도|만)?$/;
const KOREAN_PROSE = /^\p{Script=Hangul}[\p{Script=Hangul}\d]*[!?。、]*$/u;
const NAME_ROUTE = /^(?:k\/|f\?)/i;

function trimUiProse(token: string, prefix: string): string {
  if (!prefix) return token;
  const route = token.slice(prefix.length);
  const project = /^projects(?:2\/[ptlf])?\/\d+/i.exec(route)?.[0];
  if (project && /^(?:[)」』〉》】）。、\p{Script=Hangul}]|[.,·]\u0000?\p{Script=Hangul})/u.test(route.slice(project.length))) {
    return prefix + project;
  }
  if (!project && !NAME_ROUTE.test(route)) return token;

  // 지식 이름·파일 경로·옵션은 인코딩되어 발행된다. 주소 안의 쉼표, 점, 한글을 일괄 삭제하지 않는다.
  // xterm 의 넓은 글자 둘째 칸은 화면 위치에 포함되므로 조사 비교에만 제거한다.
  const next = /[,·]\u0000?(?=https?:\/\/)/i.exec(route);
  const body = next ? route.slice(0, next.index) : route;
  const hangul = body.search(/\p{Script=Hangul}/u);
  if (hangul <= 0) return prefix + body;
  const head = body.slice(0, hangul);
  const tail = body.slice(hangul).replace(/\u0000/g, '');
  // '회의.최종.pdf', '2026이.pdf'처럼 경로나 확장자가 이어지면 파일명이다.
  // 한글이 처음 등장하는 곳만 살펴 한글 이름 중간의 가운뎃점도 보존한다.
  const parts = tail.split(/[,·]/);
  if (parts.length > 2 || (parts.length === 2 && !KOREAN_PROSE.test(parts[1]))) return prefix + body;
  if (/[\w~!*')\]-]$/.test(head) && KOREAN_ENDING.test(parts[0].replace(/[!?。、]+$/, ''))) return prefix + head;
  if (head.endsWith('.') && /^\p{Script=Hangul}+[!?。、]*$/u.test(tail)) return prefix + head.slice(0, -1);
  if (/[,·]\u0000?$/.test(head) && KOREAN_PROSE.test(tail)) {
    return prefix + head.replace(/[,·]\u0000?$/, '');
  }
  return prefix + body;
}

function trimUrlProse(token: string, opener: string): string {
  const prefix = UI_LINK.exec(token)?.[0] ?? '';
  // encodeURIComponent는 작은따옴표를 인코딩하지 않는다. 지식·파일 이름 안의 작은따옴표는 보존한다.
  if (token.includes("'")) {
    const inName = prefix && NAME_ROUTE.test(token.slice(prefix.length));
    // 닫는 따옴표 뒤에 마침표나 괄호가 오더라도 이름 안의 따옴표와 구분한다.
    const quote = inName ? token.search(/'(?![\w%~(*-]|\.[\w%]|[\p{Script=Hangul}\u0000]+\.\w)/u) : token.indexOf("'");
    if (quote >= 0) token = token.slice(0, quote);
  }
  // 문장 속 짝이 있는 괄호는 명확한 경계다. 그 안의 주소에 든 한글·괄호는 보존한다.
  const closer = URL_PROSE_BRACKETS[opener];
  let depth = 0, parens = 0, squares = 0;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (closer && ch === opener) depth++;
    if (closer && ch === closer) {
      if (depth === 0) return trimUiProse(token.slice(0, i), prefix);
      depth--;
    }
    if (ch === '(') parens++;
    if (ch === ')') parens--;
    if (ch === '[') squares++;
    if (ch === ']') squares--;
  }
  // 링크 자체가 괄호로 끝날 수 있다. 여는 괄호보다 많은 닫는 괄호만 뗀다.
  let end = token.length;
  while (end) {
    const ch = token[end - 1];
    if (ch === ')' && parens < 0) parens++;
    else if (ch === ']' && squares < 0) squares++;
    else if (!'.,;:!?'.includes(ch)) break;
    end--;
  }
  return trimUiProse(token.slice(0, end), prefix);
}

// (순수 — 테스트 대상) 한 줄 텍스트에서 col(0-기준 셀 인덱스)이 걸친 URL 을 찾는다. 없으면 null.
//  Cmd/Ctrl+클릭 링크 열기(#1541)의 판정부: 마우스 트래킹이 켜진 pane(claude 등 TUI)에서는 xterm 이
//  클릭을 앱으로 보내므로 web-links 애드온(맨클릭)이 못 받는다 — 우회는 Shift+클릭뿐인데 사람들의 손은
//  iTerm·VSCode 습관(Cmd+클릭)이다. 그래서 DOM 레벨에서 좌표→셀→그 줄 텍스트로 URL 을 직접 찾는다.
export function urlMatches(text: string): { start: number; end: number; url: string }[] {
  // 세 형태를 링크로 본다(실측 #1541: TUI 가 스킴 없이 `developer.apple.com/account/…` 를 찍는다 — 스킴만 보면 놓친다):
  //  ① https?:// 절대 URL  ② www. 시작  ③ 스킴 없는 host+경로(TLD 알파벳 2+ && `/` 경로 필수 — `package.json` 처럼
  //  경로 없는 점-이름을 오탐하지 않기 위해 ③ 은 경로가 있어야 한다). ②③ 은 열 때 https:// 를 붙인다.
  //  범위 [start,end) 는 **화면에 보이는 글자**의 자리다 — 호버 밑줄이 여기까지 그어진다(#4083 링크 제공자).
  const re = /(https?:\/\/[^\s"<>]+|(?:www\.|(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}\/)[^\s"<>]*)/gi;
  const out: { start: number; end: number; url: string }[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = text[m.index - 1] === '\u0000' ? m.index - 2 : m.index - 1;
    const raw = trimUrlProse(m[0], text[before] ?? '');
    if (!raw) continue;
    // 같은 줄에서 문장부호 바로 뒤에 다음 링크가 와도 다시 찾는다.
    re.lastIndex = m.index + raw.length;
    const url = (/^https?:\/\//i.test(raw) ? raw : "https://" + raw).replace(/\u0000/g, '');   // 넓은 글자 뒤 칸 자리표 제거
    out.push({ start: m.index, end: m.index + raw.length, url });
  }
  return out;
}
export function urlAtColumn(lineText: string, col: number): string | null {
  const m = linkMatches(lineText).find((x) => col >= x.start && col < x.end);
  return m ? m.url : null;
}

// 글 속 파일 경로(#4562) — 판정은 path-link.ts(대화 화면과 같은 규칙). 여기선 후보(alts)를 여는 쪽이 찾게 기억만 더한다.
export function pathMatches(text: string): { start: number; end: number; url: string; alts?: string[] }[] {
  const out = pathMatchesPure(text);
  //  여는 쪽(openPathFromTerminal)이 후보를 찾을 수 있게 적어 둔다 — 클릭·우클릭·호버는 모두 이 함수를 지난 직후에 연다.
  for (const m of out) if (m.alts) rememberPathAlts(m.url, m.alts); else pathAltsMemo.delete(m.url);   // 낡은 후보를 남기지 않는다
  return out;
}
export { pathLinkTarget, isPathLink, knowledgeCandidates, knowledgeMatches };
const pathAltsMemo = new Map<string, string[]>();
// 화면 끝에서 잘린 경로에는 원래 빈칸이 있었는지 알 수 없다. 여는 순간 실제 파일로 확인한다.
const wrappedPathAlts = new Map<string, string[]>();
function rememberPathAlts(p: string, alts: string[]): void {
  if (pathAltsMemo.size > 64) pathAltsMemo.clear();
  pathAltsMemo.set(p, alts);
}

// (순수 — 테스트 대상) 한 글 속 링크 전부 — URL 과 경로를 함께, 겹치면 **먼저 시작한 것**(같으면 URL)이 이긴다.
//  `example.com/a.md` 는 URL 과 상대 경로 둘 다로 읽히는데 종전대로 URL 이다. 경로 속 `report.final/a.md` 가 URL 로 잡히는 것은
//  경로가 더 먼저 시작하므로 경로가 이긴다.
export function linkMatches(text: string): { start: number; end: number; url: string }[] {
  //  지식 이름은 **있다고 확인된 것만**(knowledgeKnown) — 셋 중 가장 뒤에 서므로 URL·경로 속 낱말은 거기에 진다.
  const all = [...urlMatches(text), ...pathMatches(text), ...knowledgeMatches(text, (n) => knowledgeKnown.get(n) === true)];
  all.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: { start: number; end: number; url: string }[] = [];
  for (const m of all) if (!out.length || m.start >= out[out.length - 1].end) out.push(m);
  return out;
}

// ── 지식 이름 링크(#4562 원준 10-05 «산출 지식 저것도 클릭하면 뜨게하자») ─────────────────────────────
//  AI 가 «산출지식 `terminal-path-link-to-pane-viewer-4562`» 처럼 찍어 준 지식 이름을 누르면 곁칸 웹 칸에 그 문서(`#/k/<이름>`)를 띄운다.
//  ★ 지식 이름(`a-b-c` 꼴 슬러그)은 글 속 평범한 낱말과 생김새가 같다(`diff-reviewer` · 브랜치 이름 · CSS 클래스) — 생김새만으로
//   밑줄을 그으면 가짜 링크가 넘친다. 그래서 **서버에 있다고 확인된 이름에만** 긋는다: 호버(링크 제공자)가 후보를 물어보고
//   (`GET /api/ui/knowledge/<이름>?limit=1` — 없거나 못 보는 지식은 404), 답을 기억해 두고, 클릭·우클릭은 그 기억만 본다.
//  후보 꼴: 하이픈으로 이은 마디 셋 이상(소문자·숫자·한글), 8자 이상. 경로·URL 속(`/`·`.` 에 붙은 것)은 아니다.
//   한글 조사가 붙은 이름(`…-4562에`)은 조사를 뗀 꼴도 함께 묻는다.
//  이름 → 있나(true/false) · 묻는 중(Promise). 못 물었으면(망·5xx·시간 초과) 기억하지 않는다 — 다음 호버에 다시 묻는다.
//  «없다» 는 60초만 믿는다 — AI 가 이름을 먼저 말하고 문서를 나중에 쓰는 판이 있다(그동안 호버한 이름이 영영 안 그어지면 안 된다).
const knowledgeKnown = new Map<string, boolean | Promise<boolean>>();
const knowledgeNoAt = new Map<string, number>();
//  #5650 못 물은 때 — 늘 긋는 밑줄(drawLinkUnderlines)이 보이는 후보를 스스로 묻는다. 실패를 안 적으면 게이트웨이가 아플 때
//   다시 긋기마다(0.25초) 같은 이름을 또 묻는 고리가 된다(리뷰 지적). 잠깐만 쉰다 — 기억(«있다/없다»)은 여전히 안 남긴다.
const knowledgeFailAt = new Map<string, number>();
const KN_NO_TTL = 60_000, KN_ASK_MS = 1500, KN_FAIL_REST = 20_000;
export function isKnowledgeLink(s: string): boolean { return knowledgeKnown.get(s) === true; }
/** 이 이름을 (다시) 물어야 하나 — 모르거나, 묻는 중이거나(기다려야 하므로), «없다» 가 낡았거나. */
function knowledgeNeedsAsk(n: string): boolean {
  const v = knowledgeKnown.get(n);
  if (v === undefined) return Date.now() - (knowledgeFailAt.get(n) || 0) > KN_FAIL_REST;
  if (v instanceof Promise) return true;
  return v === false && Date.now() - (knowledgeNoAt.get(n) || 0) > KN_NO_TTL;
}
/** 후보 이름들을 물어 기억한다(이미 아는 것은 건너뛴다). **반드시 끝난다** — 묻기마다 1.5초 상한이 있다(리뷰 차단 지적: 멎은
 *  요청 하나가 그 행의 밑줄 답(cb)을 영영 막으면, 같은 행의 URL·경로 밑줄까지 같이 죽는다 — xterm 은 앞선 제공자의 답을 기다린다). */
export async function learnKnowledge(names: string[]): Promise<void> {
  const ask = (n: string): Promise<boolean> => {
    const had = knowledgeKnown.get(n);
    if (had instanceof Promise) return had;
    if (had !== undefined && !knowledgeNeedsAsk(n)) return Promise.resolve(had);
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const req = fetchAuth('/api/ui/knowledge/' + encodeURIComponent(n) + '?limit=1', { cache: 'no-store', signal: ctrl?.signal })
      .then((r): boolean | null => (r.ok ? true : r.status === 404 ? false : null))
      .catch((): null => null);
    const late = new Promise<null>((res) => window.setTimeout(() => { try { ctrl?.abort(); } catch (_) { /* noop */ } res(null); }, KN_ASK_MS));
    const p = Promise.race([req, late]).then((v) => {
      if (v === null) { knowledgeKnown.delete(n); knowledgeFailAt.set(n, Date.now()); return false; }   // 답을 못 받았다 — 기억하지 않는다(잠깐 쉰다)
      knowledgeFailAt.delete(n);
      knowledgeKnown.set(n, v);
      if (!v) knowledgeNoAt.set(n, Date.now()); else knowledgeNoAt.delete(n);
      return v;
    });
    knowledgeKnown.set(n, p);
    return p;
  };
  if (knowledgeKnown.size > 500) { knowledgeKnown.clear(); knowledgeNoAt.clear(); }
  await Promise.all(names.slice(0, 12).map((n) => ask(n).catch(() => false)));
}
// 지식 문서를 곁칸 웹 칸에 — 미리보기·아티팩트와 같은 길(셸 onMsg 'lively:open-in-pane'). 우리 화면이라 칸이 `?embed=1` 을 붙여 싣는다.
//  ⚠ 같은 게이트웨이의 /ui/ 화면 링크는 브라우저에선 새 탭이 규칙이다(linkOpenTarget, 원준님 09-19). 지식 이름은 **일부러** 그 규칙을
//   타지 않는다 — 요청이 «곁칸에서 뜨게»(원준님 10-05)이고, 이름은 주소가 아니라 터미널이 지식으로 확인한 낱말이다.
function openKnowledgeFromTerminal(name: string): void {
  const ui = location.origin + location.pathname.replace(/terminal(?:-grid)?\.html$/, '');
  postToPane(ui + '#/k/' + encodeURIComponent(name));
}
// 셸에 «곁칸 웹 칸에 실어라» — 셸이 400ms 안에 받았다고 답하지 않으면(구 셸·단독 페이지) 새 탭으로 떨어진다.
function postToPane(url: string): void {
  if (window.parent === window) { window.open(url, '_blank', 'noopener'); return; }
  let taken = false;
  const ack = (e: MessageEvent): void => { if (e.data && e.data.type === 'lively:open-in-pane:ok') taken = true; };
  window.addEventListener('message', ack);
  window.parent.postMessage({ type: 'lively:open-in-pane', url }, location.origin);
  window.setTimeout(() => {
    window.removeEventListener('message', ack);
    if (!taken) window.open(url, '_blank', 'noopener');
  }, 400);
}

// (순수 — 테스트 대상) 터미널 속 링크를 어디서 열지 — 'shell' 부모 셸 안 이동 · 'pane' 곁칸 웹 칸 · 'tab' 새 창(브라우저=새 탭).
//  here.href = 이 문서 주소 · framed = 셸(iframe) 안에 박혀 있나 · desktop = 데스크톱 앱 안인가.
//  ★ 같은 게이트웨이의 /ui/ 화면 링크(AI 가 주는 `<게이트웨이>/ui/#/…`)는 **브라우저에선 새 탭**이다(원준님 2026-09-19
//   «브라우저가 있다면 새 탭에서»). 종전 'shell' 은 셸의 해시를 바꿔 **보던 화면을 떠나게** 했다 — 세션 탭에서 누르면
//   셸 탭이 하나 늘며 그리로 넘어가, 링크를 보면서 AI 와 이어 말하려면 매번 사이드바로 되돌아와야 했다.
//   데스크톱 앱만 'shell' 로 남는다 — 앱엔 브라우저 탭이 없고, window.open 은 앱 창을 하나 더 띄운다.
export function linkOpenTarget(href: string, here: { href: string; framed: boolean; desktop: boolean }): 'shell' | 'pane' | 'tab' {
  let u: URL, h: URL;
  try { u = new URL(href, here.href); h = new URL(here.href); } catch (_) { return 'tab'; }
  const uiPath = h.pathname.replace(/terminal(?:-grid)?\.html$/, '');
  if (here.framed && u.origin === h.origin && u.pathname === uiPath && u.hash) return here.desktop ? 'shell' : 'tab';
  // 미리보기 주소는 새 탭이 아니라 **곁칸의 웹 칸**으로 보낸다(원준 2026-08-21) — 화면을 고치는 동안 터미널↔새 탭 왕복을 없앤다.
  //  아티팩트도 같은 길(원준 2026-08-21). claude.ai 는 브라우저에선 iframe 임베드를 스스로 막으므로(CSP frame-ancestors)
  //  곁칸에 넣을지 새 탭으로 열지는 **부모가 정한다**(앱이면 webview 라 뚫린다, #1829). 터미널은 넘기기만 한다.
  const toPane = (u.origin === h.origin && /\/preview\/[^/]+\//.test(u.pathname))
    || (/(^|\.)claude\.ai$/.test(u.hostname) && /^\/code\/artifact\//.test(u.pathname));
  if (toPane && here.framed) return 'pane';
  // #5699 남의 사이트(http·https)도 **데스크톱 앱에선** 곁칸 웹 칸으로(원준 2026-11-22 «url 누르면 우측 곁칸 웹 브라우저에서»).
  //  종전엔 window.open → 메인의 openTargetFor 가 'external' → PC 기본 브라우저 새 창이었다. 앱의 웹 칸은 webview 라 남의 사이트가 들어간다.
  //  브라우저에선 그대로 새 탭이다 — 남의 사이트는 iframe 을 스스로 막고(CSP·X-Frame-Options), 셸이 대신 여는 window.open 은
  //  사람의 클릭 밖이라 팝업 차단에 걸린다.
  if (here.framed && here.desktop && u.origin !== h.origin && /^https?:$/.test(u.protocol)) return 'pane';
  return 'tab';
}

// 데스크톱 앱 안인가 — 능력 다리(`livelyDesktop`, desktop/preload/web.cjs)의 유무로만 본다(UA 추측 금지, browser-surface.ts 와 같은 규칙).
//  preload 는 **최상위 프레임에만** 돈다(nodeIntegrationInSubFrames:false) — 셸 iframe 안의 이 문서엔 없고 부모에 있다.
function inDesktopApp(): boolean {
  for (const w of [window, window.parent, window.top]) {
    try { if (w && (w as any).livelyDesktop) return true; } catch (_) { /* 교차 출처 부모 — 우리 앱이 아니다 */ }
  }
  return false;
}
function linkTargetHere(uri: string): 'shell' | 'pane' | 'tab' {
  return linkOpenTarget(uri, { href: location.href, framed: window.parent !== window, desktop: inDesktopApp() });
}

// (순수 — 테스트 대상) 화면의 (row, col) 칸에 걸친 URL — **여러 줄로 쪼개진 긴 링크**를 한 덩이로 잇는다(#4083).
//  rows[i] = i 번째 행을 **칸 정렬**로 편 글(넓은 글자의 뒤 칸은 '\0' — 글자 index = 칸 index), soft[i] = 그 행이 앞 행의
//  터미널 자동 줄바꿈(xterm isWrapped) 연속인가, cols = 화면 폭.
//  이음은 두 종류다:
//  · soft — 셸처럼 폭을 넘겨 쓰면 터미널이 감싼다. 종전부터 이었다(isWrapped).
//  · hard — ★ Claude Code 는 제가 줄을 끊는다(2.1.277 번들 실측: Ink 의 wrap-ansi `{trim:false, hard:true}`). 폭보다 긴 토큰은
//    폭에서 잘려 다음 행 왼쪽 들여쓰기 뒤로 이어지고, 그 행은 isWrapped 가 아니다 — 종전 판정은 누른 행의 조각만 봐서 잘린
//    주소를 열고 복사했다(원준님 2026-09-19 «화면이 작아서 두세 줄로 보이면 복사나 링크 클릭이 문제»).
//    hard 이음 조건 셋 — 셋 다 맞아야 잇는다:
//    ① 앞 행이 폭을 채웠다(끝 칸 −1 까지 — 오른쪽 여백 1칸 허용. 다음 행이 넓은 글자로 시작하면 한 칸 더 — 아래 fullRow)
//    ② 앞 행 끝 덩어리가 URL 글자(ASCII)이고, 뒤 행 첫 덩어리(들여쓰기 ≤ 8칸 뒤)가 URL 글자로 **시작한다** — #6579 그 뒤에 붙은
//       조사(`…/6579에`)까지 hard:true 는 빈칸 없는 덩어리 하나로 자른다. 종전엔 덩어리 전체가 ASCII 여야 해서 한국어 답의 흔한
//       꼴(«…/p/6579에 정리했습니다»)이 좁은 창에서 줄을 넘으면 잇지 못했다(밑줄·클릭 없음, 창을 넓히면 그제야 링크).
//    ③ 그 둘을 이은 길이가 뒤 행의 글 폭(cols − 들여쓰기, 오른쪽 여백 1칸이면 그보다 1칸 짧다) 이상이다 — hard:true 는
//       **폭보다 긴 토큰만** 자른다. ③ 이 없으면 보통 줄바꿈이 우연히 폭을 꽉 채운 행(실측 흔하다)의 끝 URL 에 다음 행 첫 낱말이 붙는다.
//  · space — (#4562) 이름에 **빈칸**이 든 경로(`…/데모데이 발표덱/…`)는 Claude Code 가 그 빈칸에서 낱말 단위로 끊는다. 다음 행이
//    `발표덱/…` 으로 시작해 엉뚱한 경로가 링크가 됐다(원준님 10-05 «파일 경로 클릭해도 안되는데?»). 빈칸 한 칸으로 잇는 조건:
//    ① 앞 행이 **시작이 분명한 경로의 앞부분**(`/…` · `~/…` · `project/<번호>/…`)으로 끝났다(확장자로 끝났어도 무해하다 —
//       뒤에 붙은 낱말은 pathMatches 가 확장자에서 끊거나 따로 읽는다)
//    ② 다음 행 첫 낱말(들여쓰기 ≤ 8칸 뒤)이 앞 행에 안 들어갔을 만큼 길다 — 낱말 줄바꿈이 일어난 자리다.
//  · #6579 세 행 이상에 걸친 경로 — 가운데 행은 들여쓰기 뒤가 통째로 경로의 중간 조각이라 그 행만 봐서는 경로의 시작이 없다.
//    앞 행이 빈칸 없이 이어진 조각이면 그 앞 행들까지 이은 끝 낱말(lastWord)에서 경로의 시작을 찾는다.
export function joinRows(rows: string[], soft: boolean[], row: number, cols: number): { text: string; segs: { row: number; at: number; cut: number; len: number }[]; seams: number[] } {
  const URL_HEAD = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;
  const LEAD = /^( {0,8})(\S+)/;   // 이어지는 행의 들여쓰기와 첫 덩어리
  const trimEnd = (s: string): string => (s || '').replace(/ +$/, '');
  //  lastWord 가 앞 행들의 이음을 되묻는다(늘 더 위 행으로만) — 한 번 잰 행은 기억한다.
  const memo = new Map<number, 'soft' | 'hard' | 'space' | null>();
  const joinKind = (i: number): 'soft' | 'hard' | 'space' | null => {   // i 행이 i-1 행에 이어지나
    if (i <= 0 || i >= rows.length) return null;
    if (soft[i]) return 'soft';
    if (!memo.has(i)) memo.set(i, urlJoin(i) || pathJoin(i));
    return memo.get(i)!;
  };
  //  앞 행이 폭을 채웠나 — 넓은 글자(한글)는 끝 한 칸에 들어가지 못하고 다음 행으로 넘어가므로, 다음 행이 넓은 글자로 시작하면
  //   앞 행은 한 칸 덜 차 있다(오른쪽 여백 1칸과 겹치면 두 칸).
  const fullRow = (i: number): boolean => {
    const wideNext = /^ {0,8}[^ \u0000]\u0000/.test(rows[i] || '');
    return trimEnd(rows[i - 1]).length >= cols - 1 - (wideNext ? 1 : 0);
  };
  //  #6579 빈칸에서 끊긴 자리 — wrap-ansi `trim:false` 는 앞 행이 폭을 꽉 채우면 사이 빈칸을 **다음 행 맨 앞**에 둔다. 그래서 다음 행은
  //   앞 행의 글 시작 칸(들여쓰기 · `● ` `- ` `1. ` `⎿ ` 같은 머리표 뒤)보다 한 칸 더 들어가 있다. 낱말을 자른 행은 글 시작 칸에 바로
  //   이어지므로 이 행은 hard 이음이 아니다(꽉 찬 행 끝의 링크에 다음 낱말 `PR을` 이 붙던 오탐). 앞 행이 들여쓰기도 머리표도 없이
  //   0칸에서 시작하면 글 시작 칸을 알 수 없으니 이 판정은 하지 않는다.
  const MARK = /^( *)(?:(?:[●⏺•◦▪▸›>*+\-⎿]|\d{1,3}[.)])\u0000? +)?/;
  const spaceBreak = (i: number, indent: number): boolean => {
    const at = MARK.exec(rows[i - 1] || '')![0].length;
    return at > 0 && indent > at;
  };
  const urlJoin = (i: number): 'hard' | null => {
    const a = trimEnd(rows[i - 1]);
    if (!fullRow(i)) return null;                                           // ①
    const tail = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.exec(a)?.[0] || '';
    const m = LEAD.exec(rows[i] || '');
    if (!tail || !m || !URL_HEAD.test(m[2]) || spaceBreak(i, m[1].length)) return null;   // ②
    //  ③ 의 길이는 **빈칸 없는 덩어리 전체**다 — `프로젝트(https://…)에서` 는 앞의 한글까지 한 낱말로 잘린다(앞 행들에 걸쳤으면 그것까지).
    return lastWord(i - 1).length + m[2].length >= cols - m[1].length ? 'hard' : null;   // ③
  };
  //  i 행까지 이은 글의 끝 낱말 — 행 안에 빈칸이 없고(들여쓰기 뒤 통째로 한 덩어리) 앞 행에 빈칸 없이 이어졌으면 앞 행 끝 낱말과 붙인다.
  const lastWord = (i: number, depth = 0): string => {
    const r = trimEnd(rows[i]);
    const tok = /\S*$/.exec(r)![0];
    if (depth >= 12 || tok.length !== r.replace(/^ +/, '').length) return tok;
    const k = joinKind(i);
    return k === 'hard' || k === 'soft' ? lastWord(i - 1, depth + 1) + tok : tok;
  };
  //  (#4562) 경로 앞부분으로 끝난 행 — 한 낱말이 폭보다 길어 잘렸으면(한글이 든 긴 경로) 빈칸 없이, 아니면 빈칸에서 끊긴 것.
  const pathJoin = (i: number): 'hard' | 'space' | null => {
    const a = trimEnd(rows[i - 1]);
    const word = lastWord(i - 1);
    const head = /(?:^|[:=(*→「『"'`])((?:\/|~\/|project\/\d+\/|[A-Za-z]:[\\/])\S*)$/.exec(word)?.[1] || '';   // #5650 윈도우 드라이브도
    const nw = LEAD.exec(rows[i] || '');
    //  URL 이 든 낱말(`https://…` 의 `:` 뒤도 `/` 로 시작한다)은 URL 이음(urlJoin)의 몫이다.
    if (!head || word.includes('://') || !nw) return null;   // ① (`/clear` 같은 명령 뒤에 이어 붙어도 pathMatches 가 경로로 안 읽는다)
    // Codex는 경로 자체가 한 행보다 짧아도, 앞의 설명 뒤 남은 폭에서 경로를 자른다.
    const complete = pathLinkTarget(head.replace(/\u0000/g, ''));
    //  확장자 안에서 잘렸을 수 있다(`.pa|tch`) — 다음 행이 짧은 영숫자 조각(뒤에 닫는 괄호·문장부호·조사가 붙어도 — `tch에`)이면
    //   빈칸 없이 잇는다.
    const extTail = /^[A-Za-z0-9]{1,9}[)\]」』,;:!?.]*(?:[\u3131-\u318E\uAC00-\uD7A3]|$)/.test(nw[2]);
    if (fullRow(i) && (!complete || extTail) && !spaceBreak(i, nw[1].length)) return 'hard';
    return a.length + 1 + nw[2].length > cols - 1 ? 'space' : null;                                     // ② 낱말 줄바꿈
  };
  let top = row;
  for (let g = 0; g < 12 && joinKind(top); g++) top--;
  let text = '';
  const seams: number[] = [];
  const segs: { row: number; at: number; cut: number; len: number }[] = [];
  for (let i = top; i < rows.length && i - top < 24; i++) {
    const kind = i === top ? 'first' : joinKind(i);
    if (!kind) break;
    let r = trimEnd(rows[i]);
    let cut = 0;
    if (kind === 'hard' || kind === 'space') { cut = r.length - r.replace(/^ +/, '').length; r = r.slice(cut); }
    if (kind === 'space') text += ' ';   // 끊긴 자리의 빈칸 — 어느 행의 칸도 아니다(segs 밖)
    if (kind === 'hard' && pathJoin(i) === 'hard' && !urlJoin(i)) seams.push(text.length);
    // soft 로 이어지는 행은 폭까지 채운다(빈 칸도 그 줄의 글이다) — hard 조각은 사이에 빈칸 없이 붙는다.
    const piece = joinKind(i + 1) === 'soft' ? r.padEnd(cols - cut) : r;
    segs.push({ row: i, at: text.length, cut, len: piece.length });
    text += piece;
  }
  return { text, segs, seams };
}

/** 줄 경계에서만 빈칸 후보를 만든다. 파일 이름에 실제로 적힌 빈칸은 건드리지 않는다. */
function rowLinkMatches(text: string, seams: number[]): ReturnType<typeof linkMatches> {
  const links = linkMatches(text);
  for (const m of links) {
    const target = pathLinkTarget(m.url);
    if (target?.kind !== 'project') continue;
    const cuts = seams.filter((s) => s > m.start && s < m.end);
    if (!cuts.length) { wrappedPathAlts.delete(m.url); continue; }
    // 3개 경계까지 모든 조합(최대 8개). 더 길어 판별할 수 없으면 추측해서 열지 않는다.
    const positions = cuts.map((s) => text.slice(m.start, s).replace(/\u0000/g, '').length);
    let alts = [m.url];
    if (positions.length <= 3) {
      for (const at of positions.reverse()) {
        alts = alts.flatMap((p) => [p, p.slice(0, at) + ' ' + p.slice(at)]);
        // .m|d처럼 확장자 안에서 끊겼을 수도, 완성된 파일 뒤의 새 문장일 수도 있다.
        const prefix = m.url.slice(0, at);
        if (pathLinkTarget(prefix)) alts.push(prefix);
      }
      alts = alts.filter((p) => pathLinkTarget(p)?.kind === 'project');
    } else alts = [];
    if (wrappedPathAlts.size > 64) wrappedPathAlts.clear();
    wrappedPathAlts.set(m.url, alts);
  }
  return links;
}

// (순수 — 테스트 대상) 화면의 (row, col) 칸에 걸친 URL. 없으면 null.
export function urlAtCell(rows: string[], soft: boolean[], row: number, col: number, cols: number): string | null {
  const { text, segs, seams } = joinRows(rows, soft, row, cols);
  const seg = segs.find((g) => g.row === row);
  if (!seg || col < seg.cut) return null;
  const at = seg.at + col - seg.cut;
  const m = rowLinkMatches(text.padEnd(at + 1), seams).find((x) => at >= x.start && at < x.end);
  return m ? m.url : null;
}

// (순수 — 테스트 대상) 그 행에 걸치는 링크들의 **범위** — 호버 밑줄용(#4083 원준님 «밑줄이 한 줄만 그어진다»).
//  xterm 의 web-links 애드온은 한 행씩(그리고 isWrapped 만) 보므로 쪼개진 링크의 첫 조각에만 밑줄이 그어졌다.
//  칸 범위는 [startCol, endCol) — 행이 다르면 여러 행에 걸친 한 링크다.
export function urlSpansAt(rows: string[], soft: boolean[], row: number, cols: number): { url: string; startRow: number; startCol: number; endRow: number; endCol: number }[] {
  const { text, segs, seams } = joinRows(rows, soft, row, cols);
  const back = (idx: number): { row: number; col: number } | null => {
    const g = segs.find((x) => idx >= x.at && idx < x.at + x.len);
    return g ? { row: g.row, col: idx - g.at + g.cut } : null;
  };
  const out: { url: string; startRow: number; startCol: number; endRow: number; endCol: number }[] = [];
  for (const m of rowLinkMatches(text, seams)) {
    const s = back(m.start), e = back(m.end - 1);
    if (!s || !e) continue;
    if (row < s.row || row > e.row) continue;            // 이 행에 안 걸치면 이 행의 링크가 아니다
    out.push({ url: m.url, startRow: s.row, startCol: s.col, endRow: e.row, endCol: e.col + 1 });
  }
  return out;
}

// (순수 — 테스트 대상) 창 안 범위 → xterm 링크 범위. xterm 은 **버퍼 절대 줄(1-기준)** 과 **끝 칸 포함(1-기준)** 으로 받는다
//  (vendored addon-web-links 0.11 의 computeLink 와 같은 규약: start {x: 0기준+1}, end {x: 0기준 끝(배타)} ).
export function spanToRange(span: { startRow: number; startCol: number; endRow: number; endCol: number }, fromAbs: number): { start: { x: number; y: number }; end: { x: number; y: number } } {
  return {
    start: { x: span.startCol + 1, y: fromAbs + span.startRow + 1 },
    end: { x: span.endCol, y: fromAbs + span.endRow + 1 },
  };
}

export function openLinkFromTerminal(uri: string): void {
  //  파일 경로(#4562) — 곁칸의 자료·뷰어로. OSC 8 의 file:// 도 같은 길(하네스가 경로를 하이퍼링크로 심어 오는 판).
  //  지식 이름(#4562) — 있다고 확인된 것만 여기 온다(linkMatches).
  if (isKnowledgeLink(uri)) { openKnowledgeFromTerminal(uri); return; }
  //  스킴 없는 OSC 8 주소(`#anchor` · `/foo`)는 경로가 아니면 종전 길로 간다.
  if (isPathLink(uri) && pathLinkTarget(uri)) { openPathFromTerminal(uri); return; }
  if (/^file:\/\//i.test(uri)) {
    let p = '';
    try { p = decodeURIComponent(new URL(uri).pathname); } catch (_) { /* 깨진 주소 */ }
    if (p && pathLinkTarget(p)) { openPathFromTerminal(p); return; }
  }
  //  #5583 우리 화면의 **자료** 링크(원준 2026-11-22 «자료를 링크로 줄 때 새 탭에서 열려서 세션이랑 한 번에 보기 힘듦 — 경로로 주는 것
  //   눌렀을 때처럼 곁칸에서»). 프로젝트 자료 파일(#/f?root=shared&path=project/<번호>/…)은 경로와 **같은 길**([자료] + 뷰어 탭),
  //   그 밖의 자료 보기·지식(#/k/)은 곁칸 웹 칸에. 아래 linkOpenTarget 의 «우리 화면 링크 = 새 탭»(#4083)보다 먼저 선다 —
  //   그 규칙은 프로젝트·세션처럼 «옮겨 갈 화면» 의 것으로 남는다.
  const pane = uiPaneLink(uri, location.href);
  if (pane && pane.kind === 'file' && pathLinkTarget(pane.path)) { openPathFromTerminal(pane.path); return; }
  if (pane) { postToPane(pane.url); return; }
  try {
    const u = new URL(uri, location.href);
    const where = linkTargetHere(uri);
    if (where === 'shell') {
      window.parent.location.hash = u.hash;   // 같은 출처 부모(셸) — 교차 출처면 아래 catch 로
      return;
    }
    // 곁칸 — 셸이 이 알림을 받아 웹 칸을 켜고 주소를 싣는다.
    //  ⚠ 부모가 안 듣는 판(구 셸·단독 페이지)에서는 아무 일도 안 일어나면 안 되므로, 셸이 받았다고
    //   답하지 않으면 잠시 뒤 새 탭으로 떨어진다.
    if (where === 'pane') { postToPane(u.href); return; }
  } catch (_) { /* URL 파싱·부모 접근 실패 — 새 창 폴백 */ }
  window.open(uri, '_blank', 'noopener');
}
// 경로 링크 열기(#4562) — 셸이 곁칸에 [자료] 탭을 세우고 그 파일을 뷰어 탭으로 편다(panes.ts onMsg 'lively:open-file-in-pane').
//  ⚠ 열 수 있나는 **셸이 정한다**(그 곁칸이 어느 프로젝트의 것인지는 셸만 안다) — 셸이 못 연다고 답하거나(handled:false)
//   답이 없으면(구 셸·단독 페이지) 여기서 떨어진다: 프로젝트 자료는 공유 폴더 뷰어(#/f)로, 세션 파일은 안내만.
// (순수 — 테스트 대상) 트래킹 pane(Claude Code TUI)에서 이 클릭으로 열 링크. 세션 폴더 기준 상대 경로(#4562)는 짐작이라
//  **맨클릭**은 TUI 에 돌려준다(Claude Code 의 선택지 줄에 `src/a.ts` 같은 이름이 흔하다) — ⌘/Ctrl+클릭이면 연다.
//  URL 과 `project/<번호>/` 가 든 경로는 증거가 있으니 맨클릭으로도 연다.
export function bareClickLink(link: string | null, modifier: boolean): string | null {
  if (!link || modifier) return link;
  return isPathLink(link) && pathLinkTarget(link)?.kind === 'session' ? null : link;
}
//  같은 경로를 연달아 누르면(더블클릭) 답을 기다리는 동안 두 번째는 버린다 — 둘 다 폴백하면 새 탭이 둘 뜬다(리뷰 지적).
const pathOpening = new Set<string>();
let pathOpenGeneration = 0;
export function openPathFromTerminal(p: string): void {
  if (pathOpening.has(p)) return;
  const generation = ++pathOpenGeneration;
  const alts = wrappedPathAlts.get(p);
  if (alts) {
    pathOpening.add(p);
    void probeWrappedPath(alts).then(({ path: found, verdict }) => {
      pathOpening.delete(p);
      if (generation !== pathOpenGeneration) return;
      if (found) openExactPathFromTerminal(found);
      //  후보가 **전부 없다**는 «어느 것인지 모르겠다» 가 아니라 «서버에 아직 없다» 다(#5952 — 세션이 만든 파일이 올라오지 않은
      //   것을 «하나로 확인하지 못했어요» 로 알려 사람이 까닭을 알 수 없었다).
      else toast(verdict === 'none' ? '이 파일은 서버에 올라와 있지 않습니다. AI의 답이 끝난 뒤에도 열리지 않으면 AI에게 파일이 올라갔는지 물어보세요.' : '파일을 하나로 확인하지 못했습니다. 자료에서 파일을 선택해 주세요.', true);
    });
    return;
  }
  openExactPathFromTerminal(p);
}

/** 후보가 하나만 실제로 존재할 때 연다. 권한 거절·통신 실패·동명이면 다른 파일을 추측하지 않는다. */
export async function resolveWrappedPath(alts: string[]): Promise<string | null> {
  return (await probeWrappedPath(alts)).path;
}
/** 후보들을 서버에 물어 본 결론 — one(하나만 있다 → path) · none(전부 없다 = 서버에 아직 없는 파일) · many(여럿 있다) ·
 *  unknown(확인하지 못한 후보가 있다 · 물어볼 수 없는 후보다). path 는 one 일 때만 찬다. */
export async function probeWrappedPath(alts: string[]): Promise<{ path: string | null; verdict: 'one' | 'none' | 'many' | 'unknown' }> {
  const unknown = { path: null, verdict: 'unknown' as const };
  if (!alts.length || alts.length > 8) return unknown;
  const candidates = new Map<string, { p: string; id: number; rel: string }>();
  for (const p of alts) {
    const t = pathLinkTarget(p);
    if (t?.kind !== 'project') return unknown;
    // 노드의 절대 경로 앞부분이 달라도 프로젝트 번호와 상대 경로가 같으면 같은 파일이다.
    const key = JSON.stringify([t.id, t.rel]);
    if (!candidates.has(key)) candidates.set(key, { p, id: t.id, rel: t.rel });
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 2000);
  try {
    const found = await Promise.all([...candidates.values()].map(async ({ p, id, rel }) => {
      try {
        const r = await fetchAuth('/api/ui/v6/projects/' + id + '/file?path=' + encodeURIComponent(rel) + '&download=1', { method: 'HEAD', cache: 'no-store', signal: ctrl.signal });
        return { p, status: r.status };
      } catch (_) { return { p, status: 0 }; }
    }));
    // 확인 못 한 후보가 남으면 유일하다고 말할 수 없다.
    if (found.some((r) => r.status !== 200 && r.status !== 404)) return unknown;
    const hits = found.filter((r) => r.status === 200);
    if (hits.length === 1) return { path: hits[0].p, verdict: 'one' };
    return { path: null, verdict: hits.length ? 'many' : 'none' };
  } finally { window.clearTimeout(timer); }
}

function openExactPathFromTerminal(p: string): void {
  const t = pathLinkTarget(p);
  if (!t || pathOpening.has(p)) return;
  //  #5583 — 셸이 못 여는 프로젝트 자료(이 곁칸의 프로젝트가 아님)는 새 탭이 아니라 **곁칸 웹 칸**에 자료 보기(#/f)를 싣는다.
  //   ⚠ openLinkFromTerminal 로 돌려보내면 안 된다 — 그 #/f 링크가 다시 여기로 와서(uiPaneLink → file) 끝없이 돈다.
  //   셸이 없으면(단독 화면) postToPane 이 곧바로 새 탭으로 연다.
  const fallback = (): void => {
    if (t.kind === 'project') {
      const ui = location.origin + location.pathname.replace(/terminal(?:-grid)?\.html$/, '');
      postToPane(ui + '#/f?root=shared&path=' + encodeURIComponent('project/' + t.id + '/' + t.rel));
    } else toast('세션 화면에서 열 수 있습니다. 이 경로는 세션 폴더를 기준으로 합니다.');
  };
  if (window.parent === window) { fallback(); return; }
  pathOpening.add(p);
  //  답이 오면 그 답을 따르고, 400ms 안에 안 오면 폴백한다. 폴백한 뒤 늦게 온 답은 **버린다**(이미 열었다) — 그래서 듣기는
  //   잠시 더 남겨 둔다(늦은 답이 다음 클릭의 답으로 읽히지 않게).
  let settled = false;
  const settle = (handled: boolean): void => {
    if (settled) return;
    settled = true;
    pathOpening.delete(p);
    if (!handled) fallback();
  };
  const ack = (e: MessageEvent): void => {
    if (e.origin !== location.origin || e.source !== window.parent) return;   // 부모(셸)의 답만
    if (!e.data || e.data.type !== 'lively:open-file-in-pane:ok' || e.data.path !== p) return;
    settle(!!e.data.handled);
  };
  window.addEventListener('message', ack);
  //  후보(빈칸 앞 낱말을 붙인 상대 경로 — pathMatches 머리말)는 긴 것 먼저, 화면에 그어진 경로는 맨 끝. 셸이 있는 것을 고른다.
  const cands = [...(pathAltsMemo.get(p) || []), p].map((x) => ({ path: x, target: pathLinkTarget(x) })).filter((c) => c.target);
  try { window.parent.postMessage({ type: 'lively:open-file-in-pane', path: p, target: t, sid: SESSION_ID, cands }, location.origin); } catch (_) { /* 부모 없음 — 아래 폴백 */ }
  window.setTimeout(() => settle(false), 400);
  window.setTimeout(() => window.removeEventListener('message', ack), 5000);
}
declare const CanvasAddon: any;
// 빌드 스탬프 — 빌드 시 esbuild define 이 주입한다(scripts/build-standalone.mjs). 종전엔 손으로 고치는 상수였다.
declare const TERMJS_BUILD: string;
declare global {
  interface Window {
    Terminal?: any; FitAddon?: any; WebglAddon?: any; CanvasAddon?: any;
    livelyTermDiag?: () => string;
    livelyJumpToPrompt?: (text: string) => void;
  }
}
const TOKEN_KEY = 'lively_ui_token';
//  #4707 — 세션 대화창이 같은 키를 읽고 쓴다(web/lib/term-prefs.ts TERM_PREFS_KEY) — 패리티 시험이 맞대려고 export 한다.
export const PREFS_KEY = 'lively_term_prefs';
const SESSION_ID = new URLSearchParams(location.search).get('session') || '';
// 세션 라벨 — 입장 링크가 ?label= 로 실어 보낸다(프로젝트/팀 세션은 개인 /sessions 목록에 없어 API 폴백이 못 찾음).
const SESSION_LABEL = new URLSearchParams(location.search).get('label') || '';
// 분산 노드(#869) — 이 세션이 원격 노드에서 돌면 ?node= 로 온다. WS/REST 에 그대로 실어 게이트웨이가 릴레이.
const NODE_ID = new URLSearchParams(location.search).get('node') || '';
// #1059 — 이 페이지가 **자동 복원으로 열린** 것인지(복원이 붙여 주는 표식). 루프 차단에 쓴다:
//  복원한 세션이 곧 다시 죽으면(예: 이어받을 대화가 없어 claude 가 즉시 종료) 또 4410 이 오는데,
//  그때 다시 자동 복원하면 '복원→즉사→복원' 이 끝없이 돈다(2026-07-28 실측: 화면이 계속 새로고침).
const RESTORED = new URLSearchParams(location.search).get('restored') === '1';
// 세션 화면 안에 프레임으로 실렸나(#1744). 그렇다면 이 페이지의 **상단바·파일 탐색기는 그리지 않는다** —
//  그 기능은 세션 화면의 상단바([⋯] 메뉴)와 우패널(파일 탐색기)로 옮겨 갔다. 종전엔 상단바가 위아래로 둘이었다.
//  프레임 밖(단독 탭)은 종전 그대로 — 이 주소를 직접 여는 곳이 여럿이다(프로젝트 화면·활동 로그·me-ai 등).
const EMBED = new URLSearchParams(location.search).get('embed') === '1';
const nodeQ = (joiner) => (NODE_ID ? joiner + 'node=' + encodeURIComponent(NODE_ID) : '');

// ── 이 세션 하네스의 «화면 사실» (#4135) ───────────────────────────────────────────────
//  이 파일의 편의 기능들은 전부 «클로드 화면은 이렇게 생겼다» 는 실측 위에 서 있다 — 선택지는 숫자만으로 골라진다,
//  여러 줄 붙여넣기는 «[Pasted text +N lines]» 로 접힌다, 부팅 대화상자는 이런 문구다… 그 사실이 여기 글자로
//  박혀 있어서, codex 세션에서는 화면이 **조용히 틀린 짓**을 했다(실측 2026-09-24, codex 0.153.4):
//   · 폰 키 줄의 선택지 숫자는 codex 에선 아무것도 고르지 않았다(Enter 가 있어야 골라진다).
//   · 자동 전송은 codex 의 부팅 대화상자(신뢰·훅 검토·업데이트)를 못 알아봐 그 위에 첫 지시를 쏟았다.
//  그래서 사실을 **서버에 묻는다** — 출처는 하네스 어댑터 한 곳이다(src/terminal/harness-io/term-ui.ts).
//  ⚠ 기본값은 **종전 동작(클로드 기준)** 이다: 메타가 아직 안 왔거나 서버가 모르는 하네스면 지금까지 하던 대로 움직인다(무회귀).
//  ⚠ 기본값에 기대 **키를 먼저 보내지 않는다** — 하네스에 따라 답이 반대인 자리(선택지 Enter)는 whenTermUi 로 기다린다.
interface TermUiProfile {
  harness: string; label: string; appMouse: boolean; choiceNeedsEnter: boolean; pastePlaceholder: boolean; startDialog: RegExp;
  //  #5332 — 뜻은 src/terminal/harness-io/term-ui.ts 머리말. 구 서버가 안 주면 종전 동작(아래 기본값)이다.
  copyBridge: boolean; copySelectionKey?: 'ctrl-insert'; pasteBurst: boolean; permModes: boolean;
  /** #6787 — 없으면(구 서버 · 미실측 하네스) 묻는 창을 판정하지 않는다. */
  ask: AskRule | null;
  /** #6999 — 로그인이 없거나 끊겼을 때 화면에 남는 것. 없으면 읽지 않는다. */
  loginLost: LoginLostRule | null;
}
const TERM_UI_FALLBACK: TermUiProfile = {
  //  ⚠ 이름표의 기본값은 **'AI'** 다 — 서버가 이름을 안 주면(구서버·셸 세션) «클로드» 라고 단언하지 않는다.
  //   나머지 기본값은 종전 동작(클로드 화면)이다(무회귀).
  harness: '', label: 'AI', appMouse: true, choiceNeedsEnter: false, pastePlaceholder: true,
  startDialog: /trust (this|the) folder|Do you trust|Enter to confirm|❯\s*1\.\s|\bNo, exit\b|Bypass Permissions mode|accept the risk/i,
  copyBridge: true, pasteBurst: false, permModes: true, ask: null, loginLost: null,
};
let TERM_UI: TermUiProfile = TERM_UI_FALLBACK;
let termUiDone = false;
const termUiWaiters: (() => void)[] = [];
/** 메타 응답(서버)이 실어 준 화면 사실을 받는다. 못 받으면(구서버·모르는 하네스) 종전 기본값 그대로 간다. */
function applyTermUi(meta) {
  const wasCodex = TERM_UI.harness === 'codex';
  try {
    const t = meta && meta.termUi;
    if (t) {
      TERM_UI = {
        harness: String(meta.harness || ''),
        label: String(meta.harnessLabel || TERM_UI_FALLBACK.label),
        appMouse: !!t.appMouse, choiceNeedsEnter: !!t.choiceNeedsEnter, pastePlaceholder: !!t.pastePlaceholder,
        //  필드가 없으면(구 서버) 종전 동작 — 다리·모드 단추는 있던 대로, 맨 글 붙여넣기도 그대로.
        copyBridge: t.copyBridge === undefined ? true : !!t.copyBridge,
        copySelectionKey: t.copySelectionKey === 'ctrl-insert' ? t.copySelectionKey : undefined,
        pasteBurst: !!t.pasteBurst,
        permModes: t.permModes === undefined ? true : !!t.permModes,
        ask: askRuleOf(t.ask),
        loginLost: loginLostRuleOf(t.loginLost),
        //  정규식은 source 만 온다(플래그는 여기서 'i' 로 고정) — 서버가 만든 글자를 그대로 컴파일한다.
        //  못 읽는 글자가 오면(구·신 버전 엇갈림) 기본값을 쓴다 — 화면이 죽는 것보다 종전 동작이 낫다.
        startDialog: t.startDialog ? new RegExp(t.startDialog, 'i') : TERM_UI_FALLBACK.startDialog,
      };
    }
  } catch (_) { /* 종전 기본값 유지 */ }
  termUiDone = true;
  // 보통 xterm 이 먼저 뜬다. 세션 종류가 정해진 시점에 자동 테마를 다시 해석한다.
  if (wasCodex !== (TERM_UI.harness === 'codex') && term?.options) syncAppTheme(false);
  paintTermUiDeps();
  if (TERM_UI.harness === 'codex' && questionBar) scheduleScan();
  askTick?.(); loginTick?.();   // 규칙이 화면보다 늦게 왔다 — 이미 그려진 화면을 지금 읽는다
  while (termUiWaiters.length) { const f = termUiWaiters.shift(); try { f && f(); } catch (_) { /* noop */ } }
}
/** 화면 사실에 매인 화면 조각을 다시 칠한다 — 메타보다 먼저 그려진 조각(폰 글쇠 줄)이 있다.
 *  #5332 — codex 엔 클로드의 Shift+Tab 권한 모드가 없다: «모드» 단추를 누르면 ⇧Tab 이 codex 로 가서 엉뚱한 일을 했다. */
function paintTermUiDeps(): void {
  try { if (mmodeKey) mmodeKey.hidden = !TERM_UI.permModes; } catch (_) { /* noop */ }
}
/** 화면 사실이 정해진 뒤에 한다 — 하네스마다 답이 **반대**인 자리(선택지 Enter 유무)가 그 전에 움직이면 안 된다. */
function whenTermUi(fn: () => void) { if (termUiDone) fn(); else termUiWaiters.push(fn); }

// 모든 라틴 글꼴 뒤에 자체호스팅 'D2Coding'(public/fonts, OFL)을 한글 폴백으로 둔다 →
// 어떤 글꼴을 골라도 한글은 D2Coding 으로 또렷하게 렌더된다(#279 한글 가독성). @font-face=terminal.html.
//  #4707 — 세션 대화창도 이 목록·아래 THEMES 를 그대로 쓴다(web/lib/term-prefs.ts 의 사본). 둘이 갈라지지 않게
//   scripts/term-prefs-parity.test.mjs 가 이 모듈의 값과 맞대어 잠근다 — 그래서 export 한다.
export const FONTS = [
  { v: "'JetBrains Mono', 'D2Coding', monospace", label: 'JetBrains Mono' },
  { v: "'D2Coding', monospace", label: 'D2Coding · 한글 코딩' },
  { v: "'Fira Code', 'D2Coding', monospace", label: 'Fira Code' },
  { v: "'Source Code Pro', 'D2Coding', monospace", label: 'Source Code Pro' },
  { v: "'IBM Plex Mono', 'D2Coding', monospace", label: 'IBM Plex Mono' },
  { v: "'Roboto Mono', 'D2Coding', monospace", label: 'Roboto Mono' },
  { v: "Menlo, 'D2Coding', monospace", label: 'Menlo' },
  { v: "'SF Mono', SFMono-Regular, 'D2Coding', monospace", label: 'SF Mono' },
  { v: "Monaco, 'D2Coding', monospace", label: 'Monaco' },
  { v: "Consolas, 'D2Coding', monospace", label: 'Consolas' },
];
// ── 테마 ────────────────────────────────────────────────────────────────────
// 기본은 **앱 테마 따름(auto)** 이다(#1683). 웹 앱이 라이트/다크를 바꾸면 터미널도 같이 바뀐다 —
//  같은 출처의 localStorage['lv:theme'] 를 보고(앱과 같은 키·같은 규칙: 값 없음 = 시스템 따름),
//  storage 이벤트로 즉시 따라간다(다른 탭이든, 앱 안 iframe 이든 같은 출처면 온다).
//  Dracula·Nord 처럼 이름 있는 테마를 고르면 그 순간 sync 를 벗어난다(사람이 정한 게 이긴다).
//
// auto 의 색은 **앱 팔레트에서 따왔다** — 배경은 앱의 --bg(다크 #111726 / 라이트 #FFFFFF), 글자는 --ink.
//  ANSI 16색도 브랜드 계열로 맞추되 각 배경 위에서 4.5:1 이상을 실측해 정했다(저휘도 모니터 가독).
//  예외는 ANSI black 하나 — 다크 배경 위에서 흐린 게 맞다(그 슬롯의 뜻이 '가장 어두운 색'이다).
const ANSI_DARK = {
  black: '#2B3549', red: '#F07E7E', green: '#3ACDA0', yellow: '#F0A32B',
  blue: '#6E9AF8', magenta: '#A29AE8', cyan: '#3EC4C6', white: '#B0BDD5',
  brightBlack: '#74839F', brightRed: '#F6B3AB', brightGreen: '#43E5B0', brightYellow: '#F0C97E',
  brightBlue: '#8FB2FA', brightMagenta: '#C0B8FF', brightCyan: '#6FE0E2', brightWhite: '#EAF0FA',
};
const ANSI_LIGHT = {
  black: '#15233B', red: '#C7443F', green: '#0F7A5F', yellow: '#8A5A00',
  blue: '#2453C7', magenta: '#6C4FB8', cyan: '#0E6E70', white: '#5A6B85',
  brightBlack: '#64728A', brightRed: '#B84E44', brightGreen: '#0A805F', brightYellow: '#6B4E00',
  brightBlue: '#2D6BF0', brightMagenta: '#5B4FA8', brightCyan: '#12797B', brightWhite: '#15233B',
};
export const APP_DARK = Object.assign({ background: '#111726', foreground: '#EAF0FA', cursor: '#43E5B0', selectionBackground: '#2B3B5C' }, ANSI_DARK);
export const APP_LIGHT = Object.assign({ background: '#FFFFFF', foreground: '#15233B', cursor: '#2D6BF0', selectionBackground: '#CFE0F7' }, ANSI_LIGHT);

// 이름 있는 테마도 **ANSI 16색을 전부 준다.** 종전엔 background·foreground·cursor·selection 넷만 줬는데,
//  xterm 은 빠진 슬롯을 자기 기본 팔레트(우분투 계열)로 채운다 — 그 색들은 이 테마들의 배경을 전제로 고른 게
//  아니라서 대비가 무너진다. 실측(Solarized 배경 #002b36 위): brightBlack 2.05:1 · blue 2.53:1 · magenta 2.28:1.
//  하네스가 회색·파랑 계열로 찍는 보조 출력이 배경에 묻혀 읽히지 않는다(2026-09 사용자 보고).
//  이름 붙은 네 테마(dracula·solarized·nord·github)는 그 테마의 **공식 값**을 쓴다 — 저대비 슬롯이 있어도
//  그건 그 테마의 정체성이라 임의로 바꾸지 않는다. 대비가 필요한 사람은 값을 손대는 대신 고대비 변형을 고른다.
//  일반명 테마(dark·light)는 공식 스펙이 없으니 앱 팔레트(ANSI_DARK/ANSI_LIGHT)를 그대로 쓴다.
const ANSI_SOLARIZED = {
  black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
  blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
  // ⚠ brightBlack 만 공식값(base03 #002b36)이 아니다. 공식대로면 이 슬롯이 **배경색과 같은 색**이라
  //  그 색으로 찍힌 글자가 통째로 사라진다 — xterm 기본 팔레트로 떨어지던 종전(2.05:1)보다도 나쁘다.
  //  «안 보이는 글자» 를 의도하는 사용자는 없으므로 같은 팔레트 안에서 한 단계만 올린다(base01, 2.79:1).
  //  그 결과 brightGreen(공식이 base01 을 배정한 슬롯)과 같은 색이 된다. Solarized 는 bright 넷에 회색
  //  계단(base01·base00·base0·base1)을 몰아넣은 설계라 겹치지 않는 자리가 팔레트 안에 없다 — 두 슬롯이
  //  같아 보이는 쪽이, 한 슬롯이 아예 안 보이는 쪽보다 낫다고 보고 겹침을 받아들인다.
  brightBlack: '#586e75', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
  brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
};
// Solarized 고대비 — 배경·전경 계열은 그대로 두고 ANSI 슬롯만 #002b36 위에서 4.5:1 이상으로 올렸다(black 은 예외:
//  그 슬롯의 뜻이 '가장 어두운 색'이다). 공식 팔레트는 bright 셋을 base01/base00 회색으로 쓰는데(brightBlack 은
//  아예 배경색과 같다) 하네스의 dim 출력이 거기 얹히면 안 보인다 — 그 세 슬롯은 여기서 슬롯 뜻대로 되돌렸다.
const ANSI_SOLARIZED_HC = {
  black: '#073642', red: '#e8736f', green: '#8fa60b', yellow: '#b58900',
  blue: '#3f9fe0', magenta: '#e06ba3', cyan: '#2aa198', white: '#eee8d5',
  brightBlack: '#8c9fa3', brightRed: '#f08a72', brightGreen: '#a8c23a', brightYellow: '#d4b429',
  brightBlue: '#79b8e8', brightMagenta: '#b79ae0', brightCyan: '#7fd4cd', brightWhite: '#fdf6e3',
};
const ANSI_DRACULA = {
  black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
  blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
  brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5',
  brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
};
const ANSI_NORD = {
  black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b',
  blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
  brightBlack: '#4c566a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b',
  brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4',
};
const ANSI_GITHUB = {
  black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#4d2d00',
  blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
  brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01',
  brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
};

export const THEMES = {
  auto:         { name: '앱 테마 따름', auto: true },
  dark:         { name: '다크', dark: true,  theme: Object.assign({ background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selectionBackground: '#585b70' }, ANSI_DARK) },
  light:        { name: '라이트', dark: false, theme: Object.assign({ background: '#fdfdfd', foreground: '#2a2a2a', cursor: '#5566ff', selectionBackground: '#cfe3ff' }, ANSI_LIGHT) },
  dracula:      { name: 'Dracula', dark: true, theme: Object.assign({ background: '#282a36', foreground: '#f8f8f2', cursor: '#ff79c6', selectionBackground: '#44475a' }, ANSI_DRACULA) },
  solarized:    { name: 'Solarized Dark', dark: true, theme: Object.assign({ background: '#002b36', foreground: '#93a1a1', cursor: '#cb4b16', selectionBackground: '#073642' }, ANSI_SOLARIZED) },
  'solarized-hc': { name: 'Solarized Dark (고대비)', dark: true, theme: Object.assign({ background: '#002b36', foreground: '#c5d1d1', cursor: '#e8965a', selectionBackground: '#0d4453' }, ANSI_SOLARIZED_HC) },
  nord:         { name: 'Nord', dark: true, theme: Object.assign({ background: '#2e3440', foreground: '#d8dee9', cursor: '#88c0d0', selectionBackground: '#434c5e' }, ANSI_NORD) },
  github:       { name: 'GitHub Light', dark: false, theme: Object.assign({ background: '#ffffff', foreground: '#24292f', cursor: '#0969da', selectionBackground: '#b6e3ff' }, ANSI_GITHUB) },
};

/** 앱이 지금 보고 있는 테마 — web/theme.ts 와 같은 키·같은 규칙(없음 = 시스템 따름). */
function appIsDark() {
  try {
    const p = localStorage.getItem('lv:theme');
    if (p === 'dark') return true;
    if (p === 'light') return false;
  } catch (_) { /* 스토리지 차단 */ }
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
/** 테마 키 → xterm 에 실을 실제 색 묶음. auto 는 호출 시점의 앱 테마로 해석된다. */
export function resolveTheme(key) {
  const t = THEMES[key] || THEMES.auto;
  if (t.auto && TERM_UI.harness === 'codex' && !glassOn) return codexTheme(appIsDark());
  if (t.auto) return appIsDark() ? APP_DARK : APP_LIGHT;
  return t.theme;
}
function themeName(key: string, name: string): string {
  return key === 'auto' && TERM_UI.harness === 'codex' ? CODEX_AUTO_NAME : name;
}
function minContrast(key: string): number {
  return TERM_UI.harness === 'codex' && (THEMES[key] || THEMES.auto).auto ? 4.5 : 1;
}
// xterm 5.5 는 SGR 2(흐린 글씨)를 원래 글자색의 50% 불투명도로 그린다. 흰 바탕에선
// 검정도 이때 3.95:1 이하다. 기본색끼리의 조합만 대화 화면과 같은 보조색으로 그리게 한다.
// 테마를 바꾸면 xterm 이 이 캐시를 비운다. 버전이 달라지면 공개 대비 옵션만 적용한다.
function applyTermContrast(key: string): void {
  if (!term?.options) return;
  const ratio = minContrast(key);
  if (term.options.minimumContrastRatio !== ratio) term.options.minimumContrastRatio = ratio;
  if (ratio === 1 || glassOn) return;
  const colors = term._core?._themeService?.colors;
  const cache = colors?.halfContrastCache;
  const dim = colors?.ansi?.[8];
  if (!cache?.setColor || !dim || !colors.background || !colors.foreground) return;
  cache.setColor(1 << 27, 0, dim); // WebGL · Canvas — 배경의 DIM 비트, 기본 글자색
  cache.setColor(colors.background.rgba, colors.foreground.rgba, dim); // DOM
}
// ── 비침(원준 2026-09-30) ─────────────────────────────────────────────────────
//  세션이 사이드바 위에 뜬 카드일 때 부모(v2/side-card.ts)가 {cmd:'glass', on} 을 보낸다. 켜지면 xterm 바탕을 비워
//  카드의 반투명 바탕과 그 뒤의 흐린 사이드바가 보이게 한다. 바탕을 칠할지는 카드가 정한다(또렷할 땐 카드가 불투명).
//  ⚠ 바탕은 **색은 그대로, 알파만 0** 으로 비운다 — xterm 은 이 값으로 OSC 11(배경색 질의)에 답한다. rgba(0,0,0,0) 으로
//   비우면 그 사이 새로 뜬 TUI 가 «배경이 검다» 로 읽고 어두운 테마를 고른다.
//  ⚠ 캔버스·WebGL 은 allowTransparency 를 켜야 바탕을 비운다. 켜 두면 글자가 회색조 안티에일리어싱으로 그려져서
//   카드일 때만 켠다.
//  ⚠ 비치는 동안은 **앱 테마의 색**(APP_LIGHT/APP_DARK)을 쓴다(리뷰 지적). 뒤에 비치는 것은 앱이다 — Dracula 같은
//   이름 있는 테마의 흰 글씨를 밝은 앱 위 반투명 카드에 올리면 읽히지 않는다. 문서의 color-scheme 도 앱을 따른다.
//   터미널 테마(data-theme)를 따르면 밝기가 앱과 다를 때 브라우저가 액자에 불투명한 바탕을 칠해 비침이 죽는다.
let glassOn = false;
//  비치는 카드에서 사람이 카드를 고르지 않았다(곁칸을 골랐다) — 셸이 glass 메시지의 idle 로 알린다. 이때는 연결(첫 연결 · 재연결)
//   때 스스로 초점을 가져가지 않는다. 가져가면 셸이 «사람이 카드를 골랐다» 로 읽어 카드가 불투명해지고, 새로고침할 때마다
//   비치던 카드가 불투명으로 바뀌었다(원준 2026-10-10 «새로고침하면 상태가 계속 달라짐»). idle 이 없는 옛 셸이면 종전대로.
let glassIdle = false;
/** 그 색의 알파만 0 으로. 읽지 못하는 꼴이면 투명한 흰색. */
export function clearOf(c: string): string {
  const s = String(c || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) { const [r, g, b] = m[1].split('').map((x) => parseInt(x + x, 16)); return `rgba(${r}, ${g}, ${b}, 0)`; }
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
  if (m) { const n = parseInt(m[1], 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0)`; }
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s);
  if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0)`;
  return 'rgba(255, 255, 255, 0)';
}
/** xterm 에 입힐 테마 — 비침이 켜져 있으면 앱 테마의 색에서 바탕만 비운다. xterm 의 theme 을 바꾸는 자리는 전부 이것을 쓴다. */
function themeFor(key) {
  if (!glassOn) return withCodeColor(resolveTheme(key));
  const th = resolveTheme('auto');                 // = 앱 테마(APP_LIGHT/APP_DARK) — 뒤에 비치는 것이 앱이라서
  return withCodeColor(Object.assign({}, th, { background: clearOf(th.background) }));   // 판정은 색으로(알파 0 이어도 같은 색)
}
/** 비침 동안 문서의 color-scheme 을 앱과 같게. 끄면 되돌린다(스타일시트 기본으로). */
function applyGlassScheme(): void {
  document.documentElement.style.colorScheme = glassOn ? (appIsDark() ? 'dark' : 'light') : '';
}
function setGlass(on: boolean): void {
  if (glassOn === on) return;
  glassOn = on;
  document.documentElement.classList.toggle('term-glass', on);   // 문서 바탕 걷기(terminal.html)
  applyGlassScheme();
  if (!term) return;                                               // 아직 안 떴다 — 만들 때 glassOn 을 읽는다
  try {
    const key = prefs().theme;
    term.options.allowTransparency = on;
    term.options.theme = themeFor(key);
    if (TERM_UI.harness === 'codex') applyChrome(key);
  } catch (_) { /* 렌더러 준비 전 */ }
  //  카드가 되거나 풀리면 크기가 크게 바뀐다. 카드에서 풀릴 때는 glassOn 이 이미 꺼져 applyFit 이 부르지 않으므로 여기서 건다.
  settleRedrawSoon();
}
/** 앱 테마가 바뀌었다 — 비치는 중이면 이름 있는 테마를 고른 사람도 앱 색을 따라간다(syncAppTheme 은 auto 만 본다). */
function syncGlassTheme(): void {
  if (!glassOn) return;
  applyGlassScheme();
  try { if (term) term.options.theme = themeFor(prefs().theme); } catch (_) { /* 아직 term 이 없다 */ }
}
/** 그 테마가 어두운 판인가(문서 크롬 data-theme 용). */
function themeIsDark(key) {
  const t = THEMES[key] || THEMES.auto;
  return t.auto ? appIsDark() : !!t.dark;
}

// 저장된 글꼴에 한글 폴백(D2Coding)이 없으면 끼워 넣는다 — 옛 prefs 사용자도 새로고침만으로 한글 가독성 확보(#279).
function withKR(ff) {
  ff = String(ff || FONTS[0].v);
  if (/D2Coding/i.test(ff)) return ff;
  if (/,?\s*monospace\s*$/i.test(ff)) return ff.replace(/,?\s*monospace\s*$/i, ", 'D2Coding', monospace");
  return ff + ", 'D2Coding', monospace";
}
//  #4707 — 대화창의 parseTermPrefs 가 이 해석을 옮겨 적었다(기본값·이관·한글 폴백). 둘이 갈라지지 않게 시험이 맞대려고 export 한다.
export function prefs() {
  let p: any = {};
  try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch (_) { /* default */ }
  const merged: any = Object.assign({ fontFamily: FONTS[0].v, theme: 'auto', cursorStyle: 'bar', scrollSpeed: 3, padGain: 3, mobileDock: true }, p);
  merged.fontSize = sessionFontSize(merged.fontSize);
  // 옛 저장값 1회 이관(#1683) — 종전 기본은 '브라우저가 다크면 dark, 아니면 light' 였다. 그 두 값은 사람이
  //  고른 게 아니라 **자동 판정 결과가 굳은 것**이라, 앱 테마 따름(auto)으로 옮겨야 지금 기대(앱과 함께 바뀐다)에 맞는다.
  //  Dracula·Nord 처럼 이름 있는 테마는 사람이 고른 것이므로 건드리지 않는다. 이관 표시를 남겨 한 번만 한다 —
  //  이관 뒤에 다시 dark/light 를 고른 사람의 선택을 나중에 또 뒤집으면 그게 버그다.
  if (!merged.themeAutoMigrated && (merged.theme === 'dark' || merged.theme === 'light')) {
    merged.theme = 'auto';
    merged.themeAutoMigrated = true;
    savePrefs(merged);
  }
  merged.fontFamily = withKR(merged.fontFamily);
  return merged;
}
function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...p, themeAutoMigrated: true })); } catch (_) { /* noop */ } }
function applyChrome(themeKey) {
  const th = resolveTheme(themeKey);
  applyTermContrast(themeKey);
  if (!document.documentElement) return;
  document.documentElement.dataset.theme = themeIsDark(themeKey) ? 'dark' : 'light';
  document.documentElement.style.setProperty('--term-bg', th.background);
}

// ── 앱 테마 따라가기(#1683) ─────────────────────────────────────────────────
//  auto 일 때만 반응한다. 두 신호를 듣는다 —
//   · storage: 같은 출처의 다른 문서(앱 셸·다른 탭·이 페이지를 실은 iframe)가 lv:theme 를 바꿨다.
//   · matchMedia: 앱이 '시스템 따름' 인 채로 OS 설정이 바뀌었다.
//  xterm 의 배경색을 바꾸면 **OSC 11 질의에 답하는 값도 함께 바뀐다** — 그래서 이 뒤에 새로 뜨는 TUI 는
//  물어보기만 해도 맞는 색을 고른다. 이미 도는 하네스는 자기가 시작할 때 고른 색 그대로다(재시작해야 바뀐다).
function syncAppTheme(resize = true) {
  const p = prefs();
  if (!(THEMES[p.theme] || THEMES.auto).auto) return; // 직접 고른 테마를 유지한다.
  try { if (term) term.options.theme = themeFor('auto'); } catch (_) { /* 아직 term 이 없다 */ }
  applyChrome('auto');
  if (!resize) return; // 세션 정보가 도착했을 때는 색만 바뀐다.
  try { doResize(); } catch (_) { /* 레이아웃 준비 전 */ }
}
//  #4707 — 세션 대화창(부모 문서)의 [⋯ ▸ 화면] 이 같은 설정을 바꿨다. 저장은 저쪽이 이미 했으니 **화면에만** 반영한다
//   (applyPrefsNow 는 다시 저장한다 — 같은 값이라 신호가 돌지는 않지만, 남의 저장을 덮어쓸 이유가 없다).
function adoptPrefs() {
  if (!term) return;
  const np = prefs();
  const prevFamily = term.options.fontFamily;
  term.options.fontFamily = np.fontFamily; term.options.fontSize = np.fontSize; term.options.cursorStyle = np.cursorStyle;
  term.options.theme = themeFor(np.theme);
  scrollSpeed = Math.max(1, Math.min(12, Number(np.scrollSpeed) || 3));
  padGain = Math.max(0.5, Math.min(6, Number(np.padGain) || 3));
  applyChrome(np.theme); doResize();
  if (np.fontFamily !== prevFamily) remeasureAfterFonts(np.fontFamily);
}
function watchAppTheme() {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === 'lv:theme') { syncGlassTheme(); syncAppTheme(); }
    if (e.key === PREFS_KEY) { try { adoptPrefs(); } catch (_) { /* 렌더러 준비 전 — 다음 부팅이 저장값을 읽는다 */ } }
  });
  try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { syncGlassTheme(); syncAppTheme(); }); } catch (_) { /* 구형 */ }
}

// ── API 베이스(#1091·#1169 를 이 페이지에도) — 프리뷰 서브패스(/preview/<id>/)에서 뜬 화면은 API 도 그 프리뷰로 가야 한다. ──
//  SPA(web/core.ts)는 이미 이렇게 하는데 이 페이지(클래식 스크립트)엔 없어서, 프리뷰로 웹터미널을 열면
//  **새 프론트 + 라이브(구) 백엔드** 조합이 됐다 — 새 API 를 쓰는 기능이 프리뷰에서 조용히 옛 동작으로 보였다
//  (#1059 딥링크 자동 복원이 프리뷰에서 '종료됨' 배너로 뜬 실제 원인). 화면이 놓인 경로에서 접두사를 유도한다.
export const API_PREFIX = (() => {
  const m = /^(\/preview\/[A-Za-z0-9][A-Za-z0-9._-]*)\//.exec(location.pathname);
  return m ? m[1] : '';
})();
// 루트 절대경로만 접두사를 받는다(상대·절대URL 은 그대로). fetch 와 내비게이션 둘 다 같은 규칙.
export const apiUrl = (path) => (API_PREFIX && String(path).charAt(0) === '/' ? API_PREFIX + path : path);
// WS(/terminal/ws)도 **같은 접두사**를 받는다 — 티켓·WS·세션이 한 프로세스에 모여야 한다.
//  ⚠ 한때는 반대로 했다(WS 만 본체로). 프리뷰 라우트가 upgrade 를 처리하지 못했기 때문인데, 그 한계가
//   preview/ws-proxy.ts 로 사라졌다. 그리고 그 우회는 **노드 세션에서 틀렸다**(실측 #1541):
//   노드 에이전트는 자기가 등록한 게이트웨이(프리뷰 자식)의 인메모리 레지스트리에 붙어 있는데, 브라우저 WS 만
//   본체로 가면 본체는 그 노드를 모른다 → 4462(노드 오프라인) → "연결 끊김·재연결 중" 무한 반복.
//   프리뷰에서 노드 세션을 여는 것이 정확히 이 프로젝트의 검증 시나리오라, 우회를 남겨두면 검증 자체가 불가능하다.

function authHeaders(extra) {
  const t = localStorage.getItem(TOKEN_KEY);
  return Object.assign({}, extra, t ? { Authorization: 'Bearer ' + t } : {});
}
// 모든 요청이 apiUrl 을 탄다 — 티켓도 WS 도 **화면이 놓인 곳**(프리뷰면 프리뷰 자식)으로 간다.
//  ⚠ 이 둘은 반드시 같은 프로세스여야 한다: 티켓은 인메모리라, 발급한 쪽과 WS 가 붙는 쪽이 갈리면
//   받는 쪽이 그 티켓을 몰라 계속 재연결한다(실측). 한쪽만 바꾸지 마라.
async function api(path, opts: any = {}) {
  const headers = authHeaders(opts.headers);
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(apiUrl(path), Object.assign({}, opts, { headers }));
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error) || ('요청 실패 ' + res.status));
  return data;
}
function fetchAuth(path, opts: any = {}) { return fetch(apiUrl(path), Object.assign({}, opts, { headers: authHeaders(opts.headers) })); }
const sUrl = (suffix) => '/api/ui/terminal/sessions/' + encodeURIComponent(SESSION_ID) + suffix + nodeQ(suffix.indexOf('?') >= 0 ? '&' : '?');

//  알림과 올리기 칸이 설 자리(#6694 · #6919) — 글을 치는 칸의 **바로 위, 오른쪽 끝**이다(원준 2026-12-28: 오른쪽 위 구석에 뜨면 못 본다).
//   Claude Code 는 입력칸 위 가로줄, 그 밖은 글을 치는 첫 행 위. 치던 글은 덮지 않는다(신고 원준 2026-12-22).
//   그럴 자리가 없으면(막 연 셸처럼 커서가 위쪽) 비어 있는 판 아래쪽이다. 폰의 글 상자는 판 아래에 따로 있어 판의 아래 끝이 곧 «입력칸 위»다.
type NoticeSpot = { side: 'input' | 'top' | 'bottom'; y: number; right: number; gap: number; line: boolean };
const NOTICE_ROOM = 120;   // 두 줄짜리 알림이 들어갈 높이
function noticeSide(): 'top' | 'bottom' {
  if (mdockEl && !mdockEl.hidden) return 'bottom';
  try { return term.buffer.active.cursorY * 2 >= term.rows ? 'top' : 'bottom'; } catch (_) { return 'top'; }
}
function noticeSpot(extra = 0): NoticeSpot | null {
  const box = panesEl && panesEl.getBoundingClientRect ? panesEl.getBoundingClientRect() : null;
  if (!box || !box.height) return null;
  const flat = (side: 'top' | 'bottom'): NoticeSpot => ({ side, y: side === 'top' ? box.top : box.bottom, right: box.right, gap: 12, line: false });
  if (mdockEl && !mdockEl.hidden) return flat('bottom');
  try {
    const scr = term.element.querySelector('.xterm-screen').getBoundingClientRect(), b = term.buffer.active;
    const hit = inputEdge(termScreen()!, { row: b.cursorY, col: b.cursorX }), row = hit.row + b.baseY - b.viewportY;
    if (row >= term.rows) return flat('bottom');   // 지난 대화를 올려 보는 중이라 입력칸이 화면에 없다
    const y = scr.top + (row + (hit.line ? .5 : 0)) * scr.height / term.rows;
    if (y - box.top < NOTICE_ROOM + extra || (!hit.line && b.cursorY * 2 < term.rows)) return flat('bottom');
    return { side: 'input', y, right: Math.min(scr.right, box.right), gap: 8, line: hit.line };
  } catch (_) { return flat(noticeSide()); }       // 화면을 읽지 못한다 — 커서의 반대쪽
}
//  입력칸은 글이 늘면 위로 자란다 — 알림이 떠 있는 동안 화면이 그려질 때마다 다시 잰다.
const noticeHears = new Set<() => void>();
let noticeTap: { dispose(): void } | null = null;
function noticeWatch(fn: () => void): () => void {
  noticeHears.add(fn);
  if (!noticeTap && term && term.onWriteParsed) noticeTap = term.onWriteParsed(() => noticeHears.forEach((f) => f()));
  return () => { noticeHears.delete(fn); if (!noticeHears.size && noticeTap) { noticeTap.dispose(); noticeTap = null; } };
}
/** 다시 잰 자리로 옮길까 — 입력칸을 따라 오르내리기만 한다. 앱이 화면을 다시 그리는 사이 가로줄이 잠깐 없는 것은 따르지 않는다. */
const noticeMoves = (was: NoticeSpot | null, now: NoticeSpot | null): boolean => !!now && now.side !== 'bottom' && !(was && was.line && !now.line);
//  셸의 알림(web/lib/overlay.ts tPlace)도 같은 자리에 선다
Object.assign(window as any, { livelyNoticeSpot: noticeSpot, livelyNoticeWatch: noticeWatch });
/** 올리기 칸이 떠 있으면 그 위에 선다. */
const cardRoom = (): number => { const h = upqEl && upqEl.getBoundingClientRect ? upqEl.getBoundingClientRect().height : 0; return h ? h + 8 : 0; };
function toastStyle(at: NoticeSpot | null): string {
  if (!at) return 'bottom:18px';
  const gap = at.gap + cardRoom(), up = 'bottom:' + (window.innerHeight - at.y + gap) + 'px';
  if (at.side === 'top') return '--from:-100%;top:' + (at.y + gap) + 'px';
  return at.side === 'bottom' ? up : up + ';--cut:-' + at.gap + 'px;left:auto;width:380px;max-width:calc(100% - 24px);right:' + (window.innerWidth - at.right) + 'px';
}
//  꼴은 셸의 알림(web/lib/overlay.ts · 03-components.css .toast)과 같다 — 상태 그림 · 제목 · 본문 · 닫기(#6919). 한 번에 하나만 띄운다.
let toastEl: any = null;      // 자리를 잡는 상자(.tnote-at). 안의 .tnote 가 움직인다 — 상자가 입력칸 쪽을 잘라, 드나드는 동안에도 치던 글을 덮지 않는다
let toastSpot: NoticeSpot | null = null, toastDeaf: (() => void) | null = null;
let toastTall = 0;            // 단추가 있는 알림은 두 줄짜리(NOTICE_ROOM)보다 이만큼 더 높다
function toastFollow(): void {
  const now = noticeSpot(cardRoom() + toastTall);
  if (toastEl && noticeMoves(toastSpot, now)) { toastSpot = now; toastEl.setAttribute('style', toastStyle(now)); }
}
/** how — off: 들어온 길로 나간다 · swap: 다음 알림에 자리를 내주며 그 자리에서 옅어진다. 다 옅어진 뒤에 지운다. */
function toastBye(t: any, how: 'off' | 'swap'): void {
  if (toastEl === t) { toastEl = null; if (toastDeaf) toastDeaf(); toastDeaf = null; }
  t.className += ' ' + how; setTimeout(() => t.remove(), 200);
}
function toast(msg, isErr?, action?: { label: string; mark: string; run: () => void }) {
  if (toastEl) toastBye(toastEl, 'swap');
  const text = toastTidy(msg), { title, body } = toastSplit(text), kind = toastKind(title, !!isErr);
  const mark = { ok: 'M6.2 10.3l2.5 2.5 5.1-5.4', info: 'M10 9.2v4.6M10 6.4h.01', error: 'M10 5.9v5M10 13.9h.01' }[kind as string];
  const plain = (s) => s.replace(/\[([^\]\n]{1,40})\]/g, '$1');   // 단추 이름의 대괄호는 떼고 보인다(셸은 굵은 글자)
  //  입력칸에 뜬 표시(action.mark)는 대괄호까지 그대로, 줄 가운데서 끊지 않고 보인다
  const said = (s) => { const i = action ? s.indexOf(action.mark) : -1; return i < 0 ? [plain(s)] : [plain(s.slice(0, i)), el('span', { class: 'tnote-mark', text: action!.mark }), plain(s.slice(i + action!.mark.length))]; };
  toastTall = action ? 45 : 0;
  toastSpot = noticeSpot(cardRoom() + toastTall);
  const note = el('div', { class: 'tnote' + (action ? ' tnote-ask' : ''), role: kind === 'error' ? 'alert' : 'status', 'data-kind': kind }), t = el('div', { class: 'tnote-at', 'data-side': toastSpot ? toastSpot.side : 'bottom', style: toastStyle(toastSpot) }, note);
  const close = el('button', { class: 'tnote-x', type: 'button', 'aria-label': '알림 닫기', onclick: () => toastBye(t, 'off') });
  close.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  note.innerHTML = '<svg class="tnote-i" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9"/><path d="' + mark + '"/></svg>';
  note.append(el('span', { class: 'tnote-t' + (body ? ' tnote-two' : '') }, el('span', { class: 'tnote-h' }, ...said(/[^.]\.$/.test(title) ? title.slice(0, -1) : title)), body ? el('span', { class: 'tnote-d', text: plain(body) }) : null),
    close);
  if (action) note.append(el('button', { type: 'button', class: 'tnote-action', text: action.label,
    onclick: () => { action.run(); toastBye(t, 'off'); term?.focus?.(); } }));
  document.body.append(t); toastEl = t; toastDeaf = noticeWatch(toastFollow);
  void t.offsetHeight; t.className += ' on';   // 시작 자리를 한 번 계산하게 한 뒤 들어온 상태로
  setTimeout(() => { if (toastEl === t) toastBye(t, 'off'); }, toastLife(text, { error: kind === 'error', action: !!action }));
  return t;
}

// ── 상태 ──
let term, fit, ws, statusEl, explorerEl, tabbarEl, panesEl, termPane, titleEl, projectBtnEl;

// ⚠ 테스트 주입 전용(#1313 R51) — 종전 vm 하네스는 이 파일을 클래식 스크립트로 평가해 전역 슬롯(term/ws/…)에
//  스텁을 직접 꽂았다. ESM 은 밖에서 import 바인딩을 재할당할 수 없어, 그 주입을 세터로 대신한다.
//  브라우저 실행 경로는 종전과 동일하게 boot()/connectNow() 가 채운다(여기서 값을 만들지 않는다).
export function __injectRefsForTest(refs: Record<string, any>): void {
  if ('term' in refs) term = refs.term;
  if ('fit' in refs) fit = refs.fit;
  if ('ws' in refs) ws = refs.ws;
  if ('statusEl' in refs) statusEl = refs.statusEl;
  if ('panesEl' in refs) panesEl = refs.panesEl;
  if ('explorerEl' in refs) explorerEl = refs.explorerEl;
  if ('mdockEl' in refs) mdockEl = refs.mdockEl;   // #5820 입력칸 접기 시험 — 글 상자가 켜진 폰 화면으로 둔다
  if ('echoWaitMs' in refs) ECHO_WAIT_MS = refs.echoWaitMs;
  if ('captureLostMs' in refs) CAPTURE_LOST_MS = refs.captureLostMs;
  if ('termMeta' in refs) applyTermUi(refs.termMeta);
}
let curDir = '';
let sessionProjectId = 0; // 프로젝트 세션이면 그 id(loadSessionMeta 가 채움) — 업로드 위치를 뭐라 부를지 가른다(#1235)
const tabs = []; // { id, label, pane, closable }
let activeId = 'term';

let lastCols = 0, lastRows = 0, resizeTimer = null, didInitialFit = false;
let scrollSpeed = 1; // 마우스 휠 배수(환경설정 prefs.scrollSpeed) — 이산 노치 입력에만 적용
let padGain = 3;     // 트랙패드 배수(환경설정 prefs.padGain) — 연속 픽셀 입력에 적용. 1 = 손가락 이동 1:1.
                     //  기본 3 = 마우스 휠 속도 3 과 같은 증폭(실측 재생: 2.96배 vs 2.94배)이 되는 값 — 이게 두 입력의 '단위 맞춤' 지점(#1168)
let shiftEnterPending = false; // Shift+Enter → 이 keydown 이 곧 낼 '\r'(onData)을 '\x1b\r'(줄바꿈)로 승격하는 1회성 플래그

// ── 입력 진단 링버퍼(#1117) ──
// 이 터미널의 입력 버그류는 '간헐 + 환경(OS/브라우저)별 + 재현 불가'가 특징이라(키만 눌러도 특정 문자열 입력,
//  붙여넣기 오염, 사파리 복사 불능…) 제보 시점엔 이미 증거가 사라져 있었다. 그래서 입력 경로의 사건(키다운
//  특수분기·IME 조합·붙여넣기·복사 시도/결과·OSC52·textarea 위생 청소·pane 상태동기·ws 개폐)을 링버퍼로
//  상시 기록하고, 사용법 안내 ▸ [입력 진단 복사]로 사용자가 직접 복사해 제보에 붙인다. 서버 전송은 없다(프라이버시
//  — 내용 미리보기는 diagPreview 로 짧게 자른다). 콘솔에선 livelyTermDiag() 로 열람.
const DIAG_MAX = 400;
const diagBuf = [];
function diagPreview(s, n?) {
  return String(s).slice(0, n || 48).replace(/[\x00-\x1f\x7f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}
function dlog(kind, info?) {
  try {
    diagBuf.push(new Date().toISOString().slice(11, 23) + ' ' + kind + (info ? ' ' + info : ''));
    if (diagBuf.length > DIAG_MAX) diagBuf.splice(0, diagBuf.length - DIAG_MAX);
  } catch (_) { /* noop */ }
}
function diagText() {
  return ['# 웹터미널 입력 진단 (#1117) · build ' + TERMJS_BUILD, 'ua: ' + navigator.userAgent, 'session: ' + SESSION_ID + (NODE_ID ? ' node=' + NODE_ID : ''),
    'secure: ' + window.isSecureContext + ' · exported: ' + new Date().toISOString(), ''].concat(diagBuf).join('\n');
}
window.livelyTermDiag = () => diagText();
// 사파리 판별 — 클립보드 정책이 크롬과 다르다(제스처 밖·비동기 쓰기 거부 → 복사 경로가 갈린다, #1117 버그C).
const IS_SAFARI = /Apple/i.test(navigator.vendor || '') && !/CriOS|FxiOS|Chrome|Chromium|Edg/i.test(navigator.userAgent || '');
// ⌘ 계열 키를 쓸 자리인가 — 맥에서만 ⌘←/→/⌫/⌦·⌘Z 가 «관례» 다(#3778).
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
// 모바일(터치 주입력) 판정(#1719 모바일 터미널) — 거친 포인터(손가락) 또는 모바일 UA. iPadOS 는 UA 가 Mac 이라 pointer 로 잡는다.
//  ?mobile=1|0 으로 강제(검증·데스크톱 터치스크린 예외).
const IS_MOBILE = (() => {
  const q = new URLSearchParams(location.search).get('mobile');
  if (q === '1') return true;
  if (q === '0') return false;
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  return coarse || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
})();
let imeComposing = false;  // setupTextareaHygiene 이 관리 — IME 조합 중엔 textarea 를 절대 건드리지 않는다(#633 교훈)
let appDragSelect = false; // 앱(마우스모드) 화면에서 '드래그 선택'이 관측된 상태 — Cmd+C→^C 브리지 발동 조건(#1117 버그C)
let appSelectAt = 0;       // 그 선택 제스처가 관측된 시각 — 앱의 '선택 즉시 자동복사'(OSC52)가 이 뒤에 왔는지 판별(#3778)
let xtermSelAt = 0;        // xterm(웹) 선택이 마지막으로 바뀐 시각 — 우클릭 [복사]가 웹 선택과 앱 선택 중 더 최근 것을 고른다
let lastOsc52At = 0;       // 앱 복사 신호(OSC52)를 마지막으로 받은 시각

// ── tmux control-mode 파서 ──
// 서버가 `tmux -CC` 로 붙으면 스트림은 화면 그림이 아니라 텍스트 프로토콜이다:
//  `\x1bP1000p` 도입자 → CRLF 줄 단위로 %output / %begin..%end / 각종 %알림.
//  %output %<pane> <value> : value 는 비출력문자·백슬래시를 8진(\ooo)으로 이스케이프 → 바이트 복원해 xterm 에 write.
//  %begin <t> <num> <flags> … %end/%error(같은 num) = 명령 응답 블록. 성공한 블록은 capture-pane 백필이나
//   pane 실상태(STATE_MARKER 로 시작)를 담고, send-keys/refresh-client 의 성공 응답은 비어 있다.
// 옛 방식(plain attach)도 같은 코드로 받게: 도입자가 없으면 raw 모드로 자동 폴백(그대로 term.write).
const DCS_BYTES = [0x1b, 0x50, 0x31, 0x30, 0x30, 0x30, 0x70]; // 도입자 \x1bP1000p (바이트)
const BACKFILL_LINES = 600; // 첫 연결 시 capture-pane 로 회수할 히스토리 줄 수(현재 화면+모듈러 스크롤백 복원)
// 서버가 백필 '직전'에 보내는 pane 실상태 블록의 마커(= src/terminal-pty.ts stateCmd 과 일치). capture-pane 백필은
//  화면 텍스트만 담고 DECSET(alt-screen·마우스모드)·커서위치는 못 담아 클라가 '추측'할 수밖에 없다 → 마우스 stuck·
//  커서 어긋남의 근원. 이 마커로 시작하는 블록은 화면에 쓰지 않고 상태 동기화로 라우팅한다(applyPaneState).
const STATE_MARKER = '__LTSTATE__';
// control-mode 파서는 '바이트 레벨'로 동작한다(서버가 raw 바이너리로 보냄). 이유: tmux 는 멀티바이트 UTF-8
//  문자를 %output 알림 '경계'에서 쪼갤 수 있는데(문자의 앞바이트가 한 %output 끝, 뒷바이트가 다음 %output
//  시작 — 사이에 `\n%output %<pane> ` 프레이밍이 끼어듦), 스트림을 문자열로 먼저 디코드하면 그 자리가 깨진다(�).
//  → %output 의 '값 바이트'만 모아 streaming UTF-8 디코더(경계의 partial 바이트를 버퍼링)로 디코드해 재조립한다.
export function makeControl(opts) {
  // opts: { write(string), backfill(string), onExit() }
  let mode = null;                  // null=미정, 'control', 'raw'
  let pending = new Uint8Array(0);  // 부분 줄/도입자 판별용 바이트 잔여
  let inBlock = false, blockNum = '', blockParts = [], blockAt = 0;
  // 미완결 블록 탈출 시한 (#1541 실측). tmux control mode 의 `%begin`은 반드시 같은 번호의 `%end`/`%error`로
  //  닫히는데, **psmux 는 alt-screen 팬의 capture-pane 에서 `%begin` 만 보내고 영영 닫지 않는다**(실측 트레이스:
  //  348ms `%begin` 이후 9초간 `%end` 없음). 파서는 블록 안에 있는 동안 `%output` 까지 전부 블록 내용으로
  //  삼키므로, 한 번 갇히면 **그 뒤 앱 출력이 화면에 영영 안 나온다** — 새로고침 후 하얀 화면 + 조각 하나,
  //  타이핑해도 반응 없음, 넛지로 앱이 다시 그려도 안 보임의 진짜 원인이 이것이다.
  //  진짜 캡처는 한 번에 밀려오므로(수 ms) 이 시한이 정상 백필을 자르는 일은 없다.
  const BLOCK_MAX_MS = 1500;
  const outDec = new TextDecoder('utf-8'); // 라이브 %output 전용 — stream:true 로 %output 경계 분할 재조립
  const rawDec = new TextDecoder('utf-8'); // legacy raw 모드 전용 streaming 디코더
  const ascii = (b, s, e) => { let r = ''; for (let i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; };
  function append(chunk) {
    if (pending.length === 0) { pending = chunk; return; }
    const c = new Uint8Array(pending.length + chunk.length); c.set(pending); c.set(chunk, pending.length); pending = c;
  }
  // 값 바이트의 \ooo(8진) → raw 바이트로 복원(리터럴 바이트는 그대로). ASCII 전용 연산이라 경계 안전.
  function octalDecode(b, s, e) {
    const out = [];
    for (let i = s; i < e; i++) {
      if (b[i] === 0x5c) { // '\'
        let o = '', j = i + 1;
        while (j < e && o.length < 3 && b[j] >= 0x30 && b[j] <= 0x37) { o += String.fromCharCode(b[j]); j++; }
        if (o.length) { out.push(parseInt(o, 8) & 0xff); i = j - 1; continue; }
        out.push(0x5c);
      } else out.push(b[i]);
    }
    return new Uint8Array(out);
  }
  // 줄 끝 CR 은 **개수와 무관하게 전부** 프레이밍이다 — 값이 아니다(#1943 실측).
  //  tmux 는 control mode 줄을 `\n` 으로 끝내고, 값 안의 제어바이트는 전부 8진(`\015`)으로 이스케이프한다
  //  → 줄 끝에 '리터럴' CR 이 오는 경로는 PTY 의 ONLCR(`\n`→`\r\n`) 뿐이고, 그건 데이터가 아니다.
  //  ⚠ 종전엔 CR 을 **한 개만** 벗겼다. 그 가정은 'PTY 가 하나'일 때만 맞다:
  //   · 셀프호스팅(dev) — 코어 node-pty → tmux : `\r\n` (CR 1개) → 한 개 벗기면 정확.
  //   · 매니지드      — 코어 node-pty → tmux-relay.cjs → docker exec(Tty:true) → tmux : PTY 가 **둘**이라
  //     ONLCR 이 두 번 걸려 `\r\r\n` (CR 2개). 한 개만 벗기면 **남은 CR 이 pane 데이터로 xterm 에 써진다.**
  //  증상(실측 2026-08-25, 매니지드 도그푸드): 앱이 그린 프레임은 절대 CUP(`\e[43;5H`)로 끝나는데 그 뒤에
  //   붙은 CR 이 커서를 **매번 0열로** 밀었다 → 커서가 프롬프트 맨 왼쪽(`>` 위)에 붙박이고, 한글 IME 조합은
  //   버퍼 커서 자리에 그려지므로 조합 글자가 거기 뜬다(확정 전까지). tmux cx=5 인데 xterm x=0 으로 실측.
  //   dev 에서 안 나던 이유가 이것이다 — 같은 코드, 다른 PTY 층수.
  function handleLine(s, e0) { // pending[s,e0) — 줄(개행 제외). 끝 \r 전부 제거.
    let e = e0; while (e > s && pending[e - 1] === 0x0d) e--;
    // 닫히지 않는 블록에서 빠져나온다 — 이 줄부터는 평소대로(=%output 은 화면에 쓴다) 처리한다.
    if (inBlock && blockAt && Date.now() - blockAt > BLOCK_MAX_MS) {
      inBlock = false; blockParts = []; blockAt = 0;
      if (opts.blockLost) opts.blockLost();
    }
    if (inBlock) {
      const head = ascii(pending, s, Math.min(e, s + 8));
      const failed = head.startsWith('%error ');
      if ((failed || head.startsWith('%end ')) && ascii(pending, s, e).split(' ')[2] === blockNum) {
        inBlock = false; blockAt = 0;
        // psmux 3.4.0은 키를 전달하고도 시간 초과를 돌려준다(psmux/psmux#799).
        // 실패 응답을 백필로 넘기면 백필 처리부가 기존 화면과 스크롤백을 지운다.
        if (failed) { blockParts = []; return; }
        // 블록(capture 백필) 내용 = 실제 ESC + 리터럴 멀티바이트(줄 안에선 안 쪼개짐). 줄 사이 구분자는
        //  `\e[0m\r\n`(SGR 리셋 + CRLF) — capture-pane -N 으로 보존한 줄 끝 배경색이 '다음 줄'로 새지 않게 한다.
        const SEP = [0x1b, 0x5b, 0x30, 0x6d, 0x0d, 0x0a]; // \e[0m\r\n
        let len = 0; for (const p of blockParts) len += p.length; len += Math.max(0, blockParts.length - 1) * SEP.length;
        const merged = new Uint8Array(len); let off = 0;
        for (let k = 0; k < blockParts.length; k++) { if (k) { for (let z = 0; z < SEP.length; z++) merged[off++] = SEP[z]; } merged.set(blockParts[k], off); off += blockParts[k].length; }
        blockParts = [];
        const text = new TextDecoder('utf-8').decode(merged);
        // 상태 블록(서버가 백필 직전에 보낸 pane 실상태) = 화면에 쓰지 않고 상태 동기화로 라우팅.
        if (text.startsWith(STATE_MARKER)) { if (opts.state) opts.state(text); return; }
        if (text.length) opts.backfill(text);
        return;
      }
      blockParts.push(pending.slice(s, e));
      return;
    }
    if (ascii(pending, s, Math.min(e, s + 8)) === '%output ') {
      let p = s + 8; while (p < e && pending[p] !== 0x20) p++;   // pane id 스킵
      const vstart = p + 1;
      if (vstart <= e) { const str = outDec.decode(octalDecode(pending, vstart, e), { stream: true }); if (str) opts.write(str); }
      return;
    }
    const head = ascii(pending, s, Math.min(e, s + 18));
    if (head.startsWith('%begin ')) { inBlock = true; blockAt = Date.now(); blockNum = ascii(pending, s, e).split(' ')[2] || ''; blockParts = []; }
    else if (head.startsWith('%extended-output ')) {            // pause-after 형태: `... : <value>`
      const full = ascii(pending, s, Math.min(e, s + 200)); const mk = full.indexOf(' : ');
      if (mk >= 0) { const str = outDec.decode(octalDecode(pending, s + mk + 3, e), { stream: true }); if (str) opts.write(str); }
    }
    else if (head.startsWith('%exit')) opts.onExit();
    // 그 외 %session-changed/%window-*/%layout-change … 알림 무시
  }
  function processLines() {
    let start = 0;
    for (let i = 0; i < pending.length; i++) if (pending[i] === 0x0a) { handleLine(start, i); start = i + 1; }
    pending = start ? pending.slice(start) : pending;
  }
  function feed(bytes) { // Uint8Array
    if (mode === 'raw') { const s = rawDec.decode(bytes, { stream: true }); if (s) opts.write(s); return; }
    append(bytes);
    if (mode === null) {
      const n = Math.min(pending.length, DCS_BYTES.length);
      for (let i = 0; i < n; i++) if (pending[i] !== DCS_BYTES[i]) { // 도입자 아님 → raw 폴백
        mode = 'raw'; const s = rawDec.decode(pending, { stream: true }); pending = new Uint8Array(0); if (s) opts.write(s); return;
      }
      if (pending.length < DCS_BYTES.length) return;  // 더 받아 판별
      mode = 'control'; pending = pending.slice(DCS_BYTES.length);
    }
    processLines();
  }
  return { feed, isControl: () => mode === 'control' };
}
let ctrl = null, didBackfill = false; // didBackfill: 페이지 로드 후 첫 control 연결만 백필(재연결 중복 방지)
let syncedThisConn = false;           // 이 연결에서 재접속 상태동기(t:'st')를 이미 보냈나(연결마다 1회)
// ── pane 실상태 동기화(#1092) ──
// 서버가 백필 직전에 보낸 `__LTSTATE__ alt=.. any=.. btn=.. std=.. sgr=.. cx=.. cy=..` 한 줄을 파싱한다.
//  capture 텍스트엔 없는 '앱의 진짜 상태'(tmux 가 아는) — 클라 xterm 을 이 진실에 맞춰 alt-screen·마우스모드·
//  커서를 동기화한다(추측이 아니라). 다음 백필의 커서 복원용으로 pendingPaneState 에 담아둔다.
// ⚠ 불변식(반드시 유지): capture(백필)를 트리거하는 모든 곳은 `{t:'cap', …, st:1}` 로 보내야 한다 — 그래야 서버가
//  상태 블록을 capture '바로 앞'에 실어 pendingPaneState 가 그 백필의 실커서로 갱신된 뒤 소비된다. 만약 st:1 없이
//  cap 을 보내면(옛 서버로의 degrade 는 예외 — 그땐 상태 자체가 안 옴), state-only(t:'st')가 남긴 stale 커서가
//  엉뚱한 백필에 적용돼 이 버그(커서 desync)가 재발한다. 새 cap 송신부를 추가하면 st:1 을 반드시 함께.
let pendingPaneState = null, lastStateAt = 0, lastMouseResetAt = 0, lastMouseProbeAt = 0, mouseResetTries = 0;
// tmux 실커서로 되돌린다 — cx/cy 는 0-based·가시영역 기준, xterm CUP 은 1-based.
// ⚠ 조건 없이 적용한다. 한때 '커서가 숨겨져 있으면(cursor_flag=0) 좌표를 못 믿는다'고 보고 적용을 미룬 적이
//  있는데(#1943 초판), 그건 오진이었다 — 진짜 원인은 control-mode 줄 끝의 잔여 CR 이었다(handleLine 주석).
//  게다가 커서를 숨긴 채 idle 인 TUI(선택 프롬프트·less·fzf)에선 '미루면 영영 안 맞춰져' 더 나빴다.
//  tmux 의 cx/cy 는 커서 표시 여부와 무관하게 그 순간의 진짜 좌표다.
function writeCursor(st) { try { term.write('\x1b[' + (st.cy + 1) + ';' + (st.cx + 1) + 'H'); } catch (_) { /* noop */ } }
// ── 캡처가 불가능한 백엔드를 위한 폴백 (#1541 실측) ──────────────────────────────────────────
// psmux(Windows 노드)는 **alt-screen 팬의 capture-pane 에 빈 응답**을 준다(tmux 는 내용을 준다).
//  A/B 실측 — 같은 노드, 같은 요청: 셸 팬(alt=0) → 상태 블록 + 캡처 44줄 / claude 팬(alt=1) → 상태 블록만.
//  그래서 새로고침하면 복원할 내용이 없어 화면이 비고, TUI 는 '바뀐 부분만' 다시 그리므로 영영 안 채워진다.
//  사용자가 본 화면: 하얀 바탕에 방금 그려진 조각 하나(까만 네모). 입력은 앱에 정상 도달하는데(커서 좌표로 확인)
//  결과가 안 보이니 "타이핑이 안 된다 · 클로드가 죽은 것 같다" 로 보였다.
// 해법: 캡처로 못 채우면 **앱이 스스로 다시 그리게** 한다 — 크기를 1줄 줄였다 되돌리면 앱이 리사이즈를 받고
//  화면 전체를 다시 그린다(정상적인 TUI 의 보편 동작). 캡처가 되는 백엔드에선 이 경로가 아예 안 탄다.
// ⚠ 게이트는 '플랫폼'이 아니라 **관측된 사실**이다: alt-screen 인데 백필이 안 왔다. tmux 에선 그 조합이
//  발생하지 않으므로 자동으로 무영향이고, 백엔드 종류를 클라가 알 필요도 없다.
const BACKFILL_WAIT_MS = 900;   // 상태 블록 뒤 이 시간 안에 백필이 없으면 '캡처 불가'로 본다
const MAX_NUDGES = 3;           // 연결당 상한 — 회복이 안 될 때 화면이 무한히 깜빡이지 않게
// psmux 는 캡처에 답하지 않으면 그 제어 스트림이 **통째로 멈춘 것**이다(#5577 실측 — 뒤이은 상태 질의 · 크기 변경도 무응답).
//  같은 스트림으로 보내는 넛지는 닿지 않으므로 다시 붙는 수밖에 없다. 느린 노드의 늦은 답을 멈춤으로 읽지 않게 더 기다린다.
let CAPTURE_LOST_MS = 2500;
let captureStalled = false;     // 이 화면에서 캡처가 스트림을 멈춘 적이 있다 — 다시는 걸지 않는다(안 그러면 붙을 때마다 멈춘다)
let backfillWatch = null, nudgeTries = 0, needBackfill = false, lastKnownState = null;
// forceRedraw 가 '백엔드를 몰라' 미뤄둔 재캡처 — 상태블록이 오면 그 사실로 캡처/넛지를 판정한다(아래 state 핸들러).
let wantRedrawCap = false;
function clearBackfillWatch() { if (backfillWatch) { clearTimeout(backfillWatch); backfillWatch = null; } }
// 크기 넛지 — r-1 로 줄였다 되돌린다. 순수 계산부는 아래 nudgeSizes(테스트가 이 표를 지킨다).
export function nudgeSizes(cols, rows) {
  const c = Math.trunc(cols) || 0, r = Math.trunc(rows) || 0;
  if (c < 1 || r < 2) return null;             // 1줄짜리는 줄일 수 없다 — 넛지 불가(그냥 포기)
  return [{ t: 'r', c, r: r - 1 }, { t: 'r', c, r }];
}
/** 포그라운드 명령이 **셸**인가 — 팬에 전화면 앱이 도는지 가르는 축. 순수(전역 의존 없음).
 *  경로·선행 하이픈(로그인 셸)·`.exe` 를 벗겨 이름만 본다. Windows 셸(powershell/pwsh/cmd)도 셸이다. */
export function isShellCmd(cmd) {
  const c = String(cmd || '').replace(/^-/, '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  return ['zsh', 'bash', 'sh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'ash', 'powershell', 'pwsh', 'cmd'].indexOf(c) >= 0;
}
/** 이 **백엔드**가 capture-pane 을 무조건 감당하나 — '멀티플렉서 정체'만 본다(팬 상태 아님). 순수.
 *  정체는 세션 내내 안 변하므로 **최근 상태 사본**으로 판단해도 stale 하지 않다. 팬 상태(alt·cmd)는 매 순간
 *  변하니 사본으로 믿으면 안 된다 — 그래서 psmux 는 여기서 false 를 받고, 갓 받은 상태로 다시 판정한다.
 *  ⚠ 미상(st 없음)은 **금지**로 접는다 — fail-open 이면 첫 상태블록이 오기 전 창(원격 노드는 RTT 만큼 길다)에
 *   캡처가 나가 psmux 를 잠근다. 이것이 #1541 '새로고침하면 하얀 화면'의 직접 원인이었다. */
export function captureSafeBackend(st) {
  if (!st) return false;                         // 백엔드 미상 — 알고 나서 결정한다(상태 먼저 질의)
  if (st.mux) return st.mux !== 'psmux';         // 서버가 백엔드를 알려줬으면 그게 답
  return !st.flagsMissing;                       // 구 노드 번들 — 지문으로 판별(위 주석)
}
/** 지금 이 팬에 capture-pane 을 걸어도 되나 — **갓 받은 상태**로만 판단한다(stale 사본 금지). 순수.
 *
 *  ⚠ 판별축은 alt-screen 이 **아니다**(2026-08-11 실기기 실측으로 뒤집힘). 같은 노드·같은 분에 잰 결과:
 *   - powershell 팬(앱 없음) → capture 40줄 정상, 블록 정상 종료, 이후 리사이즈 %output 도 정상.
 *   - Claude Code 가 도는 팬 → **`alt=0` 으로 보고되는데도** capture 블록이 끝내 안 닫히고 제어 스트림이 멈춘다.
 *  Windows 는 ConPTY 가 앱 출력을 커서이동+`[K` 로 정규화해 `1049h` 가 아예 흐르지 않는다 → psmux 의
 *  `alternate_on` 은 **사실상 항상 0**이다. 그래서 alt 로 가르던 종전 게이트는 한 번도 발동하지 못했고, 앱이 도는
 *  팬마다 캡처가 나가 스트림이 얼어붙었다(= 새로고침하면 하얀 화면, ⟳ 로만 풀림 — 그건 새 attach 라서).
 *
 *  대신 **포그라운드가 셸인지**로 가른다. 이 축은 두 방향 모두에서 맞다:
 *   - 셸 팬은 캡처가 정상이고, 셸은 SIGWINCH 로 다시 그리지 않으므로 **캡처 말고는 복원 수단이 없다**.
 *   - 앱 팬은 캡처가 스트림을 잠그지만, 앱은 리사이즈에 전체를 다시 그리므로 **넛지로 복원된다**.
 *  (같은 축을 paneMouseMode 도 이미 쓴다 — tmux flag 가 stale 인지 가리는 단서.)
 *
 *  ⚠⚠ 그런데 psmux 의 `cmd` 는 **앱이 지금 부리는 자식**이다(#5577, 2026-12-22 실측 psmux 3.3.7): Claude 가 도구를 돌리는 동안
 *   `alt=1 cmd=bash` 로 온다. 이름만 보면 «셸 팬» 이라 캡처가 나갔고, 스트림이 멈춰 «터미널로 보기» 가 빈 화면으로 남았다.
 *   그래서 psmux 에서는 이름에 두 가지를 더 본다 — 이 세션이 AI 세션인가(paneIsShell) · 전체 화면 앱이 떠 있나(alt).
 *   alt=0 은 여전히 «앱 없음» 의 근거가 못 된다(위 2026-08-11 실측). alt=1 만 «앱 있음» 으로 읽는다. */
export function captureAllowed(st) {
  if (!st) return false;                         // 미상이면 걸지 않는다(위 fail-open 함정)
  if (captureSafeBackend(st)) return true;       // tmux — 앱이 돌든 말든 캡처가 정상
  return paneIsShell(st) && !st.alt;             // psmux — 맨 셸일 때만(cmd 미상이면 금지)
}
/** 이 팬을 지금 **맨 셸**이 쥐고 있나 — 순수. st.harness 는 applyPaneState 가 싣는 이 세션의 하네스(모르면 빈 값).
 *  psmux 의 AI 세션은 포그라운드가 셸로 보여도 셸이 아니다: 윈도우 노드는 AI 실행 파일을 셸 없이 팬에 바로 띄우므로
 *  (src/terminal/catalog.ts harnessLaunchArgv) AI 가 끝나면 팬도 끝난다 — 보이는 셸은 AI 가 부리는 도구다.
 *  tmux 의 AI 세션은 런처 셸이 남을 수 있어 종전대로 이름만 본다. */
export function paneIsShell(st) {
  if (!st || !isShellCmd(st.cmd)) return false;
  return captureSafeBackend(st) || !st.harness || st.harness === 'shell';
}
// 크기 넛지 실행 — 앱이 리사이즈를 두 번 받아 화면 전체를 다시 그린다.
function doNudge() {
  //  ⚠ 상한(nudgeTries)을 **세기 전에** 접는다 — 못 재는 프레임(안 보임)에서는 넛지 자체가 무의미하고,
  //   보내면 80x24 로 남의 창을 줄인다(canReportSize 주석). 여기서 한 번 세어 버리면 안 보이는 동안의
  //   호출이 상한을 다 먹어, 그 탭이 **보이게 된 뒤** 정작 필요한 넛지가 안 나간다(상한은 연결 단위로만 준다).
  if (!canReportSize()) return;
  if (++nudgeTries > MAX_NUDGES) return;
  // ⚠ 넛지 직전에 fit 을 확정한다 — 폰트 정착 전 크기로 넛지하면 앱이 **다른 크기로** 전체를 그려
  //  클라 화면과 어긋난다(실측: 상단 일부가 화면 위로 벗어남). 넛지는 '지금 확정된 크기'를 기준으로만 의미가 있다.
  try { if (fit) fitTerm(); } catch (_) { /* noop */ }
  const msgs = nudgeSizes(term && term.cols, term && term.rows);
  if (!msgs || !ws || ws.readyState !== 1) return;
  dlog('nudge', '#' + nudgeTries + ' ' + msgs[1].c + 'x' + msgs[1].r);
  try { ws.send(JSON.stringify(msgs[0])); } catch (_) { /* noop */ }
  setTimeout(() => { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msgs[1])); } catch (_) { /* noop */ } }, 140);
  lastCols = 0; lastRows = 0;
}
function armBackfillWatch() {
  clearBackfillWatch();
  const sock = ws;
  const canStall = !captureSafeBackend(lastKnownState);
  backfillWatch = setTimeout(() => {
    backfillWatch = null;
    if (ws !== sock) return;                   // 그 사이 다시 붙었다 — 이 캡처의 연결이 아니다
    const st = pendingPaneState;
    if (!st) return;                           // 캡처가 도착해 소비됐다 — 할 일 없음
    // ⚠ 종전엔 여기서 `|| !st.alt` 로 한 번 더 걸렀는데, psmux 는 alt 를 사실상 항상 0 으로 보고하므로(ConPTY 가
    //  1049h 를 안 흘린다 — captureAllowed 주석의 실측) **이 폴백이 한 번도 발동하지 못했다**. 캡처를 보냈는데
    //  안 돌아왔다는 사실 자체가 이미 이상 신호다 — 팬 상태와 무관하게 재그리기를 시도한다.
    pendingPaneState = null;                   // 이 백필은 오지 않는다 — 커서 복원 대상도 없다
    if (canStall) {
      dlog('backfill', '캡처가 제어 스트림을 멈췄다 → 캡처 없이 다시 붙는다 · cmd=' + (st.cmd || '?'));
      captureStalled = true;
      reattach();
      return;
    }
    dlog('backfill', '보낸 캡처가 안 돌아왔다 → 크기 넛지로 재그리기 유도');
    doNudge();
  }, canStall ? CAPTURE_LOST_MS : BACKFILL_WAIT_MS);
}
export function parsePaneState(line) {
  const m: any = {};
  for (const tok of String(line).trim().split(/\s+/)) { const i = tok.indexOf('='); if (i > 0) m[tok.slice(0, i)] = tok.slice(i + 1); }
  const num = (k) => { const n = parseInt(m[k], 10); return Number.isFinite(n) ? n : null; };
  const any = num('any'), btn = num('btn'), std = num('std'), sgr = num('sgr'), cx = num('cx'), cy = num('cy');
  // psmux 의 any 는 «무엇이든 켜짐» 이다 — 1002 만 켜도 any=1 btn=1(3.4.0 실측). 그대로 쓰면 앱이 청하지 않은 이동 보고(1003)까지 켠다.
  const any1003 = any === 1 && !(m.mux === 'psmux' && (btn === 1 || std === 1));
  return {
    alt: num('alt') === 1,
    mouseOn: any === 1 || btn === 1 || std === 1,   // 1003/1002/1000 중 하나라도 = tmux flag 상 마우스 리포트 요구
    any: any1003, btn: btn === 1, std: std === 1, sgr: sgr === 1,
    mux: m.mux || '',                               // 백엔드(tmux|psmux) — 서버가 알려주면 이게 답
    // 구 노드 번들엔 mux 토큰이 없다 → 지문으로 판별한다: psmux 는 마우스 flag 포맷변수를 구현하지 않아
    //  `any= btn= std= sgr=` 처럼 **전부 빈 값**으로 온다(실측). tmux 는 0/1 을 준다.
    flagsMissing: any === null && btn === null && std === null && sgr === null,
    codexLaunch: num('codex_launch') === 1,          // psmux pane을 Codex 실행 파일이 직접 시작했는지
    appLaunch: num('shell_launch') === 0,            // psmux pane을 셸이 아닌 앱이 직접 시작했는지 — 값이 없으면(구 노드 번들) 모르는 것이라 false
    cmd: m.cmd || '',                               // foreground 프로세스 — flag 가 stale 인지 가리는 단서(paneMouseMode)
    cx, cy, hasCursor: cx !== null && cy !== null,
  };
}
// 클라 xterm 이 가져야 할 마우스 트래킹 모드를 tmux pane 상태에서 낸다 — 순수 함수(전역 의존 없음).
// ⚠ tmux flag 를 그대로 믿으면 안 된다: tmux 는 앱이 켠 마우스모드를 **앱이 죽어도 영원히 안 지운다**(실측 —
//  하드킬·미reset 로 셸에 돌아온 뒤에도 mouse_any_flag=1 이 clear/명령실행에도 유지). 그 상태를 그대로 되살리면
//  앱 없는 셸 프롬프트에 마우스 이동마다 리포트가 주입돼 `;EB1` 류 garbage 가 쏟아지고, 붙을 때마다 되살아나므로
//  **새로고침해도 안 풀린다**(#1092 수정이 '추측 제거'와 함께 들여온 새 실패면 — 그 전엔 새로고침이 해결책이었다).
//  판별: 셸은 마우스 트래킹을 켜는 일이 없다 → foreground 가 셸이면 그 flag 는 죽은 앱의 잔재다.
//  (alt-screen 여부로는 못 가른다 — 하드킬은 alt=1 도 같이 남기고, fzf --height 처럼 normal 화면에서 마우스를
//   쓰는 앱도 있다. foreground 명령이 훨씬 정확한 축이다.)
//  cmd 가 비면(구 서버 — 마커에 cmd 없음) 게이팅하지 않고 옛 동작으로 degrade 한다.
//
// ⚠ 'keep' — 백엔드가 마우스 flag 를 **못 주는** 경우(psmux, 아래 paneMouseKnown)엔 어느 쪽으로도 동기화하지 않는다.
//  #1535 윈도우 재발(2026-08-19, 상민님): "터미널이 포그라운드로 바뀌면 몇 초간 휠이 ↑/↓ 로 인식된다".
//  경로: 포커스 → forceRedraw → {t:'st'} → psmux 상태블록 `any= btn= std= sgr=` (전부 빈 값 — 실측 psmux 3.3.7,
//  `cmd=claude`) → 종전 판정은 '없음'을 '꺼짐'으로 읽어 'none' → applyPaneState 가 살아있는 앱의 트래킹을 껐다
//  → alt-screen 에서 xterm 이 휠을 화살표로 폴백. 앱이 다시 그리며(넛지) 1003h 를 재발행할 때까지 몇 초.
//  psmux 상태블록은 마우스에 관해 **정보가 없다** — 그때의 진실은 xterm 이 스트림에서 스스로 추적한 모드뿐이다.
//
// ⚠ #6739 (2026-12-22 신고): "윈도우에서 연결이 지연되거나 끊길 때마다 휠이 ↑/↓ 로 입력된다". 위 두 규칙의 틈이었다.
//  psmux 는 클로드가 도구를 실행하는 동안 포그라운드를 powershell 로 보고한다 → 다시 붙는 순간의 상태블록 하나에 '셸 = 앱 없음'
//  으로 읽혀 살아있는 앱의 트래킹이 꺼졌다. psmux 는 다시 붙어도·다시 그려도 모드를 재발행하지 않고, 그 뒤의 상태블록은 'keep'
//  이라 켜지도 못해 굳었다. 그래서 psmux 에선 ① 앱이 직접 시작한 창(appLaunch — 앱이 끝나면 창도 끝난다)의 셸 이름은 도구로
//  보고 ② 켜짐은 믿어 되살린다(3.4.0 실측: 앱이 켜고 끄는 대로 따라온다). 꺼짐은 여전히 끄는 근거로 쓰지 않는다 — 3.3.7 의 빈 값과 못 가른다.
export function paneMouseMode(st) {
  if (!st) return 'none';
  // Codex가 만든 전체 화면에서 psmux가 잠시 셸 도구를 보고해도 앱이 종료된 것은 아니다.
  if (st.mux === 'psmux' && st.alt && st.codexLaunch) return 'keep';
  if (paneIsShell(st) && !appOwnsScreen(st)) return 'none';   // 셸이 포그라운드 = 앱 없음. flag 유무와 무관(psmux 에서도 성립 — #1302 보호 유지)
  const on = st.any || st.btn || st.std;
  if (!paneMouseKnown(st) && !(st.mux === 'psmux' && st.alt && on)) return 'keep';   // 말해주지 않은 것 — xterm 자체 추적을 건드리지 않는다
  if (!on) return 'none';
  return st.any ? 'any' : st.btn ? 'drag' : 'vt200';  // 1003 > 1002 > 1000 (상위모드 우선)
}
/** psmux 창을 앱이 직접 시작했고 지금 전체 화면인가 — 그러면 앞쪽 명령이 무엇이든 그 화면은 앱의 것이다. 순수. */
function appOwnsScreen(st) { return st.mux === 'psmux' && !!st.alt && !!st.appLaunch; }
/** 앱은 마우스를 켜 뒀다는데 이 브라우저에는 꺼져 있을 때, 휠을 방향키로 바꾸지 말고 상태 답을 기다릴 창인가(#6739).
 *  방향키는 클로드의 이전 프롬프트를 불러온다. 답이 오면 추적이 켜지거나(스크롤) 꺼짐으로 확인된다(종전 방향키 스크롤). */
function wheelAwaitsMouse(st) {
  if (!st) return TERM_UI.harness === 'codex';   // 막 붙어 첫 답을 기다리는 중 — 코덱스에서 방향키는 언제나 이전 프롬프트다(#6768)
  const m = paneMouseMode(st);   // 답이 추적을 켤 창에서만 기다린다 — 'keep'(코덱스)에서 기다리면 휠이 영영 안 먹는다
  return m !== 'none' && m !== 'keep' && appOwnsScreen(st);
}
/** 이 상태블록이 마우스 트래킹 모드를 **말해주는가** — 순수(전역 의존 없음).
 *  tmux 는 mouse_*_flag 를 0/1 로 준다 → 안다. psmux(Windows 노드)는 그 포맷변수를 구현하지 않아 **전부 빈 값**으로
 *  온다(실측 psmux 3.3.7: `alt=1 any= btn= std= sgr= cmd=claude`) → 모른다. 서버가 mux=psmux 라고 알려주면 0 을 믿지
 *  않는다 — 틀린 0 을 믿으면 살아있는 앱의 마우스를 끄는 이 버그가 그대로 재발한다. 1 은 paneMouseMode 가 따로 믿는다(#6739).
 *  구 노드 번들(mux 토큰 없음)은 '전부 빈 값' 지문으로 psmux 를 알아본다(captureSafeBackend 와 같은 축). */
// ── 휠 폴백 래치 끊기 (#1943 후속) ─────────────────────────────────────────────
// alt-screen 인데 클라 xterm 의 마우스 트래킹이 꺼져 있으면 xterm 은 휠을 ↑/↓ 키로 폴백한다(xterm 의 정상 설계).
//  진짜 문제는 **그 상태에서 스스로 빠져나올 수 없다**는 것이다: 재동기 질의(handleTermData 의 드리프트 가드)는
//  `isMouseReport(d)` 일 때만 거는데, 트래킹이 꺼져 있으면 xterm 은 리포트 대신 화살표를 보내므로 그 조건이
//  **영영 성립하지 않는다** → 탭 전환·포커스·재연결 전까지 어긋난 채로 남는다(실측 2026-08-27: 강제로 한 번
//  끈 뒤 휠·이동을 24초간 계속해도 복구 신호가 한 번도 안 나갔다).
// 해법: 폴백이 **실제로 일어나는 그 순간**(휠 이벤트)에 상태를 물어 한 왕복으로 교정한다.
//  왕복은 매니지드 실측 중앙값 30ms(최대 64ms)라 사용자가 체감하기 전에 돌아온다.
// ⚠ 일반 화면(alt=false)의 휠은 폴백이 아니라 스크롤백 스크롤이다 — 건드리지 않는다.
// ⚠ 마우스를 정말 안 쓰는 alt 앱(less 등)에서도 질의는 나가지만 응답이 '꺼짐'이라 no-op 이고, 스로틀로
//   빈도가 묶인다(휠을 굴리는 동안 3초에 1회 이하 = display-message 한 번).
export const WHEEL_RESYNC_GAP_MS = 3000;
export function wheelResyncAction(s) {
  if (!s || !s.alt) return 'skip';                            // 일반 화면 — 폴백이 아니다
  if (s.mouseMode && s.mouseMode !== 'none') return 'skip';   // 리포트가 앱으로 나간다 — 정상
  const since = Number.isFinite(s.sinceProbe) ? s.sinceProbe : Infinity;
  return since >= WHEEL_RESYNC_GAP_MS ? 'probe' : 'throttle';
}
export function paneMouseKnown(st) {
  if (!st) return false;
  if (st.mux === 'psmux') return false;
  return !st.flagsMissing;
}
// xterm 이 내보낸 데이터가 마우스 리포트인가 — SGR(1006) `\e[<b;x;yM|m` · urxvt(1015) `\e[b;x;yM` · X10 `\e[M`+3바이트.
//  순수 함수(전역 의존 없음). 드리프트 가드에서만 쓴다.
export function isMouseReport(d) { return /^\x1b\[(<[0-9;]+[Mm]|[0-9;]+M|M)/.test(String(d || '')); }
/**
 * #4783 — 이 입력이 **사람이 친 것이 아니라** 터미널이 저절로 내보낸 것인가(순수).
 *  xterm(5.5.0)은 키 입력뿐 아니라 ① 마우스 위치 보고(앱이 마우스 추적을 켜면 — Claude Code 는 any-motion 을 켠다, 실측
 *  `mouse_any_flag=1`) ② 초점 보고(ESC[I · ESC[O — 앱이 1004 를 켜면) ③ 앱의 질의에 대한 자동 응답(장치 속성·커서 위치·모드·색 보고)을
 *  **같은 onData 로** 낸다(CoreService.triggerDataEvent 는 wasUserInput 과 무관하게 onData 를 쏜다). 그래서 «이 탭에서 조작했다»
 *  (userTyped)를 onData 로 세면 **마우스가 터미널 위를 지나가기만 해도** «조작함» 이 됐다 — 그 탭에서 세션이 꺼지면
 *  «직접 종료한 것이면 그대로 두시면 됩니다» 라는 거짓 배너가 떴다(상민님 2026-10-16 신고, #4783).
 *  ⚠ 수정자 F3(ESC[1;2R)이 커서 위치 보고와 모양이 같다 — 그 키 하나를 «조작» 으로 못 세는 쪽으로 틀린다(안전한 쪽).
 */
export function isAutoReply(d) {
  const x = String(d || '');
  if (!x) return false;
  if (isMouseReport(x)) return true;
  if (x === '\x1b[I' || x === '\x1b[O') return true;                                   // 초점 보고
  if (/^\x1b\[[?>=]?[0-9;]*c$/.test(x)) return true;                                  // 장치 속성(DA1·DA2·DA3)
  if (/^\x1b\[\??[0-9;]*[nR]$/.test(x)) return true;                                  // 상태·커서 위치 보고(DSR·CPR·DECXCPR)
  if (/^\x1b\[\??[0-9;]*\$y$/.test(x)) return true;                                  // 모드 보고(DECRPM)
  if (/^\x1b\[[0-9;]*t$/.test(x)) return true;                                        // 창 보고(크기·위치)
  if (/^\x1b\][0-9]+;[^\x07\x1b]*(\x07|\x1b\\)$/.test(x)) return true;                 // OSC 응답(색·제목 질의)
  if (/^\x1bP[\s\S]*\x1b\\$/.test(x)) return true;                                   // DCS 응답(DECRQSS·XTGETTCAP)
  return false;
}
// 클라 xterm 상태를 tmux pane 실상태에 맞춘다. 모든 쓰기는 '실제 불일치일 때만'(가드) — 일치하면 no-op.
export function applyPaneState(st) {
  if (!term || !st) return;
  st.harness = TERM_UI.harness;   // 노드의 보고엔 없다 — 연결 전에 받은 세션 메타가 안다(paneIsShell)
  lastKnownState = st;   // 소비되지 않는 사본 — forceRedraw 가 '캡처를 걸어도 되나'를 판단하는 근거
  pendingPaneState = st; // 바로 뒤따르는 백필의 커서 복원용
  lastStateAt = Date.now();
  // alt-screen 동기화 — 추측(옛 #252)이 아니라 tmux 실상태로. 앱 alt인데 클라 normal → 진입(#252 재접속 보정),
  //  앱 normal인데 클라 alt(stuck) → 복귀(프롬프트/입력 위·아래 어긋남 = 버그2 계열의 한 원인).
  try {
    const isAlt = !!(term.buffer && term.buffer.active && term.buffer.active.type === 'alternate');
    if (st.alt && !isAlt) { dlog('alt', '1049h (앱 alt · 클라 normal)'); term.write('\x1b[?1049h'); }
    else if (!st.alt && isAlt) { dlog('alt', '1049l (앱 normal · 클라 alt)'); term.write('\x1b[?1049l'); }
  } catch (_) { /* noop */ }
  // 마우스모드 동기화 — 앱이 mouse-off 했는데(재접속 갭에 1003l 놓침) 클라가 ON으로 굳으면 마우스 이동마다 셸에
  //  SGR 리포트가 주입돼 `;EB1` 류 garbage(버그1). tmux 실상태의 '트래킹 모드'(any>drag>std 우선)로 정확히 맞춘다 —
  //  단순 on↔off 뿐 아니라 '서브모드 불일치'(예: 클라 drag인데 앱 any)까지 교정하고, 이미 같은 모드면 no-op(flicker 없음).
  //  단, tmux flag 가 stale(앱은 죽었는데 플래그만 남음)이면 되살리지 않고 끈다 — paneMouseMode 참조.
  try {
    let xtMode = 'none';
    try { xtMode = (term.modes && term.modes.mouseTrackingMode) || 'none'; } catch (_) { /* noop */ }
    const xtOn = xtMode !== 'none';
    const wantMode = paneMouseMode(st);
    // 'keep' — 백엔드(psmux)가 마우스 flag 를 못 준다. 이 블록으로는 켤 수도 끌 수도 없다 → xterm 이 스트림에서 스스로
    //  추적한 모드를 그대로 둔다(#1535 윈도우 재발: 여기서 '없음'을 '꺼짐'으로 읽어 끄면 포커스마다 휠이 화살표가 된다).
    if (wantMode === 'keep') {
      if (xtOn) dlog('mouse', 'keep ' + xtMode + ' (백엔드가 flag 를 안 준다 · mux=' + (st.mux || '?') + ' cmd=' + (st.cmd || '?') + ')');
    } else if (wantMode === 'none') {
      // tmux 는 마우스 ON 이라는데 그 pane 에 앱이 없다 = 죽은 앱이 남긴 flag. 이 클라만 안 켜고 끝내면 tmux 의 잘못된
      //  진실은 그대로라 다른 클라·실 터미널 attach 는 계속 flood 를 받는다 → 서버에 pane 상태 복구를 요청한다(스로틀).
      if (st.mouseOn) requestMouseReset();
      if (xtOn) {
        // **왜** 껐는지를 남긴다(#1943 후속). 이 한 줄이 없어서 "휠이 화살표가 된다"의 트리거를 제보로만
        //  추정해야 했다 — 끈 순간의 근거(셸 오인인지 flag 0 인지)가 진단에 남으면 한 번의 제보로 확정된다.
        dlog('mouse', 'off ' + xtMode + ' ← ' + (paneIsShell(st) ? '포그라운드가 셸(cmd=' + st.cmd + ')' : 'tmux flag 전부 0')
          + ' · any=' + (st.any ? 1 : 0) + ' btn=' + (st.btn ? 1 : 0) + ' std=' + (st.std ? 1 : 0)
          + ' alt=' + (st.alt ? 1 : 0) + ' mux=' + (st.mux || '?'));
        term.write('\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l'); // 앱 off → 전 모드 해제
      }
    } else if (wantMode !== xtMode) {
      // 앱이 원하는 모드로 정확히 맞춘다(꺼져있었거나 다른 서브모드였거나). 다른 트래킹이 켜져있었으면 먼저 정리.
      dlog('mouse', xtMode + ' → ' + wantMode + ' (cmd=' + (st.cmd || '?') + ' sgr=' + (st.sgr ? 1 : 0) + ')');
      let seq = xtOn ? '\x1b[?1000l\x1b[?1002l\x1b[?1003l' : '';
      if (st.std) seq += '\x1b[?1000h';
      if (st.btn) seq += '\x1b[?1002h';
      if (st.any) seq += '\x1b[?1003h';
      if (st.sgr) seq += '\x1b[?1006h';
      term.write(seq);
    }
  } catch (_) { /* noop */ }
}
// stale 마우스모드를 tmux 쪽에서 지워달라고 요청한다(서버가 pane tty 에 DECRST → 고쳐진 상태를 되돌려줌).
//  스로틀 + 횟수 상한: 복구가 안 먹는 환경(권한 등)에서 상태 블록마다 재요청하면 세션마다 영구 백그라운드 루프가
//  된다(탭 수 × 세션 수만큼). 못 고쳐도 이 클라의 마우스는 이미 꺼져 있어(paneMouseMode) garbage 는 안 나므로,
//  몇 번 시도하고 포기해도 사용자가 보는 증상은 그대로 해결된 상태다.
function requestMouseReset() {
  const now = Date.now();
  if (mouseResetTries >= 3 || now - lastMouseResetAt < 10000) return;
  lastMouseResetAt = now; mouseResetTries++;
  if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ t: 'mr' })); } catch (_) { /* noop */ } }
}
/** FitAddon 이 **실제 레이아웃을 재서** 낸 값인가 — 순수(전역 의존 없음). d = proposeDimensions() 반환값.
 *  숨은 프레임에선 fit 이 성립하지 않는다: 부모(#term-host)가 display:none 이면 getComputedStyle().height 가
 *  'auto' 라 FitAddon 의 availableWidth/Height 가 NaN 이 되고(실측 xterm 5.5.0 · addon-fit 0.10.0), fit() 은
 *  NaN 가드에 걸려 **조용히 아무것도 안 하고** 돌아간다 → 터미널은 xterm 생성 기본값 **80x24 그대로** 남는다. */
export function fitMeasured(d) {
  return !!d && Number.isFinite(d.cols) && Number.isFinite(d.rows) && d.cols > 0 && d.rows > 0;
}
/** 지금 이 프레임이 서버에 창 크기를 통지해도 되나 — fit 이 성립할 때만 참.
 *
 *  ⚠ 못 잰 크기를 보내면 **남의 화면을 깬다**(2026-09-01 상민님 신고 · 브라우저·tmux 실측). 세션 화면은 탭마다 하나씩 살아 있고
 *   비활성 탭은 display:none 이라(web/v2/tabs.ts), 그 안에서 뜬 터미널 프레임은 fit 이 성립하지 않아 80x24 에
 *   머문다. 그 기본값을 그대로 통지하면 서버가 `refresh-client -C 80x24` 로 옮기고, window-size latest 인 tmux 는
 *   **그 세션의 창 전체를** 80x24 로 줄인다 — 같은 세션을 보고 있는 창에는 좌상단 80x24 만 그려지고 나머지가 빈다.
 *  ⚠⚠ 그리고 되돌릴 수 없다: control-mode 클라의 `refresh-client -C` 는 client_activity 를 갱신하지 않아
 *   **'최근 활동' 클라가 되지 못한다**(실측 tmux 3.3a — 입력조차 send-keys 명령이라 활동으로 안 잡힌다).
 *   즉 tmux-exec.ts ensureSessionOpts 가 기대하던 '포커스·화면 복구 때 다시 보내면 내 크기로 맞춰진다' 는
 *   **클라가 둘 이상이면 성립하지 않는다**(줄인 클라가 떨어져 나가야 원래 크기로 돌아온다).
 *  → 그래서 '보낼 수 없으면 보내지 않는다'가 유일하게 안전한 규약이다. 안 보내도 손해가 없다: 이 프레임이
 *    보이게 되는 순간 #term-host 의 ResizeObserver 가 발화해(0 → 실제 크기) 그때 제대로 재서 보낸다. */
function canReportSize() {
  try { return fitMeasured(fit && fit.proposeDimensions()); } catch (_) { return false; }
}
// ── 입력칸 접기(#5820, 폰) — 터미널을 접은 줄 수만큼 **더 길게** 잡는다 ────────────────────────────────
//  원준 2026-11-29 «상태줄은 자르지 말고 그 윗부분만 딱 자르면 되잖아». 터미널은 글자를 캔버스 한 장에 그려 가운데 줄만 뺄 수 없다.
//  그래서 PTY 를 «보이는 줄 + 접을 줄(foldRows)» 로 잡는다 — Claude Code 는 화면 맨 아래에 [입력칸][상태 줄] 을 그리므로
//  그 둘이 보이는 칸 밖으로 밀려나고, 대화는 화면 끝까지 내려온다. 상태 줄은 같은 색으로 다시 그려 맨 아래에 얹는다(foldStatusEl).
//  판정 · 켜고 끄기는 scanScreen 의 foldScan. 맞춤(fit)은 전부 이 함수를 지난다 — 안 지나면 접힌 줄 수를 잃고 칸이 다시 보인다.
let foldRows = 0;
let foldLockUntil = 0;
let foldStatusEl: HTMLElement | null = null;
function fitTerm(): void {
  if (!fit || !term) return;
  if (!foldRows) { fit.fit(); return; }
  let d: any = null;
  try { d = fit.proposeDimensions(); } catch (_) { d = null; }
  if (!fitMeasured(d)) { fit.fit(); return; }
  if (term.cols !== d.cols || term.rows !== d.rows + foldRows) term.resize(d.cols, d.rows + foldRows);
}
/** 오른쪽 스크롤 막대 자리를 칸으로 채운다(#5858, 상민님 2026-12-01 «웹터미널 화면 우측 가장자리에 비활성화된 스크롤바가 의미없이 자리차지하는데
 *  이거 없애고 웹터미널 내용 화면으로 채워줘»). 막대는 terminal.html 의 CSS 가 감춘다 — 그런데 FitAddon 0.10 은 칸 수를 낼 때 늘
 *  core.viewport.scrollBarWidth 를 뺀다(scrollback 0 일 때만 안 뺀다). 그 값은 xterm 5.5 가 open 때 **한 번** 잰 막대 폭이고, 재서 0 이면
 *  (맥의 덮는 막대 · 막대를 감춘 지금) 덮는 막대가 캔버스 밑에 깔리지 않게 15 로 친다. 그래서 막대를 감춰도 오른쪽 15px 가 빈 채로 남는다.
 *  xterm 안에서 이 값을 읽는 곳은 FitAddon 뿐이라(5.5.0 실측 — 생성자의 대입 둘이 전부) 0 으로 두면 칸이 오른쪽 끝까지 찬다.
 *  ⚠ 내부 값이다 — xterm 을 올리면(6.x 는 뷰포트를 새로 짰다) 이 자리를 다시 본다. 모양이 다르면 아무것도 안 한다(종전 폭 그대로). */
export function dropScrollbarGutter(t: any): void {
  try {
    const vp = t && t._core && t._core.viewport;
    if (vp && typeof vp.scrollBarWidth === 'number') vp.scrollBarWidth = 0;
  } catch (_) { /* noop */ }
}
// fit 후 '크기가 실제로 바뀐 경우에만' pty resize 전송 — 불필요한 SIGWINCH(→ 쉘 프롬프트 재출력이
//  tmux 히스토리에 중복으로 쌓이는 원인) 제거.
export function applyFit() {
  if (!fit || !term) return;
  if (!canReportSize()) return;   // 못 잰다 = 이 프레임은 안 보인다 — 기본값 80x24 를 통지하지 않는다(위 주석)
  try { fitTerm(); } catch (_) { /* noop */ }
  if (ws && ws.readyState === 1 && (term.cols !== lastCols || term.rows !== lastRows)) {
    lastCols = term.cols; lastRows = term.rows;
    dlog('fit', term.cols + 'x' + term.rows);
    try { ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); } catch (_) { /* noop */ }
    if (glassOn) settleRedrawSoon();
  }
}
// ── 카드에서 크기가 바뀐 뒤 화면을 다시 맞춘다(원준 2026-10-07 «창으로 띄워서 대화할 때 커서가 랙걸려서 새로고침·화면복구를 해야 한다») ──
//  카드가 되면 터미널이 한 번에 크게 줄고(세션 열 ~45줄 → 카드 ~11줄), 카드 크기를 끌거나 접었다 펴도 크기가 바뀐다.
//  크기가 바뀌는 순간 xterm 은 제 버퍼를 새 폭으로 다시 접고, 서버 쪽 tmux 는 제 방식으로 다시 접는다. 둘이 어긋나면
//  그 뒤의 커서 이동이 엉뚱한 줄을 지워 입력줄 · 커서가 제자리에 안 선다. [화면 복구]가 그것을 푸는 것은 tmux 의 화면을
//  다시 받아 오기 때문이다 — 사람이 누르기 전에 같은 일을 한다. 크기가 멈춘 뒤 한 번만(끄는 동안 여러 번 바뀌어도).
//  카드에서만 한다(glassOn = 카드인 동안 부모가 켠다). 세션 열의 터미널은 크기가 드물게 바뀌어 종전대로 둔다.
//  ⚠ 치는 중에는 미룬다(격리 리뷰): 재캡처는 화면을 지우고 다시 받는다 — 한글 조합 중이거나 방금(1초 안) 친 글자가 있으면
//   그 사이에 끼어 커서를 오히려 흔든다. 손이 멈출 때까지 다시 건다.
const SETTLE_REDRAW_MS = 800;
const SETTLE_QUIET_MS = 1000;
let settleRedrawTimer: ReturnType<typeof setTimeout> | null = null;
let lastInputAt = 0;   // 사람이 마지막으로 친 때(emitInput) — 재맞춤을 미룰지 가른다
function settleRedrawSoon(): void {
  if (settleRedrawTimer) clearTimeout(settleRedrawTimer);
  settleRedrawTimer = setTimeout(() => {
    settleRedrawTimer = null;
    if (imeComposing || Date.now() - lastInputAt < SETTLE_QUIET_MS) { settleRedrawSoon(); return; }
    if (ws && ws.readyState === 1) forceRedraw();
  }, SETTLE_REDRAW_MS);
}
// 창 드래그 중 리사이즈 폭주 방지 — 디바운스.
function doResize() { clearTimeout(resizeTimer); resizeTimer = setTimeout(applyFit, 130); }
// '화면 복구' 버튼 — fit + 크기 재전송 후, control mode 면 tmux 에서 화면을 다시 '캡처'해 깨끗이 복원한다.
//  (term.refresh 만으로는 이미 깨지거나 중복된 xterm 버퍼를 그대로 다시 그릴 뿐 → 리사이즈로 깨진 화면·이력
//   중복이 안 풀린다. capture-pane 백필은 clear + 현재 화면 재수신이라 그 상태를 실제로 복원한다.)
function forceRedraw() {
  if (!fit || !term) return;
  // 안 보이는 프레임에선 아무것도 하지 않는다 — 여기서 크기는 **무조건** 재전송되므로(아래) 못 잰 80x24 가
  //  그대로 나간다. visibilitychange 는 display:none 인 iframe 에도 똑같이 뜨므로(문서 가시성은 최상위 탭의
  //  것이다) 창을 한 번 다녀오면 숨은 세션 프레임까지 전부 이 경로를 탄다 — canReportSize 주석의 사고 경로.
  if (!canReportSize()) return;
  try { fitTerm(); } catch (_) { /* noop */ }
  if (ws && ws.readyState === 1) {
    lastCols = term.cols; lastRows = term.rows;
    try { ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); } catch (_) { /* noop */ }
    // 깨끗이 재캡처(+상태 동기화). ⚠ 단, **캡처가 스트림을 멈추는 조합엔 절대 보내지 않는다**(#1541) —
    //  이 경로는 새로고침 직후 자동(initialSettleRedraw)으로도, 탭 복귀(visibilitychange·focus)로도 돈다.
    //  여기가 안 막히면 방금 살려낸 스트림을 다시 잠근다(실측: 강력 새로고침 3회 중 2회 화면 상단이 어긋남).
    // ⚠⚠ '무조건 안전한 백엔드로 **확인된** 경우에만' 즉시 캡처한다 — 모르면 미룬다. 종전엔 미상을 '안전'으로
    //  접었는데(captureUnsafe(null)=false), 이 경로는 **첫 상태블록이 도착하기 전에** 먼저 돈다(폰트 로드는 캐시가
    //  더우면 수십 ms, 상태블록은 원격 노드 왕복이라 수백 ms). 그래서 새로고침마다 psmux 팬에 캡처가 나가 제어
    //  스트림이 통째로 멈췄고, 그 뒤 넛지·리사이즈가 전부 무시돼 화면이 빈 채로 굳었다(#1541 '하얀 화면'의 직접 원인).
    //  ⟳ 버튼(softReconnect)만 듣던 이유도 이것 — 그 경로는 새 attach 라 스트림이 새로 열린다.
    //  psmux 는 '지금 그 팬에 앱이 도는가'까지 봐야 하는데 그건 사본으로 못 믿는다 → 상태를 새로 물어 판정한다.
    if (ctrl && ctrl.isControl()) {
      if (!captureSafeBackend(lastKnownState)) {
        // 백엔드 미상 or psmux — 지금 캡처를 걸지 않는다. 상태를 먼저 물어 **갓 받은 사실**로 판정한다(state 핸들러).
        dlog('redraw', 'cap 보류 — 상태 질의 후 판정(backend=' + ((lastKnownState && lastKnownState.mux) || '미상') + ')');
        wantRedrawCap = true;
        try { ws.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ }
      } else {
        dlog('redraw', 'cap 전송(backend=' + lastKnownState.mux + ')');
        try { ws.send(JSON.stringify({ t: 'cap', n: BACKFILL_LINES, st: 1 })); armBackfillWatch(); } catch (_) { /* noop */ }
      }
    }
  }
  try { term.refresh(0, term.rows - 1); } catch (_) { /* noop */ }
}
// '화면 복구' 버튼(소프트 새로고침). forceRedraw(=fit+재캡처)는 '내용만' 다시 그려 깊은 클라 상태
//  (예: 재접속 시 alt-screen 누락, 렌더러 꼬임)는 못 고쳤다(페이지 새로고침으로만 풀리던 이유). 그래서
//  버튼은 ws 를 끊고 '재연결'한다 → 새 파서로 onopen 의 fit·크기재전송·백필(alt-screen 보정 포함)·재렌더를
//  다시 수행해 페이지 새로고침에 준하는 복구를 한다(이미 검증된 자동재연결 경로 재사용, tmux 세션은 영속).
function softReconnect() {
  if (sessionEnded) return;      // 종료된 세션엔 붙을 곳이 없다(#835) — 마지막 화면을 그대로 둔다
  focusOnNextOpen = true;        // #6458 — 사람이 누른 복구다. 붙으면 이어 칠 수 있게 초점을 돌려준다(자동 재연결은 안 준다)
  reattach();
  try { statusEl.textContent = '복구 중…'; statusEl.className = 'status'; } catch (_) { /* noop */ }
}
/** 새 제어 스트림으로 다시 붙어 현재 화면을 처음부터 받는다. 초점은 건드리지 않는다 — 사람이 누른 복구만 준다(softReconnect). */
function reattach() {
  if (sessionEnded) return;
  try { if (fit && term) fitTerm(); } catch (_) { /* noop */ }
  didBackfill = false;           // 재연결 시 현재 화면 백필을 다시 받게
  reconnectDelay = 250;          // 즉시성 — onclose 자동재연결이 곧바로 붙도록 짧게
  if (ws && ws.readyState <= 1) { try { ws.close(); } catch (_) { /* noop */ } } // onclose → scheduleReconnect → connectNow
  else { connectNow(); }         // 이미 끊겨 있으면 바로 연결
}
// 웹폰트(자체호스팅 D2Coding ~1.5MB·Google 라틴 글꼴)를 '명시적으로' 즉시 로드한다 — 새로고침 폰트
//  미적용의 근본 원인 차단. @font-face 는 '글리프가 실제로 그려질 때' lazy 로드되므로, 첫 진입처럼
//  한글이 아직 출력되기 전엔 D2Coding 다운로드가 시작조차 안 된다 → 이때 document.fonts.ready 는
//  '로드 중인 폰트 없음'으로 즉시 resolve 해버려(조기 resolve 함정) 폴백 글꼴 측정값이 굳는다. 그래서
//  document.fonts.load 로 한글 샘플과 함께 다운로드를 직접 트리거하고, 그 promise 가 '실제로' 끝난
//  시점을 잡아 재측정한다. (memo: 인자 없을 때 1회만 — 부팅 시 호출로 다운로드를 WS 와 병렬 시작.)
let fontReadyPromise = null;
function loadTermFonts(family?) {
  if (!(document.fonts && document.fonts.load)) return Promise.resolve();
  if (!family && fontReadyPromise) return fontReadyPromise;
  const sz = sessionFontSize(term?.options.fontSize);
  const fam = String(family || (term && term.options.fontFamily) || '');
  // 한글은 항상 D2Coding(폴백)에 의존 → 정자/볼드 둘 다 한글 샘플로 로드.
  const want = [['가힣글꼴', "'D2Coding'"], ['가힣글꼴', "bold 'D2Coding'"]];
  // 선택된 패밀리의 첫 라틴 글꼴도 같은 race 를 탄다 — 라틴 샘플로 함께 로드(monospace 등 시스템 키워드 제외).
  try {
    const first = fam.split(',')[0].trim();
    if (first && !/D2Coding/i.test(first) && !/^(ui-)?monospace$/i.test(first)) {
      want.push(['AaWgMm0', first], ['AaWgMm0', 'bold ' + first]);
    }
  } catch (_) { /* noop */ }
  const pr = Promise.all(want.map(([t, f]) => document.fonts.load(f.replace(/^(bold )?/, '$1' + sz + 'px '), t).catch(() => null)));
  if (!family) fontReadyPromise = pr;
  return pr;
}
// 폰트가 '실제로' 준비된 시점에 글자 셀 폭을 재측정한다 — fontSize 를 +1 했다 즉시 되돌려, xterm 의
//  CharSizeService 재측정 + 렌더러 글리프 아틀라스 재생성을 유발한다(환경설정에서 크기 바꿨다 되돌리면
//  정상화되는 것과 동일 원리). fit/refresh 만으로는 자간(특히 한글 더블폭 셀)이 폰트 로드 전 측정값으로
//  굳는 게 안 풀린다. 같은 값 재설정은 xterm 이 무변동으로 건너뛰므로 반드시 다른 값(+1)을 한 번 거친다.
function remeasureAfterFonts(family?) {
  const run = () => {
    try { const fs = term.options.fontSize; term.options.fontSize = fs + 1; term.options.fontSize = fs; } catch (_) { /* noop */ }
    try { requestAnimationFrame(forceRedraw); } catch (_) { forceRedraw(); } // 셀 px 변동 → grid 재맞춤·pty 재전송·재렌더
  };
  loadTermFonts(family)
    .then(() => (document.fonts && document.fonts.ready) || null) // 추가 안전망(레이아웃 settle)
    .then(() => setTimeout(run, 30))
    .catch(() => setTimeout(run, 120));
}
// 첫 진입 시 화면이 창에 안 맞게 그려지는 문제 해소 — 마운트 직후 applyFit 은 웹폰트 로드 전에 셀 크기를
//  재 cols/rows 가 어긋날 수 있다. 그래서 '폰트 실제 준비 + 소켓 open' 이후 자동 1회 재측정·재그림. 가드로 1회만.
function initialSettleRedraw() {
  if (didInitialFit) return;
  didInitialFit = true;
  remeasureAfterFonts();
}

function loadRenderer() {
  try {
    if (window.WebglAddon && window.WebglAddon.WebglAddon) {
      const w = new WebglAddon.WebglAddon();
      w.onContextLoss(() => { try { w.dispose(); } catch (_) { /* noop */ } try { if (window.CanvasAddon) term.loadAddon(new CanvasAddon.CanvasAddon()); } catch (__) { /* DOM */ } });
      term.loadAddon(w);
      return;
    }
  } catch (_) { /* webgl 불가 → canvas */ }
  try { if (window.CanvasAddon && window.CanvasAddon.CanvasAddon) term.loadAddon(new CanvasAddon.CanvasAddon()); } catch (_) { /* DOM 폴백 */ }
}

// 복사/붙여넣기 — Ctrl/Cmd+C(선택 있으면 복사, 없으면 SIGINT 통과) · Ctrl/Cmd+V(붙여넣기).
//  http(비보안 origin)에선 navigator.clipboard 가 없어 execCommand 폴백, 붙여넣기는 네이티브 paste 이벤트로 흘림.
function execCopy(text) {
  let ok = false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    ok = !!document.execCommand('copy'); document.body.removeChild(ta);
  } catch (_) { /* noop */ }
  try { term.focus(); } catch (_) { /* noop */ }
  return ok;
}
// 동기 복사(#1117 버그C) — '사용자 제스처 핸들러 안'에서만 유효. 일회용 copy 리스너로 원하는 텍스트를 실어
//  execCommand('copy')로 그 자리에서 커밋한다: 권한 프롬프트·secure-context 요구·비동기 제스처 만료가 전부 없어
//  사파리 포함 모든 브라우저에서 동작하는 가장 호환적인 경로다(포커스도 안 건드림 — execCopy 와 달리 무부작용).
//  stopImmediatePropagation: xterm 의 element 'copy' 리스너가 자기 선택 텍스트로 clipboardData 를 되덮지 못하게.
function copySyncViaEvent(text) {
  let ok = false;
  const fill = (e) => {
    try { e.clipboardData.setData('text/plain', text); e.preventDefault(); e.stopImmediatePropagation(); ok = true; } catch (_) { /* noop */ }
  };
  try {
    document.addEventListener('copy', fill, true);
    document.execCommand('copy');
  } catch (_) { /* noop */ }
  document.removeEventListener('copy', fill, true);
  return ok;
}
// 제스처 밖(OSC52 등)에서 쓰기가 거부된 텍스트 — 다음 사용자 제스처(키/마우스)에서 동기 플러시한다(사파리 폴백).
//  플러시는 포커스를 안 건드리는 copySyncViaEvent 만 쓴다(임시 textarea 방식은 진행 중인 키 입력을 삼킬 수 있다).
let pendingCopy = null;
function stashPendingCopy(text) { pendingCopy = text; dlog('copy-stash', 'len=' + text.length); }
function flushPendingCopy(ev) {
  if (!pendingCopy) return;
  // ⚠ IME 조합을 절대 건드리지 않는다 — 조합 중 keydown 에서 execCommand/클립보드 조작이 돌면 사파리가
  //  조합을 그 자리에서 중단시켜 음절이 첫 자모만 커밋된다("안녕하" → "ㅇㄴㅎ", #1117 사파리 실기기 실측).
  //  조합이 아닌 다음 제스처(스페이스·클릭 등)에서 플러시해도 늦지 않다.
  if (imeComposing || (ev && (ev.isComposing || ev.keyCode === 229))) return;
  const t = pendingCopy;
  pendingCopy = null; // 재시도 폭주 금지 — 이 제스처에서 아래 두 경로로 끝낸다(매 키마다 되풀이하며 입력을 방해했던 회귀의 원인)
  if (copySyncViaEvent(t)) { dlog('copy-flush-ok', 'sync len=' + t.length); return; }
  // 여기는 '진짜 사용자 제스처 핸들러 안'이라 사파리도 writeText 를 허용한다 — 동기 경로가 안 통하면 이걸로 1회.
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(t).then(() => dlog('copy-flush-ok', 'api len=' + t.length), () => dlog('copy-flush-fail'));
  } else dlog('copy-flush-fail');
}
document.addEventListener('keydown', flushPendingCopy, true);
document.addEventListener('mousedown', flushPendingCopy, true);
// 복사 진입점. gesture=true 는 '사용자 제스처 핸들러 안'(키다운·클릭) 호출 표시 — 동기 경로를 1순위로 쓴다.
//  ⚠ 순서가 수정의 핵심(#1117 버그C): 예전엔 writeText(비동기) 먼저 → 실패 시 execCommand 폴백이었는데, 사파리는
//  writeText 를 제스처 밖/비동기로 판정해 거부하고, 그 rejection 이 돌아올 땐 제스처가 만료돼 폴백도 죽었다
//  → '사파리에선 복사가 아예 안 됨'(비나 제보). 제스처 안에서는 동기 경로부터, 비동기 API 는 마지막 폴백.
export function copyText(text, silent?, gesture?) {
  if (!text) return;
  // 동기 경로는 '명시적으로 제스처 핸들러 안'이라고 표시된 호출만 탄다. userActivation.isActive 추정은 쓰지
  //  않는다 — OSC52 가 최근 클릭/키의 활성화 창(수 초) 안에 도착하면 제스처 밖인데도 execCopy(임시 textarea
  //  포커스 이동)가 돌아 타이핑 중 IME 조합을 끊었다(#1117 사파리 한글 깨짐 회귀의 한 축).
  const inGesture = !!gesture;
  if (inGesture && copySyncViaEvent(text)) dlog('copy-ok', 'sync len=' + text.length);
  else if (inGesture && execCopy(text)) dlog('copy-ok', 'exec len=' + text.length);
  else if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(
      () => dlog('copy-ok', 'api len=' + text.length),
      () => { dlog('copy-fail', 'api len=' + text.length); stashPendingCopy(text); });
  } else if (!execCopy(text)) stashPendingCopy(text);
  if (!silent) toast('복사했습니다.');
}
// 사파리 OSC52 사전 커밋(#1117 버그C): 사파리는 제스처 밖 클립보드 쓰기를 거부해 OSC52(앱 복사 신호) 자동 쓰기가
//  조용히 실패한다. 그래서 '복사 의도가 확실한 제스처'(마우스모드 앱 화면의 Ctrl/Cmd+C)에서 ClipboardItem 에
//  promise 를 실어 write 를 '먼저' 시작해 두고, 곧 도착할 OSC52 데이터로 resolve 한다(WebKit 이 공식 지원하는
//  비동기 복사 패턴). 시간 안에 안 오면 reject — 실패한 write 는 클립보드를 바꾸지 않는다. 크롬은 불필요(직접 쓰기 허용).
let osc52Resolve = null, osc52Timer = null;
function armClipboardPromise() {
  if (!IS_SAFARI || !window.ClipboardItem || !(navigator.clipboard && navigator.clipboard.write)) return;
  if (osc52Resolve) return; // 이미 대기 중 — 중복 커밋 금지
  try {
    const p: any = new Promise((res, rej) => {
      osc52Resolve = (t) => { res(new Blob([t], { type: 'text/plain' })); };
      osc52Timer = setTimeout(() => { osc52Resolve = null; rej(new Error('osc52-timeout')); }, 2000);
    });
    navigator.clipboard.write([new ClipboardItem({ 'text/plain': p })])
      .then(() => dlog('copy-ok', 'osc52-armed'), () => dlog('copy-arm-miss'));
    dlog('copy-arm');
  } catch (_) { osc52Resolve = null; }
}
// 선택 없는 Cmd+C 안내(브리지 미발동 시). 연타에 시끄럽지 않게 8초 rate-limit.
let copyHintAt = 0;
function copyHintToast() {
  if (Date.now() - copyHintAt < 8000) return;
  copyHintAt = Date.now();
  toast('복사할 글을 선택하지 않았습니다. 드래그하거나 더블클릭해 선택한 뒤 ⌘C를 누르세요. 안 되면 Shift를 누르고 드래그하세요');
}
// 브리지는 됐는데 앱이 복사 신호(OSC52)를 안 보낸 경우의 안내(#1646). 종전엔 아무 반응이 없어서
//  "⌘C 를 눌렀는데 아무 일도 안 일어난다"가 됐다 — 사용자는 실패했다는 사실조차 알 수 없었다.
//  사파리 사전 커밋(armClipboardPromise)의 2초 창보다 뒤에 뜬다. OSC52 가 오면 조용히 취소된다(성공은 무음).
//  [#3778] 두 가지 거짓 실패를 막는다 — 실제로는 복사됐는데 "복사되지 않았어요"가 뜨던 것.
//   ① Claude Code(2.1.x)는 **드래그를 놓는 순간 자동복사**(copyOnSelect 기본 켜짐)해 OSC52 를 그때 보내고, 그 뒤의
//      Ctrl+C 는 복사 없이 **선택만 해제**한다(바이너리 실측: `if(copyOnSelect) clearSelection() else copySelection()`).
//      그래서 브리지 ^C 뒤엔 신호가 안 오는 게 정상이다 → 이 선택 제스처(appSelectAt) **이후에 이미 신호가 왔으면** 성공.
//   ② 신호가 2.5초를 넘겨 늦게 오면(앱 바쁨·회선) 안내가 먼저 뜬다 → 도착 즉시 떠 있는 안내를 거둔다(retract).
let bridgeMissTimer = null, bridgeMissToast = null;
function armBridgeMissHint() {
  clearTimeout(bridgeMissTimer);
  const selAt = appSelectAt;
  bridgeMissTimer = setTimeout(() => {
    bridgeMissTimer = null;
    if (lastOsc52At >= selAt) { dlog('bridge-miss-skip', 'osc52-on-select'); return; } // ① 선택 직후 자동복사가 이미 왔다
    dlog('bridge-miss');
    bridgeMissToast = toast('복사됐는지 확인하지 못했습니다. 붙여넣기가 안 되면 화면에서 Shift를 누르고 드래그해 선택한 뒤 ⌘C를 누르세요', true);
  }, 2500);
}
function cancelBridgeMissHint() {
  if (bridgeMissTimer) { clearTimeout(bridgeMissTimer); bridgeMissTimer = null; }
  if (bridgeMissToast) { // ② 늦게라도 신호가 왔다 — 이미 띄운 실패 안내는 거짓이니 거둔다
    try { bridgeMissToast.remove(); } catch (_) { /* noop */ }
    bridgeMissToast = null; dlog('bridge-miss-retract');
  }
}
// 앱(마우스모드) 화면의 '선택 제스처' 관측(#1117 버그C) — xterm 이 앱으로 보내는 SGR 마우스 리포트(onData 로
//  나가는 \e[<b;x;y M/m)를 읽어 앱 화면에 선택이 생겼는지 본다. 선택을 만드는 제스처는 둘이다:
//   ① 드래그 — 누름(버튼 0~2) → 눌린 채 이동 → 뗌.
//   ② 같은 자리 연속 클릭 — 더블클릭=단어, 트리플클릭=줄(#1646 제보: 더블클릭으로 선택했는데 ⌘C 가 먹지
//      않고 "복사할 선택이 없어요"만 떴다. 종전 관측기는 ①만 알아서 연타를 '제자리 클릭'으로 흘렸다).
//  제자리 단일 클릭·일반 키보드 입력은 해제 — Claude 는 클릭·타이핑에 선택을 잃는다. 휠(64+)과
//  호버 이동(버튼비트 3)은 선택 상태와 무관. ESC 로 시작하는 onData(방향키 등)는 선택을 건드리지 않는다.
let dragPress = null, dragMoved = false;
// 연속 클릭 판정 — 같은 셀에서 임계 안에 이어진 클릭만 한 묶음으로 센다. 임계를 넘거나 자리가 바뀌면 새 묶음(=단일 클릭).
const MULTI_CLICK_MS = 600;
let clickRun = 0, clickAt = 0, clickPos = '';
// 앱 선택 해제 — 관측 상태를 한 군데서 지운다(클릭 이력까지: 타이핑 직후 클릭 1회가 직전 연타에 이어붙어
//  '더블클릭'으로 오인되면 선택 없는 ^C 가 나간다).
function clearAppSelect() { appDragSelect = false; clickRun = 0; clickAt = 0; clickPos = ''; }
function trackAppMouse(d) {
  if (!(d.charCodeAt(0) === 0x1b && d.charCodeAt(1) === 0x5b && d.charCodeAt(2) === 0x3c)) { // '\e[<' 아님
    if (d.charCodeAt(0) !== 0x1b) clearAppSelect(); // 일반 타이핑/IME — 앱 선택 해제로 간주
    return;
  }
  const re = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
  let m;
  while ((m = re.exec(d))) {
    const b = Number(m[1]) & ~(4 | 8 | 16); // Shift/Meta/Ctrl 수정자 비트 제거
    const isUp = m[4] === 'm';
    if (b >= 64) continue;                                    // 휠 — 선택과 무관
    if (b >= 32) { if (!isUp && (b & 3) !== 3 && dragPress) dragMoved = true; continue; } // 눌린 채 이동(호버 3 제외)
    if (!isUp) {
      dragPress = m[2] + ',' + m[3]; dragMoved = false;
      lastPress = { row: Number(m[3]) - 1, col: Number(m[2]) - 1, at: Date.now() }; // #4406 앱이 본 누름 — 합성 누름이 더블클릭으로 안 읽히게
    } else {
      const pos = m[2] + ',' + m[3];
      const now = Date.now();
      if (dragPress && (dragMoved || dragPress !== pos)) {     // ① 드래그 — 연타 이력과는 무관한 새 선택
        const [pc, pr] = dragPress.split(',').map(Number);   // #4406 사람이 끈 방향 — Shift+화살표가 이어받을 때 앵커 쪽
        lastUserDrag = { press: { row: pr - 1, col: pc - 1 }, release: { row: Number(m[3]) - 1, col: Number(m[2]) - 1 }, at: now };
        appDragSelect = true; clickRun = 0; clickAt = 0; clickPos = '';
      } else {                                                 // ② 제자리 클릭 — 연타면 앱이 단어·줄을 선택한다
        clickRun = (clickPos === pos && now - clickAt <= MULTI_CLICK_MS) ? clickRun + 1 : 1;
        clickAt = now; clickPos = pos;
        appDragSelect = clickRun >= 2;
      }
      if (appDragSelect) { appSelectAt = now; dlog('app-drag-select', 'run=' + clickRun); }
      dragPress = null; dragMoved = false;
    }
  }
}
// 동일 청크 반복 전송 워치독(#1117 버그A) — '어떤 키를 눌러도 같은 문자열이 입력'되는 병리 상태를 감지한다.
//  6자 이상 동일 데이터가 2초 안에 3회 연속 나가는 건 정상 타이핑·IME 로는 안 나오는 패턴 → 히든 textarea 를
//  청소해 그 자리에서 자가치유하고 진단에 남긴다. 전송 차단은 하지 않는다(오탐 시 정상 입력을 삼키지 않도록
//  보수적으로 — setupTextareaHygiene 이 원인 자체를 없애므로 이 워치독은 최후 안전망 + 관측 장치다).
let repChunk = '', repCount = 0, repAt = 0;
function spamGuard(d) {
  if (d.length < 6 || d.charCodeAt(0) === 0x1b) { repChunk = ''; repCount = 0; return; }
  if (d === repChunk && Date.now() - repAt < 2000) {
    if (++repCount >= 3) {
      repCount = 0;
      dlog('spam-detect', 'x3 ' + diagPreview(d));
      try { const ta = term.textarea; if (ta && !imeComposing && ta.value) { dlog('spam-clean', diagPreview(ta.value)); ta.value = ''; } } catch (_) { /* noop */ }
    }
  } else { repChunk = d; repCount = 1; }
  repAt = Date.now();
}
// ── 사파리 무(無)조합이벤트 IME 어댑터(#1300) ──
// 실측(사파리 26.3, 실기기 트레이스): 한글 입력 시 composition 이벤트가 '전혀' 발화되지 않는다. 첫 자모는
//  insertText(게다가 input 이 keydown 229 보다 먼저 도착), 이후 음절 조합은 insertReplacementText 로 textarea 를
//  직접 치환한다. xterm(5.5)의 IME 처리는 composition 이벤트에 전적으로 의존하고 input 은 insertText 만
//  (_keyDownSeen 레이스로 산발적으로) 처리하므로 — 완성 음절은 영영 전송되지 않고 첫 자모만 새어 나갔다
//  ("안녕하세요" → "ㅇㄴㅎ세요"). textarea 안에는 문장이 완벽하게 조합돼 있었다(전송 계층만 실패).
// 해법: xterm 이 듣지 않는 beforeinput 에서 음절 상태를 우리가 추적해 '즉시 에코'한다 — 네이티브 앱처럼
//  조합 과정이 실시간으로 보인다(사용자 피드백: 확정 시점 보류 방식은 표시가 너무 늦었다).
//  불변식 — 출력 스트림 = 사파리 IME 가 textarea 에 조합한 결과와 '키 단위로' 동일.
//  · 한글 단일문자 insertText → 즉시 전송 + 에코 추적(imeEcho).
//  · insertReplacementText(음절 치환: 아→안) → DEL(\x7f)+새 음절을 '한 메시지'로 전송(지우고 다시 쓰기 —
//    라인 편집기(CC 입력창·zsh·vim insert)는 DEL 을 문자 단위로 처리해 CJK 폭과 무관하게 정확). 빈 치환은 DEL 만.
//  · 비IME 키다운(Space/Enter 등) = IME 커밋 신호 → 에코 추적만 해제(이미 다 전송돼 있음 — 지연 0).
//    커밋 뒤 치환이 오는 비정상 순서엔 DEL 없이 새로 쓴다(엉뚱한 글자를 지우지 않게 방어적).
//  · xterm 이 같은 이벤트로 유출하는 자모는 이벤트 단위로 1회 삼킨다(imeSwallow — beforeinput 에서 예약,
//    우리 input 리스너(xterm 것보다 뒤에 등록됨)에서 해제 → 정상 반복 타이핑엔 절대 안 걸림).
//  · 진짜 composition 이벤트가 관측되면(imeComposing) 어댑터는 물러난다(구형 사파리 = xterm 경로 존중). 비사파리 미설치.
let imeEcho = '', imeEchoDone = '', imeSwallow = null;
const HANGUL_CH_RE = /^[ㄱ-ㆎ가-힣]$/; // 호환 자모 + 완성형 음절 1글자
const MODIFIER_KEYCODES = { 16: 1, 17: 1, 18: 1, 20: 1, 91: 1, 93: 1 }; // Shift·Ctrl·Alt·CapsLock·Meta — 자체로는 IME 커밋이 아니다
export function setupWebkitImeAdapter() {
  if (!IS_SAFARI) return;
  const ta = term.textarea;
  if (!ta) return;
  ta.addEventListener('beforeinput', (e) => {
    if (imeComposing) return; // 진짜 조합 이벤트가 있는 환경 — xterm 의 CompositionHelper 가 담당
    const t = (e && e.inputType) || '', d = (e && e.data) || '';
    if (t === 'insertReplacementText') {
      // 커밋 재확인 치환(#1300 후속): 사파리는 다른 키 입력 시 '마지막 음절을 같은 값으로 치환'하며 커밋한다
      //  (예: 안녕하세요 + Shift+1 → repl 요 → ins !). 이미 에코된 값과 같으면 보낼 게 없다 — 스킵하지 않으면
      //  키다운 리셋과 맞물려 DEL 없는 재전송이 되어 '마지막 글자 반복'(안녕하세요요!)이 난다(실기기 제보).
      if (d && d === imeEcho) { dlog('ime', 'repl=echo skip'); return; }
      if (d && !imeEcho && d === imeEchoDone) { imeEchoDone = ''; dlog('ime', 'repl=done skip'); return; } // 키다운 리셋 '직후' 도착한 커밋 치환(이벤트 순서 변형 방어)
      const seq = (imeEcho ? '\x7f' : '') + d;                   // 에코된 음절 지우고 새 상태로(커밋 후 새 내용이면 DEL 생략)
      if (seq) sendInput(seq);
      imeEcho = d;
      dlog('ime', 'repl ' + diagPreview(d, 8));
      return;
    }
    if (t === 'insertText' && d && (imeEcho || (d.length === 1 && HANGUL_CH_RE.test(d)))) {
      imeSwallow = d;                                            // xterm 의 산발 유출(같은 이벤트) 1회 삼킴 예약
      userTyped = true;                                          // #1059 — 어댑터 경로 타이핑도 사용자 입력이다
      sendInput(d);                                              // 즉시 에코 — 지연 없음
      imeEcho = (d.length === 1 && HANGUL_CH_RE.test(d)) ? d : ''; // 한글이면 이후 치환 대상, 비한글(숫자 등)은 불변
      imeEchoDone = '';                                          // 새 입력 시작 — 직전 커밋 기억은 무효
      clearAppSelect();                                          // 타이핑 = 앱 선택 해제 — 이 경로는 handleTermData(trackAppMouse)를 안 지나므로 여기서(#1117 Cmd+C 게이팅과 정합)
      dlog('ime', 'echo ' + diagPreview(d, 8));
    }
  }, true);
  // xterm 의 input 리스너보다 '뒤'에 등록되므로, 이 시점이면 xterm 의 (있었다면) 유출 전송이 끝났다 — 삼킴 해제.
  ta.addEventListener('input', () => { imeSwallow = null; }, true);
}
// 키/IME/마우스 입력(xterm onData)의 단일 처리 본체 — boot 가 term.onData 에 '한 번만' 등록한다.
//  최상위 함수로 분리한 이유: 회귀 테스트(src/terminal-client-input.test.ts)가 실제 배선 그대로 직접 호출한다(#1117).
// ── 마우스 리포트 코얼레싱(#1437, 2026-08-26) — claude alt-screen 은 리포트마다 화면 전체를 다시 그린다.
//  트랙패드 스크롤·호버(1003 any-motion)는 초당 수십 리포트를 뿜어 재그리기를 겹겹이 쌓아 스크롤이 밀렸다
//  (실측: 세션 컨테이너 부하 아님 — CPU 스로틀 0·메모리 압박 0. 파이프에 쌓인 프레임 수가 지연이었다).
//  한 프레임에 온 리포트를 **바이트 하나도 안 버리고**(휠 노치·press/release 보존) 이어붙여 1회 ws 프레임으로
//  보낸다 — claude 는 그 배치를 한 번에 읽어 재그리기도 한 번으로 접는다. 지연은 최대 1프레임(≈16ms)뿐.
let mouseReportBuf = '';
let mouseFlushArmed = false;
const scheduleMouseFrame = (typeof requestAnimationFrame === 'function')
  ? (fn: () => void) => requestAnimationFrame(fn)
  : (fn: () => void) => setTimeout(fn, 16);
// 버퍼된 마우스 리포트를 한 프레임으로 내보낸다(테스트가 동기로 부를 수 있게 export). 비면 no-op.
export function flushMouseReports(): void {
  if (!mouseReportBuf) return;
  const d = mouseReportBuf; mouseReportBuf = ''; mouseFlushArmed = false;
  emitInput(d); // #4406 — 합성 선택 op 와 섞이지 않게 같은 문으로
  // 드리프트 가드(#1302) — 리포트가 '실제로 나가는' 이 순간에만, 마지막 상태동기가 낡았을 때만 물어본다.
  if (Date.now() - lastStateAt > 8000 && Date.now() - lastMouseProbeAt > 8000) {
    lastMouseProbeAt = Date.now();
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ } }
  }
}
export function handleTermData(d) {
  //  #1059 — 이 탭에서 입력이 있었다 = 세션이 죽으면 '내가 끝냈을 수 있다'(자동 복원 금지).
  //  ⚠ #4783 — 터미널이 저절로 내보낸 것(마우스·초점·자동 응답)은 세지 않는다(isAutoReply 머리말 — 마우스만 지나가도 «조작함» 이었다).
  if (!isAutoReply(d)) userTyped = true;
  // 사파리 IME 어댑터의 삼킴(#1300) — beforeinput 이 예약한 '그 이벤트의 xterm 유출' 1회만 걸러낸다.
  if (imeSwallow !== null && d === imeSwallow) { imeSwallow = null; dlog('ime', 'swallow ' + diagPreview(d, 8)); return; }
  // 실제 전송 바이트 트레이스(IME 트레이스와 짝) — 마우스 리포트는 제외(링버퍼 오염 방지).
  if (!(d.charCodeAt(0) === 0x1b && d.charCodeAt(1) === 0x5b && d.charCodeAt(2) === 0x3c)) dlog('out', diagPreview(d, 16));
  // 되돌리기용 타이핑 세기(#3778) — 실제로 PTY 로 나가는 바이트가 정본이라 IME·붙여넣기까지 저절로 맞는다.
  //  Enter(\r)는 «보냈다» = 입력칸이 비었다는 뜻이라 스택을 통째로 비운다(안 비우면 새 프롬프트에 옛 글이 들어간다).
  if (!undoBusy) {
    //  #5332 — 캐럿 이동(손으로 친 방향키 포함)도 기록을 버린다: 기록은 전부 «캐럿이 그 자리» 전제다(isCaretMove 머리말).
    if (d === '\r' || isCaretMove(d)) undoStack.reset();
    else { const n = countTyped(d); if (n === null) undoStack.breakRun(); else undoStack.typeText(d); }
  }
  trackAppMouse(d);       // 앱 드래그 선택 관측(#1117 버그C — Cmd+C 브리지 발동 조건, 일반 타이핑 시 해제)
  spamGuard(d);           // 동일 청크 반복 전송 감지 → textarea 자가치유 + 진단(#1117 버그A 안전망)
  cancelPromptSeek(true); // 질문 위치 자동 탐색 중 사용자가 입력하면 즉시 중단(#967 — 사용자 조작 우선)
  // Shift+Enter 승격: 이 keydown 이 낸 '\r' 을 '\x1b\r'(Option+Enter 와 동일 = 줄바꿈)로 바꿔 보낸다. 음절 등 다른 데이터는 그대로.
  if (shiftEnterPending && d === '\r') { shiftEnterPending = false; d = '\x1b\r'; }
  // 마우스 리포트(호버·휠)는 프레임당 1회로 합쳐 보낸다(위 mouseReportBuf 주석). 드리프트 가드는 flush 안.
  if (isMouseReport(d)) {
    mouseReportBuf += d;
    if (!mouseFlushArmed) { mouseFlushArmed = true; scheduleMouseFrame(flushMouseReports); }
    return;
  }
  // 비-마우스 입력 — 버퍼된 마우스를 먼저 비워 순서를 지키고(마우스→키), 즉시 보낸다(에코 지연 0).
  flushMouseReports();
  emitInput(d); // #4406 — 선택을 지우는 중에 친 글자는 ⌫ 뒤로(순서 보존)
}
// 복사 경로는 셋 — ① 선택 후 Ctrl/Cmd+C (setupClipboard) ② '복사' 류 버튼 클릭 ③ 앱(Claude Code)의 OSC52 복사 신호.
//  · [#972] copy-on-select(드래그 놓는 즉시 자동복사, #252)는 되살리지 않는다 — 미세한 클릭드래그(4px)에도
//    클립보드가 덮여 "엄한 걸 눌렀는데 복사됐다"의 주범이라 #967 이 제거했다. 선택은 그대로 되고, 드래그로는
//    자동복사하지 않는다. 셸/Claude 모두 선택 후 Ctrl/Cmd+C 로 복사(Claude 마우스모드에선 Shift+드래그로 선택).
//  · [#972] OSC 52 = 앱(Claude Code 등)이 '이 텍스트를 클립보드에 넣어줘'라고 보내는 표준 신호. 웹터미널+tmux+ssh
//    너머라 그냥 두면 Claude 의 'copied N chars' 가 맥북 클립보드까지 안 닿는다(그 세션 tmux 버퍼엔 들어가도 다른
//    세션·로컬엔 못 붙임 — 사용자 신고 #972). #252 원본대로 디코드해 브라우저 클립보드에 **조용히**(토스트·배너 없이)
//    직접 쓴다 → Claude 네이티브 복사가 실동작. tmux set-clipboard 가 on|external 이면 OSC52 가 xterm 까지 통과(현재 external).
//    ⚠ #967 이 넣었던 '복사 확인 배너'는 되살리지 않는다 — 배너가 거슬렸던 게 #762 신고였다. OSC52 는 배너 없이 쓴다.
export function setupOscClipboard() {
  try {
    term.parser.registerOscHandler(52, (data) => {
      try {
        const i = data.indexOf(';');
        const b64 = i >= 0 ? data.slice(i + 1) : data;
        if (b64 && b64 !== '?') {
          let text = '';
          try { text = decodeURIComponent(escape(atob(b64))); } catch (_) { try { text = atob(b64); } catch (__) { text = ''; } }
          if (text && Date.now() < swallowOscUntil) {
            // #4406 — 우리가 지우려고 세운 합성 선택에 앱이 붙이는 자동복사. 선택만으로 클립보드를 덮지 않는다(잘라내기는 우리가 쓴다).
            swallowOscUntil = 0;
            dlog('osc52', 'swallow synth len=' + text.length);
          } else if (text) {
            dlog('osc52', 'len=' + text.length);
            lastOsc52At = Date.now();
            cancelBridgeMissHint(); // 앱 복사 신호 도착 — 브리지는 성공했다(안내 취소·이미 뜬 안내는 철회, 성공은 무음)
            // 사파리에서 Ctrl/Cmd+C 제스처가 promise 를 미리 커밋해 뒀으면(armClipboardPromise) 그걸 resolve —
            //  제스처 밖 writeText 거부를 우회해 앱 복사가 실제로 클립보드에 닿는다. 그 외(크롬 등)는 직접 쓴다.
            if (osc52Resolve) { const r = osc52Resolve; osc52Resolve = null; clearTimeout(osc52Timer); r(text); }
            else copyText(text, true); // 앱이 이미 'copied' 안내하므로 토스트는 생략
          }
        }
      } catch (_) { /* noop */ }
      return true; // 처리함(앱으로 다시 안 흘림)
    });
  } catch (_) { /* noop */ }
}
// 입력(키스트로크/시퀀스)을 PTY 로 전송 — onData 와 동일 경로(터미널로 흘러 안에서 도는 프로그램이 받음).
function sendInput(d) {
  //  #5332 — 웹이 보내는 이동(⌘←/→·⌥←/→·⇧ 넓히기·걷기·⌘↑/↓)은 handleTermData 를 안 지나 되돌리기 기록이 몰랐다 — 그 뒤 ⌘Z 가
  //   옮겨진 캐럿 앞을 백스페이스로 지웠다. 여기서 같은 규칙(isCaretMove → 기록 버리기)을 건다.
  if (!undoBusy && isCaretMove(d)) undoStack.reset();
  emitInput(d);
} // #4406 — 선택 지우기(op)가 도는 동안은 줄 선다(emitInput)
// 붙여넣기 위생(#1117 버그B) — 클립보드가 어디서 왔든(타 터미널 화면·웹페이지·앱) '보이는 텍스트'만 넣는다.
//  · CR/CRLF/유니코드 줄구분자(U+2028/29) → \n 정규화 — 터미널에서 \r 은 Enter 로 해석돼 의도치 않은 '제출'이 된다.
//  · ESC 시퀀스(CSI/OSC/DCS/…)·C0 제어문자(탭·개행 제외)·C1 제거 — ① 화면캡처 유래 제어 바이트(커서이동·삭제·색)가
//    입력창에서 '유령 타이핑/지움'으로 재생되는 것(#1117 제보: 꺾쇠·지운 흔적이 붙여넣어짐)을 차단하고,
//    ② bracketed paste 조기 종료 주입(내용 속 \e[201~ 가 괄호를 닫아 나머지가 '타이핑=실행'되는 보안 구멍)을 막는다.
//  정상 텍스트(한글·이모지·탭·개행 포함)는 그대로 통과한다.
export function sanitizePasteText(t) {
  return String(t)
    .replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n')
    .replace(/\x1b\[[0-9:;?<=>!"'$#% ]*[@-~]/g, '')          // CSI (\e[ … 종결자)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')      // OSC (\e] … BEL/ST)
    .replace(/\x1b[PX^_][^\x1b]*(?:\x1b\\)?/g, '')           // DCS/SOS/PM/APC (\eP|X|^|_ … ST)
    .replace(/\x1b[\s\S]?/g, '')                             // 남은 ESC(+후속 1글자)
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u0080-\u009f]/g, '');  // C0(탭 \x09·개행 \x0a 제외)·DEL·C1
}
// 텍스트 붙여넣기 — 여러 줄(줄바꿈 포함)은 bracketed paste(\e[200~ … \e[201~)로 감싸 한 덩어리로 전달한다.
//  그래야 안에서 도는 프로그램(클로드 코드·zsh/bash)이 중간 줄바꿈을 'Enter(전송)'로 오인하지 않는다.
//  tmux control mode 에선 inner 의 DECSET 2004 가 xterm 까지 안 와 term.paste 가 감싸지 못하므로 직접 감싼다.
/** 붙여넣기로 보낼 바이트(위생 · 괄호 표지까지) — 빈 글이면 ''. pasteText 와 선택 갈아치우기가 같은 규칙을 쓴다. */
function pasteBytes(t: string): string {
  const s = sanitizePasteText(t || '');
  if (!s) return '';
  return (/\n/.test(s) || TERM_UI.pasteBurst) ? '\x1b[200~' + s + '\x1b[201~' : s;
}
export function pasteText(t) {
  if (!t) return;
  t = sanitizePasteText(t);
  if (!t) return;
  dlog('paste', 'len=' + t.length + (/\n/.test(t) ? ' multiline' : ''));
  //  #5332 — 붙여넣기 뭉치를 보는 앱(codex)은 한 줄도 괄호 표지로 감싼다: 맨 글로 보내면 한 번에 읽힌 덩어리를 붙여넣기로 치고
  //   1024B 마다 쪼개 접거나(0.157.1 실측 «[Pasted Content 1024 chars]» + 나머지), 바로 뒤의 Enter 를 줄바꿈으로 삼켰다.
  if (/\n/.test(t) || TERM_UI.pasteBurst) sendInput('\x1b[200~' + t + '\x1b[201~');
  else sendInput(t);
}
// 붙여넣기 번호와 길이는 앱이 정한다. 입력칸에서 새로 생긴 표시만 읽고 원문은 저장하지 않는다.
//  [다시 보지 않기] 는 계정에 저장한다. 이 화면은 셸과 따로 묶여 web/v2/shell-prefs.ts 를 못 쓰므로 같은 이름의 선언만 둔다(서버 표와의 짝은 shell-prefs.test.ts C1 이 본다).
//  안내를 띄우기 직전에 서버에 묻는다. 다른 기기나 이미 열려 있던 다른 세션에서 껐어도 바로 따른다.
const SHELL_PREFS_API = '/api/ui/v6/shell-prefs';
const shellPrefStore = (base: string, _kind: 'str'): string => base;
const PASTE_TIP_STORE = shellPrefStore('lively_paste_tip', 'str');
const PASTE_TIP_SEEN = 'lively:paste-tip:seen:' + SESSION_ID;
let pasteTipSeen = false;
let pasteTipEl: HTMLElement | null = null;
let stopPasteWatch: (() => void) | null = null;

function foldedPaste(): string {
  const pos = cursorPos();
  if (!pos) return '';
  // 좁은 입력칸에서는 표시가 앞줄에서 시작한다. 대화에 인용된 예시를 읽지 않도록 커서 바로 앞만 본다.
  const b = term.buffer.active;
  const line = b.getLine(pos.y)?.translateToString?.(true, 0, pos.x);
  if (!line) return '';
  const text = (pos.y > b.baseY ? bufRowText(pos.y - 1) : '') + line;
  const match = text.match(/\[Pasted\s+(?:text(?:\s+#\d+)?(?:\s+\+\d+\s+lines?)?|(?:Content\s+)?[\d,]+\s+chars?)\](?:\s+#\d+)?$/i);
  return match?.[0].replace(/\s+/g, ' ') || '';
}

function watchPasteTip(pasted: string): void {
  stopPasteWatch?.();
  if (pasteTipEl && toastEl === pasteTipEl) toastBye(pasteTipEl, 'off');
  pasteTipEl = null;
  if (pasteTipSeen || !TERM_UI.pastePlaceholder || !term?.onWriteParsed) return;
  try { if (sessionStorage.getItem(PASTE_TIP_SEEN)) return; } catch { /* 저장소가 막혀도 지금 화면에서는 한 번만 보인다. */ }
  const before = foldedPaste();
  // 사용자가 표시 자체를 예시로 복사한 경우에는 안내하지 않는다.
  const literal = pasted.length < 100 ? pasted.trim() : '';
  const sub = term.onWriteParsed(() => {
    const mark = foldedPaste();
    if (!mark || mark === before || literal.endsWith(mark)) return;
    stop();
    void showPasteTip(mark);
  });
  const stop = () => { clearTimeout(timer); sub.dispose(); stopPasteWatch = null; };
  const timer = setTimeout(stop, 3000);
  stopPasteWatch = stop;
}

async function showPasteTip(mark: string): Promise<void> {
  //  껐는지 알 수 없으면(서버가 답하지 않음) 띄우지 않는다. 껐는데 다시 뜨는 쪽이 더 나쁘다.
  const saved = await api(SHELL_PREFS_API).catch(() => null);
  if (!saved || saved.prefs?.[PASTE_TIP_STORE] === 'off') { pasteTipSeen = !!saved; return; }
  if (pasteTipSeen || foldedPaste() !== mark) return;   // 묻는 사이에 보냈거나 지웠다
  const expand = /^\[Pasted text/i.test(mark) && TERM_UI.harness !== 'codex';
  const hint = expand ? '\n같은 글을 바로 한 번 더 붙여넣으면 원문이 모두 표시됩니다.' : '';
  pasteTipEl = toast(`붙여넣은 글이 길어 입력칸에는 ${mark}(으)로 표시합니다. AI에게는 전체 내용이 전달됩니다.${hint}`, false, {
    mark, label: '다시 보지 않기',
    run: () => {
      api(SHELL_PREFS_API, { method: 'POST', body: JSON.stringify({ patch: { [PASTE_TIP_STORE]: 'off' } }) })
        .catch(() => toast('다시 보지 않기 설정을 저장하지 못했습니다. 다음에 안내가 나오면 다시 눌러 주세요.', true));
    },
  });
  pasteTipSeen = true;
  try { sessionStorage.setItem(PASTE_TIP_SEEN, '1'); } catch { /* 화면 안에서는 계속 숨긴다. */ }
}
// 자동 전송 — 프로젝트 '클로드로 실행'이 만든 세션이면, 부팅이 끝나 클로드가 입력을 받을 때 프롬프트를 1회 주입.
//  ?autosend=1 + localStorage 핸드오프(같은 브라우저). 재연결엔 재전송 안 함(autosendDone).
//  ⚠ 트리거는 '출력 1.6s 침묵/12s 하드캡'으로 '시작'하되, 그것만 믿고 blind Enter 하지 않는다 — 인증 MCP·SessionStart 훅이
//   부팅 중 '침묵 갭'을 만들거나 시작 다이얼로그(신뢰폴더 등)가 떠 있으면 붙여넣기+Enter 가 씹혀 태스크가 유실됐다.
//   그래서 붙여넣은 뒤 xterm 버퍼를 readback 해 '실제로 입력창에 들어갔는지' 확인될 때만 Enter 하고, 안 됐으면 재시도한다.
//  ?welcome=1 (따라하기 투어를 마치고 만든 첫 세션)이면 라이블리 사용법 안내를 자동으로 요청한다 — 프롬프트가 고정이라
//   localStorage 핸드오프가 필요 없고, 주입은 autosend 와 같은 경로(붙여넣기 → readback 확인 → Enter)를 그대로 탄다.
//   ⚠ 이 세션은 중앙 박스(서버)에서 돈다 — 로컬 환경(메모리·개인 스킬·MCP)이 없어 온보딩 스킬(로컬 스캔 전제)을 부르면 안 된다.
//   그래서 '온보딩'·'처음 시작' 등 그 스킬 트리거 문구를 빼고 처음부터 '사용법 안내'만 요청한다(#1030).
const WELCOME_PROMPT = '라이블리 사용법을 알려줘 — 라이블리가 어떤 도구이고 뭘 할 수 있는지, 그리고 맥락(지식·프로젝트·카테고리·도메인맵)을 어떻게 기록하고 불러오는지 핵심 흐름을 예시와 함께 보여줘. 마지막에 지금 바로 해볼 만한 걸 하나 제안해줘.';
let autosendIsWelcome = false;
const AUTOSEND = (() => {
  try {
    const q = new URLSearchParams(location.search);
    if (q.get('autosend')) {
      const k = 'lively:autosend:' + SESSION_ID;
      const v = localStorage.getItem(k) || '';
      if (v) localStorage.removeItem(k);
      return v;
    }
    if (q.get('welcome')) { autosendIsWelcome = true; return WELCOME_PROMPT; }
    return '';
  } catch (_) { return ''; }
})();
let autosendDone: any = false, autosendLastOut = 0, autosendDeadline = 0, autosendTimer = null;
const AUTOSEND_MAX_TRIES = 8; // 붙여넣기 재시도 상한(부팅 침묵 갭·다이얼로그가 걷힐 때까지 ~수 초 커버).
// 현재 뷰포트(입력박스가 있는 화면)를 문자열로 읽는다 — 붙여넣기가 실제로 입력창에 들어갔는지 확인(readback)용.
function autosendReadScreen() {
  try {
    const b = term.buffer.active;
    const rows = term.rows || 24;
    const out = [];
    for (let i = 0; i < rows; i++) { const ln = b.getLine(b.baseY + i); if (ln) out.push(ln.translateToString(true)); }
    return out.join('\n');
  } catch (_) { return ''; }
}
// 붙여넣은 프롬프트가 입력창에 안착했는지: 멀티라인은 '[Pasted text +N lines]'/'paste again to expand' placeholder 로 접히고,
//  짧으면 본문 앞부분이 그대로 보인다(둘 중 하나면 안착으로 본다).
function autosendLanded(screen) {
  //  접는 하네스에서만 표식을 믿는다 — codex 는 접지 않고 그대로 펼치므로(실측 2026-09-24) 이 정규식이 영영 안 맞고,
  //   본문 대조만이 안착의 증거다. 반대로 접는 하네스(클로드)에서 본문 대조만 하면 접힌 화면을 «안 들어갔다» 로 본다.
  //  #5332 — codex 도 1000자 넘는 붙여넣기는 «[Pasted Content N chars]» 로 접는다(0.157.1·0.166.0 실측). 짧은 붙여넣기는 펼쳐지므로 본문 대조도 그대로 둔다.
  if (TERM_UI.pastePlaceholder && /\[Pasted (text|Content)|paste again to expand|\+\s*\d+\s*lines?/i.test(screen)) return true;
  const probe = AUTOSEND.replace(/\s+/g, ' ').trim().slice(0, 24);
  return probe.length >= 6 && screen.replace(/\s+/g, ' ').indexOf(probe) !== -1;
}
// 부팅 중 뜰 수 있는 '입력창이 아닌' 시작 다이얼로그(신뢰 폴더/권한 확인). 이 위에서 Enter 치면 다이얼로그가 그 Enter 를
//  먹고(예: '신뢰함' 확정) 붙여넣은 태스크가 날아간다 → 다이얼로그가 보이면 붙여넣기·Enter 를 미룬다.
//  ⚠ 정상 입력박스의 하단 표시 '⏵⏵ bypass permissions on' 은 다이얼로그가 아니다 — 'Bypass Permissions mode' 경고창(대문자·mode)
//   과 구분해 오판(정상 박스를 다이얼로그로 보고 영영 대기)을 막는다. 차단 다이얼로그는 'Enter to confirm'·번호선택 메뉴가 특징.
function autosendBlockingDialog(screen) {
  //  #4135 — 문구는 하네스가 답한다(TERM_UI.startDialog). codex 는 부팅 길목에 대화상자가 셋이다(폴더 신뢰 · 훅 검토 ·
  //   업데이트 알림) — 종전의 클로드 문구만 보던 판정은 그 셋을 전부 놓쳐서, 첫 지시가 대화상자 위에 쏟아졌다.
  return TERM_UI.startDialog.test(screen);
}
// 붙여넣기 → readback 확인 → (확인 시)Enter, (미확인 시)재시도. 다이얼로그면 대기. 최후엔 다이얼로그 아닐 때만 1회 폴백 Enter.
function autosendPasteTry(n) {
  if (autosendDone !== 'firing') return;
  if (autosendBlockingDialog(autosendReadScreen()) && n < AUTOSEND_MAX_TRIES) { setTimeout(() => autosendPasteTry(n + 1), 900); return; }
  try { pasteText(AUTOSEND); } catch (_) { /* noop */ }
  setTimeout(() => {
    if (autosendLanded(autosendReadScreen())) {
      autosendDone = true;
      try { sendInput('\r'); } catch (_) { /* noop */ }               // 안착 확인 후에만 제출.
      try { toast(autosendIsWelcome ? '라이블리 사용법 안내를 시작했습니다' : '선택한 태스크를 ' + TERM_UI.label + '에게 전달했습니다'); } catch (_) { /* noop */ }
    } else if (n < AUTOSEND_MAX_TRIES) {
      setTimeout(() => autosendPasteTry(n + 1), 800);                 // 아직 준비 전/씹힘 → 잠시 후 재시도.
    } else {
      autosendDone = true;
      if (!autosendBlockingDialog(autosendReadScreen())) { try { sendInput('\r'); } catch (_) { /* noop */ } } // 폴백(다이얼로그 아닐 때만).
    }
  }, 400); // 붙여넣기 바이트가 서버 send-keys→tmux→렌더→WS→xterm 버퍼로 왕복해 보일 여유(원격 RTT 포함) — 너무 짧으면 조기 오탐→중복붙여넣기.
}
function scheduleAutosend() {
  if (!AUTOSEND || autosendDone) return;
  clearTimeout(autosendTimer);
  autosendTimer = setTimeout(() => {
    if (autosendDone) return;
    const quiet = Date.now() - autosendLastOut;
    if ((autosendLastOut && quiet >= 1600) || (autosendDeadline && Date.now() >= autosendDeadline)) {
      autosendDone = 'firing';                                        // 재진입 방지(문자열 sentinel), 안착 확인/폴백 시 true 로 확정.
      try { if (term) term.focus(); } catch (_) { /* noop */ }
      //  #4135 — 하네스의 화면 사실(대화상자 문구·붙여넣기 표식)이 정해진 뒤에 쏜다. 기본값으로 먼저 쏘면 codex 세션에서
      //   부팅 대화상자를 못 알아보고 그 위에 첫 지시를 쏟는다. 메타는 부팅 초반에 오고, 실패해도 기본값으로 정해진다.
      whenTermUi(() => autosendPasteTry(0));
    } else { scheduleAutosend(); }
  }, 500);
}
// 업로드가 어디로 가는지를 사람 말로(#1235). 세션 작업 폴더(@box_dir) 아래 uploads/ 인데, 프로젝트 세션이면
//  그 작업 폴더가 곧 프로젝트 폴더 = 팀이 함께 보는 공유 폴더다. 개인 세션엔 '공유'라고 하면 거짓이라 갈라 쓴다.
const uploadDestLabel = () => (sessionProjectId > 0 ? '이 프로젝트 공유 폴더' : '세션 작업 폴더');

// 첫 진입 파일 드롭 안내(#1235) — 드래그드롭이 되는 줄 아무도 몰랐다(사용법 안내에도 '파일 탐색기' 한 줄뿐이었다).
//  '다시 보지 않기' 를 체크해야 영구히 안 뜬다(체크 없이 닫으면 다음 진입에 또 뜬다) — 그리드 첫 진입 안내와 같은 언어.
//  ⚠ 그리드 셀 안에서는 띄우지 않는다: 그 화면은 이 페이지를 iframe 으로 여러 장 띄우므로 팝업이 셀 수만큼 겹친다.
//   그리드 사용자는 그리드 자신의 첫 진입 안내(terminal-grid.html)에서 같은 내용을 본다.
const HINT_DROP_KEY = 'lively_term_hint_filedrop';
function showDropHint() {
  const main = document.getElementById('main');
  if (!main || document.querySelector('.pop-hint')) return;
  if (main.querySelector('.ended-bar')) return; // 끝난 세션에 '파일 주세요'는 소용없다
  if (IS_MOBILE) return; // 폰엔 끌어다 놓기가 없다 — 첫 화면을 안내로 가리지 않는다
  try { if (window.top !== window.self) return; } catch (_) { return; } // 크로스오리진이면 프레임 안으로 간주
  try { if (localStorage.getItem(HINT_DROP_KEY) === '1') return; } catch (_) { /* 스토리지 차단 — 그냥 보여준다 */ }
  const step = (n, title, sub) => el('div', { class: 'hint-step' },
    el('span', { class: 'n', text: String(n) }),
    el('span', { class: 't' }, title, el('small', { text: sub })));
  const dont = el('input', { type: 'checkbox' });
  const ok = el('button', { class: 'hint-ok', text: '알겠습니다' });
  const pop = el('div', { class: 'pop pop-hint' },
    el('h3', { text: '파일은 끌어다 놓으면 됩니다' }),
    //  #4135 — 이름은 이 세션의 하네스를 따른다(TERM_UI.label). 코덱스 세션에서 «클로드에게» 라고 말하면
    //   사람이 어느 AI 에게 주는 건지 헷갈린다 — 화면이 사실이 아닌 것을 말하지 않는다.
    el('p', { class: 'hint-sub', text: '이미지·문서를 ' + TERM_UI.label + '에게 줄 때 경로를 직접 칠 필요가 없습니다.' }),
    el('div', { class: 'hint-steps' },
      step(1, '화면 아무 데나 끌어다 놓기', '캡처한 이미지는 ⌘V(Ctrl+V)로 붙여넣어도 됩니다'),
      step(2, uploadDestLabel() + '에 복사', 'uploads/ 폴더에 저장되어 나중에도 다시 찾을 수 있습니다'),
      step(3, '경로가 입력창에 자동 삽입', '설명을 더 적고 Enter를 누르세요. 자동으로 보내지 않습니다')),
    el('div', { class: 'hint-row' },
      el('label', {}, dont, '다시 보지 않기'),
      el('span', { class: 'spacer' }), ok));
  const back = el('div', { class: 'pop-back' }, pop);
  const close = () => {
    if (dont.checked) { try { localStorage.setItem(HINT_DROP_KEY, '1'); } catch (_) { /* noop */ } }
    back.remove(); document.removeEventListener('keydown', esc);
  };
  function esc(ev) { if (ev.key === 'Escape') close(); }
  ok.onclick = close;
  back.onclick = (e) => { if (e.target === back) close(); };
  document.addEventListener('keydown', esc);
  document.body.append(back);
  ok.focus();
}

// ── 올리기 진행 표시(#5361) ────────────────────────────────────────────────────────────────
//  신고(원준 2026-11-05): 257MB 녹화 파일을 끌어다 놓았더니 «업로드 중…» 알림(toast — 2.8초 뒤 무조건 지운다)만 잠깐 뜨고
//   다 올라갈 때까지 아무 표시가 없었다. 올라가는지 몰라 같은 파일을 다시 놓았고, 두 업로드가 같은 이름으로 가서 경로가
//   입력창에 두 번 들어갔다. 그래서:
//   · 올리는 동안 사라지지 않는 칸(.upq) — 파일 이름·크기·퍼센트·[취소]. fetch 는 업로드 진행률을 주지 않아 XHR 로 보낸다
//     (putWithProgress). 다 올리면 그 자리에서 줄을 걷는다 — 경로가 입력창에 들어가는 것이 곧 완료 표시다(#6526, 원준 2026-12-17:
//     다 올린 뒤 몇 초 남는 줄이 필요 없다). 못 올리면 이유를 남기고 사람이 [닫기]로 걷는다.
//   · 같은 파일(이름·크기·수정 시각)이 올라가는 중이면 다시 올리지 않고 알린다 · 함께 올라가는 같은 이름은 번호를 달리 준다
//     (판정은 upload-queue.ts — 순수, 시험이 직접 부른다).
//   · 올리는 동안 창을 닫거나 새로고침하려 하면 브라우저가 묻는다(guardUploadUnload).
//  칸은 터미널 판(#panes) 오른쪽 끝, 글을 치는 칸 바로 위에 둔다(noticeSpot · #6694 · #6919) — 폰에선 입력 바(#mdock)가 #panes 아래의 형제라
//   판의 오른쪽 아래가 곧 «입력 바 바로 위»다(화면 고정 자리면 바를 덮는다). 세션 그리드의 칸(iframe)에서도 그 칸 안에 선다.
//  끊겨도 반쯤 쓴 파일은 남지 않는다 — 서버는 임시 파일에 받다가 다 받은 뒤에야 이름을 바꾼다(src/terminal/upload-file.ts).
const upBook = new UploadBook();
//  경로를 먼저 넣고 올리는 파일들(#6694) — 다 올라갈 때까지 Enter 를 맡아 둔다(판정은 upload-queue.ts EnterHold).
const enterHold = new EnterHold();
const placedJobs = new Map<number, UpJob>();
const upUi = new Map<number, { row: any; nameEl: any; pctEl: any; bar: any; fill: any; sub: any; btn: any; ctl: AbortController | null }>();
let upqEl: any = null;
let upqDeaf: (() => void) | null = null, upqSpot: NoticeSpot | null = null;   // 칸이 떠 있는 동안 입력칸을 따라간다
function placeUpq(first: boolean): void {
  const now = noticeSpot(), host = panesEl || document.body;
  if (!first && !noticeMoves(upqSpot, now)) return;   // 한번 위로 비킨 칸은 아래로 돌아가지 않는다(오르내리지 않게)
  upqSpot = now;
  upqEl.setAttribute('data-side', now ? now.side : 'bottom');
  if (!now || now.side !== 'input') { upqEl.setAttribute('style', ''); return; }
  const box = host.getBoundingClientRect();
  upqEl.setAttribute('style', 'bottom:' + (box.bottom - now.y + now.gap) + 'px;right:' + (box.right - now.right) + 'px;max-height:' + (now.y - box.top - 20) + 'px');
}

function upqPanel() {
  const host = panesEl || document.body;
  if (!upqEl) upqEl = el('div', { class: 'upq', role: 'region', 'aria-label': '파일 올리기' });
  if (!host.contains(upqEl)) {
    host.append(upqEl);
    placeUpq(true);
    //  못 올린 줄은 사람이 닫을 때까지 남는다 — 그 사이 입력칸이 내려오거나 자라면 그 위로 비킨다.
    if (!upqDeaf) upqDeaf = noticeWatch(() => placeUpq(false));
  }
  return upqEl;
}
function paintUpload(job: UpJob) {
  let u = upUi.get(job.id);
  if (!u) {
    const nameEl = el('span', { class: 'upq-name' });
    const pctEl = el('span', { class: 'upq-pct' });
    const fill = el('i');
    const bar = el('div', { class: 'upq-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
    const sub = el('span', { class: 'upq-sub' });
    const btn = el('button', { class: 'upq-btn', type: 'button' });
    //  눌러도 터미널 입력 초점을 뺏지 않는다(누른 뒤 바로 이어 칠 수 있게) — click 은 그대로 온다.
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => upButton(job));
    const row = el('div', { class: 'upq-row' }, el('div', { class: 'upq-head' }, nameEl, pctEl), bar, el('div', { class: 'upq-foot' }, sub, btn));
    u = { row, nameEl, pctEl, bar, fill, sub, btn, ctl: null };
    upUi.set(job.id, u);
    upqPanel().append(row);
  }
  const pct = job.state === 'done' ? 100 : upPercent(job.loaded, job.size);
  const finishing = job.state === 'send' && job.size > 0 && job.loaded >= job.size;
  u.row.setAttribute('data-state', job.state);
  u.nameEl.textContent = job.name;
  u.nameEl.setAttribute('title', job.name);
  u.pctEl.textContent = job.state === 'send' ? pct + '%' : fmtBytes(job.size);
  u.fill.style.width = (job.state === 'fail' ? 100 : pct) + '%';
  u.bar.setAttribute('aria-valuenow', String(pct));
  u.sub.textContent = upStatusText(job);
  //  [취소]는 기다리는 중·보내는 중에만. 다 보내고 서버가 저장을 마치는 동안은 멈춰도 파일이 남을 수 있어 감춘다(거짓 약속을 하지 않는다).
  const act = job.state === 'wait' || (job.state === 'send' && !finishing) ? '취소' : job.state === 'done' || job.state === 'fail' ? '닫기' : '';
  u.btn.textContent = act;
  u.btn.setAttribute('title', act === '취소' ? '올리기 취소' : '알림 닫기');
  u.btn.hidden = !act;
}
function dropUpRow(job: UpJob) {
  const u = upUi.get(job.id);
  if (!u) return;
  u.row.remove();
  upUi.delete(job.id);
  if (!upUi.size && upqEl) { upqEl.remove(); if (upqDeaf) upqDeaf(); upqDeaf = null; }
}
function upButton(job: UpJob) {
  if (job.state === 'wait') { job.state = 'cancel'; upBook.release(job); dropUpRow(job); guardUploadUnload(); toast(job.name + ' 파일 올리기를 취소했습니다.' + unplace(job)); return; }
  if (job.state === 'send') { const u = upUi.get(job.id); if (u && u.ctl) u.ctl.abort(); return; }   // 마무리는 sendUpload 의 catch 가 한다
  dropUpRow(job);   // 다 올렸다·못 올렸다 — 사람이 닫는다
}
//  다 올렸다 — 줄을 남기지 않고 바로 걷는다(#6526). 경로가 입력창에 들어간 것이 완료 표시다.
function upDone(job: UpJob) {
  job.state = 'done'; job.loaded = job.size;
  dropUpRow(job);
}

// 올리는 동안 창을 닫거나 새로고침하려 하면 브라우저가 한 번 묻는다(올리던 파일은 거기서 멈춘다). 도는 동안만 건다.
//  데스크톱 앱에선 걸지 않는다 — Electron 은 beforeunload 를 묻지 않고 **조용히** 닫기를 취소해, 트레이 [종료]·업데이트
//  재시작이 아무 말 없이 안 먹는 앱이 된다(web/v2/bg-upload.ts 와 같은 규칙 · #5060).
const onUploadUnload = (e) => { e.preventDefault(); e.returnValue = ''; return ''; };
let unloadGuarded = false;
function guardUploadUnload() {
  const on = upBook.busy() && !inDesktopApp();
  if (on === unloadGuarded) return;
  unloadGuarded = on;
  if (on) window.addEventListener('beforeunload', onUploadUnload);
  else window.removeEventListener('beforeunload', onUploadUnload);
}

// 못 올린 이유(사람이 읽는 문장). 게이트웨이가 낸 오류엔 늘 {error} 본문이 붙는다 — 그대로 쓴다. 본문 없는 403·407·451 은
//  게이트웨이가 쓰지 않는 응답이라 그 사이(내 PC 보안 프로그램·사내 프록시)에서 막힌 것이다(#1272 — files-upload.ts upFailMsg).
const UP_NOT_OURS = [403, 407, 451];
function upFailText(status, bodyErr) {
  if (bodyErr) return String(bodyErr);
  if (!status) return '네트워크 연결이 끊겼습니다.';
  return '서버 오류로 올리지 못했습니다(' + status + ').' + (UP_NOT_OURS.indexOf(status) >= 0 ? ' 라이블리 서버가 보낸 응답이 아닙니다. 내 컴퓨터의 보안 프로그램이나 회사 네트워크가 막은 것으로 보입니다.' : '');
}
// 진행률이 보이는 PUT — fetch 는 업로드 진행률을 주지 않는다(그래서 종전엔 끝날 때까지 아무 표시가 없었다). XHR 의
//  upload.onprogress 로 보낸 바이트를 받는다. 주소·인증은 fetchAuth 와 같은 규칙(apiUrl 접두사 + authHeaders).
//  ⚠ Content-Type 은 octet-stream 으로 박는다 — 비우면 브라우저가 File.type 으로 채우는데, .json 파일이면 게이트웨이 전역
//   express.json 이 본문을 먼저 삼킨다(web/projects/files-upload.ts authUpload 머리말 · #1870).
//  signal 이 끊기면 xhr.abort() 로 **보내는 중인 바이트까지** 멈추고 이름이 'AbortError' 인 오류로 거절한다.
function putWithProgress(path, file, onProgress, signal?): Promise<any> {
  return new Promise((resolve, reject) => {
    const abortErr = () => { const e = new Error('올리기를 취소했습니다'); e.name = 'AbortError'; return e; };
    if (signal && signal.aborted) { reject(abortErr()); return; }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', apiUrl(path));
    const h = authHeaders({ 'Content-Type': 'application/octet-stream' });
    for (const k of Object.keys(h)) xhr.setRequestHeader(k, h[k]);
    const onAbort = () => xhr.abort();
    if (signal) signal.addEventListener('abort', onAbort);
    if (xhr.upload) xhr.upload.onprogress = (ev) => { if (ev && ev.lengthComputable) onProgress(ev.loaded, ev.total); };
    xhr.onload = () => {
      let j = null;
      try { j = JSON.parse(xhr.responseText); } catch (_) { /* 본문 없음 */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(j);
      else reject(new Error(upFailText(xhr.status, j && j.error)));
    };
    xhr.onerror = () => reject(new Error(upFailText(0, '')));
    xhr.onabort = () => reject(abortErr());
    xhr.onloadend = () => { if (signal) signal.removeEventListener('abort', onAbort); };
    xhr.send(file);
  });
}

// 올릴 파일을 대기열에 세우고 칸에 줄을 그린다(동기 — 같은 파일 판정이 await 사이로 새지 않게). 같은 폴더로 같은 파일이
//  이미 올라가는 중이면 세우지 않고 알린 뒤 null — 그 줄을 잠깐 반짝여 어디서 올라가는지 보여 준다.
//  keyFile — 같은 파일 판정에 쓸 원본(폰 첨부는 HEIC 를 JPEG 로 바꿔 올리므로 사람이 고른 원본으로 판정한다).
function queueUpload(file, dir: string, name: string, keyFile?): UpJob | null {
  const { job, dup } = upBook.claim(keyFile || file, dir, name);
  if (dup) {
    toast('이미 올리고 있는 파일입니다. ' + job.name);
    const u = upUi.get(job.id);
    if (u) { u.row.classList.add('upq-flash'); setTimeout(() => u.row.classList.remove('upq-flash'), 1200); }
    return null;
  }
  job.size = Number(file && file.size) || 0;   // 칸이 말하는 크기는 실제로 보내는 파일의 것
  paintUpload(job);
  guardUploadUnload();
  return job;
}
// 세운 파일 하나를 보낸다 — 진행률을 칸에 그리고, 끝나면 서버 응답(JSON, 못 읽으면 {})을, 취소·실패면 null 을 준다.
//  어느 쪽이든 장부에서 빼고 창 닫기 경고를 다시 잰다. 실패 줄은 사람이 닫을 때까지 남는다(이유를 읽어야 한다).
async function sendUpload(job: UpJob, file, rel: string): Promise<any> {
  if (job.state !== 'wait') return null;   // 차례를 기다리는 동안 취소됐다
  const u = upUi.get(job.id);
  const ctl = new AbortController();
  if (u) u.ctl = ctl;
  job.state = 'send'; job.loaded = 0;
  paintUpload(job);
  try {
    const j = await putWithProgress(sUrl('/file?path=' + encodeURIComponent(rel)), file, (loaded) => {
      if (job.state !== 'send') return;
      job.loaded = job.size > 0 ? Math.min(loaded, job.size) : loaded;
      paintUpload(job);
    }, ctl.signal);
    return j || {};
  } catch (e) {
    if (e && e.name === 'AbortError') { job.state = 'cancel'; dropUpRow(job); toast(job.name + ' 파일 올리기를 취소했습니다.' + unplace(job)); }
    else { job.state = 'fail'; job.error = (e && e.message) || ''; job.note = unplace(job).trim(); paintUpload(job); }
    return null;
  } finally {
    if (u) u.ctl = null;
    upBook.release(job);
    guardUploadUnload();
  }
}

// uploads/ 안에서 겹치지 않는 이름 — 원래 이름을 그대로 쓰되, 이미 있으면 '이름-2.png' 로 번호를 올린다(#1235).
//  왜 타임스탬프(20260729-143022-) 를 안 쓰나: 그 접두어가 통째로 입력창에 꽂혀 경로를 길게 만들고, 사람이 자기 파일을
//  못 알아본다. 덮어쓰기(서버 PUT 은 그냥 쓴다)는 막아야 하므로 조회로 회피한다 — 목록을 못 읽으면(폴더 없음 등)
//  이미 있는 이름은 없다고 본다.
//  붙여넣은 이미지는 묻지 않는다(#6694) — 이름에 붙여넣은 시각이 밀리초까지 들어 있어 목록을 기다릴 까닭이 없고, 기다리면 그 사이 친 글에
//   경로가 끼어든다. 같은 순간의 이름은 예약(UploadBook)과 이 화면에서 이미 쓴 이름(clipNames)이 막는다.
//  ★ #5361 — 목록엔 **다 올라간** 파일만 있다. 올리는 중인 파일의 이름도 예약으로 쳐야 함께 놓은 같은 이름이 서로를
//   덮지 않는다(UploadBook.reserve). 목록을 받은 뒤 고르기·예약은 한 틱 안에 끝난다 — 두 파일이 같은 이름을 집을 틈이 없다.
const clipNames = new Set<string>();
async function uniqueUploadName(job: UpJob) {
  const taken = new Set<string>();
  try {
    const d = await api(sUrl('/ls?path=' + encodeURIComponent('uploads')));
    for (const it of (d.items || [])) taken.add(it.name);
  } catch (_) { /* 목록을 못 읽었다 — 올리는 중인 이름만 피한다 */ }
  return upBook.reserve(job, taken);
}
// 끌어놓은 파일의 이름 — 경로 조각을 떼고 쓸 수 없는 글자를 밑줄로 바꾼다. 확장자가 없으면 형식에서 붙인다(붙여넣은 이미지).
function dropName(file) {
  // ★ #3870 — **맥에서 온 한글 파일명이 통째로 `_` 가 되던 것.** 맥 파일시스템(APFS/HFS+)은 파일명을 NFD 로
  //  들고 있어 `file.name` 이 «경진대회» = ㄱ+ㅕ+ㅇ… (자모 U+1100~U+11FF) 로 온다. 아래 허용집합의 `가-힣` 은
  //  **완성형 음절**(U+AC00~U+D7A3)이라 그 자모가 한 글자도 안 맞고, 이름 전체가 밑줄로 치환됐다
  //  (실측: `경진대회 참가신청서-라이블리-3.html` → `________________________-_________-3.html`).
  //  서버는 이미 NFC 정본으로 쓰므로(#1278b nfcPath) 여기서 미리 합치는 것이 그 규약과 같은 자다.
  if (isClipboardName(file.name)) {
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name || '') || [])[1] || String(file.type || '').split('/')[1] || 'png';
    return clipboardImageName(new Date(), ext.replace(/[^a-z0-9]/gi, '') || 'png');
  }
  let name = (file.name || 'pasted').normalize('NFC').split(/[/\\]/).pop().replace(/[^\w.\-가-힣]/g, '_');
  if (!/\.[a-z0-9]+$/i.test(name)) name += '.' + (((file.type || '').split('/')[1]) || 'png');
  return name;
}
// 이미지/파일을 작업폴더(cwd)의 uploads/ 로 업로드하고 그 경로를 입력창에 꽂는다. 웹 터미널은 이미지 바이트를
//  텍스트 스트림으로 못 흘리므로(터미널=텍스트), 파일로 올리고 경로를 입력해 안에서 도는 에이전트가 읽게 한다.
//  자동 전송 안 함 — 사용자가 설명을 덧붙여 Enter. (업로드 PUT 가 상위 폴더를 자동 생성.)
//  세우기(queueUpload, 동기) → 경로 넣기(placePath) → 올리기(runDrop)로 나눈다. 여러 파일을 한 번에 놓으면 모두 먼저 칸에 세워
//   «차례를 기다리고 있어요» 로 보이게 하고, 그 사이 같은 파일을 다시 놓아도 알아본다(#5361).
//  ★ #6694 — **경로를 먼저 넣고 그다음에 올린다.** 종전엔 다 올라간 뒤 서버가 준 경로를 넣어, 그동안 치던 글 한가운데로 경로가
//   끼어들었다(원준 2026-12-22). 이제 붙여넣은 이미지의 경로는 붙여넣기 이벤트 안에서 곧바로 들어간다(아래 두 값을 미리 안다):
//   · 폴더 — 세션을 열 때 받아 둔 uploads/ 의 절대경로(loadUploadDir).  · 이름 — 시각이 든 이름(dropName).
//   이름이 있는 파일은 겹치는 이름을 한 번 물은 뒤 넣는다. 폴더를 모르면(옛 노드 · 옛 서버) 종전대로 다 올린 뒤에 넣는다.
let uploadDir = '';
let uploadDirAsk: Promise<void> | null = null;
function loadUploadDir(): Promise<void> {
  if (uploadDir) return Promise.resolve();
  if (!uploadDirAsk) {
    uploadDirAsk = api(sUrl('/upload-root')).then((d) => { uploadDir = (d && typeof d.dir === 'string' && d.dir) || ''; })
      .catch(() => { /* 모른다 — 다음에 다시 묻는다 */ }).finally(() => { uploadDirAsk = null; });
  }
  return uploadDirAsk;
}
// 절대경로엔 공백·한글이 흔해(프로젝트 폴더명) 작은따옴표로 감싼다(내부 ' 는 '\'' 로 이스케이프). 앞뒤 공백까지가 넣는 글이다.
const quotedPath = (abs: string): string => " '" + abs.replace(/'/g, "'\\''") + "' ";
//  이름을 정하고, 폴더를 알면 경로를 입력창에 넣는다. ⚠ 붙여넣은 이미지는 폴더를 알고 있으면 await 를 한 번도 지나지 않는다 —
//   그래야 붙여넣은 그 자리에 들어간다(다음 글자보다 먼저).
async function placePath(job: UpJob, clip: boolean) {
  if (job.state !== 'wait') return;
  if (clip) { upBook.reserve(job, clipNames); clipNames.add(job.name); }
  else await uniqueUploadName(job);
  if (!uploadDir) await loadUploadDir();
  if (job.state !== 'wait') return;   // 이름을 고르는 사이 취소됐다
  paintUpload(job);
  if (!uploadDir) return;
  const text = quotedPath(joinUploadPath(uploadDir, job.name));
  insertPath(text);
  job.placed = text;
  placedJobs.set(job.id, job);
  enterHold.add(job.id);
}
//  먼저 넣은 경로의 파일이 끝났다 — 맡아 둔 Enter 를 보내거나(전부 다 올렸다) 버린다(못 올렸다 · 취소했다).
function settlePlaced(job: UpJob, ok: boolean) {
  if (!placedJobs.delete(job.id)) return;
  const r = enterHold.settle(job.id, ok);
  playInputs(r.send);
  if (r.act !== 'dropped') return;
  noteHold(false);
  toast('파일을 다 올리지 못해 보내지 않았습니다. 입력창을 확인해 주세요.', true);
}
//  못 올린 파일의 경로를 입력창에서 거둔다. 폰의 글 상자는 우리 것이라 직접 지우고, 터미널 줄은 앱의 것이라 지울 자리를 알 수 없어 말로 알린다.
//   돌려주는 값 = 알림에 덧붙일 말(없으면 빈 글).
function unplace(job: UpJob): string {
  if (!job.placed) return '';
  const cut = removeFromComposer(job.placed);
  job.placed = '';
  settlePlaced(job, false);
  return cut ? '' : ' 입력창에 넣은 경로는 지워 주세요.';
}
//  Enter 를 맡았다는 것을 올리는 줄마다 적는다(알림은 곧 사라지고, 큰 파일은 오래 걸린다).
function noteHold(on: boolean) {
  for (const j of placedJobs.values()) { j.note = on ? '다 올리면 바로 보내겠습니다.' : ''; if (upUi.has(j.id)) paintUpload(j); }
}
function insertPath(text: string) {
  // ★ #4229 — 폰(모바일 입력 바가 켜진 상태)에선 경로를 PTY 가 아니라 **입력 바의 글 상자**에 넣는다. 폰의 글은 그 상자에서
  //  완성해 [보내기]로 한 번에 나가므로, 경로만 터미널 줄에 먼저 꽂으면 사람이 쓰는 글과 경로가 두 자리로 갈린다(그리고
  //  터미널 줄은 폰에서 읽기 전용이라 고칠 수도 없다). 데스크톱·바를 끈 폰은 종전대로 sendInput.
  if (!insertIntoComposer(text)) sendInput(text);
  //  ⚠ 입력창 표시 자체를 파일명으로 바꿀 수는 없다: sendInput 은 PTY 로 바이트를 흘릴 뿐이고 그 줄을 그리는 건
  //   클로드 코드 TUI 라, 화면에 보이는 문자열이 곧 클로드가 받는 문자열이다(표시만 갈아끼울 층이 없다).
}
async function runDrop(job: UpJob, file) {
  if (job.state !== 'wait') return;
  const rel = 'uploads/' + job.name;
  const j = await sendUpload(job, file, rel);
  if (!j) return;
  const abs = j.path || (job.placed ? '' : rel);   // 서버가 준 절대경로 — 클코 cwd 가 세션 루트와 달라도 바로 찾음(안 주면 종전처럼 상대경로)
  if (!job.placed) insertPath(quotedPath(abs));
  else if (abs && quotedPath(abs) !== job.placed) {
    //  연 뒤에 세션 폴더가 바뀌었다 — 먼저 넣은 경로에는 파일이 없다. 맞는 경로를 다시 넣고, 맡은 Enter 는 보내지 않는다.
    uploadDir = '';
    const more = unplace(job);
    insertPath(quotedPath(abs));
    toast('세션 폴더가 바뀌어 새 경로를 입력했습니다.' + (more ? ' 앞에 입력한 경로는 지워 주세요.' : ''));
  }
  //  올리는 줄은 바로 걷는다(#6526 — «다 올렸어요» 줄을 남기지 않는다).
  upDone(job);
  settlePlaced(job, true);
  if (explorerLoaded) loadDir(curDir);
}
// keyFile — 같은 파일 판정에 쓸 원본(queueUpload 머리말).
async function dropFileToAgent(file, keyFile?) {
  if (!file) return;
  const job = queueUpload(file, 'uploads', dropName(file), keyFile);
  if (!job) return;
  await placePath(job, isClipboardName(file.name));
  await runDrop(job, file);
}
// 한 번에 놓은 여러 파일 — 모두 먼저 세우고, 경로를 놓은 순서로 전부 넣은 뒤 하나씩 올린다.
async function dropFilesToAgent(files) {
  const jobs: Array<[UpJob, any]> = [];
  for (const f of files) { if (!f) continue; const job = queueUpload(f, 'uploads', dropName(f)); if (job) jobs.push([job, f]); }
  for (const [job, f] of jobs) await placePath(job, isClipboardName(f.name));
  for (const [job, f] of jobs) await runDrop(job, f);
}
// ── 입력줄 선택·되돌리기 (#3778 · 여러 줄 #3870) ────────────────────────────────────────
//  앱에 없는 두 기능을 «앱이 이미 아는 조작»만으로 합성한다. 판정 규칙은 line-edit.ts(순수), 여기서는
//  좌표를 읽고 화면을 칠하고 바이트를 보낸다.
//
//  ★ 선택의 정본은 우리가 들고 있는 두 좌표뿐이다 — **앵커(사람이 Shift 를 처음 누른 자리)와 지금 커서**.
//   커서는 앱이 그린 결과(xterm 버퍼)라 추측이 아니고, 앵커는 우리가 세웠다. 그 사이 글자 수를 화면에서 세어
//   그만큼 백스페이스를 보내면 «선택을 지웠다»가 된다. 앱은 선택을 몰라도 결과가 정확히 같다.
//
//  ★ 여러 행에 걸친 선택(#3870, 2026-09-28) — 종전엔 «행이 바뀌면 선택을 거둔다» 였다. 그래서 긴 입력이 접혔거나
//   Shift+Enter 로 줄을 나눈 입력에서 Shift+↑ 를 누르면 커서만 윗줄로 가고 선택은 조용히 사라져 ⌘X 가 아무것도
//   안 했다(원준님 신고 — Codex 세션). 행이 바뀌어도 선택은 유지하되, **행 경계에 숨은 글자 수는 화면으로 확정할 수
//   없다**(Codex 0.157.1·Claude Code 2.1.283 실측: 공백에서 접힌 경계엔 공백 1글자가 숨고, 단어 중간에서 끊긴 경계 —
//   한글은 대부분 이쪽 — 엔 0글자, 줄바꿈 경계엔 1글자). 그래서 여러 행 선택을 지울 때는 **앱 커서를 방향키로 반대 끝까지
//   실제로 걸어 가며 글자 수를 잰 뒤**에 지운다(walkCursor). 방향키 수는 화면으로 센 «하한» 이라 넘치지 않고,
//   닿지 못하면 아무것도 지우지 않는다. 한 행 안의 선택은 종전 그대로 바로 지운다(화면 셈이 정확하다).
let selAnchor: { x: number; y: number; snap: Map<number, string>; base?: number } | null = null;
/** 지금 버퍼의 baseY(스크롤백 줄 수) — 못 읽으면 0. */
function curBase(): number { try { return term.buffer.active.baseY; } catch (_) { return 0; } }
/**
 * #5332 — 선택 앵커를 화면 밀림에 맞춘다. 앵커는 버퍼 절대 행으로 적는데, codex 인라인은 지난 대화를 **입력칸 위 영역만** 굴려
 *  끼워 넣는다(위쪽 고정 스크롤 영역). 그러면 입력칸은 화면 같은 자리에 머물고 절대 행만 baseY 만큼 늘어 — 앵커가 입력칸 윗줄을
 *  가리켰다(실측: 답이 흐르는 동안 ⇧← 로 고른 범위가 한 줄씩 위로 미끄러졌다). 전체 화면 스크롤(셸·클로드)은 내용이 절대 행과 같이
 *  간다 — 그래서 어느 쪽인지 **앵커 행의 글자(snap)** 로 가린다: 제자리 그대로면 두고, baseY 차만큼 아래에 있으면 옮긴다. 둘 다 아니면 둔다
 *  (selStale 이 지우기·복사를 막는다).
 */
function rebaseSel(): void {
  const a = selAnchor;
  if (!a) return;
  const base = curBase();
  if (a.base === undefined) { a.base = base; return; }
  const d = base - a.base;
  if (!d) return;
  a.base = base;
  const was = a.snap.get(a.y);
  if (was === undefined || bufRowText(a.y) === was || bufRowText(a.y + d) !== was) return;
  const snap = new Map<number, string>();
  for (const [y, t] of a.snap) snap.set(y + d, t);
  selAnchor = { x: a.x, y: a.y + d, snap, base };
  dlog('sel-rebase', 'd=' + d);
}
let selEls: any[] = [];
let selBusy: { y: number; x0: number; y1: number; x1: number; curAtEnd: boolean } | null = null; // 걷는 중 — 그동안 선택 모양은 이것으로 고정
const undoStack = new UndoStack();
let undoBusy = false; // 되돌리기가 스스로 만든 입력을 다시 기록하지 않게
let inputSelectArmed = false; // 빈 입력에서도 두 번째 ⌘A는 터미널 전체 선택으로 승격한다.
const SEL_MAX_ROWS = 40;      // 이보다 멀리 벌어진 선택은 입력칸이 아니다(스크롤백까지 번진 것) — 선택 없음으로 본다
const PROMPT_GLYPH = /^[›❯>]$/; // Codex «›» · Claude Code «❯» · 셸류 «>» — 입력의 첫 행 머리

type SelRange = { y: number; x0: number; y1: number; x1: number; curAtEnd: boolean };
type Pos = { x: number; y: number };

function bufRowText(y: number): string {
  try { const ln = term.buffer.active.getLine(y); return ln ? ln.translateToString(true) : ''; } catch (_) { return ''; }
}
function cellAt(y: number, x: number): { ch: string; w: number } | null {
  try {
    const ln = term.buffer.active.getLine(y);
    const c = ln && ln.getCell(x);
    return c ? { ch: c.getChars() || '', w: c.getWidth() } : null;
  } catch (_) { return null; }
}
const blankCh = (c: { ch: string } | null): boolean => !c || c.ch === '' || c.ch === ' ';
/** 행의 내용 끝(마지막으로 글자가 그려진 칸 다음). 빈 행이면 0. */
function rowEnd(y: number): number {
  for (let x = (term.cols || 0) - 1; x >= 0; x--) { const c = cellAt(y, x); if (c && c.w > 0 && !blankCh(c)) return x + c.w; }
  return 0;
}
/** 입력 글자가 시작하는 칸 — 첫 행은 «› »/«❯ », 이어지는 행은 두 칸 들여쓰기(두 앱 공통 실측). 머리가 없으면(셸) 0. */
function rowTextStart(y: number): number {
  const c0 = cellAt(y, 0), c1 = cellAt(y, 1);
  return ((blankCh(c0) || (c0 && PROMPT_GLYPH.test(c0.ch))) && blankCh(c1)) ? 2 : 0;
}
function isPromptRow(y: number): boolean { const c0 = cellAt(y, 0); return !!(c0 && PROMPT_GLYPH.test(c0.ch)); }
function cursorPos(): Pos | null {
  try { const b = term.buffer.active; return { x: b.cursorX, y: b.baseY + b.cursorY }; } catch (_) { return null; }
}
const cmpPos = (a: Pos, b: Pos): number => (a.y - b.y) || (a.x - b.x);
/** 지금 선택 범위(시작 ≤ 끝, 읽는 순서). 앵커가 없거나·비었거나·너무 멀면 null(= 선택 없음). */
function selRange(): SelRange | null {
  if (selBusy) return selBusy;
  rebaseSel();
  if (!selAnchor) return null;
  const c = cursorPos();
  if (!c) return null;
  const a = { x: selAnchor.x, y: selAnchor.y };
  const d = cmpPos(a, c);
  if (!d || Math.abs(c.y - a.y) > SEL_MAX_ROWS) return null;
  const [s, e] = d < 0 ? [a, c] : [c, a];
  return { y: s.y, x0: s.x, y1: e.y, x1: e.x, curAtEnd: d < 0 };
}
/** 선택이 걸친 행마다 [x0, x1) — 첫 행은 시작점부터 내용 끝, 가운데 행은 글자 시작부터 끝, 마지막 행은 글자 시작부터 끝점. */
function selSegments(r: SelRange): { y: number; x0: number; x1: number }[] {
  if (r.y === r.y1) return [{ y: r.y, x0: r.x0, x1: r.x1 }];
  const out = [{ y: r.y, x0: r.x0, x1: Math.max(r.x0, rowEnd(r.y)) }];
  for (let y = r.y + 1; y < r.y1; y++) { const s = rowTextStart(y); out.push({ y, x0: s, x1: Math.max(s, rowEnd(y)) }); }
  out.push({ y: r.y1, x0: Math.min(rowTextStart(r.y1), r.x1), x1: r.x1 });
  return out;
}
/** 한 행 [x0, x1) 의 글자(셀이 아니라 **글자** — 한글·이모지는 두 칸을 먹으므로 칸 수로 세면 두 배가 된다). */
function rowSpanText(y: number, x0: number, x1: number): { text: string; chars: number } {
  let text = '', chars = 0;
  for (let x = x0; x < x1; x++) {
    const c = cellAt(y, x);
    if (!c) continue;
    if (c.w === 0) continue; // 넓은 글자의 뒤칸 — 글자가 아니다
    text += c.ch || ' ';
    chars++;
  }
  return { text, chars };
}
/**
 * 두 행 사이에 숨은 글자의 **추정**(복사할 글자에만 쓴다 — 지울 글자 수는 walkCursor 가 앱에서 잰다).
 *  다음 행 첫 낱말이 윗행 남은 자리에 들어갔을 것 같으면 앱이 접은 게 아니라 사람이 줄을 나눈 것(\n).
 *  윗행이 오른끝까지 찼으면: 한글·한자 사이는 음절 사이에서 끊긴 것('' — 두 앱 모두 한글 낱말을 중간에서 끊는다),
 *  그 밖엔 윗행에 공백이 있으면 공백에서 접힌 것(' '), 없으면 한 행보다 긴 낱말이 끊긴 것(''). 나머지는 공백에서 접힌 것.
 */
const CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
function rowJoin(y: number): string {
  const end = rowEnd(y), limit = (term.cols || 80) - 1;
  const s = rowTextStart(y + 1);
  let w = 0;
  for (let x = s; x < (term.cols || 80); x++) { const c = cellAt(y + 1, x); if (!c || blankCh(c)) break; w += c.w || 0; }
  if (end + 1 + w <= limit) return '\n';
  if (end < limit - 1) return ' ';
  let last = '';
  for (let x = end - 1; x >= 0 && !last; x--) { const c = cellAt(y, x); if (c && c.w > 0) last = c.ch; }
  const first = (cellAt(y + 1, s) || { ch: '' }).ch;
  if (CJK.test(last) && CJK.test(first)) return '';
  for (let x = rowTextStart(y); x < end; x++) { const c = cellAt(y, x); if (c && c.w > 0 && blankCh(c)) return ' '; }
  return '';
}
/** 선택 구간의 글자와, 화면으로 확실히 센 글자 수(여러 행이면 행 경계의 숨은 글자를 뺀 하한). */
function selText(r: SelRange): { text: string; chars: number } {
  let text = '', chars = 0;
  const segs = selSegments(r);
  segs.forEach((s, i) => {
    if (i > 0) text += rowJoin(segs[i - 1].y);
    const t = rowSpanText(s.y, s.x0, s.x1);
    text += t.text; chars += t.chars;
  });
  return { text, chars };
}
/** 두 자리 사이 글자 수의 **하한** — 행 경계에 숨은 글자는 0 으로 친다(그래서 이만큼 움직여도 결코 넘치지 않는다). */
function charsLowerBound(p: Pos, q: Pos): number {
  return selText({ y: p.y, x0: p.x, y1: q.y, x1: q.x, curAtEnd: true }).chars;
}
// why 는 진단에만 쓴다 — «선택이 왜 사라졌나» 는 눈으로 못 보는 축이라, 사라진 이유를 남겨야 신고를 받고 바로 짚는다.
function clearSel(why?: string): void {
  if (selBusy) return; // 걷는 중엔 거두지 않는다 — 끝나면 스스로 거둔다
  if (selAnchor && why) dlog('sel-off', why);
  selAnchor = null;
  inputSelectArmed = false;
  removeSelEls();
}
function removeSelEls(): void {
  for (const n of selEls) { try { n.remove(); } catch (_) { /* noop */ } }
  selEls = [];
}
/** 선택을 화면에 칠한다. 앱이 다시 그릴 때마다(onRender) 좌표로 새로 계산하므로 어긋나지 않는다. */
function drawSel(): void {
  const r = selRange();
  let scr: any = null;
  try { scr = (term.element && term.element.querySelector('.xterm-screen')) || null; } catch (_) { /* noop */ }
  if (!r || !scr) { removeSelEls(); return; }
  let baseY = 0;
  try { baseY = term.buffer.active.baseY; } catch (_) { /* noop */ }
  const rect = scr.getBoundingClientRect();
  const cw = rect.width / term.cols, ch = rect.height / term.rows;
  const segs = selSegments(r).filter((s) => s.y - baseY >= 0 && s.y - baseY < term.rows && s.x1 > s.x0);
  while (selEls.length > segs.length) { try { selEls.pop().remove(); } catch (_) { /* noop */ } }
  segs.forEach((s, i) => {
    if (!selEls[i]) { selEls[i] = el('div', { class: 'term-sel' }); scr.appendChild(selEls[i]); }
    const n = selEls[i];
    n.style.left = (s.x0 * cw) + 'px';
    n.style.top = ((s.y - baseY) * ch) + 'px';
    n.style.width = ((s.x1 - s.x0) * cw) + 'px';
    n.style.height = ch + 'px';
  });
}
/** 선택을 시작한 뒤 그 행들의 내용이 바뀌었나 — 바뀌었다면(앱이 다시 그렸거나 화면이 밀렸다) 좌표를 믿을 수 없다. */
function selStale(r: SelRange): boolean {
  if (!selAnchor) return false;
  for (let y = r.y; y <= r.y1; y++) {
    const was = selAnchor.snap.get(y);
    if (was !== undefined && bufRowText(y) !== was) return true;
  }
  return false;
}
/**
 * 선택을 지운다. 커서가 오른끝이면 백스페이스, 왼끝이면 앞으로 지우기 — 둘 다 앱이 이미 아는 조작이다.
 * 지운 글자는 되돌리기 스택에 넣는다(우리가 지웠으니 무엇을 지웠는지 안다).
 * 여러 행이면 walkDeleteSel 이 앱 커서로 글자 수를 잰 뒤 지운다(비동기) — 반환값 true 는 «맡았다» 는 뜻이다.
 */
function deleteSel(then?: string): boolean {
  const r = selRange();
  if (!r) { clearSel('empty'); return false; }
  if (selStale(r)) { clearSel('stale-row'); toast('화면이 바뀌어 선택을 취소했습니다', true); return false; }
  const { text, chars } = selText(r);
  if (r.y !== r.y1) { void walkDeleteSel(r, text, then); return true; }
  if (!chars) { clearSel('no-chars'); return false; }
  sendInput((r.curAtEnd ? SEQ.back : SEQ.del).repeat(chars) + (then || ''));
  undoStack.push({ k: 'text', text });
  dlog('sel-del', 'chars=' + chars);
  clearSel('deleted');
  return true;
}
/** 커서가 멈출 때까지 기다린다 — 움직였다가 잠잠해지면 true, 끝내 안 움직이면 false. 추측 타이머로 다시 보내지 않는다(#4406 교훈). */
function cursorSettle(from: Pos, maxMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let last = from, still = 0, moved = false;
    const tick = () => {
      const c = cursorPos();
      if (c && cmpPos(c, last)) { last = c; still = 0; moved = moved || !!cmpPos(c, from); }
      else still++;
      if (moved && still >= 3) return resolve(true);
      if (Date.now() - t0 > maxMs) return resolve(moved);
      setTimeout(tick, 16);
    };
    setTimeout(tick, 16);
  });
}
/**
 * 앱 커서를 목표 자리까지 방향키로 걸어 가고, 실제로 보낸 방향키의 순합(= 앱 글자 수, 부호는 방향)을 돌려준다.
 *  한 번에 «화면으로 센 하한» 만큼만 보내고 앱이 그린 커서를 다시 읽는다 — 행 경계의 숨은 글자는 다음 걸음이 채운다.
 *  하한이라 목표를 넘지 않으므로 입력의 처음·끝에서 방향키가 헛돌 일이 없다. 닿지 못하면 null(아무것도 지우지 않는다).
 */
async function walkCursor(target: Pos): Promise<number | null> {
  let net = 0;
  for (let round = 0; round < 24; round++) {
    const c = cursorPos();
    if (!c) return null;
    const d = cmpPos(c, target);
    if (!d) return net;
    const n = Math.max(1, d < 0 ? charsLowerBound(c, target) : charsLowerBound(target, c));
    sendInput((d < 0 ? SEQ.right : SEQ.left).repeat(n));
    net += d < 0 ? n : -n;
    if (!(await cursorSettle(c))) { dlog('sel-walk', 'stuck net=' + net); return null; }
  }
  return null;
}
async function walkDeleteSel(r: SelRange, text: string, then?: string): Promise<void> {
  selBusy = r;
  const target = r.curAtEnd ? { x: r.x0, y: r.y } : { x: r.x1, y: r.y1 };
  let net: number | null = null;
  try { net = await walkCursor(target); } finally { selBusy = null; }
  if (net === null || !net) {
    clearSel('walk-fail');
    toast('선택한 범위를 확인하지 못해 지우지 않았습니다', true);
    return;
  }
  // 걸어 온 쪽의 반대로 지운다 — 오른끝에서 왼끝으로 왔으면 앞으로 지우기, 왼끝에서 왔으면 백스페이스.
  sendInput((net < 0 ? SEQ.del : SEQ.back).repeat(Math.abs(net)) + (then || ''));
  undoStack.push({ k: 'text', text });
  dlog('sel-del', 'chars=' + Math.abs(net) + ' rows=' + (r.y1 - r.y + 1));
  clearSel('deleted');
  drawSel();
}
function copySel(): boolean {
  const r = selRange();
  if (!r) return false;
  //  #5332 — 지우기와 같은 잣대: 고른 뒤 그 행들이 바뀌었으면(밀림을 못 맞췄다) 엉뚱한 글을 복사하지 않는다.
  if (selStale(r)) { clearSel('stale-row'); toast('화면이 바뀌어 선택을 취소했습니다', true); return false; }
  const { text } = selText(r);
  if (!text) return false;
  copyText(text, false, true);
  return true;
}
/**
 * 선택 확장 — 앵커가 없으면 지금 자리에 세우고, 평범한 이동 바이트를 보낸다(칠하기는 onRender 가 한다).
 *  cross(Shift+↑/↓): 이미 행 머리(끝)에 있으면 윗(아랫)줄로 넘어간다. Ctrl+A 만으로는 Codex 는 윗줄로 가고 Claude Code 는
 *  제자리라(2026-09-28 두 앱 실측) ← 를 먼저 보내 두 앱이 같은 자리에 서게 한다. 입력 첫 행 머리에선 ← 를 보내지 않는다
 *  (빈 입력의 ← 는 두 앱 모두 «에이전트 보기» 다).
 */
function extendSel(seq: string, cross?: number): void {
  const c = cursorPos();
  if (!c) return;
  if (!selAnchor) {
    const snap = new Map<number, string>();
    let top = 0;
    try { top = term.buffer.active.baseY; } catch (_) { /* noop */ }
    for (let y = Math.max(top, c.y - SEL_MAX_ROWS); y <= c.y + SEL_MAX_ROWS && y < top + term.rows; y++) snap.set(y, bufRowText(y));
    selAnchor = { x: c.x, y: c.y, snap, base: curBase() };
    dlog('sel-on', 'x=' + c.x + ' y=' + c.y);
  }
  if (cross && cross < 0 && c.x <= rowTextStart(c.y) && !isPromptRow(c.y)) seq = SEQ.left + seq;
  else if (cross && cross > 0 && c.x >= rowEnd(c.y) && rowEnd(c.y + 1) > 2 && blankCh(cellAt(c.y + 1, 0)) && blankCh(cellAt(c.y + 1, 1))) seq = SEQ.right + seq;
  sendInput(seq);
}
function isTerminalInputFocused(): boolean {
  try { return !!term && (document.activeElement === term.textarea || !!(term.element && term.element.contains(document.activeElement))); } catch (_) { return false; }
}
/** ⌘A 첫 번: 앱이 아는 Home/End로 현재 입력줄만 선택한다. 출력·대화 이력은 절대 포함하지 않는다. */
function selectCurrentInput(): void {
  clearSel('select-input');
  inputSelectArmed = true;
  const from = cursorPos();
  sendInput(SEQ.home);
  // Home의 결과는 PTY 왕복 뒤 xterm 버퍼에 반영된다. 그 실제 커서 자리를 앵커로 삼아 End까지 넓힌다.
  //  #5332 — 종전 고정 45ms 는 왕복이 그보다 길면(원격 노드·바쁜 앱) Home 이 닿기 전 자리를 앵커로 잡아 «캐럿 뒤만» 골랐다.
  //   커서가 실제로 움직였다가 멈출 때까지 기다린다(cursorSettle — 추측 타이머로 다시 보내지 않는다). 이미 줄 머리였으면
  //   움직일 일이 없으니 상한(SELECT_HOME_WAIT_MS)만큼 기다린 뒤 그대로 넓힌다 — 앵커가 줄 머리인 건 같다.
  const go = (): void => { if (inputSelectArmed && isTerminalInputFocused()) extendSel(SEQ.end); };
  if (!from) { setTimeout(go, 45); return; }
  //  이미 줄 머리면(Home 이 할 일이 없다) 기다리지 않는다 — ⌘A 바로 뒤의 ⌘C 가 빈 선택을 만나지 않게.
  if (from.x <= rowTextStart(from.y)) { setTimeout(go, 45); return; }
  void cursorSettle(from, SELECT_HOME_WAIT_MS).then(go);
}
const SELECT_HOME_WAIT_MS = 600;
function selectWholeTerminal(): void {
  clearSel('select-all');
  try { term.selectAll(); } catch (_) { /* noop */ }
}

// ── 입력 **전체**의 처음·끝 (#5332) ─────────────────────────────────────────────────
//  원준님 2026-11-04: «클로드에서는 되는 ⌘A 등으로 입력중인 글자 선택하거나 오려붙이거나 … 코덱스엔 클로드만큼 반영 안 돼 있다».
//  Claude Code 전체화면은 #4406 판(app-select)이 입력 전체를 다룬다. 그 밖(Codex·Claude 인라인)은 이 판 — 종전엔 ⌘A·⌘⇧↑/↓·⌘↑/↓ 가
//  전부 Ctrl+A/E(= **지금 줄**)라 여러 줄 입력에서 그 줄 머리·끝에서 멈췄다. 앱엔 입력 처음·끝으로 가는 키가 없다(#3870 실측 — 두 앱 다
//  Ctrl+Home·M-< 무반응) → 입력칸의 두 끝을 화면에서 찾고, 앱 커서를 방향키로 **걸어** 간다(walkCursor — 하한씩 보내고 다시 재므로 넘치지 않는다).
//  입력칸 = 커서 행에서 위로 «› / ❯» 첫 행까지(사이 행은 전부 두 칸 들여쓰기) + 아래로 두 칸 들여쓴 이어지는 행들(빈 행에서 끝 — 그 아래가 발치).
//  못 찾거나(셸·목록·대화상자) 빈 입력칸(흐린 안내문)이면 null — 부른 쪽이 종전 «지금 줄» 동작으로 물러난다.
function isContRow(y: number): boolean {
  const c0 = cellAt(y, 0), c1 = cellAt(y, 1);
  return blankCh(c0) && blankCh(c1) && rowEnd(y) > 2;
}
//  #5332 — 입력 가운데의 **빈 줄**(⇧Enter 두 번). codex 는 그 줄을 완전히 빈 행으로 그린다(0.157.1·0.166.0 실측 — 들여쓰기도 배경색도 없다).
//   종전 판정은 빈 행에서 입력칸이 끝난다고 봐서 «a / 빈 줄 / b» 의 ⌘A 가 b 만(또는 아무것도) 못 골랐다. 그런데 입력칸 아래 발치
//   («  GPT-6-Sol medium · …») 도 두 칸 들여쓴 행이라 빈 행만 건너뛰면 발치까지 입력으로 먹는다. 그래서 **화면 맨 아래 덩어리**
//   (빈 행 뒤에 이어 붙은 글 행들 — 발치·슬래시 목록)를 먼저 찾아 그 위까지만 입력칸으로 본다. 덩어리를 못 가르면(커서가 그 안이다)
//   종전대로 첫 빈 행에서 끝낸다.
function isBlankRow(y: number): boolean { return rowEnd(y) === 0; }
/** 화면 맨 아래 «빈 행 뒤의 글 덩어리» 의 첫 행 — 없으면(빈 화면·빈 행이 없다) -1. */
function bottomBlockTop(): number {
  let base = 0;
  try { base = term.buffer.active.baseY; } catch (_) { /* noop */ }
  let y = base + term.rows - 1;
  while (y >= base && isBlankRow(y)) y--;
  if (y < base) return -1;
  while (y - 1 >= base && !isBlankRow(y - 1)) y--;
  return y - 1 >= base ? y : -1;
}
function inputBounds(): { start: Pos; end: Pos } | null {
  const c = cursorPos();
  if (!c) return null;
  const foot = bottomBlockTop();
  const inBody = (y: number): boolean => foot < 0 || foot <= c.y || y < foot - 1;   // 발치 덩어리와 그 위 빈 행은 입력칸이 아니다
  const blankOk = foot > c.y;                                                       // 발치를 갈랐을 때만 빈 행을 입력으로 본다
  let top = -1;
  for (let y = c.y; y >= Math.max(0, c.y - SEL_MAX_ROWS); y--) {
    if (isPromptRow(y)) { top = y; break; }
    if (isContRow(y) || (blankOk && isBlankRow(y) && y !== c.y)) continue;
    if (!(y === c.y && blankCh(cellAt(y, 0)) && blankCh(cellAt(y, 1)))) return null;
  }
  if (top < 0) return null;
  if (/^\d+[.)]\s/.test(bufRowText(top).slice(2))) return null;          // 번호 메뉴(대화상자) — 입력칸이 아니다
  let bot = Math.max(top, c.y);
  for (let y = bot + 1; y - top < SEL_MAX_ROWS && inBody(y); y++) {
    if (isContRow(y)) { bot = y; continue; }
    if (blankOk && isBlankRow(y)) continue;                                  // 빈 줄 — 아래에 입력 행이 더 있으면 그때 넓힌다
    break;
  }
  const head = cellAt(top, 2);
  if (top === c.y && c.x <= 2 && (!head || blankCh(head) || isDimAt(top, 2))) {
    if (bot === top) return null;                                        // 빈 입력칸(안내문은 흐리게 그려진다)
  }
  return { start: { x: 2, y: top }, end: { x: Math.max(2, rowEnd(bot)), y: bot } };
}
function isDimAt(y: number, x: number): boolean {
  try { const ln = term.buffer.active.getLine(y); const cell = ln && ln.getCell(x); return !!(cell && cell.isDim()); } catch (_) { return false; }
}
function snapRows(c: Pos): Map<number, string> {
  const snap = new Map<number, string>();
  let top = 0;
  try { top = term.buffer.active.baseY; } catch (_) { /* noop */ }
  for (let y = Math.max(top, c.y - SEL_MAX_ROWS); y <= c.y + SEL_MAX_ROWS && y < top + term.rows; y++) snap.set(y, bufRowText(y));
  return snap;
}
/** 선택을 입력 처음(dir<0)·끝(dir>0)까지 넓힌다 — 앵커는 그대로(없으면 지금 자리), 커서를 그 끝까지 걷는다. 걷는 동안 선택 모양은 목표까지로 고정. */
async function extendSelToInput(dir: -1 | 1): Promise<void> {
  const b = inputBounds(), c = cursorPos();
  if (!b || !c) { extendSel(dir < 0 ? SEQ.home : SEQ.end); return; }   // 입력칸을 못 찾았다 — 종전 «지금 줄»
  if (!selAnchor) { selAnchor = { x: c.x, y: c.y, snap: snapRows(c), base: curBase() }; dlog('sel-on', 'x=' + c.x + ' y=' + c.y); }
  const goal = dir < 0 ? b.start : b.end;
  const a = { x: selAnchor.x, y: selAnchor.y };
  const d = cmpPos(a, goal);
  if (!d) return;
  const [s, e] = d < 0 ? [a, goal] : [goal, a];
  selBusy = { y: s.y, x0: s.x, y1: e.y, x1: e.x, curAtEnd: d < 0 };
  drawSel();
  let net: number | null = null;
  try { net = await walkCursor(goal); } finally { selBusy = null; }
  if (net === null) { toast('입력한 글의 끝을 찾지 못했습니다.', true); dlog('sel-walk', 'input-fail dir=' + dir); }
  drawSel();
}
/** ⌘A — 입력이 여러 행이면 입력 전체(앵커=끝, 커서를 처음까지 걷는다). 한 행이면 종전 그대로(Home/End). */
function selectWholeInput(): void {
  const b = inputBounds();
  if (!b || b.start.y === b.end.y) { selectCurrentInput(); return; }
  clearSel('select-input');
  selAnchor = { x: b.end.x, y: b.end.y, snap: snapRows(b.end), base: curBase() };
  inputSelectArmed = true;
  dlog('sel-on', 'input rows=' + (b.end.y - b.start.y + 1));
  void extendSelToInput(-1);
}
/** ⌘↑/↓ — 캐럿만 입력 처음·끝으로(선택은 거둔다). */
async function caretToInput(dir: -1 | 1): Promise<void> {
  clearSel('caret-input');
  const b = inputBounds();
  if (!b) { sendInput(dir < 0 ? SEQ.home : SEQ.end); return; }
  const goal = dir < 0 ? b.start : b.end;
  const c = cursorPos();
  if (!c || !cmpPos(c, goal)) return;
  selBusy = { y: c.y, x0: c.x, y1: c.y, x1: c.x, curAtEnd: true };   // 걷는 동안 키를 받지 않는다(빈 선택 — 칠하지 않는다)
  try { await walkCursor(goal); } finally { selBusy = null; removeSelEls(); }
}

// ── 마우스는 pane 의 것이다 (#4406) ────────────────────────────────────────────────
//  누름·끌기·놓기를 여기서 가로채지 않는다. 웹이 하는 일은 하나 — 사람이 마우스를 쓰기 시작하면 키보드로 세운 우리
//  선택(Shift+방향키, 위 selAnchor)을 거둔다. 그 뒤의 선택은 마우스를 받은 쪽이 그린다.
//   · 앱이 마우스를 켠 pane(Claude Code 전체화면 — 1003+SGR): 입력칸 클릭 = 그 글자 앞으로 커서 · 끌기 = 선택 ·
//     선택한 채 Backspace/Delete = 그 글자만 지우기 — **앱이 스스로 한다**(2.1.283 바이너리: 입력칸 onClick 이 글자 폭을
//     재어 커서를 옮기고, 선택 삭제는 useInputSelectionBridge). 실측(격리 tmux): «반갑습니다» 를 끌고 Backspace → 그 다섯 글자만.
//     목록(권한 질문 등)도 항목 클릭을 앱이 받는다 — 그때는 포커스 항목이 커서를 쥐므로 «커서 행» 은 입력줄이 아닐 수 있다.
//   · 마우스를 안 켠 pane(Codex 0.157.1 실측 any=0 · 셸): xterm 이 스스로 선택한다(끌기 = 선택, ⌘C 복사).
//  ⚠ 되살리지 말 것 — 입력줄 끌기를 가로채 «누른 칸 수만큼 ←/→» 로 앱 커서를 끌고 다니던 판(d39e1ba4)은 ① 한글은 글자
//   하나가 두 칸이라 두 배를 갔고 ② PTY 왕복을 기다리지 않고 18ms 마다 다시 보내 넘치고 되돌아오기를 반복했다.
//   실측(그 알고리즘을 실제 Claude Code 에 재생): «반» 을 한 번 누르자 방향키 38개가 나가 앵커가 줄 맨 앞에 박혔고,
//   «다» 까지 끌어 두면 커서가 19↔23 칸을 끝없이 오갔다 — 원준님 신고 «이상한 곳이 선택되고 계속 바뀐다» 그대로다.
//   가로챈 누름은 앱에 닿지 않아 입력칸 클릭·끌기·선택 지우기까지 함께 죽었다. 되살리려면 먼저 이 머리말의 실측을 이겨야 한다.
export function wireInputLineMouse(host: HTMLElement): void {
  host.addEventListener('mousedown', () => { clearSel('mouse'); clearAppSel('mouse'); }, true);
  wireComposerClick(host);
}

// ── 입력칸의 마우스 선택·클릭 (#5332 — 마우스를 안 쥐는 앱: codex) ─────────────────────────────────
//  원준님 2026-11-04: «코덱스 위에서 드래그하고 cmd+c 나 이런 모든 기능들 클로드만큼». codex 는 마우스 보고를 안 켠다(appMouse=false) —
//  끌기는 xterm 이 스스로 칠하는 **웹 선택**이고 앱은 그 범위를 모른다. ⌘C 는 됐지만 ⌘X·⌫·덮어치기·⌘V 갈아 붙이기는 앱 쪽에선
//  아무 범위도 없어서 ⌫ 는 캐럿 앞 한 글자만 지웠다. 그래서 그 선택이 **입력칸 안에만** 걸쳐 있으면 키보드 선택(selAnchor)으로
//  넘겨받는다 — 앱 캐럿을 가까운 끝으로 걸어 가고(walkCursor — 하한씩 보내고 다시 재므로 넘치지 않는다) 반대 끝을 앵커로 세운 뒤,
//  키보드 선택과 같은 지우기(deleteSel)를 쓴다. 입력칸 밖에 걸친 선택(지난 대화)은 종전 그대로 복사만 된다.
//  클릭(끌지 않음)은 그 글자 앞으로 캐럿을 걸어 옮긴다 — 클로드 전체화면은 앱이 스스로 하는 일이다(#4406 머리말).
//  ⚠ 마우스를 쥐는 앱(appMouse)에선 아무것도 안 한다 — 그 앱이 누름·끌기를 받는다.
/** 넓은 글자(한글)의 뒤 칸을 가리키면 앞(dir<0)·뒤(dir>0) 칸으로 옮긴다. */
function cellFix(p: Pos, dir: -1 | 1): Pos { const c = cellAt(p.y, p.x); return c && c.w === 0 ? { x: p.x + dir, y: p.y } : p; }
/** xterm 선택이 입력칸 글자 안에만 걸쳐 있으면 그 범위(읽는 순서). 아니면 null. */
function xtermSelInInput(): { s: Pos; e: Pos } | null {
  if (TERM_UI.appMouse || appMouseTracking()) return null;
  try {
    if (!term.hasSelection()) return null;
    const p = term.getSelectionPosition();
    if (!p) return null;
    const b = inputBounds();
    if (!b || p.start.y < b.start.y || p.end.y > b.end.y) return null;
    const s0 = cellFix({ x: Math.max(p.start.x, rowTextStart(p.start.y)), y: p.start.y }, -1);
    const e0 = cellFix({ x: Math.min(p.end.x, Math.max(rowTextStart(p.end.y), rowEnd(p.end.y))), y: p.end.y }, 1);
    return cmpPos(s0, e0) < 0 ? { s: s0, e: e0 } : null;
  } catch (_) { return null; }
}
/** 웹 선택을 키보드 선택으로 넘겨받는다 — 됐으면 true(그때 selRange() 가 그 범위다). */
async function adoptXtermSel(r: { s: Pos; e: Pos }): Promise<boolean> {
  const c = cursorPos();
  if (!c) return false;
  const dist = (q: Pos): number => (cmpPos(c, q) < 0 ? charsLowerBound(c, q) : charsLowerBound(q, c));
  const [goal, anchor] = dist(r.s) <= dist(r.e) ? [r.s, r.e] : [r.e, r.s];
  try { term.clearSelection(); } catch (_) { /* noop */ }
  clearSel('adopt');
  selBusy = { y: r.s.y, x0: r.s.x, y1: r.e.y, x1: r.e.x, curAtEnd: goal === r.e };   // 걷는 동안 그 범위를 칠해 두고 키를 받지 않는다
  drawSel();
  let net: number | null = null;
  try { net = await walkCursor(goal); } finally { selBusy = null; }
  if (net === null) { removeSelEls(); toast('고른 위치를 찾지 못해 그대로 두었습니다', true); return false; }
  selAnchor = { x: anchor.x, y: anchor.y, snap: snapRows(anchor), base: curBase() };
  dlog('sel-adopt', 'rows=' + (r.e.y - r.s.y + 1) + ' walk=' + net);
  drawSel();
  return true;
}
/**
 * 입력칸 웹 선택 위의 키 — 맡았으면 true. ⌫·⌦ = 지우기 · ⌘X(윈도 Ctrl+X) = 복사하고 지우기 · 글자 = 지우고 그 글자.
 *  조합(IME) 시작 키는 삼킬 수 없어(#1300) 웹 선택만 거두고 흘린다 — 키보드 여러 행 선택과 같은 물러섬이다.
 */
function handleMouseSelKey(e: any): boolean {
  if (TERM_UI.appMouse || !term.hasSelection() || selRange() || inputSelectArmed) return false;
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  const cut = mod && !e.altKey && (e.key || '').toLowerCase() === 'x';
  const del = !e.ctrlKey && !e.metaKey && (e.key === 'Backspace' || e.key === 'Delete');
  const typing = !e.ctrlKey && !e.metaKey && !e.altKey && Array.from(e.key || '').length === 1;
  if (!cut && !del && !typing && e.keyCode !== 229) return false;
  const r = xtermSelInInput();
  if (!r) return false;
  if (e.keyCode === 229 || e.isComposing) { try { term.clearSelection(); } catch (_) { /* noop */ } return false; }
  e.preventDefault();
  if (cut) { try { copyText(term.getSelection(), false, true); } catch (_) { /* noop */ } }   // 복사는 제스처 안(동기)에서
  const ch = typing ? e.key : '';
  void adoptXtermSel(r).then((ok) => {
    if (ok) deleteSel(ch || undefined);
    else if (ch) sendInput(ch);                       // 넘겨받기에 실패해도 친 글자는 잃지 않는다
  });
  return true;
}
/** 붙여넣기가 입력칸 웹 선택을 갈아치운다(편집기 관례) — 맡았으면 true. */
function pasteOverMouseSel(t: string): boolean {
  const r = xtermSelInInput();
  if (!r) return false;
  const bytes = pasteBytes(t);
  if (!bytes) return false;
  void adoptXtermSel(r).then((ok) => { if (ok) deleteSel(bytes); else sendInput(bytes); });
  return true;
}
/** 입력칸 글자를 누르면(끌지 않고) 그 글자 앞으로 캐럿을 옮긴다. 두 번 누르기(단어 고르기)와 섞이지 않게 잠깐 기다렸다 간다. */
function wireComposerClick(host: HTMLElement): void {
  let down: { x: number; y: number; at: number } | null = null;
  let timer: any = null;
  host.addEventListener('mousedown', (e: MouseEvent) => {
    if (timer) { clearTimeout(timer); timer = null; }   // 두 번째 누름 — 단어 고르기다(캐럿을 옮기지 않는다)
    down = e.button === 0 && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && e.detail === 1 ? { x: e.clientX, y: e.clientY, at: Date.now() } : null;
  }, true);
  host.addEventListener('mouseup', (e: MouseEvent) => {
    const d = down; down = null;
    if (!d || TERM_UI.appMouse || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3 || Date.now() - d.at > 600) return;
    const target = composerCellAt(e.clientX, e.clientY);
    if (!target) return;
    timer = setTimeout(() => {
      timer = null;
      try { if (term.hasSelection()) return; } catch (_) { /* noop */ }
      void caretToCell(target);
    }, 260);
  }, true);
}
/** 화면 좌표 → 입력칸 글자 자리(글자 끝 너머는 그 행 끝으로). 입력칸 밖이면 null. */
function composerCellAt(cx: number, cy: number): Pos | null {
  try {
    const m = term.modes && term.modes.mouseTrackingMode;
    if (m && m !== 'none') return null;                 // 앱이 마우스를 받는 화면
    const scr = term.element && term.element.querySelector('.xterm-screen');
    if (!scr) return null;
    const rect = scr.getBoundingClientRect();
    const col = Math.floor((cx - rect.left) / (rect.width / term.cols));
    const row = Math.floor((cy - rect.top) / (rect.height / term.rows));
    if (col < 0 || row < 0 || col >= term.cols || row >= term.rows) return null;
    const y = term.buffer.active.viewportY + row;
    const b = inputBounds();
    if (!b || y < b.start.y || y > b.end.y) return null;
    const x = Math.min(Math.max(col, rowTextStart(y)), Math.max(rowTextStart(y), rowEnd(y)));
    return cellFix({ x, y }, -1);
  } catch (_) { return null; }
}
async function caretToCell(p: Pos): Promise<void> {
  const c = cursorPos();
  if (!c || !cmpPos(c, p) || selBusy) return;
  clearSel('click');
  selBusy = { y: c.y, x0: c.x, y1: c.y, x1: c.x, curAtEnd: true };   // 걷는 동안 키를 받지 않는다(빈 선택 — 칠하지 않는다)
  try { await walkCursor(p); } finally { selBusy = null; removeSelEls(); }
  dlog('caret-click', 'x=' + p.x + ' y=' + p.y);
}

// ── Claude Code 입력칸 선택 (#4406 후속) ────────────────────────────────────────────
//  원준님 2026-09-28: «⌘↓·↑↓ 로 윗줄 아랫줄까지 선택이 안 되고 ⌘X 가 여전히 안 된다». #3778 의 합성 선택은 줄을 못 넘는다
//  (글자 수를 화면에서 셀 수 없어서 — app-select.ts 머리말). Claude Code 는 **자기 화면 선택을 지우는 법**을 스스로 안다.
//  그래서 이 판에서는 — ① 선택하는 동안은 앱에 아무것도 안 보내고 웹이 글자 단위로 범위를 정해 칠한다(끌 때 튀던 d39e1ba4 의
//  «방향키로 앱 커서 끌기» 가 없다) ② 지우기·잘라내기·덮어쓰기 순간에만 합성 끌기로 그 범위를 앱에 선택시키고, **앱이 정확히
//  그 칸들을 칠한 것을 화면에서 확인한 뒤** Backspace 한 번 ③ 확인이 안 되면 지우지 않는다. 그동안 친 글자는 줄 세웠다가 뒤에 보낸다.
//  적용: 서버가 appMouse(Claude Code)라 답했고 · 마우스 보고가 켜져 있고(전체화면) · 커서가 입력칸 안일 때. 그 밖은 #3778 그대로.
type AppSel = { a: AsPos; f: AsPos; goal: number | null; fp: string; top: number };
let asel: AppSel | null = null;
let aselEls: HTMLElement[] = [];
let lastPress: { row: number; col: number; at: number } | null = null; // 앱이 본 마지막 누름(사람·합성) — 더블클릭 오인 방지
let lastUserDrag: { press: AsPos; release: AsPos; at: number } | null = null; // 사람이 끈 방향 — 이어받을 때 앵커 쪽
let opBusy = false;              // 합성 선택 → 확인 → ⌫ 가 도는 중 — 그동안 나가는 입력은 줄 세운다(순서 보존)
const opQueue: string[] = [];
let swallowOscUntil = 0;         // 합성 선택에 앱이 붙이는 자동복사(OSC52)는 클립보드에 안 쓴다(선택만으로 클립보드를 덮지 않는다)

function appSelActive(): boolean {
  try {
    if (prefs().lineSelect === false) return false;
    if (!TERM_UI.appMouse) return false;
    const m = term.modes && term.modes.mouseTrackingMode;
    if (!m || m === 'none') return false;
    if (term.buffer.active.type !== 'alternate') return false;
    // 판을 알 때(네이티브 설치 = 실행 파일 이름이 판)는 실측한 판 이상만. 모르면(매니지드 box-spawn·node) 켠다.
    const cmd = lastKnownState ? String(lastKnownState.cmd || '') : '';
    if (/^\d+\.\d+\.\d+$/.test(cmd) && !versionAtLeast(cmd, APP_SELECT_MIN)) return false;
    return true;
  } catch (_) { return false; }
}
/** 지금 화면(앱의 활성 페이지)을 순수 모듈이 읽는 모양으로. 행 = 화면 행(SGR 좌표와 같은 축). */
function termScreen(): AsScreen | null {
  let b: any;
  try { b = term.buffer.active; } catch (_) { return null; }
  const cols = term.cols, rows = term.rows, base = b.baseY, cache = new Map<number, any[]>();
  return {
    cols, rows,
    row(r: number) {
      if (r < 0 || r >= rows) return null;
      const hit = cache.get(r);
      if (hit) return hit;
      const line = b.getLine(base + r);
      if (!line) return null;
      const out: any[] = [];
      let c: any;
      for (let x = 0; x < cols; x++) {
        c = line.getCell(x, c);
        if (!c) { out.push({ ch: ' ', w: 1, bg: false, dim: false }); continue; }
        out.push({ ch: c.getChars() || ' ', w: c.getWidth(), bg: !c.isBgDefault() || !!c.isInverse(), dim: !!c.isDim() });
      }
      cache.set(r, out);
      return out;
    },
  };
}
function aselGeom(): { s: AsScreen; b: AsBox; caret: AsPos } | null {
  if (!appSelActive()) return null;
  const s = termScreen();
  if (!s) return null;
  const buf = term.buffer.active;
  const caret = { row: buf.cursorY, col: buf.cursorX };
  const b = findBox(s, caret);
  return b ? { s, b, caret } : null;
}
/** 세워 둔 선택을 지금 화면 좌표로. 입력칸 글자가 바뀌었으면(앱이 다시 그렸다) 낡은 선택이다 — 거둔다. */
function aselNow(g: { s: AsScreen; b: AsBox }): { a: AsPos; f: AsPos } | null {
  if (!asel) return null;
  if (boxFingerprint(g.s, g.b) !== asel.fp) { clearAppSel('stale'); return null; }
  const d = g.b.top - asel.top;
  return { a: { row: asel.a.row + d, col: asel.a.col }, f: { row: asel.f.row + d, col: asel.f.col } };
}
function clearAppSel(why?: string): void {
  if (asel && why) dlog('asel-off', why);
  asel = null;
  drawAppSel();
}
/** 칠하기 — #3778 과 같은 반투명 파랑(.term-sel). 줄을 넘는 선택은 그 줄 끝 한 칸을 더 칠해 «줄바꿈도 들었다» 를 보인다. */
function drawAppSel(): void {
  const g = asel ? aselGeom() : null;
  const r = g ? aselNow(g) : null;
  const segs: { row: number; x0: number; x1: number }[] = [];
  if (g && r && asCmp(r.a, r.f) !== 0) {
    const s = asCmp(r.a, r.f) < 0 ? r.a : r.f, e = asCmp(r.a, r.f) < 0 ? r.f : r.a;
    for (let row = s.row; row <= e.row; row++) {
      const x0 = row === s.row ? s.col : g.b.start;
      const x1 = row === e.row ? e.col : Math.min(g.s.cols, lineEnd(g.s, g.b, row, g.caret) + 1);
      if (x1 > x0) segs.push({ row, x0, x1 });
    }
  }
  let scr: any = null;
  try { scr = (term.element && term.element.querySelector('.xterm-screen')) || null; } catch (_) { /* noop */ }
  while (aselEls.length > segs.length) { const d = aselEls.pop(); try { d && d.remove(); } catch (_) { /* noop */ } }
  if (!scr || !segs.length) return;
  const rect = scr.getBoundingClientRect(), cw = rect.width / term.cols, ch = rect.height / term.rows;
  let view = 0;
  try { view = term.buffer.active.baseY - term.buffer.active.viewportY; } catch (_) { /* noop */ }
  segs.forEach((sg, i) => {
    let d = aselEls[i];
    if (!d) { d = el('div', { class: 'term-sel' }); scr.appendChild(d); aselEls[i] = d; }
    d.style.left = (sg.x0 * cw) + 'px';
    d.style.top = ((sg.row + view) * ch) + 'px';
    d.style.width = ((sg.x1 - sg.x0) * cw) + 'px';
    d.style.height = ch + 'px';
  });
}
let pendingEnter: { timer: any } | null = null;   // 폰 보내기가 화면 확인을 기다리며 미뤄 둔 Enter(enterAfterEcho)
/** 모든 PTY 입력의 한 문 — op 가 도는 동안은 줄 세운다(⌫ 보다 먼저 친 글자가 나가면 엉뚱한 자리에 들어간다). */
function emitInput(d: string): void {
  lastInputAt = Date.now();
  if (pendingEnter) fireEnter('before next input');   // 폰 보내기가 Enter 를 미뤄 둔 사이의 입력 — Enter 가 먼저다(#4990)
  //  먼저 넣은 경로의 파일이 아직 올라가는 중이면 Enter 를 맡는다(#6694). 저절로 나가는 답 · 화면 넘기기는 맡은 동안에도 그대로 지난다.
  if (!isAutoReply(d) && !/^\x1b\[[56]~$/.test(d)) {
    const r = enterHold.offer(d);
    if (r.act === 'hold') { dlog('hold', 'enter'); noteHold(true); toast('파일을 다 올리면 바로 보내겠습니다. Esc를 누르면 보내지 않습니다.'); }
    if (r.act === 'cancel') { dlog('hold', 'cancel'); noteHold(false); toast('보내기를 멈췄습니다.'); }
    if (r.act !== 'pass') { playInputs(r.send); return; }
  }
  if (opBusy) { opQueue.push(d); return; }
  rawInput(d);
}
// #7082 — 키 내용은 부모에게 보내지 않는다. 터미널을 열거나 스크롤한 일도 참여로 세지 않는다.
// Shift/Option+Enter(ESC CR)는 줄바꿈이다. 번호로 고르는 질문은 Enter 없이 답이 전송되기도 한다.
export function submitsAnswer(d: string, choiceCount: number): boolean {
  return d === '\r' || (/^[1-9]\r?$/.test(d) && Number(d[0]) <= choiceCount);
}
let submittedToShell = false;
function rawInput(d: string): void {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify({ t: 'i', d }));
    if (!submittedToShell && userTyped && submitsAnswer(d, questionRows?.childElementCount || pickN) && window.parent !== window) {
      window.parent.postMessage({ type: 'lively-term-submitted', id: SESSION_ID }, location.origin);
      submittedToShell = true;
    }
  } catch (_) { /* 소켓 또는 부모 창이 닫혔다 */ }
}
//  맡아 둔 입력을 순서대로 내보낸다(#6694). Enter 앞뒤로는 잠깐 띄운다 — 글과 한 덩어리로 읽히면 제출이 아니라 줄바꿈이 된다(#4990 · #5332).
//   내보내는 동안 새로 친 글은 op 처럼 뒤에 줄 세운다.
const PLAY_GAP_MS = 80;
async function playInputs(list: string[]): Promise<void> {
  if (!list.length) return;
  if (opBusy) { opQueue.push(...list); return; }
  beginOp();
  for (let i = 0; i < list.length; i++) {
    if (i && (list[i] === '\r' || list[i - 1] === '\r')) await new Promise((r) => setTimeout(r, PLAY_GAP_MS));
    rawInput(list[i]);
  }
  endOp();
}
let opWatchdog: any = null;
/** op 시작 — 입력을 줄 세운다. 어떤 이유로든 끝이 안 불리면 3초 뒤 스스로 푼다(입력이 영영 막히면 그게 가장 큰 사고다). */
function beginOp(): void {
  opBusy = true;
  clearTimeout(opWatchdog);
  opWatchdog = setTimeout(() => { if (opBusy) { dlog('asel-op', 'watchdog'); endOp(); } }, 3000);
}
function endOp(): void {
  clearTimeout(opWatchdog); opWatchdog = null;
  opBusy = false;
  while (opQueue.length && !opBusy) rawInput(opQueue.shift() as string);
}
/** 합성 누름을 보낸다 — 더블클릭 판정 창을 피해 기다린 뒤(pressPlan), 그 사이 입력칸이 바뀌었으면 그만둔다. */
function sendPress(seq: (press: 'first' | 'last') => string, first: AsPos, lastCell: AsPos, fp: string, then: (ok: boolean) => void): void {
  const plan = pressPlan(lastPress, first, lastCell, Date.now());
  const go = (): void => {
    const g = aselGeom();
    if (!g || boxFingerprint(g.s, g.b) !== fp) { then(false); return; }
    const p = plan.press === 'first' ? first : lastCell;
    rawInput(seq(plan.press));
    lastPress = { row: p.row, col: p.col, at: Date.now() };
    then(true);
  };
  if (plan.wait > 0) setTimeout(go, plan.wait); else go();
}
/** 앱이 우리 범위를 칠했는지 화면에서 확인한다(최대 ~0.9초 — 매니지드 왕복 중앙값 30ms, 최대 64ms 실측의 넉넉한 배수). */
function waitHighlight(first: AsPos, lastCell: AsPos, top: number, done: (ok: boolean) => void): void {
  const until = Date.now() + 900;
  const tick = (): void => {
    let lit = false;
    try { const g = aselGeom(); lit = !!(g && g.b.top === top && highlightMatches(g.s, g.b, first, lastCell)); } catch (_) { /* 아래 시간 끝 */ }
    if (lit) { done(true); return; }
    if (Date.now() > until) { done(false); return; }
    setTimeout(tick, 16);
  };
  tick();
}
/**
 * 지우기·잘라내기·덮어쓰기 — 합성 끌기로 앱에 선택시키고, 앱이 그 칸들을 칠한 걸 확인한 뒤 ⌫ 하나.
 *  from/to 는 캐럿 자리(칸 사이). 이미 앱이 그 범위를 칠해 둔 경우(마우스 선택 이어받기)엔 끌기를 건너뛴다.
 */
function runAppSelOp(kind: 'del' | 'cut' | 'replace', from: AsPos, to: AsPos, g: { s: AsScreen; b: AsBox; caret: AsPos }, alreadyLit = false): void {
  const cells = rangeCells(from, to);
  if (!cells) { clearAppSel('empty'); return; }
  const text = appSelText(g.s, g.b, asCmp(from, to) < 0 ? from : to, asCmp(from, to) < 0 ? to : from, g.caret);
  if (kind === 'cut') copyText(text, false, true); // 제스처 안(키 입력) — 사파리도 동기 복사가 된다
  const fp = boxFingerprint(g.s, g.b), top = g.b.top;
  clearAppSel(kind);
  beginOp();
  const finish = (ok: boolean): void => {
    if (ok) {
      rawInput('\x7f');                       // 앱: 선택한 채 Backspace = 그 범위를 입력칸에서 지운다(tryDelete)
      undoStack.push({ k: 'text', text });    // 합성 되돌리기(판을 모를 때)는 이 글자를 제자리에 다시 넣는다
      dlog('asel-' + kind, 'chars=' + Array.from(text).length);
      endOp();
      return;
    }
    // 앱이 다른 곳을 칠했거나 안 칠했다 — 지우지 않는다. 앱에 남은(어긋난) 선택은 캐럿 클릭으로 거둔다:
    //  남겨 두면 사람이 이어 누르는 Backspace 가 앱에서 **그 어긋난 범위**를 지운다.
    dlog('asel-abort', kind);
    toast(kind === 'cut' ? '선택한 글이 화면과 맞지 않아 지우지 않았습니다. 클립보드에는 복사했습니다' : '선택한 글이 화면과 맞지 않아 지우지 않았습니다. 다시 선택해 주세요', true);
    const g2 = aselGeom();
    if (g2 && !alreadyLit) sendPress(() => clickSeq(g2.caret), g2.caret, g2.caret, boxFingerprint(g2.s, g2.b), () => endOp());
    else endOp();
  };
  if (alreadyLit) { finish(true); return; }
  sendPress((press) => { swallowOscUntil = Date.now() + 1500; return dragSeq(cells.first, cells.last, press, g.s.cols); },
    cells.first, cells.last, fp, (sent) => { if (!sent) { finish(false); return; } waitHighlight(cells.first, cells.last, top, finish); });
}
/** 캐럿을 p 로(합성 클릭) — 앱은 입력칸 클릭을 «그 글자 앞으로» 받는다(글자 폭 인지). 이미 거기면 보내지 않는다. */
function moveCaretTo(p: AsPos, g: { s: AsScreen; b: AsBox; caret: AsPos }): void {
  clearAppSel('caret');
  if (p.row === g.caret.row && p.col === g.caret.col) return;
  beginOp();
  sendPress(() => clickSeq(p), p, p, boxFingerprint(g.s, g.b), () => endOp());
}
/** 사람이 끌어 둔 앱 선택(입력칸 안)을 이어받는다 — 앵커는 사람이 누른 쪽. 앱의 칠함은 캐럿 클릭으로 거둔다(두 겹 방지). */
function adoptAppHighlight(g: { s: AsScreen; b: AsBox; caret: AsPos }): { a: AsPos; f: AsPos } | null {
  const h = scanHighlight(g.s, g.b);
  if (!h) return null;
  const r = cellsToRange(g.s, h.first, h.last);
  const pressedLast = !!(lastUserDrag && Date.now() - lastUserDrag.at < 120000
    && lastUserDrag.press.row === h.last.row && Math.abs(lastUserDrag.press.col - h.last.col) <= 1);
  return pressedLast ? { a: r.to, f: r.from } : { a: r.from, f: r.to };
}
/** 키 하나를 이 판의 규칙으로 처리했으면 true(= keydown 끝). 덮어쓰기는 지우기를 걸고 false(= 글자는 흘러가 줄 선다). */
function handleAppSelKey(e: any): boolean {
  if (selBusy) return false; // #1155 가 여러 행 선택을 지우려고 커서를 걷는 중 — 그쪽 보호(키 삼킴)에 맡긴다
  if (!appSelActive()) { if (asel) clearAppSel('inactive'); return false; }
  // 화면은 필요할 때만 읽는다 — 선택이 없으면 판정에 필요 없고, 타이핑 한 글자마다 입력칸을 훑을 이유가 없다.
  let g = asel ? aselGeom() : null;
  const cur = g ? aselNow(g) : null;
  const hasSel = !!(cur && asCmp(cur.a, cur.f) !== 0);
  const act = decideAppSelKey(e, { mac: IS_MAC, hasSel });
  if (act.k === 'pass') {
    // 마우스로 끌어 둔 입력칸 선택(앱 선택) 위에 글자를 치면 갈아치운다 — 앱은 선택을 거두고 캐럿 자리에 넣기만 한다.
    //  앱 선택을 관측했을 때(appDragSelect)만 화면을 읽는다 — 평소 타이핑엔 비용이 없다.
    if (!hasSel && appDragSelect && !opBusy && isTypingKey(e)) {
      const g2 = aselGeom();
      const h = g2 ? scanHighlight(g2.s, g2.b) : null;
      if (g2 && h) { const r = cellsToRange(g2.s, h.first, h.last); runAppSelOp('replace', r.from, r.to, g2, true); }
    }
    return false;
  }
  // 앞 op(합성 끌기 → 확인 → ⌫)가 도는 중이면 선택을 바꾸는 키는 받지 않는다 — 두 번째 합성 누름이 첫 op 의 칠함 위에서
  //  시작되면 확인이 엇갈린다(격리 리뷰 지적). 글자는 위에서 이미 흘러 줄 선다(op 뒤에 나간다).
  if (opBusy && act.k !== 'clear' && act.k !== 'replace') { e.preventDefault(); return true; }
  if (!g) g = aselGeom();
  if (!g) { if (asel) clearAppSel('no-box'); return false; } // 입력칸이 아니다(목록·대화상자) — 종전 그대로
  if (act.k === 'clear') { clearAppSel('key:' + (e.key || '?')); return false; }
  if (act.k === 'replace') {
    // 지우기를 걸고 키는 흘린다 — 그 키가 낼 글자(IME 음절 포함)는 op 가 끝날 때까지 줄 선다. preventDefault 금지(#1300 계열).
    if (cur) runAppSelOp('replace', cur.a, cur.f, g);
    return false;
  }
  e.preventDefault(); // #633 계열: return false 는 xterm 자체 처리만 막는다 — 브라우저 기본동작도 막는다
  if (act.k === 'extend') {
    let base = cur;
    if (!base) {
      const adopted = adoptAppHighlight(g);
      if (adopted) {
        base = adopted;
        beginOp(); // 앱의 칠함을 거두는 클릭 — 그동안 친 것은 뒤로
        sendPress(() => clickSeq(g.caret), g.caret, g.caret, boxFingerprint(g.s, g.b), () => endOp());
      } else {
        const c = { row: g.caret.row, col: g.caret.col };
        base = { a: c, f: c };
      }
    }
    const mv = move(g.s, g.b, base.f, act.m as AsMotion, asel ? asel.goal : null, g.caret);
    asel = { a: base.a, f: mv.pos, goal: mv.goal, fp: boxFingerprint(g.s, g.b), top: g.b.top };
    dlog('asel', act.m + ' a=' + base.a.row + ':' + base.a.col + ' f=' + mv.pos.row + ':' + mv.pos.col);
    drawAppSel();
    return true;
  }
  if (act.k === 'caret') {
    const t = move(g.s, g.b, g.caret, act.m, null, g.caret).pos;
    moveCaretTo(t, g);
    return true;
  }
  if (act.k === 'collapse' && cur) {
    const s = asCmp(cur.a, cur.f) < 0 ? cur.a : cur.f, en = asCmp(cur.a, cur.f) < 0 ? cur.f : cur.a;
    moveCaretTo(act.to === 'start' ? s : en, g);
    return true;
  }
  if (act.k === 'selectInput') {
    const a = move(g.s, g.b, g.caret, 'inputStart', null, g.caret).pos, f = move(g.s, g.b, g.caret, 'inputEnd', null, g.caret).pos;
    asel = { a, f, goal: null, fp: boxFingerprint(g.s, g.b), top: g.b.top };
    drawAppSel();
    return true;
  }
  if (act.k === 'selectTerminal') { clearAppSel('select-all'); selectWholeTerminal(); return true; }
  if (act.k === 'copy' && cur) {
    const s = asCmp(cur.a, cur.f) < 0 ? cur.a : cur.f, en = asCmp(cur.a, cur.f) < 0 ? cur.f : cur.a;
    copyText(appSelText(g.s, g.b, s, en, g.caret), false, true);
    return true;
  }
  if (act.k === 'del' && cur) { runAppSelOp('del', cur.a, cur.f, g); return true; }
  if (act.k === 'cut') {
    if (cur && hasSel) { runAppSelOp('cut', cur.a, cur.f, g); return true; }
    // 우리 선택이 없으면 앱이 칠해 둔 선택(마우스)을 자른다 — 이미 칠해져 있으니 끌기 없이 ⌫ 만.
    const h = scanHighlight(g.s, g.b);
    if (h) { const r = cellsToRange(g.s, h.first, h.last); runAppSelOp('cut', r.from, r.to, g, true); return true; }
    if (appDragSelect) { toast('입력칸 안의 글자만 잘라낼 수 있습니다. 대화 글은 ⌘C로 복사하세요', true); return true; }
    return false; // 자를 게 없다 — 키는 종전대로(Windows Ctrl+X 는 앱의 단축키일 수 있다)
  }
  return false;
}
/**
 * 선택 표시·마우스 배선 한 벌 — boot() 와 런타임 시험(scripts/term-input-select-runtime.test.mjs)이 **같은 함수**를 건다.
 *  입력줄 선택 표시(#3778)는 앱이 다시 그릴 때마다 좌표로 새로 계산한다(우리가 위치를 «기억» 하지 않으므로 어긋나지 않는다).
 */
export function wireInputSelection(host: HTMLElement): void {
  try { term.onRender(drawSel); } catch (_) { /* noop */ }
  try { term.onScroll(drawSel); } catch (_) { /* noop */ }
  try { term.onRender(drawAppSel); } catch (_) { /* noop */ }
  try { term.onScroll(drawAppSel); } catch (_) { /* noop */ }
  wireInputLineMouse(host);
}
//  #5332 — 걷는 동안(selBusy) 친 글자는 버리지 않고 줄 세웠다가 걷기·지우기가 끝난 뒤 순서대로 보낸다. 종전엔 삼켜서 버렸다 —
//   고른 위에 «XY» 를 빨리 치면 Y 가 사라졌다(실측: «alpha beta gamma» 의 beta 위에 XY → «alpha X gamma»). 걷는 중간에 보내면
//   중간 자리에 박히므로 끝날 때까지 기다린다(지우기의 뒤따를 바이트는 같은 순간에 동기로 나가므로 그 뒤에 선다).
//  보통 글자와 ⌫ 만 줄 세운다 — 조합(IME)은 삼킬 수 없고(#1300), 단축키는 걷기가 끝난 화면에서 다시 누르는 게 맞다.
const busyKeys: string[] = [];
let busyFlushArmed = false;
function queueBusyKey(e: any): void {
  if (e.ctrlKey || e.metaKey || e.isComposing || e.keyCode === 229) return;
  const k = e.key === 'Backspace' ? SEQ.back : (!e.altKey && Array.from(e.key || '').length === 1 ? e.key : '');
  if (!k) return;
  busyKeys.push(k);
  if (busyFlushArmed) return;
  busyFlushArmed = true;
  const tick = (): void => {
    if (selBusy) { setTimeout(tick, 16); return; }
    busyFlushArmed = false;
    const d = busyKeys.splice(0).join('');
    if (d) { dlog('sel-queue', 'flush n=' + d.length); sendInput(d); }
  };
  setTimeout(tick, 16);
}
/** 사람이 붙여넣을 때 선택이 서 있으면 먼저 지운다(편집기 관례 — 붙여넣기는 선택을 갈아치운다). */
function pasteReplacingSel(t: string): void {
  if (t) watchPasteTip(t);
  //  #5332 — 키보드 선택(⇧방향키·⌘A)과 입력칸의 마우스 선택(codex)도 갈아치운다. 종전엔 선택을 둔 채 캐럿 자리에 덧붙었다.
  //   지우기는 deleteSel 의 «뒤따를 바이트» 로 붙여넣기를 싣는다 — 여러 행 지우기는 비동기라 순서가 그래야 지켜진다.
  if (t && !opBusy && !asel && !appDragSelect) {
    const r = selRange();
    if (r && !selBusy) { const bytes = pasteBytes(t); if (bytes && deleteSel(bytes)) return; }
    if (pasteOverMouseSel(t)) return;
  }
  if (t && !opBusy && (asel || appDragSelect)) {
    const g = aselGeom();
    const cur = g && asel ? aselNow(g) : null;
    if (g && cur && asCmp(cur.a, cur.f) !== 0) runAppSelOp('replace', cur.a, cur.f, g);
    else if (g && appDragSelect) { // 마우스로 끌어 둔 입력칸 선택 — ⌘X 와 같은 길(앱 칠함을 읽어 그대로 ⌫)
      const h = scanHighlight(g.s, g.b);
      if (h) { const r = cellsToRange(g.s, h.first, h.last); runAppSelOp('replace', r.from, r.to, g, true); }
    }
  }
  pasteText(t);
}
function doUndo(): void {
  // 앱이 되돌리기를 스스로 가진 판이면 앱의 것을 부르고 합성은 보내지 않는다(#3864 — 둘 다 보내면 두 번 되돌아간다).
  //  판은 가장 최근에 받은 pane 상태의 포그라운드 명령으로 판정한다(nativeUndoOk). 모르면 아래 합성.
  const cmd = lastKnownState ? lastKnownState.cmd : '';
  if (nativeUndoOk(cmd)) {
    // 합성 기록은 버린다 — 앱이 이미 지운 글자까지 세고 있어서, 재연결 등으로 판 확인이 잠깐 끊긴 사이 다음 되돌리기가
    //  합성으로 떨어지면 그만큼 «앞에 있던 글자»(초안)를 더 지운다. 이후 친 것은 다시 센다.
    undoStack.reset();
    sendInput(SEQ.undo); dlog('undo', 'app cmd=' + cmd); return;
  }
  const e = undoStack.pop();
  if (!e) { toast('되돌릴 작업이 없습니다.'); return; }
  undoBusy = true;
  try {
    if (e.k === 'yank') sendInput(SEQ.yank);                 // 앱의 kill-ring 에서 되붙인다
    else if (e.k === 'text') pasteText(e.text);              // 우리가 지운 선택을 그 자리에 다시 넣는다
    else if (e.k === 'typed') sendInput(SEQ.back.repeat(e.n)); // 방금 친 만큼 지운다
  } finally { setTimeout(() => { undoBusy = false; }, 0); }
  dlog('undo', e.k + (e.k === 'typed' ? ' n=' + e.n : ''));
}
function doRedo(): void {
  // Claude의 네이티브 undo는 그 앱의 자체 이력을 쓰므로 웹이 안전하게 역연산할 근거가 없다.
  // Codex와 구 Claude의 웹 합성 경로는 아래에서 실제 텍스트를 재적용한다.
  if (nativeUndoOk(lastKnownState ? lastKnownState.cmd : '')) { toast('이 버전의 Claude에서는 되돌린 글을 다시 살릴 수 없습니다.', true); return; }
  const next = undoStack.peekRedo();
  if (!next) { toast('다시 실행할 작업이 없습니다.'); return; }
  if (next.k === 'yank' || (next.k === 'typed' && !next.text)) { toast('이 작업은 다시 실행할 수 없습니다. 글을 직접 지워 주세요.', true); return; }
  const e = undoStack.redo();
  if (!e) return;
  undoBusy = true;
  try {
    if (e.k === 'typed') sendInput(e.text || '');
    else if (e.k === 'text') sendInput(SEQ.back.repeat(Array.from(e.text).length));
  } finally { setTimeout(() => { undoBusy = false; }, 0); }
  dlog('redo', e.k + (e.k === 'typed' ? ' n=' + e.n : ''));
}
/** 이 키를 line-edit 규칙으로 처리했으면 true(= keydown 을 여기서 끝낸다). */
function handleLineEditKey(e: any): boolean {
  // #4406 — Claude Code 입력칸(앱이 선택을 그리는 화면)이면 그 판의 규칙이 먼저다. 아니면 아래 #3778 그대로.
  if (handleAppSelKey(e)) return true;
  const p = prefs();
  // 여러 행 선택을 지우려고 앱 커서를 걷는 동안(walkDeleteSel)엔 키를 받지 않는다 — 걷는 중 친 글자는 중간 자리에 박힌다.
  if (selBusy) { e.preventDefault(); queueBusyKey(e); return true; }
  if (handleMouseSelKey(e)) return true;   // #5332 — 입력칸의 마우스 선택(codex)
  const act = decideKey(e, { mac: IS_MAC, hasSel: !!selRange() || inputSelectArmed, select: p.lineSelect !== false, inputActive: isTerminalInputFocused() });
  if (act.k === 'pass') return false;
  if (act.k === 'clear') { clearSel('key:' + (e.key || '?')); return false; }
  if (act.k === 'delThenPass') {
    const r = selRange();
    if (r && r.y !== r.y1) {
      // 여러 행 선택은 지우기가 비동기(앱 커서로 글자 수를 잰다)라 그 키를 먼저 흘리면 글자가 걷는 길 중간에 박힌다.
      //  보통 글자는 삼켜 두었다가 지운 뒤에 보낸다. 조합(IME) 시작 키는 삼킬 수 없어(#1300) 선택만 거둔다.
      if (e.keyCode === 229 || Array.from(e.key || '').length !== 1) { clearSel('ime-multirow'); return false; }
      e.preventDefault();
      deleteSel(e.key);
      return true;
    }
    // 선택을 먼저 지우고 그 키는 **그대로 흘린다**. 같은 소켓으로 순서대로 나가므로 «지우기 → 새 글자» 순서가 지켜진다.
    //  ⚠ 여기서는 preventDefault 를 하지 않는다 — 이 경로엔 IME 조합 시작(keyCode 229)이 섞여 있고, 그걸 막으면
    //   한글이 아예 안 써진다(#1300 계열). 아래 «삼키는» 갈래에서만 막는다.
    deleteSel();
    return false;
  }
  e.preventDefault(); // #633 계열: return false 는 xterm 자체 처리만 막고 브라우저 기본동작은 안 막는다
  if (act.k === 'undo') { doUndo(); return true; }
  if (act.k === 'redo') { doRedo(); return true; }
  if (act.k === 'copy') { copySel(); return true; }
  if (act.k === 'cut') { copySel(); deleteSel(); return true; }
  if (act.k === 'selectInput') { selectWholeInput(); return true; }
  if (act.k === 'extendInput') { void extendSelToInput(act.dir); return true; }
  if (act.k === 'caretInput') { void caretToInput(act.dir); return true; }
  if (act.k === 'selectAll') { selectWholeTerminal(); return true; }
  if (act.k === 'del') { deleteSel(); return true; }
  if (act.k === 'send') {
    clearSel('send');
    if (act.kill) undoStack.push({ k: 'yank' }); // 앱이 kill-ring 에 담았다 — 되돌리기는 Ctrl+Y 한 방
    sendInput(act.seq);
    return true;
  }
  if (act.k === 'extend') { extendSel(act.seq, act.cross ? act.dir : 0); return true; }
  return false;
}

function appMouseTracking(): boolean {
  const mode = term?.modes?.mouseTrackingMode;
  return !!mode && mode !== 'none';
}

function appCopySequence(mouseOn: boolean): string | null {
  if (!mouseOn) return null;
  if (TERM_UI.copySelectionKey === 'ctrl-insert') return '\x1b[2;5~';
  return TERM_UI.copyBridge ? '\x03' : null;
}

function copyAppSelection(sequence: string): void {
  clearAppSelect();
  armClipboardPromise();
  sendInput(sequence);
  armBridgeMissHint();
}

export function setupClipboard() {
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    // #6448 — 글자 선택이 ⇧←/→를 일반 화살표로 바꾸기 전에, 지금 보이는 질문의 단축키만 전달한다.
    if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const seq = questionShortcut(e, currentQuestion());
      if (seq) {
        e.preventDefault();
        if (!e.repeat) { userTyped = true; sendInput(seq); }
        return false;
      }
    }
    // ── 통합검색(Alt+K · 맥 ⌘K) — 이 프레임이 먹으면 셸이 못 듣는다 ─────────────────────────────
    //  세션 화면 안에서 터미널은 **iframe** 이라(session-chat.ts sc-term-frame) 여기서 눌린 키는 부모 문서에
    //  아예 도착하지 않는다. 그래서 셸의 전역 단축키가 "터미널만 켜 두면 안 먹는" 것처럼 보였다
    //  (상민님 2026-08-20 윈도우 앱 신고). 이미 있는 같은-오리진 다리로 넘긴다.
    //  ⚠ **Ctrl+K 는 가로채지 않는다** — 그건 readline `kill-line`(커서~줄끝 삭제)이라 뺏으면 셸이 불편해진다.
    //   Alt+K 는 터미널에서 ESC k(meta-k)이고 readline 기본 바인딩이 없어 잃는 것이 없다.
    //   맥 ⌘K 는 어차피 PTY 로 안 가므로 그대로 넘긴다.
    //  단독 탭(EMBED 아님)에서는 넘길 셸이 없다 — 그때는 가로채지 않고 그대로 흘려보낸다(공연히 키를 삼키지 않는다).
    //  #4530 — 판정은 글자가 아니라 **자판 위치까지** 본다. 한글 입력기가 켜져 있으면 ⌘K 의 e.key 가 'ㅏ' 로 오고,
    //   맥 Option+K 는 '˚' 로 온다 — 종전 `e.key === 'k'` 판정으로는 둘 다 안 넘어갔다(isTerminalOmniChord).
    //  #5835 — 사람이 Esc 를 눌렀다는 사실을 세션 화면(부모)에 알린다. 키는 그대로 pane 으로 간다(삼키지 않는다).
    //   대화창에서 보낸 말이 아직 배달 중이면 화면이 그 말을 거둔다(session-chat cancelUndelivered) — 안 그러면 서버의 제출 지킴이가
    //   Esc 로 입력칸에 되돌아온 글에 Enter 를 다시 눌러, 끊은 말이 또 들어간다(상민님 2026-11-30: «esc 를 3~4번 눌러야 멈춰»).
    //   한글 조합 중의 Esc(조합 취소)·수정자와 함께 누른 Esc 는 알리지 않는다. 단독 탭엔 알릴 화면이 없다.
    if (EMBED && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.repeat) {
      try { window.parent.postMessage({ type: 'lively-term-esc', id: SESSION_ID }, location.origin); } catch (_) { /* 부모가 없다 */ }
    }
    if (EMBED && isTerminalOmniChord(e)) {
      // #633 과 같은 이유로 preventDefault 필수 — return false 는 xterm 자체 처리만 막고 브라우저 기본동작은 안 막는다.
      e.preventDefault();
      try { window.parent.postMessage({ type: OMNI_MSG }, location.origin); } catch (_) { /* 부모가 없다 */ }
      return false;
    }
    // [#1300] 비IME 키(Space/Enter/Backspace/화살표 등) = 사파리 IME 커밋 신호 — 에코 추적만 해제한다
    //  (음절은 이미 실시간 에코돼 있어 보낼 것이 없다. 해제해 두면 이후 치환이 와도 엉뚱한 글자를 지우지 않는다).
    //  ⚠ 수정자 키(Shift/Ctrl/Alt/Cmd/CapsLock) 자체는 커밋이 아니다 — 예: 안녕하세요 + Shift+1 은
    //  kd16(Shift) → repl 요(커밋 치환) → kd49(!) 순서라, Shift 에서 해제하면 repl 요가 'DEL 없는 재전송'이 되어
    //  마지막 글자가 반복된다(안녕하세요요! — 실기기 제보). 해제 시 직전 값은 imeEchoDone 에 남겨 순서 변형도 방어.
    if (imeEcho && e.keyCode !== 229 && !e.isComposing && !MODIFIER_KEYCODES[e.keyCode]) { imeEchoDone = imeEcho; imeEcho = ''; }
    // Shift+Enter = 줄바꿈(제출 아님). xterm 은 Shift 유무와 무관하게 Enter 를 CR('\r')로만 보내 클로드 코드가 '제출'로 받는다.
    //  (Option/Alt+Enter 는 xterm 이 Meta+Enter '\x1b\r' 로 보내 클로드가 '줄바꿈'으로 받음 — 이미 동작). Shift 엔 그 경로가
    //  없으니, xterm 이 낼 그 '\r' 을 아래 onData 에서 '\x1b\r'(= Option+Enter 와 동일 바이트)로 바꿔치기해 같은 줄바꿈으로 만든다.
    //  ⚠ 왜 여기서 직접 sendInput('\x1b\r')(return false) 하지 않고 통과(return true) + onData 바꿔치기냐 — #633 계열 순서 문제:
    //   한글 조합 중이면 xterm 의 compositionHelper.keydown 이 '이 keydown 안에서' 음절을 동기 확정(→ onData 로 음절 먼저 전송)한
    //   뒤 evaluate 가 '\r' 을 낸다. 그 '\r' 만 바꾸면 '음절 → 줄바꿈' 순서가 저절로 맞아(우리가 IME 확정 타이밍을 안 건드림),
    //   직접 전송 시 비동기 음절보다 줄바꿈이 앞서 나가는 버그(#633 의 '야바보')를 원천 회피한다. 조합이 없으면 evaluate 가 바로 '\r'.
    if (e.key === 'Enter' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); // 브라우저 기본(히든 textarea 개행 삽입)이 IME 상태를 오염시키지 않게 — 실제 줄바꿈은 onData 바꿔치기가 담당
      shiftEnterPending = true;                                    // 이 keydown 이 곧 낼 '\r' 을 승격 대상으로 표시
      Promise.resolve().then(() => { shiftEnterPending = false; }); // 이 keydown 의 동기 onData 처리 직후 해제(다른 Enter 로 안 새게)
      return true; // xterm 통과 → (조합이면 음절 확정 후) '\r' 발생 → onData 가 '\x1b\r' 로 승격
    }
    // 입력줄 선택·되돌리기(#3778) — Shift+이동키·⌘ 계열 넷·Ctrl+Z/⌘Z(#3864: Ctrl+Z 는 PTY 로 흘리지 않는다). 아래 Alt 블록보다 **먼저** 본다:
    //  Alt+Shift+←/→(단어 단위 선택)를 아래 블록이 «그냥 단어이동» 으로 먼저 먹어 버리면 선택이 안 선다.
    if (handleLineEditKey(e)) return false;
    // Option/Alt + ←/→ = 단어 단위 이동. xterm 기본(macOptionIsMeta 미설정)으론 Option+방향키가 단어이동이 안 되므로
    //  Meta-b/Meta-f(\eb/\ef — bash readline·zsh 기본 바인딩)를 직접 셸로 흘려 비개발자도 단어 점프가 되게 한다.
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const wordSeq = e.key === 'ArrowLeft' ? '\x1bb' : '\x1bf';
      // #633 preventDefault 필수: return false 는 xterm '자체' 처리만 막을 뿐 브라우저 기본동작은 안 막는다
      //  (실측 defaultPrevented=false). 안 막으면 브라우저가 Option+←/→ 기본동작 = xterm 히든 textarea 안에서
      //  '단어 단위 캐럿 이동'(실측 9→6)을 해 IME 상태를 오염시켜 '직전 글자가 눌러붙어 반복'된다. → 항상 차단.
      e.preventDefault(); // 항상: 커서이동(브라우저 캐럿=반복버그 + xterm 기본 Alt+화살표 시퀀스=따라감) 원천차단
      // #633 실측(실브라우저 콘솔 로그): macOS 한글 IME 는 조합 중 Option+←/→ 를 keydown '두 번' 준다 —
      //  ① isComposing=true(조합 중) → 그 사이 IME 가 미완성 음절을 '스스로' 확정(compositionend → xterm 이
      //  '비동기'로 그 음절을 셸에 전송) → ② isComposing=false(확정 후). 즉 우리가 손대지 않아도 음절은 IME 가
      //  알아서 제자리에서 확정한다(과거의 synthetic compositionend·blur·textarea.value 읽기는 전부 불필요·유해였다:
      //  따라감/사라짐/줄중복/자모누출의 원인). → ①(조합 중 keydown)에선 '아무 것도 안 하고', ②(비조합 keydown,
      //  영문 타이핑도 이 경로)에서만 단어이동을 보낸다. 단, xterm 의 음절 전송이 비동기라 단어이동을 '동기'로
      //  보내면 음절보다 앞서 커서가 움직여 '야바보'가 되므로, setTimeout(0)로 미뤄 '음절 → 단어이동' 순서를 맞춘다.
      if (e.isComposing) return false; // ① 조합 중 keydown: IME 자연확정 방해 금지(아무 동작 안 함)
      const dSeq = wordSeq;            // ② 비조합 keydown: 단어이동을 한 틱 미뤄(비동기 음절 전송 뒤로) 보냄
      setTimeout(() => emitInput(dSeq), 0);
      return false;
    }
    // Alt/Option + Backspace = 커서 앞 '단어' 삭제(^W). Windows 크롬은 Ctrl+W 를 '탭 닫기'로 가로채 단어삭제로
    //  못 쓰므로(브라우저 예약 단축키라 preventDefault 불가), 가로채지지 않는 Alt+Backspace 로 동일 기능 제공.
    //  셸·Claude 입력 모두 backward-kill-word 로 동작(Mac 은 Option+Backspace).
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Backspace') {
      e.preventDefault(); // #633: 같은 이유 — Alt+Backspace 브라우저 기본 'textarea 단어삭제'가 IME 상태를 깨뜨린다(우리 ^W 는 그대로 전송).
      emitInput('\x17');
      return false;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return true;
    const k = (e.key || '').toLowerCase();
    if (k === 'c') {
      const mouseOn = appMouseTracking();
      // 웹(xterm) 선택이 있으면 그걸 복사 — 제스처 안이므로 동기 경로(사파리 포함 전 브라우저 동작, #1117 버그C).
      if (term.hasSelection()) { copyText(term.getSelection(), false, true); return false; }
      // [#972] Cmd+C 를 마우스모드 앱(Claude Code) 화면에선 Ctrl+C(\x03)로 브리지한다.
      //  Claude 는 마우스모드로 텍스트 선택을 자체 관리 → xterm 은 그 선택을 몰라(hasSelection=false) 위 copyText 를 못 탄다.
      //  게다가 macOS 는 xterm 이 Cmd(meta)키를 PTY 로 안 보내 앱이 Cmd+C 를 아예 못 받는다 — 반면 Ctrl+C 는 \x03 으로
      //  전달돼 앱의 '선택 복사 → OSC52'가 동작한다(그래서 Ctrl+C 만 됐다). 마우스모드면 Cmd+C 도 \x03 으로 보내 Ctrl+C 와
      //  동일하게 앱 복사를 트리거한다(셸 등 마우스모드 아님 화면은 손대지 않음 — 브라우저 기본 복사 유지).
      //  [#1117 버그C] 단, '무조건 브리지'는 사고를 냈다 — 선택이 없을 때 Cmd+C 를 누르면 앱엔 취소(^C)라서,
      //  두 번 누르면 Claude 가 종료됐다(복사하려다 앱을 죽임). 그래서 '앱 화면에서 드래그 선택이 실제로 관측된
      //  경우'(appDragSelect — onData 로 나가는 SGR 마우스 리포트를 trackAppMouse 가 추적)에만 브리지하고,
      //  아니면 아무 것도 보내지 않고 안내만 띄운다. Windows Ctrl+C도 관측된 선택일 때만 같은 브리지를 쓴다.
      const macCopy = e.metaKey && !e.ctrlKey;
      // Windows의 Ctrl+C는 선택이 없으면 본래의 중단 키다. 단, 앱이 관리하는 마우스 선택을 방금 관측했을
      // 때만 macOS의 Cmd+C와 같은 복사 브리지로 소비한다. 이 조건이 없으면 Ctrl+C를 복사로 오인해 앱을
      // 취소·종료시키거나, 반대로 선택 없는 중단을 막게 된다.
      // 코덱스가 알려 준 전용 복사 키를 사용한다. 선택 없는 Ctrl+C 는 원래의 중단 키로 둔다.
      const bridge = appCopySequence(mouseOn);
      const windowsObservedCopy = !IS_MAC && e.ctrlKey && !e.metaKey && bridge && appDragSelect;
      if (macCopy && mouseOn && !bridge) { dlog('cmdc-skip', 'no-bridge'); copyHintToast(); return false; }
      if (macCopy || windowsObservedCopy) {
        if (bridge) {
          // ⚠ 관측은 '1회용'이다(#1117 후속, 사파리 실기기 사고): 앱(CC)은 복사 후·출력 후 선택을 스스로 잃는데
          //  우리는 그걸 볼 수 없다. 관측을 소비하지 않으면 Cmd+C 연타의 2번째부터가 선택 없는 ^C(= 취소,
          //  두 번이면 CC 종료)로 들어간다. 그래서 브리지 1회마다 소비하고, 다시 복사하려면 다시 드래그해야 한다.
          if (appDragSelect) { copyAppSelection(bridge); dlog('cmdc-bridge', 'consume'); }
          else { dlog('cmdc-skip', 'no-app-selection'); copyHintToast(); }
          return false;
        }
        return true; // 마우스모드 아님 — 브라우저 기본 복사에 맡김(선택 없으면 자연히 no-op)
      }
      // Ctrl+C 를 마우스모드 앱에 그대로 흘리는 경로(아래 return true) — 드래그 선택이 관측돼 있으면 '복사 의도'로
      //  보고 사파리용 클립보드 promise 를 미리 커밋해 둔다(앱의 OSC52 가 곧 도착). 흐름은 바꾸지 않는다.
      if (e.ctrlKey && !e.metaKey && bridge && appDragSelect) armClipboardPromise();
      return true;
    }
    if (k === 'v') {
      // 붙여넣기는 네이티브 paste 이벤트(setupPaste)가 처리한다 — 이미지 업로드+경로, 여러 줄은 bracketed paste.
      //  Mac Cmd+V 는 그대로 흘려 paste 이벤트가 뜨게 한다(xterm 은 Cmd 키로 셸에 아무 것도 안 보냄).
      //  Ctrl+V 는 xterm 이 \x16(SYN)을 셸로 보내는 걸 막아야 해서 가로채되(return false), 붙여넣기 자체는
      //  역시 네이티브 paste 에 맡기고 클립보드 API 는 '폴백'으로만 쓴다 — 이유는 schedulePasteFallback 주석(#1084).
      if (e.metaKey && !e.ctrlKey) return true;
      schedulePasteFallback();
      return false;
    }
    return true;
  });
}
// ── 히든 textarea 위생(#1117 버그A 근본수정) ──
// xterm(5.5)의 히든 textarea 는 blur 와 Enter/Ctrl+C 때만 비워진다(실측·소스 확인). 그래서 IME 로 입력한 글자,
//  비키보드 입력(딕테이션·이모지 팔레트·길게눌러 악센트), 우클릭 메뉴용 선택 주입(xterm rightClickHandler)이
//  '잔류물'로 계속 쌓인다. 평소엔 무해하지만, 캐럿이 값 '중간'으로 옮겨지는 순간(막히지 않은 브라우저 기본동작 —
//  Cmd+Z 언두, select-all 후 치환 등) xterm CompositionHelper 의 인덱스 산술이 어긋난다:
//   · diff = newValue.replace(oldValue,'') 는 oldValue 가 부분문자열이 아니게 되면 '전체 값'을 반환 →
//     IME 활성 상태에선 어떤 키를 눌러도 잔류물 전체(과거 입력·주입 텍스트 = "특정 문자열")가 통째로 전송된다(버그A).
//   · substring(start,end) 는 엉뚱한 고정 글자를 전송한다(#633 의 '직전 글자 반복'이 이것의 1글자 변종).
//  '새로고침하면 낫는' 이유가 정확히 textarea 리셋이다 → 여기서 '유휴 300ms'마다 미리 리셋해 잔류물의 수명을
//  없앤다(원인 제거). xterm 의 조합 확정 읽기(setTimeout 0)와 keydown-diff 읽기(setTimeout 0)는 수 ms 안에 끝나므로
//  300ms 유휴 청소와 경합하지 않는다.
//  ⚠ 조합 중(imeComposing)엔 절대 청소 금지 — IME 상태를 건드리면 사라짐/중복/자모누출(#633 실패 목록 참조).
//  ⚠ 컨텍스트 메뉴가 떠 있는 동안도 보류 — xterm 이 '우클릭 메뉴의 복사'용으로 선택 텍스트를 textarea 에 넣어 두는데
//    그걸 지우면 메뉴 복사가 빈 값을 복사한다. 다음 상호작용(키/클릭/copy/paste)에서 재개.
export function setupTextareaHygiene() {
  const ta = term.textarea;
  if (!ta) return;
  let menuHold = false, timer = null;
  // 사파리(WebKit)는 IME 가 프로그램적 value 변경에 민감하다 — 청소 주기를 길게 잡아 IME 와의 상호작용을
  //  최소화한다(잔류물 수명 상한은 유지되므로 버그A 방어력은 그대로, #1117 사파리 회귀 예방적 완화).
  const IDLE = IS_SAFARI ? 1500 : 300;
  const sweep = () => {
    if (imeComposing || menuHold) return;
    try { if (ta.value) { dlog('hygiene', diagPreview(ta.value)); ta.value = ''; } } catch (_) { /* noop */ }
  };
  const arm = () => { clearTimeout(timer); timer = setTimeout(sweep, IDLE); };
  ta.addEventListener('compositionstart', () => { imeComposing = true; }, true);
  ta.addEventListener('compositionend', () => { imeComposing = false; arm(); }, true);
  ta.addEventListener('keydown', arm, true);
  ta.addEventListener('keyup', arm, true);
  ta.addEventListener('input', arm, true);
  try { if (term.element) term.element.addEventListener('contextmenu', () => { menuHold = true; }, true); } catch (_) { /* noop */ }
  const resume = () => { menuHold = false; arm(); };
  document.addEventListener('mousedown', resume, true);
  document.addEventListener('keydown', resume, true);
  document.addEventListener('copy', resume, true);
  document.addEventListener('paste', resume, true);
  arm();
}
// ── IME 이벤트 트레이스(#1117 사파리 한글 깨짐 규명용) ──
// 사파리에서 한글 조합이 깨지는 문제(라이브에서도 재현 = #1117 수정과 무관한 선재 버그)는 사파리의
//  keydown/composition/input 이벤트 '순서·타이밍'이 크롬과 달라 xterm CompositionHelper 의 인덱스 산술이
//  어긋나는 것으로 추정된다 — 정확한 지점을 잡으려면 실기기 이벤트 트레이스가 필요하다. 그래서 조합 관련
//  이벤트 전부와 실제 전송 바이트(out)를 진단 링버퍼에 남긴다. 타이핑 1문장 ≈ 60~80줄 — 링버퍼(400)로 충분.
//  [입력 진단 복사]에 그대로 실려 제보와 함께 온다. 성능 영향 무시 가능(문자열 push 뿐).
function setupImeTrace() {
  const ta = term.textarea;
  if (!ta) return;
  const st = () => { try { return ' len=' + ta.value.length + ' sel=' + ta.selectionStart; } catch (_) { return ''; } };
  ta.addEventListener('keydown', (e) => dlog('kd', (e.keyCode || 0) + (e.isComposing ? ' C' : '') + ' ' + diagPreview(e.key || '', 8) + st()), true);
  ta.addEventListener('compositionstart', (e) => dlog('cs', diagPreview((e && e.data) || '', 12) + st()), true);
  ta.addEventListener('compositionupdate', (e) => dlog('cu', diagPreview((e && e.data) || '', 12) + st()), true);
  ta.addEventListener('compositionend', (e) => dlog('ce', diagPreview((e && e.data) || '', 12) + st()), true);
  ta.addEventListener('input', (e) => dlog('in', ((e && e.inputType) || '?') + ' ' + diagPreview((e && e.data) || '', 12) + st()), true);
}
// [#1084] Ctrl+V 붙여넣기 경로는 '둘'이 될 수 있다 → 그래서 폴백은 '예약'하고 네이티브가 뜨면 취소한다.
//  ① 네이티브 paste 이벤트(setupPaste) ② 클립보드 API 직접 읽기. keydown 에서 return false 는 xterm '자체' 처리만
//  막을 뿐 브라우저 기본동작은 안 막으므로(#633 실측 — preventDefault 를 해야 막힌다), Ctrl+V 가 OS 붙여넣기
//  단축키인 윈도우에선 ①이 그대로 뜬다 → 예전처럼 ②를 keydown 에서 즉시 실행하면 **두 번 붙여넣어졌다**(사용자 신고).
//  맥은 Ctrl+V 가 OS 붙여넣기가 아니라 ①이 안 떠서 증상이 없었고(그래서 맥 Ctrl+V 는 ②가 유일한 경로 — 없애면 회귀).
//  → ②를 한 틱 미뤄 예약하고, ①이 실제로 처리하면 취소한다. 어느 플랫폼이든 정확히 한 번. (지연은 ①이 keydown
//   기본동작으로 즉시 디스패치되므로 사실상 체감 0 — 폴백이 실제로 도는 맥 Ctrl+V 에서만 60ms 늦다.)
let pasteFallbackTimer = null;
function cancelPasteFallback() { if (pasteFallbackTimer) { clearTimeout(pasteFallbackTimer); pasteFallbackTimer = null; } }
function schedulePasteFallback() {
  cancelPasteFallback();
  if (!(navigator.clipboard && navigator.clipboard.read && window.isSecureContext)) return; // 비보안 origin — 네이티브 paste 만이 경로
  pasteFallbackTimer = setTimeout(() => {
    pasteFallbackTimer = null;
    dlog('paste-src', 'fallback-api');
    navigator.clipboard.read().then(async (its) => {
      let textDone = false; // 클립보드가 항목을 여러 개로 쪼개 줘도 텍스트는 한 번만 붙인다(중복 방지)
      for (const it of its) {
        const t = (it.types || []).find((x) => x.startsWith('image/'));
        if (t) void dropFileToAgent(new File([await it.getType(t)], 'pasted.' + (t.split('/')[1] || 'png'), { type: t }));
        else if (!textDone && (it.types || []).includes('text/plain')) { textDone = true; pasteReplacingSel(await (await it.getType('text/plain')).text()); }
      }
    }).catch(() => navigator.clipboard.readText().then((t) => pasteReplacingSel(t)).catch(() => { /* noop */ }));
  }, 60);
}
// 붙여넣기(이미지·텍스트)를 네이티브 paste 이벤트로 처리 — 보안 컨텍스트 불문·권한 프롬프트 없이 동작(GitHub·Slack 방식).
//  capture 단계에서 xterm 텍스트영역보다 먼저 잡아 기본 붙여넣기를 막고 우리가 처리(중복 방지). 이미지=업로드+경로, 텍스트=bracketed.
//  실제로 처리한 분기에서만 폴백을 취소한다 — 내용이 비어 우리가 아무것도 못 한 paste 는 폴백이 이어받게(#1084).
export function setupPaste() {
  const dz = panesEl || document.body;
  dz.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const img = [...(dt.items || [])].find((it) => it.kind === 'file' && (it.type || '').startsWith('image/'));
    if (img) {
      e.preventDefault(); e.stopImmediatePropagation();
      const blob = img.getAsFile();
      if (blob) { cancelPasteFallback(); dlog('paste-src', 'native-image'); dropFileToAgent(blob); }
      return;
    }
    const text = dt.getData('text/plain') || dt.getData('text') || '';
    if (text) { e.preventDefault(); e.stopImmediatePropagation(); cancelPasteFallback(); dlog('paste-src', 'native'); pasteReplacingSel(text); }
  }, true);
}

// 현재 셀(줄) 높이 px — 픽셀 단위 스크롤 입력(트랙패드·터치)을 줄 수로 환산하는 기준.
function cellHeightPx() {
  try {
    const scr = (term.element && term.element.querySelector('.xterm-screen')) || term.element;
    return Math.max(4, scr.getBoundingClientRect().height / term.rows);
  } catch (_) { return 17; }
}

/**
 * 휠 한 번 → 몇 줄(normal buffer 의 로컬 스크롤) · 앱에 보낼 SGR 휠 틱 수(alt-screen + 앱 마우스모드). 순수 함수다 —
 *  세션 대화창(web/lib/term-prefs.ts termWheelTicks)이 같은 셈을 옮겨 적어 터미널과 같은 줄 수로 굴러가고(#4797),
 *  scripts/term-prefs-parity.test.mjs 가 이 함수와 맞댄다. acc 는 트랙패드 픽셀 잔차(px)와 그 시각(at)이다.
 *  · 마우스(이산 노치) — 종전 공식 그대로: 픽셀 근사 × scrollSpeed 줄 · 앱에는 이벤트당 round(scrollSpeed) 틱 고정.
 *  · 트랙패드(연속 픽셀) — 손가락 이동 × padGain 을 칸 높이로 나눈 정수 줄(잔차 이월) · 앱에는 그 줄 수만큼(최대 12).
 */
export function wheelStep(e: { deltaY: number; deltaMode: number; timeStamp?: number }, notch: boolean, speed: number, gain: number,
  cellPx: number, rows: number, acc: { px: number; at: number }): { lines: number; reps: number } {
  let lines;
  if (e.deltaMode === 2) {                         // page 단위(드묾)
    lines = e.deltaY * rows;
  } else if (notch) {
    acc.px = 0;                                    // 입력원이 바뀌었다 — 남은 픽셀 잔차는 버린다
    const approx = e.deltaMode === 1 ? e.deltaY : (Math.trunc(e.deltaY / 18) || (e.deltaY > 0 ? 1 : -1));
    lines = approx * Math.max(1, Math.round(speed));
  } else {
    const now = e.timeStamp || 0;
    if (acc.px && (Math.sign(acc.px) !== Math.sign(e.deltaY) || now - acc.at > 300)) acc.px = 0; // 방향전환·묵은 잔차는 리셋
    acc.at = now;
    acc.px += e.deltaY * Math.max(0.2, gain);
    lines = Math.trunc(acc.px / cellPx);
    acc.px -= lines * cellPx;                      // 소수 잔차는 남겨 다음 이벤트로 이월(픽셀 정확)
  }
  const n = Math.trunc(lines);
  //  앱(Claude Code 등)에 보낼 틱. 마우스는 종전처럼 '이벤트당 scrollSpeed 틱' 고정이어야 한다 —
  //   맥 가속으로 한 칸의 deltaY 가 4~161px 로 널뛰므로(실측) 픽셀 비례로 보내면 같은 한 칸이 최대 4배 빨라진다.
  //   트랙패드는 반대로 픽셀 누적으로 찬 줄 수만큼 보낸다(잔차는 다음 이벤트로 이월).
  const reps = notch ? Math.min(Math.max(1, Math.round(speed)), 12) : Math.min(Math.abs(n), 12);
  return { lines: n, reps };
}

// 코덱스가 열 수 있는 편집기·페이저. 마우스를 켜지 않았으면 휠 보고를 명령으로 읽으므로 종전 방향키 스크롤에 맡긴다.
const EDITOR_OR_PAGER = /(?:^|[\\/])(?:vi|vim|nvim|view|nano|micro|emacs|hx|helix|edit|less|more|most|bat|delta)(?:\.exe)?$/i;

// 휠 처리 — 마우스 휠(이산 노치)과 트랙패드(연속 픽셀)를 서로 다른 단위로 다룬다(#1168).
//  종전에는 한 배수(scrollSpeed)를 두 입력에 똑같이 곱하고 픽셀 잔차를 버렸다(`trunc(dy/18) || ±1` → 최소 1줄 강제).
//  트랙패드는 1~10px 델타가 17ms 간격으로 오므로(실측 307건: median 5px·17ms) 손가락 이동량과 무관하게 '이벤트 수'만큼
//  스크롤됐다 — 그래서 마우스 기준으로 맞춘 값(3)이 트랙패드에선 과속했다. 같은 값이 두 단위를 뜻한 셈.
//  · 마우스 휠 = 종전 공식 그대로(회귀 방지): 픽셀 근사 × scrollSpeed.
//  · 트랙패드 = 손가락 이동 픽셀을 실측 셀높이로 나눠 줄로 환산하고 소수 잔차는 다음 이벤트로 이월 × padGain(1이면 1:1).
//  normal buffer=로컬 스크롤백 / alt+마우스 추적=SGR / 추적이 꺼진 코덱스=페이지 이동 / 그 밖의 alt=xterm 기본.
//  줄·틱 셈은 위 wheelStep 한 자리다(대화창이 같은 셈을 옮겨 적는다).
function codexWheelInput(): 'mouse' | 'page' | null {
  const st = lastKnownState;
  if (!st?.alt) return null;
  const windowsCodex = st.mux === 'psmux' && TERM_UI.harness === 'codex';
  if (windowsCodex && st.codexLaunch) return st.mouseOn ? 'mouse' : 'page';
  // #6768 — psmux 3.3.7 은 마우스 값도 시작 명령도 비워 보내 codexLaunch 가 늘 거짓이고, 현재 명령은 코덱스가 부리는
  // node·git 으로 바뀐다. 다시 붙은 뒤에는 코덱스도 마우스 모드를 다시 보내지 않아 이 화면이 스스로 알 길이 없다.
  // 코덱스는 이 판에서 마우스 추적을 켜고 시작하므로(0.179.0 실측) 휠 보고를 보낸다.
  if (windowsCodex && st.flagsMissing) return EDITOR_OR_PAGER.test(st.cmd) ? null : 'mouse';
  // 같은 세션에서 셸이나 페이저를 열 수 있으므로 pane의 포그라운드 명령으로 확인한다.
  // 중앙 tmux는 코덱스에 붙었을 때도 멤버 실행기 이름(box-spawn)을 보고한다.
  const codexPane = /(?:^|[\\/])codex(?:\.exe)?$/i.test(st.cmd)
    || (st.mux === 'tmux' && st.cmd === 'box-spawn' && TERM_UI.harness === 'codex');
  if (codexPane) return paneMouseKnown(st) && !st.mouseOn ? 'page' : 'mouse';
  if (!windowsCodex) return null;
  // Windows에서 psmux가 코덱스의 상주 보조 프로세스를 보고할 수 있다.
  // 재접속 직후 브라우저에 마우스 추적 상태가 없어도 방향키 폴백을 막는다.
  if (/(?:^|[\\/])codex-code-mode-host(?:\.exe)?$/i.test(st.cmd)) return st.mouseOn ? 'mouse' : 'page';
  // Git 이름은 다른 프로그램도 쓸 수 있으므로 마우스 추적이 보고될 때만 휠을 보낸다.
  return st.mouseOn && /(?:^|[\\/])git(?:-remote-https?)?(?:\.exe)?$/i.test(st.cmd) ? 'mouse' : null;
}

let lastCodexPageScroll = { at: -Infinity, direction: 0 };
function sendCodexPageScroll(lines: number) {
  if (!lines) return;
  const direction = Math.sign(lines);
  const now = performance.now();
  // 시작할 때 마우스 추적을 끈 코덱스는 SGR 보고를 무시할 수 있다.
  // 기본 페이지 이동 키를 쓰되 휠·스와이프 한 번에 여러 페이지를 건너뛰지 않게 한다.
  if (direction === lastCodexPageScroll.direction && now - lastCodexPageScroll.at < 150) return;
  lastCodexPageScroll = { at: now, direction };
  sendInput(direction < 0 ? '\x1b[5~' : '\x1b[6~');
}

export function setupWheel() {
  if (!term.attachCustomWheelEventHandler) return; // 구버전 xterm — 네이티브 휠(스크롤백 미사용 시 무동작)
  const NOTCH_MIN_PX = 100; // wheelDeltaY 를 안 주는 브라우저용 폴백 임계 — 이보다 큰 픽셀 점프는 노치로 본다
  const cellFromEvent = (e) => {
    try {
      const scr = (term.element && term.element.querySelector('.xterm-screen')) || term.element;
      const r = scr.getBoundingClientRect();
      return {
        col: Math.min(term.cols, Math.max(1, Math.floor((e.clientX - r.left) / (r.width / term.cols)) + 1)),
        row: Math.min(term.rows, Math.max(1, Math.floor((e.clientY - r.top) / (r.height / term.rows)) + 1)),
      };
    } catch (_) { return { col: 1, row: 1 }; }
  };
  // 이산 노치(마우스 휠)인가 연속 픽셀(트랙패드)인가 — 브라우저가 주는 신호로만 판별한다.
  //  실측(맥 크롬 150): 마우스 66/66 이 wheelDeltaY 120 배수, 트랙패드 300/300 이 비배수(=deltaY×3) → 이 신호로 완전 분리된다.
  //  주의: 120 은 '노치다'라는 표지일 뿐 칸 수가 아니다 — 맥은 휠 한 칸을 여러 이벤트로 쪼개 보내며(dy 4→22→69→73)
  //  전부 wheelDeltaY=-120 을 싣는다. 그래서 칸 수를 세지 않고 종전처럼 deltaY 픽셀을 그대로 쓴다.
  const isNotch = (e) => {
    if (e.deltaMode !== 0) return true;              // line/page 단위 = 이산 노치(파이어폭스 마우스 휠 등)
    const wdy = e.wheelDeltaY;                       // Blink/WebKit legacy: 마우스 휠은 120 배수, 트랙패드는 임의값
    if (typeof wdy === 'number' && wdy !== 0) return Math.abs(wdy) % 120 === 0;
    return Math.abs(e.deltaY) >= NOTCH_MIN_PX;       // wheelDeltaY 없는 브라우저(파이어폭스 트랙패드 등) 폴백
  };
  const acc = { px: 0, at: 0 };                      // 연속 입력의 픽셀 잔차(그리고 그 시각)
  term.attachCustomWheelEventHandler((e) => {
    cancelPromptSeek(true); // 질문 위치 자동 탐색 중 사용자가 직접 휠을 굴리면 즉시 중단(#967)
    let alt = false, mouseOn = false;
    try { alt = term.buffer.active.type === 'alternate'; } catch (_) { /* noop */ }
    try { mouseOn = !!(term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none'); } catch (_) { /* noop */ }
    const notch = isNotch(e);
    if (alt && mouseOn && notch && scrollSpeed <= 1) return true; // 1칸=1줄이면 xterm 의 검증된 전달 그대로(회귀 없음)
    // 이 이벤트가 몇 줄인지 산출 — 마우스는 종전 공식, 트랙패드는 실측 셀높이로 픽셀→줄 환산(wheelStep).
    const { lines: n, reps } = wheelStep(e, notch, scrollSpeed, padGain, cellHeightPx(), term.rows, acc);
    const codexInput = alt ? codexWheelInput() : null;
    if (alt && (mouseOn || codexInput === 'mouse')) {
      // 앱(Claude Code 등)에 SGR 휠을 직접 보낸다(틱 수는 wheelStep 머리말).
      if (!n || !reps) return false;                 // 세로 이동이 없거나 한 줄이 채 안 찼다
      const c = cellFromEvent(e);
      const btn = n < 0 ? 64 : 65;                   // 64=휠↑ 65=휠↓ (SGR 1006)
      let seq = '';
      for (let i = 0; i < reps; i++) seq += '\x1b[<' + btn + ';' + c.col + ';' + c.row + 'M';
      sendInput(seq);
      return false;
    }
    if (codexInput === 'page') {
      sendCodexPageScroll(n);
      return false;
    }
    if (alt && wheelAwaitsMouse(lastKnownState)) return false;   // 상태를 되찾는 중(#6739) — 재질의는 휠 리스너(wheelResyncAction)가 한다
    if (alt) return true;                            // 마우스모드 아닌 alt 앱(옛 pager 등) → xterm 기본
    if (n) term.scrollLines(n);
    return false;
  });
}

// 터치 스크롤(모바일, #585) — xterm.js 는 터치 스와이프를 자체 처리하지 않아 모바일에서 스크롤 무동작.
//  스와이프 이동량을 줄 수로 환산해 휠 핸들러(setupWheel)와 같은 분기를 태운다:
//   - normal buffer(셸 등): 로컬 스크롤백 직접 스크롤(term.scrollLines).
//   - alt-screen + 마우스 추적: SGR 휠 시퀀스로 앱에 전달.
//   - alt-screen + 추적이 꺼진 코덱스: 페이지 이동 키를 전달.
//   - 그 밖의 alt-screen(옛 pager 등): 방향키로 전달(xterm 의 alt 휠 기본과 동일한 관례).
//  손을 놓으면 속도에 따라 관성(플링) 스크롤을 이어간다. 멀티터치(핀치)는 건드리지 않는다.
export function setupTouch() {
  const hostEl = term.element;
  if (!hostEl) return;
  const cellFromXY = (x, y) => {
    try {
      const scr = hostEl.querySelector('.xterm-screen') || hostEl;
      const r = scr.getBoundingClientRect();
      return {
        col: Math.min(term.cols, Math.max(1, Math.floor((x - r.left) / (r.width / term.cols)) + 1)),
        row: Math.min(term.rows, Math.max(1, Math.floor((y - r.top) / (r.height / term.rows)) + 1)),
      };
    } catch (_) { return { col: 1, row: 1 }; }
  };
  // lines>0 = 아래로 스크롤. 한 번에 보내는 시퀀스는 상한을 둬 앱 플러딩을 막는다.
  const emit = (lines, x, y) => {
    const n = Math.trunc(lines);
    if (!n) return 0;
    let alt = false, mouseOn = false;
    try { alt = term.buffer.active.type === 'alternate'; } catch (_) { /* noop */ }
    try { mouseOn = !!(term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none'); } catch (_) { /* noop */ }
    const reps = Math.min(Math.abs(n), 8);
    const codexInput = alt ? codexWheelInput() : null;
    if (alt && (mouseOn || codexInput === 'mouse')) {
      const c = cellFromXY(x, y);
      const btn = n < 0 ? 64 : 65; // 64=휠↑ 65=휠↓ (SGR 1006)
      let seq = '';
      for (let i = 0; i < reps; i++) seq += '\x1b[<' + btn + ';' + c.col + ';' + c.row + 'M';
      sendInput(seq);
    } else if (codexInput === 'page') {
      sendCodexPageScroll(n);
    } else if (alt && wheelAwaitsMouse(lastKnownState)) {
      // 휠과 같다 — 마우스 상태를 되찾을 때까지 방향키로 바꾸지 않는다(#6739). 스와이프는 휠 리스너를 안 지나므로 여기서 묻는다.
      if (Date.now() - lastMouseProbeAt >= WHEEL_RESYNC_GAP_MS && ws && ws.readyState === 1) {
        lastMouseProbeAt = Date.now();
        try { ws.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ }
      }
    } else if (alt) {
      let seq = '';
      for (let i = 0; i < reps; i++) seq += n < 0 ? '\x1b[A' : '\x1b[B';
      sendInput(seq);
    } else {
      term.scrollLines(n);
    }
    return n; // 소비한 줄 수(부호 포함) — 나머지 픽셀은 누적 유지
  };
  let lastY = 0, lastX = 0, accPx = 0, vel = 0, lastT = 0, raf = 0, active = false;
  const stopFling = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } };
  hostEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { active = false; return; }
    stopFling();
    active = true; accPx = 0; vel = 0;
    lastY = e.touches[0].clientY; lastX = e.touches[0].clientX; lastT = e.timeStamp;
  }, { passive: true });
  hostEl.addEventListener('touchmove', (e) => {
    if (!active || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dy = lastY - t.clientY; // 손가락 위로 = 아래로 스크롤(네이티브 스크롤 방향)
    const dt = Math.max(1, e.timeStamp - lastT);
    vel = 0.8 * vel + 0.2 * (dy / dt); // px/ms, 살짝 평활
    lastY = t.clientY; lastX = t.clientX; lastT = e.timeStamp;
    accPx += dy; // 모바일 터치는 손가락 1:1 유지(트랙패드 padGain 과 별개 축)
    const h = cellHeightPx();
    const used = emit(accPx / h, t.clientX, t.clientY);
    accPx -= used * h;
    e.preventDefault(); // 페이지 바운스/스크롤 방지 — 스와이프는 터미널이 소비
  }, { passive: false });
  const endTouch = (e) => {
    if (!active) return;
    active = false;
    // 관성(플링): 속도가 충분하면 감쇠하며 이어서 스크롤.
    if (Math.abs(vel) < 0.15) return;
    const x = lastX, y = lastY;
    let v = Math.max(-4, Math.min(4, vel)), prev = 0, acc = 0;
    const step = (ts) => {
      raf = 0;
      if (!prev) prev = ts;
      const dt = Math.min(64, ts - prev); prev = ts;
      acc += v * dt;
      v *= Math.pow(0.994, dt); // 지수 감쇠
      const h = cellHeightPx();
      const used = emit(acc / h, x, y);
      acc -= used * h;
      if (Math.abs(v) > 0.03) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };
  hostEl.addEventListener('touchend', endTouch, { passive: true });
  hostEl.addEventListener('touchcancel', () => { active = false; }, { passive: true });
}

// ── 모바일 입력 모드(#1719) ──
// 왜 따로 두나: 폰의 한글 IME 는 xterm 의 히든 textarea 와 상극이다(자모 분해·중복 전송 — iOS/Android 모두 실기기 제보).
//  xterm 은 composition 이벤트 순서에 기대는데 모바일 IME 는 그 순서를 지키지 않고, 히든 textarea 는 화면 밖이라
//  꾹 눌러 복사·붙여넣기도 안 된다. 그래서 폰에선 **보이는 입력칸**에서 네이티브 IME 로 글을 완성해 한 번에 보낸다 —
//  키보드가 잘 아는 textarea 라 조합·꾹 누르기·붙여넣기가 전부 OS 그대로 동작한다. 터미널 화면 자체는 읽기 전용이 되고
//  (탭해도 키보드가 안 뜬다), 방향키·Esc·Ctrl+C 같은 키는 키 줄의 버튼이 보낸다. 데스크톱 경로는 손대지 않는다.
//  끄고 싶으면 환경 설정 '모바일 입력 바' 체크 해제(그러면 종전처럼 터미널에 직접 타이핑).
let mdockEl = null, mcompEl = null;
function mobileDockOn() { return IS_MOBILE && prefs().mobileDock !== false; }
// xterm 히든 textarea 를 '키보드가 안 뜨는' 상태로 — readonly 면 iOS·Android 모두 소프트키보드를 띄우지 않는다.
//  포커스·선택·컨텍스트메뉴는 그대로라 xterm 의 나머지 동작(스크롤·선택 복사)은 유지된다.
function setTermTextareaReadonly(on) {
  try {
    const ta = term.textarea; if (!ta) return;
    ta.readOnly = !!on;
    if (on) { ta.setAttribute('inputmode', 'none'); ta.tabIndex = -1; } else { ta.removeAttribute('inputmode'); ta.tabIndex = 0; }
  } catch (_) { /* noop */ }
}
// 방향키 바이트 — 앱이 application cursor 모드면 \x1bO?, 아니면 \x1b[? (xterm 이 모드를 알고 있다).
function arrowSeq(letter) {
  let app = false;
  try { app = !!(term.modes && term.modes.applicationCursorKeysMode); } catch (_) { /* noop */ }
  return (app ? '\x1bO' : '\x1b[') + letter;
}
// ── 폰 입력 줄 (#4229 후속, 원준 2026-09-26 코멘트) ─────────────────────────────────────────────
//  ① 보내기는 **입력 줄의 단추 하나**다. 종전엔 자판의 파란 ↑(enterkeyhint=send)도 보냈는데, 한글 마지막 글자가 조합 중이면
//   첫 누름이 «확정»으로만 쓰여(isComposing) 두 번 눌러야 보내졌다. 끝 글자가 이미 확정이면 한 번에 가서, 같은 손짓이 때마다
//   달랐다(원준: «어떨 땐 바로 입력까지 되고 어떨 땐 … 보내기까지 눌러야 했고»). 이제 자판의 리턴은 **줄바꿈**이다(카카오톡 기본값).
//  ② 쓰던 글은 탭 저장소에 둔다 — 화면 복구·재연결로 이 페이지가 다시 뜨면 글 상자가 비어 «내용이 날아갔다».
//  ③ 선택지 숫자는 **AI 가 번호로 물을 때만** 글쇠 줄 맨 앞에 붙는다(평소엔 자리만 먹는다). 글쇠는 그대로 남는다 —
//   종전엔 번호가 글쇠 줄을 **갈아 끼워** Esc 가 사라졌는데, /permissions 처럼 «❯ 1.» 목록이지만 번호가 안 먹는 화면에선
//   번호도 안 먹고 Esc 도 없어 빠져나올 길이 없었다(상민 2026-10-25, #4990).
//  ④ ⇧Tab 은 «모드» 단추다 — 지금 모드 이름을 화면 아래 상태 줄에서 읽어 단추에 적는다.
let mdockComposing = false;
let msendEl = null, mkeysEl = null, mpicksEl = null, mmodeT = null, mmodeKey: HTMLElement | null = null;
const MDRAFT_KEY = 'lively:mdraft:' + SESSION_ID;
function saveDraft() {
  try { const v = mcompEl ? String(mcompEl.value || '') : ''; if (v) sessionStorage.setItem(MDRAFT_KEY, v); else sessionStorage.removeItem(MDRAFT_KEY); } catch (_) { /* 저장소가 막혀 있으면 보관만 못 한다 */ }
}
function paintSend() { if (msendEl && mcompEl) msendEl.classList.toggle('on', !!String(mcompEl.value || '').trim()); }
//  ⑤ 긴 한 줄 글의 Enter 는 **화면에 그 글이 뜬 뒤에** 보낸다(#4990, 상민 2026-10-25 «어쩔 때는 바로 가고 어쩔 때는 엔터를 눌러야»).
//   글과 Enter 를 연달아 보내면 앱이 둘을 한 번에 읽는다. Claude Code 는 한 번에 읽은 입력이 64자 이상이면 그 안의 CR 을
//   키로 떼지 않고 줄바꿈 글자로 넣고, 다음 Enter 는 그 «보이지 않는 글자»를 지우는 데 쓴다(#4818 — 2.1.310 에서 다시 잼:
//   59자는 한 번에 제출 · 64자부터 입력칸에 남고 Enter 두 번 더). 그래서 글 길이에 따라 «어쩔 때는» 이 갈렸다.
//   글 꼬리가 화면에 **새로** 보이면 앱이 글을 이미 읽은 것이라 뒤따르는 Enter 는 혼자 읽혀 제출이 된다(앱이 1.2초 멈춘 판도 실측 통과).
//   짧은 글은 종전대로 곧바로 Enter — 한 덩어리여도 제출되고, 기다리면 왕복 한 번만큼 늦을 뿐이다.
//   끝내 못 보면(입력을 그리지 않는 화면) ECHO_WAIT_MS 뒤 그냥 보낸다(= 종전 동작). 기다리는 동안 다른 입력이 오면 Enter 를
//   먼저 보낸다(emitInput) — 누른 순서가 «글 · Enter · 그 입력» 그대로다.
//   여러 줄 글은 붙여넣기 표지로 감싸 보내므로 한 덩어리로 읽혀도 첫 Enter 에 제출된다(#4818 실측) — 종전대로 곧바로 Enter.
export const ECHO_WAIT_MIN = 40;   // 이 길이(UTF-16) 이상만 기다린다 — 64자 경계보다 낮게: 앞서 못 읽힌 입력이 같은 덩어리에 섞일 여유
let ECHO_WAIT_MS = 3000;
const ECHO_POLL_MS = 40;
const ECHO_PROBE = 16;             // 화면에서 찾을 글 꼬리(공백 뺀 글자 수)
const PASTED_MARK = '[Pastedtext#';   // 800자 넘게 한 번에 읽히면 Claude Code 가 입력칸을 이 표시로 접는다(공백 뺀 꼴)
const PASTED_MARK_CODEX = '[PastedContent';   // #5332 — codex 는 1000자 넘으면 «[Pasted Content N chars]» (공백 뺀 꼴)
const pastedMarks = (s: string): number => countOf(s, PASTED_MARK) + countOf(s, PASTED_MARK_CODEX);
const squashWs = (s) => String(s || '').replace(/\s+/g, '');
const countOf = (hay, needle) => { let n = 0; if (!needle) return 0; for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++; return n; };
function screenSquashed() { return squashWs(screenTail((term && term.rows) || 24).join('')); }
function fireEnter(why) {
  const p = pendingEnter; if (!p) return;
  pendingEnter = null; clearTimeout(p.timer);
  dlog('mdock', 'enter ' + why);
  sendInput('\r');
}
function enterAfterEcho(text) {
  const probe = squashWs(text).slice(-ECHO_PROBE);
  const s0 = screenSquashed();
  const tail0 = countOf(s0, probe), mark0 = pastedMarks(s0);
  const started = Date.now();
  const p = { timer: null };
  pendingEnter = p;
  const check = () => {
    if (pendingEnter !== p) return;
    const s = screenSquashed();
    if (countOf(s, probe) > tail0 || (TERM_UI.pastePlaceholder && pastedMarks(s) > mark0)) fireEnter('after echo ' + (Date.now() - started) + 'ms');
    else if (Date.now() - started >= ECHO_WAIT_MS) fireEnter('by timeout');
    else p.timer = setTimeout(check, ECHO_POLL_MS);
  };
  p.timer = setTimeout(check, ECHO_POLL_MS);
}
function mobileSend() {
  if (!mcompEl) return;
  const t = String(mcompEl.value || '');
  if (!t.trim()) { try { mcompEl.focus(); } catch (_) { /* noop */ } return; }   // 빈 글은 안 보낸다 — 빈 Enter 는 글쇠 줄의 ⏎
  userTyped = true;
  // 여러 줄은 bracketed paste 로 감싸 앱이 '한 덩어리'로 받게(줄바꿈이 Enter 로 오해되지 않게), 한 줄은 그대로.
  if (/\n/.test(t)) { pasteText(t); sendInput('\r'); }
  else {
    const line = sanitizePasteText(t);
    //  #5332 — codex(붙여넣기 뭉치): 글과 CR 이 한 번에 읽히면 CR 이 제출이 아니라 **줄바꿈**이 된다(실측). 괄호 표지로 감싼 글 뒤의
    //   CR 은 곧바로 제출된다(0.157.1·0.166.0 실측) — 화면 확인을 기다릴 필요도 없다.
    if (TERM_UI.pasteBurst) { sendInput('\x1b[200~' + line + '\x1b[201~'); sendInput('\r'); }
    else {
      sendInput(line);
      if (line.length >= ECHO_WAIT_MIN) enterAfterEcho(line); else sendInput('\r');
    }
  }
  mcompEl.value = ''; mobileGrow(); saveDraft(); paintSend();
  //  조합 중이던 글자가 비운 뒤에 되살아나지 않게 IME 를 끊는다(같은 손짓 안이라 자판은 그대로 남는다).
  if (mdockComposing) { try { mcompEl.blur(); mcompEl.focus(); } catch (_) { /* noop */ } mdockComposing = false; }
  dlog('mdock', 'send len=' + t.length);
}
function mobileGrow() {
  if (!mcompEl) return;
  mcompEl.style.height = 'auto';
  mcompEl.style.height = Math.min(112, Math.max(38, mcompEl.scrollHeight)) + 'px';
}
// 선 아이콘 — 채움 없음, 24 뷰박스(셸 아이콘과 같은 붓).
function mIcon(cls, paths, xform?) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
  for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); if (xform) p.setAttribute('transform', xform); s.append(p); }
  return s;
}
//  첨부 = «+» (원준 2026-09-26: «보통 그리고 그냥 + 버튼 아닌가?») — 메신저들의 그 자리 그 모양. 보내기 ↑ 와 같은 동그라미.
const IC_PLUS = ['M12 6.5v11', 'M6.5 12h11'];
const IC_SEND = ['M12 19V5.5', 'M6.5 11 12 5.5 17.5 11'];
const IC_CARET = ['M7.5 10l4.5 4.5 4.5-4.5'];
// ── 화면 읽기: 선택지가 떴나 · 지금 일하는 방식(모드)은 무엇인가 ──
//  선택지 = 화면 아래쪽에 «❯ 1. …» 처럼 **고르는 표시(❯)가 붙은** 번호 목록이 1부터 이어진다(클로드의 승인 창·질문 창).
//   고르는 표시가 없으면 AI 가 쓴 보통 번호 목록이라 선택지로 치지 않는다.
export function detectChoiceCount(lines) {
  const nums = new Set(); let cursor = false;
  for (const s of lines) {
    const m = /^\s*(?:[│┃|]\s*)?([❯›]\s*)?(\d{1,2})[.)]\s+\S/.exec(String(s || ''));
    if (!m) continue;
    nums.add(Number(m[2])); if (m[1]) cursor = true;
  }
  let n = 0; while (nums.has(n + 1)) n++;
  return cursor && n >= 2 ? Math.min(n, 9) : 0;
}
//  클로드 코드의 권한 모드(Shift+Tab 으로 돈다). 이름은 **무엇을 묻고 무엇을 바로 하는가**로 짓는다 — 종전 «자동» 한 단어는
//   원준이 «무슨 뜻인지 이해 안 감» 이라 했다. 판정은 화면 맨 아래 상태 줄의 글이다(기본 모드는 «? for shortcuts»).
export const MODES = [
  { key: 'default', name: '하나씩 묻기', desc: '파일을 고치거나 명령을 돌리기 전에 하나씩 묻습니다.', re: /\?\s*for shortcuts/i },
  { key: 'acceptEdits', name: '수정 바로 적용', desc: '파일 수정은 묻지 않고 바로 하고, 명령은 묻습니다.', re: /\baccept edits on\b/i },
  { key: 'plan', name: '계획만', desc: '파일을 고치지 않고 계획만 세워 보여 줍니다.', re: /\bplan mode on\b/i },
  { key: 'auto', name: '자동 진행', desc: '위험하지 않은 일은 묻지 않고 알아서 진행합니다.', re: /\bauto mode on\b/i },
  { key: 'bypass', name: '전부 허용', desc: '아무것도 묻지 않습니다. 이 방식을 켜 둔 세션에만 나옵니다.', re: /\bbypass permissions on\b/i },
];
export function detectMode(lines) {
  const tail = lines.slice(-8).map((x) => String(x || ''));
  for (let i = tail.length - 1; i >= 0; i--) for (const m of MODES) if (m.key !== 'default' && m.re.test(tail[i])) return m.key;
  for (let i = tail.length - 1; i >= 0; i--) if (MODES[0].re.test(tail[i])) return 'default';
  return '';
}
const modeName = (k) => { const m = MODES.find((x) => x.key === k); return m ? m.name : ''; };
function screenTail(n) {
  const out = [];
  try { const b = term.buffer.active; const end = b.baseY + term.rows; for (let i = Math.max(0, end - n); i < end; i++) { const ln = b.getLine(i); out.push(ln ? ln.translateToString(true) : ''); } } catch (_) { /* noop */ }
  return out;
}
let scanTimer = null, pickN = -1, mTouchBtn = null;
let questionBar: HTMLElement | null = null;
let questionRows: HTMLElement | null = null;
let paintedQuestion = '';

function currentQuestion(): CodexQuestion | null {
  if (TERM_UI.harness !== 'codex' || !term || sessionEnded || ws?.readyState !== 1 || paneIsShell(lastKnownState)) return null;
  const b = term.buffer.active;
  if (b.viewportY !== b.baseY) return null;
  return codexQuestion(screenTail(term.rows));
}

// 버튼은 질문 문구를 채팅으로 보내지 않는다. 코덱스가 선택창을 연 뒤에만 번호 한 글자를
// 보내야 질문 ID와 답이 연결된다. 추가 Enter는 다음 질문이나 입력 중인 초안을 제출할 수 있다.
function paintQuestion(q: CodexQuestion | null) {
  if (!questionBar) return;
  const key = q ? JSON.stringify([term.rows, q]) : '';
  if (key === paintedQuestion) return;
  paintedQuestion = key;
  questionRows?.remove();
  questionRows = null;
  questionBar.replaceChildren();
  questionBar.hidden = !q;
  if (!q) return;
  const button = (label: string, seq: string, cls = '') => el('button', {
    type: 'button', class: cls, text: label,
    onclick: (e: MouseEvent) => {
      // 150ms 전 그린 번호가 이미 사라졌거나 다른 질문으로 넘어갔으면 누르지 않는다.
      if (e.detail > 1 || key !== paintedQuestion || key !== JSON.stringify([term.rows, currentQuestion()])) return;
      userTyped = true;
      sendInput(seq);
      if (!IS_MOBILE) term.focus();
    },
  });
  if (q.kind === 'pending') {
    questionBar.append(el('strong', { text: '코덱스 질문 ' + q.count + '개' }), button(IS_MOBILE ? '답변하기' : '답변하기 ⇧←', QUESTION_LEFT, 'primary'));
    return;
  }
  const screen = term.element?.querySelector('.xterm-screen');
  if (screen && q.choices.length) {
    // 화면 자체의 행에 클릭 영역을 맞춘다. 글꼴과 확대 비율이 달라도 xterm과 같은 높이가 된다.
    questionRows = el('div', { class: 'codex-question-rows', role: 'group', 'aria-label': '답변 선택' });
    for (const choice of q.choices) {
      const b = button('', String(choice.number));
      b.setAttribute('aria-label', choice.number + '. ' + choice.label);
      b.style.top = choice.row * 100 / term.rows + '%';
      b.style.height = choice.height * 100 / term.rows + '%';
      questionRows.append(b);
    }
    // xterm의 마우스 보고와 버튼 입력이 동시에 나가지 않게 한다.
    questionRows.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    questionRows.addEventListener('mouseup', e => e.stopPropagation());
    screen.append(questionRows);
  }
  const hint = IS_MOBILE ? (q.choices.length ? '답을 누르세요.' : '답을 입력해 보내세요.')
    : q.choices.length ? '답을 누르거나 ↑ ↓로 고른 뒤 Enter를 누르세요.' : '답을 입력한 뒤 Enter를 누르세요.';
  questionBar.append(el('span', { text: hint }),
    button((q.previous ? '이전 질문' : '입력창으로') + (IS_MOBILE ? '' : ' (⇧와 오른쪽 방향키)'), QUESTION_RIGHT));
  if (q.next) questionBar.append(button(IS_MOBILE ? '다음 질문' : '다음 질문 ⇧←', QUESTION_LEFT));
}

export function setupQuestionBar(pane: HTMLElement) {
  questionBar = el('div', { class: 'codex-question-bar', hidden: '', 'aria-live': 'polite' });
  pane.append(questionBar);
  // 폰의 글 상자가 없는 데스크톱에서도 읽는다. 다른 하네스는 화면을 훑지 않는다.
  const scan = () => { if (TERM_UI.harness === 'codex') scheduleScan(); };
  term.onWriteParsed(scan);
  term.onScroll(scan);
  term.onResize(scan);
  scan();
}

function scanScreen() {
  scanTimer = null;
  const question = currentQuestion();
  paintQuestion(question);
  if (!mdockEl || mdockEl.hidden) { if (foldRows) setFold(0); return; }   // 글 상자를 껐으면 입력칸도 다시 보인다(#5820)
  const tail = screenTail(18);
  const n = question ? 0 : detectChoiceCount(tail);
  if (n !== pickN && mpicksEl && mkeysEl && mTouchBtn) {
    pickN = n;
    const btns = [];
    for (let i = 1; i <= n; i++) {
      const b = mTouchBtn(String(i), i + '번 고르기', () => { userTyped = true; sendInput(TERM_UI.choiceNeedsEnter ? i + '\r' : String(i)); });
      b.classList.add('mpick'); btns.push(b);
    }
    mpicksEl.replaceChildren(...btns);
    mpicksEl.hidden = n === 0;
    mpicksEl.setAttribute('style', '--n:' + (n || 1));
    mkeysEl.classList.toggle('picking', n > 0); mkeysEl.classList.toggle('many', n > 5);
    //  줄을 옆으로 밀어 둔 채였으면 번호가 화면 밖 맨 앞에 붙는다 — 번호가 새로 서면 줄을 처음으로 되돌린다.
    if (n > 0) mkeysEl.scrollLeft = 0;
  }
  if (mmodeT && TERM_UI.permModes) { const nm = modeName(detectMode(screenTail(8))) || '고르기'; if (mmodeT.textContent !== nm) mmodeT.textContent = nm; }
  foldScan();
}
// ── 입력칸 접기(#5820) — 판정과 켜고 끄기 ─────────────────────────────────────────────────────
//  접는다: 화면 맨 아래에 빈 Claude Code 입력칸이 있고(input-fold.ts findInputBox) · 고를 번호가 없고 · 맨 아래를 보고 있을 때.
//  편다: 그 칸이 사라졌거나(권한 묻기 · 선택지가 그 자리를 쓴다) · 칸에 글이 들어갔을 때. 판은 크기를 바꾸므로 바꾼 뒤 0.7초는
//   다시 판정하지 않는다(앱이 새 크기로 다시 그리는 동안의 중간 화면을 보고 접었다 폈다 출렁이지 않게).
function foldScan(): void {
  if (!term) return;
  const b = term.buffer.active;
  const atBottom = b.viewportY === b.baseY;
  const lines = screenTail(term.rows);
  //  비치는 카드(glassOn)는 바탕이 비어 다시 그린 상태 줄 밑으로 가로줄이 비친다 — 접지 않는다(카드는 넓은 화면의 사이드바라 접을 까닭도 없다).
  const box = pickN > 0 || glassOn ? null : findInputBox(lines);
  if (Date.now() < foldLockUntil) { scheduleScanLater(); paintFoldStatus(box, atBottom); return; }
  const want = box ? box.bottom - box.top + 1 : 0;
  if (box && want !== foldRows) { setFold(want); return; }
  if (!box && foldRows) { setFold(0); return; }
  paintFoldStatus(box, atBottom);
}
/** 시험 전용(#5820) — 글 상자(#mdock) 없이 판정 한 번 · 지금 접힌 줄 수 · 잠금 풀기. 브라우저 실행 경로는 scanScreen 이 부른다. */
export function __foldForTest(): { scan: () => void; rows: () => number; unlock: () => void } {
  return { scan: foldScan, rows: () => foldRows, unlock: () => { foldLockUntil = 0; } };
}
let foldLaterTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleScanLater(): void {
  if (foldLaterTimer) return;
  foldLaterTimer = setTimeout(() => { foldLaterTimer = null; scheduleScan(); }, Math.max(60, foldLockUntil - Date.now() + 20));
}
function setFold(n: number): void {
  if (n === foldRows) return;
  foldRows = n;
  foldLockUntil = Date.now() + 700;
  const host = document.getElementById('term-host');
  if (host) host.classList.toggle('term-fold', n > 0);   // 넘치는 줄(밀려난 입력칸 · 상태 줄)을 칸 밖에서 자른다 — terminal.html
  dlog('fold', String(n));
  if (!n) paintFoldStatus(null, false);
  applyFit();
  scheduleScanLater();
}
/** 상태 줄을 맨 아래에 다시 그린다 — 접힌 동안 · 맨 아래를 보고 있을 때만. 칸마다 글자 폭(cellW)에 맞춰 줄을 맞춘다. */
function paintFoldStatus(box: { bottom: number; below: number } | null, atBottom: boolean): void {
  const host = document.getElementById('term-host');
  const show = !!(host && box && foldRows && atBottom && box.below > 0);
  if (!show) { if (foldStatusEl) foldStatusEl.hidden = true; return; }
  const scr = term.element && term.element.querySelector('.xterm-screen') as HTMLElement | null;
  if (!scr || !term.rows || !term.cols) return;
  const sr = scr.getBoundingClientRect(), hr = host!.getBoundingClientRect();
  const cellH = sr.height / term.rows, cellW = sr.width / term.cols;
  if (!(cellH > 0 && cellW > 0)) return;
  if (!foldStatusEl) { foldStatusEl = el('div', { class: 'term-fold-status', 'aria-hidden': 'true' }); host!.append(foldStatusEl); }
  const visible = term.rows - foldRows;                    // 칸 안에 보이는 줄 수
  const S = Math.min(box!.below, visible);
  const theme: any = term.options.theme || {};
  const buf = term.buffer.active;
  const first = buf.baseY + term.rows - S;                // 버퍼 절대 줄 — 상태 줄의 첫 줄
  const rows: HTMLElement[] = [];
  for (let y = 0; y < S; y++) {
    const line = buf.getLine(first + y);
    const spans: HTMLElement[] = [];
    if (line) {
      let run = '', runW = 0, runKey = '', runStyle = '';
      const flush = (): void => { if (runW) spans.push(el('span', { style: runStyle + 'width:' + (runW * cellW) + 'px', text: run })); run = ''; runW = 0; };
      for (let x = 0; x < term.cols; x++) {
        const c = line.getCell(x);
        if (!c) break;
        const w = c.getWidth();
        if (w === 0) continue;   // 넓은 글자의 뒤 칸
        let fg: string | null = null;
        if (c.isFgRGB()) fg = '#' + c.getFgColor().toString(16).padStart(6, '0');
        else if (c.isFgPalette()) fg = paletteColor(c.getFgColor(), theme);
        const style = (fg ? 'color:' + fg + ';' : '') + (c.isBold() ? 'font-weight:700;' : '') + (c.isDim() ? 'opacity:.6;' : '') + (c.isItalic() ? 'font-style:italic;' : '');
        if (style !== runKey) { flush(); runKey = style; runStyle = style; }
        run += c.getChars() || ' '; runW += w;
      }
      flush();
    }
    rows.push(el('div', { class: 'term-fold-row', style: 'height:' + cellH + 'px;line-height:' + cellH + 'px' }, ...spans));
  }
  foldStatusEl.replaceChildren(...rows);
  foldStatusEl.style.cssText = 'left:' + (sr.left - hr.left) + 'px;top:' + (sr.top - hr.top + (visible - S) * cellH) + 'px;width:' + sr.width + 'px;'
    + 'font-family:' + JSON.stringify(String(term.options.fontFamily || 'monospace')).slice(1, -1) + ';font-size:' + term.options.fontSize + 'px;'
    + 'color:' + (theme.foreground || 'inherit') + ';background:' + (theme.background || 'var(--term-bg)');
  foldStatusEl.hidden = false;
}
function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(scanScreen, 150); }
//  모드 고르기 — 목록에서 고르면 그 방식이 될 때까지 Shift+Tab 을 보내며 **매번 화면으로 확인**한다.
//   ⚠ 확인 없이 여러 번 보내지 않는다: 지금 방식을 못 읽거나, 한 번 눌렀는데 바뀐 게 안 보이거나, 한 바퀴를 다 돌아도
//   못 찾으면 거기서 멈춘다(모르는 채로 계속 누르면 엉뚱한 방식에서 멈춘다).
//   ⚠ 한 번에 하나만 돈다 — 바꾸는 동안(최대 6 × 450ms) 또 고르면 두 줄의 Shift+Tab 이 섞여 엉뚱한 방식에서 멈춘다. 그땐 누르지 않고 'busy'.
let modeSwitching = false;
const MODE_BUSY_MSG = '앞서 고른 방식으로 바꾸는 중입니다. 끝난 뒤 다시 골라 주세요.';
export async function switchModeTo(target, deps?) {
  if (modeSwitching) return 'busy';
  modeSwitching = true;
  try {
    const read = (deps && deps.read) || (() => detectMode(screenTail(8)));
    const press = (deps && deps.press) || (() => { userTyped = true; sendInput('\x1b[Z'); });
    const wait = (deps && deps.wait) || ((ms) => new Promise((r) => setTimeout(r, ms)));
    let cur = read();
    if (!cur) return 'unknown';
    const seen = new Set([cur]);
    for (let i = 0; i < 6; i++) {
      if (cur === target) return 'ok';
      press();
      await wait(450);
      const nx = read();
      if (!nx || nx === cur) return 'stuck';
      if (seen.has(nx)) return 'absent';
      seen.add(nx); cur = nx;
    }
    return cur === target ? 'ok' : 'absent';
  } finally { modeSwitching = false; }
}
function openModeSheet() {
  if (!TERM_UI.permModes) { toast(TERM_UI.label + '에는 고를 수 있는 작업 방식이 없습니다.', true); return; }   // #5332 — 단추가 감춰지기 전 눌린 경우
  if (modeSwitching) { toast(MODE_BUSY_MSG); return; }
  const cur = detectMode(screenTail(8));
  const pick = async (k) => {
    close();
    const r = await switchModeTo(k);
    if (r === 'ok') toast(`작업 방식을 [${modeName(k)}](으)로 바꿨습니다.`);
    else if (r === 'busy') toast(MODE_BUSY_MSG);
    else if (r === 'unknown') toast('지금 작업 방식을 읽지 못했습니다. 화면 맨 아래에 상태 줄이 보일 때 다시 시도하세요.', true);
    else if (r === 'stuck') toast('바뀐 것을 확인하지 못해 멈췄습니다. 화면 맨 아래 상태 줄을 확인해 주세요.', true);
    else toast('이 세션에서는 [' + modeName(k) + '] 방식을 쓸 수 없습니다.', true);
  };
  const rows = MODES.map((m) => el('button', { class: 'mmode' + (m.key === cur ? ' on' : ''), type: 'button', onclick: () => { if (m.key !== cur) pick(m.key); else close(); } },
    el('span', { class: 'mmode-t' }, el('b', { text: m.name }), el('span', { class: 'd', text: m.desc })),
    m.key === cur ? el('span', { class: 'mmode-now', text: '지금' }) : null));
  const close = mSheet('일하는 방식', [
    el('p', { class: 'mset-lead', text: TERM_UI.label + '가 일할 때 무엇을 묻고 무엇을 바로 할지 고릅니다.' }),
    el('div', { class: 'mset-group' }, ...rows),
    el('p', { class: 'mset-note', text: '고르면 이 세션의 일하는 방식이 바뀝니다.' }),
  ]);
}
// 화면 글자를 '고를 수 있는 글'로 — 폰에선 xterm 캔버스 위 꾹 누르기가 안 먹으니, 최근 화면·스크롤백을 일반 텍스트로
//  펼쳐 OS 선택(꾹 누르기)과 '전체 복사'를 준다.
function openCopySheet() {
  const lines = [];
  try {
    const b = term.buffer.active;
    const from = Math.max(0, b.length - 400);
    for (let i = from; i < b.length; i++) { const ln = b.getLine(i); lines.push(ln ? ln.translateToString(true) : ''); }
  } catch (_) { /* noop */ }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const text = lines.join('\n');
  const pre = el('pre', { class: 'copy-sheet-pre', text: text || '(화면에 글자가 없습니다)' });
  const back = el('div', { class: 'pop-back', onclick: (e) => { if (e.target === back) back.remove(); } },
    el('div', { class: 'pop copy-sheet' },
      el('div', { class: 'copy-sheet-head' }, el('h3', { text: '화면 글자 · 최근 ' + lines.length + '줄' }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'tbtn', text: '전체 복사', onclick: () => { copyText(text, false, true); } }),
        el('button', { class: 'tbtn', text: '닫기', onclick: () => back.remove() })),
      el('div', { class: 'copy-sheet-hint', text: '꾹 눌러 필요한 부분만 고르거나, 전체 복사를 누르세요.' }),
      pre));
  document.body.append(back);
  try { pre.scrollTop = pre.scrollHeight; } catch (_) { /* noop */ }
}
export function setupMobileDock(mainEl) {
  if (!IS_MOBILE) return;
  document.body.classList.add('mobile');
  // 터치 단추 공통 — **떼는 순간**에 돌고, 손가락이 움직였으면(줄을 민 것) 누른 게 아니다.
  //  ⚠ 종전엔 Esc·⏎·↑·↓·⇧Tab·Tab·←·→·^C 가 **닿는 순간**(touchstart) 보냈다 — 글쇠 줄을 밀어 보려고 손가락을 대기만 해도
  //   그 키가 들어갔다(2026-09-26 실측: 줄을 밀다 ⇧Tab 이 들어가 세션 모드가 바뀌었다). 숫자만 #4160 에서 떼는 순간으로 바꿨었다.
  //  touchend 에서 preventDefault 하면 뒤따르는 마우스·클릭이 안 생겨 **입력칸 포커스를 뺏지 않는다**(자판이 안 내려간다).
  const tbtn = (label, title, act) => {
    const b = el('button', { class: 'mkey', type: 'button', title: title || label, text: label });
    let sx = 0, sy = 0;
    b.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t ? t.clientX : 0; sy = t ? t.clientY : 0; }, { passive: true });
    b.addEventListener('touchend', (e) => {
      const t = e.changedTouches[0]; if (t && Math.hypot(t.clientX - sx, t.clientY - sy) > 10) return;   // 민 것 — 브라우저 스크롤에 맡긴다
      e.preventDefault(); act();
    }, { passive: false });
    b.addEventListener('click', (e) => { if (e.detail === 0) act(); });
    return b;
  };
  mTouchBtn = tbtn;
  const key = (label, seq, title?) => tbtn(label, title, () => { userTyped = true; sendInput(typeof seq === 'function' ? seq() : seq); });
  //  모드 단추 — 누를 때마다 다음 모드(⇧Tab). 이름은 화면 아래 상태 줄에서 읽어 적는다(scanScreen).
  //  모드 단추 — 누르면 «일하는 방식» 목록이 뜬다(바로 Shift+Tab 을 보내지 않는다). 단추에는 지금 방식 이름이 보인다(scanScreen).
  //   종전 도는 화살표는 «새로고침 같다»(원준) — 고르는 칸임을 말하는 아래 꺾쇠로 바꿨다.
  const modeKey = tbtn('', '일하는 방식 고르기', openModeSheet);
  mmodeT = el('b', { class: 'mkey-t', text: '고르기' });
  modeKey.replaceChildren(mIcon('mkey-arrow', ['M4 7h16M4 17h16M9 4v6M15 14v6']), mmodeT); mmodeT.classList.add('mkey-sr'); modeKey.setAttribute('aria-label', '일하는 방식 고르기'); modeKey.classList.add('mkey-mode');
  mmodeKey = modeKey; paintTermUiDeps();   // #5332 — 권한 모드가 없는 하네스(codex)면 감춘다
  //  Tab 은 뺐다 — 글은 아래 글 상자에서 쓰므로 터미널 자동 완성(Tab)이 닿을 자리가 없다(원준 «왜 필요해?»).
  //  ^C(Ctrl+C)도 뺐다(원준 2026-09-26 «그냥 필요 없을 듯, 빼 버리자») — AI 를 멈추는 건 Esc 이고, 클로드 코드는 Ctrl+C 를 두 번 받으면 꺼진다.
  mpicksEl = el('div', { class: 'mpicks', hidden: '', role: 'group', 'aria-label': '번호로 고르기' });
  const arrowKey = (letter: string, title: string, path: string): HTMLElement => {
    const button = key('', () => arrowSeq(letter), title);
    button.setAttribute('aria-label', title);
    button.append(mIcon('mkey-arrow', [path]));
    return button;
  };
  const iconKey = (label: string, paths: string[], act: () => void): HTMLElement => {
    const button = tbtn('', label, act);
    button.setAttribute('aria-label', label); button.append(mIcon('mkey-arrow', paths));
    return button;
  };
  mkeysEl = el('div', { class: 'mkeys' }, mpicksEl,
    key('Esc', '\x1b', 'AI 작업 멈추기'), key('Enter', '\r', 'Enter 보내기'),
    arrowKey('D', '왼쪽', 'M19 12H5M11 6l-6 6 6 6'),
    arrowKey('A', '위쪽', 'M12 19V5M6 11l6-6 6 6'),
    arrowKey('B', '아래쪽', 'M12 5v14M6 13l6 6 6-6'),
    arrowKey('C', '오른쪽', 'M5 12h14M13 6l6 6-6 6'),
    modeKey,
    iconKey('화면 글자 고르기·복사', ['M9 8h11v12H9zM5 16H3V3h12v2'], openCopySheet),
    iconKey('붙여넣기', ['M9 4H5v17h14V4h-4M9 2h6v5H9z'], mobilePasteIn));
  for (const b of [...mkeysEl.children].slice(-3)) b.classList.add('idle');   // 번호를 고르는 동안 접는 셋(terminal.html .mkeys.picking)
  mcompEl = el('textarea', { class: 'mcomp', rows: '1', placeholder: '여기에 쓰고 보내기',
    autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'enter', 'aria-label': '터미널에 보낼 글' });
  msendEl = tbtn('', '보내기', mobileSend);
  msendEl.className = 'msend'; msendEl.setAttribute('aria-label', '보내기');
  msendEl.append(mIcon('msend-ic', IC_SEND));
  mcompEl.addEventListener('input', () => { mobileGrow(); saveDraft(); paintSend(); });
  mcompEl.addEventListener('compositionstart', () => { mdockComposing = true; });
  mcompEl.addEventListener('compositionend', () => { mdockComposing = false; });
  //  자판의 리턴은 줄바꿈(브라우저 기본). 하드웨어 자판은 ⌘/Ctrl+Enter 로 보낸다.
  mcompEl.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); mobileSend(); }
  });
  // 입력칸 포커스 때 iOS 가 페이지를 스크롤해 화면을 밀어 올린다 — 되돌린다(뷰포트 맞춤이 높이를 이미 키보드 위로 잡는다).
  mcompEl.addEventListener('focus', () => { setTimeout(() => { try { window.scrollTo(0, 0); } catch (_) { /* noop */ } }, 50); });
  //  글 상자에 쓰는 중인지 세션 화면(부모)에 알린다 — 쓰는 동안 아래 탭 바를 걷는다(원준 2026-09-26). 자판 높이로 짐작하는
  //   방법(visualViewport)은 머리줄을 아래에 둔 3안에서 켜지지 않았다(실측) — 글 상자의 포커스가 확실한 사실이다.
  const tellShell = (on) => { try { if (window.parent !== window) window.parent.postMessage({ type: 'lively-term-composer', focus: !!on }, location.origin); } catch (_) { /* 부모가 없다 */ } };
  mcompEl.addEventListener('focus', () => tellShell(true));
  mcompEl.addEventListener('blur', () => tellShell(false));
  // ★ #4229 — 사진·파일 첨부. 폰엔 끌어놓기도 ⌘V 도 없어 이 단추가 유일한 길이다. <input type=file> 은 iOS 에서
  //  «사진 보관함·사진 찍기·파일 선택» 시트를 연다. 파일 선택기는 «사용자 제스처 안» 에서만 열리므로 click 을 그대로 쓴다.
  const fileIn: any = el('input', { type: 'file', multiple: '', hidden: '', tabindex: '-1', 'aria-hidden': 'true' });
  fileIn.addEventListener('change', () => { const fs = [...(fileIn.files || [])]; fileIn.value = ''; if (fs.length) attachFilesToAgent(fs); });
  //  첨부 단추 = 동그라미 속 «+»(메신저들의 그 자리) — 클립 이모지는 폰마다 그림이 달라 어설펐다(원준 «밤티»).
  const attachBtn = el('button', { class: 'mattach', type: 'button', title: '사진·파일 첨부', 'aria-label': '사진·파일 첨부',
    onclick: () => { fileIn.value = ''; fileIn.click(); } }, mIcon('mattach-ic', IC_PLUS));
  // 사진 앱에서 «복사»한 이미지를 글 상자에 붙여넣으면(iOS) 파일로 온다 — 같은 길로 올린다. 글 붙여넣기는 그대로 둔다.
  mcompEl.addEventListener('paste', (e) => {
    const dt = e.clipboardData; if (!dt) return;
    const fs = [...(dt.items || [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
    if (!fs.length) return;
    e.preventDefault(); attachFilesToAgent(fs);
  });
  //  쓰던 글 되살리기(②).
  try { const d = sessionStorage.getItem(MDRAFT_KEY); if (d) { mcompEl.value = d; } } catch (_) { /* noop */ }
  mdockEl = el('div', { id: 'mdock' }, mkeysEl, el('div', { class: 'mrow' }, attachBtn, fileIn, mcompEl, msendEl));
  mainEl.append(mdockEl);
  mobileGrow(); paintSend();
  try { term.onRender(scheduleScan); } catch (_) { /* noop */ }
  try { if (term.onWriteParsed) term.onWriteParsed(scheduleScan); } catch (_) { /* noop */ }
  try { term.onScroll(scheduleScan); } catch (_) { /* noop */ }   // #5820 위로 굴리면 다시 그린 상태 줄을 걷는다(그 자리엔 지난 대화가 보인다)
  applyMobileDock();
}
function mobilePasteIn() {
  if (!(navigator.clipboard && navigator.clipboard.readText)) { toast('브라우저가 붙여넣기를 막았습니다. 입력칸을 길게 눌러 붙여넣으세요.', true); return; }
  navigator.clipboard.readText().then((t) => {
    if (!mcompEl) return;
    const v = mcompEl.value; const st = mcompEl.selectionStart ?? v.length;
    mcompEl.value = v.slice(0, st) + t + v.slice(mcompEl.selectionEnd ?? v.length);
    mobileGrow(); mcompEl.focus();
  }).catch(() => toast('클립보드를 읽지 못했습니다. 입력칸을 길게 눌러 붙여넣으세요.', true));
}
// 입력 바의 글 상자에 글을 캐럿 자리에 끼워 넣는다(#4229 — 첨부 경로). 바가 없거나 꺼져 있으면 false(호출자가 PTY 로 보낸다).
function insertIntoComposer(text) {
  if (!mcompEl || !mobileDockOn()) return false;
  const v = String(mcompEl.value || '');
  const st = typeof mcompEl.selectionStart === 'number' ? mcompEl.selectionStart : v.length;
  const en = typeof mcompEl.selectionEnd === 'number' ? Math.max(st, mcompEl.selectionEnd) : st;
  mcompEl.value = v.slice(0, st) + text + v.slice(en);
  try { mcompEl.selectionStart = mcompEl.selectionEnd = st + text.length; } catch (_) { /* noop */ }
  mobileGrow();
  //  값을 직접 넣으면 input 이벤트가 안 난다 — 쓰던 글 보관·보내기 단추 켜짐을 여기서 맞춘다(안 하면 첨부 직후 화면이 다시 뜰 때 경로가 사라진다).
  saveDraft(); paintSend();
  try { mcompEl.focus(); } catch (_) { /* noop */ }
  return true;
}
// 입력 바의 글 상자에서 우리가 넣은 글을 찾아 지운다(#6694 — 못 올린 파일의 경로). 못 찾으면(이미 보냈다 · 사람이 고쳤다 · 바가 없다) false.
function removeFromComposer(text) {
  if (!mcompEl || !mobileDockOn()) return false;
  const v = String(mcompEl.value || '');
  const at = v.indexOf(text);
  if (at < 0) return false;
  const st = typeof mcompEl.selectionStart === 'number' ? mcompEl.selectionStart : v.length;
  mcompEl.value = v.slice(0, at) + v.slice(at + text.length);
  const caret = st <= at ? st : Math.max(at, st - text.length);
  try { mcompEl.selectionStart = mcompEl.selectionEnd = caret; } catch (_) { /* noop */ }
  mobileGrow(); saveDraft(); paintSend();
  return true;
}
// 폰에서 고른 사진·파일을 올린다(#4229). 끌어놓기와 같은 함수를 타므로 올라가는 자리(uploads/)·
//  이름 규칙·경로 삽입·진행 칸(#5361)이 데스크톱과 같다. 경로를 고른 순서로 글 상자에 모두 넣은 뒤 하나씩 올린다(#6694).
//  아주 큰 파일(폰이면 대개 동영상)은 한 번 묻는다 — 셀룰러로 몇 분이 걸리고 AI 가 읽지도 못한다.
//  같은 파일 판정은 사람이 고른 원본(f)으로 한다 — HEIC 를 JPEG 로 바꾼 파일은 고를 때마다 새 파일이다.
const ATTACH_ASK_BYTES = 50 * 1024 * 1024;
export async function attachFilesToAgent(files) {
  const jobs: Array<[UpJob, any]> = [];
  for (const f of [...(files || [])]) {
    if (!f) continue;
    if (f.size > ATTACH_ASK_BYTES && typeof confirm === 'function'
      && !confirm((f.name || '파일') + ' 은 ' + Math.round(f.size / 1048576) + 'MB 입니다. 올릴까요? (AI는 사진·문서만 읽습니다)')) continue;
    const file = await prepareAttachment(f);
    const job = queueUpload(file, 'uploads', dropName(file), f);
    if (!job) continue;
    jobs.push([job, file]);
    await placePath(job, isClipboardName(file.name));
  }
  for (const [job, file] of jobs) await runDrop(job, file);
}
// iOS 사진 보관함은 보통 JPEG 로 바꿔 주지만, 파일 앱에서 고르면 HEIC 가 그대로 온다 — AI 는 HEIC 를 못 읽는다.
//  브라우저가 HEIC 를 그릴 수 있으면(사파리) 캔버스로 JPEG 로 바꾸고, 못 그리면 그대로 올리고 알린다(막지는 않는다).
const HEIC_RE = /\.hei[cf]$/i;
async function prepareAttachment(file) {
  const heic = HEIC_RE.test(file.name || '') || /^image\/hei[cf]$/i.test(file.type || '');
  if (!heic) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as any);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    try { bmp.close(); } catch (_) { /* noop */ }   // 디코드된 비트맵은 그리고 나면 필요 없다 — GC 를 기다리지 않는다(리뷰)
    const blob: any = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.9));
    return new File([blob], (file.name || 'photo').replace(HEIC_RE, '') + '.jpg', { type: 'image/jpeg' });
  } catch (_) {
    toast('HEIC 사진을 그대로 올립니다. AI가 읽지 못하면 사진 앱에서 JPEG로 저장해 다시 올려 주세요', true);
    return file;
  }
}
function applyMobileDock() {
  const on = mobileDockOn();
  if (mdockEl) mdockEl.hidden = !on;
  setTermTextareaReadonly(on);
  doResize();
}
// 소프트 키보드가 뜨면 보이는 영역(visualViewport)만 줄어들고 100vh 는 그대로라 터미널 아랫부분이 키보드 뒤로 숨는다.
//  보이는 높이에 맞춰 셸을 잡고 다시 fit — 입력칸이 키보드 바로 위에 온다. offsetTop 은 iOS 가 페이지를 밀어 올린 만큼.
function setupViewportFit() {
  const vv = window.visualViewport;
  if (!vv || !IS_MOBILE) return;
  const ws = document.getElementById('ws');
  const apply = () => {
    if (!ws) return;
    ws.style.height = Math.round(vv.height) + 'px';
    ws.style.transform = vv.offsetTop ? 'translateY(' + Math.round(vv.offsetTop) + 'px)' : '';
    doResize();
  };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  apply();
}

function setActive(id) {
  activeId = id;
  for (const t of tabs) t.pane.classList.toggle('active', t.id === id);
  for (const b of tabbarEl.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.id === id);
  if (id === 'term') setTimeout(doResize, 0);
}
function renderTabbar() {
  tabbarEl.style.display = tabs.length <= 1 ? 'none' : 'flex'; // 단일 탭이면 탭바 숨김
  tabbarEl.replaceChildren();
  for (const t of tabs) {
    const btn = el('button', { class: 'tab' + (t.id === activeId ? ' active' : ''), 'data-id': t.id, onclick: () => setActive(t.id) }, t.label);
    if (t.closable) btn.append(el('span', { class: 'x', glyph: '×', onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }));
    tabbarEl.append(btn);
  }
}
function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id); if (i < 0) return;
  tabs[i].pane.remove(); tabs.splice(i, 1);
  if (activeId === id) activeId = 'term';
  renderTabbar(); setActive(activeId);
}
function addPane(id, label, closable, node) {
  const existing = tabs.find((t) => t.id === id);
  if (existing) { existing.pane.replaceChildren(node); renderTabbar(); setActive(id); return; }
  const pane = el('div', { class: 'pane' }, node);
  panesEl.append(pane);
  tabs.push({ id, label, pane, closable });
  renderTabbar(); setActive(id);
}

// ── 파일 익스플로러 ──
function fileIcon(name, type) {
  if (type === 'dir') return '📁';
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(name)) return '🖼';
  if (/\.md$/i.test(name)) return '📝';
  return '📄';
}
// ── 공유 링크(#1436) ─────────────────────────────────────────────────────────
//  세션 작업폴더가 공유/개인 루트의 어디인지는 서버가 /ls 응답에 실어 준다(shareRoot·sharePath —
//  src/terminal/terminal-files.ts). 그 좌표로 세션과 **무관한** 주소를 만든다: 세션 id 를 주소에 넣으면
//  세션을 종료한 순간 이미 뿌린 링크가 죽기 때문이다(자세한 근거는 web/lib/sharelink.ts 헤더).
//  ⚠ 이 페이지는 standalone 번들이라 web/lib 를 import 할 수 없다(rootDir 이 web/standalone) → 같은 주소
//   형식을 여기서 한 번 더 만든다. **형식을 바꿀 땐 두 곳을 함께** 고쳐야 한다(lib/sharelink.ts fileLinkHash).
let shareRoot: string | null = null;   // 'shared' | 'personal' | null(좌표 없음 = 원격 노드 등 → 버튼 안 그림)
let sharePath = '';                    // 현재 보고 있는 폴더의 루트기준 경로
function shareUrlFor(rel) {
  // 이 페이지는 /ui/terminal.html 이므로 파일명을 떼어 앱 루트(/ui/)를 얻는다(프리뷰 서브패스도 그대로 유지된다).
  const appBase = location.origin + location.pathname.replace(/[^/]*$/, '');
  return appBase + '#/f?root=' + encodeURIComponent(shareRoot || '') + '&path=' + encodeURIComponent(rel || '');
}
async function copyShareLink(rel, isDir) {
  const url = shareUrlFor(rel);
  const who = shareRoot === 'personal' ? '개인 폴더라 이 링크는 나만 열 수 있습니다' : '볼 권한이 있는 팀원이 열 수 있습니다';
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(url);
    toast((isDir ? '폴더' : '파일') + ' 링크를 복사했습니다. ' + who);
  } catch (_) {
    // 자동 복사가 막혔으면(비보안 컨텍스트 등) 주소를 보여준다 — 아무 일도 안 일어나면 고장으로 읽힌다.
    window.prompt('아래 주소를 복사해 보내세요', url);
  }
}

async function loadDir(p) {
  curDir = p || '';
  const list = document.getElementById('exp-list');
  document.getElementById('exp-path').textContent = '/' + curDir;
  list.replaceChildren(el('div', { class: 'exp-item', text: '불러오는 중…' }));
  let data;
  try { data = await api(sUrl('/ls?path=' + encodeURIComponent(curDir))); }
  catch (e) { list.replaceChildren(el('div', { class: 'exp-item', text: '오류: ' + e.message })); return; }
  shareRoot = data.shareRoot || null;
  sharePath = data.sharePath || '';
  list.replaceChildren();
  if (data.parent !== null && curDir) list.append(el('div', { class: 'exp-item', onclick: () => loadDir(data.parent), title: '상위' }, el('span', { class: 'ic', text: '↩' }), '..'));
  for (const it of (data.items || [])) {
    const childPath = (curDir ? curDir + '/' : '') + it.name;
    const isDir = it.type === 'dir';
    const shareRel = shareRoot ? (sharePath ? sharePath + '/' + it.name : it.name) : null;
    const row = el('div', { class: 'exp-item', onclick: () => (isDir ? loadDir(childPath) : openPreview(childPath, it.name, shareRel)) },
      el('span', { class: 'ic', text: fileIcon(it.name, it.type) }), it.name,
      // .sz 는 폴더에서도(빈 값으로) 항상 그린다 — 이 span 의 margin-left:auto 가 오른쪽 액션들을 끝으로 밀기
      //  때문이다(terminal.html .exp-item .sz). 폴더에서 빼면 🔗 가 이름 바로 옆에 붙어 열이 어긋난다.
      el('span', { class: 'sz', text: isDir ? '' : fmtSize(it.size) }),
      shareRel ? el('span', { class: 'exp-dl exp-share', glyph: '🔗', title: '링크 복사', onclick: (e) => { e.stopPropagation(); copyShareLink(shareRel, isDir); } }) : null,
      it.type === 'file' ? el('span', { class: 'exp-dl', glyph: '⬇', title: '다운로드', onclick: (e) => { e.stopPropagation(); downloadFile(childPath, it.name); } }) : null);
    list.append(row);
  }
}
const fmtSize = (n) => (n < 1024 ? n + 'B' : n < 1048576 ? (n / 1024).toFixed(0) + 'K' : (n / 1048576).toFixed(1) + 'M');

async function downloadFile(p, name) {
  try {
    const res = await fetchAuth(sUrl('/file?path=' + encodeURIComponent(p) + '&download=1'));
    if (!res.ok) throw new Error('' + res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (e) { toast('내려받지 못했습니다. ' + e.message, true); }
}
// 파일 탐색기의 [업로드]·끌어놓기 — 지금 보는 폴더로 원래 이름 그대로 올린다(같은 이름의 파일은 덮어쓴다 — 종전 그대로).
//  진행은 터미널 끌어놓기와 같은 칸이 보여 준다(#5361 — 종전엔 다 올라간 뒤에야 «업로드: 이름» 알림 하나뿐이었다).
//  예약(reserve)에 서버 목록을 넘기지 않는 이유: 덮어쓰기가 이 입구의 약속이다. 함께 올라가는 같은 이름만 피한다.
async function uploadMany(files, dir) {
  const jobs: Array<[UpJob, any]> = [];
  for (const f of files) { if (!f) continue; const job = queueUpload(f, dir, f.name); if (job) jobs.push([job, f]); }
  for (const [job, f] of jobs) {
    if (job.state !== 'wait') continue;
    upBook.reserve(job, []);
    if (await sendUpload(job, f, (dir ? dir + '/' : '') + job.name)) upDone(job);
  }
  loadDir(curDir);
}
function startUpload() {
  const input: any = document.getElementById('upload-input');
  input.value = '';
  input.onchange = () => { const files = [...(input.files || [])]; if (files.length) uploadMany(files, curDir); };
  input.click();
}
async function newFolder() {
  const name = prompt('새 폴더 이름'); if (!name || !name.trim()) return;
  const rel = (curDir ? curDir + '/' : '') + name.trim();
  try { await api(sUrl('/mkdir?path=' + encodeURIComponent(rel)), { method: 'POST' }); toast(`「${name.trim()}」 폴더를 만들었습니다.`); loadDir(curDir); }
  catch (e) { toast('폴더를 만들지 못했습니다. ' + e.message, true); }
}
// 끌기가 드롭존을 벗어났나(#3948). dragleave 의 target 은 «포인터가 떠난 요소» 라서, 존을 덮은 자식(xterm 캔버스·
//  스크롤 영역·목록 줄) 위에서 존이나 프레임 밖으로 나가면 target 은 존 자신이 아니다. 종전 판정 `e.target === 존` 은
//  그때 영영 참이 안 돼 강조·안내가 남았다 — 세션 화면에서 터미널(iframe)을 지나 오른쪽 자료에 놓으면 «여기에 놓으세요»
//  가 그대로 떠 있던 것. 그래서 «새로 들어간 요소(relatedTarget)가 존 안인가» 로 가른다: 존 안이면 자식 사이 이동이고,
//  존 밖이거나 null 이면 나간 것이다(프레임 밖으로 나가면 크로미움은 null 을 준다 — 다른 문서의 요소는 넘기지 않는다).
export function dragLeftZone(zone: { contains(node: any): boolean }, relatedTarget: any): boolean {
  return !(relatedTarget && zone.contains(relatedTarget));
}
// 드래그앤드랍 업로드 — 익스플로러 패널에 파일을 끌어다 놓으면 현재 폴더로 업로드.
export function setupDnd() {
  const dz = explorerEl;
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', (e) => { if (dragLeftZone(dz, e.relatedTarget)) dz.classList.remove('drag'); });
  // dragleave 없이 끝난 끌기(취소·목록 줄 다시 그리기)는 다음 포인터 이동에 강조를 끈다 — setupTermDrop 의 안전망과 같은 이유.
  window.addEventListener('pointermove', () => { if (dz.classList.contains('drag')) dz.classList.remove('drag'); });
  dz.addEventListener('drop', async (e) => {
    e.preventDefault(); dz.classList.remove('drag');
    if (!explorerLoaded) { explorerLoaded = true; await loadDir(''); }
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    if (files.length) uploadMany(files, curDir);
  });
}
// 터미널 화면에 파일(이미지 등)을 끌어다 놓으면 작업폴더로 업로드하고 경로를 입력창에 꽂는다(에이전트가 읽게).
//  파일 드래그일 때만 가로채고(텍스트 드래그는 그대로), 드롭 위치 강조는 인라인 아웃라인으로 표시.
export function setupTermDrop() {
  const dz = panesEl;
  if (!dz) return;
  let note = null;
  // 끌어온 순간이 이 기능을 배우는 유일한 타이밍이라, 아웃라인만 그리지 말고 결과까지 말해 준다(#1235).
  const on = () => {
    dz.style.outline = '2px dashed #4a9eff'; dz.style.outlineOffset = '-4px';
    if (note) return;
    note = el('div', { class: 'drop-note' },
      el('b', { text: '여기에 놓으세요' }),
      el('span', { text: uploadDestLabel() + '(uploads/)에 복사되고, 그 경로가 입력창에 들어갑니다' }));
    dz.append(note);
  };
  const off = () => { dz.style.outline = ''; dz.style.outlineOffset = ''; if (note) { note.remove(); note = null; } };
  dz.addEventListener('dragover', (e) => {
    if (!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))) return;
    e.preventDefault(); on();
  });
  dz.addEventListener('dragleave', (e) => { if (dragLeftZone(dz, e.relatedTarget)) off(); });
  // dragleave 가 존까지 오지 않고 끌기가 끝나는 길도 있다 — 끌기 취소(크로미움 CDP dragCancel 실측)와, 포인터 아래 요소가
  //  끌기 도중 다시 그려져 문서에서 빠진 경우(떠난 요소의 dragleave 가 존으로 올라오지 않는다). 끌기 중에는 포인터 이벤트가
  //  오지 않으니, 안내가 떠 있는데 포인터가 움직였다면 끌기는 이미 끝났다 → 그때 걷는다.
  window.addEventListener('pointermove', () => { if (note) off(); });
  dz.addEventListener('drop', async (e) => {
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    if (!files.length) return;
    e.preventDefault(); off();
    await dropFilesToAgent(files);
  });
}

// ── 미리보기 ──
const IMG_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i;
const MD_RE = /\.(md|markdown)$/i;
const TEXT_RE = /\.(txt|text|log|json|jsonc|ya?ml|toml|ini|conf|cfg|env|csv|tsv|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|c|h|cpp|cc|hpp|cs|php|sh|bash|zsh|fish|sql|xml|gradle|properties)$/i;
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog', '.gitignore', '.gitattributes', '.editorconfig', '.env']);
const isTextLike = (name) => MD_RE.test(name) || TEXT_RE.test(name) || TEXT_NAMES.has(name.toLowerCase());

// 세션 파일 탐색기의 미리보기(탭 패널).
//  ⭐ #1436 후속 — 이 페이지는 **standalone 번들**이라 web/lib 를 import 할 수 없다(standalone tsconfig 의 rootDir 이
//   web/standalone 이고, 산출물 경로를 바꾸면 dist/standalone 을 직접 import 하는 테스트가 깨진다). 그래서 공용
//   렌더러(lib/file-preview)를 **복제하지 않고 위임**한다:
//    · 여기서 인라인으로 보여주는 것 = 터미널 문맥에 맞는 것뿐(이미지 · md 렌더 · 텍스트/코드).
//    · pdf·표·음성·영상 등 나머지 = [↗ 자료 보기]로 자료 보기 화면(#/f — 공용 렌더러 · #4672)에 넘긴다.
//   종전엔 그 자리에 '그래도 미리보기'가 있어 **바이너리를 텍스트로 뿌렸다**(깨진 글자 화면) — 선택지처럼 보이지만
//   쓸 수 있는 답이 아니었다. 이제 실제로 볼 수 있는 곳으로 보낸다.
//  shareRel = 공유 링크 좌표(loadDir 이 서버 응답에서 받은 것). 없으면(원격 노드 등) 자료 보기 버튼을 안 만든다.
async function openPreview(p, name, shareRel?) {
  const id = 'file:' + p;
  const body = el('div', { class: 'preview-body' }, el('div', { class: 'gate-msg', text: '불러오는 중…' }));
  // 상단 바 — 어떤 타입이든 같은 자리에 같은 선택지를 둔다(자료 보기·링크·다운로드).
  const bar = el('div', { class: 'preview-bar' },
    el('span', { class: 'preview-bar-nm', title: name, text: name }),
    el('span', { class: 'preview-bar-sp' }),
    shareRel ? el('a', { class: 'tbtn', href: shareUrlFor(shareRel), target: '_blank', rel: 'noopener', title: '새 탭에서 자료 보기(미리보기, 정보, 내려받기)', text: '↗ 자료 보기' }) : null,
    shareRel ? el('button', { class: 'tbtn', glyph: '🔗 링크', title: '링크 복사', onclick: () => copyShareLink(shareRel, false) }) : null,
    el('button', { class: 'tbtn', glyph: '⬇ 다운로드', onclick: () => downloadFile(p, name) }));
  const pane = el('div', { class: 'preview-pane' }, bar, body);
  addPane(id, name, true, pane);
  if (IMG_RE.test(name)) { renderImage(body, p, name); return; }
  if (isTextLike(name)) { renderTextPreview(body, p, MD_RE.test(name)); return; }
  // 인라인으로 보여줄 수 없는 형식 → 볼 수 있는 곳(자료 보기 화면)으로 보낸다.
  body.replaceChildren(el('div', { class: 'unsupported' },
    el('div', { class: 'unsupported-card' },
      el('div', { class: 'unsupported-title', text: shareRel ? '이 형식은 자료 보기 화면에서 열립니다' : '미리보기를 지원하지 않는 파일' }),
      el('div', { class: 'unsupported-sub', text: shareRel ? name + '. PDF, 표, 음성, 영상은 자료 보기 화면(새 탭)에서 볼 수 있습니다.' : name }),
      el('div', { class: 'unsupported-actions' },
        shareRel ? el('a', { class: 'tbtn', href: shareUrlFor(shareRel), target: '_blank', rel: 'noopener', text: '↗ 자료 보기로 열기' }) : null,
        el('button', { class: 'tbtn', text: '다운로드', onclick: () => downloadFile(p, name) })))));
}
async function renderImage(body, p, name) {
  try {
    const res = await fetchAuth(sUrl('/file?path=' + encodeURIComponent(p)));
    if (!res.ok) throw new Error('' + res.status);
    body.replaceChildren(el('img', { src: URL.createObjectURL(await res.blob()), alt: name }));
  } catch (e) { body.replaceChildren(el('div', { class: 'gate-msg', text: '불러오기 실패: ' + e.message })); }
}
async function renderTextPreview(body, p, asMd) {
  body.replaceChildren(el('div', { class: 'gate-msg', text: '불러오는 중…' }));
  try {
    const res = await fetchAuth(sUrl('/file?path=' + encodeURIComponent(p)));
    if (!res.ok) { const d = await res.json().catch(() => null); throw new Error((d && d.error) || ('' + res.status)); }
    let text = await res.text();
    // json 은 정렬해서 보여준다 — 한 줄로 밀린 json 은 사실상 못 읽는다(공용 렌더러와 같은 처리).
    if (/\.json$/i.test(p)) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* 원문 유지 */ } }
    body.replaceChildren(asMd ? renderMarkdown(text) : el('pre', { class: 'raw', text: text }));
  } catch (e) { body.replaceChildren(el('div', { class: 'gate-msg', text: '미리보기 실패: ' + e.message })); }
}

// ── 폰 시트(#4229 후속, 원준 2026-09-26 «모바일에 맞게 다시 디자인·문구 수정») ──────────────────────────
//  종전 설정 창·사용법 안내는 데스크톱 창을 폰에 그대로 띄웠다 — 폰 높이보다 커서 위(제목)·아래(닫기)가 잘렸고
//  창 안이 밀리지 않아 닫기에 닿을 수 없었다. 폰에선 **아래에서 올라오는 시트**로: 머리(제목·완료)는 고정, 몸통만 밀린다.
//  초점은 시트로 옮긴다 — 시트 뒤 터미널(xterm 글 상자)로 글쇠가 새지 않고, 글 상자에 있던 초점이 떠나 폰 자판도 내려간다
//   (자판이 시트 아래쪽을 가리지 않는다). Esc 로 닫으면 연 자리로 초점을 돌려주고, 손가락으로 닫으면 돌려주지 않는다 —
//   글 상자로 돌려주면 자판이 다시 튀어 오른다(v2/mobile.ts closeAll 과 같은 규칙). Tab 은 시트 안에서만 돈다.
const MSHEET_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
function mSheet(title, body) {
  const opener = document.activeElement as HTMLElement | null;
  const back = el('div', { class: 'msheet-back' });
  const close = (returnFocus = false) => {
    back.remove(); document.removeEventListener('keydown', onKey);
    if (returnFocus && opener && opener !== document.body && typeof opener.focus === 'function') {
      try { opener.focus({ preventScroll: true }); } catch (_) { /* noop */ }
    }
  };
  const sheet = el('div', { class: 'msheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    el('div', { class: 'msheet-head' }, el('h3', { text: title }),
      el('button', { class: 'msheet-done', type: 'button', text: '완료', onclick: () => close() })),
    el('div', { class: 'msheet-body' }, ...body));
  const onKey = (ev) => {
    if (ev.key === 'Escape') { close(true); return; }
    if (ev.key !== 'Tab') return;
    const f = [...sheet.querySelectorAll(MSHEET_FOCUSABLE)];
    if (!f.length) return;
    const a = document.activeElement;
    const edge = ev.shiftKey ? (a === f[0] || !sheet.contains(a) || a === sheet) : (a === f[f.length - 1] || !sheet.contains(a));
    if (edge) { ev.preventDefault(); (ev.shiftKey ? f[f.length - 1] : f[0]).focus(); }
  };
  back.append(sheet);
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  try { sheet.focus({ preventScroll: true }); } catch (_) { /* noop */ }
  return close;
}
function applyPrefsNow(np, prevFamily) {
  term.options.fontFamily = np.fontFamily; term.options.fontSize = np.fontSize; term.options.cursorStyle = np.cursorStyle;
  term.options.theme = themeFor(np.theme);
  scrollSpeed = np.scrollSpeed; padGain = np.padGain;
  savePrefs(np); applyChrome(np.theme); doResize();
  // 처음 고르는 글꼴은 아직 로드 전이라 같은 race 를 탄다 — 명시 로드 후 실제 준비 시점에 재측정.
  if (np.fontFamily !== prevFamily) remeasureAfterFonts(np.fontFamily);
}
function openSettingsMobile() {
  const np = { ...prefs() };
  let fam = np.fontFamily;
  const commit = () => { const prev = fam; fam = np.fontFamily; applyPrefsNow(np, prev); };
  const row = (label, desc, ctl) => el('div', { class: 'mset-row' },
    el('div', { class: 'mset-t' }, el('span', { class: 'n', text: label }), desc ? el('span', { class: 'd', text: desc }) : null), ctl);
  //  글자 크기 — 숫자 칸은 누르면 자판이 올라와 설정 창을 덮는다. − 값 ＋ 로 바꾼다.
  const sizeV = el('span', { class: 'mstep-v', text: String(np.fontSize) });
  const step = (d) => { np.fontSize = Math.max(9, Math.min(30, sessionFontSize(np.fontSize) + d)); sizeV.textContent = String(np.fontSize); commit(); };
  const sizeCtl = el('div', { class: 'mstep' },
    el('button', { type: 'button', class: 'mstep-b', 'aria-label': '글자 작게', text: '−', onclick: () => step(-1) }), sizeV,
    el('button', { type: 'button', class: 'mstep-b', 'aria-label': '글자 크게', glyph: '+', onclick: () => step(1) }));
  const sel = (opts, cur, on) => { const s2 = el('select', { class: 'mset-sel' }, ...opts.map(([v, t]) => el('option', { value: v, selected: v === cur ? '' : null }, t))); s2.addEventListener('change', () => on(s2.value)); return s2; };
  const fontSel = sel(FONTS.map((f) => [f.v, f.label]), np.fontFamily, (v) => { np.fontFamily = v; commit(); });
  const themeSel = sel(Object.entries(THEMES).map(([k, v]) => [k, themeName(k, v.name)]), np.theme, (v) => { np.theme = v; commit(); });
  const cursorSel = sel([['bar', '막대'], ['block', '네모'], ['underline', '밑줄']], np.cursorStyle, (v) => { np.cursorStyle = v; commit(); });
  const dockSw = el('input', { type: 'checkbox', class: 'mswitch', role: 'switch', switch: 'switch' in HTMLInputElement.prototype && CSS.supports('-webkit-touch-callout', 'none') ? '' : null, 'aria-label': '아래 입력 줄로 쓰기', checked: np.mobileDock !== false ? '' : null });
  dockSw.addEventListener('change', () => { np.mobileDock = !!dockSw.checked; commit(); applyMobileDock(); });
  mSheet('터미널 설정', [
    el('div', { class: 'mset-group' },
      row('글자 크기', null, sizeCtl),
      row('글꼴', '영문 글꼴입니다. 한글은 늘 D2Coding으로 보입니다.', fontSel),
      row('색', null, themeSel),
      row('커서 모양', null, cursorSel)),
    el('div', { class: 'mset-group' },
      row('아래 입력 줄로 쓰기', '끄면 터미널 화면에 바로 입력합니다. 한글이 깨질 수 있습니다.', dockSw)),
    el('p', { class: 'mset-note', text: '이 휴대폰의 이 브라우저에만 저장됩니다.' }),
  ]);
}
// 폰에서 쓰는 법 — 폰 화면에 실제로 있는 것만 적는다(단축키 표는 컴퓨터용이라 폰에선 뺀다).
function openHelpMobile() {
  const ai = TERM_UI.label || 'AI';
  const line = (t) => el('p', { class: 'mhelp-p', text: t });
  const keyRow = (k, d) => el('div', { class: 'mhelp-key' }, el('span', { class: 'kbd', text: k }), el('span', { class: 'd', text: d }));
  const sec = (title, ...kids) => el('section', { class: 'mhelp-sec' }, el('h4', { text: title }), ...kids);
  mSheet('폰에서 쓰는 법', [
    sec('쓰고 보내기',
      line('아래 글 상자에 쓰고 초록 ↑ 단추를 누르면 ' + ai + '에게 보내집니다.'),
      line('키보드의 줄바꿈은 줄만 바꿉니다. 보내지 않습니다.'),
      line('쓰던 글은 화면을 다시 열어도 남아 있습니다.')),
    sec('사진·파일 주기',
      line('입력칸 왼쪽의 + 단추를 누르면 사진 보관함, 사진 찍기, 파일 선택이 나옵니다. 고른 파일을 올리고 그 경로를 입력칸에 적습니다. 무엇을 할지 덧붙여 보내세요.'),
      line('사진 앱에서 복사한 사진은 글 상자에 붙여넣어도 됩니다.')),
    sec(ai + '가 번호로 물을 때',
      line('번호를 고르는 질문이 나오면 입력 단추 줄 맨 앞에 번호 단추가 나옵니다. 번호를 누르면 바로 선택됩니다.'),
      line('번호를 눌러도 반응이 없는 목록(설정 화면 등)은 ↑ ↓ 로 옮기고 ⏎ 로 고르거나, Esc 로 나오세요.')),
    sec('글쇠 줄',
      keyRow('Esc', ai + '가 하던 일 멈추기'),
      keyRow('⏎', '빈 Enter 보내기'),
      keyRow('↑ ↓', '이전에 보낸 글 불러오기, 목록에서 위아래로'),
      keyRow('모드', '작업 방식(하나씩 묻기, 수정 바로 적용, 계획만, 자동 진행)을 고릅니다. 단추에 지금 방식이 보입니다.'),
      keyRow('← →', '커서 옮기기'),
      keyRow('복사', '화면 글을 골라 복사'),
      keyRow('붙여넣기', '복사해 둔 글을 글 상자에 넣기'),
      line('입력 단추 줄을 옆으로 밀면 뒤쪽 단추가 보입니다. 미는 동안에는 눌리지 않습니다.')),
    sec('화면이 이상할 때',
      line('화면이 깨지거나 멈추면 머리줄 ⋯ 에서 터미널 탭의 화면 복구를 누르세요.'),
      line('입력이 이상하면 아래 단추로 최근 입력 기록을 복사해 알려 주세요. 서버로는 보내지 않습니다.'),
      el('button', { class: 'mhelp-btn', type: 'button', text: '입력 진단 복사', onclick: () => copyText(diagText(), false, true) }),
      el('p', { class: 'mhelp-fine', text: '빌드 ' + TERMJS_BUILD })),
  ]);
}

// ── 보기 설정 ──
function openSettings() {
  if (IS_MOBILE) { openSettingsMobile(); return; }
  const p = prefs();
  const fontSel = el('select', {}, ...FONTS.map((f) => el('option', { value: f.v, selected: f.v === p.fontFamily ? '' : null }, f.label)));
  const sizeI = el('input', { type: 'number', min: '9', max: '30', value: String(p.fontSize) });
  const themeSel = el('select', {}, ...Object.entries(THEMES).map(([k, v]) => el('option', { value: k, selected: k === p.theme ? '' : null }, themeName(k, v.name))));
  const cursorSel = el('select', {}, ...['bar', 'block', 'underline'].map((c) => el('option', { value: c, selected: c === p.cursorStyle ? '' : null }, c)));
  const speedI = el('input', { type: 'number', min: '1', max: '12', step: '1', value: String(p.scrollSpeed || 3) });
  const gainI = el('input', { type: 'number', min: '0.5', max: '6', step: '0.5', value: String(p.padGain || 3) });
  const dockI = el('input', { type: 'checkbox', checked: p.mobileDock !== false ? '' : null, style: 'width:auto' });
  const selI = el('input', { type: 'checkbox', checked: p.lineSelect !== false ? '' : null, style: 'width:auto' });
  let curFamily = p.fontFamily;
  const apply = () => {
    const np = { fontFamily: fontSel.value, fontSize: sessionFontSize(sizeI.value), theme: themeSel.value, cursorStyle: cursorSel.value, scrollSpeed: Math.max(1, Math.min(12, Number(speedI.value) || 1)), padGain: Math.max(0.5, Math.min(6, Number(gainI.value) || 3)), mobileDock: !!dockI.checked, lineSelect: !!selI.checked };
    term.options.fontFamily = np.fontFamily; term.options.fontSize = np.fontSize; term.options.cursorStyle = np.cursorStyle;
    term.options.theme = themeFor(np.theme);
    scrollSpeed = np.scrollSpeed; padGain = np.padGain;
    savePrefs(np); applyChrome(np.theme); doResize();
    // 처음 고르는 글꼴은 아직 로드 전이라 같은 race 를 탄다 — 명시 로드 후 실제 준비 시점에 재측정.
    if (np.fontFamily !== curFamily) { curFamily = np.fontFamily; remeasureAfterFonts(np.fontFamily); }
  };
  for (const c of [fontSel, themeSel, cursorSel]) c.addEventListener('change', apply);
  sizeI.addEventListener('input', apply);
  speedI.addEventListener('input', apply);
  gainI.addEventListener('input', apply);
  dockI.addEventListener('change', () => { apply(); applyMobileDock(); });
  selI.addEventListener('change', () => { apply(); clearSel('setting'); });
  const back = el('div', { class: 'pop-back', onclick: (e) => { if (e.target === back) back.remove(); } },
    el('div', { class: 'pop' }, el('h3', { text: '환경 설정' }),
      el('div', { class: 'field' }, el('label', { text: '폰트' }), fontSel),
      el('div', { class: 'field' }, el('label', { text: '크기(px)' }), sizeI),
      el('div', { class: 'field' }, el('label', { text: '테마' }), themeSel),
      el('div', { class: 'field' }, el('label', { text: '커서' }), cursorSel),
      IS_MOBILE ? null : el('div', { class: 'field' }, el('label', { text: '마우스 휠 속도 (1~12)' }), speedI),
      IS_MOBILE ? null : el('div', { class: 'field' }, el('label', { text: '트랙패드 속도 (1 = 손가락 이동만큼)' }), gainI),
      IS_MOBILE ? el('div', { class: 'field field-row' }, dockI, el('label', { text: '모바일 입력칸. 아래 입력칸에 쓰고 보냅니다. 끄면 터미널에 직접 입력하며, 한글이 깨질 수 있습니다' })) : null,
      IS_MOBILE ? null : el('div', { class: 'field field-row' }, selI, el('label', { text: 'Shift와 화살표 키로 글자 선택. 선택한 글자를 지우거나 바꿉니다. vim처럼 이 키를 쓰는 프로그램에서는 끄세요' })),
      el('button', { class: 'tbtn pop-close', text: '닫기', onclick: () => back.remove() })));
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { back.remove(); document.removeEventListener('keydown', esc); } });
  document.body.append(back);
}

// 사용법 안내 — 이 터미널이 실제로 지원하는 동작(코드 근거)만 담는다(추측 키 금지). 비개발자 온보딩용.
function openHelp() {
  if (IS_MOBILE) { openHelpMobile(); return; }
  const kb = (keys, desc) => el('div', { class: 'help-item' },
    el('span', { class: 'k' }, ...keys.map((t) => el('span', { class: 'kbd', text: t }))),
    el('span', { class: 'd', text: desc }));
  const tool = (name, desc) => el('div', { class: 'help-tool' },
    el('b', { text: name }), el('span', { text: ' — ' + desc }));
  const sec = (title, ...items) => el('div', { class: 'help-sec' },
    el('div', { class: 'help-sec-t', text: title }),
    el('div', { class: 'help-list' }, ...items));
  const pop = el('div', { class: 'pop pop-help' },
    el('button', { class: 'help-x', title: '닫기', glyph: '✕', onclick: () => back.remove() }),
    el('div', { class: 'help-head' },
      el('h3', { text: '사용법 안내' }),
      el('p', { class: 'help-intro', text: '터미널이 처음이어도 이것만 알면 입력이 훨씬 빨라집니다.' })),
    el('div', { class: 'help-body' },
      sec('이전에 친 명령 다시 쓰기',
        kb(['↑ ↓'], '바로 전에 입력한 명령들을 위/아래로 불러오기'),
        kb(['Ctrl R'], '예전 명령을 검색해서 찾기 (일부만 쳐도 됩니다)'),
        kb(['Tab'], '입력하다 누르면 파일·명령 이름 자동완성')),
      sec('한 줄에서 커서 이동',
        kb(['Option ←/→'], '한 단어씩 건너뛰며 이동 (Windows는 Alt)'),
        kb(['Ctrl A'], '줄 맨 앞으로'),
        kb(['Ctrl E'], '줄 맨 끝으로')),
      sec('잘못 친 것 지우기',
        kb(['Ctrl U'], '지금 친 줄을 통째로 지우기'),
        kb(['Alt ⌫'], '커서 앞 단어 하나 지우기 (Mac은 Option+⌫, Windows에서 Ctrl+W를 누르면 탭이 닫힙니다)'),
        kb(['Ctrl K'], '커서 오른쪽을 끝까지 지우기')),
      sec('화면 · 실행',
        kb(['Ctrl L'], '화면 비우기 (위로 스크롤하면 다시 볼 수 있습니다)'),
        kb(['Ctrl C'], '멈춘·실행 중인 명령 강제 중단'),
        kb(['휠 ↑'], '위로 스크롤해 지난 출력 보기')),
      sec('복사',
        kb(['드래그한 뒤 ⌘C 또는 Ctrl+C'], '드래그해 선택한 뒤 복사합니다. 자동으로 복사하지 않아 클립보드가 바뀌지 않습니다'),
        kb(['더블클릭'], '단어 하나를 선택합니다. 세 번 누르면 그 줄 전체를 선택합니다'),
        //  #5332 — 아래 셋은 마우스를 쥐는 앱(클로드 전체화면)의 사정이다. codex 는 마우스를 안 쥐어 끌기가 곧 웹 선택이고,
        //   앱의 Ctrl+C 는 복사가 아니라 입력 지우기·종료다 — 그 화면에 «Claude» 문구를 띄우지 않는다.
        ...(TERM_UI.appMouse ? [
          kb(['Shift 드래그'], TERM_UI.label + ' 안에서 선택이 잘 안 될 때는 Shift 누른 채 드래그'),
          kb([TERM_UI.label + ' 복사'], TERM_UI.label + '가 복사한 내용은 내 컴퓨터 클립보드에도 자동으로 복사됩니다'),
          kb(['⌘C (선택 없이)'], TERM_UI.label + ' 화면에서 선택 없이 ⌘C 를 눌러도 ' + TERM_UI.label + '가 종료되지 않습니다'),
        ] : [
          kb(['입력칸 끌기'], '입력 중인 글을 끌어서 고르면 ⌘X 잘라내기 · ⌫ 지우기 · 그 위에 입력하기 · ⌘V 붙여넣기가 됩니다'),
          kb(['⌘A'], '입력 중인 글을 모두 선택합니다. 한 번 더 누르면 화면 전체를 선택합니다'),
        ])),
      // 파일 전달은 이 화면에서 가장 안 알려진 기능이라 별도 섹션으로 앞에 둔다(#1235 — 종전엔 '파일 탐색기' 한 줄이 전부였다).
      sec('파일·이미지 주기',
        tool('끌어다 놓기', '화면 아무 데나 놓으면 ' + uploadDestLabel() + '(uploads/)에 올라가고 그 경로가 입력창에 들어갑니다'),
        tool('붙여넣기', '캡처한 이미지는 ⌘V(Windows는 Ctrl+V)로 바로 붙여넣습니다. 같은 방식으로 전달됩니다'),
        tool('폰에서', '입력칸의 📎 단추로 사진이나 파일을 고르면 같은 방식으로 전달됩니다. 입력칸을 길게 누르면 복사하거나 붙여넣을 수 있고, 사진 앱에서 복사한 이미지도 붙여넣을 수 있습니다'),
        tool('보낼 때', '경로 뒤에 설명을 적고 Enter를 눌러야 클로드가 읽습니다. 자동으로 보내지 않습니다')),
      sec('문제가 생겼을 때',
        tool('입력 진단 복사', '입력이 이상하면(예: 아무 키나 눌러도 같은 글자가 들어감) 아래 버튼으로 최근 입력 기록을 복사해 제보에 붙여 주세요. 서버로는 보내지 않습니다'),
        el('button', { class: 'tbtn', glyph: '🔍 입력 진단 복사', onclick: () => copyText(diagText(), false, true) }),
        tool('실행 중 빌드', TERMJS_BUILD + '. 제보할 때 이 값을 함께 알려 주세요')),
      sec('도구 (오른쪽 위 버튼)',
        tool('질문', '이 세션에서 AI에게 보낸 모든 질문입니다. 누르면 그 위치로 이동합니다'),
        tool('파일 탐색기', '올린 파일 확인·다운로드 (여기에 놓으면 지금 열린 폴더로 업로드)'),
        tool('화면 복구', '화면이 깨지거나 스크롤이 안 될 때 재연결로 복구'),
        tool('환경 설정', '글꼴·크기·테마·커서·스크롤 속도')),
      sec(TERM_UI.label,
        kb(['Esc'], '에이전트가 하던 작업 멈추기'),
        kb(['/'], '쓸 수 있는 명령 목록'))));
  const back = el('div', { class: 'pop-back', onclick: (e) => { if (e.target === back) back.remove(); } }, pop);
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { back.remove(); document.removeEventListener('keydown', esc); } });
  document.body.append(back);
}

// ── 내 질문(#967) — 이 세션에서 클로드에게 보낸 질문 목록 + 클릭하면 그 질문 위치로 화면 이동 ──
//  목록은 서버가 ~/.claude 트랜스크립트에서 추출(#745 /prompts 재사용, 노드 세션은 릴레이 #875).
//  '위치로 이동'은 대화 기록이 어디에 있느냐에 따라 두 경로로 갈린다:
//   · normal buffer(셸 등): 기록이 xterm 스크롤백에 있다 → 버퍼를 훑어 scrollToLine + 잠깐 하이라이트.
//   · alt-screen + 앱 마우스모드(Claude Code — 실측: 웹세션 tmux alternate_on=1, 기록은 앱 내부 스크롤백):
//     xterm 엔 현재 화면뿐이라 스크롤할 대상이 없다 → 휠업 이벤트를 앱에 보내 앱이 위로 스크롤하게 하면서
//     화면을 readback 해 질문이 보이면 멈춘다(자동 탐색). 사용자가 키·휠을 건드리면 즉시 중단(사용자 우선).
//  매칭은 공백 제거(stripWS) 문자열로 — 터미널 랩핑·"> " 프리픽스·연속행 들여쓰기가 끼어도 이어붙으면 잡힌다.
const stripWS = (s) => String(s || '').replace(/\s+/g, '');
function promptNeedles(text) {
  const first = (String(text || '').split('\n').find((l) => l.trim()) || '');
  const s = stripWS(first);
  const out = [];
  if (s.length >= 4) out.push(s.slice(0, 60));           // 기본: 첫 줄 앞 60자(공백 제거)
  if (s.length > 24) out.push(s.slice(0, 24));           // 표시가 중간에 잘린 경우 대비 — 점점 짧은 프리픽스로 재시도
  if (s.length > 12) out.push(s.slice(0, 12));
  if (!out.length && s) out.push(s);
  return [...new Set(out)];
}
// [from, from+count) 행 범위에서 needle 을 찾는다 — 행별 공백제거 문자열을 이어붙여 랩 경계 무관 매칭.
//  같은 텍스트가 여러 번 보이면(에이전트가 질문을 인용하는 등) '>' 로 시작하는 행(클로드 질문 표시)을 우선.
function findRowIn(from, count, needles) {
  let b;
  try { b = term.buffer.active; } catch (_) { return -1; }
  const n = Math.max(0, Math.min(count, b.length - from));
  if (!n) return -1;
  const offs = new Array(n + 1); offs[0] = 0;
  let big = '';
  for (let i = 0; i < n; i++) {
    const ln = b.getLine(from + i);
    const t = ln ? stripWS(ln.translateToString(true)) : '';
    big += t; offs[i + 1] = offs[i] + t.length;
  }
  const rowOf = (off) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (offs[m] <= off) lo = m; else hi = m - 1; } return from + lo; };
  for (const nd of needles) {
    const rows = [];
    let i = big.indexOf(nd);
    while (i !== -1 && rows.length < 50) { rows.push(rowOf(i)); i = big.indexOf(nd, i + 1); }
    if (!rows.length) continue;
    const anchored = rows.find((y) => { const ln = b.getLine(y); const s = ln ? ln.translateToString(true).trimStart() : ''; return s.startsWith('>'); });
    return anchored !== undefined ? anchored : rows[0];
  }
  return -1;
}
// 찾은 행을 잠깐 선택으로 하이라이트 — 자동 복사가 없으므로(#967 불변식) 선택해도 클립보드는 안 덮인다.
function flashRow(y) {
  try { term.clearSelection(); term.select(0, y, term.cols); setTimeout(() => { try { term.clearSelection(); } catch (_) { /* noop */ } }, 1600); } catch (_) { /* noop */ }
}
let promptSeek = null; // 진행 중 자동 탐색(동시에 하나만). 사용자 입력(onData·휠)이 오면 중단.
function cancelPromptSeek(notice?) {
  if (!promptSeek) return;
  promptSeek.stop = true; promptSeek = null;
  if (notice) toast('질문 위치 이동을 중단했습니다');
}
// alt-screen 앱(Claude Code)에 휠업을 보내며 질문을 찾는다. 못 찾으면 보낸 만큼 휠다운으로 원위치(하단 클램프라 초과 무해).
function seekPromptInApp(needles) {
  const seek = { stop: false, ticks: 0 };
  promptSeek = seek;
  const colC = Math.max(1, Math.ceil(term.cols / 2)), rowC = Math.max(1, Math.ceil(term.rows / 2));
  const wheel = (btn, k) => { let s = ''; for (let i = 0; i < k; i++) s += '\x1b[<' + btn + ';' + colC + ';' + rowC + 'M'; sendInput(s); };
  const visible = () => { try { const b = term.buffer.active; return findRowIn(b.baseY, term.rows, needles); } catch (_) { return -1; } };
  // WAIT 는 재그림 왕복(send→tmux→%output→렌더) 여유 — 원격 노드 세션 RTT 포함(autosend 의 관찰과 동일 계열).
  const BATCH = 6, WAIT = 110, MAX_BATCH = 900; // ≈5400틱 상한 — 그 안에 못 찾으면 포기(사용자는 언제든 키로 중단)
  let unchanged = 0, last = '';
  const finish = (foundRow) => {
    if (foundRow >= 0) { if (promptSeek === seek) promptSeek = null; flashRow(foundRow); return; }
    toast('화면 기록에서 이 질문을 찾지 못했습니다. 원래 위치로 돌아갑니다', true);
    // 원위치 복귀(하단 클램프라 초과 무해). seek 를 유지한 채 되감아 사용자 입력이 오면 이것도 즉시 중단된다.
    const back = (left) => {
      if (left <= 0 || seek.stop) { if (promptSeek === seek) promptSeek = null; return; }
      const k = Math.min(40, left); wheel(65, k); setTimeout(() => back(left - k), 30);
    };
    back(seek.ticks);
  };
  const step = (iter) => {
    if (seek.stop) return;
    const y = visible();
    if (y >= 0) { finish(y); return; }
    if (iter >= MAX_BATCH || unchanged >= 8) { finish(-1); return; } // ≈880ms 무변화 = 맨 위 도달(또는 앱 무응답) — 스트리밍 중 조기 포기 방지 여유(#762)
    wheel(64, BATCH); seek.ticks += BATCH;
    setTimeout(() => {
      if (seek.stop) return;
      const cur = autosendReadScreen();
      if (cur === last) unchanged++; else { unchanged = 0; last = cur; }
      step(iter + 1);
    }, WAIT);
  };
  toast('질문한 위치로 이동하고 있습니다. 아무 키나 누르면 멈춥니다.');
  step(0);
}
function jumpToPrompt(text) {
  cancelPromptSeek();
  const needles = promptNeedles(text);
  if (!needles.length) { toast('이 질문은 내용이 너무 짧아 위치를 찾을 수 없습니다', true); return; }
  let alt = false, mouseOn = false;
  try { alt = term.buffer.active.type === 'alternate'; } catch (_) { /* noop */ }
  try { mouseOn = !!(term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none'); } catch (_) { /* noop */ }
  if (!alt) { // 셸 등 — 기록이 xterm 스크롤백에 있다
    const y = findRowIn(0, term.buffer.active.length, needles);
    if (y < 0) { toast('화면 기록에서 이 질문을 찾지 못했습니다. 오래되어 기록에서 지워졌을 수 있습니다', true); return; }
    try { term.scrollToLine(Math.max(0, y - 2)); } catch (_) { /* noop */ }
    flashRow(y);
    return;
  }
  if (!mouseOn || sessionEnded || !ws || ws.readyState !== 1) { // alt 인데 휠 전달 불가(연결 끊김 등) — 보이는 화면만 확인
    const b = term.buffer.active;
    const y = findRowIn(b.baseY, term.rows, needles);
    if (y >= 0) flashRow(y); else toast('지금 화면에서 이 질문을 찾지 못했습니다. 세션이 연결돼 있지 않아 지난 기록은 찾을 수 없습니다.', true);
    return;
  }
  seekPromptInApp(needles);
}
// 그리드(부모 프레임)의 통합검색이 '이 세션에서 물어본 질문'을 찾았을 때, 그 위치로 이동을 트리거한다.
//  같은 origin 이라 부모(terminal-grid.html)가 이 iframe 의 window.livelyJumpToPrompt(text) 를 직접 호출한다.
window.livelyJumpToPrompt = function (text) { try { jumpToPrompt(String(text || '')); } catch (_) { /* noop */ } };
// '내 질문' 팝업 — #762(목록·검색, pop-help 셸)에 #967(클릭 = 그 질문 위치로 이동)을 얹었다.
//  복사는 항목의 '복사' 버튼(명시적 클릭)으로만 — 위 클립보드 불변식과 일관.
function openMyPrompts() {
  const head = el('div', { class: 'help-head' },
    el('h3', { text: '💬 이 세션의 질문' }),
    el('p', { class: 'help-intro', text: '이 세션에서 AI에게 보낸 모든 질문입니다. 최신 순이고, 누르면 그 위치로 이동합니다.' }));
  const body = el('div', { class: 'help-body' }, el('div', { class: 'q-empty', text: '불러오는 중…' }));
  const pop = el('div', { class: 'pop pop-help' },
    el('button', { class: 'help-x', title: '닫기', glyph: '✕', onclick: () => back.remove() }),
    head, body);
  const back = el('div', { class: 'pop-back', onclick: (e) => { if (e.target === back) back.remove(); } }, pop);
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { back.remove(); document.removeEventListener('keydown', esc); } });
  document.body.append(back);

  const fmtWhen = (ts) => {
    const d = new Date(ts); if (isNaN(d.getTime())) return '';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return '방금';
    if (s < 3600) return Math.floor(s / 60) + '분 전';
    if (s < 86400) return Math.floor(s / 3600) + '시간 전';
    if (s < 604800) return Math.floor(s / 86400) + '일 전';
    return d.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
  };

  api(sUrl('/prompts')).then((d) => {
    const prompts = (d && d.prompts) || [];
    const total = (d && d.total) || prompts.length;
    if (!prompts.length) {
      body.replaceChildren(el('div', { class: 'q-empty', text: (d && d.found) ? '이 세션에서 보낸 질문이 아직 없습니다.' : '이 세션의 대화 기록을 찾지 못했습니다.' }));
      return;
    }
    const multiAuthor = new Set(prompts.map((p) => p.author).filter(Boolean)).size > 1;
    const search = el('input', { class: 'q-search', type: 'search', placeholder: '이 세션의 질문 검색…' });
    const cap = el('div', { class: 'q-cap' });
    const list = el('div', { class: 'q-list' });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const terms = q ? q.split(/\s+/).filter(Boolean) : [];
      const seq = prompts.map((p, i) => ({ p: p, num: i + 1 })).reverse(); // 최신 우선 + 원래 순번(#)
      const shown = terms.length ? seq.filter((x) => { const t = x.p.text.toLowerCase(); return terms.every((w) => t.indexOf(w) >= 0); }) : seq;
      cap.textContent = terms.length
        ? (shown.length + ' / ' + total + '개 일치')
        : (total + '개 질문 · 최신순' + (total > prompts.length ? ' (최근 ' + prompts.length + '개)' : '') + '. 누르면 그 위치로 이동합니다');
      list.replaceChildren();
      if (!shown.length) { list.append(el('div', { class: 'q-empty', text: '일치하는 질문이 없습니다.' })); return; }
      shown.forEach((x) => {
        // 작성자 배지 — 이 세션에 질문한 사람이 둘 이상일 때만(혼자 쓴 세션엔 소음).
        const who = multiAuthor && x.p.author ? el('span', { class: 'q-who', title: '이 질문을 보낸 사람', text: x.p.author }) : null;
        list.append(el('div', { class: 'q-item', title: '클릭하면 터미널에서 이 질문 위치로 이동', onclick: () => { back.remove(); jumpToPrompt(x.p.text); } },
          el('div', { class: 'q-meta' },
            el('span', { class: 'q-num', text: '#' + x.num }), ...(who ? [who] : []), el('span', { class: 'q-when', text: fmtWhen(x.p.ts) }),
            el('span', { class: 'q-spacer' }),
            el('button', { class: 'q-copy', title: '이 질문 텍스트 복사', text: '복사', onclick: (e) => { e.stopPropagation(); copyText(x.p.text, false, true); } })),
          el('div', { class: 'q-text', text: x.p.text })));
      });
    };
    search.addEventListener('input', draw);
    body.replaceChildren(search, cap, list);
    draw();
    setTimeout(() => { try { search.focus(); } catch (_) { /* noop */ } }, 0); // 터미널이 아니라 검색창이 키를 받게
  }).catch((e) => {
    body.replaceChildren(el('div', { class: 'q-empty', text: '질문을 불러오지 못했습니다. ' + ((e && e.message) || e) }));
  });
}

// ── 부팅 ──
function gate(msg) { document.getElementById('root').replaceChildren(el('div', { class: 'gate-msg', text: msg })); }

// ── 첫 확인(/api/ui/me)이 늦거나 닿지 않을 때 (#5398) ──
//  «연결 준비 중…» 은 이 확인의 답을 기다리는 동안만 뜬다. 종전엔 시간 상한이 없어서, 답이 안 오면 사람은 이유도 모른 채
//   그 글자만 봤다(2026-11-02 상민님 신고). 가장 흔한 이유는 평문 http(HTTP/1.1) 주소의 **브라우저 연결 한도**다 — 크롬은
//   같은 주소에 연결을 6개까지만 열고 그 주소의 모든 탭이 이 한도를 함께 쓴다(원인 지식 http1-6conn-limit-terminal-gate-stuck-5267).
//  ⚠ 늦다고 요청을 끊지 않는다: 끊고 다시 보내면 대기열 맨 뒤로 간다. 붙든 채로 이유만 보여 주고, 답이 오면(다른 탭을 닫아
//   자리가 나면) 그대로 이어서 화면을 세운다.
export const ME_SLOW_MS = 8000;

/** (판정) 첫 확인이 늦을 때 보여 줄 제목 · 설명. http 면 연결 한도를, 아니면 서버 응답을 말한다. */
export function slowGateCopy(protocol: string): { title: string; body: string } {
  if (String(protocol) === 'http:') {
    return {
      title: '연결을 기다리고 있습니다',
      body: '라이블리 탭이 여러 개 열려 있어 연결하지 못하고 있을 수 있습니다. 이 주소(http)에서는 브라우저가 한 번에 6개까지만 연결합니다. 쓰지 않는 라이블리 탭을 닫으면 자동으로 연결됩니다.',
    };
  }
  return { title: '서버 응답을 기다리고 있습니다', body: '응답이 오면 자동으로 연결됩니다. 이 화면이 계속 보이면 다시 시도해 주세요.' };
}

function gateCard(icon: string, title: string, body: string) {
  document.getElementById('root').replaceChildren(
    el('div', { class: 'gate-card' },
      el('div', { class: 'gate-icon', text: icon }),
      el('h2', { class: 'gate-title', text: title }),
      el('p', { class: 'gate-sub', text: body }),
      el('button', { class: 'gate-retry', text: '다시 시도', onclick: () => location.reload() })));
}
function gateSlow() { const c = slowGateCopy(location.protocol); gateCard('⏳', c.title, c.body); }
// 로그인 문제가 아니다 — 네트워크가 끊겼거나 서버가 오류로 답했다. 종전엔 이것도 «로그인이 필요해요» 로 보였다.
function gateUnreachable(status?: number) {
  gateCard('⚠️', '서버에 연결하지 못했습니다',
    '네트워크나 서버 상태를 확인한 뒤 다시 시도해 주세요.' + (status ? ` (응답 ${status})` : ''));
}

// 미인증 진입 안내 — 메인 UI 로그인은 이메일+비밀번호(세션 쿠키)다. 이 탭은 그대로 두고, 새 탭에서 로그인한 뒤
//  '다시 시도'를 누르면 같은 origin 세션 쿠키가 공유되어 곧바로 연결된다(세션 주소를 잃지 않게 새 탭으로 연다).
function gateLogin() {
  document.getElementById('root').replaceChildren(
    el('div', { class: 'gate-card' },
      el('div', { class: 'gate-icon', text: '🔒' }),
      el('h2', { class: 'gate-title', text: '로그인이 필요합니다' }),
      el('p', { class: 'gate-sub', text: '이 터미널 세션을 열려면 먼저 라이블리에 로그인하세요. 새 탭에서 로그인한 뒤 이 페이지로 돌아와 ‘다시 시도’를 누르면 바로 연결됩니다.' }),
      el('a', { class: 'gate-cta', href: apiUrl('/ui/'), target: '_blank', rel: 'noopener', text: '새 탭에서 로그인하기' }),
      el('button', { class: 'gate-retry', text: '로그인했으면 다시 시도', onclick: () => boot() })));
}

// 상단 제목(+브라우저 탭 제목)을 세션 이름으로 — 갱신을 한 곳으로 모은다(라이브 반영 공용).
function setTitle(label) {
  if (!label || !titleEl) return;
  titleEl.textContent = label;
  document.title = label + ' · Lively';
}
// 이 세션이 프로젝트 세션이면 상단 '프로젝트 페이지' 버튼을 그 프로젝트로 링크하고 표시(개인 세션이면 계속 숨김).
//  새 탭으로 SPA 앱의 프로젝트 페이지(#/projects2/p/<id>)를 연다 — 세션 화면(그리드 셀 포함)을 잃지 않는다.
function setProjectLink(projectId) {
  if (!projectBtnEl || !(projectId > 0)) return;
  projectBtnEl.href = apiUrl('/ui/#/projects2/p/') + projectId;
  projectBtnEl.style.display = '';
}
// 세션 메타(이름·프로젝트) — id 로 서버의 '현재 값'을 읽는다(프로젝트/팀 세션 포함). 실패하면 URL ?label= 폴백.
//  생성 시점 ?label= 에 고정되지 않으므로 새로고침·재진입 시에도 바뀐 이름·프로젝트 링크가 보인다.
async function loadSessionMeta() {
  let data = null;
  try { data = await api(sUrl('')); } catch (_) { /* 무시하고 폴백 */ }
  //  #4135 — 이 세션을 «어느 하네스의 화면으로» 다룰지. 실패해도 **반드시** 정한다(기본값=종전 동작):
  //   기다리는 자리(whenTermUi)가 영영 안 풀리면 첫 지시 자동 전송이 통째로 멈춘다.
  applyTermUi(data);
  if (data && data.label) setTitle(data.label);
  else if (SESSION_LABEL) setTitle(SESSION_LABEL);
  if (data) setProjectLink(Number(data.projectId) || 0);
  sessionProjectId = (data && Number(data.projectId)) || 0;
  showDropHint(); // 메타를 받은 뒤에 띄운다 — 업로드 위치 문구가 프로젝트/개인 세션에 따라 갈리므로(#1235)
  return data;    // #1820 — 부팅이 이 값으로 '붙기 전에 되살릴까'를 판정한다(maybeRestoreOnOpen).
}

// ── 세션 화면과의 다리(#1744 ?embed=1) ────────────────────────────────────────────────
//  상단바를 합쳤으므로, 저기서 누른 것을 여기서 실행한다. 같은 오리진 프레임이라 postMessage 한 줄이면 된다
//  (프레임 안 로직을 세션 화면으로 복제하지 않는다 — 복제하면 두 벌이 갈린다).
//  연결 상태는 반대 방향으로 흘려보낸다: statusEl 은 재연결·종료 등 여러 곳에서 바뀌므로 **값을 관측**한다
//   (호출부마다 손으로 알리면 언젠가 한 군데를 빠뜨린다).
// ── 새 판 자가 적용 (#4562 원준 10-05 «이전에 열었던 세션에서도 적용되게») ─────────────────────────────
//  셸에는 낡은 화면 자가복구(web/gen-watch.ts)가 있지만 **이 터미널 프레임엔 없었다** — 배포 전에 연 세션은 페이지를 통째로
//  새로고침하기 전까지 옛 터미널 코드(링크 판정 등)로 돌았다. 그래서 이 프레임이 스스로 묻고 다시 싣는다.
//  ★ 언제: ① **재연결 직후** — 매니지드 롤은 터미널 웹소켓을 한 번 끊는다(무중단 롤의 유일한 경계). 그 끊김이 곧 «새 판이
//   나왔다» 는 자리라, 사람이 아무것도 안 해도 롤 몇 초 뒤 열린 세션이 전부 새 코드로 넘어간다. ② 창이 다시 보일 때.
//  ★ 셸의 «알림만(notify)» 정책(#2126)을 따르지 않는 이유: 그 정책이 지키는 것은 **화면에 쓰던 글**인데, 터미널에서 친 글은
//   서버(tmux 팬)에 있고 글칸 초안은 sessionStorage 에 남는다(MDRAFT_KEY) — 다시 실어도 잃는 글이 없다. 잃는 것은 로컬
//   스크롤백 중 백필(BACKFILL_LINES) 너머뿐이다. 선택 중(복사하려는 중)이면 미룬다.
//  ⚠ 같은 세대로 두 번 싣지 않는다(sessionStorage) — 스탬프가 어긋난 배포에서 재연결마다 다시 싣는 고리를 막는다.
//  자기 세대 = 이 문서가 실은 terminal.js 의 `?v=`(HTML 스탬퍼가 `/ui/__gen` 과 같은 값을 붙인다 — 2026-10-05 실측 일치).
function myAssetGen(): string {
  try {
    const sc = document.querySelector('script[src*="terminal.js?v="]') as HTMLScriptElement | null;
    return sc ? (new URL(sc.src, location.href).searchParams.get('v') || '') : '';
  } catch (_) { return ''; }
}
const GEN_RELOADED_KEY = 'lively:term-gen-reloaded';
let genAskAt = 0;
export async function reloadIfNewBuild(why: string): Promise<void> {
  const mine = myAssetGen();
  if (!mine || Date.now() - genAskAt < 5000) return;
  genAskAt = Date.now();
  try {
    const r = await fetch(location.pathname.replace(/[^/]*$/, '') + '__gen', { cache: 'no-store', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);   // 오류 응답엔 세대가 없다 — 그대로 둔다
    const v = j && typeof j.v === 'string' ? j.v : '';
    if (!v || v === mine) return;
    let tried = '';
    try { tried = sessionStorage.getItem(GEN_RELOADED_KEY) || ''; } catch (_) { /* noop */ }
    if (tried === v) return;                                   // 이미 이 세대로 한 번 실었다 — 고리 금지
    if (term && term.hasSelection && term.hasSelection()) return;   // 복사하려고 고르는 중
    //  #6458 — 폰 입력 줄 · 검색 칸에 쓰는 중이면 미룬다. 글은 남지만(MDRAFT_KEY) 다시 싣는 순간 자판이 내려간다. 다음 재연결 · 다시 보일 때 또 묻는다.
    if (typingInFrame()) return;
    try { sessionStorage.setItem(GEN_RELOADED_KEY, v); } catch (_) { /* noop */ }
    dlog('gen', why + '. 새 버전 ' + mine + ' → ' + v + ' · 다시 싣는다');
    location.reload();
  } catch (_) { /* 못 물었다 — 다음 기회에 */ }
}

function setupEmbedBridge() {
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== location.origin || ev.source !== window.parent) return;
    const m: any = ev.data;
    //  #4530 — 셸이 통합검색을 닫았다(이 프레임이 Alt+K · ⌘K 로 열어 달라고 부탁했던 것). 입력은 다시 터미널로 —
    //   종전엔 Esc 로 닫으면 초점이 셸 문서에 남아 터미널을 다시 눌러야 쳐졌다.
    if (m && m.type === OMNI_CLOSED_MSG) { try { term.focus(); } catch (_) { /* 아직 안 떴다 */ } return; }
    if (!m || m.type !== 'lively-term') return;
    if (m.cmd === 'reconnect') softReconnect();
    else if (m.cmd === 'settings') openSettings();
    else if (m.cmd === 'help') openHelp();
    else if (m.cmd === 'prompts') openMyPrompts();
    else if (m.cmd === 'focus') { try { term.focus(); } catch (_) { /* 아직 안 떴다 */ } }
    //  세션이 사이드바 위 카드가 됐다/풀렸다(v2/side-card.ts) — 바탕을 비우거나 되돌린다.
    else if (m.cmd === 'glass') { setGlass(m.on === true); glassIdle = m.on === true && m.idle === true; }
    //  #4135 곁칸 «프로젝트» 앱의 [본문 넣기] — 입력칸에 **붙여넣기만** 한다(Enter 없음). 여러 줄은 pasteText 가 bracketed paste 로 감싼다.
    else if (m.cmd === 'paste' && typeof m.text === 'string') { pasteText(m.text); try { term.focus(); } catch (_) { /* 아직 안 떴다 */ } }
  });
  const post = () => {
    try {
      window.parent.postMessage({ type: 'lively-term-status', text: statusEl.textContent || '',
        cls: String(statusEl.className || '').replace('status', '').trim() }, location.origin);
    } catch (_) { /* 부모가 없거나 닫혔다 */ }
    askTick?.();   // #6787 연결 상태가 바뀌었다 — 끊겼으면 «모른다» 로 바꿔 알린다
  };
  try { new MutationObserver(post).observe(statusEl, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] }); } catch (_) { /* 미지원 — 첫 값만 */ }
  post();
}

/**
 * #4695 T5 — 이 창이 **세션 화면 밖에서** 열렸으면(격자 보기 public/terminal-grid.html · 주소로 직접 연 창) 스스로 «보는 중» 도장을 찍는다.
 *  하네스 종료 규칙은 «아무도 안 보는» 세션만 끄는데, 그 «보는 중» 의 출처는 웹 셸의 도장(web/v2/main.ts markViewedSessionSeen)뿐이었다.
 *  그래서 이 창으로만 보는 세션은 보는 중인데도 «안 봄» 으로 읽혀 꺼질 수 있었다. 세션 화면 안의 액자(embed=1)는 바깥 셸이 이미 찍는다 — 두 번 찍지 않는다.
 *  주기·규칙은 셸과 같다: 보이는 동안 15초마다(8초 틱에 얹는다) · 숨은 창은 안 찍는다 · 창을 닫을 때 떠남(/leave)을 알린다.
 *  실패는 삼킨다 — 못 찍은 최악의 결과는 «보는 중» 이 TTL(45초) 뒤 풀리는 것이고, 그건 이 변경 전과 같다.
 */
function startSeenStamp(): void {
  const SEEN_EVERY_MS = 15_000;
  let sentAt = 0;
  const post = (suffix: string, keepalive = false): Promise<unknown> =>
    fetchAuth(sUrl(suffix), Object.assign({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, keepalive ? { keepalive: true } : {}));
  const tick = (): void => {
    if (document.hidden) return;
    const now = Date.now();
    if (now - sentAt < SEEN_EVERY_MS) return;
    sentAt = now;
    void post('/seen').catch(() => { sentAt = 0; });   // 못 찍었으면 다음 틱에 다시
  };
  tick();
  setInterval(tick, 8_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { sentAt = 0; tick(); } });
  window.addEventListener('pagehide', () => { void post('/leave', true).catch(() => { /* 비치명 — TTL 이 늦게라도 걷는다 */ }); });
}

/**
 * #4794 — 하네스가 **처음 화면을 그렸다**고 세션 화면에 한 번 알린다(lively-term-painted).
 *  세션 화면(web/session-chat.ts termWarm)은 말을 보내 되살린 세션을 열 때 이 액자를 숨긴 채 먼저 붙여 두고,
 *  이 신호가 오면 그때 터미널로 넘긴다. 종전엔 넘긴 뒤 하네스가 뜰 때까지 2~3초 빈 터미널이 보였다(상민님 2026-10-16).
 *  «그렸다» = 보이는 줄에 공백 아닌 글자가 생겼다. 하네스가 뜨기 전 pane 은 비어 있다 — 런처(catalog.ts LAUNCH_STOP_SH)는
 *  정상 길에선 아무것도 안 찍는다. ⚠ 드문 길 하나: 이어 열 대화를 못 찾아 새 대화로 다시 띄울 때(런처 ②)는 안내 한 줄을 먼저 찍는다 —
 *  그땐 그 줄로 넘어가 새 하네스가 그리기 전 잠깐 빈칸이 보인다(종전과 같다).
 *  그 뒤 출력이 멎을 때까지 조금 더 기다린다(firstPaintDelay) — 첫 조각만 그린 화면으로 넘기지 않게.
 *  액자 안(embed=1)에서만 보낸다. 신호를 못 보내면(구 xterm) 세션 화면은 상한(25초) 뒤에야 넘긴다 — 그 경우 터미널이 종전보다 늦게 보인다.
 */
export const FIRST_PAINT_QUIET_MS = 300;
export const FIRST_PAINT_MAX_MS = 1500;
/** 화면에 무언가 그려졌나 — 공백·빈 줄뿐이면 아직 아무것도 안 그린 화면이다. 순수. */
export function screenHasInk(screen: string): boolean {
  return /\S/.test(String(screen || ''));
}
/** 첫 글자를 본 뒤 알리기까지 기다릴 ms — 출력이 quiet 만큼 멎으면, 늦어도 첫 글자부터 max 뒤(스피너처럼 쉬지 않고 다시 그리는 화면). 순수. */
export function firstPaintDelay(firstInkAt: number, now: number, quietMs = FIRST_PAINT_QUIET_MS, maxMs = FIRST_PAINT_MAX_MS): number {
  return Math.max(0, Math.min(quietMs, firstInkAt + maxMs - now));
}
export function watchFirstPaint(): void {
  if (!(EMBED && window.parent !== window)) return;
  let inkAt = 0;
  let sent = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const send = (): void => {
    if (sent) return;
    sent = true;
    try { window.parent.postMessage({ type: 'lively-term-painted', id: SESSION_ID }, location.origin); } catch (_) { /* 부모가 없거나 닫혔다 */ }
  };
  //  출력 한 묶음을 다 풀 때마다(onWriteParsed) 본다 — 그리기(onRender)는 숨은 액자에서 미뤄질 수 있지만 버퍼는 늘 지금이다.
  const onParsed = (): void => {
    if (sent) return;
    if (!inkAt) {
      if (!screenHasInk(autosendReadScreen())) return;
      inkAt = Date.now();
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(send, firstPaintDelay(inkAt, Date.now()));
  };
  try { if (term.onWriteParsed) term.onWriteParsed(onParsed); } catch (_) { /* 구 xterm — 세션 화면이 상한 뒤 넘긴다 */ }
}
/**
 * #6787 — 묻는 창이 떴다 · 닫혔다를 세션 화면에 **바로** 알린다(lively-term-ask).
 *  목록의 «확인 필요» 는 몇 초 간격의 관측이라, 사람이 답을 고른 뒤에도 안내와 주황 점이 한참 남았다(원준 2026-12-23). 이 화면은 그 답을
 *  0.1초 안에 본다. 세션 화면은 이 말로 표시를 끄기만 한다(web/ask-answered.ts).
 *  ⚠ 연결이 끊겼으면 «모른다»(null)다 — 멈춘 화면의 «없다» 가 그 뒤에 뜬 물음을 가리면 안 된다. 다시 붙은 뒤엔 새 출력을 한 번 받아야 말한다.
 */
let askTick: (() => void) | null = null;
export function watchAsk(): void {
  if (!(EMBED && window.parent !== window)) return;
  let said = '', saidAt = 0, heardAt = 0, fresh = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = (): void => {
    timer = null;
    const live = !sessionEnded && ws?.readyState === 1;
    if (!live) fresh = false;
    const now = live && fresh ? readAsk(screenTail(term.rows), TERM_UI.ask) : { state: null, busy: false };
    const key = now.state + (now.busy ? ' busy' : '');
    //  같은 말은 그 뒤에 **새 출력을 받았을 때만**, 5초에 한 번 다시 한다 — 세션 화면은 말이 끊기면 서버 값으로 돌아간다(ASK_HOLD_MS).
    if (key === said && !(now.state && heardAt > saidAt && Date.now() - saidAt >= 5_000)) return;
    said = key; saidAt = Date.now();
    try { window.parent.postMessage({ type: 'lively-term-ask', id: SESSION_ID, state: now.state, busy: now.busy }, location.origin); } catch (_) { /* 부모가 없거나 닫혔다 */ }
  };
  const soon = (): void => { if (!timer) timer = setTimeout(tick, 120); };
  askTick = soon;
  try { if (term.onWriteParsed) term.onWriteParsed(() => { fresh = true; heardAt = Date.now(); soon(); }); } catch (_) { /* 구 xterm — 목록 관측만 남는다(종전) */ }
}
/**
 * #6999 — 로그인이 없거나 끊긴 화면이 떴다 · 입력칸이 떠 있다를 세션 화면에 알린다(lively-term-login).
 *  Codex 는 이것을 대화 기록에 남기지 않아 이 화면만 안다. 세션 화면은 서버에 확인한 뒤에 카드를 세운다(web/session-login-bar.ts).
 */
let loginTick: (() => void) | null = null;
export function watchLogin(): void {
  if (!(EMBED && window.parent !== window)) return;
  let said: LoginSeen | null = null;   // 첫 화면은 무엇이든 알린다 — 세션 화면에 앞 액자의 말이 남아 있을 수 있다
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = (): void => {
    timer = null;
    if (sessionEnded || !TERM_UI.loginLost) return;
    const seen = loginOnScreen(screenTail(term.rows), TERM_UI.loginLost);
    if (seen === said) return;
    said = seen;
    try { window.parent.postMessage({ type: 'lively-term-login', id: SESSION_ID, seen }, location.origin); } catch (_) { /* 부모가 없거나 닫혔다 */ }
  };
  const soon = (): void => { if (!timer) timer = setTimeout(tick, 400); };
  loginTick = soon;
  try { if (term.onWriteParsed) term.onWriteParsed(soon); } catch (_) { /* 구 xterm — 하네스 정보가 왔을 때 한 번만 읽는다 */ }
}
/**
 * #4794 — 이 액자가 지금 사람 눈에 안 보이나. 세션 화면이 숨긴 채 먼저 붙여 둔 액자(36-chat.css .sc-term-warm — visibility:hidden · inert)다.
 *  그런 액자는 붙자마자 제 터미널에 초점을 주면 안 된다 — 사람은 대화창 입력칸에 쓰는 중일 수 있다.
 *  ⚠ inert 만으로는 못 막는다: 액자 안 스크립트의 focus() 는 inert 조상·visibility:hidden 아래에서도 초점을 가져간다
 *   (실측 2026-10-16 Chromium 151, 같은 출처 — 부모의 activeElement 가 액자로 옮겨 갔다). 그래서 여기서 스스로 묻는다.
 *  같은 출처라 frameElement 를 읽을 수 있다. 못 읽으면(다른 출처·단독 창) «보인다» 로 본다 — 종전 동작.
 */
export function frameHiddenNow(): boolean {
  try {
    const fe = window.frameElement as HTMLElement | null;
    if (!fe) return false;
    if (fe.closest('[inert]') || getComputedStyle(fe).visibility === 'hidden') return true;
    //  #6458 — 숨은 탭(셸 .v2-tabpane[hidden] · display:none)의 액자도 숨었다. 크로미움은 그 안의 focus() 를 스스로 막지만
    //   웹킷(아이폰 앱)이 같은지는 장담 못 한다 — 상자가 하나도 없으면(display:none 조상 · 떨어져 나감) 여기서 숨었다고 답한다.
    return typeof fe.getClientRects === 'function' && fe.getClientRects().length === 0;
  } catch (_) { return false; }
}

/** #6458 — 글을 받는 칸인가(자판이 뜨는 칸). readonly · disabled · 글이 아닌 input(단추 · 체크 등)은 아니다. */
function isTypingField(el: Element | null | undefined): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') { const t = el as HTMLTextAreaElement; return !t.readOnly && !t.disabled; }
  if (el.tagName === 'INPUT') {
    const i = el as HTMLInputElement;
    return !i.readOnly && !i.disabled && /^(text|search|email|tel|url|number|password)$/i.test(i.type || 'text');
  }
  return false;
}
/** #6458 — 이 문서 안에서 터미널이 아닌 글칸(폰 입력 줄 · 검색 · 설정 칸)에 쓰는 중인가. xterm 제 글 상자(own)는 «다른 칸» 이 아니다. */
export function typingInFrame(own: Element | null | undefined = term && term.textarea): boolean {
  try {
    const a = document.activeElement;
    return !!a && a !== own && isTypingField(a);
  } catch (_) { return false; }
}
/** #6458 — 같은 출처 부모 문서(셸)의 글칸에 쓰는 중인가 — 대화 입력칸 · 홈의 지시 · 프로젝트 이름 칸.
 *  부모의 초점이 **다른** 액자(다른 세션의 터미널 · 앱)에 있어도 쓰는 중으로 본다 — 그 안은 들여다보지 못한다.
 *  액자 밖(단독 창) · 다른 출처라 못 읽으면 «아니다» — 종전 동작. */
export function typingInParent(): boolean {
  try {
    const fe = window.frameElement as HTMLElement | null;
    if (!fe) return false;
    const pa = fe.ownerDocument.activeElement;
    if (!pa || pa === fe) return false;
    if (pa.tagName === 'IFRAME') return true;
    return isTypingField(pa);
  } catch (_) { return false; }
}
/**
 * #6458 — 연결이 열릴 때(onopen) 터미널에 초점을 줘도 되나. 아이폰 앱에서 «몇 초마다 자판이 내려간다» 의 뿌리가 여기였다:
 *  종전엔 **연결마다**(재연결 포함) term.focus() 를 걸었는데, 폰에서 xterm 의 글 상자는 readonly · inputmode=none 이라
 *  초점이 그리로 가는 순간 iOS 가 자판을 내린다(setTermTextareaReadonly). 롤 · 망 흔들림으로 웹소켓이 다시 붙을 때마다
 *  사람이 쓰던 칸(폰 입력 줄 · 대화 입력칸 · 홈 입력칸)의 초점을 빼앗았다.
 *  · first — 이 문서의 첫 연결이거나 사람이 [화면 복구] 를 눌렀다. 끊겼다 다시 붙는 동안 초점은 제자리에 그대로 있다 — 다시 주면 그 사이
 *    사람이 옮겨 간 칸에서 빼앗는다([[auto-focus-only-on-first-mount-1907]] — 자동 초점은 화면을 처음 세울 때만).
 *  · mobileDock — 폰 입력 줄이 켜져 있으면 xterm 글 상자는 글을 못 받는다. 초점을 줘 봐야 자판만 내린다.
 *  · typing — 사람이 다른 칸에 쓰는 중(typingInFrame · typingInParent).
 *  · glassIdle · hidden — 종전 그대로(비치는 카드 · 숨겨 붙인 액자 · #4794).
 */
export function focusOnOpenOk(s: { first: boolean; glassIdle: boolean; hidden: boolean; mobileDock: boolean; typing: boolean }): boolean {
  return s.first && !s.glassIdle && !s.hidden && !s.mobileDock && !s.typing;
}

export async function boot() {
  const p = prefs();
  scrollSpeed = Math.max(1, Math.min(12, Number(p.scrollSpeed) || 3));
  padGain = Math.max(0.5, Math.min(6, Number(p.padGain) || 3));
  applyChrome(p.theme);
  watchAppTheme();   // #1683 — 앱이 테마를 바꾸면 따라간다(auto 일 때만)
  if (!SESSION_ID) { gate('세션이 지정되지 않았습니다. 세션 목록에서 "열기"로 진입하세요.'); return; }
  if (!window.Terminal || !window.FitAddon) { gate('터미널 라이브러리(xterm) 로드 실패.'); return; }
  // 인증은 '토큰 유무'가 아니라 서버에 물어 확인한다 — 세션 쿠키(웹 로그인)·bearer(에이전트) 모두 /api/ui/me 가 수용.
  //  메인 UI 가 이메일+비번 로그인(세션 쿠키)로 바뀌며 localStorage 토큰이 없는 게 정상이 됐다(옛 토큰 게이트가 오인 차단했다).
  gate('연결 준비 중…');
  //  #5398 — 답이 늦으면 이유를 보여 준다(위 ME_SLOW_MS 머리말). 요청은 끊지 않는다 — 답이 오면 아래가 그대로 이어서 세운다.
  //   로그인 카드는 **인증이 거절됐을 때만**(401 · 403) 띄운다. 끊김 · 서버 오류까지 «로그인이 필요해요» 로 말하면 엉뚱한 일을 시킨다.
  const slow = setTimeout(gateSlow, ME_SLOW_MS);
  let me: Response | null = null;
  try { me = await fetchAuth('/api/ui/me'); }
  catch (_) { me = null; }
  finally { clearTimeout(slow); }
  //  본문은 끝까지 읽어 둔다 — 덜 읽은 응답은 그 연결을 다음 요청에 못 넘긴다(바로 그 연결 한도가 이 자리의 문제다).
  if (me) void me.text().catch(() => '');
  if (!me) { gateUnreachable(); return; }
  if (me.status === 401 || me.status === 403) { gateLogin(); return; }
  if (!me.ok) { gateUnreachable(me.status); return; }

  // 셸 구성
  explorerEl = el('aside', { id: 'explorer' },
    el('div', { class: 'exp-head' }, el('span', { text: '파일' }), el('span', { class: 'spacer' }),
      el('button', { class: 'tbtn', glyph: '＋폴더', title: '새 폴더', onclick: newFolder }),
      el('button', { class: 'tbtn', glyph: '⬆', title: '업로드', onclick: startUpload }),
      el('button', { class: 'tbtn', glyph: '⟳', title: '새로고침', onclick: () => loadDir(curDir) })),
    el('div', { id: 'exp-path', class: 'exp-path' }), el('div', { id: 'exp-list' }));
  statusEl = el('span', { class: 'status', text: '연결 중…' });
  // 제목 = 세션 이름(라벨). URL ?label= 이 있으면 즉시 그 이름, 없으면 '터미널' → loadSessionMeta 가 보정. id 는 tooltip.
  titleEl = el('span', { class: 'title', text: SESSION_LABEL || '터미널', title: SESSION_ID });
  if (SESSION_LABEL) document.title = SESSION_LABEL + ' · Lively';
  // 프로젝트 세션이면 상단에서 그 프로젝트 페이지로 바로 이동 — 초기엔 숨김. loadSessionMeta 가 projectId 를 받으면 링크·표시.
  projectBtnEl = el('a', { class: 'tbtn', href: apiUrl('/ui/'), target: '_blank', rel: 'noopener',
    text: '🗂 프로젝트 페이지', title: '이 세션이 속한 프로젝트 페이지 열기(새 탭)',
    style: 'display:none; text-decoration:none' });
  const toolbar = el('div', { class: 'toolbar' },
    el('button', { class: 'tbtn', glyph: '📁 파일 탐색기', title: '파일 탐색기 열기/닫기 (업로드·다운로드)', onclick: toggleExplorer }),
    projectBtnEl, titleEl,
    el('span', { class: 'spacer' }), statusEl,
    // #1018 로 임시로 숨겼던 버튼을 #1062 에서 되살렸다 — 당시 '제대로 작동하지 않던' 원인은 목록 수집이었다:
    //  서버가 공유 ~/.claude 의 **최신 대화 파일 하나**만 읽어, 멤버 프로필(#1014 이후 세션의 실제 기록 위치)과
    //  같은 폴더의 다른 대화가 통째로 빠졌다. 이제 전부 합쳐 준다(src/terminal-transcript.ts).
    //  '그 위치로 이동'은 여전히 화면 탐색 휴리스틱이라 못 찾을 수 있는데, 그 경우엔 조용히 실패하지 않고 토스트로 알린다.
    //  ⚠ 이 버튼은 그리드 각 셀(iframe=이 페이지)마다 하나씩 있어야 한다 — 그리드 상단 통합검색은 대체재가 아니다.
    el('button', { class: 'tbtn', text: '💬 질문', title: '이 세션에서 AI에게 보낸 모든 질문입니다(다른 사람이 보낸 것 포함). 누르면 그 위치로 이동합니다', onclick: openMyPrompts }),
    el('button', { class: 'tbtn', glyph: '⟳ 화면 복구', title: '화면이 깨지거나 어긋났을 때 재연결로 복구(소프트 새로고침)', onclick: softReconnect }),
    el('button', { class: 'tbtn', glyph: '⚙ 환경 설정', onclick: openSettings }),
    el('button', { class: 'tbtn', text: 'ⓘ 사용법 안내', title: '터미널·단축키 간단 사용법', onclick: openHelp }));
  const host = el('div', { id: 'term-host' });
  termPane = el('div', { class: 'pane active' }, host);
  tabbarEl = el('div', { id: 'tabbar' });
  panesEl = el('div', { id: 'panes' }, termPane);
  const main = EMBED ? el('div', { id: 'main' }, tabbarEl, panesEl) : el('div', { id: 'main' }, toolbar, tabbarEl, panesEl);
  document.getElementById('root').replaceChildren(EMBED ? el('div', { id: 'ws' }, main) : el('div', { id: 'ws' }, explorerEl, main));
  tabs.push({ id: 'term', label: '터미널', pane: termPane, closable: false });
  renderTabbar();
  if (!EMBED) setupDnd();
  setupTermDrop();
  if (EMBED) setupEmbedBridge();
  // #1820 — 메타는 어차피 제목·프로젝트 링크 때문에 받는다. 그 값으로 **붙기 전에** '되살릴 세션인가'를 판정한다
  //  (아래 connectNow 직전에서 await). 여기서 await 하지 않는 이유: 화면 구성·폰트 로드를 1 RTT 만큼 늦추지 않으려고.
  const metaAtBoot = loadSessionMeta();
  void loadUploadDir();   // #6694 — 붙여넣은 그 순간 경로를 넣으려면 폴더를 미리 알아야 한다
  if (!EMBED) startSeenStamp();

  // 이름 라이브 반영 — 다른 탭(프로젝트/세션 매니저)에서 이름을 바꾸면 같은 브라우저 안에선 즉시 받는다.
  try {
    const ch = new BroadcastChannel('lively-terminal');
    ch.onmessage = (ev) => {
      const m = ev.data;
      if (m && m.type === 'session-label' && m.id === SESSION_ID && m.label) setTitle(m.label);
    };
  } catch (_) { /* BroadcastChannel 미지원 — 포커스 복귀/새로고침 시 서버값으로 보정 */ }
  // 폴백 보정 — 이 탭이 다시 보일 때 서버의 현재 이름을 다시 읽는다(BroadcastChannel 미지원·타 브라우저·기기 케이스).
  //  한 창의 탭 전환은 window 'focus' 가 안 뜨고 'visibilitychange' 만 뜨므로 둘 다 건다.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadSessionMeta(); void reloadIfNewBuild('다시 보임'); } });
  window.addEventListener('focus', () => { loadSessionMeta(); });

  // xterm — control mode 에선 tmux 가 화면을 안 그리고 pane 출력을 스트림으로 보내므로 스크롤백을 xterm 이
  //  직접 소유한다(iTerm 처럼). 그래서 scrollback 을 충분히 둔다 → 휠 스크롤이 로컬 버퍼를 직접 오르내리고
  //  resume/재출력이 신선하게 반영(옛 tmux copy-mode 의 '얼어붙은 히스토리' 문제 해소). 옛 줄중복은 우리가
  //  tmux 전체 재그림이 아니라 pane 출력만 받으므로 구조적으로 발생하지 않는다. 렌더러는 WebGL(폴백 Canvas).
  term = new Terminal({
    fontFamily: p.fontFamily, fontSize: p.fontSize, cursorStyle: p.cursorStyle, cursorBlink: true,
    theme: themeFor(p.theme), allowTransparency: glassOn, scrollback: 10000, allowProposedApi: true,
    minimumContrastRatio: minContrast(p.theme),
    // OSC 8 하이퍼링크(#1541) — TUI(claude 등)가 표시 텍스트와 별개의 URI 를 심는 형식. 핸들러가 없으면 xterm 은
    //  아무것도 안 한다(죽은 링크). 열기 규칙은 한 곳(openLinkFromTerminal) — 트래킹 pane 에선 클릭이 pty 로 가서
    //  이 핸들러까지 안 오는 경우가 있는데, 그 축은 아래 캡처 경로(urlAtColumn)가 표시 텍스트로 커버한다.
    linkHandler: { activate: (_e: MouseEvent, uri: string) => openLinkFromTerminal(uri) },
    // tmux mouse on 이라도 선택할 수 있게: macOS 는 Option+드래그(iTerm 습관), 공통으로 Shift+드래그.
    //  rightClickSelectsWord 는 끈다(#3778 원준님 실측): 우클릭은 우리 메뉴의 것인데 xterm 이 contextmenu 에서 커서 밑
    //  단어로 선택을 갈아 끼워, 여러 줄 드래그 뒤 단어 위에서 우클릭하면 [복사 3자]처럼 그 단어만 잡혔다.
    macOptionClickForcesSelection: true, rightClickSelectsWord: false,
  });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // 터미널 속 URL 을 클릭 가능하게(#1541) — 종전엔 애드온이 없어 하네스(claude)가 찍은 링크가 그냥 색칠된 글자였다
  //  (xterm 은 캔버스에 그려 DOM 앵커가 없다 — 사람은 "링크인데 안 눌린다"로 본다). 열기 규칙 openLinkFromTerminal.
  //  CDN 로드 실패 시 조용히 종전 동작(클릭 불가) — 링크는 편의지 전제가 아니다.
  // ★ 호버 밑줄은 **우리 판정**으로 긋는다(#4083 원준님 «여전히 밑줄 쳐지는 건 한 줄밖에 없는데?»). 애드온의 제공자는 한 행씩,
  //  그것도 터미널 자동 줄바꿈(isWrapped)만 이어 보므로, Claude 가 제 손으로 끊은 두세 줄짜리 링크는 **첫 조각에만** 밑줄이
  //  그어졌다(클릭·복사는 캡처 경로라 이미 전체를 잡는데, 사람은 밑줄 그어진 데까지만 링크로 읽는다).
  //  일반 텍스트 링크는 이 제공자 하나로 판정한다. xterm 이 맡는 OSC 8 링크는 Terminal 의 linkHandler 로 연다.
  //  xterm 규약: y 는 버퍼 절대 줄(1-기준) · 범위 end.x 는 **포함**(spanToRange 머리말).
  try {
    term.registerLinkProvider({
      provideLinks: (y: number, cb: (links: any[] | undefined) => void): void => {
        const draw = (): void => {
          let links: any[] | undefined;
          try {
            const w = readRows(y - 1);
            const spans = w ? urlSpansAt(w.rows, w.soft, w.at, term.cols) : [];
            links = spans.map((sp) => ({
              range: spanToRange(sp, w!.from), text: sp.url,
              activate: (e: MouseEvent) => { e.preventDefault(); openLinkFromTerminal(sp.url); },
            }));
            if (!links.length) links = undefined;
          } catch (_) { links = undefined; }   // 한 번의 실패가 호버를 영영 죽이지 않게
          cb(links);
        };
        //  지식 이름 후보(#4562)는 서버에 물어본 뒤에 긋는다 — 처음 한 번만 기다리고, 그 뒤엔 기억으로 곧바로.
        let ask: string[] = [];
        try {   // 잇는 행(긴 이름이 두 행으로 잘린 것)까지 본다 — 밑줄 판정(urlSpansAt)과 같은 글
          const w = readRows(y - 1);
          ask = w ? knowledgeCandidates(joinRows(w.rows, w.soft, w.at, term.cols).text).flatMap((c) => c.names.map((x) => x.name)) : [];
        } catch (_) { ask = []; }
        if (!ask.some(knowledgeNeedsAsk)) { draw(); return; }
        learnKnowledge(ask).catch(() => { /* 묻기가 깨져도 밑줄은 긋는다 */ }).finally(draw);
      },
    });
  } catch (_) { /* 제공자 등록 실패 시에도 캡처 경로의 링크 열기는 남는다 */ }
  if (TERM_UI.harness === 'codex') applyChrome(p.theme);
  term.open(host);
  quietXtermLinkUnderlines(term);   // #5650 xterm 의 OSC 8 점선·호버 밑줄 대신 라이블리 밑줄 하나
  wireLinkUnderlines();   // #5650 열리는 링크는 파란 글자 + 실선 밑줄
  dropScrollbarGutter(term);   // #5858 — 오른쪽 막대 자리(15px)까지 칸으로 채운다. 첫 맞춤(applyFit)보다 먼저여야 한다(막대 폭은 open 때 잰다)
  wireTermCtxMenu(host);   // #3784 — 우클릭 메뉴(복사·붙여넣기·전체 선택·주소 열기·화면 지우기·글자 크기·설정)
  try { wireInputSelection(host); } catch (_) { /* noop */ } // 입력줄 선택 표시(#3778) · 입력칸 선택(#4406) · 마우스
  // 휠 폴백 래치 끊기(#1943 후속 — wheelResyncAction 머리말). 관측만 하고 이벤트는 건드리지 않는다(passive).
  //  xterm 의 휠 처리보다 먼저 보도록 capture 로 단다 — 판정은 이 시점의 버퍼·모드로 한다.
  let lastWheelProbeAt = 0;
  try {
    host.addEventListener('wheel', () => {
      let mouseMode = 'none', alt = false;
      try { mouseMode = (term.modes && term.modes.mouseTrackingMode) || 'none'; } catch (_) { /* noop */ }
      try { alt = !!(term.buffer && term.buffer.active && term.buffer.active.type === 'alternate'); } catch (_) { /* noop */ }
      if (wheelResyncAction({ alt, mouseMode, sinceProbe: Date.now() - lastWheelProbeAt }) !== 'probe') return;
      lastWheelProbeAt = Date.now();
      dlog('mouse', '전체 화면에서 휠 입력(마우스 트래킹 꺼짐) → 상태 재질의');
      try { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ }
    }, { passive: true, capture: true });
  } catch (_) { /* noop */ }
  // 클릭으로 링크 열기(#1541) — 두 경로를 캡처 단계에서 가로채 **클라이언트가** 연다(urlAtColumn 머리말).
  //  ⚠ 실측: 트래킹 pane(claude TUI)에선 클릭이 pty 로 릴레이돼 web-links(맨클릭)가 못 받고, TUI 자신의 링크
  //   확인창이 뜨며, OK 는 서버 안 open(1) — 게이트웨이 박스엔 브라우저가 없어 사용자에겐 무반응(구조적).
  //  경로 ① modifier(Cmd/Ctrl)+클릭 — 트래킹 여부 무관, 항상 우리가 연다(iTerm·VSCode 습관).
  //  경로 ② **URL 글자 위** 맨클릭 — 트래킹 pane 에서만. URL 밖 맨클릭은 종전대로 TUI 로(선택지 클릭 등
  //   TUI 의 정당한 마우스 입력을 죽이지 않는다). 게이트웨이 세션에선 TUI 링크 열기가 어차피 무반응이라 순이득.
  //   비트래킹(셸) pane 의 맨클릭은 web-links 가 이미 처리하고, 드래그 선택을 지켜야 하므로 안 가로챈다.
  //  판정은 mousedown 에서 한다 — press 가 pty 로 새면 TUI 확인창이 그대로 뜬다. down/up/click 세 이벤트를
  //  한 판정(pendingLink)으로 함께 삼킨다.
  const linkAtEvent = (ev: MouseEvent): string | null => linkAtPoint(host, ev.clientX, ev.clientY);
  const mouseTracked = (): boolean => { try { const m = term?.modes?.mouseTrackingMode; return !!m && m !== 'none'; } catch { return false; } };
  let pendingLink: string | null = null;
  host.addEventListener('mousedown', (ev: MouseEvent) => {
    if (ev.button !== 0) { pendingLink = null; return; }
    const wantsLink = (ev.metaKey || ev.ctrlKey) || mouseTracked();
    pendingLink = wantsLink ? linkAtEvent(ev) : null;
    pendingLink = bareClickLink(pendingLink, ev.metaKey || ev.ctrlKey);   // #4562 세션 상대 경로는 ⌘/Ctrl 로만
    // modifier 클릭은 URL 밖이어도 삼킨다(pty 로 새면 TUI 가 press 를 받는다) — 맨클릭은 URL 위일 때만.
    if (pendingLink || (ev.metaKey || ev.ctrlKey)) { ev.stopPropagation(); ev.preventDefault(); }
  }, true);
  host.addEventListener('mouseup', (ev: MouseEvent) => {
    if (pendingLink || ((ev.metaKey || ev.ctrlKey) && ev.button === 0)) { ev.stopPropagation(); ev.preventDefault(); }
  }, true);
  host.addEventListener('click', (ev: MouseEvent) => {
    if (!pendingLink) return;
    ev.stopPropagation(); ev.preventDefault();
    // down 과 다른 자리에서 뗐으면(드래그) 열지 않는다 — click 좌표로 같은 URL 인지 한 번 더 확인.
    const url = linkAtEvent(ev);
    if (url && url === pendingLink) openLinkFromTerminal(url);
    pendingLink = null;
  }, true);
  loadRenderer();
  loadTermFonts();        // 웹폰트 다운로드를 즉시 시작(WS 핸드셰이크와 병렬) — onopen 의 재측정이 빨리 확정되도록
  setupClipboard();
  setupPaste();
  setupWheel();
  setupTouch();           // 모바일 터치 스와이프 스크롤(#585)
  setupQuestionBar(termPane);
  setupMobileDock(main);  // 모바일 입력 바 — 보이는 입력칸에서 네이티브 IME 로 쓰고 한 번에 보낸다(#1719 폰 자모 분해·중복·복붙 불가)
  setupViewportFit();     // 소프트 키보드가 뜨면 보이는 높이에 맞춰 다시 fit
  setupOscClipboard();    // 앱 OSC52 복사 신호 → 맥북 클립보드에 조용히 씀 (#972 · #252 방식 복원, 배너 없음)
  setupTextareaHygiene(); // 히든 textarea 잔류물 유휴 청소 — '키만 눌러도 특정 문자열 입력' 근본 차단(#1117 버그A)
  setupImeTrace();        // 조합 이벤트·전송 바이트 트레이스 — 사파리 한글 깨짐(선재 버그) 규명용(#1117)
  setupWebkitImeAdapter(); // 사파리 무조합이벤트 IME 어댑터 — 음절 확정 시점 단일 전송(#1300)
  applyFit();
  window.addEventListener('resize', doResize);
  // window.resize 만으로는 '호스트가 0→풀사이즈로 처음 레이아웃되는 순간'을 못 잡는다(창은 리사이즈된 적
  //  없으므로). 그 타이밍에 fit 이 한 번 작게 잡히면 80x24 기본으로 굳어 화면을 안 채운다 → 호스트를
  //  ResizeObserver 로 직접 감시해 초기 사이징·탐색기 폭변화까지 모두 재맞춤(observe 시 1회 즉시 발화).
  try { if (window.ResizeObserver) { const ro = new ResizeObserver(doResize); ro.observe(host); } } catch (_) { /* noop */ }

  // 입력 핸들러는 '한 번만' 등록(재연결마다 붙이면 키 입력이 중복 전송됨). 본체는 handleTermData(최상위) —
  //  회귀 테스트가 실제 배선 그대로 직접 호출할 수 있게 분리(#1117). userTyped(#1059)·드리프트 가드(#1302)도 본체에.
  term.onData(handleTermData);
  watchAsk();          // #6787 — 묻는 창이 떴다 · 닫혔다를 세션 화면에 바로 알린다
  watchLogin();        // #6999 — 로그인이 없거나 끊긴 것을 세션 화면에 알린다
  watchFirstPaint();   // #4794 — 액자 안이면 하네스가 처음 그린 순간을 세션 화면에 알린다(그때 터미널로 넘긴다)
  // 탭이 백그라운드→포그라운드로 돌아올 때: 끊겨 있으면 재연결, 연결돼 있으면 '이 탭'으로 창 크기를 다시 요구한다.
  //  서버는 window-size latest 라, 지금 보는 탭이 refresh-client 를 보내 '최근 활동'이 되면 pane 이 이 탭 크기로
  //  맞춰져 깨짐이 풀린다(다른 탭·잔존 연결이 더 큰 pane 을 잡고 있던 경우의 #252 증상 회복). forceRedraw =
  //  fit + refresh-client 재전송 + (control) 재캡처 → 크기 재요구와 깨끗한 재그림을 한 번에.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!ws || ws.readyState >= 2) { reconnectDelay = 1000; connectNow(); }
    else if (ws.readyState === 1) forceRedraw();
  });
  // 다른 브라우저 창에서 이 창으로 전환(같은 창 탭전환은 visibilitychange, 창 전환은 focus)될 때도 동일하게 크기 재요구.
  window.addEventListener('focus', () => { if (ws && ws.readyState === 1) forceRedraw(); });

  // ★ #1820 — 붙기 전에 '이 세션이 지금 살아 있나'를 본다. 되살릴 세션이면 WS 를 아예 안 붙이고 복원으로 간다.
  if (await maybeRestoreOnOpen(await metaAtBoot)) return;
  connectNow();
}

// 페이지가 뜰 때의 복원 게이트 (#1820) — WS 를 붙이기 **전에** 판정한다. 반환 true = 복원 경로로 넘어갔다(연결 안 함).
//  왜 4410 을 기다리지 않나: ① 없는 세션에 붙는 왕복(티켓 발급 → WS 핸드셰이크 → tmux 확답)이 통째로 낭비고
//   ② 그 사이 '연결 중…' → '연결 실패' 가 번쩍여 사용자는 그걸 **오류**로 읽는다("열었더니 세션이 안 뜨고
//   오류가 난다" — #1820 신고 문구 그대로다). 메타는 어차피 제목 때문에 받으므로 추가 요청이 없다.
//  4410 뒤의 onSessionGone 은 그대로 남는다 — 붙어 있다가 죽는 경우(재부팅·회수)는 여기서 못 잡는다.
async function maybeRestoreOnOpen(meta) {
  if (!meta || !meta.restorable) return false;          // 살아 있다(또는 판정 근거 없음) — 종전대로 붙는다
  restoreTried = true;                                  // 이 화면의 복원 시도는 여기서 소진(4410 경로와 이중 실행 금지)
  //  #4783 — 세션 화면 안의 액자는 끝난 세션에 대해 **정하지 않는다** — 이어졌으면 옮기고, 아니면 사실만 셸에 넘긴다(handOffToShell 머리말).
  if (embeddedInShell()) { if (meta.movedTo) goToMoved(meta.movedTo); else handOffToShell(meta); return true; }
  // 방금 연 화면이라 '이 탭에서 조작함'(typed)은 언제나 false 다 — 그래서 판정표의 ask 행은 여기서 나오지 않는다.
  const mode = goneMode(meta, !!NODE_ID, RESTORED, false);
  if (mode === 'moved') { goToMoved(meta.movedTo); return true; }   // #2231 — 이어진 세션으로 옮긴다
  if (mode === 'notowner') {
    endSession({ info: true, icon: '↻', title: '이 세션은 멈춰 있습니다.',
      body: '세션을 만든 사람만 다시 열 수 있습니다. 아래 마지막 화면은 읽고 복사할 수 있습니다.' });
    return true;
  }
  if (mode === 'loop') {
    endSession({ info: true, icon: '↻', title: '세션을 열었지만 곧 다시 종료됐습니다.',
      body: '이어받을 대화를 찾지 못했을 수 있습니다(예: 그 대화 기록이 이 폴더에 없음). 아래 버튼을 누르면 대화 목록에서 직접 고를 수 있습니다.',
      restoreBtn: true, restoreLabel: '대화 목록에서 고르기' });
    return true;
  }
  if (mode !== 'auto') return false;                    // 'end'·'ask' — 여기서 날 수 없는 값. 나면 종전 경로로.
  if (handOffToShell(meta)) return true;
  startRestore(meta);
  return true;
}
/** 세션 화면(v2) 안에 실린 액자인가 — 끝난 세션의 처리를 부모(셸)에게 넘기는 조건(#1820 · #4783). */
function embeddedInShell() { return EMBED && window.parent !== window; }
/**
 * 끝난 판의 **사실**만 추린다(순수, #4783) — 셸이 대화창의 안내 문구를 고르고, 단독 창이 끝 배너의 말을 고르는 재료.
 *  메타(GET …/sessions/:id)가 실어 온 것만 옮긴다 — 여기서 «누가 끝냈다» 를 단정하지 않는다(판정은 받는 쪽 한 곳).
 */
export function endFactsOf(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const n = m.endNote && typeof m.endNote === 'object' ? m.endNote : null;
  return {
    exitedByUser: !!m.exitedByUser,
    oomKilled: !!m.oomKilled,
    endWhy: n && typeof n.why === 'string' ? n.why : '',
    endCode: n && typeof n.code === 'number' ? n.code : null,
    stopWhy: typeof m.stopWhy === 'string' ? m.stopWhy : '',
  };
}
/**
 * 세션 화면(v2) 안의 프레임이면 **끝난 세션의 처리를 부모(셸)에게 넘긴다**. 반환 true = 넘겼다.
 *
 * 여기서 되살려 location 을 갈아타면 셸 주소(#/s/<옛 id>)·탭 제목·사이드바는 옛 세션 그대로인데 **프레임만
 *  새 세션**인 어긋난 화면이 된다 — #1808 에서 실제로 났던 사고다. 셸이 받으면 주소까지 함께 옮긴다.
 *  부모가 없거나(직접 embed URL로 열었거나) 안 듣더라도 사용자는 배너의 버튼으로 직접 되살릴 수 있다.
 * ★ #4783 — **되살릴 때만이 아니라 언제나** 넘긴다. 종전엔 «되살릴 세션»(auto)만 넘기고 나머지(방금 끝남 · 남의 세션 · 곧 다시 끝남 ·
 *  그냥 끝남)는 이 액자가 제 배너를 띄우고 입력을 막은 채 머물렀다 — 셸은 신호를 못 받아 액자를 못 걷었고(셸은 액자가 알려 와야
 *  걷는다 — #3847), 사람은 그 세션에 돌아올 때마다 **조작할 수 없는 터미널**을 봤다(상민님 2026-10-16 신고). 무엇을 보여 줄지는 셸이
 *  정한다 — 셸은 내 세션을 보기만 해서는 안 되살리고(#2439) 말을 걸면 이어 연다. «직접 끝낸 세션을 멋대로 안 살린다» 는 그대로다.
 */
function handOffToShell(meta) {
  if (!embeddedInShell()) return false;
  const restorable = !!(meta && meta.restorable);
  const canRestore = !!(meta && meta.canRestore);
  try {
    window.parent.postMessage({ type: 'lively-term-gone', id: SESSION_ID, restorable, canRestore, end: endFactsOf(meta) }, location.origin);
  } catch (_) { /* 부모가 없거나 닫혔다 */ }
  sessionEnded = true;
  try { term.options.disableStdin = true; } catch (_) { /* noop */ }
  //  ⚠ #3847 — «이어서 열고 있습니다» 라고 단정하지 않는다. 셸은 **일부러 기다리기도** 한다(#2439 «보기만
  //   해서는 안 되살린다» · 자동복원 연쇄 상한). 그때 이 배너만 남으면 사람은 오지 않을 «잠시만요» 를 계속 본다.
  //   지금 셸은 이 신호를 받으면 액자를 걷고 대화 화면으로 내려앉으므로(session-chat dropTermFrame) 이 배너는
  //   그 사이 잠깐이거나, 신호를 못 받는 옛 셸에서만 남는다 — 그 경우에도 읽고 누를 수 있는 정확한 말이어야 한다.
  if (restorable && canRestore) showEndedBar({ info: true, icon: '↻', title: '멈춰 있는 세션입니다.', body: '대화는 그대로 남아 있습니다. 아래에서 계속할 수 있습니다.', restoreBtn: true, restoreLabel: '여기서 이어서 열기' });
  else if (restorable) showEndedBar({ info: true, icon: '↻', title: '멈춰 있는 세션입니다.', body: '세션을 만든 사람만 다시 열 수 있습니다.' });
  else showEndedBar({});
  return true;
}
/**
 * #2231 — **이미 이어진 세션으로 옮긴다.** 되살리는 것이 아니라 자리를 옮기는 것이다(새 세션은 이미 돌고 있다).
 *
 *  셸 안의 프레임이면 위 handOffToShell 과 같은 이유로 **셸에게 넘긴다** — 프레임만 새 세션으로 갈아타면
 *  주소·탭 제목·사이드바가 옛 세션 그대로인 어긋난 화면이 된다(#1808). 단독 탭이면 이 페이지가 직접 옮긴다.
 *  ⚠ `restored=1` 을 붙인다 — 옮겨 간 그 세션이 또 죽어 있어도 자동 복원이 다시 돌지 않게(루프 차단, goneMode).
 */
function goToMoved(movedTo) {
  const to = String(movedTo || '');
  if (!to || to === SESSION_ID) return;                 // 자기 자신으로는 안 옮긴다(무한 새로고침 방지)
  sessionEnded = true;
  try { if (ws && ws.readyState <= 1) ws.close(); } catch (_) { /* noop */ }
  if (EMBED && window.parent !== window) {
    try { window.parent.postMessage({ type: 'lively-term-gone', id: SESSION_ID, movedTo: to }, location.origin); } catch (_) { /* 부모가 없거나 닫혔다 */ }
    showEndedBar({ info: true, icon: '↻', title: '이 세션은 이미 다른 세션으로 이어졌습니다.', body: '이어진 세션으로 옮기고 있습니다.' });
    return;
  }
  //  ⚠ 노드 좌표(&node=)를 그대로 이고 간다 — 복원은 **같은 노드**에 릴레이되므로 이어진 세션도 그 노드에 있다.
  //   빠뜨리면 새 주소가 게이트웨이 박스를 뒤지다 4410(그런 세션 없음) → 종료 배너로 끝난다(#1791 과 같은 함정).
  location.replace(apiUrl('/ui/terminal.html?session=') + encodeURIComponent(to) + '&restored=1' + (EMBED ? '&embed=1' : '') + nodeQ('&'));   // #3847 — 액자면 액자인 채로 옮긴다(크롬 이중 표시 방지)
}

/** 이 화면에서 복원을 실행한다 — 진행 배너를 띄우고 재연결 스케줄러를 세운 뒤 POST /restore. */
function startRestore(meta) {
  // ⚠ sessionEnded 를 먼저 세운다 — ws.close() 의 onclose 가 재연결 스케줄러를 깨우면 복원 중에 죽은 id 로
  //  계속 재접속을 시도한다(scheduleReconnect 의 유일한 정지 조건이 이 플래그).
  sessionEnded = true;
  try { term.options.disableStdin = true; term.blur(); } catch (_) { /* noop */ }
  try { statusEl.textContent = '이어서 여는 중…'; statusEl.className = 'status'; } catch (_) { /* noop */ }
  showRestoringBanner(meta);
  restoreThisSession();
}
// ── 링크 색·코드 색(#5650) ─────────────────────────────────────────────────────────────
//  원준 2026-11-25 «색은 왜 저렇게 애매하지 · 밑줄 이상하고 안 이쁘고 · 파란색이라 눌릴 것 같은데 안 눌림».
//   실측(tmux capture -e, Claude Code · --settings theme): 백틱 코드는 256색 105번(라이트)·153번(다크) — 둘 다 파랑 계열이라
//   «파란데 링크 아님» 이 됐다. 링크(URL)는 ANSI 파랑(34)에 OSC 8 을 심어 찍고, xterm 은 OSC 8 칸에 회색 점선 밑줄을 긋는다 —
//   라이블리 밑줄과 겹쳐 두 줄이 됐다. 경로는 하네스가 아무 색도 안 칠해 까만 글자였다.
//   규칙을 하나로: **파란 글자 + 밑줄 = 누르면 열림.** 링크 칸은 겹(블렌드)으로 글자를 파랗게 물들이고 실선 밑줄 하나를 긋는다.
//   하네스의 코드 색(105·153)은 파랑이 아닌 색으로 바꾼다(대화 화면의 --tui-code 와 같은 값).
/** 바탕색 → [r,g,b]. 읽지 못하면 흰색. `#rgb` · `#rrggbb(aa)` · `rgb(a)(…)`(알파는 버린다 — 비침 판도 같은 색으로 본다). */
export function bgRgb(bg: string): [number, number, number] {
  const s = String(bg || '').trim();
  let m: RegExpExecArray | null;
  if ((m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s))) { const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s))) return [parseInt(m[1] + m[1], 16), parseInt(m[2] + m[2], 16), parseInt(m[3] + m[3], 16)];
  if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s))) return [+m[1], +m[2], +m[3]];
  return [255, 255, 255];
}
export function bgIsDark(bg: string): boolean {
  const [r, g, b] = bgRgb(bg);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
}
export const LINK_BLUE = { light: '#2563EB', dark: '#60A5FA' };
export const CODE_COLOR = { light: '#A04F12', dark: '#E7A36B' };
/** (순수 — 테스트 대상) 링크 칸에 얹을 겹 — [블렌드, 색] 을 아래에서 위로. **바탕은 그대로 두고 글자만** 파랗게(실측: 헤드리스 크롬
 *   스크린샷 2026-11-25 — 까만·흰·ANSI 파랑·코드 색·흐린 회색 글자를 각각 깔고 비교).
 *   밝은 판 = 회색으로 채도를 걷고(saturation) 파랑과 밝은 쪽(lighten) — 흰 바탕은 그대로, 글자는 파랑.
 *   어두운 판 = 바탕과의 차(difference)로 바탕을 검정으로 → 채도 걷기 → 회색을 흰색까지 끌어올림(color-dodge · 검정은 검정)
 *    → 파랑을 곱함(multiply · 흰 글자 = 파랑) → 바탕색과 밝은 쪽(lighten · 검정 = 바탕). 더 짧은 길은 실측으로 버렸다:
 *    color 하나 = 흰 글자가 흰 채 · darken 하나 = 코드 색 글자가 초록 · multiply·color = 바탕에 남색 띠. */
export function linkTint(bg: string, linkColor?: string): { dark: boolean; blue: string; layers: Array<[string, string]> } {
  const dark = bgIsDark(bg);
  const blue = linkColor || (dark ? LINK_BLUE.dark : LINK_BLUE.light);
  //  비침(바탕 알파 0 — 카드 뒤가 비친다): 겹이 섞일 바탕이 없어 겹 색이 그대로 칠해진다(리뷰 지적 — 링크마다 색 상자). 밑줄만.
  if (/^rgba\([^)]*,\s*0(?:\.0*)?\s*\)$/i.test(String(bg || '').trim()) || /^#[0-9a-f]{6}00$/i.test(String(bg || '').trim())) {
    return { dark, blue, layers: [] };
  }
  if (!dark) return { dark, blue, layers: [['saturation', '#808080'], ['lighten', blue]] };
  const hex = '#' + bgRgb(bg).map((x) => x.toString(16).padStart(2, '0')).join('');
  return { dark, blue, layers: [['difference', hex], ['saturation', '#808080'], ['color-dodge', '#999999'], ['multiply', blue], ['lighten', hex]] };
}
/** (순수 — 테스트 대상) 같은 행의 겹치는·맞닿는 조각을 하나로 — 글자로 찾은 URL 과 OSC 8 로 찾은 같은 URL 이 두 번 칠해지지 않게
 *  (겹이 두 번이면 어두운 판 5겹은 색이 틀어지고 반투명 밑줄은 진해진다 — 리뷰 지적). */
export function mergeSegs(segs: Array<{ row: number; c0: number; c1: number }>): Array<{ row: number; c0: number; c1: number }> {
  const sorted = segs.filter((g) => g.c1 > g.c0).slice().sort((a, b) => a.row - b.row || a.c0 - b.c0);
  const out: Array<{ row: number; c0: number; c1: number }> = [];
  for (const g of sorted) {
    const last = out[out.length - 1];
    if (last && last.row === g.row && g.c0 <= last.c1) last.c1 = Math.max(last.c1, g.c1);
    else out.push({ row: g.row, c0: g.c0, c1: g.c1 });
  }
  return out;
}
/** (순수 — 테스트 대상) 하네스의 코드 색(256색 105 · 153)을 파랑이 아닌 코드 색으로 바꾼 테마 사본. */
export function withCodeColor<T extends { background?: string }>(th: T): T & { extendedAnsi: string[] } {
  const dark = bgIsDark(String(th.background || ''));
  const cx = codexTheme(dark);
  const c = Object.is(th, cx) ? cx.green : dark ? CODE_COLOR.dark : CODE_COLOR.light;
  const ext: string[] = [];
  ext[105 - 16] = c; ext[153 - 16] = c;
  return Object.assign({}, th, { extendedAnsi: ext });
}
/** xterm 이 스스로 긋는 링크 밑줄을 끈다 — OSC 8 칸의 점선(늘) · 링크 위 호버 실선. 라이블리가 링크마다 실선 하나를 긋는다.
 *  xterm 5.5(public/vendor/xterm — 판 고정) 내부를 고친다: ExtendedAttrs 의 underlineStyle·ext 가 urlId 면 5(점선)를 돌려주는 것,
 *  Linkifier 의 _fireUnderlineEvent. 모양이 다르면(판이 바뀜) 손대지 않는다 — 점선이 돌아올 뿐 링크는 그대로 열린다. */
export function quietXtermLinkUnderlines(t: any): boolean {
  let ok = false;
  try {
    const ex = t && t._core && t._core._inputHandler && t._core._inputHandler._curAttrData && t._core._inputHandler._curAttrData.extended;
    const p = ex && Object.getPrototypeOf(ex);
    const us = p && Object.getOwnPropertyDescriptor(p, 'underlineStyle');
    const xt = p && Object.getOwnPropertyDescriptor(p, 'ext');
    if (us && xt && us.get && xt.get && /_urlId\?5:\(469762048&this\._ext\)>>26/.test(String(us.get)) && /_urlId/.test(String(xt.get))) {
      Object.defineProperty(p, 'underlineStyle', { get(this: any) { return (469762048 & this._ext) >> 26; }, set: us.set, configurable: true });
      Object.defineProperty(p, 'ext', { get(this: any) { return this._ext; }, set: xt.set, configurable: true });
      ok = true;
    }
  } catch (_) { /* 판이 다르다 */ }
  try {
    const lk = t && t._core && t._core.linkifier;
    if (lk && typeof lk._fireUnderlineEvent === 'function') lk._fireUnderlineEvent = (): void => { /* 라이블리 밑줄이 늘 있다 */ };
  } catch (_) { /* noop */ }
  return ok;
}

// 게이트웨이 재배포 등으로 끊겨도 tmux 세션은 살아있다 → 자동 재연결(티켓 재발급 후 같은 세션 재attach).
let reconnectTimer = null, reconnectDelay = 1500, wasConnected = false, connecting = false, attempts = 0;
// 4403(입장 거부)이 '일시적'일 수 있다(#687): 재배포 직후 tmux 과부하로 서버가 세션 소유자 메타를 못 읽으면
//  canAttach 가 false→4403 을 내는데, 이건 진짜 권한거부가 아니라 곧 풀리는 일시장애다. 그래서 4403 을 바로
//  영구 게이트로 띄우지 않고 이 횟수만큼 재시도한다 — 일시장애면 그 사이 복구돼 붙고, 진짜 거부면 계속 4403 이라
//  MAX 후 게이트로 간다(무한 재연결 방지 취지는 보존). 성공 연결(onopen) 시 0 으로 리셋.
// ⚠ 세션이 '진짜 종료'된 경우는 4403 이 아니라 4410(session-gone)으로 온다(#835) — 서버가 tmux 에게 확답을
//  받았을 때만 보낸다. 그래야 '살아있는데 죽었다고 오인'(#687) 없이 '죽었는데 영원히 재접속중'을 없앨 수 있다.
let denyRetries = 0; const MAX_DENY_RETRIES = 5;
// 4462(노드 오프라인) 전용 예산(#1865). 이 코드는 '곧 풀릴 수 있는 일시 상태'다 — 게이트웨이를 재배포하면
//  노드도 함께 끊기고, 노드가 다시 붙기까지 최악 33초 걸린다(노드 백오프 + 상태 push). 그 창에서는 일반
//  백오프(1.5s→×1.6→5s)로 뜸하게 두드릴 이유가 없다: **1초 고정**으로 촘촘히 두드려 노드가 붙는 즉시 붙는다.
//  ⚠ 이 구간은 **일반 재시도 예산(attempts)을 쓰지 않는다** — 안 그러면 40회를 40초 만에 소진해, 노드가
//   잠깐 꺼진 것뿐인데 화면이 '포기'로 넘어간다(종전 정책은 '노드가 켜지면 그대로 붙는다'였다).
//  촘촘한 구간이 끝나면 종전 백오프로 넘어간다 — 노드가 정말 꺼져 있는 경우의 동작은 그대로다.
let offlineTries = 0; const OFFLINE_FAST_TRIES = 45, OFFLINE_FAST_MS = 1000;
let sessionEnded = false; // 4410 수신 = 세션 종료 확정 → 재연결 영구 중단(아래 endSession)
// #6458 — 다음 onopen 이 터미널에 초점을 줘도 되나 — 이 문서의 첫 연결과 사람이 누른 [화면 복구](softReconnect)만 참이다.
//  자동 재연결(롤 · 망 흔들림)은 초점을 다시 주지 않는다(focusOnOpenOk 머리말).
let focusOnNextOpen = true;
// 게이트웨이가 아예 응답하지 않을 때 **언젠가는 포기한다**. 예전엔 5초 간격으로 영원히 재시도했는데,
//  그러면 서버가 죽었든 노트북이 절전에서 깼든 화면은 똑같이 '재연결 중… (417회째)' 만 돈다 —
//  사용자는 기다려야 하는지 새로고침해야 하는지 알 수 없고, 탭을 열어둔 채로 무한히 요청이 나간다.
//  40회면 백오프 포함 약 3분이다. 그 뒤엔 멈추고 '다시 시도'를 사람 손에 넘긴다.
const MAX_RECONNECT_ATTEMPTS = 40;
let gaveUp = false;
// ── 「연결이 섰다」 의 증거는 소켓이 열린 것이 아니라 **그 상태로 버틴 것**이다 (#3546) ──────────
//  종전엔 onopen 에서 attempts·gaveUp·reconnectDelay 를 전부 되돌렸다. 그런데 **세션 컨테이너가
//   사라진 판에서는 게이트웨이까지는 정상적으로 붙는다** — 붙고 나서 릴레이가 409
//   (`Container … is not running`)를 내며 죽는다. 그래서 「붙었다 → 예산 초기화 → 죽는다 → 재연결」이
//   영원히 돌았고, 화면은 그 409 문구로 도배돼 **죽기 직전 로그까지 스크롤백에서 밀려났다**
//   (2026-09-04 실측: 16분간 멈추지 않았다. 간격 0.4초의 정체는 아래 onExit 의 `reconnectDelay = 400`).
//  이제 예산은 **버틴 연결만** 되돌린다. 원인이 무엇이든 flap 은 예산을 쓰고, 다 쓰면 사람에게 넘어간다 —
//   즉 이 결함의 «원인» 이 아니라 «부류» 를 막는다.
let connProven = false, stableTimer = null;
const CONN_STABLE_MS = 10_000;
export function markConnProven() {
  connProven = true;
  attempts = 0; gaveUp = false; reconnectDelay = 1500;
  //  #3870 — 포기 뒤에도 탭 복귀(visibilitychange)·[화면 복구]는 connectNow 를 직접 불러 다시 붙는다. 그렇게 붙어
  //   버텼으면 «연결하지 못했습니다» 배너는 거짓이다(실측: 상단은 '연결됨'인데 배너가 남아 화면만 밀고 있었다).
  //   onopen 이 아니라 여기서 걷는 이유 — gaveUp 이 풀리는 곳과 같아야 한다. 붙자마자 죽는 판(#3546)에서
  //   배너만 먼저 걷히면, gaveUp 이 남아 재연결은 멈췄는데 '다시 시도' 출구도 없는 화면이 된다.
  hideRetryBar();
}
// 화면 좌표 → 그 칸에 걸친 URL(없으면 null). 클릭 열기(#1541)와 우클릭 [복사]·[링크 열기](#4083)가 같은 판정을 쓴다.
function linkAtPoint(host: HTMLElement, clientX: number, clientY: number): string | null {
  if (!term) return null;
  const screen = host.querySelector('.xterm-screen');
  if (!screen) return null;
  const r = screen.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const col = Math.floor((clientX - r.left) / (r.width / term.cols));
  const row = Math.floor((clientY - r.top) / (r.height / term.rows));
  if (col < 0 || row < 0 || col >= term.cols || row >= term.rows) return null;
  const absY = term.buffer.active.viewportY + row;
  const w = readRows(absY);
  //  OSC 8 이 먼저 — 하네스가 심은 주소가 정본이다(트래킹 없는 클릭은 xterm 의 OSC 8 제공자가 그 주소를 연다 · 둘이 같은 곳을 열게).
  return oscLinkAtCell(term, absY, col) || (w ? urlAtCell(w.rows, w.soft, w.at, col, term.cols) : null);
}
// 그 칸에 심긴 OSC 8 하이퍼링크의 주소(#5699). 표시 글이 주소가 아닌 링크 — Codex 는 `[라벨](주소)` 를 «라벨» 만 그리고 주소는 OSC 8 로
//  심는다. 글자로 찾는 판정(urlAtCell)은 그 라벨을 못 알아보고, 그러면 클릭이 pty 로 새어 **Codex 가 제 손으로** 링크를 연다 —
//  Codex 가 도는 기계의 기본 브라우저(실측 0.171.0: 마우스 트래킹 ?1003h 를 켜고, 라벨·맨 주소 클릭 모두 로컬 탐침 서버에 GET 이 왔다).
//  xterm 5.5 공개 API 에는 칸의 링크 id 가 없어 내부(_core._oscLinkService)를 읽는다 — 모양이 바뀌면 null(종전 판정만).
//  열 수 있는 것만 준다: http·https·file. 그 밖의 스킴은 xterm 의 OSC 8 제공자도 막는다.
export function oscLinkAtCell(t: any, absY: number, col: number): string | null {
  try {
    const cell = t.buffer.active.getLine(absY)?.getCell(col);
    const id = cell && typeof cell.hasExtendedAttrs === 'function' && cell.hasExtendedAttrs() ? cell.extended?.urlId : 0;
    if (!id) return null;
    const uri = t._core?._oscLinkService?.getLinkData(id)?.uri;
    if (typeof uri !== 'string') return null;
    if (/^https?:\/\//i.test(uri)) return uri;
    //  file:// 은 곁칸이 열 수 있는 경로일 때만 — 못 여는 것까지 삼키면 TUI 가 받던 클릭이 아무 일 없이 사라진다.
    if (/^file:\/\//i.test(uri)) { let p = ''; try { p = decodeURIComponent(new URL(uri).pathname); } catch (_) { /* 깨진 주소 */ } return p && pathLinkTarget(p) ? uri : null; }
    return null;
  } catch (_) { return null; }
}
// ── 링크에 늘 옅은 밑줄(#5650) ─────────────────────────────────────────────────────────────
//  원준 2026-11-24 «왜 어떤건 파랗고 어떤건 안파란거야» — 파란 글자는 하네스(Claude Code)가 백틱 코드에 칠한 색이지 링크 표시가 아니다.
//   종전엔 링크인지가 마우스를 올려야만(호버 밑줄) 보여서, 사람은 색으로 짐작했고 그 짐작은 자주 틀렸다(파란데 링크 아님 · 까만데 링크).
//   그래서 **열리는 것에만** 옅은 점선 밑줄을 늘 긋는다 — 판정은 클릭·호버와 같은 함수(urlSpansAt · linkMatches)라 «밑줄 = 누르면 열림».
//  (순수 — 테스트 대상) 보이는 창의 링크 밑줄 조각들. rows/soft = 창(위아래 여유 포함)을 칸 정렬로 편 것, first·count = 보이는 행의
//   rows 안 자리. 여러 행에 걸친 링크는 행마다 조각 하나(이어진 행은 들여쓰기 뒤부터).
export function underlineSegs(rows: string[], soft: boolean[], first: number, count: number, cols: number): { row: number; c0: number; c1: number }[] {
  const out: { row: number; c0: number; c1: number }[] = [];
  const seen = new Set<string>();
  for (let i = first; i < first + count && i < rows.length; i++) {
    for (const sp of urlSpansAt(rows, soft, i, cols)) {
      if (i < sp.startRow || i > sp.endRow) continue;
      const lead = (rows[i] || '').length - (rows[i] || '').replace(/^ +/, '').length;
      const c0 = i === sp.startRow ? sp.startCol : lead;
      const c1 = i === sp.endRow ? sp.endCol : Math.max(c0, (rows[i] || '').replace(/ +$/, '').length);
      const k = i + ':' + c0 + ':' + c1;
      if (c1 <= c0 || seen.has(k)) continue;
      seen.add(k);
      out.push({ row: i - first, c0, c1 });
    }
  }
  return out;
}
let linkUlEls: HTMLElement[][] = [];   // 조각마다 [겹…, 밑줄]
let linkUlTimer = 0, linkUlAt = 0;
/** 밑줄을 다시 긋는다 — 화면이 자주 다시 그려지므로(답이 흐르는 중) 250ms 에 한 번으로 묶는다(앞·뒤 둘 다). */
function scheduleLinkUnderlines(): void {
  if (linkUlTimer) return;
  const wait = Math.max(0, 250 - (Date.now() - linkUlAt));
  linkUlTimer = window.setTimeout(() => { linkUlTimer = 0; linkUlAt = Date.now(); try { drawLinkUnderlines(); } catch (_) { /* 밑줄은 편의다 */ } }, wait);
}
let linkUlSig = '';
function drawLinkUnderlines(): void {
  let scr: HTMLElement | null = null;
  try { scr = (term && term.element && term.element.querySelector('.xterm-screen')) || null; } catch (_) { /* noop */ }
  if (!scr || !term) return;
  const buf = term.buffer.active;
  const top = buf.viewportY, n = term.rows, cols = term.cols;
  const from = Math.max(0, top - 12), to = Math.min(buf.length - 1, top + n + 12);
  const rows: string[] = [], soft: boolean[] = [];
  for (let i = from; i <= to; i++) { const l = buf.getLine(i); rows.push(l ? cellRow(l, cols) : ''); soft.push(!!(l && l.isWrapped)); }
  //  보이는 지식 이름 후보도 물어 둔다(호버를 기다리지 않는다) — 확인되면 다시 긋는다. 묻기는 기억·상한(12개·1.5초)이 있다.
  try {
    const ask = knowledgeCandidates(rows.join('\n')).flatMap((c) => c.names.map((x) => x.name)).filter(knowledgeNeedsAsk);
    if (ask.length) void learnKnowledge(ask).then(() => { linkUlSig = ''; scheduleLinkUnderlines(); }, () => { /* noop */ });
  } catch (_) { /* noop */ }
  const w = scr.offsetWidth / cols, h = scr.offsetHeight / n;
  //  보이는 글·자리·크기·아는 지식이 그대로면 다시 계산하지 않는다(출력이 쏟아지는 동안 0.25초마다 도는 일 — 리뷰 지적).
  const sig = top + '|' + w + '|' + h + '|' + knowledgeKnown.size + '|' + String(term.options.theme && term.options.theme.background) + '|' + rows.join('\n');
  if (sig === linkUlSig) return;
  linkUlSig = sig;
  const found = underlineSegs(rows, soft, top - from, n, cols);
  let cellBuf: any = null;
  try { cellBuf = buf.getNullCell(); } catch (_) { cellBuf = null; }   // 칸마다 새 객체를 만들지 않는다(리뷰 지적)
  //  OSC 8 링크(Codex 의 «라벨» 링크 · Claude Code 의 URL) — 글자로는 못 찾는 것도 칸에 심긴 주소로 긋는다(열 수 있는 것만).
  for (let r = 0; r < n; r++) {
    const line = buf.getLine(top + r);
    if (!line) continue;
    let run = -1, runId = 0;
    for (let c = 0; c <= cols; c++) {
      let id = 0;
      if (c < cols) { try { const cell = cellBuf ? line.getCell(c, cellBuf) : line.getCell(c); id = cell && cell.hasExtendedAttrs() ? (cell.extended?.urlId || 0) : 0; } catch (_) { id = 0; } }
      if (id && id === runId) continue;
      if (run >= 0 && runId && oscLinkAtCell(term, top + r, run)) found.push({ row: r, c0: run, c1: c });
      run = id ? c : -1; runId = id;
    }
  }
  const segs = mergeSegs(found);
  const bg = String(term.options.theme?.background || '');
  const cx = codexTheme(bgIsDark(bg));
  const tint = linkTint(bg, TERM_UI.harness === 'codex' && bg === cx.background ? cx.blue : undefined);
  while (linkUlEls.length > segs.length) { for (const d of linkUlEls.pop()!) { try { d.remove(); } catch (_) { /* noop */ } } }
  segs.forEach((g, i) => {
    if (!linkUlEls[i] || linkUlEls[i].length !== tint.layers.length + 1) {
      for (const d of linkUlEls[i] || []) { try { d.remove(); } catch (_) { /* noop */ } }
      linkUlEls[i] = [...tint.layers.map(() => el('div', { class: 'term-link-tint' })), el('div', { class: 'term-link-ul' })];
      for (const d of linkUlEls[i]) scr!.appendChild(d);
    }
    const els = linkUlEls[i];
    tint.layers.forEach(([mode, color], k) => {
      const d = els[k];
      d.style.left = (g.c0 * w) + 'px'; d.style.top = (g.row * h) + 'px';
      d.style.width = ((g.c1 - g.c0) * w) + 'px'; d.style.height = h + 'px';
      d.style.background = color; d.style.mixBlendMode = mode;
    });
    const u = els[els.length - 1];
    u.style.left = (g.c0 * w) + 'px';
    u.style.top = ((g.row + 1) * h - 1) + 'px';
    u.style.width = ((g.c1 - g.c0) * w) + 'px';
    u.style.borderBottomColor = tint.blue;
  });
}
function wireLinkUnderlines(): void {
  try { term.onRender(scheduleLinkUnderlines); } catch (_) { /* noop */ }
  try { term.onScroll(scheduleLinkUnderlines); } catch (_) { /* noop */ }
  try { term.onResize(scheduleLinkUnderlines); } catch (_) { /* noop */ }
  scheduleLinkUnderlines();
}
// 버퍼의 absY 행 둘레(위아래 12행)를 칸 정렬로 편다 — 긴 URL 은 여러 행에 걸친다(이음 규칙은 joinRows 머리말).
//  클릭 판정(linkAtPoint)과 호버 밑줄(링크 제공자)이 같은 창을 본다.
function readRows(absY: number): { rows: string[]; soft: boolean[]; from: number; at: number } | null {
  const buf = term.buffer.active;
  if (!buf.getLine(absY)) return null;
  const from = Math.max(0, absY - 12), to = Math.min(buf.length - 1, absY + 12);
  const rows: string[] = [], soft: boolean[] = [];
  for (let i = from; i <= to; i++) {
    const l = buf.getLine(i);
    rows.push(l ? cellRow(l, term.cols) : '');
    soft.push(!!(l && l.isWrapped));
  }
  return { rows, soft, from, at: absY - from };
}

// 버퍼 한 행 → 칸 정렬 글. translateToString 은 넓은 글자(한글)를 한 글자로 접어 **칸 index 와 글자 index 가 어긋난다** —
//  종전엔 한글 뒤 URL 을 누르면 한글 수만큼 밀린 자리로 판정했다. 넓은 글자의 뒤 칸은 '\0', 여러 코드 단위 글자는 '\u0001'.
export function cellRow(line: any, cols: number): string {
  let s = '';
  for (let x = 0; x < cols; x++) {
    const c = line.getCell(x);
    if (!c) break;
    if (c.getWidth() === 0) { s += '\u0000'; continue; }
    const ch = c.getChars();
    s += !ch ? ' ' : ch.length === 1 ? ch : '\u0001';
  }
  return s.replace(/ +$/, '');
}
// (순수 — 테스트 대상) 우클릭 [복사]가 무엇을 잡나 + 링크 줄(#4083). sel = 웹(xterm) 선택 글 · appSel = 앱(Claude) 드래그
//  선택을 복사할 판인가 · link = 커서 밑 링크('' = 없음).
//  ★ 링크는 클릭 한 번에 열리는 **한 덩이**라 사람은 그 위에서 우클릭하면 이미 잡힌 것으로 본다(원준님 «드래그 안 해 놓은
//   링크는 우클릭해도 복사 대상으로 안 잡힌다») — 선택이 없으면 [복사]가 그 주소를 잡는다. 선택이 있으면 선택이 우선이고
//   (#3778 «드래그한 것을 복사»), 링크는 [링크 복사] 줄로 따로 준다. [링크 열기]는 커서 밑 링크 > URL 하나인 선택.
export function ctxCopyPlan(sel: string, appSel: boolean, link: string): { copy: 'sel' | 'app' | 'link' | null; linkRow: boolean; openUrl: string } {
  const copy = sel ? 'sel' : appSel ? 'app' : link ? 'link' : null;
  const selUrl = /^https?:\/\/\S+$/.test(sel.trim()) ? sel.trim() : '';
  return { copy, linkRow: !!link && copy !== 'link', openUrl: link || selUrl };
}
// 메뉴 힌트용 짧은 주소 — 스킴을 떼고 앞부분만(메뉴 폭 320px 안에서 이름을 밀어내지 않게).
export function shortLink(url: string): string {
  const s = String(url || '').replace(/^https?:\/\//i, '');
  //  경로는 **끝**이 이름이다(#4562) — 앞을 자르면 `/work/shared/project/…` 만 남아 무슨 파일인지 모른다.
  if (isPathLink(String(url || ''))) return s.length > 26 ? '…' + s.slice(-25) : s;   // 스킴을 떼기 **전** 값으로 본다
  return s.length > 26 ? s.slice(0, 25) + '…' : s;
}

// ── 우클릭 메뉴(#3784) — 셸(web/v2/ctx-*)의 메뉴가 iframe 안까지는 못 오므로 이 문서에서 같은 문법으로 세운다 ──
//  복사는 Cmd+C 와 같은 길을 탄다. 브라우저 선택은 직접 복사하고, 앱이 관리하는 선택에는 그 앱의 복사 키를 한 번 보낸다.
//  ⇧우클릭은 브라우저 메뉴.
function wireTermCtxMenu(host: HTMLElement): void {
  // ★ 우클릭의 누름·뗌을 xterm(→앱)에 넘기지 않는다(원준님 실측 2026-09-09 «복사 눌러도 안 된다»).
  //  넘기면 둘 다 선택을 잃는다: ① 마우스모드 앱(Claude) 화면 — xterm 이 오른쪽 단추도 SGR 로 보고하고, trackAppMouse 는
  //   그 뗌을 «제자리 클릭 1회» 로 판정해 appDragSelect 를 풀어 버린다(메뉴가 뜰 땐 켜져 있던 [복사]가 누르는 순간 빈손).
  //   앱도 그 클릭으로 제 선택을 지운다. ② 셸 화면 — xterm 의 rightClickSelectsWord(맥 기본)가 커서 밑 단어로 선택을
  //   갈아 끼운다. 우클릭은 이 메뉴의 것이다 — capture 에서 삼켜 xterm 의 mousedown 리스너가 못 보게 한다
  //   (mousedown 의 preventDefault 는 contextmenu 발생을 막지 않는다). ⇧우클릭·모바일은 종전대로 흘린다.
  const eat = (e: MouseEvent): void => { if (e.button === 2 && !e.shiftKey && !IS_MOBILE) { e.stopPropagation(); e.preventDefault(); } };
  host.addEventListener('mousedown', eat, true);
  host.addEventListener('mouseup', eat, true);
  try { term.onSelectionChange(() => { xtermSelAt = Date.now(); }); } catch (_) { /* noop */ }
  // contextmenu 도 **capture** 에서 받는다(#3778 원준님 실측 «여러 줄 드래그 뒤 단어 위에서 우클릭 → 복사 3자»): xterm 은
  //  자기 element 의 contextmenu 에서 rightClickHandler 로 커서 밑 단어를 선택하는데, 우리 리스너가 bubble 이면 그게
  //  먼저 돌아 sel 이 그 단어로 갈려 있었다. 옵션(rightClickSelectsWord=false)과 capture 둘 다로 막는다.
  host.addEventListener('contextmenu', (e: MouseEvent) => {
    if (e.shiftKey || IS_MOBILE) return;
    const copySequence = appCopySequence(appMouseTracking());
    const xsel = term.hasSelection() ? String(term.getSelection() || '') : '';
    // 메뉴를 띄우는 **이 순간**의 판정을 붙잡아 둔다 — [복사]를 누르는 시점에 다시 읽으면 그 사이 무엇이 풀렸을 수 있다.
    //  웹(xterm) 선택과 앱(Claude) 드래그 선택이 둘 다 있으면 **더 최근 것**이 사용자의 뜻이다 — 마우스모드 앱 화면에서
    //  방금 드래그했는데 옛 웹 선택이 남아 있으면 그 옛것이 복사되던 것.
    const appSelSeen = !!copySequence && appDragSelect;
    const appSel = appSelSeen && (!xsel || appSelectAt >= xtermSelAt);
    const sel = appSel ? '' : xsel;
    // 커서 밑 링크도 잡는다(#4083 — 드래그 안 한 링크 위 우클릭). 무엇을 복사할지는 ctxCopyPlan 한 곳이 정한다.
    const link = linkAtPoint(host, e.clientX, e.clientY) || '';
    const plan = ctxCopyPlan(sel, appSel, link);
    const canCopy = !!plan.copy;
    const url = plan.openUrl;
    //  'pane' 은 셸의 [웹] 탭으로 간다. 그 탭은 곁칸(자리바꿈으로 왼쪽에 설 수 있다) · 가운데 · 아래 칸 어디에도 있을 수 있고
    //   이 번들(셸 밖 iframe)은 그 자리를 모른다. 그래서 자리를 말하지 않고 탭 이름으로 적는다(#4233).
    //  파일 경로(#4562)는 셸의 [뷰어] 탭으로 간다 — 웹 칸과 같은 이유로 자리 대신 탭 이름.
    //  #5583 우리 화면의 자료 링크는 열기(openLinkFromTerminal)와 같은 판정 — 파일은 뷰어 탭, 지식은 지식 탭, 폴더는 자료 칸.
    //   2026-12-06 우리 화면은 웹 칸에 싣지 않는다(셸 panes ourLinkRun — 남의 프로젝트 · 개인 폴더 파일도 뷰어가 직접 읽는다). 웹 탭은 남의 사이트만.
    const paneOf = url ? uiPaneLink(url, location.href) : null;
    const fileOrFolder = (u: string): 'file' | 'folder' => {
      let p = '';
      try { p = new URLSearchParams((new URL(u).hash.split('?')[1]) || '').get('path') || ''; } catch (_) { p = ''; }
      return /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(p) ? 'file' : 'folder';
    };
    const openHint = { shell: '이 창', pane: '웹 탭', tab: inDesktopApp() ? '새 창' : '새 탭', file: '뷰어 탭', kn: '지식 탭', folder: '자료 칸' }[!url ? 'tab' : isKnowledgeLink(url) ? 'kn' : isPathLink(url) ? 'file' : paneOf ? (/#\/k\//.test(paneOf.url) ? 'kn' : paneOf.kind === 'file' ? 'file' : fileOrFolder(paneOf.url)) : linkTargetHere(url)];
    const secure = !!(navigator.clipboard && navigator.clipboard.readText && window.isSecureContext);
    const fs = Number(term.options.fontSize) || 14;
    const setFont = (n: number): void => {
      const v = Math.max(9, Math.min(30, n));
      const p = prefs(); p.fontSize = v; savePrefs(p);
      term.options.fontSize = v; try { fitTerm(); } catch (_) { /* noop */ }
      toast('글자 크기를 ' + v + '(으)로 바꿨습니다.');
    };
    e.preventDefault(); e.stopPropagation();
    dlog('ctx-copy', plan.copy === 'sel' ? 'xterm len=' + sel.length : plan.copy === 'link' ? 'link len=' + link.length : (plan.copy || 'none'));
    liteMenu(e.clientX, e.clientY, [
      { label: '복사', hint: plan.copy === 'sel' ? String(sel.length) + '자' : plan.copy === 'app' ? TERM_UI.label + ' 선택' : plan.copy === 'link' ? shortLink(link) : '선택한 글이 없습니다', off: !canCopy, run: () => {
        if (plan.copy === 'sel') copyText(sel, false, true);
        else if (plan.copy === 'app' && copySequence) copyAppSelection(copySequence);
        else if (plan.copy === 'link') copyText(link, false, true);
      } },
      ...(plan.linkRow ? [{ label: '링크 복사', hint: shortLink(link), run: () => copyText(link, false, true) }] : []),
      ...(url ? [{ label: '링크 열기', hint: openHint, run: () => openLinkFromTerminal(url) }] : []),
      { label: '붙여넣기', hint: IS_MAC ? '⌘V' : 'Ctrl+V', off: !secure, run: () => {
        navigator.clipboard.readText().then((t) => { if (t) pasteReplacingSel(t); }).catch(() => toast(IS_MOBILE ? '클립보드를 읽지 못했습니다. 입력칸을 길게 눌러 붙여넣어 주세요.' : `클립보드를 읽지 못했습니다. ${IS_MAC ? '⌘V' : 'Ctrl+V'}로 붙여넣어 주세요.`, true));
      } },
      //  맥 밖의 Ctrl+A 는 줄 맨 앞으로 가는 키라(line-edit.ts) 적지 않는다.
      { label: '전체 선택', hint: IS_MAC ? '⌘A' : '', run: () => { try { term.selectAll(); } catch (_) { /* noop */ } } },
      { sep: true, label: '' },
      { label: '지난 출력 지우기', run: () => { try { term.clear(); } catch (_) { /* noop */ } } },
      ...(fs < 30 ? [{ label: '글자 크게', hint: `지금 ${fs}`, run: () => setFont(fs + 1) }] : []),
      ...(fs > 9 ? [{ label: '글자 작게', hint: `지금 ${fs}`, run: () => setFont(fs - 1) }] : []),
      { sep: true, label: '' },
      { label: '터미널 설정', run: () => openSettings() },
    ], '터미널');
  }, true);
}

function scheduleReconnect(label) {
  clearTimeout(reconnectTimer);
  if (sessionEnded || gaveUp) return;
  attempts++;
  if (attempts > MAX_RECONNECT_ATTEMPTS) { giveUpReconnect(); return; }
  // 재시도 횟수를 같이 보여준다 — '멈춘 것처럼 보이는 재접속중'이 아니라 '지금 몇 번째로 시도 중'임을 알린다.
  try {
    statusEl.textContent = label + (attempts > 1 ? ' (' + attempts + '회째)' : '');
    statusEl.className = 'status err';
  } catch (_) { /* noop */ }
  reconnectTimer = setTimeout(connectNow, reconnectDelay);
  reconnectDelay = Math.min(Math.round(reconnectDelay * 1.6), 5000); // 지수 백오프, 최대 5s
}

/**
 * 재연결 포기 — 단, **포기하기 전에 서버에게 한 번 물어본다**.
 *
 * 게이트웨이가 `/healthz` 에 503 + `Retry-After` 로 답하면 그건 "죽었다"가 아니라 "지금 준비 중이니
 *  그만큼 뒤에 오라"는 표준 HTTP 응답이다(절전에서 깨는 중·기동 중·배포 중). 그 말을 들었으면
 *  포기하지 않고 서버가 말한 간격으로 계속 기다린다 — 대신 문구를 '준비 중'으로 바꿔서, 사용자가
 *  '고장'과 '기다리면 되는 상태'를 구별할 수 있게 한다.
 *
 * 아무 답도 없으면(연결 자체가 안 되면) 거기서 멈추고 결정권을 사람에게 넘긴다.
 */
async function giveUpReconnect() {
  let retryAfterMs = 0;
  try {
    const r = await fetch(apiUrl('/healthz'), { cache: 'no-store' });
    if (r.status === 503) {
      const ra = Number(r.headers.get('retry-after') || 0);
      retryAfterMs = Math.min(Math.max(ra > 0 ? ra * 1000 : 5000, 1000), 30_000);
    }
  } catch (_) { /* 도달 자체가 안 됨 → 아래에서 포기 */ }

  if (retryAfterMs) {
    attempts = 0;                       // 서버가 기다리라고 했다 — 예산을 되돌려준다
    reconnectDelay = retryAfterMs;
    try {
      statusEl.textContent = '서버가 준비 중입니다. 준비되면 자동으로 연결됩니다';
      statusEl.className = 'status err';
    } catch (_) { /* noop */ }
    reconnectTimer = setTimeout(connectNow, retryAfterMs);
    return;
  }

  gaveUp = true;
  clearTimeout(reconnectTimer);
  try {
    statusEl.textContent = '연결할 수 없음';
    statusEl.className = 'status err';
  } catch (_) { /* noop */ }
  showRetryBar();
}

/** 포기 상태의 유일한 출구. 터미널 내용은 지우지 않는다 — 마지막 출력이 사용자에게 가장 필요한 정보다. */
export function showRetryBar() {
  if (document.getElementById('retry-bar')) return;
  const bar = el('div', { class: 'ended-bar', id: 'retry-bar' },
    el('span', { text: '서버에 연결하지 못했습니다. 네트워크나 게이트웨이 상태를 확인한 뒤 다시 시도해 주세요.' }),
    el('button', {
      class: 'gate-retry', text: '다시 시도',
      onclick: () => {
        hideRetryBar();
        gaveUp = false; attempts = 0; reconnectDelay = 1500; offlineTries = 0;
        connectNow();
      },
    }));
  // ⚠ 배너는 반드시 `#main`(세로 flex) 안, 터미널 판(#panes) 바로 위에 넣는다 — 종료 배너(showEndedBar)와 같은 자리.
  //  종전엔 `#root` 맨 앞(= `#ws` 의 형제)에 넣었는데, `#ws` 는 `height: 100dvh` 고정이라 배너 높이만큼 전체가
  //  화면보다 커지고 body 의 overflow:hidden 에 **터미널 아래(입력줄)가 잘렸다**(#3870 원준님 실측 2026-09-11 —
  //  «일부 안내문이 떠 있으면 화면이 아래로 밀린다»). #main 안이면 #panes(flex:1·min-height:0)가 그만큼 줄고 #term-host 의 ResizeObserver 가 xterm 을 다시 맞춘다.
  const main = document.getElementById('main');
  if (main && panesEl && panesEl.parentNode === main) main.insertBefore(bar, panesEl);
  else { const root = document.getElementById('root'); if (root) root.insertBefore(bar, root.firstChild); }
}
/** 포기 배너 걷기 — 포기 상태(gaveUp)가 풀리는 곳에서 같이 부른다. 판 크기 변화는 #term-host 의 ResizeObserver 가 받아 xterm 을 다시 맞춘다. */
export function hideRetryBar() {
  const b = document.getElementById('retry-bar');
  if (b) b.remove();
}
// 세션 종료 확정(#835) — 재연결을 멈추고 '닫힘'을 명시한다. 게이트로 화면을 덮지 않는 이유: 마지막 출력이
//  사용자에게 가장 필요한 정보다(무슨 일이 있었는지 읽고 복사해야 한다). 그래서 터미널은 그대로 두고
//  상단에 종료 배너 + 상태 pill 만 바꾸고, 입력만 막는다.
function endSession(opts?) {
  if (sessionEnded) return;
  sessionEnded = true;
  clearTimeout(reconnectTimer);
  try { if (ws && ws.readyState <= 1) ws.close(); } catch (_) { /* noop */ }
  try { statusEl.textContent = '세션 종료됨'; statusEl.className = 'status end'; } catch (_) { /* noop */ }
  try { term.options.disableStdin = true; term.blur(); } catch (_) { /* noop */ }
  if (!document.title.startsWith('(종료됨)')) document.title = '(종료됨) ' + document.title;
  showEndedBar(opts || {});
}
// 종료 배너 — 기본은 '이 세션은 종료되었습니다', #1059 E 의 복원 가능 세션이면 문구·CTA 를 그에 맞게 바꾼다.
//  게이트로 화면을 덮지 않는 이유: 마지막 출력이 사용자에게 가장 필요한 정보다(무슨 일이 있었는지 읽고 복사해야 한다).
function showEndedBar(o) {
  const main = document.getElementById('main');
  if (!main) return;
  const old = main.querySelector('.ended-bar');
  if (old) old.remove(); // 복원 시도 중 배너 → 결과 배너로 교체
  const txt = el('span', { class: 'ended-txt' }, el('b', { text: o.title || '이 세션은 종료되었습니다.' }), ' ' + (o.body
    || '세션이 끝났거나 삭제되어 서버에 없습니다. 아래 마지막 화면은 그대로 읽고 복사할 수 있습니다.'));
  const bar = el('div', { class: 'ended-bar' + (o.info ? ' info' : '') }, el('span', { class: 'ended-ic', text: o.icon || '⏹' }), txt);
  if (o.restoreBtn) { // 내가 /exit 로 끝낸 세션 — 되살릴지는 사용자가 정한다(자동 복원 안 함).
    const rb = el('button', { class: 'ended-cta', text: o.restoreLabel || '다시 열기' });
    //  #3870 — force 는 «옛 것이 살아 있을 수도 있음을 알고 새로 만든다» 는 선언이라 **사람이 이 버튼을 누른 것**이
    //   곧 그 확인이다(서버가 canForce 를 준 뒤에만 이 라벨로 선다 — 아래 restoreThisSession 의 catch).
    rb.onclick = () => { rb.disabled = true; rb.textContent = '여는 중…'; restoreThisSession(o.restoreForce); };
    bar.append(rb);
  }
  bar.append(el('a', { class: 'ended-cta', href: apiUrl('/ui/#/terminal'), target: '_blank', rel: 'noopener', text: '세션 목록 열기' }));
  main.insertBefore(bar, panesEl);
}

// ── #1059 E / #1820 — 이 화면에서의 lazy 복원 ──
// **세션을 여는 것은 "이걸 쓰겠다"는 의사표시다** — 되살릴 수 있으면 되살린다. 이 페이지는 세션으로 가는 모든 길의
//  도착지(단독 탭·그리드 셀·세션 화면 프레임이 전부 여기다)이므로, 복원을 여기서 보장하면 **트리거가 몇 개든**
//  누락이 없다. 트리거마다 복원을 넣는 방식은 새 화면이 생길 때마다 빠졌다(#1820 전수조사: 활동 로그·프로젝트
//  상세·질문 검색·그리드·하단바 '열기'가 전부 그냥 링크만 열고 있었다).
// 언제 판정하나 — 두 시점이 같은 표를 쓴다: ① 페이지가 뜰 때(메타가 restorable 이라고 하면 WS 를 붙이기 전에)
//  ② 붙어 있다가 4410(세션 종료 확정)을 받았을 때. 순수 판정(scripts/terminal-restore-gate.test.mjs 가 표를 지킨다).
//  'end'=종료 배너(되살릴 근거 없음) · 'notowner'=중단됐지만 남의 세션 · 'ask'=버튼으로 물어봄 · 'auto'=자동 복원 · 'loop'=재복원 차단.
/**
 * 서버가 «이건 강제로 되살릴 수 있다» 고 말했나 (순수, #3870).
 *
 * ⚠ **web/lib/restore-force.ts 와 같은 규칙이다.** 사본이 둘인 이유는 이 번들이 SPA 와 분리된 tsconfig
 *  (web/standalone/tsconfig.json — rootDir 가 이 폴더)라 web/lib 을 import 할 수 없어서다. 두 사본이 같은
 *  답을 내는지는 scripts/restore-force.test.mjs 가 같은 표로 지킨다(갈리면 그 시험이 빨강).
 * ⚠ 상태코드로 가르면 안 된다 — 복원 409 에는 force 로 **안** 풀리는 것(노드 오프라인·무응답·좌표 없음)이
 *  섞여 있다. 그래서 서버가 풀리는 쪽에만 canForce 를 싣고(src/terminal/routes.ts stateUnknownRestore) 그것만 본다.
 */
export function canForceRestore(e) {
  if (!e || typeof e !== 'object') return false;
  if (Number(e.status) !== 409) return false;
  const body = e.body;
  if (!body || typeof body !== 'object') return false;
  return body.canForce === true;   // 참값 흉내(문자열 'true'·1)는 승격하지 않는다
}

/** 서버가 «사람이 끝냈다» 고 적었나(순수, #4783) — 멈춤·/exit·하네스 정상 종료. 단독 창이 그 세션을 저절로 되살리지 않는 근거. */
export function userEndedFacts(f) {
  const x = f || {};
  return !!x.exitedByUser || x.endWhy === 'stop' || x.endWhy === 'harness_exit';
}
/**
 * 단독 창의 «방금 끝남»(ask) 배너 문구 — 서버가 적은 끝난 사유로 고른다(순수, #4783). 사유를 모르면 «누가» 를 말하지 않는다.
 *  f = endFactsOf(meta). 사유 이름은 src/sessions/session-end.ts 의 SessionEndWhy 와 같다.
 */
export function askBannerCopy(f) {
  const x = f || {};
  const tail = ' 대화를 이어서 다시 열 수 있습니다.';
  if (x.exitedByUser || x.endWhy === 'harness_exit' || x.endWhy === 'stop') return { title: '이 세션은 끝났습니다.', body: '직접 끝낸 세션입니다.' + tail };
  if (x.endWhy === 'harness_crash') return { title: '이 세션이 비정상적으로 끝났습니다.', body: 'AI가 오류로 끝났습니다' + (typeof x.endCode === 'number' ? '(종료 코드 ' + x.endCode + ')' : '') + '.' + tail };
  if (x.endWhy === 'launch_fail') return { title: '이 세션이 비정상적으로 끝났습니다.', body: 'AI가 실행되자마자 끝났습니다.' + tail };
  if (x.endWhy === 'lost') return { title: '이 세션이 비정상적으로 끝났습니다.', body: '끝난 이유를 알 수 없습니다.' + tail };
  if (x.oomKilled) return { title: '이 세션이 비정상적으로 끝났습니다.', body: '메모리가 부족해 멈췄습니다.' + tail };
  if (x.stopWhy === 'asking') return { title: '이 세션은 꺼져 있습니다.', body: '오래 답을 받지 못해 자동으로 껐습니다.' + tail };
  if (x.stopWhy === 'done') return { title: '이 세션은 꺼져 있습니다.', body: '작업이 끝나 자동으로 껐습니다.' + tail };
  if (x.endWhy === 'reclaim') return { title: '이 세션은 꺼져 있습니다.', body: '시스템이 자동으로 껐습니다.' + tail };
  return { title: '이 세션이 방금 끝났습니다.', body: tail.trim() };
}
export function goneMode(meta, isNode, alreadyRestored, typed) {
  // #1791 — 노드 세션도 중앙 desired-state(node_id)를 가진다. 판정표는 박스와 같다 — 메타(GET …?node=)가 복원 가능이라 하면
  //  같은 길로 간다(복원 자체는 서버가 그 노드에 create 를 릴레이). isNode 는 호환용 인자로 남긴다(판정에 안 쓴다).
  void isNode;
  // #2231 — 이 id 는 **이미 새 세션으로 이어졌다**(서버가 이정표를 준다). 되살릴 것도 끝난 것도 아니다:
  //  옛 주소를 그대로 든 화면(먼저 열려 있던 탭·다른 칸·북마크)이 갈 곳은 그 새 세션이다. 종전엔 이 메타에
  //  restorable 이 없어 'end'(진짜 끝난 세션)로 접혔고, 사람은 살아 있는 대화 옆에서 종료 배너를 봤다.
  if (meta && meta.movedTo) return 'moved';
  if (!meta || !meta.restorable) return 'end';    // 기록이 없거나 남의 세션(403) — 진짜 끝난 세션
  if (!meta.canRestore) return 'notowner';        // 프로젝트 세션이라 보이지만 복원은 소유자 몫
  // ★ 유일한 '되살리지 않음' 신호는 **이 탭에서 사용자가 조작했다**(typed)는 것이다. 그건 '여는 중'이 아니라
  //  '쓰던 중'이고, exit·Ctrl-D·kill 은 전부 입력을 수반하므로 "내가 방금 끝냈다"를 정확히 가른다.
  //  ⚠ #1820 에서 좁혔다 — 종전엔 `meta.exitedByUser`(훅이 기록한 **과거의** /exit)와 `harness !== 'claude'` 도
  //   ask 였다. 그 둘이 실측 세션의 대부분이라(dev: 복원 가능 198건 중 다수) "열었는데 아무 일도 안 난다"가
  //   기본 경험이 됐다(상민님 신고). 과거에 exit 했다는 사실은 **지금 그 세션을 열었다**를 이기지 못한다 —
  //   목록에서 골라 연 사람은 그걸 쓰려는 것이다. 셸에서 exit → 자동 복원 루프(2026-07-28 신고)는 같은 탭의
  //   일이라 typed 가 잡고, 복원된 세션이 즉시 또 죽는 경우는 아래 loop 가 잡는다. 두 안전장치는 그대로다.
  if (typed) return 'ask';
  if (alreadyRestored) return 'loop';             // 복원으로 열린 세션이 사용자 의도 없이 또 끊겼다 — 루프 차단
  return 'auto';
}
let restoreTried = false;
// 이 탭에서 사용자가 키를 눌렀나 — 자동 복원 금지의 **1차 신호**. 훅 기록(exited_at)은 claude 세션에만 있고
//  그마저 실패할 수 있는데, '링크를 열었더니 죽어 있다'(자동 복원의 목적)와 '내가 만지다 끝냈다'는 이 한 비트로
//  거의 정확히 갈린다 — exit·Ctrl-D·kill 은 전부 입력을 수반한다.
let userTyped = false;
async function onSessionGone() {
  //  #4783 — 세션 화면 안의 액자는 **어떤 끝이든** 셸에 넘긴다(handOffToShell 머리말). 이미 넘겼으면(sessionEnded) 아무것도 안 한다.
  //   종전엔 아래 첫 줄(복원 시도를 이미 썼으면 그냥 끝 배너)이 먼저라, 한 번 되살린 화면에서 또 끝나면 셸이 아무것도 못 들었다.
  if (embeddedInShell()) {
    if (sessionEnded) return;
    restoreTried = true;
    clearTimeout(reconnectTimer);
    let em = null;
    try { em = await api(sUrl('')); } catch (_) { /* 403·기록 없음 — 셸은 «기록만» 으로 그린다 */ }
    if (em && em.movedTo) { goToMoved(em.movedTo); return; }
    handOffToShell(em);
    return;
  }
  if (sessionEnded || restoreTried) { endSession(); return; }
  restoreTried = true;
  clearTimeout(reconnectTimer);
  let meta = null;
  // #1791 — 노드 세션도 묻는다(sUrl 이 &node= 를 붙인다): 스냅샷에 없으면 서버가 desired-state 로 '복원 가능'을 알린다.
  try { meta = await api(sUrl('')); } catch (_) { /* 403(남의 세션)·기록 없음 → 일반 종료 배너 */ }
  //  #4783 — «되살리지 않음» 의 근거는 이 탭의 입력(typed)만이 아니다: 서버가 **사람이 끝냈다**(멈춤·/exit·하네스 정상 종료)고 적었으면
  //   그것도 같은 뜻이다. 종전엔 마우스만 지나가도 typed 가 켜져 이 자리가 늘 ask 였는데, 이제 typed 가 키 입력만 세므로 사이드바 [종료]
  //   같은 바깥 멈춤 뒤엔 auto(자동 복원)로 새어 사람이 끝낸 세션을 되살릴 수 있었다(격리 리뷰).
  const mode = goneMode(meta, !!NODE_ID, RESTORED, userTyped || userEndedFacts(endFactsOf(meta)));
  if (mode === 'moved') { goToMoved(meta.movedTo); return; }   // #2231 — 붙어 있다 끊겼는데 그새 이어져 있었다
  if (mode === 'end') { endSession(); return; }
  if (mode === 'loop') {
    // 복원은 됐는데 그 세션이 곧 또 끝났다. 가장 흔한 원인은 '이어받을 대화가 없음'(claude 가
    //  "No conversation found with session ID: …" 를 뱉고 즉시 종료 → exec 라 tmux 세션도 사라진다).
    //  자동으로 또 되살리면 루프가 되므로, 여기서 멈추고 사용자에게 맡긴다.
    endSession({ info: true, icon: '↻', title: '세션을 열었지만 곧 다시 종료됐습니다.',
      body: '이어받을 대화를 찾지 못했을 수 있습니다(예: 그 대화 기록이 이 폴더에 없음). 아래 버튼을 누르면 대화 목록에서 직접 고를 수 있습니다.',
      restoreBtn: true, restoreLabel: '대화 목록에서 고르기' });
    return;
  }
  if (mode === 'notowner') {
    endSession({ info: true, icon: '↻', title: '이 세션은 중단되어 있습니다.', body: '세션을 만든 사람만 다시 열 수 있습니다. 아래 마지막 화면은 읽고 복사할 수 있습니다.' });
    return;
  }
  if (mode === 'ask') {
    // #1820 — ask 는 이제 **한 가지 상황**뿐이다: 이 탭에서 조작한 뒤 끝났다(typed). 종전엔 '과거에 exit 했음'과
    //  '셸·코덱스 하네스'도 여기로 왔는데, 그건 '여는 것'이지 '끝낸 것'이 아니라 auto 로 넘겼다(위 goneMode).
    //  직접 exit 한 것까지 되살리면 exit 가 안 먹히는 UX 가 되므로 이 자리만 남긴다.
    //  ⚠ #4783 — 말은 **서버가 적은 끝난 사유**로 고른다. 종전 문구는 «사람이 직접 끝냈다» 를 전제로 했는데,
    //   하네스 종료 규칙(완료+안 봄 3분)이 끈 세션에도 그 말이 떴다 — 이 탭에서 키를 친 적이 있으면 무조건이었다.
    const c = askBannerCopy(endFactsOf(meta));
    endSession({ info: true, title: c.title, body: c.body, restoreBtn: true });
    return;
  }
  // 자동 복원 — 진행 상태를 배너로 알린다(조용히 새 세션으로 바뀌면 무슨 일이 났는지 모른다).
  //  ⚠ #1820 — 보던 중에 죽은 경우도 **세션 화면 안 프레임이면 셸에 넘긴다**. 부팅 게이트에만 넣으면
  //   '열 때'는 멀쩡한데 '보다가 죽을 때'만 프레임이 몰래 갈아타는 어긋남이 남는다(#1808 과 같은 사고).
  if (handOffToShell(meta)) return;
  startRestore(meta);
}
/** 되살리는 배너의 까닭(순수, #6909). 서버가 적은 사실만 말한다 — 모르면 재부팅이나 자동 회수라고 짐작하지 않는다. */
export function restoringWhy(f) {
  const x = f || {};
  if (userEndedFacts(x)) return '직접 종료했던 세션입니다.';
  if (x.endWhy === 'harness_crash' || x.endWhy === 'launch_fail') return 'AI가 오류로 끝났던 세션입니다.';
  if (x.oomKilled) return '메모리가 부족해 멈췄던 세션입니다.';
  if (x.stopWhy || x.endWhy === 'reclaim') return '쓰지 않아 자동으로 꺼 둔 세션입니다.';
  return '멈춰 있던 세션입니다.';
}
// 복원 중 배너 — 페이지가 뜰 때(선제)와 4410 뒤(사후)가 같은 말을 하도록 한 곳에 둔다.
function showRestoringBanner(meta) {
  const why = restoringWhy(endFactsOf(meta));
  showEndedBar({ info: true, icon: '↻', title: '세션을 이어서 여는 중…',
    body: why + ' 같은 폴더·설정으로 다시 열고 대화를 이어받습니다.' });
}
// 복원 실행 — 목록 카드 [복원] 과 같은 엔드포인트. 새 세션은 새 id 를 받으므로 그 주소로 갈아탄다(현재 URL 은 죽은 id).
async function restoreThisSession(force?) {
  try { if (ws && ws.readyState <= 1) ws.close(); } catch (_) { /* noop */ }
  let r = null;
  try { r = await api(sUrl('/restore') + (force ? '?force=1' : ''), { method: 'POST', body: '{}' }); }
  catch (e) {
    sessionEnded = true;
    //  #3870 — 서버가 «상태를 모르겠다(force 로 풀린다)» 고 하면 그 선택지를 **이 배너에서** 준다. 종전엔 서버 문구를
    //   그대로 body 에 실었는데, 그 문구는 «화면의 [강제로 되살리기] 를 눌러 주세요» 라고 대화창에만 있는 버튼을
    //   지목한다 — 이 화면엔 없어서 «누르라는데 없다» 가 됐다(실측 2026-09-12, 원준님 신고).
    //   force 로 한 번 더 눌렀는데도 같은 답이면(force 참) 되풀이하지 않고 사유만 남긴다.
    if (canForceRestore(e) && !force) {
      showEndedBar({
        title: '상태를 확인하지 못했습니다.',
        body: '이 세션이 끝났는지 응답만 늦는지 알 수 없습니다. 잠시 뒤 다시 열어 보거나, 새로 열어 대화를 이어받을 수 있습니다.',
        icon: '❓', info: true, restoreBtn: true, restoreLabel: '강제로 되살리기', restoreForce: true,
      });
      return;
    }
    showEndedBar({ title: '열지 못했습니다.', body: String(e && e.message || e).replace(/[.\s]+$/, '') + '. 세션 목록에서 다시 시도해 주세요.' });
    return;
  }
  // #2231 — 이 id 는 이미 이어졌다(다른 탭·다른 칸이 먼저 눌렀다). **새 세션으로 옮긴다** — 여기서 그냥
  //  새로고침하면 같은 옛 id 를 다시 열어 영원히 제자리다(아래 already 분기가 그 함정이었다).
  if (r && r.movedTo) { goToMoved(r.movedTo); return; }
  // 라이브 경합: 그새 세션이 다시 떠 있다 — 새로 만들지 않고 **그 자리에서** 다시 붙는다.
  //  ⚠ 종전엔 location.reload() 였다. 그 새로고침은 같은 부팅 게이트(#1820)로 되돌아가는데, 메타가 그 세션을
  //   다시 '복원 가능'이라 답하면 restore → already → reload 가 영원히 돈다(실측 2026-09-09: admin 계정으로
  //   남의 살아있는 세션 링크를 열면 화면이 '연결 준비 중…' 과 새로고침만 반복했다. 그 메타 오답은 서버에서
  //   함께 고쳤다 — routes.ts 의 canAttach 갈래). 살아 있다면 할 일은 붙는 것뿐이고, 못 붙으면 WS 가
  //   4403/4410 으로 정확한 사유를 준다 — 어느 쪽이든 문서를 다시 받을 이유가 없다.
  if (r && r.already) { resumeAlive(); return; }
  const ns = r && r.session;
  if (ns && ns.id) {
    // restored=1 — 이 표식이 있는 페이지는 다시 자동 복원하지 않는다(루프 차단, 위 goneMode).
    //  ⚠ #3847 — **`embed=1` 을 이고 간다.** 이 페이지는 세션 화면 안 액자로도 실리는데(#1744), 빠뜨리면
    //   복원된 세션이 액자 안에서 **레거시 터미널 크롬(상단바·푸터)째로** 열려 상단바가 위아래로 둘이 된다
    //   (실측 2026-09-10 상민님 신고). 액자 안에서 크롬을 빼는 스위치가 이 파라미터 하나다.
    location.replace(apiUrl('/ui/terminal.html?session=') + encodeURIComponent(ns.id)
      + '&label=' + encodeURIComponent(ns.label || SESSION_LABEL || '') + '&restored=1'
      + (EMBED ? '&embed=1' : '')
      + (ns.node && ns.node.id ? '&node=' + encodeURIComponent(ns.node.id) : ''));   // #1791 — 노드에서 복원된 새 세션은 그 노드로 붙는다
    return;
  }
  sessionEnded = true;
  showEndedBar({ title: '열지 못했습니다.', body: '서버가 새 세션을 알려 주지 않았습니다. 세션 목록에서 다시 시도해 주세요.' });
}
/** 서버가 «이미 살아 있다»(already) 고 답했을 때 — 복원 화면을 걷고 그 자리에서 재연결한다. */
function resumeAlive() {
  sessionEnded = false;                                   // startRestore 가 세워 둔 종료 확정을 되돌린다(안 되돌리면 connectNow 가 즉시 반환)
  restoreTried = true;                                    // 이 화면의 복원 시도는 소진 — 다시 복원으로 새지 않는다
  try { term.options.disableStdin = false; } catch (_) { /* noop */ }
  try { const b = document.querySelector('.ended-bar'); if (b) b.remove(); } catch (_) { /* noop */ }
  try { document.title = document.title.replace(/^\(종료됨\) /, ''); } catch (_) { /* noop */ }   // endSession 이 붙인 접두사 — 되살아났으니 걷는다
  try { statusEl.textContent = '연결 중…'; statusEl.className = 'status'; } catch (_) { /* noop */ }
  reconnectDelay = 400;
  connectNow();
}
export async function connectNow() {
  if (sessionEnded) return; // 종료 확정 세션 — 어떤 트리거(탭 복귀·포커스)로도 다시 붙지 않는다
  if (connecting) return;
  if (ws && ws.readyState <= 1) return; // 이미 OPEN/CONNECTING
  connecting = true;
  clearTimeout(reconnectTimer);
  // 재기동 시 인메모리 티켓이 비워지므로 매 연결마다 티켓을 새로 발급받는다.
  //  ⚠ 티켓과 WS 는 **같은 곳**(화면이 놓인 오리진+접두사)으로 간다 — 둘 다 apiUrl 을 탄다. 짝이 갈리면
  //   받는 쪽이 티켓을 모르고, 노드 세션이면 노드까지 못 찾는다(4462). 한쪽만 고치지 마라.
  try { await api('/api/ui/terminal/ticket', { method: 'POST' }); }
  catch (e) { connecting = false; scheduleReconnect('서버가 응답하지 않습니다. 다시 연결하는 중…'); return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(proto + '://' + location.host + apiUrl('/terminal/ws') + '?session=' + encodeURIComponent(SESSION_ID) + nodeQ('&'));
  sock.binaryType = 'arraybuffer'; // 서버가 raw 바이트(바이너리)로 보냄 → 바이트 레벨 파싱(멀티바이트 경계 안전)
  ws = sock;
  // 연결마다 새 control 파서(각 tmux -CC 스트림은 자기 도입자로 시작). 도입자 없으면 raw 모드로 자동 폴백.
  ctrl = makeControl({
    write: (str) => { try { term.write(str); } catch (_) { /* noop */ } },
    // 상태 블록(백필 직전) — tmux pane 실상태로 alt-screen·마우스모드를 '지금' 동기화하고, 커서 좌표를 백필용으로 담아둠(#1092).
    state: (line) => {
      try {
        dlog('state', diagPreview(line, 96));
        const st = parsePaneState(line);
        applyPaneState(st);
        // 캡처를 원하는 두 갈래 — ① 첫 연결 백필(needBackfill) ② forceRedraw 가 백엔드를 몰라 미뤄둔 재캡처.
        //  둘 다 '갓 받은 이 상태'로 판정한다(stale 사본으로 판단하지 않는다 — captureSafeBackend 주석 참조).
        const wantCap = needBackfill || wantRedrawCap;
        needBackfill = false; wantRedrawCap = false;
        if (!wantCap) return;
        // 캡처를 걸어도 되는가 — **관측된 백엔드·alt 조합**으로만 판단한다(추측 없음).
        //  psmux + alt-screen 은 캡처가 스트림을 잠그므로 아예 보내지 않고, 앱이 스스로 다시 그리게 넛지한다.
        if (captureStalled || !captureAllowed(st)) { dlog('backfill', '캡처 불가(psmux + 앱 팬) → 넛지로 재그리기 · cmd=' + (st.cmd || '?')); doNudge(); return; }
        try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ t: 'cap', n: BACKFILL_LINES, st: 1 })); armBackfillWatch(); } } catch (_) { /* noop */ }
      } catch (_) { /* noop */ }
    },
    // 닫히지 않는 블록을 포기했다 — 백필은 오지 않는다. 앱이 스스로 다시 그리게 넛지한다.
    //  넛지했으니 캡처 감시도 거둔다 — 스트림은 살아 있어 다시 붙을 일이 아니다.
    blockLost: () => { try { clearBackfillWatch(); pendingPaneState = null; dlog('backfill', '미완결 블록 포기 → 넛지로 재그리기 유도'); doNudge(); } catch (_) { /* noop */ } },
    // 백필(capture 스냅샷)은 '현재 화면 전체'다 → 쓰기 전 화면+스크롤백을 비워(\e[H\e[2J\e[3J) 첫 연결 중
    //  attach~capture 사이에 먼저 흘러든 라이브 %output 과 겹쳐 줄이 중복되는 것을 막는다. 이후 라이브는 그대로 append.
    backfill: (text) => {
      try {
        clearBackfillWatch();                  // 캡처가 왔다 — 넛지 폴백은 필요 없다
        const st = pendingPaneState; pendingPaneState = null;
        dlog('backfill', 'len=' + text.length + (st ? ' +state' : ''));
        // 상태 블록을 받았으면 alt/mouse 는 applyPaneState 가 이미 진실로 동기화함(이 백필 직전). 못 받은 경우(구 서버)만
        //  옛 #252 추측 폴백: 마우스모드 ON + normal buffer 면 alt-screen 진입 보정(신선 클라·셸엔 무영향, 가드).
        if (!st && term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none'
            && term.buffer && term.buffer.active && term.buffer.active.type !== 'alternate') {
          term.write('\x1b[?1049h');
        }
        term.write('\x1b[H\x1b[2J\x1b[3J\x1b[0m'); term.write(text);
        // 커서 복원(#1092 버그2·3) — capture 텍스트엔 최종 커서위치가 없고, capture 는 pane 높이만큼(빈 줄 포함) 그려
        //  커서가 '쓴 마지막 줄'(대개 화면 맨 아래)에 남는다 → 프롬프트는 위, 입력/커서는 아래로 어긋남. tmux 실커서로 되돌린다.
        //  (cx/cy 는 0-based·가시영역 기준 → xterm CUP 은 1-based.)
        if (st && st.hasCursor) writeCursor(st);
      } catch (_) { /* noop */ }
    },
    // tmux control 스트림의 %exit — 이 attach 클라가 끝났다는 뜻일 뿐, '세션이 죽었다'는 뜻은 아니다
    //  (게이트웨이 재배포로 attach PTY 가 kill 돼도 %exit 이다). 그래서 여기서 종료를 단정하지 않고, 곧바로
    //  재연결해 서버에게 물어본다(살아있으면 그대로 붙고, 진짜 없으면 4410 이 와서 종료 배너). 짧은 지연으로 빠르게 판정.
    //  ⚠ 400ms 빠른 재판정은 **버틴 연결에만** 준다(#3546). 안 그러면 붙자마자 죽는 판에서
    //   이 값이 매번 400 으로 되돌아가 0.4초 간격 무한 루프가 된다(그게 실제로 났다).
    onExit: () => { if (connProven) reconnectDelay = 400; try { sock.close(); } catch (_) { /* noop */ } },
  });
  sock.onopen = () => {
    dlog('ws', 'open');
    //  ⚠ denyRetries 를 여기서 되돌리지 않는다 — 종전 주석은 «4403 은 open 전에 갈린다» 를 전제했는데
    //   서버는 조용히 끊지 않으려고 `handleUpgrade` 로 핸드셰이크를 **완료한 뒤** `close(4403)` 한다(#835).
    //   그래서 거부에서도 onopen 이 먼저 뜨고, 여기서 되돌리면 상한이 영영 차지 않아 6초 간격 무한 재시도가
    //   된다(실측 2026-09-09: 「연결 확인 중… (14회째)」 — ws open → 16ms 뒤 close 4403 의 반복).
    //   «열렸다» 는 입장 허가의 반증이 못 된다. 실제 반증은 **서버가 보낸 바이트**다 → onmessage 에서 되돌린다.
    //  나머지(attempts·gaveUp·reconnectDelay)는 아래 stableTimer 가 «버텼다» 를 확인한 뒤에 되돌린다.
    if (didBackfill) void reloadIfNewBuild('재연결');   // 재연결 = 롤의 흔적일 수 있다(위 «새 판 자가 적용»)
    connecting = false; wasConnected = true;
    connProven = false;
    clearTimeout(stableTimer);
    stableTimer = setTimeout(markConnProven, CONN_STABLE_MS);
    syncedThisConn = false; // 이 연결에서 재접속 상태동기(t:'st')를 아직 안 보냄
    nudgeTries = 0; needBackfill = !didBackfill; wantRedrawCap = false; // 넛지 상한·백필/재캡처 대기는 '연결 단위'
    lastKnownState = null;  // 백엔드·팬 상태는 이 연결에서 다시 관측한다(옛 연결 사본으로 캡처를 판정하지 않는다)
    mouseResetTries = 0;    // 복구 시도 상한은 '연결 단위' — 새로 붙으면 다시 시도한다(그 사이 환경이 달라졌을 수 있다)
    statusEl.textContent = '연결됨'; statusEl.className = 'status ok';
    lastCols = 0; lastRows = 0; // 재attach 후 사이즈 강제 재동기화(→ control mode: refresh-client -C 재전송)
    applyFit(); setTimeout(applyFit, 350);
    initialSettleRedraw(); // 첫 연결 1회: 폰트 준비 후 자동 화면복구(초기 어긋남 방지)
    //  초점은 첫 연결 · [화면 복구] 에만, 사람이 다른 칸에 쓰지 않을 때만(#6458 focusOnOpenOk 머리말). 비치는(고르지 않은) 카드 · 숨겨 붙인 액자도
    //   초점을 두고 간다(glassIdle · #4794 — 보이게 되면 세션 화면이 focus 를 보낸다).
    const firstOpen = focusOnNextOpen;
    focusOnNextOpen = false;
    if (focusOnOpenOk({ first: firstOpen, glassIdle, hidden: frameHiddenNow(), mobileDock: mobileDockOn(), typing: typingInFrame() || typingInParent() })) term.focus();
    if (AUTOSEND && !autosendDone) { autosendDeadline = Date.now() + 12000; autosendLastOut = Date.now(); scheduleAutosend(); }
  };
  sock.onmessage = (e) => {
    //  #6933 — 담당이 바뀐 대화라 서버가 Enter를 넘기지 않았다(서버의 submit-gate). 하네스의 출력은 바이너리로만 온다.
    if (typeof e.data === 'string' && e.data.startsWith('{"t":"held"')) {
      toast('담당이 바뀌어 보내지 않았습니다. 세션 담당에서 대화를 다시 열어야 합니다. 쓴 글은 입력칸에 남아 있으니 다시 열기 전에 복사하세요.');
      return;
    }
    const bytes = (e.data instanceof ArrayBuffer) ? new Uint8Array(e.data) : (typeof e.data === 'string' ? new TextEncoder().encode(e.data) : null);
    if (!bytes) return;
    denyRetries = 0;   // 서버가 실제로 바이트를 보냈다 = 입장 허가 확정(onopen 은 4403 거부에서도 뜬다 — 위 머리말)
    ctrl.feed(bytes);
    if (AUTOSEND && !autosendDone) autosendLastOut = Date.now();
    if (ctrl.isControl()) {
      // 첫 연결: 현재 화면+스크롤백 백필(상태 포함). 재연결: 백필은 생략(스크롤백 truncate 방지 — 중복 방지)하되
      //  상태만(t:'st') 1회 동기화해 재접속 갭에 놓친 마우스-off/alt-off 로 인한 stuck 을 해소(#1092 버그1).
      // ⚠ 첫 연결에서 **캡처를 곧바로 걸지 않는다** (#1541 실측). psmux 는 alt-screen 팬에 capture-pane 을
      //  걸면 제어 스트림 전체가 멈춘다(`%begin` 뒤 무한 무응답 — 앱 출력·리사이즈까지 통째로 막힌다).
      //  그래서 먼저 상태만 물어(t:'st') 백엔드와 alt 여부를 확인하고, 안전할 때만 캡처를 건다(아래 state 핸들러).
      if (!didBackfill) { didBackfill = true; try { sock.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ } }
      else if (!syncedThisConn) { syncedThisConn = true; try { sock.send(JSON.stringify({ t: 'st' })); } catch (_) { /* noop */ } }
    }
  };
  sock.onclose = (e) => {
    if (ws !== sock) return; // 교체된 옛 소켓의 close 는 무시
    paintQuestion(null);
    dlog('ws', 'close ' + ((e && e.code) || ''));
    clearTimeout(stableTimer);   // 이 연결은 «버팀» 을 증명하지 못했다
    connecting = false;
    if (e && e.code === 4410) { onSessionGone(); return; } // 세션 종료 확정(#835) — 복원 가능하면 되살리고(#1059 E), 아니면 종료 배너
    if (e && e.code === 4403) { // 서버가 입장 거부. 단, 일시장애(재배포 직후 tmux 과부하)로 인한 '가짜 4403'일 수 있어(#687)
      //  바로 게이트를 띄우지 않고 MAX_DENY_RETRIES 만큼 재시도 — 일시장애면 곧 복구돼 붙고, 진짜 거부면 계속 4403 이라
      //  아래 게이트로 간다(무한 재연결은 여전히 막힘). 리셋은 onopen 이 아니라 **첫 수신 바이트**에서 한다(위 머리말).
      if (++denyRetries <= MAX_DENY_RETRIES) { scheduleReconnect('연결 확인 중…'); return; }
      clearTimeout(reconnectTimer);
      gate('이 세션에 입장할 수 없습니다.\n\n프로젝트 팀원만 입장할 수 있습니다. 폴더를 옮겼거나 프로젝트를 지웠다면 이 세션이 프로젝트에 연결되어 있지 않을 수도 있습니다. 프로젝트 페이지에서 이 세션이 있는지 확인해 주세요.');
      return;
    }
    // 4462(노드 오프라인) — 재시도는 **유지**한다(노드가 켜지면 그대로 붙는다. 그게 이 코드의 정책이다).
    //  다만 이유는 말한다: 지금까지는 원인 불명의 '재연결 중…' 만 떠서, 사용자도 우리도 무엇이 문제인지
    //  화면만 보고는 알 수 없었다(실측 #1541 — 노드가 다른 게이트웨이에 붙어 있던 걸 이 화면으로는 끝내 못 봤다).
    if (e && e.code === 4462) {
      // 초기 구간은 1초 고정으로 촘촘히(위 offlineTries 주석) — 재배포로 노드가 잠깐 끊긴 경우가 대부분이다.
      if (++offlineTries <= OFFLINE_FAST_TRIES) { reconnectDelay = OFFLINE_FAST_MS; attempts = Math.max(0, attempts - 1); }
      scheduleReconnect('이 세션이 있는 컴퓨터에 연결되지 않습니다. 다시 연결하는 중…');
      return;
    }
    scheduleReconnect(wasConnected ? '연결이 끊겼습니다. 다시 연결하는 중…' : '재연결 중…');
  };
  sock.onerror = () => { /* onclose 가 뒤따른다 */ };
}

let explorerLoaded = false;
function toggleExplorer() {
  explorerEl.classList.toggle('open');
  if (explorerEl.classList.contains('open') && !explorerLoaded) { explorerLoaded = true; loadDir(''); }
  setTimeout(doResize, 180); // 폭 변화 후 재맞춤(트랜지션 ~140ms)
}
