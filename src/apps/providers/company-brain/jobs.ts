import { type JobSpec, HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM, JOB_AGENT_PARAM, INJECT_REPLACED, lazy } from "../job.js";

export const jobs: JobSpec[] = [
  { key: "refresh_all", order:10, label: "전 repo is 신선화", serverOnly:true, system:{ids:["refresh-all-domainmap"]}, seeds:[
    { id:"refresh-all-domainmap", on:"boot", label:"도메인맵 is 신선화 (전 repo)", interval_sec:600, enabled:true, note:"last_refreshed_sha→origin/HEAD 증분 diff 를 결정적 refresh 엔진에 먹인다(LLM 없음). 멱등." },
  ], params: [], run: lazy(() => import("../../../scheduler/actions/repo-refresh.js").then(m=>m.runRefreshAll)) },
  { key: "refresh_repo", order:20, serverOnly:true, label: "한 repo is 신선화", params: [{ name: "repo", label: "repo", kind: "repo", hint: "context-ontology" }], run: lazy(() => import("../../../scheduler/actions/repo-refresh.js").then(m=>m.runRefreshRepo)) },
  // 두 행은 가져오기 화면이 켜고 끈다. sync-notion-full 은 증분이 못 보는 것(보관 · 멘션 제목 · 댓글만 바뀐 것)을 하루에 한 번 모두 맞춘다(#586). 켜진 노션 커넥터가 있는 기존 설치에만 만든다.
  { key: "connector_sync", order:40, requires:["connect"], stage:"collect", label: "커넥터 sync (외부→우리)", seeds:[
    { id:"sync-clickup", on:"boot", label:"ClickUp 가져오기", params:{system:"clickup"}, interval_sec:240, enabled:false,
      note:"run-sync clickup — 컨테이너 Task 당겨 external_base 3-way 머지(theirs==base→ours, ours==base→theirs, 충돌→ours). 검증 후 enabled=true." },
    { id:"sync-notion-full", on:"clock", label:"노션 하루 한 번 전체 확인", params:{system:"notion",full:true}, interval_sec:86400, enabled:true, note:null,
      when:async()=>{ const {itemsPool,q}=await import("../../../db/client.js"); return (await q(itemsPool,`SELECT 1 FROM org_connector WHERE system='notion' AND enabled=true`)).length>0; } },
  ], retext:[
    { id:"sync-clickup", column:"label", was:["ClickUp 인바운드 싱크 (ClickUp→우리, 3-way 머지)"], now:"ClickUp 가져오기" },
    { id:"sync-notion-full", column:"label", was:["Notion 일일 전체 스윕(아카이브·완결성)"], now:"노션 하루 한 번 전체 확인" },
  ], params: [{ name: "system", label: "커넥터 system", kind: "system", hint: "비우면 active 전체" }], run: lazy(() => import("../../../scheduler/actions/connector.js").then(m=>m.runConnectorSync)) },
  // #976 위키 아웃바운드 — 등록 노션 feed_target(카테고리 N:M 매핑)로 정본 지식을 피드 카드로 투영. connector_push(프로젝트)의 위키판. 옵트인(매핑 없으면 무동작).
  { key: "wiki_push", order:60, requires:["connect"], label: "위키 push (산출 지식 → 노션 피드)", seeds:[
    { id:"push-wiki-notion", on:"boot", label:"노션 내보내기", interval_sec:600, enabled:false,
      note:"등록 노션 feed_target(category_feed N:M 매핑)으로 정본·authored 지식을 피드 카드로 투영. 옵트인: 매핑 없으면 무동작. 멱등(content_hash skip). 피드 DB 부트스트랩+exclude_pages 등록·라이브 E2E 검증 후 enabled=true." },
  ], retext:[{ id:"push-wiki-notion", column:"label", was:["위키 아웃바운드 푸시 (산출 지식→노션 피드, #976)"], now:"노션 내보내기" }], params: [], run: lazy(() => import("../../../scheduler/actions/connector.js").then(m=>m.runWikiPush)) },
  { key: "eval_domain_debt", order:70, serverOnly:true, label: "도메인 부채 평가", params: [], run: lazy(() => import("../../../scheduler/actions/maintenance.js").then(m=>m.runEvalDomainDebt)) },
  // #1419 T5 관리기 — 쌓인 지식을 계속 옳게 유지(분류 어긋남·아웃데이티드·모순·지식↔코드).
  //  결정적 종류(어긋남·아웃데이티드)는 이 틱 안에서 끝나고(LLM 비용 0), 판단이 필요한 종류만 배치로 나간다.
  { key: "run_managers", order:90, stage:"manage", teamRunner:true, system:{ids:["run-managers"]}, label: "관리기 실행 (지식 유지보수 — 어긋남·아웃데이티드·모순·코드괴리)", params: [
    { name: "manager", label: "관리기 (선택)", kind: "manager", hint: "컴퍼니 브레인의 수집 · 증류에 있는 점검 설정에서 등록한 관리기. 비우면 **켜진 관리기 전부**를 순서대로 실행." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "모순·코드괴리 판정에만 필요(그 멤버의 AI 계정으로 실행·과금). 어긋남·아웃데이티드만 쓰면 비워도 된다." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: lazy(() => import("../../builtin-servers.js").then(m=>m.appJob("run_managers"))) },
  // #907 본문 [[위키링크]] → 지식 엣지 수렴. 저장 시 그 문서는 이미 수렴하니 이 잡의 값어치는 **시간이 푸는 것들**이다:
  //  붕 뜬 링크의 대상이 나중에 생기거나(그때 저장을 다시 하지 않는다), 대상이 지워졌다 되살아나거나, 저장 중
  //  best-effort 로 흘린 실패를 되잡는다. 전수 재계산(수렴형)이라 몇 번을 돌려도 같은 결과다.
  { key: "wikilink_sweep", order:100, serverOnly:true, system:{ids:["wikilink-sweep"]}, label: "지식 본문 [[위키링크]] → 엣지 수렴", params: [], run: lazy(() => import("../../../scheduler/actions/maintenance.js").then(m=>m.runWikilinkSweep)) },
  { key: "map_unmapped", order:120, label: "미매핑 코드 LLM 분류 (세션 주입)", replaced:{by:"map_unmapped_headless",why:INJECT_REPLACED+" [분류 안 된 코드 정리]로 만들고 맡을 에이전트를 고르세요."}, system:{ids:["map-unmapped-domains"]}, seeds:[
    { id:"map-unmapped-domains", on:"boot", label:"미매핑 코드유닛 LLM 분류 (상시 세션 주입)", interval_sec:1800, enabled:false,
      note:"상시 LLM 세션(라이블리 시드, 팀플랜 과금)에 분류 태스크를 tmux send-keys 로 주입 → 세션이 도메인 should+DDD 로 분류(propose+근거→audit). 활성화 전 params.session 에 타깃 세션 id 설정 필요 → 기본 enabled=false." },
  ], params: [{ name: "session", label: "타깃 상시 세션", kind: "session", hint: "‘상시 세션’ 탭에서 등록한 관리 세션. 죽어도 재생성·현재 세션으로 자동 해소." }], run: lazy(() => import("../../../scheduler/actions/map-bootstrap.js").then(m=>m.runMapInject)) },
  // #1061 map_unmapped 의 헤드리스판 — 상시세션 대신 매 배치 새 claude -p(fresh 컨텍스트)로 분류(관성 없음). agent_headless 파이프라인 재사용. 인박스 있을 때만 접수.
  { key: "map_unmapped_headless", order:130, teamRunner:true, agent:true, label: "미매핑 코드 LLM 분류 (헤드리스 — 매 배치 새 세션)", params: [
    { name: "repo", label: "repo", kind: "repo", hint: "분류 대상 레포(비우면 context-ontology). 지정 레포의 base clone→worktree 를 작업 cwd 로 자동 준비 → 코드를 Read/Grep 할 수 있다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 잡 생성자(created_by)." },
    JOB_AGENT_PARAM,
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 기본 분류 프롬프트. 인박스 비면 접수 안 함." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: async (p,job) => (await import("../../../scheduler/actions/map-bootstrap.js")).runMapHeadless(p, job.id, job.created_by ?? null, !!job.run_once) },
  // #982 미분류 지식 분류 — map_unmapped 의 지식판. 카테고리 0건 지식(노션 미러 등)을 상시세션에 주입해 분류. 인박스 있을 때만 주입.
  //  #4194 — 사람에겐 «분류기» 가 아니라 증류기의 **카테고리 붙이기 레인**이다(증류 = 지식을 완성시킨다). 액션 키·잡 id 는
  //   그대로 둔다 — 컨트롤플레인이 새 테넌트마다 이 키로 잡을 심고(lvly-cloud provisioner), 옛 이미지로 롤백해도 행이 유효해야 한다.
  { key: "classify_knowledge", order:140, stage:"classify", label: "증류 — 카테고리 붙이기 (세션 주입)", replaced:{by:"classify_knowledge_headless",why:INJECT_REPLACED+" [지식에 카테고리 붙이기]로 만드세요."}, system:{ids:["classify-unmapped-knowledge"]}, seeds:[
    { id:"classify-unmapped-knowledge", on:"boot", label:"카테고리 붙이기 (상시 세션 주입, #982)", interval_sec:3600, enabled:false,
      note:"카테고리 붙이기(옛 분류) — 카테고리 0건 지식(노션 미러 등 인입분)을 상시 세션에 주입해 카테고리 전체에서 골라 붙인다(propose+근거→proposed). 미분류=recall INNER JOIN 에서 소환 불가라 편입의 핵심. 활성화 전 params.session 설정 필요 → 기본 enabled=false." },
  ], retext:[{ id:"classify-unmapped-knowledge", column:"label", was:["미분류 지식 LLM 분류 (상시 세션 주입, #982)"], now:"카테고리 붙이기 (상시 세션 주입, #982)" }], params: [{ name: "session", label: "타깃 상시 세션", kind: "session", hint: "‘상시 세션’ 탭에서 등록한 관리 세션(map_unmapped 와 공용 가능)." }], run: lazy(() => import("../../builtin-servers.js").then(m=>m.appJob("classify_knowledge"))) },
  // #1061 classify_knowledge 의 헤드리스판 — 상시세션 관성(옛 should 로 판단 — classify-knowledge-stale-session-inertia)을 매 배치 fresh 컨텍스트로 근본 회피. 인박스 있을 때만 접수.
  { key: "classify_knowledge_headless", order:150, stage:"classify", teamRunner:true, label: "증류 — 카테고리 붙이기 (헤드리스 — 매 배치 새 세션)", system:{ids:["classify-knowledge-headless"],open:true}, seeds:[
    { id:"classify-knowledge-headless", on:"workspace", order:2, label:"카테고리 붙이기", interval_sec:3600, enabled:true,
      note:"켜진 카테고리 붙이기 업무별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 켜진 것이 없으면 전 지식 공통 기본 기준. 새 워크스페이스는 켠 채로 시작(#4052)." },
  ], retext:[
    { id:"classify-knowledge-headless", column:"label", was:["미분류 지식 분류 (헤드리스)", "카테고리 붙이기 (미분류 지식→카테고리, 헤드리스)"], now:"카테고리 붙이기" },
    { id:"classify-knowledge-headless", column:"note", was:["켜진 분류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 분류기가 없으면 전역 기본 분류.",
      "켜진 분류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 분류기가 없으면 전역 기본 분류. 새 워크스페이스는 켠 채로 시작(#4052)."], now:"켜진 카테고리 붙이기 증류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 켜진 것이 없으면 전 지식 공통 기본 기준." },
  ], params: [
    { name: "classifier", label: "카테고리 붙이기 업무 (선택)", kind: "classifier", hint: "[컴퍼니 브레인 ▸ 증류 업무 설정 ▸ 카테고리 붙이기]에서 만든 업무. 비우면 **켜진 것 전부**를 각각 접수(병렬). 켜진 것이 하나도 없으면 미분류 지식 전부를 기본 기준 하나로 본다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 잡 생성자(created_by)." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 기본 분류 프롬프트(관성 대응 — 매 배치 should 재조회·근거 인용 강제 포함). 인박스 비면 접수 안 함." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: lazy(() => import("../../builtin-servers.js").then(m=>m.appJob("classify_knowledge_headless"))) },
  // 최초 is 부트스트랩 — 결정론 사실(dm scan)을 파일로 뽑고 runbook-bootstrap-domains 를 세션에 주입(map_unmapped 동형). 유닛 0 인 신규 레포 콜드스타트용.
  { key: "bootstrap_is", order:160, replaced:{by:"agent_headless",why:INJECT_REPLACED+" [새 세션에서 AI 작업 실행]에서 저장소와 맡을 에이전트를 고르고, 지식 runbook-bootstrap-domains의 순서대로 코드 분류를 만들라고 지시하세요."}, label: "레포 is 최초 부트스트랩 (세션 주입)", params: [
    { name: "repo", label: "repo", kind: "repo", hint: "부트스트랩할 레포 — 클론이 있어야 함(먼저 refresh_repo/refresh_all 로 clone)." },
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "부트스트랩 수행 관리 세션 — runbook-bootstrap-domains 따라 사실 grep→유닛/매핑 판단→domainmap_ingest 로 기록." },
  ], run: lazy(() => import("../../../scheduler/actions/map-bootstrap.js").then(m=>m.runBootstrapInject)) },
  // 자료 distill(#541) — 미증류 source(slack/gmail 등 raw)를 상시세션 LLM 이 지식으로 자동증류. 미증류 자료 있을 때만 주입.
  //  #1289 증류기 연동: distiller 를 고르면 그 증류기의 스코프·기준·형식으로, 비우면 잔량 있는 최우선 증류기 하나를
  //  자동 선택(세션은 한 번에 한 작업이라 N개 동시 주입은 쌓이기만 한다). 증류기가 0개면 구 전역 동작으로 폴백.
  { key: "distill_sources", order:170, stage:"distill", replaced:{by:"distill_sources_headless",why:INJECT_REPLACED+" [자료에서 지식 만들기]로 만드세요."}, label: "증류 — 자료 → 지식 (세션 주입)", params: [
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "distill 을 수행할 관리 세션 — 자료(source)를 읽어 지식으로 증류(knowledge_save+source_link)." },
    { name: "distiller", label: "증류 업무 (선택)", kind: "distiller", hint: "[컴퍼니 브레인 ▸ 증류 업무 설정]에서 만든 증류 업무(자료 → 지식). 비우면 잔량이 있는 최우선 증류 업무를 매 틱 하나씩 자동 선택." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 증류 업무 설정(기준·형식)으로 조립된 프롬프트. 직접 쓰면 기준·형식 문구만 이걸로 갈리고, 대상 자료 지정(이 증류 업무 몫의 id 목록)은 서버가 앞에 유지한다 — 커스텀 프롬프트가 스코프 해제가 되지 않게." },
  ], run: lazy(() => import("../../builtin-servers.js").then(m=>m.appJob("distill_sources"))) },
  // #1289 distill_sources 의 헤드리스판 — 매 배치 새 claude -p(fresh 컨텍스트). 증류기별로 **각각** 접수해 병렬로 돈다
  //  (세션판과 달리 한 세션에 쌓이지 않는다). 프로젝트 #1289 의 기본 운전 모드.
  { key: "distill_sources_headless", order:180, stage:"distill", teamRunner:true, label: "증류 — 자료 → 지식 (헤드리스 — 증류 업무별 매 배치 새 세션)", system:{ids:["distill-sources-headless","distill-lanes","distill-local-files"],open:true}, seeds:[
    { id:"distill-sources-headless", on:"workspace", order:1, label:"자료 증류", interval_sec:1800, enabled:true,
      note:"켜진 증류 업무별로 미증류 자료 배치를 헤드리스 AI 세션에 접수. 증류 업무가 없으면 전 자료 공통 기본 증류. 새 워크스페이스는 켠 채로 시작(#4052)." },
  ], retext:[{ id:"distill-sources-headless", column:"label", was:["자료 증류 (수집된 원본→지식, 헤드리스)"], now:"자료 증류" }], params: [
    { name: "distiller", label: "증류 업무 (선택)", kind: "distiller", hint: "비우면 **켜진 증류 업무 전부**를 각각 접수(병렬). 하나만 고르면 그것만." },
    { name: "node", label: "실행 노드 (선택)", kind: "text", hint: "비우면 스케줄러가 램 여유가 큰 노드를 고른다(중앙 후순위). 'central' = 게이트웨이 박스에서, 또는 특정 노드 id. 그 노드가 꺼져 있으면 배치가 큐에 대기한다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 증류 업무 설정값 → 잡 생성자(created_by)." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 증류 업무 설정으로 조립. 직접 쓰면 기준·형식만 갈린다 — 대상 자료 지정(스코프)은 서버가 앞에 붙여 유지한다." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: lazy(() => import("../../builtin-servers.js").then(m=>m.appJob("distill_sources_headless"))) },
];
