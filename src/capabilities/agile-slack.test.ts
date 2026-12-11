// 스크럼 «슬랙에서 가져오기» 의 서버 쪽(#5918) — 슬랙 글을 고르고 날을 가르는 셈을 DB · 슬랙 없이 잰다.
//  실행: npm run build && node dist/capabilities/agile-slack.test.js
//
//  엣지 표
//   L1 사람이 쓴 글만 — 봇 · 앱(리마인더 · 에이전트) · 입장 같은 subtype · 빈 글은 뺀다(스레드에 함께 보낸 글 thread_broadcast 는 사람 글)
//   L2 답글의 날 = 스레드를 연 글의 날 — 그날 스크럼 스레드에 다음 날 새벽 단 답도 그날 스크럼이다
//   L3 같은 글은 한 번 — 스레드를 연 글은 스레드 답 목록 맨 앞에도 오고, 채널에도 함께 보낸 답(thread_broadcast)은 채널 목록에도 온다(스레드의 날로 한 번)
//   L4 경계 — from · to 날은 들고 그 밖(시간대 여유로 더 읽은 글)은 뺀다
//   L5 시간대 — 글의 날은 워크스페이스 시간대로 가른다(UTC 로 가르면 아침 9시 전 글이 전날이 된다)
//   L6 배선 — 등록부에 REST GET /api/ui/record/scrum/slack 로만(세션 도구 목록에는 없다) · 읽기(mutates false)
import assert from "node:assert/strict";
import { collectMessages, dayOfTs, isPersonMessage } from "./agile-slack.js";
import { registry } from "./index.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };
const TZ = "Asia/Seoul";
//  2026-12-08 10:15:26 KST = 01:15:26Z
const ts = (iso: string): string => (Date.parse(iso) / 1000).toFixed(6);
const person = (t: string, text: string, extra: Record<string, unknown> = {}) => ({ ts: ts(t), user: "U1", text, ...extra });

// L1
assert.deepEqual([
  isPersonMessage(person("2026-12-08T01:00:00Z", "오늘 할 일\n• 가")),
  isPersonMessage({ ts: "1", user: "U2", bot_id: "B1", text: "10:30까지 스크럼 내용을 적어주세요." }),
  isPersonMessage({ ts: "1", user: "U3", app_id: "A1", text: "라온 스크럼" }),
  isPersonMessage({ ts: "1", user: "U1", subtype: "channel_join", text: "들어왔습니다" }),
  isPersonMessage({ ts: "1", user: "U1", subtype: "thread_broadcast", text: "오늘 할 일\n• 가" }),
  isPersonMessage({ ts: "1", user: "U1", text: "   " }),
  isPersonMessage({ ts: "1", text: "사람 없음" }),
], [true, false, false, false, true, false, false]);
ok("L1 사람이 쓴 글만 — 봇 · 앱 · 입장 알림 · 빈 글 · 사람 없는 글은 빼고, 스레드에 함께 보낸 글은 사람 글");

// L2 · L3 · L4
const parent = { ts: ts("2026-12-08T01:15:26Z"), bot_id: "B1", text: "10:30까지 스크럼 내용을 적어주세요.", reply_count: 3 };
const late = person("2026-12-08T16:30:00Z", "오늘 할 일\n• 밤에 단 답");          // 12/9 01:30 KST — 12/8 스레드의 답
const onTime = person("2026-12-08T08:42:50Z", "오늘 할 일\n• 그날 답");
const top2 = person("2026-12-09T02:00:00Z", "오늘 할 일\n• 채널에 바로 쓴 글");
const before = person("2026-12-06T20:00:00Z", "오늘 할 일\n• 범위 앞");             // 12/7 05:00 KST
const threads = new Map([[parent.ts, [parent, onTime, late]]]);
const got = collectMessages([top2, parent, before], threads, TZ, "2026-12-08", "2026-12-09");
assert.deepEqual(got.map((m) => [m.day, m.text.split("• ")[1], m.in_thread]), [["2026-12-08", "그날 답", true], ["2026-12-08", "밤에 단 답", true], ["2026-12-09", "채널에 바로 쓴 글", false]]);
ok("L2 답글의 날은 스레드를 연 글의 날(12/9 새벽 답도 12/8) · 채널 글은 제 날");
const bc = person("2026-12-08T16:40:00Z", "오늘 할 일\n• 채널에도 보낸 답", { subtype: "thread_broadcast", thread_ts: parent.ts });   // 12/9 01:40 KST
const dup = collectMessages([bc, top2, parent], new Map([[parent.ts, [parent, onTime, bc]], [top2.ts, [top2, person("2026-12-09T03:00:00Z", "오늘 할 일\n• 답")]]]), TZ, "2026-12-08", "2026-12-09");
assert.deepEqual(dup.map((m) => [m.day, m.text.split("• ")[1]]), [["2026-12-08", "그날 답"], ["2026-12-08", "채널에도 보낸 답"], ["2026-12-09", "채널에 바로 쓴 글"], ["2026-12-09", "답"]]);
ok("L3 스레드를 연 글 · 채널에도 함께 보낸 답은 한 번만 — 함께 보낸 답은 스레드의 날(12/8)로");
assert.ok(!got.some((m) => m.text.includes("범위 앞")));
assert.deepEqual(collectMessages([before], new Map(), TZ, "2026-12-07", "2026-12-07").map((m) => m.day), ["2026-12-07"]);
ok("L4 경계 — to 다음 · from 앞 글은 빼고 그 날(12/7 05:00 KST) 글은 든다");

// L5
assert.deepEqual([dayOfTs(ts("2026-12-07T20:00:00Z"), TZ), dayOfTs(ts("2026-12-07T20:00:00Z"), "UTC")], ["2026-12-08", "2026-12-07"]);
ok("L5 날은 워크스페이스 시간대로 — 서울 새벽 5시 글은 서울의 그날(UTC 로는 전날)");

// L6
const cap = registry.get("scrum_slack_read");
assert.ok(cap, "등록부에 있다");
assert.equal(cap!.expose.mcp, false);
assert.deepEqual(cap!.expose.rest && cap!.expose.rest.map((r) => [r.method, r.paths]), [["GET", ["/api/ui/record/scrum/slack"]]]);
assert.equal(cap!.mutates, false);
ok("L6 등록부에 REST GET /api/ui/record/scrum/slack 로만 · 읽기");

console.log(`\n${pass} passed`);
