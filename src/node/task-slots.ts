// 한 컴퓨터가 한꺼번에 맡는 위탁의 수(#6830) — 순수. 컴퓨터의 주인과 관리자가 설정에서 정하고(org_node.task_slots), 비워 두면 기본값을 따른다.
//  노드 작업(저장소 정리)과 사람이 연 세션은 세지 않는다. 중앙 컴퓨터의 수는 여기 것이 아니다(task-scheduler.capCentral).
export const TASK_SLOTS_MAX = 16;

const seed = (v: string | undefined, dflt: number): number => Math.max(0, Number(v ?? dflt));
const MEMBER = seed(process.env.LIVELY_MEMBER_TASK_CAP, 1), WORKER = seed(process.env.LIVELY_WORKER_TASK_CAP, 2);
const valid = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= TASK_SLOTS_MAX;

/** 정하지 않은 컴퓨터가 따르는 수. kind = org_node.kind. */
export const defaultTaskSlots = (kind: string): number => (kind === "worker" ? WORKER : MEMBER);
/** 이 컴퓨터가 지금 한꺼번에 맡는 수. 0 = 위탁을 받지 않는다. 칸이 없거나(배포 중) 값이 이상하면 기본값이다. */
export const taskSlotsOf = (n: { kind: string; task_slots?: number | null }): number => (valid(n.task_slots) ? n.task_slots : defaultTaskSlots(n.kind));
/** 설정에서 보낸 값. null = 기본값을 따른다. 받을 수 없는 값이면 undefined. */
export const parseTaskSlots = (v: unknown): number | null | undefined => (v === null || valid(v) ? v : undefined);
