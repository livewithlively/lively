// 읽기전용 세션 모드(#1007) 순수 로직 검증 — DB 없이, 사양(spec.md) 기준.
// 프레임워크 없음: 컴파일된 스크립트로 실행, assert throw = 실패.
import assert from "node:assert/strict";
import { registry, capMutates, isReadOnlyBlocked, READONLY_KEEP, registerMcpCapabilities } from "./index.js";
import { joinAppTools } from "../apps/builtin-tools.js";
import { readOnlyFromHeaders, incognitoFromHeaders, modeFromHeaders } from "../org/auth/agent-identity.js";
import type { Capability } from "./types.js";

await joinAppTools();   // 기본 앱의 도구까지 본다

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// ── 합성(synthetic) capability/마운트 빌더 ────────────────────────────────
const POST_MOUNT = { method: "POST" as const, paths: ["/x"], parse: () => ({}) };
const GET_MOUNT = { method: "GET" as const, paths: ["/y"], parse: () => ({}) };
const synCap = (over: Partial<Capability>): Capability => ({
  name: "syn", title: "t", description: "d", scope: null, input: {},
  expose: { mcp: true, rest: false }, handler: async () => ({}),
  ...over,
} as Capability);

const need = (name: string): Capability => {
  const cap = registry.get(name);
  if (!cap) throw new Error(`registry missing capability: ${name}`);
  return cap;
};

// 사양 §도메인 분류 사실
const WRITES = [
  "knowledge_save", "knowledge_delete", "knowledge_link_category", "knowledge_set_wiki",
  "activity_log", "project_create_v6", "task_create_v6", "task_set_status_v6",
  "category_update", "source_save",
];
const READS = ["knowledge_get", "knowledge_list", "knowledge_grep"];
const POST_BUT_READ = ["recall_route", "knowledge_recall", "knowledge_recall_result", "project_find_by_origin_v6", "repo_discover", "repo_check", "org_guide_preview", "org_distill_duty_preview", "session_project_context_applied", "file_url", "link_preview", "transfer_export_preview", "me_git_credential_lease", "me_session_secret_lease"];
// 읽기 도구와 현재 실행의 자원 관리는 앱 데이터를 쓰지 않는다. 새 POST 주소로 호출해도 같은 분류다.
const PAIRED_READ = ["context_overview", "debt_list", "org_classifier_list", "session_resources", "source_artifact"];
const KEEP = ["broker_run", "delegate_run", "delegate_cancel"];

// ── §신호: readOnlyFromHeaders — opt-in fail-safe ───────────────────────────
t("readOnlyFromHeaders: 명시 참값(1/true/on/yes)만 읽기전용을 켠다", () => {
  for (const v of ["1", "true", "on", "yes"]) {
    assert.equal(readOnlyFromHeaders({ "x-lively-readonly": v }), true, `expected truthy: ${v}`);
  }
});

t("readOnlyFromHeaders: 대소문자 무관 + 앞뒤 공백 허용", () => {
  for (const v of ["TRUE", "True", "ON", "Yes", "  true  ", "\tyes\n", " 1 ", "YES"]) {
    assert.equal(readOnlyFromHeaders({ "x-lively-readonly": v }), true, `expected truthy: ${JSON.stringify(v)}`);
  }
});

t("readOnlyFromHeaders: 거짓 값들은 정상(쓰기 허용)", () => {
  for (const v of ["", "0", "false", "off", "no", "   ", "\t", "maybe", "readonly", "readOnly", "2"]) {
    assert.equal(readOnlyFromHeaders({ "x-lively-readonly": v }), false, `expected falsy: ${JSON.stringify(v)}`);
  }
});

t("readOnlyFromHeaders: 헤더 미존재/undefined/다른 헤더 → false", () => {
  assert.equal(readOnlyFromHeaders({}), false);
  assert.equal(readOnlyFromHeaders(undefined), false);
  assert.equal(readOnlyFromHeaders({ "content-type": "true" }), false);
});

