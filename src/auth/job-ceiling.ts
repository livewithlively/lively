// 작업은 시작한 주체의 권한을 넘지 않는다 (#5806 후속, 순수).
//
//  왜: 앱 작업(app_job_start)과 에이전트 작업(agent_job_run)은 «시작한 사람 ∩ 앱 동의» 로 돈다 — 시작한 **토큰**이 아니라 그 사람이다.
//   그래서 좁힌 토큰(scope 를 골라 구운 토큰 · 소스 한정 DB 토큰 db:<source>)도 작업을 거치면 그 사람의 전체 권한에 닿았다.
//   시작한 주체가 그 구성원의 지금 권한보다 좁으면 그 주체의 범위를 작업의 상한으로 싣고, 작업의 실행 신원 · 세션 토큰을 그 상한으로 자른다.
//  좁지 않으면(웹 로그인 · 구성원을 따르는 토큰) 상한을 싣지 않는다 — 작업은 종전처럼 구성원을 따른다(번역을 한 번 더 거쳐 하네스 설정 보기 같은
//   권한이 빠지지 않게).
import { isScope } from "./scopes.js";

/** 소스 한정 DB scope 인가(db:<source>) — 모양만 본다(이름 규칙은 발급 · 인증이 이미 걸렀다: org/store/tokens.isDbSourceScope). */
const isDbSourceLike = (s: unknown): s is string => typeof s === "string" && s.startsWith("db:") && s.length > 3;

/**
 * 시작한 주체의 상한 — 그 주체가 구성원의 지금 권한(memberScopes — effectiveScopes)보다 좁으면 그 주체의 scope(소스 한정 db:<source> 포함, 정렬),
 *  좁지 않으면 null. 소스 한정 DB 토큰(dbSourceCeiling)은 늘 좁다.
 */
export function jobCeilingOf(
  caller: { scopes?: readonly string[] | null; dbSourceCeiling?: readonly string[] | null },
  memberScopes: readonly string[],
): string[] | null {
  const mine = [...new Set((caller.scopes ?? []).filter((s) => isScope(s) || isDbSourceLike(s)))];
  const have = new Set(mine);
  const narrowed = caller.dbSourceCeiling != null || memberScopes.filter(isScope).some((s) => !have.has(s));
  return narrowed ? mine.sort() : null;
}

/**
 * 작업 주체의 scope 에 상한을 건다 — 상한이 없으면 그대로.
 *  · 상한에 있는 scope 만 남긴다.
 *  · DB: 상한에 'db' 가 있으면 그대로, 소스 한정(db:<source>)만 있으면 'db' 를 그 소스들로 바꾸고 소스 상한을 돌려준다
 *    (옛 주체는 scope 이름으로, 역할 주체는 dbSourceCeiling 으로 소스를 가른다 — context.canAccessDbSource · db-source-grants.dbSourceAllowed).
 */
export function applyJobCeiling(base: readonly string[], ceiling: readonly string[] | null): { scopes: string[]; dbSourceCeiling: string[] | null } {
  if (!ceiling) return { scopes: [...base], dbSourceCeiling: null };
  const set = new Set(ceiling);
  const sources = [...new Set(ceiling.filter(isDbSourceLike).map((s) => s.slice(3)))].sort();
  const wholeDb = set.has("db");
  const out: string[] = [];
  for (const s of base) {
    if (s === "db") {
      if (wholeDb) out.push("db");
      else if (sources.length) out.push(...sources.map((x) => `db:${x}`));
      continue;
    }
    if (set.has(s)) out.push(s);
  }
  const limited = !wholeDb && sources.length > 0 && out.some(isDbSourceLike);
  return { scopes: [...new Set(out)], dbSourceCeiling: limited ? sources : null };
}

/**
 * 작업 주체를 다시 상한으로 적는다 — 작업 안에서 시작한 작업이 물려받을 상한(주체의 scope 에 소스 상한을 되돌려 실은 것).
 *  소스 상한이 있으면 'db' 대신 그 소스들(db:<source>)로 적어, 물려받은 작업이 DB 전체로 넓어지지 않게.
 */
export function ceilingOfPrincipal(u: { scopes?: readonly string[] | null; dbSourceCeiling?: readonly string[] | null }): string[] {
  const scopes = (u.scopes ?? []).filter((s) => isScope(s) || isDbSourceLike(s));
  if (!u.dbSourceCeiling) return [...new Set(scopes)].sort();
  return [...new Set([...scopes.filter((s) => s !== "db"), ...u.dbSourceCeiling.map((x) => `db:${x}`)])].sort();
}
