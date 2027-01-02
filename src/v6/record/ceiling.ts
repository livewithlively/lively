// 실행이 지금 쓸 수 있는 도구(#6666) — 정책을 세울 때 · 토큰을 구울 때 · 도구를 부를 때가 모두 이 함수로 센다. 부를 때마다 표를 다시 읽는다.
//
//   늘 켜진 것      기록 도구(에이전트가 자기 일을 적는다 — 판정을 거친다) · 사람에게 묻는 도구(권한 청하기 · 고르기)
//   그 에이전트의 손발  관리자 · 책임자가 정한 것(agent.tools) 가운데 지금도 고를 수 있는 것
//   구성원의 기본   일반 구성원의 AI 가 기본으로 쓰는 도구(member-tools) — 모든 에이전트의 기본값이다(#6818). 책임자가 통째로 끄거나(like_member) 하나씩 뺀 것(tools_off) · 이 에이전트에게 «끔» 으로 배정한 것은 뺀다.
//                다른 조직 사람이 보는 자리에서는 넓히기 전 그대로다: 기본 에이전트는 좁은 목록(agent-tools.narrowToolAllowed), 그 밖은 손발에서 고른 것만
//   확인받는 도구   되돌릴 수 없는 일 · 지우기 · 누가 보는지 바꾸기(confirm-tools). 본인과의 1:1 이면 부를 때마다 본인이 확인 단추를 누르고, 앞에 사람이 없는 실행이면 책임자가 판정함에서 정한다(run-gate)
//   배정된 도구     워크스페이스가 그 신원에게 «필수» · «기본 켬» 으로 배정한 것(org_harness_rule)
//   본인과의 1:1    그 사람의 자료를 읽는 도구(그 사람의 권한으로 읽는다). 대신 여럿이 보는 곳에 적는 도구는 뺀다 — 에이전트의 기록에 적는 것 · 바깥 채널에 쓰는 것.
//                그 사람만 보는 자료를 읽는 실행이라, 적는 순간 다른 사람에게 보인다. 손발에 있는 적는 도구도 저절로는 켜지 않고 본인이 허락한 것만 쓴다(needsMe) —
//                본인이 켜 둔 동의는 «읽게 하기» 이고, 적는 것은 그 사람 이름으로 남는다
//   허용받은 것     이 실행 · 이 대화에 살아 있는 허용
//   뺀다          금지된 결정 유형에 묶인 도구 · 워크스페이스가 금지한 도구 — 다른 모든 것보다 앞선다
import { agentToolNames } from "./agent-tools.js";
import { ALWAYS_TOOLS, ANY, confirmerOf, toolsOfCapability, unattended } from "./access-spec.js";
import { likesMember, toolsOffOf } from "./agent-spec.js";
import { readDefaultAgent } from "./default-agent.js";
import { forbiddenToolsOfAgent } from "./denied-tools.js";
import { isAgileTool, recordToolsHere } from "./enabled.js";
import { askerOf, memberTools, type MemberTools } from "./member-tools.js";
import type { RunRow } from "./run-store.js";
import { workApplications } from "./assigned-tools.js";
import { productChoices } from "../../apps/product-choices.js";
import { productToolOwner } from "../../apps/provider.js";
import type { WorkScope } from "../../agent-runtime/work-settings.js";
import { currentToolName, namesTool } from "../../mcp/tool-names.js";
import type { Row } from "./service.js";

/** 본인과의 1:1 대화에서 더하는 읽기 도구 — 그 사람이 라이블리 화면에서 보는 것을 그대로 읽는다. 쓰는 도구는 그 에이전트의 손발에 있는 것만이다. */
export const PERSONAL_READ_TOOLS: readonly string[] = [
  "knowledge_search", "knowledge_get", "knowledge_grep", "knowledge_list", "category_list", "category_get", "source_list", "source_get", "source_tree",
  "project_list_v6", "project_get_v6", "project_search", "project_grep", "task_detail_v6", "project_comments_v6", "activity_list", "team_list", "team_get", "whoami",
];

/** 바깥 앱의 채널에 글을 쓰는 도구 — 본인 권한으로 도는 1:1 실행에는 어떤 허용으로도 열리지 않는다(허용은 관리자가 하는데, 새는 것은 그 사람의 자료다). */
export const OUTSIDE_WRITE = "bridge_post";

/** 손발로 고를 수 있는 도구 이름 — 에이전트 설정이 받는 목록과 같다(관리자 도구 · 사람의 화면에 붙은 도구 · 확인을 받고 쓰는 도구는 없다). */
export async function grantableTools(): Promise<Set<string>> {
  const { RECORD_MCP_TOOL_NAMES } = await import("../../capabilities/record-spec.js");
  return agentToolNames(RECORD_MCP_TOOL_NAMES);
}

