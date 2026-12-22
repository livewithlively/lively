// 도는 에이전트가 대화의 사람에게 고르기를 묻는다(#6667) — 메신저가 버튼으로 보여 주고, 답이 오면 같은 실행이 이어진다(agent-runtime/runtime.askChoice).
//  실행 토큰으로만 부른다(user.run) — 사람의 세션 도구 목록에는 싣지 않는다(boot/mcp-transport · contract.RUN_ONLY_TOOLS). 사람의 세션은 session_ask_choice 를 쓴다.
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { CONVERSATION_ASK_TOOL, CONVERSATION_AGENT_TOOL } from "../agent-runtime/contract.js";
import { parseBody } from "./parse-body.js";

const input = {
  question: z.string().max(2000).describe("사람에게 그대로 보이는 물음 한 가지. 고르는 데 필요한 것(각 안의 차이 · 기준)을 물음과 보기 설명에 다 적는다 — 이 턴에 쓴 다른 글은 사람에게 가지 않는다"),
  options: z.array(z.object({ label: z.string().max(200).describe("보기 이름(버튼에 뜬다)"), description: z.string().max(500).optional().describe("이 보기가 무엇인지 한 문장") })).min(2).max(25).describe("보기 2~25개. 사람은 보기 대신 글로 답할 수도 있다"),
  multiple: z.boolean().optional().describe("여러 개를 고를 수 있나(기본 아니요)"),
};

const routeInput = {
  mode: z.enum(["list", "handoff", "consult"]),
  agent: z.string().min(1).max(100).optional().describe("list로 확인한 대상의 key"),
};
export const conversationAskCapabilities: Capability[] = [{
  name: CONVERSATION_ASK_TOOL,
  title: "대화의 사람에게 고르기 묻기",
  description: "부탁한 사람만 정할 수 있는 갈림길에서 하나를 묻는다(되돌리기 어려운 일 · 결과가 크게 달라지는 선택). 스스로 정할 수 있거나 찾아보면 알 수 있는 것은 묻지 않는다. "
    + "한 번에 하나만 묻는다. 묻고 나면 그 턴을 마친다 — 답은 같은 일의 다음 말로 온다(하루 안에 답이 없으면 그 일은 멈춘다).",
  scope: "memory", mutates: true,
  meta: { "anthropic/alwaysLoad": true },   // 도구가 많아 이름만 싣는 실행에서도 처음부터 보인다(#6666)
  input,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/agent-runs/ask"], parse: parseBody(input) }] },
  handler: async (i: Record<string, unknown>, user: LivelyUser) => {
    const run = user.run;
    if (!run || run.grant) throw new HttpError(403, "도는 에이전트의 실행에서만 부릅니다. 사람의 세션에서는 session_ask_choice 를 씁니다", { body: { code: "run_only" } });
    const { question, options, multiple } = i as z.infer<z.ZodObject<typeof input>>;
    const [{ agentRuntime }, { AskError }] = await Promise.all([import("../agent-runtime/live.js"), import("../agent-runtime/runtime.js")]);
    try {
      await (await agentRuntime()).askChoice(run.run, { question, options: options.map((o, n) => ({ id: `o${n + 1}`, label: o.label, ...(o.description ? { description: o.description } : {}) })), multiple: multiple === true, allowText: true });
    } catch (e) {
      if (e instanceof AskError) throw new HttpError(409, e.message, { body: { code: "cannot_ask" } });
      throw e;
    }
    return { asked: true, note: "물었다. 여기서 이 턴을 마친다 — 답은 같은 일의 다음 말로 온다. 이 턴에 더 쓴 글은 사람에게 가지 않는다." };
  },
}, {
  name: CONVERSATION_AGENT_TOOL,
  title: "대화를 인계하거나 다른 에이전트의 의견 구하기",
  description: "사용자의 이번 요청에서 다른 에이전트에게 직접 답하라고 하면 handoff, 의견을 물어 네가 답하라고 하면 consult. 대상을 먼저 list로 확인한다. 이름을 언급하거나 소개만 부탁하면 넘기지 않는다. 성공하면 즉시 턴을 끝낸다.",
  scope: "memory", mutates: true, meta: { "anthropic/alwaysLoad": true }, input: routeInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/agent-runs/relay"], parse: parseBody(routeInput) }] },
  handler: async (i: Record<string, unknown>, user: LivelyUser) => {
    if (!user.run || user.run.grant) throw new HttpError(403, "실행 중인 대화에서만 부릅니다.");
    const { mode, agent } = z.object(routeInput).parse(i);
    const [{ agentRuntime }, { AskError }] = await Promise.all([import("../agent-runtime/live.js"), import("../agent-runtime/runtime.js")]);
    try {
      return await (await agentRuntime()).relay(user.run.run, mode, agent);
    } catch (e) {
      if (e instanceof AskError) throw new HttpError(409, e.message);
      throw e;
    }
  },
}];
