// 가져오기(#/connect)와 그 밖의 앱: 지난 세션(#/archive), 휴지통(#/trash), 자동화(#/automation).
//  셸 파일(00-shell.mjs)이 먼저 답하는 경로는 여기서 다시 답하지 못한다. 그런 자리는 구역 머리말에 적어 두었다.
//
//  구역
//   0. 처음 온 사람 띠를 켜고 끄는 값
//   1. 가져오기 첫 화면 (AI, 파일, 쓰던 앱, 코드 저장소, 데이터베이스)
//   2. 가져오기 ▸ 파일 칸 (올리기, 올린 파일 창)
//   3. 가져오기 ▸ 앱 하나의 상세 (모으는 곳, 자료 가져오기, 내 계정으로 직접 사용)
//   4. 지난 세션
//   5. 휴지통
//   6. 자동화
import { runtime } from '../shapes.mjs';

// ══ 0. 처음 온 사람 띠 ═══════════════════════════════════════════════════════════════════
/**
 * 가져오기 화면 맨 위의 「처음 설정」 띠를 세울지. 기본은 끈다(김하늘은 처음 설정을 끝낸 사람이다).
 *  ★ 띠를 세우는 값은 GET /api/ui/me 의 first_run, welcome_done, welcome_pending 이고(apps/builtin/connect/ui/app.ts firstRunOf,
 *    web/v2/main.ts), 그 경로는 셸 파일이 답한다. 이 값은 runtime.firstVisit 으로도 내보내니 셸 파일이 그것을 읽으면 한 곳에서 바뀐다.
 *    여기서는 GET /api/ui/me/welcome(끝냈는지, 올린 파일 수)만 이 값에 맞춘다.
 */
export const FIRST_VISIT = false;

// ── 이 파일에서만 쓰는 예시 값 (world.mjs 에 없는 것. 같은 이야기에 맞춰 지었다) ──────────────────

/** 슬랙에서 고를 수 있는 공개 채널. 앞의 둘이 world.sources 에 나오는 채널이고 지금 모으는 채널이다. */
const SLACK_CHANNELS = [
  { name: '마케팅', members: 4, on: true },
  { name: '매장운영', members: 5, on: true },
  { name: '공지', members: 5, on: false },
  { name: '디자인', members: 3, on: false },
  { name: '잡담', members: 5, on: false },
];
/** 노션에서 모으는 페이지(world.connectors 의 「페이지 14개」). 앞의 둘이 world.sources 에 나오는 페이지다. */
const NOTION_PAGES = ['주간 회의록', '브랜드', '메뉴 개발', '프로모션 일정', '매장 공지', '신입 교육', '거래처 목록', '원두 관리',
  '고객 응대', '위생 점검', '성수점 오픈', '디자인 안내', '인스타그램 계획', '월간 보고'];
/** 구글 드라이브에서 모으는 폴더(world.connectors 의 「폴더 2개」, world.sources 의 gdrive 자리). */
const DRIVE_FOLDERS = ['메뉴', '매장 운영'];

/** 앱 상세의 「쓰기 허용」 상자가 읽는 도구 이름. 제목은 src/org/delivery/http-tool-presets.ts 의 것 그대로다. */
const APP_TOOLS = {
  slack: {
    read: ['슬랙 메시지 검색', '슬랙 채널 목록', '슬랙 사용자 목록', '슬랙 커스텀 이모지 목록', '슬랙 채널 메시지 읽기', '슬랙 스레드 읽기', '슬랙 채널 멤버', '슬랙 메시지 반응(이모지)', '슬랙 파일 정보'],
    write: ['슬랙 메시지 보내기', '슬랙 메시지 예약 발송'],
  },
  google: {
    read: ['구글 드라이브 검색', '구글 드라이브 파일 정보', '구글 드라이브 파일 본문 읽기', '구글 문서 텍스트로 내보내기', '지메일 검색', '지메일 메시지 읽기', '지메일 스레드 읽기', '지메일 라벨 목록', '구글 캘린더 목록', '구글 캘린더 일정 조회'],
    write: [],
  },
};

/** 자동화의 예약이 AI에게 보내는 지시(world.automations[].what 을 지시하는 말로 옮겼다)와 크론식(world 의 when 과 같은 시각). */
const AUTOMATION_PLAN = {
  1: { id: 'weekly-report', cron: '0 17 * * 5', prompt: '이번 주 프로젝트 진행 상황을 정리해서 슬랙 #마케팅 채널에 올려 주세요.', lastMinutesAgo: 3 * 1440 + 17 * 60 + 30, nextMinutesAhead: 3 * 1440 + 6 * 60 + 30 },
  2: { id: 'morning-reviews', cron: '0 9 * * 1-5', prompt: '어제 들어온 고객 후기를 요약해 주세요.', lastMinutesAgo: 90, nextMinutesAhead: 22 * 60 + 30 },
};
/** 수집기가 켜질 때 저절로 생기는 예약. world.pipeline.collectors 와 같은 순서, 같은 간격이다. */
const COLLECTOR_SECONDS = [600, 1800, 3600];
const COLLECTOR_SYSTEMS = ['slack', 'notion', 'google'];
/** 꺼 둔 수집기의 예약. 지메일은 연결만 하고 모으지 않는다(20-knowledge.mjs 의 수집기 4번과 같은 줄이다). */
const GMAIL_JOB = { id: 'collector-4', label: '지메일 받은편지함', seconds: 1800, lastMinutesAgo: 1440 + 4 * 60 };

