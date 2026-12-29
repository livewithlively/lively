// 에이전트 지금 깨우기(#5827) — 사람이 「에이전트」 화면에서 에이전트를 지금 한 번 돌린다. 실행은 대화 · 정기 업무와 같은 길이다(#6667 agent-runtime startWork):
//  할 일 · 신원 · 도구 · 계정은 그 에이전트의 설정에서 읽는다. 누른 사람의 이름 · 동의 · 권한을 빌리지 않는다.
//  사람의 화면에서만(세션의 AI · 앱이 «사람이 깨웠다» 로 돌리지 못하게) · 그 에이전트의 책임자나 관리자만(남의 에이전트를 아무나 돌려 하루 상한을 쓰지 못하게).
//  누른 사람이 요청 관계 안이면(책임자 포함) 그 사람이 맡긴 쪽이다. 관계 밖 관리자가 누르면 그 에이전트 자신의 일로 돈다 — 그 관리자가 결과를 받지 않게. 결과는 책임자가 본다.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { agentRecordEnabled, AGENT_RECORD_APP_ID } from "../v6/record/enabled.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { itemsPool } from "../db/client.js";
import { getMember } from "../org/store/members.js";

/** 꺼진 워크스페이스에서는 입력을 읽기 전에 «없는 주소» 다(record.ts 의 기록 주소와 같다). */
async function requireAgentRecord(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}
/** 실행 코어의 거절 → 화면이 읽는 상태 코드. */
const STATUS: Readonly<Record<string, number>> = { account_unavailable: 409, policy_denied: 409, not_allowed: 403, limit: 429, policy_unavailable: 503, off: 503, bad_input: 400 };

const agentRunNow: Capability = {
  name: "agent_run_now",
  title: "에이전트 지금 깨우기",
  description: "사람이 「에이전트」 화면에서 에이전트를 지금 한 번 돌린다 — 리듬을 고르면 그 할 일을, 안 고르면 밀린 것부터. 그 에이전트의 책임자 · 관리자만. "
    + "실행은 그 에이전트의 신원 · 설정 · 지정한 실행 계정으로 돈다. 돌려주는 run.ref 를 run_get 에 주면 상태와 결과를 본다. 같은 리듬이 아직 돌고 있으면 새로 돌리지 않는다.",
  scope: "memory",
  mutates: true,
  strictInput: true,
  gate: requireAgentRecord,
  input: {
    agent: z.string().optional().describe("에이전트 key"),
    routine: z.string().optional().describe("리듬 key(생략 = 밀린 것부터)"),
  },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/run"], parse: (req) => ({ ...(req.body ?? {}), agent: req.params.agent }) }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireAgentRecord();
    if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, "지금 깨우기는 사람이 「에이전트」 화면에서 한다", { body: { code: "human_only" } });
    const key = typeof input.agent === "string" ? input.agent.trim() : "";
    if (!key) throw new HttpError(400, "agent(에이전트 key)가 필요합니다");
    const a = (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as { key: string; name: string; sponsor_member: string; app_id: string | null; requesters?: unknown } | undefined;
    if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`, { body: { code: "not_found" } });
    if (!isAdmin(user) && user.userId !== a.sponsor_member) throw new HttpError(403, `에이전트 '${key}' 는 책임자(${a.sponsor_member})나 관리자가 깨웁니다`, { body: { code: "not_sponsor" } });
    const routine = typeof input.routine === "string" && input.routine.trim() ? input.routine.trim() : null;
    const m = await getMember(user.userId), name = String((m?.use_nickname && m.nickname) || m?.display_name || user.userId);
    const mine = personMayRequest(effectiveRequesters(a.requesters ?? null, a.app_id ?? null, AGENT_RECORD_APP_ID), user.userId, await teamsOfMember(user.userId), a.sponsor_member);
    const { startAgentWork } = await import("../agent-runtime/work.js");
    const out = await startAgentWork(mine
      ? { agentKey: key, routine, trigger: "manual", member: { id: user.userId, name }, eventId: `wake:${randomUUID()}` }
      //  요청 관계 밖의 관리자가 깨운 것은 에이전트 자신의 일로 돈다. AI 계정은 누른 사람의 것부터 쓴다(#6745).
      : { agentKey: key, routine, trigger: "schedule", createdBy: null, asker: user.userId, text: `(관리자 ${name} 님이 화면에서 지금 깨웠다.)`, eventId: `wake:${randomUUID()}` });
    const run = (id: string, status: string): Record<string, unknown> => ({ id, ref: `conversation:${id}`, status, label: `${a.name} · ${routine ?? "지금 깨움"}` });
    if (out.status === "accepted") return { run: run(out.runId, "queued"), agent: key, routine };
    if (out.status === "busy") throw new HttpError(409, "같은 작업이 이미 실행 중입니다. 끝난 뒤 다시 실행해 주세요.", { body: { code: "busy", run: run(out.runId, "running") } });
    const code = out.status === "refused" ? out.code : "bad_state";
    throw new HttpError(STATUS[code] ?? 409, "message" in out ? out.message : "깨우지 못했습니다", { body: { code } });
  },
};

export const recordRunCapabilities: Capability[] = [agentRunNow];
