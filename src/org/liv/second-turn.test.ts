// 리브 2턴 — 판정·프롬프트 엣지 표(scratchpad/spec-second-turn.md) 행마다 한 검사.
import test from "node:test";
import assert from "node:assert/strict";
import {
  decideSecondTurn, buildSecondTurnPrompt, sentMark, turnGroupInputs, SECOND_TURN_MAX_WAIT_MS, TURN1_DELIVERY_TTL_MS, CONNECT_FLOW_MAX_WAIT_MS, UPLOAD_MAX_WAIT_MS, CONNECT_BIND_GRACE_MS,
  type SecondTurnState, type SecondTurnInput,
} from "./second-turn.js";
import { readFileSync } from "node:fs";
import { GROUP_SETS } from "../../v6/category-groups.js";
import * as turnNs from "./second-turn.js";

const DONE = Date.parse("2026-08-29T05:00:00Z");
const st = (over: Partial<SecondTurnState> = {}): SecondTurnState => ({
  welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-1" },
  session: { working: false, agentState: "idle" },
  outboxPending: 0,
  collectors: [],
  now: DONE + 60_000,
  ...over,
});

test("① 킥오프 없음 — welcome null · session_id 없음 · done_at 없음 전부 skip", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: null })), { action: "skip", reason: "no-kickoff" });
  assert.deepEqual(decideSecondTurn(st({ welcome: { done_at: "2026-08-29T05:00:00Z" } })), { action: "skip", reason: "no-kickoff" });
  assert.deepEqual(decideSecondTurn(st({ welcome: { session_id: "x" } })), { action: "skip", reason: "no-kickoff" });
});
test("② 이미 쐈으면 skip", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: { ...st().welcome!, distill_at: "2026-08-29T05:10:00Z" } })), { action: "skip", reason: "already-fired" });
});
test("③ 포기했으면 skip", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: { ...st().welcome!, distill_gave_up_at: "2026-08-29T07:00:00Z" } })), { action: "skip", reason: "gave-up" });
});
//  ★ 정책이 바뀌었다(#1631, 2026-08-31): 세션이 박스에 없으면 종전엔 그 자리에서 **영구 포기**였다.
//   그런데 실측에서 1턴을 성공으로 끝낸 리브 세션이 수집 대기 20분 사이에 사라졌고(게이트웨이에 종료 사유 기록 없음),
//   그 포기 때문에 그 사람의 증류기 15개가 영원히 꺼진 채 남았다 — 온보딩을 완주하고 지식을 하나도 못 얻었다.
//   사슬의 목적은 **일**이지 그 세션이 아니므로 이제 한 번은 다시 연다. «없으면 포기» 는 그 뒤에도 없을 때만 참이다.
test("④ 세션이 박스에 없으면 — 한 번은 다시 열고, 그 뒤에도 없으면 그때 포기한다", () => {
  assert.deepEqual(decideSecondTurn(st({ session: null })), { action: "reopen", reason: "session-gone" });
  assert.deepEqual(
    decideSecondTurn(st({
      session: null,
      welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-1", distill_reopened_at: new Date(DONE).toISOString() },
    })),
    { action: "giveup", reason: "session-gone-again" },
  );
});
test("⑤ 1턴 미배달(아웃박스 대기) — 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ outboxPending: 1 })), { action: "wait", reason: "turn1-undelivered" });
});
test("⑥ 1턴 미배달이 2시간을 넘기면 giveup", () => {
  assert.deepEqual(decideSecondTurn(st({ outboxPending: 1, now: DONE + TURN1_DELIVERY_TTL_MS + 1 })), { action: "giveup", reason: "turn1-never-delivered" });
});
test("⑥′ 경계 — 정확히 2시간은 아직 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ outboxPending: 1, now: DONE + TURN1_DELIVERY_TTL_MS })), { action: "wait", reason: "turn1-undelivered" });
});
test("⑦ working 이면 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ session: { working: true, agentState: "idle" } })), { action: "wait", reason: "turn1-running" });
});
test("⑧ agentState busy 면 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ session: { working: false, agentState: "busy" } })), { action: "wait", reason: "turn1-running" });
});
test("⑨ 켜진 수집기가 아직 한 번도 안 돌았으면 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ collectors: [{ enabled: true, lastRunAt: null }], now: DONE + 5 * 60_000 })), { action: "wait", reason: "collecting" });
});
test("⑩ 켜진 수집기의 마지막 실행이 온보딩 전이면(옛 실행) 기다린다", () => {
  assert.deepEqual(decideSecondTurn(st({ collectors: [{ enabled: true, lastRunAt: new Date(DONE - 1).toISOString() }], now: DONE + 5 * 60_000 })), { action: "wait", reason: "collecting" });
});
test("⑪ 경계 — 정확히 상한(20분)이면 partial 로 쏜다", () => {
  assert.deepEqual(decideSecondTurn(st({ collectors: [{ enabled: true, lastRunAt: null }], now: DONE + SECOND_TURN_MAX_WAIT_MS })), { action: "fire", partial: true, waitedMin: 20 });
});
test("⑫ 수집기가 없으면 바로 쏜다", () => {
  assert.deepEqual(decideSecondTurn(st()), { action: "fire", partial: false, waitedMin: 1 });
});
test("⑬ 경계 — 마지막 실행이 done_at 과 같으면 돈 것으로 친다", () => {
  assert.deepEqual(decideSecondTurn(st({ collectors: [{ enabled: true, lastRunAt: new Date(DONE).toISOString() }] })), { action: "fire", partial: false, waitedMin: 1 });
});
test("⑭ 꺼진 수집기는 판정에서 뺀다", () => {
  assert.deepEqual(decideSecondTurn(st({ collectors: [{ enabled: false, lastRunAt: null }] })), { action: "fire", partial: false, waitedMin: 1 });
});

