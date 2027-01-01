// 담당 에이전트의 역할은 시작 글과 첫 요청 글을 합쳐 한 번만 실린다(#6933). 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/role-once.pg-test.mjs
//  앞의 묶음은 키트의 실제 훅 두 개(session-preload · project-agents-inject)를 이 시험의 서버에 붙여 AI 가 받는 글을 센다. 뒤의 묶음은 같은 주소를 직접 부른다.
//
//  사양 엣지 표(행 = 확인 하나 이상) — 대화를 맡은 담당 × 어디서 연 대화 × 시작 글 · 첫 요청 글
//   S1  고르지 않음(기본 담당 리브) → 시작 글 0 · 첫 요청 1
//   S2  직접 고른 리브 → S1 과 같다
//   S3  다른 담당 → 리브의 역할과 «기본 에이전트 «리브»» 문장이 없다 · 그 담당의 역할 1
//   S4  프로젝트에 속한 대화 → 세 담당 모두 위와 같다
//   S5  담당의 글이 가지 않는 경로(하네스를 밝히지 않는 옛 훅 · 라이블리가 띄우지 않은 셸 · 훅의 글을 버리는 하네스 · 남의 세션 · 읽기 전용 · 전달 훅을 끔) → 시작 글 1
//   S6  개인 컴퓨터의 명령줄 도구 → 시작 글 1 · 첫 요청에는 있는 자리만 · 대화가 요약된 뒤(refresh)에는 첫 요청에 전문
//   S7  위탁 → 지시에 담당의 글을 넣은 실행은 시작 글 0 · 넣지 않은 실행은 1
//   S8  상시 대화 → 시작 글 0 · 첫 요청 1 · 예약문 0 · 훅의 글을 버리는 하네스면 예약문 1
//   S9  실행 전 미리보기 → 첫 요청에 실제로 가는 글과 같다 · 가지 않는 하네스에는 가지 않는다고 적는다
//   S10 캐시에 두는 글(context)은 어느 경로든 전문이다
//   S11 훅이 실을 수 있는 길이(room)를 준 요청 → 담당의 역할 · 프로젝트의 규칙 · 맡은 태스크가 모두 있고 전체가 그 길이 안이다 · 주지 않으면 전문
//   S12 담당에게 준 긴 스킬 → 길이를 주면 본문의 앞부분만 싣고 전문을 읽는 방법을 적는다 · 미리보기도 같다
//   S13 스킬과 고정한 기억이 많은 담당 · 역할과 방식이 긴 담당 × 긴 프로젝트 · 소속 없음 · 프로젝트를 뗀 대화 → 전체가 그 길이 안이다 ·
//       프로젝트의 규칙과 맡은 태스크는 모두 남는다 · 싣지 못한 것은 이름이나 읽는 방법을 적는다 · 실은 기억만 전했다고 적는다
//   S14 프로젝트에 속한 대화의 미리보기 → 담당의 글을 실제 전달과 같은 자리에서 자른다 · 소속이 없으면 전체 자리를 쓴다
//   S15 미리보기의 설정 표 → 담당의 이름 · 단계 · 책임자 · 역할 · 일하는 방식을 «없음» 으로 적지 않는다 · 원문은 보이지 않는다 · 담당에 없는 것은 없다고 적는다
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../../../kit/testlib/os-sandbox.mjs";
import { policyWorld } from "./test-world.mjs";