export interface Ceiling {
  applications: Awaited<ReturnType<typeof workApplications>>;
  productGrants?:Record<string,string>;
  /** 쓸 수 있는 도구. */
  tools: Set<string>;
  /** 그 가운데 자료 하나를 여는 허용으로만 열린 것 — 그 자료가 아니면 못 쓴다. */
  resourceOnly: Set<string>;
  /** 요청한 본인의 계정을 빌려서만 쓰는 것 — 부를 때 그 사람으로 바꿔 부른다. */
  lentOnly: Set<string>;
  /** 어떤 허용으로도 열리지 않는 것(금지). */
  forbidden: Set<string>;
  /** 본인 권한으로 도는 1:1 에서 본인이 허락해야 쓰는 것 — 손발에는 있지만 그 사람 이름으로 적거나 바꾸는 도구다. */
  needsMe: Set<string>;
  /** 부를 때마다 본인이나 책임자가 정해야 되는 것. tools 에도 들어 있다. */
  confirm: Set<string>;
  /** 한 사람의 자료나 계정을 빌린 허용이 살아 있나 — 이 실행이 그것을 읽을 수 있다. */
  borrows: boolean;
}

export interface ToolRulesView { /** 늘 쓴다 */ on: string[]; /** 기본에서 빠진다 — 손발에 골라야 쓴다 */ off: string[]; /** 골라도 쓰지 못한다 */ forbid: string[]; /** 금지한 결정에 묶여 쓰지 못한다 */ denied: string[] }
/** 설정 화면이 보이는 것 — 손발의 체크보다 배정과 결정 권한이 앞서는 도구(ceilingOf 와 같은 셈). 화면이 이것을 모르면 쓰지 못하는 도구가 켜져 있다고 보인다. */
export async function toolRulesView(agentKey: string): Promise<ToolRulesView> {
  const { toolRulesOf } = await import("../../org/store/harness-rules.js"), [rules, denied, can] = await Promise.all([toolRulesOf({ agent: agentKey }), forbiddenToolsOfAgent(agentKey), grantableTools()]);
  const names = (xs: string[]): string[] => [...new Set(xs.map(currentToolName))].sort();
  return { on: names(rules.on).filter((t) => can.has(t)), off: names(rules.off), forbid: names(rules.forbid), denied: names(denied) };
}

/** 이 에이전트가 구성원의 기본으로 갖는 것 — 책임자가 꺼 두었으면 없다. */
async function defaultsOf(agent: Row, run: Pick<RunRow, "requester" | "identity" | "requesterMember" | "audience">, only?: string): Promise<MemberTools> {
  const none: MemberTools = { own: new Set(), shared: new Set(), confirm: new Set() };
  if (only && Array.isArray(agent.tools) && namesTool(agent.tools as string[], only)) return none;   // 손발에 이미 있다 — 더 셀 것이 없다
  if (!likesMember(agent)) return none;
  const narrow = run.audience.hasExternal;
  if (narrow && (await readDefaultAgent())?.id !== Number(agent.id)) return none;
  return memberTools({ asker: askerOf(run.requester, String(agent.key)), as: run.identity, only, narrow, confirm: !narrow && (confirmerOf(run) !== null || unattended(run.requester)) });
}

/** 라이블리에 적거나 바꾸는 도구인가 — 모르는 도구는 적는 것으로 본다. */
async function writers(): Promise<(tool: string) => boolean> {
  const { toolCandidates } = await import("../../mcp/mcp-surface.js");
  const reads = new Set(toolCandidates().filter((c) => c.mutates === false).map((c) => c.name));
  return (t) => !reads.has(t);
}

export async function readOnlyTools(names: string[], scope?:WorkScope): Promise<string[]> {
  const [writes, { RECORD_TOOL_SPECS }] = await Promise.all([writers(), import("../../capabilities/record-spec.js")]);
  const reads = new Set(RECORD_TOOL_SPECS.filter(s => s.kind === "read").map(s => s.name));
  for(const app of scope?.assigned??[]) for(const t of app.reads) reads.add(t);
  return names.filter(t => reads.has(t) || !writes(t));
}

