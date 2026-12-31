// cron-fields.ts: 예약이 하는 일과 그 일마다 채우는 칸의 이름(#6702). 자동화 화면(admin-automation.ts)이 쓴다.
//  무엇을 할 수 있고 어떤 칸이 있는지는 서버가 정한다(src/scheduler/registry.ts 의 CRON_ACTIONS). 여기는 그것을 부르는 말뿐이다.
//  이 표에 없는 일이나 칸이 서버에 생겨도 화면에서 빠지지 않는다. 서버가 준 이름과 설명이 그대로 선다.
export interface CronParam { name: string; label: string; kind: string; choices?: string[]; hint?: string }
export interface CronAction {
  key: string; label: string; params?: CronParam[]; system?: boolean;
  /** 새로 만들 수 있는 종류인가. replaced 는 다른 종류로 바뀐 까닭과 대신 쓸 것이다. */
  creatable?: boolean; replaced?: { by: string; why: string };
}

/** 고르는 순서이기도 하다. 자주 쓰는 것이 앞이다. */
const ACTION: Record<string, string> = {
  agent_headless: '새 세션에서 AI 작업 실행',
  connector_sync: '외부 자료 가져오기',
  distill_sources_headless: '자료에서 지식 만들기',
  classify_knowledge_headless: '지식에 카테고리 붙이기',
  connector_push: '바뀐 내용을 외부 앱으로 보내기',
  wiki_push: '위키를 노션으로 보내기',
  refresh_repo: '저장소 다시 읽기',
  eval_domain_debt: '설계와 코드 비교',
  map_unmapped_headless: '분류 안 된 코드 정리',
  project_gc: '자동 생성 프로젝트 정리',
  app_server_job: '앱의 정기 작업',
  agent_routine: '에이전트 반복 일정',
  metric_measure: '지표 계산',
  //  아래는 예약해 둔 것이 있을 때만 보인다. 항상 켜 둔 AI 에 지시를 넣던 종류는 새로 만들지 않고, 나머지는 라이블리가 직접 돌린다.
  agent_inject: '항상 켜 둔 AI에게 지시 보내기',
  distill_sources: '자료에서 지식 만들기 (항상 켜 둔 AI)',
  classify_knowledge: '지식에 카테고리 붙이기 (항상 켜 둔 AI)',
  bootstrap_is: '코드 분류 처음 만들기 (항상 켜 둔 AI)',
  run_managers: '지식 점검',
  refresh_all: '모든 저장소 다시 읽기',
  refresh_bases: '작업용 저장소 최신으로 맞추기',
  map_unmapped: '분류 안 된 코드 정리 (항상 켜 둔 AI)',
  ensure_managed_sessions: '항상 켜 두는 AI 확인',
  preview_reconcile: '안 쓰는 미리보기 끄기',
  wikilink_sweep: '지식 사이의 링크 맞추기',
  run_canary: '외부 연결 점검',
  derive_activity_touches: '작업 기록과 코드 연결',
  node_action: '컴퓨터 정리 작업',
};
const ORDER = Object.keys(ACTION);
export const actionName = (key: string, label?: string): string => ACTION[key] || label || key;
export const byUse = (a: CronAction, b: CronAction): number => (ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99);

/** 다른 화면이나 앱이 만드는 예약. 여기서는 만들거나 고칠 수 없다(서버가 받지 않는다). */
export const MADE_ELSEWHERE: Record<string, { say: string; make: string }> = {
  agent_routine: { say: '에이전트 화면에서 정한 일정입니다. 바꾸거나 멈추는 것도 그 화면에서 합니다.', make: '에이전트 반복 일정은 에이전트 화면에서 만듭니다.' },
  app_server_job: { say: '앱을 설치할 때 함께 만들어진 작업입니다. 여기서는 보기만 합니다.', make: '앱의 정기 작업은 앱을 설치하면 자동으로 만들어집니다.' },
  metric_measure: { say: '지표의 계산법을 정할 때 함께 만들어진 작업입니다. 여기서는 보기만 합니다.', make: '지표 계산은 지표의 계산법을 정하면 자동으로 만들어집니다.' },
};

