// 관리자가 직접 연결한 Claude 구독과 본인이 팀 사용을 승인한 자동 실행 연결을 순서대로 정한다.
// 직접 연결은 shared-claude 식별자에 저장한다. 승격한 연결은 원래 소유자의 로그인 버전만 참조한다.
// 갱신되거나 끊긴 개인 연결은 다시 승인하기 전에는 팀이 쓸 수 없다. 직접 연결의 교체와 삭제는 승격에 적용하지 않는다.
//  어떤 것을 쓸지는 account.pickShared, 도는 중에 막히면 runtime.nextSeat 이 정한다.
import { HttpError } from "../http-error.js";
import { randomBytes } from "node:crypto";
import { linkedSource, isSharedSubscriptionId, parseAccountSettings, SHARED_SUBSCRIPTION_NAME_MAX, SHARED_SUBSCRIPTIONS_MAX, type SharedSubscription } from "../ai-runs/plan.js";
import type { RunAccountRef } from "./contract.js";

const TOKEN_KIND = "claude_setup_token", HARNESS = "claude";
const ownerOf = (id: string): string => `member:${id}`;
const login = (id: string): { memberId: string; purpose: "headless"; harness: "claude" } => ({ memberId: id, purpose: "headless", harness: HARNESS });
export const sharedRef = (id: string): RunAccountRef => ({ kind: "service_seat", provider: linkedSource(id) === "codex" ? "openai" : "anthropic", memberId: id });

async function read(): Promise<SharedSubscription[]> {
  return parseAccountSettings(await (await import("../ai-runs/store.js")).aiAccountRow()).shared_subscriptions ?? [];
}
export const sharedSubscriptionIds = async (): Promise<string[]> => (await read()).map((x) => x.id);

/** 목록 한 번 고치기 — 설정 행을 잠그고 같은 트랜잭션에서 감사를 남긴다. fn 이 null 을 주면 바꾸지 않는다. */
async function change(op: string, actor: string, fn: (cur: SharedSubscription[]) => SharedSubscription[] | null | Promise<SharedSubscription[] | null>): Promise<void> {
  const [{ updateAiAccountRow }, { audit }] = await Promise.all([import("../ai-runs/store.js"), import("../org/store/audit.js")]);
  await updateAiAccountRow(async (row, c) => {
    const s = parseAccountSettings(row), before = s.shared_subscriptions ?? [], after = await fn(before);
    if (!after || JSON.stringify(after) === JSON.stringify(before)) return { next: null, out: null };
    if (after.length) s.shared_subscriptions = after; else delete s.shared_subscriptions;
    await audit("org_runtime_config", "1", `shared_subscription_${op}`, before, after, actor, "web", c);
    return { next: s, out: null };
  });
}
const idOf = (raw: unknown): string => {
  if (!isSharedSubscriptionId(raw)) throw new HttpError(400, "공용 구독의 id 가 아닙니다");
  return raw;
};
const entryId = (raw: unknown): string => typeof raw === "string" && linkedSource(raw) ? raw : idOf(raw);
const known = (list: readonly SharedSubscription[], id: string): void => { if (!list.some((x) => x.id === id)) throw new HttpError(404, "없는 공용 구독입니다. 목록을 다시 열어 주세요", { body: { code: "not_found" } }); };
/** 구독이 빠졌다 — 그것으로 도는 실행을 감시(30초)를 기다리지 않고 곧바로 다시 본다. */
async function recheck(): Promise<void> {
  const [{ later }, { sweepAgentJobs }, { liveAgentJobDeps }] = await Promise.all([import("./live.js"), import("../agent-jobs/service.js"), import("../agent-jobs/live.js")]);
  void later(async () => { await sweepAgentJobs(await liveAgentJobDeps()); }, 0);
}
/** 토큰이 저장된 공용 구독들. */
async function storedIds(): Promise<Set<string>> {
  const { listSecretsByKindPublic } = await import("../org/credentials/member-secret-store.js");
  return new Set((await listSecretsByKindPublic(TOKEN_KIND)).filter((r) => r.has_secret && r.scope_key === "").map((r) => r.owner.replace(/^member:/, "")).filter(isSharedSubscriptionId));
}

