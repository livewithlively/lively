// #6704. 사람 세션 이동을 실제 게이트웨이에 잇는다: 세션 행, 노드 연결, 접근 권한, 토큰, 입력함.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { itemsPool, one, q, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { listNodes, getNode, type OrgNode } from "../node/store.js";
import { guestOf, guestWakeable, wakeGuest } from "../node/guest.js";
import { nodeHostProfile, nodeOpenTo } from "../node/node-access.js";
import { nodeHarnesses, type NodeOp } from "../node/protocol.js";
import { rpcMaybeSent } from "../node/rpc-error.js";
import { arriveNodeSession, departNodeSession, isSelfNode, liveNodes, memberNode, nodeHarnessList, nodeLoginOf, nodeOnline, nodeReady, nodeRpc, nodeSessionGone, nodeSessionRow, nodeSupports } from "../node/registry.js";
import { projectFolderOfCoord, projectIdForSessionCoord } from "../project/folder-bind.js";
import { resolveRepoInject } from "../project/project-provision.js";
import { getSessionState, nodeSessionMapFor, setNodeSessionMap } from "../sessions/session-state.js";
import { trashMarkedIds, untrashSessions } from "../sessions/session-trash.js";
import { normalizeSessionKind } from "../sessions/session-kind.js";
import { mayKeepLog } from "../sessions/session-log-gate.js";
import { carriedSourceOf } from "../sessions/session-label-source.js";
import { restoreProjectRef } from "../terminal/restore-project.js";
import { CHAT_MODE_GONE } from "../terminal/legacy-chat-session.js";
import { preissuedFor } from "../terminal/node-session-preissue.js";
import { aiAccountStatus } from "../terminal/profiles.js";
import { inspectSeat } from "../capabilities/session-resources.js";
import type { ResourceReport } from "../terminal/local-resources.js";
import { assertCloudCompute } from "../capabilities/delivery/plan-gate.js";
import { forgetMintedTokens } from "../terminal/node-session-token-backfill.js";
import { getProjectRow } from "../v6/project-store.js";
import { gatewayUrl } from "../gateway-url.js";
import { tenantSlug, type CreateInput } from "../terminal/catalog.js";
import { boxDriver, type BoxDeps, type BoxRow } from "./box-driver.js";
import { CONTAINER_GATEWAY, contained } from "../node/member-files.js";
import { centralSeat } from "./central-seat.js";
import { seatCall, type ExecCapabilities, type SeatCall } from "./execution-target.js";
import { filesByDigest, localFiles, placeKey, TICKET_HEADER } from "./transfer-files.js";
import { TRANSFER_FILES_PATH } from "./transfer-files-routes.js";
import { plainOrigin } from "../node/workspace-pack.js";
import { currentWorkspaceId } from "./ports.js";
import { getStored } from "./session-asset-access.js";
import { reopenForAgent } from "./session-agent-handoff.js";
import { inputClosed } from "./turn-transfer-store.js";
import type { Candidate, Location } from "./turn-transfer.js";