/** 지난 세션에 설 「치운 세션」. 지난달 일과 이번 달 초의 일이다. */
const PAST_SESSIONS = [
  { id: 'c0ffee01-0a1b-4c2d-8e3f-000000000901', name: '9월 프로모션 결과 정리', project: 102, minutesAgo: 12 * 1440 },
  { id: 'c0ffee01-0a1b-4c2d-8e3f-000000000902', name: '추석 선물 세트 안내문', project: 102, minutesAgo: 19 * 1440 },
  { id: 'c0ffee01-0a1b-4c2d-8e3f-000000000903', name: '가을 메뉴 이름 후보', project: 101, minutesAgo: 8 * 1440 },
  { id: 'c0ffee01-0a1b-4c2d-8e3f-000000000904', name: '9월 게시물 반응 모아 보기', project: 103, minutesAgo: 15 * 1440 },
];

/** 휴지통에 든 것. 지식 둘, 자료 둘(파일 하나와 적어 둔 글 하나), 프로젝트 앱에서 지운 프로젝트 하나. */
const TRASH = {
  knowledge: [
    { key: 'summer-menu-pricing', label: '여름 메뉴 가격 정책', doc_type: 'decision', actor: 'yuna-choi', minutesAgo: 5 * 1440,
      body: '여름 메뉴는 8월 31일에 판매를 마쳤습니다.\n\n- 아이스 음료는 5,500원으로 통일했습니다.\n- 가을 메뉴 가격은 「가을 메뉴 가격 정책」을 봅니다.' },
    { key: 'september-promo-memo', label: '9월 프로모션 메모', doc_type: 'reference', actor: 'haneul-kim', minutesAgo: 9 * 1440,
      body: '9월 프로모션을 준비하며 적어 둔 메모입니다. 결과는 「9월 프로모션 결과 정리」 세션에서 정리했습니다.' },
  ],
  files: [
    { id: 9101, title: '쿠폰_문구_초안.md', path: '초안/쿠폰_문구_초안.md', ext: 'md', bytes: 1536, project: 102, by: 'haneul-kim', minutesAgo: 2 * 1440 },
  ],
  sources: [
    { key: '9102', label: '여름 메뉴 시식 메모', kind: 'note', actor: 'haneul-kim', minutesAgo: 6 * 1440 },
  ],
  projects: [
    { key: '98', label: '여름 메뉴 마감 정리', level: 'project', list: 11, actor: 'haneul-kim', minutesAgo: 20 * 1440 },
  ],
};

