// 실행 대상은 미리보기를 펼칠 때만 찾는다. 편집 중인 공통 문구와 선택한 목적의 초안만 대조한다.
import { api } from './core.js';
import { area, button, fold, loading, none, notice, row, select, type Opt } from './settings-ui.js';
import { openRunPreview, type RunSimulation, type GuidePreviewPatch } from './run-preview.js';

type Collect = NonNullable<RunSimulation['collect']>;
type PastRun = { run: string; started_at?: string; source: string; agent?: string; agent_name?: string };

export function guideSimulation(purpose: string, patch: GuidePreviewPatch, signal: AbortSignal): HTMLElement | null {
  switch (purpose) {
    case 'slack': return fold('실행 조건 확인', '', () => slackForm(patch, signal));
    case 'collect': return fold('실행 조건 확인', '', () => collectForm(patch));
    case 'delegate':
    case 'conversation':
      return fold('실행 조건 확인', '', () => {
        const required = purpose === 'delegate';
        const title = required ? '위탁할 작업' : '시험 문장';
        const task = area('', v => { inspect.disabled = required && !v.trim(); }, { label: title, rows: 3 });
        task.maxLength = 20000;
        const inspect = button('확인하기', () => openRunPreview(purpose, { prompt: task.value }, patch));
        inspect.disabled = required;
        return [row(title, { wide: true }, task), row(required ? '위탁' : '기본 담당과 새 대화', null, inspect)];
      });
    default: return null; // 지정된 업무·호출은 각각의 보관된 설정에서만 검사한다.
  }
}

function slackForm(patch: GuidePreviewPatch, signal: AbortSignal): HTMLElement {
  const host = document.createElement('div');
  const more = document.createElement('div');
  const choices = new Map<string, string>();
  const text = area('', () => {}, { label: '시험 문장', rows: 3 });
  text.maxLength = 20000;
  let offset = 0, current = '';
  const limit = 20;
  const read = async () => {
    more.replaceChildren(loading('내가 요청한 대화를 불러오는 중'));
    try {
      const data: { runs: PastRun[] } = await api(
        '/api/ui/session-runs?source=messenger&limit=' + (limit + 1) + '&offset=' + offset, { signal, cache: 'no-store' });
      if (signal.aborted) return;
      if (!Array.isArray(data?.runs) || data.runs.some(r => r?.source !== 'messenger' || !/^r[1-9][0-9]{0,15}$/.test(r.run))) throw new Error();
      const rows = data.runs.slice(0, limit);
      for (const r of rows) {
        const at = Date.parse(r.started_at ?? '');
        const date = Number.isFinite(at) ? new Date(at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }) : '';
        choices.set(r.run, [date, r.agent_name || r.agent, r.run].filter(Boolean).join(' · '));
      }
      offset += rows.length;
      more.replaceChildren();
      if (!choices.size) { host.replaceChildren(none('내가 슬랙에서 요청한 실행이 없습니다.')); return; }
      current ||= choices.keys().next().value!;
      const picker = select([...choices], current, v => { current = v; }, { label: '슬랙 실행' });
      if (data.runs.length > limit) more.append(row('이전 실행', null, button('더 보기', read)));
      const inspect = button('확인하기', () => openRunPreview('slack', {
        slack: { run_id: current }, ...(text.value.trim() ? { prompt: text.value } : {}),
      }, patch));
      host.replaceChildren(row('슬랙 실행', { wide: true }, picker), more,
        row('시험 문장', { wide: true }, text), row('이 대화에서 다시 부를 때', null, inspect));
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403, 404].includes(error?.status)) {
        choices.clear();
        host.replaceChildren(notice('warn', error.status === 403 ? '실행 이력을 볼 권한이 없습니다.'
          : error.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.' : '이 버전에서는 실행 이력을 볼 수 없습니다.'));
      } else more.replaceChildren(notice('bad', '실행 이력을 불러오지 못했습니다.'), button('다시 시도', read));
    }
  };
  host.append(more);
  void read();
  return host;
}

function collectForm(patch: GuidePreviewPatch): HTMLElement {
  const host = document.createElement('div');
  const target = document.createElement('div');
  const options: Opt[] = [['collect','담당 단위 수집'], ['listing','목록 확인'], ['probe','연결 점검']];
  const apps: Opt[] = [['slack','슬랙'], ['gmail','지메일'], ['notion','노션']];
  const provider = select([['claude','클로드'], ['chatgpt','챗지피티']], 'claude', () => render(), { label: '수집 계정' });
  const timing = select([['now','지금 모두'], ['due','읽을 시각이 된 것만'], ['scheduled','정기 수집']], 'now', () => render(), { label: '수집 시점' });
  let mode: Collect['mode'] = 'collect', app: Collect['app'];
  const render = () => {
    const direct = provider.value === 'chatgpt';
    if (direct && mode === 'probe') mode = 'collect';
    if (direct && app === 'notion') app = undefined;
    if (mode === 'listing') app ??= 'slack';
    const methods = select(options.filter(([k]) => !direct || k !== 'probe'), mode, v => {
      mode = v as Collect['mode']; render();
    }, { label: '수집 방식' });
    const choices = apps.filter(([k]) => !direct || k !== 'notion');
    if (mode !== 'listing') choices.unshift(['','전체']);
    const picker = select(choices, app ?? '', v => { app = (v || undefined) as Collect['app']; }, { label: '수집할 앱' });
    const all = mode === 'collect' && timing.value === 'scheduled';
    target.replaceChildren(row('수집 방식', null, methods), row('수집할 앱', null, all ? '전체' : picker));
    if (mode === 'collect') target.append(row('수집 시점', null, timing));
  };
  render();
  const inspect = button('확인하기', () => {
    const collect: Collect = { mode, provider: provider.value as Collect['provider'], app };
    if (mode === 'collect' && timing.value === 'scheduled') {
      delete collect.app;
      collect.scheduled = true;
    }
    if (mode === 'collect' && timing.value === 'due') collect.due_only = true;
    openRunPreview('collect', { collect }, patch);
  });
  host.append(row('수집 계정', null, provider), target, row('내 수집 설정', null, inspect));
  return host;
}
