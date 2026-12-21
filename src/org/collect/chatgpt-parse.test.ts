// ChatGPT 지메일 원문 풀기(#5999) — 같은 메일이 Claude 길과 ChatGPT 길 어느 쪽으로 들어와도 한 행이 되는가. 픽스처는 실측(2026-12-15)의 **모양**만 옮긴
//  합성 글이다(칸 이름 · 형은 잰 그대로, 값은 지어낸 것).
//
//  엣지 표
//   P1 같은 메일 → 두 길의 항목이 같다(via 만 다르다) — 좌표 · 보낸 사람 · 제목 · 날짜 · 본문 · 주소 · 메일함 · 스레드
//   P2 본문 — 글 우선(순서가 뒤여도) · 겹친 parts · 첨부 .txt 는 본문이 아니다 · base64 로만 온 본문 · HTML 뿐이면 글로 · 본문이 없으면 요약
//   P3 parts 가 비었거나 없는 홑 메일 · 머리가 하나도 없는 메일 · 깊이 상한      P4 검색 — 빈 쪽 · 다음 쪽 · 모양이 다르면 json 없음
//   P5 메일함 — 주소 원문이 없거나 둘이 다르면 메일을 하나도 안 돌려준다 · 남의 주소면 그 단위에 안 들어간다
//   P6 이름 — Claude 원문 · 다른 앱 · 비슷한 도구(batch_read_email)는 받지 않는다 · Claude 풀이도 ChatGPT 원문을 받지 않는다
//   P7 실패한 호출은 오류 글로 남는다      P8 NUL 이 든 본문은 걷는다
//   P9 (#6533) 슬랙 — 글 속 JSON · 구조로 온 JSON 둘 다 같은 원문이 된다 · 메일함을 확인하지 못한 판에서도 돌려준다 · 읽기 다섯 밖의 도구는 받지 않는다
import assert from "node:assert/strict";
import { chatgptMailBody, readChatgptCapture, readChatgptCaptures } from "./chatgpt-parse.js";
import { harvestUnits, gmailQuery, type PlannedUnit } from "./collect-plan.js";
import { gmailItem, parseGmailMessages, readCapture, type CaptureFile } from "./connector-parse.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const BOX = "me@example.com", ID = "18f0a1b2c3d4e5f6", TH = "18f0a1b2c3d40000";
type R = Record<string, unknown>;
const file = (tool: string, structured: unknown, input: R = {}): CaptureFile => ({ tool_name: `mcp__codex_apps__gmail.${tool}`, tool_input: input, tool_response: JSON.stringify(structured) });
const profile = (email: unknown = BOX): CaptureFile => file("get_profile", { id: "1", name: "나", email, nickname: null, picture: null });
const part = (mime_type: string, content: string | null, o: R = {}): R => ({ part_id: "0", mime_type, filename: "", headers: [], read_attachment_supported: null, parts: null, ...o,
  body: { size: 1, base64_url_content: null, content, attachment_id: null, ...(o.body as R | undefined) } });
const HEADERS = [{ name: "Delivered-To", value: BOX }, { name: "FROM", value: "\"김 다온\" <Daon@Example.com>" }, { name: "Subject", value: "견적" }, { name: "Date", value: "Fri, 3 Oct 2026 01:00:00 +0000" }];
const mail = (payload: R, o: R = {}): R => ({ id: ID, thread_id: TH, label_ids: ["INBOX"], snippet: "요약", history_id: "1", internal_date: "1790989200000",
  payload: { part_id: "", mime_type: "multipart/alternative", filename: "", headers: HEADERS, body: { size: 0, base64_url_content: null, content: null, attachment_id: null }, parts: [], ...payload },
  size_estimate: 1, display_url: "https://mail.google.com/x", is_read: true, raw: null, ...o });
const itemOf = (files: CaptureFile[]) => gmailItem(parseGmailMessages(readChatgptCaptures(files).find((c) => c.tool === "get_message")!)[0], { instance: "default", mailbox: BOX, via: "chatgpt_connector" });

