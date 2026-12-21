// 에이전트의 권한 요청 · 판정 · 거두기와 실행 계정(#6666) — 구현은 v6/record(access · policy · agent-account). 여기는 누가 · 어느 표면에서 부를 수 있나만 본다.
//   · access_request            도는 에이전트만(실행 토큰). 사람의 세션 도구 목록에는 싣지 않는다(boot/mcp-transport).
//   · 판정 · 동의 · 계정 지정       사람이 화면에서만. 세션의 AI 가 자기 요청을 스스로 허락하거나 주인 대신 동의하지 못하게 — 기존 판정함과 같은 문(isHumanSurface)이다.
//   · 거두기                    화면에서도, 본인의 세션에서도 된다(권한이 줄기만 한다). 앱 · 에이전트의 토큰은 아니다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { itemsPool } from "../db/client.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { ACCESS_TOOL, josa, REASON_MAX } from "../v6/record/access-spec.js";
import { decideFromInbox, grantsFor, pendingFor, revokeGrant } from "../v6/record/access.js";
import { requestAccess } from "../v6/record/policy.js";
import { agentAccounts, executionAvailability } from "../v6/record/agent-account.js";
import { hasPersonalUse, setPersonalUse } from "../v6/record/run-store.js";
import { agentAssets } from "../v6/record/run-assets.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import type { AccountRef, AccountUse, AgentAccountView, ApprovalChoice } from "../agent-runtime/contract.js";

