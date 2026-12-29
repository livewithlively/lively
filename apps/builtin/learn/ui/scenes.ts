// 원리의 그림(#6917). 그림 한 장을 한 부분씩 짚으며 넘겨 본다.
//  그림은 제품 화면을 닮은 작은 모형으로 그린다(자료 카드 · 지식 문서 · 세션 창 · 컴퓨터). 예시는 영상과 같은 「온도커피」다.
//  짚을 수 있는 부분은 P('이름', …) 로 만든다. 원고(guide-content.ts 의 slides.on)가 이 이름을 부른다.
//  크기는 전부 em 이다. 서는 칸의 폭에 맞춰 글자 크기만 바꾸면 그림 전체가 같이 커지고 작아진다(guide.css 의 .gs).
import { el } from '@lively/ui';
import { guideIcon } from './icon.js';

export interface GuideScene { root: HTMLElement; show: (on: string[]) => void }

type Kid = HTMLElement | SVGElement | null;
const P = (name: string, cls: string, ...kids: Kid[]): HTMLElement => el('div', { class: 'gs-p ' + cls, 'data-part': name }, ...kids);
const ic = (name: string, color = name): HTMLElement => el('span', { class: 'gs-ic', style: '--c: var(--gi-c-' + color + ', var(--gi-c-sys))' }, guideIcon(name, 'gs-ic-g'));
const lines = (...w: number[]): HTMLElement => el('span', { class: 'gs-lines' }, ...w.map((x) => el('i', { style: 'width:' + x + '%' })));
const cap = (text: string): HTMLElement => el('span', { class: 'gs-cap', text });
const tx = (title: string, sub?: string): HTMLElement => el('span', { class: 'gs-tx' }, el('b', { text: title }), sub ? el('span', { text: sub }) : null);
const dot = (state: string): HTMLElement => el('i', { class: 'gs-dot is-' + state });
const arrow = (name: string, cls = ''): HTMLElement => P(name, 'gs-arrow ' + cls, el('i'));

const srcCard = (icon: string, color: string, title: string, sub: string): HTMLElement => el('div', { class: 'gs-card gs-src' }, ic(icon, color), tx(title, sub));
const docCard = (title: string): HTMLElement => el('div', { class: 'gs-card gs-doc' }, ic('doc', 'wiki'), el('span', { class: 'gs-tx' }, el('b', { text: title }), lines(88, 56)));

interface WinOpts { ask?: string; reads?: string[]; ai?: string; state?: string; small?: boolean }
/** 세션 창. 이름 줄, 시킨 말, 읽은 지식, AI 의 답(줄). */
function win(name: string, o: WinOpts = {}): HTMLElement {
  return el('div', { class: 'gs-win' + (o.small ? ' is-sm' : '') },
    el('div', { class: 'gs-win-bar' }, dot(o.state || 'work'), el('b', { text: name }), o.ai ? el('span', { class: 'gs-chip', text: o.ai }) : null),
    el('div', { class: 'gs-win-body' },
      o.ask ? el('span', { class: 'gs-ask', text: o.ask }) : null,
      o.reads ? P('reads', 'gs-reads', ...o.reads.map((r) => el('span', { class: 'gs-read' }, guideIcon('doc', 'gs-read-ic'), el('span', { text: r })))) : null,
      lines(92, 74, 40)));
}

/** 자료가 지식이 되어 AI 에게 전달되는 과정. */
function context(): HTMLElement {
  return el('div', { class: 'gs gs-context' },
    P('src', 'gs-col', cap('자료'),
      srcCard('chat', 'chat', '슬랙 대화', '#가을메뉴'),
      srcCard('note', 'src', '노션 문서', '출시 회의록'),
      srcCard('upload', 'import', '올린 파일', '원가표.xlsx')),
    arrow('a1'),
    P('wiki', 'gs-col', cap('지식'), docCard('가을 메뉴 출시일'), docCard('원두 납품 규칙'), docCard('매장 운영 시간')),
    arrow('a2'),
    P('sess', 'gs-col', cap('세션'), win('가을 메뉴 일정 정리', { ask: '출시 일정을 표로 정리해 줘', reads: ['가을 메뉴 출시일', '원두 납품 규칙'] })),
    P('back', 'gs-back', el('i'), el('span', { text: '정한 것을 다시 저장' })));
}

/** 세션, 프로젝트, 태스크. 태스크 줄과 그 태스크를 맡은 세션 창이 같은 줄에 선다. */
function units(): HTMLElement {
  const rows: Array<[string, string, string]> = [['일정 표 정리', 'done', '출시 일정을 표로 정리해 줘'], ['메뉴판 문구 쓰기', 'work', '메뉴판 문구 초안을 써 줘'], ['원가 계산', 'work', '새 메뉴의 원가를 계산해 줘']];
  return el('div', { class: 'gs gs-units' },
    el('div', { class: 'gs-proj-bg' }),
    el('div', { class: 'gs-proj-top' },
      P('phead', 'gs-proj-h', ic('proj'), el('b', { text: '가을 메뉴 출시' })),
      P('body', 'gs-proj-body', cap('본문'), lines(94, 72)),
      P('tasks', 'gs-proj-cap', cap('태스크'))),
    el('div', { class: 'gs-units-cap' }, cap('세션')),
    ...rows.flatMap(([name, state, ask], i) => {
      const row = 'grid-row:' + (i + 2);
      return [
        el('div', { class: 'gs-p gs-task', 'data-part': 'tasks', style: row }, dot(state), el('span', { text: name })),
        el('div', { class: 'gs-p gs-arrow', 'data-part': 'links', style: row }, el('i')),
        el('div', { class: 'gs-p gs-s', 'data-part': 's' + (i + 1), style: row }, win(name, { small: true, state, ask })),
      ];
    }));
}

