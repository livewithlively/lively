import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { LivelyUser } from "../context.js";
import { borrowDirectCollectLogin, type DirectCollectLoginDeps } from "./direct-collect-login.js";

const now = 2_000_000_000_000;
const required = 60_000;
const privateField = "only-in-the-synthetic-owner-home";
const userOf = (userId: string): LivelyUser => ({ userId, email: "", scopes: [], projects: [] });
const jwt = (exp: number) => `fake.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.fake`;

async function setup(id: string, fn: (seat: {
  home: string; osUser: string; managed: boolean;
}, deps: DirectCollectLoginDeps) => Promise<void>, rpcTimeoutMs?: number): Promise<void> {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "direct-login-test-"));
  const home = path.join(root, `box_${id}`);
  await fs.mkdir(home, { mode: 0o700 });
  const deps: DirectCollectLoginDeps = {
    now: () => now,
    mayBorrow: async (member) => member === id,
    refresh: async () => { assert.fail("예상하지 않은 갱신"); },
    read: async <T>(osUser: string, source: string, input: unknown) => {
      assert.equal(osUser, `box_${id}`);
      return new Promise<T>((resolve, reject) => {
        const child = spawn(process.execPath, ["-e", source], {
          env: { HOME: home, PATH: path.join(home, "fixture-bin"),
            CODEX_HOME: "/synthetic-wrong-home", OPENAI_API_KEY: privateField, CODEX_ACCESS_TOKEN: privateField },
          stdio: ["pipe", "pipe", "ignore"],
        });
        const chunks: Buffer[] = [];
        child.stdout.on("data", (c: Buffer) => chunks.push(c));
        child.stdin.on("error", () => reject(new Error("가짜 읽기 입력 실패")));
        child.on("error", () => reject(new Error("가짜 읽기 기동 실패")));
        child.on("close", (code) => {
          if (code !== 0) return reject(new Error("가짜 읽기 실패"));
          try {
            const wire = Buffer.concat(chunks).toString("utf8");
            // 확인이 실패해도 자격 필드의 값이나 본문을 출력하지 않는다.
            if (wire.includes(privateField)) return reject(new Error("전달 금지 필드가 읽기 경계를 넘었습니다"));
            resolve(JSON.parse(wire) as T);
          } catch { reject(new Error("가짜 읽기 응답 형식 오류")); }
        });
        const request = input as { rpcTimeoutMs?: number };
        child.stdin.end(JSON.stringify(rpcTimeoutMs && request.rpcTimeoutMs ? { ...request, rpcTimeoutMs } : input));
      });
    },
  };
  try { await fn({ home, osUser: `box_${id}`, managed: true }, deps); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}

async function claudeFile(home: string, expiresAt: number): Promise<void> {
  await fs.mkdir(path.join(home, ".claude"), { recursive: true });
  await fs.writeFile(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: "synthetic-claude-access", expiresAt, scopes: ["user:profile"],
      subscriptionType: "pro", refreshToken: privateField },
  }), { mode: 0o600 });
}

async function codexFile(home: string, expiresAt: number, authMode = "chatgpt"): Promise<void> {
  await fs.mkdir(path.join(home, ".codex"), { recursive: true });
  await fs.writeFile(path.join(home, ".codex", "auth.json"), JSON.stringify({
    auth_mode: authMode, OPENAI_API_KEY: privateField,
    tokens: { id_token: "synthetic-id", access_token: jwt(expiresAt / 1000), account_id: "fixture-account", refresh_token: privateField },
  }), { mode: 0o600 });
}

