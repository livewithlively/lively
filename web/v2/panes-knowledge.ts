// v2/panes-knowledge.ts — 곁칸 «지식»: 이 프로젝트에 연결된 문서 목록(지식 탭) + **문서마다 탭 하나**(지식 문서 탭)
//
//  원준(2026-10-05): «곁칸에 있는 지식은 지식 골라서 누르면 이게 우리 앱 위에서 오른쪽에서 칸 튀어나오듯이 나오는데
//   이렇게 하지말고 그냥 곁칸에서 마크다운 이쁘게 보이도록 하는 방식이면 좋을 것 같음.» — 그래서 곁칸 안에서 읽는다.
//  원준(2026-12-11, #5577): «지식은 또 탭구조 웃기는게 맨 처음 화면이 있는데 그게 또 지식 탭인데 지식을 하나 열어도 그 지식이 탭이
//   추가가 안되고 그냥 맨 처음 그 지식 목록이있는게 지식 탭으로 옮겨짐.» — 종전엔 목록과 읽기가 **한 탭의 두 화면**이라 문서를 열면
//   목록 탭이 문서로 바뀌었다. 이제 자료 → 뷰어와 같은 꼴이다:
//   · [지식] 탭(knowledgePart)은 늘 목록이다. 줄을 누르면 셸에 «이 문서를 탭으로» 를 부탁한다(KDOC_EVT → panes.ts openKnowledgeAt).
//   · [지식 문서] 탭(knDocPart)은 문서 하나 — 제목 · 메타 · 요약 · 본문(위키와 같은 렌더러 · 같은 모양을 사이드바 폭으로).
//     본문 속 지식 링크(#/k/… · [[이름]])는 그 탭 안에서 이어 읽고(브라우저 탭의 링크처럼) [‹ 뒤로] 로 한 칸씩 돌아간다.
//     탭이 지금 펴 둔 문서는 셸이 기억한다(panes-kit rememberKdoc — 같은 문서를 또 열면 그 탭으로 · 새로고침해도 그 문서).
//   · 정독 · 고치기는 [위키에서 열기] — 그때만 화면을 떠난다.
import { findMatcher } from '../lib/find.js';
import { api, el, relTime, renderMarkdown, replaceKids, toast } from '../core.js';
import { dropTitleH1, knHref, knNameOfHref, plainMd, wikiLinksToMd } from '../lib/kn-links.js';
import { KDOC_EVT, kdocOf, knTitle, pnIcon, pnNote, rememberKdoc } from './panes-kit.js';
import { bindCtx, requestOpenRoute } from './ctx-registry.js';
import { copyText } from './ctx-menu.js';
import type { Part, PartCtx } from './panes-parts.js';

/** 목록의 한 줄 — rel(필요 · 산출)은 이 프로젝트와의 관계라, 본문 링크로 따라간 문서엔 없다. */
type KnRow = { name: string; title: string; rel?: string | null; type?: string | null };
/** 읽기 화면에 연 문서 하나 — top 은 그 문서를 떠날 때의 스크롤(뒤로 오면 그 자리). */
type Read = { row: KnRow; top: number };
/** GET /api/ui/knowledge/:name 의 knowledge — 읽기 화면이 쓰는 칸만. */
type KnDoc = {
  name: string; title?: string | null; type?: string | null; summary?: string | null; body_md?: string | null;
  updated_at?: string | null; categories?: Array<{ name?: string | null; key?: string | null }> | null;
};
/** 열어 둔 문서를 다시 받아 보는 간격 — 세션이 쓰고 고치는 글이라 곁에 띄워 둔 동안 낡지 않게(틱은 8초, 받기는 이 간격으로 거른다). */
const RECHECK_MS = 30_000;

/** 목록이 셸에 «이 문서를 탭으로» 를 부탁한다 — 곁칸 한 벌(ctx.paneRoot) 안에서만(다른 세션 탭의 곁칸이 받지 않게). */
function askDocTab(ctx: PartCtx, k: KnRow): void {
  ctx.paneRoot().dispatchEvent(new CustomEvent(KDOC_EVT, { detail: { name: k.name, title: k.title || '' } }));
}

