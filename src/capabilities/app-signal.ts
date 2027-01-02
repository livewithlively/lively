// 호출자는 앱 ID를 입력하지 않는다. 로그인과 앱 사용 동의는 현재 요청에서 확인한다.
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import type { Capability } from "./types.js";
import { HttpError } from "../http-error.js";
import { signalSchema, TriggerError } from "../agent-runtime/work-trigger.js";

const receipt = { id: z.string().regex(/^work:[a-f0-9]{64}$/) };
function caller(user: LivelyUser, event = false) {
  const delegated = user.appJobId != null || user.appCallId != null;
  if (!user.appId || !user.userId || user.appAddress === "draft" || user.toolCeiling != null || user.run ||
    (delegated && !(event && user.appServer && user.appAddress === "pub"))) {
    throw new HttpError(403, "공개한 앱에서 구성원의 동의로 직접 요청해 주세요.");
  }
  return user.appId;
}
function parse<T extends z.ZodRawShape>(shape: T, input: unknown) {
  const p = z.object(shape).strict().safeParse(input);
  if (!p.success) throw new HttpError(400,"앱 사건이나 요청의 입력값을 확인해 주세요.");
  return p.data;
}
const publish: Capability = {
  name: "app_signal", title:"앱 사건 전달과 업무 요청", scope:null, strictInput:true,
  description:"앱이 등록한 사건(event) 또는 업무 요청(request)을 보냅니다. 해당 조건을 구독한 업무가 처리합니다. 같은 사건의 재전송은 event_id를 유지합니다.",
  input:signalSchema.shape,
  expose:{mcp:true,rest:[{method:"POST",paths:["/api/ui/app-signal"],parse:req=>parse(signalSchema.shape,req.body)}]},
  handler:async (raw,user) => {
    const message=parse(signalSchema.shape,raw);
    const appId=caller(user,message.kind === "event");
    const { enqueueSignal,wakeSignalPump } = await import("../agent-runtime/event-queue.js");
    try {
      const { ids,replayed }=await enqueueSignal(appId,user.userId,message,user.appJobId,user.appCallId);
      if (ids.length) {
        // 접수 거래와 잠금에서 지난 시간을 다시 기다리지 않는다. 재전송도 기존 예약만 확인한다.
        await wakeSignalPump();
      }
      return { ids,replayed };
    } catch(e) {
      if (e instanceof TriggerError) throw new HttpError(409,e.message);
      throw e;
    }
  },
};
function action(cancel: boolean): Capability {
  return {
    name:cancel ? "app_signal_cancel" : "app_signal_get", title:cancel ? "앱 요청 취소" : "앱 요청 조회", scope:null,
    description:cancel ? "같은 앱과 구성원이 보낸 호출을 중지합니다." : "보낸 호출의 상태를 확인합니다. 요청한 앱에 공개할 수 있는 결과만 돌려줍니다.",
    input:receipt,strictInput:true,mutates:cancel,
    expose:{mcp:true,rest:[{ method:cancel ? "POST" : "GET",paths:[cancel ? "/api/ui/app-signal/cancel" : "/api/ui/app-signal"],
      parse:req=>parse(receipt,cancel ? req.body : req.query) }]},
    handler:async(raw,user)=>{
      const app=caller(user), input=parse(receipt,raw);
      return (await import("../agent-runtime/event-queue.js")).signalReceipt(app,user.userId,input.id,cancel);
    },
  };
}
export const appSignalCapabilities=[publish,action(false),action(true)];
