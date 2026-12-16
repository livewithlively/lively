// 같은 대화가 **새 id 로 옮겨 이어진** 기록은 한 줄이다 (#6254, 상민님 2026-12-15 신고) — 값으로 고정한다.
//
//  신고: 진짜 세션(box-sangmin-yoon-4a21fc7a)과 똑같은 내용이 사이드바에 «기록만 남은 세션» 으로 한 줄 더 섰다(#/s/4f2fcdfc-…).
//   Claude Code 가 그 박스의 대화(145b8751)를 백그라운드 작업으로 옮기며 새 대화 id(4f2fcdfc)를 열었다. 서버는 훅이 밝힌 이어짐을
//   org_session_conv.continues 로 적고, 기록 목록(/api/ui/v6/sessions)이 옛 대화 행에 continued_in(이어 간 대화)을 싣는다.
//   세션 행 조립(mergeSessions)은 같은 사슬을 한 줄에 모은다.
//  엣지 표(D1~D12) — 입력 조합 × 기대(행 번호가 아래 이름의 번호다). 수정 전 트리(SRC_ROOT=<옛 트리>)에서는 D1 · D2 · D3 · D4 · D7 · D10 이 빨강이어야 한다.
//   D1  ★(고친 뒤 · 신고의 판) 박스 B(지금 대화 X) + 기록 P(→X) + 기록 X → 1줄 B · 좌표는 X · altIds∋P · 만든 때 = P 의 시작
//   D2  (훅이 아직 못 알린 컴퓨터) 박스 B(옛 대화 P) + 기록 P(→X) + 기록 X → 1줄 B · 좌표는 P 그대로 · altIds∋X
//   D3  기록만 P(→X) + X → 1줄 X · altIds [P] · 만든 때 = P 의 시작
//   D4  사슬 P→X→Y · 박스 B(Y) → 1줄 B · altIds∋P,X
//   D5  P(→Z) · Z 는 목록 밖 · 박스 없음 → P 줄 그대로(숨기지 않는다)
//   D6  (종전) 박스 B(P) + 기록 X(이어짐 없음) → 2줄
//   D7  꺼진 B0(P) + 살아 있는 B(X) + 기록 P(→X), X → 1줄 B · altIds∋B0
//   D8  복제(포크) — 박스 B(P) + 박스 B2(F) + 기록 P, F · 이어짐 없음 → 2줄
//   D9  고리 P→X, X→P → 끝난다 · 같은 id 의 줄이 둘 서지 않는다
//   D10 D1 결과에서 세션 찾기(findSessIn) — 옛 대화 id · 새 대화 id 모두 B
//   D11 (새 값의 빈 입력) continued_in '' · 자기 자신 · null → 종전과 같다(2줄)
//   D12 옛 기록 P 에만 휴지통 표식 · 박스 B(X) → B 의 휴지통 표식은 그대로(옛 기록의 표식을 지금 대화의 줄로 옮기지 않는다)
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
const toEsm = (src) => ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const load = async (js) => import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

//  sess-merge.ts 를 그대로 옮겨 부른다(sess-merge-log-twin.test.mjs 와 같은 틀) — core.js · liv-work 만 갈아 끼운다.
const status = await import(pathToFileURL(join(root, "public/app/session-status.js")).href);
globalThis.__sm = { state: { me: { userId: "sangmin-yoon" } }, status, taskMarkOf: () => null,
  isWinNodePlatform: () => false, nodePlatformOf: () => null };
const js = toEsm(read("web/v2/sess-merge.ts"))
  .replace(/import \{[^}]*\} from '\.\.\/core\.js';/, "const { state } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/session-status\.js';/, "const { sessIsDead, sessLabel, sessStateKey, stoppedDotKey, stoppedIsPast } = globalThis.__sm.status;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/liv-work\.js';[^\n]*/, "const { taskMarkOf } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/node-platform\.js';/, "const { isWinNodePlatform, nodePlatformOf } = globalThis.__sm;");
assert.ok(!/^import /m.test(js), "옮긴 모듈에 남은 import 가 없다(배선 — 갈아 끼우기가 먹었다)");
const { mergeSessions } = await load(js);
const findJs = toEsm(readFileSync(join(root, "web/lib/sess-find.ts"), "utf8"));   // 찾기 규칙은 이번에 안 바꾼다 — 지금 트리 것
assert.ok(!/^import /m.test(findJs), "sess-find 는 import 없이 옮겨진다");
const { findSessIn } = await load(findJs);