/** only 를 주면 그 도구 하나를 판정하는 데 필요한 것만 읽는다(부를 때의 검사). */
export async function ceilingOf(agent: Row, run: Pick<RunRow, "runId" | "conversationId" | "agentId" | "requesterKey" | "identity" | "requesterMember" | "requester" | "audience" | "execution">, only?: string): Promise<Ceiling> {
  const [{ RECORD_MCP_TOOL_NAMES, RECORD_TOOL_SPECS }, { toolRulesOf }, { liveGrants }] = await Promise.all([
    import("../../capabilities/record-spec.js"), import("../../org/store/harness-rules.js"), import("./access.js")]);
  const personal = run.identity.kind === "member";
  const [records, writes, can, denied, agentRules, personRules, grants, byDefault] = await Promise.all([
    only === undefined || isAgileTool(only) ? recordToolsHere(RECORD_MCP_TOOL_NAMES) : [...RECORD_MCP_TOOL_NAMES], writers(), grantableTools(), forbiddenToolsOfAgent(String(agent.key)), toolRulesOf({ agent: String(agent.key) }),
    personal ? toolRulesOf({ member: run.identity.memberId }) : Promise.resolve({ on: [] as string[], off: [] as string[], forbid: [] as string[] }), liveGrants(run), defaultsOf(agent, run, only)]);
  const [applications,products]=await Promise.all([workApplications(String(agent.key),run,only),productChoices(String(agent.key))]);
  const forbidden = new Set([...denied, ...agentRules.forbid, ...personRules.forbid, ...(personal ? [OUTSIDE_WRITE] : [])]);
  const reads = new Set(RECORD_TOOL_SPECS.filter((s) => s.kind === "read").map((s) => s.name)), managers = new Set(RECORD_TOOL_SPECS.filter((s) => s.admin).map((s) => s.name));   // 관리자가 직접 하는 일은 싣지 않는다
  const off = new Set([...agentRules.off, ...personRules.off, ...toolsOffOf(agent)]), shared = [...byDefault.shared].filter((t) => !off.has(t));
  const hands = [...(Array.isArray(agent.tools) ? (agent.tools as string[]) : []), ...[...byDefault.own].filter((t) => !off.has(t)), ...agentRules.on, ...personRules.on].map(currentToolName).filter((t) => can.has(t))
    .concat(grants.filter((g) => g.kind === "tool" || g.kind === "external_write").flatMap((g) => [...toolsOfCapability(g.capability)].map(currentToolName)));
  const mine = new Set(grants.filter((g) => g.kind === "act" && g.resource === ANY).map((g) => g.capability)), confirm = [...byDefault.confirm].filter((t) => !off.has(t));   // 대상이 적힌 act 는 확인 하나다 — 그 도구를 연 것이 아니다
  const held = (t: string): boolean => personal && writes(t) && !mine.has(t);
  const base = new Set<string>([...records.filter((t) => !managers.has(t) && (!personal || reads.has(t))), ...ALWAYS_TOOLS,
    ...applications.flatMap(a=>a.tools.filter(t=>!off.has(t.name)).map(t=>t.name)),
    ...hands.filter((t) => !held(t)), ...shared, ...confirm,
    ...(personal ? PERSONAL_READ_TOOLS.filter((t) => can.has(t) || t === "whoami") : [])]);
  const resourceOnly = new Set(grants.filter((g) => g.kind === "data").map((g) => g.capability).filter((t) => !base.has(t)));
  const lentOnly = new Set(grants.filter((g) => g.kind === "personal").map((g) => g.capability).filter((t) => !base.has(t)));
  // 실행 목록·권한 요청에 과거 동의만으로 꺼진 도구가 되살아나면 안 된다.
  // 단건 호출은 run-gate.stillReadable에서 등급·현재 연결과 실제 대여자를 함께 확인한다.
  // 이미 빌린 자료의 공개 제한(borrows)은 앱을 꺼도 그대로 유지한다.
  if (only === undefined && lentOnly.size) {
    const { directProxyTools } = await import("../../mcp/dynamic-tools.js");
    const current = new Set((await directProxyTools()).filter(t => t.level === "L0" && t.url && t.auth_kind).map(t => t.name));
    for (const name of lentOnly) if (!current.has(name)) lentOnly.delete(name);
  }
  // 개인 권한 대화와 독립 실행 모두 현재 담당에게 금지된 앱 기능을 사용할 수 없다.
  // 시작한 뒤 담당의 앱 선택을 다시 저장했으면 그 실행에는 적용하지 않는다. 저장할 때마다 번호가 바뀐다.
  for (const tool of [...base,...resourceOnly,...lentOnly,...hands,...confirm]) {
    if (ALWAYS_TOOLS.includes(tool)) continue;
    const owner=productToolOwner(tool);
    if (!owner || owner.startsWith("core:")) continue;
    const previous=run.execution?.productGrants?.[owner];
    if (!products.tool(tool) || (previous && products.explicit(owner)?.stamp!==previous)) forbidden.add(tool);
  }
  const keep = (xs: Iterable<string>): Set<string> => new Set([...xs].filter((t) => !forbidden.has(t)));
  const productGrants=Object.fromEntries(products.selected.filter(p=>p.stamp).map(p=>[p.app,p.stamp!]));
  return { applications, ...(Object.keys(productGrants).length?{productGrants}:{}), tools: keep([...base, ...resourceOnly, ...lentOnly]), resourceOnly: keep(resourceOnly), lentOnly: keep(lentOnly), forbidden, needsMe: keep(hands.filter((t) => held(t) && !base.has(t))), confirm: keep(confirm), borrows: grants.some((g) => g.kind === "data" || g.kind === "personal") };
}
