// 노드 작업 잡 · 수동 실행의 손잡이(#6097) — 노드 화면 API(node/routes)와 크론 도구(capabilities/cron 의 켜기/끄기)가 **같은 술어**를 쓴다.
//
//  권한(설계 v3 — 노드 자동화 두 규칙)
//   · 개인 노드(shared=false): 켜기 · 기준 바꾸기 · 지금 정리 = 그 주인만. 끄기 = 주인 ∪ 관리자 ∪ 잡의 의뢰자(좁히는 방향).
//   · 공유 노드(shared=true): 주인 ∪ 관리자(게이트웨이 저장소 정책을 관리자가 정하는 것과 같은 수준).
//   · 정리 상세(plan · evicted — 프로젝트 경로가 실린다)는 개인 노드면 주인만, 공유 노드면 주인 ∪ 관리자.
//     수치(결과 줄 · 보고서 범주 합)는 주인 ∪ 관리자.
//  실행 신원은 언제나 **지금의 주인**이다(개인 노드 잡은 주인 이름으로만 돈다 — node-pin.pinFireVerdict).
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http/rest-util.js";
import { cronChanged, getCronJobState, insertCronJobIfAbsent, updateCronJob, type CronJobRow, type CronJobState } from "../org/cron-store.js";
import { getNode, type OrgNode } from "../node/store.js";
import { nodeSupportsAction, NODE_ACTION_CONTRACT } from "../node/protocol.js";
import { createActionTask, ACTION_PROFILE } from "../node/task-store.js";
import { pinHandleAllowed } from "./node-pin.js";
import { toPinNode } from "./node-pin-store.js";
import { evictJobId, EVICT_INTERVAL_SEC } from "./node-action-defaults.js";

export type HandleKind = "narrow" | "widen";

/** (순수) 정리 상세(경로가 실린 plan · evicted)를 읽을 수 있나. */
export function artifactReadAllowed(o: { node: Pick<OrgNode, "owner_member" | "shared">; actor: string; admin: boolean; name: string }): boolean {
  if (!o.actor) return false;
  const isOwner = !!o.node.owner_member && o.node.owner_member === o.actor;
  if (o.name === "report") return isOwner || o.admin;
  return o.node.shared === true ? (isOwner || o.admin) : isOwner;
}

function assertHandle(node: OrgNode, actor: string, admin: boolean, kind: HandleKind, requester = ""): void {
  if (!pinHandleAllowed({ action: "node_action", node: toPinNode(node), actor, admin, requester, kind })) {
    throw new HttpError(403, kind === "widen"
      ? (node.shared === true ? "공유 컴퓨터의 정리는 그 주인과 관리자만 바꿀 수 있습니다" : "개인 컴퓨터의 정리는 그 주인만 켜거나 바꿀 수 있습니다")
      : "이 컴퓨터의 정리를 끌 권한이 없습니다");
  }
}

const num = (v: unknown, lo: number, hi: number): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
};

/** (순수) 사람이 준 기준 → 잡 params 에 넣을 값. 범위 밖은 400. 빈 값(null · "")은 «기본(디스크 비례)» 으로 되돌린다. */
export function parseEvictThresholds(b: Record<string, unknown>): { ok: true; set: Record<string, number>; clear: string[] } | { ok: false; message: string } {
  const set: Record<string, number> = {};
  const clear: string[] = [];
  for (const [k, lo, hi] of [["pressure_free_gb", 1, 10_000], ["target_free_gb", 1, 10_000], ["idle_days", 1, 365]] as const) {
    if (!(k in b)) continue;
    const raw = b[k];
    if (raw === null || raw === "") { clear.push(k); continue; }
    const v = num(raw, lo, hi);
    if (v === undefined) return { ok: false, message: `${k} 는 ${lo}~${hi} 사이 숫자여야 합니다` };
    set[k] = v;
  }
  const p = set.pressure_free_gb, t = set.target_free_gb;
  if (p !== undefined && t !== undefined && t < p) return { ok: false, message: "목표(target_free_gb)는 시작 기준(pressure_free_gb) 이상이어야 합니다" };
  return { ok: true, set, clear };
}

