// 세션 로그인으로 자료 정리까지 — 구성원의 Claude 정식 로그인에서 **단기 접근 토큰만** 빌린다 (#5999 · 윤상민 2026-12-10 «B 방식»).
//
//  ── 왜 ──
//  사람 없이 도는 작업(증류·분류·관리)은 중앙 샌드박스에서 돌고, 그 판은 `claude setup-token` 으로 따로 받은 자격만 썼다.
//  그래서 구성원은 AI 로그인을 두 번 했다 — 세션용 정식 로그인 한 번, 자료 정리 승인 한 번. 정식 로그인이 이미 있으면 그것으로 돈다.
//
//  ── 무엇을 빌리나 ──
//  그 사람 홈의 Claude 로그인 파일(`<CLAUDE_CONFIG_DIR>/.credentials.json`)에서 **접근 토큰(accessToken)만** 읽어, 샌드박스 판이
//  setup-token 을 받던 그 자리(env CLAUDE_CODE_OAUTH_TOKEN — 0600 자격 파일로 전달, node/sandbox-task)에 넣는다.
//  ⚠ **갱신 토큰(refreshToken)은 절대 옮기지 않는다.** 로그인 파일을 통째로 다른 설정 폴더에 두면 갱신 잠금(.oauth_refresh.lock)이
//   갈려 동시 갱신이 그 사람의 로그인을 깬다(agent-jobs/launch-docker 머리말의 실측 — 그래서 구독 작업은 설정 폴더째 붙인다).
//   접근 토큰만 가진 판은 갱신을 못 하므로 그 사람의 로그인을 건드릴 수 없고, 샌드박스에 남는 것도 몇 시간짜리 토큰뿐이다.
//
//  ── 만료 ──
//  접근 토큰은 몇 시간짜리다. 남은 시간이 모자라면 **그 사람 자리에서**(정식 설정 폴더 · 정식 잠금) claude 를 한 번 돌려 갱신하게 한 뒤
//  다시 읽는다 — 갱신은 늘 Claude Code 자신이, 그 사람의 자리에서 한다. 그래도 모자라면 빌려 주지 않는다(자격 없음으로 접는다).
//
//  ── 확인하지 못한 것(정직하게) ──
//  · CLAUDE_CODE_OAUTH_TOKEN 이 정식 로그인의 접근 토큰도 받는지는 공식 문서에 없다(문서는 setup-token 만 적는다 — 2026-12-10 확인).
//    실제 로그인으로 끝단을 재기 전까지는 «될 것으로 보는 설계» 다. 안 되면 판이 인증 실패로 끝나고, 그 사람에게 알림이 간다
//    (종전의 «자격 없음» 과 같은 자리 — 지금 되던 것이 깨지지는 않는다: setup-token 이 있으면 늘 그것이 먼저다).
//  · 약관: 서버가 구독 로그인 자격을 옮기는 일이다 — [[headless-credential-anthropic-terms-judgment-4423]] 의 3행(회색)과 같은 부류.
//    워크스페이스가 끌 수 있다(org_runtime_config.context_job_session_login · 관리 도구 org_context_job_session_login_set).
import type { LivelyUser } from "../context.js";
import { logger } from "../log.js";

/** 빌려 줄 토큰에 남아 있어야 하는 시간 — 이보다 적으면 그 사람 자리에서 갱신을 시도한다(판 하나의 상한이 1시간이다). */
export const LEASE_WANT_MS = 75 * 60_000;
/**
 * 갱신을 못 했을 때에도 이만큼은 남아야 빌려 준다 — 판 도중에 만료될 토큰은 주지 않는다. 증류 한 판은 보통 몇 분이고 길어도
 *  수십 분이라 30분을 바닥으로 둔다(판 상한 1시간을 다 쓰는 판은 드물고, 그 경우는 인증 실패로 끝나 다음 실행이 새 토큰으로 돈다).
 */
export const LEASE_MIN_MS = 30 * 60_000;
/**
 * 이만큼 아래로 남아야 갱신을 시도한다 — Claude Code 는 5분쯤 남았을 때부터 토큰을 갱신한다(실측 2026-12-22 · 2.1.353: 4분이면 갱신하고 9분 · 20분이면 하지 않는다).
 *  그보다 많이 남았을 때 돌리면 모델만 한 번 부르고 토큰은 그대로다. 게다가 그 «실패» 가 15분을 쉬게 해, 정작 갱신될 때를 놓쳤다(#6745).
 */