// ── 목록 ──────────────────────────────────────────────────────────────────────────────────
/** 자동 실행 로그인 한 건에 대한 승격 동의다. 연결을 교체하거나 지우면 새 동의를 받아야 한다. */
async function connectionVersion(actor: string, source: "claude" | "codex"): Promise<string | null> {
  const [{ getMemberSecretPublic }, { SANDBOX_CREDS }] = await Promise.all([
    import("../org/credentials/member-secret-store.js"), import("../node/sandbox-credentials.js")]);
  const row = await getMemberSecretPublic(ownerOf(actor), SANDBOX_CREDS[source].kind, "");
  if (!row?.has_secret || !row.updated_at) return null;
  return new Date(row.updated_at).toISOString();
}

async function personalLease(actor: string, source: "claude" | "codex") {
  const { sandboxLeaseFor } = await import("../node/sandbox-credentials.js");
  const lease = await sandboxLeaseFor({ requester: actor, harness: source }, undefined, undefined, async () => null);
  if (source === "codex") {
    // API 키와 이미 만료된 로그인은 팀 구독이 아니다. 실행 직전에는 작업 시간까지 다시 확인한다.
    const { codexScheduleEnv } = await import("./job-bridge.js");
    try { codexScheduleEnv(lease?.CODEX_AUTH_JSON, 0); } catch { return undefined; }
  }
  return lease;
}

/** 요청으로 들어온 구성원 id는 받지 않는다. 승격된 식별자와 제공사를 매번 함께 확인한다. */
export async function linkedOwner(id: string, source: "claude" | "codex"): Promise<string | null> {
  if (linkedSource(id) !== source) return null;
  const item = (await read()).find((x) => x.id === id);
  if (!item || !item.linkedAt || item.linkedAt !== await connectionVersion(item.by, source)) return null;
  const { getMember } = await import("../org/store/members.js");
  const member = await getMember(item.by);
  return member?.kind === "human" && member.state === "active" ? item.by : null;
}

/** 승격된 연결의 로그인만 쓴다. 원래 연결이 바뀌면 다시 동의하기 전에는 쓰지 않는다. */
export async function linkedLease(id: string, harness: "claude" | "codex"): Promise<Record<string, string> | undefined> {
  const owner = await linkedOwner(id, harness);
  if (!owner) return undefined;
  const lease = await personalLease(owner, harness);
  return lease && await linkedOwner(id, harness) === owner ? lease : undefined;
}

export async function linkSharedSubscription(source: unknown, actor: string, confirmed: unknown): Promise<void> {
  if (confirmed !== true || (source !== "claude" && source !== "codex")) throw new HttpError(400, "팀 사용 권한과 연결할 구독을 확인하세요");
  const linkedAt = await connectionVersion(actor, source);
  const { getMember } = await import("../org/store/members.js");
  const member = await getMember(actor);
  if (!linkedAt || member?.kind !== "human" || member.state !== "active" || !await personalLease(actor, source)) throw new HttpError(400, "먼저 자동 실행 업무에서 본인 계정을 연결해 주세요");
  await change("promote", actor, (list) => {
    if (list.some((x) => linkedSource(x.id) === source && x.by === actor)) throw new HttpError(409, "이미 팀용으로 등록했습니다");
    if (list.length >= SHARED_SUBSCRIPTIONS_MAX) throw new HttpError(409, "공용 구독은 10개까지 등록할 수 있습니다");
    return [...list, { id: `linked-${source}-${randomBytes(8).toString("hex")}`, by: actor, name: null, at: new Date().toISOString(), linkedAt }];
  });
}

export async function dropLinkedOwner(owner: string, actor: string): Promise<void> {
  const keep = (x: SharedSubscription): boolean => x.by !== owner || !linkedSource(x.id);
  if ((await read()).every(keep)) return;
  await change("owner_inactive", actor, (list) => list.filter(keep));
  await recheck();
}

export interface SharedSubscriptionView { source?: string; mine?: boolean; id: string; name: string | null; state: "ok" | "limit" | "expired"; until: string | null }

