// 슬랙 [연결 끊기](#6709) — PG 통합 시험. **실제 Postgres 필요**(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/slack-disconnect.pg-test.mjs
//  이게 틀리면: 끊었는데 봇 수집이 남아 화면이 «모으는 중» 이고 다시 끊을 단추도 없다(고치기 전). 또는 한 사람이 끊을 때 남의 수집 · 리브와의 대화까지 끊긴다.
//  행
//   D0 고치기 전의 길(me_oauth_disconnect)만으로는 «모으는 중» 이 남는다 — 이 시험이 겨누는 고장
//   D1 갇힌 상태(내 로그인 없음 · 봇 수집만) — 관리할 수 있는 사람은 team, 아니면 none · left bot
//   D2 team — 수집기 둘을 끄고 봇 칸을 지운다 · 화면 상태가 «연결 전» 이다 · 수집기 행과 설정은 남는다 · 다시 끊을 것이 없다
//   D3 건드리지 않는 것 — 리브 대화의 봇 칸(slack_bridge_bot) · 토큰을 직접 넣은 수집기 · 슬랙에 아무것도 부르지 않는다
//   D4 다른 구성원이 연결해 두었으면 mine — 내 로그인만 · 봇 칸과 봇 수집은 그대로   D5 나갔거나 꺼진 사람의 남은 칸은 세지 않는다
//   D8 앱 · 에이전트의 토큰으로는 보지도 끊지도 못한다   D9 모두 걷을 때 나갔거나 꺼진 구성원의 공개 채널 수집기도 끈다
//   D6 확인한 범위와 다르면 409 · 모르는 범위는 400 · 보기만 하면 아무것도 바뀌지 않는다   D7 관리 자격이 없으면 team 을 못 한다
if (!process.env.CONNECTOR_SECRET_KEY?.trim()) process.env.CONNECTOR_SECRET_KEY = "6709".repeat(16);
for (const k of ["LIVELY_TENANT_HEADER_SECRET", "SLACK_OAUTH_RELAY_URL"]) delete process.env[k];
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { initAllSchemas } = await import(`${DIST}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { registry } = await import(`${DIST}/capabilities/index.js`);
const store = await import(`${DIST}/org/credentials/member-secret-store.js`);
const { upsertCollector, listCollectors, removeCollector } = await import(`${DIST}/org/store/collectors.js`);
const { upsertMember } = await import(`${DIST}/org/store/members.js`);
const { capAllowed, capDenialText } = await import(`${DIST}/capabilities/cap-permission.js`);
const { appRouteState } = await import(`${DIST}/org/connect-routes.js`);
const { getMcpServer } = await import(`${DIST}/org/store/mcp-servers.js`);

let pass = 0, fail = 0;
const J = JSON.stringify, chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const A = "pg6709-a", B = "pg6709-b", G = store.GATEWAY_OWNER, TEAM = "TPG6709";
const user = (id, scopes) => ({ userId: id, email: "", scopes, projects: ["*"], tokenSource: "db" });
const boss = user(A, ["memory", "admin"]), plain = { ...user(A, ["memory"]), grants: { pipeline: "read" }, role: "viewer" };
//  화면 · AI 가 부를 때와 같은 권한 관문을 지난다 — 핸들러를 곧바로 부르면 관문이 막는 사람도 되는 것처럼 보인다.
const cap = (n) => registry.get(n), run = async (n, i, u) => { const c = cap(n); if (c.scope && !capAllowed(u, c)) throw Object.assign(new Error(capDenialText(u, c, "rest")), { status: 403 }); return c.handler(i, u, { source: "pgtest" }); };
const err = (p) => p.then(() => null, (e) => e);
const has = async (o, k, s) => !!(await store.getMemberSecret(o, k, s))?.secret;
const login = (id) => store.setMemberSecret(store.memberOwner(id), "slack_oauth", "", { secret: J({ access_token: ["xoxp", "pg", id].join("-"), token_type: "bearer" }), meta: { team_id: TEAM } }, "pgt");
const fetched = []; const realFetch = globalThis.fetch; globalThis.fetch = async (u, i) => { fetched.push(String(u)); return realFetch(u, i); };
const mine = [];
const clean = async () => {
  for (const id of [A, B]) await store.deleteMemberSecret(store.memberOwner(id), "slack_oauth", "");
  await store.deleteMemberSecret(G, "slack_bot", TEAM); await store.deleteMemberSecret(G, "slack_bridge_bot", "pg6709");
  for (const c of await listCollectors()) if (mine.includes(c.id) || String(c.instance_key).includes("pg6709")) await removeCollector(c.id, A, "pgtest").catch(() => {});
};
/** 슬랙을 연결하고 수집을 켠 상태 — 수집기 셋(내 공개 채널 · 봇 · 토큰을 직접 넣은 것)과 칸 셋. */
const setup = async () => {
  await clean(); await login(A);
  await store.setMemberSecret(G, "slack_bot", TEAM, { secret: ["xoxb", "pg", "collect"].join("-"), meta: { team_name: "시험" } }, "pgt");
  await store.setMemberSecret(G, "slack_bridge_bot", "pg6709", { secret: ["xoxb", "pg", "talk"].join("-"), meta: {} }, "pgt");
  const put = async (instance_key, config) => { const c = await upsertCollector({ preset_key: "slack", instance_key, label: instance_key, enabled: true, config }, A, "pgtest"); const id = c?.id ?? (await listCollectors()).find((x) => x.instance_key === instance_key).id; mine.push(id); return id; };
  return { search: await put(`lively-search:${A}`, { token_source: `member:${A}`, channels: "제품" }), bot: await put("lively-bot", { token_source: "bot", channels: "제품" }), own: await put("pg6709-own", {}) };
};
const on = async (id) => (await listCollectors()).find((c) => c.id === id)?.enabled;
const view = async (u) => { const s = await run("org_slack_collect", {}, u); return appRouteState({ ready: true, heldBy: "lively", canRegister: false, canCollect: true, meConnected: s.me_connected, collecting: (s.search.enabled && s.search.member_connected !== false) || s.bot.enabled }); };

try {
  for (const [id, name] of [[A, "가"], [B, "나"]]) await upsertMember({ id, kind: "human", display_name: name, state: "active" }, "pgt");
  let c = await setup();
  chk("전제 — 연결돼 모으는 중", await view(boss) === "collecting" && await on(c.search) && await on(c.bot));
  if (await getMcpServer("slack").catch(() => null)) await run("me_oauth_disconnect", { server: "slack" }, boss); else await store.deleteMemberSecret(store.memberOwner(A), "slack_oauth", "");
  chk("D0 내 로그인만 지우면 봇 수집이 남아 화면은 여전히 «모으는 중» 이다", !(await has(store.memberOwner(A), "slack_oauth", "")) && await view(boss) === "collecting");
  if (!cap("org_slack_disconnect")) throw new Error("★ 끊을 길이 없다 — org_slack_disconnect 가 없다(고치기 전)");

  const stuck = await run("org_slack_disconnect", {}, boss), weak = await run("org_slack_disconnect", {}, plain);
  chk("D1 갇힌 상태에서도 관리할 수 있는 사람은 끊을 수 있다 · 아니면 누가 끌 수 있는지 알 수 있다", stuck.scope === "team" && stuck.disconnected === false && weak.scope === "none" && weak.left === "bot", [stuck, weak]);
  const r1 = await run("org_slack_disconnect", { scope: "team" }, boss);
  chk("D2 갇힌 상태를 푼다 — 봇 수집을 끄고 봇 칸을 지운다", r1.disconnected && !(await on(c.bot)) && !(await has(G, "slack_bot", TEAM)) && await view(boss) === "connect", r1);

  c = await setup(); const r2 = await run("org_slack_disconnect", { scope: "team" }, boss), rows = await listCollectors();
  chk("D2 한 번에 끊으면 «연결 전» 이 된다", r2.disconnected && !(await has(store.memberOwner(A), "slack_oauth", "")) && !(await has(G, "slack_bot", TEAM)) && !(await on(c.search)) && !(await on(c.bot)) && await view(boss) === "connect", r2);
  chk("D2 수집기 행과 고른 채널은 남는다", [c.search, c.bot].every((id) => rows.find((x) => x.id === id)?.config?.channels === "제품"));
  const again = await run("org_slack_disconnect", {}, boss); chk("D2 다시 보면 끊을 것이 없다", again.scope === "none" && again.left === null, again);
  chk("D3 리브 대화의 봇 칸 · 토큰을 직접 넣은 수집기는 그대로 · 슬랙을 부르지 않는다", await has(G, "slack_bridge_bot", "pg6709") && await on(c.own) && !fetched.some((u) => u.includes("slack.com")), fetched);

  c = await setup(); await login(B); const p4 = await run("org_slack_disconnect", {}, boss);
  chk("D6 보기만 하면 아무것도 바뀌지 않는다", p4.disconnected === false && await has(store.memberOwner(A), "slack_oauth", "") && await on(c.search) && await on(c.bot));
  const no = await err(run("org_slack_disconnect", { scope: "team" }, boss)), odd = await err(run("org_slack_disconnect", { scope: "" }, boss));
  chk("D6 확인한 범위와 다르면 끊지 않는다 · 모르는 범위도", no?.status === 409 && odd?.status === 400 && await has(G, "slack_bot", TEAM) && await has(store.memberOwner(A), "slack_oauth", ""), [no?.message, odd?.message]);
  const r4 = await run("org_slack_disconnect", { scope: "mine" }, boss);
  chk("D4 다른 구성원이 연결해 두었으면 내 로그인만 지운다", p4.scope === "mine" && p4.left === "others" && p4.others === 1 && r4.disconnected && !(await has(store.memberOwner(A), "slack_oauth", "")) && !(await on(c.search))
    && await has(store.memberOwner(B), "slack_oauth", "") && await has(G, "slack_bot", TEAM) && await on(c.bot), [p4, r4]);
  const left = await run("org_slack_disconnect", {}, boss); chk("D4 끊은 뒤에는 남의 연결이라고 말한다", left.scope === "none" && left.left === "others", left);
  await upsertMember({ id: B, state: "inactive" }, "pgt"); const p5 = await run("org_slack_disconnect", {}, boss); chk("D5 꺼진 구성원의 남은 칸은 세지 않는다", p5.scope === "team" && p5.others === 0, p5);

  c = await setup(); { const gone = await upsertCollector({ preset_key: "slack", instance_key: "lively-search:pg6709-gone", label: "나간 사람", enabled: true, config: { token_source: "member:pg6709-gone" } }, A, "pgtest"); const id = gone?.id ?? (await listCollectors()).find((x) => x.instance_key === "lively-search:pg6709-gone").id; mine.push(id);
    const r9 = await run("org_slack_disconnect", { scope: "team" }, boss); chk("D9 모두 걷을 때 나간 구성원의 수집기도 끈다 · 토큰을 직접 넣은 것은 그대로", !(await on(id)) && await on(c.own) && r9.stopped.includes(id), r9); }
  c = await setup(); const e8 = []; for (const x of [{ appId: "x" }, { toolCeiling: [] }, { appServer: true }]) for (const i of [{}, { scope: "team" }]) e8.push((await err(run("org_slack_disconnect", i, { ...boss, ...x })))?.status ?? null);
  chk("D8 앱 · 에이전트의 토큰은 403", e8.every((s) => s === 403) && await has(G, "slack_bot", TEAM) && await has(store.memberOwner(A), "slack_oauth", ""), e8);
  c = await setup(); const p7 = await run("org_slack_disconnect", {}, plain), e7 = await err(run("org_slack_disconnect", { scope: "team" }, plain)); await run("org_slack_disconnect", { scope: "mine" }, plain);
  chk("D7 관리 자격이 없으면 내 로그인만 — 봇 수집은 그대로", p7.scope === "mine" && p7.left === "bot" && e7?.status === 409 && !(await has(store.memberOwner(A), "slack_oauth", "")) && await on(c.bot) && await has(G, "slack_bot", TEAM), [p7, e7?.message]);
} catch (e) { fail++; console.error(`FAIL (예외) ${e?.stack ?? e}`); }
finally { await clean().catch(() => {}); await itemsPool.end().catch(() => {}); }
console.log(`\n${pass} ok · ${fail} fail`);
process.exit(fail ? 1 : 0);
