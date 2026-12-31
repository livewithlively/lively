// 업무 실행이 시작 글과 agent_brief 에서 같은 역할·지침·원칙을 두 번 받지 않는가(#6933). 실제 Postgres와 실제 실행 토큰으로 확인한다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/brief-once.pg-test.mjs
//  B1 시작 글에 실린 역할·일하는 방식·원칙은 agent_brief 가 되풀이하지 않는다(MCP·REST 같음)
//  B2 시작한 뒤 바뀐 글은 전문을 준다 — 뒷부분만 지운 글도 바뀐 글이다
//  B3 시작 글에 없는 것(전사 원칙 · 고정하지 않은 원칙 · 번호 없이 실은 구판)은 전문을 준다
//  B4 시작 글을 받지 않은 호출(작업 행이 없는 실행 · 끝난 구간 · 사람 화면)에는 전문을 준다
//  B5 지문(sha)은 뺀 것과 관계없이 같다 · 다시 읽는 session_agent 는 전문을 준다
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("brief_once", async ({ W1, chk, sql, inW, define, open, token, callIt, rest, record, mintToken, scopes }) => {
  const ROLE = "아침마다 공지를 모은다.\n\n## 하지 않는 일\n외부에 글을 보내지 않는다.", STYLE = "먼저 지난 결과를 읽는다.\n숫자는 출처와 함께 적는다.";
  const web = { surface: "web", member: "boss", admin: true };
  const principle = async (statement, company = false) => (await inW(W1, () => record.call("principle_propose", web, {
    ...(company ? { company: true } : { agent: "plain" }), add: [{ statement, rationale_md: "까닭: " + statement.slice(0, 4) }], reason: "시험", apply: true }))).principle_ids[0];
  await define(W1, { key: "plain", charter_md: ROLE, instructions_md: STYLE });
  const one = await principle("마감 전에 담당자에게 묻는다."), two = await principle("표를 고치면\n합계를 다시 잰다."), loose = await principle("고정하지 않은 원칙이다."), all = await principle("전사 원칙이다.", true);
  await sql(W1, "UPDATE knowledge_agent_memory SET pinned=false WHERE origin='principle' AND origin_ref=$1", [loose]);

  const duty = { agent: "plain", conv: null, mode: "autonomous", audience: { scope: "group", placeKey: "lively:work:plain", memberId: null, hasExternal: false },
    requester: { trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:plain", kind: "automation", memberId: null, standing: "unknown", assurance: "none" } } };
  /** 실행을 열고 그 구간의 작업까지 적는다 — 실행기가 적는 것과 같은 칸이다. text 를 주면 그 글을 보낸 것으로 적는다. */
  let n = 71000;
  const start = async (o, text) => {
    const run = await open({ ...o, run: `r${++n}` }), said = text?.(run.r.policy.instructions) ?? run.r.policy.instructions;
    await sql(W1, `INSERT INTO org_agent_run(id,conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt) VALUES($1,1,'running','{}','k',$2,'{}','plain','업무')`, [n, run.input.mode]);
    const [seg] = await sql(W1, "INSERT INTO org_agent_run_segment(run_id,n,why,state,executor) VALUES($1,1,'start','running','agent-job') RETURNING id", [n]);
    await sql(W1, `INSERT INTO org_agent_job(status,requester,account_kind,cwd,prompt,timeout_sec,app_instructions,run_segment) VALUES('running','agent:plain','api_key','.','업무',600,$1,$2)`, [said, seg.id]);
    return { text: said, segment: seg.id, tok: await token(run.id) };
  };
  const brief = async (tok) => (await callIt(tok, "agent_brief", {})).json, of = (b, id) => b.principles.find((p) => Number(p.id) === Number(id));
  const person = (await inW(W1, () => mintToken({ userId: "boss", memberId: "boss", scopes: [...scopes, "admin"], followMemberScopes: true, expiresInSec: 600, label: "device-cli" }, "pgt"))).token;
  const asPerson = async () => (await rest(person, "GET", "/api/ui/record/agents/plain/brief")).json;

  const work = await start(duty), b = await brief(work.tok), whole = work.text + JSON.stringify(b).replaceAll("\\n", "\n");
  const times = (s) => whole.split(s).length - 1;
  chk("★ B1 시작 글과 agent_brief 를 합쳐 역할·일하는 방식·원칙의 문장이 한 번씩이다", ["아침마다 공지를 모은다.", "외부에 글을 보내지 않는다.", "먼저 지난 결과를 읽는다.", "마감 전에 담당자에게 묻는다.", "합계를 다시 잰다."].every((s) => times(s) === 1),
    ["아침마다 공지를 모은다.", "먼저 지난 결과를 읽는다.", "마감 전에 담당자에게 묻는다.", "합계를 다시 잰다."].map(times));
  chk("★ B1 뺀 자리에는 시작 글에 있다고 적고, 원칙은 번호·까닭·사례 수를 그대로 준다", b.agent.in_start_text === true && b.agent.charter_md === null && b.agent.instructions_md === null && b.agent.name === "손대지 않은 에이전트"
    && [one, two].every((id) => of(b, id)?.in_start_text === true && of(b, id).statement === null && of(b, id).rationale_md.startsWith("까닭: ") && of(b, id).cases === 0) && work.text.includes(`[원칙 ${one}] 마감 전에`), b.principles);
  const viaRest = (await rest(work.tok, "GET", "/api/ui/record/agents/plain/brief")).json;
  chk("B1 REST 로 불러도 같다", viaRest?.agent?.in_start_text === true && of(viaRest, one)?.statement === null, viaRest?.agent);
  chk("★ B3 시작 글에 없는 전사 원칙과 고정하지 않은 원칙은 전문을 준다", of(b, all)?.statement === "전사 원칙이다." && of(b, loose)?.statement === "고정하지 않은 원칙이다." && !("in_start_text" in of(b, all)) && !("in_start_text" in of(b, loose)), b.principles);

  const seen = await asPerson();
  chk("★ B4 사람 화면은 전문을 받는다", seen?.agent?.charter_md === ROLE && seen.agent.instructions_md === STYLE && !("in_start_text" in seen.agent) && seen.principles.every((p) => typeof p.statement === "string" && !("in_start_text" in p)), seen?.agent);
  chk("B5 지문은 뺀 것과 관계없이 같다", typeof b.sha === "string" && b.sha === seen.sha, [b.sha, seen.sha]);
  const { agentContextMd } = await import(D + "/v6/record/session-agent.js"), again = await inW(W1, () => agentContextMd("plain", "u1"));
  chk("B5 요약된 대화가 다시 읽는 글에는 역할과 일하는 방식이 모두 있다", again.includes(ROLE) && again.includes(STYLE));

  const chat = await start({ agent: "plain", conv: "brief-chat" }), c = await brief(chat.tok);
  chk("B1 메신저 대화의 실행도 역할·일하는 방식을 되풀이하지 않는다 — 시작 글에 싣지 않는 원칙은 전문을 준다", c.agent.in_start_text === true && c.agent.charter_md === null && !chat.text.includes("[원칙 ") && of(c, one)?.statement === "마감 전에 담당자에게 묻는다.", c.agent);

  const old = await start(duty, (t) => t.replaceAll(/\[원칙 \d+\] /g, "")), o = await brief(old.tok);
  chk("B3 번호 없이 실은 구판의 시작 글이면 원칙은 전문을 준다", old.text !== work.text && o.agent.in_start_text === true && of(o, one)?.statement === "마감 전에 담당자에게 묻는다.", o.principles);

  await define(W1, { key: "plain", charter_md: "아침마다 공지를 모은다." });
  const cut = await brief(work.tok);
  chk("★ B2 시작한 뒤 역할의 뒷부분을 지우면 바뀐 전문을 준다 — 원칙은 그대로 뺀다", cut.agent.charter_md === "아침마다 공지를 모은다." && cut.agent.instructions_md === STYLE && !("in_start_text" in cut.agent) && of(cut, one)?.in_start_text === true, cut.agent);
  await define(W1, { key: "plain", charter_md: ROLE, instructions_md: "먼저 지난 결과를 읽는다." });
  chk("B2 일하는 방식의 뒷부분을 지워도 바뀐 전문을 준다", (await brief(work.tok)).agent.instructions_md === "먼저 지난 결과를 읽는다.");
  await define(W1, { key: "plain", instructions_md: STYLE });
  chk("B2 처음 글로 되돌리면 다시 뺀다", (await brief(work.tok)).agent.in_start_text === true);
  await inW(W1, () => record.call("principle_propose", web, { agent: "plain", retire: [{ id: one, note: "바꾼다" }], add: [{ statement: "마감 이틀 전에 담당자에게 묻는다.", rationale_md: "더 이르게", supersedes_id: one }], reason: "시험", apply: true }));
  const next = await brief(work.tok);
  chk("★ B2 실행 중에 바뀐 원칙은 새 번호와 새 문장을 준다", !of(next, one) && next.principles.some((p) => p.statement === "마감 이틀 전에 담당자에게 묻는다." && !p.in_start_text) && of(next, two)?.in_start_text === true, next.principles);

  await sql(W1, "UPDATE org_agent_run_segment SET state='ended' WHERE id=$1", [work.segment]);
  const ended = await brief(work.tok);
  chk("B4 도는 구간이 없으면 전문을 준다", ended.agent.charter_md === ROLE && of(ended, two)?.statement === "표를 고치면\n합계를 다시 잰다.", ended.agent);
  const bare = await open({ ...duty, run: "r79999" }), none = await brief(await token(bare.id));
  chk("★ B4 작업 행이 없는 실행에는 전문을 준다", none.agent.charter_md === ROLE && none.agent.instructions_md === STYLE && none.principles.every((p) => typeof p.statement === "string"), none.agent);
});
