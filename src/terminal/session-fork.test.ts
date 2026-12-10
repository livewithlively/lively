// 세션 복제(#4135) — 순수 판정·입력 조립의 엣지 표.
import { strict as assert } from "node:assert";
import test from "node:test";
import type { SessionState } from "../sessions/session-state.js";
import { HARNESSES } from "./catalog.js";
import { NODE_OPS, NODE_BASELINE_OPS } from "../node/protocol.js";
import { SESSION_OPS } from "./session-ops.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FORK_LABEL_MAX, codexRolloutName, forkCheckFromNodeStat, forkCopyDest, forkInheritsTask, forkInvites, forkLabel, forkPlace, forkRefusal, forkSupported, forkTargetRefusal, sessionForkInput, shouldAskNodeForTranscript, type ForkFacts } from "./session-fork.js";

const CONV = "0199b1a2-1f3e-7c44-9c2a-3b0f5d6e7a8b";
const st = (over: Partial<SessionState> = {}): SessionState => ({
  id: "box-jang-aaaa1111", owner: "jang", label: "허브 위젯 손보기", harness: "claude",
  dir: "/work/project/4135", root_key: "shared", subpath: "project/4135", flags: { "--model": "fable", "--effort": "high" },
  auto_approve: true, invites: ["yoon"], project_id: 4135, project_src: "v6", app_id: null,
  read_only: false, incognito: false, write_vis: "open", restrict_read: false,
  created: 1, last_busy: null, last_seen: null, claude_session_id: CONV, transcript_path: null,
  exited_at: null, exit_reason: null, node_id: null,
  ...over,
});
const facts = (over: Partial<ForkFacts> = {}): ForkFacts => ({
  st: st(), me: "jang", convId: CONV, check: "unknown", nodeId: "", nodeOnline: false, nodeCanFork: false, ...over,
});

test("F1 하네스 표 — claude·codex 만 복제 argv 를 갖고, 모양은 실측한 그대로다", () => {
  const f = (k: string): string[] | undefined => HARNESSES.find((h) => h.key === k)?.forkArgv?.(CONV);
  assert.deepEqual(f("claude"), ["--resume", CONV, "--fork-session"]);
  assert.deepEqual(f("codex"), ["fork", CONV]);   // 서브커맨드 — bin 바로 뒤
  for (const k of ["opencode", "antigravity", "grok", "shell"]) assert.equal(f(k), undefined, `${k} 는 실증 전이라 비어 있어야 한다`);
  assert.equal(forkSupported("claude"), true);
  assert.equal(forkSupported("codex"), true);
  assert.equal(forkSupported("grok"), false);
  assert.equal(forkSupported(null), true, "하네스 미상 = claude(복원과 같은 기본)");
});

test("F2 노드 op — forkSession 은 선언한 노드에만 간다(v1 기준선 밖) · 세션 op 표에 있다", () => {
  assert.ok((NODE_OPS as readonly string[]).includes("forkSession"));
  assert.ok(!(NODE_BASELINE_OPS as readonly string[]).includes("forkSession"), "기준선에 넣으면 옛 노드가 못 하는 걸 한다고 주장한다");
  assert.ok((SESSION_OPS as readonly string[]).includes("forkSession"));
});

test("F3 이름 — 「(복제)」 꼬리 · 복제본의 복제는 번호가 오른다 · 이름 없는 세션은 이름 없이", () => {
  assert.equal(forkLabel("허브 위젯 손보기", "box-x"), "허브 위젯 손보기 (복제)");
  assert.equal(forkLabel("허브 위젯 손보기 (복제)", "box-x"), "허브 위젯 손보기 (복제 2)");
  assert.equal(forkLabel("허브 위젯 손보기 (복제 2)", "box-x"), "허브 위젯 손보기 (복제 3)");
  assert.equal(forkLabel("box-x", "box-x"), "");
  assert.equal(forkLabel("", "box-x"), "");
  assert.equal(forkLabel(null, "box-x"), "");
  const long = forkLabel("가".repeat(200), "box-x");
  assert.ok(long.length <= FORK_LABEL_MAX, "길이 상한");
  assert.ok(long.endsWith(" (복제)"), "꼬리는 잘리지 않는다");
});

