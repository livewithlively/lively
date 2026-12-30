import { z } from "zod";
import { permits } from "../auth/permissions.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { executionSessionProject } from "../v6/execution-session-store.js";
import { bindSessionTask, sessionTaskList, setSessionTaskOrder, taskForProjectSession } from "../v6/session-task.js";
import { canSeeProjectRow, effectiveViewer } from "../v6/visibility.js";
import type { Capability } from "./types.js";

const idSchema=z.number().int().positive();
const sessionId=z.string().trim().min(1).max(256);
const order=z.array(idSchema).max(30);
const forSession={id:idSchema,session_id:sessionId};
const queuePath="/api/ui/v6/projects/:id/sessions/:sid/tasks";
const parseSession=(req:{params:Record<string,unknown>})=>({id:Number(req.params.id),session_id:String(req.params.sid??"").trim()});

// 세션의 목록·과업은 본인의 신원으로만 확인한다. 프로젝트를 읽을 수 있어도 남의 세션 순서를 고치지 못한다.
function ownMember(user:LivelyUser) {
  if(!user.userId || user.appId || user.appServer || user.run || user.entrustedBy || user.toolCeiling!=null)
    throw new HttpError(403,"본인 권한으로만 프로젝트의 대화를 확인할 수 있습니다.");
  return user.userId;
}
async function checkedQueue(user:LivelyUser,id:number,sid:string) {
  const owner=ownMember(user);
  if(!idSchema.safeParse(id).success || !sessionId.safeParse(sid).success) throw new HttpError(400,"프로젝트와 세션을 지정해 주세요.");
  const viewer=await effectiveViewer(owner);
  if((viewer!==null && !await canSeeProjectRow(id,viewer)) ||
      (await executionSessionProject(sid,owner))?.project_id!==id) {
    throw new HttpError(404,"이 프로젝트에서 내 세션을 찾을 수 없습니다.");
  }
  return owner;
}

// 원래 프로젝트 화면과 공통 API가 같은 프로젝트·세션·과업을 검사한다.
export async function projectQueueRead(user: LivelyUser, id: number, sid: string) {
  const owner = await checkedQueue(user, id, sid);
  return { session_id: sid, tasks: await sessionTaskList(sid, owner, id) };
}

export async function projectQueueBind(user: LivelyUser, id: number, sid: string, taskIdRaw: number) {
  if (!permits(user, "memory", { perm: "content", level: "write" })) throw new HttpError(403, "과업을 수정할 권한이 없습니다.");
  const owner = await checkedQueue(user, id, sid);
  const task = Number.isInteger(taskIdRaw) && taskIdRaw > 0 ? await taskForProjectSession(id, taskIdRaw) : null;
  if (!task) throw new HttpError(400, `태스크 #${taskIdRaw} 는 이 프로젝트의 태스크가 아닙니다`);
  const bound = await bindSessionTask({ sessionId: sid, owner, taskId: task.id, projectId: id });
  if (!bound) throw new HttpError(404, "이 세션에 태스크를 연결하지 못했습니다. 내 세션이 아니거나 이 프로젝트의 세션이 아닙니다.");
  return { ok: true, session_id: sid, task: bound };
}

export async function projectQueueUpdate(user:LivelyUser,id:number,sid:string,raw:unknown) {
  if (!permits(user,"memory",{perm:"content",level:"write"})) throw new HttpError(403,"과업을 수정할 권한이 없습니다.");
  const owner=await checkedQueue(user,id,sid);
  const parsed=order.safeParse(raw);
  if(!parsed.success || new Set(parsed.data).size!==parsed.data.length)
    throw new HttpError(400,"과업 번호를 중복 없이 30개까지 지정해 주세요.");
  const tasks=await setSessionTaskOrder({ sessionId:sid,owner,taskIds:parsed.data,projectId:id });
  if(!tasks) throw new HttpError(404,"순서를 바꾸지 못했습니다. 내 세션이 아니거나, 이 세션이 속한 프로젝트의 태스크가 아닌 것이 있습니다.");
  return {ok:true,session_id:sid,tasks};
}

