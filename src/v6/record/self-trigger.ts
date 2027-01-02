// 에이전트의 이벤트 구독·앱 요청 한 건. 시간 예약은 기존 업무의 cron을 계속 사용한다.
// 새 호출 경로를 만들어도 앱이 에이전트를 부를 수 있는 권한은 절대 추가하지 않는다.
import { isDeepStrictEqual } from "node:util";
import { appInstallations, getAppVersionHead } from "../../org/store/apps.js";
import { hasPendingDraft } from "../../apps/visibility.js";
import { asPublished } from "../../apps/app-view.js";
import { DUTY_TRIGGERS_MAX } from "../../agent-runtime/duty-format.js";
import { blockedCalls, clearBlocked } from "../../agent-runtime/blocked-calls.js";
import { appTitle, editTrigger, productSource, signalCatalog, signalSample, type SourceApp, type TriggerRow, type TriggerSpec } from "../../agent-runtime/work-trigger.js";
import { appMayCall, effectiveRequesters, type Routine } from "./agent-spec.js";
import { checkedWorkSettings, previewSettings } from "./work-limits.js";
import { managedAgent, dutyRevision, previewWorkDecision, workPermissions } from "./self-duty.js";
import { fail, gate, OWN_SCHEDULE_REVIEWER, propose, RecordError, type Def, type Input, type Q, type RecordCtx, type Row } from "./service.js";

export async function publishedSource(id: string, q?: Q, lock = false): Promise<SourceApp | null> {
  const [app] = await appInstallations([id], q ? {client:q.tx,lock} : undefined);
  if (!app || app.visibility !== "all" || !app.enabled || app.status !== "active") return null;
  // 설치를 구분하는 시각은 초 단위로 반올림하지 않는다. 재설치 전의 요청·구독은 승계하지 않는다.
  if (!hasPendingDraft(app)) return {...app, installed_at:app.installation};
  const head = await getAppVersionHead(app.id, app.published_version_no!, q?.tx);
  return head ? {...asPublished(app, head), installed_at:app.installation} : null;
}
const requesters = (agent: Row) => effectiveRequesters(agent.requesters);
const active = (agent: Row) => ["learning", "probation", "working"].includes(agent.stage);
type Entry = TriggerRow & { app_install: string };
const get = (q: Q, agent: string, key: string): Promise<Entry | null> =>
  q.one("SELECT * FROM agent_work_trigger WHERE agent_key=$1 AND key=$2", [agent, key]);
interface Change {
  key: string;
  revision: number;
  spec: TriggerSpec;
  archived: boolean;
  app_install: string;
}
function inheritedSettings(a: Row, spec: TriggerSpec, previous?: Row) {
  if (!spec.enabled) return null;
  const duty = ((a.routines ?? []) as Routine[]).find(d => d.key === spec.duty);
  if (!duty) return fail("not_found", "호출할 업무를 찾지 못했습니다.");
  return checkedWorkSettings(a,duty,spec,previous);
}

