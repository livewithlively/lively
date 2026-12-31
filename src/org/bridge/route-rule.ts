// 슬랙 호출 규칙의 설정(순수) — 업무 호출 규칙과 같은 항목(설명 · 기간 · 제외일 · 하루 횟수 · 켬)과, 조건을 어디까지 바꿀 수 있나.
//  조건(match) · 외부 요청(external) · 켬(enabled)은 종전 칸에 그대로 적는다. rule 칸을 모르는 판도 좁힌 조건과 끈 상태를 지킨다.
//  기간과 제외일은 업무 호출 규칙과 같은 판정(agent-runtime/work-trigger triggerTimeIssue)을 쓴다.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { callItems, triggerTimeIssue, type CallTiming } from "../../agent-runtime/work-trigger.js";
import { EXTERNAL_ROUTE_PER_DAY, ROUTE_PER_DAY, routeRevision, type AgentRouteMatch } from "./agent-plan.js";

/** 바꿀 수 있는 조건 — 받는 종류(on · from_bot)와 부르는 업무는 관리자가 다리 설정에서 정한다. */
export const slackConditions = z.object({
  places: z.array(z.string().regex(/^[A-Z0-9]{6,20}$/)).min(1).max(100).nullable(),
  text_has: z.string().trim().min(1).max(100).nullable(),
  top_level: z.boolean(),
  bots: z.array(z.string().regex(/^B[A-Z0-9]{2,19}$/)).min(1).max(50),
  external: z.boolean(),
}).partial().strict();
const patchSchema = z.object({
  enabled: z.boolean().optional(), ...callItems, daily_limit: z.number().int().min(1).max(ROUTE_PER_DAY).nullable().optional(),
  slack: slackConditions.optional(),
}).strict();

export interface RouteItems extends CallTiming { description?: string | null; daily_limit?: number | null }
/** 조건의 범위 — admin 은 관리자가 허용한 것, person 은 사람이 마지막으로 정한 것. 에이전트는 person 안에서, 사람은 admin 안에서 바꾼다. */
interface Bounds { match: AgentRouteMatch; external: boolean; daily_limit?: number | null }
export interface RouteRule extends RouteItems {
  admin?: Bounds;
  person?: Bounds;
  /** 에이전트나 책임자가 끈 표시. at 이 지금의 생성 시각과 다르면 그 뒤에 관리자가 이 규칙을 바꾼 것이다. */
  off?: { at?: string; by: "self" | "member" };
}
export interface RouteState { match: AgentRouteMatch; external: boolean; enabled: boolean; rule: RouteRule; created_epoch: string }
export type RouteEditor = "self" | "member" | "admin";
export class RouteRuleError extends Error {}

const ITEMS = ["description", "active_window", "exceptions", "daily_limit"] as const;
export const ruleOf = (v: unknown): RouteRule => (v && typeof v === "object" && !Array.isArray(v) ? v as RouteRule : {});
export function routeItems(rule: RouteRule): RouteItems {
  return Object.fromEntries(ITEMS.filter(k => rule[k] != null).map(k => [k, rule[k]]));
}
export const routeState = (row: Record<string, unknown>): RouteState => ({
  match: (row.match ?? { on: "mention" }) as AgentRouteMatch, external: row.external === true, enabled: row.enabled !== false,
  rule: ruleOf(row.rule), created_epoch: String(row.created_epoch),
});
/** 도구의 판은 정수다. 규칙의 내용이 같으면 같고, 하나라도 다르면 다르다. */
export function ruleRevision(row: Record<string, unknown>): number {
  return parseInt(createHash("sha256").update(JSON.stringify([routeRevision(row), row.rule ?? null])).digest("hex").slice(0, 12), 16);
}