export interface FieldWord {
  name: string; help?: string;
  /** 비워 둔 것을 부르는 말(고르는 칸) 또는 빈 칸에 흐리게 보일 글(적는 칸). */
  empty?: string;
  /** 숫자 칸의 단위. 있으면 숫자 칸으로 그린다. */
  unit?: string;
  /** 숫자 칸에 적을 수 있는 가장 작은 수와 가장 큰 수. */
  min?: number; max?: number;
  /** 비우면 실행이 반드시 실패하는 칸. 그때 알리는 말. */
  must?: string;
}
const RULE = '수집 · 증류 앱에서 만든 규칙 가운데 고릅니다.';
const MODEL = '프로그램이 자동이면 Claude Code로 실행될 때만 적용됩니다.';
//  «일.칸» 이 먼저고 없으면 «칸».
const FIELD: Record<string, FieldWord> = {
  'agent_inject.session': { name: '보낼 AI', empty: '고르기', must: '보낼 AI를 골라 주세요.', help: '[항상 켜 두는 AI]에 등록한 AI입니다.' },
  'bootstrap_is.session': { name: '맡길 AI', empty: '고르기', must: '맡길 AI를 골라 주세요.', help: '[항상 켜 두는 AI]에 등록한 AI입니다.' },
  'map_unmapped.session': { name: '맡길 AI', empty: '고르기', must: '맡길 AI를 골라 주세요.', help: '[항상 켜 두는 AI]에 등록한 AI입니다.' },
  session: { name: '맡길 AI', empty: '고르기', help: '[항상 켜 두는 AI]에 등록한 AI입니다.' },
  'agent_headless.prompt': { name: '지시 내용', must: '지시 내용을 적어 주세요.', help: '실행할 때마다 새 대화로 시작합니다. 앞선 대화를 모르므로 필요한 내용을 모두 적습니다.' },
  'agent_inject.prompt': { name: '지시 내용', must: '지시 내용을 적어 주세요.', help: '줄바꿈은 빈칸으로 바뀌어 전달됩니다. 한 문단으로 적는 것이 좋습니다.' },
  'map_unmapped_headless.prompt': { name: '분류 지시', empty: '비우면 기본 지시를 씁니다', help: '분류할 코드가 없으면 실행하지 않습니다.' },
  'classify_knowledge_headless.prompt': { name: '분류 지시', empty: '비우면 기본 지시를 씁니다', help: '분류할 지식이 없으면 실행하지 않습니다.' },
  prompt: { name: '지시 바꾸기', empty: '비우면 규칙의 지시를 그대로 씁니다', help: '적으면 정리하는 기준과 형식만 바뀝니다. 규칙이 맡은 자료의 범위는 그대로입니다.' },
  'run_managers.requester': { name: '누구 계정으로', empty: '정하지 않음', help: '지식끼리 어긋나는지, 지식과 코드가 맞는지 AI가 판정할 때만 씁니다. 고른 사람의 권한으로 실행하고, AI는 그 사람의 계정과 워크스페이스 계정을 씁니다.' },
  'agent_headless.requester': { name: '누구 권한으로', empty: '저장하는 사람', help: '이 사람의 권한으로 읽고 씁니다. AI 사용량은 이 사람의 계정에서 먼저 쓰고, 한도나 로그인 때문에 멈추면 맡은 에이전트에 할당된 계정과 워크스페이스 계정으로 이어서 실행합니다.' },
  'distill_sources_headless.requester': { name: '누구 계정으로', empty: '정하지 않음', help: '고른 사람의 권한으로 실행하고, AI는 그 사람의 계정과 워크스페이스 계정을 씁니다. 규칙에 정한 사람이 있으면 그 사람이 먼저입니다. 둘 다 없으면 자료 정리 담당, 그다음은 예약을 만든 사람으로 실행합니다.' },
  requester: { name: '누구 계정으로', empty: '정하지 않음', help: '고른 사람의 권한으로 실행하고, AI는 그 사람의 계정과 워크스페이스 계정을 씁니다. 비우면 자료 정리 담당, 그다음은 예약을 만든 사람으로 실행합니다.' },
  'agent_headless.agent_key': { name: '맡을 에이전트', empty: '정하지 않음', must: '이 예약을 맡을 에이전트를 골라 주세요.', help: '고른 에이전트의 역할과 일하는 방식으로 실행하고, 실행 기록이 그 에이전트의 화면에 남습니다. 그 에이전트를 멈추면 이 예약도 실행하지 않습니다.' },
  'map_unmapped_headless.agent_key': { name: '맡을 에이전트', empty: '정하지 않음', must: '이 예약을 맡을 에이전트를 골라 주세요.', help: '고른 에이전트의 역할과 일하는 방식으로 실행하고, 실행 기록이 그 에이전트의 화면에 남습니다. 권한은 [누구 계정으로]에서 고른 사람의 것입니다. 그 에이전트를 멈추면 이 예약도 실행하지 않습니다.' },
  'agent_headless.timeout_min': { name: '시간 상한', unit: '분', min: 1, max: 360, help: '한 번 실행할 때 이 시간을 넘으면 멈추고 실패로 기록합니다. 360분까지 정할 수 있습니다. 비우면 60분입니다.' },
  'agent_headless.active_window': { name: '실행 기간', help: '이 기간에만 정해진 때에 실행합니다. 시각은 지금 쓰는 컴퓨터의 시간대입니다. 비우면 제한하지 않습니다.' },
  'agent_headless.exceptions': { name: '실행 제외일', empty: '예: 2027-01-01, 2027-02-06', help: '워크스페이스 시간대로 이 날짜에는 실행하지 않습니다. 쉼표로 나눠 100일까지 적습니다.' },
  'agent_headless.daily_limit': { name: '하루 상한(회)', empty: '제한 없음', help: '최근 24시간에 이만큼 실행했으면 다음 차례를 건너뜁니다. 300회까지 정할 수 있습니다.' },
  'agent_headless.repo': { name: '코드 저장소', empty: '없음', help: '고르면 그 저장소의 코드를 받아 둔 폴더에서 시작합니다. 없으면 빈 폴더에서 시작합니다.' },
  'map_unmapped_headless.repo': { name: '저장소', empty: '정하지 않음 (context-ontology)' },
  'map_unmapped.repo': { name: '저장소', empty: '정하지 않음 (context-ontology)' },
  'bootstrap_is.repo': { name: '저장소', empty: '고르기', must: '저장소를 골라 주세요.', help: '코드를 받아 둔 저장소여야 합니다. 받은 적이 없으면 [저장소 다시 읽기]를 먼저 실행합니다.' },
  'refresh_repo.repo': { name: '저장소', empty: '고르기', must: '저장소를 골라 주세요.' },
  repo: { name: '저장소', empty: '고르기' },
  'agent_headless.node': { name: '컴퓨터', empty: '자동', help: '내 컴퓨터는 나만 고를 수 있고 내 계정으로 실행합니다. 공유 컴퓨터에는 내 AI 로그인이 있어야 합니다. 컴퓨터를 고르면 프로그램도 골라야 합니다.' },
  'node_action.node': { name: '컴퓨터' },
  node: { name: '컴퓨터', empty: '자동', help: '자동이면 메모리에 여유가 많은 컴퓨터를 고릅니다. 고른 컴퓨터가 꺼져 있으면 켜질 때까지 기다립니다.' },
  harness: { name: '프로그램', empty: '자동', help: '자동이면 쓸 수 있는 AI 계정에 맞춰 고릅니다.' },
  model: { name: '모델', empty: 'AI 설정 그대로', help: MODEL },
  effort: { name: '생각할 정도', empty: 'AI 설정 그대로', help: MODEL },
  'connector_sync.system': { name: '가져올 서비스', empty: '연결된 서비스 모두', help: '무엇을 가져올지는 수집기 설정에서 정합니다.' },
  'connector_push.system': { name: '보낼 서비스', empty: '연결된 서비스 모두', help: '지금은 ClickUp으로만 보낼 수 있습니다.' },
  'distill_sources.distiller': { name: '정리 규칙', empty: '모든 규칙', help: RULE + ' 모든 규칙이면 밀린 자료가 있는 규칙을 한 번에 하나씩 실행합니다.' },
  distiller: { name: '정리 규칙', empty: '모든 규칙', help: RULE + ' 모든 규칙이면 켜 둔 규칙을 모두 실행합니다.' },
  classifier: { name: '카테고리 규칙', empty: '모든 규칙', help: RULE + ' 켜 둔 규칙이 없으면 카테고리가 없는 지식 전부를 기본 기준으로 분류합니다.' },
  manager: { name: '점검 규칙', empty: '모든 규칙', help: RULE + ' 모든 규칙이면 켜 둔 규칙을 차례로 실행합니다.' },
  mode: { name: '실행 방식' },
  empty_days: { name: '기록 없는 초안', unit: '일', help: '이 기간 동안 아무도 손대지 않은 초안을 닫고 휴지통으로 보냅니다. 이름을 고쳐 둔 초안은 닫기만 합니다.' },
  idle_days: { name: '기록 있는 프로젝트', unit: '일', help: '이 기간 동안 활동이 없으면 닫습니다. 휴지통으로 보내지는 않습니다.' },
  batch_trash: { name: '한 번에 휴지통으로 보낼 수', unit: '개' },
  batch_close: { name: '한 번에 닫을 수', unit: '개' },
  batch_children: { name: '한 번에 정리할 하위 작업 수', unit: '개', help: '모자라면 그 프로젝트는 다음 차례로 넘깁니다.' },
  cap: { name: '멈출 기준', unit: '개', help: '정리할 것이 이보다 많으면 그 단계를 실행하지 않고 알립니다.' },
  app_id: { name: '앱' }, route: { name: '기능' },
  run_as: { name: '누구 권한으로', empty: '앱 책임자', help: '정하지 않았으면 앱 책임자, 설치한 사람, 예약을 만든 사람 순서입니다.' },
  agent_key: { name: '에이전트' }, routine: { name: '반복할 일' }, action_key: { name: '작업' },
};
export function fieldWord(action: string, p: CronParam): FieldWord {
  return FIELD[action + '.' + p.name] || FIELD[p.name] || { name: p.label, help: p.hint, empty: p.kind === 'select' ? '기본' : '' };
}
/** 서버가 설명에 적어 둔 기본값(«기본 7.»). 숫자 칸을 비웠을 때 무엇이 쓰이는지 보인다. */
export const defaultOf = (p: CronParam): string => /기본 (\d+)/.exec(p.hint || '')?.[1] || '';

