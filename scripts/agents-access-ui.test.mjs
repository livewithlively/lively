// 「에이전트」 앱의 권한 요청 · 허용 · 실행 계정 · 받는 자산(#6666) — 글과 셈(apps/builtin/agent-record/ui/access-model.ts · web/lib/harness-rule-text.ts)을 값으로, 배선을 소스로 잰다.
//  실행: npm run build:web && node scripts/agents-access-ui.test.mjs
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   C1 누를 수 있는 답은 서버가 준 것만 · 좁은 것부터 · 거절이 끝 · 모르는 답은 단추가 되지 않는다
//   C3 책임자 승인 카드 — 머리글 · 무엇에서 나왔나(정해 둔 때 · 신호 · 깨우기 · 앱의 부탁 · 모르는 계기) · 허용한 뒤의 말
//   L1 남은 시간 — 날(이틀부터) · 시간 · 분 · 1분 이하 · 지남 · 빈 값 · 못 읽는 값(«NaN시간» 이 보이지 않는다)
//   G1 허용 한 줄 — 이번 일/대화 · 쓴 횟수 · 부탁한 사람 없음
//   A1 쓸 수 있음 · 없음 · 확인 못 함(없다고 말하지 않는다) · 응답 없음
//   A2 차례 넷 — 이 에이전트의 모델에 맞는 계정만   A3 ChatGPT 로 도는 에이전트   A4 없음   A5 책임자가 아닌 사람   A6 못 쓰는 까닭 · 예전에 지정한 것
//   N1 실행 한 줄의 계정과 까닭 — 앞 차례가 막혔을 때 · 이름 없는 주인 · 키 · 기록 없음
//   M1 손발 목록 — 스위치가 켜졌을 때의 묶음(기본 · 확인 · 바깥 앱 · 저절로 켜지지 않는 것 · 고를 수 없는 것) · 꺼졌을 때 · 서버가 세지 못했을 때
//   M2 체크가 바꾸는 것 — 기본에 드는 것은 뺀 목록, 그 밖은 고른 목록 · 둘 다에 있던 것 · 묶음 통째로 · 처음대로 돌리면 저장할 것이 없다   M3 말   M4 칸 머리의 수
//   M5 배정이 정한 것 — 켬(고를 수 있는 도구만) · 끔(기본에서 빠지고 고르면 쓴다 · 고를 수 없는 도구면 쓸 길이 없다) · 금지 · 금지한 결정 · 둘이 겹칠 때 · 묶음 단추가 건드리지 않는다. 서버가 주는 것과 같은지는 agent-member-tools.pg-test 의 M13
//   M6 고를 수 있는 수(60) — 서버의 수와 같다 · 넘으면 말한다 · 스위치가 꺼져 있으면 켜는 길을 알려 준다
//   R1 자산 한 줄의 까닭 — 이 에이전트에 적은 규칙과 넓게 적은 규칙을 가른다 · 몇 사람만 받는 것   R2 묶음 — 받는 것 먼저 · 빈 종류 없음
//   W  화면이 부르는 주소가 서버 정의에 같은 방법으로 있다 · 판정함과 설정에 칸이 서 있다 · 기본 에이전트는 물러나게 할 수 없다 · 관리 화면이 배정 칸을 쓴다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 200 })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

const M = {
  ...await loadAppModule("apps/builtin/agent-record/ui/access-model.ts", { "@lively/shell": "export * from './web/lib/ai-account-pane-view.ts';" }),
  ...await import(pathToFileURL(join(root, "public/app/lib/harness-rule-text.js")).href),   // 관리의 배정 칸이 쓰는 글
};
const NOW = Date.parse("2027-01-01T00:00:00Z"), after = (min) => new Date(NOW + min * 60_000).toISOString();
const nameOf = (id) => ({ u1: "유하나", u2: "유두리" })[id] ?? id;

