// lib/app-menu.ts — 붙은 앱 탭의 ⋯ 메뉴 · 판 이력 · 런처 「빼기」의 **순수 판정**(#4600, 프로젝트 #4592).
//  DOM 을 모르는 잎이다 — 시험(scripts/session-app-menu.test.mjs)이 컴파일 결과를 그대로 불러 돌린다. 그리는 쪽은
//  web/v2/session-app-pane.ts · app-versions.ts · apps.ts.
//
//  왜 메뉴가 있나(원준 2026-10-07): 이 앱들은 완성품이 아니라 **각자 AI 에게 시켜 고쳐 쓰는 앱**이다. 「고치고 싶다」는 생각은
//   앱을 보고 있을 때 들므로 그 자리(앱 탭)에 문을 둔다 — 세션이 곧 빌더다. 별도 「앱 빌더」 앱은 만들지 않는다(기획안 2판 05절).

import { verName, versionNote } from './studio-flow.js';   // #4632 판 번호는 버전 이름으로(초안 · V2 …) — 원준 2026-10-15 «판 이라는 워딩 전면 금지»

/** 서버 app_versions 한 줄(SPEC §1-3). */
export interface AppVersion {
  version_no: number;
  origin: 'builtin' | 'member';
  version: string;
  note: string | null;
  saved_by: string | null;
  saved_at: string;
  is_current: boolean;
  /** #4667 모두가 쓰는 판(공개 앱만 — 나만 보는 앱은 늘 false). */
  is_published?: boolean;
}

/** 메뉴 한 줄 — ctx-menu.ts 의 CtxRow 와 같은 모양(잎이라 import 하지 않는다). */
export interface MenuRow { label: string; run?: () => void; danger?: boolean; sep?: boolean; off?: boolean; icon?: string; hint?: string; sub?: MenuRow[] }

export interface MenuHandlers {
  edit(): void;          // 「AI에게 고치기」 — 세션 입력칸을 채운다(보내지 않는다)
  prefs(): void;         // 「표시 설정」 — 앱에 prefs-open 알림
  versions(): void;      // 「버전 이력」
  original(): void;      // 「원본으로 되돌리기」
  big(): void;           // 「새 창에서 열기」(손가락만 있는 기기는 「크게 보기」 — 새 창이 없어 그 자리에서 커진다)
  detach(): void;        // 「이 세션에서 빼기」
}

/**
 * ⋯ 메뉴의 줄. 순서가 곧 뜻이다 — 고치는 길(AI·설정·판) → 여는 길 → 떼기(위험색, 맨 아래 관례).
 *  지금 못 하는 일은 적지 않는다(#6565) — 종전엔 흐린 줄 둘(표시 설정 · 원본으로 되돌리기)이 거의 늘 서 있었다.
 *  맨 앱 주소(라이블리 밖에서 여는 주소, #4482)로 여는 단추는 앱 화면에 있다(v2/app-ui.ts). 여기 두면 «새 창» 이 둘이 된다.
 *  @param app.hasPrefs 앱 화면이 떠 있고 **표시 설정을 받겠다고 구독**했나(SDK lively.ui.onPrefsOpen → ui/subscribe {topic:'prefs-open'}).
 *  @param app.overridesBuiltin 워크스페이스 판이 원본을 덮고 있나(아니면 「원본으로」는 할 일이 없다)
 *  @param app.versionNo 지금 판 번호(모르면 null — 힌트를 비운다 · 옛 게이트웨이는 안 준다)
 *  @param app.inPlace 새 창이 없는 기기인가
 */
export function sessAppMenuRows(app: { title: string; hasPrefs: boolean; overridesBuiltin: boolean; versionNo: number | null; inPlace?: boolean }, h: MenuHandlers): MenuRow[] {
  return [
    { label: 'AI에게 고치기', icon: 'pencil', run: h.edit },
    ...(app.hasPrefs ? [{ label: '표시 설정', icon: 'sliders', run: h.prefs }] : []),
    { label: '버전 이력', icon: 'clock', hint: app.versionNo ? verName(app.versionNo) : undefined, run: h.versions },
    ...(app.overridesBuiltin ? [{ label: '원본으로 되돌리기', icon: 'undo', run: h.original }] : []),
    { label: '', sep: true },
    app.inPlace ? { label: '크게 보기', icon: 'expand', run: h.big } : { label: '새 창에서 열기', icon: 'window', run: h.big },
    { label: '', sep: true },
    { label: '이 세션에서 빼기', icon: 'x', danger: true, run: h.detach },
  ];
}