export const REFRESHABLE_MS = 4.5 * 60_000;
/** 갱신 한 번의 상한(자리 확보 + claude 한 판). */
const REFRESH_TIMEOUT_MS = 150_000;
/** 갱신 자리 이름 — 대화형 로그인(`claude`) · 커넥터 확인(`ac-claude`) · 자료 정리 승인(`hl-claude`) 자리와 섞지 않는다. */
export const LEASE_SEAT_KEY = "lease-claude";

export interface ClaudeLogin { accessToken: string; expiresAt: number | null }

/**
 * (순수) 로그인 파일 본문 → 접근 토큰과 만료 시각(ms). 모양이 아니면 null.
 *  갱신 토큰은 읽지도 돌려주지도 않는다 — 이 모듈 밖으로 나가는 것은 접근 토큰뿐이다.
 */
export function parseClaudeLogin(raw: string): ClaudeLogin | null {
  let j: unknown;
  try { j = JSON.parse(String(raw ?? "")); } catch { return null; }
  const o = (j && typeof j === "object" ? (j as Record<string, unknown>).claudeAiOauth : null) as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return null;
  const accessToken = typeof o.accessToken === "string" ? o.accessToken.trim() : "";
  if (!accessToken || /\s/.test(accessToken)) return null;
  const n = Number(o.expiresAt);
  return { accessToken, expiresAt: Number.isFinite(n) && n > 0 ? n : null };
}

/**
 * (순수) 이 토큰을 지금 빌려 줘도 되나.
 *  ok = 넉넉하다 · refresh = 모자라다(그 사람 자리에서 갱신을 시도한다) · none = 로그인이 없다.
 *  만료 시각을 모르면(옛 파일 모양) refresh — 모르는 것을 «넉넉하다» 로 읽지 않는다.
 */
export function leaseVerdict(tok: ClaudeLogin | null, now: number, wantMs = LEASE_WANT_MS): "ok" | "refresh" | "none" {
  if (!tok) return "none";
  if (tok.expiresAt == null) return "refresh";
  return tok.expiresAt - now >= wantMs ? "ok" : "refresh";
}

const q = (s: string): string => `'${String(s).replace(/'/g, "'\\''")}'`;
const CLEAN_ENV_UNSET = [
  "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "LIVELY_SESSION_ID",
  "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
] as const;

/**
 * (순수) 그 사람 홈의 로그인 파일에서 **접근 토큰과 만료 시각만** 꺼내는 셸 — 없으면 빈 출력.
 *  그 사람 경계 안에서 추려서 내보낸다: 갱신 토큰은 그 사람 홈을 떠나지 않는다(중계 · 게이트웨이 메모리에도 오지 않는다).
 *  node 가 없는 자리면 내보내지 않는다(빈 출력 = 로그인 없음으로 접힌다) — 파일을 통째로 읽는 길로 물러나지 않는다.
 */
export function readLoginScript(home: string): string {
  const js = 'try{const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).claudeAiOauth;'
    + 'if(o&&o.accessToken)process.stdout.write(JSON.stringify({claudeAiOauth:{accessToken:o.accessToken,expiresAt:o.expiresAt}}))}catch(e){}';
  return `command -v node >/dev/null 2>&1 && node -e ${q(js)} ${q(`${home}/.claude/.credentials.json`)} 2>/dev/null || true`;
}

/**
 * (순수) 그 사람 자리에서 claude 를 정식 로그인으로 한 번 돌려 토큰을 갱신하게 하는 셸.
 *  토큰 env 를 비워 정식 로그인으로만 돌게 하고(커넥터 확인 · 수집 실행과 같은 목록), 라이블리 훅과 사용자 설정의 MCP 는 뺀다.
 *  결과는 보지 않는다 — 갱신됐는지는 로그인 파일을 다시 읽어 판정한다.
 */
