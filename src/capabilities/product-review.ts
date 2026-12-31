// 과업과 지식의 검토를 구성원이 담당에게 맡긴다. 누가 무엇을 맡는지는 에이전트 화면의 업무와 호출 규칙이 정한다.
import { z } from "zod";
import type { LivelyUser } from "../context.js";
import type { Capability, CapabilityCtx } from "./types.js";
import type { Review } from "../agent-runtime/review-request.js";
import { HttpError, parseId } from "./rest-util.js";

interface Source {
  of: "과업" | "지식"; path: string; id: z.ZodRawShape;
  parse: (params: Record<string, string>) => Record<string, unknown>;
  /** 지금 볼 수 있는 것만 돌려준다. 없거나 볼 수 없으면 404다. */
  subject: (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => Promise<Review>;
}

const choice = {
  agent: z.string().min(1).max(64).optional().describe("맡길 담당. 맡을 수 있는 업무가 하나면 생략합니다."),
  duty: z.string().min(1).max(64).optional().describe("맡길 업무. 고른 담당이 맡을 수 있는 업무가 하나면 생략합니다."),
  cancel: z.boolean().optional().describe("true면 새로 맡기지 않고, 아직 끝나지 않은 내 요청을 취소합니다."),
};

function reviewTools(o: Source): Capability[] {
  const task = o.of === "과업";
  const find = async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    // 앱은 app_signal로, 에이전트는 자기 업무와 위탁으로 부른다. 이 길은 사람의 권한과 이름으로만 접수한다.
    if (!user.userId || user.appId || user.run) throw new HttpError(403, "검토는 구성원이 직접 맡깁니다.");
    return o.subject(input, user, ctx);
  };
  const status = async (member: string, review: Review) => {
    const { reviewersFor, lastReview } = await import("../agent-runtime/review-request.js");
    const [agents, latest] = await Promise.all([
      // 앱이나 에이전트 기능을 끈 웍스에는 맡길 담당이 없다.
      reviewersFor(member, review).catch((e) => { if (e instanceof HttpError && e.status === 403) return []; throw e; }),
      lastReview(member, review),
    ]);
    return { agents, latest };
  };
  return [{
    name: task ? "task_review_get_v6" : "knowledge_review_get", title: `${o.of} 검토를 맡길 담당과 요청 상태`, scope: "memory",
    description: `이 ${o.of}의 검토를 맡길 수 있는 담당과 업무(agents), 내가 마지막으로 맡긴 요청의 상태와 답(latest)을 봅니다.`,
    input: o.id,
    expose: { mcp: true, rest: [{ method: "GET", paths: [o.path], parse: (req) => o.parse(req.params as Record<string, string>) }] },
    handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => status(user.userId, await find(input, user, ctx)),
  }, {
    name: task ? "task_review_request_v6" : "knowledge_review_request", title: `${o.of} 검토 요청`, scope: "memory", mutates: true, strictInput: true,
    description: `이 ${o.of}의 검토를 연결된 담당에게 맡깁니다. 맡길 수 있는 담당은 ${task ? "task_review_get_v6" : "knowledge_review_get"}로 봅니다. 같은 업무에 맡긴 요청이 끝나지 않았으면 그 요청을 돌려줍니다. 답은 ${task ? "task_review_get_v6" : "knowledge_review_get"}의 latest에서 봅니다.`,
    input: { ...o.id, ...choice },
    expose: { mcp: true, rest: [{ method: "POST", paths: [o.path], parse: (req) => {
      const { agent, duty, cancel } = (req.body ?? {}) as Record<string, unknown>;
      const given = z.object(choice).strict().safeParse({ agent, duty, cancel });
      if (!given.success) throw new HttpError(400, "맡길 담당과 업무를 확인해 주세요.");
      return { ...o.parse(req.params as Record<string, string>), ...given.data };
    } }] },
    handler: async (input: Record<string, unknown> & { agent?: string; duty?: string; cancel?: boolean }, user: LivelyUser, ctx?: CapabilityCtx) => {
      const review = await find(input, user, ctx), { agent, duty, cancel } = input;
      const { cancelReview, requestReview } = await import("../agent-runtime/review-request.js");
      const { TriggerError } = await import("../agent-runtime/work-trigger.js");
      const receipt = await (cancel ? cancelReview : requestReview)(user.userId, review, { agent, duty })
        .catch((e) => { throw e instanceof TriggerError ? new HttpError(409, e.message) : e; });
      return { ...receipt, ...await status(user.userId, review) };
    },
  }];
}

export const taskReviewCapabilities = reviewTools({
  of: "과업", path: "/api/ui/v6/tasks/:id/review",
  id: { id: z.number().int().positive() },
  parse: (params) => ({ id: parseId(params.id) }),
  subject: async (input, user, ctx) => {
    const { taskForReview } = await import("../apps/task-results.js");
    const task = await taskForReview(Number(input.id), user, ctx?.viewer ?? user.userId);
    return { app: "projects", name: "task.review", fields: { task_id: Number(task.id) } };
  },
});

export const knowledgeReviewCapabilities = reviewTools({
  of: "지식", path: "/api/ui/knowledge/:name/review",
  id: { name: z.string().min(1).max(1024) },
  parse: (params) => ({ name: String(params.name ?? "") }),
  subject: async (input, user, ctx) => {
    const name = String(input.name);
    const { canSeeKnowledge } = await import("../v6/visibility.js");
    const { itemsPool } = await import("../db/client.js");
    const live = (await itemsPool.query("SELECT 1 FROM knowledge WHERE name=$1 AND lifecycle='active'", [name])).rowCount;
    if (!live || !await canSeeKnowledge(name, ctx?.viewer ?? user.userId)) throw new HttpError(404, `지식 '${name}' 없음`);
    return { app: "company-brain", name: "knowledge.review", fields: { knowledge_id: name } };
  },
});
