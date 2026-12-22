import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { resourceOwner } from "./session-resources.js";
import { requestTransfer } from "../agent-runtime/transfer-control.js";
import { HttpError } from "../http/rest-util.js";
import type { MoveRequest } from "../agent-runtime/turn-transfer.js";

const input={
  reason:z.string().trim().min(1).max(500).describe("현재 컴퓨터에서 계속 수행하기 어려운 이유"),
  remaining:z.string().trim().min(1).max(2000).describe("다음 턴에 이어서 할 일"),
  destination:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/).optional().describe("꼭 필요한 경우에만 central 또는 지정 노드 번호"),
  os:z.enum(["linux","darwin","win32"]).optional(),
  cpus:z.number().finite().min(0.01).max(1024).optional(),
  memMb:z.number().int().min(1).max(1048576).optional(),
  tools:z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/)).max(32).optional(),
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
  description:"기기나 사양이 꼭 필요하고 현재 자원 조절·도구 중계로 해결할 수 없을 때만 턴 이후 이동을 요청한다. reserved 응답을 받으면 남은 일을 반복하지 말고 턴을 마친다. unsupported·unavailable은 예약되지 않은 상태다. 직접 세션을 종료하지 않는다.",
  input,expose:{mcp:true,rest:false},
  handler:async(i:Input,user:LivelyUser,ctx?:CapabilityCtx)=>{
    // 장부의 소유자 또는 실행 토큰과 열린 작업을 확인한다. 노드는 자원 조절 중계가 없어도 출발할 수 있다.
    const central=await resourceOwner(user,ctx);
    const sid=central??ctx?.session;
    if (!sid) throw new HttpError(403,"실행을 확인할 수 없습니다.");
    return requestTransfer(sid,user.run?.run,user.userId||user.email,moveRequest(i),user.run?.execution);
  },
}];
