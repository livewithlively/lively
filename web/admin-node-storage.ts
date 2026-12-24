// admin-node-storage.ts: 컴퓨터 옆 창의 [저장 공간] 탭(#6097 · #6702). 내 컴퓨터와 공유 컴퓨터가 함께 쓴다(admin-nodes.ts).
//
//  무엇을 하나
//   · 자동 정리 켜기/끄기와 기준(남은 공간이 얼마 아래면 시작 · 얼마까지 비우기 · 며칠 안 쓴 프로젝트만). 30분마다 그 컴퓨터가 스스로 본다.
//   · [미리 보기] → 목록 확인 → [정리]. 사람이 본 계획만 지운다(30분 안에).
//   · [분석]: 라이블리 폴더 · 세션 임시 폴더 · AI 도구 캐시 · 그 밖 합계.
//   · 최근 정리: 확보한 양 · 목표까지 모자란 양 · 실패 사유 · 지운 항목.
//  지우는 것은 다시 만들 수 있는 파일뿐이다(node_modules · 빌드 결과물. git 이 무시하는 것 중 이름이 알려진 것). 워크트리 · .env · 데이터는
//   지우지 않는다. 정리 규칙은 그 컴퓨터의 kit(kit/cli/node-action-core.mjs)이 정본이다. 이 화면은 서버가 준 사실만 그린다.
//  권한은 서버가 가른다(개인 컴퓨터 = 주인만 켜고 정리 · 끄기는 관리자도 · 공유 컴퓨터 = 주인과 관리자). 화면은 서버가 준 can 으로 가린다.
import { api, el, relTime, toast } from './core.js';
import { ask, button, clip, copy, dialog, draft, failed, group, isDirty, item, loading, mono, none, notice, num, paint, row, status, toggle, value, type Kid } from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Kind = 'preview' | 'report' | 'apply_plan';
const gb = (b: unknown): string => (typeof b !== 'number' || !isFinite(b) ? '알 수 없음' : b > 0 && b < 1e8 ? Math.max(1, Math.round(b / 1e6)) + 'MB' : (b / 1e9).toFixed(1) + 'GB');
const ago = (at: any, tail = ''): Kid => (at ? el('span', { title: new Date(at).toLocaleString('ko-KR'), text: relTime(at) + tail }) : null);

const OUTCOME: Record<string, string> = {
  no_pressure: '공간이 넉넉함', locked: '다른 정리가 도는 중이었음', activity_unknown: '작업 중인지 확인하지 못해 멈춤',
  disk_unknown: '디스크를 재지 못함', plan_stale: '미리 본 지 30분이 지나 정리하지 않음', plan_missing: '미리 본 내용을 찾지 못함',
  bad_params: '잘못된 요청', kit_outdated: '라이블리가 옛 버전이라 업데이트 필요', disk_full: '디스크가 가득 차 시작하지 못함',
};
const MODE: Record<string, string> = { auto: '자동 정리', preview: '미리 보기', apply_plan: '직접 정리', report: '용량 분석' };
const PLACE: Record<string, [string, string?, string?]> = {
  lively_roots: ['라이블리 프로젝트 폴더'], session_scratch: ['AI 세션 임시 폴더'], harness_caches: ['AI 도구 캐시', '.claude, .codex, .cache, .npm'],
  other: ['그 밖', undefined, '사진, 영상, 다운로드, 다른 앱처럼 라이블리 바깥의 파일입니다. 자동 정리는 지우지 않습니다.'],
};
const why = (r: any): string => OUTCOME[r.result?.outcome] || r.error || (r.status === 'canceled' ? '취소됨' : '실패');

/** 따로 다시 그리는 칸 하나. 작업을 기다리며 다시 그려도 고치던 기준이 지워지지 않게 셋으로 나눈다. */
const part = (): HTMLElement => el('div', { class: 'st-x-d-pt' }) as HTMLElement;

