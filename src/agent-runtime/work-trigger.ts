// 앱에서 보낸 사건에는 앱·보낸 구성원·웍스 신원을 실을 수 없다. 서버가 확인한 신원으로만 라우팅한다.
import { z } from "zod";
import { resolveDeclarations } from "../apps/app-contributions.js";
import { workEventKey } from "./launch-plan.js";
import { triggerOptions } from "./work-settings.js";

const name = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const field = name.refine(k => !["prototype","constructor","__proto__"].includes(k));
const fields = z.record(field, z.union([z.string().max(1024), z.number().finite(), z.boolean()]))
  .refine(x => Object.keys(x).length <= 32 && JSON.stringify(x).length <= 4096);
const kind = z.enum(["event", "request"]);
export const signalSchema = z.object({
  kind, name, event_id: z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f]+$/), fields: fields.default({}),
}).strict();
export type Signal = z.infer<typeof signalSchema>;
const spec = z.object({
  kind, name, app: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/), duty: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
  enabled: z.boolean().default(true), delay_seconds: z.number().int().min(0).max(86400).default(0),
  queue_timeout_sec: z.number().int().min(1).max(86400).optional(),
  retry_seconds: z.number().int().min(1).max(300).optional(),
  retries: z.number().int().min(0).max(5).default(2), daily_limit: z.number().int().min(1).max(24).default(24),
  match: fields.default({}),
  execution: triggerOptions.optional(),
}).strict();
export const triggerPatch = spec.partial();
export type TriggerSpec = z.infer<typeof spec>;
// 구판 규칙을 다시 저장할 때 기본값 추가만으로 판이 바뀌지 않게 읽을 때만 채운다.
export function normalizedTiming(rule: TriggerSpec) {
  return {
    delaySeconds: rule.delay_seconds, queueTimeoutSec: rule.queue_timeout_sec ?? 86400,
    backoff: rule.retry_seconds ?? 10, retries: rule.retries,
  };
}
export type TriggerRow = {
  key: string; agent_key: string; revision: number; spec: TriggerSpec; locked: boolean; archived: boolean;
};
export type SourceApp = { id: string; version: string; installed_at: string; enabled: boolean; status: string; manifest: unknown };
type Context = { app: SourceApp | null; allowed: boolean; duties: readonly { key: string; enabled: boolean }[] };
export class TriggerError extends Error {}
export function providesSignal(app: SourceApp, s: Pick<Signal,"kind" | "name">): boolean {
  const d = resolveDeclarations(app.manifest);
  return app.enabled && app.status === "active" && (s.kind === "event" ? d.events : d.requests).some(r => r.key === s.name);
}
export function editTrigger(before: TriggerSpec | null, patch: unknown, ctx: Context): TriggerSpec {
  const edit = triggerPatch.safeParse(patch);
  if (!edit.success || !Object.keys(edit.data).length) throw new TriggerError("호출 규칙에 올바르지 않은 설정이 있습니다.");
  const value = spec.safeParse({ ...before, ...edit.data });
  if (!value.success) throw new TriggerError("호출 종류, 앱, 사건 이름과 맡은 업무를 지정해 주세요.");
  const out = value.data;
  if (before && !out.enabled && Object.keys(edit.data).every(k => k === "enabled")) return out;
  if (!ctx.allowed || !ctx.app || ctx.app.id !== out.app || !providesSignal(ctx.app, out)) throw new TriggerError("이 앱에서 받을 수 있는 호출인지 확인해 주세요.");
  const duty = ctx.duties.find(item => item.key === out.duty);
  if (!duty || (out.enabled && !duty.enabled)) throw new TriggerError("실행할 수 있는 업무를 지정해 주세요.");
  return out;
}

export function matchTrigger(rule: TriggerSpec, message: Signal): boolean {
  return rule.enabled && rule.kind === message.kind && rule.name === message.name &&
    Object.entries(rule.match).every(([k, value]) => Object.hasOwn(message.fields, k) && message.fields[k] === value);
}

export function selectTargets(workspace: string, app: SourceApp, message: Signal, candidates: TriggerRow[]) {
  if (!providesSignal(app, message)) throw new TriggerError("앱이 제공하는 호출을 확인해 주세요.");
  const installation = JSON.stringify([app.id, app.installed_at, message.kind, message.name]);
  const seen = new Set<string>();
  const targets: { id: string; target: TriggerRow }[] = [];
  for (const target of candidates) {
    if (target.archived || target.spec.app !== app.id || !matchTrigger(target.spec, message)) continue;
    const id = workEventKey(workspace, installation, message.event_id, target.agent_key, target.spec.duty);
    if (!seen.has(id)) targets.push({ id, target });
    seen.add(id);
  }
  if (message.kind === "request" && targets.length !== 1) throw new TriggerError("이 요청을 맡을 업무를 하나만 지정해 주세요.");
  return targets;
}
