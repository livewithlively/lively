// 맥락 잡 샌드박스 판의 **자격** — 빌려 주기와 되받기 (#4012 T2 · codex 패리티).
//
// ── 왜 따로인가 ──────────────────────────────────────────────────────────────
// 원격 노드 리스 표(task-scheduler `LEASE_SECRET`)는 «env 로 넣으면 그 노드의 하네스가 그 자격으로 돈다» 는 약속의 표다.
//  claude 는 그렇다(CLAUDE_CODE_OAUTH_TOKEN). codex 는 **아니다** — env 가 아니라 `$CODEX_HOME/auth.json` 파일을 읽는다.
//  그 표에 codex 를 넣으면 공유 노드가 «리스가 있다» 며 codex 판을 받고, 실제로는 **그 노드 주인의 로그인**으로 돈다
//  (남의 계정 과금 · 남의 신원). 그래서 중앙 샌드박스 판의 자격은 이 표로 가른다 — 여기서는 op 가 파일로 넣어 준다.
//
// ── 되받기 ──────────────────────────────────────────────────────────────────
// codex 가 판 안에서 토큰을 갱신하면 auth.json 이 바뀐다. 판 스크립트가 그 파일을 반환 채널(out/ret)로 돌려주고,
//  여기서 **같은 계정 · 더 새것**일 때만 저장본을 바꾼다(codex-auth.codexReturnVerdict). 치우기 **전에** 불러야 한다
//  — 치우면 폴더가 사라진다.
import { dataStores } from "../db/data-stores.js";
import path from "node:path";
import { CODEX_AUTH_KIND, codexReturnVerdict } from "../org/credentials/codex-auth.js";
import { isSharedSubscriptionId } from "../ai-runs/plan.js";
import { parseAccount } from "../ai-accounts/choose.js";
import { sandboxCoordsOfDir } from "./sandbox-task.js";

/** 샌드박스 판이 빌리는 자격 — 하네스 → (멤버 비밀 종류, 게이트웨이 안에서만 쓰는 env 이름). */
export const SANDBOX_CREDS: Readonly<Record<string, { kind: string; env: string }>> = Object.freeze({
  claude: Object.freeze({ kind: "claude_setup_token", env: "CLAUDE_CODE_OAUTH_TOKEN" }),
  codex: Object.freeze({ kind: CODEX_AUTH_KIND, env: "CODEX_AUTH_JSON" }),
});

type Lookup = (owner: string, kind: string, scope: string) => Promise<{ secret: string | null } | null>;
/** (#5999) 세션 로그인에서 빌리는 접근 토큰 — 없으면 null. 워크스페이스가 껐으면 부르지 않는다. */
type SessionLease = (memberId: string) => Promise<string | null>;
type StateOf = (memberId: string) => Promise<string | null>;

const memberOwnerOf = (id: string): string => `member:${id}`;

async function defaultLookup(owner: string, kind: string, scope: string): Promise<{ secret: string | null } | null> {
  const { getMemberSecret } = await import("../org/credentials/member-secret-store.js");
  return getMemberSecret(owner, kind, scope);
}
/**
 * (#5999) 워크스페이스가 세션 로그인으로 자료 정리를 돌리게 했나 — 기본 켬. 못 읽으면 **끈 것으로**(닫힌 쪽: 끈 워크스페이스일 수 있다).
 */
