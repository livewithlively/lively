// AI 계정을 보고 고치는 창구(#6745) — 구현은 ai-accounts/manage(목록 · 차례 · 승격)와 agent-runtime/account(할당). 여기는 누가 · 어느 표면에서 부를 수 있나만 본다.
//   · 사람이 화면에서만. 승격과 할당은 누르는 순간이 계정 주인의 동의라, 세션의 AI 가 대신 누르지 못하게 한다(isHumanSurface).
//   · 구성원에게는 워크스페이스 계정의 이름과 AI 만 준다. 상태는 화면에서 가리지 않고 아예 보내지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isHumanSurface } from "./record-identity.js";
import * as manage from "../ai-accounts/manage.js";
import { missingTable } from "../ai-accounts/store.js";

const BASE = "/api/ui/ai/accounts";
type Req = { body?: unknown; params?: unknown };
const merged = (req: Req): Record<string, unknown> => ({ ...((req.body ?? {}) as Record<string, unknown>), ...((req.params ?? {}) as Record<string, unknown>) });

async function requireSelf(user: LivelyUser, ctx: CapabilityCtx | undefined): Promise<string> {
  if (!user?.userId || user.appId || user.appServer || !(await isHumanSurface(user, ctx))) throw new HttpError(403, "AI 계정은 사람이 화면에서 관리합니다", { body: { code: "human_only" } });
  return user.userId;
}
/** 배포 중이라 표가 아직 없다 — 새 판이 먼저 뜨고 표가 뒤에 생긴다. 읽기는 «적힌 것이 없다» 로 되지만 쓰기는 기다려야 한다. */
const notYet = (e: unknown): never => { throw missingTable(e) ? new HttpError(503, "아직 준비하고 있어요. 잠시 뒤 다시 해 주세요", { body: { code: "not_ready" } }) : e; };
const id = z.string().max(260).describe("계정의 id — 목록이 준 값 그대로");
/** 바꾸는 것 하나 — 끝나면 새 목록을 돌려준다. */
const write = (name: string, title: string, description: string, path: string, input: Capability["input"], run: (i: Record<string, unknown>, me: string) => Promise<unknown>): Capability => ({
  name, title, description: `${description} 사람이 화면에서만 한다.`, scope: "memory", mutates: true, input, expose: { mcp: false, rest: [{ method: "POST", paths: [`${BASE}${path}`], parse: merged }] },
  handler: async (i: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => { const me = await requireSelf(user, ctx); await run(i, me).catch(notYet); return manage.accountsView(me); },
});
/** 할당 · 해제는 실행 코어의 창구를 지난다 — 그 에이전트가 있는지, 해제할 자격이 있는지를 거기서 본다. */
async function assign(agent: unknown, account: unknown, me: string, on: boolean): Promise<void> {
  const { agentAccounts } = await import("../v6/record/agent-account.js"), port = agentAccounts(), key = typeof agent === "string" ? agent.trim() : "";
  if (!port) throw new HttpError(409, "이 판에서는 에이전트에 계정을 할당할 수 없습니다", { body: { code: "not_connected" } });
  if (!key) throw new HttpError(400, "에이전트를 고르세요");
  const a = manage.parseAccountId(account);
  await (on ? port.assign(key, a, me) : port.unassign(key, a, me));
}

const view: Capability = {
  name: "ai_accounts", title: "AI 계정",
  description: "내 AI 계정과 워크스페이스 AI 계정의 목록 — 위에서부터 쓰고, 한도가 차거나 로그인이 풀리면 다음 것을 쓴다. 사람이 화면에서만 본다.",
  scope: "memory", mutates: false, input: {}, expose: { mcp: false, rest: [{ method: "GET", paths: [BASE], parse: () => ({}) }] },
  handler: async (_i: unknown, user: LivelyUser, ctx?: CapabilityCtx) => manage.accountsView(await requireSelf(user, ctx)),
};
export const aiAccountCapabilities: Capability[] = [
  view,
  write("ai_account_order", "AI 계정 순서", "내 계정(mine)이나 워크스페이스 계정(workspace — 관리자)을 쓰는 순서를 바꾼다.", "/order", { list: z.enum(["mine", "workspace"]), ids: z.array(id).max(60).describe("앞에서부터 쓸 차례") },
    (i, me) => (i.list === "workspace" ? manage.reorderWorkspace(me, i.ids) : manage.reorderMine(me, i.ids))),
  write("ai_account_rename", "AI 계정 이름", "계정에 이름을 붙인다.", "/rename", { id, name: z.string().max(200).optional() }, (i, me) => manage.renameAccount(me, i.id, i.name)),
  write("ai_account_share", "워크스페이스 계정으로 승격", "내 계정을 워크스페이스의 모든 에이전트가 쓰게 한다. 주인만 한다.", "/share", { id }, (i, me) => manage.shareAccount(me, i.id)),
  write("ai_account_unshare", "워크스페이스 계정에서 빼기", "워크스페이스 계정 목록에서 뺀다. 주인이나 관리자가 한다. 그 계정으로 돌던 다른 사람의 일은 멈춘다.", "/unshare", { id }, (i, me) => manage.unshareAccount(me, i.id)),
  write("ai_account_assign", "에이전트에 할당", "내 계정을 한 에이전트의 일에 쓰게 한다. 누르는 순간이 동의다. 주인만 한다.", "/assign", { id, agent: z.string().max(40).describe("에이전트 key") }, (i, me) => assign(i.agent, i.id, me, true)),
  write("ai_account_unassign", "할당 해제", "에이전트에 할당한 계정을 거둔다. 주인이나 그 에이전트의 책임자 · 관리자가 한다. 그 계정으로 돌던 일은 멈춘다.", "/unassign", { id, agent: z.string().max(40).describe("에이전트 key") }, (i, me) => assign(i.agent, i.id, me, false)),
];
