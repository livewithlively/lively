// 시스템 자동화의 정의는 코드가 소유한다(앱의 예약 선언 system). org_cron은 기존 주기, 켬/끔, 의뢰자,
// 실패 이력을 보존하는 워크스페이스별 설정이다. 기존 행을 복제하거나 다시 심지 않는다.
// 같은 액션을 직접 예약한 행은 이름까지 일치하지 않는 한 워크스페이스 소유다.
import { jobs } from "../apps/providers/jobs.js";

const systemOf = (action: string) => jobs.find((job) => job.key === action)?.system;
export function isSystemAction(action: string): boolean { return !!systemOf(action); }

export type SystemAutomation = { kind: "system"; definition: string; binding: string };
export type WorkspaceAutomation = { kind: "workspace"; id: string };
type Schedule = { id: string; action: string; params?: Record<string, unknown> | null };

export function automationOf(job: Schedule): SystemAutomation | WorkspaceAutomation {
  const system = systemOf(job.action);
  const definition = system?.ids?.includes(job.id) ? job.id : system?.named?.(job);
  return definition ? { kind: "system", definition, binding: job.id } : { kind: "workspace", id: job.id };
}

export type AutomationView = "workspace" | "system" | "all";

export function schedulesFor<T extends Schedule>(jobs: readonly T[], view: AutomationView = "workspace") {
  return jobs.flatMap((job) => {
    const automation = automationOf(job);
    return view === "all" || automation.kind === view ? [{ ...job, automation }] : [];
  });
}

// 같은 시스템 정의의 서로 다른 워크스페이스 설정은 실행 잠금을 공유하지 않는다.
export function executionKey(tenant: string | undefined, job: Schedule): string {
  return JSON.stringify([tenant, automationOf(job).kind, job.id]);
}
