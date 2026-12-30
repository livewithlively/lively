// admin-storage.ts: 전체 설정 [서버]의 상태 · 저장 공간 · 경보(#6702). 종료 규칙은 admin-storage-rules, 프로젝트 폴더는 admin-storage-folders.
//  새 셸은 탭마다 조각 하나를 부르고(server*Panel), 클래식 화면의 [컴퓨팅 리소스]는 storageEditor 가 네 조각을 탭으로 모아 그린다.
//  로그는 새 셸에서 상태(크기)와 저장 공간(보관)에 나뉘고, 클래식의 [로그](admin-ops logsEditor)는 같은 두 조각을 한 화면에 둔다.
import { api, el, relTime, secretInput, secretRow, state, toast } from './core.js';
import { fmtBytes, fmtElapsed, sectionHead } from './admin-widgets.js';
import { actions, ask, button, dialog, draft, failed, group, input, limits, loading, mono, notice, num, paint, row, segment, status, table, tabs, toggle, value, type Kid, type Tone } from './settings-ui.js';
import { blockRule, fill, origin, savePolicies, sent, storagePanel, type Part } from './admin-storage-kit.js';
import { nodeStopRules, stopRules } from './admin-storage-rules.js';
import { projectFolders } from './admin-storage-folders.js';

const nf = (v: unknown): string => (Number(v) || 0).toLocaleString('ko-KR');
const mb = (v: unknown): string => fmtBytes((Number(v) || 0) * 1024 * 1024);
const line = (...kids: Kid[]): HTMLElement => el('p', {}, ...kids) as HTMLElement;
const worst = (st: any): any => (st.disks || []).reduce((w: any, d: any) => (!w || d.usedPct > w.usedPct ? d : w), null);
const unknown = (text = '확인할 수 없음'): HTMLElement => value(text, 'mut');

// ── 상태 ──
/** 막대와 숫자. 넘친 단계는 색과 함께 말로도 적는다. */
const used = (pct: number, tone: Tone, word: string): Kid[] => [word ? status(word, tone) : null,
  el('span', { class: 'st-x-e-m' + (tone ? ' ' + tone : ''), 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.min(100, Math.max(0, pct)) + '%' })), value(pct + '%', 'num')];
const full = (st: any, where: string): HTMLElement | null => (worst(st)?.level === 'critical'
  ? notice('bad', `저장 공간이 위험 기준을 넘어 새 세션과 코드 복사, 업로드를 막고 있습니다. ${where} 프로젝트 폴더를 정리하세요. 100%가 되면 데이터베이스가 멈춰 로그인도 할 수 없습니다.`) : null);

