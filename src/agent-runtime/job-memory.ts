// 승인한 실행 구간의 상한과 지금 웍스가 허용하는 상한을 둘 다 지킨다.
// 작업이 대기하는 사이에 설정이 바뀌어도 이미 확정한 메모리 제한을 풀지 않는다.
import { itemsPool } from "../db/client.js";

export async function segmentMemoryLimit(segment:number, workspace:number):Promise<number> {
  const {rows}=await itemsPool.query<{memory:unknown}>(`SELECT p.execution->'memoryMb' AS memory
    FROM org_agent_run_segment s JOIN agent_run_policy p
      ON p.run_id='r'||s.run_id AND p.tenant_id=s.tenant_id
    WHERE s.id=$1 AND p.closed_at IS NULL AND s.ended_at IS NULL`,[segment]);
  if (!rows[0]) throw new Error("실행 구간의 메모리 제한을 확인할 수 없습니다.");
  const value=rows[0].memory;
  if (value==null) return workspace;
  if (typeof value!=="number" || !Number.isSafeInteger(value) || value<1 || value>65536) {
    throw new Error("이 실행의 메모리 상한을 확인해 주세요.");
  }
  return workspace>0 ? Math.min(value,workspace) : value;
}