test("F4 입력 — 작업 자리·프로젝트·AI·모델·권한을 그대로, fork 만 얹는다(첫 지시·이어받기·승계 없음)", () => {
  const input = sessionForkInput(st(), CONV);
  assert.deepEqual({
    label: input.label, rootKey: input.rootKey, subpath: input.subpath, harness: input.harness, flags: input.flags,
    projectId: input.projectId, projectSrc: input.projectSrc, autoApprove: input.autoApprove, invites: input.invites,
    readOnly: input.readOnly, incognito: input.incognito, writeVis: input.writeVis, restrictRead: input.restrictRead,
    fork: input.fork,
  }, {
    label: "허브 위젯 손보기 (복제)", rootKey: "shared", subpath: "project/4135", harness: "claude",
    flags: { "--model": "fable", "--effort": "high" },
    projectId: 4135, projectSrc: "v6", autoApprove: true, invites: ["yoon"],
    readOnly: false, incognito: false, writeVis: "open", restrictRead: false,
    fork: CONV,
  });
  assert.equal(input.initialPrompt, undefined);
  assert.equal(input.resume, undefined);
  assert.equal(input.resumePick, undefined);
  assert.equal(input.carryConv, undefined, "복제본은 원래 대화를 도는 세션이 아니다");
  assert.equal(input.appId, undefined);
});

test("F5 거절 표 — 확인된 것만 띄운다", () => {
  assert.equal(forkRefusal(facts()), null, "박스 세션 · 대화 id 있음 · 기록 확인 불가(unknown) = 띄운다");
  assert.equal(forkRefusal(facts({ check: "present" })), null);
  assert.equal(forkRefusal(facts({ st: null }))?.status, 409);
  assert.equal(forkRefusal(facts({ me: "yoon" }))?.status, 403, "남의 세션");
  assert.equal(forkRefusal(facts({ st: st({ app_id: "writer" }) }))?.status, 409, "앱 세션");
  assert.match(forkRefusal(facts({ st: st({ harness: "grok" }) }))?.message || "", /아직 복제할 수 없습니다/);
  assert.match(forkRefusal(facts({ convId: null }))?.message || "", /아직 복제할 대화가 없습니다/);
  assert.match(forkRefusal(facts({ convId: "a b;rm" }))?.message || "", /아직 복제할 대화가 없습니다/, "형식이 틀린 id 는 없는 것과 같다");
  assert.match(forkRefusal(facts({ check: "absent" }))?.message || "", /대화 기록을 찾지 못했습니다/);
});

test("F6 노드 세션 — 꺼져 있거나 op 를 선언하지 않았으면 보내지 않는다", () => {
  assert.match(forkRefusal(facts({ nodeId: "mac", nodeOnline: false, nodeCanFork: true }))?.message || "", /연결돼 있지 않아/);
  assert.match(forkRefusal(facts({ nodeId: "mac", nodeOnline: true, nodeCanFork: false }))?.message || "", /아직 세션 복제를 모릅니다/);
  assert.equal(forkRefusal(facts({ nodeId: "mac", nodeOnline: true, nodeCanFork: true })), null);
  // 남의 세션이면 노드 사정보다 그 말이 먼저다(고칠 수 없는 것부터)
  assert.equal(forkRefusal(facts({ me: "yoon", nodeId: "mac", nodeOnline: false }))?.status, 403);
});

test("F7 태스크 — 같은 프로젝트의 진행 중 태스크만 물려받는다(끝난 일을 복제로 다시 열지 않는다)", () => {
  assert.equal(forkInheritsTask({ id: 4159, status: "in_progress", project_id: 4135 }, 4135), true);
  assert.equal(forkInheritsTask({ id: 4159, status: "done", project_id: 4135 }, 4135), false);
  assert.equal(forkInheritsTask({ id: 4159, status: "todo", project_id: 4135 }, 4135), false);
  assert.equal(forkInheritsTask({ id: 4159, status: "in_progress", project_id: 9999 }, 4135), false, "다른 프로젝트의 태스크");
  assert.equal(forkInheritsTask(null, 4135), false);
  assert.equal(forkInheritsTask({ id: 4159, status: "in_progress", project_id: 4135 }, undefined), false);
});

