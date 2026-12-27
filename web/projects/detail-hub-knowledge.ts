// projects/detail-hub-knowledge.ts — 허브 «연결된 지식» 위젯(#4135, 5판 시안 2026-09-25 원준: «지식의 입구는 검색이다. 위젯이 분류를 정하지 않는다»).
//   모든 크기 맨 위에 검색 상자(3×2 는 오른쪽 칸) — 치면 그 자리에서 의미검색(knowledge-screen/search?semantic=1 — #5169 검색 제외도 표시를 달고 찾는다) 결과가 서고 [필요로 연결].
//   1×1  필요·산출 줄 + 추천 하나           1×N  «필요 — 세션이 읽고 시작» 카드 · 추천 · «산출 — 이 프로젝트가 만든 것»
//   2×1 · 3×1  필요 | 산출 두 단(추천은 필요 밑 점선)   2×2+  흐름: 필요 → [프로젝트 · 세션 N · 태스크 N] → 산출
//   3×2+ 흐름 + 오른쪽 검색 칸
//   모달 위: 필요 → 산출 두 단(카드 · 요약 끝까지 · 넘치면 단 안에서 스크롤) / 아래 전폭: 찾기 + 추천(제목이 길어 전폭 줄이라야 한두 줄에 선다)
//  연결/해제는 프로젝트 지식 API(POST /v6/projects/:id/knowledge {name, relation[, unlink]}) — 섹션(detail-knowledge)과 같은 문.
import { api, el, lifecycleDot, relTime, toast } from '../core.js';
import { type CtxRow, type Fill, SEP, absUrl, btn, copyRow, footText, hubCtx, hubIcon, openRouteRow } from './detail-hub-kit.js';
import { searchSnippet } from './detail-hub-model.js';

const knName = (k: any): string => String(k.name || k.knowledge_name || '');
const KN_NEW_TAB = { target: '_blank', rel: 'noopener', title: '새 탭에서 지식 열기' };

