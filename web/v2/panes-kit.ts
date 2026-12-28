// v2/panes-kit.ts — 곁칸 부품들이 함께 쓰는 **잎 도구**(#1819 분할). 의존은 core 한 방향뿐이라 순환이 없다.
//  여기 사는 것: 아이콘 · 인증 헤더 · 파일 종류 판정(미리보기 방식) · 이름 겹침 회피 · 그 자리 우클릭 메뉴.
//  부품 자신(세션·자료·지식…)은 panes-parts.ts / panes-files.ts 에 산다.
import { showCtxMenu, type CtxOpts, type CtxRow } from './ctx-menu.js';   // #3784 우클릭 메뉴 엔진
import { TOKEN_KEY, el, sv } from '../core.js';
import { EMBEDDED } from './embed.js';
import { PANE_ED_PATH_KEY, PANE_ED_TABS_KEY, PANE_KDOC_KEY, paneSyncTouch } from './pane-sync.js';   // #6256 곁칸 상태의 정본은 서버 — 열쇠 한 벌 · 고치면 알린다
import { tabNum, type TabKey } from '../lib/tab-key.js';
import { noteViewerList, viewerListOf } from '../lib/pane-tabs.js';   // #5577 세션마다 열어 둔 뷰어 탭의 저장 꼴
import { iconPath } from '../lib/icon-paths.js';   // #4233 선 아이콘 한 벌
import { plainMd } from '../lib/kn-links.js';         // #4443 지식 제목의 마크다운 강조 표식 떼기

// ── 아이콘(스트로크 SVG) ──────────────────────────────────────────────────────
//  #4233: 그림은 lib/icon-paths.ts 한 벌에서 온다. 여기 있던 표는 그리로 옮겼다(같은 뜻이 두 모양으로 갈리지 않게).
//  우측 사이드바가 부르던 이름 가운데 그 표의 이름과 다른 것만 아래에서 잇는다.
//   · chev · box · globe: 같은 그림이 그 표에 다른 이름으로 있다.
//   · spark · doc · clock · gear · share: 같은 이름이 다른 모양으로 있다. 고르지 않은 그림이라 모양을 지켰다(pn-*).
const PN_NAME: Record<string, string> = {
  chev: 'chevR', box: 'archive', globe: 'web',
  spark: 'pn-spark', doc: 'pn-doc', clock: 'pn-clock', gear: 'pn-gear', share: 'pn-share',
};
/** 우측 사이드바가 부르는 이름 → 그림 표(ICONS)의 이름. 시험이 이 함수로 이름이 표에 있는지 본다. */
export const pnIconName = (name: string): string => (Object.prototype.hasOwnProperty.call(PN_NAME, name) ? PN_NAME[name] : name);
export function pnIcon(name: string, cls = 'pn-i'): SVGElement {
  return sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, sv('path', { d: iconPath(pnIconName(name), 'pn-doc') }));
}


export const authHeaders = (): Record<string, string> => {
  const t = ((): string => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; } })();
  return t ? { authorization: 'Bearer ' + t } : {};
};

// ══ 자료 — 공유 폴더에 쌓인 것. 끌어다 놓으면 올라간다 ═══════════════════════════
export type FileItem = { name: string; path: string; type: 'dir' | 'file'; size: number; mtime: number; empty?: boolean };
// 기계가 만드는 잡음 파일 — 자료 칸에서 가린다. AGENTS.md·CLAUDE.md 는 **여기 없다**: 일반 파일과 똑같이 보이고
//  열리고 지워진다(#4064, 상민 2026-09-17). ⚠ 프로젝트 규칙은 AGENTS.md 안에만 산다 — 지우면 규칙도 같이 지워지고,
//  서버는 다음 재생성 때 빈 규칙으로 새로 만든다.
export const MACHINE_FILES = new Set(['.DS_Store', 'package-lock.json', 'yarn.lock']);
export const NOISE_RE = /\/(__pycache__|node_modules|dist|build|\.next|coverage|venv)\//;
export const TRASH_DIR = '휴지통';
const isImg = (n: string): boolean => /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(n);
// 아이콘이 아니라 **내용이 보이게**(원준 2026-08-20) — kind 가 미리보기 방식을 정한다.
//  img=그대로 · pdf/page=축소해 실제로 렌더 · text=앞부분을 글자로 · video=첫 프레임 ·
//  office=문서를 풀어 앞부분을 글자·표로(#3778) · audio=소리(썸네일 없음) · file=아이콘.
//  ⚠ 여기서 'file' 은 **썸네일이 없다**는 뜻이지 «미리보기가 없다»가 아니다 — 뷰어(panes-parts)는
//   file 도 공용 렌더러(lib/file-preview)로 보내 압축 목록·16진까지 그린다. 두 뜻을 섞지 말 것.
const TEXTY = /\.(md|markdown|txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|conf|env|sql|sh|bash|zsh|ps1|py|rb|go|rs|java|kt|swift|c|h|cpp|cc|hpp|cs|php|pl|lua|r|ts|tsx|js|jsx|mjs|cjs|css|scss|less|xml|svg|gitignore|dockerfile|makefile)$/i;
/** #6629 파일 탭의 얼굴(아이콘 · 색) — 종류마다 다르게. 원준 2026-12-20 «이미지든 비디오든 다 탭에 똑같은 것도 맘에 안 든다».
 *  탭 줄이 아이콘만 남아도(#6229 밀집) 그림 · 영상 · PDF · 시안 · 표 · 코드가 갈린다. 자료 칸의 종류 이름(kindOf().type)과 같은 갈래.
 *  모르는 이름(아직 파일이 서기 전의 «뷰어»)은 문서 얼굴 — 이름이 서면 한 번 바뀐다. */
