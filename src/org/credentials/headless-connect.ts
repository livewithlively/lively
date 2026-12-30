// 사람 없이 도는 작업의 자격 — **저장 · 상태 · 실패 알림** (#4012 T12 · #4051).
//
//  화면에서 발급한 자격(terminal/headless-login-run)을 멤버 비밀로 저장하고, 워크스페이스 실행 멤버가 **한 번도 정해진 적
//  없으면** 그 사람으로 채운다. 그리고 맥락 잡이 자격 때문에 멈추면 그 사실을 **그 멤버의 화면**으로 올린다 — 종전엔
//  `no_credential` 이 잡 요약 안쪽에만 남고 잡 겉상태는 초록이라(증류·분류·관리 액션은 늘 ok 를 돌려준다), 증류가
//  며칠째 0건이어도 아무도 몰랐다.
//
//  ── 기본 실행 멤버를 누가 채우나 ──
//   · 채우는 것은 **관리자**가 연결했을 때뿐이다. 실행 멤버는 워크스페이스의 모든 맥락 잡이 **그 사람 구독으로** 돈다는
//     뜻이라, 팀 워크스페이스에서 일반 멤버가 먼저 연결했다고 그 사람 계정으로 과금되게 두면 안 된다(그 사람은 되돌릴
//     권한도 없다). 개인 워크스페이스의 주인은 관리자다 — «첫 사용자도 혼자» 가 그대로 성립한다.
//   · **한 번도 정해진 적 없을 때만** 채운다. 관리자가 비워 둔 것(DB 에 명시적 null)은 결정이므로 건드리지 않는다
//     (context-job-policy 머리말 — 비운 것이 되살아나면 사람이 끈 것이 안 꺼진다). env 시드가 있으면 그것이 값이다.
//   · ★ «관리자» 는 헤드리스 경로의 한 벌(headlessAdminFor)로 잰다 — 토큰(세션)의 admin 이거나 **구성원의 실제 역할**이
//     admin 이면 관리자다(데스크톱 기기 토큰엔 admin 이 없다 — 실측 2026-09-17). 정적·앱 토큰은 안 된다.
import { dataStores } from "../../db/data-stores.js";
import { HEADLESS_LABEL, HEADLESS_LOGIN_HARNESSES, HEADLESS_SECRET_KIND, isSetupTokenShaped, type HeadlessLoginHarness } from "../../terminal/headless-login-flow.js";
import { parseCodexAuth } from "./codex-auth.js";
import { PLAN_CHECK, PLAN_FIX } from "../../ai-accounts/choose.js";
import { isPlanFailure } from "../../node/task-failure.js";

// ── 관리자 판정 ───────────────────────────────────────────────────────────────

/** (순수) 구성원 기록이 «지금» 관리자인가 — 활성 + admin 역할. 모르는 모양이면 아니다. */
export function isActiveAdminMember(m: { state?: unknown; scopes?: unknown } | null | undefined): boolean {
  return !!m && m.state === "active" && Array.isArray(m.scopes) && m.scopes.includes("admin");
}

/**
 * 이 구성원이 지금 관리자인가 — **로그인 토큰의 권한이 아니라 구성원의 실제 역할**(org_member)로 잰다.
 *
 *  ⚠ 왜(실측 2026-09-17, lively-46e3): 관리자인 상민님이 연결했는데 기본 실행 멤버가 안 정해졌다. 같은 조건의 실 DB
 *   재현에서 요청 주체가 비관리자일 때와 결과가 똑같았다(`not-admin`). 데스크톱 앱은 기기 코드 로그인(`lively login`)의
 *   토큰으로 화면을 띄우는데, 그 토큰은 «관리 권한 포함» 을 따로 승인하지 않으면 admin·runtime 을 뺀다
 *   (device-auth grantableScopes). 그래서 **관리자 본인도 데스크톱에서는 관리자가 아니었다** — 첫 사용자가 혼자 못 끝낸다.
 *  이 판정이 여는 것은 하나뿐이다: **자기 자신을, 한 번도 정해진 적 없는 실행 멤버 자리에** 앉히기
 *   (fillContextJobRunnerIfUnset). 기기 토큰이 관리 권한을 빼는 까닭(에이전트가 org_* 관리 기능을 못 쓰게)과 부딪히지
 *   않는다 — 임의 설정 변경이 아니고, 비관리자 구성원은 여전히 안 되며, 이미 정해졌거나 관리자가 비운 자리는 그대로다.
 *  못 읽으면 false(닫힌 쪽 — 저장은 그대로 성공한다).
 */
export async function memberIsAdminNow(
  memberId: string,
  lookup?: (id: string) => Promise<{ state?: unknown; scopes?: unknown } | null>,
): Promise<boolean> {
  try {
    const get = lookup ?? (async (id: string) => (await import("../store/members.js")).getMember(id));
    return isActiveAdminMember(await get(memberId));
  } catch {
    return false;
  }
}

/**
 * 헤드리스 경로의 «관리자인가» — **한 벌**(연결 저장 · 상태 조회 · 화면 정하기가 모두 이것만 부른다).
 *  · 회수할 수 없는 정적 토큰(AUTH_TOKENS_JSON)과 앱 세션 토큰은 이 정책 쓰기를 못 한다 — web.ts 의 B5(정적 토큰의
 *    관리·런타임 변경 금지) · requireAppTool(앱 grant 축소)과 같은 선이다(리뷰 #4051).
 *  · 그 밖에는 **토큰(세션)이 admin 이거나, 구성원의 실제 역할이 admin** 이면 관리자다. 합집합이라 종전(토큰 판정)보다
 *    좁아지지 않는다 — 셀프호스트 다중 워크스페이스의 보조 워크스페이스에선 구성원 조회가 비어 올 수 있어(신원 표는 상수
 *    테넌트에 못박혀 있다) 토큰 판정이 받친다(리뷰 #4051).
 */
export async function headlessAdminFor(
  user: { tokenSource?: unknown; appId?: unknown; scopes?: unknown },
  memberId: string,
  lookup?: (id: string) => Promise<{ state?: unknown; scopes?: unknown } | null>,
): Promise<boolean> {
  return adminFromBasis(headlessAdminBasis(user), memberId, lookup);
}

/**
 * 관리자 판정의 **근거** — 위 판정을 «토큰에서 읽는 부분» 과 «구성원 역할을 읽는 부분» 으로 가른 것(#4067).
 *  CP 로그인 판은 결과를 **사용자 토큰 없이** 넘긴다. 그래서 시작 요청이 근거를 적어 두고(org_login_job.admin_basis)
 *  결과가 올 때 adminFromBasis 로 잰다 — 구성원 역할은 그때 다시 읽는다(시작과 결과 사이에 바뀌었으면 결과 때의 역할).
 *  · none   — 정적·앱 토큰(관리자일 수 없다)
 *  · token  — 토큰(세션)이 admin
 *  · member — 그 밖: 구성원의 실제 역할로 잰다
 */
export type HeadlessAdminBasis = "none" | "token" | "member";
export const HEADLESS_ADMIN_BASES: readonly HeadlessAdminBasis[] = Object.freeze(["none", "token", "member"]);

export function headlessAdminBasis(user: { tokenSource?: unknown; appId?: unknown; scopes?: unknown }): HeadlessAdminBasis {
  if (user.tokenSource === "static" || user.appId) return "none";
  if (Array.isArray(user.scopes) && user.scopes.includes("admin")) return "token";
  return "member";
}

