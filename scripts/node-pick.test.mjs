// #6023 · #6024 — «어느 컴퓨터에서 열까요» 창(web/v2/node-pick.ts). 지시(원준 2026-12-10): 세션이 바로 열리는 모든 경로에서
//  실행 컴퓨터(노드)를 고를 수 있게. 미리보기 1~4번(태스크 세션 열기 · 새 프로젝트 · 다중 선택 실행 · AI 전환)을 확인받고 만들었다.
//
//  규칙 표:
//   · 물을까(nodePickNeeded) — 중앙 말고 지금 그 AI 를 띄울 컴퓨터가 하나라도 있을 때만. 없으면 창 없이 종전대로(node 안 실음).
//   · 기본값(nodePickDefault) — 원래 자리(here)가 쓸 수 있으면 그것 · 아니면 홈 «실행 컴퓨터» 설정 규칙 · 그 컴퓨터에 AI 가 없으면 중앙.
//   · 줄(nodePickRows) — 원래 자리 → 내 PC → 공유 PC → 중앙 → 못 쓰는 컴퓨터(잠금).
//  값만 보지 않고 소스도 본다: 규칙이 맞아도 진입점이 창을 안 부르면 그대로다(조용한 회귀).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); pass++; console.log(`ok  ${name}`); };

globalThis.window = globalThis;
globalThis.location = { href: "http://localhost/", hash: "", search: "", pathname: "/", origin: "http://localhost" };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }), addEventListener() {}, documentElement: {}, body: {} };
const { nodePickRows, nodePickDefault, nodePickNeeded, nodeRunsHarness } = await import(join(root, "public/app/v2/node-pick.js"));

const AI = { ai: true, harnesses: ["claude", "codex"] };
const n = (id, o) => ({ id, name: id, online: true, mine: true, ...AI, ...o });
const mac = n("mac", { sessions: 3 });
const pc = n("pc", { mine: false, shared: true });
const off = n("off", { online: false });
const noCodex = n("old", { harnesses: ["claude"] });

// ── A. 물을까 ────────────────────────────────────────────────────────────
eq(nodePickNeeded([]), false, "A1 노드가 없으면 묻지 않는다(중앙뿐)");
eq(nodePickNeeded([off]), false, "A2 노드가 다 꺼졌으면 묻지 않는다");
eq(nodePickNeeded([mac]), true, "A3 켜진 내 PC 가 있으면 묻는다");
eq(nodePickNeeded([noCodex], "codex"), false, "A4 그 AI 가 있는 컴퓨터가 없으면 묻지 않는다");
eq(nodePickNeeded([noCodex], "claude"), true, "A5 그 AI 가 있으면 묻는다");
eq(nodeRunsHarness(n("x", { harnesses: undefined }), "codex"), true, "A6 AI 목록을 보고하지 않은 노드는 제한 없음");
eq(nodeRunsHarness(n("x", { harnesses: [] }), "codex"), true, "A7 빈 AI 목록도 제한 없음");

// ── B. 기본값 ────────────────────────────────────────────────────────────
eq(nodePickDefault([mac, pc], { pref: "" }), "mac", "B1 설정 없음 → 켜진 내 PC");
eq(nodePickDefault([pc], { pref: "" }), "pc", "B2 내 PC 없음 → 공유 PC");
eq(nodePickDefault([mac, pc], { pref: "central" }), "", "B3 설정이 중앙이면 중앙");
eq(nodePickDefault([mac, pc], { pref: "pc" }), "pc", "B4 설정한 컴퓨터");
eq(nodePickDefault([mac, pc], { pref: "", here: "pc" }), "pc", "B5 전환 — 원래 자리가 기본");
eq(nodePickDefault([mac, pc], { pref: "", here: "" }), "", "B6 전환 — 원래 자리가 중앙이면 중앙");
eq(nodePickDefault([mac, off], { pref: "", here: "off" }), "mac", "B7 전환 — 원래 자리가 꺼졌으면 설정 규칙");
eq(nodePickDefault([noCodex], { pref: "old", harness: "codex" }), "", "B8 고른 컴퓨터에 그 AI 가 없으면 중앙");
eq(nodePickDefault([noCodex, mac], { pref: "", here: "old", harness: "codex" }), "mac", "B9 전환 — 원래 자리에 새 AI 가 없으면 설정 규칙");
eq(nodePickDefault([], { pref: "mac" }), "", "B10 노드가 없으면 설정이 있어도 중앙");

