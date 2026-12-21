// lib/home-pins.ts — 홈 사이드바 「고정」 나누기 한 자리 — 순수 함수 (#4233, 원준 2026-09-25 «V1 의 1안으로»).
//
//  원칙: **고정한 단위가 그대로 움직인다.** 세션을 고정하면 그 세션 한 줄이, 프로젝트를 고정하면 그 카드가 통째로 올라간다.
//   · 고정한 세션은 「고정」 층의 세션 카드에 한 번만 선다. 소속 프로젝트 카드에서는 빠진다(카드는 나머지를 든다).
//     프로젝트별 축에서는 그 세션들이 「고정」 층 안에서 프로젝트마다 조각 카드로 묶인다(#6650 — 아래 planPinCards).
//   · 고정한 프로젝트 안의 세션을 또 고정하면, 그 세션은 **프로젝트 카드 안 맨 위**에 선다(세션 카드에 다시 세우지 않는다).
//     한 세션이 두 자리에 서지 않게 — 카드는 겹치지 않는다(카드 안에 카드는 없다).
//   · 두 축이 같은 「고정」 층을 쓴다. 세션별 축에서도 고정한 프로젝트는 카드로 선다(종전엔 세션별 축에서 프로젝트
//     압정이 아무 일도 안 했다 — #4233 홈 사이드바 2판 진단).
//  잎 모듈인 이유는 sess-fold · hold-rules 와 같다 — 이 잣대가 화면 코드 안에 있으면 시험할 데가 없다(scripts/home-pins.test.mjs).

import { LIV_CARD } from './liv-work.js';   // #4551 — 「리브가 한 일」 카드 키

/** 이 나누기가 한 줄에게 묻는 것 전부. */
export interface PinRowLike {
  pinned?: boolean;
  project?: { id: number } | null;
  /** 시간축이 준 묶음 이름(고정 · 지금 볼 것 · 오늘 · 어제 …). */
  group?: string;
  /** 「리브가 한 일」 묶음에 설 줄인가 — 시킨 프로젝트를 모르는 위탁 워커(#4551, lib/liv-work). */
  liv?: boolean;
}

/** 그 줄이 고정한 프로젝트 안에 있나. 프로젝트 없음(id 0 · null)은 고정할 수 없다. */
export function inPinnedProject(r: PinRowLike, isProjPinned: (id: number) => boolean): boolean {
  const id = Number(r.project && r.project.id) || 0;
  return id > 0 && isProjPinned(id);
}

/**
 * 프로젝트별 축: 「고정」 세션 카드에 설 줄(pinnedRows)과, 프로젝트 카드로 묶을 줄(rest)로 나눈다.
 *  rest 에는 «고정한 프로젝트 안에서 또 고정한 세션» 이 남는다 — 그 카드 안 맨 위에 서야 하므로. 순서는 들어온 그대로.
 */
export function splitHomePins<T extends PinRowLike>(rows: readonly T[] | null | undefined, isProjPinned: (id: number) => boolean): { pinnedRows: T[]; rest: T[] } {
  const pinnedRows: T[] = [];
  const rest: T[] = [];
  for (const r of rows || []) {
    if (r.pinned && !inPinnedProject(r, isProjPinned)) pinnedRows.push(r);
    else rest.push(r);
  }
  return { pinnedRows, rest };
}

/** 카드 안 줄 순서 — 고정한 줄이 맨 위, 나머지는 들어온 순서 그대로(안정 정렬). */
export function pinnedFirst<T extends PinRowLike>(rows: readonly T[]): T[] {
  return [...rows.filter((r) => r.pinned), ...rows.filter((r) => !r.pinned)];
}