await policyWorld("role_once", async ({ W1, at, chk, define, inW, mintToken, rest, scopes, sql }) => {
  const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
  const { attachSessionAgent, detachSessionAgent } = await import(`${D}/v6/record/session-agent.js`);
  const { setExecutionSessionProject } = await import(`${D}/v6/execution-session-store.js`);
  const { scheduledSeat, deliverScheduled } = await import(`${D}/agent-runtime/dispatched-turn.js`);
  const times = (t, s) => String(t ?? "").split(s).length - 1;
  const LIV = "우리 회사의 전략 동료다. 실행할 수 있는 결론을 낸다.", RORA = "고객 문의를 분류하고 답변 초안을 쓴다.", DEFAULT_LINE = "이 워크스페이스의 기본 에이전트 «리브»";
  await sql(W1, `UPDATE agent SET charter_md = $1, stage = 'working' WHERE key = 'liv'`, [LIV]);
  await define(W1, { key: "rora", name: "로라", sponsor_member: "sp", charter_md: RORA, requesters: [{ kind: "all" }] });
  await sql(W1, `INSERT INTO org_hook(id, label, event, harness, source_code, content_hash, enabled) VALUES ('project-agents-inject', '안내 전달', 'UserPromptSubmit', 'all', 'x', 'x', true)`);
  const auth = async (id) => (await inW(W1, () => mintToken({ userId: id, memberId: id, scopes, label: "device-cli" }, "pgt"))).token;
  const me = await auth("u1"), other = await auth("u2");

  const pid = (await sql(W1, `INSERT INTO project(level, name, status, created_by) VALUES ('project', '문의 정리', 'active', 'u1') RETURNING id`))[0].id;
  await sql(W1, `UPDATE project SET folder = 'project/' || id WHERE id = $1`, [pid]);
  fs.mkdirSync(path.join(process.env.TERMINAL_ROOT_SHARED, "project", String(pid)), { recursive: true });

  let n = 0xa0000000;
  const newId = () => `box-u1-${(++n).toString(16)}`;
  /** 라이블리가 연 대화 하나 — 여는 기록과 상태 행까지 있는 자리. */
  const opened = async ({ agent, project, harness = "claude", source = "web", purpose = "conversation", kind = "human", cols = {} } = {}) => {
    const sid = newId();
    await sql(W1, `INSERT INTO session_entry(session_id, owner, source, purpose) VALUES ($1, 'u1', $2, $3)`, [sid, source, purpose]);
    await sql(W1, `INSERT INTO org_session_state(id, owner, label, dir, harness, kind, read_only) VALUES ($1, 'u1', '대화', '/tmp', $2, $3, $4)`, [sid, harness, kind, cols.read_only ?? false]);
    if (project) await inW(W1, () => setExecutionSessionProject({ id: sid, owner: "u1", harness, projectId: pid }));
    if (agent) await inW(W1, () => attachSessionAgent(sid, "u1", agent));
    return sid;
  };
  /** 키트가 싣는 것과 같은 선택 — 이 세션에 실을 글이 따로 오면 그것을, 아니면 전문을. */
  const start = async (sid, harness, tok = me) => { const r = await rest(tok, "GET", `/api/ui/org/preview${harness ? `?harness=${harness}` : ""}`, undefined, W1, sid); return { ...r.json, text: r.json?.session_context ?? r.json?.context ?? "" }; };
  const first = async (sid, query = "", tok = me) => {
    const b = (await rest(tok, "GET", `/api/ui/execution-sessions/${sid}/project-context?knownRevision=-1${query}`, undefined, W1, sid)).json ?? {};
    return [b.run_guide?.body, b.content ?? b.agent_context].filter(Boolean).join("\n\n");
  };
  const roles = (text) => [times(text, LIV), times(text, RORA), times(text, DEFAULT_LINE)].join();

  // ══════════ 실제 훅 두 개가 AI 에게 건네는 글 ══════════
  const HOOKS = fileURLToPath(new URL("../../../kit/hooks/", import.meta.url));
  const homes = [];
  const home = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), "role-once-")); fs.mkdirSync(path.join(h, "tmp")); homes.push(h); return h; };
  const run = (file, input, env, h) => new Promise((done) => {
    const child = spawn(process.execPath, [path.join(HOOKS, file)], { cwd: h, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, ...sandboxEnv({ home: h, tmp: path.join(h, "tmp") }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_TOKEN: me, LIVELY_GATEWAY_URL: at, ...env } });
    let out = ""; child.stdout.on("data", (c) => { out += c; });
    child.on("close", () => done(out)); child.stdin.end(JSON.stringify(input));
  });
  /** 세션을 열고 첫 요청을 보낸다. session = 라이블리가 붙인 번호 · native = 하네스의 대화 번호. */
  const deliver = async ({ session, native = "3f1b2c4d-0000-4000-8000-000000000001", env = {} }) => {
    const h = home(), e = { ...(session ? { LIVELY_SESSION_ID: session, LIVELY_SESSION_KIND: "human" } : {}), ...env };
    const begin = await run("session-preload.mjs", { session_id: native, hook_event_name: "SessionStart", source: "startup" }, e, h);
    const ask = () => run("examples/project-agents-inject.org-hook.mjs", { session_id: native, cwd: h, prompt: "문의를 정리해 줘" }, e, h);
    const cached = (() => { try { return fs.readFileSync(path.join(h, ".lively", "context.md"), "utf8"); } catch { return ""; } })();
    return { begin, asked: await ask(), again: await ask(), cached };
  };
  const plain = await deliver({ session: await opened() });
  chk("★ S1 담당을 고르지 않은 대화 — 리브의 역할은 첫 요청에 한 번만 있고 시작 글에는 없다",
    roles(plain.begin) === "0,0,0" && /회사|나/.test(plain.begin) && roles(plain.asked) === "1,0,0" && plain.asked.includes("## 맡은 역할") && roles(plain.again) === "0,0,0",
    [roles(plain.begin), roles(plain.asked), roles(plain.again), plain.begin.slice(0, 200)]);
  chk("★ S10 컴퓨터에 남겨 두는 글은 전문이다 — 라이블리 밖에서 연 셸이 오프라인일 때 쓴다", roles(plain.cached) === "1,0,1", plain.cached.slice(0, 200));
  const chosen = await deliver({ session: await opened({ agent: "liv" }) });
  chk("★ S2 리브를 직접 고른 대화도 같다", roles(chosen.begin) === "0,0,0" && roles(chosen.asked) === "1,0,0", [roles(chosen.begin), roles(chosen.asked)]);
  const rora = await deliver({ session: await opened({ agent: "rora" }) });
  chk("★ S3 다른 담당을 고른 대화 — 리브의 역할과 «기본 에이전트» 문장은 없고 그 담당의 역할이 한 번 있다",
    roles(rora.begin) === "0,0,0" && roles(rora.asked) === "0,1,0" && !/기본 에이전트 «리브»/.test(rora.begin + rora.asked), [roles(rora.begin), roles(rora.asked)]);
  const mac = "3f1b2c4d-0000-4000-8000-0000000000aa";
  await inW(W1, () => setExecutionSessionProject({ id: `claude-${mac}`, owner: "u1", harness: "claude", projectId: pid }));
  const outside = await deliver({ native: mac, env: { LIVELY_RUN: "1" } });
  chk("★ S6 개인 컴퓨터의 명령줄 도구 — 시작 글에 역할이 남고, 첫 요청에는 그 자리만 알린다",
    roles(outside.begin) === "1,0,1" && roles(outside.asked) === "0,0,0" && outside.asked.includes("## 맡은 역할") && outside.asked.includes("«에이전트 — 리브» 절과 같다"),
    [roles(outside.begin), roles(outside.asked)]);
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });

  // ══════════ 담당 × 소속 ══════════
  for (const [name, agent, want] of [["고르지 않음", null, "1,0,0"], ["직접 고른 리브", "liv", "1,0,0"], ["다른 담당", "rora", "0,1,0"]]) {
    for (const project of [false, true]) {
      const sid = await opened({ agent, project }), s = await start(sid, "claude"), f = await first(sid);
      chk(`★ S${project ? 4 : agent ? agent === "liv" ? 2 : 3 : 1} ${name} · ${project ? "프로젝트에 속한 대화" : "소속 없는 대화"} — 합쳐 한 번`,
        roles(s.text) === "0,0,0" && roles(f) === want && roles(s.context) === "1,0,1", [roles(s.text), roles(f), roles(s.context)]);
    }
  }
  // 여는 중에는 상태 행과 소속이 아직 없다. 시작 글은 그때 읽는다.
  const early = newId();
  await sql(W1, `INSERT INTO session_entry(session_id, owner, source, purpose) VALUES ($1, 'u1', 'project', 'conversation')`, [early]);
  chk("★ S4 소속과 상태 행이 아직 없는 때에 읽은 시작 글에도 역할이 없다", roles((await start(early, "claude")).text) === "0,0,0");
  for (const harness of ["codex", "cursor"]) {
    const sid = await opened({ harness });
    chk(`S1 ${harness} 도 같다`, roles((await start(sid, harness)).text) === "0,0,0" && roles(await first(sid)) === "1,0,0");
  }

  // ══════════ 담당의 글이 가지 않는 경로 — 시작 글에 남는다 ══════════
  const a = await opened(), stays = async (label, sid, harness, tok) => {
    const s = await start(sid, harness, tok);
    chk(`★ S5 ${label} — 시작 글에 역할이 한 번 있다`, roles(s.text) === "1,0,1" && s.session_context === undefined, [roles(s.text), !!s.session_context]);
  };
  await stays("하네스를 밝히지 않는 옛 훅", a);
  await stays("라이블리가 띄우지 않은 셸", undefined, "claude");
  await stays("남의 세션 번호", a, "claude", other);
  await stays("외부에서 시작한 대화", `claude-${mac}`, "claude");
  for (const harness of ["opencode", "antigravity", "grok"]) await stays(`훅의 글을 버리는 하네스 ${harness}`, await opened({ harness }), harness);
  const ro = await opened({ cols: { read_only: true } });
  await stays("읽기 전용 대화", ro, "claude");
  chk("S5 읽기 전용 대화의 첫 요청에는 담당의 글이 없다", roles(await first(ro)) === "0,0,0");
  await sql(W1, `UPDATE org_hook SET enabled = false WHERE id = 'project-agents-inject'`);
  const list = (await rest(me, "GET", "/api/ui/org/runner/hooks?harness=claude", undefined, W1, a)).json?.hooks ?? [];
  await stays("전달하는 훅을 끈 웍스", a, "claude");
  chk("S5 그 웍스의 대화에는 전달하는 훅이 내려가지 않는다", !list.some((h) => h.id === "project-agents-inject"), list.map((h) => h.id));
  await sql(W1, `UPDATE org_hook SET enabled = true WHERE id = 'project-agents-inject'`);

  // ══════════ 외부에서 시작한 대화 — 담당 × 요약 전후 ══════════
  const ext = `claude-${mac}`, act = (query) => first(ext, query);
  chk("★ S6 요약된 뒤에는 역할 전문을 다시 싣는다", roles(await act("&refresh=1")) === "1,0,0" && roles(await act()) === "0,0,0", [roles(await act("&refresh=1")), roles(await act())]);
  await inW(W1, () => attachSessionAgent(ext, "u1", "liv"));
  chk("★ S6 직접 고른 리브도 같다", roles(await act()) === "0,0,0" && (await act()).includes("«에이전트 — 리브» 절과 같다") && roles(await act("&refresh=1")) === "1,0,0");
  await inW(W1, () => attachSessionAgent(ext, "u1", "rora"));
  chk("★ S6 다른 담당을 붙이면 그 담당의 역할을 전문으로 싣는다", roles(await act()) === "0,1,0");
  await inW(W1, () => detachSessionAgent(ext, "u1"));

  // ══════════ 위탁 · 상시 대화 ══════════
  const job = async (agent) => {
    const sid = await opened({ source: "delegate", purpose: "delegate", kind: "task" });
    await sql(W1, `INSERT INTO org_task(requester, prompt, harness, status, session_id) VALUES ('u1', '정리', 'claude', 'running', $1)`, [sid]);
    if (agent) await inW(W1, () => attachSessionAgent(sid, "u1", agent));
    return sid;
  };
  const given = await job("rora"), bare = await job(null);
  chk("★ S7 위탁 지시에 담당의 글을 넣은 실행은 시작 글에 역할이 없다 · 넣지 않은 실행은 남는다", roles((await start(given, "claude")).text) === "0,0,0" && roles((await start(bare, "claude")).text) === "1,0,1"
    && roles(await first(given)) === "0,0,0", [roles((await start(given, "claude")).text), roles((await start(bare, "claude")).text)]);

  const say = async (sid) => { let sent = ""; await inW(W1, async () => deliverScheduled(await scheduledSeat(sid), "매일 할 일", async (s) => { sent = s; })); return sent; };
  const daily = await opened({ source: "schedule", purpose: "schedule", kind: "managed" });
  const dBegin = await start(daily, "claude"), dFirst = await first(daily), dSaid = await say(daily);
  chk("★ S8 상시 대화 — 첫 요청에 한 번 실리고 시작 글과 예약문에는 없다", roles(dBegin.text) === "0,0,0" && roles(dFirst) === "1,0,0" && roles(dSaid) === "0,0,0" && dSaid.includes("매일 할 일"),
    [roles(dBegin.text), roles(dFirst), roles(dSaid)]);
  const known = (await rest(me, "GET", `/api/ui/execution-sessions/${daily}/project-context?knownRevision=0`, undefined, W1, daily)).json?.run_guide?.revision;
  chk("S8 같은 담당의 글을 두 번째 요청에 다시 보내지 않는다", !!known && !(await rest(me, "GET", `/api/ui/execution-sessions/${daily}/project-context?knownRevision=0&knownGuideRevision=${known}`, undefined, W1, daily)).json?.run_guide);
  chk("★ S8 이미 열린 일반 대화에 보낸 예약문도 역할을 되풀이하지 않는다", roles(await say(a)) === "0,0,0");
  const files = await opened({ harness: "opencode", source: "schedule", purpose: "schedule", kind: "managed" });
  chk("★ S8 훅의 글을 버리는 하네스의 예약문에는 역할이 있다", roles(await say(files)) === "1,0,0");

  // ══════════ 훅이 실을 수 있는 길이 ══════════
  const RULE = "- 고객에게 보내기 전에 책임자가 읽는다.", big = (await sql(W1, `INSERT INTO project(level, name, status, created_by, description) VALUES ('project', '긴 프로젝트', 'active', 'u1', '처음 받은 지시다.') RETURNING id`))[0].id;
  await sql(W1, `UPDATE project SET folder = 'project/' || id WHERE id = $1`, [big]);
  const task = (await sql(W1, `INSERT INTO project(level, parent_id, name, status, created_by) SELECT 'task', $1, '긴 프로젝트의 할 일 ' || n, 'active', 'u1' FROM generate_series(1, 220) n RETURNING id`, [big]))[0].id;
  const bigDir = path.join(process.env.TERMINAL_ROOT_SHARED, "project", String(big));
  fs.mkdirSync(bigDir, { recursive: true });
  fs.writeFileSync(path.join(bigDir, "AGENTS.md"), `# 긴 프로젝트   (프로젝트 #${big})\n\n<!-- LIVELY:RULES — 아래는 사람이 작성·편집 (digest 는 자동 갱신, 규칙은 보존) -->\n## 규칙\n${RULE}\n`);
  const inBig = async (o) => {
    const sid = await opened(o);
    await inW(W1, () => setExecutionSessionProject({ id: sid, owner: "u1", harness: "claude", projectId: big }));
    await sql(W1, `UPDATE execution_session SET task_id = $1 WHERE id = $2`, [task, sid]);
    return sid;
  };
  const parts = (t) => ({ role: times(t, LIV), rule: times(t, RULE), mine: times(t, "## 이 세션의 태스크"), about: times(t, "처음 받은 지시다."), list: times(t, "긴 프로젝트의 할 일 150"), left: times(t, "목록을 뺐다") });
  const whole = parts(await first(await inBig()));
  chk("★ S11 길이를 주지 않은 요청에는 전문이 간다", JSON.stringify(whole) === JSON.stringify({ role: 1, rule: 1, mine: 1, about: 1, list: 1, left: 0 }), whole);
  for (const [harness, list] of [["", false], ["cursor", false], ["codex", true]]) {
    const { asked } = await deliver({ session: await inBig({ harness: harness || "claude" }), env: { LIVELY_HARNESS: harness } });
    const got = parts(asked), want = { role: 1, rule: 1, mine: 1, about: 1, list: list ? 1 : 0, left: list ? 0 : 1 };
    chk(`★ S11 긴 프로젝트의 첫 요청(${harness || "claude"}) — 담당의 역할 · 규칙 · 맡은 태스크가 모두 있다`, JSON.stringify(got) === JSON.stringify(want) && (list || asked.length < 8600), [got, asked.length]);
  }
  await sql(W1, `INSERT INTO org_harness_asset(id, kind, harness, description, body, frontmatter, content_hash, agent_key) VALUES ('long-steps', 'skill', 'all', '긴 절차', $1, '{}'::jsonb, 'x', 'rora')`, [`첫 절차다.\n${"중간 절차를 따른다.\n".repeat(500)}마지막 절차다.`]);
  const skilled = await inBig({ agent: "rora" }), steps = (t) => [times(t, "첫 절차다."), times(t, "마지막 절차다."), times(t, "session_agent {skill:'long-steps'}"), times(t, RULE)].join();
  const short = await first(skilled, "&room=8300");
  chk("★ S12 담당의 긴 스킬은 앞부분만 싣고 전문을 읽는 방법을 적는다 · 프로젝트의 규칙은 남는다", steps(short) === "1,0,1,1" && short.length <= 8300, [steps(short), short.length]);

  const RULES = ["- 규칙의 첫 줄이다.", ...Array.from({ length: 28 }, (_, i) => `- 규칙 ${i}번을 고객에게 보내기 전에 지킨다.`), "- 규칙의 마지막 줄이다."];
  fs.writeFileSync(path.join(bigDir, "AGENTS.md"), `# 긴 프로젝트   (프로젝트 #${big})\n\n<!-- LIVELY:RULES — 아래는 사람이 작성·편집 (digest 는 자동 갱신, 규칙은 보존) -->\n## 규칙\n${RULES.join("\n")}\n`);
  const HEAD = "긴 담당의 첫 문장이다.", STYLE = "방식의 첫 문장이다.", LAST = "방식의 마지막 문장이다.";
  await define(W1, { key: "heavy", name: "무거운 담당", sponsor_member: "sp", charter_md: HEAD, instructions_md: `${STYLE}\n${LAST}`, requesters: [{ kind: "all" }] });
  await define(W1, { key: "wordy", name: "말이 긴 담당", sponsor_member: "sp", charter_md: `${HEAD}\n${"역할을 자세히 적은 문장이다. ".repeat(200)}`, instructions_md: `${STYLE}\n${"방식을 자세히 적은 문장이다. ".repeat(200)}\n${LAST}`, requesters: [{ kind: "all" }] });
  for (const i of [1, 2, 3]) await sql(W1, `INSERT INTO org_harness_asset(id, kind, harness, description, body, frontmatter, content_hash, agent_key) VALUES ($1, 'skill', 'all', '절차', $2, '{}'::jsonb, 'x', 'heavy')`, [`heavy-skill-${i}`, `절차 ${i}의 첫 줄이다.\n${"절차를 따른다.\n".repeat(300)}`]);
  const pins = [];
  for (const agent of ["heavy", "wordy"]) {
    const sid = await opened({ agent });
    for (const i of [1, 2, 3]) {
      const r = await rest(me, "POST", "/api/ui/knowledge", { memory: true, title: `${agent} 기억 ${i}`, body_md: `${agent} 기억 ${i}의 첫 줄이다.\n${`다음에도 쓸 교훈 ${i}이다. `.repeat(75)}`, pinned: true }, W1, sid);
      pins.push(r.json?.knowledge?.name);
    }
  }
  chk("S13 배선: 고정한 기억을 담당마다 세 건 남겼다", pins.filter(Boolean).length === 6 && new Set(pins).size === 6, pins);
  const told = async (sid) => {
    const b = (await rest(me, "GET", `/api/ui/execution-sessions/${sid}/project-context?knownRevision=-1&room=8300`, undefined, W1, sid)).json ?? {};
    return { text: [b.run_guide?.body, b.content ?? b.agent_context].filter(Boolean).join("\n\n"), receipts: b.agent_pins?.receipts?.length ?? 0 };
  };
  for (const agent of ["heavy", "wordy"]) {
    const gone = await opened({ agent });
    await inW(W1, () => setExecutionSessionProject({ id: gone, owner: "u1", harness: "claude", projectId: null }));
    for (const [place, sid] of [["긴 프로젝트", await inBig({ agent })], ["소속 없음", await opened({ agent })], ["프로젝트를 뗀 대화", gone]]) {
      const { text, receipts } = await told(sid), mine = place === "긴 프로젝트";
      const kept = pins.filter((_, i) => text.includes(`${agent} 기억 ${i % 3 + 1}의 첫 줄이다.`) && (i < 3) === (agent === "heavy"));
      const got = { room: text.length <= 8300, head: times(text, HEAD), style: times(text, STYLE), rules: RULES.filter((r) => text.includes(r)).length, task: times(text, "## 이 세션의 태스크"), receipts: receipts === kept.length };
      chk(`★ S13 ${agent === "heavy" ? "스킬과 기억이 많은 담당" : "역할과 방식이 긴 담당"} · ${place} — 길이 안에 역할 · 규칙 · 맡은 태스크가 있다`,
        JSON.stringify(got) === JSON.stringify({ room: true, head: 1, style: got.style, rules: mine ? RULES.length : 0, task: mine ? 1 : 0, receipts: true }) && (agent === "wordy" || got.style === 1), [got, text.length, receipts]);
      const cut = text.includes("…(이하 생략 — 전문은 session_agent 로 읽는다)"), names = (what) => new RegExp(`싣지 못한 ${what} (\\d+)개: ([^)]*)`).exec(text);
      const lost = names("기억"), skills = names("스킬"), listed = [1, 2, 3].filter((i) => text.includes(`절차 ${i}의 첫 줄이다.`)).length;
      if (agent === "wordy" && mine) chk("★ S13 역할과 방식의 뒤를 잘랐으면 전문을 읽는 방법을 적는다", cut && !text.includes(LAST) && kept.length === 0, [cut, kept.length]);
      else chk(`★ S13 싣지 못한 기억과 스킬의 이름을 적는다(${agent} · ${place})`, cut || (Number(lost?.[1] ?? 0) + kept.length === 3 && pins.some((name) => lost?.[2].includes(name))
        && (agent === "wordy" || Number(skills?.[1] ?? 0) + listed === 3)), [cut, lost?.[0], kept.length, skills?.[0], listed]);
    }
  }
  const sent = await deliver({ session: await inBig({ agent: "wordy" }) });
  chk("★ S13 실제 훅이 전한 글에도 규칙과 맡은 태스크가 모두 있다", RULES.every((r) => sent.asked.includes(r)) && times(sent.asked, "## 이 세션의 태스크") === 1 && times(sent.asked, HEAD) === 1 && sent.asked.length < 8600, sent.asked.length);
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });

  // ══════════ 실행 전 미리보기 ══════════
  const preview = async (body) => (await rest(me, "POST", "/api/ui/run-settings/preview", body, W1)).json ?? {};
  for (const agent of [null, "liv", "rora"]) {
    const sid = await opened({ agent }), p = await preview({ purpose: "conversation", simulation: { session_id: sid } }), f = await first(sid, "&room=8300");
    chk(`★ S9 미리보기가 첫 요청에 가는 글과 같다(${agent ?? "고르지 않음"})`, p.decision?.ok === true && p.text.length > 200 && f.startsWith(p.text) && roles(p.text) === roles(f), [p.decision?.message, roles(p.text), roles(f)]);
  }
  {
    const OWN = ["profile", "lifecycle", "reviewers", "role", "workingStyle"], had = (p) => OWN.map((k) => p.decision?.settings?.find((s) => s.key === k)?.status).join();
    const { agentGuidance } = await import(`${D}/v6/record/guidance-memory.js`);
    for (const a of await sql(W1, `SELECT * FROM agent WHERE key IN ('liv', 'rora') ORDER BY key`)) {
      const key = a.key, lead = !!a.sponsor_member, role = !!a.charter_md, style = await inW(W1, () => agentGuidance(a));
      const p = await preview({ purpose: "conversation", simulation: { session_id: await opened({ agent: key }) } }), want = [true, true, lead, role, !!style].map((v) => v ? "enforced" : "absent").join();
      chk(`★ S15 미리보기는 담당의 이름과 단계, 책임자, 역할, 일하는 방식을 «없음» 으로 적지 않고 원문도 보이지 않는다(${key})`,
        had(p) === want && role && !JSON.stringify(p.decision.settings).includes(key === "liv" ? LIV : RORA), [had(p), want]);
    }
  }
  const shown = await preview({ purpose: "conversation", simulation: { session_id: skilled } });
  chk("★ S12 긴 스킬이 있는 담당의 미리보기도 실제로 가는 길이로 보여 준다", steps(shown.text) === "1,0,1,0" && short.startsWith(shown.text), [steps(shown.text), shown.text?.length, short.length]);
  {
    const CUT = "…(이하 생략 — 전문은 session_agent 로 읽는다)", NOTE = "프로젝트의 규칙과 맡은 태스크도 이 글 뒤에";
    const both = async (sid) => {
      const p = await preview({ purpose: "conversation", simulation: { session_id: sid } }), real = await told(sid);
      return { size: p.text?.length, plan: p.text?.indexOf(CUT), real: real.text.indexOf(CUT), starts: real.text.startsWith(p.text), note: !!p.decision?.limitations?.some((s) => s.startsWith(NOTE)) };
    };
    const inside = await both(await inBig({ agent: "wordy" })), alone = await both(await opened({ agent: "wordy" }));
    chk("★ S14 프로젝트에 속한 대화의 미리보기는 실제와 같은 자리에서 담당의 글을 자르고 뒤에 이어질 글을 적는다",
      inside.real > 0 && inside.plan === inside.real && inside.starts && inside.note, inside);
    fs.appendFileSync(path.join(bigDir, "AGENTS.md"), `\n${"- 팀이 더 적은 규칙이다.\n".repeat(200)}`);
    const longer = await both(await inBig({ agent: "wordy" }));
    chk("★ S14 규칙이 길어지면 미리보기의 담당 글도 그만큼 짧아진다", longer.plan === longer.real && longer.starts && longer.plan < inside.plan - 1000, [longer, inside]);
    chk("S14 소속 없는 대화의 미리보기는 실제 글의 앞부분과 같고 그 안내가 없다", alone.starts && alone.size > 7000 && !alone.note, alone);
  }
  const forecast = await preview({ purpose: "schedule", simulation: { session_id: daily, prompt: "매일 할 일" } });
  chk("★ S9 예약문의 미리보기에도 역할이 없고, 첫 요청에 간다고 적는다", forecast.decision?.ok === true && roles(forecast.text) === "0,0,0" && dSaid.endsWith(forecast.text) && forecast.decision.limitations.some((s) => s.includes("첫 요청 때 한 번")), forecast.decision);
  const state = (p, k) => { const s = p.decision?.settings?.find((x) => x.key === k); return s && [s.status, s.reason ?? ""].join("|"); };
  chk("★ S15 예약문의 표에는 역할을 첫 요청 때 전달한다고 적고, 일정은 부르는 예약이 정한다고 적는다", ["role", "workingStyle"].every((k) => /^separate\|.*첫 요청/.test(state(forecast, k)))
    && ["profile", "lifecycle"].every((k) => state(forecast, k)?.startsWith("enforced")) && ["timezone", "schedule", "triggerEnabled"].every((k) => /^separate\|.*예약이/.test(state(forecast, k))), ["role", "profile", "schedule"].map((k) => state(forecast, k)));
  const dropped = await preview({ purpose: "conversation", simulation: { harness: "opencode" } });
  const UNSENT = ["workspaceGuide", "purposeGuides", "role", "workingStyle"], unsent = (p, re) => UNSENT.every((k) => state(p, k)?.startsWith("absent|") && re.test(state(p, k))) && state(p, "lifecycle")?.startsWith("enforced");
  chk("★ S15 훅의 글을 버리는 하네스의 표에는 안내문과 역할이 적용으로 나오지 않고 까닭이 있다", unsent(dropped, /읽지 못합니다/), UNSENT.map((k) => state(dropped, k)));
  chk("★ S9 훅의 글을 버리는 하네스의 미리보기에는 가지 않는 글을 싣지 않는다", dropped.decision?.ok === true && dropped.text === "" && dropped.parts.length === 0 && dropped.decision.limitations.some((s) => s.includes("읽지 못합니다")), [dropped.text?.slice(0, 80), dropped.decision?.limitations]);
  {
    const session_settings = { notes: "작업 메모 원문", response: "짧게 답한다" }, ask = (more = {}) => preview({ purpose: "conversation", simulation: { harness: "opencode", session_settings, ...more } });
    const kept = await ask(), once = await ask({ prompt: "질문이다", request_settings: { response: "이번에는 길게 답한다" } }), read = await ask({ harness: "claude" });
    chk("★ S15 대화에 저장한 작업 메모와 답변 방식도 가지 않으면 적용으로 적지 않는다. 이번 요청에 정한 답변 방식은 요청문에 실리므로 적용이다",
      ["notes", "response"].every((k) => /^absent\|.*읽지 못합니다/.test(state(kept, k)) && state(read, k)?.startsWith("resolved|")) && kept.text === "" && read.text.includes("작업 메모 원문")
      && once.text.includes("이번에는 길게 답한다") && !once.text.includes("짧게 답한다") && state(once, "response")?.startsWith("resolved|") && state(once, "notes")?.startsWith("absent|"),
      [kept, once, read].map((p) => [p.decision?.message, state(p, "notes"), state(p, "response")]));
  }
  await sql(W1, `UPDATE org_hook SET enabled = false WHERE id = 'project-agents-inject'`);
  const none = await preview({ purpose: "conversation", simulation: { session_id: a } });
  chk("S9 전달하는 훅이 없으면 가지 않는다고 적는다", none.decision?.limitations?.some((s) => s.includes("전달되지 않습니다")), none.decision?.limitations);
  chk("★ S15 그때는 표에도 안내문과 역할이 적용으로 나오지 않고 까닭이 있다", unsent(none, /훅이 이 대화에 없/), UNSENT.map((k) => state(none, k)));
});