/** 그 노드의 정리 잡(없으면 null). */
export async function evictJobOf(nodeId: string): Promise<CronJobState | null> {
  return (await getCronJobState(evictJobId(nodeId)).catch(() => undefined)) ?? null;
}

/**
 * 자동 정리 켜기/끄기 · 기준 바꾸기(노드 화면). 잡이 없으면(사람이 지웠거나 옛 kit 이라 아직 안 깔림) 켤 때 만든다.
 *  켜는 쪽 · 기준을 바꾸는 쪽은 넓히는 방향(widen), 끄기만은 좁히는 방향(narrow).
 */
export async function setNodeEvictAuto(o: {
  nodeId: string; actor: string; admin: boolean; enable?: boolean; thresholds?: Record<string, unknown>;
}, checked?: CronJobState): Promise<CronJobRow> {
  const node = await getNode(o.nodeId);
  if (!node) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다.");
  if (!node.owner_member) throw new HttpError(409, "주인이 정해지지 않은 컴퓨터라 저장 공간을 정리할 수 없습니다. 관리자에게 문의해 주세요.");
  // 목록에서 고른 예약을 다시 읽으면 같은 번호에 새로 저장한 담당의 설정까지 바꿀 수 있다.
  const existing = checked ?? await evictJobOf(node.id);
  if (existing && (existing.id !== evictJobId(node.id) || existing.action !== "node_action" ||
      existing.params?.node !== node.id || existing.params?.action_key !== "storage.evict"))
    throw cronChanged();
  const th = o.thresholds ? parseEvictThresholds(o.thresholds) : { ok: true as const, set: {}, clear: [] };
  if (!th.ok) throw new HttpError(400, th.message);
  const changesThresholds = Object.keys(th.set).length > 0 || th.clear.length > 0;
  const narrowOnly = o.enable === false && !changesThresholds;
  const requester = typeof existing?.params?.requester === "string" ? String(existing.params.requester) : "";
  assertHandle(node, o.actor, o.admin, narrowOnly ? "narrow" : "widen", requester);

  const prev = (existing?.params ?? {}) as Record<string, unknown>;
  const params: Record<string, unknown> = { ...prev, node: node.id, action_key: "storage.evict", requester: node.owner_member };
  for (const k of th.clear) delete params[k];
  Object.assign(params, th.set);
  const enable = o.enable ?? (existing ? !!existing.enabled : true);
  //  켜는 사람이 곧 켠 사람이다(개인 노드에선 주인뿐 — 위 판정). 끄기만이면 켠 사람 표시는 그대로 둔다.
  if (!narrowOnly && (enable && (!existing || !existing.enabled))) params.enabled_by = o.actor;
  if (!existing) {
    const made = await insertCronJobIfAbsent({
      id: evictJobId(node.id), label: `저장소 자동 정리 — ${node.name || node.id}`, action: "node_action",
      params: JSON.stringify({ ...params, enabled_by: enable ? o.actor : (params.enabled_by ?? o.actor) }),
      interval_sec: EVICT_INTERVAL_SEC, cron_expr: null, enabled: enable,
      note: "노드 화면에서 켰다(#6097). 다시 만들 수 있는 파생물(node_modules · 빌드 결과물)만 지운다.", run_once: false, actor: o.actor,
    });
    if (made) return made;
    // 없는 잡으로 검사한 뒤 만들어진 값에는 그 설정을 덮어쓰지 않는다.
    throw cronChanged();
  }
  return updateCronJob({
    id: evictJobId(node.id), label: null, action: null, params: JSON.stringify(params),
    interval_sec: null, cron_provided: false, cron_expr: null, enabled: enable, note: null, run_once: null, actor: o.actor,
  }, existing);
}