/** 관리자가 보는 목록 — 차례대로, 지금 막힌 까닭까지. 토큰은 저장됐는데 목록에 없는 것(로그인을 마친 뒤 화면이 닫혔다)은 여기서 맨 뒤에 적는다. */
export async function listSharedSubscriptions(actor: string): Promise<SharedSubscriptionView[]> {
  const stored = await storedIds();
  await adopt([...stored], actor);
  const accounts = await (await import("./live.js")).agentAccounts(), now = Date.now();
  return Promise.all((await read()).map(async (x): Promise<SharedSubscriptionView> => {
    const source = linkedSource(x.id);
    const present = source ? !!await linkedLease(x.id, source) : stored.has(x.id);
    const s = await accounts.seatState(x.id);
    const state = !present || s.loginFailedAt !== null ? "expired" : s.limitedUntil !== null && s.limitedUntil > now ? "limit" : "ok";
    return { id: x.id, name: x.name, ...(source ? { source, mine: actor === x.by } : {}), state, until: state === "limit" ? new Date(s.limitedUntil!).toISOString() : null };
  }));
}
/** 공용 구독으로 도는 에이전트들과, 아직 다른 계정으로 도는 기본 에이전트(화면이 바로 바꿔 준다). 에이전트 기록이 꺼진 워크스페이스면 둘 다 없다. */
export async function sharedSubscriptionUsers(): Promise<{ agents: Array<{ key: string; name: string }>; basic: { key: string; name: string; version: number } | null }> {
  const [{ itemsPool }, { agentAccounts, defaultAgentKey }] = await Promise.all([import("../db/client.js"), import("./live.js")]);
  const agents = (await itemsPool.query(`SELECT a.key, a.name FROM org_agent_account x JOIN agent a ON a.key = x.agent_key WHERE x.account->>'kind' = 'shared' AND a.stage <> 'retired' ORDER BY a.name, a.key`)).rows as Array<{ key: string; name: string }>;
  const key = await defaultAgentKey();
  if (!key || agents.some((a) => a.key === key)) return { agents, basic: null };
  const row = (await itemsPool.query(`SELECT name FROM agent WHERE key = $1`, [key])).rows[0] as { name: string } | undefined;
  return { agents, basic: row ? { key, name: row.name, version: (await (await agentAccounts()).port.view(key)).version } : null };
}
/**
 * 로그인을 마친 구독을 맨 뒤에 더한다. 이미 있으면 그대로다.
 *  토큰이 아직 있는지는 목록을 잠근 뒤에 다시 본다 — 그 사이 다른 창이 연결을 끊었거나 로그인을 그만뒀으면(토큰을 먼저 지운다) 되살리지 않는다.
 */
async function adopt(ids: readonly string[], actor: string): Promise<void> {
  const cur = await sharedSubscriptionIds();
  if (ids.every((id) => cur.includes(id))) return;
  const at = new Date().toISOString();
  await change("add", actor, async (list) => {
    const stored = await storedIds();
    return [...list, ...ids.filter((id) => stored.has(id) && !list.some((x) => x.id === id)).map((id) => ({ id, name: null, by: actor, at }))].slice(0, SHARED_SUBSCRIPTIONS_MAX);
  });
}
export async function renameSharedSubscription(raw: unknown, name: unknown, actor: string): Promise<void> {
  const id = entryId(raw), v = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  if (v.length > SHARED_SUBSCRIPTION_NAME_MAX) throw new HttpError(400, `이름은 ${SHARED_SUBSCRIPTION_NAME_MAX}자까지입니다`);
  await change("rename", actor, (list) => { known(list, id); return list.map((x) => (x.id === id ? { ...x, name: v || null } : x)); });
}
/** 순서를 통째로 다시 적는다 — 보던 목록과 다르면(그 사이 더해지거나 빠졌으면) 바꾸지 않는다. */
export async function orderSharedSubscriptions(raw: unknown, actor: string): Promise<void> {
  const ids = Array.isArray(raw) ? raw.map(entryId) : [];
  await change("order", actor, (list) => {
    if (ids.length !== list.length || new Set(ids).size !== ids.length || list.some((x) => !ids.includes(x.id))) throw new HttpError(409, "그 사이 공용 구독 목록이 바뀌었습니다. 다시 열어 주세요", { body: { code: "stale" } });
    return ids.map((id) => list.find((x) => x.id === id)!);
  });
}
/** 승격은 참조만 해제한다. 직접 등록한 공용 구독만 토큰을 지운다. */
export async function removeSharedSubscription(raw: unknown, actor: string): Promise<void> {
  const id = entryId(raw);
  if (linkedSource(id)) {
    await change("unlink", actor, (list) => { known(list, id); return list.filter((x) => x.id !== id); });
    await recheck();
    return;
  }
  await stopLogin(id);   // 로그인하는 중이면 먼저 멈춘다 — 뒤늦게 토큰이 저장돼 되살아나지 않게
  await forgetToken(id, actor);
  await change("remove", actor, (list) => { known(list, id); return list.filter((x) => x.id !== id); });
  await recheck();
}
async function forgetToken(id: string, actor: string): Promise<void> {
  const [{ deleteMemberSecret }, { agentAccounts }, { audit }] = await Promise.all([import("../org/credentials/member-secret-store.js"), import("./live.js"), import("../org/store/audit.js")]);
  if (await deleteMemberSecret(ownerOf(id), TOKEN_KIND, "")) await audit("member_secret", `${ownerOf(id)}/${TOKEN_KIND}`, "delete", null, null, actor, "web");
  await (await agentAccounts()).forget(sharedRef(id));
}