// ── 권한 요청 ──
eq(M.choicesOf({ choices: ["deny", "always", "once", "conversation"] }), ["once", "conversation", "always", "deny"], "C1 좁은 것부터 · 거절이 끝");
eq(M.choicesOf({ choices: ["once", "deny"] }), ["once", "deny"], "C1 서버가 주지 않은 답(계속 허용)은 보이지 않는다");
eq([M.choicesOf({ choices: ["forever", "once"] }), M.choicesOf({}), M.choicesOf(null)], [["once"], [], []], "C1 모르는 답 · 빈 응답");
ok(["once", "conversation", "always", "deny"].every((c) => M.CHOICE_LABEL[c] && M.CHOICE_DONE[c]), "C1 답마다 단추 글과 끝난 뒤의 글이 있다");
const ASK = { confirm: true, labels: { once: "지우기", deny: "취소" }, choices: ["once", "deny"] };
eq([M.choiceLabel(ASK, "once"), M.choiceLabel(ASK, "deny"), M.choiceLabel({}, "once"), M.choiceLabel(null, "deny"), M.choiceLabel({ labels: { deny: "" } }, "deny")], ["지우기", "취소", "이번만 허용", "거절", "거절"], "C2 그 일의 단추 글자가 오면 그것으로, 없거나 비었으면 늘 쓰는 말로");
ok(!/지웠|바꿨|허용했/.test(M.choiceDone(ASK, "once")) && /바뀌지 않았/.test(M.choiceDone(ASK, "deny")) && M.choiceDone({}, "once") === M.CHOICE_DONE.once, "C2 본인 확인을 누른 뒤 «했다» 고 말하지 않는다 — 아직 한 것이 아니다");
const VIEW = code(read("apps/builtin/agent-record/ui/access.ts"));
// 책임자 승인 — 서버(v6/record/access.pendingFor)가 준 꼴 그대로. confirm 도 참이라 본인 확인으로 보이기 쉽다.
const SPON = (o = {}) => ({ kind: "sponsor", confirm: true, labels: { once: "지우기", deny: "거절" }, choices: ["once", "deny"], agent: { key: "agile", name: "스크럼 마스터" }, requester: "정해 둔 때", trigger: "schedule", ...o });
eq([M.askHead(SPON()), M.askHead(ASK), M.askHead({ kind: "data" }), M.askHead({ kind: "모르는 것" }), M.askHead(null)], ["책임자 승인", "본인 확인", "자료 읽기", "권한 요청", "권한 요청"], "C3 머리글 — 책임자가 정할 것을 «본인 확인» 이라 하지 않는다");
eq([SPON(), SPON({ trigger: "event", requester: "주문 봇" }), SPON({ trigger: "manual", requester: "유하나" }), SPON({ trigger: "app_call", requester: "유하나" }), SPON({ trigger: "", requester: "유하나" }), SPON({ trigger: "", requester: "" }), { kind: "tool", trigger: "message", requester: "유하나", agent: { name: "리브" } }, {}].map(M.askFrom),
  ["스크럼 마스터 · 정해 둔 업무", "스크럼 마스터 · 바깥에서 온 신호", "스크럼 마스터 · 유하나 님 · 지금 실행", "스크럼 마스터 · 유하나 님 · 앱의 부탁", "스크럼 마스터 · 유하나 님의 부탁", "스크럼 마스터", "리브 · 유하나 님의 부탁", ""], "C3 어느 일에서 나왔나 — 정해 둔 업무를 «정해 둔 때 님의 부탁» 이라 하지 않는다");