export function refreshLoginScript(home: string): string {
  const clean = `env ${CLEAN_ENV_UNSET.map((k) => `-u ${k}`).join(" ")} LIVELY_OFF=1 LIVELY_HOOKS_OFF=1`;
  return [
    `export HOME=${q(home)}`,
    `command -v claude >/dev/null 2>&1 || { echo '@@nocli'; exit 0; }`,
    `T=""; command -v timeout >/dev/null 2>&1 && T="timeout 90"`,
    `S=""; $T ${clean} claude --help < /dev/null 2>/dev/null | grep -q -- '--setting-sources' && S="--setting-sources project,local"`,
    `cd "$HOME" 2>/dev/null || true`,
    `$T ${clean} claude $S -p ok --max-turns 1 < /dev/null >/dev/null 2>&1`,
    `echo "@@exit $?"`,
  ].join("\n");
}

export interface LeaseDeps {
  /** 그 사람 홈의 로그인 파일 본문(없으면 빈 글 · null). */
  read(memberId: string): Promise<string | null>;
  /** 그 사람 자리에서 갱신을 한 번 시도한다(실패해도 던지지 않는 것이 좋다 — 던지면 «갱신 못 함» 으로 접는다). */
  refresh(memberId: string): Promise<void>;
  now(): number;
}

const stubUser = (memberId: string): LivelyUser => ({ userId: memberId, email: "", scopes: [], projects: [] }) as unknown as LivelyUser;

async function defaultDeps(): Promise<LeaseDeps> {
  const { resolveMemberOsUser } = await import("./terminal-isolation.js");
  const { userSlug, profileConfigDir } = await import("./profiles.js");
  const { runAtLoginSeatSh, loginHomeOf, spawnAtLoginSeat, dropLoginSession } = await import("./ai-login-run.js");
  const fsp = await import("node:fs/promises");
  const path = await import("node:path");
  return {
    now: () => Date.now(),
    read: async (memberId) => {
      const user = stubUser(memberId);
      const osUser = await resolveMemberOsUser(userSlug(user));
      //  구성원마다 홈이 따로인 배포(격리 박스 · 매니지드 중계) — 그 사람 경계에서 읽는다.
      if (osUser) return runAtLoginSeatSh(osUser, readLoginScript(loginHomeOf(osUser)));
      //  프로필 배포 — 게이트웨이 계정 아래 그 사람의 설정 폴더. 공용 계정 하나뿐인 박스(멀티프로필 끔 · 맥 키체인)는 빌려 주지 않는다:
      //   그 로그인은 «그 사람의 것» 이라고 말할 수 없다.
      if (process.env.LIVELY_MULTIPROFILE === "0") return null;
      const raw = await fsp.readFile(path.join(profileConfigDir(user), ".credentials.json"), "utf8").catch(() => null);
      const tok = raw ? parseClaudeLogin(raw) : null;   // 접근 토큰과 만료 시각만 남긴다
      return tok ? JSON.stringify({ claudeAiOauth: tok }) : null;
    },
    refresh: async (memberId) => {
      const user = stubUser(memberId);
      const osUser = await resolveMemberOsUser(userSlug(user));
      if (!osUser) return;   // 프로필 배포에는 그 사람 자리가 따로 없다 — 갱신은 그 사람의 세션이 한다
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          spawnAtLoginSeat(user, osUser, LEASE_SEAT_KEY, refreshLoginScript(loginHomeOf(osUser))),
          new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), REFRESH_TIMEOUT_MS); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        await dropLoginSession(user, LEASE_SEAT_KEY).catch(() => undefined);
      }
    },
  };
}

/**
 * 빌려 달라는 말의 답. until = 그 토큰이 끝나는 때(ms · 모르면 null). 토큰이 없으면 까닭이 있다 — none 로그인이 없다 · failed 갱신해 봤는데 새 토큰을 받지 못했다(둘 다 다시 로그인해야 한다) ·
 *  wait 갱신하는 중이거나, 갱신할 때가 아직 아니거나, 지금 읽지 못했거나, 갱신을 해 보지도 못했다(조금 뒤 다시 보면 된다).
 */
