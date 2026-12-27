// admin-storage-rules.ts: 전체 설정 [서버]의 종료 규칙(#6702). 세션과 맡긴 작업을 언제 끄고 정리하나.
//  세 정책(session_reclaim_policy · session_memory_policy · delegate_policy)이 저장 줄 하나에 모인다. 서버가 정책마다 병합하므로 고친 칸만 보낸다.
//  구성원 컴퓨터의 같은 규칙(node_stop_*)은 [컴퓨터] 화면에 선다. 클래식 화면에서는 [컴퓨팅 리소스]에 함께 있다.
import { draft, group, num, paint, row, select, slider, toggle } from './settings-ui.js';
import { fill, origin, savePolicies, sent, type Part } from './admin-storage-kit.js';

const DAYS30 = 43200;   // 분. 서버 상한과 같다(RECLAIM_TTL_MIN_MAX)
//  처음값은 서버의 기본값과 같다. 서버가 칸을 안 줄 때(옛 서버)만 쓰인다.
const RECLAIM = {
  stop_done_minutes: 3, stop_asking_minutes: 60, stop_stale_minutes: 1440,   // #4695 · #6174
  idle_ttl_minutes: 0, attach_idle_minutes: 0, busy_idle_minutes: 0,         // #1059 F · #2148 · #3894
  //  #1220 · #1675 ⑤: 상한 90 은 서버(RECLAIM_PRESSURE_PCT_MAX)와 같다. 94% 에서 운영체제가 먼저 끄므로 그보다 늦은 값은 한 번도 돌지 못한다.
  pressure_used_pct: 0, pressure_swap_pct: 0, pressure_idle_minutes: 60,
  pressure_priority: 100, pressure_max_reap: 0, pressure_release_margin_pct: 0,   // #2509: 서버 전체에서 한 번 돈다. 누구부터, 얼마나
};
const MEMORY = { per_session_high_mb: 0, per_session_max_mb: 0 };
const DELEGATE = { stall_ms: 300000, keep_failed_sessions: 5, failed_session_ttl_min: 120, auth_fail_stop_cron: true };
const NODE = { node_stop_enabled: false, node_stop_done_minutes: 30, node_stop_asking_minutes: 180, node_stop_unknown_minutes: 1440, node_stop_stale_minutes: 1440 };
//  자유롭게 적는 칸이 아니라 고르는 칸인 까닭: 너무 짧게 잡으면 멀쩡한 작업을 끊는다.
const STALL: ReadonlyArray<readonly [string, string]> = [['0', '끔'], ['60000', '1분 뒤'], ['180000', '3분 뒤'], ['300000', '5분 뒤'], ['600000', '10분 뒤'], ['1800000', '30분 뒤']];
const p = (...lines: string[]): HTMLElement[] => lines.map((t) => { const n = document.createElement('p'); n.textContent = t; return n; });