/** 꺼진 규칙을 누가 껐나. 표시가 없거나 그 뒤에 규칙이 바뀌었으면 관리자가 끈 것으로 본다. */
export function stoppedBy(r: RouteState): RouteEditor | null {
  if (r.enabled) return null;
  return r.rule.off && r.rule.off.at === r.created_epoch ? r.rule.off.by : "admin";
}
export function boundsFor(r: RouteState, who: RouteEditor): Bounds {
  return (who === "self" ? r.rule.person : r.rule.admin) ?? { match: r.match, external: r.external };
}
export const dailyCap = (external: boolean): number => (external ? EXTERNAL_ROUTE_PER_DAY : ROUTE_PER_DAY);

const lower = (s: string) => s.toLowerCase();
/** 허용 범위를 벗어나면 까닭. 이 창구에서는 누구도 응답하는 자리와 사람을 넓히지 못한다. */
function outOf(b: Bounds, match: AgentRouteMatch, external: boolean): string | null {
  const askAdmin = " 더 넓히려면 관리자에게 요청해 주세요.";
  if (b.match.places?.length && !(match.places?.length && match.places.every(p => b.match.places!.includes(p)))) return "허용된 채널 안에서만 고를 수 있습니다." + askAdmin;
  if (b.match.text_has && !lower(match.text_has ?? "").includes(lower(b.match.text_has))) return `호출하는 말에 ‘${b.match.text_has}’를 포함해 주세요.` + askAdmin;
  if (b.match.top_level && !match.top_level) return "스레드의 답글은 받을 수 없는 호출입니다." + askAdmin;
  if (match.bots && !b.match.bots?.length) return "이 호출에는 봇을 지정할 수 없습니다." + askAdmin;
  if (b.match.bots?.length && !(match.bots?.length && match.bots.every(x => b.match.bots!.includes(x)))) return "허용된 봇 안에서만 고를 수 있습니다." + askAdmin;
  if (external && !b.external) return "외부 사람의 요청은 받을 수 없는 호출입니다." + askAdmin;
  return null;
}

export interface RouteEdit extends Omit<RouteState, "created_epoch"> { /** 받는 조건이나 켬이 바뀌었나 — 이미 받은 요청을 다시 판정하게 생성 시각을 올린다. */ rebind: boolean }
/** 규칙 하나를 바꾼 결과. 벗어난 값은 던진다. 저장할 때 같은 함수를 다시 부른다. */
export function editRoute(before: RouteState, raw: unknown, who: RouteEditor): RouteEdit {
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success || !Object.keys(parsed.data).length) throw new RouteRuleError("슬랙 호출에서 바꿀 수 있는 설정을 확인해 주세요. enabled, description, active_window, exceptions, daily_limit, slack(places · text_has · top_level · bots · external)입니다.");
  const { slack = {}, ...patch } = parsed.data;
  const match: AgentRouteMatch = { ...before.match };
  for (const k of ["places", "bots"] as const) if (slack[k] !== undefined) { const v = slack[k]; if (v === null) delete match[k]; else match[k] = [...new Set(v)]; }
  if (slack.text_has !== undefined) { if (slack.text_has === null) delete match.text_has; else match.text_has = slack.text_has; }
  if (slack.top_level !== undefined && slack.top_level !== !!match.top_level) { if (slack.top_level) match.top_level = true; else delete match.top_level; }
  const external = slack.external ?? before.external, enabled = patch.enabled ?? before.enabled;
  const narrowed = !isDeepStrictEqual(match, before.match) || external !== before.external;
  const bounds = boundsFor(before, who);
  const issue = narrowed ? outOf(bounds, match, external) : null;
  if (issue) throw new RouteRuleError(issue);

  const rule: RouteRule = { ...before.rule };
  for (const k of ITEMS) if (patch[k] !== undefined) { if (patch[k] === null) delete rule[k]; else Object.assign(rule, { [k]: patch[k] }); }
  const cap = dailyCap(external), limit = rule.daily_limit ?? null, set = before.rule.person?.daily_limit ?? null;
  if ((patch.daily_limit !== undefined || external !== before.external) && limit !== null && limit > cap) throw new RouteRuleError(`하루 횟수는 ${cap}회까지 정할 수 있습니다.`);
  if (who === "self" && patch.daily_limit !== undefined && set !== null && (limit === null || limit > set)) throw new RouteRuleError(`사람이 정한 하루 ${set}회 안에서 정해 주세요.`);

  // 처음 바꿀 때 지금까지의 조건을 범위로 남긴다. 사람이 바꾼 값은 에이전트가 넘지 못한다.
  if (narrowed || patch.daily_limit !== undefined) {
    rule.admin ??= { match: before.match, external: before.external };
    const person = rule.person ?? { match: before.match, external: before.external };
    rule.person = who === "self" ? person : {
      ...person, ...(narrowed ? { match, external } : {}), ...(patch.daily_limit !== undefined ? { daily_limit: patch.daily_limit } : {}),
    };
  }
  const by = stoppedBy(before);
  if (enabled) delete rule.off;
  else if (before.enabled) { if (who === "admin") delete rule.off; else rule.off = { by: who }; }
  else if (by === "admin") delete rule.off;
  return { match, external, enabled, rule, rebind: narrowed || enabled !== before.enabled };
}