export type SessionLease = { token: string; until: number | null } | { token: null; why: "none" | "failed" | "wait" };
/** 사람마다 한 번에 하나 — 같은 사람의 판 여럿이 겹쳐도 갱신을 두 번 돌리지 않는다. */
const inflight = new Map<string, Promise<SessionLease>>();
/** 뒤에서 도는 갱신 — 배차 경로가 기다리지 않는 갱신이다(background). 끝나면 지운다. */
const refreshing = new Map<string, Promise<void>>();
/** 이 사람의 갱신이 지금 뒤에서 돌고 있나 — 배차 쪽이 «자격 없음» 으로 끝내지 않고 다음 틱을 기다리는 근거다. */
export function sessionLeaseRefreshing(key: string): boolean { return refreshing.has(key); }

/**
 * 이 구성원에게 Claude 세션 로그인이 **있나**(읽기만 — 갱신하지 않는다). 하네스 고르기 같은 «있나» 확인이 쓴다:
 *  그 확인이 갱신(자리 확보 · 최대 2분 반)을 일으키면 배차 판단이 그동안 막힌다(격리 리뷰 2026-12-10).
 */
export async function claudeSessionLoginPresent(memberId: string, inject?: Partial<LeaseDeps>): Promise<boolean> {
  try {
    const d = { ...(inject?.read ? {} : await defaultDeps()), ...inject } as LeaseDeps;
    return !!parseClaudeLogin((await d.read(memberId)) ?? "");
  } catch { return false; }
}
/** 빌려 주기엔 모자라고 갱신하기엔 이른 토큰 — 갱신할 수 있게 되는 때(ms). */
const refreshableAt = new Map<string, number>();
/** 갱신할 수 있게 될 때까지 이만큼은 기다리게 한다 — 대기열은 10분을 기다리고(task-scheduler QUEUE_MAX_MS) 갱신에 2분 반까지 걸린다. 더 멀면 종전처럼 «자격 없음» 으로 끝내고 알린다. */
export const SOON_MS = 6 * 60_000;
/** 기다리면 새 토큰이 생기나 — 뒤에서 갱신하는 중이거나, 곧 갱신할 수 있게 된다. 배차 쪽이 «자격 없음» 으로 끝내지 않고 다음 틱을 기다린다. */
export function sessionLeaseSoon(key: string, now = Date.now()): boolean {
  const left = (refreshableAt.get(key) ?? 0) - now;
  return refreshing.has(key) || (left > 0 && left <= SOON_MS);
}
/** 갱신을 시도했는데도 못 빌린 사람은 이 동안 다시 갱신하지 않는다 — 배치마다 자리(컨테이너)를 띄우지 않게. */
export const REFRESH_BACKOFF_MS = 15 * 60_000;
/** dead = 갱신해 봤는데 새 토큰을 받지 못했다. 아니면 해 보지도 못한 것이다(그 사람의 자리가 뜨지 않았다) — 로그인이 풀렸다고 하는 것은 dead 뿐이다. */
const refreshFailed = new Map<string, { at: number; dead: boolean }>();

/**
 * 이 구성원의 Claude 정식 로그인에서 지금 쓸 수 있는 접근 토큰. 없으면 null(로그인 없음 · 만료됐고 갱신도 못 함 · 읽기 실패).
 *  던지지 않는다 — 부르는 쪽(샌드박스 자격 빌려 주기)은 null 을 «자격 없음» 으로 접는다(fail-closed).
 *  opts.background — 갱신을 **기다리지 않는다**(배차 경로): 모자라면 갱신을 뒤에서 시작해 두고, 지금 쓸 수 있는 토큰이 있으면 그것을,
 *   없으면 null 을 곧바로 돌려준다. 그동안 sessionLeaseRefreshing(key) 가 참이다 — 다음 판정에서 새 토큰을 읽는다.
 */
export async function claudeSessionAccessToken(
  memberId: string, inject?: Partial<LeaseDeps>, key = memberId, opts: { background?: boolean } = {},
): Promise<string | null> {
  return (await claudeSessionLease(memberId, inject, key, opts)).token;
}
/**
 * claudeSessionAccessToken 과 같고, 못 빌린 까닭도 말한다(#6830).
 *  ⚠ 갱신에 실패한 뒤 다시 갱신하는 동안에도 failed 다. «갱신하는 중» 이라고 답하면, 갱신 토큰이 죽은 로그인을 15분(REFRESH_BACKOFF_MS)보다 뜸하게 묻는 쪽은
 *   물을 때마다 새 갱신이 시작돼 «곧 된다» 만 듣고, 그 사람에게 다시 로그인하라고 알리는 이가 없다.
 */
