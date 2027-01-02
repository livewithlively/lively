// 실행에 실리는 하네스 자산(#6666) — 시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅을 그 실행의 신원에 맞춰 고른다. 누구에게 가는지는 org/asset-visibility 가 정한다.
//   · 에이전트로 도는 실행(채널 · 자동화): 구성원 모두가 받는 것과 그 에이전트의 것. 요청한 사람이 개인으로 켜 둔 것은 섞이지 않는다.
//     다른 조직 사람이 보거나 구성원이 맡기지 않은 일이면 그 에이전트의 것만이다 — 워크스페이스의 절차 글이 바깥으로 나가지 않게(policy.likesPeople 이 정한다).
//   · 본인과의 1:1: 그 사람의 것과 그 에이전트의 것을 합친다. 같은 자산은 한 번만 — 이름이 같아도 id 가 다르면 다른 자산이다. 어느 한쪽에 금지된 것은 싣지 않는다.
//  시작 문구는 «이렇게 일하라» 는 글일 뿐이다. 하면 안 되는 일을 막는 것은 도구 상한 · 부를 때의 검사가 한다 — 문구를 빼거나 고쳐도 그 막기는 그대로다.
import { agentVisible, combineVisible, effectiveVisible, type HarnessRule } from "../../org/asset-visibility.js";
import { inlineAssetFiles, listOrgHarnessAssets, listAssetPrefs, type OrgHarnessAsset } from "../../org/store/harness-assets.js";
import { listAgentHooks, listOrgHooks, type OrgHook } from "../../org/store/hooks.js";
import { listSections } from "../../org/store/sections.js";
import { productChoices } from "../../apps/product-choices.js";
import { listHarnessRules, ruleKey, rulesFor, toolRulesOf, type RuleAssetKind } from "../../org/store/harness-rules.js";
import type { KitAbility, PolicyAsset, RunSkill } from "../../agent-runtime/contract.js";
import { subagentTools } from "./run-kit.js";

const KINDS: readonly RuleAssetKind[] = ["opening", "skill", "subagent", "command", "hook"];
/**
 * 배정받았어도 실행에 실리지 않는 까닭. 설정 화면이 이것을 그대로 말한다 — 통제하려고 훅을 배정해 두고 막힌다고 믿는 일이 없게.
 *  paired_hook 함께 돌아야 하는 훅(위험 통제)이 실리지 않는 스킬 — 통제 없이 절차만 실리지 않게 · person_only 사람만 부르게 한 것 · other_harness 다른 AI 도구 전용 · empty 본문 없음 ·
 *  unread_tools 서브에이전트에 도구를 적었는데 읽을 이름이 하나도 없다 — 그대로 실으면 모든 도구를 갖는다 ·
 *  session_hook 세션의 시작 · 끝 · 사람의 말에 붙는 훅과 라이블리가 심은 훅 — 사람의 작업 세션을 보고 쓴 것이라(이름 짓기 · 기록 재촉 · 프로젝트 폴더 맞추기) 그 에이전트에게 따로 배정한 것만 싣는다.
 *    심은 훅은 도구에 붙는 것도 홈에 있는 라이블리 토큰으로 일한다(#6818 — 2026-12-25 가짜 서버로 재 봄). 중앙의 실행에는 그 토큰이 없어 도구를 부를 때마다 시간만 쓰고(넷에 0.6초),
 *    사람의 컴퓨터에서 도는 실행에서는 그 컴퓨터 주인의 토큰으로 라이블리를 부르고 에이전트에게 «새 프로젝트를 만들어 이 세션을 붙이라» 고 말한다.
 */
export type NotCarried = "paired_hook" | "person_only" | "other_harness" | "empty" | "unread_tools" | "session_hook";
type JobHarness = NonNullable<KitAbility["harness"]>;
const assetNotCarried = (a: OrgHarnessAsset, harness: JobHarness): NotCarried | null => (!a.body.trim() ? "empty" : a.harness !== "all" && a.harness !== harness ? "other_harness"
  : a.kind === "subagent" ? (subagentTools(a.frontmatter?.tools) === null ? "unread_tools" : null) : String(a.frontmatter?.["disable-model-invocation"]) === "true" ? "person_only" : null);
