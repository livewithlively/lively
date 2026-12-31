// 책임자와 관리자가 담당의 독립 업무 기억과 리더의 의견을 읽고, 고정을 바꾸고, 리더 점검을 시작하는가(#6933).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/memory-people.pg-test.mjs
//  P1 책임자와 관리자는 화면에서 독립 업무 기억의 목록 · 본문 · 이전 판을 읽고 찾는다
//  P2 다른 구성원, 다른 담당의 책임자, 도구 호출, 실행 · 세션 · 표식 없는 토큰에는 열리지 않는다
//  P3 사람과 대화하며 남긴 개인 기억은 제목 · 개수 · 본문 · 이력 · 고정 모두 나오지 않는다. 관리자도 같다
//  P4 원자료가 잠긴 기억과 거기에 달린 의견은 그 자료를 볼 수 있는 사람에게만 보인다
//  P5 의견 · 답변 · 재확인 · 근거 실행을 읽는다. 실행의 지시와 결과는 싣지 않는다
//  P6 고정과 해제가 다음 업무의 시작 글에 반영되고 본문 · 이전 판 · 승인자는 그대로다. 옮겨 온 지침 · 원칙 · 판단 기준도 같다
//  P7 승인하는 사람이 따로 있는 지침은 그 사람과 관리자만 바꾼다. 담당 자신은 바꾸지 못한다
//  P8 멈춘 담당의 기억은 읽기만 한다
//  P10 지식 목록의 담당 거르개는 업무 기억을 열 수 있는 담당의 이름만 받고, 고른 담당의 기억을 화면의 주소로 이어 읽는다
//  P9 리더 점검은 대상과 목적을 정해 리더의 실행으로 시작하고, 그 실행이 검토 도구를 쓴다. 시작할 수 없으면 까닭을 준다
import { D, policyWorld } from "./test-world.mjs";
import { oldRecords } from "./testdata/old-records.mjs";

