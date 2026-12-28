// wiki-doc-menu.ts — 위키 문서 한 건의 메뉴 한 벌(#6565). 목록 줄 · 새로 들어온 지식 카드 · 왼쪽 트리 · 문서 화면 · 검색 결과가 같은 것을 띄운다.
//  종전엔 줄의 [⋯] 는 셋(미리보기 · 고정 · 열기), 우클릭은 여섯, 문서 화면은 또 여섯으로 자리마다 달랐다.
import { api, hasScope, toast } from './core.js';
import { copyLinkRow, copyRow, windowRow } from './v2/ctx-registry.js';
import type { CtxRow } from './v2/ctx-menu.js';
import { PHONE_MQ } from './lib/phone-layout.js';
import { knDelete, openKnowledgeMoveTo } from './wiki-data.js';
import { openKnHistory } from './wiki-history.js';

export interface WikiDocMenuItem {
  name: string; title?: string | null; is_folder?: boolean | null; provenance?: string | null; injection?: string | null; version?: number | null;
}
export interface WikiDocMenuOpts {
  /** 그 자리에서 읽기 — 문서 화면에서는 이미 읽고 있어 안 준다. */
  peek?: (() => void) | null;
  /** 우측 사이드바에 고정 — 셸 화면에서만 된다. 휴대폰에는 그 자리가 없어 행도 없다(누르면 화면을 통째로 덮었다). */
  pin?: (() => void) | null;
  /** 옮기거나 되돌린 뒤 그 화면을 다시 그린다. */
  after?: () => void;
  /** 휴지통으로 보낸 뒤 — 없으면 after, 그것도 없으면 위키 첫 화면으로 간다(문서 화면은 보던 문서가 없어진다). */
  deleted?: () => void;
  /** 그 화면에만 있는 행(문서 화면의 원문 편집 · 본문 폭 등) — 고치는 일 묶음에 선다. */
  extra?: CtxRow[];
}

/** 외부에서 가져온 문서와 항상 읽히는 문서는 원본 · 관리 화면이 주인이라 옮기거나 되돌리지 않는다. */
const isOwned = (d: WikiDocMenuItem): boolean => d.provenance !== 'observed' && d.injection !== 'always';
const docOf = async (name: string): Promise<any> => {
  const d: any = await api('/api/ui/knowledge/' + encodeURIComponent(name));
  return (d && (d.knowledge || d)) || {};
};

export function wikiDocMenu(d: WikiDocMenuItem, o: WikiDocMenuOpts = {}): { rows: CtxRow[]; title: string } {
  const href = '#/k/' + encodeURIComponent(d.name);
  const canEdit = hasScope('memory');
  const canMove = canEdit && isOwned(d);
  //  목록 줄 · 대화의 링크는 이름만 들고 있다 — 누를 때 문서를 받아 옮겨도 되는 문서인지 다시 본다.
  const full = (): Promise<WikiDocMenuItem> => docOf(d.name).then((k) => ({ ...d, ...k })).catch(() => d);
  const move = async (): Promise<void> => { const k = await full(); if (isOwned(k)) openKnowledgeMoveTo(k, after); else toast('외부에서 가져온 문서와 항상 읽히는 문서는 폴더를 옮길 수 없습니다.', true); };
  const history = async (): Promise<void> => { const k = d.provenance === undefined ? await full() : d; openKnHistory(d.name, { canEdit: canEdit && isOwned(k), currentVersion: k.version, onReverted: after }); };
  const after = o.after || ((): void => { /* 다시 그릴 화면이 없다 */ });
  const rows: CtxRow[] = [
    ...(o.peek ? [{ label: '미리보기', icon: 'eye', run: o.peek }] : []),
    ...windowRow(href),
    ...(o.pin && !window.matchMedia(PHONE_MQ).matches ? [{ label: '우측 사이드바에 고정', icon: 'pin', run: o.pin }] : []),
    { sep: true, label: '' },
    //  옮길 폴더 목록은 그 문서의 분류가 정한다 — 목록 줄은 분류 이름만 들고 있어 누를 때 문서를 받는다.
    ...(canMove ? [{ label: '폴더 옮기기', icon: 'moveto', run: () => { void move(); } }] : []),
    ...(o.extra || []),
    ...(d.is_folder ? [] : [{ label: '변경 이력', icon: 'clock', run: () => { void history(); } }]),
    { sep: true, label: '' },
    ...(d.is_folder ? [] : [copyRow('본문 복사', async () => String((await docOf(d.name)).body_md || ''), '본문을 복사했습니다.')]),
    copyLinkRow(href),
    ...(canEdit ? [{ sep: true, label: '' }, { label: '휴지통으로', icon: 'trash', danger: true, run: () => { void knDelete(d.name, o.deleted || o.after, d.title || d.name); } }] : []),
  ];
  return { rows, title: String(d.title || d.name) };
}
