// me-usage.ts — 설정 «사용량»(#5965). app.lvly.io/usage 의 내용을 설정 창에서 본다.
//
//  원준 2026-12-09: «https://app.lvly.io/usage 이 화면도 설정 사이드바에 통합해야 할 듯». 앱이 곧장 워크스페이스로 들어가게 바뀐 뒤로
//   계정 홈의 «한도를 초과했습니다» 를 앱 안에서 볼 길이 없었다. 판정은 계정 서버 그대로(GET /api/ui/me/usage → /api/tenant/usage).
//   매니지드에서만 선다(셀프호스트는 계정 서버가 없다 — me-modal 이 탭을 넣지 않는다).
import { api, el } from '../core.js';
import { appPlanPage, barPct, gbText, kstHourText, readUsage, usageNotice, type PlanMeterView, type PlanView, type UsageRow, type UsageView } from '../lib/my-computers.js';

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

/** 플랜 한 칸 — 한도 없음이면 막대 없이 쓴 양만. */
function planMeter(m: PlanMeterView, key: string, label: string, unit: string, sub: string): HTMLElement {
  const cls = m.over ? ' over' : m.warn ? ' warn' : '';
  const pill = m.over ? el('span', { class: 'pill pill-warn v2mu-over', text: key === 'storage' ? '넘음' : '다 씀' }) : m.warn ? el('span', { class: 'pill pill-warn', text: '80% 넘음' }) : null;
  const pct = m.limit === null ? 0 : barPct({ ratio: m.limit > 0 ? m.used / m.limit : null, over: m.over });
  return el('div', { class: 'v2mu-m', 'data-key': `plan-${key}` },
    el('div', { class: 'v2mu-l' }, el('span', { text: label }), pill),
    el('div', { class: 'v2mu-v' }, el('b', { text: `${fmtNum(m.used)}${unit}` }), m.limit === null ? ' · 한도 없음' : ` / ${fmtNum(m.limit)}${unit}`),
    m.limit === null ? null : el('div', { class: 'v2mu-bar' + cls }, el('i', { style: `width:${pct}%` })),
    el('div', { class: 'v2mu-s', text: sub }));
}

/** #6128 라이블리 AI로 돈 증류가 이번 주에 쓴 크레딧. */
function distillMeter(u: UsageView): HTMLElement[] {
  const d = u.distill;
  if (!d) return [];
  const m = { used: Math.round(d.used), limit: d.limit, over: d.limit !== null && d.used >= d.limit, warn: d.limit !== null && d.used >= d.limit * 0.8 };
  return [planMeter(m, 'distill', '이번 주 라이블리 AI 증류', ' 크레딧', d.priced ? (u.plan?.ai ? '위 AI 크레딧 가운데 증류가 쓴 것입니다' : '증류가 쓴 AI 크레딧입니다') : '지금은 쓴 양을 세기만 하고 크레딧에서 빼지 않습니다')];
}

