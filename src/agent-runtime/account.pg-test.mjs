// 에이전트의 실행 계정 — 지정 · 허락 · 막힘의 저장 PG 통합 시험(#6667) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/account.pg-test.mjs
// 왜 이 계층인가: «읽은 판과 다르면 거절» · «계정을 바꾸면 허락이 사라진다» · «감사는 같은 트랜잭션» 이 전부 SQL 이다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { createAccounts } = await import(`${DIST}/agent-runtime/account.js`);
const { U1, U2, U4_EXTERNAL } = await import(`${DIST}/agent-runtime/examples.js`);
const J = JSON.stringify;
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const AG = "__acct_pg__", KEY = { kind: "workspace_key", provider: "anthropic" }, me = (m) => ({ kind: "member", provider: "anthropic", memberId: m });
const clean = async () => { await itemsPool.query(`DELETE FROM org_agent_account WHERE agent_key LIKE '__acct_pg__%'`); await itemsPool.query(`DELETE FROM org_model_account_state WHERE account_key LIKE '%__acct_%' OR account_key LIKE '%linked-codex-1234567812345678%'`); };
const sameAcc = (a, b) => a.kind === b.kind && a.provider === b.provider && a.memberId === b.memberId;   // JSONB 는 칸 차례를 지키지 않는다
const said = (actor) => ({ actor, trigger: "message", createdBy: null, appId: null });

