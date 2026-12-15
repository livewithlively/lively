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
}, deps: DirectCollectLoginDeps) => Promise<void>): Promise<void> {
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
        const child = spawn(process.execPath, ["-e", source], { env: { HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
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
        child.stdin.end(JSON.stringify(input));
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
