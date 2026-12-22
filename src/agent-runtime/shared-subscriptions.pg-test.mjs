// 공용 구독의 목록 · 순서 · 토큰 PG 통합 시험(#6667) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/shared-subscriptions.pg-test.mjs
// 왜 이 계층인가: 목록은 다른 설정과 한 칸을 나눠 쓰고, 토큰은 다른 표에 있다 — 한쪽만 바뀐 채 남거나 남의 설정을 지우는 사고는 SQL 에서만 보인다.
//  화면이 부르는 길(REST 등록부) 그대로 부른다. 대개는 토큰을 직접 넣어 채우고, 화면 로그인(L11 · L12)은 로그인을 대신 돌리는 판의 자리(lvly-cloud task-op 소켓)만 가짜로 세워
//   진짜 로그인 작업(terminal/login-job)을 끝까지 돌린다 — 운영에서 쓰는 것이 이 길이다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
process.env.CONNECTOR_SECRET_KEY ??= "6667".repeat(16);
const at = (p) => import(`${DIST}/${p}`);
const { itemsPool } = await at("db/client.js"), { registry } = await at("capabilities/index.js"), { parseAccountSettings } = await at("ai-runs/plan.js"), { updateAiAccountRow } = await at("ai-runs/store.js");
const { sandboxLeaseFor, sandboxCredPresent } = await at("node/sandbox-credentials.js"), { agentAccounts } = await at("agent-runtime/live.js"), { getMemberSecretPublic, setMemberSecret } = await at("org/credentials/member-secret-store.js");
const J = JSON.stringify;
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return { status: e.status, code: e.body?.code, message: e.message }; } };
const rows = async (sql, p = []) => (await itemsPool.query(sql, p)).rows;

const boss = { userId: "__shr_boss", email: "", scopes: ["memory", "context", "items", "admin"], projects: ["*"], tokenSource: "session" }, bob = { ...boss, userId: "__shr_bob", scopes: ["memory", "context", "items"] };
const call = (name, input = {}, user = boss, ctx = { source: "web" }) => registry.get(name).handler(input, user, ctx);
const ID = (n) => `shared-claude-0000000${n}`, tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, put = (n, t = tok(n)) => call("shared_subscription_token", { id: ID(n), token: t });
const list = async () => (await call("shared_subscriptions")).items, ids = async () => (await list()).map((x) => x.id.slice(-1)).join(""), secret = (n) => getMemberSecretPublic(`member:${ID(n)}`, "claude_setup_token", "");
const setting = async () => (await rows(`SELECT app_ai_account AS a FROM org_runtime_config WHERE id=1`))[0]?.a ?? {};
const audits = async () => (await rows(`SELECT op, actor FROM org_content_audit WHERE op LIKE 'shared_subscription_%' ORDER BY id`)).map((r) => `${r.op.slice(20)}:${r.actor}`);
const kept = await setting();
const clean = async () => {
  await itemsPool.query(`DELETE FROM member_secret WHERE owner LIKE 'member:shared-claude-%'`); await itemsPool.query(`DELETE FROM org_model_account_state WHERE account_key LIKE 'service_seat:shared-claude-%'`); await itemsPool.query(`DELETE FROM org_content_audit WHERE op LIKE 'shared_subscription_%'`);
  await updateAiAccountRow(async () => ({ next: { default: { kind: "api_key" }, service_seats: { carol: { admin: { by: "boss", at: "2026-12-21" } } } }, out: null }));
};

