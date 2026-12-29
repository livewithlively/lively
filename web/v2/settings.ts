// v2/settings.ts: 새 셸의 [전체 설정]. 화면 전체를 덮는 창 하나에 왼쪽 목록 열셋, 오른쪽에 고른 화면(#6702, 원준 2026-12-23).
//
//  왜 창인가: 설정은 들렀다 나오는 자리다. 탭으로 만들면 하던 화면 옆에 설정 탭이 쌓이고, 닫아도 하던 자리로 돌아오지 않는다.
//   그래서 하던 화면 위에 얹고, 닫으면 그 화면이 그대로 보인다. 주소(#/system/<키>)로 와도 탭을 만들지 않는다(v2/main.ts onHash).
//  무엇을 새로 만들지 않았나: 안쪽 화면은 전부 관리 화면이 쓰던 패널 그대로다(admin-rerender rerenderPanel). 저장 경로 · 권한 판정
//   (admin-shell sectionHidden)도 그쪽 것을 부른다. 여기 있는 것은 자리와 이름, 그리고 찾기뿐이다. 클래식 화면은 종전 관리 화면을 쓴다.
//  정보구조와 옛 주소 풀이는 lib/settings-map.ts(순수)에 있다.
import { el, errorNote, hasScope, state, sv, toast } from '../core.js';
import { openMemberModal } from '../admin-members.js';
import { skeleton } from '../ui-primitives.js';
import { SECTION_EXIT, SECTION_REMAP, V2_MOVED, sectionHidden } from '../admin-shell.js';
import { loadAdmin, rerenderPanel } from '../admin-rerender.js';
import { mayLeave, pageHead, saveBar, tabs } from '../settings-ui.js';
import {
  SETTINGS_GROUPS, resolveSettings, searchSettings, visibleSettings,
  type SettingsHit, type SettingsMenu, type SettingsMenuKey, type SettingsPart, type SettingsTarget,
} from '../lib/settings-map.js';
import { SETTINGS_ICONS } from './settings-icons.js';
import { autoPane } from './me-auto.js';
import { openMeModal } from './me-modal.js';
import { selfUpdateField } from './self-update-field.js';
import { inviteSection } from './ws-people.js';
import { currentWsRow, workspaceLinksSec, workspaceProfileSec, workspaceTransferSec, type WsRowLike } from './ws-settings.js';
import { listWorkspaces } from './switcher.js';

const EXITS: Record<string, string> = { ...V2_MOVED, ...SECTION_EXIT };
/** 옛 키나 새 키가 지금 어디인가(관리 화면의 이관 표를 함께 본다). */
export const settingsTarget = (sub: string): SettingsTarget => resolveSettings(sub, EXITS, SECTION_REMAP);

const ic = (paths: readonly string[], cls = 'v2fs-ic'): SVGElement =>
  sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, ...paths.map((d) => sv('path', { d })));
const BACK = ['M15 5l-7 7 7 7'];
const FIND = ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M16.2 16.2 20.5 20.5'];
const CLOSE = ['M6 6l12 12', 'M18 6 6 18'];
const GO = ['M9 5l7 7-7 7'];
/** 휴대폰에서는 목록과 화면이 한 번에 하나씩 선다(91-controls.css 의 .at-list). 내 설정(me-modal.ts)과 같은 방식이다. */
const narrow = (): boolean => window.matchMedia('(max-width: 640px)').matches;

/** 구성원이 늘었다(admin-shell memberAddSection). 열려 있는 명부를 다시 그린다. */
const MEMBERS_CHANGED = 'lively:members-changed';
/** 이 창보다 뒤에 붙어 위에 떠 있는 창. 있으면 Esc 는 그쪽 것이다. */
const ABOVE = '.st-back, .st-pop, .ov-back, .v2me-back, .v2mem-back, .v2wss-back, .v2-omni, .pn-ctx, [aria-modal="true"]';

interface Open { root: HTMLElement; go: (menu: SettingsMenuKey | null, part?: string, add?: boolean) => void; close: () => void }
let open: Open | null = null;

/** 떠 있으면 닫는다. 다른 주소로 옮길 때 라우터가 부른다. */
export function closeSettings(): void { open?.close(); }

/** [전체 설정]을 연다. sub 는 #/system/<키> 의 키(없으면 첫 메뉴). 이미 떠 있으면 그 자리에서 메뉴만 바꾼다. */
export function openSettings(sub = ''): void {
  const t = settingsTarget(sub);
  if (t.kind === 'me') { openMeModal({ tab: t.tab }); return; }
  if (t.kind === 'route') { closeSettings(); location.hash = t.href; return; }
  if (open) { open.go(t.menu, t.part, t.add); return; }
  open = mount(t.menu, t.part, t.add);
}

