#!/usr/bin/env node
// #6518 가져오기의 «맡긴 차례» 를 이 기기에 적고 되살리는 꼴 — apps/builtin/connect/ui/run-store.ts 의 판정 표. 화면에서 실제로 되살아나는지는 connect-hub-runtime RS0~RS9.
//
//  신고(2026-12-17 윤상민): 가져오기에서 연결하다 아직 시작하지 않은 앱이 남았는데, 업데이트 재시작으로 앱이 다시 뜨자 연결 창도 · 창으로 가는 단추도 사라졌다.
//  사양: 페이지가 새로 실려도 차례(남은 앱 · 끝난 앱 · 맡겨 둔 도우미 · 창 모양)는 그대로 되살아난다. 다만 —
//   허용 화면 주소(일회용 state)는 적지 않는다 · 로그인 흐름 · 지금 하는 중의 표시는 적지 않는다 · 남의 것 · 하루 넘은 것 · 꼴이 틀린 것은 되살리지 않는다 ·
//   세션에 닿았는지 모르는 첫 말은 «안 넣음» 으로 되돌린다(막다른 차례를 만들지 않는다).
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   S1   ★ 왕복 — 차례 · 끝난/건너뛴 칸 · 말 · 닫은 창 · 반쯤 된 때 · 코드 저장소 칸의 고르기/나중에(#6498) · 건너뛰기 알림 기억(#6505)을 적고 되살리면 같다 ·
//        한 줄이 말하는 다음 칸은 차례의 그 칸으로 다시 잇는다 · 창 모양도 같다 · 모음은 Set/Map 으로 돌아온다
//   S2   빈 차례(차례 · 말만 맡긴 창 · 세션 모두 없음) → 적지 않는다(null) / 세션만 남아도(창을 닫았는데 도우미가 일하는 중) 적는다
//   S3   ★ 허용 화면 주소는 적지 않는다 — 글에 주소 · state 가 없다 · 되살리면 주소 '' · 받은 때 0(그 칸을 새로 시작하게) · 돌아옴 · 오류 · 바깥 브라우저 · 바꿔 실은 수는 그대로
//   S4   승인 확인 — 되살린 확인의 칸은 차례의 **그 객체**다 · 차례에 없는 열쇠면 확인을 걷는다
//   S5   남의 것(사람 · 호스트가 다름) · 판이 다름 → 되살리지 않는다
//   S6   적은 지 하루(경계) — 하루 직전은 되살리고 하루면 버린다 · 시계가 거꾸로 하루 넘게 간 것도 버린다
//   S7   깨진 값 — JSON 아님 · 모르는 칸 종류 · 같은 열쇠 둘 · 열쇠 목록에 숫자 · 모르는 창 모양 · 차례가 배열 아님 · 빈 값 → 모두 되살리지 않는다(던지지 않는다)
//   S8   ★ 첫 맡기기 도중에 내려감 — 세션이 없고 지금 칸이 세션에 맡기는 칸(앱 · 데이터베이스 · 코드 저장소 · 도우미가 하는 승인)이며 그 칸에 말을 넣었다고 적혀 있다
//        → «안 넣음» 으로 되돌린다 / 바로 연결 · AI 로그인 · 사람이 직접 하는 승인 · 세션이 있음 · 다른 칸에 넣음 · 승인 확인 중 → 그대로
//   S9   말만 맡긴 창(차례 없음 · 창 · 세션) → 되살린다
//   S10  적지 않는 것 — 로그인 흐름(flow · loginQueue) · 다시 맡기는 중(resuming) · 그 까닭(restErr)은 글에 없다
//   S11  차례 칸 수(경계) — 64 칸은 되살리고 65 칸은 버린다
//   S12  ★ RUN 의 칸은 모두 «적어 둔다(HUB_RUN_KEPT)» 나 «적지 않는다(HUB_RUN_NOT_KEPT · 까닭)» 로 갈려 있다 — 새 칸을 더하고 정하지 않으면 빨갛다 ·
//        적어 둔다는 칸은 RUN 에 정말 있고 packHubRun 이 정말 쓴다(목록이 거짓말하지 않는다)
//   S13  ★ (#6531) 계정을 차례에서 고르는 칸(askVia)과 고른 계정의 칸(via · 줄의 열쇠)이 왕복한다 · 묻던 중 내려갔으면(세션 없음) 다시 묻는다(sent 되돌림) ·
//        askVia 가 참/거짓이 아니면 통째로 버린다
//  빨강 증명: 고치기 전 나무(SRC_ROOT)에는 이 모듈이 없어 전 행이 빨갛다 · 가드마다 한 줄씩 깬 변이로 행을 짚는다(머지 기록 #6518).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const FILE = path.join(ROOT, "apps/builtin/connect/ui/run-store.ts");
let M = null;
if (existsSync(FILE)) {
  const code = buildSync({ entryPoints: [FILE], bundle: true, format: "esm", write: false, platform: "neutral", logLevel: "silent" }).outputFiles[0].text;
  M = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { assert.ok(M, "apps/builtin/connect/ui/run-store.ts 가 없다 — 차례를 적어 두는 자리가 없다(페이지가 새로 실리면 차례가 사라진다)"); fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const DAY = 24 * 60 * 60_000;
const WHO = "lively-46e3.app.lvly.io:sangmin-yoon";
const SLACK = { key: "app:slack", kind: "app", label: "슬랙", icon: "slack" };
const NOTION = { key: "app:notion", kind: "app", label: "노션", icon: "notion" };
const CLICKUP = { key: "app:clickup", kind: "app", label: "클릭업", icon: "clickup" };
const GOOGLE_VIA = { key: "app:google:claude", kind: "app", label: "구글", icon: "google", ai: "claude", via: { provider: "claude", tileKey: "app:google" } };
const LOGIN = { key: "login:claude", kind: "login", label: "Claude", icon: "claude", pc: true };
const SEAT = { key: "seat:claude", kind: "seat", label: "Claude", icon: "claude" };
const DIRECT = { key: "app:linear", kind: "app", label: "리니어", icon: "linear", way: "direct" };
const DB = { key: "db:postgres", kind: "db", label: "PostgreSQL", icon: "postgres" };
const GIT = { key: "code:github", kind: "git", label: "깃허브", icon: "github" };
/** 화면이 든 차례 — apps/builtin/connect/ui/app.ts 의 RUN 과 같은 꼴(적어 두는 칸 + 적지 않는 칸). */
const live = (o = {}) => ({
  sessionId: "box-1", plan: [{ ...SLACK }, { ...NOTION }, { ...CLICKUP }], done: new Set(), skipped: new Set(), sent: "app:slack", sentAt: NOW - 30_000, note: "",
  turned: new Set(), halfAt: new Map(), direct: null, closed: null, talk: false, say: null, what: "", own: false, said: null, seen: null, from: null, shut: null,
  later: new Set(), loginRun: "", manualSeat: null, relogged: new Set(), approvalCheck: null, previousError: undefined,
  codeWait: new Set(), codePicked: new Set(), codeLater: new Set(), codeOpened: new Set(),
  handed: new Set(), told: new Set(), noteOf: null,
  //  적지 않는 칸 — 있어도 글에 실리면 안 된다(S10)
  flow: null, loginQueue: [], resuming: undefined, restErr: "",
  ...o,
});
const pack = (r, view = "open", who = WHO, now = NOW) => M.packHubRun(r, { who, view, now });
const text = (r, view, who, now) => { const s = pack(r, view, who, now); return s ? JSON.stringify(s) : null; };
const back = (raw, who = WHO, now = NOW) => M.unpackHubRun(raw, { who, now });
/** 되살린 차례를 비교할 꼴로 — Set/Map 은 정렬한 배열로. */
const flat = (r) => ({ ...r, done: [...r.done].sort(), skipped: [...r.skipped].sort(), turned: [...r.turned].sort(), later: [...r.later].sort(), relogged: [...r.relogged].sort(), halfAt: [...r.halfAt.entries()],
  codeWait: [...r.codeWait].sort(), codePicked: [...r.codePicked].sort(), codeLater: [...r.codeLater].sort(), codeOpened: [...r.codeOpened].sort(),
  handed: [...r.handed].sort(), told: [...r.told].sort() });

t("S1 ★ 왕복 — 차례 · 끝난/건너뛴 칸 · 말 · 닫은 창 · 반쯤 된 때가 그대로 · 창 모양도 · 모음은 Set/Map", () => {
  const said = { text: "슬랙 로그인 화면을 열었어요. 로그인해 주세요.", at: "2026-12-17T08:59:00.000Z", waiting: true };
  const r = live({
    plan: [{ ...NOTION }, { ...SLACK }, { ...CLICKUP }, { ...GOOGLE_VIA }], done: new Set(["app:notion"]), skipped: new Set(["app:clickup"]), sent: "app:slack", note: "노션 연결 끝 · 다음은 슬랙",
    turned: new Set(["app:slack"]), halfAt: new Map([["app:slack", NOW - 5000]]), closed: "box-0", say: "라이블리 liv-connect 스킬로 슬랙 연결해 줘.", what: "슬랙 연결", own: true,
    said, seen: "box-1", from: "box-0", shut: { sid: "box-0", hand: true }, later: new Set(["app:google:claude"]), loginRun: "login:claude", manualSeat: "seat:codex",
    relogged: new Set(["claude"]), previousError: "2026-12-17T08:58:00.000Z",
    //  (#6498) 코드 저장소 칸 — 깃허브는 고르기를 기다리고(창을 한 번 열었다) · 깃랩은 [나중에 고르기]
    codeWait: new Set(["code:github"]), codePicked: new Set(), codeLater: new Set(["code:gitlab"]), codeOpened: new Set(["code:github"]),
    //  (#6505) 노션 · 클릭업은 도우미에게 맡겼고 · 클릭업은 건너뛰었다고 알렸다 · 한 줄은 «노션 연결 끝 · 다음은 슬랙»
    handed: new Set(["app:notion", "app:clickup", "app:slack"]), told: new Set(["app:clickup"]),
  });
  r.noteOf = { key: "app:notion", next: r.plan[1] };
  for (const view of ["open", "mini", null]) {
    const got = back(text(r, view));
    assert.ok(got, `창 모양 ${view} — 되살리지 못했다`);
    assert.equal(got.view, view, "창 모양이 바뀌었다");
  }
  const got = back(text(r, "open")).run;
  for (const k of ["done", "skipped", "turned", "later", "relogged", "codeWait", "codePicked", "codeLater", "codeOpened", "handed", "told"]) assert.ok(got[k] instanceof Set, `${k} 가 Set 이 아니다`);
  assert.equal(got.noteOf.next, got.plan[1], "★ 한 줄이 말하는 다음 칸이 차례의 그 칸으로 이어지지 않았다");
  assert.ok(got.halfAt instanceof Map, "반쯤 된 때가 Map 이 아니다");
  assert.deepEqual(flat(got), flat({
    sessionId: "box-1", plan: r.plan, done: r.done, skipped: r.skipped, sent: "app:slack", sentAt: NOW - 30_000, note: "노션 연결 끝 · 다음은 슬랙",
    turned: r.turned, halfAt: r.halfAt, direct: null, closed: "box-0", talk: false, say: r.say, what: "슬랙 연결", own: true, said, seen: "box-1", from: "box-0",
    shut: { sid: "box-0", hand: true }, later: r.later, loginRun: "login:claude", manualSeat: "seat:codex", relogged: r.relogged, approvalCheck: null, previousError: "2026-12-17T08:58:00.000Z",
    codeWait: r.codeWait, codePicked: r.codePicked, codeLater: r.codeLater, codeOpened: r.codeOpened,
    handed: r.handed, told: r.told, noteOf: { key: "app:notion", next: got.plan[1] },
  }), "★ 되살린 차례가 적은 차례와 다르다(코드 저장소 칸의 고르기 · 나중에 · 건너뛰기 알림 기억도 포함)");
  //  되살린 값을 고쳐도 적어 둔 원본(화면의 RUN)이 바뀌지 않는다 — 적을 때 칸을 베꼈다.
  const s = pack(r); s.run.plan[0].label = "바뀜"; assert.equal(r.plan[0].label, "노션", "적은 꼴이 화면의 차례 칸을 그대로 쥐고 있다");
});

t("S2 빈 차례는 적지 않는다(null) / 세션만 남아도 적는다", () => {
  assert.equal(pack(live({ sessionId: null, plan: [], sent: null })), null, "차례도 창도 세션도 없는데 적었다");
  assert.equal(M.hubRunEmpty(live({ sessionId: null, plan: [], sent: null })), true);
  const only = live({ plan: [], sent: null, say: "라이블리 liv-connect 스킬로 지라 연결해 줘.", own: true, shut: { sid: "box-1", hand: false } });
  assert.ok(pack(only), "창을 닫았는데 일하는 도우미의 기억(세션 · 맡긴 말)을 적지 않았다");
  assert.deepEqual([back(text(only)).run.sessionId, back(text(only)).run.say], ["box-1", only.say]);
});

t("S3 ★ 허용 화면 주소는 적지 않는다 — 되살리면 주소 '' · 받은 때 0 · 나머지는 그대로", () => {
  const url = "https://slack.com/oauth/v2/authorize?client_id=1.2&state=ONE-TIME-STATE-abc123";
  const base = live({ plan: [{ ...DIRECT }, { ...SLACK }], sessionId: null, sent: "app:linear" });
  const raw = text({ ...base, direct: { key: "app:linear", url, back: false, err: "", backAt: 0, at: NOW - 1000 } });
  assert.ok(!raw.includes("slack.com/oauth") && !raw.includes("ONE-TIME-STATE"), "★ 일회용 허용 주소(state)를 저장소에 적었다");
  assert.deepEqual(back(raw).run.direct, { key: "app:linear", url: "", back: false, err: "", backAt: 0, at: 0 }, "주소 없는 자리로 되살리지 않았다(그 칸을 새로 시작할 수 없다)");
  const backed = back(text({ ...base, direct: { key: "app:linear", url, back: true, err: "", backAt: NOW - 2000, at: NOW - 9000, external: true, swaps: 2 } })).run.direct;
  assert.deepEqual(backed, { key: "app:linear", url: "", back: true, err: "", backAt: NOW - 2000, at: 0, external: true, swaps: 2 }, "돌아옴 · 돌아온 때 · 바깥 브라우저 · 바꿔 실은 수를 잃었다");
  assert.equal(back(text({ ...base, direct: { key: "app:linear", url, back: false, err: "막혔어요", backAt: 0, at: NOW } })).run.direct.err, "막혔어요");
});

t("S4 승인 확인 — 되살린 칸은 차례의 그 객체 · 차례에 없는 열쇠면 걷는다", () => {
  const plan = [{ ...LOGIN }, { ...SEAT }, { ...GOOGLE_VIA }];
  const r = live({ plan, done: new Set(["login:claude"]), approvalCheck: { item: plan[0], failed: true }, sent: "login:claude", sessionId: null });
  const got = back(text(r)).run;
  assert.ok(got.approvalCheck, "확인하던 칸을 잃었다");
  assert.equal(got.approvalCheck.item, got.plan[0], "★ 확인의 칸이 차례의 칸과 다른 객체다(화면이 칸을 객체로 견준다)");
  assert.equal(got.approvalCheck.failed, true);
  const raw = JSON.parse(text(r)); raw.run.check.key = "login:codex";
  assert.equal(back(JSON.stringify(raw)).run.approvalCheck, null, "차례에 없는 칸의 확인을 되살렸다");
});

t("S5 남의 것 · 판이 다름 → 되살리지 않는다", () => {
  const raw = text(live());
  assert.ok(back(raw), "시험 전제 — 같은 사람이면 되살린다");
  assert.equal(back(raw, "lively-46e3.app.lvly.io:wonjoon-jang"), null, "★ 같은 기기의 다른 사람에게 차례를 되살렸다");
  assert.equal(back(raw, "other.app.lvly.io:sangmin-yoon"), null, "다른 호스트(워크스페이스)에 되살렸다");
  const v2 = JSON.parse(raw); v2.v = M.HUB_RUN_V + 1;
  assert.equal(back(JSON.stringify(v2)), null, "판이 다른 꼴을 되살렸다");
});

t("S6 적은 지 하루(경계) — 직전은 되살리고 하루면 버린다 · 거꾸로 간 시계도", () => {
  assert.equal(M.HUB_RUN_KEEP_MS, DAY);
  const raw = text(live(), "open", WHO, NOW);
  assert.ok(back(raw, WHO, NOW + DAY - 1), "하루가 안 됐는데 버렸다");
  assert.equal(back(raw, WHO, NOW + DAY), null, "하루 지난 차례를 되살렸다");
  assert.ok(back(raw, WHO, NOW - 60_000), "시계가 조금 거꾸로 갔을 뿐인데 버렸다");
  assert.equal(back(raw, WHO, NOW - DAY), null, "시계가 하루 넘게 거꾸로 갔는데 되살렸다");
});

t("S7 깨진 값 — 모두 되살리지 않는다(던지지 않는다)", () => {
  const good = JSON.parse(text(live()));
  const bad = (fn) => { const x = structuredClone(good); fn(x); return JSON.stringify(x); };
  const cases = {
    "빈 값": "", "null": null, "JSON 아님": "{차례", "배열": "[]",
    "모르는 칸 종류": bad((x) => { x.run.plan[1].kind = "folder"; }),
    "같은 열쇠 둘": bad((x) => { x.run.plan[2].key = "app:slack"; }),
    "열쇠 목록에 숫자": bad((x) => { x.run.done = ["app:slack", 3]; }),
    "코드 저장소 목록이 없음(옛 꼴)": bad((x) => { delete x.run.codeLater; }),
    "알린 칸 목록이 없음(옛 꼴)": bad((x) => { delete x.run.told; }),
    "한 줄이 말하는 칸의 꼴이 틀림": bad((x) => { x.run.noteOf = { key: "", next: null }; }),
    "모르는 창 모양": bad((x) => { x.view = "full"; }),
    "차례가 배열 아님": bad((x) => { x.run.plan = { 0: SLACK }; }),
    "칸 이름 없음": bad((x) => { delete x.run.plan[0].label; }),
    "모르는 AI 길": bad((x) => { x.run.plan[0].via = { provider: "gemini", tileKey: "app:slack" }; }),
    "말의 꼴이 틀림": bad((x) => { x.run.said = { text: 3 }; }),
    "닫은 창의 꼴이 틀림": bad((x) => { x.run.shut = { sid: "", hand: true }; }),
    "반쯤 된 때가 숫자 아님": bad((x) => { x.run.halfAt = [["app:slack", "어제"]]; }),
    "맡긴 때가 숫자 아님": bad((x) => { x.run.sentAt = "방금"; }),
  };
  for (const [name, raw] of Object.entries(cases)) {
    let got;
    assert.doesNotThrow(() => { got = back(raw); }, `${name} — 던졌다(가져오기 화면이 죽는다)`);
    assert.equal(got, null, `${name} — 꼴이 틀린 차례를 되살렸다`);
  }
});

t("S8 ★ 첫 맡기기 도중에 내려감 — 세션에 닿았는지 모르는 첫 말은 «안 넣음» 으로 / 세션 없이 도는 칸 · 세션이 있음 · 확인 중은 그대로", () => {
  const sentOf = (o) => back(text(live({ sessionId: null, ...o }))).run.sent;
  //  세션에 맡기는 칸 — 앱 · 데이터베이스 · 코드 저장소 · 도우미가 하는 승인 · AI 계정 길의 앱
  assert.equal(sentOf({ plan: [{ ...SLACK }, { ...NOTION }], sent: "app:slack" }), null, "★ 첫 말이 닿았는지 모르는데 «넣음» 으로 두었다(다시 맡기지도 · 넘어가지도 못한다)");
  assert.equal(sentOf({ plan: [{ ...DB }], sent: "db:postgres" }), null);
  assert.equal(sentOf({ plan: [{ ...GIT }], sent: "code:github" }), null);
  assert.equal(sentOf({ plan: [{ ...GOOGLE_VIA }], sent: "app:google:claude" }), null);
  assert.equal(sentOf({ plan: [{ ...SEAT }, { ...SLACK }], sent: "seat:claude" }), null, "도우미가 하는 승인도 세션에 맡긴다");
  //  앞 칸이 끝났고 지금 칸에 넣었다 — 지금 칸 기준
  assert.equal(sentOf({ plan: [{ ...DIRECT }, { ...SLACK }], done: new Set(["app:linear"]), sent: "app:slack" }), null, "앞 칸(바로 연결)이 끝난 뒤의 첫 AI 칸");
  //  그대로 두는 때
  assert.equal(sentOf({ plan: [{ ...DIRECT }, { ...SLACK }], sent: "app:linear" }), "app:linear", "바로 연결은 세션 없이 돈다(그 칸은 허용 화면 자리가 새로 시작한다)");
  assert.equal(sentOf({ plan: [{ ...LOGIN }, { ...GOOGLE_VIA }], sent: "login:claude" }), "login:claude", "AI 로그인은 세션 없이 돈다");
  assert.equal(sentOf({ plan: [{ ...SEAT }], sent: "seat:claude", manualSeat: "seat:claude" }), "seat:claude", "사람이 직접 하는 승인은 세션 없이 돈다");
  assert.equal(sentOf({ plan: [{ ...SLACK }, { ...NOTION }], sent: "app:notion" }), "app:notion", "지금 칸이 아닌 칸의 말은 건드리지 않는다");
  assert.equal(sentOf({ plan: [{ ...SLACK }, { ...NOTION }], sent: "" }), "", "«다시 맡겨야 한다»(빈 글)를 바꿨다");
  assert.equal(back(text(live({ plan: [{ ...SLACK }], sent: "app:slack" }))).run.sent, "app:slack", "★ 세션이 있는데 말을 «안 넣음» 으로 바꿨다(같은 지시가 두 번 간다)");
  const plan = [{ ...LOGIN }, { ...SLACK }];
  assert.equal(back(text(live({ sessionId: null, plan, done: new Set(["login:claude"]), approvalCheck: { item: plan[0], failed: false }, sent: "login:claude" }))).run.sent, "login:claude", "승인 확인 중인 칸");
});

t("S9 말만 맡긴 창(차례 없음 · 창 · 세션) → 되살린다", () => {
  const r = live({ plan: [], sent: null, talk: true, say: "라이블리 liv-connect 스킬로 구글을 ChatGPT 로 연결해 줘.", what: "구글을 ChatGPT 로 연결", own: true });
  const got = back(text(r, "open"));
  assert.ok(got, "말만 맡긴 창을 버렸다");
  assert.deepEqual([got.view, got.run.talk, got.run.sessionId, got.run.say, got.run.own, got.run.plan], ["open", true, "box-1", r.say, true, []]);
});

t("S10 적지 않는 것 — 로그인 흐름 · 다시 맡기는 중 · 그 까닭", () => {
  const r = live({ flow: { ai: "claude", back: "#/p/7", why: "soon", ends: "2026-12-20" }, loginQueue: [{ ai: "codex", back: null }], resuming: new Set([() => {}]), restErr: "도우미를 다시 부르지 못했어요" });
  const raw = text(r);
  for (const word of ["flow", "loginQueue", "resuming", "restErr", "#/p/7", "도우미를 다시 부르지 못했어요"]) assert.ok(!raw.includes(word), `${word} 를 적었다`);
  const got = back(raw).run;
  for (const k of ["flow", "loginQueue", "resuming", "restErr"]) assert.ok(!(k in got), `되살린 값에 ${k} 가 있다(화면의 값을 덮는다)`);
});

t("S11 차례 칸 수(경계) — 64 칸은 되살리고 65 칸은 버린다", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ key: "app:a" + i, kind: "app", label: "앱" + i, icon: "a" + i }));
  assert.ok(back(text(live({ plan: many(64), sent: "app:a0" }))), "64 칸 차례를 버렸다");
  assert.equal(back(text(live({ plan: many(65), sent: "app:a0" }))), null, "65 칸 차례를 되살렸다");
});

