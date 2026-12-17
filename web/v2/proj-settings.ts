// v2/proj-settings.ts — **프로젝트 정보** 창(#1719 원준 2026-08-20).
//
//  왜 따로인가: 이름·상태·본문·할 일은 **자주 고치는 것이 아니다**. 그런데 종전 화면들은 그걸 늘 펼쳐 두느라
//  정작 매일 보는 것(세션·자료)의 자리를 빼앗았다. 그래서 기본 뷰는 그것들을 화면에서 빼고 여기 한곳에 모은다 —
//  문패 [정보]와 개요 부품의 [프로젝트 정보에서 고치기]가 같은 창을 연다.
//  이름은 '설정'이 아니라 **정보**(원준 2026-08-20) — 내용물이 동작 옵션이 아니라 프로젝트 그 자체라서다.
//
//  저장은 **손대면 곧바로** — 이름·상태는 고른 그 자리에서, 본문은 타자가 멎으면(1.2s) 자동으로.
//  '적용'도 '[본문 저장]'도 두지 않는다(#1719 원준 2026-08-21): 한 창 안에서 어떤 칸은 즉시 남고
//  어떤 칸만 버튼을 요구하면 규칙이 둘로 갈린다 — 사람은 버튼을 못 보고 창을 닫고, 쓴 글이 사라진다.
import { api, el, toast } from '../core.js';
import { clearUnsaved, keepUnsaved } from './unsaved-store.js';   // #4084 — 창이 닫힌 뒤 실패한 본문 저장의 글을 글칸 밖에
import { autoSaveCore } from '../lib/autosave.js';
import { pnIcon } from './panes-parts.js';
import { confirmProjectArchive, trashProjectFlow } from '../session-actions.js';   // #1851 — [보관] 확인창(사이드바 우클릭과 같은 문구)
import { archiveSessionUrl, myLiveSessionsIn } from '../lib/sess-archive.js';   // #6549 — 도는 내 세션을 사이드바와 같은 자로 세고 멈춘다
import { isMineSess } from './sess-merge.js';
import type { Sess } from './views.js';

export interface ProjSettingsOpts {
  id: number;
  detail: any;
  onChanged?: () => void;
  /** #6549 — 셸이 들고 있는 세션 목록. 보관할 때 이 프로젝트의 도는 내 세션을 세고 멈춘다(상세 응답에는 세션이 없다). */
  sessions?: () => readonly Sess[];
}

const STATES: Array<{ key: string; label: string; status: string }> = [
  { key: 'todo', label: '할 일', status: 'todo' },
  { key: 'in_progress', label: '진행 중', status: 'in_progress' },
  { key: 'done', label: '완료', status: 'done' },
];

