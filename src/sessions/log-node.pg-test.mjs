// 격리 실행(게스트)에서 연 대화의 기록 (#6706) — 실제 Postgres, 실제 라우트, 실제 훅으로 본다.
//    npm run build && ITEMS_DATABASE_URL=… node src/sessions/log-node.pg-test.mjs
// 그 안의 훅은 제 컴퓨터의 이름을 모르고 빈 이름(중앙)으로 올린다. 기록이 세션과 다른 이름에 있으면 저장 지점이 생기지 않아 옮기지도 이어받지도 못했다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { offlineLivelyEnv } from "../../kit/testlib/os-sandbox.mjs";

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(D + "/db/client.js"), { BearerVerifier } = await import(D + "/auth/bearer.js");
const { mintGuestKitToken } = await import(D + "/node/guest.js"), { mintToken } = await import(D + "/org/store.js");
const { registerSessionLogRoutes } = await import(D + "/sessions/session-log-routes.js"), { setClaudeSessionId, upsertSessionState } = await import(D + "/sessions/session-state.js");
const { appendSessionLog, moveSessionLogKey, readSessionLog, sessionLogWatermark } = await import(D + "/v6/session-log-store.js");
const HOOK = join(fileURLToPath(import.meta.url), "../../../kit/hooks/examples/session-log-capture.org-hook.mjs");

const ME = "__lognode_pg__", OTHER = "__lognode_pg2__", GUEST = "guest-lognodepg", root = mkdtempSync(join(tmpdir(), "log-node-")), sql = (q, p = []) => itemsPool.query(q, p);
const line = (who, text) => JSON.stringify({ type: who, uuid: text, timestamp: "2026-12-24T08:00:00.000Z", message: { role: who, content: who === "user" ? text : [{ type: "text", text }] } }) + "\n";
let base, server, was, guest, central, other, n = 0;

/** 격리 실행에서 연 세션 하나. 훅은 그 안에서 도는 것과 같이 홈의 토큰만 갖고 제 이름은 모른다. */
async function session(node = GUEST) {
  const box = `box-lognodepg-${String(++n).padStart(8, "0")}`, talk = `lognodepg-talk-${n}`, home = join(root, box), file = join(home, "projects", talk + ".jsonl");
  mkdirSync(join(home, ".lively"), { recursive: true }); mkdirSync(join(home, "projects")); writeFileSync(file, line("user", "안녕") + line("assistant", "네"));
  await upsertSessionState({ id: box, owner: ME, label: box, harness: "claude", dir: "/work", root_key: "shared", subpath: "", flags: {}, auto_approve: false, invites: [], project_id: null, project_src: null, node_id: node });
  await setClaudeSessionId(box, talk, ME);
  const hook = async (token = guest, more = { LIVELY_LOGCAP_BG_OFF: "1" }) => {
    const c = spawn(process.execPath, [HOOK], { cwd: root, stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: home, LIVELY_HARNESS: "claude", LIVELY_GATEWAY_URL: base, LIVELY_TOKEN: token,
      LIVELY_SESSION_ID: box, LIVELY_NODE_ID: "", CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", CLAUDE_SESSION_ID: "", LVLY_TENANT_SLUG: "", LIVELY_MODE: "", ...more } });
    c.stdin.end(JSON.stringify({ hook_event_name: "Stop", session_id: talk, transcript_path: file })); assert.equal(await new Promise((r) => c.on("exit", r)), 0);
  };
  return { box, talk, file, hook, say: (...t) => { for (const x of t) appendFileSync(file, line("assistant", x)); }, all: () => readFileSync(file, "utf8"),
    kept: async (node) => (await readSessionLog(node, talk)).data.toString("utf8"), to: async (place) => sql("UPDATE org_session_state SET node_id=$2 WHERE id=$1", [box, place]) };
}
const get = async (path, token, box) => { const r = await fetch(base + "/api/ui/v6/sessions/" + path, { headers: { authorization: "Bearer " + token, ...(box ? { "x-lively-session": box } : {}) } }); const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* 원문이다 */ } return { status: r.status, text: t, json }; };
const clean = async () => {
  for (const t of ["session_log_chunk", "session_log", "session_msg", "session_msg_cursor", "session_card", "session_purged", "session"]) await sql(`DELETE FROM ${t} WHERE session_id LIKE 'lognodepg-%'`);
  await sql("DELETE FROM org_session_state WHERE owner=$1", [ME]); await sql("DELETE FROM auth_token WHERE member_id=ANY($1)", [[ME, OTHER]]); await sql("DELETE FROM org_member WHERE id=ANY($1)", [[ME, OTHER]]);
};

before(async () => {
  await (await import(D + "/boot/schemas.js")).initAllSchemas(); await clean();
  for (const id of [ME, OTHER]) await sql(`INSERT INTO org_member(id,kind,display_name,state,scopes) VALUES($1,'human','pg','active','["items"]'::jsonb)`, [id]);
  await sql("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING"); was = (await sql("SELECT session_share FROM org_runtime_config WHERE id=1")).rows[0]?.session_share ?? null;
  await sql("UPDATE org_runtime_config SET session_share=$1::jsonb WHERE id=1", [JSON.stringify({ enabled: true, harnesses: ["claude"], scope: "tree", store: "slim", view_policy: "owner" })]);
  guest = await mintGuestKitToken({ id: GUEST, owner_member: ME }); [central, other] = [(await mintToken({ userId: ME, memberId: ME, scopes: ["items"], label: "중앙" })).token, (await mintToken({ userId: OTHER, memberId: OTHER, scopes: ["items"] })).token];
  const app = express(); app.use(express.json()); registerSessionLogRoutes(app, new BearerVerifier()); app.use((e, _q, r, _n) => r.status(e.status ?? 500).json({ error: e.message }));
  server = await new Promise((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); }); base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await sql("UPDATE org_runtime_config SET session_share=$1::jsonb WHERE id=1", [was && JSON.stringify(was)]).catch(() => {}); await clean(); await itemsPool.end(); rmSync(root, { recursive: true, force: true }); });

