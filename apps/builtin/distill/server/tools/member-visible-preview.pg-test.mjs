// 미리보기와 목록의 공개 범위. 표본을 고르거나 건수를 세기 전에 같은 권한을 적용한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { itemsPool } from "../../../../../dist/db/client.js";
import { loadBuiltinServers } from "../../../../../dist/apps/builtin-servers.js";
await loadBuiltinServers();
const server = new URL("../../../../../dist/builtin-apps/distill/server/", import.meta.url);
const { ingestDistillersCapabilities } = await import(new URL("tools/ingest-distillers.js", server));
const { classifiersCapabilities } = await import(new URL("tools/classifiers.js", server));
const { managersCapabilities } = await import(new URL("tools/managers.js", server));
const { upsertClassifier } = await import(new URL("store/classifiers.js", server));
const { upsertManager } = await import(new URL("store/managers.js", server));
const capabilities = [...ingestDistillersCapabilities, ...classifiersCapabilities, ...managersCapabilities];

const client = await itemsPool.connect();
const query = client.query.bind(client);
await query("BEGIN");
itemsPool.query = query;
after(async () => {
  delete itemsPool.query;
  try { await query("ROLLBACK"); } finally { client.release(); await itemsPool.end(); }
});

const tag = "preview-" + randomUUID();
const owner = tag + "-owner";
const reader = tag + "-reader";
const opened = tag + "-open";
const closed = tag + "-private";
const call = (name, input, userId = reader, viewer = userId) =>
  capabilities.find(c => c.name === name).handler(input, { userId, scopes: ["memory"] }, { actor: userId, viewer, source: "web" });

for (const id of [owner, reader]) {
  await query("INSERT INTO org_member(id, display_name, email) VALUES ($1,$1,$2)", [id, id+"@example.test"]);
}
for (const [name, visibility] of [[opened, "open"], [closed, "members"]]) {
  const fields = { container_name: name, author_name: tag, ts: name };
  const { rows: [source] } = await query(`
    INSERT INTO source(kind, title, body_md, fields, provenance, external_system, external_id, visibility, occurred_at, updated_at)
    VALUES ('slack_message',$1 || '-title','시험용 자료 본문입니다.',$2::jsonb,'observed',$3,$1,$4,now()-interval '3 hours',now()-interval '3 hours')
    RETURNING id`, [name, JSON.stringify(fields), tag, visibility]);
  await query(`
    INSERT INTO knowledge(name,title,body_md,provenance,lifecycle,visibility,external_system,updated_at)
    VALUES ($1,$1,'시험용 지식 본문입니다.','observed','active',$2,$3,now()+$4::interval)`,
    [name, visibility, tag, name === closed ? "1 minute" : "0 minutes"]);
  if (name === closed) {
    await query("INSERT INTO source_member(source_id, subject_kind, member_id) VALUES ($1,'member',$2)", [source.id, owner]);
    await query("INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ($1,'member',$2)", [name, owner]);
  }
}

test("공개 자료와 허용받은 자료만 채널 목록과 집계에 들어간다", async () => {
  const channels = async (user, viewer) => (await call("org_source_channels", { limit: 1000 }, user, viewer))
    .channels.filter(c => c.channel?.startsWith(tag)).map(c => [c.channel, c.total]).sort();
  assert.deepEqual(await channels(owner), [[opened, 1], [closed, 1]]);
  assert.deepEqual(await channels(reader), [[opened, 1]]);
  assert.deepEqual(await channels(owner, reader), [[opened, 1]]);
});

test("자료 미리보기는 실행 신원과 미리 보는 사람의 범위를 모두 지킨다", async () => {
  const draft = { include_channels: [opened, closed], priority: 10000, requester: owner };
  const preview = (user, requester) => call("org_distill_duty_preview", { draft: { ...draft, requester } }, user);
  const own = await preview(owner, owner);
  assert.deepEqual(own.sample.map(s => s.channel).sort(), [opened, closed]);
  assert.equal(own.backlog, 2);
  await assert.rejects(preview(reader, owner), e => e.status === 403);
  for (const requester of [reader, null]) {
    const result = await preview(reader, requester);
    assert.deepEqual(result.sample.map(s => s.channel), [opened]);
    assert.equal(result.backlog, 1);
    assert.equal(result.filter_impact.msgs, 1);
    assert.equal(result.prefilter.curve[0].passes, 1);
    assert.ok(!result.prompt.includes(closed + "-title"));
  }
});