/** AI 가 일하는 컴퓨터. */
function where(): HTMLElement {
  const run = (name: string): HTMLElement => el('span', { class: 'gs-run' }, dot('work'), el('span', { text: name }));
  return el('div', { class: 'gs gs-where' },
    P('screen', 'gs-col gs-screen', cap('내 화면'),
      el('div', { class: 'gs-browser' },
        el('div', { class: 'gs-browser-bar' }, el('i'), el('i'), el('i')),
        el('div', { class: 'gs-browser-body' }, run('가을 메뉴 일정 정리'), run('메뉴판 문구 쓰기'), run('원가 계산'))),
      el('div', { class: 'gs-phone' }, run('가을 메뉴 일정 정리'), run('원가 계산'))),
    P('wire', 'gs-wire', el('i'), el('i')),
    el('div', { class: 'gs-col gs-pcs' },
      P('central', 'gs-card gs-pc', ic('layers', 'ctx'), tx('중앙 컴퓨터', '설치 없이 사용'), el('span', { class: 'gs-runs' }, run('가을 메뉴 일정 정리'), run('메뉴판 문구 쓰기'))),
      P('move', 'gs-move', el('i'), el('span', { text: '1분에서 2분 뒤 이어서 실행' })),
      P('mine', 'gs-card gs-pc', ic('console', 'term'), tx('내 컴퓨터', '데스크톱 앱으로 연결'), el('span', { class: 'gs-runs' }, run('원가 계산')))));
}

/** 누가 무엇을 보나. */
function who(): HTMLElement {
  const face = (name: string, cls: string): HTMLElement => el('span', { class: 'gs-face ' + cls }, el('i', {}, guideIcon('person', 'gs-face-ic')), el('b', { text: name }));
  const cell = (ok: boolean, note = ''): HTMLElement => el('span', { class: 'gs-cell' + (ok ? ' is-ok' : '') }, guideIcon(ok ? 'eye' : 'lock', 'gs-cell-ic'), note ? el('span', { text: note }) : null);
  const row = (part: string, icon: string, name: string, ...cells: HTMLElement[]): HTMLElement => P(part, 'gs-row', el('span', { class: 'gs-row-h' }, ic(icon), el('b', { text: name })), ...cells);
  return el('div', { class: 'gs gs-who' },
    el('div', { class: 'gs-row gs-row-top' }, el('span'), face('만든 사람', 'is-a'), face('초대한 사람', 'is-b'), face('다른 구성원', 'is-c')),
    row('r1', 'chat', '세션', cell(true), cell(true), cell(false)),
    row('r2', 'proj', '프로젝트', cell(true), cell(true), cell(false, '전체 공개로 바꾸면 봅니다')),
    row('r3', 'wiki', '지식과 자료', cell(true), cell(true), cell(true)));
}

/** AI 는 세션마다 고른다. */
function ai(): HTMLElement {
  const AIS = ['Claude Code', 'Codex', 'Antigravity', 'Cursor', 'Grok Build', 'OpenCode'];
  const item = (icon: string, name: string): HTMLElement => el('span', { class: 'gs-base-item' }, ic(icon), el('span', { text: name }));
  return el('div', { class: 'gs gs-ai' },
    P('ais', 'gs-ais', ...AIS.map((a, i) => el('span', { class: 'gs-ai-chip' + (i === 0 ? ' on' : '') }, guideIcon('spark', 'gs-ai-ic'), el('span', { text: a })))),
    P('sess', 'gs-ai-sess', win('가을 메뉴 일정 정리', { ai: 'Claude Code', ask: '출시 일정을 표로 정리해 줘' })),
    P('acct', 'gs-card gs-acct', ic('import'), tx('가져오기', 'AI'), el('span', { class: 'gs-btn', text: '로그인' })),
    P('base', 'gs-card gs-base', el('b', { text: '라이블리' }), el('span', { class: 'gs-base-items' }, item('wiki', '지식'), item('proj', '프로젝트'), item('src', '자료'))));
}

const BUILD: Record<string, () => HTMLElement> = { context, units, where, who, ai };
export const GUIDE_SCENES: string[] = Object.keys(BUILD);

/** 원리 id 의 그림. still 이면 짚지 않고 전부 켠 채로 둔다(작은 그림). */
export function guideScene(id: string, still = false): GuideScene {
  const root = (BUILD[id] || context)();
  root.setAttribute('aria-hidden', 'true');   // 뜻은 그림 아래의 글이 전한다
  const parts = Array.from(root.querySelectorAll('[data-part]')) as HTMLElement[];
  const show = (on: string[]): void => {
    root.classList.add('is-lit');
    for (const p of parts) p.classList.toggle('on', on.includes(p.dataset.part || ''));
  };
  if (still) root.classList.add('is-still');
  return { root, show };
}