/** 도구를 부를 때 붙는 훅 — 컴퓨터를 쓰는 실행에서 사람의 세션과 같이 막고 살핀다. */
const TOOL_EVENTS: ReadonlySet<string> = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);
const hookNotCarried = (h: OrgHook, seeded: boolean, direct: boolean, harness: JobHarness): NotCarried | null => (!h.source_code.trim() ? "empty" : h.harness !== "all" && h.harness !== harness ? "other_harness" : (seeded || !TOOL_EVENTS.has(h.event)) && !direct ? "session_hook" : null);

/** 파일로 깔 때 쓰는 원본 — 서브에이전트 · 커맨드의 머리글과 훅의 붙는 자리(run-kit). */
export type AssetSource = { asset: OrgHarnessAsset } | { hook: OrgHook };
export interface RunAsset extends PolicyAsset { /** 화면 · 목록에 보일 이름 */ label: string; /** 글로 실을 수 있는 것(시작 문구 · 스킬 …)의 본문 */ body: string; description: string; notCarried: NotCarried | null; source?: AssetSource; /** 함께 돌아야 하는 훅 */ pairedHook?: string; /** 꼭 돌아야 하는 훅 — 이 에이전트에게 정해 주었거나 필수로 정한 것. 모두의 기본값으로 온 훅이면 없다. */ must?: boolean }

interface Candidate { notCarried: NotCarried | null; kind: Exclude<RuleAssetKind, "tool">; id: string; version: string; label: string; body: string; description: string; enabled: boolean; targetMembers: string[] | null; owner: string | null; override: boolean | null; pairedHook?: string | null; source?: AssetSource; /** 에이전트(이 에이전트 · 에이전트 전체)나 1:1 의 그 사람을 짚어 켠 훅 */ chosen?: boolean }

async function candidates(agentKey: string, member: string | null, harness: JobHarness = "claude", hooksOnly?: readonly OrgHook[]): Promise<Candidate[]> {
  const [{ isLockedSection }, { effectiveHooks, isSeedHook }] = await Promise.all([import("../../org/delivery/knowledge-index.js"), import("../../org/delivery/seed-hook-lock.js")]);
  const [sections, assets, rows, prefs, own] = await Promise.all([hooksOnly ? [] : listSections(), hooksOnly ? [] : listOrgHarnessAssets(),
    hooksOnly ? listAgentHooks(agentKey).then((mine) => [...hooksOnly, ...mine]) : listOrgHooks(), member ? listAssetPrefs({ member_id: member }) : Promise.resolve([]), listHarnessRules({ kind: "hook" })]);
  //  제품이 심은 훅의 본문은 코드가 주인이다 — 구성원의 컴퓨터가 받는 것과 같은 본문을 싣는다.
  const hooks = effectiveHooks(rows), chosen = own.filter((r) => (r.rule === "on" || r.rule === "require") && (r.subject_kind === "agents" || (r.subject_kind === "agent" && r.subject_id === agentKey) || (member !== null && r.subject_kind === "member" && r.subject_id === member))),
    direct = new Set(chosen.filter((r) => r.subject_kind === "agent").map((r) => r.asset_id)), picked = new Set(chosen.map((r) => r.asset_id));
  const pref = new Map(prefs.map((p) => [`${p.target_kind}:${p.ref_id}`, p.state]));
  //  모두의 기본값이 아니라 누군가 이 자리를 짚어 켠 훅 — 그 사람에게만 가게 한 훅과 본인이 켠 훅도 그렇다. 싣지 못하면 말없이 빼지 않고 실행을 멈춘다(withoutDefaultHooks).
  const pickedHook = (h: OrgHook): boolean => picked.has(h.id) || (member !== null && (h.target_members?.includes(member) === true || pref.get(`org_hook:${h.id}`) === true));
  return [
    //  제품이 싣는 사용 안내(세션 · 워크트리 · 화면 쓰는 법)는 사람의 작업 세션을 위한 글이라 실행에는 싣지 않는다 — 워크스페이스가 적은 문구만.
    ...sections.filter((s) => !isLockedSection(s.section) && s.body_md.trim()).map((s): Candidate => ({ notCarried: null, kind: "opening", id: s.section, version: String(s.version), label: s.section, body: s.body_md, description: "", enabled: true, targetMembers: null, owner: null, override: null })),
    ...assets.map((a): Candidate => ({ notCarried: assetNotCarried(a, harness), source: { asset: a }, kind: a.kind, id: a.id, version: String(a.version), label: a.label || a.id, body: a.body, description: a.description, enabled: a.enabled, targetMembers: a.target_members, owner: a.agent_key ?? null, pairedHook: a.paired_hook_id,
      override: pref.get(`harness_asset:${a.id}`) ?? null })),
    ...hooks.map((h): Candidate => ({ notCarried: hookNotCarried(h, isSeedHook(h.id), direct.has(h.id) || h.agent_key === agentKey, harness), source: { hook: h }, kind: "hook", chosen: pickedHook(h), id: h.id, version: String(h.version), label: h.label || h.id, body: "", description: h.note ?? "", enabled: h.enabled, targetMembers: h.target_members, owner: h.agent_key ?? null, override: pref.get(`org_hook:${h.id}`) ?? null })),
  ];
}

