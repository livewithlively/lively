// 프로젝트 화면의 응답: 프로젝트 앱(리스트, 태스크, 보드, 테이블, 타임라인), 프로젝트 전체 화면, [공유] 창, 태스크 창, 새 프로젝트 창.
//  프로젝트, 리스트, 폴더, 세션의 공통 목록은 00-shell.mjs 가 답한다. 여기서는 그 뒤에 프로젝트 화면만 부르는 것을 답한다.
//  줄의 꼴은 ../shapes.mjs 의 함수로 만들고, world.mjs 에 없는 값(태스크의 시작일과 설명, 댓글, 파일, 작업 기록)은
//  아래 「이 파일에서만 쓰는 예시 값」에 같은 이야기(온도커피, 가을 메뉴 출시)로 지어 두었다.
//
//  구역
//   1. 프로젝트 앱이 처음 부르는 것 (컬럼, 상태 체계, 사이드바의 접힘, 저장된 뷰, 태그)
//   2. 프로젝트 하나 (전체 화면의 위젯들이 나눠 쓰는 응답)
//   3. 프로젝트 전체 화면의 위젯 (세션 기록, 댓글, 추천 지식, 공유 폴더와 파일 내용, 작업 기록)
//   4. 태스크 창
//   5. 타임라인 뷰의 하위 작업
//   6. 새 프로젝트 창이 부르는 것
//   7. 누른 뒤 (프로젝트 고치기, [공유] 창의 저장, 지식 잇기, 태스크 고치기, 댓글 쓰기)
//
//  가짜 게이트웨이가 떠 있는 동안 화면에서 고친 것은 기억해 두었다가 다시 그릴 때 돌려준다. 게이트웨이를 다시 띄우면 처음으로 돌아간다.
import { convId, projectRow, sessionRow, taskRow } from '../shapes.mjs';

// ── 이 파일에서만 쓰는 예시 값 ────────────────────────────────────────────────────────
//  world.mjs 는 태스크의 이름, 상태, 담당자, 마감만 가진다. 화면이 더 그리는 것을 여기에 보탠다.

/** 태스크마다 보태는 것. start: 시작일(타임라인의 막대는 시작일부터 마감일까지다), priority: 우선순위, desc: 태스크 창의 본문. */
const TASK_EXTRA = {
  1011: { start: '2026-10-05', desc: '지난주 회의에서 정한 출시 일정을 표로 정리합니다.\n\n- 10월 14일 메뉴 소개 문구 확정\n- 10월 15일 원가표 검토 마감\n- 10월 16일 매장 공지문 배포\n- 10월 20일 전 매장 출시' },
  1012: { start: '2026-10-12', priority: 'high', desc: '가을 메뉴 4종의 소개 문구를 메뉴마다 두 문장으로 씁니다.\n\n- 밤 라떼, 무화과 크림 라떼, 단호박 스콘, 배 에이드\n- 「브랜드 말투 안내」를 따릅니다. 재료와 맛을 먼저 말합니다.\n- 가격은 「가을 메뉴 가격 정책」의 값을 씁니다.\n- 10월 14일까지 확정합니다.' },
  1013: { start: '2026-10-12', desc: '시식 후기 설문 응답 128건에서 자주 나온 의견을 메뉴별로 요약합니다.' },
  1014: { start: '2026-10-13', priority: 'high', desc: '가을 메뉴 4종의 원가표를 검토합니다. 원두 납품 단가가 10월에 바뀐 것을 반영합니다.' },
  1015: { start: '2026-10-14', desc: '출시일과 메뉴 4종, 쿠폰 사용 방법을 담은 매장 공지문을 만듭니다.' },
  1021: { start: '2026-10-12', priority: 'normal', desc: '출시 첫 주에 쓸 할인 쿠폰 문구를 세 가지 안으로 씁니다. 할인율은 15%입니다.' },
  1022: { start: '2026-10-14', desc: '출시 첫 주 프로모션의 날짜별 일정을 표로 만듭니다.' },
  1031: { start: '2026-10-14', desc: '10월 3주차 게시물 세 건의 문구를 씁니다.' },
  1041: { start: '2026-10-08', priority: 'normal', desc: '매장마다 다른 오픈 체크리스트를 한 문서로 맞춥니다.' },
  1042: { start: '2026-10-15', desc: '매장별 마감 정산 절차를 비교해 하나로 정리합니다.' },
};

/**
 * 초대한 사람만 보는 프로젝트. [공유] 창에 구성원 목록과 「전체 공개로 바꾸기」가 서려면 이 표시가 있어야 한다(web/lib/proj-access.ts isPrivateProj).
 *  world.projects 의 줄이 inviteOnly 를 갖게 되면 그 값을 먼저 쓴다.
 */
const INVITE_ONLY = new Set([101, 102, 103]);