/**
 * 세션별 축: 「고정」 세션 카드 · 고정한 프로젝트의 줄 · 날짜 카드 셋으로 나눈다.
 *  · pinnedRows — 고정한 세션(고정한 프로젝트 안의 것은 빼고).
 *  · pinnedProjRows — 고정한 프로젝트에 속한 줄 전부(고정 여부 무관, 프로젝트 카드가 통째로 든다). 순서는 들어온 그대로.
 *  · dated — 나머지를 시간축이 준 묶음 이름으로 **이어진 구간마다** 나눈 것(같은 이름이 떨어져 두 번 나오면 두 구간이다 —
 *    시간축의 순서를 지어내지 않는다).
 */
export function splitSessAxis<T extends PinRowLike>(rows: readonly T[] | null | undefined, isProjPinned: (id: number) => boolean): {
  pinnedRows: T[]; pinnedProjRows: T[]; dated: Array<{ group: string; rows: T[] }>;
} {
  const pinnedRows: T[] = [];
  const pinnedProjRows: T[] = [];
  const dated: Array<{ group: string; rows: T[] }> = [];
  for (const r of rows || []) {
    if (inPinnedProject(r, isProjPinned)) { pinnedProjRows.push(r); continue; }
    if (r.pinned) { pinnedRows.push(r); continue; }
    const g = r.group || '';
    const last = dated[dated.length - 1];
    if (last && last.group === g) last.rows.push(r);
    else dated.push({ group: g, rows: [r] });
  }
  return { pinnedRows, pinnedProjRows, dated };
}

/**
 * 세션별 축의 그림 설계 — 「고정」 층과 날짜 카드로 나눈다 (#4233 격리 리뷰: 이 맞춤이 화면 코드 안에 있어 시험이 비어 있었다).
 *  · pinRows — 「고정」 세션 카드에 설 줄: 고정한 세션(고정한 프로젝트 밖) + 고정한 프로젝트의 **자기 화면** 줄 중 사람이 꽂은 것.
 *  · cardRows — 고정한 프로젝트 카드에 들어갈 줄. 그 프로젝트 자기 화면 줄은 넣지 않는다(#3870 — 카드의 [→] 가 그 문이다).
 *  · dated — 나머지 전부(고정 안 한 자기 화면 줄 포함)를 시간축 순서 그대로 묶음 이름의 이어진 구간마다. 자기 화면 줄은
 *    **거르지 않는다** — 세션별 축에서 그 줄을 걷으면 그 화면으로 돌아갈 길이 없어진다(#3870 E9).
 *  selfRow 는 «이 줄이 그 프로젝트 자신의 화면인가»(부르는 쪽이 sess-fold 의 잣대로 준다).
 */
export function planSessAxis<T extends PinRowLike>(rows: readonly T[] | null | undefined, isProjPinned: (id: number) => boolean, selfRow: (r: T) => boolean): {
  pinRows: T[]; cardRows: T[]; dated: Array<{ group: string; rows: T[] }>;
} {
  const all = [...(rows || [])];
  const cut = splitSessAxis(all, isProjPinned);
  const cardRows = cut.pinnedProjRows.filter((r) => !selfRow(r));
  const selfRows = cut.pinnedProjRows.filter((r) => selfRow(r));
  const pinRows = [...cut.pinnedRows, ...selfRows.filter((r) => r.pinned)];
  if (!selfRows.length) return { pinRows, cardRows, dated: cut.dated };
  //  고정 안 한 자기 화면 줄은 시간축이 준 자리로 돌아간다 — 원래 순서를 지키려고 전체에서 다시 거른다.
  const upTop = new Set<T>([...pinRows, ...cardRows]);
  const back = all.filter((r) => !upTop.has(r));
  return { pinRows, cardRows, dated: splitSessAxis(back, () => false).dated };
}

