// 위탁이 계정 탓에 끝났을 때 다음 AI 계정으로 이어 가는 길 — 접수 · 배정 · 종결 · 로그를 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/ai-accounts/delegate.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 구성원의 컴퓨터(노드)뿐이다. 무엇을 받았는지 적어 두고, 시험이 정한 글로 판을 끝낸다.
//  이게 틀리면: 한도가 찬 로그인 하나 때문에 위탁이 계속 실패하거나, 이미 일을 한 위탁이 되풀이되거나, 남의 토큰이 다른 사람의 컴퓨터로 나가거나, 고친 적 없는 정기 작업이 꺼진다.
//  언제 · 누구에게 넘어가는지의 규칙 자체는 delegate.test.ts 가 본다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../../scripts/test-apps-root.mjs";
import { flowTest, J, until } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";
import { fakeRelay } from "../terminal/test-relay.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "deleg-"));
// 중앙 슬롯 비교는 아래 기본 하네스로 한다. 실제 컴퓨터의 AI 프로그램을 기동하지 않는다.
process.env.LIVELY_HARNESS_BIN_DIR = TMP;
process.env.LIVELY_DELEGATE_AGENT_RUNS = "0";   // 스케줄러가 직접 띄우는 옛 길의 시험이다 — 새 길은 agent-runtime/delegated-*.pg-test.mjs 가 본다(#6830)
//  중앙 tmux 자리는 0 — 진짜 세션이 뜨지 않게 한다. 샌드박스는 없다(위탁은 어차피 구성원의 컴퓨터로 간다).
Object.assign(process.env, { PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_MEMBER_TASK_CAP: "4", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles"), LIVELY_TASK_OFFLINE_GRACE_MS: "3000", LIVELY_TASK_SANDBOX: "off" });
const relay = fakeRelay();

await flowTest("deleg", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), store = await at("ai-accounts/store.js"), manage = await at("ai-accounts/manage.js"), { logins } = await at("ai-accounts/logins.js");
  const { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), sched = await at("node/task-scheduler.js"), tasks = await at("node/task-store.js"), { schedulableRemotes } = await at("node/registry.js");
  const { setMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js");
  const { delegateCapabilities } = await at("capabilities/delegate.js"), { connectDefaultAgent } = await at("agent-runtime/live.js"), { readLimits } = await at("org/credentials/headless-choice.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  connectDefaultAgent(async () => "liv"); sched.armTaskDoneHook();

  const H = 3_600_000, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, acct = (id, provider = "anthropic") => ({ kind: "login", provider, id }), jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`;
  const chatgpt = (a, sec = 9 * 86400) => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + sec, a }), refresh_token: `rt-${a}` }, last_refresh: "2026-12-01T00:00:00Z" });
  const claudeIn = (id, n) => inT(() => setMemberSecret(memberOwner(id), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), codexIn = (id, file) => inT(() => setMemberSecret(memberOwner(id), "codex_auth_json", "", { secret: file, meta: {} }, "pgt"));
  const blockOf = (a) => inT(() => store.blockOf(a)), block = (a, b) => inT(() => store.setBlock(a, b)), sql = (s, p = []) => inT(() => itemsPool.query(s, p)), task = async (id) => (await sql(`SELECT * FROM org_task WHERE id=$1`, [id])).rows[0];
  const cronOf = async (id) => (await sql(`SELECT enabled, last_status, last_summary FROM org_cron WHERE id=$1`, [id])).rows[0], tick = () => inT(() => sched.tickTasksAllTenants());
  // 위탁 행을 닫은 뒤 정기 작업에 결과를 적는다. 이 위탁의 결과를 확인한 판만 반환한다.
  const cronOutcome = async (id, taskId) => {
    let row;
    const recorded = await until(async () => {
      row = await cronOf(id);
      const summary = row?.last_summary;
      return summary?.task_id != null && String(summary.task_id) === String(taskId) && summary.task_status != null;
    });
    if (!recorded) {
      const summary = row?.last_summary;
      throw new Error(`정기 작업 ${id}에 위탁 ${taskId}의 결과가 기록되지 않았다 (마지막 위탁 ${summary?.task_id ?? "없음"}, 상태 ${summary?.task_status ?? "없음"})`);
    }
    return row;
  };

  await inT(async () => {
    const scopes = ["items", "context", "memory"], admin = [...scopes, "admin", "runtime"];
    for (const [id, s] of [["won", admin], ["sang", admin], ["kim", scopes], ["new", scopes]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: `deleg-${id}` }], scopes: s }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('liv', '리브', 'won', 'won', 'working'), ('scout', '조사', 'won', 'won', 'working')`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('keeper', 'k', 'agent_headless', '{}', 86400, true), ('keeper2', 'k2', 'agent_headless', '{}', 86400, true)`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });
  });

  // ── 가짜 컴퓨터 ──
  const { add: computer, join, runs, close, OPS } = await fakeComputers({ at, inT, T1 });
  const mini = await computer("mini", "sang"), old = await computer("old", "sang", OPS), kims = await computer("kims", "kim"), win = await computer("win", "sang", OPS, "win32");
  /** 그 위탁으로 받은 판들 — 실은 자격만. */
  const sent = (n, id) => runs(n, id).map((r) => r.env ?? {}), killed = (n) => n.got.filter((m) => m.op === "kill").map((m) => m.args.id);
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
    const y = await end(win, await give({ by: "sang", node: "win" }), LIMIT);
    chk("F11⁗ ★ 윈도우는 업데이트해도 받지 못한다 — 보내지 않고, 업데이트하라고 하지 않는다", y.status === "failed" && sent(win, y.id).length === 1 && /윈도우/.test(y.error) && !/업데이트/.test(y.error), y.error);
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

  // ── F12 계정 탓이 아니다 ──
  { const b = await end(mini, await give({ by: "sang" }), { summary: "빌드가 깨졌다", error: "exit 2" }), c = await end(mini, await give({ by: "sang" }), { summary: undefined, error: "시간 초과(3600s)", metrics: undefined });
    chk("F12 ★ 계정 탓이 아닌 실패는 종전처럼 실패다", [b, c].every((x) => x.status === "failed" && !x.result.account_moves && !/이어서 쓸/.test(x.error ?? "")), [b, c]);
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
  { await drop(); await free(); const a = await cron(); const b = await end(mini, a.t, LIMIT); await tick(); const c = await task(a.t.id), d = await end(mini, c, OK), k = await cronOutcome("keeper", d.id), l = await inT(() => readLimits("sang", false));
    chk("F2‴ ★ 정기 작업의 위탁도 이어 간다 — 작업에는 마지막 결과 하나만 적힌다", b.status === "queued" && c.ai_account === "login:openai:sang" && c.result.account_from === "workspace" && d.status === "done" && k.enabled === true && k.last_status === "ok" && k.last_summary.task_status === "done", { c, k });
    chk("F17 ★ 이어서 끝난 위탁은 시킨 사람의 한도 실패로 세지 않는다", !l.codex.hold, l);
    const r = await cron({ job: "keeper2" }); await end(mini, r.t, NOT_IN); await tick(); const s = await task(r.t.id), k2 = await cronOf("keeper2"), done = await end(mini, s, OK);
    chk("F14 ★ 컴퓨터의 로그인이 풀려 넘어간 것으로는 정기 작업을 끄지 않는다", s.ai_account === "login:openai:sang" && k2.enabled === true && done.status === "done", { s, k2 }); }
  { await block(acct("sang", "openai"), { limitedUntil: Date.now() + 2 * H, refusedAt: null }); const a = await cron(), b = await end(mini, a.t, LIMIT), n = (await sql(`SELECT count(*)::int AS n FROM org_task`)).rows[0].n, c = await cron(), l = await inT(() => readLimits("sang", false));
    chk("F13 ★ 이어 갈 계정이 없으면 종전처럼 실패로 닫고, 풀릴 때까지 새로 내지 않는다", b.status === "failed" && l.codex.hold === true && /한도 소진/.test(c.summary.skipped ?? "") && (await sql(`SELECT count(*)::int AS n FROM org_task`)).rows[0].n === n, { b, c });
    await block(acct("sang", "openai"), null); const f = await cron({ nodePref: null });
    chk("F13‴ 어느 컴퓨터로 갈지 정하지 않은 작업은 이을 계정이 있어도 종전처럼 쉰다", /한도 소진/.test(f.summary.skipped ?? ""), f.summary); const d = await cron();
    chk("F13' ★ 이어 갈 계정이 생기면 그 컴퓨터의 로그인이 아직 막혀 있어도 새로 낸다", d.t?.status === "running", d); await end(mini, d.t, LIMIT); await tick(); const e = await task(d.t.id); chk("F13'' 그 위탁은 다음 계정으로 이어진다", e.ai_account === "login:openai:sang", e); await end(mini, e, OK);
    //  이어 갈 계정의 로그인이 두 시간 뒤에 끝난다. 한 시간짜리 작업은 이을 수 있고 여섯 시간짜리는 그럴 수 없다.
    { await drop(); await free(); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); await end(mini, (await cron()).t, LIMIT); await block(acct("sang", "openai"), null); await codexIn("sang", chatgpt("acct-sang", 2 * 3600));
      const long = await cron({ timeoutSec: 6 * 3600 }), short = await cron({ timeoutSec: 3600 }); await codexIn("sang", chatgpt("acct-sang")); if (short.t) await inT(() => tasks.markCanceled(short.t.id)); const fine = await cron({ timeoutSec: 6 * 3600 });
      chk("F13⁗ ★ 이을 계정이 있는지는 그 작업의 시간 상한으로 본다 — 도중에 로그인이 끝날 계정을 믿고 새로 내지 않는다", !long.t && /한도 소진/.test(long.summary.skipped ?? "") && short.t?.status === "running" && short.t.timeout_sec === 3600 && fine.t?.timeout_sec === 21_600, { long: long.summary, short, fine }); await free(); }
    //  sang 이 하나 더 연결한 ChatGPT 를 «조사» 에만 할당한다 — 그 에이전트가 맡은 정기 작업만 이 계정으로 이어진다.
    const MORE = acct("own-codex-000000000000000b", "openai"); await codexIn(MORE.id, chatgpt("acct-more")); await inT(() => store.putAccount(itemsPool, MORE, { owner: "sang" })); await inT(() => store.assignAccount(itemsPool, MORE, { agentKey: "scout", owner: "sang", ref: null }));
    await drop(); await free(); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); await end(mini, (await cron()).t, LIMIT);
    const s1 = await cron(), s2 = await cron({ agentKey: "scout" }), s2e = s2.t && await end(mini, s2.t, LIMIT); await tick(); const s3 = s2.t && await task(s2.t.id);
    chk("H9 ★ 정기 작업에 정해 둔 에이전트에 할당된 계정이 있으면 쉬지 않고 그 계정으로 이어 간다 — 기본 에이전트가 맡은 작업은 그 계정을 쓰지 못해 쉰다", /한도 소진/.test(s1.summary.skipped ?? "") && s2.t?.agent_key === "scout" && s2e.status === "queued" && s3.ai_account === `login:openai:${MORE.id}` && accountIn(sent(mini, s3.id)[1]) === "acct-more" && s3.result.account_from === "assigned", { s1: s1.summary, s2: s2.summary, s3 });
    if (s3?.status === "running") await end(mini, s3, OK); await inT(async () => { await store.unassignAccount(itemsPool, MORE, "scout"); await store.dropAccount(itemsPool, MORE); });
    await block(acct("sang", "openai"), { limitedUntil: null, refusedAt: Date.now() }); await drop(); const g = await cron({ job: "keeper2" }); await end(mini, g.t, NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000); const k = await cronOf("keeper2");
    chk("F4'' ★ 로그인이 풀렸고 이어 갈 계정도 없으면 종전처럼 정기 작업을 멈춘다", k.enabled === false, k); await free(); }
  { const on = async () => { await drop(); await free(); await sql(`UPDATE org_cron SET enabled=true`); };
    await on(); const a = await cron({ job: "keeper2" }); await end(mini, a.t, NOT_IN); await tick(); const b = await end(mini, await task(a.t.id), NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000); const k = await cronOf("keeper2");
    chk("G1 ★ 로그인이 풀려 넘어갔는데 다음 계정도 거절되고 더 이을 곳이 없으면 종전처럼 정기 작업을 멈춘다", b.status === "failed" && b.result.account_moves.length === 1 && sent(mini, a.t.id).length === 2 && k.enabled === false, { b, k });
    await on(); const c = await cron(); await end(mini, c.t, LIMIT); await tick(); const d = await end(mini, await task(c.t.id), NOT_IN); await new Promise((r) => setTimeout(r, 800)); const l = await cronOf("keeper");
    chk("G2 ★ 첫 판이 한도였으면 다음 계정이 거절돼도 멈추지 않는다 — 첫 로그인은 살아 있어 한도가 풀리면 다시 돈다", d.status === "failed" && d.result.account_moves[0].code === "limit" && sent(mini, c.t.id).length === 2 && l.enabled === true, { d, l });
    await on(); const p = await cron({ job: "keeper2" }); await end(mini, p.t, NOT_IN); await tick(); const q = await end(mini, await task(p.t.id), { ...NOT_IN, metrics: M(2) }); await new Promise((r) => setTimeout(r, 800)); const m = await cronOf("keeper2");
    chk("G4 ★ 이어 간 계정이 일을 하다가 끝났고 하네스가 계정 탓이라고 하지 않았으면 정기 작업을 멈추지 않는다", q.status === "failed" && q.result.account_moves.length === 1 && sent(mini, p.t.id).length === 2 && m.enabled === true, { q, m });
    await on(); const e = await cron({ harness: "claude" }), f = await end(mini, e.t, CL_LIMIT), g = await cron({ harness: "claude" });
    chk("G3 ★ 맡겨 둔 Claude 토큰이 한도면 풀릴 때까지 쉰다 — 같은 토큰을 든 계정을 이을 계정으로 치지 않는다", accountIn(sent(mini, e.t.id)[0]) === "22" && f.status === "failed" && /한도 소진/.test(g.summary.skipped ?? ""), { f: f.status, g: g.summary }); await on(); }

  // ── N 일을 하다 끊긴 판 — 새 대화로 이어 간다 ──
  { await drop(); await free(); await sql(`UPDATE org_cron SET enabled=true`);
    const T = (n) => `0199f0e1-aaaa-7bbb-8ccc-00000000000${n}`, lines = (...x) => x.map((v) => J(v)).join("\n") + "\n", FULL = "You've hit your usage limit. Try again at Dec 27th, 2099 2:26 PM.", CUT = "unexpected status 401 Unauthorized: Your authentication token has been invalidated";
    /** Codex 가 그 컴퓨터에 남긴 기록 — 대화 번호 · AI 의 말 · 끝내며 한 말. */
    const codexLog = (id, why, said = "커밋까지 했습니다") => lines({ type: "thread.started", thread_id: id }, { type: "item.completed", item: { type: "agent_message", text: said } }, ...(why ? [{ type: "turn.failed", error: { message: why } }] : []));
    const claudeLog = (id, why, over = {}) => lines({ type: "system", subtype: "init", session_id: id }, { type: "assistant", session_id: id, message: { content: [{ type: "text", text: "커밋까지 했습니다" }] } }, { type: "result", is_error: true, session_id: id, result: why, ...over });
    const prompts = (n, id) => runs(n, id).map((r) => r.prompt), WORK = { summary: "커밋까지 했습니다", metrics: M(3) }, NOTE = /앞에서 이 일을 하던 대화가/;
    const start = (o = {}) => give({ by: "sang", prompt: "보고서를 써서 올려", ...o });
    // 새 웍스에서 중도 교체와 시작 전 교체를 별개로 확인한다. 원문과 이을 때만 붙이는 안내를 구분한다.
    const {defaultGuide}=await at("agent-runtime/guidance.js"), guide=defaultGuide(true);
    const prefix="## 공통 안내\n"+guide.common+"\n\n## 이번 실행 안내\n"+guide.purposes.delegate+"\n\n";
    for (const midway of [false,true]) {
      mini.log = midway ? codexLog(T(0),FULL) : undefined;
      const first=await start();
      await end(mini,first,midway ? {...LIMIT,metrics:M(3)} : LIMIT);
      await tick();
      const next=await task(first.id), [initial,again=""]=prompts(mini,first.id);
      const original="보고서를 써서 올려";
      chk("N0 새 웍스에서 "+(midway?"일하던":"시작 전")+" 계정을 바꿔도 공통·위탁 안내와 원문이 한 번만 온다",
        initial===prefix+original && next.status==="running" && next.prompt===original && again.startsWith(prefix) &&
        again.split(guide.common).length===2 && again.split(guide.purposes.delegate).length===2 &&
        again.endsWith("\n\n"+original) && again.split(original).length===2 && NOTE.test(again)===midway &&
        (midway ? again.includes(T(0)) : again===initial), {initial,again});
      await end(mini,next,OK); await drop(); await free();
    }
    // 기존 사용자가 작성한 지시를 그대로 전달하고, 이어 갈 때의 문구와 순서도 종전대로 확인한다.
    await sql("UPDATE org_runtime_config SET use_run_guide=false WHERE id=1");

    mini.log = codexLog(T(1), FULL); const a = await start(), b = await end(mini, a, { ...LIMIT, metrics: M(3) }); await tick(); const c = await task(a.id), [p1, p2 = ""] = prompts(mini, a.id), mv = b.result.account_moves?.[0] ?? {};
    chk("N1 ★ 도구를 쓴 뒤 한도로 끊겼으면 같은 컴퓨터에서 다음 계정으로 이어 간다", b.status === "queued" && mv.code === "limit" && mv.midway === true && mv.conversation === T(1) && c.status === "running" && c.node_id === "mini" && c.ai_account === "login:openai:sang" && accountIn(sent(mini, a.id)[1]) === "acct-sang", { b, c });
    chk("N1' ★ 이어 가는 판은 어디까지 됐는지 먼저 확인하라는 안내와 앞 대화의 기록 자리를 받고, 그 뒤에 받은 지시 전문이 온다", p1 === "보고서를 써서 올려" && NOTE.test(p2) && p2.includes("한도가 차서") && p2.includes(`/.codex/sessions/*/*/*/rollout-*-${T(1)}.jsonl`) && p2.endsWith("\n보고서를 써서 올려"), p2);
    chk("N1'' ★ 행에는 받은 지시만 남는다", c.prompt === "보고서를 써서 올려", c.prompt); const d = await end(mini, c, OK); chk("N1‴ 끝나면 위탁이 끝난다", d.status === "done" && d.result.account_moves.length === 1, d);

    //  Codex 의 요약은 AI 의 말이다 — 끊긴 까닭은 그 컴퓨터의 기록에만 있다.
    mini.log = codexLog(T(2), CUT); const e = await start(), f = await end(mini, e, WORK); await tick(); const g = await task(e.id);
    chk("N2 ★ 일을 하다 로그인이 끊겼으면 하네스가 끝내며 한 말을 그 컴퓨터에서 읽어 잇는다", f.status === "queued" && f.result.account_moves[0].code === "login" && f.result.account_moves[0].midway === true && /401/.test(f.result.account_moves[0].said) && g.ai_account === "login:openai:sang" && /로그인이 끊겨서/.test(prompts(mini, e.id)[1]), { f, g });
    //  이어 간 계정의 토큰이 도중에 끊겼다(중앙이 새 토큰을 받으면 앞 토큰은 그 자리에서 끊긴다).
    mini.log = codexLog(T(3), CUT); const h = await end(mini, g, { ...WORK, error: CUT }), k = await blockOf(acct("sang", "openai")); await tick(); const l = await task(e.id), p3 = prompts(mini, e.id)[2] ?? "";
    chk("N3 ★ 고른 계정이 일을 하다 거절됐으면 그 계정에 «풀렸다»고 적지 않고, 새 토큰으로 그 계정부터 다시 고른다", h.status === "queued" && k.refusedAt === null && l.status === "running" && l.ai_account === "login:openai:sang" && l.result.account_moves.length === 2, { h, k, l });
    chk("N3' ★ 두 번 끊겼으면 두 대화를 모두 알려 준다", p3.includes(T(2)) && p3.includes(T(3)) && p3.endsWith("\n보고서를 써서 올려") && p3.split("앞에서 이 일을 하던 대화가").length === 2, p3);
    mini.log = undefined; const m = await end(mini, l, NOT_IN), n = await blockOf(acct("sang", "openai"));
    chk("N4 ★ 새 토큰으로도 곧바로 거절되면 그때 적고, 이을 계정이 없으면 닫는다", n.refusedAt !== null && m.status === "failed" && /로그인이 풀렸고/.test(m.error), { m, n }); await free();

    mini.log = codexLog(T(4), FULL); const o = await start(); await end(mini, o, { ...LIMIT, metrics: M(2) }); await tick(); const q = await end(mini, await task(o.id), { ...LIMIT, metrics: M(2) }), r = await blockOf(acct("sang", "openai"));
    chk("N5 ★ 이어 간 계정도 일을 하다 한도에 닿았으면 풀리는 때를 적고, 더 이을 계정이 없으면 까닭과 함께 닫는다", r.limitedUntil !== null && q.status === "failed" && q.result.account_moves.length === 1 && /한도가 찼고, 이어서 쓸 다른 AI 계정이 없습니다/.test(q.error), { q, r }); await free();

    //  계정 탓이 아니다 — 셋 다 «401» 이 어딘가에 적혀 있다.
    const MCP = { error: "ERROR rmcp: authentication required; sign in to the MCP server (401 Unauthorized)" };
    mini.log = codexLog(T(5), "stream disconnected before completion"); const s1 = await end(mini, await start(), { ...WORK, ...MCP });
    mini.log = codexLog(T(5), null, "배포 서버가 authentication_error(401 Unauthorized)를 돌려줘 멈춥니다"); const s2 = await end(mini, await start(), { summary: "배포 서버가 authentication_error(401 Unauthorized)를 돌려줘 멈춥니다", metrics: M(9) });
    mini.log = codexLog(T(5), null) + lines({ type: "error", message: CUT }); const s3 = await end(mini, await start(), WORK);
    chk("N6 ★ 다른 서버의 로그인 오류 · AI 가 쓴 말 · 하네스가 스스로 되살아난 끊김을 계정 탓으로 읽지 않는다 — 끝난 일을 되풀이한다", [s1, s2, s3].every((x) => x.status === "failed" && !x.result.account_moves && !/이어서 쓸/.test(x.error ?? "")), [s1, s2, s3]);

    mini.log = null; const u = await start(), v = await end(mini, u, { ...LIMIT, metrics: M(1) }); await tick(); const p4 = prompts(mini, u.id)[1] ?? "";
    chk("N7 ★ 그 컴퓨터의 기록을 읽지 못해도 요약에 한도라고 적혀 있으면 잇는다 — 대화 번호 없이 폴더를 보고 판단하게 한다", v.status === "queued" && v.result.account_moves[0].midway === true && v.result.account_moves[0].conversation === null && NOTE.test(p4) && /찾지 못했습니다/.test(p4) && !/rollout/.test(p4), { v, p4 }); await end(mini, await task(u.id), OK);
    const w = await end(mini, await start(), { summary: "배포 서버가 authentication_error 로 거절했습니다(401 Unauthorized)", metrics: M(1) }); chk("N7' ★ 기록을 읽지 못했으면 요약에 적힌 로그인 거절은 믿지 않는다", w.status === "failed" && !w.result.account_moves, w);
    mini.log = codexLog(T(6), FULL); const x = await end(mini, await start(), { ...LIMIT, metrics: undefined }); chk("N8 도구를 몇 번 썼는지 모르는 옛 컴퓨터의 판도 일을 한 것으로 보고 이어 간다", x.status === "queued" && x.result.account_moves[0].midway === true && x.result.account_moves[0].conversation === T(6), x); await inT(() => tasks.markCanceled(x.id));
    mini.log = lines({ type: "thread.started", thread_id: T(7) }) + lines({ type: "item.completed", item: { type: "command_execution", aggregated_output: "가".repeat(200) } }).repeat(900) + lines({ type: "turn.failed", error: { message: CUT } });
    const y = await end(mini, await start(), WORK); chk("N9 ★ 기록이 한 번에 읽는 양보다 길어도 앞의 대화 번호와 끝의 까닭을 읽는다", Buffer.byteLength(mini.log) > 512 * 1024 && y.status === "queued" && y.result.account_moves[0].conversation === T(7) && y.result.account_moves[0].code === "login", y.result); await inT(() => tasks.markCanceled(y.id));

    //  시작도 못 한 판 다음에 일을 하다 끊긴 판 · 컴퓨터를 잃은 판.
    mini.log = undefined; const z = await start(); await end(mini, z, LIMIT); await tick(); const plain = prompts(mini, z.id)[1]; mini.log = codexLog(T(8), CUT); await end(mini, await task(z.id), WORK); await tick(); const p5 = prompts(mini, z.id)[2] ?? "";
    chk("N10 ★ 시작도 못 한 판 뒤에는 안내 없이 받은 지시로 처음부터 돌고, 일을 하다 끊긴 뒤에만 안내가 붙는다", plain === "보고서를 써서 올려" && NOTE.test(p5) && p5.split("rollout-").length === 2, { plain, p5 });
    mini.ws.terminate(); await until(async () => { await tick(); return (await task(z.id)).status !== "running" || !!(await task(z.id)).node_lost_at; }); await sql(`UPDATE org_task SET node_lost_at = now() - interval '1 hour' WHERE id=$1`, [z.id]); await tick(); await join(mini); await tick(); const z2 = await task(z.id);
    chk("N11 컴퓨터를 잃어 처음부터 다시 도는 판에는 안내가 없다", z2.status === "running" && !z2.result.account_moves && prompts(mini, z.id).at(-1) === "보고서를 써서 올려", { z2 }); await end(mini, z2, OK);

    //  Claude — 끝내며 한 말은 result 줄이다.
    mini.log = claudeLog(T(9), "Failed to authenticate. API Error: 401 OAuth access token has been revoked."); const c1 = await start({ by: "kim", harness: "claude" }), c2 = await end(mini, c1, { summary: "Failed to authenticate. API Error: 401 OAuth access token has been revoked.", metrics: M(4) }); await tick(); const c3 = await task(c1.id), p6 = prompts(mini, c1.id)[1] ?? "";
    chk("N12 ★ Claude 도 같다 — 앞 대화의 기록은 그 컴퓨터의 Claude 폴더에 있다", c2.status === "queued" && c3.ai_account === "login:anthropic:sang" && p6.includes(`\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/*/${T(9)}.jsonl`), { c2, p6 }); await end(mini, c3, OK);
    mini.log = claudeLog(T(9), "401 Unauthorized 를 고쳤습니다", { is_error: false }); const c4 = await end(mini, await start({ by: "kim", harness: "claude" }), { summary: "401 Unauthorized 를 고쳤습니다", metrics: M(4) }); chk("N12' ★ Claude 가 실패로 끝내지 않았으면 그 글은 AI 의 말이다", c4.status === "failed" && !c4.result.account_moves, c4);
    mini.log = codexLog("$(touch /tmp/x)", FULL); const t1 = await end(mini, await start(), { ...LIMIT, metrics: M(1) }); chk("N13 ★ 번호로 볼 수 없는 글은 대화 번호로 쓰지 않는다 — 하네스가 명령에 그대로 넣는 자리다", t1.result.account_moves?.[0].conversation === null && t1.status === "queued", t1.result); await inT(() => tasks.markCanceled(t1.id));
    { const sid = "box-sang-00000001"; await inT(async () => (await at("v6/record/session-agent.js")).attachSessionAgent(sid, "sang", "scout")); await drop(); await free(); mini.log = codexLog(T(6), FULL);
      const v = await start({ requesterSession: sid, agentKey: "scout" }); await end(mini, v, { ...LIMIT, metrics: M(2) }); await tick(); const w = await task(v.id), [q1 = "", q2 = ""] = prompts(mini, v.id), i = [q2.indexOf("«조사»(scout)"), q2.search(NOTE), q2.lastIndexOf("보고서를 써서 올려")];
      chk("N14 ★ 다음 계정으로 이어 가는 판도 그 에이전트로 일한다 — 에이전트의 글, 이어 가는 안내, 받은 지시의 차례다", /«조사»\(scout\)/.test(q1) && !NOTE.test(q1) && w.status === "running" && w.session_id !== v.session_id && w.agent_key === "scout" && i[0] >= 0 && i[0] < i[1] && i[1] < i[2] && q2.endsWith("\n보고서를 써서 올려"), { i, q2 }); }

    //  Codex 가 시작하자마자 거절됐는데 stderr 에는 까닭이 없다 — 끝내며 한 말이 그 컴퓨터의 기록에만 있다.
    { await drop(); await free(); const BARE = { summary: "", error: "Reading prompt from stdin...", metrics: M(0) }, atOnce = (why) => lines({ type: "thread.started", thread_id: T(1) }, { type: "turn.failed", error: { message: why } });
      mini.log = atOnce(CUT); const a = await start(), b = await end(mini, a, BARE); await tick(); const c = await task(a.id), again = prompts(mini, a.id)[1];
      chk("N15 ★ 시작하자마자 거절된 까닭이 기록에만 있어도 다음 계정으로 잇는다 — 한 일이 없으니 안내 없이 처음부터 돈다", b.status === "queued" && b.result.account_moves[0].code === "login" && !b.result.account_moves[0].midway && /401/.test(b.result.account_moves[0].said) && c.ai_account === "login:openai:sang" && again === "보고서를 써서 올려", { b, c, again });
      const d = await end(mini, c, BARE), e = await blockOf(acct("sang", "openai")); chk("N15' ★ 이어 간 계정이 그렇게 거절되면 그 계정에 적는다 — 적지 않으면 다음 위탁이 또 그 계정을 고른다", e.refusedAt !== null && d.status === "failed" && /로그인이 풀렸고/.test(d.error), { d, e }); await free();
      mini.log = atOnce("stream disconnected before completion"); const f = await end(mini, await start(), BARE); mini.log = null; const g = await end(mini, await start(), BARE);
      chk("N15'' ★ 계정 탓이 아니거나 기록을 읽지 못했으면 종전처럼 닫는다", [f, g].every((x) => x.status === "failed" && !x.result.account_moves), [f, g]);
      mini.log = atOnce(FULL); const h = await end(mini, await start(), BARE); chk("N15‴ ★ 기록에만 적힌 한도도 같다", h.status === "queued" && h.result.account_moves[0].code === "limit" && !h.result.account_moves[0].midway, h);

    await sql("UPDATE org_runtime_config SET use_run_guide=true WHERE id=1");
    //  구독을 쓸 수 없다 — 로그인이 풀린 것과 같은 차례로 잇고, 사람에게는 구독이라고 말한다.
    { const ENDED = "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)", NO_PLUS = "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.";
      await drop(); await free(); mini.log = undefined; const a = await start({ by: "kim", harness: "claude" }), b = await end(mini, a, { summary: ENDED, metrics: M(0) }); await tick(); const c = await task(a.id);
      chk("Q1 ★ 구독이 막혀 시작하지 못한 위탁은 다음 계정으로 잇는다", b.status === "queued" && b.result.account_moves[0].code === "plan" && !b.result.account_moves[0].midway && c.status === "running" && c.ai_account === "login:anthropic:sang", { b, c });
      const d = await end(mini, c, { summary: ENDED, metrics: M(0) }), e = await blockOf(acct("sang")); chk("Q2 ★ 이어 간 계정도 그러면 그 계정에 구독이라고 적고, 더 이을 계정이 없으면 그렇게 적고 닫는다", e.plan === true && e.refusedAt !== null && d.status === "failed" && /구독을 쓸 수 없고, 이어서 쓸 다른 AI 계정이 없습니다/.test(d.error) && !/로그인이 풀렸/.test(d.error), { d, e });
      await drop(); await free(); mini.log = claudeLog(T(9), ENDED); const f = await start({ by: "kim", harness: "claude" }), g = await end(mini, f, { summary: ENDED, metrics: M(4) }); await tick(); const p7 = prompts(mini, f.id)[1] ?? "";
      chk("Q3 ★ 일을 하다 구독이 막혀도 앞 대화의 자리를 알려 주고 잇는다", g.status === "queued" && g.result.account_moves[0].code === "plan" && g.result.account_moves[0].midway === true && NOTE.test(p7) && /구독을 쓸 수 없게 되어/.test(p7) && p7.includes(T(9)), { g, p7 });
      await drop(); await free(); mini.log = atOnce(NO_PLUS); const h = await start(), i = await end(mini, h, BARE); await tick(); const j = await task(h.id);
      chk("Q4 ★ Codex 도 같다 — 까닭이 그 컴퓨터의 기록에만 있어도 읽는다", i.status === "queued" && i.result.account_moves[0].code === "plan" && j.ai_account === "login:openai:sang", { i, j }); await free(); await drop();
      //  위탁에 남는 말은 앞의 300자다 — 까닭은 그 뒤에 있다. 그래도 이름표는 첫 계정의 까닭이어야 한다.
      mini.log = undefined; await sql(`UPDATE org_cron SET enabled=true`); const k = await cron({ job: "keeper2" }); await end(mini, k.t, { error: "warning: ".padEnd(320, "x") + NO_PLUS }); await tick(); const l = await end(mini, await task(k.t.id), NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000);
      const off = (await sql(`SELECT enabled, auto_disabled_reason AS why FROM org_cron WHERE id='keeper2'`)).rows[0];
      chk("Q5 ★ 첫 로그인의 구독이 막혀 넘어갔는데 다음 계정도 거절되고 더 이을 곳이 없으면, 로그인이 풀렸을 때처럼 정기 작업을 멈춘다 — 까닭은 첫 계정의 것이다", l.status === "failed" && l.result.account_moves[0].code === "plan" && !/chatgpt plan/i.test(l.result.account_moves[0].said) && off.enabled === false && /구독을 쓸 수 없음/.test(off.why), { l, off }); await sql(`UPDATE org_cron SET enabled=true`); await free(); await drop(); }
    }
    //  멈춤 알림 — 보는 사람이 없는 정기 작업에만.
    const told = async () => (await sql(`SELECT member_id, title, body FROM org_app_notification ORDER BY id`)).rows, quiet = () => sql(`DELETE FROM org_app_notification`);
    mini.log = undefined; await drop(); await free(); await quiet(); await sql(`UPDATE org_cron SET label='아침 점검' WHERE id='keeper'`); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null });
    await end(mini, await start(), LIMIT); const e1 = await told(); chk("E2 사람이 시킨 위탁이 멈춘 것은 알리지 않는다 — 시킨 쪽이 그 자리에서 까닭을 읽는다", e1.length === 0, e1);
    await drop(); const j1 = await cron(); await end(mini, j1.t, LIMIT); await until(async () => (await told()).length > 0, 4_000); const e2 = await told();
    chk("E1 ★ 정기 작업이 한도로 멈췄고 이을 계정이 없으면 돌리기로 정한 사람에게 까닭과 할 일을 알린다", e2.length === 1 && e2[0].member_id === "sang" && /«아침 점검»/.test(e2[0].body) && /한도가 찼고, 이어서 쓸 다른 AI 계정이 없어요/.test(e2[0].body) && /AI 계정을 추가하면/.test(e2[0].body), e2);
    await drop(); const j2 = await cron(); await end(mini, j2.t, LIMIT); await new Promise((r) => setTimeout(r, 300)); chk("E1' 같은 까닭은 다시 알리지 않는다", (await told()).length === 1, await told());
    await quiet(); await drop(); await free(); const j3 = await cron({ job: "keeper2" }); await end(mini, j3.t, LIMIT); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); await tick(); await until(async () => (await told()).length > 0, 4_000); const e3 = await told();
    chk("E6 ★ 줄에 있는 사이 이을 계정이 없어진 정기 작업도 알린다", (await task(j3.t.id)).result.reason === "account_lost" && e3.length === 1 && /«k2»/.test(e3[0].body), e3);
    await quiet(); await drop(); await free(); const j4 = await cron(); await end(mini, j4.t, LIMIT); await tick(); await end(mini, await task(j4.t.id), NOT_IN); await until(async () => (await told()).length > 0, 4_000); const e4 = await told();
    chk("E4 ★ 첫 판은 한도, 다음 계정은 거절됐고 더 없으면 알린다 — 정기 작업은 켜져 있다", e4.length === 1 && /로그인이 풀렸고/.test(e4[0].body) && (await cronOf("keeper")).enabled === true, e4);
    await quiet(); await drop(); await free(); const j8 = await cron(); await end(mini, j8.t, LIMIT); await tick(); await end(mini, await task(j8.t.id), { error: "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus." }); await until(async () => (await told()).length > 0, 4_000); const e9 = await told();
    chk("E9 ★ 다음 계정의 구독이 막혔고 더 없으면 구독이라고 알린다 — 다시 로그인하라고 하지 않는다", e9.length === 1 && /구독을 쓸 수 없고, 이어서 쓸 다른 AI 계정이 없어요/.test(e9[0].body) && /결제/.test(e9[0].body) && !/로그인/.test(e9[0].body) && (await cronOf("keeper")).enabled === true, e9);
    await quiet(); await drop(); await free(); await end(mini, (await cron()).t, { summary: "빌드 실패", metrics: M(2) }); await new Promise((r) => setTimeout(r, 300)); chk("E7 계정 탓이 아닌 실패는 알리지 않는다", (await told()).length === 0, await told());
    await quiet(); await drop(); const j5 = await cron(); await sql(`UPDATE org_task SET result = $2::jsonb WHERE id=$1`, [j5.t.id, J({ account_moves: Array.from({ length: 4 }, () => ({ code: "limit", until: null, said: "x" })) })]); const e5r = await end(mini, j5.t, LIMIT); await until(async () => (await told()).length > 0, 4_000); const e5 = await told();
    chk("E5 ★ 네 번을 이어 가고도 계정 탓이면 닫고 알린다", e5r.status === "failed" && /이미 4번/.test(e5r.error) && e5.length === 1 && /4번 이어 갔지만/.test(e5[0].body), { e5r, e5 });
    await quiet(); await drop(); await free(); await block(acct("sang", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); const role = (await sql(`SELECT current_user AS r`)).rows[0].r, j6 = (await cron()).t;
    await owner(`REVOKE INSERT ON org_app_notification FROM "${role}"`); const e8 = await end(mini, j6, LIMIT); await new Promise((r) => setTimeout(r, 300)); await owner(`GRANT INSERT ON org_app_notification TO "${role}"`); await drop(); const j7 = await cron(), e8b = await end(mini, j7.t, LIMIT); await until(async () => (await told()).length > 0, 4_000);
    chk("E8 ★ 알리다 실패해도 위탁은 까닭과 함께 닫히고, 다음 위탁도 돈다", e8.status === "failed" && /usage limit/.test(e8.result?.summary ?? "") && /이어서 쓸/.test(e8.error ?? "") && e8b.status === "failed" && (await told()).length === 1, { e8, e8b, n: await told() });
    await quiet(); await drop(); await free(); await block(acct("sang", "openai"), { limitedUntil: null, refusedAt: Date.now() }); await end(mini, (await cron({ job: "keeper2" })).t, NOT_IN); await until(async () => !(await cronOf("keeper2")).enabled, 4_000); const e6 = await told();
    chk("E3 ★ 로그인이 풀려 정기 작업을 멈추는 종전 처리가 돌면 따로 알리지 않는다", (await cronOf("keeper2")).enabled === false && !e6.some((x) => /정기 업무가 멈췄어요/.test(x.title)), e6);
    mini.log = undefined; await free(); await drop(); await quiet(); await sql(`UPDATE org_cron SET enabled=true`); }

  // ── X 셀프호스팅의 정리 업무(증류 · 카테고리 붙이기 · 관리기) — 샌드박스가 없어 위탁과 같은 길로 돈다 ──
  { await drop(); await free(); await sql(`UPDATE org_cron SET enabled=true`); await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('distill', 'd', 'distill_sources_headless', '{}', 600, true)`); await sql(`INSERT INTO org_distiller(key, label, enabled) VALUES ('a', 'a', true)`);
    const duty = (o = {}) => cron({ job: "distill", marker: "cron:distill#a", execProfile: "context", agentKey: "scout", ...o }), notes = async (m) => (await sql(`SELECT count(*)::int AS n FROM org_app_notification WHERE member_id=$1`, [m])).rows[0].n;
    const on = async () => J([(await cronOf("distill")).enabled, (await sql(`SELECT enabled FROM org_distiller WHERE key='a'`)).rows[0].enabled]) === "[true,true]", accounts = async (id) => sent(mini, id).map(accountIn);
    //  sang 의 ChatGPT 는 이미 워크스페이스 계정이고, «조사» 에도 할당한다. 기본 에이전트(리브)에 할당한 것은 없다.
    await inT(() => store.assignAccount(itemsPool, acct("sang", "openai"), { agentKey: "scout", owner: "sang", ref: null }));
    const a = await duty(), first = sent(mini, a.t.id), b = await end(mini, a.t, LIMIT); await tick(); const c = await task(a.t.id);
    chk("X1 ★ 셀프호스팅의 정리 업무도 한도로 시작하지 못하면 닫지 않고 같은 컴퓨터에서 다음 계정으로 다시 돈다", a.t.exec_profile === "context" && J(first[0]) === "{}" && b.status === "queued" && c.status === "running" && c.node_id === "mini" && c.ai_account === "login:openai:sang", { a: a.t, b, c });
    chk("X2 ★ 업무를 맡은 에이전트에 할당된 계정이 먼저다 — 기본 에이전트의 것이 아니다", c.agent_key === "scout" && c.result.account_from === "assigned", c);
    const d = await end(mini, c, OK), result = await cronOutcome("distill", d.id);
    chk("X1' 잘 끝나면 업무와 증류기는 그대로 켜져 있다", d.status === "done" && (await on()) && result.last_status === "ok" && result.last_summary.task_status === "done", { d, result });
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
    } finally { relay.off(); } }

  // ── 상한 ──
  { const a = await give({ by: "sang" }); await sql(`UPDATE org_task SET result = $2::jsonb WHERE id=$1`, [a.id, J({ account_moves: Array.from({ length: 4 }, () => ({ code: "limit", until: null, said: "x" })) })]); const b = await end(mini, a, LIMIT);
    chk("M12 네 번 넘어간 위탁은 더 넘어가지 않는다", b.status === "failed" && b.result.account_moves.length === 4, b); }

  // ── C 취소 ──
  { const cancel = delegateCapabilities.find((c) => c.name === "delegate_cancel"), stop = (t) => inT(() => cancel.handler({ id: Number(t.id) }, { userId: "sang", scopes: [] })).catch((e) => e.status), start = () => give({ by: "sang", harness: "grok" });
    const a = await start(); mini.onKill = async () => { mini.onKill = null; mini.ws.send(J({ t: "taskdone", taskId: Number(a.id), ok: false, exit: 143, summary: "", error: "killed", metrics: M(0), sessionId: a.session_id })); await until(async () => (await task(a.id)).status !== "running"); };
    const r = await stop(a), b = await task(a.id); chk("C1 ★ 취소로 멈춘 판이 먼저 끝났다고 알려도 취소는 취소로 남는다", r?.ok === true && b.status === "canceled" && killed(mini).includes(a.session_id), { r, b });
    const c = await start(), was = await inT(() => tasks.getTask(c.id)); await stop(c); await inT(() => sched.finish(was, false, 1, "", "빌드 실패")); const d = await task(c.id);
    chk("C2 ★ 취소한 뒤에 늦게 온 끝은 취소를 덮지 않는다", d.status === "canceled" && d.error === null, d);
    const e = await end(mini, await start(), OK), again = await stop(e), f = await task(e.id); chk("C3 끝난 위탁은 취소되지 않는다 — 결과가 남는다", again === 409 && f.status === "done" && f.result.summary === "끝", { again, f }); }

  // ── L 로그를 따라 읽는 쪽 ──
  { const logs = delegateCapabilities.find((c) => c.name === "delegate_logs"), read = async (t) => { const r = await inT(() => logs.handler({ id: Number(t.id), from: 0 }, { userId: "sang", scopes: [] })); return [r.status, r.done, r.exit]; };
    const a = await give({ by: "sang" }), row = await task(a.id); mini.tail = { chunk: "x", next: 1, done: true, exit: 1 };
    chk("L1 ★ 판이 실패로 끝났지만 위탁이 아직 닫히지 않았으면 끝났다고 하지 않는다 — 이어 갈 수 있다", J(await read(row)) === J(["running", false, null]), await read(row));
    mini.tail = { chunk: "x", next: 1, done: true, exit: 0 }; chk("L2 잘 끝난 판은 곧바로 끝났다고 한다", J(await read(row)) === J(["running", true, 0]), await read(row));
    mini.tail = { chunk: "x", next: 1, done: true, exit: 1 }; const f = await end(mini, a, { summary: "빌드 실패", metrics: M(2) }); chk("L3 위탁이 실패로 닫혔으면 끝났다고 한다", J(await read(f)) === J(["failed", true, 1]), await read(f));
    const h = await give({ by: "sang" }), old1 = await task(h.id); mini.onTail = async () => { mini.onTail = null; await end(mini, h, LIMIT); }; mini.tail = { chunk: "x", next: 1, done: true, exit: 1 }; const v = await read(old1);
    chk("L1' ★ 로그를 읽는 사이 이미 다음 계정으로 넘어갔어도 끝났다고 하지 않는다", J(v) === J(["running", false, null]) && (await task(h.id)).status === "queued", v); await tick(); await end(mini, await task(h.id), OK);
    const g = await give({ by: "sang", harness: "grok" }); chk("L4 이어 갈 수 없는 위탁은 종전 그대로다", J(await read(await task(g.id))) === J(["running", true, 1]), await read(await task(g.id))); }
  await close();
});
relay.end(); fs.rmSync(TMP, { recursive: true, force: true });
