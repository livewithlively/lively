// 앱에서 보낸 사건에는 앱·보낸 구성원·웍스 신원을 실을 수 없다. 서버가 확인한 신원으로만 라우팅한다.
import { z } from "zod";
import { resolveDeclarations } from "../apps/app-contributions.js";
import { grantableOf } from "../apps/grant.js";
import { workEventKey } from "./launch-plan.js";
import { triggerOptions } from "./work-settings.js";
import { DUTY_KEY } from "./duty-format.js";

const name = z.string().max(64).regex(/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/);
const field = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).refine(k => !["prototype","constructor","__proto__"].includes(k));
const dutyKey = z.string().regex(DUTY_KEY);
const destination = field.refine(k => !["agent_key","agent","actor","sender","workspace","app","event_id","task_id"].includes(k));
const fields = z.record(field, z.union([z.string().max(1024), z.number().finite(), z.boolean()]))
  .refine(x => Object.keys(x).length <= 32 && JSON.stringify(x).length <= 4096);
const kind = z.enum(["event", "request"]);
export const signalSchema = z.object({
  kind, name, event_id: z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f]+$/), fields: fields.default({}),
}).strict();
export type Signal = z.infer<typeof signalSchema>;
export const signalSample = signalSchema.omit({kind:true,name:true});
const utc=z.string().datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);
const activeWindow=z.object({start:utc.optional(),end:utc.optional()}).strict()
  .refine(value=>!!(value.start || value.end) && (!value.start || !value.end || Date.parse(value.start)<Date.parse(value.end)));
