// 요청자가 고르는 값과 서버가 확인한 사실을 합치기 전 경계다. 신원·승인·계정은
// 이 두 편집 입력에서 절대 받지 않는다. 누락은 상속, 빈 글은 선택 문구 해제다.
import { z } from "zod";
import { HttpError } from "../http-error.js";
import type { Settings } from "./settings.js";

const ids = z.array(z.string().trim().min(1).max(128).regex(/^[^\x00-\x1f]+$/)).max(256).optional();
export const sessionAssetChoices = z.object({
  hooks: ids, skills: ids, subagents: ids, commands: ids, apps: ids,
  tools: z.array(z.string().trim().regex(/^[a-zA-Z0-9_.-]{1,160}$/)).max(256).optional(),
}).strict();

// 위탁 접수와 모의 실행이 같은 실행 위치·시간·필요량 범위를 사용한다.
export const delegateOptions = z.object({
  subpath:z.string().max(300).optional(),repo:z.string().max(100).optional(),ref:z.string().max(100).optional(),
  node:z.string().max(64).optional(),need_cpu:z.number().min(0).max(64).optional(),
  need_ram_mb:z.number().int().min(0).max(512000).optional(),need_disk_mb:z.number().int().min(0).max(1024000).optional(),
  needs_docker:z.boolean().optional(),flags:z.record(z.string()).optional(),
  timeout_sec:z.number().int().min(60).max(21600).optional(),max_attempts:z.number().int().min(1).max(5).optional(),
}).strict();
export type DelegateOptions=z.infer<typeof delegateOptions>;

export const interactiveHarness = z.enum(["claude","codex","cursor","grok","opencode","antigravity"]);

const text = (max:number) => z.string().max(max).refine(s => !s.includes("\0")).transform(s => s.trim());
export const requestPreferences = z.object({ response:text(500).optional() }).strict();
export const sessionPreferences = requestPreferences.extend({ notes:text(2000).optional() });
// 변경에서는 생략(유지), null(이 층의 선택 해제), [](전부 끔)가 다르다.
export const changeAssets = z.object({
  hooks:ids.nullable(),skills:ids.nullable(),subagents:ids.nullable(),commands:ids.nullable(),apps:ids.nullable(),
  tools:sessionAssetChoices.shape.tools.nullable(),
}).strict();
export const changePreferences = z.object({
  notes:sessionPreferences.shape.notes.nullable(),response:sessionPreferences.shape.response.nullable(),
}).strict();
export type SessionPatch<T> = { [K in keyof T]?: T[K] | null };
export function applySessionPatch<T extends object>(old:T,patch?:SessionPatch<T>):T {
  const result=structuredClone(old);
  for(const k of Object.keys(patch ?? {}) as (keyof T)[]) {
    const value=patch?.[k];
    if(value===null) delete result[k];
    else if(value!==undefined) result[k]=structuredClone(value);
  }
  return result;
}

export type SessionPreferences = z.infer<typeof sessionPreferences>;
export type RequestPreferences = z.infer<typeof requestPreferences>;

export function preferencesFor<T extends typeof sessionPreferences | typeof requestPreferences>(
  schema:T, value:unknown,
): z.infer<T> | undefined {
  if (value === undefined) return;
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpError(400,"답변 방식은 500자, 세션 메모는 2,000자까지 입력해 주세요.");
  const entries = Object.entries(parsed.data).filter(([,v]) => v !== undefined);
  return entries.length ? Object.fromEntries(entries) as z.infer<T> : undefined;
}

export type ConversationRuntime = Pick<Settings,"model"|"effort"|"checkout"|"project"|"audience"|"readOnly"|"account"
  |"approval"|"continuation"|"history"|"restore"|"placement"|"isolation"|"workspaceMode"|"keepThread"|"sessionRef"
  |"timeoutSec"|"cpu"|"memoryMb"|"storage"|"autoScale"|"visibility"|"consent">;

export function conversationRuntime(v:{
  flags?: Record<string,unknown>; projectId?: number | null; rootKey?: string; subpath?: string;
  readOnly?:boolean; invites?:unknown; autoApprove?:boolean; resume?:string;
}): ConversationRuntime {
  const model = v.flags?.["--model"], effort = v.flags?.["--effort"];
  const people = Array.isArray(v.invites) ? v.invites.filter((id): id is string =>
    typeof id === "string" && id.trim().length > 0 && id.length <= 512 && !id.includes("\0")) : [];
  return {
    ...(typeof model === "string" && model ? {model} : {}),
    ...(typeof effort === "string" && effort ? {effort} : {}),
    ...(v.projectId ? { project:String(v.projectId) } : {}),
    ...(v.rootKey ? {checkout:[v.rootKey, v.subpath].filter(Boolean).join("/")} : {}),
    ...(v.autoApprove === undefined ? {} : {approval:v.autoApprove ? "automatic" : "prompt"}),
    ...(v.resume ? {continuation:"resume", sessionRef:v.resume} : {}),
    ...(v.readOnly ? {readOnly:true} : {}),
    ...(Array.isArray(v.invites) ? { audience:people } : {}),
  };
}

/** 한 번만 적용할 문구는 해당 요청과 함께 보낸다. 안내문 판이나 다음 입력의 기본값에 섞지 않는다. */
export function requestMessage(prompt:string, request?:RequestPreferences):string {
  if (!request?.response) return prompt;
  if (!prompt.trim()) throw new HttpError(400,"이번 요청에 적용할 답변 방식과 요청문을 함께 입력해 주세요.");
  return prompt + "\n\n[이번 요청에만 적용할 답변 방식]\n" + request.response;
}
