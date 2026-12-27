// v2/ws-settings.ts — **워크스페이스 설정 모달** (#2188, 2026-08-31 장원준)
//
// 지시 원문: "워크스페이스 [팝오버] 밑에 설정 버튼 하나 만들어서 누르면 모달이 뜨고, 격리된 각
//  워크스페이스에 각각 해야 하는 설정들을 — 기능적인 것 + 아바타나 이름이나 초대까지 — 거기서".
//
// ── 왜 «지금 워크스페이스» 하나만 다루나 ────────────────────────────────────
// 여기 모이는 축(연결한 팀·승격 승인·기능 설정=관리탭)은 전부 **현재 테넌트**에 묶인 API 다.
//  다른 워크스페이스 것을 여기서 흉내내면 반은 되고 반은 안 되는 창이 된다 — 다른 워크스페이스는
//  거기로 전환해서 연다(격리된 각각의 설정이라는 지시와도 맞다). 행 단위 조작(치우기)은 목록의 ✕ 가 한다.
//
// ── 떠나는 문(나가기·삭제)은 여기 없다 ──────────────────────────────────────
// #1875 D5″ 에서 «떠나는 문은 목록 행의 ✕ 하나»로 모았다(문이 둘이면 어느 것이 진짜인지 사라진다).
//  설정 모달이 그 문을 다시 열면 같은 실수를 되풀이하는 것이다.
//
// ── 권한 갈래 ───────────────────────────────────────────────────────────────
//  · 일반 워크스페이스: 이름·아바타 = owner(만든 사람 **과 공동 관리자** — 둘 다 role 'owner' 다. 서버도 같다:
//    코어 requireOwner · CP workspace-update 가 역할 owner 를 받는다. #4122 원준 2026-09-21 «공동 관리자는
//    만든 사람과 권한이 같다» — 9/14 결정의 연장). 구성원·초대 = peopleSection 이 스스로 가른다(can_invite).
//  · primary(박스): 이름 = **조직 이름 그 자체**라 org 프로필(admin)로 간다. 아바타 = 등록부 행의
//    표시값이라 admin 이 바꾼다(registry 활성일 때만 — 저장소가 gw_workspace 라서).
//  · 매니지드: 권위는 CP — 서버(workspace_update)가 묻고 전달한다. 화면 갈래는 role 만 본다.
import { api, el, state, toast } from '../core.js';
import { icon } from './icons.js';
import {
  activeWorkspaceSlug, managedWorkspaces, saveWorkspaceSettings, workspaceFace, type WsFace,
  linkTeam, linkedTeams, pendingPromotions, resolvePromotion, setAutoPromote, unlinkTeam, workspaceInfo,
} from './switcher.js';
import { openMemberModal, peopleSection } from './ws-people.js';
import { openTransfer } from './transfer.js';
import { ask, button, dialog, draft, group, input, isDirty, item, loading, mayLeave, none, paint, row, saveBar, status, toggle, value } from '../settings-ui.js';

export interface WsRowLike {
  slug: string; name: string; kind: string; is_primary?: boolean;
  role?: string | null; face?: WsFace | null; kind_effective?: string;
}

// 색 후보 — 프로젝트/아바타 계열에서 이미 쓰는 톤과 어울리는 8색. «기본» 은 지움(파생값으로 복귀)이다.
const PALETTE = ['#2d6bf0', '#0ea5a3', '#16a34a', '#d97706', '#dc2626', '#9333ea', '#db2777', '#475569'];

const isAdmin = (): boolean => {
  const sc = (state.me as { scopes?: string[] } | null)?.scopes;
  return Array.isArray(sc) && sc.includes('admin');
};
const registryReallyActive = (): boolean =>
  !!((state.me as { workspace_registry?: { active?: boolean } } | null)?.workspace_registry?.active);

let openBack: HTMLElement | null = null;

const isPrimary = (w: WsRowLike): boolean => !!w.is_primary || w.slug === 'primary';

/**
 * 이름과 얼굴은 문패 · 레일 · 사이드바 여러 자리에 그려져, 저장하면 통째로 새로 연다(종전 이름 바꾸기와 같은 선택).
 *  같은 화면의 다른 칸을 함께 저장하는 중이거나 아직 고치는 중이면, 그것이 끝난 뒤에 연다. 새로 열면 적던 것이 사라진다.
 */
