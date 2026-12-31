// 맡은 업무와 업무를 시작하는 호출을 한눈에 보인다. 편집 칸은 줄을 고를 때만 열린다.
import { api } from '@lively/shell';
import { el, replaceKids } from '@lively/ui';
import { dot, empty, head, tile } from './atoms.js';
import { connectionList, type Connection } from './connections.js';
import { dutyManager, type DutyList } from './duties.js';
import { BOOKING_STOPPED, bookingText, cronLabel, type Booking, type Routine, type SpecLike } from './model.js';
import { slackManager, slackNote, slackTitle } from './slack-rule.js';
import { sourceOptions, triggerManager, type Registry } from './triggers.js';

const LISTED = new Set(['duty', 'schedule', 'event', 'request']);
const outside = (c: Connection): boolean => !LISTED.has(c.kind);
const button = (text: string, label: string, onclick: () => void): HTMLElement =>
  el('button', { class: 'ag-btn', type: 'button', 'aria-label': label, onclick }, text);
const waitText = (sec: number): string => !sec ? '' : (sec % 3600 === 0 ? sec / 3600 + '시간' : sec % 60 === 0 ? sec / 60 + '분' : sec + '초') + ' 뒤 시작';

type Light = Parameters<typeof dot>[0];
function line(light: Light, title: string, notes: (string | null | undefined)[], act: HTMLElement | null): HTMLElement {
  return el('div', { class: 'ag-li ag-grant' }, dot(light),
    el('span', {}, el('strong', {}, title), ...notes.filter(Boolean).map(text => el('small', {}, text))), act);
}

function failure(error: unknown, what: string, again: () => void): HTMLElement[] {
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return [empty('로그인이 만료됐습니다. 다시 로그인하세요.')];
  if (status === 403) return [empty(what + ' 볼 권한이 없습니다.')];
  return [empty(what + ' 불러오지 못했습니다.'), el('div', {}, button('다시 시도', what + ' 다시 불러오기', again))];
}

