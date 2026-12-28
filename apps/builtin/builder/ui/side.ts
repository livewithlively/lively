// 앱빌더 사이드바(#4632) — 틀은 셸의 것(web/v2/side.ts renderAppSection), 줄은 여기 것.
//  원준 2026-10-17 «앱 빌더의 사이드바도 기획해줘 … 사이드바 내용까지가 하나의 앱이야». 앱 만드는 서비스들의 왼쪽 줄(v0 · Lovable · 클로드의 「새로 만들기」 +
//   묶음 + 최근 것)을 우리 부품으로 — 고정 줄 둘(새 앱 만들기 · 모든 앱) + 카드 셋(만들던 앱 · 내가 만든 앱 · 팀원이 만든 앱). 위키 · 분류체계 사이드바와 같은 부품이다.
//  · 만들던 앱 줄 → 그 앱을 이어서 만든다(#/builder/s/<세션>) · 짧은 단계(「③ 시안」)가 수 자리에 선다.
//  · 내가 만든 앱 · 팀원이 만든 앱 줄 → 가운데 목록에서 그 카드를 골라 배포 설정을 연다(#/builder?sel=<앱>). 고치기는 그 패널 · 카드의 단추로.
//  · 켜진 줄 = 지금 앱빌더가 보는 것(builderSideKey) — 이어 만드는 그 앱 · 고치는 그 앱 · 고른 카드.
//  · 발치는 앱빌더의 것만 — 다 만든 앱을 여는 곳(앱 찾기). 홈의 발치(지난 세션 · 휴지통 · 외부 앱 연결)는 두지 않는다.
//  재료(만들던 앱 판정)는 가운데 목록과 같은 한 벌(model.ts) — 한쪽에만 보이는 앱이 없게.
import type { AppSide } from '../../../../web/app-ui.js';
import { builderRoute, builderSideKey, draftStageShort, draftStageText, installedAppFace, parseBuilderHash, type V2Data } from '@lively/shell';
import { el, icon } from '@lively/ui';
import { builderModelFailed, builderModelNow, memberName, onBuilderModel, refreshBuilderModel } from './model.js';

const fold = new Map<string, boolean>();   // 사람이 접고 편 카드. 없으면 만들던 앱 · 내가 만든 앱은 펼침, 팀원이 만든 앱은 접힘
/** 「모든 앱」 의 수 — 가운데 목록에 서는 서로 다른 앱의 수(만들던 앱 · 내가 만든 앱 · 팀원이 만든 앱). 고치던 앱이 두 묶음에 함께 서도 한 번만 센다(감사 6-9). */
function allAppCount(M: { drafts: ReadonlyArray<{ sid: string; appId: string; serverApp?: string }>; mine: ReadonlyArray<{ id: string }>; team: ReadonlyArray<{ id: string }> }): number {
  const keys = new Set<string>();
  M.drafts.forEach((d) => keys.add(d.appId || d.serverApp ? 'a:' + (d.appId || d.serverApp) : 's:' + d.sid));
  M.mine.forEach((a) => keys.add('a:' + a.id)); M.team.forEach((a) => keys.add('a:' + a.id));
  return keys.size;
}
/** 사이드바를 다시 그린다. 셸이 사이드바를 그릴 때마다 새 손잡이를 준다. */
let redraw = (): void => { /* 사이드바가 아직 서지 않았다 */ };
export const redrawSide = (): void => redraw();
onBuilderModel(redrawSide);

