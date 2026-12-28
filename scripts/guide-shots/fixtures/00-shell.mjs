// 셸의 기본 응답: 로그인 통과, 왼쪽 레일, 세션 사이드바, 홈, 앱 목록, [나] 창, 알림, 검색.
//  파일 이름 순으로 가장 먼저 읽히므로 여기 있는 경로는 이 파일이 답한다.
//  공통 목록(구성원, 프로젝트, 리스트, 세션)의 줄은 ../shapes.mjs 의 함수가 만든다. 다른 화면의 처리기도 같은 함수를 부른다.
//
//  구역
//   1. 로그인 통과와 워크스페이스
//   2. 공통 목록 (프로젝트, 리스트, 세션, 세션 창)
//   3. 셸의 기억 (레일에 고정한 앱, 최근에 연 앱, 사이드바 묶는 방식)
//   4. 앱 목록
//   5. 홈 입력창 (AI, 모델, 컴퓨터)
//   6. 알림
//   7. [나] 창
//   8. 검색 (⌘K)
//   9. 새 세션 만들기 (홈 입력창에서 보내기)
//  10. 그 밖에 셸이 부르는 것
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionRuntime } from './05-session.mjs';
import { convId, folderRows, lastPromptOf, listRow, memberRow, projectRow, runtime, sec, sessionInstanceRow, sessionRow, terminalSessionRow } from '../shapes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_APPS = path.resolve(here, '../../../apps/builtin');

// ── 이 파일에서만 쓰는 예시 값 (world.mjs 에 없는 것. 같은 이야기에 맞춰 지었다) ──────────────────

/** 홈 입력창에서 보낸 지시가 이어질 세션. ★ 다음 작업자(세션 화면)가 바꾸는 자리. */
const NEW_SESSION_ID = 'box-haneul-kim-a1b2c3d4';
/** 보낸 직후 그 세션이 사이드바에서 보일 상태(world.sessions[].state 와 같은 낱말). 보내기 전에는 world 의 상태 그대로다. */
const NEW_SESSION_STATE_AFTER_SEND = 'working';

/** 레일 위쪽에 늘 서는 칸(홈 다음). 그 아래 네 칸은 「최근에 연 앱」에서 온다(web/v2/rail.ts recentForRail, 앱 표 순서로 선다). */
const RAIL_PINNED = ['home', 'connect'];
/** 최근에 연 앱(최근 것이 앞). 앞의 넷이 레일에, 여섯이 홈의 「최근에 연 앱」 줄에 선다(web/v2/apps.ts recentApps). 키는 web/v2/apps.ts APPS 의 key. */
const RECENT_APPS = ['projects2', 'knowledge', 'sources', 'learn', 'connect', 'automation'];

/** 알림 종(「확인할 것」)에 더 세울 댓글과 언급. world.notifications 에는 댓글이 한 건뿐이라 목록이 비어 보이지 않게 보탠다. */
const EXTRA_NOTIFICATIONS = [
  { id: 4, kind: 'mention', project: 103, who: 'doyun-lee', text: '@김하늘 3주차 게시물 문구 초안 올렸어요. 내일 오전까지 봐 주세요.', minutesAgo: 95, read: false },
  { id: 5, kind: 'comment', project: 102, who: 'yuna-choi', text: '쿠폰 할인율은 15%로 확정할게요.', minutesAgo: 26 * 60, read: true },
  { id: 6, kind: 'comment', project: 101, who: 'doyun-lee', text: '매장 공지문 시안은 금요일 오전에 공유하겠습니다.', minutesAgo: 2 * 1440 + 180, read: true },
];

