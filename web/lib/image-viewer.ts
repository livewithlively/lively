// lib/image-viewer.ts — 첨부 «크게 보기»(#6694). 첨부한 이미지나 파일을 누르면 화면 가득 띄운다.
//  이미지는 그대로, 그 밖의 파일(PDF · 문서 · 표 · 영상 …)은 공용 미리보기(lib/file-preview.ts)로 그린다.
//  여러 개면 ← → 로 넘긴다. Esc · 바깥 누르기 · [닫기]로 닫고, 닫으면 눌렀던 자리로 초점이 돌아간다.
import { el } from './dom.js';
import { buildFilePreview } from './file-preview.js';

/** src = 바로 그릴 수 있는 이미지 주소(부른 쪽이 놓아 준다) · read = 미리보기로 열 파일의 내용. */
export type ViewItem = { name: string; src: string } | { name: string; size: number; read: () => Promise<Response> };

export function openViewer(list: ViewItem[], start: number, opener: HTMLElement | null): void {
  if (!list.length) return;
  let at = Math.max(0, Math.min(list.length - 1, start));
  let turn = 0;   // 넘기거나 닫은 뒤 늦게 끝난 미리보기를 버리려고 센다
  const many = list.length > 1;
  const name = el('span', { class: 'imgv-name', 'aria-live': 'polite' });
  const btn = (cls: string, text: string, label: string, fn: () => void): HTMLButtonElement =>
    el('button', { type: 'button', class: 'imgv-btn ' + cls, 'aria-label': label, title: label, text, onclick: fn }) as HTMLButtonElement;
  const closeBtn = btn('imgv-close', '✕', '닫기 (Esc)', () => close());
  const nav = many ? [btn('imgv-prev', '‹', '이전 첨부 (←)', () => go(-1)), btn('imgv-next', '›', '다음 첨부 (오른쪽 방향키)', () => go(1))] : [];
  const tools = el('span', { class: 'imgv-tools' });
  const stage = el('div', { class: 'imgv-stage' });
  const root = el('div', { class: 'imgv', role: 'dialog', 'aria-modal': 'true', 'aria-label': '첨부 크게 보기' },
    el('div', { class: 'imgv-bar' }, name, tools, closeBtn), stage, ...nav);

  const msg = (text: string): HTMLElement => el('div', { class: 'fp-msg', text });
  /** 미리보기가 만든 blob 주소를 놓아 준다(이미지의 src 는 부른 쪽 것이라 건드리지 않는다). */
  function release(node: ParentNode): void {
    for (const n of node.querySelectorAll('[src^="blob:"]')) URL.revokeObjectURL((n.getAttribute('src') || '').split('#')[0]);
  }
  function leave(): void {
    turn++;
    const doc = stage.querySelector('.imgv-doc');
    if (doc) release(doc);
    tools.replaceChildren();
  }
  async function fill(doc: HTMLElement, v: Exclude<ViewItem, { src: string }>, mine: number): Promise<void> {
    let body: HTMLElement, extra: HTMLElement[] = [];
    try {
      const out = await buildFilePreview({
        name: v.name, size: v.size, fetchView: v.read, fetchDownload: v.read,
        mkBtn: (text, onClick) => el('button', { type: 'button', class: 'imgv-tool', text, onclick: onClick }),
      });
      body = out.body; extra = out.tools;
    } catch { body = msg('이 파일을 열지 못했습니다. 다른 곳으로 옮겼거나 지웠을 수 있습니다.'); }
    const box = el('div', {}, body);
    if (mine !== turn) { release(box); return; }
    //  이름만 그림인 파일 — 깨진 그림 표시 대신 말로 알린다.
    if (body instanceof HTMLImageElement) body.addEventListener('error', () => { if (mine === turn) doc.replaceChildren(msg('이 이미지는 열 수 없습니다. 파일이 깨졌거나 형식이 다릅니다.')); }, { once: true });
    doc.classList.toggle('full', !!box.querySelector('iframe'));   // PDF · 웹 문서는 제 높이가 없어 판을 채운다
    doc.replaceChildren(body);
    tools.replaceChildren(...extra);
  }

  function show(first = false): void {
    const v = list[at];
    const inside = stage.contains(document.activeElement);
    leave();
    name.textContent = many ? `${v.name} · ${at + 1}/${list.length}` : v.name;
    if ('src' in v) {
      stage.replaceChildren(el('img', { class: 'imgv-img', draggable: 'false', src: v.src, alt: v.name }));
      if (first || inside) closeBtn.focus();
      return;
    }
    const doc = el('div', { class: 'imgv-doc', tabindex: '0', role: 'group', 'aria-label': v.name }, msg('여는 중…'));
    stage.replaceChildren(doc);
    if (first || inside) doc.focus();   // 곧바로 자판으로 읽어 내려갈 수 있게
    void fill(doc, v, turn);
  }
  function go(d: number): void { at = (at + d + list.length) % list.length; show(); }
  function close(): void {
    window.removeEventListener('keydown', onKey, true);
    leave();
    root.remove();
    if (opener && opener.isConnected) opener.focus();
  }
  function onKey(e: KeyboardEvent): void {
    //  떠 있는 동안 키는 뒤 화면(입력칸 · 앱 단축키 · 깔린 모달)으로 보내지 않는다.
    e.stopPropagation();
    const media = !!(e.target as HTMLElement).closest?.('video, audio');   // 재생 중 ← → 는 앞뒤로 감기다
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (many && !media && e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (many && !media && e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    else if (e.key === 'Tab') {
      const items = (Array.from(root.querySelectorAll('button, a[href], iframe, video, audio, [tabindex="0"]')) as HTMLElement[]).filter((n) => n.offsetParent);
      const i = items.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
    }
  }
  //  내용과 단추가 아닌 곳을 누르면 닫는다.
  root.addEventListener('click', (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('button, img, .imgv-doc')) close(); });
  window.addEventListener('keydown', onKey, true);
  document.body.append(root);
  show(true);
}