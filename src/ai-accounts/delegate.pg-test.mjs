// 위탁이 계정 탓에 아무 일도 하지 못했을 때 다음 AI 계정으로 이어 가는 길 — 접수 · 배정 · 종결 · 로그를 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/ai-accounts/delegate.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 구성원의 컴퓨터(노드)뿐이다. 무엇을 받았는지 적어 두고, 시험이 정한 글로 판을 끝낸다.
//  이게 틀리면: 한도가 찬 로그인 하나 때문에 위탁이 계속 실패하거나, 이미 일을 한 위탁이 되풀이되거나, 남의 토큰이 다른 사람의 컴퓨터로 나가거나, 고친 적 없는 정기 작업이 꺼진다.
//  언제 · 누구에게 넘어가는지의 규칙 자체는 delegate.test.ts 가 본다.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import "../../scripts/test-apps-root.mjs";
import { flowTest, J, until } from "../messenger/test-world.mjs";
import { fakeRelay } from "../terminal/test-relay.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "deleg-"));
//  중앙 tmux 자리는 0 — 진짜 세션이 뜨지 않게 한다. 샌드박스는 없다(위탁은 어차피 구성원의 컴퓨터로 간다).
Object.assign(process.env, { PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_MEMBER_TASK_CAP: "4", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles"), LIVELY_TASK_OFFLINE_GRACE_MS: "3000", LIVELY_TASK_SANDBOX: "off" });
const relay = fakeRelay();

await flowTest("deleg", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), store = await at("ai-accounts/store.js"), manage = await at("ai-accounts/manage.js"), { logins } = await at("ai-accounts/logins.js");
  const { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), sched = await at("node/task-scheduler.js"), tasks = await at("node/task-store.js"), nodes = await at("node/store.js"), { setupNodeUpgrade, schedulableRemotes } = await at("node/registry.js");
  const { NODE_WS_PATH, NODE_OPS, PROTO_VER, CODEX_LEASE_CAP } = await at("node/protocol.js"), { setMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js");
  const { delegateCapabilities } = await at("capabilities/delegate.js"), { connectDefaultAgent } = await at("agent-runtime/live.js"), { readLimits } = await at("org/credentials/headless-choice.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  connectDefaultAgent(async () => "liv"); sched.armTaskDoneHook();

  const H = 3_600_000, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, acct = (id, provider = "anthropic") => ({ kind: "login", provider, id }), jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`;
  const chatgpt = (a, sec = 9 * 86400) => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + sec, a }), refresh_token: `rt-${a}` }, last_refresh: "2026-12-01T00:00:00Z" });
  const claudeIn = (id, n) => inT(() => setMemberSecret(memberOwner(id), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), codexIn = (id, file) => inT(() => setMemberSecret(memberOwner(id), "codex_auth_json", "", { secret: file, meta: {} }, "pgt"));
  const blockOf = (a) => inT(() => store.blockOf(a)), block = (a, b) => inT(() => store.setBlock(a, b)), sql = (s, p = []) => inT(() => itemsPool.query(s, p)), task = async (id) => (await sql(`SELECT * FROM org_task WHERE id=$1`, [id])).rows[0];
  const cronOf = async (id) => (await sql(`SELECT enabled, last_status, last_summary FROM org_cron WHERE id=$1`, [id])).rows[0], tick = () => inT(() => sched.tickTasksAllTenants());

  await inT(async () => {
    const scopes = ["items", "context", "memory"], admin = [...scopes, "admin", "runtime"];
    for (const [id, s] of [["won", admin], ["sang", admin], ["kim", scopes], ["new", scopes]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: `deleg-${id}` }], scopes: s }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('liv', '리브', 'won', 'won', 'working'), ('scout', '조사', 'won', 'won', 'working')`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('keeper', 'k', 'agent_headless', '{}', 86400, true), ('keeper2', 'k2', 'agent_headless', '{}', 86400, true)`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });
  });

  // ── 가짜 컴퓨터 ──
  const server = http.createServer(); setupNodeUpgrade(server); await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const OPS = [...NODE_OPS].filter((x) => x !== "runAction" && x !== "lendLogin");
  const join = async (n) => {
    n.ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: `Bearer ${n.token}`, "x-lvly-tenant": T1.slug, "x-lvly-tenant-id": T1.id, "x-lvly-tenant-auth": "relay-shared-secret" } });
    await new Promise((ok, no) => { n.ws.once("open", ok); n.ws.once("error", no); });
    n.ws.on("message", async (raw) => {
      const m = JSON.parse(String(raw)); if (m.t !== "req") return;
      if (m.op === "tailTask" && n.onTail) await n.onTail();
      n.got.push(m); const k = n.got.filter((x) => x.op === "runTask").length;
      const data = m.op === "runTask" ? { sessionId: `box-${n.id}-${k}`, taskDir: `/w/${n.id}/t${m.args.taskId}`, workspace: "/w" } : m.op === "tailTask" ? n.tail : { ok: true };
      n.ws.send(J({ t: "res", id: m.id, ok: true, data }));
    });
    n.ws.send(J({ t: "hello", ver: PROTO_VER, node: n.id, agentVer: "test", platform: "darwin", caps: n.caps, harnesses: ["claude", "codex", "grok"] }));
    n.ws.send(J({ t: "state", sessions: [], res: { cpus: 8, load1: 0, mem_total_mb: 32000, mem_free_mb: 16000, disk_total_mb: 900000, disk_free_mb: 500000 } }));
    if (!(await until(async () => (await inT(() => nodes.getNode(n.id)))?.agent_caps?.length === n.caps.length))) throw new Error("가짜 컴퓨터가 붙지 않았다");
  };
  const computer = async (id, owner, caps = [...OPS, CODEX_LEASE_CAP]) => { const { token } = await inT(() => nodes.createNode({ id, owner, shared: true })), n = { id, token, caps, got: [], tail: { chunk: "", next: 0, done: false, exit: null } }; await join(n); return n; };
  const mini = await computer("mini", "sang"), old = await computer("old", "sang", OPS), kims = await computer("kims", "kim");
  /** 그 위탁으로 받은 판들 — 실은 자격만. */
  const sent = (n, id) => n.got.filter((m) => m.op === "runTask" && Number(m.args.taskId) === Number(id)).map((m) => m.args.env ?? {}), killed = (n) => n.got.filter((m) => m.op === "kill").map((m) => m.args.id);
  const accountIn = (env) => (env?.CODEX_AUTH_JSON ? JSON.parse(env.CODEX_AUTH_JSON).tokens.account_id : env?.CLAUDE_CODE_OAUTH_TOKEN?.slice(13, 15) ?? null);

  // ── 위탁 · 끝 ──
  const give = async (o = {}) => { const { node = "mini", harness = "codex", by = "sang", ...x } = o, t = await inT(() => tasks.createTask({ requester: by, prompt: "p", harness, nodePref: node, requesterSession: null, ...x })); const r = await inT(() => sched.tryAssignNow(t)); return { ...(await task(t.id)), assign: r }; };
  const cron = async (o = {}) => { const { job = "keeper", ...x } = o, r = await inT(() => enqueueHeadlessTask({ prompt: "p", requester: "sang", jobId: job, harness: "codex", nodePref: "mini", ...x })); return { ...r, t: r.summary?.task_id ? await task(r.summary.task_id) : null }; };
  const M = (n) => ({ v: 1, harness: "codex", totals_from: null, model: null, tool_calls: n, tool_errors: 0, tools: {} });
  /** 그 컴퓨터가 끝났다고 알린다 → 행이 바뀔 때까지 기다린다. */
  const end = async (n, t, o) => {
    const was = await task(t.id); n.ws.send(J({ t: "taskdone", taskId: Number(t.id), ok: false, exit: 1, summary: "", error: "", metrics: M(0), sessionId: was.session_id, ...o }));
    if (!(await until(async () => (await task(t.id)).session_id !== was.session_id || (await task(t.id)).status !== "running"))) throw new Error(`위탁 ${t.id} 의 끝이 적히지 않았다`);
    return task(t.id);
  };
  const LIMIT = { summary: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2099 2:26 PM." }, CL_LIMIT = { summary: `You've hit your weekly limit · resets ${new Date(Date.now() + 48 * H).toLocaleDateString("en-US", { timeZone: "Asia/Seoul", month: "short", day: "numeric" })} at 6am (Asia/Seoul)` };
  const NOT_IN = { summary: "", error: "Error: Not logged in", metrics: undefined }, OK = { ok: true, exit: 0, summary: "끝", metrics: M(3) };
  const free = async () => { for (const a of [acct("sang", "openai"), acct("won", "openai"), acct("kim", "openai"), acct("sang"), acct("won"), acct("kim")]) await block(a, null); };
  const drop = () => sql(`UPDATE org_task SET status='canceled', finished_at=now() - interval '9 days', result=NULL, error=NULL WHERE true`);

  //  sang 이 두 번째 ChatGPT 를 워크스페이스 계정으로 올려 두었다. 컴퓨터(mini · old)의 로그인은 우리가 모르는 첫 번째 ChatGPT 다.
  await codexIn("sang", chatgpt("acct-sang")); await inT(() => manage.shareAccount("sang", "login:openai:sang"));

  // ── F1 · F2 · F10 ──
  { const a = await give({ by: "sang" }), first = sent(mini, a.id), b = await end(mini, a, LIMIT); await tick(); const c = await task(a.id), env = sent(mini, a.id)[1] ?? {};
    chk("F1 ★ 첫 판은 종전 그대로 그 컴퓨터의 로그인으로 돈다 — 실어 보내는 자격이 없다", a.status === "running" && first.length === 1 && J(first[0]) === "{}" && a.ai_account === null, { a, first });
    chk("F1' ★ 한도로 아무것도 못 하고 끝나면 실패로 닫지 않고 줄을 다시 세운다 — 까닭이 결과에 남는다", b.status === "queued" && b.ai_account === null && b.error === null && b.result?.account_moves?.length === 1 && b.result.account_moves[0].code === "limit" && /usage limit/.test(b.result.account_moves[0].said) && !!b.result.account_moves[0].until, b);
    chk("F1'' ★ 같은 컴퓨터에 다음 계정의 접근 토큰으로 다시 뜬다 — 갱신 토큰은 나가지 않는다", c.status === "running" && c.node_id === "mini" && c.attempt === 2 && c.ai_account === "login:openai:sang" && accountIn(env) === "acct-sang" && !/rt-acct/.test(J(env)), { c, env });
    chk("F10 ★ 앞 판의 세션은 걷는다 — 뒤 판의 것은 그대로 둔다", killed(mini).includes(a.session_id) && !killed(mini).includes(c.session_id), killed(mini));
    const d = await end(mini, c, OK), k = await blockOf(acct("sang", "openai"));
    chk("F2 ★ 이어 간 판이 끝나면 결과에 넘어간 까닭과 어느 자리의 계정이었는지가 남는다 — 누구의 것인지는 남지 않는다", d.status === "done" && d.result.summary === "끝" && d.result.account_moves.length === 1 && d.result.account_from === "requester" && !/login:|acct-/.test(J(d.result)), d.result);
    chk("F2' 잘 돈 계정에는 막힘이 없다", k.limitedUntil === null && k.refusedAt === null, k); }

  // ── F3 · F4: 또 한도 → 더한 계정, 그래도 없으면 실패 ──
  { await codexIn("won", chatgpt("acct-won")); await inT(() => manage.shareAccount("won", "login:openai:won"));
    const a = await give({ by: "sang" }); await end(mini, a, LIMIT); await tick(); const b = await task(a.id), c = await end(mini, b, LIMIT), k = await blockOf(acct("sang", "openai"));
    chk("F3 ★ 이어 간 계정도 한도면 그 계정에 풀리는 때를 적는다", k.limitedUntil !== null && k.limitedUntil > Date.now() + H / 2, k);
    chk("F4 ★ 남은 계정이 이 컴퓨터로 보낼 수 없는 것뿐이면(주인이 다르다) 실패로 닫는다", c.status === "failed" && c.result.account_moves.length === 1 && /You've hit your usage limit/.test(c.result.summary) && sent(mini, a.id).length === 2, c);
    chk("F4' 왜 이어 가지 못했는지 오류에 적는다", /이어서 쓸 .*AI 계정/.test(c.error ?? ""), c.error); await free(); }

  // ── F5 그 사이 취소 ──
  { const a = await give({ by: "sang" }), real = logins.lease; let went = false; logins.lease = async (...x) => { if (!went) { went = true; await inT(() => tasks.markCanceled(a.id)); } return real(...x); };
    mini.ws.send(J({ t: "taskdone", taskId: Number(a.id), ok: false, exit: 1, ...LIMIT, error: "", metrics: M(0), sessionId: a.session_id })); await until(() => went); await new Promise((r) => setTimeout(r, 400)); logins.lease = real; await tick(); const b = await task(a.id);
    chk("F5 ★ 다음 계정을 고르는 사이 취소했으면 취소된 채로 둔다", went && b.status === "canceled" && sent(mini, a.id).length === 1, b); }

  { const a = await give({ by: "sang" }), real = logins.lease; let went = false; logins.lease = async () => { if (!went) { went = true; await inT(() => tasks.markCanceled(a.id)); } return { state: "none", why: "failed" }; };
    mini.ws.send(J({ t: "taskdone", taskId: Number(a.id), ok: false, exit: 1, ...LIMIT, error: "", metrics: M(0), sessionId: a.session_id })); await until(() => went); await new Promise((r) => setTimeout(r, 400)); logins.lease = real; const b = await task(a.id);
    chk("F5' ★ 그 사이 취소했으면 이을 계정이 없어도 실패로 바뀌지 않는다", went && b.status === "canceled" && b.error === null, b); await free(); }

  //  다른 게이트웨이가 이 위탁을 잃은 것으로 보고 다시 띄웠다 — 옛 판의 끝이 새 판을 닫으면 안 된다.
  { const a = await give({ by: "sang" }), real = logins.lease; let went = false; logins.lease = async () => { if (!went) { went = true; await sql(`UPDATE org_task SET session_id='lively-task-other' WHERE id=$1`, [a.id]); } return { state: "none", why: "failed" }; };
    mini.ws.send(J({ t: "taskdone", taskId: Number(a.id), ok: false, exit: 1, ...LIMIT, error: "", metrics: M(0), sessionId: a.session_id })); await until(() => went); await new Promise((r) => setTimeout(r, 400)); logins.lease = real; const b = await task(a.id);
    chk("F5a ★ 그 사이 다른 판으로 다시 떴으면 옛 판의 실패로 닫지 않는다", went && b.status === "running" && b.session_id === "lively-task-other" && b.error === null, b); await free(); }

  //  계정의 막힘을 적은 표를 읽지 못하게 하고, 그 표를 잠가 읽으려는 순간에 멈춰 세운다 — 그 사이 취소한 뒤 푼다.
  { const role = (await sql(`SELECT current_user AS r`)).rows[0].r, shut = (on) => owner(`${on ? "REVOKE" : "GRANT"} SELECT ON org_model_account_state ${on ? "FROM" : "TO"} "${role}"`);
    const a = await give({ by: "sang" }); await shut(true); await owner("BEGIN"); await owner("LOCK TABLE org_model_account_state IN ACCESS EXCLUSIVE MODE");
    mini.ws.send(J({ t: "taskdone", taskId: Number(a.id), ok: false, exit: 1, ...LIMIT, error: "", metrics: M(0), sessionId: a.session_id }));
    const stuck = await until(async () => (await owner(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = 'org_model_account_state'::regclass`))[0].n > 0); await inT(() => tasks.markCanceled(a.id)); await owner("COMMIT"); await new Promise((r) => setTimeout(r, 500)); const b = await task(a.id);
    chk("F5'' ★ 계정을 고르다 저장소에서 막혔고 그 사이 취소했으면 취소된 채로 둔다", stuck && b.status === "canceled" && b.error === null, b);
    const c = await end(mini, await give({ by: "sang" }), LIMIT); await shut(false);
    chk("F5‴ 계정을 고르다 저장소에서 막혔으면 종전처럼 실패로 닫는다", c.status === "failed" && /usage limit/.test(c.result.summary) && !c.result.account_moves, c); await free(); }

  // ── F6 · F7 큐에 있는 사이 ──
  { const a = await give({ by: "sang" }), real = logins.lease; logins.lease = async () => ({ state: "pending" }); const b = await end(mini, a, LIMIT); await tick(); const c = await task(a.id); logins.lease = real; await tick(); const d = await task(a.id);
    chk("F6 ★ 토큰을 새로 받는 중이면 큐에서 기다렸다가 뜬다", b.status === "queued" && c.status === "queued" && /토큰을 새로 받는 중/.test(c.result.last_assign?.reason ?? "") && d.status === "running" && accountIn(sent(mini, a.id)[1]) === "acct-sang", { c, d }); await end(mini, d, OK);
    const e = await give({ by: "sang" }); await end(mini, e, LIMIT); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); await tick(); const f = await task(e.id);
    chk("F7 ★ 큐에 있는 사이 이어 갈 계정이 없어졌으면 까닭을 적고 닫는다 — 그 컴퓨터의 로그인으로 또 돌리지 않는다", f.status === "failed" && f.result.reason === "account_lost" && f.result.account_moves.length === 1 && /usage limit/.test(f.error) && sent(mini, e.id).length === 1, f); await free();
    const g = await give({ by: "sang" }); await end(mini, g, LIMIT); let went = false; logins.lease = async () => { if (!went) { went = true; await inT(() => tasks.markCanceled(g.id)); } return { state: "none", why: "failed" }; }; await tick(); logins.lease = real; const h = await task(g.id);
    chk("F7' ★ 줄에 있는 사이 취소했으면 이을 계정이 없어져도 실패로 바뀌지 않는다", went && h.status === "canceled" && h.error === null, h); await free(); }

  // ── F8 이어 간 판이 도는 중 컴퓨터가 사라졌다 ──
  { const a = await give({ by: "sang" }); await end(mini, a, LIMIT); await tick(); const b = await task(a.id); mini.ws.terminate(); await until(async () => { await tick(); return (await task(a.id)).status !== "running" || !!(await task(a.id)).node_lost_at; });
    await sql(`UPDATE org_task SET node_lost_at = now() - interval '1 hour', created_at = now() - interval '1 hour' WHERE id=$1`, [a.id]); await tick(); const c = await task(a.id); await join(mini); await tick(); const d = await task(a.id);
    chk("F8 ★ 컴퓨터를 잃으면 처음부터 다시다 — 넘어간 기록과 고른 계정을 비우고, 첫 판의 자격으로 돈다", b.ai_account === "login:openai:sang" && c.status === "queued" && c.ai_account === null && !c.result.account_moves && !c.result.account_from && c.result.orphan_session?.session === b.session_id && d.status === "running" && J(sent(mini, a.id).at(-1)) === "{}", { b, c, d });
    chk("F9 ★ 만든 지 한 시간 된 위탁도 다시 줄을 섰으면 그때부터 잰다 — 줄을 서자마자 «대기 시간 초과» 로 닫히지 않는다", d.status === "running", d); await end(mini, d, OK); }
  { const a = await give({ by: "sang" }); await sql(`UPDATE org_task SET created_at = now() - interval '1 hour' WHERE id=$1`, [a.id]); await end(mini, a, LIMIT); await tick(); const b = await task(a.id);
    chk("F9' 계정 때문에 다시 선 줄도 같다", b.status === "running" && b.attempt === 2, b); await end(mini, b, OK);
    const q = await inT(() => tasks.createTask({ requester: "sang", prompt: "p", harness: "codex", nodePref: "none" })); await sql(`UPDATE org_task SET created_at = now() - interval '1 hour' WHERE id=$1`, [q.id]); await tick(); const w = await task(q.id);
    chk("F9'' 처음 선 줄의 상한은 종전 그대로다", w.status === "failed" && w.result.reason === "no_capacity_timeout", w); }

  // ── F11 자리 ──
  { const a = await end(old, await give({ by: "sang", node: "old" }), LIMIT);
    chk("F11 ★ 빌린 Codex 로그인을 다룰 줄 모르는 옛 컴퓨터로는 보내지 않는다 — 그 컴퓨터의 로그인으로 돌면서 남의 계정이 막혔다고 적힌다", a.status === "failed" && sent(old, a.id).length === 1 && !a.result.account_moves, a);
    await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); const z = await end(old, await give({ by: "sang", node: "old" }), LIMIT); await free();
    chk("F11‴ ★ 이을 계정은 있는데 그 컴퓨터의 라이블리가 오래되어 못 보낸 것이면 그렇게 적는다 — 이을 계정도 없을 때와 고칠 것이 다르다", /업데이트/.test(a.error) && !/업데이트/.test(z.error) && /이어서 쓸/.test(z.error), [a.error, z.error]);
    await claudeIn("kim", 1); await claudeIn("sang", 2); await inT(() => manage.shareAccount("sang", "login:anthropic:sang"));
    const b = await give({ by: "kim", harness: "claude" }), c = await end(mini, b, CL_LIMIT); await tick(); const d = await task(b.id), env = sent(mini, b.id);
    chk("F11' ★ 남의 공유 컴퓨터에서 시킨 사람의 토큰이 막히면, 그 컴퓨터 주인이 워크스페이스에 내놓은 계정으로 잇는다", c.status === "queued" && accountIn(env[0]) === "11" && accountIn(env[1]) === "22" && d.ai_account === "login:anthropic:sang", { c, env: env.map(accountIn) });
    chk("F15 ★ 남의 계정으로 도는 동안 그 계정에 연결해 둔 앱은 뜨지 않는다 — 첫 판은 그대로다", env[1]?.ENABLE_CLAUDEAI_MCP_SERVERS === "false" && env[0]?.ENABLE_CLAUDEAI_MCP_SERVERS === undefined, env.map((e) => Object.keys(e)));
    const e = await end(mini, d, OK); chk("F2'' 워크스페이스 계정으로 이었다고 남는다", e.status === "done" && e.result.account_from === "workspace", e.result);
    const f = await end(kims, await give({ by: "sang", harness: "claude", node: "kims" }), CL_LIMIT);
    chk("F11'' ★ 다른 사람의 컴퓨터로는 시킨 사람의 다른 로그인도 보내지 않는다", f.status === "failed" && sent(kims, f.id).length === 1, f); await free(); }

  // ── F16 첫 판이 쓴 토큰 ──
  { const a = await give({ by: "sang", harness: "claude" }), b = await end(mini, a, CL_LIMIT), k = await blockOf(acct("sang"));
    chk("F16 ★ 첫 판이 쓴 토큰을 든 계정으로 또 해 보지 않는다 — 맡겨 둔 Claude 토큰이 곧 그 사람의 계정이다", accountIn(sent(mini, a.id)[0]) === "22" && b.status === "failed" && sent(mini, a.id).length === 1 && k.limitedUntil === null, { b, k }); }

  // ── F12 이미 일을 했다 · 계정 탓이 아니다 ──
  { const a = await end(mini, await give({ by: "sang" }), { ...LIMIT, metrics: M(1) }), b = await end(mini, await give({ by: "sang" }), { summary: "빌드가 깨졌다", error: "exit 2" }), c = await end(mini, await give({ by: "sang" }), { ...LIMIT, metrics: undefined });
    chk("F12 ★ 도구를 쓴 뒤의 한도 · 계정 탓이 아닌 실패 · 무엇을 했는지 모르는 옛 보고는 종전처럼 실패다", [a, b, c].every((x) => x.status === "failed" && !x.result.account_moves && !/이어서 쓸/.test(x.error ?? "")), [a, b, c]);
    const n = await give({ by: "sang" }); await end(mini, n, NOT_IN); await tick(); const m = await task(n.id);
    chk("M6 ★ 그 컴퓨터의 Codex 가 로그인돼 있지 않아도 이어 간다", m.status === "running" && m.result.account_moves[0].code === "login" && m.ai_account === "login:openai:sang", m); await end(mini, m, OK); }

  // ── 맡은 에이전트 ──
  { await codexIn("kim", chatgpt("acct-kim")); await inT(() => store.assignAccount(itemsPool, acct("kim", "openai"), { agentKey: "scout", owner: "kim", ref: null })); await sql(`INSERT INTO org_session_agent(session_id, member_id, agent_key) VALUES ('box-s1', 'kim', 'scout')`);
    await block(acct("kim", "openai"), null); const a = await give({ by: "kim", node: "kims", requesterSession: "box-s1" }); await end(kims, a, LIMIT); await tick(); const b = await task(a.id);
    chk("P1 시킨 사람의 계정이 먼저다", b.ai_account === "login:openai:kim" && b.result.account_from === "requester", b); await end(kims, b, OK);
    const c = await cron({ requester: "kim", nodePref: "kims", job: "keeper2" }); await end(kims, c.t, LIMIT); await tick(); const d = await task(c.t.id);
    chk("P2 ★ 정기 작업은 기본 에이전트에 할당된 것만 본다 — 다른 에이전트에 할당한 계정은 그 자리로 쓰지 않는다. 정해 둔 사람의 기본 로그인은 맨 뒤의 예비다", d.ai_account === "login:openai:kim" && d.result.account_from === "requester", d); await end(kims, d, OK); }

  //  다른 사람(won)이 kim 의 컴퓨터로 보낸다 — 그 컴퓨터에서 쓸 수 있는 남의 계정은 kim 이 scout 에 할당한 것뿐이다.
  { await free(); await claudeIn("won", 3); await inT(() => store.assignAccount(itemsPool, acct("kim"), { agentKey: "scout", owner: "kim", ref: null })); await sql(`INSERT INTO org_session_agent(session_id, member_id, agent_key) VALUES ('box-s2', 'won', 'scout')`);
    const a = await give({ by: "won", node: "kims", harness: "claude", requesterSession: "box-s2" }); await end(kims, a, CL_LIMIT); await tick(); const b = await task(a.id);
    chk("P3 ★ 세션을 맡은 에이전트에 할당된 계정으로 잇는다", b.status === "running" && b.ai_account === "login:anthropic:kim" && b.result.account_from === "assigned" && accountIn(sent(kims, a.id)[1]) === "11", b); await end(kims, b, OK);
    const c = await end(kims, await give({ by: "won", node: "kims", harness: "claude" }), CL_LIMIT); chk("P3' 에이전트를 붙이지 않은 세션은 기본 에이전트의 일이다 — 다른 에이전트에 할당된 계정은 쓰지 않는다", c.status === "failed" && sent(kims, c.id).length === 1, c); await free(); }

  // ── F18 · F19 사람과 자리 ──
  { await claudeIn("new", 4); const a = await give({ by: "new", harness: "claude" }); await sql(`UPDATE org_member SET state='inactive' WHERE id='new'`); const b = await end(mini, a, CL_LIMIT);
    chk("F18 ★ 그 사이 워크스페이스를 떠난 사람의 위탁은 잇지 않는다", accountIn(sent(mini, a.id)[0]) === "44" && b.status === "failed" && !b.result.account_moves, b); }
  { const room = async (mb) => { mini.ws.send(J({ t: "state", sessions: [], res: { cpus: 8, load1: 0, mem_total_mb: 64000, mem_free_mb: mb, disk_total_mb: 900000, disk_free_mb: 500000 } })); if (!(await until(() => schedulableRemotes().find((r) => r.id === "mini")?.res?.mem_free_mb === mb))) throw new Error("자원 보고가 닿지 않았다"); };
    await room(40_000); const a = await give({ by: "sang", node: null }); await end(mini, a, LIMIT); await room(8000); await tick(); const b = await task(a.id);
    chk("F19 ★ 컴퓨터를 정하지 않은 위탁도 앞 판이 돈 컴퓨터에서 다시 돈다 — 그 사이 다른 컴퓨터가 더 비었어도", a.node_id === "mini" && b.status === "running" && b.node_id === "mini" && b.ai_account === "login:openai:sang", { a, b }); await end(mini, b, OK); await room(16_000); }

  // ── F13 · F14 · F17 정기 작업 ──
  { await drop(); await free(); const a = await cron(); const b = await end(mini, a.t, LIMIT); await tick(); const c = await task(a.t.id), d = await end(mini, c, OK), k = await cronOf("keeper"), l = await inT(() => readLimits("sang", false));
    chk("F2‴ ★ 정기 작업의 위탁도 이어 간다 — 작업에는 마지막 결과 하나만 적힌다", b.status === "queued" && c.ai_account === "login:openai:sang" && c.result.account_from === "workspace" && d.status === "done" && k.enabled === true && k.last_status === "ok", { c, k });
    chk("F17 ★ 이어서 끝난 위탁은 시킨 사람의 한도 실패로 세지 않는다", !l.codex.hold, l);
    const r = await cron({ job: "keeper2" }); await end(mini, r.t, NOT_IN); await tick(); const s = await task(r.t.id), k2 = await cronOf("keeper2"), done = await end(mini, s, OK);
    chk("F14 ★ 컴퓨터의 로그인이 풀려 넘어간 것으로는 정기 작업을 끄지 않는다", s.ai_account === "login:openai:sang" && k2.enabled === true && done.status === "done", { s, k2 }); }
  { await block(acct("sang", "openai"), { limitedUntil: Date.now() + 2 * H, refusedAt: null }); const a = await cron(), b = await end(mini, a.t, LIMIT), n = (await sql(`SELECT count(*)::int AS n FROM org_task`)).rows[0].n, c = await cron(), l = await inT(() => readLimits("sang", false));
    chk("F13 ★ 이어 갈 계정이 없으면 종전처럼 실패로 닫고, 풀릴 때까지 새로 내지 않는다", b.status === "failed" && l.codex.hold === true && /한도 소진/.test(c.summary.skipped ?? "") && (await sql(`SELECT count(*)::int AS n FROM org_task`)).rows[0].n === n, { b, c });
    await block(acct("sang", "openai"), null); const f = await cron({ nodePref: null });
    chk("F13‴ 어느 컴퓨터로 갈지 정하지 않은 작업은 이을 계정이 있어도 종전처럼 쉰다", /한도 소진/.test(f.summary.skipped ?? ""), f.summary); const d = await cron();
    chk("F13' ★ 이어 갈 계정이 생기면 그 컴퓨터의 로그인이 아직 막혀 있어도 새로 낸다", d.t?.status === "running", d); await end(mini, d.t, LIMIT); await tick(); const e = await task(d.t.id); chk("F13'' 그 위탁은 다음 계정으로 이어진다", e.ai_account === "login:openai:sang", e); await end(mini, e, OK);
    await block(acct("sang", "openai"), { limitedUntil: null, refusedAt: Date.now() }); await drop(); const g = await cron({ job: "keeper2" }); await end(mini, g.t, NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000); const k = await cronOf("keeper2");
    chk("F4'' ★ 로그인이 풀렸고 이어 갈 계정도 없으면 종전처럼 정기 작업을 멈춘다", k.enabled === false, k); await free(); }
  { const on = async () => { await drop(); await free(); await sql(`UPDATE org_cron SET enabled=true`); };
    await on(); const a = await cron({ job: "keeper2" }); await end(mini, a.t, NOT_IN); await tick(); const b = await end(mini, await task(a.t.id), NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000); const k = await cronOf("keeper2");
    chk("G1 ★ 로그인이 풀려 넘어갔는데 다음 계정도 거절되고 더 이을 곳이 없으면 종전처럼 정기 작업을 멈춘다", b.status === "failed" && b.result.account_moves.length === 1 && sent(mini, a.t.id).length === 2 && k.enabled === false, { b, k });
    await on(); const c = await cron(); await end(mini, c.t, LIMIT); await tick(); const d = await end(mini, await task(c.t.id), NOT_IN); await new Promise((r) => setTimeout(r, 800)); const l = await cronOf("keeper");
    chk("G2 ★ 첫 판이 한도였으면 다음 계정이 거절돼도 멈추지 않는다 — 첫 로그인은 살아 있어 한도가 풀리면 다시 돈다", d.status === "failed" && d.result.account_moves[0].code === "limit" && sent(mini, c.t.id).length === 2 && l.enabled === true, { d, l });
    await on(); const p = await cron({ job: "keeper2" }); await end(mini, p.t, NOT_IN); await tick(); const q = await end(mini, await task(p.t.id), { ...NOT_IN, metrics: M(2) }); await new Promise((r) => setTimeout(r, 800)); const m = await cronOf("keeper2");
    chk("G4 ★ 이어 간 계정이 일을 하다가 거절된 것으로는 멈추지 않는다 — 다음 차례도 그 계정으로 이을 수 있다", q.status === "failed" && q.result.account_moves[0].code === "login" && sent(mini, p.t.id).length === 2 && m.enabled === true, { q, m });
    await on(); const e = await cron({ harness: "claude" }), f = await end(mini, e.t, CL_LIMIT), g = await cron({ harness: "claude" });
    chk("G3 ★ 맡겨 둔 Claude 토큰이 한도면 풀릴 때까지 쉰다 — 같은 토큰을 든 계정을 이을 계정으로 치지 않는다", accountIn(sent(mini, e.t.id)[0]) === "22" && f.status === "failed" && /한도 소진/.test(g.summary.skipped ?? ""), { f: f.status, g: g.summary }); await on(); }

  // ── X 셀프호스팅의 정리 업무(증류 · 카테고리 붙이기 · 관리기) — 샌드박스가 없어 위탁과 같은 길로 돈다 ──
  { await drop(); await free(); await sql(`UPDATE org_cron SET enabled=true`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('distill', 'd', 'distill_sources_headless', '{}', 600, true)`); await sql(`INSERT INTO org_distiller(key, label, enabled) VALUES ('a', 'a', true)`);
    const duty = (o = {}) => cron({ job: "distill", marker: "cron:distill#a", execProfile: "context", agentKey: "scout", ...o }), notes = async (m) => (await sql(`SELECT count(*)::int AS n FROM org_app_notification WHERE member_id=$1`, [m])).rows[0].n;
    const on = async () => J([(await cronOf("distill")).enabled, (await sql(`SELECT enabled FROM org_distiller WHERE key='a'`)).rows[0].enabled]) === "[true,true]", accounts = async (id) => sent(mini, id).map(accountIn);
    //  sang 의 ChatGPT 는 이미 워크스페이스 계정이고, «조사» 에도 할당한다. 기본 에이전트(리브)에 할당한 것은 없다.
    await inT(() => store.assignAccount(itemsPool, acct("sang", "openai"), { agentKey: "scout", owner: "sang", ref: null }));
    const a = await duty(), first = sent(mini, a.t.id), b = await end(mini, a.t, LIMIT); await tick(); const c = await task(a.t.id);
    chk("X1 ★ 셀프호스팅의 정리 업무도 한도로 시작하지 못하면 닫지 않고 같은 컴퓨터에서 다음 계정으로 다시 돈다", a.t.exec_profile === "context" && J(first[0]) === "{}" && b.status === "queued" && c.status === "running" && c.node_id === "mini" && c.ai_account === "login:openai:sang", { a: a.t, b, c });
    chk("X2 ★ 업무를 맡은 에이전트에 할당된 계정이 먼저다 — 기본 에이전트의 것이 아니다", c.agent_key === "scout" && c.result.account_from === "assigned", c);
    const d = await end(mini, c, OK); chk("X1' 잘 끝나면 업무와 증류기는 그대로 켜져 있다", d.status === "done" && (await on()) && (await cronOf("distill")).last_status === "ok", d);
    const e = await duty({ agentKey: null }); await end(mini, e.t, LIMIT); await tick(); const f = await task(e.t.id); chk("X3 맡은 에이전트가 없으면 기본 에이전트의 것을 본다", f.agent_key === null && f.ai_account === "login:openai:sang" && f.result.account_from === "workspace", f); await end(mini, f, OK);
    const g = await inT(() => tasks.createTask({ requester: "sang", prompt: "p", harness: "codex", nodePref: "mini", execProfile: "context", aiAccount: "login:openai:sang", agentKey: "scout" })), h = await inT(() => sched.tryAssignNow(g));
    chk("X5 ★ 접수할 때 계정을 고른 정리 업무는 샌드박스가 없으면 기다린다 — 구성원의 컴퓨터로 나가지 않는다", h.assigned === false && /샌드박스를 기다리는 중/.test(h.reason) && sent(mini, g.id).length === 0, h); await inT(() => tasks.markCanceled(g.id));
    const i = await duty(); await end(mini, i.t, LIMIT); await tick(); const j = await task(i.t.id); mini.ws.terminate(); await until(async () => { await tick(); return (await task(i.t.id)).status !== "running" || !!(await task(i.t.id)).node_lost_at; });
    await sql(`UPDATE org_task SET node_lost_at = now() - interval '1 hour' WHERE id=$1`, [i.t.id]); await tick(); const k = await task(i.t.id); await join(mini); await tick(); const l = await task(i.t.id);
    chk("X7 ★ 이어 간 판이 돌던 컴퓨터를 잃으면 첫 자격부터 다시다 — 고른 계정이 남아 샌드박스를 기다리는 줄에 갇히지 않는다", j.ai_account === "login:openai:sang" && k.status === "queued" && k.ai_account === null && !k.result.account_moves && l.status === "running" && J((await accounts(i.t.id)).at(-1)) === "null", { j, k, l }); await end(mini, l, OK);
    //  정해 둔 사람의 로그인이 한도다.
    await drop(); await block(acct("sang", "openai"), { limitedUntil: Date.now() + 2 * H, refusedAt: null }); const m = await duty(), n = await end(mini, m.t, LIMIT), o = await duty({ nodePref: null });
    chk("X8' ★ 이을 계정이 없으면 종전처럼 실패로 닫고, 풀릴 때까지 쉰다", n.status === "failed" && /이어서 쓸/.test(n.error ?? "") && (await on()) && /한도 소진/.test(o.summary.skipped ?? "") && !o.t, { n, o: o.summary });
    await block(acct("sang", "openai"), null); const z = await duty({ nodePref: null });
    chk("X8'' ★ 중앙이 위탁을 받지 않는 설치면 이을 계정이 있어도 중앙에 정하지 않는다 — 받을 곳이 없어 차례마다 실패로 끝난다. 종전처럼 쉰다", !z.t && /한도 소진/.test(z.summary.skipped ?? ""), z);
    //  중앙의 한 자리를 채워 둔다 — 어디에 정해 두는지만 보고, 진짜 세션은 뜨지 않는다.
    const busy = (await sql(`INSERT INTO org_task(requester, prompt, harness, status, node_id, started_at) VALUES ('sang', 'x', 'codex', 'running', 'central', now()) RETURNING id`)).rows[0].id;
    process.env.LIVELY_CENTRAL_TASK_CAP = "1"; const p = await duty({ nodePref: null }); process.env.LIVELY_CENTRAL_TASK_CAP = "0"; await sql(`DELETE FROM org_task WHERE id=$1`, [busy]);
    chk("X8 ★ 이을 계정이 생기면 쉬지 않고 낸다 — 컴퓨터를 정하지 않은 업무는 그 계정을 쓸 수 있는 중앙에 정해 둔다", p.t?.node_pref === "central" && p.t.agent_key === "scout", p); await inT(() => tasks.markCanceled(p.t.id));
    const q = await duty(); chk("X9 컴퓨터를 정한 업무는 그 컴퓨터로 낸다", q.t?.node_pref === "mini" && q.t.status === "running", q); await end(mini, q.t, OK);
    //  로그인이 풀렸고 이을 계정도 없다 — 종전처럼 끄고 알린다.
    await drop(); await free(); await block(acct("sang", "openai"), { limitedUntil: null, refusedAt: Date.now() }); const n0 = await notes("sang"), r = await duty(), s = await end(mini, r.t, NOT_IN); await until(async () => !(await on()), 4_000);
    chk("X10 ★ 로그인이 풀렸고 이을 계정이 없으면 종전처럼 그 사람의 증류기를 끄고 알린다", s.status === "failed" && !(await on()) && (await notes("sang")) === n0 + 1, { s, notes: await notes("sang") - n0 });
    await free(); await sql(`DELETE FROM org_ai_account_agent WHERE agent_key='scout' AND account_id='sang'`); await sql(`UPDATE org_cron SET enabled=true`); }

  // ── R 직접 설치한 라이블리의 중앙 — 실은 토큰 없이 돈 첫 판은 그 사람의 중앙 로그인으로 돈 것이다 ──
  { const { nextAccount } = await at("ai-accounts/delegate-live.js"), { osUsername } = await at("terminal/terminal-isolation.js"), { centralLoginDone } = await at("org/credentials/headless-choice.js"), seat = osUsername("hana");
    await inT(() => upsertMember({ id: "hana", display_name: "hana", state: "active", identities: [{ system: "lvly_account", external_id: "deleg-hana" }], scopes: ["items", "context", "memory"] }, "pgt")); const hanas = await computer("hanas", "hana"); await sql(`DELETE FROM org_ai_account`);
    const home = (rel, v) => relay.put(seat, rel, v && J(v)), CL = ".claude/.credentials.json", CX = ".codex/auth.json", claude = (n) => ({ claudeAiOauth: { accessToken: tok(n), refreshToken: "rt", expiresAt: Date.now() + 8 * H, scopes: ["user:inference"] } });
    const next = (harness, first, node = null) => { logins.forget("hana"); return inT(() => nextAccount({ requester: "hana", requester_session: "cron:distill#a", harness, timeout_sec: 3600, agent_key: null }, node, { first, waitMs: 20_000 })); }, who = (n) => [n.state, accountIn(n.env)];
    relay.on();
    try {
      relay.put(seat, CX, chatgpt("acct-hana")); const a = await next("codex"), b = await next("codex", undefined, "hanas");
      chk("R1 ★ Codex 의 첫 판은 중앙 로그인으로 돈 것이다 — 그 로그인을 다음 계정으로 세지 않는다", a.state === "none", a);
      chk("R5 그 사람의 컴퓨터에서 막혔으면 중앙 로그인은 다른 로그인이다 — 그것으로 잇는다", J(who(b)) === J(["ready", "acct-hana"]), b);
      home(CL, claude(7)); const c = await next("claude"); chk("R2 ★ 맡겨 둔 토큰이 없는 Claude 도 같다", c.state === "none", c);
      await claudeIn("hana", 6);
      // 수동으로 연결한 Claude 로그인은 저장 시각을 쓴다. 시험에서는 그 시각을 중앙 로그인보다 앞에 둔다.
      const issuedAt = new Date(Date.now() - H).toISOString();
      const stored = await sql(
        "UPDATE member_secret SET updated_at=$1 WHERE owner=$2 AND kind='claude_setup_token' AND scope_key=''",
        [issuedAt, memberOwner("hana")],
      );
      if (stored.rowCount !== 1) throw new Error("R3의 이전 로그인 저장 시각을 정하지 못했습니다");
      await inT(() => centralLoginDone("hana", "claude"));
      const d = who(await next("claude", { CLAUDE_CODE_OAUTH_TOKEN: tok(6) }));
      chk("R3 ★ 첫 판이 맡겨 둔 토큰으로 돌았고 그 뒤에 중앙에 새로 로그인했으면 중앙 로그인으로 잇는다", J(d) === J(["ready", "77"]), d);
      await inT(() => setMemberSecret(memberOwner("hana"), "codex_auth_json", "", { secret: chatgpt("acct-hana2"), meta: { issued_at: new Date(Date.now() + 60_000).toISOString() } }, "pgt")); const e = await next("codex");
      chk("R4 중앙보다 나중에 따로 연결한 ChatGPT 가 있으면 그것으로 잇는다", J(who(e)) === J(["ready", "acct-hana2"]), e);
    } finally { relay.off(); hanas.ws.terminate(); } }

  // ── 상한 ──
  { const a = await give({ by: "sang" }); await sql(`UPDATE org_task SET result = $2::jsonb WHERE id=$1`, [a.id, J({ account_moves: Array.from({ length: 4 }, () => ({ code: "limit", until: null, said: "x" })) })]); const b = await end(mini, a, LIMIT);
    chk("M12 네 번 넘어간 위탁은 더 넘어가지 않는다", b.status === "failed" && b.result.account_moves.length === 4, b); }

  // ── L 로그를 따라 읽는 쪽 ──
  { const logs = delegateCapabilities.find((c) => c.name === "delegate_logs"), read = async (t) => { const r = await inT(() => logs.handler({ id: Number(t.id), from: 0 }, { userId: "sang", scopes: [] })); return [r.status, r.done, r.exit]; };
    const a = await give({ by: "sang" }), row = await task(a.id); mini.tail = { chunk: "x", next: 1, done: true, exit: 1 };
    chk("L1 ★ 판이 실패로 끝났지만 위탁이 아직 닫히지 않았으면 끝났다고 하지 않는다 — 이어 갈 수 있다", J(await read(row)) === J(["running", false, null]), await read(row));
    mini.tail = { chunk: "x", next: 1, done: true, exit: 0 }; chk("L2 잘 끝난 판은 곧바로 끝났다고 한다", J(await read(row)) === J(["running", true, 0]), await read(row));
    mini.tail = { chunk: "x", next: 1, done: true, exit: 1 }; const f = await end(mini, a, { summary: "빌드 실패", metrics: M(2) }); chk("L3 위탁이 실패로 닫혔으면 끝났다고 한다", J(await read(f)) === J(["failed", true, 1]), await read(f));
    const h = await give({ by: "sang" }), old1 = await task(h.id); mini.onTail = async () => { mini.onTail = null; await end(mini, h, LIMIT); }; mini.tail = { chunk: "x", next: 1, done: true, exit: 1 }; const v = await read(old1);
    chk("L1' ★ 로그를 읽는 사이 이미 다음 계정으로 넘어갔어도 끝났다고 하지 않는다", J(v) === J(["running", false, null]) && (await task(h.id)).status === "queued", v); await tick(); await end(mini, await task(h.id), OK);
    const g = await give({ by: "sang", harness: "grok" }); chk("L4 이어 갈 수 없는 위탁은 종전 그대로다", J(await read(await task(g.id))) === J(["running", true, 1]), await read(await task(g.id))); }
  for (const n of [mini, old, kims]) n.ws.terminate(); await new Promise((ok) => server.close(ok));
});
relay.end(); fs.rmSync(TMP, { recursive: true, force: true });
