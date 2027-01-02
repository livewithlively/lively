// 사람 없이 도는 일(증류 · 분류 · 관리)이 한 사람의 AI 가운데 **어느 것부터 쓰는지** 와, 한도에 닿은 AI 를 읽는 자리 (#6657).
//
//  종전엔 자격이 둘 다 있으면 언제나 Claude 였다(headless-harness.pickHeadlessHarness) — 사람이 바꿀 길이 없었고,
//   Claude 한도가 다 되면 ChatGPT 가 연결돼 있어도 풀릴 때까지 멈췄다. 이제:
//    · 기본 AI — «내 계정» 의 차례에서 앞선 것이다(#6830 — 따로 고르던 칸을 없앴다). 차례를 정한 적이 없으면 예전에 고른 것, 그것도 없으면 Claude 먼저.
//    · 한도 초과 — 연결된 다른 AI 로 넘어간다(기본 켬 · 사람이 끌 수 있다).
//  고른 값은 member_shell_pref 의 서버 전용 칸에 둔다(terminal/last-used-model.ts 와 같은 관례) — 브라우저 개인화 허용목록에
//   없어, 오래된 탭의 설정 동기가 이 값을 덮지 못한다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, q } from "../../db/client.js";
import { logger } from "../../log.js";
import { activeQuotaHold, FALLBACK_HOLD_MS } from "../../scheduler/actions/quota-hold.js";
import { HEADLESS_LOGIN_HARNESSES, HEADLESS_SECRET_KIND, isHeadlessLoginHarness, type HeadlessLoginHarness } from "../../terminal/headless-login-flow.js";

const KEY = "~headless";

export interface HeadlessPref {
  /** 먼저 쓸 AI. null = 정하지 않음(Claude 먼저). */
  default: HeadlessLoginHarness | null;
  /** 한도에 닿으면 연결된 다른 AI 로 이어 가나. */
  fallback: boolean;
}

/** (순수) 저장된 칸 → 설정. 모르는 모양은 기본값으로 접는다. */
export function headlessPrefOf(raw: unknown): HeadlessPref {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const d = String(v.default ?? "");
  return { default: isHeadlessLoginHarness(d) ? d : null, fallback: v.fallback !== false };
}

/** (순수) 화면이 보낸 바꿀 값 — 한도 초과 시 다른 AI 를 쓸지만 받는다(기본 AI 는 «내 계정» 의 차례로 정한다). 없거나 값이 틀리면 null. */
export function headlessPrefPatch(raw: unknown): Pick<HeadlessPref, "fallback"> | null {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return typeof v.fallback === "boolean" ? { fallback: v.fallback } : null;
}

async function readCell(memberId: string): Promise<Record<string, unknown>> {
  const rows = await q(itemsPool, `SELECT prefs -> $2 AS cell FROM member_shell_pref WHERE member_id = $1`, [memberId, KEY]);
  const c = rows[0]?.cell;
  return c && typeof c === "object" && !Array.isArray(c) ? c as Record<string, unknown> : {};
}

/** «내 계정» 의 차례를 정해 두었으면 기본 로그인(Claude · ChatGPT) 가운데 앞선 것. 나중에 더한 계정은 보지 않는다 — 할당하거나 승격해야 이 일에 쓰인다(ai-accounts/duty). */
async function firstOfMine(memberId: string): Promise<HeadlessLoginHarness | null> {
  const { ownedRows } = await import("../../ai-accounts/store.js");
  const first = (await ownedRows(memberId)).find((r) => r.kind === "login" && r.id === memberId && r.mineSort !== null);
  return !first ? null : first.provider === "openai" ? "codex" : "claude";
}
export async function getHeadlessPref(memberId: string): Promise<HeadlessPref> {
  if (!memberId) return headlessPrefOf(null);
  const [cell, first] = await Promise.all([readCell(memberId), firstOfMine(memberId)]), pref = headlessPrefOf(cell);
  return first ? { ...pref, default: first } : pref;
}

