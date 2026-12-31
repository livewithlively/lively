// 담당 변경은 지금 저장하되, 기존 실행의 자격으로 다음 담당의 자료를 읽거나 원본 파일을 열게 하지 않는다.
// 대기 정보에는 요청자와 공개 범위(지문, 초대 명단, 프로젝트), 이어 열 번호만 남긴다. 대화 본문과 개인 기억은 복사하지 않는다.
import { createHash } from "node:crypto";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { dataStores } from "../db/data-stores.js";
import { HttpError } from "../http-error.js";
import { getSessionState, reopenForAgent, rowToState, type SessionState } from "../sessions/session-state.js";
import { convIdFromTranscriptPath } from "../sessions/conv-mapping.js";
import { getMember } from "../org/store/members.js";
import { getStored, workspace } from "./session-asset-access.js";
import { openingTask } from "../node/task-origin.js";

/** viewers는 담당을 고를 때 대화를 볼 수 있던 사람을 가리는 재료다. 원래 담당으로 돌아갈 때 원본을 새로 보게 되는 사람이 있는지 견준다. */
export type AgentHandoff = { from: string | null; followedDefault?: true; audience: string; viewers?: { invites: string[]; project: number | null }; prepared?: string; emptySource?: string };
export { reopenForAgent };
const changed = () => new HttpError(409, "담당을 고른 뒤 대화가 바뀌었습니다. 원래 대화에서 담당을 다시 확인해 주세요.");
const scopeRefusal = (message: string) => new HttpError(409, message, { body: { code: "handoff_scope" } });
/** 넘길 문답을 확인하지 못했다. 담당 창이 이 문장을 그대로 보여 주므로 할 일까지 적는다. */
export const historyRefusal = (message: string) => new HttpError(409, message, { body: { code: "handoff_history" } });
const scopeChanged = () => scopeRefusal("담당을 고른 뒤 초대, 프로젝트, 공개 설정 가운데 하나가 바뀌었습니다. 이전 담당으로 되돌리거나 바뀐 설정을 되돌린 뒤 다시 여세요.");

export function agentAudience(s: SessionState): string {
  return createHash("sha256").update(JSON.stringify([workspace(), s.id, s.owner, [...new Set(s.invites)].sort(),
    s.project_id, s.project_src, s.write_vis, !!s.restrict_read, s.app_id, s.read_only, s.incognito])).digest("hex");
}

export const agentViewers = (s: SessionState) => ({ invites: [...new Set(s.invites)].sort(), project: s.project_id ?? null });

/** 원래 담당으로 돌아갈 때 원본을 새로 보게 되는 사람이 있으면 무엇을 되돌려야 하는지 적어 거절한다. 나머지 변경은 되돌리기를 막지 않는다.
 * 대화는 연 사람과 초대받은 사람이 보고, 초대받았어도 볼 수 없는 프로젝트의 대화는 보지 못한다(canAttach와 같은 기준).
 * 이미 옮긴 사본을 잇는 되돌리기는 원본을 계속 숨기고, 빈 대화에는 보일 원본이 없다. */
export async function checkOriginalViewers(s: SessionState, pending: AgentHandoff): Promise<void> {
  const { viewers } = pending, guests = [...new Set(s.invites)].filter(m => m !== s.owner);
  if (pending.prepared || pending.emptySource || !guests.length || !viewers && pending.audience === agentAudience(s)) return;
  const names = async (ids: string[]) => (await Promise.all(ids.map(async m => (await getMember(m))?.display_name || m))).join(", ");
  const added = guests.filter(m => !viewers?.invites.includes(m));
  if (added.length) throw scopeRefusal(`초대받은 ${await names(added)} 님이 이전 대화 원본을 새로 보게 됩니다. 초대를 취소한 뒤 되돌리세요.`);
  const before = viewers?.project;
  if (!before || before === s.project_id) return;
  const { hiddenProjects } = await import("../v6/visibility.js");
  const kept = (await Promise.all(guests.map(async m => (await hiddenProjects(m)).ids.has(before) ? [m] : []))).flat();
  if (kept.length) throw scopeRefusal(`이전 프로젝트를 볼 수 없던 ${await names(kept)} 님이 이전 대화 원본을 새로 보게 됩니다. 대화를 이전 프로젝트로 옮기거나 초대를 취소한 뒤 되돌리세요.`);
}

