// #6933. 리브의 정리 지시는 대기열에 넣은 때가 아니라 리브가 받은 때부터 시작한 것이다. 받기 전에는 «곧 시작» 으로 두고 정리 잡도 쉬게 한다.
// 대화에 들어가지 못했으면 까닭을 남기고, 어느 경우에도 같은 지시를 두 번 넣지 않는다. 실제 정비 함수와 대기열 표를 쓰고, 배달자는 멈춰 둔 채 시험이 직접 «쳤다» 고 적는다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const ROOT = mkdtempSync(join(tmpdir(), "second-turn-receipt-"));
process.once("exit", () => rmSync(ROOT, { recursive: true, force: true }));
for (const d of ["shared", "box"]) mkdirSync(join(ROOT, d));
process.env.LIVELY_MEMBER_ISOLATION = "off";
process.env.TERMINAL_ROOT_SHARED = join(ROOT, "shared");
process.env.TERMINAL_ROOT_PERSONAL = join(ROOT, "box");
process.env.TMUX_BIN = join(ROOT, "tmux");
writeFileSync(process.env.TMUX_BIN, "#!/bin/sh\nexit 0\n", { mode: 0o700 });

const D = new URL("../../../dist", import.meta.url).href;
const [{ itemsPool }, { sweepLivSecondTurn }, { setupStatus, setupHoldsDistill }, { welcomeSetup }, { appendLivProfile, getLivProfile }, { sweepExecution }, { recordNotice }, { registerGatewayCapabilities }, { withTenant }, { PRIMARY_TENANT_ID, PRIMARY_SLUG }] = await Promise.all(
  ["/db/client.js", "/org/liv/second-turn-sweep.js", "/org/liv/setup-status.js", "/capabilities/delivery/welcome.js", "/org/store/members.js", "/agent-runtime/execution-watch.js", "/agent-runtime/session-ledger.js", "/sessions/gateway-capabilities.js", "/org/tenant-context.js", "/org/tenancy/registry.js"].map((f) => import(D + f)));
