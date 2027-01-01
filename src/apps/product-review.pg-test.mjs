// 승인 전에 지식을 노출하지 않고 실제로 공개된 판마다 한 번만 알린다.
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("product_review", async ({ W1, chk, sql, record, define, inW, own, scopes }) => {
  const here = fn => inW(W1, fn), q = (t, p) => sql(W1, t, p);
  const { parseAppManifest } = await import(D + "/apps/manifest.js");
  const { upsertKnowledge } = await import(D + "/v6/knowledge-store.js");
  const { proposeRevision } = await import(D + "/v6/knowledge-revision-store.js");
  const { knowledgeSetLifecycle } = await import(D + "/capabilities/knowledge/authoring.js");
  const { knowledgeRevisionReview } = await import(D + "/capabilities/knowledge/review.js");
  const manifest = parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/company-brain/lively-app.json", import.meta.url), "utf8")));
  await q(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
    VALUES ('company-brain',$1,$2,$3,'active','test','{"kind":"builtin"}',true)`,
    [manifest.version, manifest.title, JSON.stringify(manifest)]);
  const key = "reader";
  await define(W1, { key, name: "검토 담당", sponsor_member: "sp", charter_md: "승인된 문서를 살핀다.",
    routines: [{key:"read",title:"변경 점검",task_md:"승인한 문서를 확인한다.",enabled:true,cron:""}],
    requesters: [{kind:"all"}, {kind:"app", id:"company-brain"}] });
  const accepted = await here(() => record.call("agent_trigger_set", {surface:"web",member:"sp",asker:"sp"},
    { agent:key, trigger:"saved", revision:0, apply:true, reason:"문서가 공개되면 확인합니다.",
      patch:{app:"company-brain",kind:"event",name:"knowledge.saved",duty:"read",delay_seconds:600} }));
  chk("구독을 만들었다", accepted.status === "applied");
  await q("INSERT INTO category(key,name) VALUES ('review-docs','검토 문서') ON CONFLICT DO NOTHING");
  const user = {userId:"u1", scopes, projects:["*"]};
  const ctx = {actor:"u1", viewer:"u1", source:"web"};
  const create = name => here(() => upsertKnowledge({ name, category:"review-docs", type:"reference", lifecycle:"pending", title:"새 문서", body_md:"대기 중인 본문" },
    {...ctx, origin:{user}}));
  const activate = (name, source="web") => here(() => knowledgeSetLifecycle.handler({name, lifecycle:"active"}, user, {...ctx, source}));
  const signals = name => q(`SELECT signal FROM agent_event_queue
    WHERE signal->>'name'='knowledge.saved' AND signal->'fields'->>'knowledge_id'=$1`, [name]);
  const read = async name => (await q("SELECT title,body_md,version FROM knowledge WHERE name=$1", [name]))[0];
  const propose = async (name, text, mode="staged") => {
    const base = await read(name);
    return here(() => proposeRevision({name, base, mode, next:{body_md:text}, actor_kind:"ai"}));
  };
  const decide = (rev, decision="approve") => here(() => knowledgeRevisionReview.handler({id:Number(rev.id), decision}, user, ctx));
  const name = "pending-notice";
  await create(name);
  const denied = await activate(name, "mcp").then(() => 0, e => e.status);
  chk("검토 대기 문서와 자동 승인 거절은 구독자에게 알리지 않는다", denied === 403 && !(await signals(name)).length);
  await Promise.all([activate(name), activate(name)]);
  const first = await signals(name);
  chk("같은 문서의 공개를 동시에 두 번 승인해도 한 번만 알린다", first.length === 1 && !JSON.stringify(first).includes("본문"), first);
  const rev = await propose(name, "새로운 제안");
  chk("수정 제안 자체는 알리지 않는다", (await signals(name)).length === 1);
  const both = await Promise.allSettled([decide(rev), decide(rev)]);
  const doc = await read(name);
  chk("수정 제안의 동시 승인은 판과 알림을 한 번만 늘린다",
    both.filter(r => r.status === "fulfilled").length === 1 && doc.body_md === "새로운 제안" &&
    Number(doc.version) === Number(rev.base_version)+1 && (await signals(name)).length === 2,
    [both.map(r => r.status),doc.version,(await signals(name)).length]);
  const rejected = await propose(name, "반려할 수정");
  await decide(rejected, "reject");
  chk("반려한 수정은 적용하거나 알리지 않는다", (await read(name)).body_md === doc.body_md && (await signals(name)).length === 2);
  await decide(await propose(name, doc.body_md, "applied"));
  chk("이미 적용한 본문을 확인만 하면 다시 알리지 않는다", (await signals(name)).length === 2);
  const revertName="rollback-applied";
  await create(revertName);
  await activate(revertName);
  const base=await read(revertName);
  const live=await propose(revertName, "즉시 반영한 임시 수정", "applied");
  await here(()=>upsertKnowledge({name:revertName,body_md:"즉시 반영한 임시 수정"},{...ctx,origin:{user}}));
  const preRevert=await signals(revertName);
  const undo=await Promise.allSettled([decide(live,"reject"),decide(live,"reject")]);
  chk("이미 반영한 제안을 동시에 반려하면 원문으로 복구된 판을 한 번만 알린다",
    preRevert.length===2 && (await signals(revertName)).length===3 && (await read(revertName)).body_md===base.body_md &&
    undo.filter(r=>r.status==="fulfilled").length===1, [preRevert.length,(await signals(revertName)).length]);
  const locked = "members-only";
  await create(locked);
  await q("UPDATE knowledge SET visibility='members' WHERE name=$1", [locked]);
  await q("INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES($1,'member','u1') ON CONFLICT DO NOTHING", [locked]);
  await activate(locked);
  await decide(await propose(locked, "권한이 필요한 수정"));
  chk("승인해도 읽기 권한 없는 담당은 문서 이름을 받지 않는다", !(await signals(locked)).length);
  const retry = await propose(name, "완료 기록까지 성공해야 하는 제안");
  await own.query("ALTER TABLE knowledge_revision ADD CONSTRAINT review_test_failure CHECK(status <> 'approved') NOT VALID");
  let interrupted;
  try { interrupted = await decide(retry).then(() => false, () => true); }
  finally { await own.query("ALTER TABLE knowledge_revision DROP CONSTRAINT review_test_failure"); }
  const unchanged = await read(name);
  chk("승인 결과를 기록하지 못하면 문서와 배달 기록도 함께 되돌린다", interrupted && unchanged.body_md === doc.body_md &&
    unchanged.version === doc.version && (await signals(name)).length === 2 && !(await q("SELECT 1 FROM agent_event_outbox")).length);
  await decide(retry);
  chk("다시 승인하면 해당 판만 한 번 발행한다", Number((await read(name)).version)===Number(doc.version)+1 && (await signals(name)).length===3);
});