/** 근거로 판정한다. 모르는 근거는 관리자가 아니다(닫힌 쪽). */
export async function adminFromBasis(
  basis: unknown,
  memberId: string,
  lookup?: (id: string) => Promise<{ state?: unknown; scopes?: unknown } | null>,
): Promise<boolean> {
  if (basis === "token") return true;
  if (basis === "member") return memberIsAdminNow(memberId, lookup);
  return false;
}

// ── «연결됨» — 한 벌 ─────────────────────────────────────────────────────────

type SecretRow = { kind: string; scope_key?: string | null; has_secret?: boolean | null };

/** (순수) 이 하네스의 헤드리스 자격 행(기본 칸). 없으면 undefined. */
export function headlessCredentialRow<T extends SecretRow>(rows: readonly T[], h: HeadlessLoginHarness): T | undefined {
  return rows.find((x) => x.kind === HEADLESS_SECRET_KIND[h] && (x.scope_key ?? "") === "");
}

/**
 * (순수) 판(중앙 샌드박스)이 빌릴 헤드리스 자격이 하나라도 있나.
 *  화면의 «연결됨»(버튼이 뜨는 조건)과 서버의 409(자격 없는 멤버를 앉히지 않는다)가 **같은 규칙**이어야 한다 —
 *  둘이 갈리면 버튼은 뜨는데 누르면 거절된다(리뷰 #4051).
 */
export function hasHeadlessCredential(rows: readonly SecretRow[]): boolean {
  return HEADLESS_LOGIN_HARNESSES.some((h) => !!headlessCredentialRow(rows, h)?.has_secret);
}

// ── 저장 ─────────────────────────────────────────────────────────────────────

export type RunnerFill =
  | "filled"        // 비어 있어서 이 사람으로 채웠다
  | "already-set"   // 이미 누군가로 정해져 있다(이 사람일 수도 있다)
  | "cleared"       // 관리자가 비워 둔 상태다 — 결정이므로 두었다
  | "not-admin"     // 관리자가 아니라 워크스페이스 기본값을 바꾸지 않았다
  | "error";        // 설정을 못 읽거나 못 썼다(저장 자체는 성공)

/**
 * (순수) 기본 실행 멤버를 채울지.
 *  source 는 context_job_policy 의 출처(db · env · default) — `default` 만 «한 번도 정해진 적 없음» 이다.
 */
export function decideRunnerFill(o: { current: string | null; source: "db" | "env" | "default"; isAdmin: boolean }): Exclude<RunnerFill, "filled" | "error"> | "fill" {
  if (o.current) return "already-set";
  if (o.source === "db") return "cleared";
  if (!o.isAdmin) return "not-admin";
  return "fill";
}

/** (순수) 저장 직전 검사 — 러너가 잡은 값이 그 하네스 자격의 모양인가. 틀리면 사람에게 보일 한 줄. */
export function validateHeadlessSecret(h: HeadlessLoginHarness, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: false, error: "로그인 정보를 받지 못했습니다. 다시 시도하세요." };
  if (h === "claude") {
    return isSetupTokenShaped(v) ? { ok: true, value: v } : { ok: false, error: "받은 로그인 정보의 형식이 올바르지 않습니다. 다시 시도하세요." };
  }
  return parseCodexAuth(v) ? { ok: true, value: v } : { ok: false, error: "ChatGPT 로그인 정보를 읽지 못했습니다. 다시 시도하세요." };
}

export interface StoreDeps {
  /** 기존 행(label·meta 보존용). */
  current(owner: string, kind: string): Promise<{ label: string | null; meta: Record<string, unknown> } | null>;
  store(owner: string, kind: string, secret: string, label: string | null, meta: Record<string, unknown>, actor: string): Promise<void>;
  policy(): Promise<{ current: string | null; source: "db" | "env" | "default" }>;
  /** 원자적으로 «정해진 적 없을 때만» 채운다. 채웠으면 true. */
  fillRunner(memberId: string, actor: string): Promise<boolean>;
  now(): Date;
}

async function defaultStoreDeps(): Promise<StoreDeps> {
  const store = await import("./member-secret-store.js");
  const rc = await import("../store/runtime-config.js");
  return {
    current: async (owner, kind) => {
      const row = (await store.listMemberSecretsPublic(owner)).find((c) => c.kind === kind && c.scope_key === "");
      return row ? { label: row.label ?? null, meta: (row.meta ?? {}) as Record<string, unknown> } : null;
    },
    store: async (owner, kind, secret, label, meta, actor) => {
      await store.setMemberSecret(owner, kind, "", { secret, label, meta }, actor);
    },
    policy: async () => ({
      current: (await rc.getRuntimeConfig()).context_job_policy?.runner_member ?? null,
      source: await rc.getContextJobPolicySource(),
    }),
    fillRunner: (memberId, actor) => rc.fillContextJobRunnerIfUnset(memberId, actor, "headless-connect"),
    now: () => new Date(),
  };
}

export type StoreOutcome =
  | { ok: true; kind: string; runner: RunnerFill }
  | { ok: false; error: string };

/**
 * 화면에서 받은 헤드리스 자격을 저장한다. **던지지 않는다** — 실패는 사람에게 보일 한 줄로 돌려준다.
 *  ⚠ 비밀값은 어디에도 로그로 남기지 않는다(오류 문구에도 싣지 않는다).
 */
export async function storeHeadlessCredential(
  o: { memberId: string; harness: HeadlessLoginHarness; secret: string; actor: string; isAdmin: boolean },
  inject: Partial<StoreDeps> = {},
): Promise<StoreOutcome> {
  const checked = validateHeadlessSecret(o.harness, o.secret);
  if (!checked.ok) return checked;
  const complete = inject.current && inject.store && inject.policy && inject.fillRunner && inject.now;
  const d = { ...(complete ? {} : await defaultStoreDeps()), ...inject } as StoreDeps;
  const owner = `member:${o.memberId}`;
  const kind = HEADLESS_SECRET_KIND[o.harness];
  try {
    const cur = await d.current(owner, kind).catch(() => null);
    //  label·meta 는 **보존**한다 — setMemberSecret 은 둘 다 통째로 바꾼다(사람이 붙인 이름이 사라지지 않게).
    //   어디서 왔는지는 meta 에 남긴다(화면 발급 · 시각) — 등록 화면이 «화면에서 연결함» 을 말할 근거다.
    await d.store(owner, kind, checked.value, cur?.label ?? null,
      { ...(cur?.meta ?? {}), issued_via: "screen", issued_at: d.now().toISOString() }, o.actor);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    //  암호화 키 미설정 등 — 그 문장은 비밀을 담지 않는다.
    return { ok: false, error: `로그인 정보를 저장하지 못했습니다. ${msg.slice(0, 160)}` };
  }
  //  #6745 앞의 로그인에 난 막힘(한도 · 로그인 끊김)을 새 로그인이 잇지 않게 한다.
  if (!complete) await import("../../ai-accounts/live.js").then((m) => m.loggedInAgain({ kind: "login", provider: o.harness === "codex" ? "openai" : "anthropic", id: o.memberId })).catch(() => undefined);
  let runner: RunnerFill = "error";
  try {
    const p = await d.policy();
    const v = decideRunnerFill({ current: p.current, source: p.source, isAdmin: o.isAdmin });
    runner = v === "fill" ? (await d.fillRunner(o.memberId, o.actor) ? "filled" : "already-set") : v;
  } catch { /* 저장은 끝났다 — 기본값 채우기 실패로 사람을 막지 않는다 */ }
  return { ok: true, kind, runner };
}

