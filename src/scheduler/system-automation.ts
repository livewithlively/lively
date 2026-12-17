// 시스템 자동화의 정의는 코드가 소유한다. org_cron은 기존 주기, 켬/끔, 의뢰자,
// 실패 이력을 보존하는 워크스페이스별 설정이다. 기존 행을 복제하거나 다시 심지 않는다.
// 같은 액션을 직접 예약한 행은 이름까지 일치하지 않는 한 워크스페이스 소유다.
const definitions = new Map([
  ["distill-sources-headless", "distill_sources_headless"],
  ["distill-lanes", "distill_sources_headless"],
  ["distill-local-files", "distill_sources_headless"],
  ["classify-knowledge-headless", "classify_knowledge_headless"],
  ["classify-unmapped-knowledge", "classify_knowledge"],
  ["run-managers", "run_managers"],
  ["refresh-all-domainmap", "refresh_all"],
  ["refresh-provision-bases", "refresh_bases"],
  ["map-unmapped-domains", "map_unmapped"],
  ["keepalive-managed-sessions", "ensure_managed_sessions"],
  ["preview-reconcile", "preview_reconcile"],
  ["wikilink-sweep", "wikilink_sweep"],
  ["canary-upstream", "run_canary"],
  ["derive-touches", "derive_activity_touches"],
]);

const systemActions = new Set([...definitions.values(), "node_action"]);
export function isSystemAction(action: string): boolean { return systemActions.has(action); }

export type SystemAutomation = { kind: "system"; definition: string; binding: string };
export type WorkspaceAutomation = { kind: "workspace"; id: string };
type Schedule = { id: string; action: string; params?: Record<string, unknown> | null };

export function automationOf(job: Schedule): SystemAutomation | WorkspaceAutomation {
  if (definitions.get(job.id) === job.action)
    return { kind: "system", definition: job.id, binding: job.id };
  if (job.action === "node_action" && job.params?.action_key === "storage.evict"
      && /^nodeact-.+-storage-evict$/.test(job.id))
    return { kind: "system", definition: "storage.evict", binding: job.id };
  return { kind: "workspace", id: job.id };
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
