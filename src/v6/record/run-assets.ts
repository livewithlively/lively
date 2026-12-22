// 실행에 실리는 하네스 자산(#6666) — 시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅을 그 실행의 신원에 맞춰 고른다. 누구에게 가는지는 org/asset-visibility 가 정한다.
//   · 에이전트로 도는 실행(채널 · 자동화): 그 에이전트의 것만. 요청한 사람이 개인으로 켜 둔 것은 섞이지 않는다.
//   · 본인과의 1:1: 그 사람의 것과 그 에이전트의 것을 합친다. 같은 자산은 한 번만 — 이름이 같아도 id 가 다르면 다른 자산이다. 어느 한쪽에 금지된 것은 싣지 않는다.
//  시작 문구는 «이렇게 일하라» 는 글일 뿐이다. 하면 안 되는 일을 막는 것은 도구 상한 · 부를 때의 검사가 한다 — 문구를 빼거나 고쳐도 그 막기는 그대로다.
import { agentVisible, combineVisible, effectiveVisible, type HarnessRule } from "../../org/asset-visibility.js";
import { listOrgHarnessAssets, listAssetPrefs, type OrgHarnessAsset } from "../../org/store/harness-assets.js";
import { listOrgHooks, type OrgHook } from "../../org/store/hooks.js";
import { listSections } from "../../org/store/sections.js";
import { listHarnessRules, ruleKey, rulesFor, toolRulesOf, type RuleAssetKind } from "../../org/store/harness-rules.js";
import type { PolicyAsset, RunSkill } from "../../agent-runtime/contract.js";
import { subagentTools } from "./run-kit.js";

const KINDS: readonly RuleAssetKind[] = ["opening", "skill", "subagent", "command", "hook"];
/**
 * 배정받았어도 실행에 실리지 않는 까닭. 설정 화면이 이것을 그대로 말한다 — 통제하려고 훅을 배정해 두고 막힌다고 믿는 일이 없게.
 *  paired_hook 함께 돌아야 하는 훅(위험 통제)이 실리지 않는 스킬 — 통제 없이 절차만 실리지 않게 · person_only 사람만 부르게 한 것 · other_harness 다른 AI 도구 전용 · empty 본문 없음 ·
 *  unread_tools 서브에이전트에 도구를 적었는데 읽을 이름이 하나도 없다 — 그대로 실으면 모든 도구를 갖는다 ·
 *  session_hook 세션의 시작 · 끝 · 사람의 말에 붙는 훅 — 사람의 작업 세션을 보고 쓴 것이라(이름 짓기 · 기록 재촉) 그 에이전트에게 따로 배정한 것만 싣는다
 */
export type NotCarried = "paired_hook" | "person_only" | "other_harness" | "empty" | "unread_tools" | "session_hook";
const assetNotCarried = (a: OrgHarnessAsset): NotCarried | null => (!a.body.trim() ? "empty" : !["all", "claude"].includes(a.harness) ? "other_harness"
  : a.kind === "subagent" ? (subagentTools(a.frontmatter?.tools) === null ? "unread_tools" : null) : String(a.frontmatter?.["disable-model-invocation"]) === "true" ? "person_only" : null);
/** 도구를 부를 때 붙는 훅 — 컴퓨터를 쓰는 실행에서 사람의 세션과 같이 막고 살핀다. */
const TOOL_EVENTS: ReadonlySet<string> = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);
const hookNotCarried = (h: OrgHook, direct: boolean): NotCarried | null => (!h.source_code.trim() ? "empty" : !["all", "claude"].includes(h.harness) ? "other_harness" : !TOOL_EVENTS.has(h.event) && !direct ? "session_hook" : null);

/** 파일로 깔 때 쓰는 원본 — 서브에이전트 · 커맨드의 머리글과 훅의 붙는 자리(run-kit). */
export type AssetSource = { asset: OrgHarnessAsset } | { hook: OrgHook };
export interface RunAsset extends PolicyAsset { /** 화면 · 목록에 보일 이름 */ label: string; /** 글로 실을 수 있는 것(시작 문구 · 스킬 …)의 본문 */ body: string; description: string; notCarried: NotCarried | null; source?: AssetSource; /** 함께 돌아야 하는 훅 */ pairedHook?: string }