function mount(first: SettingsMenuKey | null, firstPart?: string, firstAdd?: boolean): Open {
  const opener = document.activeElement as HTMLElement | null;
  const shell = document.getElementById('v2-root');
  //  main 태그로 만들지 않는다: 관리 화면용 «main» 폭 규칙(02-shell.css 의 1200px · 라우트별 여백)이 여기까지 먹는다.
  const main = el('div', { class: 'v2fs-main', role: 'region', 'aria-label': '설정 내용', tabindex: '-1' }, el('div', { class: 'v2fs-in' }, skeleton('설정을 불러오는 중'))) as HTMLElement;
  const nav = el('nav', { class: 'v2fs-nav', 'aria-label': '설정 목록' }) as HTMLElement;
  const top = el('div', { class: 'v2fs-top' }) as HTMLElement;
  const hits = el('div', { class: 'v2fs-in v2fs-hits', hidden: true }) as HTMLElement;
  const root = el('div', { class: 'v2fs' + (first ? '' : ' at-list'), role: 'dialog', 'aria-modal': 'true', 'aria-label': '전체 설정' },
    el('aside', { class: 'v2fs-side' }, top, nav),
    main,
    el('button', { class: 'v2fs-x', type: 'button', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: () => leave() }, ic(CLOSE))) as HTMLElement;

  let data: any = null;
  let menus: SettingsMenu[] = [];
  let cur: SettingsMenuKey | null = null;
  let wanted: { menu: SettingsMenuKey | null; part?: string; add?: boolean } | null = { menu: first, part: firstPart, add: firstAdd };
  let membersHost: HTMLElement | null = null;
  let wsRow: Promise<WsRowLike> | null = null;
  const btns = new Map<SettingsMenuKey, HTMLElement>();

  // ── 닫기 ──
  /** 사람이 닫는다. 저장하지 않은 것이 있으면 한 번 묻는다. */
  const leave = (): void => mayLeave(main, close);
  /** 머리줄의 뒤로. 휴대폰에서 화면을 보고 있으면 목록으로, 목록이나 넓은 화면에서는 닫는다. */
  const back = (): void => {
    if (!narrow() || root.classList.contains('at-list')) { leave(); return; }
    mayLeave(main, () => { root.classList.add('at-list'); root.scrollTop = 0; if (cur) btns.get(cur)?.focus({ preventScroll: true }); });
  };
  const close = (): void => {
    if (!open || open.root !== root) return;
    open = null;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener(MEMBERS_CHANGED, onMembers);
    shell?.removeAttribute('inert');
    root.remove();
    if (opener && document.contains(opener)) opener.focus();
  };
  const covered = (): boolean => { for (let n = root.nextElementSibling; n; n = n.nextElementSibling) if (n.matches(ABOVE)) return true; return false; };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.isComposing || covered()) return;
    e.stopPropagation();
    if (finding) { find(false); return; }
    //  적던 칸에서 누른 Esc 는 그 칸에서 나오는 것까지다. 한 번에 창까지 닫으면 적던 글을 잃는다.
    const a = document.activeElement as HTMLElement | null;
    if (a && root.contains(a) && a.matches('input:not([type="checkbox"],[type="radio"]), textarea, select, [contenteditable="true"]')) { a.blur(); return; }
    leave();
  };
  const onMembers = (): void => { if (cur === 'members' && membersHost?.isConnected) rerenderPanel(membersHost, 'members-list', state.admin.data); };

  // ── 찾기 ── 돋보기를 누르면 머리줄이 입력칸으로 바뀌고, 결과는 오른쪽에 선다. 보던 화면은 감추기만 한다(적던 것이 남게).
  let finding = false;
  const drawTop = (): void => {
    if (!finding) {
      top.replaceChildren(
        el('button', { class: 'v2fs-back', type: 'button', title: '닫기 (Esc)', onclick: () => back() }, ic(BACK), el('span', { text: '전체 설정' })),
        el('button', { class: 'v2fs-fb', type: 'button', 'aria-label': '설정 찾기', title: '설정 찾기', onclick: () => find(true) }, ic(FIND)));
      return;
    }
    const input = el('input', { type: 'text', placeholder: '설정 찾기', 'aria-label': '설정 찾기', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    input.addEventListener('input', () => drawHits(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();   // 고르면 초점이 돋보기 단추로 가는데, 막지 않으면 같은 Enter 가 그 단추까지 눌러 찾기가 도로 열린다
      (hits.querySelector('.v2fs-hit') as HTMLElement | null)?.click();
    });
    top.replaceChildren(el('div', { class: 'v2fs-find' }, ic(FIND), input,
      el('button', { class: 'v2fs-fx', type: 'button', 'aria-label': '찾기 닫기', title: '찾기 닫기 (Esc)', onclick: () => find(false) }, ic(CLOSE))));
    input.focus();
  };
  const find = (on: boolean): void => {
    finding = on; drawTop();
    if (!on) { drawHits(''); (top.querySelector('.v2fs-fb') as HTMLElement | null)?.focus(); }
  };
  const drawHits = (q: string): void => {
    const on = !!q.trim();
    hits.hidden = !on; root.classList.toggle('has-hits', on);
    main.querySelectorAll<HTMLElement>(':scope > .v2fs-in:not(.v2fs-hits)').forEach((n) => { n.hidden = on; });
    if (!on) { hits.replaceChildren(); return; }
    const found = searchSettings(q, menus, {
      managed: !!(state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url,
      can: (gate) => !!data && !sectionHidden(gate, data),
    });
    const row = (h: SettingsHit): HTMLElement => el('button', { class: 'v2fs-hit', type: 'button', onclick: () => pick(h.target) },
      el('b', { text: h.label }), el('span', { text: h.where })) as HTMLElement;
    hits.replaceChildren(pageHead('찾은 설정 ' + found.length + '개'),
      found.length ? el('div', { class: 'v2fs-hitlist' }, ...found.map(row)) : el('p', { class: 'admin-hint', text: '맞는 설정이 없습니다. 다른 낱말로 찾아 보세요.' }));
    main.scrollTop = 0;
  };
  const pick = (t: SettingsTarget): void => {
    if (t.kind === 'me') { openMeModal({ tab: t.tab }); return; }
    mayLeave(main, () => {
      find(false);
      if (t.kind === 'route') { close(); location.hash = t.href; return; }
      go(t.menu, t.part);
    });
  };

  // ── 화면 ──
  const current = (): Promise<WsRowLike> => (wsRow ??= listWorkspaces().then((rows) => currentWsRow(rows as unknown as WsRowLike[])));
  //  패널이 아니라 여기서 직접 놓는 칸. 부품은 각자의 주인(ws-settings · ws-people · me-auto)이 갖고 있다.
  const own: Record<string, (host: HTMLElement) => void> = {
    '@name': (h) => { h.replaceChildren(skeleton('워크스페이스를 불러오는 중')); void current().then((w) => h.replaceChildren(workspaceProfileSec(w).node)); },
    '@update': (h) => { h.replaceChildren(selfUpdateField()); },
    '@transfer': (h) => { const s = workspaceTransferSec(); if (s) h.replaceChildren(s); else h.remove(); },
    '@links': (h) => { void current().then((w) => { const s = workspaceLinksSec(w); if (s) h.replaceChildren(s); else h.remove(); }); },
    '@inject': (h) => {
      const p = autoPane({ close, pane: (title, hint, ...kids) => el('div', { class: 'v2me-pane' }, pageHead(title, hint ? { help: hint } : null), ...kids) as HTMLElement });
      h.replaceChildren(p.node); p.init();
    },
    //  셀프호스트의 기본 워크스페이스는 계정을 만드는 것이 곧 초대라 명부의 [구성원 추가]가 그 일을 한다.
    '@invite': (h) => { void current().then((w) => { if (w.is_primary || w.slug === 'primary') h.remove(); else void inviteSection(h, w.slug); }); },
  };
  const draw = (host: HTMLElement, p: SettingsPart): void => {
    if (p.key === 'members-list') membersHost = host;
    if (own[p.key]) own[p.key](host); else rerenderPanel(host, p.key, state.admin.data);
  };
  const addMember = (): void => openMemberModal(null, state.admin.data, membersHost);

  const go = (menu: SettingsMenuKey | null, part?: string, add?: boolean): void => {
    if (!data) { wanted = { menu, part, add }; return; }
    const m = menus.find((x) => x.key === menu) || menus.find((x) => x.key === cur) || menus.find((x) => x.key === 'general') || menus[0];
    //  권한이 없어 안 보이는 메뉴를 주소로 불렀다. 엉뚱한 화면을 말없이 띄우지 않는다.
    if (menu && m.key !== menu) toast('지금 권한으로 열 수 없는 설정입니다.', true);
    root.classList.toggle('at-list', !menu); root.scrollTop = 0;
    if (!(add && cur === m.key)) paint(m, part);
    if (add && menu === m.key && !sectionHidden('member-add', data)) addMember();
  };
  const paint = (m: SettingsMenu, part?: string): void => {
    cur = m.key; membersHost = null;
    btns.forEach((b, k) => { b.classList.toggle('on', k === m.key); b.setAttribute('aria-current', k === m.key ? 'page' : 'false'); });
    const body = el('div', { class: 'v2fs-in st-surface admin-body' + (m.key === 'audit' ? ' v2fs-wide' : '') }) as HTMLElement;
    if (m.key !== 'inject') body.append(pageHead(m.label, { help: m.hint || null, note: m.group === 'space' && !data.canEdit ? '관리자만 바꿀 수 있음' : '' }));
    if (m.layout === 'stack') {
      for (const p of m.parts) { const h = el('section', { class: 'v2fs-part', 'data-part': p.key }) as HTMLElement; body.append(h); }
    } else {
      const id = 'settings.' + m.key;
      state.admin.tab = state.admin.tab || {};
      if (part) state.admin.tab[id] = part;
      const cur = state.admin.tab[id];
      const list = tabs(m.parts.map((p) => ({ key: p.key, label: p.label, render: (h: HTMLElement) => draw(h, p) })), cur, (k) => { state.admin.tab[id] = k; });
      body.append(list);
    }
    saveBar(body, body);
    main.replaceChildren(body, hits);
    main.scrollTop = 0;
    if (m.layout === 'stack') {
      const at = (key: string): HTMLElement | null => body.querySelector<HTMLElement>('[data-part="' + key + '"]');
      for (const p of m.parts) { const h = at(p.key); if (h) draw(h, p); }
      //  찾기나 옛 주소로 한 칸을 지목했으면 그 칸을 보여 준다. 위쪽 칸이 늦게 차며 밀어낼 수 있어 잠깐 뒤 한 번 더 맞춘다.
      if (part && part !== m.parts[0].key) { const show = (): void => { if (cur === m.key) at(part)?.scrollIntoView({ block: 'start' }); }; show(); setTimeout(show, 400); }
    }
  };

  const drawNav = (): void => {
    btns.clear();
    nav.replaceChildren(...SETTINGS_GROUPS.map((g) => {
      const items = menus.filter((m) => m.group === g.key);
      if (!items.length) return null;
      return el('section', { class: 'v2fs-g v2fs-g-' + g.key }, el('h3', { text: g.label, title: g.tip }), ...items.map((m) => {
        const b = el('button', { class: 'v2fs-b', type: 'button', title: m.tip, onclick: () => mayLeave(main, () => { if (finding) find(false); go(m.key); }) }, ic(SETTINGS_ICONS[m.key]), el('span', { text: m.label }), ic(GO, 'v2fs-go')) as HTMLElement;
        btns.set(m.key, b);
        return b;
      }));
    }).filter((x): x is HTMLElement => !!x));
  };

  //  안쪽 화면의 링크가 지금 탭과 같은 주소면 hashchange 가 나지 않아 창이 안 닫힌다. 그때는 여기서 닫는다.
  root.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest?.('a[href^="#/"]') as HTMLAnchorElement | null;
    if (a && !a.target && a.getAttribute('href') === location.hash) close();
  });
  document.addEventListener('keydown', onKey, true);
  window.addEventListener(MEMBERS_CHANGED, onMembers);
  drawTop();
  document.body.append(root);
  shell?.setAttribute('inert', '');   // 뒤 화면으로 Tab 이 새거나, 터미널이 초점을 가져가지 않게
  root.tabIndex = -1; root.focus({ preventScroll: true });   // 창 자체에 초점을 둔다. 단추에 두면 열자마자 그 단추에 테두리가 생겼다.

  void loadAdmin(true).then((d: any) => {
    if (!root.isConnected) return;
    data = d;
    //  패널들이 읽는 권한 칸. 관리 화면(admin-shell renderAdmin)이 그리기 전에 채우는 것과 같다.
    state.admin.canEdit = !!d.canEdit; state.admin.canRuntime = !!d.canRuntime; state.admin.canContext = hasScope('context');
    menus = visibleSettings((p) => (!p.gate || !sectionHidden(p.gate, d)) && (p.cap !== 'edit' || !!d.canEdit) && (p.cap !== 'runtime' || !!d.canRuntime));
    drawNav();
    const w = wanted; wanted = null;
    go(w?.menu ?? null, w?.part, w?.add);
  }).catch((e: any) => { if (root.isConnected) main.replaceChildren(el('div', { class: 'v2fs-in' }, errorNote(e, '설정을 불러오지 못했습니다'))); });

  return { root, go, close };
}
