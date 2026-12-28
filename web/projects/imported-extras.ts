// projects/imported-extras.ts — 다른 앱에서 가져온 체크리스트(#6921 · ClickUp 최상위 작업)와 첨부(#541). 본문 아래에 읽기전용으로 보인다 — 옛 상세(detail-body)와
//  새 상세의 본문 위젯(detail-hub-body)이 함께 쓴다. 고치는 곳은 원본 앱이다(다음 수집이 원본 값으로 맞춘다).
import { el } from '../core.js';

function checklists(p: any): HTMLElement[] {
  const lists = (Array.isArray(p?.checklists) ? p.checklists : []).filter((c: any) => c && Array.isArray(c.items) && c.items.length);
  return lists.map((cl: any) => {
    const done = cl.items.filter((i: any) => i.done).length;
    return el('div', { class: 'proj-att-sec' },
      el('div', { class: 'proj-att-head', text: (cl.name || '체크리스트') + ' (' + done + '/' + cl.items.length + ')' }),
      ...cl.items.map((it: any) => el('label', { class: 'proj-cl-item' + (it.done ? ' done' : '') },
        el('input', { type: 'checkbox', disabled: true, ...(it.done ? { checked: true } : {}) }), el('span', { text: it.name || '' })))) as HTMLElement;
  });
}

// #541 이관 첨부(task_attachment — ClickUp attachments[]/인라인 이미지) 그리드(읽기전용) — 본문 에디터 아래.
//  원본 URL 은 서명 URL 이라 만료 가능 → 이미지 로드 실패 시 파일 칩으로 폴백(레이아웃 보존).
function attachments(p: any): HTMLElement[] {
  const atts = Array.isArray(p?.attachments) ? p.attachments : [];
  if (!atts.length) return [];
  const grid = el('div', { class: 'proj-att-grid' });
  for (const a of atts) {
    const url = a && a.url && /^https?:\/\//i.test(String(a.url)) ? String(a.url) : null;
    const isImg = /^image\//.test(String(a.mimetype || '')) || /(png|jpe?g|gif|webp|svg)$/i.test(String(a.extension || ''));
    const chip = el(url ? 'a' : 'span', { class: 'proj-att-chip', ...(url ? { href: url, target: '_blank', rel: 'noopener noreferrer' } : {}) });
    if (isImg && url) {
      const img = el('img', { class: 'proj-att-thumb', src: String(a.thumbnail || url), alt: a.title || '첨부 이미지', loading: 'lazy', referrerpolicy: 'no-referrer' });
      img.onerror = () => { img.replaceWith(el('span', { class: 'proj-att-fallback', text: '🖼' })); };
      chip.append(img);
    } else {
      chip.append(el('span', { class: 'proj-att-fallback', glyph: '📎' }));
    }
    chip.append(el('span', { class: 'proj-att-cap', text: a.title || String(a.url || '첨부').split('/').pop() }));
    grid.append(chip);
  }
  return [el('div', { class: 'proj-att-sec' },
    el('div', { class: 'proj-att-head', text: '첨부 (' + atts.length + ')' }), grid) as HTMLElement];
}

/** 본문 아래에 붙일 것 — 없으면 빈 배열. */
export const importedExtras = (p: any): HTMLElement[] => [...checklists(p), ...attachments(p)];