export function fileFace(name: string): { icon: string; color: string } {
  const n = String(name || '');
  if (isImg(n)) return { icon: 'img', color: 'ctx' };
  if (/\.(mp4|webm|mov|m4v|ogv|mkv|avi)$/i.test(n)) return { icon: 'play', color: 'learn' };
  if (/\.(mp3|wav|m4a|aac|flac|ogg|oga|opus)$/i.test(n)) return { icon: 'play', color: 'bell' };
  if (/\.pdf$/i.test(n)) return { icon: 'doc', color: 'deck' };
  if (/\.html?$/i.test(n)) return { icon: 'window', color: 'web' };
  if (/\.(csv|tsv|xlsx|xlsm|xls|ods|numbers)$/i.test(n)) return { icon: 'grid', color: 'agile' };
  if (/\.(pptx|pptm|ppt|key|odp)$/i.test(n)) return { icon: 'deck', color: 'deck' };
  if (/\.(json|jsonl|ya?ml|toml|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sh|sql|css|scss|xml)$/i.test(n)) return { icon: 'code', color: 'proj' };
  return { icon: 'doc', color: 'tags' };
}
export function kindOf(p: string): { kind: string; type: string } {
  if (isImg(p)) return { kind: 'img', type: '그림' };
  if (/\.pdf$/i.test(p)) return { kind: 'pdf', type: 'PDF' };
  if (/\.html?$/i.test(p)) return { kind: 'page', type: '시안' };
  if (/\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(p)) return { kind: 'video', type: '영상' };
  if (/\.(mp3|wav|m4a|aac|flac|ogg|oga|opus)$/i.test(p)) return { kind: 'audio', type: '소리' };
  if (/\.(md|markdown|txt)$/i.test(p)) return { kind: 'text', type: '문서' };
  if (/\.(csv|tsv)$/i.test(p)) return { kind: 'text', type: '표' };
  if (/\.(xlsx|xlsm|ods|numbers)$/i.test(p)) return { kind: 'office', type: '표' };
  if (/\.(pptx|pptm|key|odp)$/i.test(p)) return { kind: 'office', type: '장표' };
  if (/\.(docx|docm|hwpx?|odt|pages|epub)$/i.test(p)) return { kind: 'office', type: '문서' };
  if (/\.xls$/i.test(p)) return { kind: 'file', type: '표' };
  if (/\.ppt$/i.test(p)) return { kind: 'file', type: '장표' };
  if (/\.(doc|rtf)$/i.test(p)) return { kind: 'file', type: '문서' };
  if (/\.(zip|tar|gz|tgz|7z|rar|jar|war|apk)$/i.test(p)) return { kind: 'file', type: '묶음' };
  if (TEXTY.test(p)) return { kind: 'text', type: '코드' };
  return { kind: 'file', type: '파일' };
}
// 미리보기는 **작은 종이 한 장**(300×246)을 만들어 카드 크기에 맞춰 줄인다 — 글자·표가 뭉개지지 않고 비율이 산다.
export const PV_W = 300;   // 글 미리보기의 종이 폭 — 이 폭에서 글자가 읽을 만한 크기로 앉는다
/** 시안(HTML)의 종이 폭 (#762, 원준 2026-09-04: "엄청 확대된 게 썸네일에 보여서 있으나 마나").
 *  ⚠ 300px 짜리 창에 데스크톱용 페이지를 넣으면 그 페이지의 **왼쪽 300px 조각**만 보인다 — 축소가
 *   아니라 확대로 읽힌다. 논리 폭을 데스크톱만큼 주고 카드 크기로 줄여야 **한 장이 통째로** 들어온다. */
