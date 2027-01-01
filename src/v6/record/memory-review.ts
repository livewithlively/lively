// #7052 리더를 따로 정하지 않으면 웍스의 기본 담당이 맡는다. 정한 리더는 기본 담당을 바꿔도 그대로다. 검토는 입력한 한 대상의 독립 업무만 다룬다.
// 읽기와 감사는 한 트랜잭션이며 원문에는 쓰지 않는다. 조언을 업무 지시나 전달 완료로 처리하지 않는다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { effectiveScopes, memberGrants, permits } from "../../auth/permissions.js";
import { getMember } from "../../org/store/members.js";
import { feedbackDocumentWhere, findMemories, memoryDenied, memoryMissing, memoryView, readerDocumentWhere, type MemoryDocument } from "../knowledge-memory.js";
import { memoryTable, type MemoryScope } from "./memory-scope.js";
import { effectiveRequesters, personMayRequest } from "./agent-spec.js";
import { teamsOfMember } from "./agent-run.js";
import { mayPin } from "./guidance-memory.js";
import { needColumn } from "../../db/column-ready.js";
import { isDeepStrictEqual } from "node:util";

interface Agent { id: string; key: string; name: string; member_id: string | null; sponsor_member: string; requesters: unknown }
interface Policy { leader_id: string; target_ids: string[] | null; version: number; open_results: boolean | null }
/** 리더가 업무 결과를 읽는 범위. sponsor 는 리더와 책임자가 같은 담당만, targets 는 검토 대상 전체다. */
export type ResultScope = "sponsor" | "targets";
type Setting = { leader: string; targets: string[] | null; version: number; results?: ResultScope };
export interface ReviewRequest {
  target: string; purpose: string; name?: string; offset?: number; feedback_before_id?: number;
  feedback?: { version: number; observation: string; suggestion: string; recheck: string };
  follow_up?: { feedback_id:number; evidence_run_id:string; state:"improved"|"unchanged"|"regressed"; observation:string };
}
export interface FeedbackReply { feedback_id: number; state: "accept" | "hold" | "disagree"; reason: string }

async function policy(db: Db, lock = false) {
  // results_leader_id 는 뒤에 더한 칸이다. 배포 중이라 아직 없으면 좁은 기본값으로 읽는다. 허용을 받은 리더가 지금 리더일 때만 열린다.
  const row = (await db.query(`SELECT leader_id,target_ids,version,(to_jsonb(l)->>'results_leader_id')::bigint=leader_id AS open_results
    FROM agent_memory_leadership l WHERE key='leader' ${lock ? "FOR UPDATE" : ""}`)).rows[0] as Policy | undefined;
  const agents = (await db.query(`SELECT id,key,name,member_id,sponsor_member,requesters FROM agent
    WHERE stage NOT IN ('paused','retired') ORDER BY name,id`)).rows as Agent[];
  // 기본 담당의 key 는 웍스마다 다르다(liv · liv-default · team-agent). 이름이 아니라 기본 담당 표시로 찾는다.
  const leaderId = row?.leader_id ?? (await db.query("SELECT agent_id FROM agent_default WHERE id=1")).rows[0]?.agent_id;
  const leader = agents.find(a => String(a.id) === String(leaderId));
  const targets = row?.target_ids ?? null;
  return { agents, leader, targets, version: row?.version ?? 0, openResults: row?.open_results === true };
}