export function builderSide(redrawNow: () => void, data: V2Data): AppSide {
  redraw = redrawNow;
  void refreshBuilderModel().catch(() => { /* 다음 그리기에서 다시 받는다 */ });
  //  #3870 — 세션 목록을 받기 전엔 만들던 앱이 덜 서므로 숫자도 «없어요» 도 말하지 않는다(M = null).
  const ready = Number(data.loadedAt) > 0;
  const M = ready ? builderModelNow({ projects: () => data.projects, sessions: () => data.sessions, sessionsReady: () => true }) : null;
  const at = builderSideKey(parseBuilderHash(location.hash) || { view: 'list', id: '', how: 'edit' });
  const fix = (href: string, ic: string, label: string, n: number | null, key: string, tip: string, cls = ''): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kview' + cls + (at === key ? ' on' : ''), href, title: tip, ...(at === key ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), n != null ? el('span', { class: 'v2-cnt', text: String(n) }) : null);
  const row = (key: string, href: string, ic: string, label: string, right: string, tip: string): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kcat v2-bld-srow' + (at === key ? ' on' : ''), href, title: tip, 'data-bkey': key, ...(at === key ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), right ? el('span', { class: 'v2-cnt v2-bld-st', text: right }) : null);
  const card = (k: 'draft' | 'mine' | 'team', title: string, ic: string, rows: HTMLElement[], empty: string): HTMLElement => {
    const hasOn = rows.some((r) => r.classList.contains('on'));
    const open = hasOn || (fold.has(k) ? !!fold.get(k) : k !== 'team');
    return el('section', { class: 'v2-ksp' + (open ? ' open' : ''), 'aria-label': title, 'data-grp': k },
      el('div', { class: 'v2-ksp-h' },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(open), title: open ? title + ' 접기' : title + ' 펼치기',
          onclick: () => { fold.set(k, !open); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '\u203a' }), icon(ic, 'v2-ksp-ic'), el('span', { class: 'n', text: title })),
        el('span', { class: 'v2-cnt', text: String(rows.length) })),
      open ? el('div', { class: 'v2-ksp-b' }, ...(rows.length ? rows : [el('p', { class: 'v2-ksp-empty', text: empty })])) : null);
  };
  const appRight = (a: { enabled: boolean; visibility: string }): string => (!a.enabled ? '꺼짐' : a.visibility === 'me' ? '나만' : '');
  const list = (): HTMLElement[] => {
    if (!M) return [el('p', { class: 'v2-empty', text: builderModelFailed() && ready ? '앱 목록을 불러오지 못했어요. 잠시 후 다시 시도해주세요.' : '불러오는 중…' })];
    //  툴팁 — 이름. 지금 단계. 누르면 할 일(문장은 마침표로 끊는다 · ui-copy 규칙).
    const drafts = M.drafts.map((d) => row('draft:' + d.sid, builderRoute('resume', d.sid), 'buildsess', d.title, draftStageShort(d.stage, !!d.appId, d.done, d.fixing),
      d.title + '. ' + draftStageText(d.stage, !!d.appId, d.done, d.fixing) + '. 누르면 이어서 만들어요.'));
    //  앱 줄의 그림은 그 앱의 얼굴(#4769 매니페스트 icon 선언 · 없으면 기본 그림) — 앱 찾기 · 독 · 가운데 카드와 같은 그림.
    const face = (a: { id: string; hasUi: boolean; icon: Parameters<typeof installedAppFace>[0]['icon'] }): string => installedAppFace({ id: a.id, hasUi: a.hasUi, icon: a.icon });
    const mine = M.mine.map((a) => row('app:' + a.id, builderRoute('list', a.id), face(a), a.title, appRight(a), a.title + '. 누르면 배포 설정이 열려요.'));
    const team = M.team.map((a) => row('app:' + a.id, builderRoute('list', a.id), face(a), a.title, appRight(a),
      a.title + '.' + (a.madeBy ? ' 만든 사람: ' + memberName(a.madeBy) + '.' : '') + ' 누르면 배포 설정이 열려요.'));
    return [
      card('draft', '만들던 앱', 'buildsess', drafts, '만들던 앱이 없어요.'),
      card('mine', '내가 만든 앱', 'apps', mine, '아직 만든 앱이 없어요.'),
      ...(team.length ? [card('team', '팀원이 만든 앱', 'person', team, '')] : []),
    ];
  };
  return {
    count: null, acts: [], label: '앱', order: [], sizes: {}, forced: {}, build: list, findApps: '다 만든 앱은 앱 찾기에서 열어요',
    top: [el('nav', { class: 'v2-kviews', 'aria-label': '앱빌더 화면' },
      fix(builderRoute('new'), 'plus', '새 앱 만들기', null, 'new', '새 앱을 처음부터 만들어요', ' v2-bld-new'),
      fix(builderRoute('list'), 'grid', '모든 앱', M ? allAppCount(M) : null, 'all', '만들던 앱과 내가 만든 앱, 팀원이 만든 앱을 한눈에 봐요'))],
  };
}
