// admin-audit-org.ts: 사용 기록의 관리 변경(#549 · #6702). 누가 언제 무엇을 어디서 바꿨고, 앞뒤 값이 무엇인가.
//  읽기 전용. 서버는 /api/ui/org/audit(org_audit_list, org_content_audit). 비밀값은 저장할 때 가려져 온다.
import { el } from './core.js';
import { button, dialog, group, mono, none, row, select, table, tag, value, when, type Kid } from './settings-ui.js';
import { audExportCsv, auditView, audPeriod, audPeriodQs } from './admin-audit-common.js';

//  이 화면은 늘 전체 기간을 봤다. 처음값을 그대로 둔다(#1309).
const ST: any = { scope: 'admin', entity: '', actor_kind: '', channel: '', op: '', period: 'all', from: '', to: '', at: 0 };
const KEYS = ['entity', 'actor_kind', 'channel', 'op'] as const;

const ENTITY: Record<string, string> = {
  org_member: '구성원', auth_token: '토큰', org_profile: '조직 프로필', org_section: 'AI 주입 문구', org_runtime_config: '런타임 설정',
  org_connector: '자료 가져오기(레거시)', org_collector: '수집기', org_collector_preset: '수집기 기본값', org_classifier: '분류기', org_manager: '관리기',
  org_mcp_server: '외부 도구 서버(MCP)', org_hook: '커스텀 훅', org_tool: 'AI 도구', org_harness_asset: '스킬·에이전트·커맨드', org_asset_pref: '스킬 배정',
  org_db_source: '데이터베이스 연결', org_db_table_policy: '데이터베이스 표 규칙', org_db_column_mask: '데이터베이스 가림 규칙', org_transfer: '워크스페이스 옮기기',
  agent_account: '에이전트의 외부 앱 계정', agent_git_credential: '에이전트의 코드 저장소 로그인',
  //  아래는 [모든 항목]에서만 나온다.
  knowledge: '지식', project: '프로젝트', project_list: '프로젝트 리스트', project_folder: '프로젝트 폴더', task: '태스크', category: '카테고리', category_group: '카테고리 묶음', source: '자료',
  org_app: '앱', app_archive: '앱 보관본', app_folder_archive: '앱 폴더 보관본', team: '팀', org_cron: '예약 작업', collect_unit: '수집 단위', record_scope: '기록 범위',
  oauth_client: '로그인 연결 앱', org_db_unmask_grant: '원본 열람 권한', org_db_subject_key: '조회 대상 식별 항목', org_harness_rule: 'AI 도구 규칙', org_ingest_policy: '수집 규칙',
};
// revoke 는 auth_token 만 쓴다(org/store.ts). 그래서 접속 해제로 못박는다. 원본 열람 권한 철회는 update 로 남아 섞이지 않는다(#859).
const OP: Record<string, string> = {
  insert: '생성', update: '수정', delete: '삭제', revoke: '접속 해제', expire: '만료 처리', mint: '발급', reorder: '순서변경',
  export: '내보내기', import_plan: '가져오기 미리보기', import_apply: '가져오기 적용', import_undo: '가져오기 되돌리기',
  create: '생성', upsert: '저장', restore: '되살리기', move: '이동', archive: '보관', unarchive: '보관 해제', trash: '휴지통으로 이동', untrash: '휴지통에서 꺼내기', purge: '완전 삭제',
  set_members: '구성원 지정', set_visibility: '공개 범위 변경', set_searchable: '검색 여부 변경', set_wiki: '위키 여부 변경', set_title: '제목 변경', set_status: '상태 변경', set_list: '리스트 이동', set_folder: '폴더 이동',
  link_knowledge: '지식 연결', unlink_knowledge: '지식 연결 해제', link_category: '카테고리 연결', unlink_category: '카테고리 연결 해제', link_source: '자료 연결', unlink_source: '자료 연결 해제',
};
const CHANNEL: Record<string, string> = { mcp: '에이전트(MCP)', web: '웹 관리탭', connector: '자료 수집기', cli: 'CLI', migration: '마이그레이션', unknown: '확인 안 됨' };
const KIND: Record<string, string> = { human: '사람', ai: 'AI', system: '시스템', connector: '자료 수집기', unknown: '확인 안 됨' };