export interface ClaimDeps {
  /** 이 멤버를 앉혀도 일이 도나 — 그 사람의 로그인(따로 연결한 것 · 중앙 컴퓨터의 것)이나 워크스페이스의 로그인 계정이 하나라도 있다. */
  hasCredential(memberId: string): Promise<boolean>;
  policy: StoreDeps["policy"];
  fillRunner: StoreDeps["fillRunner"];
}

const NO_LOGIN = "먼저 환경설정의 AI 계정에서 Claude 나 ChatGPT 에 로그인해 주세요. 쓸 계정이 없으면 작업이 멈춥니다.";
export type ClaimOutcome =
  | { ok: true; runner: Exclude<RunnerFill, "not-admin" | "error"> }
  | { ok: false; status: 403 | 409; error: string };

/**
 * 화면의 [이 워크스페이스의 실행 멤버로 정하기] — 연결은 됐는데 실행 멤버가 비어 있을 때(예: 예전 판에서 연결했거나
 *  채우기가 실패했을 때) 사람이 스스로 마무리하는 길이다. 연결 저장의 자동 채우기와 **같은 규칙**이다:
 *  · 대상은 언제나 **요청한 본인**이다(다른 멤버 id 를 받지 않는다).
 *  · 관리자여야 한다 — 판정은 요청의 토큰을 보는 경로가 headlessAdminFor 로 해서 넘긴다(정적·앱 토큰 제외).
 *  · 돌 계정이 있어야 한다(ClaimDeps.hasCredential) — 하나도 없으면 모든 맥락 잡이 `no_credential` 로 멈춘다.
 *  · 한 번도 정해진 적 없을 때만 채운다(관리자가 비운 자리 · 이미 정해진 자리는 그대로 — 결과로 말한다).
 */
export async function claimRunnerFromScreen(
  o: { memberId: string; actor: string; isAdmin: boolean },
  inject: Partial<ClaimDeps> = {},
): Promise<ClaimOutcome> {
  if (!o.isAdmin) {
    return { ok: false, status: 403, error: "관리자만 이 워크스페이스의 실행 멤버를 정할 수 있어요." };
  }
  const complete = inject.hasCredential && inject.policy && inject.fillRunner;
  const d = { ...(complete ? {} : await defaultClaimDeps()), ...inject } as ClaimDeps;
  if (!(await d.hasCredential(o.memberId))) {
    return { ok: false, status: 409, error: NO_LOGIN };
  }
  const p = await d.policy();
  const v = decideRunnerFill({ current: p.current, source: p.source, isAdmin: true });
  switch (v) {
    case "fill": return { ok: true, runner: (await d.fillRunner(o.memberId, o.actor)) ? "filled" : "already-set" };
    case "already-set":
    case "cleared": return { ok: true, runner: v };
    default: return { ok: false, status: 403, error: "관리자만 이 워크스페이스의 실행 멤버를 정할 수 있어요." };   // 위에서 걸렀다
  }
}

/**
 * [내가 맡기] — 이미 정해진 사람이 있어도 자료 정리를 **내가 맡는다**(#6657). 이미 정해진 자리를 바꾸는 일이라 claimRunnerFromScreen 보다 좁다:
 *  · 로그인 자체에 관리 권한이 있어야 한다(basis === "token"). 기기 토큰(«member» — 구성원 역할로만 관리자)은 관리 권한을 일부러
 *    뺀 것이라(memberIsAdminNow 머리말) 빈 자리 채우기까지만 되고, 남의 자리를 바꾸는 것은 안 된다.
 *  · 대상은 언제나 요청한 본인 · 돌 계정이 있어야 한다 — 위와 같은 까닭이다.
 *  정리 작업(예약)에 따로 적힌 사람도 비운다 — 남겨 두면 그 작업은 계속 옛 사람의 이름으로 돌아, 화면에서 바꾼 것이 듣지 않는다.
 *   증류기에 적힌 계정은 그대로 둔다: 그 칸은 그 사람의 자료(메일 등)를 읽는 권한이기도 해서(distiller resolveSourceViewer) 지우면 자료가 빠진다.
 */
export async function replaceRunnerFromScreen(
  o: { memberId: string; actor: string; basis: HeadlessAdminBasis },
  inject: { hasCredential?: (id: string) => Promise<boolean>; setRunner?: (id: string, actor: string) => Promise<void>; clearJobs?: (actor: string) => Promise<number> } = {},
): Promise<{ ok: true; runner: "replaced"; jobs: number } | { ok: false; status: 403 | 409; error: string }> {
  if (o.basis !== "token") return { ok: false, status: 403, error: "관리자만 자료 정리를 맡을 사람을 바꿀 수 있어요." };
  const has = inject.hasCredential ?? (await defaultClaimDeps()).hasCredential;
  if (!(await has(o.memberId))) return { ok: false, status: 409, error: NO_LOGIN };
  //  비우기가 먼저다 — 도중에 실패하면 맡은 사람이 옛 사람 그대로라 화면에 [내가 맡기] 가 남고, 다시 누르면 마저 된다.
  const jobs = await (inject.clearJobs ?? clearContextJobRequesters)(o.actor);
  await (inject.setRunner ?? defaultSetRunner)(o.memberId, o.actor);
  return { ok: true, runner: "replaced", jobs };
}

async function defaultSetRunner(memberId: string, actor: string): Promise<void> {
  const { updateRuntimeConfig } = await import("../store/runtime-config.js");
  await updateRuntimeConfig({ context_job_policy: { runner_member: memberId } }, actor, "headless-change");
}

/** 팀 자료를 정리하는 예약 작업 — 일반 에이전트 예약(agent_headless)은 만든 사람의 일이라 넣지 않는다. */
export const CONTEXT_JOB_ACTIONS: readonly string[] = Object.freeze(["distill_sources_headless", "classify_knowledge_headless", "run_managers", "map_unmapped_headless"]);

async function clearContextJobRequesters(actor: string): Promise<number> {
  const { itemsPool } = await import("../../db/client.js");
  const { audit } = await import("../store/audit.js");
  const jobs = await itemsPool.query(`SELECT id, params FROM org_cron WHERE action = ANY($1::text[]) AND btrim(COALESCE(params->>'requester','')) <> ''`, [CONTEXT_JOB_ACTIONS]);
  for (const j of jobs.rows as Array<{ id: string; params: Record<string, unknown> }>) {
    const { requester: _old, ...params } = j.params;
    await dataStores.agents(itemsPool).query(`UPDATE org_cron SET params = params - 'requester', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1`, [j.id, actor]);
    await audit("org_cron", j.id, "update", { params: j.params }, { params }, actor, "headless-change");
  }
  return jobs.rows.length;
}

async function defaultClaimDeps(): Promise<ClaimDeps> {
  const store = await import("./member-secret-store.js");
  const rc = await import("../store/runtime-config.js");
  const base = await defaultStoreDeps();
  return {
    //  (#5999 «B 방식») 중앙 로그인도 자격이다 — 자료 정리 승인이 없어도 그 로그인으로 판이 돈다. 자기 로그인이 없어도 이어서 쓸 워크스페이스 계정이 있으면 그것으로 돈다(#6830).
    hasCredential: async (id) => hasHeadlessCredential(await store.listMemberSecretsPublic(`member:${id}`))
      || Object.values(await sessionLoginsOf(id)).includes(true)
      || (await (await import("../../ai-accounts/duty-live.js")).spareLogins(id, null)).length > 0,
    policy: base.policy,
    //  감사 출처를 자동 채우기("headless-connect")와 가른다 — 둘 중 어느 길이 정했는지가 진단의 시작이다(리뷰 #4051).
    fillRunner: (memberId, actor) => rc.fillContextJobRunnerIfUnset(memberId, actor, "headless-claim"),
  };
}

