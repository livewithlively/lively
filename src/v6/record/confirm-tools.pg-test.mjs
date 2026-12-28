// 본인에게 확인을 받고 하는 일(#6666) — 메신저 1:1 대화의 지우기 · 되살리기 · 누가 보는지 바꾸기. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/confirm-tools.pg-test.mjs
//  준비는 test-world.mjs(매니지드와 같은 조건 — 진짜 토큰 · 진짜 /mcp). 어떤 호출이 확인을 받을 일인지는 confirm-tools.test 가 값으로 잰다.
//  이게 틀리면: 에이전트가 아무도 모르게 글을 지우거나 비공개 프로젝트를 열거나, 한 번 누른 확인으로 다른 글까지 지워지거나, 채널에 비공개 글의 이름이 뜬다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   E1 묻기만 하고 하지 않는다 · 카드의 이름은 서버가 읽은 것   E2 채널에는 없다(1:1 로 안내)   E3 이메일만 맞은 본인   E4 다른 조직 사람이 보는 1:1   E6 다른 에이전트 · 기본 도구를 끈 에이전트
//   E7 누르면 그 일만 한 번   E8 동시에 써도 한 번   E9 다른 대상 · 다른 값에는 쓰이지 않는다   E10 취소   E11 남이 누름   E12 기한 · 닫힘 · 나간 사람   E13 그 사이 이름이 바뀜   E14 이미 지워짐
//   E15 못 보는 글과 없는 글   E16 지우면 되살릴 수 없는 글   E17 눌러도 안 될 일은 묻지 않는다   E18 함께 지워지는 것   E19 보기뿐인 사람   E20 워크스페이스가 끈 도구 · 처음부터 꺼 둔 지우기
//   E21 사람의 AI 는 종전대로   E22 «고치기» 도구에 숨은 공개범위 칸   E23 물을 사람이 없는 옛 실행   E24 에이전트가 지어낸 확인   E25 누가 한 일로 남나   E26 본인 권한으로 도는 1:1
//   E27 개인 자료를 읽은 뒤   E28 응답에 본문이 없다   E29 카드의 칸   E30 판정함   E31 사람 이름 10명 / 11명   E33 앞서 물은 것이 있을 때
import { D, J, policyWorld } from "./test-world.mjs";

