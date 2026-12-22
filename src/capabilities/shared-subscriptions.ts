// 공용 구독을 고르고 관리하는 창구(#6667) — 구현은 agent-runtime/shared-subscriptions. 여기는 누가 · 어느 표면에서 부를 수 있나만 본다.
//   · 관리자가 화면에서만. 세션의 AI 가 워크스페이스의 구독을 더하거나 빼지 못하게 — 에이전트의 실행 계정을 고르는 것과 같은 문(isHumanSurface)이다.
//   · 구성원에게는 목록을 주지 않는다(이름에 계정이 적혀 있을 수 있다).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import * as shared from "../agent-runtime/shared-subscriptions.js";

const BASE = "/api/ui/ai/shared-subscriptions";
type Req = { body?: unknown; params?: unknown; query?: unknown };
const merged = (req: Req): Record<string, unknown> => ({ ...((req.body ?? {}) as Record<string, unknown>), ...((req.params ?? {}) as Record<string, unknown>) });

async function requireAdmin(user: LivelyUser, ctx: CapabilityCtx | undefined): Promise<string> {
  if (!user?.userId || user.appId || user.appServer || !isAdmin(user)) throw new HttpError(403, "공용 구독은 관리자가 관리합니다", { body: { code: "admin_only" } });
  if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, "공용 구독은 사람이 화면에서 관리합니다", { body: { code: "human_only" } });
  return user.userId;
}

const id = z.string().max(40).optional().describe("공용 구독의 id(shared-claude-…)");
/** 바꾸는 것 하나 — 끝나면 새 목록을 돌려준다. */
const write = (name: string, title: string, description: string, path: string, input: Capability["input"], run: (i: Record<string, unknown>, actor: string) => Promise<unknown>): Capability => ({
  name, title, description: `${description} 관리자가 화면에서만 한다.`, scope: "admin", mutates: true, input, expose: { mcp: false, rest: [{ method: "POST", paths: [`${BASE}${path}`], parse: merged }] },
  handler: async (i: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => { const me = await requireAdmin(user, ctx); return { ok: true, ...((await run(i, me)) as Record<string, unknown> | undefined) }; },
});
const list = async (me: string): Promise<Record<string, unknown>> => ({ items: await shared.listSharedSubscriptions(me), ...(await shared.sharedSubscriptionUsers()) });

const view: Capability = {
  name: "shared_subscriptions", title: "공용 구독",
  description: "에이전트가 쓰는 공용 구독 목록 — 앞에서부터 쓰고, 한도가 차거나 로그인이 풀리면 다음 것을 쓴다. 관리자에게만 준다.",
  scope: "admin", mutates: false, input: {}, expose: { mcp: false, rest: [{ method: "GET", paths: [BASE], parse: () => ({}) }] },
  handler: async (_i: unknown, user: LivelyUser, ctx?: CapabilityCtx) => list(await requireAdmin(user, ctx)),
};
const loginState: Capability = {
  name: "shared_subscription_login_state", title: "공용 구독 로그인 상태",
  description: "지금 하는 공용 구독 로그인의 주소와 다음 단계. 로그인이 끝났으면 목록에 더한다. 관리자가 화면에서만 한다.",
  scope: "admin", mutates: false, input: { id }, expose: { mcp: false, rest: [{ method: "GET", paths: [`${BASE}/login/state`], parse: (req: Req) => ({ id: (req.query as Record<string, unknown> | undefined)?.id }) }] },
  handler: async (i: { id?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => shared.sharedLoginState(i.id, await requireAdmin(user, ctx)),
};

export const sharedSubscriptionCapabilities: Capability[] = [
  view, loginState,
  write("shared_subscription_link", "개인 구독을 팀용으로 승격", "본인이 연결한 자동 실행 구독을 팀 에이전트에 사용하도록 승인한다.", "/link",
    { source: z.enum(["claude", "codex"]), confirm: z.literal(true) },
    async (i, me) => { await shared.linkSharedSubscription(i.source, me, i.confirm); return list(me); }),
  write("shared_subscription_login_start", "공용 구독 로그인 시작", "공용 구독을 새로 더하거나 다시 로그인한다.", "/login/start", { id, restart: z.boolean().optional() }, (i) => shared.startSharedLogin(i.id, i.restart === true)),
  write("shared_subscription_login_paste", "공용 구독 로그인 코드", "로그인 뒤에 받은 코드를 넣는다.", "/login/paste", { id, code: z.string().max(600).optional() }, (i) => shared.pasteSharedLogin(i.id, i.code)),
  write("shared_subscription_login_cancel", "공용 구독 로그인 취소", "하던 로그인을 그만둔다.", "/login/cancel", { id }, (i, me) => shared.cancelSharedLogin(i.id, me)),
  write("shared_subscription_token", "공용 구독 토큰 넣기", "claude setup-token 이 준 토큰을 직접 넣는다(화면 로그인을 쓸 수 없는 서버).", "/token", { id, token: z.string().max(4000).optional() }, (i, me) => shared.putSharedToken(i.id, i.token, me)),
  write("shared_subscription_order", "공용 구독 순서", "쓰는 순서를 바꾼다.", "/order", { ids: z.array(z.string().max(40)).max(50).optional().describe("앞에서부터 쓸 차례") }, async (i, me) => { await shared.orderSharedSubscriptions(i.ids, me); return list(me); }),
  write("shared_subscription_rename", "공용 구독 이름", "이름을 붙인다.", "/rename", { id, name: z.string().max(200).optional() }, async (i, me) => { await shared.renameSharedSubscription(i.id, i.name, me); return list(me); }),
  write("shared_subscription_remove", "공용 구독 빼기", "목록에서 빼고 로그인을 지운다. 그 구독으로 도는 실행은 멈춘다.", "/remove", { id }, async (i, me) => { await shared.removeSharedSubscription(i.id, me); return list(me); }),
];