/** 탭 하나의 내용. 스스로 읽고 그린다. 자동 정리를 바꾸면 changed 를 부른다. */
export function nodeStorageTab(n: any, changed: () => void): HTMLElement {
  const base = '/api/ui/nodes/' + encodeURIComponent(n.id) + '/storage';
  const send = (path: string, body: unknown): Promise<any> => api(base + path, { method: 'POST', body: JSON.stringify(body) });
  const host = el('div', {}, loading()) as HTMLElement, top = part(), now = part(), past = part();
  let v: any = null, doing: Kind | '' = '', rep: any = null;
  let plan: { task: number; picks: any[] | null; bytes: number } | null = null;

  /** 그 컴퓨터의 작업이 끝나기를 기다린다. 탭이나 창을 닫으면 그만둔다. */
  async function until(done: () => boolean): Promise<boolean> {
    for (let i = 0; i < 300; i++) {
      await new Promise((z) => setTimeout(z, 3000));
      if (!host.isConnected) return false;
      try { v = await api(base); } catch { continue; }   // 다음 회차에 다시 본다
      if (done()) return true;
    }
    return false;
  }
  /** 작업 하나를 시키고 끝난 기록을 돌려준다. 기다리다 그만뒀으면 null. */
  async function run(kind: Kind, extra: Record<string, unknown> = {}): Promise<any> {
    const task = (await send('/run', { kind, ...extra })).task_id, mine = (): any => (v.runs || []).find((r: any) => r.task_id === task);
    doing = kind; drawNow();
    const ok = await until(() => ['done', 'failed', 'canceled'].includes(mine()?.status));
    doing = ''; drawNow(); drawPast();
    return ok ? mine() : null;
  }
  const artifact = async (task: number, name: string): Promise<any> => (await api(`${base}/artifact?task=${encodeURIComponent(task)}&name=${encodeURIComponent(name)}`)).content;

  async function preview(): Promise<void> {
    plan = null;
    const r = await run('preview');
    if (!r) return;
    if (r.status !== 'done') throw new Error('지울 파일을 찾지 못했습니다. (' + why(r) + ')');
    const picks: any[] | null = v.can?.read_paths ? (await artifact(r.task_id, 'plan'))?.picks || [] : null;
    plan = { task: r.task_id, picks, bytes: picks ? picks.reduce((s, p) => s + (p.bytes || 0), 0) : r.result?.picked_bytes || 0 };
    drawNow();
  }
  async function clean(): Promise<void> {
    if (!plan || !await ask({ title: gb(plan.bytes) + '를 정리할까요?', body: '다시 만들 수 있는 파일만 지웁니다. 미리 본 뒤에 쓰기 시작한 프로젝트는 건너뜁니다.', yes: '정리' })) return;
    const r = await run('apply_plan', { plan_task_id: plan.task });
    if (!r) return;
    plan = null; drawNow(); if (!isDirty(top)) drawTop();   // 고치던 기준을 지우지 않는다
    const ok = r.status === 'done' && (r.result?.outcome || 'done') === 'done';
    toast(ok ? gb(r.result?.freed_bytes || 0) + '를 정리했습니다.' : '정리하지 못했습니다. (' + why(r) + ')', !ok);
  }
  async function analyze(): Promise<void> {
    rep = null;
    const r = await run('report');
    if (!r) return;
    if (r.status !== 'done') throw new Error('용량을 분석하지 못했습니다. (' + why(r) + ')');
    rep = await artifact(r.task_id, 'report');
    if (!rep?.categories) { rep = null; throw new Error('분석 결과를 읽지 못했습니다.'); }
    drawNow();
  }

  // ── 자동 정리 ──
  function drawTop(): void {
    const job = v.job || {}, can = v.can || {}, def = v.defaults || {}, last = job.last_node_action, txt = (x: unknown): string => (typeof x === 'number' ? String(x) : '');
    const low = def.pressure_free_gb ?? 20, crit = def.critical_free_gb ?? 10;
    const save = async (c: { on: boolean; from: string; to: string; idle: string }): Promise<void> => {
      const body: Record<string, unknown> = { enabled: c.on }, val = (s: string): number | null => (s.trim() === '' ? null : Number(s));
      if (can.widen) Object.assign(body, { pressure_free_gb: val(c.from), target_free_gb: val(c.to), idle_days: val(c.idle) });
      await send('/auto', body);
      v = await api(base); changed();
    };
    const d = draft(top, { on: !!job.enabled, from: txt(job.pressure_free_gb), to: txt(job.target_free_gb), idle: txt(job.idle_days) }, {
      check: (c) => (c.on && !job.enabled && !can.widen ? '자동 정리는 컴퓨터 주인만 켤 수 있습니다.' : null),
      save: (_p, c) => save(c), redraw: drawTop,
    });
    const free = v.disk?.total_mb ? gb(v.disk.free_mb * 1048576) + ' / 전체 ' + gb(v.disk.total_mb * 1048576) : null;
    const n1 = (k: 'from' | 'to' | 'idle', unit: string, ph: unknown): HTMLElement => num(d.cur[k], (s) => d.set({ [k]: s }), { unit, min: 1, placeholder: String(ph), disabled: !can.widen });
    paint(top,
      v.online && !v.supports?.evict ? notice('warn', '이 컴퓨터의 라이블리가 옛 버전이라 저장 공간을 정리할 수 없습니다. 그 컴퓨터에서 ', mono('lively update'), ' 명령을 실행해 주세요.') : null,
      last?.shortfall_bytes > 0 ? notice('warn', `지난 자동 정리로 ${gb(last.freed_bytes || 0)}를 비웠지만 목표까지 ${gb(last.shortfall_bytes)} 모자랍니다. 폴더별 용량을 분석해 큰 폴더를 확인해 주세요.`) : null,
      group('저장 공간', null,
        row('남은 공간', { sub: free && !v.online ? '컴퓨터가 연결되지 않아 마지막으로 확인한 값입니다.' : null }, value(free || (v.online ? '확인할 수 없음' : '컴퓨터가 연결되지 않음'), free ? '' : 'mut')),
        row('자동 정리', { help: '30분마다 확인해 쉬는 프로젝트의 node_modules와 빌드 결과물만 지웁니다. 소스, 커밋하지 않은 작업, .env는 지우지 않습니다.',
          sub: job.auto_disabled_at ? ['연달아 실패해 ', ago(job.auto_disabled_at, '에'), ' 멈췄습니다'] : null },
        job.auto_disabled_at && can.widen ? button('멈춘 정리 다시 켜기', async () => { await save({ ...d.cur, on: true }); toast('자동 정리를 다시 켰습니다.'); drawTop(); }) : null,
        toggle(d.cur.on, (on) => d.set({ on }), { disabled: !can.widen && !job.enabled })),
        row('시작할 때 남은 공간', { help: '남은 공간이 이보다 적어지면 정리를 시작합니다. 비워 두면 디스크 크기에 맞춘 값을 씁니다.' }, n1('from', 'GB', low)),
        row('비울 목표', { help: '남은 공간이 이만큼 될 때까지 비웁니다. 비워 두면 디스크 크기에 맞춘 값을 씁니다.' }, n1('to', 'GB', def.target_free_gb ?? 40)),
        row('쓰지 않은 기간', { help: `이 기간 넘게 쓰지 않은 프로젝트만 정리합니다. 비워 두면 남은 공간이 ${low}GB보다 적을 때 1일, ${crit}GB보다 적을 때 6시간입니다.` }, n1('idle', '일', 1))));
  }

  // ── 직접 정리 ──
  function drawNow(): void {
    const can = v.can || {}, sup = v.supports || {}, see = can.widen && sup.evict, look = (can.narrow || can.widen) && sup.report, off = !v.online || !!v.active || !!doing;
    const wait = doing === 'preview' ? '지울 파일을 찾는 중입니다' : doing === 'report' ? '폴더 크기를 재는 중입니다. 1~2분 걸립니다' : doing ? '정리하는 중입니다'
      : v.active ? '이 컴퓨터에서 다른 정리 작업이 ' + (v.active.status === 'queued' ? '기다리는 중입니다' : '도는 중입니다') : !v.online ? '컴퓨터가 연결되지 않아 지금은 할 수 없습니다' : '';
    const picks = plan?.picks, found = !plan ? '' : picks && !picks.length ? '지금 지울 파일이 없습니다' : (picks ? `쉬는 프로젝트 ${picks.length}곳에서 ` : '') + gb(plan.bytes) + '. 30분 안에 정리할 수 있습니다';
    const line = (p: any): HTMLElement => row(mono(p.worktree), { sub: [(p.rels || []).map((x: any) => x.rel).join(', '), p.last_used ? [' · ', ago(new Date(p.last_used).toISOString(), ' 마지막 사용')] : null] }, value(gb(p.bytes)));
    paint(now, group('직접 정리', { note: wait ? el('span', { role: 'status', text: wait }) : null },
      see ? [row('다시 만들 수 있는 파일', { sub: found }, button('미리 보기', preview, '', { disabled: off }), button('정리', clean, '', { disabled: off || !picks?.length })), picks?.length ? clip(picks.map(line), 8) : null] : null,
      look ? [row('폴더별 용량', { sub: rep ? `전체 ${gb(rep.total_bytes)} 중 ${gb(rep.free_bytes)} 남음` : null }, button('분석', analyze, '', { disabled: off })),
        rep ? Object.entries(rep.categories).map(([k, b]) => row(PLACE[k]?.[0] || k, { sub: PLACE[k]?.[1], help: PLACE[k]?.[2] }, value(b == null ? '재지 못함' : gb(b), b == null ? 'mut' : ''))) : null] : null,
      see || look ? null : none(v.online ? '이 컴퓨터에서는 쓸 수 없음' : '컴퓨터가 연결되지 않음')));
  }

  // ── 최근 정리 ──
  async function removed(r: any): Promise<void> {
    const list: any[] = (await artifact(r.task_id, 'evicted'))?.evicted || [];
    dialog({ title: '지운 항목', help: '폴더마다 그 폴더에서 실행할 다시 설치 명령이 나옵니다.', body: group('', null, list.length
      ? clip(list.map((x) => row(mono(x.worktree), { wide: true, right: value(gb(x.bytes)), sub: (x.removed || []).join(', ') }, !x.restore ? null : /[가-힣]/.test(x.restore) ? value(x.restore, 'mut') : el('div', { class: 'st-x-d-cmd' }, mono(x.restore), copy(x.restore)))), 20) : none()) });
  }
  function drawPast(): void {
    const line = (r: any): HTMLElement => {
      const res = r.result || {}, live = r.status === 'queued' || r.status === 'running', bad = r.status === 'failed' || r.status === 'canceled', ok = !live && !bad && (res.outcome || 'done') === 'done';
      const notes = [live || ok ? '' : why(r), res.shortfall_bytes > 0 ? '목표까지 ' + gb(res.shortfall_bytes) + ' 모자람' : ''].filter(Boolean).join(' · ');
      const size = res.freed_bytes > 0 ? gb(res.freed_bytes) + ' 정리' : r.mode === 'preview' && typeof res.picked_bytes === 'number' ? gb(res.picked_bytes) + ' 정리 가능' : '';
      return item({ name: MODE[r.mode] || '정리 작업', sub: [ago(r.finished_at || r.created_at), notes ? ' · ' + notes : ''], right: [
        v.can?.read_paths && r.status === 'done' && (r.mode === 'auto' || r.mode === 'apply_plan') && res.freed_bytes > 0 ? button('지운 항목', () => removed(r), 'link', { disabled: !v.online }) : null,
        size ? value(size) : null, live ? status(r.status === 'queued' ? '대기 중' : '도는 중') : bad ? status('실패', 'bad') : ok ? status('끝남', 'ok') : status('건너뜀', ['no_pressure', 'locked'].includes(res.outcome) ? '' : 'warn')] });
    };
    const list: any[] = (v.runs || []).slice(0, 10);
    paint(past, group('최근 정리', null, list.length ? clip(list.map(line), 5) : none('기록 없음')));
  }

  async function load(): Promise<void> {
    try { v = await api(base); } catch (e) { paint(host, failed(e, '저장 공간 정보를 불러오지 못했습니다.', () => { void load(); })); return; }
    paint(host, top, now, past); drawTop(); drawNow(); drawPast();
    //  앞서 시킨 작업이 아직 돌고 있으면 끝날 때 다시 그린다. 그 사이 이 화면에서 시킨 작업은 run 이 기다린다.
    if (v.active && await until(() => !!doing || !v.active) && !doing) { drawNow(); drawPast(); }
  }
  void load();
  return host;
}