/** 크론 도구의 켜기/끄기(자동화 목록 토글) — 노드 화면과 같은 술어. */
export async function setNodeActionJobEnabled(o: { jobId: string; enable: boolean; actor: string; admin: boolean }, checked?: CronJobState): Promise<CronJobRow> {
  const job = checked ?? await getCronJobState(o.jobId);
  if (!job || job.id !== o.jobId || job.action !== "node_action") throw new HttpError(404, "이 컴퓨터의 자동 정리 설정을 찾을 수 없습니다.");
  const nodeId = typeof job.params?.node === "string" ? String(job.params.node) : "";
  const node = nodeId ? await getNode(nodeId) : undefined;
  if (!node) {
    //  노드가 지워졌다 — 끄기만 받는다(관리자 ∪ 의뢰자). 켤 대상이 없다.
    const requester = typeof job.params?.requester === "string" ? String(job.params.requester) : "";
    if (o.enable || !(o.admin || (requester && requester === o.actor))) throw new HttpError(403, "지워진 컴퓨터의 자동 정리는 다시 켤 수 없습니다. 끄는 것은 관리자나 처음 요청한 사람만 할 수 있습니다.");
    return updateCronJob({ id: o.jobId, label: null, action: null, params: null, interval_sec: null, cron_provided: false, cron_expr: null, enabled: false, note: null, run_once: null, actor: o.actor }, job);
  }
  if (job.params?.action_key === "storage.evict" && o.jobId === evictJobId(node.id)) {
    return setNodeEvictAuto({ nodeId: node.id, actor: o.actor, admin: o.admin, enable: o.enable }, job);
  }
  const requester = typeof job.params?.requester === "string" ? String(job.params.requester) : "";
  assertHandle(node, o.actor, o.admin, o.enable ? "widen" : "narrow", requester);
  const params = o.enable ? { ...job.params, requester: node.owner_member, enabled_by: o.actor } : null;
  return updateCronJob({ id: o.jobId, label: null, action: null, params: params ? JSON.stringify(params) : null, interval_sec: null, cron_provided: false, cron_expr: null, enabled: o.enable, note: null, run_once: null, actor: o.actor }, job);
}

/**
 * 지금 정리 · 미리보기 · 적용 · 저장 공간 보고 — 사람이 누른 노드 작업을 바로 큐에 넣는다(크론을 거치지 않는다).
 *  같은 노드에 노드 작업이 이미 대기·실행 중이면 409(유니크 인덱스).
 */
export async function runNodeActionNow(o: {
  nodeId: string; actor: string; admin: boolean;
  kind: "preview" | "apply_plan" | "report"; planTaskId?: number | null;
}): Promise<{ task_id: number; assigned: boolean }> {
  const node = await getNode(o.nodeId);
  if (!node) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다.");
  if (!node.owner_member) throw new HttpError(409, "주인이 정해지지 않은 컴퓨터라 저장 공간을 정리할 수 없습니다. 관리자에게 문의해 주세요.");
  if (o.kind === "report") {
    //  보고(수치만)는 보기와 같은 권한 — 주인 ∪ 관리자.
    if (!(node.owner_member === o.actor || o.admin)) throw new HttpError(403, "이 컴퓨터의 저장 공간을 볼 권한이 없습니다");
  } else assertHandle(node, o.actor, o.admin, "widen");
  const action = o.kind === "report" ? "storage.report" : "storage.evict";
  if (!nodeSupportsAction(node.agent_caps, action)) throw new HttpError(409, "이 컴퓨터의 라이블리가 옛 버전이라 저장 공간을 정리할 수 없습니다. 그 컴퓨터에서 라이블리를 업데이트해 주세요.");
  if (o.kind === "apply_plan") {
    const planId = Number(o.planTaskId);
    if (!Number.isInteger(planId) || planId <= 0) throw new HttpError(400, "적용할 미리보기(plan_task_id)가 없습니다");
    //  그 미리보기가 이 노드의 것이고 끝났는가 — 남의 노드 계획 번호를 넣어 엉뚱한 파일을 읽게 하지 않는다(노드도 루트 밖은 무시한다).
    const r = await itemsPool.query(`SELECT node_id, status, exec_profile, flags->>'action' AS action FROM org_task WHERE id=$1`, [planId]);
    const row = r.rows[0] as { node_id?: string; status?: string; exec_profile?: string; action?: string } | undefined;
    if (!row || row.node_id !== node.id || row.exec_profile !== ACTION_PROFILE || row.action !== "storage.evict" || row.status !== "done") {
      throw new HttpError(400, "이 컴퓨터에서 끝난 미리 보기가 없습니다. 미리 보기를 다시 실행해 주세요.");
    }
  }
  //  실행 신원 = 주인(개인 노드 규칙). 공유 노드는 누른 사람(주인 ∪ 관리자 — 위 판정)이다.
  const requester = node.shared === true ? o.actor : node.owner_member;
  const params: Record<string, unknown> = o.kind === "report"
    ? { v: NODE_ACTION_CONTRACT }
    : o.kind === "preview" ? { v: NODE_ACTION_CONTRACT, mode: "preview" }
    : { v: NODE_ACTION_CONTRACT, mode: "apply_plan", plan_task_id: Number(o.planTaskId) };
  //  자동 잡의 기준(쉬는 날 수)을 미리보기·적용에도 싣는다 — 화면이 보여 준 기준과 실제가 같게.
  const job = await evictJobOf(node.id);
  if (o.kind !== "report" && typeof job?.params?.idle_days === "number") params.idle_days = job.params.idle_days;
  const t = await createActionTask({ requester, requesterSession: null, nodeId: node.id, action, params });
  if (!t) throw new HttpError(409, "이 컴퓨터에서 이미 다른 정리가 대기 중이거나 실행 중입니다. 끝난 뒤 다시 눌러 주세요.");
  //  사람이 누른 것이라 tick 을 기다리지 않고 바로 배정해 본다(안 되면 tick 이 이어 받는다).
  const { tryAssignNow } = await import("../node/task-scheduler.js");
  const a = await tryAssignNow(t).catch(() => null);
  //  ⚠ BIGSERIAL 은 pg 가 문자열로 돌려준다 — 숫자로 내야 화면이 목록(task_id 숫자)에서 이 작업을 찾는다(못 찾으면 기다림이 안 끝난다).
  return { task_id: Number(t.id), assigned: !!a?.assigned };
}