ok(/에이전트의 이름으로 했어요/.test(M.choiceDone(SPON(), "once")) && !/이어서/.test(M.choiceDone(SPON(), "once")) && /거절했어요/.test(M.choiceDone(SPON(), "deny")) && M.choiceLabel(SPON(), "deny") === "거절", "C3 허용하면 그 자리에서 했다고 말한다 — 서버가 하지 못했으면 이 말 대신 그 까닭이 온다");
ok(/cardHead\(askHead\(x\), askFrom\(x\), x\.askedAt\)/.test(VIEW) && /forSponsor\(x\) \? el\('p'/.test(VIEW), "C3 카드가 그 머리글과 «허용하면 바로 해요» 를 보인다");
ok(/choiceLabel\(x, c\)/.test(VIEW) && /x\.detail \?/.test(VIEW) && /\[x\.audienceText, deadlineText/.test(VIEW), "C2 판정함 카드가 덧붙임을 보이고 빈 줄을 두지 않는다");
eq([M.leftText(after(14 * 1440), NOW), M.leftText(after(14 * 1440 - 1), NOW), M.leftText(after(2 * 1440), NOW), M.leftText(after(2 * 1440 - 1), NOW)], ["14일 남음", "13일 남음", "2일 남음", "47시간 남음"], "L1 날 — 이틀부터 날로 센다");
eq(M.deadlineText(after(14 * 1440), NOW), "14일 안에 정하지 않으면 요청이 끝나요.", "L1 책임자의 기한");
eq([M.leftText(after(24 * 60), NOW), M.leftText(after(61), NOW), M.leftText(after(59), NOW), M.leftText(after(2), NOW)], ["24시간 남음", "1시간 남음", "59분 남음", "2분 남음"], "L1 시간 · 분");
eq([M.leftText(after(1), NOW), M.leftText(after(0), NOW), M.leftText(after(-5), NOW), M.leftText("", NOW), M.leftText(null, NOW), M.leftText("엉뚱", NOW)], Array(6).fill("곧 끝나요"), "L1 1분 이하 · 지남 · 빈 값 · 못 읽는 값");
eq([M.deadlineText(after(23 * 60 + 59), NOW), M.deadlineText(after(5), NOW), M.deadlineText(after(0), NOW), M.deadlineText(null, NOW)], ["23시간 안에 정하지 않으면 요청이 끝나요.", "5분 안에 정하지 않으면 요청이 끝나요.", "곧 요청이 끝나요.", "곧 요청이 끝나요."], "L1 정할 수 있는 기한");
eq(M.grantLine({ lifetime: "once", expiresAt: after(90), used: 0, requester: "유하나" }, NOW), "이번 일에만 · 1시간 남음 · 아직 쓰지 않음 · 유하나 님의 부탁", "G1 이번 일");
eq(M.grantLine({ lifetime: "conversation", expiresAt: after(30), used: 3 }, NOW), "이 대화에서 · 30분 남음 · 3번 씀", "G1 대화 · 부탁한 사람 없음");

// ── 실행 계정 ──
eq(M.availabilityLine({ available: true, code: "ready", message: "실행 중" }), { tone: "live", head: "지금 쓸 수 있어요", lines: [] }, "A1 쓸 수 있음");
eq(M.availabilityLine({ available: false, code: "no_account", message: "키가 없습니다", fix: { who: "admin", text: "관리자가 등록합니다" } }), { tone: "bad", head: "지금은 쓸 수 없어요", lines: ["키가 없습니다", "관리자가 등록합니다"] }, "A1 없음 — 까닭과 할 일");
const unknown = M.availabilityLine({ available: false, code: "unknown", message: "확인하지 못했습니다", fix: null });
ok(unknown.tone === "watch" && /확인하지 못했어요/.test(unknown.head), "A1 확인하지 못한 것을 «쓸 수 없음» 이라 말하지 않는다", unknown);
ok(M.availabilityLine(undefined).tone === "watch" && M.availabilityLine(null).lines.length === 0, "A1 응답이 없어도 던지지 않는다");
// 차례(#6745) — 서버(capabilities/agent-access.accountView)가 준 꼴 그대로.
const acct = (provider, id, o = {}) => ({ account: { kind: "login", provider, id }, id: `login:${provider}:${id}`, owner: "u1", owner_name: "유하나", name: null, schedulesOnly: false, mine: false, state: { code: "ready", until: null }, ...o });
const KEYROW = { account: { kind: "key", provider: "anthropic", id: "workspace" }, owner: null, owner_name: null, name: null, schedulesOnly: false, state: { code: "ready", until: null } };
const steps = (d) => M.accountSteps(d).map((x) => [x.title, x.lines.map((l) => l.text)]);
const FULL = { provider: "anthropic", manages: true, is_admin: true, keys: true, daily_tokens: 5000000, assigned: [acct("anthropic", "u1"), acct("anthropic", "u2", { owner_name: "유두리", mine: true })], workspace: [acct("anthropic", "u3", { owner_name: "유서이" }), acct("openai", "u4"), KEYROW] };
eq(steps(FULL), [["요청한 사람의 계정", ["사람이 시킨 일에만"]], ["할당된 계정", ["유하나 님의 Claude", "내 Claude"]], ["워크스페이스 계정", ["유서이 님의 Claude"]], ["API 키", ["에이전트를 모두 합쳐 하루 500만 토큰까지"]]], "A2 차례 넷 — 이 에이전트의 모델에 맞는 계정만 보인다(ChatGPT 는 빠진다)");
eq(steps({ ...FULL, provider: "openai" }), [["요청한 사람의 계정", ["사람이 시킨 일에만"]], ["할당된 계정", ["없음"]], ["워크스페이스 계정", ["유하나 님의 ChatGPT"]]], "A3 ChatGPT 로 도는 에이전트 — API 키 줄이 없다");
eq(steps({ ...FULL, assigned: [], workspace: [], daily_tokens: 0 }), [["요청한 사람의 계정", ["사람이 시킨 일에만"]], ["할당된 계정", ["없음"]], ["워크스페이스 계정", ["없음"]], ["API 키", ["등록된 키 없음"]]], "A4 아무것도 없으면 없다고 말한다");
eq(steps({ provider: "anthropic", manages: false, assigned: [acct("anthropic", "u1", { mine: true })] }).map((x) => x[1][0]), ["사람이 시킨 일에만", "내 Claude", "모든 에이전트가 함께 써요"], "A5 책임자가 아니면 내가 할당한 것만 · 나머지 이름은 모른다");
eq(steps({ provider: "anthropic", manages: false, assigned: [] })[1][1], ["책임자와 관리자가 봐요"], "A5 할당한 것이 없으면 누가 볼 수 있는지 말한다 — 없다고 하지 않는다");
const hurt = M.accountSteps({ ...FULL, assigned: [acct("anthropic", "a", { state: { code: "login" } }), acct("anthropic", "b", { state: { code: "changed" } }), acct("anthropic", "c", { schedulesOnly: true })], workspace: [{ ...KEYROW, state: { code: "limit", until: null } }] });
eq([hurt[1].lines.map((l) => [l.text, l.bad]), hurt[3].lines[0]], [[["유하나 님의 Claude · 로그인 만료", true], ["유하나 님의 Claude · 계정이 바뀌어 다시 할당해야 해요", true], ["유하나 님의 Claude · 주인이 만든 정기 업무에만", false]], { text: "에이전트를 모두 합쳐 하루 500만 토큰까지 · 한도 초과", bad: true }], "A6 못 쓰는 까닭과, 예전에 지정해 둔 계정의 범위를 말한다");
eq([M.accountSteps(null).length, hurt[1].lines.every((l) => l.id)], [3, true], "A6 응답이 비어도 던지지 않는다 · 할당한 줄에는 해제할 id 가 있다");
// 실행 한 줄의 계정 — ai-accounts/note.noteView 의 꼴
const V = await import(pathToFileURL(join(root, "public/app/lib/ai-account-pane-view.js")).href), seen = (o) => ({ kind: "login", provider: "anthropic", owner_name: "유하나", name: null, ...o });
eq([V.runAccountText({ ...seen(), why: "requester", passed: [] }), V.runAccountText({ ...seen(), why: "assigned", passed: [] }), V.runAccountText({ ...seen({ owner_name: null, name: "운영팀 Max" }), why: "workspace", passed: [] }), V.runAccountText({ ...seen({ provider: "openai", owner_name: "유두리" }), why: "workspace", passed: [{ ...seen(), code: "limit", until: null }] }), V.runAccountText({ ...seen({ kind: "key", owner_name: null }), why: "workspace", passed: [] }), V.runAccountText(undefined)],
  ["유하나 님의 Claude · 요청한 사람의 계정", "유하나 님의 Claude · 할당된 계정", "운영팀 Max · 워크스페이스 계정", "유두리 님의 ChatGPT · 유하나 님의 Claude 한도 초과", "API 키 · 쓸 수 있는 구독 없음", null], "N1 실행이 쓴 계정과 까닭 — 앞 차례가 막혀 넘어왔으면 그것을 말한다");
eq(V.runAccountText({ ...seen({ provider: "openai", owner_name: "유두리" }), why: "workspace", passed: [{ ...seen(), code: "plan", until: null }] }), "유두리 님의 ChatGPT · 유하나 님의 Claude 구독을 쓸 수 없음", "N1b ★ 앞 계정의 구독이 막혀 넘어왔으면 그것을 말한다 — 로그인이 만료됐다고 하지 않는다");
eq([V.countText(5000000), V.countText(200000000), V.countText(12345)], ["500만", "2억", "12,345"], "N2 큰 수를 읽는 글");

// ── 조사 ──
eq([["리브", "이", "가"], ["라온", "이", "가"], ["리브", "으로", "로"], ["라온", "으로", "로"], ["하늘", "으로", "로"], ["하늘", "을", "를"], ["Liv", "을", "를"], ["", "이", "가"]].map(([w, a, b]) => M.josa(w, a, b)),
  ["가", "이", "로", "으로", "로", "을", "을(를)", "이(가)"], "J1 받침 · ㄹ 받침 뒤의 «로» · 한글이 아니면 둘 다");

// ── 받는 자산 ──
eq([
  M.assetWhy({ rule: "forbid", own_rule: "forbid", on: false }), M.assetWhy({ rule: "forbid", own_rule: null, on: false }), M.assetWhy({ rule: "forbid", own_rule: "on", on: false }), M.assetWhy({ rule: "on", own_rule: "on", on: true }),
  M.assetWhy({ rule: "off", own_rule: "off", on: false }), M.assetWhy({ rule: "require", own_rule: null, on: true }), M.assetWhy({ rule: "off", own_rule: null, on: false }), M.assetWhy({ own: true, on: true }), M.assetWhy({ on: true }),
  M.assetWhy({ on: false, some_members: true }), M.assetWhy({ on: false }),
], ["이 에이전트에게 금지했어요", "워크스페이스가 금지했어요", "워크스페이스가 금지했어요", "이 에이전트에게 배정했어요", "이 에이전트에게 껐어요", "워크스페이스 배정으로 받아요", "워크스페이스 배정으로 꺼져 있어요", "이 에이전트의 것이에요",
  "모두가 받는 것이라 이 에이전트도 받아요", "몇 사람만 받는 것이라 싣지 않아요", "배정하지 않아 받지 않아요"], "R1 까닭 — 직접 적은 규칙과 넓게 적은 규칙을 가른다");
eq(M.assetGroups([{ kind: "skill", label: "나", on: false }, { kind: "skill", label: "가", on: false }, { kind: "skill", label: "하", on: true }, { kind: "hook", label: "훅", on: true }, { kind: "이상함", label: "x", on: true }]).map((g) => [g.kind, g.on, g.rows.map((r) => r.label)]),
  [["skill", 1, ["하", "가", "나"]], ["hook", 1, ["훅"]]], "R2 받는 것 먼저 · 이름 차례 · 빈 종류와 모르는 종류는 없다");
eq(["session_hook", "paired_hook", "person_only", "other_harness", "empty", "unread_tools", "모르는 까닭"].map((not_carried) => M.assetWhy({ rule: "require", own_rule: "require", on: true, not_carried })),
  ["사람의 작업 세션에 붙는 훅이라 싣지 않아요. 이 에이전트에게 따로 배정하면 돌아요", "함께 돌아야 하는 훅이 실행에서 돌지 않아 싣지 않아요", "사람만 부르는 것이라 싣지 않아요", "다른 AI 도구 전용이라 싣지 않아요", "본문이 비어 있어 싣지 않아요", "적어 둔 도구를 읽지 못해 싣지 않아요. 도구 이름만 적으면 실려요", "실행에 싣지 않아요"], "R4 배정했지만 실리지 않는 까닭 — «배정했어요» 로만 끝내지 않는다");
ok(M.assetWhy({ rule: "forbid", own_rule: "forbid", on: false, not_carried: "session_hook" }) === "이 에이전트에게 금지했어요", "R4 받지 않는 것은 배정의 까닭을 말한다");
eq(M.assetGroups([{ kind: "hook", label: "가 통제", on: true, not_carried: "session_hook" }, { kind: "hook", label: "나", on: false, not_carried: "session_hook" }, { kind: "skill", label: "다", on: true, not_carried: "paired_hook" }, { kind: "skill", label: "라", on: true, not_carried: null }]).map((g) => [g.kind, g.on, g.idle, g.rows.map((r) => r.label)]),
  [["skill", 1, 1, ["라", "다"]], ["hook", 0, 1, ["가 통제", "나"]]], "R4 «받음» 은 실행에 정말 실리는 것만 센다");
ok(["all:", "agents:", "agent:liv"].every((s) => /구성원이 부탁한 일과 정해 둔 업무에서만/.test(M.ruleHint("hook", "require", s))) && ["people:", "team:3", "member:u1", ""].every((s) => !/정해 둔 업무/.test(M.ruleHint("hook", "require", s)))
  && !/정해 둔 업무/.test(M.ruleHint("skill", "require", "agent:liv")) && !/정해 둔 업무/.test(M.ruleHint("tool", "forbid", "agent:liv")) && !/정해 둔 업무/.test(M.ruleHint("hook", "off", "agent:liv")), "R5 훅 · 서브에이전트 · 커맨드를 에이전트에게 배정할 때만 어느 실행에서 도는지 알린다");
ok(M.AGENT_RULE_CHOICES[0].value === "" && ["forbid", "require", "on", "off"].every((r) => M.RULE_LABEL[r] && M.RULE_HINT[r]), "R1 «기본값» 은 규칙을 지우는 것이다 · 규칙마다 이름과 설명이 있다");

ok(["forbid", "require", "on", "off"].every((r) => M.ruleHint("opening", r) && !/본인/.test(M.ruleHint("opening", r))) && /본인이 끌 수 있습니다/.test(M.ruleHint("skill", "on")) && /화면에서 직접/.test(M.ruleHint("tool", "forbid")) && M.ruleHint("tool", "off") === "", "R3 배정 설명 — 시작 문구에는 본인이 켜고 끄는 자리가 없다 · 도구는 뜻이 다르다");

ok(/ 에이전트도 이 배정을 기본값으로 따릅니다/.test(M.ruleHint("skill", "off", "people:")) && / 에이전트도 이 도구를 기본으로는 쓰지 않습니다/.test(M.ruleHint("tool", "forbid", "people:")) && / 에이전트도 이 배정을 기본값으로 따릅니다/.test(M.ruleHint("hook", "on", "people:")) && !/기본 에이전트/.test(["skill", "tool", "hook"].map((k) => M.ruleHint(k, "forbid", "people:")).join()) && M.ruleHint("tool", "off", "people:") === "", "R6 사람 전체의 배정은 에이전트도 따른다고 알린다 — 훅 · 서브에이전트 · 커맨드도");

// ── 손발 — 구성원과 같은 기본 도구 ──
const SPEC = { tools: ["bridge_post", "old_tool"], like_member: true, tools_off: ["knowledge_get"],
  member_tools: { own: ["project_list_v6", "knowledge_get", "knowledge_list", "zz"], confirm: [{ name: "knowledge_delete", title: "지식 지우기" }], shared: [{ name: "ext__a__b", title: "a: b", reads: true }] },
  tool_choices: [{ name: "knowledge_get", title: "지식 상세", description: "**한** 건", group: "지식" }, { name: "knowledge_list", title: "지식 목록", group: "지식" }, { name: "project_list_v6", title: "프로젝트 목록(v6)", group: "프로젝트와 태스크" }, { name: "bridge_post", title: "바깥에 쓰기", group: "바깥 앱" }] };
const names = (gs) => gs.map((g) => [g.label, g.rows.map((r) => `${r.title}${r.base ? "" : "+"}`)]);
eq(names(M.handGroups(SPEC, true)), [["지식", ["지식 상세", "지식 목록"]], ["프로젝트와 태스크", ["프로젝트 목록"]], ["그 밖", ["zz"]], ["확인을 받고 하는 일", ["지식 지우기"]], ["바깥 앱", ["a: b"]], ["저절로 켜지지 않는 것", ["바깥에 쓰기+"]], ["지금은 고를 수 없는 것", ["old_tool+"]]],
  "M1 켜 두면 저절로 쓰는 것이 분야별로 앞에, 확인 · 바깥 앱 · 저절로 켜지지 않는 것이 뒤에 — 사람이 읽는 이름으로");
eq(names(M.handGroups(SPEC, false)), [["지식", ["지식 상세+", "지식 목록+"]], ["프로젝트와 태스크", ["프로젝트 목록+"]], ["바깥 앱", ["바깥에 쓰기+"]], ["지금은 고를 수 없는 것", ["old_tool+"]]], "M1 끄면 고를 수 있는 것 전부 — 확인받는 일과 바깥 앱의 도구는 없다");
eq([names(M.handGroups({ ...SPEC, member_tools: null, tools: null }, true)).length, M.handGroups({}, true), M.handGroups(null, false)], [3, [], []], "M1 서버가 세지 못했거나 빈 응답이어도 던지지 않는다");
ok(M.handGroups(SPEC, true)[0].rows[0].about === "한 건" && M.handGroups(SPEC, true).filter((g) => g.note).map((g) => g.key).join() === "confirm,apps,more,gone", "M1 다루는 법이 다른 묶음에만 설명이 있다");
const [KN, , , CONF, APPS, MORE, GONE] = M.handGroups(SPEC, true), P = await loadAppModule("apps/builtin/agent-record/ui/model.ts");
const start = () => ({ tools: [...SPEC.tools], like_member: true, tools_off: [...SPEC.tools_off] }), after2 = (f) => { const n = start(); f(n); return P.specPatch(start(), n); };
eq([KN.rows.map((r) => M.handOn(r, start())), M.handOn(CONF.rows[0], start()), M.handOn(APPS.rows[0], start()), M.handOn(MORE.rows[0], start())], [[false, true], true, true, true], "M2 뺀 것만 꺼져 보인다 · 확인받는 일과 바깥 앱도 저절로 켜져 있다");
eq(after2((n) => M.setHands([KN.rows[1]], false, n)), { tools_off: ["knowledge_get", "knowledge_list"] }, "M2 기본에 드는 것의 체크를 풀면 뺀 목록에 든다 — 고른 목록은 그대로");
eq(after2((n) => M.setHands([KN.rows[0]], true, n)), { tools_off: [] }, "M2 다시 체크하면 뺀 목록에서 빠진다");
eq([after2((n) => M.setHands(MORE.rows, false, n)), after2((n) => { M.setHands(MORE.rows, false, n); M.setHands(MORE.rows, true, n); })], [{ tools: ["old_tool"] }, {}], "M2 저절로 켜지지 않는 것은 고른 목록만 바꾼다 · 처음대로 돌리면 저장할 것이 없다");
eq([after2((n) => { M.setHands(KN.rows, false, n); M.setHands(KN.rows, false, n); }).tools_off, after2((n) => M.setHands([...KN.rows, ...CONF.rows, ...APPS.rows], true, n)).tools_off], [["knowledge_get", "knowledge_list"], []], "M2 묶음 통째로 — 두 번 빼도 겹쳐 적히지 않는다");
{ const both = { tools: ["knowledge_list"], like_member: true, tools_off: [] }, r = KN.rows[1]; M.setHands([r], false, both);
  eq([both, M.handOn(r, both), M.handOn(r, { tools: ["knowledge_list"], tools_off: ["knowledge_list"] })], [{ tools: [], like_member: true, tools_off: ["knowledge_list"] }, false, true], "M2 예전에 따로 골라 둔 것도 체크를 풀면 정말 빠진다 — 뺀 목록에만 적으면 서버는 계속 준다"); }
eq(after2((n) => M.setHands(GONE.rows, false, n)), { tools: ["bridge_post"] }, "M2 지금은 고를 수 없는 것도 풀 수 있다");
{ const never = { tools: null, like_member: false }, [one] = M.handGroups(SPEC, false); M.setHands([one.rows[0]], false, never); const still = never.tools; M.setHands([one.rows[0]], true, never); eq([still, never.tools, never.tools_off], [null, ["knowledge_get"], undefined], "M2 아직 고르지 않은 에이전트 — 푸는 것으로 «정했다» 가 되지 않는다"); }
eq([M.handsCount(M.handGroups(SPEC, true), start()), M.handsCount(M.handGroups({ ...SPEC, tools: null }, true), { tools: null, like_member: true, tools_off: [] }), M.handsCount(M.handGroups(SPEC, false), { tools: SPEC.tools, like_member: false }), M.handsCount(M.handGroups(SPEC, false), { tools: [] }), M.handsCount([], { tools: null })], ["구성원과 같음 · 1개 뺌 · 1개 더함", "구성원과 같음", "1개", "0개", "아직 고르지 않음"], "M4 칸 머리의 수 — 지금은 고를 수 없는 것은 쓰는 것으로 세지 않는다");

const RULED = { ...SPEC, tools: ["bridge_post", "knowledge_list", "old_tool"], tools_off: ["zz"], tool_rules: { on: ["bridge_post", "zz", "knowledge_delete", "knowledge_get"], off: ["knowledge_list", "project_list_v6", "knowledge_delete", "bridge_post"], forbid: ["ext__a__b"], denied: ["knowledge_get"] } };
const byName = (gs) => Object.fromEntries(gs.flatMap((g) => g.rows).map((r) => [r.name, r])), RR = byName(M.handGroups(RULED, true)), rnow = () => ({ tools: [...RULED.tools], like_member: true, tools_off: [...RULED.tools_off] });
eq(Object.values(RR).map((r) => [r.name, r.fixed ?? (r.pick ? "pick" : ""), M.handOn(r, rnow()), M.handUsed(r, rnow())]),
  [["knowledge_get", "off", false, false], ["knowledge_list", "pick", true, true], ["project_list_v6", "pick", false, false], ["zz", "on", true, true], ["knowledge_delete", "off", false, false], ["ext__a__b", "off", false, false], ["bridge_post", "on", true, true], ["old_tool", "", true, false]],
  "★ M5 배정이 체크보다 앞선다 — 켬은 뺀 것도 쓰게 하고, 끔은 고른 것만 쓰게 하고, 금지와 금지한 결정은 쓰지 못한다");
eq(["knowledge_get", "knowledge_list", "zz", "knowledge_delete", "ext__a__b", "old_tool"].map((n) => RR[n].why), ["금지한 결정에 묶여 쓰지 못해요", "배정이 기본에서 뺐어요. 고르면 써요", "배정으로 늘 써요", "배정으로 꺼 두었어요", "배정으로 금지했어요", undefined], "M5 까닭을 적는다 — 골라 넣을 수 없는 도구를 «고르면 써요» 라고 하지 않는다");
{ const n = rnow(); M.setHands(Object.values(RR), false, n); const off = structuredClone(n); M.setHands(Object.values(RR), true, n);
  eq([off, n], [{ tools: ["bridge_post"], like_member: true, tools_off: ["zz"] }, { tools: ["bridge_post", "knowledge_list", "project_list_v6", "old_tool"], like_member: true, tools_off: ["zz"] }], "★ M5 한꺼번에 바꿔도 배정이 정한 것은 그대로다 · 기본에서 빠진 것은 고른 목록에 든다"); }
eq(Object.values(byName(M.handGroups(RULED, false))).map((r) => [r.name, r.fixed ?? "", M.handUsed(r, { ...rnow(), like_member: false })]), [["knowledge_get", "off", false], ["knowledge_list", "", true], ["project_list_v6", "", false], ["bridge_post", "on", true], ["old_tool", "", false]], "M5 스위치를 꺼도 켬과 금지는 그대로 선다 · 끔은 고른 것에 힘이 없다");
eq(Object.values(byName(M.handGroups({ ...SPEC, tool_rules: undefined }, true))).some((r) => r.fixed || r.pick || r.why), false, "M5 서버가 배정을 주지 않으면(옛 서버) 종전 그대로");
const many = (n, o = {}) => M.handsOver({ tools: Array.from({ length: n }, (_, i) => `t${i}`), like_member: true, ...o });
ok(many(60) === null && M.handsOver({ tools: null }) === null && /60개까지예요\. 지금 61개를 골라 저장할 수 없어요\.$/.test(many(61)) && /\[구성원과 같은 기본 도구 쓰기\]를 켜고/.test(many(61, { like_member: false })), "M6 60개를 넘기면 저장이 거절되기 전에 말한다 — 스위치가 꺼져 있으면 켜는 길을 알려 준다", [many(61), many(61, { like_member: false })]);
eq(Number(/export const AGENT_TOOLS_MAX = (\d+);/.exec(read("src/v6/record/agent-spec.ts"))?.[1]), M.HANDS_MAX, "M6 서버의 수와 같다");
const TXT = M.MEMBER_TOOLS_TEXT, HANDS = code(read("apps/builtin/agent-record/ui/hands.ts")), PAGE = code(read("apps/builtin/agent-record/ui/app.ts"));
ok(/정해 둔 업무/.test(TXT.who) && /1:1 대화/.test(TXT.ask) && /승인 요청에 14일/.test(TXT.ask) && /채널에서는 하지 않아요/.test(TXT.ask) && !/지우기/.test(TXT.not.replace("워크스페이스를 만들거나 지우기", "")) && ["who", "not"].every((k) => HANDS.includes(`MEMBER_TOOLS_TEXT.${k}`)), "M3 정해 둔 업무에서도 쓴다고, 되돌리기 어려운 일은 누가 확인하는지 말한다");
ok(/now\.like_member = b\.checked; draw\(\); dirty\(\)/.test(HANDS) && /setHands\(\[r\], box\.checked, now\); changed\(\)/.test(HANDS) && /handsTile\(spec, now, dirty\)/.test(PAGE) && /tools_off: spec\.tools_off \?\? \[\]/.test(PAGE), "M2 켜고 끄거나 체크하면 저장할 것이 된다");
ok(/\.\.\.\(r\.fixed \? \{ disabled: 'true' \} : \{\}\)/.test(HANDS) && /free = g\.rows\.filter\(\(r\) => !r\.fixed\)/.test(HANDS) && /setHands\(free, /.test(HANDS) && /r\.why \?\? toolNeedsGrant/.test(HANDS) && /over\.textContent = handsOver\(now\)/.test(HANDS), "M5 · M6 배정이 정한 줄은 잠그고 까닭을 보인다 · 묶음 단추는 바꿀 수 있는 것만 바꾼다 · 넘친 것을 말한다");
ok(/all\.setAttribute\('aria-label', `\$\{g\.label\} 묶음 모두 /.test(HANDS), "M2 묶음 단추를 소리로 들어도 어느 묶음인지 안다");
ok(/ChatGPT 계정으로 실행하면 모두가 받는 훅은 적용되지 않아요/.test(M.WITH_COMPUTER_NOTE), "M3 받는 것 칸이 ChatGPT 계정으로 도는 실행의 훅을 말한다");

// ── 배선 ──
const UI = code(read("apps/builtin/agent-record/ui/access.ts")), APP = code(read("apps/builtin/agent-record/ui/app.ts")), ADMIN = code(read("web/admin-harness-rules.ts"));
const norm = (p) => p.replace(/\$\{[^}]*\}/g, ":x").replace(/:[a-z_]+/g, ":x").replace(/\?.*$/, "");
const routes = new Set();
for (const f of ["src/capabilities/agent-access.ts", "src/capabilities/delivery/harness-rules.ts"]) for (const m of read(f).matchAll(/method: "(GET|POST)", paths: \["([^"]+)"\]/g)) routes.add(`${m[1]} ${norm(m[2])}`);
const calls = new Set();
for (const src of [UI, ADMIN]) {
  for (const m of src.matchAll(/(?<![\w.])api\((`|')(\/api\/ui\/(?:record\/access|org\/harness-rules)[^`']*)\1(, \{ method: 'POST')?/g)) calls.add(`${m[3] ? "POST" : "GET"} ${norm(m[2])}`);
  for (const m of src.matchAll(/(?<![\w.])post\('(\/api\/ui\/[^']+)'/g)) calls.add(`POST ${norm(m[1])}`);
  for (const m of src.matchAll(/(?<![\w.])send\([a-z]+, '(\/api\/ui\/[^']+)'/g)) calls.add(`POST ${norm(m[1])}`);
  for (const m of src.matchAll(/(api|post|send)\((?:[a-z]+, )?agentPath\(key, '([^']+)'\)/g)) calls.add(`${m[1] === "api" ? "GET" : "POST"} /api/ui/record/agents/:x/${m[2]}`);
}
ok(routes.size >= 11, "W 서버 정의에서 주소를 읽었다(관측 장치가 살아 있다)", [...routes]);
ok(calls.size >= 10 && [...calls].every((c) => routes.has(c)), "W 화면이 부르는 주소가 서버 정의에 같은 방법으로 있다", [...calls].filter((c) => !routes.has(c)));
const need = ["GET /api/ui/record/access", "POST /api/ui/record/access/decide", "POST /api/ui/record/access/revoke", ...["account", "personal-use", "assets"].map((x) => `GET /api/ui/record/agents/:x/${x}`), ...["account/keys", "personal-use"].map((x) => `POST /api/ui/record/agents/:x/${x}`), "GET /api/ui/org/harness-rules", "POST /api/ui/org/harness-rules"];
ok(need.every((c) => calls.has(c)), "W 보기 · 판정 · 거두기 · 계정 · 동의 · 배정을 모두 부른다", need.filter((c) => !calls.has(c)));
ok(/access\.pending\.map\(\(x\) => accessCard\(x, redraw\)\)/.test(APP) && /grantList\(access\.grants, redraw, true\)/.test(APP) && /\+ access\.pending\.length/.test(APP), "W 판정함에 요청과 허용이 서고 · 목록의 숫자가 요청까지 센다");
ok(/access\.pending\.map\(\(x\) => \(\{ kind: 'access', title: x\.title \}\)\), \.\.\.mineFor/.test(APP) && /access: '권한 요청'/.test(read("apps/builtin/agent-record/ui/model.ts")), "W 에이전트 화면의 «내 차례» 가 권한 요청을 센다");
ok(["grantsTile(o)", "personalUseTile(o)", "accountTile(o)", "assetsTile(o)"].every((x) => APP.includes(x)), "W 설정에 네 칸이 선다");
ok(/a\.default \? \[\] : \['retired'\]/.test(APP) && !/지시 · 스킬 · 훅은 조직 하네스 그대로예요/.test(APP), "W 기본 에이전트는 진짜 카드로 보이고 · 물러나게 하는 단계를 고를 수 없다");
ok(!/account_owner|sponsor_member/.test(UI), "W 계정 칸이 책임자를 바꾸지 않는다");
const AI = read("src/capabilities/ai-accounts.ts"), said = [...UI.matchAll(/`\$\{ACCOUNTS\}(\/[a-z]+)`/g)].map((m) => m[1]);
eq([said.sort(), said.every((p) => AI.includes(`"${p}"`)), V.ACCOUNTS], [["/assign", "/unassign"], true, "/api/ui/ai/accounts"], "W 할당과 해제는 AI 계정의 길로 부르고, 그 길이 서버에 있다");
const uses = { "web/admin-hooks-assets.ts": ["harnessRulesField(a.kind || 'skill', a.id, isNew)", "harnessRulesField('hook', h.id, isNew)"], "web/admin-injection.ts": ["harnessRulesField('opening', name)"], "web/context-tools.ts": ["harnessRulesField('tool', name)"], "web/admin-tools.ts": ["harnessRulesField('tool', t.name, isNew)"] };
ok(Object.entries(uses).every(([f, xs]) => xs.every((x) => read(f).includes(x))), "W 스킬 · 훅 · 시작 문구 · 도구 화면이 같은 배정 칸을 쓴다");
ok(/it\.policy === 'require'/.test(read("web/me-assets.ts")), "W 내 화면이 워크스페이스가 정한 것을 스위치 대신 말로 보인다");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
