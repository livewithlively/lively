// 리더의 의견이 담당의 다음 실행에 닿고, 답과 재확인까지 이어지는가(#6933). 실제 Postgres와 실제 실행 토큰으로 확인한다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/memory-feedback.pg-test.mjs
//  F1 답하지 않은 의견이 있으면 담당의 다음 독립 업무의 시작 글과 agent_brief 에 건수와 답하는 방법이 있다 — 의견의 문구는 없다
//  F2 대화 · 앱의 부탁 · 다른 에이전트의 업무 · 사람 화면 · 실행 전 미리보기에는 건수도 문구도 없다
//  F3 담당이 읽고 답하면 다음 실행과 agent_brief 에서 사라진다 · 의견이 여럿이면 남은 수만 센다
//  F4 답한 뒤 같은 업무를 끝내면 리더가 그 실행을 근거로 재확인하고, 책임자가 보는 건수에 반영된다
//  F5 담당이 읽을 수 없게 된 의견은 세지 않는다 · 답할 도구가 없는 담당에게는 알리지 않는다
//  F6 리더를 정하지 않은 웍스에서는 key 이름과 관계없이 기본 담당이 리더다 · 기본 담당이 멈추거나 물러나면 리더가 없다
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("memory_feedback", async ({ W1, W2, U1, D1, chk, sql, inW, define, open, token, callIt, rest, mintToken, scopes, setPersonalUse, lively }) => {
  await define(W1, { key: "liv", like_member: true, sponsor_member: "sp" });
  await sql(W1, `UPDATE agent SET requesters='[{"kind":"all"},{"kind":"app","id":"some-app"}]' WHERE key='plain'`);
  let n = 72000;
  const place = (key) => ({ scope: "group", placeKey: "lively:work:" + key, memberId: null, hasExternal: false });
  const itself = (key) => ({ trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" } });
  /** 정기 업무 하나를 연다. 실행 원장의 행까지 적어 끝냄과 재확인의 근거가 되게 한다. */
  const work = async (key, routine = "morning", o = {}) => {
    const run = await open({ agent: key, run: `r${++n}`, conv: null, mode: "autonomous", requester: itself(key), audience: place(key), ...o });
    if (!run.r.ok) throw new Error(`시험 실행을 열지 못했습니다. ${run.r.message}`);
    await sql(W1, `INSERT INTO org_agent_run(id,conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work) VALUES($1,1,'running','{}','k',$2,'{}',$3,'업무',$4)`, [n, run.input.mode, key, JSON.stringify({ agentKey: key, routine })]);
    return { id: n, run: run.id, text: run.r.policy.instructions, tok: await token(run.id) };
  };
  const finish = (w) => sql(W1, "UPDATE org_agent_run SET state='done',ended_at=now() WHERE id=$1", [w.id]);
  const brief = async (w) => (await callIt(w.tok, "agent_brief", {})).json, save = async (w, title, body_md) => (await callIt(w.tok, "knowledge_save", { memory: true, title, body_md })).json?.knowledge?.name;
  const LINE = /네 기억에 리더가 남긴 의견 (\d+)건에 아직 답하지 않았다/, HOW = "agent_memory_feedback 으로 읽고, reply 에 feedback_id", SECRET = ["관찰-비밀문구", "제안-비밀문구", "조건-비밀문구"];
  const told = (w) => Number(LINE.exec(w.text)?.[1] ?? 0), clean = (...xs) => xs.every((x) => !SECRET.some((s) => JSON.stringify(x ?? "").includes(s)));

  const first = await work("plain"), note = await save(first, "마감 확인", "마감 공지는 원문에서 확인한다."), other = await save(first, "보고 순서", "보고는 결론부터 적는다.");
  await finish(first);
  chk("준비 — 의견이 없으면 시작 글과 agent_brief 에 아무 말이 없다", !!note && !!other && told(first) === 0 && !first.text.includes(HOW) && !("memory_feedback" in await brief(first)));

  const leader = await work("liv", "review");
  const say = (name, feedback, more = {}) => callIt(leader.tok, "agent_memory_review", { target: "plain", purpose: "반복 실수 점검", name, ...(feedback ? { feedback } : {}), ...more });
  const opinion = { version: 1, observation: SECRET[0], suggestion: SECRET[1], recheck: SECRET[2] };
  const one = (await say(note, opinion)).json?.review_id, two = (await say(other, opinion)).json?.review_id;

  const next = await work("plain"), b = await brief(next);
  chk("★ F1 다음 업무의 시작 글에 답하지 않은 의견의 수와 답하는 방법이 한 번 실린다 — 문구는 싣지 않는다", !!one && !!two && told(next) === 2 && next.text.split(HOW).length === 2 && clean(next.text), next.text.slice(next.text.indexOf("## 기록하는 법"), next.text.indexOf("## 기록하는 법") + 420));
  chk("★ F1 agent_brief 에도 건수와 답하는 방법이 있다 — 문구는 없다", b.memory_feedback?.unanswered === 2 && b.memory_feedback.next?.includes(HOW) && clean(b), b.memory_feedback);
  {
    const [seg] = await sql(W1, "INSERT INTO org_agent_run_segment(run_id,n,why,state,executor) VALUES($1,1,'start','running','agent-job') RETURNING id", [next.id]);
    await sql(W1, `INSERT INTO org_agent_job(status,requester,account_kind,cwd,prompt,timeout_sec,app_instructions,run_segment) VALUES('running','agent:plain','api_key','.','업무',600,$1,$2)`, [next.text, seg.id]);
    const given = (await brief(next)).memory_feedback;
    chk("F1 답하는 방법을 시작 글로 받은 실행에는 agent_brief 가 건수만 준다", given?.unanswered === 2 && !("next" in given), given);
  }

  // ── F2 — 담당의 독립 업무가 아닌 자리 ──
  await inW(W1, async () => setPersonalUse(Number((await sql(W1, "SELECT id FROM agent WHERE key='plain'"))[0].id), "u1", true));
  const chat = await work("plain", "morning", { conv: "fb-chat", mode: undefined, requester: undefined, audience: undefined }), dm = await work("plain", "morning", { conv: "fb-dm", mode: undefined, requester: undefined, actor: U1, audience: D1 });
  const app = await work("plain", "morning", { requester: { actor: lively("u1"), trigger: "app_call", createdBy: null, appId: "some-app" } }), leaderNext = await work("liv", "review");
  const quiet = async (w) => told(w) === 0 && !w.text.includes(HOW) && !("memory_feedback" in (await brief(w) ?? {})) && clean(w.text, await brief(w)) && !(await callIt(w.tok, "agent_memory_feedback", {})).json?.feedback?.length;
  chk("★ F2 여럿이 보는 대화와 1:1 대화의 실행에는 건수도 문구도 없고 의견을 읽지도 못한다", await quiet(chat) && await quiet(dm), [told(chat), told(dm)]);
  chk("★ F2 다른 에이전트의 업무에는 건수가 없고, 그 실행으로 이 담당의 글을 청하지도 못한다", await quiet(leaderNext) && !(await callIt(leaderNext.tok, "agent_brief", { agent: "plain" })).ok);
  chk("F2 앱이 부탁한 일에는 알리지 않는다", app.text.includes("## 기록하는 법") && await quiet(app));
  const tokenOf = async (id, more = []) => (await inW(W1, () => mintToken({ userId: id, memberId: id, scopes: [...scopes, ...more], followMemberScopes: true, expiresInSec: 600, label: "device-cli" }, "pgt"))).token;
  const caps = [...(await import(D + "/capabilities/agent-memory.js")).agentMemoryCapabilities, ...(await import(D + "/capabilities/record.js")).recordCapabilities];
  /** 사람이 화면에서 연 것과 같은 요청. */
  const web = (id, name, input, more = []) => inW(W1, () => caps.find((c) => c.name === name).handler(input, { userId: id, scopes: [...scopes, ...more], tokenSource: "session" }, { source: "rest" }));
  const people = await Promise.all([["u1"], ["sp"], ["boss", ["admin"]]].flatMap(([id, more]) => [tokenOf(id, more).then((t) => rest(t, "GET", "/api/ui/record/agents/plain/brief")).then((r) => r.json), web(id, "agent_brief", { agent: "plain" }, more)]));
  chk("F2 사람이 연 agent_brief 에는 건수도 문구도 없다", people.every((x) => x?.agent?.key === "plain" && !("memory_feedback" in x)) && clean(people));
  const { previewPolicy } = await import(D + "/v6/record/policy.js"), { readGuide } = await import(D + "/agent-runtime/guide-store.js");
  const seen = await inW(W1, async () => previewPolicy({ workspaceId: W1, conversationId: null, runId: "r79998", requester: itself("plain"), agentKey: "plain", audience: place("plain"), mode: "autonomous" }, await readGuide()));
  chk("F2 실행 전 미리보기에는 건수를 싣지 않는다", seen.result.ok && !LINE.test(seen.result.policy.instructions) && clean(seen), seen.result.message);

  // ── F3 — 답하면 사라진다 ──
  const got = (await callIt(next.tok, "agent_memory_feedback", {})).json?.feedback, ids = got?.map((f) => f.id).sort((a, c) => a - c);
  chk("★ F3 담당은 그 도구로 의견의 문구를 읽는다", JSON.stringify(ids) === JSON.stringify([one, two].sort((a, c) => a - c)) && got.every((f) => f.leader === "liv" && f.feedback.suggestion === SECRET[1] && !f.reply), got);
  const answer = (w, id, state = "accept") => callIt(w.tok, "agent_memory_feedback", { reply: { feedback_id: id, state, reason: "다음 업무부터 반영합니다." } });
  await answer(next, one, "hold");
  chk("★ F3 하나에 답하면 남은 수만 센다 — 보류도 답이다", (await brief(next)).memory_feedback?.unanswered === 1 && told(await work("plain")) === 1);
  await answer(next, two);
  const after = await work("plain");
  chk("★ F3 모두 답하면 그 실행의 agent_brief 와 다음 실행의 시작 글에서 사라진다", !("memory_feedback" in await brief(next)) && told(after) === 0 && !after.text.includes(HOW) && !("memory_feedback" in await brief(after)));

  // ── F4 — 답 → 다음 업무 → 재확인 ──
  const before = (await say(note)).json?.feedback?.find((f) => f.id === one);
  await finish(next); await finish(after);
  const ready = (await say(note)).json?.feedback?.find((f) => f.id === one);
  const check = await say(note, null, { follow_up: { feedback_id: one, evidence_run_id: ready?.next_run_id ?? "r1", state: "improved", observation: "원문을 확인했다" } });
  chk("★ F4 답과 그 뒤에 끝난 같은 업무가 있어야 리더가 재확인할 실행이 나온다", before?.reply?.state === "hold" && !before.next_run_id && ready?.next_run_id === after.run, [before?.next_run_id, ready?.next_run_id, after.run]);
  const progress = await web("sp", "agent_memory_progress", { agent: "plain" });
  chk("★ F4 리더의 재확인이 담당과 책임자에게 이어진다", check.ok && progress?.feedback === 2 && progress.answered === 2 && progress.verified === 1 && progress.improved === 1
    && (await callIt((await work("plain")).tok, "agent_memory_feedback", {})).json?.feedback?.find((f) => f.id === one)?.follow_up?.state === "improved", [check.text?.slice(0, 200), progress]);

  // ── F5 — 읽을 수 없는 의견 · 답할 도구가 없는 담당 ──
  const [src] = await sql(W1, "INSERT INTO source(title,visibility) VALUES ('잠긴 자료','members') RETURNING id"), mem = Object.fromEntries((await sql(W1, "SELECT key,member_id FROM agent")).map((a) => [a.key, a.member_id]));
  for (const id of [mem.plain, mem.liv]) await sql(W1, "INSERT INTO source_member(source_id,subject_kind,member_id) VALUES($1,'member',$2)", [src.id, id]);
  const locked = (await callIt(after.tok, "knowledge_save", { memory: true, title: "잠긴 교훈", body_md: "잠긴 자료의 순서를 따른다.", derived_from: [Number(src.id)] })).json?.knowledge?.name;
  await say(locked, opinion);
  const open1 = told(await work("plain"));
  await sql(W1, "DELETE FROM source_member WHERE source_id=$1 AND member_id=$2", [src.id, mem.plain]);
  chk("★ F5 담당이 원자료를 읽을 수 없게 되면 그 의견은 세지 않는다", !!locked && open1 === 1 && told(await work("plain")) === 0, [locked, open1]);
  await sql(W1, "INSERT INTO source_member(source_id,subject_kind,member_id) VALUES($1,'member',$2)", [src.id, mem.plain]);
  await define(W1, { key: "plain", like_member: false });
  const bare = await work("plain");
  chk("F5 답할 도구가 없는 담당에게는 알리지 않는다", told(bare) === 0 && !("memory_feedback" in await brief(bare)) && !(await callIt(bare.tok, "agent_memory_feedback", {})).ok);

  // ── F6 — 기본 리더 ──
  const { leaderSettings } = await import(D + "/v6/record/memory-review.js"), leaderNow = () => inW(W2, () => leaderSettings());
  await sql(W2, "UPDATE agent SET key='team-agent' WHERE id=(SELECT agent_id FROM agent_default WHERE id=1)");
  await define(W2, { key: "liv", name: "이름만 리브", sponsor_member: "sp", charter_md: "기본 담당이 아니다." });
  const byDefault = await leaderNow(), stopped = [];
  for (const stage of ["paused", "retired"]) { await sql(W2, "UPDATE agent SET stage=$1 WHERE key='team-agent'", [stage]); stopped.push((await leaderNow()).leader); }
  chk("★ F6 기본 담당의 key 가 team-agent 여도 그 담당이 리더고, key 만 liv 인 담당은 리더가 아니다", byDefault.leader === "team-agent" && byDefault.agents.some((a) => a.key === "liv") && byDefault.version === 0, byDefault);
  chk("★ F6 기본 담당이 멈추거나 물러나면 리더가 없다 — 이름이 같은 담당으로 바꾸지 않는다", stopped.every((x) => x === null), stopped);
});
