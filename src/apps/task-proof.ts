import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export type Check = { id:number; name:string; done:boolean };
export interface Evidence {
  state: string; visible: boolean; assigned: boolean; hasResult: boolean;
  /** 구성원이 검토를 맡긴 실행인가. 결과만 남기고, 맡은 담당이 과업의 담당자여도 완료하지 않는다. */
  asked?: boolean;
  /** 이 실행에 과업을 완료할 권한이 있나. null = 실행 권한을 이미 닫아 확인하지 못했다 — 사람이 검토한다. */
  canComplete: boolean | null;
  rule: ReturnType<typeof checklistRule> | null; items: Check[]; open: boolean; unchanged: boolean;
}
export type TaskProof = { proof:"recorded"|"review"|"completed"|"restricted"|"failed"; checks:number; total:number };

// 요청 후 항목이 사라지거나 뜻이 달라져도 남은 항목만으로 완료되지 않는다. 순서와 체크 여부는 정의가 아니다.
export function checklistRule(items: readonly Check[]) {
  const entries = items.map(item => [Number(item.id),item.name] as const).sort((a,b) => a[0]-b[0]);
  return { kind:"checklist" as const, definition:createHash("sha256").update(JSON.stringify(entries)).digest("hex") };
}

/** 실행을 시작할 때 읽은 과업. 끝난 뒤 이 값과 비교해 그 사이 맡긴 내용이 달라졌는지 본다.
 *  상태 · 순서 · 기한 · 중요도를 바꾼 것은 맡긴 내용이 달라진 것이 아니다. */
export type TaskBasis = { content:string; rule:string|null };
export const taskContent = (t: { id:number|string; name:string; description:string|null }): string =>
  createHash("sha256").update(JSON.stringify([Number(t.id),t.name,t.description ?? ""])).digest("hex");

export function checkProof(input: Evidence): TaskProof {
  const total = input.items.length, checks = input.items.filter(item => item.done === true).length;
  const result = (proof: TaskProof["proof"]) => ({ proof, checks, total });
  if (input.state !== "done") return result("failed");
  if (input.visible && input.asked) return result("recorded");
  if (!input.visible || !input.assigned || input.canComplete === false) return result("restricted");
  if (!input.open) return result("recorded");
  if (input.canComplete === null || !input.hasResult || !input.unchanged || !total || checks !== total ||
      !isDeepStrictEqual(input.rule,checklistRule(input.items))) return result("review");
  return result("completed");
}
