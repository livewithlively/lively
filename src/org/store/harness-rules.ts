// org_harness_rule — 하네스 자산을 어느 신원에게 어떻게 배정하는가(#6666). 뜻과 우선순위는 org/asset-visibility.ts 가 정한다(여기는 읽고 쓰기만).
//  표가 아직 없는 롤 창(새 게이트웨이가 마이그레이션보다 먼저 뜬다)에는 «규칙 없음» 이다 — 그때는 규칙을 적을 길도 없었으므로 종전 배포 그대로가 맞다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { allNamesOf, currentToolName } from "../../mcp/tool-names.js";
import { currentTenant } from "../tenant-context.js";
import { audit, type WriteCtx } from "./audit.js";
import { resolveRule, type AssetRule, type HarnessIdentity, type HarnessRule, type RuleSubject } from "../asset-visibility.js";

export type RuleAssetKind = "opening" | "skill" | "subagent" | "command" | "hook" | "tool";
export const RULE_ASSET_KINDS: readonly RuleAssetKind[] = ["opening", "skill", "subagent", "command", "hook", "tool"];
export interface HarnessRuleRow extends AssetRule { asset_kind: RuleAssetKind; asset_id: string; note: string | null; set_by: string | null; set_at: string }

/** 옛 도구 이름에 걸어 둔 규칙을 지금 이름의 것으로 읽는다(mcp/tool-names.ts) — 같은 신원에게 새 이름으로 정한 것이 있으면 그것이다. */
function renamed(rows: readonly HarnessRuleRow[]): HarnessRuleRow[] {
  const of = (r: HarnessRuleRow, id: string): string => [r.asset_kind, id, r.subject_kind, r.subject_id].join("\0"), has = new Set(rows.map((r) => of(r, r.asset_id)));
  return rows.flatMap((r) => { const now = r.asset_kind === "tool" ? currentToolName(r.asset_id) : r.asset_id; return now === r.asset_id ? [r] : has.has(of(r, now)) ? [] : [{ ...r, asset_id: now }]; });
}
/** 이 자산의 규칙이 적혀 있을 수 있는 id 전부 — 도구면 옛 이름까지. */
const idsOf = (kind: RuleAssetKind | null | undefined, id: string): string[] => (kind === "tool" ? [...allNamesOf(id)] : [id]);

const absent = (e: unknown): boolean => (e as { code?: string })?.code === "42P01";
const COLS = `asset_kind, asset_id, subject_kind, subject_id, rule, note, set_by, set_at`;

export async function listHarnessRules(filter: { kind?: RuleAssetKind | null; id?: string | null; subject?: { kind: RuleSubject; id: string } | null } = {}): Promise<HarnessRuleRow[]> {
  try {
    return renamed((await itemsPool.query(
      `SELECT ${COLS} FROM org_harness_rule WHERE ($1::text IS NULL OR asset_kind = $1) AND ($2::text[] IS NULL OR asset_id = ANY($2))
          AND ($3::text IS NULL OR (subject_kind = $3 AND subject_id = $4)) ORDER BY asset_kind, asset_id, subject_kind, subject_id`,
      [filter.kind ?? null, filter.id ? idsOf(filter.kind, filter.id) : null, filter.subject?.kind ?? null, filter.subject?.id ?? null])).rows as HarnessRuleRow[]);
  } catch (e) { if (absent(e)) return []; throw e; }
}

/** 규칙 하나를 적거나(rule) 지운다(null). 바뀌었을 때만 감사에 남긴다. */
export async function setHarnessRule(at: { kind: RuleAssetKind; id: string; subject: { kind: RuleSubject; id: string } }, rule: HarnessRule | null, note: string | null, ctx: WriteCtx = {}): Promise<boolean> {
  const key = { ...at, id: idsOf(at.kind, at.id)[0] };
  const before = (await listHarnessRules({ kind: key.kind, id: key.id, subject: key.subject }))[0] ?? null;
  if ((before?.rule ?? null) === rule && (rule === null || (before?.note ?? null) === note)) return false;
  if (rule === null) {
    await dataStores.agents(itemsPool).query(`DELETE FROM org_harness_rule WHERE asset_kind = $1 AND asset_id = ANY($2) AND subject_kind = $3 AND subject_id = $4`, [key.kind, idsOf(key.kind, key.id), key.subject.kind, key.subject.id]);
  } else {
    await dataStores.agents(itemsPool).query(
      `INSERT INTO org_harness_rule(asset_kind, asset_id, subject_kind, subject_id, rule, note, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, asset_kind, asset_id, subject_kind, subject_id) DO UPDATE SET rule = EXCLUDED.rule, note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = now()`,
      [key.kind, key.id, key.subject.kind, key.subject.id, rule, note, ctx.actor ?? null]);
  }
  noToolRules.delete(here());
  const after = rule === null ? null : (await listHarnessRules({ kind: key.kind, id: key.id, subject: key.subject }))[0] ?? null;
  await audit("org_harness_rule", `${key.kind}:${key.id}:${key.subject.kind}:${key.subject.id}`, before ? (rule === null ? "delete" : "update") : "insert", before, after, ctx.actor, ctx.source, ctx);
  return true;
}