// ── 로그인 ────────────────────────────────────────────────────────────────────────────────
/** 새로 더하거나(id 를 화면이 짓는다) 다시 로그인한다. page = 화면에서 로그인한다 · token = 이 배포에는 로그인을 대신 돌릴 자리가 없어 토큰을 직접 받는다. */
export async function startSharedLogin(raw: unknown, restart: boolean): Promise<{ mode: "page" | "token" }> {
  const id = idOf(raw), ids = await sharedSubscriptionIds();
  if (!ids.includes(id) && ids.length >= SHARED_SUBSCRIPTIONS_MAX) throw new HttpError(409, `공용 구독은 ${SHARED_SUBSCRIPTIONS_MAX}개까지 둘 수 있습니다`, { body: { code: "too_many" } });
  const { secretsEnabled } = await import("../org/credentials/secret-box.js");
  if (!secretsEnabled()) throw new HttpError(400, "이 서버에는 로그인을 암호화해 둘 키가 없어 연결할 수 없습니다. 서버 관리자가 CONNECTOR_SECRET_KEY 를 설정해야 합니다");
  //  adminBasis none — 이 로그인은 자료 정리의 실행 멤버를 정하지 않는다(headless-connect.decideRunnerFill).
  const r = await (await import("../terminal/login-job.js")).startLoginJob({ ...login(id), restart, adminBasis: "none" });
  return { mode: r.mode === "job" ? "page" : "token" };
}
/** 지금 로그인의 한 장(구성원의 헤드리스 로그인 상태와 같은 꼴). 토큰이 저장됐으면 목록에 적고, 앞에 난 막힘을 지운다. */
export async function sharedLoginState(raw: unknown, actor: string): Promise<Record<string, unknown>> {
  const id = idOf(raw), st = await (await import("../terminal/login-job.js")).loginJobHeadlessState(login(id));
  if (!st) return { step: "failed", error: "로그인 시도가 끝났어요. 다시 시도해 주세요." };
  if (st.stored === true) await loggedIn(id, actor);
  return st;
}
async function loggedIn(id: string, actor: string): Promise<void> {
  await adopt([id], actor);
  await (await (await import("./live.js")).agentAccounts()).forget(sharedRef(id));
}
export async function pasteSharedLogin(raw: unknown, code: unknown): Promise<void> {
  const id = idOf(raw);
  if (!(await (await import("../terminal/login-job.js")).pasteLoginJob({ ...login(id), code: String(code ?? "") }))) throw new HttpError(409, "로그인 시도가 끝났어요. 다시 시도해 주세요.");
}
const stopLogin = async (id: string): Promise<void> => { await (await import("../terminal/login-job.js")).cancelLoginJob(login(id)); };
/** 그만둔다. 아직 목록에 없는 것이면 그 사이 저장된 토큰도 지운다 — 그만둔 로그인은 흔적을 남기지 않는다. */
export async function cancelSharedLogin(raw: unknown, actor: string): Promise<void> {
  const id = idOf(raw);
  await stopLogin(id);
  if (!(await sharedSubscriptionIds()).includes(id)) await forgetToken(id, actor);
}
/** 토큰을 직접 넣는다(`claude setup-token` 이 준 것) — 로그인을 대신 돌릴 자리가 없는 배포. */
export async function putSharedToken(raw: unknown, token: unknown, actor: string): Promise<void> {
  const id = idOf(raw), r = await (await import("../org/credentials/headless-connect.js")).storeHeadlessCredential({ memberId: id, harness: HARNESS, secret: String(token ?? ""), actor, isAdmin: false });
  if (!r.ok) throw new HttpError(400, r.error);
  await loggedIn(id, actor);
}