t("readOnlyFromHeaders: 미확장 셸 리터럴 ${LIVELY_READONLY:-} 은 정상(fail-safe)", () => {
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": "${LIVELY_READONLY:-}" }), false);
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": "${LIVELY_READONLY}" }), false);
});

t("readOnlyFromHeaders: 배열(중복 헤더)이면 첫 번째 값으로 판정", () => {
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": ["true", "false"] }), true);
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": ["false", "true"] }), false);
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": ["1"] }), true);
  assert.equal(readOnlyFromHeaders({ "x-lively-readonly": ["", "true"] }), false);
});

// ── §주경로: modeFromHeaders — 단일 헤더 x-lively-mode(#1007+) ──────────────
//  위 readOnly/incognitoFromHeaders(구 x-lively-readonly/incognito 헤더) 케이스는 이제 **하위호환 fallback** 을 탄다.
//  주 신호는 단일 x-lively-mode 헤더 — 유효값(readonly|incognito)만 인정, 나머지는 normal(opt-in fail-safe).
t("modeFromHeaders: x-lively-mode=readonly|incognito 정확 매칭(대소문자·앞뒤공백 무관)", () => {
  assert.equal(modeFromHeaders({ "x-lively-mode": "readonly" }), "readonly");
  assert.equal(modeFromHeaders({ "x-lively-mode": "incognito" }), "incognito");
  assert.equal(modeFromHeaders({ "x-lively-mode": "READONLY" }), "readonly");
  assert.equal(modeFromHeaders({ "x-lively-mode": "  Incognito  " }), "incognito");
});
t("modeFromHeaders: 미설정·빈값·미확장 리터럴·무효값 → normal(opt-in fail-safe)", () => {
  assert.equal(modeFromHeaders(undefined), "normal");
  assert.equal(modeFromHeaders({}), "normal");
  for (const v of ["", "${LIVELY_MODE:-}", "${LIVELY_MODE}", "1", "true", "on", "yes", "garbage", "read-only", "normal"]) {
    assert.equal(modeFromHeaders({ "x-lively-mode": v }), "normal", `'${v}' → normal`);
  }
});
t("modeFromHeaders: readOnly/incognitoFromHeaders 파생이 modeFromHeaders 와 일치", () => {
  assert.equal(readOnlyFromHeaders({ "x-lively-mode": "readonly" }), true);
  assert.equal(incognitoFromHeaders({ "x-lively-mode": "incognito" }), true);
  assert.equal(readOnlyFromHeaders({ "x-lively-mode": "incognito" }), false);
  assert.equal(incognitoFromHeaders({ "x-lively-mode": "readonly" }), false);
});
// ── §하위호환: 구 boolean 헤더 fallback + 우선순위(전이기 안전) ───────────────
t("modeFromHeaders: x-lively-mode 없으면 구 boolean 헤더로 폴백(미전파 설치)", () => {
  assert.equal(modeFromHeaders({ "x-lively-readonly": "1" }), "readonly");
  assert.equal(modeFromHeaders({ "x-lively-incognito": "1" }), "incognito");
  assert.equal(modeFromHeaders({ "x-lively-incognito": "1", "x-lively-readonly": "1" }), "incognito"); // incognito 가 더 강함
});
t("modeFromHeaders: 유효 x-lively-mode 는 구 헤더를 이긴다(주경로 우선)", () => {
  assert.equal(modeFromHeaders({ "x-lively-mode": "readonly", "x-lively-incognito": "1" }), "readonly");
  assert.equal(modeFromHeaders({ "x-lively-mode": "incognito", "x-lively-readonly": "1" }), "incognito");
});
t("modeFromHeaders: 무효 x-lively-mode(미확장 리터럴/빈값)면 구 헤더로 폴백(전이기 dual-env 안전)", () => {
  assert.equal(modeFromHeaders({ "x-lively-mode": "${LIVELY_MODE:-}", "x-lively-readonly": "1" }), "readonly");
  assert.equal(modeFromHeaders({ "x-lively-mode": "", "x-lively-incognito": "1" }), "incognito");
});

