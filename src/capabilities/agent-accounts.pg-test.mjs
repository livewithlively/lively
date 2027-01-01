// 에이전트의 바깥 앱 계정(#6818) — 진짜 DB · 진짜 금고 · 진짜 도구 판정으로 잰다. 바깥 앱에는 닿지 않는다(로그인의 돌아오는 답은 중계가 주는 꼴로 넣는다).
//  실행: npm run build && ITEMS_DATABASE_URL=… node src/capabilities/agent-accounts.pg-test.mjs   (전용 DB 를 만들고 지운다 — 슈퍼유저 DSN)
//  이게 틀리면: 책임자가 아닌 사람이나 세션의 AI 가 에이전트의 계정을 바꾸거나, 열쇠가 응답 · 감사 기록에 남거나, 사람의 칸에 저장되거나, 물러난 에이전트의 계정이 계속 산다.
//  사양: C1 켜진 바깥 앱만 — 도구 수 · 바깥에 쓰는 도구 수 · 공용 계정이 있나 · 관리자만 넣는 자격은 빠진다   C2 열쇠 넣기 — 그 에이전트의 칸에만 · 응답과 목록과 감사에 값이 없다 · 바깥에 쓰는 도구가 생긴다
//   C3 그 밖의 구성원 · 세션의 AI · 앱 · 실행 토큰 — 다섯 기능 모두 403 · 그대로   C4 켜져 있지 않은 앱(실행 계정 열쇠 포함)은 404 · 로그인 앱에 열쇠 · 열쇠 앱에 로그인 · 빈 값은 400
//   C5 로그인 — 돌아올 표식이 에이전트의 구성원을 싣는다 · 돌아온 답은 에이전트의 칸에 · 누른 사람의 칸은 비어 있다 · 수집은 켜지지 않는다 · 어느 계정인지 보인다
//   C6 끊기 — 같은 앱의 옛 칸까지 · 없으면 false · 공용 계정은 그대로   C7 멈추면 남고 물러나면 모두 지워진다 · 다른 에이전트의 것은 그대로 · 감사에 남는다 · 물러난 뒤에 끝난 로그인은 남기지 않는다
//   C11 넣어 둔 뒤에 꺼진 앱 — 보이고 끊을 수만 있다 · AI 계정의 열쇠는 나오지 않는다
//   C12 관리자의 감사 목록 — 따로 고르지 않아도 계정을 잇고 끊은 일이 보인다
//   C8 물러난 에이전트에는 넣지 못한다 · 넣는 순간에 물러나도 남지 않는다   C9 암호화 열쇠가 없으면 503   C10 없는 에이전트 404 · 기능을 끄면 404 · 구성원이 없던 옛 에이전트는 만들어 넣는다
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_accounts_6818"; process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const su = new pg.Client({ connectionString: BASE }); await su.connect(); await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED", "MICROSOFT_OAUTH_RELAY_URL"]) delete process.env[k];
process.env.GOOGLE_OAUTH_RELAY_URL = "https://relay.example.invalid/google";   // 매니지드와 같은 길 — 로그인 주소와 교환을 중계가 맡는다
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
await (await import(`${D}/boot/schemas.js`)).initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`), { upsertMember } = await import(`${D}/org/store/members.js`), record = await import(`${D}/v6/record/index.js`), { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { agentAccountCapabilities } = await import(`${D}/capabilities/agent-accounts.js`), { memberOfAgentKey } = await import(`${D}/v6/record/agent-member.js`), broker = await import(`${D}/org/credentials/oauth-broker.js`);
const { GATEWAY_OWNER, getMemberSecret, memberOwner, setMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`), { sharedAppTools } = await import(`${D}/mcp/dynamic-tools.js`), { eligibleMember } = await import(`${D}/capabilities/connect-autostart.js`), { getMember } = await import(`${D}/org/store/members.js`);

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const J = JSON.stringify, chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why ?? "")}`); } };
const sql = async (t, p = []) => (await itemsPool.query(t, p)).rows, BOSS = "ac-boss", SP = "ac-sponsor", OTHER = "ac-other", [KEY, KEY2] = [1, 2].map((n) => ["figd", "pgt", "secret", "key", n].join("_"));   // 조각으로 잇는다 — 비밀 값 검사가 시험 값을 진짜로 본다
const NAMES = ["agent_accounts", "agent_account_connect", "agent_account_key_set", "agent_account_key_verify", "agent_account_disconnect"];
try {
  for (const [id, admin] of [[BOSS, true], [SP], [OTHER]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: id }], ...(admin ? { scopes: ["items", "context", "memory", "admin", "runtime"] } : {}) }, "pgt");
  await setAgentRecordEnabled(true, "pgt", "pgt");
  const define = (o) => record.call("agent_define", { surface: "web", member: BOSS, admin: true }, { sponsor_member: SP, charter_md: "시험", reason: "시험", apply: true, ...o });
  await define({ key: "ac-a", name: "가온" }); await define({ key: "ac-b", name: "나래" });
  //  켜진 바깥 앱 — 피그마(열쇠) · 구글(로그인) · 위키 서버(열쇠). 꺼진 앱(집하)과 관리자만 넣는 자격(역할)은 나오지 않아야 한다.
  await sql(`UPDATE org_tool SET enabled = false`);
  const tool = (name, kind, level, on = true) => sql(`INSERT INTO org_tool(name, kind, title, description, method, url, scope, level, enabled, auth_kind, auth_scope_key) VALUES ($1, 'http_proxy', $1, '시험', $5, 'https://api.example.invalid/x', 'items', $3, $4, $2, '')`, [name, kind, level, on, level === "L2" ? "POST" : "GET"]);
  for (const t of [["pgt_figma_read", "figma_token", "L0"], ["pgt_figma_list", "figma_token", "L0"], ["pgt_figma_write", "figma_token", "L2"], ["pgt_google_read", "google_oauth", "L0"], ["pgt_off_read", "gitlab_pat", "L0", false], ["pgt_role_read", "aws_role_arn", "L0"]]) await tool(...t);
  await sql(`INSERT INTO org_mcp_server(name, transport, url, enabled, mode, scope, level, tools_snapshot, auth_mode, auth_kind) VALUES ('wiki', 'http', 'https://wiki.example.invalid/mcp', true, 'proxy', 'items', 'L1', $1, 'bearer', 'wiki_token')`, [J([{ name: "a" }, { name: "b" }, { name: "create_page" }])]);
  await setMemberSecret(GATEWAY_OWNER, "wiki_token", "", { secret: "공용 위키 열쇠" }, BOSS);

  const user = (id, o = {}) => ({ userId: id, email: "", scopes: id === BOSS ? ["items", "context", "memory", "admin", "runtime"] : ["items", "context", "memory"], projects: ["*"], tokenSource: "session", ...o });
  const call = async (name, input, u = user(SP), ctx = { source: "web" }) => { try { return await agentAccountCapabilities.find((c) => c.name === name).handler(input, u, ctx); } catch (e) { return { err: e?.status ?? String(e), code: e?.body?.code, msg: String(e?.message ?? "") }; } };
  const view = (agent = "ac-a", u) => call("agent_accounts", { agent }, u), row = async (kind, agent) => (await view(agent)).accounts?.find((x) => x.kind === kind), put = (o, u, ctx) => call("agent_account_key_set", { agent: "ac-a", kind: "figma_token", secret: KEY, ...o }, u, ctx), drop = (o, u, ctx) => call("agent_account_disconnect", { agent: "ac-a", kind: "figma_token", ...o }, u, ctx);
  const own = async (agent, kind, scope = "") => (await getMemberSecret(memberOwner(await memberOfAgentKey(agent)), kind, scope))?.secret ?? null, log = async (from = 0) => (await sql(`SELECT entity_key, op, before, after, actor FROM org_content_audit WHERE entity = 'agent_account' ORDER BY id`)).slice(from);
  const tools = async (agent = "ac-a") => (await sharedAppTools({ kind: "agent", memberId: await memberOfAgentKey(agent) })).map((t) => t.name).sort();

  const v1 = await view(), shape = (v) => v.accounts?.map((x) => `${x.server ?? "-"}:${x.kind}:${x.tools}:${x.writes}:${x.shared}:${x.own ? "own" : "none"}`).sort().join(" ");
  chk("C1 열쇠로 붙는 외부 도구 서버는 등록한 이름이 온다 — 화면이 자격의 종류를 이름으로 보이지 않게", v1.accounts.find((a) => a.kind === "wiki_token")?.name === "wiki" && v1.accounts.find((a) => a.kind === "figma_token")?.name === null, v1.accounts.map((a) => [a.kind, a.name]));
  chk("C1 켜진 바깥 앱만 — 도구 수와 바깥에 쓰는 도구 수, 공용 계정이 있는지", v1.encryption_ready === true && shape(v1) === "-:figma_token:3:1:false:none -:wiki_token:3:1:true:none google:google_oauth:1:0:false:none", v1);

  const t0 = await tools(), k2 = await put({ label: "  에이전트용  ", secret: `${KEY}` }), v2 = await row("figma_token"), t2 = await tools(), l2 = await log();
  chk("★ C2 열쇠는 그 에이전트의 칸에만 들어간다 — 다른 에이전트와 넣은 사람의 칸은 비어 있다", k2.saved === true && (await own("ac-a", "figma_token")) === KEY && (await own("ac-b", "figma_token")) === null && !(await getMemberSecret(memberOwner(SP), "figma_token", "")), k2);
  chk("★ C2 응답 · 목록 · 감사에 열쇠 값이 없다 · 누가 넣었는지 남는다", v2.own?.label === "에이전트용" && !!v2.own.at && !J([k2, v2, l2]).includes(KEY) && l2.length === 1 && l2[0].op === "insert" && l2[0].entity_key === "ac-a/figma_token" && l2[0].actor === SP && l2[0].after?.kind === "figma_token" && l2[0].after.how === "key" && Object.keys(l2[0].after).length === 3, { v2, l2 });
  chk("★ C2 넣으면 그 앱의 도구가 생긴다 — 바깥에 쓰는 도구까지", !t0.some((n) => n.startsWith("pgt_figma")) && ["pgt_figma_list", "pgt_figma_read", "pgt_figma_write"].every((n) => t2.includes(n)), [t0, t2]);
  const again = await put({ secret: KEY2 }, user(BOSS)), l2b = await log(1);
  chk("C2 다시 넣으면 바뀐다 · 관리자도 넣는다", again.saved === true && (await own("ac-a", "figma_token")) === KEY2 && l2b.length === 1 && l2b[0].op === "update" && l2b[0].actor === BOSS && !J(l2b).includes(KEY2), l2b);

  const who = [["책임자가 아닌 구성원", user(OTHER), undefined], ["세션의 AI", user(SP, { tokenSource: "db" }), { source: "mcp" }], ["앱", user(SP, { appId: "pgt-app" }), { source: "web" }], ["실행 토큰", user(SP, { tokenSource: "db", run: { id: "r1" } }), { source: "web" }]], seen = {};
  for (const [name, u, ctx] of who) seen[name] = await Promise.all(NAMES.map((n) => call(n, { agent: "ac-a", kind: n === "agent_account_connect" ? "google_oauth" : "figma_token", secret: "남이 넣은 값" }, u, ctx)));
  const adminLog = await (await import(`${D}/capabilities/delivery/audit.js`)).auditCapabilities.find((c) => c.name === "org_audit_list").handler({ limit: 100 });
  chk("★ C12 관리자의 감사 목록에 누가 에이전트의 계정을 이었는지 따로 고르지 않아도 보인다 — 코드 저장소 자격도 같은 목록이다", adminLog.rows.filter((r) => r.entity === "agent_account").map((r) => `${r.op} ${r.entity_key} ${r.actor}`).join() === `update ac-a/figma_token ${BOSS},insert ac-a/figma_token ${SP}` && ["agent_account", "agent_git_credential"].every((e) => adminLog.entityOptions.includes(e)), adminLog.rows.slice(0, 4));
  chk("★ C3 책임자와 관리자가 화면에서만 — 그 밖에는 보지도 넣지도 끊지도 못한다", Object.values(seen).every((xs) => xs.every((x) => x.err === 403)) && (await own("ac-a", "figma_token")) === KEY2 && (await log()).length === 2, seen);

  const bad = { 꺼진앱: await put({ kind: "gitlab_pat" }), 실행계정: await put({ kind: "claude_setup_token" }), 코덱스: await put({ kind: "codex_auth" }), 역할: await put({ kind: "aws_role_arn" }), 다른칸: await put({ scope_key: "other" }), 모름: await put({ kind: undefined }) }, bad2 = { 로그인앱에열쇠: await put({ kind: "google_oauth" }), 열쇠앱에로그인: await call("agent_account_connect", { agent: "ac-a", kind: "figma_token" }), 빈값: await put({ secret: "   " }), 이상한부속: await put({ meta: ["x"] }) };
  chk("★ C4 켜져 있지 않은 앱의 자격은 받지 않는다 — 에이전트를 돌리는 AI 계정의 열쇠도", Object.values(bad).every((x) => x.err === 404) && (await sql(`SELECT kind FROM member_secret WHERE owner = $1`, [memberOwner(await memberOfAgentKey("ac-a"))])).map((r) => r.kind).join() === "figma_token", bad);
  chk("C4 로그인 앱과 열쇠 앱의 길이 갈린다 · 빈 값은 받지 않는다", Object.values(bad2).every((x) => x.err === 400) && (await own("ac-a", "figma_token")) === KEY2, bad2);

  const fired = []; broker.onAppConnected(async (app, m) => { fired.push([app, m, eligibleMember(await getMember(m))]); });
  const c5 = await call("agent_account_connect", { agent: "ac-a", kind: "google_oauth" }), agentA = await memberOfAgentKey("ac-a"), stateTok = c5.authorization_url ? new URL(c5.authorization_url).searchParams.get("state") : "", st = stateTok ? broker.verifyState(stateTok) : null;
  chk("★ C5 로그인 주소의 표식이 에이전트의 구성원을 싣는다 — 누른 사람이 아니다", c5.authorized === false && c5.authorization_url.startsWith("https://relay.example.invalid/google") && st?.m === agentA && st?.s === "google", "저장할 계정이 다릅니다");
  const { withBrowserConsent } = await import("../../dist/auth/browser-consent.js");
  const { sessionCookie } = await import("../../dist/auth/sessions.js");
  const headers = { cookie: sessionCookie(crypto.randomUUID(), new Date(Date.now()+60000)).split(";")[0] };
  const finish = async id => withBrowserConsent(stateTok, headers, async () => true, async () => user(id)).catch(e => e.status);
  chk("C5 로그인 시작자만 그 에이전트의 계정으로 연결을 마칠 수 있다",
    st.by === SP && await finish(SP) === true && await finish(BOSS) === 403 && await finish(OTHER) === 403);
  await sql("UPDATE agent SET sponsor_member=$2 WHERE member_id=$1", [agentA, OTHER]);
  chk("C5 로그인 도중 책임자가 바뀌면 이전 책임자에게 허용하지 않는다", await finish(SP) === 403);
  await sql("UPDATE agent SET sponsor_member=$2 WHERE member_id=$1", [agentA, SP]);
  const idToken = `x.${Buffer.from(J({ email: "bot@example.invalid", sub: "g-1" })).toString("base64url")}.x`, saved5 = await broker.completeGoogleInstall(stateTok, { access_token: "ya29.pgt", refresh_token: "1//pgt", expires_in: 3600, scope: "openid", token_type: "Bearer", id_token: idToken }, "cp-relay").catch((e) => ({ err: String(e?.message ?? e) }));
  const v5 = await row("google_oauth"), l5 = await log(2);
  chk("★ C5 허용하면 에이전트의 칸에 저장된다 — 누른 사람의 칸은 비어 있고, 그 계정의 자료를 모으기 시작하지 않는다", saved5.ok === true && saved5.memberId === agentA && !!(await own("ac-a", "google_oauth")) && !(await getMemberSecret(memberOwner(SP), "google_oauth", "")) && J(fired) === J([["google", agentA, false]]), [saved5, fired]);
  chk("C5 어느 계정으로 붙었는지 보인다 · 로그인을 시작한 사람이 감사에 남는다 · 토큰은 나오지 않는다", v5?.own?.account === "bot@example.invalid" && l5.length === 1 && l5[0].actor === SP && l5[0].after?.how === "login" && !J([v5, l5, c5]).includes("ya29") && (await tools()).includes("pgt_google_read"), [v5, l5]);

  await setMemberSecret(memberOwner(agentA), "google_drive_oauth", "", { secret: "옛 칸의 토큰" }, SP); const d6 = await drop({ kind: "google_oauth" }), d6b = await drop({ kind: "google_oauth" }), d6c = await drop({ kind: "wiki_token" }), l6 = await log(3);
  chk("★ C6 끊으면 같은 앱의 옛 칸까지 지워져 도구가 사라진다 · 없으면 지운 것이 없다고 말한다 · 공용 계정은 그대로", d6.disconnected === true && d6b.disconnected === false && d6c.disconnected === false && (await own("ac-a", "google_oauth")) === null && (await own("ac-a", "google_drive_oauth")) === null && !(await tools()).includes("pgt_google_read") && (await getMemberSecret(GATEWAY_OWNER, "wiki_token", ""))?.secret === "공용 위키 열쇠" && l6.length === 1 && l6[0].op === "delete", [d6, d6b, d6c, l6]);

  await put({ agent: "ac-b" }); await define({ key: "ac-a", stage: "paused" }); const paused = await own("ac-a", "figma_token"), l7n = (await log()).length;
  await define({ key: "ac-a", stage: "retired" }); await new Promise((r) => setTimeout(r, 300)); const gone = await own("ac-a", "figma_token"), others = await own("ac-b", "figma_token"), l7 = await log(l7n);
  chk("★ C7 멈추면 남고, 물러나면 지워진다 — 다른 에이전트의 것은 그대로고 감사에 남는다", paused === KEY2 && gone === null && others === KEY && l7.length === 1 && l7[0].op === "delete" && l7[0].entity_key === "ac-a/figma_token" && l7[0].actor === BOSS && l7[0].after === null, [paused, gone, others, l7]);
  const r8 = [await put({}), await call("agent_account_connect", { agent: "ac-a", kind: "google_oauth" })], still8 = await sql(`SELECT 1 FROM member_secret WHERE owner = $1`, [memberOwner(agentA)]);
  chk("C8 물러난 에이전트에는 넣지 못한다", r8.every((x) => x.err === 409 && x.code === "retired") && still8.length === 0, r8);
  //  로그인 창을 열어 둔 사이에 물러났다 — 표식은 아직 살아 있어 물러난 뒤에 토큰이 들어온다.
  const late = await broker.completeGoogleInstall(stateTok, { access_token: "ya29.late", refresh_token: "1//late", expires_in: 3600, scope: "openid", token_type: "Bearer", id_token: idToken }, "cp-relay").catch((e) => String(e?.message ?? e)), lateLeft = await sql(`SELECT kind FROM member_secret WHERE owner = $1`, [memberOwner(agentA)]);
  chk("★ C7 로그인 창을 열어 둔 사이에 물러났으면 늦게 들어온 계정이 남지 않고, 그렇게 말한다", /로그인하는 사이에 물러난 에이전트/.test(String(late)) && lateLeft.length === 0, [late, lateLeft]);
  //  배포 중의 옛 판이 받아 남긴 토큰이 있으면 다시 일하게 할 때 지운다.
  await setMemberSecret(memberOwner(agentA), "google_oauth", "", { secret: "옛 판이 남긴 토큰" }, SP); await define({ key: "ac-a", stage: "working" }); await new Promise((r) => setTimeout(r, 300));
  chk("★ C7 물러난 동안 남은 토큰은 다시 일하게 할 때 지운다", (await own("ac-a", "google_oauth")) === null, "남았다");
  await put({}); await define({ key: "ac-a", stage: "paused" }); await define({ key: "ac-a", stage: "working" }); chk("C7 멈췄다 다시 일하게 하면 그대로 남는다", (await own("ac-a", "figma_token")) === KEY, await own("ac-a", "figma_token"));

  await define({ key: "ac-race", name: "겹침" }); const other = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL }); await other.connect(); await other.query("BEGIN"); await other.query(`UPDATE agent SET stage = 'retired' WHERE key = 'ac-race'`); await other.query(`DELETE FROM member_secret WHERE owner = $1`, [memberOwner(await memberOfAgentKey("ac-race"))]);
  let waited = true; const racing = put({ agent: "ac-race", secret: "늦은 열쇠" }).then((r) => { waited = false; return r; }); await new Promise((r) => setTimeout(r, 500)); const held = waited; await other.query("COMMIT"); const raced = await racing; await other.end();
  chk("★ C8 넣는 순간에 물러나도 열쇠가 남지 않는다", held && raced.err === 409 && raced.code === "retired" && (await own("ac-race", "figma_token")) === null, [held, raced]);

  //  계정을 넣어 둔 뒤에 관리자가 앱을 껐다 — 자격은 남아 있고, 다시 켜면 그대로 쓴다.
  await setMemberSecret(memberOwner(agentA), "google_oauth", "", { secret: "구글 토큰" }, SP); await setMemberSecret(memberOwner(agentA), "claude_setup_token", "", { secret: "AI 계정의 열쇠" }, BOSS); await sql(`UPDATE org_tool SET enabled = false WHERE auth_kind IN ('figma_token', 'google_oauth')`);
  const v11 = (await view()).accounts, f11 = v11.find((x) => x.kind === "figma_token"), g11 = v11.find((x) => x.kind === "google_oauth"), no11 = [await put({}), await call("agent_account_connect", { agent: "ac-a", kind: "google_oauth" }), await call("agent_account_key_verify", { agent: "ac-a", kind: "figma_token" }), await drop({ kind: "claude_setup_token" })], other11 = await drop({ agent: "ac-race" });
  chk("★ C11 넣어 둔 뒤에 꺼진 앱도 보인다 — 새로 넣거나 확인하지는 못한다 · AI 계정의 열쇠는 바깥 앱이 아니다 · 넣은 적 없는 에이전트에게는 없는 앱이다", f11?.off === true && !!f11.own && f11.tools === 0 && g11?.off === true && g11.server === "google" && v11.find((x) => x.kind === "wiki_token").off === false && !v11.some((x) => x.kind === "claude_setup_token") && no11.every((x) => x.err === 404) && other11.err === 404, [v11, no11, other11]);
  const d11 = [await drop({}), await drop({ kind: "google_oauth" })], after11 = (await view()).accounts.map((x) => x.kind);
  chk("★ C11 꺼진 앱의 계정도 끊는다", d11.every((x) => x.disconnected === true) && (await own("ac-a", "figma_token")) === null && (await own("ac-a", "google_oauth")) === null && after11.join() === "wiki_token", [d11, after11]);
  await sql(`UPDATE org_tool SET enabled = true WHERE auth_kind IN ('figma_token', 'google_oauth')`); await sql(`DELETE FROM member_secret WHERE owner = $1 AND kind = 'claude_setup_token'`, [memberOwner(agentA)]); await put({});

  const key = process.env.CONNECTOR_SECRET_KEY; delete process.env.CONNECTOR_SECRET_KEY; const v9 = await view(), c9 = await call("agent_account_connect", { agent: "ac-a", kind: "google_oauth" }), p9 = await put({ secret: "x" }); process.env.CONNECTOR_SECRET_KEY = key;
  chk("C9 암호화 열쇠가 없는 배포 — 넣지 않고 그렇게 말한다", v9.encryption_ready === false && c9.err === 503 && p9.err >= 400 && (await own("ac-a", "figma_token")) === KEY, [v9.encryption_ready, c9, p9]);
  const n10 = await Promise.all(NAMES.map((n) => call(n, { agent: "ac-none", kind: "figma_token", secret: "x" })));
  await define({ key: "ac-old", name: "옛 에이전트" }); const oldId = await memberOfAgentKey("ac-old"); await sql(`UPDATE agent SET member_id = NULL WHERE key = 'ac-old'`); await sql(`DELETE FROM org_member WHERE id = $1`, [oldId]); const o1 = await view("ac-old"), o0 = await drop({ agent: "ac-old" }), o2 = await put({ agent: "ac-old" });
  chk("C10 없는 에이전트는 404 · 구성원이 아직 없던 에이전트는 만들어 넣는다", n10.every((x) => x.err === 404) && o1.accounts?.length === 3 && o0.disconnected === false && o2.saved === true && (await own("ac-old", "figma_token")) === KEY, [n10, o1, o0, o2]);
  const ver = await call("agent_account_key_verify", { agent: "ac-a", kind: "wiki_token" }); chk("확인하는 길이 없는 종류는 그렇게 말한다", ver.ok === null && ver.supported === false, ver);
  await setAgentRecordEnabled(false, "pgt", "pgt"); const off = await Promise.all(NAMES.map((n) => call(n, { agent: "ac-a", kind: "figma_token", secret: "x" }))); await setAgentRecordEnabled(true, "pgt", "pgt"); chk("C10 에이전트 기능을 끈 워크스페이스 — 모두 404", off.every((x) => x.err === 404), off);
} catch (e) { fail++; console.error("FAIL 예외 —", e?.stack || e); }
finally { await itemsPool.end().catch(() => {}); await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.end().catch(() => {}); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