export default function routes(world) {
  const me = world.me;
  const at = world.at;
  const ahead = (minutes) => at(-minutes);
  const connectorOf = (key) => world.connectors.find((c) => c.key === key) || {};
  const upload = world.sources.find((s) => s.from === 'upload');

  //  셸 파일이 읽을 수 있게 내보낸다(위 FIRST_VISIT 머리말).
  runtime.firstVisit = FIRST_VISIT;

  // 가짜 게이트웨이가 떠 있는 동안만 기억하는 것(다시 띄우면 처음으로 돌아간다).
  const mem = {
    uploaded: [],                       // 이 화면에서 올린 파일 이름
    slack: { enabled: true, channels: SLACK_CHANNELS.filter((c) => c.on).map((c) => c.name).join(' '), every: 600, since: '' },
    notionOn: true,
    google: { drive: true, gmail: false },
    writeOff: new Set(),                // 쓰기 도구를 꺼 둔 앱
    jobs: null,                         // 자동화의 예약(아래 jobs() 가 처음 부를 때 만든다)
    restored: new Set(),                // 지난 세션에서 홈 목록으로 되돌린 세션
    gone: new Set(),                    // 휴지통에서 되살렸거나 완전히 지운 것('knowledge:<key>' 꼴)
  };

  // ── 가져오기 상세가 쓰는 줄 ──
  /** 수집 단위 한 줄. 꼴: apps/builtin/connect/ui/board-model.ts UnitIn. */
  const unit = (id, app, kind, name, minutesAgo) => ({
    id, app, kind, name, route: 'lively_collector', state: 'active', visibility: 'workspace', access: 'full',
    owner_member: me.id, read_at: at(minutesAgo), read_by: me.id, last_item_at: at(minutesAgo + 3),
    assignee_kind: 'collector', assignee_reason: 'ok', candidate_count: 1, mine: true,
  });
  const lastOf = (i) => world.pipeline.collectors[i]?.last || at(30);
  const minutesAgoOf = (iso) => Math.round((new Date(at(0)).getTime() - new Date(iso).getTime()) / 60000);
  const units = () => [
    ...SLACK_CHANNELS.filter((c) => mem.slack.channels.split(' ').includes(c.name)).map((c, i) => unit(11 + i, 'slack', 'channel', '#' + c.name, minutesAgoOf(lastOf(0)) + i * 7)),
    ...NOTION_PAGES.map((n, i) => unit(21 + i, 'notion', 'page', n, minutesAgoOf(lastOf(1)) + i * 11)),
    ...DRIVE_FOLDERS.map((n, i) => unit(41 + i, 'google', 'folder', n, minutesAgoOf(lastOf(2)) + i * 9)),
  ];
  /** 구성원 토큰으로 모으는 앱(리니어, 깃허브, 피그마 등)의 수집 상태. 아직 연결하지 않았다. 꼴: detail.ts memberTokenCollectCard. */
  const memberCollectOff = () => ({
    app_ready: true, managed: true, enabled: false, collector_id: null, member: null, member_connected: null, me_connected: false,
    scope: {}, needs_scope: false, sync_interval_sec: null, last_run: null,
  });
  const SCOPE_UNITS = { github: ['repos', '저장소', true], gitlab: ['projects', '프로젝트', true], linear: ['teams', '팀', true],
    figma: ['file_keys', '파일', false], clickup: ['include_list_ids', '리스트', true], zotero: ['libraries', '라이브러리', true] };
  const slackState = () => ({
    search: { enabled: mem.slack.enabled, collector_id: 1, member: mem.slack.enabled ? me.id : null, member_connected: mem.slack.enabled ? true : null },
    bot: { enabled: false, collector_id: null, available: false, team_ids: [] },
    me_connected: true, channels: mem.slack.channels, sync_interval_sec: mem.slack.every, backfill_since: mem.slack.since,
    last_run: { status: 'ok', started_at: lastOf(0), finished_at: lastOf(0) }, app_ready: true,
  });
  const toolsOf = (app) => {
    const t = APP_TOOLS[app] || { read: [], write: [] };
    const on = !mem.writeOff.has(app);
    const tools = [
      ...t.read.map((title, i) => ({ name: `${app}_read_${i + 1}`, title, write: false, enabled: true })),
      ...t.write.map((title, i) => ({ name: `${app}_write_${i + 1}`, title, write: true, enabled: on })),
    ];
    return { system: app, tools, reads: t.read.length, writes: on ? t.write.length : 0, write_confirmed: true };
  };

  // ── 자동화가 쓰는 줄 ──
  /** 예약 한 줄. 꼴: web/admin-automation.ts drawCron 이 읽는 칸(GET /api/ui/cron 의 jobs). */
  const job = (o) => ({
    id: o.id, label: o.label, action: o.action, params: o.params, interval_sec: o.interval_sec ?? 1800, cron_expr: o.cron_expr ?? null,
    enabled: o.enabled !== false, last_run_at: o.last_run_at ?? null, last_status: o.last_run_at ? (o.ok === false ? 'error' : 'ok') : null,
    last_summary: o.last_summary ?? null, next_run_at: o.next_run_at ?? null, note: null, sort: 0, version: 1,
    created_by: me.id, updated_at: o.updated_at ?? at(14 * 1440), updated_by: me.id, run_once: false, tenant_id: world.workspace.slug,
    fail_streak: 0, max_fail_streak: 5, auto_disabled_at: null, auto_disabled_reason: null, automation: { kind: 'workspace', id: o.id },
  });
  const jobs = () => {
    if (mem.jobs) return mem.jobs;
    mem.jobs = [
      ...world.automations.map((a) => {
        const plan = AUTOMATION_PLAN[a.id] || { id: 'schedule-' + a.id, cron: '0 9 * * *', prompt: a.what, lastMinutesAgo: minutesAgoOf(a.last), nextMinutesAhead: 1440 };
        return job({
          id: plan.id, label: a.name, action: 'agent_headless', params: { prompt: plan.prompt, requester: me.id }, cron_expr: plan.cron,
          enabled: a.on, ok: a.ok, last_run_at: at(plan.lastMinutesAgo), next_run_at: ahead(plan.nextMinutesAhead),
          last_summary: { node: 'central', repo: null, model: String(world.ai.model).toLowerCase(), effort: 'medium', harness: world.ai.harnessKey,
            task_id: 'task-' + plan.id, requester: me.id, task_error: null, task_status: 'done', prompt_chars: plan.prompt.length, assigned_node: 'central' },
        });
      }),
      ...world.pipeline.collectors.map((c, i) => job({
        id: 'collector-' + (i + 1), label: c.name, action: 'connector_sync', params: { system: COLLECTOR_SYSTEMS[i], collector_id: i + 1, enabled_by: me.id },
        interval_sec: COLLECTOR_SECONDS[i] ?? 1800, enabled: c.on, last_run_at: c.last, next_run_at: ahead((COLLECTOR_SECONDS[i] ?? 1800) / 60 - minutesAgoOf(c.last)),
        last_summary: { ok: true }, updated_at: at(30 * 1440),
      })),
      job({ id: GMAIL_JOB.id, label: GMAIL_JOB.label, action: 'connector_sync', params: { system: 'gmail', collector_id: 4, enabled_by: me.id },
        interval_sec: GMAIL_JOB.seconds, enabled: false, last_run_at: at(GMAIL_JOB.lastMinutesAgo), last_summary: { ok: true }, updated_at: at(1440) }),
    ];
    return mem.jobs;
  };
  /** 예약이 할 수 있는 일과 일마다 채우는 칸. 꼴과 이름: src/scheduler/registry.ts CRON_ACTIONS(화면은 web/cron-fields.ts 의 말로 바꿔 보인다). */
  const CRON_ACTIONS = [
    { key: 'agent_headless', label: '새 세션에서 AI 작업 실행', system: false, params: [
      { name: 'prompt', label: '지시 내용', kind: 'textarea', hint: '' },
      { name: 'requester', label: '누구 계정으로', kind: 'text', hint: '' },
      { name: 'node', label: '컴퓨터', kind: 'node', hint: '' },
      { name: 'harness', label: '프로그램', kind: 'select', choices: ['', 'claude', 'codex'], hint: '' },
      { name: 'model', label: '모델', kind: 'select', choices: ['', 'fable', 'opus', 'sonnet', 'haiku'], hint: '' },
      { name: 'effort', label: '생각할 정도', kind: 'select', choices: ['', 'low', 'medium', 'high', 'xhigh', 'max'], hint: '' },
    ] },
    { key: 'agent_inject', label: '항상 켜 둔 AI에게 지시 보내기', system: false, params: [
      { name: 'session', label: '보낼 AI', kind: 'session', hint: '' },
      { name: 'prompt', label: '지시 내용', kind: 'textarea', hint: '' },
    ] },
    { key: 'connector_sync', label: '외부 자료 가져오기', system: false, params: [{ name: 'system', label: '가져올 서비스', kind: 'system', hint: '' }] },
  ];

  // ── 휴지통이 쓰는 줄 ──
  /** 휴지통 한 줄. 꼴: apps/builtin/trash/ui/tabs.ts DeletedEntry (GET /api/ui/deleted 의 entries). actor 는 구성원 id 다. */
  const deleted = (entity, o) => ({
    entity, key: o.key, label: o.label, at: at(o.minutesAgo), actor: o.actor, actor_kind: 'human', visibility: entity === 'project' ? null : 'open',
    list_id: o.list ?? null, draft: false, invite_only: false, created_by: entity === 'project' ? o.actor : null, parent_id: null,
    level: o.level ?? null, kind: o.kind ?? null, doc_type: o.doc_type ?? null,
  });
  const left = (entity, list) => list.filter((o) => !mem.gone.has(entity + ':' + o.key));

  return [
    // ══ 1. 가져오기 첫 화면 ═════════════════════════════════════════════════════════════════
    //  화면: apps/builtin/connect/ui/app.ts loadAll. 앱마다의 연결 상태(GET /org/connect-status)와 AI 계정(GET /me/ai-accounts)은 셸 파일이 답한다.

    // 처음 설정을 끝냈는지와 그때 올린 파일. 꼴: src/capabilities/delivery/welcome.ts welcomeSnapshot.
    //  파일 칸의 「N개」는 progress.state.uploaded 에서 온다(web/v2/hub-upload.ts readServer). 처음 설정을 끝낸 사람은 progress 가 null 이다.
    ['GET', '/api/ui/me/welcome', () => ({
      done: !FIRST_VISIT, done_at: FIRST_VISIT ? null : at(28 * 1440), shown_at: at(FIRST_VISIT ? 2 : 28 * 1440), desktop_seen_at: FIRST_VISIT ? null : at(28 * 1440),
      progress: FIRST_VISIT ? { scene: 'name', state: { scene: 'name', uploaded: mem.uploaded.length, uploadDone: false } } : null,
      ai_ready: true, ai_harnesses: [world.ai.harnessKey],
      profile: { display_name: me.name, nickname: me.nickname, work: null },
      uploads: { total: 1 + mem.uploaded.length, sampled: 1 + mem.uploaded.length, kinds: [], names: [upload?.title, ...mem.uploaded].filter(Boolean), forms: [] },
      categories: world.categoryGroups.flatMap((g) => g.cats.map((c) => ({ key: c.key, name: c.name }))),
    })],
    ['POST', '/api/ui/me/welcome/progress', () => ({ ok: true })],

    // 사람 없이 도는 작업(자료 정리)이 쓸 AI 로그인. 연결돼 있고 문제없다. 꼴: src/terminal/headless-login-service.ts headlessStatusOf.
    //  ?detail=1 은 셸 파일이 답한다([나] 창의 AI 계정).
    ['GET', '/api/ui/me/headless', () => ({
      harnesses: [{ key: world.ai.harnessKey, label: world.ai.harness, kind: 'claude_setup_token', connected: true, connected_at: at(28 * 1440), via: 'screen', failure: null, needed: false, need_reason: 'stored' }],
      runner: { member: me.id, name: me.name, source: 'profile', is_me: true },
      can_set_runner: true, session_login_allowed: true, separate_login: null, needed: true,
    })],

    // 토큰으로 넣어 둔 로그인. 온도커피는 전부 계정 로그인으로 이어서 없다. 꼴: web/me-logins.ts partition.
    ['GET', '/api/ui/me/credentials', () => ({ credentials: [], encryption_ready: true, headless_auth_failure: null })],
    // 계정 로그인으로 잇는 앱과 내가 이었는지. 꼴: src/capabilities/oauth-connect.ts (web/me-logins.ts partition 이 server 로 맞춘다).
    ['GET', '/api/ui/me/oauth/connectors', () => ({ connectors: [
      { server: 'slack', used_by: ['tool:slack_search_messages'], connected: !!connectorOf('slack').connected },
      { server: 'notion', used_by: ['mcp:notion'], connected: !!connectorOf('notion').connected },
      { server: 'google', used_by: ['tool:google_drive_search'], connected: !!connectorOf('google').connected, ready: true },
      { server: 'linear', used_by: ['mcp:linear'], connected: !!connectorOf('linear').connected },
      { server: 'microsoft', used_by: ['tool:outlook_search'], connected: !!connectorOf('outlook').connected, ready: true },
    ] })],

    // 코드 저장소(GET /api/ui/repos)는 10-projects.mjs 가 빈 목록으로 답한다. 온도커피는 등록한 것이 없다.
    // 데이터베이스. 등록한 것이 없다. 꼴: apps/builtin/connect/ui/app.ts loadAll (sources[].driver).
    ['GET', '/api/ui/org/db-sources', () => ({ sources: [] })],

    // ══ 2. 가져오기 ▸ 파일 칸 ═══════════════════════════════════════════════════════════════
    //  [파일 고르기]로 고른 파일은 내 폴더의 uploads/ 로 올라간다(web/v2/bg-upload.ts send). 올린 뒤 칸에 그 파일 줄이 선다.
    //  root=personal 이고 uploads/ 아래일 때만 답한다(자료 화면의 내 폴더는 그 화면의 처리기가 답한다).
    ['PUT', '/api/ui/terminal/browse/file', (req) => {
      const p = String(req.query.get('path') || '');
      if (req.query.get('root') !== 'personal' || !p.startsWith('uploads/')) return undefined;
      const name = p.slice('uploads/'.length);
      if (name && !mem.uploaded.includes(name)) mem.uploaded.push(name);
      return { ok: true, path: p };
    }],
    // 올린 파일 창([올린 파일 보기]). 꼴: apps/builtin/connect/ui/upload-files.ts listAt (items[].name, type, size, mtime).
    ['GET', '/api/ui/terminal/browse', (req) => {
      const p = String(req.query.get('path') || '');
      if (req.query.get('root') !== 'personal' || (p !== 'uploads' && !p.startsWith('uploads/'))) return undefined;
      if (p !== 'uploads') return { items: [] };
      const first = upload ? [{ name: upload.title, type: 'file', size: upload.size || 0, mtime: new Date(upload.at).getTime() }] : [];
      return { items: [...mem.uploaded.filter((n) => n !== upload?.title).map((name) => ({ name, type: 'file', size: 20480, mtime: new Date(at(0)).getTime() })), ...first] };
    }],
    ['DELETE', '/api/ui/terminal/browse', (req) => {
      const p = String(req.query.get('path') || req.body?.path || '');
      if (!p.startsWith('uploads')) return undefined;
      mem.uploaded = mem.uploaded.filter((n) => 'uploads/' + n !== p);
      return { ok: true };
    }],

    // ══ 3. 가져오기 ▸ 앱 하나의 상세 (#/connect/<앱>) ═══════════════════════════════════════
    //  화면: apps/builtin/connect/ui/app.ts appDrawer(오른쪽 요약)와 detail.ts renderConnectApp(가운데).

    // 모으는 곳(채널, 페이지, 폴더). 요약의 「모으는 곳 N」과 「마지막으로 가져온 때」가 여기서 나온다. 꼴: board-model.ts UnitIn.
    ['GET', '/api/ui/collect/units', (req) => {
      const app = req.query.get('app');
      const rows = units().filter((u) => !app || u.app === app);
      return { units: rows, hidden: 0, count: rows.length, visibility_enforced: true, link_suggestions: [] };
    }],
    // 「지금까지 N건 가져왔어요」. 자료 수만 묻는 요청(limit=1)에만 답한다(detail.ts collectFace).
    //  ★ 지금은 20-knowledge.mjs 가 이 경로를 먼저 답해서(자료 화면의 목록) 여기까지 오지 않는다. 그쪽 total 이 이 화면의 숫자가 된다.
    ['GET', '/api/ui/sources', (req) => {
      if (req.query.get('limit') !== '1' || !req.query.get('kind')) return undefined;
      const total = { slack: connectorOf('slack').count, notion_doc: connectorOf('notion').count }[req.query.get('kind')] || 0;
      return { sources: [], total };
    }],

    // 슬랙: 자료 가져오기 상태. 공개 채널을 김하늘의 연결로 10분마다 읽는다. 꼴: src/capabilities/slack-connect.ts SlackCollectState.
    ['GET', '/api/ui/org/slack/collect', () => slackState()],
    ['POST', '/api/ui/org/slack/collect', (req) => {
      const b = req.body || {};
      if (typeof b.enabled === 'boolean') mem.slack.enabled = b.enabled;
      if (typeof b.channels === 'string') mem.slack.channels = b.channels;
      if (b.scope && typeof b.scope.channels === 'string') mem.slack.channels = b.scope.channels;
      if (b.sync_interval_sec) mem.slack.every = Number(b.sync_interval_sec);
      if (typeof b.backfill_since === 'string') mem.slack.since = b.backfill_since;
      return { ok: true, enabled: mem.slack.enabled, changed: [], state: slackState() };
    }],
    // 슬랙: 고를 수 있는 공개 채널. 꼴: src/org/collect-scope-options.ts (id 는 채널 이름, label 은 # 을 붙인 이름).
    ['GET', '/api/ui/org/slack/collect/options', () => ({
      key: 'channels', unit: '채널', emptyMeansAll: true, freeform: false,
      options: SLACK_CHANNELS.map((c) => ({ id: c.name, label: '#' + c.name, hint: c.members + '명' })),
    })],
    // 슬랙: [연결 끊기]를 누르기 전에 어디까지 끊기는지 묻는다. 본문에 scope 가 없으면 보기만 한다. 꼴: web/lib/connect-routes-view.ts readSlackOff.
    ['POST', '/api/ui/org/slack/disconnect', (req) => ({ scope: 'team', left: null, others: 0, disconnected: !!req.body?.scope })],
    // 슬랙에서 리브와 대화하는 다리. 온도커피는 두지 않았다. 꼴: detail.ts paintSlackBridges.
    ['GET', '/api/ui/org/bridges', () => ({ bridges: [] })],

    // 노션: 워크스페이스 하나를 이어 페이지를 모은다. 꼴: detail.ts notionTeamCollectCard (workspaces[].pages 는 모은 페이지 수).
    ['GET', '/api/ui/org/notion/collect', () => ({
      enabled: mem.notionOn, ready: true,
      workspaces: [{ id: 'notion-' + world.workspace.slug, name: world.workspace.name, enabled: mem.notionOn, first_sync_done: true, pages: connectorOf('notion').count }],
    })],
    ['POST', '/api/ui/org/notion/collect', (req) => { if (typeof req.body?.enabled === 'boolean') mem.notionOn = req.body.enabled; return { ok: true, enabled: mem.notionOn }; }],

    // 구글: 드라이브는 모으고, 지메일은 연결만 했다(world.connectors 의 gmail). 캘린더는 AI가 읽기만 한다. 꼴: detail.ts googleTeamCollectCard.
    ['GET', '/api/ui/org/google/collect', () => ({
      collectors: [
        { service: 'drive', enabled: mem.google.drive, collector_id: 3, token_source: 'member:' + me.id, scope_ok: true, offered: true },
        { service: 'gmail', enabled: mem.google.gmail, collector_id: 4, token_source: null, scope_ok: true, offered: true },
      ],
      tools: [{ service: 'calendar', scope_ok: true, offered: true }],
      connected: { kind: 'member', member: me.id }, ready: true, consumes_user_cap: false, scope_tier: 'non_sensitive',
    })],
    ['POST', '/api/ui/org/google/collect', (req) => {
      const picked = Array.isArray(req.body?.services) ? req.body.services : null;
      if (req.body?.enabled === false) mem.google = { drive: false, gmail: false };
      else if (picked) mem.google = { drive: picked.includes('drive'), gmail: picked.includes('gmail') };
      return { ok: true };
    }],

    // 아직 연결하지 않은 앱(리니어, 깃허브, 깃랩, 피그마, 아웃룩, 클릭업, 조테로). 꼴: detail.ts memberTokenCollectCard.
    ['GET', /^\/api\/ui\/org\/(linear|github|gitlab|figma|outlook|clickup|zotero)\/collect$/, () => memberCollectOff()],
    // 그 앱에서 고를 수 있는 범위. 연결 전이라 목록이 없다. 꼴: src/org/collect-scope-options.ts free.
    ['GET', /^\/api\/ui\/org\/(linear|github|gitlab|figma|clickup|zotero)\/collect\/options$/, (_req, m) => {
      const [key, unitName, emptyMeansAll] = SCOPE_UNITS[m[1]];
      return { key, unit: unitName, options: [], freeform: true, emptyMeansAll };
    }],

    // 「내 계정으로 직접 사용」 안의 쓰기 상자. 꼴: src/capabilities/app-tools.ts orgAppTools.
    ['GET', /^\/api\/ui\/org\/([a-z-]+)\/tools$/, (_req, m) => toolsOf(m[1])],
    ['POST', /^\/api\/ui\/org\/([a-z-]+)\/tools\/write$/, (req, m) => {
      if (req.body?.enabled) mem.writeOff.delete(m[1]); else mem.writeOff.add(m[1]);
      return { ok: true, ...toolsOf(m[1]) };
    }],
    // 「내 계정으로 직접 사용」 스위치. 켜고 끈 상태는 GET /org/connect-status(셸 파일)가 들고 있어 화면은 다시 켜진 모습으로 돌아온다.
    ['POST', '/api/ui/me/connect/tools', () => ({ ok: true })],

    // ══ 4. 지난 세션 (#/archive) ═════════════════════════════════════════════════════════════
    //  화면: apps/builtin/archive/ui/app.ts renderPast. 줄은 두 곳에서 온다.
    //   (1) 세션 목록 가운데 멈춘 세션: GET /terminal/sessions, GET /v6/sessions (셸 파일. world.sessions 에는 멈춘 세션이 없다)
    //   (2) 내가 홈 목록에서 치운 세션: 아래 경로
    //  ★ 아래 경로는 지금 셸 파일이 빈 목록으로 먼저 답한다. 셸 파일이 이 경로를 넘겨야(undefined) 여기 줄이 선다.
    //  꼴: web/v2/app-instance.ts DismissedSession.
    ['GET', '/api/ui/app-instances/sessions/dismissed', () => ({
      sessions: PAST_SESSIONS.filter((s) => !mem.restored.has(s.id)).map((s, i) => ({
        id: 'inst-past-' + (i + 1), session_id: s.id, app_id: 'ai-session', title: s.name, closed_at: at(s.minutesAgo),
        subject_label: s.name, subject_project_id: s.project, subject_state: 'known',
      })),
    })],
    // [홈 목록으로]. 꼴: web/v2/app-instance.ts restoreDismissedSessions.
    ['POST', '/api/ui/app-instances/sessions/restore', (req) => {
      const ids = (req.body?.session_ids || []).filter((id) => PAST_SESSIONS.some((s) => s.id === id));
      if (!ids.length) return undefined;
      for (const id of ids) mem.restored.add(id);
      return { restored: ids.length };
    }],

    // ══ 5. 휴지통 (#/trash) ══════════════════════════════════════════════════════════════════
    //  화면: apps/builtin/trash/ui/app.ts renderTrash. 탭이 넷이다.
    //   AI 세션, 프로젝트(휴지통으로 보낸 것): 셸 파일의 세션 목록과 프로젝트 목록에서 온다(world 에는 버린 것이 없다).
    //   지식, 자료, 프로젝트 앱에서 [삭제]로 지운 프로젝트: 아래 경로.

    // 종류마다 따로 묻는다(?entity=knowledge|source|project). 꼴: apps/builtin/trash/ui/tabs.ts DeletedEntry.
    ['GET', '/api/ui/deleted', (req) => {
      const entity = req.query.get('entity');
      const all = [
        ...left('knowledge', TRASH.knowledge).map((o) => deleted('knowledge', o)),
        ...left('source', TRASH.sources).map((o) => deleted('source', o)),
        ...left('project', TRASH.projects).map((o) => deleted('project', o)),
      ];
      return { entries: all.filter((e) => !entity || e.entity === entity) };
    }],
    // 지운 파일(보관해 둔 것). 꼴: tabs.ts TrashedFile.
    //  ★ 지금은 20-knowledge.mjs 가 이 경로를 빈 목록으로 먼저 답해서 여기까지 오지 않는다(자료 탭에는 적어 둔 글 한 건만 선다).
    ['GET', '/api/ui/source-trash', () => ({
      entries: left('file', TRASH.files.map((f) => ({ ...f, key: String(f.id) }))).map((f) => ({
        id: f.id, title: f.title, path: f.path, ext: f.ext, bytes: f.bytes, project_id: f.project, at: at(f.minutesAgo), by: f.by, root: 'project', has_knowledge: false,
      })),
    })],
    // 지식 탭 오른쪽의 본문 미리보기. 꼴: trash/ui/app.ts paintKnow (preview.title, body_md, truncated).
    ['GET', '/api/ui/deleted/snapshot', (req) => {
      const k = TRASH.knowledge.find((o) => o.key === req.query.get('key'));
      return k && req.query.get('entity') === 'knowledge' ? { preview: { title: k.label, body_md: k.body, truncated: false } } : { __status: 404, __body: { error: 'not_found' } };
    }],
    // [복원]과 [완전 삭제]. 목록에서 그 줄이 빠진다.
    ['POST', /^\/api\/ui\/deleted\/(restore|purge)$/, (req) => { mem.gone.add(req.body?.entity + ':' + req.body?.key); return { ok: true }; }],
    ['POST', /^\/api\/ui\/v6\/projects\/\d+\/file-trash\/(restore|purge)$/, (req) => { mem.gone.add('file:' + req.body?.source_id); return { ok: true }; }],

    // ══ 6. 자동화 (#/automation) ═════════════════════════════════════════════════════════════
    //  화면: web/admin-automation.ts drawCron(예약), drawAlways(항상 켜 두는 AI).

    // 예약 목록과 예약이 할 수 있는 일. 줄마다 마지막 실행 시각과 결과가 선다.
    //  자동화 화면의 요청(?view=workspace)에만 답한다. 수집과 증류 화면은 ?view=all 로 묻는다(web/context-stage-job.ts).
    ['GET', '/api/ui/cron', (req) => (req.query.get('view') === 'workspace' ? { jobs: jobs(), actions: CRON_ACTIONS, timezone: 'Asia/Seoul' } : undefined)],
    // 켜고 끄기, 고치기, 새로 만들기가 모두 이 경로다(본문의 id 로 가른다).
    ['POST', '/api/ui/cron', (req) => {
      const b = req.body || {};
      if (b.view !== 'workspace') return undefined;
      const list = jobs();
      let j = list.find((x) => x.id === b.id);
      if (j) Object.assign(j, Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'view')), { updated_at: at(0) });
      else { j = job({ ...b, enabled: b.enabled !== false, updated_at: at(0) }); list.push(j); }
      return { ok: true, job: j, first_run_at: null };
    }],
    // [지금 실행]. 방금 성공한 것으로 남긴다.
    ['POST', /^\/api\/ui\/cron\/([^/]+)\/run$/, (_req, m) => {
      const j = jobs().find((x) => x.id === decodeURIComponent(m[1]));
      if (j) Object.assign(j, { last_run_at: at(0), last_status: 'ok', fail_streak: 0 });
      return { status: 'ok', summary: {} };
    }],
    ['POST', /^\/api\/ui\/cron\/([^/]+)\/delete$/, (_req, m) => { mem.jobs = jobs().filter((x) => x.id !== decodeURIComponent(m[1])); return { ok: true }; }],
    // 항상 켜 두는 AI. 온도커피는 등록한 것이 없다.
    ['GET', '/api/ui/managed-sessions', () => ({ sessions: [] })],
    // 예약 창의 「누구 계정으로」 목록. 꼴: src/terminal/routes.ts GET /api/ui/terminal/profiles. 없으면 「구성원 목록에 없는 계정」 경고가 선다.
    ['GET', '/api/ui/terminal/profiles', () => ({
      profiles: world.members.map((m) => ({ id: m.id, name: m.name, kind: 'human', scopes: [], status: { provisioned: true, loggedIn: m.id === me.id }, os: null })),
    })],
    // 예약 창의 「컴퓨터」 목록(?usable=1). 내 컴퓨터 목록(?mine=1)은 00-shell.mjs 가 답한다.
    ['GET', '/api/ui/nodes', (req) => (req.query.get('usable') === '1' ? {
      nodes: world.computers.filter((c) => c.kind !== 'central').map((c) => ({ id: c.id, name: c.name, platform: 'darwin', enabled: true, online: !!c.online, shared: false })),
    } : undefined)],

    // ══ 7. 대시보드 (#/app/dashboard) ════════════════════════════════════════════════════════
    //  화면: apps/builtin/dashboard/ui/shell.ts. 프로젝트, 알림, 세션 칸은 00-shell.mjs 와 10-projects.mjs 의 응답으로 선다. 여기는 나머지 칸이다.

    // 인사 줄의 「시작하기 n/m」「온보딩 n/m」 칩. 둘 다 끝난 사람이라 칩이 없다(apps/builtin/dashboard/ui/shell.ts fillOnboarding).
    ['GET', '/api/ui/me/onboarding', () => ({ status: { complete: true, done: 4, total: 4, pct: 100 } })],
    ['GET', '/api/ui/org/onboarding', () => ({ complete: true, done: 5, total: 5, pct: 100 })],
    // 대시보드 배치. 저장한 것이 없으면 기본 배치로 선다(apps/builtin/dashboard/ui/prefs.ts dashPrefsSync).
    ['GET', '/api/ui/v6/dash-prefs', () => ({ saved: false })],
    // 작업 로그에 이름을 붙일 사람들. 꼴: src/activity/store.ts dashPeople.
    ['GET', '/api/ui/dash/people', () => ({
      people: world.members.map((m) => ({ author_person: m.id, display_name: m.name, nickname: m.nickname || null, author_agent: null, count: TEAM_LOG.filter((x) => x.by === m.id).length })),
    })],
    // 「팀 작업 로그」. 대시보드가 묻는 꼴(?limit= 하나)에만 답한다. 세션이나 프로젝트로 좁힌 요청은 그 화면을 맡은 파일 몫이다.
    ['GET', '/api/ui/activity/list', (req) => ([...req.query.keys()].every((k) => k === 'limit') ? {
      rows: TEAM_LOG.map((x, i) => ({
        id: 700 + i, type: x.type, summary: x.summary, detail: null, author_person: x.by, author_agent: world.ai.harness,
        project_id: x.project, session_id: null, committed_at: at(x.minutesAgo), created_at: at(x.minutesAgo),
      })),
    } : undefined)],
    // 「라이블리 로그」. 꼴: apps/builtin/dashboard/ui/widget-lively-log.ts fillLivelyLogTimeline 이 읽는 칸.
    ['GET', '/api/ui/me/lively-log', (req) => {
      const span = { '24h': 1440, '7d': 7 * 1440, '30d': 30 * 1440 }[req.query.get('window')] || 7 * 1440;
      const hit = MY_LOG.filter((x) => x.minutesAgo <= span).sort((x, y) => x.minutesAgo - y.minutesAgo);
      const limit = Number(req.query.get('limit')) || 50;
      const kinds = [...new Set(hit.map((x) => x.kind))].map((kind) => ({ kind, calls: hit.filter((x) => x.kind === kind).length }));
      return {
        window: req.query.get('window') || '7d', event_total: hit.length, kinds, dbAccess: [], background: null,
        summary: { calls: hit.length, sessions: 3, knowledge_read: hit.filter((x) => x.kind === 'knowledge_read').length, knowledge_write: hit.filter((x) => x.kind === 'knowledge_write').length },
        events: hit.slice(0, limit).map((x) => ({ at: at(x.minutesAgo), tool: x.tool, kind: x.kind, ok: true, label: x.label, ref: x.ref || null, harness: world.ai.harness })),
      };
    }],
  ];
}