export default function routes(world) {
  const me = world.me;
  const at = world.at;
  const mySessions = () => world.sessions.filter((s) => s.owner === me.id);

  // 가짜 게이트웨이가 떠 있는 동안만 기억하는 것(다시 띄우면 처음으로 돌아간다).
  const mem = {
    prefs: null,            // 화면이 저장한 셸의 기억(POST /v6/shell-prefs)
    readAll: false, read: new Set(),   // 읽음으로 돌린 알림
    profile: {},            // [나] 창에서 고친 값
    notifyPrefs: {},        // [나] 창 ▸ 알림에서 바꾼 스위치
    streams: new Set(),     // 열려 있는 실시간 통로(GET /notify/stream)
  };
  /** 홈에서 지시를 보낸 뒤(shapes.mjs runtime.sent)에는 그 세션을 방금 만든 것처럼 보이게 한다. */
  //  일이 끝난 뒤(장면이 POST /__runtime 에 { flowDone: true } 를 보낸 뒤)에는 「작업 완료」로 바뀐다.
  //  요청에 답한 세션(05-session.mjs sessionRuntime.answered)은 「확인 필요」에서 「작업 중」으로 바뀐다.
  const sessionNow = (s) => {
    if (runtime.sent && s.id === NEW_SESSION_ID) return { ...s, state: runtime.flowDone ? 'done' : NEW_SESSION_STATE_AFTER_SEND, created: at(0), updated: at(0) };
    if (s.state === 'needs' && sessionRuntime.answered[s.id]) return { ...s, state: 'working', updated: at(0) };
    return s;
  };
  const sessions = () => world.sessions.map(sessionNow);

  return [
    //  찍는 사람용: 장면이 이야기의 다음 고비로 넘긴다(예: { flowDone: true }). 값은 shapes.mjs 의 runtime 에 얹힌다.
    ['POST', '/__runtime', (req) => { Object.assign(runtime, req.body || {}); return { ok: true, runtime }; }],
    // ══ 1. 로그인 통과와 워크스페이스 ═══════════════════════════════════════════════════

    // 꼴: src/capabilities/whoami.ts 의 uiMe. 화면은 web/main.ts boot 가 읽고 userId 가 있으면 로그인 화면을 걷는다.
    ['GET', '/api/ui/me', () => ({
      userId: me.id, email: me.email, scopes: ['items', 'context', 'admin', 'db', 'memory'],
      display_name: mem.profile.display_name || me.name, org_name: world.workspace.name,
      avatar: null, avatar_char: null, avatar_color: null,
      teams: [{ id: 1, key: 'marketing', name: me.team }],
      mode: 'normal', read_only: false,
      vis_axes: { project: true, knowledge: true, source: true, shared_folder: true, session_cap: true },
      ui_nav: {}, announcement: null, ui_profile: 'full', usage_url: null, ui_mode: 'v2',
      agent_record: true, agile: true, vault: true, record_session_apply: false,
      //  처음 설정은 끝낸 사람이다(홈에 「이어서 하기」 카드가 서지 않는다).
      //  처음 온 사람의 화면을 찍으려면 fixtures/30-connect.mjs 의 FIRST_VISIT 를 켠다(그 파일이 runtime.firstVisit 으로 알려 준다).
      first_run: !!runtime.firstVisit, welcome_done: !runtime.firstVisit, welcome_pending: !!runtime.firstVisit, welcome_card_hidden: !runtime.firstVisit, onboarding_session: null,
      workspace: { kind: 'team', hub_url: null },
      workspace_registry: { active: false, managed: true, current: world.workspace.slug },
      incognito: false, app_domain: null,
    })],
    ['GET', '/api/ui/auth-config', () => ({ login_redirect_url: '', desktop_login: false })],
    ['GET', '/api/ui/auth/providers', () => ({ providers: [{ kind: 'local', label: '이메일', enabled: true }] })],

    // 왼쪽 위 워크스페이스 칸과 그 메뉴. 꼴: web/v2/switcher.ts listWorkspaces.
    ['GET', '/api/ui/me/workspaces', () => ({
      mode: 'managed', current: world.workspace.slug, hub: '', can_create: true,
      workspaces: [{
        slug: world.workspace.slug, name: world.workspace.name, kind: 'team', state: 'active', role: 'owner', is_primary: false,
        created_at: null, member_count: world.members.length, owner_count: world.members.filter((m) => m.role === 'admin').length, pending_invites: 0,
        face: { char: world.workspace.name.slice(0, 1), color: world.workspace.color }, kind_effective: 'team',
        enter_url: '', id: 'ws-' + world.workspace.id, tenant_state: 'running', is_current: true,
      }],
      invites_for_me: [],
    })],
    // 데스크톱 앱 받기 안내를 세울지. 세우지 않는다. 꼴: web/v2/app-gate.ts.
    ['GET', '/api/ui/me/app-gate', () => ({ state: null, open_url: null, launch_url: null, download: null, workspace: null, can_invite: true, scheme: 'lively' })],

    // ══ 2. 공통 목록 ═════════════════════════════════════════════════════════════════
    //  셸이 홈을 열 때 한꺼번에 받는다(web/v2/main.ts loadData). 프로젝트 화면과 세션 화면도 같은 목록을 읽는다.

    // 구성원. 사람 얼굴과 이름에 쓴다(web/core.ts loadPeopleAvatars).
    ['GET', '/api/ui/dash/members', () => ({ members: world.members.map((m) => memberRow(m, world)) })],
    // 프로젝트. ?slim=1 이면 본문을 뺀다. ?mine=1 이면 내가 팀원인 것만.
    ['GET', '/api/ui/v6/projects', (req) => {
      const mine = req.query.get('mine') === '1';
      const rows = world.projects.filter((p) => !mine || p.members.includes(me.id));
      return { projects: rows.map((p) => projectRow(p, world, { slim: req.query.get('slim') === '1' })), access: { mode: 'invite', enforced: true } };
    }],
    ['GET', '/api/ui/v6/project-lists', () => ({ lists: world.lists.map((l) => listRow(l, world)) })],
    ['GET', '/api/ui/v6/project-folders', () => ({ folders: folderRows(world) })],
    // 새 프로젝트의 공개 방식(워크스페이스 설정). 꼴: src/v6/project-access.ts.
    ['GET', '/api/ui/v6/project-access', () => ({ mode: 'invite', enforced: true })],
    // 즐겨찾기한 리스트와 분류. 없다.
    ['GET', '/api/ui/v6/favorites', () => ({ project_lists: [], categories: [] })],

    // 떠 있는 세션. 상태 표시(작업 중, 확인 필요, 작업 완료, 대기 중)는 이 줄에서 나온다(shapes.mjs terminalSessionRow).
    ['GET', '/api/ui/terminal/sessions', (req) => {
      const only = req.query.get('only');
      return { sessions: sessions().filter((s) => !only || s.id === only).map((s) => terminalSessionRow(s, world)) };
    }],
    // 세션 하나(떠 있는 세션 줄과 같은 꼴). web/v2/main.ts 가 목록에 없는 세션을 열 때 부른다.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)$/, (_req, m) => {
      const s = sessions().find((x) => x.id === decodeURIComponent(m[1]));
      return s ? { session: terminalSessionRow(s, world) } : { __status: 404, __body: { error: 'not_found' } };
    }],
    // 세션 기록(대화 파일) 목록. 떠 있는 세션과 대화 id 가 같으면 화면이 한 줄로 접는다.
    ['GET', '/api/ui/v6/sessions', () => ({ sessions: sessions().map((s) => sessionRow(s, world)), truncated: false })],
    // 내가 열어 둔 세션 창. 사이드바는 이 창이 있는 세션을 목록에 세운다(shapes.mjs sessionInstanceRow).
    ['GET', '/api/ui/app-instances', () => ({ instances: mySessions().map((s) => sessionInstanceRow(sessionNow(s), world)), dismissed_sessions: [] })],
    //  목록에서 치운 세션(지난 세션 앱)은 fixtures/30-connect.mjs 가 답한다.
    // 세션을 열면 화면이 그 세션의 창을 등록한다(web/v2/app-instance.ts ensureSessionAppInstance). 같은 창을 돌려준다.
    //  가져오기, 자료, 사용 가이드처럼 창이 하나뿐인 기본 앱은 열 때마다 같은 창을 돌려준다(ensureSingletonAppInstance).
    ['POST', '/api/ui/app-instances', (req) => {
      const s = sessions().find((x) => x.id === req.body?.subject_ref);
      if (s) return { instance: sessionInstanceRow(s, world) };
      const app = builtinApps(world).find((a) => a.id === req.body?.app_id && a.manifest.instances?.multiplicity === 'single');
      if (app) return { instance: singletonInstanceRow(app, world) };
      return undefined;   // 그 밖의 앱 창(웹 브라우저, 직접 만든 앱)은 그 화면을 맡은 파일이 답한다
    }],
    // 세션을 열었다, 떠났다는 표시. 받기만 한다.
    ['POST', /^\/api\/ui\/terminal\/sessions\/[^/]+\/(seen|leave)$/, () => ({ ok: true })],

    // 프로젝트와 세션마다 기억하는 곁칸 배치. 아직 손댄 적 없는 계정이다. 꼴: web/v2/pane-sync.ts.
    ['GET', '/api/ui/v6/pane-state', () => ({ entries: {}, saved: false })],
    ['POST', '/api/ui/v6/pane-state', () => ({ ok: true })],

    // ══ 3. 셸의 기억 ═════════════════════════════════════════════════════════════════
    //  사람이 고른 것(레일 순서, 최근에 연 앱, 사이드바를 묶는 방식)은 계정에 저장된다(web/v2/shell-prefs.ts).
    //  저장소 이름은 web/v2/rail.ts, side.ts, apps.ts 의 shellPrefStore(...) 에 있다.
    ['GET', '/api/ui/v6/shell-prefs', () => ({ prefs: mem.prefs || defaultShellPrefs(world), saved: true })],
    ['POST', '/api/ui/v6/shell-prefs', (req) => {
      //  화면이 바뀐 저장소만 patch 로 보낸다. 받아서 기억해 두면 누른 뒤(레일 순서, 최근 앱)가 새로고침에도 남는다.
      const cur = { ...(mem.prefs || defaultShellPrefs(world)) };
      for (const [k, v] of Object.entries(req.body?.patch || {})) { if (v == null) delete cur[k]; else cur[k] = v; }
      mem.prefs = cur;
      return { ok: true, saved: true };
    }],

    // ══ 4. 앱 목록 ═══════════════════════════════════════════════════════════════════
    //  [앱] 을 누르면 뜨는 목록은 화면에 들어 있는 앱 표(web/v2/apps.ts APPS)에 이 목록의 기본 앱을 더한 것이다.
    //  이 워크스페이스에는 직접 만든 앱이 없다. 기본 앱은 레포의 apps/builtin/*/lively-app.json 을 그대로 읽는다.
    ['GET', '/api/ui/apps', () => ({ apps: builtinApps(world) })],

    // ══ 5. 홈 입력창 ═════════════════════════════════════════════════════════════════
    //  입력창 아래의 「컴퓨터 · AI · 모델 · 추론」 칸(web/v2/run-picker.ts)이 읽는다.
    ['GET', '/api/ui/terminal/config', (req) => {
      const full = terminalConfig(world);
      if (req.query.get('only') === 'nodes') return { nodes: full.nodes, central: full.central, lastUsedModels: full.lastUsedModels };
      return full;
    }],
    // 내 AI 계정. 중앙 컴퓨터에 Claude 로 로그인해 둔 상태다. 꼴: src/terminal/routes.ts 의 /me/ai-accounts.
    ['GET', '/api/ui/me/ai-accounts', () => aiAccounts(world)],

    // ══ 6. 알림 ══════════════════════════════════════════════════════════════════════
    //  홈 머리줄의 종(web/v2/notify-bell.ts)과 「확인할 것」 화면(#/inbox)이 읽는다.
    //  scope=inbox(기본)는 댓글, 언급처럼 읽을 내용이 있는 알림만 준다. 세션의 확인 필요와 작업 완료는 사이드바의 상태 점이 말하고,
    //  알림으로는 scope=all(브라우저 배너)에만 실린다(src/capabilities/app-notifications.ts).
    ['GET', '/api/ui/me/notifications', (req) => {
      const all = notifications(world, mem).filter((n) => req.query.get('scope') === 'all' || n.kind !== 'session');
      const limit = Number(req.query.get('limit')) || 50;
      return { notifications: all.slice(0, limit), unread: all.filter((n) => !n.read_at).length, scope: req.query.get('scope') || 'inbox' };
    }],
    ['POST', '/api/ui/me/notifications/read', (req) => {
      if (Array.isArray(req.body?.ids)) for (const id of req.body.ids) mem.read.add(String(id)); else mem.readAll = true;
      return { ok: true };
    }],
    // 실시간 통로(web/v2/live-sync.ts startLiveSync). 열어 두고, 홈에서 세션을 만든 때에만 한 줄 보낸다(아래 9. pushSessionEvent).
    ['GET', '/api/ui/notify/stream', (_req, _m, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': ok\n\n');
      mem.streams.add(res);
      res.on('close', () => mem.streams.delete(res));
      return null;
    }],

    // ══ 7. [나] 창 ═══════════════════════════════════════════════════════════════════
    //  레일 맨 아래 얼굴을 누르면 뜬다(web/v2/me-modal.ts). 이름과 팀은 /api/ui/me, 일하는 방식은 liv-profile 에서 읽는다.
    ['GET', '/api/ui/me/liv-profile', () => ({
      work: { at: at(8 * 1440), by: 'self', asis: '온도커피 마케팅 담당입니다. 메뉴 출시 일정, 소개 문구, 프로모션, 인스타그램 게시물을 맡고 있습니다.' },
      answers: [], decisions: [],
      //  처음 보는 사람에게 한 번 보여 주는 안내 영상은 이미 본 것으로 둔다(홈을 가리지 않게).
      share_guide_seen_at: at(8 * 1440), welcome_film_due_at: null, welcome_film_seen_at: at(8 * 1440), intro_seen_at: at(8 * 1440), intro_step: null,
    })],
    ['POST', '/api/ui/me/liv-profile', () => ({ ok: true })],
    // 프로필 칸. 꼴: src/capabilities/delivery/me-self.ts me_profile_get. body_md 는 「AI 개인화」 칸의 글이다.
    ['GET', '/api/ui/me/profile', () => myProfile(world, mem)],
    ['POST', '/api/ui/me/profile', (req) => { Object.assign(mem.profile, req.body || {}); return myProfile(world, mem); }],
    // 계정 · 보안 칸의 로그인 수단. 이메일과 비밀번호로 들어온다. 꼴: src/web.ts 의 GET /api/ui/me/logins.
    ['GET', '/api/ui/me/logins', () => ({ linked: false, email: null, hasPassword: true, oidcAvailable: false, oidcLabel: null })],
    // 알림 칸의 스위치. 전부 켜 둔 기본값이다. 꼴: src/v6/notify-pref-store.ts NotifyPrefs.
    ['GET', '/api/ui/me/notify-prefs', () => ({ prefs: { session_waiting: true, session_done: true, person: true, apps: {}, ...mem.notifyPrefs } })],
    ['POST', '/api/ui/me/notify-prefs', (req) => { Object.assign(mem.notifyPrefs, req.body || {}); return { prefs: { session_waiting: true, session_done: true, person: true, apps: {}, ...mem.notifyPrefs } }; }],
    // AI 계정 칸. 내 Claude 로그인 하나가 있고, 팀 자료 정리도 그 로그인으로 돈다. 꼴: web/lib/ai-account-pane-view.ts AccountsView, WorkAccounts.
    ['GET', '/api/ui/ai/accounts', () => aiAccountsView(world)],
    //  ?detail=1 이 아닌 짧은 꼴은 가져오기 화면이 읽는다. 여기서 답하지 않는다.
    ['GET', '/api/ui/me/headless', (req) => (req.query.get('detail') === '1' ? workAccounts(world) : undefined)],
    //  계정 줄 아래에 적히는 로그인 이메일. 중앙 컴퓨터의 Claude 로그인만 있다(내 컴퓨터에는 로그인하지 않았다).
    ['GET', '/api/ui/me/ai-accounts/identity', (req) => ({ identity: req.query.get('ai') === world.ai.harnessKey && !req.query.get('node') ? world.ai.account : null })],
    //  앱이 쓰는 AI 계정 설정. 따로 정한 것이 없다. 꼴: web/lib/ai-run-consent.ts AiAccountSnapshot.
    ['GET', '/api/ui/ai-account', () => ({ settings: {}, api_key_registered: false, seats: [] })],
    //  「Claude에 연결한 앱」 줄. 아직 확인한 적이 없다(외부 앱은 라이블리 앱으로 연결했다). 내 것을 물을 때만 답한다.
    ['GET', '/api/ui/member-ai-connectors', (req) => (req.query.get('member_id') === me.id
      ? { policy: { allowed: true, state: 'allowed' }, members: [{ member_id: me.id, scan: null, connectors: [] }] } : undefined)],
    // 비밀값 칸. 넣어 둔 것이 없다. 꼴: web/v2/session-secret-pane.ts.
    ['GET', '/api/ui/me/session-secrets', () => ({ secrets: [] })],
    // 내 컴퓨터 칸. 꼴: web/lib/my-computers.ts readMyComputers 가 읽는 것. mine=1 이 아닌 목록(관리 화면)은 여기서 답하지 않는다.
    ['GET', '/api/ui/nodes', (req) => (req.query.get('mine') === '1' ? { nodes: myComputers(world) } : undefined)],

    // ══ 8. 검색 (⌘K) ═════════════════════════════════════════════════════════════════
    //  검색 창(web/v2/omni.ts run)은 종류마다 따로 묻는다: 세션의 대화, 프로젝트와 태스크, 지식, 뜻이 비슷한 지식.
    //  world 의 글에서 낱말이 전부 든 것을 실제로 찾아 준다(search* 함수). 「가격」, 「가을」 말고 다른 낱말을 쳐도 world 에 있으면 나온다.
    //  「자료」 탭은 GET /api/ui/sources?q= 를, 고른 줄의 미리보기는 /v6/projects/<id>, /knowledge/<name> 을 부른다. 그 경로는 각 화면을 맡은 파일이 답한다.
    // 세션의 대화. 꼴: src/v6/conv-index-store.ts ConvSearchResult.
    ['GET', '/api/ui/v6/session-search', (req) => {
      const results = searchSessions(world, sessions().filter((x) => x.owner === me.id), req.query.get('q'));
      return { results, total: results.length, weak: 0, pending: 0, capped: false, cap: 400, loosened: [] };
    }],
    // 고른 세션의 「맞은 말」(미리보기 칸). 꼴: src/v6/conv-index-store.ts SessionHitsResult.
    ['GET', '/api/ui/v6/session-search/hits', (req) => sessionHits(world, sessions(), req.query.get('session_id'), req.query.get('q'))
      || { __status: 404, __body: { error: '세션을 찾을 수 없습니다' } }],
    // 프로젝트와 태스크. ?mode=count 면 개수만. 꼴: src/v6/project-store.ts searchProjects 의 한 줄.
    ['GET', '/api/ui/v6/projects/search', (req) => {
      const rows = searchProjects(world, req.query.get('q'));
      if (req.query.get('mode') === 'count') return { mode: 'count', total: rows.length };
      return { mode: 'snippets', projects: rows.slice(0, Number(req.query.get('limit')) || 20) };
    }],
    // 지식. 꼴: src/v6/knowledge-search.ts searchKnowledge 의 한 줄.
    ['GET', '/api/ui/knowledge-screen/search', (req) => {
      const rows = searchKnowledge(world, req.query.get('q'));
      if (req.query.get('mode') === 'count') return { mode: 'count', total: rows.length };
      return { mode: 'snippets', entries: rows.slice(0, Number(req.query.get('limit')) || 20) };
    }],
    // 낱말은 없지만 뜻이 가까운 지식(맨 아래 「뜻이 비슷한 지식」 묶음). ?text= 로 물을 때만 답한다(?name= 은 위키 화면의 것).
    ['GET', '/api/ui/knowledge/similar', (req) => (req.query.get('text') ? { entries: similarKnowledge(world, req.query.get('text')) } : undefined)],
    // 무엇을 찾았는지 남기는 기록. 받기만 한다.
    ['POST', '/api/ui/v6/search-log', () => ({ ok: true })],

    // ══ 9. 새 세션 만들기 ═════════════════════════════════════════════════════════════
    //  홈 입력창에서 보내면 화면이 세션을 만들고 그 세션 주소(#/s/<id>)로 간다(web/v2/quick-session.ts spawnSession).
    //  프로젝트를 고르지 않았으면 POST /terminal/sessions, 골랐으면 POST /v6/projects/<id>/sessions 다.
    //  ★ 어느 쪽이든 world 의 「출시 일정 정리」 세션(NEW_SESSION_ID)으로 이어 준다. 세션 화면 안의 대화는 세션 화면을 맡은 파일이 낸다.
    ['POST', '/api/ui/terminal/sessions', (req) => createSession(req)],
    ['POST', /^\/api\/ui\/v6\/projects\/\d+\/sessions$/, (req) => createSession(req)],

    // ══ 10. 그 밖에 셸이 부르는 것 ═════════════════════════════════════════════════════
    // 리브(도우미) 세션. 아직 연 적이 없다. 꼴: web/v2/liv-open.ts.
    ['GET', '/api/ui/me/liv/session', () => ({ session_id: null })],
    // 외부 앱 연결 상태. 레일의 가져오기 칸 배지와 가져오기 화면이 읽는다. 꼴: src/capabilities/connect-status.ts ConnectAppStatus.
    ['GET', '/api/ui/org/connect-status', () => connectStatus(world)],
  ];

  function createSession(req) {
    const prompt = typeof req.body?.initialPrompt === 'string' ? req.body.initialPrompt : '';
    Object.assign(runtime, { sent: true, prompt, sentAt: Date.now() });
    const s = sessions().find((x) => x.id === NEW_SESSION_ID);
    const row = terminalSessionRow(s, world);
    if (prompt) { row.lastPrompt = prompt; row.lastPromptAt = sec(at(0)); }
    //  화면은 이미 알고 있는 세션의 줄을 만들기 응답으로 바꾸지 않는다(web/v2/main.ts seedCreated). 실제 서버처럼 '세션이 바뀌었다' 를
    //  실시간 통로로 알려, 사이드바가 목록을 곧바로 다시 읽게 한다(안 보내면 다음 정기 읽기까지 8초쯤 옛 상태로 보인다).
    setTimeout(() => pushSessionEvent(s), 200);
    return { session: row, initialPrompt: prompt };
  }
  /** 세션 사건 한 줄. 꼴: src/v6/notify-bus.ts NotifySessionEvent. 화면은 내용을 읽지 않고 목록을 다시 받는다. */
  function pushSessionEvent(s) {
    const ev = { type: 'session', id: s.id, name: s.name, prev: null, phase: 'busy', key: `guide:${s.id}:busy`, ts: new Date(at(0)).getTime() };
    for (const res of mem.streams) { try { res.write(`event: session\ndata: ${JSON.stringify(ev)}\n\n`); } catch { /* 닫힌 통로 */ } }
  }
}

