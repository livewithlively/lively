// #6120 — Cursor 를 찾고 · 띄우고 · 로그인하고 · 안내하는 모든 자리가 `cursor-agent` 를 쓴다(사양 표 F5~F8).
//  `agent` 는 Grok Build 설치기가 덮는 이름이라, 그 이름을 쓰는 자리가 하나라도 남으면 Cursor 자리에 Grok 이 뜬다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CURSOR_BIN, HARNESSES, harnessLoginArgv, harnessResumeCommand } from "./catalog.js";
import { aiLoginArgv } from "./ai-login-flow.js";
import { CANARY_PROBES } from "../org/canary/probes.js";

const cursor = HARNESSES.find((h) => h.key === "cursor");
/** 사람이나 셸이 맨 `agent` 명령을 치게 하는 글 — `cursor-agent` 안의 agent 는 빼고 본다 */
const BARE_AGENT = /(^|[^\w-])agent (login|status|acp|--)/;

test("F5 — 카탈로그의 Cursor 실행 파일은 cursor-agent 다(비면 셸로 취급되고, agent 면 Grok 이 뜬다)", () => {
  assert.ok(cursor, "Cursor 하네스가 카탈로그에 있다");
  assert.equal(CURSOR_BIN, "cursor-agent");
  assert.equal(cursor!.bin, CURSOR_BIN);
});

test("F6 — 사람에게 보이는 Cursor 안내는 맨 agent 명령을 말하지 않는다", () => {
  const texts: Array<[string, string]> = [
    ["모델 칸 설명", String(cursor!.flags.find((f) => f.name === "--model")?.desc ?? "")],
    ...(cursor!.failHint ?? []).map((t): [string, string] => ["실패 안내", t]),
    ...(cursor!.loginSteps ?? []).map((t): [string, string] => ["로그인 단계", t]),
    ["이어 열기 명령", harnessResumeCommand("cursor", "fd03a22a-0c33-4c18-9f56-a04107378143")],
  ];
  for (const [what, t] of texts) assert.doesNotMatch(t, BARE_AGENT, `${what}: ${t}`);
  assert.match(texts[0][1], /cursor-agent --list-models/);
  assert.ok(texts.filter(([w]) => w === "로그인 단계").some(([, t]) => /cursor-agent login/.test(t)), "로그인 단계가 cursor-agent login 을 말한다");
  assert.match(harnessResumeCommand("cursor", "fd03a22a-0c33-4c18-9f56-a04107378143"), /^cursor-agent --resume=fd03a22a/);
});

test("F7 — 로그인 명령과 로그인 세션 스크립트는 cursor-agent 를 띄운다", () => {
  assert.deepEqual(aiLoginArgv("cursor"), ["cursor-agent", "login"]);
  const argv = harnessLoginArgv("cursor");
  assert.ok(argv, "Cursor 로그인 세션이 있다");
  const script = argv!.join(" ");
  assert.match(script, /NO_OPEN_BROWSER=1 cursor-agent login/);
  assert.match(script, /cursor-agent status/);
  assert.doesNotMatch(script, BARE_AGENT);
});

test("F8 — Cursor 설치기 감시는 설치기가 cursor-agent 를 계속 만드는지도 본다", () => {
  const probes = CANARY_PROBES.filter((p) => p.key.startsWith("d.harness_install.cursor."));
  assert.equal(probes.length, 2, "POSIX · Windows");
  const contains = (os: string) => (probes.find((p) => p.key.endsWith(`.${os}`))?.expect as { contains?: string[] } | undefined)?.contains ?? [];
  assert.ok(contains("posix").includes("bin/cursor-agent"), `${contains("posix")}`);
  assert.ok(contains("posix").includes("bin/agent"), "self-host 설치 스크립트는 설치기 결과의 .local/bin/agent 에서 실제 파일을 꺼낸다");
  assert.ok(contains("win").includes("cursor-agent.cmd"), `${contains("win")}`);
  assert.ok(contains("posix").includes("downloads.cursor.com"), "원래 지문도 그대로 본다");
});