export async function claudeSessionLease(
  memberId: string, inject?: Partial<LeaseDeps>, key = memberId, opts: { background?: boolean } = {},
): Promise<SessionLease> {
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = (async (): Promise<SessionLease> => {
    const no = (why: "none" | "failed" | "wait"): SessionLease => ({ token: null, why });
    const yes = (t: ClaudeLogin): SessionLease => ({ token: t.accessToken, until: t.expiresAt });
    /** 살아 있는 토큰이다 — 앞의 갱신 실패는 지난 로그인의 일이다. */
    const alive = (t: ClaudeLogin): SessionLease => { refreshFailed.delete(key); return yes(t); };
    const failed = (at: number, ran: boolean): void => { refreshFailed.set(key, { at, dead: ran || !!refreshFailed.get(key)?.dead }); };
    const notYet = (): SessionLease => no(refreshFailed.get(key)?.dead ? "failed" : "wait");
    try {
      const d = { ...(inject?.read && inject.refresh && inject.now ? {} : await defaultDeps()), ...inject } as LeaseDeps;
      const first = parseClaudeLogin((await d.read(memberId)) ?? "");
      const v = leaseVerdict(first, d.now());
      if (v === "none") return no("none");
      if (v === "ok") return alive(first!);
      //  아직 갱신될 때가 아니다 — 돌려도 토큰은 그대로다. 쓸 만큼 남았으면 빌려 주고, 아니면 갱신할 수 있을 때까지 기다리게 한다.
      const left = first!.expiresAt === null ? 0 : first!.expiresAt - d.now();
      if (left > REFRESHABLE_MS) {
        if (left >= LEASE_MIN_MS) return alive(first!);
        refreshableAt.set(key, first!.expiresAt! - REFRESHABLE_MS);
        refreshFailed.delete(key);
        return no("wait");
      }
      refreshableAt.delete(key);
      //  모자라다 — 그 사람 자리에서 갱신을 시도한다(최근에 실패했으면 건너뛴다).
      const rested = d.now() - (refreshFailed.get(key)?.at ?? 0) >= REFRESH_BACKOFF_MS;
      /** 갱신을 한 번 해 보고 다시 읽는다. 새 토큰이 없으면 적어 두고 null. */
      const renew = async (): Promise<ClaudeLogin | null> => {
        const ran = await d.refresh(memberId).then(() => true, (e) => { logger.warn({ memberId, err: (e as Error)?.message }, "세션 로그인 토큰 갱신 시도 실패(#5999)"); return false; });
        const again = parseClaudeLogin((await d.read(memberId)) ?? "");
        if (leaseVerdict(again, d.now(), LEASE_MIN_MS) === "ok") return again;
        failed(d.now(), ran);
        return null;
      };
      /** 갱신하지 않고도 아직 판 하나를 버티는 토큰이면 빌려 준다. */
      const still = (): SessionLease => (leaseVerdict(first, d.now(), LEASE_MIN_MS) === "ok" ? yes(first!) : notYet());
      if (opts.background) {
        if (rested && !refreshing.has(key)) {
          refreshing.set(key, renew().then((t) => { if (t) refreshFailed.delete(key); }, () => failed(d.now(), false)).finally(() => { refreshing.delete(key); }));
        }
        return still();
      }
      if (!rested) return still();
      const got = await renew();
      return got ? alive(got) : notYet();
    } catch (e) {
      logger.warn({ memberId, err: (e as Error)?.message }, "세션 로그인 토큰을 읽지 못했다 — 자격 없음으로 접는다(#5999)");
      return no("wait");
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** (시험용) 겹침 · 쉬는 표를 비운다. */
export function _resetLeaseStateForTest(): void { inflight.clear(); refreshFailed.clear(); refreshing.clear(); refreshableAt.clear(); }
/** (시험용) 뒤에서 도는 갱신이 끝날 때까지 기다린다. */
export async function _settleLeaseRefreshForTest(key: string): Promise<void> { await refreshing.get(key); }
