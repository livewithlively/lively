// #6704. 자리를 옮긴 세션에 넣는 안내. 하네스가 읽는 글이라 사실과 할 일만 적는다.
import { asPicked, samePlace, type Location, type MoveRequest, type Transfer } from "./turn-transfer.js";

const at=(ms:number)=>new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"long",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(ms));

/** 겹친 파일을 따로 두는 폴더. 윈도우에서도 쓸 수 있는 이름이다. 같은 이동을 다시 해도 같고, 한꺼번에 이어받는 다른 세션과는 다르다. */
export const asideFolder=(m:Pick<Transfer,"id"|"created">)=>"이어받은 파일 "+new Date(m.created+9*3600_000).toISOString().slice(0,16).replace("T"," ").replace(":",".")+" "+m.id.slice(0,4);
// 하네스를 새로 띄우므로 셸도 새로 뜬다. 앞에서 cd 한 폴더를 그대로 믿으면 엉뚱한 자리에 쓴다.
const SHELL="셸은 작업 폴더의 맨 위에서 새로 시작합니다.";
export const talkOnlyText=(from:string,to:string)=>
  `[라이블리] ${from} 연결이 끊겨 ${to}에서 대화를 이어갑니다. 작업 폴더의 파일은 옮기지 못했습니다. `+
  "사용자가 보낸 요청이 곧이어 전달됩니다. 이전 작업은 반복하지 마세요. 다음 답변에서 파일을 옮기지 못했다고 알리고, 작업에 필요한 파일과 변경 사항을 먼저 확인하세요.";
export interface Aside { folder:string; count:number; files:string[]; /** 저장소마다 새로 만든 가지. 원래 저장소에서 바로 보이는 것만 있다. */ branches?:Record<string,string|null>; /** 앞서 따로 둔 자리에 이어서 놓은 것 */ at?:Record<string,string> }

// 합쳤는지는 따로 둔 것이 없어졌는지로 안다(folder-versions.ts). 남아 있으면 다음에 옮길 때 다시 겹친 것으로 본다. 저장소는 가지를 병합해도
// 커밋하지 않은 수정이 오지 않는다. 그대로 지우면 아무 데도 남지 않으므로, 남은 수정이 있으면 지우지 않는 명령을 알려 준다.
function asideText(a:Aside,to:string):string {
  const repo=(f:string)=>f.endsWith("/"), branch=(f:string)=>a.branches?.[f.slice(0,-1)], repos=a.files.filter(repo);
  const item=(f:string)=>`- ${f} → \`${a.at?.[f] ?? a.folder+"/"+f.replace(/\/$/,"")}\``+(!repo(f) ? "" : branch(f) ? ` (저장소. 커밋은 \`${branch(f)}\` 가지에 있습니다)` : " (저장소. 커밋은 `git fetch <그 폴더>`로 가져옵니다)");
  return `\n\n${to}에서도 고친 ${a.count}개는 그곳의 것을 그대로 두고, 이 대화에서 고친 것을 따로 두었습니다. 견주어 합친 다음 따로 둔 것을 지우고 사용자에게 알려 주세요. `+
    `남아 있으면 아직 합치지 않은 것으로 봅니다.\n`+a.files.map(item).join("\n")+(a.count>a.files.length ? "\n- …" : "")+
    (!repos.length ? "" : `\n저장소의 커밋하지 않은 수정과 새 파일은 따로 둔 폴더에만 있습니다. 가지를 병합해도 오지 않으니 \`git status\`로 확인해 함께 옮기세요. `+
      `지울 때는 \`git worktree remove <폴더>\`를 쓰세요. 잠겨 있다고 나오면 \`git worktree unlock <폴더>\`를 먼저 하세요. 남은 수정이 있으면 지워지지 않습니다.${repos.every(branch) ? "" : " 가지가 적혀 있지 않은 저장소는 이 명령으로 지울 수 없으니, 남은 것이 없는지 확인하고 폴더를 지우세요."}`);
}

