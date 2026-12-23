// 꺼진 세션의 시간 자리 = 마지막으로 일한 때 (#5577, 원준 2026-12-11 신고) — 값으로 고정한다.
//  사양 · 엣지 표(F1~F9)는 스크래치패드 spec.md — 아래 이름의 번호가 그 행이다(서버 쪽 N1~N9 는 src/terminal/node-session-state.test.ts).
//
//  신고: 「스크럼·회고를 한눈에 보는 앱」(12/4 18:35 생성, 12/9 까지 대화)이 꺼져 있는 동안 왼쪽 칸 시간 묶음에서 12/4 자리에 섰다.
//   켜지면 「오늘」. 매니지드 실측: 꺼진 세션 928 중 44 건이 실제보다 이른 날에 섰다 — 전부 노드 세션이라 박스 활동 시각이
//   DB 에 없어(lastActive 없음) 만든 때로 폴백했다. 대화 기록은 그 대화가 마지막으로 움직인 때(last_seen)를 알고 있었다.
//  세션 행 조립(mergeSessions)을 값으로 불러 본다 — 화면의 두 묶음(홈 날짜 묶음 · [AI 세션] 시간별)이 모두 이 lastSeen 을 쓴다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT || root;   // 빨강 입증용 — 옛 소스 트리를 가리킬 수 있다
const read = (p) => readFileSync(join(SRC_ROOT, p), "utf8");
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL  ${name}${detail !== undefined ? " — 실제 " + JSON.stringify(detail) : ""}`);
};

//  sess-merge.ts 를 그대로 옮겨 부른다 — core.js(셸 전체)와 liv-work 만 갈아 끼우고, 상태 판정(session-status)은 진짜 빌드를 쓴다.
const status = await import(pathToFileURL(join(root, "public/app/session-status.js")).href);
globalThis.__sm = { state: { me: { userId: "wonjoon-jang" } }, status, taskMarkOf: () => null,
  isWinNodePlatform: () => false, nodePlatformOf: () => null };
const js = ts.transpileModule(read("web/v2/sess-merge.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace(/import \{[^}]*\} from '\.\.\/core\.js';/, "const { state } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/session-status\.js';/, "const { sessIsDead, sessLabel, sessStateKey, stoppedDotKey, stoppedIsPast } = globalThis.__sm.status;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/liv-work\.js';[^\n]*/, "const { taskMarkOf } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/node-platform\.js';/, "const { isWinNodePlatform, nodePlatformOf } = globalThis.__sm;");
assert.ok(!/^import /m.test(js), "옮긴 모듈에 남은 import 가 없다(배선 — 갈아 끼우기가 먹었다)");
const { mergeSessions } = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
const { sessGroupKey } = await import(pathToFileURL(join(root, "public/app/lib/sess-all.js")).href);

const at = (d, h = 12, m = 0) => new Date(2026, 11, d, h, m).getTime();   // 2026-12-<d> 이 기기 시각(ms)
const sec = (ms) => Math.floor(ms / 1000);
/** 꺼진 박스(복원 가능) — 서버가 DB 행으로 내는 모양(sessions.ts 의 죽은 행). lastActive 는 DB last_busy 다. */
const deadBox = (over = {}) => ({
  id: "box-wonjoon-jang-aaaa1111", label: "스크럼·회고를 한눈에 보는 앱", projectId: 5918, owner: "wonjoon-jang", owned: true,
  agentState: "offline", restorable: true, attached: false, created: sec(at(4, 18, 35)), claudeSessionId: "conv-a", ...over,
});
const aliveBox = (over = {}) => deadBox({ id: "box-wonjoon-jang-bbbb2222", agentState: "idle", restorable: undefined, ...over });
/** 대화 기록 행(v6/sessions) — last_seen = 그 대화가 마지막으로 움직인 때. */
const logRow = (over = {}) => ({ session_id: "conv-a", name: "스크럼·회고를 한눈에 보는 앱", title: "스크럼·회고", project_id: 5918,
  first_seen: new Date(at(4, 18, 35)).toISOString(), last_seen: new Date(at(9, 17)).toISOString(), ...over });
const one = (live, logs) => { const out = mergeSessions(live, logs); assert.equal(out.length, 1, "한 줄로 접힌다"); return out[0]; };

// 배선 — 시험 재료가 정말 «꺼진 박스» 로 읽힌다(살아 있는 줄로 읽히면 아래 단언이 엉뚱한 갈래를 본다)
ok(status.sessIsDead(deadBox()) === true && status.sessIsDead(aliveBox()) === false, "배선 재료 — deadBox 는 꺼진 박스 · aliveBox 는 살아 있는 박스");

{ const s = one([deadBox()], [logRow()]);
  ok(s.lastSeen === at(9, 17), "F1 ★꺼진 노드 세션(lastActive 없음 · 12/4 생성) + 대화 기록 12/9 → 시간 자리는 12/9(신고 그대로)", new Date(s.lastSeen).toString());
  ok(s.createdAt === at(4, 18, 35), "F1 만든 때는 그대로 12/4(시간 자리만 옮긴다)", s.createdAt); }
{ const s = one([deadBox({ lastActive: sec(at(10)) })], [logRow({ last_seen: new Date(at(8)).toISOString() })]);
  ok(s.lastSeen === at(10), "F2 박스 활동 12/10 · 기록 12/8 → 12/10(앞당기지 않는다)", s.lastSeen); }
{ const s = one([deadBox({ lastActive: sec(at(9)) })], [logRow({ last_seen: null })]);
  ok(s.lastSeen === at(9), "F3 기록에 last_seen 이 없다 → 박스 활동 시각 그대로", s.lastSeen); }
{ const s = one([deadBox()], []);
  ok(s.lastSeen === at(4, 18, 35), "F4 기록 행이 없다 → 종전대로 만든 때(12/4)", s.lastSeen); }
{ const s = one([deadBox()], [logRow({ last_seen: "깨진 값" })]);
  ok(s.lastSeen === at(4, 18, 35), "F5 기록 last_seen 이 시각이 아니다 → 무시(만든 때)", s.lastSeen); }
{ const s = one([aliveBox({ lastActive: sec(at(11, 10)) })], [logRow({ last_seen: new Date(at(11, 11)).toISOString() })]);
  ok(s.lastSeen === at(11, 11), "F6 살아 있는 박스도 늦은 쪽(대화가 11:00 에 움직였다)", s.lastSeen); }
{ const s = one([], [logRow()]);
  ok(s.lastSeen === at(9, 17) && s.stateKey === "log", "F7 박스 없이 기록만 → 기록 last_seen(종전)", s.lastSeen); }
{ //  같은 대화를 두 박스가 — 살아 있는 쪽(box-b)이 이기고, 기록은 먼저 선 꺼진 박스(box-a)에 접혀 12/9 를 들고 있다
  const out = mergeSessions([deadBox(), aliveBox({ lastActive: sec(at(6)) })], [logRow()]);
  ok(out.length === 1 && out[0].id === "box-wonjoon-jang-bbbb2222" && out[0].lastSeen === at(9, 17),
    "F8 같은 대화 두 박스가 한 줄로 접힐 때 남는 줄의 시간 = 둘 중 늦은 쪽(12/9)", out.map((s) => [s.id, new Date(s.lastSeen).toString()])); }
{ const s = one([deadBox()], [logRow()]);
  const now = at(11, 12);
  ok(sessGroupKey({ ...s, owner: "me" }, "day", now) === "이번 주", "F9 ★[AI 세션] 시간별 — 12/11 에 보면 «이번 주»(만든 날 기준이면 «이전»)", sessGroupKey({ ...s, owner: "me" }, "day", now)); }

//  H1 홈 목록(오늘 · 날짜 묶음) — 홈은 이 lastSeen 으로 «오늘 것» 을 가른다(main.ts sessRowVerdict · put(…, s.lastSeen)).
{ const vis = await import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(read("web/v2/sess-visibility.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString("base64")}`);
  const s = one([deadBox()], [logRow()]);   // 12/4 생성 · 12/9 17:00 까지 대화 · 지금 꺼짐
  const v = vis.sessRowVerdict({ ids: [s.id, s.logId || "", ...(s.altIds || [])], live: false, lastSeen: s.lastSeen, dayStart: at(9, 0), kept: new Set(), dismissed: new Set() });
  ok(v === "today", "H1 ★12/9 저녁 홈 — 그날 일하고 꺼진 세션은 «오늘» 에 선다(만든 날 기준이면 잘린다)", v);
  const gone = vis.sessRowVerdict({ ids: [s.id, s.logId || ""], live: false, lastSeen: s.lastSeen, dayStart: at(9, 0), kept: new Set(), dismissed: new Set(["conv-a"]) });
  ok(gone === "dismissed", "H1 치운 세션은 시각이 올라도 치운 채다(되살리지 않는다)", gone); }

//  배선 — 두 목록이 이 lastSeen 을 그대로 쓴다([AI 세션] 표는 side.ts · sess-all-screen.ts 가 넘기고, 지난 세션은 제 앱이, 홈 날짜 묶음은 main.ts 가 그 시각으로 가른다)
{ const SIDE = read("web/v2/side.ts"), ALL = read("web/v2/sess-all-screen.ts"), PAST = read("apps/builtin/archive/ui/app.ts");
  const MAIN = read("web/v2/main.ts");
  ok(/lastSeen: s\.lastSeen, stateKey: s\.stateKey/.test(SIDE) && [ALL, PAST].every((f) => /trashedAt: s\.trashedAt \|\| null, lastSeen: s\.lastSeen/.test(f))
    && /put\(key, '#\/s\/' \+ encodeURIComponent\(s\.id\), s\.lastSeen \|\| 0, s\.stateKey\);/.test(MAIN),
    "배선 — [AI 세션] 목록 · 홈 목록이 세션 행의 lastSeen 으로 묶는다"); }

console.log(`\n${pass}건 통과${fail ? ` · ${fail}건 실패` : ""}`);
if (fail) process.exit(1);
