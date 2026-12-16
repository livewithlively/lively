import { fileURLToPath } from "node:url";
// #1791 — 노드 세션 desired-state 행 계산(nodeSessionStateInput)의 계약. 사양(행위)만 본다 — 노드가 돌려준 값과
//  요청값 중 무엇이 이기나, 재생성 좌표가 노드의 createSession 규칙과 같나, 빈 값·부재가 어떻게 접히나.
//  이 행이 틀리면 복원(restore)이 엉뚱한 폴더·하네스·소유자로 세션을 다시 띄운다 — 눈으로 보기 비싼 갈림길이라 표로 박는다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { nodeSessionStateInput, nodeBusyAdvances, mirrorNodeBusy, busySecOf, forgetNodeBusy, NODE_BUSY_MIRROR_STEP_SEC } from "./node-session-state.js";
import type { CreateInput, SessionInfo } from "./catalog.js";

const sess = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: "box-yoon-0a1b2c3d", label: "노드 라벨", harness: "claude", dir: "C:\\Users\\y\\box\\yoon\\sessions\\box-yoon-0a1b2c3d",
  autoApprove: false, owner: "yoon", owned: true, created: 1_787_000_000, attached: false, invites: ["jang"], flags: { "--model": "opus" },
  ...over,
});
const req = (over: Partial<CreateInput> = {}): CreateInput => ({
  kind: "human", label: "요청 라벨", rootKey: "", subpath: "", harness: "codex", flags: {}, autoApprove: true, ...over,
});

test("B1·B2 workspace 좌표 — 빈 root는 personal, 지정 좌표는 그대로", () => {
  const a = nodeSessionStateInput(sess(), "hammurabi", req({ rootKey: "" }), "yoon");
  assert.equal(a.root_key, "personal");
  assert.equal(a.subpath, null);
  const b = nodeSessionStateInput(sess(), "hammurabi", req({ rootKey: "shared", subpath: "project/7" }), "yoon");
  assert.equal(b.root_key, "shared");
  assert.equal(b.subpath, "project/7");
});

test("B3·B4 일반 세션 — 요청 좌표 그대로, 빈 문자열(경계)은 null", () => {
  const a = nodeSessionStateInput(sess(), "n1", req({ rootKey: "shared", subpath: "proj/x" }), "yoon");
  assert.equal(a.root_key, "shared");
  assert.equal(a.subpath, "proj/x");
  const b = nodeSessionStateInput(sess(), "n1", req({ rootKey: "", subpath: "" }), "yoon");
  assert.equal(b.root_key, "personal");
  assert.equal(b.subpath, null);
});

test("C1·C2 라벨·하네스 — 노드 응답 우선, 비면 요청값, 그것도 비면 라벨은 null·하네스는 claude", () => {
  const a = nodeSessionStateInput(sess({ label: "" }), "n1", req({ label: "L" }), "yoon");
  assert.equal(a.label, "L");
  const b = nodeSessionStateInput(sess({ label: "" }), "n1", req({ label: "" }), "yoon");
  assert.equal(b.label, null);
  const c = nodeSessionStateInput(sess({ harness: "" }), "n1", req({ harness: "" }), "yoon");
  assert.equal(c.harness, "claude");
  const d = nodeSessionStateInput(sess({ harness: "shell" }), "n1", req({ harness: "codex" }), "yoon");
  assert.equal(d.harness, "shell", "응답이 이긴다");
});

test("L1~L3 이름 출처(#4632) — 만들 때 사람이 준 이름은 human(AI 의 session_rename 이 못 덮는다) · 안 줬으면 칸 없음(종전)", () => {
  //  이게 틀리면: 앱빌더가 만들 때 싣는 «"회의록" 앱 제작» 을 노드 세션의 AI 가 「회의록 기획카드」 로 덮는다(원준 2026-10-15).
  const a = nodeSessionStateInput(sess({ label: '"회의록" 앱 제작' }), "n1", req({ label: '"회의록" 앱 제작' }), "yoon");
  assert.equal(a.label_source, "human", "L1 사람이 준 이름");
  const b = nodeSessionStateInput(sess({ label: "첫 지시로 지은 이름" }), "n1", req({ label: "" }), "yoon");
  assert.equal("label_source" in b, false, "L2 이름을 안 줬으면 칸을 싣지 않는다(이전 값 보존 · 읽는 쪽이 rule)");
  const c = nodeSessionStateInput(sess({ label: "x" }), "n1", req({ label: " \n\t " }), "yoon");
  assert.equal("label_source" in c, false, "L3 공백 · 줄바꿈뿐인 이름은 안 준 것");
});

