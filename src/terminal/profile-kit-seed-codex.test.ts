// #6053 — **구성원별 CODEX_HOME 의 키트 배선 보장** 사양 시험 (profile-kit-seed.ts 의 codex 갈래).
//
// ── 무엇이 고장나 있었나(2026-12-21 실측 — 여럿이 쓰는 맥미니 · 원준님 codex 세션) ──────────
// 여럿이 쓰는 컴퓨터는 세션을 구성원별 CODEX_HOME 으로 띄운다(#6355). 그 폴더에는 설정 한 줄(`cli_auth_credentials_store`)뿐이었고
//  codex 는 CODEX_HOME 이 있으면 그 폴더만 읽는다 → 그 구성원의 codex 세션이 라이블리 MCP · 훅 없이 떴다.
//
// ── 여기서 지키는 것(사양의 엣지 표 W · S 행) ────────────────────────────────────────────
//  W. `codexHomeWired(text)` — config.toml 본문에 `[mcp_servers.lively]` 표가 있으면 true. 설정 한 줄뿐 · lively-local 표만 ·
//     주석 처리된 표 · 하위 표(`[mcp_servers.lively.env]`)만 · null · 빈 글 → false.
//  S. `ensureCodexHomeKitWired(dir, deps)` — 돌려주는 값은 «지금 그 폴더에 배선이 있나».
//     이미 배선 → 설치기 없이 true · 없으면 설치기를 **정확히 한 번**, codex 만 겨냥해(`--only`) 그 폴더를 CODEX_HOME 으로 ·
//     돌고 난 뒤 다시 읽어 판정(다른 폴더에 쓴 설치기는 거짓 완료가 아니다) · 실패는 삼키고 false · 키트 CLI 가 없으면 호출 없이 false ·
//     같은 폴더 동시 호출은 설치기 한 번 · claude 쪽 보장의 인자 · env 는 종전 그대로.
//  ⚠ 진짜 키트 CLI 는 부르지 않는다 — `run` 을 기록하는 가짜 deps 를 쓰고 임시 폴더 안에서만 논다. 가짜 설치기는 넘겨받은
//   env.CODEX_HOME 에 쓴다 — 넘긴 env 가 실제로 쓰이는지가 그 길로 드러난다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SEED_TIMEOUT_MS, codexHomeWired, ensureCodexHomeKitWired, ensureProfileKitWired } from "./profile-kit-seed.js";
import type { ProfileSeedDeps } from "./profile-kit-seed.js";

// ── 재료 ────────────────────────────────────────────────────────────────────
const SEED_LINE = 'cli_auth_credentials_store = "file"\n';   // 세션을 띄우는 쪽이 구성원 홈에 만들어 두는 설정
const MANAGED = [
  "# >>> lively-managed (설치기가 관리) >>>",
  "[mcp_servers.lively]",
  'command = "/Users/x/.lively/bin/lively"',
  'args = ["mcp"]',
  "",
  "[mcp_servers.lively-local]",
  'command = "/Users/x/.lively/bin/lively"',
  'args = ["mcp-local"]',
  "# <<< lively-managed <<<",
  "",
].join("\n");
const wiredToml = (): string => SEED_LINE + "\n" + MANAGED;

interface RunCall { cmd: string; args: string[]; env: NodeJS.ProcessEnv; timeoutMs: number }
interface FakeMode {
  /** 설치기가 무엇을 남기나 — 겨냥한 폴더에 배선 / 엉뚱한 폴더에 배선(CODEX_HOME 을 모르는 옛 설치기) / 아무것도 */
  writes?: "wired" | "elsewhere" | "none";
  throws?: boolean;
  throwsSync?: boolean;
  delayMs?: number;
}