const spec = z.object({
  kind, name, app: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/), duty: dutyKey,
  enabled: z.boolean().default(true), delay_seconds: z.number().int().min(0).max(86400).default(0),
  description:z.string().trim().min(1).max(500).refine(s=>!s.includes("\0")).nullable().optional(),
  active_window:activeWindow.nullable().optional(),
  exceptions:z.array(z.string().date()).min(1).max(100).refine(days=>days.length===new Set(days).size).nullable().optional(),
  debounce_seconds:z.number().int().min(1).max(3600).nullable().optional(),
  queue_timeout_sec: z.number().int().min(1).max(86400).optional(),
  retry_seconds: z.number().int().min(1).max(300).optional(),
  retries: z.number().int().min(0).max(5).default(2), daily_limit: z.number().int().min(1).max(24).default(24),
  match: fields.default({}),
  depends_on: dutyKey.nullable().optional(),
  mapping: z.record(destination,field).refine(x => Object.keys(x).length <= 32).nullable().optional(),
  dedupe_fields: z.array(field).min(1).max(10).refine(x => new Set(x).size===x.length).nullable().optional(),
  dedupe_seconds: z.number().int().min(1).max(604800).nullable().optional(),
  max_depth: z.number().int().min(1).max(8).optional(),
  priority: z.number().int().min(-10).max(10).optional(),
  execution: triggerOptions.optional(),
}).strict();
export const triggerPatch = spec.partial();
export type TriggerSpec = z.infer<typeof spec>;
// 구판 규칙을 다시 저장할 때 기본값 추가만으로 판이 바뀌지 않게 읽을 때만 채운다.
/** 구독 자격은 새 요청을 받을 때와 실제로 시작할 때 확인한다. 이미 시작한 업무에는 적용하지 않는다. */
export function triggerTimeIssue(rule:TriggerSpec,time:number,timezone:string):string|null {
  const window=rule.active_window;
  if (window?.start && time<Date.parse(window.start)) return "설정한 호출 기간이 아직 시작되지 않았습니다.";
  if (window?.end && time>=Date.parse(window.end)) return "설정한 호출 기간이 종료됐습니다.";
  if (rule.exceptions?.length) {
    const day=new Intl.DateTimeFormat("sv-SE",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(time);
    if (rule.exceptions.includes(day)) return "워크스페이스 시간대로 이 날짜는 호출에서 제외했습니다.";
  }
  return null;
}
export function normalizedTiming(rule: TriggerSpec) {
  return {
    delaySeconds: rule.delay_seconds, queueTimeoutSec: rule.queue_timeout_sec ?? 86400,
    ...(rule.debounce_seconds ? {debounceSeconds:rule.debounce_seconds} : {}),
    backoff: rule.retry_seconds ?? 10, retries: rule.retries,
  };
}
export type TriggerRow = {
  key: string; agent_key: string; revision: number; spec: TriggerSpec; locked: boolean; archived: boolean;
};
export type SourceApp = { id: string; version: string; installed_at: string; enabled: boolean; status: string; manifest: unknown };
type Context = { app: SourceApp | null; allowed: boolean; duties: readonly { key: string; enabled: boolean }[] };
export class TriggerError extends Error {}
// 두 내장 앱은 실제 변경을 저장한 서버가 사건을 발행한다. 결과를 돌려받는 요청에는 항상 발신 도구가 필요하다.
export const productSource = (id:string) => id === "projects" || id === "company-brain";
export function appTitle(app:SourceApp):string {
  const title = (app.manifest as {title?:unknown}|null)?.title;
  return (typeof title === "string" && title.trim()) || app.id;
}
export function signalCatalog(app:SourceApp) {
  const {events, requests} = resolveDeclarations(app.manifest);
  const active = app.enabled && app.status === "active";
  const sends = active && !!grantableOf(app.manifest)?.tools.includes("app_signal");
  const emits = active && (productSource(app.id) || sends);
  return {
    events: emits ? events : [],
    requests: sends ? requests : [],
    issue(s: Pick<Signal,"kind" | "name">): string | null {
      if (!active) return "앱이 중지되어 호출을 받을 수 없습니다.";
      const event = s.kind === "event";
      if (!(event ? events : requests).some(item => item.key === s.name)) {
        return event ? "현재 공개된 앱은 이 사건을 제공하지 않습니다." : "현재 공개된 앱은 이 업무 요청을 제공하지 않습니다.";
      }
      return (event ? emits : sends) ? null : "현재 공개된 앱에 발신 도구가 없어 호출을 받을 수 없습니다.";
    },
    /** 사람이 읽는 «앱 이름 · 선언한 제목»이다. 지금 선언에 없으면 원래 값을 그대로 준다. */
    label(s: Pick<Signal,"kind" | "name">): string {
      const declared = (s.kind === "event" ? events : requests).find(item => item.key === s.name);
      return declared ? `${appTitle(app)} · ${declared.title}` : `${app.id} · ${s.name}`;
    },
  };
}
export function providesSignal(app: SourceApp, s: Pick<Signal,"kind" | "name">): boolean {
  return !signalCatalog(app).issue(s);
}
export function editTrigger(before: TriggerSpec | null, patch: unknown, ctx: Context): TriggerSpec {
  const edit = triggerPatch.safeParse(patch);
  if (!edit.success || !Object.keys(edit.data).length) throw new TriggerError("호출 규칙에 올바르지 않은 설정이 있습니다.");
  const value = spec.safeParse({ ...before, ...edit.data });
  if (!value.success) throw new TriggerError("호출 종류, 앱, 사건 이름과 맡은 업무를 지정해 주세요.");
  const out = value.data;
  // 업무와 규칙을 함께 저장하는 입구에서는 기존 업무 이름을 자동으로 덧붙인다.
  if (before && !out.enabled && Object.keys(edit.data).every(k => k === "enabled" || (k === "duty" && before.duty === out.duty))) return out;
  if (!ctx.allowed || !ctx.app || ctx.app.id !== out.app) throw new TriggerError("이 앱에서 받을 수 있는 호출인지 확인해 주세요.");
  const issue = signalCatalog(ctx.app).issue(out);
  if (issue) throw new TriggerError(issue);
  const duty = ctx.duties.find(item => item.key === out.duty);
  if (!duty || (out.enabled && !duty.enabled)) throw new TriggerError("실행할 수 있는 업무를 지정해 주세요.");
  if (out.depends_on && (out.depends_on === out.duty ||
      !ctx.duties.some(d=>d.key === out.depends_on && (d.enabled || !out.enabled)))) {
    throw new TriggerError("먼저 끝나야 하는 업무를 같은 담당의 다른 업무 중에서 골라 주세요.");
  }
  if (out.kind === "request" && out.depends_on) throw new TriggerError("한 업무만 맡는 요청입니다. 선행 업무는 사건 규칙에서 지정해 주세요.");
  if (out.debounce_seconds) {
    if (out.kind!=="event" || out.depends_on) throw new TriggerError("같은 내용의 사건을 묶으려면 선행 업무가 없는 사건을 선택해 주세요.");
    if (out.debounce_seconds>=normalizedTiming(out).queueTimeoutSec) throw new TriggerError("사건을 묶는 시간은 시작 대기 한도보다 짧아야 합니다.");
  }
  if (!!out.dedupe_fields !== !!out.dedupe_seconds || (out.kind === "request" && out.dedupe_fields)) {
    throw new TriggerError("중복을 가릴 항목과 시간을 사건 규칙에 함께 적어 주세요.");
  }
  return out;
}

export function matchTrigger(rule: TriggerSpec, message: Signal): boolean {
  return rule.enabled && rule.kind === message.kind && rule.name === message.name &&
    [...Object.values(rule.mapping ?? {}), ...rule.dedupe_fields ?? []].every(k => Object.hasOwn(message.fields,k)) &&
    Object.entries(rule.match).every(([k, value]) => Object.hasOwn(message.fields, k) && message.fields[k] === value);
}

/** 업무에 붙이는 참고값만 고른다. 권한·과업·중복 판정은 원래 사건으로만 한다. */
export function mappedFields(rule: TriggerSpec, message: Signal): Signal["fields"] {
  return rule.mapping ? fields.parse(Object.fromEntries(Object.entries(rule.mapping)
    .map(([to,from])=>[to,message.fields[from]]))) : message.fields;
}

export interface Chain { path: [string,string][]; limit:number }
export function chainDecision(previous: Chain | null, agent:string, rule:TriggerSpec): Chain | null {
  const path = previous?.path ?? [];
  const limit = Math.min(previous?.limit ?? 8,rule.max_depth ?? 8);
  if (path.length >= limit || path.some(([a,d]) => a === agent && d === rule.duty)) return null;
  return { path:[...path,[agent,rule.duty]], limit };
}

export function selectTargets(workspace: string, app: SourceApp, message: Signal, candidates: TriggerRow[]) {
  if (!providesSignal(app, message)) throw new TriggerError("앱이 제공하는 호출을 확인해 주세요.");
  const installation = JSON.stringify([app.id, app.installed_at, message.kind, message.name]);
  const seen = new Set<string>();
  const targets: { id: string; target: TriggerRow }[] = [];
  // 같은 업무에 겹치는 구독이 있다면 우선순위가 가장 높은 규칙의 입력 변환·실행 조건을 쓴다.
  for (const target of [...candidates].sort((a,b)=>(b.spec.priority ?? 0)-(a.spec.priority ?? 0))) {
    if (target.archived || target.spec.app !== app.id || !matchTrigger(target.spec, message)) continue;
    const id = workEventKey(workspace, installation, message.event_id, target.agent_key, target.spec.duty);
    if (!seen.has(id)) targets.push({ id, target });
    seen.add(id);
  }
  if (message.kind === "request" && targets.length !== 1) throw new TriggerError("이 요청을 맡을 업무를 하나만 지정해 주세요.");
  // 우선순위에 따라 실제로 선택된 규칙만 따라간다. 서로를 기다리는 업무 및
  // 그 업무를 선행 조건으로 하는 호출은 대기열에 넣지 않는다.
  const dutyKey = (agent:string,duty:string) => JSON.stringify([agent,duty]);
  const selected = new Map(targets.map(({target})=>[dutyKey(target.agent_key,target.spec.duty),target]));
  const executable = targets.filter(({target}) => {
    const path = new Set<TriggerRow>();
    let row:TriggerRow|undefined = target;
    while (row?.spec.depends_on) {
      if (path.has(row)) return false;
      path.add(row);
      row = selected.get(dutyKey(row.agent_key,row.spec.depends_on));
    }
    return true;
  });
  // 동시 발행 때에도 가입 규칙을 잠그는 순서는 동일해야 한다.
  return executable.sort((a,b)=>a.target.agent_key.localeCompare(b.target.agent_key) || a.target.key.localeCompare(b.target.key));
}