// 팀 작업 로그의 줄. world 의 프로젝트와 사람으로 지어낸 것이다.
const TEAM_LOG = [
  { type: 'docs', summary: '메뉴 소개 문구 초안을 세 가지 말투로 정리', by: 'haneul-kim', project: 101, minutesAgo: 6 },
  { type: 'research', summary: '시식 후기 설문 128건에서 자주 나온 의견 요약', by: 'haneul-kim', project: 101, minutesAgo: 24 },
  { type: 'chore', summary: '매장 오픈 체크리스트를 지점 공통 양식으로 통일', by: 'seojun-park', project: 104, minutesAgo: 50 },
  { type: 'decision', summary: '10월 할인 쿠폰은 정가의 20%까지로 확정', by: 'yuna-choi', project: 102, minutesAgo: 2 * 60 },
  { type: 'docs', summary: '인스타그램 3주차 게시물 문구 초안 작성', by: 'doyun-lee', project: 103, minutesAgo: 20 * 60 },
  { type: 'review', summary: '가을 메뉴 원가표 검토 의견 반영', by: 'seojun-park', project: 101, minutesAgo: 26 * 60 },
];

// 라이블리 로그의 줄. tool 은 실제 도구 이름이고(화면이 사람 말로 바꾼다), label 은 world 의 지식과 프로젝트 제목이다.
const MY_LOG = [
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '브랜드 말투 안내', ref: 'brand-voice', minutesAgo: 7 },
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '가을 메뉴 가격 정책', ref: 'autumn-menu-pricing', minutesAgo: 9 },
  { tool: 'project_get_v6', kind: 'project', label: '가을 메뉴 출시', minutesAgo: 10 },
  { tool: 'knowledge_search', kind: 'knowledge_read', label: '시식 후기', minutesAgo: 26 },
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '고객 후기에서 자주 나온 요청', ref: 'review-top-requests', minutesAgo: 27 },
  { tool: 'activity_log', kind: 'activity', label: '시식 후기 요약', minutesAgo: 24 },
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '할인은 정가의 20%까지', ref: 'discount-cap-20', minutesAgo: 2 * 60 + 5 },
  { tool: 'project_get_v6', kind: 'project', label: '10월 프로모션', minutesAgo: 2 * 60 + 8 },
  { tool: 'knowledge_save', kind: 'knowledge_write', label: '10월 2주차 주간 회의 결정 사항', ref: 'weekly-meeting-1006', minutesAgo: 26 * 60 },
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '매장 오픈 체크리스트', ref: 'store-open-checklist', minutesAgo: 27 * 60 },
  { tool: 'project_get_v6', kind: 'project', label: '인스타그램 운영', minutesAgo: 3 * 1440 + 60 },
  { tool: 'knowledge_get', kind: 'knowledge_read', label: '알레르기 문의 응대', ref: 'inquiry-allergy', minutesAgo: 5 * 1440 },
];
