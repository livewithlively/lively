// 멀티 데이터소스 레지스트리 — db_query/db_schema 가 호출 시 고르는 '읽기 창'들의 설정.
// 단일 출처(SoT): DB(org_db_source — 웹 UI 로 admin 이 관리, origin='db', 무재시작 반영). env(DATABASE_URL/
//   DB_SOURCES_JSON) 자동등록은 폐기됨(2026-06-23) — ambient 환경변수가 db_query 소스를 좌우하던 혼란 제거.
//   부트스트랩 ITEMS_DATABASE_URL(엔진이 org_db_source 를 읽는 연결)은 db_query 소스와 별개로 유지.
// 저장형 맥락(items/domainmap)과는 무관: 여기 소스는 전부 등록 DB 로의 읽기전용 창이며 게이트웨이는
//   아무것도 저장하지 않는다(BEGIN READ ONLY → SELECT → ROLLBACK).
//
// 시크릿: DB 소스의 url 은 비번 없는 접속문자열이고 인증은 authMode(password|iam|mtls|vault) + secretSource
//   (참조)로 — 비번은 런타임에 해소(resolvePgPoolSpec, allowed_db_secret_refs 화이트리스트). 참조는 환경변수 이름이거나
//   시크릿 저장소(gcp-sm: · aws-sm: — #1764, secret-ref.ts · secret-store.ts)이거나 라이블리 금고의 그 소스 칸(lively:<소스 이름> —
//   #5999, source-password.ts · 허용 목록 대신 «이름이 소스 자신의 이름» 으로 판정)이다. 저장소가 어디든 authMode 는 password 다
//   (DB 가 비밀번호로 인증한다는 뜻이고, 비밀번호를 어디서 꺼내는지는 참조 꼴이 가른다).
//   사설/localhost host 는 allowed_db_hosts 화이트리스트로만 허용. 1차 구현은 authMode='password' 만.
import pg from "pg";
import { parse } from "pg-connection-string";
import { listDbSources, getRuntimeConfig } from "../org/store.js";
import { inspectMysqlUrl, assertSecretRefUsable, pinHost, sourceHostOf } from "./source-guard.js";
import { SELF_SOURCE } from "./self-source.js";
import { isSecretStoreRef } from "./secret-ref.js";
import { readDbSecret, assertBoundHost, DbSecretError, type DbSecret } from "./secret-store.js";
import { perTenantState } from "../org/tenant-context.js";

export type AuthMode = "password" | "iam" | "mtls" | "vault";

export interface DbSource {
  name: string;
  url: string;
  driver: "postgres" | "mysql"; // postgres(#186 원설계) | mysql(Aurora MySQL, #715 — 접속·실행은 mysql-engine.ts 경유)
  database: string | null; // mysql: 조회 대상 스키마(url path — firewall 크로스-스키마 거부·db_schema 필터 기준) / pg: null(public 고정)
  rls: string | null; // null = 행수준 격리 없음(SET LOCAL 미주입). mysql 은 등가 없음 — 항상 null 강제(#715)
  maxRows: number;
  timeoutMs: number;
  authMode: AuthMode;
  secretSource: string | null; // password: 비번 참조(DB 소스 — env 이름 | gcp-sm:… | aws-sm:…, #1764 | lively:<소스 이름>, #5999) | null(env 소스 — url 에 비번 포함) | null(builtin — itemsPool 직결)
  origin: "env" | "db" | "builtin"; // builtin = 내장 self 소스(#604) — getPool 이 itemsPool 로 단락, resolveConnectionString 미경유
  tableDefault: "allow" | "deny"; // 테이블 기본자세 — allow=deny-list(후방호환) / deny=allow-list(컴플라이언스) (#186)
}

export const DEFAULT_SOURCE = "default";

