// #6120 — 노드의 하네스 감지(detectHarnesses)가 Grok 의 `agent` 를 Cursor 로 오인하지 않는다.
//  실제로 돌려 잰다: PATH 를 가짜 실행 파일만 든 임시 폴더로 바꾸고, 그 폴더의 `agent` · `cursor-agent` · `grok` 이
//  무엇을 출력하느냐에 따라 노드가 보고할 하네스 목록이 어떻게 되는지 본다(사양 표 F1~F4).
//  배경: Grok 설치기는 `~/.local/bin/agent` 를 제 것으로 덮는다(맥미니 실측 `agent --version` → `grok 1.0.60`).
//   Cursor 는 공식 설치기 · Homebrew · 매니지드 이미지 · self-host 스크립트 모두 `cursor-agent` 를 만든다(Homebrew 는 그것만).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectHarnesses } from "./tasks.js";

const GROK_VERSION = "grok 1.0.60 (01a8e1c591c0) [stable]";   // 맥미니 `agent --version` 실측
const CURSOR_VERSION = "2026.12.10-bbb5732";                   // Cursor 설치기 2026-12-11 판

function stub(dir: string, name: string, out: string): void {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho '${out}'\n`, { mode: 0o755 });
}

/** 이 가짜 실행 파일들만 PATH 에 있는 컴퓨터에서 노드가 보고할 하네스 목록 */
async function detectWith(bins: Record<string, string>): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "detect-6120-"));
  for (const [name, out] of Object.entries(bins)) stub(dir, name, out);
  const saved = process.env.PATH;
  process.env.PATH = dir;
  try { return await detectHarnesses(); }
  finally { process.env.PATH = saved; fs.rmSync(dir, { recursive: true, force: true }); }
}

const posixOnly = { skip: process.platform === "win32" ? "가짜 실행 파일이 sh 스크립트다" : false };

test("F1 — agent 가 Grok 이고 cursor-agent 가 없으면(맥미니) Cursor 를 쓸 수 있다고 보고하지 않는다", posixOnly, async () => {
  const got = await detectWith({ agent: GROK_VERSION, grok: GROK_VERSION });
  assert.ok(got.includes("grok"), `배선 — 가짜 grok 은 찾았다: ${got}`);
  assert.ok(!got.includes("cursor"), `Grok 의 agent 를 Cursor 로 보면 안 된다: ${got}`);
});

test("F2 — agent 가 Grok 이어도 cursor-agent 가 있으면 Cursor 를 쓸 수 있다(Grok 을 나중에 깐 컴퓨터)", posixOnly, async () => {
  const got = await detectWith({ agent: GROK_VERSION, grok: GROK_VERSION, "cursor-agent": CURSOR_VERSION });
  assert.ok(got.includes("cursor"), `${got}`);
  assert.ok(got.includes("grok"), `${got}`);
});

test("F3 — cursor-agent 만 있어도(Homebrew cask cursor-cli) Cursor 를 쓸 수 있다", posixOnly, async () => {
  const got = await detectWith({ "cursor-agent": CURSOR_VERSION });
  assert.ok(got.includes("cursor"), `${got}`);
});

test("F4 — 아무것도 없으면 Cursor 도 없다(셸은 늘 있다)", posixOnly, async () => {
  const got = await detectWith({});
  assert.ok(got.includes("shell"), `배선 — 실행 파일이 필요 없는 셸은 늘 있다: ${got}`);
  assert.ok(!got.includes("cursor"), `${got}`);
});

// --version 조차 cli-config.json을 만들 수 있다. 성공·실패 모두 원래 설정과 격리한다.
test("F6 — 버전 조회가 개인 설정을 만들거나 바꾸지 않고, 임시 폴더도 남기지 않는다", posixOnly, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "detect-6933-"));
  const old = { PATH: process.env.PATH, CURSOR_CONFIG_DIR: process.env.CURSOR_CONFIG_DIR, LIVELY_HARNESS_BIN_DIR: process.env.LIVELY_HARNESS_BIN_DIR };
  const personal = path.join(dir, "personal");
  fs.mkdirSync(personal);
  fs.writeFileSync(path.join(personal, "cli-config.json"), "original");
  try {
    process.env.PATH = dir;
    process.env.CURSOR_CONFIG_DIR = personal;
    delete process.env.LIVELY_HARNESS_BIN_DIR;
    for (const exit of [0, 1]) {
      fs.writeFileSync(path.join(dir, "cursor-agent"), `#!/bin/sh
[ "$1" = --version ] && [ -d "$CURSOR_CONFIG_DIR" ] || exit 2
echo "$CURSOR_CONFIG_DIR" > "$PATH/probed"
echo received > "$CURSOR_CONFIG_DIR/cli-config.json"
exit ${exit}
`, { mode: 0o755 });
      const found = await detectHarnesses(["cursor"]);
      const probed = fs.readFileSync(path.join(dir, "probed"), "utf8").trim();
      assert.equal(fs.readFileSync(path.join(personal, "cli-config.json"), "utf8"), "original");
      assert.notEqual(probed, personal);
      assert.equal(fs.existsSync(probed), false);
      assert.deepEqual(found, exit === 0 ? ["cursor"] : []);
      assert.equal(process.env.CURSOR_CONFIG_DIR, personal);
      fs.unlinkSync(path.join(dir, "probed"));
    }
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #6707 — 고객 기기의 게스트: 세션은 격리 컨테이너 안에서 돌고 실행 파일은 세션 이미지에 있다.
test("F5 — 세션 이미지의 실행 파일 자리를 받으면 이 컴퓨터의 PATH 가 아니라 그 자리에 있는 것만 보고한다", posixOnly, async () => {
  const image = fs.mkdtempSync(path.join(os.tmpdir(), "detect-6707-"));
  stub(image, "codex", "codex-cli 0.179.0");
  fs.writeFileSync(path.join(image, "claude"), "내려받다 만 파일", { mode: 0o644 });
  process.env.LIVELY_HARNESS_BIN_DIR = image;
  try { assert.deepEqual((await detectWith({ grok: GROK_VERSION })).sort(), ["codex", "shell"]); }
  finally { delete process.env.LIVELY_HARNESS_BIN_DIR; fs.rmSync(image, { recursive: true, force: true }); }
});