/** apps/builtin/connect/ui/app.ts 의 `const RUN: { … } =` 형의 맨 위 칸 이름 — 주석을 걷고, 괄호 깊이 0 의 «이름:» 만(속 칸 · 화살표 형은 건너뛴다). */
function runKeysOf(src) {
  const head = "const RUN: {", at = src.indexOf(head);
  if (at < 0) return [];
  const end = src.indexOf("} =", at);
  const body = src.slice(at + head.length, end).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  const keys = []; let depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body.startsWith("=>", i)) { i++; continue; }
    const ch = body[i];
    if ("{([<".includes(ch)) { depth++; continue; }
    if ("})]>".includes(ch)) { depth--; continue; }
    if (depth !== 0 || (i > 0 && !/[\s;]/.test(body[i - 1]))) continue;
    const m = /^([A-Za-z_]\w*)\??\s*:/.exec(body.slice(i));
    if (m) { keys.push(m[1]); i += m[0].length - 1; }
  }
  return keys;
}
t("S12 ★ RUN 의 칸은 모두 적어 둔다/적지 않는다로 갈려 있다 · 적어 둔다는 칸은 RUN 에 있고 packHubRun 이 쓴다", () => {
  const keys = runKeysOf(readFileSync(path.join(ROOT, "apps/builtin/connect/ui/app.ts"), "utf8"));
  assert.ok(keys.length >= 25 && keys.includes("plan") && keys.includes("sessionId") && keys.includes("approvalCheck"), `시험 전제 — RUN 의 칸을 읽지 못했다(${keys.join(",")})`);
  const kept = new Set(M.HUB_RUN_KEPT), notKept = new Set(Object.keys(M.HUB_RUN_NOT_KEPT));
  const loose = keys.filter((k) => !kept.has(k) && !notKept.has(k));
  assert.deepEqual(loose, [], `★ RUN 에 새 칸 ${loose.join(" · ")} 이 생겼는데 페이지가 새로 실려도 남아야 하는지 정하지 않았다 — apps/builtin/connect/ui/run-store.ts 의 HUB_RUN_KEPT(그리고 HubRunLive · packHubRun · unpackHubRun) 나 HUB_RUN_NOT_KEPT(까닭)에 넣어라`);
  assert.deepEqual([...kept].filter((k) => notKept.has(k)), [], "한 칸이 두 목록에 다 있다");
  assert.deepEqual([...kept].filter((k) => !keys.includes(k)), [], "적어 둔다는 칸이 RUN 에 없다(이름이 바뀌었다)");
  for (const [k, why] of Object.entries(M.HUB_RUN_NOT_KEPT)) assert.ok(typeof why === "string" && why.length > 5, `${k} — 적지 않는 까닭이 비었다`);
  //  목록이 거짓말하지 않는다 — packHubRun 이 실제로 쓰는 칸과 같다(승인 확인은 check 로 적는다).
  const wrote = Object.keys(M.packHubRun(live(), { who: WHO, view: "open", now: NOW }).run).map((k) => (k === "check" ? "approvalCheck" : k)).sort();
  assert.deepEqual(wrote, [...kept].sort(), "HUB_RUN_KEPT 와 packHubRun 이 쓰는 칸이 다르다");
});