/**
 * 초안 프로젝트. 홈 입력창에서 프로젝트 칸을 비우고 보낸 세션이 저절로 만든 것이다(사이드바 「초안」 줄).
 *  ★ 프로젝트 목록(GET /api/ui/v6/projects)은 00-shell.mjs 가 답하므로, 이 줄이 목록에 서려면 world.projects 에 같은 id 의 줄이 있어야 한다.
 *  world 에 그 줄이 생기면 world 의 것을 쓰고, 없으면 이 값으로 주소(#/projects2/p/106)를 열었을 때의 응답만 낸다.
 */
export const DRAFT_PROJECT = {
  id: 106, list: null, name: '매장 음악 재생목록', status: 'active', draft: true, owner: 'haneul-kim', members: ['haneul-kim'],
  minutesAgo: { created: 26 * 60, updated: 25 * 60 },
  body: '> ⚙ 세션의 첫 지시에서 **자동 생성**된 프로젝트입니다. 제목, 본문, 분류는 작업이 구체화되면 보강됩니다.\n\n## 첫 지시(원문)\n\n가을에 매장에서 틀 음악 재생목록을 시간대별로 추천해 줘.',
};
/** 그 초안 프로젝트를 만든 세션. 어제 끝나서 지금은 떠 있지 않고 기록으로만 남아 있다(world.sessions 의 줄과 같은 꼴). */
const DRAFT_SESSION = {
  id: 'box-haneul-kim-f6a7b8c9', name: '매장 음악 재생목록', project: DRAFT_PROJECT.id, owner: 'haneul-kim', computer: 'central',
  minutesAgo: { created: 26 * 60, updated: 25 * 60 }, prompt: '가을에 매장에서 틀 음악 재생목록을 시간대별로 추천해 줘.',
};

/** 프로젝트에 달린 댓글(본문 위젯의 댓글 칸). world.notifications 와 00-shell.mjs 의 알림에 나오는 댓글과 같은 글이다. */
const PROJECT_COMMENTS = {
  101: [
    { id: 5101, who: 'doyun-lee', minutesAgo: 2 * 1440 + 180, text: '매장 공지문 시안은 금요일 오전에 공유하겠습니다.' },
    { id: 5102, who: 'haneul-kim', minutesAgo: 62, text: '소개 문구에 가격을 넣으려고 합니다. 원가표 검토는 언제쯤 끝날까요?' },
    { id: 5103, who: 'seojun-park', minutesAgo: 48, text: '원가표 검토는 목요일 오전까지 올리겠습니다.' },
  ],
  102: [
    { id: 5201, who: 'yuna-choi', minutesAgo: 26 * 60, text: '쿠폰 할인율은 15%로 확정할게요.' },
  ],
  103: [
    { id: 5301, who: 'doyun-lee', minutesAgo: 95, text: '@김하늘 3주차 게시물 문구 초안 올렸어요. 내일 오전까지 봐 주세요.' },
  ],
};

/** 태스크에 달린 댓글(태스크 창 오른쪽의 활동 칸). */
const TASK_COMMENTS = {
  1012: [
    { id: 6101, who: 'doyun-lee', minutesAgo: 3 * 60 + 10, text: '무화과 크림 라떼는 사진이 크게 들어가서 문구가 짧으면 좋겠어요.' },
    { id: 6102, who: 'haneul-kim', minutesAgo: 3 * 60, text: '네. 메뉴마다 두 문장 안으로 맞출게요.' },
  ],
  1014: [
    { id: 6201, who: 'seojun-park', minutesAgo: 20 * 60, text: '10월 원두 단가가 반영된 표로 다시 보고 있습니다.' },
  ],
};

/** 프로젝트에 이어 둔 지식(「연결된 지식」 위젯). name 은 world.knowledge 의 name. */
const LINKED_KNOWLEDGE = {
  101: { required: ['autumn-menu-pricing', 'brand-voice', 'weekly-meeting-1006'], produced: [] },
  102: { required: ['discount-cap-20', 'autumn-menu-pricing'], produced: [] },
  103: { required: ['brand-voice'], produced: [] },
  104: { required: ['store-open-checklist', 'hygiene-daily'], produced: [] },
  105: { required: [], produced: ['store-open-checklist'] },
};
/** 「연결된 지식」 위젯 아래의 추천. [지식 name, 비슷한 정도(0~1)]. 이미 이어 둔 지식은 넣지 않는다. */
const RECOMMENDED_KNOWLEDGE = {
  101: [['discount-cap-20', 0.68], ['review-top-requests', 0.61], ['inquiry-allergy', 0.52]],
  102: [['weekly-meeting-1006', 0.66], ['brand-voice', 0.55]],
  103: [['autumn-menu-pricing', 0.6], ['review-top-requests', 0.54]],
  104: [['inquiry-allergy', 0.58]],
};

