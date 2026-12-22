// #6704. 자리를 옮긴 세션에 넣는 안내. 하네스가 읽는 글이라 사실과 할 일만 적는다.
import { samePlace, type Transfer } from "./turn-transfer.js";

const at=(ms:number)=>new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"long",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(ms));

/** 겹친 파일을 따로 두는 폴더. 윈도우에서도 쓸 수 있는 이름이다. 같은 이동을 다시 해도 같고, 한꺼번에 이어받는 다른 세션과는 다르다. */
export const asideFolder=(m:Pick<Transfer,"id"|"created">)=>"이어받은 파일 "+new Date(m.created+9*3600_000).toISOString().slice(0,16).replace("T"," ").replace(":",".")+" "+m.id.slice(0,4);
export interface Aside { folder:string; count:number; files:string[]; /** 저장소마다 새로 만든 가지. 원래 저장소에서 바로 보이는 것만 있다. */ branches?:Record<string,string|null>; /** 앞서 따로 둔 자리에 이어서 놓은 것 */ at?:Record<string,string> }

// 합쳤는지는 따로 둔 것이 없어졌는지로 안다(folder-versions.ts). 남아 있으면 다음에 옮길 때 다시 겹친 것으로 본다. 저장소는 가지를 병합해도
// 커밋하지 않은 수정이 오지 않는다. 그대로 지우면 아무 데도 남지 않으므로, 남은 수정이 있으면 지우지 않는 명령을 알려 준다.
function asideText(a:Aside,to:string):string {
  const repo=(f:string)=>f.endsWith("/"), branch=(f:string)=>a.branches?.[f.slice(0,-1)], repos=a.files.filter(repo);
  const item=(f:string)=>`- ${f} → \`${a.at?.[f] ?? a.folder+"/"+f.replace(/\/$/,"")}\``+(!repo(f) ? "" : branch(f) ? ` (저장소. 커밋은 \`${branch(f)}\` 가지에 있습니다)` : " (저장소. 커밋은 `git fetch <그 폴더>`로 가져옵니다)");
  return `\n\n${to}에서도 고친 ${a.count}개는 그곳의 것을 그대로 두고, 이 대화에서 고친 것을 따로 두었습니다. 견주어 합친 다음 따로 둔 것을 지우고 사용자에게 알려 주세요. `+
    `남아 있으면 아직 합치지 않은 것으로 봅니다.\n`+a.files.map(item).join("\n")+(a.count>a.files.length ? "\n- …" : "")+
    (!repos.length ? "" : `\n저장소의 커밋하지 않은 수정과 새 파일은 따로 둔 폴더에만 있습니다. 가지를 병합해도 오지 않으니 \`git status\`로 확인해 함께 옮기세요. `+
      `지울 때는 \`git worktree remove <폴더>\`를 쓰세요. 남은 수정이 있으면 지워지지 않습니다.${repos.every(branch) ? "" : " 가지가 적혀 있지 않은 저장소는 이 명령으로 지울 수 없으니, 남은 것이 없는지 확인하고 폴더를 지우세요."}`);
}

/** 계획한 이동. 사람이 쉬는 세션을 옮긴 것이면 할 일이 없으므로 말을 넣지 않는다. 겹친 파일을 따로 두었으면 합칠 일이 있다. */
export function movedText(m:Transfer,p:{from:string;to:string;aside?:Aside|null}):string|null {
  if (m.request.chosen) return p.aside ? `[라이블리] 실행하는 컴퓨터를 옮겼습니다(${p.from} → ${p.to}). 같은 대화입니다.${asideText(p.aside,p.to)}` : null;
  if (m.request.respec) return `[라이블리] 요청한 사양으로 ${p.to}에서 다시 열었습니다. 같은 대화입니다. 이어서 할 일: ${m.request.remaining}`;
  if (samePlace(m.from.place,m.to.place)) return `[라이블리] ${m.redirected ? "요청한 자리나 사양으로 열지 못해 " : ""}${p.to}에서 원래 사양으로 다시 열었습니다. 같은 대화입니다. 이어서 할 일: ${m.request.remaining}`;
  return `[라이블리] 실행하는 컴퓨터를 옮겼습니다(${p.from} → ${p.to}). 같은 대화이고 작업 폴더의 확정한 변경도 함께 왔습니다. `+
    `앞 컴퓨터의 절대 경로는 이 컴퓨터에 없을 수 있습니다. 무시 파일(node_modules, .env 등)은 옮기지 않았습니다.${p.aside ? asideText(p.aside,p.to) : ""}\n\n이어서 할 일: ${m.request.remaining}`;
}

/** 끊긴 자리에서 이어받은 경우. 확정 뒤의 일은 알 수 없으므로 되풀이하기 전에 확인하게 한다. */
export function recoveredText(p:{from:string;to:string;at:number;replay:number;dropped?:number;effects:readonly {label:string;done:boolean;asked?:boolean}[];aside?:Aside|null}):string {
  return `[라이블리] ${p.from}의 연결이 끊겨 ${p.to}에서 이어갑니다. 대화와 파일은 ${at(p.at)}에 확정한 상태입니다.\n`+
    `그 뒤에 ${p.from}에서 한 일은 여기에 없습니다. 거기서 백그라운드로 돌리던 작업과 예약도 이어지지 않으니, 필요하면 어디까지 됐는지 확인하고 여기서 다시 시작하세요.`+
    (p.effects.length ? `\n\n끊기기 전에 시작한 바깥 동작입니다. 같은 일을 다시 하기 전에 결과가 이미 있는지 확인하세요. 확인할 방법이 없으면 하지 말고 사용자에게 알려 주세요.\n`+
      p.effects.map(e=>`- ${e.label} (${e.done?"끝남":e.asked?"승인을 기다리던 중":"끝났는지 모름"})`).join("\n") :
      " 보낸 메시지나 올린 커밋처럼 바깥에 이미 반영됐을 수 있는 일은 다시 하기 전에 결과를 확인하세요.")+
    (p.aside ? asideText(p.aside,p.to) : "")+
    (p.dropped ? "\n\n끊기기 전에 사용자가 멈춘 요청이 있습니다. 여기에는 전하지 않았으니 다시 하지 마세요." : "")+
    (p.dropped && !p.replay ? "" : p.replay ? "\n\n이어서 전하는 말은 끊기기 전에 받았지만 처리 결과를 확인하지 못한 요청입니다." : "\n\n끊기기 전에 하던 일이 있으면 위 기록을 보고 이어서 진행하세요.");
}