const make = (o = {}) => {
  const w = { audits: [], rechecks: 0, now: Date.now(), key: true, active: new Set(["u1", "u2", "__acct_a"]), seats: new Set(["__acct_seat"]), login: new Set(["u1", "u2", "__acct_a", "__acct_seat"]), failAudit: false, ...o };
  w.a = createAccounts({
    surface: async () => true, dailyLimitUntil: async () => w.daily ?? null, workspaceKey: async () => ({ has: w.key, since: w.keySince ?? null }), activeHuman: async (m) => w.active.has(m), seatOn: async (m) => w.seats.has(m), seats: async () => [...w.seats], shared: async () => w.shared ?? [], loggedIn: async (m) => w.login.has(m),
    manages: async (m, k) => (k.startsWith(AG) ? m === "boss" || m === "u1" : null), defaultAgent: async () => AG, nameOf: async (m) => `이름-${m}`,
    audit: async (c, k, op, before, after, actor) => { if (w.slowAudit) await new Promise((r) => setTimeout(r, w.slowAudit)); if (w.failAudit) throw new Error("감사 실패"); w.audits.push({ k, op, before, after, actor }); }, recheck: () => { w.rechecks++; }, now: () => w.now,
  });
  return w;
};
const SHARED = { kind: "shared", provider: "anthropic" }, seat = (m) => ({ kind: "service_seat", provider: "anthropic", memberId: m }), LIMIT = "You've hit your limit · resets 11pm (Asia/Seoul)";
/** 공용 구독으로 도는 에이전트. */
const sharedWorld = async (ids) => {
  const w = make({ shared: ids }); for (const id of ids) { w.seats.add(id); w.login.add(id); } await w.a.port.choose(AG, SHARED, "boss", { expectedVersion: (await w.a.port.view(AG)).version });
  w.judge = (o = {}) => w.a.judge({ agentKey: AG, requester: said(U2), ...o }); w.pick = async (o) => (await w.judge(o)).use?.memberId ?? null; return w;
};
const chat = "linked-codex-1234567812345678", claude = "linked-claude-1234567812345678";
const T = {
  async "T1 팀원 요청과 정기 업무는 승격한 구독을 우선순위대로 사용하고, 외부 요청은 거부"() {
    const w = await sharedWorld([chat, claude]);
    const team = await w.judge(), other = await w.judge({requester:said(U4_EXTERNAL)});
    const daily = await w.judge({requester:{ trigger:"schedule", createdBy:"u2", actor:U2 }});
    return [team.use?.kind==="service_seat" && team.use.memberId===chat && team.use.provider==="openai" && !other.use && daily.use?.memberId===chat, {team,other,daily}];
  },
  async "T2 순서 변경과 한도, 사용 철회, 개인 키로 돌아가지 않음"() {
    const w = await sharedWorld([chat,claude]), c = (await w.judge()).use;
    const skip = await w.pick({not:[chat]});
    const before = await w.a.stopReason(AG,c);
    await w.a.note(c,{ok:false,text:"ChatGPT 사용 한도 초과"});
    const after = await w.pick();
    w.shared = [];
    return [!before && skip === claude && after === claude && !!await w.a.stopReason(AG,c) && !(await w.judge()).use, {skip,before,after}];
  },
  async "C1 지정하지 않은 에이전트는 공용 키 · 판 0"() { const w = make(); const v = await w.a.port.view(AG); const j = await w.a.judge({ agentKey: AG, requester: said(U2) }); return [!v.chosen && v.version === 0 && sameAcc(v.account, KEY) && !v.consent.required && j.availability.code === "ready", { v, j }]; },
  async "C2 책임자가 남의 개인 계정을 지정하면 허락이 없어 아직 돌지 않는다"() { const w = make(); const v = await w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 }); const j = await w.a.judge({ agentKey: AG, requester: said(U2) }); return [v.chosen && v.version === 1 && v.consent.required && !v.consent.granted && j.availability.code === "consent_required" && w.audits.length === 1 && w.audits[0].actor === "boss", { v, j, a: w.audits }]; },
  async "C3 주인이 자기 계정을 지정하며 허락도 함께 한다"() { const w = make(); const v = await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 0, uses: ["own_requests"] }); const j = await w.a.judge({ agentKey: AG, requester: said(U1) }); return [v.consent.granted && J(v.consent.uses) === J(["own_requests"]) && v.consent.at && j.availability.code === "ready", { v, j }]; },
  async "C4 남의 계정을 지정하며 허락까지 하지는 못한다 — 아무것도 안 바뀐다"() { const w = make(); const e = await errOf(w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0, uses: ["own_requests"] })); return [e?.status === 403 && !(await w.a.port.view(AG)).chosen, e?.message]; },
  async "C5 책임자 · 관리자가 아니면 지정하지 못한다 · 없는 에이전트는 404"() { const w = make(); const a = await errOf(w.a.port.choose(AG, me("u2"), "u2", { expectedVersion: 0 })); const b = await errOf(w.a.port.choose("없는것", KEY, "boss", { expectedVersion: 0 })); return [a?.status === 403 && b?.status === 404, [a?.status, b?.status]]; },
  async "C6 읽은 판과 다르면 거절 — 처음 지정이 겹쳐도 하나만"() {
    //  감사가 느려 첫 지정이 커밋하기 전에 나머지가 넣기까지 온다 — 그 넣기는 0행이고, 성공으로 답하면 안 된다.
    const w = make({ slowAudit: 150 }); const rs = await Promise.all([1, 2, 3].map(() => errOf(w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 })))); const old = await errOf(w.a.port.choose(AG, KEY, "boss", { expectedVersion: 0 }));
    return [rs.filter((e) => e === null).length === 1 && rs.filter((e) => e?.status === 409).length === 2 && old?.status === 409 && (await w.a.port.view(AG)).version === 1, rs.map((e) => e?.status ?? "ok")];
  },
  async "C7 계정을 바꾸면 앞의 허락은 사라지고, 되돌려도 다시 허락해야 한다"() {
    const w = make(); await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 0, uses: ["own_requests"] }); const b = await w.a.port.choose(AG, KEY, "boss", { expectedVersion: 1 }); const c = await w.a.port.choose(AG, me("u1"), "boss", { expectedVersion: 2 });
    return [b.version === 2 && !b.consent.granted && c.version === 3 && !c.consent.granted && (await w.a.judge({ agentKey: AG, requester: said(U1) })).availability.code === "consent_required", { b, c }];
  },
  async "C8 같은 계정을 다시 지정해도 허락은 그대로"() { const w = make(); await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 0, uses: ["own_requests"] }); const v = await w.a.port.choose(AG, me("u1"), "boss", { expectedVersion: 1 }); return [v.version === 1 && v.consent.granted && w.audits.length === 1, v]; },
  async "C9 허락 · 거두기는 주인만"() { const w = make(); await w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 }); const a = await errOf(w.a.port.consent(AG, "boss", ["own_requests"])); const v = await w.a.port.consent(AG, "u2", ["own_requests", "own_schedules"]); const b = await errOf(w.a.port.revoke(AG, "boss")); return [a?.status === 403 && b?.status === 403 && v.consent.uses.length === 2, { a: a?.status, b: b?.status, v }]; },
  async "C10 거두면 곧바로 못 쓰고, 도는 실행을 다시 본다"() {
    const w = make(); await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 0, uses: ["own_requests"] }); const before = await w.a.stopReason(AG, me("u1")); const v = await w.a.port.revoke(AG, "u1"); const after = await w.a.stopReason(AG, me("u1"));
    return [before === null && !v.consent.granted && v.consent.at === null && w.rechecks === 2 && !!after && (await w.a.judge({ agentKey: AG, requester: said(U1) })).availability.code === "consent_required", { v, before, after }];
  },
  async "C11 활동하지 않는 사람 · 공용으로 켜지지 않은 구독 · 틀린 꼴은 지정하지 못한다"() { const w = make(); const rs = []; for (const a of [me("gone"), { kind: "service_seat", provider: "anthropic", memberId: "u1" }, { kind: "member", provider: "anthropic" }, { kind: "member", provider: "x", memberId: "u1" }]) rs.push((await errOf(w.a.port.choose(AG, a, "boss", { expectedVersion: 0 })))?.status); return [rs.every((s) => s === 400) && !(await w.a.port.view(AG)).chosen, rs]; },
  async "C12 허락할 쓰임이 비었거나 모르는 값이면 받지 않는다"() { const w = make(); await w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 }); const rs = []; for (const u of [[], ["others"], "own_requests", null]) rs.push((await errOf(w.a.port.consent(AG, "u2", u)))?.status); return [rs.every((s) => s === 400), rs]; },
  async "C13 감사를 못 남기면 지정도 되돌린다"() { const w = make({ failAudit: true }); const e = await errOf(w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 })); return [!!e && !(await w.a.port.view(AG)).chosen, e?.message]; },
  async "C14 주인이 나가면 허락이 지워지고, 돌아와도 되살아나지 않는다"() {
    const w = make(); await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 0, uses: ["own_requests"] }); await w.a.port.choose(`${AG}2`, me("u2"), "boss", { expectedVersion: 0 }); w.active.delete("u1"); const n = await w.a.dropOwner("u1", "boss"); w.active.add("u1"); const v = await w.a.port.view(AG);
    return [n === 1 && !v.consent.granted && sameAcc(v.account, me("u1")) && (await w.a.dropOwner("u1", "boss")) === 0, { n, v }];
  },
  async "C15 고를 것 — 공용 키 · 켜진 공용 구독 · 내 계정, 지금 지정이 그 밖이면 그것도"() {
    const w = make({ shared: ["__acct_seat"] }); await w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 }); const c = await w.a.port.choices(AG, "u1"); const kinds = c.map((x) => `${x.account.kind}:${x.account.memberId ?? ""}:${x.needsConsent}:${x.availability.code}`);
    return [J(kinds) === J(["workspace_key::false:ready", "shared::false:ready", "service_seat:__acct_seat:false:ready", "member:u1:true:consent_required", "member:u1:true:consent_required", "member:u2:true:consent_required"]), kinds];
  },
  async "C16 다른 계정으로 바꾸면 도는 실행을 곧바로 다시 본다 — 같은 계정이면 그대로 둔다"() {
    const w = make(); await w.a.port.choose(AG, KEY, "boss", { expectedVersion: 0 }); const same = w.rechecks; await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 1, uses: ["own_requests"] }); const moved = w.rechecks; await w.a.port.choose(AG, me("u1"), "u1", { expectedVersion: 2, uses: ["own_requests", "own_schedules"] });
    return [same === 0 && moved === 1 && w.rechecks === 1, { same, moved, after: w.rechecks }];
  },
  // ── P 공용 구독 — 앞에서부터 ──
  async "P1 앞의 것을 쓰고, 막히면 다음 것 · 풀리면 다시 앞의 것 · 모두 막히면 가장 먼저 풀리는 때를 말한다"() {
    const w = await sharedWorld(["__acct_s1", "__acct_s2"]); const a = await w.pick();
    await w.a.note(seat("__acct_s1"), { ok: false, text: LIMIT }); const b = await w.pick(); await w.a.note(seat("__acct_s2"), { ok: false, text: LIMIT }); const none = await w.judge(); const until = Date.parse(none.availability.until);
    w.now = until + 1; const back = await w.pick(); await w.a.note(seat("__acct_s1"), { ok: true, text: null }); w.now = until - 1; const freed = await w.pick();
    return [a === "__acct_s1" && b === "__acct_s2" && none.use === null && none.availability.code === "limit_reached" && until > Date.now() && back === "__acct_s1" && freed === "__acct_s1", { a, b, none, back, freed }];
  },
  async "P2 로그인이 풀렸거나 확인하지 못한 것도 건너뛴다 · 하나도 없으면 연결하라고 한다"() {
    const w = await sharedWorld(["__acct_s1", "__acct_s2"]); w.login.delete("__acct_s1"); const a = await w.pick(); w.shared = []; const none = await w.judge(); const picks = await w.a.port.choices(AG, "u1");
    return [a === "__acct_s2" && none.use === null && none.availability.code === "no_account" && none.availability.fix.who === "admin" && picks.find((x) => x.account.kind === "shared").availability.code === "no_account", { a, none }];
  },
  async "P3 이 실행에서 이미 막힌 것은 쓸 수 있다고 나와도 고르지 않는다"() { const w = await sharedWorld(["__acct_s1", "__acct_s2"]); const a = await w.pick({ not: ["__acct_s1"] }), b = await w.judge({ not: ["__acct_s1", "__acct_s2"] }); return [a === "__acct_s2" && b.use === null && !b.availability.available, { a, b }]; },
  async "P4 구성원이 아닌 사람의 요청에는 쓰지 않는다 — 자동화는 된다"() {
    const w = await sharedWorld(["__acct_s1", "__acct_s2"]); const a = await w.judge({ requester: said(U4_EXTERNAL) }), b = await w.judge({ requester: { actor: { ...U1, kind: "automation", memberId: null, standing: "unknown" }, trigger: "schedule", createdBy: null, appId: null } });
    return [a.availability.code === "use_not_allowed" && b.use?.memberId === "__acct_s1", { a, b }];
  },
  async "P5 등록된 것이 없으면 지정하지 못하고, 지정하면 순서만 바꿔도 곧바로 따른다 · 빼면 도는 것을 멈춘다"() {
    const w = make({ shared: [] }); const e = await errOf(w.a.port.choose(AG, SHARED, "boss", { expectedVersion: 0 })); const s = await sharedWorld(["__acct_s1", "__acct_s2"]); s.shared = ["__acct_s2", "__acct_s1"]; const first = await s.pick();
    const on = await s.a.stopReason(AG, seat("__acct_s1")); s.shared = ["__acct_s2"]; const off = await s.a.stopReason(AG, seat("__acct_s1")), v = await s.a.port.view(AG);
    return [e?.status === 400 && first === "__acct_s2" && on === null && /빠져/.test(off) && sameAcc(v.account, SHARED) && !v.consent.required, { e: e?.message, first, on, off, v }];
  },
  async "P6 다시 로그인하면 막힘이 지워진다"() { const w = await sharedWorld(["__acct_s1"]); await w.a.note(seat("__acct_s1"), { ok: false, text: "OAuth token has expired" }); const bad = await w.judge(), st = await w.a.seatState("__acct_s1"); await w.a.forget(seat("__acct_s1")); return [bad.availability.code === "login_required" && st.loginFailedAt !== null && (await w.pick()) === "__acct_s1", { bad, st }]; },
  async "K1 공용 키가 틀려 실패하면 잠시 막고, 그 뒤에 키를 바꾸면 곧바로 풀린다 · 앞서 등록한 키는 그대로 막힌다"() {
    const w = make({ now: Date.UTC(2026, 11, 21, 9) }); const q = { agentKey: AG, requester: said(U2) }; const code = async () => (await w.a.judge(q)).availability.code;
    try {
      const before = await code(); await w.a.note(KEY, { ok: false, text: "Not logged in · Please run /login" }); const failed = await code();
      w.keySince = w.now; const same = await code(); w.keySince = w.now + 1; const replaced = await code(); w.keySince = w.now - 1; const older = await code();
      await w.a.note(KEY, { ok: true, text: null }); const done = await code();
      return [J([before, failed, same, replaced, older, done]) === J(["ready", "login_required", "login_required", "ready", "login_required", "ready"]), [before, failed, same, replaced, older, done]];
    } finally { await itemsPool.query(`DELETE FROM org_model_account_state WHERE account_key='workspace:anthropic'`); }
  },
  async "L1 한도로 실패하면 그 계정에 적히고, 풀릴 때까지 막힌다 — 다른 계정으로 바뀌지 않는다"() {
    const w = make({ now: Date.UTC(2026, 11, 21, 9) }); const A = me("__acct_a"); const who = { ...U1, memberId: "__acct_a" }; await itemsPool.query(`INSERT INTO org_agent_account(agent_key, account, chosen_by, consent_uses) VALUES ($1,$2::jsonb,'x','{own_requests}')`, [AG, J(A)]);
    await w.a.note(A, { ok: false, text: "You've hit your weekly limit · resets 9pm (UTC)" }); const j = await w.a.judge({ agentKey: AG, requester: said(who) }); w.now = Date.UTC(2026, 11, 21, 21); const k = await w.a.judge({ agentKey: AG, requester: said(who) });
    return [j.availability.code === "limit_reached" && j.availability.until === "2026-12-21T21:00:00.000Z" && sameAcc(j.account, A) && k.availability.code === "ready", { j, k }];
  },
  async "L2 성공하면 적힌 막힘을 지우고, 계정 탓이 아닌 실패는 적지 않는다"() {
    const w = make(); const A = me("__acct_a"); const n = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM org_model_account_state WHERE account_key LIKE '%__acct_a%'`)).rows[0].n;
    await w.a.note(A, { ok: false, text: "실행 시간 상한을 넘겨 멈췄습니다" }); const a = await n(); await w.a.note(A, { ok: false, text: "OAuth token has expired" }); const b = await n(); await w.a.note(A, { ok: false, text: "You've hit your weekly limit" }); const c = await n(); await w.a.note(A, { ok: true, text: null });
    return [a === 0 && b === 1 && c === 1 && (await n()) === 0, [a, b, c]];
  },
  async "L4 공용 키로 오늘 쓸 양을 다 썼으면 풀리는 때까지 막힌다"() { const w = make({ now: 1000 }); w.daily = 5000; const a = await w.a.judge({ agentKey: AG, requester: said(U2) }); w.now = 5000; const b = await w.a.judge({ agentKey: AG, requester: said(U2) }); return [a.availability.code === "limit_reached" && a.availability.until === new Date(5000).toISOString() && b.availability.code === "ready", [a, b]]; },
  async "L3 agentKey 를 안 주면 기본 에이전트의 계정을 본다"() { const w = make(); await w.a.port.choose(AG, me("u2"), "boss", { expectedVersion: 0 }); const j = await w.a.judge({ agentKey: null, requester: null }); return [sameAcc(j.account, me("u2")), j]; },
};
const only = process.argv[2];
try { await clean(); for (const [name, fn] of Object.entries(T)) { if (only && !name.startsWith(only)) continue; try { const [ok, why] = await fn(); chk(name, ok, why); } catch (e) { chk(name, false, `던졌다: ${e?.stack ?? e}`); } await clean(); } }
finally { await clean().catch(() => {}); await itemsPool.end(); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail || !pass ? 1 : 0);
