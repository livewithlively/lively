// 정리 업무(증류 · 카테고리 · 관리기)가 AI 계정 목록에서 고른 계정으로 도는 길 — 접수 · 배정 · 종결을 진짜 저장소와 진짜 스케줄러로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/ai-accounts/duty.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 컨테이너를 띄우는 창구(유닉스 소켓) 하나다. 어떤 자격을 받았는지 적어 두고, 시험이 정한 글로 판을 끝낸다.
//  이게 틀리면: 한도가 찬 계정으로 하루 종일 실패를 쌓거나, 남의 계정이 거절됐는데 정기 작업이 꺼지고 엉뚱한 사람에게 «다시 연결하세요» 가 가거나, 갱신된 로그인이 다른 사람의 자리에 들어간다.
//  고르는 규칙 자체는 duty.test.ts 가 본다.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import "../../scripts/test-apps-root.mjs";   // 기본 앱을 깐다 — 실제 앱 폴더를 건드리지 않게 자리를 임시 폴더로
import { flowTest, J } from "../messenger/test-world.mjs";
import { fakeRelay } from "../terminal/test-relay.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "duty-")), BIN = path.join(TMP, "bin"), ROOT = path.join(TMP, "tasks"), SOCK = path.join(TMP, "op.sock");
fs.mkdirSync(BIN); for (const b of ["claude", "codex"]) fs.writeFileSync(path.join(BIN, b), "#!/bin/sh\n", { mode: 0o755 });
//  중앙 tmux 자리를 0 으로 — 샌드박스를 끈 장면에서 진짜 세션이 뜨지 않게 한다.
Object.assign(process.env, { LIVELY_HARNESS_BIN_DIR: BIN, LIVELY_TASK_OP_SOCK: SOCK, LIVELY_TASK_DATA_ROOT: ROOT, PUBLIC_URL: "https://w1.app.lvly.io", LIVELY_CENTRAL_TASK_CAP: "0", LIVELY_PROFILES_ROOT: path.join(TMP, "profiles") });
delete process.env.LIVELY_TASK_SANDBOX;
process.env.LIVELY_DELEGATE_AGENT_RUNS = "0";   // 스케줄러가 직접 띄우는 옛 길의 시험이다 — 새 길은 agent-runtime/delegated-*.pg-test.mjs 가 본다(#6830)
const relay = fakeRelay();

// ── 가짜 창구 ──
const runs = new Map(); let busy = false;
const op = net.createServer({ allowHalfOpen: true }, (c) => {
  const parts = []; c.on("error", () => {}); c.on("data", (d) => parts.push(d));
  c.on("end", () => {
    const all = Buffer.concat(parts), nl = all.indexOf(10), head = JSON.parse(all.subarray(0, nl)), body = all.subarray(nl + 1), say = (o) => c.end(J(o) + "\n");
    if (head.op === "status") return say({ ok: true, load: "loaded", active: "active", result: "success", exec_code: "0", exec_status: "0" });
    if (head.op !== "launch") return say({ ok: true });
    if (busy) return say({ ok: false, code: "busy", error: "자리 없음" });
    let i = head.files.reduce((n, f) => n + f.size, 0); const creds = {};
    for (const f of head.creds) { creds[f.name] = body.subarray(i, i + f.size).toString(); i += f.size; }
    const base = path.join(ROOT, head.slug, `${head.task_id}-a${head.attempt}`), dir = path.join(base, "out"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), J({ nonce: head.nonce })); fs.writeFileSync(path.join(dir, "stream.jsonl"), J({ type: "system" }) + "\n"); fs.writeFileSync(path.join(dir, "stderr.log"), "");
    runs.set(Number(head.task_id), { creds, dir, nonce: head.nonce, harness: head.harness }); say({ ok: true, unit: "u", task_dir: base });
  });
});
await new Promise((ok) => op.listen(SOCK, ok));

