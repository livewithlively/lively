// 에이전트의 실행 계정 — 고르기 · 할당 · 막힘의 저장 PG 통합 시험(#6667 · #6745) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/account.pg-test.mjs
// 왜 이 계층인가: 차례 · 할당 · 승격 · 예전 지정 · 막힘 · «감사는 같은 트랜잭션» 이 전부 SQL 이다. 고르는 규칙 자체는 ai-accounts/choose.test 가 본다.
// 진짜인 것: 저장소(ai-accounts/store) · 예전 지정 읽기 · 고르개 · 할당과 해제. 가짜인 것: 누가 로그인해 있나 · 누가 활동 중인가 · 에이전트의 책임자.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { createAccounts } = await import(`${DIST}/agent-runtime/account.js`);
const { createPicker } = await import(`${DIST}/ai-accounts/pick.js`);
const store = await import(`${DIST}/ai-accounts/store.js`);
const { oldChoice } = await import(`${DIST}/ai-accounts/live.js`);
const { U1, U2, U1_MATCHED, U4_EXTERNAL } = await import(`${DIST}/agent-runtime/examples.js`);
const J = JSON.stringify;
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const rows = async (sql, p = []) => (await itemsPool.query(sql, p)).rows;
const AG = "__acct_pg__", OTHER = "__acct_pg__2", KEY = { kind: "key", provider: "anthropic", id: "workspace" };
const login = (id, provider = "anthropic") => ({ kind: "login", provider, id });
const LIMIT = "You've hit your limit · resets 11pm (Asia/Seoul)";
const clean = async () => { for (const t of ["org_agent_account", "org_ai_account_agent", "org_ai_agent_setting"]) await itemsPool.query(`DELETE FROM ${t} WHERE agent_key LIKE '__acct_pg__%'`); await itemsPool.query(`DELETE FROM org_ai_account`); await itemsPool.query(`DELETE FROM org_model_account_state`); };
const said = (actor = U1, o = {}) => ({ actor, trigger: "message", createdBy: null, appId: null, ...o }), daily = (o = {}) => said(U1, { trigger: "schedule", ...o });

/** 책임자는 boss, 관리자는 boss 와 admin. 로그인하지 않은 사람은 out 에 넣는다. */
const make = (o = {}) => {
  const w = { audits: [], rechecks: 0, now: Date.now(), key: { has: true, since: null }, active: new Set(["u1", "u2", "u3", "boss", "admin"]), seats: new Set(), out: new Set(), refs: {}, daily: null, on: { provider: "anthropic", place: null }, surface: async () => true, failAudit: false, ...o };
  const loggedIn = async (a) => !w.out.has(`${a.provider}:${a.id}`), refOf = async (a) => w.refs[a.id] ?? null, activeHuman = async (m) => w.active.has(m);
  const picker = createPicker({
    workspaceRows: () => store.workspaceRows(), ownedRows: (m) => store.ownedRows(m), assignedRows: (agentKey) => store.assignedRows({ agentKey }), oldChoice, keysSetting: (k) => store.keysSetting(k),
    activeHuman, seatOn: async (m) => w.seats.has(m), workspaceKey: async () => w.key, dailyLimitUntil: async () => w.daily, loggedIn, refOf, block: (a) => store.blockOf(a), now: () => w.now,
  });
  w.a = createAccounts({
    picker, surface: () => w.surface(), runsOn: async () => w.on, activeHuman, ownerOf: async (a) => (a.kind === "login" && w.active.has(a.id) ? a.id : w.owned?.[a.id] ?? null), loggedIn, refOf,
    manages: async (m, k) => (k.startsWith(AG) ? m === "boss" : null), isAdmin: async (m) => m === "boss" || m === "admin", defaultAgent: async () => AG,
    audit: async (c, k, op, before, after, actor) => { if (w.failAudit) throw new Error("감사 실패"); w.audits.push({ k, op, before, after, actor }); }, recheck: () => { w.rechecks++; }, now: () => w.now,
  });
  w.port = w.a.port;
  w.judge = (requester = said(), o2 = {}) => w.a.judge({ agentKey: AG, requester, ...o2 });
  /** 고른 계정을 «까닭:id» 로. 없으면 까닭의 이름. */
  w.pick = async (requester, o2) => { const j = await w.judge(requester, o2); return j.note ? `${j.note.why}:${j.note.account.kind === "key" ? "key" : j.note.account.id}` : j.availability.code; };
  return w;
};
const share = async (id, sort, o = {}) => store.putAccount(itemsPool, login(id, o.provider), { owner: id, workspaceSort: sort, sharedRef: o.ref ?? null });
const old = (account, uses = []) => itemsPool.query(`INSERT INTO org_agent_account(agent_key, account, chosen_by, consent_uses) VALUES ($1, $2::jsonb, 'boss', $3)`, [AG, J(account), uses]);
const oldRows = async () => (await rows(`SELECT 1 FROM org_agent_account WHERE agent_key=$1`, [AG])).length;
const given = async (k = AG) => (await store.assignedRows({ agentKey: k })).map((r) => r.id);