export const MOVABLE_HARNESSES=["claude","codex"];
const ROOMY={cpus:1024,memMb:1048576};
const central=centralSeat();
// 고객 컴퓨터의 게스트는 쓰지 않으면 꺼 둔다. 그 안의 것을 재거나 그 안에 놓을 때만 켠다. 끝났는지 묻거나 반납하는 일로는 켜지 않는다.
const WAKES:ReadonlySet<string>=new Set(["reserve","files","put","commit","start","prepareTransfer","read"]);
/** 쓰지 않아 꺼 둔 게스트인가. 연결이 끊긴 것이 아니라서 중앙이 이어받지 않는다. 할 일이 생기면 켠다. */
export async function resting(place:Location):Promise<boolean> {
  if (place.kind==="central" || nodeOnline(place.id)) return false;
  const g=guestOf((await getNode(place.id))?.guest);
  return g?.state==="idle" && guestWakeable(g);
}
/** 사람이 휴지통에 버린 세션인가. 버릴 때 그 컴퓨터를 멈추지 못했거나 버린 뒤 다시 연 것이면 아직 돈다. 표시는 세션의 번호나 대화의 번호에 붙는다. */
export async function discarded(run:string):Promise<boolean> {
  const r=run.startsWith("box-") ? await boxRow(run) : null;
  return !!r && (await trashMarkedIds(r.owner,names(r))).length>0;
}
/** 사람이 이 세션의 컴퓨터를 골랐다. 버린 것이면 다시 쓰려는 것이니 휴지통에서 꺼낸다. 표시가 남으면 도는데도 목록에 보이지 않는다. */
export async function picked(run:string):Promise<void> {
  const r=run.startsWith("box-") ? await boxRow(run) : null;
  if (r) await untrashSessions(r.owner,names(r));
}
const names=(r:Pick<BoxRow,"id"|"conversation">)=>[r.id,r.conversation ?? ""];
/** 켜고, 무엇을 할 수 있는지 알려 올 때까지 기다린다. 막 붙은 노드는 아직 아무 연산도 받지 못한다. */
export async function wake(place:Location):Promise<boolean> {
  if (place.kind==="central" || nodeReady(place.id)) return true;
  const n=await getNode(place.id);
  return !!n && !!guestOf(n.guest) && await wakeGuest(n);
}
const seatAt=(place:Location):SeatCall=>place.kind==="central" ? central : seatCall(async (op,args,timeout)=>{
  if (WAKES.has(op) && args.peek!==true) await wake(place);
  return nodeRpc(place.id,"exec",{op,...args},timeout);
});

// 그 자리가 지금 받을 수 있는 양. 고르는 창을 여닫을 때마다 모든 컴퓨터에 묻지 않게 잠깐 기억한다. 답이 없으면 모르는 것으로 두고 예약이 정하게 한다.
const CAPS_MS=10_000, caps=new Map<string,{at:number;said:Promise<ExecCapabilities|null>}>();
export function capsOf(place:Location):Promise<ExecCapabilities|null> {
  const key=currentWorkspaceId()+"|"+placeKey(place), known=caps.get(key);
  if (known && Date.now()-known.at<CAPS_MS) return known.said;
  const said=seatAt(place)("capabilities",{},4_000).catch(()=>null);
  caps.set(key,{at:Date.now(),said});
  return said;
}
/** 하네스 하나가 뜨는 데 필요한 메모리(MiB). 기본 사양을 말하지 않는 자리에서 쓴다(local-seats PLAIN_SEAT_MB와 같다). */
const PLAIN_MB=1024;
export const room=(c:ExecCapabilities|null)=>c ? {availableCpus:c.available.cpus,availableMb:c.available.memMb,maxMb:c.memMb.maxPerSeat} : {availableCpus:ROOMY.cpus,availableMb:ROOMY.memMb};
// 상한을 거는 자리만 막는다. 하네스가 바로 뜨는 컴퓨터의 여유는 보여 주기만 한다. 새 세션을 띄울 때도 막지 않는다.
const full=(c:ExecCapabilities|null)=>!!c?.isolated && c.available.memMb<(c.defaults?.memMb ?? PLAIN_MB);

