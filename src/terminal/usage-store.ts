// 세션 사용량(rate-limit 소진율) 라이브 스토어 — (계정, 하네스) 단위 in-memory.
//  구독 rate limit(5시간·7일)은 **세션이 아니라 계정(로그인) 단위 quota**다 — 같은 계정의 모든 세션이
//  같은 창을 공유한다. 그래서 세션(box-id)이 아니라 account 로 키잉한다(상시세션 목록이 account 로 조인).
//  #6302 — 그리고 **하네스(=제공자 로그인)마다 따로**다. Claude(Anthropic)의 5시간·7일 창과 Codex(ChatGPT)의 5시간·7일 창은
//   이름만 같은 다른 quota 라, 계정만으로 키잉하면 같은 계정의 Claude 상태줄 보고와 Codex 턴 끝 보고가 서로를 덮는다(last-write-wins —
//   코덱스 상시세션 배지에 Claude 값이 뜨거나 그 반대). 하네스를 안 밝힌 보고(Claude 상태줄 · 그 전 훅)는 claude 다.
//  보고 입구: Claude = statusLine 훅(kit/hooks/usage-report.mjs main — rate_limits 는 statusLine stdin 에만 있다),
//   Codex = work-flag 의 코덱스 Stop(usage-report.mjs reportCodexUsage — 대화 기록의 token_count 줄). 둘 다 POST /usage 로 온다.
//  관리탭 상시세션 목록이 그 세션의 하네스로 여기서 읽어 컬럼으로 보여준다.
// ponytail: 라이브 텔레메트리라 영속 불필요 — 재기동/blue-green flip 후 다음 보고(Claude 30초 스로틀 · Codex 다음 턴 끝)에 다시 채워진다.
//  사용량 히스토리·다중 인스턴스 집계가 필요해지면 그때 테이블로 승격.
import { perTenantState } from "../org/tenant-context.js";

// resets_at = 창이 리셋되는 **Unix epoch 초**(Claude Code statusLine 계약 — ms 아님 · Codex rollout 의 resets_at 도 초). 프론트가 *1000 으로 Date 화.
export interface UsageWindow { used_percentage: number; resets_at: number | null }
export interface AccountUsage { five_hour?: UsageWindow; seven_day?: UsageWindow; at: number }

//  보고 통로가 있는 하네스만 받는다 — 모르는 값을 키로 받으면 인증된 호출 하나가 맵을 끝없이 키울 수 있다.
export const USAGE_HARNESSES: ReadonlySet<string> = new Set(["claude", "codex"]);

const usage = perTenantState(() => new Map<string, AccountUsage>());   // 계정(구성원 id)은 워크스페이스마다 겹친다

// 오래된 보고는 신선하지 않다 — 세션이 죽으면 statusLine 도 멈춰 값이 굳는다. TTL 지난 값은 '모름'으로 취급.
const TTL_MS = 15 * 60 * 1000;

/** 보고·조회의 하네스 — 안 밝혔으면 claude(종전 보고), 받는 하네스가 아니면 null(무기록·모름). */
export function usageHarness(h: unknown): string | null {
  if (h === undefined || h === null || h === "") return "claude";
  const s = typeof h === "string" ? h.trim().toLowerCase() : "";
  return USAGE_HARNESSES.has(s) ? s : null;
}

const keyOf = (account: string, harness: string) => `${harness}\u0000${account}`;

function normWindow(w: unknown): UsageWindow | undefined {
  if (!w || typeof w !== "object") return undefined;
  const pct = (w as Record<string, unknown>).used_percentage;
  if (typeof pct !== "number" || !Number.isFinite(pct)) return undefined; // 각 창은 독립적으로 부재 가능(문서)
  const r = (w as Record<string, unknown>).resets_at;
  return { used_percentage: Math.max(0, Math.min(100, pct)), resets_at: typeof r === "number" ? r : null };
}

/**
 * 훅이 보고한 rate_limits 를 (계정, 하네스) 단위로 기록(last-write-wins). 유효 창이 하나도 없거나 받는 하네스가 아니면 무기록.
 * ⚠ account 는 **토큰 principal id**(routes 의 idOf(userOf(req)))다 — 상시세션은 asUser(account) 로 그 id 를 그대로
 *  userId 로 삼아 스폰되므로, 이 키가 managed_session_list 의 `m.account` 와 같은 값 공간이라야 조인이 맞는다.
 *  둘이 어긋나면 pill 이 영영 '미보고'(silent miss) — 상시세션 account 설정 오류의 신호다.
 */
export function recordUsage(account: string, rateLimits: unknown, nowMs = Date.now(), harness: unknown = "claude"): boolean {
  if (!account) return false;
  const h = usageHarness(harness);
  if (!h) return false;
  const rl = (rateLimits && typeof rateLimits === "object") ? rateLimits as Record<string, unknown> : {};
  const five = normWindow(rl.five_hour);
  const seven = normWindow(rl.seven_day);
  if (!five && !seven) return false;
  // 부재 창은 키 자체를 넣지 않는다(undefined 값으로 남기지 않음) — 소비자가 `key in obj`·deepEqual 로 '없음'을
  //  깔끔히 구분하게. 각 창은 독립 부재 가능(rate_limits 도메인).
  const u: AccountUsage = { at: nowMs };
  if (five) u.five_hour = five;
  if (seven) u.seven_day = seven;
  usage().set(keyOf(account, h), u);
  return true;
}

/** 계정·하네스의 최신 사용량 — 없거나 TTL 지났거나 받는 하네스가 아니면 null(모름). 하네스를 안 주면 claude. */
export function getUsage(account: string | null | undefined, nowMs = Date.now(), harness: unknown = "claude"): AccountUsage | null {
  if (!account) return null;
  const h = usageHarness(harness);
  if (!h) return null;
  const u = usage().get(keyOf(account, h));
  if (!u || nowMs - u.at > TTL_MS) return null;
  return u;
}
