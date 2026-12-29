// 수집기의 연결 정보를 기억해 둘 때 누구의 것인지 가르는가(#6131).
//  한 프로세스가 여러 워크스페이스를 맡는 배포가 있고, 한 커넥터에 계정이 다른 수집기가 여럿일 수 있다. 기억할 때 누구의 것인지 함께 적는다.
//  데이터베이스 없이 돈다 — 설정은 환경값으로 떨어지고, 워크스페이스마다 다른 값을 읽는 것을 환경값을 바꿔 흉내 낸다.
import assert from "node:assert/strict";
import test from "node:test";
import { withTenant } from "../org/tenant-context.js";
import { resetConnectorConfigCache, resolveConnectorConfig } from "./config.js";
import { googleAccessToken, resetGoogleTokenCache } from "./google-auth.js";

const A = { id: "00000000-0000-4000-8000-00000000000a", slug: "a" }, B = { id: "00000000-0000-4000-8000-00000000000b", slug: "b" };
/** 이 워크스페이스의 설정이 이 값일 때 fn 을 부른다. */
async function as<T>(who: typeof A, account: string, fn: () => Promise<T>): Promise<T> {
  Object.assign(process.env, { SLACK_BOT_TOKEN: `xoxb-${account}`, GDRIVE_CLIENT_ID: "c", GDRIVE_CLIENT_SECRET: "s", GDRIVE_REFRESH_TOKEN: account });
  return withTenant(who, fn);
}
const slack = async (): Promise<string | undefined> => (await resolveConnectorConfig("slack")).bot_token;

test("기본 설정은 워크스페이스마다 따로 기억한다", async () => {
  resetConnectorConfigCache();
  assert.equal(await as(A, "a", slack), "xoxb-a");
  assert.equal(await as(B, "b", slack), "xoxb-b", "앞 워크스페이스의 토큰이 나갔다");
  assert.equal(await as(A, "a2", slack), "xoxb-a", "배선: 같은 워크스페이스는 기억한 값을 쓴다");
});

test("구글 접근 토큰은 계정마다 따로 기억한다", async () => {
  resetConnectorConfigCache(); resetGoogleTokenCache();
  const real = globalThis.fetch; let issued = 0;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { issued++; return new Response(JSON.stringify({ access_token: `at-${new URLSearchParams(String(init?.body)).get("refresh_token")}`, expires_in: 3599 })); }) as typeof fetch;
  try {
    const drive = (): Promise<string> => googleAccessToken("gdrive");
    assert.equal(await as(A, "a", drive), "at-a");
    assert.equal(await as(B, "b", drive), "at-b", "앞 계정의 토큰이 나갔다");
    assert.equal(await as(A, "a", drive), "at-a");
    assert.equal(issued, 2, "배선: 같은 계정은 새로 받지 않는다");
  } finally { globalThis.fetch = real; }
});
