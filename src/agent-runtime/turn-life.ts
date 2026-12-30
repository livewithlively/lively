// 대화 입력의 보고 순서와 실행의 수명. 프롬프트 내용·시간 차로 중복을 추정하지 않는다.
import type {Transfer} from "./turn-transfer.js";
export interface RunningTurn {
  state: "running" | "waiting" | "finishing";
  event: string;
  request?:string;
  attempt?: string;
  inputHere?: boolean;
  agent: string | null;
  node: string | null;
  harness: string;
  audience: string;
}
export type RequestLink = {responseRef?:string; request?:string; kind?:"request"|"supplement"|"approval"};
export type TurnNotice =
  | { action: "submit"; event: string; responseRef?:string; request?:string; kind?:RequestLink["kind"]; attempt?: string; agent: string | null; node: string | null; harness: string; audience: string; repeated?: boolean }
  | { action: "phase"; request?:string; event?: string; attempt?: string; phase: string; bg?: number | null; waits?: boolean; hold?: boolean }
  | { action: "cancel" | "failed" | "done"; event?: string }
  | { action: "move" | "retry"; event: string; node: string | null; harness: string; repeated?: boolean;
      boundary?: { from?: string | null; before?: string; attempt?: string; created: number } };

/** 자리를 확정하기 전에는 원래 구간이 열린 채다. 독립 업무는 종전 업무 실행 기록에만 남긴다. */
export function transferNotice(m: Transfer, workspace: string): Extract<TurnNotice,{action:"move" | "retry"}> | null {
  const {from, to} = m;
  if (m.stage !== "running" || !m.id || !from.attempt || !to.attempt || from.attempt === to.attempt || m.lost?.idle || m.lost?.over || !Number.isFinite(m.created)
    || from.workspace !== workspace || to.workspace !== workspace || !from.run
    || from.run !== from.conversation || from.run !== to.run || to.run !== to.conversation
    || !from.identity || to.identity !== from.identity || to.audience !== from.audience) return null;
  return {
    action: m.lost ? "retry" : "move", event:"move:"+m.id, harness:to.harness,
    node:to.place.kind === "node" ? to.place.id : null,
    boundary:{from:from.place.kind === "node" ? from.place.id : null, before:from.attempt, attempt:to.attempt, created:m.created},
  };
}
export type TurnTransition = "ignore" | "start" | "replace" | "supplement" | "approval" | "move" | "retry"
  | "waiting" | "running" | "finishing" | "done" | "cancel" | "failed";

export function turnTransition(current: RunningTurn | null, n: TurnNotice): TurnTransition {
  if ((n.action === "phase" || n.action === "submit") && n.attempt && current?.attempt && n.attempt !== current.attempt)
    return "ignore";
  // 구판은 시도 번호를 보내지 않는다. 이동 전 입력의 늦은 보고를 버리고, 이 자리에서 새로 받은 입력부터 다시 받는다.
  if (n.action === "phase" && current?.attempt && !n.attempt && !(current.inputHere && n.event === current.event))
    return "ignore";
  if (n.action === "submit" || n.action === "move" || n.action === "retry") {
    if (n.repeated || current?.event === n.event) return "ignore";
    if (!current) return n.action==="submit" && (!n.kind || n.kind==="request") ? "start" : "ignore";
    if (n.action !== "submit") return n.action;
    const other=!!n.request && n.request!==current.request;
    const reply=n.kind==="approval" || n.kind==="supplement";
    if(reply && (other || (n.kind==="approval" && current.state!=="waiting"))) return "ignore";
    if (current.audience !== n.audience || current.agent !== n.agent) return reply ? "ignore" : "replace";
    // 번호가 없는 이전 훅은 하던 대화를 계속한다. 대기·마무리 중에도 새 번호는 독립 요청이다.
    if (other) return "start";
    if (current.state==="finishing") return reply ? "ignore" : "replace";
    if (n.kind==="request" && n.request && n.request===current.request) return "ignore";
    if (current.node !== n.node || current.harness !== n.harness) return "move";
    return n.kind==="supplement" ? "supplement" : current.state === "waiting" ? "approval" : "supplement";
  }
  if (n.action==="phase" && n.request && current?.request && n.request!==current.request) return "ignore";
  if (!current || (n.event && current.event !== n.event && current.request!==n.event)) return "ignore";
  if (n.action !== "phase") return n.action;
  if (n.hold) return "running";
  if (n.phase === "idle") return n.bg && n.bg > 0 && n.waits !== false ? "finishing" : "done";
  if (n.phase === "waiting") return current.state === "waiting" ? "ignore" : "waiting";
  return n.phase === "busy" && current.state !== "running" ? "running" : "ignore";
}