export async function agentHistory(s: SessionState, requester: string, dropped = false) {
  const row = await getStored(s.id);
  const pending = row?.applied.agentHandoff;
  if (pending) {
    if (s.owner !== requester || row?.memberId !== requester) throw new HttpError(403,"대화를 연 사람만 새 담당에게 문답을 넘길 수 있습니다.");
    if (s.superseded_by) throw changed();
    if (dropped || pending.audience !== agentAudience(s)) throw scopeChanged();
  }
  return { pending, hideOriginals: !!(pending || row?.applied.agentBoundary) };
}

/** 담당을 바꾸고 아직 다시 열지 않은 대화인가. 말 접수(acceptPrompt)와 같은 표시를 읽는다. */
export const awaitsReopen = async (session: string) => !!(await getStored(session))?.applied.agentHandoff;

export async function requireAgentReady(session: string, requester?: string) {
  const row = await getStored(session);
  if (!row?.applied.agentHandoff) return;
  const state = await getSessionState(session);
  if (requester && row.memberId !== requester && !state?.invites.includes(requester)) {
    throw new HttpError(404,"없거나 접근할 수 없는 세션입니다");
  }
  if (state && (row.ended || state.exited_at || state.superseded_by)) {
    const moved = !!state.superseded_by;
    const canRevive = requester === state.owner && (moved || !(state.discovered && !state.root_key));
    throw new HttpError(409,"담당이 바뀐 대화가 보관되었습니다. 대화를 다시 연 뒤 보내 주세요.",
      {body:{stopped:true,canRevive,moved}});
  }
  throw reopenForAgent();
}

/** 문답을 찾아갈 대화 번호. 없으면 다시 여는 자리에서 반드시 막히므로 담당을 바꾸기 전에 본다. */
export async function historyNumber(s: SessionState, db: Db = itemsPool): Promise<string | null> {
  return s.claude_session_id || (await db.query("SELECT conv_uuid FROM org_node_session_map WHERE tenant_id=$1 AND box_id=$2 AND owner=$3",
    [workspace(),s.id,s.owner])).rows[0]?.conv_uuid || convIdFromTranscriptPath(s.harness,s.transcript_path) || null;
}

// 담당 교체·복원·하네스 전환의 공통 잠금 순서다. 옛 실행의 마지막 보고나 초대 변경이 덮어쓴 번호를 쓰지 않는다.
async function lockHistory(db: Db, id: string, owner: string, pending?: AgentHandoff) {
  const result = await db.query(`SELECT * FROM org_session_state
    WHERE id=$1 AND tenant_id=$2 AND owner=$3 AND superseded_by IS NULL FOR UPDATE`, [id,workspace(),owner]);
  if (!result.rows[0]) throw changed();
  const s = rowToState(result.rows[0]);
  if (pending && pending.audience !== agentAudience(s)) throw scopeChanged();
  return { s, mapped: await historyNumber(s,db) };
}

/** 인계를 취소할 때 이미 바꿔 둔 사본을 다른 파일로 바꿔치기하지 않는다. 바뀐 공개 범위는 checkOriginalViewers가 따로 본다. */
export async function confirmAgentUndo(db: Db, id: string, owner: string, pending: AgentHandoff) {
  if (!pending.prepared) return;
  const {mapped}=await lockHistory(db,id,owner);
  if (mapped!==pending.prepared) throw changed();
}

/** 새 파일과 장부를 연결할 때 같은 트랜잭션 안에서 아직 그 원본과 설정인지 확인한다. */
export function confirmAgentCopy(original: SessionState, pending: AgentHandoff, previous: string, next: string) {
  return async (db: Db) => {
    const { s, mapped } = await lockHistory(db, original.id, original.owner, pending);
    if (s.harness !== original.harness || s.node_id !== original.node_id || s.transcript_path !== original.transcript_path ||
        mapped !== previous || !next || next === previous) throw changed();
    const result = await dataStores.agents(db).query(`UPDATE org_session_assets
        SET applied=jsonb_set(applied,'{agentHandoff,prepared}',to_jsonb($5::text))
      WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND applied->'agentHandoff'=$4::jsonb`,
      [workspace(),s.id,s.owner,pending,next]);
    if (!result.rowCount) throw changed();
  };
}