// createSession 은 tmux 를 실제로 띄우는 함수라 여기서 부르지 않는다(실측은 PR 본문 — 두 하네스로 끝까지 돌렸다).
//  대신 **이 기능이 조용히 죽는 두 자리**를 글자로 못 박는다(리뷰 지적): ① fork 가 이어받기보다 앞서 argv 에 실리는가
//  ② fork 면 pane 이 셸인 모드(app-server · 대화 런타임)로 안 가는가 — 가면 argv 가 만들어지고도 실행되지 않는다.
test("F8 createSession — fork 는 이어받기보다 앞서고, pane 이 셸인 모드로 가지 않는다", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = [path.join(here, "sessions.ts"), path.join(here, "..", "..", "src", "terminal", "sessions.ts")].find((p) => fs.existsSync(p));
  assert.ok(file, "sessions.ts 원문을 찾지 못했다");
  const src = fs.readFileSync(file!, "utf8");
  const iFork = src.indexOf("if (input.fork) {");
  const iResume = src.indexOf("} else if (input.resume) {");
  assert.ok(iFork > 0 && iResume > iFork, "fork 분기가 resume 분기 앞에 있어야 한다");
  assert.ok(src.slice(iFork, iResume).includes("harness.forkArgv(input.fork)"), "fork 분기가 하네스의 복제 argv 를 싣는다");
  assert.ok(/const chatMode = \(input\.loginFor \|\| input\.fork\) \? "tmux"/.test(src), "fork 면 codex 도 터미널 TUI 로 뜬다");
  assert.ok(/const chatRuntime = !input\.loginFor && !input\.fork && /.test(src), "fork 면 대화 런타임으로 가지 않는다");
});

// ── 2026-09-28 매니지드 실측: 사람 PC 노드의 Claude Code 세션은 말을 주고받기 전에도 복제가 받아들여졌고,
//    복제본은 «No conversation found with session ID» 로 끝난 채 열렸다. 노드에 직접 물어 거절한다.
test("F9 노드에 물을 때 — 게이트웨이가 못 본 · 살아 있는 · claude 세션만", () => {
  const ask = (over: Partial<Parameters<typeof shouldAskNodeForTranscript>[0]> = {}): boolean => shouldAskNodeForTranscript({
    check: "unknown", harness: "claude", nodeId: "mac", convId: CONV, dirExact: true, sourceLive: true, nodeCanStat: true, ...over,
  });
  assert.equal(ask(), true);
  assert.equal(ask({ harness: null }), true, "하네스가 비어 있으면 claude 다(기본값)");
  assert.equal(ask({ check: "present" }), false, "게이트웨이가 이미 확답을 냈다");
  assert.equal(ask({ check: "absent" }), false);
  assert.equal(ask({ nodeId: "" }), false, "박스 세션 — 물을 노드가 없다");
  assert.equal(ask({ convId: null }), false, "대화 id 가 없으면 앞의 판정이 거절한다");
  assert.equal(ask({ harness: "codex" }), false, "Codex 는 말하기 전에는 대화 id 가 없다 — 물을 일이 없다");
  assert.equal(ask({ dirExact: false }), false, "규약으로 폴더를 못 짚으면 노드의 빈손도 «없다» 가 아니다");
  assert.equal(ask({ sourceLive: false }), false, "노드는 제 tmux 에 있는 세션의 파일만 찾는다");
  assert.equal(ask({ nodeCanStat: false }), false, "옛 번들 — 종전대로 확인 없이 띄운다");
});