/** 준 칸만 바꾼다(한 문장 — 다른 칸 · 다른 화면의 설정은 그대로). */
async function mergeCell(memberId: string, patch: Record<string, unknown>): Promise<void> {
  await q(dataStores.shell(itemsPool), `INSERT INTO member_shell_pref(member_id, prefs, updated_at)
    VALUES ($1, jsonb_build_object('~patched', true, $2::text, $3::jsonb), now())
    ON CONFLICT (tenant_id, member_id) DO UPDATE SET
      prefs = jsonb_set(
        CASE WHEN jsonb_typeof(member_shell_pref.prefs) = 'object' THEN member_shell_pref.prefs ELSE '{}'::jsonb END,
        ARRAY[$2::text],
        (CASE WHEN jsonb_typeof(member_shell_pref.prefs -> $2) = 'object' THEN member_shell_pref.prefs -> $2 ELSE '{}'::jsonb END)
          || $3::jsonb) || '{"~patched":true}'::jsonb,
      updated_at = now()`,
    [memberId, KEY, JSON.stringify(patch)]);
}

export async function saveHeadlessPref(memberId: string, patch: Pick<HeadlessPref, "fallback">): Promise<HeadlessPref> {
  await mergeCell(memberId, patch);
  return getHeadlessPref(memberId);
}

/**
 * 중앙 컴퓨터에서 이 AI 에 다시 로그인하기 시작했다 — 그 전의 «한도 초과» 는 지난 계정의 것일 수 있어 놓아 준다.
 *  로그인을 끝내지 않았거나 같은 계정이면 다음 배치 하나가 다시 한도로 끝나고 곧바로 다시 쉰다.
 */
export async function noteCentralLogin(memberId: string, harness: string): Promise<void> {
  if (!memberId || !isHeadlessLoginHarness(harness)) return;
  await mergeCell(memberId, { ["login_" + harness]: new Date().toISOString() });
  //  #6745 에이전트와 앱의 실행이 계정에 적어 둔 막힘도 지운다(ai-accounts/store — 위의 것은 정기 작업 넷이 본다).
  await (await import("../../ai-accounts/live.js")).loggedInAgain({ kind: "login", provider: harness === "codex" ? "openai" : "anthropic", id: memberId });
}

/**
 * 중앙 컴퓨터의 로그인을 마쳤다(#6745) — 이때보다 먼저 따로 연결해 둔 것이 있어도 이제 이 로그인이 그 사람의 계정이다(ai-accounts/logins).
 *  polled = 화면이 상태를 물을 때마다 불리는 자리 — 이미 적은 로그인이면 때를 다시 적지 않는다.
 */
export async function centralLoginDone(memberId: string, harness: string, polled = false): Promise<void> {
  if (!memberId || !isHeadlessLoginHarness(harness)) return;
  if (polled) { const c = await readCell(memberId); if (String(c["done_" + harness] ?? "") >= String(c["login_" + harness] ?? "")) return; }
  await mergeCell(memberId, { ["done_" + harness]: new Date().toISOString() });
  await forgetLoginState(memberId);
  await (await import("../../ai-accounts/live.js")).loggedInAgain({ kind: "login", provider: harness === "codex" ? "openai" : "anthropic", id: memberId });
  tellGuests(memberId);
}
/** 세션 화면이 확인해 둔 로그인 상태(ai-accounts/login-state)는 앞의 로그인 것이다. */
const forgetLoginState = async (memberId: string): Promise<void> => (await import("../../ai-accounts/login-state.js")).loginState.forget(memberId);
/** 켜져 있는 내 컴퓨터의 격리 실행에도 바뀐 로그인을 준다(ai-accounts/guest-login). 기다리지 않는다 — 못 줘도 세션을 만들 때 다시 준다. */
function tellGuests(memberId: string): void {
  void import("../../ai-accounts/guest-login.js").then(async (m) => (await m.guestLogins()).changed(memberId)).catch((e) => logger.warn({ memberId, err: (e as Error)?.message }, "바뀐 로그인을 격리 실행에 알리지 못했다"));
}
/** 중앙 컴퓨터에서 로그아웃했다. */
export async function centralLoggedOut(memberId: string, harness: string): Promise<void> {
  if (!memberId || !isHeadlessLoginHarness(harness)) return;
  await mergeCell(memberId, { ["done_" + harness]: null });
  await forgetLoginState(memberId);
  (await import("../../ai-accounts/logins.js")).logins.forget(memberId);
  tellGuests(memberId);
}
/** 중앙 컴퓨터의 로그인을 마지막으로 마친 때(ISO). 모르면 null. */
export async function centralLoginAt(memberId: string, harness: HeadlessLoginHarness): Promise<string | null> {
  const v = (await readCell(memberId))["done_" + harness];
  return typeof v === "string" && v ? v : null;
}

