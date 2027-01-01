import { z } from "zod";
import { itemsPool } from "../db/client.js";
import { knowledgeVisWhere } from "../v6/knowledge-common.js";
import { HttpError } from "./rest-util.js";
import type { Capability } from "./types.js";
import { sessionCanEnter } from "../apps/session-apps.js";

const input = {
  session_id:z.string().trim().min(1).max(255).optional(),
  view:z.enum(["records","recall"]).optional(),
  page:z.number().int().min(1).max(1000000).optional(),
};
type Input = z.infer<z.ZodObject<typeof input>>;

// 세션에서 열어 본 판과 지금 보이는 판을 나란히 보여 준다. 이전 기록에 판이 없으면 그대로 비워 둔다.
// "소환"은 훅에 건넨 기록이다. 하네스가 중복을 빼거나 모델이 실제로 사용했는지는 이 표로 판단하지 않는다.
export const brainSessionHistory: Capability = {
  name:"brain_session_history",
  title:"세션에서 저장하거나 불러온 지식",
  description:"본인이 참여하는 세션에서 직접 열거나 저장한 지식, 소환 훅에 보낸 지식과 후보에서 제외한 사유를 봅니다. 개인 기억과 질문 원문은 표시하지 않습니다.",
  scope:"memory", input,
  expose:{ mcp:true,rest:[{method:"GET",paths:["/api/ui/brain/session-history"],
    parse:req => ({session_id:req.query?.session_id,view:req.query?.view,page:req.query?.page!=null?Number(req.query.page):undefined})}] },
  handler:async ({session_id,view,page=1}:Input,user,ctx) => {
    const member = user?.userId;
    if (!member || user.appId || user.appServer || user.run || user.toolCeiling != null || ctx?.incognito)
      throw new HttpError(403,"본인 대화에서 지식 이력을 확인해 주세요.");
    const bound = user.sessionCredential?.sessionId;
    if (bound && session_id && session_id !== bound) throw new HttpError(404,"세션을 찾을 수 없습니다.");
    const session = bound ?? session_id ?? null;
    // 전체 이력은 본인이 연 세션만, 초대받은 세션은 명시한 세션의 현재 접근 권한을 다시 확인한다.
    if (session && !await sessionCanEnter(session,member)) throw new HttpError(404,"세션을 찾을 수 없습니다.");
    const size = 30;
    const params:unknown[]=[member,session,view??null,size+1,(page-1)*size];
    const vis = await knowledgeVisWhere(member,params);
    const {rows} = await itemsPool.query(`
      WITH attempts AS (
        SELECT id,session_id,ts,immediate,delivered,delivered_at,delivered_via,delivered_versions,picked,cands
        FROM knowledge_recall_log WHERE member=$1 AND session_id IS NOT NULL AND ($2::text IS NULL OR session_id=$2)
          AND mode='on' AND status='done' AND ($3::text IS NULL OR $3='recall')
      ), events AS (
        SELECT l.session_id,l.id,l.ts AS at,CASE l.tool WHEN 'save' THEN 'saved' WHEN 'get' THEN 'opened' ELSE 'recalled' END AS kind,
               n.name,l.versions[n.pos] AS version,CASE WHEN l.tool='recall' THEN '요청을 받을 때 소환 훅에 보냈습니다.' END AS reason
        FROM knowledge_search_log l CROSS JOIN LATERAL unnest(l.names) WITH ORDINALITY AS n(name,pos)
        WHERE l.member=$1 AND l.session_id IS NOT NULL AND ($2::text IS NULL OR l.session_id=$2)
          AND l.tool IN ('get','save','recall') AND ($3::text IS NULL OR (l.tool='recall')=($3='recall'))
        UNION ALL
        SELECT a.session_id,a.id,a.delivered_at,'recalled',n.name,a.delivered_versions[n.pos],
          CASE WHEN a.delivered_via='stop' THEN '응답이 끝날 때 소환 훅에 보냈습니다.' ELSE '도구 실행 후 소환 훅에 보냈습니다.' END
        FROM attempts a CROSS JOIN LATERAL unnest(a.delivered) WITH ORDINALITY AS n(name,pos)
        WHERE a.delivered_at IS NOT NULL AND a.delivered_via IN ('tool','stop')
          AND NOT n.name=ANY(COALESCE(a.immediate,'{}'))
        UNION ALL
        SELECT a.session_id,a.id,a.ts,'excluded',c->>'name',NULL,'소환 후보에 올랐으나 최종 목록에 들지 않았습니다.'
        FROM attempts a CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.cands)='array' THEN a.cands ELSE '[]' END) AS c
        WHERE a.picked IS NOT NULL AND NOT (c->>'name')=ANY(COALESCE(a.picked,'{}') || COALESCE(a.immediate,'{}') || COALESCE(a.delivered,'{}'))
      )
      SELECT e.session_id,e.at,e.kind,e.name,k.title,e.version,k.version AS current_version,e.reason
      FROM events e JOIN knowledge k ON k.name=e.name JOIN org_session_state s ON s.id=e.session_id
      WHERE k.lifecycle='active' AND k.name NOT LIKE 'memory:%' AND (e.kind IN ('saved','opened') OR k.searchable)
        AND NOT s.incognito AND (s.owner=$1 OR ($2::text IS NOT NULL AND s.id=$2 AND s.invites ? $1)) AND ${vis}
      ORDER BY e.at DESC,e.id DESC,e.kind,e.name LIMIT $4 OFFSET $5`,params);
    return {entries:rows.slice(0,size),page,more:rows.length>size};
  },
};