//  (#6531) 아웃룩 · 원드라이브(연결 전용 앱) — 계정을 그 앱의 차례에서 묻는 칸과, 고른 뒤의 칸(열쇠는 줄의 열쇠 · via 로 계정)
const OUTLOOK_ASK = { key: "app:outlook", kind: "app", label: "아웃룩", icon: "outlook", connectionOnly: true, askVia: true };
const ONEDRIVE_VIA = { key: "app:onedrive", kind: "app", label: "원드라이브", icon: "onedrive", connectionOnly: true, ai: "codex", via: { provider: "chatgpt", tileKey: "app:onedrive" } };
t("S13 ★ (#6531) 계정 고르기 칸 · 고른 계정의 칸이 왕복한다 · 묻던 중 내려갔으면 다시 묻는다 · 꼴이 틀리면 버린다", () => {
  const r = live({ plan: [{ ...SLACK }, { ...OUTLOOK_ASK }, { ...ONEDRIVE_VIA }], done: new Set(["app:slack"]), sent: "app:outlook" });
  const got = back(text(r)).run;
  assert.deepEqual(got.plan, r.plan, "★ 계정 고르기 표시나 고른 계정이 되살린 차례에서 빠졌다");
  assert.equal(got.sent, "app:outlook", "세션이 있으면 묻던 칸은 그대로 묻는 중이다");
  //  세션이 서기 전에(아웃룩만 골라 묻던 중) 페이지가 내려갔다 — 그 칸은 «아직 안 물음» 으로 돌아가 다시 물음이 선다(막다른 차례가 아니다)
  const solo = back(text(live({ sessionId: null, plan: [{ ...OUTLOOK_ASK }], sent: "app:outlook" }))).run;
  assert.equal(solo.sent, null, "★ 묻던 칸이 «이미 넣은 칸» 으로 남아 물음이 다시 서지 않는다");
  assert.equal(solo.plan[0].askVia, true);
  //  askVia 가 참/거짓이 아니다 — 손댄 값이다
  const raw = JSON.parse(text(r)); raw.run.plan[1].askVia = "yes";
  assert.equal(back(JSON.stringify(raw)), null, "꼴이 틀린 계정 고르기 표시를 되살렸다");
});
t("S13b ★ Lively 앱 칸의 표시(ownRoute)가 왕복한다 · 꼴이 틀리면 버린다", () => {
  const r = live({ sessionId: null, plan: [{ ...SLACK, ownRoute: true }], sent: null });
  assert.deepEqual(back(text(r)).run.plan, r.plan);
  const raw = JSON.parse(text(r)); raw.run.plan[0].ownRoute = "yes"; assert.equal(back(JSON.stringify(raw)), null);
});
t("S13c ★ 없앤 칸(AI 계정에 슬랙 연결)에 멈춰 있던 차례는 그 칸만 빼고 되살린다 — 다음 칸부터 다시 시작한다", () => {
  const LINK = { key: "ailink:slack", kind: "app", label: "Claude에 슬랙 연결", icon: "slack", way: "direct", aiLink: true, ai: "claude" };
  const AGENT = { key: "agent:slack", kind: "agent", label: "슬랙 AI 팀원", icon: "slack" };
  const plan = [{ ...LOGIN, pc: false }, LINK, { ...SLACK, ownRoute: true }, AGENT];
  const at = back(text(live({ sessionId: null, plan, done: new Set(["login:claude"]), sent: "ailink:slack" })));
  assert.ok(at, "★ 옛 판에서 적은 차례를 통째로 버렸다");
  assert.deepEqual(at.run.plan, [plan[0], plan[2], plan[3]]); assert.equal(at.run.sent, null, "★ 없는 칸을 «맡긴 칸» 으로 기억한다"); assert.ok(at.run.done.has("login:claude"));
  const past = back(text(live({ sessionId: null, plan, done: new Set(["login:claude", "ailink:slack"]), sent: "app:slack" })));
  assert.deepEqual(past.run.plan.map((x) => x.key), ["login:claude", "app:slack", "agent:slack"]);
});
t("S14 ★ (#6584) 팀 랜딩 온보딩의 «슬랙 AI 팀원» 칸이 왕복한다 — 페이지를 다시 실어도 차례에서 빠지지 않는다 · 모르는 칸 종류는 여전히 버린다", () => {
  const AGENT = { key: "agent:slack", kind: "agent", label: "슬랙 AI 팀원", icon: "slack" };
  const r = live({ plan: [{ ...LOGIN, pc: false }, { ...SLACK }, { ...AGENT }], done: new Set(["login:claude", "app:slack"]), sent: "agent:slack" });
  const got = back(text(r));
  assert.ok(got, "★ AI 팀원 칸이 든 차례를 통째로 버렸다(칸 종류를 모른다)");
  assert.deepEqual(got.run.plan, r.plan); assert.equal(got.run.sent, "agent:slack");
  const raw = JSON.parse(text(r)); raw.run.plan[2].kind = "agents";
  assert.equal(back(JSON.stringify(raw)), null, "모르는 칸 종류를 되살렸다");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