// ── 상태 ─────────────────────────────────────────────────────────────────────

/** 자격 때문에 멈춘 맥락 잡 한 건(가장 최근). */
export interface HeadlessFailure {
  at: string;
  /** no_credential(자격 없음) · auth_failure(인증 실패). */
  reason: "no_credential" | "auth_failure";
  /** 사람에게 보일 한 줄. */
  message: string;
  task_id: number;
  /** 거절된 까닭이 구독이다 — 로그인은 되어 있다. */
  plan?: true;
}

/**
 * 이 사람의 «자료 정리 승인» 이 필요한가 — 왜(#5999 결정 8: 구성원은 AI 로그인 한 번이면 된다).
 *  stored = 이미 승인됨 · runner_covers = 워크스페이스 실행 계정(다른 사람)의 승인으로 돈다 ·
 *  runner_not_ready = 실행 계정(다른 사람)의 승인이 없거나 실패 중 — 내가 승인해도 소용없다(그 사람이 해야 한다) ·
 *  i_am_runner = 내가 실행 계정 · no_runner = 실행 계정이 없다(잡을 만든 사람 계정으로 돈다) ·
 *  lane_names_me = 나를 실행 계정으로 적은 레인(증류기·분류기·관리기)이나 예약 작업이 켜져 있다 · failing = 저장된 승인이 실패하고 있다 ·
 *  session_login = 내 계정으로 돌지만 중앙 컴퓨터에 해 둔 내 로그인으로 돈다(#5999 «B 방식» — 따로 승인할 것이 없다) ·
 *  unknown = 나를 적은 레인·작업이 있는지 지금 못 읽었다 — 묻는 쪽으로 닫는다(필요한 사람에게 «필요 없음» 이라 말하는 것이 더 나쁘다).
 */
export type HeadlessNeedReason = "stored" | "session_login" | "runner_covers" | "runner_not_ready" | "i_am_runner" | "no_runner" | "lane_names_me" | "failing" | "unknown";

/**
 * (순수) 자료 정리(증류·분류·관리)는 실행 계정으로 돈다 — 증류기에 적은 계정 → 워크스페이스 실행 계정 → 잡을 만든 사람
 *  (scheduler/actions/_headless.resolveJobRunner). 그래서 **내 계정으로 돌 일이 없는 구성원에게는 두 번째 승인을 묻지 않는다.**
 *  종전에는 수집을 켜는 사람마다 승인을 받게 했다 — 그 승인이 쓰이지 않는 사람에게도.
 */
export function headlessNeedOf(o: {
  me: string; connected: boolean; failing: boolean;
  /** 워크스페이스 실행 계정(없으면 null). */
  runner: string | null;
  /** 그 실행 계정의 이 하네스 승인이 살아 있나 — 모르면 null(닫힌 쪽: 준비되지 않은 것으로 읽는다). */
  runnerReady: boolean | null;
  /**
   * 나를 실행 계정으로 **명시한** 켜진 것의 수 — 레인(증류기·분류기·관리기)의 requester 와 예약 작업의 params.requester.
   *  둘 다 워크스페이스 실행 계정보다 앞선다(resolveJobRunner 의 explicit). 못 읽었으면 null.
   */
  lanesNamingMe: number | null;
  /**
   * (#5999 «B 방식») 이 AI 의 내 중앙 로그인이 있고 워크스페이스가 그것으로 자료 정리를 돌리게 했나 — 그러면 내 계정으로 도는 일도
   *  따로 승인할 것이 없다. 모르거나(null) 없으면(false) 종전 판정.
   */
  sessionLogin?: boolean | null;
  /**
   * 승인 없이(세션 로그인으로) 돈 내 작업이 **최근에 자격 때문에 실패했고 그 뒤 성공이 없다** — 그러면 «세션 로그인으로 돈다» 고
   *  말하지 않는다(격리 리뷰 2026-12-10: 세션 로그인의 토큰이 판에서 받아들여지는지는 실제로 재지 못한 길이다. 실패하는데 화면이
   *  «따로 연결하지 않아도 됩니다» 라고 하면 그 사람은 고칠 길을 모른다). 종전 판정으로 내려가 승인을 권한다.
   */
  sessionFailing?: boolean;
}): { needed: boolean; reason: HeadlessNeedReason } {
  if (o.connected) return o.failing ? { needed: true, reason: "failing" } : { needed: false, reason: "stored" };
  //  내 계정으로 도는 경우(모름 포함) — 세션 로그인이 있으면 그것으로 돈다. 그 길이 실패하고 있으면 아니다.
  const runsAsMe = o.lanesNamingMe == null || o.lanesNamingMe > 0 || !o.runner || o.runner === o.me;
  if (runsAsMe && o.sessionLogin === true && !o.sessionFailing) return { needed: false, reason: "session_login" };
  if (o.lanesNamingMe == null) return { needed: true, reason: "unknown" };
  if (o.lanesNamingMe > 0) return { needed: true, reason: "lane_names_me" };
  if (!o.runner) return { needed: true, reason: "no_runner" };
  if (o.runner === o.me) return { needed: true, reason: "i_am_runner" };
  return o.runnerReady === true ? { needed: false, reason: "runner_covers" } : { needed: false, reason: "runner_not_ready" };
}

/** 그 사람이 중앙 컴퓨터에 해 둔 로그인 — true · false · 모름(null). */
export type SessionLogins = Record<HeadlessLoginHarness, boolean | null>;
/**
 * (#5999 «B 방식» · #6830 ChatGPT 도) 이 구성원에게 자료 정리에 빌려 줄 수 있는 중앙 로그인이 있나.
 *  공용 계정(이 서버에 계정이 하나뿐인 박스 · 맥 키체인)은 «그 사람의 로그인» 이 아니라 false 다(빌려 주지도 않는다 —
 *  terminal/session-login-lease 와 같은 선). 워크스페이스가 껐으면 false.
 */
export const sessionLoginsOf = async (memberId: string, allowed?: boolean): Promise<SessionLogins> => (await centralLogins(memberId, allowed)).logins;
/** 두 AI 가운데 몇이 중앙 컴퓨터에 해 둔 그 사람의 로그인으로 자료 정리를 돌리나. none = 워크스페이스가 껐거나 로그인을 모두가 함께 쓰는 서버다 · null = 확인하지 못했다. */
type CentralUse = "all" | "some" | "none" | null;
/** shown = 보여 주기만 하는 화면이 묻는다 — 5초 안에 확인한 답이 있으면 그것을 쓴다(#6820). 맡을 사람을 정하거나 작업을 내는 곳(sessionLoginsOf)은 늘 새로 본다. */
async function centralLogins(memberId: string, allowed?: boolean, shown = false): Promise<{ logins: SessionLogins; central: CentralUse }> {
  const both = (v: boolean | null, central: CentralUse): { logins: SessionLogins; central: CentralUse } => ({ logins: { claude: v, codex: v }, central });
  try {
    if (!(allowed ?? await (await import("../../node/sandbox-credentials.js")).sessionLoginLeaseAllowed())) return both(false, "none");
    const { aiAccountStatus, recentAiAccounts } = await import("../../terminal/profiles.js");
    const rows = await (shown ? recentAiAccounts : aiAccountStatus)({ userId: memberId, email: "", scopes: [], projects: [] });
    const own = (h: HeadlessLoginHarness) => rows.find((a) => a.key === h && a.scope !== "shared"), of = (h: HeadlessLoginHarness): boolean | null => { const row = own(h); return row ? row.loggedIn : false; };
    const mine = HEADLESS_LOGIN_HARNESSES.filter((h) => own(h)).length;
    return { logins: { claude: of("claude"), codex: of("codex") }, central: !mine ? "none" : mine < HEADLESS_LOGIN_HARNESSES.length ? "some" : "all" };
  } catch { return both(null, null); }
}

