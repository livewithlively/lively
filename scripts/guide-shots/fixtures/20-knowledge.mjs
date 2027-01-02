// 지식 쪽 화면 셋의 응답: WIKI(#/app/knowledge, #/k/<name>), 자료(#/sources), 수집 · 증류(#/app/context).
//  값은 world.mjs 에서 온다. world 에 없는 것(문서 이백여 건, 오늘 들어온 슬랙 대화, 자동 실행 기록)은
//  같은 이야기(온도커피, 가을 메뉴 출시)에 맞춰 이 파일에서 지었다. 숫자는 world.pipeline 과 맞춘다:
//  자료 1,433건(슬랙 1,284 + 노션 96 + 구글 드라이브 41 + 그 밖 12), 지식 212건, 분류 8개.
//  구역: ① 분류 ② 지식(목록, 문서 하나, 고친 기록, 검토 대기) ③ 자료(나무, 목록, 원문, 파일 실물)
//        ④ 수집 · 증류(흐름 지도, 수집기, 증류 업무, 자동 실행, AI 주입기) ⑤ 처리기 표
const D = 1440, H = 60;
const KST = 9 * 3600000;

export default function routes(world) {
  const at = world.at;
  const now = () => new Date(world.now).getTime();
  const member = (id) => world.members.find((m) => m.id === id) || null;
  const nameOf = (id) => member(id)?.name || id;
  const mem = { pinned: new Map(), approved: new Set(), rejected: new Set(), revDone: new Set(), bodies: new Map(), titles: new Map() };

  // ══ ① 분류 ════════════════════════════════════════════════════════════
  const GROUP_HINT = { marketing: '브랜드와 프로모션', menu: '가격과 레시피', store: '매장을 운영하는 방법', customer: '고객이 남긴 말과 응대' };
  const CAT_DESC = {
    brand: '말투, 로고, 사진처럼 온도커피가 밖으로 보이는 모습',
    promotion: '할인, 쿠폰, 행사 일정과 그 결과',
    pricing: '메뉴 가격을 정한 기준과 결정',
    recipe: '메뉴마다 쓰는 재료와 만드는 순서',
    'open-close': '매장을 열고 닫을 때 하는 일',
    hygiene: '위생 점검과 청소 기준',
    review: '고객 후기와 설문에서 나온 의견',
    inquiry: '고객 문의에 답하는 방법',
  };
  const cats = [];
  world.categoryGroups.forEach((g) => g.cats.forEach((c) => cats.push({ id: cats.length + 1, key: c.key, name: c.name, group: g.key })));
  const catOf = (key) => cats.find((c) => c.key === key) || null;
  const catBy = (v) => cats.find((c) => String(c.id) === String(v) || c.key === v) || null;

  // ══ ② 지식 ════════════════════════════════════════════════════════════
  //  world 의 유형(한국어)을 화면 사전의 열쇠로 옮긴다. web/lib/wiki-list.ts WIKI_TYPE_LABEL.
  const TYPE_KEY = { 결정: 'decision', 규칙: 'reference', 안내: 'how-to', 회의: 'decision', 절차: 'how-to', 조사: 'research' };
  //  문서 화면은 제목을 따로 크게 쓴다. 본문 첫 줄이 같은 제목(# 제목)이면 두 번 보이므로 떼고 준다.
  const bare = (body, title) => { const m = /^# (.+)\n+/.exec(body || ''); return m && m[1].trim() === title ? body.slice(m[0].length) : body || ''; };
  const docs = world.knowledge.map((k, i) => ({
    name: k.name, title: k.title, cat: k.cat, type: TYPE_KEY[k.type] || 'reference', by: k.author, updated: k.updated,
    created: new Date(new Date(k.updated).getTime() - (20 + i * 9) * D * 60000).toISOString(),
    pinned: !!k.pinned, body: bare(k.body, k.title), confidence: 'human', version: 2 + (i % 4), lifecycle: 'active',
  }));

  //  world 에 없는 문서. 분류마다 제목 목록과 본문 틀을 두고 만든다. 합계가 world.pipeline.knowledgeTotal 이 되게 맞춘다.
  const MENUS = ['밤 라떼', '무화과 크림 라떼', '단호박 스콘', '배 에이드', '아메리카노', '카페 라떼', '바닐라 라떼', '콜드브루', '디카페인 라떼', '말차 라떼',
    '얼그레이 밀크티', '자몽 에이드', '레몬 에이드', '유자차', '캐모마일 티', '초코 라떼', '플랫 화이트', '아인슈페너', '흑임자 라떼', '딸기 라떼',
    '복숭아 아이스티', '버터 스콘', '소금빵', '바스크 치즈케이크', '당근 케이크', '휘낭시에', '마들렌', '초코칩 쿠키', '에그 타르트', '크루아상',
    '카푸치노', '카페 모카', '카라멜 마키아토', '에스프레소', '콜드브루 라떼', '오트 라떼', '토피넛 라떼', '고구마 라떼', '청포도 에이드', '페퍼민트 티',
    '루이보스 티', '레몬 파운드', '티라미수', '잠봉뵈르 샌드위치', '햄치즈 크루아상', '그릭 요거트'];
  const STORES = ['성수점', '합정점', '망원점', '연남점'];
  const weeks = (list) => list.flatMap(([m, ns]) => ns.map((n) => `${m}월 ${n}주차`));
  const TITLES = {
    recipe: MENUS.map((m) => m + ' 레시피'),
    review: [...weeks([[10, [1]], [9, [4, 3, 2, 1]], [8, [4, 3, 2, 1]], [7, [4, 3, 2, 1]], [6, [4, 3, 2, 1]], [5, [4, 3, 2, 1]], [4, [4, 3, 2, 1]], [3, [4, 3, 2, 1]]]).map((w) => w + ' 고객 후기 요약'),
      '상반기 고객 후기 정리', '성수점 오픈 첫 달 후기 정리'],
    promotion: [...weeks([[10, [1]], [9, [4, 3, 2, 1]], [8, [4, 3, 2, 1]], [7, [4, 3]]]).map((w) => w + ' 주간 회의 결정 사항'),
      ...[9, 8, 7, 6, 5, 4, 3].map((m) => `${m}월 프로모션 결과 정리`),
      '쿠폰은 한 번에 하나만 쓴다', '멤버십 적립은 결제 금액의 5%', '텀블러 할인은 300원', '오픈 기념 행사 진행 순서', '프로모션 공지는 시작 3일 전에 올린다',
      '인스타그램 이벤트 당첨자 발표 방법', '단체 주문 할인 기준', '시즌 메뉴 출시 첫 주 쿠폰 운영'],
    pricing: ['여름 메뉴 가격 정책', '봄 메뉴 가격 정책', '겨울 메뉴 가격 정책', '사이즈 추가 요금은 500원', '샷 추가와 시럽 추가 요금', '디카페인 변경 요금', '오트 밀크 변경 요금',
      '원두 단가가 오르면 가격을 다시 본다', '베이커리 마감 할인 기준', '직원 할인은 30%', '포장 할인은 하지 않는다', '가격표 표기 규칙', '신메뉴 가격을 정하는 순서',
      '2026년 상반기 가격 조정 내역', '케이크 조각과 홀 가격 기준'],
    brand: ['로고 사용 규칙', '매장 사진 촬영 안내', '인스타그램 게시물 문구 예시', '메뉴 이름 짓는 법', '매장 음악 선곡 기준', '컵 홀더와 포장 디자인 규칙', '매장 공지문 쓰는 법',
      '브랜드 색과 글꼴', '온도커피 소개 문장', '고객을 부르는 말', '해시태그 목록', '메뉴판 디자인 규칙', '사과문 쓰는 법'],
    'open-close': [...STORES.flatMap((s) => ['오픈 담당표', '마감 체크리스트', '포스 정산 메모', '머신 점검 기록', '재고 발주 요일'].map((t) => `${s} ${t}`)),
      '매장 마감 체크리스트', '포스 마감 정산 절차', '쇼케이스 온도 기록 방법', '머신 청소 순서', '원두 재고 확인 방법', '우유와 시럽 발주 기준', '현금 시재 맞추는 법',
      '휴무일 안내문 붙이기', '신입 직원 첫 주 교육 순서'],
    hygiene: ['손 씻기 기준', '행주와 도마 소독 방법', '냉장고 온도 기준', '유통기한 표시 규칙', '우유 개봉 후 보관 시간', '시럽 통 세척 주기', '제빙기 청소 주기', '그라인더 청소 방법',
      '바닥 청소 순서', '화장실 점검표', '쓰레기 분리 배출 방법', '해충 방제 일정', '위생 교육 이수 기록', '위생 점검 대비 목록', '앞치마와 모자 착용 규칙', '쇼케이스 청소 방법',
      '알레르기 재료 보관 구역', '테이블 소독 주기', '컵과 식기 세척 기준', '에어컨 필터 청소 주기', '정수 필터 교체 주기'],
    inquiry: ['주차', '단체 주문', '예약', '환불 요청', '분실물', '와이파이', '반려동물 동반', '영업시간', '케이크 예약', '원두 구매', '대관', '채용', '멤버십', '쿠폰 사용', '디카페인',
      '비건 메뉴', '칼로리', '배달', '기프트 카드', '콘센트 자리', '아이 동반', '영수증 재발급'].map((t) => t + ' 문의 응대').concat(['불만 접수 응대 순서']),
  };
  const MADE = {   // 분류마다: 유형, 고친 사람들, AI 가 쓴 제목의 꼴, 본문 틀
    recipe: { type: 'how-to', who: ['seojun-park', 'minjae-jung'], body: () => `1. 재료를 레시피 카드의 분량대로 잽니다.\n2. 순서대로 만들고 정해진 잔에 담습니다.\n3. 분량이나 순서가 바뀌면 이 문서를 먼저 고칩니다.` },
    review: { type: 'research', who: ['haneul-kim'], ai: /후기 요약$/, body: () => `- 그 주에 들어온 후기를 매장별로 읽었습니다.\n- 자주 나온 칭찬과 요청을 세 가지씩 뽑았습니다.\n- 바로 고칠 수 있는 것은 매장 운영 채널에 전했습니다.` },
    promotion: { type: 'decision', who: ['haneul-kim', 'yuna-choi'], ai: /회의 결정 사항$/, body: () => `- 정한 것과 담당자를 적었습니다.\n- 할인은 정가의 20%를 넘기지 않습니다.\n- 날짜가 바뀌면 이 문서를 고칩니다.` },
    pricing: { type: 'decision', who: ['yuna-choi', 'seojun-park'], body: () => `- 가격은 원가율 30% 안팎을 기준으로 정합니다.\n- 바꿀 때는 대표의 승인을 받습니다.\n- 바뀐 가격은 메뉴판과 포스에 같은 날 반영합니다.` },
    brand: { type: 'how-to', who: ['doyun-lee', 'haneul-kim'], body: () => `- 문장은 짧게 씁니다.\n- 재료와 맛을 먼저 말합니다.\n- 예시는 디자인 폴더에 모아 둡니다.` },
    'open-close': { type: 'how-to', who: ['seojun-park', 'minjae-jung'], body: () => `1. 정해진 시간에 시작합니다.\n2. 점검표를 위에서부터 채웁니다.\n3. 이상이 있으면 매장 운영 채널에 바로 알립니다.` },
    hygiene: { type: 'reference', who: ['minjae-jung', 'seojun-park'], body: () => `- 기준과 주기를 적었습니다.\n- 점검표에 한 사람이 서명합니다.\n- 기준을 지키지 못한 날은 사유를 남깁니다.` },
    inquiry: { type: 'how-to', who: ['seojun-park', 'haneul-kim'], body: () => `- 먼저 문의하신 내용을 다시 확인합니다.\n- 정해진 답을 그대로 안내합니다.\n- 확실하지 않으면 추측하지 않고 매니저에게 넘깁니다.` },
  };
  //  고친 지 얼마 안 된 문서. 목록 맨 위와 「새로 들어온 지식」 카드에 선다.
  const FRESH = { '성수점 머신 점검 기록': 20 * H, '쿠폰 사용 문의 응대': 26 * H, '10월 1주차 고객 후기 요약': 30 * H, '10월 1주차 주간 회의 결정 사항': 2 * D + 5 * H, '시즌 메뉴 출시 첫 주 쿠폰 운영': 2 * D + 6 * H };
  //  제목에 주나 달이 든 문서(주간 회의, 주간 후기, 달마다의 결과 정리)는 그 무렵에 쓴 것으로 둔다.
  const datedAgo = (title, n) => {
    const w = /^(\d+)월 (\d)주차/.exec(title), mo = /^(\d+)월 프로모션 결과/.exec(title);
    const t = w ? Date.UTC(2026, Number(w[1]) - 1, Number(w[2]) * 7 + (title.includes('후기') ? 1 : -5), 1 + (n % 6), (n * 17) % 60)
      : mo ? Date.UTC(2026, Number(mo[1]), 3 + (n % 3), 2 + (n % 5), (n * 13) % 60) : null;
    return t == null ? null : Math.round((now() - t) / 60000);
  };
  let seq = 0;
  for (const [cat, titles] of Object.entries(TITLES)) {
    titles.forEach((title, i) => {
      const n = seq++;
      const m = MADE[cat];
      const ago = FRESH[title] ?? datedAgo(title, n) ?? (3 + ((n * 37) % 190)) * D + ((n * 53) % 600);
      const fresh = FRESH[title] != null || datedAgo(title, n) != null;
      docs.push({
        name: `${cat}-${String(i + 1).padStart(2, '0')}`, title, cat, type: m.type, by: m.who[n % m.who.length], updated: at(ago),
        created: at(fresh ? ago + (n % 3) * 20 : ago + ((n * 11) % 60) * D), pinned: false, body: m.body(title),
        confidence: m.ai && m.ai.test(title) ? 'ai' : 'human', version: 1 + (n % 5), lifecycle: 'active',
      });
    });
  }
  //  검토 대기: AI 가 새로 쓴 지식 둘과 고친 것 하나. world.pipeline.recent 의 「지식 2건을 만들었습니다」, 「지식 1건을 고쳤습니다」 와 같은 일이다.
  const pendingDocs = [
    { name: 'tasting-review-opinions', title: '시식 후기에서 자주 나온 의견', cat: 'review', type: 'research', by: 'haneul-kim', updated: at(41), created: at(41), pinned: false, confidence: 'ai', version: 1, lifecycle: 'pending',
      body: '시식 후기 설문 40건을 읽고 자주 나온 의견을 모았습니다.\n\n- 밤 라떼는 단맛이 적당하다는 의견이 많았습니다.\n- 배 에이드는 조금 달다는 의견이 9건 있었습니다.\n- 단호박 스콘은 데워서 달라는 요청이 있었습니다.\n- 무화과 크림 라떼는 크림을 더 올려 달라는 의견이 있었습니다.' },
    { name: 'pear-ade-sweetness', title: '배 에이드는 시럽을 줄여 달라는 의견', cat: 'review', type: 'research', by: 'haneul-kim', updated: at(41), created: at(41), pinned: false, confidence: 'ai', version: 1, lifecycle: 'pending',
      body: '시식 후기 40건 가운데 9건이 배 에이드가 달다고 적었습니다.\n\n- 시럽을 한 펌프 줄인 시안을 다시 시식해 보자는 제안이 있었습니다.\n- 레시피는 아직 바꾸지 않았습니다.' },
  ];
  const revisions = [
    { id: 31, name: 'weekly-meeting-1006', mode: 'staged', actor_kind: 'ai', proposed_by: 'haneul-kim', agent: '지식 정리', updated_at: at(9), created_at: at(9), added: 1, removed: 0, edits: 1, conflict: false,
      add: '\n- 출시 첫 주 쿠폰 할인율은 15%로 합니다.' },
  ];
  const allDocs = () => [...docs, ...pendingDocs];
  const docOf = (name) => allDocs().find((d) => d.name === name) || null;
  const lifeOf = (d) => (mem.approved.has(d.name) ? 'active' : d.lifecycle);
  const bodyOf = (d) => mem.bodies.get(d.name) ?? d.body;
  const titleOf = (d) => mem.titles.get(d.name) ?? d.title;
  const wikiOf = (d) => (mem.pinned.has(d.name) ? mem.pinned.get(d.name) : d.pinned);
  const openRevs = () => revisions.filter((r) => !mem.revDone.has(r.id));
  const waiting = () => pendingDocs.filter((d) => lifeOf(d) === 'pending' && !mem.rejected.has(d.name));
  const liveDocs = () => allDocs().filter((d) => lifeOf(d) === 'active' && !mem.rejected.has(d.name));

  /** 지식 한 줄. 꼴: GET /api/ui/knowledge 의 entries(apps/builtin/company-brain/ui/wiki-main.ts fetchList, web/review.ts reviewQueuePanel). */
  function knowledgeRow(d, light) {
    const c = catOf(d.cat);
    return {
      name: d.name, title: titleOf(d), ...(light ? {} : { body_md: bodyOf(d) }), injection: 'recalled', provenance: 'authored', lifecycle: lifeOf(d), supersedes: null, superseded_by: null,
      confidence: d.confidence, source: d.confidence === 'ai' ? 'mcp' : 'web', external_system: null, external_instance: null, external_id: null, external_url: null,
      occurred_at: null, last_synced_at: null, as_of: null, parent_name: null, summary: null, author: null, source_ref: null, sort: 0, is_wiki: !!wikiOf(d), searchable: true,
      type: d.type, is_folder: false, visibility: 'open', version: d.version, created_at: d.created, updated_at: d.updated, updated_by: d.by, icon: null, cover: null,
      category_key: c?.key ?? null, category_name: c?.name ?? null,
    };
  }
  /** 목록. 주소의 거르개를 그대로 따른다(is_wiki, category, type, q, lifecycle). */
  function knowledgeList(q) {
    const life = (q.get('lifecycle') || 'active').split(',');
    const words = String(q.get('q') || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const cat = q.get('category');
    let rows = allDocs().filter((d) => life.includes(lifeOf(d)) && !mem.rejected.has(d.name));
    if (q.get('is_wiki') === 'true') rows = rows.filter((d) => wikiOf(d));
    if (cat === 'none') rows = [];
    else if (cat) { const c = catBy(cat); rows = rows.filter((d) => c && d.cat === c.key); }
    if (q.get('type')) rows = rows.filter((d) => d.type === q.get('type'));
    if (words.length) rows = rows.filter((d) => words.every((w) => (titleOf(d) + '\n' + bodyOf(d)).toLowerCase().includes(w)));
    rows.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    const limit = Math.max(1, Number(q.get('limit') || 50)), offset = Number(q.get('offset') || 0);
    const light = q.get('light') === '1';
    return { entries: rows.slice(offset, offset + limit).map((d) => knowledgeRow(d, light)), total: rows.length, limit, offset, has_more: offset + limit < rows.length };
  }
  //  증류로 생긴 지식(world.sources 의 distilled) 말고, 사람이 근거로 이어 둔 자료. 가격은 10월 6일 회의에서 원가표를 보고 정했다.
  const CITES = { 'autumn-menu-pricing': [9004, 9006] };
  /** 그 자료에서 나온 지식(증류한 것과 근거로 이어 둔 것). */
  const knowOf = (s) => [s.distilled && docOf(s.distilled), ...Object.keys(CITES).filter((n) => CITES[n].includes(s.id)).map(docOf)].filter(Boolean);
  /** 문서 하나. 꼴: web/wiki-doc.ts buildWikiDoc(분류, 근거 자료, 이어진 문서). */
  function knowledgeDetail(d) {
    const c = catOf(d.cat);
    const from = sources.filter((s) => s.distilled === d.name);
    const cited = (CITES[d.name] || []).map((id) => sources.find((s) => s.id === id)).filter(Boolean);
    const near = docs.filter((x) => x.cat === d.cat && x.name !== d.name).slice(0, 2);
    const rev = openRevs().find((r) => r.name === d.name);
    return {
      knowledge: {
        ...knowledgeRow(d, false), fields: {}, props_ui: null,
        categories: c ? [{ category_id: c.id, state: 'confirmed', key: c.key, name: c.name }] : [],
        links: { outgoing: world.knowledge.some((k) => k.name === d.name) ? near.map((x) => ({ name: x.name, relation: 'related', origin: 'manual', title: titleOf(x) })) : [], incoming: [], superseded: [] },
        sources: [...from.map((s) => ({ source_id: s.id, relation: 'derived_from', title: s.title, kind: s.kind })), ...cited.map((s) => ({ source_id: s.id, relation: 'cites', title: s.title, kind: s.kind }))],
        children: [], children_total: 0, ancestors: [],
      },
      ...(rev ? { pending_revision: { id: rev.id, mode: rev.mode, created_at: rev.created_at } } : {}),
    };
  }
  /** 고친 기록. 꼴: web/wiki-history.ts HistoryRow. 판마다 한 줄, 맨 아래가 처음 만든 줄이다. */
  function historyRows(d) {
    const rows = [];
    for (let v = d.version; v >= 1; v--) {
      const first = v === 1;
      const when = first ? d.created : new Date(new Date(d.updated).getTime() - (d.version - v) * 3 * D * 60000).toISOString();
      const ai = d.confidence === 'ai' && (first || v % 2 === 0);
      rows.push({
        audit_id: 7000 + v + docs.indexOf(d) * 10, at: when, op: first ? 'insert' : 'update', kind: 'content', entity: 'knowledge',
        actor: d.by, actor_display: ai ? '지식 정리' : nameOf(d.by), actor_kind: ai ? 'ai' : 'human', channel: ai ? 'mcp' : 'web',
        version_before: first ? null : v - 1, version_after: v, added: first ? bodyOf(d).split('\n').length : 1 + (v % 3), removed: first ? 0 : v % 2,
        title_before: null, title_after: null, title_changed: false, category_before: null, category_after: null,
      });
    }
    return rows;
  }
  function historyDetail(d, auditId) {
    const row = historyRows(d).find((r) => r.audit_id === Number(auditId));
    const body = bodyOf(d);
    const lines = body.split('\n');
    const before = row && row.op === 'insert' ? null : { title: titleOf(d), body_md: lines.slice(0, -1).join('\n') };
    return { audit_id: Number(auditId), before, after: { title: titleOf(d), body_md: body } };
  }

  // ══ ③ 자료 ════════════════════════════════════════════════════════════
  //  world.sources 열두 건에, 오늘 아침 슬랙 대화 열두 건(world.pipeline.recent 의 「새 대화 12건」)과 지난 몇 주의 자료를 더했다.
  //  from 은 world 와 같은 낱말이다: slack · notion · gdrive · gmail · upload · ai · note.
  const MORE_SOURCES = [
    ['slack', '#매장운영', '성수점 2번 머신 점검 기사님이 11시에 오십니다.', 'minjae-jung', 9],
    ['slack', '#마케팅', '메뉴 소개 문구 초안을 오늘 오후에 공유하겠습니다.', 'haneul-kim', 14],
    ['slack', '#매장운영', '합정점 오픈 점검을 마쳤습니다. 이상 없습니다.', 'seojun-park', 18],
    ['slack', '#마케팅', '가을 메뉴 포스터 시안 두 가지를 올렸습니다. 의견 부탁드려요.', 'doyun-lee', 22, { replies: 2 }],
    ['slack', '#매장운영', '망원점 쇼케이스 온도를 4도로 맞췄습니다.', 'minjae-jung', 25],
    ['slack', '#매장운영', '연남점 우유 발주는 수요일로 옮기겠습니다.', 'seojun-park', 31],
    ['slack', '#매장운영', '성수점 오픈 점검을 마쳤습니다. 2번 머신만 온도가 낮습니다.', 'minjae-jung', 38],
    ['slack', '#마케팅', '출시 첫 주 쿠폰은 15%로 확정합니다.', 'yuna-choi', 47, { replies: 1 }],
    ['slack', '#매장운영', '원가표 검토는 목요일 오전까지 올리겠습니다.', 'seojun-park', 52],
    ['slack', '#마케팅', '시식 후기 설문이 40건 모였습니다. 요약해서 올릴게요.', 'haneul-kim', 63],
    ['slack', '#매장운영', '배 에이드 시럽이 금요일에 들어옵니다.', 'minjae-jung', 71],
    ['slack', '#매장운영', '단호박 스콘 시식 수량은 매장마다 20개로 준비합니다.', 'seojun-park', 84],
    ['ai', '가을 메뉴 출시', '시식_후기_요약.md', 'haneul-kim', 50, { size: 1536, session: 'box-haneul-kim-c3d4e5f6' }],
    ['upload', '김하늘', '가을_메뉴_소개_문구_초안.md', 'haneul-kim', D + 2 * H, { size: 1228 }],
    ['slack', '#마케팅', '인스타그램 10월 3주차 게시물 문구를 올렸습니다.', 'doyun-lee', D + 3 * H],
    ['gmail', '받은편지함', '[인쇄] 가을 포스터 시안 확인 요청', 'doyun-lee', D + 4 * H, { sender: '인쇄 담당자', text: '가을 포스터 시안을 보내 드립니다. 수요일까지 확인해 주시면 금요일에 인쇄를 마칩니다.' }],
    ['slack', '#매장운영', '합정점 그라인더 날을 교체했습니다.', 'seojun-park', D + 5 * H],
    ['note', '김하늘', '성수점 점검 기사 방문 메모', 'haneul-kim', D + 6 * H, { kind: 'minutes', text: '2번 머신의 추출 온도가 낮게 나온다. 화요일 11시에 기사님이 방문한다. 부품을 바꿔야 하면 견적을 먼저 받는다.' }],
    ['slack', '#매장운영', '성수점 마감 정산에서 차액이 없었습니다.', 'minjae-jung', 2 * D + 2 * H],
    ['upload', '박서준', '직원_근무표_10월.csv', 'seojun-park', 2 * D + 3 * H, { size: 3072 }],
    ['slack', '#매장운영', '이번 주 위생 점검표를 모두 받았습니다.', 'seojun-park', 3 * D + H],
    ['slack', '#마케팅', '밤 라떼 사진 촬영은 금요일 오전으로 잡았습니다.', 'haneul-kim', 4 * D],
    ['slack', '#매장운영', '망원점 제빙기 청소를 마쳤습니다.', 'minjae-jung', 5 * D],
    ['gmail', '받은편지함', '[포장재] 10월 견적서', 'haneul-kim', 5 * D + 2 * H, { sender: '포장재 납품 담당자', text: '요청하신 가을 컵 홀더 5,000장의 견적서를 보내 드립니다.' }],
    ['gdrive', '메뉴', '메뉴판 2026 가을.pdf', 'doyun-lee', 6 * D, { size: 2411520, text: '## 가을 메뉴 가격\n\n- 밤 라떼 5,800원\n- 무화과 크림 라떼 6,200원\n- 단호박 스콘 4,200원\n- 배 에이드 5,500원' }],
    ['slack', '#매장운영', '신입 직원 교육은 다음 주 월요일에 시작합니다.', 'seojun-park', 6 * D + 2 * H],
    ['slack', '#마케팅', '10월 프로모션 일정표 초안을 공유합니다.', 'yuna-choi', 8 * D],
    ['gdrive', '메뉴', '가을 메뉴 레시피 카드.pdf', 'seojun-park', 8 * D + 3 * H, { size: 912384, text: '## 밤 라떼\n\n에스프레소 2샷, 밤 페이스트 30g, 우유 200ml.\n\n## 배 에이드\n\n배 시럽 3펌프, 탄산수 250ml, 얼음.' }],
    ['notion', '브랜드', '인스타그램 게시물 문구 모음', 'doyun-lee', 9 * D, { text: '주 3회 게시물의 문구를 모아 둡니다.\n\n- 재료와 맛을 먼저 말합니다.\n- 느낌표는 한 번만 씁니다.' }],
    ['slack', '#마케팅', '컵 홀더 가을 디자인 인쇄를 맡겼습니다.', 'doyun-lee', 9 * D + 4 * H],
    ['slack', '#매장운영', '연남점 포스 프린터를 교체했습니다.', 'minjae-jung', 10 * D],
    ['slack', '#마케팅', '9월 프로모션 결과를 정리해서 올렸습니다.', 'haneul-kim', 12 * D],
    ['upload', '김하늘', '9월_매출_요약.csv', 'haneul-kim', 12 * D + 2 * H, { size: 4096 }],
    ['slack', '#매장운영', '디카페인 원두 재고가 2주 분량 남았습니다.', 'seojun-park', 13 * D],
    ['notion', '주간 회의록', '10월 1주차 주간 회의', 'haneul-kim', 14 * D, { text: '참석: 최유나, 김하늘, 박서준\n\n1. 가을 메뉴 이름 확정\n2. 시식 일정\n3. 9월 프로모션 결과\n4. 가을 메뉴 가격은 다음 회의에서 정하기' }],
    ['slack', '#마케팅', '가을 메뉴 이름은 네 가지로 확정했습니다.', 'yuna-choi', 15 * D],
    ['notion', '매장 운영 매뉴얼', '마감 정산 절차', 'seojun-park', 16 * D, { text: '1. 포스에서 일 마감을 누릅니다.\n2. 현금 시재를 세어 적습니다.\n3. 차액이 있으면 사유를 남깁니다.' }],
    ['notion', '주간 회의록', '9월 4주차 주간 회의', 'haneul-kim', 21 * D, { text: '참석: 최유나, 김하늘, 이도윤\n\n1. 가을 메뉴 후보\n2. 포스터 일정' }],
    ['gdrive', '매장 운영', '위생 점검표 양식.xlsx', 'minjae-jung', 30 * D, { size: 18432, text: '| 항목 | 오픈 직후 | 오후 3시 |\n|---|---|---|\n| 손 씻기 | | |\n| 쇼케이스 온도 | | |\n| 행주 소독 | | |' }],
    ['slack', '#마케팅', '추석 연휴 영업 시간 안내문을 올렸습니다.', 'doyun-lee', 17 * D],
    ['slack', '#마케팅', '9월 쿠폰 사용률은 12%였습니다. 자세한 표는 드라이브에 있습니다.', 'haneul-kim', 19 * D, { replies: 1 }],
    ['slack', '#마케팅', '가을 메뉴 시식회는 10월 8일 목요일에 합니다.', 'yuna-choi', 20 * D, { replies: 3 }],
    ['slack', '#마케팅', '포스터 문구는 브랜드 말투 안내를 따라 주세요.', 'doyun-lee', 23 * D],
    ['slack', '#마케팅', '무화과 크림 라떼 사진을 다시 찍었습니다.', 'haneul-kim', 26 * D],
    ['slack', '#마케팅', '10월 프로모션 예산안을 공유합니다.', 'yuna-choi', 28 * D],
    ['slack', '#마케팅', '가을 메뉴 가격을 메뉴판 시안에 반영했습니다.', 'doyun-lee', 5 * D + 3 * H, { replies: 1 }],
  ].map(([from, where, title, who, ago, o], i) => ({ id: 9101 + i, from, where, title, who, at: at(ago), distilled: null, text: '', ...(o || {}) }));
  //  world 에 글이 비어 있는 파일의 본문(뽑아 둔 글)과 파일 실물.
  const SOURCE_TEXT = {
    9006: '가을 메뉴 4종의 재료비와 가격입니다.\n\n| 메뉴 | 재료비 | 판매가 | 원가율 |\n|---|---|---|---|\n| 밤 라떼 | 1,740원 | 5,800원 | 30% |\n| 무화과 크림 라떼 | 1,920원 | 6,200원 | 31% |\n| 단호박 스콘 | 1,180원 | 4,200원 | 28% |\n| 배 에이드 | 1,430원 | 5,500원 | 26% |',
    9007: '## 오픈\n\n오픈 40분 전에 도착해 머신을 켜고 추출 온도를 확인합니다.\n\n## 마감\n\n포스에서 일 마감을 누르고 현금 시재를 맞춥니다.\n\n## 위생\n\n오픈 직후와 오후 3시에 점검표를 작성합니다.',
  };
  const FILES = {
    '시식_후기_설문.csv': '응답 번호,매장,메뉴,점수,의견\n1,성수점,밤 라떼,5,단맛이 적당하고 밤 향이 진해요\n2,성수점,배 에이드,3,조금 달아요\n3,합정점,단호박 스콘,4,데워 주시면 더 좋겠어요\n4,합정점,무화과 크림 라떼,5,크림이 맛있어요\n5,망원점,배 에이드,3,시럽을 줄이면 좋겠어요\n6,망원점,밤 라떼,4,따뜻한 것도 맛있어요\n7,연남점,무화과 크림 라떼,4,크림을 더 올려 주세요\n8,연남점,단호박 스콘,5,가을에 잘 어울려요\n',
    '가을_메뉴_출시_일정.html': '<!doctype html><html lang="ko"><meta charset="utf-8"><title>가을 메뉴 출시 일정</title><style>body{font:15px/1.6 system-ui,sans-serif;margin:28px;color:#1f2430}h1{font-size:22px}table{border-collapse:collapse;width:100%;margin-top:14px}th,td{border:1px solid #d9dde5;padding:9px 12px;text-align:left}th{background:#f3f5f9}</style><h1>가을 메뉴 출시 일정</h1><p>10월 6일 주간 회의에서 정한 대로 정리했습니다.</p><table><tr><th>날짜</th><th>할 일</th><th>담당</th></tr><tr><td>10월 14일</td><td>메뉴 소개 문구 확정</td><td>김하늘</td></tr><tr><td>10월 15일</td><td>원가표 검토</td><td>박서준</td></tr><tr><td>10월 16일</td><td>매장 공지문 배포</td><td>이도윤</td></tr><tr><td>10월 20일</td><td>전 매장 출시</td><td>최유나</td></tr></table></html>',
    '쿠폰_문구_3안.md': '# 쿠폰 문구 3안\n\n할인은 15%입니다. 정가의 20%를 넘기지 않습니다.\n\n1. 가을 메뉴 첫 주, 15% 쿠폰을 드립니다.\n2. 밤 라떼가 나왔습니다. 첫 주에는 15% 할인합니다.\n3. 가을 한 잔, 이번 주에는 15% 가볍게.\n',
    '시식_후기_요약.md': '# 시식 후기 요약\n\n설문 40건을 읽었습니다.\n\n- 밤 라떼: 단맛이 적당하다는 의견이 많았습니다.\n- 배 에이드: 달다는 의견이 9건 있었습니다.\n- 단호박 스콘: 데워 달라는 요청이 있었습니다.\n',
    '가을_메뉴_소개_문구_초안.md': '# 가을 메뉴 소개 문구 초안\n\n- 밤 라떼: 구운 밤을 갈아 넣었습니다.\n- 무화과 크림 라떼: 무화과 조림 위에 크림을 올렸습니다.\n- 단호박 스콘: 단호박을 넣어 구웠습니다.\n- 배 에이드: 배를 졸여 만든 시럽을 씁니다.\n',
    '직원_근무표_10월.csv': '매장,이름,월,화,수,목,금\n성수점,정민재,오픈,오픈,휴무,마감,마감\n합정점,박서준,마감,휴무,오픈,오픈,마감\n',
    '9월_매출_요약.csv': '매장,매출,전월 대비\n성수점,"4,820만원",+6%\n합정점,"3,910만원",+2%\n망원점,"3,240만원",-1%\n연남점,"3,560만원",+4%\n',
  };
  const SYS_OF = { slack: ['slack', 'slack'], notion: ['notion', 'notion_doc'], gdrive: ['gdrive', 'drive_file'], gmail: ['gmail', 'email'], upload: ['local', 'local_file'], ai: ['local', 'local_file'], note: [null, 'other'] };
  const KIND_OF_SYSTEM = { slack: 'slack', notion: 'notion_doc', gdrive: 'drive_file', gmail: 'email', local: 'local_file' };
  const GMAIL_SENDER = { 9008: '원두 납품 담당자' };
  const extOf = (t) => (/\.([a-z0-9]+)$/i.exec(t)?.[1] || '').toLowerCase();
  /** 대화 글(「이름: 말」 여러 줄)을 마크다운으로. 한 줄뿐인 슬랙 대화는 제목이 곧 말이다. */
  const chatBody = (s) => (s.text || `${nameOf(s.who)}: ${s.title}`).split('\n').map((l) => l.replace(/^([^:]{2,6}): /, '**$1** ')).join('\n\n');
  const sources = [...world.sources, ...MORE_SOURCES].map((s) => {
    const [system, kindBase] = SYS_OF[s.from];
    const isFile = system === 'local';
    const body = s.from === 'slack' ? chatBody(s) : (isFile ? FILES[s.title] : null) ?? SOURCE_TEXT[s.id] ?? s.text ?? '';
    const replies = s.from === 'slack' ? (s.replies ?? Math.max(0, (s.text || '').split('\n').length - 1)) : 0;
    return { ...s, system, kind: s.kind || kindBase, container: String(s.where || '').replace(/^#/, ''), body, replies, isFile };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at)));

  /** 자료 한 줄. 꼴: apps/builtin/sources/ui/app.ts rowOf · metaOf, plan.ts rowGroup · originOf. */
  function sourceRow(s) {
    const who = member(s.who);
    const base = { _item_type: 'note', author_name: who?.name || '', author_is_bot: false, container_name: s.container, author_external_id: s.who };
    let fields = base, url = null;
    if (s.from === 'slack') {
      const ref = s.container === '마케팅' ? 'C01MARKETING' : 'C02STORES';
      const ts = String(Math.floor(new Date(s.at).getTime() / 1000)) + '.000100';
      fields = { ...base, ts, is_bot: false, _item_type: 'message', container_ref: ref, channel_is_private: false, ...(s.replies ? { thread_ts: ts, reply_count: s.replies } : {}) };
      url = `https://ondo.slack.example/archives/${ref}/p${s.id}`;
    } else if (s.from === 'notion') { fields = { ...base, _item_type: 'page', container_ref: 'notion:' + s.container }; url = `https://notion.example/ondo/${s.id}`; }
    else if (s.from === 'gdrive') { fields = { ...base, _item_type: 'file', container_ref: 'folder:' + s.container, ext: extOf(s.title), bytes: s.size || 0 }; url = `https://drive.example/file/${s.id}`; }
    else if (s.from === 'gmail') { fields = { ...base, _item_type: 'email', author_name: s.sender || GMAIL_SENDER[s.id] || who?.name || '', container_ref: 'INBOX' }; url = `https://mail.example/ondo/${s.id}`; }
    else if (s.isFile) {
      //  올린 파일과 AI 가 만든 파일. 화면은 entry 가 'generated' 인 것만 AI 가 만든 파일로 본다.
      //  주소의 root 를 personal 로 두면 원문 칸이 /api/ui/sources/<id>/original 로 실물을 받는다(이 파일이 답한다).
      const made = s.from === 'ai';
      const project = made ? world.projects.find((p) => p.name === s.where) : null;
      fields = { ...base, ext: extOf(s.title), path: (made ? '' : 'uploads/') + s.title, root: made ? 'project' : 'personal', bytes: s.size || (FILES[s.title] || '').length, entry: made ? 'generated' : 'upload',
        extracted: true, local_kind: 'text', author_name: who?.email || '', container_ref: made ? 'project:' + (project?.id ?? '') : 'personal:' + s.who, container_name: made ? s.where : 'uploads',
        ...(made ? { project_name: s.where, entry_session: s.session || null } : {}) };
      url = '#/f?root=personal&path=' + encodeURIComponent(fields.path);
    }
    const know = knowOf(s)[0] || null;
    return {
      id: s.id, name: null, kind: s.kind, title: s.title, provenance: 'observed', external_system: s.system, external_url: url, occurred_at: s.at, updated_at: s.at, fields,
      parent_external_id: null, visibility: 'open', has_knowledge: !!know, categories: know ? [{ key: know.cat, name: catOf(know.cat)?.name }] : [],
      body_len: Math.max(20, s.body.length), reply_n: s.replies,
    };
  }
  /** 자료 하나. 꼴: app.ts readSheet(본문, 여기서 나온 지식, 이어진 자료). */
  function sourceDetail(s) {
    const row = sourceRow(s);
    const know = knowOf(s);
    return { source: { ...row, body_md: s.body, external_instance: s.system || 'lively', external_id: `${s.system || 'authored'}:${s.id}`, last_synced_at: s.at, author: s.who, lifecycle: 'active', created_at: s.at, updated_by: s.who,
      knowledge: know.map((k) => ({ name: k.name, title: titleOf(k) })), parent: null, replies: [], reply_count: s.replies, occurred_at_local: s.at } };
  }
  //  사이드바 나무의 가지와 수. 합계가 world.pipeline.sourcesTotal 이다. 목록에 실제로 있는 줄은 그 가운데 최근 것이다.
  const countOf = (key) => world.connectors.find((c) => c.key === key)?.count || 0;
  const TREE = [
    ['slack', '매장운영', 'collected', 472, 41], ['slack', '마케팅', 'collected', countOf('slack') - 472, 96],
    ['notion', '브랜드', 'collected', 21, 9], ['notion', '매장 운영 매뉴얼', 'collected', 37, 22], ['notion', '주간 회의록', 'collected', countOf('notion') - 58, 30],
    ['gdrive', '메뉴', 'collected', 17, 6], ['gdrive', '매장 운영', 'collected', countOf('google') - 17, 8],
    ['gmail', '받은편지함', 'collected', 3, 0],
    ['local', 'uploads', 'uploaded', 4, 0], ['local', '가을 메뉴 출시', 'made_ai', 2, 0], ['local', '10월 프로모션', 'made_ai', 1, 0],
    ['authored', '메모', 'made_note', 2, 0],
  ].map(([system, container, group, n, linked]) => ({ system, container, group, n, linked }));
  const groupOf = (s) => (s.system === null ? 'made_note' : s.system !== 'local' ? 'collected' : s.from === 'ai' ? 'made_ai' : 'uploaded');
  const uploaders = () => world.members.map((m) => ({ name: m.email, id: m.id, n: sources.filter((s) => s.from === 'upload' && s.who === m.id).length })).filter((u) => u.n > 0);
  function sourceTree() {
    const byPlace = (n) => n.group === 'collected' || n.group === 'made_ai';
    const newest = (n) => sources.find((s) => (s.system || 'authored') === n.system && groupOf(s) === n.group && (!byPlace(n) || s.container === n.container))?.at || at(30 * D);
    return { nodes: TREE.map((n) => ({ ...n, newest: newest(n) })), uploaders: uploaders() };
  }
  /** 목록. 고른 묶음의 전체 수는 나무의 수를 쓰고, 받아 둔 줄이 모자라면 예전 줄을 날짜만 옮겨 잇는다. */
  function sourceList(q) {
    const group = q.get('group'), system = q.get('system'), container = q.get('container'), author = q.get('author'), kind = q.get('kind');
    const words = String(q.get('q') || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const inSel = (g, sys, c) => (!group || g === group || (group === 'made' && g.startsWith('made_'))) && (!system || sys === system) && (!container || c === container);
    let rows = sources.filter((s) => inSel(groupOf(s), s.system || 'authored', s.container));
    if (author) rows = rows.filter((s) => member(s.who)?.email === author);
    if (kind) rows = rows.filter((s) => s.kind === kind);
    const narrowed = words.length > 0 || q.get('linked') === 'true';
    if (words.length) rows = rows.filter((s) => words.every((w) => (s.title + '\n' + s.body).toLowerCase().includes(w)));
    if (q.get('linked') === 'true') rows = rows.filter((s) => knowOf(s).length);
    const sort = q.get('sort');
    if (sort === 'oldest') rows = rows.slice().reverse();
    else if (sort === 'title') rows = rows.slice().sort((a, b) => a.title.localeCompare(b.title, 'ko'));
    const whole = author ? rows.length : TREE.filter((n) => inSel(n.group, n.system, n.container) && (!kind || KIND_OF_SYSTEM[n.system] === kind)).reduce((a, n) => a + n.n, 0);
    const total = narrowed ? rows.length : Math.max(rows.length, whole);
    const limit = Math.max(1, Number(q.get('limit') || 60)), offset = Number(q.get('offset') || 0);
    const entries = [];
    for (let i = offset; i < Math.min(total, offset + limit) && rows.length; i++) {
      const s = rows[i % rows.length], lap = Math.floor(i / rows.length);
      entries.push(lap === 0 ? sourceRow(s) : sourceRow({ ...s, id: s.id + lap * 1000, distilled: null, at: new Date(new Date(s.at).getTime() - lap * 31 * D * 60000).toISOString() }));
    }
    return { entries, total, limit, offset, has_more: offset + limit < total };
  }

  // ══ ④ 수집 · 증류 ═════════════════════════════════════════════════════
  const P = world.pipeline;
  const EVERY = { '10분마다': 600, '30분마다': 1800, '1시간마다': 3600 };
  const agoOf = (iso) => Math.round((now() - new Date(iso).getTime()) / 60000);
  const PRESETS = [['slack', 'Slack'], ['notion', 'Notion'], ['gdrive', 'Google Drive'], ['gmail', 'Gmail'], ['github', 'GitHub'], ['linear', 'Linear'], ['outlook', 'Outlook'], ['figma', 'Figma']];
  //  수집기: world.pipeline.collectors 셋 + 연결만 하고 꺼 둔 지메일(world.connectors 의 collecting: false).
  const collectors = [
    ...P.collectors.map((c, i) => ({ id: i + 1, preset: PRESETS[i], label: c.name, enabled: c.on, every: EVERY[c.every] || 1800, last: c.last })),
    { id: 4, preset: PRESETS[3], label: '지메일 받은편지함', enabled: false, every: 1800, last: at(D + 4 * H) },
  ];
  /** 수집기 한 줄. 꼴: web/context-collectors.ts collectorRow, web/context-map.ts(연결된 수집기 판정은 enabled 와 config.token_source). */
  const collectorRow = (c) => ({
    id: c.id, key: c.preset[0], preset_key: c.preset[0], instance_key: world.workspace.slug, label: c.label, enabled: c.enabled, config: { token_source: 'connect:' + c.preset[0] }, secretsSet: {},
    sync_interval_sec: c.every, output_mode: 'preset', output_config: {}, note: '', sort: c.id, updated_at: at(9 * D), unit_managed: true, preset_label: c.preset[1], fields: [],
    guide: { intro: '', steps: [], url: '' }, secrets_enabled: true, sync_job: { enabled: c.enabled, interval_sec: c.every, fail_streak: 0, auto_disabled_at: null, auto_disabled_reason: null },
    last_run: { id: 5000 + c.id, status: 'ok', mode: 'incremental', started_at: c.last, finished_at: new Date(new Date(c.last).getTime() + 14000).toISOString(), error: null },
  });
  //  증류 업무: world.pipeline.distillers 셋. 읽는 곳과 남길 기준은 이름에 맞춰 적었다.
  const DUTY = [
    { key: 'liv-d-meetings', kinds: ['slack', 'notion_doc'], channels: ['마케팅', '주간 회의록'], type: 'decision', cat: null, backlog: 7, first: [12, 0, 1],
      criteria: '회의와 대화에서 날짜, 담당자, 금액처럼 정해진 것만 남깁니다. 의견만 오간 대화는 건너뜁니다. 이미 있는 결정이 바뀌면 새로 쓰지 않고 그 지식을 고칩니다.' },
    { key: 'liv-d-rules', kinds: ['notion_doc', 'drive_file'], channels: ['브랜드', '매장 운영 매뉴얼', '메뉴', '매장 운영'], type: 'reference', cat: null, backlog: 3, first: [4, 0, 0],
      criteria: '매장과 메뉴에 늘 적용되는 규칙과 절차를 남깁니다. 한 번만 있었던 일은 남기지 않습니다. 숫자와 기준은 원문 그대로 적습니다.' },
    { key: 'liv-d-voices', kinds: ['slack', 'local_file'], channels: ['매장운영', 'uploads'], type: 'research', cat: 'review', backlog: 8, first: [9, 2, 0],
      criteria: '고객 후기와 설문에서 여러 번 나온 의견을 모아 남깁니다. 한 사람의 의견은 건수와 함께 적습니다. 직원끼리의 대화는 건너뜁니다.' },
  ];
  const distillers = P.distillers.map((d, i) => ({ id: i + 1, label: d.name, enabled: d.on, every: EVERY[d.every] || 1800, last: d.last, made: d.made, ...DUTY[i] }));
  /** 증류 업무 한 장. 꼴: apps/builtin/distill/ui/distillers.ts distillerCard. */
  const distillerRow = (d) => ({
    id: String(d.id), key: d.key, label: d.label, enabled: d.enabled, priority: 40 - d.id * 10, match_kinds: d.kinds, match_system: null, include_channels: d.channels, exclude_channels: null,
    include_authors: null, exclude_authors: null, exclude_bots: true, min_chars: 20, lookback_days: null, match_visibility: null, criteria_md: d.criteria, format_md: null, target_category: d.cat,
    default_type: d.type, name_prefix: null, thread_aware: d.kinds.includes('slack'), prefilter_level: 1, prefilter_rules: null, prompt_sections: null, batch_size: 20, batch_max_msgs: 200,
    mode: 'headless', session_ref: null, harness: null, model: null, effort: null, requester: world.me.id, last_run_at: d.last, last_status: 'ok', last_summary: null, note: null,
    updated_at: at(8 * D), input: 'source', scope_text: d.channels.join(', '),
  });
  const backlog = () => distillers.reduce((n, d) => n + d.backlog, 0);
  const distillersView = () => ({
    distillers: distillers.map(distillerRow), knowledge_lanes: [],
    coverage: { total_undistilled: 1104, uncovered: 0, uncovered_reviewed: 0, uncovered_channels: [],
      distillers: distillers.map((d) => ({ id: String(d.id), key: d.key, label: d.label, enabled: d.enabled, priority: 40 - d.id * 10, backlog: d.backlog, reviewed: 300 + d.made * 4 })),
      knowledge: { total_unclassified: 0, uncovered: 0, lanes: [] } },
    agent: { key: 'knowledge-keeper', name: '지식 정리', stage: 'active', member: null },
  });

  //  자동 실행 기록. 기계(수집기 넷, 증류 업무 셋)마다 마지막 실행에서 주기만큼씩 거슬러 한 달 치를 만든다.
  //  숫자는 차례 번호로 정한다(찍을 때마다 같다). 맨 앞 한 줄은 world.pipeline.recent 의 말과 맞춘다.
  const hourOf = (t) => new Date(t + KST).getUTCHours();
  const runs = [];
  const addRuns = (kind, machineId, name, system, every, lastIso, first, pick) => {
    const start = agoOf(lastIso), step = every / 60;
    for (let k = 0, ago = start; ago < 31 * D; k++, ago += step) {
      const t = now() - ago * 60000, busy = hourOf(t) >= 8 && hourOf(t) < 20 && new Date(t + KST).getUTCDay() !== 0;
      const [read, inserted, updated] = k === 0 ? first : busy ? pick(k) : [0, 0, 0];
      runs.push({ key: `${kind}:${runs.length + 1}`, id: runs.length + 1, kind, machine_id: machineId, name, system, started_at: new Date(t).toISOString(), status: 'ok', error: null,
        inserted, updated, read: kind === 'd' ? read : null, duration_sec: kind === 'c' ? 6 + (k * 7) % 19 : read ? 40 + (k * 31) % 170 : 4, lane: kind === 'd' ? 'source' : null, credits: null });
    }
  };
  const COLLECT_FIRST = [[0, 12, 0], [0, 0, 0], [0, 1, 0], [0, 1, 0]];
  const COLLECT_PICK = [(k) => [0, k % 3 === 0 ? 1 + (k * 5) % 3 : 0, k % 9 === 4 ? 1 : 0], (k) => [0, k % 7 === 2 ? 1 : 0, k % 5 === 1 ? 1 : 0], (k) => [0, k % 6 === 1 ? 1 : 0, k % 11 === 3 ? 1 : 0], () => [0, 0, 0]];
  collectors.filter((c) => c.enabled).forEach((c, i) => addRuns('c', String(c.id), c.label, c.preset[0], c.every, c.last, COLLECT_FIRST[i], COLLECT_PICK[i]));
  distillers.forEach((d) => addRuns('d', 'src:' + d.id, d.label, null, d.every, d.last, d.first, (k) => { const read = k % 3 === 0 ? 0 : 2 + (k * 3) % 7; return [read, read && k % 4 === 1 ? 1 : 0, read && k % 5 === 2 ? 1 : 0]; }));
  runs.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
  const runsBetween = (since, until) => { const a = Date.parse(since) || 0, b = Date.parse(until) || Infinity; return runs.filter((r) => { const t = Date.parse(r.started_at); return t >= a && t < b; }); };
  const dayKey = (iso) => new Date(Date.parse(iso) + KST).toISOString().slice(0, 10);
  /** 여러 날 합계. 꼴: web/context-runs.ts fetchDaily. */
  function runsDaily(q) {
    const list = runsBetween(q.get('since'), q.get('until'));
    const days = new Map();
    for (const r of list) {
      const day = dayKey(r.started_at);
      if (!days.has(day)) days.set(day, { day, c: { runs: 0, failed: 0, inserted: 0, updated: 0, read: 0 }, d: { runs: 0, failed: 0, inserted: 0, updated: 0, read: 0 } });
      const g = days.get(day)[r.kind];
      g.runs++; g.inserted += r.inserted; g.updated += r.updated; g.read += r.read || 0;
    }
    const seen = new Map();
    for (const r of list) if (!seen.has(r.kind + r.machine_id)) seen.set(r.kind + r.machine_id, { id: r.machine_id, kind: r.kind, name: r.name, system: r.system });
    return { since: q.get('since'), until: q.get('until'), now: world.now, tz: q.get('tz') || 'Asia/Seoul', days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)), machines: [...seen.values()],
      recent: list.filter((r) => r.inserted || r.updated).slice(0, 30), usage: { by_day: [], by_lane: [] } };
  }
  /** 실행 한 번이 남긴 것. 꼴: web/context-runs.ts fetchDetail(items 의 tag 는 new 또는 mod). */
  function runDetail(kind, id) {
    const r = runs.find((x) => x.kind === kind && x.id === Number(id));
    if (!r) return { items: [], log: null, summary: null, notes: [] };
    const idx = runs.filter((x) => x.kind === kind && x.machine_id === r.machine_id).indexOf(r);
    if (kind === 'c') {
      const pool = sources.filter((s) => s.system === (r.system === 'gdrive' ? 'gdrive' : r.system));
      const take = (n, off) => Array.from({ length: Math.min(n, pool.length) }, (_, i) => pool[(off + i) % pool.length]);
      const item = (s, tag) => ({ tag, title: s.title, where: (s.from === 'slack' ? '#' : '') + s.container, href: '#/sources/' + s.id });
      return { items: [...take(r.inserted, idx).map((s) => item(s, 'new')), ...take(r.updated, idx + r.inserted).map((s) => item(s, 'mod'))],
        log: `${r.name} 수집을 시작합니다\n새 자료 ${r.inserted}건, 바뀐 자료 ${r.updated}건\n수집을 마쳤습니다`, summary: null, notes: [] };
    }
    const d = distillers.find((x) => 'src:' + x.id === r.machine_id);
    const first = idx === 0;
    const made = first && d?.id === 3 ? pendingDocs : docs.filter((x) => x.confidence === 'ai').slice(idx % 20, (idx % 20) + r.inserted);
    const fixed = first && d?.id === 1 ? [docOf('weekly-meeting-1006')] : docs.slice(idx % 30, (idx % 30) + r.updated);
    const item = (x, tag) => ({ tag, title: titleOf(x), where: catOf(x.cat)?.name || '', href: '#/k/' + x.name });
    return { items: [...made.map((x) => item(x, 'new')), ...fixed.map((x) => item(x, 'mod'))], log: null,
      summary: r.read ? `자료 ${r.read}건을 읽었습니다. 지식 ${r.inserted}건을 새로 쓰고 ${r.updated}건을 고쳤습니다.` : '새로 읽을 자료가 없었습니다.', notes: [] };
  }
  /** 흐름 지도와 탭의 숫자. 꼴: web/context-map.ts, web/context-pipeline.ts. 수는 world.pipeline 그대로다. */
  function pipeline() {
    const job = (id, every, last, on = true) => ({ id, enabled: on, interval_sec: every, last_run_at: last, last_status: 'ok', any_enabled: on });
    const gate = waiting().length + openRevs().length;
    const fill = { configured: 0, enabled: 0, backlog: 0, uncovered: 0, pending_review: 0, held: 0, job: job('classify-knowledge-headless', 3600, at(41)) };
    return {
      stages: {
        collect: { configured: collectors.length, enabled: collectors.filter((c) => c.enabled).length, output: P.sourcesTotal, recent_24h: runsBetween(at(D), world.now).filter((r) => r.kind === 'c').reduce((n, r) => n + r.inserted, 0),
          job: job('collector-1', collectors[0].every, collectors[0].last) },
        distill: { configured: distillers.length, draft: 0, total: distillers.length, enabled: distillers.filter((d) => d.enabled).length, output: P.knowledgeTotal, backlog: backlog(), held: 0,
          job: job('distill-sources-headless', 1800, distillers[0].last), knowledge: fill },
        manage: { configured: 0, enabled: 0, open: { total: 0, high: 0, warn: 0, note: 0 }, by_kind: [], job: null },
        classify: { ...fill, categories: P.categories, no_definition: 0 },
      },
      taxonomy: { categories: P.categories, no_definition: 0 },
      gates: { knowledge_pending: gate, classification_proposed: 0 },
    };
  }
  /** 자동 실행 예약. 수집 · 증류 화면은 view=all 로 묻는다(web/context-stage-job.ts stageJobCard). 자동화 화면(view=workspace)은 다른 파일의 몫이다. */
  function cronJobs() {
    const job = (id, label, action, params, every, last, on = true) => ({ id, label, action, params, interval_sec: every, cron_expr: null, enabled: on, last_run_at: last, last_status: 'ok', last_summary: null,
      next_run_at: new Date(new Date(last).getTime() + every * 1000).toISOString(), note: null, sort: 0, version: 1, created_by: world.me.id, updated_at: at(9 * D), updated_by: world.me.id, run_once: false,
      tenant_id: world.workspace.id, fail_streak: 0, max_fail_streak: 5, auto_disabled_at: null, auto_disabled_reason: null, automation: { kind: 'system' } });
    return { jobs: [
      ...collectors.map((c) => job('collector-' + c.id, c.label, 'connector_sync', { collector_id: c.id }, c.every, c.last, c.enabled)),
      job('distill-sources-headless', '자료 증류', 'distill_sources_headless', { requester: world.me.id }, 1800, distillers[0].last),
      job('classify-knowledge-headless', '카테고리 붙이기', 'classify_knowledge_headless', { requester: world.me.id }, 3600, at(41)),
    ], actions: [], timezone: 'Asia/Seoul' };
  }
  //  세션이 시작할 때 늘 읽는 문서. 흐름 지도의 「항상 읽는 것」 수와 「AI 주입기 설정」의 문서 목록이 이것이다.
  const SECTIONS = {
    'org-defaults': '# 온도커피\n\n온도커피는 매장 네 곳을 운영하는 카페입니다.\n\n- 할인은 정가의 20%를 넘기지 않습니다.\n- 고객에게 보내는 글은 브랜드 말투 안내를 따릅니다.\n- 확실하지 않은 것은 추측하지 않고 물어봅니다.',
    'context-ontology-guide': '# 라이블리를 쓰는 법\n\n지식을 먼저 찾고, 없으면 자료를 찾습니다. 일을 마치면 정한 것을 지식으로 남깁니다.',
    'start-rules': '# 일을 시작할 때\n\n- 프로젝트 본문과 태스크를 먼저 읽습니다.\n- 결과물은 프로젝트 폴더에 저장합니다.',
  };
  const sectionsView = () => ({
    sections: Object.fromEntries(Object.entries(SECTIONS).map(([k, body], i) => [k, { body_md: body, version: 1 + i, sort: i, updated_at: at((20 + i * 7) * D), updated_by: i === 1 ? 'system' : 'yuna-choi' }])),
    sectionDefaults: { 'context-ontology-guide': SECTIONS['context-ontology-guide'] }, lockedSections: ['context-ontology-guide'], injectOntologyGuide: true,
    writebackNoticeDefault: '일을 마쳤으면 정한 것과 알게 된 것을 지식으로 남겨 주세요.', meaning: {},
  });
  /** 관리 데이터. 「AI 주입기 설정」 탭이 이 가운데 sections · injectionConfig · orgHooks 를 읽는다(web/context-deliver.ts, web/admin-injection.ts). */
  const orgView = () => ({
    profile: { name: world.workspace.slug, display_name: world.workspace.name, gateway_url: '', timezone: 'Asia/Seoul', version: 3, updated_at: at(30 * D), updated_by: 'yuna-choi' },
    ...sectionsView(), host_settings: false,
    members: world.members.map((m) => ({ id: m.id, kind: 'human', display_name: m.name, email: m.email, identities: [], body_md: '', state: 'active', scopes: m.role === 'admin' ? ['admin'] : [], is_person: true })),
    tokens: [], runtimeConfig: null,
    injectionConfig: { hooks: { session_preload: true, work_flag: true, stop_writeback_gate: true, self_update: true, concurrent: true }, inject_ontology_guide: true, writeback_notice: null, write_tools: [], pull_tools: [] },
    mcpServers: [], connectors: [], dbSources: [], envSources: [], orgHooks: [], lockedHookIds: [], orgHarnessAssets: [], lockedAssetIds: [], orgAssetPrefs: [], tools: [], builtins: [], toolPolicy: null,
    canEdit: true, canManage: true,
  });
  const hooksPreview = () => ({ hooks: [{ id: 'session-preload', event: 'SessionStart', message: `# ${world.workspace.name}\n\n접속한 사람: ${world.me.name}\n\n` + Object.values(SECTIONS).join('\n\n') }] });

  // ══ ⑤ 처리기 표 ═══════════════════════════════════════════════════════
  const ok = () => ({ ok: true });
  const dec = (v) => decodeURIComponent(v);
  const NOT_DOC = new Set(['similar', 'classifications']);
  const MY_JOB = /^(collector-\d+|distill-sources-headless|classify-knowledge-headless)$/;
  const missing = (what) => ({ __status: 404, __body: { error: 'not_found', message: what + ' 찾을 수 없습니다' } });
  const baseSource = (id) => { const n = Number(id); const lap = n > 10000 ? Math.floor((n - 9000) / 1000) : 0; return sources.find((s) => s.id === n - lap * 1000) || null; };
  const categoryRows = (light) => cats.map((c, i) => ({
    id: c.id, key: c.key, name: c.name, description: CAT_DESC[c.key] || null, should: (CAT_DESC[c.key] || c.name) + '에 관한 지식을 담습니다.', cross_cutting: false, origin: 'human', status: 'confirmed', state: 'active',
    entry_name: null, view_mode: 'list', group_key: c.group, created_at: at((60 + i) * D), updated_at: at((12 + i) * D), group: c.group,
    ...(light ? {} : { knowledge_count: liveDocs().filter((d) => d.cat === c.key).length, mismatch_measurable: true, mismatch_count: 0, avg_confidence: 0.9, proposed_count: 0, repos: [] }),
  }));

  return [
    // ── 분류 ── web/v2/side.ts renderWiki(사이드바 나무), apps/builtin/company-brain/ui/wiki-main.ts renderWikiMain
    ['GET', '/api/ui/category-groups', () => ({ groups: world.categoryGroups.map((g, i) => ({ id: i + 1, key: g.key, name: g.name, hint: GROUP_HINT[g.key] || '', sort: i, state: 'active', origin: 'human', category_count: g.cats.length })) })],
    ['GET', '/api/ui/categories', (req) => ({ categories: categoryRows(req.query.get('light') === '1') })],
    ['GET', /^\/api\/ui\/categories\/(\d+)$/, (_req, m) => { const c = categoryRows(false).find((x) => x.id === Number(m[1])); return c ? { category: c } : missing('분류를'); }],

    // ── 지식 목록과 검토 대기 ── apps/builtin/company-brain/ui/wiki-main.ts fetchList, web/review.ts reviewQueuePanel
    ['GET', '/api/ui/knowledge', (req) => knowledgeList(req.query)],
    ['GET', '/api/ui/review-queue/summary', () => {
      const fresh = waiting(), edits = openRevs();
      const by = new Map();
      for (const k of [...fresh.map((d) => d.cat), ...edits.map((r) => docOf(r.name)?.cat)]) by.set(k, (by.get(k) || 0) + 1);
      return { new: fresh.length, edit: edits.length, total: fresh.length + edits.length, by_category: [...by].map(([key, n]) => ({ key, n })) };
    }],
    ['GET', '/api/ui/knowledge-revisions', () => ({ entries: openRevs().map((r) => { const d = docOf(r.name), c = catOf(d.cat); const { add: _add, ...row } = r; return { ...row, title: titleOf(d), category_id: c.id, category_key: c.key, category_name: c.name, type: d.type, status: 'pending' }; }) })],
    ['GET', /^\/api\/ui\/knowledge-revisions\/(\d+)$/, (_req, m) => {
      const r = revisions.find((x) => x.id === Number(m[1])); if (!r) return missing('수정 제안을');
      const d = docOf(r.name);
      return { revision: { id: r.id, name: r.name, mode: r.mode, edits: r.edits, base_body_md: bodyOf(d), new_body_md: bodyOf(d) + r.add, created_at: r.created_at }, current: { name: d.name, title: titleOf(d), body_md: bodyOf(d), version: d.version } };
    }],
    ['POST', /^\/api\/ui\/knowledge-revisions\/(\d+)\/review$/, (req, m) => {
      const r = revisions.find((x) => x.id === Number(m[1]));
      if (r && req.body?.decision === 'approve') { const d = docOf(r.name); mem.bodies.set(d.name, bodyOf(d) + r.add); }
      if (r) mem.revDone.add(r.id);
      return ok();
    }],
    ['GET', '/api/ui/org/ingest-observability', () => ({ days: 30, mirror_auto: 0, pending_created: 14, approved: 9, rejected: 2, pending_now: waiting().length, agent_auto: 0, rev_pending: openRevs().length, rev_approved: 4, rev_rejected: 1 })],
    ['GET', '/api/ui/org/ingest-policy', () => ({ policies: [{ id: 'agent-knowledge', enabled: true, match_category: null, match_system: null, match_channel: null, match_provenance: 'authored', match_sensitive: null, match_actor_kind: 'ai',
      match_agent: null, match_type: null, action: 'confirm', action_update: 'confirm', is_exception: false, preset: 'agent-knowledge', priority: 0, note: 'AI가 쓰거나 고친 지식은 사람이 확인한 뒤에 씁니다.', updated_at: at(20 * D) }], canEdit: true })],

    // ── 문서 하나 ── web/wiki-doc.ts buildWikiDoc, web/wiki-data.ts, web/wiki-history.ts
    ['GET', '/api/ui/knowledge-view-config', () => ({ hidden_props: [] })],
    ['POST', '/api/ui/knowledge-view-config', ok],
    ['GET', '/api/ui/knowledge-tree', () => ({ entries: [] })],
    ['GET', '/api/ui/knowledge/similar', (req) => {
      const d = docOf(req.query.get('name') || ''); if (!d) return { entries: [], similar: [] };
      const near = docs.filter((x) => x.cat === d.cat && x.name !== d.name).slice(0, 3);
      return { entries: near.map((x, i) => ({ name: x.name, title: titleOf(x), similarity: 0.71 - i * 0.06 })), similar: [] };
    }],
    ['GET', '/api/ui/knowledge/classifications', () => ({ entries: [], total: 0 })],
    ['GET', /^\/api\/ui\/knowledge\/([^/]+)$/, (_req, m) => { if (NOT_DOC.has(m[1])) return undefined; const d = docOf(dec(m[1])); return d && !mem.rejected.has(d.name) ? knowledgeDetail(d) : missing('문서를'); }],
    ['GET', /^\/api\/ui\/knowledge\/([^/]+)\/history$/, (_req, m) => { const d = docOf(dec(m[1])); const rows = d ? historyRows(d) : []; return { entries: rows, total: rows.length, has_more: false }; }],
    ['GET', /^\/api\/ui\/knowledge\/([^/]+)\/history\/(\d+)$/, (_req, m) => { const d = docOf(dec(m[1])); return d ? historyDetail(d, m[2]) : missing('기록을'); }],
    ['GET', /^\/api\/ui\/knowledge\/([^/]+)\/comments$/, () => ({ feed: [] })],
    ['POST', /^\/api\/ui\/knowledge\/([^/]+)\/comments$/, () => ({ feed: [] })],
    ['GET', /^\/api\/ui\/knowledge\/([^/]+)\/projects$/, (_req, m) => {
      const use = { 'autumn-menu-pricing': [101, 'required'], 'weekly-meeting-1006': [101, 'required'], 'discount-cap-20': [102, 'required'], 'brand-voice': [103, 'required'], 'store-open-checklist': [104, 'produced'] }[dec(m[1])];
      const p = use && world.projects.find((x) => x.id === use[0]);
      return { projects: p ? [{ project_id: p.id, project_name: p.name, relation: use[1] }] : [] };
    }],
    //  고치기: 본문과 제목은 받아 두었다가 다시 열 때 돌려준다. 핀, 승인, 반려도 같은 식이다.
    ['POST', '/api/ui/knowledge', (req) => {
      const d = docOf(req.body?.name || '');
      if (d && typeof req.body.body_md === 'string') mem.bodies.set(d.name, req.body.body_md);
      if (d && typeof req.body.title === 'string') mem.titles.set(d.name, req.body.title);
      return { ok: true, knowledge: d ? knowledgeRow(d, true) : null };
    }],
    ['POST', /^\/api\/ui\/knowledge\/([^/]+)\/wiki$/, (req, m) => { mem.pinned.set(dec(m[1]), !!req.body?.is_wiki); return ok(); }],
    ['POST', /^\/api\/ui\/knowledge\/([^/]+)\/lifecycle$/, (req, m) => { if (req.body?.lifecycle === 'active') mem.approved.add(dec(m[1])); return ok(); }],
    ['POST', /^\/api\/ui\/knowledge\/([^/]+)\/delete$/, (_req, m) => { mem.rejected.add(dec(m[1])); return ok(); }],
    ['POST', /^\/api\/ui\/knowledge\/([^/]+)\/(searchable|props-ui|link|move|revert)$/, ok],

    // ── 자료 ── apps/builtin/sources/ui/app.ts(목록 loadList, 원문 paintRead), side.ts(나무)
    ['GET', '/api/ui/sources/tree', () => sourceTree()],
    ['GET', '/api/ui/sources', (req) => sourceList(req.query)],
    ['GET', /^\/api\/ui\/sources\/(\d+)$/, (_req, m) => { const s = baseSource(m[1]); return s ? sourceDetail(s) : missing('자료를'); }],
    ['GET', /^\/api\/ui\/sources\/(\d+)\/original$/, (_req, m) => {
      const s = baseSource(m[1]); const text = s && FILES[s.title];
      if (text == null) return missing('파일을');
      const type = { csv: 'text/csv', html: 'text/html', md: 'text/markdown' }[extOf(s.title)] || 'text/plain';
      return { __status: 200, __body: text, __type: type + '; charset=utf-8' };
    }],
    ['POST', /^\/api\/ui\/sources\/(\d+)\/(knowledge|delete)$/, ok],
    ['GET', '/api/ui/org/source-channels', () => ({ channels: TREE.filter((n) => n.group === 'collected' || n.group === 'uploaded').map((n) => ({ channel: n.container, kind: KIND_OF_SYSTEM[n.system] || 'other', total: n.n, undistilled: 0 })) })],

    // ── 수집 · 증류 ── web/context.ts(탭), web/context-map.ts(흐름 지도), web/context-runs.ts(자동 실행), web/context-collectors.ts, apps/builtin/distill/ui/distillers.ts
    ['GET', '/api/ui/org/pipeline', () => pipeline()],
    //  runs 는 수집기마다 한 줄이다(화면이 그 수를 「수집기 N개가 수집을 시작했습니다」 로 읽는다. web/context-map.ts runNowButtons).
    ['POST', '/api/ui/org/pipeline/run-now', () => ({ runs: collectors.filter((c) => c.enabled).map((c) => ({ collector_id: c.id, run_id: 5100 + c.id })) })],
    ['GET', '/api/ui/org/collectors', () => ({ collectors: collectors.map(collectorRow), presets: PRESETS.map(([key, label]) => ({ key, label, driver: 'builtin', basePreset: null, description: null, fields: [], driverConfig: {}, guide: { steps: [] }, parserScript: null, builtin: true, enabled: true })), canEdit: true, private_network: false })],
    ['POST', '/api/ui/org/collectors', (req) => { const c = collectors.find((x) => x.id === Number(req.body?.id)); if (c && typeof req.body.enabled === 'boolean') c.enabled = req.body.enabled; return ok(); }],
    ['POST', /^\/api\/ui\/org\/collectors\/(\d+)\/sync$/, (_req, m) => ({ ok: true, run_id: 5100 + Number(m[1]), already_running: false })],
    ['GET', '/api/ui/org/distillers', () => distillersView()],
    ['POST', '/api/ui/org/distillers', (req) => { const d = distillers.find((x) => String(x.id) === String(req.body?.id)); if (d && typeof req.body.enabled === 'boolean') d.enabled = req.body.enabled; return { ok: true, distiller: d ? distillerRow(d) : null }; }],
    ['GET', '/api/ui/org/distillers/by', () => ({ workspace: null, others: 'account', use: { state: 'open', reason: null, until: null, message: null, used: 0, limit: null, priced: false }, duties: distillers.map((d) => ({ id: d.id, key: d.key, chosen: null, by: 'account' })) })],
    ['GET', '/api/ui/org/classifiers', () => ({ classifiers: [], coverage: { total_unclassified: 0, uncovered: 0, classifiers: [] } })],
    ['GET', '/api/ui/org/managers', () => ({ managers: [], canEdit: true })],
    ['GET', '/api/ui/org/manager-findings', () => ({ findings: [], total: 0 })],
    ['GET', '/api/ui/org/auto-runs', (req) => ({ since: req.query.get('since'), until: req.query.get('until'), now: world.now, runs: runsBetween(req.query.get('since'), req.query.get('until')) })],
    ['GET', '/api/ui/org/auto-runs/daily', (req) => runsDaily(req.query)],
    ['GET', /^\/api\/ui\/org\/auto-runs\/(c|d)\/(\d+)$/, (_req, m) => runDetail(m[1], m[2])],
    ['GET', '/api/ui/cron', (req) => (req.query.get('view') === 'all' ? cronJobs() : undefined)],
    //  아래 둘은 수집 · 증류의 예약(collector-N, distill-sources-headless, classify-knowledge-headless)만 받는다. 자동화 화면의 예약은 30-connect.mjs 의 몫이다.
    ['GET', /^\/api\/ui\/cron\/([^/]+)\/run-plan$/, (_req, m) => (!MY_JOB.test(m[1]) ? undefined : { plan: { lanes: distillers.filter((d) => d.enabled).map((d) => ({ distiller: d.key, sources: d.backlog, backlog: d.backlog })), unassigned: null } })],
    ['POST', /^\/api\/ui\/cron\/([^/]+)\/run$/, (_req, m) => (MY_JOB.test(m[1]) ? { status: 'ok', summary: {} } : undefined)],
    //  /api/ui/me/headless(실행 계정)는 30-connect.mjs 가 답한다. 이 화면은 그 가운데 runner.member 와 runner.name 만 읽는다(web/context-stage-job.ts runnerNote).
    // ── AI 주입기 설정 ── web/context-deliver.ts renderDeliver
    ['GET', '/api/ui/org/sections', () => sectionsView()],
    ['GET', '/api/ui/org', () => orgView()],
    ['GET', '/api/ui/org/hooks/preview', () => hooksPreview()],
    ['GET', '/api/ui/org/embeddings', () => ({ config: { provider: 'http' }, backlog: { pending: 0 } })],
    ['GET', '/api/ui/vis/axes', () => ({ axes: [] })],
    ['GET', '/api/ui/source-vis-policy', () => ({ rules: [] })],
    ['GET', '/api/ui/source-vis-policy/targets', () => ({ targets: [] })],
  ];
}