/** 말을 하지 않은 대화임을 확인한다. 확인하지 못하면 문답 없이 새로 열지 않고 할 일을 알린다. 원본을 읽지 못했다는 것은 말을 하지 않았다는 근거가 아니다.
 * 이력은 훅이 보고한 것이라, 훅이 보고하지 않는 대화는 말을 했어도 비어 있다. 말을 하기 전에 번호를 보고하는 클로드만 번호로 훅이 보고한다는 것을 알 수 있다.
 * 정비는 말을 하지 않고 켜 두기만 한 대화에도 «끝남»과 «답을 기다림»을 적는다(last_run_state, stop_note). 처음부터 요청을 모두 이력에 남긴 대화는 그 표시를 근거로 삼지 않는다.
 * 이력을 남기기 전에 열었거나 그런 대화를 이은 것은 그 표시도 쓴 흔적으로 본다.
 * reopened는 담당을 바꾼 뒤 새로 연 대화다. 빈 채로 껐다 켤 때마다 번호가 바뀌므로 번호가 다르다는 것도 근거로 삼지 않는다. 아직 하네스에 넣지 않은 지시도 쓴 것이 아니다. */
async function checkUnused(db: Db, s: SessionState, mapped: string | null, reopened = false) {
  const known = (await db.query(`SELECT
      EXISTS(SELECT 1 FROM org_session_assets WHERE tenant_id=$1 AND session_id=$2 AND applied ? 'agentBoundary') AS reopened,
      EXISTS(SELECT 1 FROM session_entry e JOIN org_session_state s ON s.tenant_id=e.tenant_id AND s.id=e.session_id
        WHERE e.tenant_id=$1 AND e.session_id=$2 AND e.owner=$3 AND e.origin_id IS NULL AND e.created_at<=s.created_at
          AND NOT EXISTS(SELECT 1 FROM org_session_state o WHERE o.tenant_id=$1 AND o.superseded_by=$2)) AS recorded,
      EXISTS(SELECT 1 FROM session_entry WHERE tenant_id=$1 AND session_id=$2 AND owner=$3 AND parent_id IS NOT NULL) AS inherited`,
    [workspace(),s.id,s.owner])).rows[0];
  const again = reopened || !!known?.reopened;
  const busy = !again && !known?.recorded && (s.last_run_state || s.stop_note?.why === "asking" || s.stop_note?.why === "done");
  // 위탁은 지시를 받고 열렸지만 그 요청을 업무 실행에 적는다.
  if (busy || await openingTask(s, db) !== null || (await db.query(`SELECT 1 FROM session_run r WHERE r.tenant_id=$1 AND r.owner=$3
      AND r.session_id=COALESCE((SELECT origin_id FROM session_entry WHERE tenant_id=$1 AND session_id=$2 AND owner=$3),$2)
    UNION ALL SELECT 1 FROM org_session_state WHERE tenant_id=$1 AND id=$2 AND last_prompt IS NOT NULL
    UNION ALL SELECT 1 FROM org_session_outbox WHERE tenant_id=$1 AND session_id=$2 AND NOT (status='queued' AND attempts=0)
    UNION ALL SELECT 1 FROM org_session_conv WHERE tenant_id=$1 AND box_id=$2
      AND (conv_uuid IS DISTINCT FROM $4 AND NOT $5::boolean OR continues IS NOT NULL)
    UNION ALL SELECT 1 FROM session_log WHERE tenant_id=$1 AND bytes>0 AND (session_id IN ($2,$4)
      OR $5::boolean AND session_id IN (SELECT conv_uuid FROM org_session_conv WHERE tenant_id=$1 AND box_id=$2)) LIMIT 1`,
    [workspace(),s.id,s.owner,mapped,again])).rowCount) throw historyRefusal(
      "이 대화의 이전 기록을 확인할 수 없습니다. 이전 담당으로 되돌린 뒤 대화 기록을 확인해 주세요.");
  // 복제하거나 이어 연 대화의 문답은 말을 주고받은 뒤에야 이 대화의 기록에 담긴다.
  if (known?.inherited) throw historyRefusal(
    "다른 대화에서 이어받은 내용을 아직 확인할 수 없습니다. 이전 담당으로 되돌려 말을 한 번 주고받은 뒤 담당을 바꿔 주세요.");
  if (!mapped || s.harness !== "claude") throw historyRefusal(
    "이 대화에서 말을 주고받았는지 확인할 수 없습니다. 이전 담당으로 되돌리면 이어서 열 수 있습니다. 아직 말을 주고받지 않았다면 새 세션에서 담당을 골라 주세요.");
}

