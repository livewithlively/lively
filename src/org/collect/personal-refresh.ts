// 슬랙에서 사람이 질문하거나 제안을 실행할 때만 요청한다. 앱·채널·제공자는 브라우저 입력으로 받지 않는다.
import type { Db } from "../../db/client.js";
import { UNITS_PER_RUN, collectPrompt, pickUnitsForRun, type AssignedLike, type PlannedUnit } from "./collect-plan.js";
import { eligibleRoom } from "./personal-scope.js";
import type { CollectProvider } from "./run-provider.js";

export interface ReplyRead {
  member: string;
  provider: CollectProvider;
  scope: string;
  channel: string;
  /** 아직 시작하지 않은 추가 읽기는 응답 대기 시한을 넘겨서 실행하지 않는다. */
  expiresAt: number;
  /** 제안의 근거 글 번호. 질문이면 고른 채널을 대상으로 한다. */
  sources?: number[];
}

type Room = {
  id: number; ref: string; name: string; instance: string; kind: string;
  ready: boolean; matches: string[];
};

/** 처음에는 원래 글이 있는 채널만 고른다. 실행 직전에는 같은 동의와 같은 채널인지 다시 잠그고 확인한다. */
export async function replyRooms(q: Db, request: ReplyRead, lock = false) {
  if (!Number.isFinite(request.expiresAt) || Date.now() >= request.expiresAt) return [];
  const { member, channel, provider, scope, sources } = request;
  if (sources && (!sources.length || sources.some(id => !Number.isSafeInteger(id) || id < 1))) return [];
  const result = await q.query<Room>(`
    SELECT u.id,u.instance,u.ref,u.kind,u.name,
           (u.next_at IS NULL OR u.next_at<=now() OR (u.sched->>'why'='interval' AND NOT (u.sched ? 'lease'))) AS ready,
           ARRAY(SELECT us.source_id FROM collect_unit_source us
                 JOIN source s ON s.id=us.source_id
                 WHERE us.unit_id=u.id AND us.audience AND us.source_id=ANY($5::bigint[])
                   AND s.external_system='slack' AND s.lifecycle='active' AND s.external_instance=u.instance
                   AND split_part(s.external_id,':',1)=u.ref
                   AND coalesce(s.fields->>'container_ref',u.ref)=u.ref) AS matches
      FROM org_runtime_config rc
      JOIN collect_unit u ON u.id=ANY(rc.personal_liv_sources)
      JOIN collect_unit_member m ON m.unit_id=u.id AND m.member_id=$1
     WHERE rc.id=1 AND rc.personal_liv_member=$1 AND rc.personal_liv_channel=$2 AND rc.personal_liv_scope_id=$3::uuid
       AND rc.personal_liv_provider=$4 AND rc.personal_liv_source_provider=$4
       AND coalesce(rc.visibility_axes->>'source','true')<>'false'
       AND u.app='slack' AND u.route='member_ai' AND u.visibility='me' AND u.owner_member=$1
       AND u.state='active' AND u.ref<>$2 AND m.ai AND m.verified_at IS NOT NULL AND $4=ANY(m.seen_via)
       AND EXISTS (SELECT 1 FROM org_member p WHERE p.kind='human' AND p.state='active' AND p.id=$1)
       AND NOT EXISTS (SELECT 1 FROM org_member p WHERE p.kind='human' AND p.state='active' AND p.id<>$1)
     ORDER BY u.read_at NULLS FIRST,u.id
     ${lock ? "FOR SHARE OF rc,u,m" : ""}`, [member, channel, scope, provider, sources ?? []]);
  const rooms = result.rows.filter(u => eligibleRoom(u) && (!sources || u.matches.length > 0));
  if (sources) {
    const mapped = new Set(rooms.flatMap(u => u.matches.map(Number)));
    if (sources.some(id => !mapped.has(id)) || rooms.length > UNITS_PER_RUN) return [];
  }
  return rooms;
}

// 개인용 동의, 현재 수집 담당, 접근 확인을 모두 통과해야 한다. 제안은 원래 채널 중 하나라도 빠지면 실행하지 않는다.
export function replyPlan(
  request: ReplyRead, rooms: readonly Room[], assigned: readonly (AssignedLike & {next_at: string | null})[],
  guards: ReadonlyMap<number, boolean>, now: number,
) {
  const ready = new Map(rooms.filter(r => r.ready).map(r => [r.id,r]));
  const permitted = assigned.filter(u => {
    const r = ready.get(u.id);
    return u.app === "slack" && guards.get(u.id) === false && r &&
      r.ref === u.ref && r.instance === u.instance && r.kind === u.kind;
  });
  // 과거 구간을 따라가는 중이면 그 구간의 완료를 지금까지의 확인으로 간주하지 않는다.
  const units = pickUnitsForRun(permitted, {now, app:"slack", provider:request.provider, personalSlack:true})
    .filter(u => u.until === null);
  for (const u of units) {
    u.noLinks = true;
    const next = permitted.find(r => r.id === u.id)?.next_at;
    if (next && Date.parse(next) > now) u.previousCheckSec = Math.floor(Date.parse(next) / 1000);
  }
  const result = collectPrompt(units);
  return !result.units.length || (request.sources && result.units.length !== rooms.length) ? null : result;
}

// 실행 준비 중에는 이미 이 판이 채널을 예약했다. 두 번째 검사에서는 읽을 시각 대신 원래 채널과 권한을 대조한다.
export async function confirmReplyRead(q: Db, request: ReplyRead, units: readonly PlannedUnit[]) {
  if (!units.length || units.length > UNITS_PER_RUN) return false;
  const rooms = await replyRooms(q, request, true);
  return Date.now() < request.expiresAt && (!request.sources || rooms.length === units.length) && units.every(u =>
    u.app === "slack" && u.noLinks === true && !u.proof && u.until === null &&
    rooms.some(r => r.id === u.id && r.instance === u.instance && r.ref === u.ref && r.kind === u.kind));
}
