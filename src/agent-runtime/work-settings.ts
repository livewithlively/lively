// 업무는 이미 할 수 있는 일 안에서 실행 환경과 전달받을 자산을 고른다.
// 기존 모델 계정과 노드의 사용 권한, 조직이 요구하는 훅과 도구는 여기서 줄이거나 늘리지 않는다.
import { z } from "zod";
import { providerOf } from "../ai-accounts/choose.js";
import { isCodexModelId } from "../agent-jobs/model-validation.js";
import { type RunSetup, type PolicyAsset } from "./contract.js";
import { PURPOSES } from "./guidance.js";
import { effectiveSettings, type SettingLayers } from "./settings.js";

const label = z.string().trim().min(1).max(500).refine(s => !s.includes("\0"));
const ids = z.array(z.string().min(1).max(128).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:@-]*$/)).max(256);
const selections = { tools: ids, skills: ids, subagents: ids, commands: ids, hooks: ids, apps: ids };
const routing = {
  groupBy: z.enum(["request","duty"]), resultTarget: z.enum(["record","sponsor"]),
  resources: z.object({memoryMb:z.number().int().min(1).max(65536)}).strict(),
};
export const workNode=z.union([z.literal("workspace"),z.string().regex(/^node:[a-z0-9][a-z0-9-]{1,63}$/)]);
export const dutyOptions = z.object({
  ...selections, model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.\-\[\]]{1,63}$/),
  effort: z.enum(["low","medium","high","xhigh","max"]),
  // 업무에서 다른 컴퓨터를 쓰려면 관리자 승인과 현재 책임자의 접근 권한이 모두 필요하다.
  ...routing, node: workNode, purpose: z.enum(PURPOSES), completion: label, response: label,
  goals: z.array(label).max(5), readOnly: z.literal(true), feedback: z.boolean(),
}).partial().strict();
export const triggerOptions = z.object({
  ...selections, ...routing, timeoutSec: z.number().int().min(60).max(10800).multipleOf(60),
  purpose: z.enum(PURPOSES), response: label, readOnly: z.literal(true), feedback: z.literal(false),
}).partial().strict();
export type DutyOptions = z.infer<typeof dutyOptions>;
export type TriggerOptions = z.infer<typeof triggerOptions>;
type Choosable = keyof typeof selections;
export type WorkScope = Partial<Record<Choosable,string[]>> & { readOnly?: boolean; dutyId?: string | null; memoryMb?:number;
  /** 접수 시 서버가 확정한다. 설정 API로 허용 번호를 적을 수 없다. */
  assigned?: Array<{ id:string; approval:string; release:string; reads:string[] }>;
  productGrants?: Record<string,string>;
};

export function applyWorkSettings(base: Readonly<RunSetup>, dutyId: string | null, options?: DutyOptions, timeout?: number | null,
  condition?: TriggerOptions) {
  const duty = dutyOptions.parse(options ?? {});
  const trigger = triggerOptions.parse(condition ?? {});
  // 선택 목록은 상위의 배정 가운데 골라 받을 이름이다. 누락된 이름은 런타임이
  // 채우지 않는다. 기존 도구/자산의 권한 검사는 실제 주체가 확정된 뒤에 한다.
  const layers: SettingLayers = {
    agent: { ...(base.model ? { model:base.model } : {}), ...(base.effort ? { effort:base.effort } : {}),
      ...(base.node ? { node:base.node } : {}), ...(base.timeoutMin ? { timeoutSec:base.timeoutMin*60 } : {}) },
    duty: { ...duty, ...(duty.node?.startsWith("node:") ? {node:duty.node.slice(5)} : {}), ...(timeout ? { timeoutSec:timeout*60 } : {}) },
    trigger: { ...trigger },
  };
  // 트리거에서만 지정한 선택은 현재 주체가 가진 전체 후보에서 거른다.
  for (const k of Object.keys(selections) as Choosable[]) {
    if (duty[k] === undefined && trigger[k] !== undefined) layers.duty![k] = trigger[k];
  }
  const effective = effectiveSettings(layers);
  const v = effective.values;
  const setup: RunSetup = {
    ...base, model: duty.model ?? base.model, effort: duty.effort ?? base.effort,
    ...(duty.node ? { node:duty.node === "workspace" ? null : duty.node.slice(5) } : {}),
    ...(trigger.resources ?? duty.resources ?? {}),
    ...(v.readOnly === true ? { builtin:false, home:"fresh" } : {}),
    ...(typeof v.timeoutSec === "number" ? { timeoutMin:v.timeoutSec/60 } : {}),
  };
  const scope: WorkScope = { ...(setup.memoryMb ? {memoryMb:setup.memoryMb} : {}), ...(dutyId ? { dutyId } : {}), ...(v.readOnly === true ? { readOnly:true } : {}) };
  for (const k of Object.keys(selections) as Choosable[]) if (Array.isArray(v[k])) scope[k] = v[k] as string[];
  return { setup, scope, effective, layers };
}
export type WorkSettings = ReturnType<typeof applyWorkSettings>;

export const JOB_HOOK_UNAVAILABLE = "코덱스 업무에서는 지정한 훅을 실행할 수 없습니다. 이 훅이 필요한 업무는 클로드에서 실행해 주세요.";
// 실행기의 코덱스 경로는 내장 도구가 필요하다. 읽기 전용을 풀거나 다른 모델로 몰래 바꾸지 않는다.
export function workModelIssue({ setup, scope }: WorkSettings): string | null {
  if (setup.memoryMb && setup.node) return "선택한 컴퓨터에서는 업무별 메모리 상한을 적용할 수 없습니다. 실행 위치를 웍스로 바꿔 주세요.";
  if (scope.readOnly && setup.node) return "읽기 전용 업무는 웍스에서만 실행할 수 있습니다. 실행 위치를 웍스로 바꿔 주세요.";
  if (scope.readOnly && scope.hooks?.length) return "읽기 전용 업무에서는 직접 지정한 훅을 실행할 수 없습니다.";
  if (!setup.model || providerOf(setup.model) !== "openai") return null;
  if (!isCodexModelId(setup.model)) return "코덱스 모델 이름은 gpt- 뒤에 영문 소문자, 숫자, 마침표, 붙임표로 1~59자를 적어 주세요.";
  if (scope.hooks?.length) return JOB_HOOK_UNAVAILABLE;
  return scope.readOnly
    ? "코덱스 모델은 읽기 전용 업무를 실행할 수 없습니다. 읽기 전용으로 실행하려면 업무에서 클로드 모델을 선택해 주세요."
    : null;
}

export function selectedTools(allowed: Iterable<string>, scope: WorkScope, mandatory: readonly string[]): string[] {
  return [...allowed].filter(k => scope.tools === undefined || scope.tools.includes(k) || mandatory.includes(k));
}

type Carried = Pick<PolicyAsset,"kind"|"id"> & { must?:boolean; pairedHook?:string };
const fields = { skill:"skills", hook:"hooks", subagent:"subagents", command:"commands", mcp:"apps" } as const;
export function carryChosen<T extends Carried>(all: T[], scope: WorkScope): T[] {
  const want = (a:T) => {
    if (a.must || a.kind === "opening") return true;
    const chosen = scope[fields[a.kind]];
    return !chosen || chosen.includes(a.id);
  };
  const paired = new Set(all.filter(want).map(a=>a.pairedHook).filter(Boolean));
  return all.filter(a=>want(a) || (a.kind === "hook" && paired.has(a.id)))
    .map(a=>a.kind === "hook" && scope.hooks?.includes(a.id) ? {...a,must:true} : a);
}
