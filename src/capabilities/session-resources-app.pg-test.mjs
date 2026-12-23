// #6705. 앱의 실행이 자기 CPU와 메모리를 다루는 길 전체를 지난다: 토큰을 발급하고, 검증기를 거쳐, 등록된 MCP 도구를 부른다.
// 자리를 찾는 함수만 보던 시험은 그 앞의 앱 권한에서 막히는 것을 놓쳤다. 운영에서 앱의 AI 작업이 «앱 권한 밖»으로 거절됐다.
import assert from "node:assert/strict";
import { itemsPool } from "../../dist/db/client.js";
import { BearerVerifier } from "../../dist/auth/bearer.js";
import { _clearAppToolCache, mintAppToken } from "../../dist/apps/principal.js";
import { revokeGrant, upsertApp, upsertGrant } from "../../dist/org/store/apps.js";
import { registerMcpCapabilities } from "../../dist/capabilities/index.js";
import { bindTransferBackend } from "../../dist/agent-runtime/transfer-control.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const sql = (s, p = []) => itemsPool.query(s, p), me = "own-run-me", app = "own-run-app", box = "box-own-run-00112233", at = { actor: me, source: "pgtest" };
const clean = async () => {
  for (const s of ["DELETE FROM org_agent_job WHERE requester=$1", "DELETE FROM auth_token WHERE member_id=$1", "DELETE FROM org_session_state WHERE owner=$1", "DELETE FROM org_member WHERE id=$1"]) await sql(s, [me]);
  await sql("DELETE FROM org_app_grant WHERE app_id=$1", [app]); await sql("DELETE FROM org_app WHERE id=$1", [app]);
};

const tools = new Map();
registerMcpCapabilities({ registerTool: (name, _def, run) => tools.set(name, run) }, undefined, undefined, null, false, false, app);
/** 그 토큰으로 도구를 부른다. 실행기에 닿았으면 그 답을, 막혔으면 까닭을 준다. */
const call = async (name, args, token, headers = {}) => {
  const user = (await new BearerVerifier().verifyAccessToken(token)).extra;
  try { return JSON.parse((await tools.get(name)(args, { authInfo: { extra: user }, requestInfo: { headers } })).content[0].text); }
  catch (e) { return String(e.message); }
};
const ask = (token, headers) => call("session_resources", { action: "inspect" }, token, headers);
// 이 시험 기기에는 그 작업의 컨테이너가 없다. 실행기가 없다고 답하면 문을 모두 지난 것이다.
const reached = (r, why) => assert.equal(r?.status, "unavailable", `${why}: ${JSON.stringify(r)}`);
let n = 0;
/** 작업에 토큰을 발급하고 장부에 적는다(agent-jobs/live.ts mintToken과 같은 옵션). */
const job = async (opts = {}, status = "running") => {
  const t = await mintAppToken(me, app, me, { ttlSec: 600, ...opts });
  await sql(`INSERT INTO org_agent_job(status, requester, account_kind, cwd, prompt, timeout_sec, app_id, session_id, mcp_token_hash) VALUES ($1,$2,'api_key','/work/apps/x','p',600,$3,$4,$5)`,
    [status, me, app, `job-${++n}-0011223${n}`, t.tokenHash]);
  return t.token;
};

try {
  await clean();
  await sql("INSERT INTO org_member(id, kind, display_name, email, state, scopes) VALUES ($1,'human','시험','own-run@example.invalid','active','[\"items\",\"memory\"]'::jsonb)", [me]);
  // 앱은 지식 검색만 동의받았고, 맥락 권한(memory)도 청하지 않았다.
  const manifest = { id: app, title: "시험", version: "1.0.0", permissions: { tools: ["knowledge_search"] } };
  await upsertApp({ id: app, title: "시험", version: "1.0.0", source: { kind: "inline" }, content_hash: null, status: "active", enabled: true, manifest }, at);
  await upsertGrant(app, me, ["items"], ["knowledge_search"], at);
  _clearAppToolCache();

  reached(await ask(await job()), "본인 구독으로 도는 앱의 작업");
  reached(await ask(await job({ appServerPrincipal: true })), "API 키나 공용 계정으로 도는 앱의 작업");
  reached(await ask(await job({ toolCeiling: ["session_resources"] })), "작업에 준 목록에 있다");
  assert.match(await ask(await job({ toolCeiling: ["knowledge_search"] })), /ai\.tools/, "작업에 준 목록에 없으면 앱이 정한 대로 막는다");
  assert.match(await ask(await job({}, "done")), /자신이 실행 중인/, "끝난 작업의 토큰으로는 다른 실행을 고르지 못한다");

  // 앱으로 연 세션. 앱 토큰은 세션에 묶이지 않아 머리글이 가리킨 세션을 장부로 확인한다.
  const token = (await mintAppToken(me, app, me)).token, here = { "x-lively-session": box };
  await sql("INSERT INTO org_session_state(id, owner, kind, app_id) VALUES ($1,$2,'app',$3)", [box, me, app]);
  reached(await ask(token, here), "앱으로 연 세션");
  assert.match(await ask((await mintAppToken(me, app, me, { appServerPrincipal: true })).token, here), /자신이 실행 중인/, "앱 서버에는 자기 실행이 없다");
  await sql("UPDATE org_session_state SET app_id=NULL, kind='human' WHERE id=$1", [box]);
  assert.match(await ask(token, here), /자신이 실행 중인/, "같은 사람의 다른 세션은 다루지 못한다");

  // 자리를 옮기는 도구를 동의받은 앱이라도 앱의 실행은 옮기지 않는다. 옮기려 들면 아래 모의 실행기가 던진다.
  bindTransferBackend(() => ({ resolve: async () => { throw Error("옮기려 했다"); } }));
  await sql("UPDATE org_session_state SET app_id=$2, kind='app' WHERE id=$1", [box, app]);
  await upsertGrant(app, me, ["items", "memory"], ["session_move"], at); _clearAppToolCache();
  for (const t of [(await mintAppToken(me, app, me)).token, await job(), await job({ appServerPrincipal: true })]) {
    assert.deepEqual(await call("session_move", { reason: "시험", remaining: "없음", destination: "central" }, t, here), { status: "unsupported" });
  }

  const last = await job();
  await revokeGrant(app, me); _clearAppToolCache();
  assert.match(await ask(last), /앱 권한 밖/, "동의를 거둔 앱의 실행은 다루지 못한다");
  console.log("ok session-resources-app");
} finally { await clean(); await itemsPool.end(); }
