// 실행을 같은 말로 다루는 도구(#6667) — run_list · run_get · run_start · run_say · run_cancel. 어느 길로 맡겼든(메신저 대화 · 에이전트 · 앱 AI · 작업 컨테이너 · 노드 위탁 · 정기 업무 ·
//  세션) 번호 하나로 보고 멈춘다. 뜻 · 길마다의 갈래는 agent-runtime/runs. 여기는 그 사람의 자격으로 기존 기능을 부르는 배선이다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { itemsPool, q } from "../db/client.js";
import { inId, outId } from "../agent-runtime/plan.js";
import { cancelRun, fromConversation, getRun, listRuns, sayToRun, startRun, type RunInfo, type RunsDeps } from "../agent-runtime/runs.js";
import { requireAppTool, requireMcpTool } from "../apps/principal.js";
import { capAllowed, capDenialText } from "./cap-permission.js";
import { isAdmin } from "./principal.js";
import { parseBody } from "./parse-body.js";

const RUNTIME_STATE: Record<string, string> = { queued: "queued", starting: "queued", running: "running", resuming: "running", waiting: "waiting", done: "done", failed: "failed", cancelled: "cancelled" };

function depsFor(user: LivelyUser, ctx?: CapabilityCtx): RunsDeps {
  if (user.appId) throw new HttpError(403, "앱의 자격으로는 쓰지 않습니다 — 앱은 제 실행을 app_ai_runs · app_jobs 로 봅니다", { body: { code: "person_only" } });
  const me = user.userId, store = () => import("../agent-runtime/store.js");
  const sessions = async (): Promise<Array<Record<string, unknown>>> => {
    const [{ listSessions }, { gatewayDefersHere, nodeSessionsFor }] = await Promise.all([import("../terminal/terminal-sessions.js"), import("../node/registry.js")]);
    const all = [...(gatewayDefersHere() ? [] : await listSessions(user)), ...nodeSessionsFor(me)];
    return [...new Map(all.map((s) => [s.id, s])).values()].filter((s) => s.owned) as unknown as Array<Record<string, unknown>>;
  };
  const conversation = async (o: { open: boolean; limit: number; id?: number }): Promise<RunInfo[]> => (await (await store()).seenRuns(me, { admin: isAdmin(user), ...o })).map((r) => fromConversation({
    id: outId("r", r.id), state: RUNTIME_STATE[r.state] ?? "running", stopping: !!r.cancel_requested_at, title: r.work ? `${r.agent?.name ?? r.asked_agent ?? "에이전트"} · ${r.work.title}` : r.mine ? r.prompt.split("\n")[0]!.slice(0, 80) : null, agent: r.agent?.name ?? r.asked_agent, requester: r.requester_member, where: "메신저 대화",
    startedAt: r.started_at?.toISOString() ?? null, endedAt: r.ended_at?.toISOString() ?? null, note: r.error_message, ...(o.id && r.mine ? { result: r.result_text } : {}),
  }));
  return {
    async call(name, input) {
      const { registry, isReadOnlyBlocked } = await import("./index.js"), cap = registry.get(name)!;
      //  그 기능을 곧바로 부를 때와 같은 문을 지난다 — 도구 상한 · 실행 토큰 · 금지 배정. 건너뛰면 막아 둔 기능에 run_start · run_cancel 로 닿는다.
      const as = await (ctx?.source === "mcp" ? requireMcpTool : requireAppTool)(user, name, { args: input, writes: isReadOnlyBlocked(cap) });
      if (!capAllowed(as, cap)) throw new HttpError(403, capDenialText(as, cap, "mcp"));
      return cap.handler(input, as, ctx);
    },
    jobsOfRuns: async (ids) => new Set((await q(itemsPool, `SELECT j.id FROM org_agent_job j WHERE j.id = ANY($1::bigint[]) AND (j.run_segment IS NOT NULL OR EXISTS (SELECT 1 FROM org_app_ai_run r WHERE r.job_id = j.id))`, [ids])).map((r) => Number(r.id))),
    //  to_jsonb — agent_run 칸이 아직 없는 배포 중에도 읽힌다.
    coreRunsOf: async (ids) => (await q(itemsPool, `SELECT to_jsonb(r)->>'agent_run' AS id FROM org_app_ai_run r WHERE r.id = ANY($1::bigint[])`, [ids])).filter((r) => r.id).map((r) => outId("r", Number(r.id))),
    conversation: {
      list: conversation,
      get: async (id) => { const n = inId("r", id); return n === null ? null : (await conversation({ open: false, limit: 1, id: n }))[0] ?? null; },
      async cancel(id) { const r = await (await (await import("../agent-runtime/live.js")).agentRuntime()).cancelFor(id, me); if (r.status === "refused") throw new HttpError(403, r.message, { body: { code: r.code } }); },
    },
    session: {
      list: sessions,
      say: async (id, text) => { await (await import("../terminal/deliver-prompt.js")).deliverPromptForMember(id, me, text); },
      async interrupt(id) {
        const [{ interruptChat }, { interruptCodexChat }, { pressSessionKey }] = await Promise.all([import("../terminal/harness-io/claude-chat-runtime.js"), import("../terminal/harness-io/codex-chat-runtime.js"), import("../terminal/chat-routes.js")]);
        //  대화창이 쥔 세션은 그 자리에서 턴을 끊고, 터미널로 도는 세션은 Esc 를 누른다.
        if (!interruptChat(id) && !(await interruptCodexChat(id))) await pressSessionKey(id, me, "interrupt", { by: "run_cancel" });
      },
    },
    defaultAgent: async () => (await import("../agent-runtime/live.js")).defaultAgentKey(),
  };
}