/** 업무와 호출 탭의 위쪽 네 칸. focusCalls는 다른 화면에서 호출 규칙을 보러 왔을 때 그 자리로 옮긴다. */
export function workList(agent: string, spec?: SpecLike, run?: (button: HTMLButtonElement, key: string) => void,
  focusCalls = false): HTMLElement[] {
  const base = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const work = el('div', { class: 'ag-list' }), calls = el('div', { class: 'ag-rts' });
  const addWork = button('새 업무', '새 업무', () => { void duty.open(null); });
  const addCall = button('새 규칙', '새 호출 규칙', () => { void trigger.open(null); });
  addWork.hidden = addCall.hidden = true;
  let seq = 0;
  const refresh = async (): Promise<void> => {
    const mine = ++seq;
    const [own, starts] = await Promise.allSettled([
      api(base + '/duties', { cache: 'no-store' }) as Promise<DutyList>,
      api(base + '/triggers', { cache: 'no-store' }) as Promise<Registry>,
    ]);
    if (mine !== seq) return;
    const again = (): void => { void refresh(); };
    const duties = own.status === 'fulfilled' && own.value?.agent === agent && Array.isArray(own.value.duties) ? own.value : null;
    const registry = starts.status === 'fulfilled' && starts.value?.agent === agent && Array.isArray(starts.value.triggers) ? starts.value : null;
    const links = registry?.connections ?? [];
    const state = new Map(links.map(c => [c.key, c]));
    const rules = (registry?.triggers ?? []).filter(t => !t.archived);
    const { events, describe } = sourceOptions(registry?.sources);
    const slack = registry?.slack ?? [], named = new Map(slack.map(r => [r.key, slackTitle(r)]));

    if (!duties) replaceKids(work, ...failure(own.status === 'rejected' ? own.reason : null, '업무를', again));
    else {
      addWork.hidden = !duties.editable || duties.duties.length >= 12;
      replaceKids(work, duties.duties.length ? duties.duties.map(d => {
        const self = state.get('duty:' + d.key), booked = state.get('schedule:' + d.key);
        const on = d.enabled !== false && self?.on !== false;
        const from = [d.cron ? cronLabel(d.cron) : '', ...rules.filter(r => r.spec.duty === d.key).map(r => describe(r.spec)),
          ...links.filter(c => c.kind === 'slack' && c.duty === d.key).map(c => named.get(c.key) ?? '슬랙')].filter(Boolean);
        const causes = from.length > 3 ? [...from.slice(0, 3), '외 ' + (from.length - 3) + '개'] : from;
        const plan = duties.schedule?.[d.key];
        const why = !on ? self?.reason ?? '업무가 꺼져 있습니다.' : plan?.stopped ? BOOKING_STOPPED : booked && !booked.on ? booked.reason : null;
        return line(!on ? 'off' : why ? 'watch' : 'live', d.title, [registry || d.cron ? causes.join(' / ') || '직접 실행할 때만 시작합니다.' : null, bookingText(plan), why],
          button(duties.editable ? '수정' : '보기', d.title + (duties.editable ? ' 수정' : ' 보기'), () => { void duty.open(d.key); }));
      }) : empty('등록된 업무가 없습니다.'));
    }

    if (!registry) replaceKids(calls, ...failure(starts.status === 'rejected' ? starts.reason : null, '호출 규칙을', again));
    else {
      const editable = registry.editable && !!duties?.editable;
      addCall.hidden = !editable || !events.length || !duties?.duties.length;
      // 배정된 슬랙 호출은 앱 호출과 같은 줄로 보이고 여기서 고친다. 볼 권한이 없거나 구판 서버면 연결 목록에 남는다.
      const other = (c: Connection): boolean => outside(c) && !named.has(c.key);
      const rest = links.filter(other);
      const listed = rules.map(r => {
        const link = state.get('trigger:' + r.key), on = link?.on ?? r.spec.enabled;
        const title = duties?.duties.find(d => d.key === r.spec.duty)?.title ?? r.spec.duty;
        return line(on ? 'live' : 'off', describe(r.spec), [[title, waitText(r.spec.delay_seconds)].filter(Boolean).join(' · '),
          on ? null : link?.reason ?? '호출이 꺼져 있습니다.',
          ...(registry.blocked ?? []).filter(b => b.trigger === r.key).map(b => `최근 7일 호출 ${b.count}건: ${b.reason}`)],
        editable ? button('수정', describe(r.spec) + ' 수정', () => { void trigger.open(r.key); }) : null);
      });
      listed.push(...slack.map(r => {
        const on = state.get(r.key)?.on ?? !r.reason, title = duties?.duties.find(d => d.key === r.spec.duty)?.title ?? r.spec.duty;
        const limit = [r.spec.daily_limit ? '하루 ' + r.spec.daily_limit + '회까지' : '', r.spec.active_window ? '기간 지정' : '', r.spec.exceptions?.length ? '제외일 ' + r.spec.exceptions.length + '일' : ''];
        return line(on ? 'live' : 'off', slackTitle(r), [[title, slackNote(r)].filter(Boolean).join(' · '), r.spec.description, limit.filter(Boolean).join(' · '), on ? null : state.get(r.key)?.reason ?? r.reason],
          registry.editable && r.editable ? button('수정', slackTitle(r) + ' 수정', () => { void slackRule.open(r.key); }) : null);
      }));
      replaceKids(calls, listed.length ? el('div', { class: 'ag-list' }, listed) : null,
        connectionList(rest, { agent, revision: registry.connection_revision, only: other, reload: again }),
        !listed.length && !rest.length ? empty('등록된 호출이 없습니다.') : null);
    }
  };
  const duty = dutyManager(agent, spec, run, () => { void refresh(); });
  const trigger = triggerManager(agent, spec, () => { void refresh(); });
  const slackRule = slackManager(agent, () => { void refresh(); });
  const callTile = tile('w1', head('호출', 'bolt', '', addCall), calls);
  void refresh().then(() => {
    if (!focusCalls || !callTile.isConnected) return;
    callTile.tabIndex = -1;
    callTile.scrollIntoView({ block: 'center' });
    callTile.focus({ preventScroll: true });
  });
  return [tile('w2', head('업무', 'clock', '', addWork), work), callTile, duty.root, trigger.root, slackRule.root];
}

/** 책임자나 관리자가 아닌 구성원에게 보이는 업무. 읽기만 하며, 고치는 칸과 호출 규칙은 두지 않는다. */
export function workView(routines: readonly (Routine & { status?: Booking | null })[] = []): HTMLElement {
  return tile('w3', head('업무', 'clock', '', routines.length ? `${routines.length}개` : null),
    routines.length ? el('div', { class: 'ag-list' }, routines.map(r => {
      const on = r.enabled !== false;
      const why = !on ? '업무가 꺼져 있습니다.' : r.status?.stopped ? '연속 실패로 예약이 중지됐습니다.' : null;
      return line(!on ? 'off' : why ? 'watch' : 'live', r.title,
        [r.cron ? cronLabel(r.cron) : '정해 둔 시간 없음', bookingText(r.status), why], null);
    })) : empty('등록된 업무가 없습니다.'));
}
