// projects/detail-hub-body.ts — 허브 «본문» 위젯(#4135, 5판 시안 2026-09-25 원준: «읽기가 첫째. 편집은 「편집」을 눌러야 시작된다.
//  본문은 사용자가 쓴 마크다운 그대로 — 위젯이 절을 정하지 않는다. 크기가 커지면 코멘트를 같이 보인다»).
//   1×1  본문(스크롤) · 바닥 코멘트 N(새 M) [편집][열기]
//   1×2  «갱신 N» + [편집] 줄 · 본문                       1×3+  + 코멘트 둘 · 글쓰기
//   2×1  본문 두 단                                      3×1  본문 두 단 + 코멘트 칸(250)
//   2×2+ 본문 + 코멘트 칸(220 · 글쓰기)                   3×2+ 본문 + 코멘트 칸(250 · 글쓰기)
//  편집 = 블록 에디터(detail-body.mountBodyEditor, 항시 자동저장)를 그 자리에 앉힌다. 문장에 붙는 코멘트(시안 3×2 여백 메모)는 서버에
//  문장 좌표가 없어 아직 못 한다 — 코멘트 칸으로 대신한다(후속).
import { api, el, personFace, relTime, renderMarkdown, toast } from '../core.js';
import { type Fill, SEP, btn, copyRow, footText, hubCtx, hubCtxSurface, hubIcon, stripMd } from './detail-hub-kit.js';
import { importedExtras } from './imported-extras.js';
import { bodyCharCount, splitBodyNotes, unreadComments } from './detail-hub-model.js';

const readKey = (pid: number) => 'pjv_cmt_read_' + pid;
const lastRead = (pid: number): number => { try { return Number(localStorage.getItem(readKey(pid))) || 0; } catch (_) { return 0; } };
const markRead = (pid: number, comments: any[]): void => { try { const mx = Math.max(0, ...comments.map((c) => Number(c.id) || 0)); if (mx) localStorage.setItem(readKey(pid), String(mx)); } catch (_) { /* */ } };
// 편집 중 상태 — 격자를 다시 그려도(다른 위젯의 설정 변경 · 창 크기 변경) 편집이 안 날아가게 프로젝트별로 기억한다.
//  ⚠ 에디터 **인스턴스**도 여기 산다(리뷰 지적 2026-09-25): 다시 그릴 때마다 새로 만들면 옛 에디터가 flush·destroy 없이 버려져
//   document 리스너·툴바가 새고, 옛 자동저장 타이머가 나중에 낡은 본문을 덮어쓴다. 한 프로젝트에 에디터는 하나 — 다시 그리면 그 요소를 옮겨 앉힌다.
type LiveEditor = { el: HTMLElement; flush: () => Promise<void>; destroy: () => void };
const EDITING = new Map<number, LiveEditor | null>();   // 키 있음 = 편집 중, 값 = 살아 있는 에디터(아직 안 만들었으면 null)

