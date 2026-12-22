// 수집을 켰다고 앱에 알린다. 그 자료를 받을 앱이 준비한 것(증류기의 기본 규칙)을 돌려주고, 준비할 앱이 없으면 null 이다. 수집을 켠 응답에 그대로 싣는다.
import { emitToApps } from "../../apps/builtin-servers.js";
import type { EventAnswer, EventPayload } from "../../apps/builtin-contract.js";

export async function announceCollectEnabled(
  app: string, actor: string, source: string, via: EventPayload<"collect.enabled">["via"] = "collector",
): Promise<EventAnswer<"collect.enabled">> {
  return (await emitToApps("collect.enabled", { app, actor, source, via }))[0] ?? null;
}
