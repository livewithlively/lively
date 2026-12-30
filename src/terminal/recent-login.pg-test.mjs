// 화면이 읽는 로그인 상태를 5초 동안 함께 쓴다(#6820) — 화면이 부르는 경로를 그대로 부르고, 구성원의 자리에 몇 번 물었는지 센다. **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/terminal/recent-login.pg-test.mjs
//
// 사양:
//  W1 «가져오기» 가 한 번 다시 읽을 때 부르는 일곱 요청은 로그인을 한 번만 확인한다(기기 탭이 둘일 때의 요청 — apps/builtin/connect/ui/device-ai.ts)
//  W2 5초가 지나면 다시 확인한다
//  W3 화면을 열 때 함께 읽는 것(세션 만들기 · 자료 정리 · 자세한 AI 계정 · 처음 설정 · 리브)도 같은 답을 쓴다. 자료 정리를 맡은 사람의 로그인도 그렇다
//  W4 «로그인했어요» 는 5초 안이어도 새로 확인하고, 바로 다시 읽은 목록에 그 답이 보인다
//  W5 로그아웃은 5초 안이어도 새로 확인하고, 바로 다시 읽은 목록에 로그아웃으로 보인다
//  W6 서버가 로그인을 넣어 주면 바로 다시 읽은 목록에 보인다
//  W7 자료 정리를 맡을 자격은 5초 안이어도 새로 확인한다
//  W8 함께 온 물음은 하나로 묶는다
//  W9 확인하지 못한 답은 남기지 않는다 — 다음 화면이 다시 묻는다
//  W10 사람마다, 워크스페이스마다 따로다
//  W11 로그아웃이 끝나면 그 전에 확인한 답을 버린다
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { fakeRelay } from "./test-relay.mjs";

if (!process.env.ITEMS_DATABASE_URL) throw new Error("테스트 DB가 필요합니다");
const relay = fakeRelay();
const { itemsPool } = await import("../../dist/db/client.js");
const { registerTerminal } = await import("../../dist/terminal/routes.js");
const { aiAccountLogout, memberOsUser, recentMemberOsStatus } = await import("../../dist/terminal/profiles.js");
const { installLoginCredential } = await import("../../dist/terminal/login-job.js");
const { withTenant } = await import("../../dist/org/tenant-context.js");
const { updateRuntimeConfig } = await import("../../dist/org/store/runtime-config.js");
const { sessionLoginsOf } = await import("../../dist/org/credentials/headless-connect.js");
const { welcomeSnapshot } = await import("../../dist/capabilities/delivery/welcome.js");
const { livCapabilities } = await import("../../dist/capabilities/delivery/liv.js");

const ME = "pg-recent-login", seat = memberOsUser(ME), CLAUDE = ".claude/.credentials.json";
const user = { userId: ME, email: "", scopes: ["admin"], projects: [] };
//  «로그인했어요» 는 먼저 그 AI 가 깔려 있는지 본다.
const bin = fs.mkdtempSync(path.join(os.tmpdir(), "recent-login-"));
fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
//  시계를 멈춰 두고 필요할 때만 5초 돌린다 — 느린 컴퓨터에서도 같은 결과가 나온다. 정수로 시작한다(소수면 5초를 더하고 뺀 값이 5초에 조금 못 미칠 때가 있다).
let clock = Math.ceil(performance.now());
performance.now = () => clock;
const later = () => { clock += 5_000; };

