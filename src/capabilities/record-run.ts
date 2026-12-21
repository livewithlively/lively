// 에이전트 지금 깨우기(#5827) — 사람이 「에이전트」 화면에서 에이전트를 지금 한 번 돌린다. 실행 자체는 ai-runs submitRun 의 에이전트 갈래(agent_key)다:
//  지시 · 손발 · 리듬은 그 에이전트의 설정(코어)에서 읽고, 사람 홈 없는 자리 · 워크스페이스 API 키 · 라이블리 MCP 만으로 돈다.
//  사람의 화면에서만(세션의 AI · 앱이 «사람이 깨웠다» 로 돌리지 못하게) · 그 에이전트의 책임자나 관리자만(남의 에이전트를 아무나 돌려 하루 상한을 쓰지 못하게).
//  ★ #5827 1단계 — 에이전트는 자기 신원(에이전트 구성원)으로 돈다. 누른 사람이 요청 관계 안(책임자 포함)이면 그 사람이 요청자(결과를 받는다)이고,
//   관계 밖 관리자가 누르면 요청자는 에이전트 구성원이다 — 그 관리자가 결과 · 단계를 받지 않게(격리 리뷰 R2 S3). 누른 사람은 실행의 이름표에 남는다.
//   앱 동의는 보지 않는다(작업 토큰이 앱 토큰이 아니다). 칸이 아직 없는 롤 창(구성원 없음)은 종전 갈래 — 책임자의 이름 · 책임자의 동의(아래).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { agentRecordEnabled, AGENT_RECORD_APP_ID } from "../v6/record/enabled.js";
import { runHostOf, consentOf, teamsOfMember } from "../v6/record/agent-run.js";
import { agentRunMember, agentMemberUser } from "../v6/record/agent-member.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { itemsPool } from "../db/client.js";
import { getMember } from "../org/store/members.js";
import { grantsField, effectiveScopes } from "../auth/permissions.js";

/** 꺼진 워크스페이스에서는 입력을 읽기 전에 «없는 주소» 다(record.ts 의 기록 주소와 같다). */
async function requireAgentRecord(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}

const agentRunNow: Capability = {
  name: "agent_run_now",
  title: "에이전트 지금 깨우기",
  description: "사람이 「에이전트」 화면에서 에이전트를 지금 한 번 돌린다 — 리듬을 고르면 그 할 일을, 안 고르면 밀린 것부터. 그 에이전트의 책임자 · 관리자만. "
    + "실행은 그 에이전트의 신원 · 설정(일하는 방식 · 손발)으로 사람 홈 없는 자리 · 그 에이전트에 지정한 실행 계정(지정이 없으면 워크스페이스 API 키)으로 돈다. 돌려주는 run 의 상태는 «행동» 의 실행 기록에 쌓인다.",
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
    //  requesters 는 롤 창에 칸이 없을 수 있어 행 전체로 읽는다.
    const a = (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as { key: string; sponsor_member: string; app_id: string | null; requesters?: unknown } | undefined;
    if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`, { body: { code: "not_found" } });
    if (!isAdmin(user) && user.userId !== a.sponsor_member) throw new HttpError(403, `에이전트 '${key}' 는 책임자(${a.sponsor_member})나 관리자가 깨웁니다`, { body: { code: "not_sponsor" } });
    const routine = typeof input.routine === "string" && input.routine.trim() ? input.routine.trim() : null;
    const prompt = routine ? "사람이 이 리듬을 지금 한 번 돌렸다. 이번 실행의 할 일을 한다." : "사람이 지금 깨웠다. 밀린 것부터 보고 지금 할 일 하나를 정해 한다.";
    const memberId = await agentRunMember(key);
    if (memberId) {
      const reqs = effectiveRequesters(a.requesters ?? null, a.app_id ?? null, AGENT_RECORD_APP_ID);
      const inRelation = personMayRequest(reqs, user.userId, await teamsOfMember(user.userId), a.sponsor_member);
      const runAs = inRelation ? user : await agentMemberUser(memberId);
      if (!runAs) throw new HttpError(409, `에이전트 '${key}' 의 구성원이 활성이 아닙니다 — 멈췄거나 물러난 에이전트는 깨우지 않습니다`, { body: { code: "bad_state" } });
      const [{ submitRun }, { liveAiRunDeps }] = await Promise.all([import("../ai-runs/service.js"), import("../ai-runs/live.js")]);
      const out = await submitRun({ app_id: AGENT_RECORD_APP_ID, agent_key: key, ...(routine ? { routine } : {}), prompt },
        runAs, { source: ctx?.source ?? "web", agentTrigger: "now", wokenBy: user.userId }, await liveAiRunDeps());
      return { run: { id: out.id, status: out.status, label: out.label ?? null }, agent: key, routine };
    }
    //  실행은 누른 사람 ∩ 그 앱의 동의로 돈다 — 동의가 없거나 예전 범위면 화면이 «동의하고 깨우기» 를 보이도록 같은 표지(consent_required)로 돌려준다
    //   (접수 쪽은 동의 없음과 예전 범위를 다른 말로 거절한다 — 화면이 하나로 다루게 여기서 먼저 본다).
    const host = runHostOf(a);
    const m = await getMember(a.sponsor_member);
    if (!m || m.state !== "active") throw new HttpError(409, `에이전트 '${key}' 의 책임자(${a.sponsor_member})가 활성 구성원이 아닙니다 — 책임자를 바꾼 뒤 깨웁니다`, { body: { code: "no_sponsor" } });
    const bySponsor = user.userId === a.sponsor_member;
    const consent = await consentOf(host, a.sponsor_member);
    if (consent !== "ok") {
      throw new HttpError(403, bySponsor
        ? (consent === "none" ? `앱 '${host}' 를 쓰겠다는 동의가 없어 깨우지 않았습니다 — 동의한 뒤 다시 깨웁니다` : `앱 '${host}' 의 동의가 예전 범위라 깨우지 않았습니다 — 다시 동의한 뒤 깨웁니다`)
        : `에이전트는 책임자(${a.sponsor_member})의 이름으로 돕니다 — 책임자가 앱 '${host}' 사용에 동의해야 깨울 수 있습니다`,
        { body: { code: bySponsor ? "consent_required" : "sponsor_consent_required", app_id: host, consent } });
    }
    const runAs: LivelyUser = { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] };
    const [{ submitRun }, { liveAiRunDeps }] = await Promise.all([import("../ai-runs/service.js"), import("../ai-runs/live.js")]);
    const out = await submitRun({ app_id: host, agent_key: key, ...(routine ? { routine } : {}), prompt },
      runAs, { source: ctx?.source ?? "web", agentTrigger: "now", wokenBy: user.userId }, await liveAiRunDeps());
    return { run: { id: out.id, status: out.status, label: out.label ?? null }, agent: key, routine };
  },
};

export const recordRunCapabilities: Capability[] = [agentRunNow];