function reopenAfter(host: HTMLElement, before: () => void): void {
  const top = (host.closest('[data-st-bar]') as HTMLElement | null) || host;
  const go = (): void => { if (top.isConnected && isDirty(top)) { setTimeout(go, 300); return; } before(); location.reload(); };
  setTimeout(go, 300);
}

/** 이름과 아바타 칸. 워크스페이스 설정 창과 [전체 설정 / 일반](v2/settings.ts, #6702)이 같은 것을 쓴다. onSaved 는 새로 열기 직전에 불린다. */
export function workspaceProfileSec(w: WsRowLike, onSaved: () => void = () => {}): { node: HTMLElement; focus: () => void } {
  const primary = isPrimary(w);
  const owner = primary ? isAdmin() : w.role === 'owner';
  //  primary 아바타의 저장소는 gw_workspace 행이다. registry 가 없으면 저장할 자리가 없어 단추를 그리지 않는다(눌렀더니 400 나는 문).
  const canFace = primary ? (owner && registryReallyActive()) : owner;
  const node = el('div') as HTMLElement;
  const saved = (): void => reopenAfter(node, onSaved);
  const face = (f: WsFace | null | undefined, name: string): HTMLElement =>
    workspaceFace({ name, kind: w.kind_effective || w.kind, slug: w.slug, face: f && (f.color || f.char) ? f : null }, 'v2-wscard-big');

  const d = draft(node, { name: w.name }, {
    check: (c) => (c.name.trim() ? null : '이름을 적어 주세요.'),
    save: async (_p, c) => {
      const newName = c.name.trim(), nameChanged = newName !== w.name;
      if (primary && nameChanged) {
        //  primary 이름 = 조직 이름. 워크스페이스 축이 아니라 조직 프로필이 정본이다(admin 전용).
        //  #5524 — 표시명(display_name)도 함께 바꾼다. 제품이 조직을 부르는 이름은 «표시명, 없으면 이름» 이라
        //   (레일 · 대화 머리말 · 알림 · 등록부 primary 행이 모두 이 규칙), name 만 바꾸면 표시명이 있는 박스에선
        //   저장해도 아무 데도 안 바뀐다(신고 2026-11-11 «저장 눌러도 그대로»). 등록부 행은 서버가 따라 맞춘다.
        //  ⚠ 셀프호스트에서만 — 매니지드는 CP 가 이름의 정본이고 name 으로만 맞춘다(provisioner · renameWorkspace).
        //   거기서 표시명을 박아 두면 이후 CP 이름 변경이 표시명에 가려 영영 안 보인다.
        const body = managedWorkspaces() ? { name: newName } : { name: newName, display_name: newName };
        await api('/api/ui/org/profile', { method: 'POST', body: JSON.stringify(body) });
      }
      if (!primary && nameChanged) await saveWorkspaceSettings(w.slug, { name: newName });
      w.name = newName;
      if (nameChanged) saved();
    },
    redraw: () => draw(),
  });
  const nameHelp = !owner ? (primary ? '관리자만 바꿀 수 있습니다.' : '이름과 아바타는 만든 사람과 공동 관리자가 바꿀 수 있습니다.')
    : '워크스페이스 목록에 보이는 이름입니다.' + (primary && !managedWorkspaces() ? ' 바꾸면 조직 표시명도 같은 이름이 됩니다.' : '');
  const draw = (): void => paint(node, group('', { cls: 'st-x-gen-a' },
    row('이름', { help: nameHelp }, input(d.cur.name, (v) => d.set({ name: v }), { label: '워크스페이스 이름', disabled: !owner })),
    row('아바타', { help: primary && owner && !canFace ? '여러 워크스페이스를 쓰는 곳에서만 바꿀 수 있습니다.' : null },
      face(w.face, w.name), canFace ? button('바꾸기', () => pickFace(w, (f) => face(f, d.cur.name.trim() || w.name), () => { draw(); saved(); })) : null)));
  draw();
  return { node, focus: () => node.querySelector('input')?.focus() };
}