// 데스크톱의 기본 브라우저와 곁칸 브라우저 모두 앱과 로그인이 다르다.
// 설정 창 안에서 계정 서버를 직접 열면 앱의 로그인으로 플랜과 금액을 확인할 수 있다.
function showPlans(src: string, browserUrl: string): void {
  const close = el('button', { type: 'button', class: 'btn btn-sm', text: '닫기', autofocus: true });
  const dialog = el('dialog', { class: 'v2mu-plans', 'aria-label': '워크스페이스 플랜' },
    el('div', { class: 'v2mu-plans-head' },
      el('strong', { text: '워크스페이스 플랜' }),
      el('a', { class: 'btn-text', href: browserUrl, target: '_blank', rel: 'noopener noreferrer', text: '브라우저에서 열기' }),
      close),
    el('iframe', { src, title: '플랜 선택과 금액 확인', referrerpolicy: 'no-referrer',
      sandbox: 'allow-forms allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox' })) as HTMLDialogElement;
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

function plansLink(u: UsageView): HTMLElement | null {
  const href = u.plansUrl;
  if (!href) return null;
  const src = 'livelyDesktop' in window ? appPlanPage(u, location.origin) : null;
  const attrs = { class: 'btn btn-primary btn-sm', text: u.plan?.paidUntil ? '플랜 연장 · 바꾸기' : '플랜 올리기' };
  if (!src) return el('p', { class: 'v2mu-act' }, el('a', { ...attrs, href, target: '_blank', rel: 'noopener noreferrer' }));
  const button = el('button', { ...attrs, type: 'button' });
  button.addEventListener('click', () => showPlans(src, href));
  return el('p', { class: 'v2mu-act' }, button);
}

/** 플랜이 있는 워크스페이스 — 계정 합계 대신 이 워크스페이스의 크레딧과 저장 공간을 그린다(#6266). */
function renderPlan(u: UsageView, p: PlanView): HTMLElement[] {
  const embed = u.rows.find((r) => r.key === 'embed_daily_chunks');
  //  계정 한도(플랜과 다른 축)를 넘어 자동화가 멈출 수 있으면 그것도 말한다 — 까닭을 볼 다른 자리가 없다.
  const acct = u.status === 'over' ? usageNotice(u) : null;
  const reset = kstHourText(p.resetsAt);
  const start = p.enforced ? '' : kstHourText(p.startsAt);
  const note = p.blockMessage
    ? el('div', { class: 'v2mu-note v2mu-note-over', role: 'status', text: p.blockMessage })
    : start ? el('div', { class: 'v2mu-note v2mu-note-warn', role: 'status', text: `아래 한도는 ${start}부터 적용됩니다. 그 전에는 넘어도 막지 않습니다.` }) : null;
  //  #6493 — AI 크레딧을 다 썼으면 그것도 따로 말한다(컴퓨팅과 따로 막힌다).
  const aiNote = p.aiMessage ? el('div', { class: 'v2mu-note v2mu-note-over', role: 'status', text: p.aiMessage }) : null;
  return [
    ...(note ? [note] : []),
    ...(aiNote ? [aiNote] : []),
    ...(acct ? [el('div', { class: 'v2mu-note v2mu-note-' + acct.tone, role: 'status' }, el('b', { text: acct.title }), ' ', acct.body)] : []),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: `${p.label} 플랜` }), el('span', { text: p.paidUntil ? `${kstHourText(p.paidUntil)}까지` : '워크스페이스 사람들이 함께 씁니다' })),
      ...(p.ai ? [planMeter(p.ai, 'ai', '이번 주 AI 크레딧', '', reset ? `${reset}에 다시 찹니다` : '')] : []),
      ...distillMeter(u),
      planMeter(p.compute, 'compute', '이번 주 컴퓨팅 크레딧', '', [p.compute.extra ? `그중 사양을 늘려 더 쓴 크레딧 ${fmtNum(p.compute.extra)}` : '', p.compute.saved ? `작은 사양이라 덜 쓴 크레딧 ${fmtNum(p.compute.saved)}` : '', reset ? `${reset}에 다시 찹니다` : ''].filter(Boolean).join(' · ')),
      planMeter(p.storage, 'storage', '저장 공간', 'GB', '파일과 폴더의 합입니다'), plansLink(u)),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '오늘 임베딩' }), el('span', { text: '오늘 0시부터' })),
      meter(embed, '임베딩')),
    el('details', { class: 'v2mu-how' }, el('summary', { text: '한도 안내' }),
      el('ul', {},
        ...(p.ai ? [
          el('li', { text: '요청을 보낼 때마다 컴퍼니 브레인이 관련 지식을 골라 넣습니다. 이때 라이블리 AI가 고르면 AI 크레딧 1을 씁니다.' }),
          ...(u.distill ? [el('li', { text: '증류를 라이블리 AI로 돌리면 읽은 양과 쓴 글만큼 AI 크레딧을 씁니다. 증류의 몫을 다 쓰면 다시 찰 때까지 증류만 쉬고, 모은 자료는 기다립니다.' })] : []),
          el('li', { text: 'AI 크레딧을 다 쓰면 다시 찰 때까지 AI 없이 고릅니다. 연결한 AI 키나 구독으로 도는 기능은 크레딧을 쓰지 않습니다.' }),
        ] : []),
        el('li', { text: '라이블리 서버에서 세션이나 작업이 1시간 열려 있으면 컴퓨팅 크레딧 1을 씁니다. 쓰지 않는 세션은 닫으면 크레딧이 나가지 않습니다.' }),
        ...(p.small ? [el('li', { text: `메모리를 ${p.small.memMb}MB까지만 쓰는 동안은 1시간에 ${fmtNum(p.small.perHour)}를 씁니다. 가벼운 대화나 지식 검색은 대개 여기에 듭니다.` })] : []),
        el('li', { text: '세션의 CPU나 메모리를 기본보다 늘리면 그만큼 빨리 씁니다. 메모리를 두 배로 늘리면 1시간에 2를 씁니다.' }),
        el('li', { text: '내 컴퓨터에서 여는 세션은 크레딧을 쓰지 않습니다.' }),
        el('li', { text: '크레딧을 다 쓰면 라이블리 서버에서 새 세션과 자동화가 시작되지 않습니다. 열려 있는 세션은 끊지 않습니다.' }),
        el('li', { text: '저장 공간을 넘으면 조금 여유를 둔 뒤 파일 저장이 막힙니다. 있는 파일은 지우지 않습니다.' }))),
  ];
}

