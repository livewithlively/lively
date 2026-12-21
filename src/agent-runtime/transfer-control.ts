// #6686. 중앙이 발급하는 이동 계획. 도구가 원래 세션을 종료할 수 있는 경로는 없다.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { currentWorkspaceId } from "./ports.js";
import { samePlace, transfers, type Attempt, type MoveRequest, type TransferHost, type Transfer } from "./turn-transfer.js";
import { HttpError } from "../http-error.js";
import { attemptCanWrite, finishTransferSource, pendingTransfers, transferFor, transferJournal } from "./turn-transfer-store.js";
import { one, itemsPool } from "../db/client.js";

export interface TransferBackend extends TransferHost {
  // 인증된 런타임의 로컬 연결만 허용한다. 입력으로부터 계정, 공유 범위, 실행 번호를 받지 않는다.
  resolve(session:string):Promise<Attempt|null>;
  relayAvailable(a:Attempt,need:MoveRequest):Promise<boolean>;
  resizeAvailable(a:Attempt,need:MoveRequest):Promise<boolean>;
}

// 설치되지 않은 노드나 네이티브 셸에는 임의 실행을 위탁하지 않는다.
// 팩터리는 현재 요청의 워크스페이스에서만 호스트를 찾는다.
let backend: (workspace:string)=>TransferBackend|null=()=>null;
export function bindTransferBackend(resolve:typeof backend) { backend=resolve; }

export function transferEnabled() {
  try { return backend(currentWorkspaceId()) !== null; } catch { return false; }
}

export async function assessMove(a:Attempt,q:MoveRequest,h:Pick<TransferBackend,"relayAvailable"|"resizeAvailable">) {
  if (q.destination && samePlace(a.place,q.destination)) return "already-here";
  if (!q.destination && q.tools.length && await h.relayAvailable(a,q)) return "use-relay";
  if (!q.destination && !q.os && !q.tools.length && (q.memMb||q.cpus) && await h.resizeAvailable(a,q)) return "use-resize";
  return "move";
}
function publicPlan(m:Transfer) {
  return {status:m.stage, plan:m.id, destination:m.to.place, expiresAt:m.seat.expiresAt};
}
export async function requestTransfer(session:string, run:string|undefined, owner:string|undefined, need:MoveRequest) {
  const workspace=currentWorkspaceId();
  const h=backend(workspace);
  if (!h) return {status:"unsupported"};
  const a=await h.resolve(session);
  if (!a || a.workspace!==workspace || (run ? (a.run!==run) :
      (a.run!==session || a.identity!==owner || a.conversation!==session))) return {status:"unavailable"};
  // 두 번째 이동부터 시도 번호는 새로 받은 번호다. 실제 열린 작업은 실행 토큰과 장부 양쪽에서 확인한다.
  if (run) {
    const job=await one(itemsPool,`SELECT j.id FROM org_agent_job j JOIN org_agent_run_segment s ON j.run_segment=s.id
      WHERE j.session_id=$1 AND s.run_id=$2 AND s.state='running' AND j.status='running' AND NOT j.cancel_requested`,[session,run.slice(1)]);
    if (!job) return {status:"unavailable"};
  }
  const previous=await transferFor(a);
  if (previous && previous.from.attempt===a.attempt) {
    return isDeepStrictEqual(previous.request,need) ? publicPlan(previous) : {status:"already-planned"};
  }
  if (!await attemptCanWrite(a)) return {status:"unavailable"};
  // 2분 안에 같은 사유로 방금 떠난 컴퓨터를 다시 찾으면 자동 왕복을 막는다.
  if (previous && previous.request.reason===need.reason && previous.created+120_000>h.now() &&
      (!need.destination || samePlace(need.destination,previous.from.place))) return {status:"cooldown"};
  const status=await assessMove(a,need,h);
  if (status!=="move") return {status};
  const move=await transfers(transferJournal(),h).plan(randomUUID(),randomUUID(),a,need);
  return move ? publicPlan(move) : {status:"unavailable"};
}

// 턴 완료 후에만 호출한다. 이동 예약이 없으면 원래 완료 처리를 그대로 진행한다.
// 기존 시도가 이미 무효화되었다면 늦은 결과는 완료로 처리하지 않는다.
export async function transferAtBoundary(source:{session:string}|{job:number}) {
  const h=backend(currentWorkspaceId());
  if (!h) return false;
  const id="session" in source ? source.session :
    (await one(itemsPool,"SELECT session_id FROM org_agent_job WHERE id=$1",[source.job]))?.session_id;
  if (typeof id!=="string") return false;
  const a=await h.resolve(id);
  if (!a || a.workspace!==currentWorkspaceId()) return false;
  const m=await transferFor(a);
  if (!m || m.from.attempt!==a.attempt) return false;
  const result=await transfers(transferJournal(),h).advance(m.id).catch(()=>"unknown");
  if ("job" in source) {
    // 결과 보고는 재시도 기회가 한정되어 있다. 저장 전이면 인계를 철회하고 원래 결과를 기록한다.
    // 이미 인계했다면 늦은 결과를 차단한다. DB가 불명확할 때만 판에서 다시 보고한다.
    const owner=await finishTransferSource(a,m,h);
    if (owner==="retry") throw new HttpError(503,"실행권을 확인할 수 없어 완료 처리를 재시도합니다.");
    return owner==="moved";
  }
  return result!=="absent" && result!=="aborted";
}


// 재기동 후에는 이미 저장이 끝나 실행권이 넘어간 이동만 자동으로 잇는다.
// 예약만 있는 턴은 아직 작업 중일 수 있다. 만료 전까지 턴 완료 보고를 기다린다.
export async function recoverTransfers() {
  const h=backend(currentWorkspaceId());
  if (!h) return;
  const controller=transfers(transferJournal(),h);
  for (const m of await pendingTransfers()) {
    if (m.stage==="reserved" && m.seat.expiresAt>h.now()) continue;
    await controller.advance(m.id).catch(()=>undefined);
  }
}