interface Candidate { notCarried: NotCarried | null; kind: Exclude<RuleAssetKind, "tool">; id: string; version: string; label: string; body: string; description: string; enabled: boolean; targetMembers: string[] | null; owner: string | null; override: boolean | null; pairedHook?: string | null; source?: AssetSource }

async function candidates(agentKey: string, member: string | null): Promise<Candidate[]> {
  const [{ isLockedSection }, { effectiveHooks }] = await Promise.all([import("../../org/delivery/knowledge-index.js"), import("../../org/delivery/seed-hook-lock.js")]);
  const [sections, assets, rows, prefs, own] = await Promise.all([listSections(), listOrgHarnessAssets(), listOrgHooks(), member ? listAssetPrefs({ member_id: member }) : Promise.resolve([]), listHarnessRules({ kind: "hook", subject: { kind: "agent", id: agentKey } })]);
  //  제품이 심은 훅의 본문은 코드가 주인이다 — 구성원의 컴퓨터가 받는 것과 같은 본문을 싣는다.
  const hooks = effectiveHooks(rows), direct = new Set(own.filter((r) => r.rule === "on" || r.rule === "require").map((r) => r.asset_id));
  const pref = new Map(prefs.map((p) => [`${p.target_kind}:${p.ref_id}`, p.state]));
  return [
    //  제품이 싣는 사용 안내(세션 · 워크트리 · 화면 쓰는 법)는 사람의 작업 세션을 위한 글이라 실행에는 싣지 않는다 — 워크스페이스가 적은 문구만.
    ...sections.filter((s) => !isLockedSection(s.section) && s.body_md.trim()).map((s): Candidate => ({ notCarried: null, kind: "opening", id: s.section, version: String(s.version), label: s.section, body: s.body_md, description: "", enabled: true, targetMembers: null, owner: null, override: null })),
    ...assets.map((a): Candidate => ({ notCarried: assetNotCarried(a), source: { asset: a }, kind: a.kind, id: a.id, version: String(a.version), label: a.label || a.id, body: a.body, description: a.description, enabled: a.enabled, targetMembers: a.target_members, owner: a.agent_key ?? null, pairedHook: a.paired_hook_id,
      override: pref.get(`harness_asset:${a.id}`) ?? null })),
    ...hooks.map((h): Candidate => ({ notCarried: hookNotCarried(h, direct.has(h.id) || h.agent_key === agentKey), source: { hook: h }, kind: "hook", id: h.id, version: String(h.version), label: h.label || h.id, body: "", description: h.note ?? "", enabled: h.enabled, targetMembers: h.target_members, owner: h.agent_key ?? null, override: pref.get(`org_hook:${h.id}`) ?? null })),
  ];
}

/** 이 실행에 실릴 자산 — 차례는 종류 · 저장된 차례 그대로. member 를 주면(본인과의 1:1) 그 사람의 것을 합친다. */
export async function runAssetsOf(agent: { key: string; isDefault: boolean }, member: string | null): Promise<RunAsset[]> {
  const [list, forAgent, forMember] = await Promise.all([candidates(agent.key, member), rulesFor({ agent: agent.key, likePeople: agent.isDefault }, KINDS), member ? rulesFor({ member }, KINDS) : Promise.resolve(new Map<string, HarnessRule>())]);
  const seen = new Set<string>();
  const out: RunAsset[] = [];
  const needsHook = new Map<string, string>();
  for (const c of list) {
    const k = ruleKey(c.kind, c.id);
    if (seen.has(k)) continue;
    const ar = forAgent.get(k) ?? null, mr = forMember.get(k) ?? null;
    const a = { on: agentVisible({ enabled: c.enabled, targetMembers: c.targetMembers, owner: c.owner, agent: agent.key, isDefault: agent.isDefault, rule: ar }), rule: ar };
    //  주인 에이전트가 있는 자산은 사람 쪽에서는 켜지지 않는다(그 에이전트의 것이다).
    const m = member ? { on: c.owner === null && effectiveVisible({ enabled: c.enabled, targetMembers: c.targetMembers, memberId: member, override: c.override, rule: mr }), rule: mr } : { on: false, rule: null };
    if (!combineVisible(a, m)) continue;
    seen.add(k);
    if (c.pairedHook) needsHook.set(k, c.pairedHook);
    out.push({ kind: c.kind, id: c.id, version: c.version, label: c.label, body: c.body, description: c.description, notCarried: c.notCarried, source: c.source, ...(c.pairedHook ? { pairedHook: c.pairedHook } : {}) });
  }
  //  짝훅(위험 통제)이 배정되지 않은 스킬은 뺀다 — 통제 없이 절차만 실리지 않게. 배정됐지만 실리지 않는 훅이면 까닭을 밝힌다.
  const runs = new Set(out.filter((a) => a.kind === "hook" && !a.notCarried).map((a) => a.id));
  return out.filter((a) => { const h = needsHook.get(ruleKey(a.kind, a.id)); return !h || seen.has(ruleKey("hook", h)); }).map((a) => (a.pairedHook && !a.notCarried && !runs.has(a.pairedHook) ? { ...a, notCarried: "paired_hook" as const } : a));
}