// 셀프호스팅에서 서버의 환경 변수로 준 키. 세션이 그대로 물려받으므로 로그인 파일이 없어도 된다. 세션 컨테이너에는 전해지지 않는다.
const ENV_KEYS:Record<string,readonly string[]>={claude:["ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX"],codex:["OPENAI_API_KEY","CODEX_API_KEY"]};
const LOGIN_MS=15_000, logins=new Map<string,{at:number;said:ReturnType<typeof aiAccountStatus>}>();
/** 중앙에 이 사람의 AI 로그인이 있나. 없으면 이어도 답하지 못하고 «로그인하세요»에서 멈춘다. 잴 수 없으면 null이고 막지 않는다. */
export async function centralLogin(owner:string,harness:string):Promise<boolean|null> {
  if (!contained() && ENV_KEYS[harness]?.some(k=>process.env[k])) return true;
  const key=currentWorkspaceId()+"|"+owner;
  let known=logins.get(key);
  if (!known || Date.now()-known.at>LOGIN_MS) {
    if (logins.size>1_000) logins.clear();
    logins.set(key,known={at:Date.now(),said:aiAccountStatus({userId:owner} as LivelyUser)});
  }
  return known.said.then(l=>l.find(x=>x.key===harness)?.loggedIn ?? null,()=>null);
}
/** 매니지드에서 이번 주 컴퓨팅 크레딧을 다 썼나. 다 썼으면 새 컨테이너가 거절된다. 도는 세션을 끈 다음에 알면 다시 열 수 없다. */
export const computeSpent=()=>contained() ? assertCloudCompute().then(()=>false,e=>(e as {status?:number}).status===402) : Promise.resolve(false);
/** 기본보다 늘려 쓰는 사양. 줄이기로 했지만 아직 쓰는 중이라 미뤄 둔 메모리는 줄일 크기로 본다. 옮기면 그 메모리를 쓰던 것도 끝난다(#6705). */
export function grownOf(r:ResourceReport):{cpus?:number;memMb?:number}|null {
  const base=r.base as {cpus?:number;memMb?:number}|undefined, more=(now:unknown,was:number|undefined)=>typeof now==="number" && was!==undefined && now>was ? now : undefined;
  const cpus=more(r.cpus,base?.cpus), memMb=more(r.status==="releasing" && typeof r.targetMemMb==="number" ? r.targetMemMb : r.memMb,base?.memMb);
  return cpus || memMb ? {...(cpus?{cpus}:{}),...(memMb?{memMb}:{})} : null;
}
/** 지금 늘려 쓰는 사양. 상한이 없는 자리와 답하지 못한 자리는 null이다. */
export const grownSpec=async(a:{run:string;place:Location;identity:string})=>
  grownOf(await inspectSeat({session:a.run,node:a.place.kind==="node" ? a.place.id : null,run:null},{userId:a.identity} as LivelyUser));

/** 사람이 끝낸 행이다. 하네스 안에서 끝냈거나 화면에서 끝냈다. 혼자 꺼진 것은 아니다. */
const ENDED="exited_at IS NOT NULL OR COALESCE(end_note->>'why','')='stop'";
export async function boxRow(id:string):Promise<BoxRow|null> {
  const s=await getSessionState(id);
  if (!s) return null;
  // 파일과 대화 번호를 묶어 확인하는 이동에서는 원본을 보내기 전에 멈춘다.
  // 보관 후 다시 열어 새 번호를 확정하면 그 번호로 이동할 수 있다.
  if ((await getStored(id))?.applied.agentHandoff) return null;
  // 노드 세션의 대화 번호는 행이 비어도 노드 표에 남는다.
  const map=s.claude_session_id ? null : (await nodeSessionMapFor([id])).get(id);
  const more=await one(itemsPool,`WITH RECURSIVE w AS (SELECT $1::text AS id UNION SELECT s.id FROM org_session_state s JOIN w ON s.superseded_by=w.id WHERE s.owner=$2)
    SELECT ${ENDED} AS exited, superseded_by IS NOT NULL AS superseded, ARRAY(SELECT id FROM w WHERE id<>$1) AS was FROM org_session_state WHERE id=$1`,[id,s.owner]);
  return {id,owner:s.owner,harness:s.harness,node_id:memberNode(s.node_id) || null,
    conversation:s.claude_session_id ?? map?.conv_uuid ?? null,transcript_path:s.transcript_path ?? null,
    project_id:s.project_id==null?null:Number(s.project_id),root_key:s.root_key,subpath:s.subpath,dir:s.dir,kind:s.kind ?? null,
    folder:await projectIdForSessionCoord(s.root_key,s.subpath,s.owner) ? projectFolderOfCoord(s.root_key,s.subpath) : null,
    incognito:s.incognito,read_only:s.read_only,exited:!!more?.exited,superseded:!!more?.superseded,was:(more?.was ?? []) as string[]};
}

