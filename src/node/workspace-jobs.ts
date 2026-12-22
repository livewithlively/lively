// #6704. 작업 폴더를 묶고 푸는 일을 뒤에서 돌리고 결과를 묻게 한다. 큰 폴더는 한 번의 요청 시간을 넘긴다.
// 노드와 중앙이 같은 코드를 쓴다. 파일은 표를 들고 게이트웨이와 직접 주고받는다.
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { ensureProvisionBase, sharedRepoPath, type RepoProvisionAuth } from "../project/project-provision.js";
import { resolveRootPath } from "../terminal/profiles.js";
import { createKeyedSerializer } from "../terminal/restore-adopt.js";
import { execDir } from "./exec-record.js";
import { runPackJob } from "./workspace-pack-job.js";

type Reply=Record<string,unknown>;
interface Job { state:"running"|"done"|"failed"; result?:Reply; code?:string; at:number }
const jobs=new Map<string,Job>();
const KEEP_MS=60*60_000;
const str=(v:unknown)=>typeof v==="string"?v:"";

// 컴퓨터 하나가 끊기면 한 폴더를 함께 쓰던 세션들이 한꺼번에 이어받는다. 앞 판을 놓았다고 적은 다음에 뒤 판의 기준을 물어야,
// 늦게 닿은 옛 판이 더 새 파일을 덮지 않는다.
const pulls=createKeyedSerializer();
/** 한 폴더에는 한 번에 하나만 푼다. */
export const oneAtATime=<T>(folder:string,work:()=>Promise<T>)=>pulls.run(folder,work);

type Work=(a:Reply)=>Promise<Reply>;
/** 이 프로세스의 계정으로 돌린다. */
export async function ownFiles(a:Reply):Promise<Reply> {
  const user=(a.user ?? {userId:str(a.owner)}) as LivelyUser;
  const root=(await resolveRootPath(user,str(a.rootKey),str(a.subpath),null)).abs;
  const top=str(a.subpath).replace(/^\/+|\/+$/g,""), cwd=str(a.cwd).replace(/^\/+|\/+$/g,"");
  const base={root,url:a.url,headers:a.headers,api:a.api,tmp:path.join(execDir(),"pack"),cacheFile:path.join(execDir(),"pack",str(a.session)+".json"),
    session:a.session,cwd:cwd.startsWith(top+"/") ? cwd.slice(top.length+1) : ""};
  if (a.action==="push") return runPackJob({op:"push",...base,origins:a.origins});
  // 새 컴퓨터에는 저장소의 원본이 없을 수 있다. 등록된 저장소만, 그 사람의 자격으로 받아 둔다.
  const repos:Record<string,string>={};
  for (const [at,r] of Object.entries((a.repos ?? {}) as Record<string,{name:string;inject?:RepoProvisionAuth}>)) {
    const got=await ensureProvisionBase(r.name,user.userId??null,r.inject);
    if (got.status!=="error") repos[at]=sharedRepoPath(r.name);
  }
  return oneAtATime(root,()=>runPackJob({op:"pull",...base,repos,aside:a.aside}));
}

export async function runPack(op:"files"|"filesStatus",a:Reply,work:Work=ownFiles):Promise<Reply> {
  const id=str(a.job), found=jobs.get(id);
  if (op==="files" && !found) {
    for (const [k,j] of jobs) if (j.state!=="running" && Date.now()-j.at>KEEP_MS) jobs.delete(k);
    const job:Job={state:"running",at:Date.now()};
    jobs.set(id,job);
    void work(a).then(result=>{ job.result=result; job.state="done"; },e=>{ job.code=String((e as {code?:unknown}).code ?? (e as Error).message).slice(0,200); job.state="failed"; })
      .finally(()=>{ job.at=Date.now(); });
    // 작은 폴더는 곧 끝난다. 다시 묻지 않게 잠깐 기다려 준다.
    for (const until=Date.now()+1_500;job.state==="running" && Date.now()<until;) await new Promise(r=>setTimeout(r,50));
  }
  const j=jobs.get(id);
  if (!j) return {state:"failed",code:"restarted"};
  return j.state==="running" ? {state:"running",waitMs:400} : {state:j.state,result:j.result,code:j.code};
}