const GROUPS = [
  { key: "plan", name: "정하는 일", hint: "무엇을 왜 만들기로 했는지" },
  { key: "align", name: "팀과 맞춘 것", hint: "사람과 오간 기록" },
];
//  묶음이 없을 때 리브가 먼저 만들 세 칸 — 이 사람(디자인)의 룰 테이블 집합.
const INTENDED = GROUP_SETS["디자인"].map(({ key, name, hint }) => ({ key, name, hint }));
const pin = (over: Partial<SecondTurnInput> = {}): SecondTurnInput => ({
  displayName: "수아", work: "회사·조직에서 팀과 함께 일한다 · 디자인", groups: GROUPS, intended: INTENDED, ungrouped: [], drawers: ["산출물", "기록"], firstOrder: "지난 시안 리뷰 피드백만 모아 줘",
  collectors: [{ label: "슬랙 #design", preset_key: "slack", enabled: true, ran: true }, { label: "노션", preset_key: "notion", enabled: true, ran: false }],
  partial: true, waitedMin: 20, ...over,
});
test("⑮ 프롬프트 — partial 이면 '최대 1분' 문구, 아니면 없음 · 항상 다시 읽어라·멱등·물음 도구·턴 종료", () => {
  const p = buildSecondTurnPrompt(pin());
  assert.match(p, /\*\*최대 1분\*\* 기다렸다가/);
  assert.match(p, /지금 상태를 다시 읽어라/);
  assert.match(p, /\*\*멱등\*\*/);
  assert.match(p, /me_liv_ask_choice/);
  assert.match(p, /그리고 턴을 끝낸다/);
  assert.match(p, /처음 설정이 끝난 지 20분 지났다/);
  assert.match(p, /`liv-distill` 스킬을 열어/);   // 두뇌는 스킬에 있다 — 지시문이 먼저 열게 한다(1라운드 채점 뒤 도입)
  const q = buildSecondTurnPrompt(pin({ partial: false, collectors: [] }));
  assert.doesNotMatch(q, /최대 1분/);
});
test("⑯ 프롬프트 — 이름 없으면 '이 사람', 수집기 없음 문구, 마친 것/안 끝난 것 분리", () => {
  const p = buildSecondTurnPrompt(pin({ displayName: null, collectors: [] }));
  assert.match(p, /이 사람의 일하는 방식/);
  assert.match(p, /- 수집기: 없음\(외부 앱을 잇지 않음\)/);
  assert.doesNotMatch(p, /올린 자료만 있다/);   // 자료 0건일 때 전제가 틀리는 단정(태오 채점 실측)을 다시 넣지 않는다
  const q = buildSecondTurnPrompt(pin());
  assert.match(q, /첫 수집을 마친 것 슬랙 #design \/ 아직 안 끝난 것 노션/);
});

//  (#3872, 2026-09-13) 꺼진 칸은 연결이 아니다 — 매니지드가 심어 둔 Notion·Slack 빈 칸만 있는 워크스페이스에서 «첫 수집을 마친 것 없음»
//   이라고 써서 리브가 «연결됐고 곧 돈다» 로 읽었다. 리브는 이 턴에서 org_collectors 를 다시 읽으니 «연결이 아니다» 를 못박아야 한다.
test("⑯′ 꺼진 칸만 있으면 — «없음» + 그 칸은 연결이 아니라고 못박는다 · 켜진 것이 있으면 꺼진 칸은 덧붙임으로만", () => {
  const shells = [
    { label: "Notion — 팀 문서", preset_key: "notion", enabled: false, ran: false },
    { label: "Slack — 팀 공개 채널", preset_key: "slack", enabled: false, ran: false },
  ];
  const p = buildSecondTurnPrompt(pin({ collectors: shells }));
  assert.match(p, /- 수집기: 없음\(외부 앱을 잇지 않음\) — 자료는 올린 것뿐이며, 그것도 0건일 수 있다 — 꺼져 있는 칸 2개\(Notion — 팀 문서 · Slack — 팀 공개 채널\)는 연결이 아니다/);
  assert.match(p, /«연결됐다»·«곧 돈다» 고 말하지 마라/);
  assert.doesNotMatch(p, /첫 수집을 마친 것 없음/);
  const q = buildSecondTurnPrompt(pin({ collectors: [{ label: "슬랙 #design", preset_key: "slack", enabled: true, ran: true }, ...shells] }));
  assert.match(q, /첫 수집을 마친 것 슬랙 #design — 꺼져 있는 칸 2개/);
});

// ── 세션이 안 떠 있으면 1턴은 안 끝난 것이다(#1631, 2026-08-30 실측) ──
//  실측: 세션 미기동 상태에서 온보딩 31초 만에 fire → distill_at 소진 → 영영 증류 지시 없음(자료 8건·레인 0).
test("세션이 offline 이면 fire 하지 않고 기다린다 — 1턴이 안 끝났다", () => {
  const d = decideSecondTurn(st({ session: { working: false, agentState: "offline" }, collectors: [] }));
  assert.equal(d.action, "wait");
  assert.equal(d.reason, "session-offline");
});

test("offline 이 TTL(2시간)을 넘기면 포기하고 사유를 남긴다", () => {
  const d = decideSecondTurn(st({
    session: { working: false, agentState: "offline" }, collectors: [],
    now: DONE + TURN1_DELIVERY_TTL_MS + 1_000,
  }));
  assert.equal(d.action, "giveup");
  assert.equal(d.reason, "turn1-session-offline");
});

test("세션이 살아 있으면(offline 아님) 종전대로 fire 한다 — 무회귀", () => {
  assert.equal(decideSecondTurn(st({ session: { working: false, agentState: "idle" }, collectors: [] })).action, "fire");
});

// ── 세션이 사라졌으면 **다시 연다**(#1631, 2026-08-31 실측) ─────────────────────────────
//  실측: 1턴을 성공으로 끝낸 리브 세션이 수집 대기 20분 사이에 사라졌고(게이트웨이 기록에 종료 사유 없음),
//   종전 코드는 그 자리에서 영구 포기해 그 사람의 증류기 15개가 영원히 꺼진 채 남았다 — 온보딩 완주, 지식 0건.
const GONE = { session: null } as Partial<SecondTurnState>;

test("⑮ 세션이 사라졌고 아직 다시 연 적 없으면 — 포기가 아니라 **reopen**", () => {
  const d = decideSecondTurn(st({ ...GONE, now: DONE + 20 * 60_000 }));
  assert.deepEqual(d, { action: "reopen", reason: "session-gone" });
});

test("⑯ 이미 한 번 다시 열었는데 또 사라졌으면 그때는 포기한다 — 무한 재생성 금지", () => {
  const d = decideSecondTurn(st({
    ...GONE,
    welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-2", distill_reopened_at: new Date(DONE + 60_000).toISOString() },
  }));
  assert.deepEqual(d, { action: "giveup", reason: "session-gone-again" });
});

test("⑰ 1턴 배달 상한(2시간)을 넘겼으면 다시 열지 않는다 — 한참 뒤에 창이 불쑥 뜨는 게 더 나쁘다", () => {
  const d = decideSecondTurn(st({ ...GONE, now: DONE + TURN1_DELIVERY_TTL_MS + 1_000 }));
  assert.deepEqual(d, { action: "giveup", reason: "session-gone" });
});

test("⑱ 세션이 살아 있으면 다시연 표식이 있어도 종전 경로 그대로 — 무회귀", () => {
  const d = decideSecondTurn(st({
    welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-1", distill_reopened_at: new Date(DONE).toISOString() },
    session: { working: false, agentState: "idle" }, collectors: [],
  }));
  assert.equal(d.action, "fire");
});

test("⑲ 이미 쐈다·이미 포기했다·킥오프 없음이 reopen 보다 앞선다", () => {
  const base = { done_at: new Date(DONE).toISOString(), session_id: "box-a-1" };
  assert.deepEqual(decideSecondTurn(st({ ...GONE, welcome: { ...base, distill_at: "2026-08-30T00:00:00Z" } })),
    { action: "skip", reason: "already-fired" });
  assert.deepEqual(decideSecondTurn(st({ ...GONE, welcome: { ...base, distill_gave_up_at: "2026-08-30T00:00:00Z" } })),
    { action: "skip", reason: "gave-up" });
  assert.deepEqual(decideSecondTurn(st({ ...GONE, welcome: null })), { action: "skip", reason: "no-kickoff" });
});

test("⑳ 세션이 없으면 경과 0분이어도 reopen — 기다린다고 없던 세션이 생기지 않는다", () => {
  assert.deepEqual(decideSecondTurn(st({ ...GONE, now: DONE })), { action: "reopen", reason: "session-gone" });
});

// ── 카테고리 단계(#1631, 2026-09-11) — 처음 설정 뒤 카테고리는 **반드시** 만든다 ─────────────────────
//  결정(원준): «어쨌든 우리는 반드시 분류 생성해야하는게 맞으므로 해결해야할 부분인것임.»
//  실측: 처음 설정은 서랍 없이(drawers:[]) 끝나고, 서버 뼈대도 서랍이 0개면 레인을 안 만든다. 레인의 목적지는
//   이미 있는 카테고리만 저장된다(#1631 PR 5a309198) — 카테고리가 없으면 레인도 지식의 자리도 없다.
//   2026-08-31 실측에서 리브가 카테고리 3개를 만든 것은 지시가 아니었다(«켜는 레인은 목적지가 있어야 한다» 를
//   지키려던 부산물로 보이고 관찰 1회) → 매번 그런다는 보장이 없어 지시문에 단계를 직접 둔다.
test("㉑ 카테고리 단계가 증류기 단계보다 앞에 있고, 건너뛰지 않는다고 못박는다", () => {
  const p = buildSecondTurnPrompt(pin({ drawers: [] }));
  const make = p.indexOf("category_create");
  assert.ok(make >= 0, "지시문에 category_create 가 없다");
  assert.ok(make < p.indexOf("org_distill_duty_upsert"), "카테고리 단계가 증류기 단계보다 뒤에 있다");
  assert.match(p, /이 단계는 건너뛰지 않는다/);
});
test("㉒ 스킬이 이 단계가 생기기 전 판이어도 카테고리는 만든다", () => {
  assert.match(buildSecondTurnPrompt(pin()), /스킬에 이 단계가 없어도 반드시 한다/);
});
test("㉓ 묻지 않고 만든다 — 물음 도구보다 먼저 나오고, 자료 0건이어도 0개로 끝내지 않는다", () => {
  const p = buildSecondTurnPrompt(pin({ drawers: [], collectors: [], partial: false }));
  assert.match(p, /묻지 않고 만든다/);
  assert.ok(p.indexOf("묻지 않고 만든다") < p.indexOf("me_liv_ask_choice"), "묻는 규율이 카테고리 단계보다 앞에 있다");
  assert.match(p, /0개로 끝내지 않는다/);
});
test("㉔ 멱등 — 이미 있는 카테고리가 받을 수 있으면 새로 만들지 않는다", () => {
  assert.match(buildSecondTurnPrompt(pin()), /이미 있는 카테고리가 받을 수 있으면 그것을 쓴다/);
});
test("㉕ key 규약 — 증류기 key 는 liv-<카테고리 key>", () => {
  assert.match(buildSecondTurnPrompt(pin()), /`liv-<카테고리 key>`/);
});
test("㉖ 일하는 형태·직무가 실린다 — 자료가 0건일 때 카테고리를 만들 재료는 이것뿐이다", () => {
  assert.match(buildSecondTurnPrompt(pin()), /일하는 형태·직무 "회사·조직에서 팀과 함께 일한다 · 디자인"/);
  assert.match(buildSecondTurnPrompt(pin({ work: null })), /일하는 형태·직무 없음/);
});
test("㉖′ 경계 — 빈 문자열도 «없음» 이다(빈 따옴표를 싣지 않는다)", () => {
  const p = buildSecondTurnPrompt(pin({ work: "" }));
  assert.match(p, /일하는 형태·직무 없음/);
  assert.doesNotMatch(p, /일하는 형태·직무 ""/);
});
test("㉙ 서랍이 이미 있는 사람에게도 카테고리 단계는 똑같이 나온다 — 조건부 단계가 아니다", () => {
  const p = buildSecondTurnPrompt(pin({ drawers: ["산출물", "기록"] }));
  assert.match(p, /카테고리 후보 산출물 · 기록/);
  assert.match(p, /카테고리를 만든다 — 이 단계는 건너뛰지 않는다/);
});
//  #5062 — 리브가 «첫 서랍 '운영·인프라'를 이 정의로 만들까요? … 첫 자동 정리 배치를 다시 실행» 이라고 물었다.
//   지시문·스킬이 «서랍»·«레인»·«배치» 를 내부 낱말로 쓰니 리브가 그 말을 그대로 사람에게 옮겼다. 원준: «처음 보는 사람은 이해가 되겠니?»
test("㉛ 지시문은 «서랍» 을 내부 낱말로도 쓰지 않고, 묻는 문장이 처음 보는 사람에게 읽히게 하라고 못박는다", () => {
  const p = buildSecondTurnPrompt(pin({ drawers: ["산출물"] }));
  const leaks = p.split("\n").filter((l) => l.includes("서랍") && !l.includes("«서랍»이라고 하지 않는다"));
  assert.deepEqual(leaks, [], "«서랍» 이 사람에게 쓰지 말라는 줄 밖에서 나온다");
  assert.match(p, /처음 보는 사람도 알아들어야 한다/);
  assert.match(p, /고르면 각각 무슨 일이 생기는지/);
});
test("㉜ 시드 liv-distill 도 «서랍» 을 쓰지 않는다 — 스킬의 예문이 리브의 입버릇이 된다", async () => {
  const { DEFAULT_SKILLS } = await import("../delivery/default-content.js");
  const skill = DEFAULT_SKILLS.find((s) => s.id === "liv-distill")!;
  const leaks = [skill.body, skill.description, skill.label ?? ""].join("\n").split("\n")
    .filter((l) => l.includes("서랍") && !l.includes("«서랍»") && !l.startsWith("- 나쁜 예"));
  assert.deepEqual(leaks, []);
  assert.match(skill.body, /처음 보는 사람도 알아들어야 한다/);
});
test("㉚ 시드 liv-distill 의 절차 번호가 1~12 로 이어지고, «N단계» 참조가 실제 단계를 가리킨다", async () => {
  const { DEFAULT_SKILLS } = await import("../delivery/default-content.js");
  const b = DEFAULT_SKILLS.find((s) => s.id === "liv-distill")!.body;
  const heads = [...b.matchAll(/^### (\d+)\. (.+)$/gm)].map((m) => ({ n: Number(m[1]), title: m[2] }));
  assert.deepEqual(heads.map((h) => h.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const ask = heads.find((h) => h.title.startsWith("물어도 되는 것"));
  assert.ok(ask, "물어도 되는 것 단계가 없다");
  const refs = [...b.matchAll(/(\d+)단계/g)].map((m) => Number(m[1]));
  assert.ok(refs.length > 0, "«N단계» 참조를 하나도 못 찾았다 — 검사가 아무것도 안 본다");
  for (const n of refs) assert.ok(n >= 1 && n <= 12, `없는 단계를 가리킨다: ${n}단계`);
  const zeroLine = b.split("\n").find((l) => l.includes("자료 0건이면 표본 읽기는 여기서 끝낸다"));
  assert.ok(zeroLine, "자료 0건 줄이 없다");
  assert.match(zeroLine!, new RegExp(`${ask!.n}단계\\(물음\\)`));
  const gapLine = b.split("\n").find((l) => l.includes("범위 빈틈"));
  assert.ok(gapLine, "범위 빈틈 줄이 없다");
  assert.match(gapLine!, new RegExp(`${ask!.n}단계 물음`));
});
test("㉗ 요약에 카테고리를 적고, 못 만들었으면 숨기지 않는다", () => {
  const p = buildSecondTurnPrompt(pin());
  assert.match(p, /만든 것\(카테고리·수집기·증류 업무·지식/);
  assert.match(p, /카테고리를 만들지 못했다/);
});
test("㉘ 시드 liv-distill 도 같은 단계를 갖는다 — 지시문과 스킬이 서로 다른 말을 하지 않는다", async () => {
  const { DEFAULT_SKILLS } = await import("../delivery/default-content.js");
  const skill = DEFAULT_SKILLS.find((s) => s.id === "liv-distill");
  assert.ok(skill, "DEFAULT_SKILLS 에 liv-distill 이 없다");
  const b = skill.body;
  const step = b.indexOf("### 2. 카테고리를 만든다");
  assert.ok(step >= 0, "liv-distill 에 카테고리 단계가 없다");
  assert.ok(b.indexOf("category_create") > step, "카테고리 단계에 category_create 가 없다");
  assert.ok(step < b.indexOf("### 3. 판정 단위로 가른다"), "카테고리 단계가 레인 단계보다 뒤에 있다");
  assert.match(b, /0개로 끝내지 않는다/);
  assert.doesNotMatch(b, /자료 0건이면 여기서 멈춘다/);   // 자료 0건이어도 카테고리는 만든다 — 옛 문장이 되살아나면 안 된다
  //  묶음(#1631, 2026-09-12) — 스킬도 «지시문이 준 목록에서 고르기만 한다» 를 말해야 지시문과 어긋나지 않는다.
  assert.match(b, /`group`/);
  assert.match(b, /새 묶음을 만들지 않는다/);
  assert.match(b, /화면에서만/);                        // 묶음이 분류·검색에 안 쓰인다는 경계
});

// ── 묶음(#1631, 2026-09-12 원준 결정) — 카테고리를 만들 때 묶음도 함께 정한다 ──────────────
//  묶음은 화면에서만 보이는 상위 층이고, 직업·직무별 룰베이스 집합이 그 사람 일 전체를 덮는다(그 밖 묶음 없음).
//  지시문이 그 집합을 **실어 보내야** 리브가 새 묶음을 지어내거나 「기타」로 미루지 않는다.
test("㉛ 묶음 집합이 지시문에 실리고, 새로 만들거나 미루지 말라고 못박는다", () => {
  const p = buildSecondTurnPrompt(pin());
  for (const g of GROUPS) {
    assert.ok(p.includes(`\`${g.key}\``) && p.includes(g.name) && p.includes(g.hint), `${g.key} 줄이 없다`);
  }
  assert.match(p, /`group`/);                      // category_create 의 어느 칸에 넣는지
  assert.match(p, /새 묶음을 만들지 마라/);
  assert.match(p, /「기타」/);                       // 「기타」로 미루지 말라는 금지
  assert.ok(p.indexOf("묶음") < p.indexOf("org_distill_duty_upsert"), "묶음 규칙이 증류기 단계보다 뒤에 있다");
});
test("㉛′ 이미 있는 카테고리를 쓸 때도 묶음이 비어 있으면 채운다 — 재사용 경로가 「그 밖」을 만들지 않게", () => {
  const p = buildSecondTurnPrompt(pin());
  assert.match(p, /이미 있는 카테고리를 쓰는데 묶음이 비어 있으면/);
  assert.match(p, /`category_update`/);
});
//  (#1631, 2026-09-14) ㉜ 를 뒤집는다 — 종전엔 «묶음이 없으면 단락을 싣지 않는다» 였고, 그 판에서 리브는 묶음 없는
//   카테고리를 에러 없이 만들었다(실측 lively-agent-2-6a84: 서버의 하드 규칙은 묶음이 있어야 켜진다). 이제는 먼저 만들게 한다.
test("㉜ 묶음이 아직 없으면 단락을 빼지 않고 «묶음부터 만든다» — 이 사람 직무의 세 칸을 그대로 싣는다", () => {
  const p = buildSecondTurnPrompt(pin({ groups: [] }));
  assert.match(p, /묶음부터 만든다/);
  assert.match(p, /`category_group_upsert`/);
  for (const g of INTENDED) assert.ok(p.includes(`\`${g.key}\``) && p.includes(g.name) && p.includes(g.hint), `${g.key} 줄이 없다`);
  assert.match(p, /`group`/);                          // 만든 뒤엔 category_create 의 group 에 넣는다
  assert.doesNotMatch(p, /새 묶음을 만들지 마라/);        // 없는 묶음 안에서 고르라고 하지 않는다
  assert.ok(p.indexOf("category_group_upsert") < p.indexOf("org_distill_duty_upsert"), "묶음 만들기가 증류기 단계보다 뒤에 있다");
});
test("㉝ 묶음 밖 카테고리가 있으면 이름을 싣고 0개로 끝내게 한다", () => {
  const p = buildSecondTurnPrompt(pin({ ungrouped: [{ key: "work", name: "업무 프로젝트" }, { key: "people", name: "사람·조직" }] }));
  assert.match(p, /묶음 밖 카테고리 2개: 업무 프로젝트 · 사람·조직/);
  assert.match(p, /\*\*0개\*\*여야/);
});
test("㉞ 묶음이 있고 묶음 밖이 없으면 종전 문구 그대로 — «묶음부터 만든다» 도 «묶음 밖 N개» 도 없다", () => {
  const p = buildSecondTurnPrompt(pin());
  assert.match(p, /새 묶음을 만들지 마라/);
  assert.doesNotMatch(p, /묶음부터 만든다/);
  assert.doesNotMatch(p, /묶음 밖 카테고리 \d+개/);
});
test("㉟ 직무를 못 골라 intended 도 비었으면 기본 세 칸으로 — 그래도 단락은 빠지지 않는다", () => {
  const p = buildSecondTurnPrompt(pin({ groups: [], intended: [] }));
  assert.match(p, /묶음부터 만든다/);
  for (const g of GROUP_SETS.default) assert.ok(p.includes(g.name), `기본 칸 ${g.name} 이 없다`);
});
test("㊱ 2턴 묶음 재료 — 무대를 넘긴다: 학업인데 직무를 건너뛰었으면 학부생 세 칸(회사 기본이 아니다)", () => {
  const gi = turnGroupInputs({ stage: "study", workAsis: "학업·연구를 한다", sep: " · " });
  assert.deepEqual(gi.intended.map((g) => g.name), GROUP_SETS["학부생"].map((g) => g.name));
  const gi2 = turnGroupInputs({ stage: "company", workAsis: "회사·조직에서 팀과 함께 일한다 · 디자인", sep: " · " });
  assert.equal(gi2.job, "디자인");
  assert.deepEqual(gi2.intended.map((g) => g.name), GROUP_SETS["디자인"].map((g) => g.name));
  assert.equal(turnGroupInputs({ stage: null, workAsis: null, sep: " · " }).intended.length, 3);   // 재료가 없어도 빈손 없음
});

// ── #4851 — 하루가 지난 2턴은 쏘지 않는다(stale). 사양·엣지 표: 지식 outbox-echo-typed-window-4851 §사양 의 H 행. ──
const DAY = 24 * 60 * 60_000;
test("★ H1 세션이 살아 쉬는 중 · 수집 끝 — 처음 설정 뒤 정확히 하루면 쏘고, 그 1ms 뒤는 쏘지 않고 포기(stale)", () => {
  assert.equal(decideSecondTurn(st({ now: DONE + DAY })).action, "fire");
  assert.deepEqual(decideSecondTurn(st({ now: DONE + DAY + 1 })), { action: "giveup", reason: "stale" });
});
test("H2 하루가 지났는데 세션이 일하는 중 — 기다리지 않고 포기(stale)", () => {
  assert.deepEqual(decideSecondTurn(st({ now: DONE + DAY + 1, session: { working: true, agentState: "busy" } })), { action: "giveup", reason: "stale" });
});
test("H3 앞선 판정은 그대로 — 하루가 지나도 세션이 없으면 session-gone · 1턴이 안 들어갔으면 turn1-never-delivered", () => {
  assert.deepEqual(decideSecondTurn(st({ now: DONE + DAY + 1, session: null })), { action: "giveup", reason: "session-gone" });
  assert.deepEqual(decideSecondTurn(st({ now: DONE + DAY + 1, outboxPending: 1 })), { action: "giveup", reason: "turn1-never-delivered" });
  //  상한 상수가 사양(하루)과 같다 — 옛 판엔 없다(네임스페이스로 읽어 그 행만 빨간불).
  assert.equal((turnNs as { SECOND_TURN_STALE_MS?: number }).SECOND_TURN_STALE_MS, DAY);
});

// ── #4213 T13 — 1턴 갈래(flow)에 따른 2턴 판정. 사양 scratchpad spec.md §C 의 표(S1~S9) 행마다 한 검사. ──
//  · 합류자(join)는 2턴이 없다 — 팀의 서랍·정리 규칙을 합류자 세션이 새로 세우지 않는다(다른 판정보다 먼저).
//  · 설치자 «처음 연결»(connect)은 리브가 처음 수집 끝(collect_done_at)을 찍을 때까지, 그러나 90분까지만 기다린다.
const MIN = 60_000;
const cw = (extra: Record<string, unknown>, at: number, over: Partial<SecondTurnState> = {}): SecondTurnState =>
  st({ welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-1", ...extra }, now: DONE + at, ...over });

test("S1 합류자 — 세션이 쉬어도 2턴을 건너뛴다", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "join" }, 10 * MIN)), { action: "skip", reason: "join" });
});
test("S2 합류자 — 이미 쏜 표식이 있어도 이유는 «합류자» 다(먼저 판정)", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "join", distill_at: new Date(DONE).toISOString() }, 10 * MIN)), { action: "skip", reason: "join" });
});
test("S3 처음 연결 — 리브가 처음 수집 끝을 안 찍었으면 세션이 쉬어도 기다린다", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "connect" }, 10 * MIN)), { action: "wait", reason: "connecting" });
});
test("S4 처음 연결 — 처음 수집 끝이 찍혔으면 종전 판정으로 쏜다", () => {
  const d = decideSecondTurn(cw({ flow: "connect", collect_done_at: new Date(DONE + 9 * MIN).toISOString() }, 10 * MIN));
  assert.equal(d.action, "fire");
});
test("S5 처음 연결 — 정확히 상한(90분)이면 신호 없이도 기다리지 않는다(경계)", () => {
  assert.equal(CONNECT_FLOW_MAX_WAIT_MS, 90 * MIN);
  const d = decideSecondTurn(cw({ flow: "connect" }, CONNECT_FLOW_MAX_WAIT_MS));
  assert.deepEqual(d, { action: "fire", partial: false, waitedMin: 90 });
});
test("S5′ 처음 연결 — 상한 1초 전이면 아직 기다린다(경계)", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "connect" }, CONNECT_FLOW_MAX_WAIT_MS - 1000)), { action: "wait", reason: "connecting" });
});
test("S6 처음 연결 대기 중 세션이 사라지면 다시 열지 않고 기다린다(사람이 리브 탭으로 되살릴 수 있다)", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "connect" }, 30 * MIN, { session: null })), { action: "wait", reason: "connecting" });
});
test("S6′ 상한이 지났는데 세션이 없으면 종전대로 한 번 다시 연다(1턴 배달 상한 안)", () => {
  assert.ok(CONNECT_FLOW_MAX_WAIT_MS < TURN1_DELIVERY_TTL_MS, "다시 여는 길이 남도록 처음 연결 상한이 1턴 배달 상한보다 짧아야 한다");
  assert.deepEqual(decideSecondTurn(cw({ flow: "connect" }, 95 * MIN, { session: null })), { action: "reopen", reason: "session-gone" });
});
test("S7 갈래 없는 옛 행은 종전과 같다 — 쉬면 쏜다", () => {
  assert.equal(decideSecondTurn(cw({}, 10 * MIN)).action, "fire");
});
test("S8 처음 수집 끝이 찍혀도 리브가 일하는 중이면 기다린다", () => {
  const d = decideSecondTurn(cw({ flow: "connect", collect_done_at: new Date(DONE).toISOString() }, 10 * MIN, { session: { working: true, agentState: "busy" } }));
  assert.deepEqual(d, { action: "wait", reason: "turn1-running" });
});
test("S9 처음 수집 끝이 null(명시)이면 찍히지 않은 것이다", () => {
  assert.deepEqual(decideSecondTurn(cw({ flow: "connect", collect_done_at: null }, 10 * MIN)), { action: "wait", reason: "connecting" });
});
test("S10 후보 조회가 합류자 행을 뺀다 — 영원히 안 쏠 행이 done_at 순 LIMIT 앞자리를 차지하지 않게", () => {
  const SRC = readFileSync(new URL("../store/members.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  const fn = SRC.slice(SRC.indexOf("export async function listLivSecondTurnCandidates"), SRC.indexOf("ORDER BY welcome->>'done_at' ASC LIMIT 200"));
  assert.match(fn, /AND COALESCE\(welcome->>'flow', ''\) <> 'join'/);
});
test("S11 2턴 지시가 Claude 커넥터로 모은 곳(수집 단위)을 다시 읽고 설명·성격을 채우게 한다(설계 §3)", () => {
  const p = buildSecondTurnPrompt({ displayName: null, work: null, groups: [], intended: [], ungrouped: [], drawers: [], firstOrder: null, collectors: [], partial: false, waitedMin: 5 });
  assert.match(p, /`collect_units`\(Claude 커넥터로 모으는 곳 — 수집 단위\)/);
  assert.match(p, /`collect_unit_update` 로 손본다/);
  //  (격리 리뷰 2026-10-17) 사람이 처음 연결 대화에서 정한 모을지·공개범위를 2턴이 묻지 않고 뒤집지 않는다 — 설명·메타·주기만 묻지 않는다.
  assert.match(p, /모을지\(`state`\)와 공개범위\(`visibility`\)는 처음 연결 대화에서 사람이 정한 것이다 — 뒤집지 않는다/);
  assert.doesNotMatch(p, /`state:\"excluded\"`/, "2턴이 묻지 않고 단위를 빼라는 지시가 남았다");
  //  (T12 #4744 와 맞물림) 활동량·주기는 서버가 글 빈도로 잰다 — 2턴이 interval_sec·activity 를 쓰라고 하면 자동 주기가 멈춘다.
  assert.doesNotMatch(p, /`interval_sec` 를 맞춘다|activity: 하루 평균/, "2턴이 서버가 재는 주기·활동량을 손으로 쓰게 한다");
  assert.match(p, /`description`\(이 단위에서 오가는 일/);
});

// ── #5060 처음 설정에서 올린 파일 → 정리 지시(2턴) ─────────────────────────────────
//  엣지 표:
//   U1 갈래 없음 · 세션 없음                         → skip no-kickoff(무회귀)
//   U2 files · 세션 없음 · 올리기 끝                  → reopen files(새로 연다)
//   U3 files · 올리기 중 · 상한 전                    → wait uploading
//   U4 files · 올리기 중 · 상한 지남                  → reopen files(있는 것으로 시작)
//   U5 connect · 연결 끝 찍힘 · 올리기 중             → wait uploading(반쯤 올라온 표본으로 짜지 않는다)
//   U6 connect · 연결 끝 · 올리기 끝                  → fire
//   U7 files · 이미 한 번 열었다 · 세션 없음          → giveup session-gone-again(무한 재생성 금지)
//   U8 files · 2시간 넘음 · 세션 없음                 → giveup stale
//   U9 files · 세션 id 없음 · 그 사람 리브 세션이 살아 있다 → fire(새로 열지 않고 그 세션에)
//   U10 상한 순서 — 올리기 대기 상한 < 1턴 배달 상한(그 뒤엔 새로 여는 길이 닫힌다)
//   P1 지시문 — 올린 파일이 있으면 local-files 를 켜서 끝내라 · 올리는 중이면 지금 있는 것으로 · 둘 다 없으면 그 줄 없음
const FW = (o: Record<string, unknown> = {}) => ({ done_at: new Date(DONE).toISOString(), ...o }) as never;
test("U1 갈래 없음 · 세션 없음 — 종전대로 skip", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: FW(), session: null })), { action: "skip", reason: "no-kickoff" });
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ flow: "connect" }), session: null })), { action: "skip", reason: "no-kickoff" },
    "connect 갈래는 세션 id 가 적혀야 후보다(연결 대화를 못 열었으면 정리 지시도 없다)");
});
test("U2 files · 세션 없음 · 올리기 끝 — 새로 연다", () => {
  const w = FW({ flow: "files", upload_started_at: "a", upload_done_at: "b" });
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null })), { action: "reopen", reason: "files" });
});
test("U3·U4 files · 올리기 중 — 상한 전엔 기다리고, 상한이 지나면 연다", () => {
  const w = FW({ flow: "files", upload_started_at: "a" });
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null })), { action: "wait", reason: "uploading" });
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null, now: DONE + UPLOAD_MAX_WAIT_MS - 1 })), { action: "wait", reason: "uploading" });
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null, now: DONE + UPLOAD_MAX_WAIT_MS })), { action: "reopen", reason: "files" });
});
test("U5·U6 connect · 연결 끝 — 올리기가 끝나야 쏜다", () => {
  const base = { flow: "connect", session_id: "box-a-1", collect_done_at: "c", upload_started_at: "a" };
  assert.deepEqual(decideSecondTurn(st({ welcome: FW(base) })), { action: "wait", reason: "uploading" });
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ ...base, upload_done_at: "b" }) })), { action: "fire", partial: false, waitedMin: 1 });
});
test("U7·U8 files — 한 번 연 뒤 또 없거나 2시간이 넘으면 포기", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ flow: "files", distill_reopened_at: "r" }), session: null })), { action: "giveup", reason: "session-gone-again" });
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ flow: "files" }), session: null, now: DONE + TURN1_DELIVERY_TTL_MS + 1 })), { action: "giveup", reason: "stale" });
});
test("U9 files · 그 사람 리브 세션이 살아 있으면 — 새로 열지 않고 그 세션에 쏜다", () => {
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ flow: "files" }) })), { action: "fire", partial: false, waitedMin: 1 });
});
test("U10 올리기 대기 상한은 1턴 배달 상한보다 짧다", () => {
  assert.ok(UPLOAD_MAX_WAIT_MS < TURN1_DELIVERY_TTL_MS, "같거나 길면 상한에서 새로 열 길이 이미 닫혀 있다(올린 파일이 영영 정리되지 않는다)");
});
test("P1 지시문 — 올린 파일 · 올리는 중 줄", () => {
  const base: SecondTurnInput = { displayName: null, work: null, groups: [], intended: [], ungrouped: [], drawers: [], firstOrder: null, collectors: [], partial: false, waitedMin: 3 };
  const none = buildSecondTurnPrompt(base);
  assert.ok(!none.includes("local-files"), "올린 파일이 없으면 그 줄을 싣지 않는다");
  const up = buildSecondTurnPrompt({ ...base, uploaded: true });
  assert.ok(up.includes("`local-files`") && up.includes("켜서 끝낸다"), "올린 파일이 있으면 로컬 증류기를 켜서 끝내라고 못박는다");
  assert.ok(!up.includes("아직 다 올라오지 않았다"));
  const ing = buildSecondTurnPrompt({ ...base, uploaded: true, uploading: true });
  assert.ok(ing.includes("아직 다 올라오지 않았다") && ing.includes("지금 있는 것으로 시작"));
});