// 새 자리에서 열 때 복원(restore)과 같은 값을 쓴다. 모델·이름·권한은 지금 행의 값이다.
export async function launch(r:BoxRow,to:{place:Location},conversation:string) {
  const s=(await getSessionState(r.id))!;
  const applied=(await getStored(r.id))?.applied;
  if (applied?.agentHandoff || applied?.agentBoundary && (s.claude_session_id ?? r.conversation)!==conversation)
    throw reopenForAgent();
  const project=await restoreProjectRef(s,async pid=>!!await getProjectRow(pid));
  const user={userId:r.owner} as LivelyUser;
  const input:CreateInput={
    kind:normalizeSessionKind(s.kind),creationOrigin:s.creation_origin,label:s.label||r.id,labelSource:carriedSourceOf(s.label_source),
    rootKey:s.root_key||"shared",subpath:s.subpath||"",harness:s.harness,flags:s.flags,savedFlags:true,autoApprove:s.auto_approve,
    projectId:project.projectId,projectSrc:project.projectSrc,readOnly:s.read_only,incognito:s.incognito,
    writeVis:s.write_vis??undefined,restrictRead:!!s.restrict_read,appId:s.app_id||undefined,resume:conversation,trackEffects:true,
  } as CreateInput;
  if (to.place.kind==="central") return {user,input:{...input,invites:s.invites,carryConv:{convId:conversation,transcriptPath:null}} as CreateInput,invites:[]};
  const hostProfile=await isHostProfile(to.place.id,r.owner);
  const { resumeSessionAssets } = await import("./session-assets.js");
  input.assetScope = await resumeSessionAssets(r.id, r.owner, input.harness, r.id, nodeSupports(to.place.id, "sessionAssetsV2"), undefined,
    nodeSupports(to.place.id, "sessionAssetsV3"));
  // 같은 번호로 구우면 앞서 구운 토큰이 먼저 죽는다. 옛 자리의 훅과 도구는 이 순간부터 거절된다.
  return {user,invites:Array.isArray(s.invites)?s.invites:[],hostProfile,input:{...input,invites:[],hostProfile,preissued:await preissuedFor(r.owner,r.id)} as CreateInput};
}
const isHostProfile=(node:string,owner:string)=>getNode(node).then(n=>!!n && nodeHostProfile(n,owner),()=>false);

/** 게스트를 지금 켤 수 없는 까닭 가운데 화면이 따로 말하는 것. 나머지(끔, 앱이 꺼짐)는 꺼진 컴퓨터와 같다. */
const GUEST_SHUT:ReadonlySet<string>=new Set(["preparing","needs-consent","needs-reboot"]);
/** 그 컴퓨터가 지금 이 AI의 일을 받을 수 있나. needs는 그 컴퓨터가 알아야 하는 연산이다. 꺼 둔 게스트는 마지막으로 알린 것으로 본다. */
export function nodeFit(n:OrgNode,online:boolean,harness:string,needs:readonly NodeOp[]) {
  const guest=guestOf(n.guest), asleep=!online && guestWakeable(guest), list=(asleep ? nodeHarnesses(n.agent_harnesses) : nodeHarnessList(n.id))??[];
  const why=!online && !asleep ? guest && GUEST_SHUT.has(guest.state) ? guest.state : "offline" : online && !nodeReady(n.id) ? "connecting" :
    !needs.every(op=>asleep ? n.agent_caps?.includes(op) : nodeSupports(n.id,op)) ? "update" : !list.includes(harness) ? "harness" : undefined;
  return {guest,asleep,list,why};
}
async function candidates(a:{identity:string;harness:string;workspace:string}):Promise<Candidate[]> {
  const movable=MOVABLE_HARNESSES.includes(a.harness);
  const base={workspace:a.workspace,tools:[] as string[]}, live=new Map(liveNodes().map(n=>[n.id,n]));
  const nodes=(await listNodes()).filter(n=>n.enabled && nodeOpenTo(n,a.identity) && !isSelfNode(n.id) && !n.session_host && guestOf(n.guest)?.state!=="unsupported");
  const [login,broke,here,...there]=await Promise.all([movable ? centralLogin(a.identity,a.harness) : null,computeSpent(),capsOf({kind:"central"}),...nodes.map(async (n):Promise<Candidate>=>{
    const place={kind:"node" as const,id:n.id}, online=live.get(n.id)?.online ?? false, {guest,asleep,list,why}=nodeFit(n,online,a.harness,["exec"]);
    const login=asleep ? guest!.logins?.[a.harness] : nodeLoginOf(n.id,a.harness), shut=!movable ? "harness-unsupported" : why ?? (login===false ? "login" : undefined);
    const c=shut || asleep ? null : await capsOf(place), blocked=shut ?? (full(c) ? "memory" : undefined);
    return {...base,...room(c),place,os:n.platform??"linux",harnesses:list,online:online || asleep,isolated:!!guest || (c?.isolated ?? false),...(asleep?{asleep:true as const}:{}),...(blocked?{blocked}:{})};
  })]);
  const blocked=!movable ? "harness-unsupported" : login===false ? "login" : broke ? "compute" : full(here) ? "memory" : undefined;
  return [{...base,...room(here),place:{kind:"central"},os:process.platform==="darwin"?"darwin":"linux",harnesses:MOVABLE_HARNESSES,online:true,isolated:true,
    ...(blocked?{blocked}:{})},...there];
}

