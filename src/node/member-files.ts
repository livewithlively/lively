// #6704. 구성원마다 계정이 나뉜 자리에서 작업 폴더를 담고 푼다. 이 프로세스의 계정으로는 그 파일을 고칠 수 없고, git은 저장소의 설정이 시키는
// 프로그램까지 돌린다. 그래서 그 사람의 계정으로 돌리고, 세션을 컨테이너로 띄우는 자리(매니지드 중앙, 고객 컴퓨터의 게스트)면 그 세션의
// 컨테이너 안에서 돌린다.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { LivelyUser } from "../context.js";
import { gatewayCapability } from "../sessions/gateway-capabilities.js";
import { tenantSlug } from "../terminal/catalog.js";
import { endSeat, releaseSeat, reserveSeat, seatCapabilities, type SeatLimits } from "../terminal/local-seats.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { effectiveSessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { oneAtATime, ownersOf } from "./workspace-jobs.js";
import { resolveRootPath } from "../terminal/profiles.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, tmuxInSessionContainer } from "../terminal/session-tmux.js";
import { memberMkdir, nodeJsonAt } from "../terminal/terminal-member-fs.js";
import { prepareMemberHome } from "../terminal/sessions.js";

type Args=Record<string,any>;
const JOB_MS=20*60_000, OPEN_MS=15*60_000;
export const contained=()=>tmuxInSessionContainer(tenantSlug());
/** 세션 컨테이너 안에서 서버로 오는 주소. 중앙은 브로커가, 게스트는 관리 프로세스가 워크스페이스의 서버로 잇는다(lvly-cloud mcpsock · guest relay). */
export const CONTAINER_GATEWAY="http://127.0.0.1:8080";

// 그 자리에는 우리 코드가 없다. 묶음(scripts/build-workspace-pack.mjs)을 표준 입력으로 넘겨 그대로 불러온다. 세션으로 가는 중계는 입력이
// 끝났다고 알려 주지 않으므로(session-exec-relay) 줄바꿈을 끝으로 읽는다. 중계가 끊겨도 저쪽의 일은 남으므로 시간도 스스로 잰다.
export const PACK_LOADER=`process.umask(2);setTimeout(()=>{process.stderr.write("작업 폴더를 옮기는 시간이 다 됐습니다");process.exit(1)},${JOB_MS}).unref();let d="";`+
  `process.stdin.setEncoding("utf8").on("data",async function f(c){d+=c;if(!d.endsWith("\\n"))return;process.stdin.off("data",f).pause();const {code,input}=JSON.parse(d);`+
  `const m=await import("data:text/javascript;base64,"+code);process.stdout.write(JSON.stringify(await m.runPackJob(input)),()=>process.exit(0))})`;
// 노드 에이전트는 파일 하나로 배포되므로 그 글을 안에 싣는다(scripts/build-node-agent.mjs).
declare const __WORKSPACE_PACK__:string|undefined;
let bundle:Promise<string>|undefined;
export const packCode=()=>bundle ??= typeof __WORKSPACE_PACK__==="string" ? Promise.resolve(__WORKSPACE_PACK__) : readFile(new URL("../workspace-pack.mjs",import.meta.url)).then(b=>b.toString("base64"));

