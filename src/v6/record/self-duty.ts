// 업무 한 건의 읽기·미리보기·변경. 승인 여부는 입력에서 받지 않고 인증된 실행과 기존 결정권에서 정한다.
// 업무 본문과 일정의 원본은 agent.routines 하나다. 변경·승인·재시도·되돌리기는 기존 기록 거래에 함께 남긴다.
import { isDeepStrictEqual } from "node:util";
import { isValidCron, parseCron } from "../../scheduler/cron-expr.js";
import { DUTY_KEY } from "../../agent-runtime/duty-format.js";
import { routineStatusOf } from "./agent-run.js";
import { normalizeRoutines, settleAskers, type Routine } from "./agent-spec.js";
import { checkedWorkSettings, previewSettings } from "./work-limits.js";
import { checkDutyNodes, needsDutyNodeApproval } from "./duty-node.js";
import { checkTaskLinks, fail, gate, humanMayApply, judgeOf, viaOf, OWN_SCHEDULE_REVIEWER, propose, sha256, type Def, type Input, type Q, type RecordCtx, type Row } from "./service.js";

/** 한 시간에 두 번 넘게 도는 때인가 — 분 칸이 하나면 아무리 잦아도 한 시간에 한 번이다. 정해 둔 때가 없으면(빈 글) 아니다. */
export const oftenerThanHourly = (cron: string): boolean => cron !== '' && parseCron(cron).min.size > 1;
/** 이 리듬이 하루에 많으면 몇 번 도나 — 날을 가리는 칸(일 · 월 · 요일)은 보지 않는다. */
const startsPerDay = (r: { cron?: unknown } | undefined): number => { if (!r?.cron) return 0; const c = parseCron(String(r.cron)); return c.min.size * c.hr.size; };
/** 스스로 정할 수 있는 하루 횟수(리듬을 모두 합쳐서) — 리듬마다 한 시간에 한 번이어도 여럿이면 쉬지 않고 돈다. */
export const SELF_STARTS_PER_DAY = 24;
/**
 * 하루 횟수를 스스로 정할 수 있는 만큼 넘게 늘리나 — 넘으면 합계, 아니면 null.
 *  꺼 둔 것도 센다: 켠 것만 세면 «끄고 · 다른 것을 늘리고 · 다시 켜고» 를 되풀이해 상한을 끝없이 올린다.
 *  사람이 이미 상한보다 잦게 정해 둔 에이전트는 어느 리듬도 늘지 않을 때만 된다: 합계만 견주면 꺼 둔 리듬의 횟수를 켠 리듬으로 옮겨 실제로 도는 수를 늘린다.
 */
export const growsPastDailyCap = (before: unknown, after: readonly Routine[]): number | null => {
  const total = after.reduce((n, r) => n + startsPerDay(r), 0), was = Array.isArray(before) ? (before as Row[]) : [];
  return total > SELF_STARTS_PER_DAY && after.some((r) => startsPerDay(r) > startsPerDay(was.find((x) => x?.key === r.key))) ? total : null;
};

/** 이 리듬을 마지막으로 끈 것이 그 에이전트 자신인가 — 확정된 변경안을 최근 것부터 보고, 켜져 있던 것(없던 것)이 꺼진 첫 자리의 확정한 이름을 본다. 모르면 아니라고 본다. */
export async function turnedOffByItself(q: Q, cur: Row, key: string): Promise<boolean> {
  const isOff = (v: unknown): boolean | null => { const r = Array.isArray(v) ? (v as Row[]).find((x) => x?.key === key) : undefined; return r ? r.enabled === false : null; };
  for (const x of await q.all(`SELECT reviewed_by, coalesce(payload->'patch', payload->'create')->'routines' AS after, payload->'before'->'routines' AS before FROM change_request
                                WHERE kind='agent_change' AND target_kind='agent' AND target_id=$1 AND status='applied' AND coalesce(payload->'patch', payload->'create')->'routines' IS NOT NULL
                                ORDER BY applied_at DESC, id DESC`, [cur.id]))
    if (isOff(x.after) === true && isOff(x.before) !== true) return x.reviewed_by === OWN_SCHEDULE_REVIEWER;
  return false;
}