export const logState = (st: any): HTMLElement => {
  const l = st.logs || {}, files: any[] = l.files || [], old = files.filter((f) => f.rotated).length;
  return row('로그 파일', { sub: l.dir ? mono(l.dir) : null },
    value(`${fmtBytes(l.totalBytes || 0)} / ${l.capBytes > 0 ? '최대 ' + fmtBytes(l.capBytes) : '제한 없음'}`),
    files.length ? button(`파일 ${files.length}개`, () => { dialog({ title: '로그 파일', body: group('', { foot: value(`지금 쓰는 파일 ${files.length - old}개, 지난 파일 ${old}개`, 'mut') }, ...files.map((f) => row(mono(f.name), { sub: f.rotated ? '지난 파일' : null }, value(fmtBytes(f.bytes))))) }); }) : value('파일 없음', 'mut'));
};
/** #687: 끊기지 않고 남은 연결은 장부와 실제를 견줘 센다(전체 사용량과의 차이가 아니다). 켠 지 얼마 안 되면 0 이어도 근거가 약하다. */
function leftOver(pty: any): HTMLElement {
  const n = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0), up = Number(pty.uptime_sec) || 0;
  const l = [n(pty.fd_leak) ? `연결 ${n(pty.fd_leak)}개` : '', n(pty.proc_leak) ? `프로세스 ${n(pty.proc_leak)}개` : '', n(pty.orphan_attach) ? `이전 실행에서 남은 것 ${n(pty.orphan_attach)}개` : ''].filter(Boolean);
  const blind = pty.fd_leak == null && pty.proc_leak == null && pty.orphan_attach == null;
  const sub = [up ? `라이블리 서버를 켠 지 ${fmtElapsed(up)}` : '', typeof pty.oldest_attach_sec === 'number' ? `가장 오래된 연결 ${fmtElapsed(pty.oldest_attach_sec)}` : up && !Number(pty.attach_count) ? '열린 연결 없음' : '',
    up && up < 3600 && !l.length && !blind ? '켠 지 1시간이 안 돼 아직 판단하기 이릅니다' : ''].filter(Boolean).join(' · ');
  return row('끊기지 않고 남은 연결', { sub, help: '웹 터미널을 닫았는데 남아 있는 연결입니다. 라이블리 서버를 다시 시작하면 바로 정리되고 세션은 꺼지지 않습니다.' },
    l.length ? status(l.join(', '), 'bad') : blind ? unknown() : value('없음'));
}
/** #1240: 기록이 없는 것과 읽지 못한 것을 같게 그리지 않는다. */
function killed(mem: any): HTMLElement {
  const l: any[] = [...(mem?.earlyoom_kills || [])].sort((a, b) => (b.at || 0) - (a.at || 0));
  const blind = !mem || mem.earlyoom_readable === false;
  return row('메모리 부족으로 강제 종료된 작업', { help: blind ? '서버를 최신 버전으로 다시 설치하면 기록을 읽을 수 있습니다. 강제 종료가 없었다는 뜻은 아닙니다.'
    : 'AI가 종료되어도 대화는 남아 세션을 다시 열 수 있습니다. 자주 생기면 종료 규칙에서 메모리가 부족할 때 정리를 켜세요.' },
    blind ? unknown('기록을 읽을 권한 없음') : !l.length ? value('최근 7일 동안 없음', 'mut') : [status(`최근 7일 동안 ${l.length}건`, 'warn'), button('보기', () => {
      dialog({ kind: 'side', title: '강제 종료된 작업', body: group('', null, table([
        { name: '시각', cell: (k: any) => (k.at ? new Date(k.at).toLocaleString('ko-KR') : '알 수 없음') }, { name: '작업', cell: (k: any) => mono(String(k.name)) }, { name: '신호', cell: (k: any) => String(k.signal ?? '') },
        { name: '돌려받은 메모리', num: true, cell: (k: any) => nf(k.vmRssMb) + 'MB' }, { name: '서버 계정', num: true, cell: (k: any) => String(k.uid ?? '') }], l)) });
    })]);
}
const statePart: Part = (host, st, _data, again) => {
  const disks: any[] = st.disks || [], mem = st.memory, pty = st.pty, oll = mem?.ollama;
  const swap = typeof mem?.swap_total_mb === 'number' && typeof mem?.swap_free_mb === 'number' ? { total: mem.swap_total_mb, free: mem.swap_free_mb } : null;
  const memPct = Math.min(100, Math.max(0, Number(mem?.used_pct) || 0)), swapPct = swap?.total ? Math.round((1 - swap.free / swap.total) * 100) : 0, ptyPct = Number(pty?.used_pct) || 0;
  const LV: Record<string, [Tone, string]> = { warn: ['warn', '정리 필요'], critical: ['bad', '새 작업 막힘'] };
  const over = (pct: number, warn: number, bad: number): [Tone, string] => (pct >= bad ? ['bad', '거의 다 참'] : pct >= warn ? ['warn', '여유 적음'] : ['', '']);
  paint(host, full(st, '저장 공간 탭에서'),
    group('', null,
      disks.length ? disks.map((d) => row('저장 공간', { sub: `${fmtBytes(d.totalBytes)} 중 ${fmtBytes(d.availBytes)} 남음${disks.length > 1 ? ' · ' + d.path : ''}`,
        help: [line('위치 ', mono(d.path)), line(`${blockRule(st.policy)} 새 세션과 코드 복사, 업로드를 막습니다. 기준은 경보에서 바꿉니다.`)] }, ...used(d.usedPct, ...(LV[d.level] || ['', ''] as [Tone, string])))) : row('저장 공간', null, unknown()),
      mem?.total_mb ? row('메모리', { sub: `${mb(mem.total_mb)} 중 ${mb(mem.available_mb)} 남음 · 세션 ${nf(mem.session_count)}개` }, ...used(memPct, ...over(memPct, 75, 90))) : row('메모리', null, unknown()),
      //  물리 메모리가 넉넉해 보여도 스왑이 바닥이면 위험하다(2026-07-28 실측). 못 잰 것(null)과 스왑이 없는 서버(0)를 가른다.
      row('스왑', { sub: swap?.total ? `${mb(swap.total)} 중 ${mb(swap.free)} 남음` : null }, ...(!swap ? [unknown()] : swap.total ? used(swapPct, ...(swapPct > 90 ? ['bad', '거의 다 참'] as [Tone, string] : ['', ''] as [Tone, string])) : [value('없음', 'mut')])),
      oll ? row('검색용 AI 모델 (Ollama)', { sub: oll.loaded ? (oll.models || []).slice(0, 3).join(', ') : null }, oll.loaded ? value(oll.mb ? mb(oll.mb) + ' 사용' : '사용 중') : value('올라온 모델 없음', 'mut')) : null,
      pty ? row('터미널 연결 (PTY)', { sub: `${nf(pty.max)}개 중 ${nf(pty.used)}개 사용 · 웹 터미널 ${nf(pty.attach_count)}개`, help: '웹 터미널 탭 하나가 연결 하나를 씁니다. 모두 쓰면 웹 터미널과 ssh 접속이 막힙니다.' }, ...used(ptyPct, ...over(ptyPct, 70, 85)))
        : row('터미널 연결 (PTY)', { help: '이 서버에서는 사용량을 읽을 수 없어 경보도 보내지 않습니다.' }, unknown())),
    group('', null, pty ? leftOver(pty) : null, logState(st), killed(mem)));
  actions(host, button('새로고침', () => again()));
};

