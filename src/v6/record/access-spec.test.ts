// 권한 요청의 규칙(#6666) — 순수 판정. 엣지 표의 행마다 확인 하나 이상.
//  이게 틀리면: 관리 도구나 비밀번호 도구가 승인 버튼 하나로 열리거나, 한 채널에서 받은 허용이 다른 채널에서 통하거나, 남의 열람권에 «계속 허용» 이 붙는다.
import test from "node:test";
import assert from "node:assert/strict";
import { D1, T1, U1, U1_MATCHED, U3_COLLEAGUE } from "../../agent-runtime/examples.js";
import {
  isBrowserCapability, josa, nameText, plainText, lentCall, lentView, ANY, PUBLISH, actorKey, audienceKey, audienceText, choicesOf, cleanReason, isPersonalCapability, kindOfAccess, onlyMember, parseResource, provenMember,
  resourceOfCall, toolsOfCapability, withinPlace, REASON_MAX,
} from "./access-spec.js";

const known = (t: string): boolean => ["knowledge_get", "knowledge_search", "source_get", "project_get_v6", "task_detail_v6", "knowledge_save", "bridge_post"].includes(t);

test("대상 — 아는 꼴만 받는다", () => {
  assert.deepEqual(parseResource("knowledge:급여-규정"), { type: "knowledge", id: "급여-규정" });
  assert.deepEqual(parseResource("project:6647"), { type: "project", id: "6647" });
  assert.deepEqual(parseResource("bridge:team/C0TEAM0001"), { type: "bridge", id: "team/C0TEAM0001" });
  for (const bad of ["", "*", "knowledge:", "source:abc", "source:0", "source:-1", "project:1;drop", "bridge:team", "bridge:team/general", "file:/etc/passwd", "secret:x"]) assert.equal(parseResource(bad), null, bad);
});

test("부른 도구와 입력에서 여는 자료를 읽는다 — 읽지 못하면 null", () => {
  assert.equal(resourceOfCall("knowledge_get", { name: "급여-규정" }), "knowledge:급여-규정");
  assert.equal(resourceOfCall("source_get", { id: 12 }), "source:12");
  assert.equal(resourceOfCall("task_detail_v6", { id: "88" }), "project:88");
  assert.equal(resourceOfCall("knowledge_get", {}), null);
  assert.equal(resourceOfCall("knowledge_get", { name: { $ne: "" } }), null, "★ 글이 아닌 입력을 대상으로 읽지 않는다");
  assert.equal(resourceOfCall("knowledge_search", { q: "급여" }), null, "검색은 대상 하나가 아니다");
});

test("종류 — 관리 도구 · 비밀번호 · 권한 바꾸기는 이 길로 열리지 않는다", () => {
  assert.equal(kindOfAccess("knowledge_get", "knowledge:x", known), "data");
  assert.equal(kindOfAccess("knowledge_save", ANY, known), "tool");
  assert.equal(kindOfAccess("google_gmail_search", ANY, known), "personal");
  assert.equal(kindOfAccess("bridge_post", "bridge:team/C0TEAM0001", known), "external_write");
  assert.equal(kindOfAccess(PUBLISH, ANY, known), "publish");
  for (const c of ["org_member_upsert", "org_credential_set", "me_credential_set", "agent_define", "change_review", "access_request", "conversation_ask", "browser", "browser_navigate", "browser_fill_secret", "browser_capture_secret", "browser_eval", "browser_upload",
    "slack_send_message", "slack_schedule_message", "github_create_issue", "github_comment_issue", "google_drive_delete", "cron_set", "delegate_run", ""]) {
    assert.equal(kindOfAccess(c, ANY, known), null, `★ ${c} 가 승인으로 열린다`);
  }
  assert.equal(kindOfAccess("knowledge_get", "source:3", known), null, "도구와 대상의 종류가 어긋나면 안 된다");
  assert.equal(kindOfAccess("knowledge_save", "knowledge:x", known), null, "쓰는 도구에 남의 열람권을 빌려 쓰지 않는다");
  assert.equal(kindOfAccess("google_gmail_search", "knowledge:x", known), null);
  assert.equal(kindOfAccess("bridge_post", "bridge:team/../../x", known), null);
});

