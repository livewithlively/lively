// 증류를 맡은 에이전트를 정한다(#6744). 업무의 기준과 정기 작업은 그대로이고 담당만 바뀐다.
import type { Capability, CapabilityCtx } from "../../../../../src/capabilities/types.js";
import type { LivelyUser } from "../../../../../src/context.js";
import { z } from "zod";
import { DISTILL_AGENT, handOverTo } from "../agent/convert.js";
import { agentInCharge } from "../agent/in-charge.js";
import { actorOf, lively, restOnly } from "../core.js";

export const distillAgentCapabilities: Capability[] = [
  restOnly("org_distill_agent_set", "증류를 맡을 에이전트 정하기",
    "이 워크스페이스의 증류를 맡을 에이전트를 정한다(key = agent_list 의 key). 관리자가 처음 담당을 만들기로 확인한 경우에만 key 대신 initial_setup=true를 지정한다. 지금 담당이 맡은 증류 업무와 카테고리 붙이기 업무가 모두 그 에이전트에게 넘어간다. " +
    "업무의 기준 · 형식 · 실행 계정 · 정기 작업은 그대로라 증류 결과는 달라지지 않는다. 멈췄거나 물러난 에이전트에게는 맡길 수 없다. 지금 담당은 org_distill_duty_list 의 agent 로 본다.",
    [{ method: "POST", paths: ["/api/ui/org/distillers/agent"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      let key = String(input.key ?? "").trim();
      const setup = input.initial_setup === true;
      if (setup === !!key) throw lively.error(400, "기존 담당 지정(key)과 새 담당 생성 중 하나를 선택해 주세요.");
      if (!(await lively.agents.agentRecordEnabled())) throw lively.error(409, "이 워크스페이스는 에이전트 기능을 껐습니다. 증류는 담당 에이전트 없이 그대로 돕니다.");
      const by = actorOf(user);
      let previous: string | null | undefined;
      if (setup) {
        const confirmed = user.confirmed || (!user.run && !user.sessionCredential && await lively.agents.isHumanSurface(user,ctx));
        if (!confirmed || user.appId || user.appServer || user.toolCeiling != null || !user.scopes?.includes("admin")) {
          throw lively.error(403, "담당 생성은 관리자가 직접 확인해야 합니다.");
        }
        const current = await agentInCharge();
        if (current && current.stage !== "retired") throw lively.error(409, "이미 지정한 담당이 있습니다. 기존 담당을 확인해 주세요.");
        previous = current?.key ?? null;
        const result = await lively.agents.ensureAppAgent("distill", DISTILL_AGENT, by);
        if (!result.agent) throw lively.error(403, "활동 중인 관리자가 직접 선택해야 담당을 만들 수 있습니다.");
        key = result.agent.key;
      }
      await handOverTo(key, by, previous);
      return { ok: true, agent: await agentInCharge() };
    }, { key: z.string().optional().describe("맡길 에이전트의 key"), initial_setup: z.boolean().optional().describe("관리자가 새 담당을 만들기로 직접 확인했습니다.") }),
];