test("F10 노드의 답 → 세 값 — 모양이 어긋난 답은 «못 봤다» 다", () => {
  assert.equal(forkCheckFromNodeStat({ found: true, size: 1200, offset: 0, data: "", eof: false }), "present");
  assert.equal(forkCheckFromNodeStat({ found: false, size: 0, offset: 0, data: "", eof: true }), "absent");
  assert.equal(forkCheckFromNodeStat({ found: true, size: 0 }), "absent", "0바이트 파일은 하네스가 못 읽는다");
  for (const bad of [null, undefined, "", 0, [], { size: 10 }, { found: "yes", size: 10 }, { found: true }, { found: true, size: -1 }, { found: true, size: "x" }]) {
    assert.equal(forkCheckFromNodeStat(bad), "unknown", JSON.stringify(bad) ?? String(bad));
  }
});

test("F11 대화 파일이 없을 때의 말 — 살아 있는 세션이면 «아직 말을 안 했다», 아니면 «기록이 없다»", () => {
  assert.match(forkRefusal(facts({ check: "absent", sourceLive: true }))?.message || "", /아직 복제할 대화가 없습니다/);
  assert.match(forkRefusal(facts({ check: "absent", sourceLive: false }))?.message || "", /대화 기록을 찾지 못했습니다/);
  assert.match(forkRefusal(facts({ check: "absent" }))?.message || "", /대화 기록을 찾지 못했습니다/, "모르면 종전 말 그대로");
  assert.equal(forkRefusal(facts({ check: "absent", sourceLive: true }))?.status, 409);
  // 남의 세션이면 그 말이 먼저다
  assert.equal(forkRefusal(facts({ me: "yoon", check: "absent", sourceLive: true }))?.status, 403);
});

test("F12 라우트 — 노드에 묻는 자리는 판정(shouldAskNodeForTranscript)을 지나고, 답은 forkCheckFromNodeStat 로 읽는다", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "../../src/terminal/routes.ts"), "utf8");
  const i = src.indexOf('app.post("/api/ui/terminal/sessions/:id/fork"');
  assert.ok(i > 0);
  const body = src.slice(i, src.indexOf("res.json({ ok: true, from: id, session })", i));
  assert.match(body, /shouldAskNodeForTranscript\(\{[\s\S]*?\}\)\)\s*\{\s*check = forkCheckFromNodeStat\(await nodeRpc\(nodeId, "chatTranscript", \{ id, threadId: convId, offset: 0, len: 0 \}\)\.catch\(\(\) => null\)\)/);
  assert.ok(body.indexOf("forkCheckFromNodeStat(") < body.indexOf("const no = forkRefusal("), "묻기가 거절 판정보다 앞이다");
  assert.match(body, /forkRefusal\(\{[\s\S]*?sourceLive/);
});

// #3870 — 초대받은 사람도 복제한다(원준 2026-09-30 «둘 다 되게 해봐»). 복제본은 주인 이름으로 뜨고(라우트), 여기 표는
//  «누가 누를 수 있나» 만 가른다.
//   🔴 초대를 안 보면 — 초대받은 사람이 눌러도 403(종전 동작 — 신고 그 자체).
//   🔴 초대만 보고 다른 거절을 건너뛰면 — 앱 세션·대화 없음·꺼진 노드도 초대받은 사람에겐 통과해 빈 복제본이 뜬다.
test("F7 ★초대받은 사람은 복제할 수 있다 · 초대받지 않은 사람은 여전히 403", () => {
  assert.equal(forkRefusal(facts({ me: "yoon", invited: true })), null, "🔴 초대받은 사람이 거절됐다");
  assert.equal(forkRefusal(facts({ me: "yoon", invited: false }))?.status, 403, "초대받지 않은 남");
  assert.equal(forkRefusal(facts({ me: "yoon" }))?.status, 403, "invited 생략 = 아니다(fail-closed)");
});

test("F8 ★초대받은 사람에게도 나머지 거절은 그대로 — 앱 세션 · 대화 없음 · 꺼진 노드", () => {
  assert.equal(forkRefusal(facts({ me: "yoon", invited: true, st: st({ app_id: "writer" }) }))?.status, 409);
  assert.match(forkRefusal(facts({ me: "yoon", invited: true, convId: null }))?.message || "", /아직 복제할 대화가 없습니다/);
  assert.match(forkRefusal(facts({ me: "yoon", invited: true, nodeId: "mac", nodeOnline: false, nodeCanFork: true }))?.message || "", /연결돼 있지 않아/);
});

