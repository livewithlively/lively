// admin-ops.ts: 로그 · 실행 중인 세션 · AI 대화 기록(#1313 R39). 셋 다 서버가 지금 어떤 상태이고 무엇을 남기는지를 다루는 관리자 화면이다.
//  ⚠ admin-storage 를 부르는 쪽은 여기뿐이다. 반대로 부르면 순환이 된다.
import { api, el, relTime, toast } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { actions, ask, button, draft, failed, group, item, loading, none, notice, num, paint, row, select, status, tag, toggle, value, type Tone } from './settings-ui.js';
import { storagePanel } from './admin-storage-kit.js';
import { logKeep, logState } from './admin-storage.js';

// 클래식 화면의 [로그]. 새 셸에서는 서버의 상태(크기)와 저장 공간(보관)에 나뉘어 있고, 여기서는 같은 두 조각을 한 화면에 둔다.
function logsEditor(detail, data) {
  const body = el('div') as HTMLElement;
  detail.replaceChildren(sectionHead('로그', ''), body);
  void storagePanel(body, data, [(h, st) => paint(h, group('', null, logState(st))), logKeep]);
}

// 실행 중인 세션(#1059 F b/c). 이 서버의 전 세션을 보고 손으로 회수한다. 관리자만(/api/ui/terminal/admin/sessions).
//  회수(reclaim=1)는 실행만 끝내고 대화와 설정을 남긴다. 세션 주인이 목록에서 다시 연다(지우는 것이 아니다).
//  항상 켜 두는 세션은 곧 다시 켜지므로 단추를 막고, 접속 중이거나 작업 중인 세션은 확인 창에서 한 번 더 말한다.
const SESS: Record<string, readonly [string, Tone]> = { busy: ['작업 중', 'ok'], waiting: ['확인 필요', 'warn'], idle: ['대기 중', ''], exited: ['종료됨', ''], offline: ['연결 끊김', ''] };
const SESS_AI: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode', grok: 'Grok', antigravity: 'Antigravity', shell: '셸' };
function sessionsAdminEditor(detail, data) {
  const list = el('div') as HTMLElement;
  detail.replaceChildren(sectionHead('세션', ''), list);
  const who = (id: string): string => (data.members || []).find((x) => x.id === id)?.display_name || id || '알 수 없음';
  const folder = (d: string): string => { const p = String(d || '').split('/').filter(Boolean); return p.length > 2 ? '…/' + p.slice(-2).join('/') : d || ''; };
  const load = async (): Promise<void> => {
    if (!list.childNodes.length) list.replaceChildren(loading());
    let l: any[];
    try { l = (await api('/api/ui/terminal/admin/sessions'))?.sessions || []; }
    catch (e) { list.replaceChildren(failed(e, '실행 중인 세션을 불러오지 못했습니다', () => void load())); return; }
    draw(l);
  };
  const line = (s: any): HTMLElement => {
    const [state, tone] = SESS[s.agentState] || SESS.offline, name = s.title || s.label || '이름 없는 세션', inUse = s.attached || s.agentState === 'busy' || s.agentState === 'waiting';
    const reclaim = async (): Promise<void> => {
      if (!await ask({ title: `${name} 세션을 회수할까요?`, yes: '회수', danger: true, body: [el('p', { text: '실행만 멈추고 대화와 설정은 남습니다. 세션 주인이 다시 열 수 있습니다.' }), inUse ? el('p', { text: '지금 사용 중이라 진행하던 작업이 끊깁니다.' }) : null] })) return;
      await api('/api/ui/terminal/sessions/' + encodeURIComponent(s.id) + '?reclaim=1', { method: 'DELETE' });
      toast('회수했습니다.'); await load();
    };
    const at = s.lastActive ? relTime(new Date(Number(s.lastActive) * 1000).toISOString()) : '활동 기록 없음';
    return item({ name, cls: 'st-x-e-w', sub: [who(s.owner), SESS_AI[s.harness || 'shell'] || s.harness, at, s.projectId ? '프로젝트 #' + s.projectId : '', folder(s.dir)].filter(Boolean).join(' · '),
      right: [s.managed ? tag('항상 켬') : null, s.attached ? tag('접속 중') : null, status(state, tone), button('회수', reclaim, '', { disabled: !data.canEdit || !!s.managed, label: name + ' 회수' })] });
  };
  const draw = (l: any[]): void => {
    //  건드리면 안 되는 것(작업 중 · 확인 필요)이 위, 그 안에서 최근 순서.
    const rank = Object.keys(SESS), at = (s: any): number => { const i = rank.indexOf(s.agentState); return i < 0 ? 9 : i; };
    const sorted = [...l].sort((a, b) => at(a) - at(b) || (Number(b.lastActive) || 0) - (Number(a.lastActive) || 0)), n = (k: string): number => l.filter((s) => s[k]).length;
    paint(list, group('', { foot: l.length ? value(`모두 ${l.length}개 · 접속 중 ${n('attached')}개 · 항상 켬 ${n('managed')}개${n('managed') ? '. 항상 켜 두는 세션은 회수해도 다시 켜져 회수할 수 없습니다.' : ''}`, 'mut') : null }, sorted.length ? sorted.map(line) : none('실행 중인 세션이 없습니다')));
    actions(detail, button('새로고침', () => load()));
  };
  void load();
}

