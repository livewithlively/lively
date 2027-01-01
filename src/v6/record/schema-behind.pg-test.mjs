// 표를 고치기 전에 새 판이 요청을 받아도 에이전트가 일을 시작하는가(#6933). 자체 설치의 재시작 직후와 두 판이 함께 도는 동안이 이때다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/schema-behind.pg-test.mjs
//    PGT_PREVIOUS_DIST 에 구판 빌드를 주면 그 판이 만든 표로 시험한다. 없으면 새 표에서 뒤에 더한 칸을 떼어 같은 꼴로 만든다.
//  S1 업무와 대화의 실행이 시작되고 옛 칸의 지침이 실린다. agent_brief 에는 승인한 원칙이 있다
//  S2 그 사이에 고친 지침 · 승인한 원칙 · 남긴 피드백도 다음 실행이 받는다
//  S3 기억은 읽고 찾는다. 새 칸이 있어야 하는 저장은 «적용하는 중»(503)으로 답한다
//  S4 여기까지 없는 칸이나 표를 읽은 적이 없다 — 삼킨 오류도 센다
//  S5 표를 고치면 떠 있던 서버가 그대로 이어 쓰고, 옛 지침과 원칙은 기억으로 한 번만 옮겨진다
import pg from "pg";
import { D, policyWorld } from "./test-world.mjs";
import { oldRecords } from "./testdata/old-records.mjs";

const LATER = { knowledge_agent_memory: ["origin", "origin_ref", "pinned", "archived", "history"], agent_feedback: ["question_id", "decision_id"], open_question: ["answer_md", "answered_by", "visibility"],
  goal_link: ["basis_md"], metric_link: ["basis_md"], session_run: ["request_ref"], session_run_segment: ["applied_settings"], agent_event_queue: ["chain_root", "dedupe_key", "origin", "priority"],
  org_app_call: ["agent_assignment", "origin_run"], org_app_job: ["agent_assignment", "origin_run"], org_agent_job: ["standalone_settings"], knowledge_search_log: ["versions"], knowledge_recall_log: ["delivered_versions"] };
const older = ["DROP TRIGGER agent_guidance_from_release ON change_request", "DROP TABLE agent_event_outbox", "ALTER TABLE open_question ALTER COLUMN belief_id SET NOT NULL",
  ...Object.entries(LATER).map(([table, cols]) => `ALTER TABLE ${table} ${cols.map((c) => `DROP COLUMN IF EXISTS ${c}`).join(", ")}`)];

const missing = new Set(), run = pg.Client.prototype.query, note = (e) => { if (["42703", "42P01"].includes(e?.code)) missing.add(e.message); };
pg.Client.prototype.query = function (...a) {
  const at = a.findIndex((x) => typeof x === "function");
  if (at >= 0) { const done = a[at]; a[at] = (e, ...r) => { note(e); done(e, ...r); }; return run.apply(this, a); }
  const out = run.apply(this, a); out?.then?.(null, note); return out;
};