async function requireOn(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}
async function requireHuman(user: LivelyUser, ctx: CapabilityCtx | undefined, what: string): Promise<string> {
  if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, `${what}${josa(what, "은", "는")} 사람이 화면에서 합니다`, { body: { code: "human_only" } });
  return user.userId;
}
/** 사람 본인의 요청인가 — 앱 · 에이전트의 작업 토큰이 아니면 된다(세션 포함). */
function requirePerson(user: LivelyUser): string {
  if (!user?.userId || user.appId || user.appServer || user.toolCeiling != null || user.oauthClientId) throw new HttpError(403, "사람 본인의 요청만 받습니다", { body: { code: "person_only" } });
  return user.userId;
}
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
async function agentRow(key: string): Promise<{ id: number; key: string; name: string; sponsor: string }> {
  const a = (await itemsPool.query(`SELECT id, key, name, sponsor_member FROM agent WHERE key = $1`, [key])).rows[0] as { id: string; key: string; name: string; sponsor_member: string } | undefined;
  if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`);
  return { id: Number(a.id), key: a.key, name: a.name, sponsor: a.sponsor_member };
}
const body = (req: { body?: unknown; params?: unknown }): Record<string, unknown> => ({ ...((req.body ?? {}) as Record<string, unknown>), ...((req.params ?? {}) as Record<string, unknown>) });

const accessRequest: Capability = {
  name: ACCESS_TOOL,
  title: "모자란 권한 청하기",
  description: "도는 에이전트가 부탁받은 일에 꼭 필요한데 지금 권한으로는 안 되는 것 하나를 청한다. 먼저 지금 가진 도구와 권한으로 할 방법을 찾고, 편하거나 빠르다는 이유로는 부르지 않는다. "
    + "capability 는 도구 이름(예 project_get_v6 프로젝트 하나와 그 태스크 · project_list_v6 프로젝트 목록 · task_detail_v6 · source_get) · google_calendar_events 처럼 부탁한 사람이 연결한 앱을 그 사람의 계정으로 읽는 도구 · 'publish'(그 사람의 자료로 만든 답을 이 자리에 보이기). "
    + "이름을 모르면 하려는 일을 한두 낱말로 적는다(예 «프로젝트 조회») — effect 가 ask_again 이면 아무에게도 묻지 않은 것이니, 함께 온 이름 가운데 맞는 것으로 다시 청한다. "
    + "resource 는 자료 하나(knowledge:<이름> · source:<번호> · project:<번호>)나 바깥 자리(bridge:<다리>/<채널>) — 도구 자체를 청하면 비운다. 누가 정할지는 서버가 고른다. "
    + "결과의 effect 가 allow 면 이미 쓸 수 있는 것이니 바로 하고(목록에 이름만 있으면 도구 찾기로 불러온다), deny 면 다시 묻지 말고 다른 방법을 찾고, approval_required 면 여기서 턴을 마친다 — 사람에게는 승인 글이 이미 갔고, 이 턴에 더 쓴 글은 가지 않는다. 허락이나 거절이 같은 일의 다음 말로 오면 그때 지금까지 된 것까지 담아 답한다.",
  scope: "memory",
  meta: { "anthropic/alwaysLoad": true },   // 도구가 많아 이름만 싣는 실행에서도 처음부터 보인다 — 못 찾으면 권한을 청하지 못한다
  input: {
    capability: z.string().max(80).optional().describe("청하는 도구 이름 · 'publish' · 이름을 모르면 하려는 일(예 «프로젝트 조회») · 비우면 청할 수 있는 도구 전부를 돌려준다"),
    resource: z.string().max(220).optional().describe("자료나 자리 하나. 도구 자체를 청하면 비운다"),
    reason: z.string().max(REASON_MAX).optional().describe("왜 필요한가 한 문장 — 정하는 사람에게 그대로 보인다"),
    show_to: z.enum(["here", "requester"]).optional().describe("답을 누가 보나 — here(이 자리 · 기본) · requester(부탁한 본인만)"),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/record/access/request"], parse: body }] },
  handler: async (input: { capability?: unknown; resource?: unknown; reason?: unknown; show_to?: unknown }, user: LivelyUser) => {
    await requireOn();
    if (!user.run || user.run.grant) throw new HttpError(403, "도는 에이전트의 실행에서만 부릅니다", { body: { code: "run_only" } });
    const out = await requestAccess(user.run.run, { capability: str(input.capability), resource: str(input.resource), reason: str(input.reason), showTo: input.show_to === "requester" ? "requester" : "here" });
    if (out.effect !== "approval_required") return out;
    return { effect: out.effect, approval_id: out.approvalId, asked: out.title, seen_by: out.audienceText, decided_by: out.approvers.map((a) => a.displayName || a.memberId), expires_at: out.expiresAt,
      note: "승인 글을 보냈다. 여기서 이 턴을 마친다 — 답은 같은 일의 다음 말로 온다. 이 턴에 더 쓴 글은 사람에게 가지 않으니, 지금까지 된 것은 그때 함께 답한다. 같은 것을 다시 청하지 않는다" };
  },
};

const accessView: Capability = {
  name: "agent_access",
  title: "권한 요청과 허용 보기",
  description: "내가 정할 권한 요청(pending)과 내가 거둘 수 있는 허용(grants — 빌려준 본인 · 허용한 사람 · 그 에이전트의 책임자 · 관리자)을 돌려준다. agent 를 주면 그 에이전트의 것만.",
  scope: "memory", mutates: false,
  input: { agent: z.string().max(40).optional().describe("에이전트 key") },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/access"], parse: (req) => ({ agent: req.query?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser) => {
    await requireOn();
    const me = requirePerson(user), agent = str(input.agent) || null;
    const [pending, grants] = await Promise.all([pendingFor(me), grantsFor(me, agent)]);
    return { pending: agent ? pending.filter((p) => p.agent.key === agent) : pending, grants };
  },
};

const CHOICES: ReadonlySet<string> = new Set(["once", "conversation", "always", "deny"]);
const DECIDE_STATUS: Readonly<Record<string, number>> = { not_allowed: 403, already: 409, expired: 409 };
const accessDecide: Capability = {
  name: "agent_access_decide",
  title: "권한 요청 정하기",
  description: "에이전트의 권한 요청 하나를 정한다 — once(이번만) · conversation(이 대화에서) · always(계속 허용 — 그 에이전트의 설정이 바뀐다) · deny(거절). 사람이 화면에서만 한다. 누른 순간의 자격을 다시 본다.",
  scope: "memory", mutates: true,
  input: { approval_id: z.string().max(40).optional().describe("요청 번호"), choice: z.string().max(20).optional().describe("once · conversation · always · deny") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/access/decide"], parse: body }] },
  handler: async (input: { approval_id?: unknown; choice?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const me = await requireHuman(user, ctx, "권한 요청을 정하는 것");
    if (!CHOICES.has(str(input.choice))) throw new HttpError(400, "choice 는 once · conversation · always · deny 가운데 하나입니다");
    const out = await decideFromInbox(str(input.approval_id), me, str(input.choice) as ApprovalChoice);
    if ("message" in out) throw new HttpError(DECIDE_STATUS[out.status] ?? 409, out.message, { body: { code: out.status } });
    return out;
  },
};
const accessRevoke: Capability = {
  name: "agent_access_revoke",
  title: "허용 거두기",
  description: "에이전트에게 준 허용 하나를 거둔다 — 다음 도구 호출부터 막힌다. 빌려준 본인 · 허용한 사람 · 그 에이전트의 책임자 · 관리자가 한다.",
  scope: "memory", mutates: true,
  input: { grant_id: z.string().max(40).optional().describe("허용 번호") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/access/revoke"], parse: body }] },
  handler: async (input: { grant_id?: unknown }, user: LivelyUser) => {
    await requireOn();
    const out = await revokeGrant(str(input.grant_id), requirePerson(user));
    if (out === "not_found") throw new HttpError(404, "그 허용이 없습니다");
    return { status: out };
  },
};

const personalUse: Capability = {
  name: "agent_personal_use",
  title: "내 권한으로 일하게 했나",
  description: "이 에이전트가 나와의 1:1 대화에서 내 권한으로 자료를 읽어도 된다고 켜 두었는지 돌려준다(본인 것만).",
  scope: "memory", mutates: false,
  input: { agent: z.string().max(40).optional().describe("에이전트 key") },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/agents/:agent/personal-use"], parse: (req) => ({ agent: req.params?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser) => {
    await requireOn();
    const a = await agentRow(str(input.agent));
    return { agent: a.key, on: await hasPersonalUse(a.id, requirePerson(user)) };
  },
};
const personalUseSet: Capability = {
  name: "agent_personal_use_set",
  title: "내 권한으로 일하게 하기",
  description: "이 에이전트가 나와의 1:1 대화에서 내 권한으로 자료를 읽게 할지 본인이 정한다. 끄면 도는 실행의 다음 도구 호출부터 막힌다. 켜는 것은 사람이 화면에서만 한다.",
  scope: "memory", mutates: true,
  input: { agent: z.string().max(40).optional().describe("에이전트 key"), on: z.boolean().optional().describe("true = 켠다 · false = 끈다") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/personal-use"], parse: body }] },
  handler: async (input: { agent?: unknown; on?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    if (typeof input.on !== "boolean") throw new HttpError(400, "on 은 true · false 형식이어야 합니다");
    const me = input.on ? await requireHuman(user, ctx, "내 권한을 쓰게 하는 것") : requirePerson(user);
    const a = await agentRow(str(input.agent));
    return { agent: a.key, on: input.on, changed: await setPersonalUse(a.id, me, input.on) };
  },
};

const assets: Capability = {
  name: "agent_assets",
  title: "에이전트가 받는 자산",
  description: "이 에이전트의 세션 · 실행에 실리는 시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅과, 받을 수 있지만 지금은 꺼진 것을 돌려준다(본문은 빼고). 배정은 org_harness_rule_set 으로 바꾼다.",
  scope: "memory", mutates: false,
  input: { agent: z.string().max(40).optional().describe("에이전트 key") },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/agents/:agent/assets"], parse: (req) => ({ agent: req.params?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser) => {
    await requireOn();
    requirePerson(user);
    const a = await agentRow(str(input.agent));
    return { agent: a.key, ...(await agentAssets({ key: a.key, isDefault: (await readDefaultAgent())?.id === a.id })) };
  },
};

// ── 실행 계정 ──────────────────────────────────────────────────────────────────────────────
const USES: ReadonlySet<string> = new Set(["own_requests", "own_schedules"]);
const usesOf = (v: unknown): AccountUse[] => {
  if (!Array.isArray(v) || v.some((x) => !USES.has(String(x)))) throw new HttpError(400, "uses 는 own_requests · own_schedules 의 목록입니다");
  return [...new Set(v.map(String))] as AccountUse[];
};
const providerOf = (v: unknown): "anthropic" | "openai" => (v === "openai" ? "openai" : "anthropic");
function accountOf(v: unknown): AccountRef {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  if (o.kind === "workspace_key" || o.kind === "shared") return { kind: o.kind, provider: providerOf(o.provider) };
  if ((o.kind === "service_seat" || o.kind === "member") && str(o.memberId)) return { kind: o.kind, provider: providerOf(o.provider), memberId: str(o.memberId) };
  throw new HttpError(400, "account 는 { kind: 'workspace_key' | 'shared' } · { kind: 'service_seat' | 'member', memberId } 형식이어야 합니다");
}
const port = (): NonNullable<ReturnType<typeof agentAccounts>> => {
  const p = agentAccounts();
  if (!p) throw new HttpError(409, "이 판에서는 실행 계정을 고를 수 없습니다. 에이전트는 워크스페이스 API 키로 돕니다", { body: { code: "not_connected" } });
  return p;
};
const ownerOf = (v: AgentAccountView): string | null => ("memberId" in v.account ? v.account.memberId : null);

const account: Capability = {
  name: "agent_account",
  title: "에이전트의 실행 계정",
  description: "이 에이전트를 돌리는 모델 계정과 지금 쓸 수 있는지를 돌려준다. 누구의 계정인지 · 고를 수 있는 계정은 책임자 · 관리자 · 그 계정의 주인에게만 싣는다. 계정 주인은 비용을 내는 사람일 뿐이고 책임자 · 권한과는 상관없다.",
  scope: "memory", mutates: false,
  input: { agent: z.string().max(40).optional().describe("에이전트 key") },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/agents/:agent/account"], parse: (req) => ({ agent: req.params?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser) => {
    await requireOn();
    const me = requirePerson(user), a = await agentRow(str(input.agent));
    const availability = await executionAvailability(a.key);
    const p = agentAccounts();
    if (!p) return { agent: a.key, availability, can_choose: false, connected: false };
    const view = await p.view(a.key), owner = ownerOf(view), chooser = isAdmin(user) || a.sponsor === me;
    if (!chooser && owner !== me) return { agent: a.key, availability, can_choose: false, connected: true };
    return { agent: a.key, availability, can_choose: chooser, connected: true, mine: owner === me, view, choices: chooser ? await p.choices(a.key, me) : [] };
  },
};
const accountSet: Capability = {
  name: "agent_account_set",
  title: "에이전트의 실행 계정 고르기",
  description: "이 에이전트를 돌릴 모델 계정을 책임자 · 관리자가 고른다. 남의 개인 계정은 주인이 허락해야 돈다. 쓸 수 없는 계정이면 멈추고 알린다 — 다른 계정으로 넘어가지 않는다. 공용 구독(shared)은 관리자가 등록한 구독들을 순서대로 쓰고, 막히면 그 안에서만 다음 것으로 넘어간다. 사람이 화면에서만 한다.",
  scope: "memory", mutates: true,
  input: {
    agent: z.string().max(40).optional().describe("에이전트 key"), account: z.object({}).passthrough().optional().describe("{kind:'workspace_key'|'shared'} | {kind:'service_seat'|'member', memberId} · provider"),
    expected_version: z.number().int().optional().describe("보던 판"), uses: z.array(z.string()).optional().describe("본인 계정을 고를 때 함께 허락하는 쓰임 — own_requests · own_schedules"),
  },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/account"], parse: body }] },
  handler: async (input: { agent?: unknown; account?: unknown; expected_version?: unknown; uses?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const me = await requireHuman(user, ctx, "실행 계정을 고르는 것"), a = await agentRow(str(input.agent));
    if (!isAdmin(user) && a.sponsor !== me) throw new HttpError(403, "실행 계정은 이 에이전트의 책임자나 관리자가 고릅니다");
    const ref = accountOf(input.account);
    const uses = input.uses === undefined ? undefined : usesOf(input.uses);
    //  허락은 주인만 한다 — 남의 계정을 고르면서 주인의 허락을 함께 적어 보낼 수 없다.
    if (uses?.length && !(ref.kind === "member" && ref.memberId === me)) throw new HttpError(403, "계정의 허락은 그 계정의 주인이 직접 합니다", { body: { code: "owner_only" } });
    if (!Number.isInteger(input.expected_version)) throw new HttpError(400, "expected_version 에 보던 판을 적습니다");
    return { view: await port().choose(a.key, ref, me, { expectedVersion: Number(input.expected_version), ...(uses ? { uses } : {}) }) };
  },
};
const accountConsent: Capability = {
  name: "agent_account_consent",
  title: "내 계정을 쓰게 하기",
  description: "이 에이전트가 내 모델 계정으로 도는 것을 계정 주인이 허락한다 — own_requests(내가 직접 부탁한 일) · own_schedules(내가 만든 정기 업무). 남의 부탁에는 쓰이지 않는다. 사람이 화면에서만 한다.",
  scope: "memory", mutates: true,
  input: { agent: z.string().max(40).optional().describe("에이전트 key"), uses: z.array(z.string()).optional().describe("own_requests · own_schedules") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/account/consent"], parse: body }] },
  handler: async (input: { agent?: unknown; uses?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const me = await requireHuman(user, ctx, "내 계정을 쓰게 하는 것"), a = await agentRow(str(input.agent));
    const uses = usesOf(input.uses);
    if (!uses.length) throw new HttpError(400, "어디에 쓰게 할지 하나 이상 고릅니다");
    return { view: await port().consent(a.key, me, uses) };
  },
};
const accountRevoke: Capability = {
  name: "agent_account_revoke",
  title: "내 계정 거두기",
  description: "이 에이전트가 내 모델 계정으로 도는 것을 계정 주인이 거둔다. 도는 일은 멈추고, 다른 계정으로 넘어가지 않는다.",
  scope: "memory", mutates: true,
  input: { agent: z.string().max(40).optional().describe("에이전트 key") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/account/revoke"], parse: body }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser) => {
    await requireOn();
    const me = requirePerson(user), a = await agentRow(str(input.agent));
    return { view: await port().revoke(a.key, me) };
  },
};

export const agentAccessCapabilities: Capability[] = [accessRequest, accessView, accessDecide, accessRevoke, personalUse, personalUseSet, assets, account, accountSet, accountConsent, accountRevoke];

//  에이전트 기록이 꺼진 워크스페이스의 도구 목록에는 없다(기록 도구와 같은 문).
addToolGate([ACCESS_TOOL], agentRecordEnabled);
