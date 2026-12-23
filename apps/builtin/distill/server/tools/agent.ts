// 증류를 맡은 에이전트를 정한다(#6744). 업무의 기준과 정기 작업은 그대로이고 담당만 바뀐다.
import type { Capability } from "../../../../../src/capabilities/types.js";
import type { LivelyUser } from "../../../../../src/context.js";
import { z } from "zod";
import { handOverTo } from "../agent/convert.js";
import { agentInCharge } from "../agent/in-charge.js";
import { actorOf, lively, restOnly } from "../core.js";

export const distillAgentCapabilities: Capability[] = [
  restOnly("org_distill_agent_set", "증류를 맡을 에이전트 정하기",
    "이 워크스페이스의 증류를 맡을 에이전트를 정한다(key = agent_list 의 key). 지금 담당이 맡은 증류 업무와 카테고리 붙이기 업무가 모두 그 에이전트에게 넘어간다. " +
    "업무의 기준 · 형식 · 실행 계정 · 정기 작업은 그대로라 증류 결과는 달라지지 않는다. 멈췄거나 물러난 에이전트에게는 맡길 수 없다. 지금 담당은 org_distill_duty_list 의 agent 로 본다.",
    [{ method: "POST", paths: ["/api/ui/org/distillers/agent"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const key = String(input.key ?? "").trim();
      if (!key) throw lively.error(400, "맡길 에이전트의 key 가 필요합니다");
      if (!(await lively.agents.agentRecordEnabled())) throw lively.error(409, "이 워크스페이스는 에이전트 기능을 껐습니다. 증류는 담당 에이전트 없이 그대로 돕니다.");
      await handOverTo(key, actorOf(user));
      return { ok: true, agent: await agentInCharge() };
    }, { key: z.string().describe("맡길 에이전트의 key") }),
];
