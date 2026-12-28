// 누가 증류하나(#6128) — 라이블리 AI, 또는 연결한 AI 계정. 업무마다 고르고, 비우면 워크스페이스 설정을 따른다. 둘 다 비었으면 우리 계정 서버가 말한 기본값이고(#6131), 들은 적이 없으면 AI 계정이다.
//  라이블리 AI가 맡은 업무는 쓸 수 없으면 쉰다. AI 계정으로 저절로 넘기지 않는다. 모르는 사이에 고객의 구독을 쓰게 되기 때문이다.
import { itemsPool, lively } from "../core.js";

export const BY = ["lively", "account"] as const;
export type By = (typeof BY)[number];
export const asBy = (v: unknown): By | null => (BY as readonly unknown[]).includes(v) ? v as By : null;

/** 고른 값 — 업무 번호마다, 그리고 워크스페이스. 정하지 않은 업무는 없다. base = 아무것도 고르지 않은 몫을 맡는 쪽. 계정 서버가 마지막으로 말한 값이고, 들은 적이 없으면 null. */
export interface Choice { workspace: By | null; duties: Map<number, By>; base: By | null }
/** 증류기를 읽는 질의(DISTILLER_SEL)에 이 칸을 더하지 않고 따로 읽는다. 업데이트 직후 표나 칸이 잠깐 없을 때 AI 계정 쪽 증류까지 멈추지 않게. base_by 를 줄째 읽어 꺼내는 것도 같은 까닭이다 — 그 칸만 없을 때 고른 값까지 잃지 않는다. */
export async function choice(): Promise<Choice> {
  try {
    const { rows } = await itemsPool.query(`SELECT 0 AS id, s.distill_by, to_jsonb(s) ->> 'base_by' AS base FROM org_distill_setting s WHERE s.id = 1 UNION ALL SELECT d.id, d.distill_by, NULL FROM org_distiller d WHERE d.distill_by IS NOT NULL`);
    const all = (rows as Array<{ id: unknown; distill_by: unknown }>).map((r) => [Number(r.id), asBy(r.distill_by)] as const);
    return { workspace: all.find(([id]) => id === 0)?.[1] ?? null, duties: new Map(all.filter((x): x is [number, By] => x[0] !== 0 && x[1] !== null)), base: asBy((rows as Array<{ id: unknown; base: unknown }>).find((r) => Number(r.id) === 0)?.base) };
  } catch (e) {
    if (["42P01", "42703"].includes(String((e as { code?: string })?.code))) return { workspace: null, duties: new Map(), base: null };
    throw e;
  }
}
/** 사람이 다시 고르면 쉬라던 시각을 기다리지 않고 곧바로 해 본다. 업무 하나를 고를 때도 같다. */
export async function forgetRest(): Promise<void> { await itemsPool.query(`UPDATE org_distill_setting SET rest_until = NULL, rest_why = NULL WHERE rest_until IS NOT NULL`); }
export async function setWorkspaceBy(by: By | null, who: string | null): Promise<void> {
  await itemsPool.query(`INSERT INTO org_distill_setting(id, distill_by, set_by) VALUES (1, $1, $2) ON CONFLICT ON CONSTRAINT org_distill_setting_pkey DO UPDATE SET distill_by = $1, set_by = $2, set_at = now()`, [by, who]);
}
/** 이 업무를 누가 증류하나. duty = null 은 맡은 업무가 없는 자료다. 업무 번호는 데이터베이스에서 글자로 오기도 한다. */
export const byOf = (c: Choice, duty: number | string | null): By => (duty === null ? undefined : c.duties.get(Number(duty))) ?? c.workspace ?? c.base ?? "account";
/** 라이블리 AI가 맡은 몫이 하나라도 있나. */
export const usesLively = (c: Choice): boolean => byOf(c, null) === "lively" || [...c.duties.values()].includes("lively");

/** 지금 라이블리 AI를 쓸 수 있나. none = 쓸 수 없는 곳(꺼짐, 셀프호스팅, 옛 계정 서버) · unknown = 물었는데 답을 받지 못했다. */
export interface Use {
  state: "open" | "blocked" | "none" | "unknown";
  /** 쉬는 까닭과 다시 도는 때(막혔을 때). */
  reason: string | null; until: string | null; message: string | null;
  /** 이번 주에 증류가 쓴 크레딧과 쓸 수 있는 크레딧. 한도가 없으면 limit 은 null. priced 가 false 면 세기만 하고 빼지 않는다. */
  used: number | null; limit: number | null; priced: boolean;
  /** 아무것도 고르지 않은 몫을 맡는 쪽(#6131). 답을 받지 못했으면 null — 적어 둔 값을 따른다. */
  base: By | null;
}
const NO: Use = { state: "none", reason: null, until: null, message: "이 워크스페이스는 라이블리 AI를 쓸 수 없습니다", used: null, limit: null, priced: false, base: "account" };
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** 계정 서버의 답을 읽는다. */
export function useOf(r: { status: number; body: unknown } | null): Use {
  if (!r || r.status === 403 || r.status === 404) return NO;
  if (r.status !== 200) return { ...NO, state: "unknown", message: "라이블리 AI를 쓸 수 있는지 확인하지 못했습니다", base: null };
  const d = (r.body as { distill?: unknown } | null)?.distill as Record<string, unknown> | null | undefined;
  if (!d || typeof d !== "object") return NO;
  const common = { used: num(d.used), limit: num(d.limit), priced: d.priced === true, base: d.default === true ? "lively" as const : "account" as const };
  return d.blocked === true ? { state: "blocked", reason: text(d.reason) ?? "off", until: text(d.until), message: text(d.message) ?? "지금은 라이블리 AI가 증류를 쉽니다", ...common }
    : { state: "open", reason: null, until: null, message: null, ...common };
}
export async function askUse(): Promise<Use> {
  try { return useOf(await lively.accountServer("/api/tenant/plan", {}, { timeoutMs: 5_000 })); }
  catch (err) { lively.log.warn("라이블리 AI를 쓸 수 있는지 묻지 못했다", { err: (err as Error)?.message }); return useOf({ status: 0, body: null }); }
}