function qs(): URLSearchParams {
  const q = new URLSearchParams({ scope: ST.scope }), { since, until } = audPeriodQs(ST);
  for (const k of KEYS) if (ST[k]) q.set(k, ST[k]);
  if (since) q.set('since', since);
  if (until) q.set('until', until);
  return q;
}
// 바뀐 최상위 칸만(값은 JSON 으로 견준다). 생성은 이후만, 삭제는 이전만 있다.
function diff(before: any, after: any): Array<{ key: string; was: Kid; now: Kid }> {
  const b = before && typeof before === 'object' ? before : {}, a = after && typeof after === 'object' ? after : {};
  const show = (v: any): Kid => {
    if (v === undefined || v === null || v === '') return value('없음', 'mut');
    const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1), max = typeof v === 'string' ? 400 : 600;
    return el('div', { class: 'st-mono st-x-e-v', text: s.length > max ? s.slice(0, max) + '…' : s }) as HTMLElement;
  };
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].sort().filter((k) => JSON.stringify(b[k] ?? null) !== JSON.stringify(a[k] ?? null))
    .map((k) => ({ key: k, was: show(b[k]), now: k in a ? show(a[k]) : value('지워짐', 'mut') }));
}
const what = (c: any): string => ENTITY[c.entity] || String(c.entity);
const act = (c: any): string => OP[c.op] || String(c.op);
const known = (c: any): string => c.actor_display || c.actor || '';
const who = (c: any): Kid => {
  const k = c.actor_kind && c.actor_kind !== 'unknown' ? KIND[c.actor_kind] || c.actor_kind : '';
  return known(c) ? el('span', {}, known(c), k ? [' ', tag(k)] : null) as HTMLElement : value(k || '확인 안 됨', 'mut');
};
function openChange(c: any): void {
  const d = diff(c.before, c.after);
  dialog({ kind: 'side', title: `${what(c)} ${act(c)}`, body: [
    group('', null, row('시각', null, value(new Date(c.at).toLocaleString('ko-KR'))), row('누가', null, value(who(c))), row('경로', null, value(CHANNEL[c.channel] || c.channel || '확인 안 됨')),
      c.entity_key ? row('식별값', null, mono(String(c.entity_key))) : null),
    group('바뀐 내용', null, d.length ? table([{ name: '항목', cell: (r) => mono(r.key) }, { name: '이전', cell: (r) => r.was }, { name: '이후', cell: (r) => r.now }], d) : none('메타 정보만 갱신'))] });
}

function orgAuditPanel(detail: HTMLElement): void {
  auditView(detail, {
    key: 'org', what: '관리 변경', state: ST, path: '/api/ui/org/audit', qs, csv: () => audExportCsv('org', qs()),
    bar: (r, change) => {
      const pick = (k: (typeof KEYS)[number], all: string, label: string, l: string[] | undefined, names: Record<string, string>): HTMLElement =>
        select([['', all], ...(l || (ST[k] ? [ST[k]] : [])).map((v) => [v, names[v] || v] as const)], ST[k], (v) => { ST[k] = v; change(); }, { label });
      return [...audPeriod(ST, change),
        select([['admin', '관리 항목만'], ['all', '모든 항목']], ST.scope, (v) => { ST.scope = v; change(); }, { label: '기록 범위' }),
        pick('entity', '모든 종류', '종류', r?.entityOptions, ENTITY), pick('actor_kind', '사람과 AI 모두', '바꾼 주체', r?.actorKindOptions, KIND),
        pick('channel', '모든 경로', '경로', r?.channelOptions, CHANNEL), pick('op', '모든 작업', '작업', r?.opOptions, OP),
        KEYS.some((k) => ST[k]) ? button('조건 지우기', () => { for (const k of KEYS) ST[k] = ''; change(); }, 'link') : null];
    },
    body: (r, page) => [group('', null, table([
      { name: '시각', cell: (c: any) => when(c.at) }, { name: '무엇을', cell: (c: any) => el('span', {}, what(c), c.entity_key ? [' ', el('span', { class: 'st-mono st-x-e-k', title: c.entity_key, text: c.entity_key })] : null) as HTMLElement },
      { name: '작업', cell: act }, { name: '누가', cell: who }, { name: '경로', cell: (c: any) => CHANNEL[c.channel] || c.channel || '확인 안 됨' },
    ], r.rows || [], { open: openChange, name: (c: any) => `${what(c)} ${act(c)}`, empty: '이 조건에 맞는 변경이 없습니다' }), page(Number(r.total) || 0))],
  });
}

export { orgAuditPanel };
