// 에이전트의 코드 저장소 자격(#6667) — 진짜 DB · 진짜 도구 판정으로 잰다. 실행의 홈에 실리는지는 agent-runtime/job-executor.pg-test H11 이 본다.
//  실행: npm run build && ITEMS_DATABASE_URL=… node src/capabilities/agent-git.pg-test.mjs   (전용 DB 를 만들고 지운다 — 슈퍼유저 DSN)
//  이게 틀리면: 책임자가 아닌 사람이나 세션의 AI 가 토큰을 넣고 바꾸거나, 토큰이 응답 · 감사 기록에 남거나, 물러난 에이전트의 토큰이 계속 산다.
//  사양: K1 HTTPS 넣기 — 응답 · 목록 · 감사에 토큰이 없다 · 누가 언제   K2 SSH — 공개키만   K3 같은 host 에 다시 — 한 줄로 바뀐다(종류를 바꿔도) · 넣은 사람도 새것
//   K4 그 밖의 구성원 · 세션의 AI · 앱 · 실행 토큰 — 보기 · 넣기 · 지우기 모두 403   K5 지우기 — 없는 host 는 deleted false   K6 감사 — host · 종류만
//   K7 물러나면 모두 지워지고 감사에 남는다 · 멈춤이면 남는다 · 다시 일하게 해도 돌아오지 않는다 · 넣는 순간에 물러나도 남지 않는다   K9 빈 토큰 · 이상한 host · 모르는 kind — 400 · 그대로
//   K10 암호화 열쇠가 없으면 503 · encryption_ready false   K11 없는 에이전트 404 · 구성원이 없던 옛 에이전트는 만들어 넣는다 · 물러난 에이전트 409   K12 다른 에이전트의 것과 섞이지 않는다
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_git_6667"; process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const su = new pg.Client({ connectionString: BASE }); await su.connect(); await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
await (await import(`${D}/boot/schemas.js`)).initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`), { upsertMember } = await import(`${D}/org/store/members.js`), record = await import(`${D}/v6/record/index.js`), { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { agentGitCapabilities } = await import(`${D}/capabilities/agent-git.js`), { getGitSecret, memberOwner } = await import(`${D}/org/credentials/git-credential-store.js`), { memberOfAgentKey } = await import(`${D}/v6/record/agent-member.js`);

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const J = JSON.stringify, chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why ?? "")}`); } };
const sql = async (t, p = []) => (await itemsPool.query(t, p)).rows, BOSS = "gc-boss", SP = "gc-sponsor", OTHER = "gc-other", TOKEN = "ghp_pgt_secret_token_1", TOKEN2 = "glpat-pgt-secret-2";
try {
  for (const [id, admin] of [[BOSS, true], [SP], [OTHER]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: id }], ...(admin ? { scopes: ["items", "context", "memory", "admin", "runtime"] } : {}) }, "pgt");
  await setAgentRecordEnabled(true, "pgt", "pgt");
  const define = (o) => record.call("agent_define", { surface: "web", member: BOSS, admin: true }, { sponsor_member: SP, charter_md: "시험", reason: "시험", apply: true, ...o });
  await define({ key: "gc-a", name: "가온" }); await define({ key: "gc-b", name: "나래" });
  const user = (id, o = {}) => ({ userId: id, email: "", scopes: id === BOSS ? ["items", "context", "memory", "admin", "runtime"] : ["items", "context", "memory"], projects: ["*"], tokenSource: "session", ...o });
  const call = async (name, input, u = user(SP), ctx = { source: "web" }) => { try { return await agentGitCapabilities.find((c) => c.name === name).handler(input, u, ctx); } catch (e) { return { err: e?.status ?? String(e), code: e?.body?.code, msg: String(e?.message ?? "") }; } };
  const view = (agent = "gc-a", u) => call("agent_git_credentials", { agent }, u), put = (o, u, ctx) => call("agent_git_credential_set", { agent: "gc-a", ...o }, u, ctx), drop = (o, u, ctx) => call("agent_git_credential_delete", { agent: "gc-a", ...o }, u, ctx);
  const log = async () => sql(`SELECT entity_key, op, before, after, actor FROM org_content_audit WHERE entity = 'agent_git_credential' ORDER BY id`), kept = async (key, host = "github.com") => getGitSecret(memberOwner(await memberOfAgentKey(key)), host);

  const same = (v) => J(v.credentials.map(({ last_used_at: _, ...c }) => c));   // 마지막으로 쓴 때는 시험이 값을 꺼내 볼 때마다 바뀐다
  const e0 = await view(), k1 = await put({ kind: "https", token: `  ${TOKEN}\n`, username: "bot", label: "lively 레포만" }), v1 = await view();
  chk("K1 HTTPS 토큰 — 저장되고 누가 언제 넣었는지 보인다 · 응답과 목록에 토큰이 없다", J(e0.credentials) === "[]" && e0.encryption_ready === true && k1.credential?.host === "github.com" && k1.credential.kind === "https" && k1.public_key === undefined && v1.credentials.length === 1 && v1.credentials[0].username === "bot" && v1.credentials[0].label === "lively 레포만" && v1.credentials[0].created_by === SP && !!v1.credentials[0].created_at
    && (await kept("gc-a"))?.https_token === TOKEN && !J([k1, v1]).includes(TOKEN), [e0, k1, v1]);
  const k2 = await put({ kind: "ssh", host: "Git.Example.com" }, user(BOSS)), v2 = await view(), sec2 = await kept("gc-a", "git.example.com");
  chk("K2 SSH — 만들어 준 공개키만 돌려준다 · 관리자도 넣는다", /^ssh-ed25519 /.test(k2.public_key ?? "") && v2.credentials.map((c) => `${c.host}:${c.kind}:${c.created_by}`).join() === `git.example.com:ssh:${BOSS},github.com:https:${SP}` && v2.credentials[0].ssh_public_key === k2.public_key && /PRIVATE KEY/.test(sec2?.ssh_private_key ?? "") && !/PRIVATE KEY/.test(J([k2, v2])), [k2, v2]);
  const k3 = await put({ kind: "ssh" }, user(BOSS)), v3 = await view(), sec3 = await kept("gc-a");
  chk("K3 같은 host 에 다시 넣으면 한 줄로 바뀐다 — 앞의 토큰은 남지 않고, 넣은 사람도 새 사람이다", v3.credentials.length === 2 && v3.credentials[1].kind === "ssh" && v3.credentials[1].created_by === BOSS && v3.credentials[1].username === null && sec3.https_token === null && sec3.ssh_public_key === k3.public_key, [v3, k3]);

  const n4 = (await log()).length, who = { "다른 구성원": [user(OTHER)], "세션의 AI(책임자)": [user(SP), { source: "mcp" }], "로그인 토큰이 아닌 책임자": [user(SP, { tokenSource: "bearer" }), { source: "rest" }], "앱": [user(SP, { appId: "crm" })], "에이전트의 실행": [user(await memberOfAgentKey("gc-a"), { toolCeiling: ["agent_git_credential_set"], tokenSource: "bearer" })] }, r4 = {};
  for (const [n, [u, ctx]] of Object.entries(who)) r4[n] = [await call("agent_git_credentials", { agent: "gc-a" }, u, ctx), await put({ kind: "https", token: "훔친 토큰" }, u, ctx), await drop({}, u, ctx)].map((x) => x.err ?? "통과");
  chk("K4 책임자 · 관리자가 화면에서 부른 것이 아니면 보기 · 넣기 · 지우기가 모두 거절된다 · 아무것도 바뀌지 않는다", Object.values(r4).every((x) => x.every((s) => s === 403)) && same(await view()) === same(v3) && (await log()).length === n4, r4);
  const r9 = [await put({ kind: "https", token: "  " }), await put({ kind: "https" }), await put({ kind: "ftp", token: "x" }), await put({ token: "x" }), await put({ kind: "https", token: "x", host: "github.com/evil path" }), await drop({ host: "a b" })];
  chk("K9 빈 토큰 · 모르는 종류 · 이상한 host 는 400 이고 아무것도 바뀌지 않는다", r9.every((x) => x.err === 400) && same(await view()) === same(v3) && (await log()).length === n4, r9);
  const k5 = [await drop({ host: "git.example.com" }), await drop({ host: "git.example.com" }), await drop({ host: "none.example.com" })], v5 = await view();
  chk("K5 지우면 없어지고, 없는 것을 지우면 false", J(k5) === J([{ deleted: true }, { deleted: false }, { deleted: false }]) && v5.credentials.map((c) => c.host).join() === "github.com" && (await kept("gc-a", "git.example.com")) === null, [k5, v5]);
  const l6 = await log();
  chk("K6 감사 — 넣고 바꾸고 지운 것이 host 와 종류만으로 남는다", l6.map((x) => `${x.entity_key}:${x.op}:${x.actor}`).join(" ") === `gc-a/github.com:insert:${SP} gc-a/git.example.com:insert:${BOSS} gc-a/github.com:update:${BOSS} gc-a/git.example.com:delete:${SP}` && l6.every((x) => [x.before, x.after].every((v) => v === null || Object.keys(v).sort().join() === "host,kind")) && !new RegExp(`${TOKEN}|PRIVATE|ssh-ed25519`).test(J(l6)), l6);

  await call("agent_git_credential_set", { agent: "gc-b", kind: "https", token: TOKEN2 }); const v12 = [await view("gc-a"), await view("gc-b")];
  chk("K12 에이전트마다 따로다", v12[0].credentials[0].kind === "ssh" && v12[1].credentials[0].kind === "https" && (await kept("gc-b")).https_token === TOKEN2 && (await kept("gc-a")).https_token === null, v12);
  await define({ key: "gc-b", stage: "paused" }); const paused = await view("gc-b"); await define({ key: "gc-b", stage: "working" }); const back = await view("gc-b"), n7 = (await log()).length; await define({ key: "gc-b", stage: "retired" });
  const gone = await view("gc-b"), left = await sql(`SELECT owner, host FROM git_credential ORDER BY owner`), l7 = (await log()).slice(n7), r11 = await call("agent_git_credential_set", { agent: "gc-b", kind: "https", token: "x" });
  chk("K7 멈추면 남고, 물러나면 지워진다 — 다른 에이전트의 것은 그대로고 감사에 남는다", paused.credentials.length === 1 && back.credentials.length === 1 && J(gone.credentials) === "[]" && left.length === 1 && left[0].host === "github.com" && l7.length === 1 && l7[0].op === "delete" && l7[0].entity_key === "gc-b/github.com" && l7[0].actor === BOSS && l7[0].after === null, { paused, back, gone, left, l7 });
  //  넣는 순간에 물러난다 — 물러나는 트랜잭션이 자격을 지운 뒤 아직 커밋하지 않은 사이에 새 자격이 들어온다.
  await define({ key: "gc-race", name: "겹침" }); const other = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL }); await other.connect(); await other.query("BEGIN"); await other.query(`UPDATE agent SET stage = 'retired' WHERE key = 'gc-race'`); await other.query(`DELETE FROM git_credential WHERE owner = $1`, [memberOwner(await memberOfAgentKey("gc-race"))]);
  let settledEarly = true; const racing = call("agent_git_credential_set", { agent: "gc-race", kind: "https", token: "늦은 토큰" }).then((r) => { settledEarly = settledEarly && false; return r; }); await new Promise((r) => setTimeout(r, 400)); const waited = settledEarly; await other.query("COMMIT"); const raced = await racing; await other.end();
  chk("K7c 넣는 순간에 물러나도 자격이 남지 않는다", waited && raced.err === 409 && raced.code === "retired" && (await kept("gc-race")) === null, { waited, raced });
  await define({ key: "gc-b", stage: "working" }); const again = await view("gc-b");
  chk("K7b 다시 일하게 해도 지운 자격은 돌아오지 않는다 · K11 물러난 에이전트에는 넣지 못한다", J(again.credentials) === "[]" && r11.err === 409 && r11.code === "retired", { again, r11 });
  await define({ key: "gc-old", name: "옛 에이전트" }); const oldId = await memberOfAgentKey("gc-old"); await sql(`UPDATE agent SET member_id = NULL WHERE key = 'gc-old'`); await sql(`DELETE FROM org_member WHERE id = $1`, [oldId]);
  const o1 = await view("gc-old"), o2 = await call("agent_git_credential_set", { agent: "gc-old", kind: "https", token: "t-old" }), o3 = await view("gc-old"), none = [await view("gc-none"), await call("agent_git_credential_set", { agent: "gc-none", kind: "ssh" })];
  chk("K11 없는 에이전트는 404 · 구성원이 아직 없던 에이전트는 만들어 넣는다", none.every((x) => x.err === 404) && J(o1.credentials) === "[]" && o2.credential?.host === "github.com" && o3.credentials.length === 1 && !!(await memberOfAgentKey("gc-old")), { o1, o2, o3, none });
  const key = process.env.CONNECTOR_SECRET_KEY; delete process.env.CONNECTOR_SECRET_KEY; const v10 = await view(), p10 = await put({ kind: "https", token: "x" }); process.env.CONNECTOR_SECRET_KEY = key;
  chk("K10 암호화 열쇠가 없는 배포 — 넣지 않고 그렇게 말한다", v10.encryption_ready === false && p10.err === 503 && (await kept("gc-a")).ssh_public_key === k3.public_key, { v10, p10 });
  await setAgentRecordEnabled(false, "pgt", "pgt"); const off = [await view(), await put({ kind: "ssh" }), await drop({})]; await setAgentRecordEnabled(true, "pgt", "pgt"); chk("에이전트 기능을 끈 워크스페이스 — 모두 404", off.every((x) => x.err === 404), off);
} catch (e) { fail++; console.error("FAIL 예외 —", e?.stack || e); }
finally { await itemsPool.end().catch(() => {}); await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.end().catch(() => {}); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