/**
 * 프로젝트의 공유 폴더. '' 은 맨 위, 그 밖의 열쇠는 하위 폴더의 경로다.
 *  파일 이름과 올린 때는 world.sources 의 같은 파일과 맞춘다(크기는 world.sources 에 있으면 그 값을 쓴다).
 *  text 가 있는 파일은 카드에 내용 미리보기가 선다(web/v2/file-preview.ts). knowledge 는 그 지식의 본문을 파일 내용으로 쓴다는 뜻이다.
 *  ★ 같은 이름의 파일은 「자료」 화면(20-knowledge.mjs 의 FILES)에도 나온다. 두 화면에서 같은 글이 보이도록 내용을 똑같이 적었다.
 */
const PROJECT_FILES = {
  101: {
    '': [
      { name: '회의록', type: 'dir', minutesAgo: 7 * 1440 },
      { name: '가을_메뉴_출시_일정.html', minutesAgo: 2 * 1440, text: '<!doctype html><html lang="ko"><meta charset="utf-8"><title>가을 메뉴 출시 일정</title><style>body{font:15px/1.6 system-ui,sans-serif;margin:28px;color:#1f2430}h1{font-size:22px}table{border-collapse:collapse;width:100%;margin-top:14px}th,td{border:1px solid #d9dde5;padding:9px 12px;text-align:left}th{background:#f3f5f9}</style><h1>가을 메뉴 출시 일정</h1><p>10월 6일 주간 회의에서 정한 대로 정리했습니다.</p><table><tr><th>날짜</th><th>할 일</th><th>담당</th></tr><tr><td>10월 14일</td><td>메뉴 소개 문구 확정</td><td>김하늘</td></tr><tr><td>10월 15일</td><td>원가표 검토</td><td>박서준</td></tr><tr><td>10월 16일</td><td>매장 공지문 배포</td><td>이도윤</td></tr><tr><td>10월 20일</td><td>전 매장 출시</td><td>최유나</td></tr></table></html>' },
      { name: '시식_후기_설문.csv', minutesAgo: 58, text: '응답 번호,매장,메뉴,점수,의견\n1,성수점,밤 라떼,5,단맛이 적당하고 밤 향이 진해요\n2,성수점,배 에이드,3,조금 달아요\n3,합정점,단호박 스콘,4,데워 주시면 더 좋겠어요\n4,합정점,무화과 크림 라떼,5,크림이 맛있어요\n5,망원점,배 에이드,3,시럽을 줄이면 좋겠어요\n6,망원점,밤 라떼,4,따뜻한 것도 맛있어요\n7,연남점,무화과 크림 라떼,4,크림을 더 올려 주세요\n8,연남점,단호박 스콘,5,가을에 잘 어울려요\n' },
      { name: '가을_메뉴_소개_문구_초안.md', minutesAgo: 30, text: '# 가을 메뉴 소개 문구 초안\n\n- 밤 라떼: 구운 밤을 갈아 넣었습니다.\n- 무화과 크림 라떼: 무화과 조림 위에 크림을 올렸습니다.\n- 단호박 스콘: 단호박을 넣어 구웠습니다.\n- 배 에이드: 배를 졸여 만든 시럽을 씁니다.\n' },
    ],
    '회의록': [
      { name: '10월_2주차_주간_회의.md', minutesAgo: 7 * 1440, knowledge: 'weekly-meeting-1006' },
    ],
  },
  102: { '': [{ name: '쿠폰_문구_3안.md', minutesAgo: 120, text: '# 쿠폰 문구 3안\n\n할인은 15%입니다. 정가의 20%를 넘기지 않습니다.\n\n1. 가을 메뉴 첫 주, 15% 쿠폰을 드립니다.\n2. 밤 라떼가 나왔습니다. 첫 주에는 15% 할인합니다.\n3. 가을 한 잔, 이번 주에는 15% 가볍게.\n' }] },
};

/**
 * 작업 기록(「작업 타임라인」 위젯. 기본 배치에서는 숨겨져 있고 배치 편집에서 꺼낸다). AI 가 세션에서 한 일을 남긴 것이다.
 *  type: feature, fix, research, review, chore, decision (src/capabilities/delivery/activity.ts 의 열거값).
 *  summary 는 「중분류 - 내용」 꼴이다(web/projects/detail-hub-model.ts splitSummary).
 */
