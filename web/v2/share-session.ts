// v2/share-session.ts — 세션 공유(#2116). 문패 오른쪽 [공유] 가 여는 팝오버.
//
// 왜 필요했나(실측 2026-08-26): 상민님이 원준님 세션 링크를 열었더니 403(no-access)·404 로 안 열렸다.
//  서버에는 초대(invites)가 처음부터 다 있었다 — `canAttach`(terminal/sessions.ts) · `canSeeSession`(write-cap.ts) ·
//  `nodeSessionVisible`(node/protocol.ts) 셋 다 초대를 본다. **없던 건 이 화면의 입구뿐**이었다:
//  구 셸엔 [이름·초대 수정] 이 있는데 새 셸엔 세션 초대가 아예 없어서, 소유자가 남을 부를 방법이 없었다.
//
// 그래서 여기서 넓히는 건 정책이 아니라 **입구**다. 서버 규칙은 그대로 두고, 소유자가 명시적으로 고른 사람만
//  들어온다(프로젝트에 붙었다고 자동으로 열리지 않는다 — 그건 다른 축이고 대표 판단이 필요한 일이다).
//
// ⚠ 초대는 **소유자만** 바꿀 수 있다(서버 assertManage — admin 도 예외가 아니다). 남의 세션에서는 이 창이
//  '누가 볼 수 있나'를 읽기 전용으로 보여주고, 무엇을 눌러야 하는지(소유자에게 요청)를 말한다. 눌러 보고
//  403 을 받게 두지 않는다.
import { anchoredPopover, api, el, personFace, state, toast } from '../core.js';
import { viewersOf, type Viewer } from './presence.js';
import { inviteAdded, inviteDirty, shareEnterAction } from '../lib/share-enter.js';   // #3870 — 빈 칸 ↵ = 초대
import { leaveInvitedSession } from '../session-actions.js';   // #3870 — 초대받은 사람만 나간다
import { sessionInviteProjectNote, sessionInviteProjectToast, type AccessConfig } from '../lib/proj-access.js';   // #5598 — 세션에 초대하면 프로젝트에도 초대된다
import { touchOnly, touchText } from '../lib/touch-only.js';

interface ShareSess {
  id: string;
  label: string;
  node: string | null;
  owned: boolean;
  owner: string;
  invites: string[];
  /** 이 세션이 붙은 프로젝트(없으면 null) — #5598 닫힌 프로젝트면 초대한 사람이 그 프로젝트도 보게 된다는 것을 미리 말한다. */
  projectId: number | null;
}

interface MemberRow { id: string; display_name?: string | null }

const nameOf = (m: MemberRow): string => String(m.display_name || m.id);

/** 세션 행(v2 Sess)에서 공유에 필요한 것만 뽑는다. raw 가 비어도 안전한 기본값으로 떨어진다. */
export function shareSessOf(s: any): ShareSess | null {
  if (!s || !s.id) return null;
  const raw = s.raw || {};
  return {
    id: String(s.id),
    label: String(s.label || s.id),
    node: s.node ? String(s.node) : null,
    owned: !!s.owned,
    owner: String(raw.owner || ''),
    invites: Array.isArray(raw.invites) ? raw.invites.map((x: any) => String(x)) : [],
    projectId: Number(s.projectId ?? raw.projectId) > 0 ? Number(s.projectId ?? raw.projectId) : null,
  };
}

const sec = (t: string): HTMLElement => el('div', { class: 'pn-share-sec', text: t });
const fine = (t: string): HTMLElement => el('p', { class: 'pn-share-fine', text: t });

/** 지금 보고 있는 사람 줄 — 팝오버 맨 위(구글 문서와 같은 자리). 아무도 없으면 통째로 생략한다. */
function viewersBlock(sid: string, meId: string): HTMLElement | null {
  const vs: Viewer[] = viewersOf(sid);
  if (!vs.length) return null;
  return el('div', { class: 'pn-share-block' },
    sec('지금 보고 있는 사람'),
    el('div', { class: 'pn-share-people' },
      ...vs.map((v) => el('span', { class: 'pn-share-person' },
        personFace(v.id, 'pn-share-face', v.name),
        el('span', { text: v.name + (v.id === meId ? ' (나)' : '') })))));
}

