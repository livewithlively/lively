// AI 계정의 목록 · 차례 · 승격 · 예전 공용 구독 옮기기 · 빌린 계정으로 도는 앱 작업 — 진짜 저장소와 진짜 연결로(#6745).
//    npm run build && ITEMS_DATABASE_URL=… node src/ai-accounts/accounts.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  시험용 데이터베이스를 따로 만들고 두 워크스페이스로 돌린다(messenger/test-world) — 매니지드와 같은 칸(워크스페이스 칸이 붙은 기본키 · 행 보안)에서 본다. 가짜는 컨테이너 자리뿐이다.
//  이게 틀리면: 남의 계정을 승격하거나, 뺀 계정이 다시 쓰이거나, 배포하는 동안 공용 구독으로 돌던 에이전트가 멈추거나, 승격을 거둔 계정으로 앱 작업이 계속 돈다.
import { flowTest, J } from "../messenger/test-world.mjs";

await flowTest("aa", async ({ chk, owner, T1, T2, withTenant }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`);
  const inT = (fn, t = T1) => withTenant(t, fn), errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
  const { itemsPool } = await at("db/client.js"), manage = await at("ai-accounts/manage.js"), store = await at("ai-accounts/store.js"), legacy = await at("ai-accounts/legacy.js"), { logins } = await at("ai-accounts/logins.js"), { livePicker } = await at("ai-accounts/live.js");
  const { setMemberSecret, deleteMemberSecret, getMemberSecretPublic, memberOwner, GATEWAY_OWNER } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js"), aiStore = await at("ai-runs/store.js");
  const tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, id = (m, p = "anthropic") => `login:${p}:${m}`, audits = async () => (await owner(`SELECT op, entity_key, actor FROM org_content_audit WHERE entity='org_ai_account' ORDER BY id`));
  const login = (m, n, t = T1) => inT(() => setMemberSecret(memberOwner(m), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt"), t), logout = (m) => inT(() => deleteMemberSecret(memberOwner(m), "claude_setup_token", ""));
  const jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`, chatgpt = (acct) => J({ auth_mode: "chatgpt", tokens: { id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: acct } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 7200 }), refresh_token: "r", account_id: acct }, last_refresh: new Date().toISOString() });
  const view = (m, t = T1) => inT(() => manage.accountsView(m), t), names = (xs) => xs.map((x) => x.id?.split(":").slice(1).join(":") ?? `${x.provider}:${x.kind}`);
  for (const t of [T1, T2]) await inT(async () => {
    await upsertMember({ id: "boss", display_name: "관리자", state: "active", identities: [{ system: "lvly_account", external_id: `aa-boss-${t.slug}` }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt");
    if (t === T2) for (const [m, name] of [["u1", "유하나"], ["u2", "유두리"]]) await upsertMember({ id: m, display_name: name, state: "active", identities: [{ system: "lvly_account", external_id: `aa-${m}-${t.slug}` }], scopes: ["items", "context", "memory"] }, "pgt");
    await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
    await upsertMember({ id: "u3", display_name: "유세나", state: "active", identities: [{ system: "lvly_account", external_id: `aa-u3-${t.slug}` }], scopes: ["items", "context", "memory"] }, "pgt");
  }, t);

  // ── V 목록 ──
  { const empty = await view("u1"); await login("u1", 1); const one = await view("u1"), boss = await view("boss");
    chk("V1 로그인한 적이 없으면 내 계정도 워크스페이스 계정도 비어 있고, 로그인하면 곧바로 내 계정이다 — 첫 워크스페이스 계정을 물을 때다", empty.mine.length === 0 && empty.workspace.length === 0 && empty.first === true && empty.is_admin === false && J(names(one.mine)) === J(["anthropic:u1"]) && one.mine[0].primary && one.mine[0].state === "ready" && one.mine[0].shared === false && boss.is_admin === true, { empty, one }); }

  // ── S 승격 ──
  { const no = [await errOf(inT(() => manage.shareAccount("boss", id("u1")))), await errOf(inT(() => manage.shareAccount("u2", id("u2")))), await errOf(inT(() => manage.shareAccount("u1", "key:anthropic:workspace"))), await errOf(inT(() => manage.shareAccount("u1", "아무거나")))];
    await inT(() => manage.shareAccount("u1", id("u1"))); await login("u2", 2); await inT(() => manage.shareAccount("u2", id("u2"))); await inT(() => manage.shareAccount("u1", id("u1"))); const boss = await view("boss"), u3 = await view("u3"), other = await view("boss", T2);
    chk("S1 ★ 승격은 주인만 — 관리자도 남의 것을 승격하지 못하고, 로그인하지 않은 것은 먼저 로그인하게 한다", J(no.map((e) => e?.status)) === J([403, 400, 403, 400]), no.map((e) => e?.message));
    chk("S2 승격한 차례대로 서고, 다시 승격해도 차례는 그대로다 · 주인의 이름은 보이고 다른 워크스페이스에는 없다", J(names(boss.workspace)) === J(["anthropic:u1", "anthropic:u2"]) && boss.workspace[0].owner_name === "유하나" && boss.workspace[0].shared === true && boss.first === false && other.workspace.length === 0, { boss, other });
    chk("S3 관리자가 아니면 이름과 AI 만 간다 — 상태도, 고칠 때 쓰는 값도 없다", J(u3.workspace.map((x) => Object.keys(x).sort())) === J([["kind", "name", "owner_name", "provider"], ["kind", "name", "owner_name", "provider"]]), u3.workspace); }

  // ── O 차례 ──
  { await inT(() => setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-test", meta: {} }, "pgt")); const before = names((await view("boss")).workspace), key = "key:anthropic:workspace";
    const no = [await errOf(inT(() => manage.reorderWorkspace("u1", [id("u2"), id("u1"), key]))), await errOf(inT(() => manage.reorderWorkspace("boss", [id("u2"), id("u1")]))), await errOf(inT(() => manage.reorderWorkspace("boss", [id("u2"), id("u2"), key]))), await errOf(inT(() => manage.reorderWorkspace("boss", [id("u2"), id("u1"), key, id("u3")])))];
    await inT(() => manage.reorderWorkspace("boss", [key, id("u2"), id("u1")])); const after = names((await view("boss")).workspace), pick = await inT(() => livePicker({ dailyLimitUntil: async () => null }).pick({ asker: { kind: "none" }, agentKey: null, provider: "anthropic" }));
    chk("O1 워크스페이스 계정의 차례는 관리자가 — API 키는 정하기 전에는 맨 뒤고, 정하면 그 자리다. 고르는 차례도 따라 바뀐다", J(before) === J(["anthropic:u1", "anthropic:u2", "anthropic:workspace"]) && J(after) === J(["anthropic:workspace", "anthropic:u2", "anthropic:u1"]) && pick.use.account.kind === "key", { before, after, pick });
    chk("O2 관리자가 아니면 403 · 보던 목록과 다르거나 같은 것이 두 번이면 409", J(no.map((e) => e?.status)) === J([403, 409, 409, 409]), no.map((e) => e?.message));
    await inT(() => setMemberSecret(memberOwner("u1"), "codex_auth_json", "", { secret: chatgpt("acct-1"), meta: {} }, "pgt")); const mine0 = names((await view("u1")).mine); await inT(() => manage.reorderMine("u1", [id("u1", "openai"), id("u1")])); const mine1 = await view("u1");
    chk("O3 내 계정의 차례 — ChatGPT 와 Claude 가 한 목록에 서고, 남의 목록에는 닿지 않는다", J(mine0) === J(["anthropic:u1", "openai:u1"]) && J(names(mine1.mine)) === J(["openai:u1", "anthropic:u1"]) && (await errOf(inT(() => manage.reorderMine("u2", [id("u1")]))))?.status === 409, { mine0, mine1: names(mine1.mine) }); }

  // ── R 이름 ──
  { await inT(() => manage.renameAccount("u1", id("u1"), "  개인   Max ")); const named = (await view("u1")).mine.find((x) => x.provider === "anthropic").name; const no = [await errOf(inT(() => manage.renameAccount("u2", id("u1"), "x"))), await errOf(inT(() => manage.renameAccount("u1", id("u1"), "가".repeat(61))))]; await inT(() => manage.renameAccount("boss", id("u1"), ""));
    chk("R1 이름은 주인이나 관리자가 바꾼다 — 빈칸을 줄이고, 비우면 지운다", named === "개인 Max" && J(no.map((e) => e?.status)) === J([403, 400]) && (await view("u1")).mine.find((x) => x.provider === "anthropic").name === null, { named, no: no.map((e) => e?.message) }); }

  // ── C 승격한 뒤 다른 계정으로 로그인 ──
  { const pick = () => inT(() => livePicker({ dailyLimitUntil: async () => null }).pick({ asker: { kind: "none" }, agentKey: null, provider: "openai" })); await inT(() => manage.shareAccount("u1", id("u1", "openai"))); const ok = await pick();
    await inT(() => setMemberSecret(memberOwner("u1"), "codex_auth_json", "", { secret: chatgpt("acct-1"), meta: {} }, "pgt")); const same = await pick(); await inT(() => setMemberSecret(memberOwner("u1"), "codex_auth_json", "", { secret: chatgpt("acct-2"), meta: {} }, "pgt")); const changed = await pick(), seen = (await view("boss")).workspace.find((x) => x.provider === "openai"); await inT(() => manage.shareAccount("u1", id("u1", "openai")));
    chk("C1 ★ 토큰을 갱신한 것은 그대로 쓰고, 다른 계정으로 바꿔 로그인했으면 다시 승격하기 전까지 쓰지 않는다", ok.use?.account.id === "u1" && same.use?.account.id === "u1" && changed.use === null && seen.state === "changed" && (await pick()).use?.account.id === "u1", { ok, same, changed, seen }); }

  // ── U 빼기 ──
  { const direct = { kind: "login", provider: "anthropic", id: "shared-claude-0000000a" }; await login(direct.id, 9); await inT(() => store.putAccount(itemsPool, direct, { workspaceSort: 9, name: "운영팀" })); const no = [await errOf(inT(() => manage.unshareAccount("u3", id("u1")))), await errOf(inT(() => manage.unshareAccount("boss", "key:anthropic:workspace")))];
    await inT(() => manage.unshareAccount("u2", id("u2"))); await inT(() => manage.unshareAccount("boss", id("u1"))); await inT(() => manage.unshareAccount("boss", `login:anthropic:${direct.id}`)); const n = (await audits()).length; await inT(() => manage.unshareAccount("boss", id("u1"))); const left = names((await view("boss")).workspace), mine = names((await view("u2")).mine), gone = await inT(() => getMemberSecretPublic(memberOwner(direct.id), "claude_setup_token", ""));
    chk("U1 주인이나 관리자가 뺀다 — 개인 계정은 남고, 주인 없는 로그인은 자격까지 지운다. 이미 뺀 것을 또 빼면 아무 일도 없다", J(no.map((e) => e?.status)) === J([403, 400]) && J(left) === J(["anthropic:workspace", "openai:u1"]) && J(mine) === J(["anthropic:u2"]) && !gone?.has_secret && (await audits()).length === n, { no: no.map((e) => e?.message), left, mine, gone: gone?.has_secret }); }

  // ── L 예전 공용 구독 ──
  { const linkedAt = async (m, k = "claude_setup_token") => new Date((await inT(() => getMemberSecretPublic(memberOwner(m), k, ""), T2)).updated_at).toISOString(), put = (v) => inT(() => aiStore.writeAiAccountRow(v), T2), HEX = (n) => String(n).padStart(16, "0");
    for (const [m, n] of [["u1", 1], ["u2", 2], ["shared-claude-0000000b", 3]]) await login(m, n, T2); await inT(() => setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-test", meta: {} }, "pgt"), T2);
    const list = [{ id: "shared-claude-0000000b", name: "운영팀 Max", by: "boss", at: "2026-12-21T00:00:00.000Z" }, { id: `linked-claude-${HEX(1)}`, name: "하나의 Claude", by: "u1", at: "2026-12-21T00:00:00.000Z", linkedAt: await linkedAt("u1") }, { id: `linked-claude-${HEX(2)}`, name: null, by: "u2", at: "2026-12-21T00:00:00.000Z", linkedAt: "2026-12-20T00:00:00.000Z" }];
    await put({ default_model: "claude-opus-5-5", shared_subscriptions: list }); const pick = (tried) => inT(() => livePicker({ dailyLimitUntil: async () => null }).pick({ asker: { kind: "none" }, agentKey: null, provider: "anthropic", ...(tried ? { tried } : {}) }), T2);
    //  새 판이 먼저 뜨고 표가 뒤에 생기는 사이.
    await owner(`ALTER TABLE org_ai_account RENAME TO org_ai_account_later`); legacy._resetImportedForTest(); const rolling = await pick(), next = await pick(["login:anthropic:shared-claude-0000000b"]), write = await errOf(inT(() => manage.shareAccount("u1", id("u1")), T2)); await owner(`ALTER TABLE org_ai_account_later RENAME TO org_ai_account`);
    chk("L1 ★ 배포하는 동안(표가 아직 없다) 예전 공용 구독으로 계속 돈다 — 차례대로, 쓰기만 기다리게 한다", rolling.use?.account.id === "shared-claude-0000000b" && next.use?.account.id === "u1" && store.missingTable(write), { rolling, next, write: write?.message });
    const got = await view("boss", T2), row = await inT(() => aiStore.aiAccountRow(), T2); legacy._resetImportedForTest(); await view("boss", T2); const again = names((await view("boss", T2)).workspace);
    chk("L2 표가 생기면 차례 · 이름 · 주인을 그대로 옮긴다 · 승격한 뒤 연결이 바뀐 것은 다시 승격할 때까지 쓰지 않는다 · 두 번 옮기지 않는다", J(got.workspace.map((x) => [x.id.split(":")[2], x.name, x.owner, x.state])) === J([["shared-claude-0000000b", "운영팀 Max", null, "ready"], ["u1", "하나의 Claude", "u1", "ready"], ["u2", null, "u2", "changed"], ["workspace", null, null, "ready"]]) && again.length === 4, { got: got.workspace, again });
    chk("L3 원래 목록은 그대로 남아 옛 판이 읽는다 — 옮겼다는 표시만 붙고 다른 설정은 그대로다", J(row.shared_subscriptions.map((x) => x.id)) === J(list.map((x) => x.id)) && row.default_model === "claude-opus-5-5" && typeof row.shared_moved_at === "string", row);
    await inT(() => manage.unshareAccount("boss", id("u1")), T2); legacy._resetImportedForTest(); chk("L4 뺀 계정은 다시 살아나지 않는다", J(names((await view("boss", T2)).workspace)) === J(["anthropic:shared-claude-0000000b", "anthropic:u2", "anthropic:workspace"]), names((await view("boss", T2)).workspace)); }

  // ── J 빌린 계정으로 도는 앱 작업 ──
  { (await at("agent-jobs/surface.js")).setJobSurfaceForTest({ kind: "docker", available: async () => true, unavailableMessage: () => "", subscriptionTranscripts: true, launch: async () => ({ container: "c" }), kill: async () => {}, paneView: async (job) => ({ cwd: job.cwd, gateway: "http://127.0.0.1:1", workspace: null }) });
    const jobs = await inT(async () => (await at("agent-jobs/live.js")).liveAgentJobDeps()); await owner(`INSERT INTO org_app(id, title, status, enabled, manifest, source, tenant_id) SELECT 'crm','고객 관리','active',true,'{}'::jsonb,'{}'::jsonb, tenant_id FROM org_member WHERE id='u1' AND tenant_id::text=$1`, [T1.id]); await owner(`INSERT INTO org_app_grant(app_id, member_id, scopes, tools, tenant_id) VALUES ('crm','u3','[]'::jsonb,'[]'::jsonb,$1)`, [T1.id]);
    await inT(() => manage.shareAccount("u2", id("u2"))); const job = (o = {}) => ({ id: 987654, harness: "claude", app_id: "crm", account_member: "u2", account_kind: "subscription", requester: "u3", project_id: null, cwd: "/work/apps/crm", homeless: true, timeout_sec: 600, ...o }), may = (o) => errOf(inT(() => jobs.assertJobAllowed(job(o)))), env = (o) => inT(() => jobs.jobEnv(job(o), { gateway: "http://127.0.0.1:1", workspace: null }));
    const ok = await may(), e = await env(), home = await env({ homeless: false, account_member: "u3", requester: "u3" }), no = [await may({ requester: "u1", account_member: "u2" }), await may({ requester: "nobody" }), await may({ project_id: 3, cwd: "/work/shared/project/3" }), await may({ account_member: "boss" })], own = await may({ account_member: "u3" });
    chk("J1 보낸 사람이 앱을 쓸 수 있으면 승격한 계정의 토큰만 빌려 돈다 — 본인의 홈에서 도는 구독 작업에는 아무것도 넘기지 않는다", ok === null && own === null && e.CLAUDE_CODE_OAUTH_TOKEN === tok(2) && e.ANTHROPIC_API_KEY === "" && !!e.CLAUDE_CONFIG_DIR && J(home) === "{}", { ok: ok?.message, own: own?.message, e: Object.keys(e), home });
    chk("J2 앱 동의가 없거나 · 구성원이 아니거나 · 프로젝트 폴더거나 · 승격하지 않은 남의 계정이면 돌지 않는다", J(no.map((x) => x?.status)) === J([403, 409, 409, 409]), no.map((x) => x?.message));
    await inT(() => manage.unshareAccount("boss", id("u2"))); const stop = await may(), lease = await errOf(env()); chk("J3 ★ 승격을 거두면 도는 작업도 멈추고, 막 뜨는 작업에는 토큰을 주지 않는다", stop?.status === 409 && /승격이 해제돼/.test(stop.message) && lease?.status === 409, { stop: stop?.message, lease: lease?.message }); }

  // ── T 토큰이 새지 않는다 ──
  { const all = J(await owner(`SELECT before, after FROM org_content_audit`)) + J(await view("boss")) + J(await view("u1")); chk("T1 감사 기록과 화면에 토큰이 남지 않는다", !all.includes("sk-ant-oat01") && !all.includes("acct-1") && (await audits()).some((x) => x.op === "share" && x.actor === "u1"), (await audits()).slice(0, 3)); }
  await logout("u1"); logins.forget("u1");
});
