// 앱이 제공하는 업무 기능을 찾는다. 목록에는 실행 당시의 권한·동의가 담기지 않는다.
// 기본 앱은 기존 주소와 이름을 그대로, 설치 앱은 확인한 판과 입력 규격을 함께 알려 준다.
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import type { Capability } from "./types.js";
import { capAllowed, capMutates } from "./cap-permission.js";
import { toolAllowed } from "../apps/grant.js";
import { featureOwner } from "../apps/property-model.js";
import { forbiddenToolsFor } from "../org/store/harness-rules.js";
import { listBuiltinOverrides } from "../org/store/tools.js";
import { gatedOffToolNames, withToolsOff } from "../mcp/mcp-surface.js";
import { appMcpToolContract, consentPresentation } from "../apps/app-mcp-decl.js";
import { availableAppTools, callAppDeclaredTool } from "../mcp/app-declared-tools.js";

function check<T extends z.ZodRawShape>(shape: T, raw: unknown) {
  const parsed = z.object(shape).strict().safeParse(raw);
  if (!parsed.success) throw new HttpError(400,"기능 이름과 입력을 확인해 주세요.",{body:{code:"bad_args"}});
  return parsed.data;
}

const search = {
  app: z.string().trim().min(1).max(100).optional().describe("제공하는 앱 또는 코어의 키입니다."),
  name: z.string().trim().min(1).max(160).optional().describe("이름이 일치하는 기능의 입력 규격까지 확인합니다."),
  query: z.string().trim().max(120).optional().describe("기능 이름이나 제목의 일부를 씁니다."),
  offset: z.number().int().min(0).max(100000).optional(), limit:z.number().int().min(1).max(100).optional(),
};
const numberParam = (x:unknown) => typeof x === "string" && /^\d+$/.test(x) ? Number(x) : x;
const base = "/api/ui/operations";
const appRoute = (write:boolean) => base + "/apps/" + (write ? "write" : "read");
type Operation = { app:string; name:string; title:string; write:boolean; api:string[]; mcp:string;
  description?: string; consent?:boolean; contract?:string; release?:string; input?:unknown; output?:string };
const mismatch = () => new HttpError(403,"이 호출자의 권한으로는 앱 기능 목록을 볼 수 없습니다.");
const memberOnly = (u:LivelyUser) => {
  if (!u.userId || u.appId || u.appServer) throw mismatch();
};