export const stopRules: Part = (host, st, data, again) => {
  const off = !data.canEdit, ours = data.host_settings === false;   // 매니지드에서는 세션 하나의 메모리를 라이블리가 정한다(#6705). 서버도 받지 않는다
  let saved = false;
  const d = draft<Record<string, string | boolean>>(host, { ...fill(st.session_reclaim_policy, RECLAIM), ...fill(st.session_memory_policy, MEMORY), ...fill(st.delegate_policy, DELEGATE) }, {
    check: (v) => {
      const n = (k: string): number => Number(v[k]) || 0;
      if (n('pressure_used_pct') > 90) return '메모리 기준은 90%까지입니다.';
      if (n('pressure_swap_pct') > 99) return '스왑 기준은 99%까지입니다.';
      if (n('per_session_max_mb') && n('per_session_high_mb') > n('per_session_max_mb')) return '느려지기 시작하는 기준이 강제 종료 기준보다 작아야 합니다.';
      return null;
    },
    save: async (patch) => {
      await savePolicies({ session_reclaim_policy: sent(patch, RECLAIM), session_memory_policy: ours ? null : sent(patch, MEMORY), delegate_policy: sent(patch, DELEGATE) });
      saved = true;
    },
    redraw: () => { if (saved) { saved = false; void again(); } draw(); },
  });
  const n = (k: string, unit: string, max: number, o: { disabled?: boolean } = {}): HTMLElement => num(String(d.cur[k]), (v) => d.set({ [k]: v }), { unit, max, disabled: off || o.disabled });
  const pct = (k: string, max: number): HTMLElement => slider(Number(d.cur[k]) || 0, (v) => d.set({ [k]: String(v) }), { unit: '%', max, disabled: off });
  const draw = (): void => {
    const stall = String(d.cur.stall_ms), known = STALL.some(([v]) => v === stall), from = origin(st.session_reclaim_policy_source);
    paint(host,
      group('작업이 끝난 AI 끄기', { note: from, help: p('아무도 보지 않을 때 끕니다. 대화는 남고, 말을 걸면 다시 켜집니다. 0이면 끄지 않습니다.',
        '작업 중이거나 다시 깨우기를 기다리는 세션은 끄지 않습니다. 쓰다 만 글과 답을 기다리던 질문은 다시 열 때 돌려놓습니다.',
        '라이블리가 운영하는 워크스페이스에만 적용됩니다. 앞의 두 값이 모두 0이면 오래 쉬는 세션 정리가 대신 맡습니다.') },
        row('작업이 끝난 뒤', null, n('stop_done_minutes', '분', DAYS30)),
        row('답을 기다린 뒤', null, n('stop_asking_minutes', '분', DAYS30)),
        row('오래 남은 세션 확인', { help: '백그라운드 작업을 띄워 둔 세션은 이 시간 동안 아무도 보지 않으면 확인합니다. 도는 작업이 없으면 끄고, 있으면 AI에게 아직 필요한지 묻습니다.' }, n('stop_stale_minutes', '분', DAYS30))),
      group('오래 쉬는 세션 정리', { note: from, help: p('grok, opencode, 셸처럼 위 규칙이 다루지 않는 세션에 적용됩니다. 5분마다 확인하고, 0이면 정리하지 않습니다.',
        '정리해도 대화와 설정은 남아 다시 열 수 있습니다. 항상 켜 두는 세션과 작업 중인 세션은 정리하지 않습니다.') },
        row('활동이 없을 때', null, n('idle_ttl_minutes', '분', DAYS30)),
        row('탭은 열려 있지만 보지 않을 때', { help: '화면에 보이는 창은 정리하지 않습니다. 활동이 없을 때보다 길게 잡으세요.' }, n('attach_idle_minutes', '분', DAYS30)),
        row('승인 대기나 명령 실행 중일 때', { help: '이 시간 동안 아무도 열어 보지 않은 세션만 정리합니다. AI가 작업 중이라고 알린 세션은 정리하지 않습니다.' }, n('busy_idle_minutes', '분', DAYS30))),
      group('메모리가 부족할 때 정리', { note: from, help: p('기준을 넘으면 메모리를 많이 쓰는 세션부터 멈추고, 기준 아래로 내려가면 그만둡니다. 0이면 하지 않습니다.',
        '94%에서 서버가 강제로 끝내므로 메모리 기준은 90%까지입니다. 스왑 기준도 함께 켜기를 권합니다.',
        '기준을 켜지 않은 워크스페이스의 세션은 멈추지 않습니다.') },
        row('메모리 기준', null, pct('pressure_used_pct', 90)),
        row('스왑 기준', null, pct('pressure_swap_pct', 99)),
        row('기준보다 더 낮출 폭', { help: '기준이 90%이고 폭이 5%p이면 85% 아래로 내려갈 때까지 정리합니다. 0이면 기준 바로 아래에서 그만둡니다.' }, n('pressure_release_margin_pct', '%p', 50)),
        row('최근에 쓴 세션 보호', null, n('pressure_idle_minutes', '분', DAYS30)),
        row('한 번에 멈출 세션 수', { help: '0이면 제한이 없습니다.' }, n('pressure_max_reap', '개', 1000)),
        row('여러 워크스페이스 중 정리 순서', { help: '작은 번호부터 정리합니다. 시험용을 50, 실제 서비스를 200으로 두면 시험용부터 멈춥니다.' }, n('pressure_priority', '', 1000))),
      group('세션 하나가 쓸 수 있는 메모리', { note: ours ? '라이블리가 정합니다' : origin(st.session_memory_policy_source), help: ours
        ? '메모리가 더 필요한 세션은 세션 정보의 CPU와 메모리에서 늘리세요.'
        : '0이면 제한이 없습니다. 새로 여는 세션부터 적용됩니다. 메모리 16GB 서버에는 3,072MB와 4,096MB를 권합니다.' },
        row('느려지기 시작 (MemoryHigh)', null, n('per_session_high_mb', 'MB', 1048576, { disabled: ours })),
        row('강제 종료 (MemoryMax)', { help: '넘긴 세션만 끝나고 서버와 다른 세션은 계속 돕니다.' }, n('per_session_max_mb', 'MB', 1048576, { disabled: ours }))),
      group('맡긴 작업이 실패했을 때', { note: origin(st.delegate_policy_source) },
        row('응답이 없으면 실패로 처리', { help: '정상 작업은 시작하자마자 출력을 냅니다. AI 로그인이 없거나 만료되면 출력 없이 멈춥니다. 끄면 작업 제한 시간까지 기다립니다.' },
          select(known ? STALL : [...STALL, [stall, Math.round(Number(stall) / 1000).toLocaleString('ko-KR') + '초 뒤'] as const], stall, (v) => d.set({ stall_ms: v }), { disabled: off })),
        row('남길 실패 작업 수', { help: '원인을 볼 수 있게 작업 화면을 남겨 둡니다. 0이면 바로 정리합니다. 실행 기록과 오류 내용은 정리해도 남습니다.' }, n('keep_failed_sessions', '개', 200)),
        row('남겨 둘 시간', { help: '0이면 시간 제한이 없습니다.' }, n('failed_session_ttl_min', '분', 10080)),
        row('로그인이 만료되면 예약 자동 중지', { help: '로그인 오류가 처음 나면 그 예약 작업을 멈추고 알립니다. 다시 로그인한 뒤 예약 작업을 켜면 이어집니다.' },
          toggle(!!d.cur.auth_fail_stop_cron, (v) => d.set({ auth_fail_stop_cron: v }), { disabled: off }))));
  };
  draw();
};

