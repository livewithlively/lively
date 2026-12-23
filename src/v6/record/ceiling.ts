// 실행이 지금 쓸 수 있는 도구(#6666) — 정책을 세울 때 · 토큰을 구울 때 · 도구를 부를 때가 모두 이 함수로 센다. 부를 때마다 표를 다시 읽는다.
//
//   늘 켜진 것      기록 도구(에이전트가 자기 일을 적는다 — 판정을 거친다) · 사람에게 묻는 도구(권한 청하기 · 고르기)
//   그 에이전트의 손발  관리자 · 책임자가 정한 것(agent.tools) 가운데 지금도 고를 수 있는 것
//   사람의 기본     기본 에이전트만 — 일반 구성원의 AI 가 기본으로 쓰는 도구(member-tools). 이 에이전트에게 «끔» 으로 배정한 것은 뺀다
//   확인받는 도구   기본 에이전트가 본인과의 1:1 대화에서만 — 지우기 · 되살리기 · 누가 보는지 바꾸기(confirm-tools). 상한에는 들지만 부를 때마다 본인이 확인 단추를 눌러야 된다(run-gate)
//   배정된 도구     워크스페이스가 그 신원에게 «필수» · «기본 켬» 으로 배정한 것(org_harness_rule)
//   본인과의 1:1    그 사람의 자료를 읽는 도구(그 사람의 권한으로 읽는다). 대신 여럿이 보는 곳에 적는 도구는 뺀다 — 에이전트의 기록에 적는 것 · 바깥 채널에 쓰는 것.
//                그 사람만 보는 자료를 읽는 실행이라, 적는 순간 다른 사람에게 보인다. 손발에 있는 적는 도구도 저절로는 켜지 않고 본인이 허락한 것만 쓴다(needsMe) —
//                본인이 켜 둔 동의는 «읽게 하기» 이고, 적는 것은 그 사람 이름으로 남는다
//   허용받은 것     이 실행 · 이 대화에 살아 있는 허용
//   뺀다          금지된 결정 유형에 묶인 도구 · 워크스페이스가 금지한 도구 — 다른 모든 것보다 앞선다
import { agentToolNames } from "./agent-run.js";
import { ALWAYS_TOOLS, ANY, confirmerOf, toolsOfCapability } from "./access-spec.js";
import { readDefaultAgent } from "./default-agent.js";
import { forbiddenToolsOfAgent } from "./denied-tools.js";
import { isAgileTool, recordToolsHere } from "./enabled.js";
import { askerOf, memberTools, type MemberTools } from "./member-tools.js";
import type { RunRow } from "./run-store.js";
import { currentToolName, namesTool } from "../../mcp/tool-names.js";
import type { Row } from "./service.js";

/** 본인과의 1:1 대화에서 더하는 읽기 도구 — 그 사람이 라이블리 화면에서 보는 것을 그대로 읽는다. 쓰는 도구는 그 에이전트의 손발에 있는 것만이다. */
export const PERSONAL_READ_TOOLS: readonly string[] = [
  "knowledge_search", "knowledge_get", "knowledge_grep", "knowledge_list", "category_list", "category_get", "source_list", "source_get", "source_tree",
  "project_list_v6", "project_get_v6", "project_search", "project_grep", "task_detail_v6", "project_comments_v6", "activity_list", "team_list", "team_get", "whoami",
];

/** 바깥 앱의 채널에 글을 쓰는 도구 — 본인 권한으로 도는 1:1 실행에는 어떤 허용으로도 열리지 않는다(허용은 관리자가 하는데, 새는 것은 그 사람의 자료다). */
export const OUTSIDE_WRITE = "bridge_post";

/** 손발로 고를 수 있는 도구 이름 — 에이전트 설정이 받는 목록과 같다(관리 · 비밀번호 · 앱 문맥 도구는 없다). */
export async function grantableTools(): Promise<Set<string>> {
  const { RECORD_MCP_TOOL_NAMES } = await import("../../capabilities/record-spec.js");
  return agentToolNames(RECORD_MCP_TOOL_NAMES);
}

export interface Ceiling {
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
  /** 부를 때마다 본인이 확인 단추를 눌러야 되는 것. tools 에도 들어 있다. */
  confirm: Set<string>;
  /** 한 사람의 자료나 계정을 빌린 허용이 살아 있나 — 이 실행이 그것을 읽을 수 있다. */
  borrows: boolean;
}