// ── §분류: capMutates — 명시 > POST/GET 파생 > fail-closed ────────────────
t("capMutates: 명시 mutates=true 는 GET-only 마운트를 덮어써 쓰기", () => {
  assert.equal(capMutates(synCap({ mutates: true, expose: { mcp: true, rest: [GET_MOUNT] } })), true);
});

t("capMutates: 명시 mutates=false 는 POST 마운트를 덮어써 읽기", () => {
  assert.equal(capMutates(synCap({ mutates: false, expose: { mcp: true, rest: [POST_MOUNT] } })), false);
});

t("capMutates: 명시 없으면 POST 마운트 하나라도 있으면 쓰기(파생)", () => {
  assert.equal(capMutates(synCap({ expose: { mcp: true, rest: [POST_MOUNT] } })), true);
  assert.equal(capMutates(synCap({ expose: { mcp: true, rest: [GET_MOUNT, POST_MOUNT] } })), true);
});

t("capMutates: 명시 없고 전부 GET 이면 읽기(파생)", () => {
  assert.equal(capMutates(synCap({ expose: { mcp: true, rest: [GET_MOUNT] } })), false);
  assert.equal(capMutates(synCap({ expose: { mcp: false, rest: [GET_MOUNT, GET_MOUNT] } })), false);
});

t("capMutates: REST 마운트 없고 명시도 없으면 fail-closed=쓰기", () => {
  assert.equal(capMutates(synCap({ expose: { mcp: true, rest: false } })), true);
});

t("capMutates: MCP전용 읽기는 mutates:false 를 명시해야 읽기로 판정", () => {
  assert.equal(capMutates(synCap({ mutates: false, expose: { mcp: true, rest: false } })), false);
});

// ── §레지스트리 도메인 사실 (스팟 체크) ─────────────────────────────────────
t("registry: 대표 쓰기 툴들이 존재하고 capMutates=true", () => {
  for (const name of WRITES) assert.equal(capMutates(need(name)), true, `${name} should mutate`);
});

t("registry: 대표 읽기 툴들이 존재하고 capMutates=false", () => {
  for (const name of READS) assert.equal(capMutates(need(name)), false, `${name} should be read`);
});

t("registry: POST 마운트지만 읽기(mutates:false)인 툴들 capMutates=false", () => {
  for (const name of POST_BUT_READ) assert.equal(capMutates(need(name)), false, `${name} should be read despite POST`);
});

t("도구와 공통 API가 같은 읽기 분류와 고정 주소를 쓴다", () => {
  for (const name of PAIRED_READ) {
    const cap = need(name);
    assert.ok(cap.expose.mcp && cap.expose.rest);
    assert.deepEqual(cap.expose.rest.map(r => [r.method,r.paths]), [["POST",["/api/ui/operations/" + name]]]);
    assert.equal(capMutates(cap), false, `${name} should be read`);
    assert.equal(isReadOnlyBlocked(cap), false, `${name} must not be blocked`);
  }
});

// ── §차단 예외 정책: isReadOnlyBlocked ────────────────────────────────────
t("isReadOnlyBlocked: 대표 쓰기들은 읽기전용에서 차단", () => {
  for (const name of WRITES) assert.equal(isReadOnlyBlocked(need(name)), true, `${name} should be blocked`);
});

t("isReadOnlyBlocked: 읽기(대표/POST-읽기/짝이 있는 도구)는 절대 안 막힘", () => {
  for (const name of [...READS, ...POST_BUT_READ, ...PAIRED_READ]) {
    assert.equal(isReadOnlyBlocked(need(name)), false, `${name} should not be blocked`);
  }
});