interface Some { count:number; paths:string[] }
/** 앞 컴퓨터에 두고 온 저장소. 한 프로젝트 폴더를 나눠 쓰는 다른 세션의 것은 담지 않는다(node/workspace-pack-job.ts의 sessionRepos). broken은 git 정보가 망가져 담지 못한 것이다(node/workspace-pack.ts의 sound). */
export interface Left extends Some { broken?:Some }
export const leftOf=(skipped:readonly {path:string;reason:string;unreadable?:boolean}[]):Left|null=>{
  const some=(unreadable:boolean):Some=>{ const all=skipped.filter(s=>s.reason==="other-session" && !!s.unreadable===unreadable).map(s=>s.path); return {count:all.length,paths:all.slice(0,5)}; }, others=some(false), broken=some(true);
  return others.count || broken.count ? {...others,...(broken.count ? {broken} : {})} : null;
};
const few=(l:Some)=>`(${l.paths.join(", ")}${l.count>l.paths.length ? ` 외 ${l.count-l.paths.length}개` : ""})`;
const leftText=(l:Left|null|undefined)=>l?.count ? ` 이 폴더를 함께 쓰는 다른 세션의 저장소는 가져오지 않았습니다${few(l)}.` : "";
/** 담지 못했으니 커밋하지 않은 수정이 앞 컴퓨터에만 있을 수 있다. */
const brokenText=(l:Left|null|undefined,from:string)=>l?.broken ? `\n\ngit 정보가 망가져 옮기지 못한 저장소가 있습니다${few(l.broken)}. ${from}에 그대로 있고, 커밋하지 않은 수정이 거기에만 있을 수 있습니다. 이 대화에 필요한 폴더면 사용자에게 알려 주세요.` : "";

/** 등록 실행이 새 자리에서 파일을 받은 뒤 첫 말에 붙인다. 겹친 것은 받은 다음에야 안다. */
export const asideSay=(a:Aside)=>"[라이블리] "+asideText(a,"이 컴퓨터").trim();
const CANNOT_SAVE:Readonly<Record<string,string>>={"root-repo":"작업 폴더 자체가 git 저장소입니다. 저장소를 하위 폴더로 옮기면 됩니다","git-operation":"병합이나 리베이스를 하던 저장소가 있습니다",
  "too-large":"폴더가 너무 큽니다","too-many-files":"파일이 너무 많습니다","no-git":"이 컴퓨터에 git이 없습니다","broken-repo":"지금 일하는 저장소의 git 정보가 망가져 있습니다","git-failed":"git으로 읽지 못하는 저장소가 있습니다",
  "unsafe-path":"다른 컴퓨터에서 만들 수 없는 이름의 파일이 있습니다"};
/** 떠나려고 멈췄지만 옮기지 못한 실행. why는 작업 폴더를 저장하지 못한 까닭이다. */
export const stayedText=(why?:{code:string;path?:string})=>"[라이블리] 다른 컴퓨터로 옮기지 못해 지금 자리에서 이어 갑니다"+
  (why ? `(작업 폴더를 저장하지 못했습니다: ${CANNOT_SAVE[why.code] ?? why.code}${why.path ? ", "+why.path : ""})` : "")+`. ${SHELL} 하던 일을 이어서 진행하세요. 여기서 할 수 없는 일이면 무엇이 필요한지 알려 주세요.`;
const HELD:Readonly<Record<string,string>>={jobs:"백그라운드 작업이 끝나지 않았습니다","too-long":"대화가 너무 깁니다","not-kept":"기록을 남기지 않는 세션입니다",unrecorded:"아직 저장되지 않은 대화가 있습니다","old-node":"그 컴퓨터의 라이블리가 옛 버전입니다",marks:"기록을 끈 세션인지 확인하지 못했습니다",unreachable:"그 컴퓨터가 응답하지 않습니다","no-room":"그 컴퓨터의 메모리가 부족합니다",
  "file-conflict":"두 컴퓨터에서 다르게 고친 파일이 있습니다"};
