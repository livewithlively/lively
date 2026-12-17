// 같은 대화의 중앙 기록이 두 벌일 때 — 가장 최근까지 움직인 벌을 고른다 (#6165, 상민님 2026-12-12 신고) — 값으로 고정한다.
//
//  신고: «꺼진 AI 세션 열면 대화 모드로 보이는데 끝까지 안 보이고 중간에 잘려서 보인다. 프롬프트 보내면 새로고침 한 번 되면서 그제서야
//   최근 메시지까지 다 보인다.» 예시 세션의 대화(69def989)는 중앙 기록이 두 벌이었다 — 노드 이름 없이 올라간 벌(node_id '' · 4.4MB ·
//   12/11 09:23 에서 멈춤)과 그 컴퓨터 이름으로 올라간 벌(17.8MB · 최신). 목록(/api/ui/v6/sessions)은 최신 순이고 세션 행 조립(mergeSessions)은
//   뒤에 온 행으로 좌표(logNode)를 덮어, 꺼진 세션의 대화창이 **늘 낡은 벌**을 읽었다(매니지드 실측: 두 벌인 대화 7건 전부).
//  엣지 표(T1~T9) — 입력 조합 × 기대(행 번호가 아래 이름의 번호다). 수정 전 트리(SRC_ROOT=<옛 트리>)에서는 T1 · T3b · T4 · T7b 가 빨강이다.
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

//  sess-merge.ts 를 그대로 옮겨 부른다(sess-merge-lastseen.test.mjs 와 같은 틀) — core.js · liv-work 만 갈아 끼운다.
const status = await import(pathToFileURL(join(root, "public/app/session-status.js")).href);
globalThis.__sm = { state: { me: { userId: "sangmin-yoon" } }, status, taskMarkOf: () => null,
  isWinNodePlatform: () => false, nodePlatformOf: () => null };
const js = ts.transpileModule(read("web/v2/sess-merge.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace(/import \{[^}]*\} from '\.\.\/core\.js';/, "const { state } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/session-status\.js';/, "const { sessIsDead, sessLabel, sessStateKey, stoppedDotKey, stoppedIsPast } = globalThis.__sm.status;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/liv-work\.js';[^\n]*/, "const { taskMarkOf } = globalThis.__sm;")
  .replace(/import \{[^}]*\} from '\.\.\/lib\/node-platform\.js';/, "const { isWinNodePlatform, nodePlatformOf } = globalThis.__sm;");
assert.ok(!/^import /m.test(js), "옮긴 모듈에 남은 import 가 없다(배선 — 갈아 끼우기가 먹었다)");
const { mergeSessions } = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

const iso = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)).toISOString();
const NODE = "laibeulliui-macmini";
/** 꺼진 노드 세션(복원 가능) — 그 대화(conv-a)를 돌리던 박스. */
const deadBox = (over = {}) => ({ id: "box-sangmin-yoon-2b4663b0", label: "이어보기 · 69def989", projectId: 6097, owner: "sangmin-yoon", owned: true,
  agentState: "offline", restorable: true, attached: false, created: Math.floor(Date.UTC(2026, 11, 11, 9, 40) / 1000), claudeSessionId: "conv-a",
  node: { id: NODE, name: NODE, online: true }, ...over });
/** 중앙 기록 행(v6/sessions). FRESH = 그 컴퓨터 이름으로 올라간 최신 벌 · STALE = 노드 이름 없이 올라가다 멈춘 벌(신고 그대로의 값). */
const FRESH = { session_id: "conv-a", node_id: NODE, name: "이어보기 · 69def989", title: "야 저장공간또없다", project_id: 6097,
  first_seen: iso(11, 9, 40), last_seen: iso(12, 9, 21), bytes: 17852970 };
const STALE = { session_id: "conv-a", node_id: "", name: "이어보기 · 69def989", title: "야 저장공간또없다", project_id: 6097,
  first_seen: iso(11, 7, 14), last_seen: iso(11, 9, 23), bytes: 4432073 };
const one = (live, logs) => { const out = mergeSessions(live, logs); assert.equal(out.length, 1, "한 줄로 접힌다"); return out[0]; };

ok(status.sessIsDead(deadBox()) === true, "배선 재료 — deadBox 는 꺼진 박스로 읽힌다");

