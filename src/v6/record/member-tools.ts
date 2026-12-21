// 일반 구성원의 AI 가 기본으로 쓰는 도구(#6666 · 상민 2026-12-21 «기본 리브는 사람 계정의 기본 권한과 설정을 갖고, 사람에게 기본으로 적용되는 것은 리브에게도 적용한다»).
//  목록을 적어 두지 않고 부를 때마다 센다 — 워크스페이스가 도구를 켜고 끄거나 바깥 앱을 새로 이으면 사람과 함께 따라온다.
//
//   사람의 기본    새로 들어온 구성원의 역할(DEFAULT_MEMBER_ROLE)로 되는 도구. 워크스페이스가 끈 도구와 «사람 전체» 에게 금지하거나 꺼 둔 도구는 기본이 아니다.
//   그 가운데     에이전트가 가질 수 있는 것만(agent-run.agentToolAllowed). 사람의 AI 는 지우기 · 공개범위 · 워크스페이스 설정 같은 일을 할 때 그 자리에서 사람이 확인하지만,
//                 메신저의 에이전트는 확인 없이 바로 한다. 그 가운데 지우기와 누가 보는지 바꾸기는 본인과의 1:1 대화에서 확인 단추를 누른 것만 한다(confirm-tools). 본인의 계정 · 브라우저 · 작업 세션이 있어야 되는 것도 뺀다.
//                 가질 수는 있어도 저절로 주지 않는 것(NOT_BY_DEFAULT)은 책임자가 손발에서 고르거나 그때 청해서 쓴다.
//   바깥 앱       워크스페이스의 공용 자격으로 읽는 것만. 그 사람의 계정으로 되는 것은 본인에게 청한다(access.ts personal).
//   맡긴 사람     저보다 넓은 권한을 에이전트를 시켜 얻지 못하게, 맡긴 사람이 할 수 있는 만큼만 준다. 구성원으로 확인되지 않은 사람이 맡긴 일에는 주지 않는다.
import { itemsPool } from "../../db/client.js";
import { DEFAULT_MEMBER_ROLE, ROLE_GRANTS, effectiveScopes, grantsToLegacyScopes, memberGrants, permits, type GrantHolder } from "../../auth/permissions.js";
import { rulesFor } from "../../org/store/harness-rules.js";
import { getMember } from "../../org/store/members.js";
import { listBuiltinOverrides } from "../../org/store/tools.js";
import { logger } from "../../log.js";
import type { Requester } from "../../agent-runtime/contract.js";
import { agentToolNames } from "./agent-run.js";
import { CONFIRM_ONLY, OFF_UNTIL_CONFIRMED } from "./confirm-tools.js";

/**
 * 에이전트가 가질 수 있지만 저절로 주지 않는 것 — 되돌릴 수는 있어도 부탁한 일을 넘어 모두에게 미치거나, 사람 한 명의 컴퓨터 · 세션에 붙은 일이다.
 *  묶음 이름(project_ · knowledge_ …)으로 새 도구가 저절로 들어오므로, 적는 도구가 늘면 시험(member-tools.test)이 여기 넣을지 묻는다.
 */
export const NOT_BY_DEFAULT: ReadonlySet<string> = new Set([
  "session_move", // 이동은 목적지와 실행 환경이 검증된 뒤 명시적으로 켠다.
  "bridge_post",                                                                                   // 바깥 앱에 쓰기 — 사람의 도구가 아니고, 어디에 쓸지는 관리자가 정한다
  "file_url",                                                                                      // 로그인 없이 열리는 파일 주소를 만든다
  "knowledge_set_wiki", "knowledge_set_searchable", "knowledge_set_lifecycle",                     // 모두의 세션에 늘 실리는 목록 · 모두의 검색 · 검토의 승인
  "project_archive_v6",                                                                            // 모두의 목록에서 치운다
  "project_status_template_create_v6", "project_status_template_update_v6", "project_status_template_set_default_v6",   // 모든 리스트가 물려받는 상태 체계
  "project_bind_folder_v6", "project_my_status_v6", "project_rename_v6",                           // 부른 사람의 컴퓨터 폴더 · 내 상태 메시지 · 이 세션이 만든 프로젝트의 이름
]);

/** 그 일을 맡긴 쪽 — 구성원 하나 · 에이전트 자신(정해 둔 업무) · 사람이 확인되지 않은 쪽(가입하지 않은 사람 · 바깥 앱의 신호). */
export type Asker = { member: string } | "itself" | "outside";
/** 이메일로만 이어진 구성원도 구성원으로 본다 — 여기서 쓰는 것은 에이전트의 권한이고, 그 사람의 것은 아무것도 빌리지 않는다. */
export function askerOf(r: Pick<Requester, "actor" | "trigger" | "createdBy">): Asker {
  //  바깥에서 온 신호는 누가 경로를 만들었든 바깥의 글이다 — 만든 사람(createdBy)은 깨워도 된다고 허락한 것이지 그 글을 쓴 것이 아니다.
  //   그 사람이 맡긴 일로 치면 아무 봇의 글이나 관리자의 도구와 컴퓨터를 연다.
  if (r.trigger === "event") return "outside";
  if (r.trigger === "schedule") return r.createdBy ? { member: r.createdBy } : "itself";
  return r.actor.kind === "person" && r.actor.standing === "member" && r.actor.memberId ? { member: r.actor.memberId } : "outside";
}