/** 떠나지 못하고 접힌 이동이나 사양 바꾸기. AI는 남은 일을 두고 턴을 마쳤으므로 이 자리에서 이어서 하라고 알린다. */
export function foldedText(m:Transfer,held:{code?:string;detail?:unknown}|null):string {
  const d=held?.detail as {code?:string;path?:string}|undefined, cannot=CANNOT_SAVE[d?.code ?? ""], why=HELD[held?.code ?? ""] ?? (cannot && cannot+(d?.path ? ": "+d.path : ""));
  if (m.request.respec) return `[라이블리] 요청한 사양으로 다시 열지 못했습니다${why ? `(${why})` : ""}. 지금 사양 그대로입니다. 하던 일을 이어서 진행하고, 이 사양으로 할 수 없는 일이면 사용자에게 알려 주세요.`;
  return `[라이블리] 다른 컴퓨터로 옮기지 못했습니다${why ? `(${why})` : ""}. 지금 자리에서 그대로 이어 갑니다. 이어서 할 일: ${m.request.remaining}\n여기서 할 수 없는 일이면 무엇이 필요한지 사용자에게 알려 주세요.`;
}
/** 에이전트에 정해 둔 컴퓨터가 꺼져 있어 처음부터 중앙에서 한다. */
export const awayText=(node:string)=>`[라이블리] 이 일을 하기로 정해 둔 컴퓨터(${node})가 꺼져 있어 중앙 컴퓨터에서 합니다. 그 컴퓨터에만 있는 폴더나 로그인해 둔 브라우저는 여기서 쓸 수 없습니다. 그것이 필요한 일만 남겨 두고, 무엇 때문에 그 컴퓨터를 켜야 하는지 알려 주세요.`;
/** 등록 실행을 옮긴 뒤의 첫 말. 사람이 고른 것이어도 하던 일을 멈추고 옮겼으므로 이어서 하라고 말한다. */
export const movedRunText=(m:Transfer,p:{from:string;to:string;left?:Left|null})=>movedText({...m,request:{...m.request,chosen:undefined}},p)!;

/** 계획한 이동. 사람이 쉬는 세션을 옮긴 것이면 할 일이 없으므로 말을 넣지 않는다. 겹친 파일을 따로 두었으면 합칠 일이 있고, 담지 못한 저장소가 있으면 알아야 한다.
 *  고른 대로 열지 못했으면 사람에게 알리게 한다. 화면을 닫아 두었거나 사양만 바꾸려던 것이면 이 글 말고는 알 길이 없다. 쉬던 세션이므로 일을 시키지는 않는다. */
export function movedText(m:Transfer,p:{from:string;to:string;aside?:Aside|null;left?:Left|null}):string|null {
  const more=(p.aside ? asideText(p.aside,p.to) : "")+brokenText(p.left,p.from);
  const same=samePlace(m.from.place,m.to.place);
  if (m.request.chosen && !asPicked(m)) return `[라이블리] 사용자가 고른 컴퓨터나 사양으로 열지 못해 ${p.to}에서 ${same ? "원래 사양으로 " : ""}다시 열었습니다. 같은 대화입니다. ${SHELL} `+
    `사용자에게 이 사실을 알려 주세요. 하던 일이 없었으면 새로 시작하지 마세요.${more}`;
  if (m.request.chosen) return more ? `[라이블리] 실행하는 컴퓨터를 옮겼습니다(${p.from} → ${p.to}). 같은 대화입니다.${more}` : null;
  if (m.request.respec) return `[라이블리] 요청한 사양으로 ${p.to}에서 다시 열었습니다. 같은 대화입니다. ${SHELL} 이어서 할 일: ${m.request.remaining}`;
  if (same) return `[라이블리] ${m.redirected ? "요청한 자리나 사양으로 열지 못해 " : ""}${p.to}에서 원래 사양으로 다시 열었습니다. 같은 대화입니다. ${SHELL} 이어서 할 일: ${m.request.remaining}`;
  return `[라이블리] 실행하는 컴퓨터를 옮겼습니다(${p.from} → ${p.to}). 같은 대화이고 작업 폴더의 확정한 변경도 함께 왔습니다.${leftText(p.left)} `+
    `${SHELL} 앞 컴퓨터의 절대 경로는 이 컴퓨터에 없을 수 있습니다. 무시 파일(node_modules, .env 등)은 옮기지 않았습니다.${more}\n\n이어서 할 일: ${m.request.remaining}`;
}