test("L4~L7 이름 출처를 실어 온 경우(#4418 복원·전환) — 그 출처를 잇는다 · 이름이 비면 칸 없음 · 모르는 값은 rule", () => {
  //  이게 틀리면: 규칙 이름 세션을 새 id 로 복원하는 순간 그 이름이 «사람 이름» 으로 굳어 AI 가 영영 못 다듬는다.
  const a = nodeSessionStateInput(sess({ label: "첫 지시로 지은 이름" }), "n1", req({ label: "첫 지시로 지은 이름", labelSource: "rule" }), "yoon");
  assert.equal(a.label_source, "rule", "L4 규칙 이름 복원은 rule");
  const b = nodeSessionStateInput(sess({ label: "AI 이름" }), "n1", req({ label: "AI 이름", labelSource: "agent" }), "yoon");
  assert.equal(b.label_source, "agent", "L5 AI 이름 복원은 agent");
  const c = nodeSessionStateInput(sess({ label: "x" }), "n1", req({ label: "", labelSource: "human" }), "yoon");
  assert.equal("label_source" in c, false, "L6 이름이 비었으면 실어 온 출처도 쓰지 않는다");
  const d = nodeSessionStateInput(sess({ label: "x" }), "n1", req({ label: "x", labelSource: "???" as never }), "yoon");
  assert.equal(d.label_source, "rule", "L7 모르는 출처 값은 rule");
});

test("K1 세션 종류(#4418) — 요청의 kind 를 그대로 싣는다(복원이 이 값으로 종류를 되살린다)", () => {
  assert.equal(nodeSessionStateInput(sess(), "n1", req({ kind: "app", appId: "memo" }), "yoon").kind, "app", "앱 세션이 human 으로 적히면 복원 때 사람 세션으로 뜬다");
  assert.equal(nodeSessionStateInput(sess(), "n1", req({ kind: "human" }), "yoon").kind, "human");
});

test("C3·C4 새 헬퍼가 빈 값을 받는 경우 — created=0 은 지금, flags 부재는 {}, invites 비배열은 []", () => {
  const before = Math.floor(Date.now() / 1000);
  const a = nodeSessionStateInput(sess({ created: 0, flags: undefined as unknown as Record<string, string>, invites: undefined as unknown as string[] }), "n1", req(), "yoon");
  const after = Math.floor(Date.now() / 1000);
  assert.ok(a.created !== null && a.created >= before && a.created <= after, `created 가 지금이어야 한다(${a.created})`);
  assert.deepEqual(a.flags, {});
  assert.deepEqual(a.invites, []);
});

test("C5 자동승인 — 노드가 실제 적용한 값(응답)이 요청보다 우선", () => {
  const a = nodeSessionStateInput(sess({ autoApprove: false }), "n1", req({ autoApprove: true }), "yoon");
  assert.equal(a.auto_approve, false);
});

test("D1~D3 프로젝트 — 응답 우선·요청 폴백·출처는 있을 때만(v6 기본, org 요청 시 org)", () => {
  const a = nodeSessionStateInput(sess({ projectId: 7 }), "n1", req({ projectId: 3 }), "yoon");
  assert.equal(a.project_id, 7); assert.equal(a.project_src, "v6");
  const b = nodeSessionStateInput(sess({ projectId: undefined }), "n1", req({ projectId: 3, projectSrc: "org" }), "yoon");
  assert.equal(b.project_id, 3); assert.equal(b.project_src, "org");
  const c = nodeSessionStateInput(sess({ projectId: 0 }), "n1", req({}), "yoon");
  assert.equal(c.project_id, null); assert.equal(c.project_src, null);
});