export const fillBody: Fill = (ctx, f, body, foot, sub, acts) => {
  const { o, P, pid } = ctx;
  const w = f.w, h = f.h;
  const mdAll = String(P.description || '');
  // 서버가 맨 앞 인용으로 쓴 «어떻게 만들어진 프로젝트인가» 안내문은 본문에서 들어내 칩으로(올리면 원문) — 본문 자리를 안 먹는다.
  const { notes, rest: md } = splitBodyNotes(mdAll);
  const open = () => ctx.openTool('body');
  sub.textContent = P.updated_at ? '갱신 ' + relTime(P.updated_at) : '';
  const notesRow = (): HTMLElement | null => {
    if (!notes.length) return null;
    const row = el('div', { class: 'pjh-notes' });
    for (const n of notes) {
      const chip = el('span', { class: 'pjh-note ' + n.kind, tabindex: '0', role: 'note', 'aria-label': n.text }, hubIcon(n.kind === 'named' ? 'pen' : 'gear', 11), n.label);
      chip.addEventListener('mouseenter', () => row.setAttribute('data-tip', n.text));
      chip.addEventListener('focus', () => row.setAttribute('data-tip', n.text));
      chip.addEventListener('mouseleave', () => row.removeAttribute('data-tip'));
      chip.addEventListener('blur', () => row.removeAttribute('data-tip'));
      row.append(chip);
    }
    return row;
  };

  // ── 본문(읽기) — 사용자의 마크다운 그대로. 넓으면 두 단. 모달은 끝까지 읽는 한 단(읽기 폭 760) + 코멘트 전부. ──
  const modal = !!f.modal;
  const twoCol = !modal && h <= 1 && w >= 2;
  const readBox = (): HTMLElement => {
    const r = el('div', { class: 'pjh-read' + (twoCol ? ' cols2' : '') + (!modal && h <= 1 ? ' clip' : '') + (modal ? ' full' : ''), 'data-mscroll': 'body' });
    if (md.trim()) r.append(renderMarkdown(md));
    else r.append(el('div', { class: 'pjh-stat', style: 'padding:4px 2px', text: '본문이 비어 있습니다. [편집]을 눌러 적으세요.' }));
    r.append(...importedExtras(P));
    return r;
  };
  let editor: LiveEditor | null = null;
  const editBtn = el('button', { class: 'pjh-sbtn ghost', type: 'button' }, hubIcon('pen', 12), '편집');
  const textHost = el('div', { class: 'pjh-body-col' });
  const contentHost = el('div', { class: 'pjh-body-content' });
  const paintText = () => {
    contentHost.replaceChildren();   // «갱신 · 편집» 줄(bh)은 남기고 본문만 바꾼다
    if (EDITING.has(pid) && o.bodyEditor) {
      editor = EDITING.get(pid) || o.bodyEditor();   // 살아 있는 인스턴스를 옮겨 앉힌다 — 새로 만들지 않는다
      EDITING.set(pid, editor);
      contentHost.append(el('div', { class: 'pjh-edit-host' }, editor.el));
      if (modal) editBtn.replaceChildren(hubIcon('check', 12), '완료'); else { editBtn.replaceChildren(hubIcon('check', 15)); editBtn.title = '편집 끝내기'; editBtn.classList.add('on'); }
    } else {
      editor = null;
      contentHost.append(readBox());
      if (modal) editBtn.replaceChildren(hubIcon('pen', 12), '편집'); else { editBtn.replaceChildren(hubIcon('pen', 15)); editBtn.title = '본문 편집'; editBtn.classList.remove('on'); }
    }
  };
  editBtn.onclick = async (e) => {
    e.stopPropagation();
    if (!o.bodyEditor) { open(); return; }
    if (EDITING.has(pid)) {
      const live = EDITING.get(pid) || editor;
      EDITING.delete(pid);
      if (live) { try { await live.flush(); } catch (_) { /* 저장 실패는 에디터가 토스트로 이미 말했다 */ } live.destroy(); }
      paintText();
    } else { EDITING.set(pid, null); paintText(); const ed = textHost.querySelector('[contenteditable]') as HTMLElement | null; if (ed) ed.focus(); }
  };
  //  빈 자리 우클릭 — 편집 · 본문 복사(마크다운 원문) · 크게 열기. 편집 중 글 위에서는 브라우저 메뉴가 뜬다(붙여넣기·맞춤법).
  hubCtxSurface((body.closest('.pjh-w') || body) as HTMLElement, () => [
    { label: EDITING.has(pid) ? '편집 끝내기' : '편집', icon: 'pen', run: () => editBtn.click() },
    md.trim() ? copyRow('본문 복사', md, '본문을 복사했습니다') : null,
    SEP,
    f.modal ? { label: '닫기', icon: 'x', hint: 'Esc', run: () => ctx.openTool(null) } : { label: '크게 열기', icon: 'window', run: open },
  ], '본문');
  // «갱신 · 안내 칩 · 편집» 줄 — 1×1 은 바닥 단추가 그 역할(자리가 없다). 안내 칩은 1×1 이면 본문 위 한 줄.
  //  #5630 — 격자 위젯에는 이 줄이 없다: «갱신» 은 머리에 이미 있고(두 번 서던 것), [편집] 은 머리의 연필 아이콘, 안내 칩(«첫 지시로 자동 생성»)은 모달에서만 본다.
  if (modal) {   // 단추 하나가 한 줄을 차지하지 않게 머리에 세운다(#6920)
    acts.append(editBtn);
    const row = notesRow();
    if (row) textHost.append(el('div', { class: 'pjh-bh' }, el('span', { class: 'pjh-bh-l' }, row)));
  }
  else { editBtn.className = 'pjh-hbtn'; editBtn.setAttribute('aria-label', '본문 편집'); acts.prepend(editBtn); }
  textHost.append(contentHost);
  paintText();

  // ── 코멘트 칸 ──
  const withCol = (h <= 1 && w >= 3) || (h >= 2 && w >= 2);
  const withInline = w <= 1 && h >= 3;
  const cmtHost = el('div', { class: 'pjh-cmt-col' });
  const cnt = el('span', { class: 'pjh-wf-txt' }, hubIcon('comment', 13), '코멘트');
  const cmtCard = (c: any, compact = false): HTMLElement => hubCtx(el('div', { class: 'pjh-cm' + (compact ? ' compact' : '') },
    personFace(c.actor, 'pjv-ava', c.display_name || ctx.memberName(c.actor)),
    el('div', { class: 'pjh-cm-b' },
      el('div', { class: 'pjh-cm-h' }, el('b', { text: c.display_name || ctx.memberName(c.actor) || '' }), el('span', { text: c.ts ? relTime(c.ts) : '' })),
      el('div', { class: 'pjh-cm-t', text: stripMd(c.body || '') }))) as HTMLElement,
  String(c.display_name || ctx.memberName(c.actor) || '코멘트'), '코멘트' + (c.ts ? ' · ' + relTime(c.ts) : ''), () => [copyRow('코멘트 복사', String(c.body || ''))]);
  const composer = (): HTMLElement => {
    const ta = el('textarea', { class: 'pjh-composer-in', rows: '1', placeholder: '코멘트 남기기…' }) as HTMLTextAreaElement;
    const send = el('button', { class: 'pjh-sbtn', type: 'button', title: '보내기 (⌘Enter)' }, hubIcon('send', 12));
    const go = async () => {
      const text = ta.value.trim(); if (!text) return;
      send.disabled = true; ta.disabled = true;
      try { await api('/api/ui/v6/tasks/' + pid + '/comments', { method: 'POST', body: JSON.stringify({ text }) }); ta.value = ''; ctx.D.invalidate('comments'); ctx.refreshGrid(); }
      catch (err: any) { toast('보내지 못했습니다. ' + (err && err.message || err), true); send.disabled = false; ta.disabled = false; }
    };
    send.onclick = go;
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } });
    ta.addEventListener('input', () => { ta.rows = Math.min(4, Math.max(1, ta.value.split('\n').length)); });
    return el('div', { class: 'pjh-composer' }, ta, send);
  };

  const twoB = withCol ? el('div', { class: 'pjh-two-b', style: 'grid-template-columns:minmax(0,1fr) ' + (modal ? 340 : w >= 3 ? 250 : 220) + 'px' }, textHost, cmtHost) as HTMLElement : null;
  if (twoB) body.append(twoB);
  else { body.append(textHost); if (withInline) body.append(cmtHost); }

  ctx.D.comments().then((cs: any[]) => {
    const unread = unreadComments(cs, lastRead(pid), ctx.meId);
    cnt.append(' ' + cs.length);
    if (unread) cnt.append(el('span', { class: 'pjh-pill new', text: '새 ' + unread }));
    if (!withCol && !withInline) return;
    //  #5630 — 코멘트가 아직 없으면 옆 칸(빈 상자 + «아직 코멘트가 없어요»)을 세우지 않는다. 본문이 폭을 다 쓰고, 맨 밑에 글쓰기 한 줄만 둔다.
    if (!cs.length && !modal) {
      if (twoB) { twoB.style.gridTemplateColumns = 'minmax(0,1fr)'; twoB.classList.add('nocmt'); }
      cmtHost.classList.add('bare');
      if (h >= 2) cmtHost.append(composer());
      return;
    }
    const newest = cs.slice().reverse();
    cmtHost.append(el('div', { class: 'pjh-cmt-h' }, hubIcon('comment', 13), el('b', { text: '코멘트 ' + cs.length }), unread ? el('span', { text: '· 새 ' + unread }) : null));
    const list = el('div', { class: 'pjh-cmt-list', 'data-mscroll': 'cmt' });
    const n = modal ? newest.length : withInline ? 2 : (h <= 1 ? 2 : h * 3);
    for (const c of newest.slice(0, n)) list.append(cmtCard(c, withInline));
    if (!cs.length) list.append(el('div', { class: 'pjh-stat', text: '아직 코멘트가 없습니다.' }));
    cmtHost.append(list);
    if (h >= 2) cmtHost.append(composer());
    markRead(pid, cs);   // 칸에 보였으면 읽은 것 — 섹션 배지와 같은 표식(pjv_cmt_read_<pid>)
  });

  // ── 바닥 ──
  if (modal) foot.append(footText('본문 ' + bodyCharCount(md).toLocaleString() + '자'), cnt);
  else if (w <= 1 && h <= 1) foot.append(cnt, editBtn, btn('열기', 'btn-ghost', open));
  else if (withCol || withInline) foot.append(footText('본문 ' + bodyCharCount(md).toLocaleString() + '자'), btn('열기', 'btn-ghost', open));   // 같은 뜻은 같은 말 — 어느 크기든 «열기»
  else foot.append(cnt, btn('열기', 'btn-ghost', open));
};