const PROJECT_ACTIVITIES = {
  101: [
    { id: 7101, who: 'haneul-kim', type: 'research', session: 'box-haneul-kim-b2c3d4e5', minutesAgo: 30, summary: '소개 문구 - 브랜드 말투 안내와 가격 정책을 읽고 메뉴 4종의 재료를 확인', refs: ['brand-voice', 'autumn-menu-pricing'] },
    { id: 7102, who: 'haneul-kim', type: 'research', session: 'box-haneul-kim-c3d4e5f6', minutesAgo: 50, summary: '시식 후기 - 설문 응답 128건을 읽고 자주 나온 의견을 메뉴별로 묶음', refs: [] },
    { id: 7103, who: 'seojun-park', type: 'review', session: null, minutesAgo: 20 * 60, summary: '원가 - 10월 원두 단가를 반영해 밤 라떼와 배 에이드 원가를 다시 계산', refs: [] },
    { id: 7104, who: 'doyun-lee', type: 'feature', session: null, minutesAgo: 1 * 1440 + 3 * 60, summary: '공지문 - 지난 시즌의 매장 공지문을 읽고 이번 공지문에 넣을 항목을 정리', refs: [] },
    { id: 7105, who: 'haneul-kim', type: 'feature', session: 'box-haneul-kim-a1b2c3d4', minutesAgo: 2 * 1440, summary: '일정 - 지난주 회의에서 정한 출시 일정을 표로 정리하고 파일로 저장', refs: ['weekly-meeting-1006'] },
    { id: 7106, who: 'haneul-kim', type: 'decision', session: 'box-haneul-kim-a1b2c3d4', minutesAgo: 2 * 1440 + 20, summary: '일정 - 소개 문구는 10월 14일, 공지문은 10월 16일까지로 확정', refs: ['weekly-meeting-1006'] },
  ],
};