// ── 저장 공간 ──
const SAVING = { shared_cache_enabled: true, shared_cache_relocate_home: false, derived_evict_enabled: true, derived_evict_idle_days: 3 };
/** 자동으로 아끼기. ws 는 폴더 목록이 온 뒤에야 안다(이 서버에서 자동 정리가 도는지, 마지막 결과가 무엇인지). */
const savingPart = (ws: () => any, hook: (redraw: () => void) => void): Part => (host, st, data, again) => {
  //  서버는 크기를 { bytes, partial } 로 싣는다(box-status.ts). 옛 화면은 그대로 숫자로 읽어 크기가 나오지 않았다.
  const off = !data.canEdit, cache = st.cache || {}, vars: string[] = cache.vars || [], size = typeof cache.bytes === 'object' ? cache.bytes || {} : cache;
  let saved = false;
  const d = draft<Record<string, string | boolean>>(host, fill(st.policy, SAVING), {
    save: async (patch) => { await savePolicies({ storage_policy: sent(patch, SAVING) }); saved = true; },
    redraw: () => { if (saved) { saved = false; void again(); } draw(); },
  });
  const set = (p: Record<string, string | boolean>): void => { d.set(p); draw(); };
  const last = (): Kid => {
    const w = ws(), r = w?.auto_evict_last;
    if (!w) return unknown('확인 중');
    if (w.auto_evict_runs === false) return unknown('이 서버에서는 하지 않음');
    if (!r) return value('없음', 'mut');
    const at = relTime(new Date(r.at).toISOString());
    if (!r.ok) return status(`${at} 건너뜀`, 'warn');
    return value(r.evicted ? `${at} 폴더 ${nf(r.evicted)}개에서 ${fmtBytes(r.freed_bytes)} 비움` : `${at} 지운 것 없음`);
  };
  const why = (): string => { const r = ws()?.auto_evict_last; return r ? String((r.ok ? r.evicted ? (r.disk_used_pct != null ? `저장 공간 ${r.disk_used_pct}% 사용` : '') : r.reason : r.error || '확인하지 못했습니다') || '').replace(/\s*—\s*/g, '. ') : ''; };
  const draw = (): void => {
    const v = d.cur, on = !!v.shared_cache_enabled, idle = ws()?.auto_evict_runs === false;   // 정비가 돌지 않는 서버에서는 켜도 아무 일이 없으니 잠근다
    paint(host, full(st, '아래에서'), group('자동으로 아끼기', { note: origin(st.policy_source) },
      row('내려받은 설치 파일 함께 쓰기', { sub: on ? (size.bytes ? `지금 ${fmtBytes(size.bytes)}${size.partial ? ' 이상' : ''}` : null) : '세션마다 새로 내려받습니다',
        help: [line('npm, pip, Go가 내려받은 파일을 한곳에 모읍니다. 새로 만드는 세션부터 적용됩니다.'), vars.length ? line(`세션에 넣는 환경변수 ${vars.length}개: `, mono(vars.join(', '))) : null] },
        toggle(on, (x) => set({ shared_cache_enabled: x }), { disabled: off })),
      row('Gradle과 Cargo 폴더도 함께 쓰기', { sub: v.shared_cache_relocate_home ? '서명 키와 토큰 파일을 읽지 못해 빌드가 실패할 수 있습니다' : null,
        help: line('켜면 구성원 폴더의 ', mono('~/.gradle/gradle.properties'), ' 와 ', mono('~/.cargo/credentials.toml'), ' 을 읽지 않습니다. 이 파일을 쓰지 않을 때만 켜세요.') },
        toggle(!!v.shared_cache_relocate_home, (x) => set({ shared_cache_relocate_home: x }), { disabled: off || !on })),
      row('쉬는 프로젝트의 빌드 결과물 지우기', { help: '경고 기준을 넘으면 node_modules, dist, build처럼 다시 만들 수 있는 파일만 지웁니다. 소스, 커밋, .env, data 폴더는 지우지 않습니다. 30분마다 확인하고, 기준보다 10%p 낮아지면 그만둡니다.' },
        toggle(!!v.derived_evict_enabled, (x) => set({ derived_evict_enabled: x }), { disabled: off || idle })),
      row('최근에 쓴 폴더 보호', { help: '이 기간 안에 쓴 폴더와 세션이 쓰고 있는 폴더는 지우지 않습니다.' }, num(String(v.derived_evict_idle_days), (x) => d.set({ derived_evict_idle_days: x }), { unit: '일', max: 365, disabled: off || idle || !v.derived_evict_enabled })),
      row('마지막 자동 정리', { sub: idle ? null : why(), help: line('여러 워크스페이스가 함께 쓰는 중앙 서버에서는 자동으로 정리하지 않습니다. 구성원 컴퓨터의 폴더는 그 컴퓨터에서 ', mono('lively reclaim --evict'), ' 로 정리합니다.') }, last())));
  };
  hook(draw); draw();
};
const LOG = { log_max_mb: 50, log_keep: 3 };
export const logKeep: Part = (host, st, data, again) => {
  const off = !data.canEdit;
  let saved = false;
  const d = draft<Record<string, string | boolean>>(host, fill(st.policy, LOG), {
    save: async (patch) => { await savePolicies({ storage_policy: sent(patch, LOG) }); saved = true; },
    redraw: () => { if (saved) { saved = false; void again(); } draw(); },
  });
  const draw = (): void => {
    const most = value(''), calc = (): void => { const m = Number(d.cur.log_max_mb) || 0; most.textContent = m > 0 ? mb(m * ((Number(d.cur.log_keep) || 0) + 1)) : '제한 없음'; };
    const n = (k: string, unit: string, max: number): HTMLElement => num(String(d.cur[k]), (v) => { d.set({ [k]: v }); calc(); }, { unit, max, disabled: off });
    paint(host, group('로그 보관', { note: origin(st.policy_source) },
      row('파일 하나의 최대 크기', { help: '이 크기를 넘으면 새 파일에 이어 씁니다. 0이면 계속 쌓입니다.' }, n('log_max_mb', 'MB', 10000)),
      row('남길 지난 파일 수', null, n('log_keep', '개', 50)),
      row('최대로 쓰는 공간', null, most)));
    calc();
  };
  draw();
};

