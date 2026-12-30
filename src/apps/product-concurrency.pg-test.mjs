// 접수 중 자격을 조회하느라 이미 빌린 연결을 쥐고 다른 연결을 기다렸던 회귀를 재현한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("product_concurrency", async ({ W1, W2, chk, define, inW, itemsPool, record, sql }) => {
  const { publishAppEvent } = await import(D + "/agent-runtime/event-queue.js");
  const { storedKnowledgeEvent } = await import(D + "/apps/product-events.js");
  const { parseAppManifest } = await import(D + "/apps/manifest.js");
  const app = "company-brain", agent = "reviewer";
  const manifest = parseAppManifest(JSON.parse(readFileSync(
    new URL("../../apps/builtin/company-brain/lively-app.json", import.meta.url), "utf8")));
  await sql(W1, `INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
    VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true)`,
    [app, manifest.version, manifest.title, JSON.stringify(manifest)]);
  await define(W1, { key: agent, name: "검토 담당", sponsor_member: "sp", charter_md: "새 지식을 검토한다.",
    routines: [{ key: "review", title: "지식 검토", task_md: "변경 내용을 확인한다.", enabled: true, cron: "" }],
    requesters: [{ kind: "app", id: app }] });
  const rule = await inW(W1, () => record.call("agent_trigger_set", { surface: "web", member: "sp", asker: "sp" },
    { agent, trigger: "saved", revision: 0, apply: true, reason: "새 지식을 확인합니다.",
      patch: { app, kind: "event", name: "knowledge.saved", duty: "review", delay_seconds: 600 } }));
  assert.equal(rule.status, "applied");

  // 예약 발행은 접수만 한다. 실제 실행기나 외부 서비스는 깨우지 않는다.
  const send = event => inW(W1, () => publishAppEvent(app, event, { scheduled: true }));
  const max = itemsPool.options.max;
  const held = [];
  let stalled, timer, saturated = false;
  const release = () => { for (const client of held.splice(0)) client.release(); };
  const onAcquire = () => {
    if (itemsPool.totalCount === max && !itemsPool.idleCount && itemsPool.waitingCount) saturated = true;
    if (!stalled) timer.refresh();
  };

  // 서로 다른 현행 문서만 접수한다. 한 문서의 이전 판은 별도의 원문 변경 시험에서 확인한다.
  const names = Array.from({ length: 5 }, (_, i) => "concurrent-doc-" + (i+1));
  await sql(W1, "INSERT INTO knowledge(name,body_md) SELECT n,'시험 본문' FROM unnest($1::text[]) AS docs(n)", [names]);
  const lookup = name => inW(W1, () => storedKnowledgeEvent(itemsPool, name, 1));
  const records = await Promise.all(names.map(lookup));
  assert.ok(records.every(Boolean));
  // 나머지 연결을 다른 사용자가 쓰는 동안에도 각 접수가 연결 하나씩을 돌려 쓰며 끝나야 한다.
  const events = records.slice(0, 4);
  let receipts;
  try {
    for (let n = 1; n < max; n++) held.push(await itemsPool.connect());
    // 전체 시험 시간이 아니라 연결을 한 번도 빌리지 못한 시간만 잰다. 교착 시에도 모든 호출을 정리한다.
    timer = setTimeout(() => {
      stalled = { max, held: held.length, waiting: itemsPool.waitingCount, idle: itemsPool.idleCount };
      release();
    }, 10_000);
    itemsPool.on("acquire", onAcquire);
    receipts = await Promise.allSettled(events.map(send));
  } finally {
    clearTimeout(timer);
    itemsPool.off("acquire", onAcquire);
    release();
  }
  assert.equal(stalled, undefined, "접수가 연결을 쥔 채 다른 연결을 기다립니다.");
  chk("공유 풀 상한에서 여러 접수가 연결 하나를 나눠 쓴다", saturated);
  const ids = receipts.map(result => {
    if (result.status === "rejected") throw result.reason;
    assert.equal(result.value.replayed, false);
    assert.equal(result.value.ids.length, 1);
    return result.value.ids[0];
  });
  chk("서로 다른 지식은 모두 새 접수 번호를 받는다", new Set(ids).size === events.length);

  // 이제 풀 전체를 열고 같은 사건을 상한의 두 배만큼 한꺼번에 보낸다.
  const same = records[4];
  const copies = await Promise.all(Array.from({ length: 2 * max }, () => send(same)));
  const first = copies.filter(r => !r.replayed);
  assert.equal(first.length, 1);
  const [id] = first[0].ids;
  chk("같은 사건의 동시 발행은 하나만 접수하고 나머지는 같은 번호로 응답한다",
    !!id && !ids.includes(id) && copies.every(r => r.ids.length === 1 && r.ids[0] === id));

  const hidden = await send(await lookup("doc-u1"));
  chk("볼 수 없는 지식은 접수하지 않는다", !hidden.ids.length);
  const rows = await sql(W1, "SELECT id,state,run_id,agent_key FROM agent_event_queue");
  assert.deepEqual(rows.map(row => row.id).sort(), [...ids, id].sort());
  chk("승인된 사건만 대기하고 다른 웍스에는 접수하지 않는다",
    rows.every(row => row.state === "queued" && row.run_id === null && row.agent_key === agent) &&
    !(await sql(W2, "SELECT 1 FROM agent_event_queue")).length);
});