export function openSharePopover(anchor: HTMLElement, s: ShareSess, onSaved?: (invites: string[]) => void): void {
  const meId = String((state.me as any)?.userId || '');
  const chosen = new Set<string>(s.invites);
  let members: MemberRow[] = [];
  //  #5598 — 세션에 초대하면 그 세션의 프로젝트(닫힌 프로젝트일 때)에도 초대된다(서버 session-state.ts syncPrivateInviteMembers).
  //   사람이 «세션만 보여 주는 줄 알았는데 프로젝트까지 열렸다» 고 느끼지 않게, 초대하기 전에 이 창에서 말한다.
  //   프로젝트를 못 읽으면(나에게 안 보이는 프로젝트 · 조회 실패) 말하지 않는다 — 모르는 것을 단정하지 않는다.
  let proj: { name?: string | null; draft?: boolean | null; invite_only?: boolean | null } | null = null;
  let projCfg: AccessConfig | undefined;

  const body = el('div', { class: 'pn-share-body' }, el('p', { class: 'pn-share-fine', text: '불러오는 중…' })) as HTMLElement;
  const panel = el('div', { class: 'pn-share', role: 'dialog', 'aria-label': '세션 공유' },
    el('div', { class: 'pn-share-head' },
      el('b', { text: '공유' }),
      el('span', { class: 'pn-share-sub ell1', title: s.label, text: s.label })),
    body) as HTMLElement;
  const close = anchoredPopover(anchor, panel);

  // ── 남의 세션 — 읽기 전용 + 무엇을 해야 하는지 ──────────────────────────────────
  function paintReadOnly(): void {
    const ownerNm = members.length ? nameOf(members.find((m) => m.id === s.owner) || { id: s.owner }) : s.owner;
    const withMe = [s.owner, ...s.invites];
    body.replaceChildren(...[
      viewersBlock(s.id, meId),
      el('div', { class: 'pn-share-block' },
        sec('이 세션을 볼 수 있는 사람'),
        el('div', { class: 'pn-share-people' },
          ...withMe.map((id) => {
            const nm = members.length ? nameOf(members.find((m) => m.id === id) || { id }) : id;
            return el('span', { class: 'pn-share-person' },
              personFace(id, 'pn-share-face', nm),
              el('span', { text: nm + (id === s.owner ? ' · 소유자' : '') }));
          }))),
      fine(`초대는 소유자만 바꿀 수 있습니다. ${ownerNm}님에게 이 세션에 초대해 달라고 요청하세요.`),
      //  #3870 — 초대받은 사람만 나간다(만든 사람은 이 창이 편집기라 여기 안 온다 · 서버도 거절한다).
      //   명단에 내가 없으면(관리자가 보는 남의 세션 등) 나갈 자리가 없으니 단추도 없다.
      meId && meId !== s.owner && s.invites.includes(meId)
        ? el('div', { class: 'pn-share-act' },
            el('button', { class: 'btn btn-ghost btn-sm pn-share-leave', type: 'button', text: '이 세션에서 나가기',
              onclick: () => { close(); void leaveInvitedSession({ id: s.id, label: s.label }); } }))
        : null,
    ].filter(Boolean) as HTMLElement[]);
  }

  // ── 내 세션 — 초대 편집 ──────────────────────────────────────────────────────
  function paintEditor(): void {
    const q = el('input', { class: 'pn-share-in', type: 'text', placeholder: '이름으로 찾기', 'aria-label': '초대할 사람 찾기' }) as HTMLInputElement;
    const chips = el('div', { class: 'pn-share-chips' }) as HTMLElement;
    const list = el('div', { class: 'pn-share-list' }) as HTMLElement;
    const save = el('button', { class: 'btn btn-primary btn-sm pn-share-save', type: 'button' }) as HTMLButtonElement;
    //  #3870 — 지금 Enter 가 무엇을 하나를 한 줄로(↵ 표식이 어디에 붙었나와 같은 말). 할 일이 없으면 비운다.
    const hint = el('p', { class: 'pn-share-fine pn-share-hint', 'aria-live': 'polite' }) as HTMLElement;
    let saving = false;
    const dirty = (): boolean => inviteDirty(s.invites, chosen);
    const enterNow = (mod = false) => shareEnterAction({ query: q.value, hasTop: !!top, dirty: dirty(), mod });
    //  저장 단추 — 새로 담은 사람이 있으면 «초대», 빼기만 했으면 «저장». ↵ 가 저장을 가리키면 단추에도 ↵ 를 단다.
    const paintAct = (): void => {
      const toSave = enterNow() === 'save';
      save.replaceChildren(el('span', { text: inviteAdded(s.invites, chosen).length ? '초대' : '저장' }),
        ...(toSave && !touchOnly() ? [el('span', { class: 'pn-share-kbd pn-share-kbd--btn', 'aria-hidden': 'true', text: '↵' })] : []));   // replaceChildren 은 null 을 글자 «null» 로 붙인다 — 없는 조각은 넘기지 않는다
      save.disabled = saving || !dirty();   // 저장 중엔 꺼 둔다 — 그 사이 타이핑이 단추를 다시 켜 두 번째 요청이 나가지 않게(격리 리뷰)
      hint.textContent = toSave
        ? (inviteAdded(s.invites, chosen).length ? touchText('[초대]를 누르면 초대합니다. 더 초대하려면 이름을 이어서 입력하세요.', 'Enter를 한 번 더 누르면 초대합니다. 더 초대하려면 이름을 이어서 입력하세요.') : touchText('[저장]을 누르면 저장합니다.', 'Enter를 누르면 저장합니다.'))
        : '';
      hint.hidden = !toSave;
    };

    const drawChips = (): void => {
      chips.replaceChildren(...(chosen.size
        ? [...chosen].map((id) => {
            const nm = nameOf(members.find((m) => m.id === id) || { id });
            return el('span', { class: 'pn-share-chip' },
              personFace(id, 'pn-share-face', nm), el('span', { text: nm }),
              el('button', { class: 'pn-share-x', type: 'button', title: nm + ' 빼기', 'aria-label': nm + ' 빼기',
                onclick: () => { chosen.delete(id); drawChips(); drawList(); q.focus(); } }, el('span', { text: '×' })));
          })
        : [el('span', { class: 'pn-share-fine', text: '아직 아무도 없습니다. 나만 볼 수 있는 비공개 세션입니다.' })]));
    };
    // 지금 목록 맨 위에 있는 사람 — Enter 가 고르는 대상이다(아래 keydown). drawList 가 매번 갱신한다.
    let top: MemberRow | null = null;
    const pick = (m: MemberRow): void => { chosen.add(m.id); q.value = ''; drawChips(); drawList(); q.focus(); };
    const drawList = (): void => {
      const kw = q.value.trim().toLowerCase();
      // 나·소유자는 후보가 아니다(이미 볼 수 있다 — 서버 validInvites 도 소유자를 걸러낸다).
      const cand = members.filter((m) => m.id !== s.owner && !chosen.has(m.id)
        && (!kw || nameOf(m).toLowerCase().includes(kw) || m.id.toLowerCase().includes(kw)));
      const shown = cand.slice(0, 8);
      top = shown[0] || null;
      //  ↵ 표식은 Enter 가 **지금 할 일** 하나에만 — 맨 위 사람을 담을 때만 그 줄에 단다(저장할 때는 저장 단추에, paintAct).
      const pickMark = enterNow() === 'pick';
      list.replaceChildren(...(shown.length
        // 맨 위 한 줄만 표식을 단다 — Enter 가 무엇을 고를지 **눌러 보기 전에** 보이게(안 그러면 도박이 된다).
        ? shown.map((m, i) => el('button', { class: 'pn-share-row' + (i === 0 && pickMark ? ' on' : ''), type: 'button',
            onclick: () => pick(m) },
            personFace(m.id, 'pn-share-face', nameOf(m)), el('span', { text: nameOf(m) }),
            i === 0 && pickMark ? el('span', { class: 'pn-share-kbd', text: '↵' }) : null))
        : [el('p', { class: 'pn-share-fine', text: kw ? '그런 사람이 없습니다.' : '부를 사람이 더 없습니다.' })]));
      paintAct();
    };
    q.addEventListener('input', drawList);
    // Enter — 칸에 글자가 있으면 맨 위 사람 담기, 빈 칸이면 저장(#3870 · lib/share-enter 머리말). ⌘/Ctrl+Enter 는 곧바로 저장.
    //  한글 조합 중의 Enter 는 **확정**이지 선택이 아니다 — isComposing 으로 가른다(원준 2026-09-10).
    //  (그 가드가 없으면 «장원」 까지 친 상태의 Enter 가 조합을 끝내면서 동시에 엉뚱한 사람을 담는다.)
    q.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const act = enterNow(e.metaKey || e.ctrlKey);
      if (act === 'pick' && top) pick(top);
      else if (act === 'save' && !save.disabled) save.click();
    });

    save.onclick = async (): Promise<void> => {
      if (save.disabled || saving) return;
      saving = true; save.disabled = true;
      const invites = [...chosen];
      const added = inviteAdded(s.invites, invites);
      try {
        const b: Record<string, unknown> = { invites };
        if (s.node) b.node = s.node;   // 노드 세션은 게이트웨이가 그 노드로 중계한다(routes.ts 가 body.node 를 본다)
        const r: any = await api('/api/ui/terminal/sessions/' + encodeURIComponent(s.id), { method: 'POST', body: JSON.stringify(b) });
        s.invites = invites;
        onSaved?.(invites);
        //  «알림을 보냈어요» 는 서버가 실제로 보낸 수(notified)가 있을 때만 말한다(구 게이트웨이는 그 값을 안 준다).
        const names = added.map((id) => nameOf(members.find((m) => m.id === id) || { id }));
        const sent = Number(r && r.notified) > 0;
        toast(added.length
          ? `${names.length > 2 ? names.slice(0, 2).join(', ') + ` 외 ${names.length - 2}명` : names.join(', ')}님을 초대했습니다` + (sent ? '. 알림을 보냈습니다.' : '.')
            + sessionInviteProjectToast(proj, projCfg)   // #5598 — 닫힌 프로젝트면 «프로젝트 «…»도 함께 볼 수 있어요.»
          : invites.length ? `${invites.length}명이 이 세션을 볼 수 있습니다.` : '비공개로 바꿨습니다. 이제 나만 볼 수 있습니다.');
        close();
      } catch (e: any) { saving = false; paintAct(); toast('공유하지 못했습니다. ' + (e?.message || '알 수 없는 오류'), true); }
    };

    body.replaceChildren(...[
      viewersBlock(s.id, meId),
      el('div', { class: 'pn-share-block' }, sec('함께 볼 사람'), chips, q, list, hint),
      fine('고른 사람만 이 세션을 보고 열 수 있습니다.'),
      projNote(),
      el('div', { class: 'pn-share-act' },
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '취소', onclick: () => close() }), save),
    ].filter(Boolean) as HTMLElement[]);
    drawChips(); drawList();
    // 이 창을 여는 목적이 «사람을 고르는 것» 하나뿐이라, 열자마자 손을 검색칸에 둔다(원준 2026-09-10).
    //  DOM 에 붙은 다음 틱에 건다 — replaceChildren 직후엔 아직 문서에 없어 focus 가 먹지 않는다.
    setTimeout(() => { if (q.isConnected) q.focus(); }, 0);
  }

  /** 닫힌 프로젝트의 세션일 때만 서는 한 줄(#5598). */
  function projNote(): HTMLElement | null {
    const t = sessionInviteProjectNote(proj, projCfg);
    return t ? el('p', { class: 'pn-share-fine pn-share-projnote', text: t }) : null;
  }

  void (async () => {
    //  명부와 프로젝트를 함께 묻는다 — 프로젝트 안내가 창이 뜬 뒤에 끼어들면 단추 자리가 밀린다.
    const projP = s.owned && s.projectId
      ? api('/api/ui/v6/projects/' + s.projectId).then((d: any) => { proj = (d && (d.project || d)) || null; projCfg = d && d.access ? { mode: d.access.mode === 'open' ? 'open' : 'invite', enforced: d.access.enforced !== false } : undefined; })
          .catch(() => { proj = null; })
      : Promise.resolve();
    try {
      const d: any = await api('/api/ui/dash/members');
      members = ((d && d.members) || []).map((m: any) => ({ id: String(m.id), display_name: m.display_name }));
    } catch (_) { members = []; }   // 명부를 못 받아도 창은 뜬다 — 이름 자리에 id 가 나갈 뿐이다
    await projP;
    if (!panel.isConnected) return;
    if (s.owned) paintEditor(); else paintReadOnly();
  })();
}
