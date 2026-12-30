import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export type Check = { id:number; name:string; done:boolean };
export interface Evidence {
  state: string; visible: boolean; assigned: boolean; canComplete: boolean; hasResult: boolean;
  rule: ReturnType<typeof checklistRule> | null; items: Check[]; open: boolean; unchanged: boolean;
}
export type TaskProof = { proof:"recorded"|"review"|"completed"|"restricted"|"failed"; checks:number; total:number };

// 요청 후 항목이 사라지거나 뜻이 달라져도 남은 항목만으로 완료되지 않는다. 순서와 체크 여부는 정의가 아니다.
export function checklistRule(items: readonly Check[]) {
  const entries = items.map(item => [Number(item.id),item.name] as const).sort((a,b) => a[0]-b[0]);
  return { kind:"checklist" as const, definition:createHash("sha256").update(JSON.stringify(entries)).digest("hex") };
}

export function checkProof(input: Evidence): TaskProof {
  const total = input.items.length, checks = input.items.filter(item => item.done === true).length;
  const result = (proof: TaskProof["proof"]) => ({ proof, checks, total });
  if (input.state !== "done") return result("failed");
  if (!input.visible || !input.assigned || !input.canComplete) return result("restricted");
  if (!input.open) return result("recorded");
  if (!input.hasResult || !input.unchanged || !total || checks !== total ||
      !isDeepStrictEqual(input.rule,checklistRule(input.items))) return result("review");
  return result("completed");
}
