// 종료를 요청한 뒤 노드 응답이 오는 사이에도 같은 대화가 다른 자리에서 다시 열릴 수 있다.
// 노드 통신 중 복원 줄이나 DB 잠금을 잡지 않는다. 응답이 왔을 때 같은 실행이면 한 번에 닫는다.
import { isDeepStrictEqual } from "node:util";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { deleteSessionState, markSessionEnded } from "../sessions/session-state.js";
import { retireSessionTokens, sessionTokenLabels } from "../terminal/profiles.js";
import { revokeLease } from "./execution-lease.js";
import { workspace } from "./session-asset-access.js";
import { endSessionAssets } from "./session-assets.js";

type Target = { nodeId?: string | null; owner?: string; created?: number | null };
type Options = { forget?: boolean; stopBy?: string; cutLease?: boolean; offline?: boolean };
const changed = () => new HttpError(409, "이 대화가 다른 자리에서 열렸거나 실행이 바뀌었습니다. 새로고침한 뒤 다시 시도해 주세요.");

async function generation(id: string, tenant: string, remote: boolean, db: Db, lock: boolean) {
  const guard = lock ? " FOR UPDATE" : "";
  const args = [id, tenant];
  const state = (await db.query<{ owner: string; node_id: string | null; created: string | null; report_id: string | null }>(
    `SELECT owner,node_id,created,harness,superseded_by,end_note->>'reportId' AS report_id FROM org_session_state
      WHERE id=$1 AND tenant_id=$2${guard}`, args)).rows[0];
  // 이전 판에서 연 일반 세션은 선택 표나 세션 자격 칸이 없어도 보관할 수 있다.
  const present = (await db.query("SELECT to_regclass('org_session_assets') IS NOT NULL AS present")).rows[0].present;
  const assets = present ? (await db.query<{ run_id: string }>(
    `SELECT run_id,revision,xmin::text AS edition FROM org_session_assets
      WHERE session_id=$1 AND tenant_id=$2${guard}`, args)).rows[0] : undefined;
  const lease = remote ? (await db.query<{ node_id: string; attempt: string; active: boolean }>(
    `SELECT node_id,attempt,revoked_at IS NULL AS active FROM org_execution_lease
      WHERE run_ref=$1 AND tenant_id=$2${guard}`, args)).rows[0] : undefined;
  const { hook, mcp } = sessionTokenLabels(id);
  // 신원 표는 웍스 공용이다. 새 자격은 이름과 서버가 발급한 대화·웍스가 모두 맞아야 한다.
  const tokens = (await db.query<{ token_hash: string; label: string }>(
    `SELECT token_hash,label FROM auth_token t WHERE label IN ($3,$4) AND revoked_at IS NULL
       AND (to_jsonb(t)->>'session_scope' IS NULL OR
         (to_jsonb(t)->'session_scope'->>'sessionId'=$1 AND to_jsonb(t)->'session_scope'->>'workspaceId'=$2))
       ORDER BY token_hash${guard}`, [id,tenant,hook,mcp])).rows;
  return { state, assets, lease, tokens };
}

export async function prepareSessionTermination(id: string, expected: Target = {}) {
  const tenant = workspace();
  const first = await generation(id, tenant, !!expected.nodeId, itemsPool, false);
  const { state } = first;
  // 중앙에서 직접 내리려는 판이 이미 원격 노드로 옮겨졌다면 그 노드의 자격은 건드리지 않는다.
  if (expected.nodeId === undefined && state?.node_id && !(await import("../node/registry.js")).isSelfNode(state.node_id)) throw changed();
  if (expected.owner !== undefined && state?.owner !== expected.owner ||
      expected.nodeId !== undefined && state && state.node_id !== expected.nodeId ||
      expected.created !== undefined && Number(state?.created) !== Number(expected.created)) throw changed();
  return async (opts: Options = {}): Promise<void> => {
    if (workspace() !== tenant) throw changed();
    await withTx(async client => {
      const now = await generation(id, tenant, !!expected.nodeId, client, true);
      // 같은 실행 번호와 설정 판으로 복원할 때도 자격과 자산 행은 새로 발급한다.
      // 공용 로그인 대화는 별도 자격·자산이 없어도 같은 초에 다시 열면 종료 보고 번호가 바뀐다.
      if (!isDeepStrictEqual(first.state, now.state) ||
          !isDeepStrictEqual(first.assets, now.assets) ||
          now.tokens.some(t => !first.tokens.some(p => p.token_hash === t.token_hash)) ||
          now.lease?.active && (now.lease.attempt !== first.lease?.attempt || now.lease.node_id !== expected.nodeId)) throw changed();
      const l = now.lease;
      const cut = opts.cutLease && l?.active && await revokeLease(client, {
        run: id, attempt: l.attempt, place: { kind: "node", id: l.node_id },
      });
      if (opts.offline && !cut && !opts.forget) {
        throw new HttpError(503, "그 컴퓨터(" + expected.nodeId + ")가 연결돼 있지 않아 이 세션을 멈출 수 없습니다. 그 컴퓨터가 켜지면 다시 시도해 주세요.");
      }
      await retireSessionTokens(id, { client, tokens: now.tokens });
      // 자산의 종료 증명은 이 시점의 소유자 행이 필요하다. 완전 삭제도 이 확인 뒤에만 한다.
      if (now.assets) await endSessionAssets(id, now.assets.run_id, client);
      if (opts.forget) await deleteSessionState(id, client);
      else if (opts.stopBy && state) await markSessionEnded(id, { why: "stop", by: opts.stopBy }, {}, undefined, client);
    });
  };
}