/** 구성원이 연결한 컴퓨터의 기본값(#5043). 컴퓨터마다 따로 정할 수 있고, 비운 칸이 이 값을 따른다. */
export const nodeStopRules: Part = (host, st, data, again) => {
  const off = !data.canEdit;
  let saved = false;
  const d = draft<Record<string, string | boolean>>(host, fill(st.session_reclaim_policy, NODE), {
    save: async (patch) => { await savePolicies({ session_reclaim_policy: sent(patch, NODE) }); saved = true; },
    redraw: () => { if (saved) { saved = false; void again(); } draw(); },
  });
  const n = (k: string): HTMLElement => num(String(d.cur[k]), (v) => d.set({ [k]: v }), { unit: '분', max: DAYS30, disabled: off });
  const draw = (): void => paint(host, group('안 쓰는 AI 자동 종료 기본값', { note: origin(st.session_reclaim_policy_source), help: p(
    '아무도 보지 않는 세션의 AI를 시간이 지나면 끕니다. 대화는 남고, 말을 걸면 이어집니다. 0이면 끄지 않습니다.',
    '누군가 보고 있거나 작업 중인 세션, 다시 깨우기를 기다리는 세션은 끄지 않습니다.',
    '구성원 컴퓨터에 적용됩니다. 컴퓨터마다 다르게 정할 수 있고, 비워 둔 칸은 이 값을 따릅니다. 컴퓨터 안의 분리된 공간에는 사용을 꺼도 이 시간이 적용됩니다.') },
    row('사용', null, toggle(!!d.cur.node_stop_enabled, (v) => d.set({ node_stop_enabled: v }), { disabled: off })),
    row('작업이 끝난 뒤', null, n('node_stop_done_minutes')),
    row('답을 기다린 뒤', null, n('node_stop_asking_minutes')),
    row('상태를 모를 때', { help: 'AI가 작업을 마쳤는지 알리지 않은 세션입니다.' }, n('node_stop_unknown_minutes')),
    row('오래 남은 세션 확인', { help: '도는 작업이 없으면 끄고, 있으면 AI에게 아직 필요한지 묻습니다. 물을 때 그 세션의 사용량이 듭니다.' }, n('node_stop_stale_minutes'))));
  draw();
};
