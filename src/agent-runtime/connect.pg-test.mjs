// 이은 판의 전체 흐름(#6647 통합) — 진짜 신원 · 승인(v6/record), 진짜 메신저(messenger), 진짜 실행 코어와 작업 접수(agent-runtime · agent-jobs)를 부팅과 같은 연결 파일로 잇고 끝까지 돌린다.
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/connect.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 둘뿐이다: 슬랙(messenger/fake-slack)과 컨테이너 자리(띄우라는 말만 받아 적는다). 판이 하는 일(첫 말 · 박동 · 도구 호출 · 마지막 보고)은 시험이 그 작업의 비밀 · 토큰으로 진짜 문에 대고 한다.
//  이게 틀리면: 따로는 돌고 이으면 멈춘다 — 부른 사람이 답을 못 받거나, 허락하지 않은 자료를 읽거나, 멈추라고 한 뒤에도 도구를 부른다.
//  표(명세 «통합 검증» 순서)
//   I1 기본 리브 하나 · 고르지 않으면 리브가 답한다          I2 개인 대화 — 본인이 허락하면 본인의 권한으로, 답은 그 대화에     I3 채널 — 에이전트 신원 · 본인만 보는 자료는 못 읽는다
//   I4 권한 청하기 → 본인에게만 묻고 → 남은 못 누르고 → 허락하면 새 토큰으로 이어서 읽는다     I5 되묻기 → 단추 → 이어서     I6 도는 중에 보탠 말이 판에 간다
//   I7 중단 — 토큰이 먼저 죽고, 판이 멎은 뒤에 «중단했어요», 늦은 답은 나가지 않는다 · 라이블리의 실행 목록에서도 멈춘다     I8 끝난 뒤의 토큰은 죽는다
//   I4b 메신저가 아니라 웹의 판정함에서 허락해도 기다리던 일이 이어진다     I12 실행 계정 — 설정 화면 · 메신저 · 실제 실행이 같은 판정. 쓸 수 없으면 시작하지 않고, 되돌리면 다시 돈다
//   I12b 모델을 지정하지 않았을 때도 실제 고른 계정에 맞는 스킬만 실행 폴더로 간다.
//   I9 다른 앱의 보내기 — 동의가 없으면 거절, 있으면 한 번만     I10 대화 방식을 끄면 종전 경로     I11 두 워크스페이스가 섞이지 않는다
//   I15 승격한 워크스페이스 계정 — 도는 중에 막히면 다음 계정으로     I17 요청한 사람의 계정이 먼저 · 할당과 해제
//   I14 부분 답 — 도는 중에 본인만 볼 자료를 읽으면 그 순간부터 채널에 보이지 않는다
//   I13 신원에 배정된 스킬이 판에 실린다 — 채널은 리브의 것만, 허락한 개인 대화는 본인의 것까지 · 금지 · 짝훅 · 다른 하네스 · 사람만 부르는 스킬은 빠진다
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";
import { flowTest, J, until } from "../messenger/test-world.mjs";

