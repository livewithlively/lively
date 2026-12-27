// #699 per-member 유효 가시성 규칙 진리표 — DB 없이 도는 순수 로직.
//  배포(listEnabledAssets · listEnabledHooks) · 내 화면(me_assets_get) · 관리 화면(org_asset_members) · 실행 정책이 모두 이 함수를 부른다.
//  실행: npm run build && node dist/org/asset-visibility.test.js
import assert from "node:assert/strict";
import { agentVisible, combineVisible, effectiveVisible, resolveRule, ruleLocked, targetsMember, type AssetRule, type HarnessRule } from "./asset-visibility.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };
const ev = (enabled: boolean, targetMembers: string[] | null, memberId: string | null, override: boolean | null) =>
  effectiveVisible({ enabled, targetMembers, memberId, override });

// ── targetsMember (관리자 정책 기본값) ──
{
  assert.equal(targetsMember(null, "yoon"), true);       // NULL = 전원
  assert.equal(targetsMember([], "yoon"), true);         // 빈 = 전원
  assert.equal(targetsMember(["yoon"], "yoon"), true);   // 지정 + 포함
  assert.equal(targetsMember(["alice"], "yoon"), false); // 지정 + 미포함
  assert.equal(targetsMember(["yoon"], null), false);    // 지정 + 익명 = 제외(안전 기본)
  assert.equal(targetsMember(null, null), true);         // NULL + 익명 = 전원
  ok("targetsMember: NULL/빈=전원, 지정=포함시만, 익명은 지정에서 제외");
}

// ── effectiveVisible: 마스터킬(enabled=false) ──
{
  assert.equal(ev(false, null, "yoon", null), false);    // 전원 대상이어도 꺼짐
  assert.equal(ev(false, null, "yoon", true), false);    // 오버라이드 on 이어도 마스터킬 이김
  assert.equal(ev(false, ["yoon"], "yoon", true), false);
  ok("effectiveVisible: enabled=false 는 마스터킬(오버라이드도 못 켬)");
}

// ── effectiveVisible: 개인 오버라이드 우선 ──
{
  // opt-out: 전원 대상인데 본인만 끔
  assert.equal(ev(true, null, "yoon", false), false);
  assert.equal(ev(true, [], "yoon", false), false);
  // opt-in: 대상 아닌데 본인만 켬(카나리 밖 멤버가 자발 opt-in)
  assert.equal(ev(true, ["alice"], "yoon", true), true);
  assert.equal(ev(true, null, "yoon", true), true);
  ok("effectiveVisible: 오버라이드가 정책 기본값을 덮는다(opt-out/opt-in)");
}

// ── effectiveVisible: 오버라이드 없으면 정책 기본값 ──
{
  assert.equal(ev(true, null, "yoon", null), true);       // 전원
  assert.equal(ev(true, [], "yoon", null), true);
  assert.equal(ev(true, ["yoon"], "yoon", null), true);   // 카나리 포함
  assert.equal(ev(true, ["alice"], "yoon", null), false); // 카나리 밖
  assert.equal(ev(true, ["yoon"], null, null), false);    // 익명 런너는 지정 자산 제외
  ok("effectiveVisible: 오버라이드 없으면 target_members 기본값 그대로");
}

// ── 카나리 롤아웃 시나리오(문서화) — #654 훅 롤아웃이 실제로 이러길 원함 ──
{
  // 관리자: spec-blind-guard 를 카나리 1명(yoon)에게만
  const target = ["yoon"];
  assert.equal(ev(true, target, "yoon", null), true);     // 카나리는 받고
  assert.equal(ev(true, target, "alice", null), false); // 나머지는 안 받고
  // 카나리 검증 후 전원 확대(target=null)
  assert.equal(ev(true, null, "alice", null), true);
  // 확대 후 한 명이 본인만 opt-out
  assert.equal(ev(true, null, "alice", false), false);
  ok("시나리오: 카나리(1명) → 전원 확대 → 개인 opt-out 이 규칙대로 동작");
}

