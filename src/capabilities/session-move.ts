import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { resourceSeat } from "./session-resources.js";
import { placeStatus, requestTransfer } from "../agent-runtime/transfer-control.js";
import { whyNotMoved } from "../agent-runtime/transfer-texts.js";
import { HttpError } from "../http/rest-util.js";
import type { MoveRequest } from "../agent-runtime/turn-transfer.js";

const input={
  reason:z.string().trim().min(1).max(500).describe("현재 컴퓨터에서 계속 수행하기 어려운 이유"),
  remaining:z.string().trim().min(1).max(2000).describe("다음 턴에 이어서 할 일"),
  destination:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/).optional().describe("꼭 필요한 경우에만 central 또는 지정 노드 번호"),
  os:z.enum(["linux","darwin","win32"]).optional(),
  cpus:z.number().finite().min(0.01).max(1024).optional(),
  memMb:z.number().int().min(1).max(1048576).optional(),
  tools:z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/)).max(32).optional().describe("그 컴퓨터에 있어야 하는 도구. 어느 컴퓨터에 무엇이 있는지는 아직 알 수 없어 적으면 옮기지 못한다. 필요한 컴퓨터를 알면 destination으로 적는다"),
};
type Input = z.infer<z.ZodObject<typeof input>>;
export function moveRequest(i:Input):MoveRequest {
  const {destination,tools,...details}=i;
  if (!destination && !tools?.length && !i.cpus && !i.memMb && !i.os) throw new HttpError(400,"이동에 필요한 조건을 한 가지 이상 알려 주세요.");
  const place=destination==="central"?{kind:"central" as const}:{kind:"node" as const,id:destination!};
  return {...details,tools:[...new Set(tools)].sort(),...(destination?{destination:place}:{})};
}

export const sessionMoveCapabilities: Capability[]=[{
  name:"session_move",title:"현재 실행의 이동 예약",scope:"memory",mutates:true,
  description:"이 일에 꼭 필요한 기기나 사양이 지금 컴퓨터에 없고 session_resources의 조절로도 풀 수 없을 때, 이 턴이 끝난 다음 다른 컴퓨터로 옮겨 달라고 예약한다. 같은 대화와 작업 폴더가 옮긴 자리에서 이어진다. "
    +"웹사이트나 검증 서버에 접속하려는 경우에는 먼저 현재 자리에서 브라우저나 허용된 원격 실행 경로를 쓴다. 접속이 거절됐다는 이유만으로 이동하지 않는다. "
    +"reserved면 remaining에 적은 일을 지금 하지 말고 턴을 마친다. already-planned는 이미 옮기기로 했다는 뜻이다. unsupported·unavailable은 예약되지 않은 것이니(까닭은 why), 지금 자리에서 할 수 있는 만큼 하고 무엇이 필요한지 사용자에게 알린다. "
    +"중앙과 격리된 실행 공간이 있는 컴퓨터, 이 에이전트에 정해 둔 컴퓨터만 고를 수 있다. 그 밖의 컴퓨터는 사람이 화면에서 고른다. 직접 세션을 종료하지 않는다.",
  input,expose:{mcp:true,rest:false},
  handler:async(i:Input,user:LivelyUser,ctx?:CapabilityCtx)=>{
    // 장부의 소유자 또는 실행 토큰과 열린 작업을 확인한다.
    const {session}=await resourceSeat(user,ctx);
    // 앱의 실행은 옮기지 않는다. 작업은 한 번 돌고 끝나고, 앱으로 연 세션은 옮기는 길이 받지 않는다(box-driver MOVABLE_KINDS).
    if (user.appId) return {status:"unsupported"};
    const q=moveRequest(i), me=user.userId||user.email, r=await requestTransfer(session,user.run?.run,me,q,user.run?.execution);
    return r.status==="unavailable" ? {...r,why:whyNotMoved(q,await placeStatus(session,user.run ? null : me??""))} : r;
  },
}];