const roots: string[] = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function fakeKit(mode: FakeMode, opts: { cliMissing?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lively-codex-home-seed-"));
  roots.push(root);
  const cli = path.join(root, "lib", "lively.mjs");
  if (!opts.cliMissing) {
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, "// 가짜 키트 CLI — 실행되지 않는다\n");
  }
  const codexHome = path.join(root, "profiles", "shared-ai", "k", "codex");
  fs.mkdirSync(codexHome, { recursive: true });
  const config = path.join(codexHome, "config.toml");
  fs.writeFileSync(config, SEED_LINE);
  const elsewhere = path.join(root, "host-home", ".codex");   // 옛 설치기가 늘 쓰던 자리 흉내
  const calls: RunCall[] = [];
  const deps: ProfileSeedDeps = {
    cli,
    retryAfterMs: 0,
    run: (cmd, args, env, timeoutMs) => {
      calls.push({ cmd, args, env, timeoutMs });
      if (mode.throwsSync) throw new Error("설치기 동기 예외");
      return (async () => {
        if (mode.delayMs) await new Promise((r) => setTimeout(r, mode.delayMs));
        if (mode.throws) throw new Error("설치기 실패");
        if (mode.writes === "none") return;
        const dir = mode.writes === "elsewhere" ? elsewhere : (env.CODEX_HOME ?? path.join(root, "nowhere"));
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "config.toml");
        const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        fs.writeFileSync(file, before + "\n" + MANAGED);
      })();
    },
  };
  return { root, cli, codexHome, config, elsewhere, calls, deps, mode };
}

// ═══ W. codexHomeWired — 순수 판정 ═══════════════════════════════════════════
test("W1 설정 한 줄뿐인 구성원 홈은 배선이 없다", () => {
  assert.equal(codexHomeWired(SEED_LINE), false);
});

test("W2 [mcp_servers.lively] 표가 있으면 배선이 있다 — 들여쓰기 · CRLF 여도", () => {
  assert.equal(codexHomeWired(wiredToml()), true, "설치기가 쓴 꼴");
  assert.equal(codexHomeWired("  [mcp_servers.lively]  \ncommand = \"x\"\n"), true, "앞뒤 공백");
  assert.equal(codexHomeWired(wiredToml().replace(/\n/g, "\r\n")), true, "CRLF");
});

test("W3 배선이 아닌 것들 — lively-local 표만 · 주석 처리 · 하위 표만 · 값 속 글자 · null · 빈 글", () => {
  assert.equal(codexHomeWired('[mcp_servers.lively-local]\ncommand = "x"\n'), false, "lively-local 표만");
  assert.equal(codexHomeWired('# [mcp_servers.lively]\n'), false, "주석 처리된 표");
  assert.equal(codexHomeWired('[mcp_servers.lively.env]\nA = "1"\n'), false, "하위 표만");
  assert.equal(codexHomeWired('note = "[mcp_servers.lively]"\n'), false, "값 속에 든 글자");
  assert.equal(codexHomeWired('[mcp_servers.livelyx]\n'), false, "이름이 더 긴 표");
  assert.equal(codexHomeWired(null), false, "null");
  assert.equal(codexHomeWired(undefined), false, "undefined");
  assert.equal(codexHomeWired(""), false, "빈 글");
});

// ═══ S. ensureCodexHomeKitWired — 보장 흐름 ══════════════════════════════════
test("S1 이미 배선돼 있으면 설치기를 부르지 않고 true", async () => {
  const k = fakeKit({ writes: "wired" });
  fs.writeFileSync(k.config, wiredToml());
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true);
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true);
  assert.equal(k.calls.length, 0, "배선이 있는데 설치기가 불렸다");
});

test("S2 배선이 없으면 설치기를 정확히 한 번 — codex 만(--only), 그 폴더를 CODEX_HOME 으로, 브라우저 없이", async () => {
  const k = fakeKit({ writes: "wired" });
  process.env.LIVELY_TEST_SENTINEL_6053 = "sentinel";
  let out: boolean;
  try { out = await ensureCodexHomeKitWired(k.codexHome, k.deps); }
  finally { delete process.env.LIVELY_TEST_SENTINEL_6053; }
  assert.equal(out, true);
  assert.equal(k.calls.length, 1, "설치기 호출 횟수");
  const c = k.calls[0]!;
  assert.equal(c.cmd, process.execPath);
  assert.deepEqual(c.args, [k.cli, "install", "--harness", "codex", "--only"]);
  assert.equal(c.env.CODEX_HOME, k.codexHome, "설치기가 겨냥할 폴더");
  assert.equal(c.env.LIVELY_NO_BROWSER, "1");
  assert.equal(c.env.LIVELY_TEST_SENTINEL_6053, "sentinel", "현재 프로세스 env 를 물려주지 않았다");
  assert.equal(c.env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR, "codex 보장이 claude 설정 자리를 바꿨다");
  assert.equal(c.timeoutMs, SEED_TIMEOUT_MS);
  const after = fs.readFileSync(k.config, "utf8");
  assert.ok(after.startsWith(SEED_LINE), "있던 설정 줄이 사라졌다");
  assert.equal(codexHomeWired(after), true, "설치기가 쓴 배선이 그 폴더에 있다");
  // 그 뒤엔 설치기 없이 true
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true);
  assert.equal(k.calls.length, 1);
});

