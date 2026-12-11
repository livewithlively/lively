// DB 소스 보안 가드 — SSRF(외부 host 직접 TCP 연결) + 시크릿 참조 화이트리스트.
//  db_query/db_schema 는 등록된 소스 host 로 게이트웨이가 직접 pg 연결하므로 http_proxy 와 동일한 outbound
//  표면이다. → 사설/메타데이터 IP 차단(net/ssrf.ts isBlockedIp 재사용) + 비번 등 시크릿 참조는 운영자
//  화이트리스트(allowed_db_secret_refs)로 제한(인프라 시크릿 DATABASE_URL 등 차단).
//  ★ 검증과 접속을 같은 파서로 일치: new URL 은 ?host=/?password= 같은 pg 쿼리파라미터를 못 봐서, pg 가
//    실제 붙는 host/비번을 놓친다(SSRF·시크릿 우회). 그래서 pg-connection-string.parse() 로 검사한다.
import dns from "node:dns/promises";
import net from "node:net";
import { parse } from "pg-connection-string";
import { isBlockedIp } from "../net/ssrf.js";
import { isLivelyVaultRef, livelyRefOf, parseSecretRef } from "./secret-ref.js";

export interface ConnInspect {
  host: string | null;
  hasPassword: boolean;
  hasHostAddr: boolean;
}

// pg 가 실제 쓸 접속 파라미터(쿼리파라미터 host/hostaddr/password 반영). 파싱 불가 = 보수적 빈 결과.
export function inspectConnString(url: string): ConnInspect {
  let cfg: Record<string, unknown>;
  try {
    cfg = parse(url) as unknown as Record<string, unknown>;
  } catch {
    return { host: null, hasPassword: false, hasHostAddr: false };
  }
  const rawHost = cfg.host;
  const host = typeof rawHost === "string" && rawHost.trim() !== "" ? rawHost.replace(/^\[|\]$/g, "").toLowerCase() : null;
  return {
    host,
    hasPassword: typeof cfg.password === "string" && cfg.password !== "",
    hasHostAddr: typeof cfg.hostaddr === "string" && (cfg.hostaddr as string).trim() !== "",
  };
}

// pg 접속문자열에서 host 추출(pg 실제 사용 host — UI 표시와 실제 접속이 일치). 없으면 null.
export function hostOfUrl(url: string): string | null {
  return inspectConnString(url).host;
}

/**
 * DB 소스의 **접속 호스트 한 벌**(#5999) — 드라이버에 맞는 파서로 읽어 소문자 · 끝 점 · IPv6 대괄호를 걷는다. 없으면 null.
 *  금고의 비밀번호는 이 값에 묶인다: 사람이 카드에서 본 호스트(asks/kinds/secret.ts) · 금고에 적는 호스트(source-password.ts) ·
 *  접속할 때 견주는 호스트(sources.ts · mysql-engine.ts) · 주소가 바뀌었나(db-sources.ts)가 **모두 이 함수 하나**를 쓴다 —
 *  자리마다 다르게 읽으면 «같은 호스트» 의 뜻이 어긋난다.
 */
export function sourceHostOf(driver: string | null | undefined, url: string | null | undefined): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  let h: string | null | undefined;
  try { h = driver === "mysql" ? inspectMysqlUrl(url).host : inspectConnString(url).host; } catch { return null; }
  if (typeof h !== "string") return null;
  const n = h.trim().replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  return n || null;
}

// host 가 사설/메타데이터 대역인지(SSRF). IP 리터럴은 즉시, 도메인은 resolve 후.
//  멀티앤서: A 레코드 중 '하나라도' 사설이면 차단(pg 기본 lookup 이 사설 응답을 고를 수 있어 fail-closed).
//  resolve 실패/결과 없음 = true(fail-closed).
//  allowedHosts: 운영자가 런타임설정(allowed_db_hosts)에 명시한 host 는 SSRF 검사 면제(내부/localhost DB 허용).
//   브라우저 임의입력은 화이트리스트 밖이면 여전히 차단 — 운영자만 admin 으로 host 를 등록할 수 있다.
export async function isHostBlocked(host: string, allowedHosts: string[] = []): Promise<boolean> {
  if (allowedHosts.includes(host.toLowerCase())) return false; // 운영자 명시 허용 — SSRF 검사 면제
  if (net.isIP(host)) return isBlockedIp(host);
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    return true;
  }
  if (!addrs.length) return true;
  return addrs.some((a) => isBlockedIp(a.address)); // 하나라도 사설/메타데이터면 차단
}