export default function routes(world) {
  const me = world.me;
  const at = world.at;
  const nameOf = (id) => world.members.find((m) => m.id === id)?.name || id || '';
  const allProjects = () => (world.projects.some((p) => p.id === DRAFT_PROJECT.id) ? world.projects : [...world.projects, draftProject()]);
  const projectOf = (id) => allProjects().find((p) => p.id === Number(id)) || null;
  const draftProject = () => ({ ...DRAFT_PROJECT, created: at(DRAFT_PROJECT.minutesAgo.created), updated: at(DRAFT_PROJECT.minutesAgo.updated) });

  // 가짜 게이트웨이가 떠 있는 동안만 기억하는 것(다시 띄우면 처음으로 돌아간다).
  const mem = {
    sidePrefs: null,           // 사이드바에서 접은 폴더(POST /v6/side-prefs)
    taskPatch: new Map(),      // 태스크 id 마다, 화면에서 고친 칸(POST /v6/tasks/<id>)
    projectPatch: new Map(),   // 프로젝트 id 마다, 화면에서 고친 칸(이름, 본문, 상태, 공개 범위)
    members: new Map(),        // 프로젝트 id 마다, [공유] 창에서 저장한 구성원
    knowledge: new Map(),      // 프로젝트 id 마다, 「연결된 지식」에서 잇거나 끊은 뒤의 { required, produced }
    projectComments: new Map(),   // 프로젝트 id 마다, 화면에서 쓴 댓글
    taskComments: new Map(),      // 태스크 id 마다, 화면에서 쓴 댓글
    nextId: 9000,
  };

  // ── 줄 만들기 ───────────────────────────────────────────────────────────────────

  /** 이 태스크를 맡은 세션. 꼴: src/v6/session-task.ts TaskSessionRef. 태스크 창의 단추가 이것이 있으면 「세션으로 가기」, 없으면 「세션 열기」가 된다. */
  const sessionsOfTask = (taskId) => world.sessions.filter((s) => s.task === taskId)
    .map((s) => ({ id: s.id, label: s.name, owner: s.owner, order: 1, count: 1, current: true }));

  /** 태스크 한 줄(프로젝트 상세의 tasks[] 와 타임라인의 하위 작업). shapes.mjs taskRow 에 이 파일의 값과 화면에서 고친 값을 얹는다. */
  const fullTask = (t) => {
    const extra = TASK_EXTRA[t.id] || {};
    return {
      ...taskRow(t, world),
      description: extra.desc || '', start_date: extra.start || null, priority: extra.priority || null,
      sessions: sessionsOfTask(t.id),
      ...(mem.taskPatch.get(t.id) || {}),
    };
  };
  const tasksOf = (projectId) => world.tasks.filter((t) => t.project === projectId).map(fullTask);

  /** 구성원 한 줄. 프로젝트 상세의 members[] 는 목록의 것보다 칸이 많다(src/v6/project-store.ts getProject). */
  const memberOf = (p, id, i) => ({ member_id: id, role: 'member', sort: i, added_at: p.created, display_name: nameOf(id), status_message: null });

  /** 지식 한 줄(프로젝트에 이어 둔 것). */
  const linkedKnowledge = (name, relation) => {
    const k = world.knowledge.find((x) => x.name === name);
    return k ? { name: k.name, relation, title: k.title, injection: 'recalled', provenance: 'authored', lifecycle: 'active' } : null;
  };

  /** 댓글 한 줄. 꼴: src/v6/task-detail-store.ts 의 feed(kind 'comment'). */
  const commentRow = (c) => ({ kind: 'comment', id: c.id, ts: c.ts || at(c.minutesAgo), actor: c.who, reply_to: null, display_name: nameOf(c.who), body: c.text, reactions: [] });
  /** 바뀐 내역 한 줄(kind 'event'). field: created, status, assignee, due_date, priority, description 등. 화면은 web/taskmodal/activity.ts pjvtmEvent 가 그린다. */
  const eventRow = (id, who, minutesAgo, field, label, from, to) => ({ kind: 'event', id: 'e' + id, ts: at(minutesAgo), actor: who, display_name: nameOf(who), field, ...(label ? { label, from, to } : {}) });
  const byTime = (a, b) => String(a.ts).localeCompare(String(b.ts));

  const projectFeed = (p) => [
    eventRow(p.id + '-1', p.owner, minutesSince(p.created), 'created'),
    ...(PROJECT_COMMENTS[p.id] || []).map(commentRow),
    ...(mem.projectComments.get(p.id) || []).map(commentRow),
  ].sort(byTime);

  const taskFeed = (t, p) => {
    const made = minutesSince(p.created) - 30;
    const rows = [eventRow(t.id + '-1', p.owner, made, 'created')];
    if (t.assignee) rows.push(eventRow(t.id + '-2', p.owner, made - 2, 'assignee', '담당자', null, nameOf(t.assignee)));
    if (t.due) rows.push(eventRow(t.id + '-3', p.owner, made - 3, 'due_date', '마감일', null, t.due));
    const s = world.sessions.find((x) => x.task === t.id);
    if (t.status !== 'todo') rows.push(eventRow(t.id + '-4', t.assignee || p.owner, s ? minutesSince(s.created) : made - 60, 'status', '상태', 'todo', 'in_progress'));
    if (t.status === 'done') rows.push(eventRow(t.id + '-5', t.assignee || p.owner, s ? minutesSince(s.updated) : made - 120, 'status', '상태', 'in_progress', 'done'));
    return [...rows, ...(TASK_COMMENTS[t.id] || []).map(commentRow), ...(mem.taskComments.get(t.id) || []).map(commentRow)].sort(byTime);
  };
  /** ISO 시각이 지금(world.now)에서 몇 분 전인가. */
  function minutesSince(iso) { return Math.round((new Date(world.now).getTime() - new Date(iso).getTime()) / 60000); }

  /** 프로젝트 하나. 꼴: src/v6/project-store.ts getProject(프로젝트 행 + list, members, tasks, categories, knowledge, edges, fields, tags, time, repos, attachments). */
  const projectDetail = (p) => {
    const list = world.lists.find((l) => l.id === p.list) || null;
    const linked = linkedOf(p.id);
    const memberIds = mem.members.get(p.id) || p.members;
    return {
      ...projectRow(p, world),
      name_source: p.draft === true ? 'auto' : 'human',
      draft: p.draft === true, invite_only: p.draft === true || (p.inviteOnly ?? INVITE_ONLY.has(p.id)),
      list: list ? { id: list.id, name: list.name } : null,
      members: memberIds.map((id, i) => memberOf(p, id, i)),
      tasks: tasksOf(p.id),
      categories: [],
      knowledge: {
        required: linked.required.map((n) => linkedKnowledge(n, 'required')).filter(Boolean),
        produced: linked.produced.map((n) => linkedKnowledge(n, 'produced')).filter(Boolean),
      },
      edges: { outgoing: [], incoming: [] },
      fields: [], tags: [],
      time: { entries: [], total_seconds: 0, running: null },
      repos: [], field_values: {}, attachments: [],
      ...(mem.projectPatch.get(p.id) || {}),
    };
  };
  /** 공유 폴더 파일의 내용과 크기. */
  const fileText = (f) => f.text ?? world.knowledge.find((k) => k.name === f.knowledge)?.body ?? '';
  const fileSize = (f) => world.sources.find((x) => x.title === f.name)?.size || Buffer.byteLength(fileText(f));
  const linkedOf = (id) => mem.knowledge.get(id) || LINKED_KNOWLEDGE[id] || { required: [], produced: [] };
  const patchProject = (id, patch) => mem.projectPatch.set(id, { ...(mem.projectPatch.get(id) || {}), ...patch });
  /** 새 프로젝트의 공개 방식. 초대제다(프로젝트 목록과 상세 응답에 함께 실린다. src/v6/project-access.ts projectAccessInfo). */
  const ACCESS = { mode: 'invite', enforced: true };

  return [
    // ══ 1. 프로젝트 앱이 처음 부르는 것 ═══════════════════════════════════════════════
    //  프로젝트 앱(#/projects2)은 web/projects/board.ts renderProjectsV2 가 그린다. 프로젝트, 리스트, 폴더, 세션은 셸의 응답을 그대로 쓴다.

    // 표에 직접 더한 컬럼. 더한 것이 없다. 꼴: src/v6/task-field-store.ts 의 보드 필드(anchorId 는 컬럼 정의를 매다는 숨은 프로젝트의 id).
    ['GET', '/api/ui/v6/board-fields', () => ({ anchorId: 1, fields: [], valuesByProject: {} })],
    // 워크스페이스가 따로 정한 상태 체계. 없다(할 일, 진행 중, 완료의 기본 세 단계를 쓴다). 꼴: src/v6/status-template-store.ts.
    ['GET', '/api/ui/v6/status-templates', () => ({ templates: [], default_id: null, default: null })],
    // 사이드바에서 접어 둔 폴더. 접은 것이 없다. 꼴: src/v6/side-pref-store.ts (web/projects/state.ts pjvSidePrefsLoad 가 읽는다).
    ['GET', '/api/ui/v6/side-prefs', () => ({ folder_closed: [], folder_open: [], ...(mem.sidePrefs || {}), saved: true })],
    ['POST', '/api/ui/v6/side-prefs', (req) => { mem.sidePrefs = { folder_closed: req.body?.folder_closed || [], folder_open: req.body?.folder_open || [] }; return { ok: true, saved: true }; }],
    // 저장해 둔 뷰와 태그. 없다(web/projects/filters.ts pjvSavedViewMenu, web/taskmodal/tags.ts).
    ['GET', '/api/ui/v6/project-views', () => ({ views: [] })],
    ['GET', '/api/ui/v6/tags', () => ({ tags: [] })],

    // ══ 2. 프로젝트 하나 ═════════════════════════════════════════════════════════════
    //  프로젝트 전체 화면(#/projects2/p/<id>, web/projects/detail.ts renderProjectV2Detail)과 「태스크」 뷰에서 프로젝트 줄을 펼칠 때 부른다.
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)$/, (_req, m) => {
      const p = projectOf(m[1]);
      return p ? { project: projectDetail(p), access: ACCESS } : { __status: 404, __body: { error: '프로젝트를 찾을 수 없습니다' } };
    }],

    // ══ 3. 프로젝트 전체 화면의 위젯 ═══════════════════════════════════════════════════
    //  위젯들은 web/projects/detail-hub.ts mountProjectHub 가 한 번씩 받아 나눠 쓴다. 떠 있는 세션은 셸의 GET /terminal/sessions 에서 고른다.

    // 「세션」 위젯: 이 프로젝트에서 구성원들이 한 세션의 기록. 꼴: 셸의 GET /v6/sessions 한 줄과 같다(shapes.mjs sessionRow).
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/session-logs$/, (_req, m) => {
      const id = Number(m[1]);
      const rows = world.sessions.filter((s) => s.project === id).map((s) => sessionRow(s, world));
      if (id === DRAFT_SESSION.project) {
        const s = { ...DRAFT_SESSION, created: at(DRAFT_SESSION.minutesAgo.created), updated: at(DRAFT_SESSION.minutesAgo.updated) };
        rows.push({ ...sessionRow(s, world), title: DRAFT_SESSION.prompt, project_name: DRAFT_PROJECT.name });
      }
      return { sessions: rows };
    }],
    // 떠 있는 세션(전체 목록을 못 받았을 때만 부른다). 셸의 목록에서 이 프로젝트 것만 고른 것과 같아야 해서 비워 둔다.
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/sessions$/, () => ({ sessions: [] })],
    // 「본문」 위젯의 댓글. 화면은 feed 에서 kind 가 'comment' 인 것만 그린다(web/projects/detail-body.ts).
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/comments$/, (_req, m) => {
      const p = projectOf(m[1]);
      return { feed: p ? projectFeed(p) : [] };
    }],
    // 「연결된 지식」 위젯의 추천. 꼴: src/capabilities/projects-v6.ts project_recommend_knowledge_v6 의 한 줄.
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/recommend-knowledge$/, (req, m) => {
      const linked = linkedOf(Number(m[1]));
      const rows = (RECOMMENDED_KNOWLEDGE[Number(m[1])] || []).filter(([name]) => !linked.required.includes(name) && !linked.produced.includes(name)).map(([name, similarity]) => {
        const k = world.knowledge.find((x) => x.name === name);
        return k && { name: k.name, title: k.title, injection: 'recalled', provenance: 'authored', is_wiki: true, summary: firstSentence(k.body),
          updated_at: k.updated, similarity, shares_category: false, score: similarity, snippet: firstSentence(k.body) };
      }).filter(Boolean);
      return { entries: rows.slice(0, Number(req.query.get('limit')) || 5) };
    }],
    // 「공유 폴더」 위젯. ?path= 가 비면 맨 위, 아니면 그 하위 폴더. 꼴: src/project/project-routes.ts 의 파일 목록(mtime 은 ms).
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/files$/, (req, m) => {
      const dir = String(req.query.get('path') || '').replace(/^\/+|\/+$/g, '');
      const items = (PROJECT_FILES[Number(m[1])] || {})[dir] || [];
      return {
        path: dir, parent: dir ? dir.split('/').slice(0, -1).join('/') : null,
        items: items.map((f) => ({ name: f.name, type: f.type || 'file', size: f.type === 'dir' ? 0 : fileSize(f), mtime: new Date(at(f.minutesAgo)).getTime() })),
      };
    }],
    // 파일 하나의 내용(카드의 미리보기와 파일을 눌렀을 때의 뷰어가 읽는다).
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/file$/, (req, m) => {
      const rel = String(req.query.get('path') || '').replace(/^\/+/, '');
      const cut = rel.lastIndexOf('/');
      const file = ((PROJECT_FILES[Number(m[1])] || {})[cut < 0 ? '' : rel.slice(0, cut)] || []).find((f) => f.name === rel.slice(cut + 1));
      if (!file || file.type === 'dir') return { __status: 404, __body: { error: '파일을 찾을 수 없습니다' } };
      const type = { html: 'text/html', csv: 'text/csv', md: 'text/markdown' }[rel.split('.').pop()] || 'text/plain';
      return { __status: 200, __body: fileText(file), __type: type + '; charset=utf-8' };
    }],
    // 「작업 타임라인」 위젯: AI 가 세션에서 한 일의 기록. 꼴: src/capabilities/delivery/activity.ts 의 한 줄.
    ['GET', /^\/api\/ui\/v6\/projects\/(\d+)\/activity$/, (_req, m) => ({
      activities: (PROJECT_ACTIVITIES[Number(m[1])] || []).map((a) => {
        const s = world.sessions.find((x) => x.id === a.session);
        return {
          id: a.id, type: a.type, title: a.summary.split(' - ').pop(), summary: a.summary, body: null,
          author_person: a.who, author_agent: world.ai.harnessKey, commit_sha: null, committed_at: null, created_at: at(a.minutesAgo),
          should_review: 'na', is_review: 'na', session_id: s ? convId(s) : '', project_id: Number(m[1]),
          external_system: null, external_url: null, repo: null,
          refs: a.refs.map((name) => ({ name, title: world.knowledge.find((k) => k.name === name)?.title || name, relation: 'required' })),
          touchCount: 0,
        };
      }),
    })],

    // ══ 4. 태스크 창 ════════════════════════════════════════════════════════════════
    //  태스크 한 줄을 누르면 뜬다(web/taskmodal/shell.ts pjvOpenTaskModal). 왼쪽이 태스크, 오른쪽이 활동(댓글과 바뀐 내역)이다.
    //  꼴: src/v6/task-detail-store.ts getTaskDetail.
    ['GET', /^\/api\/ui\/v6\/tasks\/(\d+)\/detail$/, (_req, m) => {
      const t = world.tasks.find((x) => x.id === Number(m[1]));
      const p = t && projectOf(t.project);
      if (!t || !p) return { __status: 404, __body: { error: '태스크를 찾을 수 없습니다' } };
      const list = world.lists.find((l) => l.id === p.list) || null;
      const row = fullTask(t);
      return {
        task: {
          id: row.id, level: 'task', parent_id: row.parent_id, name: row.name, description: row.description,
          status: row.status, status_raw: null, status_category: row.status_category, folder: null, created_by: row.created_by,
          priority: row.priority, assignee: row.assignee, start_date: row.start_date, due_date: row.due_date, sort: row.sort,
          created_at: row.created_at, updated_at: row.updated_at, completed_at: row.completed_at, external_url: null, external_system: null,
          field_values: {}, subtasks: [], sessions: row.sessions,
        },
        project: { id: p.id, name: p.name, list_id: p.list ?? null },
        list: list ? { id: list.id, name: list.name, settings: {} } : null,
        parent: null,
        members: p.members.map((id) => ({ member_id: id, role: 'member', display_name: nameOf(id) })),
        tags: [], time: { entries: [], total_seconds: 0, running: null },
        checklists: [], links: [], feed: taskFeed(t, p), attachments: [], fields: [], field_values: {},
      };
    }],

    // ══ 5. 타임라인 뷰의 하위 작업 ═════════════════════════════════════════════════════
    //  타임라인은 보이는 프로젝트의 태스크를 한 번에 받는다(web/projects/timeline.ts pjvTlFetchTasks). 막대는 start_date 부터 due_date 까지다.
    //  프로젝트 줄에는 날짜가 없어도 태스크의 기간을 합친 막대가 선다.
    ['GET', '/api/ui/v6/project-tasks', (req) => {
      const ids = String(req.query.get('ids') || '').split(',').map(Number).filter(Boolean);
      return { tasks: ids.flatMap((id) => tasksOf(id).map(({ field_values, tags, subtasks, sessions, ...row }) => ({ ...row, project_id: id }))), edges: [] };
    }],

    // ══ 6. 새 프로젝트 창이 부르는 것 ══════════════════════════════════════════════════
    //  [＋ 프로젝트] 를 누르면 뜨는 창(web/projects/project-form.ts openProjectV2Form)이 코드 저장소 목록을 묻는다. 온도커피에는 없다.
    //  꼴: GET /api/ui/repos (화면은 domainmapRepos 의 name 을 읽는다). 다른 화면(관리)이 저장소를 보여 줘야 하면 그 파일이 먼저 답한다.
    ['GET', '/api/ui/repos', () => ({ domainmapRepos: [], mappingRepos: [], repos: [], domainmapError: null, can_register: true })],

    // ══ 7. 누른 뒤 ══════════════════════════════════════════════════════════════════
    //  가이드 영상은 읽기만 한다. 그래도 화면에서 상태를 바꾸거나 댓글을 쓰면 다시 그린 화면에 남게 받아 둔다.

    // 프로젝트 고치기(이름, 본문, 상태). web/projects/detail.ts 의 제목과 본문 저장, 상태 칩.
    ['POST', /^\/api\/ui\/v6\/projects\/(\d+)$/, (req, m) => {
      const b = req.body || {};
      const patch = {};
      if (typeof b.name === 'string') patch.name = b.name;
      if ('description' in b) patch.description = b.description || '';
      if (typeof b.status === 'string') { patch.status = b.status; patch.status_category = { todo: 'unstarted', done: 'done' }[b.status] || 'started'; }
      patchProject(Number(m[1]), patch);
      return { ok: true };
    }],
    // [공유] 창: 공개 범위 바꾸기와 구성원 저장. 돌려주는 꼴은 web/projects/access-ui.ts openProjectSharePopover 가 읽는 그대로다.
    ['POST', /^\/api\/ui\/v6\/projects\/(\d+)\/access$/, (req, m) => {
      const p = projectOf(m[1]);
      if (!p) return { __status: 404, __body: { error: '프로젝트를 찾을 수 없습니다' } };
      const inviteOnly = req.body?.access !== 'open';
      patchProject(p.id, { invite_only: inviteOnly, draft: false });
      return { project: { id: p.id, invite_only: inviteOnly, draft: false }, member_ids: mem.members.get(p.id) || p.members };
    }],
    ['POST', /^\/api\/ui\/v6\/projects\/(\d+)\/members$/, (req, m) => {
      const p = projectOf(m[1]);
      if (!p) return { __status: 404, __body: { error: '프로젝트를 찾을 수 없습니다' } };
      const before = mem.members.get(p.id) || p.members;
      const next = [...new Set([p.owner, ...(Array.isArray(req.body?.members) ? req.body.members.map(String) : [])])].filter((id) => world.members.some((x) => x.id === id));
      mem.members.set(p.id, next);
      return { member_ids: next, notified: next.filter((id) => !before.includes(id)).length };
    }],
    // 「연결된 지식」: 잇기와 끊기(web/projects/detail-hub-knowledge.ts). 화면은 저장 뒤 프로젝트를 다시 읽는다.
    ['POST', /^\/api\/ui\/v6\/projects\/(\d+)\/knowledge$/, (req, m) => {
      const id = Number(m[1]);
      const { name, relation, unlink } = req.body || {};
      const cur = linkedOf(id);
      const next = { required: cur.required.filter((n) => n !== name), produced: cur.produced.filter((n) => n !== name) };
      if (!unlink && world.knowledge.some((k) => k.name === name)) next[relation === 'produced' ? 'produced' : 'required'].push(name);
      mem.knowledge.set(id, next);
      return { ok: true };
    }],
    // 태스크 고치기(상태, 담당자, 마감, 우선순위, 이름, 본문). web/projects/task-controls.ts pjvPatchTask.
    ['POST', /^\/api\/ui\/v6\/tasks\/(\d+)$/, (req, m) => {
      const id = Number(m[1]);
      const allowed = ['name', 'status', 'assignee', 'start_date', 'due_date', 'priority', 'description'];
      const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
      if (patch.status) patch.status_category = { todo: 'unstarted', in_progress: 'started', done: 'done' }[patch.status] || 'unstarted';
      mem.taskPatch.set(id, { ...(mem.taskPatch.get(id) || {}), ...patch });
      return { ok: true };
    }],
    // 댓글 쓰기. 프로젝트 댓글도 태스크 댓글과 같은 주소로 온다(프로젝트도 한 줄의 태스크다). 새 feed 를 돌려준다
    //  (web/projects/detail-hub-body.ts 의 글쓰기 칸, web/taskmodal/activity.ts). 쓴 사람은 보는 사람(world.me)이다.
    ['POST', /^\/api\/ui\/v6\/tasks\/(\d+)\/comments$/, (req, m) => {
      const id = Number(m[1]);
      const text = String(req.body?.text || '').trim();
      const p = projectOf(id);
      const t = world.tasks.find((x) => x.id === id);
      const store = p ? mem.projectComments : mem.taskComments;
      if (text) store.set(id, [...(store.get(id) || []), { id: mem.nextId++, who: me.id, ts: at(0), text }]);
      return { ok: true, feed: p ? projectFeed(p) : t ? taskFeed(t, projectOf(t.project)) : [] };
    }],
  ];
}

/** 본문의 첫 문장(제목 줄 다음). 지식 한 줄의 요약으로 쓴다(00-shell.mjs 의 같은 함수와 같은 규칙). */
function firstSentence(body) {
  return String(body || '').split('\n').map((l) => l.trim()).find((l) => l && !/^[#|\-\d]/.test(l)) || '';
}
