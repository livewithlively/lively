// me-usage.ts — [나] 창의 «사용량»(#5965). app.lvly.io/usage 의 내용을 설정 창에서 본다.
//
//  원준 2026-12-09: «https://app.lvly.io/usage 이 화면도 설정 사이드바에 통합해야 할 듯». 앱이 곧장 워크스페이스로 들어가게 바뀐 뒤로
//   계정 홈의 «한도를 초과했습니다» 를 앱 안에서 볼 길이 없었다. 판정은 계정 서버 그대로(GET /api/ui/me/usage → /api/tenant/usage).
//   매니지드에서만 선다(셀프호스트는 계정 서버가 없다 — me-modal 이 탭을 넣지 않는다).
//  모양(#6702) — 막대 한 줄 = 이름 · 상태 · 쓴 양 / 한도. 무엇을 세고 언제 막는지는 제목 옆 ? 에 모은다.
import { api, el } from '../core.js';
import { appPlanPage, barPct, gbText, kstHourText, readUsage, usageNotice, type PlanMeterView, type PlanView, type UsageRow, type UsageView } from '../lib/my-computers.js';
import { actions, button, failed, group, loading, notice, paint, row, status, value, type Kid } from '../settings-ui.js';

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

const track = (name: string, pct: number, cls = ''): HTMLElement => el('span', { class: 'v2mu-bar' + cls, role: 'img', 'aria-label': `${name} ${pct}%` }, el('i', { style: `width:${pct}%` }));
/** 막대 한 줄. limit 이 null 이면 한도가 없는 것이라 막대 없이 쓴 양만 적는다. */
function bar(o: { key: string; name: string; used: string; limit: string | null; pct: number; over: boolean; warn: boolean; full?: string }): HTMLElement {
  return el('div', { class: 'v2mu-r', 'data-key': o.key },
    el('div', { class: 'v2mu-l' }, el('b', { text: o.name }), o.over ? status(o.full || '넘음', 'bad') : o.warn ? status('80% 넘음', 'warn') : null,
      el('span', { class: 'v2mu-v' }, el('b', { text: o.used }), o.limit === null ? ' · 한도 없음' : ` / ${o.limit}`)),
    o.limit === null ? null : track(o.name, o.pct, o.over ? ' over' : o.warn ? ' warn' : ''));
}
/** 윗줄에 딸린 작은 줄. */
const part = (name: string, text: string, pct?: number): HTMLElement => el('div', { class: 'v2mu-r v2mu-sub' },
  el('span', { class: 'v2mu-n', text: name }), pct === undefined ? null : track(name, pct), el('span', { class: 'v2mu-v', text }));

function meter(r: UsageRow | undefined, name: string): HTMLElement | null {
  if (!r) return null;
  const [used, limit] = usedText(r);
  return bar({ key: r.key, name, used, limit, pct: barPct(r), over: r.over, warn: r.warn });
}
/** 플랜 한 칸 — 한도 없음이면 막대 없이 쓴 양만. */
function planMeter(m: PlanMeterView, key: string, name: string, unit = ''): HTMLElement {
  return bar({ key: `plan-${key}`, name, used: `${fmtNum(m.used)}${unit}`, limit: m.limit === null ? null : `${fmtNum(m.limit)}${unit}`,
    pct: m.limit === null ? 0 : barPct({ ratio: m.limit > 0 ? m.used / m.limit : null, over: m.over }), over: m.over, warn: m.warn, full: key === 'storage' ? '넘음' : '다 씀' });
}
/** #6128 라이블리 AI로 돈 증류가 이번 주에 쓴 크레딧. */
function distillMeter(u: UsageView): HTMLElement | null {
  const d = u.distill;
  if (!d) return null;
  return planMeter({ used: Math.round(d.used), limit: d.limit, over: d.limit !== null && d.used >= d.limit, warn: d.limit !== null && d.used >= d.limit * 0.8 }, 'distill', '라이블리 AI 증류', ' 크레딧');
}