/** 자료 정리용 로그인 — none = 한 적이 없다 · expired = 해 두었는데 거절된다 · plan = 해 두었는데 그 구독을 쓸 수 없다. needed = 지금 이 사람의 이름으로 도는 일이 그것이 없어 멈춰 있다. */
export interface SeparateLogin { state: "none" | "expired" | "plan"; needed: boolean }
/**
 * (순수) 자료 정리용 로그인을 따로 해야 하나(#6830). 보통은 «내 계정» 의 로그인 하나로 세션과 자료 정리가 함께 돈다. 중앙 컴퓨터의 로그인을 자료 정리에 쓰지 않는 곳에서만 따로 해 둔 것이 있어야 한다.
 *  따로 할 것이 없으면 null 이다 — 중앙 로그인으로 도는 곳 · 쓸 수 있는 것을 이미 해 두었다 · 확인하지 못했다.
 *  한 AI 라도 중앙 로그인으로 도는 서버(some)면 거기에 로그인하면 되므로 필요하다고 말하지 않는다. 그래도 null 은 아니다 — 다른 AI 만 쓰는 사람이 맡으려다 거절되면 로그인할 자리가 여기뿐이다.
 *  마지막 판이 잘 돌았으면 다른 계정이나 그 자리의 로그인으로 도는 것이라 필요하다고 말하지 않는다. 직접 설치한 곳의 첫 판은 워크스페이스가 껐어도 그 사람의 홈에 있는 로그인으로 돈다.
 */
export function separateLoginOf(o: { central: CentralUse; rows: ReadonlyArray<{ connected: boolean; needed: boolean; failure: Pick<HeadlessFailure, "at" | "plan"> | null }>; /** 이 사람의 이름으로 돈 자료 정리가 마지막으로 잘 끝난 때. */ lastOk: string | null }): SeparateLogin | null {
  if (o.central === "all" || o.central === null || o.rows.some((r) => r.connected && !r.failure)) return null;
  const { lastOk } = o, fine = lastOk !== null && o.rows.every((r) => !r.failure || Date.parse(r.failure.at) < Date.parse(lastOk));
  const kept = o.rows.filter((r) => r.connected);
  return { state: !kept.length ? "none" : kept.every((r) => r.failure?.plan) ? "plan" : "expired", needed: o.central === "none" && !fine && o.rows.every((r) => r.needed) };
}

/** 따로 연결해 둔 로그인(자격 저장소)의 계정 — 중앙 컴퓨터의 로그인과 다른 계정일 수 있다(#6830). Claude 의 자동 실행용 토큰에는 계정이 적혀 있지 않다. */
export async function storedAccountIdentity(memberId: string, ai: HeadlessLoginHarness): Promise<string | null> {
  if (!memberId || ai !== "codex") return null;
  const { getMemberSecret, memberOwner } = await import("./member-secret-store.js"), { accountIdentity } = await import("../../node/ai-account-identity.js");
  const auth = parseCodexAuth((await getMemberSecret(memberOwner(memberId), HEADLESS_SECRET_KIND.codex, ""))?.secret);
  return auth?.mode === "chatgpt" ? accountIdentity(auth.email, auth.accountId) : null;
}

export interface HeadlessRow {
  /** (#5999) 이 사람의 승인이 필요한가 · 왜 — 화면과 연결 스킬이 이것으로 «묻나 · 안 묻나» 를 가른다. */
  needed: boolean;
  need_reason: HeadlessNeedReason;
  key: HeadlessLoginHarness;
  label: string;
  kind: string;
  connected: boolean;
  /** 마지막으로 연결(저장)한 시각. */
  connected_at: string | null;
  /** 화면에서 연결했나(issued_via=screen) · 토큰을 붙여넣었나 · 모름. */
  via: "screen" | "token" | null;
  /** 연결 **이후에** 난 자격 실패(연결 전 실패는 이미 해결된 것이다). */
  failure: HeadlessFailure | null;
}

export interface HeadlessStatus {
  harnesses: HeadlessRow[];
  runner: {
    /** 워크스페이스 실행 멤버(없으면 null — 잡을 만든 사람 명의로 돈다). */
    member: string | null;
    name: string | null;
    source: "db" | "env" | "default";
    is_me: boolean;
  };
  /** 이 사람이 실행 멤버를 바꿀 수 있나(관리자). 화면이 안내 문구를 가른다. */
  can_set_runner: boolean;
  /** (#5999 «B 방식») 이 워크스페이스가 중앙 컴퓨터의 로그인으로 자료 정리를 돌리게 했나(기본 켬 — org_context_job_session_login_set). */
  session_login_allowed: boolean;
  /** (#6830) 자료 정리용 로그인을 따로 해야 하나 — separateLoginOf. */
  separate_login: SeparateLogin | null;
}

interface FailureRowRaw { id: number; harness: string | null; finished_at: string | Date | null; reason: string | null; auth_label: string | null }

/** (순수) 실패 행 → 하네스별 가장 최근 실패. 그 하네스 자격을 **그 뒤에** 다시 연결했으면 지운다. */
export function pickFailures(rows: FailureRowRaw[], connectedAt: Partial<Record<string, string | null>>): Partial<Record<HeadlessLoginHarness, HeadlessFailure>> {
  const out: Partial<Record<HeadlessLoginHarness, HeadlessFailure>> = {};
  for (const r of rows) {
    const h = String(r.harness ?? "claude");
    if (!(HEADLESS_LOGIN_HARNESSES as readonly string[]).includes(h)) continue;
    const key = h as HeadlessLoginHarness;
    if (out[key]) continue;                       // 최신순으로 들어온다 — 첫 행이 가장 최근
    const at = r.finished_at ? new Date(r.finished_at) : null;
    if (!at || Number.isNaN(at.getTime())) continue;
    const since = connectedAt[key] ? new Date(String(connectedAt[key])).getTime() : 0;
    if (since && at.getTime() <= since) continue;  // 다시 연결했다 — 지난 실패는 해결됐다
    const reason = r.reason === "no_credential" ? "no_credential" : "auth_failure";
    out[key] = {
      at: at.toISOString(), reason, task_id: r.id,
      message: reason === "no_credential"
        ? `${HEADLESS_LABEL[key]} 자격이 연결돼 있지 않아 사람 없이 도는 작업을 실행하지 못했어요.`
        : isPlanFailure(r.auth_label) ? `${HEADLESS_LABEL[key]} 구독을 쓸 수 없어 사람 없이 도는 작업이 멈췄어요. ${PLAN_CHECK}`
        : `${HEADLESS_LABEL[key]} 인증에 실패해 사람 없이 도는 작업이 멈췄어요${r.auth_label ? ` (${r.auth_label})` : ""}.`,
      ...(reason === "auth_failure" && isPlanFailure(r.auth_label) ? { plan: true as const } : {}),
    };
  }
  return out;
}

