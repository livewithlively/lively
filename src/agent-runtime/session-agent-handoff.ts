// 담당 변경은 지금 저장하되, 기존 실행의 자격으로 다음 담당의 자료를 읽거나 원본 파일을 열게 하지 않는다.
// 대기 정보에는 요청자·공개 범위의 지문과 이어 열 번호만 남긴다. 대화 본문과 개인 기억은 복사하지 않는다.
import { createHash } from "node:crypto";
import { withTx, type Db } from "../db/client.js";
import { dataStores } from "../db/data-stores.js";
import { HttpError } from "../http-error.js";
import { getSessionState, reopenForAgent, rowToState, type SessionState } from "../sessions/session-state.js";
import { convIdFromTranscriptPath } from "../sessions/conv-mapping.js";
import { getStored, workspace } from "./session-asset-access.js";

export type AgentHandoff = { from: string | null; followedDefault?: true; audience: string; prepared?: string; emptySource?: string };
export { reopenForAgent };
const changed = () => new HttpError(409, "담당을 고른 뒤 대화 또는 공개 범위가 바뀌었습니다. 원래 대화에서 담당과 공개 범위를 확인해 주세요.");

export function agentAudience(s: SessionState): string {
  return createHash("sha256").update(JSON.stringify([workspace(), s.id, s.owner, [...new Set(s.invites)].sort(),
    s.project_id, s.project_src, s.write_vis, !!s.restrict_read, s.app_id, s.read_only, s.incognito])).digest("hex");
}

export async function agentHistory(s: SessionState, requester: string, dropped = false) {
  const row = await getStored(s.id);
  const pending = row?.applied.agentHandoff;
  if (pending) {
    if (s.owner !== requester || row?.memberId !== requester) throw new HttpError(403,"대화를 연 사람만 새 담당에게 문답을 넘길 수 있습니다.");
    if (dropped || s.superseded_by || pending.audience !== agentAudience(s)) throw changed();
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

// 담당 교체·복원·하네스 전환의 공통 잠금 순서다. 옛 실행의 마지막 보고나 초대 변경이 덮어쓴 번호를 쓰지 않는다.
async function lockHistory(db: Db, id: string, owner: string, pending: AgentHandoff) {
  const result = await db.query(`SELECT s.*, (SELECT conv_uuid FROM org_node_session_map m
      WHERE m.tenant_id=s.tenant_id AND m.box_id=s.id AND m.owner=s.owner) AS node_conversation
    FROM org_session_state s WHERE s.id=$1 AND s.tenant_id=$2 AND s.owner=$3 AND s.superseded_by IS NULL FOR UPDATE OF s`,
    [id,workspace(),owner]);
  const row = result.rows[0];
  if (!row) throw changed();
  const s = rowToState(row);
  if (pending.audience !== agentAudience(s)) throw changed();
  const mapped = s.claude_session_id || row.node_conversation || convIdFromTranscriptPath(s.harness,s.transcript_path);
  return { s, mapped };
}

/** 인계를 취소할 때 이미 바꿔 둔 사본을 다른 파일로 바꿔치기하지 않는다. */
export async function confirmAgentUndo(db: Db, id: string, owner: string, pending: AgentHandoff) {
  if (!pending.prepared) return;
  const {mapped}=await lockHistory(db,id,owner,pending);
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

// 실행기가 첫 발화 전에도 번호를 발급한다. 원본을 읽지 못했다는 이유만으로 새 대화를 만들면 안 된다.
async function checkUnused(db: Db, s: SessionState, mapped: string | null) {
  const busy = s.last_run_state || s.stop_note?.why === "asking" || s.stop_note?.why === "done";
  if (busy || (await db.query(`SELECT 1 FROM session_run r WHERE r.tenant_id=$1 AND r.owner=$3
      AND r.session_id=COALESCE((SELECT origin_id FROM session_entry WHERE tenant_id=$1 AND session_id=$2 AND owner=$3),$2)
    UNION ALL SELECT 1 FROM org_session_outbox WHERE tenant_id=$1 AND session_id=$2
    UNION ALL SELECT 1 FROM org_session_conv WHERE tenant_id=$1 AND box_id=$2
      AND (conv_uuid IS DISTINCT FROM $4 OR continues IS NOT NULL)
    UNION ALL SELECT 1 FROM session_log WHERE tenant_id=$1 AND session_id IN ($2,$4) AND bytes>0 LIMIT 1`,
    [workspace(),s.id,s.owner,mapped])).rowCount) throw new HttpError(409,
      "이 대화의 이전 기록을 확인할 수 없습니다. 이전 담당으로 되돌린 뒤 대화 기록을 확인해 주세요.");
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