/** 반복 예약에만 거는 칸. 일이 아니라 실행 시각과 함께 보인다. */
export const JOB_RULES: readonly string[] = ['active_window', 'exceptions', 'daily_limit'];
/** 기간과 날짜 목록은 화면에서 글자로 다루고 보낼 때 서버의 모양으로 되돌린다. */
export const paramText = (p: CronParam | undefined, v: unknown): unknown =>
  (p?.kind === 'dates' && Array.isArray(v) ? v.join(', ') : p?.kind === 'window' && v ? JSON.stringify(v) : v);
export const paramValue = (p: CronParam | undefined, text: string): unknown =>
  (p?.kind === 'dates' ? text.split(/[,\s]+/).filter(Boolean) : p?.kind === 'window' ? JSON.parse(text) : text);
const isDay = (d: string): boolean => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
/** 저장하기 전에 알리는 말. 맞으면 없다. */
export function jobRuleIssue(params: Record<string, string>): string | null {
  const { start, end } = params.active_window ? JSON.parse(params.active_window) : {} as { start?: string; end?: string };
  if (start && end && Date.parse(start) >= Date.parse(end)) return '실행 기간의 종료는 시작보다 늦어야 합니다.';
  const days = (params.exceptions || '').split(/[,\s]+/).filter(Boolean);
  if (days.length > 100 || new Set(days).size !== days.length || !days.every(isDay)) return '실행 제외일의 날짜를 확인해 주세요. 예: 2027-01-01, 2027-02-06';
  const limit = params.daily_limit;
  return limit && !(/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 300) ? '하루 상한은 1회에서 300회 사이로 적어 주세요.' : null;
}

/** 값을 부르는 말. 모르는 값은 그대로 보인다. */
const CHOICE: Record<string, Record<string, string>> = {
  mode: { report: '무엇을 정리할지 미리 확인만', on: '실제로 정리' },
  harness: { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', cursor: 'Cursor', grok: 'Grok Build', shell: '셸 (AI 없음)' },
  effort: { low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대', ultra: '최대보다 깊게' },
};
export const choiceName = (field: string, v: string, empty = ''): string => (v ? CHOICE[field]?.[v] || v : empty);
