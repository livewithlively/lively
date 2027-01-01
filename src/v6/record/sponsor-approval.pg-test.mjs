// 앞에 사람이 없는 실행이 되돌릴 수 없는 일을 하려 할 때(#6818) — 책임자의 판정함에 남기고, 허용하면 서버가 그 일을 한 번 한다. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/sponsor-approval.pg-test.mjs
//  준비는 test-world.mjs(매니지드와 같은 조건 — 진짜 토큰 · 진짜 /mcp). 본인과의 1:1 에서 본인이 누르는 확인은 confirm-tools.pg-test 가 잰다.
//  이게 틀리면: 정기 업무가 아무도 모르게 글을 지우거나, 책임자가 허용한 것과 다른 것이 지워지거나, 거절한 일을 날마다 다시 묻거나, 책임자가 볼 수 없는 자료의 이름이 판정함에 뜬다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   S1  정기 업무가 지우기를 부른다 → 지우지 않고 책임자에게 남긴다 · 실행은 나머지를 이어서 하라는 답을 받는다 · 지시도 그렇게 말한다
//   S2  같은 일을 또 부른다(같은 실행 · 다음 실행) → 하나다
//   S3  누가 정하나 — 다른 구성원 · 부탁한 사람 · 에이전트 자신은 못 하고 책임자가 한다 · 판정함에는 책임자에게만 보인다
//   S4  허용 → 실행이 끝난 뒤여도 서버가 한 번 한다 · 둘이 함께 눌러도 한 번 · 에이전트가 한 일로 남는다
//   S5  거절 → 하지 않고, 다시 불러도 묻지 않는다 · 정한 기간이 지나면 다시 묻는다
//   S6  그 사이 대상이 달라졌다 → 하지 않고 까닭이 남는다 · 다시 부르면 지금의 이름으로 새로 묻는다
//   S7  책임자가 볼 수 없는 자료 → 남기지 않는다   S8  책임자가 떠났다 → 관리자에게   S9  쌓이는 수의 상한
//   S10 멈춘 에이전트 → 허용해도 하지 않는다   S11 통째로 되돌릴 수 있는 일(휴지통) → 묻지 않고 한다
//   S12 구성원이 깨운 일 · 지정한 봇의 신호도 같다 · 누가 썼는지 모르는 봇의 글이 깨운 일에는 그 도구가 없다 · 채널의 부탁에도 없다
//   S13 권한 요청으로 청하면 «바로 부르라»   S14 기한이 지났다   S15 도구를 뺀 에이전트 → 남기지 않는다
//   S16 관리자 권한은 어느 쪽으로도 생기지 않는다 — 책임자가 관리자여도 서버가 대신 하는 일은 에이전트의 권한이다
//   S17 기다리는 사이 책임자가 그 도구를 뺐거나 금지로 배정했다 → 허용해도 하지 않는다
//   S18 기다리는 사이 책임자에게 그 자료가 보이지 않게 됐다 → 판정함에서 빠지고 정하지 못한다 · 다시 보이면 돌아온다 · 관리자여도 볼 수 없으면 정하지 못한다
//   S19 책임자가 스스로 할 수 없는 일(보기만 하는 구성원) → 남기지 않는다   S20 떠난 책임자 대신 볼 관리자가 없다 → 남기지 않는다
//   S21 휴지통에서도 이름이 새지 않는다   S22 이제 할 수 없는 일이 자리를 차지하지 않는다 · 아직 할 수 있는 요청은 접히지 않는다
import "../../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로
import { readFileSync } from "node:fs";
import { D, J, enableBuilder, policyWorld } from "./test-world.mjs";

