// 다른 앱의 공개 기능 부르기(#6667) — app_call(부르기) · app_call_get(늦은 결과 보기) · app_functions(무엇이 열려 있나). 한 번만 부르기 · 기록은 agent-runtime/app-call.
//  앱 주체(앱 서버 · 앱 화면 · 앱 세션)만 부른다. 매니페스트 permissions.app_calls 에 적고 쓰는 사람이 동의해야 하며, 사람 없이 도는 앱 서버 자신으로는 부르지 못한다.
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import type { AppFunction } from "../agent-runtime/contract.js";
import { appFunction, appFunctions, currentWorkspaceId } from "../agent-runtime/ports.js";
import type { AppCaller } from "../agent-runtime/app-call.js";
import { APP_CALL_TOOLS, appCallGrant } from "../apps/manifest.js";
import { parseBody } from "./parse-body.js";

const core = () => import("../agent-runtime/app-call.js");
/** 앱 화면 · 앱 서버의 요청이 기다리는 시간 — 넘으면 «도는 중» 으로 답하고 결과는 app_call_get · notify_route 로 준다. */
const WAIT_MS = 20_000;

const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): HttpError => new HttpError(status, message, { body: { code, ...extra } });

/** 부른 앱과 사람 — 토큰의 것이다. 앱 서버 자신(사람 신원 없음)은 부르지 못한다: 누구의 동의로 하는 일인지 없다. */
async function callerOf(user: LivelyUser): Promise<AppCaller> {
  if (!user?.appId) throw refuse(403, "app_only", "앱의 자격으로만 부릅니다 — 앱 서버 · 앱 화면에서 부릅니다");
  const { parseAppServerUserId } = await import("../apps/app-server-id.js");
  if (!user.userId || parseAppServerUserId(user.userId)) throw refuse(403, "person_required", "사람의 신원 없이 앱 자신으로는 다른 앱의 기능을 부를 수 없습니다 — 요청한 사람의 신원을 실어 부릅니다");
  return { appId: user.appId, memberId: user.userId, workspaceId: currentWorkspaceId() };
}

/** 앱의 지금 판이 이 기능을 선언했고 이 사람이 그 이름 그대로 동의했나. 도구 글롭(app_*)으로 받은 동의는 세지 않는다 — 다른 앱에서 하는 일이라 이름을 보고 동의해야 한다. */
async function assertAllowed(user: LivelyUser, fn: AppFunction): Promise<void> {
  const { consentCoverage, consentUrlForPrincipal } = await import("../apps/app-consent-gap.js");
  const { CONSENT_REQUIRED } = await import("../apps/app-consent.js");
  const name = `${fn.appId}.${fn.capability}`, need = appCallGrant(name);
  const c = await consentCoverage(user.appId!, user.userId, user.appAddress ? { address: user.appAddress } : {});
  if (!c?.declared.tools.includes(need)) throw refuse(403, "not_declared", `이 앱은 '${name}' 을(를) 부른다고 선언하지 않았습니다 — 매니페스트 permissions.app_calls 에 적습니다`);
  if (c.grant.tools.includes(need)) return;
  const url = await consentUrlForPrincipal(user, user.appId!, c.variant).catch(() => null);
  throw refuse(403, CONSENT_REQUIRED, `'${name}' (${fn.title})을(를) 부르는 데 아직 동의하지 않았습니다 — 다시 동의(grant)하면 됩니다${url ? `. 동의할 곳: ${url}` : ""}`, url ? { consent_url: url } : {});
}