/**
 * 작업 컨테이너에 파일로 깔 스킬(뺄 것은 NotCarried). 이미 고른 자산이 있으면 on 으로 준다.
 *  머리글(frontmatter)의 나머지 — 허용 도구 · 훅 · 모델 — 는 넘기지 않는다. 실행의 도구와 계정은 정책이 정한다.
 *  computer = 컴퓨터를 쓰는 실행인가(run-setup). 아니면 훅이 돌지 않으므로, 함께 돌아야 하는 훅이 있는 스킬은 싣지 않는다.
 */
export async function runSkillsOf(agent: { key: string; isDefault: boolean }, member: string | null, computer: boolean, on?: readonly RunAsset[]): Promise<RunSkill[]> {
  return (on ?? (await runAssetsOf(agent, member))).filter((a) => a.kind === "skill" && !a.notCarried && (computer || !a.pairedHook)).map((a) => ({ id: a.id, description: a.description, body: a.body }));
}

export interface AgentAssetRow { kind: Candidate["kind"]; id: string; label: string; description: string; on: boolean; rule: HarnessRule | null; own_rule: HarnessRule | null; own: boolean; some_members: boolean; not_carried: NotCarried | null }
/**
 * 설정 화면이 보이는 «이 에이전트가 받는 것» — 받을 수 있는 자산 전부와 지금 받는지. 본문은 싣지 않는다. 다른 에이전트의 것 · 모두에게 꺼 둔 것은 빠진다.
 *  on 은 배정이 정한 «받는다» 이고, 받아도 실행에 실리지 않으면 not_carried 가 까닭이다.
 *  rule 은 지금 먹는 규칙, own_rule 은 이 에이전트에게 직접 적은 규칙이다 — 둘이 다르면 «모두 · 에이전트 전체» 에 적은 규칙이 정한 것이다.
 */
export async function agentAssets(agent: { key: string; isDefault: boolean }): Promise<{ assets: AgentAssetRow[]; tools: { on: string[]; forbid: string[] } }> {
  const [list, rules, direct, tools] = await Promise.all([candidates(agent.key, null), rulesFor({ agent: agent.key, likePeople: agent.isDefault }, KINDS), listHarnessRules({ subject: { kind: "agent", id: agent.key } }), toolRulesOf({ agent: agent.key })]);
  const own = new Map(direct.map((r) => [ruleKey(r.asset_kind, r.asset_id), r.rule]));
  const mine = list.filter((c) => c.enabled && (c.owner === null || c.owner === agent.key)), ruleOf = (c: Candidate): HarnessRule | null => rules.get(ruleKey(c.kind, c.id)) ?? null;
  const onOf = (c: Candidate): boolean => agentVisible({ enabled: c.enabled, targetMembers: c.targetMembers, owner: c.owner, agent: agent.key, isDefault: agent.isDefault, rule: ruleOf(c) });
  const runs = new Set(mine.filter((c) => c.kind === "hook" && !c.notCarried && onOf(c)).map((c) => c.id));
  const assets = mine.map((c): AgentAssetRow => ({ kind: c.kind, id: c.id, label: c.label, description: c.description, rule: ruleOf(c), own_rule: own.get(ruleKey(c.kind, c.id)) ?? null, own: c.owner !== null, some_members: !!c.targetMembers?.length,
    not_carried: c.notCarried ?? (c.pairedHook && !runs.has(c.pairedHook) ? "paired_hook" : null), on: onOf(c) }));
  return { assets, tools };
}
