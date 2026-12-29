// 물은 이름과 기록이 남은 이름이 다를 때(#6827). 실제 Postgres와 실제 라우트로 잰다. run-tests --pg가 수집한다.
//   npm run build && ITEMS_DATABASE_URL=<시험 DB> node src/sessions/session-log-other-name.pg-test.mjs
//
// 신고(2026-12-24): 격리 실행에서 일하다 꺼진 세션을 열자 «아직 중앙 기록이 없어요»만 보였다. 기록은 3.2MB가 있었다. 훅이 제 컴퓨터의 이름을 몰라 빈
// 이름으로 올렸고, 화면은 그 컴퓨터의 이름으로 물어 403을 받았다. 새로 올리는 기록의 이름은 서버가 채운다(session-log-place.pg-test). 여기서는 이미
// 다른 이름으로 남은 기록을 찾고 지우는 것을 본다. 꺼진 세션은 다시 올리지 않으므로 이름이 바로잡히지 않는다.
//
// 사양
//  R1 그 이름으로 기록이 없으면 같은 대화의 다른 이름 기록을 준다(창 읽기, 이어 읽기, 얇은 판)
//  R2 그 이름의 기록이 있으면 그것을 준다      R3 볼 수 없는 사람에게는 다른 이름의 기록도 주지 않는다
//  R4 초대받은 사람은 본다      R5 어느 이름으로도 없으면 전과 같이 답한다      R6 하위 에이전트 목록도 같은 자리를 본다
//  R7 그 이름의 기록을 완전히 지웠으면, 다른 이름에 남은 것을 대신 보여 주지 않는다
//  R8 격리 실행의 이름으로 남은 대화를 이어 열 때는 그 대화를 쥔 세션이 거기 있는지 본다. 격리 실행은 대화를 물어도 답하지 않는다
//     없으면(세션이 사라짐, 하네스가 끝나 셸만 남음, 격리 실행을 껐거나 지움) 중앙에서 되살려 잇는다. 돌고 있으면 그 세션을 연다
//     알 수 없으면(잠든 컴퓨터, 답이 없음) 열지 않고 까닭을 말한다. 다시 여는 중이면 끝나기를 기다린다. 같은 대화가 두 곳에서 돌지 않는다
//  R9 이어 열 때도 다른 이름의 기록을 찾는다. 남의 것은 열지 못한다
//  R10 기록이 중앙의 이름으로 남아 있어도 R8과 같다. 어디서 도는지는 기록의 이름이 아니라 세션 행으로 본다
//  D1 보여 준 기록은 같은 이름으로 물어 지울 수 있다(발자국, 완전 삭제 둘). 원문 파일이 남은 컴퓨터를 알려 준다      D2 남의 것은 지우지 못한다
//  D3 물은 이름이 아니라 다른 이름의 기록을 지웠어도, 물은 이름으로 다시 올라오는 것을 받지 않는다      D4 다시 열어도 남은 다른 벌이 대신 나오지 않는다
//  D5 완전히 지운 뒤에 세션이 자리를 옮겼거나 행이 지워져 이름이 달라져도 다시 받지 않는다. 다만 떠난 자리에 남은 것을 지웠다고, 지금 도는 자리에 쌓이는
//     기록까지 멈추지는 않는다
//  D6 예전 화면이 지식 삭제와 되돌리기를 요청해도 지식과 출처, 수정 이력은 남는다.
import http from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { WebSocket } from "ws";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
// 중앙에서 잇는 장면은 대화 원문과 작업 폴더를 실제로 만든다. 돌리는 사람의 홈에 남기지 않는다.
const HOME = mkdtempSync(path.join(tmpdir(), "log-name-")); process.env.HOME = process.env.USERPROFILE = HOME; delete process.env.CLAUDE_CONFIG_DIR;
process.on("exit", () => rmSync(HOME, { recursive: true, force: true }));
const DIST = new URL("../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registerSessionLogRoutes } = await import(`${DIST}/sessions/session-log-routes.js`);
const { appendSessionLog, purgeSessionLog } = await import(`${DIST}/v6/session-log-store.js`);
const { nodeRpc, nodeSupports, setupNodeUpgrade } = await import(`${DIST}/node/registry.js`);
const { NODE_OPS, NODE_WS_PATH, PROTO_VER } = await import(`${DIST}/node/protocol.js`);
const { restoreKey, restoreSerial } = await import(`${DIST}/terminal/restore-line.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const P = "lognode-" + process.pid, ME = P + "-me", OTHER = P + "-other", FRIEND = P + "-friend";
const GUEST = "guest-" + "0a1b2c3d4e5f6071", PC = P + "-pc";
const sql = (s, a = []) => itemsPool.query(s, a);
const line = (o) => JSON.stringify(o) + "\n";
const talk = (say, n = 1) => Buffer.from(Array.from({ length: n }, (_, i) => line({ type: "user", timestamp: "2026-12-24T04:26:16.000Z", message: { role: "user", content: `${say} ${i}` } })
  + line({ type: "assistant", timestamp: "2026-12-24T04:26:20.000Z", message: { role: "assistant", content: [{ type: "text", text: `답 ${i}` }] } })).join(""));

/** 실제 라우트. 인증만 가짜다: Bearer 값이 곧 그 사람이다. */
const app = express();
app.use(express.json());
registerSessionLogRoutes(app, { verifyAccessToken: async (t) => ({ token: t, clientId: t, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { userId: t, scopes: [] } }) });
const server = http.createServer(app); setupNodeUpgrade(server);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/api/ui/v6/sessions`;
const as = (who, box) => ({ authorization: `Bearer ${who}`, ...(box ? { "x-lively-session": box } : {}) });
const post = async (conv, data, o = {}) => {
  const r = await fetch(`${base}/${conv}/log?at=${o.at ?? 0}&node=${o.node ?? ""}&harness=claude${o.box ? `&execution=${o.box}` : ""}`,
    { method: "POST", headers: { ...as(o.who ?? ME, o.box), "content-type": "application/octet-stream" }, body: data });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const mark = async (conv, o = {}) => (await fetch(`${base}/${conv}/log/watermark?node=${o.node ?? ""}`, { headers: as(o.who ?? ME, o.box) })).json();
const read = async (conv, o = {}) => {
  const r = await fetch(`${base}/${conv}/log?node=${o.node ?? ""}&${o.q ?? "fmt=chat&tail=100000"}`, { headers: as(o.who ?? ME) });
  return { status: r.status, text: await r.text(), bytes: Number(r.headers.get("x-log-bytes")) };
};
const under = async (conv) => Object.fromEntries((await sql("SELECT node_id, bytes FROM session_log WHERE session_id=$1 ORDER BY node_id", [conv])).rows.map((r) => [r.node_id, Number(r.bytes)]));
let n = 0;
/** 세션 행 하나. 도는 컴퓨터(null이면 중앙)와 대화 번호를 적는다. */
const box = async (node, o = {}) => {
  const id = `box-${P}-${(++n).toString(16).padStart(8, "0")}`, conv = randomUUID();   // 끝 8자리가 16진수여야 서버가 세션 번호로 읽는다
  convs.push(conv);
  await sql("INSERT INTO org_session_state(id,owner,harness,node_id,claude_session_id,invites) VALUES ($1,$2,'claude',$3,$4,$5::jsonb)", [id, ME, node, conv, JSON.stringify(o.invites ?? [])]);
  return { id, conv };
};
const sockets = [];
/** 등록된 격리 실행. on이면 실제 접속 경로로 붙는다. rows가 지금 떠 있는 세션이고, gone은 «그 세션이 없나»에 할 답이다(던지면 답하지 못한 것이다). */
const guest = async ({ on = true, state = "ready", gone = null } = {}) => {
  const id = "guest-" + randomBytes(8).toString("hex"), token = "lvk_" + randomUUID().replaceAll("-", ""), hash = createHash("sha256").update(token).digest("hex"), rows = [];
  await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1) ON CONFLICT DO NOTHING", [ME]);
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')", [hash, ME, "node:" + id]);
  await sql("INSERT INTO org_node(id,name,owner_member,token_hash,guest) VALUES ($1,'내 노트북',$2,$3,$4::jsonb)", [id, ME, hash, JSON.stringify({ state, at: new Date().toISOString() })]);
  if (!on) return { id };
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer " + token } }); sockets.push(ws);
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)); if (m.t !== "req") return;
    let data, error; try { data = m.op === "gone" ? (gone ? gone(m.args.id) : !rows.some((r) => r.id === m.args.id)) : m.op === "list" ? rows : {}; } catch (e) { error = e.message; }
    ws.send(JSON.stringify({ t: "res", id: m.id, ok: !error, ...(error ? { error } : { data }) }));
  });
  await once(ws, "open");
  ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, caps: NODE_OPS.filter((o) => o !== "lendLogin" && o !== "convProbe"), harnesses: ["claude"], platform: "linux" }));   // 격리 실행은 convProbe를 하지 않는다
  for (let i = 0; !nodeSupports(id, "exec"); i++) { if (i > 200) throw Error("붙지 않는다"); await new Promise((r) => setTimeout(r, 25)); }
  const put = async (session, o = {}) => { rows.push({ id: session, label: session, harness: "claude", dir: "/w", autoApprove: false, owner: ME, owned: false, created: 1, attached: false, invites: [], flags: {}, projectId: 0, agentState: "idle", ...o });
    ws.send(JSON.stringify({ t: "state", sessions: rows, res: null })); await nodeRpc(id, "list", {}); };
  return { id, put };
};
const convs = [];   // 시험이 만든 대화. 행을 지우는 시험도 있어 행에서 되찾지 않는다
const clean = async () => {
  for (const t of ["session_log_chunk", "session_log", "session_msg", "session_msg_cursor", "session_card", "session", "session_purged"]) await sql(`DELETE FROM ${t} WHERE session_id=ANY($1::text[]) OR session_id LIKE $2`, [convs, `${P}%`]);
  await sql("DELETE FROM org_session_state WHERE id LIKE $1", [`box-${P}%`]);
  await sql("DELETE FROM org_node_state WHERE node_id IN (SELECT id FROM org_node WHERE owner_member=$1)", [ME]); await sql("DELETE FROM org_node WHERE owner_member=$1", [ME]); await sql("DELETE FROM auth_token WHERE user_id=$1", [ME]);
  await sql("DELETE FROM org_member WHERE id=$1", [ME]);
};