function render(u: UsageView): HTMLElement[] {
  if (u.plan) return renderPlan(u, u.plan);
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
    ...[plansLink(u)].filter((x): x is HTMLElement => !!x),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '저장 공간' }), el('span', { text: '매일 잽니다' })),
      meter(row('folder_gb'), '폴더 용량'), ...wsList, meter(row('db_gb'), 'DB 용량')),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '이번 주 세션' }), el('span', { text: `${weekText(u.weekStart)} · 매주 월요일 0시에 새로 셉니다` })),
      meter(row('weekly_session_hours'), '세션 사용시간', `그중 내가 연 세션 ${u.humanHours}시간`),
      meter(row('weekly_automation_hours'), '자동화 사용시간'), ...distillMeter(u)),
    el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2mu-h' }, el('h4', { class: 'v2me-sec-t', text: '오늘 임베딩' }), el('span', { text: '오늘 0시부터' })),
      meter(row('embed_daily_chunks'), '임베딩', `이번 달 누계 ${fmtNum(u.embedMonth)}`)),
    el('details', { class: 'v2mu-how' }, el('summary', { text: '한도 안내' }),
      el('ul', {},
        el('li', { text: '한도는 계정마다 걸립니다. 초대받아 들어간 워크스페이스는 만든 사람의 한도에 들어갑니다.' }),
        el('li', { text: '세션 사용시간은 세션이 열려 있던 시간의 합입니다. 쓰지 않는 세션은 닫으면 시간이 나가지 않습니다.' }),
        el('li', { text: '세션 사용시간과 자동화 사용시간은 지금은 재기만 하고 막지 않습니다.' }),
        el('li', { text: '용량 한도를 넘으면 24시간 뒤부터 자동화(수집·증류)가 멈춥니다. 열려 있는 세션은 끊지 않습니다.' }))),
  ];
}

export function usagePane(pane: (title: string, hint: string, ...kids: unknown[]) => HTMLElement): { node: HTMLElement; init: () => void } {
  const body = el('div', { class: 'v2mu' }, el('p', { class: 'v2mc-none', text: '사용량을 불러오는 중입니다…' })) as HTMLElement;
  const node = pane('사용량', '내가 만든 워크스페이스의 사용량입니다.', body);
  const hint = node.querySelector('.v2me-hint');
  const init = (): void => {
    void fetchUsage().then((u) => {
      //  한 줄 설명이 곧 범위다(구성안) — 몇 개를 합쳤는지 알면 그 수를 적는다.
      if (u?.plan && hint) hint.textContent = '이 워크스페이스의 사용량입니다.';
      else if (u && u.workspaces.length && hint) hint.textContent = `내가 만든 워크스페이스 ${u.workspaces.length}개를 합친 양입니다.`;
      body.replaceChildren(...(u ? render(u) : [el('p', { class: 'v2mc-none', text: '이 워크스페이스는 사용량 한도가 없습니다.' })]));
    }).catch((e) => {
      body.replaceChildren(el('p', { class: 'v2mc-none', text: String((e as { message?: string })?.message || '사용량을 불러오지 못했습니다.') }));
    });
  };
  return { node, init };
}