await policyWorld("schema_behind", async ({ W1, chk, sql, inW, own, itemsPool, define, open, token, callIt, rest, mintToken, scopes, attempt, record, upgrade }) => {
  const ROLE = "아침마다 공지를 모은다.", STYLE = "숫자는 출처와 함께 적는다.", LATER_STYLE = "숫자는 출처와 단위를 함께 적는다.";
  const web = { surface: "web", member: "boss", admin: true }, old = oldRecords((text, params) => itemsPool.query(text, params));
  const call = (tool, input, who = web) => attempt(() => inW(W1, () => record.call(tool, who, input)));
  const agentContextMd = async (member) => inW(W1, async () => (await import(D + "/v6/record/session-agent.js")).agentContextMd("plain", member));
  const has = async (table) => (await own.query("SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attname=ANY($2) AND NOT attisdropped", [table, LATER[table]])).rows.length;
  chk("준비 — 뒤에 더한 칸과 트리거가 없는 표다", (await Promise.all(["knowledge_agent_memory", "agent_feedback", "open_question", "goal_link"].map(has))).every((n) => n === 0)
    && !(await own.query("SELECT 1 FROM pg_trigger WHERE tgname='agent_guidance_from_release'")).rows.length);

  const { parseAppManifest } = await import(D + "/apps/manifest.js"), { publishAppEvent } = await import(D + "/agent-runtime/event-queue.js");
  await sql(W1, "INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES('notice-board','1.0.0',$1,'active','게시판','test')",
    [JSON.stringify(parseAppManifest({ id: "notice-board", version: "1.0.0", title: "게시판", permissions: { tools: ["app_signal"] }, provides: { events: [{ key: "posted", title: "새 글" }] } }))]);
  await define(W1, { key: "plain", charter_md: ROLE, instructions_md: STYLE, requesters: [{ kind: "all" }, { kind: "app", id: "notice-board" }], routines: [{ key: "morning", title: "아침 점검", cron: "", enabled: true, task_md: "공지를 확인한다" }] });
  await inW(W1, () => record.call("agent_trigger_set", { surface: "web", member: "sp", asker: "sp" }, { agent: "plain", trigger: "posted", revision: 0, apply: true, reason: "새 글을 받는다", patch: { app: "notice-board", kind: "event", name: "posted", duty: "morning" } }));
  const [plain] = await sql(W1, "SELECT id,member_id FROM agent WHERE key='plain'");
  const principle = async (statement, agent = plain.id) => Number((await sql(W1, "INSERT INTO principle(agent_id,statement,rationale_md,status,valid_from,created_by) VALUES($1,$2,'시험','active',now(),'boss') RETURNING id", [agent, statement]))[0].id);
  const mine = await principle("마감 전에 담당자에게 묻는다."), all = await principle("웍스 공통 원칙이다.", null);
  const NOTE = "memory:22222222-2222-4333-8444-555555555555";
  await sql(W1, "INSERT INTO knowledge_agent_memory(name,owner_agent,author,title,body_md) VALUES($1,$2,$3,'보고 순서','보고는 결론부터 적는다.')", [NOTE, plain.id, plain.member_id]);

  let n = 75000;
  const duty = { agent: "plain", conv: null, mode: "autonomous", audience: { scope: "group", placeKey: "lively:work:plain", memberId: null, hasExternal: false },
    requester: { trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:plain", kind: "automation", memberId: null, standing: "unknown", assurance: "none" } } };
  const { workBrief, workTaken } = await import(D + "/v6/record/work-brief.js");
  /** 업무 하나를 연다 — 정책 · 할 일 글 · 실행 토큰을 실제로 받는다. */
  const work = async () => {
    const o = await open({ ...duty, run: `r${++n}` }), b = await inW(W1, () => workBrief({ agentKey: "plain", routine: "morning", trigger: "manual", wokenBy: null }));
    await sql(W1, `INSERT INTO org_agent_run(id,conversation_id,state,requester,requester_key,mode,audience,asked_agent,prompt,work) VALUES($1,1,'running','{}','k','autonomous','{}','plain','업무',$2)`, [n, JSON.stringify({ agentKey: "plain", routine: "morning" })]);
    if (b.ok) await inW(W1, () => workTaken(o.id, b.brief));
    return { ok: o.r.ok, why: o.r, text: o.r.ok ? o.r.policy.instructions : "", todo: b.ok ? b.brief.text : "", tok: o.r.ok ? await token(o.id) : null };
  };
  const read = async (tok) => (await callIt(tok, "agent_brief", {})).json, statements = (b) => (b?.principles ?? []).map((p) => p.statement ?? `#${p.id}`);

  // ── S1 ──
  const first = await work();
  chk("★ S1 업무 실행이 시작되고 시작 글에 역할과 지침이 있다", first.ok && first.text.includes(ROLE) && first.text.includes(STYLE), first.why);
  const b1 = first.tok && await read(first.tok);
  chk("★ S1 agent_brief 에 웍스 공통 원칙과 승인한 원칙이 있다", b1 && ["웍스 공통 원칙이다.", "마감 전에 담당자에게 묻는다."].every((s) => statements(b1).includes(s)), b1);
  const chat = await open({ agent: "plain", conv: "behind" }), byDefault = await open({ conv: "behind-default" });
  chk("★ S1 사람과의 대화도 시작되고 지침이 실린다. 기본 에이전트도 같다", chat.r.ok && chat.r.policy.instructions.includes(STYLE) && byDefault.r.ok, [chat.r, byDefault.r]);
  chk("S1 세션에 붙인 에이전트의 글에도 지침이 있다", (await agentContextMd("u1")).includes(STYLE));
  const page = await call("agent_overview", { agent: "plain" });
  chk("S1 사람의 화면도 읽힌다", page.out?.principles?.length === 2 && page.out.principles.every((p) => p.held), page);

  // ── S2 ──
  await define(W1, { key: "plain", instructions_md: LATER_STYLE });
  const pending = await inW(W1, () => old.principle(web, { agent: "plain", add: [{ statement: "마감 이틀 전에 담당자에게 묻는다.", rationale_md: "더 이르게", supersedes_id: mine }] }));
  const approved = await call("change_review", { id: pending, action: "approve" });
  const said = await call("feedback_add", { agent: "plain", body_md: "제목을 짧게 써 주세요." });
  const second = await work(), b2 = second.tok && await read(second.tok), [kept] = await sql(W1, "SELECT instructions_md FROM agent WHERE key='plain'");
  chk("★ S2 그 사이에 고친 지침이 다음 실행에 실리고 구판이 읽는 칸에도 남는다", second.text.includes(LATER_STYLE) && !second.text.includes(STYLE) && kept.instructions_md === LATER_STYLE, second.why);
  chk("★ S2 그 사이에 승인한 원칙이 앞의 원칙을 대신한다", !approved.threw && statements(b2).includes("마감 이틀 전에 담당자에게 묻는다.") && !statements(b2).includes("마감 전에 담당자에게 묻는다."), [approved, b2?.principles]);
  chk("S2 그 사이에 남긴 피드백을 받는다", !said.threw && second.todo.includes("제목을 짧게 써 주세요."), [said, second.todo]);

  // ── S3 ──
  const got = await callIt(second.tok, "knowledge_get", { name: NOTE }), found = await callIt(second.tok, "knowledge_search", { q: "결론부터", memory: true });
  chk("S3 있던 기억은 읽고 찾는다", got.json?.knowledge?.body_md === "보고는 결론부터 적는다." && found.text.includes(NOTE), [got.text, found.text]);
  const saved = await callIt(second.tok, "knowledge_save", { memory: true, title: "새 기억", body_md: "내용" });
  chk("★ S3 기억의 저장은 «적용하는 중» 으로 답한다", !saved.ok && saved.text.includes("새 버전을 적용하는 중"), saved.text);
  const slot = await inW(W1, () => old.slot(web, { question: "공지는 언제 올리나", kind: "fact" })), asked = await inW(W1, () => old.question(web, { belief_id: slot.id, question: "공지는 언제 올리나", ask_whom: "boss" }));
  const answered = await call("question_answer", { id: asked, answer: "아침 아홉 시" });
  const person = (await inW(W1, () => mintToken({ userId: "boss", memberId: "boss", scopes: [...scopes, "admin"], followMemberScopes: true, expiresInSec: 600, label: "device-cli" }, "pgt"))).token;
  const [memory] = await sql(W1, "SELECT version FROM knowledge_agent_memory WHERE name=$1", [NOTE]);
  const { agentMemoryCapabilities } = await import(D + "/capabilities/agent-memory.js");
  const pin = await attempt(() => inW(W1, () => agentMemoryCapabilities.find((c) => c.name === "agent_memory_pin").handler({ agent: "plain", name: NOTE, expected_version: memory.version, pinned: true },
    { userId: "boss", scopes: [...scopes, "admin"], tokenSource: "session" }, { source: "rest" })));
  chk("★ S3 질문의 답과 기억의 고정도 같은 답을 준다", [answered, pin].every((x) => x.status === 503 && x.code === "not_ready"), [answered, pin]);
  const signal = () => attempt(() => inW(W1, () => publishAppEvent("notice-board", { kind: "event", name: "posted", event_id: "p1", fields: {} }, { scheduled: true }))), early = await signal();
  chk("★ S3 앱의 사건도 같은 답을 받는다 — 앱이 같은 번호로 다시 보낸다", early.status === 503 && early.code === "not_ready", early);
  const { askedByPerson } = await import(D + "/agent-runtime/event-queue.js"), { lastReview, notifyReviewEnded, notifyReviewStopped } = await import(D + "/agent-runtime/review-request.js");
  const review = await attempt(() => inW(W1, async () => [await lastReview("boss", { app: "projects", name: "task.review", fields: { task_id: 1 } }), await askedByPerson("none"), await notifyReviewEnded("r1"), await notifyReviewStopped("none")]));
  chk("★ S3 검토 요청을 읽고 끝을 알리는 자리도 없는 칸을 읽지 않는다", !review.threw && review.out[0] === null && review.out[1] === false, review);
  // 에이전트의 실행이 과업을 완료로 바꿀 때는 그 과업의 요청으로 시작한 실행인지부터 본다.
  const [plan] = await sql(W1, "INSERT INTO project(name,created_by,invite_only) VALUES('공지 정리','boss',false) RETURNING id");
  const [todo] = await sql(W1, "INSERT INTO project(level,name,status,created_by,parent_id) VALUES('task','공지 모으기','todo','boss',$1) RETURNING id", [plan.id]);
  const closed = await callIt(second.tok, "task_set_status_v6", { id: Number(todo.id), status: "done" });
  chk("★ S3 에이전트의 실행이 과업을 완료로 바꾼다", closed.ok && (await sql(W1, "SELECT status FROM project WHERE id=$1", [todo.id]))[0].status === "done", closed.text);
  const listed = await rest(person, "GET", "/api/ui/record/agents");
  chk("S3 에이전트 목록이 열린다", listed.status === 200 && listed.json?.agents?.some((a) => a.key === "plain"), listed.text);

  // ── S4 ──
  chk("★ S4 여기까지 없는 칸이나 표를 읽지 않았다", missing.size === 0, [...missing]);

  // ── S5 ──
  await upgrade(); await upgrade();
  const docs = await sql(W1, "SELECT origin,body_md,pinned,archived,version FROM knowledge_agent_memory WHERE owner_agent=$1 ORDER BY origin,id", [plain.id]);
  chk("★ S5 그 사이에 고친 지침과 승인한 원칙이 기억으로 한 번만 옮겨지고 있던 기억은 그대로다", docs.map((d) => [d.origin, d.body_md, d.pinned, d.version].join("|")).join("\n")
    === ["instruction|" + LATER_STYLE + "|true|1", "memory|보고는 결론부터 적는다.|false|1", "principle|마감 이틀 전에 담당자에게 묻는다.|true|1"].join("\n"), docs);
  const third = await work(), b3 = await read(third.tok);
  chk("★ S5 떠 있던 서버의 다음 실행이 옮겨진 지침과 원칙을 받는다", third.ok && third.text.includes(LATER_STYLE) && third.text.includes("마감 이틀 전에 담당자에게 묻는다.") && b3.principles.length === 2 && b3.principles.some((p) => Number(p.id) === all), [third.why, b3?.principles]);
  const heard = await signal(), [queued] = await sql(W1, "SELECT agent_key,duty_key,signal->>'event_id' AS event FROM agent_event_queue");
  chk("★ S5 같은 번호로 다시 보낸 사건이 접수된다", !heard.threw && queued?.agent_key === "plain" && queued.duty_key === "morning" && queued.event === "p1", [heard, queued]);
  const now = await callIt(third.tok, "knowledge_save", { memory: true, title: "새 기억", body_md: "내용", pinned: true }), done = await call("question_answer", { id: asked, answer: "아침 아홉 시" });
  chk("★ S5 기억의 저장과 질문의 답이 된다", now.ok && !done.threw && (await sql(W1, "SELECT status,answer_md FROM open_question WHERE id=$1", [asked]))[0].answer_md === "아침 아홉 시", [now.text, done]);
}, { older });