// ── #5925 복제본은 누른 사람의 세션이다(원준 2026-12-04 «세션 복제했을 때 그거 소유를 처음에는 디폴트로 나만 보게 가능? 다른 사람이 초대한 세션이더라도») ──
//  🔴 종전: 초대받은 사람의 복제본은 주인 이름으로 뜨고 초대 명단을 물려받았다 — 주인이 복제본을 다 보고, 누른 사람은 사람을 못 내보냈다.

test("F13 ★초대 명단 — 기본은 아무도 없다 · 고르면 원래 사람들(주인 포함)에서 나만 뺀다", () => {
  assert.deepEqual(forkInvites({ owner: "jang", me: "yoon", invites: ["yoon", "kim"], share: false }), [], "🔴 기본인데 누군가 초대됐다");
  assert.deepEqual(forkInvites({ owner: "jang", me: "yoon", invites: ["yoon", "kim"], share: true }), ["jang", "kim"], "주인 + 다른 초대받은 사람");
  assert.deepEqual(forkInvites({ owner: "jang", me: "jang", invites: ["yoon", "", " yoon "], share: true }), ["yoon"], "주인이 누르면 주인은 빠지고 중복·빈 값은 접는다");
  assert.deepEqual(forkInvites({ owner: "jang", me: "jang", invites: ["yoon"], share: false }), [], "주인이 눌러도 기본은 나만");
  assert.deepEqual(forkInvites({ owner: "jang", me: "yoon", invites: null, share: true }), ["jang"], "명단이 없어도 주인은 들어간다");
});

test("F14 ★남의 PC 세션 복제 — forkSession 이 아니라 기록 받기(chatTranscript)와 «살아 있음» 이 필요하다", () => {
  const node = { nodeId: "mac", nodeOnline: true, st: st({ node_id: "mac" }) };
  //  초대받은 사람: 노드가 forkSession 을 몰라도 된다(복제본은 중앙에서 뜬다).
  assert.equal(forkRefusal(facts({ ...node, me: "yoon", invited: true, nodeCanFork: false, nodeCanRead: true, sourceLive: true })), null, "🔴 중앙에서 띄울 수 있는데 노드 op 때문에 거절했다");
  assert.match(forkRefusal(facts({ ...node, me: "yoon", invited: true, nodeCanFork: true, nodeCanRead: false, sourceLive: true }))?.message || "", /대화 기록 보내기를 모릅니다/);
  assert.match(forkRefusal(facts({ ...node, me: "yoon", invited: true, nodeCanFork: true, nodeCanRead: true, sourceLive: false }))?.message || "", /꺼져 있어 대화 기록을 가져올 수 없습니다/);
  assert.match(forkRefusal(facts({ ...node, me: "yoon", invited: true, nodeOnline: false, nodeCanRead: true, sourceLive: true }))?.message || "", /연결돼 있지 않아/, "꺼진 컴퓨터가 먼저");
  //  주인: 종전 그대로(그 PC 에서 forkSession).
  assert.match(forkRefusal(facts({ ...node, nodeCanFork: false, nodeCanRead: true, sourceLive: true }))?.message || "", /세션 복제를 모릅니다/);
  assert.equal(forkRefusal(facts({ ...node, nodeCanFork: true })), null);
  //  #5925 후속 — 주인이라도 **다른 컴퓨터에서** 띄우면(copy) 그 PC 의 forkSession 이 아니라 기록 받기가 필요하다.
  assert.equal(forkRefusal(facts({ ...node, copy: true, nodeCanFork: false, nodeCanRead: true, sourceLive: true })), null, "🔴 다른 곳에서 띄우는데 원래 PC 의 forkSession 을 요구했다");
  assert.match(forkRefusal(facts({ ...node, copy: true, nodeCanFork: true, nodeCanRead: true, sourceLive: false }))?.message || "", /꺼져 있어/);
});

