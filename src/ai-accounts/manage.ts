// 내 AI 계정 · 워크스페이스 AI 계정의 목록과 고치기 — 차례 · 이름 · 승격(#6745). 에이전트에 할당하는 것은 agent-runtime/account 가 한다(그 에이전트의 책임자를 본다).
//  부르는 쪽(capabilities/ai-accounts)이 사람 본인인지 확인한 id 를 준다. 토큰 · 이메일은 여기서 내보내지 않는다.
//   · 내 계정의 차례와 이름, 승격은 주인만. 승격은 관리자가 아니어도 된다(상민 2026-12-22).
//   · 워크스페이스 계정의 차례와 빼기는 관리자. 주인은 자기 것을 언제든 뺀다.
import { itemsPool, q, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { accountId, providerOf, sameLogin, troubleShown, type Account, type Candidate, type Listed, type PassedCode, type Provider, type Why, parseAccount } from "./choose.js";
import { importSharedSubscriptions } from "./legacy.js";
import { isAdmin, livePicker, ownerOf } from "./live.js";
import { isLoginTag, logins } from "./logins.js";
import * as store from "./store.js";

export const NAME_MAX = 60;
export interface AccountItem {
  /** kind:provider:id — 고칠 때 이 값을 돌려보낸다. */
  id: string;
  kind: Account["kind"];
  provider: Provider;
  owner: string | null;
  owner_name: string | null;
  name: string | null;
  /** 그 사람이 중앙에 해 둔 로그인인가(따로 더한 로그인이 아니다). */
  primary: boolean;
  /** 내 중앙 로그인 가운데 지금 쓰는 것이 있는 자리 — home 이면 화면이 이메일을 물어볼 수 있다. stored = 자동 실행용으로 따로 연결한 것. */
  via?: "stored" | "home";
  /** changed = 승격한 뒤 다른 계정으로 로그인했다 — 다시 승격해야 쓰인다. */
  state: "ready" | PassedCode;
  until: string | null;
  /** 이 계정을 할당해 둔 에이전트. changed = 할당한 뒤 다른 계정으로 로그인했다 — 다시 할당해야 쓰인다. */
  agents: Array<{ key: string; name: string; changed?: true }>;
  shared: boolean;
  /** 승격한 뒤 다른 계정으로 로그인했다 — 다시 승격해야 쓰인다(내 목록에만 싣는다. 워크스페이스 목록에서는 state 가 changed 다). */
  shared_changed?: true;
}
const bad = (message: string, code: string, status = 400): HttpError => new HttpError(status, message, { body: { code } });
export function parseAccountId(v: unknown): Account {
  const a = parseAccount(v);
  if (!a) throw bad("계정의 id 가 아닙니다. 목록을 다시 열어 주세요", "bad_account");
  return a;
}

/** 목록 화면은 하루 한도를 따로 보인다 — 여기서는 계정마다의 막힘만 본다. */
const picker = livePicker({ dailyLimitUntil: async () => null });
async function describe(list: readonly Listed[], why: Why): Promise<AccountItem[]> {
  const { getMember } = await import("../org/store/members.js");
  const [rows, given] = await Promise.all([
    q(itemsPool, `SELECT kind, provider, id, name, workspace_sort, shared_ref FROM org_ai_account`, []).catch((e) => { if (store.missingTable(e)) return []; throw e; }),
    q(itemsPool, `SELECT x.kind, x.provider, x.account_id AS id, x.ref, a.key, a.name FROM org_ai_account_agent x JOIN agent a ON a.key = x.agent_key WHERE a.stage <> 'retired' ORDER BY a.name, a.key`, []).catch((e) => { if (store.missingTable(e)) return []; throw e; })]);
  return Promise.all(list.map(async (x): Promise<AccountItem> => {
    const c: Candidate = { account: { kind: x.kind, provider: x.provider, id: x.id }, why, owner: x.owner ?? null, ref: x.ref ?? null };
    const [s, m] = await Promise.all([picker.state(c).then((v) => troubleShown(v, Date.now()), () => ({ code: "unknown" as const, until: null })), x.owner ? getMember(x.owner) : null]);
    const row = rows.find((r) => sameLogin(r as unknown as Account, x)), via = why === "requester" && x.kind === "login" && !isLoginTag(x.id) ? await logins.sourceOf(x).catch(() => null) : null;
    //  표지를 모르면(적힌 것이 없거나 지금 읽지 못했거나) 바뀌었다고 하지 않는다 — 고르는 쪽(pick)과 같다.
    const to = given.filter((r) => sameLogin(r as unknown as Account, x)), now = why === "requester" && (row?.shared_ref || to.some((r) => r.ref)) ? await logins.refOf(x).catch(() => null) : null;
    const moved = (ref: unknown): boolean => !!now && typeof ref === "string" && ref !== now;
    return {
      ...(via ? { via } : {}), ...(row?.workspace_sort != null && moved(row.shared_ref) ? { shared_changed: true as const } : {}),
      id: accountId(x), kind: x.kind, provider: x.provider, owner: x.owner ?? null, owner_name: m ? String((m.use_nickname && m.nickname) || m.display_name || m.id) : null, name: (row?.name as string | null) ?? null,
      primary: x.kind === "login" && !isLoginTag(x.id), state: s?.code ?? "ready", until: s?.until ? new Date(s.until).toISOString() : null,
      agents: to.map((r) => ({ key: String(r.key), name: String(r.name), ...(moved(r.ref) ? { changed: true as const } : {}) })), shared: row?.workspace_sort != null,
    };
  }));
}

export interface AccountsView {
  mine: AccountItem[];
  /** 관리자가 아니면 이름과 AI 만 싣는다(상태 · 차례를 고치는 값은 없다). */
  workspace: Array<Partial<AccountItem> & Pick<AccountItem, "provider" | "kind" | "owner_name">>;
  is_admin: boolean;
  /** 워크스페이스 계정이 하나도 없다 — 로그인한 사람에게 승격할지 묻는다. */
  first: boolean;
  /** 할당할 수 있는 에이전트와, 그 에이전트의 모델이 어느 회사의 것인가. 기본 에이전트가 맨 앞이다. */
  agents: Array<{ key: string; name: string; provider: Provider }>;
  /** API 키로 한 앱이 하루에 쓸 수 있는 토큰(에이전트의 일은 모두 합쳐 하나로 센다). 0 이면 한도가 없다. 관리자에게만 있다. */
  daily_tokens?: number;
}
async function agentsToAssign(): Promise<AccountsView["agents"]> {
  const rows = await q(itemsPool, `SELECT a.key, a.name, a.run_setup FROM agent a WHERE a.stage <> 'retired' ORDER BY (a.id = (SELECT agent_id FROM agent_default WHERE id = 1)) DESC NULLS LAST, a.name, a.key`, []).catch((e) => { if (["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) return []; throw e; });
  const { runChoiceOf } = await import("../v6/record/run-setup.js");
  return rows.map((r) => ({ key: String(r.key), name: String(r.name), provider: providerOf(runChoiceOf(r.run_setup).model) }));
}
/** API 키로 도는 일의 하루 한도 — 앱마다 하나다(org/policies/ai-run-policy). */
export async function dailyTokens(): Promise<number> { return (await (await (await import("../ai-runs/live.js")).liveAiRunDeps()).policy()).daily_tokens_per_app; }
/**
 * 기본 로그인 둘(Claude · ChatGPT)을 정리 업무가 쓰는 차례대로 보인다(#6830) — 차례를 정한 적이 없으면 예전에 고른 기본 AI 가, 그것도 없으면 Claude 가 먼저다(headless-choice.getHeadlessPref).
 *  차례를 정한 사람의 기본은 그 차례에서 나오므로 바뀌는 것이 없다.
 */
function shownOrder(list: readonly Listed[], me: string, first: "claude" | "codex"): readonly Listed[] {
  const at = (p: Provider): number => list.findIndex((x) => x.kind === "login" && x.id === me && x.provider === p);
  const [want, other] = first === "codex" ? [at("openai"), at("anthropic")] : [at("anthropic"), at("openai")];
  if (want < 0 || other < 0 || want < other) return list;
  const out = [...list], [x] = out.splice(want, 1);
  out.splice(other, 0, x!);
  return out;
}
export async function accountsView(me: string): Promise<AccountsView> {
  logins.forget(me);   // 방금 로그인하고 이 화면으로 돌아왔을 수 있다
  const { getHeadlessPref } = await import("../org/credentials/headless-choice.js");
  const [{ pools }, admin, pref] = await Promise.all([picker.pools({ asker: { kind: "person", memberId: me }, agentKey: null }), isAdmin(me), getHeadlessPref(me)]);
  const [mine, workspace, agents, daily] = await Promise.all([describe(shownOrder(pools.mine, me, pref.default ?? "claude"), "requester"), describe(pools.workspace, "workspace"), agentsToAssign(), admin ? dailyTokens() : null]);
  return {
    //  로그인하지 않은 것은 목록에 없다 — 화면은 [계정 추가] 로 로그인하게 한다. 승격 · 할당해 둔 것이면 남긴다(로그인이 없어 쓰이지 않는다는 것을 알아야 한다).
    mine: mine.filter((x) => x.state !== "none" || x.shared || x.agents.length > 0),
    workspace: admin ? workspace : workspace.map((x) => ({ provider: x.provider, kind: x.kind, owner_name: x.owner_name, name: x.name })),
    is_admin: admin, first: !workspace.length, agents, ...(daily !== null ? { daily_tokens: daily } : {}),
  };
}

async function log(c: Db, a: string, op: string, before: unknown, after: unknown, actor: string): Promise<void> {
  const { audit } = await import("../org/store/audit.js");
  await audit("org_ai_account", a, op, before, after, actor, "web", c as never);
}
const STALE = (): HttpError => bad("그 사이 목록이 바뀌었습니다. 다시 열어 주세요", "stale", 409);
/** 보던 목록과 같은 계정들인지 보고, 차례를 통째로 다시 적는다. */
function sameSet(ids: unknown, now: readonly Account[]): Account[] {
  const list = Array.isArray(ids) ? ids.map(parseAccountId) : [];
  if (list.length !== now.length || new Set(list.map(accountId)).size !== list.length || now.some((x) => !list.some((y) => sameLogin(x, y)))) throw STALE();
  return list;
}
export async function reorderMine(me: string, ids: unknown): Promise<void> {
  const shown = (await accountsView(me)).mine.map((x) => parseAccountId(x.id)), list = sameSet(ids, shown);
  await withTx(async (c) => { await store.lockAccounts(c); await store.orderMine(c, me, list); await log(c, `member:${me}`, "order_mine", shown.map(accountId), list.map(accountId), me); });
}
export async function reorderWorkspace(actor: string, ids: unknown): Promise<void> {
  if (!(await isAdmin(actor))) throw bad("워크스페이스 계정의 순서는 관리자가 정합니다", "admin_only", 403);
  const shown = (await picker.pools({ asker: { kind: "none" }, agentKey: null })).pools.workspace, list = sameSet(ids, shown);
  await withTx(async (c) => { await store.lockAccounts(c); await store.orderWorkspace(c, list); await log(c, "*", "order_workspace", shown.map(accountId), list.map(accountId), actor); });
}
export async function renameAccount(actor: string, id: unknown, name: unknown): Promise<void> {
  const a = parseAccountId(id), v = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  if (v.length > NAME_MAX) throw bad(`이름은 ${NAME_MAX}자까지입니다`, "too_long");
  const owner = await ownerOf(a);
  if (owner !== actor && !(await isAdmin(actor))) throw bad("이 계정의 이름은 주인이나 관리자가 바꿉니다", "not_owner", 403);
  await withTx(async (c) => { await store.lockAccounts(c); await store.putAccount(c, a, { name: v || null, ...(owner ? { owner } : {}) }); await log(c, accountId(a), "rename", null, { name: v || null }, actor); });
}
/** 승격 — 내 계정을 워크스페이스의 모든 에이전트가 쓰게 한다. 누르는 순간이 동의다. */
export async function shareAccount(me: string, id: unknown): Promise<void> {
  await importSharedSubscriptions();
  const a = parseAccountId(id);
  if (a.kind !== "login" || (await ownerOf(a)) !== me) throw bad("승격은 그 계정의 주인만 합니다", "not_owner", 403);
  if (!(await logins.loggedIn(a))) throw bad("먼저 이 계정에 로그인해 주세요", "login_required");
  const ref = await logins.refOf(a);
  await withTx(async (c) => {
    await store.lockAccounts(c);
    const list = await store.workspaceRows(c), cur = list.find((x) => sameLogin(x, a));
    //  이미 승격했으면 차례는 그대로 두고 표지만 새로 적는다(다른 계정으로 바꿔 로그인한 뒤 다시 승격한 것).
    await store.putAccount(c, a, { owner: me, workspaceSort: cur?.workspaceSort ?? (list.length ? Math.max(...list.map((x) => x.workspaceSort!)) + 1 : 0), sharedRef: ref, sharedBy: me, sharedAt: new Date().toISOString() });
    await log(c, accountId(a), "share", cur ? { ref: cur.sharedRef } : null, { ref }, me);
  });
}
/** 워크스페이스 계정에서 뺀다 — 주인이나 관리자. 개인 계정은 그대로 남고, 그 계정으로 돌던 남의 일은 멈춘다. */
export async function unshareAccount(actor: string, id: unknown): Promise<void> {
  const a = parseAccountId(id);
  if (a.kind !== "login") throw bad("API 키는 연결 설정에서 지웁니다", "is_key");
  if ((await ownerOf(a)) !== actor && !(await isAdmin(actor))) throw bad("워크스페이스 계정에서 빼는 것은 그 계정의 주인이나 관리자가 합니다", "not_owner", 403);
  const gone = await withTx(async (c) => {
    await store.lockAccounts(c);
    const cur = await store.accountRow(a, c);
    if (cur?.workspaceSort == null) return false;
    //  주인이 없는 로그인(예전에 워크스페이스에 바로 등록한 것)은 목록에서 빠지면 쓸 곳이 없다 — 자격까지 지운다.
    if (cur.owner) await store.putAccount(c, a, { workspaceSort: null, sharedRef: null, sharedBy: null, sharedAt: null });
    else await store.dropAccount(c, a);
    await log(c, accountId(a), "unshare", { owner: cur.owner, name: cur.name }, null, actor);
    return cur.owner ? "shared" : "direct";
  });
  if (!gone) return;
  if (gone === "direct" && isLoginTag(a.id)) {
    const { deleteMemberSecret, memberOwner } = await import("../org/credentials/member-secret-store.js");
    await deleteMemberSecret(memberOwner(a.id), "claude_setup_token", "");
  }
  (await import("../agent-runtime/live.js")).recheckJobs();
}