/** 이 실행에 실릴 자산 — 차례는 종류 · 저장된 차례 그대로. member 를 주면(본인과의 1:1) 그 사람의 것을 합친다. likePeople 이 false 면 구성원과 같은 기본값을 뺀다.
 *  hooksOnly 는 훅만 고를 때 준다. 부르는 쪽이 이미 읽은 공용 훅이다. 여기에 그 에이전트의 훅만 더 읽고, 시작 문구와 스킬은 읽지 않는다. */
export async function runAssetsOf(agent: string, member: string | null, likePeople = true, harness: JobHarness = "claude", hooksOnly?: readonly OrgHook[]): Promise<RunAsset[]> {
  const [products,list, forAgent, forMember] = await Promise.all([productChoices(agent),candidates(agent, member, harness, hooksOnly), rulesFor({ agent, likePeople }, KINDS), member ? rulesFor({ member }, KINDS) : Promise.resolve(new Map<string, HarnessRule>())]);
  const seen = new Set<string>(), mustRun = new Set(list.filter((c) => c.kind === "hook" && (c.chosen || c.owner === agent || [forAgent, forMember].some((r) => r.get(ruleKey("hook", c.id)) === "require"))).map((c) => c.id));
  const out: RunAsset[] = [];
  const needsHook = new Map<string, string>();
  for (const c of list) {
    const k = ruleKey(c.kind, c.id);
    if (seen.has(k) || (!c.owner && !products.asset(c.kind,c.id))) continue;
    const ar = forAgent.get(k) ?? null, mr = forMember.get(k) ?? null;
    const a = { on: agentVisible({ enabled: c.enabled, targetMembers: c.targetMembers, owner: c.owner, agent, rule: ar, likePeople }), rule: ar };
    //  주인 에이전트가 있는 자산은 사람 쪽에서는 켜지지 않는다(그 에이전트의 것이다).
    const m = member ? { on: c.owner === null && effectiveVisible({ enabled: c.enabled, targetMembers: c.targetMembers, memberId: member, override: c.override, rule: mr }), rule: mr } : { on: false, rule: null };
    if (!combineVisible(a, m)) continue;
    seen.add(k);
    if (c.pairedHook) needsHook.set(k, c.pairedHook);
    out.push({ kind: c.kind, id: c.id, version: c.version, label: c.label, body: c.body, description: c.description, notCarried: c.notCarried, source: c.source, ...(c.pairedHook ? { pairedHook: c.pairedHook } : {}), ...(c.kind === "hook" && mustRun.has(c.id) ? { must: true } : {}) });
  }
  //  짝훅(위험 통제)이 배정되지 않은 스킬은 뺀다 — 통제 없이 절차만 실리지 않게. 배정됐지만 실리지 않는 훅이면 까닭을 밝힌다.
  const runs = new Set(out.filter((a) => a.kind === "hook" && !a.notCarried).map((a) => a.id));
  return out.filter((a) => { const h = needsHook.get(ruleKey(a.kind, a.id)); return !h || seen.has(ruleKey("hook", h)); }).map((a) => (a.pairedHook && !a.notCarried && !runs.has(a.pairedHook) ? { ...a, notCarried: "paired_hook" as const } : a));
}

