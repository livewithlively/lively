// v2/upload-files.ts — 올린 파일 창(#6065, 원준 2026-12-11).
//
//  원준 «폴더 올리기 하다가 좀 많이 잘못 올려버렸거든? 잘못 누르면 되돌릴 수가 없고 올린 거 여기서 삭제할 수도 없고 너무 어색함.
//   팝업으로 내가 올린 파일 모달에 띄워서 그거 삭제하거나 조정할 수 있으면 좋겠음».
//  보이는 것은 **서버에 실제로 있는 것** — 개인 폴더 uploads/(bg-upload 가 올리는 자리 · 자료 화면 [올리기]와 같은 자리).
//   파일 칸의 줄(bgUploadFiles)은 이 페이지에서 고른 것뿐이라 새로고침하면 빈다 — 지울 것을 고르는 근거로 쓰지 않는다.
//  지우기는 자료 화면과 같은 길(DELETE /api/ui/terminal/browse) — 자료로 만든 파일은 휴지통으로 가서 되살릴 수 있다.
//   지우기 전에 그 자리의 올리기(줄 선 것 · 보내는 중)를 먼저 끊는다 — 잘못 고른 큰 폴더를 지우면 나머지도 더 올리지 않는다.
import { api, closeOverlay, el, openOverlay, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { bgUploadForget, bgUploadOnChange, bgUploadState } from './bg-upload.js';
import { hubUploadForget } from './hub-upload.js';

export const UPF_COPY = {
  title: '올린 파일',
  close: '닫기',
  back: '올린 파일',
  all: '모두 고르기',
  none: '올린 파일이 없어요',
  load: '불러오는 중',
  loadFail: '목록을 불러오지 못했어요',
  del: (n: number): string => `${n.toLocaleString('ko-KR')}개 지우기`,
  sending: (d: number, t: number): string => `올리는 중 ${d.toLocaleString('ko-KR')}/${t.toLocaleString('ko-KR')} · 지우면 그 안의 남은 파일도 올리지 않아요`,
  askT: (n: number): string => `${n.toLocaleString('ko-KR')}개를 지울까요?`,
  askDir: '폴더는 안에 든 파일까지 함께 지워져요.',
  askBack: '자료로 만든 파일은 휴지통에서 되살릴 수 있어요. 영상 · 압축처럼 자료가 아닌 파일은 되살릴 수 없어요.',
  askGo: '지우기',
  done: (n: number): string => `${n.toLocaleString('ko-KR')}개를 지웠어요`,
  fail: (n: number): string => ` · ${n.toLocaleString('ko-KR')}개는 못 지웠어요`,
  dirN: (n: number, more: boolean): string => `파일 ${n.toLocaleString('ko-KR')}${more ? '개 넘게' : '개'}`,
} as const;

const ROOT = 'uploads';
const LIST = (rel: string): string => '/api/ui/terminal/browse?root=personal&path=' + encodeURIComponent(rel ? `${ROOT}/${rel}` : ROOT);
/** 폴더 안 파일 수를 셀 때 볼 상한 — 수천 개짜리 폴더 하나에 창이 멈추지 않게. 넘으면 «넘게» 라고 쓴다. */
const COUNT_CAP = 2000;

type Item = { name: string; type: 'file' | 'dir'; size: number; mtime?: number };
const FOLDER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const EXT: Record<string, string> = { pdf: 'PDF', xls: 'XLS', xlsx: 'XLS', csv: 'CSV', doc: 'DOC', docx: 'DOC', hwp: 'HWP', ppt: 'PPT', pptx: 'PPT', key: 'KEY', md: 'MD', txt: 'TXT', jpg: 'JPG', jpeg: 'JPG', png: 'PNG', heic: 'HEI' };
const extOf = (n: string): string => { const m = /\.([a-z0-9]{1,5})$/i.exec(n); const e = (m?.[1] || '').toLowerCase(); return EXT[e] || (e ? e.slice(0, 3).toUpperCase() : 'FILE'); };
const sizeOf = (b: number): string => b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(0)} KB` : b < 1024 ** 3 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${(b / 1024 ** 3).toFixed(1)} GB`;

