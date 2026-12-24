// 에이전트 신원(#5827 1단계)의 순수 규칙 — 요청 관계 · 손발 허용 목록 · 판정 카드의 요청 관계 문구 · 이어진 구성원에게 줄 수 없는 저장.
//  DB 쪽(구성원 만들기 · 토큰 · 실행 · 노출 경고)은 agent-identity.pg-test.mjs.
//  이게 틀리면: 관계 밖 사람 · 앱이 에이전트를 부리거나, «모두» 와 사람 목록이 섞여 넓어지거나, 에이전트가 다른 사람의 화면 · 계정 · 실행을 다루거나, 바깥 사람이 보는 자리에서
//   구성원의 도구를 쓰거나, 판정 카드가 요청 관계를 칸 이름 · JSON 으로 보이거나, 에이전트 구성원이 관리자가 된다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   Q1 요청 관계 받기 — 겹치면 한 번 · all 이 있으면 사람 · 팀은 뺀다(앱은 남긴다) · 앞뒤 빈칸 뗌 · id 가 수여도 글로
//   Q2 요청 관계 받기 — 배열이 아님 · 객체가 아님 · 모르는 kind · 빈 id → 전부 모아 돌려준다
//   Q3 요청 관계 받기 — 경계: 50개는 받고 51개는 거절
//   Q4 정하기 전(null) — 모두 + 그 에이전트를 돌리던 앱(기본 앱이면 넣지 않는다) · 배열이면 그 배열
//   Q5 사람 판정 — 책임자는 늘 · 모두 · 그 사람 · 그 사람의 팀 · 관계 밖 · 사람 없음(null)
//   Q6 앱 판정 — 목록의 앱만 · 사람 칸(all)은 앱을 열지 않는다 · 앱 없음
//   A1 손발 허용 — 라이블리 안 읽기 · 일 묶음(지식 · 자료 · 프로젝트 · 태스크 · 활동 · 데이터 조회 · 코드 읽기 · 팀)
//   A2 에이전트가 갖지 않는 것(#6818) — 사람의 화면 · 작업 세션 · 알림 · 비밀 값 · 실행 띄우기 · 워크스페이스를 드나들기. 그 밖은 구성원과 같이 갖는다
//   A2b · A3 다른 조직 사람이 보는 자리 — 넓히기 전의 목록 그대로: 설정은 읽기만 · 지우기 · 공개범위 · 구성원 · 저장소 · 카테고리 · 공유 폴더 고치기는 없다
//   C1 판정 한 줄 — 요청 관계 «전 → 뒤»(모두 · 사람 · 팀 이름) · 부를 수 있는 앱 +/− · 만들기에 요청 관계 · 같으면 적지 않음 · 정하기 전(null) → 무엇
//   M1 이어진 구성원 — 종류 바꾸기 · 관리자 · 소유자 역할 · admin · runtime scope 는 거절 · 구성원 역할 · 안전 scope 는 받는다
//   M2 구성원 id 후보 — 기본 agent-<key> · -2 … -9(아홉) · 워크스페이스 꼬리표를 주면(registry 보조 워크스페이스) agent-<key>-<꼬리표> … 로 갈린다(겹치지 않는다)
import assert from "node:assert/strict";
import { normalizeRequesters, effectiveRequesters, personMayRequest, appMayCall, agentChangeEffect, REQUESTERS_MAX } from "./agent-spec.js";
import { agentToolAllowed, narrowToolAllowed, whyLeftOut } from "./agent-tools.js";
import { agentMemberRefusal } from "../../org/store/members.js";
import { memberIdCandidates } from "./agent-member.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};

t("Q1 요청 관계 받기 — 겹침 한 번 · all 이 있으면 사람 · 팀은 빼고 앱은 남긴다 · 빈칸 뗌 · 수 id 는 글로", () => {
  assert.deepEqual(normalizeRequesters([{ kind: "member", id: " u1 " }, { kind: "member", id: "u1" }, { kind: "team", id: 7 }]).requesters,
    [{ kind: "member", id: "u1" }, { kind: "team", id: "7" }]);
  assert.deepEqual(normalizeRequesters([{ kind: "member", id: "u1" }, { kind: "all" }, { kind: "app", id: "chat-app" }, { kind: "team", id: "3" }]),
    { requesters: [{ kind: "all" }, { kind: "app", id: "chat-app" }], errors: [] });
  assert.deepEqual(normalizeRequesters([]).requesters, []);
});

t("Q2 요청 관계 받기 — 틀린 것은 전부 모아 돌려준다", () => {
  assert.equal(normalizeRequesters("all").errors.length, 1);
  const r = normalizeRequesters(["u1", { kind: "boss", id: "u2" }, { kind: "member" }, { kind: "team", id: " " }, { kind: "app", id: "a" }]);
  assert.equal(r.errors.length, 4);
  assert.deepEqual(r.requesters, [{ kind: "app", id: "a" }]);
});