export async function leaderSettings(db: Db = itemsPool) {
  const { agents, leader, targets, version, openResults } = await policy(db);
  return { version, leader: leader?.key ?? null, results: (openResults ? "targets" : "sponsor") as ResultScope,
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
    await needColumn("agent_memory_leadership", "results_leader_id", db);
    // 결과 범위를 적지 않은 저장은 정해 둔 값을 바꾸지 않는다. 리더가 바뀌면 그 허용을 지운다. 다시 돌아와도 되살아나지 않는다.
    const row = await dataStores.agents(db).query(`INSERT INTO agent_memory_leadership AS l (key,leader_id,target_ids,version,updated_by,results_leader_id)
      VALUES ('leader',$1,$2,1,$3,CASE WHEN $5='targets' THEN $1::bigint END)
      ON CONFLICT (tenant_id,key) DO UPDATE SET leader_id=$1,target_ids=$2,
        results_leader_id=CASE WHEN $5='targets' OR ($5 IS NULL AND l.leader_id=$1 AND l.results_leader_id=$1) THEN $1::bigint END,
        version=l.version+1,updated_by=$3,updated_at=now()
      WHERE l.version=$4`, [leader.id, targets?.map(t => t.id) ?? null, member, version, setting.results ?? null]);
    if (!row.rowCount) throw new HttpError(409, "리더 설정이 바뀌었습니다. 다시 확인하세요.");
    await dataStores.agents(db).query(`INSERT INTO agent_memory_review (kind,actor,agent_id,purpose,detail)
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

// 검토자가 바뀌어도 과거 의견은 그 의견을 쓴 신원으로 확인한다. 읽기와 답변이 같은 조건을 쓴다.
const feedbackFrom = async (db: Db): Promise<string> => `FROM agent_memory_review f
    JOIN ${await memoryTable(db)} m ON m.id=f.memory_id AND m.owner_agent=f.target_id
    JOIN agent a ON a.id=f.agent_id AND a.member_id=f.actor AND a.stage NOT IN ('paused','retired')`;
const feedbackWhere = `f.kind='feedback' AND f.target_id=$1 AND ${feedbackDocumentWhere}`;
const feedbackPageSize = 100;
const verified = `LEFT JOIN LATERAL (SELECT checkup.parent_id,checkup.detail,checkup.created_at FROM agent_memory_review checkup
  WHERE checkup.kind='review' AND checkup.parent_id=f.id AND checkup.target_id=f.target_id AND checkup.agent_id=f.agent_id
    AND checkup.detail ? 'evidence_run_id' AND NOT EXISTS (SELECT 1 FROM agent_memory_review later
      WHERE later.parent_id=f.id AND later.agent_id=f.target_id AND later.kind='reply' AND later.id>checkup.id)
  ORDER BY checkup.id DESC LIMIT 1) v ON true`;
// 업무가 지정된 교훈은 답변 뒤 같은 업무의 완료만 근거로 인정한다.
// 개인 자료를 읽었거나, 바깥 사람이 보거나, 답을 볼 사람이 업무 자리보다 좁은 실행은 고르지 않는다.
// 과거의 수동 기록처럼 시작 업무가 없는 기억은 종전과 같은 비공개 독립 업무만 후보가 된다.
const followingRun = `SELECT p.run_id FROM agent_run_policy p JOIN org_agent_run r ON p.run_id='r'||r.id::text
  WHERE p.agent_id=f.target_id AND p.mode='autonomous' AND p.identity_kind='agent'
    AND p.private_owner IS NULL AND p.audience=p.output AND p.output->>'scope'='group'
    AND p.output->>'placeKey'='lively:work:'||(SELECT key FROM agent WHERE id=f.target_id)
    AND p.output->>'hasExternal'='false' AND p.requester->>'appId' IS NULL
    AND r.state='done' AND r.ended_at IS NOT NULL AND r.visible_to=r.audience AND r.work->>'agentKey'=(SELECT key FROM agent WHERE id=f.target_id)
    AND r.created_at>f.created_at AND r.created_at>(SELECT max(reply.created_at) FROM agent_memory_review reply
      WHERE reply.kind='reply' AND reply.parent_id=f.id AND reply.agent_id=f.target_id)
    AND NOT EXISTS (SELECT 1 FROM org_agent_run basis
      WHERE basis.id=substring(f.detail->>'evidence_run_id' FROM '^r([0-9]{1,18})$')::bigint
        AND basis.work->>'routine' IS NOT NULL
        AND (basis.work->>'agentKey' IS DISTINCT FROM r.work->>'agentKey'
          OR basis.work->>'routine' IS DISTINCT FROM r.work->>'routine'))`;

async function feedbackRows(db: Db, reader: MemoryScope, before?: number, view: {
  /** 리더 한 명이 이 기억들에 남긴 의견만 */ review?: { docs: MemoryDocument[]; leaderId: number };
  /** 화면에서 보는 사람. 그 사람도 근거 자료를 볼 수 있는 의견만 준다. */ person?: string; size?: number;
} = {}) {
  const { review, person, size = feedbackPageSize } = view;
  // 기억을 먼저 100개로 자르면 그 밖의 기억에 달린 의견이 사라진다. 의견 번호로 한 번만 나눈다.
  const { rows } = await db.query(`SELECT f.id,m.name AS memory,f.memory_version,a.key AS leader,${person ? "m.title AS memory_title,a.name AS leader_name," : ""}
      f.purpose,f.detail AS feedback,f.created_at,r.detail AS reply,r.created_at AS replied_at,
      v.detail AS follow_up,v.created_at AS verified_at, (${followingRun} ORDER BY r.ended_at DESC LIMIT 1) AS next_run_id
    ${await feedbackFrom(db)}
    LEFT JOIN LATERAL (SELECT detail,created_at FROM agent_memory_review
      WHERE parent_id=f.id AND kind='reply' AND target_id=f.target_id ORDER BY id DESC LIMIT 1) r ON true
    ${verified}
    WHERE ${feedbackWhere}
      AND ($4::bigint IS NULL OR f.id<$4)
      AND ($5::bigint IS NULL OR (f.agent_id=$5 AND f.memory_id=ANY($6::bigint[])))
      ${person ? `AND ${readerDocumentWhere(8)}` : ""}
    ORDER BY f.id DESC LIMIT $7`,
    [reader.id, reader.personal, reader.member, before ?? null, review?.leaderId ?? null,
      review?.docs.map(d => d.id) ?? null, size+1, ...(person ? [person] : [])]);
  const feedback=rows.slice(0,size).map(row => ({...row,id:Number(row.id)}));
  return { feedback, next_feedback_before_id: rows.length > size ? feedback[size-1]!.id : null };
}

const CUT = 4000;
const CLOSED = "대상의 책임자가 리더의 책임자와 달라 업무 결과가 닫혀 있다. 재확인을 남기지 말고 마지막 답에 재확인하지 못한 수를 적는다. "
  + "관리자가 「공통 설정」의 «기억 검토»에서 업무 결과를 열 수 있다.";
/** 재확인할 실행이 낸 결과. 어느 실행인지는 followingRun 이 고른다. 읽을 수 없으면 결과 대신 까닭을 준다. */
async function nextRuns(db: Db, open: boolean, ids: unknown[]) {
  const picked = [...new Set(ids)].filter((id): id is string => typeof id === "string").map(id => id.slice(1));
  if (!picked.length) return [];
  const { rows } = await db.query<{ id: string; duty: string | null; ended_at: Date; result: string | null; cut: true | null }>(`SELECT 'r'||id AS id,work->>'title' AS duty,ended_at,
      CASE WHEN $2::boolean THEN left(NULLIF(result_text,''),$3) END AS result,NULLIF(length(result_text)>$3,false) AS cut
    FROM org_agent_run WHERE id=ANY($1::bigint[]) ORDER BY ended_at DESC,id DESC`, [picked, open, CUT]);
  return rows.map(({ cut, ...run }): typeof run & { cut?: true; why?: string } => run.result !== null ? { ...run, ...(cut ? { cut } : {}) }
    : { ...run, why: open ? "이 실행은 결과 글을 남기지 않았다. 이 실행으로는 재확인을 남기지 않는다." : CLOSED });
}

async function reviewTarget(db:Db,scope:MemoryScope,key:string) {
  if (!scope.review || key === scope.key) throw memoryDenied();
  const { agents, leader, targets, openResults } = await policy(db,true);
  const target = agents.find(a => a.key === key);
  if (!target?.member_id || !leader || leader.member_id !== scope.member || Number(leader.id) !== scope.id
      || (targets !== null && !targets.includes(target.id))) throw memoryDenied();
  // 업무 결과는 그 담당의 책임자와 관리자가 연다. 리더는 책임자가 같은 사람이거나 관리자가 열어 둔 때만 읽는다.
  return { ...target, member_id:target.member_id, resultsOpen: openResults || leader.sponsor_member === target.sponsor_member };
}

export async function reviewMemory(scope: MemoryScope, input: ReviewRequest) {
  return withTx(async db => {
    await verifyRun(db, scope);
    const target = await reviewTarget(db,scope,input.target);
    const reader = { ...scope, id: Number(target.id), key: target.key, member: target.member_id, review: false };
    const { rows, total } = await findMemories(reader, { name: input.name, limit: 25, offset: input.offset }, db, scope.member);
    if (input.name && !rows.length) throw memoryMissing();
    const doc = input.name ? rows[0] : undefined;
    const { feedback,follow_up } = input;
    if (feedback && (!doc || doc.version !== feedback.version)) throw new HttpError(409, "검토할 기억의 최신 버전을 지정하세요.");
    if (follow_up && (!doc || feedback)) throw new HttpError(400,"재확인할 기억과 기존 의견을 하나씩 지정하세요.");
    if (doc && follow_up) {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["memory-reply:"+reader.id+":"+follow_up.feedback_id]);
      const valid = await db.query(`SELECT f.id ${await feedbackFrom(db)}
        WHERE ${feedbackWhere} AND f.id=$4 AND f.agent_id=$5 AND f.memory_id=$6
          AND EXISTS(SELECT 1 FROM agent_memory_review r WHERE r.kind='reply' AND r.parent_id=f.id AND r.agent_id=f.target_id)
          AND EXISTS(${followingRun} AND p.run_id=$7) FOR SHARE OF f`,
        [reader.id,reader.personal,reader.member,follow_up.feedback_id,scope.id,doc.id,follow_up.evidence_run_id]);
      if (!valid.rowCount) throw new HttpError(409,"답변을 받은 의견과 그 뒤에 끝난 담당의 실행을 확인하세요.");
      // 번호만 보고 나아졌다고 적지 않는다. 결과를 읽은 그 점검에서만 남기고, 읽은 뒤에 범위가 닫혔으면 남기지 않는다.
      const [next] = await nextRuns(db,target.resultsOpen,[follow_up.evidence_run_id]);
      if (next?.why) throw new HttpError(409,next.why);
      const opened = await db.query(`SELECT 1 FROM agent_memory_review WHERE kind='review' AND agent_id=$1 AND target_id=$2 AND run_id=$3
        AND detail->'results' ? $4`,[scope.id,target.id,scope.run,follow_up.evidence_run_id]);
      if (!opened.rowCount) throw new HttpError(409,"이 실행의 결과를 먼저 읽으세요. agent_memory_review 에 기억의 이름만 지정해 부르면 next_runs 에 있습니다.");
    }
    // 근거는 방금 검토한 판을 만든 실행이다. 입력으로 남의 실행 번호를 넣을 수 없다.
    // 사람이 화면에서 고정만 바꾼 판은 실행이 없으므로 그 본문을 쓴 앞의 실행을 쓴다.
    const evidence = feedback && doc ? (await db.query(`SELECT run_id FROM agent_memory_review
      WHERE kind='save' AND agent_id=$1 AND memory_id=$2 AND memory_version<=$3 AND run_id IS NOT NULL
      ORDER BY memory_version DESC,id DESC LIMIT 1`,
      [target.id, doc.id, doc.version])).rows[0] : null;
    const opinions = () => feedbackRows(db, reader, input.feedback_before_id, { review: { docs: rows, leaderId: scope.id } });
    // 읽기만 할 때는 어느 실행의 결과를 열었는지도 이력에 남긴다. 그래서 이력을 적기 전에 읽는다.
    const read = feedback || follow_up ? null : await opinions();
    const next_runs = doc && read ? await nextRuns(db, target.resultsOpen, read.feedback.map(f => f.next_run_id)) : [];
    const results = next_runs.filter(r => r.result !== null).map(r => r.id);
    const detail = follow_up ?? (feedback ? { ...feedback, evidence_run_id: evidence?.run_id ?? null }
      : { documents: rows.map(d => ({ id: d.id, version: d.version })), ...(results.length ? { results } : {}) });
    let previous;
    if (doc && (feedback || follow_up)) {
      // 2개 요청이 동시에 들어오거나 첫 응답이 유실돼도 같은 실행과 같은 판에는 의견이 하나다.
      const key = [scope.id,doc.id,follow_up?.feedback_id ?? doc.version,follow_up?.evidence_run_id ?? evidence?.run_id ?? scope.run];
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["memory-feedback:"+JSON.stringify(key)]);
      previous=(await db.query(`SELECT id,detail FROM agent_memory_review WHERE agent_id=$1 AND memory_id=$2 AND
        ((kind='feedback' AND $3::bigint IS NULL AND memory_version=$5
           AND (run_id=$4 OR (detail->>'evidence_run_id' IS NOT NULL AND detail=$6::jsonb))) OR
         (kind='review' AND parent_id=$3 AND detail->>'evidence_run_id'=$4))
        ORDER BY (run_id=$4) DESC,id LIMIT 1`,
        [scope.id,doc.id,follow_up?.feedback_id ?? null,follow_up?.evidence_run_id ?? scope.run,doc.version,JSON.stringify(detail)])).rows[0];
      if (previous && !isDeepStrictEqual(previous.detail,detail)) throw new HttpError(409,"이 실행에 이미 의견을 남겼습니다.");
    }
    const audit = previous ?? (await dataStores.agents(db).query(`INSERT INTO agent_memory_review
        (kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail,parent_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id`,
      [feedback ? "feedback" : "review", scope.member, scope.requester, scope.id, target.id, scope.run, input.purpose,
        doc?.id ?? null, doc?.version ?? null, JSON.stringify(detail),follow_up?.feedback_id ?? null])).rows[0];
    return { review_id: Number(audit.id), target: target.key, entries: rows.map(d => memoryView(d, !doc)),
      has_more: (input.offset ?? 0) + rows.length < total, ...(read ?? await opinions()), ...(next_runs.length ? { next_runs } : {}) };
  });
}

export async function memoryFeedback(scope: MemoryScope, reply?: FeedbackReply, before?: number) {
  return withTx(async db => {
    await verifyRun(db, scope);
    if (reply) {
      // 응답 중복 전송은 답변 시점을 바꾸지 않는다. 판단이 바뀌면 기존 답변을 보존한 채 다음 판을 쓴다.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["memory-reply:"+scope.id+":"+reply.feedback_id]);
      const current=(await db.query(`SELECT m.id,m.version,(SELECT r.detail FROM agent_memory_review r
        WHERE r.parent_id=f.id AND r.agent_id=f.target_id AND r.kind='reply' ORDER BY r.id DESC LIMIT 1) AS previous
        ${await feedbackFrom(db)} WHERE ${feedbackWhere} AND f.id=$4 FOR SHARE OF f,m`,
        [scope.id, scope.personal, scope.member, reply.feedback_id])).rows[0];
      if (!current) throw memoryMissing();
      if (!isDeepStrictEqual(current.previous,reply)) await dataStores.agents(db).query(`INSERT INTO agent_memory_review
        (kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,parent_id,detail)
        VALUES ('reply',$1,$2,$3,$3,$4,'리더 의견에 대한 답변',$5,$6,$7,$8::jsonb)`,
        [scope.member,scope.requester,scope.id,scope.run,current.id,current.version,reply.feedback_id,JSON.stringify(reply)]);
    }
    return feedbackRows(db, scope, before);
  });
}

/** 담당이 아직 답하지 않은 의견의 수. 의견을 읽을 때와 같은 조건으로 세고 문구는 주지 않는다. */
export async function unansweredFeedback(agent:number,member:string) {
  const {rows}=await itemsPool.query<{n:number}>(`SELECT count(*)::int AS n ${await feedbackFrom(itemsPool)} WHERE ${feedbackWhere}
    AND NOT EXISTS (SELECT 1 FROM agent_memory_review r WHERE r.parent_id=f.id AND r.kind='reply')`,[agent,"",member]);
  return rows[0]!.n;
}

/** 책임자와 관리자가 화면에서 읽는 담당의 독립 업무 기억. 대화 상대가 있는 개인 기억은 제목도 개수도 싣지 않는다.
 *  원자료가 잠겨 있으면 보는 사람도 그 자료를 볼 수 있어야 한다. 멈추거나 물러난 담당의 기억도 읽는다. */
export async function workMemory(scope: MemoryScope, person: string, admin: boolean, input: { name?: string; q?: string; offset?: number; limit?: number }) {
  return withTx(async db => {
    const { name, q, offset = 0, limit = 10 } = input;
    const { rows, total } = await findMemories(scope, { name, q, offset, limit, stopped: true }, db, person);
    if (name && !rows.length) throw memoryMissing();
    const allowed = await mayPin(db, scope.id, person, admin);
    return { agent: scope.key, entries: rows.map(d => ({ ...memoryView(d, !name), can_pin: allowed(d.origin) })),
      total, has_more: offset + rows.length < total };
  });
}

/** 이 사람이 업무 기억을 열 수 있는 담당. 책임자는 자기 담당, 관리자는 모든 담당이다. 그 밖의 담당은 이름도 주지 않는다. */
export async function workAgents(person: string, admin: boolean) {
  const { rows } = await itemsPool.query(`SELECT key,name,stage FROM agent WHERE member_id IS NOT NULL AND (sponsor_member=$1 OR $2::boolean)
    ORDER BY stage IN ('paused','retired'),name,key`, [person, admin]);
  return { agents: rows as { key: string; name: string; stage: string }[] };
}

/** 책임자와 관리자가 화면에서 읽는 리더의 의견, 담당의 답변, 재확인과 근거 실행. 실행은 번호·상태·때만 싣고 지시와 결과는 싣지 않는다. */
export async function leaderOpinions(scope: MemoryScope, person: string, before?: number) {
  const page = await feedbackRows(itemsPool, scope, before, { person, size: 10 });
  const ids = page.feedback.flatMap(f => [f.feedback.evidence_run_id, f.follow_up?.evidence_run_id, f.next_run_id])
    .filter(id => typeof id === "string" && /^r[1-9][0-9]{0,17}$/.test(id)).map(id => id.slice(1));
  const { rows: runs } = await itemsPool.query(`SELECT 'r'||r.id AS run,r.state,COALESCE(r.started_at,r.created_at) AS started_at,r.ended_at,
      (SELECT d->>'title' FROM agent a, jsonb_array_elements(CASE jsonb_typeof(a.routines) WHEN 'array' THEN a.routines ELSE '[]' END) d
        WHERE a.id=$2 AND d->>'key'=r.work->>'routine' LIMIT 1) AS duty
    FROM org_agent_run r WHERE r.id=ANY($1::bigint[]) AND r.work->>'agentKey'=$3`, [ids, scope.id, scope.key]);
  // 실행 이력 창은 책임자에게만 이 실행을 연다. 관리자에게는 위의 사실만 보인다.
  const own = (await itemsPool.query("SELECT 1 FROM agent WHERE id=$1 AND sponsor_member=$2", [scope.id, person])).rowCount;
  return { agent: scope.key, ...page, runs, runs_open: !!own };
}

/** 이 담당의 화면에서 시작할 수 있는 리더 점검. 리더의 화면이면 검토 대상 전체, 대상의 화면이면 그 대상 하나다.
 *  화면과 실제 시작이 같은 판정을 쓴다. 리더의 실행이라 리더의 책임자와 관리자만 시작한다. */
export async function leaderCheck(key: string, person: string, admin: boolean) {
  const { agents, leader, targets } = await policy(itemsPool);
  const stop = (why: "no_leader" | "not_target" | "not_sponsor" | "not_requester") =>
    ({ leader: leader ? { key: leader.key, name: leader.name } : null, targets: [] as { key: string; name: string }[], why });
  if (!leader?.member_id) return stop("no_leader");
  const reviewable = agents.filter(a => a.id !== leader.id && a.member_id && (targets === null || targets.includes(a.id)));
  const chosen = key === leader.key ? reviewable : reviewable.filter(a => a.key === key);
  if (!chosen.length) return stop("not_target");
  if (!admin && leader.sponsor_member !== person) return stop("not_sponsor");
  // 요청 관계 밖의 관리자가 시작한 실행은 관리자의 말을 할 일로 받지 않는다. 대상과 목적이 전해지지 않으므로 시작하지 않는다.
  if (!personMayRequest(effectiveRequesters(leader.requesters), person, await teamsOfMember(person), leader.sponsor_member)) return stop("not_requester");
  return { leader: { key: leader.key, name: leader.name }, targets: chosen.map(({ key, name }) => ({ key, name })), why: null };
}

/** 점검을 시작할 때 리더에게 맡기는 말. 결과에는 수만 적게 해 실행 이력으로 기억의 내용이 나가지 않게 한다. */
export const checkRequest = (target: { key: string; name: string }, purpose: string): string => [
  `«${target.name.replace(/\s+/g, " ")}»(${target.key})의 업무 기억을 점검한다.`,
  `목적: ${purpose.replace(/\s+/g, " ")}`,
  `- agent_memory_review 에 target "${target.key}" 와 위 목적을 넣어 기억과 지난 의견을 읽는다. has_more 가 참이면 offset 으로 이어 읽는다.`,
  "- 답변을 받은 의견에 next_run_id 가 있으면 재확인부터 한다. 그 기억의 이름을 지정해 다시 읽고, next_runs 에 있는 그 실행의 결과를 의견의 recheck 와 비교해 follow_up 을 남긴다. 결과가 닫혀 있거나 결과만으로 알 수 없으면 남기지 않는다.",
  "- 고칠 점이 있으면 그 기억의 이름과 버전을 지정해 feedback 을 남긴다. 없으면 남기지 않는다.",
  "- 마지막 답에는 읽은 기억, 남긴 의견, 재확인, 재확인하지 못한 의견의 수만 적는다. 기억과 의견, 업무 결과의 내용은 적지 않는다.",
].join("\n");

/** 사람과 담당이 함께 보는 요약이다. 기억과 의견의 문구 없이 독립 업무의 검토 진행 수만 제공한다. */
export async function memoryProgress(key:string,member:string,admin:boolean) {
  const target=(await itemsPool.query(`SELECT id,member_id FROM agent WHERE key=$1 AND member_id IS NOT NULL
    AND (sponsor_member=$2 OR $3::boolean)`,[key,member,admin])).rows[0];
  if (!target) throw memoryDenied();
  return progressOf(itemsPool,target.id,target.member_id);
}

export async function runMemoryProgress(scope:MemoryScope,key:string,purpose?:string) {
  return withTx(async db=>{
    await verifyRun(db,scope);
    if (key===scope.key) return progressOf(db,scope.id,scope.member);
    if (!purpose?.trim()) throw memoryDenied();
    const target=await reviewTarget(db,scope,key);
    await dataStores.agents(db).query(`INSERT INTO agent_memory_review(kind,actor,requester,agent_id,target_id,run_id,purpose,detail)
      VALUES('review',$1,$2,$3,$4,$5,$6,'{"progress":true}')`,[scope.member,scope.requester,scope.id,target.id,scope.run,purpose]);
    return progressOf(db,target.id,target.member_id,scope.id);
  });
}

async function progressOf(db:Db,target:string|number,member:string,leader?:number) {
  const row=(await db.query(`SELECT count(*)::int AS feedback,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM agent_memory_review r WHERE r.parent_id=f.id AND r.kind='reply'))::int AS answered,
      count(v.parent_id)::int AS verified,count(*) FILTER (WHERE v.detail->>'state'='improved')::int AS improved
    ${await feedbackFrom(db)} ${verified} WHERE ${feedbackWhere} AND ($4::bigint IS NULL OR f.agent_id=$4)`,[target,"",member,leader??null])).rows[0];
  return {...row,pending:row.feedback-row.verified};
}
