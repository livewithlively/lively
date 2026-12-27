// 슬랙 글에서 스크럼을 읽는 셈의 서버 쪽(#6081) — 자료 행을 글로 읽는가, 맞출 날을 주인의 날 밖에서만 고르는가. DB · 슬랙 없이 돈다.
//  실행: npm run build && node dist/builtin-apps/agile/server/slack-messages.test.js
//   화면과 함께 쓰는 셈(shared/model.ts — 글 읽기 · 같은 일 알아보기 · 끝냄 · 넘겨 온 날)의 엣지 표 E1~E16 은 scripts/agile-app.test.mjs 의 G 가 잰다.
//
//  엣지 표(행 = 단언 하나 이상)
//   S1  자료 행 → 글: 스레드 답의 날 = 스레드를 연 글의 날(서울 새벽 답도 전날 스레드) · 원본이 없는 행은 fields 로 · 함께 보낸 답은 사람 글 ·
//       봇(리마인더) · 앱 · 입장 알림 · 빈 글 · 파일 · 다른 채널 · 봇으로 적힌 fields 는 뺀다 · 스레드 밖 글은 제 날
//   S2  영업일 — 다음 영업일(목 → 금 · 금 · 토 · 일 → 월) · n 영업일의 첫날(그날이 영업일이면 그날을 하나로 · 주말이면 금요일부터 · 경계 n = 1)
//   Y0  아무것도 적히지 않은 앱에서는 맞출 날이 화면의 가져오기와 같은 줄이다(끝낸 때만 더해진다)
//   Y1  다음 영업일 글의 «직전 영업일 한 일» 이 앞 날의 할 일을 끝냄으로 — 끝낸 때 = 다음 글을 쓴 때 · 맞지 않은 줄은 계획 밖 · 넘겨 온 날 · 원문 표시
//   Y2  주인이 앱에서 적은 날(옮겨 온 표 없음 · 빈 글자 표 · 할 일 없는 날 포함)은 세지 않고 건너뛴다(own) — 그 날의 줄은 다음 날의 넘겨 온 날에만 쓴다
//   Y3  다른 곳(시트 · 이름이 다른 채널)에서 옮겨 온 날은 건너뛴다(other_source) · 같은 채널에서 옮겨 온 날(화면 가져오기의 원문 표시 포함)은 다시 센다
//   Y4  같은 채널에서 옮겨 온 날이라도 그 날 글이 없으면 세지 않는다(그대로 둔다) — 그 날의 줄은 다음 날의 넘겨 온 날에 쓴다
//   Y5  구성원과 이어지지 않은 슬랙 사람 — 기간 안에 스크럼 글을 쓴 사람만 슬랙 id 로 · 한 번씩 · 차례대로 · 글이 없으면 빈 셈
//   Y6  기간 밖(다음 영업일) 글은 적지 않고 끝냄을 맞추는 데만 쓴다
import assert from "node:assert/strict";
import { slackScrumRows, type Line } from "../shared/model.js";
import * as S from "./slack-messages.js";

