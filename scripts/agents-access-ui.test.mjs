// 「에이전트」 앱의 권한 요청 · 허용 · 실행 계정 · 받는 자산(#6666) — 글과 셈(web/lib/agents-access.ts)을 값으로, 배선을 소스로 잰다.
//  실행: npm run build:web && node scripts/agents-access-ui.test.mjs
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   C1 누를 수 있는 답은 서버가 준 것만 · 좁은 것부터 · 거절이 끝 · 모르는 답은 단추가 되지 않는다
//   L1 남은 시간 — 시간 · 분 · 1분 이하 · 지남 · 빈 값 · 못 읽는 값(«NaN시간» 이 보이지 않는다)
//   G1 허용 한 줄 — 이번 일/대화 · 쓴 횟수 · 부탁한 사람 없음
//   A1 쓸 수 있음 · 없음 · 확인 못 함(없다고 말하지 않는다) · 응답 없음
//   A2 계정 이름 — 공용 키 · 공용 구독 · 개인(사람 이름)   A3 허락 — 필요 없음 · 내가 주인 · 남이 주인 · 아직
//   A4 고를 목록 — 지금 지정된 계정이 목록에 없으면 더한다(화면이 다른 계정을 «지금» 이라 보이지 않게)
//   R1 자산 한 줄의 까닭 — 이 에이전트에 적은 규칙과 넓게 적은 규칙을 가른다 · 몇 사람만 받는 것   R2 묶음 — 받는 것 먼저 · 빈 종류 없음
//   W  화면이 부르는 주소가 서버 정의에 같은 방법으로 있다 · 판정함과 설정에 칸이 서 있다 · 기본 에이전트는 물러나게 할 수 없다 · 관리 화면이 배정 칸을 쓴다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 200 })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

const M = await import(pathToFileURL(join(root, "public/app/lib/agents-access.js")).href);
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
const VIEW = code(read("web/v2/agents-access.ts"));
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
const SHARED = { kind: "shared", provider: "anthropic" }, KEY = { kind: "workspace_key", provider: "anthropic" }, SEAT = { kind: "service_seat", provider: "anthropic", memberId: "svc" }, ANA = { kind: "member", provider: "anthropic", memberId: "u1" };
eq([M.accountLabel(KEY, nameOf), M.accountLabel(SEAT, nameOf), M.accountLabel(ANA, nameOf), M.accountLabel({ ...KEY, provider: "openai" }, nameOf), M.accountLabel(SHARED, nameOf)], ["워크스페이스 API 키", `${nameOf("svc")} 님의 구독(공용으로 지정)`, "유하나 님의 개인 계정", "워크스페이스 API 키(OpenAI)", "공용 구독"], "A2 계정의 이름");
eq(M.consentLine({ account: KEY, consent: { required: false } }, "u1", nameOf), null, "A3 공용 키는 허락이 없다");
const wait = { account: ANA, consent: { required: true, granted: false, uses: [] } }, given = { account: ANA, consent: { required: true, granted: true, uses: ["own_requests", "own_schedules"] } };
const mineWait = M.consentLine(wait, "u1", nameOf), otherWait = M.consentLine(wait, "u2", nameOf), mineOk = M.consentLine(given, "u1", nameOf), otherOk = M.consentLine(given, "u2", nameOf);
ok(mineWait.mine && !mineWait.ok && /허락하기 전에는 돌지 않아요/.test(mineWait.text) && !otherWait.mine && /유하나 님의 허락을 기다려요/.test(otherWait.text), "A3 아직 — 주인과 다른 사람에게 다른 말", [mineWait, otherWait]);
ok(mineOk.ok && /내가 직접 부탁한 일 · 내가 만든 정기 업무/.test(mineOk.text) && !otherOk.mine && /유하나 님이 직접 부탁한 일/.test(otherOk.text), "A3 허락함", [mineOk, otherOk]);
const choices = [{ account: KEY, label: "공용 키", needsConsent: false, availability: { available: true } }];
eq(M.accountOptions({ account: KEY, consent: {} }, choices, nameOf).map((x) => [x.label, x.available]), [["공용 키", true]], "A4 지금 계정이 목록에 있으면 그대로");
eq(M.accountOptions(wait, choices, nameOf).map((x) => [x.key, x.label, x.needsConsent]), [["member:anthropic:u1", "유하나 님의 개인 계정", true], ["workspace_key:anthropic", "공용 키", false]], "A4 지금 계정이 목록에 없으면 맨 앞에 더한다");
eq(M.optionNote(M.accountOptions(null, [{ account: {kind:"shared",provider:"anthropic"}, availability:{available:false,code:"no_account"} }], nameOf)[0], ""), " · 연결된 구독 없음", "공용 구독을 쓸 수 없는 이유를 표시한다");
eq(M.accountOptions(null, null, nameOf), [], "A4 빈 응답");
ok(new Set([KEY, SHARED, SEAT, ANA, { ...ANA, memberId: "u2" }, { ...KEY, provider: "openai" }].map(M.accountKey)).size === 6, "A4 다른 계정은 열쇠가 다르다");