/** [지식] 탭 — 이 프로젝트에 연결된 문서 목록. 늘 목록이다(문서는 [지식 문서] 탭이 편다). */
export function knowledgePart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-kn' });
  const note = pnNote('lively_pn_kn_note',
    '지식은 세션들이 일하면서 계속 쓰고 고치는 글이고, 이 워크스페이스의 모든 세션이 함께 봅니다. 문서를 누르면 탭으로 열립니다.');
  const list = el('div', { class: 'pn-knlist' }) as HTMLElement;
  const search = el('input', { class: 'pn-ffind', type: 'search', placeholder: '연결된 지식 찾기', 'aria-label': '연결된 지식 찾기' }) as HTMLInputElement;
  const tools = el('div', { class: 'pn-ftools' }, search);
  root.append(note, tools, list);
  let composing = false;
  search.addEventListener('compositionstart', () => { composing = true; });
  search.addEventListener('compositionend', () => { composing = false; paint(); });
  search.addEventListener('input', () => { if (!composing) paint(); });
  search.addEventListener('keydown', (e: KeyboardEvent) => {
    if (composing || e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); search.value = ''; paint(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector<HTMLButtonElement>('button')?.focus(); }
  });
  let sig: string | null = null;                 // null — 첫 그림은 빈 목록이어도 그린다(빈 서명 '' 와 겹치면 안내가 안 섰다)

  function paint(): void {
    const kn = (ctx.detail()?.project || {}).knowledge || {};
    const pick = (arr: any[], rel: string): KnRow[] => (arr || []).map((k: any) => ({
      name: String(k.name), title: String(k.title || ''), rel, type: k.type ?? null,
    }));
    const all: KnRow[] = [...pick(kn.required, '필요'), ...pick(kn.produced, '산출')];
    const q = search.value.trim();
    const s2 = JSON.stringify([q, all]);
    if (s2 === sig) return;
    sig = s2;
    if (!all.length) {
      replaceKids(list, el('div', { class: 'pn-empty' },
        pnIcon('doc', 'pn-i big'),
        el('b', { text: '연결된 지식이 아직 없습니다.' }),
        el('p', { class: 'pn-fine', text: '세션이 만든 결론을 지식으로 남기면 여기에 보입니다.' })));
      return;
    }
    const match = findMatcher(q);
    const matches = q ? all.filter((k) => match(k.title, k.name)) : all;
    if (!matches.length) {
      replaceKids(list, el('div', { class: 'pn-empty', role: 'status' }, pnIcon('search', 'pn-i big'),
        el('b', { text: '찾는 지식이 없습니다.' }), el('p', { class: 'pn-fine', text: '제목이나 이름 일부로 다시 찾아보세요. 초성으로도 찾을 수 있습니다.' })));
      return;
    }
    replaceKids(list, matches.map((k) => {
      // 제목은 **한 줄**만 — 전문은 title 속성과 문서 탭이 갖는다(knTitle 머리말 참조).
      const row = el('button', {
        class: 'pn-knrow', type: 'button', 'data-kn': k.name, title: (k.title || k.name) + '\n눌러서 문서 탭으로 엽니다',
        onclick: () => askDocTab(ctx, k),
      }, pnIcon('doc', 'pn-i sm'),
        el('span', { class: 'n ell1', text: knTitle(k.title, k.name) }),
        el('span', { class: 'pn-knrel' + (k.rel === '산출' ? ' prod' : ''), text: k.rel || '' }));
      // #3784 우클릭 — 탭으로 열기 · 위키에서 열기 · 새 탭 · 제목/이름/링크 복사
      const href = knHref(k.name);
      bindCtx(row, () => ({
        title: knTitle(k.title, k.name), sub: `${k.rel} 지식` + (k.type ? ' · ' + k.type : ''),
        rows: [
          { label: '탭으로 열기', icon: 'eye', hint: '이 사이드바에서', run: () => askDocTab(ctx, k) },
          { label: '위키에서 열기', icon: 'wiki', run: () => requestOpenRoute(href) },
          { label: '새 탭에서 열기', icon: 'columns', run: () => requestOpenRoute(href, true) },
          { sep: true, label: '' },
          { label: '제목 복사', icon: 'copy', run: () => void copyText(k.title || k.name).then((ok) => { if (ok) toast('복사했습니다'); }) },
          { label: '지식 이름 복사', icon: 'copy', hint: k.name.length > 18 ? k.name.slice(0, 18) + '…' : k.name, run: () => void copyText(k.name).then((ok) => { if (ok) toast('복사했습니다'); }) },
          { label: '링크 복사', icon: 'link', run: () => void copyText(new URL(href, location.href).toString()).then((ok) => { if (ok) toast('링크를 복사했습니다'); }) },
        ],
      }));
      return row;
    }));
  }

  paint();
  return {
    root,
    tick: () => paint(),
    //  켜진 탭을 또 눌렀다 — 목록 맨 위로(iOS 탭 막대 · 자료 칸의 «처음으로»).
    reselect: () => { list.scrollTop = 0; },
  };
}