/** 지금 쓸 수 있나. 열쇠가 거절된 동안에도 창구 1은 «쓸 수 있다» 고 답하므로, 걸음의 답이 쉬라고 한 시각까지는 쓸 수 없는 것으로 본다. */
export async function useNow(): Promise<Use> {
  const u = await askUse();
  if (u.state !== "open") return u;
  const { rows: [r] } = await itemsPool.query(`SELECT rest_until, rest_why FROM org_distill_setting WHERE id = 1 AND rest_until > now()`);
  return r ? { ...u, state: "blocked", reason: "off", until: (r.rest_until as Date).toISOString(), message: r.rest_why } : u;
}

/**
 * 계정 서버가 말한 기본값을 적어 둔다(#6131). 묻지 못한 차례에는 이 값을 따른다.
 *  AI 계정으로 돌던 곳이 라이블리 AI로 바뀌면 관리자에게 알린다 — 사람이 고르지 않았는데 자료가 가는 곳이 바뀌기 때문이다. 처음 듣는 값이면 바뀐 것이 아니므로 알리지 않는다.
 *  적기 전에 알린다. 적고 나서 멈추면 다시는 알리지 못한다(두 번 알리는 것은 dedupe_key 가 막는다). 적지 못해도 이번 차례는 들은 대로 돈다.
 */
export async function keepBase(c: Choice, base: By): Promise<void> {
  const was = c.base;
  if (was === base) return;
  c.base = base;
  try {
    if (was === "account" && base === "lively" && c.workspace === null) await lively.notifyAdmins({
      appId: "distill", title: "이제 라이블리 AI가 증류합니다", dedupe_key: "distill-base:lively", cooldownMs: 90 * 24 * 3600_000, href: "#/context/distill",
      body: "연결한 AI 계정은 증류에 쓰지 않습니다. 자료의 본문이 라이블리 서버를 거쳐 AI 모델로 갑니다. 라이블리 서버는 본문을 보관하지 않습니다. 증류 화면의 [증류하는 AI]에서 연결한 AI 계정으로 되돌릴 수 있습니다.",
    });
    await itemsPool.query(`INSERT INTO org_distill_setting(id, base_by) VALUES (1, $1) ON CONFLICT ON CONSTRAINT org_distill_setting_pkey DO UPDATE SET base_by = $1`, [base]);
  } catch (err) { lively.log.warn("증류의 기본값을 적어 두지 못했다", { err: (err as Error)?.message }); }
}

/** 그 주의 월요일(한국 시간). 크레딧은 월요일 0시에 새로 채워진다. */
export function weekOf(now: Date): string {
  const d = new Date(now.getTime() + 9 * 3600_000);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}
/** 같은 주의 알림을 다시 보내지 않는 시간. 한 주보다 길면 된다 — 열쇠(dedupe_key)에 그 주가 들어 있다. */
const HIGH = 0.8, ONCE_MS = 8 * 24 * 3600_000;
/** 알릴 것 — 이번 주 몫을 다 써서 멈췄거나, 80%를 썼다. 하루 상한으로 쉬는 것은 화면에만 보인다. */
export function noticeOf(u: Use, now: Date): { title: string; body: string; dedupe_key: string } | null {
  if (u.state === "blocked") return u.reason === "credits" || u.reason === "share" ? { title: "이번 주 증류를 멈췄습니다", body: u.message!, dedupe_key: `distill-stop:${weekOf(now)}` } : null;
  if (u.state !== "open" || !u.limit || u.used === null || u.used < u.limit * HIGH) return null;
  const n = (v: number): string => Math.round(v).toLocaleString("ko-KR");
  return { title: `이번 주 증류 크레딧의 ${Math.floor(u.used / u.limit * 100)}%를 썼습니다`, body: `${n(u.limit)} 크레딧 가운데 ${n(u.used)}을 썼습니다. 다 쓰면 다음 월요일까지 증류를 쉽니다. 모은 자료는 그대로 기다립니다.`, dedupe_key: `distill-high:${weekOf(now)}` };
}
/** 관리자에게 한 주에 한 번씩 알린다. */
export async function tell(u: Use, now = new Date()): Promise<void> {
  const n = noticeOf(u, now);
  if (n) await lively.notifyAdmins({ appId: "distill", ...n, href: "#/context/distill", cooldownMs: ONCE_MS });
}