/**
 * 이 «데이터가 바뀌었다» 사건이 앱 화면이 제 손으로 쓴 것인가 — 그렇다면 onChange 를 안 건 앱을 다시 불러오지 않는다(쓰던 화면이 처음으로 돌아간다).
 *  'app-ui' = 라이블리 화면의 다리로 쓴 것 · 'app-front' = 앱 주소의 같은 주소 API(/_lively/*, #4482)로 쓴 것. 그 밖(세션의 AI · 다른 사람)은 바깥 변경이다.
 */
export function isOwnWriteSource(source: unknown): boolean { return source === 'app-ui' || source === 'app-front'; }

/** 「AI에게 고치기」가 세션 입력칸에 채우는 글 — 뒤를 사람이 잇는다. 보내지 않는다(그건 앱의 chat.send 몫). */
export function draftTextFor(title: string): string { return `「${title}」 앱을 이렇게 고쳐 줘: `; }

/** 방금 고침 띠의 글. */
export function bandText(ev: { version_no?: number; note?: string }): string {
  const n = ev.version_no ? `${verName(ev.version_no)} · ` : '';
  const t = versionNote(ev.note);   // 서버 글 머리의 «n판:» · «—» 를 화면 말로(점검 6-13 후속)
  return `${n}방금 고침${t ? ' · ' + t : ''}`;
}

/**
 * 「되돌리기」가 갈 판 — 지금 판의 **바로 앞** 판. 없으면(판이 하나뿐) null.
 *  목록은 최신 먼저(서버 규약)라 is_current 다음 줄이 바로 앞 판이다. 순서가 깨져 있어도 번호로 다시 고른다.
 */
export function previousVersionNo(versions: readonly AppVersion[]): number | null {
  const cur = versions.find((v) => v.is_current);
  if (!cur) return null;
  const before = versions.filter((v) => v.version_no < cur.version_no).sort((a, b) => b.version_no - a.version_no);
  return before.length ? before[0].version_no : null;
}

/** 원본(릴리스) 판 번호 — 빌트인에서 갈라져 나온 앱만 갖는다. */
export function originVersionNo(versions: readonly AppVersion[]): number | null {
  const o = versions.filter((v) => v.origin === 'builtin').sort((a, b) => a.version_no - b.version_no)[0];
  return o ? o.version_no : null;
}

/** 이력 메뉴가 한 번에 보이는 버전 수 — 나머지는 「이전 버전」 안에 접는다. */
export const VERSIONS_SHOWN = 10;
/** 판 이력 메뉴의 줄 — 지금 판은 누를 수 없고(「지금」), 나머지는 누르면 그 판으로 되돌린다. */
export function versionRows(versions: readonly AppVersion[], revert: (versionNo: number) => void): MenuRow[] {
  const when = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const rows = [...versions].sort((a, b) => b.version_no - a.version_no).map((v): MenuRow => {
    const who = v.origin === 'builtin' ? '원본 · 릴리스 ' + v.version : [v.saved_by, when(v.saved_at)].filter(Boolean).join(' · ');
    const note = versionNote(v.note);   // 서버 글 머리의 «n판:» · «—» 를 화면 말로(점검 6-13 후속)
    return {
      label: `${verName(v.version_no)}${note ? ' · ' + note : v.origin === 'builtin' ? ' · 라이블리 기본 앱' : ''}`,
      hint: v.is_current ? '지금' : who,
      off: v.is_current,
      icon: v.is_current ? 'check' : undefined,
      run: v.is_current ? undefined : () => revert(v.version_no),
    };
  });
  const older = rows.slice(VERSIONS_SHOWN);
  return older.length ? [...rows.slice(0, VERSIONS_SHOWN), { label: '', sep: true }, { label: '이전 버전', icon: 'clock', hint: `${older.length}개`, sub: older }] : rows;
}
