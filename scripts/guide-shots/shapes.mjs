// 목록 한 줄의 꼴. 여러 fixtures 파일이 같은 함수를 불러 같은 값이 화면마다 어긋나지 않게 한다.
//  꼴의 출처는 함수마다 적었다. 값은 전부 world.mjs 에서 온다(실제 워크스페이스의 값은 쓰지 않는다).
//  화면이 바뀌어 칸이 늘면 여기 한 곳만 고친다.

/**
 * 가짜 게이트웨이가 떠 있는 동안 화면에서 벌어진 일. 여러 fixtures 파일이 같이 본다(다시 띄우면 처음으로 돌아간다).
 *  sent: 홈 입력창에서 지시를 보냈나(fixtures/00-shell.mjs createSession 이 켠다). prompt: 그때 보낸 글. sentAt: 보낸 때(실제 시계, ms).
 *  세션 화면이 "보내기 전에는 빈 세션, 보낸 뒤에는 답이 달리는 세션" 을 가르려면 이것을 읽는다.
 */
export const runtime = { sent: false, prompt: '', sentAt: 0 };

/** ISO 시각을 초(터미널 세션 줄이 쓰는 단위)로. */
export const sec = (iso) => Math.floor(new Date(iso).getTime() / 1000);
const member = (world, id) => world.members.find((m) => m.id === id) || null;
const nameOf = (world, id) => member(world, id)?.name || id || null;

/** 세션의 대화 id(uuid 꼴). 터미널 세션 줄의 claudeSessionId 와 기록 줄의 session_id 가 같은 값이어야 한 줄로 접힌다(web/v2/sess-merge.ts mergeSessions). */
export function convId(s) {
  const tail = String(s.id).split('-').pop().padEnd(8, '0').slice(0, 8);
  return `${tail}-5e55-4c0a-9e55-0000${tail}`;
}

/** 구성원 한 줄. GET /api/ui/dash/members (web/core.ts loadPeopleAvatars 가 읽는다). */
export function memberRow(m, _world) {
  return { id: m.id, display_name: m.name, avatar: null, avatar_char: null, avatar_color: null };
}

const STATUS_CATEGORY = { active: 'started', in_progress: 'started', todo: 'unstarted', done: 'done' };

/**
 * 프로젝트 한 줄. GET /api/ui/v6/projects (src/v6/project-store.ts ProjectRow + members, task_count).
 *  opts.slim 이면 본문(description)을 뺀다(셸이 ?slim=1 로 부른다. web/v2/main.ts loadData).
 */
export function projectRow(p, world, opts = {}) {
  const tasks = world.tasks.filter((t) => t.project === p.id);
  const row = {
    id: p.id, level: 'project', parent_id: null, name: p.name,
    ...(opts.slim ? {} : { description: p.body || '' }),
    status: p.status, status_raw: null, status_category: STATUS_CATEGORY[p.status] || 'started',
    folder: `project/${p.id}`, created_by: p.owner, list_id: p.list ?? null,
    priority: null, assignee: null, start_date: null, due_date: null,
    external_system: null, external_instance: null, external_id: null, external_url: null,
    sort: p.id, created_at: p.created, updated_at: p.updated,
    completed_at: p.status === 'done' ? p.updated : null, archived_at: null, trashed_at: null,
    name_source: p.draft ? 'auto' : 'human', draft: p.draft === true, invite_only: p.inviteOnly === true || p.draft === true, ext_orderindex: null,
    members: (p.members || []).map((id) => ({ member_id: id, display_name: nameOf(world, id) })),
    task_count: String(tasks.length), task_done_count: String(tasks.filter((t) => t.status === 'done').length),
    tags: [],
  };
  return row;
}

