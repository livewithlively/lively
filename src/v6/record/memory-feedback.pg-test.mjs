// 리더의 의견이 담당의 다음 실행에 닿고, 답과 재확인까지 이어지는가(#6933). 실제 Postgres와 실제 실행 토큰으로 확인한다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/memory-feedback.pg-test.mjs
//  F1 답하지 않은 의견이 있으면 담당의 다음 독립 업무의 시작 글과 agent_brief 에 건수와 답하는 방법이 있다 — 의견의 문구는 없다
//  F2 대화 · 앱의 부탁 · 다른 에이전트의 업무 · 사람 화면 · 실행 전 미리보기에는 건수도 문구도 없다
//  F3 담당이 읽고 답하면 다음 실행과 agent_brief 에서 사라진다 · 의견이 여럿이면 남은 수만 센다
//  F4 답한 뒤 같은 업무를 끝내면 리더가 그 실행을 근거로 재확인하고, 책임자가 보는 건수에 반영된다
//  F5 담당이 읽을 수 없게 된 의견은 세지 않는다 · 답할 도구가 없는 담당에게는 알리지 않는다
//  F6 리더를 정하지 않은 웍스에서는 key 이름과 관계없이 기본 담당이 리더다 · 기본 담당이 멈추거나 물러나면 리더가 없다
//  F7 리더가 기억의 이름을 지정해 읽으면 재확인할 실행의 결과를 받는다 · 그 실행에서 결과를 읽은 뒤에만 재확인한다 · 결과를 연 실행이 감사 이력에 남는다
//  F8 책임자가 다른 담당의 결과는 관리자가 열어 둔 때만 읽는다 · 닫혀 있으면 까닭만 받고 재확인하지 못한다
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("memory_feedback", async ({ W1, W2, U1, D1, chk, sql, own, inW, define, open, token, callIt, rest, mintToken, scopes, setPersonalUse, lively, attempt }) => {
  await define(W1, { key: "liv", like_member: true, sponsor_member: "sp" });
  await sql(W1, `UPDATE agent SET requesters='[{"kind":"all"},{"kind":"app","id":"some-app"}]' WHERE key='plain'`);
  let n = 72000;
  const place = (key) => ({ scope: "group", placeKey: "lively:work:" + key, memberId: null, hasExternal: false });
  const itself = (key) => ({ trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" } });
  /** 정기 업무 하나를 연다. 실행 원장의 행까지 적어 끝냄과 재확인의 근거가 되게 한다. */
  const work = async (key, routine = "morning", o = {}) => {
    const run = await open({ agent: key, run: `r${++n}`, conv: null, mode: "autonomous", requester: itself(key), audience: place(key), ...o });
    if (!run.r.ok) throw new Error(`시험 실행을 열지 못했습니다. ${run.r.message}`);
    await sql(W1, `INSERT INTO org_agent_run(id,conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work) VALUES($1,1,'running','{}','k',$2,'{}',$3,'업무',$4)`, [n, run.input.mode, key, JSON.stringify({ agentKey: key, routine, title: "아침 점검" })]);
    return { id: n, run: run.id, text: run.r.policy.instructions, tok: await token(run.id) };
  };
  /** 실제로 끝낼 때처럼 결과 글과 그 글을 볼 수 있는 범위까지 적는다. */
  const finish = (w, result = "공지 원문을 확인했습니다.") => sql(W1, "UPDATE org_agent_run SET state='done',ended_at=now(),result_text=$2,visible_to=audience WHERE id=$1", [w.id, result]);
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

  // ── F7 — 재확인은 결과를 읽은 뒤에 ──
  const ANSWER = "결과-비밀문구 공지 세 건의 마감을 날짜와 시각까지 적었습니다.", leaks = (...xs) => xs.some((x) => JSON.stringify(x ?? "").includes("결과-비밀문구"));
  const target = { target: "plain", purpose: "반복 실수 점검" }, review = (w, more = {}) => callIt(w.tok, "agent_memory_review", { ...target, ...more });
  const proof = (id, run, more = {}) => ({ follow_up: { feedback_id: id, evidence_run_id: run.run, state: "improved", observation: "시각까지 적었다", ...more } });
  const lesson = await save(after, "마감 표기", "마감은 날짜와 시각을 함께 적는다."), fid = (await say(lesson, opinion)).json?.review_id;
  const early = await work("plain"); await finish(early, ANSWER);
  const unanswered = (await say(lesson)).json, replied = await work("plain"); await answer(replied, fid);
  const waiting = (await say(lesson)).json, elsewhere = await work("plain", "evening"); await finish(elsewhere, ANSWER);
  const unrelated = (await say(lesson)).json;
  chk("★ F7 답하기 전이거나 다음 업무가 끝나지 않았거나 다른 업무만 끝났으면 결과를 주지 않는다", [unanswered, waiting, unrelated].every((r) => r?.feedback?.some((f) => f.id === fid && !f.next_run_id) && !("next_runs" in r)) && !leaks(unanswered, waiting, unrelated),
    [unanswered?.next_runs, waiting?.next_runs, unrelated?.next_runs]);
  const done = await work("plain"); await finish(done, ANSWER);
  const checker = await work("liv", "review"), blind = await review(checker, { name: lesson, ...proof(fid, done) });
  chk("★ F7 결과를 읽지 않은 리더는 재확인을 남기지 못하고, 먼저 읽는 방법을 안다", !blind.ok && blind.text.includes("agent_memory_review") && blind.text.includes("next_runs")
    && !(await sql(W1, "SELECT 1 FROM agent_memory_review WHERE parent_id=$1 AND kind='review'", [fid])).length, blind.text.slice(0, 260));
  const listed = await review(checker), stillBlind = await review(checker, { name: lesson, ...proof(fid, done) });
  chk("F7 이름 없이 목록을 읽을 때는 번호만 주고, 그것으로는 재확인하지 못한다", listed.json?.feedback?.find((f) => f.id === fid)?.next_run_id === done.run && !("next_runs" in listed.json) && !leaks(listed.json) && !stillBlind.ok, listed.text.slice(0, 200));
  const read = await review(checker, { name: lesson }), got7 = read.json?.next_runs;
  chk("★ F7 기억의 이름을 지정해 읽으면 재확인할 실행의 업무·끝난 때·결과가 온다", got7?.length === 1 && got7[0].id === done.run && got7[0].duty === "아침 점검" && !!got7[0].ended_at && got7[0].result === ANSWER && !("cut" in got7[0]) && !("why" in got7[0]), got7);
  const [opened] = await sql(W1, "SELECT detail FROM agent_memory_review WHERE id=$1", [read.json?.review_id]);
  chk("★ F7 결과를 연 실행의 번호가 감사 이력에 남고 결과 글은 남지 않는다", JSON.stringify(opened?.detail?.results) === JSON.stringify([done.run]) && !leaks(opened), opened);
  const later = await work("liv", "review"), borrowed = await review(later, { name: lesson, ...proof(fid, done) });
  chk("F7 다른 점검에서 읽은 결과로는 재확인하지 못한다", !borrowed.ok, borrowed.text.slice(0, 160));
  const kept = await review(checker, { name: lesson, ...proof(fid, done) });
  chk("★ F7 결과를 읽은 실행은 재확인을 남긴다. 그 응답에 결과를 다시 싣지 않는다", kept.ok && kept.json?.feedback?.find((f) => f.id === fid)?.follow_up?.state === "improved" && !("next_runs" in kept.json) && !leaks(kept.json), kept.text.slice(0, 200));
  const own7 = await callIt((await work("plain")).tok, "agent_memory_feedback", {}), screen = await web("sp", "agent_memory_opinions", { agent: "plain" });
  chk("★ F7 담당의 도구와 책임자의 화면에는 결과 글이 실리지 않는다", own7.json?.feedback?.some((f) => f.id === fid) && screen.feedback.some((f) => f.id === fid) && !leaks(own7.json, screen) && !("next_runs" in own7.json) && !("next_runs" in screen));
  const sized = async (length) => { const w = await work("plain"); await finish(w, "가".repeat(length)); return (await review(await work("liv", "review"), { name: lesson })).json?.next_runs?.find((r) => r.id === w.run); };
  const fits = await sized(4000), over = await sized(4001);
  chk("F7 긴 결과는 앞 4,000자만 주고 잘렸다고 알린다", fits?.result?.length === 4000 && !("cut" in fits) && over?.result?.length === 4000 && over.cut === true, [fits?.result?.length, fits?.cut, over?.result?.length, over?.cut]);
  // 다음 업무가 여럿이면 가장 나중에 끝난 것을 고른다. 열면 안 되는 실행은 번호도 주지 않고 그 앞의 실행을 쓴다.
  const best = await work("plain"); await finish(best, ANSWER);
  const spoil = async (table, set, params = []) => {
    const w = await work("plain"); await finish(w, "결과-비밀문구 열면 안 되는 결과");
    await sql(W1, `UPDATE ${table} SET ${set} WHERE ${table === "org_agent_run" ? "id::text" : "substr(run_id,2)"}=$1`, [String(w.id), ...params]);
    const r = (await review(checker, { name: lesson })).json;
    return { ok: r?.next_runs?.length === 1 && r.next_runs[0].id === best.run && !JSON.stringify(r).includes("열면 안 되는") && r.feedback.find((f) => f.id === fid)?.next_run_id === best.run
      && !(await review(checker, { name: lesson, ...proof(fid, w) })).ok, next: r?.next_runs };
  };
  const spoiled = {
    좁은답: await spoil("org_agent_run", `visible_to='{"scope":"dm","memberId":"u1"}'`),
    개인자료: await spoil("agent_run_policy", "private_owner='u1'"),
    바깥사람: await spoil("agent_run_policy", `audience=jsonb_set(audience,'{hasExternal}','true'),output=jsonb_set(output,'{hasExternal}','true')`),
    실패: await spoil("org_agent_run", "state='failed'"),
  };
  chk("★ F7 볼 사람이 좁거나 개인 자료를 읽었거나 바깥 사람이 보거나 실패한 실행은 고르지 않고 그 앞의 실행을 준다", Object.values(spoiled).every((x) => x.ok), spoiled);
  const mute = await work("plain"); await finish(mute, null);
  const silent = await review(checker, { name: lesson }), unread = await review(checker, { name: lesson, ...proof(fid, mute) });
  chk("F7 결과 글이 없는 실행은 까닭을 알리고, 같은 까닭으로 재확인을 거절한다", silent.json?.next_runs?.[0]?.id === mute.run && silent.json.next_runs[0].result === null && silent.json.next_runs[0].why?.length > 10
    && !unread.ok && unread.text.includes(silent.json.next_runs[0].why), [silent.json?.next_runs, unread.text.slice(0, 200)]);

  // ── F8 — 책임자가 다른 담당의 결과 ──
  await define(W1, { key: "plain", sponsor_member: "sp2" });
  const apart = await work("plain"); await finish(apart, ANSWER);
  const shut = await review(checker, { name: lesson }), refused = await review(checker, { name: lesson, ...proof(fid, apart) });
  chk("★ F8 책임자가 다른 담당의 결과는 기본으로 닫혀 있다. 리더는 까닭과 여는 곳을 안다", shut.json?.next_runs?.[0]?.id === apart.run && shut.json.next_runs[0].result === null && shut.json.next_runs[0].why?.includes("기억 검토") && !leaks(shut.json), shut.json?.next_runs);
  chk("★ F8 닫힌 결과로는 재확인하지 못하고 같은 까닭을 듣는다. 기억과 의견은 전처럼 읽는다", !refused.ok && refused.text.includes("기억 검토") && shut.json?.entries?.[0]?.body_md === "마감은 날짜와 시각을 함께 적는다." && shut.json.feedback.some((f) => f.id === fid), refused.text.slice(0, 200));
  const setting = (setting) => web("boss", "agent_memory_leader", setting ? { setting } : {}, ["admin"]), was = await setting();
  // 새 칸이 아직 없는 배포 중. 칸을 한 번 본 뒤에는 다시 확인하지 않으므로 처음 저장하기 전에 잰다.
  await own.query("ALTER TABLE agent_memory_leadership DROP COLUMN results_leader_id");
  const deploying = await setting(), blocked = await attempt(() => setting({ leader: "liv", targets: null, version: deploying.version })), meanwhile = await review(checker, { name: lesson });
  await own.query("ALTER TABLE agent_memory_leadership ADD COLUMN results_leader_id BIGINT");
  chk("F8 새 칸이 생기기 전에는 좁은 기본값으로 읽고, 저장은 잠시 뒤에 하라고 알린다", deploying.results === "sponsor" && deploying.leader === "liv" && blocked.status === 503 && (await setting()).version === deploying.version
    && meanwhile.ok && meanwhile.json.next_runs?.[0]?.result === null, [deploying, blocked]);
  const wide = await setting({ leader: "liv", targets: null, version: was.version, results: "targets" });
  const given = await review(checker, { name: lesson });
  chk("★ F8 관리자가 검토 대상 전체로 열면 결과를 읽는다", was.results === "sponsor" && wide.results === "targets" && given.json?.next_runs?.[0]?.result === ANSWER, [was, wide, given.json?.next_runs]);
  const same = await setting({ leader: "liv", targets: null, version: wide.version });
  chk("F8 결과 범위를 적지 않은 저장은 정해 둔 값을 그대로 둔다", same.results === "targets" && same.version === wide.version + 1, same);
  const closed = await setting({ leader: "liv", targets: null, version: same.version, results: "sponsor" });
  const revoked = await review(checker, { name: lesson, ...proof(fid, apart) });
  chk("★ F8 읽은 뒤에 관리자가 닫으면 그 결과로 재확인하지 못한다", closed.results === "sponsor" && !revoked.ok && !(await sql(W1, "SELECT 1 FROM agent_memory_review WHERE parent_id=$1 AND detail->>'evidence_run_id'=$2", [fid, apart.run])).length, revoked.text.slice(0, 200));
  const again = await setting({ leader: "liv", targets: null, version: closed.version, results: "targets" }), moved = await setting({ leader: "closed", targets: null, version: again.version });
  const back = await setting({ leader: "liv", targets: null, version: moved.version });
  chk("★ F8 리더를 바꾸면 결과 범위는 책임자가 같은 담당으로 돌아가고, 다시 돌아와도 되살아나지 않는다", again.results === "targets" && moved.leader === "closed" && moved.results === "sponsor" && back.leader === "liv" && back.results === "sponsor", [again, moved, back]);
  // 되돌린 앞 판은 이 칸을 모른 채 리더만 바꾼다.
  const reopened = await setting({ leader: "liv", targets: null, version: back.version, results: "targets" }), numbers = Object.fromEntries((await sql(W1, "SELECT key,id FROM agent")).map((a) => [a.key, a.id]));
  await sql(W1, "UPDATE agent_memory_leadership SET leader_id=$1,version=version+1", [numbers.closed]);
  const old = await setting();
  chk("★ F8 앞 판이 리더만 바꿔도 새 리더에게 그 허용이 넘어가지 않는다", reopened.results === "targets" && old.leader === "closed" && old.results === "sponsor", [reopened, old]);
  await setting({ leader: "liv", targets: null, version: old.version });
  await define(W1, { key: "plain", sponsor_member: "sp" });
  chk("F8 책임자가 다시 같아지면 설정 없이도 결과를 읽는다", (await review(checker, { name: lesson })).json?.next_runs?.[0]?.result === ANSWER);
  await define(W1, { key: "plain", sponsor_member: "sp2" });
  const parted = await review(checker, { name: lesson, ...proof(fid, apart) });
  chk("★ F8 읽은 뒤에 대상의 책임자가 바뀌면 그 결과로 재확인하지 못한다", !parted.ok && parted.text.includes("기억 검토"), parted.text.slice(0, 200));
  await define(W1, { key: "plain", sponsor_member: "sp" });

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