/** 이 세션이 지금 이 자리에서 돈다고 적는다. node가 null이면 중앙이다. unended면 그사이 끝났거나 다른 세션으로 이어진 행은 고치지 않는다. 적었으면 참이다. */
export async function noteSeat(db:Db,r:BoxRow,node:string|null,dir:string|null|undefined,unended=false):Promise<boolean> {
  // 중앙은 createSession이 방금 새 판의 종료 보고 번호까지 썼다. 노드로 가면 옛 중앙의 번호를 걷는다.
  return !!await one(dataStores.agents(db),`UPDATE org_session_state SET node_id=$2,dir=COALESCE($3,dir),transcript_path=CASE WHEN $2::text IS NULL THEN transcript_path ELSE NULL END,
    claude_session_id=COALESCE(claude_session_id,$4),end_note=CASE WHEN $2::text IS NULL AND end_note ? 'reportId' THEN end_note ELSE NULL END,
    stop_note=NULL,updated_at=now() WHERE id=$1 AND owner=$5
    AND ($6::boolean=false OR superseded_by IS NULL AND NOT (${ENDED})) RETURNING id`,[r.id,node,dir,r.conversation,r.owner,unended]);
}
/** 그 컴퓨터의 목록에 오르기를 기다린다. 제때 오르지 않으면 false다. */
export async function listedAt(node:string,id:string,ms:number):Promise<boolean> {
  for (const until=Date.now()+ms;!nodeSessionRow(node,id) && Date.now()<until;) await new Promise(f=>setTimeout(f,150));
  return !!nodeSessionRow(node,id);
}
/** 그 컴퓨터에 자리를 잡았다. 화면과 말 배달은 노드가 올린 목록에서 자리를 찾는다. 목록에 오른 다음에 도착으로 친다. 오래 걸리면 기다리지 않는다. */
export async function settledAt(r:BoxRow,node:string):Promise<void> {
  if (r.conversation) await setNodeSessionMap(r.id,node,r.conversation,r.owner).catch(()=>false);
  await listedAt(node,r.id,15_000);
}

/**
 * 훅이 읽기전용이라고 알린 세션. 그 컴퓨터에서 하네스를 읽기전용으로 다시 연 것이면 표식도 없어 이 말뿐이다. 단계를 알릴 때마다 다시 듣는다.
 */