/** 태스크 한 줄. 태스크는 level 이 'task' 인 프로젝트 행이고, 프로젝트 상세(GET /api/ui/v6/projects/:id 의 tasks[])는 거기에 field_values, tags, subtasks 를 얹는다(src/v6/project-store.ts getProject). */
export function taskRow(t, world) {
  const p = world.projects.find((x) => x.id === t.project);
  return {
    id: t.id, level: 'task', parent_id: t.project, name: t.name, description: null,
    status: t.status, status_raw: null, status_category: STATUS_CATEGORY[t.status] || 'unstarted',
    folder: null, created_by: p?.owner || world.me.id, list_id: null,
    priority: null, assignee: t.assignee || null, start_date: null, due_date: t.due || null,
    external_system: null, external_instance: null, external_id: null, external_url: null,
    sort: t.id, created_at: p?.created || world.at(0), updated_at: p?.updated || world.at(0),
    completed_at: t.status === 'done' ? (p?.updated || world.at(0)) : null, archived_at: null, trashed_at: null,
    name_source: 'human', draft: false, invite_only: false,
    field_values: {}, tags: [], subtasks: [],
  };
}

/** 프로젝트 리스트 한 줄. GET /api/ui/v6/project-lists. */
export function listRow(l, world) {
  return {
    id: l.id, name: l.name, color: null, sort: l.id, created_by: world.me.id,
    created_at: world.at(90 * 1440), updated_at: world.at(9 * 1440), folder_id: folderIdOf(l.folder, world),
    visibility: 'open', settings: {}, external_system: null, external_id: null, category_id: null, category: null,
    members: [], project_count: world.projects.filter((p) => p.list === l.id).length,
  };
}

/** 리스트를 담는 폴더(스페이스). world.lists[].folder 의 이름에서 만든다. GET /api/ui/v6/project-folders. */
export function folderRows(world) {
  const names = [...new Set(world.lists.map((l) => l.folder).filter(Boolean))];
  return names.map((name, i) => ({
    id: i + 1, name, color: null, sort: i + 1, created_by: world.me.id,
    created_at: world.at(90 * 1440), updated_at: world.at(9 * 1440), parent_id: null, settings: {},
    external_id: null, visibility: 'open', list_count: world.lists.filter((l) => l.folder === name).length,
  }));
}
function folderIdOf(name, world) { return folderRows(world).find((f) => f.name === name)?.id ?? null; }

/** 세션이 도는 컴퓨터. 중앙 컴퓨터는 노드가 아니라서 null 이다(web/v2/sess-merge.ts 는 node 가 없으면 중앙으로 읽는다). */
export function nodeOf(s, world) {
  const c = world.computers.find((x) => x.id === s.computer);
  if (!c || c.kind === 'central') return null;
  return { id: c.id, name: c.name, online: !!c.online, platform: c.kind === 'mac' ? 'darwin' : 'linux' };
}

/**
 * world.transcripts 에 대화가 없는 세션의 첫 지시. world.mjs 에 없는 값이라 같은 이야기에 맞춰 지었다.
 *  세션 화면이 이 세션들의 대화를 지어낼 때 첫 줄로 같은 글을 쓰면 사이드바, 검색, 세션 화면이 서로 맞는다.
 */
export const EXTRA_PROMPTS = {
  'box-haneul-kim-d4e5f6a7': '출시 첫 주에 쓸 할인 쿠폰 문구를 세 가지 안으로 써 줘. 할인율은 15%야.',
  'box-seojun-park-e5f6a7b8': '매장마다 다른 오픈 체크리스트를 한 문서로 맞춰 줘.',
};

/** 세션에서 사람이 마지막으로 시킨 말(사이드바 둘째 줄, 검색 결과의 첫 지시). */
export function lastPromptOf(s, world) {
  const turns = world.transcripts?.[s.id] || [];
  return [...turns].reverse().find((t) => t.who === 'user')?.text || EXTRA_PROMPTS[s.id] || '';
}

