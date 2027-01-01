// 제품 기능·자산의 소유자를 등록하는 유일한 경로. 앱이 끄는 것은 자신이 제공하는 것뿐이다.
// 앱별로 따로 설치한 자산과 개인 자산에는 이 표를 적용하지 않는다.
import { features as owners } from "./providers/definitions.js";
import { PRODUCT_PACKAGES } from "./product-keys.js";
import { assets as companyBrain } from "./providers/company-brain/assets.js";
import { assets as agentRecord } from "./providers/agent-record/assets.js";
import { assets as projects } from "./providers/projects/assets.js";
import { assets as browser } from "./providers/browser/assets.js";
import { assets as learn } from "./providers/learn/assets.js";
import { assets as builder } from "./providers/builder/assets.js";
import { assets as connect } from "./providers/connect/assets.js";
import { assets as dashboard } from "./providers/dashboard/assets.js";
import { assets as core } from "./providers/core/assets.js";

type Assets = Partial<Record<"hook" | "skill" | "subagent" | "command",readonly string[]>>;
const declarations: Record<string,Assets> = {
  "company-brain": companyBrain,
  "agent-record": agentRecord,
  "projects": projects,
  "browser": browser,
  "learn": learn,
  "builder": builder,
  "connect": connect,
  "dashboard": dashboard,
  "core": core,
};
const features = new Map<string, string>();
const assets = new Map<string,string>();
function register(index:Map<string,string>, key:string, owner:string) {
  if (index.has(key)) throw new Error("담당이 둘입니다. " + key);
  index.set(key,owner);
}
for (const spec of Object.values(owners)) {
  const name = spec.packageKey ?? ("dataOwner" in spec && spec.dataOwner);
  if (name) for (const key of spec.features) register(features,key,name);
}
for (const [owner,entry] of Object.entries(declarations)) {
  for (const [kind,ids] of Object.entries(entry)) for (const id of ids) register(assets,kind+":"+id,owner);
}
export const productToolOwner = (name: string) => features.get(name) ?? null;
export const productAssetOwner = (kind:string,id:string) => assets.get(kind+":"+id) ?? null;
const titles = new Map<string,string>([["core","라이블리"],...PRODUCT_PACKAGES.map(p=>[p.key,p.label] as const)]);
/** 스킬과 훅에 제공 앱의 이름을 붙인다. 여러 앱이 함께 쓰는 것은 라이블리로 적고, 워크스페이스·에이전트·설치한 앱의 것에는 붙이지 않는다. */
export function withProvider<T extends {id:string; kind?:string; source?:string; agent_key?:string|null; app_id?:string|null}>(items:readonly T[]) {
  return items.map((a):T & {provider_title?:string}=>{
    const own=a.agent_key || a.app_id || (a.source !== undefined && a.source !== "workspace");
    const title=own ? undefined : titles.get(productAssetOwner(a.kind ?? "hook",a.id) ?? "");
    return title ? {...a,provider_title:title} : a;
  });
}
export function productAssetIds(owner:string):string[] {
  return [...assets].filter(([,app])=>app===owner).map(([id])=>id);
}