//  (#5060 격리 리뷰) 연결 대화가 끝내 안 묶인 «처음 연결» 갈래
//   C1 연결 갈래 · 세션 없음 · 올린 파일 · 유예 안 → wait connecting(곧 묶인다 — 세션을 하나 더 세우지 않는다)
//   C2 같은데 유예 지남 → reopen files(올린 파일이 영영 정리되지 않는 길을 막는다)
//   C3 연결 갈래 · 세션 없음 · 올린 파일 없음 · 유예 지남 → skip no-kickoff(정리할 것도, 이어 갈 대화도 없다)
//   C4 C2 인데 그 사람 리브 세션이 살아 있다 → fire(그 세션에)
test("C1~C4 연결 대화가 안 묶인 처음 연결 갈래", () => {
  const w = FW({ flow: "connect", upload_started_at: "a", upload_done_at: "b" });
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null, now: DONE + CONNECT_BIND_GRACE_MS - 1 })), { action: "wait", reason: "connecting" }, "C1");
  assert.deepEqual(decideSecondTurn(st({ welcome: w, session: null, now: DONE + CONNECT_BIND_GRACE_MS })), { action: "reopen", reason: "files" }, "C2");
  assert.deepEqual(decideSecondTurn(st({ welcome: FW({ flow: "connect" }), session: null, now: DONE + CONNECT_BIND_GRACE_MS })), { action: "skip", reason: "no-kickoff" }, "C3");
  assert.deepEqual(decideSecondTurn(st({ welcome: w, now: DONE + CONNECT_BIND_GRACE_MS })), { action: "fire", partial: false, waitedMin: 10 }, "C4");
  assert.ok(CONNECT_BIND_GRACE_MS < UPLOAD_MAX_WAIT_MS && UPLOAD_MAX_WAIT_MS < TURN1_DELIVERY_TTL_MS, "유예 < 올리기 상한 < 1턴 배달 상한");
});