/** 아바타 창. 글자나 색을 비우면 자동으로 그린다(개인은 내 아바타, 팀은 이름 첫 글자). */
function pickFace(w: WsRowLike, look: (f: WsFace) => HTMLElement, done: () => void): void {
  const body = el('div') as HTMLElement, big = el('div', { class: 'st-x-gen-face' }) as HTMLElement;
  const colors = el('div', { class: 'st-x-gen-sws', role: 'group', 'aria-label': '색' }) as HTMLElement;
  const of = (c: { char: string; color: string }): WsFace => {
    const char = Array.from(c.char.trim()).slice(0, 2).join('');
    return { ...(c.color ? { color: c.color } : {}), ...(char ? { char } : {}) };
  };
  const d = draft(body, { char: w.face?.char || '', color: w.face?.color || '' }, {
    save: async (_p, c) => { await saveWorkspaceSettings(w.slug, { face: of(c) }); w.face = of(c); win.close(); done(); },
    redraw: () => draw(),
  });
  const show = (): void => big.replaceChildren(look(of(d.cur)));
  const pick = (color: string): void => { d.set({ color }); show(); swatches(); };
  //  직접 고르기 칸은 한 번만 만든다. 운영체제의 색 고르기가 열려 있는 동안 칸이 바뀌면 그 창이 닫힌다.
  const own = el('input', { class: 'v2wss-swatch v2wss-swatch--pick', type: 'color', 'aria-label': '색 직접 고르기', title: '직접 고르기', oninput: () => pick(own.value) }) as HTMLInputElement;
  const swatches = (): void => {
    const cur = d.cur.color, mark = (on: boolean): string => 'v2wss-swatch' + (on ? ' on' : '');
    own.className = mark(!!cur && !PALETTE.includes(cur)) + ' v2wss-swatch--pick'; own.value = cur || PALETTE[0];
    if (own.parentNode !== colors) colors.append(own);
    const at = [...colors.children].indexOf(document.activeElement as Element);
    [...colors.children].forEach((n) => { if (n !== own) n.remove(); });
    own.before(el('button', { class: mark(!cur) + ' v2wss-swatch--none', type: 'button', title: '자동', 'aria-label': '색 자동', 'aria-pressed': String(!cur), onclick: () => pick('') }, icon('x')),
      ...PALETTE.map((c) => el('button', { class: mark(cur === c), type: 'button', style: 'background:' + c, 'aria-label': '색 ' + c, 'aria-pressed': String(cur === c), onclick: () => pick(c) })));
    if (at >= 0) (colors.children[at] as HTMLElement).focus();
  };
  const draw = (): void => {
    paint(body, big, group('', null,
      row('글자', null, input(d.cur.char, (v) => { d.set({ char: v }); show(); }, { max: 4, placeholder: Array.from((w.name || '?').trim())[0] })),
      row('색', null, colors)));
    show(); swatches();
  };
  const win = dialog({ title: '아바타', kind: 'small', help: '글자는 두 자까지 보입니다. 글자와 색을 비우면 자동으로 정합니다.', body });
  draw();
}

/** 워크스페이스 간 옮기기(#5458) 칸. 관리자만(서버도 admin 을 요구한다). before = 옮기기 창을 열기 전에 부른 쪽을 닫는다. */
export function workspaceTransferSec(before: () => void = () => {}): HTMLElement | null {
  //  이 워크스페이스의 지식을 파일로 내보내고, 다른 워크스페이스에서 받은 파일을 미리 본 뒤 들인다. 창은 v2/transfer.ts 가 따로 연다.
  const go = (tab: 'export' | 'import') => (): void => { before(); openTransfer(tab); };
  return isAdmin() ? group('지식', { cls: 'st-x-gen-b' },
    row('내보내기', null, button('내보내기', go('export'), '', { label: '지식 내보내기' })),
    row('가져오기', null, button('가져오기', go('import'), '', { label: '지식 가져오기' }))) : null;
}

/** 줄 오른쪽의 말. 손댈 것이 있으면 그것을, 없으면 연결한 수를 보인다. */
function teamsState(links: any[], waiting: number): HTMLElement[] {
  const todo = [waiting ? status('승인 대기 ' + waiting + '개', 'warn') : null, links.some((l) => l.state === 'error') ? status('연결 오류', 'bad') : null].filter((x): x is HTMLElement => !!x);
  return todo.length ? todo : [value(links.length ? links.length + '개' : '없음', 'mut')];
}

