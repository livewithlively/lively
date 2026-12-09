// me-usage.ts — 설정 «사용량»(#5965). app.lvly.io/usage 의 내용을 설정 창에서 본다.
//
//  원준 2026-12-09: «https://app.lvly.io/usage 이 화면도 설정 사이드바에 통합해야 할 듯». 앱이 곧장 워크스페이스로 들어가게 바뀐 뒤로
//   계정 홈의 «한도를 초과했습니다» 를 앱 안에서 볼 길이 없었다. 판정은 계정 서버 그대로(GET /api/ui/me/usage → /api/tenant/usage).
//   매니지드에서만 선다(셀프호스트는 계정 서버가 없다 — me-modal 이 탭을 넣지 않는다).
import { api, el } from '../core.js';
import { barPct, gbText, readUsage, usageNotice, type UsageRow, type UsageView } from '../lib/my-computers.js';

/** 사용량을 한 번 묻는다 — 사이드바의 빨간 점(넘음)과 칸이 같은 답을 나눠 쓴다. 실패는 던진다(칸이 «불러오지 못했습니다» 를 그린다). */
let pending: Promise<UsageView | null> | null = null;
export function fetchUsage(): Promise<UsageView | null> {
  if (!pending) pending = api('/api/ui/me/usage').then(readUsage).finally(() => { setTimeout(() => { pending = null; }, 0); });
  return pending;
}

const fmtNum = (n: number): string => n.toLocaleString('ko-KR');
function usedText(r: UsageRow): [string, string] {
  if (r.key === 'db_gb' || r.key === 'folder_gb') return [`${r.used.toFixed(2)}GB`, `${r.limit}GB`];
  if (r.key.endsWith('_hours')) return [`${r.used}시간`, `${r.limit}시간`];
  return [fmtNum(r.used), fmtNum(r.limit)];
}

function meter(r: UsageRow | undefined, label: string, sub?: string): HTMLElement | null {
  if (!r) return null;
  const [u, l] = usedText(r);
  const cls = r.over ? ' over' : r.warn ? ' warn' : '';
  const pill = r.over ? el('span', { class: 'pill pill-warn v2mu-over', text: '넘음' }) : r.warn ? el('span', { class: 'pill pill-warn', text: '80% 넘음' }) : null;
  const bar = el('div', { class: 'v2mu-bar' + cls }, el('i', { style: `width:${barPct(r)}%` }));
  return el('div', { class: 'v2mu-m', 'data-key': r.key },
    el('div', { class: 'v2mu-l' }, el('span', { text: label }), pill),
    el('div', { class: 'v2mu-v' }, el('b', { text: u }), ` / ${l}`),
    bar, sub ? el('div', { class: 'v2mu-s', text: sub }) : null);
}

/** «12월 7일(월)부터» */
function weekText(iso: string): string {
  const d = new Date(iso + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return '이번 주';
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${'일월화수목금토'[d.getDay()]})부터`;
}

function render(u: UsageView): HTMLElement[] {
  const row = (k: string) => u.rows.find((r) => r.key === k);
  const note = usageNotice(u);
  const maxWs = Math.max(1, ...u.workspaces.map((w) => w.folderBytes));
  const wsList = u.workspaces.length > 1
    ? [el('div', { class: 'v2mu-wsl', text: '워크스페이스별' }),
       el('ul', { class: 'v2mu-ws' }, ...u.workspaces.map((w) => el('li', {},
         el('span', { class: 'v2mu-ws-n', text: w.name }),
         el('div', { class: 'v2mu-bar' }, el('i', { style: `width:${Math.round(w.folderBytes / maxWs * 100)}%` })),
         el('span', { class: 'v2mu-ws-v', text: gbText(w.folderBytes) }))))]
    : [];
  return [
    ...(note ? [el('div', { class: 'v2mu-note v2mu-note-' + note.tone, role: 'status' }, el('b', { text: note.title }), ' ', note.body)] : []),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '저장 공간' }), el('span', { text: '매일 잽니다' })),
      meter(row('folder_gb'), '폴더 용량'), ...wsList, meter(row('db_gb'), 'DB 용량')),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '이번 주 세션' }), el('span', { text: `${weekText(u.weekStart)} · 매주 월요일 0시에 새로 셉니다` })),
      meter(row('weekly_session_hours'), '세션 사용시간', `그중 내가 연 세션 ${u.humanHours}시간`),
      meter(row('weekly_automation_hours'), '자동화 사용시간')),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '오늘 임베딩' }), el('span', { text: '오늘 0시부터' })),
      meter(row('embed_daily_chunks'), '임베딩', `이번 달 누계 ${fmtNum(u.embedMonth)}`)),
    el('details', { class: 'v2mu-how' }, el('summary', { text: '한도 안내' }),
      el('ul', {},
        el('li', { text: '한도는 계정마다 걸립니다. 초대받아 들어간 워크스페이스는 만든 사람의 한도에 들어갑니다.' }),
        el('li', { text: '세션 사용시간은 세션이 열려 있던 시간의 합입니다. 쓰지 않는 세션은 닫으면 시간이 나가지 않습니다.' }),
        el('li', { text: '세션 사용시간과 자동화 사용시간은 지금은 재기만 하고 막지 않습니다.' }),
        el('li', { text: '용량 한도를 넘으면 24시간 뒤부터 절전된 워크스페이스를 깨우지 않습니다. 켜져 있는 작업은 끊지 않습니다.' }))),
  ];
}

export function usagePane(pane: (title: string, hint: string, ...kids: unknown[]) => HTMLElement): { node: HTMLElement; init: () => void } {
  const body = el('div', { class: 'v2mu' }, el('p', { class: 'v2mc-none', text: '사용량을 불러오는 중입니다…' })) as HTMLElement;
  const node = pane('사용량', '내가 만든 워크스페이스의 사용량입니다.', body);
  const hint = node.querySelector('.v2me-hint');
  const init = (): void => {
    void fetchUsage().then((u) => {
      //  한 줄 설명이 곧 범위다(구성안) — 몇 개를 합쳤는지 알면 그 수를 적는다.
      if (u && u.workspaces.length && hint) hint.textContent = `내가 만든 워크스페이스 ${u.workspaces.length}개를 합친 양입니다.`;
      body.replaceChildren(...(u ? render(u) : [el('p', { class: 'v2mc-none', text: '이 워크스페이스는 사용량 한도가 없습니다.' })]));
    }).catch((e) => {
      body.replaceChildren(el('p', { class: 'v2mc-none', text: String((e as { message?: string })?.message || '사용량을 불러오지 못했습니다.') }));
    });
  };
  return { node, init };
}