export const quieted=new Set<string>();
const deps:BoxDeps={
  now:Date.now,row:boxRow,candidates,launch,wake,
  keeps:async r=>!quieted.has(r.id) && await mayKeepLog({nodeId:r.node_id??"",conversation:r.conversation??"",harness:r.harness,owner:r.owner,read_only:r.read_only,incognito:r.incognito}),
  seat:seatAt,
  online:place=>place.kind==="central" || nodeOnline(place.id),
  hostProfile:async (r,place)=>place.kind==="node" ? isHostProfile(place.id,r.owner) : undefined,
  async allowed(from,to,need) {
    if (from.identity!==to.identity || from.workspace!==currentWorkspaceId()) return false;
    // 노드의 폴더 좌표는 그 사람이 정한다. 볼 수 없는 프로젝트의 폴더를 중앙에서 열거나, 그 파일을 가져가는 길이 되면 안 된다.
    const r=await boxRow(from.run);
    if (!r || (projectFolderOfCoord(r.root_key,r.subpath) && !r.folder)) return false;
    if (to.place.kind==="central") return true;
    const n=await getNode(to.place.id);
    // 격리하지 않은 컴퓨터는 그 사람이 직접 고른 이동과 되돌아가는 것만 받는다. 그 뒤에 공유가 풀렸으면 여기서 멈춘다.
    return !!n && n.enabled!==false && !isSelfNode(n.id) && nodeOpenTo(n,from.identity) && (need.chosen===true || need.back===true || need.respec===true || !!guestOf(n.guest));
  },
  async arrived(m,r,dir) {
    const node=m.to.place.kind==="node" ? m.to.place.id : null;
    await noteSeat(itemsPool,r,node,dir);
    if (node) await settledAt(r,node);
  },
  arriving(place,session) { if (place.kind==="node") arriveNodeSession(place.id,session); },
  departed(place,session) {
    if (place.kind!=="node") return;
    forgetMintedTokens(place.id,session);
    departNodeSession(place.id,session);
  },
  repos:repoSpecs, origins:async()=>(await registered()).map(r=>r.url),
  async filesWay(place,ticket) {
    const slug=tenantSlug(), headers={[TICKET_HEADER]:ticket,...(slug?{"x-lively-workspace":slug}:{})};
    const way=(base:string)=>({url:base.replace(/\/+$/,"")+TRANSFER_FILES_PATH,headers});
    // 중앙은 제 저장소를 바로 쓴다. 그 사람의 계정으로 따로 돌면(node/member-files) 이 서버의 주소로 온다. 세션 컨테이너 안에서는 브로커가 이어 주는 주소다.
    if (place.kind==="central") return {api:localFiles(ticket),...way(contained() ? CONTAINER_GATEWAY : `http://127.0.0.1:${process.env.PORT||8080}`)};
    const url=await gatewayUrl();
    if (!url) throw Error("워크스페이스의 바깥 주소를 몰라 그 컴퓨터와 파일을 주고받을 수 없습니다");
    return way(url);
  },
  hold:async a=>(await import("./execution-watch.js")).holdForMove(a),
  letGo:async a=>(await import("./execution-watch.js")).letGo(a),
  deliver(session,place) { void deliverQueued(session,place).catch(e=>logger.warn({session,err:(e as Error).message},"옮긴 세션에 밀린 말을 전하지 못했다. 정비가 다시 한다")); },
};
/** 옮긴 세션의 입력함을 차례로 비운다. 노드로 간 말은 입력함 배달자가 전하지 않으므로 여기서 전한다. */
const delivering=new Map<string,Promise<void>>();
export async function deliverQueued(session:string,place:Location):Promise<void> {
  if (place.kind==="central") {
    const {recoverStaleSending,kickOutbox}=await import("../sessions/session-outbox.js");
    await recoverStaleSending(session);
    return kickOutbox(session);
  }
  const running=delivering.get(session);
  if (running) return running;
  const back=(id:unknown,why:string|null=null)=>dataStores.agents(itemsPool).query("UPDATE org_session_outbox SET status='queued',last_error=COALESCE($2,last_error),updated_at=now() WHERE id=$1 AND status='sending'",[id,why]);
  const job=(async()=>{
    const {sendToNode}=await import("../terminal/deliver-prompt.js");
    // 모델·생각 깊이 바꾸기는 중앙 화면에 치는 명령이다. 다른 컴퓨터에서는 말로 전해진다.
    await dataStores.agents(itemsPool).query("UPDATE org_session_outbox SET status='failed',last_error='세션을 옮기거나 다시 여는 동안 온 설정 변경은 적용하지 못했어요. 다시 골라 주세요',updated_at=now() WHERE session_id=$1 AND status='queued' AND kind<>'prompt'",[session]);
    const {settling}=await import("./execution-watch.js");
    for (;;) {
      await settling(session).catch(()=>undefined);
      // 끊긴 자리로 보낼 수 없는 말을 잠깐이라도 sending으로 바꾸면 대화 복구가 전송 중으로 오인한다.
      if (!nodeOnline(place.id)) return;
      const next=await one(dataStores.agents(itemsPool),`UPDATE org_session_outbox SET status='sending',attempts=attempts+1,updated_at=now() WHERE id=(
        SELECT id FROM org_session_outbox WHERE session_id=$1 AND status='queued' ORDER BY seq,id LIMIT 1)
        AND NOT EXISTS(SELECT 1 FROM org_session_outbox WHERE session_id=$1 AND status='sending') RETURNING id,text`,[session]);
      if (!next) return;
      if (await inputClosed(session)) { await back(next.id); return; } // 옮기려고 멈춘 판이다. 도착하거나 그만두면 다시 깨운다.
      // 거기서 꺼진 세션이다. 보내면 갔는지 모르는 말로 남아 다시 전하지 않는다. 줄에 두었다가 다시 열 때 전한다(routes.ts 되살리기).
      if (await nodeSessionGone(place.id,session)) { await back(next.id,"session-gone-restorable"); return; }
      // 보냈는지 모르면 다시 보내지 않는다. 보내기 전에 막힌 것만 줄에 되돌린다.
      const failed=await sendToNode(place.id,session,String(next.text)).then(()=>null,(e:Error)=>e);
      // 없앤 대화 모드로 열린 대화는 다시 해도 받지 못한다. 중앙의 배달자처럼 실패로 알리고 다음 말로 넘어간다.
      const status=!failed ? "delivered" : failed.message===CHAT_MODE_GONE ? "failed" : rpcMaybeSent(failed) ? "sent" : "queued";
      await dataStores.agents(itemsPool).query(`UPDATE org_session_outbox SET status=$2,last_error=$3,delivered_at=CASE WHEN $2='delivered' THEN now() END,updated_at=now() WHERE id=$1`,
        [next.id,status,failed?.message.slice(0,200) ?? null]);
      if (failed && status!=="failed") return;
    }
  })().finally(()=>delivering.delete(session));
  delivering.set(session,job);
  return job;
}

/** 새 자리에서 받을 저장소마다, 등록된 이름과 그 사람의 자격을 붙인다. 등록되지 않은 저장소는 비워 둔다. */
export async function repoSpecs(run:string,digest:string,owner:string,place:Location) {
  const v=await filesByDigest(run,digest), out:Record<string,unknown>={};
  if (!v?.manifest.repos.length) return out;
  const known=await registered();
  const kind=place.kind==="node" ? ((await getNode(place.id))?.kind==="worker" ? "worker" as const : "member" as const) : "member" as const;
  for (const r of v.manifest.repos) {
    const hit=r.origin && known.find(k=>k.url===plainOrigin(r.origin!));
    if (hit) out[r.path]={name:hit.name,url:hit.url,...(place.kind==="node"?{inject:await resolveRepoInject(hit.name,owner,kind)}:{})};
  }
  return out;
}
const registered=async()=>(await q(itemsPool,"SELECT name,git_url FROM repo WHERE git_url IS NOT NULL")).map(r=>({name:String(r.name),url:plainOrigin(String(r.git_url))}));

export const boxes=boxDriver(deps);