// ── C. 줄 ────────────────────────────────────────────────────────────────
const ids = (rows) => rows.map((r) => r.v);
eq(ids(nodePickRows([pc, off, mac])), ["mac", "pc", "", "off"], "C1 내 PC → 공유 PC → 중앙 → 꺼진 컴퓨터");
eq(ids(nodePickRows([mac, pc], { here: "pc" })), ["pc", "mac", ""], "C2 원래 자리가 맨 앞");
eq(ids(nodePickRows([mac], { here: "" })), ["", "mac"], "C3 원래 자리가 중앙이면 중앙이 맨 앞");
const rows = nodePickRows([mac, off, noCodex], { harness: "codex" });
eq(rows.filter((r) => r.off).map((r) => r.v), ["off", "old"], "C4 꺼진 컴퓨터 · 그 AI 가 없는 컴퓨터는 잠긴다");
ok(/꺼져 있음/.test(rows.find((r) => r.v === "off").tag), "C5 꺼진 까닭을 적는다");
ok(/이 AI 가 없음/.test(rows.find((r) => r.v === "old").tag), "C6 AI 가 없는 까닭을 적는다");
ok(/지금 이 세션이 있는 컴퓨터/.test(nodePickRows([mac], { here: "mac" })[0].tag), "C7 원래 자리에 «지금 이 세션이 있는 컴퓨터»");

// ── C2. 격리 실행(#6707) — 한 컴퓨터에 두 자리 ─────────────────────────────
{
  const g = (o = {}, more = {}) => n("g", { name: "맥 (격리)", harnesses: ["claude"], guest: { state: "ready", hostNode: "mac", used: true, ...o }, ...more });
  eq(nodePickDefault([mac, g()], { pref: "", harness: "claude" }), "g", "S1 ★ 기본은 격리 실행");
  eq(nodePickDefault([mac, g()], { pref: "direct:mac", harness: "claude" }), "mac", "S2 직접 실행을 골라 두었으면 그것");
  eq(nodePickDefault([mac, g()], { pref: "", harness: "codex" }), "mac", "S3 그 AI 가 격리 실행에 없으면 직접 실행");
  eq(nodePickDefault([mac, g({}, { logins: { claude: false } })], { pref: "", harness: "claude" }), "mac", "S4 ★ 로그인을 묻지 않는 창에서는 로그인 전인 격리 실행을 고르지 않는다");
  eq(nodePickDefault([mac, g()], { pref: "", harness: "claude", here: "mac" }), "mac", "S5 전환은 지금 세션 자리 그대로");
  eq(nodePickRows([pc, mac, g()]).map((r) => [r.v, r.name]), [["g", "🖥 mac (분리된 공간에서 실행)"], ["mac", "🖥 mac (직접 실행)"], ["pc", "🖥 pc"], ["", "중앙 컴퓨터"]], "S6 ★ 두 자리를 나란히 이름으로 가른다 · 고른 값은 노드 번호다");
}

// ── D. 진입점이 창을 부른다(소스 배선) ─────────────────────────────────────
const calls = [
  ["web/projects/detail-task-actions.ts", "D1 태스크 세션 열기(구 보드 · ⋯ 메뉴 · 줄 아이콘)"],
  ["web/v2/panes-tasks.ts", "D2 세션 화면 태스크 «새 세션 열기»"],
  ["apps/builtin/agile/ui/app.ts", "D3 계획 항목 \"이 항목으로 세션 열기»"],
  ["web/v2/app-session.ts", "D4 앱 세션 열기"],
  ["apps/builtin/builder/ui/try-session.ts", "D5 앱 «써 보기» 시험 세션"],
  ["apps/builtin/builder/ui/studio.ts", "D6 앱 고치기 · 사본"],
  ["web/projects/selection.ts", "D7 다중 선택 «클로드로 실행» 컴퓨터 칩"],
  ["web/session-chat.ts", "D8 AI 전환(이어 열기)"],
  ["web/taskmodal/shell.ts", "D9 태스크 모달 «세션 열기 →»(창을 닫기 전에 묻는다)"],
];
for (const [file, name] of calls) ok(/pickRunNode\(|pjvPickTaskNode\(/.test(read(file)), name);
const studio = read("apps/builtin/builder/ui/studio.ts");
ok(/node: nodeId, mode: 'normal'/.test(studio) && !/node: '', mode: 'normal'/.test(studio), "D10 앱 고치기가 더는 중앙에 못박지 않는다");
const form = read("web/projects/project-form.ts");
ok(/np-node-row/.test(form) && /sbody\.node = resolveNodeChoice\(/.test(form), "D11 새 프로젝트 «실행 컴퓨터» 줄이 세션 요청에 실린다");
const chat = read("web/session-chat.ts");
ok(/here: remoteNode\(\) \|\| ''/.test(chat), "D12 전환의 기본은 지금 세션 자리");
ok(/typeof node === 'string' \? \{ node \} : \{\}/.test(chat), "D13 전환 — 묻지 않았으면 node 를 싣지 않는다");
ok(/typeof opts\.node === 'string' \? opts\.node/.test(read("web/v2/quick-session.ts")), "D14 spawnSession 이 고른 컴퓨터를 싣는다");

console.log(`\n${pass} passed`);