/** 기본 에이전트가 사람의 기본으로 갖는 것 — 다른 에이전트 · 꺼 둔 워크스페이스면 없다. */
async function defaultsOf(agent: Row, run: Pick<RunRow, "requester" | "identity" | "requesterMember" | "audience">, only?: string): Promise<MemberTools> {
  const none: MemberTools = { own: new Set(), shared: new Set(), confirm: new Set() };
  if (only && Array.isArray(agent.tools) && namesTool(agent.tools as string[], only)) return none;   // 손발에 이미 있다 — 더 셀 것이 없다
  const d = await readDefaultAgent();
  return d?.likeMember && d.id === Number(agent.id) ? memberTools({ asker: askerOf(run.requester), as: run.identity, only, confirm: confirmerOf(run) !== null }) : none;
}

/** 라이블리에 적거나 바꾸는 도구인가 — 모르는 도구는 적는 것으로 본다. */
async function writers(): Promise<(tool: string) => boolean> {
  const { toolCandidates } = await import("../../mcp/mcp-surface.js");
  const reads = new Set(toolCandidates().filter((c) => c.mutates === false).map((c) => c.name));
  return (t) => !reads.has(t);
}

/** only 를 주면 그 도구 하나를 판정하는 데 필요한 것만 읽는다(부를 때의 검사). */
export async function ceilingOf(agent: Row, run: Pick<RunRow, "runId" | "conversationId" | "agentId" | "requesterKey" | "identity" | "requesterMember" | "requester" | "audience">, only?: string): Promise<Ceiling> {
  const [{ RECORD_MCP_TOOL_NAMES, RECORD_TOOL_SPECS }, { toolRulesOf }, { liveGrants }] = await Promise.all([
    import("../../capabilities/record-spec.js"), import("../../org/store/harness-rules.js"), import("./access.js")]);
  const personal = run.identity.kind === "member";
  const [records, writes, can, denied, agentRules, personRules, grants, byDefault] = await Promise.all([
    only === undefined || isAgileTool(only) ? recordToolsHere(RECORD_MCP_TOOL_NAMES) : [...RECORD_MCP_TOOL_NAMES], writers(), grantableTools(), forbiddenToolsOfAgent(String(agent.key)), toolRulesOf({ agent: String(agent.key) }),
    personal ? toolRulesOf({ member: run.identity.memberId }) : Promise.resolve({ on: [] as string[], off: [] as string[], forbid: [] as string[] }), liveGrants(run), defaultsOf(agent, run, only)]);
  const forbidden = new Set([...denied, ...agentRules.forbid, ...personRules.forbid, ...(personal ? [OUTSIDE_WRITE] : [])]);
  const reads = new Set(RECORD_TOOL_SPECS.filter((s) => s.kind === "read").map((s) => s.name));
  const off = new Set([...agentRules.off, ...personRules.off]), shared = [...byDefault.shared].filter((t) => !off.has(t));
  const hands = [...(Array.isArray(agent.tools) ? (agent.tools as string[]) : []), ...[...byDefault.own].filter((t) => !off.has(t)), ...agentRules.on, ...personRules.on].map(currentToolName).filter((t) => can.has(t))
    .concat(grants.filter((g) => g.kind === "tool" || g.kind === "external_write").flatMap((g) => [...toolsOfCapability(g.capability)].map(currentToolName)));
  const mine = new Set(grants.filter((g) => g.kind === "act" && g.resource === ANY).map((g) => g.capability)), confirm = [...byDefault.confirm].filter((t) => !off.has(t));   // 대상이 적힌 act 는 확인 하나다 — 그 도구를 연 것이 아니다
  const held = (t: string): boolean => personal && writes(t) && !mine.has(t);
  const base = new Set<string>([...records.filter((t) => !personal || reads.has(t)), ...ALWAYS_TOOLS,
    ...hands.filter((t) => !held(t)), ...shared, ...confirm,
    ...(personal ? PERSONAL_READ_TOOLS.filter((t) => can.has(t) || t === "whoami") : [])]);
  const resourceOnly = new Set(grants.filter((g) => g.kind === "data").map((g) => g.capability).filter((t) => !base.has(t)));
  const lentOnly = new Set(grants.filter((g) => g.kind === "personal").map((g) => g.capability).filter((t) => !base.has(t)));
  const keep = (xs: Iterable<string>): Set<string> => new Set([...xs].filter((t) => !forbidden.has(t)));
  return { tools: keep([...base, ...resourceOnly, ...lentOnly]), resourceOnly: keep(resourceOnly), lentOnly: keep(lentOnly), forbidden, needsMe: keep(hands.filter((t) => held(t) && !base.has(t))), confirm: keep(confirm), borrows: grants.some((g) => g.kind === "data" || g.kind === "personal") };
}