export const fillKnowledge: Fill = (ctx, f, body, foot, sub, acts) => {
  const { o, P, pid } = ctx;
  const w = f.w, h = f.h;
  const kn = P.knowledge || {};
  const req: any[] = kn.required || [], prod: any[] = kn.produced || [];
  const linked = new Set([...req, ...prod].map(knName));
  const open = () => ctx.openTool('knowledge');
  sub.textContent = '필요 ' + req.length + ' · 산출 ' + prod.length;

  let seq = 0;   // 검색 경합 가드 — 이 위젯 인스턴스만의 것(다시 그려진 뒤의 옛 검색이 새 결과를 흔들지 않게)
  const link = async (name: string, btn?: HTMLButtonElement | null, relation: 'required' | 'produced' = 'required') => {
    if (btn) btn.disabled = true;
    try { await api(o.base + pid + '/knowledge', { method: 'POST', body: JSON.stringify({ name, relation }) }); toast(relation === 'required' ? '필요 지식으로 연결했습니다' : '산출 지식으로 연결했습니다'); o.reload(); }
    catch (e: any) { toast('연결하지 못했습니다. ' + (e && e.message || e), true); if (btn) btn.disabled = false; }
  };
  const unlink = async (name: string, relation: string) => {
    try { await api(o.base + pid + '/knowledge', { method: 'POST', body: JSON.stringify({ name, relation, unlink: true }) }); toast('연결을 해제했습니다'); o.reload(); }
    catch (e: any) { toast('연결을 해제하지 못했습니다. ' + (e && e.message || e), true); }
  };
  //  우클릭 — 연결된 것(필요·산출)은 «연결 해제», 추천·검색 결과는 «필요로 연결». 열기·살짝 보기·복사는 위키 목록의 메뉴와 같은 말.
  const knRows = (k: any, state: 'required' | 'produced' | 'rec', host: HTMLElement): Array<CtxRow | null> => {
    const name = knName(k); const title = String(k.title || name);
    const href = '#/k/' + encodeURIComponent(name);
    return [
      openRouteRow('새 탭에서 열기', href),
      { label: '살짝 보기', icon: 'eye', hint: '이 화면 위에', run: () => { void import('../wiki-doc.js').then((m: any) => m.openWikiPeek(name, { originEl: host })).catch(() => toast('살짝 보기를 열지 못했습니다', true)); } },
      SEP,
      state === 'rec' ? { label: '필요 지식으로 연결', icon: 'link', run: () => { void link(name, null, 'required'); } } : null,
      state === 'rec' ? { label: '산출 지식으로 연결', icon: 'link', run: () => { void link(name, null, 'produced'); } } : null,
      state !== 'rec' ? { label: '연결 해제', icon: 'x', danger: true, run: () => { void unlink(name, state); } } : null,
      SEP,
      copyRow('제목 복사', title),
      copyRow('지식 이름 복사', name),
      copyRow('링크 복사', absUrl(href), '링크를 복사했습니다', 'link'),
    ];
  };
  const withMenu = <T extends HTMLElement>(node: T, k: any, state: 'required' | 'produced' | 'rec'): T =>
    hubCtx(node, String(k.title || knName(k)), state === 'required' ? '필요 지식' : state === 'produced' ? '산출 지식' : '지식', () => knRows(k, linked.has(knName(k)) && state === 'rec' ? 'required' : state, node));
  // 한 줄 — 제목(새 탭) · 상태 점 · 관계 칩 · 호버 ✕
  const krow = (k: any, rel: 'required' | 'produced'): HTMLElement => {
    const name = knName(k);
    const r = withMenu(el('div', { class: 'pjh-kr' }, hubIcon('doc', 13),
      el('a', { class: 'pjh-kr-t', href: '#/k/' + encodeURIComponent(name), ...KN_NEW_TAB, text: k.title || name }),
      (k.lifecycle && k.lifecycle !== 'active') ? lifecycleDot(k.lifecycle) : null,
      el('span', { class: 'pjh-kn-rel', text: rel === 'required' ? '필요' : '산출' }),
      el('button', { class: 'pjh-kr-x', type: 'button', title: '연결 해제', text: '✕', onclick: (e: Event) => { e.stopPropagation(); unlink(name, rel); } })) as HTMLElement, k, rel);
    return r;
  };
  // 추천 줄 — 점선, [연결]
  const rrow = (m: any): HTMLElement => {
    const name = knName(m);
    const pct = Math.round((Number(m.similarity) || 0) * 100);
    return withMenu(el('div', { class: 'pjh-kr rec' }, hubIcon('doc', 13),
      el('a', { class: 'pjh-kr-t', href: '#/k/' + encodeURIComponent(name), ...KN_NEW_TAB, text: m.title || name }),
      pct > 0 ? el('span', { class: 'pjh-kn-pct', text: pct + '%' }) : null,
      el('button', { class: 'pjh-kn-link', type: 'button', text: '연결', onclick: (e: Event) => { e.stopPropagation(); link(name, e.currentTarget as HTMLButtonElement); } })) as HTMLElement, m, 'rec');
  };
  // 카드(1×N · 흐름) — 제목 + 한 줄 요약(있으면)
  const kcard = (k: any, rel: 'required' | 'produced'): HTMLElement => {
    const name = knName(k);
    const when = k.updated_at || k.created_at;
    return withMenu(el('div', { class: 'pjh-kc' },
      el('div', { class: 'pjh-kc-h' }, el('a', { class: 'pjh-kr-t', href: '#/k/' + encodeURIComponent(name), ...KN_NEW_TAB, text: k.title || name }),
        el('button', { class: 'pjh-kr-x', type: 'button', title: '연결 해제', text: '✕', onclick: (e: Event) => { e.stopPropagation(); unlink(name, rel); } })),
      k.summary ? el('div', { class: 'pjh-kc-s', text: String(k.summary).slice(0, 120) }) : null,
      when ? el('div', { class: 'pjh-kc-d', text: relTime(when) }) : null) as HTMLElement, k, rel);
  };
  const grp = (label: string, n: number, hint?: string): HTMLElement => el('div', { class: 'pjh-grp' }, el('b', { text: label }), el('span', { class: 'pjh-grp-n', text: String(n) }), hint ? el('span', { class: 'pjh-grp-h', text: '· ' + hint }) : null);

  // ── 검색 — 지식의 입구. 치면 본문이 결과로 바뀌고, 지우면 돌아온다. ──
  const results = el('div', { class: 'pjh-kres' });
  let swap: HTMLElement | null = null;   // 검색 결과가 설 때 자리를 내주는 것 — 위젯: 본문 · 옆 칸(3×2): 안내문 · 모달: 추천. 흐름(필요 → 산출)은 남는다.
  const searchBox = (placeholder = '뜻이 비슷한 지식 찾기…'): HTMLElement => {
    const inp = el('input', { type: 'search', class: 'pjh-search-in', placeholder }) as HTMLInputElement;
    let t: any = null;
    inp.addEventListener('input', () => {
      clearTimeout(t);
      const q = inp.value.trim();
      t = setTimeout(async () => {
        const sw = swap || normal;
        if (!q) { results.replaceChildren(); results.hidden = true; sw.hidden = false; return; }
        const my = ++seq;
        results.hidden = false; sw.hidden = true;
        results.replaceChildren(el('div', { class: 'pjh-stat', text: '찾는 중…' }));
        let ms: any[] = [];
        try { ms = await api('/api/ui/knowledge-screen/search?semantic=1&q=' + encodeURIComponent(q) + '&limit=8').then((d: any) => (d && d.entries) || []); } catch (_) { ms = []; }
        if (my !== seq) return;
        results.replaceChildren(el('div', { class: 'pjh-grp' }, el('b', { text: '결과' }), el('span', { class: 'pjh-grp-n', text: String(ms.length) })));
        if (!ms.length) results.append(el('div', { class: 'pjh-stat', text: '찾는 지식이 없습니다. 열어서 직접 작성할 수 있습니다.' }));
        for (const m of ms) {
          const name = knName(m);
          results.append(withMenu(el('div', { class: 'pjh-kr' }, hubIcon('doc', 13),
            el('div', { class: 'pjh-kr-b' }, el('a', { class: 'pjh-kr-t', href: '#/k/' + encodeURIComponent(name), ...KN_NEW_TAB, text: m.title || name }),
              m.searchable === false ? el('div', { class: 'pjh-kr-s', text: '검색 제외' }) : null,
              m.snippet ? el('div', { class: 'pjh-kr-s', text: searchSnippet(m.snippet, f.modal ? 220 : 90) }) : null),
            linked.has(name) ? el('span', { class: 'pjh-kn-rel', text: '연결됨' })
              : el('button', { class: 'pjh-kn-link', type: 'button', text: '필요로 연결', onclick: (e: Event) => { e.stopPropagation(); link(name, e.currentTarget as HTMLButtonElement); } })) as HTMLElement, m, 'rec'));
        }
      }, 280);
    });
    return el('div', { class: 'pjh-search' }, hubIcon('search', 13), inp);
  };
  const normal = el('div', { class: 'pjh-kn-normal' });
  results.hidden = true;

  // ── 크기별 본문 ──
  const recHost = el('div', { class: 'pjh-krec' });
  // 빈 «필요» 의 문장 — 추천이 있으면 그걸 가리키고, 없으면 검색을 가리킨다(추천이 올 때 바꾼다).
  const emptyReq = el('div', { class: 'pjh-stat', text: '아직 없습니다. 찾아서 연결하면 다음 세션이 읽고 시작합니다.' });
  const footTxt = footText('필요 ' + req.length + ' · 산출 ' + prod.length);
  // 추천은 의미검색이라 늦게 온다(실측 20~30초) — 그동안 «찾는 중» 한 줄을 두어 나중에 줄이 생기는 게 갑작스럽지 않게.
  recHost.append(el('div', { class: 'pjh-stat pjh-krec-wait', text: '추천 지식을 찾는 중…' }));
  const paintRecs = (n: number, label = true) => ctx.D.recs().then((rs: any[]) => {
    const all = rs.filter((m) => !linked.has(knName(m)));
    const fresh = all.slice(0, n);
    recHost.replaceChildren();
    if (!fresh.length) return;
    footTxt.textContent = '필요 ' + req.length + ' · 산출 ' + prod.length + ' · 추천 ' + fresh.length;   // 바닥의 수 = 화면에 선 추천 줄 수(시안)
    emptyReq.textContent = '아직 없습니다. 아래 추천을 연결해 보세요.';
    if (label) recHost.append(el('div', { class: 'pjh-grp sub' }, el('b', { text: '추천' }), el('span', { class: 'pjh-grp-n', text: String(fresh.length) }), el('span', { class: 'pjh-grp-h', text: '· 연결하면 다음 세션부터 읽고 시작' })));
    for (const m of fresh) recHost.append(rrow(m));
  });
  const modal = !!f.modal;   // 모달 — 흐름(필요 → 프로젝트 → 산출)은 카드 요약을 끝까지, 옆 칸은 찾기 + 추천 전부
  const sidePane = !modal && w >= 3 && h >= 2;
  //  #5630 — 검색 상자를 늘 세워 두지 않는다. 머리의 돋보기를 누르면 그 자리에 선다(흐름 뷰의 «＋ 필요 지식 찾기» 와 같은 문).
  if (!modal && !sidePane) {
    const find = el('button', { class: 'pjh-hbtn', type: 'button', title: '필요한 지식 찾아 연결하기', 'aria-label': '지식 찾기' }, hubIcon('search', 15));
    find.onclick = (e) => {
      e.stopPropagation();
      let inp = body.querySelector('.pjh-search-in') as HTMLInputElement | null;
      if (!inp) { body.prepend(searchBox()); inp = body.querySelector('.pjh-search-in') as HTMLInputElement | null; }
      if (inp) inp.focus();
    };
    acts.prepend(find);
  }
  body.append(results, normal);

  if (w <= 1 && h <= 1) {
    for (const k of req) normal.append(krow(k, 'required'));
    for (const k of prod) normal.append(krow(k, 'produced'));
    if (!req.length && !prod.length) normal.append(emptyReq);   // 문장이 먼저, 추천 줄이 그 아래(1×N 과 같은 순서)
    normal.append(recHost); paintRecs(1, false);
  } else if (w <= 1) {
    // 1×N — 필요·산출을 프로젝트 탭 섹션과 같은 tint 카드 둘로(필요 파랑 · 산출 민트)
    //  #5630 — 색 상자 속 카드 대신 줄(아이콘 · 제목). 묶음 이름이 이미 «필요 · 산출» 을 말하므로 줄 끝의 관계 칩은 CSS 가 감춘다.
    const reqBox = el('div', { class: 'pjh-kcol flat' }, grp('필요', req.length, '세션이 읽고 시작'), ...req.map((k) => krow(k, 'required')), req.length ? null : emptyReq, recHost);
    const prodBox = el('div', { class: 'pjh-kcol prod flat' }, grp('산출', prod.length, '이 프로젝트가 만든 것'), ...prod.map((k) => krow(k, 'produced')),
      prod.length ? null : el('div', { class: 'pjh-stat', text: '작업이 진행되면 여기에 보입니다.' }));
    normal.append(reqBox, prodBox);
    paintRecs(2);
  } else if (h <= 1) {
    const reqCol = el('div', { class: 'pjh-kcol' }, grp('필요', req.length, w >= 3 ? '세션이 읽고 시작' : undefined), ...req.map((k) => krow(k, 'required')),
      req.length ? null : emptyReq, recHost);
    const prodCol = el('div', { class: 'pjh-kcol prod' }, grp('산출', prod.length, w >= 3 ? '이 프로젝트가 만든 것' : undefined), ...prod.map((k) => krow(k, 'produced')));
    if (!prod.length) prodCol.append(el('div', { class: 'pjh-stat', text: '작업이 진행되면 여기에 보입니다.' }));
    normal.append(el('div', { class: 'pjh-two-k', style: 'grid-template-columns:' + (w >= 3 ? '1.3fr 1fr' : '1fr 1fr') }, reqCol, prodCol));
    paintRecs(1, false);
  } else {
    // 흐름 — 필요 → [프로젝트] → 산출
    const sessN = el('span', { text: '세션 …' });
    ctx.D.sessions().then((ss: any[]) => { sessN.textContent = '세션 ' + ss.length; });
    const mid = el('div', { class: 'pjh-kmid' }, arrow(), el('div', { class: 'pjh-kpj', text: P.name || '이 프로젝트' }), el('span', { class: 'pjh-kpj-m' }, sessN, ' · 태스크 ' + ((P.tasks || []).length)), arrow());
    const findCard = el('button', { class: 'pjh-kc find', type: 'button' }, hubIcon('search', 13), '＋ 필요 지식 찾기');
    findCard.onclick = () => {
      let inp = body.querySelector('.pjh-search-in') as HTMLInputElement | null;
      if (!inp) { body.prepend(searchBox()); inp = body.querySelector('.pjh-search-in') as HTMLInputElement | null; }
      if (inp) inp.focus();
    };
    if (!req.length) emptyReq.textContent = '아직 연결한 지식이 없습니다. 찾아서 연결하면 다음 세션부터 AI가 읽고 시작합니다.';
    // 모달: 추천은 옆 칸(찾기 아래)에 전부 — 왼쪽 «필요» 는 연결된 것만 크게. 「＋ 필요 지식 찾기」 는 옆 칸 검색으로 간다.
    const left = el('div', { class: 'pjh-kside', 'data-mscroll': 'kreq' }, el('div', { class: 'pjh-klabel' }, '필요: 세션이 읽고 시작하는 지식 ', el('span', { class: 'pjh-grp-n', text: String(req.length) })), ...req.map((k) => kcard(k, 'required')),
      req.length ? null : emptyReq, findCard, modal ? null : recHost);
    const right = el('div', { class: 'pjh-kside prod', 'data-mscroll': 'kprod' }, el('div', { class: 'pjh-klabel' }, '산출: 이 프로젝트에서 만든 지식 ', el('span', { class: 'pjh-grp-n', text: String(prod.length) })), ...prod.map((k) => kcard(k, 'produced')));
    if (!prod.length) right.append(el('div', { class: 'pjh-stat', text: '작업이 진행되면 여기에 보입니다.' }));
    normal.append(el('div', { class: 'pjh-kflow' }, left, mid, right));
    paintRecs(modal ? 5 : 2);
  }
  const side = el('div', { class: 'pjh-side', 'data-mscroll': 'kside' });
  if (sidePane) {
    side.append(el('div', { class: 'pjh-side-l', text: '필요 지식 찾기' }), searchBox('찾을 말을 치세요…'), results);
    results.hidden = false;
    // 옆 칸에선 결과가 옆 칸에 서고 흐름은 그대로 남는다
    const wrap = el('div', { class: 'pjh-two-s', style: 'grid-template-columns:minmax(0,1fr) 320px' });
    body.replaceChildren(wrap); wrap.append(normal, side);
    normal.hidden = false;
    const hint = el('div', { class: 'pjh-stat', text: '찾을 말을 치면 뜻이 가까운 지식이 여기 섭니다. 연결하면 다음 세션부터 AI 가 그 문서를 읽고 시작합니다.' });   // 결과 바로 아래(빈 칸 끝에 홀로 두지 않는다)
    side.append(hint);
    swap = hint;
  }
  if (modal) {
    // 아래 전폭 — 찾기 + 추천. 치면 추천 자리에 결과가 서고, 지우면 추천이 돌아온다. 위 흐름은 그대로.
    const find = el('div', { class: 'pjh-kfind', 'data-mscroll': 'kfind' },
      el('div', { class: 'pjh-kfind-h' }, el('b', { text: '필요 지식 찾기' }), el('span', { text: '뜻이 비슷한 지식을 찾습니다. 연결하면 다음 세션부터 AI가 그 문서를 읽고 시작합니다' })),
      searchBox('찾을 말을 치세요…'), results, recHost);
    swap = recHost;
    body.replaceChildren(el('div', { class: 'pjh-kmodal' }, normal, find));
  }
  foot.append(footTxt);
  if (!modal) foot.append(btn('지식', 'btn-ghost', open));
};
const arrow = (): HTMLElement => { const a = el('span', { class: 'pjh-karrow' }); a.innerHTML = '<svg viewBox="0 0 34 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7h28"/><path d="M25 2l5 5-5 5"/></svg>'; return a; };
