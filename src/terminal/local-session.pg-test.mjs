// #6933. 구성원이 자기 컴퓨터에서 직접 연 대화도 연결된 훅의 첫 보고부터 이력에 남고, 소속이 없어도 공통 안내와 기본 담당의 역할을 한 번 받아야 한다.
// 훅이 부르는 실제 경로를 그대로 부른다. 실제 Postgres와 토큰 검증기를 쓴다.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("local_session", async ({ W1, W2, inW, sql, mintToken, token, open, rest, callIt, chk, scopes }) => {
  const [{ registerTerminal }, { BearerVerifier }, { withTenant }, { sweepExecution }] = await Promise.all(
    ["terminal/routes.js", "auth/bearer.js", "org/tenant-context.js", "agent-runtime/execution-watch.js"].map((f) => import(`${D}/${f}`)));
  const app = express();
  app.use((req, _res, next) => withTenant({ id: req.headers["x-t"] === "2" ? W2 : W1, slug: "x" }, () => next()));
  app.use(express.json());
  const server = createServer(app); registerTerminal(app, server, new BearerVerifier());
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const key = async (id, o = {}, ws = W1) => (await inW(ws, () => mintToken({ userId: id, memberId: id, scopes, label: "device-cli", ...o }, "pgt"))).token;
    const me = await key("u1"), other = await key("u2"), away = await key("u1", {}, W2);
    const talk = (harness = "claude") => `${harness}-${randomUUID()}`;
    /** 훅의 보고. sid를 주지 않으면 그 대화의 훅이 보낸 것이다. */
    const tell = async (id, path, body = {}, { as = me, sid = id, ws = W1, head = {} } = {}) => (await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${id}/${path}`, {
      method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json", "x-t": ws === W2 ? "2" : "1", ...(sid ? { "x-lively-session": sid } : {}), ...head },
      body: JSON.stringify({ harness: id.slice(0, id.indexOf("-")), ...body }) })).status;
    const ask = (id, body, o) => tell(id, "last-prompt", { input_ref: randomUUID(), ...body }, o);
    const phase = (id, state, body, o) => tell(id, "active", { state, ...(state === "idle" ? { bg: 0 } : {}), ...body }, o);
    const runs = (id, ws = W1) => sql(ws, `SELECT r.id::text AS id,r.source,r.state,r.owner,r.agent_key AS agent,r.settings->>'closed' AS closed,r.supplements,
      (SELECT count(*)::int FROM session_run_segment s WHERE s.run_id=r.id) AS parts,(SELECT count(*)::int FROM session_run_segment s WHERE s.run_id=r.id AND s.ended_at IS NULL) AS live,
      (SELECT string_agg(s.harness,',') FROM session_run_segment s WHERE s.run_id=r.id) AS harness FROM session_run r WHERE r.session_id=$1 ORDER BY r.id`, [id]);
    const entry = async (id, ws = W1) => (await sql(ws, "SELECT owner,source,purpose,app_id FROM session_entry WHERE session_id=$1", [id]))[0];
    const states = async (id) => (await runs(id)).map((r) => r.state + (r.closed ? ":" + r.closed : "")).join();
    /** 보고는 저장을 기다리지 않고 답한다. */
    const until = async (id, want) => { for (const end = Date.now() + 6000; ; await new Promise((f) => setTimeout(f, 40))) { const now = await states(id); if (now === want || Date.now() > end) return now; } };
    /** 적힐 때까지 기다린다(바쁜 컴퓨터에서는 정해 둔 시간으로 모자란다). */
    const settled = async (ok) => { for (const end = Date.now() + 6000; !(await ok()) && Date.now() < end;) await new Promise((f) => setTimeout(f, 40)); };
    const context = (id, { as = me, ws = W1, q = "" } = {}) => rest(as, "GET", `/api/ui/execution-sessions/${id}/project-context?knownRevision=0${q}`, undefined, ws, id);

    // ── 안내: 첫 지시를 처리하기 전에 묻는다. 아직 아무 데도 적히지 않은 대화다. ──
    const a = talk(), first = await context(a), guide = first.json?.run_guide;
    const common = (await rest(me, "GET", "/api/ui/run-settings")).json?.common ?? "";
    chk("직접 연 대화의 첫 지시 전에 공통 안내와 기본 담당의 역할을 한 벌로 준다", first.status === 200 && common && guide?.body.split(common).length === 2 && /리브/.test(guide.body.replace(common, "")), first);
    chk("안내를 묻는 것만으로 접수표나 소속을 만들지 않는다", !(await entry(a)) && !(await sql(W1, "SELECT 1 FROM execution_session WHERE id=$1", [a])).length);

    // ── 이력: 요청 한 건이 실행 한 건이다. ──
    chk("첫 보고를 받는다", await ask(a) === 200 && await until(a, "running") === "running", await runs(a));
    const e = await entry(a), one = (await runs(a))[0];
    chk("첫 보고에서 접수표를 만든다", e?.owner === "u1" && e.source === "local" && e.purpose === "conversation" && e.app_id === null, e);
    chk("실행에는 그때의 담당과 하네스를 적는다", one?.source === "local" && one.owner === "u1" && one.agent === "liv" && one.harness === "claude" && one.parts === 1, one);
    await phase(a, "idle"); const ended = await until(a, "done");
    await ask(a); const again = await until(a, "done,running"); await phase(a, "waiting"); const asked = await until(a, "done,waiting"); await phase(a, "busy"); await phase(a, "idle");
    chk("다음 요청은 새 실행이고 확인 대기와 끝도 보고대로 적는다", ended === "done" && again === "done,running" && asked === "done,waiting" && await until(a, "done,done") === "done,done", [ended, again, asked, await states(a)]);
    const same = await context(a, { q: `&knownGuideRevision=${guide?.revision}` });
    chk("접수한 뒤에도 같은 안내를 다시 싣지 않는다", same.status === 200 && !same.json?.run_guide, same);
    const seen = (await rest(me, "GET", `/api/ui/session-runs?session=${a}`)).json?.runs ?? [], tool = await callIt(me, "session_runs", { session: a });
    chk("실행 이력 화면과 도구에 나오고 열 수 있는 대화 번호는 없다", seen.length === 2 && seen.every((r) => r.source === "local" && !("open_session" in r)) && tool.json?.runs?.length === 2, seen);

    // ── 다른 사람과 다른 자격 ──
    const theirs = await context(a, { as: other });
    await ask(a, {}, { as: other }); await phase(a, "busy", {}, { as: other }); await tell(a, "exited", { reason: "logout" }, { as: other });
    chk("남의 대화 번호로는 안내를 받거나 이력을 적지 못한다", !theirs.json?.run_guide && !theirs.json?.agent_context && (await runs(a)).length === 2 && (await entry(a)).owner === "u1", theirs);
    const b = talk(), run = await open({ conv: "local-test" });
    const refused = [await ask(b, {}, { sid: "" }), await ask(b, {}, { sid: a }), await phase(b, "busy", {}, { sid: a }), await tell(b, "exited", {}, { sid: a }),
      await ask(b, {}, { head: { "x-lively-mode": "readonly" } }), await ask(b, {}, { head: { "x-lively-mode": "incognito" } }), await ask(b, {}, { as: await token(run.id) })];
    chk("다른 세션의 머리글, 읽기 전용, 비공개, 업무 실행의 자격은 거절하고 아무것도 적지 않는다", refused.every((s) => s === 403 || s === 401) && !(await entry(b)) && !(await runs(b)).length, refused);
    await ask(b, {}, { as: away, ws: W2 }); for (let i = 0; i < 100 && !(await runs(b, W2)).length; i++) await new Promise((f) => setTimeout(f, 40));
    chk("대화는 보고한 웍스에만 남는다", (await runs(b, W2)).length === 1 && !(await runs(b)).length && !(await entry(b)));
    chk("라이블리가 연 대화의 번호는 종전대로 다룬다", await ask("box-u1-0123abcd", { prompt: "할 일" }) === 404 && await phase("box-u1-0123abcd", "busy") === 404 && !(await entry("box-u1-0123abcd")));

    // ── 멈춤, 종료, 끊긴 보고 ──
    const c = talk();
    await ask(c); await until(c, "running"); await ask(c); await settled(async () => (await runs(c))[0]?.supplements === 1);
    const joined = (await runs(c))[0]; await ask(c, { cut: true });
    chk("하던 요청에 보탠 말은 추가 요청이고 멈춘 뒤에 보낸 말은 새 요청이다", joined?.supplements === 1 && await until(c, "interrupted:stopped,running") === "interrupted:stopped,running", [joined, await runs(c)]);
    await phase(c, "idle", { cut: true });
    chk("멈춘 채 쉬고 있으면 완료가 아니라 중단으로 닫는다", await until(c, "interrupted:stopped,interrupted:stopped") === "interrupted:stopped,interrupted:stopped", await runs(c));
    const h = talk(); await ask(h); await until(h, "running"); await tell(h, "exited", { reason: "prompt_input_exit" });
    chk("하던 중에 끝내면 취소로 닫는다", await until(h, "cancelled") === "cancelled", await runs(h));
    const d = talk("codex");
    await ask(d, { request_ref: "turn-1", input_ref: "turn-1" }); await until(d, "running"); await tell(d, "exited", { reason: "startup" });
    chk("끝났다는 보고 없이 하네스가 새로 떴으면 중단으로 닫는다", await until(d, "interrupted:silent") === "interrupted:silent", await runs(d));
    const f = talk("codex"), old = () => sql(W1, "UPDATE session_run SET updated_at=clock_timestamp()-interval '3 hours' WHERE session_id=$1", [f]);
    await ask(f, { request_ref: "turn-1", input_ref: "turn-1" }); await until(f, "running"); await old();
    await phase(f, "busy", { request_ref: "turn-1", input_ref: "turn-1" }); await settled(async () => (await sql(W1, "SELECT updated_at > clock_timestamp()-interval '1 hour' AS fresh FROM session_run WHERE session_id=$1", [f]))[0]?.fresh);
    await inW(W1, () => sweepExecution());
    const kept = await states(f); await old(); await inW(W1, () => sweepExecution());
    chk("두 시간 넘게 보고가 없으면 중단으로 닫고 그 사이 보고가 왔으면 둔다", kept === "running" && await states(f) === "interrupted:silent" && (await runs(f))[0].live === 0, [kept, await runs(f)]);
    await phase(f, "busy", { request_ref: "turn-1", input_ref: "turn-1" }); const back = await until(f, "running"), live = (await runs(f))[0];
    await phase(f, "idle", { request_ref: "turn-1", input_ref: "turn-1" });
    chk("닫은 뒤에 보고가 다시 오면 같은 실행을 잇고 끝도 바로잡는다", back === "running" && live.parts === 1 && live.live === 1 && await until(f, "done") === "done", [back, live, await runs(f)]);

    // ── 담당과 소속 ──
    const g = talk(); await ask(g); await until(g, "running"); await phase(g, "idle"); await until(g, "done");
    await sql(W1, `INSERT INTO execution_session(id,owner,harness,desired_revision) VALUES ($1,'u1','claude',1)`, [g]);
    const bound = await context(g);
    chk("소속이 정해진 대화의 안내는 종전대로 싣는다", bound.status === 200 && bound.json?.found === true && bound.json.run_guide?.body.includes(common), bound);

    // ── 관리자가 기본 담당을 바꾼 뒤: 시작 글에 실린 역할은 앞 담당의 것이다. ──
    const role = "시장 규모를 조사하고 출처를 적는다", known = (guide) => ({ q: `&knownGuideRevision=${guide?.revision}` });
    const { memberStartContext } = await import(`${D}/org/delivery/publish.js`), { setDefaultAgent } = await import(`${D}/v6/record/default-agent-choice.js`);
    await sql(W1, "INSERT INTO agent(key,name,sponsor_member,created_by,stage,charter_md) VALUES ('survey','조사 담당','u1','u1','working',$1)", [role]);
    const k = talk(), before = (await context(k)).json?.run_guide; await ask(k); await until(k, "running");
    await inW(W1, () => setDefaultAgent("u1", { agent: "survey", was: "liv" }));
    const start = await inW(W1, () => memberStartContext("", "u1")), turned = await context(k, known(before)), next = turned.json?.run_guide;
    chk("기본 담당이 바뀌면 직접 연 대화는 다음 요청부터 바뀐 담당의 역할을 받는다", start.full.includes(role) && !start.base.includes(role) && next?.body.includes(role) && next.body.includes("조사 담당"), turned);
    await phase(k, "idle"); await until(k, "done"); await ask(k); await until(k, "done,running");
    chk("한 번 받은 뒤에는 다시 싣지 않고 새 요청은 바뀐 담당의 실행으로 적는다", !(await context(k, known(next))).json?.run_guide && (await runs(k)).map((r) => r.agent).join() === "liv,survey", await runs(k));
    const fresh = (await context(talk())).json?.run_guide;
    chk("그 뒤에 연 대화는 시작 글에 역할이 있으므로 되풀이하지 않는다", fresh?.body.includes("조사 담당") && !fresh.body.includes(role), fresh);
  } finally { await new Promise((r) => server.close(() => r())); }
});
