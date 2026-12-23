// 「에이전트」 앱의 권한 요청 · 허용 · 실행 계정 · 받는 자산(#6666) — 글과 셈(apps/builtin/agent-record/ui/access-model.ts · web/lib/harness-rule-text.ts)을 값으로, 배선을 소스로 잰다.
//  실행: npm run build:web && node scripts/agents-access-ui.test.mjs
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   C1 누를 수 있는 답은 서버가 준 것만 · 좁은 것부터 · 거절이 끝 · 모르는 답은 단추가 되지 않는다
//   L1 남은 시간 — 시간 · 분 · 1분 이하 · 지남 · 빈 값 · 못 읽는 값(«NaN시간» 이 보이지 않는다)
//   G1 허용 한 줄 — 이번 일/대화 · 쓴 횟수 · 부탁한 사람 없음
//   A1 쓸 수 있음 · 없음 · 확인 못 함(없다고 말하지 않는다) · 응답 없음
//   A2 차례 넷 — 이 에이전트의 모델에 맞는 계정만   A3 ChatGPT 로 도는 에이전트   A4 없음   A5 책임자가 아닌 사람   A6 못 쓰는 까닭 · 예전에 지정한 것
//   N1 실행 한 줄의 계정과 까닭 — 앞 차례가 막혔을 때 · 이름 없는 주인 · 키 · 기록 없음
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
ok(/choiceLabel\(x, c\)/.test(VIEW) && /x\.detail \?/.test(VIEW) && /\[x\.audienceText, deadlineText/.test(VIEW), "C2 판정함 카드가 덧붙임을 보이고 빈 줄을 두지 않는다");
eq([M.leftText(after(24 * 60), NOW), M.leftText(after(61), NOW), M.leftText(after(59), NOW), M.leftText(after(2), NOW)], ["24시간 남음", "1시간 남음", "59분 남음", "2분 남음"], "L1 시간 · 분");
eq([M.leftText(after(1), NOW), M.leftText(after(0), NOW), M.leftText(after(-5), NOW), M.leftText("", NOW), M.leftText(null, NOW), M.leftText("엉뚱", NOW)], Array(6).fill("곧 끝나요"), "L1 1분 이하 · 지남 · 빈 값 · 못 읽는 값");
eq([M.deadlineText(after(23 * 60 + 59), NOW), M.deadlineText(after(5), NOW), M.deadlineText(after(0), NOW), M.deadlineText(null, NOW)], ["23시간 안에 정하지 않으면 요청이 끝나요.", "5분 안에 정하지 않으면 요청이 끝나요.", "곧 요청이 끝나요.", "곧 요청이 끝나요."], "L1 정할 수 있는 기한");
eq(M.grantLine({ lifetime: "once", expiresAt: after(90), used: 0, requester: "유하나" }, NOW), "이번 일에만 · 1시간 남음 · 아직 쓰지 않음 · 유하나 님의 부탁", "G1 이번 일");
eq(M.grantLine({ lifetime: "conversation", expiresAt: after(30), used: 3 }, NOW), "이 대화에서 · 30분 남음 · 3번 씀", "G1 대화 · 부탁한 사람 없음");

// ── 실행 계정 ──
eq(M.availabilityLine({ available: true, code: "ready", message: "도는 중" }), { tone: "live", head: "지금 쓸 수 있어요", lines: [] }, "A1 쓸 수 있음");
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
  "모두가 받는 것이라 기본 에이전트도 받아요", "몇 사람만 받는 것이라 싣지 않아요", "배정하지 않아 받지 않아요"], "R1 까닭 — 직접 적은 규칙과 넓게 적은 규칙을 가른다");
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

ok(/기본 에이전트도 이 배정을 기본값으로 따릅니다/.test(M.ruleHint("skill", "off", "people:")) && /기본 에이전트도 이 도구를 기본으로는 쓰지 않습니다/.test(M.ruleHint("tool", "forbid", "people:")) && /기본 에이전트도 이 배정을 기본값으로 따릅니다/.test(M.ruleHint("hook", "on", "people:")) && M.ruleHint("tool", "off", "people:") === "", "R6 사람 전체의 배정은 기본 에이전트도 따른다고 알린다 — 훅 · 서브에이전트 · 커맨드도");

// ── 구성원과 같은 기본 도구 ──
eq(M.memberToolGroups({ own: ["project_list_v6", "knowledge_get", "zz"], shared: [{ name: "ext__a__b", title: "a: b" }] }, [{ name: "project_list_v6", title: "프로젝트 목록(v6)", group: "프로젝트 · 태스크" }, { name: "knowledge_get", title: "지식 상세", group: "지식" }]),
  [{ group: "프로젝트 · 태스크", names: ["프로젝트 목록"] }, { group: "지식", names: ["지식 상세"] }, { group: "그 밖", names: ["zz"] }, { group: "연결된 바깥 앱", names: ["a: b"] }], "M1 함께 쓰는 도구를 묶음마다 사람이 읽는 이름으로");
eq(M.memberToolGroups({ own: [], shared: [] }, []), [], "M1 없으면 빈 목록");
ok(/1:1 대화/.test(M.MEMBER_TOOLS_TEXT.ask) && /완전히 지우기/.test(M.MEMBER_TOOLS_TEXT.not) && !/^지우기/.test(M.MEMBER_TOOLS_TEXT.not) && /MEMBER_TOOLS_TEXT\.ask/.test(code(read("apps/builtin/agent-record/ui/hands.ts"))), "M3 지우기는 1:1 에서 확인받아 한다고 말하고, 하지 않는 일에는 완전히 지우기만 적는다");
const HANDS = code(read("apps/builtin/agent-record/ui/hands.ts"));
ok(/now\.like_member = b\.checked/.test(HANDS) && /like && has\.has\(r\.c\.name\)/.test(HANDS) && /handsTile\(spec, now, dirty\)/.test(code(read("apps/builtin/agent-record/ui/app.ts"))), "M2 켜고 끄면 저장할 것이 되고, 이미 든 도구는 고르기에서 숨긴다");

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