const iso = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)).toISOString();
const ms = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
const NODE = "laibeulliui-macmini";
const P = "145b8751-3d97-4d48-bc5f-bab1842bf895", X = "4f2fcdfc-8800-4b2b-a7f9-5756ecdf4978", Y = "9c1564d2-0000-4000-8000-00000000000a";
const Z = "ff50f65e-0000-4000-8000-00000000000b", F = "0df5e2f9-0000-4000-8000-00000000000c";
const nowSec = Math.floor(Date.now() / 1000);
/** 살아 있는 노드 박스(신고의 박스와 같은 꼴). */
const liveBox = (over = {}) => ({ id: "box-sangmin-yoon-4a21fc7a", label: "외부앱 연결 현황", projectId: 5999, owner: "sangmin-yoon", owned: true,
  agentState: "busy", working: true, attached: true, created: Math.floor(ms(15, 1, 17) / 1000), lastActive: nowSec, claudeSessionId: X,
  node: { id: NODE, name: "laibeulliui-Macmini.local", online: true }, ...over });
/** 꺼진(복원 가능) 박스. */
const deadBox = (over = {}) => ({ id: "box-sangmin-yoon-29232723", label: "외부앱 연결 현황", projectId: 5999, owner: "sangmin-yoon", owned: true,
  agentState: "offline", restorable: true, attached: false, created: Math.floor(ms(14, 8, 32) / 1000), claudeSessionId: P,
  node: { id: NODE, name: NODE, online: true }, ...over });
/** 기록 행(v6/sessions) — 신고 실측 값. */
const logP = (over = {}) => ({ session_id: P, node_id: NODE, name: "이거 진행하자", title: "이거 진행하자 일단은 지금 매니지드기능 연결가능한 외부앱과 연결 모드 현황 정리해줘",
  project_id: 5999, first_seen: iso(8, 9, 47), last_seen: iso(15, 1, 19), bytes: 77714052, continued_in: X, ...over });
const logX = (over = {}) => ({ session_id: X, node_id: NODE, name: "안녕", title: "안녕", project_id: 5999,
  first_seen: iso(15, 1, 27), last_seen: iso(15, 2, 7), bytes: 6825849, continued_in: null, ...over });
const ids = (out) => out.map((s) => s.id).sort();

{ const out = mergeSessions([liveBox()], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.id === "box-sangmin-yoon-4a21fc7a" && s.logId === X && (s.altIds || []).includes(P) && s.createdAt === ms(8, 9, 47),
    "D1 ★박스(지금 대화 X) + 옛 기록 P(→X) + 기록 X → 1줄 · 좌표 X · altIds∋P · 만든 때 = P 의 시작",
    { ids: ids(out), logId: s && s.logId, altIds: s && s.altIds, createdAt: s && s.createdAt }); }

{ const out = mergeSessions([liveBox({ claudeSessionId: P })], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.logId === P && (s.altIds || []).includes(X),
    "D2 박스가 옛 대화 P 에 묶여 있어도(훅 갱신 전) → 1줄 · 좌표는 P 그대로 · altIds∋X",
    { ids: ids(out), logId: s && s.logId, altIds: s && s.altIds }); }

{ const out = mergeSessions([], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.id === X && JSON.stringify(s.altIds) === JSON.stringify([P]) && s.createdAt === ms(8, 9, 47) && s.stateKey === "log",
    "D3 기록만 P(→X) + X → 1줄 X · altIds [P] · 만든 때 = P 의 시작", { ids: ids(out), altIds: s && s.altIds, createdAt: s && s.createdAt }); }