/** 혼자 꺼진 세션을 같은 컴퓨터에서 다시 열고 넣는 첫 말의 첫 문장. 얼마 전에 몇 번 다시 열었는지도 이 문장으로 센다(reopen-in-place). */
export const REOPENED="[라이블리] 세션이 갑자기 꺼져 같은 컴퓨터에서 다시 열었습니다.";
/** 그 컴퓨터가 적어 둔, 세션이 통째로 꺼진 까닭(#6975). line은 격리 프로그램이 죽으며 남긴 말이다. */
export interface SuddenEnd { why:"processes"|"memory"|"crash"; line:string|null }
const WHY_GONE:Record<SuddenEnd["why"],(line:string|null)=>string>={
  processes:()=>"한꺼번에 띄운 프로그램이 너무 많아 꺼졌습니다. 그 명령을 그대로 다시 돌리지 말고, 한 번에 띄우는 수를 줄이거나 나누어 돌리세요.",
  memory:()=>"메모리가 모자라 꺼졌습니다. 그 명령을 그대로 다시 돌리지 말고, 나누어 돌리거나 session_resources로 메모리를 늘린 다음 돌리세요.",
  crash:line=>`격리 실행 프로그램의 오류로 꺼졌습니다${line ? `(${line})` : ""}. 같은 명령에서 또 꺼지면 되풀이하지 말고 사용자에게 알려 주세요.`,
};
/**
 * 자원 조회 답에서 이번에 꺼진 까닭을 읽는다. within보다 앞서 적힌 것은 지난번에 꺼진 까닭이다. 두 시각이 모두 그 컴퓨터의 것이라 시계가 어긋나도 된다.
 * 옛 게스트는 까닭을 적지 않고, 새 게스트는 모르는 까닭을 적을 수 있다. 그때는 null이다.
 */
export function suddenEnd(r:Readonly<Record<string,unknown>>|null,within:number):SuddenEnd|null {
  const e=r?.lastEnd as {why?:unknown;at?:unknown;line?:unknown}|null|undefined, why=String(e?.why), age=Number(r?.at)-Number(e?.at);
  return e && Object.hasOwn(WHY_GONE,why) && age<=within ? {why:why as SuddenEnd["why"],line:typeof e.line==="string" ? e.line : null} : null;
}
/** 까닭을 모르면 메모리가 모자랐던 것이라고 말하지 않고, 그랬을 때를 위한 할 일만 적는다. */
export const reopenedText=(end:SuddenEnd|null=null)=>`${REOPENED} 같은 대화입니다. ${SHELL}\n`+
  "꺼질 때 돌던 명령과 백그라운드 작업, 예약은 이어지지 않습니다. 어디까지 됐는지 확인하고 하던 일을 이어서 진행하세요. "+
  "보낸 메시지나 올린 커밋처럼 바깥에 이미 반영됐을 수 있는 일은 다시 하기 전에 결과를 확인하세요.\n"+
  (end ? WHY_GONE[end.why](end.line) :
    "왜 꺼졌는지는 알 수 없습니다. 메모리를 많이 쓰는 명령을 돌리던 중이었다면 그대로 다시 돌리지 말고, 나누어 돌리거나 session_resources로 메모리를 늘린 다음 돌리세요.");