t("READONLY_KEEP: 코드실행/오프로드 예외는 (파생)쓰기지만 유지(안 막힘)", () => {
  for (const name of KEEP) {
    const cap = need(name);
    assert.equal(capMutates(cap), true, `${name} is a POST-derived write`);
    assert.equal(isReadOnlyBlocked(cap), false, `${name} should be kept`);
    assert.ok(READONLY_KEEP.has(name), `${name} in READONLY_KEEP`);
  }
});

t("READONLY_KEEP: 집합은 정확히 세 예외뿐", () => {
  assert.deepEqual([...READONLY_KEEP].sort(), ["broker_run", "delegate_cancel", "delegate_run"]);
});

t("isReadOnlyBlocked 로직: write→차단, read→통과, fail-closed→차단, mcp읽기→통과 (합성)", () => {
  assert.equal(isReadOnlyBlocked(synCap({ name: "syn_write", expose: { mcp: true, rest: [POST_MOUNT] } })), true);
  assert.equal(isReadOnlyBlocked(synCap({ name: "syn_read", expose: { mcp: true, rest: [GET_MOUNT] } })), false);
  assert.equal(isReadOnlyBlocked(synCap({ name: "syn_failclosed", expose: { mcp: true, rest: false } })), true);
  assert.equal(isReadOnlyBlocked(synCap({ name: "syn_mcp_read", mutates: false, expose: { mcp: true, rest: false } })), false);
});

t("isReadOnlyBlocked: KEEP 예외는 이름 기반 — KEEP 이름의 합성 쓰기도 면제", () => {
  const cap = synCap({ name: "broker_run", expose: { mcp: true, rest: [POST_MOUNT] } });
  assert.equal(capMutates(cap), true);
  assert.equal(isReadOnlyBlocked(cap), false);
});

// ── §핵심 불변식(회귀 가드) ────────────────────────────────────────────────
const hasPostMount = (cap: Capability): boolean =>
  Array.isArray(cap.expose.rest) && cap.expose.rest.some((m) => m.method === "POST");