async function validated(q: Q, agent: Row, before: Entry | null, i: Input, restore?: {installation: string}): Promise<Change> {
  const key = i.trigger;
  if (typeof key !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(key)) return fail("invalid", "호출 규칙의 고정 이름을 확인해 주세요.");
  const revision = before?.revision ?? 0;
  if (revision !== i.revision) fail("stale", "다른 변경이 먼저 적용되었습니다. 최신 호출 규칙을 확인해 주세요.");
  let patch: unknown = i.patch;
  let archived = i.remove === true;
  if (i.undo !== undefined) {
    if (!Number.isSafeInteger(i.undo) || i.undo <= 0 || patch !== undefined || i.remove !== undefined) return fail("invalid", "되돌릴 변경 번호만 지정해 주세요.");
    const old = await q.one(`SELECT payload FROM change_request WHERE id=$1 AND target_id=$2 AND kind='agent_change'
      AND target_kind='agent' AND status='applied' AND payload->'work_trigger'->>'key'=$3`, [i.undo, agent.id, key]);
    if (!old || !before || old.payload.work_trigger.revision + 1 !== revision) return fail("stale", "이 호출 규칙의 마지막 변경만 되돌릴 수 있습니다.");
    patch = old.payload.before?.work_trigger?.spec;
    restore = {installation: old.payload.before?.work_trigger?.app_install};
    archived = !patch || !!old.payload.before.work_trigger.archived;
  } else if (before?.archived && !restore) return fail("bad_state", "보관한 호출 규칙은 마지막 변경을 되돌려 복구해 주세요.");
  if (archived) {
    if (!before || (i.undo === undefined && patch !== undefined)) return fail("invalid", "보관할 호출 규칙을 확인해 주세요.");
    return { key, revision, archived, app_install: before.app_install, spec: { ...before.spec, enabled:false } };
  }
  const source = (patch as { app?: unknown } | undefined)?.app ?? before?.spec.app;
  const allowed = typeof source === "string" && appMayCall(requesters(agent), source);
  const app = allowed ? await publishedSource(String(source), q) : null;
  if (restore && (!app || app.installed_at !== restore.installation)) {
    return fail("stale","호출하던 앱이 중지되거나 다시 설치되어 이전 설정을 복구할 수 없습니다.");
  }
  try {
    // 되돌리기의 patch는 해당 판 전체다. 지금 값과 합치면 나중에 넣은 실행 설정이 남는다.
    const spec = editTrigger(restore ? null : before?.spec ?? null, patch, { app, allowed, duties: agent.routines ?? [] });
    inheritedSettings(agent,spec);
    return { key, revision, archived, spec, app_install: app?.installed_at ?? before?.app_install ?? "" };
  } catch (e) {
    return fail("invalid", (e as Error).message);
  }
}

async function triggerLocked(q:Q, agent:Row, before:Entry | null, next:Change) {
  if (before?.locked) return true;
  if (!next.spec.enabled) return false;
  return !!(await q.one(`SELECT 1 FROM agent_work_trigger
    WHERE agent_key=$1 AND locked AND spec->>'app'=$2 AND spec->>'kind'=$3 AND spec->>'name'=$4 AND spec->>'duty'=$5 LIMIT 1`,
    [agent.key,next.spec.app,next.spec.kind,next.spec.name,next.spec.duty]));
}

/** 앱이 보내는 요청은 맡을 업무가 하나여야 한다. 기본 앱의 검토는 구성원이 화면에서 담당을 고르므로 여럿이 받을 수 있다. */
function requestIdentity(next: Change): string | null {
  return next.spec.kind === "request" && !productSource(next.spec.app) && next.spec.enabled && !next.archived
    ? "app-request:" + next.spec.app + ":" + next.spec.name : null;
}