// 시크릿 참조(auth_ref — env 이름 · gcp-sm: · aws-sm:, #1764)가 운영자 화이트리스트에 있는지. deny-all 기본.
//  문자열 그대로 비교한다 — 같은 시크릿이라도 꼴이 다르면 다른 항목(운영자가 적은 그대로만 연다).
//  ⚠ lively: 꼴(#5999)은 이 목록으로 판정하지 않는다 — 소스가 참조를 써도 되는지는 아래 secretRefVerdict 로 본다.
export function isSecretRefAllowed(ref: string, allowed: string[]): boolean {
  return allowed.includes(ref);
}

/**
 * 이 소스가 이 auth_ref 를 써도 되는가(#5999) — 등록(org_db_source_upsert)과 접속 조립(sources.ts · mysql-engine.ts)이 같은 판정을 쓴다.
 *  · lively:<이름> — 허용 목록을 보지 않는다. 그 목록은 auth_ref 가 인프라 환경변수 · 남의 시크릿을 가리키는 것을 막으려고 있는데, 이 꼴이
 *    읽는 것은 라이블리 금고의 DB 소스 전용 칸뿐이다. 대신 **이름이 그 소스 자신의 이름과 글자 그대로 같아야** 한다 — 소스 A 를 등록할 수
 *    있는 사람이 소스 B 의 비밀번호를 A 의 접속 주소(자기가 고른 호스트)로 보내게 하지 못하게.
 *  · 그 밖(환경변수 이름 · gcp-sm: · aws-sm:) — 종전 그대로 허용 목록에 문자열 그대로 있어야 한다.
 *  형식 검사(parseSecretRef)는 lively: 꼴에만 한다 — 다른 꼴은 종전에도 여기서 형식을 보지 않았다(등록 도구와 읽는 쪽이 본다).
 */
export type SecretRefVerdict =
  | { ok: true; vault: boolean }
  | { ok: false; reason: "bad-ref" | "name-mismatch" | "not-allowed" };

export function secretRefVerdict(sourceName: string, ref: string, allowed: string[]): SecretRefVerdict {
  if (isLivelyVaultRef(ref)) {
    const p = parseSecretRef(ref);
    if (!p.ok || p.ref.kind !== "lively") return { ok: false, reason: "bad-ref" };
    return p.ref.name === sourceName ? { ok: true, vault: true } : { ok: false, reason: "name-mismatch" };
  }
  return isSecretRefAllowed(ref, allowed) ? { ok: true, vault: false } : { ok: false, reason: "not-allowed" };
}

/** 접속 조립이 쓰는 판 — 안 되면 사람이 읽을 문장으로 던진다(pg · mysql 이 같은 문장을 낸다). 허용 목록 문장은 종전 그대로다. */
export function assertSecretRefUsable(sourceName: string, ref: string, allowed: string[]): void {
  const v = secretRefVerdict(sourceName, ref, allowed);
  if (v.ok) return;
  if (v.reason === "not-allowed") throw new Error(`db source '${sourceName}' auth_ref '${ref}' 가 허용목록(allowed_db_secret_refs)에 없습니다`);
  if (v.reason === "name-mismatch") {
    throw new Error(`db source '${sourceName}' auth_ref '${ref}' 는 다른 소스의 금고 칸을 가리킵니다 — 이 소스는 ${livelyRefOf(sourceName)} 만 쓸 수 있습니다`);
  }
  throw new Error(`db source '${sourceName}' auth_ref 형식 오류 — lively:<소스 이름> 꼴이어야 합니다`);
}