t("불변식: POST 마운트인데 읽기전용에서 안 막히는 집합 == 적어 둔 것뿐", () => {
  const notBlockedPost = [...registry.values()]
    .filter((cap) => hasPostMount(cap) && !isReadOnlyBlocked(cap))
    .map((cap) => cap.name)
    .sort();
  // ⚠ 이 목록이 늘어나는 건 **의도적 결정**이어야 한다 — POST 인데 읽기로 여는 건 예외이고,
  //  실수로 새면 쓰기 op 이 읽기전용 세션에서 조용히 통과한다. 늘릴 때는 "왜 읽기인가"를 여기 남긴다.
  //  · org_guide_preview / org_distill_duty_preview — 본문이 커서(수천 자 draft·가이드 원문) GET 쿼리로
  //    못 보내는 **미리보기**. DB 를 안 건드리고 조립 결과만 돌려준다(#1419-B).
  //  · session_project_context_applied — 동적 주입 훅이 "이 revision 의 프로젝트 문맥을 stdout 에 실었다"고 알리는
  //    **전달 확인(ACK)**(#1867). 사용자 데이터가 아니라 진단값(applied_revision, 단조 증가)만 바뀌고, 읽기전용 세션에도
  //    문맥 주입은 일어나므로 ACK 를 막으면 그 세션은 영영 '미적용'으로 보인다. 본문은 GET project-context 가 준다.
  //  · file_url — 파일 서명 주소를 **준다**(#4673). 주는 것만으로는 스토어가 안 바뀐다 — 받기(GET) 주소는 읽기전용 세션에서도 읽기다.
  //  · knowledge_recall — 자동 소환(#5204). 매 프롬프트 훅이 부른다. POST 인 것은 프롬프트가 쿼리 문자열에 다 안 들어가서일 뿐, 스토어를 바꾸지 않는다(찾기 기록 한 줄은 knowledge_search 와 같다).
  //  · knowledge_recall_result — 자동 소환 v2 의 나중 전달(#6183). 첫 도구 호출 훅이 부른다. 자기 회수 기록 줄에 «넘긴 시각» 만 적는다(지식은 안 바뀐다) —
  //    읽기전용 세션도 소환은 받아야 한다(knowledge_recall 과 같은 자리).
  //  · link_preview — 남의 페이지를 **읽어** 카드 재료를 준다(#4769). POST 인 것은 주소가 길어서일 뿐, 스토어를 바꾸지 않는다 — 읽기전용 세션에서도 읽기다.
  //    올리기(PUT) 주소는 자료를 만드는 쓰기라 핸들러가 읽기전용이면 403 으로 막는다(files/file-url.ts mintFileUrl · readOnly).
  //  · transfer_export_preview — 워크스페이스 간 옮기기(#5458)의 내보내기 미리보기. 고른 분류·문서가 몇 건 담기는지 **세어 줄 뿐**
  //    스토어를 바꾸지 않는다. POST 인 것은 하나씩 고른 문서 이름 목록(최대 2만 개)이 쿼리 문자열에 안 들어가서다.
  //  · me_git_credential_lease — 로컬 레포 도구가 등록된 레포를 받을 때 쓸 본인 HTTPS 토큰을 **읽어 준다**. 스토어를 바꾸지 않는다
  //    (POST 인 것은 시크릿 응답이 GET 캐시 · 주소 기록에 실리지 않게 하려는 것). 읽기전용 세션도 코드를 읽어야 한다.
  //  · me_session_secret_lease — 샌드박스 세션이 뜰 때 본인 비밀값을 **읽어 준다**(#6811). 위와 같은 까닭이고, 읽기전용 세션의 환경도 같아야 한다.
  //  · browser_status / browser_screenshot / browser_read / browser_text / browser_console — AI 브라우저(#4993)를 **보기만** 한다.
  //    스토어도 페이지도 바꾸지 않는다(POST 인 것은 세션 문맥을 본문 없이 실어 보내는 툴 표면이라서다). 이동·조작·코드 실행
  //    (browser_navigate·act·fill·eval·tabs·handoff)은 쓰기로 남아 읽기전용 세션에서 소거된다 — 사람이 열어 둔 탭을 볼 수만 있다.
  //  · store_query — 앱 표의 줄을 **읽는다**(SELECT 하나 · #6818). POST 인 것은 거르는 조건(match)이 객체라서다. 종전에는 표시가 없어 쓰기로 쳤다.
  // · 공통 주소를 쓰는 기존 도구는 원래의 읽기 여부를 보존한다. session_resources는 현재 실행의
  //   자원만 다루는 기존 예외다. 옮기는 도구(session_move)는 여전히 차단한다.
  // · 미리보기 3개는 저장하지 않고 상속·실제 적용값만 계산한다. 앱 호출은 읽기 선언의 계약만 허용한다.
  assert.deepEqual(notBlockedPost, [
    ...PAIRED_READ, "agent_duty_preview", "agent_trigger_preview", "app_operation_read", "run_settings_preview",
    "broker_run", "browser_console", "browser_read", "browser_screenshot", "browser_status", "browser_text",
    "delegate_cancel", "delegate_run", "file_url", "knowledge_recall", "knowledge_recall_result", "link_preview", "me_git_credential_lease", "me_session_secret_lease", "org_distill_duty_preview", "org_guide_preview",
    "project_find_by_origin_v6", "recall_route", "repo_check", "repo_discover", "session_project_context_applied",
    "store_query", "transfer_export_preview",
  ].sort());
});

