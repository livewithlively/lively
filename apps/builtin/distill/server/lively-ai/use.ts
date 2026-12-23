// 누가 증류하나(#6128) — 라이블리 AI, 또는 연결한 AI 계정. 업무마다 고르고, 비우면 워크스페이스 설정을 따른다. 둘 다 비었으면 AI 계정이다.
//  라이블리 AI를 고른 업무는 쓸 수 없으면 쉰다. AI 계정으로 저절로 넘기지 않는다. 모르는 사이에 고객의 구독을 쓰게 되기 때문이다.
import { itemsPool, lively } from "../core.js";

export const BY = ["lively", "account"] as const;
export type By = (typeof BY)[number];
export const asBy = (v: unknown): By | null => (BY as readonly unknown[]).includes(v) ? v as By : null;

/** 고른 값 — 업무 번호마다, 그리고 워크스페이스. 정하지 않은 업무는 없다. */
export interface Choice { workspace: By | null; duties: Map<number, By> }
/** 증류기를 읽는 질의(DISTILLER_SEL)에 이 칸을 더하지 않고 따로 읽는다. 업데이트 직후 표나 칸이 잠깐 없을 때 AI 계정 쪽 증류까지 멈추지 않게. */
export async function choice(): Promise<Choice> {
  try {
    const { rows } = await itemsPool.query(`SELECT 0 AS id, distill_by FROM org_distill_setting WHERE id = 1 UNION ALL SELECT id, distill_by FROM org_distiller WHERE distill_by IS NOT NULL`);
    const all = (rows as Array<{ id: unknown; distill_by: unknown }>).map((r) => [Number(r.id), asBy(r.distill_by)] as const);
    return { workspace: all.find(([id]) => id === 0)?.[1] ?? null, duties: new Map(all.filter((x): x is [number, By] => x[0] !== 0 && x[1] !== null)) };
  } catch (e) {
    if (["42P01", "42703"].includes(String((e as { code?: string })?.code))) return { workspace: null, duties: new Map() };
    throw e;
  }
}
/** 사람이 다시 고르면 쉬라던 시각을 기다리지 않고 곧바로 해 본다. 업무 하나를 고를 때도 같다. */
export async function forgetRest(): Promise<void> { await itemsPool.query(`UPDATE org_distill_setting SET rest_until = NULL, rest_why = NULL WHERE rest_until IS NOT NULL`); }
export async function setWorkspaceBy(by: By | null, who: string | null): Promise<void> {
  await itemsPool.query(`INSERT INTO org_distill_setting(id, distill_by, set_by) VALUES (1, $1, $2) ON CONFLICT ON CONSTRAINT org_distill_setting_pkey DO UPDATE SET distill_by = $1, set_by = $2, set_at = now()`, [by, who]);
}
/** 이 업무를 누가 증류하나. duty = null 은 맡은 업무가 없는 자료다. 업무 번호는 데이터베이스에서 글자로 오기도 한다. */
export const byOf = (c: Choice, duty: number | string | null): By => (duty === null ? undefined : c.duties.get(Number(duty))) ?? c.workspace ?? "account";

/** 지금 라이블리 AI를 쓸 수 있나. none = 쓸 수 없는 곳(꺼짐, 셀프호스팅, 옛 계정 서버) · unknown = 물었는데 답을 받지 못했다. */
export interface Use {
  state: "open" | "blocked" | "none" | "unknown";
  /** 쉬는 까닭과 다시 도는 때(막혔을 때). */
  reason: string | null; until: string | null; message: string | null;
  /** 이번 주에 증류가 쓴 크레딧과 쓸 수 있는 크레딧. 한도가 없으면 limit 은 null. priced 가 false 면 세기만 하고 빼지 않는다. */
  used: number | null; limit: number | null; priced: boolean;
}
const NO: Use = { state: "none", reason: null, until: null, message: "이 워크스페이스는 라이블리 AI를 쓸 수 없습니다", used: null, limit: null, priced: false };
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** 계정 서버의 답을 읽는다. */
export function useOf(r: { status: number; body: unknown } | null): Use {
  if (!r || r.status === 403 || r.status === 404) return NO;
  if (r.status !== 200) return { ...NO, state: "unknown", message: "라이블리 AI를 쓸 수 있는지 확인하지 못했습니다" };
  const d = (r.body as { distill?: unknown } | null)?.distill as Record<string, unknown> | null | undefined;
  if (!d || typeof d !== "object") return NO;
  const common = { used: num(d.used), limit: num(d.limit), priced: d.priced === true };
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
