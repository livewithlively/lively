// #7052 리더 역할은 기본 대화 담당과 별개다. 검토는 입력한 한 대상의 독립 업무만 다룬다.
// 읽기와 감사는 한 트랜잭션이며 원문에는 쓰지 않는다. 조언을 업무 지시나 전달 완료로 처리하지 않는다.
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { effectiveScopes, memberGrants, permits } from "../../auth/permissions.js";
import { getMember } from "../../org/store/members.js";
import { findMemories, memoryDenied, memoryMissing, memoryView, type MemoryDocument } from "../knowledge-memory.js";
import type { MemoryScope } from "./memory-scope.js";

interface Agent { id: string; key: string; name: string; member_id: string | null }
interface Policy { leader_id: string; target_ids: string[] | null; version: number }
type Setting = { leader: string; targets: string[] | null; version: number };
export interface ReviewRequest {
  target: string; purpose: string; name?: string; offset?: number;
  feedback?: { version: number; observation: string; suggestion: string; recheck: string };
}
export interface FeedbackReply { feedback_id: number; state: "accept" | "hold" | "disagree"; reason: string }

async function policy(db: Db, lock = false) {
  const row = (await db.query(`SELECT leader_id,target_ids,version FROM agent_memory_leadership
    WHERE key='leader' ${lock ? "FOR UPDATE" : ""}`)).rows[0] as Policy | undefined;
  const agents = (await db.query(`SELECT id,key,name,member_id FROM agent
    WHERE stage NOT IN ('paused','retired') ORDER BY name,id`)).rows as Agent[];
  const leader = agents.find(a => row ? a.id === row.leader_id : a.key === "liv");
  const targets = row?.target_ids ?? null;
  return { agents, leader, targets, version: row?.version ?? 0 };
}

export async function leaderSettings(db: Db = itemsPool) {
  const { agents, leader, targets, version } = await policy(db);
  return { version, leader: leader?.key ?? null,
    targets: targets === null ? null : agents.filter(a => targets.includes(a.id)).map(a => a.key),
    agents: agents.map(({ key, name }) => ({ key, name })) };
}

export async function setLeaderSettings(member: string, setting: Setting) {
  return withTx(async db => {
    const { agents, version } = await policy(db, true);
    if (setting.version !== version) throw new HttpError(409, "리더 설정이 바뀌었습니다. 다시 확인하세요.");
    const leader = agents.find(a => a.key === setting.leader);
    const targets = setting.targets === null ? null : agents.filter(a => setting.targets!.includes(a.key));
    if (!leader || (targets && (targets.length !== setting.targets!.length || targets.includes(leader)))) {
      throw new HttpError(400, "활동 중인 리더와 자신을 제외한 검토 대상을 선택하세요.");
    }
    const row = await db.query(`INSERT INTO agent_memory_leadership (key,leader_id,target_ids,version,updated_by)
      VALUES ('leader',$1,$2,1,$3)
      ON CONFLICT (tenant_id,key) DO UPDATE SET leader_id=$1,target_ids=$2,
        version=agent_memory_leadership.version+1,updated_by=$3,updated_at=now()
      WHERE agent_memory_leadership.version=$4`, [leader.id, targets?.map(t => t.id) ?? null, member, version]);
    if (!row.rowCount) throw new HttpError(409, "리더 설정이 바뀌었습니다. 다시 확인하세요.");
    await db.query(`INSERT INTO agent_memory_review (kind,actor,agent_id,purpose,detail)
      VALUES ('policy',$1,$2,'리더와 검토 대상 설정',$3::jsonb)`, [member, leader.id, JSON.stringify(setting)]);
    return leaderSettings(db);
  });
}

async function verifyRun(db: Db, scope: MemoryScope) {
  if (!scope.run || scope.personal) throw memoryDenied();
  const live = await db.query(`SELECT r.run_id,r.requester->>'trigger' AS trigger,r.requester_member,a.sponsor_member
    FROM agent_run_policy r JOIN agent a ON a.id=r.agent_id
    WHERE r.run_id=$1 AND r.closed_at IS NULL AND r.agent_id=$2 AND r.identity_member=$3
      AND r.identity_kind='agent' AND r.mode='autonomous' AND r.private_owner IS NULL
      AND r.audience=r.output AND r.output->>'placeKey'='lively:work:' || a.key
      AND r.output->>'hasExternal'='false' AND r.output->>'scope'='group'
      AND a.member_id=$3 AND a.stage NOT IN ('paused','retired') FOR SHARE OF r,a`,
    [scope.run, scope.id, scope.member]);
  if (!live.rowCount) throw memoryDenied();
  const row = live.rows[0];
  if (scope.review && row.trigger === "manual") {
    const member = row.requester_member && await getMember(row.requester_member);
    if (!member || member.state !== "active" || member.kind !== "human") throw memoryDenied();
    if (member.id !== row.sponsor_member && !permits({ grants: memberGrants(member), scopes: effectiveScopes(member) },
      "admin", { perm: "admin", level: "write" })) throw memoryDenied();
  }
}