test("허용 하나는 도구 하나만 연다 · 본인 계정으로는 읽는 것만", () => {
  assert.deepEqual(toolsOfCapability("knowledge_get"), ["knowledge_get"]); assert.deepEqual(toolsOfCapability("google_gmail_search"), ["google_gmail_search"]);
  assert.equal(isBrowserCapability("browser") && isBrowserCapability("browser_fill"), true); assert.equal(isBrowserCapability("knowledge_get"), false);
  assert.equal(isPersonalCapability("slack_read_channel"), true); assert.equal(isPersonalCapability("slack_send_message"), false);
});

test("선택지 — 빌려주는 허용에는 «계속» 이 없고, 바깥 사람이 보는 자리에는 한 번씩만", () => {
  const all = { conversation: true, external: false, standing: true };
  assert.deepEqual(choicesOf("tool", all), ["once", "conversation", "always", "deny"]);
  assert.deepEqual(choicesOf("external_write", all), ["once", "conversation", "always", "deny"]);
  assert.deepEqual(choicesOf("data", all), ["once", "conversation", "deny"], "★ 남의 열람권에 «계속 허용» 이 붙었다");
  assert.deepEqual(choicesOf("personal", all), ["once", "conversation", "deny"]);
  assert.deepEqual(choicesOf("publish", all), ["once", "deny"]);
  assert.deepEqual(choicesOf("act", all), ["once", "conversation", "deny"], "★ 본인 이름으로 쓰기에 «계속 허용» 이 붙었다");
  assert.deepEqual(choicesOf("data", { ...all, external: true }), ["once", "deny"]);
  assert.deepEqual(choicesOf("tool", { ...all, external: true }), ["once", "conversation", "always", "deny"], "손발은 답을 누가 보는지와 상관없다");
  assert.deepEqual(choicesOf("tool", { conversation: false, external: false, standing: false }), ["once", "deny"]);
});

test("답을 볼 사람 — 자리 · 사람 · 바깥 사람이 하나라도 다르면 다른 범위다", () => {
  const other = { ...T1, placeKey: "slack:channel:C0000002" }, ext = { ...T1, hasExternal: true };
  assert.equal(new Set([T1, D1, other, ext, onlyMember("u1"), onlyMember("u2")].map(audienceKey)).size, 6);
  assert.equal(withinPlace(T1, T1, "u1"), true);
  assert.equal(withinPlace(onlyMember("u1"), T1, "u1"), true);
  assert.equal(withinPlace(onlyMember("u2"), T1, "u1"), false, "★ 요청하지 않은 사람에게 보이는 것으로 정할 수 없다");
  assert.equal(withinPlace(other, T1, "u1"), false, "★ 다른 채널로 바꿔 정할 수 없다");
  assert.equal(withinPlace(onlyMember("u1"), T1, null), false);
  assert.match(audienceText(T1, "u1"), /채널에 있는 사람이 모두/); assert.match(audienceText(ext, "u1"), /다른 조직/); assert.equal(audienceText(onlyMember("u1"), "u1"), "답은 본인만 봅니다");
});

test("요청자 — 이메일만 맞은 사람 · 봇은 본인 확인이 된 사람이 아니다", () => {
  assert.equal(provenMember(U1), "u1");
  assert.equal(provenMember(U1_MATCHED), null, "★ 이메일만 맞은 사람이 개인 권한을 얻는다");
  assert.equal(provenMember(U3_COLLEAGUE), null);
  assert.equal(provenMember({ ...U1, kind: "bot" }), null); assert.equal(provenMember({ ...U1, standing: "external" }), null);
  assert.notEqual(actorKey({ system: "slack", externalId: "a" }), actorKey({ system: "teams", externalId: "a" }));
  assert.notEqual(actorKey({ system: "a|b", externalId: "c" }), actorKey({ system: "a", externalId: "b|c" }), "구분 글자를 끼워 다른 사람의 열쇠를 만들지 못한다");
});

test("이유 글 — 한 줄로 접고 채널 알림 · 꾸밈을 걷는다", () => {
  assert.equal(cleanReason("  보고서에\n\n필요합니다 <!channel> @here *꼭* "), "보고서에 필요합니다 꼭");
  assert.equal(cleanReason("가".repeat(2000)).length, REASON_MAX);
  assert.equal(cleanReason(undefined), "");
  assert.equal(cleanReason("<!subteam^S01|팀> <@U1> <#C1|방> <https://a.example/x|여기> <mailto:a@b.c|메일> 결과"), "결과", "★ 메신저가 부름 · 링크로 읽는 묶음이 남았다");
  assert.equal(cleanReason("매출 < 100 이고 이익 > 0"), "매출 ‹ 100 이고 이익 › 0");
  assert.equal(plainText("연결_이름 *그대로*", 50), "연결_이름 *그대로*", "제목의 밑줄 · 별표는 지우지 않는다");
});