/** 로그인을 대신 돌리는 판의 자리 — 띄우라는 말을 받아 적고 «띄웠다» 고 답한다. 판이 하는 말(박동 · 결과)은 시험이 그 작업의 비밀로 진짜 문에 대고 한다. */
const paneWorld = async (fn) => {
  const net = await import("node:net"), fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "lvop-")), sock = path.join(dir, "op.sock"), ops = [];
  const srv = net.createServer({ allowHalfOpen: true }, (c) => { const b = []; c.on("data", (d) => b.push(d)); c.on("end", () => { const all = Buffer.concat(b), nl = all.indexOf(10), h = JSON.parse(all.subarray(0, nl)); let at = nl + 1; const parts = {};
    for (const f of [...(h.files ?? []), ...(h.creds ?? [])]) { parts[f.name] = all.subarray(at, at + f.size).toString(); at += f.size; } ops.push({ ...h, parts }); c.end(JSON.stringify(h.op === "hello" ? { ok: true, profiles: ["login"] } : { ok: true, unit: `lvly-task-login-${h.task_id}` }) + "\n"); }); });
  await new Promise((r) => srv.listen(sock, r)); const had = { sock: process.env.LIVELY_TASK_OP_SOCK, url: process.env.PUBLIC_URL }, job = await at("terminal/login-job.js"), cat = await at("terminal/catalog.js");
  process.env.LIVELY_TASK_OP_SOCK = sock; process.env.PUBLIC_URL = "https://gw.example.test"; cat.installTenantSlugResolver(() => "pgt"); job.resetLoginJobCaches();
  const launched = () => ops.filter((o) => o.op === "launch").at(-1);
  try { return await fn({ ops, job, launched, pane: () => { const l = launched(), id = Number(l.env.LIVELY_LOGIN_JOB); return { id, l, tick: (screen) => job.onLoginJobTick(id, l.parts.job, { screen }), result: (secret) => job.onLoginJobResult(id, l.parts.job, { secret }) }; } }); }
  finally { srv.close(); for (const [k, v] of [["LIVELY_TASK_OP_SOCK", had.sock], ["PUBLIC_URL", had.url]]) if (v === undefined) delete process.env[k]; else process.env[k] = v; cat.installTenantSlugResolver(() => null); job.resetLoginJobCaches(); fs.rmSync(dir, { recursive: true, force: true }); await itemsPool.query(`DELETE FROM org_login_job WHERE member_id LIKE 'shared-claude-%'`); }
};
const PAGE = "Browser didn't open? Use the url below to sign in\nhttps://claude.com/cai/oauth/authorize?code=true&x=1\nPaste code here if prompted >";