// ── 한도 ─────────────────────────────────────────────────────────────────────

export interface AiLimit {
  /** 풀리는 시각(ISO). exact=false 면 문구에서 못 읽어 어림한 값이라 사람에게 보이지 않는다. */
  until: string;
  exact: boolean;
}

/** 쉬는 동안에도 이만큼 지나면 한 번 내 본다 — 계정을 바꿨는데 우리가 모르는 길(터미널)로 바꾼 사람이 풀림 시각까지 며칠을 기다리지 않게. */
export const HOLD_RETRY_MS = 6 * 60 * 60_000;

export interface LastRun { status: string; text: string | null; finished_at: Date | string | null; /** 돌린 컴퓨터의 시간대 — 아는 자리만 적는다(quota-hold 의 localTz). */ tz?: string | null }

/**
 * (순수) 마지막 실행 → 지금 한도에 걸려 있나.
 *  changedAt — 그 AI 의 계정을 마지막으로 바꾼 때. 실패가 그보다 앞이면 지난 계정의 일이다.
 */
export function limitOf(last: LastRun | null | undefined, changedAt: number | null, now: number): AiLimit | null {
  if (!last) return null;
  const until = activeQuotaHold({ status: last.status, text: last.text, finishedAt: last.finished_at, tz: last.tz ?? null }, now);
  if (until == null) return null;
  const failedAt = new Date(last.finished_at as string | Date).getTime();
  if (changedAt != null && changedAt > failedAt) return null;
  //  quotaHoldUntil 은 시각을 못 읽으면 «실패 + 1시간» 을 준다 — 그 값은 어림이다.
  return { until: new Date(until).toISOString(), exact: until !== failedAt + FALLBACK_HOLD_MS };
}

/** (순수) 지금 배치를 쉬어야 하나 — 한도에 걸려 있고, 마지막 실패에서 HOLD_RETRY_MS 가 안 지났다. */
export function holdsRun(limit: AiLimit | null, last: LastRun | null | undefined, now: number): boolean {
  if (!limit || !last?.finished_at) return false;
  return now - new Date(last.finished_at).getTime() < HOLD_RETRY_MS;
}

export interface LimitState {
  limit: AiLimit | null;
  hold: boolean;
  /** 마지막 실행이 성공했으면 그 시각(ISO) — 그보다 앞선 인증 실패는 지난 일이다. */
  okAt: string | null;
}

/**
 * 이 계정의 AI 별 한도. context — 맥락 잡(증류 · 분류 · 관리)이냐 그 밖(위탁)이냐: 두 부류는 서로 다른 로그인으로 돌 수 있어
 *  (중앙 샌드박스는 따로 연결한 자격 · 위탁은 그 컴퓨터의 로그인) 한쪽의 한도를 다른 쪽에 씌우지 않는다. null 이면 부류를 안 가린다.
 */
