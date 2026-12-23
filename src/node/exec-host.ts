// #6704. 노드의 실행 자리를 이 컴퓨터의 tmux·하네스·프로세스에 잇는다. 판정과 순서는 exec-seat.ts에 있다.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { LivelyUser } from "../context.js";
import { applyValidatedInvites, createSession, killSession } from "../terminal/terminal-sessions.js";
import { resolveRootPath } from "../terminal/profiles.js";
import { harnessIo } from "../terminal/harness-io/adapter.js";
import { locateTranscript } from "../terminal/harness-io/locate.js";
import { findCodexRolloutAt, forkHomes } from "../terminal/session-fork-copy.js";
import { forkCopyDest } from "../terminal/session-fork.js";
import { SEAT_ARGV0, tenantSlug } from "../terminal/catalog.js";
import { endSeat, holdSeat, leaseSeat } from "../terminal/local-seats.js";
import { tmuxInSessionContainer } from "../terminal/session-tmux.js";
import { listSessionPanePids, muxServer, sessionGoneOnNode, tmuxQuiet } from "../terminal/tmux-exec.js";
import { removeSessionTokens } from "../terminal/session-token-file.js";
import { stopJobPane } from "./job-pane.js";
import { ensureGuard } from "./lease-guard.js";
import { readProcTable, sessionJobDetails } from "../sessions/session-rss.js";
import type { SeatHost } from "./exec-seat.js";

const run=promisify(execFile);
const contained=()=>tmuxInSessionContainer(tenantSlug());
// 등록 에이전트의 작업(job-…)도 같은 자리 규약으로 멈추고 잇는다(#6706). 사람 세션과 이름만 다르다.
const isJob=(session:string)=>session.startsWith("job-"), panePids=(session:string)=>listSessionPanePids(isJob(session) ? "job-" : "box-");

export const nodeSeatHost:SeatHost={
  now:Date.now, broker:()=>contained() ? {hold:q=>holdSeat(q),lease:q=>leaseSeat(q),end:q=>endSeat(q)} : null,
  guard:async()=>contained() || ensureGuard(),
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
    // 컨테이너 안의 프로세스도 여기서 보이지 않는다.
    if (process.platform==="win32" || contained()) return [];
    const [seen,table]=await Promise.all([panePids(session),readProcTable()]);
    const roots=seen.panes.get(session);
    if (!seen.ok || !table.size || !roots?.some(pid=>table.has(pid))) return null;
    return sessionJobDetails(table,new Map([[session,roots]])).get(session)??[];
  },
  async transcript(q) {
    if (q.harness==="codex") {
      const {codexHome}=forkHomes({userId:q.owner} as LivelyUser,null,q.hostProfile);
      return findCodexRolloutAt({osUser:null,codexHome},q.conversation);
    }
    const io=harnessIo(q.harness);
    if (!io || (io.convIdOk && !io.convIdOk(q.conversation))) return null;
    return (await locateTranscript(io,{cwd:q.dir,convId:q.conversation,owner:q.owner,reportedPath:q.reported}))?.file??null;
  },
  async destination(user,q) {
    const homes=forkHomes(user,null,q.hostProfile);
    if (q.harness==="codex") {
      // 같은 대화의 파일이 둘이면 코덱스가 어느 쪽을 이을지 알 수 없다. 이미 있으면 그 자리를 쓴다.
      const have=await findCodexRolloutAt({osUser:null,codexHome:homes.codexHome},q.conversation);
      if (have) return have;
    }
    const cwd=(await resolveRootPath(user,q.rootKey||"personal",q.subpath||"",null)).abs;
    return forkCopyDest({harness:q.harness,convId:q.conversation,cwd:path.resolve(cwd),...homes,sourceName:q.sourceName,firstLine:q.firstLine});
  },
};