// ── 경보 ── 저장 공간 · 메모리 · 터미널 연결 · 데이터베이스가 받을 곳 하나를 함께 쓴다.
//  ⚠ 웹훅 주소는 비밀값이라 서버가 돌려주지 않는다. 늘 빈칸이고, 비운 채 저장하면 있던 주소를 그대로 둔다.
const channelPart: Part = (host, st, data) => {
  const load = async (): Promise<void> => {
    if (!host.childNodes.length) host.replaceChildren(loading());
    let a: any;
    try { a = await api('/api/ui/org/alert'); }
    catch (e) { host.replaceChildren(failed(e, '경보를 받을 곳을 불러오지 못했습니다', () => void load())); return; }
    build(a);
  };
  const build = (a: any): void => {
    const off = !data.canEdit || !a.encryption_ready, p = st.policy || {};
    let saved = false;
    const d = draft(host, { url: '', label: String(a.label || ''), min: String(a.min_severity || 'warn') }, {
      check: (v) => (!a.configured && !v.url.trim() ? '웹훅 주소를 적어 주세요.' : null),
      save: async (_patch, v) => { await api('/api/ui/org/alert', { method: 'POST', body: JSON.stringify({ url: v.url.trim(), min_severity: v.min, label: v.label }) }); saved = true; },
      redraw: () => { if (saved) { saved = false; void load(); } else draw(); },
    });
    const test = async (): Promise<void> => {
      if (!await ask({ title: '시험 경보를 보낼까요?', body: `${a.label || '등록한 웹훅'}에 시험 글 하나를 보냅니다.`, yes: '보내기' })) return;
      await api('/api/ui/org/alert/test', { method: 'POST', body: JSON.stringify({}) });
      toast('시험 경보를 보냈습니다. 도착했는지 확인해 주세요.');
    };
    const drop = async (): Promise<void> => {
      if (!await ask({ title: '경보 연결을 해제할까요?', body: '저장 공간이 위험해져도 이 화면에서만 볼 수 있습니다.', yes: '연결 해제', danger: true })) return;
      await api('/api/ui/org/alert/delete', { method: 'POST', body: JSON.stringify({}) });
      toast('연결을 해제했습니다.'); await load();
    };
    const draw = (): void => {
      const url = secretInput({ class: 'st-ip', placeholder: a.configured ? '바꿀 때만 적습니다' : 'https://hooks.slack.com/services/' });
      url.value = d.cur.url; url.disabled = off; url.addEventListener('input', () => d.set({ url: url.value }));
      paint(host, group('경보를 받을 곳', null,
        a.encryption_ready ? null : notice('warn', '비밀값을 암호화할 키(CONNECTOR_SECRET_KEY)가 서버에 없어 웹훅 주소를 저장할 수 없습니다.'),
        row('상태', { help: '저장한 뒤 시험 전송으로 도착하는지 확인해 주세요. 상태가 바뀔 때만 보내고, 정상으로 돌아오면 한 번 더 알립니다.' },
          a.configured ? status(`${a.label || '웹훅'} 연결됨`, 'ok') : status('등록한 곳 없음', 'warn'),
          button('시험 전송', test, '', { disabled: !data.canEdit || !a.configured }), a.configured ? button('연결 해제', drop, 'danger', { disabled: !data.canEdit }) : null),
        row('웹훅 주소', { help: '슬랙이나 디스코드의 incoming webhook 주소입니다. JSON을 받는 다른 웹훅도 됩니다. 암호화해 저장하고 다시 보여 주지 않습니다.' }, secretRow(url)),
        row('이름', null, input(d.cur.label, (v) => d.set({ label: v }), { placeholder: '#ops', max: 100, disabled: off })),
        row('받을 경보', { help: [line(`경고는 저장 공간을 ${p.disk_warn_pct ?? 85}% 이상 쓸 때부터 보냅니다. 위험은 ${blockRule(p)} 보냅니다.`), line('데이터베이스가 응답하지 않을 때는 어느 쪽을 골라도 보냅니다.')] },
          segment([['warn', '경고와 위험'], ['critical', '위험만']], d.cur.min, (v) => d.set({ min: v }), { disabled: off }))));
    };
    draw();
  };
  void load();
};
const LIMIT = { disk_warn_pct: 85, disk_critical_pct: 95, disk_critical_free_gb: 5, mem_warn_pct: 0, mem_critical_pct: 0, pty_warn_pct: 70, pty_critical_pct: 85 };
const limitPart: Part = (host, st, data, again) => {
  const off = !data.canEdit;
  let saved = false;
  const d = draft<Record<string, string | boolean>>(host, fill(st.policy, LIMIT), {
    check: (v) => {
      const n = (k: keyof typeof LIMIT): number => Number(v[k]) || 0;
      if (n('disk_warn_pct') < 1 || n('disk_warn_pct') > 99) return '저장 공간의 경고 기준은 1%에서 99% 사이여야 합니다.';
      if (n('mem_warn_pct') > 99 || n('pty_warn_pct') > 99) return '경고 기준은 99%까지입니다.';
      if (!n('disk_critical_pct') && !n('disk_critical_free_gb')) return '저장 공간의 위험 기준과 [저장 공간이 이만큼 남으면 막지 않기]를 둘 다 0으로 둘 수 없습니다. 둘 다 0이면 저장 공간이 부족해도 새 세션을 막지 않습니다.';
      for (const [name, w, c] of [['저장 공간', 'disk_warn_pct', 'disk_critical_pct'], ['메모리', 'mem_warn_pct', 'mem_critical_pct'], ['터미널 연결', 'pty_warn_pct', 'pty_critical_pct']] as const)
        if (n(c) && n(w) >= n(c)) return `${name}의 경고 기준은 위험 기준보다 작아야 합니다.`;
      return null;
    },
    save: async (patch) => { await savePolicies({ storage_policy: sent(patch, LIMIT) }); saved = true; },
    redraw: () => { if (saved) { saved = false; void again(); } draw(); },
  });
  const pair = (name: string, now: number | null, w: keyof typeof LIMIT, c: keyof typeof LIMIT, help?: string): HTMLElement =>
    limits(name, now, { warn: Number(d.cur[w]) || 0, danger: Number(d.cur[c]) || 0 }, (v) => d.set({ [w]: String(v.warn), [c]: String(v.danger) }), { help, disabled: off });
  const draw = (): void => paint(host, group('경보 기준', { note: origin(st.policy_source), help: '저장 공간이 위험 기준을 넘으면 새 세션과 코드 복사, 업로드를 막습니다. 메모리와 터미널 연결은 0이면 경보를 보내지 않습니다. 5분마다 확인합니다.' },
    pair('저장 공간', worst(st)?.usedPct ?? null, 'disk_warn_pct', 'disk_critical_pct', '위험 기준을 0으로 두면 비율을 보지 않고 아래의 남은 공간만 봅니다.'),
    pair('메모리', st.memory?.total_mb ? st.memory.used_pct : null, 'mem_warn_pct', 'mem_critical_pct', '경고 85%, 위험 95%를 권합니다.'),
    pair('터미널 연결 (PTY)', st.pty ? st.pty.used_pct : null, 'pty_warn_pct', 'pty_critical_pct', '모두 쓰면 ssh 접속까지 막혀 원격으로 고칠 수 없습니다. 경고 70%, 위험 85%를 권합니다.'),
    row('저장 공간이 이만큼 남으면 막지 않기', { help: '디스크가 크면 비율만으로는 많이 남아도 막힐 수 있습니다. 0이면 비율만 봅니다. 0.5는 512MB입니다.' },
      num(String(d.cur.disk_critical_free_gb), (v) => d.set({ disk_critical_free_gb: v }), { unit: 'GB', max: 10000, disabled: off }))));
  draw();
};

