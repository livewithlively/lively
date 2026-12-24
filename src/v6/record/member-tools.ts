// 일반 구성원의 AI 가 기본으로 쓰는 도구 — 에이전트의 기본값이다(#6666 기본 에이전트 → #6818 모든 에이전트 · 상민 2026-12-24 «자율 실행할 때도 에이전트가 기본적으로 일반 사용자의 세션 설정 및 권한을 다 가지는 게 맞다»).
//  목록을 적어 두지 않고 부를 때마다 센다 — 워크스페이스가 도구를 켜고 끄거나 바깥 앱을 새로 이으면 사람과 함께 따라온다.
//
//   사람의 기본    새로 들어온 구성원의 역할(DEFAULT_MEMBER_ROLE)로 되는 도구. 워크스페이스가 끈 도구와 «사람 전체» 에게 금지하거나 꺼 둔 도구는 기본이 아니다.
//   그 가운데     에이전트가 가질 수 있는 것(agent-tools). 사람의 화면 · 열린 세션 · 알림에 붙은 것만 빠진다. 되돌릴 수 없는 일과 누가 보는지 바꾸기는 확인을 받고 쓴다(confirm-tools).
//   바깥 앱       사람의 세션과 같은 선이다 — 워크스페이스의 공용 자격이나 이 에이전트의 이름으로 등록한 자격이 있는 것. 본인 신원으로 도는 1:1 은 공용 자격으로 읽는 것만이고, 그 사람의 계정은 본인에게 청한다(access.ts personal).
//   맡긴 사람     저보다 넓은 권한을 에이전트를 시켜 얻지 못하게, 맡긴 사람이 할 수 있는 만큼만 준다. 구성원으로 확인되지 않은 사람이 맡긴 일에는 주지 않는다.
//   좁은 자리     다른 조직 사람이 보는 대화에서는 넓히기 전의 목록만 센다(narrow).
import { itemsPool } from "../../db/client.js";
import { DEFAULT_MEMBER_ROLE, ROLE_GRANTS, effectiveScopes, grantsToLegacyScopes, memberGrants, permits, type GrantHolder } from "../../auth/permissions.js";
import { rulesFor } from "../../org/store/harness-rules.js";
import { getMember } from "../../org/store/members.js";
import { listBuiltinOverrides } from "../../org/store/tools.js";
import { logger } from "../../log.js";
import type { SharedTool } from "../../mcp/dynamic-tools.js";
import type { Requester } from "../../agent-runtime/contract.js";
import { agentToolNames, narrowToolAllowed } from "./agent-tools.js";
import { CONFIRM_ONLY, OFF_UNTIL_CONFIRMED } from "./confirm-tools.js";
import { isOwnWork } from "./run-setup.js";

/** 가질 수 있지만 저절로 주지 않는 것 — 책임자가 손발에서 고르거나 그때 청해서 쓴다. 바깥 채널에 제 이름으로 쓰는 일은 구성원의 세션에 없는 도구이고, 어디에 쓸지를 관리자가 정한다. */
export const NOT_BY_DEFAULT: ReadonlySet<string> = new Set(["bridge_post"]);
/** 에이전트가 제 신원으로 돌 때만 갖는 것 — 제 이름으로 등록한 계정과 앱 동의를 다룬다. 본인 신원으로 도는 1:1 에서는 그 사람의 비밀번호 · 연결 · 동의가 되므로 주지 않는다. */
export const ownAccountTool = (name: string): boolean => /^me_(credential|git_credential|oauth|app)_|^me_credentials$/.test(name);