// ── 신원별 배정 규칙(#6666) ──
const r = (subject_kind: AssetRule["subject_kind"], rule: HarnessRule, subject_id = ""): AssetRule => ({ subject_kind, subject_id, rule });
const ANA = { member: "ana", teams: ["7"] }, LIV = { agent: "liv" };
{
  assert.equal(resolveRule([], ANA), null);
  assert.equal(resolveRule([r("people", "on")], LIV), null, "사람 전체의 규칙은 에이전트에게 닿지 않는다");
  assert.equal(resolveRule([r("agents", "forbid")], ANA), null, "★ 에이전트 전체의 금지가 사람에게 걸렸다");
  assert.equal(resolveRule([r("member", "off", "alice")], ANA), null);
  assert.equal(resolveRule([r("team", "on", "7")], ANA), "on"); assert.equal(resolveRule([r("team", "on", "8")], ANA), null);
  assert.equal(resolveRule([r("agent", "on", "liv")], LIV), "on"); assert.equal(resolveRule([r("agent", "on", "other")], LIV), null);
  ok("배정: 대상 — 모두 · 사람 전체 · 에이전트 전체 · 팀 · 그 사람 · 그 에이전트");
}
{
  assert.equal(resolveRule([r("all", "forbid"), r("member", "on", "ana"), r("member", "require", "ana")], ANA), "forbid", "★ 좁은 켬으로 전체 금지가 풀렸다");
  assert.equal(resolveRule([r("all", "require"), r("member", "off", "ana")], ANA), "require");
  assert.equal(resolveRule([r("all", "off"), r("people", "on")], ANA), "on"); assert.equal(resolveRule([r("people", "on"), r("team", "off", "7")], ANA), "off");
  assert.equal(resolveRule([r("team", "off", "7"), r("member", "on", "ana")], ANA), "on");
  assert.equal(resolveRule([r("team", "off", "7"), r("team", "on", "9")], { member: "ana", teams: ["7", "9"] }), "on", "두 팀이 갈리면 켠 쪽");
  assert.equal(resolveRule([r("all", "on"), r("agents", "off"), r("agent", "on", "liv")], LIV), "on");
  ok("배정: 금지 > 필수 > 더 좁게 적은 기본값");
}
{
  //  에이전트(likePeople) — 사람에게 기본으로 적용되는 것을 따른다. 이게 틀리면 워크스페이스가 사람 모두에게 새로 켠 것을 에이전트만 못 받거나, 사람에게만 막은 것이 에이전트에게도 풀 수 없게 막힌다.
  const LIKE = { agent: "liv", likePeople: true };
  assert.equal(resolveRule([r("people", "on")], LIKE), "on"); assert.equal(resolveRule([r("people", "off")], LIKE), "off");
  assert.equal(resolveRule([r("people", "require")], LIKE), "on", "사람에게 필수여도 에이전트에게는 기본 켬이다"); assert.equal(resolveRule([r("people", "forbid")], LIKE), "off", "사람에게 금지여도 에이전트에게는 기본 끔이다");
  assert.equal(resolveRule([r("all", "on"), r("people", "off")], LIKE), "off", "모두에게 켜고 사람에게 끈 것은 사람의 기본이 끔이다"); assert.equal(resolveRule([r("all", "off"), r("people", "on")], LIKE), "on");
  assert.equal(resolveRule([r("people", "on"), r("agents", "off")], LIKE), "off", "★ 에이전트에게 따로 적은 것이 이긴다"); assert.equal(resolveRule([r("people", "forbid"), r("agent", "on", "liv")], LIKE), "on", "★ 사람만 막고 이 에이전트에게는 맡길 수 있다");
  assert.equal(resolveRule([r("people", "on"), r("all", "forbid")], LIKE), "forbid"); assert.equal(resolveRule([r("people", "off"), r("agents", "require")], LIKE), "require");
  assert.equal(resolveRule([r("team", "on", "7"), r("member", "on", "ana")], LIKE), null, "★ 한 팀 · 한 사람에게 켠 것은 사람의 기본이 아니다"); assert.equal(resolveRule([r("all", "on")], LIKE), "on"); assert.equal(resolveRule([], LIKE), null);
  assert.equal(resolveRule([r("people", "off")], { agent: "raon" }), null, "구성원의 기본을 쓰지 않는 에이전트(도구)는 사람의 규칙을 따르지 않는다");
  ok("배정: 에이전트는 사람 전체의 기본값을 따르고, 따로 적으면 그것이 이긴다");
}
{
  const v = (rule: HarnessRule | null, override: boolean | null, target: string[] | null = null, enabled = true) => effectiveVisible({ enabled, targetMembers: target, memberId: "ana", override, rule });
  assert.equal(v("forbid", true), false, "★ 본인이 금지를 풀었다"); assert.equal(v("require", false), true, "★ 본인이 필수를 껐다");
  assert.equal(v("on", false), false, "기본 켬은 본인이 끌 수 있다"); assert.equal(v("off", true), true, "기본 끔은 본인이 켤 수 있다");
  assert.equal(v("on", null, ["alice"]), true, "배정이 종전 대상보다 앞선다"); assert.equal(v("off", null), false);
  assert.equal(v("require", null, null, false), false, "마스터킬이 필수보다 앞선다");
  for (const o of [null, true, false]) for (const t of [null, [], ["ana"], ["alice"]]) for (const e of [true, false]) assert.equal(v(null, o, t, e), ev(e, t, "ana", o), "★ 규칙이 없는데 종전과 다르다");
  assert.deepEqual([ruleLocked("forbid"), ruleLocked("require"), ruleLocked("on"), ruleLocked("off"), ruleLocked(null)], [true, true, false, false, false]);
  ok("배정: 금지 · 필수는 본인이 못 바꾸고 · 기본값은 바꾸고 · 규칙이 없으면 종전 그대로");
}
{
  const a = (o: Partial<Parameters<typeof agentVisible>[0]>) => agentVisible({ enabled: true, targetMembers: null, owner: null, agent: "liv", rule: null, ...o });
  assert.equal(a({}), true, "★ 구성원 모두가 받는 자산을 에이전트가 받지 못했다(#6818)"); assert.equal(a({ agent: "raon" }), true, "기본 에이전트가 아니어도 같다"); assert.equal(a({ targetMembers: [] }), true, "빈 대상은 «모두» 다");
  assert.equal(a({ targetMembers: ["ana"] }), false, "★ 몇 사람만 받는 자산이 여럿이 쓰는 에이전트에 실렸다");
  assert.equal(a({ likePeople: false }), false, "★ 바깥의 일에 워크스페이스의 절차 글이 실렸다"); assert.equal(a({ likePeople: false, owner: "liv" }), true); assert.equal(a({ likePeople: false, rule: "on" }), true, "배정한 것은 어디서나 실린다");
  assert.equal(a({ owner: "liv" }), true); assert.equal(a({ owner: "liv", targetMembers: ["ana"] }), true, "주인인 자산은 대상 목록을 보지 않는다"); assert.equal(a({ owner: "other" }), false, "★ 남의 에이전트의 자산이 실렸다");
  for (const rule of ["on", "require"] as const) assert.equal(a({ owner: "other", rule }), false, "★ 넓게 켠 배정으로 남의 에이전트의 자산이 실렸다");
  assert.equal(a({ targetMembers: ["ana"], rule: "on" }), true, "에이전트에게 배정하면 실린다"); assert.equal(a({ rule: "off" }), false); assert.equal(a({ owner: "liv", rule: "forbid" }), false); assert.equal(a({ enabled: false, rule: "require" }), false);
  ok("에이전트에 실리나: 주인 · 구성원 모두에게 가는 것 · 배정");
}
{
  const on = { on: true, rule: null }, off = { on: false, rule: null }, no = { on: false, rule: "forbid" as const };
  assert.equal(combineVisible(on, off), true); assert.equal(combineVisible(off, on), true); assert.equal(combineVisible(off, off), false);
  assert.equal(combineVisible(on, no), false, "★ 사람에게 금지된 것이 에이전트 쪽 켬으로 실렸다"); assert.equal(combineVisible(no, on), false, "★ 에이전트에게 금지된 것이 사람 쪽 켬으로 실렸다");
  ok("사람과 에이전트가 함께 일할 때: 한쪽의 금지가 이긴다 · 아니면 합친다");
}

console.log(`\n${pass} checks passed (asset-visibility #699)`);