const callInput = {
  app_id: z.string().min(1).max(64).describe("부를 앱 id(예 messenger)"),
  capability: z.string().min(1).max(64).describe("그 앱의 공개 기능 이름(예 send)"),
  input: z.record(z.unknown()).optional().describe("그 기능의 입력 — 모양은 app_functions 의 input"),
  request_id: z.string().min(1).max(200).describe("이 부름의 번호 — 부름마다 새로 짓고, 다시 시도할 때만 같은 값"),
  notify_route: z.string().max(512).optional().describe("20초 안에 끝나지 않은 부름의 결과를 받을 내 앱 서버의 라우트(예 /api/hooks/sent) — 앱 백그라운드 작업으로 한 번 부른다"),
};
const appCall: Capability = {
  name: APP_CALL_TOOLS[0],
  title: "다른 앱의 공개 기능 부르기",
  description: "다른 앱이 열어 둔 기능 하나를 부른다(무엇이 있는지는 app_functions — 예: messenger 의 send = 메신저로 글 보내기). 매니페스트 permissions.app_calls 에 \"messenger.send\" 꼴로 적고, 쓰는 사람이 동의해야 한다. "
    + "부른 사람 · 앱은 라이블리가 붙인다. 같은 request_id 는 한 번만 부르고 같은 결과를 준다 — 답을 못 받아 다시 시도할 때는 같은 값을 쓴다. "
    + "{call_id, status, output, error} — status done · failed. 20초 안에 끝나지 않으면 running 이고, 결과는 app_call_get 으로 보거나 notify_route 로 받는다.",
  scope: null, mutates: true,
  input: callInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/app-calls"], parse: parseBody(callInput) }] },
  handler: async (raw: Record<string, unknown>, user: LivelyUser) => {
    const i = raw as { app_id: string; capability: string; input?: Record<string, unknown>; request_id: string; notify_route?: string };
    const who = await callerOf(user);
    if (i.notify_route !== undefined) {
      const bad = (await import("../apps/app-jobs-plan.js")).jobRouteError(i.notify_route);
      if (bad) throw refuse(400, "bad_input", `notify_route — ${bad}`);
    }
    const v = await (await core()).callApp(who, { appId: i.app_id, capability: i.capability, input: i.input ?? {}, requestId: i.request_id, notifyRoute: i.notify_route ?? null }, {
      find: appFunction, waitMs: WAIT_MS,
      shadowed: async (id) => { const [{ getApp }, { isBuiltinSource }] = await Promise.all([import("../org/store/apps.js"), import("../apps/store-ddl.js")]); const a = await getApp(id); return !!a && !isBuiltinSource(a.source); },
      assertAllowed: (fn) => assertAllowed(user, fn),
      notify: async (route, view) => { await (await import("../apps/app-jobs.js")).startAppJob({ route, body: { event: "app_call.finished", call: view }, label: `${view.appId}.${view.capability} 결과` }, user, { source: "app-call" }); },
    });
    return wire(v);
  },
};
const wire = (v: { callId: string; appId: string; capability: string; requestId: string; status: string; output: unknown; error: unknown }): Record<string, unknown> =>
  ({ call_id: v.callId, app_id: v.appId, capability: v.capability, request_id: v.requestId, status: v.status, output: v.output, error: v.error });

const appCallGet: Capability = {
  name: APP_CALL_TOOLS[1],
  title: "다른 앱을 부른 결과 보기",
  description: "app_call 이 running 으로 답한 부름의 지금 상태와 결과. 부른 앱에서 부른 사람만 본다.",
  scope: null, mutates: false,
  input: { call_id: z.string().max(32).describe("app_call 이 준 call_id") },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/app-calls/:id"], parse: (req) => ({ call_id: String((req.params as Record<string, string> | undefined)?.id ?? "") }) }] },
  handler: async (raw: Record<string, unknown>, user: LivelyUser) => wire(await (await core()).getAppCall(await callerOf(user), String(raw.call_id ?? ""))),
};

const appFunctionsList: Capability = {
  name: "app_functions",
  title: "앱이 부를 수 있는 다른 앱의 기능",
  description: "앱이 app_call 로 부를 수 있는 공개 기능의 목록 — 이름(app_id.capability) · 하는 일 · 입력 모양. 앱을 만들 때 읽고, 쓸 것을 매니페스트 permissions.app_calls 에 적는다.",
  scope: null, mutates: false,
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/app-functions"], parse: () => ({}) }] },
  handler: async () => ({ functions: appFunctions().map((f) => ({ name: `${f.appId}.${f.capability}`, app_id: f.appId, capability: f.capability, title: f.title, side_effect: f.sideEffect, input: f.input })) }),
};

export const appCallCapabilities: Capability[] = [appCall, appCallGet, appFunctionsList];
