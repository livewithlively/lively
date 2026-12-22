// #6704. 노드의 실행 자리를 이 컴퓨터의 tmux·하네스·프로세스에 잇는다. 판정과 순서는 exec-seat.ts에 있다.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { LivelyUser } from "../context.js";
import { applyValidatedInvites, createSession, killSession } from "../terminal/terminal-sessions.js";
import { ensureMemberOsUser } from "../terminal/profiles.js";
import { SEAT_ARGV0 } from "../terminal/catalog.js";
import { endSeat, holdSeat, leaseSeat } from "../terminal/local-seats.js";
import { listSessionPanePids, muxServer, sessionGoneOnNode, tmuxQuiet } from "../terminal/tmux-exec.js";
import { removeSessionTokens } from "../terminal/session-token-file.js";
import { stopJobPane } from "./job-pane.js";
import { ensureGuard } from "./lease-guard.js";
import { probeSessionProcTable, sessionPanePids } from "../sessions/container-jobs.js";
import { readProcTable, sessionJobDetails } from "../sessions/session-rss.js";
import type { SeatHost } from "./exec-seat.js";
import { CONTAINER_GATEWAY, contained, memberFiles } from "./member-files.js";
import { seatFiles, transcriptAt, transcriptHome } from "./seat-files.js";
import { ownFiles } from "./workspace-jobs.js";

const run=promisify(execFile);
// 고객 컴퓨터의 게스트에서는 세션의 파일이 그 사람의 파일 도우미에게만 보인다. 그 밖의 노드는 null이고, 이 프로세스가 직접 다룬다.
const osUserOf=(user:unknown)=>ensureMemberOsUser(user as LivelyUser);
// 등록 에이전트의 작업(job-…)도 같은 자리 규약으로 멈추고 잇는다(#6706). 사람 세션과 이름만 다르다.
// 게스트에서도 컨테이너가 아니라 이 에이전트의 tmux에서 돈다.
const isJob=(session:string)=>session.startsWith("job-"), boxed=(session:string)=>contained() && !isJob(session), panePids=(session:string)=>listSessionPanePids(isJob(session) ? "job-" : "box-");

export const nodeSeatHost:SeatHost={
  now:Date.now, broker:session=>boxed(session) ? {hold:q=>holdSeat(q),lease:q=>leaseSeat(q),end:q=>endSeat(q)} : null,
  guard:async session=>boxed(session) || ensureGuard(),
  async holdable(session) {
    if (process.platform==="win32") return true;
    const pids=(await panePids(session)).panes.get(session)??[];
    const args=await Promise.all(pids.map(p=>run("ps",["-ww","-o","args=","-p",String(p)],{timeout:3_000}).then(r=>r.stdout,()=>"")));
    return args.length>0 && args.every(a=>a.includes(SEAT_ARGV0));
  },
  async input(session,on) { await tmuxQuiet(["select-pane",on?"-e":"-d","-t",session]); },
  // 목록을 못 본 것과 그 세션이 없는 것을 가른다. 서버가 아예 없으면 확답 술어에 한 번 더 묻는다.
  async panes(session) {
    const seen=await panePids(session);
    if (seen.ok) return seen.panes.get(session)??[];
    return await sessionGoneOnNode(session).catch(()=>false) ? [] : null;
  },
  mux:muxServer,
  gone:session=>sessionGoneOnNode(session),
  async close(session) {
    if (isJob(session)) return void await stopJobPane(session);
    await killSession({} as LivelyUser,session,{admin:true});
    await removeSessionTokens(session);
  },
  async create(user,input,invites) {
    const made=await createSession(user,input);
    if (invites.length) { await applyValidatedInvites(user,made.id,invites); made.invites=invites; }
    return made;
  },
  async jobs(session) {
    // 윈도우는 프로세스 그룹이 없어 하네스의 도우미와 작업을 가를 수 없다. 하네스가 훅으로 알린 작업 수를 게이트웨이가 먼저 본다.
    if (process.platform==="win32") return [];
    // 컨테이너 안의 프로세스는 여기서 보이지 않는다. 그 안에 묻는다.
    if (boxed(session)) {
      const [pids,inside]=await Promise.all([sessionPanePids(session),probeSessionProcTable(session).catch(()=>new Map())]);
      return pids && inside.size ? sessionJobDetails(inside,new Map([[session,pids]])).get(session)??[] : null;
    }
    const [seen,table]=await Promise.all([panePids(session),readProcTable()]);
    const roots=seen.panes.get(session);
    if (!seen.ok || !table.size || !roots?.some(pid=>table.has(pid))) return null;
    return sessionJobDetails(table,new Map([[session,roots]])).get(session)??[];
  },
  transcript:async q=>transcriptAt(q,await osUserOf({userId:q.owner})),
  destination:async (user,q)=>transcriptHome(user,q,await osUserOf(user)),
  files:async owner=>seatFiles(await osUserOf({userId:owner})),
  async work(a) {
    const osUser=await osUserOf(a.user ?? {userId:a.owner});
    if (!osUser) return ownFiles(a);
    // 받은 주소는 서버의 바깥 주소다. 게스트의 세션은 사설망에 닿지 못하므로 컨테이너 안에서 서버로 가는 길로 바꾼다.
    return memberFiles({...a,url:contained() ? CONTAINER_GATEWAY+new URL(String(a.url)).pathname : a.url},osUser);
  },
};