/** 이 멤버가 **실행 신원이었던** 맥락 잡의 자격 실패(최근 30일, 최신순). DB 가 없으면 빈 목록. */
async function recentFailures(memberId: string): Promise<FailureRowRaw[]> {
  try {
    const { itemsPool } = await import("../../db/client.js");
    const r = await itemsPool.query(
      `SELECT id, harness, finished_at, result->>'reason' AS reason, result->'auth_failure'->>'label' AS auth_label
         FROM org_task
        WHERE requester = $1 AND status = 'failed'
          AND finished_at > now() - interval '30 days'
          AND (result->>'reason' = 'no_credential' OR result -> 'auth_failure' IS NOT NULL)
          -- (#6830) 다른 계정으로 돈 판의 거절은 이 사람의 로그인 문제가 아니다.
          AND (ai_account IS NULL OR ai_account = ANY(ARRAY['login:anthropic:' || requester, 'login:openai:' || requester]))
        ORDER BY finished_at DESC NULLS LAST, id DESC
        LIMIT 20`, [memberId]);
    return r.rows as FailureRowRaw[];
  } catch {
    return [];   // org_task 부재 등 — 화면이 이것 때문에 죽으면 안 된다
  }
}

/** [내 AI 계정] «사람 없이 도는 작업» 행이 읽는 한 벌. */
export async function headlessStatusFor(user: { memberId: string; isAdmin: boolean }): Promise<HeadlessStatus> {
  const store = await import("./member-secret-store.js");
  const rc = await import("../store/runtime-config.js");
  const creds = await store.listMemberSecretsPublic(`member:${user.memberId}`).catch(() => []);
  const connectedAt: Record<string, string | null> = {};
  const rowsBase = HEADLESS_LOGIN_HARNESSES.map((h) => {
    const c = headlessCredentialRow(creds, h);
    const at = c?.updated_at ? new Date(c.updated_at as unknown as string).toISOString() : null;
    connectedAt[h] = c?.has_secret ? at : null;
    const via = !c?.has_secret ? null : ((c.meta ?? {}) as Record<string, unknown>).issued_via === "screen" ? "screen" : "token";
    return { key: h, label: HEADLESS_LABEL[h], kind: HEADLESS_SECRET_KIND[h], connected: !!c?.has_secret, connected_at: connectedAt[h], via } as const;
  });
  const failures = pickFailures(await recentFailures(user.memberId), connectedAt);
  let member: string | null = null;
  let source: "db" | "env" | "default" = "default";
  try {
    member = (await rc.getRuntimeConfig()).context_job_policy?.runner_member ?? null;
    source = await rc.getContextJobPolicySource();
  } catch { /* 설정을 못 읽었다 — 모르는 것을 지어내지 않는다(null) */ }
  let name: string | null = null;
  if (member) {
    try {
      const { getMember } = await import("../store/members.js");
      const m = await getMember(member);
      name = m ? (m.use_nickname && m.nickname ? m.nickname : m.display_name) || m.id : null;
    } catch { /* 이름은 덤이다 */ }
  }
  //  (#5999) 이 사람의 승인이 필요한가 — 실행 계정이 다른 사람이면 그 사람의 승인 상태, 그리고 나를 실행 계정으로 적은 레인.
  const runnerCreds = member && member !== user.memberId
    ? await store.listMemberSecretsPublic(`member:${member}`).catch(() => null) : null;
  const runnerFailures = member && member !== user.memberId && runnerCreds
    ? pickFailures(await recentFailures(member).catch(() => []), Object.fromEntries(HEADLESS_LOGIN_HARNESSES.map((h) => {
      const c = headlessCredentialRow(runnerCreds, h);
      return [h, c?.has_secret && c.updated_at ? new Date(c.updated_at as unknown as string).toISOString() : null];
    }))) : {};
  //  (#5999 «B 방식») 중앙 컴퓨터의 로그인 — 내 것, 그리고 실행 계정이 다른 사람이면 그 사람 것. 서로 독립이라 함께 묻는다(화면이 자주 읽는다).
  const sessionAllowed = await import("../../node/sandbox-credentials.js").then((m) => m.sessionLoginLeaseAllowed()).catch(() => false);
  const [lanesNamingMe, mySession, runnerSession, lastOk, lastDutyOk] = await Promise.all([
    lanesNaming(user.memberId).catch(() => null),
    centralLogins(user.memberId, sessionAllowed, true),
    member && member !== user.memberId ? centralLogins(member, sessionAllowed, true).then((c) => c.logins) : Promise.resolve(null),
    lastSuccessAt(user.memberId),
    lastSuccessAt(user.memberId, true),
  ]);
  const st: Omit<HeadlessStatus, "separate_login"> = {
    harnesses: rowsBase.map((r) => {
      const failure = failures[r.key] ?? null;
      const rc0 = runnerCreds ? headlessCredentialRow(runnerCreds, r.key) : null;
      const need = headlessNeedOf({
        me: user.memberId, connected: r.connected, failing: !!failure, runner: member,
        //  실행 계정의 준비 — 저장된 승인이 있으면 판은 늘 그것을 먼저 쓴다: 그 승인이 실패 중이면 세션 로그인이 있어도 준비가 아니다.
        runnerReady: !runnerCreds ? (runnerSession?.[r.key] === true ? true : null)
          : rc0?.has_secret ? !runnerFailures[r.key] : runnerSession?.[r.key] === true,
        lanesNamingMe,
        sessionLogin: mySession.logins[r.key],
        sessionFailing: !r.connected && sessionFailingOf(failure, lastOk, Date.now()),
      });
      return { ...r, failure, needed: need.needed, need_reason: need.reason };
    }),
    runner: { member, name, source, is_me: member === user.memberId },
    can_set_runner: user.isAdmin,
    session_login_allowed: sessionAllowed,
  };
  return { ...st, separate_login: separateLoginOf({ central: mySession.central, rows: st.harnesses, lastOk: lastDutyOk }) };
}

// ── [AI 계정] 화면이 읽는 한 벌 (#6657) ─────────────────────────────────────────

/** 한 AI 의 지금 — ok 쓸 수 있다 · limit 한도 초과 · expired 인증 실패(다시 연결해야 한다) · plan 구독을 쓸 수 없다 · none 연결 안 됨. */
export type AiUseState = "ok" | "limit" | "expired" | "plan" | "none";
export interface AiUse {
  state: AiUseState;
  /** 한도가 풀리는 시각 — 읽어 낸 것만(어림은 null). */
  until: string | null;
  /** 따로 연결한 자격이 아니라 중앙 컴퓨터의 로그인으로 돈다. */
  via_login: boolean;
}

/** (순수) 한 AI 의 상태. failure 뒤에 성공한 적이 있으면(okAt) 지난 일로 본다. */
export function aiUseOf(o: { connected: boolean; viaLogin: boolean; failure: Pick<HeadlessFailure, "at" | "plan"> | null; okAt: string | null; limit: { until: string; exact: boolean } | null }): AiUse {
  const via_login = !o.connected && o.viaLogin;
  if (!o.connected && !via_login) return { state: "none", until: null, via_login: false };
  const failing = !!o.failure && !(o.okAt && new Date(o.okAt).getTime() > new Date(o.failure.at).getTime());
  if (failing) return { state: o.failure!.plan ? "plan" : "expired", until: null, via_login };
  if (o.limit) return { state: "limit", until: o.limit.exact ? o.limit.until : null, via_login };
  return { state: "ok", until: null, via_login };
}