test("A1 정체성 — node_id 는 노드, owner 는 요청자(응답의 owner 가 아니라), 모드·캡은 요청값", () => {
  const a = nodeSessionStateInput(sess({ owner: "someone-else" }), "hammurabi", req({ readOnly: true, incognito: false, writeVis: "private", restrictRead: true }), "yoon");
  assert.equal(a.node_id, "hammurabi");
  assert.equal(a.owner, "yoon");
  assert.equal(a.id, "box-yoon-0a1b2c3d");
  assert.equal(a.read_only, true); assert.equal(a.incognito, false);
  assert.equal(a.write_vis, "private"); assert.equal(a.restrict_read, true);
  assert.equal(a.dir, "C:\\Users\\y\\box\\yoon\\sessions\\box-yoon-0a1b2c3d");
  assert.deepEqual(a.invites, ["jang"]);
  assert.equal(a.last_busy, null);
});

test("A2 앱 세션 — app_id만 desired-state에 남고 원격 준비 봉투의 토큰은 저장 모델에 없다", () => {
  const a = nodeSessionStateInput(sess(), "n1", req({
    appId: "review-app",
    appSession: { appId: "review-app", token: "secret", gatewayUrl: "https://gw.example", assets: [] },
  }), "yoon");
  assert.equal(a.app_id, "review-app");
  assert.ok(!("appSession" in a));
  assert.doesNotMatch(JSON.stringify(a), /secret/);
});

// ── #5577 노드 세션의 활동 시각 → DB last_busy (사양 · 엣지 표 N1~N9 = 스크래치패드 spec.md) ──
//  꺼진 노드 세션이 목록에서 «만든 때» 자리에 서던 것 — 활동 시각이 push 로만 오고 DB 에 안 남았다.
const pushed = (id: string, lastActive?: number) => ({ id, lastActive }) as Pick<SessionInfo, "id" | "lastActive">;

test("N1 처음 보는 세션 — 그 활동 시각을 적는다", () => {
  const prev = new Map<string, number>();
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1000)]), [{ id: "a", sec: 1000 }]);
  assert.equal(prev.get("a"), 1000);
});

test("N2·N3·N4 같으면 안 적고 · 앞으로 가면 적고 · 뒤로 가면 안 적는다", () => {
  const prev = new Map<string, number>([["a", 1000]]);
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1000)]), [], "N2 같은 값 — 3초 push 마다 쓰지 않는다");
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1060)]), [{ id: "a", sec: 1060 }], "N3 앞으로 갔다");
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 900)]), [], "N4 뒤로 간 값은 버린다");
  assert.equal(prev.get("a"), 1060);
});

test("N5 활동 시각이 없거나 0 · 음수 · 숫자 아님 — 적지 않는다(새로 도입한 값의 부재)", () => {
  const prev = new Map<string, number>();
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a"), pushed("b", 0), pushed("c", -5), pushed("d", Number.NaN), pushed("", 1000)]), []);
  assert.equal(prev.size, 0);
  assert.equal(busySecOf(undefined), 0); assert.equal(busySecOf(null), 0); assert.equal(busySecOf("x"), 0);
});

test("N6 ms 로 온 값은 초로 바꿔 적는다(경계: 1e11 이하는 초)", () => {
  const prev = new Map<string, number>();
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1_787_000_000_123)]), [{ id: "a", sec: 1_787_000_000 }]);
  assert.equal(busySecOf(1e11), 1e11);
  assert.equal(busySecOf(1e11 + 1000), Math.floor((1e11 + 1000) / 1000));
});

test("N7 셀프 노드(게이트웨이 자신의 tmux)는 쓰지 않는다 — 쓰기 0회", async () => {
  const calls: unknown[] = [];
  const n = await mirrorNodeBusy("self", [pushed("a", 1000)], { isSelf: () => true, prev: new Map(), write: async (r) => { calls.push(r); } });
  assert.equal(n, 0); assert.equal(calls.length, 0);
});

test("N1 배선 — 남의 노드 push 는 처음 보거나 앞으로 간 것만 한 번에 쓴다(쓰기 호출 인자로 본다)", async () => {
  const calls: Array<Array<{ id: string; sec: number }>> = [];
  const prev = new Map<string, number>();
  const deps = { isSelf: () => false, prev, write: async (r: Array<{ id: string; sec: number }>) => { calls.push(r); } };
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("a", 1000), pushed("b"), pushed("c", 2000)], deps), 2);
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("a", 1000), pushed("c", 2000)], deps), 0);   // 다음 push — 변화 없음
  assert.deepEqual(calls, [[{ id: "a", sec: 1000 }, { id: "c", sec: 2000 }]]);
});