/** 노드 화면이 그리는 한 벌 — 잡 · 최근 노드 작업(수치만) · 대기/실행 중 · 능력. */
export async function nodeStorageView(nodeId: string): Promise<Record<string, unknown>> {
  const node = await getNode(nodeId);
  if (!node) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다.");
  const job = await evictJobOf(node.id);
  const recent = await itemsPool.query(
    `SELECT id, status, flags->>'action' AS action, prompt, created_at, finished_at,
            result->>'summary' AS summary, error
       FROM org_task WHERE node_pref=$1 AND exec_profile=$2 ORDER BY id DESC LIMIT 20`, [node.id, ACTION_PROFILE]);
  const { nodeActionFeedback } = await import("../node/task-store.js");
  const runs = (recent.rows as Array<Record<string, unknown>>).map((r) => {
    let mode: string | null = null;
    try { const p = JSON.parse(String(r.prompt ?? "{}")); mode = typeof p.mode === "string" ? p.mode : (r.action === "storage.report" ? "report" : null); } catch { /* 모름 */ }
    return {
      task_id: Number(r.id), status: r.status, action: r.action, mode,
      created_at: r.created_at, finished_at: r.finished_at,
      result: nodeActionFeedback(r.summary),
      //  실패 문장은 노드의 stderr 끝일 수 있다 — 경로가 섞일 수 있어 앞 200자만(사유 낱말이 앞에 온다).
      error: typeof r.error === "string" ? r.error.slice(0, 200) : null,
    };
  });
  return {
    node: node.id, shared: node.shared === true, owner: node.owner_member,
    supports: { evict: nodeSupportsAction(node.agent_caps, "storage.evict"), report: nodeSupportsAction(node.agent_caps, "storage.report") },
    defaults_installed_at: node.action_defaults_at ?? null,
    job: job ? {
      id: job.id, enabled: !!job.enabled, interval_sec: EVICT_INTERVAL_SEC,
      pressure_free_gb: typeof job.params?.pressure_free_gb === "number" ? job.params.pressure_free_gb : null,
      target_free_gb: typeof job.params?.target_free_gb === "number" ? job.params.target_free_gb : null,
      idle_days: typeof job.params?.idle_days === "number" ? job.params.idle_days : null,
      last_run_at: job.last_run_at ?? null, last_status: job.last_status ?? null,
      last_node_action: (job.last_summary as Record<string, unknown> | null)?.node_action ?? null,
      auto_disabled_at: job.auto_disabled_at ?? null,
    } : null,
    active: runs.find((r) => r.status === "queued" || r.status === "running") ?? null,
    runs,
  };
}