// ── 내보내는 화면 ──
export const serverStatePanel = (host: HTMLElement, data: any): void => { void storagePanel(host, data, [statePart]); };
export const serverRulesPanel = (host: HTMLElement, data: any): void => { void storagePanel(host, data, [stopRules]); };
/** 구성원 컴퓨터의 자동 종료 기본값. [컴퓨터] 화면에 선다. */
export const nodeStopPanel = (host: HTMLElement, data: any): void => { void storagePanel(host, data, [nodeStopRules]); };
export function serverDiskPanel(host: HTMLElement, data: any): void {
  let ws: any = null, redraw = (): void => {};
  void storagePanel(host, data, [savingPart(() => ws, (f) => { redraw = f; }), (h) => projectFolders(h, data, (w) => { ws = w; redraw(); }), logKeep]);
}
export const serverAlertPanel = (host: HTMLElement, data: any): void => { void storagePanel(host, data, [channelPart, limitPart]); };

/** 클래식 화면의 [컴퓨팅 리소스]. 새 셸에서 여러 탭에 나뉜 것을 한 화면에서 모두 고친다. */
function storageEditor(detail, data) {
  const at = (state.admin.tab = state.admin.tab || {});
  detail.replaceChildren(sectionHead('컴퓨팅 리소스', ''), tabs([
    { key: 'state', label: '상태', render: (h) => serverStatePanel(h, data) },
    { key: 'rules', label: '종료 규칙', render: (h) => void storagePanel(h, data, [stopRules, nodeStopRules]) },
    { key: 'disk', label: '저장 공간', render: (h) => serverDiskPanel(h, data) },
    { key: 'alert', label: '경보', render: (h) => serverAlertPanel(h, data) },
  ], at.storage, (k) => { at.storage = k; }));
}

export {
  storageEditor,
};