/** 그 사람이 든 팀(보관하지 않은 팀). */
export async function teamsOf(member: string): Promise<string[]> {
  return ((await itemsPool.query(
    `SELECT tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived'`, [member])).rows as Array<{ id: string }>).map((r) => r.id);
}

/** 구성원마다 든 팀 — 여러 사람의 상태를 한 번에 그리는 화면이 쓴다. */
export async function teamsByMember(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const r of (await itemsPool.query(`SELECT tm.member_id, tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE t.state <> 'archived'`)).rows as Array<{ member_id: string; id: string }>) {
    out.set(r.member_id, [...(out.get(r.member_id) ?? []), r.id]);
  }
  return out;
}

export const ruleKey = (kind: string, id: string): string => `${kind}\0${id}`;
async function ruleRows(kinds: readonly RuleAssetKind[]): Promise<HarnessRuleRow[]> {
  try { return renamed((await itemsPool.query(`SELECT ${COLS} FROM org_harness_rule WHERE asset_kind = ANY($1)`, [[...kinds]])).rows as HarnessRuleRow[]); }
  catch (e) { if (absent(e)) return []; throw e; }
}
type Who = { member: string | null } | { agent: string; likePeople?: boolean };
async function resolveFor(rows: readonly HarnessRuleRow[], who: Who): Promise<Map<string, HarnessRule>> {
  const out = new Map<string, HarnessRule>();
  if (!rows.length) return out;
  //  누구인지 모르는 호출(익명)은 «모두» · «사람 전체» 의 규칙만 받는다.
  const identity: HarnessIdentity = "agent" in who ? { agent: who.agent, likePeople: who.likePeople } : { member: who.member ?? "", teams: who.member && rows.some((r) => r.subject_kind === "team") ? await teamsOf(who.member) : [] };
  const byAsset = new Map<string, AssetRule[]>();
  for (const r of rows) { const k = ruleKey(r.asset_kind, r.asset_id); byAsset.set(k, [...(byAsset.get(k) ?? []), r]); }
  for (const [k, xs] of byAsset) { const rule = resolveRule(xs, identity); if (rule) out.set(k, rule); }
  return out;
}
/** 이 신원에게 정해진 규칙 — 열쇠는 ruleKey(종류, id). 규칙이 하나도 없으면 팀도 읽지 않는다. */
export async function rulesFor(who: Who, kinds: readonly RuleAssetKind[]): Promise<Map<string, HarnessRule>> { return resolveFor(await ruleRows(kinds), who); }

//  도구 규칙이 하나도 없다는 것만 잠깐 기억한다 — 아래 물음은 사람의 모든 도구 호출에 실리는데 규칙을 쓰지 않는 워크스페이스가 대부분이다. 규칙이 하나라도 있으면 기억하지 않아
//   바꾼 것이 바로 듣는다. 규칙을 적은 게이트웨이는 그 자리에서 지우고, 다른 게이트웨이는 첫 규칙이 이 시간만큼 늦게 듣는다. (에이전트의 실행은 이 길을 타지 않는다 — v6/record/ceiling)
const NO_TOOL_RULES_MS = 3_000;
const noToolRules = new Map<string, number>();
const here = (): string => currentTenant()?.id ?? "";

/**
 * 이 요청의 주체가 AI 도구로 부를 수 없게 금지된 도구 이름 — 세션의 도구 목록에서 빼고(boot/mcp-transport) 부를 때도 막는다(capabilities/index).
 *  에이전트의 작업 토큰이면 그 에이전트의 배정을, 사람이면 그 사람의 배정을 본다. 사람이 화면에서 하는 일에는 걸지 않는다 — 이 규칙은 AI 가 쓰는 도구의 배정이다.
 *  앱 토큰은 앱 동의가 정한다. 실행 토큰(user.run)은 실행 정책이 같은 규칙을 이미 센다(v6/record/ceiling).
 */
export async function forbiddenToolsFor(user: { userId?: string; appId?: string; toolCeiling?: readonly string[]; run?: unknown } | null | undefined): Promise<string[]> {
  if (!user?.userId || user.appId || user.run || (noToolRules.get(here()) ?? 0) > Date.now()) return [];
  const rows = await ruleRows(["tool"]);
  if (!rows.length) { noToolRules.set(here(), Date.now() + NO_TOOL_RULES_MS); return []; }
  let who: Who = { member: user.userId };
  if (user.toolCeiling != null) {
    const { agentOfMember } = await import("../../v6/record/agent-member.js");
    const a = await agentOfMember(user.userId);
    if (!a) return [];
    who = { agent: a.key };
  }
  return split(await resolveFor(rows, who)).forbid;
}

const split = (rules: ReadonlyMap<string, HarnessRule>): { on: string[]; off: string[]; forbid: string[] } => {
  const on: string[] = [], off: string[] = [], forbid: string[] = [];
  for (const [k, rule] of rules) {
    const name = k.slice(k.indexOf("\0") + 1);
    (rule === "forbid" ? forbid : rule === "off" ? off : on).push(name);
  }
  return { on, off, forbid };
};
/** 도구 배정 — 켠 것(필수 · 기본 켬) · 기본에서 뺀 것 · 금지한 것. */
export async function toolRulesOf(who: { member: string } | { agent: string }): Promise<{ on: string[]; off: string[]; forbid: string[] }> { return split(await rulesFor(who, ["tool"])); }