// ── mysql 접속 URL 검사(#715) — pg 와 달리 쿼리파라미터 스머글링 표면이 없도록 엄격 화이트리스트. ──
//  형식: mysql://user@host[:port]/database[?ssl=require|verify-ca|verify-identity] — 비번 인라인 금지(auth_ref),
//  database(스키마) 필수(게이트웨이가 소스를 그 스키마로 고정 — firewall 크로스-스키마 거부·db_schema DATABASE() 필터의 전제).
//  파라미터는 ssl 하나만 허용(그 외 전부 거부 — mysql2 옵션 주입 차단). 순수 함수(단위테스트).
//  ssl 모드(#743): require=전송 암호화만(CA 미검증, 하위호환) / verify-ca=RDS CA 번들로 서버 인증서 체인 검증 /
//   verify-identity=CA + 서버 hostname 검증(MITM 방어 최강). 실제 ssl 옵션 조립은 mysql-engine.buildMysqlSsl.
export type MysqlSslMode = "require" | "verify-ca" | "verify-identity";
export interface MysqlUrlInspect {
  ok: boolean;
  error?: string;
  hasPassword?: boolean;
  host?: string;
  port?: number;
  user?: string;
  database?: string;
  ssl?: boolean; // TLS 사용 여부(sslMode !== undefined) — 하위호환 표면
  sslMode?: MysqlSslMode; // 미설정 = 평문(ssl 파라미터 없음)
}

export function inspectMysqlUrl(url: string): MysqlUrlInspect {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: "URL 형식이 아닙니다" };
  }
  if (u.protocol !== "mysql:") return { ok: false, error: "mysql:// 스킴이어야 합니다" };
  if (!u.hostname) return { ok: false, error: "host 가 없습니다" };
  if (u.password) return { ok: false, error: "url 에 비밀번호를 넣지 마세요 — auth_ref(환경변수 이름 또는 시크릿 저장소 참조)로 참조하세요", hasPassword: true };
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database || database.includes("/")) {
    return { ok: false, error: "database(스키마) 필수 — mysql://user@host:3306/dbname 형식" };
  }
  let sslMode: MysqlSslMode | undefined;
  for (const [k, v] of u.searchParams) {
    if (k !== "ssl") return { ok: false, error: `허용되지 않은 url 파라미터: ${k} (ssl 만 허용)` };
    const val = v.toLowerCase();
    if (["1", "true", "require"].includes(val)) sslMode = "require";
    else if (val === "verify-ca") sslMode = "verify-ca";
    else if (val === "verify-identity") sslMode = "verify-identity";
    else return { ok: false, error: "ssl 파라미터는 require|verify-ca|verify-identity 만 (1|true=require)" };
  }
  const port = u.port ? Number(u.port) : 3306;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, error: "port 가 올바르지 않습니다" };
  return {
    ok: true,
    host: u.hostname.replace(/^\[|\]$/g, "").toLowerCase(),
    port,
    user: u.username ? decodeURIComponent(u.username) : undefined,
    database,
    ssl: sslMode !== undefined,
    sslMode,
  };
}

// host 를 검증된 공인 IP '하나'로 핀해 반환(DB 소스 connect 대상으로 고정). DNS 리바인딩·멀티앤서 우회 차단:
//  도메인의 A 레코드 중 하나라도 사설/메타데이터면 거부(every public 일 때만 통과), 통과하면 그 공인 IP 로 고정.
//  pg 는 이 IP 로 직접 connect(재resolve 없음)하고, TLS 는 원래 호스트명을 servername 으로 검증한다(resolveConnectionString).
//  allowedHosts: 운영자 명시 허용 host 는 사설/loopback 도 핀 허용(localhost 내부 DB 접속용). IP 리터럴은 그대로,
//   도메인(localhost 등)은 resolve 후 첫 IP 로 핀(DNS 리바인딩 차단은 유지하되 사설 거부만 면제).
export async function pinHost(host: string, allowedHosts: string[] = []): Promise<string> {
  const allowed = allowedHosts.includes(host.toLowerCase()); // 운영자 명시 허용 — 사설/메타데이터 거부 면제
  if (net.isIP(host)) {
    if (!allowed && isBlockedIp(host)) throw new Error(`차단된 host(사설/메타데이터 IP): ${host}`);
    return host;
  }
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`host resolve 실패: ${host}`);
  }
  if (!addrs.length) throw new Error(`host resolve 결과 없음: ${host}`);
  if (!allowed && addrs.some((a) => isBlockedIp(a.address))) throw new Error(`차단된 host(일부 응답이 사설/메타데이터 IP): ${host}`);
  return addrs[0].address; // 검증된(또는 운영자 허용) IP 로 핀
}