/** 업무와 호출 규칙의 이름은 화면에 보이지 않고, 화면은 담당마다 같은 차례로 붙인다. 이미 쓰는 이름이면 뒤에 번호를 붙인다. */
export function freeName(name: string, taken: Set<string>): string {
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name.slice(0, 36)}-${n}`;
  taken.add(free);
  return free;
}
/** 보관한 것까지, 그 담당의 호출 규칙이 쓰는 이름. */
export const callNames = async (q: Q, agent: string): Promise<Set<string>> =>
  new Set((await q.all("SELECT key FROM agent_work_trigger WHERE agent_key=$1", [agent])).map(r => String(r.key)));

export const dutyRevision = (a: Row): string => sha256(JSON.stringify([a.id, a.updated_at, a.routines ?? []])).slice(0, 24);

// 도구에서는 기록 거래 안에서 읽은 행, 앱 속성에서는 같은 신원 판정이 돌려준 키를 받는다.
// 업무 본문을 불러오지 않아도 업무와 호출 규칙을 볼 수 있는지 같은 조건으로 확인한다.
type WorkReader = Pick<RecordCtx, "member" | "admin" | "self_run" | "steered_by" | "asker"> & { agent?: Row | string | null };
export function agentWorkDenial(c: WorkReader, a: Row): string | null {
  if (!c.agent) {
    return c.member && (c.admin || c.member === a.sponsor_member) ? null : "이 에이전트의 업무를 관리할 수 없습니다.";
  }
  if ((typeof c.agent === "string" ? c.agent : c.agent.key) !== a.key) return "자기 업무만 관리할 수 있습니다.";
  if (typeof c.agent !== "string" && Number(c.agent.id) !== Number(a.id)) return "이 에이전트의 업무를 관리할 수 없습니다.";
  if ((!c.self_run || c.steered_by) && c.asker !== a.sponsor_member) return "자기 업무를 실행 중이거나 확인된 책임자가 요청한 경우에만 설정을 관리할 수 있습니다.";
  return null;
}

export async function managedAgent(q: Q, c: RecordCtx, key: unknown, intent: "write" | "preview" | "read"): Promise<Row> {
  const target = key ?? c.agent?.key;
  if (typeof target !== "string" || !target.trim()) fail("incomplete", "업무를 맡은 에이전트를 지정해 주세요.");
  if (c.agent && target !== c.agent.key) fail("forbidden", "자기 업무만 관리할 수 있습니다.");
  const a = await q.one(`SELECT * FROM agent WHERE key=$1${intent === "write" ? " FOR NO KEY UPDATE" : ""}`, [target]);
  if (!a) return fail("forbidden", "이 에이전트의 업무를 관리할 수 없습니다.");
  const denial = agentWorkDenial(c, a);
  if (denial) return fail("forbidden", denial);
  if (intent !== "read" && (a.stage === "paused" || a.stage === "retired")) fail("agent_stopped", "멈췄거나 물러난 에이전트입니다.");
  return a;
}

const sameInstruction = (a:string,b:string) => a.normalize("NFKC").trim().replace(/\s+/g," ") === b.normalize("NFKC").trim().replace(/\s+/g," ");

// 화면에서 직접 두거나, 확인한 본인 신원으로 실행 중인 경우만 자기 계정을 지정할 수 있다.
// «지금 깨우기»의 요청자나 앱이 넘겨 준 이름은 예약에 계정을 쓰겠다는 동의가 아니다.
export function dutyAsker(c:RecordCtx):string|null {
  if (!c.member || c.self_run || c.agent_job_id || (c.agent && c.steered_by!==c.member)) return null;
  return c.asker===c.member || (c.surface==="web" && c.asker===undefined) ? c.member : null;
}

const editFields = new Set(["title", "task_md", "task_id", "cron", "enabled", "timeout_min", "execution", "asked_by"]);
function changedDuty(before: Routine[], c: RecordCtx, i: Input): { next: Routine[]; old?: Routine; item?: Routine } {
  if (typeof i.duty !== "string" || !DUTY_KEY.test(i.duty)) return fail("invalid", "업무 이름은 영문 소문자로 시작하는 2~40자 식별자입니다.");
  const old = before.find(r => r.key === i.duty);
  if (i.remove === true) {
    if (i.patch !== undefined) fail("invalid", "보관과 수정을 동시에 요청할 수 없습니다.");
    if (!old) return fail("not_found", "보관할 업무를 찾지 못했습니다.");
    return { next: before.filter(r => r.key !== i.duty), old };
  }
  const patch = i.patch;
  if (!patch || typeof patch !== "object" || Array.isArray(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !editFields.has(k))) {
    return fail("invalid", "업무의 제목·지시·일정·사용 여부·실행 조건과 예약 요청자만 변경할 수 있습니다.");
  }
  for (const k of ["title", "task_md", "cron"]) if (Object.hasOwn(patch, k) && typeof patch[k] !== "string") fail("invalid", "제목·지시·일정은 글로 입력해 주세요.");
  const candidate = { ...old, key: i.duty, ...patch };
  const asker=dutyAsker(c);
  if (Object.hasOwn(patch,"asked_by")) {
    if (patch.asked_by!==null && patch.asked_by!=="me") return fail("invalid","예약 요청자는 본인만 지정할 수 있습니다.");
    if (!asker) return fail("forbidden","예약 요청자는 본인 확인을 거친 사람이 직접 지정하거나 해제할 수 있습니다.");
    if (patch.asked_by==="me" && !candidate.cron?.trim()) return fail("invalid","예약 시각을 정한 뒤 본인 계정을 선택해 주세요.");
  } else delete candidate.asked_by;
  if (old?.cron && !candidate.cron?.trim()) candidate.asked_by=null;
  const check = normalizeRoutines(old ? before.map(r => r === old ? candidate : r) : [...before, candidate], isValidCron);
  if (check.errors.length) fail("invalid", check.errors.join(" · "));
  const item = check.routines.find(r => r.key === i.duty)!;
  // 지시를 바꾸거나 비용 상한을 올렸을 때 이전 요청자의 계정을 이어 쓰지 않는다.
  const settled = settleAskers([item], before, asker);
  if (settled.errors.length) fail("invalid", settled.errors.join(" · "));
  const after = settled.routines[0];
  return { old, item: after, next: old ? before.map(r => r === old ? after : r) : [...before, after] };
}

// 다른 업무를 덮어쓰지 않도록 해당 변경 직후와 지금 상태가 같은 경우만 되돌린다.
// 청구 신원은 과거 행에서 가져오지 않고 현재의 변경과 같은 판정을 거친다.
async function restoreDuty(q: Q, a: Row, before: Routine[], i: Input): Promise<Input> {
  if (!Number.isSafeInteger(i.undo) || i.undo <= 0 || i.triggers !== undefined || i.patch !== undefined || i.remove !== undefined) {
    return fail("invalid", "되돌릴 업무 변경 번호만 지정해 주세요.");
  }
  const cr = await q.one(`SELECT payload FROM change_request WHERE kind='agent_change' AND target_kind='agent'
    AND target_id=$1 AND id=$2 AND status='applied' AND payload->>'duty'=$3`, [a.id, i.undo, i.duty]);
  const p = cr?.payload;
  if (!Array.isArray(p?.before?.routines) || !Array.isArray(p?.patch?.routines)) return fail("not_found", "되돌릴 업무 변경을 찾지 못했습니다.");
  const same = (x: Routine) => x.key === i.duty;
  if (!isDeepStrictEqual(p.patch.routines.find(same), before.find(same))) {
    return fail("stale", "그 뒤에 업무를 다시 바꿨습니다. 변경 내역을 확인해 주세요.");
  }
  const was = p.before.routines.find(same);
  const currentAsker=before.find(same)?.asked_by;
  // 설정 묶음에 들어 있던 호출만 복원한다. 한 규칙이라도 따로 수정됐다면 판 비교에서 전체가 거절된다.
  const triggers = p.duty_triggers?.map((change:Row)=>{
    const origin=p.before.duty_triggers?.find((row:Row)=>row.key===change.key);
    return {trigger:change.key,revision:change.revision+1,...(origin ? {patch:origin.spec,installation:origin.app_install} : {remove:true})};
  });
  return was ? { ...i, triggers, patch: { title: was.title, task_md: was.task_md, cron: was.cron, enabled: was.enabled,
    ...(currentAsker && currentAsker!==was.asked_by ? {asked_by:null} : {}),
    task_id:was.task_id ?? null, timeout_min: was.timeout_min ?? null, execution: was.execution ?? null } } : { ...i, triggers, remove: true };
}

/** 실제 확정 때와 같은 판정자를 쓴다. 책임자가 사전 승인 담당을 따로 지정할 수 있다. */
export async function previewWorkDecision(q: Q, c: RecordCtx, agent: Row, apply: unknown, by: string | null, patch:Row={}, more:Row={}) {
  if (by) return "apply";
  if (viaOf(c) !== "human" || !apply) return "review";
  const judge = await judgeOf(q, { kind: "agent_change", agent_id: agent.id, payload: {patch,...more} });
  return await humanMayApply(c, judge) ? "apply" : "review";
}

/** 앱이 추천한 업무를 새로 맡는다. 여러 앱이 같은 이름을 추천하거나 지운 업무의 호출 규칙이 남아 있어도 받을 수 있게 빈 이름을 붙인다. */
async function takeOffer(q: Q, a: Row, i: Input, before: readonly Routine[]) {
  const { checkDutyOffer, dutyOffers } = await import("./app-recommendation.js");
  const offer = await checkDutyOffer(q, a, i.duty, i.recommendation);
  const had = Object.entries(await dutyOffers(q, a.id, before.map(d => d.key)));
  if (had.some(([key, o]) => o.app === offer.app && o.template === offer.template && (o.duty ?? key) === i.duty)) {
    return fail("exists", "이 담당이 이미 맡은 추천 업무입니다.");
  }
  const duty = freeName(i.duty, new Set(before.map(d => d.key)));
  const calls = i.triggers === undefined ? null : await callNames(q, String(a.key));
  const triggers = calls && Array.isArray(i.triggers) ? i.triggers.map((t: Row) =>
    ({ ...t, trigger: typeof t?.trigger === "string" ? freeName(t.trigger, calls) : t?.trigger, patch: { ...t?.patch, duty } })) : i.triggers;
  return { offer: duty === i.duty ? offer : { ...offer, duty: String(i.duty) }, input: { ...i, duty, triggers } as Input };
}

export async function dutyChange(q: Q, c: RecordCtx, i: Input, preview: boolean): Promise<Row> {
  const a = await managedAgent(q, c, i.agent, preview ? "preview" : "write");
  const revision = dutyRevision(a);
  if ((!preview || i.revision !== undefined) && i.revision !== revision) fail("stale", "업무가 변경되었습니다. agent_duties에서 최신 판을 확인해 주세요.");
  const before: Routine[] = Array.isArray(a.routines) ? a.routines : [];
  if (i.recommendation!==undefined && (i.remove || i.undo!==undefined))
    return fail("invalid","추천안은 새 업무를 추가할 때만 선택해 주세요.");
  const taken=i.recommendation===undefined ? null : await takeOffer(q,a,i,before);
  const recommendation=taken?.offer ?? null;
  if (taken) i=taken.input;
  const change = i.undo === undefined ? i : await restoreDuty(q,a,before,i);
  const { old, item, next } = changedDuty(before,c,change);
  const self = !!c.agent && c.self_run === true && !c.steered_by;
  if (i.remove && i.triggers !== undefined) return fail("invalid","업무를 보관할 때는 호출을 함께 변경하지 않습니다.");
  const proposed = { ...a, routines:next };
  const patch:Row={routines:next};
  await checkDutyNodes(a,patch,i.duty);
  await checkTaskLinks(c,a,patch);
  const view = item ? checkedWorkSettings(a,item) : null;
  const { planDutyTriggers, checkDutyLimits } = await import("./self-trigger.js");
  const group = change.triggers === undefined ? null :
    await planDutyTriggers(q,proposed,i.duty,change.triggers,self,i.undo!==undefined);
  if (item?.enabled) await checkDutyLimits(q,proposed,item.key,group?.changes);
  const inspected = preview ? { ...await previewSettings(q,view),
    ...(group ? {triggers:group.preview} : {}) } : {};
  if (old && isDeepStrictEqual(old, item) && !group?.changes.length) {
    return { status:"unchanged",decision:"unchanged",revision,...inspected };
  }
  const check = c.agent ? await gate(q, a, "authority", { change: true }) : null;
  if (check?.tier === "forbidden") fail("forbidden", "이 에이전트의 업무 설정 변경이 금지되어 있습니다.");
  let why: string | null = group?.locked ? "사람이 중지한 호출입니다." : null;
  if (check?.right?.tier === "pre_approval") why = "책임자가 사전 승인을 설정했습니다.";
  else if (item && item.cron !== old?.cron && (oftenerThanHourly(item.cron) || growsPastDailyCap(before, next) !== null)) why = "스스로 실행할 수 있는 횟수를 넘습니다.";
  if (self) {
    if (old?.cron && !item?.cron) {
      // 예약을 떼어 중지 사유까지 지우고, 새 예약으로 다시 시작하는 일을 막는다.
      const paused = await q.one(`SELECT 1 FROM org_cron WHERE id=$1 AND action='agent_routine'
        AND (auto_disabled_at IS NOT NULL OR ($2 AND NOT enabled))${preview ? "" : " FOR NO KEY UPDATE"}`,
        ["agent:"+a.key+":"+old.key,old.enabled]);
      if (paused) why="관리자가 중지했거나 연속 실패로 멈춘 예약입니다.";
    }
    // 사람이 중지한 지시를 다른 내용으로 덮으면 원래 지시의 복제 검사까지 사라진다.
    if (old?.enabled === false && (!item || item.enabled || !sameInstruction(old.task_md, item.task_md))
        && !await turnedOffByItself(q, a, old.key)) why = "사람이 중지한 업무입니다.";
    if (item?.enabled) {
      for (const r of before) {
        if (r.key !== item.key && !r.enabled && sameInstruction(r.task_md,item.task_md) && !await turnedOffByItself(q, a, r.key)) why = "사람이 중지한 업무와 같습니다.";
      }
    }
  }
  if (needsDutyNodeApproval(a,patch)) why="업무에 새 컴퓨터를 지정하려면 관리자 승인이 필요합니다.";
  const by = c.agent && !why ? self ? OWN_SCHEDULE_REVIEWER : String(a.sponsor_member) : null;
  if (preview) return { decision: await previewWorkDecision(q, c, a, i.apply, by,patch), reason: why, revision, before: old ?? null, after: item ?? null, ...inspected };
  if (typeof i.reason !== "string" || !i.reason.trim()) fail("reason_required", "업무를 바꾸는 이유를 적어 주세요.");
  const out = await propose(q, c, {
    kind: "agent_change", target_kind: "agent", target_id: a.id, agent: a, reason: i.reason, apply: i.apply,
    payload: { agent_id: a.id, duty: i.duty, duty_revision: revision, ...(i.undo ? { undo: i.undo } : {}),
      ...(recommendation ? {duty_recommendation:recommendation} : {}),
      ...(group?.changes.length ? {duty_triggers:group.changes} : {}), patch },
    own_schedule: c.agent ? { by, self, duty: i.duty, why: why ?? (self ? "에이전트가 자기 업무를 변경했습니다." : "책임자가 요청한 업무 변경입니다.") } : null,
  });
  const saved = out.status === "applied" ? await q.one("SELECT id, updated_at, routines FROM agent WHERE id=$1", [a.id]) : null;
  return { ...out, revision: saved ? dutyRevision(saved) : revision, decision: out.status === "applied" ? "apply" : "review" };
}

/** 업무와 호출 목록에서 같은 신원·승인 판정을 보여 준다. 개별 변경은 저장 시 다시 확인한다. */
export async function workPermissions(q: Q, c: RecordCtx, agent: Row) {
  const rights = c.agent ? await gate(q, agent, "authority", { change:true }) : null;
  const editable = agent.stage !== "paused" && agent.stage !== "retired" && rights?.tier !== "forbidden";
  const apply_allowed = editable && (c.agent ? rights?.right?.tier !== "pre_approval"
    : c.surface === "web" && await previewWorkDecision(q,c,agent,true,null) === "apply");
  const management = {
    independent: !!c.agent && c.self_run === true && !c.steered_by,
    requested_by: c.agent ? c.asker ?? c.steered_by ?? null : c.member ?? null,
  };
  return { editable, apply_allowed, management };
}

export function registerDutyTools(def: Def): void {
  const read = { kind: "read", surfaces: ["mcp", "web"] } as const;
  def("agent_duties", read, async (q, c, i) => {
    const a = await managedAgent(q, c, i.agent, "read");
    const permissions = await workPermissions(q,c,a);
    const apps = permissions.editable && a.member_id ? await (await import("../../apps/agent-assignment.js")).assignedApps(a.member_id,a.key) : [];
    const app_tools = apps.map(({ id,title,tools })=>({ id,title,tools }));
    const duties: Routine[] = Array.isArray(a.routines) ? a.routines : [];
    const offers = await (await import("./app-recommendation.js")).dutyOffers(q, a.id, duties.map(d => d.key));
    const schedule = await routineStatusOf(q, String(a.key), new Date(c.now));
    return { app_tools, agent: a.key, revision: dutyRevision(a), duties, offers, schedule, ...permissions };
  });
  def("agent_duty_preview", read, (q, c, i) => dutyChange(q, c, i, true));
  def("agent_duty_set", { kind: "write", surfaces: read.surfaces }, (q, c, i) => dutyChange(q, c, i, false));
}
