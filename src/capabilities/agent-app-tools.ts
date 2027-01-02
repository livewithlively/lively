// 설치 앱의 새 권한은 관리자가 직접 확인한다. 이미 허용한 범위 안에서
// 업무별로 앱과 도구를 선택하는 API와 MCP는 agent_duties와 agent_duty_set이다.
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { agentAppsForAdmin, setAgentApp } from "../apps/agent-assignment.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import type { Capability, CapabilityCtx } from "./types.js";
import { isHumanSurface } from "./record-identity.js";
import { isAdmin } from "./principal.js";

const path="/api/ui/record/agents/:agent/app-tools";
const target={agent:z.string().trim().min(1).max(40)};
const stamp=z.string().regex(/^[a-f0-9]{24}$/);
const edit={...target,revision:stamp,release:stamp,app:z.string().trim().min(1).max(100),allow:z.boolean(),
  tools:z.array(z.string().min(1).max(128)).max(2048).optional(),assets:z.array(z.string().min(1).max(256)).max(512).optional(),
  inherit:z.boolean().optional(),reason:z.string().trim().min(1).max(500).refine(s=>!s.includes("\0"))};
function parse<T extends z.ZodRawShape>(shape:T,raw:unknown) {
  const value=z.object(shape).strict().safeParse(raw);
  if(!value.success) throw new HttpError(400,"에이전트와 앱, 변경할 권한을 확인해 주세요.");
  return value.data;
}

async function requireAdmin(user:LivelyUser,ctx?:CapabilityCtx) {
  if (!user?.userId || user.run || !isAdmin(user) || !await isHumanSurface(user,ctx)) {
    throw new HttpError(403,"에이전트의 앱 사용은 관리자가 설정 화면에서 허용합니다.");
  }
  if (!await agentRecordEnabled()) throw new HttpError(404,"이 웍스에서는 에이전트를 사용하지 않습니다.");
}

export const agentAppTools:Capability[]=[{
  name:"agent_app_tools",title:"설치 앱 사용 권한",description:"관리자가 담당에게 허용한 앱과 현재 판의 동의 범위를 확인합니다.",
  scope:"admin",mutates:false,input:target,strictInput:true,
  expose:{mcp:false,rest:[{method:"GET",paths:[path],parse:req=>({agent:req.params?.agent})}]},
  handler:async(raw,user,ctx)=>{
    await requireAdmin(user,ctx);
    return agentAppsForAdmin(parse(target,raw).agent);
  },
},{
  name:"agent_app_tools_set",title:"설치 앱 사용 권한 변경",description:"관리자가 확인한 앱 한 판만 허용하거나 이전 허용을 거둡니다.",
  scope:"admin",mutates:true,input:edit,strictInput:true,
  expose:{mcp:false,rest:[{method:"POST",paths:[path],parse:req=>({...req.body as object,agent:req.params?.agent})}]},
  handler:async(raw,user,ctx)=>{
    await requireAdmin(user,ctx);
    const input=parse(edit,raw);
    return setAgentApp(input.agent,input,user.userId);
  },
}];