await flowTest("duty", async ({ chk, owner, T1, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`), inT = (fn) => withTenant(T1, fn);
  const { itemsPool } = await at("db/client.js"), store = await at("ai-accounts/store.js"), manage = await at("ai-accounts/manage.js"), { logins } = await at("ai-accounts/logins.js");
  const { enqueueHeadlessTask } = await at("scheduler/actions/_headless.js"), { tickTasksAllTenants } = await at("node/task-scheduler.js"), { lastAuthFailureFor } = await at("node/auth-failure-response.js");
  const { setMemberSecret, getMemberSecret, deleteMemberSecret, memberOwner } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js");
  { const { currentTenant } = await at("org/tenant-context.js"); (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }   // 부팅이 하는 배선 — 판은 워크스페이스 이름을 싣는다
  const H = 3_600_000, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, acct = (id, provider = "anthropic") => ({ kind: "login", provider, id });
  const jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`;
  const chatgpt = (a, at = "2026-12-01T00:00:00Z") => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 9 * 86400 }), refresh_token: `rt-${a}-${at}` }, last_refresh: at });
  const claudeIn = (id, n) => inT(() => setMemberSecret(memberOwner(id), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), codexIn = (id, file) => inT(() => setMemberSecret(memberOwner(id), "codex_auth_json", "", { secret: file, meta: {} }, "pgt"));
  const codexOf = async (id) => (await inT(() => getMemberSecret(memberOwner(id), "codex_auth_json", "")))?.secret ?? null;
  const blockOf = (a) => inT(() => store.blockOf(a)), block = (a, b) => inT(() => store.setBlock(a, b)), row = async (sql, p = []) => (await inT(() => itemsPool.query(sql, p))).rows[0];
  const notice = async (m) => (await row(`SELECT body FROM org_app_notification WHERE member_id=$1 ORDER BY created_at DESC LIMIT 1`, [m]))?.body ?? "", count = async () => (await row(`SELECT count(*)::int AS n FROM org_task`)).n, task = (id) => row(`SELECT * FROM org_task WHERE id=$1`, [id]), notices = async (m) => (await row(`SELECT count(*)::int AS n FROM org_app_notification WHERE member_id=$1`, [m])).n;
  /** 정기 작업과 업무가 켜져 있나 — 인증 거절에 이 둘을 끄는 것이 종전 길이다. */
  const on = async () => J([(await row(`SELECT enabled FROM org_cron WHERE id='t-distill'`)).enabled, (await row(`SELECT enabled FROM org_distiller WHERE key='a'`)).enabled]) === "[true,true]";
  const enq = async (o = {}) => { const { lane = "a", ...x } = o, r = await inT(() => enqueueHeadlessTask({ prompt: "p", requester: "won", jobId: "t-distill", marker: `cron:t-distill#${lane}`, execProfile: "context", agentKey: "keeper", ...x })); return { ...r, t: r.summary.task_id && !r.summary.skipped ? await task(r.summary.task_id) : null, run: runs.get(Number(r.summary.task_id)) }; };
  const tick = () => inT(() => tickTasksAllTenants());
  const end = async (t, lines, { ok = false, ret = null } = {}) => {
    const r = runs.get(Number(t.id)); if (ret) fs.writeFileSync(path.join(r.dir, "ret"), ret);
    fs.appendFileSync(path.join(r.dir, "stream.jsonl"), [...lines, { type: "lvly_task_end", nonce: r.nonce, exit_code: "exited", exit_status: ok ? "0" : "1", result: ok ? "success" : "exit-code" }].map((x) => J(x)).join("\n") + "\n");
    await tick(); return task(t.id);
  };
  const claudeSays = (result, is_error = true) => [{ type: "result", is_error, result }], codexFails = (message) => [{ type: "error", message }, { type: "turn.failed", error: { message } }];
  //  사흘 뒤 9시 — 두 회사가 적는 꼴로. Codex 는 시간대를 적지 않는다.
  const day = new Date(Date.now() + 3 * 24 * H); day.setUTCHours(9, 0, 0, 0); const en = (o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(day);
  const CLAUDE_LIMIT = claudeSays(`You've hit your weekly limit · resets ${en({ month: "short", day: "numeric" })}, 9am (UTC)`), CODEX_LIMIT = codexFails(`You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at ${en({ month: "short" })} ${day.getUTCDate()}th, ${day.getUTCFullYear()} 9:00 AM.`);

  await inT(async () => {
    for (const [id, scopes] of [["won", ["items", "context", "memory", "admin", "runtime"]], ["boss", ["items", "context", "memory", "admin", "runtime"]], ["kim", ["items", "context", "memory"]], ["sang", ["items", "context", "memory"]], ["new", ["items", "context", "memory"]], ["sit", ["items", "context", "memory"]], ["sora", ["items", "context", "memory"]]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: `duty-${id}` }], scopes }, "pgt");
    await upsertMember({ id: "gone", display_name: "gone", state: "inactive", identities: [{ system: "lvly_account", external_id: "duty-gone" }], scopes: ["items", "context", "memory"] }, "pgt");
    await upsertMember({ id: "admin", kind: "system", display_name: "운영", state: "active", identities: [{ system: "lvly_account", external_id: "duty-admin" }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('keeper', '지식 정리', 'boss', 'boss', 'working')`);
    await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES ('t-distill', 'd', 'distill_sources_headless', '{}', 600, true)`);
    await itemsPool.query(`INSERT INTO org_distiller(key, label, enabled) VALUES ('a', 'a', true)`);
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });   // 알림을 보내는 앱 — 부팅이 워크스페이스마다 깔아 둔다
  });
  await claudeIn("won", 1); await codexIn("won", chatgpt("acct-won")); await claudeIn("kim", 2); await claudeIn("sang", 3);
  await inT(() => store.assignAccount(itemsPool, acct("kim"), { agentKey: "keeper", owner: "kim", ref: null })); await inT(() => manage.shareAccount("sang", "login:anthropic:sang"));

  // ── 차례대로 넘어간다: 할당된 계정 → 워크스페이스 계정 → 돌리기로 정해 둔 사람의 로그인 ──
  const k = await enq();
  chk("A1 ★ 맡은 에이전트에 할당된 계정부터 — 자료를 읽는 사람(의뢰자)은 그대로고, 위탁에는 고른 계정이 적히고, 요약에는 누구의 것인지 적지 않는다", k.t?.status === "running" && k.t.requester === "won" && k.t.harness === "claude" && k.t.ai_account === "login:anthropic:kim" && k.run?.creds.anthropic === tok(2) && k.summary.account_from === "assigned" && !J(k.summary).includes("login:"), k);
  const again = await enq(); chk("A7 앞의 실행이 도는 중이면 건너뛴다", again.status === "ok" && /진행 중/.test(again.summary.skipped) && (await count()) === 1, again);
  const kx = await end(k.t, claudeSays("Failed to authenticate. API Error: 401 OAuth access token has been revoked.")), b3 = await blockOf(acct("kim"));
  chk("C2 ★ 로그인이 거절되면 그 계정에만 적는다 — 정기 작업도 업무도 끄지 않고, 의뢰자에게 «다시 연결하세요» 를 보내지 않는다", kx.status === "failed" && b3.refusedAt > Date.now() - 60_000 && (await on()) && (await notices("won")) === 0, { b3, r: kx.result });
  chk("D1 ★ 남의 계정이 거절된 것은 의뢰자의 «내 AI 계정» 에 실패로 나오지 않는다", (await inT(() => lastAuthFailureFor("won"))) === null);

  await block(acct("sang"), { limitedUntil: Date.now() - 1000, refusedAt: null });
  const s = await enq(), sx = await end(s.t, claudeSays("지식 3건", false), { ok: true }), b4 = await blockOf(acct("sang"));
  chk("A1' ★ 그다음은 워크스페이스 계정", s.t?.ai_account === "login:anthropic:sang" && s.run?.creds.anthropic === tok(3) && s.summary.account_from === "workspace", s);
  chk("C3 잘 돌면 적힌 막힘을 지운다", sx.status === "done" && b4.limitedUntil === null && b4.refusedAt === null, { sx, b4 });
  const o1 = await enq(), o1x = await end(o1.t, claudeSays("자료에 «You've hit your weekly limit» 라는 글이 있었습니다. ".repeat(20)));
  chk("C4 ★ 계정 탓이 아닌 실패는 적지 않는다 — 긴 요약에 나온 «한도» 는 읽은 자료의 글이다", o1x.status === "failed" && (await blockOf(acct("sang"))).limitedUntil === null, o1x.result);
  //  일을 하다 끊긴 판 — 로그인이 풀린 것이 아니라 그사이 새 토큰이 나와 앞서 받은 것이 끊겼을 수 있다. 한도는 그 계정의 것이 맞다.
  { const used = { type: "assistant", message: { id: "m1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } };
    const p1 = await enq(), p1x = await end(p1.t, [used, ...claudeSays("Failed to authenticate. API Error: 401 OAuth access token has been revoked.")]), b = await blockOf(acct("sang")), p2 = await enq(), p2x = await end(p2.t, [used, ...CLAUDE_LIMIT]), c = await blockOf(acct("sang"));
    chk("C9 ★ 도구를 쓴 뒤 거절된 판은 그 계정에 «풀렸다»고 적지 않는다 — 다음 차례가 새 토큰으로 그 계정을 다시 쓴다", p1x.status === "failed" && p1x.result.metrics?.tool_calls === 1 && b.refusedAt === null && p2.t?.ai_account === "login:anthropic:sang" && (await on()) && (await notices("won")) === 0, { p1x, b, p2: p2.summary });
    chk("C9' ★ 도구를 쓴 뒤 한도에 닿은 것은 적는다", p2x.status === "failed" && c.limitedUntil > Date.now(), { p2x, c }); await block(acct("sang"), null); }
  //  운영에서 난 꼴(2026-12-28) — 목록의 앞 계정이 구독 때문에 거절되는데 그 까닭을 알아보지 못해, 뒤의 멀쩡한 계정을 두고 차례마다 그 계정으로만 냈다.
  { const OFF = claudeSays("Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"), A = acct("sang"), told = await notices("won");
    const p1 = await enq(), p1x = await end(p1.t, OFF), b = await blockOf(A), p2 = await enq();
    chk("C10 ★ 구독이 막힌 계정에는 그 까닭까지 적고, 다음 차례는 다음 계정으로 실행한다 — 정기 작업은 켜져 있고 의뢰자에게 알리지 않는다", p1.t?.ai_account === "login:anthropic:sang" && p1x.status === "failed" && b.plan === true && b.refusedAt > Date.now() - 60_000 && p2.t?.ai_account === "login:anthropic:won" && (await on()) && (await notices("won")) === told, { p1x: p1x.result, b, p2: p2.t });
    if (p2.run) await end(p2.t, claudeSays("끝", false), { ok: true });
    const t = Date.now(), PLAN = { limitedUntil: null, refusedAt: t, plan: true }, why = async () => (await blockOf(A)).plan ?? null, got = [];
    for (const next of [{ limitedUntil: null, refusedAt: t }, { limitedUntil: t + H, refusedAt: null }, null]) { await block(A, PLAN); const was = await why(); await block(A, next); got.push([was, await why()]); }
    chk("C10' 구독 때문에 막혔다가 로그인이 풀리거나, 한도에 닿거나, 다시 로그인하면 그 까닭이 지워진다", J(got) === J([[true, null], [true, null], [true, null]]), got);
    await owner(`ALTER TABLE org_model_account_state DROP COLUMN login_failed_why`); let bare, err = null; try { await block(A, PLAN); bare = await blockOf(A); await block(A, null); } catch (e) { err = e.message; } finally { await owner(`ALTER TABLE org_model_account_state ADD COLUMN IF NOT EXISTS login_failed_why TEXT`); }
    chk("C10'' ★ 까닭을 적을 칸이 아직 없는 배포 창에서도 막힘은 적힌다", err === null && bare?.refusedAt === t && bare?.plan === undefined, { err, bare }); }
  const l1 = await enq(), l1x = await end(l1.t, CLAUDE_LIMIT), b1 = await blockOf(acct("sang"));
  chk("C1 ★ 한도로 끝나면 그 계정에 풀리는 때를 적는다 — 정기 작업은 켜져 있고 의뢰자에게 알리지 않는다", l1x.status === "failed" && b1.limitedUntil === +day && (await on()) && (await notices("won")) === 0, { b1, day: +day });

  const a = await enq();
  chk("A1'' ★ 둘 다 막히면 돌리기로 정해 둔 사람의 로그인으로 돈다", a.t?.ai_account === "login:anthropic:won" && a.run?.creds.anthropic === tok(1) && a.summary.account_from === "runner", a); await end(a.t, CLAUDE_LIMIT);
  const c1 = await enq(), c2 = await enq({ lane: "b" });
  chk("B1 그 사람의 다른 AI 로 이어 간다 — 자기가 따로 연결한 ChatGPT 는 파일째 준다", c1.t?.ai_account === "login:openai:won" && c1.t.harness === "codex" && c1.run?.creds["codex-auth"] === (await codexOf("won")), c1);
  chk("B4 ★ 갱신 토큰까지 준 로그인으로는 한 번에 하나만 돈다 — 둘째는 큐에서 기다린다", c2.status === "ok" && c2.summary.queued === true && c2.t.status === "queued" && !c2.run, c2);
  const c1x = await end(c1.t, CODEX_LIMIT), b2 = await blockOf(acct("won", "openai")), c2x = await task(c2.t.id);
  chk("C1' ★ Codex 의 한도 — 시간대가 없는 글을 중앙의 시계로 읽는다. 까닭은 위탁의 오류에도 남는다", b2.limitedUntil === +day && /hit your usage limit/.test(c1x.error), { b2, day: +day, e: c1x.error });
  chk("B4' 앞의 것이 끝나면 이어서 뜬다", c2x.status === "running", c2x); await end(c2.t, CODEX_LIMIT);

  // ── 쓸 계정이 없다 ──
  await block(acct("sang"), { limitedUntil: Date.now() + 2 * H, refusedAt: null });
  const n0 = await count(), none = await enq(), none2 = await enq();
  chk("A2 ★ 모두 막혔으면 새 위탁을 내지 않고 가장 먼저 풀리는 때를 말한다 — 정상으로 끝나 정기 작업이 꺼지지 않는다", none.status === "ok" && /한도/.test(none.summary.skipped) && Math.abs(Date.parse(none.summary.hold_until) - Date.now() - 2 * H) < 60_000 && (await count()) === n0, none);
  chk("A2' ★ 맡은 에이전트의 책임자와 로그인이 풀린 계정의 주인에게 한 번씩만 알린다", none2.status === "ok" && J([await notices("boss"), await notices("kim"), await notices("won"), await notices("sang")]) === "[1,1,0,0]", [await notices("boss"), await notices("kim"), await notices("won"), await notices("sang")]);
  { const real = logins.sourceOf; logins.sourceOf = async () => { throw new Error("자리에 닿지 않는다"); }; await block(acct("sang"), null); const r = await enq(); logins.sourceOf = real;
    chk("A3 계정을 확인하지 못했으면 이번 차례만 넘긴다 — 멈췄다고 알리지 않는다", r.status === "ok" && !!r.summary.skipped && !/한도/.test(r.summary.skipped) && !r.summary.hold_until && (await count()) === n0 && (await notices("boss")) === 1, r); }

  // ── ChatGPT 를 돌려받는 자리 · 접근 토큰만 주는 계정 ──
  const DONE = [{ type: "item.completed", item: { type: "agent_message", text: "끝" } }];
  await block(acct("won", "openai"), null);
  { const g = await enq({ harness: "codex" }), fresh = chatgpt("acct-won", "2026-12-20T00:00:00Z"), gx = await end(g.t, DONE, { ok: true, ret: fresh });
    chk("C6 자기 로그인으로 돈 판이 갱신한 것은 저장본을 바꾼다", g.t?.ai_account === "login:openai:won" && gx.status === "done" && (await codexOf("won")) === fresh, { g: g.t?.ai_account, gx }); }
  await block(acct("won", "openai"), { limitedUntil: Date.now() + H, refusedAt: null }); await codexIn("kim", chatgpt("acct-kim")); await inT(() => store.assignAccount(itemsPool, acct("kim", "openai"), { agentKey: "keeper", owner: "kim", ref: null }));
  { const was = [await codexOf("won"), await codexOf("kim")], g = await enq({ harness: "codex" }), g2 = await enq({ harness: "codex", lane: "b" }), sent = g.run?.creds["codex-auth"] ?? "{}";
    chk("B5' ★ 남이 따로 연결해 둔 ChatGPT 도 접근 토큰만 준다 — 갱신 토큰은 그 사람의 저장소를 떠나지 않는다", g.t?.ai_account === "login:openai:kim" && g2.t?.status === "running" && JSON.parse(sent).tokens?.refresh_token === "" && !!JSON.parse(sent).tokens?.access_token && !sent.includes("rt-acct"), { g: g.t?.ai_account, g2: g2.t?.status });
    await end(g.t, DONE, { ok: true, ret: chatgpt("acct-kim", "2026-12-20T00:00:00Z") }); await end(g2.t, DONE, { ok: true });
    chk("C6'' ★ 그 판이 그럴듯한 로그인 파일을 돌려줘도 누구의 것도 바꾸지 않는다", J([await codexOf("won"), await codexOf("kim")]) === J(was)); }
  await block(acct("kim", "openai"), { limitedUntil: Date.now() + H, refusedAt: null });
  const EXTRA = acct("own-codex-000000000000000a", "openai"); await codexIn(EXTRA.id, chatgpt("acct-extra")); await inT(() => store.putAccount(itemsPool, EXTRA, { owner: "sang", workspaceSort: 7 }));
  { const x = await enq({ harness: "codex" }), y = await enq({ harness: "codex", lane: "b" }), file = JSON.parse(x.run?.creds["codex-auth"] ?? "{}");
    chk("B5 ★ 더한 계정에는 접근 토큰만 준다 — 갱신하지 않으므로 둘이 함께 돈다", x.t?.ai_account === "login:openai:own-codex-000000000000000a" && x.t.status === "running" && y.t?.status === "running" && file.tokens?.refresh_token === "" && !!file.tokens?.access_token && !(x.run?.creds["codex-auth"] ?? "").includes("rt-acct"), { x, y });
    const kept = await codexOf(EXTRA.id), xx = await end(x.t, codexFails("unexpected status 401 Unauthorized: Your access token could not be refreshed"), { ret: J({ ...file, last_refresh: "2026-12-23T00:00:00Z" }) }); await end(y.t, DONE, { ok: true });
    chk("C6' 갱신 토큰이 없는 파일이 돌아와도 저장해 둔 로그인을 덮지 않는다 · 하네스가 말한 401 이 오류에 남는다", (await codexOf(EXTRA.id)) === kept && /401 Unauthorized/.test(xx.error), xx.error); }

  // ── 접수한 뒤 바뀐 것 ──
  { busy = true; const q1 = await enq({ harness: "codex" }); busy = false; const real = logins.lease; logins.lease = async () => ({ state: "pending" }); await tick(); const w1 = await task(q1.t.id); logins.lease = real; await tick(); const w2 = await task(q1.t.id);
    chk("B2 ★ 토큰을 새로 받는 중이면 큐에 두고 다음 틱에 띄운다", q1.t.status === "queued" && w1.status === "queued" && w1.result?.last_assign?.code === "capacity" && w2.status === "running", { w1, w2 }); await end(q1.t, DONE, { ok: true }); }
  { busy = true; const q2 = await enq({ harness: "codex" }); busy = false; await inT(() => deleteMemberSecret(memberOwner(EXTRA.id), "codex_auth_json", "")); await tick(); const w = await task(q2.t.id);
    chk("B3 ★ 그 사이 로그인이 사라졌으면 지금 실패로 닫는다 — 의뢰자에게 연결하라고 하지 않는다", w.status === "failed" && w.result?.reason === "account_lost" && (await notices("won")) === 0, w); }
  await codexIn(EXTRA.id, chatgpt("acct-extra"));
  /** 큐에 세워 두고 하나를 바꾼 뒤 다시 배정한다. */
  const meanwhile = async (o, change, undo) => { busy = true; const q0 = await enq({ harness: "codex", ...o }); busy = false; await inT(change); await tick(); const w = await task(q0.t.id), sent = runs.has(Number(q0.t.id)); await inT(undo); if (sent) await end(q0.t, DONE, { ok: true }); return { was: q0.t.status, acct: q0.t.ai_account, w, sent }; };
  const lost = (x) => x.was === "queued" && x.w.status === "failed" && x.w.result?.reason === "account_lost" && !x.sent;
  { const r = await meanwhile({}, () => store.putAccount(itemsPool, EXTRA, { workspaceSort: null }), () => store.putAccount(itemsPool, EXTRA, { workspaceSort: 7 }));
    chk("B3' ★ 큐에 있는 동안 승격을 거뒀으면 그 계정으로 돌지 않는다", lost(r) && r.acct === `login:openai:${EXTRA.id}`, r); }
  { await block(acct("kim", "openai"), null); const ref = await inT(() => logins.refOf(acct("kim", "openai"))); await inT(() => store.assignAccount(itemsPool, acct("kim", "openai"), { agentKey: "keeper", owner: "kim", ref }));
    const r = await meanwhile({}, async () => { await setMemberSecret(memberOwner("kim"), "codex_auth_json", "", { secret: chatgpt("acct-other"), meta: {} }, "pgt"); logins.forget("kim"); }, async () => { await setMemberSecret(memberOwner("kim"), "codex_auth_json", "", { secret: chatgpt("acct-kim"), meta: {} }, "pgt"); logins.forget("kim"); });
    chk("B3'' ★ 큐에 있는 동안 주인이 다른 계정으로 바꿔 로그인했으면 그 계정으로 돌지 않는다", lost(r) && r.acct === "login:openai:kim" && !!ref, { r, ref }); }
  { const r = await meanwhile({}, () => itemsPool.query(`UPDATE org_member SET state='inactive' WHERE id='won'`), () => itemsPool.query(`UPDATE org_member SET state='active' WHERE id='won'`)), b = await blockOf(acct("kim", "openai"));
    chk("B3c ★ 큐에 있는 동안 실행 멤버가 나갔으면 남의 계정으로 돌지 않는다 — 계정의 탓으로 적지도 않는다", lost(r) && b.refusedAt === null, { r, b }); }
  { const mine = (agentKey) => store.assignAccount(itemsPool, acct("kim", "openai"), { agentKey, owner: "kim", ref: null }); await inT(() => mine("other"));
    const r = await meanwhile({}, () => store.unassignAccount(itemsPool, acct("kim", "openai"), "keeper"), () => mine("keeper"));
    chk("B3d ★ 큐에 있는 동안 이 에이전트에서 할당을 거뒀으면, 다른 에이전트에는 할당돼 있어도 그 계정으로 돌지 않는다", lost(r) && r.acct === "login:openai:kim", r); }
  { const state = (v) => () => itemsPool.query(`UPDATE org_member SET state=$1 WHERE id='kim'`, [v]), r = await meanwhile({}, state("inactive"), state("active"));
    chk("B3e ★ 큐에 있는 동안 계정의 주인이 나갔으면 그 계정으로 돌지 않는다", lost(r) && r.acct === "login:openai:kim", r); }
  { busy = true; const q3 = await enq({ harness: "codex" }); busy = false; process.env.LIVELY_TASK_SANDBOX = "off"; await tick(); const w = await task(q3.t.id); delete process.env.LIVELY_TASK_SANDBOX; await tick(); const w2 = await task(q3.t.id);
    chk("B7 ★ 고른 계정으로 도는 판은 중앙 샌드박스에서만 돈다 — 잠깐 사라지면 기다린다", w.status === "queued" && w.result?.last_assign?.code === "capacity" && w2.status === "running", { w, w2 }); await end(q3.t, DONE, { ok: true }); }

  // ── 돌리기로 정해 둔 사람이 활동하지 않는다 — 워크스페이스 계정과 할당된 계정은 멀쩡하다 ──
  for (const who of ["gone", "admin"]) { const r = await enq({ requester: who, harness: "codex", lane: who });
    chk(`A9 ★ 나간 사람 · 운영 계정의 이름으로는 남의 계정으로도 돌지 않는다(${who}) — 자료는 그 이름의 권한으로 읽는다`, r.status === "error" && r.t?.ai_account === null && r.t.result?.reason === "no_credential" && !r.run, r); }

  // ── 예전 방식의 공용 시트 · 관리자가 끈 중앙 로그인 ──
  /** 관리자의 «중앙 컴퓨터의 로그인을 자료 정리에 사용». */
  const sw = (v) => inT(() => itemsPool.query(`UPDATE org_runtime_config SET context_job_session_login = $1`, [v]));
  { await claudeIn("sit", 6); await inT(async () => {
      await itemsPool.query(`INSERT INTO org_agent_account(agent_key, account, chosen_by) VALUES ('old', '{"kind":"service_seat","provider":"anthropic","memberId":"sit"}', 'boss')`);
      await itemsPool.query(`UPDATE org_runtime_config SET app_ai_account = app_ai_account || '{"service_seats":{"sit":{"admin":{"by":"boss","at":"2026-11-01T00:00:00Z"},"member":{"at":"2026-11-01T00:00:00Z"}}}}'`); });
    const r = await enq({ agentKey: "old", lane: "old" });
    chk("B9 ★ 예전에 지정해 둔 공용 시트로 고른 판은 그 로그인으로 돈다 — 고를 때와 빌려줄 때 보는 목록이 다르면 차례마다 고르고 버린다", r.t?.ai_account === "login:anthropic:sit" && r.t.status === "running" && r.run?.creds.anthropic === tok(6), r); if (r.run) await end(r.t, claudeSays("끝", false), { ok: true }); }
  { const short = JSON.parse(chatgpt("acct-kim")); short.tokens.access_token = jwt({ exp: Math.floor(Date.now() / 1000) + 600 }); await codexIn("kim", J(short)); logins.forget("kim");
    const real = logins.lease, home = chatgpt("acct-kim-home"); logins.lease = async (a, ...x) => (a.id === "kim" ? { state: "ready", env: { CODEX_AUTH_JSON: home }, until: null } : real(a, ...x));
    const on1 = await enq({ harness: "codex", lane: "on" }); await end(on1.t, DONE, { ok: true }); await sw(false); const off1 = await enq({ harness: "codex", lane: "off" }); await end(off1.t, DONE, { ok: true });
    await codexIn("kim", chatgpt("acct-kim")); logins.forget("kim"); const off2 = await enq({ harness: "codex", lane: "off" }); await end(off2.t, DONE, { ok: true }); await sw(true); logins.lease = real;
    chk("B8 ★ 관리자가 중앙 로그인의 사용을 껐으면, 따로 연결한 ChatGPT 의 시간이 모자라도 중앙 로그인에서 빌리지 않는다 — 시간이 남아 있으면 그것으로 돈다", J([on1, off1, off2].map((x) => x.t?.ai_account)) === J(["login:openai:kim", `login:openai:${EXTRA.id}`, "login:openai:kim"]), [on1.t, off1.t, off2.t]); }

  //  김은 하나를 따로 연결해 둔 뒤 중앙 컴퓨터에서 다른 계정으로 로그인했고, 할당한 것은 그 뒤의 계정이다.
  { const real = { sourceOf: logins.sourceOf, refOf: logins.refOf, lease: logins.lease }, NOW = "acct:00000000000000bb", dir = path.join(TMP, "profiles", "kim", "claude"), got = {};
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, ".credentials.json"), J({ claudeAiOauth: { accessToken: "at-kim-now", refreshToken: "rt-kim-now", expiresAt: Date.now() + 8 * H } }));
    const moved = (id) => Object.assign(logins, { sourceOf: async (a) => (a.id === id ? "home" : real.sourceOf(a)), refOf: async (a) => (a.id === id ? NOW : real.refOf(a)), lease: async (a, ...x) => (a.id === id ? { state: "ready", env: { CODEX_AUTH_JSON: chatgpt("acct-kim-now") }, until: null } : real.lease(a, ...x)) });
    for (const [provider, harness] of [["openai", "codex"], ["anthropic", "claude"]]) {
      const a = acct("kim", provider), was = await blockOf(a), give = (ref) => inT(() => store.assignAccount(itemsPool, a, { agentKey: "keeper", owner: "kim", ref })), sentOld = (r) => J(r?.creds ?? {}).includes(provider === "openai" ? "acct-kim\\\"" : tok(2)); await block(a, null); await give(NOW); moved("kim");
      const on1 = await enq({ harness, lane: `m-${harness}` }); if (on1.run) await end(on1.t, DONE, { ok: true }); await sw(false); const off1 = await enq({ harness, lane: `m-${harness}` }); if (off1.run) await end(off1.t, DONE, { ok: true }); await sw(true);
      const mid = await meanwhile({ harness }, () => sw(false), () => sw(true)); Object.assign(logins, real); await give(null); await block(a, was);
      got[harness] = [on1.t?.ai_account === `login:${provider}:kim` && !sentOld(on1.run), !!off1.t && off1.t.ai_account !== `login:${provider}:kim` && !sentOld(off1.run), lost(mid) && !sentOld(runs.get(Number(mid.w.id)))];
    }
    chk("B8' ★ 중앙 로그인을 끈 곳에서는, 할당한 뒤의 계정 대신 예전에 따로 연결해 둔 다른 계정이 나가지 않는다 — 고를 때도, 큐에 있는 동안 꺼도", J(got) === J({ codex: [true, true, true], claude: [true, true, true] }), got);
    const own = acct("won", "openai"), was = await blockOf(own); await block(own, null); moved("won"); await sw(false); const o = await enq({ harness: "codex", agentKey: null, lane: "own" }), skip = await blockOf(EXTRA); await end(o.t, DONE, { ok: true });
    await block(EXTRA, { limitedUntil: Date.now() + H, refusedAt: null }); const o2 = await enq({ harness: "codex", agentKey: null, lane: "own" }); if (o2.run) await end(o2.t, DONE, { ok: true }); await sw(true); Object.assign(logins, real); await block(EXTRA, skip.limitedUntil || skip.refusedAt ? skip : null); await block(own, was);
    chk("B8'' 돌리기로 정해 둔 사람 자신의 것은 종전처럼 따로 연결해 둔 것으로 돈다", o.t?.ai_account === `login:openai:${EXTRA.id}` && o2.t?.ai_account === "login:openai:won" && o2.run?.creds["codex-auth"] === (await codexOf("won")), [o.t, o2.t]); }

  // ── 거절된 로그인 — 고객의 정리 업무는 30분 · 60분마다 돈다 ──
  { const dir = path.join(TMP, "profiles", "sora", "claude"), others = [acct("sang"), acct("won")], was = []; for (const a of others) { was.push(await blockOf(a)); await block(a, null); }
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, ".credentials.json"), J({ claudeAiOauth: { accessToken: "at-sora", refreshToken: "rt-sora", expiresAt: Date.now() + 8 * H } }));
    await inT(() => itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('filer', '정리', 'boss', 'boss', 'working')`)); await inT(() => store.assignAccount(itemsPool, acct("sora"), { agentKey: "filer", owner: "sora", ref: null }));
    const GONE = claudeSays("Failed to authenticate. API Error: 401 OAuth access token has been revoked."), turn = (lane = "f") => enq({ agentKey: "filer", harness: "claude", lane }), who = (x) => x.t?.ai_account?.split(":")[2] ?? null, later = () => inT(() => itemsPool.query(`UPDATE org_model_account_state SET login_failed_at = login_failed_at - interval '30 minutes' WHERE account_key='login:anthropic:sora'`));
    const f1 = await turn("f1"), f2 = await turn("f2"); busy = true; const f0 = await turn("f0"); await end(f1.t, GONE); await end(f2.t, GONE); busy = false; await tick(); const mid = await task(f0.t.id); await end(f0.t, GONE); await later(); const f3 = await turn(); await end(f3.t, GONE); await later(); const f4 = await turn();
    chk("C7 ★ 중앙 로그인이 거절되면 쉬었다가 한 번 더 해 본다 — 함께 돌던 둘과, 큐에 있다가 곧이어 뜬 하나가 같이 거절된 것은 한 번이다", J([who(f1), who(f2), who(f0), who(f3)]) === J(["sora", "sora", "sora", "sora"]) && f0.t.status === "queued" && mid.status === "running" && f1.run?.creds.anthropic === "at-sora", [who(f1), who(f2), who(f0), mid.status, who(f3)]);
    chk("C7' ★ 다시 해도 거절되면 다음 계정으로 넘어간다 — 30분마다 죽은 로그인만 되풀이하지 않는다", who(f4) === "sang", { f4: who(f4), b: await blockOf(acct("sora")) }); if (f4.run) await end(f4.t, claudeSays("끝", false), { ok: true });
    for (const a of others) await block(a, { limitedUntil: Date.now() + H, refusedAt: null }); const n = [await notices("boss"), await notices("sora")], f5 = await turn(), told = [await notices("boss") - n[0], await notices("sora") - n[1]];
    chk("C7'' ★ 남은 계정이 없으면 새 위탁을 내지 않고 책임자와 그 로그인의 주인에게 알린다", !!f5.summary.skipped && !f5.t && J(told) === "[1,1]", { s: f5.summary, told }); if (f5.run) await end(f5.t, GONE);
    await block(acct("sora"), { limitedUntil: Date.now() - 1000, refusedAt: null }); await block(acct("sora"), { limitedUntil: null, refusedAt: Date.now() - 11 * 60_000 }); const f7 = await turn();
    chk("C7⁗ ★ 한도에 닿은 것은 로그인이 살아 있었다는 뜻이다 — 그 전에 되풀이해 거절된 것을 이어서 세지 않는다", who(f7) === "sora", who(f7)); if (f7.run) await end(f7.t, GONE); await later(); const f8 = await turn(); if (f8.run) await end(f8.t, GONE);
    await inT(async () => (await at("org/credentials/headless-choice.js")).centralLoginDone("sora", "claude")); const f6 = await turn();
    chk("C7‴ 다시 로그인하면 바로 그 계정으로 돌아온다", who(f6) === "sora", who(f6)); if (f6.run) await end(f6.t, claudeSays("끝", false), { ok: true });
    //  토큰의 시간이 다 됐고, 갱신해 봐도 새것이 오지 않는다.
    fs.writeFileSync(path.join(dir, ".credentials.json"), J({ claudeAiOauth: { accessToken: "at-sora", refreshToken: "rt-sora", expiresAt: Date.now() - H } })); for (const a of others) await block(a, { limitedUntil: null, refusedAt: Date.now() });
    const g1 = await turn(); await inT(async () => (await at("terminal/session-login-lease.js"))._settleLeaseRefreshForTest(await (await at("node/sandbox-credentials.js")).sessionLeaseKey("sora"))); const g2 = await turn();
    chk("C7⁵ ★ 시간이 다 된 중앙 로그인은 갱신해 보는 동안만 기다린다 — 새 토큰을 받지 못하면 풀린 것으로 본다. 계속 «곧 된다» 로 읽으면 다시 로그인하라고 알리는 이가 없다", /새로 받는 중/.test(g1.summary.skipped ?? "") && /로그인이 모두 풀렸/.test(g2.summary.skipped ?? ""), [g1.summary, g2.summary]);
    for (const [i, a] of others.entries()) await block(a, was[i]); }

  // ── 모두 로그인이 풀렸다 · 오래 확인하지 못한다 ──
  { const all = [acct("kim"), acct("sang"), acct("won"), acct("kim", "openai"), acct("won", "openai"), EXTRA], was = []; for (const a of all) { was.push(await blockOf(a)); await block(a, { limitedUntil: null, refusedAt: Date.now() }); }
    const n = await notices("boss"), r = await enq(), said = await notice("boss");
    chk("A2'' ★ 모두 로그인이 풀렸으면 책임자에게 무엇을 하면 되는지까지 알린다", /로그인이 모두 풀렸/.test(r.summary.skipped ?? "") && (await notices("boss")) === n + 1 && /계정의 주인이 다시 로그인하거나, 관리자가 워크스페이스 계정을 추가하면 다음 차례부터/.test(said), { r: r.summary, said });
    //  구독이 막힌 것 — 로그인하라고 하지 않고, 주인에게는 구독과 결제를 확인하라고 한다.
    for (const a of all) await block(a, { limitedUntil: null, refusedAt: Date.now(), plan: true }); await inT(() => itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('payer', '구독 시험', 'sit', 'sit', 'working')`));
    const p = await enq({ agentKey: "payer", lane: "plan" }), toBoss = await notice("sit"), toOwner = await notice("sang");
    chk("A2‴ ★ 모두 구독이 막혔으면 요약 · 책임자 · 주인에게 구독이라고 말한다", !p.t && /구독/.test(p.summary.skipped ?? "") && !/로그인/.test(p.summary.skipped) && /AI 계정의 구독을 쓸 수 없어요\. 계정의 주인이 구독을 고치고 다시 로그인하거나/.test(toBoss) && /결제가 밀렸는지.*고친 뒤에는/.test(toOwner), { s: p.summary, toBoss, toOwner });
    for (const a of all) await block(a, null);
    const { takeDutyTurn, UNSURE_MS } = await at("ai-accounts/duty-live.js"), real = { sourceOf: logins.sourceOf, loggedIn: logins.loggedIn }, t0 = Date.now(), dark = async () => { throw new Error("자리에 닿지 않는다"); }, off = () => Object.assign(logins, { sourceOf: dark, loggedIn: dark }), back = () => Object.assign(logins, real), turn = (now) => inT(() => takeDutyTurn({ runner: "won", agentKey: "scribe", harness: null }, now));
    await inT(() => itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('scribe', '기록', 'sang', 'sang', 'working')`));
    off(); const m = await notices("sang"); await turn(t0); await turn(t0 + UNSURE_MS - 1); const quiet = await notices("sang") - m; await turn(t0 + UNSURE_MS); const told = await notices("sang") - m;
    back(); const ok = await turn(t0 + UNSURE_MS + 1); off(); await turn(t0 + UNSURE_MS + 2); back();
    chk("A3' ★ 두 시간 내내 확인하지 못했으면 그때는 알린다 — 정기 작업은 정상으로 끝나 아무도 모른다. 한 번이라도 됐으면 다시 센다", quiet === 0 && told === 1 && ok.do === "run" && /두 시간 넘게/.test(await notice("sang")) && (await notices("sang")) - m === 1, { quiet, told, ok });
    for (const [i, a] of all.entries()) await block(a, was[i]); }

  // ── 위탁과 달리 같은 자리에서 이어 가지 않는다(ai-accounts/delegate.canMove) — 정해 둔 사람이 더한 계정이라 이 자리로 보낼 수 있는 때에도 ──
  { const all = [acct("kim"), acct("sang")], was = [], MORE = acct("own-claude-000000000000000b"); for (const a of all) { was.push(await blockOf(a)); await block(a, null); } await block(acct("kim"), { limitedUntil: Date.now() + H, refusedAt: null });
    await claudeIn(MORE.id, 7); await inT(() => store.putAccount(itemsPool, MORE, { owner: "won", workspaceSort: 8 }));
    const r = await enq({ harness: "claude", lane: "mv" }), x = await end(r.t, CLAUDE_LIMIT), n = x.status === "failed" ? await enq({ harness: "claude", lane: "mv" }) : {};
    chk("C8 ★ 샌드박스의 판은 계정 탓에 끝나도 다시 줄을 서지 않는다 — 그 판은 닫고, 다음 차례가 다음 계정을 고른다", r.t?.ai_account === "login:anthropic:sang" && x.status === "failed" && x.result?.account_moves === undefined && n.t?.ai_account === `login:anthropic:${MORE.id}` && n.run?.creds.anthropic === tok(7), { r: r.t, x, n: n.t });
    if (n.run) await end(n.t, claudeSays("끝", false), { ok: true }); await inT(async () => { await store.dropAccount(itemsPool, MORE); await deleteMemberSecret(memberOwner(MORE.id), "claude_setup_token", ""); }); for (const [i, a] of all.entries()) await block(a, was[i]); }

  // ── 언제 로그인했는지 적혀 있지 않은 중앙 ChatGPT 로그인 — 기록을 남기기 전(#6745)이나 터미널에서 로그인했다. 구성원의 홈은 중계 너머에 있다(가짜 중계) ──
  { const { osUsername, memberSlug } = await at("terminal/terminal-isolation.js"), seat = osUsername(memberSlug("hana")), CODEX = ".codex/auth.json";
    await inT(() => upsertMember({ id: "hana", display_name: "hana", state: "active", identities: [{ system: "lvly_account", external_id: "duty-hana" }], scopes: ["items", "context", "memory"] }, "pgt"));
    const was = await blockOf(EXTRA); await block(EXTRA, { limitedUntil: Date.now() + H, refusedAt: null });   // 워크스페이스의 ChatGPT 는 한도다 — 남은 것은 hana 의 것뿐이다
    relay.on(); const turn = (o = {}) => { logins.forget("hana"); return enq({ requester: "hana", agentKey: null, harness: "codex", lane: "h", ...o }); };
    relay.asked(seat); const no = await turn(), light = relay.asked(seat), told0 = await notices("hana");
    chk("E2 중앙에 그 로그인이 없으면 로그인 파일이 있는지만 묻고 그 사람의 자리를 켜지 않는다 — 쓸 계정이 없다고 한 번 알린다", !no.run && no.t?.ai_account == null && light.length > 0 && light.every((x) => x === "sh") && told0 === 1, { no: no.summary, light, told0 });
    relay.put(seat, CODEX, chatgpt("acct-hana")); relay.broken(true); const n1 = await count(), down = await turn(); relay.broken(false);
    chk("E3 ★ 중앙을 확인하지 못했으면 이번 차례만 넘긴다 — 로그인해 둔 사람에게 연결하라고 하지 않고 업무도 끄지 않는다", down.status === "ok" && !!down.summary.skipped && !/한도/.test(down.summary.skipped) && (await count()) === n1 && (await notices("hana")) === told0 && (await on()), { down, told: await notices("hana"), on: await on() });
    const yes = await turn(), sent = JSON.parse(yes.run?.creds["codex-auth"] ?? "{}");
    chk("E1 ★ 돌리기로 정해 둔 사람이 중앙에 해 둔 ChatGPT 로그인으로 돈다 — 언제 로그인했는지 몰라도 된다", yes.t?.ai_account === "login:openai:hana" && yes.t.status === "running" && sent.tokens?.account_id === "acct-hana" && !JSON.stringify(sent).includes("rt-acct-hana"), { t: yes.t, s: yes.summary }); if (yes.run) await end(yes.t, DONE, { ok: true });
    await inT(() => itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES ('lent', '빌린 계정', 'boss', 'boss', 'working')`)); await inT(() => store.assignAccount(itemsPool, acct("hana", "openai"), { agentKey: "lent", owner: "hana", ref: null }));
    const lent = await turn({ requester: "won", agentKey: "lent", lane: "lent" });
    chk("E1' ★ 그 로그인을 에이전트에 할당해 두었으면 그 에이전트가 맡은 업무도 그것으로 돈다", lent.t?.ai_account === "login:openai:hana" && lent.t.status === "running", { t: lent.t, s: lent.summary }); if (lent.run) await end(lent.t, DONE, { ok: true });
    relay.off(); await inT(() => store.unassignAccount(itemsPool, acct("hana", "openai"), "lent")); await block(EXTRA, was); logins.forget("hana"); }

  // ── 종전 길로 남는 것 ──
  await inT(() => itemsPool.query(`UPDATE org_ai_account SET workspace_sort = NULL`));
  { const r = await enq({ requester: "new", agentKey: null });
    chk("A4 ★ 로그인한 계정이 하나도 없으면 종전처럼 «자격 없음» 으로 닫고 의뢰자에게 연결을 부탁한다", r.status === "error" && r.t?.status === "failed" && r.t.result?.reason === "no_credential" && r.t.ai_account === null && (await notices("new")) === 1, r); }
  await inT(() => manage.shareAccount("sang", "login:anthropic:sang"));
  await inT(() => itemsPool.query(`UPDATE org_task SET finished_at = now() - interval '9 days' WHERE requester='won'`));   // 앞 장면의 한도 — 종전 길은 지난 위탁을 보고 쉰다
  const drop = () => inT(() => itemsPool.query(`DELETE FROM org_task WHERE status='queued'`));
  { const r = await enq({ harness: "grok" }); chk("A5 업무가 다른 회사의 AI 를 정해 두었으면 목록에서 고르지 않는다", r.t?.harness === "grok" && r.t.ai_account === null && r.summary.assign_code === "no_harness", r); await drop(); }
  { process.env.LIVELY_TASK_SANDBOX = "off"; const r = await enq({ harness: "claude" }); delete process.env.LIVELY_TASK_SANDBOX; const plain = await enq({ execProfile: null, harness: "claude", lane: "c" });
    chk("A6 샌드박스가 없는 곳과 정리 업무가 아닌 위탁은 종전 길이다 — 계정 칸이 비어 있다", r.t?.ai_account === null && r.t.requester === "won" && plain.t?.ai_account === null, { r: r.summary, plain: plain.summary }); await drop(); }
  { await owner(`ALTER TABLE member_shell_pref RENAME TO member_shell_pref_off`); let r; try { r = await enq(); } finally { await owner(`ALTER TABLE member_shell_pref_off RENAME TO member_shell_pref`); }
    chk("A8 ★ 계정을 고르다 실패하면 의뢰자의 자격으로 접수한다 — 정리 업무가 서지 않는다", !!r.t && r.t.ai_account === null && r.t.requester === "won" && r.run?.creds.anthropic === tok(1), r); if (r.run) await end(r.t, claudeSays("Failed to authenticate. API Error: 401 OAuth access token has been revoked.")); }
  chk("C5 ★ 계정 칸이 빈 위탁의 인증 거절은 종전 그대로다 — 업무를 멈추고 의뢰자에게 알리고, 계정의 막힘은 적지 않는다", !(await on()) && (await notices("won")) >= 1 && (await inT(() => lastAuthFailureFor("won"))) !== null && (await blockOf(acct("won"))).refusedAt === null, { on: await on(), n: await notices("won") });
});
await new Promise((ok) => op.close(ok)); relay.end(); fs.rmSync(TMP, { recursive: true, force: true });
