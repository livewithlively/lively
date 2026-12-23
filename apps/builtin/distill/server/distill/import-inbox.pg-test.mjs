// 쿼리가 선택한 실제 행으로 대화 묶음과 메일함 경계를 검사한다. 가짜 자료는 한 트랜잭션에서 되돌린다.
import assert from "node:assert/strict";

const DIST = new URL("../../../../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { sourceKindOf } = await import(`${DIST}/v6/mirror/mirror-source.js`);
const { loadBuiltinServers } = await import(`${DIST}/apps/builtin-servers.js`);
await loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const APP = `${DIST}/builtin-apps/distill/server`;
const { mailLaneForRun } = await import(`${APP}/jobs/distill.js`);
const { buildInboxQuery } = await import(`${APP}/distill/distiller.js`);
const { importDraft } = await import(`${APP}/distill/import-presets.js`);

const db = await itemsPool.connect();
const owner = "__import_a__";
const other = "__import_b__";
const prefix = "import-" + process.pid;
try {
  await db.query("BEGIN");
  const mailboxes = new Map();
  const add = async (system, instance, id, parent, channel, fields, who, day) => {
    const { rows } = await db.query(
      `INSERT INTO source(kind,title,body_md,fields,provenance,external_system,external_instance,external_id,parent_external_id,visibility,occurred_at)
       VALUES ($1,'시험','본문',$2,'observed',$3,$4,$5,$6,'members',$7) RETURNING id`,
      [sourceKindOf(system), JSON.stringify({ container_name: channel, ...fields }), system, "default", prefix + id, parent ? prefix + parent : null, "2099-01-0" + day]);
    if (system === "gmail" || system === "outlook") {
      const ref = prefix + system + instance + "@example.invalid";
      if (!mailboxes.has(ref)) {
        const unit = await db.query(
          `INSERT INTO collect_unit(app,instance,ref,kind,route,state)
           VALUES($1,'default',$2,'mailbox','member_ai','active') RETURNING id`, [system, ref]);
        mailboxes.set(ref, unit.rows[0].id);
      }
      await db.query("INSERT INTO collect_unit_source(unit_id,source_id,audience) VALUES($1,$2,true)", [mailboxes.get(ref), rows[0].id]);
    }
    await db.query("INSERT INTO source_member(source_id,subject_kind,member_id) VALUES ($1,'member',$2)", [rows[0].id, who]);
  };
  const batch = async (system, viewer) => {
    const rule = { ...importDraft(system, "collector"), enabled: true, id: -77 };
    const picked = mailLaneForRun(rule, viewer);
    if (["gmail", "outlook"].includes(system)) {
      assert.equal(picked.requester, viewer);
      assert.equal(mailLaneForRun({ ...rule, requester: other }, owner).requester, other);
      assert.equal(mailLaneForRun(rule), rule, "세션 주입에서는 상속하지 않는다");
    } else assert.equal(picked, rule);
    const { sql, values } = buildInboxQuery(picked, [rule], 1, picked.requester ?? viewer);
    return (await db.query(sql, values)).rows;
  };
  for (const app of ["gmail", "outlook"]) {
    const f = app === "gmail" ? { threadId: "same" } : { thread_ts: "same", conversationId: "same" };
    await add(app, "a", "first", null, "받은편지함", f, owner, 1);
    await add(app, "a", "reply", "first", "보낸편지함", f, owner, 4);
    await add(app, "b", "unrelated", null, "보낸편지함", f, owner, 2);
    await add(app, "c", "private", null, "받은편지함", f, other, 5);
    const rows = await batch(app, owner);
    assert.equal(rows.length, 2, app);
    assert.deepEqual(rows.map(r => r.fields.container_name), ["받은편지함", "보낸편지함"]);
    assert.equal((await batch(app, other)).length, 1);
    console.log("ok", app, "다른 라벨의 회신 포함, 다른 메일함과 다른 사람의 비공개 원문 제외");
  }
  for (const app of ["github", "gitlab", "linear", "figma"]) {
    await db.query("SAVEPOINT one_app");
    await add(app, "a", "repo#1", null, "팀", {}, owner, 1);
    await add(app, "a", "repo!1", null, "팀", {}, owner, 2);
    await add(app, "a", "repo#1:c2", "repo#1", "팀", {}, owner, 4);
    const rows = await batch(app, owner);
    assert.deepEqual(rows.map(r => r.parent_external_id), [null, prefix + "repo#1"], app);
    console.log("ok", app, "원글과 답글을 한 배치로 선택");
    await db.query("ROLLBACK TO one_app");
  }
} finally {
  await db.query("ROLLBACK");
  db.release();
  await itemsPool.end();
}