/**
 * 떠 있는 세션 한 줄. GET /api/ui/terminal/sessions (src/terminal/sessions.ts listSessions).
 *  화면의 상태 표시는 web/session-status.ts sessStateKey 가 이 줄에서 정한다:
 *   awaiting 이면 「확인 필요」, working 이면 「작업 중」, idle 인데 마지막 활동(lastActive)이 마지막으로 본 때(lastViewed)보다 뒤면 「작업 완료」, 아니면 「대기 중」.
 *  world.sessions[].state: working · needs · done · idle 을 그 칸들로 옮긴다.
 */
export function terminalSessionRow(s, world) {
  const mine = s.owner === world.me.id;
  const created = sec(s.created), updated = sec(s.updated);
  const working = s.state === 'working', needs = s.state === 'needs', done = s.state === 'done';
  const prompt = lastPromptOf(s, world);
  return {
    id: s.id, label: s.name, harness: world.ai.harnessKey, dir: `/work/project/${s.project}`,
    autoApprove: false, owner: s.owner, owned: mine, created,
    attached: s.state === 'idle', invites: [],
    flags: { '--model': String(world.ai.model).toLowerCase(), '--effort': 'high' },
    projectId: s.project,
    agentState: working ? 'busy' : 'idle',
    working, awaiting: needs, harnessWorking: working, paneWorking: working,
    lastReport: { phase: working ? 'busy' : 'idle', at: updated },
    title: s.name,
    lastActive: updated,
    //  「작업 완료」는 끝난 뒤 아직 안 열어 본 세션이다. 그 밖의 세션은 방금 본 것으로 둔다.
    lastAttached: done ? created : updated, lastViewed: done ? created : updated,
    hasSessionToken: true,
    node: nodeOf(s, world),
    claudeSessionId: convId(s),
    ...(prompt ? { lastPrompt: prompt, lastPromptAt: created } : {}),
    labelSource: 'agent', taskNo: s.task ?? null,
    chat: { read: true, answer: mine },
    livelyMode: 'normal', kind: 'human',
  };
}

/** 세션 기록 한 줄. GET /api/ui/v6/sessions (src/v6/session-log-store.ts). session_id 는 대화 id(uuid)다. */
export function sessionRow(s, world) {
  const p = world.projects.find((x) => x.id === s.project);
  const turns = (world.transcripts?.[s.id] || []).length;
  return {
    node_id: s.computer === 'central' ? '' : s.computer, session_id: convId(s), harness: world.ai.harnessKey,
    title: lastPromptOf(s, world) || s.name, name: s.name,
    owner: s.owner, owner_name: nameOf(world, s.owner),
    first_seen: s.created, last_seen: s.updated, bytes: 4096 + turns * 2800,
    project_id: s.project ?? null, project_name: p?.name || null, continued_in: null,
  };
}

/**
 * 세션 창 한 줄(앱 인스턴스). GET /api/ui/app-instances (web/v2/app-instance.ts AppInstanceRecord).
 *  세션을 한 번 열면 생기고, 사이드바는 이것이 있는 세션을 「목록에 둔 것」으로 세운다(web/v2/sess-visibility.ts keptSessionRefs).
 */
export function sessionInstanceRow(s, world) {
  return {
    id: 'inst-' + String(s.id).split('-').pop(), app_id: 'ai-session', owner_member: s.owner, project_id: s.project ?? null,
    subject_kind: 'session', subject_ref: s.id, page_key: null, title: s.name, state: {},
    execution_host_kind: null, execution_host_id: null, status: 'active',
    created_at: s.created, updated_at: s.updated, closed_at: null, closed_reason: null,
    app: { id: 'ai-session', title: 'AI 세션', source: { kind: 'builtin' }, instances: { project: 'optional', multiplicity: 'multiple' },
      system: { renderer: 'session', route: '#/s/{subject_ref}' }, runtime: null, ui: { pages: [] }, server: false, icon: null },
    worker: null, subject_state: 'live', subject_label: s.name, subject_project_id: s.project ?? null,
  };
}