async function feedbackRows(db: Db, target: number, docs: MemoryDocument[], leaderId?: number) {
  if (!docs.length) return [];
  return (await db.query(`SELECT f.id,m.name AS memory,f.memory_version,a.key AS leader,
      f.purpose,f.detail AS feedback,f.created_at,r.detail AS reply,r.created_at AS replied_at
    FROM agent_memory_review f JOIN knowledge_agent_memory m ON m.id=f.memory_id AND m.owner_agent=f.target_id
    JOIN agent a ON a.id=f.agent_id
    LEFT JOIN LATERAL (SELECT detail,created_at FROM agent_memory_review
      WHERE parent_id=f.id AND kind='reply' ORDER BY id DESC LIMIT 1) r ON true
    WHERE f.kind='feedback' AND f.target_id=$1 AND f.memory_id=ANY($2::bigint[])
      AND ($3::bigint IS NULL OR f.agent_id=$3) ORDER BY f.id DESC LIMIT 100`,
    [target, docs.map(d => d.id), leaderId ?? null])).rows;
}

export async function reviewMemory(scope: MemoryScope, input: ReviewRequest) {
  if (!scope.review || input.target === scope.key) throw memoryDenied();
  return withTx(async db => {
    await verifyRun(db, scope);
    const { agents, leader, targets } = await policy(db, true);
    const target = agents.find(a => a.key === input.target);
    if (!target?.member_id || !leader || leader.member_id !== scope.member || Number(leader.id) !== scope.id
        || (targets !== null && !targets.includes(target.id))) throw memoryDenied();
    const reader = { ...scope, id: Number(target.id), key: target.key, member: target.member_id, review: false };
    const { rows, total } = await findMemories(reader, { name: input.name, limit: 25, offset: input.offset }, db, scope.member);
    if (input.name && !rows.length) throw memoryMissing();
    const doc = input.name ? rows[0] : undefined;
    const { feedback } = input;
    if (feedback && (!doc || doc.version !== feedback.version)) throw new HttpError(409, "검토할 기억의 최신 버전을 지정하세요.");
    // 근거는 방금 검토한 판을 만든 실행이다. 입력으로 남의 실행 번호를 넣을 수 없다.
    const evidence = feedback && doc ? (await db.query(`SELECT run_id FROM agent_memory_review
      WHERE kind='save' AND agent_id=$1 AND memory_id=$2 AND memory_version=$3 ORDER BY id DESC LIMIT 1`,
      [target.id, doc.id, doc.version])).rows[0] : null;
    const detail = feedback ? { ...feedback, evidence_run_id: evidence?.run_id ?? null }
      : { documents: rows.map(d => ({ id: d.id, version: d.version })) };
    const audit = (await db.query(`INSERT INTO agent_memory_review
        (kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`,
      [feedback ? "feedback" : "review", scope.member, scope.requester, scope.id, target.id, scope.run, input.purpose,
        doc?.id ?? null, doc?.version ?? null, JSON.stringify(detail)])).rows[0];
    return { review_id: Number(audit.id), target: target.key, entries: rows.map(d => memoryView(d, !doc)),
      has_more: (input.offset ?? 0) + rows.length < total, feedback: await feedbackRows(db, reader.id, rows, scope.id) };
  });
}

export async function memoryFeedback(scope: MemoryScope, reply?: FeedbackReply) {
  return withTx(async db => {
    await verifyRun(db, scope);
    const { rows: visible } = await findMemories(scope, { feedback: reply?.feedback_id ?? true, limit: 100 }, db);
    if (reply) {
      if (visible.length !== 1) throw memoryMissing();
      await db.query(`INSERT INTO agent_memory_review
        (kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,parent_id,detail)
        VALUES ('reply',$1,$2,$3,$3,$4,'리더 의견에 대한 답변',$5,$6,$7,$8::jsonb)`,
        [scope.member, scope.requester, scope.id, scope.run, visible[0].id, visible[0].version, reply.feedback_id, JSON.stringify(reply)]);
    }
    return { feedback: await feedbackRows(db, scope.id, visible) };
  });
}
