// lib/image-viewer.ts — 이미지 «크게 보기»(#6694). 첨부한 이미지를 누르면 화면 가득 띄운다.
//  여러 장이면 ← → 로 넘긴다. Esc · 바깥 누르기 · [닫기]로 닫고, 닫으면 눌렀던 자리로 초점이 돌아간다.
import { el } from './dom.js';

export interface ViewImage { src: string; name: string }

export function openImages(list: ViewImage[], start: number, opener: HTMLElement | null): void {
  if (!list.length) return;
  let at = Math.max(0, Math.min(list.length - 1, start));
  const many = list.length > 1;
  const img = el('img', { class: 'imgv-img', draggable: 'false' }) as HTMLImageElement;
  const name = el('span', { class: 'imgv-name', 'aria-live': 'polite' });
  const btn = (cls: string, text: string, label: string, fn: () => void): HTMLButtonElement =>
    el('button', { type: 'button', class: 'imgv-btn ' + cls, 'aria-label': label, title: label, text, onclick: fn }) as HTMLButtonElement;
  const closeBtn = btn('imgv-close', '✕', '닫기 (Esc)', () => close());
  const nav = many ? [btn('imgv-prev', '‹', '이전 이미지 (←)', () => go(-1)), btn('imgv-next', '›', '다음 이미지 (→)', () => go(1))] : [];
  const root = el('div', { class: 'imgv', role: 'dialog', 'aria-modal': 'true', 'aria-label': '이미지 크게 보기' },
    el('div', { class: 'imgv-bar' }, name, closeBtn), el('div', { class: 'imgv-stage' }, img), ...nav);

  function show(): void {
    const v = list[at];
    img.src = v.src; img.alt = v.name;
    name.textContent = many ? `${v.name} · ${at + 1}/${list.length}` : v.name;
  }
  function go(d: number): void { at = (at + d + list.length) % list.length; show(); }
  function close(): void {
    window.removeEventListener('keydown', onKey, true);
    root.remove();
    if (opener && opener.isConnected) opener.focus();
  }
  function onKey(e: KeyboardEvent): void {
    //  떠 있는 동안 키는 뒤 화면(입력칸 · 앱 단축키 · 깔린 모달)으로 보내지 않는다.
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (many && e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (many && e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    else if (e.key === 'Tab') {
      const items = [closeBtn, ...nav];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
    }
  }
  //  그림과 단추가 아닌 곳을 누르면 닫는다.
  root.addEventListener('click', (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('button, img')) close(); });
  window.addEventListener('keydown', onKey, true);
  document.body.append(root);
  show();
  closeBtn.focus();
}