await flowTest("cn", async ({ chk, slack, owner, W1, W2, T1, T2, withTenant, mention, reply, dm, press, quiet, conv, jobs: appJobs, ON }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`);
  const inT = (fn, t = T1) => withTenant(t, fn), errOf = async (p) => { try { await p; return null; } catch (e) { return { status: e.status, code: e.body?.code, message: e.message }; } };
  const { itemsPool } = await at("db/client.js"), svc = await at("agent-jobs/service.js"), { liveAgentJobDeps } = await at("agent-jobs/live.js"), { registry, buildToolCandidates } = await at("capabilities/index.js");
  const { registerWebUi } = await at("web.js"), { BearerVerifier } = await at("auth/bearer.js"), { setMemberSecret, GATEWAY_OWNER } = await at("org/credentials/member-secret-store.js"), { upsertMember } = await at("org/store/members.js");
  (await at("mcp/mcp-surface.js")).setToolCandidates(buildToolCandidates());

  // ── 컨테이너 자리만 가짜 ──
  const launched = [], killed = []; let GW = "";
  (await at("agent-jobs/surface.js")).setJobSurfaceForTest({
    kind: "docker", available: async () => true, unavailableMessage: () => "", subscriptionTranscripts: true, launch: async (job, boot) => { launched.push({ id: Number(job.id), boot }); return { container: `c${job.id}` }; },
    kill: async (sid) => { killed.push(sid); }, paneView: async (job) => ({ cwd: job.cwd, gateway: GW, workspace: null }),
  });
  const app = express(); app.use((req, _res, next) => withTenant(req.headers["x-test-ws"] === "w2" ? T2 : T1, () => next())); app.use(express.json()); registerWebUi(app, new BearerVerifier());
  const server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r)); GW = `http://127.0.0.1:${server.address().port}`;
  const rest = async (token, method, path, body) => { const r = await fetch(GW + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: J(body) } : {}) }); return { s: r.status, j: await r.json().catch(() => null) }; };

  // ── 워크스페이스 준비 — 관리자 · 공용 키 · 에이전트 켜기 ──
  for (const t of [T1, T2]) await inT(async () => {
    await upsertMember({ id: "boss", display_name: "관리자", state: "active", identities: [{ system: "lvly_account", external_id: `boss-${t.slug}` }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt");
    await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-test-not-real", meta: {} }, "pgt");
  }, t);
  await owner(`UPDATE org_member SET scopes='["memory","context","items"]'::jsonb WHERE id IN ('u1','u2')`);
  const { setAgentRecordEnabled } = await at("v6/record/enabled.js"), { ensureDefaultAgent, readDefaultAgent } = await at("v6/record/default-agent.js");
  for (const t of [T1, T2]) await inT(async () => { await setAgentRecordEnabled(true, "boss", "pgt"); await Promise.all([1, 2, 3].map(() => ensureDefaultAgent({ sponsor: "boss" }))); }, t);
  await (await at("agent-runtime/connect.js")).connectAgentRuntime();
  const liv = await inT(() => readDefaultAgent()), livs = await owner(`SELECT tenant_id::text AS t, count(*)::int AS n FROM agent GROUP BY 1`);
  chk("I1 기본 리브는 워크스페이스마다 하나다(겹쳐 불러도)", liv?.name === "리브" && livs.length === 2 && livs.every((x) => x.n === 1), { liv, livs });
  await inT(async () => { await itemsPool.query(`INSERT INTO knowledge(name, title, body_md, visibility) VALUES ('doc-u1','하나의 메모','비공개 본문 4711','members')`); await itemsPool.query(`INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('doc-u1','member','u1')`); });

  await inT(async () => {
    const add = (id, o = {}) => itemsPool.query(`INSERT INTO org_harness_asset(id, kind, harness, description, body, frontmatter, target_members, paired_hook_id) VALUES ($1,'skill',$2,$3,'본문 ' || $1,$4::jsonb,$5::jsonb,$6)`, [id, o.harness ?? "all", `${id} 설명`, J(o.fm ?? {}), o.to ? J(o.to) : null, o.hook ?? null]);
    await add("sk-claude", { harness: "claude" });
    await add("sk-common"); await add("sk-mine", { to: ["u1"] }); await add("sk-codex", { harness: "codex" }); await itemsPool.query(`INSERT INTO org_hook(id, event) VALUES ('pgt-hook','PreToolUse')`); await add("sk-hook", { hook: "pgt-hook" }); await add("sk-human", { fm: { "disable-model-invocation": true } }); await add("sk-barred");
    await (await at("org/store/harness-rules.js")).setHarnessRule({ kind: "skill", id: "sk-barred", subject: { kind: "agent", id: liv.key } }, "forbid", null, { actor: "pgt" });
  });
  const skillsOf = (p) => (p.files ?? []).map((f) => /^skills\/([^/]+)\/SKILL\.md$/.exec(f.path)?.[1] ?? "").filter((x) => x.startsWith("sk-")).sort().join();

  /** 다음에 뜬 판의 첫 말 — 받은 것(지시 · 도구 토큰)과 그 뒤의 말을 할 손을 준다. */
  let seen = 0;
  const pane = async (t = T1) => {
    await until(() => launched.length > seen, 10_000); const l = launched[seen++]; if (!l) throw new Error("판이 뜨지 않았다");
    const deps = await liveAgentJobDeps(), p = await inT(() => svc.onBoot(l.id, l.boot.secret ?? l.boot, deps), t), token = p.mcp.mcpServers.lively.headers.Authorization.slice(7);
    const fail = (text) => inT(() => svc.onResult(l.id, p.secret, { exit_code: 1, stopped: null, conversation_id: null, result: { text, is_error: true, subtype: "success" }, stderr_tail: "", tail: "", read: [], steps: [] }, deps), t);
    return { ...p, id: l.id, token, fail, call: (m, path, body) => rest(token, m, path, body), tick: (b = {}) => inT(() => svc.onTick(l.id, p.secret, { live: true, read: [], ...b }, deps), t),
      end: (text, o = {}) => inT(() => svc.onResult(l.id, p.secret, { exit_code: 0, stopped: o.stopped ?? null, conversation_id: `00000000-0000-4000-8000-${String(l.id).padStart(12, "0")}`, result: text === null ? null : { text, is_error: false, subtype: "success" }, stderr_tail: "", tail: "", read: o.read ?? [] }, deps), t) };
  };
  const shown = async (ch, root, text) => { await until(() => slack.texts(ch, root).some((x) => x.includes(text)), 9000); await quiet(); return slack.texts(ch, root); };
  const card = async (ch, root, label) => { const has = (m) => slack.buttons(m).some((b) => J(b).includes(label)); await until(() => slack.visible(ch, root).some(has), 9000); await quiet(); const m = slack.visible(ch, root).filter(has).at(-1); return m && { m, b: slack.buttons(m).find((b) => J(b).includes(label)) }; };
  //  이 토큰이 지금 누구인가 — 게이트웨이의 문이 쓰는 검증기로. 받지 않으면 null.
  const verifier = new BearerVerifier(), who = (p, t = T1) => inT(() => verifier.verifyAccessToken(p.token), t).then((v) => v.extra.userId, () => null);

  let chan = "", skillSeen = {};
  // ── I3 · I4 · I8 채널 ──
  { const root = slack.newTs(); await mention("U0000001", "내 메모를 한 줄로 요약해 줘", { ts: root }); const p = await pane();
    const me = await who(p), no = await p.call("GET", "/api/ui/knowledge/doc-u1"); chan = skillsOf(p);
    chk("I3 채널에서 부르면 리브가 에이전트 신원으로 돈다 — 부른 사람만 보는 자료는 못 읽는다", p.prompt.includes("한 줄로 요약") && me === `agent-${liv.key}` && no.s !== 200 && !J(no.j).includes("4711"), { me, no: no.s, prompt: p.prompt.slice(0, 300) });
    const ask = await p.call("POST", "/api/ui/record/access/request", { capability: "knowledge_get", resource: "knowledge:doc-u1", reason: "요약에 필요합니다" });
    await p.end("허락을 기다립니다"); const dmCh = "D0000001"; const c = await card(dmCh, undefined, "이번만");
    chk("I4 모자란 권한은 본인에게만 묻는다 — 채널에는 무엇인지 나가지 않는다", ask.j?.effect === "approval_required" && !!c && !slack.texts("C1", root).some((x) => /하나의 메모|doc-u1|요약에 필요/.test(x)), { ask, dm: slack.visible(dmCh).map((m) => [m.text, slack.buttons(m).map((b) => b.text?.text)]), ch: slack.texts("C1", root) });
    if (c) { await press("U0000002", c.m, c.b); await quiet(); const n = launched.length; await press("U0000001", c.m, c.b); const p2 = await pane(); const yes = await p2.call("GET", "/api/ui/knowledge/doc-u1"), old = await p.call("GET", "/api/ui/knowledge/doc-u1"); await until(async () => (await who(p)) === null, 12_000);
      chk("I4 남이 눌러도 이어지지 않고, 본인이 허락하면 새 토큰으로 이어서 읽는다", n === seen - 1 && yes.j?.knowledge?.body_md?.includes("4711") && p2.token !== p.token && (await who(p)) === null, { n, seen, yes: yes.s, old: old.s });
      await p2.end("메모의 요지는 한 줄입니다."); const out = await shown("C1", root, "요지는 한 줄"); chk("I4 답은 부른 스레드에 한 번", out.filter((x) => x.includes("요지는 한 줄")).length === 1, out);
      chk("I8 끝난 실행의 토큰은 죽는다", (await p2.call("GET", "/api/ui/knowledge/doc-u1")).s === 401); } }

  const person = (id, scopes = ["memory", "context", "items"]) => ({ userId: id, email: "", scopes, projects: ["*"], tokenSource: "session" }), web = (n, i, user) => inT(() => registry.get(n).handler(i, user, { source: "web" }));
  // ── I4b 웹의 판정함 ──
  { await inT(() => itemsPool.query(`UPDATE agent_access_grant SET ended_at=now() WHERE ended_at IS NULL`)); const root = slack.newTs(); await mention("U0000001", "메모를 다시 봐 줘", { ts: root }); const p = await pane();
    const ask = await p.call("POST", "/api/ui/record/access/request", { capability: "knowledge_get", resource: "knowledge:doc-u1", reason: "다시 읽습니다" }); await p.end("기다림"); await quiet();
    const box = (await web("agent_access", {}, person("u1"))).pending, theirs = (await web("agent_access", {}, person("u2"))).pending, no = await errOf(web("agent_access_decide", { approval_id: ask.j.approval_id, choice: "once" }, person("u2"))); const ok = await web("agent_access_decide", { approval_id: ask.j.approval_id, choice: "once" }, person("u1"));
    const p2 = await pane(), doc = await p2.call("GET", "/api/ui/knowledge/doc-u1"); await p2.end("다시 읽은 요지입니다."); await shown("C1", root, "다시 읽은 요지");
    chk("I4b 웹의 판정함에서 본인이 허락해도 기다리던 일이 이어진다 — 남의 판정함에는 없고, 남은 정하지 못한다", box.length === 1 && theirs.length === 0 && no?.status === 403 && ok.status === "granted" && doc.j?.knowledge?.body_md?.includes("4711") && slack.texts("C1", root).some((x) => x.includes("다시 읽은 요지")), { box: box.length, theirs: theirs.length, no, ok, doc: doc.s }); }

  // ── I12 실행 계정 — 한 판정 ──
  const admin = person("boss", ["admin", "memory"]), tok = (n) => `sk-ant-oat01-${String(n).repeat(90)}`, envOf = (p) => p.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, { memberOwner, deleteMemberSecret } = await at("org/credentials/member-secret-store.js");
  /** 그 사람이 중앙에 Claude 로그인을 해 두었다. */
  const login = (m, n) => inT(() => setMemberSecret(memberOwner(m), "claude_setup_token", "", { secret: tok(n), meta: {} }, "pgt")), logout = (m) => inT(() => deleteMemberSecret(memberOwner(m), "claude_setup_token", ""));
  { const { executionAvailability } = await at("v6/record/agent-account.js"), { agentRuntime } = await at("agent-runtime/live.js"), keys = (on, who = admin) => web("agent_account_keys", { agent: liv.key, on }, who);
    const base = await inT(() => executionAvailability(null)), no = await errOf(keys(false, person("u1"))), off = await keys(false); const first = await inT(() => executionAvailability(null)), run = await inT(async () => (await agentRuntime()).availability({ agentKey: null, requester: null }));
    const n = launched.length, root = slack.newTs(); await mention("U0000001", "계정이 없는 때의 부탁", { ts: root }); await until(() => slack.texts("C1", root).some((x) => /AI 계정이 없어/.test(x)), 9000); await quiet(); const said = slack.texts("C1", root), still = launched.length;
    await keys(true); const root2 = slack.newTs(); await mention("U0000001", "계정을 되돌린 뒤의 부탁", { ts: root2 }); const p = await pane(); await p.end("다시 됩니다."); await shown("C1", root2, "다시 됩니다");
    chk("I12 실행 계정 — 설정 화면 · 첫 인사 검사 · 실행 코어가 같은 까닭을 말하고, 메신저는 시작하지 않는다. API 키는 관리자만 켜고 끈다", base.code === "ready" && no?.status === 403 && off.keys === false && [off.availability, first, run].every((x) => x.code === "no_account") && still === n && p.env.ANTHROPIC_BASE_URL?.includes("/api/llm/anthropic") && slack.texts("C1", root2).some((x) => x.includes("다시 됩니다")),
      { base: base.code, no, off, first: first.code, run: run.code, said, still: still - n }); }

  // 모델을 지정하지 않은 리브. 공용 키가 있어도 개인 ChatGPT로 먼저 답한다.
  { const { agentRuntime } = await at("agent-runtime/live.js"), { notReadyWhy } = await at("messenger/link.js"), { openInstallation } = await at("messenger/installation.js");
    const sample = J({ auth_mode: "chatgpt", tokens: { id_token: "demo", access_token: `demo.${Buffer.from(J({ exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url")}.demo`, account_id: "test" } });
    await inT(() => setMemberSecret(memberOwner("u1"), "codex_auth_json", "", { secret: sample, meta: {} }, "pgt"));
    try {
      const why = await inT(async () => notReadyWhy(await agentRuntime(), await (await openInstallation("liv")).actor("U0000001")));
      const root = slack.newTs(); await mention("U0000001", "오늘 회의 정리해 줘", { ts: root }); const p = await pane();
      await p.end("회의를 정리했습니다."); const out = await shown("C1", root, "회의를 정리했습니다.");
      chk("I12b 개인 ChatGPT로 인사와 슬랙 요청을 처리한다", why === null && p.codex === true && p.argv[0] === "codex" && out.filter((x) => x.includes("회의를 정리했습니다.")).length === 1, { why, codex: p.codex, out });
      chk("I12b 계정으로 코덱스를 고르면 채널 실행에 공용과 코덱스 전용 스킬만 싣는다",
        p.argv[0] === "codex" && skillsOf(p) === "sk-codex,sk-common", skillsOf(p));
    } finally { await inT(() => deleteMemberSecret(memberOwner("u1"), "codex_auth_json", "")); }
  }

  // ── I15 승격 — 화면에서 승격하고, 도는 중에 막히면 다음 계정으로 ──
  { await login("u2", 2); await login("boss", 3); const theirs = await errOf(web("ai_account_share", { id: "login:anthropic:u2" }, admin)); await web("ai_account_share", { id: "login:anthropic:u2" }, person("u2")); await web("ai_account_share", { id: "login:anthropic:boss" }, admin);
    const mine = await web("ai_accounts", {}, person("u1")), root = slack.newTs(); await mention("U0000001", "구독으로 도는 부탁", { ts: root }); const p = await pane(); await p.fail("You've hit your limit · resets 11pm (Asia/Seoul)"); const p2 = await pane(); await p2.end("다음 계정으로 답합니다."); const out = await shown("C1", root, "다음 계정으로 답"), after = await web("ai_accounts", {}, admin);
    const root2 = slack.newTs(); await mention("U0000001", "그다음 부탁", { ts: root2 }); const p3 = await pane(); await p3.end("곧바로 다음 계정입니다."); await shown("C1", root2, "곧바로 다음 계정");
    const noted = await inT(async () => (await itemsPool.query(`SELECT account FROM org_agent_run_segment ORDER BY id DESC LIMIT 3`)).rows.map((x) => `${x.account?.why}:${x.account?.account.id}:${x.account?.passed.map((y) => y.account.provider + "/" + y.code)}`));
    chk("I15 승격은 주인만 하고, 앞의 계정으로 돌다 막히면 다음 계정으로 잇고, 그다음 일은 처음부터 다음 계정이다. 고른 까닭이 기록에 남는다", theirs?.status === 403 && J([p, p2, p3].map(envOf)) === J([tok(2), tok(3), tok(3)]) && p2.prompt.includes("구독으로 도는 부탁") && out.filter((x) => x.includes("다음 계정으로 답")).length === 1 && !out.some((x) => /한도/.test(x))
      && J(after.workspace.map((x) => [x.owner, x.state])) === J([["u2", "limit"], ["boss", "ready"], [null, "ready"]]) && noted[0] === "workspace:boss:anthropic/none,openai/none,anthropic/limit"
      && noted[1] === "workspace:boss:anthropic/none,anthropic/limit" && noted[2] === "workspace:u2:anthropic/none,openai/none", { theirs, env: [p, p2, p3].map((x) => envOf(x)?.slice(12, 16)), out, after, noted });
    chk("I15 관리자가 아닌 구성원에게는 워크스페이스 계정의 이름과 AI 만 간다", mine.is_admin === false && mine.workspace.length === 3 && mine.workspace.every((x) => J(Object.keys(x).sort()) === J(["kind", "name", "owner_name", "provider"])), mine);
    await web("ai_account_unshare", { id: "login:anthropic:u2" }, admin); await web("ai_account_unshare", { id: "login:anthropic:boss" }, admin); await inT(() => itemsPool.query(`DELETE FROM org_model_account_state`)); }

  // ── I17 요청한 사람의 계정이 먼저다 · 할당한 계정은 그 에이전트의 정기 업무에 쓰인다 ──
  { await login("u1", 1); const root = slack.newTs(); await mention("U0000001", "내 계정으로 도는 부탁", { ts: root }); const p = await pane(); await p.end("본인 계정입니다."); await shown("C1", root, "본인 계정입니다"); const root2 = slack.newTs(); await mention("U0000002", "둘째 사람의 부탁", { ts: root2 }); const p2 = await pane(); await p2.end("둘째의 계정입니다."); await shown("C1", root2, "둘째의 계정입니다");
    const other = await errOf(web("ai_account_assign", { id: "login:anthropic:u2", agent: liv.key }, person("u1"))), got = await web("ai_account_assign", { id: "login:anthropic:u2", agent: liv.key }, person("u2")), seen1 = await web("agent_account", { agent: liv.key }, person("u1")), seen2 = await web("agent_account", { agent: liv.key }, person("u2"));
    await logout("u1"); const root3 = slack.newTs(); await mention("U0000001", "로그인을 지운 뒤의 부탁", { ts: root3 }); const p3 = await pane(); await web("ai_account_unassign", { id: "login:anthropic:u2", agent: liv.key }, person("u2")); let t = {}; await until(async () => { t = await p3.tick().catch((e) => ({ err: e.status })); return t.cancel === true || t.err === 410; }, 6000); await p3.end(null, { stopped: "canceled" }); await until(() => slack.texts("C1", root3).some((x) => /해제돼|멈췄어요|중단/.test(x)), 6000); await quiet();
    chk("I17 단체 대화에서도 이번에 부른 사람의 계정을 먼저 쓴다", J([p, p2].map(envOf)) === J([tok(1), tok(2)]), [p, p2].map((x) => envOf(x)?.slice(12, 16)));
    chk("I17 할당은 주인만 하고, 할당한 것은 주인과 책임자 · 관리자에게만 보인다", other?.status === 403 && got.mine.some((x) => x.agents.some((a) => a.key === liv.key)) && seen1.assigned.length === 0 && seen1.workspace === undefined && seen2.assigned.length === 1 && seen2.assigned[0].mine === true, { other, got: got.mine, seen1, seen2 });
    chk("I17 할당한 계정으로 돌던 일은 해제하면 멈춘다", envOf(p3) === tok(2) && (t.cancel === true || t.err === 410), { env: envOf(p3)?.slice(12, 16), t, said: slack.texts("C1", root3) });
    await logout("u2"); await logout("boss"); }

  // ── I5 · I6 되묻기 · 보탠 말 ──
  { const root = slack.newTs(); await mention("U0000001", "회의실 잡아 줘", { ts: root }); const p = await pane();
    const bad = await p.call("POST", "/api/ui/agent-runs/ask", { question: "하나뿐", options: [{ label: "가" }] }), human = await errOf(inT(() => registry.get("conversation_ask").handler({ question: "?", options: [{ label: "가" }, { label: "나" }] }, { userId: "u1", email: "", scopes: ["memory"], projects: ["*"] }, { source: "mcp" }))), q = await p.call("POST", "/api/ui/agent-runs/ask", { question: "어느 방으로 할까요?", options: [{ label: "큰 방" }, { label: "작은 방", description: "네 명" }] });
    await p.end("이 글은 사람에게 가지 않는다"); const c = await card("C1", root, "작은 방");
    chk("I5 되묻기는 단추로 나가고, 그 턴의 다른 글은 나가지 않는다", bad.s === 400 && human?.status === 403 && q.j?.asked === true && !!c && !slack.texts("C1", root).some((x) => x.includes("가지 않는다")), { bad, human, q, t: slack.texts("C1", root) });
    if (c) { await press("U0000001", c.m, c.b); const p2 = await pane(); await reply("U0000001", "오후 세 시로 부탁해", root); let t = {}; await until(async () => { t = await p2.tick(); return t.inputs?.length; }, 6000);
      chk("I5 고른 답을 들고 같은 일을 잇는다 · I6 도는 중에 보탠 말이 판에 간다", p2.prompt.includes("작은 방") && t.inputs?.[0]?.text.includes("오후 세 시"), { prompt: p2.prompt.slice(-300), t });
      await p2.end("작은 방을 세 시에 잡았습니다.", { read: t.inputs?.map((x) => x.id) }); await shown("C1", root, "세 시에 잡았습니다"); chk("I6 답이 하나로 끝난다", launched.length === seen && slack.texts("C1", root).filter((x) => x.includes("세 시에 잡았습니다")).length === 1, slack.texts("C1", root)); } }

  // ── I7 중단 — 라이블리의 실행 목록에서 ──
  { const root = slack.newTs(); await mention("U0000001", "오래 걸리는 조사 비밀 주제", { ts: root }); const p = await pane(); const u = (id, scopes = ["memory", "context", "items"]) => ({ userId: id, email: "", scopes, projects: ["*"] }), tool = (n, i, user) => inT(() => registry.get(n).handler(i, user, { source: "mcp" }));
    const mine = (await tool("run_list", { source: "conversation" }, u("u1"))).runs[0], boss = (await tool("run_list", { source: "conversation" }, u("boss", ["admin", "memory"]))).runs[0], other = (await tool("run_list", { source: "conversation" }, u("u2"))).runs, no = await errOf(tool("run_cancel", { ref: mine.ref }, u("u2")));
    const c = await tool("run_cancel", { ref: mine.ref }, u("u1")); await until(async () => (await who(p)) === null, 4000); const cut = await who(p), mid = slack.texts("C1", root), t = await p.tick().catch((e) => ({ err: e.status }));
    await p.end("늦게 나온 조사 결과", { stopped: "canceled" }); await until(async () => (await tool("run_get", { ref: mine.ref }, u("u1"))).state === "cancelled", 6000); await quiet(); const end = await tool("run_get", { ref: mine.ref }, u("u1"));
    chk("I7 실행 목록 — 맡긴 본인은 내용까지, 책임자는 상태만, 남은 보지도 멈추지도 못한다", mine.title.includes("비밀 주제") && boss.ref === mine.ref && !J(boss).includes("비밀") && other.length === 0 && no?.status === 404, { mine, boss, other, no });
    chk("I7 중단 — 토큰이 먼저 죽고, 멎기 전에는 멈추는 중이고, 늦은 답은 나가지 않는다", c.state === "stopping" && cut === null && (t.cancel === true || t.err === 410) && end.state === "cancelled" && !slack.texts("C1", root).some((x) => x.includes("늦게 나온")), { c: c.state, cut, t, end: end.state, mid, now: slack.texts("C1", root) }); }

  // ── I2 개인 대화 — 본인이 «내 권한으로» 를 켜기 전과 뒤 ──
  { await dm("U0000001", "내 메모 읽어 줘"); const p = await pane(), shy = skillsOf(p); const before = await who(p); await p.end("아직은 못 읽어요"); await until(() => slack.texts("D0000001").some((x) => x.includes("아직은 못")), 9000); await quiet();
    const on = await inT(() => registry.get("agent_personal_use_set").handler({ on: true, agent: liv.key }, { userId: "u1", email: "", scopes: ["memory", "context", "items"], projects: ["*"], tokenSource: "session" }, { source: "web" })).catch((e) => ({ err: e.message, status: e.status }));
    await dm("U0000001", "이제 다시 읽어 줘"); const p2 = await pane(), own = skillsOf(p2); const me = await who(p2), doc = await p2.call("GET", "/api/ui/knowledge/doc-u1"); await p2.end("메모에는 4711 이 있어요"); await until(() => slack.texts("D0000001").some((x) => x.includes("4711 이 있어요")), 9000); await quiet();
    skillSeen = { shy, own }; chk("I2 개인 대화 — 허락 전에는 에이전트로, 본인이 허락하면 본인의 권한으로 돌고 답은 그 대화에만", before === `agent-${liv.key}` && me === "u1" && doc.j?.knowledge?.body_md?.includes("4711") && slack.texts("D0000001").some((x) => x.includes("4711 이 있어요")) && !slack.msgs.some((m) => m.channel === "C1" && String(m.text).includes("4711")), { before, on, me, doc: doc.s, dm: slack.texts("D0000001") }); }

  // ── I14 부분 답 — 도는 중에 본인만 볼 자료를 읽으면 ──
  { await inT(() => itemsPool.query(`UPDATE agent_access_grant SET ended_at=now() WHERE ended_at IS NULL`)); const root = slack.newTs(); await mention("U0000001", "메모까지 보고 정리해 줘", { ts: root }); const p = await pane();
    const ask = await p.call("POST", "/api/ui/record/access/request", { capability: "knowledge_get", resource: "knowledge:doc-u1", reason: "정리에 필요합니다", show_to: "requester" }); await p.end("기다림"); const c = await card("D0000001", undefined, "이번만"); if (c) await press("U0000001", c.m, c.b); const p2 = await pane();
    await p2.tick({ draft: ["누구나 봐도 되는 앞부분입니다."] }); const early = await shown("C1", root, "앞부분입니다");
    const doc = await p2.call("GET", "/api/ui/knowledge/doc-u1"); await p2.tick({ draft: ["누구나 봐도 되는 앞부분입니다. 메모에는 4711 이 있고"] }); await quiet(); const mid = slack.texts("C1", root);
    await p2.end("누구나 봐도 되는 앞부분입니다. 메모에는 4711 이 있습니다."); await until(() => slack.texts("D0000001").some((x) => x.includes("4711 이 있습니다")), 9000); await quiet(); const end = slack.texts("C1", root), out = (await owner(`SELECT payload->>'text' AS t FROM org_agent_event WHERE kind='text_delta' ORDER BY id`)).map((x) => x.t);   // 메신저는 좁은 답으로 끝나면 앞부분을 걷는다 — 화면이 아니라 나간 사건을 본다
    chk("I14 부분 답 — 읽기 전의 글은 채널에 보이고, 본인만 볼 자료를 읽는 순간부터는 멈추며, 답은 본인에게만 간다", early.some((x) => x.includes("앞부분입니다")) && doc.j?.knowledge?.body_md?.includes("4711") && out.length === 1 && !J([mid, end, out]).includes("4711") && slack.texts("D0000001").some((x) => x.includes("4711 이 있습니다")), { ask: ask.j, early, doc: doc.s, out, mid, end, dm: slack.texts("D0000001").slice(-3) }); }

  chk("I13 클로드는 채널과 허락 전 1:1에서 리브의 공용과 클로드 전용 스킬을, 허락한 1:1에서 본인의 스킬까지 받는다",
    chan === "sk-claude,sk-common" && skillSeen.shy === "sk-claude,sk-common" && skillSeen.own === "sk-claude,sk-common,sk-mine", { chan, ...skillSeen });

  // 운영 실행 경로를 거친다. 모델이 호출할 동작만 직접 보내며 실제 슬랙에 게시하지 않는다.
  {
    await inT(() => itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, stage, created_by, requesters)
      VALUES ('raon','라온','boss','working','boss','[{"kind":"member","id":"u1"}]'),
             ('locked','비공개','boss','working','boss','[{"kind":"member","id":"boss"}]')`));
    const path = "/api/ui/agent-runs/relay", root = slack.newTs();
    await mention("U0000001", "라온이나와봐", { ts: root });
    const first = await pane(), list = await first.call("POST", path, {mode:"list"});
    const denied = await first.call("POST", path, {mode:"handoff", agent:"locked"});
    chk("I16 대화를 맡긴 사람에게 허용된 후보만 보이고 나머지는 거절한다", list.j?.agents?.some(a => a.key === "raon") && !list.j.agents.some(a => a.key === "locked") && denied.s === 409, [list.s, list.j?.agents, denied.s]);
    const accepted = await first.call("POST", path, {mode:"handoff", agent:"raon"});
    chk("I16 대화 실행 토큰으로만 인계 요청", accepted.j?.relayed === true, [accepted.s, accepted.j?.code]);
    await first.end("인계했습니다.");
    if (accepted.j?.relayed) {
      const next = await pane(), actor = await who(next);
      const photos = await inT(async () => (await itemsPool.query(`SELECT a.key, m.avatar FROM agent a JOIN org_member m ON m.id=a.member_id AND m.tenant_id=a.tenant_id WHERE a.key IN ('raon',$1)`, [liv.key])).rows);
      const { raster } = await at("messenger/slack/profile.js");
      const { agentAvatar } = await at("v6/record/agent-avatar.js");
      const mascot = readFileSync(new URL("../../public/media/liv-avatar.webp", import.meta.url));
      chk("I16 대상의 실제 신원과 독립된 프로필", actor === "agent-raon" && next.prompt.includes("라온이나와봐") &&
        photos.length === 2 && raster(photos.find(p => p.key === liv.key)?.avatar)?.bytes.equals(mascot) &&
        photos.find(p => p.key === "raon")?.avatar === agentAvatar("raon"), [actor, photos.map(p => p.avatar?.length)]);
      await next.end("라온이 왔어요.");
      const out = await shown("C1", root, "라온이 왔어요");
      chk("I16 같은 스레드에 라온 답변이 한 번만 달린다", out.filter(t => t.includes("라온이 왔어요")).length === 1, out.length);
    }
  }
  {
    const root = slack.newTs(), path = "/api/ui/agent-runs/relay";
    await mention("U0000001", "라온에게 물어보고 네가 정리해줘", { ts: root });
    const first = await pane(), accepted = await first.call("POST", path, { mode: "consult", agent: "raon" });
    await first.end("의견 요청");
    chk("I17 실제 실행 토큰으로 자문 요청", accepted.j?.relayed === true, accepted.s);
    if (accepted.j?.relayed) {
      const other = await pane(), blocked = await other.call("POST", path, { mode: "handoff", agent: liv.key });
      chk("I17 자문은 라온 신원으로 실행하고 다시 인계할 수 없다", await who(other) === "agent-raon" && blocked.s === 403, blocked.s);
      await other.end("자문 전용 숫자 47123");
      const again = await pane();
      chk("I17 원래 담당자만 결과를 받는다", (await who(again)) === "agent-" + liv.key && again.prompt.includes("47123"));
      await again.end("정리 결과 88");
      const out = await shown("C1", root, "정리 결과 88");
      chk("I17 스레드에는 종합한 결과만 나온다", !J(out).includes("47123") && out.filter(x => x.includes("정리 결과 88")).length === 1, out.length);
    }
  }
  // ── I9 다른 앱의 보내기 ──
  { const { appCallGrant, APP_CALL_TOOLS } = await at("apps/manifest.js"), man = { id: "crm", title: "고객 관리", version: "1.0.0", permissions: { scopes: ["memory"], app_calls: ["messenger.send"] } }, asApp = { userId: "u1", email: "", scopes: ["memory"], projects: ["*"], appId: "crm" };
    await inT(async () => { await itemsPool.query(`INSERT INTO org_app(id, title, version, manifest, source, status, enabled, visibility) VALUES ('crm','고객 관리','1.0.0',$1::jsonb,'{"kind":"inline"}'::jsonb,'active',true,'all')`, [J(man)]); await itemsPool.query(`INSERT INTO org_app_grant(app_id, member_id, scopes, tools, granted_by) VALUES ('crm','u1','["memory"]'::jsonb,$1::jsonb,'u1')`, [J([...APP_CALL_TOOLS])]); });
    const go = () => inT(() => registry.get("app_call").handler({ app_id: "messenger", capability: "send", input: { to: "u2", text: "계약서가 도착했어요", via: "liv" }, request_id: "send-1" }, asApp, { source: "mcp" })), no = await errOf(go()), sent0 = slack.msgs.filter((m) => String(m.text).includes("계약서가 도착")).length;
    await inT(() => itemsPool.query(`UPDATE org_app_grant SET tools=$1::jsonb WHERE app_id='crm'`, [J([...APP_CALL_TOOLS, appCallGrant("messenger.send")])])); const a = await go(), b = await go(); await quiet(); const got = slack.msgs.filter((m) => String(m.text).includes("계약서가 도착"));
    chk("I9 다른 앱의 보내기 — 동의가 없으면 보내지 않고, 동의하면 두 번 불러도 한 번만 간다", no?.code === "consent_required" && sent0 === 0 && a.status === "done" && J(a) === J(b) && got.length === 1 && got[0].channel === "D0000002" && /고객 관리/.test(got[0].text), { no, a, b, got: got.map((m) => [m.channel, m.text]) }); }

  // ── I11 두 워크스페이스 ──
  { const root = slack.newTs(); await mention("U0000001", "둘째 회사의 일", { ts: root, ws: "w2" }); const p = await pane(T2); const [there, here] = [await who(p, T1), await who(p, T2)], doc = await fetch(`${GW}/api/ui/knowledge/doc-u1`, { headers: { authorization: `Bearer ${p.token}`, "x-test-ws": "w1" } });
    await p.end("둘째 회사의 답"); await until(() => slack.texts("C1", root).some((x) => x.includes("둘째 회사의 답")), 9000); const list = await inT(() => registry.get("run_list").handler({ source: "conversation", all: true, limit: 100 }, { userId: "boss", email: "", scopes: ["admin", "memory"], projects: ["*"] }, { source: "mcp" }));
    const rows = await owner(`SELECT tenant_id::text AS t, count(*)::int AS n FROM org_agent_run GROUP BY 1`); chk("I11 둘째 워크스페이스의 실행 · 토큰 · 목록이 첫째에 섞이지 않는다", there === null && here === `agent-${liv.key}` && doc.status === 401 && rows.length === 2 && rows.find((x) => x.t === W2)?.n === 1 && list.runs.length === rows.find((x) => x.t === W1)?.n, { there, here, doc: doc.status, rows, n: list.runs.length }); }

  // ── I10 끄면 종전 경로 ──
  { const n = launched.length, runs = (await owner(`SELECT count(*)::int AS n FROM org_agent_run`))[0].n; await conv({ conversation: { ...ON, enabled: false } }); const root = slack.newTs(); await mention("U0000001", "꺼진 뒤의 말", { ts: root }); await quiet(); await quiet();
    chk("I10 대화 방식을 끄면 새 길로 받지 않는다", launched.length === n && (await owner(`SELECT count(*)::int AS n FROM org_agent_run`))[0].n === runs, { launched: launched.length - n }); void appJobs; }
  server.close();
});