/** [지식 문서] 탭 — 문서 하나. 무엇을 펼지는 셸이 이 탭의 열쇠로 적어 둔 것(kdocOf)을 읽는다. */
export function knDocPart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-kn pn-kdoc reading' });
  const reader = el('div', { class: 'pn-knr', role: 'region', 'aria-label': '지식 읽기' });
  root.append(reader);
  /** 이 프로젝트와 어떻게 이어진 지식인가(필요 · 산출) — 목록 줄이 아니라 셸이 연 탭이라 프로젝트 상세에서 찾는다. 없으면 ''(남의 지식). */
  const relOf = (name: string): string => {
    const kn = (ctx.detail()?.project || {}).knowledge || {};
    const has = (arr: any[]): boolean => (arr || []).some((k: any) => String(k && k.name) === name);
    return has(kn.required) ? '필요' : has(kn.produced) ? '산출' : '';
  };
  //  이 탭에서 읽은 차례(맨 끝이 지금 보는 문서). 첫 칸은 셸이 연 문서 — 본문 링크를 따라가면 쌓이고 [‹ 뒤로] 로 하나씩 돌아간다.
  const first = kdocOf(ctx.id, ctx.slot);
  const trail: Read[] = first ? [{ row: { name: first.n, title: first.t || '', rel: relOf(first.n) }, top: 0 }] : [];
  //  문서를 그릴 때마다 하나씩. 늦게 온 응답은 이미 떼어진 노드에 쓰니 화면을 덮지는 못한다 — seq 는 버려진 문서를
  //   굳이 그리지(마크다운 · 그림 · 모음 조회) 않게 거른다.
  let seq = 0;
  const docs = new Map<string, KnDoc>();         // 이 탭에서 받아 둔 문서(뒤로 올 때 다시 안 받는다)
  let curScroll: HTMLElement | null = null;
  let checkedAt = 0;                             // 지금 문서를 마지막으로 받은 때(RECHECK_MS)

  /** 지금 문서를 셸에 알린다 — 탭 이름 · «같은 문서는 그 탭으로» · 새로고침 뒤 다시 펼 문서. */
  function note(name: string, title: string): void {
    rememberKdoc(ctx.id, ctx.slot, name, title);
    ctx.setTabTitle?.(title || null);
  }
  /** 본문 속 링크로 다른 문서를 연다 — 지금 문서의 자리를 적어 두고 한 칸 쌓는다. 같은 문서면 맨 위로만. */
  function follow(name: string): void {
    const cur = trail[trail.length - 1];
    if (cur && cur.row.name === name) { if (curScroll) curScroll.scrollTop = 0; return; }
    if (cur && curScroll) cur.top = curScroll.scrollTop;
    trail.push({ row: { name, title: '', rel: relOf(name) }, top: 0 });
    void show({ focusBack: true });
  }
  /** 한 칸 뒤로 — 첫 문서면 아무 일도 없다(탭을 닫는 것은 사람이 한다). 돌아갔으면 true. */
  function back(): boolean {
    if (trail.length < 2) return false;
    trail.pop();
    void show({ focusBack: true });
    return true;
  }
  async function fetchDoc(name: string): Promise<KnDoc | null> {
    const d: any = await api('/api/ui/knowledge/' + encodeURIComponent(name)).catch(() => null);
    const kd = (d && (d.knowledge || d)) || null;
    return kd && kd.name ? (kd as KnDoc) : null;
  }

  /** 지금 문서(trail 맨 끝)를 그린다.
   *  focusBack — 링크 · 뒤로로 넘어왔다: 누른 것이 사라졌으니 새 머리줄로 초점. keepFocus — 열어 둔 문서를 새로 받아 다시 그린다: 초점은 건드리지 않는다. */
  async function show(o: { focusBack?: boolean; keepFocus?: boolean } = {}): Promise<void> {
    const cur = trail[trail.length - 1];
    if (!cur) {
      replaceKids(reader, el('div', { class: 'pn-empty' }, pnIcon('doc', 'pn-i big'), el('b', { text: '이 탭의 문서를 찾을 수 없습니다.' }),
        el('p', { class: 'pn-fine', text: '[지식] 탭의 목록에서 문서를 눌러 다시 여세요.' })));
      return;
    }
    const k = cur.row;
    const my = ++seq;
    const depth = trail.length;
    const backBtn = depth > 1 ? el('button', {
      class: 'pn-knr-back', type: 'button', onclick: () => back(), title: '앞 문서로 돌아갑니다',
    }, pnIcon('chevL', 'pn-i sm'), el('span', { text: '뒤로' })) as HTMLElement : null;
    const wiki = el('a', { class: 'pn-knr-open', href: knHref(k.name), title: '위키에서 열기. 전체를 읽거나 고칠 때 씁니다' },
      pnIcon('wiki', 'pn-i sm'), el('span', { text: '위키에서 열기' })) as HTMLElement;
    //  본문 링크로 따라온 문서는 줄의 제목이 없다 — 받기 전까지 머리를 비워 둔다(슬러그를 제목처럼 세우지 않는다).
    const titleEl = el('h2', { class: 'pn-knr-t', text: k.title ? knTitle(k.title, k.name) : '' });
    const head = el('header', { class: 'pn-knr-head' }, titleEl);
    const body = el('div', { class: 'pn-knr-body' }, el('p', { class: 'pn-fine pn-knr-wait', role: 'status', text: '불러오는 중…' }));
    const scroll = el('div', { class: 'pn-knr-scroll' }, head, body);
    replaceKids(reader, el('div', { class: 'pn-knr-bar' }, backBtn || el('span'), wiki), scroll);
    curScroll = scroll;
    if (k.title) note(k.name, knTitle(k.title, k.name));
    if (!o.keepFocus && o.focusBack && reader.isConnected) (backBtn || wiki).focus({ preventScroll: true });

    let kd = docs.get(k.name) || null;
    if (!kd) {
      kd = await fetchDoc(k.name);
      if (my !== seq) return;                    // 그 사이 다른 문서를 열었다 — 이 응답은 그리지 않는다
      if (kd) { docs.set(k.name, kd); checkedAt = Date.now(); }
    }
    if (!kd) {
      replaceKids(body, el('div', { class: 'pn-knr-err', role: 'status' },
        el('p', { text: '내용을 불러오지 못했습니다.' }),
        el('a', { class: 'btn btn-sm', href: knHref(k.name) }, el('span', { text: '위키에서 열기' }))));
      if (!k.title) note(k.name, '');
      return;
    }
    const full = String(kd.title || '').trim();
    const short = knTitle(full || k.title, k.name);
    titleEl.textContent = short;
    note(k.name, short);
    const fullText = plainMd(full);
    //  원 제목은 세 줄까지만(긴 설명이 본문을 밀어내지 않게) — 누르거나 Enter · Space 로 펼친다. 전문은 title 에도.
    const fullEl = full && fullText !== short ? el('p', {
      class: 'pn-knr-full', role: 'button', tabindex: '0', 'aria-expanded': 'false', title: full, text: fullText,
    }) as HTMLElement : null;
    if (fullEl) {
      const toggle = (): void => { fullEl.setAttribute('aria-expanded', String(fullEl.classList.toggle('open'))); };
      fullEl.addEventListener('click', toggle);
      fullEl.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }
    replaceKids(head, titleEl, fullEl,
      el('div', { class: 'pn-knr-meta' },
        k.rel ? el('span', { class: 'pn-knrel' + (k.rel === '산출' ? ' prod' : ''), text: k.rel }) : null,
        kd.type ? el('span', { class: 'pn-knr-tag', text: String(kd.type) }) : null,
        (kd.categories || []).slice(0, 2).map((c) => el('span', { class: 'pn-knr-tag', text: String(c.name || c.key || '') })),
        kd.updated_at ? el('span', { class: 'pn-fine', text: relTime(String(kd.updated_at)) + ' 갱신' }) : null));
    //  본문 첫 줄의 H1 이 제목을 되풀이하면 턴다(머리에 이미 있다) — 다른 말이면 둔다(lib/kn-links dropTitleH1).
    const md = wikiLinksToMd(dropTitleH1(String(kd.body_md || ''), [full, short]));
    const mdEl = md.trim() ? el('div', { class: 'pn-knr-md md-rendered' }, renderMarkdown(md)) as HTMLElement : null;
    //  바깥 주소(http · https)는 새 탭으로 — 세션 옆에서 읽다가 누르면 세션 화면째 떠나 버린다.
    mdEl?.querySelectorAll<HTMLAnchorElement>('a[href^="http://"], a[href^="https://"]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; });
    replaceKids(body,
      kd.summary ? el('p', { class: 'pn-knr-sum', text: String(kd.summary) }) : null,
      mdEl || el('p', { class: 'pn-fine', text: '본문이 비어 있습니다.' }),
      el('footer', { class: 'pn-knr-foot' },
        el('span', { class: 'pn-knr-name', title: '지식 이름', text: k.name }),
        el('button', { class: 'btn-text', type: 'button', title: '이 문서의 링크를 복사합니다',
          onclick: () => void copyText(new URL(knHref(k.name), location.href).toString()).then((ok) => { if (ok) toast('링크를 복사했습니다'); }) },
        pnIcon('link', 'pn-i sm'), el('span', { text: '링크 복사' }))));
    scroll.scrollTop = cur.top || 0;
  }
  /** 열어 둔 문서를 다시 받아 본다(RECHECK_MS 마다) — 바뀌었으면 보던 자리를 지키며 다시 그린다. */
  async function recheck(): Promise<void> {
    const cur = trail[trail.length - 1];
    if (!cur || Date.now() - checkedAt < RECHECK_MS) return;
    checkedAt = Date.now();
    const my = seq;
    const kd = await fetchDoc(cur.row.name);
    if (my !== seq || !kd || trail[trail.length - 1] !== cur) return;      // 그 사이 다른 문서로 갔다
    const old = docs.get(cur.row.name);
    if (old && old.updated_at === kd.updated_at && old.body_md === kd.body_md && old.title === kd.title) return;
    docs.set(cur.row.name, kd);
    if (curScroll) cur.top = curScroll.scrollTop;
    void show({ keepFocus: true });
  }

  //  본문 속 지식 링크 — 주소를 바꾸지 않고 이 탭에서 이어 읽는다(새 탭 · 보조키는 브라우저에 맡긴다). 본문(.pn-knr-md) 안의 것만 —
  //   머리줄 · 실패 안내의 [위키에서 열기] 는 일부러 화면을 떠나는 단추다.
  reader.addEventListener('click', (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || !a.closest('.pn-knr-md') || !reader.contains(a)) return;
    const name = knNameOfHref(a.getAttribute('href'));
    if (!name) return;
    e.preventDefault();
    follow(name);
  });
  //  마우스 옆 단추(뒤로) — 따라온 문서면 브라우저 뒤로가기 대신 한 칸 뒤로(자료 칸과 같은 손).
  root.addEventListener('mousedown', (e: MouseEvent) => { if (e.button === 3 && trail.length > 1) e.preventDefault(); });
  root.addEventListener('mouseup', (e: MouseEvent) => { if (e.button === 3 && trail.length > 1) { e.preventDefault(); back(); } });

  void show();
  //  #6256 다른 기기에서 이 탭에 다른 문서를 폈다(사람이 이 창에 돌아왔다) — 그 문서로 처음부터. 같은 문서면 그대로(읽던 자리 · 따라간 길).
  const offContent = ctx.onContent?.(() => {
    const m = kdocOf(ctx.id, ctx.slot);
    const cur = trail[trail.length - 1];
    if (!m || (cur && cur.row.name === m.n)) return;
    trail.length = 0;
    trail.push({ row: { name: m.n, title: m.t || '', rel: relOf(m.n) }, top: 0 });
    void show({ keepFocus: true });
  }) ?? null;
  return {
    root,
    tick: () => { void recheck(); },
    //  켜진 탭을 또 눌렀다 — 맨 위로(문서 처음부터).
    reselect: () => { if (curScroll) curScroll.scrollTop = 0; },
    destroy: () => { seq++; offContent?.(); },
  };
}
