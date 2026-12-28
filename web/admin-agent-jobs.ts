// admin-agent-jobs.ts — 전체 설정 [서버] ▸ 에이전트 실행(#6830): 에이전트가 이 서버에서 동시에 몇 개까지 도나.
//  직접 설치한 곳에서만 선다. 매니지드에서는 라이블리가 워크스페이스마다 정하므로 칸이 없고(admin-shell sectionHidden), 서버도 받지 않는다(capabilities/agent-jobs mayDecideSeats).
//  값의 집: org_runtime_config.agent_job_policy. 읽기와 저장은 /api/ui/agent-job-limits 하나다. 저장하면 다음 실행부터 적용된다(배포도 재시작도 필요 없다).
import { api, el, toast } from './core.js';
import { button, draft, failed, group, isDirty, loading, notice, num, paint, row, value } from './settings-ui.js';

type SeatKey = 'max_running' | 'max_running_per_member' | 'max_running_per_service_seat';
interface Limits {
  policy: Record<SeatKey | 'memory_max_mb', number>; workspace_setting: Partial<Record<SeatKey, number>>; defaults: Record<SeatKey, number>; range: Record<SeatKey, [number, number]>;
  surface: { available: boolean; unavailable: string | null } | null;
}
const SEATS: ReadonlyArray<{ key: SeatKey; label: string; help: string }> = [
  { key: 'max_running', label: '전체', help: '자리가 없으면 차례를 기다립니다.' },
  { key: 'max_running_per_member', label: '한 사람이 시킨 일', help: '한 사람이 자리를 다 쓰지 않게 합니다.' },
  { key: 'max_running_per_service_seat', label: '함께 쓰는 AI 계정 하나', help: '워크스페이스 계정이나 에이전트에 할당한 계정입니다. 그 계정의 한도를 한꺼번에 쓰지 않게 합니다.' },
];
const URL = '/api/ui/agent-job-limits';
const gb = (mb: number): string => `${Math.round(mb / 102.4) / 10}GB`;
/** 적은 글자를 수로. 비웠으면 NaN 이다(0 이 아니다). */
const numbers = (v: Record<SeatKey, string>): Record<SeatKey, number> => Object.fromEntries(SEATS.map(({ key }) => [key, v[key].trim() === '' ? NaN : Number(v[key])])) as Record<SeatKey, number>;

/** (순수) 저장해도 되나 — 안 되면 사람에게 보일 까닭. 서버도 같은 것을 본다(agent-job-policy.agentJobPolicyPatchError). */
export function seatProblem(v: Record<SeatKey, number>, range: Limits['range']): string | null {
  for (const { key, label } of SEATS) {
    const [lo, hi] = range[key];
    if (!Number.isInteger(v[key]) || v[key] < lo || v[key] > hi) return `«${label}»에는 ${lo}부터 ${hi}까지의 수를 적어 주세요.`;
  }
  const over = SEATS.find((s) => s.key !== 'max_running' && v[s.key] > v.max_running);
  return over ? `«${over.label}»은 «전체»(${v.max_running})보다 클 수 없습니다.` : null;
}

export async function agentJobsSection(detail: HTMLElement, data: { canEdit?: boolean }): Promise<void> {
  const host = el('div') as HTMLElement;
  detail.replaceChildren(host); host.append(loading());
  const load = async (again = false): Promise<void> => {
    let l: Limits;
    try { l = await api(URL) as Limits; } catch (e) { host.replaceChildren(failed(e, '에이전트 실행 설정을 불러오지 못했습니다', () => void load())); return; }
    if (again && isDirty(host)) return;   // 저장한 뒤 새 상태가 오는 사이에 또 고치기 시작했다 — 그리면 적던 값이 사라진다
    const off = !data.canEdit; let saved = false;
    const d = draft<Record<SeatKey, string>>(host, Object.fromEntries(SEATS.map(({ key }) => [key, String(l.policy[key])])) as Record<SeatKey, string>, {
      check: (v) => seatProblem(numbers(v), l.range),
      //  바꾼 칸만 보낸다 — 셋을 다 보내면 손대지 않은 기본값까지 이 워크스페이스의 값으로 굳어, 나중에 바뀐 기본값이 닿지 않는다.
      save: async (patch, cur) => { const v = numbers(cur); await send(Object.fromEntries(Object.keys(patch).map((k) => [k, v[k as SeatKey]]))); saved = true; },
      redraw: () => { if (saved) { saved = false; void load(true); } draw(); },
    });
    const memory = value('', 'mut'), mb = l.policy.memory_max_mb;
    const tell = (): void => { const n = numbers(d.cur).max_running; memory.textContent = !(mb > 0) ? '제한 없음' : Number.isInteger(n) ? `최대 ${gb(mb * n)}` : ''; };
    const draw = (): void => {
      const own = SEATS.some(({ key }) => typeof l.workspace_setting[key] === 'number');
      tell();
      paint(host,
        //  꺼져 있으면 수를 정해도 도는 것이 없다. 켜는 법은 서버가 말한다(실행면마다 다르다).
        l.surface && !l.surface.available ? notice('warn', '이 서버에서는 아직 에이전트가 돌지 않습니다.', l.surface.unavailable ? ' ' + l.surface.unavailable : null) : null,
        group('에이전트 동시 실행 수', { help: '저장하면 다음 실행부터 적용됩니다.', note: own ? null : '기본값',
          right: own && !off ? button('기본값으로', async () => { await send(Object.fromEntries(SEATS.map(({ key }) => [key, null]))); d.undo(); toast('기본값으로 되돌렸습니다.'); await load(); }) : null },
          SEATS.map(({ key, label, help }) => row(label, { help: `${help} 기본값은 ${l.defaults[key]}개입니다.`, part: key },
            num(d.cur[key], (v) => { d.set({ [key]: v }); tell(); }, { unit: '개', min: l.range[key][0], max: l.range[key][1], disabled: off }))),
          row('모두 실행 중일 때 쓰는 메모리', { help: mb > 0 ? `작업 하나가 ${gb(mb)}까지 씁니다.` : '작업 하나가 쓰는 메모리에 상한이 없습니다.' }, memory)));
    };
    draw();
  };
  const send = (body: Record<string, number | null>): Promise<unknown> => api(URL, { method: 'POST', body: JSON.stringify(body) });
  await load();
}