export const PV_PAGE_W = 1180;
export const PV_MAX = { pdf: 12e6, page: 4e6, text: 512e3, img: 24e6, video: 80e6, office: 12e6 } as Record<string, number>;

// ── 보기 설정(맥 파인더 문법) — 브라우저에 기억한다. 칸마다 따로 두지 않는다(한 사람의 한 습관이다). ──
export const FV_VIEW = 'lively_pn_files_view';    // 'icon' | 'list'
export const FV_SIZE = 'lively_pn_files_iconsz';  // 아이콘 한 변(px) — 파인더의 크기 슬라이더
export const FV_SORT = 'lively_pn_files_sort';    // '<key>:<asc|desc>'
export const FV_NOTE = 'lively_pn_files_note';    // '0' = 맨 위 안내를 접어 둠
export type SortKey = 'name' | 'kind' | 'size' | 'date';
/** 자료 칸의 정렬 순서 — 자료 목록(panes-files)과 뷰어의 파일 넘기기(#6629 panes-parts)가 **같은 순서**로 서게 한 자리에 둔다. */
export function sortFileItems(list: FileItem[], key: SortKey, asc: boolean): FileItem[] {
  const dir = asc ? 1 : -1;
  return list.slice().sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;   // 폴더 먼저 — 파인더 기본과 같다
    if (key === 'size') return (a.size - b.size) * dir || a.name.localeCompare(b.name, 'ko');
    if (key === 'date') return (a.mtime - b.mtime) * dir || a.name.localeCompare(b.name, 'ko');
    if (key === 'kind') { const ka = a.type === 'dir' ? '폴더' : kindOf(a.path).type; const kb = b.type === 'dir' ? '폴더' : kindOf(b.path).type; return (ka.localeCompare(kb, 'ko') || a.name.localeCompare(b.name, 'ko')) * dir; }
    return a.name.localeCompare(b.name, 'ko') * dir;
  });
}
/** 사람이 자료 칸에서 고른 정렬(기억한 값) — 없거나 모르는 값이면 최근 것 먼저. */
export function fileSortPref(): { key: SortKey; asc: boolean } {
  const [k, d] = lsGet(FV_SORT, 'date:desc').split(':');
  return { key: SORT_LABEL[k as SortKey] ? (k as SortKey) : 'date', asc: d === 'asc' };
}
export const ICON_STEPS = [64, 84, 110, 148, 196];
export const SORT_LABEL: Record<SortKey, string> = { name: '이름', kind: '종류', size: '크기', date: '날짜' };
// ── 세션 이름의 임시 자리 ─────────────────────────────────────────────────────────────
//  새 세션을 막 열면 서버 이름이 오기 전까지 부를 이름이 없다 — 첫 지시(또는 그 세션이 맡은 태스크 이름)를 미리 넣어 둔다.
//  그릇이 이 잎에 사는 이유(#4084): 세션을 여는 부품이 둘이다(panes-parts 의 새 세션 자리 · panes-tasks 의 [세션 열기]).
//  한쪽 파일에 두면 다른 쪽이 그 파일을 실행시점에 import 해야 해 순환이 생긴다(check-imports 가 막는다).
export const sessNameCache = new Map<string, string>();
/** 새 세션을 막 열었을 때 — 첫 지시를 이름으로 미리 넣어 둔다(대화 꼬리를 다시 찾지 않게). */
export function seedSessName(sid: string, text: string): void {
  sessNameCache.set(sid, text.replace(/\s+/g, ' ').slice(0, 46));
}

export const lsGet = (k: string, d: string): string => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
export const lsSet = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* 사파리 사생활 모드 등 — 기억만 못 할 뿐 */ } };

