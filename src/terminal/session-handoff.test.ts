import { strict as assert } from "node:assert";
import test from "node:test";
import type { SessionState } from "../sessions/session-state.js";
import { HANDOFF_CONTEXT_MAX, HANDOFF_PROMPT_MAX, handoffPlace, sessionHandoffInput, sessionHandoffPrompt } from "./session-handoff.js";
import { readFileSync } from "node:fs";

test("하네스 전환 프롬프트는 선택 설정과 이전 대화를 함께 넘긴다", () => {
  const out = sessionHandoffPrompt("codex", "antigravity", { "--model": "gemini-3.7-flash-high", "--effort": "high" }, "사용자: 계속해\nAI: 진행 중");
  assert.match(out, /codex → antigravity/);
  assert.match(out, /--model=gemini-3\.7-flash-high/);
  assert.match(out, /<previous_session_context>[\s\S]*사용자: 계속해/);
});

test("긴 이전 대화는 최신 꼬리를 보존하고 첫 지시 상한을 넘지 않는다", () => {
  const old = "a".repeat(5000), recent = "z".repeat(HANDOFF_CONTEXT_MAX);
  const out = sessionHandoffPrompt("codex", "codex", {}, old + recent);
  assert.ok(out.length <= HANDOFF_PROMPT_MAX);
  assert.ok(out.includes("z".repeat(1000)), "최신 대화 꼬리가 빠졌다");
  assert.ok(!out.includes("a".repeat(1000)), "오래된 앞부분이 남았다");
});

test("화면이 대화를 못 읽어도 전환 세션이 해야 할 다음 행동을 명시한다", () => {
  const out = sessionHandoffPrompt("opencode", "claude", {}, "");
  assert.match(out, /작업 폴더와 프로젝트 맥락부터 확인/);
});

test("새 하네스는 원 세션의 작업 자리·프로젝트·권한을 그대로 이어받는다", () => {
  const st: SessionState = {
    id: "box-yoon-old", owner: "yoon", label: "이어 할 일", harness: "claude",
    dir: "/work/project/1870", root_key: "shared", subpath: "project/1870", flags: {},
    auto_approve: true, invites: ["jang"], project_id: 1870, project_src: "org", app_id: "writer",
    read_only: true, incognito: false, write_vis: "audience", restrict_read: true,
    created: 1, last_busy: null, last_seen: null, claude_session_id: null, transcript_path: null,
    exited_at: null, exit_reason: null, node_id: null,
  };
  const input = sessionHandoffInput(st, "codex", { "--model": "gpt-5.6-sol" }, "사용자: 계속해");
  assert.deepEqual({
    label: input.label, rootKey: input.rootKey, subpath: input.subpath, projectId: input.projectId,
    projectSrc: input.projectSrc, autoApprove: input.autoApprove, invites: input.invites,
    readOnly: input.readOnly, incognito: input.incognito, writeVis: input.writeVis,
    restrictRead: input.restrictRead, appId: input.appId,
  }, {
    label: "이어 할 일", rootKey: "shared", subpath: "project/1870", projectId: 1870,
    projectSrc: "org", autoApprove: true, invites: ["jang"], readOnly: true,
    incognito: false, writeVis: "audience", restrictRead: true, appId: "writer",
  });
  assert.match(input.initialPrompt || "", /claude → codex/);
});

test("#4418 전환은 이름의 출처도 잇는다 — 받아 온 이름이라 사람 이름으로 굳지 않게(출처 없는 옛 행은 안 싣는다 · 모르는 값은 rule)", () => {
  const base: SessionState = {
    id: "box-yoon-old", owner: "yoon", label: "결제 백오프", harness: "claude",
    dir: "/work/project/1870", root_key: "shared", subpath: "project/1870", flags: {},
    auto_approve: false, invites: [], project_id: 1870, project_src: "v6", app_id: null,
    read_only: false, incognito: false, write_vis: null, restrict_read: false,
    created: 1, last_busy: null, last_seen: null, claude_session_id: null, transcript_path: null,
    exited_at: null, exit_reason: null, node_id: null,
  };
  for (const [stored, want] of [["agent", "agent"], ["human", "human"], ["rule", "rule"], ["id", "id"], [null, undefined], ["", undefined], ["???", "rule"]] as const) {
    assert.equal(sessionHandoffInput({ ...base, label_source: stored }, "codex", {}, "").labelSource, want, `출처 ${stored}`);
  }
});

// #6024 — 전환한 새 세션을 띄울 자리. 엣지 표: (원래 자리 × 화면이 보낸 값) → (띄울 자리, 옮기나)
test("전환 자리: 안 보내면 원래 자리, 보내면 그 자리('' = 중앙)", () => {
  const rows: Array<[string, unknown, string, boolean, string]> = [
    ["", undefined, "", false, "옛 화면 · 중앙 세션 → 중앙 그대로"],
    ["mac", undefined, "mac", false, "옛 화면 · 노드 세션 → 그 노드 그대로"],
    ["mac", null, "mac", false, "null 은 «안 보냄» 과 같다"],
    ["mac", 7, "mac", false, "문자열이 아닌 값은 무시한다"],
    ["mac", "", "", true, "노드 세션을 중앙으로"],
    ["", "mac", "mac", true, "중앙 세션을 노드로"],
    ["mac", "mini", "mini", true, "다른 노드로"],
    ["mac", " mac ", "mac", false, "같은 자리를 고르면 옮기지 않는다(공백 접기)"],
    ["", "", "", false, "중앙에서 중앙"],
  ];
  for (const [source, requested, target, moved, why] of rows) {
    assert.deepEqual(handoffPlace({ source, requested }), { target, moved }, why);
  }
});

test("전환 라우트는 화면이 고른 자리를 쓰고, 옮길 때는 중앙의 «원래 세션이 있나» 확인을 건너뛴다", () => {
  const src = readFileSync(new URL("../../src/terminal/routes.ts", import.meta.url), "utf8");
  const at = src.indexOf('app.post("/api/ui/terminal/sessions/:id/handoff"');
  const body = src.slice(at, src.indexOf("app.post(", at + 10));
  assert.match(body, /handoffPlace\(\{ source, requested: b\.node \}\)/, "자리는 handoffPlace 가 정한다");
  assert.match(body, /if \(st\.owner !== me\) throw new HttpError\(403,/, "원본 주인이 아니면 이전 대화의 범위를 넘기지 않는다");
  assert.match(body, /if \(!nodeId && !moved && !\(await canAttach\(id, me\)\)\)/, "그대로 중앙에서 여는 경우에만 중앙 tmux를 확인한다");
  assert.match(body, /launchSession\(userOf\(req\), input, \{ nodeId, invites: st\.invites \?\? \[\], previousId: id \}\)/,
    "고른 자리에서 현재 사용자의 세션으로 열고 원래 초대와 설정을 함께 전달한다");
});