const T = {
  async "P5 ChatGPT 로그인만 승격한다. 계정을 교체하면 새 로그인을 공유하지 않는다"() {
    const { linkedLease } = await at("agent-runtime/shared-subscriptions.js");
    const owner = "member:" + boss.userId, kind = "codex_auth_json";
    const save = (data) => setMemberSecret(owner, kind, "", { secret: J(data) }, "login-job");
    const attach = () => call("shared_subscription_link", { source: "codex", confirm: true });
    await itemsPool.query("INSERT INTO org_member(id,kind,display_name,state) VALUES ($1,'human',$1,'active')", [boss.userId]);
    try {
      await save({ OPENAI_API_KEY: "unused" });
      const refused = await errOf(attach());
      const auth = (account_id) => ({ auth_mode: "chatgpt", tokens: { account_id, id_token: "test", access_token: "demo." + Buffer.from(J({ exp: Math.floor(Date.now()/1000)+7200 })).toString("base64url") + ".demo", refresh_token: "never-shared" } });
      await save(auth("first"));
      const r = await attach(), item = r.items[0];
      const valid = !!(await linkedLease(item.id, "codex")), wrong = !!(await linkedLease(item.id, "claude"));
      await new Promise((resolve) => setTimeout(resolve, 10));
      await save(auth("second"));
      const changed = !!(await linkedLease(item.id, "codex")), state = (await list())[0].state;
      await call("shared_subscription_remove", { id: item.id });
      const kept = await getMemberSecretPublic(owner, kind, "");
      return [refused?.status === 400 && item.source === "codex" && item.mine && valid && !wrong && !changed && state === "expired" && kept?.has_secret && !J(r).includes("never-shared"), { valid, wrong, changed, state }];
    } finally {
      await itemsPool.query("DELETE FROM member_secret WHERE owner=$1", [owner]);
      await itemsPool.query("DELETE FROM org_member WHERE id=$1", [boss.userId]);
    }
  },
  async "P4 관리자 본인의 연결만 등록, 중복 방지, 제거 뒤 개인 연결 보존"() {
    const input = {source:"claude",confirm:true};
    const attach = (body=input, user=boss, ctx) => call("shared_subscription_link",body,user,ctx);
    const denied = await errOf(attach(input,bob)), bot = await errOf(attach(input,boss,{source:"mcp"}));
    const absent = await errOf(attach());
    await itemsPool.query("INSERT INTO org_member(id,kind,display_name,state) VALUES ($1,'human',$1,'active')",[boss.userId]);
    const key = "member:"+boss.userId;
    await setMemberSecret(key,"claude_setup_token","",{secret:tok(4)},"login-job");
    try {
      const x = await attach(), dup = await errOf(attach()), [item] = x.items;
      const tamper = await errOf(call("shared_subscription_token",{id:item.id,token:tok(5)}));
      await call("shared_subscription_remove",{id:item.id});
      const kept = await getMemberSecretPublic(key,"claude_setup_token","");
      return [denied?.status===403 && bot?.status===403 && absent?.status===400 && item.mine && item.source==="claude" && !J(x).includes(tok(4)) && dup?.status===409 && tamper?.status===400 && !!kept && !(await list()).length, {denied,bot,absent,dup,tamper}];
    } finally {
      await itemsPool.query("DELETE FROM member_secret WHERE owner=$1",[key]);
      await itemsPool.query("DELETE FROM org_member WHERE id=$1",[boss.userId]);
    }
  },

  async "L1 로그인한 차례대로 뒤에 붙고, 이름을 붙이고, 순서를 바꾼다 — 같은 칸의 다른 설정은 그대로다"() {
    await put(1); await put(2); await put(3); const a = await ids(); await call("shared_subscription_rename", { id: ID(2), name: "  운영팀   Max " }); const o = await call("shared_subscription_order", { ids: [ID(3), ID(1), ID(2)] }); const s = await setting();
    return [a === "123" && (await ids()) === "312" && J(o.items.map((x) => x.name)) === J([null, null, "운영팀 Max"]) && s.default.kind === "api_key" && s.service_seats.carol.admin.by === "boss" && J(await audits()) === J(["add", "add", "add", "rename", "order"].map((x) => `${x}:__shr_boss`)), { a, o, s, au: await audits() }];
  },
  async "L2 보던 목록과 다른 순서 · 없는 것 · 틀린 id · 너무 긴 이름은 받지 않고 아무것도 바꾸지 않는다"() {
    await put(1); await put(2); const before = J(await setting()); const rs = [];
    for (const [n, i] of [["order", { ids: [ID(1)] }], ["order", { ids: [ID(1), ID(1)] }], ["order", { ids: [ID(1), ID(9)] }], ["order", { ids: [ID(1), ID(2), ID(9)] }], ["order", {}], ["order", { ids: ["bob"] }], ["rename", { id: ID(9), name: "x" }], ["rename", { id: ID(1), name: "가".repeat(61) }], ["remove", { id: ID(9) }], ["remove", { id: "bob" }], ["token", { id: "bob", token: tok(1) }], ["token", { id: ID(4), token: "아무 글" }]])
      rs.push((await errOf(call(`shared_subscription_${n}`, i)))?.status ?? "됨");
    return [J(rs) === J([409, 409, 409, 409, 409, 400, 404, 400, 404, 400, 400, 400]) && J(await setting()) === before && (await secret(4)) === null, rs];
  },
  async "L3 그만둔 로그인은 흔적이 없고, 로그인을 마쳤는데 못 적은 것은 목록을 열 때 맨 뒤에 붙는다"() {
    await put(1); await setMemberSecret(`member:${ID(2)}`, "claude_setup_token", "", { secret: tok(2) }, "login-job"); await call("shared_subscription_login_cancel", { id: ID(2) }); const gone = await secret(2), a = await ids();
    await call("shared_subscription_login_cancel", { id: ID(1) }); const still = await secret(1); await setMemberSecret(`member:${ID(3)}`, "claude_setup_token", "", { secret: tok(3) }, "login-job");
    return [gone === null && a === "1" && !!still && (await ids()) === "13" && J((await setting()).shared_subscriptions.map((x) => x.id)) === J([ID(1), ID(3)]), { gone, a, still: !!still }];
  },
  async "L3b 목록을 여는 사이 다른 창이 연결을 끊으면 되살리지 않는다 — 여럿이 함께 열어도 한 줄씩만 붙는다"() {
    //  목록이 토큰을 본 뒤 설정을 읽으려는 틈에 다른 창이 끊기를 마친다 — 설정 표를 잠가 그 순서를 만든다.
    await put(1); const c = await itemsPool.connect(); let opening, stuck;
    try {
      await c.query("BEGIN"); await c.query("LOCK TABLE org_runtime_config IN ACCESS EXCLUSIVE MODE"); opening = list(); const pid = (await c.query("SELECT pg_backend_pid() AS p")).rows[0].p;
      for (let i = 0; i < 100 && !stuck; i++) { await new Promise((r) => setTimeout(r, 20)); stuck = (await c.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rowCount > 0; }
      await c.query(`DELETE FROM member_secret WHERE owner = $1`, [`member:${ID(1)}`]); await c.query(`UPDATE org_runtime_config SET app_ai_account = app_ai_account - 'shared_subscriptions' WHERE id = 1`); await c.query("COMMIT");
    } finally { c.release(); }
    await opening; const left = await ids(); for (const n of [2, 3]) await setMemberSecret(`member:${ID(n)}`, "claude_setup_token", "", { secret: tok(n) }, "login-job"); await Promise.all([list(), list(), list()]); return [stuck && left === "" && (await ids()).split("").sort().join("") === "23", { stuck, left, now: await ids() }];
  },
  async "L4 관리자가 화면에서만 — 구성원 · 세션의 AI · 앱은 보지도 바꾸지도 못하고, 모두가 보는 설정에는 이름이 없다"() {
    await put(1); await call("shared_subscription_rename", { id: ID(1), name: "비밀 계정" }); const rs = [], ops = [...registry.values()].map((c) => c.name).filter((n) => n.startsWith("shared_subscription"));
    for (const n of ops) for (const [u, c] of [[bob, { source: "web" }], [boss, { source: "mcp" }], [{ ...boss, appId: "x" }, { source: "web" }], [{ ...boss, tokenSource: "db" }, { source: "web" }], [{ ...boss, toolCeiling: [] }, { source: "web" }]]) rs.push((await errOf(call(n, { id: ID(1), name: "바꿈", ids: [ID(1)], token: tok(2) }, u, c)))?.status);
    const open = J(await call("app_ai_account", {}, bob));
    return [ops.length === 10 && rs.every((x) => x === 403) && ops.every((n) => registry.get(n).expose.mcp === false) && (await list())[0].name === "비밀 계정" && !open.includes("비밀 계정") && !open.includes(ID(1)), { ops, rs, open }];
  },
  async "L5 빼면 토큰도 막힘도 지워지고, 다시 열어도 돌아오지 않는다 · 없는 것이 된 구독의 토큰은 빌려 주지 않는다"() {
    await put(1); await put(2); const ref = { kind: "service_seat", provider: "anthropic", memberId: ID(1) }, acc = await agentAccounts(); await acc.note(ref, { ok: false, text: "OAuth token has expired" }); const bad = (await list())[0].state, lent = await sandboxLeaseFor({ requester: ID(1), harness: "claude" });
    const r = await call("shared_subscription_remove", { id: ID(1) }); const st = await acc.seatState(ID(1)); await setMemberSecret(`member:${ID(5)}`, "claude_setup_token", "", { secret: tok(5) }, "x"); const stray = await sandboxLeaseFor({ requester: ID(5), harness: "claude" });
    return [bad === "expired" && lent?.CLAUDE_CODE_OAUTH_TOKEN === tok(1) && J(r.items.map((x) => x.id)) === J([ID(2)]) && (await secret(1)) === null && st.loginFailedAt === null && (await sandboxLeaseFor({ requester: ID(1), harness: "claude" })) === undefined && stray === undefined && (await sandboxCredPresent({ requester: ID(2), harness: "claude" })) && !(await sandboxCredPresent({ requester: ID(1), harness: "claude" })), { bad, lent: !!lent, r, st, stray }];
  },
  async "L6 깨진 조각은 버린다 — 틀린 id · 겹친 것 · 꼴이 아닌 것 · 열 개가 넘는 것"() {
    const good = (n) => ({ id: `shared-claude-${String(n).padStart(8, "0")}`, name: n % 2 ? "x" : "", by: "b", at: "t" }); const p = parseAccountSettings({ shared_subscriptions: [null, 3, { id: "u1" }, { id: "shared-claude-xyz" }, good(1), good(1), ...Array.from({ length: 12 }, (_, i) => good(i + 2))] }).shared_subscriptions;
    return [p.length === 10 && p[0].id === good(1).id && p[1].name === null && new Set(p.map((x) => x.id)).size === 10 && parseAccountSettings({ shared_subscriptions: [{ id: "u1" }] }).shared_subscriptions === undefined && parseAccountSettings({ shared_subscriptions: "x" }).shared_subscriptions === undefined, p];
  },
  async "L7 열 개까지 둔다 — 열한째 로그인은 시작하지 않고, 있던 것의 다시 로그인은 된다"() {
    for (let i = 0; i < 10; i++) await put(i); const more = await errOf(call("shared_subscription_login_start", { id: "shared-claude-aaaaaaaa" })), again = await call("shared_subscription_login_start", { id: ID(4), restart: true });
    return [(await list()).length === 10 && more?.status === 409 && more.code === "too_many" && again.mode === "token", { more, again }];
  },
  async "L8 다시 로그인하면 토큰만 바뀐다 — 자리와 이름은 그대로, 난 막힘은 지워진다"() {
    await put(1); await put(2); await call("shared_subscription_rename", { id: ID(1), name: "첫째" }); const acc = await agentAccounts(), ref = { kind: "service_seat", provider: "anthropic", memberId: ID(1) }; await acc.note(ref, { ok: false, text: "You've hit your limit · resets 11pm (Asia/Seoul)" }); const lim = (await list())[0];
    await put(1, tok(7)); const now = (await list())[0], lent = await sandboxLeaseFor({ requester: ID(1), harness: "claude" });
    return [lim.state === "limit" && Date.parse(lim.until) > Date.now() && now.id === ID(1) && now.name === "첫째" && now.state === "ok" && now.until === null && lent.CLAUDE_CODE_OAUTH_TOKEN === tok(7) && (await ids()) === "12", { lim, now }];
  },
  async "L9 로그인해도 자료 정리의 실행 계정으로 앉지 않는다 · 응답과 목록 어디에도 토큰이 없다"() {
    const r = await put(1), l = J([r, await list()]), t = (await rows(`SELECT (to_jsonb(c) - 'app_ai_account')::text AS rest, to_jsonb(c)::text AS whole FROM org_runtime_config c WHERE id=1`))[0];
    return [!t.rest.includes(ID(1)) && !t.whole.includes("sk-ant") && !l.includes("sk-ant"), { l }];
  },
  async "L11 화면 로그인 — 주소가 뜨고, 넣은 코드가 판에 가고, 판이 토큰을 돌려주면 목록 맨 뒤에 붙는다. 구성원이 아닌 이름표로도 끝까지 된다"() {
    await put(1); return paneWorld(async (w) => {
      const s = await call("shared_subscription_login_start", { id: ID(2), restart: false }), p = w.pane(); await p.tick(PAGE); const a = await call("shared_subscription_login_state", { id: ID(2) }), mid = await ids(); await call("shared_subscription_login_paste", { id: ID(2), code: "the-code#st" }); const got = await p.tick(PAGE);
      await p.result(tok(2)); const b = await call("shared_subscription_login_state", { id: ID(2) }), lent = await sandboxLeaseFor({ requester: ID(2), harness: "claude" }); await call("shared_subscription_login_cancel", { id: ID(2) });
      return [s.mode === "page" && w.launched().profile === "login" && w.launched().env.LIVELY_LOGIN_PURPOSE === "headless" && /^https:\/\/claude\.com\/cai\/oauth\/authorize/.test(a.url) && a.needsPaste === true && !a.stored && mid === "1" && got.paste === "the-code#st" && b.stored === true && !J(b).includes("sk-ant") && (await ids()) === "12" && lent.CLAUDE_CODE_OAUTH_TOKEN === tok(2) && !J(w.launched().env).includes(ID(2)), { s, a, mid, got, b, ids: await ids() }];
    });
  },
  async "L12 그만두면 판을 멈추고, 뒤늦게 온 토큰은 받지 않는다 · 있던 구독의 다시 로그인을 그만두면 쓰던 토큰이 그대로다"() {
    await put(1); return paneWorld(async (w) => {
      await call("shared_subscription_login_start", { id: ID(2) }); const p = w.pane(); await p.tick(PAGE); await call("shared_subscription_login_cancel", { id: ID(2) }); const late = await errOf(p.result(tok(2))), gone = await secret(2);
      await call("shared_subscription_login_start", { id: ID(1), restart: true }); await call("shared_subscription_login_cancel", { id: ID(1) }); const lent = await sandboxLeaseFor({ requester: ID(1), harness: "claude" });
      return [late?.status === 410 && gone === null && w.ops.some((o) => o.op === "stop") && (await ids()) === "1" && lent.CLAUDE_CODE_OAUTH_TOKEN === tok(1), { late, gone: !!gone, ops: w.ops.map((o) => o.op), ids: await ids() }];
    });
  },
  async "L10 화면 로그인이 끝난 뒤 상태를 물으면 다시 하라고 답한다 — 없는 시도에 코드를 넣지 못한다"() { const s = await call("shared_subscription_login_state", { id: ID(1) }), p = await errOf(call("shared_subscription_login_paste", { id: ID(1), code: "abcd1234" })); return [s.step === "failed" && p?.status === 409 && (await list()).length === 0, { s, p }]; },
};

try {
  for (const [n, f] of Object.entries(T)) { await clean(); try { const [ok, why] = await f(); chk(n, ok, why); } catch (e) { chk(n, false, `던졌다: ${e?.stack ?? e}`); } }
} finally { await clean().catch(() => undefined); await updateAiAccountRow(async () => ({ next: parseAccountSettings(kept), out: null })).catch(() => undefined); }
console.log(`${pass} ok · ${fail} fail`); process.exit(fail ? 1 : 0);