/** 붙여넣기·새 폴더가 쓰는 이름 — 같은 폴더에 이미 있으면 '이름 2' 로 번호를 올린다(파인더와 같은 규칙). */
export function freeName(taken: Set<string>, name: string): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; i < 500; i++) { const c = `${stem} ${i}${ext}`; if (!taken.has(c)) return c; }
  return `${stem} ${Date.now()}${ext}`;
}
export const stamp = (): string => {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** 그 자리에 뜨는 작은 메뉴(우클릭). 밖을 누르거나 Esc 면 닫힌다.
 *  #3784 — 엔진은 ctx-menu.ts 로 옮겼다(키보드·하위 메뉴·머리글). 이 서명은 종전 호출자(자료 칸·레일 독·곁칸 탭·
 *  사이드바 프로젝트 행)를 위해 그대로 둔다 — 같은 행 타입(CtxRow)이라 아이콘·힌트도 그냥 실어 보내면 된다. */
export function ctxMenu(x: number, y: number, rows: CtxRow[], opts?: CtxOpts): void {
  showCtxMenu(x, y, rows, opts);
}

/** 붙여넣은 파일에 사람이 알아볼 이름을 준다 — 브라우저가 주는 'image.png' 는 누구의 것인지 말해 주지 않는다.
 *  ⚠ 확장자는 **이름을 갈아끼울 때만** MIME 에서 만든다. 원래 이름의 확장자 유무로 판단하면 'image.png' 처럼
 *   확장자는 있는데 이름을 버리는 경우에 확장자까지 같이 사라진다(실측: '붙여넣은 그림 20260820-194421' 로
 *   저장돼 그림으로 인식되지 않아 미리보기가 안 떴다). */
export function attachName(f: Pick<File, 'name' | 'type'>, taken: string[]): string {
  const raw = String(f.name || '').split(/[/\\]/).pop() || '';
  const keep = !!raw && raw !== 'image.png' && raw !== 'blob';
  if (keep) return freeName(new Set(taken), raw);
  const sub = (f.type || '').split('/')[1] || 'png';
  const ext = (sub.split('+')[0].replace(/[^a-z0-9]/gi, '') || 'png').toLowerCase();   // image/svg+xml → svg
  return freeName(new Set(taken), `붙여넣은 그림 ${stamp()}.${ext}`);
}

// ── 칸 머리의 안내 한 줄 (#1819) ─────────────────────────────────────────────
//  칸이 "무엇을 담는 곳인지"가 아니라 **그래서 나에게 무슨 이득인지**를 말한다. 자료·지식처럼 계약이
//  눈에 안 보이는 칸은 이걸 모르면 덜 쓰게 된다(자료를 '이 세션 첨부'로 오해해 딱 한 개만 올리는 식).
//  접으면 그 선택을 기억한다 — 한 번 읽은 사람에게 같은 문장을 계속 보일 이유는 없다.
export function pnNote(key: string, text: string): HTMLElement {
  const note = el('div', { class: 'pn-fnote' },
    pnIcon('spark', 'pn-i sm'),
    el('p', { text }),
    el('button', {
      class: 'pn-fnote-x', type: 'button', title: '안내 접기', 'aria-label': '안내 접기', glyph: '✕',
      onclick: () => { lsSet(key, '0'); note.hidden = true; },
    })) as HTMLElement;
  note.hidden = lsGet(key, '1') === '0';
  return note;
}

