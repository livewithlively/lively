// 브라우저의 외부 앱 연결은 현재 세션과 연결을 시작한 사람이 같을 때만 마친다.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { signState } from "../org/credentials/oauth-broker.js";
import { AI_SURFACE_HEADER } from "./ai-surface.js";
import { sessionCookie } from "./sessions.js";
import { withBrowserConsent } from "./browser-consent.js";

const savedKey = process.env.CONNECTOR_SECRET_KEY;
process.env.CONNECTOR_SECRET_KEY = randomBytes(32).toString("hex");
after(() => {
  if (savedKey === undefined) delete process.env.CONNECTOR_SECRET_KEY;
  else process.env.CONNECTOR_SECRET_KEY = savedKey;
});

const initiator = randomUUID();
const workspace = { id: randomUUID(), slug: "test-one" };
const state = (ttl = 60) => withTenant(workspace, () => signState({ m: initiator, s: "test", k: "", n: randomUUID() }, ttl));
const session = randomUUID();
const cookie = sessionCookie(session, new Date(Date.now()+60000)).split(";")[0]!;
const user = (userId: string) => ({ userId, email: "", scopes: ["memory"], projects: ["*"], tokenSource: "session" as const });
const match = async (id: string) => id === session ? user(initiator) : null;

test("현재 활성 세션과 워크스페이스가 일치하면 한 번 마친다", async () => {
  let calls = 0;
  const result = await withTenant(workspace, () => withBrowserConsent(state(), { cookie },
    async () => { calls++; return currentTenant()?.id; },
    async id => { assert.equal(currentTenant()?.id, workspace.id); return match(id); }));
  assert.equal(result, workspace.id);
  assert.equal(calls, 1);
});

test("세션이 없거나 만료 또는 불일치하면 완료와 취소 모두 실행하지 않는다", async () => {
  let calls = 0;
  const complete = async () => { calls++; };
  await assert.rejects(withBrowserConsent(state(), {}, complete, match), { status: 401 });
  await assert.rejects(withBrowserConsent(state(), { cookie }, complete, async () => null), { status: 401 });
  await assert.rejects(withBrowserConsent(state(), { cookie }, complete, async () => user(randomUUID())), { status: 403 });
  await assert.rejects(withBrowserConsent(state(), { cookie, [AI_SURFACE_HEADER]: "1" }, complete, match), { status: 403 });
  assert.equal(calls, 0);
});

test("다른 워크스페이스와 잘못되거나 만료된 연결에서는 세션 조회도 하지 않는다", async () => {
  let calls = 0;
  const called = async () => { calls++; return null; };
  await assert.rejects(withTenant({ id: randomUUID(), slug: "test-two" }, () => withBrowserConsent(state(), { cookie }, called, called)));
  await assert.rejects(withBrowserConsent("", { cookie }, called, called));
  await assert.rejects(withBrowserConsent(state(-10), { cookie }, called, called));
  assert.equal(calls, 0);
});