t("모든 세션 도구에 API가 있으며 세션 이동과 앱 변경은 읽기 전용에서 계속 차단한다", () => {
  assert.deepEqual([...registry.values()].filter(cap => cap.expose.rest === false).map(cap => cap.name), []);
  const move = need("session_move");
  assert.ok(move.expose.mcp && move.expose.rest);
  assert.deepEqual(move.expose.rest.map(r => [r.method,r.paths]), [["POST",["/api/ui/operations/session_move"]]]);
  for (const name of ["session_move","app_operation_write","agent_trigger_set","agent_duty_set","run_settings_set"]) {
    assert.equal(isReadOnlyBlocked(need(name)),true,name);
  }
});

// ── §MCP 표면 강제: registerMcpCapabilities ───────────────────────────────
const registeredNames = (readOnly: boolean, incognito = false): string[] => {
  const names: string[] = [];
  registerMcpCapabilities({ registerTool: (n: string) => names.push(n) } as never, undefined, undefined, null, readOnly, incognito);
  return names;
};

t("registerMcpCapabilities: readOnly=false 는 대표 쓰기 툴들을 등록", () => {
  const names = registeredNames(false);
  for (const w of WRITES) assert.ok(names.includes(w), `readOnly=false should register ${w}`);
});

t("registerMcpCapabilities: readOnly=true 는 차단 대상(쓰기) 툴들을 소거", () => {
  const names = registeredNames(true);
  for (const w of WRITES) assert.ok(!names.includes(w), `readOnly=true should erase ${w}`);
});

t("registerMcpCapabilities: readOnly=true 는 읽기 + 코드실행 툴을 유지", () => {
  const names = registeredNames(true);
  for (const keep of ["knowledge_get", "knowledge_grep", "context_overview", "debt_list", "source_artifact", "broker_run", "delegate_run"]) {
    assert.ok(names.includes(keep), `readOnly=true should keep ${keep}`);
  }
});

t("registerMcpCapabilities: readOnly=true 등록 수 < readOnly=false (실제로 소거됨)", () => {
  assert.ok(registeredNames(true).length < registeredNames(false).length, "read-only must erase something");
});

// ── §인코그니토(#1007+) — incognitoFromHeaders 파싱 + MCP 전체 차단(빈 표면) ──
t("incognitoFromHeaders: truthy 값만 true(readOnly 와 같은 집합)", () => {
  for (const v of ["1", "true", "on", "yes", "TRUE"]) assert.equal(incognitoFromHeaders({ "x-lively-incognito": v }), true, `'${v}'`);
});
t("incognitoFromHeaders: 미설정·거짓·미확장 리터럴은 false(opt-in fail-safe)", () => {
  assert.equal(incognitoFromHeaders(undefined), false);
  for (const v of ["", "0", "false", "${LIVELY_INCOGNITO:-}"]) assert.equal(incognitoFromHeaders({ "x-lively-incognito": v }), false, `'${v}'`);
});
t("incognito·readOnly 헤더는 독립(서로 안 섞임)", () => {
  assert.equal(incognitoFromHeaders({ "x-lively-readonly": "1" }), false);
  assert.equal(readOnlyFromHeaders({ "x-lively-incognito": "1" }), false);
});
t("registerMcpCapabilities: incognito=true 는 lively 툴을 하나도 등록 안 함(빈 표면 = 사실상 연결없음)", () => {
  assert.equal(registeredNames(false, true).length, 0, "incognito must register nothing");
});
t("registerMcpCapabilities: incognito 는 readOnly 를 무시하고 전부 소거(더 강한 격리)", () => {
  assert.equal(registeredNames(true, true).length, 0);
});
t("registerMcpCapabilities: 읽기·코드실행 툴도 incognito 에선 소거(readonly 와 대비)", () => {
  const names = registeredNames(false, true);
  for (const r of ["knowledge_get", "knowledge_grep", "context_overview", "broker_run", "delegate_run"]) {
    assert.ok(!names.includes(r), `incognito should erase ${r}`);
  }
});

console.log(`\nreadonly tests: ${pass} passed`);