/** 하네스는 아직 띄우지 않고 뜰 자리의 컨테이너만 연다. 같은 시도의 기동(createSession)은 이 컨테이너를 그대로 쓴다. 그때 댈 예약 번호를 돌려준다. */
async function openSeat(a:Args,osUser:string,cwd:string,limits?:SeatLimits):Promise<string> {
  const session=String(a.session), attempt=String(a.attempt), slug=tenantSlug();
  const r=await reserveSeat({attempt,session,need:a.need??{},ttlMs:OPEN_MS,limits});
  if (!r.ok) throw Object.assign(Error("자리가 없습니다"),{code:"no-room"});
  // 세션을 만들 때(createSession)와 같은 크기다.
  const p=await effectiveSessionMemoryPolicy(()=>getRuntimeConfig().then(c=>c.session_memory_policy)), memMb=p.per_session_max_mb>0 ? p.per_session_max_mb : p.per_session_high_mb;
  const apps=await gatewayCapability("sessionAppFolders")?.listFor(session).catch(()=>undefined);
  const made=await ensureSessionContainerViaRelay(sessionEnsureArgv(slug),{sessionId:session,osUser,cwd,memMb,memRequestMb:p.per_session_request_mb,tmux:"inside",
    attempt,seat:{reservation:r.reservation.id},...(apps?.length?{apps}:{})})
    // 띄우기 전에 오래 비어 있으면 브로커가 거둔다. 끝난 시도의 번호로는 다시 열지 못한다(lvly-cloud sessiontenure).
    .catch((e:Error)=>{ throw /LVLY_SEAT_GONE/.test(e.message) ? Object.assign(Error("자리가 거둬졌습니다"),{code:"seat-gone"}) : e; });
  if (made.attempt!==attempt) throw Object.assign(Error("이 노드의 브로커가 자리 예약을 모르는 옛 판입니다"),{code:"old-broker"});
  // 앞서 연 컨테이너를 그대로 쓰면 이번 예약은 남는다. 남아 있는 동안 브로커는 아직 띄우지 않은 시도로 보고 임대를 받지 않는다.
  if (!made.created) await releaseSeat({attempt,reservation:r.reservation.id});
  return r.reservation.id;
}

// 쉬는 세션에는 담을 자리가 없다. 담는 동안만 열었다가 거둔다. 끝난 시도로는 다시 열 수 없어 번호는 매번 새로 받는다.
const REST="rest-";
async function openRest(a:Args,osUser:string,cwd:string,limits?:SeatLimits):Promise<()=>Promise<void>> {
  const session=String(a.session), close=async(attempt:string)=>{ await endSeat({session,attempt}).catch(()=>undefined); };
  // 앞서 담다가 서버가 다시 떴으면 그때 연 것이 남아 있다.
  for (const s of (await seatCapabilities()).seats) if (s.session===session && s.attempt.startsWith(REST)) await close(s.attempt);
  const attempt=REST+randomUUID();
  try { await openSeat({...a,attempt},osUser,cwd,limits); } catch (e) { await close(attempt); throw e; }
  return ()=>close(attempt);
}

/** 접은 이동이 작업 폴더를 풀려고 열어 둔 컨테이너까지 거둔다. 시도를 폐기하므로 늦게 온 기동도 뜨지 못한다. */
export async function dropSeat(a:Args):Promise<void> {
  if (contained() && a.session) await endSeat({session:String(a.session),attempt:String(a.attempt)});
}

export async function memberFiles(a:Args,osUser:string,limits?:SeatLimits):Promise<Record<string,unknown>> {
  const user=(a.user ?? {userId:String(a.owner)}) as LivelyUser, session=String(a.session), inside=contained(), pull=a.action==="pull";
  const root=(await resolveRootPath(user,String(a.rootKey),String(a.subpath),osUser)).abs;
  const top=String(a.subpath).replace(/^\/+|\/+$/g,""), at=String(a.cwd??"").replace(/^\/+|\/+$/g,""), cwd=at.startsWith(top+"/") ? at.slice(top.length+1) : "";
  let seat:string|undefined;
  const place=cwd ? root+"/"+cwd : root, close=!pull && inside && a.rest===true ? await openRest(a,osUser,place,limits) : null;
  if (pull) {
    await memberMkdir(osUser,place);
    if (inside) seat=await openSeat(a,osUser,place,limits);
    // 등록된 저장소는 그 사람의 git 자격으로 받는다. 세션을 만들 때와 같은 준비다.
    await prepareMemberHome(user,{osUser,sessionId:session});
  }
  const input={op:pull?"pull":"push",root,url:a.url,headers:a.headers,session,cwd,...(pull?{clones:a.repos,aside:a.aside}:{origins:a.origins,owners:ownersOf(a)})};
  const run=async():Promise<Record<string,unknown>>=>nodeJsonAt({osUser,sessionId:inside?session:null},PACK_LOADER,{code:await packCode(),input},{timeoutMs:JOB_MS});
  try { return {...await oneAtATime((tenantSlug()??"")+"|"+root,run),...(seat ? {seat} : {})}; }
  finally { await close?.(); }
}
