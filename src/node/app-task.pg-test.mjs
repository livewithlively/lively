// 앱이 스스로 돌리는 작업의 행(#6128) — 실제 Postgres 에서 겹침 · 주인 · 이어받기 · 닫기를 본다.
//    npm run build && ITEMS_DATABASE_URL=... node src/node/app-task.pg-test.mjs
//
//  A1 새로 연다: 처음부터 running · central · 본문 없음        A2 같은 표식이 돌거나 기다리면 열지 않는다(다른 정기 작업의 표식도)
//  A3 여럿이 한꺼번에 열어도 하나만                             A4 내 것인가: 주인만 · 취소되거나 끝난 행은 아니다 · 물을 때마다 표시가 새로워진다
//  A5 사라진 행: 표시가 오래된 것만                             A6 이어받기: 오래된 것만 · 둘이 다투면 하나만 · 옛 주인은 멈춘다
//  A7 닫기: 성공은 판정 기록을 남기고 실패는 되돌린다 · 남의 것은 못 닫는다   A8 스케줄러 · 자리 세기 · 같은 폴더 판정 · 로그인 상태가 이 행을 보지 않는다
//  A9 옛 게이트웨이가 «노드를 잃었다» 고 보지 않는 값이다   A10 아무도 이어받지 않은 행은 여섯 시간 뒤 닫고 자료를 되돌린다
import assert from "node:assert/strict";
const DIST = new URL("../../dist", import.meta.url).href;
const { itemsPool, withTx } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
const T = await import(`${DIST}/node/app-task.js`);
const S = await import(`${DIST}/node/task-store.js`);
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };

const P = "cron:apptask-pg", ME = "apptask-pg-me";
const clean = async () => { await q(`DELETE FROM org_task WHERE requester_session LIKE $1`, [P + "%"]); await q(`DELETE FROM source WHERE kind='apptaskpg'`); };
const open = (m, owner, busyMarkers) => T.openAppTask({ requester: ME, marker: P + m, busyMarkers, label: "증류: 시험", owner });
const row = async (id) => (await q(`SELECT * FROM org_task WHERE id=$1`, [id]))[0];
const age = (id, sec) => q(`UPDATE org_task SET updated_at = now() - $2::int * interval '1 second' WHERE id=$1`, [id, sec]);
await clean();
try {
  const a = await open("#a", "p1"), ra = await row(a.id);
  assert.deepEqual([ra.status, ra.exec_profile, ra.harness, ra.node_id, ra.session_id, ra.task_dir, ra.prompt, ra.attempt, ra.max_attempts, ra.requester], ["running", "app", "app", "central", null, null, "증류: 시험", 1, 1, ME]);
  assert.ok(ra.started_at); ok("A1");

  assert.deepEqual(await open("#a", "p2"), { busy: a.id });
  assert.deepEqual(await open("#a2", "p2", [P + "#a"]), { busy: a.id });
  const [wait] = await q(`INSERT INTO org_task(requester, requester_session, prompt, status) VALUES ($1,$2,'p','queued') RETURNING id`, [ME, P + "#w"]);
  assert.deepEqual(await open("#w", "p1"), { busy: Number(wait.id) });
  assert.equal((await q(`SELECT count(*)::int AS n FROM org_task WHERE requester_session LIKE $1`, [P + "%"]))[0].n, 2); ok("A2");

  //  연결을 먼저 열어 둔다 — 안 그러면 첫 연결이 끝난 뒤에야 나머지가 붙어 겨루지 않는다.
  await Promise.all(Array.from({ length: 10 }, () => q(`SELECT pg_sleep(0.05)`)));
  for (let n = 0; n < 8; n++) {
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => open(`#race${n}`, `r${i}`)));
    assert.equal(many.filter((x) => "id" in x).length, 1, `${n}번째 판`);
  }
  ok("A3");

  await age(a.id, 50);
  assert.equal(await T.holdAppTask(a.id, "p2"), false);
  assert.ok(Date.now() - new Date((await row(a.id)).updated_at).getTime() > 40_000, "남의 물음은 표시를 새로 하지 않는다");
  assert.equal(await T.holdAppTask(a.id, "p1"), true);
  assert.ok(Date.now() - new Date((await row(a.id)).updated_at).getTime() < 10_000);
  await assert.rejects(withTx(async (c) => { assert.equal(await T.holdAppTask(a.id, "p1", c), true); throw new Error("되돌림"); }), /되돌림/);
  const c = await open("#cancel", "p1"); await S.markCanceled(c.id); assert.equal(await T.holdAppTask(c.id, "p1"), false); ok("A4");

  await age(a.id, 119); assert.deepEqual((await T.staleAppTasks()).filter((x) => x.id === a.id), []);
  await age(a.id, 121); assert.deepEqual((await T.staleAppTasks()).filter((x) => x.id === a.id), [{ id: a.id, marker: P + "#a", requester: ME }]); ok("A5");

  const won = await Promise.all(["n1", "n2", "n3"].map((o) => T.takeAppTask(a.id, o))); assert.equal(won.filter(Boolean).length, 1);
  const owner = ["n1", "n2", "n3"][won.indexOf(true)];
  assert.equal((await row(a.id)).attempt, 2); assert.equal(await T.holdAppTask(a.id, "p1"), false); assert.equal(await T.holdAppTask(a.id, owner), true);
  assert.equal(await T.takeAppTask(a.id, "n9"), false, "살아 있는 행은 못 받는다"); ok("A6");

  const src = []; for (const n of [1, 2]) src.push(Number((await q(`INSERT INTO source(kind, title, body_md) VALUES ('apptaskpg', $1, 'b') RETURNING id`, [`s${n}`]))[0].id));
  const f = await open("#fail", "p1"); await q(`INSERT INTO org_stranded_seen(source_id, task_id) VALUES ($1,$2),($3,$4)`, [src[0], a.id, src[1], f.id]);
  assert.equal(await T.closeAppTask(a.id, "p1", false, {}, "남의 것"), false); assert.equal((await row(a.id)).status, "running");
  assert.equal(await T.closeAppTask(a.id, owner, true, { credits: 3 }), true); assert.equal(await T.closeAppTask(f.id, "p1", false, {}, "까닭"), true);
  assert.deepEqual([(await row(a.id)).status, (await row(a.id)).result.credits, (await row(f.id)).status, (await row(f.id)).error], ["done", 3, "failed", "까닭"]);
  assert.deepEqual((await q(`SELECT source_id FROM org_stranded_seen WHERE source_id = ANY($1::int[])`, [src])).map((x) => Number(x.source_id)), [src[0]]);
  assert.equal(await T.closeAppTask(a.id, owner, false, {}, "이미 끝남"), false); assert.equal((await row(a.id)).status, "done"); ok("A7");

  const live = await open("#live", "p1"), mine = (l) => l.filter((x) => Number(x.id) === live.id).length;
  assert.equal(mine(await S.runningTasks()), 0); assert.equal(mine(await S.queuedTasks()), 0); assert.equal(mine(await S.workspaceTaskRows(wait.id)), 0);
  assert.equal(mine(await S.workspaceTaskRows(live.id)), 1, "그 행 자신을 물으면 나온다");
  const seats = async () => (await S.runningCountByNode()).get("central") ?? 0, n0 = await seats(); await S.markCanceled(live.id); assert.equal(await seats(), n0);
  await S.markCanceled(wait.id);
  const { lastSuccessAt } = await import(`${DIST}/org/credentials/headless-connect.js`);
  assert.equal((await row(a.id)).status, "done"); assert.equal(await lastSuccessAt(ME), null, "성공한 이 행을 로그인이 살아 있는 증거로 세지 않는다");
  await q(`INSERT INTO org_task(requester, requester_session, prompt, status, finished_at) VALUES ($1,$2,'p','done',now())`, [ME, P + "#real"]); assert.ok(await lastSuccessAt(ME), "진짜 작업은 센다"); ok("A8");

  assert.equal((await import(`${DIST}/node/task-scheduler.js`)).CENTRAL_NODE_ID, ra.node_id); ok("A9");

  const lost = await open("#lost", "p1"), young = await open("#young", "p1"); await q(`INSERT INTO org_stranded_seen(source_id, task_id) VALUES ($1,$2)`, [src[1], lost.id]);
  await age(lost.id, 6 * 3600 + 5); await age(young.id, 6 * 3600 - 60); await T.closeLostAppTasks();
  assert.deepEqual([(await row(lost.id)).status, (await row(young.id)).status], ["failed", "running"]); assert.match((await row(lost.id)).error, /이어받아/);
  assert.equal((await q(`SELECT 1 FROM org_stranded_seen WHERE source_id=$1`, [src[1]])).length, 0); ok("A10");

  const both = await T.openAppTask({ requester: ME, marker: P + "#both", label: "함께", owner: "p1", also: async (db, id) => { await db.query(`INSERT INTO org_stranded_seen(source_id, task_id) VALUES ($1,$2)`, [src[1], id]); } });
  assert.equal(Number((await q(`SELECT task_id FROM org_stranded_seen WHERE source_id=$1`, [src[1]]))[0].task_id), both.id);
  await assert.rejects(T.openAppTask({ requester: ME, marker: P + "#none", label: "안 남음", owner: "p1", also: async () => { throw new Error("앱의 기록이 안 써짐"); } }), /앱의 기록/);
  assert.equal((await q(`SELECT 1 FROM org_task WHERE requester_session=$1`, [P + "#none"])).length, 0); ok("A11");

  for (let n = 0; n < 10; n++) { await age(both.id, 121); assert.equal(await T.takeAppTask(both.id, `t${n}`), true, `${n + 1}번째`); }
  await age(both.id, 121); assert.equal(await T.takeAppTask(both.id, "t10"), false, "열 번 이어받고도 안 끝난 행은 더 넘기지 않는다"); await age(both.id, 6 * 3600 + 5); await T.closeLostAppTasks(); assert.equal((await row(both.id)).status, "failed"); ok("A12");

  //  닫는 문장이 행을 기다리는 동안 취소가 먼저 확정된다 — 기다리던 쪽이 취소를 덮으면 안 된다.
  const race = await open("#cancel-race", "p1"); let closing;
  await withTx(async (c) => { await c.query(`UPDATE org_task SET status='canceled' WHERE id=$1`, [race.id]); closing = T.closeAppTask(race.id, "p1", true, { credits: 1 }); await new Promise((r) => setTimeout(r, 150)); });
  assert.equal(await closing, false); assert.deepEqual([(await row(race.id)).status, (await row(race.id)).result], ["canceled", null]); ok("A13");
} finally { await clean(); }
console.log(`\n${pass} 통과`); process.exit(0);