export async function readLimits(memberId: string, context: boolean | null, now = Date.now()): Promise<Record<HeadlessLoginHarness, LimitState>> {
  const out = Object.fromEntries(HEADLESS_LOGIN_HARNESSES.map((h) => [h, { limit: null, hold: false, okAt: null }])) as Record<HeadlessLoginHarness, LimitState>;
  if (!memberId) return out;
  const [{ listMemberSecretsPublic }, { isSandboxTaskDir }] = await Promise.all([import("./member-secret-store.js"), import("../../node/sandbox-task.js")]);
  const [runs, secrets, cell] = await Promise.all([
    q(itemsPool, `SELECT DISTINCT ON (harness) harness, status, concat_ws(E'\\n', result->>'summary', error) AS text, finished_at, task_dir
       FROM org_task
      WHERE requester = $1 AND harness = ANY($2::text[]) AND status IN ('done','failed') AND finished_at > now() - interval '8 days'
        AND ($3::boolean IS NULL OR (COALESCE(exec_profile,'') = 'context') = $3)
        AND (ai_account IS NULL OR ai_account = ANY(ARRAY['login:anthropic:' || requester, 'login:openai:' || requester]))
      ORDER BY harness, finished_at DESC`, [memberId, HEADLESS_LOGIN_HARNESSES, context]),
    listMemberSecretsPublic(`member:${memberId}`).catch(() => []),
    readCell(memberId).catch(() => ({} as Record<string, unknown>)),
  ]);
  for (const h of HEADLESS_LOGIN_HARNESSES) {
    const row = (runs as Array<LastRun & { harness: string; task_dir: string | null }>).find((r) => r.harness === h);
    //  중앙 샌드박스의 시계는 세계표준시다. 그 밖의 컴퓨터는 시간대를 모른다.
    const last = row && { ...row, tz: isSandboxTaskDir(row.task_dir) ? "UTC" : null };
    const sec = secrets.find((s) => s.kind === HEADLESS_SECRET_KIND[h] && (s.scope_key ?? "") === "");
    const limit = limitOf(last, changedAtOf(h, sec, cell), now);
    out[h] = { limit, hold: holdsRun(limit, last, now), okAt: last?.status === "done" && last.finished_at ? new Date(last.finished_at).toISOString() : null };
  }
  return out;
}

/**
 * (순수) 그 AI 의 계정을 마지막으로 바꾼 때(ms) — 따로 연결한 자격과 중앙 컴퓨터 로그인 가운데 늦은 쪽.
 *  codex 저장본은 판이 토큰을 갱신할 때마다 다시 쓰여 updated_at 이 «바꾼 때» 가 아니다 — 화면에서 연결한 때(issued_at)만 본다.
 */
export function changedAtOf(
  h: HeadlessLoginHarness,
  secret: { updated_at?: unknown; meta?: unknown; has_secret?: boolean | null } | undefined,
  cell: Record<string, unknown>,
): number | null {
  const meta = (secret?.meta ?? {}) as Record<string, unknown>;
  const stored = !secret?.has_secret ? null : h === "codex" ? meta.issued_at : secret.updated_at;
  const times = [stored, cell["login_" + h]].map((v) => (v ? new Date(v as string).getTime() : NaN)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/** 하네스 고르기가 받는 한 벌 — 사람이 고른 것 + 지금 쉬는 AI(넘어가기를 껐으면 빈 목록). */
export interface HeadlessChoice { preferred: string | null; held: readonly string[] }

/** 못 읽으면 종전 규칙(고른 것 없음 · 쉬는 AI 없음)으로 돈다 — 설정 조회 실패로 잡을 세우지 않는다. */
export async function loadHeadlessChoice(memberId: string, context: boolean): Promise<HeadlessChoice> {
  try {
    const pref = await getHeadlessPref(memberId);
    if (!pref.fallback) return { preferred: pref.default, held: [] };
    const limits = await readLimits(memberId, context);
    return { preferred: pref.default, held: HEADLESS_LOGIN_HARNESSES.filter((h) => limits[h].hold) };
  } catch {
    return { preferred: null, held: [] };
  }
}