export interface MemberAiView { ai: Record<HeadlessLoginHarness, AiUse>; default: HeadlessLoginHarness; fallback: boolean; using: HeadlessLoginHarness | null }

/** 한 사람의 자동 실행 계정 — 무엇이 연결됐고 지금 무엇으로 도나. 실행(headless-harness)과 같은 고르기 규칙을 부른다. */
async function memberAiView(memberId: string, sessionAllowed: boolean): Promise<MemberAiView> {
  const { getHeadlessPref, readLimits } = await import("./headless-choice.js");
  const { pickHeadlessHarness } = await import("../../node/headless-harness.js");
  const store = await import("./member-secret-store.js");
  const [creds, pref, limits, failures, { logins: login }] = await Promise.all([
    store.listMemberSecretsPublic(`member:${memberId}`).catch(() => []),
    getHeadlessPref(memberId).catch(() => ({ default: null, fallback: true })),
    readLimits(memberId, null).catch(() => null),
    recentFailures(memberId),
    centralLogins(memberId, sessionAllowed, true),
  ]);
  const at = Object.fromEntries(HEADLESS_LOGIN_HARNESSES.map((h) => {
    const c = headlessCredentialRow(creds, h);
    return [h, c?.has_secret && c.updated_at ? new Date(c.updated_at).toISOString() : null];
  }));
  const failed = pickFailures(failures, at);
  const ai = Object.fromEntries(HEADLESS_LOGIN_HARNESSES.map((h) => {
    const failure = failed[h] ?? null;
    const viaLogin = login[h] === true && !(!at[h] && sessionFailingOf(failure, limits?.[h].okAt ?? null, Date.now()));
    return [h, aiUseOf({ connected: !!headlessCredentialRow(creds, h)?.has_secret, viaLogin, failure: viaLogin && !at[h] ? null : failure, okAt: limits?.[h].okAt ?? null, limit: limits?.[h].limit ?? null })];
  })) as Record<HeadlessLoginHarness, AiUse>;
  const usable = HEADLESS_LOGIN_HARNESSES.filter((h) => ai[h].state !== "none");
  const pick = (held: readonly string[]) => pickHeadlessHarness({ loggedIn: usable, preferred: pref.default, held }) as HeadlessLoginHarness;
  const now = usable.length ? pick(pref.fallback ? usable.filter((h) => ai[h].state === "limit" && limits?.[h].hold) : []) : null;
  return { ai, default: usable.length ? pick([]) : pref.default ?? "claude", fallback: pref.fallback, using: now };
}

export interface TeamAccount extends AiUse {
  member: string; name: string; is_me: boolean; key: HeadlessLoginHarness | null; partial: boolean;
  /** 이 사람의 로그인이 막혀도 이어서 쓸 워크스페이스 계정들의 id(ai-accounts/duty-live.spareLogins) — 쓸 수 있는 것이 있으면 화면은 이 사람의 로그인 문제를 말하지 않는다. */
  spares: string[];
}
/** 관리자가 아닌 사람이 받는 것 — 이름과 AI 만. 상태(한도 · 만료 · 풀리는 때)는 그 사람의 일이라 서버가 싣지 않는다. */
export type TeamAccountName = Pick<TeamAccount, "name" | "is_me" | "key" | "partial">;

export interface HeadlessAccountView extends HeadlessStatus {
  /** spares — TeamAccount 와 같다. 워크스페이스 계정은 관리자에게만 보이므로 구성원에게는 비워 준다. */
  mine: MemberAiView & { spares: string[] };
  /** 자료 정리를 맡은 사람과 그 사람의 로그인 — 워크스페이스가 정한 하나가 먼저. partial 은 일부 작업에만 따로 정해진 사람(관리자에게만 싣는다). */
  team: TeamAccount[] | TeamAccountName[];
  is_admin: boolean;
  /** 이미 정해진 사람을 바꿀 수 있나 — replaceRunnerFromScreen 의 권한과 같은 판정. */
  can_change_runner: boolean;
}

/** [환경설정 ▸ AI 계정] 의 «자료 정리 담당» 과, 따로 연결해 둔 로그인이 있는지를 읽는 한 벌. */
export async function headlessAccountViewFor(user: { memberId: string; isAdmin: boolean; basis: HeadlessAdminBasis }): Promise<HeadlessAccountView> {
  const st = await headlessStatusFor(user);
  const runner = st.runner.member;
  const partial = user.isAdmin ? (await partialRequesters().catch(() => [])).filter((m) => m !== runner) : [];
  const ids = [...(runner ? [runner] : []), ...partial];
  const views = new Map<string, MemberAiView>();
  await Promise.all([...new Set([user.memberId, ...ids])].map(async (id) => { views.set(id, await memberAiView(id, st.session_login_allowed)); }));
  const { getMember } = await import("../store/members.js");
  const sparesOf = async (id: string): Promise<string[]> => {
    if (!user.isAdmin) return [];
    const [{ spareLogins }, { accountId, providerOfHarness }] = await Promise.all([import("../../ai-accounts/duty-live.js"), import("../../ai-accounts/choose.js")]), using = views.get(id)!.using;
    return (await spareLogins(id, using && providerOfHarness(using)).catch(() => [])).map(accountId);
  };
  const team = await Promise.all(ids.map(async (id): Promise<TeamAccount> => {
    const v = views.get(id)!;
    const m = id === runner && st.runner.name ? null : await getMember(id).catch(() => null);
    const use: AiUse = v.using ? v.ai[v.using] : { state: "none", until: null, via_login: false };
    return { member: id, name: id === runner && st.runner.name ? st.runner.name : (m?.use_nickname && m.nickname ? m.nickname : m?.display_name) || id, is_me: id === user.memberId, key: v.using, partial: id !== runner, spares: await sparesOf(id), ...use };
  }));
  //  구성원에게 주는 key 는 «지금 쓰는 AI» 가 아니라 기본 AI 다 — 지금 쓰는 쪽을 주면 한도에 걸려 넘어간 사실이 드러난다.
  const names = (): TeamAccountName[] => team.map(({ member, name, is_me, partial }) => ({ name, is_me, partial, key: views.get(member)!.default }));
  return { ...st, mine: { ...views.get(user.memberId)!, spares: await sparesOf(user.memberId) }, team: user.isAdmin ? team : names(), is_admin: user.isAdmin, can_change_runner: user.basis === "token" };
}

/** 켜진 증류기 · 분류기 · 관리기와 정리 작업(예약)에 따로 적힌 계정들. */
async function partialRequesters(): Promise<string[]> {
  const { itemsPool } = await import("../../db/client.js");
  const list = async (sql: string, args: unknown[] = []): Promise<string[]> => {
    try { return ((await itemsPool.query(sql, args)).rows as Array<{ m: string }>).map((r) => r.m); }
    catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "42P01" || code === "42703") return [];
      throw e;
    }
  };
  const all = await Promise.all([
    ...["org_distiller", "org_classifier", "org_manager"].map((t) => list(`SELECT DISTINCT btrim(requester) AS m FROM ${t} WHERE enabled AND btrim(COALESCE(requester,'')) <> ''`)),
    list(`SELECT DISTINCT btrim(params->>'requester') AS m FROM org_cron WHERE enabled AND action = ANY($1::text[]) AND btrim(COALESCE(params->>'requester','')) <> ''`, [CONTEXT_JOB_ACTIONS]),
  ]);
  return [...new Set(all.flat())].sort();
}