// ── #6933 넣은 지시를 리브가 받았나 ─────────────────────────────────────────────
//   R1 아직 대기열에 있다 · 받았다는 보고를 기다린다 → 표식을 남기지 않는다
//   R2 받았다 → 확인할 것이 없다(넣은 때와 «일부만 모였다» 는 그대로 둔다)
//   R3 대기열에서 지웠다 · 보내지 못했다 → 시작하지 못했다(포기 + 까닭)
//   R4 쳤는데 보고가 없다 → 다시 넣지 않고 확인하지 못했다고만 남긴다
test("R1~R4 넣은 지시의 결말마다 남길 표식", () => {
  const at = "2026-12-31T00:00:00.000Z";
  assert.equal(sentMark("waiting", at), null, "R1");
  assert.deepEqual(sentMark("received", at), { distill_sent: null }, "R2");
  for (const lost of ["failed", "cancelled"] as const)
    assert.deepEqual(sentMark(lost, at), { distill_sent: null, distill_gave_up_at: at, distill_note: "not-delivered" }, "R3 " + lost);
  assert.deepEqual(sentMark("unknown", at), { distill_sent: null, distill_note: "unconfirmed" }, "R4");
});
test("R5 후보 조회가 받았는지 모르는 지시만 다시 보고, 표식 없이 넣은 앞판의 지시는 건드리지 않는다", () => {
  const SRC = readFileSync(new URL("../store/members.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  assert.match(SRC, /AND \(welcome->>'distill_at' IS NULL OR jsonb_typeof\(welcome->'distill_sent'\) = 'object'\)/);
  assert.deepEqual(decideSecondTurn(st({ welcome: { done_at: new Date(DONE).toISOString(), session_id: "box-a-1", distill_at: "2026-08-30T00:00:00Z" } })),
    { action: "skip", reason: "already-fired" });
});