/** 그 일을 맡긴 쪽 — 구성원 하나 · 에이전트 자신(정해 둔 업무) · 사람이 확인되지 않은 쪽(가입하지 않은 사람 · 바깥 앱의 신호). */
export type Asker = { member: string } | "itself" | "outside";
/** 이메일로만 이어진 구성원도 구성원으로 본다 — 여기서 쓰는 것은 에이전트의 권한이고, 그 사람의 것은 아무것도 빌리지 않는다. */
export function askerOf(r: Pick<Requester, "actor" | "trigger" | "createdBy">, agentKey: string): Asker {
  //  바깥에서 온 신호는 누가 경로를 만들었든 바깥의 글이다 — 만든 사람(createdBy)은 깨워도 된다고 허락한 것이지 그 글을 쓴 것이 아니다.
  //   그 사람이 맡긴 일로 치면 아무 봇의 글이나 관리자의 도구와 컴퓨터를 연다. 경로가 이름으로 지정한 봇의 글만 이 에이전트의 정해 둔 업무다(org/bridge/agent.ts 가 그렇게 넘긴다 — 컴퓨터를 켜는 자와 같다).
  if (r.trigger === "event") return isOwnWork(r, agentKey) ? "itself" : "outside";
  if (r.trigger === "schedule") return r.createdBy ? { member: r.createdBy } : "itself";
  return r.actor.kind === "person" && r.actor.standing === "member" && r.actor.memberId ? { member: r.actor.memberId } : "outside";
}

/**
 * 이 일을 맡긴 사람 — 말을 걸거나 부탁한 구성원, 에이전트가 정해 둔 업무 · 지정한 신호로 하는 일이면 책임자. 에이전트가 만든 앱의 주인이고, 그 사람의 비공개 앱이 함께 보인다.
 *  구성원으로 확인되지 않은 쪽이 맡긴 일이면 없다(null) — 바깥의 글이 책임자의 비공개 앱을 열지 못한다.
 */
export function entrusterOf(r: Pick<Requester, "actor" | "trigger" | "createdBy">, agentKey: string, sponsor: string): string | null {
  const a = askerOf(r, agentKey);
  return a === "outside" ? null : a === "itself" ? sponsor : a.member;
}

const NEW_MEMBER: GrantHolder = { grants: ROLE_GRANTS[DEFAULT_MEMBER_ROLE], scopes: grantsToLegacyScopes(ROLE_GRANTS[DEFAULT_MEMBER_ROLE]) };
async function holderOf(asker: Asker): Promise<GrantHolder | null> {
  if (asker === "itself") return NEW_MEMBER;
  if (asker === "outside") return null;
  const m = await getMember(asker.member);
  return m && m.state === "active" && m.kind === "human" ? { grants: memberGrants(m), scopes: effectiveScopes(m) } : null;
}

type As = { kind: "member" | "agent"; memberId: string };
/** 이 신원이 쓸 수 있는 바깥 앱의 도구 — 본인 신원이거나 좁은 자리면 읽는 것만이다. */
async function outsideTools(as: As, only?: string, narrow = false): Promise<SharedTool[]> {
  const [{ sharedAppTools }, { sharedServerTools }] = await Promise.all([import("../../mcp/dynamic-tools.js"), import("../../mcp/mcp-proxy.js")]), o = { only, reads: narrow || as.kind === "member" };
  return [...await sharedAppTools(as, o), ...await sharedServerTools(as, o)];
}
/** 이 워크스페이스에 켜 둔 바깥 앱 도구의 이름 전부 — 기본 도구에서 뺄 이름이 맞는지 본다(tools-write). 자격이 있는지는 묻지 않는다. */
export async function outsideToolNames(): Promise<Set<string>> {
  const [{ listEnabledProxyTools }, { proxiedToolNames }] = await Promise.all([import("../../org/store/tools.js"), import("../../mcp/mcp-proxy.js")]);
  return new Set([...(await listEnabledProxyTools()).map((t) => t.name), ...await proxiedToolNames()]);
}

export interface MemberToolsView { /** 라이블리의 도구 */ own: string[]; /** 확인을 받고 쓰는 도구 */ confirm: Array<{ name: string; title: string }>; /** 바깥 앱의 도구 */ shared: Array<{ name: string; title: string; reads: boolean }> }
/** 설정 화면이 보이는 것 — 이 에이전트가 기본으로 쓰는 도구(뺀 것을 적용하기 전). 구성원이 아직 없는 에이전트면 빈 id 로 센다(제 계정이 없을 뿐이다). 읽지 못하면 null(설정의 나머지는 그대로 보인다). */
export async function memberToolsView(agentMember: string): Promise<MemberToolsView | null> {
  try {
    const as = { kind: "agent" as const, memberId: agentMember }, [t, apps, { toolCandidates }] = await Promise.all([memberTools({ asker: "itself", as, confirm: true }), outsideTools(as), import("../../mcp/mcp-surface.js")]), titles = new Map(toolCandidates().map((c) => [c.name, c.title]));
    return { own: [...t.own].sort(), confirm: [...t.confirm].sort().map((name) => ({ name, title: titles.get(name) ?? name })), shared: apps.filter((x) => t.shared.has(x.name)).map(({ name, title, reads }) => ({ name, title, reads })) };
  } catch (e) { logger.warn({ err: (e as Error)?.message ?? String(e) }, "[member-tools] 함께 쓰는 도구를 세지 못했다"); return null; }
}