test("F19 ★어디서 띄우나 — 복제 창이 고른 컴퓨터 · 복사는 «내 세션을 원래 자리에서» 가 아닐 때 전부", () => {
  //  [owner, me, source, requested] → { target, copy }
  const rows: Array<[string, string, string, unknown, string, boolean, string]> = [
    ["jang", "jang", "", "", "", false, "내 중앙 세션 → 중앙: 종전 그대로 그 자리에서"],
    ["jang", "jang", "mac", "mac", "mac", false, "내 PC 세션 → 그 PC: 그 자리에서(forkSession)"],
    ["jang", "jang", "mac", "", "", true, "내 PC 세션 → 중앙: 복사"],
    ["jang", "jang", "", "mac", "mac", true, "내 중앙 세션 → 내 PC: 복사"],
    ["jang", "jang", "mac", "air", "air", true, "내 PC 세션 → 다른 내 PC: 복사"],
    ["jang", "yoon", "mac", "air", "air", true, "🔴 남의 PC 세션 → 내 PC(원준 요청): 복사해 내 PC 에서"],
    ["jang", "yoon", "mac", "mac", "mac", true, "남의 PC 세션 → 그 PC(공유 노드): 그래도 내 자리로 복사"],
    ["jang", "yoon", "", "", "", true, "남의 중앙 세션 → 중앙: 복사"],
    ["jang", "jang", "mac", undefined, "mac", false, "옛 화면(안 보냄) · 내 세션 → 원래 자리"],
    ["jang", "yoon", "mac", undefined, "", true, "옛 화면(안 보냄) · 남의 세션 → 중앙(종전 규칙)"],
    ["jang", "jang", "mac", 7, "mac", false, "문자열이 아니면 안 보낸 것으로"],
  ];
  for (const [owner, me, source, requested, target, copy, why] of rows) {
    assert.deepEqual(forkPlace({ owner, me, source, requested }), { target, copy }, why);
  }
});

test("F20 고른 컴퓨터가 받을 수 있나 — 기록 받기·복제를 아는 번들 · 그 AI 가 깔려 있나(미보고 = 제한 없음)", () => {
  assert.equal(forkTargetRefusal({ harness: "claude", canStage: true, canFork: true, harnesses: ["claude", "codex", "shell"] }), null);
  assert.equal(forkTargetRefusal({ harness: "claude", canStage: true, canFork: true, harnesses: null }), null, "미보고 = 제한 없음");
  assert.equal(forkTargetRefusal({ harness: "claude", canStage: true, canFork: true, harnesses: [] }), null, "빈 보고 = 제한 없음(피커와 같은 규칙)");
  assert.match(forkTargetRefusal({ harness: "claude", canStage: false, canFork: true, harnesses: null })?.message || "", /복제본 받기를 모릅니다/, "🔴 옛 번들에 기록을 보낸다");
  assert.match(forkTargetRefusal({ harness: "claude", canStage: true, canFork: false, harnesses: null })?.message || "", /복제본 받기를 모릅니다/, "🔴 fork 를 모르는 번들은 빈 대화를 연다");
  assert.match(forkTargetRefusal({ harness: "codex", canStage: true, canFork: true, harnesses: ["claude", "shell"] })?.message || "", /설치돼 있지 않아/);
});