t("P1 같은 메일 — 두 길의 항목이 via 하나만 빼고 같다", () => {
  const claude = readCapture({ tool_name: "mcp__claude_ai_Gmail__get_thread", tool_input: { threadId: TH }, tool_response: [{ type: "text", text: JSON.stringify({ id: TH, messages: [{
    id: ID, threadId: TH, subject: "견적", sender: "\"김 다온\" <Daon@Example.com>", date: "Fri, 3 Oct 2026 01:00:00 +0000", internalDate: "1790989200000", plaintextBody: "첫 줄\n둘째 줄", snippet: "요약", labelIds: ["INBOX"],
    viewUrl: `https://mail.google.com/mail/?authuser=me%40example.com#all/${ID}` }] }) }] })!;
  const a = gmailItem(parseGmailMessages(claude)[0], { instance: "default", mailbox: BOX });
  const b = itemOf([profile(), file("read_email", mail({ parts: [part("text/plain", "첫 줄\n둘째 줄"), part("text/html", "<p>첫 줄</p>")] }), { message_id: ID })]);
  assert.deepEqual({ ...b, fields: { ...b.fields, via: "claude_connector" } }, a);
  assert.deepEqual([b.provenance.external_id, b.actor?.email, b.parent_external_id, b.occurred_at, b.fields?.via], [ID, "daon@example.com", TH, "2026-10-03T01:00:00.000Z", "chatgpt_connector"]);
});
t("P2 본문 고르기", () => {
  const html = part("text/html", "<style>x{}</style><p>안녕&nbsp;<b>하세요</b></p>");
  assert.equal(chatgptMailBody({ mime_type: "multipart/mixed", parts: [html, part("text/plain", "글")] }), "글", "글이 뒤에 있어도 먼저");
  assert.equal(chatgptMailBody({ mime_type: "multipart/mixed", parts: [part("text/plain", "첨부 글", { filename: "a.txt" }), part("text/plain", "첨부 글", { body: { attachment_id: "x" } }),
    { mime_type: "multipart/related", parts: [{ mime_type: "multipart/alternative", parts: [part("text/plain", "진짜"), html] }, part("image/png", null, { filename: "i.png" })] }] }), "진짜", "첨부는 본문이 아니다 · 겹친 조각");
  assert.equal(chatgptMailBody(part("TEXT/PLAIN", null, { body: { base64_url_content: Buffer.from("한글 ~?").toString("base64url") } })), "한글 ~?");
  assert.equal(chatgptMailBody({ mime_type: "multipart/alternative", parts: [part("text/plain", ""), html] }), "안녕 하세요", "빈 글 조각이면 HTML");
  assert.equal(chatgptMailBody({ mime_type: "multipart/mixed", parts: [part("image/png", null)] }), null);
  assert.equal(itemOf([profile(), file("read_email", mail({ parts: [part("image/png", null)] }))]).body, "요약");
});
t("P3 홑 메일 · 머리 없는 메일 · 깊이 상한", () => {
  const b = itemOf([profile(), file("read_email", mail({ mime_type: "text/plain", parts: null, body: { content: "홑", attachment_id: null } }))]);
  assert.equal(b.body, "홑");
  const bare = itemOf([profile(), file("read_email", mail({ headers: null, parts: [part("text/plain", "글")] }, { thread_id: null, label_ids: null, internal_date: null }))]);
  assert.deepEqual([bare.title, bare.actor, bare.body, bare.occurred_at, bare.parent_external_id], [undefined, undefined, "글", undefined, undefined]);
  const nest = (n: number): R => (n ? { mime_type: "multipart/mixed", parts: [nest(n - 1)] } : part("text/plain", "깊다"));
  assert.deepEqual([chatgptMailBody(nest(10)), chatgptMailBody(nest(11))], ["깊다", null]);
});
t("P4 검색 — 빈 쪽은 제 모양 · 다음 쪽 값 · 모양이 다르면 json 이 없다(못 푼 결과)", () => {
  const s = (j: unknown, input: R = {}) => readChatgptCapture(file("search_emails", j, input))!;
  assert.deepEqual(s({ emails: [], next_page_token: null }).json, { threads: [] });
  const c = s({ emails: [{ id: ID, thread_id: TH }], next_page_token: "n" }, { query: "after:1", max_results: 50, next_page_token: "p" });
  assert.deepEqual([c.tool, c.input, c.json], ["search_threads", { query: "after:1", pageToken: "p" }, { threads: [{ id: TH, messages: [{ id: ID }] }], nextPageToken: "n" }]);
  for (const bad of [{ emails: [{ id: ID }, {}], next_page_token: null }, { emails: [{ id: "짧다" }] }, { emails: null }, { messages: [] }, { emails: [], next_page_token: 3 }, { error: "x", emails: [] }, [], "글"]) assert.equal(s(bad).json, null, JSON.stringify(bad));
  for (const bad of [{ id: ID }, { id: "x", payload: {} }, { error: "x", id: ID, payload: {} }]) assert.equal(readChatgptCapture(file("read_email", bad))!.json, null);
});
t("P5 메일함 주소가 없거나 · 못 풀었거나 · 둘이 다르면 메일을 하나도 안 돌려준다 · 남의 메일함이면 단위에 안 들어간다", () => {
  const m = file("read_email", mail({ parts: [part("text/plain", "글")] }));
  const tools = (files: CaptureFile[]) => readChatgptCaptures(files).map((c) => c.tool);
  assert.deepEqual([tools([m]), tools([profile(null), m]), tools([profile(), profile("x@example.com"), m])], [[], ["get_profile"], ["get_profile", "get_profile"]]);
  assert.deepEqual(tools([profile(), profile(" ME@example.com "), m]), ["get_profile", "get_profile", "get_message"]);
  const u: PlannedUnit = { id: 1, app: "gmail", instance: "default", ref: BOX, kind: "mailbox", connector: "Gmail", since: "1", until: "2" };
  const search = file("search_emails", { emails: [{ id: ID, thread_id: TH }], next_page_token: null }, { query: gmailQuery(u) });
  const run = (box: string) => harvestUnits(readChatgptCaptures([profile(box), search, m]), [u], { plannedAt: 3 });
  assert.deepEqual([run(BOX).byUnit.get(1)!.items.length, run(BOX).byUnit.get(1)!.complete], [1, true]);
  assert.deepEqual([run("x@example.com").byUnit.get(1)!.reads, run("x@example.com").stray], [0, 2]);
});
t("P6 제공자가 섞인 원문을 받지 않는다", () => {
  for (const name of ["mcp__claude_ai_Gmail__get_thread", "mcp__codex_apps__slack.read_email", "mcp__codex_apps__gmail.batch_read_email", "mcp__codex_apps__gmail.send_email", "gmail.read_email", ""]) {
    assert.equal(readChatgptCapture({ tool_name: name, tool_input: {}, tool_response: "{}" }), null, name);
  }
  assert.equal(readCapture(file("read_email", {})), null);
});
t("P7 실패한 호출 — 오류 글이 남고 결과로 세지 않는다", () => {
  const [, c] = readChatgptCaptures([profile(), { tool_name: "mcp__codex_apps__gmail.read_email", tool_input: { message_id: ID }, failed: true, error: "404" }]);
  assert.deepEqual([c.error, c.json], ["404", null]);
});
t("P8 NUL 이 든 본문", () => assert.equal(itemOf([profile(), file("read_email", mail({ parts: [part("text/plain", "가\u0000나")] }))]).body, "가나"));
t("P9 슬랙 원문 — 두 꼴이 같은 결과 · 메일함과 상관없이 돌려준다 · 표 밖 도구는 받지 않는다 · 실패는 오류로", () => {
  const slack = (tool: string, response: unknown, input: R = { channel_id: "C0AAAAAAA1" }): CaptureFile => ({ tool_name: `mcp__codex_apps__slack.${tool}`, tool_input: input, tool_response: response });
  const page = { messages: "Channel: #g (C0AAAAAAA1)\n", pagination_info: "There are no more messages available.\n" };
  const asText = readChatgptCapture(slack("slack_read_channel", [{ type: "text", text: JSON.stringify(page) }]))!;
  const asJson = readChatgptCapture(slack("slack_read_channel", JSON.stringify(page)))!;
  assert.deepEqual(asText, asJson);
  assert.deepEqual([asJson.connector, asJson.tool, asJson.provider, asJson.input, asJson.json], ["Slack", "slack_read_channel", "chatgpt", { channel_id: "C0AAAAAAA1" }, page]);
  const mailFile = file("read_email", mail({ parts: [part("text/plain", "글")] }));
  assert.deepEqual(readChatgptCaptures([mailFile, slack("slack_read_channel", JSON.stringify(page))]).map((c) => c.tool), ["slack_read_channel"], "주소를 모르는 메일만 버린다");
  for (const tool of ["slack_send_message", "slack_list_user_conversations", "slack_read_file", "get_profile", "constructor"]) assert.equal(readChatgptCapture(slack(tool, "{}")), null, tool);
  const gone = readChatgptCapture({ ...slack("slack_read_thread", null), failed: true, error: "thread_not_found" })!;
  assert.deepEqual([gone.connector, gone.tool, gone.error], ["Slack", "slack_read_thread", "thread_not_found"]);
});

console.log(`\nchatgpt-parse: ${pass} passed`);
