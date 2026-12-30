// 제품 앱은 필요한 처리기를 스스로 등록한다. 접근 정책과 도구·주소 연결은 코어가 한 번 적용한다.
import type { Capability } from "../../capabilities/types.js";
import { productToolOwner } from "../provider.js";
import { install as core } from "./core/capabilities.js";
import { install as dashboard } from "./dashboard/capabilities.js";
import { install as companyBrain } from "./company-brain/capabilities.js";
import { install as agentRecord } from "./agent-record/capabilities.js";
import { install as projects } from "./projects/capabilities.js";
import { install as connect } from "./connect/capabilities.js";
import { install as builder } from "./builder/capabilities.js";
import { install as browser } from "./browser/capabilities.js";
import { install as learn } from "./learn/capabilities.js";

export interface Context {
  registry:()=>ReadonlyMap<string,Capability>;
  toInputSchema:(value:unknown)=>unknown;
}
export interface Install extends Context {
  // 기존 REST 경로는 매개변수가 겹친다. 고정 경로와 매개변수 경로의 순서를 보존한다.
  add:(order:number, handlers:readonly Capability[])=>void;
}
const providers:Record<string,(ctx:Install)=>void>={
  "core":core,
  "dashboard":dashboard,
  "company-brain":companyBrain,
  "agent-record":agentRecord,
  "projects":projects,
  "connect":connect,
  "builder":builder,
  "browser":browser,
  "learn":learn,
};

export function registerProducts(ctx:Context, modules=providers, lookup=productToolOwner):Capability[] {
  const offered=new Set<string>();
  const claimed=new Map<string,{handler:Capability;order:number;index:number}>();
  for (const [product,install] of Object.entries(modules)) {
    install({...ctx,add(order,handlers) {
      handlers.forEach((handler,index)=>{
        const owner=lookup(handler.name);
        if (!owner) throw new Error("등록할 앱이 없습니다. "+handler.name);
        offered.add(handler.name);
        if ((owner.startsWith("core:")?"core":owner)!==product) return;
        if (claimed.has(handler.name)) throw new Error("기능을 두 번 등록했습니다. "+handler.name);
        claimed.set(handler.name,{handler,order,index});
      });
    }});
  }
  for (const name of offered) if (!claimed.has(name)) throw new Error("다른 앱의 기능을 등록할 수 없습니다. "+name);
  return [...claimed.values()].sort((a,b)=>a.order-b.order || a.index-b.index).map(x=>x.handler);
}
