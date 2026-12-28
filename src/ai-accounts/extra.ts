// 계정 더하기(#6745) — 한 사람이 AI 계정을 여러 개 두려고 따로 하는 로그인. 중앙의 홈에 해 둔 로그인(세션을 여는 것)은 건드리지 않는다.
//  · 자격은 자격 저장소의 `member:<이름표>` 칸에 암호화해 둔다. 이름표는 구성원 id 가 아니라 그 로그인 하나의 이름이다(own-claude-… · own-codex-…). 누구의 것인지는 계정 표의 주인 칸이 말한다.
//  · 로그인은 자동 실행용 로그인과 같은 길을 쓴다(terminal/login-job — 제공사의 공식 도구가 격리된 자리에서 로그인하고 자격만 돌려준다). 그 자리가 없는 배포는 토큰을 직접 받는다.
//  · 본인만 더하고 뺀다. 빼면 할당 · 승격도 함께 없어지고, 그 계정으로 돌던 일은 멈춘다.
import { randomBytes } from "node:crypto";
import { itemsPool, withTx } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { accountId, type Account, type Provider } from "./choose.js";
import { loggedInAgain } from "./live.js";
import { isLoginTag, logins } from "./logins.js";
import * as store from "./store.js";

/** 한 사람이 더할 수 있는 계정의 수. */
export const EXTRA_MAX = 10;
const HARNESS = { anthropic: "claude", openai: "codex" } as const, SECRET = { anthropic: "claude_setup_token", openai: "codex_auth_json" } as const;
const bad = (message: string, code: string, status = 400): HttpError => new HttpError(status, message, { body: { code } });
const ENDED = (): HttpError => bad("이 로그인은 이미 끝났습니다. 다시 시도하세요.", "ended", 409);
const job = (a: Account) => ({ memberId: a.id, purpose: "headless" as const, harness: HARNESS[a.provider] });

/** 이 사람이 더한 로그인인가 — 아니면 던진다(있는지도 드러내지 않는다). */
async function mine(me: string, raw: unknown): Promise<Account> {
  const m = /^login:(anthropic|openai):(own-(?:claude|codex)-[0-9a-f]{16})$/.exec(typeof raw === "string" ? raw : "");
  const a: Account | null = m ? { kind: "login", provider: m[1] as Provider, id: m[2]! } : null;
  if (!a || !isLoginTag(a.id) || (await store.accountRow(a))?.owner !== me) throw bad("없는 계정입니다. 목록을 다시 열어 주세요", "not_found", 404);
  return a;
}

/** 새로 더하거나(raw 가 없다) 다시 로그인한다. page = 화면에서 로그인한다 · token = 이 배포에는 로그인을 대신 돌릴 자리가 없어 토큰을 직접 받는다. */
export async function startExtraLogin(me: string, provider: unknown, raw: unknown, restart: boolean): Promise<{ id: string; mode: "page" | "token" }> {
  if (provider !== "anthropic" && provider !== "openai") throw bad("Claude 와 ChatGPT 계정만 더할 수 있습니다", "bad_provider");
  if (!(await import("../org/credentials/secret-box.js")).secretsEnabled()) throw bad("이 서버에는 로그인을 암호화해 둘 키가 없어 연결할 수 없습니다. 서버 관리자가 CONNECTOR_SECRET_KEY 를 설정해야 합니다", "no_secret_key");
  const a = raw ? await mine(me, raw) : await slotFor(me, provider);
  //  adminBasis none — 이 로그인은 자료 정리를 맡을 사람을 정하지 않는다(headless-connect.decideRunnerFill).
  const r = await (await import("../terminal/login-job.js")).startLoginJob({ ...job(a), restart, adminBasis: "none" });
  return { id: accountId(a), mode: r.mode === "job" ? "page" : "token" };
}
/** 새 로그인의 자리 — 로그인하다 만 자리가 있으면 그것을 다시 쓴다(빈 줄이 쌓이지 않게). */
async function slotFor(me: string, provider: Provider): Promise<Account> {
  return withTx(async (c) => {
    await store.lockAccounts(c);
    const own = (await store.ownedRows(me, c)).filter((r) => isLoginTag(r.id));
    for (const r of own) if (r.provider === provider && !(await logins.loggedIn(r))) return { kind: "login", provider, id: r.id };
    if (own.length >= EXTRA_MAX) throw bad(`계정은 ${EXTRA_MAX}개까지 더할 수 있습니다`, "too_many", 409);
    const a: Account = { kind: "login", provider, id: `own-${HARNESS[provider]}-${randomBytes(8).toString("hex")}` };
    await store.putAccount(c, a, { owner: me });
    return a;
  });
}
/** 지금 로그인의 한 장(자동 실행용 로그인의 상태와 같은 꼴 — step · url · error …). */
export async function extraLoginState(me: string, raw: unknown): Promise<Record<string, unknown>> {
  const a = await mine(me, raw), st = await (await import("../terminal/login-job.js")).loginJobHeadlessState(job(a));
  if (!st) return { step: "failed", error: ENDED().message };
  if (st.stored === true) await loggedInAgain(a);
  return st;
}
export async function pasteExtraLogin(me: string, raw: unknown, code: unknown): Promise<void> {
  if (!(await (await import("../terminal/login-job.js")).pasteLoginJob({ ...job(await mine(me, raw)), code: String(code ?? "") }))) throw ENDED();
}
/** 그만둔다. 로그인한 적이 없는 자리면 그 사이 저장된 것까지 지운다 — 그만둔 로그인은 흔적을 남기지 않는다. */
export async function cancelExtraLogin(me: string, raw: unknown, fresh: boolean): Promise<void> {
  const a = await mine(me, raw);
  await (await import("../terminal/login-job.js")).cancelLoginJob(job(a));
  if (fresh) await forget(a, me, "cancel");
}
/** 토큰을 직접 넣는다(`claude setup-token` 이 준 것 · Codex 의 auth.json) — 로그인을 대신 돌릴 자리가 없는 배포. */
export async function putExtraToken(me: string, raw: unknown, token: unknown): Promise<void> {
  const a = await mine(me, raw), r = await (await import("../org/credentials/headless-connect.js")).storeHeadlessCredential({ memberId: a.id, harness: HARNESS[a.provider], secret: String(token ?? ""), actor: me, isAdmin: false });
  if (!r.ok) throw bad(r.error, "bad_token");
  await loggedInAgain(a);
}
/** 로그아웃 — 더한 계정을 목록 · 할당 · 승격에서 빼고 자격을 지운다. */
export async function removeExtra(me: string, raw: unknown): Promise<void> {
  const a = await mine(me, raw);
  await (await import("../terminal/login-job.js")).cancelLoginJob(job(a));   // 로그인하는 중이면 먼저 멈춘다 — 뒤늦게 자격이 저장돼 되살아나지 않게
  await forget(a, me, "remove");
  (await import("../agent-runtime/live.js")).recheckJobs();
}
async function forget(a: Account, actor: string, op: string): Promise<void> {
  const [{ deleteMemberSecret, memberOwner }, { audit }] = await Promise.all([import("../org/credentials/member-secret-store.js"), import("../org/store/audit.js")]);
  await deleteMemberSecret(memberOwner(a.id), SECRET[a.provider], "");
  await withTx(async (c) => { await store.lockAccounts(c); await store.dropAccount(c, a); await audit("org_ai_account", accountId(a), op, null, null, actor, "web", c as never); });
  await store.setBlock(a, null, itemsPool);
}
