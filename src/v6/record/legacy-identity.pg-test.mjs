// 구성원 신원으로 옮기기 전의 참조를 세는 조회 — 관리자에게만 주고, 웍스마다 따로 세며, 값은 바꾸지 않는다(#6933).
import { createHash } from "node:crypto";
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("legacy_identity", async ({ W1, W2, sql, inW, own, chk, define, record }) => {
  const { legacyIdentity, legacyIdentityLine } = await import(D + "/v6/record/legacy-identity.js");
  const { agentRunMember } = await import(D + "/v6/record/agent-member.js");
  const { initV6Record } = await import(D + "/v6/schema/record.js");
  const list = (ws, member, admin) => inW(ws, () => record.call("agent_list", { surface: "web", member, admin }, {}));
  const base = { w1: (await list(W1, "boss", true)).legacy_identity, w2: (await list(W2, "boss", true)).legacy_identity, all: await legacyIdentity(own) };
  chk("남은 것이 없으면 0 으로 주고 부팅 기록에는 아무것도 적지 않는다", base.w1.agents_without_member.count === 0 && base.w1.agents_with_app.count === 0 && base.w1.app_token_jobs.count === 0
    && base.w1.app_token_jobs.last_at === null && legacyIdentityLine(base.all) === null && legacyIdentityLine(null) === null, base);

  for (const key of ["li-bare", "li-app", "li-gone", "li-ok"]) await define(W1, { key, name: key, sponsor_member: "sp", charter_md: "시험" });
  await define(W2, { key: "li-other", name: "다른 웍스", sponsor_member: "sp", charter_md: "시험" });
  await sql(W1, "UPDATE agent SET member_id = NULL WHERE key IN ('li-bare','li-gone')");
  await sql(W1, "UPDATE agent SET stage = 'retired' WHERE key = 'li-gone'");
  await sql(W1, "UPDATE agent SET app_id = 'li-crm' WHERE key = 'li-app'");
  await sql(W2, "UPDATE agent SET member_id = NULL, app_id = 'li-crm' WHERE key = 'li-other'");
  const job = async (ws, name, o) => {
    const hash = createHash("sha256").update(ws + name).digest("hex");
    await own.query("INSERT INTO auth_token(token_hash, user_id, member_id, scopes, label, app_id) VALUES ($1, 'u1', 'u1', '[]'::jsonb, 'agent-job:0', $2)", [hash, o.token]);
    await sql(ws, `INSERT INTO org_agent_job(requester, cwd, prompt, timeout_sec, status, app_id, record_agent, mcp_token_hash, ended_at)
      VALUES ('u1', '/tmp', '시험', 600, $1, 'li-crm', $2, $3, $4)`, [o.status, o.agent, hash, o.status === "running" ? null : "2026-12-01T00:00:00Z"]);
  };
  await job(W1, "a", { status: "running", agent: "li-app", token: "li-crm" });
  await job(W1, "b", { status: "done", agent: "li-app", token: "li-crm" });
  await job(W1, "c", { status: "done", agent: "li-ok", token: null });      // 구성원 토큰으로 돈 작업
  await job(W1, "d", { status: "done", agent: null, token: "li-crm" });     // 앱 자신의 작업 — 에이전트가 적히지 않았다
  await job(W2, "e", { status: "done", agent: "li-other", token: "li-crm" });

  const rows = () => sql(W1, "SELECT key, stage, member_id, app_id, requesters FROM agent WHERE key LIKE 'li-%' ORDER BY key");
  const before = JSON.stringify(await rows());
  const w1 = (await list(W1, "boss", true)).legacy_identity, w2 = (await list(W2, "boss", true)).legacy_identity;
  chk("★ 구성원이 없는 에이전트, 예전 담당 앱이 적힌 에이전트, 앱 토큰으로 돈 작업을 센다. 물러난 에이전트와 구성원 토큰의 작업, 앱 자신의 작업은 빼고 센다",
    JSON.stringify(w1.agents_without_member) === '{"count":1,"keys":["li-bare"]}' && JSON.stringify(w1.agents_with_app) === '{"count":1,"keys":["li-app"]}'
      && w1.app_token_jobs.count === 2 && w1.app_token_jobs.running === 1 && !!w1.app_token_jobs.last_at, w1);
  chk("★ 웍스마다 따로 센다. 부팅은 모든 웍스를 더한다", w2.agents_without_member.keys.join() === "li-other" && w2.app_token_jobs.count === 1, w2);
  const all = await legacyIdentity(own);
  chk("부팅 기록은 건수만 적고 에이전트 이름은 적지 않는다", all.agents_without_member.count === 2 && all.agents_with_app.count === 2 && all.app_token_jobs.count === 3
    && /구성원이 없는 에이전트 2/.test(legacyIdentityLine(all)) && /진행 중 1/.test(legacyIdentityLine(all)) && !/li-/.test(legacyIdentityLine(all)), [all, legacyIdentityLine(all)]);
  const person = await list(W1, "sp", false);
  chk("관리자가 아니면 건수를 주지 않는다. 에이전트 목록은 그대로다", person.legacy_identity === undefined && person.agents.some((a) => a.key === "li-bare"), Object.keys(person));
  await initV6Record(own);
  chk("세거나 다시 부팅해도 예전 값은 그대로 남는다", JSON.stringify(await rows()) === before);
  await inW(W1, () => agentRunMember("li-bare"));
  const later = (await list(W1, "boss", true)).legacy_identity;
  chk("다음 실행에서 구성원이 이어지면 건수에서 빠진다", later.agents_without_member.count === 0 && later.agents_with_app.count === 1, later);
});
