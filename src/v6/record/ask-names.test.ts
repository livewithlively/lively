// 청한 말을 도구 이름 · 대상으로 맞추기(#6666) — 엣지 표의 행마다 확인 하나 이상.
//  이게 틀리면: 허락 한 번이면 되는 일을 에이전트가 «관리자가 설정해야 한다» 고 답하거나(2026-12-21 실제 슬랙), 청하지 않은 도구를 사람에게 허락해 달라고 하거나, 좁게 청한 것이 넓게 허락된다.
import test from "node:test";
import assert from "node:assert/strict";
import { ANY } from "./access-spec.js";
import { nearTools, resolveAsk, type AskableTool } from "./ask-names.js";

const T = (name: string, title: string, about = "", reads = true): AskableTool => ({ name, title, about, reads });
const CAN: AskableTool[] = [
  T("project_get_v6", "프로젝트 상세(v6)", "프로젝트 하나와 그 태스크를 돌려준다"), T("project_list_v6", "프로젝트 목록(v6)"), T("project_update_v6", "프로젝트 수정(v6)", "", false),
  T("task_detail_v6", "태스크 상세(v6)"), T("task_set_status_v6", "태스크 상태 변경(v6)", "", false), T("task_update_v6", "태스크 수정(v6)", "", false),
  T("knowledge_get", "지식 상세"), T("knowledge_save", "지식 저장", "", false), T("source_get", "자료 상세"), T("team_list", "팀 목록"), T("nas_list", "NAS 폴더 목록"),
  T("google_calendar_events", "캘린더 일정", "부탁한 사람의 일정을 읽는다"), T("bridge_post", "바깥 앱에 쓰기(슬랙)", "", false),
];
const REAL = new Set([...CAN.map((t) => t.name), "org_member_upsert", "agent_brief", "slack_send_message"]);
const ask = (capability: string, resource = "") => resolveAsk(capability, resource, CAN, (t) => REAL.has(t));
const names = (r: ReturnType<typeof ask>): string[] => (r.ok ? [] : r.tools.map((t) => t.name));

test("하나로 정해지는 이름 — 접두 · 판 번호 · 대소문자 · 띄어쓰기가 달라도 그 도구로 청한다", () => {
  for (const c of ["project_get_v6", "project_get", "Project_Get_V6", "mcp__lively__project_get_v6", "project-get", " project get "]) assert.deepEqual(ask(c), { ok: true, capability: "project_get_v6", resource: ANY }, c);
  assert.deepEqual(ask("knowledge_get_v6"), { ok: true, capability: "knowledge_get", resource: ANY });
});

test("대상 — 번호만 · # · task: · 지식 이름만 적어도 아는 꼴로 맞춘다", () => {
  for (const r of ["project:6647", "#6647", "6647", "project:#6647", "task:6647", "Project: 6647"]) assert.deepEqual(ask("project_get", r), { ok: true, capability: "project_get_v6", resource: "project:6647" }, r);
  assert.deepEqual(ask("knowledge_get", "급여 규정"), { ok: true, capability: "knowledge_get", resource: "knowledge:급여 규정" });
  assert.deepEqual(ask("source_get", "#12"), { ok: true, capability: "source_get", resource: "source:12" });
  assert.deepEqual(ask("project_get_v6", "*"), { ok: true, capability: "project_get_v6", resource: ANY });
  assert.deepEqual(ask("bridge_post", "bridge:team/C0TEAM0001"), { ok: true, capability: "bridge_post", resource: "bridge:team/C0TEAM0001" });
});

test("★ 정해지지 않으면 청하지 않고 가까운 이름을 준다", () => {
  const p = ask("프로젝트 조회"), t = ask("project_tasks"), c = ask("캘린더 일정 보기"), w = ask("태스크 상태 바꾸기");
  assert.equal(p.ok, false); assert.deepEqual(names(p).slice(0, 2).sort(), ["project_get_v6", "project_list_v6"]);
  assert.ok(names(t).slice(0, 3).includes("project_get_v6") && names(t).includes("task_detail_v6"), names(t).join());
  assert.equal(names(c)[0], "google_calendar_events");
  assert.ok(names(w).includes("task_set_status_v6"), names(w).join());
  assert.equal(ask("프로젝트를 읽기").ok, false); assert.ok(names(ask("프로젝트를 읽기")).includes("project_get_v6"), "조사가 붙어도 찾는다");
});

test("★ 흔한 말만 겹치는 것은 가까운 도구가 아니다", () => {
  const r = nearTools("태스크 목록", CAN).map((t) => t.name);
  assert.equal(r[0], "task_detail_v6"); assert.equal(r.includes("team_list") || r.includes("nas_list"), false, r.join());
  assert.deepEqual(nearTools("목록 조회", CAN), []);
});

test("겹치는 것이 없거나 비우면 전부를 준다 — 이름과 제목만", () => {
  for (const c of ["무지개", "", "   "]) { const r = ask(c); assert.equal(r.ok, false, c); assert.equal(names(r).length, CAN.length); assert.equal(!r.ok && r.tools.every((t) => t.about === undefined), true); }
  assert.match((ask("무지개") as { message: string }).message, /할 수 없는 일/);
});

test("★ 대상 하나로 좁힐 수 없는 도구에 대상을 적으면 — 말없이 넓히지 않고 되묻는다", () => {
  const r = ask("project_list_v6", "project:6647"), w = ask("project_update_v6", "#6647"), g = ask("google_calendar_events", "내일");
  for (const x of [r, w, g]) assert.equal(x.ok, false);
  assert.ok(names(r).includes("project_get_v6")); assert.match((w as { message: string }).message, /reason/); assert.match((g as { message: string }).message, /reason/);
});

test("대상의 종류가 어긋나거나 꼴이 틀리면 되묻는다", () => {
  const r = ask("knowledge_get", "project:3"), b = ask("project_get_v6", "빅터형 설계");
  assert.equal(r.ok, false); assert.deepEqual(names(r), ["project_get_v6", "task_detail_v6"]);
  assert.equal(b.ok, false); assert.match((b as { message: string }).message, /project:<번호>/);
});

test("★ 있지만 이 길로 줄 수 없는 것은 그대로 넘긴다 — 거절은 판정이 한다", () => {
  for (const c of ["org_member_upsert", "slack_send_message", "agent_brief", "publish", "browser", "browser_navigate"]) assert.deepEqual(ask(c), { ok: true, capability: c, resource: ANY }, c);
});