try {
  await clean();
  const cfg = (await sql("SELECT session_share FROM org_runtime_config LIMIT 1").catch(() => ({ rows: [] }))).rows[0]?.session_share;
  if (cfg && cfg.enabled === false) throw Error("시험 DB의 세션 공유가 꺼져 있다");

  { // R1 · R2 · R3 · R4 · R5 · R6
    const s = await box(GUEST, { invites: [FRIEND] }), a = talk("읽을 말", 3);
    await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: 0, data: a, harness: "claude", owner: ME });
    const w = await read(s.conv, { node: GUEST });
    chk("R1 ★ 그 컴퓨터의 이름으로 물어도 이름 없이 쌓인 기록을 준다", w.status === 200 && w.text.includes("읽을 말 2") && w.bytes === a.length, w);
    const more = talk("더한 말"); await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: a.length, data: more, harness: "claude", owner: ME });
    const next = await read(s.conv, { node: GUEST, q: `fmt=chat&from=${a.length}` });
    chk("R1 읽던 자리부터 이어 읽는다", next.status === 200 && next.text.includes("더한 말 0") && !next.text.includes("읽을 말"), next);
    const thin = await read(s.conv, { node: GUEST, q: `fmt=thin&box=${s.id}` });
    chk("R1 얇은 판도 같은 기록이다", thin.status === 200 && thin.text.includes("읽을 말 0"), thin);
    chk("R3 ★ 볼 수 없는 사람에게는 주지 않는다", (await read(s.conv, { node: GUEST, who: OTHER })).status === 403, "");
    const f = await read(s.conv, { node: GUEST, who: FRIEND }), direct = await read(s.conv, { node: "", who: FRIEND });
    chk("R4 초대받은 사람은 바른 이름으로 물었을 때와 같은 답을 받는다", f.status === direct.status, { f: f.status, direct: direct.status });
    await appendSessionLog({ nodeId: "", sessionId: `${P}-sub`, atOffset: 0, data: talk("하위"), harness: "claude", owner: ME, parentSessionId: s.conv });
    const subs = await (await fetch(`${base}/${s.conv}/subagents?node=${GUEST}`, { headers: as(ME) })).json();
    chk("R6 하위 에이전트 목록도 같은 자리를 본다", subs.subagents?.length === 1, subs);
    const t = await box(GUEST), mine = talk("제 이름의 기록"), stray = talk("다른 이름의 기록", 9);
    await appendSessionLog({ nodeId: GUEST, sessionId: t.conv, atOffset: 0, data: mine, harness: "claude", owner: ME });
    await appendSessionLog({ nodeId: PC, sessionId: t.conv, atOffset: 0, data: stray, harness: "claude", owner: ME });
    const own = await read(t.conv, { node: GUEST });
    chk("R2 그 이름의 기록이 있으면 그것을 준다", own.text.includes("제 이름의 기록") && own.bytes === mine.length, own);
    const none = await box(GUEST);
    chk("R5 어느 이름으로도 없으면 전과 같다", (await read(none.conv, { node: GUEST })).status === 403, "");
  }
  { // R7
    const s = await box(GUEST), own = talk("지울 말"), stray = talk("이름 없이 남은 앞부분");
    await appendSessionLog({ nodeId: GUEST, sessionId: s.conv, atOffset: 0, data: own, harness: "claude", owner: ME });
    await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: 0, data: stray, harness: "claude", owner: ME });
    await purgeSessionLog(GUEST, s.conv, ME);
    const r = await read(s.conv, { node: GUEST });
    chk("R7 ★ 완전히 지운 이름으로 물으면 다른 이름에 남은 것을 보여 주지 않는다", !r.text.includes("앞부분"), r);
    chk("R7 남은 것은 제 이름으로 물으면 보이고 지울 수 있다", (await read(s.conv, { node: "" })).text.includes("앞부분"), "");
  }
  { // R8 · R9
    const { sharedRoot } = await import(`${DIST}/terminal/terminal-sessions.js`), at = sharedRoot().base + "/project/1";
    //  중앙에서 이어 열 줄 모르는 하네스로 잰다. 세션을 띄우지 않고 어느 길로 갔는지가 거절하는 말로 드러난다.
    const resume = async (kept, asked, who = ME, { on = GUEST, harness = "opencode", before = async () => {} } = {}) => {
      const s = await box(on); await before(s);
      await appendSessionLog({ nodeId: kept, sessionId: s.conv, atOffset: 0, data: Buffer.from(line({ type: "user", cwd: at, message: { role: "user", content: "이을 말" } })), harness, owner: ME });
      const r = await fetch(`${base}/${s.conv}/resume?node=${asked}`, { method: "POST", headers: { ...as(who), "content-type": "application/json" }, body: "{}" });
      const text = await r.text(); let body = {}; try { body = JSON.parse(text); } catch {} return { status: r.status, text: text.slice(0, 300), body, session: s.id };
    };
    const central = (r) => r.status === 409 && r.text.includes("중앙 컴퓨터에서 연"), g = await resume(GUEST, GUEST);
    chk("R8 ★ 지운 격리 실행의 이름으로 남은 대화는 중앙에서 잇는다", central(g), g);
    const run = await guest(), dumb = await guest({ gone: () => { throw Error("바쁩니다"); } }), asleep = await guest({ on: false }), off = await guest({ on: false, state: "off" });
    const at_ = (on, before, harness = "claude") => resume(on.id, on.id, ME, { on: on.id, before, harness });
    const open = (r) => r.status === 200 && r.body.mode === "open" && r.body.open?.id === r.session, refused = (r, says) => r.status >= 400 && r.text.includes(says) && !r.text.includes("이전 판");
    for (const [why, on, before] of [["그 세션은 사라졌다", run], ["하네스가 끝나 셸만 남았다", run, (s) => run.put(s.id, { agentState: "exited" })], ["격리 실행을 껐다", off],
      ["잠들기 전에 이미 끝났다", asleep, (s) => sql("UPDATE org_session_state SET end_note='{\"v\":1,\"why\":\"harness_exit\",\"at\":1}' WHERE id=$1", [s.id])]]) {
      const r = await at_(on, before, "opencode"); chk(`R8 ★ ${why} → 중앙에서 잇는다`, central(r), r);
    }
    const live = await at_(run, (s) => run.put(s.id)); chk("R8 ★ 그 세션이 돌고 있다 → 새로 띄우지 않고 그 세션을 연다", open(live), live);
    const nap = await at_(asleep); chk("R8 ★ 그 컴퓨터가 잠들어 모른다 → 열지 않고 꺼져 있다고 말한다", refused(nap, "꺼져 있어"), nap);
    const mute = await at_(dumb); chk("R8 붙어 있는데 답이 없다 → 열지 않고 확인하지 못했다고 말한다", refused(mute, "확인하지 못했어요"), mute);
    const back = await at_(run, (s) => { void restoreSerial.run(restoreKey(s.id), async () => { await new Promise((r) => setTimeout(r, 700)); await run.put(s.id); }); });
    chk("R8 ★ 혼자 사라져 그 자리에서 다시 여는 중이다 → 기다렸다가 그 세션을 연다", open(back), back);
    //  훅이 제 컴퓨터를 모르던 때의 기록은 중앙의 이름으로 남아 있다. 그 이름만 보고 중앙에서 이으면 격리 실행에서 도는 대화가 하나 더 돈다.
    for (const [by, asked] of [["그 컴퓨터의 이름", (id) => id], ["중앙의 이름", () => ""]]) {
      const at0 = (on, before, harness = "claude") => resume("", asked(on.id), ME, { on: on.id, before, harness });
      const r = await at0(run, (s) => run.put(s.id)), z = await at0(asleep), v = await at0(run, undefined, "opencode");
      chk(`R10 ★ 기록이 중앙의 이름으로 남았어도 격리 실행에서 돌고 있으면 그 세션을 연다 (${by}으로 물음)`, open(r), r);
      chk(`R10 ★ 그 컴퓨터가 잠들어 모르면 열지 않는다 (${by}으로 물음)`, refused(z, "꺼져 있어"), z);
      chk(`R10 거기 없으면 중앙에서 잇는다 (${by}으로 물음)`, central(v), v);
    }
    const back0 = await resume("", run.id, ME, { on: run.id, harness: "claude", before: (s) => { void restoreSerial.run(restoreKey(s.id), async () => { await new Promise((r) => setTimeout(r, 700)); await run.put(s.id); }); } });
    chk("R10 ★ 그 자리에서 다시 여는 중이면 기다렸다가 그 세션을 연다", open(back0), back0);
    for (const [kept, asked] of [["", GUEST], [GUEST, ""]]) { const r = await resume(kept, asked); chk(`R9 ★ 이어 열 때도 다른 이름의 기록을 찾는다 («${kept}»에 있고 «${asked}»로 물음)`, central(r), r); }
    const theirs = await resume("", GUEST, OTHER);
    chk("R9 남의 대화는 다른 이름으로 물어도 이어 열지 못한다", theirs.status === 404 || theirs.status === 403, theirs);
  }
  { // D1 · D2
    const ask = async (conv, how, who = ME) => { const r = await fetch(`${base}/${conv}${how === "DELETE" ? "" : how}?node=${GUEST}`, { method: how === "/footprint" ? "GET" : how === "DELETE" ? "DELETE" : "POST", headers: { ...as(who), "content-type": "application/json" }, ...(how === "/purge" ? { body: "{}" } : {}) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
    const kept = async () => { const s = await box(GUEST); await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: 0, data: talk("이름 없이"), harness: "claude", owner: ME }); return s; };
    for (const how of ["/purge", "DELETE"]) {
      const s = await kept(), fp = await ask(s.conv, "/footprint"), other = await ask(s.conv, how, OTHER);
      chk(`D2 남의 기록은 다른 이름으로 물어도 지우지 못한다 (${how})`, other.status >= 400 && "" in await under(s.conv), other);
      const r = await ask(s.conv, how);
      chk(`D1 ★ 그 컴퓨터의 이름으로 물어 이름 없이 쌓인 기록을 지운다 (${how})`, fp.status === 200 && !!fp.window && r.ok === true && JSON.stringify(await under(s.conv)) === "{}", { fp: fp.status, r, at: await under(s.conv) });
      chk(`D1 원문 파일이 남은 컴퓨터를 알려 준다 (${how})`, r.localPending === GUEST, r.localPending);
      chk(`D1 지운 다음에 그 세션이 올려도 받지 않는다 (${how})`, (await post(s.conv, talk("이름 없이"), { box: s.id })).status === 410, "");
    }
  }
  { // D6
    const s = await box(GUEST), made = P + "-made", edited = P + "-edited";
    await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: 0, data: talk("지식 작성"), harness: "claude", owner: ME });
    try {
      await sql("UPDATE session SET first_seen=now()-interval '1 hour', last_seen=now()+interval '1 hour' WHERE session_id=$1", [s.conv]);
      await sql(`INSERT INTO knowledge(name,title,body_md,created_at) VALUES
        ($1,'새 글','작성본',now()), ($2,'기존 글','수정본',now()-interval '2 days')`, [made, edited]);
      await sql(`INSERT INTO org_content_audit(entity,entity_key,op,after,actor,at) VALUES
        ('knowledge',$1,'save','{"body_md":"작성본"}',$3,now()),
        ('knowledge',$2,'save','{"body_md":"수정 전"}',$3,now()-interval '2 days')`, [made, edited, ME]);
      const act = (await sql("INSERT INTO activity(type,title,session_id,author_person) VALUES('feature','기록',$1,$2) RETURNING id", [s.id, ME])).rows[0].id;
      await sql("INSERT INTO activity_knowledge(activity_id,name,relation) VALUES($1,$2,'produced'),($1,$3,'produced')", [act, made, edited]);
      const src = (await sql("INSERT INTO source(name,provenance,author) VALUES($1,'authored',$2) RETURNING id", [made, ME])).rows[0].id;
      await sql("INSERT INTO knowledge_source(name,source_id,relation) VALUES($1,$2,'cites')", [made, src]);
      const fp = await (await fetch(`${base}/${s.conv}/footprint?node=${GUEST}`, { headers: as(ME) })).json();
      chk("D6 지식과 출처는 선택지에 없고 작업 기록은 있다", fp.activities === 1 && !fp.knowledge_created?.length && !fp.knowledge_edited?.length && !fp.sources.some(x => x.id === src), fp);
      const r = await (await fetch(`${base}/${s.conv}/purge?node=${GUEST}`, {
        method: "POST", headers: { ...as(ME), "content-type": "application/json" },
        body: JSON.stringify({ knowledge: [made], revert: [edited], sources: [src], activities: true }),
      })).json();
      chk("D6 대화와 작업 기록만 지운다", r.ok && r.activities_deleted === 1 && r.knowledge_deleted === 0 && r.knowledge_reverted === 0 && r.sources_deleted === 0 && !Object.keys(await under(s.conv)).length, r);
      const rows = (await sql("SELECT name,body_md FROM knowledge WHERE name IN ($1,$2)", [made, edited])).rows;
      chk("D6 작성본과 수정본이 남는다", rows.some(x => x.name === made && x.body_md === "작성본") && rows.some(x => x.name === edited && x.body_md === "수정본"), rows);
      chk("D6 출처와 이력이 남는다", (await sql(`SELECT 1 FROM knowledge_source ks JOIN org_content_audit a ON a.entity_key=ks.name
        WHERE ks.name=$1 AND ks.source_id=$2 AND a.entity='knowledge' AND a.after->>'body_md'='작성본'`, [made, src])).rowCount === 1);
    } finally {
      await sql("DELETE FROM activity WHERE session_id=$1", [s.id]);
      await sql("DELETE FROM knowledge WHERE name IN ($1,$2)", [made, edited]);
      await sql("DELETE FROM source WHERE name=$1", [made]);
      await sql("DELETE FROM org_content_audit WHERE entity='knowledge' AND entity_key IN ($1,$2)", [made, edited]);
    }
  }
  { // D3 · D4
    const wipe = (conv, how, node) => fetch(`${base}/${conv}${how === "DELETE" ? "" : how}?node=${node}`, { method: how === "DELETE" ? "DELETE" : "POST", headers: { ...as(ME), "content-type": "application/json" }, ...(how === "/purge" ? { body: "{}" } : {}) }).then((r) => r.status);
    for (const how of ["/purge", "DELETE"]) {
      const s = await box(PC), a = talk("옮기기 전에 쌓인 말");
      await appendSessionLog({ nodeId: "", sessionId: s.conv, atOffset: 0, data: a, harness: "claude", owner: ME });
      const done = await wipe(s.conv, how, PC), m = await mark(s.conv, { box: s.id, node: PC }), r = await post(s.conv, a, { box: s.id, node: PC });
      chk(`D3 ★ 다른 이름의 기록을 지웠어도, 물은 이름으로 다시 올라오는 것을 받지 않는다 (${how})`, done === 200 && m.capture?.enabled === false && r.status === 410 && JSON.stringify(await under(s.conv)) === "{}", { done, m, r, at: await under(s.conv) });
      const t = await box(GUEST);
      await appendSessionLog({ nodeId: PC, sessionId: t.conv, atOffset: 0, data: talk("큰 벌", 5), harness: "claude", owner: ME });
      await appendSessionLog({ nodeId: "", sessionId: t.conv, atOffset: 0, data: talk("작은 벌"), harness: "claude", owner: ME });
      const gone = await wipe(t.conv, how, GUEST), again = await read(t.conv, { node: GUEST });
      chk(`D4 ★ 지운 다음 같은 이름으로 다시 열면 다른 벌이 대신 나오지 않는다 (${how})`, gone === 200 && !again.text.includes("작은 벌"), { gone, again });
      chk(`D4 지운 벌의 이름으로 올라오는 것도 받지 않는다 (${how})`, (await post(t.conv, talk("큰 벌"), { box: t.id, node: PC })).status === 410, await under(t.conv));
    }
  }
  { // D5
    const a = talk("지울 말");
    for (const [why, then] of [["행이 지워졌어도", "DELETE FROM org_session_state WHERE id=$1"], ["중앙으로 옮겼어도", "UPDATE org_session_state SET node_id=NULL WHERE id=$1"]]) {
      const s = await box(GUEST);
      await post(s.conv, a, { box: s.id }); await purgeSessionLog(GUEST, s.conv, ME); await sql(then, [s.id]);
      const m = await mark(s.conv, { box: s.id }), r = await post(s.conv, a, { box: s.id });
      chk(`D5 ★ 그 컴퓨터의 이름으로 지운 대화는 ${why} 다시 받지 않는다`, m.capture?.enabled === false && r.status === 410 && JSON.stringify(await under(s.conv)) === "{}", { m, r, at: await under(s.conv) });
    }
    const c = await box(null), more = talk("다음 턴");
    await post(c.conv, a, { box: c.id }); await appendSessionLog({ nodeId: PC, sessionId: c.conv, atOffset: 0, data: talk("떠난 자리에 남은 것"), harness: "claude", owner: ME });
    await purgeSessionLog(PC, c.conv, ME);
    const m = await mark(c.conv, { box: c.id }), r = await post(c.conv, more, { box: c.id, at: a.length });
    chk("D5 떠난 자리에 남은 것을 지웠다고 지금 도는 자리의 기록을 멈추지 않는다", m.capture?.enabled === true && r.bytes === a.length + more.length, { m, r });
  }
} catch (e) { fail++; console.error("FAIL", e); }
finally { for (const s of sockets) s.terminate(); await new Promise((r) => setTimeout(r, 200)); await clean().catch((e) => console.error(e.message)); server.close(); await itemsPool.end(); }
console.log(`\nsession-log-other-name: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