export async function sessionLoginLeaseAllowed(): Promise<boolean> {
  try {
    const { itemsPool } = await import("../db/client.js");
    const r = await itemsPool.query(`SELECT context_job_session_login FROM org_runtime_config WHERE id=1`);
    return r.rows[0]?.context_job_session_login !== false;
  } catch { return false; }
}
export async function setSessionLoginLeaseAllowed(allowed: boolean, ctx: { actor?: string; source?: string } = {}): Promise<boolean> {
  const { itemsPool } = await import("../db/client.js");
  const { audit } = await import("../org/store/audit.js");
  const r = await itemsPool.query(`SELECT context_job_session_login FROM org_runtime_config WHERE id=1`);
  const before = r.rows[0]?.context_job_session_login !== false;
  if (before === allowed) return false;
  const u = await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET context_job_session_login=$1 WHERE id=1`, [allowed]);
  if (!(u.rowCount ?? 0)) throw new Error("워크스페이스 설정 행이 없어 저장하지 못했습니다");
  await audit("org_runtime_config", "1", "context_job_session_login", before, allowed, ctx.actor, ctx.source);
  return true;
}
export const sessionLeaseKey = async (memberId: string): Promise<string> => `${(await import("../terminal/catalog.js")).tenantSlug() ?? ""}|${memberId}`;
/**
 * 배차 경로의 세션 로그인 빌리기 — 갱신을 **기다리지 않는다**(background). 모자라면 뒤에서 갱신을 시작해 두고 지금은 null 을 돌려준다.
 *  그동안 sessionLeasePending 이 참이라 배차 쪽이 그 판을 «자격 없음» 으로 끝내지 않고 다음 틱으로 넘긴다(task-scheduler).
 */
/** (시험 이음매) 워크스페이스 스위치를 먼저 보고, 켜져 있을 때만 빌린다 — 스위치가 꺼졌으면 세션 로그인을 읽지도 않는다. */
export function gatedSessionLease(allowed: () => Promise<boolean>, lease: SessionLease): SessionLease {
  return async (memberId) => ((await allowed().catch(() => false)) ? lease(memberId) : null);
}
const defaultSessionLease: SessionLease = gatedSessionLease(sessionLoginLeaseAllowed, async (memberId) => {
  const { claudeSessionAccessToken } = await import("../terminal/session-login-lease.js");
  return claudeSessionAccessToken(memberId, undefined, await sessionLeaseKey(memberId), { background: true });
});
/** 이 구성원의 세션 로그인 토큰이 곧 새것이 되나(뒤에서 갱신하는 중이거나 몇십 분 안에 갱신할 수 있다) — 참이면 «자격 없음» 이 아니라 «곧 생긴다» 다. */
export async function sessionLeasePending(memberId: string): Promise<boolean> {
  const { sessionLeaseSoon } = await import("../terminal/session-login-lease.js");
  return sessionLeaseSoon(await sessionLeaseKey(memberId));
}
/**
 * 이 구성원에게 샌드박스 판이 쓸 자격이 **있나**(읽기만) — 하네스 고르기가 쓴다. 빌려 주기(sandboxLeaseFor)와 달리 갱신을 일으키지 않는다.
 *  claude 는 자료 정리 승인 또는 세션 로그인(워크스페이스가 켰을 때), codex 는 저장된 자격.
 */
export async function sandboxCredPresent(
  t: { requester: string; harness: string },
  lookup: Lookup = defaultLookup, stateOf: StateOf = defaultStateOf,
  sessionPresent: (memberId: string) => Promise<boolean> = async (id) => {
    if (!(await sessionLoginLeaseAllowed())) return false;
    return (await import("../terminal/session-login-lease.js")).claudeSessionLoginPresent(id);
  },
): Promise<boolean> {
  if (await sandboxLeaseFor(t, lookup, stateOf, async () => null)) return true;
  if (t.harness !== "claude" || isSharedSubscriptionId(t.requester)) return false;
  if ((await stateOf(t.requester).catch(() => null)) !== "active") return false;
  return sessionPresent(t.requester).catch(() => false);
}
async function defaultStateOf(id: string): Promise<string | null> {
  //  구성원이 아닌 로그인의 이름표(예전 공용 구독)는 이 길로 빌려 주지 않는다 — 에이전트의 일은 ai-accounts/logins 가 빌린다(#6745).
  if (isSharedSubscriptionId(id)) return null;
  const { getMember } = await import("../org/store/members.js");
  return (await getMember(id))?.state ?? null;
}

/**
 * 샌드박스 판에 빌려 줄 자격(env 모양). `leaseEnvFor` 와 같은 규율이다 —
 *  **활성 멤버일 때만**, 조회 실패·삭제·빈 값은 전부 «자격 없음»(undefined)으로 접는다(fail-closed).
 *
 *  (#5999 «B 방식») claude 는 자료 정리 승인(setup-token)이 없으면 그 사람의 **세션 로그인**에서 단기 접근 토큰을 빌린다
 *   (terminal/session-login-lease — 갱신 토큰은 옮기지 않는다). 순서는 늘 setup-token 먼저 — 이미 승인해 둔 사람은 종전 그대로다.
 *   codex 는 빌리지 않는다: 정식 로그인의 auth.json 은 갱신할 때마다 바뀌어 평소 로그인과 나눠 쓰면 한쪽이 무효가 된다(위 머리말).
 */
export async function sandboxLeaseFor(
  t: { requester: string; harness: string },
  lookup: Lookup = defaultLookup,
  stateOf: StateOf = defaultStateOf,
  sessionLease: SessionLease = defaultSessionLease,
): Promise<Record<string, string> | undefined> {
  const spec = Object.hasOwn(SANDBOX_CREDS, t.harness) ? SANDBOX_CREDS[t.harness] : undefined;
  if (!spec) return undefined;
  const state = await stateOf(t.requester).catch(() => null);
  if (state !== "active") return undefined;
  const sec = await lookup(memberOwnerOf(t.requester), spec.kind, "").catch(() => null);
  const v = typeof sec?.secret === "string" ? sec.secret.trim() : "";
  if (v) return { [spec.env]: v };
  if (t.harness !== "claude" || isSharedSubscriptionId(t.requester)) return undefined;   // 공용 구독에는 사람의 세션 로그인이 없다
  const tok = String((await sessionLease(t.requester).catch(() => null)) ?? "").trim();
  return tok ? { [spec.env]: tok } : undefined;
}

export type HarvestOutcome = "stored" | "none" | "rejected" | "skipped" | "error";

export interface HarvestDeps {
  /** 반환 채널 파일 내용(없으면 null). */
  read(file: string): Promise<string | null>;
  /** 저장본(복호) — 없으면 null. */
  getStored(owner: string): Promise<string | null>;
  /** 저장본을 바꾼다 — label·meta 보존은 여기서 책임진다. */
  store(owner: string, secret: string, note: Record<string, unknown>): Promise<void>;
  warn(msg: string, detail: Record<string, unknown>): void;
}

async function defaultDeps(): Promise<HarvestDeps> {
  const store = await import("../org/credentials/member-secret-store.js");
  const { localTaskFs } = await import("./tasks.js");
  const { logger } = await import("../log.js");
  return {
    read: async (file) => {
      const got = await localTaskFs.readMany([{ key: "ret", path: file, max: 64 * 1024 }]);
      return got.ret ? got.ret.buf.toString("utf8") : null;
    },
    getStored: async (owner) => (await store.getMemberSecret(owner, CODEX_AUTH_KIND, ""))?.secret ?? null,
    store: async (owner, secret, note) => {
      //  label·meta 는 **보존**한다 — setMemberSecret 은 둘 다 통째로 바꾼다(사람이 붙인 이름이 사라지지 않게).
      const cur = (await store.listMemberSecretsPublic(owner)).find((c) => c.kind === CODEX_AUTH_KIND && c.scope_key === "");
      await store.setMemberSecret(owner, CODEX_AUTH_KIND, "", {
        secret, label: cur?.label ?? null, meta: { ...(cur?.meta ?? {}), ...note },
      }, "sandbox-refresh");
    },
    warn: (msg, detail) => logger.warn(detail, msg),
  };
}

/**
 * 끝난 판의 반환 채널을 거둔다. codex 판만 뜻이 있다. **던지지 않는다** — 수확 실패가 종결·치우기를 막으면 안 된다.
 *  의뢰자 자신의 로그인으로 돈 판만 본다(#6830). 남의 계정으로 돈 판에는 접근 토큰만 주었다 — 거기서 갱신 토큰이 든 파일이 돌아왔다면 우리가 준 것이 아니다.
 */
export async function harvestSandboxReturn(
  t: { id: number; requester: string; harness: string; task_dir: string | null; ai_account?: string | null },
  inject: Partial<HarvestDeps> = {},
): Promise<HarvestOutcome> {
  if (t.harness !== "codex" || (t.ai_account && parseAccount(t.ai_account)?.id !== t.requester)) return "skipped";
  if (!sandboxCoordsOfDir(t.task_dir)) return "skipped";
  const complete = inject.read && inject.getStored && inject.store && inject.warn;
  const d = { ...(complete ? {} : await defaultDeps()), ...inject } as HarvestDeps;
  try {
    const returned = await d.read(path.posix.join(String(t.task_dir), "ret"));
    if (!returned || !returned.trim()) return "none";
    const owner = memberOwnerOf(t.requester);
    const stored = await d.getStored(owner);
    if (stored?.trim() === returned.trim()) return "none";   // 갱신하지 않았거나 이미 거두었다
    const v = codexReturnVerdict(stored, returned);
    if (!v.accept) {
      d.warn("codex 판이 돌려준 자격을 받지 않았다", { task: t.id, requester: t.requester, why: v.why });
      return "rejected";
    }
    await d.store(owner, returned.trim(), { refreshed_from_task: t.id, refreshed_at: new Date().toISOString() });
    return "stored";
  } catch (e) {
    d.warn("codex 판 반환 수확 실패", { task: t.id, requester: t.requester, err: (e as Error)?.message ?? String(e) });
    return "error";
  }
}