{ const logY = { ...logX({ session_id: Y, first_seen: iso(15, 3, 0), last_seen: iso(15, 4, 0) }) };
  const out = mergeSessions([liveBox({ claudeSessionId: Y })], [logY, logX({ continued_in: Y }), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.logId === Y && [P, X].every((x) => (s.altIds || []).includes(x)),
    "D4 사슬 P→X→Y · 박스(Y) → 1줄 · altIds∋P,X", { ids: ids(out), logId: s && s.logId, altIds: s && s.altIds }); }

{ const out = mergeSessions([], [logP({ continued_in: Z })]);
  ok(out.length === 1 && out[0].id === P && out[0].stateKey === "log", "D5 이어 간 대화가 목록 밖 · 박스 없음 → P 줄 그대로(숨기지 않는다)", ids(out)); }

{ const out = mergeSessions([liveBox({ claudeSessionId: P })], [logX(), logP({ continued_in: null })]);
  ok(out.length === 2 && ids(out).includes(X), "D6 (종전) 이어짐이 없으면 박스 + 기록 X 두 줄", ids(out)); }

{ const out = mergeSessions([deadBox(), liveBox()], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.id === "box-sangmin-yoon-4a21fc7a" && (s.altIds || []).includes("box-sangmin-yoon-29232723"),
    "D7 꺼진 B0(옛 대화 P) + 살아 있는 B(X) + 기록 P(→X), X → 1줄 B · altIds∋B0", { ids: ids(out), altIds: s && s.altIds }); }

{ const B2 = liveBox({ id: "box-sangmin-yoon-5e7a11c0", label: "외부앱 연결 현황 (복제)", claudeSessionId: F });
  const logF = logX({ session_id: F, name: "복제", title: "복제", continued_in: null });
  const out = mergeSessions([liveBox({ claudeSessionId: P }), B2], [logF, logP({ continued_in: null })]);
  ok(out.length === 2 && ids(out).join() === ["box-sangmin-yoon-4a21fc7a", "box-sangmin-yoon-5e7a11c0"].sort().join(),
    "D8 복제(포크 — 이어짐 없음) → 원래 세션과 복제 세션 두 줄", ids(out)); }

{ let out = null, threw = null;
  try { out = mergeSessions([], [logP({ continued_in: X }), logX({ continued_in: P })]); } catch (e) { threw = String(e); }
  const seen = out ? ids(out) : [];
  ok(!threw && out && new Set(seen).size === seen.length && out.length >= 1 && out.length <= 2,
    "D9 고리 P→X, X→P → 끝나고 같은 id 의 줄이 둘 서지 않는다", { threw, ids: seen }); }

{ const out = mergeSessions([liveBox()], [logX(), logP()]);
  const a = findSessIn(out, P), b = findSessIn(out, X);
  ok(!!a && !!b && a.id === "box-sangmin-yoon-4a21fc7a" && b.id === a.id, "D10 #/s/<옛 대화 id> · #/s/<새 대화 id> 모두 그 세션으로 열린다", { a: a && a.id, b: b && b.id }); }

{ const outs = ["", P, null, undefined].map((v) => mergeSessions([liveBox({ claudeSessionId: P })], [logX(), logP({ continued_in: v })]).length);
  ok(outs.every((n) => n === 2), "D11 continued_in 이 '' · 자기 자신 · null · 없음 → 종전과 같다(2줄)", outs); }

{ const out = mergeSessions([liveBox()], [logX(), logP({ trashed_at: "2026-12-10T00:00:00.000Z", trashed_with: 5999 })]);
  ok(out.length === 1 && !out[0].trashedAt, "D12 옛 기록에만 휴지통 표식 → 지금 대화의 줄은 휴지통이 아니다", { n: out.length, trashedAt: out[0] && out[0].trashedAt }); }

//  ── D 보탬 — 접힌 줄의 «처음»(끝단 확인에서 잡은 회귀: 콘솔 «처음 시킨 것» 이 «안녕») ──
//   D13 박스 B(X) + P(→X) + X → B.logTitle = P 의 제목(사슬의 가장 오래된 대화) · 행 순서가 바뀌어도
//   D14 기록만 P(→X) + X → 줄 X 의 이름 · 제목 = P 의 것
//   D15 (경계) 박스가 첫 대화보다 먼저 생겼다(새로 띄운 박스) → 그래도 P 의 제목(박스 생성 시각으로 견주지 않는다)
//   D16 꺼진 B0(P) + 살아 있는 B(X) → 남는 줄 B 의 제목 = P 의 것 · 만든 때 = P 의 시작
const TP = logP().title;
{ const a = mergeSessions([liveBox()], [logX(), logP()])[0], b = mergeSessions([liveBox()], [logP(), logX()])[0];
  ok(a.logTitle === TP && b.logTitle === TP, "D13 박스 줄의 대화 제목 = 사슬의 가장 오래된 대화(P) · 행 순서 무관", { a: a.logTitle, b: b.logTitle }); }
{ const s = mergeSessions([], [logX(), logP()])[0];
  ok(s.label === logP().name && s.logTitle === TP, "D14 기록만 남은 줄 — 이름 · 제목 = P 의 것", { label: s.label, logTitle: s.logTitle }); }
{ const early = liveBox({ created: Math.floor(ms(8, 9, 40) / 1000) });   // 박스 9:40 · P 첫 기록 9:47
  const s = mergeSessions([early], [logX(), logP()])[0];
  ok(s.logTitle === TP, "D15 (경계) 박스가 첫 대화보다 먼저 생겨도 → P 의 제목", { logTitle: s.logTitle, createdAt: s.createdAt }); }
{ const out = mergeSessions([deadBox(), liveBox()], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.logTitle === TP && s.createdAt === ms(8, 9, 47), "D16 꺼진 옛 박스와 합쳐져도 → 제목 = P 의 것 · 만든 때 = P 의 시작", { n: out.length, logTitle: s && s.logTitle, createdAt: s && s.createdAt }); }

// ── «이어 온 대화» 표식(Sess.continuedFrom) — 콘솔의 «처음 시킨 것» 이 발자취의 첫 말 대신 옛 대화의 제목을 쓰게 하는 값 ──
//  실측(2026-12-15 매니지드 4a7f151e): 박스 줄 제목은 P 의 것이 됐지만 콘솔은 «안녕». 발자취가 X(18MB) 하나뿐이고 잘리지 않아(from=0)
//  콘솔이 제목을 안 봤다 — P(77.7MB)는 사슬 이어 붙이기에서 통째로 빠졌다.
//   E1 박스(X) + P(→X) + X → P   · E2 이어짐 없음 → 없음   · E3 기록만 → P   · E4 꺼진 B0(P) + B(X) → P
//   E5 같은 대화를 두 박스가 쥠(#762) → 없음   · E6 P 의 제목이 비었다 → 없음(제목도 X 의 것 그대로)
//   E7 (경계) P 의 시작 시각을 모른다 → 없음   · E8 사슬 P→X→Y · 행 순서 두 가지 → P(가장 오래된)
{ const s = mergeSessions([liveBox()], [logX(), logP()])[0];
  ok(s.continuedFrom === P && s.logTitle === TP, "E1 ★박스(X) + 옛 기록 P(→X) → 줄의 «이어 온 대화» = P", { continuedFrom: s.continuedFrom, logTitle: s.logTitle }); }
{ const s = mergeSessions([liveBox()], [logX()])[0];
  ok(s.continuedFrom === undefined && s.logTitle === "안녕", "E2 이어짐 없음 → «이어 온 대화» 없음(제목은 지금 대화의 것)", { continuedFrom: s.continuedFrom, logTitle: s.logTitle }); }
{ const s = mergeSessions([], [logX(), logP()])[0];
  ok(s.id === X && s.continuedFrom === P, "E3 기록만 남은 줄 P(→X) + X → «이어 온 대화» = P", { id: s.id, continuedFrom: s.continuedFrom }); }
{ const out = mergeSessions([deadBox(), liveBox()], [logX(), logP()]);
  const s = out[0];
  ok(out.length === 1 && s.continuedFrom === P, "E4 꺼진 B0(P) + 살아 있는 B(X) 가 한 줄로 → «이어 온 대화» = P", { n: out.length, continuedFrom: s && s.continuedFrom }); }
{ const b0 = deadBox(), b = liveBox({ claudeSessionId: P });
  const out = mergeSessions([b0, b], [logP({ continued_in: null })]), out2 = mergeSessions([b, b0], [logP({ continued_in: null })]);
  ok(out.length === 1 && out2.length === 1 && out[0].continuedFrom === undefined && out2[0].continuedFrom === undefined,
    "E5 같은 대화 P 를 두 박스가 쥠(#762 · 이어짐 없음) → «이어 온 대화» 없음", { a: out.map((s) => s.continuedFrom), b: out2.map((s) => s.continuedFrom) }); }
{ const s = mergeSessions([liveBox()], [logX(), logP({ title: "" })])[0];
  ok(s.continuedFrom === undefined && s.logTitle === "안녕", "E6 옛 대화 P 의 제목이 비었다 → «이어 온 대화» 없음 · 제목은 X 의 것 그대로", { continuedFrom: s.continuedFrom, logTitle: s.logTitle }); }
{ const s = mergeSessions([liveBox()], [logX(), logP({ first_seen: null })])[0];
  ok(s.continuedFrom === undefined, "E7 (경계) P 의 시작 시각을 모른다 → «이어 온 대화» 없음", { continuedFrom: s.continuedFrom, logTitle: s.logTitle }); }
{ const logY = logX({ session_id: Y, name: "옮긴 뒤", title: "옮긴 뒤", first_seen: iso(15, 3, 0), last_seen: iso(15, 4, 0) });
  const rows = [logY, logX({ continued_in: Y }), logP()];
  const a = mergeSessions([liveBox({ claudeSessionId: Y })], rows)[0], b = mergeSessions([liveBox({ claudeSessionId: Y })], [...rows].reverse())[0];
  ok(a.continuedFrom === P && b.continuedFrom === P && a.logTitle === TP && b.logTitle === TP,
    "E8 사슬 P→X→Y · 박스(Y) · 행 순서 무관 → «이어 온 대화» = P(가장 오래된) · 제목 = P 의 것", { a: [a.continuedFrom, a.logTitle], b: [b.continuedFrom, b.logTitle] }); }

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