export function openProjSettings(opts: ProjSettingsOpts): void {
  const id = opts.id;
  const p = (opts.detail && opts.detail.project) || {};
  let closed = false;

  const back = el('div', { class: 'pn-modal-back' });
  const panel = el('section', { class: 'pn-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '프로젝트 정보' });
  const close = (): void => {
    if (closed) return;
    closed = true;
    // 닫기(X·Esc·바깥 클릭)로 빠져나가도 미저장분은 남긴다 — 창은 곧바로 닫히고 저장은 뒤에서 끝난다.
    //  요소가 지워지며 blur 가 안 뜨는 브라우저가 있어 blur 만 믿을 수 없다.
    flushName(); void flushDesc();
    back.remove(); panel.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', close);

  // ── 이름 ──
  const nameIn = el('input', { class: 'pn-set-name', type: 'text', value: String(p.name || ''), 'aria-label': '프로젝트 이름' }) as HTMLInputElement;
  let nameSaved = String(p.name || '');
  // blur 와 close 가 잇달아 부를 수 있으므로 보내기 **전에** 기준값을 옮겨 둔다(중복 전송 방지·실패하면 되돌린다).
  const flushName = (): void => {
    const v = nameIn.value.trim();
    if (!v || v === nameSaved) return;
    const prev = nameSaved; nameSaved = v;
    void api('/api/ui/v6/projects/' + id, { method: 'POST', body: JSON.stringify({ name: v }) })
      .then(() => { p.name = v; toast('이름을 바꿨어요.'); opts.onChanged?.(); })
      .catch((e: any) => { nameSaved = prev; toast('이름을 바꾸지 못했어요 — ' + (e?.message || e), true); });
  };
  nameIn.addEventListener('blur', flushName);

  // ── 상태 ──
  const cur = p.status_category === 'done' ? 'done' : p.status_category === 'unstarted' ? 'todo' : 'in_progress';
  const stateRow = el('div', { class: 'pn-set-states' }, ...STATES.map((s) =>
    el('button', {
      class: 'pn-set-state' + (s.key === cur ? ' on' : ''), type: 'button', 'aria-pressed': String(s.key === cur),
      text: s.label,
      onclick: (e: MouseEvent) => {
        const btn = e.currentTarget as HTMLElement;
        void api('/api/ui/v6/projects/' + id + '/status', { method: 'POST', body: JSON.stringify({ status: s.status, status_raw: s.key }) })
          .then(() => {
            stateRow.querySelectorAll('.pn-set-state').forEach((n) => { n.classList.remove('on'); n.setAttribute('aria-pressed', 'false'); });
            btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true');
            toast('상태를 바꿨어요.'); opts.onChanged?.();
          })
          .catch((err: any) => toast('상태를 바꾸지 못했어요 — ' + (err?.message || err), true));
      },
    })));

  // ── 본문 ──
  const desc = el('textarea', { class: 'pn-set-desc', rows: '10', placeholder: '이 프로젝트가 무엇인지 적어 두면 세션도 그걸 읽고 일합니다.', 'aria-label': '프로젝트 본문' }) as HTMLTextAreaElement;
  desc.value = String(p.description || '');
  // 자동저장 — 프로젝트 상세 본문(projects/detail-body.ts)과 같은 박자(1.2s 디바운스 + 칸을 떠날 때·창 닫을 때 flush).
  //  저장했다는 신호는 토스트가 아니라 칸 아래 작은 글씨다 — 타자를 칠 때마다 토스트가 뜨면 그게 방해가 된다.
  const descChip = el('span', { class: 'pn-set-chip' });
  const setChip = (t: string, warn?: boolean): void => { descChip.textContent = t; descChip.classList.toggle('warn', !!warn); };
  // 상태기계는 공용(lib/autosave — 값으로 시험한다)을 쓴다. 종전엔 같은 것을 여기 손으로 한 벌 더 짜 두었고, 곁칸에서 고친
  //  결함(도는 저장을 안 기다리는 flush · 실패한 글을 낡은 사본으로 남김)이 이쪽에 그대로 남았다(격리 리뷰 2026-09-20~21).
  // #4084 가드 저장 — 고치기 시작한 글(descBase)을 같이 보낸다. 그 사이 세션이 본문 끝에 덧붙인 기록은 서버가 살려 합쳐
  //  돌려준다(통째 교체로 지우지 않는다). 꼬리가 아닌 곳이 바뀌었으면 409 — 덮지 않고 알린다.
  let descBase = desc.value, descErr: any = null;
  let descStashed = false;                                   // 이 창이 보관소에 남긴 글이 있나(성공한 저장은 그것만 지운다)
  const descCore = autoSaveCore({
    read: () => desc.value,
    save: async (md) => {
      const r = await api('/api/ui/v6/projects/' + id, { method: 'POST', body: JSON.stringify({ description: md || null, description_base: descBase }) });
      const kept = String(r?.project?.description ?? md);
      descBase = kept; p.description = kept;
      return kept;
    },
    adopt: (kept, sent) => {
      if (desc.value !== sent) return;                       // 저장하는 동안 더 친 글이 있다 — 다음 저장이 새 기준 위에 얹는다
      const s0 = desc.selectionStart, e0 = desc.selectionEnd;
      desc.value = kept;
      try { desc.setSelectionRange(s0, e0); } catch (_) { /* 포커스 없음 */ }
    },
    status: (st) => {
      if (st === 'typing') setChip('쓰는 중…');
      else if (st === 'saving') setChip('저장 중…');
      else if (st === 'idle') setChip('');
      else if (st === 'saved') { setChip('저장했어요.'); window.setTimeout(() => { if (descChip.textContent === '저장했어요.') setChip(''); }, 1600); }
      else { setChip('저장하지 못했어요.', true); toast('본문을 저장하지 못했어요 — ' + (descErr?.message || descErr), true); }
    },
    onSaved: () => { if (descStashed) { clearUnsaved(id, 'body'); descStashed = false; } opts.onChanged?.(); },
    onFail: (e, live) => {
      descErr = e;
      if (!desc.isConnected) {
        // 창은 이미 닫혔다(닫기는 저장을 기다리지 않는다) — 안내할 칸이 없다. **지금 글칸의 글**(live — 보낸 글이 아니다)을
        //  글칸 밖에 남기고 토스트로 알린다: 곁칸 태스크의 [본문]을 열면 그 글을 꺼낼 수 있다.
        descStashed = keepUnsaved(id, 'body', live);
        toast(descStashed ? '본문을 저장하지 못했어요. 우측 사이드바 태스크의 [본문]을 열면 쓰던 글을 꺼낼 수 있어요.' : '본문을 저장하지 못했어요: ' + ((e as any)?.message || e), true);
        return (e as any)?.status === 409 ? 'pause' : 'handled';
      }
      if ((e as any)?.status !== 409) return;                // 일반 실패 — 상태 'failed' 가 칩·토스트로 알린다
      // 다른 곳에서 본문이 바뀌었다 — 같은 저장을 1.2초마다 되풀이하지 않게 멈추고, 사람이 창을 다시 열어 최신에서 잇게 한다.
      setChip('다른 곳에서 본문이 바뀌었어요 — 쓰던 글을 복사해 두고 이 창을 다시 열어 주세요.', true);
      return 'pause';
    },
    delayMs: 1200,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (h) => window.clearTimeout(h as number),
  }, desc.value);
  const queueDesc = (): void => descCore.input();
  const flushDesc = (): Promise<void> => descCore.flush();
  desc.addEventListener('input', queueDesc);
  desc.addEventListener('blur', () => { void flushDesc(); });

  // ── 할 일 ──
  const taskList = el('div', { class: 'pn-set-tasks' });
  const taskIn = el('input', { class: 'pn-set-tin', type: 'text', placeholder: '할 일을 적고 Enter 를 누르세요.', 'aria-label': '새 할 일' }) as HTMLInputElement;
  taskIn.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const name = taskIn.value.trim();
    if (!name) return;
    taskIn.disabled = true;
    void api('/api/ui/v6/projects/' + id + '/tasks', { method: 'POST', body: JSON.stringify({ name }) })
      .then(() => { taskIn.value = ''; toast('할 일을 더했어요.'); opts.onChanged?.(); void reload(); })
      .catch((err: any) => toast('더하지 못했어요 — ' + (err?.message || err), true))
      .finally(() => { taskIn.disabled = false; taskIn.focus(); });
  });

  function paintTasks(tasks: any[]): void {
    if (!tasks.length) { taskList.replaceChildren(el('p', { class: 'pn-fine', text: '할 일이 아직 없어요.' })); return; }
    taskList.replaceChildren(...tasks.map((t) => {
      const isDone = t.status_category === 'done';
      return el('div', { class: 'pn-set-trow' + (isDone ? ' done' : '') },
        el('button', {
          class: 'pn-tcheck' + (isDone ? ' on' : ''), type: 'button', 'aria-pressed': String(isDone),
          title: isDone ? '아직 안 끝난 것으로 되돌립니다' : '끝냈다고 표시합니다',
          onclick: () => {
            void api('/api/ui/v6/tasks/' + t.id, { method: 'POST', body: JSON.stringify({ status: isDone ? 'todo' : 'done' }) })
              .then(() => { opts.onChanged?.(); void reload(); })
              .catch((e: any) => toast('바꾸지 못했어요 — ' + (e?.message || e), true));
          },
        }),
        el('span', { class: 'n ell2', text: t.name || '이름 없는 할 일' }),
        el('a', { class: 'pn-fine', href: '#/t/' + t.id, text: '열기 ↗' }));
    }));
  }
  paintTasks(Array.isArray(p.tasks) ? p.tasks : []);

  async function reload(): Promise<void> {
    try {
      const d: any = await api('/api/ui/v6/projects/' + id);
      if (closed || !d?.project) return;
      paintTasks(Array.isArray(d.project.tasks) ? d.project.tasks : []);
    } catch (_) { /* 목록만 못 갱신한 것이라 창은 그대로 둔다 */ }
  }

  const sec = (title: string, hint: string, ...kids: any[]): HTMLElement =>
    el('section', { class: 'pn-set-sec' }, el('h3', { text: title }), el('p', { class: 'pn-fine', text: hint }), ...kids);

  // ── 보관(#1851) — 통째로 아카이브로 / 해제. 삭제가 아니라 '평소 화면에서 치우기'. ──
  //  #6549 — 도는 내 세션 수는 셸이 넘긴 목록(opts.sessions)에서 사이드바(side.ts setArchived)와 같은 함수로 센다.
  //   종전엔 liveN 에 0 을 박아 넣어 «세션 N개는 멈춥니다» 가 늘 빠졌고, 이 창은 세션을 멈추지도 않았다(사이드바만 멈췄다).
  //  보내고 나면 창을 닫고 아카이브 화면으로 — 사라진 것이 어디로 갔는지 바로 보여 준다.
  const archived = !!p.archived_at;
  const archBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: archived ? '보관 해제' : '보관하기',
    title: archived ? '원래 자리(사이드바·보드)로 되돌립니다' : '사이드바·보드에서 빼고 [지난 세션] ▸ 「보관한 프로젝트」에 둡니다' }) as HTMLButtonElement;
  archBtn.onclick = () => {
    void (async () => {
      const live = archived ? [] : myLiveSessionsIn(opts.sessions?.() || [], Number(id), isMineSess);
      if (!archived && !await confirmProjectArchive({ name: String(p.name || ''), liveN: live.length })) return;
      archBtn.disabled = true;
      try {
        //  확인창이 말한 그 세션들을 먼저 멈춘다(사이드바와 같은 순서) — 하나가 실패해도 보관은 계속한다.
        for (const s of live) {
          try { await api(archiveSessionUrl({ id: s.id, node: s.node || null }), { method: 'DELETE' }); }
          catch (e: any) { toast('세션 하나를 멈추지 못했습니다. ' + ((e && e.message) || e), true); }
        }
        await api('/api/ui/v6/projects/' + id + '/archive', { method: 'POST', body: JSON.stringify({ archived: !archived }) });
        toast(archived ? '보관을 해제했어요 — 원래 자리로 돌아왔어요.' : '보관했어요 — [지난 세션] ▸ 「보관한 프로젝트」에 있어요.');
        p.archived_at = archived ? null : new Date().toISOString();
        opts.onChanged?.();
        close();
        if (!archived) location.hash = '#/archive';
      } catch (e: any) { archBtn.disabled = false; toast((archived ? '보관을 해제하지' : '보관하지') + ' 못했어요 — ' + (e?.message || e), true); }
    })();
  };

  // ── 삭제 = 휴지통으로(#1851, 원준 2026-08-24) — 창 맨 아래 '위험 구역'(설정 창의 관례). 프로젝트와 그 아래 내 세션이 한 묶음으로
  //  휴지통에 간다(도는 세션은 멈춤). 함께 갈 세션 수·멈출 세션 수는 서버가 세어 준다(#3778 trash-preview) — 어느 입구든 같은 확인창.
  const trashBtn = el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: '휴지통으로 보내기',
    title: '프로젝트와 그 안의 내 세션을 함께 휴지통으로 보냅니다 — 휴지통에서 복원할 수 있어요' }) as HTMLButtonElement;
  trashBtn.onclick = () => {
    void (async () => {
      //  #3778 — 확인창의 숫자는 서버가 센다(trashProjectFlow → GET …/trash-preview). 종전엔 liveN:0·othersLive:0 을 박아 넣어
      //   «돌고 있는 n개는 그 자리에서 멈춥니다» 도, «남의 세션이 돌고 있어 지금은 안 된다» 도 이 자리에선 절대 안 떴다.
      trashBtn.disabled = true;
      const sent = await trashProjectFlow({ id: Number(id), name: String(p.name || '') });
      if (!sent) { trashBtn.disabled = false; return; }
      opts.onChanged?.();
      close();
      location.hash = '#/trash';
    })();
  };

  panel.replaceChildren(
    el('header', { class: 'pn-modal-h' },
      el('h2', { text: '프로젝트 정보' }),
      el('button', { class: 'pn-modal-x', type: 'button', title: '닫습니다', 'aria-label': '닫기', onclick: close }, pnIcon('x', 'pn-i'))),
    el('div', { class: 'pn-modal-b' },
      sec('이름', '사이드바·탭에 보이는 이름입니다.', nameIn),
      sec('상태', '프로젝트가 지금 어느 단계인지 알려 줍니다.', stateRow),
      sec('본문', '무엇을 하는 프로젝트인지 적어 둡니다. 쓰면 저절로 저장되고, 세션과 리브가 이 글을 읽고 일합니다.', desc, el('div', { class: 'pn-set-foot' }, descChip)),
      sec('할 일', '큰 덩어리만 적어 두면 충분합니다. 자세한 것은 세션이 만들어 줍니다.', taskIn, taskList),
      sec('보관', archived ? '지금 보관 중이에요 — [지난 세션] 화면의 「보관한 프로젝트」에 있어요. 해제하면 사이드바·보드에 다시 보입니다.' : '끝났거나 한동안 안 볼 프로젝트는 통째로 치워 둘 수 있어요. 태스크·세션·지식 연결은 그대로 남습니다.', el('div', { class: 'pn-set-foot' }, archBtn)),
      sec('삭제', '프로젝트를 폴더째 휴지통으로 보냅니다 — 그 안의 내 세션도 함께 가고, 도는 세션은 멈춥니다. 휴지통에서 복원하면 함께 돌아와요.', el('div', { class: 'pn-set-foot' }, trashBtn))),
    el('footer', { class: 'pn-modal-f' },
      el('a', { class: 'btn-text', href: '#/projects2/p/' + id, onclick: () => close(), text: '전체 프로젝트 화면 열기 ↗' }),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '닫기', onclick: close })));

  document.body.append(back, panel);
  window.setTimeout(() => nameIn.focus(), 0);
}