eq([M.accountLabel(ANA, nameOf, "u1"), M.accountLabel(ANA, nameOf, "u2"), M.accountLabel(KEY, nameOf, "u1")], ["내 개인 계정", "유하나 님의 개인 계정", "워크스페이스 API 키"], "A2 내 계정이면 내 것이라고 말한다");
eq([{ key: "a", available: false, needsConsent: false }, { key: "b", available: true, needsConsent: false }, { key: "b", available: false, needsConsent: true }, { key: "b", available: false, needsConsent: false }].map((x) => M.optionNote(x, "a")),
  [" · 지금", "", "", " · 지금은 쓸 수 없음"], "A5 고르는 목록 — 허락만 남은 내 계정을 «쓸 수 없음» 이라 하지 않는다");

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
ok(/1:1 대화/.test(M.MEMBER_TOOLS_TEXT.ask) && /완전히 지우기/.test(M.MEMBER_TOOLS_TEXT.not) && !/^지우기/.test(M.MEMBER_TOOLS_TEXT.not) && /MEMBER_TOOLS_TEXT\.ask/.test(code(read("web/v2/agents-hands.ts"))), "M3 지우기는 1:1 에서 확인받아 한다고 말하고, 하지 않는 일에는 완전히 지우기만 적는다");
const HANDS = code(read("web/v2/agents-hands.ts"));
ok(/now\.like_member = b\.checked/.test(HANDS) && /like && has\.has\(r\.c\.name\)/.test(HANDS) && /handsTile\(spec, now, dirty\)/.test(code(read("web/v2/agents.ts"))), "M2 켜고 끄면 저장할 것이 되고, 이미 든 도구는 고르기에서 숨긴다");

// ── 배선 ──
const UI = code(read("web/v2/agents-access.ts")), APP = code(read("web/v2/agents.ts")), ADMIN = code(read("web/admin-harness-rules.ts"));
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
ok(routes.size >= 13, "W 서버 정의에서 주소를 읽었다(관측 장치가 살아 있다)", [...routes]);
ok(calls.size >= 11 && [...calls].every((c) => routes.has(c)), "W 화면이 부르는 주소가 서버 정의에 같은 방법으로 있다", [...calls].filter((c) => !routes.has(c)));
const need = ["GET /api/ui/record/access", "POST /api/ui/record/access/decide", "POST /api/ui/record/access/revoke", ...["account", "personal-use", "assets"].map((x) => `GET /api/ui/record/agents/:x/${x}`), ...["account", "account/consent", "account/revoke", "personal-use"].map((x) => `POST /api/ui/record/agents/:x/${x}`), "GET /api/ui/org/harness-rules", "POST /api/ui/org/harness-rules"];
ok(need.every((c) => calls.has(c)), "W 보기 · 판정 · 거두기 · 계정 · 동의 · 배정을 모두 부른다", need.filter((c) => !calls.has(c)));
ok(/access\.pending\.map\(\(x\) => accessCard\(x, redraw\)\)/.test(APP) && /grantList\(access\.grants, redraw, true\)/.test(APP) && /\+ access\.pending\.length/.test(APP), "W 판정함에 요청과 허용이 서고 · 목록의 숫자가 요청까지 센다");
ok(/access\.pending\.map\(\(x\) => \(\{ kind: 'access', title: x\.title \}\)\), \.\.\.mineFor/.test(APP) && /access: '권한 요청'/.test(read("web/lib/agents-model.ts")), "W 에이전트 화면의 «내 차례» 가 권한 요청을 센다");
ok(["grantsTile(o)", "personalUseTile(o)", "accountTile(o, members)", "assetsTile(o)"].every((x) => APP.includes(x)), "W 설정에 네 칸이 선다");
ok(/a\.default \? \[\] : \['retired'\]/.test(APP) && !/지시 · 스킬 · 훅은 조직 하네스 그대로예요/.test(APP), "W 기본 에이전트는 진짜 카드로 보이고 · 물러나게 하는 단계를 고를 수 없다");
ok(!/account_owner|sponsor_member/.test(UI), "W 계정 칸이 책임자를 바꾸지 않는다");
const uses = { "web/admin-hooks-assets.ts": ["harnessRulesField(a.kind || 'skill', a.id, isNew)", "harnessRulesField('hook', h.id, isNew)"], "web/admin-injection.ts": ["harnessRulesField('opening', name)"], "web/context-tools.ts": ["harnessRulesField('tool', name)"], "web/admin-tools.ts": ["harnessRulesField('tool', t.name, isNew)"] };
ok(Object.entries(uses).every(([f, xs]) => xs.every((x) => read(f).includes(x))), "W 스킬 · 훅 · 시작 문구 · 도구 화면이 같은 배정 칸을 쓴다");
ok(/it\.policy === 'require'/.test(read("web/me-assets.ts")), "W 내 화면이 워크스페이스가 정한 것을 스위치 대신 말로 보인다");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