/** 바뀐 것이 있나 — 끈 표시의 시각은 저장할 때 정하므로 견주지 않는다. */
export function sameRoute(before: RouteState, next: RouteEdit): boolean {
  const { off: _a, ...was } = before.rule, { off: _b, ...now } = next.rule;
  return !next.rebind && isDeepStrictEqual(was, now);
}

/** 관리자가 규칙을 다시 저장했을 때 이어 줄 설정. 조건의 범위는 새로 저장한 값이 정한다. */
export function carriedRule(old: Record<string, unknown>, next: { match: AgentRouteMatch; external: boolean }): RouteRule | null {
  const rule = ruleOf(old.rule), items = routeItems(rule), limit = rule.person?.daily_limit ?? null;
  if (!Object.keys(items).length) return null;
  if (items.daily_limit != null) items.daily_limit = Math.min(items.daily_limit, dailyCap(next.external));
  const bounds = { match: next.match, external: next.external };
  return { ...items, admin: bounds, person: { ...bounds, ...(limit !== null ? { daily_limit: limit } : {}) } };
}

export interface RouteHold { why: string; cause: string; todo: string }
/** 부른 사람에게 보일 안내. */
export const holdNotice = (name: string, h: RouteHold): string => [`지금은 «${name}»에게 일을 맡길 수 없어요.`, h.cause, h.todo].filter(Boolean).join(" ");
const clock = (at: string, timezone: string): string => {
  const [day, time] = new Date(at).toLocaleString("sv-SE", { timeZone: timezone, dateStyle: "short", timeStyle: "short" }).split(" ");
  const [, month, date] = day!.split("-").map(Number);
  return `${month}월 ${date}일 ${time}`;
};
/** 지금 이 규칙으로 부를 수 없는 까닭 — why 는 기록과 설정 화면, cause · todo 는 슬랙에서 부른 사람이 읽는 글이다. used 는 최근 24시간에 시작한 횟수. */
export function routeHold(rule: RouteRule, at: { now: number; timezone: string; used: number }): RouteHold | null {
  const why = triggerTimeIssue(rule, at.now, at.timezone), { start, end } = rule.active_window ?? {};
  if (why && start && at.now < Date.parse(start)) return { why, cause: `${clock(start, at.timezone)}부터 부를 수 있어요.`, todo: "" };
  if (why && end && at.now >= Date.parse(end)) return { why, cause: "정해 둔 기간이 끝났어요.", todo: "계속 쓰려면 이 에이전트의 책임자에게 알려 주세요." };
  if (why) return { why, cause: "오늘은 제외한 날이에요.", todo: "다른 날에 다시 불러 주세요." };
  if (rule.daily_limit != null && at.used >= rule.daily_limit) {
    return { why: "호출 규칙의 하루 실행 한도에 도달했습니다.", cause: `24시간에 ${rule.daily_limit}번까지 부를 수 있는데 모두 썼어요.`, todo: "나중에 다시 불러 주세요." };
  }
  return null;
}