test("카테고리 붙이기 표본과 남은 수, 검토한 수는 같은 범위를 쓴다", async () => {
  const lane = await upsertClassifier({ key: tag, enabled: true, priority: 10000, match_systems: [tag] }, owner, "test");
  const preview = user => call("org_distill_duty_category_preview", { key: tag, limit: 1 }, user);
  const own = await preview(owner);
  assert.equal(own.backlog, 2);
  assert.equal(own.sample[0].name, closed);
  const visible = await preview(reader);
  assert.equal(visible.backlog, 1);
  assert.equal(visible.sample[0].name, opened);
  await query("INSERT INTO org_classifier_seen(classifier_id,knowledge_name) VALUES ($1,$2)", [lane.id, closed]);
  assert.equal((await preview(owner)).reviewed, 1);
  assert.equal((await preview(reader)).reviewed, 0);
});

test("지식 쌍 중 한 쪽만 보여도 발견 목록에서 제외한 뒤 개수 제한을 적용한다", async () => {
  const manager = await upsertManager({ key: tag, kind: "contradiction", enabled: false }, owner, "test");
  for (const [kind, name, secondary, severity] of [
    ["mismatch", opened, "", "warn"], ["mismatch", closed, "", "high"], ["contradiction", opened, closed, "high"],
  ]) {
    await query(`INSERT INTO org_manager_finding(manager_id,kind,target_kind,target_ref,dedup_key,severity,summary)
      VALUES ($1,$2,'knowledge',$3,$4,$5,'시험')`, [manager.id, kind, name, secondary, severity]);
  }
  const rows = async (user, limit) => (await call("org_manager_findings", { manager_id: manager.id, limit }, user)).findings;
  assert.equal((await rows(owner)).length, 3);
  assert.deepEqual((await rows(reader)).map(r => r.target_title), [opened]);
  assert.deepEqual((await rows(reader, 1)).map(r => r.target_title), [opened]);

  // 지워진 문서는 실제 휴지통에서 볼 수 있는 공개 원본만 근거로 삼는다.
  const gone = tag+"-deleted", blocked = tag+"-restricted", purged = tag+"-purged", absent = tag+"-absent";
  for (const [name, visibility] of [[gone,"open"], [blocked,"members"], [purged,null], [closed,"open"]]) {
    await query("INSERT INTO org_content_audit(entity,entity_key,op,before) VALUES ('knowledge',$1,'delete',$2::jsonb)",
      [name,visibility ? JSON.stringify({name,visibility}) : null]);
  }
  for (const [a,b] of [[gone,opened],[opened,gone],[blocked,opened],[opened,blocked],[opened,purged],[absent,opened]]) {
    await query(`INSERT INTO org_manager_finding(manager_id,kind,target_kind,target_ref,dedup_key,severity,summary)
      VALUES ($1,'contradiction','knowledge',$2,$3,'note',$4)`, [manager.id,a,b,"이전 기록"]);
  }
  const pairs=async user=>(await rows(user)).filter(x=>x.summary==="이전 기록")
    .map(x=>[x.target_ref,x.dedup_key]).sort();
  assert.deepEqual(await pairs(reader),[[gone,opened],[opened,gone]].sort());
  assert.deepEqual(await pairs(owner),[[gone,opened],[opened,gone]].sort());
  assert.equal((await rows(reader)).some(x=>x.target_ref===closed || x.dedup_key===closed),false,
    "같은 이름의 새 비공개 원본이 있으면 옛 공개 기록이 노출 근거가 될 수 없다");
});