let pass = 0;
const ok = (name: string): void => { pass++; console.log(`ok  ${name}`); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// ───────────────────────── S1 자료 행 → 글 ─────────────────────────
const TZ = "Asia/Seoul", CH = "C0TEST01";
const tsAt = (iso: string): string => (Date.parse(iso) / 1000).toFixed(6);
{
  const root = tsAt("2026-12-08T01:15:26Z");                                     // 12/8 10:15 KST — 리마인더(봇)가 연 스레드
  const row = (iso: string, raw: Any) => ({ external_id: `${CH}:${tsAt(iso)}`, parent_external_id: `${CH}:${root}`, body_md: raw.text, raw: { ts: tsAt(iso), thread_ts: root, ...raw },
    fields: { container_ref: CH, container_name: "scrum" } });
  const of = (r: Any) => S.slackMsgOfSource(r, CH, TZ);
  const late = of(row("2026-12-08T16:30:00Z", { user: "U0SALES1", text: "오늘 할 일\n• 밤에 단 답" }));   // 12/9 01:30 KST — 12/8 스레드의 답
  assert.deepEqual(late, { ts: tsAt("2026-12-08T16:30:00Z"), thread_ts: root, day: "2026-12-08", written_at: "2026-12-08T16:30:00.000Z", member: null, text: "오늘 할 일\n• 밤에 단 답", slack_user: "U0SALES1" });
  ok("S1 스레드 답의 날은 스레드를 연 글의 날(서울 12/9 새벽 답도 12/8) · 글의 시각 · 스레드 · 글쓴이");
  const bc = of(row("2026-12-08T16:40:00Z", { user: "U0SALES1", subtype: "thread_broadcast", text: "오늘 할 일\n• 채널에도 보낸 답" }));
  const noRaw = of({ external_id: `${CH}:${tsAt("2026-12-08T02:00:00Z")}`, parent_external_id: `${CH}:${root}`, body_md: "오늘 할 일\n• 원본 없는 글", raw: null,
    fields: { ts: tsAt("2026-12-08T02:00:00Z"), thread_ts: root, author_external_id: "U0GROWTH", author_is_bot: false } });
  assert.deepEqual([bc?.day, bc?.slack_user, noRaw?.slack_user, noRaw?.thread_ts, noRaw?.day], ["2026-12-08", "U0SALES1", "U0GROWTH", root, "2026-12-08"]);
  ok("S1 채널에도 함께 보낸 답은 사람 글(스레드의 날) · 원본이 없는 행(fields 만)도 글쓴이 · 스레드를 읽는다");
  const top = of({ external_id: `${CH}:${tsAt("2026-12-08T23:30:00Z")}`, body_md: "오늘 할 일\n• 채널에 바로 쓴 글", raw: { ts: tsAt("2026-12-08T23:30:00Z"), user: "U0SALES1", text: "x" }, fields: {} });
  assert.deepEqual([top?.day, top?.thread_ts, top?.text], ["2026-12-09", tsAt("2026-12-08T23:30:00Z"), "오늘 할 일\n• 채널에 바로 쓴 글"]);
  ok("S1 스레드 밖 글은 제 날(서울 12/9 08:30) · 스레드 = 자기 · 글은 자료의 본문(body_md)");
  const none = [
    of({ external_id: `${CH}:${root}`, body_md: "10:30까지 스크럼 내용을 적어주세요.", raw: { ts: root, bot_id: "B0BOT01", subtype: "bot_message", text: "10:30까지 스크럼 내용을 적어주세요." }, fields: {} }),
    of(row("2026-12-08T02:00:00Z", { user: "U0AGENT1", app_id: "A0APP01", text: "에이전트 스크럼" })),
    of(row("2026-12-08T02:00:00Z", { user: "U0SALES1", subtype: "channel_join", text: "들어왔습니다" })),
    of(row("2026-12-08T02:00:00Z", { user: "U0SALES1", text: "   " })),
    of({ external_id: "file:F0TEST01", body_md: "파일 본문", raw: { id: "F0TEST01", user: "U0SALES1" }, fields: { container_ref: CH } }),
    of({ ...row("2026-12-08T02:00:00Z", { user: "U0SALES1", text: "오늘 할 일\n• 다른 채널" }), external_id: `C0OTHER1:${tsAt("2026-12-08T02:00:00Z")}` }),
    of({ external_id: `${CH}:${tsAt("2026-12-08T02:00:00Z")}`, body_md: "오늘 할 일\n• 봇", raw: null, fields: { ts: tsAt("2026-12-08T02:00:00Z"), author_external_id: "B0BOT01", author_is_bot: true } }),
  ];
  assert.deepEqual(none, [null, null, null, null, null, null, null]);
  ok("S1 봇(리마인더) · 앱 · 입장 알림 · 빈 글 · 파일 · 다른 채널 · 봇으로 적힌 fields 는 글이 아니다");
}

// ───────────────────────── S2 영업일 ─────────────────────────
assert.deepEqual(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"].map(S.nextBusinessDay), ["2026-12-11", "2026-12-14", "2026-12-14", "2026-12-14"]);
assert.deepEqual([S.businessDaysBack("2026-12-10", 10), S.businessDaysBack("2026-12-12", 10), S.businessDaysBack("2026-12-07", 1), S.businessDaysBack("2026-12-13", 1)],
  ["2026-11-27", "2026-11-30", "2026-12-07", "2026-12-11"]);
ok("S2 다음 영업일(목 → 금 · 금 · 토 · 일 → 월) · 열 영업일의 첫날(목요일이면 그날을 하나로 · 토요일이면 금요일부터) · 하루면 그날(일요일이면 금요일)");

// ───────────────────────── Y 맞출 날 ─────────────────────────
const NAME = "scrum";
const post = (prev: string[] | null, today: string[]): string => (prev ? "직전 영업일 한 일\n" + prev.map((x) => " " + x).join("\n") + "\n\n" : "") + "오늘 할 일\n" + today.map((x) => " " + x).join("\n");
const sm = (member: string | null, day: string, ts: number, text: string, thread = ts - 100, user?: string): S.SyncMsg =>
  ({ ts: String(ts), thread_ts: String(thread), day, written_at: new Date(ts * 1000).toISOString(), member, text, slack_user: user ?? (member ? `U-${member}` : "U0STRANGE") });
const iso = (ts: number): string => new Date(ts * 1000).toISOString();
const stored = (owner: string, day: string, imported_from: string | null, plan: Line[]): S.StoredScrum => ({ owner, day, imported_from, plan });
{
  const msgs = [sm("m-sales", "2026-12-07", 1000, post(["[고객] 덱 논의 w/ m-ceo"], ["[고객] 견적서 보내기", "[제품] 로그인 고치기 (w/ m-growth)"])),
    sm("m-sales", "2026-12-08", 2000, post(["견적서 보내기", "고객 전화"], ["로그인 고치기", "계약서 검토"]))];
  const y1 = S.slackSyncPlan(msgs, [], "2026-12-07", "2026-12-08", NAME);
  assert.deepEqual(y1, {
    days: [
      { owner: "m-sales", day: "2026-12-07", plan: [{ body: "[고객] 견적서 보내기", depth: 0, done: true, done_at: iso(2000) }, { body: "[제품] 로그인 고치기 (w/ m-growth)", depth: 0 }],
        extra: [{ body: "고객 전화", depth: 0 }], written_at: iso(1000), ref: "슬랙 #scrum · 스레드 900 · 글 1000" },
      { owner: "m-sales", day: "2026-12-08", plan: [{ body: "로그인 고치기", depth: 0, first_day: "2026-12-07" }, { body: "계약서 검토", depth: 0 }],
        extra: [], written_at: iso(2000), ref: "슬랙 #scrum · 스레드 1900 · 글 2000" },
    ],
    skipped: [], unknown_users: [] });
  ok("Y1 다음 영업일 글의 «직전 영업일 한 일» 이 앞 날의 할 일을 끝냄으로(끝낸 때 = 다음 글을 쓴 때) · 맞지 않은 줄은 계획 밖 · 넘겨 온 날 · 원문 «슬랙 #채널 · 스레드 · 글»");
  //  Y0 — 아무것도 적히지 않은 앱이면 화면의 가져오기와 같은 줄이다(끝낸 때만 더해진다)
  const webRows = slackScrumRows(msgs, () => null, "2026-12-07", "2026-12-08", (p: Any) => S.slackRef(NAME, String(Number(p.ts) - 100), p.ts)).rows;
  const strip = (d: S.SyncDay) => ({ owner: { member: d.owner }, day: d.day, plan: d.plan.map(({ done_at: _x, ...l }) => l), extra: d.extra, ...(d.note_md ? { note_md: d.note_md } : {}), written_at: d.written_at, ref: d.ref });
  assert.ok(webRows.length === 2);
  assert.deepEqual(y1.days.map(strip), webRows);
  ok("Y0 아무것도 적히지 않은 앱에서는 맞출 날이 화면 가져오기(화면 빌드)의 줄과 같다 — 끝낸 때만 더해진다");
  const y6 = S.slackSyncPlan(msgs, [], "2026-12-07", "2026-12-07", NAME);
  assert.deepEqual(y6.days.map((d) => [d.day, d.plan.map((l) => [!!l.done, l.done_at ?? null])]), [["2026-12-07", [[true, iso(2000)], [false, null]]]]);
  ok("Y6 기간 밖(다음 영업일) 글은 적지 않고 끝냄을 맞추는 데만 쓴다");
}
{
  //  Y2 — 12/8 은 주인이 앱에서 적었다. 슬랙 12/8 글은 12/7 의 끝냄을 맞추는 데는 쓰지만 12/8 자체는 세지 않는다.
  const msgs = [sm("m-sales", "2026-12-07", 1000, post(null, ["견적서 보내기"])), sm("m-sales", "2026-12-08", 2000, post(["견적서 보내기"], ["슬랙에만 쓴 줄"])),
    sm("m-sales", "2026-12-09", 3000, post(null, ["앱에서 적은 줄 마무리"]))];
  const y2 = S.slackSyncPlan(msgs, [stored("m-sales", "2026-12-08", null, [{ body: "앱에서 적은 줄", depth: 0, done: false, first_day: "2026-12-03" }])], "2026-12-07", "2026-12-11", NAME);
  assert.deepEqual([y2.days.map((d) => d.day), y2.skipped], [["2026-12-07", "2026-12-09"], [{ owner: "m-sales", day: "2026-12-08", why: "own" }]]);
  assert.ok(!JSON.stringify(y2.days).includes("슬랙에만 쓴 줄"), "주인의 날의 슬랙 글이 어디에도 적히지 않는다");
  assert.deepEqual([y2.days[0].plan[0].done, y2.days[1].plan[0].first_day], [true, "2026-12-03"]);
  ok("Y2 주인이 앱에서 적은 날은 건너뛴다(own) — 앞 날의 끝냄은 그 날 슬랙 글로 맞추고, 다음 날은 주인의 줄에서 처음 계획한 날을 잇는다");
  //  주인이 메모만 적은 날(할 일 줄 없음) · 옮겨 온 표가 빈 글자인 날도 주인의 날이다
  const y2b = S.slackSyncPlan(msgs.slice(0, 2), [stored("m-sales", "2026-12-07", "", [{ body: "x" }]), stored("m-sales", "2026-12-08", null, [])], "2026-12-07", "2026-12-11", NAME);
  assert.deepEqual([y2b.days, y2b.skipped.map((s) => [s.day, s.why])], [[], [["2026-12-07", "own"], ["2026-12-08", "own"]]]);
  ok("Y2 할 일 줄이 없는 주인의 날 · 옮겨 온 표가 빈 글자인 날도 주인의 날이다(own)");
}
{
  const msgs = [sm("m-growth", "2026-12-07", 1000, post(null, ["가"])), sm("m-growth", "2026-12-08", 2100, post(null, ["나"])), sm("m-growth", "2026-12-09", 3000, post(null, ["다"]))];
  const y3 = S.slackSyncPlan(msgs, [stored("m-growth", "2026-12-07", "시트", [{ body: "시트 줄" }]), stored("m-growth", "2026-12-08", "슬랙 #scrum · 글 2100", [{ body: "옛 줄" }]),
    stored("m-growth", "2026-12-09", "슬랙 #scrum-old · 스레드 1 · 글 2", [{ body: "다른 채널 줄" }])], "2026-12-07", "2026-12-11", NAME);
  assert.deepEqual([y3.days.map((d) => [d.day, d.plan.map((l) => l.body)]), y3.skipped],
    [[["2026-12-08", ["나"]]], [{ owner: "m-growth", day: "2026-12-07", why: "other_source" }, { owner: "m-growth", day: "2026-12-09", why: "other_source" }]]);
  ok("Y3 다른 곳(시트 · 이름이 다른 채널)에서 옮겨 온 날은 건너뛴다(other_source) · 같은 채널에서 옮겨 온 날(화면 가져오기의 원문 표시)은 다시 센다");
}
{
  const msgs = [sm("m-growth", "2026-12-11", 5000, post(null, ["보고서 쓰기"]))];
  const y4 = S.slackSyncPlan(msgs, [stored("m-growth", "2026-12-10", "슬랙 #scrum · 스레드 5 · 글 6", [{ body: "보고서 쓰기", depth: 0, done: false }])], "2026-12-07", "2026-12-11", NAME);
  assert.deepEqual([y4.days.map((d) => d.day), y4.days[0].plan[0].first_day, y4.skipped], [["2026-12-11"], "2026-12-10", []]);
  ok("Y4 같은 채널에서 옮겨 온 날이라도 그 날 글이 없으면 세지 않는다 — 그 날의 줄은 다음 날의 넘겨 온 날에 쓴다");
}
{
  const msgs = [sm(null, "2026-12-07", 1000, post(null, ["남의 일"]), 900, "U0ZED"), sm(null, "2026-12-08", 2000, post(null, ["또 남의 일"]), 1900, "U0ZED"),
    sm(null, "2026-12-07", 1100, post(null, ["가"]), 900, "U0ABC"), sm(null, "2026-12-07", 1200, "공지입니다", 900, "U0NOPE"), sm("m-sales", "2026-12-07", 1300, post(null, ["내 일"])),
    sm(null, "2026-12-14", 9000, post(null, ["기간 밖 글"]), 8900, "U0LATER")];
  const y5 = S.slackSyncPlan(msgs, [], "2026-12-07", "2026-12-11", NAME);
  assert.deepEqual([y5.unknown_users, y5.days.map((d) => d.owner)], [["U0ABC", "U0ZED"], ["m-sales"]]);
  assert.deepEqual(S.slackSyncPlan([], [], "2026-12-07", "2026-12-11", NAME), { days: [], skipped: [], unknown_users: [] });
  ok("Y5 구성원과 이어지지 않은 사람 — 기간 안에 스크럼 글을 쓴 사람만 슬랙 id 로 · 한 번씩 · 차례대로(공지만 쓴 사람 · 기간 밖 글만 쓴 사람은 빼고) · 그 글은 적지 않는다 · 글이 없으면 빈 셈");
}

console.log(`\n${pass} passed`);