// ── 지식 제목을 사람이 한눈에 읽는 한 줄로 (#1819) ───────────────────────────
//  위키 제목은 「짧은 이름 — 긴 설명」 규약을 따른다(실측: 표본 18건 중 15건이 ' — ' 를 가졌고 앞머리는
//  11~44자). 곁칸은 폭이 300px 남짓이라 전문을 그대로 걸면 슬러그처럼 읽히는 글자 덩어리가 된다.
//  그래서 **앞머리만** 남기고 이슈번호 같은 기계용 표식을 턴다. 전문은 title 속성과 읽기 화면이 갖는다.
//  제목에 적힌 마크다운 강조(**굵게** · `코드`)는 표식만 뗀다 — 화면에 별표가 글자로 서면 안 된다(#4443 읽기 화면 · lib/kn-links plainMd).
//  ⚠ 저장된 제목을 바꾸지 않는다 — 화면에서만 줄인다(위키·검색·외부 미러의 정본은 그대로여야 한다).
export function knTitle(raw: string, name: string): string {
  let t = String(raw || '').trim();
  if (!t) t = String(name || '').replace(/[-_]+/g, ' ');       // 제목이 없으면 슬러그를 말처럼 편다
  t = t.split(/\s+[—–]\s+/)[0];                                // 「이름 — 설명」의 이름만
  t = t.replace(/\s*\(#\d+[^)]*\)\s*(?=[:：,])/g, '');          // 「이름(#9, …): 설명」 — 쌍점 앞 표식은 띄어쓰기째(「이름 : 설명」 이 안 남게)
  t = t.replace(/\(?#\d+[^)]*\)?/g, ' ');                      // (#1819) · #1819 같은 표식은 사람에게 뜻이 없다
  t = plainMd(t);                                              // **굵게** · `코드` 표식은 글자로 서면 안 된다
  t = t.replace(/^(as-built|as built)\s*[::]\s*/i, '');         // 문서 종류 접두어는 아래 배지가 말한다
  t = t.replace(/\s{2,}/g, ' ').replace(/[\s·,:;]+$/, '').trim();
  return t || String(name || '');
}

// ── 폴더 아이콘 — 맥 파인더 결 (#1819 원준) ──────────────────────────────────
//  다른 아이콘은 전부 선(stroke)이지만 폴더만은 **채운 그림**이다. 자료 격자에서 폴더는 아이콘이 아니라
//  파일 미리보기와 나란히 서는 한 장의 그림이라, 선 하나로 그리면 옆 카드의 실제 내용에 눌려 빈 칸이 된다.
//
//  ── 그라디언트를 낮게 잡는 이유 (초판이 "조잡하다"고 반려됨, 원준 2026-08-20) ──
//   초판은 위아래 명도차를 크게 주고(밝은 하늘색→진한 파랑) 앞판 위에 곡선 광택 덩어리를 얹었다. 그 결과
//   ⓐ 색이 아래로 갈수록 탁해져 '플라스틱' 느낌이 나고 ⓑ 광택 곡선이 어디서 왔는지 모를 얼룩으로 읽혔다.
//   파인더 폴더는 사실 **명도차가 아주 작은 한 톤**이고, 빛은 앞판 윗변의 **가는 선 하나**로만 표현된다.
//   그래서 여기서도: 낮은 대비 세로 그라디언트 + 윗변 1px 하이라이트. 광택 덩어리는 없앤다.
//
//  ── 빈 폴더 / 든 폴더 (원준: "맥은 둘이 다르다") ──
//   든 폴더는 뒤판과 앞판 **사이로 서류가 비쳐 나온다**. 목록을 훑을 때 "여긴 뭔가 있다"가 열어보기 전에 읽힌다.
//   서류는 흰 종이 두 장을 살짝 어긋나게 겹쳐 그린다(각도는 고정 — 무작위면 다시 그릴 때마다 흔들린다).
//  ⚠ 그라디언트 id 는 문서에 유일해야 한다 — 같은 id 가 여러 개면 브라우저가 첫 것만 쓴다(색이 굳는다).
let folderSeq = 0;
export function folderIcon(cls = 'pn-folder', opts?: { empty?: boolean; plain?: boolean }): SVGElement {
  const n = ++folderSeq;
  const back = `pnf-b${n}`, front = `pnf-f${n}`;
  const papers = !opts?.empty && !opts?.plain;
  const svg = sv('svg', { viewBox: '0 0 48 40', class: cls, 'aria-hidden': 'true' });
  svg.innerHTML = `<defs>
      <linearGradient id="${back}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#8AC4F2"/><stop offset="1" stop-color="#6FB0E8"/>
      </linearGradient>
      <linearGradient id="${front}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#A6D6F8"/><stop offset="1" stop-color="#7CBBEF"/>
      </linearGradient>
    </defs>
    <path d="M2 9.6A3.6 3.6 0 0 1 5.6 6h11.5c.97 0 1.9.39 2.58 1.08l2.5 2.52H42.4A3.6 3.6 0 0 1 46 13.2v20.2a3.6 3.6 0 0 1-3.6 3.6H5.6A3.6 3.6 0 0 1 2 33.4z" fill="url(#${back})"/>
    ${papers ? `<g>
      <rect x="18.6" y="8.2" width="14.5" height="11" rx="1.5" fill="#EDF3FA" stroke="#D3E1F0" stroke-width=".6" transform="rotate(-6 25.8 13.7)"/>
      <rect x="26" y="9.2" width="14.5" height="11" rx="1.5" fill="#FFFFFF" stroke="#DAE5F3" stroke-width=".6" transform="rotate(5 33.2 14.7)"/>
    </g>` : ''}
    <path d="M2 17.6A3.6 3.6 0 0 1 5.6 14h36.8a3.6 3.6 0 0 1 3.6 3.6v15.8a3.6 3.6 0 0 1-3.6 3.6H5.6A3.6 3.6 0 0 1 2 33.4z" fill="url(#${front})"/>
    <path d="M5.9 14.75h36.2" stroke="#FFFFFF" stroke-opacity=".5" stroke-width="1.1" stroke-linecap="round" fill="none"/>`;
  return svg;
}

// ══ 뷰어 칸에 파일 펴기 — 자료 칸과 뷰어를 잇는 한 통로 (#762) ═══════════════════
/** 이 곁칸의 뷰어에 대고 쏘는 신호. ⚠ window 금지 — 문서 전체로 뿌리면 열려 있는 **모든 세션 탭**의
 *  뷰어가 같은 파일로 갈아입고 각자 자기 열쇠에 그걸 기억한다(pane-signal-scope-and-embed-isolation-1819). */
export const VIEWER_EVT = 'pn-viewer-open';
/** **배달** — 셸이 «어느 뷰어에 펼지» 정한 뒤 그 탭 앞으로 보내는 신호(#762). 요청(VIEWER_EVT)과 이름이
 *  달라야 한다: 같으면 셸이 자기 신호를 되받아 무한고리가 된다. 뷰어는 이 신호만 듣는다. */
export const VIEWER_TO_EVT = 'pn-viewer-to';
/** «이 뷰어 탭이 이제 이 파일을 편다» — 뷰어가 같은 폴더의 앞·뒤 파일로 넘어갔을 때(#6629) 셸에 알린다. 셸은 «어느 탭에 어느 파일» 짝을
 *  고쳐 적는다 — 안 적으면 먼저 열었던 파일을 다시 눌렀을 때 넘겨 보던 탭을 갈아입힌다. detail = 배달 신호(VIEWER_TO_EVT)와 같은 꼴. */
export const VIEWER_MOVED_EVT = 'pn-viewer-moved';
/** "이 주소를 웹 칸에 실어라" — 칸이 아직 없으면 셸(panes.ts)이 듣고 칸부터 켠다. 세 웹 칸(iframe · 데스크톱 탭 · 웹 판 원격 화면)이 다 듣는다.
 *  ⚠ 이 신호는 **곁칸 한 벌 안에서만** 돈다(ctx.paneRoot). 문서 전체로 뿌리면 다른 세션 탭까지 물든다. */
export const WEB_OPEN_EVT = 'pn:open-web';
/** «이 지식을 문서 탭으로 열어 달라» — [지식] 목록이 곁칸 한 벌(ctx.paneRoot) 안에서 쏘고 셸(panes.ts openKnowledgeAt)이 듣는다. detail = { name, title? }.
 *  #5650(원준 2026-11-24 «지식 이름만 보여주고 누르면 곁칸에서 — 웹칸이 아니라 지식 칸에서») 땐 셸이 [지식] 칸에 «이 문서를 펴라» 를 쏘고(옛 KN_OPEN_EVT)
 *  칸이 목록 자리에 문서를 폈다. #5577(원준 2026-12-11 «지식을 하나 열어도 그 지식이 탭이 추가가 안되고 … 목록이 있는게 지식 탭으로 옮겨짐») —
 *  이제 목록은 늘 목록이고 문서마다 탭이 하나씩 선다(자료 → 뷰어와 같은 꼴). 답 글 · 터미널의 지식 이름도 셸이 같은 길로 연다. */
export const KDOC_EVT = 'pn-kdoc-open';
/** 지식 문서 탭이 펴 둔 문서 — 프로젝트마다 · 탭마다. 지식은 프로젝트의 세션들이 같이 보는 공용물이라(자료와 같다) 세션이 아니라
 *  프로젝트로 기억한다 — 배치(어느 탭이 떠 있나)도 프로젝트 공용이라 다른 세션에서 열어도 그 탭이 같은 문서를 편다.
 *  t = 마지막으로 본 제목(부품이 서기 전 탭 이름 · 닫은 탭 되살리기). 끼워 넣은 판은 이 판 안에서만 기억한다(바깥 사람의 것을 덮지 않는다). */
export const KDOC_KEY = PANE_KDOC_KEY;   // 프로젝트 번호로 키를 잡으므로 워크스페이스별(#1875 — 배치와 같다) · 서버와 맞춘다(#6256 pane-sync)
type KdocMem = { n: string; t?: string };
const embeddedKdocs = new Map<string, KdocMem>();
const kdocSlot = (pid: number, slot: TabKey): string => pid + ':' + slot;
function readKdocs(): Record<string, KdocMem> {
  try { const m = JSON.parse(localStorage.getItem(KDOC_KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch (_) { return {}; }
}
/** 그 탭이 펴 둔 지식 — 없으면 null. */
export function kdocOf(pid: number, slot: TabKey): KdocMem | null {
  const k = kdocSlot(pid, slot);
  const v = EMBEDDED ? embeddedKdocs.get(k) : readKdocs()[k];
  return v && typeof v.n === 'string' && v.n ? { n: v.n, ...(typeof v.t === 'string' && v.t ? { t: v.t } : {}) } : null;
}
/** 그 탭이 이 지식을 편다(name 이 비면 기억을 지운다). */
export function rememberKdoc(pid: number, slot: TabKey, name: string, title?: string): void {
  const k = kdocSlot(pid, slot);
  const v: KdocMem | null = name ? { n: name, ...(title ? { t: title } : {}) } : null;
  if (EMBEDDED) { if (v) embeddedKdocs.set(k, v); else embeddedKdocs.delete(k); return; }
  try {
    const m = readKdocs();
    if (v) m[k] = v; else delete m[k];
    localStorage.setItem(KDOC_KEY, JSON.stringify(m));
    paneSyncTouch();
  } catch (_) { /* 저장이 막혀도 지금 떠 있는 탭은 그대로다 */ }
}
/** «[자료] 칸을 이 폴더로» — 셸(panes.ts ourLinkRun)이 이 곁칸 프로젝트의 폴더 링크를 받으면 칸을 세운 뒤 곁칸 한 벌 안에서 쏜다
 *  (원준 2026-12-06 «앱 안 앱» — 종전엔 웹 칸에 자료 보기 화면을 실었다). detail = { dir: 프로젝트 루트 기준 폴더('' = 맨 위) }.
 *  칸이 막 생겼으면 신호보다 늦게 들을 수 있어 filesPending 에도 적어 둔다(칸이 생길 때 읽고 지운다). */
export const FILES_TO_EVT = 'pn-files-to';
export const filesPending = new WeakMap<HTMLElement, string>();
/** 어떤 파일을 펴 두었나 — 세션마다 따로(곁칸 부품은 그 세션의 것). 서버와 맞춘다(#6256 pane-sync — 다른 기기에서 같은 세션을 열면 같은 파일). */
export const ED_PATH_KEY = PANE_ED_PATH_KEY;
/** 그 부품 인스턴스의 저장 열쇠 — 첫 탭은 세션 열쇠 **그대로**(옛 기억을 그대로 물려받는다),
 *  둘째부터 `#n` 이 붙는다. 두 뷰어가 각자 다른 파일을 펴 두려면 기억도 탭마다 갈라져야 한다(#762). */
export const slotStoreKey = (mem: string, slot: TabKey): string => (tabNum(slot) >= 2 ? mem + '#' + tabNum(slot) : mem);

/** 어느 탭에 펴 둘지 셸이 정한 뒤, 그 탭의 열쇠에 적는다 — 새로 만들어진 뷰어는 신호를 이미 놓친 뒤라
 *  저장된 값에서 읽기 때문이다(웹 칸의 openInWebPart 와 같은 규칙). */
//  끼워 넣은 판(EMBEDDED)의 «탭 → 파일» 은 저장소 대신 이 판 안에서만 기억한다 — 바깥 사람이 펴 둔 파일을 덮어쓰지 않으면서도
//  «이미 떠 있는 탭 찾기»(#4135)가 거기서도 성립하게(안 그러면 같은 파일을 누를 때마다 새 탭이 쌓인다 — 리뷰 지적).
const embeddedViewerPaths = new Map<string, string>();
export function rememberViewerPath(mem: string, slot: TabKey, path: string): void {
  const k = slotStoreKey(mem, slot);
  if (EMBEDDED) { embeddedViewerPaths.set(k, String(path || '')); return; }
  try {
    const m = JSON.parse(localStorage.getItem(ED_PATH_KEY) || '{}') || {};
    m[k] = String(path || '');
    localStorage.setItem(ED_PATH_KEY, JSON.stringify(m));
    paneSyncTouch();
  } catch (_) { /* 저장이 막혀도 알림으로 지금 떠 있는 칸은 바뀐다 */ }
}

/** 세션마다 열어 둔 뷰어 탭(#5577) — 세션을 갈아 끼우면 그 세션이 열어 두었던 뷰어 탭이 돌아온다(lib/pane-tabs viewerTabsFor).
 *  끼워 넣은 판은 이 판 안에서만 기억한다(바깥 사람의 목록을 덮어쓰지 않는다 — rememberViewerPath 와 같은 이유). */
export const ED_TABS_KEY = PANE_ED_TABS_KEY;   // 서버와 맞춘다(#6256 pane-sync)
let embeddedViewerLists: Record<string, TabKey[]> = {};
export function viewerTabsOf(mem: string): TabKey[] | null {
  if (EMBEDDED) return viewerListOf(embeddedViewerLists, mem);
  try { return viewerListOf(JSON.parse(localStorage.getItem(ED_TABS_KEY) || 'null'), mem); } catch (_) { return null; }
}
/** 이 세션이 펴 둔 뷰어 파일이 하나라도 적혀 있나(열쇠 `<세션>` · `<세션>#n` — slotStoreKey). */
function hasViewerPaths(mem: string): boolean {
  try { const m = JSON.parse(localStorage.getItem(ED_PATH_KEY) || '{}') || {}; return Object.keys(m).some((k) => (k === mem || k.startsWith(mem + '#')) && !!m[k]); }
  catch (_) { return false; }
}
export function noteViewerTabs(mem: string, keys: readonly TabKey[]): void {
  if (EMBEDDED) { embeddedViewerLists = noteViewerList(embeddedViewerLists, mem, keys); return; }
  try {
    let st: any = null;
    try { st = JSON.parse(localStorage.getItem(ED_TABS_KEY) || 'null'); } catch (_) { st = null; }   // 망가진 값은 새로 시작한다
    //  #6256 후속 — 적힌 목록도, 이 세션이 기억한 뷰어 파일도 없는 세션(막 새 id 로 이어진 세션 · 막 만든 세션)의 «빈 목록» 은 적지 않는다.
    //   새 id 로 이어질 때 서버가 옛 id 의 목록을 복사해 두는데(pane-state-store carryPaneStateToSession), 받기 전에 빈 목록을 올리면 그
    //   복사본을 덮는다(이 창이 고친 값이 이긴다 — pane-sync 맞추기). 기억한 파일이 있는 세션은 종전대로 빈 목록도 적는다(닫은 뷰어가 되살아나지 않게).
    if (!keys.length && viewerListOf(st, mem) === null && !hasViewerPaths(mem)) return;
    const next = JSON.stringify(noteViewerList(st, mem, keys));
    //  같은 목록을 다시 적는 일이 잦다(saveLayout 마다) — 글자가 같으면 쓰지도 알리지도 않는다.
    if (next !== localStorage.getItem(ED_TABS_KEY)) { localStorage.setItem(ED_TABS_KEY, next); paneSyncTouch(); }
  } catch (_) { /* 저장이 막혀도 이번 화면의 탭은 그대로다 */ }
}

/** 그 탭이 펴 두었던 파일 — 셸이 «이 파일이 이미 어느 뷰어에 떠 있나» 를 볼 때(#4135). 없으면 ''. */
export function rememberedViewerPath(mem: string, slot: TabKey): string {
  const k = slotStoreKey(mem, slot);
  if (EMBEDDED) return embeddedViewerPaths.get(k) || '';
  try { return String((JSON.parse(localStorage.getItem(ED_PATH_KEY) || '{}') || {})[k] || ''); } catch (_) { return ''; }
}

/** 밖(자료 칸)에서 뷰어에 파일을 펴는 **유일한 통로** — 뷰어 칸이 없으면 셸(panes.ts)이 듣고 곁칸에 만든다.
 *  ⚠ **어느 뷰어에 펼지는 셸이 정한다**(#762 → #4135, 원준 2026-09-25): 파일마다 뷰어가 하나씩이다 — 그 파일이 이미
 *   떠 있으면 그 탭으로, 아니면 새 탭. 먼저 열어 둔 파일의 뷰어는 그대로 남는다(종전엔 보던 뷰어가 갈아입었다).
 *   부르는 쪽은 탭이 몇 개인지도, 어느 것이 켜져 있는지도 모른다. */
export function openInViewerPart(ctx: { id: number; paneRoot: () => HTMLElement }, path: string, opts?: { sid?: string | null; node?: string | null }): void {
  const p = String(path || '');
  if (!p) return;
  //  sid 가 실리면 **세션 작업 폴더의 파일**이다(#4088 후속) — 뷰어가 세션 파일 API 로 읽는다(보기·내려받기).
  ctx.paneRoot().dispatchEvent(new CustomEvent(VIEWER_EVT, { detail: { id: ctx.id, path: p, sid: opts?.sid || null, node: opts?.node || null } }));
}
