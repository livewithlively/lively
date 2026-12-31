// 대화와 업무의 실행, 재시도, 이전 구간은 같은 원본에서 본다. 서버가 허용한 요약만 그린다.
import { api, el } from './core.js';
import { effortKo } from './lib/effort.js';
import { button, dialog, fold, group, loading, none, notice, row, value } from './settings-ui.js';
import { receiptSummary, receiptDetails, type Receipt } from './run-receipt.js';
import { sessionLink } from './sessions-kit.js';

import { openRunPreview } from './run-preview.js';

interface Applied extends Receipt {
  harness?: string;
  carried?: boolean;
  configuredModel?: string;
  reportedModel?: string;
  effort?: string;
  location?: 'workspace' | 'node';
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  timeoutSec?: number;
  allowedTools?: number;
  applied?: Record<string, number>;
}
interface Span {
  started_at?: string;
  ended_at?: string;
  identity?: string;
  revision?: string;
  settings?: Applied;
}
interface Segment extends Span {
  n: number;
  harness?: string;
  account?: string | null;
  reason: string;
}
interface Run extends Span {
  run: string;
  parent?: string;
  state: string;
  delivery?: 'accepted' | 'delivered' | 'received';
  closed?: string;
  invocation?: string | null;
  authority?: string | null;
  source: string;
  agent?: string;
  /** 담당의 지금 이름. 없어진 담당이면 오지 않는다. */
  agent_name?: string;
  supplements?: number;
  approvals?: number;
  /** 이 실행이 이루어진 대화. 서버가 본인이 열 수 있다고 판단한 경우에만 온다. */
  open_session?: string;
  segments: Segment[];
}
type Scope = { session: string } | { agent: string; run?: string } | { run: string };
const stateNames = new Map(Object.entries({
  queued: '대기', starting: '시작 중', running: '실행 중', finishing: '마무리 중', idle: '대기',
  waiting: '응답 대기', resuming: '재개 중', stopping: '중지 중', delivered: '전달 완료',
  failed: '실패', interrupted: '중단', cancelled: '취소', done: '완료', finished: '완료',
}));
const sourceNames = new Map(Object.entries({
  web: '웹 대화', cli: '터미널', local: '내 컴퓨터', project: '프로젝트', onboarding: '첫 설정',
  message: '메신저', messenger: '메신저', manual: '직접 실행', schedule: '예약', event: '앱 사건',
  app_call: '앱 요청', request: '업무 요청', delegate: '위탁', collect: '수집', system: '자동 확인',
}));
const authorityNames = new Map(Object.entries({
  schedule: '예약 설정', manual: '직접 실행', message: '메신저 연결', event: '앱 사건', app_call: '앱 요청', member: '구성원',
}));
// 끝났다는 보고를 받지 못하고 닫은 실행이다. 완료나 실패로 적지 않고 까닭을 보인다.
const closedNames = new Map(Object.entries({
  stopped: '사용자가 답변을 멈췄습니다.', next_request: '끝났다는 보고 없이 다음 요청을 받았습니다.',
  quiet: '끝났다는 보고 없이 AI가 다음 입력을 기다리고 있었습니다.', no_receipt: 'AI가 이 요청을 받았다는 보고가 없었습니다.',
  unsent: '대화에 전달되지 않았습니다.', silent: '내 컴퓨터에서 오던 보고가 끊겼습니다.',
  ended: '끝났다는 보고 없이 대화가 종료됐습니다.',
}));
// Antigravity에는 요청을 받은 때 알리는 훅이 없다. 요청마다 나누어 적을 수 없는 까닭을 보인다.
const noReceipt = (harness?: string) => harness === 'antigravity' ? 'Antigravity는 요청을 받았다는 신호를 보내지 않습니다.' : '';
const reasons = new Map(Object.entries({
  start: '시작', retry: '다시 시도', fork: '세션 복제', restart: '다시 시작', resume: '이어서 실행',
  move: '실행 위치 변경', transfer: '실행 위치 변경', handoff: '담당 변경', switch: '전환', failover: '계정 전환',
}));
const fields = new Map(Object.entries({
  tools: '도구', skills: '스킬', hooks: '훅', commands: '명령', subagents: '하위 에이전트', apps: '앱',
}));
const when = (s?: string) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString('ko-KR') : '';
const counts = (entry?: Applied) => [...fields].map(([key, name]) => {
  const n = entry?.applied?.[key];
  return n != null && Number.isInteger(n) && n >= 0 ? name + ' ' + n + '개' : '';
}).filter(Boolean).join(' · ');