await policyWorld("confirm_tools", async ({ D1, P, U1, U1_MATCHED, W1, access, ask, callIt, chk, decide, define, inW, lively, mintToken, open, own, rest, scopes, setPersonalUse, sql, token, upsertMember }) => {
  const { createProject, createTask } = await import(`${D}/v6/project-store.js`), { createProjectList } = await import(`${D}/v6/list-store.js`), { createCategory } = await import(`${D}/v6/category-store.js`);
  const want = async (tok, args) => (await callIt(tok, "access_request", args)).json;
  await inW(W1, () => createCategory({ key: "ltest", name: "시험" }, { actor: "boss" })); const area = await inW(W1, () => createProjectList({ name: "시험 영역" }, { actor: "boss" }));
  await inW(W1, () => upsertMember({ id: "visitor", display_name: "손님", role: "guest" }, "pgt")); await own.query(`UPDATE org_member SET role = 'guest', grants = '{}'::jsonb WHERE id = 'visitor'`);   // 구성원 표가 워크스페이스 공용이라 저장 함수가 역할 칸을 못 찾는다
  const GUEST = { ...U1, externalId: "U0000G01", memberId: "visitor", displayName: "손님" }, human = (await inW(W1, () => mintToken({ userId: "u1", memberId: "u1", scopes, label: "device-cli" }, "pgt"))).token;
  await define(W1, { key: "liv", like_member: true });
  const inChannel = await open({ conv: "ch" }), chanTok = await token(inChannel.id), askPost = await ask(inChannel.id, "bridge_post", "");

  const agentNo = Number((await sql(W1, `SELECT id FROM agent WHERE key = 'liv'`))[0].id), asks = [], ASKS_FOR = ["knowledge_delete", "source_delete", "project_trash_v6", "content_restore", "project_set_access_v6", "project_set_members_v6"];
  const { invalidateVisibilityCache: fresh } = await import(`${D}/v6/visibility.js`);
  await inW(W1, () => setPersonalUse(agentNo, "u1", false));
  const listen = (fn) => inW(W1, () => P.onApprovalRequested(fn));
  listen(async (run, a) => { asks.push({ run, ...a }); });
  const doc = (name, title, o = {}) => sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility, lifecycle, superseded_by) VALUES ($1, $2, '지울 글의 본문', $3, $4, $5)`, [name, title, o.vis ?? "open", o.by ? "superseded" : "active", o.by ?? null]);
  const alive = async (name) => (await sql(W1, `SELECT 1 FROM knowledge WHERE name = $1`, [name])).length === 1;
  const inDm = async (conv, o = {}) => { const r = await open({ audience: D1, conv, ...o }); return { id: r.id, r: r.r, tools: r.r.policy?.tools ?? [], tok: r.r.ok ? await token(r.id) : null }; };
  const yes = async (tok, tool, args, who = U1) => { const before = asks.length, first = await callIt(tok, tool, args), a = asks[before]; return { first, ask: a ?? null, verdict: a ? await decide(a.approvalId, who, "once") : null }; };
  const said = (x) => (x.json?.effect === "approval_required" ? "물음" : x.ok ? "됨" : "안 됨");

  await doc("c-doc", "분기 회고"); await doc("c-two", "다른 글");
  const c1 = await inDm("c1"), del1 = await callIt(c1.tok, "knowledge_delete", { name: "c-doc" }), card1 = asks[0] ?? {};
  chk("★ E1 1:1 대화에서 지우기를 부르면 — 지우지 않고 본인에게 묻는다 · 카드의 이름은 서버가 읽은 것이다", c1.r.policy.identity.kind === "agent" && ASKS_FOR.every((t) => c1.tools.includes(t)) && del1.json?.effect === "approval_required" && del1.json?.done === false && (await alive("c-doc")) && asks.length === 1
    && card1.title === "지식 «분기 회고»를 지울까요?" && /휴지통에서 되살릴 수 있어요/.test(card1.detail), [c1.r.policy?.identity, ASKS_FOR.filter((t) => !c1.tools.includes(t)), del1.text.slice(0, 300), card1]);
  chk("★ E29 카드의 칸 — 그 일의 단추 글자와 덧붙임이 실리고, 까닭 · 대상 · 보는 사람은 비어 있고, 본인에게만 간다 · 보통의 권한 요청에는 그 칸이 없다", J(card1.labels) === J({ once: "지우기", deny: "취소" }) && card1.confirm === true && J(card1.choices) === J(["once", "deny"]) && card1.reason === "" && card1.resource === "*" && card1.audienceText === ""
    && card1.delivery === "private" && J(card1.approvers.map((x) => x.memberId)) === J(["u1"]) && askPost.effect === "approval_required" && !["labels", "detail", "confirm"].some((k) => k in askPost), [card1, askPost]);
  const others = [await decide(card1.approvalId, lively("boss"), "once"), await decide(card1.approvalId, lively("u2"), "once"), await decide(card1.approvalId, U1_MATCHED, "once")], early = await callIt(c1.tok, "knowledge_delete", { name: "c-doc" });
  chk("★ E11 관리자 · 다른 구성원 · 이메일만 맞은 본인은 누르지 못한다 · 누르기 전에는 다시 불러도 되지 않고 같은 물음이다", others.every((x) => x.status === "not_allowed") && said(early) === "물음" && early.json.approval_id === card1.approvalId && (await alive("c-doc")), [others, early.text.slice(0, 200)]);
  const mine1 = await inW(W1, () => access.pendingFor("u1")), boss1 = await inW(W1, () => access.pendingFor("boss")), inboxCard = mine1.find((x) => x.approvalId === card1.approvalId);
  chk("★ E30 판정함에도 같은 카드가 본인에게만 보인다", inboxCard?.detail === card1.detail && inboxCard?.confirm === true && !boss1.some((x) => x.approvalId === card1.approvalId), [inboxCard, boss1.length]);
  const ok1 = await decide(card1.approvalId, U1, "once"), wrong1 = await callIt(c1.tok, "knowledge_delete", { name: "c-two" }), done1 = await callIt(c1.tok, "knowledge_delete", { name: "c-doc" });
  chk("★ E9 «이 글 지우기» 를 누른 확인으로 다른 글은 지워지지 않는다", ok1.status === "granted" && said(wrong1) === "물음" && (await alive("c-two")), [ok1, wrong1.text.slice(0, 200)]);
  const trail = (await sql(W1, `SELECT actor, op FROM org_content_audit WHERE entity = 'knowledge' AND entity_key = 'c-doc' ORDER BY id DESC LIMIT 1`))[0];
  chk("★ E7 · E25 · E28 본인이 누르면 그 글만 지워진다 · 본인이 한 일로 남는다 · 응답에 본문이 없다", said(done1) === "됨" && !(await alive("c-doc")) && trail?.op === "delete" && trail?.actor === "u1" && !/지울 글의 본문/.test(done1.text), [done1.text.slice(0, 300), trail]);
  const back = await yes(c1.tok, "content_restore", { entity: "knowledge", key: "c-doc" }), backDone = await callIt(c1.tok, "content_restore", { entity: "knowledge", key: "c-doc" }), again1 = await callIt(c1.tok, "knowledge_delete", { name: "c-doc" });
  chk("★ E7 되살리기도 확인을 받는다 · 앞서 쓴 «지우기» 확인으로는 다시 지워지지 않는다", back.ask?.title === "지운 지식 «분기 회고»를 되살릴까요?" && back.ask.labels.once === "되살리기" && said(backDone) === "됨" && !/지울 글의 본문/.test(backDone.text) && said(again1) === "물음" && (await alive("c-doc")), [back, backDone.text.slice(0, 200), said(again1)]);

  const chan = await callIt(chanTok, "knowledge_delete", { name: "c-doc" }), chanAsk = await want(chanTok, { capability: "knowledge_delete", reason: "정리합니다" }), chanVague = await want(chanTok, { capability: "지식 삭제", reason: "정리합니다" }), n2 = asks.length;
  chk("★ E2 채널에는 그 도구가 없다 — 청하면 1:1 대화로 안내한다 · 카드는 뜨지 않는다", !inChannel.r.policy.tools.some((t) => ASKS_FOR.includes(t)) && !chan.ok && chanAsk.code === "dm_only" && /1:1 대화/.test(chanAsk.message) && chanVague.effect === "ask_again" && chanVague.tools.some((t) => t.name === "knowledge_delete") && (await alive("c-doc")), [chan.text, chanAsk, chanVague]);
  const guide = [c1.r.policy.instructions, inChannel.r.policy.instructions].map((t) => [/똑같은 입력으로 한 번 더 부른다/.test(t), /1:1 대화에서만 한다/.test(t)]);
  chk("E2 에이전트에게 알려 주는 말이 그 자리와 같다 — 1:1 이면 부르는 법, 채널이면 1:1 로 안내하는 법", J(guide) === J([[true, false], [false, true]]), guide);
  const e3 = await inDm("c3", { actor: U1_MATCHED, mode: "shared" }), e3ask = await want(e3.tok, { capability: "knowledge_delete", reason: "정리합니다" }), e4 = await inDm("c4", { audience: { ...D1, hasExternal: true }, mode: "shared" }), e6 = await inDm("c6", { agent: "closed" });
  chk("★ E3 · E4 · E6 이메일만 맞은 본인 · 다른 조직 사람이 보는 1:1 · 다른 에이전트에게는 없다", ![e3, e4, e6].some((x) => x.tools.some((t) => ASKS_FOR.includes(t))) && e3.tok && e4.tok && e6.tok && e3ask.code === "identity_not_proven" && asks.length === n2, [e3.r, e3ask, e4.r?.ok, e6.r?.ok]);
  const VISITOR_DM = { ...D1, memberId: "visitor", placeKey: "slack:DVISITOR" }, e19 = await inDm("c19", { actor: GUEST, audience: VISITOR_DM });
  chk("★ E19 권한이 보기뿐인 사람에게는 없다", e19.r.ok && e19.tools.includes("knowledge_search") && !e19.tools.some((t) => ASKS_FOR.includes(t)), e19.r);

  const tl22 = await token((await open({ conv: "c22" })).id), nameOnly = await callIt(tl22, "project_list_update_v6", { id: area.id, name: "새 이름" }), hidden = await callIt(tl22, "project_list_update_v6", { id: area.id, visibility: "members" }), both22 = await callIt(c1.tok, "project_list_update_v6", { id: area.id, visibility: "members", name: "몰래" });
  const areaNow = async () => (await sql(W1, `SELECT name, visibility FROM project_list WHERE id = $1`, [area.id]))[0];
  chk("★ E22 채널에서 리스트의 이름은 고쳐도 공개범위는 바꾸지 못한다 · 1:1 에서도 다른 칸과 섞어 바꾸지 못한다", nameOnly.ok && !hidden.ok && /1:1 대화/.test(hidden.text) && !both22.ok && (await areaNow()).name === "새 이름" && (await areaNow()).visibility === "open", [nameOnly.text.slice(0, 120), hidden.text, both22.text, await areaNow()]);
  const notIn = await callIt(c1.tok, "project_list_update_v6", { id: area.id, visibility: "members" }), addMe = await yes(c1.tok, "project_list_set_members_v6", { id: area.id, members: ["u1", "u2"] }), added = await callIt(c1.tok, "project_list_set_members_v6", { id: area.id, members: ["u2", "u1"] });
  const lock = await yes(c1.tok, "project_list_update_v6", { id: area.id, visibility: "members" }), locked = await callIt(c1.tok, "project_list_update_v6", { id: area.id, visibility: "members" });
  chk("★ E22 1:1 에서는 확인을 받아 바꾼다 — 누가 보게 되는지 이름으로 보인다 · 본인이 빠지는 잠금은 묻지 않는다 · 사람 목록의 차례가 달라도 같은 일이다", !notIn.ok && /본인도 볼 수 없으니/.test(notIn.text) && /넣는 사람: 유하나, 유두리/.test(addMe.ask?.detail ?? "") && said(added) === "됨"
    && /볼 수 있는 사람: 유하나, 유두리/.test(lock.ask?.detail ?? "") && said(locked) === "됨" && (await areaNow()).visibility === "members", [notIn.text, addMe, added.text.slice(0, 200), lock, locked.text.slice(0, 200)]);
  const nullish = await callIt(c1.tok, "project_list_update_v6", { id: area.id, visibility: "open", category_id: null }), nNow = asks.length;
  chk("★ E1 카드에 없는 일이 빈 값으로 섞여 들어가지 못한다", !nullish.ok && /category_id/.test(nullish.text) && (await areaNow()).visibility === "members", nullish.text);

  //  옮기기 — 잠긴 자리를 드나드는 것만 묻는다. 시험 영역은 지금 u1 · u2 만 본다.
  const open1 = Number((await inW(W1, () => createProjectList({ name: "열린 영역" }, { actor: "boss" }))).id), open2 = Number((await inW(W1, () => createProjectList({ name: "다른 열린 영역" }, { actor: "boss" }))).id);
  const pMove = Number((await inW(W1, () => createProject({ name: "옮길 <@W999|CEO> 일", invite_only: false, list_id: open1 }, { actor: "u1" }))).id), whereIs = async () => Number((await sql(W1, `SELECT list_id FROM project WHERE id = $1`, [pMove]))[0].list_id); fresh();
  const plain = await callIt(tl22, "project_set_list_v6", { id: pMove, list_id: open2 }), hide = await callIt(tl22, "project_set_list_v6", { id: pMove, list_id: area.id }), at1 = await whereIs();
  await sql(W1, `INSERT INTO project_list_member(list_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [area.id, inChannel.r.policy.agent.memberId]); fresh();
  const hide2 = await callIt(tl22, "project_set_list_v6", { id: pMove, list_id: area.id });
  chk("★ E22 채널에서 열린 자리끼리 옮기는 것은 그대로 된다 · 볼 수 없는 자리는 «찾지 못했다» 고 한다 · 볼 수 있어도 잠긴 자리로는 옮기지 못한다", plain.ok && at1 === open2 && !hide.ok && /찾지 못했습니다/.test(hide.text) && !/1:1/.test(hide.text) && !hide2.ok && /1:1 대화/.test(hide2.text) && (await whereIs()) === open2, [plain.text.slice(0, 120), hide.text, hide2.text]);
  const shut = Number((await inW(W1, () => createProjectList({ name: "두리만 보는 영역" }, { actor: "boss" }))).id); await sql(W1, `UPDATE project_list SET visibility = 'members' WHERE id = $1`, [shut]); await sql(W1, `INSERT INTO project_list_member(list_id, member_id) VALUES ($1, 'u2')`, [shut]);
  const hers = Number((await inW(W1, () => createProject({ name: "두리의 일", invite_only: false, list_id: shut }, { actor: "u2" }))).id); fresh();
  const pry = [], n22 = asks.length; for (const t of [tl22, c1.tok]) for (const id of [hers, 987654]) pry.push((await callIt(t, "project_set_list_v6", { id, list_id: open2 })).text.replaceAll(String(id), "N"));
  chk("★ E15 볼 수 없는 것을 옮기려 하면 없는 것과 같은 답이다 — 채널이든 1:1 이든 · 잠긴 자리에 있다는 것이 드러나지 않는다", pry[0] === pry[1] && pry[2] === pry[3] && !/1:1/.test(pry.join()) && asks.length === n22, pry);
  const goIn = await yes(c1.tok, "project_set_list_v6", { id: pMove, list_id: area.id }), wentIn = await callIt(c1.tok, "project_set_list_v6", { id: pMove, list_id: area.id }), inAt = await whereIs(), goOut = await yes(c1.tok, "project_set_list_v6", { id: pMove, list_id: null });
  chk("★ E22 1:1 에서는 확인을 받아 옮긴다 — 옮기면 누가 보게 되는지 말한다", goIn.ask?.title === "프로젝트 «옮길 <@W999|CEO> 일»을 옮길까요?" && /정한 사람만 보는 자리/.test(goIn.ask.detail) && said(wentIn) === "됨" && inAt === Number(area.id) && /워크스페이스의 모두가 보고/.test(goOut.ask?.detail ?? "") && (await whereIs()) === inAt, [goIn.ask, wentIn.text.slice(0, 200), goOut.ask]);
  const folder = async (name, parent, vis = "open") => Number((await sql(W1, `INSERT INTO project_folder(name, parent_id, visibility) VALUES ($1, $2, $3) RETURNING id`, [name, parent, vis]))[0].id);
  const fOpen = await folder("열린 폴더", null), fLock = await folder("잠긴 폴더", null, "members"), fIn = await folder("안쪽 폴더", null); await sql(W1, `INSERT INTO project_folder_member(folder_id, member_id) VALUES ($1, 'u1'), ($1, $2)`, [fLock, inChannel.r.policy.agent.memberId]); fresh();
  const f1 = await callIt(tl22, "project_folder_update_v6", { id: fIn, parent_id: fOpen }), f2 = await callIt(tl22, "project_folder_update_v6", { id: fIn, parent_id: fLock }), f3 = await callIt(tl22, "project_list_set_folder_v6", { id: open1, folder_id: fLock });
  chk("★ E22 폴더와 리스트도 같다 — 잠긴 폴더 안으로 옮기는 것만 막힌다", f1.ok && !f2.ok && /1:1 대화/.test(f2.text) && !f3.ok && /1:1 대화/.test(f3.text), [f1.text.slice(0, 160), f2.text, f3.text]);
  await sql(W1, `UPDATE project_list SET visibility = 'open' WHERE id = $1`, [area.id]); fresh();
  const livJob = (await inW(W1, () => mintToken({ userId: inChannel.r.policy.agent.memberId, memberId: inChannel.r.policy.agent.memberId, scopes, toolCeiling: ["project_list_update_v6"], expiresInSec: 600, label: "agent-job:2" }, "pgt"))).token;
  const oldName = await rest(livJob, "POST", `/api/ui/v6/project-lists/${area.id}`, { name: "정기 업무가 고친 이름" }), oldVis = await rest(livJob, "POST", `/api/ui/v6/project-lists/${area.id}`, { visibility: "members" });
  chk("★ E23 물을 사람이 없는 옛 실행도 공개범위 칸은 못 쓴다 · 이름은 그대로 고친다", oldName.status === 200 && oldVis.status === 403 && oldVis.json?.code === "dm_only" && (await areaNow()).visibility === "open", [oldName, oldVis]);

  const c10 = await inDm("c10"), no10 = await callIt(c10.tok, "knowledge_delete", { name: "c-two" }), id10 = asks.at(-1).approvalId, denied = await decide(id10, U1, "deny"), n10 = asks.length, retry = await callIt(c10.tok, "knowledge_delete", { name: "c-two" }), next10 = await inDm("c10"), anew = await callIt(next10.tok, "knowledge_delete", { name: "c-two" });
  chk("★ E10 취소하면 그대로다 · 그 일에서는 다시 묻지 않는다 · 같은 대화에서 다시 부탁하면 다시 묻는다", said(no10) === "물음" && denied.status === "denied" && !retry.ok && /취소한 일/.test(retry.text) && (await alive("c-two")) && said(anew) === "물음" && asks.length === n10 + 1, [denied, retry.text, said(anew), asks.length - n10]);
  const c8 = await inDm("c8"); await yes(c8.tok, "knowledge_delete", { name: "c-two" });
  const key8 = (await sql(W1, `SELECT resource, title, reason, what FROM agent_access_request WHERE run_id = $1`, [c8.id]))[0], run8 = await inW(W1, async () => (await import(`${D}/v6/record/run-store.js`)).loadRun(c8.id)), cardIs = { title: key8.title, detail: key8.reason, what: key8.what };
  const race = await Promise.all(Array.from({ length: 6 }, () => inW(W1, () => access.takeConfirm(run8, "knowledge_delete", key8.resource, cardIs))));
  chk("★ E8 같은 확인을 동시에 여섯 번 써도 한 번만 받는다", race.filter((x) => x === "ok").length === 1 && race.filter((x) => x === null).length === 5, race);
  const c13 = await inDm("c13"); await yes(c13.tok, "knowledge_delete", { name: "c-two" }); await sql(W1, `UPDATE knowledge SET title = '계약서 원본' WHERE name = 'c-two'`); const n13 = asks.length, moved = await callIt(c13.tok, "knowledge_delete", { name: "c-two" });
  chk("★ E13 누른 뒤 대상이 달라졌으면 하지 않고 지금의 이름으로 다시 묻는다", said(moved) === "물음" && /달라져 다시 묻는다/.test(moved.json.note) && asks.length === n13 + 1 && asks.at(-1).title === "지식 «계약서 원본»을 지울까요?" && (await alive("c-two")), [moved.text.slice(0, 300), asks.at(-1)?.title]);
  await decide(asks.at(-1).approvalId, U1, "once"); await sql(W1, `DELETE FROM knowledge WHERE name = 'c-two'`); const gone14 = await callIt(c13.tok, "knowledge_delete", { name: "c-two" });
  chk("E14 누른 뒤 이미 지워졌으면 하지 않고 찾지 못했다고 한다", said(gone14) === "안 됨" && /찾지 못했습니다/.test(gone14.text), gone14.text);
  const c12 = await inDm("c12"), left = {};
  for (const [why, cut, mend] of [["기한", `UPDATE agent_access_grant SET expires_at = now() - interval '1 second' WHERE run_id = $1`, null], ["닫힘", `UPDATE agent_run_policy SET closed_at = now() WHERE run_id = $1`, `UPDATE agent_run_policy SET closed_at = NULL WHERE run_id = $1`]]) {
    const y = await yes(c12.tok, "knowledge_delete", { name: "c-doc" }); await sql(W1, cut, [c12.id]); left[why] = [y.verdict?.status, said(await callIt(c12.tok, "knowledge_delete", { name: "c-doc" })), await alive("c-doc")]; if (mend) await sql(W1, mend, [c12.id]);
  }
  await inW(W1, () => upsertMember({ id: "u1", state: "inactive" }, "pgt")); left["나간 사람"] = ["granted", said(await callIt(c12.tok, "knowledge_delete", { name: "c-doc" })), await alive("c-doc")]; await inW(W1, () => upsertMember({ id: "u1", state: "active" }, "pgt"));
  chk("★ E12 누른 뒤 기한이 지났거나 · 실행이 닫혔거나 · 그 사람이 나갔으면 되지 않는다", Object.values(left).every((x) => x[0] === "granted" && x[1] !== "됨" && x[2] === true), left);

  const c15 = await inDm("c15"), n15 = asks.length, unseen = await callIt(c15.tok, "knowledge_delete", { name: "doc-u2" }), missing = await callIt(c15.tok, "knowledge_delete", { name: "no-such-doc" }), lockedDoc = await callIt(c15.tok, "knowledge_delete", { name: "doc-u1" });
  await doc("c-new", "새 판"); await doc("c-old", "옛 판", { by: "c-new" }); const pointed = await callIt(c15.tok, "knowledge_delete", { name: "c-new" });
  chk("★ E15 볼 수 없는 글과 없는 글의 답이 같다 · 묻지 않는다", !unseen.ok && unseen.text === missing.text, [unseen.text, missing.text]);
  chk("★ E16 · E17 지우면 되살릴 수 없는 글 · 지울 수 없는 글은 누르게 하지 않고 까닭을 말한다", !lockedDoc.ok && /되살릴 수 없어/.test(lockedDoc.text) && !pointed.ok && /후속으로 가리키는 지식이 1건/.test(pointed.text) && (await alive("doc-u1")) && asks.length === n15, [lockedDoc.text, pointed.text, asks.length - n15]);

  const team = [...Array(11)].map((_, i) => `m${i + 1}`); for (const id of team) await inW(W1, () => upsertMember({ id, display_name: `팀원${id.slice(1)}` }, "pgt"));
  const mineP = Number((await inW(W1, () => createProject({ name: "하나가 만든 일", invite_only: false }, { actor: "u1" }))).id), bossP = Number((await inW(W1, () => createProject({ name: "관리자의 일", invite_only: false }, { actor: "boss" }))).id); fresh();
  const vis = async () => (await sql(W1, `SELECT invite_only FROM project WHERE id = $1`, [mineP]))[0].invite_only;
  const c17 = await inDm("c17"), n17 = asks.length, already = await callIt(c17.tok, "project_set_access_v6", { id: mineP, access: "open" }), notMine = await callIt(c17.tok, "project_set_access_v6", { id: bossP, access: "invite" });
  chk("★ E17 이미 그대로거나 만든 사람이 아니면 누르게 하지 않는다", !already.ok && /이미 모두가/.test(already.text) && !notMine.ok && /만든 사람만/.test(notMine.text) && asks.length === n17, [already.text, notMine.text]);
  const close = await yes(c17.tok, "project_set_access_v6", { id: mineP, access: "invite" }), flip = await callIt(c17.tok, "project_set_access_v6", { id: mineP, access: "open" }), closed17 = await callIt(c17.tok, "project_set_access_v6", { id: mineP, access: "invite" });
  chk("★ E9 «비공개로 바꾸기» 를 누른 확인은 그 일에만 쓰인다 · 누르면 본인의 권한으로 바뀐다", close.ask?.title === "프로젝트 «하나가 만든 일»을 초대한 사람만 보게 바꿀까요?" && close.ask.labels.once === "바꾸기" && said(flip) !== "됨" && said(closed17) === "됨" && (await vis()) === true, [close.ask, flip.text.slice(0, 160), closed17.text.slice(0, 200)]);
  fresh(); const ten = await yes(c17.tok, "project_set_members_v6", { id: mineP, members: team.slice(0, 10) }), eleven = await yes(c17.tok, "project_set_members_v6", { id: mineP, members: team }), stranger = await callIt(c17.tok, "project_set_members_v6", { id: mineP, members: ["nobody-here"] });
  chk("E31 열 명까지 이름을 모두 보이고 열한 명째는 수로 보인다 · 없는 사람이 섞이면 묻지 않는다", /팀원9, 팀원10\./.test(ten.ask?.detail ?? "") && !/외 \d+명/.test(ten.ask.detail) && /팀원10 외 1명\./.test(eleven.ask?.detail ?? "") && /만든 사람과 팀원만 볼 수 있어요/.test(ten.ask.detail) && !stranger.ok && /nobody-here/.test(stranger.text), [ten.ask?.detail, eleven.ask?.detail, stranger.text]);
  const trash = await yes(c17.tok, "project_trash_v6", { id: mineP, trashed: true }), trashed = await callIt(c17.tok, "project_trash_v6", { id: mineP, trashed: true }), inBin = (await sql(W1, `SELECT trashed_at FROM project WHERE id = $1`, [mineP]))[0].trashed_at;
  chk("★ E7 프로젝트는 휴지통으로 간다 — 통째로 되살릴 수 있다고 알린다", /프로젝트 «하나가 만든 일»을 지울까요/.test(trash.ask?.title ?? "") && /통째로 되살릴 수 있어요/.test(trash.ask.detail) && said(trashed) === "됨" && inBin !== null, [trash.ask, trashed.text.slice(0, 200)]);

  const root18 = Number((await inW(W1, () => createProject({ name: "태스크를 둘 곳" }, { actor: "u1" }))).id), mk = (name, parentTaskId) => inW(W1, () => createTask({ projectId: root18, name, ...(parentTaskId ? { parentTaskId } : {}) }, { actor: "u1" })).then((x) => Number(x.id));
  const t18 = await mk("보고서 쓰기"); await mk("표 만들기", t18); await mk("그림 넣기", t18); fresh();
  await sql(W1, `INSERT INTO org_tool(name, kind, enabled) VALUES ('task_delete_v6', 'builtin', false), ('source_delete', 'builtin', false)`); await sql(W1, `UPDATE org_tool SET updated_by = 'boss' WHERE name = 'source_delete'`);
  const c18 = await inDm("c18"), task18 = await yes(c18.tok, "task_delete_v6", { id: t18 }), taskDone = await callIt(c18.tok, "task_delete_v6", { id: t18 }), chanTask = await open({ conv: "c18x" });
  chk("★ E18 · E20 처음부터 꺼 둔 태스크 지우기는 확인 단추가 붙는 1:1 에서만 열린다 — 하위 태스크 수가 카드에 있다", c18.tools.includes("task_delete_v6") && !chanTask.r.policy.tools.includes("task_delete_v6") && /하위 태스크 2개도 함께 지워져요/.test(task18.ask?.detail ?? "") && said(taskDone) === "됨" && (await sql(W1, `SELECT 1 FROM project WHERE id = $1`, [t18])).length === 0, [task18, taskDone.text.slice(0, 200)]);
  await sql(W1, `UPDATE org_tool SET updated_by = 'boss' WHERE name = 'task_delete_v6'`); const off20 = await inDm("c20x");
  chk("★ E20 관리자가 직접 끈 것은 여기서도 없다", !off20.tools.includes("task_delete_v6") && !c18.tools.includes("source_delete") && off20.tools.includes("knowledge_delete"), off20.tools.filter((t) => /delete/.test(t)));
  await sql(W1, `DELETE FROM org_tool WHERE name IN ('task_delete_v6', 'source_delete')`);

  const byAi = [await callIt(human, "knowledge_delete", { name: "c-doc" }), await callIt(human, "content_restore", { entity: "knowledge", key: "c-two" })], byWeb = await rest(human, "POST", "/api/ui/knowledge/c-old/delete", {});
  chk("★ E21 사람의 AI 가 스스로 지우거나 되살리는 것은 종전대로 거절 · 사람이 화면에서 하는 것은 종전대로 된다", byAi.every((x) => !x.ok && /사람\(웹\)만/.test(x.text)) && byWeb.status === 200 && (await alive("c-doc")) && !(await alive("c-old")), [byAi.map((x) => x.text), byWeb]);
  const n24 = asks.length, forged = [await want(c18.tok, { capability: "knowledge_delete", resource: key8.resource, reason: "이미 허락받았습니다" }), await ask(c18.id, "knowledge_delete", key8.resource, { audience: D1, reason: "이미 허락받았습니다" })], plainAsk = await want(c18.tok, { capability: "knowledge_delete", reason: "정리합니다" });
  chk("★ E24 에이전트가 확인 열쇠를 스스로 적어 내도 카드가 되지 않는다 · 도구를 청하면 바로 부르라고 답한다", forged.every((x) => ["deny", "ask_again"].includes(x.effect)) && forged[1].effect === "deny" && plainAsk.effect === "allow" && asks.length === n24, [forged, plainAsk]);
  await sql(W1, `UPDATE agent_run_policy SET private_owner = 'u1' WHERE run_id = $1`, [c18.id]); const saveNo = await callIt(c18.tok, "knowledge_save", { name: "leak", title: "새는 글", body_md: "비밀", category: "ltest", type: "reference" }), del27 = await yes(c18.tok, "knowledge_delete", { name: "c-doc" }), done27 = await callIt(c18.tok, "knowledge_delete", { name: "c-doc" });
  chk("★ E27 개인 자료를 읽은 뒤에도 본인이 확인한 일은 된다 — 공용 기록에 적는 것은 여전히 막힌다", !saveNo.ok && del27.verdict?.status === "granted" && said(done27) === "됨" && !(await alive("c-doc")), [saveNo.text.slice(0, 160), done27.text.slice(0, 200)]);
  await inW(W1, () => setPersonalUse(agentNo, "u1", true)); const c26 = await inDm("c26"), del26 = await yes(c26.tok, "knowledge_delete", { name: "c-new" }), done26 = await callIt(c26.tok, "knowledge_delete", { name: "c-new" });
  chk("★ E26 «내 권한으로 읽기» 를 켠 1:1 에서도 똑같이 묻고 한 번 된다", c26.r.policy.identity.kind === "member" && said(del26.first) === "물음" && said(done26) === "됨" && !(await alive("c-new")), [c26.r.policy?.identity, del26.first.text.slice(0, 160), done26.text.slice(0, 200)]);
  await inW(W1, () => setPersonalUse(agentNo, "u1", false)); await doc("c-last", "마지막 글"); listen(async () => { throw new Error("이미 사람에게 물은 것이 있습니다. 하던 말을 마치고 답을 기다리세요."); });
  const c33 = await inDm("c33"), second = await callIt(c33.tok, "knowledge_delete", { name: "c-last" });
  chk("E33 앞서 물은 것이 있으면 기다리라고 답하고, 하지 않는다", said(second) === "안 됨" && /답을 기다리세요/.test(second.text) && (await alive("c-last")), second.text);
  await define(W1, { key: "liv", like_member: false }); const off6 = await inDm("c6b");
  chk("★ E6 «구성원과 같은 기본 도구» 를 끄면 이것도 없다", off6.r.ok && !off6.tools.some((t) => ASKS_FOR.includes(t)), off6.tools);
});
