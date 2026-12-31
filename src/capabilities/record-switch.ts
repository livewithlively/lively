// 에이전트 기록 켜기/끄기(#5827) — 워크스페이스 스위치를 바꾸는 창구. 스위치의 뜻과 읽기 · 쓰기는 v6/record/enabled.ts.
//  REST 만 연다(세션의 도구 목록에는 싣지 않는다) — 워크스페이스 전체를 켜고 끄는 일이라 세션의 AI 가 도구 목록에서 보고 바꾸지 않게.
//  관리자만 바꾼다. 앱의 자격(자율 실행의 작업 토큰 포함)으로는 못 바꾼다 — 끄면 결정권의 강제(금지 도구 빼기)도 멈추므로, 강제를 받는 쪽이 스스로 끌 수 없어야 한다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { AGENT_RECORD_APP_ID, AGILE_APP_ID, agentRecordEnabled, agileEnabled, setAgentRecordEnabled, setAgileEnabled, setRecordSessionApply } from "../v6/record/enabled.js";
import { isHumanSurface } from "./record-identity.js";
import { logger } from "../log.js";

const actorOf = (u: LivelyUser): string => u?.userId || u?.email || "unknown";

type Meta = { tokenHashPrefix?: string | null; ip?: string | null };
type InstallResult = "installed" | "unchanged" | "failed";

/** 예전에 앱 등록부에서 꺼 둔 값이 남아 있으면 함께 켠다. 같은 이름의 웍스 앱은 그대로 둔다. */
async function enableBuiltin(id: string, actor: string, source: string, meta: Meta): Promise<boolean> {
  const { withAppInstallLock, getApp, setAppEnabled } = await import("../org/store/apps.js");
  const { isBuiltinSource } = await import("../apps/store-ddl.js");
  return withAppInstallLock(id, async () => {
    const app = await getApp(id);
    if (!app || app.enabled || !isBuiltinSource(app.source)) return false;
    await setAppEnabled(id, true, { actor, source, ...meta });
    return true;
  });
}
async function installBuiltin(id: string): Promise<InstallResult> {
  const { seedBuiltinApps, builtinInstallResult } = await import("../apps/seed.js");   // 부를 때 불러온다 — 등록부가 뜰 때 앱 설치 코어까지 끌어오지 않는다
  return builtinInstallResult(id, await seedBuiltinApps(undefined, undefined, { only: [AGENT_RECORD_APP_ID, AGILE_APP_ID] }));   // 「애자일」(#5975)은 그 앱을 쓰는 워크스페이스에만 깔린다(제 스위치)
}

/**
 * 스위치를 바꾸고, 켰으면 「에이전트」 앱의 빌트인 패키지를 지금 깐다. 못 깔아도 스위치는 켜진 채다 —
 *  화면은 앱 행 없이도 서고(web/v2/main.ts), 다음 부팅의 시딩이 다시 깐다. 누가 바꿀 수 있는가는 부르는 쪽이 본다:
 *  org_agent_record_set(관리자 · REST) · 팀 랜딩 온보딩 도구(#6584 — 계정 서버의 표시가 켜진 워크스페이스의 관리자).
 */
export async function switchAgentRecord(enabled: boolean, actor: string, source: string, meta: Meta,
  //  기본 에이전트를 지금 세우지 않는다 — 팀 온보딩은 바로 다음 걸음에서 자기 설정(바깥 사람 요청)으로 그 에이전트를 만든다. 다른 곳은 비워 둔다.
  o: { withoutDefaultAgent?: boolean } = {}): Promise<{ enabled: boolean; changed: boolean; app: InstallResult | null }> {
  const out = await setAgentRecordEnabled(enabled, actor, source, meta);
  let app: InstallResult | null = null;
  if (out.enabled) {
    if (await enableBuiltin(AGENT_RECORD_APP_ID, actor, source, meta)) out.changed = true;
    app = await installBuiltin(AGENT_RECORD_APP_ID).catch((err: unknown) => {
      logger.warn({ err }, "에이전트 앱 패키지 설치 실패(스위치는 켜졌다 — 다음 부팅의 시딩이 다시 깐다)"); return "failed" as const; });
  }
  //  (#6666) 켠 워크스페이스에는 기본 에이전트가 하나 있다. 지금 세우지 못해도 스위치는 켜진 채다 — 정비(sessions/outbox-request-sweep «default-agent»)가 다시 세운다.
  if (out.enabled && !o.withoutDefaultAgent) {
    const { ensureDefaultAgent } = await import("../v6/record/default-agent.js");
    await ensureDefaultAgent({ sponsor: actor }).catch((err: unknown) => logger.warn({ err: String(err) }, "기본 에이전트를 세우지 못했다(스위치는 켜졌다 — 정비가 다시 세운다)"));
  }
  return { ...out, app };
}