/** «12월 7일부터, 월요일마다 0으로» */
function weekText(iso: string): string {
  const d = new Date(iso + 'T00:00:00');
  return (Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}월 ${d.getDate()}일부터, `) + '월요일마다 0으로';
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
  const text = u.plan?.paidUntil ? '플랜 연장 · 바꾸기' : '플랜 올리기';
  return src ? button(text, () => showPlans(src, href), 'primary') : el('a', { class: 'btn btn-primary btn-sm', text, href, target: '_blank', rel: 'noopener noreferrer' });
}

const lines = (...text: Array<string | null | false>): HTMLElement[] => text.filter((t): t is string => !!t).map((t) => el('p', { text: t }));

/** 플랜이 있는 워크스페이스 — 계정 합계 대신 이 워크스페이스의 크레딧과 저장 공간을 그린다(#6266). */
function planHelp(u: UsageView, p: PlanView): HTMLElement[] {
  return lines('이 워크스페이스의 사용량입니다. 한도는 워크스페이스 사람들이 함께 씁니다.',
    p.ai && '요청을 보낼 때마다 컴퍼니 브레인이 관련 지식을 골라 AI에게 전달합니다. 이때 라이블리 AI가 고르면 AI 크레딧 1을 씁니다.',
    p.ai && u.distill && '증류를 라이블리 AI로 실행하면 읽은 양과 쓴 글만큼 AI 크레딧을 씁니다. 증류의 몫을 다 쓰면 다시 채워질 때까지 증류만 멈추고, 모은 자료는 기다립니다.',
    u.distill && !u.distill.priced && '증류가 쓴 크레딧은 아직 측정만 하고 빼지 않습니다.',
    p.ai && 'AI 크레딧을 다 쓰면 다시 채워질 때까지 AI 없이 고릅니다. 연결한 AI 키나 구독으로 실행하는 기능은 크레딧을 쓰지 않습니다.',
    '라이블리 서버에서 세션이나 작업이 1시간 열려 있으면 컴퓨팅 크레딧 1을 씁니다. 내 컴퓨터에서 여는 세션과 닫은 세션은 크레딧을 쓰지 않습니다.',
    p.small && `메모리를 ${p.small.memMb}MB까지만 쓰는 동안은 1시간에 ${fmtNum(p.small.perHour)}를 씁니다. 가벼운 대화나 지식 검색은 대개 여기에 듭니다.`,
    '세션의 CPU나 메모리를 기본보다 늘리면 그만큼 빨리 씁니다. 메모리를 두 배로 늘리면 1시간에 2를 씁니다.',
    '컴퓨팅 크레딧을 다 쓰면 라이블리 서버에서 새 세션과 자동화가 시작되지 않습니다. 열려 있는 세션은 끊지 않습니다.',
    '저장 공간은 파일과 폴더의 합입니다. 한도를 넘으면 조금 여유를 둔 뒤 파일 저장이 막힙니다. 있는 파일은 지우지 않습니다.');
}
function renderPlan(u: UsageView, p: PlanView): Kid[] {
  //  계정 한도(플랜과 다른 축)를 넘어 자동화가 멈출 수 있으면 그것도 말한다 — 까닭을 볼 다른 자리가 없다.
  const acct = u.status === 'over' ? usageNotice(u) : null;
  const reset = kstHourText(p.resetsAt);
  const start = p.enforced ? '' : kstHourText(p.startsAt);
  return [
    p.blockMessage ? notice('bad', p.blockMessage) : start ? notice('warn', `아래 한도는 ${start}부터 적용됩니다. 그 전에는 넘어도 막지 않습니다.`) : null,
    //  #6493 — AI 크레딧을 다 썼으면 그것도 따로 말한다(컴퓨팅과 따로 막힌다).
    p.aiMessage ? notice('bad', p.aiMessage) : null,
    acct ? notice('bad', el('b', { text: acct.title }), ' ' + acct.body) : null,
    group('', null, row('플랜', null, p.paidUntil ? value(`${kstHourText(p.paidUntil)}까지`, 'mut') : null, value(p.label, 'ink'))),
    group('이번 주', { note: reset ? `${reset}에 다시 채워집니다` : null },
      p.ai ? planMeter(p.ai, 'ai', 'AI 크레딧') : null, distillMeter(u),
      planMeter(p.compute, 'compute', '컴퓨팅 크레딧'),
      p.compute.extra ? part('사양을 늘려 더 쓴 크레딧', fmtNum(p.compute.extra)) : null, p.compute.saved ? part('작은 사양이라 덜 쓴 크레딧', fmtNum(p.compute.saved)) : null),
    group('저장 공간', null, planMeter(p.storage, 'storage', '파일과 폴더', 'GB')),
    group('오늘', null, meter(u.rows.find((r) => r.key === 'embed_daily_chunks'), '임베딩')),
  ];
}

const accountHelp = (u: UsageView): HTMLElement[] => lines(
  (u.workspaces.length ? `내가 만든 워크스페이스 ${u.workspaces.length}개를 합친 양입니다.` : '내가 만든 워크스페이스의 사용량입니다.') + ' 초대받은 워크스페이스는 만든 사람의 한도를 씁니다.',
  '세션 시간은 세션이 열려 있던 시간의 합입니다. 세션과 자동화 시간은 아직 측정만 하고 막지 않습니다.',
  u.distill && !u.distill.priced && '증류가 쓴 크레딧은 아직 측정만 하고 빼지 않습니다.',
  '저장 공간 한도를 넘으면 24시간 뒤부터 수집과 증류가 멈춥니다. 열려 있는 세션은 끊지 않습니다.');
function renderAccount(u: UsageView): Kid[] {
  const find = (k: string): UsageRow | undefined => u.rows.find((r) => r.key === k);
  const top = usageNotice(u), maxWs = Math.max(1, ...u.workspaces.map((w) => w.folderBytes));
  const week = find('weekly_session_hours'), embed = find('embed_daily_chunks');
  return [
    top ? notice(top.tone === 'over' ? 'bad' : 'warn', el('b', { text: top.title }), ' ' + top.body) : null,
    group('저장 공간', { note: '매일 측정' }, meter(find('folder_gb'), '폴더'),
      u.workspaces.length > 1 ? u.workspaces.map((w) => part(w.name, gbText(w.folderBytes), Math.round(w.folderBytes / maxWs * 100))) : null,
      meter(find('db_gb'), '데이터베이스')),
    group('이번 주', { note: weekText(u.weekStart) }, meter(week, '세션'), week ? part('내가 연 세션', `${u.humanHours}시간`) : null,
      meter(find('weekly_automation_hours'), '자동화'), distillMeter(u)),
    group('오늘', null, meter(embed, '임베딩'), embed ? part('이번 달', fmtNum(u.embedMonth)) : null),
  ];
}

export function usagePane(pane: (title: string, help: Kid, ...kids: any[]) => HTMLElement): { node: HTMLElement; init: () => void } {
  //  무엇의 사용량인지(계정 합계 · 이 워크스페이스)는 답이 와야 안다 — ? 의 글은 그때 채운다.
  const help = el('div', {}, ...lines('내가 만든 워크스페이스의 사용량입니다.')) as HTMLElement, body = el('div', {}, loading()) as HTMLElement;
  const node = pane('사용량', help, body);
  const init = (): void => {
    void fetchUsage().then((u) => {
      if (!u) { paint(body, notice('', '이 워크스페이스는 사용량 한도가 없습니다.')); return; }
      help.replaceChildren(...(u.plan ? planHelp(u, u.plan) : accountHelp(u)));
      paint(body, u.plan ? renderPlan(u, u.plan) : renderAccount(u));
      actions(body, plansLink(u));
    }).catch((e: unknown) => paint(body, failed(e, '사용량을 불러오지 못했습니다.', init)));
  };
  return { node, init };
}