type Details = ReturnType<typeof receiptDetails>;

// 실행기가 값을 돌려준 구간만 실제 사용량을 표시한다. 미수신과 0을 구분한다.
function segmentUsage(s?: Applied) {
  if (!s) return [];
  const amount = (n?: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const tokens = [
    amount(s.tokensIn) && '캐시 제외 입력 ' + s.tokensIn.toLocaleString('ko-KR') + '개',
    amount(s.tokensOut) && '출력 ' + s.tokensOut.toLocaleString('ko-KR') + '개',
  ].filter(Boolean).join(' · ');
  return [
    s.configuredModel ? row('전달한 모델', null, value(s.configuredModel)) : null,
    s.effort ? row('추론 강도', null, value(effortKo(s.effort))) : null,
    s.reportedModel ? row('실행기 보고 모델', null, value(s.reportedModel)) : null,
    tokens ? row('사용 토큰', { wide: true }, value(tokens)) : null,
    amount(s.costUsd) ? row('실행기 보고 비용', null, value(s.costUsd.toLocaleString('ko-KR', { maximumSignificantDigits: 10 }) + '달러')) : null,
  ];
}

function segmentBody(s: Segment, details: Details) {
  const applied = s.settings;
  const summary = counts(applied);
  const delivery = receiptSummary(applied, s.account);
  const sub = [when(s.started_at), when(s.ended_at)].filter(Boolean).join(' ~ ');
  const source = [reasons.get(s.reason) || '실행', s.harness || applied?.harness].filter(Boolean).join(' · ');
  const label = '구간 ' + s.n;
  const status = [
    applied?.carried ? '이전 설정 유지' : '', summary, delivery,
    applied?.location === 'node' ? '연결한 컴퓨터' : applied?.location === 'workspace' ? '웍스 실행기' : '',
    applied?.timeoutSec ? '시간 상한 ' + applied.timeoutSec + '초' : '',
  ].filter(Boolean).join(' · ');
  const usage = segmentUsage(applied);
  return [row(label + ' · ' + source, { sub, wide: true }, value(status || (usage.some(Boolean) ? '' : '설정 기록 없음'))),
    ...usage, details(label, applied)];
}

// 대화로 가면 겹쳐 연 이력 창도 함께 닫는다.
const opened = new Set<() => void>();
function talkLink(id: string) {
  const link = sessionLink(id, { class: 'btn btn-sm btn-ghost' }, '대화 열기');
  link.addEventListener('click', e => { if (e.defaultPrevented) for (const close of [...opened]) close(); });
  return link;
}

function runBody(r: Run, details: Details, here: boolean) {
  const state = r.state !== 'running' ? stateNames.get(r.state) || '상태 미확인'
    : r.delivery === 'accepted' ? '전달 대기' : r.delivery === 'delivered' ? '지시 전달' : '실행 중';
  const kind = sourceNames.get(r.source) || '실행';
  const scheduled = r.authority === 'schedule' || (!r.authority && r.source === 'schedule');
  const started = r.invocation === 'manual' ? '지금 실행' : r.invocation === 'schedule' ? '예약 시각' : '';
  const authority = authorityNames.get(r.authority || '');
  const identity = r.identity === 'member' ? '구성원' : r.identity === 'agent' ? '에이전트' : '';
  const allowed = r.settings?.allowedTools;
  return fold([kind, scheduled ? started : '', r.agent_name || r.agent, r.run].filter(Boolean).join(' · '), [state, when(r.started_at)].filter(Boolean).join(' · '),
    () => group('', null,
      r.open_session && !here ? row('대화', null, talkLink(r.open_session)) : null,
      r.ended_at ? row('종료', null, value(when(r.ended_at))) : null,
      closedNames.has(r.closed || '') ? row('종료 이유', { wide: true }, value(r.closed === 'no_receipt' && noReceipt(r.segments.at(-1)?.harness)
        ? noReceipt(r.segments.at(-1)?.harness) + ' 결과는 대화에서 확인해 주세요.' : closedNames.get(r.closed!)!)) : null,
      r.source === 'messenger' && /^r[1-9][0-9]{0,15}$/.test(r.run) ? row('슬랙에서 다시 부를 때', null,
        button('실행 전 확인', () => openRunPreview('slack', { slack: { run_id: r.run } }))) : null,
      scheduled || started ? row('시작 방식', null, value(started || '기록 없음')) : null,
      authority ? row('실행 권한', null, value(authority)) : null,
      identity ? row('실행 신원', null, value(identity)) : null,
      r.parent && r.parent !== r.run ? row('이전 실행', null,
        button(r.parent, () => openSessionRuns({ run: r.parent! }), 'link')) : null,
      r.supplements != null ? row('추가 요청', null, value(r.supplements + '건')) : null,
      r.approvals != null ? row('승인', null, value(r.approvals + '건')) : null,
      Number.isInteger(allowed) ? row('허용 도구', null, value(allowed + '개')) : null,
      counts(r.settings) ? row('실행 설정', { wide: true }, value(counts(r.settings))) : null,
      r.segments.some(s => s.settings?.decisions) ? null : details('실행', r.settings),
      r.segments.length ? r.segments.map(s => segmentBody(s, details)) : none('기록된 실행 구간이 없습니다.')));
}

/** 실행 하나나 현재 대화·담당으로 범위를 좁혀도 같은 검사를 거친다. 다음 쪽을 읽기 전에 권한을 다시 확인한다. */
export function openSessionRuns(scope?: Scope, onClose?: () => void, harness?: string): void {
  const controller = new AbortController();
  const win = dialog({ title: '실행 이력', kind: 'side', closed: () => {
    opened.delete(win.close);
    controller.abort();
    onClose?.();
  } });
  opened.add(win.close);
  if (onClose) window.addEventListener('hashchange', () => win.close(), { signal: controller.signal });
  const details = receiptDetails(controller.signal);
  const list: HTMLElement = el('div', {});
  const controls: HTMLElement = el('div', { role: 'status' });
  win.body.replaceChildren(list, controls);
  const limit = 20;
  const seen = new Set<string>();
  let offset = 0;
  async function read() {
    const { signal } = controller;
    const params = new URLSearchParams({ ...scope, limit: String(limit + 1), offset: String(offset) });
    controls.replaceChildren(loading('실행 이력을 불러오는 중'));
    try {
      const data: { runs: Run[] } = await api('/api/ui/session-runs?' + params, { signal, cache: 'no-store' });
      if (signal.aborted) return;
      if (!Array.isArray(data.runs) || data.runs.some(r => !r.run || !Array.isArray(r.segments) ||
        scope && ('agent' in scope && r.agent !== scope.agent || 'run' in scope && r.run !== scope.run))) throw new Error();
      const next = data.runs.slice(0, limit);
      for (const run of next) if (!seen.has(run.run)) {
        list.append(runBody(run, details, !!scope && 'session' in scope));
        seen.add(run.run);
      }
      offset += next.length;
      if (!seen.size) list.append(none(noReceipt(harness) ? noReceipt(harness) + ' 그래서 실행 이력이 남지 않습니다.' : '확인할 수 있는 실행이 없습니다.'));
      controls.replaceChildren();
      if (data.runs.length > limit) controls.append(button('더 보기', read));
    } catch (e) {
      if (signal.aborted) return;
      if ([401, 403, 404].includes(e?.status)) {
        list.replaceChildren();
        controls.replaceChildren(notice('warn', e.status === 403 ? '실행 이력을 볼 권한이 없습니다.'
          : e.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.' : '이 실행을 찾을 수 없습니다.'));
      } else controls.replaceChildren(notice('bad', '실행 이력을 불러오지 못했습니다.'), button('다시 시도', read));
    }
  }
  void read();
}