const agentRecordSet: Capability = {
  name: "org_agent_record_set",
  title: "에이전트 켜기/끄기",
  description: "이 워크스페이스에서 에이전트(기본 에이전트 리브, 목적 · 결정 · 믿음의 기록과 도구, 담당 화면)를 켜거나 끈다. 기본은 켜짐. agile 을 주면 「애자일」 앱(계획 · 스크럼 · 회고)을 쓸지도 정한다(기본은 켜짐) — agile 만 주면 에이전트는 그대로 둔다. 켜면 세션의 도구 목록에 기록 도구가 실리고(새로 붙는 세션부터) "
    + "/api/ui/record/* 와 담당 화면이 열린다. 끄면 기록은 그대로 남고 길만 닫힌다 — 끈 동안에는 결정권의 강제(금지 도구 빼기)도 멈춘다. 세션 목록 · 이력 · 지난 세션 · 자동화는 끈 동안에도 열린다. "
    + "관리자만 · 앱의 자격으로는 못 바꾼다. 지금 값은 GET /api/ui/me 의 agent_record.",
  scope: "admin",
  mutates: true,
  input: { enabled: z.boolean().optional().describe("true = 켠다 · false = 끈다(기록은 남는다) · agile 만 바꿀 때에는 생략"), agile: z.boolean().optional().describe("「애자일」 앱을 쓸지 — 생략하면 그대로") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/agent-record"], parse: (req) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (user?.appId) throw new HttpError(403, "앱의 자격으로는 에이전트 기록을 켜거나 끌 수 없습니다 — 관리자가 바꿉니다");
    const { enabled, agile } = input ?? {};
    const flag = (v: unknown): v is boolean | undefined => v === undefined || typeof v === "boolean";
    if (!flag(enabled) || !flag(agile) || (enabled === undefined && agile === undefined)) throw new HttpError(400, "enabled · agile 은 true · false 형식이어야 합니다");
    const by = [actorOf(user), ctx?.source ?? "web", { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null }] as const;
    let changed = false;
    if (agile !== undefined) {   // 앱을 깔기 전에 정한다 — 아래 시딩이 이 값을 본다
      changed = (await setAgileEnabled(agile, ...by)).changed;
      if (agile && await enableBuiltin(AGILE_APP_ID, ...by)) changed = true;
    }
    if (enabled !== undefined) return switchAgentRecord(enabled, ...by);
    const app = agile && await agileEnabled() ? await installBuiltin(AGILE_APP_ID).catch((err: unknown) => {
      logger.warn({ err }, "애자일 앱 패키지 설치 실패(다음 부팅의 시딩이 다시 깐다)"); return "failed" as const; }) : null;
    return { enabled: await agentRecordEnabled(), agile: await agileEnabled(), changed, app };
  },
};

/**
 * (#6107) 관리자 세션의 바로 확정 켜기/끄기 — 켜면 관리자가 대화 세션에서 «바로 확정»(apply)으로 낸 변경안이 판정함을 거치지 않고 반영된다.
 *  사람이 화면에서만 바꾼다: 세션의 도구 목록에 싣지 않고(mcp: false), REST 도 사람의 화면(isHumanSurface)에서 온 요청만 받는다 —
 *  AI 가 이 스위치를 스스로 켜고 자기 변경을 스스로 확정하는 길이 생기지 않게. 앱의 자격으로도 못 바꾼다.
 */
const sessionApplySet: Capability = {
  name: "org_record_session_apply_set",
  title: "관리자 세션의 바로 확정 켜기/끄기",
  description: "켜면 관리자가 대화 세션에서 «바로 확정»(apply:true)으로 낸 변경안(에이전트 · 목적 · 지표 · 결정권 …)이 승인 요청을 거치지 않고 바로 반영된다 — 기록에는 «관리자가 대화 세션에서 바로 확정» 이 남는다. "
    + "에이전트의 실행 · 에이전트로 일하는 세션이 낸 변경은 이 스위치와 상관없이 판정을 받는다. 기본 꺼짐. 관리자가 화면(「에이전트 ▸ 승인 요청」)에서만 바꾼다 — 세션 · 앱의 자격으로는 못 바꾼다. 지금 값은 GET /api/ui/me 의 record_session_apply.",
  scope: "admin",
  mutates: true,
  input: { enabled: z.boolean().describe("true = 켠다 · false = 끈다") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/record-session-apply"], parse: (req) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (user?.appId) throw new HttpError(403, "앱의 자격으로는 바꿀 수 없습니다 — 관리자가 화면에서 바꿉니다");
    if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, "관리자 세션의 바로 확정은 사람이 화면(「에이전트 ▸ 승인 요청」)에서 켜고 끕니다", { body: { code: "human_only" } });
    if (typeof input?.enabled !== "boolean") throw new HttpError(400, "enabled 는 true · false 형식이어야 합니다");
    return setRecordSessionApply(input.enabled, actorOf(user), ctx?.source ?? "web", { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null });
  },
};

export const recordSwitchCapabilities: Capability[] = [agentRecordSet, sessionApplySet];