t("Q3 요청 관계 받기 — 경계 50 받고 51 거절", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "member", id: `u${i}` }));
  assert.equal(REQUESTERS_MAX, 50);
  assert.equal(normalizeRequesters(many(50)).errors.length, 0);
  assert.equal(normalizeRequesters(many(51)).errors.length, 1);
});

t("Q4 정하기 전(null) — 모두 + 돌리던 앱(기본 앱이면 안 넣음) · 배열이면 그대로", () => {
  assert.deepEqual(effectiveRequesters(null, "agents", "agent-record"), [{ kind: "all" }, { kind: "app", id: "agents" }]);
  assert.deepEqual(effectiveRequesters(null, "agent-record", "agent-record"), [{ kind: "all" }]);
  assert.deepEqual(effectiveRequesters(undefined, null, "agent-record"), [{ kind: "all" }]);
  assert.deepEqual(effectiveRequesters([{ kind: "member", id: "u1" }], "agents", "agent-record"), [{ kind: "member", id: "u1" }]);
  assert.deepEqual(effectiveRequesters([], "agents", "agent-record"), []);
});

t("Q5 사람 판정 — 책임자 늘 · 모두 · 그 사람 · 그 팀 · 관계 밖 · 사람 없음", () => {
  const reqs = [{ kind: "member" as const, id: "u1" }, { kind: "team" as const, id: "7" }];
  assert.equal(personMayRequest([], "boss", [], "boss"), true);
  assert.equal(personMayRequest([{ kind: "all" }], "anyone", [], "boss"), true);
  assert.equal(personMayRequest(reqs, "u1", [], "boss"), true);
  assert.equal(personMayRequest(reqs, "u2", ["7"], "boss"), true);
  assert.equal(personMayRequest(reqs, "u2", ["8"], "boss"), false);
  assert.equal(personMayRequest([{ kind: "app", id: "chat-app" }], "u2", [], "boss"), false);
  assert.equal(personMayRequest([{ kind: "all" }], null, [], "boss"), false);
});

t("Q6 앱 판정 — 목록의 앱만 · all 은 앱을 열지 않는다 · 앱 없음", () => {
  assert.equal(appMayCall([{ kind: "app", id: "chat-app" }], "chat-app"), true);
  assert.equal(appMayCall([{ kind: "app", id: "chat-app" }], "other"), false);
  assert.equal(appMayCall([{ kind: "all" }], "chat-app"), false);
  assert.equal(appMayCall([{ kind: "app", id: "chat-app" }], null), false);
});

t("A1 손발 허용 — 라이블리 안에서 읽고 일하는 묶음 · 구성원이 하는 설정과 앱의 일", () => {
  for (const n of ["knowledge_search", "knowledge_save", "source_get", "project_get_v6", "task_comment_v6", "task_set_status_v6", "board_fields_v6", "activity_log",
    "db_query", "db_schema", "repo_grep", "repo_file", "team_list", "whoami", "nas_find", "file_url", "category_list"]) { assert.equal(agentToolAllowed(n), true, n); assert.equal(narrowToolAllowed(n, true), n !== "file_url", `좁은 자리 ${n}`); }
  for (const n of ["cron_set", "cron_run_now", "app_save", "store_query", "store_insert", "link_preview", "org_apps", "org_collector_upsert", "category_create", "repo_create", "me_credentials", "session_resources", "session_move"]) assert.equal(agentToolAllowed(n), true, n);
});

t("★ A2 에이전트가 갖지 않는 것 — 사람의 화면 · 세션 · 알림 · 비밀 값 · 실행 띄우기 · 워크스페이스 드나들기. 까닭이 함께 있다", () => {
  for (const n of ["me_app_grant", "me_credential_set", "me_oauth_connect", "me_notifications", "notify_prefs_set", "workspace_link_set", "workspace_promote", "workspace_promotion_resolve", "workspace_invite",
    "agent_job_run", "app_ai_run", "delegate_run", "broker_run", "session_task", "session_app_attach", "session_ask_secret", "app_notify", "browser_navigate", "browser_read", "vault_list", "run_start", "run_say", "preview_env_ensure"]) {
    assert.equal(agentToolAllowed(n), false, n); assert.ok((whyLeftOut(n) ?? "").length > 10, `${n} 을 왜 못 쓰는지 말하지 못한다`);
  }
  assert.equal(whyLeftOut("knowledge_save"), null);
});

t("★ A2b 다른 조직 사람이 보는 자리 — 워크스페이스가 어떻게 돌아가는지는 읽기만 · 읽는 도구라고 확인된 때만 연다", () => {
  for (const n of ["org_members", "org_collectors", "org_pipeline_overview", "org_apps", "cron_list", "collect_units", "feed_target_list", "shared_folder_acl_get", "deleted_list"]) {
    assert.equal(narrowToolAllowed(n, true), true, n); assert.equal(narrowToolAllowed(n), false, `★ 읽는지 모르는데 열었다: ${n}`);
  }
  for (const n of ["org_app_ui", "org_outlook_admin_consent", "org_collect_scope_options", "collect_claude_run_get", "me_credentials", "session_apps", "run_list", "browser_read", "vault_list", "delegate_list", "agent_job_get", "app_spec", "store_tables", "workspace_people", "notify_feed"])
    assert.equal(narrowToolAllowed(n, true), false, `★ 본인의 것 · 앱의 것 · 실행을 열었다: ${n}`);
  for (const n of ["cron_set", "app_save", "store_sql", "org_collector_upsert", "org_harness_asset_upsert", "link_preview", "me_oauth_connectors"]) assert.equal(narrowToolAllowed(n), false, `★ 바깥 사람이 보는 자리에서 열었다: ${n}`);
});

