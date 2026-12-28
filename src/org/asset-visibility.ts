// #699 per-member 유효 가시성 규칙 — 단일 진실원천(SoT).
//  하네스 자산(org_harness_asset)·커스텀 훅(org_hook)이 특정 멤버에게 배포되는지 결정하는 규칙.
//  ⚠ 판정은 이 파일 하나다 — store.listEnabledAssets / listEnabledHooks(실제로 배포되는 것) · me_assets_get(내 화면) · org_asset_members(관리 화면) ·
//   실행 정책(v6/record/run-assets)이 모두 이 함수를 부른다. 종전엔 SQL 과 JS 에 같은 규칙이 두 벌 있었다.
//
//  층(위가 이긴다)
//   ① enabled=false            무조건 미배포(마스터킬)
//   ② 배정 규칙 forbid(금지)     그 신원에게 배포하지 않는다 — 본인도 못 켠다
//   ③ 배정 규칙 require(필수)    늘 배포한다 — 본인도 못 끈다
//   ④ 개인 오버라이드            본인이 고른 값(true=켬 · false=끔)
//   ⑤ 배정 규칙 on · off        관리자가 정한 기본값. 더 좁게 적은 것이 이긴다(그 사람 · 그 에이전트 > 팀 > 사람 전체 · 에이전트 전체 > 모두)
//   ⑥ 종전 정책(target_members)  NULL/빈=전원, 배열=그 멤버 포함 시만(익명/미지=제외)
//  규칙이 하나도 없으면 ① · ④ · ⑥ 뿐이라 종전과 같다.

// 관리자 정책 기본값만으로 이 멤버가 대상인가 (오버라이드 무시).
export function targetsMember(targetMembers: string[] | null | undefined, memberId: string | null): boolean {
  if (!targetMembers || targetMembers.length === 0) return true; // NULL/빈 = 전원
  return memberId !== null && targetMembers.includes(memberId);  // 지정 = 포함 시만(익명 제외)
}

// 최종 유효 가시성 — 마스터킬 → 금지 → 필수 → 오버라이드 → 배정 기본값 → 종전 정책 기본값 순.
export function effectiveVisible(opts: {
  enabled: boolean;
  targetMembers: string[] | null | undefined;
  memberId: string | null;
  override: boolean | null; // org_asset_pref.state, 없으면 null
  rule?: HarnessRule | null; // 그 신원에게 정해진 배정 규칙(resolveRule), 없으면 종전과 같다
}): boolean {
  if (!opts.enabled) return false;                 // 마스터킬
  if (opts.rule === "forbid") return false;
  if (opts.rule === "require") return true;
  if (opts.override !== null) return opts.override; // 개인 오버라이드 우선
  if (opts.rule === "on" || opts.rule === "off") return opts.rule === "on";
  return targetsMember(opts.targetMembers, opts.memberId); // 정책 기본값
}

// ── 신원별 배정 규칙(#6666 · org_harness_rule) ─────────────────────────────────────────────────
export type HarnessRule = "forbid" | "require" | "on" | "off";
export type RuleSubject = "all" | "people" | "agents" | "team" | "member" | "agent";
export interface AssetRule { subject_kind: RuleSubject; subject_id: string; rule: HarnessRule }
/** 배정을 받는 신원 — 사람이거나 에이전트다(둘 다는 아니다). 둘이 함께 일하는 1:1 대화는 각자 정한 뒤 combineVisible 로 합친다. */
//  likePeople — 사람에게 기본으로 적용되는 것을 함께 받는다. 시작 문구 · 스킬 · 훅은 모든 에이전트가 그렇다(#6818 — 바깥의 일은 아니다: v6/record/policy.likesPeople). 도구는 v6/record/member-tools 가 따로 센다.
export type HarnessIdentity = { member: string; teams: readonly string[] } | { agent: string; likePeople?: boolean };

