// 권한 이력에 동의 원문, 도구 인자, 세션 본문을 싣지 않는다. 관리자는 에이전트 배정의 근거를,
// 일반 구성원은 자기 동의와 조직 공통 정책의 적용 시각만 본다.
import { itemsPool } from "../db/client.js";
import { addProperty, type Group } from "./property-model.js";
import { requireSessionParticipant, sessionsWithApp } from "./session-apps.js";

const PAGE = 30;
const paged = new Set(["history","sessions","permissions_history","agents","subscriptions","dependents","triggers","jobs"]);
export function sliceGroups(groups:Group[],page:number) {
  for (const group of groups) {
    if (!paged.has(group.kind) || group.total != null) continue;
    group.total=group.items.length;
    group.page=page;
    group.more=group.total>PAGE*page;
    group.items=group.items.slice((page-1)*PAGE,page*PAGE);
  }
}
export async function appPermissionHistory(groups:Group[],appId:string,member:string,admin:boolean,page:number) {
  const {rows} = await itemsPool.query(`
    WITH changes AS (
      SELECT id,at,actor,after->>'subject' AS subject,after->>'action' AS action,after->>'agent' AS agent,
             after->>'reason' AS reason,after->>'version' AS version
      FROM org_content_audit
      WHERE entity_key=$1 AND entity='org_app_permission'
        AND ((after->>'subject'='member' AND after->>'member'=$2) OR ($3 AND after->>'subject'='agent'))
      UNION ALL
      SELECT id,at,actor,'org',
        CASE WHEN after->>'org_grant' IS NULL THEN 'revoke' ELSE 'grant' END,NULL,NULL,after->>'version'
      FROM org_content_audit WHERE entity_key=$1 AND entity='org_app' AND op='update'
        AND before->>'org_grant' IS DISTINCT FROM after->>'org_grant'
    )
    SELECT count(*) OVER()::int AS total,id,at,subject,action,agent,version,
           CASE WHEN $3 THEN reason END AS reason,
           CASE WHEN $3 THEN COALESCE((SELECT NULLIF(btrim(m.display_name),'') FROM org_member m WHERE m.id=actor),actor) END AS actor
    FROM changes ORDER BY at DESC,id DESC LIMIT $4 OFFSET $5`,[appId,member,admin,PAGE,(page-1)*PAGE]);
  if (!rows.length) return;
  const total=Number(rows[0].total);
  const items=rows.map(r=>{
    const target=r.subject==="org" ? "웍스 구성원" : r.subject==="agent" ? "에이전트 "+r.agent : "내 동의";
    const action=r.action==="revoke" ? "회수" : r.action==="inherit" ? "기본 설정 적용" : r.action==="limit" ? "범위 변경" : "허용";
    return { name:target+" · "+action, at:new Date(r.at).toISOString(), source:r.actor || undefined, version:r.version || undefined,
      reason:r.reason || (r.subject==="org" ? "관리자가 웍스 전체에 적용했습니다." :
        r.subject==="member" ? "본인에게 적용된 권한입니다." : undefined), allowed:r.action!=="revoke" };
  });
  groups.push({kind:"permissions_history",items,page,total,more:page*PAGE<total});
}

/** 끝내거나 휴지통에 버린 대화는 뺀다. 기본 앱은 붙이지 않아도 쓰므로 이 앱을 끈 대화만 뺀다. $1=앱 $2=기본 앱인지 */
export const usingSessions = `FROM org_session_state s
  WHERE s.exited_at IS NULL AND s.superseded_by IS NULL
    AND NOT EXISTS (SELECT 1 FROM org_session_trash t WHERE t.session_id=s.id)
    AND CASE WHEN $2::boolean THEN s.app_id IS NULL AND NOT EXISTS (SELECT 1 FROM org_session_app x
          WHERE x.session_id=s.id AND x.app_id=$1 AND x.detached_at IS NOT NULL)
        ELSE s.app_id=$1 OR EXISTS (SELECT 1 FROM org_session_app x
          WHERE x.session_id=s.id AND x.app_id=$1 AND x.detached_at IS NULL) END`;
export const sessionName = (label:unknown) => String(label ?? "").trim() || "이름을 짓지 않은 대화";

/** 이 사람이 볼 수 있는 연결된 대화. only를 주면 그 대화 하나만 본다. */
export async function connectedSessions(groups:Group[],app:{id:string;basic:boolean},member:string,only?:string) {
  const attached=only ? [only] : await sessionsWithApp(app.id,member);
  const own=only ? [] : (await itemsPool.query<{id:string}>(`SELECT s.id ${usingSessions} AND s.owner=$3`,[app.id,app.basic,member])).rows.map(r=>r.id);
  const mine=new Set(own), ids=[...new Set([...own,...attached])];
  if (!ids.length) return;
  const known=new Map((await itemsPool.query<{id:string;label:string|null;at:Date|null}>(
    "SELECT id,label,COALESCE(last_prompt_at,created_at) AS at FROM org_session_state WHERE id=ANY($1::text[])",[ids])).rows.map(r=>[r.id,r]));
  const recent=(id:string)=>known.get(id)?.at?.getTime() ?? 0;
  ids.sort((a,b)=>recent(b)-recent(a) || a.localeCompare(b));
  // 목록에 권한을 먼저 적용한다. 세션이 삭제되거나 소유자가 바뀌면 쪽수로도 드러나지 않게 한다.
  for (let i=0;i<ids.length;i+=12) {
    const visible=await Promise.all(ids.slice(i,i+12).map(async id=>{
      if (mine.has(id)) return id;
      try { await requireSessionParticipant(id,member); return id; }
      catch { return null; }
    }));
    for(const id of visible) if(id) addProperty(groups,"sessions",{name:sessionName(known.get(id)?.label),selected:true,
      at:known.get(id)?.at?.toISOString(),settings:"#/s/"+encodeURIComponent(id)});
  }
}