t("★ A3 다른 조직 사람이 보는 자리 — 지우기 · 공개범위 · 구성원 · 조직의 틀은 없다", () => {
  for (const n of ["knowledge_delete", "source_delete", "task_delete_v6", "project_delete_v6", "project_trash_v6", "project_purge_v6", "content_restore",
    "project_set_access_v6", "project_set_members_v6", "project_list_set_members_v6", "project_list_set_teams_v6", "repo_create", "repo_delete", "repo_rename",
    "category_create", "category_update", "category_edge_set", "nas_manage", "shared_folder_acl_set", "category_edge_remove", "category_group_remove"])
    assert.equal(narrowToolAllowed(n), false, n);
});

t("C1 판정 한 줄 — 요청 관계 · 부를 수 있는 앱", () => {
  const names = { member: (id: string) => ({ u1: "김하나", boss: "책임자" } as Record<string, string>)[id] ?? id, app: (id: string) => `«${id}»`, team: (id: string) => ({ "7": "영업" } as Record<string, string>)[id] ?? id };
  const fx = (patch: Record<string, unknown>, before: Record<string, unknown> | null) => agentChangeEffect({ patch }, before, names);
  assert.equal(fx({ requesters: [{ kind: "member", id: "u1" }, { kind: "team", id: "7" }] }, { requesters: [{ kind: "all" }] }),
    "에이전트를 고친다 — 요청 모두 → 김하나 · 팀 «영업»");
  assert.equal(fx({ requesters: [{ kind: "all" }, { kind: "app", id: "chat-app" }] }, { requesters: [{ kind: "all" }] }), "에이전트를 고친다 — 부를 수 있는 앱 +«chat-app»");
  assert.equal(fx({ requesters: [{ kind: "all" }] }, { requesters: [{ kind: "all" }, { kind: "app", id: "chat-app" }] }), "에이전트를 고친다 — 부를 수 있는 앱 −«chat-app»");
  assert.equal(fx({ requesters: [{ kind: "all" }] }, { requesters: [{ kind: "all" }] }), "에이전트를 고친다(바뀌는 것 없음)");
  assert.equal(fx({ requesters: [] }, { requesters: null }), "에이전트를 고친다 — 요청 모두(정하기 전) → 책임자만");
  assert.equal(fx({ requesters: [{ kind: "member", id: "u1" }] }, null), "에이전트를 고친다 — 요청 김하나");
  assert.equal(agentChangeEffect({ create: { key: "k", name: "새", sponsor_member: "boss", requesters: [{ kind: "all" }] } }, null, names),
    "새 에이전트를 만든다: «새» — 책임자 책임자 · 단계 파악하는 중 · 요청 모두");
  assert.ok(!/\{|\[object/.test(fx({ requesters: [{ kind: "team", id: "9" }] }, { requesters: [{ kind: "all" }] })));
});

t("M1 이어진 구성원 — 종류 · 관리자 · 소유자 · 위험 scope 거절 · 구성원 역할은 받는다", () => {
  assert.match(agentMemberRefusal({ kind: "human", role: "member", scopes: [] }) ?? "", /종류/);
  assert.match(agentMemberRefusal({ kind: "agent", role: "admin", scopes: [] }) ?? "", /관리자/);
  assert.match(agentMemberRefusal({ kind: "agent", role: "owner", scopes: [] }) ?? "", /관리자 · 소유자/);
  assert.match(agentMemberRefusal({ kind: "agent", role: null, scopes: ["items", "runtime"] }) ?? "", /admin · runtime/);
  assert.equal(agentMemberRefusal({ kind: "agent", role: "member", scopes: ["items", "context", "memory", "db", "code"] }), null);
});

t("M2 구성원 id 후보 — 기본 · 워크스페이스 꼬리표", () => {
  const plain = memberIdCandidates("raon");
  assert.equal(plain.length, 9);
  assert.deepEqual([plain[0], plain[1], plain[8]], ["agent-raon", "agent-raon-2", "agent-raon-9"]);
  const ws = memberIdCandidates("raon", "b7c1d2e3");
  assert.deepEqual([ws[0], ws[1]], ["agent-raon-b7c1d2e3", "agent-raon-b7c1d2e3-2"]);
  assert.equal(ws.filter((x) => plain.includes(x)).length, 0, "꼬리표가 있으면 기본 후보와 겹치지 않는다");
});

console.log(`# ${pass} pass`);