const REF = z.string().min(3).max(200).describe("실행 번호 — run_list 가 준 «길:번호» 그대로(예 ai:12 · node:7 · conversation:r3 · session:box-…)");
const startInput = {
  to: z.string().max(200).describe("맡길 곳 — agent(워크스페이스의 기본 에이전트를 지금 깨운다) · agent:<key> · node(빈 노드) · node:<노드 id> · schedule:<정기 업무 id>(지금 한 번) · session:<세션 id>(그 세션에 말하기)"),
  prompt: z.string().max(100_000).optional().describe("할 일 — node · session 에만 준다. 에이전트는 깨어나 스스로 정하고, 정기 업무는 적어 둔 지시로 돈다"),
};
const sayInput = { ref: REF, text: z.string().min(1).max(100_000).describe("보낼 말") };
const refInput = { ref: REF };
const parseRefOf = (req: { params?: unknown }): Record<string, unknown> => ({ ref: String((req.params as Record<string, string> | undefined)?.ref ?? "") });

export const runsCapabilities: Capability[] = [{
  name: "run_list", title: "실행 목록",
  description: "어느 길로 맡겼든 지금 돌고 있는 일을 한 번에 본다 — 메신저 대화 · 에이전트 · 앱 AI · 작업 컨테이너 · 노드 위탁(정기 업무 포함) · 앱 뒷작업 · 내 세션. "
    + "{runs:[{ref, source, kind(agent · one_shot · server_work · session), state(queued · running · waiting · stopping · done · failed · cancelled · idle), title, requester, where, started_at, note, can{cancel, say}}], unavailable}. "
    + "can 이 true 가 아니면 못 하는 까닭이다. unavailable 은 권한이 없거나 꺼져 있어 보지 못한 길이다(없다는 뜻이 아니다). 수집 전용 실행은 collect_claude_run_get 으로 본다.",
  scope: null, mutates: false,
  input: { source: z.enum(["conversation", "ai", "job", "node", "app_job", "session"]).optional().describe("한 길만"), all: z.boolean().optional().describe("true 면 끝난 것 · 쉬는 세션까지"), limit: z.number().int().min(1).max(100).optional() },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/runs"], parse: (req) => { const s = (req.query ?? {}) as Record<string, string>; return { ...(s.source ? { source: s.source } : {}), all: s.all === "1", ...(s.limit ? { limit: Number(s.limit) } : {}) }; } }] },
  handler: async (i: any, user: LivelyUser, ctx) => listRuns({ source: i.source, open: i.all !== true, limit: i.limit ?? 20 }, depsFor(user, ctx)),
}, {
  name: "run_get", title: "실행 하나 보기",
  description: "실행 하나의 지금 상태와 결과(result — 볼 수 있는 사람에게만). state 가 delivered 였던 세션은 여기서 running · waiting · idle 로 보인다.",
  scope: null, mutates: false, input: refInput,
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/runs/:ref"], parse: parseRefOf }] },
  handler: async (i: any, user: LivelyUser, ctx) => getRun(i.ref, depsFor(user, ctx)),
}, {
  name: "run_start", title: "일 맡기기",
  description: "노드 · 정기 업무 · 내 세션 가운데 한 곳에 일을 맡기거나 에이전트를 깨운다(에이전트는 사람이 화면에서만 · 그 책임자나 관리자만). 돌아오는 것은 «받았다» 까지다 — state 가 queued · running · delivered 이고, 끝났는지는 run_get 으로 본다.",
  scope: null, mutates: true, input: startInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/runs"], parse: parseBody(startInput) }] },
  handler: async (i: any, user: LivelyUser, ctx) => startRun(i, depsFor(user, ctx)),
}, {
  name: "run_say", title: "도는 실행에 말 보태기",
  description: "도는 실행에 말을 보탠다. 지금은 내 세션만 받는다 — 그 밖의 길은 can.say 의 까닭을 그대로 돌려준다(메신저에서 맡긴 일은 그 대화에서 이어 말한다).",
  scope: null, mutates: true, input: sayInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/runs/:ref/say"], parse: (req) => ({ ...parseBody({ text: sayInput.text })(req), ...parseRefOf(req) }) }] },
  handler: async (i: any, user: LivelyUser, ctx) => sayToRun(i.ref, i.text, depsFor(user, ctx)),
}, {
  name: "run_cancel", title: "실행 멈추기",
  description: "도는 일을 멈춘다. 세션이면 지금 하던 턴만 끊는다(세션은 남는다). 곧바로 멈추지 않으면 state 가 stopping 이다 — 멈춘 뒤에 cancelled 가 된다.",
  scope: null, mutates: true, input: refInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/runs/:ref/cancel"], parse: parseRefOf }] },
  handler: async (i: any, user: LivelyUser, ctx) => cancelRun(i.ref, depsFor(user, ctx)),
}];