async function checkReceiver(q:Q, agent:Row, next:Change, lock:boolean) {
  const id=requestIdentity(next);
  if (!id) return;
  if (lock) await q.all("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[id]);
  if (await q.one(`SELECT 1 FROM agent_work_trigger WHERE NOT archived AND spec->>'enabled'='true'
    AND spec->>'kind'='request' AND spec->>'app'=$1 AND spec->>'name'=$2
    AND app_install=$5 AND NOT (agent_key=$3 AND key=$4) LIMIT 1`,[next.spec.app,next.spec.name,agent.key,next.key,next.app_install])) {
    fail("exists","이 요청에 이미 담당 업무가 있습니다. 그 규칙을 먼저 중지해 주세요.");
  }
}

// 한 업무의 조건을 바꾸면 함께 보내지 않은 규칙에도 새 상한이 적용된다.
// 에이전트 행을 잠근 뒤 승인 시점에도 다시 검사한다. 함께 바꿀 규칙은 별도로 검사한다.
export async function checkDutyLimits(q: Q, agent: Row, duty?: string, changes: readonly Change[] = [], previous?: Row) {
  const duties = ((agent.routines ?? []) as Routine[]).filter(d => d.enabled !== false && (!duty || d.key === duty));
  if (!duties.length || !active(agent)) return;
  for (const d of duties) if (d.task_id && !(await (await import("../../agent-runtime/event-queue.js")).canWorkOnTask(agent.key,d.task_id))) {
    fail("forbidden","이 담당이 맡을 수 있는 과업을 지정해 주세요.");
  }
  // 승인 대기 중 에이전트의 모델이 바뀔 수 있으므로 확정할 때 상속 결과를 다시 검사한다.
  for (const d of duties) if (duty || d.execution?.readOnly || d.execution?.model || d.execution?.hooks?.length) checkedWorkSettings(agent,d,undefined,previous);
  if (!(await q.one("SELECT to_regclass('agent_work_trigger') IS NOT NULL AS ready"))?.ready) return;
  const replaced = new Set(changes.map(c => c.key));
  // 한 번 지운 앱은 같은 이름·같은 판을 다시 설치해도 이전 요청을 이을 수 없다.
  const rows = await q.all(`SELECT t.key,t.spec FROM agent_work_trigger t
    JOIN org_app a ON a.id=t.spec->>'app' AND extract(epoch FROM a.installed_at)::text=t.app_install
    WHERE t.agent_key=$1 AND NOT t.archived AND t.spec->>'enabled'='true' AND t.spec->>'duty'=ANY($2::text[])
    ORDER BY t.key`, [agent.key, duties.map(d => d.key)]);
  for (const row of rows) {
    if (replaced.has(row.key)) continue;
    try {
      inheritedSettings(agent, row.spec, previous);
    } catch (e) {
      if (e instanceof RecordError && e.code === "invalid") return fail("invalid", `호출 규칙 ‘${row.key}’의 설정을 확인해 주세요. ${e.message}`);
      return fail("invalid", `호출 규칙 ‘${row.key}’의 실행 조건이 업무 범위를 벗어납니다. 이 규칙도 함께 변경해 주세요.`);
    }
  }
}

// 미리보기와 실제 등록은 가상의 변경 후 업무에서 똑같이 계산한다. 다른 업무의
// 호출을 가져오거나 같은 규칙을 두 번 쓰는 것은 업무를 기록하기 전에 거절한다.
export async function planDutyTriggers(q:Q, agent:Row, duty:string, raw:unknown, self:boolean, restoring:boolean) {
  if (!active(agent) || !Array.isArray(raw) || !raw.length || raw.length>DUTY_TRIGGERS_MAX) return fail("invalid","함께 바꿀 호출 규칙을 확인해 주세요.");
  const changes:Change[] = [], preview:Row[] = [], requests=new Set<string>();
  let locked=false;
  for (const item of raw) {
    if (!item || typeof item!=="object" || typeof item.trigger!=="string" || preview.some(x=>x.trigger===item.trigger) ||
        (!restoring && Object.keys(item).some(k=>!["trigger","revision","patch"].includes(k)))) {
      return fail("invalid","함께 바꿀 호출 규칙마다 한 번씩 설정을 적어 주세요.");
    }
    const before=await get(q,agent.key,item.trigger);
    if ((before && before.spec.duty!==duty) || (item.patch?.duty !== undefined && item.patch.duty!==duty)) {
      return fail("invalid","한 번에 한 업무와 해당 업무의 호출만 바꿀 수 있습니다.");
    }
    const patch=item.remove ? undefined : {...item.patch,duty};
    const next=await validated(q,agent,before,{trigger:item.trigger,revision:item.revision,patch,remove:item.remove},
      restoring ? {installation:item.installation} : undefined);
    if (next.spec.duty!==duty) return fail("invalid","이 업무의 호출을 지정해 주세요.");
    const request=requestIdentity(next);
    if (request && requests.has(request)) return fail("exists","한 요청을 받을 규칙을 하나만 지정해 주세요.");
    if (request) requests.add(request);
    await checkReceiver(q,agent,next,false);
    if (self && await triggerLocked(q,agent,before,next)) locked=true;
    const same=before && before.archived===next.archived && before.app_install===next.app_install && isDeepStrictEqual(before.spec,next.spec);
    if (!same) changes.push(next);
    preview.push({ trigger:next.key,revision:next.revision,changed:!same,before:before?.spec ?? null,
      after:next.archived ? null : next.spec,...await previewSettings(q,inheritedSettings(agent,next.spec)) });
  }
  return {changes,preview,locked};
}

export async function changeTrigger(q: Q, c: RecordCtx, i: Input, preview: boolean, sample?:unknown):Promise<Row> {
  const slack = await import("./slack-rule.js");
  if (slack.isSlackRule(i.trigger)) return slack.changeSlackRule(q,c,i,preview,sample);
  const agent = await managedAgent(q,c,i.agent,preview ? "preview" : "write");
  if (!active(agent)) return fail("agent_stopped", "이 에이전트는 지금 일하지 않습니다.");
  const before = await get(q,agent.key,String(i.trigger ?? ""));
  const existing=preview && sample!==undefined && before && i.undo===undefined && i.remove===undefined &&
    (i.patch===undefined || (i.patch && typeof i.patch==="object" && !Array.isArray(i.patch) && !Object.keys(i.patch).length));
  const next = await validated(q,agent,before,existing && before ? {...i,patch:before.spec} : i);
  const self = !!c.agent && !!c.self_run && !c.steered_by;
  const unchanged = !!before && isDeepStrictEqual(before.spec,next.spec)
    && before.archived === next.archived && before.app_install === next.app_install;
  const trial:Row={};
  if (preview && sample!==undefined) {
    const parsed=signalSample.safeParse(sample);
    if (!parsed.success || next.archived) return fail("invalid","시험할 사건의 번호와 필드를 확인해 주세요.");
    const {simulateSignal}=await import("../../agent-runtime/event-queue.js");
    // 구독 시작일은 저장된 판에서만 이어진다. 새 판은 지금 저장했을 때처럼 검사한다.
    trial.simulation=await simulateSignal({...next,revision:unchanged ? next.revision : next.revision+1,agent_key:agent.key,stage:agent.stage,locked:false,
      routines:agent.routines ?? [],requesters:agent.requesters,sponsor_member:agent.sponsor_member},
      c.member ?? "",{...parsed.data,name:next.spec.name,kind:next.spec.kind},self ? "receipt" : "sender");
  }
  if (before && unchanged) {
    return { decision: "unchanged", status: "unchanged", revision: before.revision,
      ...(preview ? { ...trial,before: before.spec, after: next.archived ? null : next.spec, ...await previewSettings(q,inheritedSettings(agent,next.spec)) } : {}) };
  }
  const check = c.agent ? await gate(q, agent,"authority",{ change:true }) : null;
  if (check?.tier === "forbidden") return fail("forbidden", "호출 규칙을 변경할 수 없습니다.");
  let why = check?.right?.tier === "pre_approval" ? "책임자가 사전 승인을 설정했습니다." : null;
  if (self && await triggerLocked(q,agent,before,next)) why="사람이 중지한 호출입니다.";
  await checkReceiver(q,agent,next,false);
  const by = c.agent && !why ? self ? OWN_SCHEDULE_REVIEWER : String(agent.sponsor_member) : null;
  if (preview) return { ...trial,decision: await previewWorkDecision(q, c, agent, i.apply, by),
    ...await previewSettings(q,inheritedSettings(agent,next.spec)), reason: why, before: before?.spec ?? null, after: next.archived ? null : next.spec, revision: next.revision };
  if (typeof i.reason !== "string" || !i.reason.trim()) return fail("reason_required", "호출 규칙을 바꾸는 이유를 적어 주세요.");
  const response = await propose(q,c,{
    kind:"agent_change", target_kind:"agent", target_id:agent.id, reason:i.reason, agent, apply:i.apply,
    payload:{ agent_id:agent.id, work_trigger:next, duty_revision:dutyRevision(agent), ...(i.undo ? { undo:i.undo } : {}) },
    own_schedule: c.agent ? { by, self, duty: next.spec.duty, why: why ?? "허용된 업무의 호출 규칙을 변경했습니다." } : null,
  });
  return { ...response, decision: response.status === "applied" ? "apply" : "review", revision: response.trigger?.revision ?? next.revision };
}

export async function applyTriggerChange(q: Q, cr: Row, by: string) {
  const agent = await q.one("SELECT * FROM agent WHERE id=$1 FOR NO KEY UPDATE",[cr.target_id]);
  if (!agent || !active(agent)) return fail("agent_stopped", "이 에이전트는 지금 일하지 않습니다.");
  if (dutyRevision(agent) !== cr.payload.duty_revision) return fail("stale", "신청 뒤에 업무가 바뀌었습니다.");
  return persistTrigger(q,agent,cr.payload.work_trigger,by,cr.proposed_by);
}

// 규칙마다 그 시점의 설치 상태와 판을 다시 본다. 업무와 트리거는 같은 트랜잭션이다.
export async function applyDutyTriggers(q:Q, agent:Row, cr:Row, by:string) {
  const changes:Change[]=cr.payload.duty_triggers;
  if (!active(agent) || !Array.isArray(changes) || !changes.length || changes.some(x=>x.spec.duty!==cr.payload.duty)) {
    return fail("invalid","업무와 함께 바뀌는 호출 규칙을 확인해 주세요.");
  }
  const before:Row[]=[], after:Row[]=[];
  // 두 업무가 같은 요청들을 서로 반대 순서로 변경해도 항상 같은 순서로 잠근다.
  const ids=changes.map(requestIdentity).filter((id):id is string=>!!id).sort();
  for (const id of ids) await q.all("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[id]);
  for (const next of changes) {
    const saved=await persistTrigger(q,agent,next,by,cr.proposed_by);
    if (saved.before) before.push(saved.before);
    after.push(saved.after);
  }
  return {before,after};
}

async function persistTrigger(q:Q,agent:Row,next:Change,by:string,author:string) {
  const before = await get(q,agent.key,next.key);
  if ((before?.revision ?? 0) !== next.revision) return fail("stale","신청 뒤에 호출 설정이 바뀌었습니다.");
  if (next.spec.enabled && !next.archived) {
    const app = await publishedSource(next.spec.app,q,true);
    if (!app || app.installed_at !== next.app_install) return fail("stale", "앱이 중지되었거나 다시 설치되었습니다.");
    try {
      editTrigger(null,next.spec,{ app, allowed: appMayCall(requesters(agent),app.id), duties:agent.routines ?? [] });
      inheritedSettings(agent,next.spec);
    } catch (e) { return fail("invalid",(e as Error).message); }
    await checkReceiver(q,agent,next,true);
  }
  const lock = !next.spec.enabled && by !== OWN_SCHEDULE_REVIEWER;
  const after = await q.one(`INSERT INTO agent_work_trigger(agent_key,key,revision,spec,app_install,locked,archived,updated_by)
    VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8) ON CONFLICT(tenant_id,agent_key,key) DO UPDATE SET
    revision=EXCLUDED.revision,spec=EXCLUDED.spec,app_install=EXCLUDED.app_install,locked=EXCLUDED.locked,
    archived=EXCLUDED.archived,updated_by=EXCLUDED.updated_by,updated_at=now()
    RETURNING key,revision,spec,locked,archived`,[agent.key,next.key,next.revision+1,JSON.stringify(next.spec),next.app_install,lock,next.archived,author]);
  await tellStopped(await q.all(`UPDATE agent_event_queue SET state='canceled',reason='changed',lease_until=NULL,updated_at=now()
    WHERE agent_key=$1 AND trigger_key=$2 AND state IN ('queued','starting') RETURNING id,to_jsonb(agent_event_queue)->'origin'->>'source' AS source`,[agent.key,next.key]));
  if (before && (before.archived !== next.archived || before.app_install !== next.app_install ||
      (["app","kind","name","duty"] as const).some(k => before.spec[k] !== next.spec[k]))) await clearBlocked(q,agent.key,[next.key]);
  return { before: before ?? null, after:after ?? fail("invalid","호출 규칙을 저장하지 못했습니다.") };
}

/** 담당이나 규칙이 바뀌어 취소된 검토를 맡긴 사람에게 알린다. origin은 표를 고치기 전에는 없는 칸이라 행 전체에서 꺼내 읽는다. */
async function tellStopped(rows:Record<string,any>[]) {
  const ids=rows.filter(r=>r.source==="person").map(r=>String(r.id));
  if (ids.length) (await import("../../agent-runtime/review-request.js")).tellStoppedLater(ids);
}

// 있어도 켜져 있지 않은 업무로 대기 신호를 넘기지 않는다. 보관한 업무가 같은 이름으로 새로 생겨도 예전 호출은 켜지지 않는다.
export async function suspendTriggers(q: Q, agent: Row, retired: boolean) {
  const duties = ((agent.routines ?? []) as Routine[]).map(d => d.key);
  const running = !active(agent) ? [] : ((agent.routines ?? []) as Routine[]).filter(d=>d.enabled!==false).map(d=>d.key);
  await q.all("SAVEPOINT stop_agent_triggers");
  try {
    await q.all(`UPDATE agent_work_trigger SET locked=locked OR $2, revision=revision+1, updated_at=now(),
      spec=jsonb_set(spec,'{enabled}','false'::jsonb) WHERE agent_key=$1 AND NOT archived AND spec->>'enabled'='true'
      AND ($2 OR NOT (spec->>'duty'=ANY($3::text[])))`,[agent.key,retired,duties]);
    await tellStopped(await q.all(`UPDATE agent_event_queue SET state='canceled',reason='removed',lease_until=NULL,updated_at=now()
      WHERE agent_key=$1 AND state IN ('queued','starting') AND ($2 OR NOT (duty_key=ANY($3::text[]))) RETURNING id,to_jsonb(agent_event_queue)->'origin'->>'source' AS source`,[agent.key,retired,running]));
    await q.all("RELEASE SAVEPOINT stop_agent_triggers");
  } catch (e) {
    if ((e as {code?:string}).code !== "42P01") throw e;
    await q.all("ROLLBACK TO SAVEPOINT stop_agent_triggers");
  }
  if (retired) await clearBlocked(q,agent.key);
}

export function registerTriggerTools(def: Def) {
  def("agent_retirement",{kind:"read",surfaces:["web"]},async (q,c,i) => {
    const agent=await managedAgent(q,c,i.agent,"read");
    return (await import("./handover.js")).retirementImpact(q,c,agent);
  });
  def("agent_connection_set",{kind:"write",surfaces:["web"]},async (q,c,i) =>
    (await import("./handover.js")).setConnection(q,c,{agent:i.agent,connection:i.connection,
      revision:i.revision,enabled:i.enabled,reason:i.reason}));
  def("agent_handover",{kind:"write",surfaces:["web"]},async (q,c,i) =>
    (await import("./handover.js")).handover(q,c,i.agent,i.successor,i.revision,i.connections,i.reason));
  const read = { kind: "read", surfaces: ["mcp","web"] } as const;
  def("agent_triggers",read,async (q,c,i) => {
    const agent = await managedAgent(q,c,i.agent,"read");
    const triggers = await q.all(`SELECT key,revision,spec,locked,archived,updated_at,app_install FROM agent_work_trigger
      WHERE agent_key=$1 ORDER BY key`,[agent.key]);
    const sources = [];
    for (const r of requesters(agent)) if (r.kind === "app" && r.id) {
      const app = await publishedSource(r.id,q);
      if (!app) continue;
      const { events, requests } = signalCatalog(app);
      if (events.length || requests.length) sources.push({ app:r.id, title:appTitle(app), events, requests });
    }
    const schedules = ((agent.routines ?? []) as Routine[]).filter(d => d.cron).map(d => ({ duty:d.key, cron:d.cron, enabled:d.enabled }));
    const {connections,revision} = await (await import("./handover.js")).retirementPlan(q,c,agent,triggers);
    const slack = await (await import("./slack-rule.js")).slackRules(q,c,agent);
    return { agent:agent.key, ...await workPermissions(q,c,agent), triggers, slack, sources, schedules, connections,connection_revision:revision,
      blocked:await blockedCalls(q,agent.key,triggers.filter(t => !t.archived).map(t => t.key)) };
  });
  def("agent_trigger_preview",read,(q,c,i) => changeTrigger(q,c,i,true,i.sample));
  def("agent_trigger_set",{kind:"write",surfaces:read.surfaces},(q,c,i) => changeTrigger(q,c,i,false));
}