test("격리 실행에서 연 대화는 그 컴퓨터의 이름으로 쌓이고, 서브에이전트의 기록도 함께다", async () => {
  const s = await session(), subs = join(s.file.replace(/\.jsonl$/, ""), "subagents"); mkdirSync(subs, { recursive: true }); writeFileSync(join(subs, `lognodepg-sub-${n}.jsonl`), line("assistant", "하위"));
  await s.hook(); assert.equal(await s.kept(GUEST), s.all()); assert.equal(await sessionLogWatermark("", s.talk), 0); assert.ok(await sessionLogWatermark(GUEST, `lognodepg-sub-${n}`));
  s.say("둘째 답"); appendFileSync(join(subs, `lognodepg-sub-${n}.jsonl`), line("assistant", "하위 둘")); await s.hook();
  assert.equal(await s.kept(GUEST), s.all()); assert.equal((await readSessionLog(GUEST, `lognodepg-sub-${n}`)).data.toString("utf8").split("\n").length, 3);
});
test("앞서 빈 이름으로 쌓인 기록은 다음 답에서 그 컴퓨터의 이름으로 옮겨 잇는다", async () => {
  const s = await session(); await appendSessionLog({ nodeId: "", sessionId: s.talk, atOffset: 0, data: Buffer.from(s.all()), harness: "claude", owner: ME });
  s.say("다음 답"); await s.hook(); assert.equal(await s.kept(GUEST), s.all()); assert.equal(await sessionLogWatermark("", s.talk), 0);
});
test("긴 대화를 나눠 옮겨 잇는 동안에도 서브에이전트의 기록은 멈추지 않는다", async () => {
  // 8MB를 넘으면 첫 조각 다음은 훅이 뒤에서 올린다. 그동안 서브에이전트의 기록이 먼저 닿는다.
  const s = await session(), sub = `lognodepg-sub-${n}`, subs = join(s.file.replace(/\.jsonl$/, ""), "subagents"), f = join(subs, sub + ".jsonl"); mkdirSync(subs, { recursive: true }); writeFileSync(f, line("assistant", "하위"));
  s.say(...Array.from({ length: 9 }, (_, i) => `${i} ` + "a".repeat(1024 * 1024)));
  for (const [id, file, parent] of [[s.talk, s.file, null], [sub, f, s.talk]]) await appendSessionLog({ nodeId: "", sessionId: id, atOffset: 0, data: readFileSync(file), harness: "claude", owner: ME, parentSessionId: parent });
  s.say("다음 답"); appendFileSync(f, line("assistant", "하위 둘")); await s.hook(guest, { TMPDIR: root, LIVELY_LOGCAP_BG_QUIET_MS: "300" });
  for (const until = Date.now() + 20_000; await sessionLogWatermark(GUEST, s.talk) < statSync(s.file).size && Date.now() < until;) await new Promise((r) => setTimeout(r, 200));
  assert.equal(await sessionLogWatermark(GUEST, s.talk), statSync(s.file).size); assert.equal(await sessionLogWatermark("", s.talk), 0); await new Promise((r) => setTimeout(r, 900));
  appendFileSync(f, line("assistant", "하위 셋")); await s.hook(); assert.equal((await readSessionLog(GUEST, sub)).data.toString("utf8"), readFileSync(f, "utf8")); assert.equal(await sessionLogWatermark("", sub), 0);
});
test("중앙으로 옮겨 간 다음 되살아난 옛 자리의 기록은 중앙의 것에 섞이지 않고 가져가지도 않는다", async () => {
  const s = await session(); await s.hook(); const upto = s.all();
  await moveSessionLogKey({ from: GUEST, to: "", sessionId: s.talk, owner: ME, expectBytes: Buffer.byteLength(upto) }); await s.to(null);
  await s.hook(); assert.equal(await s.kept(""), upto, "내용이 같아도 이름을 되가져가지 않는다");
  s.say("옛 자리의 늦은 답"); await s.hook(); assert.equal(await s.kept(""), upto); assert.equal(await sessionLogWatermark(GUEST, s.talk), 0);
  const late = await fetch(`${base}/api/ui/v6/sessions/${s.talk}/log?at=${Buffer.byteLength(upto)}&node=&harness=claude`, { method: "POST", headers: { authorization: "Bearer " + guest, "x-lively-session": s.box, "content-type": "application/octet-stream" }, body: "늦은 줄\n" });
  assert.equal(late.status, 409); assert.equal(await s.kept(""), upto);
  // 중앙의 훅은 전처럼 빈 이름으로 잇는다.
  writeFileSync(s.file, upto + line("assistant", "중앙의 답")); await s.hook(central); assert.equal(await s.kept(""), s.all());
});
test("격리 실행 안에서도 중앙의 대화는 빈 이름으로 찾는다", async () => {
  const s = await session(), far = `lognodepg-far-${n}`, body = Buffer.from(line("user", "중앙의 대화")); await appendSessionLog({ nodeId: "", sessionId: far, atOffset: 0, data: body, harness: "claude", owner: ME });
  assert.equal((await get(`${far}/log/watermark?node=`, guest, s.box)).json.bytes, body.length); assert.equal((await get(`${far}/log?node=`, guest, s.box)).text, body.toString());
  const mac = `lognodepg-mac-${n}`; await appendSessionLog({ nodeId: "mac-lognodepg", sessionId: mac, atOffset: 0, data: body, harness: "claude", owner: ME });
  const head = (await get(`${mac}/log/watermark?node=&find=1`, guest, s.box)).json; assert.deepEqual([head.node, head.bytes], ["mac-lognodepg", body.length], "다른 컴퓨터의 대화도 찾는다");
});
test("완전 삭제한 대화를 새 이름으로 되살리지 않는다", async () => {
  const s = await session(); await sql("INSERT INTO session_purged(node_id,session_id,purged_by) VALUES ('',$1,$2)", [s.talk, ME]);
  await s.hook(); assert.equal(await sessionLogWatermark(GUEST, s.talk), 0); assert.equal(await sessionLogWatermark("", s.talk), 0);
});
test("컴퓨터 이름이 없는 공유 주소는 그 대화가 있는 곳을 연다. 볼 수 없는 사람에게는 열지 않는다", async () => {
  const s = await session(); await s.hook();
  assert.equal((await get(`${s.talk}/log`, central)).text, s.all()); const head = (await get(`${s.talk}/log/watermark?node=&find=1`, central)).json; assert.deepEqual([head.node, head.bytes], [GUEST, Buffer.byteLength(s.all())]);
  assert.equal((await get(`${s.talk}/log/watermark?node=`, central)).json.bytes, 0, "훅에게는 전처럼 빈 이름의 것을 답한다"); assert.equal((await get(`${s.talk}/log/watermark?node=&find=1`, other)).status, 403);
  await appendSessionLog({ nodeId: "pc-lognodepg", sessionId: s.talk, atOffset: 0, data: Buffer.from(s.all() + s.all()), harness: "claude", owner: OTHER }); assert.equal((await get(`${s.talk}/log`, central)).text, s.all(), "남의 사본이 더 커도 제 것을 연다"); await sql("DELETE FROM session WHERE node_id='pc-lognodepg'"); await sql("DELETE FROM session_log WHERE node_id='pc-lognodepg'");
 const no = await get(`${s.talk}/log`, other); assert.ok(no.status === 403 || no.status === 404, String(no.status)); assert.ok(!no.text.includes("안녕"));
});