/** 담당을 바꾼 뒤 새로 연 대화에서 아직 아무 말도 하지 않았나. 대화 파일이 없을 때 새 대화로 열어도 되는지 가린다.
 * 읽기 전용과 비공개 대화는 요청을 이력에 남기지 않아 확인할 수 없으므로 아니라고 답한다. */
export async function neverUsed(s: SessionState, mapped: string): Promise<boolean> {
  if (s.read_only || s.incognito) return false;
  try { await checkUnused(itemsPool, s, mapped, true); return true; } catch (e) { if (e instanceof HttpError) return false; throw e; }
}

/** 이어 열 대화가 문답만 옮겨 둔 사본이고 아직 그 사본으로 일한 적이 없나. 사본을 만든 뒤 시작한 요청이 없는지로 가린다.
 * 읽기 전용과 비공개 대화는 요청을 이력에 남기지 않으므로, 담당 전환을 기다리는 동안이 아니면 아니라고 답한다. */
export async function unopenedCopy(s: SessionState, resume: string | undefined, pending: AgentHandoff | undefined): Promise<boolean> {
  if (!resume || s.harness !== "codex") return false;
  if (pending) return true;
  if (s.read_only || s.incognito) return false;
  return !!(await itemsPool.query(`SELECT 1 FROM org_session_conv c WHERE c.tenant_id=$1 AND c.box_id=$2 AND c.conv_uuid=$3 AND c.whole IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM session_run r WHERE r.tenant_id=$1 AND r.owner=$4 AND r.started_at>c.first_seen
        AND r.session_id=COALESCE((SELECT origin_id FROM session_entry WHERE tenant_id=$1 AND session_id=$2 AND owner=$4),$2))`,
    [workspace(), s.id, resume, s.owner])).rowCount;
}

/** 빈 실행의 원본 번호는 그대로 보관하고 새 실행으로는 넘기지 않는다. */
export async function prepareEmptyHandoff(original: SessionState, pending: AgentHandoff, source: string | null) {
  await withTx(async db => {
    const {s,mapped}=await lockHistory(db,original.id,original.owner,pending);
    if ((mapped || null)!==source || pending.prepared || s.harness!==original.harness ||
        s.node_id!==original.node_id || s.transcript_path!==original.transcript_path) throw changed();
    await checkUnused(db,s,source);
    if (source) {
      const result=await dataStores.agents(db).query(`UPDATE org_session_assets
         SET applied=jsonb_set(applied,'{agentHandoff,emptySource}',to_jsonb($5::text))
        WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND applied->'agentHandoff'=$4::jsonb`,
        [workspace(),s.id,s.owner,pending,source]);
      if (!result.rowCount) throw changed();
    }
  });
  return null;
}

export async function confirmAgentResume(db: Db, id: string, owner: string, pending: AgentHandoff, targetId: string, restoredDefault?: string | null) {
  const { s, mapped } = await lockHistory(db,id,owner,pending);
  if (pending.prepared) {
    if (mapped!==pending.prepared) throw changed();
    return;
  }
  if ((mapped || null)!==(pending.emptySource || null) || (mapped && targetId===id)) throw reopenForAgent();
  // 기능을 끈 동안 명시 배정을 해제했다가 켰을 때 같은 기본 담당에게 돌아온 경우다.
  // 대화가 그대로이고 원래 담당의 자격을 다시 검사한 경우만 기존 실행 설정에 복귀한다.
  if (id===targetId && !mapped && restoredDefault && restoredDefault===pending.from) return;
  await checkUnused(db,s,mapped || null);
}