/** 연결한 팀 · 팀으로 올릴 것 칸(셀프호스트, #1750 승격 경로). 매니지드엔 이 축이 없다(워크스페이스 간 승격은 CP 밖 게이트웨이 연결 개념이라). */
export function workspaceLinksSec(w: WsRowLike): HTMLElement | null {
  if (managedWorkspaces() || isPrimary(w)) return null;
  const host = el('div') as HTMLElement;
  const draw = (links: any[] | null, waiting: number): void => host.replaceChildren(group('', { cls: 'st-x-gen-b' }, item({
    name: '연결한 라이블리 팀',
    right: links ? teamsState(links, waiting) : null,
    open: () => openTeams((l, p) => draw(l, p.length)),
  })) as HTMLElement);
  draw(null, 0);
  void Promise.all([linkedTeams(), pendingPromotions()]).then(([l, p]) => draw(l, p.length));
  return host;
}

export function openWsSettings(w: WsRowLike): void {
  if (openBack) return;
  const primary = isPrimary(w);

  const close = (): void => { openBack?.remove(); openBack = null; document.removeEventListener('keydown', onKey, true); };
  const leave = (): void => mayLeave(box, close);
  const onKey = (e: KeyboardEvent): void => {
    //  위에 다른 창(확인창·구성원 모달·⋯ 메뉴)이 떠 있으면 Esc 는 그쪽 몫이다.
    if (e.key !== 'Escape' || document.querySelector('.ov-back, .pn-ctx, .v2mem-back, .st-back, .st-pop')) return;
    e.stopPropagation(); leave();
  };
  const profile = workspaceProfileSec(w, close);

  // ── 구성원·초대 ────────────────────────────────────────────────────────────
  //  일반 워크스페이스는 명부 덩어리(peopleSection — 초대 폼 포함, 스스로 갱신)를 그대로 심는다.
  //  primary 는 명부가 없고(박스 로그인 = 접근) 초대 = 계정 생성이라 **기존 구성원 창**이 그 일을 안다 —
  //   같은 일을 하는 창을 두 벌 만들지 않고 그 문을 연다.
  const peopleSec = primary
    ? group('', null, item({ name: '구성원과 초대', open: () => mayLeave(box, () => { close(); openMemberModal(w.slug, w.name, { primary: true, face: workspaceFace(w, 'v2-wscard-big') }); }) }))
    : el('section', { class: 'st-gp' }, peopleSection(w.slug));

  // ── 나머지 설정 — [전체 설정](#6702)이 이미 워크스페이스(테넌트)마다 따로 저장된다 ────────
  //  AI 도구 · 스킬 · 사용 기록 같은 설정판을 여기 복제하면 같은 화면이 두 벌이 된다. 이 창은 입구만 잇는다.
  //  #1898 — 섹션을 **찍지 않는다**(종전 '#/system/profile'). 그 섹션은 매니지드에서 숨으므로(admin-shell PERSONAL_HIDDEN)
  //   찍어 두면 어디로 떨어질지 모르는 링크가 된다. 섹션 없는 '#/system' 은 **그 사람에게 보이는 첫 메뉴**로 연다.
  const advSec = group('', null, item({ name: '전체 설정', open: () => mayLeave(box, () => { close(); location.hash = '#/system'; }) }));

  const head = el('header', { class: 'v2wss-h' },
    el('span', { class: 'v2wss-h-face' }, workspaceFace(w, 'v2-wscard-big')),
    el('div', { class: 'v2wss-h-txt' },
      el('h2', { class: 'v2wss-h-title', text: '워크스페이스 설정' }),
      el('div', { class: 'v2wss-h-sub', text: `${w.name} · ${(w.kind_effective || w.kind) === 'personal' ? '개인' : '팀'} 워크스페이스` })),
    el('button', { class: 'v2mem-x', type: 'button', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: leave }, icon('x')));

  const slot = el('div', { class: 'st-dsv' }) as HTMLElement;
  const box = el('div', { class: 'v2wss', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${w.name} 설정` },
    head, el('div', { class: 'v2wss-b st-surface st-x-gen-win' }, profile.node, peopleSec, workspaceTransferSec(close), workspaceLinksSec(w), advSec), slot) as HTMLElement;
  saveBar(box, slot);
  const back = el('div', { class: 'v2wss-back' }, box) as HTMLElement;
  back.addEventListener('mousedown', (e) => { if (e.target === back) leave(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  openBack = back;
  profile.focus();
}

/** 지금 워크스페이스의 행 재료로 모달을 연다 — 레일 팝오버의 「워크스페이스 설정」 줄이 부른다. */
export function openCurrentWsSettings(rows: WsRowLike[]): void {
  openWsSettings(currentWsRow(rows));
}

/** 목록에서 지금 워크스페이스의 행. 매니지드는 서버가 준 is_current, 셀프호스트는 브라우저가 고른 slug 가 답이다(rail wsMenuRows 와 같은 판정). */
export function currentWsRow(rows: readonly WsRowLike[]): WsRowLike {
  const slug = activeWorkspaceSlug();
  const flag = (r: WsRowLike): boolean => !!(r as { active?: boolean }).active || (r as { is_current?: boolean }).is_current === true;
  return rows.find(flag) || rows.find((r) => r.slug === slug)
    || { slug: 'primary', name: workspaceInfo().name || '워크스페이스', kind: 'team', is_primary: true };
}

// ── 연결한 팀 · 승격 승인 ── 종전 rail.openSettingsPanel 에서 이관(#1750) ──────
function openTeams(changed: (links: any[], waiting: any[]) => void): void {
  const body = el('div', {}, loading()) as HTMLElement;
  const add = { url: '', token: '' };
  dialog({ title: '연결한 라이블리 팀', help: '팀을 연결하면 여기서 만든 지식과 프로젝트를 그 팀에 올릴 수 있습니다. 자동 올리기를 켜면 AI가 올리려는 것을 승인 없이 바로 올립니다.', body });

  const load = async (): Promise<void> => {
    const [links, waiting] = await Promise.all([linkedTeams(), pendingPromotions()]);
    changed(links, waiting);
    const decide = (p: any, decision: 'approve' | 'reject') => async (): Promise<void> => {
      const r = await resolvePromotion(p.id, decision), bad = decision === 'approve' && r.state === 'failed';
      toast(decision === 'reject' ? '올리지 않기로 했습니다.' : r.state === 'done' ? '팀에 올렸습니다.' : bad ? '올리지 못했습니다. ' + (r.error || '') : '처리했습니다.', bad);
      await load();
    };
    const connect = async (): Promise<void> => {
      const url = add.url.trim(), token = add.token.trim();
      if (!url || !token) { toast('팀 주소와 접속 토큰을 모두 적어 주세요.', true); return; }
      const r = await linkTeam(url, token);
      add.url = ''; add.token = '';
      toast(`${r.name}에 연결했습니다.`);
      await load();
    };
    const cut = (l: any, name: string) => async (): Promise<void> => {
      if (!await ask({ title: name + ' 연결을 끊을까요?', body: '다시 연결하려면 그 팀의 접속 토큰이 필요합니다.', yes: '연결 끊기', danger: true })) return;
      await unlinkTeam(String(l.scope_key)); toast('연결을 끊었습니다.'); await load();
    };
    paint(body,
      waiting.length ? group('승인 대기', { note: waiting.length + '개' }, waiting.map((p) => row(String(p.title || p.target_ref), { sub: p.kind === 'knowledge' ? '지식' : '프로젝트' },
        button('올리지 않기', decide(p, 'reject')), button('올리기', decide(p, 'approve'))))) : null,
      group('', null, links.length ? links.map((l) => {
        const name = String(l.name || l.scope_key), bad = l.state === 'error';
        return row(el('a', { class: 'st-lk', href: l.base_url, target: '_blank', rel: 'noopener', text: name }), { sub: bad ? l.last_error || '연결을 확인하지 못했습니다' : String(l.base_url || '') },
          bad ? status('연결 오류', 'bad') : null, value('자동 올리기', 'mut'), toggle(!!l.auto_promote, (on) => setAutoPromote(l.base_url, on), { label: name + ' 자동 올리기' }),
          button('연결 끊기', cut(l, name), 'danger', { label: name + ' 연결 끊기' }));
      }) : none('연결한 팀이 없습니다')),
      group('팀 연결', { help: '연결할 팀의 라이블리에서 발급한 내 접속 토큰을 적습니다. memory와 context 권한이 있어야 합니다. 팀에 올릴 때는 이 토큰만 씁니다.', foot: el('div', { class: 'st-cr' }, button('연결', connect)) },
        row('팀 주소', null, input(add.url, (v) => { add.url = v; }, { kind: 'url', placeholder: 'https://' })),
        row('접속 토큰', null, input(add.token, (v) => { add.token = v; }, { kind: 'password', placeholder: 'lvk_' }))));
  };
  void load();
}