// 대화 모으기(#905 C1) — 구성원의 AI 대화를 서버에 저장하는 규칙. runtimeConfig.session_share 를 읽고 POST 로 저장한다.
//  대화 전문이 남는 설정이라 «무엇이 저장되는지» 를 이름 옆 ? 에서 바로 읽을 수 있게 한다.
function sessionShareEditor(detail, data) {
  const head = sectionHead('AI 대화 기록', '');
  if (!data.runtimeConfig) { detail.replaceChildren(head, notice('', '관리자만 볼 수 있습니다.')); return; }
  const off = !data.canEdit;
  // 화면 폴백 기본값 — 서버 DEFAULT_SESSION_SHARE(src/sessions/session-share.ts #1752)와 같은 값이어야 한다(어긋나면 화면이 거짓말).
  const DEF = { enabled: true, harnesses: ['claude', 'codex', 'cursor'], scope: 'main', store: 'slim', retention_days: 0, view_policy: 'attach', resume_policy: 'owner' };
  const ss = { ...DEF, ...(data.runtimeConfig.session_share || {}) };
  const d = draft(detail, {
    enabled: ss.enabled === true, harnesses: Array.isArray(ss.harnesses) ? [...ss.harnesses] : DEF.harnesses,
    scope: ss.scope, store: ss.store, view_policy: ss.view_policy, days: String(ss.retention_days ?? 0),
  }, {
    // 도구 0개로 켜기 = 무의미(서버가 조용히 기본값으로 되돌린다). 까닭을 말하고 막는다.
    check: (v) => (v.enabled && !v.harnesses.length ? '대화를 저장할 AI를 하나 이상 켜 주세요.' : null),
    save: async (_p, v) => {
      const { days, ...rest } = v;
      const r: any = await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ session_share: { ...rest, retention_days: Math.max(0, Math.min(3650, Math.floor(Number(days) || 0))) } }) });
      if (r && r.runtimeConfig) data.runtimeConfig = r.runtimeConfig;
    },
    redraw: () => draw(),
  });
  const AI: Array<[string, string]> = [['claude', 'Claude Code'], ['codex', 'Codex'], ['cursor', 'Cursor']];
  const draw = () => {
    const v = d.cur;
    paint(detail, head,
      group('대화 모으기', null,
        row('구성원의 AI 대화 저장', { help: '대화 전문을 서버에 저장합니다. 컴퓨터가 꺼져 있어도 읽고 이어받을 수 있습니다. 구성원이 다음에 여는 AI부터 적용됩니다.' },
          toggle(v.enabled, (on) => { d.set({ enabled: on }); draw(); }, { disabled: off })),
        AI.map(([k, name]) => row(name, null, toggle(v.harnesses.includes(k), (on) => { d.set({ harnesses: on ? [...d.cur.harnesses, k] : d.cur.harnesses.filter((x) => x !== k) }); }, { disabled: off || !v.enabled })))),
      group('저장 방식', null,
        row('범위', null, select([['main', '주 대화만'], ['tree', '서브에이전트 대화까지']], v.scope, (x) => d.set({ scope: x }), { disabled: off })),
        row('내용', { help: '본문만 고르면 도구가 돌려준 결과와 토큰 통계를 빼고 저장해 용량이 작습니다.' }, select([['slim', '본문만'], ['raw', '원본 그대로']], v.store, (x) => d.set({ store: x }), { disabled: off })),
        row('보관 기간', { help: '0이면 계속 보관합니다. 기간을 정하면 그보다 오래 쓰지 않은 대화를 자동으로 지웁니다.' }, num(v.days, (x) => d.set({ days: x }), { unit: '일', max: 3650, disabled: off })),
        row('볼 수 있는 사람', null, select([['attach', '세션에 들어올 수 있는 사람'], ['owner', '세션을 연 사람만']], v.view_policy, (x) => d.set({ view_policy: x }), { disabled: off }))));
  };
  draw();
}

export {
  logsEditor,
  sessionsAdminEditor,
  sessionShareEditor,
};