async function listAt(rel: string): Promise<Item[]> {
  const r = await api(LIST(rel)) as { items?: Array<{ name?: unknown; type?: unknown; size?: unknown; mtime?: unknown }> } | null;
  return (r?.items || []).filter((i) => typeof i.name === 'string' && (i.type === 'file' || i.type === 'dir'))
    .map((i) => ({ name: String(i.name), type: i.type as 'file' | 'dir', size: Number(i.size) || 0, mtime: Number(i.mtime) || 0 }))
    .sort((a, b) => (a.type === b.type ? (b.mtime || 0) - (a.mtime || 0) || a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}
/** 폴더 안(아래 전부)의 파일 수 — 상한까지만 센다. */
async function countUnder(rel: string): Promise<{ n: number; more: boolean }> {
  let n = 0; const stack = [rel];
  while (stack.length) {
    if (n >= COUNT_CAP) return { n, more: true };
    const at = stack.pop()!;
    const items = await listAt(at).catch(() => [] as Item[]);
    for (const i of items) { if (i.type === 'dir') stack.push(`${at}/${i.name}`); else n++; }
  }
  return { n, more: false };
}

/** 올린 파일 창을 연다. 닫히면 돌아온다. */
export function openUploadFiles(): Promise<void> {
  return new Promise((resolve) => {
    const opener = document.activeElement as HTMLElement | null;
    let at = '';                                  // uploads/ 아래 지금 보는 폴더('' = 맨 위)
    let items: Item[] = [];
    const picked = new Set<string>();             // 고른 것 — uploads/ 기준 경로
    const counts = new Map<string, { n: number; more: boolean }>();
    let busy = false, closed = false, seq = 0;

    const crumb = el('div', { class: 'upf-crumb' }) as HTMLElement;
    const status = el('p', { class: 'upf-sending', role: 'status' }) as HTMLElement;
    const allBox = el('input', { type: 'checkbox', class: 'upf-ck', 'aria-label': UPF_COPY.all }) as HTMLInputElement;
    const head = el('label', { class: 'upf-all' }, allBox, el('span', { text: UPF_COPY.all })) as HTMLElement;
    const list = el('div', { class: 'upf-list', role: 'list' }) as HTMLElement;
    const note = el('p', { class: 'upf-note', text: UPF_COPY.askBack }) as HTMLElement;
    const closeBtn = el('button', { class: 'btn btn-ghost', type: 'button', text: UPF_COPY.close }) as HTMLButtonElement;
    const delBtn = el('button', { class: 'btn btn-danger', type: 'button', 'data-upf': 'del', text: UPF_COPY.del(0) }) as HTMLButtonElement;
    const xBtn = el('button', { class: 'upf-x', type: 'button', 'aria-label': UPF_COPY.close, text: '✕' }) as HTMLButtonElement;
    const box = el('div', { class: 'ov-box upf', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'upfT' },
      el('div', { class: 'upf-h' }, el('h2', { class: 'upf-t', id: 'upfT', text: UPF_COPY.title }), xBtn),
      crumb, status, head, list,
      el('div', { class: 'upf-f' }, note, el('div', { class: 'upf-acts' }, closeBtn, delBtn))) as HTMLElement;
    const back = el('div', { class: 'ov-back ov-confirm-back upf-back' }, box) as HTMLElement;

    const relOf = (name: string): string => (at ? `${at}/${name}` : name);
    const paintStatus = (): void => {
      const s = bgUploadState();
      status.textContent = s.running ? UPF_COPY.sending(s.done + s.skipped, s.total + s.skipped) : '';
      status.hidden = !s.running;
    };
    const paintActs = (): void => {
      delBtn.textContent = UPF_COPY.del(picked.size);
      delBtn.disabled = busy || picked.size === 0;
      const here = items.map((i) => relOf(i.name));
      allBox.checked = here.length > 0 && here.every((r) => picked.has(r));
      allBox.indeterminate = !allBox.checked && here.some((r) => picked.has(r));
      head.hidden = items.length === 0;
    };
    const paintCrumb = (): void => {
      if (!at) { crumb.replaceChildren(); crumb.hidden = true; return; }
      crumb.hidden = false;
      const parts = at.split('/');
      const nodes: Node[] = [el('button', { class: 'upf-cr', type: 'button', text: UPF_COPY.back, onclick: () => go('') })];
      parts.forEach((p, i) => {
        nodes.push(el('span', { class: 'upf-sep', text: '›', 'aria-hidden': 'true' }));
        const to = parts.slice(0, i + 1).join('/');
        nodes.push(i === parts.length - 1 ? el('b', { text: p }) : el('button', { class: 'upf-cr', type: 'button', text: p, onclick: () => go(to) }));
      });
      crumb.replaceChildren(...nodes);
    };
    const row = (i: Item): HTMLElement => {
      const rel = relOf(i.name);
      const ck = el('input', { type: 'checkbox', class: 'upf-ck', 'aria-label': i.name }) as HTMLInputElement;
      ck.checked = picked.has(rel);
      ck.onchange = () => { if (ck.checked) picked.add(rel); else picked.delete(rel); paintActs(); };
      const icon = i.type === 'dir' ? el('span', { class: 'upf-ic' }) as HTMLElement : el('span', { class: 'cnh-fx', text: extOf(i.name) }) as HTMLElement;
      if (i.type === 'dir') icon.innerHTML = FOLDER_SVG;
      const meta = el('span', { class: 'upf-meta', text: i.type === 'dir' ? '' : sizeOf(i.size) }) as HTMLElement;
      if (i.type === 'dir') {
        const c = counts.get(rel);
        if (c) meta.textContent = UPF_COPY.dirN(c.n, c.more);
        else void countUnder(rel).then((r) => { counts.set(rel, r); meta.textContent = UPF_COPY.dirN(r.n, r.more); });
      }
      const name = i.type === 'dir'
        ? el('button', { class: 'upf-nm upf-open', type: 'button', text: i.name, title: rel, onclick: () => go(rel) })
        : el('span', { class: 'upf-nm', text: i.name, title: rel });
      return el('label', { class: 'upf-row', role: 'listitem', 'data-rel': rel, 'data-type': i.type }, ck, icon, name, meta) as HTMLElement;
    };
    async function go(rel: string): Promise<void> {
      at = rel; const my = ++seq;
      paintCrumb();
      list.replaceChildren(el('p', { class: 'upf-empty', text: UPF_COPY.load }));
      items = []; paintActs();
      try { items = await listAt(at); }
      catch (_) { if (my === seq) list.replaceChildren(el('p', { class: 'upf-empty', text: UPF_COPY.loadFail })); return; }
      if (my !== seq || closed) return;
      list.replaceChildren(...(items.length ? items.map(row) : [el('p', { class: 'upf-empty', text: UPF_COPY.none })]));
      paintActs();
    }
    allBox.onchange = () => {
      for (const i of items) { const r = relOf(i.name); if (allBox.checked) picked.add(r); else picked.delete(r); }
      for (const ck of Array.from(list.querySelectorAll<HTMLInputElement>('.upf-row .upf-ck'))) ck.checked = allBox.checked;
      paintActs();
    };
    async function removePicked(): Promise<void> {
      if (busy || !picked.size) return;
      const rels = [...picked];
      const hasDir = rels.some((r) => items.find((i) => relOf(i.name) === r)?.type === 'dir' || counts.has(r));
      if (!await confirmDialog({ title: UPF_COPY.askT(rels.length), lines: [...(hasDir ? [UPF_COPY.askDir] : []), UPF_COPY.askBack], confirmText: UPF_COPY.askGo, danger: true })) return;
      busy = true; paintActs();
      let ok = 0, fail = 0, removed = 0, notSent = 0;
      for (const r of rels) {
        const isDir = counts.has(r) || items.find((i) => relOf(i.name) === r)?.type === 'dir';
        const c = isDir ? (counts.get(r) || await countUnder(r)) : { n: 1, more: false };
        notSent += bgUploadForget(r);              // 먼저 끊는다 — 지우는 사이에 새로 올라오지 않게
        try {
          await api('/api/ui/terminal/browse?root=personal&path=' + encodeURIComponent(`${ROOT}/${r}`), { method: 'DELETE' });
          ok++; removed += c.n; picked.delete(r); counts.delete(r);
        } catch (_) { fail++; }
      }
      hubUploadForget(removed + notSent, notSent);
      busy = false;
      toast(UPF_COPY.done(ok) + (fail ? UPF_COPY.fail(fail) : ''), fail > 0);
      await go(at);
    }
    delBtn.onclick = () => { void removePicked(); };

    const offUp = bgUploadOnChange(paintStatus);
    const close = (): void => {
      if (closed) return; closed = true;
      offUp(); document.removeEventListener('keydown', onKey, true);
      closeOverlay(back);
      if (opener && document.contains(opener)) { try { opener.focus(); } catch (_) { /* 비치명 */ } }
      resolve();
    };
    const onKey = (e: KeyboardEvent): void => {
      //  확인 창이 위에 떠 있으면 그쪽이 Esc 를 받는다.
      if (e.key === 'Escape' && !document.querySelector('.ov-confirm')) { e.preventDefault(); e.stopPropagation(); close(); }
    };
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    closeBtn.onclick = close; xBtn.onclick = close;
    document.addEventListener('keydown', onKey, true);
    paintStatus();
    document.body.append(back);
    openOverlay(back);
    try { closeBtn.focus(); } catch (_) { /* 비치명 */ }
    void go('');
  });
}