{ const s = one([deadBox()], [FRESH, STALE]);   // 서버가 주는 순서(최신 먼저) — 신고의 판
  ok(s.logId === "conv-a" && s.logNode === NODE, "T1 ★꺼진 세션 + 기록 두 벌(최신 벌이 먼저 온다 · 서버 순서) → 읽을 좌표는 최신 벌(그 컴퓨터 이름)", { logId: s.logId, logNode: s.logNode }); }
{ const s = one([deadBox()], [STALE, FRESH]);
  ok(s.logNode === NODE, "T2 같은 두 벌이 거꾸로 와도(낡은 벌 먼저) 최신 벌 — 행이 오는 순서에 기대지 않는다", s.logNode); }
{ const newer = { ...STALE, last_seen: iso(12, 10, 0), bytes: 20000000 };   // 노드 이름 없는 벌이 더 최근까지 움직인 대화(실측에 둘 있었다)
  const s = one([deadBox()], [newer, FRESH]);
  ok(s.logNode === "", "T3a 노드 이름 없는 벌이 더 최근이면 그 벌(이름이 아니라 «어느 벌이 더 최근까지 움직였나» 로 고른다)", s.logNode);
  const s2 = one([deadBox()], [FRESH, newer]);
  ok(s2.logNode === "", "T3b 같은 판을 거꾸로 받아도 그 벌", s2.logNode); }
{ const a = { ...FRESH, last_seen: iso(12, 9, 0), bytes: 100 }, b = { ...STALE, last_seen: iso(12, 9, 0), bytes: 900 };
  const x = one([deadBox()], [a, b]).logNode, y = one([deadBox()], [b, a]).logNode;
  ok(x === "" && y === "", "T4 마지막 시각이 같으면(경계) 더 큰 벌 · 순서 무관", [x, y]); }
{ const s = one([deadBox()], [FRESH]);
  ok(s.logId === "conv-a" && s.logNode === NODE, "T5 한 벌뿐이면 종전 그대로 그 벌", s.logNode);
  const s2 = one([deadBox()], [STALE]);
  ok(s2.logId === "conv-a" && s2.logNode === "", "T5b 한 벌뿐인데 노드 이름이 없는 벌 → 그 벌('')", s2.logNode); }
{ const s = one([deadBox()], [FRESH, STALE]);
  ok(s.lastSeen === new Date(FRESH.last_seen).getTime(), "T6 시간 자리(lastSeen)는 두 벌 중 늦은 시각(#5577 그대로)", new Date(s.lastSeen).toISOString());
  ok(s.createdAt === new Date(STALE.first_seen).getTime(), "T6 만든 때(createdAt)는 두 벌 중 이른 시각 — 낡은 벌이 더 일찍 시작했다", new Date(s.createdAt).toISOString()); }
{ //  기록만 남은 대화(박스 행 없음)가 두 벌 — 한 줄로 서고, 그 줄의 node 가 읽을 벌의 좌표다
  const a = mergeSessions([], [FRESH, STALE]), b = mergeSessions([], [STALE, FRESH]);
  ok(a.length === 1 && a[0].node === NODE && a[0].live === false, "T7 기록만 남은 대화가 두 벌(최신 먼저) → 한 줄 · 최신 벌의 좌표", a.map((s) => s.node));
  ok(b.length === 1 && b[0].node === NODE, "T7b ★거꾸로 와도(낡은 벌 먼저) 최신 벌의 좌표 — 종전엔 먼저 온 벌이 이겼다", b.map((s) => s.node));
  ok(b.length === 1 && b[0].lastSeen === new Date(FRESH.last_seen).getTime(), "T7c 그 줄의 시간 자리도 최신 벌의 것", b.map((s) => new Date(s.lastSeen).toISOString())); }
{ const other = { ...FRESH, session_id: "conv-b", last_seen: iso(12, 11, 0) };   // 다른 대화의 더 새 기록은 영향이 없다
  const out = mergeSessions([deadBox()], [other, FRESH, STALE]);
  const mine = out.find((s) => s.id === "box-sangmin-yoon-2b4663b0");
  ok(out.length === 2 && mine.logId === "conv-a" && mine.logNode === NODE, "T8 다른 대화의 기록이 섞여 있어도 대화별로 따로 고른다", out.map((s) => [s.id, s.logNode ?? s.node])); }
{ const s = one([deadBox()], [{ ...FRESH, last_seen: "깨진 값" }, STALE]);
  ok(s.logNode === "", "T9 시각이 깨진 벌은 «가장 오래된 것» 으로 친다 — 시각이 멀쩡한 벌을 고른다", s.logNode); }

console.log(`\nsess-merge-log-twin: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
