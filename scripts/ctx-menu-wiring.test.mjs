// #3784 — 우클릭 메뉴 배선 테스트. 「어느 화면에 표(data-ctx)가 있고, 그 표를 받는 제공자가 있나」를 소스에서 못 박는다.
//  왜 소스 텍스트인가: 이 기능은 값이 아니라 **배선**이다 — 표는 달았는데 제공자가 없으면 우클릭해도 브라우저 메뉴만
//  뜨고, 콘솔에 아무것도 안 남는다(조용한 실패). 화면을 눌러 보지 않으면 리뷰로도 안 잡힌다.
//  엔진 자체(showCtxMenu)는 DOM 이 필요해 여기서 돌리지 않는다 — tidyRows 만 순수 로직이라 문자열로 확인한다.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

// ── 모든 web/**/*.ts 를 모은다 ──
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== "standalone") walk(p, out); }
    else if (p.endsWith(".ts") && !p.endsWith(".d.ts")) out.push(p);
  }
  return out;
}
const files = walk(join(root, "web"));
const ALL = files.map((p) => [p.slice(root.length + 1), readFileSync(p, "utf8")]);
const src = Object.fromEntries(ALL);

// E1. 표(data-ctx)로 쓰인 종류 전부에 제공자(registerCtx)가 있다 — 빠진 표는 조용히 죽는 우클릭이다.
const kinds = new Set();
for (const [, s] of ALL) {
  for (const m of s.matchAll(/'data-ctx':\s*'([a-z-]+)'/g)) kinds.add(m[1]);
  for (const m of s.matchAll(/dataset\.ctx\s*=\s*'([a-z-]+)'/g)) kinds.add(m[1]);
  for (const m of s.matchAll(/'data-ctx':\s*(?:own \? null : )?isFolder \? '([a-z-]+)' : '([a-z-]+)'/g)) { kinds.add(m[1]); kinds.add(m[2]); }
}
ok(kinds.size >= 12, `E1a 표 종류 ${kinds.size}종(세션·프로젝트·앱·알림·위키·보드…)`);
const registered = new Set();
for (const [, s] of ALL) {
  for (const m of s.matchAll(/registerCtx\('([a-z-]+)'/g)) registered.add(m[1]);
  for (const m of s.matchAll(/for \(const kind of \[([^\]]+)\]\) registerCtx\(kind, /g)) for (const k of m[1].matchAll(/'([a-z-]+)'/g)) registered.add(k[1]);
}
for (const k of kinds) ok(registered.has(k), `E1b data-ctx="${k}" 를 받는 registerCtx 가 있다`);

// E2. 여섯 화면 전부에 표가 달렸다.
ok(/'data-ctx-surface':\s*'home'/.test(src["web/v2/views.ts"]), "E2 홈 — 표면");
ok(/'data-ctx':\s*'app'/.test(src["web/v2/views.ts"]), "E2 홈 — 최근 앱 타일");
ok(/'data-ctx-surface':\s*'inbox'/.test(src["web/v2/views.ts"]), "E2 확인할 것 — 표면(세션 행은 #4180 에서 걷었다 — 알림 이력만 그린다)");
ok(/'data-ctx':\s*'noti'/.test(src["web/v2/notifications.ts"]), "E2 확인할 것 — 알림 행");
ok(/'data-ctx':\s*'session'/.test(src["web/session-chat.ts"]) && /head\.dataset\.sid = t\.id/.test(src["web/session-chat.ts"]), "E2 AI 세션 — 머리줄(대상이 바뀌면 sid 도 바뀐다)");
{ const main = src["web/v2/main.ts"], views = main.split("= renderSession(").slice(1).map((x) => x.slice(0, 2600));
  ok(views.length === 2 && views.every((x) => /\n\s+doors: \(t\) => /.test(x)), "E2 AI 세션 — 세션 정보의 담당과 실행 이력은 프로젝트 안과 새 창(?solo=1) 양쪽에 선다"); }
ok(/door\.dataset\.ctx = 'project'/.test(src["web/v2/panes.ts"]) && /bindCtxSurface\(wrap/.test(src["web/v2/panes.ts"]), "E2 프로젝트 — 문패 + 곁칸 표면");
ok(/class: 'v2-pg-row'[^\n]*\.\.\.\(g\.id \? \{ 'data-ctx': 'project', 'data-pid': String\(g\.id\) \} : \{\}\)/.test(src["web/v2/side.ts"]), "E2 사이드바 홈 — 프로젝트 묶음 머리줄(#6565). 「프로젝트 없음」 묶음에는 없다");
ok(/'data-instance': inst\.id, 'data-anch': inst\.id, 'data-ctx': 'inst'/.test(src["web/v2/side.ts"]), "E2 사이드바 — 세션 행과 열린 앱 행은 한 붓이다(세션이면 셸이 세션 메뉴를 붙인다 — ctx-shell 의 inst)");
ok(/'data-ctx':\s*'wikicat'/.test(src["web/v2/side.ts"]), "E2 위키 — 사이드바 분류");
ok(/'wikidoc'/.test(src["web/wiki-table.ts"]) && /'data-ctx':\s*'wikipage'/.test(src["web/wiki-doc.ts"]), "E2 지식 — 표 행·문서 본문");
ok(/'data-ctx':\s*'pboard'/.test(src["web/projects/rows.ts"]) && /'data-ctx':\s*'ptask'/.test(src["web/projects/rows.ts"]), "E2 프로젝트 보드 — 프로젝트 행·작업 행");
//  (#4970) 리브 카드는 세 자리(세션 입력칸 위 · 곁칸 «리브» · 리브 화면)가 같이 쓰는 한 벌(web/liv-cards.ts)로 옮겼다 — 문단 메뉴는 거기, 표면은 리브 화면.
ok(/bindCtx\(para/.test(src["web/liv-cards.ts"]) && /bindCtxSurface\(wrapEl/.test(src["web/liv.ts"]), "E2 리브 — 제안 문단 + 표면");
ok(/bindCtx\(box/.test(src["web/chat-view.ts"]) && /bindCtx\(ask/.test(src["web/chat-view.ts"]), "E2 대화창 — AI 의 답 + 내 말");

// E3. 곁칸 부품 — 지식·할 일·보관·미리보기·앱·웹·뷰어.
const P = src["web/v2/panes-parts.ts"];
//  태스크(종전 «할 일») 부품은 제 파일로 나갔다(#4084 panes-tasks.ts) — 곁칸 부품 전체로 세되, 그 파일에도 메뉴가 붙어 있는지 따로 본다.
const PT = src["web/v2/panes-tasks.ts"];
ok(((P + PT).match(/bindCtx\(/g) || []).length >= 6, "E3 곁칸 부품 bindCtx 6곳 이상(지식·태스크·미리보기·앱·웹·뷰어)");
ok(/bindCtx\(row, /.test(PT), "E3 태스크 줄에도 우클릭 메뉴가 붙는다(부품이 파일을 옮겨도 메뉴는 따라간다)");
ok(/'pn-arow'[^\n]*'data-ctx':\s*'session'/.test(P), "E3 보관한 세션 행 = 세션 표");

// E4. 배선은 bubble 단계 — 제 메뉴를 가진 자리(자료 칸·레일 독·곁칸 탭)가 먼저 받고 preventDefault 하면 비켜 준다.
const R = src["web/v2/ctx-registry.ts"];
ok(/root\.addEventListener\('contextmenu', onCtx\);/.test(R), "E4a contextmenu 는 bubble(capture 아님)");
ok(/if \(e\.defaultPrevented \|\| e\.shiftKey\) return;/.test(R), "E4b 이미 처리된 이벤트·⇧우클릭은 비켜 준다");
ok(/EDIT_SEL/.test(R) && /input, textarea/.test(R), "E4c 글 치는 칸은 브라우저 메뉴");
ok(/if \(!got\) return;/.test(R), "E4d 할 말이 없으면 preventDefault 하지 않는다(브라우저 메뉴)");

// E5. 종전 호출자(자료 칸·레일·곁칸 탭)는 손대지 않고 엔진만 바뀌었다.
ok(/export function ctxMenu\(x: number, y: number, rows: CtxRow\[\], opts\?: CtxOpts\): void \{\s*showCtxMenu\(x, y, rows, opts\);/.test(src["web/v2/panes-kit.ts"]), "E5a panes-kit.ctxMenu → showCtxMenu 위임");
ok(/ctxMenu\(e\.clientX, e\.clientY, rows\)/.test(src["web/v2/panes-files.ts"]), "E5b 자료 칸 우클릭 그대로");
ok(/dockMenu\(e\.clientX, e\.clientY/.test(src["web/v2/rail.ts"]), "E5c 레일 독 우클릭 그대로");

// E6. 셸 부팅·클래식 부팅 둘 다 배선을 건다(액자 안은 다른 문서다).
ok(/mountCtxMenus\(document\.body, \{ longPress: true, menuKey: true \}\)/.test(src["web/v2/main.ts"]) && /mountCtxShell\(\{/.test(src["web/v2/main.ts"]), "E6a 셸 부팅");
ok(/mountClassicCtx\(\);/.test(src["web/main.ts"]) && /mountCtxMenus\(document\.body/.test(src["web/classic-ctx.ts"]), "E6b 클래식 부팅");
ok(/'lively:open-route'/.test(src["web/v2/main.ts"]) && /'lively:open-route'/.test(src["web/v2/ctx-registry.ts"]), "E6c 액자 → 셸 화면 옮기기 통로");

// E7. 스타일 — 새 시트가 index.html 에 걸렸고, #v2-root 밖(body)에 뜨는 아이콘의 획 규칙이 있다(#2016 §8 함정).
const HTML = read("public/index.html");
ok(HTML.includes('styles/49-v2-ctx.css'), "E7a 49-v2-ctx.css 링크");
ok(/\.pn-ctx-svg \{[^}]*fill: none;[^}]*stroke: currentColor/.test(read("public/styles/49-v2-ctx.css")), "E7b body 밑 아이콘 획 규칙");

// E8. 메뉴는 누른 대상 하나의 것만(#6565) — 항목을 찾았으면 표면 · 빈 자리 행을 잇지 않는다. 실제 동작은 ctx-target-only-runtime.test.mjs 가 잰다.
ok(/const seen = new Set<string>\(\);/.test(R) && /const fresh = add\.filter\(\(r\) => r\.sep \|\| !seen\.has\(r\.label\)\)/.test(R)
  && /put\(item\.rows\);\s*return done\(item\.title, item\.sub\);\s*\}\s*const auto = autoItem\(target, ev\.root\);/.test(R) && /if \(surface\) put\(surface\.rows\);\s*put\(common\('blank'\)\);/.test(R), "E8 항목의 행을 냈으면 거기서 끝난다 — 표면 · 빈 자리 행은 항목이 없을 때만");
//  줄에 [⋯] 가 있는 클래식 표는 그것을 대신 누른다 — 우클릭과 [⋯] 가 두 벌이 되지 않게.
ok(/for \(const kind of \['pboard', 'ptask'\]\) registerCtx\(kind, \(hit\) => \(\{ rows: \[\], more: hit\.el\.querySelector<HTMLElement>\(':scope > \.pjv-trow \.pjv-trow-more'\) \}\)\);/.test(src["web/classic-ctx.ts"]), "E8c 보드의 프로젝트 · 태스크 줄 — 우클릭은 [⋯] 와 같은 메뉴");
const SR = src["web/v2/side.ts"].slice(src["web/v2/side.ts"].indexOf("export function sessionCtxRows("), src["web/v2/side.ts"].indexOf("export function projectCtxRows("));
ok(/const key = 'sess:' \+ s\.id;/.test(SR) && /isInstancePinned\(key\)/.test(SR) && /toggleInstancePin\(key\)/.test(SR) && !/togglePin\(/.test(SR), "E8d 세션의 「맨 위에 고정」 은 사이드바 목록이 읽는 열쇠(sess:)에 적는다");
//  브라우저 기본 창(prompt · confirm)은 메뉴가 부르는 자리에 없다 — 우리 창만 쓴다.
for (const f of ["web/v2/ctx-shell.ts", "web/v2/ctx-menu.ts", "web/v2/side.ts", "web/classic-ctx.ts", "web/wiki-doc-menu.ts", "web/wiki-data.ts", "web/wiki-doc.ts", "web/wiki-category.ts", "web/wiki-table.ts"]) {
  const run = src[f].split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  ok(!/window\.(prompt|confirm)\(|(?<![\w.])(?:confirm|prompt)\(/.test(run), `E8e ${f} — 브라우저 기본 창을 안 쓴다`);
}
ok(/const sidFromId = id\.startsWith\('sess:'\) \? id\.slice\(5\) : '';/.test(src["web/v2/ctx-shell.ts"]), "E8b 열린 앱 행 — 'sess:' id 로 세션 메뉴를 붙인다(route 는 홈 목록만 채운다)");

// E9. 엔진 — 구분선 정리(앞·뒤·연속) 규칙이 tidyRows 에 있다.
const M = src["web/v2/ctx-menu.ts"];
ok(/export function tidyRows/.test(M) && /while \(out\.length && out\[out\.length - 1\]\.sep\) out\.pop\(\);/.test(M), "E9 tidyRows 구분선 정리");
ok(/case 'ArrowDown'/.test(M) && /case 'ArrowRight'/.test(M) && /case 'Escape'|e\.key === 'Escape'/.test(M), "E9 키보드(↑↓ → Esc)");

// E10. 터미널(별 문서) — 메뉴와 Cmd+C가 브라우저 선택 또는 앱의 복사 키를 사용한다.
const T = read("web/standalone/terminal.ts");
ok(/wireTermCtxMenu\(host\);/.test(T) && /function wireTermCtxMenu\(host: HTMLElement\)/.test(T), "E10a 터미널 우클릭 배선");
ok(/if \(e\.shiftKey \|\| IS_MOBILE\) return;/.test(T), "E10b ⇧우클릭·모바일은 브라우저 메뉴");
ok(/if \(plan\.copy === 'sel'\) copyText\(sel, false, true\);\s*else if \(plan\.copy === 'app' && copySequence\) copyAppSelection\(copySequence\);/.test(T) && /const plan = ctxCopyPlan\(sel, appSel, link\);/.test(T), "E10c 브라우저 선택은 직접 복사하고 앱 선택에는 그 앱의 복사 키를 보낸다");
// 우클릭의 누름·뗌을 xterm 에 안 넘긴다 — 넘기면 앱 선택(appDragSelect)이 «제자리 클릭» 으로 풀리고 셸 화면은 rightClickSelectsWord 로 선택이 갈린다(원준님 실측).
ok(/const eat = \(e: MouseEvent\): void => \{ if \(e\.button === 2 && !e\.shiftKey && !IS_MOBILE\) \{ e\.stopPropagation\(\); e\.preventDefault\(\); \} \};\s*host\.addEventListener\('mousedown', eat, true\);\s*host\.addEventListener\('mouseup', eat, true\);/.test(T), "E10f 우클릭 누름·뗌은 capture 에서 삼킨다(xterm·앱에 안 간다)");
const menuCopyRow = T.slice(T.indexOf("{ label: '복사', hint: plan.copy"), T.indexOf("{ label: '링크 복사', hint: shortLink"));
ok(/const copySequence = appCopySequence\(appMouseTracking\(\)\);/.test(T) && /const appSelSeen = !!copySequence && appDragSelect;/.test(T) && menuCopyRow.includes("copyAppSelection(copySequence)") && !menuCopyRow.includes("appDragSelect"), "E10g 복사 메뉴는 열릴 때 관측한 앱 선택과 그 앱의 복사 키를 사용한다");
// 여러 줄 드래그 뒤 단어 위에서 우클릭 → [복사 3자](원준님 실측, #3778): xterm 이 element 의 contextmenu 에서 rightClickSelectsWord 로
//  커서 밑 단어를 선택했고, 우리 bubble 리스너는 그 뒤에 돌아 그 단어를 읽었다. 옵션을 끄고, contextmenu 를 capture 에서 받고,
//  웹 선택·앱 선택이 둘 다 있으면 더 최근 것을 고른다.
ok(/rightClickSelectsWord: false,/.test(T) && !/rightClickSelectsWord: true/.test(T), "E10h xterm 우클릭 단어 선택 끔(메뉴가 우클릭의 주인)");
ok(/\], '터미널'\);\s*\}, true\);/.test(T), "E10i contextmenu 는 capture 에서 받는다(xterm 의 rightClickHandler 보다 먼저)");
ok(/const appSel = appSelSeen && \(!xsel \|\| appSelectAt >= xtermSelAt\);\s*const sel = appSel \? '' : xsel;/.test(T) && /term\.onSelectionChange\(\(\) => \{ xtermSelAt = Date\.now\(\); \}\)/.test(T), "E10j 웹 선택·앱 선택이 둘 다면 더 최근 것을 복사한다");
ok(/off: !canCopy/.test(T), "E10d 선택이 없으면 복사 행이 꺼진다");
ok(read("public/terminal.html").includes(".tctx {") && read("scripts/build-standalone.mjs").includes('"ctx-lite.ts"'), "E10e 터미널 메뉴 CSS + 번들 스탬프 입력");
// E11. 입력줄 선택·되돌리기(#3778) — 판정은 line-edit.ts 가, «실제로 배선됐는가» 는 여기서 본다.
//  (판정 규칙 40행은 src/terminal/line-edit.test.ts 가 변이로 red 를 입증해 검증한다.)
ok(/import \{ decideKey, UndoStack, countTyped, isCaretMove, SEQ, nativeUndoOk \} from '\.\/line-edit\.js'/.test(T), "E11a line-edit 판정을 실제로 들여온다(#3864 앱 되돌리기 판 판정 · #5332 캐럿 이동 판정 포함)");
// #5332 — 웹이 보내는 이동도 손으로 친 이동도 합성 되돌리기 기록을 버린다(캐럿이 옮겨진 뒤 ⌘Z 가 엉뚱한 글자를 지우던 것).
ok(/if \(!undoBusy && isCaretMove\(d\)\) undoStack\.reset\(\);/.test(T) && /if \(d === '\\r' \|\| isCaretMove\(d\)\) undoStack\.reset\(\);/.test(T), "E11a2 캐럿 이동은 sendInput·handleTermData 두 문에서 기록을 버린다");
// 순서가 규칙이다 — Alt+화살표 블록이 먼저 먹으면 ⌥Shift+←/→(단어 선택)가 «그냥 단어이동» 이 되어 선택이 안 선다.
ok(T.indexOf("if (handleLineEditKey(e)) return false;") > 0
  && T.indexOf("if (handleLineEditKey(e)) return false;") < T.indexOf("const wordSeq = e.key === 'ArrowLeft'"), "E11b 선택 판정이 Alt+화살표 블록보다 먼저 온다");
// ★IME 안전 — «선택을 지우고 그 글자로 갈아치우기» 갈래는 preventDefault 를 하면 안 된다(조합 시작 keyCode 229 가 섞여 있다).
//  여러 행 선택(#3870)은 지우기가 비동기라 보통 글자만 삼켜 두었다가 보내고, 조합 시작 키(229)는 삼키지 않고 선택만 거둔다.
ok(/if \(act\.k === 'delThenPass'\)[\s\S]{0,1200}?deleteSel\(\);\s*return false;\s*\}\s*\n\s*e\.preventDefault\(\)/.test(T)
  && /if \(e\.keyCode === 229 \|\| Array\.from\(e\.key \|\| ''\)\.length !== 1\) \{ clearSel\('ime-multirow'\); return false; \}/.test(T), "E11c delThenPass 는 preventDefault 앞에서 돌아간다(한글 조합을 막지 않는다)");
ok(/if \(e\.isComposing\) return \{ k: 'clear' \};/.test(read("web/standalone/line-edit.ts")), "E11d 조합 중에는 지우지 않는다");
// 좌표를 «기억» 하지 않고 그릴 때마다 다시 잰다 — 앱이 다시 그려도 어긋나지 않는 이유.
ok(/term\.onRender\(drawSel\)/.test(T) && /term\.onScroll\(drawSel\)/.test(T), "E11e 선택 표시는 렌더·스크롤마다 새로 계산한다");
// 안전장치 — 선택을 시작한 줄의 내용이 바뀌었으면 좌표를 믿지 않는다(잘못 세면 사람 글자를 더 지운다).
ok(/bufRowText\(y\) !== was\) return true/.test(T) && /if \(selStale\(r\)\) \{ clearSel\('stale-row'\)/.test(T), "E11f 선택한 행들이 바뀌었으면 지우지 않고 취소한다");
ok(/if \(d === '\\r'(?: \|\| isCaretMove\(d\))?\) undoStack\.reset\(\)/.test(T), "E11g 보내고 나면 되돌릴 것을 버린다");
ok(/lineSelect: !!selI\.checked/.test(T) && /p\.lineSelect !== false/.test(T), "E11h 선택 흉내를 끄는 설정이 있다");
ok(read("public/terminal.html").includes(".term-sel {"), "E11i 선택 표시 CSS");
ok(read("scripts/build-standalone.mjs").includes('"line-edit.ts"'), "E11j 새 파일이 빌드 스탬프 입력에 들어간다");


// E11. 아이콘(SVG) 위 우클릭 — 종전엔 `instanceof HTMLElement` 가드가 **SVGElement 를 통째로 걸러** 네이티브 메뉴가 떴다
//  (원준님 실측 2026-09-12: 홈 앱 타일·아카이브 표의 아이콘. 우리 화면은 아이콘이 거의 다 SVG 라 구멍이 넓었다).
//  ⚠ 주석 오탐 주의 — 이 파일의 머리말이 그 가드를 «쓰지 않는다» 고 인용한다. 실행 줄만 본다(오늘 세 번 밟은 함정).
const Rcode = R.split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*")).join("\n");
ok(!/instanceof HTMLElement/.test(Rcode), "E11a 배선의 **실행 줄** 에 instanceof HTMLElement 가드가 없다(SVG 를 거른다)");
ok(/const t = e\.target as Element \| null;\s*if \(!t \|\| t\.nodeType !== 1 \|\| typeof t\.closest !== 'function'\) return;/.test(R), "E11b 대상은 Element 로 받는다(nodeType·closest 로만 가린다)");
ok(/const dset = \(n: Element\): DOMStringMap \| undefined =>/.test(R), "E11c data-* 는 SVGElement 에서도 읽는다(dset)");
// E12. 제공자가 던져도 네이티브로 떨어지지 않는다 — 던지면 preventDefault 가 안 돌아 브라우저 메뉴가 뜬다.
ok(/try \{ item = norm\(p\(hit, ev\)\); \} catch \(_\) \{ item = null; \}/.test(R), "E12a 항목 제공자 예외 격리");
ok(/try \{ got = collectCtx\(t, eventOf\(e, t, root, e\.clientX, e\.clientY\)\); \} catch \(_\) \{ got = null; \}/.test(R), "E12b 수집 전체 예외 격리");
ok(/try \{ present\(got, e\.clientX, e\.clientY\); \} catch/.test(R), "E12c 띄우기 예외 격리(이미 preventDefault 한 뒤)");


// E13. 뿌리는 body — 런치패드·[나] 창·통합검색·팝오버·모달이 전부 #v2-root 밖(body)에 붙는다.
//  #v2-root 에 걸면 그 위에서 우클릭이 네이티브로 떨어진다(원준님 실측 2026-09-12).
ok(/document\.body\.dataset\.ctxSurface = 'shell';\s*mountCtxMenus\(document\.body, \{ longPress: true, menuKey: true \}\)/.test(src["web/v2/main.ts"]), "E13a 셸 배선은 document.body 에 건다");
ok(/const FRAME_SEL = 'iframe, webview';/.test(R) && /const OWN_MENU_SEL = '\.pn-ctx, \.pn-ctx-scrim, \.tctx';/.test(R), "E13b 우리 메뉴는 프레임 가드가 아니라 제 가드로 가른다");
ok(/if \(t\.closest\(OWN_MENU_SEL\)\) \{ e\.preventDefault\(\); return; \}/.test(R), "E13c 메뉴 위 우클릭은 네이티브도 안 띄운다");

// E14. 아이폰은 링크를 길게 누르면 제 미리보기를 띄우고 손가락을 가져간다(pointercancel) — 그러면 550ms 타이머가 꺼져 우리 메뉴가 안 뜬다(#6565).
//  크로미움은 이 속성을 버려 화면으로는 못 본다. 그래서 스타일 글로 지킨다.
{
  const css = read("public/styles/50-mobile.css").replace(/\/\*[\s\S]*?\*\//g, "");
  ok(/(?:^|\})\s*a\[href\] \{ -webkit-touch-callout: none; \}/.test(css), "E14a 링크를 길게 눌러도 아이폰의 링크 미리보기가 뜨지 않는다");
  ok(/\.v2-phone-home-session, \.v2-home-app \{ -webkit-user-select: none; user-select: none; \}/.test(css), "E14b 홈의 세션 줄과 앱을 길게 눌러도 글이 골라지지 않는다");
}
console.log(`\n${pass} passed`);