export function operationCatalog(registry:()=>ReadonlyMap<string,Capability>, schema:(input:unknown)=>unknown):Capability {
  return {
    name:"app_operations", title:"앱 기능 찾기", scope:"memory", mutates:false, strictInput:true,
    description:"현재 호출할 수 있는 업무의 API 주소와 MCP 이름을 함께 찾습니다. name으로 조회하면 입력 규격도 나옵니다. 설치 앱 도구는 받은 contract와 release로만 호출하세요.",
    input:search,
    expose:{mcp:true,rest:[{method:"GET",paths:[base],parse:req=>check(search,{...req.query,
      limit:numberParam(req.query?.limit),offset:numberParam(req.query?.offset)})}]},
    handler:async(raw,user,ctx)=>{
      memberOnly(user);
      const { app, name, query, offset=0, limit=30 } = check(search,raw);
      const only = !!ctx?.readOnly, q = query?.toLowerCase();
      const matches = (key:string,id:string,title:string) => (!app || app === key) && (!name || name === id)
        && (!q || (id+" "+title).toLowerCase().includes(q));
      const { sessionToolFilter } = await import("../agent-runtime/session-assets.js");
      const [override,off,forbidden,permitted,installed] = await Promise.all([
        listBuiltinOverrides(),gatedOffToolNames(),forbiddenToolsFor(user),sessionToolFilter(user),availableAppTools(user,only),
      ]);
      const current = withToolsOff(override,off), caps = registry();
      const results:Operation[] = [];
      for (const cap of caps.values()) {
        if (!cap.expose.mcp || !cap.expose.rest || !capAllowed(user,cap)) continue;
        const title = cap.title || cap.name, owner = featureOwner(cap.name) ?? "core:apps";
        if (!matches(owner,cap.name,title) || current?.get(cap.name) === false || forbidden.includes(cap.name)
          || !permitted(cap.name) || (user.toolCeiling && !toolAllowed(user.toolCeiling,cap.name))) continue;
        const write = capMutates(cap);
        if (only && write) continue;
        results.push({ app:owner,name:cap.name,title,write,mcp:cap.name,
          api:cap.expose.rest.flatMap(m => m.paths.map(path => m.method+" "+path)),
          ...(name ? {description:cap.description,input:schema(cap.input),output:cap.mcpContent ? "content" : "json"} : {}),
        });
      }
      const claimed = new Set(caps.keys());
      for (const offered of installed) for (const d of offered.decls) {
        if (claimed.has(d.name)) continue;
        claimed.add(d.name);
        const shown = offered.agreed ? { title:d.title ?? d.name, description:d.description } : consentPresentation(offered.title,d);
        if (!matches(offered.row.id,d.name,shown.title)) continue;
        const write = d.level !== "L0";
        results.push({ app:offered.row.id,name:d.name,title:shown.title,write,mcp:d.name,api:["POST "+appRoute(write)],
          consent:offered.agreed, ...(offered.agreed ? {contract:appMcpToolContract(d),release:offered.release} : {}),
          ...(name ? {description:shown.description,output:"content",...(offered.agreed ? {input:d.input} : {})}:{}),
        });
      }
      results.sort((a,b)=>a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
      return { operations:results.slice(offset,offset+limit), total:results.length,
        next:offset+limit<results.length ? offset+limit : null,
        ...(name ? { errors:["bad_args","forbidden","consent_required","tool_changed","tool_unavailable","request_pending","request_finished","request_unknown","request_conflict"],
           idempotency:{api:"Idempotency-Key",mcp:"_meta.lively/idempotencyKey"} } : {}) };
    },
  };
}

const appCall = {
  app:z.string().min(1).max(100), name:z.string().min(1).max(160),
  contract:z.string().regex(/^[a-f0-9]{16}$/), release:z.string().regex(/^[a-f0-9]{24}$/),
  arguments:z.record(z.unknown()).optional(),
  request_id:z.string().min(1).max(128).optional(),
};

// 설치 앱은 단일 도구의 MCP 호출과 동일한 구현으로 들어간다. API의 임의 실행기·토큰·세션 지정은 허용하지 않는다.
export function installedOperation(write:boolean):Capability {
  return {
    name:write ? "app_operation_write" : "app_operation_read",
    title:write ? "설치 앱 변경 실행" : "설치 앱 조회 실행",
    description:"app_operations에서 확인한 앱과 도구의 현재 규격을 사용해 호출합니다. 변경을 재시도할 때는 처음 보낸 request_id를 그대로 씁니다.",
    scope:"memory", mutates:write, input:appCall, strictInput:true,
    expose:{mcp:true,rest:[{method:"POST",paths:[appRoute(write)],parse:req=>check(appCall,req.body)}]},
    handler:async(raw,user,ctx)=>{
      memberOnly(user);
      const args = check(appCall,raw);
      if (write && ctx?.readOnly) throw mismatch();
      const key = ctx?.requestKey ?? args.request_id;
      if (ctx?.requestKey && args.request_id && key !== args.request_id) {
        throw new HttpError(400,"요청 번호가 서로 다릅니다.",{body:{code:"invalid_request_key"}});
      }
      const response = await callAppDeclaredTool({appId:args.app,name:args.name,contract:args.contract,
        release:args.release,readOnly:!write},args.arguments ?? {}, {
        authInfo:{extra:user}, _meta:{"lively/idempotencyKey":key},
        requestInfo:{ headers:ctx?.session ? {"x-lively-session":ctx.session} : {} },
      });
      if (response.isError) {
        const code = String(response._meta?.["lively/code"] ?? "executor_failed");
        const status = code === "bad_args" || code === "invalid_request_key" ? 400 :
          code === "tool_unavailable" ? 404 : code === "tool_changed" || code.startsWith("request_") ? 409 :
          code === "executor_failed" ? 502 : 403;
        throw new HttpError(status,response.content[0].text,{body:{code}});
      }
      return response;
    },
    mcpContent:out=>(out as {content:{type:"text";text:string}[]}).content,
  };
}
