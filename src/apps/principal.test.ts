import { strict as assert } from "node:assert";
import test from "node:test";
import { decideAppTool, APP_TOKEN_TTL_SEC, APP_TOOL_EXEMPT } from "./principal.js";

// 순수 판정 — appId·grant.tools·도구이름만으로 (design D3 경계 로직).
test("일반 세션(appId 없음) → 항상 허용", () => {
  assert.equal(decideAppTool(undefined, null, "knowledge_search"), true);
  assert.equal(decideAppTool(undefined, [], "anything"), true);
});

test("앱 세션 + grant 사라짐(tools null) → fail-closed(전부 차단)", () => {
  assert.equal(decideAppTool("hello", null, "knowledge_search"), false);
});

test("앱 세션 + 빈 allowlist → 아무 도구도 안 됨", () => {
  assert.equal(decideAppTool("hello", [], "knowledge_search"), false);
});

test("앱 세션 + 리터럴 allowlist", () => {
  assert.equal(decideAppTool("hello", ["knowledge_search", "knowledge_get"], "knowledge_search"), true);
  assert.equal(decideAppTool("hello", ["knowledge_search"], "project_create_v6"), false);
});

test("앱 세션 + 글롭 allowlist(ext__slack__*)", () => {
  assert.equal(decideAppTool("hello", ["ext__slack__*"], "ext__slack__send"), true);
  assert.equal(decideAppTool("hello", ["ext__slack__*"], "ext__notion__read"), false);
});

// ── EXEMPT(#1780 PR3c) — 인프라/훅 세션-플럼빙 능력은 grant 무관 통과, 콘텐츠 쓰기는 계속 게이트 ──

test("EXEMPT 인프라 능력 → grant.tools 가 null 이어도 통과(세션 배관은 안 끊긴다)", () => {
  // grant 사라짐(null)이면 콘텐츠 도구는 막히지만(위 fail-closed 테스트) 인프라 배관은 살아 있어야 한다.
  assert.equal(decideAppTool("hello", null, "whoami"), true);
  assert.equal(decideAppTool("hello", null, "org_preview"), true);
  assert.equal(decideAppTool("hello", null, "org_runtime_config"), true);
  assert.equal(decideAppTool("hello", null, "org_runner_assets"), true);
  assert.equal(decideAppTool("hello", null, "org_runner_hooks"), true);
  assert.equal(decideAppTool("hello", null, "org_runner_hook_report"), true);
  assert.equal(decideAppTool("hello", null, "me_harness_report"), true);
  assert.equal(decideAppTool("hello", null, "me_harness_local_pref_plan"), true);
});

test("EXEMPT 인프라 능력 → 빈 allowlist(grant 는 있으나 아무 도구도 안 준) 여도 통과", () => {
  assert.equal(decideAppTool("hello", [], "whoami"), true);
  assert.equal(decideAppTool("hello", [], "org_runner_assets"), true);
});

test("콘텐츠 쓰기 능력은 EXEMPT 아님 — grant 밖이면 계속 차단(회귀 가드)", () => {
  // 이 목록에 콘텐츠 쓰기가 새어 들어오면(EXEMPT 오염) 이 단언이 깨진다.
  for (const write of ["knowledge_save", "source_save", "db_query", "project_create_v6", "org_runtime_update"]) {
    assert.equal(decideAppTool("hello", [], write), false, `${write} 는 grant 밖에서 차단돼야 한다`);
    assert.equal(decideAppTool("hello", null, write), false, `${write} 는 grant null 에서 차단돼야 한다`);
    assert.equal(APP_TOOL_EXEMPT.has(write), false, `${write} 는 EXEMPT 에 없어야 한다`);
  }
});

test("EXEMPT 는 읽기/보고/인프라만(콘텐츠 쓰기 이름 0건) — 목록 오염 가드", () => {
  // 쓰기를 시사하는 이름이 EXEMPT 에 없음을 정적 검사. save/create/update/delete/query 접미·접두 금지.
  for (const name of APP_TOOL_EXEMPT) {
    assert.ok(
      !/(save|create|update|delete|remove|set|query|upsert|mint|revoke|_v6)$/.test(name) && !/^db_/.test(name),
      `EXEMPT 에 쓰기성 이름이 있음: ${name}`,
    );
  }
});

test("자기 실행의 CPU와 메모리를 다루는 도구는 앱이 동의받은 도구 목록과 상관없이 쓴다 (#6705)", () => {
  // 운영에서 앱의 AI 작업이 «앱 권한 밖»으로 거절됐다(실행 206). 동의가 좁히는 것은 앱이 쓰는 자료와 바깥 도구다.
  assert.equal(decideAppTool("memo", [], "session_resources"), true);
  assert.equal(decideAppTool("memo", ["knowledge_search"], "session_resources", false), true, "API 키로 도는 앱의 작업도 같다");
  assert.equal(decideAppTool("memo", null, "session_resources"), false, "동의를 거둔 앱의 실행은 늘리지 못한다");
  assert.equal(appMcpHidden("memo", "session_resources"), false, "도구 목록에서도 보인다");
  // 세션의 이름·태스크·프로젝트·자리를 바꾸는 도구까지 열린 것은 아니다.
  for (const name of ["session_move", "session_rename", "session_task", "session_set_project"]) assert.equal(decideAppTool("memo", [], name), false, name);
});

test("앱 토큰 TTL 은 유한·양수(고아 토큰 방지)", () => {
  assert.ok(APP_TOKEN_TTL_SEC > 0 && Number.isFinite(APP_TOKEN_TTL_SEC));
});

// ── 앱 토큰의 MCP 표면(#1780 v2.1 R4-M1, 사양 spec-h8) — EXEMPT 는 REST 배관 전용: MCP 로는 감추고(403) 일반 세션은 무회귀 ──
import { appMcpHidden, requireAppToolMcp } from "./principal.js";
import { HttpError } from "../http-error.js";

test("appMcpHidden: 앱 토큰이면 EXEMPT 8종 전부 감춤, 그 외 도구는 감추지 않음", () => {
  for (const ex of APP_TOOL_EXEMPT) assert.equal(appMcpHidden("browser", ex), true, ex);
  assert.equal(appMcpHidden("browser", "knowledge_search"), false);
  assert.equal(appMcpHidden("browser", "store_query"), false);
});

test("appMcpHidden: appId 없음(undefined/null/'')은 항상 false(무회귀)", () => {
  for (const id of [undefined, null, ""]) {
    for (const ex of APP_TOOL_EXEMPT) assert.equal(appMcpHidden(id, ex), false, `${String(id)}:${ex}`);
  }
});

test("requireAppToolMcp: 앱 토큰 + EXEMPT → 403, 앱 토큰 + 일반 도구 → 통과, 일반 세션 → 통과", () => {
  const app = { userId: "m", email: "", scopes: [], projects: [], appId: "browser" } as any;
  const plain = { userId: "m", email: "", scopes: [], projects: [] } as any;
  assert.throws(() => requireAppToolMcp(app, "whoami"), (e: unknown) => e instanceof HttpError && e.status === 403);
  assert.throws(() => requireAppToolMcp(app, "org_runner_hooks"), (e: unknown) => e instanceof HttpError && e.status === 403);
  assert.doesNotThrow(() => requireAppToolMcp(app, "knowledge_search"));
  assert.doesNotThrow(() => requireAppToolMcp(plain, "whoami"));
});
