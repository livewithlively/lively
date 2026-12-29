// 리더의 검토와 담당자가 받은 의견은 원래 지식과 별도다. 공개 대화에서는 이 도구로
// 다른 에이전트의 기억을 읽거나, 사람의 대화에 붙인 역할로 검토 권한을 행사할 수 없다.
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { assertNoContentSecrets } from "./content-secrets.js";
import { memoryScopeOf } from "./knowledge/memory.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { memoryDenied } from "../v6/knowledge-memory.js";
import { leaderSettings, memoryFeedback, reviewMemory, setLeaderSettings } from "../v6/record/memory-review.js";

const key = z.string().trim().min(1).max(128);
const note = z.string().trim().min(1).max(500);
const settingInput = {
  setting: z.object({
    version: z.number().int().min(0), leader: key,
    targets: z.array(key).nullable().describe("리더 자신을 제외한 검토 대상. null은 전체, 빈 목록은 없음."),
  }).strict().optional(),
};
const feedbackBefore = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
  .describe("이전 응답의 next_feedback_before_id로 더 오래된 의견을 읽는다.");
const reviewInput = {
  target: key.describe("검토할 에이전트 한 명의 키"),
  purpose: note.describe("이번 검토의 목적"),
  name: z.string().regex(/^memory:[0-9a-f-]{36}$/).optional().describe("목록에서 확인한 기억의 이름"),
  offset: z.number().int().min(0).optional(),
  feedback_before_id: feedbackBefore,
  feedback: z.object({
    version: z.number().int().positive(), observation: note, suggestion: note, recheck: note,
  }).strict().optional().describe("확인한 기억의 버전, 관찰한 사실, 제안, 다음에 확인할 조건"),
};
const feedbackInput = {
  feedback_before_id: feedbackBefore,
  reply: z.object({
    feedback_id: z.number().int().positive(), state: z.enum(["accept", "hold", "disagree"]), reason: note,
  }).strict().optional().describe("의견을 수용하거나 보류하거나 다른 의견을 남길 때 번호와 이유를 함께 보낸다."),
};
function checked<T extends z.ZodRawShape>(shape: T, value: unknown) {
  const out = z.object(shape).strict().safeParse(value);
  if (!out.success) throw new HttpError(400, "기억 검토 요청의 항목과 길이를 확인하세요.");
  return out.data;
}
async function gate(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "에이전트 앱이 꺼져 있습니다.");
}

export const agentMemoryCapabilities: Capability[] = [
  {
    name: "agent_memory_leader", title: "리더와 검토 대상",
    description: "워크스페이스 관리자가 리더와 검토 대상을 확인하거나 설정한다. 대화의 기본 담당은 바뀌지 않는다.",
    scope: "admin", gate, input: settingInput, strictInput: true,
    expose: { mcp: false, rest: [
      { method: "GET", paths: ["/api/ui/record/memory/leader"], parse: () => ({}) },
      { method: "POST", paths: ["/api/ui/record/memory/leader"], parse: req => checked(settingInput, req.body) },
    ] },
    handler: async (input, user, ctx) => {
      await gate();
      if (user.run || !isAdmin(user) || !await isHumanSurface(user, ctx)) throw memoryDenied();
      const { setting } = checked(settingInput, input);
      if (!setting) return leaderSettings();
      if (ctx?.readOnly) throw memoryDenied();
      return setLeaderSettings(user.userId, setting);
    },
  },
  {
    name: "agent_memory_review", title: "기억 검토와 의견",
    description: "리더의 독립 업무에서 검토할 대상과 목적을 지정한다. 이름을 생략하면 목록을 읽고, 이름을 지정하면 기억을 읽거나 그 버전에 의견을 남긴다. 원문은 바뀌지 않는다.",
    scope: "memory", gate, input: reviewInput, strictInput: true,
    expose: { mcp: true, rest: [
      { method: "POST", paths: ["/api/ui/record/memory/review"], parse: req => checked(reviewInput, req.body) },
    ] },
    handler: async (input, user, ctx) => {
      await gate();
      const scope = await memoryScopeOf(user, ctx);
      if (!scope?.review || ctx?.readOnly) throw memoryDenied();
      const request = checked(reviewInput, input);
      assertNoContentSecrets(request);
      return reviewMemory(scope, request);
    },
  },
  {
    name: "agent_memory_feedback", title: "받은 의견과 답변",
    description: "자신의 독립 업무에서 리더가 남긴 의견을 확인하고 그 의견에 답한다. 답변으로 업무나 권한이 바뀌지 않는다.",
    scope: "memory", gate, input: feedbackInput, strictInput: true,
    expose: { mcp: true, rest: [
      { method: "POST", paths: ["/api/ui/record/memory/feedback"], parse: req => checked(feedbackInput, req.body) },
    ] },
    handler: async (input, user, ctx) => {
      await gate();
      const scope = await memoryScopeOf(user, ctx);
      if (!scope?.run || scope.personal) throw memoryDenied();
      const { reply, feedback_before_id } = checked(feedbackInput, input);
      if (reply && ctx?.readOnly) throw memoryDenied();
      if (reply) assertNoContentSecrets(reply);
      return memoryFeedback(scope, reply, feedback_before_id);
    },
  },
];

// 실행 도중 앱을 끈 경우에도 새 요청과 열려 있는 도구 목록에 같은 제한을 적용한다.
addToolGate(["agent_memory_feedback", "agent_memory_review"], agentRecordEnabled);