// ── 프로젝트별 축: 「지금 볼 것」에는 **볼 일 있는 줄만** 올라간다 (#4551, 원준 2026-10-04) ─────────────
//
//  신고: "프로젝트로 묶은 상태에서 지금 볼 것에 저 많은 것 중에 한두 개만 올려주면 되는데 프로젝트로 묶인 게 전체 다 올라온다."
//
//  ★ 원인 — 카드의 자리가 **첫 행의 묶음** 하나로 정해졌다. 세션 열다섯 개짜리 프로젝트에서 하나만 돌아도
//   그 한 줄이 카드의 첫 행이라, 나머지 열넷을 데리고 카드가 통째로 「지금 볼 것」에 섰다. 세션별 축에서는 그 한 줄만
//   올라가므로, 같은 목록인데 묶는 축에 따라 「지금 볼 것」의 길이가 달랐다.
//  ⇒ 카드를 **조각**으로 나눈다. 「지금 볼 것」 줄은 프로젝트마다 조각 카드 하나(같은 프로젝트의 줄 여럿은 한 카드)로
//   올라가고, 그 프로젝트의 나머지 줄은 제 날짜 묶음의 카드에 남는다. 두 축의 「지금 볼 것」이 **같은 줄 집합**이 된다.
//  ⚠ 고정한 프로젝트는 나누지 않는다 — 고정한 단위가 그대로 움직인다(이 파일 머리말).
//  ⚠ 순서를 짓지 않는다 — 카드는 처음 나온 순서, 카드 안 줄은 들어온 순서(줄 세우기는 hold-rules orderCards).

/** 「지금 볼 것」 조각 카드의 키 머리 — 같은 프로젝트의 나머지 카드('p:<id>')와 접힘·자리 기억이 섞이지 않게. */
export const NOW_CARD = 'now:';

/** 프로젝트 카드 한 장의 설계. */
export interface ProjCardPlan<T> {
  /** 카드 키 — 조각 카드는 `now:p:<id>`, 그 밖은 `p:<id>`. 접힘·자리 기억·스크롤 앵커가 이 키를 쓴다. */
  key: string;
  /** 프로젝트 키(`p:<id>`) — 압정 · 「지난 세션」 통처럼 프로젝트 단위인 것이 쓴다. */
  pkey: string;
  /** 프로젝트 id — 「프로젝트 없음」은 0. 「리브가 한 일」 묶음도 0 이다(프로젝트가 아니다 — `liv` 로 가른다). */
  id: number;
  /** 「리브가 한 일」 묶음인가(#4551) — 프로젝트에 안 붙은 줄 중 위탁 워커만 따로 모은 카드. pkey 는 'liv'. */
  liv: boolean;
  /** 「지금 볼 것」 조각인가. */
  now: boolean;
  /** 「고정」 조각인가(#6650) — 고정한 세션만 든 카드. 그 프로젝트의 나머지 줄은 제 카드에 남는다(planPinCards). */
  pin: boolean;
  /** 이 카드가 그 프로젝트의 「지난 세션」 접힘을 드나 — **한 프로젝트에 한 장만** 참이다. 나머지 카드가 있으면 그 카드가,
   *  조각 카드만 섰으면(줄이 전부 「지금 볼 것」) 조각 카드가 든다 — 둘 다 들면 같은 세션이 두 번 서고, 아무도 안 들면 어디에도 없다. */
  fold: boolean;
  rows: T[];
}

/** 줄을 프로젝트 카드로 묶는다 — `nowGroup` 묶음의 줄은 조각 카드로(고정한 프로젝트는 빼고). */
export function planNowCards<T extends PinRowLike>(rows: readonly T[] | null | undefined, isProjPinned: (id: number) => boolean, nowGroup: string): ProjCardPlan<T>[] {
  const cards: ProjCardPlan<T>[] = [];
  const byKey = new Map<string, ProjCardPlan<T>>();
  for (const r of rows || []) {
    const id = Number(r.project && r.project.id) || 0;
    //  프로젝트에 안 붙은 줄 중 위탁 워커는 「리브가 한 일」 카드로 따로 모은다(#4551) — 사람이 연 세션과 섞이지 않게.
    const liv = !id && !!r.liv;
    const pkey = liv ? LIV_CARD : 'p:' + id;
    const now = r.group === nowGroup && !inPinnedProject(r, isProjPinned);
    const key = now ? NOW_CARD + pkey : pkey;
    let c = byKey.get(key);
    if (!c) { c = { key, pkey, id, liv, now, pin: false, fold: true, rows: [] }; byKey.set(key, c); cards.push(c); }
    c.rows.push(r);
  }
  for (const c of cards) c.fold = !(c.now && byKey.has(c.pkey));
  return cards;
}