const SPECIFICITY: Readonly<Record<RuleSubject, number>> = { all: 0, people: 1, agents: 1, team: 2, member: 3, agent: 3 };
function subjectMatches(r: AssetRule, who: HarnessIdentity): boolean {
  switch (r.subject_kind) {
    case "all": return true;
    case "people": return "member" in who;
    case "agents": return "agent" in who;
    case "team": return "member" in who && who.teams.includes(r.subject_id);
    case "member": return "member" in who && who.member === r.subject_id;
    case "agent": return "agent" in who && who.agent === r.subject_id;
  }
}
/**
 * 자산 하나의 규칙들 가운데 이 신원에게 정해진 것 — 없으면 null.
 *  금지는 어디에 적혀 있든 이긴다(좁은 «켬» 으로 전체 금지를 푸는 길이 없다). 그다음 필수. 기본값(on · off)은 더 좁게 적은 것이 이기고, 같은 좁기에서 갈리면(두 팀) 켠 쪽이다.
 *  에이전트(likePeople)는 에이전트에게 적은 기본값이 없으면 «사람 전체» 에 적은 것을 따른다. 따르는 것은 기본값이다 — 사람에게 필수면 켬, 금지면 끔이고, 에이전트에게 따로 적으면 그것이 이긴다
 *   (사람만 막고 에이전트에게는 맡기는 배정을 적을 수 있게).
 */
export function resolveRule(rules: readonly AssetRule[], who: HarnessIdentity): HarnessRule | null {
  const mine = rules.filter((r) => subjectMatches(r, who));
  if (mine.some((r) => r.rule === "forbid")) return "forbid";
  if (mine.some((r) => r.rule === "require")) return "require";
  const defaults = mine.filter((r) => r.rule === "on" || r.rule === "off");
  const top = Math.max(-1, ...defaults.map((r) => SPECIFICITY[r.subject_kind]));
  if ("agent" in who && who.likePeople && top < SPECIFICITY.agents) {
    const people = rules.find((r) => r.subject_kind === "people");
    if (people) return people.rule === "on" || people.rule === "require" ? "on" : "off";
  }
  if (!defaults.length) return null;
  return defaults.some((r) => SPECIFICITY[r.subject_kind] === top && r.rule === "on") ? "on" : "off";
}
/** 본인이 켜고 끌 수 있나 — 금지 · 필수로 정해진 것은 못 바꾼다. */
export const ruleLocked = (rule: HarnessRule | null | undefined): boolean => rule === "forbid" || rule === "require";

/**
 * 에이전트에게 실리나. 규칙이 정한 것이 없으면 새로 들어온 구성원 한 명과 같다(#6818): 구성원 모두에게 가는 자산은 모든 에이전트가 받고, 몇 사람만 받는 자산은 받지 않는다.
 *  주인 에이전트가 있는 자산은 그 에이전트에게만 간다. likePeople 이 false 면 구성원과 같은 기본값을 받지 않는 자리다 — 그 에이전트의 것과 배정한 것만 받는다.
 */
export function agentVisible(opts: { enabled: boolean; targetMembers: string[] | null | undefined; owner: string | null; agent: string; rule: HarnessRule | null; likePeople?: boolean }): boolean {
  if (!opts.enabled || opts.rule === "forbid") return false;
  //  다른 에이전트가 주인인 자산은 «모두 · 에이전트 전체» 에 켠 배정으로도 실리지 않는다 — 그 에이전트만의 절차다.
  if (opts.owner !== null && opts.owner !== opts.agent) return false;
  if (opts.rule === "require" || opts.rule === "on") return true;
  if (opts.rule === "off") return false;
  return opts.owner !== null || opts.likePeople !== false && (!opts.targetMembers || opts.targetMembers.length === 0);
}

/** 사람과 에이전트가 함께 일하는 1:1 대화 — 둘 중 하나라도 금지면 없고, 아니면 어느 쪽이든 켜져 있으면 있다. 같은 자산은 한 번만 실린다(부르는 쪽이 id 로 센다). */
export const combineVisible = (a: { on: boolean; rule: HarnessRule | null }, b: { on: boolean; rule: HarnessRule | null }): boolean =>
  a.rule !== "forbid" && b.rule !== "forbid" && (a.on || b.on);