export interface MemberTools { /** 라이블리의 도구 */ own: Set<string>; /** 바깥 앱의 도구 */ shared: Set<string>; /** 확인을 받고 쓰는 것(confirm-tools) — confirm 을 준 실행만 */ confirm: Set<string> }
/** 확인 단추가 없어 처음부터 꺼 둔 지우기 가운데 아무도 손대지 않은 것 — 관리자가 직접 껐으면 여기 없다. */
async function offUntilConfirmed(): Promise<Set<string>> {
  const r = await itemsPool.query(`SELECT name FROM org_tool WHERE kind = 'builtin' AND NOT enabled AND updated_by IS NULL AND name = ANY($1)`, [[...OFF_UNTIL_CONFIRMED]]);
  return new Set((r.rows as Array<{ name: string }>).map((x) => x.name));
}
/**
 * 에이전트가 «사람의 기본» 으로 갖는 도구. as 는 그 실행이 도는 구성원(에이전트의 구성원, 본인과의 1:1 이면 그 사람)이다.
 *  only 를 주면 그 도구 하나만 센다 — 도구를 부를 때마다 자격을 모두 읽지 않게. confirm 은 되돌릴 수 없는 일을 물을 사람이 있는 실행인가(본인이면 access-spec.confirmerOf, 책임자면 unattended). narrow 는 다른 조직 사람이 보는 자리인가.
 */
export async function memberTools(o: { asker: Asker; as: As; only?: string; confirm?: boolean; narrow?: boolean }): Promise<MemberTools> {
  const none: MemberTools = { own: new Set(), shared: new Set(), confirm: new Set() };
  const who = await holderOf(o.asker);
  if (!who) return none;
  const [{ RECORD_MCP_TOOL_NAMES }, { gatedOffToolNames, toolCandidates }] = await Promise.all([import("../../capabilities/record-spec.js"), import("../../mcp/mcp-surface.js")]);
  const [can, switched, gated, people] = await Promise.all([agentToolNames(RECORD_MCP_TOOL_NAMES), listBuiltinOverrides(), gatedOffToolNames(), rulesFor({ member: null }, ["tool"])]);
  const byDefault = (name: string): boolean => !["forbid", "off"].includes(people.get(`tool\0${name}`) ?? "");
  const both = (scope: string | null, need: Parameters<typeof permits>[2]): boolean => permits(NEW_MEMBER, scope, need) && permits(who, scope, need);
  const mine = toolCandidates().filter((c) => (!o.only || c.name === o.only) && !gated.has(c.name) && byDefault(c.name) && both(c.scope ?? (c.kind === "db" ? "db" : null), c.need ?? null));
  const on = (c: { name: string; defaultExposed: boolean }): boolean => switched.get(c.name) ?? c.defaultExposed;
  const given = (c: { name: string; mutates?: boolean }): boolean => (o.narrow ? narrowToolAllowed(c.name, c.mutates === false) : !NOT_BY_DEFAULT.has(c.name) && (o.as.kind === "agent" || !ownAccountTool(c.name)));
  const own = new Set(mine.filter((c) => can.has(c.name) && given(c) && on(c)).map((c) => c.name));
  const asks = o.confirm ? mine.filter((c) => CONFIRM_ONLY.has(c.name)) : [], reopened = asks.some((c) => !on(c)) ? await offUntilConfirmed() : new Set<string>();
  const confirm = new Set(asks.filter((c) => on(c) || reopened.has(c.name)).map((c) => c.name));
  if (o.only && toolCandidates().some((c) => c.name === o.only)) return { own, shared: new Set(), confirm };
  const apps = await outsideTools(o.as, o.only, o.narrow);
  return { own, shared: new Set(apps.filter((t) => byDefault(t.name) && both(t.scope, t.need)).map((t) => t.name)), confirm };
}