export const projectSessionCapabilities:Capability[]=[
  {
    name:"project_rules_get_v6",title:"프로젝트 규칙",scope:"memory",mutates:false,strictInput:true,
    description:"담당자가 이 프로젝트의 작업 폴더에 정한 규칙을 읽습니다.",
    input:{id:idSchema},expose:{mcp:true,rest:[{method:"GET",paths:["/api/ui/v6/projects/:id/rules"],parse:r=>({id:Number(r.params.id)})}]},
    async handler({id},user) {
      const {projectRules}=await import("../project/project-routes.js");
      return projectRules(user,id);
    },
  },
  {
    name:"project_sessions_v6",title:"프로젝트 대화",scope:"memory",mutates:false,strictInput:true,
    description:"이 프로젝트에서 입장할 수 있는 대화와 내 세션을 찾습니다. 대화 본문은 포함하지 않습니다.",
    input:{id:idSchema},expose:{mcp:true,rest:[{method:"GET",paths:["/api/ui/v6/projects/:id/sessions"],parse:r=>({id:Number(r.params.id)})}]},
    async handler({id},user,ctx) {
      ownMember(user);
      const {projectSessions}=await import("../project/project-routes.js");
      const result=await projectSessions(user,id);
      if(ctx?.source!=="mcp") return result;
      return {sessions:result.sessions.flatMap(s=>{
        const r=s as unknown as Record<string,unknown>;
        if(r.incognito) return [];
        return [{id:r.id,label:r.label,project_id:id,owner:r.owner,status:r.status}];
      })};
    },
  },
  {
    name:"project_session_tasks_v6",title:"세션이 맡은 과업",scope:"memory",mutates:false,strictInput:true,
    description:"내 세션에서 이 프로젝트의 과업을 수행할 순서와 현재 과업을 확인합니다.",
    input:forSession,expose:{mcp:true,rest:[{method:"GET",paths:[queuePath],parse:parseSession}]},
    async handler({id,session_id:sid},user) {
      return projectQueueRead(user,id,sid);
    },
  },
  {
    name:"project_session_tasks_set_v6",title:"세션의 과업 순서",scope:"memory",mutates:true,strictInput:true,
    description:"내 세션에 맡길 이 프로젝트의 과업 번호를 순서대로 최대 30개 지정합니다. 빈 배열은 할당 목록을 비웁니다.",
    input:{...forSession,taskIds:order},expose:{mcp:true,rest:[
      {method:"POST", paths:[queuePath], parse:r=>({...parseSession(r),taskIds:r.body?.taskIds})},
      // 기존 프로젝트 화면에서는 번호를 문자열로도 보낸다. 실제 권한·중복·소속 검사는 같다.
      {method:"PUT", paths:[queuePath], parse:r=>{
        const ids: unknown = r.body?.taskIds;
        if (!Array.isArray(ids)) throw new HttpError(400,"taskIds(순서대로 태스크 번호 배열)가 필요합니다");
        return {...parseSession(r), taskIds:ids.map(v=>typeof v==="string" && /^\d+$/.test(v) ? Number(v) : v)};
      }},
    ]},
    async handler({id,session_id:sid,taskIds},user) {
      return projectQueueUpdate(user,id,sid,taskIds);
    },
  },
  {
    name:"project_session_bind_v6",title:"세션에 과업 맡기기",scope:"memory",mutates:true,strictInput:true,
    description:"내 세션이 같은 프로젝트의 과업을 맡아 진행하도록 합니다. 연결한 과업은 진행 중으로 바뀝니다.",
    input:{...forSession,taskId:idSchema},expose:{mcp:true,rest:[{method:"POST",paths:["/api/ui/v6/projects/:id/sessions/:sid/task"],
      parse:r=>({...parseSession(r),taskId:Number(r.body?.taskId)})}]},
    async handler({id,session_id:sid,taskId},user) {
      return projectQueueBind(user,id,sid,taskId);
    },
  },
];