// ── 프로젝트별 축: 「고정」 란의 세션도 **프로젝트마다 묶는다** (#6650, 원준 2026-12-21) ─────────────
//
//  신고: "프로젝트로 묶기 누르면 지금 고정되어 있는 세션들은 안 묶이더라. 고정 란에 있는 애들 한해서 프로젝트 단위로
//   묶어서 보여줄 수 있게 해."
//
//  ★ 종전 — 프로젝트별 축에서도 고정한 세션은 머리 없는 세션 카드 한 장에 나란히 섰다(#4233). 그 아래 층은 전부 프로젝트
//   머리 아래 묶여 있는데 「고정」 란만 세션별 축의 모양이라, 묶기를 켜도 맨 위 한 층은 풀린 채였다.
//  ⇒ 고정한 세션을 프로젝트마다 **조각 카드**로 묶는다(「지금 볼 것」 조각 카드와 같은 처방 — planNowCards 머리말).
//   · «고정 란에 있는 애들 한해서» — 조각 카드에는 **고정한 줄만** 든다. 그 프로젝트의 나머지 줄은 제 날짜 카드에 그대로
//     남고, 「지난 세션」 접힘도 이 카드가 들지 않는다(fold 는 늘 거짓 — 「고정」 란이 그 프로젝트의 명부가 되지 않게).
//   · 프로젝트가 없는 줄 · 프로젝트 **자신의 화면** 줄은 묶을 머리가 없다(카드 안에는 그 프로젝트의 화면이 서지 않는다 —
//     #3870 lib/sess-fold projCardRows). 그 줄들은 종전처럼 머리 없는 세션 카드(loose)에 선다 — 사람이 꽂은 줄을 걷지 않는다.
//   · 고정한 프로젝트 안의 고정 세션은 여기 오지 않는다(splitHomePins 가 그 카드 안에 남긴다 — 고정한 단위가 그대로 움직인다).
//  ⚠ 순서를 짓지 않는다 — 카드는 처음 나온 순서, 카드 안 줄은 들어온 순서.

/** 「고정」 조각 카드의 키 머리 — 같은 프로젝트의 나머지 카드('p:<id>') · 「지금 볼 것」 조각('now:p:<id>')과 접힘이 섞이지 않게. */
export const PIN_CARD = 'pin:';

/**
 * 「고정」 세션 줄(splitHomePins 의 pinnedRows)을 프로젝트마다 조각 카드로 묶는다.
 *  · cards — 프로젝트마다 한 장(`pin:p:<id>`). 처음 나온 순서.
 *  · loose — 묶을 프로젝트 머리가 없는 줄(프로젝트 없음 · 자기 화면). 머리 없는 세션 카드에 선다. 순서는 들어온 그대로.
 *  selfRow 는 «이 줄이 그 프로젝트 자신의 화면인가»(부르는 쪽이 sess-fold 의 잣대로 준다 — planSessAxis 와 같다).
 */
export function planPinCards<T extends PinRowLike>(rows: readonly T[] | null | undefined, selfRow: (r: T) => boolean): { loose: T[]; cards: ProjCardPlan<T>[] } {
  const loose: T[] = [];
  const cards: ProjCardPlan<T>[] = [];
  const byKey = new Map<string, ProjCardPlan<T>>();
  for (const r of rows || []) {
    const id = Number(r.project && r.project.id) || 0;
    if (!id || selfRow(r)) { loose.push(r); continue; }
    const pkey = 'p:' + id;
    let c = byKey.get(pkey);
    if (!c) { c = { key: PIN_CARD + pkey, pkey, id, liv: false, now: false, pin: true, fold: false, rows: [] }; byKey.set(pkey, c); cards.push(c); }
    c.rows.push(r);
  }
  return { loose, cards };
}