await policyWorld("memory_people", async ({ W1, W2, P, at, chk, sql, inW, itemsPool, define, open, token, callIt, rest, mintToken, scopes, attempt, record }) => {
  const caps = [...(await import(D + "/capabilities/agent-memory.js")).agentMemoryCapabilities, ...(await import(D + "/capabilities/record.js")).recordCapabilities];
  const { startCheck } = await import(D + "/capabilities/agent-memory.js");
  const user = (id, more = []) => ({ userId: id, scopes: [...scopes, ...more, ...(id === "boss" ? ["admin"] : [])], tokenSource: "session" });
  /** 사람이 화면에서 연 것과 같은 요청. 거절되면 {threw,status} 를 준다. */
  const web = (id, name, input) => attempt(() => inW(W1, () => caps.find((c) => c.name === name).handler(input, user(id), { source: "rest" })));
  const of = async (id, input = {}) => (await web(id, "agent_memory_work", { agent: "plain", ...input })).out;
  await define(W1, { key: "liv", like_member: true, sponsor_member: "sp" });
  await define(W1, { key: "plain", sponsor_member: "sp2", routines: [{ key: "morning", title: "아침 점검", cron: "", enabled: true, task_md: "공지를 확인한다" }] });
  const agents = Object.fromEntries((await sql(W1, "SELECT key,id,member_id FROM agent")).map((a) => [a.key, a]));

  let n = 73000;
  const itself = (key) => ({ trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" } });
  const work = async (key, routine = "morning") => {
    const run = await open({ agent: key, run: `r${++n}`, conv: null, mode: "autonomous", requester: itself(key), audience: { scope: "group", placeKey: "lively:work:" + key, memberId: null, hasExternal: false } });
    if (!run.r.ok) throw new Error(`시험 실행을 열지 못했습니다. ${run.r.message}`);
    await sql(W1, `INSERT INTO org_agent_run(id,conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,result_text,work)
      VALUES($1,990000,'running','{}','k','autonomous','{}',$2,'지시-비밀원문','결과-비밀원문',$3)`, [n, key, JSON.stringify({ agentKey: key, routine })]);
    return { id: n, run: run.id, text: run.r.policy.instructions, tok: await token(run.id) };
  };
  const finish = (w) => sql(W1, "UPDATE org_agent_run SET state='done',ended_at=now(),visible_to=audience WHERE id=$1", [w.id]);
  const save = async (w, title, body_md, more = {}) => (await callIt(w.tok, "knowledge_save", { memory: true, title, body_md, ...more })).json?.knowledge?.name;
  const row = async (name) => (await sql(W1, "SELECT id,version,pinned,archived,body_md,author,jsonb_array_length(history) AS old FROM knowledge_agent_memory WHERE name=$1", [name]))[0];
  const first = await work("plain"), note = await save(first, "마감 확인", "마감 공지는 원문에서 확인한다."), other = await save(first, "보고 순서", "보고는 결론부터 적는다.");
  await finish(first);

  // ── P1 ──
  for (const id of ["sp2", "boss"]) {
    const all = await of(id), one = await of(id, { name: note }), found = await of(id, { q: "결론부터" });
    const past = (await web(id, "agent_memory_history", { agent: "plain", name: note })).out;
    chk(`★ P1 ${id === "boss" ? "관리자" : "책임자"}가 독립 업무 기억의 목록·본문·이력을 읽고 내용으로 찾는다`,
      all?.total === 2 && [note, other].every((x) => all.entries.some((e) => e.name === x && !("body_md" in e))) && one?.entries[0]?.body_md === "마감 공지는 원문에서 확인한다."
      && found?.total === 1 && found.entries[0].name === other && past?.versions?.[0]?.body_md === "마감 공지는 원문에서 확인한다.", [all, one, found, past]);
  }

  // ── P2 ──
  const denied = async (id) => (await Promise.all([["agent_memory_work", {}], ["agent_memory_work", { name: note }], ["agent_memory_opinions", {}], ["agent_memory_check", {}], ["agent_memory_check", { purpose: "점검" }],
    ["agent_memory_history", { name: note }], ["agent_memory_pin", { name: note, expected_version: 1, pinned: true }]].map(([name, o]) => web(id, name, { agent: "plain", ...o })))).map((x) => x.status ?? 200);
  const u1 = await denied("u1"), sp = await denied("sp");
  chk("★ P2 다른 구성원과 다른 담당의 책임자에게는 목록·본문·의견·점검·이력·고정이 모두 닫혀 있다", [...u1, ...sp].every((s) => s === 403 || s === 404) && !(await row(note)).pinned, [u1, sp]);
  const login = async (id, label = "device-cli") => (await inW(W1, () => mintToken({ userId: id, memberId: id, scopes: [...scopes, ...(id === "boss" ? ["admin"] : [])], followMemberScopes: true, expiresInSec: 600, label }, "pgt"))).token;
  const page = async (tok, path, headers = {}) => { const r = await fetch(at + path, { headers: { authorization: "Bearer " + tok, "x-t": "1", ...headers } }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const boss = await login("boss"), other2 = await login("boss", "작업 토큰"), WORK = "/api/ui/record/memory/work?agent=plain&offset=0", UI = { "x-lively-client": "web-ui" };
  const leader = await work("liv", "review");
  const seen = await page(boss, WORK, UI), opened = await page(boss, "/api/ui/record/memory/opinions?agent=plain", UI), state = await page(boss, "/api/ui/record/memory/check?agent=plain", UI);
  chk("P1 화면의 실제 주소로 읽는다", seen.status === 200 && seen.json?.total === 2 && opened.status === 200 && opened.json?.feedback?.length === 0 && state.json?.targets?.[0]?.key === "plain", [seen, opened, state]);
  const shut = [await page(boss, WORK), await page(other2, WORK, UI), await page(first.tok, WORK, UI), await page(leader.tok, WORK, UI)].map((r) => r.status);
  chk("★ P2 화면 표식이 없는 로그인 토큰과 작업·실행 토큰에는 열리지 않는다", shut.every((s) => s === 403), shut);
  const tools = await Promise.all([boss, first.tok, leader.tok].flatMap((t) => ["agent_memory_work", "agent_memory_opinions", "agent_memory_check"].map((name) => callIt(t, name, { agent: "plain" }))));
  chk("★ P2 도구로는 부를 수 없다", tools.every((r) => !r.ok), tools.map((r) => r.text.slice(0, 80)));

  // ── P3 ──
  const [own] = await sql(W1, `INSERT INTO knowledge_agent_memory(name,owner_agent,author,personal_member,title,body_md) VALUES('memory:11111111-2222-4333-8444-555555555555',$1,'u1','u1','둘만의 약속','개인-비밀문구') RETURNING name`, [agents.plain.id]);
  for (const id of ["sp2", "boss"]) {
    const all = await of(id), by = [await web(id, "agent_memory_work", { agent: "plain", name: own.name }), await web(id, "agent_memory_history", { agent: "plain", name: own.name }),
      await web(id, "agent_memory_pin", { agent: "plain", name: own.name, expected_version: 1, pinned: true })], q = await of(id, { q: "개인-비밀문구" });
    chk(`★ P3 ${id === "boss" ? "관리자" : "책임자"}에게도 사람과 대화하며 남긴 기억은 제목·개수·본문·이력·고정이 닫혀 있다`, all?.total === 2 && q?.total === 0 && by.every((r) => r.status === 404)
      && !JSON.stringify([all, q, by]).includes("둘만의"), by.map((r) => r.status));
  }
  chk("P3 거절한 뒤에도 그 기억은 그대로다", (await row(own.name)).version === 1);

  // ── P4 · P5 ──
  const [src] = await sql(W1, "INSERT INTO source(title,visibility) VALUES('잠긴 자료','members') RETURNING id"), give = (id) => sql(W1, "INSERT INTO source_member(source_id,subject_kind,member_id) VALUES($1,'member',$2)", [src.id, id]);
  for (const id of [agents.plain.member_id, agents.liv.member_id, "sp2"]) await give(id);
  const second = await work("plain"), locked = await save(second, "잠긴 교훈", "잠긴 자료의 순서를 따른다.", { derived_from: [Number(src.id)] });
  const say = (name, more, purpose = "반복 실수 점검") => callIt(leader.tok, "agent_memory_review", { target: "plain", purpose, name, ...more });
  const opinion = (version = 1, tag = "") => ({ feedback: { version, observation: "관찰 " + tag, suggestion: "제안 " + tag, recheck: "다음 마감 " + tag } });
  const fid = (await say(note, opinion(1, "하나"))).json?.review_id, lid = (await say(locked, opinion(1, "잠김"))).json?.review_id;
  chk("★ P4 잠긴 자료에서 나온 기억은 그 자료를 볼 수 있는 책임자에게만 보인다", !!locked && (await of("sp2")).total === 3 && (await of("boss")).total === 2 && (await web("boss", "agent_memory_work", { agent: "plain", name: locked })).status === 404
    && (await web("boss", "agent_memory_history", { agent: "plain", name: locked })).status === 404 && (await web("boss", "agent_memory_pin", { agent: "plain", name: locked, expected_version: 1, pinned: true })).status === 404);
  const opinions = async (id, before_id) => (await web(id, "agent_memory_opinions", { agent: "plain", ...(before_id ? { before_id } : {}) })).out;
  const mine = await opinions("sp2"), admins = await opinions("boss");
  chk("★ P4 그 기억에 달린 의견도 같은 사람에게만 보인다", JSON.stringify(mine?.feedback.map((f) => f.id)) === JSON.stringify([lid, fid]) && JSON.stringify(admins?.feedback.map((f) => f.id)) === JSON.stringify([fid]) && !JSON.stringify(admins).includes("잠김"), [mine?.feedback.length, admins?.feedback.length]);

  const next = await work("plain");
  await callIt(next.tok, "agent_memory_feedback", { reply: { feedback_id: fid, state: "hold", reason: "다음 업무에서 확인합니다." } });
  await finish(next);
  const last = await work("plain"); await finish(last);
  //  리더와 담당의 책임자가 달라 관리자가 업무 결과를 열어야 리더가 읽고 재확인한다.
  await web("boss", "agent_memory_leader", { setting: { leader: "liv", targets: null, version: 0, results: "targets" } });
  chk("P5 준비 — 리더가 재확인할 실행의 결과를 읽는다", (await say(note)).json?.next_runs?.[0]?.result === "결과-비밀원문");
  await say(note, { follow_up: { feedback_id: fid, evidence_run_id: last.run, state: "improved", observation: "원문을 확인했다" } });
  const full = await opinions("sp2"), f = full.feedback.find((x) => x.id === fid), runs = Object.fromEntries(full.runs.map((r) => [r.run, r]));
  chk("★ P5 책임자가 의견과 담당의 답변, 재확인 결과를 읽는다", f?.memory_title === "마감 확인" && f.leader_name === "리브" && f.feedback.suggestion === "제안 하나" && f.reply?.state === "hold" && f.reply.reason === "다음 업무에서 확인합니다."
    && f.follow_up?.state === "improved" && f.follow_up.observation === "원문을 확인했다", f);
  chk("★ P5 근거가 된 실행의 업무·상태·때를 함께 준다", f?.feedback.evidence_run_id === first.run && runs[first.run]?.duty === "아침 점검" && runs[first.run].state === "done" && !!runs[first.run].ended_at && runs[last.run]?.state === "done", full.runs);
  chk("★ P5 실행의 지시와 결과 원문은 싣지 않고, 실행 이력은 볼 수 있는 책임자에게만 연다고 알린다", !JSON.stringify([full, await opinions("boss")]).includes("비밀원문") && full.runs_open === true && (await opinions("boss")).runs_open === false);
  await sql(W1, `INSERT INTO agent_memory_review(kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail)
    SELECT kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail FROM agent_memory_review CROSS JOIN generate_series(1,12) WHERE id=$1`, [fid]);
  const p1 = await opinions("sp2"), p2 = await opinions("sp2", p1.next_feedback_before_id);
  chk("P5 의견이 많으면 이어서 읽는다", p1.feedback.length === 10 && p2.feedback.length === 4 && p2.next_feedback_before_id === null && new Set([...p1.feedback, ...p2.feedback].map((x) => x.id)).size === 14, [p1.feedback.length, p2.feedback.length]);
  await sql(W1, "DELETE FROM agent_memory_review WHERE kind='feedback' AND target_id=$1 AND id>$2", [agents.plain.id, Math.max(fid, lid)]);

  // ── P6 — 스스로 남긴 기억 ──
  const pin = (id, name, version, pinned) => web(id, "agent_memory_pin", { agent: "plain", name, expected_version: version, pinned });
  const before = await row(note), on = await pin("sp2", note, before.version, true), pinnedRow = await row(note);
  chk("★ P6 책임자가 고정하면 다음 업무의 시작 글에 실린다", on.out?.knowledge?.pinned === true && (await work("plain")).text.includes(before.body_md) && !next.text.includes(before.body_md), on);
  const [audit] = await sql(W1, "SELECT actor,run_id,purpose FROM agent_memory_review WHERE kind='save' AND memory_id=$1 AND memory_version=$2", [pinnedRow.id, pinnedRow.version]);
  chk("★ P6 본문과 남긴 이는 그대로고 이전 판과 바꾼 사람이 남는다", pinnedRow.body_md === before.body_md && pinnedRow.author === agents.plain.member_id && pinnedRow.version === before.version + 1 && pinnedRow.old === before.old + 1
    && audit?.actor === "sp2" && audit.run_id === null, [pinnedRow, audit]);
  const again = await pin("sp2", note, pinnedRow.version, true), stale = await pin("sp2", note, before.version, false);
  chk("P6 같은 상태로 다시 고정하면 새 판을 만들지 않고, 옛 판 번호는 거절한다", again.out?.unchanged === true && stale.status === 409 && (await row(note)).version === pinnedRow.version, [again, stale]);
  const later = (await say(note, opinion(pinnedRow.version, "고정 뒤"))).json?.review_id;
  chk("★ P6 고정만 바꾼 판에 남긴 의견의 근거는 그 본문을 쓴 실행이다", (await opinions("sp2")).feedback.find((x) => x.id === later)?.feedback.evidence_run_id === first.run);
  await pin("boss", note, pinnedRow.version, false);
  chk("★ P6 관리자가 해제하면 다음 업무의 시작 글에서 빠지고 기억은 남는다", !(await work("plain")).text.includes(before.body_md) && (await of("sp2", { name: note })).entries[0].body_md === before.body_md);

  // ── P6 — 승인을 거쳐 옮겨 온 지침 · 원칙 · 판단 기준 ──
  const STYLE = "표는 원본과 같은 순서로 적는다.", admin = { surface: "web", member: "boss", admin: true };
  await define(W1, { key: "plain", instructions_md: STYLE });
  //  원칙을 새로 내는 도구는 없다. 옛 판이 남긴 변경안을 심고 관리자가 판정한다.
  const pending = await inW(W1, () => oldRecords((text, params) => itemsPool.query(text, params)).principle(admin, { agent: "plain", add: [{ statement: "마감 전에 담당자에게 묻는다.", rationale_md: "늦는다" }], reason: "시험" }));
  const pr = (await inW(W1, () => record.call("change_review", admin, { id: pending, action: "approve" }))).principle_ids[0];
  const { adoptBelief } = await import(D + "/v6/record/guidance-memory.js"), { wrap } = await import(D + "/v6/record/service.js"), { withTx } = await import(D + "/db/client.js");
  const [b] = await sql(W1, "INSERT INTO belief(question,kind,visibility,created_by) VALUES('무엇을 먼저 보나','criterion','open','sp2') RETURNING id");
  const adopt = async (claim) => {
    await sql(W1, "UPDATE belief_version SET valid_to=now(),closed_as='superseded' WHERE belief_id=$1 AND valid_to IS NULL", [b.id]);
    const [c] = await sql(W1, "INSERT INTO belief_candidate(belief_id,state,claim,origin,status,decided_at,created_by) VALUES($1,'claim',$2,'agent_inference','adopted',now(),'agent:plain') RETURNING id", [b.id, claim]);
    await sql(W1, "INSERT INTO belief_version(belief_id,candidate_id,state,claim,valid_from) VALUES($1,$2,'claim',$3,now()+interval '1 millisecond')", [b.id, c.id, claim]);
    await inW(W1, () => withTx((tx) => adoptBelief(wrap(tx, {}, "시험"), b.id, "sp2")));
  };
  await adopt("공지의 날짜를 먼저 본다.");
  const kinds = async (id) => Object.fromEntries((await of(id)).entries.filter((e) => e.origin !== "memory").map((e) => [e.origin, e]));
  const k = await kinds("sp2"), given = (await work("plain")).text;
  chk("P6 옮겨 온 지침·원칙·판단 기준이 종류와 함께 목록에 있고 고정을 바꿀 수 있다", k.instruction?.pinned && k.principle?.pinned && k.belief?.pinned === false && Object.values(k).every((e) => e.can_pin) && given.includes(STYLE) && given.includes(`[원칙 ${pr}]`) && !given.includes("공지의 날짜를 먼저"), k);
  await sql(W1, "INSERT INTO execution_session(id,owner,harness,desired_revision) VALUES('people-chat','u1','codex',7)");
  await sql(W1, "UPDATE agent_default SET agent_id=$1 WHERE id=1", [agents.plain.id]);
  const shown = async () => { const spec = (await inW(W1, () => record.call("agent_overview", admin, { agent: "plain" }))).spec; return [spec.instructions_md, spec.instructions_unpinned]; };
  const filled = await shown();
  const old = await row(k.instruction.name), off = await pin("sp2", k.instruction.name, k.instruction.version, false), offRow = await row(k.instruction.name), loosened = await shown();
  const column = async () => (await sql(W1, "SELECT instructions_md FROM agent WHERE key='plain'"))[0].instructions_md;
  const revision = async () => Number((await sql(W1, "SELECT desired_revision AS r FROM execution_session WHERE id='people-chat'"))[0].r);
  const less = (await work("plain")).text, { agentContextMd } = await import(D + "/v6/record/session-agent.js");
  chk("★ P6 지침을 해제하면 다음 업무와 대화의 글에서 빠지고, 구판이 읽는 칸도 비며, 본문과 승인자는 남는다", off.out?.knowledge?.pinned === false && !less.includes(STYLE) && !(await inW(W1, () => agentContextMd("plain", "u1"))).includes(STYLE)
    && await column() === null && offRow.body_md === STYLE && !offRow.archived && offRow.author === old.author && offRow.old === old.old + 1, [off, offRow]);
  chk("P6 설정 화면은 고정을 푼 지침이 따로 있음을 안다", filled[0] === STYLE && filled[1] === undefined && loosened[0] === null && loosened[1] === true, [filled, loosened]);
  chk("★ P6 열려 있는 대화에도 바뀐 지침을 다시 보내게 한다", await revision() === 8, await revision());
  await pin("sp2", k.instruction.name, offRow.version, true);
  chk("★ P6 다시 고정하면 같은 지침이 돌아온다", (await work("plain")).text.includes(STYLE) && await column() === STYLE && (await inW(W1, () => agentContextMd("plain", "u1"))).includes(STYLE));
  await sql(W1, "UPDATE agent_default SET agent_id=$1 WHERE id=1", [agents.liv.id]);
  await pin("sp2", k.principle.name, k.principle.version, false);
  const loose = await work("plain"), brief = (await callIt(loose.tok, "agent_brief", {})).json?.principles;
  chk("★ P6 원칙을 해제하면 시작 글과 agent_brief 에서 빠지고 원칙의 기록은 그대로다", !loose.text.includes("마감 전에 담당자에게") && Array.isArray(brief) && !brief.some((x) => Number(x.id) === Number(pr)) && (await sql(W1, "SELECT status FROM principle WHERE id=$1", [pr]))[0].status === "active", brief);
  await pin("sp2", k.belief.name, k.belief.version, true);
  const firm = (await work("plain")).text;
  await adopt("공지의 날짜와 담당자를 먼저 본다.");
  chk("★ P6 고정한 판단 기준은 새 판이 채택돼도 고정이 풀리지 않는다", firm.includes("공지의 날짜를 먼저 본다.") && (await work("plain")).text.includes("공지의 날짜와 담당자를 먼저 본다."), (await kinds("sp2")).belief);

  // ── P7 ──
  for (const area of ["authority", "principle"]) await sql(W1, "INSERT INTO decision_right(agent_id,area,tier,ratifier,basis_md,created_by) VALUES($1,$2,'pre_approval','u2','따로 승인한다','pgt')", [agents.plain.id, area]);
  const mineNow = await kinds("sp2"), bossNow = await kinds("boss"), refused = await pin("sp2", mineNow.instruction.name, mineNow.instruction.version, false);
  chk("★ P7 승인하는 사람이 따로 있으면 책임자는 그 지침의 고정을 바꾸지 못하고 관리자는 바꾼다", mineNow.instruction.can_pin === false && mineNow.principle.can_pin === false && mineNow.belief.can_pin === true && bossNow.instruction.can_pin && refused.status === 403
    && await column() === STYLE && (await pin("boss", mineNow.principle.name, mineNow.principle.version, true)).out?.knowledge?.pinned === true, [mineNow, refused]);
  chk("P7 스스로 남긴 기억은 책임자가 그대로 바꾼다", (await of("sp2", { name: other })).entries[0].can_pin === true && (await pin("sp2", other, 1, true)).out?.knowledge?.pinned === true);
  const self = await callIt((await work("plain")).tok, "agent_memory_pin", { name: mineNow.instruction.name, expected_version: mineNow.instruction.version, pinned: false });
  chk("★ P7 담당 자신은 승인한 지침의 고정을 바꾸지 못한다", !self.ok && await column() === STYLE, self.text.slice(0, 160));

  // ── P9 ──
  const check = (id, agent = "plain", more = {}) => web(id, "agent_memory_check", { agent, ...more }), why = async (id, agent) => (await check(id, agent)).out?.why;
  const can = (await check("boss")).out, onLeader = (await check("sp", "liv")).out;
  chk("★ P9 대상의 화면에는 그 담당 하나, 리더의 화면에는 검토 대상 전체를 준다", can?.leader?.key === "liv" && can.targets.length === 1 && can.targets[0].key === "plain" && can.why === null && onLeader?.why === null && onLeader.targets.some((t) => t.key === "plain") && !onLeader.targets.some((t) => t.key === "liv"), [can, onLeader]);
  chk("★ P9 대상의 책임자라도 리더의 책임자나 관리자가 아니면 시작할 수 없고 까닭을 준다", await why("sp2") === "not_sponsor" && (await check("sp2", "plain", { purpose: "점검" })).status === 403);
  const quick = [], { createRuntime } = await import(D + "/agent-runtime/runtime.js"), { FakeExecutor } = await import(D + "/agent-runtime/examples.js"), { agentWorkRequest } = await import(D + "/agent-runtime/work.js");
  const executor = new FakeExecutor(), account = { kind: "workspace_key", provider: "anthropic" };
  const runtime = createRuntime({ policy: () => P, messenger: () => null, executor, account: async () => ({ account, use: account, availability: { available: true, code: "ready", message: "", fix: null, until: null } }),
    isManager: async () => false, later: (fn, ms) => { if (ms <= 100) quick.push(fn); }, now: Date.now });
  await sql(W1, "SELECT setval(pg_get_serial_sequence('org_agent_run','id'),80000)");
  const begin = async (id, input) => {
    const r = await attempt(() => inW(W1, () => startCheck(user(id), input, (w) => runtime.startWork(agentWorkRequest(w)))));
    await inW(W1, async () => { while (quick.length) await quick.shift()(); });
    return r;
  };
  for (const [id, agent, who] of [["boss", "plain", "관리자가 대상의 화면"], ["sp", "liv", "리더의 책임자가 리더의 화면"]]) {
    const goal = `마감 확인을 지키는지 본다 ${id}`, r = await begin(id, { agent, target: "plain", purpose: goal }), ran = r.out?.run?.id, [saved] = ran ? await sql(W1, "SELECT * FROM org_agent_run WHERE id=$1", [ran.slice(1)]) : [];
    const told = executor.of(ran).at(-1)?.prompt ?? "", tok = ran && await token(ran), read = tok && await callIt(tok, "agent_memory_review", { target: "plain", purpose: goal, name: note });
    chk(`★ P9 ${who}에서 시작하면 리더가 그 대상과 목적을 부탁으로 받는다`, r.out?.target === "plain" && saved?.asked_agent === "liv" && saved.requester_member === id && told.includes(goal) && told.includes("(plain)의 업무 기억을 점검한다") && ["next_run_id", "next_runs", "follow_up"].every((x) => told.includes(x)) && told.includes("맡긴 사람의 부탁이 아래에 있다"), [r, told.slice(0, 900)]);
    chk(`★ P9 그 실행이 실제로 기억을 읽고 의견을 남긴다(${id})`, read?.ok && read.json?.entries?.[0]?.body_md === before.body_md && (await callIt(tok, "agent_memory_review", { target: "plain", purpose: goal, name: note, ...opinion((await row(note)).version, id) })).json?.review_id > 0, read?.text?.slice(0, 300));
  }
  (await import(D + "/agent-runtime/ports.js")).registerPolicy(P);
  const count = async () => Number((await sql(W1, "SELECT count(*) AS n FROM org_agent_run"))[0].n), had = await count(), none = await check("boss", "plain", { purpose: "실제 접수" });
  chk("P9 쓸 수 있는 실행 계정이 없으면 까닭과 함께 거절하고 실행을 남기지 않는다", none.status === 409 && none.code === "account_unavailable" && none.msg.length > 5 && await count() === had, none);
  chk("P9 목적이 비었거나 대상이 아닌 담당이면 시작하지 않는다", (await check("boss", "plain", { purpose: " " })).status === 400 && (await begin("boss", { agent: "plain", target: "closed", purpose: "점검" })).status === 409 && await count() === had);
  const settings = (targets, version) => sql(W1, `INSERT INTO agent_memory_leadership(key,leader_id,target_ids,version,updated_by) VALUES('leader',$1,$2,$3,'pgt') ON CONFLICT (tenant_id,key) DO UPDATE SET target_ids=$2,version=$3`, [agents.liv.id, targets, version]);
  await settings([agents.closed.id], 1);
  chk("★ P9 검토 대상에서 뺀 담당은 시작할 수 없다", await why("boss") === "not_target" && (await begin("boss", { agent: "plain", target: "plain", purpose: "점검" })).status === 409 && await count() === had);
  await settings(null, 2);
  await sql(W1, `UPDATE agent SET requesters='[{"kind":"member","id":"u1"}]' WHERE key='liv'`);
  chk("★ P9 리더가 요청을 받지 않는 관리자는 시작할 수 없고 까닭을 안다", await why("boss") === "not_requester" && (await begin("boss", { agent: "plain", target: "plain", purpose: "점검" })).code === "not_requester" && await why("sp", "liv") !== "not_requester");
  await sql(W1, `UPDATE agent SET requesters='[{"kind":"all"}]', stage='paused' WHERE key='liv'`);
  chk("P9 리더가 멈춰 있으면 활동 중인 리더가 없다고 알린다", await why("boss") === "no_leader");
  await sql(W1, "UPDATE agent SET stage='working' WHERE key='liv'");

  // ── P10 ──
  await define(W2, { key: "elsewhere", name: "다른 웍스 담당", charter_md: "다른 웍스의 일을 한다", sponsor_member: "sp2" });
  await sql(W1, "INSERT INTO agent(key,name,sponsor_member,created_by) VALUES('noself','신원 없는 담당','sp2','pgt')");
  const choices = async (id) => (await web(id, "agent_memory_work", {})).out?.agents ?? null, keysOf = (rows) => rows?.map((a) => a.key).sort().join();
  const every = await sql(W1, "SELECT key,name,stage,sponsor_member FROM agent WHERE member_id IS NOT NULL"), byWho = { sp: await choices("sp"), sp2: await choices("sp2"), boss: await choices("boss"), u1: await choices("u1") };
  chk("★ P10 책임자에게는 자기 담당만, 관리자에게는 모두, 다른 구성원에게는 아무 이름도 주지 않는다", ["sp", "sp2"].every((id) => keysOf(byWho[id]) === keysOf(every.filter((a) => a.sponsor_member === id)) && byWho[id].length > 0)
    && every.length > byWho.sp2.length && keysOf(byWho.boss) === keysOf(every) && byWho.u1?.length === 0 && byWho.sp2.some((a) => a.key === "plain" && a.name && a.stage), byWho);
  chk("★ P10 신원이 없는 담당과 다른 웍스의 담당은 섞이지 않는다", !JSON.stringify(byWho).includes("elsewhere") && !JSON.stringify(byWho).includes("noself"), byWho.boss);
  const LIST = "/api/ui/record/memory/work", names = await page(boss, LIST, UI), closedTo = [await page(boss, LIST), await page(other2, LIST, UI), await page(first.tok, LIST, UI), await page(leader.tok, LIST, UI)];
  chk("★ P10 담당 이름도 화면 표식이 없는 토큰과 작업·실행 토큰에는 주지 않는다", names.status === 200 && keysOf(names.json?.agents) === keysOf(every) && closedTo.every((r) => r.status === 403 && !JSON.stringify(r.json).includes("plain")), closedTo);
  const [w1, w2] = [await page(boss, LIST + "?agent=plain&limit=2&offset=0", UI), await page(boss, LIST + "?agent=plain&limit=2&offset=2", UI)], whole = await page(boss, LIST + "?limit=100&offset=0&agent=plain", UI);
  chk("P10 한 쪽의 크기를 정해 겹치지 않게 이어 읽는다", w1.json?.entries.length === 2 && w1.json.has_more === true && w2.json?.entries.length === 2 && whole.json?.entries.length === whole.json?.total && whole.json.has_more === false
    && new Set([...w1.json.entries, ...w2.json.entries].map((e) => e.name)).size === 4 && (await page(boss, LIST + "?agent=plain&limit=101", UI)).status === 400 && (await page(boss, LIST + "?agent=", UI)).status === 400, [w1, w2]);
  const u1Login = await login("u1"), TALK = "/api/ui/knowledge?memory=true&light=1&memory_of=plain&limit=100&offset=0", mineOnly = await page(u1Login, TALK, UI), bosses = await page(boss, TALK, UI);
  chk("★ P10 나와 대화하며 남긴 기억은 그 상대에게만 나온다", mineOnly.json?.total === 1 && mineOnly.json.entries[0].name === own.name && mineOnly.json.has_more === false && !("body_md" in mineOnly.json.entries[0])
    && (await page(u1Login, `/api/ui/knowledge/${encodeURIComponent(own.name)}?memory_of=plain`, UI)).json?.knowledge?.body_md === "개인-비밀문구" && !JSON.stringify(bosses.json).includes("둘만의") && (await page(u1Login, LIST + "?agent=plain", UI)).status === 403, [mineOnly, bosses]);

  // ── P8 ──
  await sql(W1, "UPDATE agent SET stage='paused' WHERE key='plain'");
  const resting = await of("sp2"), held = await pin("boss", other, 2, false);
  chk("★ P8 멈춘 담당의 기억과 이력은 읽지만 고정은 바꾸지 못하고 점검도 시작하지 않는다", resting.total === 6 && resting.entries.every((e) => e.can_pin === false) && (await web("sp2", "agent_memory_history", { agent: "plain", name: other })).out?.versions?.length === 2
    && held.status === 403 && (await row(other)).pinned === true && await why("boss") === "not_target", [resting.total, held]);
  const mineAt = (id) => page(id, `/api/ui/knowledge/${encodeURIComponent(own.name)}?memory_of=plain`, UI), kept = [];
  const requesters = (await sql(W1, "SELECT requesters FROM agent WHERE key='plain'"))[0].requesters;
  for (const [stage, who] of [["paused", requesters], ["retired", requesters], ["working", [{ kind: "member", id: "u2" }]]]) {
    await sql(W1, "UPDATE agent SET stage=$1,requesters=$2::jsonb WHERE key='plain'", [stage, JSON.stringify(who)]);
    const list = (await page(u1Login, TALK, UI)).json, doc = (await mineAt(u1Login)).json, past = await web("u1", "agent_memory_history", { agent: "plain", name: own.name });
    kept.push([stage, list?.total, doc?.knowledge?.body_md, past.out?.versions?.length, (await page(boss, TALK, UI)).json?.total, (await mineAt(boss)).status, (await mineAt(first.tok)).status]);
  }
  chk("★ P10 담당이 멈췄거나 물러났거나 더는 요청할 수 없어도 본인과 대화하며 남긴 기억은 본인만 읽는다", kept.every(([, total, body, versions, seen, bossAt, runAt]) => total === 1 && body === "개인-비밀문구" && versions >= 1 && !seen && bossAt >= 400 && runAt >= 400), kept);
  const pinned = await (async () => { await sql(W1, "UPDATE agent SET stage='paused',requesters=$1::jsonb WHERE key='plain'", [JSON.stringify(requesters)]); return web("u1", "agent_memory_pin", { agent: "plain", name: own.name, expected_version: own.version ?? 1, pinned: true }); })();
  chk("P10 멈춘 담당의 기억은 본인도 고정하지 못한다", pinned.status === 403, pinned);
  chk("P10 멈춘 담당도 목록에 남고 활동 중인 담당 뒤에 온다", (await choices("boss")).at(-1).key === "plain" && (await choices("sp2")).some((a) => a.key === "plain" && a.stage === "paused"));
});