test("F15 ★복사할 자리 — claude 는 누른 사람 설정 폴더의 «작업 폴더 칸», codex 는 sessions/Y/M/D", () => {
  const base = { convId: CONV, cwd: "/work/shared/project/4135", claudeRoot: "/home/box_yoon/.claude", codexHome: "/home/box_yoon/.codex" };
  assert.equal(forkCopyDest({ ...base, harness: "claude" }), `/home/box_yoon/.claude/projects/-work-shared-project-4135/${CONV}.jsonl`);
  assert.equal(forkCopyDest({ ...base, harness: "claude", cwd: "/w/" + "x".repeat(300) }), null, "규약이 폴더를 못 짚으면(200자 초과) 자리를 모른다");
  assert.equal(forkCopyDest({ ...base, harness: "claude", convId: "../../etc/passwd" }), null, "대화 id 모양이 아니면 자리를 만들지 않는다");
  const name = `rollout-2026-11-04T16-45-04-${CONV}.jsonl`;
  assert.equal(forkCopyDest({ ...base, harness: "codex", sourceName: name }), `/home/box_yoon/.codex/sessions/2026/11/04/${name}`);
  assert.equal(forkCopyDest({ ...base, harness: "opencode" }), null, "복제 수단이 실증 안 된 AI");
});

test("F16 codex 파일 이름 — 원래 이름이 그 대화의 것이면 그대로 · 아니면 첫 줄 시각 · 그것도 없으면 지금", () => {
  const name = `rollout-2026-11-04T16-45-04-${CONV}.jsonl`;
  assert.equal(codexRolloutName(CONV, name, null), name);
  const meta = JSON.stringify({ timestamp: "2026-12-04T09:00:00.000Z", type: "session_meta", payload: { id: CONV, timestamp: "2026-12-03T23:59:58.120Z" } });
  assert.equal(codexRolloutName(CONV, null, meta), `rollout-2026-12-03T23-59-58-${CONV}.jsonl`, "payload 시각이 먼저");
  assert.equal(codexRolloutName(CONV, `rollout-2026-11-04T16-45-04-other-${"0".repeat(8)}.jsonl`, "not json", new Date("2026-01-02T03:04:05Z")),
    `rollout-2026-01-02T03-04-05-${CONV}.jsonl`, "다른 대화의 이름은 안 쓴다 · JSON 아니면 지금");
});

test("F17 ★라우트 — 남의 세션은 주인 이름(합성 사용자)으로 띄우지 않고, 기록을 고른 컴퓨터의 내 자리로 복사한 뒤 내 이름으로", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "../../src/terminal/routes.ts"), "utf8");
  const i = src.indexOf('app.post("/api/ui/terminal/sessions/:id/fork"');
  const j = src.indexOf('app.post("/api/ui/terminal/sessions/:id",', i);
  assert.ok(i > 0 && j > i);
  const body = src.slice(i, j);
  assert.doesNotMatch(body, /userId:\s*owner\b/, "🔴 복제본을 주인 이름(합성 사용자)으로 띄운다");
  assert.doesNotMatch(body, /owned:\s*false/, "🔴 복제본을 «내 것 아님» 으로 돌려준다");
  assert.match(body, /forkInvites\(\{ owner, me, invites: st!\.invites, share: b\.share === true \}\)/, "초대는 forkInvites 로(기본 0명)");
  assert.match(body, /const place = forkPlace\(\{ owner, me, source: nodeId, requested: b\.node \}\)/, "어디서 띄울지는 복제 창이 고른다");
  const k = body.indexOf("} else {", body.indexOf("if (!place.copy) {"));
  assert.ok(k > 0, "복사 갈래가 따로 있다");
  const other = body.slice(k);
  assert.ok(other.indexOf("placeForkCopy(") > 0 && other.indexOf("placeForkCopy(") < other.indexOf("launchSession("), "기록을 옮긴 **뒤** 띄운다(중앙)");
  assert.doesNotMatch(other, /writeForkCopy\(/, "🔴 그 자리에 이미 있는 (남의) 기록을 확인 없이 덮는다 — placeForkCopy 로");
  assert.ok(other.indexOf('"forkStage"') > 0 && other.indexOf('"forkStage"') < other.indexOf("launchSession("), "기록을 보낸 **뒤** 띄운다(고른 PC)");
  assert.match(other, /launchSession\(user, input, \{ nodeId: target, invites: await validateInvites\(shareWith, me\), nodeOp: "forkSession", hostProfile: targetHostProfile \}\)/, "🔴 고른 PC 에서 내 이름으로 · forkSession · 기록을 둔 자리와 같은 hostProfile");
  assert.match(other, /launchSession\(user, input, \{ nodeId: "", invites: \[\] \}\)/, "중앙이면 누른 사람 이름으로 중앙에서");
  //  고른 컴퓨터의 접근·연결·받을 줄 아는지는 기록을 옮기기 **전에** 본다.
  assert.ok(body.indexOf("requireCreatableNode(me, place.target)") > 0 && body.indexOf("requireCreatableNode(me, place.target)") < body.indexOf("copyFrom("), "🔴 못 쓰는 컴퓨터로 기록부터 옮긴다");
  assert.ok(body.indexOf("forkTargetRefusal(") > 0 && body.indexOf("forkTargetRefusal(") < body.indexOf("copyFrom("));
  //  노드로 보낼 hostProfile 은 launchSession 이 그 PC 에 실을 값과 같은 셈이어야 한다(다르면 그 PC 의 하네스가 다른 설정 폴더를 본다).
  assert.match(body, /const targetHostProfile = place\.target \? await getNode\(place\.target\)\.then\(\(n\) => !!n && nodeHostProfile\(n, me\)\)/);
  assert.match(other, /hostProfile: targetHostProfile,/, "🔴 기록을 둘 자리와 띄울 자리의 hostProfile 을 따로 셈한다");
  const launch = fs.readFileSync(path.join(here, "../../src/terminal/session-launch.ts"), "utf8");
  assert.match(launch, /const hostProfile = opts\.hostProfile \?\? await getNode\(nodeId\)/, "🔴 launchSession 이 넘겨받은 hostProfile 을 무시하고 다시 셈한다");
  //  그 PC 의 두기는 비동기 — commit 뒤 끝까지 기다린다(15초 RPC 를 넘겨도 «실패» 해 놓고 사본이 남지 않게).
  assert.ok(other.indexOf("waitForkPlaced(") > other.indexOf("commit: true"), "🔴 commit 의 끝을 기다리지 않는다");
});