// 외부 소스가 같은 이름을 쓸 수 있으므로 요청의 이름이 아니라 해석한 소스의 출처까지 확인한다.
export function isBuiltinSelfSource(source: Pick<DbSource, "name" | "origin">): boolean {
  return source.name === SELF_SOURCE && source.origin === "builtin";
}

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = Number(env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// 순수 — 맵에서 기본 소스 선택: 'default' 우선 → 단일 비-builtin 소스면 그것 → self 단독(다른 소스 없음)이면 self → 그 외 null.
//  #604: 내장 self(builtin)는 항상 스냅샷에 끼므로, self 때문에 기존 '단일 소스=기본' 동작이 깨지지 않도록
//   기본 판정은 비-builtin 개수로 한다(등록 소스 1개면 예전처럼 그게 기본). 등록 소스가 0개면 self 가 기본(고객 실박스 UX).
export function pickDefaultFrom(s: Map<string, DbSource>): string | null {
  if (s.has(DEFAULT_SOURCE)) return DEFAULT_SOURCE;
  const nonBuiltin = [...s.values()].filter((v) => v.origin !== "builtin");
  if (nonBuiltin.length === 1) return nonBuiltin[0].name;
  if (nonBuiltin.length === 0 && s.size === 1) return [...s.keys()][0];
  return null;
}

// 순수 — D1 정책으로 source 해석.
export function pickSourceFrom(s: Map<string, DbSource>, given?: string): string {
  if (s.size === 0) {
    throw new Error("등록된 DB 소스 없음 — 웹 UI(시스템›DB 소스)에서 데이터소스를 등록하세요");
  }
  if (given !== undefined && given !== "") {
    if (!s.has(given)) {
      throw new Error(`알 수 없는 db source '${given}'. 가능: ${[...s.keys()].join(", ")}`);
    }
    return given;
  }
  const def = pickDefaultFrom(s);
  if (def) return def;
  throw new Error(
    `db source 명시 필요(등록 소스 ${s.size}개, 기본값 없음) — db_sources 로 확인 후 source 지정. 가능: ${[...s.keys()].join(", ")}`,
  );
}

// ── DB(org_db_source) 소스 로드 ── 등록 소스의 유일 출처(웹 SoT). 시크릿 없는 메타만. fail-open(DB 불가 시 빈 맵).
async function loadDbSources(): Promise<Map<string, DbSource>> {
  const m = new Map<string, DbSource>();
  if (!process.env.ITEMS_DATABASE_URL) return m;
  const defMaxRows = envInt(process.env, "DB_MAX_ROWS", 1000);
  const defTimeout = envInt(process.env, "DB_STATEMENT_TIMEOUT_MS", 5000);
  // 내장 self 소스(#604) — admin 전용, 게이트웨이 자기 items DB 읽기 창. org_db_source 등록/시크릿ref 화이트리스트
  //  불요(getPool 이 itemsPool 로 단락). default-deny allow-list(policy.ts 가 콘텐츠만 열고 나머지 차단).
  //  DB 로드 실패(아래 catch)에도 살아있게 먼저 주입. 동명 DB 소스가 있으면 아래 루프가 덮어써 운영자가 오버라이드 가능.
  m.set(SELF_SOURCE, {
    name: SELF_SOURCE,
    url: "", // 미사용 — getPool 이 itemsPool 직결로 단락(resolveConnectionString 미경유)
    driver: "postgres",
    database: null,
    rls: null, // admin 은 조직 콘텐츠 전체 열람(단일 org/게이트웨이 전제)
    maxRows: defMaxRows,
    timeoutMs: defTimeout,
    authMode: "password",
    secretSource: null,
    origin: "builtin",
    tableDefault: "deny", // allow-list — self-source.ITEMS_CONTENT_TABLES 만 허용(policy.ts 시드)
  });
  let rows: Awaited<ReturnType<typeof listDbSources>>;
  try {
    rows = await listDbSources();
  } catch {
    return m;
  }
  for (const r of rows) {
    if (!r.enabled || !r.url) continue;
    const driver = r.driver === "postgres" || r.driver === "mysql" ? r.driver : null;
    if (!driver) continue; // 미지원 드라이버 행은 무시(등록 게이트가 막지만 방어적)
    let database: string | null = null;
    if (driver === "mysql") {
      const mi = inspectMysqlUrl(r.url);
      if (!mi.ok || !mi.database) continue; // 스키마 없는 mysql url 은 로드 불가(등록 게이트가 보장 — 방어적 스킵)
      database = mi.database;
    }
    m.set(r.name, {
      name: r.name,
      url: r.url,
      driver,
      database,
      rls: driver === "mysql" ? null : r.rls, // mysql 은 RLS 등가 없음 — 강제 null(#715)
      maxRows: typeof r.max_rows === "number" && r.max_rows > 0 ? r.max_rows : defMaxRows,
      timeoutMs: typeof r.timeout_ms === "number" && r.timeout_ms > 0 ? r.timeout_ms : defTimeout,
      authMode: r.auth_mode,
      secretSource: r.auth_ref,
      origin: "db",
      tableDefault: r.table_default === "deny" ? "deny" : "allow",
    });
  }
  return m;
}

// ── 스냅샷(org_db_source, 짧은 TTL 재쿼리) ──
const state = perTenantState(() => ({ snapshot: null as Map<string, DbSource> | null, loadedAt: 0 }));
const DB_TTL_MS = 5000;

// 동기 스냅샷 — tools/db.ts 진입부에서 refreshSources() 가 먼저 await 된 전제. 미초기화면 빈 맵.
function sources(): Map<string, DbSource> {
  return state().snapshot ?? new Map<string, DbSource>();
}

// org_db_source(웹 SoT)를 TTL 만료 시 재쿼리해 스냅샷 교체 — 등록 소스의 유일 출처(env 자동등록 폐기).
export async function refreshSources(force = false): Promise<void> {
  const own = state(), now = Date.now();
  if (!force && own.snapshot && now - own.loadedAt < DB_TTL_MS) return;
  own.snapshot = await loadDbSources();
  own.loadedAt = now;
}

export function getSourceConfig(name: string): DbSource | undefined {
  return sources().get(name);
}

export function listSourceConfigs(): DbSource[] {
  return [...sources().values()];
}

export function defaultSourceName(): string | null {
  return pickDefaultFrom(sources());
}

export function resolveSourceName(given?: string): string {
  return pickSourceFrom(sources(), given);
}

// ── auth_mode 별 pg 접속 설정 조립 ── DB 엔 비번 미저장: password 면 secretSource 에서 런타임 해소.
//  secretSource 꼴(#1764 — secret-ref.ts): 환경변수 이름 = process.env(종전 그대로) · gcp-sm:/aws-sm: = 시크릿 저장소 ·
//   lively:<소스 이름> = 라이블리 금고(#5999 — 아래 «저장소 참조» 와 같은 길을 탄다).
//  저장소 참조면 비밀번호를 **함수**로 넘긴다 — pg 는 새 연결마다 그 함수를 불러(pg/lib/client.js _getPassword) 5분 기억한
//  값을 받으므로, 교체된 값이 재시작 없이 다음 새 연결부터 쓰인다. 인증이 실패하면 풀(pool.ts SecretRefPgPool)이 fresh 로
//  다시 읽어 한 번 더 붙는다.
export interface PgPoolSpec {
  config: pg.PoolConfig;
  /** 시크릿 저장소 참조(gcp-sm: · aws-sm: · lively:)면 그 문자열 — 환경변수 · 비밀번호 없음이면 null. */
  secretRef: string | null;
  /** 접속 사용자 이름을 시크릿 JSON 의 username 에서 가져왔는가(주소에 사용자 이름이 없을 때) — 다시 읽으면 함께 바꾼다. */
  userFromSecret: boolean;
  /** 이 풀이 붙는 호스트(source-guard.sourceHostOf 꼴) — 인증 실패 뒤 다시 읽을 때도 금고의 값을 이 호스트와 견준다. */
  connectHost: string | null;
}

/**
 * 저장소 시크릿 읽기 — 오류에 소스 이름을 붙인다(값은 어디에도 싣지 않는다).
 *  connectHost — 지금 접속하려는 호스트(source-guard.sourceHostOf 꼴). 라이블리 금고의 값(lively:)은 그 값이 묶인 호스트로만 쓴다:
 *   기억한 값이든 새로 읽은 값이든 **돌려주기 직전에** 견준다(secret-store.assertBoundHost). 다른 꼴에는 영향이 없다.
 */
export async function readSourceSecret(source: string, ref: string, fresh = false, connectHost: string | null = null): Promise<DbSecret> {
  try {
    const s = await readDbSecret(ref, { fresh });
    assertBoundHost(ref, s, connectHost);
    return s;
  } catch (e) {
    throw e instanceof DbSecretError ? e.withSource(source) : e;
  }
}

export async function resolveConnectionString(src: DbSource): Promise<pg.PoolConfig> {
  return (await resolvePgPoolSpec(src)).config;
}

export async function resolvePgPoolSpec(src: DbSource): Promise<PgPoolSpec> {
  if (src.origin === "builtin") {
    // 내장 self 소스는 itemsPool 직결 — getPool 이 단락하므로 여기 도달하면 안 된다(호출 경로 회귀 방어).
    throw new Error(`db source '${src.name}' 은 내장(builtin) 소스로 접속문자열을 만들지 않습니다 — getPool 이 itemsPool 로 처리`);
  }
  if (src.driver !== "postgres") {
    // mysql 접속 조립은 mysql-engine.resolveMysqlPoolOptions — 여기 도달하면 배선 오류(회귀 방어, #715).
    throw new Error(`db source '${src.name}' driver '${src.driver}' 는 pg 접속 조립 대상이 아닙니다(mysql-engine 경유)`);
  }
  if (src.authMode !== "password") {
    throw new Error(`db source '${src.name}' auth_mode '${src.authMode}' 미지원 — 1차 password 만(iam/mtls/vault 후속)`);
  }
  if (!src.url) throw new Error(`db source '${src.name}' url 미설정`);

  // 비번 해소(공통) — DB 엔 비번 미저장: secretSource 화이트리스트 통과 시 런타임 주입.
  //  환경변수 이름은 종전 그대로 여기서 값을 꺼낸다. 저장소 참조는 주소 · host 검증 뒤(아래)에 읽는다 — 형식 오류가 네트워크보다 먼저 드러나게.
  let password: string | undefined;
  const rc = await getRuntimeConfig(); // 시크릿참조(allowed_db_secret_refs)·host(allowed_db_hosts) 화이트리스트 공용
  const storeRef = isSecretStoreRef(src.secretSource) ? src.secretSource : null;
  if (src.secretSource) {
    // 허용 목록(환경변수 · gcp-sm · aws-sm) 또는 이름 일치(lively:<이 소스 이름>, #5999) — 등록 때와 같은 판정을 접속 때 다시 본다
    //  (등록 뒤 허용 목록이 바뀌었거나, 표가 다른 길로 고쳐졌을 수 있다).
    assertSecretRefUsable(src.name, src.secretSource, rc.allowed_db_secret_refs);
    if (!storeRef) password = process.env[src.secretSource] || undefined;
  }

  // 모든 db_query 소스는 웹 등록(org_db_source) — IP-pin 으로 검증된 IP 에 connect 고정(DNS 리바인딩·멀티앤서 우회 차단).
  //  allowed_db_hosts 화이트리스트면 사설/localhost 도 핀 허용. 같은 pg 파서로 분해(검증=접속 일치), host 만 IP 로
  //  치환하고 TLS 는 원래 호스트명을 servername 으로 검증한다.
  const p = parse(src.url) as unknown as {
    host?: string | null; port?: string | null; user?: string | null; database?: string | null;
    hostaddr?: string | null; ssl?: boolean | Record<string, unknown>;
  };
  if (typeof p.hostaddr === "string" && p.hostaddr.trim() !== "") {
    throw new Error(`db source '${src.name}' url 에 hostaddr 파라미터 금지`);
  }
  const host = typeof p.host === "string" && p.host.trim() !== "" ? p.host.replace(/^\[|\]$/g, "") : null;
  if (!host) throw new Error(`db source '${src.name}' url 에 host 가 없습니다`);
  const ip = await pinHost(host, rc.allowed_db_hosts); // 검증 + IP 핀(allowed_db_hosts 면 사설/localhost 도 허용)

  // 저장소 참조 — 풀을 만들 때 한 번 읽어(실패 까닭을 지금 드러낸다 · 사용자 이름이 시크릿에 있으면 쓴다) 기억해 두고,
  //  이후 새 연결은 함수로 기억한 값을 받는다(5분 뒤엔 다시 읽는다).
  let secretUser: string | undefined;
  let passwordFn: (() => Promise<string>) | undefined;
  if (storeRef) {
    //  금고의 값(lively:)은 이 주소의 호스트에 묶인 것일 때만 쓴다 — 견주는 호스트는 카드 · 금고가 쓰는 것과 같은 함수로 읽는다.
    const bound = sourceHostOf("postgres", src.url);
    const first = await readSourceSecret(src.name, storeRef, false, bound);
    secretUser = first.username;
    passwordFn = async () => (await readSourceSecret(src.name, storeRef, false, bound)).password;
  }
  const urlUser = typeof p.user === "string" && p.user !== "" ? p.user : undefined;

  const out: pg.PoolConfig = {
    host: ip,
    port: p.port ? Number(p.port) : undefined,
    user: urlUser ?? secretUser,
    database: p.database ?? undefined,
  };
  // TLS: IP 로 치환했으므로 인증서/SNI 검증은 원래 호스트명(servername)으로. p.ssl: {}(require)|false(disable)|undefined.
  if (p.ssl && typeof p.ssl === "object") {
    out.ssl = { ...(p.ssl as Record<string, unknown>), servername: host } as pg.PoolConfig["ssl"];
  } else if (p.ssl === true) {
    out.ssl = { servername: host } as pg.PoolConfig["ssl"];
  }
  if (passwordFn) out.password = passwordFn;
  else if (password) out.password = password;
  return { config: out, secretRef: storeRef, userFromSecret: !urlUser && secretUser !== undefined, connectHost: sourceHostOf("postgres", src.url) };
}

// 테스트 전용 — 모듈 캐시 무효화.
export function _resetSourcesCacheForTest(): void {
  Object.assign(state(), { snapshot: null, loadedAt: 0 });
}