// 이 안내와 다시 전하는 요청은 따로 닿는다. 그렇다고 말해 주지 않으면 AI가 안내만 읽고 사용자에게 요청을 다시 보내 달라고 한다(실측 2026-12-23, 실제 모델).
const REPLAY="\n\n끊기기 전에 받았지만 처리 결과를 확인하지 못한 요청은 라이블리가 바로 다음 말로 다시 전합니다. 사용자에게 다시 보내 달라고 하지 말고 기다렸다가 이어서 하세요.";
const HALFWAY="\n\n답을 하던 도중에 저장한 것입니다. 위 기록에 이어서 하던 일을 계속하세요.",
  STOPPED="\n\n끊기기 전에 사용자가 이 답을 멈췄습니다. 하던 일을 이어서 하지 말고 사용자의 다음 말을 따르세요.",
  ENDED="\n\n이 답은 끊기기 전에 그 컴퓨터에서 끝났지만, 여기에는 도중까지만 저장되어 있습니다. 남은 일의 결과가 여기에 있는지 확인하고 없는 것만 이어서 하세요.", LATER=" 끊기기 전에 받았지만 위 기록에 없는 요청은 라이블리가 다음 말로 다시 전합니다. 사용자에게 다시 보내 달라고 하지 마세요.";
/** 끊긴 자리에서 이어받은 경우. 확정 뒤의 일은 알 수 없으므로 되풀이하기 전에 확인하게 한다. halfway면 답을 하던 도중의 지점이고, over는 그 답이 그 뒤에 어떻게 끝났는지다. */
export function recoveredText(p:{from:string;to:string;at:number;replay:number;dropped?:number;effects:readonly {label:string;done:boolean;asked?:boolean}[];aside?:Aside|null;left?:Left|null;halfway?:boolean;over?:"stopped"|"ended"}):string {
  return `[라이블리] ${p.from}의 연결이 끊겨 ${p.to}에서 이어갑니다. 대화와 파일은 ${at(p.at)}에 확정한 상태입니다.${leftText(p.left)} ${SHELL}\n`+
    `그 뒤에 ${p.from}에서 한 일은 여기에 없습니다. 거기서 백그라운드로 돌리던 작업과 예약도 이어지지 않으니, 필요하면 어디까지 됐는지 확인하고 여기서 다시 시작하세요.`+
    (p.effects.length ? `\n\n끊기기 전에 시작한 바깥 동작입니다. 같은 일을 다시 하기 전에 결과가 이미 있는지 확인하세요. 확인할 방법이 없으면 하지 말고 사용자에게 알려 주세요.\n`+
      p.effects.map(e=>`- ${e.label} (${e.done?"끝남":e.asked?"승인을 기다리던 중":"끝났는지 모름"})`).join("\n") :
      " 보낸 메시지나 올린 커밋처럼 바깥에 이미 반영됐을 수 있는 일은 다시 하기 전에 결과를 확인하세요.")+
    (p.aside ? asideText(p.aside,p.to) : "")+brokenText(p.left,p.from)+
    (p.dropped ? "\n\n끊기기 전에 사용자가 멈춘 요청이 있습니다. 여기에는 전하지 않았으니 다시 하지 마세요." : "")+
    (!p.halfway ? "" : p.over==="stopped" ? STOPPED : p.over==="ended" ? ENDED : HALFWAY)+
    (p.replay ? p.halfway ? LATER : REPLAY : p.dropped || p.halfway ? "" : "\n\n끊기기 전에 하던 일이 있으면 위 기록을 보고 이어서 진행하세요.");
}