test("N8 쓰기에 실패하면 다음 push 가 같은 값을 다시 쓴다", async () => {
  const prev = new Map<string, number>([["a", 500]]);
  let fail = true;
  const got: Array<Array<{ id: string; sec: number }>> = [];
  const deps = { isSelf: () => false, prev, write: async (r: Array<{ id: string; sec: number }>) => { got.push(r); if (fail) throw new Error("db down"); } };
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("a", 1000), pushed("b", 700)], deps), 0);
  assert.equal(prev.get("a"), 500, "실패한 값은 잊는다(전 값으로)"); assert.equal(prev.has("b"), false, "처음 본 것은 아예 잊는다");
  fail = false;
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("a", 1000), pushed("b", 700)], deps), 2);
  assert.deepEqual(got[1], [{ id: "a", sec: 1000 }, { id: "b", sec: 700 }]);
});

test("N9 배선 — 노드 스냅샷 구독이 미러를 부르고 · 발견 행도 활동 시각으로 서고 · SQL 은 더 늦은 값을 덮지 않는다", () => {
  const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)).replace("/dist/", "/src/").replace(/\.js$/, ".ts"), "utf8");
  const ME = src("./node-session-state.js"), ST = src("../sessions/session-state.js");
  const sub = ME.slice(ME.indexOf("onNodeSessions((nodeId, sessions) => {"), ME.indexOf("onSelfNodeJudged("));
  assert.match(sub, /void mirrorNodeBusy\(nodeId, sessions\);/);
  assert.match(ME, /last_busy: busySecOf\(s\.lastActive\) \|\| null,/);
  const fn = ST.slice(ST.indexOf("export async function mirrorSessionsBusy("), ST.indexOf("export async function mirrorSessionsBusy(") + 900);
  assert.match(fn, /if \(onNode\(\) \|\| !rows\.length\) return 0;/);
  assert.match(fn, /WHERE s\.id = v\.id AND COALESCE\(s\.last_busy, 0\) < v\.b/);
  assert.doesNotMatch(fn, /INSERT/);
});

test("N10 30초 스로틀(중앙 경로와 같다) — 30초 안쪽의 전진은 안 적고 · 정확히 30초면 적는다(경계)", () => {
  assert.equal(NODE_BUSY_MIRROR_STEP_SEC, 30);
  const prev = new Map<string, number>([["a", 1000]]);
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1003)]), [], "3초 push 마다 쓰지 않는다");
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1029)]), [], "29초 — 아직");
  assert.equal(prev.get("a"), 1000, "안 적은 값은 기억하지 않는다(다음 비교의 기준은 마지막으로 적은 값)");
  assert.deepEqual(nodeBusyAdvances(prev, [pushed("a", 1030)]), [{ id: "a", sec: 1030 }], "30초 — 적는다");
});

test("N11 행이 새로 서면(노드 create · 복원 upsert 가 last_busy 를 비운다) 기억을 잊어 다음 push 가 다시 적는다", async () => {
  const calls: Array<Array<{ id: string; sec: number }>> = [];
  const deps = { isSelf: () => false, write: async (r: Array<{ id: string; sec: number }>) => { calls.push(r); } };   // prev = 모듈 기억(기본값)
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("n11", 5000)], deps), 1);
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("n11", 5000)], deps), 0, "같은 값 — 안 적는다");
  forgetNodeBusy("n11");
  assert.equal(await mirrorNodeBusy("pc-1", [pushed("n11", 5000)], deps), 1, "잊은 뒤엔 같은 값도 다시 적는다");
  const src = readFileSync(fileURLToPath(new URL("./node-session-state.js", import.meta.url)).replace("/dist/", "/src/").replace(/\.js$/, ".ts"), "utf8");
  const fn = src.slice(src.indexOf("export async function mirrorNodeSession("), src.indexOf("export async function mirrorNodeSession(") + 400);
  assert.match(fn, /forgetNodeBusy\(session\.id\);/, "배선 — 노드 create·복원 미러가 기억을 잊는다");
});