const app = express();
app.use(express.json());
const server = createServer(app);
registerTerminal(app, server, {
  verifyAccessToken: async () => ({ token: ME, clientId: ME, expiresAt: Math.floor(Date.now() / 1000) + 600, scopes: user.scopes, extra: { userId: ME, scopes: user.scopes, projects: [] } }),
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const call = async (route, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/${route}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${ME}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json();
  assert.equal(res.status, 200, `${route} ${JSON.stringify(out)}`);
  return out;
};
const accounts = () => call("me/ai-accounts"), headless = () => call("me/headless");
const loginOf = (out, key) => out.accounts.find((a) => a.key === key).loggedIn;
/** 그 사이 구성원의 자리에 로그인을 몇 번 물었나 — 한 번 확인할 때 부르는 명령의 수로 나눈다. */
let per = 1;
const checks = async (fn) => { relay.asked(seat); await fn(); return relay.asked(seat).length / per; };

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.error(`FAIL ${name} — ${e?.stack ?? e}`); } };
try {
  await itemsPool.query("INSERT INTO org_member(id, display_name, scopes, updated_by) VALUES($1,$1,$2,'pg-test')", [ME, JSON.stringify(user.scopes)]);
  relay.on();
  per = await checks(accounts);
  assert.ok(per > 0, "가짜 중계가 불리지 않았다 — 이 시험이 아무것도 세지 못한다");

  const reload = async () => {
    await accounts();
    await accounts();
    await Promise.all([headless(), accounts(), accounts()]);
    await Promise.all([headless(), accounts()]);
  };
  later();
  await t("W1 ★ «가져오기» 가 한 번 다시 읽을 때의 일곱 요청은 로그인을 한 번만 확인한다", async () => assert.equal(await checks(reload), 1));
  await t("W2 5초가 지나면 다시 확인한다", async () => { later(); assert.equal(await checks(reload), 1); });

  await t("W3 화면을 열 때 함께 읽는 것도 같은 답을 쓴다", async () => {
    await call("terminal/config");   // 모델 목록도 그 자리에서 읽는다 — 한 번 읽어 두면 5분 동안 묻지 않으므로 로그인만 세게 된다
    relay.put(seat, CLAUDE, "{}"); later();
    await accounts();
    //  답도 함께 본다 — 이 화면들은 읽기에 실패하면 «모름» 으로 넘어가므로, 횟수만 보면 아예 묻지 못한 것도 0번이다.
    for (const [name, fn] of Object.entries({
      "세션 만들기": async () => (await call("terminal/config")).os.loggedInHarnesses.includes("claude"),
      "자료 정리": async () => (await headless()).harnesses.find((h) => h.key === "claude").need_reason === "session_login",
      "자세한 AI 계정": async () => (await call("me/headless?detail=1")).mine.ai.claude.via_login,
      "처음 설정": async () => (await welcomeSnapshot(ME)).ai_ready,
      "리브": async () => (await livCapabilities.find((c) => c.name === "me_liv_home").handler({}, user)).context.claudeLoggedIn,
    })) assert.equal(await checks(async () => assert.equal(await fn(), true, name)), 0, name);
    //  자료 정리를 맡은 사람이 따로 있으면 그 사람의 로그인도 함께 본다.
    const runner = "pg-recent-runner";
    await updateRuntimeConfig({ context_job_policy: { runner_member: runner } }, "pg-test", "pg-test");
    try {
      relay.asked(memberOsUser(runner));
      for (let i = 0; i < 3; i++) await headless();
      assert.equal(relay.asked(memberOsUser(runner)).length / per, 1, "맡은 사람");
    } finally { await updateRuntimeConfig({ context_job_policy: { runner_member: null } }, "pg-test", "pg-test"); }
  });

  await t("W4 «로그인했어요» 는 새로 확인하고, 바로 다시 읽은 목록에 그 답이 보인다", async () => {
    relay.put(seat, CLAUDE, null); later();
    assert.equal(loginOf(await accounts(), "claude"), false);
    relay.put(seat, CLAUDE, "{}");   // 사람이 다른 창에서 로그인을 마쳤다
    assert.equal((await call("me/ai-accounts/check", { harness: "claude" })).loggedIn, true);
    assert.equal(await checks(async () => assert.equal(loginOf(await accounts(), "claude"), true)), 0);
  });

  await t("W5 로그아웃은 새로 확인하고, 바로 다시 읽은 목록에 로그아웃으로 보인다", async () => {
    relay.put(seat, CLAUDE, null); later();
    assert.equal(loginOf(await accounts(), "claude"), false);
    relay.put(seat, CLAUDE, "{}");   // 기억한 답은 아직 «로그인 전» 이다 — 그것을 믿으면 «이미 로그인 전» 이라며 거절한다
    assert.equal(loginOf(await call("me/ai-accounts/logout", { harness: "claude" }), "claude"), false);
    assert.equal(loginOf(await accounts(), "claude"), false);
  });

  await t("W6 서버가 로그인을 넣어 주면 바로 다시 읽은 목록에 보인다", async () => {
    later();
    assert.equal(loginOf(await accounts(), "codex"), false);
    await installLoginCredential({ memberId: ME, harness: "codex", files: [{ path: ".codex/auth.json", content: "{}" }], account: null });
    assert.equal(loginOf(await accounts(), "codex"), true);
  });

  await t("W7 자료 정리를 맡을 자격은 새로 확인한다", async () => {
    later();
    assert.equal(loginOf(await accounts(), "claude"), false);
    relay.put(seat, CLAUDE, "{}");
    assert.equal((await sessionLoginsOf(ME, true)).claude, true);
  });

  await t("W8 함께 온 물음은 하나로 묶는다", async () => {
    later();
    assert.equal(await checks(() => Promise.all([accounts(), headless(), accounts(), welcomeSnapshot(ME)])), 1);
  });

  await t("W9 확인하지 못한 답은 남기지 않는다", async () => {
    later(); relay.broken(true);
    try { assert.equal(loginOf(await accounts(), "claude"), null); } finally { relay.broken(false); }
    assert.equal(loginOf(await accounts(), "claude"), true);
  });

  await t("W10 사람마다, 워크스페이스마다 따로다", async () => {
    const other = "pg-recent-other", is = async (id, slug) => (await withTenant({ id: `pg-${slug}`, slug }, () => recentMemberOsStatus(id))).loggedIn;
    assert.deepEqual([await is(ME, "one"), await is(other, "one")], [true, false]);
    relay.put(memberOsUser(other), CLAUDE, "{}");
    assert.deepEqual([await is(other, "one"), await is(other, "two")], [false, true], "앞 워크스페이스에는 5초 전의 답이 남아 있고, 뒤 워크스페이스는 새로 묻는다");
  });

  await t("W11 로그아웃이 끝나면 그 전에 확인한 답을 버린다", async () => {
    assert.equal((await recentMemberOsStatus(ME)).loggedInHarnesses.includes("claude"), true);
    await aiAccountLogout(user, "claude");
    assert.equal((await recentMemberOsStatus(ME)).loggedInHarnesses.includes("claude"), false);
  });
} finally {
  await itemsPool.query("DELETE FROM org_member WHERE id=$1", [ME]).catch(() => {});
  relay.end();
  fs.rmSync(bin, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