const NEW_MEMBER: GrantHolder = { grants: ROLE_GRANTS[DEFAULT_MEMBER_ROLE], scopes: grantsToLegacyScopes(ROLE_GRANTS[DEFAULT_MEMBER_ROLE]) };
async function holderOf(asker: Asker): Promise<GrantHolder | null> {
  if (asker === "itself") return NEW_MEMBER;
  if (asker === "outside") return null;
  const m = await getMember(asker.member);
  return m && m.state === "active" && m.kind === "human" ? { grants: memberGrants(m), scopes: effectiveScopes(m) } : null;
}

/** 설정 화면이 보이는 것 — 구성원이 맡긴 일에 이 에이전트가 함께 쓰는 도구. 읽지 못하면 null(설정의 나머지는 그대로 보인다). */
export async function memberToolsView(agentMember: string): Promise<{ own: string[]; shared: Array<{ name: string; title: string }> } | null> {
  try {
    const as = { kind: "agent" as const, memberId: agentMember }, t = await memberTools({ asker: "itself", as });
    const [{ sharedAppTools }, { sharedServerTools }] = await Promise.all([import("../../mcp/dynamic-tools.js"), import("../../mcp/mcp-proxy.js")]);
    const apps = [...await sharedAppTools(as), ...await sharedServerTools(as)].filter((x) => t.shared.has(x.name));
    return { own: [...t.own].sort(), shared: apps.map(({ name, title }) => ({ name, title })) };
  } catch (e) { logger.warn({ err: (e as Error)?.message ?? String(e) }, "[member-tools] 함께 쓰는 도구를 세지 못했다"); return null; }
}

export interface MemberTools { /** 라이블리의 도구 */ own: Set<string>; /** 공용 자격으로 읽는 바깥 앱의 도구 */ shared: Set<string>; /** 본인에게 확인을 받고 쓰는 것(confirm-tools) — confirm 을 준 실행만 */ confirm: Set<string> }
/** 확인 단추가 없어 처음부터 꺼 둔 지우기 가운데 아무도 손대지 않은 것 — 관리자가 직접 껐으면 여기 없다. */
async function offUntilConfirmed(): Promise<Set<string>> {
  const r = await itemsPool.query(`SELECT name FROM org_tool WHERE kind = 'builtin' AND NOT enabled AND updated_by IS NULL AND name = ANY($1)`, [[...OFF_UNTIL_CONFIRMED]]);
  return new Set((r.rows as Array<{ name: string }>).map((x) => x.name));
}
/**
 * 에이전트가 «사람의 기본» 으로 갖는 도구. as 는 그 실행이 도는 구성원(에이전트의 구성원, 본인과의 1:1 이면 그 사람)이다.
 *  only 를 주면 그 도구 하나만 센다 — 도구를 부를 때마다 자격을 모두 읽지 않게. confirm 은 본인에게 확인받을 수 있는 자리인가(access-spec.confirmerOf).
 */
export async function memberTools(o: { asker: Asker; as: { kind: "member" | "agent"; memberId: string }; only?: string; confirm?: boolean }): Promise<MemberTools> {
  const none: MemberTools = { own: new Set(), shared: new Set(), confirm: new Set() };
  const who = await holderOf(o.asker);
  if (!who) return none;
  const [{ RECORD_MCP_TOOL_NAMES }, { gatedOffToolNames, toolCandidates }] = await Promise.all([import("../../capabilities/record-spec.js"), import("../../mcp/mcp-surface.js")]);
  const [can, switched, gated, people] = await Promise.all([agentToolNames(RECORD_MCP_TOOL_NAMES), listBuiltinOverrides(), gatedOffToolNames(), rulesFor({ member: null }, ["tool"])]);
  const byDefault = (name: string): boolean => !["forbid", "off"].includes(people.get(`tool\0${name}`) ?? "");
  const both = (scope: string | null, need: Parameters<typeof permits>[2]): boolean => permits(NEW_MEMBER, scope, need) && permits(who, scope, need);
  const mine = toolCandidates().filter((c) => (!o.only || c.name === o.only) && !gated.has(c.name) && byDefault(c.name) && both(c.scope ?? (c.kind === "db" ? "db" : null), c.need ?? null));
  const on = (c: { name: string; defaultExposed: boolean }): boolean => switched.get(c.name) ?? c.defaultExposed;
  const own = new Set(mine.filter((c) => can.has(c.name) && !NOT_BY_DEFAULT.has(c.name) && on(c)).map((c) => c.name));
  const asks = o.confirm ? mine.filter((c) => CONFIRM_ONLY.has(c.name)) : [], reopened = asks.some((c) => !on(c)) ? await offUntilConfirmed() : new Set<string>();
  const confirm = new Set(asks.filter((c) => on(c) || reopened.has(c.name)).map((c) => c.name));
  if (o.only && toolCandidates().some((c) => c.name === o.only)) return { own, shared: new Set(), confirm };
  const [{ sharedAppTools }, { sharedServerTools }] = await Promise.all([import("../../mcp/dynamic-tools.js"), import("../../mcp/mcp-proxy.js")]);
  const apps = [...await sharedAppTools(o.as, o.only), ...await sharedServerTools(o.as, o.only)];
  return { own, shared: new Set(apps.filter((t) => byDefault(t.name) && both(t.scope, t.need)).map((t) => t.name)), confirm };
}