/**
 * 훅을 부르지 못하는 AI 도구(코덱스)로 도는 실행에 실을 것(#6818). 사람과 같은 기본값으로 온 훅은 빼고, 그 훅과 함께 돌아야 하는 스킬도 뺀다 — 통제 없이 절차만 실리지 않게.
 *  꼭 돌아야 하는 훅(must)은 그대로 둔다: 판을 세우는 쪽(agent-jobs/service)이 그것을 보고 실행을 멈춘다. 기본값 때문에 모든 에이전트의 ChatGPT 실행이 멈추지 않게 하는 자리다.
 */
export function withoutDefaultHooks(assets: readonly RunAsset[]): { assets: RunAsset[]; left: string[] } {
  const left = new Set(assets.filter((a) => a.kind === "hook" && !a.notCarried && !a.must).map((a) => a.id));
  return { left: [...left], assets: assets.filter((a) => !(a.kind === "hook" ? left.has(a.id) : a.pairedHook && left.has(a.pairedHook))) };
}

/**
 * 작업 컨테이너에 파일로 깔 스킬(뺄 것은 NotCarried). 이미 고른 자산이 있으면 on 으로 준다.
 *  머리글(frontmatter)의 나머지 — 허용 도구 · 훅 · 모델 — 는 넘기지 않는다. 실행의 도구와 계정은 정책이 정한다.
 *  computer = 컴퓨터를 쓰는 실행인가(run-setup). 아니면 훅이 돌지 않으므로, 함께 돌아야 하는 훅이 있는 스킬은 싣지 않는다.
 */
export async function runSkillsOf(agent: string, member: string | null, computer: boolean, on?: readonly RunAsset[]): Promise<RunSkill[]> {
  const skills = (on ?? (await runAssetsOf(agent, member))).filter((a) => a.kind === "skill" && !a.notCarried && (computer || !a.pairedHook));
  return (await inlineAssetFiles(skills, (a) => "asset" in (a.source ?? {}) && !!(a.source as { asset: OrgHarnessAsset }).asset.file_count)).map((a) => ({ id: a.id, description: a.description, body: a.body }));
}

export interface AgentAssetRow { kind: Candidate["kind"]; id: string; label: string; description: string; on: boolean; rule: HarnessRule | null; own_rule: HarnessRule | null; own: boolean; some_members: boolean; not_carried: NotCarried | null }
/**
 * 설정 화면이 보이는 «이 에이전트가 받는 것» — 받을 수 있는 자산 전부와 지금 받는지. 본문은 싣지 않는다. 다른 에이전트의 것 · 모두에게 꺼 둔 것은 빠진다.
 *  on 은 배정이 정한 «받는다» 이고, 받아도 실행에 실리지 않으면 not_carried 가 까닭이다.
 *  rule 은 지금 먹는 규칙, own_rule 은 이 에이전트에게 직접 적은 규칙이다 — 둘이 다르면 «모두 · 에이전트 전체» 에 적은 규칙이 정한 것이다.
 */
export async function agentAssets(agent: string): Promise<{ assets: AgentAssetRow[]; tools: { on: string[]; forbid: string[] } }> {
  const [products,list, rules, direct, tools] = await Promise.all([productChoices(agent),candidates(agent, null), rulesFor({ agent, likePeople: true }, KINDS), listHarnessRules({ subject: { kind: "agent", id: agent } }), toolRulesOf({ agent })]);
  const own = new Map(direct.map((r) => [ruleKey(r.asset_kind, r.asset_id), r.rule]));
  const mine = list.filter((c) => c.enabled && (c.owner === null || c.owner === agent)), ruleOf = (c: Candidate): HarnessRule | null => rules.get(ruleKey(c.kind, c.id)) ?? null;
  const onOf = (c: Candidate): boolean => (c.owner!==null || products.asset(c.kind,c.id)) && agentVisible({ enabled: c.enabled, targetMembers: c.targetMembers, owner: c.owner, agent, rule: ruleOf(c) });
  const runs = new Set(mine.filter((c) => c.kind === "hook" && !c.notCarried && onOf(c)).map((c) => c.id));
  const assets = mine.map((c): AgentAssetRow => ({ kind: c.kind, id: c.id, label: c.label, description: c.description, rule: ruleOf(c), own_rule: own.get(ruleKey(c.kind, c.id)) ?? null, own: c.owner !== null, some_members: !!c.targetMembers?.length,
    not_carried: c.notCarried ?? (c.pairedHook && !runs.has(c.pairedHook) ? "paired_hook" : null), on: onOf(c) }));
  return { assets, tools };
}