// ── [나] 창 ───────────────────────────────────────────────────────────────────────
function myProfile(world, mem) {
  const me = world.me;
  return {
    id: me.id, display_name: me.name, nickname: me.nickname || null, use_nickname: false, email: me.email,
    //  「AI 개인화」 칸에 적어 둔 것. 화면이 이 글을 역할, 호칭, 메모 칸으로 다시 읽는다(web/v2/me-modal.ts profileBody 가 쓰는 꼴).
    body_md: '## 내 프로필\n- 역할: 마케팅 담당\n- 호칭: 하늘님\n\n## 추가 메모\n답은 결론부터 짧게 써 주세요.\n표로 정리할 수 있는 내용은 표로 보여 주세요.\n',
    avatar: null, avatar_char: null, avatar_color: null,
    ...mem.profile,
  };
}
function myComputers(world) {
  return world.computers.filter((c) => c.kind !== 'central').map((c) => ({
    id: c.id, name: c.name, platform: 'darwin', enabled: true, online: !!c.online, last_seen: world.at(1), guest: null, host_node: null,
    //  잠자기 설정: 충전 중일 때만 깨어 있는다(web/lib/my-computers.ts awakeSetting).
    keep_awake: { mode: 'ac', active: true, hardware: { battery: true, lid: true, standby: false } },
  }));
}
function aiAccountsView(world) {
  const me = world.me;
  return {
    mine: [{ id: `login:${me.id}:anthropic`, kind: 'login', provider: 'anthropic', owner: me.id, owner_name: me.name, name: null,
      primary: true, via: 'home', state: 'ready', until: null, agents: [], shared: false }],
    workspace: [], is_admin: me.role === 'admin', first: true, agents: [], daily_tokens: 0,
  };
}
function workAccounts(world) {
  const me = world.me;
  const use = { state: 'ok', until: null, via_login: true };
  return {
    harnesses: [
      { key: 'claude', label: 'Claude Code', kind: 'claude_setup_token', connected_at: null },
      { key: 'codex', label: 'Codex', kind: 'codex_auth_json', connected_at: null },
    ],
    mine: { ai: { claude: use, codex: { state: 'none', until: null, via_login: false } }, default: 'claude', fallback: false, using: 'claude', spares: [] },
    team: [{ member: me.id, name: me.name, is_me: true, key: 'claude', partial: false, ...use, spares: [] }],
    runner: { member: me.id, name: me.name, source: 'db', is_me: true },
    is_admin: me.role === 'admin', can_change_runner: true, session_login_allowed: true, separate_login: null,
  };
}