await policyWorld("sponsor_approval", async ({ P, U1, W1, access, callIt, chk, decide, define, inW, lively, open, own, record, sql, token, upsertMember }) => {
  const { createProject, createTask } = await import(`${D}/v6/project-store.js`), { createProjectList } = await import(`${D}/v6/list-store.js`), { invalidateVisibilityCache: fresh } = await import(`${D}/v6/visibility.js`);
  const { SPONSOR_PENDING_MAX, SPONSOR_TTL_MS } = await import(`${D}/v6/record/access-spec.js`);
  const itself = (k) => ({ system: "lively", externalId: `agent:${k}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });
  const work = (k, o = {}) => ({ actor: itself(k), trigger: "schedule", createdBy: null, appId: null, ...o }), place = (k) => ({ scope: "group", placeKey: `lively:work:${k}`, memberId: null, hasExternal: false });
  const job = async (o = {}) => { const k = o.agent ?? "plain", r = await open({ conv: null, agent: k, requester: o.requester ?? work(k), audience: place(k), mode: "autonomous" }); return { ...r, tools: r.r.policy?.tools ?? [], tok: r.r.ok ? await token(r.id) : null, member: r.r.policy?.agent?.memberId }; };
  const doc = (name, title) => sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility) VALUES ($1, $2, '지울 글의 본문', 'open')`, [name, title]), alive = async (name) => (await sql(W1, `SELECT 1 FROM knowledge WHERE name = $1`, [name])).length === 1;
  const del = (tok, name) => callIt(tok, "knowledge_delete", { name }), waits = (x) => x.json?.effect === "approval_required" && x.json.done === false, inbox = (who) => inW(W1, () => access.pendingFor(who)), rowOf = async (a) => (await sql(W1, `SELECT status, kind, approver, outcome, expires_at FROM agent_access_request WHERE id = $1`, [Number(String(a).replace(/\D/g, ""))]))[0];
  const sp = lively("sp"), boss = lively("boss");

  //  알림을 보내는 앱(ai-session) — 운영에서는 켜질 때 깔린다.
  const app = JSON.parse(readFileSync(new URL("../../../apps/builtin/ai-session/lively-app.json", import.meta.url), "utf8"));
  await own.query(`INSERT INTO org_app(tenant_id, id, title, manifest, source, status, enabled) VALUES ($1, 'ai-session', 'AI 세션', $2, '{"kind":"builtin"}', 'active', true) ON CONFLICT DO NOTHING`, [W1, J(app)]);
  const notes = async (who) => sql(W1, `SELECT title, body, href FROM org_app_notification WHERE app_id = 'ai-session' AND member_id = $1 ORDER BY id`, [who]);

  // ── S1 · S2 · S3 ──
  await doc("s-doc", "지난 분기 메모");
  const j1 = await job(), d1 = await del(j1.tok, "s-doc"), id1 = d1.json?.approval_id;
  chk("★ S1 정기 업무가 지우기를 부르면 지우지 않고 책임자에게 남긴다 — 실행은 나머지 일을 이어서 하라는 답을 받는다", j1.r.ok && j1.r.policy.identity.kind === "agent" && j1.tools.includes("knowledge_delete") && waits(d1) && (await alive("s-doc")) && J(d1.json.decided_by) === J(["책임자"]) && /나머지 일을 이어서/.test(d1.json.note) && /책임자의 「승인 요청」/.test(d1.json.note), [j1.r.ok ? j1.tools.length : j1.r, d1.text.slice(0, 500)]);
  chk("S1 지시도 책임자에게 남는다고 말한다 — 본인의 확인 단추 이야기는 없다", /책임자의 「승인 요청」/.test(j1.r.policy.instructions) && !/확인 단추/.test(j1.r.policy.instructions), j1.r.policy.instructions.slice(-1200));
  const again = await del(j1.tok, "s-doc"), next = await job(), later = await del(next.tok, "s-doc"), n2 = Number((await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE kind = 'sponsor'`))[0].n);
  chk("★ S2 같은 일을 또 불러도 — 같은 실행이든 다음 실행이든 — 하나로 기다린다", waits(again) && again.json.approval_id === id1 && waits(later) && later.json.approval_id === id1 && n2 === 1, [again.json?.approval_id, later.json?.approval_id, n2]);
  const cards = await inbox("sp"), card = cards.find((c) => c.approvalId === id1), others = [await inbox("u1"), await inbox("u2"), await inbox("boss")].map((x) => x.some((c) => c.approvalId === id1));
  chk("★ S3 판정함에는 책임자에게만 보인다 — 무엇을 하는지는 서버가 읽은 이름으로 적고, 고를 것은 둘이다", card?.title === "지식 «지난 분기 메모»를 지울까요?" && /휴지통에서 되살릴 수 있어요/.test([card.detail, card.reason].join(" ")) && J(card.choices) === J(["once", "deny"]) && card.agent.key === "plain" && card.kind === "sponsor" && J(others) === J([false, false, false]), [card, others]);
  const told = await notes("sp"), toldOthers = [...await notes("u1"), ...await notes("u2"), ...await notes("boss")];
  chk("★ S3 책임자에게만 알린다 — 같은 일을 여러 번 불러도 한 번이고, 누르면 판정함이 열린다", told.length === 1 && told[0].title === "손대지 않은 에이전트가 승인을 기다려요" && told[0].body === "지식 «지난 분기 메모»를 지울까요?" && told[0].href === "#/agents/inbox" && toldOthers.length === 0, [told, toldOthers]);
  chk("S3 카드는 무엇을 하다 남긴 것인지와 «거절» 을 싣는다", card?.trigger === "schedule" && J(card.labels) === J({ once: "지우기", deny: "거절" }), card);
  const notYours = [await decide(id1, lively("u2"), "once"), await decide(id1, U1, "once"), await decide(id1, { ...itself("plain") }, "once"), await decide(id1, lively(j1.member), "once")], keep = await decide(id1, sp, "conversation");
  chk("★ S3 다른 구성원 · 부탁한 적이 있는 사람 · 에이전트 자신은 정하지 못한다 · 책임자도 고를 수 없는 답은 고르지 못한다", notYours.every((x) => x.status === "not_allowed") && keep.status === "not_allowed" && (await alive("s-doc")), [notYours, keep]);

  // ── S4 ──
  await inW(W1, () => P.closeRun(j1.id, "done")); await inW(W1, () => P.closeRun(next.id, "done"));
  const both = await Promise.all([decide(id1, sp, "once"), decide(id1, boss, "once")]), trail = (await sql(W1, `SELECT actor FROM org_content_audit WHERE entity = 'knowledge' AND entity_key = 's-doc' AND op = 'delete' ORDER BY id`)), row1 = await rowOf(id1);
  chk("★ S4 실행이 끝난 뒤에 허용해도 서버가 그 일을 한다 — 둘이 함께 눌러도 한 번이고, 에이전트가 한 일로 남는다", J(both.map((x) => x.status).sort()) === J(["already", "granted"]) && !(await alive("s-doc")) && trail.length === 1 && trail[0].actor === j1.member && row1.status === "granted" && row1.outcome === null, [both, trail, row1]);
  chk("S4 정한 뒤에는 판정함에서 사라지고 다시 눌러도 그대로다", !(await inbox("sp")).some((c) => c.approvalId === id1) && (await decide(id1, sp, "once")).status === "already");

  // ── S5 ──
  await doc("s-no", "남겨 둘 글");
  const j5 = await job(), a5 = await del(j5.tok, "s-no"), no5 = await decide(a5.json.approval_id, sp, "deny"), re5 = await del((await job()).tok, "s-no"), n5 = (await inbox("sp")).length;
  chk("★ S5 거절하면 하지 않고, 다음 업무가 다시 불러도 묻지 않는다", waits(a5) && no5.status === "denied" && (await alive("s-no")) && !re5.ok && /책임자가 거절한 일/.test(re5.text) && n5 === 0, [a5.text.slice(0, 200), no5, re5.text, n5]);
  await sql(W1, `UPDATE agent_access_request SET created_at = now() - ($1::int * interval '1 second') WHERE status = 'denied'`, [Math.floor(SPONSOR_TTL_MS / 1000) + 60]);
  const anew5 = await del((await job()).tok, "s-no");
  chk("S5 정한 기간이 지나면 다시 묻는다", waits(anew5) && anew5.json.approval_id !== a5.json.approval_id, anew5.text.slice(0, 200));

  // ── S6 ──
  await sql(W1, `UPDATE knowledge SET title = '이름을 바꾼 글' WHERE name = 's-no'`);
  const moved = await decide(anew5.json.approval_id, sp, "once"), row6 = await rowOf(anew5.json.approval_id), re6 = await del((await job()).tok, "s-no"), card6 = (await inbox("sp")).find((c) => c.approvalId === re6.json?.approval_id);
  chk("★ S6 그 사이 대상이 달라졌으면 허용해도 하지 않는다 — 까닭을 말하고 적어 둔다", moved.status === "expired" && /달라졌습니다/.test(moved.message) && (await alive("s-no")) && row6.status === "expired" && /달라졌습니다/.test(row6.outcome ?? ""), [moved, row6]);
  chk("S6 다시 부르면 지금의 이름으로 새로 묻는다", waits(re6) && re6.json.approval_id !== anew5.json.approval_id && card6?.title === "지식 «이름을 바꾼 글»을 지울까요?", [re6.text.slice(0, 200), card6]);
  await sql(W1, `UPDATE knowledge SET title = '또 바꾼 글' WHERE name = 's-no'`); const swap = await del((await job()).tok, "s-no"), left = (await inbox("sp")).map((c) => c.title);
  chk("S6 기다리는 사이 이름이 바뀐 채 다시 부르면 앞의 것은 거두고 새것만 남긴다", waits(swap) && J(left) === J(["지식 «또 바꾼 글»을 지울까요?"]), left);
  await sql(W1, `DELETE FROM knowledge WHERE name = 's-no'`); const ghost = await decide(swap.json.approval_id, sp, "once");
  chk("S6 이미 없어진 것이면 못 했다고 답한다", ghost.status === "expired" && /찾지 못했습니다/.test(ghost.message), ghost);

  // ── S7 책임자가 볼 수 없는 자료 ──
  const area = await inW(W1, () => createProjectList({ name: "시험 영역" }, { actor: "boss" })), j7 = await job();
  const secret = await inW(W1, () => createProject({ name: "책임자는 모르는 일", invite_only: true, list_id: area.id, members: [j7.member] }, { actor: "u1" })), task = await inW(W1, () => createTask({ projectId: Number(secret.id), name: "비밀 태스크" }, { actor: "u1" })); fresh();
  const a7 = await callIt(j7.tok, "task_delete_v6", { id: Number(task.id) }), n7 = (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE title LIKE '%비밀 태스크%'`))[0].n;
  chk("★ S7 책임자가 볼 수 없는 자료는 남기지 않는다 — 판정함에도 표에도 그 이름이 없다", !a7.ok && /책임자가 볼 수 없거나 할 수 없는 일/.test(a7.text) && n7 === 0, [a7.text, n7]);

  // ── S8 책임자가 떠났다 ──
  await inW(W1, () => upsertMember({ id: "leaver", display_name: "떠날 책임자", state: "active", scopes: ["items", "context", "memory"] }, "pgt"));
  await define(W1, { key: "orphan", name: "맡은 이가 떠난 에이전트", sponsor_member: "leaver", charter_md: "정리한다" }); await doc("s-orphan", "고아의 글");
  const j8 = await job({ agent: "orphan" }), a8 = j8.tok ? await del(j8.tok, "s-orphan") : null; await inW(W1, () => upsertMember({ id: "leaver", state: "inactive" }, "pgt"));
  const seen8 = [await inbox("boss"), await inbox("sp"), await inbox("leaver")].map((x) => x.some((c) => c.approvalId === a8?.json?.approval_id)), gone8 = await decide(a8?.json?.approval_id, lively("leaver"), "once"), ok8 = await decide(a8?.json?.approval_id, boss, "once");
  chk("★ S8 책임자가 떠나면 관리자가 정한다 — 떠난 사람은 누르지 못한다", waits(a8 ?? {}) && J(seen8) === J([true, false, false]) && gone8.status === "not_allowed" && ok8.status === "granted" && !(await alive("s-orphan")), [j8.r.ok, a8?.text?.slice(0, 200), seen8, gone8, ok8]);

  // ── S9 상한 ──
  const have9 = (await inbox("sp")).length, tok9 = (await job()).tok; let last9 = null, asked9 = 0;
  for (let i = 0; i <= SPONSOR_PENDING_MAX; i++) { await doc(`s-many-${i}`, `많은 글 ${i}`); last9 = await del(tok9, `s-many-${i}`); if (!waits(last9)) break; asked9++; }
  chk("★ S9 쌓아 둘 수 있는 수를 넘으면 더 남기지 않는다", have9 + asked9 === SPONSOR_PENDING_MAX && !last9.ok && /아직 정하지 않은 일/.test(last9.text) && (await inbox("sp")).length === SPONSOR_PENDING_MAX, [have9, asked9, last9.text]);
  const [first9] = await inbox("sp");

  // ── S10 멈춘 에이전트 · S14 기한 ──
  await define(W1, { key: "plain", stage: "paused" }); const held = await decide(first9.approvalId, sp, "once"); await define(W1, { key: "plain", stage: "working" });
  chk("★ S10 멈춰 있는 에이전트의 일은 허용해도 하지 않는다 · 다시 일하면 정할 수 있다", held.status === "expired" && /멈춰/.test(held.message) && (await inbox("sp")).some((c) => c.approvalId === first9.approvalId), held);
  await sql(W1, `UPDATE agent_access_request SET expires_at = now() - interval '1 minute' WHERE kind = 'sponsor' AND status = 'pending'`);
  const stale = await decide(first9.approvalId, sp, "once");
  chk("S14 기한이 지난 것은 판정함에서 빠지고 눌러도 하지 않는다", stale.status === "expired" && (await inbox("sp")).length === 0 && (await alive("s-many-0")), stale);

  // ── S11 통째로 되돌릴 수 있는 일 ──
  const j11 = await job(), made = await callIt(j11.tok, "project_create_v6", { name: "버릴 프로젝트", list_id: area.id }), pid = Number(made.json?.project?.id), trash = await callIt(j11.tok, "project_trash_v6", { id: pid, trashed: true }), at11 = (await sql(W1, `SELECT trashed_at IS NOT NULL AS t FROM project WHERE id = $1`, [pid]))[0]?.t;
  chk("★ S11 휴지통에서 통째로 되살릴 수 있는 일은 묻지 않고 한다", made.ok && trash.ok && !waits(trash) && at11 === true && (await inbox("sp")).length === 0, [made.text.slice(0, 200), trash.text.slice(0, 300), at11]);

  // ── S12 누가 깨웠나 ──
  await doc("s-wake", "깨워서 지울 글");
  const bot = { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "boss", appId: null };
  const woke = await job({ requester: { actor: U1, trigger: "manual", createdBy: null, appId: null } }), named = await job({ requester: work("plain", { trigger: "event" }) }), unknown = await job({ requester: bot }), chan = await open({ conv: "s12", agent: "plain" }), chanTok = await token(chan.id);
  const w12 = await del(woke.tok, "s-wake"), m12 = await del(named.tok, "s-wake"), u12 = await del(unknown.tok, "s-wake"), c12 = await del(chanTok, "s-wake");
  chk("★ S12 구성원이 깨운 일과 지정한 봇의 신호도 책임자에게 남는다", waits(w12) && waits(m12) && m12.json.approval_id === w12.json.approval_id && J(w12.json.decided_by) === J(["책임자"]), [w12.text.slice(0, 200), m12.text.slice(0, 200)]);
  chk("★ S12 누가 썼는지 모르는 봇의 글이 깨운 일과 채널의 부탁에는 그 도구가 없다 — 판정함에도 남지 않는다", !unknown.tools.includes("knowledge_delete") && !u12.ok && !chan.r.policy.tools.includes("knowledge_delete") && !c12.ok && (await inbox("sp")).length === 1, [u12.text, c12.text]);

  // ── S13 · S15 ──
  const want = await callIt(woke.tok, "access_request", { capability: "knowledge_delete", reason: "정리합니다" }); await define(W1, { key: "plain", tools_off: ["knowledge_delete"] }); await doc("s-off", "뺀 뒤의 글");
  const off = await job(), o15 = await del(off.tok, "s-off"); await define(W1, { key: "plain", tools_off: [] });
  chk("S13 권한 요청으로 청하면 바로 부르라고 답한다", want.json?.effect === "allow", want.text.slice(0, 200));
  chk("★ S15 책임자가 뺀 도구는 책임자에게 남기지도 않는다", !off.tools.includes("knowledge_delete") && !o15.ok && !waits(o15) && !(await inbox("sp")).some((c) => /뺀 뒤의 글/.test(c.title)), o15.text);

  // ── S16 ──
  await define(W1, { key: "by-boss", name: "관리자가 맡은 에이전트", sponsor_member: "boss", charter_md: "정리한다" });
  const j16 = await job({ agent: "by-boss" }), admin16 = await callIt(j16.tok, "org_member_upsert", { id: "u2", display_name: "바꾼 이름" }), sect16 = await callIt(j16.tok, "org_update_section", { section: "org-defaults", content: "바꾼 글" });
  await sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility) VALUES ('s-locked', '관리자만 보는 글', '본문', 'members')`); await sql(W1, `INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('s-locked', 'member', 'boss')`); fresh();
  const peek = await del(j16.tok, "s-locked");
  chk("★ S16 책임자가 관리자여도 에이전트에게는 관리자의 도구가 없고, 관리자만 보는 글은 «찾지 못했다» 다", !j16.tools.some((t) => /^org_(member_|credential|token|update_section)/.test(t)) && !admin16.ok && !sect16.ok && !peek.ok && /찾지 못했습니다/.test(peek.text) && !/관리자만 보는 글/.test(peek.text), [admin16.text, sect16.text, peek.text]);

  // ── S17 기다리는 사이 상한이 달라졌다 ──
  await sql(W1, `UPDATE agent_access_request SET status = 'expired' WHERE kind = 'sponsor' AND status = 'pending'`);
  await doc("s-late-off", "빼기 전에 청한 글"); const a17 = await del((await job()).tok, "s-late-off");
  await define(W1, { key: "plain", tools_off: ["knowledge_delete"] }); const cut17 = await decide(a17.json?.approval_id, sp, "once"), row17 = await rowOf(a17.json?.approval_id); await define(W1, { key: "plain", tools_off: [] });
  chk("★ S17 기다리는 사이 책임자가 뺀 도구는 허용해도 하지 않는다", waits(a17) && cut17.status === "expired" && /지금은 할 수 없는 일/.test(cut17.message) && (await alive("s-late-off")) && /지금은 할 수 없는 일/.test(row17.outcome ?? ""), [a17.text.slice(0, 200), cut17, row17]);
  const { setHarnessRule } = await import(`${D}/org/store/harness-rules.js`), rule17 = (r) => inW(W1, () => setHarnessRule({ kind: "tool", id: "knowledge_delete", subject: { kind: "agent", id: "plain" } }, r, null, { actor: "boss" }));
  const b17 = await del((await job()).tok, "s-late-off"); await rule17("forbid"); const ban17 = await decide(b17.json?.approval_id, sp, "once"); await rule17(null);
  chk("★ S17 금지로 배정한 도구도 같다", waits(b17) && ban17.status === "expired" && /지금은 할 수 없는 일/.test(ban17.message) && (await alive("s-late-off")), [b17.text.slice(0, 200), ban17]);

  // ── S18 기다리는 사이 보이지 않게 됐다 ──
  await doc("s-hide", "곧 가려질 글"); const j18 = await job(), a18 = await del(j18.tok, "s-hide"), id18 = a18.json?.approval_id;
  await sql(W1, `UPDATE knowledge SET visibility = 'members', title = '가려진 이름' WHERE name = 's-hide'`); await sql(W1, `INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('s-hide', 'member', $1)`, [j18.member]); fresh();
  const seen18 = [await inbox("sp"), await inbox("boss")].map((x) => x.some((c) => c.approvalId === id18)), no18 = [await decide(id18, sp, "once"), await decide(id18, boss, "once"), await decide(id18, sp, "deny")];
  chk("★ S18 그 사이 책임자가 볼 수 없게 된 것은 판정함에서 빠지고 정하지 못한다 — 관리자여도 볼 수 없으면 같다", waits(a18) && J(seen18) === J([false, false]) && no18.every((x) => x.status === "not_allowed" && !/가려/.test(J(x))) && (await alive("s-hide")), [a18.text.slice(0, 200), seen18, no18]);
  await sql(W1, `UPDATE knowledge SET visibility = 'open', title = '곧 가려질 글' WHERE name = 's-hide'`); fresh();
  chk("S18 다시 보이면 돌아오고 정할 수 있다", (await inbox("sp")).some((c) => c.approvalId === id18) && (await decide(id18, sp, "once")).status === "granted" && !(await alive("s-hide")));

  // ── S19 · S20 정할 사람이 없는 일 ──
  await inW(W1, () => upsertMember({ id: "watcher", display_name: "보기만 하는 책임자", state: "active", role: "guest" }, "pgt")); await own.query(`UPDATE org_member SET role = 'guest', grants = '{}'::jsonb, scopes = '{}' WHERE id = 'watcher'`);
  await define(W1, { key: "watched", name: "보기만 하는 이가 맡은 에이전트", sponsor_member: "watcher", charter_md: "정리한다" }); await doc("s-guest", "손님이 맡은 글");
  const j19 = await job({ agent: "watched" }), a19 = j19.tok ? await del(j19.tok, "s-guest") : null, n19 = (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE title LIKE '%손님이 맡은 글%'`))[0].n;
  chk("★ S19 책임자가 스스로 할 수 없는 일은 에이전트를 시켜 허락하지 못한다 — 남기지도 않는다", !a19?.ok && n19 === 0 && (await alive("s-guest")), [j19.r.ok, a19?.text, n19]);
  await inW(W1, () => upsertMember({ id: "leaver", state: "active" }, "pgt")); const j20 = await job({ agent: "orphan" }); await inW(W1, () => upsertMember({ id: "leaver", state: "inactive" }, "pgt"));
  const only20 = await inW(W1, () => createProject({ name: "관리자는 모르는 일", invite_only: true, list_id: area.id, members: [j20.member] }, { actor: "u1" })), task20 = await inW(W1, () => createTask({ projectId: Number(only20.id), name: "아무 관리자도 못 보는 태스크" }, { actor: "u1" })); fresh();
  const a20 = j20.tok ? await callIt(j20.tok, "task_delete_v6", { id: Number(task20.id) }) : null, n20 = (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE title LIKE '%아무 관리자도%'`))[0].n;
  chk("★ S20 떠난 책임자 대신 정할 관리자 가운데 그것을 볼 수 있는 이가 없으면 남기지 않는다", j20.r.ok && !a20?.ok && /볼 수 없거나 할 수 없는 일/.test(a20?.text ?? "") && n20 === 0, [j20.r.ok, a20?.text, n20]);

  // ── S21 휴지통 ──
  //  책임자가 모르는 프로젝트(S7) 안에서 지워진 태스크 — 에이전트는 그 프로젝트의 사람이라 휴지통에서도 본다.
  await sql(W1, `INSERT INTO org_content_audit(entity, entity_key, op, before, actor) VALUES ('project', '990021', 'delete', $1::jsonb, 'u1')`, [J({ id: 990021, name: "버린 비밀 태스크", level: "task", parent_id: Number(secret.id), list_id: area.id })]);
  const j21 = await job(), a21 = await callIt(j21.tok, "content_restore", { entity: "project", key: "990021" }), none21 = await callIt(j21.tok, "content_restore", { entity: "project", key: "990022" }), n21 = (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE title LIKE '%버린 비밀 태스크%'`))[0].n;
  chk("★ S21 휴지통에 있는 것도 책임자가 볼 수 없으면 그 이름이 판정함에 남지 않는다", !a21.ok && /책임자가 볼 수 없거나/.test(a21.text) && !none21.ok && /찾지 못했습니다/.test(none21.text) && n21 === 0, [a21.text.slice(0, 200), none21.text.slice(0, 200), n21]);

  // ── S22 자리를 차지하던 것 ──
  await sql(W1, `UPDATE agent_access_request SET status = 'expired' WHERE kind = 'sponsor' AND status = 'pending'`);
  await inW(W1, () => enableBuilder(chk));
  //  하나는 책임자가 맡겨 만든 비공개 앱의 요청이다 — 앱을 부를 때만 보이는 것이라, 글을 지우다 접기가 돌 때 «없는 것» 으로 보면 안 된다.
  const j22 = await job(); await own.query(`INSERT INTO org_app(tenant_id, id, title, manifest, source, status, enabled, visibility, made_by, owner_member) VALUES ($1, 'pgt-kept', '책임자의 앱', '{}', '{"kind":"member"}', 'active', true, 'me', $2, 'sp')`, [W1, j22.member]);
  const app22 = await callIt(j22.tok, "app_draft_remove", { app_id: "pgt-kept" }); for (let i = 1; i < SPONSOR_PENDING_MAX; i++) { await doc(`s-fill-${i}`, `자리 ${i}`); await del(j22.tok, `s-fill-${i}`); }
  await sql(W1, `DELETE FROM knowledge WHERE name LIKE 's-fill-%'`); await doc("s-room", "자리가 나야 청할 글");
  const full22 = Number((await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE kind = 'sponsor' AND status = 'pending'`))[0].n), a22 = await del(j22.tok, "s-room");
  const left22 = (await inbox("sp")).map((c) => c.title).sort();
  chk("★ S22 이미 없어진 것들이 자리를 다 차지했으면 접고 새로 청한다 — 아직 할 수 있는 요청은 그대로 기다린다", full22 === SPONSOR_PENDING_MAX && waits(app22) && waits(a22) && J(left22) === J(["앱 «책임자의 앱»을 지울까요?", "지식 «자리가 나야 청할 글»을 지울까요?"].sort()), [full22, app22.text.slice(0, 300), a22.text.slice(0, 300), left22]);

  const brief = await inW(W1, () => record.call("agent_overview", { surface: "web", member: "boss", admin: true }, { agent: "plain" }));
  chk("S1 설정 화면이 «확인을 받고 쓰는 도구» 를 따로 보인다", brief.spec?.like_member === true && brief.spec?.member_tools?.confirm?.some((c) => c.name === "knowledge_delete" && c.title && c.title !== c.name) && !brief.spec.member_tools.own.includes("knowledge_delete"), brief.spec?.member_tools?.confirm);
}, { withBuiltinTools: true });