const codexTrace = (home: string) => path.join(home, "codex-calls");
const codexMode = (home: string) => path.join(home, "codex-case");
async function fakeCodex(home: string, mode: "ok" | "error" | "timeout" | "stale" | "changed" = "ok"): Promise<void> {
  const bin = path.join(home, "fixture-bin");
  await fs.mkdir(bin, { recursive: true });
  if (process.platform === "darwin") {
    // 테스트 맥에서도 실제 커널 잠금을 건다. 부모와 공유한 파일 디스크립터에만 잠금을 건다.
    await fs.writeFile(path.join(bin, "flock"), `#!/usr/bin/perl
use Fcntl qw(LOCK_EX LOCK_NB);
use Time::HiRes qw(time usleep);
my ($exclusive, $wait, $seconds, $fd) = @ARGV;
open(my $lock, "+<&=$fd") or exit 2;
my $deadline = time() + $seconds;
until (flock($lock, LOCK_EX | LOCK_NB)) {
  exit 1 if time() >= $deadline;
  usleep(10000);
}
`, { mode: 0o700 });
  } else {
    await fs.symlink("/usr/bin/flock", path.join(bin, "flock")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  await fs.writeFile(codexMode(home), mode);
  await fs.writeFile(path.join(bin, "codex"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");
const home = process.env.HOME;
const auth = path.join(home, ".codex", "auth.json");
if (home !== ${JSON.stringify(home)} || process.cwd() !== home || process.env.CODEX_HOME !== path.dirname(auth)
    || process.env.OPENAI_API_KEY || process.env.CODEX_ACCESS_TOKEN || !process.argv.includes("app-server")) process.exit(2);
const lines = createInterface({ input: process.stdin });
const reply = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let initialized = false;
lines.on("line", (text) => {
  const m = JSON.parse(text);
  fs.appendFileSync(${JSON.stringify(codexTrace(home))}, m.method + "\\n");
  if (m.method === "initialize") { reply({ id: m.id, result: { name: "fixture" } }); return; }
  if (m.method === "initialized") { initialized = true; return; }
  if (!initialized || m.method !== "account/read" || m.params.refreshToken !== true) process.exit(3);
  const mode = fs.readFileSync(${JSON.stringify(codexMode(home))}, "utf8");
  if (mode === "timeout") return;
  if (mode === "error") {
    process.stderr.write(${JSON.stringify(privateField)});
    reply({ id: m.id, error: { message: ${JSON.stringify(privateField)} } });
    return;
  }
  setTimeout(() => {
    if (mode === "ok" || mode === "changed") {
      const raw = JSON.parse(fs.readFileSync(auth, "utf8"));
      raw.tokens.access_token = ${JSON.stringify(jwt((now + 3 * required) / 1000))};
      if (mode === "changed") raw.tokens.account_id = "another-fixture-account";
      fs.writeFileSync(auth, JSON.stringify(raw), { mode: 0o600 });
    }
    reply({ id: m.id, result: { account: { type: "chatgpt", email: ${JSON.stringify(privateField)} } } });
  }, 100);
});
`, { mode: 0o700 });
}

async function relogin(p: Promise<Buffer>): Promise<void> {
  try { (await p).fill(0); } catch (error) {
    assert.ok((error as { status?: unknown }).status === 409 && String(error).includes("다시 로그인") && !String(error).includes(privateField));
    return;
  }
  assert.fail("다시 로그인하라는 안내가 필요합니다");
}

async function rejected(p: Promise<Buffer>, status: number): Promise<void> {
  try { (await p).fill(0); } catch (error) {
    assert.ok((error as { status?: unknown }).status === status && !String(error).includes(privateField));
    return;
  }
  assert.fail("자격 대여를 거절해야 합니다");
}

test("클로드는 구성원 홈의 접근 자격만 읽고, 실행에 충분하면 갱신을 건너뛴다", async () => {
  const id = "seat-fresh";
  await setup(id, async (seat, d) => {
    await claudeFile(seat.home, now + 2 * required);
    let refreshes = 0;
    d.refresh = async () => { refreshes++; };
    const b = await borrowDirectCollectLogin(userOf(id), seat, "claude", required, d);
    try {
      const tok = JSON.parse(b.toString("utf8")).claudeAiOauth;
      assert.ok(tok.accessToken === "synthetic-claude-access" && tok.scopes[0] === "user:profile");
      assert.ok(!Object.hasOwn(tok, "refreshToken") && !b.includes(privateField));
      assert.equal(refreshes, 0);
    } finally { b.fill(0); }
  });
});

test("클로드 갱신을 같은 구성원 홈에서 한 번만 실행하고 다시 검사한다", async () => {
  const id = "seat-refresh";
  await setup(id, async (seat, d) => {
    await claudeFile(seat.home, now + required / 2);
    let refreshes = 0;
    d.refresh = async (user, osUser, home) => {
      assert.ok(user.userId === id && osUser === seat.osUser && home === seat.home);
      refreshes++;
      await claudeFile(home, now + 3 * required);
    };
    const borrowed = await Promise.all([1, 2].map(() => borrowDirectCollectLogin(userOf(id), seat, "claude", required, d)));
    try {
      assert.equal(refreshes, 1);
      assert.ok(borrowed.every((b) => JSON.parse(b.toString("utf8")).claudeAiOauth.expiresAt === now + 3 * required));
    } finally { borrowed.forEach((b) => b.fill(0)); }
  });
});

test("코덱스 파일에 접근·신원 토큰만 남기고, 키 방식과 만료된 토큰을 거절한다", async () => {
  const id = "seat-codex";
  await setup(id, async (seat, d) => {
    let refreshes = 0;
    d.refresh = async () => { refreshes++; };
    await codexFile(seat.home, now + 2 * required);
    const b = await borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d);
    try {
      const auth = JSON.parse(b.toString("utf8"));
      assert.ok(auth.auth_mode === "chatgpt" && auth.OPENAI_API_KEY === null && !b.includes(privateField));
      assert.ok(auth.tokens.id_token === "synthetic-id" && auth.tokens.refresh_token === "");
      assert.equal(auth.last_refresh, new Date(now).toISOString());
    } finally { b.fill(0); }
    await codexFile(seat.home, now - required);
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    await codexFile(seat.home, now + 2 * required, "apikey");
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    assert.equal(refreshes, 0);
  });
});

test("전용 홈의 소유권·자격 파일 경계를 확인하고 링크와 과대 파일을 거절한다", async () => {
  const id = "seat-link";
  await setup(id, async (seat, d) => {
    await rejected(borrowDirectCollectLogin(userOf("other"), seat, "chatgpt", required, d), 403);
    const target = path.join(seat.home, "linked-target");
    await fs.mkdir(target);
    await codexFile(target, now + 2 * required);
    const config = path.join(seat.home, ".codex");
    await fs.symlink(path.join(target, ".codex"), config);
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    await fs.unlink(config);
    await fs.mkdir(config);
    const auth = path.join(config, "auth.json");
    await fs.symlink(path.join(target, ".codex", "auth.json"), auth);
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    await fs.unlink(auth);
    await fs.link(path.join(target, ".codex", "auth.json"), auth);
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    await fs.unlink(auth);
    await fs.writeFile(auth, Buffer.alloc(64 * 1024 + 1, 32));
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
  });
});

test("로컬 원본 홈에서만 코덱스 공식 요청으로 갱신하고 겹친 요청은 한 번만 갱신한다", async () => {
  const id = "seat-codex-local";
  await setup(id, async (seat, d) => {
    await codexFile(seat.home, now + required / 2);
    await fakeCodex(seat.home);
    const local = { ...seat, managed: false };
    const borrowed = await Promise.all([1, 2].map(() => borrowDirectCollectLogin(userOf(id), local, "chatgpt", required, d)));
    try {
      for (const b of borrowed) {
        const auth = JSON.parse(b.toString("utf8"));
        assert.ok(auth.tokens.access_token === jwt((now + 3 * required) / 1000) && auth.tokens.refresh_token === "" && !b.includes(privateField));
      }
      assert.equal(await fs.readFile(codexTrace(seat.home), "utf8"), "initialize\ninitialized\naccount/read\n");
    } finally { borrowed.forEach((b) => b.fill(0)); }
  });
});

test("관리형·이미 수집 가능한 자격·외부 관리 토큰에서는 코덱스 갱신을 시작하지 않는다", async () => {
  const id = "seat-codex-no-rpc";
  await setup(id, async (seat, d) => {
    await fakeCodex(seat.home);
    await codexFile(seat.home, now - required);
    await rejected(borrowDirectCollectLogin(userOf(id), seat, "chatgpt", required, d), 409);
    const local = { ...seat, managed: false };
    await codexFile(seat.home, now + 2 * required);
    (await borrowDirectCollectLogin(userOf(id), local, "chatgpt", required, d)).fill(0);
    await codexFile(seat.home, now - required, "chatgptAuthTokens");
    await relogin(borrowDirectCollectLogin(userOf(id), local, "chatgpt", required, d));
    await assert.rejects(fs.stat(codexTrace(seat.home)), { code: "ENOENT" });
  });
});

test("실패·만료 불변·계정 변경·시간 초과 뒤에는 다시 로그인을 안내한다", async () => {
  const id = "seat-codex-retry";
  await setup(id, async (seat, d) => {
    await codexFile(seat.home, now - required);
    const local = { ...seat, managed: false };
    for (const mode of ["error", "stale", "changed", "timeout"] as const) {
      await codexFile(seat.home, now - required);
      await fakeCodex(seat.home, mode);
      await relogin(borrowDirectCollectLogin(userOf(id), local, "chatgpt", required, d));
    }
    await fakeCodex(seat.home);
    (await borrowDirectCollectLogin(userOf(id), local, "chatgpt", required, d)).fill(0);
    assert.equal((await fs.readFile(codexTrace(seat.home), "utf8")).split("\n").filter((s) => s === "account/read").length, 5);
  }, 1000);
});

test("멤버 실행이 다른 홈으로 연결되면 자격 갱신을 시작하지 않는다", async () => {
  const id = "seat-codex-home";
  await setup(id, async (seat, d) => {
    await codexFile(seat.home, now - required);
    await fakeCodex(seat.home);
    const read = d.read;
    d.read = (osUser, source, input, opts) => read(osUser, 'process.env.HOME = "/synthetic-other-home";\n' + source, input, opts);
    await relogin(borrowDirectCollectLogin(userOf(id), { ...seat, managed: false }, "chatgpt", required, d));
    await assert.rejects(fs.stat(codexTrace(seat.home)), { code: "ENOENT" });
  });
});

// ── (#6533) 매니지드의 로그인 읽기는 구성원 중계로 ──────────────────────────────────────
//  LM1 매니지드 자리 — readSeat 로 읽는다(게이트웨이 호스트의 구성원 OS 계정 실행 read 는 부르지 않는다) · 접근 토큰만 넘긴다
//  LM2 셀프호스트 자리 — readSeat 가 있어도 read 로 읽는다
test("LM1 매니지드 자리는 구성원 중계(readSeat)로 읽고 접근 토큰만 넘긴다", () => setup("alice", async (seat, deps) => {
  await claudeFile(seat.home, now + 3_600_000);
  let viaSeat = 0;
  const d: DirectCollectLoginDeps = {
    ...deps,
    readSeat: async (osUser, js, input, opts) => { viaSeat++; return deps.read(osUser, js, input, opts); },
    read: async () => { assert.fail("매니지드에서 게이트웨이 호스트의 구성원 실행으로 읽었다"); },
  };
  const login = await borrowDirectCollectLogin(userOf("alice"), { ...seat, managed: true }, "claude", required, d);
  assert.ok(viaSeat >= 1, "구성원 중계로 읽어야 한다");
  const text = login.toString("utf8");
  assert.ok(text.includes("synthetic-claude-access"), "접근 토큰은 넘긴다");
  assert.ok(!text.includes(privateField), "갱신 토큰은 넘기지 않는다");
}));

test("LM2 셀프호스트 자리는 readSeat 가 있어도 read 로 읽는다", () => setup("alice", async (seat, deps) => {
  await claudeFile(seat.home, now + 3_600_000);
  const d: DirectCollectLoginDeps = { ...deps, readSeat: async () => { assert.fail("셀프호스트에서 구성원 중계로 읽었다"); } };
  const login = await borrowDirectCollectLogin(userOf("alice"), { ...seat, managed: false }, "claude", required, d);
  assert.ok(login.toString("utf8").includes("synthetic-claude-access"));
}));