// ── 검색 ───────────────────────────────────────────────────────────────────────────
//  낱말(띄어 쓴 것 전부)이 글에 그대로 들어 있으면 맞은 것으로 친다. 실제 서버의 글자 찾기와 같은 뜻이다.
const wordsOf = (q) => String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
const hasAll = (text, words) => { const t = String(text || '').toLowerCase(); return words.length > 0 && words.every((w) => t.includes(w)); };
/** 본문에서 낱말이 든 줄을 서버의 발췌 꼴(`L<줄 번호>: 글`)로. src/v6/search-util.ts grepSnippet. */
function snippetOf(body, words) {
  const lines = String(body || '').split('\n');
  //  제목 줄(# ...)은 뺀다. 결과 줄의 첫째 줄이 이미 제목이라 같은 글이 두 번 보인다.
  const hit = lines.map((line, i) => [line, i]).filter(([line]) => !line.startsWith('#') && words.some((w) => line.toLowerCase().includes(w))).slice(0, 3);
  if (!hit.length) return firstSentence(body);
  return hit.map(([line, i]) => `L${i + 1}: ${line.trim()}`).join('\n');
}
const STATUS_CATEGORY = { active: 'started', in_progress: 'started', todo: 'unstarted', done: 'done' };

function searchProjects(world, q) {
  const words = wordsOf(q);
  const projects = world.projects.filter((p) => hasAll(p.name + '\n' + p.body, words)).map((p) => ({
    id: p.id, level: 'project', parent_id: null, name: p.name, status: p.status, status_category: STATUS_CATEGORY[p.status] || 'started',
    list_id: p.list ?? null, updated_at: p.updated, archived: false, draft: false, parent_name: null, snippet: snippetOf(p.body, words),
  }));
  const tasks = world.tasks.filter((t) => hasAll(t.name, words)).map((t) => {
    const p = world.projects.find((x) => x.id === t.project);
    return { id: t.id, level: 'task', parent_id: t.project, name: t.name, status: t.status, status_category: STATUS_CATEGORY[t.status] || 'unstarted',
      list_id: null, updated_at: p?.updated || world.at(0), archived: false, draft: false, parent_name: p?.name || null, snippet: '' };
  });
  //  이름에 낱말이 든 것이 먼저, 그다음 최근에 고친 순(서버의 titleFirst 와 같은 차례).
  const inName = (r) => (hasAll(r.name, words) ? 0 : 1);
  return [...projects, ...tasks].sort((a, b) => inName(a) - inName(b) || String(b.updated_at).localeCompare(String(a.updated_at)));
}