// 옮기는 중인 대화의 글은 배달자가 건드리지 않는다.
registerGatewayCapabilities({ trackedSession: { at: async () => "moving", movedTo: async () => null, leaving: async () => [], lost: async () => {}, deliver: async () => {} } });
const P = "second-turn-" + process.pid, sql = async (s, a = []) => (await itemsPool.query(s, a)).rows;
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const clean = async () => {
  await sql("DELETE FROM session_run WHERE owner LIKE $1", [P + "%"]);
  await sql("DELETE FROM org_session_outbox WHERE session_id LIKE $1", [`box-${P}%`]);
  for (const t of ["session_entry", "org_session_state"]) await sql(`DELETE FROM ${t} WHERE owner LIKE $1`, [P + "%"]);
  await sql("DELETE FROM org_member WHERE id LIKE $1", [P + "%"]);
};
let n = 0;
/** 처음 설정에서 파일을 올린 사람과 쉬고 있는 리브 대화. */
async function person(o = {}) {
  const me = `${P}-${++n}`, id = `box-${me}`;
  await sql("INSERT INTO org_member(id,display_name,state,kind) VALUES ($1,$1,'active','human')", [me]);
  await sql(`INSERT INTO org_session_state(id,owner,harness,label,root_key,subpath,created,incognito,flags) VALUES ($1,$2,'claude','리브','personal','liv',$3,$4,'{"--model":"opus","--effort":"high"}')`,
    [id, me, Math.floor(Date.now() / 1000) - 3600, !!o.incognito]);
  await sql("INSERT INTO session_entry(session_id,owner,source,purpose) VALUES ($1,$2,'web','conversation')", [id, me]);
  await appendLivProfile(me, { welcome: { done_at: ago(30), session_id: id, flow: "files", upload_started_at: ago(30), upload_done_at: ago(29), ...o.welcome } });
  const at = {
    me, id,
    welcome: async () => (await getLivProfile(me)).welcome,
    phase: async () => setupStatus({ welcome: await at.welcome(), backlog: null, credentialBlocked: false })?.phase,
    holds: async () => setupHoldsDistill(await at.welcome(), Date.now()),
    queue: () => sql("SELECT status FROM org_session_outbox WHERE session_id=$1 AND kind='prompt'", [id]),
    text: async () => (await sql("SELECT text FROM org_session_outbox WHERE session_id=$1 AND kind='prompt'", [id]))[0].text,
    typed: (status = "sent") => sql("UPDATE org_session_outbox SET status=$2,updated_at=now() WHERE session_id=$1", [id, status]),
    age: async (minutes) => {
      await sql("UPDATE session_run SET updated_at=now()-make_interval(mins=>$2) WHERE session_id=$1 AND ended_at IS NULL", [id, minutes]);
      await sql("UPDATE org_session_outbox SET updated_at=now()-make_interval(mins=>$2) WHERE session_id=$1", [id, minutes]);
    },
    runs: () => sql("SELECT source,state,settings->>'delivery' AS delivery FROM session_run WHERE session_id=$1", [id]),
  };
  return at;
}
// 정리 지시를 넣기 전에 기본 카테고리 묶음이 생긴다. 같은 데이터베이스를 이어 쓰는 다음 시험에 남기지 않는다.
const groups = (await sql("SELECT key FROM category_group")).map((g) => g.key);
const dropGroups = async () => {
  await sql("UPDATE category SET group_key=NULL WHERE NOT group_key = ANY($1)", [groups]);
  await sql("DELETE FROM category_group WHERE NOT key = ANY($1)", [groups]);
};
let failed = 0;
const test = async (name, f) => { try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };
try { await withTenant({ id: PRIMARY_TENANT_ID, slug: PRIMARY_SLUG }, async () => {
  await clean();
  await test("대기열에 넣은 것만으로 시작했다고 하지 않고, 리브가 받으면 시작한 것이 된다", async () => {
    const x = await person();
    assert.equal((await sweepLivSecondTurn()).fired, 1);
    const w = await x.welcome();
    assert.ok(w.distill_at, "넣은 때를 남긴다"); assert.match(w.distill_sent.run, /^s\d+$/); assert.ok(w.distill_sent.outbox > 0);
    assert.deepEqual(await x.runs(), [{ source: "collect", state: "running", delivery: "accepted" }]);
    assert.equal(await x.phase(), "waiting"); assert.equal(await x.holds(), true, "리브가 받기 전에 올린 파일을 먼저 정리하면 안 된다");
    assert.equal((await welcomeSetup(x.me, w)).phase, "waiting");
    assert.deepEqual(await sweepLivSecondTurn(), { fired: 0, waited: 1, gaveUp: 0, failed: 0 });
    assert.equal((await x.queue()).length, 1, "두 번 넣지 않는다");
    await x.typed();
    const { heardOwn } = await import(D + "/agent-runtime/dispatched-turn.js");
    assert.equal(await heardOwn(x.id, x.me, (await x.text()).replace(/\s+/g, " ").slice(0, 600), { event: "input-1", harness: "claude", cut: async () => false }), "collect");
    await recordNotice(x.id, async () => {});
    await sweepLivSecondTurn();
    const heard = await x.welcome();
    assert.equal(heard.distill_sent, null); assert.equal(heard.distill_at, w.distill_at); assert.equal(heard.distill_gave_up_at ?? null, null);
    assert.equal(await x.phase(), "working"); assert.equal(await x.holds(), false);
    assert.deepEqual(await sweepLivSecondTurn(), { fired: 0, waited: 0, gaveUp: 0, failed: 0 });
    assert.equal((await x.queue()).length, 1);
  });
  await test("대기열에서 지웠거나 보내지 못했으면 시작하지 못한 것으로 남기고 다시 넣지 않는다", async () => {
    for (const lose of [(x) => sql("DELETE FROM org_session_outbox WHERE session_id=$1", [x.id]), (x) => x.typed("failed")]) {
      const x = await person(); await sweepLivSecondTurn(); await lose(x);
      const left = (await x.queue()).length;
      assert.equal((await sweepLivSecondTurn()).gaveUp, 1);
      const w = await x.welcome();
      assert.deepEqual([w.distill_sent, w.distill_note], [null, "not-delivered"]); assert.ok(w.distill_gave_up_at);
      assert.equal(await x.phase(), "stopped"); assert.equal(await x.holds(), false);
      await sweepLivSecondTurn(); assert.equal((await x.queue()).length, left);
    }
  });
  await test("쳤는데 받았다는 보고가 없으면 정한 시간까지 기다렸다가 확인하지 못했다고 남긴다", async () => {
    const x = await person(); await sweepLivSecondTurn(); await x.typed();
    assert.equal((await sweepLivSecondTurn()).waited, 1); assert.equal(await x.phase(), "waiting");
    await x.age(11); await sweepExecution(); await sweepLivSecondTurn();
    const w = await x.welcome();
    assert.deepEqual([w.distill_sent, w.distill_note, w.distill_gave_up_at ?? null], [null, "unconfirmed", null]);
    assert.equal((await x.queue()).length, 1);
  });
  await test("실행을 기록하지 않는 대화는 대기열로 확인하고, 앞판이 넣은 지시는 그대로 넣은 것으로 읽는다", async () => {
    const quiet = await person({ incognito: true }), old = await person({ welcome: { distill_at: ago(1) } });
    assert.equal((await sweepLivSecondTurn()).fired, 1);
    assert.deepEqual(await quiet.runs(), []); assert.equal((await quiet.welcome()).distill_sent.run, null); assert.equal(await quiet.phase(), "waiting");
    await quiet.typed("delivered"); await sweepLivSecondTurn();
    assert.equal((await quiet.welcome()).distill_sent, null); assert.equal(await quiet.phase(), "working");
    assert.deepEqual(await old.queue(), []); assert.equal(await old.phase(), "working"); assert.equal(await old.holds(), false);
  });
}); } finally { await clean().catch(() => {}); await dropGroups(); }
console.log(failed ? `${failed}건 실패` : "모두 통과");
process.exit(failed ? 1 : 0);