test("F18 ★라우트 안전장치 — 로컬 읽기는 링크 검사를 거치고 · 크기로 거절하지 않음 · 반쪽 줄 자르기 · 못 띄우면 사본 치우기", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "../../src/terminal/routes.ts"), "utf8");
  const i = src.indexOf('app.post("/api/ui/terminal/sessions/:id/fork"');
  const body = src.slice(i, src.indexOf('app.post("/api/ui/terminal/sessions/:id",', i));
  assert.match(body, /if \(ownerOs && memberExecConfigured\(\)\) \{[\s\S]*?tfs\.read\([\s\S]*?\} else \{[\s\S]*?openLocalForkSource\(/, "🔴 게이트웨이 권한 읽기가 링크 검사를 안 거친다");
  assert.doesNotMatch(body, /너무 커서|MAX_BYTES/, "🔴 긴 대화를 크기로 거절한다(원준: «대화 기록이 크다고 왜 거절해??»)");
  assert.match(body, /await wholeLines\(raw\)/);
  assert.match(body, /catch \(e\) \{[\s\S]*?if \(left\) await left\.undo\(\);\s*throw e;/, "🔴 못 띄웠는데 사본을 남긴다");
  assert.match(body, /undo: \(\) => \(placed\.created \? removeForkCopy\(\{ osUser, file: file! \}\) : Promise\.resolve\(\)\)/, "🔴 중앙: 전부터 있던 (남의) 기록까지 치운다");
  assert.match(body, /undo: \(\) => nodeRpc\(target, "forkStage", \{ \.\.\.meta, abort: true \}\)/, "고른 PC 의 사본 치우기(새로 만든 것만 — 그 PC 가 가린다)");
  assert.doesNotMatch(body, /committed: true/, "🔴 «이미 뒀다» 를 게이트웨이가 우겨 그 PC 가 전부터 있던 파일을 지운다");
  assert.match(body, /\} catch \(e\) \{(?:\s*\/\/[^\n]*)*\s*await nodeRpc\(target, "forkStage", \{ \.\.\.meta, abort: true \}\)/, "보내다 실패하면 받던 조각 치우기");
});