function searchKnowledge(world, q) {
  const words = wordsOf(q);
  const inTitle = (k) => (hasAll(k.title, words) ? 0 : 1);
  return world.knowledge.filter((k) => hasAll(k.title + '\n' + k.body, words))
    .sort((a, b) => inTitle(a) - inTitle(b) || String(b.updated).localeCompare(String(a.updated)))
    .map((k) => ({ name: k.name, title: k.title, injection: 'recalled', provenance: 'authored', is_wiki: true,
      summary: firstSentence(k.body), updated_at: k.updated, icon: null, searchable: true, snippet: snippetOf(k.body, words) }));
}
/** 본문의 첫 문장(제목 줄 다음). 지식 한 줄의 요약으로 쓴다. */
function firstSentence(body) {
  return String(body || '').split('\n').map((l) => l.trim()).find((l) => l && !/^[#|\-\d]/.test(l)) || '';
}

/** 낱말은 달라도 뜻이 가까운 지식. 검색어마다 손으로 이어 두었다(world 의 지식끼리 실제로 가까운 것만). 값은 비슷한 정도(0~1). */
const SIMILAR_KNOWLEDGE = {
  가격: [['discount-cap-20', 0.63]],
  할인: [['autumn-menu-pricing', 0.61]],
  말투: [['weekly-meeting-1006', 0.57]],
};
function similarKnowledge(world, text) {
  const words = wordsOf(text);
  const out = [];
  for (const w of words) for (const [name, similarity] of SIMILAR_KNOWLEDGE[w] || []) {
    const k = world.knowledge.find((x) => x.name === name);
    if (k && !hasAll(k.title + '\n' + k.body, words)) out.push({ name: k.name, title: k.title, injection: 'recalled', provenance: 'authored', is_wiki: true,
      summary: firstSentence(k.body), updated_at: k.updated, similarity, snippet: firstSentence(k.body) });
  }
  return out;
}

/** 세션의 사람 말과 AI 말(도구 호출, 확인 요청은 뺀다). 시각은 첫 지시가 세션을 만든 때, 답이 마지막 활동 때다. */
function linesOf(world, s) {
  const turns = (world.transcripts?.[s.id] || []).filter((t) => t.who === 'user' || t.who === 'ai');
  const lines = turns.length ? turns : (lastPromptOf(s, world) ? [{ who: 'user', text: lastPromptOf(s, world) }] : []);
  //  발췌는 한 줄로 편 글이다. 표의 줄(| ... |)은 빼고 잇는다(한 줄로 펴면 칸막이만 늘어선다).
  const flat = (text) => String(text).split('\n').filter((l) => !l.trim().startsWith('|')).join(' ').replace(/\s+/g, ' ').trim().slice(0, 420);
  return lines.map((t, i) => ({ role: t.who === 'ai' ? 'assistant' : 'user', ts: i === 0 ? s.created : s.updated, text: flat(t.text) }));
}
function searchSessions(world, list, q) {
  const words = wordsOf(q);
  const out = [];
  for (const s of list) {
    const lines = linesOf(world, s);
    const hit = lines.filter((l) => hasAll(l.text, words));
    if (!hit.length) continue;
    const best = hit.find((l) => l.role === 'user') || hit[0];
    out.push({
      node_id: s.computer === 'central' ? '' : s.computer, session_id: convId(s), name: s.name, title: lastPromptOf(s, world) || s.name,
      hits: hit.length, at: s.updated, best: { role: best.role, ts: best.ts, text: best.text },
      top: false, fields: [...new Set(hit.map((l) => l.role))], edit: null, tier: 'match', missing: [], loose: [], alias: [], marks: [], nums: [],
      task_no: s.task ?? null, project: world.projects.find((p) => p.id === s.project)?.name || null,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function sessionHits(world, list, sessionId, q) {
  const s = list.find((x) => convId(x) === sessionId || x.id === sessionId);
  if (!s) return null;
  const words = wordsOf(q);
  const lines = linesOf(world, s);
  const hits = lines.map((l, i) => ({ l, i })).filter(({ l }) => hasAll(l.text, words)).map(({ l, i }) => ({
    ...l, terms: words.length, before: lines[i - 1] || null, after: lines[i + 1] || null,
  }));
  return { msgs: lines.length, total: hits.length, hits, edits: [], first: lines[0] || null, last: lines[lines.length - 1] || null, mine: s.owner === world.me.id, marks: [] };
}

// ── 셸의 기억 기본값 ─────────────────────────────────────────────────────────────────
function defaultShellPrefs(world) {
  return {
    lively_v2_rail_main: RAIL_PINNED,
    lively_v2_recent_apps: RECENT_APPS,
    //  사이드바의 세션을 프로젝트별로 묶는다(web/v2/side.ts GROUP_STORE).
    lively_v2_side_group: 'proj',
    //  프로젝트 묶음을 펴 둔다(GRPOPENED_STORE, 키는 'p:<프로젝트 id>').
    lively_v2_side_grpopened: world.projects.map((p) => 'p:' + p.id),
  };
}

// ── 기본 앱 ────────────────────────────────────────────────────────────────────────
//  한 줄의 꼴은 web/v2/app-session.ts fetchSessionApps 가 읽는 것(status, enabled, manifest, source, 공개 상태 칸).
function builtinApps(world) {
  if (!existsSync(BUILTIN_APPS)) return [];
  const out = [];
  for (const dir of readdirSync(BUILTIN_APPS).sort()) {
    const file = path.join(BUILTIN_APPS, dir, 'lively-app.json');
    if (!existsSync(file)) continue;
    let manifest;
    try { manifest = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    out.push({
      id: manifest.id, title: manifest.title, version: manifest.version || '0.1.0', manifest,
      source: { kind: 'builtin', builtin_id: manifest.id }, content_hash: 'builtin-' + manifest.id,
      status: 'active', enabled: true,
      installed_by: 'system', installed_at: world.at(120 * 1440), updated_at: world.at(14 * 1440), updated_by: 'system',
      edit_mode: 'all', edit_members: [], builtin_version: manifest.version || '0.1.0', current_version_no: null,
      visibility: 'all', published_version_no: null, published_at: null, published_by: null, made_by: null, owner_member: null,
      origin_app_id: null, folder_limit_gb: null, icon: manifest.icon || null,
      can_edit: false, origin: null, view: 'installed', is_owner: false, draft: null, build_session: null, empty: false,
      can_publish: false, can_unpublish: false, folder: {},
    });
  }
  return out;
}

/** 창이 하나뿐인 기본 앱의 창. 꼴: web/v2/app-instance.ts AppInstanceRecord. */
function singletonInstanceRow(app, world) {
  const m = app.manifest;
  return {
    id: 'inst-' + m.id, app_id: m.id, owner_member: world.me.id, project_id: null,
    subject_kind: 'singleton', subject_ref: m.id, page_key: null, title: m.title, state: {},
    execution_host_kind: null, execution_host_id: null, status: 'active',
    created_at: world.at(8 * 1440), updated_at: world.at(0), closed_at: null, closed_reason: null,
    app: { id: m.id, title: m.title, source: { kind: 'builtin' }, instances: m.instances, system: m.system || null, runtime: null, ui: { pages: [] }, server: false, icon: m.icon || null },
    worker: null,
  };
}

// ── 홈 입력창: 고를 수 있는 AI 와 컴퓨터 ───────────────────────────────────────────────
//  꼴: src/terminal/routes.ts 의 GET /terminal/config. AI 표는 src/terminal/catalog.ts HARNESSES 에서 Claude Code 한 줄을 옮겼다.
function terminalConfig(world) {
  const model = String(world.ai.model).toLowerCase();   // 'Opus' 를 'opus' 로
  const mac = world.computers.filter((c) => c.kind !== 'central');
  return {
    roots: [{ key: 'personal', label: '내 폴더' }, { key: 'shared', label: '공유 폴더' }],
    harnesses: [
      { key: world.ai.harnessKey, label: world.ai.harness, bin: 'claude', provider: { id: 'anthropic', label: world.ai.provider },
        login: true, hasAutoApprove: true, autoApproveFlag: '--dangerously-skip-permissions',
        flags: [
          { name: '--model', label: '모델', desc: '', type: 'select', choices: ['', 'fable', 'opus', 'sonnet', 'haiku'], default: 'opus' },
          { name: '--effort', label: '추론강도(effort)', desc: '', type: 'select', choices: ['', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
        ],
        hasAutoMode: true, hasAskMode: true, runtime: { model: true, effort: true, both: false } },
      { key: 'shell', label: '셸', bin: '', provider: { id: 'shell', label: '셸' }, login: false, hasAutoApprove: false, autoApproveFlag: '', flags: [],
        hasAutoMode: false, hasAskMode: false, runtime: { model: false, effort: false, both: false } },
    ],
    members: world.members.map((m) => ({ id: m.id, name: m.name, kind: 'human' })),
    profile: { multiprofile: true, dir: '', provisioned: true, loggedIn: true, active: true },
    os: { ready: true, provisioned: true, osUser: 'box_haneul', loggedInHarnesses: [world.ai.harnessKey], loggedIn: true, orphanHome: false },
    //  내 컴퓨터. 켜져 있지만 그 컴퓨터에는 AI 로그인을 해 두지 않아, 「자동」은 중앙 컴퓨터에서 연다(world 의 세션이 모두 중앙에서 돈다).
    //  내 컴퓨터에서 열리게 하려면 logins 의 값을 true 로 바꾼다(web/v2/run-prefs.ts defaultNodeId).
    nodes: mac.map((c) => ({
      id: c.id, name: c.name, kind: 'member', shared: false, mine: true, online: !!c.online, connectedAt: sec(world.at(3 * 60)),
      sessions: 0, harnesses: [world.ai.harnessKey, 'shell'], models: null, logins: { [world.ai.harnessKey]: false },
      memberProfile: false, remoteAi: false, platform: 'darwin',
    })),
    central: { models: null },
    lastUsedModels: { [world.ai.harnessKey]: { '--model': model, '--effort': 'high' } },
  };
}

function aiAccounts(world) {
  const key = world.ai.harnessKey;
  const mac = world.computers.filter((c) => c.kind !== 'central');
  return {
    devices: mac.map((c) => ({ id: c.id, name: c.name, online: !!c.online, mine: true, shared: false, memberProfile: false,
      harnesses: [key, 'shell'], logins: { [key]: false }, remoteAi: false, hardware: { battery: true, lid: true } })),
    accounts: [
      { key, label: world.ai.harness, scope: 'isolated', where: '중앙 컴퓨터의 내 세션 홈', loggedIn: true, canLogout: true, how: 'file', installed: true },
      //  아직 로그인하지 않은 AI 한 줄. 가져오기 화면의 그 카드에 [로그인]이 선다.
      { key: 'codex', label: 'Codex', scope: 'isolated', where: '중앙 컴퓨터의 내 세션 홈', loggedIn: false, canLogout: false, how: 'file', installed: true },
    ],
  };
}

// ── 알림 ───────────────────────────────────────────────────────────────────────────
//  한 줄의 꼴: web/v2/notifications.ts AppNotification. 댓글과 언급의 제목과 주소는 서버가 만든다(src/v6/comment-notify.ts commentTitle).
function notifications(world, mem) {
  const name = (id) => world.members.find((m) => m.id === id)?.name || '';
  const project = (id) => world.projects.find((p) => p.id === id);
  //  이름 뒤의 조사(이/가). src/v6/notify-store.ts withSubjectParticle 과 같은 규칙.
  const subj = (w) => { const c = w.charCodeAt(w.length - 1); return w + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '이' : '가'); };
  const rows = [
    ...world.notifications.map((n) => ({ ...n, minutesAgo: null })),
    ...EXTRA_NOTIFICATIONS.map((n) => ({ ...n, at: world.at(n.minutesAgo) })),
  ].map((n) => {
    const read = n.read || mem.readAll || mem.read.has(String(n.id));
    const base = { id: String(n.id), member_id: world.me.id, dedupe_key: 'guide:' + n.id, created_at: n.at, read_at: read ? n.at : null };
    if (n.kind === 'comment' || n.kind === 'mention') {
      const p = project(n.project);
      const title = n.kind === 'mention' ? `${subj(name(n.who))} 「${p.name}」에서 나를 언급했어요` : `${subj(name(n.who))} 「${p.name}」에 댓글을 남겼어요`;
      return { ...base, app_id: 'system', kind: n.kind, title, body: n.text, href: `#/projects2/p/${p.id}`, actor: n.who, actor_name: name(n.who) };
    }
    //  세션 알림(확인 필요, 작업 완료). scope=all 에만 실린다.
    return { ...base, app_id: 'ai-session', kind: 'session', title: n.title, body: n.text, href: `#/s/${n.session}`, actor: null, actor_name: null };
  });
  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

// ── 외부 앱 연결 상태 ────────────────────────────────────────────────────────────────
//  앱의 차례와 이름은 src/capabilities/connect-status.ts 의 표. 상태는 world.connectors 에서 온다(구글은 드라이브와 지메일이 한 앱이다).
function connectStatus(world) {
  const APPS = [
    ['slack', '슬랙', ['app', 'ai']], ['notion', '노션', ['app', 'ai']], ['linear', '리니어', ['app']], ['github', '깃허브', ['app', 'token']],
    ['gitlab', '깃랩', ['token']], ['google', '구글', ['app', 'ai']], ['outlook', '아웃룩', ['app', 'ai']], ['onedrive', '원드라이브', ['ai']],
    ['dropbox', '드롭박스', ['ai']], ['clickup', '클릭업', ['token']], ['figma', '피그마', ['token']], ['zotero', '조테로', ['token']],
  ];
  const of = (key) => world.connectors.find((c) => c.key === key) || null;
  return {
    variant: 'managed', prereq: { vault_ready: true, callback_url: '' }, can_collect: true, gateway_url: '',
    apps: APPS.map(([app, label, kinds]) => {
      const c = of(app);
      const connected = !!c?.connected, collecting = !!c?.collecting;
      const connectionOnly = app === 'outlook' || app === 'onedrive' || app === 'dropbox';
      return {
        app, label, skill: 'liv-connect-' + app, can_register: false, tools_on: true, connect_url: '',
        app_ready: true, me_connected: connected, collecting,
        next: collecting ? 'collecting' : connected ? 'set_scope' : 'connect', note: null,
        routes: kinds.map((kind) => ({
          kind,
          state: kind === 'ai' ? 'connect' : collecting ? 'collecting' : connected ? 'set_scope' : 'connect',
          ...(kind === 'ai' ? { ai_app: app === 'google' ? 'gmail' : app } : {}),
          ...(connectionOnly ? { connection_only: true } : {}),
        })),
        recommended: 0, blocked_before: [], can_edit_registration: false, stalled_collectors: [],
      };
    }),
  };
}