/** 자격 실패를 «지금도 실패 중» 으로 보는 창 — 이보다 오래된 실패는 지난 일로 본다(연결 전의 옛 «자격 없음» 이 영영 따라다니지 않게). */
export const SESSION_FAIL_WINDOW_MS = 24 * 60 * 60_000;
/**
 * (순수) 승인 없이 돈 작업이 지금도 자격 때문에 실패하고 있나 — 가장 최근 자격 실패가 하루 안이고, 그 뒤에 성공한 작업이 없다.
 *  한 번이라도 그 뒤에 성공했으면 풀린다(세션 로그인으로 실제로 돈 것이다).
 */
export function sessionFailingOf(failure: { at?: string | null } | null | undefined, lastOkIso: string | null, now: number): boolean {
  const at = failure?.at ? new Date(failure.at).getTime() : NaN;
  if (!Number.isFinite(at)) return false;
  if (now - at > SESSION_FAIL_WINDOW_MS) return false;
  const ok = lastOkIso ? new Date(lastOkIso).getTime() : NaN;
  return !(Number.isFinite(ok) && ok > at);
}
/** 이 구성원 이름으로 돈 작업이 마지막으로 성공한 때(없거나 못 읽으면 null).
 *  #6097 노드 작업(exec_profile='action' — 저장소 정리 등)과 #6128 앱이 스스로 돌리는 작업('app')은 하네스 로그인을 안 쓰므로 세지 않는다. 세면 30분마다 도는 정리의
 *  성공이 «로그인이 살아 있다» 로 읽혀 자격 실패 경고를 덮는다. contextOnly = 자료 정리만 센다 — 사람이 시킨 위탁은 다른 컴퓨터의 로그인으로 돈다(#6830). */
export async function lastSuccessAt(memberId: string, contextOnly = false): Promise<string | null> {
  try {
    const { itemsPool } = await import("../../db/client.js");
    const r = await itemsPool.query(`SELECT max(finished_at) AS at FROM org_task WHERE requester = $1 AND status = 'done' AND COALESCE(exec_profile,'') NOT IN ('action','app') AND ($2 IS FALSE OR exec_profile = 'context') AND finished_at > now() - interval '30 days'`, [memberId, contextOnly]);
    const v = r.rows[0]?.at;
    return v ? new Date(v as string).toISOString() : null;
  } catch { return null; }
}

/**
 * 이 구성원을 실행 계정으로 **명시한** 켜진 것의 수 — 레인(증류기 · 분류기 · 관리기)의 requester 와 예약 작업(org_cron)의 params.requester.
 *  둘 다 워크스페이스 실행 계정보다 앞선다(scheduler/actions/_headless — explicitRunner(레인, 잡) → resolveJobRunner). 격리 리뷰 2026-12-10 B1:
 *  레인만 세면 «잡에 계정을 박아 둔» 배포에서 그 사람 계정으로 도는데 «필요 없음» 이라 말한다.
 *  레인은 저장 때 다듬지 않는 표가 있어 btrim 으로 견준다(auth-failure-response.stopLanes 와 같은 규칙).
 *  표·칸이 없는 배포(42P01 · 42703)만 0 으로 센다 — 그 밖의 실패는 **던진다**(부른 쪽이 «모름 → 묻는다» 로 닫는다).
 */
async function lanesNaming(memberId: string): Promise<number> {
  const { itemsPool } = await import("../../db/client.js");
  const count = async (sql: string): Promise<number> => {
    try { return Number((await itemsPool.query(sql, [memberId])).rows[0]?.n ?? 0); }
    catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "42P01" || code === "42703") return 0;
      throw e;
    }
  };
  const ns = await Promise.all([
    ...["org_distiller", "org_classifier", "org_manager"].map((t) => count(`SELECT count(*)::int AS n FROM ${t} WHERE enabled AND btrim(requester) = $1`)),
    //  #6097 노드 작업 잡(node_action)은 주인 이름으로 돌지만 하네스 로그인을 안 쓴다 — 세면 모든 노드 주인에게 «로그인 필요» 가 뜬다.
    count(`SELECT count(*)::int AS n FROM org_cron WHERE enabled AND action <> 'node_action' AND btrim(params->>'requester') = $1`),
  ]);
  return ns.reduce((a, b) => a + b, 0);
}

// ── 실패 알림 ────────────────────────────────────────────────────────────────

/** 같은 사실을 다시 울리지 않는 간격 — 증류는 10분마다 돈다. 반나절에 한 번이면 «몰랐다» 는 없고 소음도 없다. */
export const HEADLESS_NOTICE_COOLDOWN_MS = 12 * 60 * 60_000;
/** 알림을 싣는 빌트인 앱 — 알림 권한을 선언한 빌트인이다(apps/builtin/ai-session). */
export const HEADLESS_NOTICE_APP = "ai-session";
/** 누르면 갈 곳 — [환경설정 ▸ AI 계정] 의 «내 계정»(v2 main 이 이 주소를 받아 그 창을 연다). 다시 로그인하는 자리가 거기 하나다(#6830). */
export const HEADLESS_NOTICE_HREF = "#/me/ai";

/** (순수) 알림 한 건의 모양. */
export function headlessNotice(o: { harness: string; reason: "no_credential" | "auth_failure"; label?: string | null }): {
  title: string; body: string; href: string; dedupe_key: string;
} {
  const name = (HEADLESS_LABEL as Record<string, string>)[o.harness] ?? o.harness;
  return {
    title: "사람 없이 도는 작업이 멈췄어요",
    body: o.reason === "no_credential"
      ? `증류·점검 같은 자동 작업을 내 ${name} 계정으로 돌려야 하는데, 쓸 수 있는 로그인이 없어 실행하지 못했어요. AI 계정에서 ${name}에 로그인하면 다시 돕니다.`
      : isPlanFailure(o.label) ? `증류·점검 같은 자동 작업이 내 ${name} 구독을 쓸 수 없어 멈췄어요. ${PLAN_FIX}`
      : `증류·점검 같은 자동 작업이 내 ${name} 계정 인증에 실패해 멈췄어요${o.label ? `(${o.label})` : ""}. AI 계정에서 다시 로그인해 주세요.`,
    href: HEADLESS_NOTICE_HREF,
    dedupe_key: `headless-cred:${o.harness}:${isPlanFailure(o.label) ? "plan" : o.reason}`,
  };
}

type NotifyFn = (input: {
  appId: string; memberId: string; title: string; body: string; href: string; dedupe_key: string; cooldownMs: number;
}) => Promise<{ ok: boolean }>;

/**
 * 실행 멤버에게 «자격 때문에 멈췄다» 를 알린다. **던지지 않는다** — 스케줄러 tick 을 깨면 안 된다.
 *  앱이 꺼져 있거나 권한이 없으면 조용히 넘어간다([내 AI 계정] 행이 같은 사실을 보여 준다).
 */
export async function notifyHeadlessCredentialProblem(
  o: { memberId: string; harness: string; reason: "no_credential" | "auth_failure"; label?: string | null },
  notify?: NotifyFn,
): Promise<boolean> {
  if (!o.memberId) return false;
  try {
    const send: NotifyFn = notify ?? (async (i) => (await import("../../apps/notify.js")).notifyMember(i));
    const n = headlessNotice(o);
    const r = await send({ appId: HEADLESS_NOTICE_APP, memberId: o.memberId, ...n, cooldownMs: HEADLESS_NOTICE_COOLDOWN_MS });
    return !!r.ok;
  } catch {
    return false;
  }
}