// ── 고를 수 없는 까닭 ── 세션과 등록 실행이 같은 말을 쓴다.
export const CENTRAL_LOGIN="중앙 컴퓨터에 AI 로그인이 없어 이어갈 수 없어요. 내 프로필의 «AI 계정 연결»에서 로그인한 뒤 다시 눌러 주세요.";
const CANNOT:Readonly<Record<string,string>>={
  here:"이미 그 컴퓨터에서 돌고 있어요", offline:"그 컴퓨터가 꺼져 있어요", connecting:"그 컴퓨터가 막 연결됐어요. 잠시 뒤 다시 해 주세요",
  preparing:"그 컴퓨터의 격리 실행을 준비하고 있어요. 끝난 뒤 다시 해 주세요", "needs-consent":"그 컴퓨터의 격리 실행을 아직 준비하지 않았어요. 라이블리 앱의 «이 컴퓨터 설정»에서 준비할 수 있어요",
  "needs-reboot":"그 컴퓨터를 다시 시작하면 격리 실행 준비가 이어져요",
  update:"그 컴퓨터의 라이블리 앱을 업데이트해 주세요", harness:"그 컴퓨터에 이 대화의 AI가 없어요", login:"그 컴퓨터에서 AI에 로그인해 주세요",
  "harness-unsupported":"이 AI의 대화는 아직 컴퓨터를 바꿀 수 없어요", "too-long":"대화가 너무 길어 컴퓨터를 바꿀 수 없어요", cpus:"그 컴퓨터의 CPU가 부족해요", memory:"그 컴퓨터의 메모리가 부족해요",
  "no-seat":"중앙 컴퓨터에서는 에이전트를 돌릴 수 없어요", compute:"이번 주 컴퓨팅 크레딧을 다 써서 중앙 컴퓨터에서 이어갈 수 없어요",
};
export const cannotPick=(why:string|null|undefined,central:boolean)=>central && why==="login" ? CENTRAL_LOGIN : CANNOT[why ?? ""] ?? "그 컴퓨터로는 바꿀 수 없어요";
/** 에이전트가 청한 이동을 예약하지 못한 까닭. now는 지금 고를 수 있는 자리다(transfer-control의 placeStatus). 사람에게는 고르기 전에 화면이 보여 준다. */
export function whyNotMoved(q:MoveRequest,now:{choices:readonly {place:Location;why:string|null;os:string;isolated:boolean;cpus:number;memMb:number}[]}|null):string {
  const again="잠시 뒤 같은 요청을 한 번 더 하세요";
  if (!now) return `이 세션은 컴퓨터를 바꿀 수 없습니다. 기록을 남기지 않는 세션이거나 대화가 아직 저장되지 않았습니다. 방금 연 세션이면 ${again}.`;
  if (!q.destination) return "조건에 맞으면서 지금 쓸 수 있는 컴퓨터가 없습니다.";
  const to=now.choices.find(c=>samePlace(c.place,q.destination!)), why=to?.why ?? (to && to.cpus<(q.cpus??0) ? "cpus" : to && to.memMb<(q.memMb??0) ? "memory" : null);
  return !to ? "이 대화에 쓸 수 있는 컴퓨터가 아닙니다." : why ? cannotPick(why,to.place.kind==="central") : q.os && q.os!==to.os ? "그 컴퓨터는 청한 운영체제가 아닙니다." :
    q.tools.length ? "그 컴퓨터에 청한 도구가 있는지 알 수 없습니다. 도구를 빼고 컴퓨터만 적으세요." : !to.isolated ? "격리된 실행 공간이 없는 컴퓨터는 사람이 화면에서 골라야 합니다." : `그 컴퓨터에 자리를 잡지 못했습니다. ${again}.`;
}
const REFUSED:Readonly<Record<string,string>>={
  unsupported:"이 서버에서는 컴퓨터를 바꿀 수 없어요", unavailable:"지금은 컴퓨터를 바꿀 수 없어요. 잠시 뒤 다시 해 주세요",
  "already-here":CANNOT.here!, "already-planned":"이미 다른 컴퓨터로 바꾸고 있어요. 먼저 취소해 주세요",
};
export const moveRefused=(status:string)=>REFUSED[status] ?? "컴퓨터를 바꿀 수 없어요";
export const TOO_LATE="이미 바꾸기 시작해 취소할 수 없어요. 끝난 뒤 다시 바꿔 주세요";
