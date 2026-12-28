// 사용 가이드의 사진과 영상에 나오는 예시 워크스페이스.
//  전부 지어낸 것이다. 실제 회사, 사람, 자료와 관계가 없다. 가이드 본문의 예시(가을 메뉴 출시)와 같은 이야기를 쓴다.
//  화면 응답의 꼴은 fixtures/*.mjs 가 이 값을 읽어 만든다. 여기에는 «무엇이 있나» 만 적는다.
//  ★ 날짜는 NOW 를 기준으로 계산한다. 찍을 때마다 «2시간 전» 같은 글이 달라지지 않게 NOW 를 고정해 둔다.

export const NOW = '2026-10-13T10:30:00+09:00';   // 화요일 오전
const at = (minutesAgo) => new Date(new Date(NOW).getTime() - minutesAgo * 60000).toISOString();
const H = 60, D = 1440;

export const world = {
  now: NOW,
  at,
  workspace: { id: 'ondo', name: '온도커피', slug: 'ondo', color: '#2F6BFF' },

  // 화면을 보는 사람은 김하늘이다.
  me: { id: 'haneul-kim', name: '김하늘', nickname: '하늘', email: 'haneul@ondo.example', role: 'admin', team: '마케팅' },
  members: [
    { id: 'haneul-kim', name: '김하늘', email: 'haneul@ondo.example', role: 'admin', team: '마케팅' },
    { id: 'seojun-park', name: '박서준', email: 'seojun@ondo.example', role: 'member', team: '매장 운영' },
    { id: 'doyun-lee', name: '이도윤', email: 'doyun@ondo.example', role: 'member', team: '디자인' },
    { id: 'yuna-choi', name: '최유나', email: 'yuna@ondo.example', role: 'admin', team: '대표' },
    { id: 'minjae-jung', name: '정민재', email: 'minjae@ondo.example', role: 'member', team: '매장 운영' },
  ],

  // AI 와 컴퓨터
  ai: { provider: 'Anthropic', harness: 'Claude Code', harnessKey: 'claude', model: 'Opus', effort: '높음', account: 'haneul@ondo.example' },
  computers: [
    { id: 'central', name: '중앙 컴퓨터', kind: 'central', online: true },
    { id: 'haneul-macbook', name: '김하늘의 MacBook Air', kind: 'mac', online: true },
  ],

  // 프로젝트 리스트와 프로젝트
  lists: [
    { id: 11, name: '마케팅', folder: '온도커피' },
    { id: 12, name: '매장 운영', folder: '온도커피' },
  ],
  projects: [
    { id: 101, list: 11, inviteOnly: true, name: '가을 메뉴 출시', status: 'active', owner: 'haneul-kim', members: ['haneul-kim', 'doyun-lee', 'seojun-park'], created: at(9 * D), updated: at(12),
      body: '10월 20일에 가을 메뉴 4종을 전 매장에 출시합니다. 일정, 메뉴 소개 문구, 매장 공지, 원가 검토를 이 프로젝트에서 진행합니다.' },
    { id: 102, list: 11, inviteOnly: true, name: '10월 프로모션', status: 'active', owner: 'haneul-kim', members: ['haneul-kim', 'yuna-choi'], created: at(6 * D), updated: at(3 * H),
      body: '가을 메뉴 출시 첫 주 프로모션을 준비합니다. 할인은 정가의 20%를 넘기지 않습니다.' },
    { id: 103, list: 11, inviteOnly: true, name: '인스타그램 운영', status: 'active', owner: 'doyun-lee', members: ['doyun-lee', 'haneul-kim'], created: at(30 * D), updated: at(1 * D),
      body: '주 3회 게시물을 올립니다. 문구는 브랜드 말투 안내를 따릅니다.' },
    { id: 104, list: 12, name: '매장 운영 매뉴얼 정리', status: 'active', owner: 'seojun-park', members: ['seojun-park', 'minjae-jung'], created: at(20 * D), updated: at(2 * D),
      body: '매장마다 다른 오픈과 마감 절차를 한 문서로 맞춥니다.' },
    { id: 105, list: 12, name: '성수점 오픈 준비', status: 'done', owner: 'seojun-park', members: ['seojun-park', 'yuna-choi'], created: at(60 * D), updated: at(14 * D),
      body: '성수점 오픈까지의 준비 항목을 관리했습니다.' },
  ],
  tasks: [
    { id: 1011, project: 101, name: '출시 일정 정리', status: 'done', assignee: 'haneul-kim', due: '2026-10-10' },
    { id: 1012, project: 101, name: '메뉴 소개 문구 초안', status: 'in_progress', assignee: 'haneul-kim', due: '2026-10-14' },
    { id: 1013, project: 101, name: '시식 후기 요약', status: 'in_progress', assignee: 'haneul-kim', due: '2026-10-14' },
    { id: 1014, project: 101, name: '원가표 검토', status: 'todo', assignee: 'seojun-park', due: '2026-10-15' },
    { id: 1015, project: 101, name: '매장 공지문 작성', status: 'todo', assignee: 'doyun-lee', due: '2026-10-16' },
    { id: 1021, project: 102, name: '할인 쿠폰 문구', status: 'in_progress', assignee: 'haneul-kim', due: '2026-10-15' },
    { id: 1022, project: 102, name: '프로모션 일정표', status: 'todo', assignee: 'yuna-choi', due: '2026-10-17' },
    { id: 1031, project: 103, name: '10월 3주차 게시물 문구', status: 'todo', assignee: 'doyun-lee', due: '2026-10-16' },
    { id: 1041, project: 104, name: '오픈 체크리스트 통일', status: 'in_progress', assignee: 'seojun-park', due: '2026-10-18' },
    { id: 1042, project: 104, name: '마감 정산 절차 정리', status: 'todo', assignee: 'minjae-jung', due: '2026-10-21' },
  ],

  // 세션. state: working(작업 중) · needs(확인 필요) · done(작업 완료, 아직 안 열어 봄) · idle(대기 중)
  sessions: [
    { id: 'box-haneul-kim-a1b2c3d4', name: '출시 일정 정리', project: 101, task: 1011, owner: 'haneul-kim', state: 'idle', computer: 'central', created: at(3 * D), updated: at(2 * D) },
    { id: 'box-haneul-kim-b2c3d4e5', name: '메뉴 소개 문구 초안', project: 101, task: 1012, owner: 'haneul-kim', state: 'working', computer: 'central', created: at(40), updated: at(1) },
    { id: 'box-haneul-kim-c3d4e5f6', name: '시식 후기 요약', project: 101, task: 1013, owner: 'haneul-kim', state: 'needs', computer: 'central', created: at(55), updated: at(6) },
    { id: 'box-haneul-kim-d4e5f6a7', name: '할인 쿠폰 문구', project: 102, task: 1021, owner: 'haneul-kim', state: 'done', computer: 'central', created: at(3 * H), updated: at(2 * H) },
    { id: 'box-seojun-park-e5f6a7b8', name: '오픈 체크리스트 통일', project: 104, task: 1041, owner: 'seojun-park', state: 'working', computer: 'central', created: at(5 * H), updated: at(20) },
  ],

  // 세션 대화 예시. 가이드의 핵심 장면(지시 한 줄 → 지식을 찾아 답함)에 쓴다.
  transcripts: {
    'box-haneul-kim-a1b2c3d4': [
      { who: 'user', text: '가을 메뉴 출시 일정을 지난주 회의에서 정한 대로 표로 정리해 줘.' },
      { who: 'tool', name: 'knowledge_search', label: '지식 찾기', detail: '가을 메뉴 출시 일정 회의 결정', result: '지식 3건을 찾았습니다.' },
      { who: 'ai', text: '지난주 회의 기록과 가격 정책에서 정한 내용으로 정리했습니다.\n\n| 날짜 | 할 일 | 담당 |\n|---|---|---|\n| 10월 14일(수) | 메뉴 소개 문구 확정 | 김하늘 |\n| 10월 15일(목) | 원가표 검토 마감 | 박서준 |\n| 10월 16일(금) | 매장 공지문 배포 | 이도윤 |\n| 10월 20일(화) | 전 매장 출시 | 전원 |\n\n참고한 지식: 「10월 2주차 주간 회의 결정 사항」, 「가을 메뉴 가격 정책」, 「할인은 정가의 20%까지」.\n같은 내용을 파일로도 저장했습니다. 우측 사이드바의 「자료」에서 `가을_메뉴_출시_일정.html`을 열어 보세요.' },
    ],
    'box-haneul-kim-b2c3d4e5': [
      { who: 'user', text: '가을 메뉴 4종의 소개 문구를 브랜드 말투에 맞춰 메뉴마다 두 문장으로 써 줘.' },
      { who: 'tool', name: 'knowledge_search', label: '지식 찾기', detail: '브랜드 말투 가을 메뉴', result: '지식 2건을 찾았습니다.' },
      { who: 'ai', text: '「브랜드 말투 안내」를 읽고 있습니다. 메뉴 4종의 재료와 가격을 확인한 뒤 초안을 쓰겠습니다.' },
    ],
    'box-haneul-kim-c3d4e5f6': [
      { who: 'user', text: '방금 올린 시식 후기 설문 파일을 읽고 자주 나온 의견을 다섯 가지로 요약해 줘.' },
      { who: 'ai', text: '`시식_후기_설문.csv`에 응답 128건이 있습니다. 요약한 내용을 위키에 새 문서로 저장해도 될까요?' },
      { who: 'ask', text: '위키에 「시식 후기에서 자주 나온 의견」 문서를 저장할까요?', choices: ['저장합니다', '저장하지 않습니다'] },
    ],
  },

  // 지식(위키). cat 은 분류 key.
  categoryGroups: [
    { key: 'marketing', name: '마케팅', cats: [ { key: 'brand', name: '브랜드' }, { key: 'promotion', name: '프로모션' } ] },
    { key: 'menu', name: '메뉴', cats: [ { key: 'pricing', name: '가격 정책' }, { key: 'recipe', name: '레시피' } ] },
    { key: 'store', name: '매장 운영', cats: [ { key: 'open-close', name: '오픈과 마감' }, { key: 'hygiene', name: '위생' } ] },
    { key: 'customer', name: '고객', cats: [ { key: 'review', name: '후기' }, { key: 'inquiry', name: '문의' } ] },
  ],
  knowledge: [
    { name: 'autumn-menu-pricing', title: '가을 메뉴 가격 정책', cat: 'pricing', type: '결정', author: 'yuna-choi', updated: at(5 * D), pinned: true,
      body: '# 가을 메뉴 가격 정책\n\n가을 메뉴 4종의 가격은 2026년 10월 6일 회의에서 정했습니다.\n\n| 메뉴 | 가격 |\n|---|---|\n| 밤 라떼 | 5,800원 |\n| 무화과 크림 라떼 | 6,200원 |\n| 단호박 스콘 | 4,200원 |\n| 배 에이드 | 5,500원 |\n\n출시 첫 주에는 정가를 그대로 받고 쿠폰으로만 할인합니다.' },
    { name: 'discount-cap-20', title: '할인은 정가의 20%까지', cat: 'promotion', type: '규칙', author: 'yuna-choi', updated: at(40 * D), pinned: true,
      body: '# 할인은 정가의 20%까지\n\n모든 프로모션의 할인율은 정가의 20%를 넘기지 않습니다. 쿠폰과 묶음 할인을 함께 적용해도 합계가 20%를 넘지 않게 합니다.\n\n예외는 대표의 승인을 받습니다.' },
    { name: 'brand-voice', title: '브랜드 말투 안내', cat: 'brand', type: '안내', author: 'doyun-lee', updated: at(18 * D), pinned: true,
      body: '# 브랜드 말투 안내\n\n- 문장은 짧게 씁니다. 한 문장에 한 가지를 말합니다.\n- 재료와 맛을 먼저 말하고 꾸미는 말은 줄입니다.\n- 느낌표는 게시물 하나에 한 번만 씁니다.' },
    { name: 'weekly-meeting-1006', title: '10월 2주차 주간 회의 결정 사항', cat: 'promotion', type: '회의', author: 'haneul-kim', updated: at(7 * D),
      body: '# 10월 2주차 주간 회의 결정 사항\n\n- 가을 메뉴는 10월 20일 화요일에 전 매장에서 출시합니다.\n- 메뉴 소개 문구는 10월 14일까지 확정합니다.\n- 원가표 검토는 박서준 님이 10월 15일까지 마칩니다.\n- 매장 공지문은 10월 16일에 배포합니다.' },
    { name: 'store-open-checklist', title: '매장 오픈 체크리스트', cat: 'open-close', type: '절차', author: 'seojun-park', updated: at(3 * D),
      body: '# 매장 오픈 체크리스트\n\n1. 오픈 40분 전에 도착합니다.\n2. 머신을 켜고 추출 온도를 확인합니다.\n3. 쇼케이스 온도를 기록합니다.\n4. 포스 시재를 맞춥니다.' },
    { name: 'review-top-requests', title: '고객 후기에서 자주 나온 요청', cat: 'review', type: '조사', author: 'haneul-kim', updated: at(11 * D),
      body: '# 고객 후기에서 자주 나온 요청\n\n- 디카페인 메뉴를 늘려 달라는 요청이 가장 많았습니다.\n- 포장 컵 뚜껑이 잘 열린다는 의견이 있었습니다.' },
    { name: 'hygiene-daily', title: '위생 점검은 하루 두 번', cat: 'hygiene', type: '규칙', author: 'minjae-jung', updated: at(25 * D),
      body: '# 위생 점검은 하루 두 번\n\n오픈 직후와 오후 3시에 점검표를 작성합니다.' },
    { name: 'inquiry-allergy', title: '알레르기 문의 응대', cat: 'inquiry', type: '안내', author: 'seojun-park', updated: at(15 * D),
      body: '# 알레르기 문의 응대\n\n재료표를 보여 드리고, 확실하지 않으면 추측해서 답하지 않습니다.' },
  ],

  // 자료(원문). from: slack · notion · gdrive · gmail · upload · ai(세션이 만든 파일) · note(직접 적은 글)
  sources: [
    { id: 9001, from: 'slack', where: '#마케팅', title: '가을 메뉴 출시일 확정', who: 'yuna-choi', at: at(7 * D), distilled: 'weekly-meeting-1006',
      text: '최유나: 가을 메뉴는 10월 20일 화요일에 전 매장 출시로 확정할게요.\n김하늘: 네. 소개 문구는 14일까지 드리겠습니다.\n박서준: 원가표는 15일까지 검토하겠습니다.' },
    { id: 9002, from: 'slack', where: '#마케팅', title: '쿠폰 할인율 문의', who: 'haneul-kim', at: at(2 * D), distilled: 'discount-cap-20',
      text: '김하늘: 출시 첫 주 쿠폰은 15%로 해도 될까요?\n최유나: 네. 20% 넘지 않으면 됩니다.' },
    { id: 9003, from: 'slack', where: '#매장운영', title: '성수점 머신 온도 문제', who: 'minjae-jung', at: at(1 * D), distilled: null,
      text: '정민재: 성수점 2번 머신 추출 온도가 낮게 나옵니다. 내일 점검 기사님이 오십니다.' },
    { id: 9004, from: 'notion', where: '주간 회의록', title: '10월 2주차 주간 회의', who: 'haneul-kim', at: at(7 * D), distilled: 'weekly-meeting-1006', text: '참석: 최유나, 김하늘, 박서준, 이도윤\n\n1. 가을 메뉴 출시일\n2. 프로모션 할인율\n3. 매장 공지 일정' },
    { id: 9005, from: 'notion', where: '브랜드', title: '브랜드 말투 안내', who: 'doyun-lee', at: at(18 * D), distilled: 'brand-voice', text: '문장은 짧게 씁니다.' },
    { id: 9006, from: 'gdrive', where: '메뉴', title: '가을 메뉴 원가표.xlsx', who: 'seojun-park', at: at(4 * D), distilled: null, size: 48211, text: '' },
    { id: 9007, from: 'gdrive', where: '매장 운영', title: '매장 운영 매뉴얼.pdf', who: 'seojun-park', at: at(22 * D), distilled: 'store-open-checklist', size: 1843200, text: '' },
    { id: 9008, from: 'gmail', where: '받은편지함', title: '[원두 납품] 10월 단가 안내', who: 'haneul-kim', at: at(3 * D), distilled: null, text: '10월 원두 단가를 안내드립니다.' },
    { id: 9009, from: 'upload', where: '김하늘', title: '시식_후기_설문.csv', who: 'haneul-kim', at: at(58), distilled: null, size: 20480, text: '' },
    { id: 9010, from: 'ai', where: '가을 메뉴 출시', title: '가을_메뉴_출시_일정.html', who: 'haneul-kim', at: at(2 * D), distilled: null, size: 6144, session: 'box-haneul-kim-a1b2c3d4', text: '' },
    { id: 9011, from: 'ai', where: '10월 프로모션', title: '쿠폰_문구_3안.md', who: 'haneul-kim', at: at(2 * H), distilled: null, size: 2048, session: 'box-haneul-kim-d4e5f6a7', text: '' },
    { id: 9012, from: 'note', where: '김하늘', title: '거래처 미팅 메모', who: 'haneul-kim', at: at(6 * D), distilled: null, text: '원두 납품 단가는 분기마다 다시 정한다.' },
  ],

  // 외부 앱 연결과 수집, 증류
  connectors: [
    { key: 'slack', name: '슬랙', connected: true, collecting: true, detail: '채널 2개', count: 1284 },
    { key: 'notion', name: '노션', connected: true, collecting: true, detail: '페이지 14개', count: 96 },
    { key: 'google', name: '구글 드라이브', connected: true, collecting: true, detail: '폴더 2개', count: 41 },
    { key: 'gmail', name: '지메일', connected: true, collecting: false, detail: '', count: 0 },
    { key: 'github', name: '깃허브', connected: false },
    { key: 'linear', name: '리니어', connected: false },
    { key: 'outlook', name: '아웃룩', connected: false },
    { key: 'figma', name: '피그마', connected: false },
  ],
  pipeline: {
    sourcesTotal: 1433, knowledgeTotal: 212, categories: 8, sessionsWorking: 2,
    collectors: [ { name: '슬랙 채널 대화', every: '10분마다', last: at(4), on: true }, { name: '노션 문서', every: '30분마다', last: at(12), on: true }, { name: '구글 드라이브 파일', every: '1시간마다', last: at(35), on: true } ],
    distillers: [ { name: '회의에서 정한 것', every: '30분마다', last: at(9), on: true, made: 64 }, { name: '규칙과 정책', every: '30분마다', last: at(9), on: true, made: 31 }, { name: '고객 의견', every: '1시간마다', last: at(41), on: true, made: 22 } ],
    recent: [ { at: at(4), kind: 'collect', title: '슬랙 채널 대화', note: '새 대화 12건' }, { at: at(9), kind: 'distill', title: '회의에서 정한 것', note: '지식 1건을 고쳤습니다' }, { at: at(12), kind: 'collect', title: '노션 문서', note: '바뀐 것 없음' }, { at: at(35), kind: 'collect', title: '구글 드라이브 파일', note: '새 파일 1건' }, { at: at(41), kind: 'distill', title: '고객 의견', note: '지식 2건을 만들었습니다' } ],
  },

  // 알림
  notifications: [
    { id: 1, kind: 'ask', session: 'box-haneul-kim-c3d4e5f6', title: '시식 후기 요약', text: '위키에 문서를 저장할지 확인을 기다립니다.', at: at(6), read: false },
    { id: 2, kind: 'comment', project: 101, who: 'seojun-park', title: '가을 메뉴 출시', text: '원가표 검토는 목요일 오전까지 올리겠습니다.', at: at(48), read: false },
    { id: 3, kind: 'done', session: 'box-haneul-kim-d4e5f6a7', title: '할인 쿠폰 문구', text: '작업이 끝났습니다.', at: at(2 * H), read: true },
  ],

  // 자동화(예약 실행)
  automations: [
    { id: 1, name: '주간 보고 정리', when: '매주 금요일 17:00', what: '이번 주 프로젝트 진행 상황을 정리해 #마케팅 채널에 올립니다.', on: true, last: at(4 * D), ok: true },
    { id: 2, name: '아침 후기 모음', when: '평일 09:00', what: '어제 들어온 고객 후기를 요약합니다.', on: true, last: at(90), ok: true },
  ],
};