test("S2b config.toml 이 아예 없어도 같다 — 설치기 한 번, true", async () => {
  const k = fakeKit({ writes: "wired" });
  fs.rmSync(k.config);
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true);
  assert.equal(k.calls.length, 1);
});

test("S3 설치기가 다른 폴더에 쓰면(CODEX_HOME 을 모르는 옛 설치기) false — 거짓 완료 없음 · 다음 호출이 다시 시도", async () => {
  for (const writes of ["elsewhere", "none"] as const) {
    const k = fakeKit({ writes });
    assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), false, `${writes}: 그 폴더에 배선이 없는데 true`);
    assert.equal(k.calls.length, 1, writes);
    assert.equal(fs.readFileSync(k.config, "utf8"), SEED_LINE, `${writes}: 구성원 홈 설정이 바뀌었다`);
    assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), false, writes);
    assert.equal(k.calls.length, 2, `${writes}: 다음 호출이 재시도하지 않았다`);
  }
});

test("S4 설치기가 던지면(프로미스 · 동기 예외) 삼키고 false — 절대 던지지 않고, 다음 호출이 다시 시도한다", async () => {
  const k = fakeKit({ throws: true, writes: "wired" });
  let out: boolean | undefined;
  await assert.doesNotReject(async () => { out = await ensureCodexHomeKitWired(k.codexHome, k.deps); });
  assert.equal(out, false);
  k.mode.throws = false;
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true, "재시도가 성공했는데 false");
  assert.equal(k.calls.length, 2);

  const s = fakeKit({ throwsSync: true });
  await assert.doesNotReject(async () => { out = await ensureCodexHomeKitWired(s.codexHome, s.deps); });
  assert.equal(out, false);
  assert.equal(s.calls.length, 1);
});

test("S5 키트 CLI 가 없으면 설치기 호출 없이 false — 이미 배선된 폴더는 그래도 true", async () => {
  const k = fakeKit({ writes: "wired" }, { cliMissing: true });
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), false);
  assert.equal(k.calls.length, 0, "cli 가 없는데 설치기를 불렀다");
  fs.writeFileSync(k.config, wiredToml());
  assert.equal(await ensureCodexHomeKitWired(k.codexHome, k.deps), true);
  assert.equal(k.calls.length, 0);
});

test("S6 같은 폴더로 동시에 세 번 — 설치기는 한 번, 전원 true", async () => {
  const k = fakeKit({ writes: "wired", delayMs: 30 });
  const outs = await Promise.all([
    ensureCodexHomeKitWired(k.codexHome, k.deps),
    ensureCodexHomeKitWired(k.codexHome, k.deps),
    ensureCodexHomeKitWired(k.codexHome, k.deps),
  ]);
  assert.deepEqual(outs, [true, true, true]);
  assert.equal(k.calls.length, 1, "동시 호출에 설치기가 여러 번 돌았다");
});

test("S7 claude 쪽 보장은 종전 그대로 — claude 를 겨냥하고 CODEX_HOME 을 건드리지 않는다", async () => {
  const k = fakeKit({ writes: "none" });
  const profileDir = path.join(k.root, "claude-profile");
  fs.mkdirSync(profileDir, { recursive: true });
  assert.equal(await ensureProfileKitWired(profileDir, k.deps), false);   // 가짜 설치기는 아무것도 안 쓴다
  assert.equal(k.calls.length, 1);
  const c = k.calls[0]!;
  assert.deepEqual(c.args, [k.cli, "install", "--harness", "claude"]);
  assert.equal(c.env.CLAUDE_CONFIG_DIR, profileDir);
  assert.equal(c.env.CODEX_HOME, process.env.CODEX_HOME, "claude 보장이 codex 설정 자리를 바꿨다");
  assert.equal(c.env.LIVELY_NO_BROWSER, "1");
});