test("★ 이름 — 글자 그대로 둔다 · 한 줄로 접고, 방향을 뒤집는 글자는 빼고, 길면 줄였다고 밝힌다", () => {
  for (const s of ["<@W999|CEO> 문서", "<!channel|x> @here", "계획 <초안> & *굵게* `코드`", "👨‍👩‍👧 가족", "a\\b"]) assert.equal(nameText(s, 120), s, "이름이 바뀌면 다른 것을 지우는 줄 안다");
  assert.equal(nameText("  첫 줄\n[지우기] 둘째\t줄 ", 120), "첫 줄 [지우기] 둘째 줄");
  assert.equal(nameText("보고서\u202Efdp.exe", 120), "보고서fdp.exe");
  assert.equal(nameText("가".repeat(120), 120), "가".repeat(120)); assert.equal(nameText("가".repeat(121), 120), `${"가".repeat(119)}…`);
  assert.equal(nameText(null, 10), "");
});

test("조사 — 받침 · 닫는 괄호와 따옴표 · 한글로 끝나지 않는 이름", () => {
  const cases: Array<[string, string]> = [["리브", "가"], ["라온", "이"], ["전환 담당", "이"], ["지식 «4분기 매출 계획(초안)»", "이"], ["지식 «메모»", "가"], ["Liv", "이(가)"], ["판 3", "이(가)"], ["", "이(가)"], ["»)", "이(가)"]];
  for (const [w, want] of cases) assert.equal(josa(w, "이", "가"), want, `«${w}»`);
  assert.equal(josa("프로젝트 «개편»", "을", "를"), "을");
});

test("빌려준 자료 하나 — 남길 칸만 남는다 · 새로 생긴 칸은 빠진다 · 다른 도구의 답은 그대로", () => {
  const out = { knowledge: { name: "a", title: "가", body_md: "본문", links: { outgoing: [{ title: "이웃" }] }, sources: [{ title: "출처" }], children: [{ title: "하위" }], ancestors: [{ title: "위" }], parent_name: "위" , brand_new: "이웃" }, contradicts_warning: "이웃과 모순", review_hint: "이웃", body_range: { total: 3 } };
  assert.deepEqual(lentView("knowledge_get", out), { knowledge: { name: "a", title: "가", body_md: "본문" }, body_range: { total: 3 } });
  assert.deepEqual(lentView("project_get_v6", { project: { id: 1, name: "개편", tasks: [{ id: 2, name: "일", sessions: [{ label: "세션의 이름" }] }], knowledge: [{ title: "이웃" }], edges: [1], repos: ["r"] }, access: { mode: "x" } }), { project: { id: 1, name: "개편", tasks: [{ id: 2, name: "일" }] } });
  assert.deepEqual(lentView("task_detail_v6", { task: { id: 2, name: "일", sessions: [{ title: "세션" }], subtasks: [] }, links: [{ title: "이웃" }], feed: [{ body: "댓글" }], members: [{ id: "u" }] }), { task: { id: 2, name: "일" }, feed: [{ body: "댓글" }] });
  assert.deepEqual(lentView("source_get", { source: { id: 3, title: "자료", body_md: "본문", occurred_at_local: "2026-12-23 14:18 (Asia/Seoul)", mentions: { U1: "답글이 부른 이웃" }, knowledge: [{ title: "이웃" }], parent: { title: "위" }, replies: [1] } }), { source: { id: 3, title: "자료", body_md: "본문", occurred_at_local: "2026-12-23 14:18 (Asia/Seoul)" } });
  assert.deepEqual(lentView("browser_read", { text: "글" }), { text: "글" });
  for (const x of [null, undefined, "글", 3]) assert.equal(lentView("knowledge_get", x), x);
  const me = { run: { run: "r1" } }, narrow = { run: { run: "r1", grant: "3" } };
  assert.deepEqual([lentCall(me, me), lentCall(me, { ...me }), lentCall(narrow, narrow), lentCall({}, {}), lentCall(null, {})], [false, true, true, false, false]);
});