const T = {
  async "개인용 슬랙 질문과 선제 알림은 본인이 고른 AI만 쓰고 로그인 만료 때 다른 사람이나 공용 계정을 쓰지 않는다"() {
    const w = make();
    await w.port.assign(AG, login("u2"), "u2");
    await share("u3",0);
    const tested=[];
    for (const provider of ["anthropic","openai"]) {
      const owner="u1", personalLiv={member:owner,channel:"CQA",provider};
      for (const scan of [false,true]) {
        const request=scan
          ? {actor:{system:"lively",kind:"automation",standing:"unknown",assurance:"none",memberId:null,externalId:"agent:"+AG},
              trigger:"event",createdBy:owner,appId:null,personalLiv}
          : {...said(U1_MATCHED),trigger:"manual",personalLiv};
        const pick=async()=> (await w.judge(request,{builtin:false})).use;
        const chosen=await pick();
        w.out.add(provider+":"+owner);
        const expired=await pick();
        w.out.delete(provider+":"+owner);
        tested.push({chosen,expired,provider});
      }
    }
    return [tested.every(({chosen,expired,provider})=>chosen?.kind==="member" && chosen.provider===provider && chosen.memberId==="u1" && expired===null),tested];
  },
  // ── 차례 ──
  async "A1 요청한 사람의 계정 → 할당된 계정 → 워크스페이스 계정 → API 키. 넘긴 까닭이 기록에 남는다"() {
    const w = make(); await w.port.assign(AG, login("u2"), "u2"); await share("u3", 0); const got = [];
    for (const off of [null, "u1", "u2", "u3"]) { if (off) w.out.add(`anthropic:${off}`); got.push(await w.pick()); }
    const j = await w.judge();
    return [J(got) === J(["requester:u1", "assigned:u2", "workspace:u3", "workspace:key"]) && J(j.note.passed.map((x) => [x.account.id, x.why, x.code])) === J([["u1", "requester", "none"], ["u2", "assigned", "none"], ["u3", "workspace", "none"]]) && J(j.account) === J({ kind: "auto", provider: "anthropic" }) && j.use.kind === "workspace_key", { got, j }];
  },
  async "A2 정기 업무 — 할당된 계정부터 쓴다. 부탁한 사람이 적힌 예약은 그 사람의 계정부터다. 만든 사람의 계정을 요청자의 것으로 쓰지 않는다"() {
    const w = make(); const none = await w.pick(daily({ createdBy: "u1" })); await w.port.assign(AG, login("u2"), "u2");
    return [none === "workspace:key" && (await w.pick(daily({ createdBy: "u1" }))) === "assigned:u2" && (await w.pick(daily({ asker: "u3" }))) === "requester:u3", { none }];
  },
  async "A3 구성원이 아닌 사람 · 확인되지 않은 구성원 — 외부인은 API 키만, 확인되지 않은 사람의 계정은 쓰지 않는다"() {
    const w = make(); await share("u3", 0); const outside = await w.pick(said(U4_EXTERNAL)), matched = await w.pick(said(U1_MATCHED)); await w.port.setKeys(AG, false, "boss"); const no = await w.judge(said(U4_EXTERNAL));
    return [outside === "workspace:key" && matched === "workspace:u3" && no.use === null && no.availability.code === "use_not_allowed", { outside, matched, no }];
  },
  async "A4 띄울 자리가 없거나 확인하지 못했으면 계정을 고르지 않는다"() {
    const off = await make({ surface: async () => false }).judge(), boom = await make({ surface: async () => { throw new Error("막힘"); } }).judge();
    return [off.use === null && off.availability.code === "executor_off" && boom.use === null && boom.availability.code === "unknown", { off, boom }];
  },
  async "A6 할당은 그 에이전트의 모델에 맞는 계정만 — 맞지 않으면 어느 계정이 필요한지 말하고 아무것도 적지 않는다"() {
    const w = make({ on: { provider: "openai", place: null } }), e = await errOf(w.port.assign(AG, login("u2"), "u2")), none = await given(); await w.port.assign(AG, login("u2", "openai"), "u2");
    return [e?.status === 400 && e.body?.code === "other_model" && /ChatGPT 계정을 할당/.test(e.message) && none.length === 0 && J(await given()) === J(["u2"]), { e: e?.message, none }];
  },
  async "A5 이 실행에서 막힌 계정은 다시 고르지 않는다 — 부르는 쪽이 준 이름은 실행기의 계정에서 온 것과 같다"() {
    const { seatKey } = await import(`${DIST}/agent-runtime/account-plan.js`); const w = make(); await share("u3", 0); const first = await w.judge();
    return [(await w.pick(said(), { not: [seatKey(first.use)] })) === "workspace:u3" && (await w.pick(said(), { not: [seatKey(first.use), "login:anthropic:u3", "key:anthropic:workspace"] })) === "unknown", first];
  },
  async "A6 모델이 ChatGPT 면 ChatGPT 계정만 — Claude 계정과 API 키로 넘어가지 않는다"() {
    const w = make({ on: { provider: "openai", place: null } }); await share("u3", 0); const mine = await w.judge(); w.out.add("openai:u1"); const no = await w.judge();
    return [J(mine.use) === J({ kind: "member", provider: "openai", memberId: "u1" }) && no.use === null, { mine, no }];
  },
  async "A7 사람의 컴퓨터에서 도는 에이전트 — 주인이 있는 로그인은 그 사람의 컴퓨터에서만. 셸을 쓰지 않는 실행은 가리지 않는다"() {
    const w = make({ on: { provider: "anthropic", place: { owner: "u2", ownerIsAdmin: false } } }); const on = await w.pick(), plain = await w.pick(said(), { builtin: false }), own = await w.pick(said(U2));
    return [on === "workspace:key" && plain === "requester:u1" && own === "requester:u2", { on, plain, own }];
  },
  async "A8 승격한 계정의 차례 — 정한 순서대로, 빼면 빠진다. 다른 에이전트도 똑같이 쓴다"() {
    const w = make({ out: new Set(["anthropic:u1"]) }); await share("u3", 1); await share("u2", 0); const a = await w.pick(), b = await w.pick(said(), { agentKey: OTHER }); await store.orderWorkspace(itemsPool, [login("u3"), login("u2")]); const c = await w.pick(); await share("u3", null);
    return [a === "workspace:u2" && b === "workspace:u2" && c === "workspace:u3" && (await w.pick()) === "workspace:u2", { a, b, c }];
  },

  // ── 예전에 지정해 둔 것 ──
  async "L1 ★ 예전에 지정한 개인 계정 — 주인이 만든 정기 업무에만 쓴다. 막혀도 API 키로 넘어가지 않는다"() {
    const w = make(); await old({ kind: "member", provider: "anthropic", memberId: "u2" }, ["own_requests", "own_schedules"]); const mine = await w.pick(daily({ createdBy: "u2" })), theirs = await w.judge(daily({ createdBy: "u1" })), said1 = await w.pick(said(U1)), said2 = await w.pick(said(U2));
    return [mine === "assigned:u2" && theirs.use === null && said1 === "requester:u1" && said2 === "requester:u2", { mine, theirs, said1, said2 }];
  },
  async "L2 예전 공용 시트는 할당처럼 쓴다 — 두 동의가 갖춰진 동안만 · 정기 업무를 허락하지 않은 개인 계정은 정기 업무에 쓰지 않는다"() {
    const w = make({ seats: new Set(["u3"]) }); await old({ kind: "service_seat", provider: "anthropic", memberId: "u3" }); const on = await w.judge(daily()); w.seats.clear(); const off = await w.judge(daily()); await itemsPool.query(`DELETE FROM org_agent_account`); await old({ kind: "member", provider: "anthropic", memberId: "u2" }, ["own_requests"]);
    return [on.use?.kind === "service_seat" && on.use.memberId === "u3" && off.use === null && (await w.judge(daily({ createdBy: "u2" }))).use === null, { on, off }];
  },
  async "L3 ★ 새로 할당하면 예전 지정이 사라지고, API 키는 여전히 꺼져 있다 — 지정이 지워졌다고 비용이 나가기 시작하지 않는다"() {
    const w = make(); await old({ kind: "member", provider: "anthropic", memberId: "u2" }, ["own_schedules"]); await w.port.assign(AG, login("u2"), "u2"); const v = await w.port.view(AG), a = await w.pick(daily()); await w.port.unassign(AG, login("u2"), "u2"); const after = await w.judge(daily());
    return [(await oldRows()) === 0 && v.assigned.length === 1 && !v.assigned[0].schedulesOnly && !v.keys && a === "assigned:u2" && after.use === null && (await w.port.view(AG)).keys === false, { v, a, after }];
  },
  async "L4 남이 할당해도 예전 지정은 그대로 · 해제는 예전 지정에도 먹는다 · 관리자가 이미 켠 API 키는 그대로"() {
    const w = make(); await old({ kind: "member", provider: "anthropic", memberId: "u2" }, ["own_schedules"]); await w.port.assign(AG, login("u3"), "u3"); const kept = await oldRows(), v = await w.port.view(AG); await w.port.setKeys(AG, true, "boss"); const r0 = w.rechecks; await w.port.unassign(AG, login("u2"), "u2");
    return [kept === 1 && J(v.assigned.map((x) => [x.owner, x.schedulesOnly])) === J([["u3", false], ["u2", true]]) && (await oldRows()) === 0 && w.rechecks === r0 + 1 && (await w.port.view(AG)).keys === true, { kept, v }];
  },

  // ── 할당 · 해제 ──
  async "B1 할당 — 그 에이전트에만 걸린다 · 두 번 해도 한 줄이고 표지는 새것이다 · 감사가 남는다"() {
    const w = make({ refs: { u2: "r1" } }); const v = await w.port.assign(AG, login("u2"), "u2"); w.refs.u2 = "r2"; const changed = (await w.port.view(AG)).assigned[0].state.code; await w.port.assign(AG, login("u2"), "u2"); const r = await store.assignedRows({ agentKey: AG });
    return [v.assigned[0].owner === "u2" && v.assigned[0].state.code === "ready" && changed === "changed" && r.length === 1 && r[0].ref === "r2" && (await given(OTHER)).length === 0 && (await w.pick(daily())) === "assigned:u2" && w.audits.length === 2 && w.audits.every((x) => x.op === "assign" && x.actor === "u2" && x.after.account === "login:anthropic:u2"), { v, r, audits: w.audits }];
  },
  async "B2 ★ 남의 계정 · 워크스페이스 API 키는 할당하지 못한다 — 관리자도"() {
    const w = make(); const e = [await errOf(w.port.assign(AG, login("u2"), "boss")), await errOf(w.port.assign(AG, KEY, "boss")), await errOf(w.port.assign(AG, login("own-claude-0000000000000001"), "u1"))];
    return [e.every((x) => x?.status === 403) && (await given()).length === 0 && w.audits.length === 0, e.map((x) => x?.message)];
  },
  async "B3 로그인하지 않은 계정 400 · 활동하지 않는 사람 403 · 없는 에이전트 404"() {
    const w = make({ out: new Set(["anthropic:u2"]) }); w.owned = { gone: "gone" }; const e = [await errOf(w.port.assign(AG, login("u2"), "u2")), await errOf(w.port.assign(AG, login("gone"), "gone")), await errOf(w.port.assign("없는것", login("u1"), "u1"))];
    return [J(e.map((x) => x?.status)) === J([400, 403, 404]) && (await given()).length === 0, e.map((x) => [x?.status, x?.message])];
  },
  async "B4 감사를 적지 못하면 할당도 해제도 없던 일이다"() {
    const w = make(); await w.port.assign(AG, login("u1"), "u1"); w.failAudit = true; const a = await errOf(w.port.assign(AG, login("u2"), "u2")), b = await errOf(w.port.unassign(AG, login("u1"), "u1"));
    return [/감사 실패/.test(a?.message) && /감사 실패/.test(b?.message) && J(await given()) === J(["u1"]) && w.rechecks === 0, { a: a?.message, b: b?.message }];
  },
  async "B5 같은 할당이 한꺼번에 와도 한 줄이고 모두 성공한다"() {
    const w = make(); const e = await Promise.all([1, 2, 3, 4].map(() => errOf(w.port.assign(AG, login("u2"), "u2")))); return [e.every((x) => x === null) && J(await given()) === J(["u2"]), e.map((x) => x?.message)];
  },
  async "B6 해제 — 주인과 책임자만. 도는 일을 곧바로 다시 본다. 없는 것을 해제하면 아무 일도 없다"() {
    const w = make(); await w.port.assign(AG, login("u1"), "u1"); await w.port.assign(AG, login("u2"), "u2"); const no = await errOf(w.port.unassign(AG, login("u1"), "u3")); await w.port.unassign(AG, login("u1"), "u1"); const one = w.rechecks; await w.port.unassign(AG, login("u2"), "boss"); const two = w.rechecks, n = w.audits.length; await w.port.unassign(AG, login("u2"), "boss");
    return [no?.status === 403 && one === 1 && two === 2 && (await given()).length === 0 && w.rechecks === 2 && w.audits.length === n, { no: no?.message, one, two }];
  },
  async "B7 API 키 사용 — 관리자만 정한다. 끄면 멈추고 알리며 도는 일을 다시 본다. 같은 값이면 감사하지 않는다"() {
    const w = make({ out: new Set(["anthropic:u1"]) }); const no = await errOf(w.port.setKeys(AG, false, "u1")), before = (await w.port.view(AG)).keys; await w.port.setKeys(AG, false, "admin"); const off = await w.judge(), n = w.audits.length, r = w.rechecks; await w.port.setKeys(AG, false, "admin"); const same = w.audits.length === n; await w.port.setKeys(AG, true, "admin");
    return [no?.status === 403 && before === true && off.use === null && r === 1 && same && (await w.pick()) === "workspace:key" && (await w.port.view(OTHER)).keys === true, { no: no?.message, before, off }];
  },

  // ── 도는 동안 ──
  async "S1 할당 · 승격이 풀리거나 주인이 나가면 멈출 까닭이 있다. 본인의 일을 본인 계정으로 도는 것 · 예전 이름표로 뜬 실행은 멈추지 않는다"() {
    const w = make(); await w.port.assign(AG, login("u2"), "u2"); await share("u3", 0); const seat = (memberId) => ({ kind: "service_seat", provider: "anthropic", memberId }), why = (account, requester = daily()) => w.a.stopReason({ agentKey: AG, account, requester });
    const on = [await why(seat("u2")), await why(seat("u3")), await why({ kind: "member", provider: "anthropic", memberId: "u1" }, said()), await why({ kind: "workspace_key", provider: "anthropic" }), await why(seat("linked-claude-1234567812345678"))];
    await w.port.unassign(AG, login("u2"), "u2"); await share("u3", null); await w.port.setKeys(AG, false, "boss"); w.active.delete("u1");
    const off = [await why(seat("u2")), await why(seat("u3")), await why({ kind: "member", provider: "anthropic", memberId: "u1" }, said()), await why({ kind: "workspace_key", provider: "anthropic" })];
    return [on.every((x) => x === null) && off.every((x) => /멈췄어요/.test(x ?? "")) && /API 키/.test(off[3]) && !/API 키/.test(off[0]), { on, off }];
  },
  async "S1b ★ 도는 사이 주인이 다른 계정으로 바꿔 로그인했으면 새 계정의 토큰을 주지 않는다 — 이미 받은 토큰으로 도는 일은 둔다. 본인의 일이면 준다"() {
    const w = make({ refs: { u2: "r1", u1: "a" } }); await w.port.assign(AG, login("u2"), "u2"); const seat = { kind: "service_seat", provider: "anthropic", memberId: "u2" }, why = (o = {}) => w.a.stopReason({ agentKey: AG, account: seat, requester: daily(), ...o });
    const same = await why({ lending: true }); w.refs.u2 = "r2"; const run = await why(), next = await why({ lending: true }); w.refs.u1 = "b"; const own = await why({ lending: true, account: { kind: "member", provider: "anthropic", memberId: "u1" }, requester: said() });
    return [same === null && run === null && /다른 계정으로 바뀌어/.test(next ?? "") && own === null, { same, run, next, own }];
  },
  async "S2 한도 · 로그인 끊김은 그 계정에 적히고 다음 계정으로 간다 — 때가 지나거나 잘 돌면 다시 쓴다"() {
    const w = make(); await share("u3", 0); const u1 = (await w.judge()).use; await w.a.note(u1, { ok: false, text: LIMIT }); const limited = await w.judge(); await w.a.note(u1, { ok: true, text: null }); const back = await w.pick(); await w.a.note(u1, { ok: false, text: "Not logged in · Please run /login" }); const out = await w.judge(); w.now += 11 * 60_000;
    return [limited.use.memberId === "u3" && limited.note.passed[0].code === "limit" && limited.note.passed[0].until > w.now - 11 * 60_000 && back === "requester:u1" && out.note.passed[0].code === "login" && (await w.pick()) === "requester:u1", { limited, back, out }];
  },
  async "S3 계정 탓이 아닌 실패는 계정을 막지 않는다 · 한 계정의 한도가 같은 사람의 다른 AI 를 막지 않는다"() {
    const w = make(); const u1 = (await w.judge()).use; await w.a.note(u1, { ok: false, text: "실행 시간 상한을 넘겨 멈췄습니다" }); const fine = await w.pick(); await w.a.note(u1, { ok: false, text: LIMIT }); w.on = { provider: "openai", place: null };
    return [fine === "requester:u1" && (await w.pick()) === "requester:u1" && (await rows(`SELECT account_key FROM org_model_account_state`)).map((x) => x.account_key).join() === "login:anthropic:u1", fine];
  },
  async "S4 API 키가 막히면 적고, 하루 한도는 그날 끝까지 멈춘다 — 쓸 계정이 없으면 풀리는 때를 말한다"() {
    const w = make({ out: new Set(["anthropic:u1"]) }); const k = (await w.judge()).use; await w.a.note(k, { ok: false, text: "Credit balance is too low" }); const low = await w.judge(); await w.a.note(k, { ok: true, text: null }); w.daily = w.now + 7200_000; const day = await w.judge();
    return [low.use === null && low.availability.code === "limit_reached" && day.use === null && day.availability.until === new Date(w.now + 7200_000).toISOString(), { low, day }];
  },

  // ── 주인이 나갔다 ──
  async "D1 ★ 구성원이 비활성이 되면 그 사람의 할당 · 승격 · 예전 지정이 모두 지워진다 — 다시 활성이 돼도 되살아나지 않는다. 남의 것은 그대로"() {
    const w = make(); await old({ kind: "member", provider: "anthropic", memberId: "u2" }, ["own_schedules"]); await w.port.assign(OTHER, login("u2"), "u2"); await w.port.assign(AG, login("u3"), "u3"); await share("u2", 0, { ref: "r" }); await share("u3", 1); const n0 = w.audits.length; const n = await w.a.dropOwner("u2", "boss"), team = (await store.workspaceRows()).map((r) => r.id), again = await w.a.dropOwner("u2", "boss");
    return [n === 3 && again === 0 && w.rechecks === 1 && (await oldRows()) === 0 && J(await given(OTHER)) === "[]" && J(await given()) === J(["u3"]) && J(team) === J(["u3"]) && w.audits.slice(n0).every((x) => x.op === "owner_inactive" && x.before.owner === "u2") && J(w.audits.slice(n0).map((x) => x.k).sort()) === J(["*", AG, OTHER].sort()), { n, team, audits: w.audits.slice(n0) }];
  },
};
await clean();
for (const [name, fn] of Object.entries(T)) { try { const [c, why] = await fn(); chk(name, c, why); } catch (e) { chk(name, false, `던졌다: ${e?.stack?.split("\n").slice(0, 3).join(" ") ?? e}`); } await clean(); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
await itemsPool.end();
process.exit(fail ? 1 : 0);
