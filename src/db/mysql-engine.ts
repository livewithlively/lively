// MySQL(Aurora MySQL) db_query 엔진 (#715) — mysql2 풀 + 읽기전용 트랜잭션 + 출처(orgTable/orgName) 필드 메타.
//  pg 경로(pool.ts / tools/db.ts execReadQuery)와 병렬 — pg 무손상. 보안경계(pinHost·allowed_db_hosts·
//  allowed_db_secret_refs)는 pg 와 동일 가드(source-guard.ts)를 재사용한다.
//
//  게이트2 출처(2026-07-09 spike 실측, MySQL 8.0): 프로토콜 컬럼정의 패킷의 orgTable/orgName 이 별칭·`*`·
//   조인·백틱에서 전부 원본명을 보존(`AS x` 우회 무력화) → srcKey=`${orgTable}.${orgName}`(lower) 가 정책 키
//   (org_db_column_mask 의 table.col)와 같은 도메인이라 pg 처럼 카탈로그(oid) 조회가 필요 없다.
//   표현식은 빈값(→마스킹 비대상 — 게이트1이 마스킹 컬럼의 표현식 접촉을 이미 거부), 파생테이블은 orgName=별칭
//   (→게이트1의 비최상위 거부가 방어), 뷰는 orgTable=뷰명(→뷰를 열려면 뷰 자체에 정책/마스킹 지정).
//  스키마 일치 가드: 필드 schema(db)가 소스 database 와 다르면 srcKey=null(fail-closed 기여) — 게이트1의
//   크로스-스키마 거부(firewall)와 이중 방어.
//
//  타임아웃 2중: SET SESSION max_execution_time(서버, MariaDB 는 max_statement_time — SELECT 행처리 루프에서 체크, 스캔형 폭주에 유효.
//   ⚠ SLEEP() 류 논-스캔은 안 잡힘: spike 실측 → SLEEP/BENCHMARK 는 firewall 이 차단) + mysql2 query
//   timeout(클라이언트 백스톱 — 초과·오류 시 커넥션 파기로 서버측 중단 유도).
//  읽기전용 4중: START TRANSACTION READ ONLY(InnoDB 쓰기 거부 ER1792 — spike 실측) + 단일 SELECT 게이트
//   (firewall) + 계정 SELECT-only(운영 전제) + reader 엔드포인트(innodb_read_only).
import crypto from "node:crypto";
import net from "node:net";
import mysql from "mysql2/promise";
import awsSslProfiles from "aws-ssl-profiles";
import { getSourceConfig, readSourceSecret, type DbSource } from "./sources.js";
import { getRuntimeConfig } from "../org/store.js";
import { inspectMysqlUrl, assertSecretRefUsable, pinHost, sourceHostOf, type MysqlSslMode } from "./source-guard.js";
import { isSecretStoreRef } from "./secret-ref.js";
import { secretAuthRetryFailed } from "./secret-store.js";
import { logger } from "../log.js";
import type { FieldMeta } from "./mask.js";
import { CappedRows } from "./result-cap.js";
import { perTenantState } from "../org/tenant-context.js";

// ── 소스 풀 — 호출자(tools/db · catalog)가 쓰는 면은 getConnection · query 둘이다. ──
//  #1764: 시크릿 저장소 참조(gcp-sm: · aws-sm:) 소스는 인증 실패(ER_ACCESS_DENIED_ERROR 1045) 때 시크릿을 fresh 로 다시 읽고,
//   값이 바뀌었으면 새 값으로 만든 풀로 바꿔 끼워 한 번 더 시도한다. mysql2 는 pg 처럼 연결마다 비밀번호를 묻는 길이 없어
//   (client_handshake.js 가 connection.config.password 를 그대로 읽는다) 풀을 갈아 끼우는 쪽이 공개 API 만 쓰는 길이다.
//   옛 풀은 진행 중 질의가 끝날 시간(소스 timeoutMs + 10초) 뒤에 닫는다 — mysql2 의 end() 는 쓰는 중인 연결까지 끊는다.
//  환경변수 참조 · 비밀번호 없음은 다시 읽을 것이 없어 종전 그대로(오류도 그대로) 흘린다.
export interface MysqlSourcePool {
  getConnection(): Promise<mysql.PoolConnection>;
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  end(): Promise<void>;
}

/** mysql 접속 인증 실패 — ER_ACCESS_DENIED_ERROR(1045). 1044(스키마 권한 없음)는 비밀번호와 무관해 넣지 않는다. */
export const isMysqlAuthFailure = (e: unknown): boolean => {
  const x = e as { code?: unknown; errno?: unknown } | null;
  return x?.code === "ER_ACCESS_DENIED_ERROR" || x?.errno === 1045;
};

export interface MysqlResolved {
  options: mysql.PoolOptions;
  /** 접속 자격(사용자 이름 + 비밀번호)의 지문 — 값 자체는 두지 않고 같은지만 가린다. 저장소 참조가 아니면 "". */
  credKey: string;
}

export class SourceMysqlPool implements MysqlSourcePool {
  private inner: mysql.Pool;
  private credKey: string;
  private refreshing: Promise<void> | null = null;
  private readonly retired = new Set<mysql.Pool>();
  constructor(
    private readonly src: { name: string; secretSource: string | null; timeoutMs: number },
    first: MysqlResolved,
    /** 저장소 참조면 fresh 로 다시 읽어 풀 옵션을 만드는 함수 — 아니면 null(다시 읽지 않는다). */
    private readonly reresolve: (() => Promise<MysqlResolved>) | null,
    private readonly create: (o: mysql.PoolOptions) => mysql.Pool = (o) => mysql.createPool(o),
  ) {
    this.inner = create(first.options);
    this.credKey = first.credKey;
  }

  getConnection(): Promise<mysql.PoolConnection> {
    return this.run((p) => p.getConnection());
  }

  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]> {
    return this.run((p) => p.query(sql, values) as unknown as Promise<[unknown, unknown]>);
  }

  async end(): Promise<void> {
    const all = [this.inner, ...this.retired];
    this.retired.clear();
    await Promise.all(all.map((p) => p.end().catch(() => undefined)));
  }

  private async run<T>(op: (p: mysql.Pool) => Promise<T>): Promise<T> {
    const used = this.inner;
    try {
      return await op(used);
    } catch (e) {
      if (!this.reresolve || !isMysqlAuthFailure(e)) throw e;
      const ref = this.src.secretSource ?? "";
      if (this.inner === used) {
        logger.info({ source: this.src.name, ref }, "DB 인증 실패 — 시크릿을 다시 읽는다");
        await this.refresh(used); // 못 읽으면 그 까닭(DbSecretError)이 그대로 나간다
      }
      if (this.inner === used) throw secretAuthRetryFailed(this.src.name, ref, e, true); // 값이 그대로 — 다시 붙어도 같은 실패
      try {
        return await op(this.inner);
      } catch (e2) {
        if (isMysqlAuthFailure(e2)) throw secretAuthRetryFailed(this.src.name, ref, e2);
        throw e2;
      }
    }
  }

  // 한 번에 하나만 다시 읽는다 — 동시에 실패한 요청들은 같은 읽기를 기다렸다가 바뀐 풀로 간다.
  private refresh(used: mysql.Pool): Promise<void> {
    this.refreshing ??= (async () => {
      const next = await this.reresolve!();
      if (this.inner !== used || next.credKey === this.credKey) return;
      const old = this.inner;
      this.inner = this.create(next.options);
      this.credKey = next.credKey;
      this.retired.add(old);
      const t = setTimeout(() => {
        this.retired.delete(old);
        void old.end().catch(() => undefined);
      }, this.src.timeoutMs + 10_000);
      t.unref?.();
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
}

// ── 풀 레지스트리 — pool.ts(pg) 패턴 미러: 키 `name@fingerprint`, 생성 프라미스 즉시 등록(경쟁 차단). ──
const allPools = perTenantState(() => new Map<string, Promise<MysqlSourcePool>>());
const fingerprint = (src: DbSource): string => `${src.url}|${src.authMode}|${src.secretSource ?? ""}`;

export async function getMysqlPool(source: string): Promise<MysqlSourcePool> {
  const cfg = getSourceConfig(source);
  if (!cfg) throw new Error(`알 수 없는 db source '${source}'`);
  if (cfg.driver !== "mysql") throw new Error(`db source '${source}' 는 mysql 드라이버가 아닙니다`);
  const pools = allPools(), key = `${source}@${fingerprint(cfg)}`;
  const existing = pools.get(key);
  if (existing) return existing;
  for (const [k, op] of pools) {
    if (k.startsWith(`${source}@`) && k !== key) {
      pools.delete(k);
      void op.then((p) => p.end()).catch(() => { /* drain 실패 무시 — 이미 detach */ });
    }
  }
  const created = (async (): Promise<MysqlSourcePool> => {
    const first = await resolveMysqlPoolOptions(cfg);
    const reresolve = isSecretStoreRef(cfg.secretSource) ? () => resolveMysqlPoolOptions(cfg, true) : null;
    return new SourceMysqlPool(cfg, first, reresolve);
  })();
  pools.set(key, created);
  created.catch(() => {
    if (pools.get(key) === created) pools.delete(key); // 생성 실패 시 키 제거(재시도 가능)
  });
  return created;
}

// 소스 upsert/remove 시 호출(pool.invalidatePool 이 위임) — 해당 이름의 모든 풀 detach 후 drain.
export function invalidateMysqlPool(source: string): void {
  const pools = allPools();
  for (const [k, p] of pools) {
    if (k === source || k.startsWith(`${source}@`)) {
      pools.delete(k);
      void p.then((pool) => pool.end()).catch(() => { /* drain 실패 무시 */ });
    }
  }
}

// url(mysql://user@host:port/db[?ssl=require]) → mysql2 풀 옵션. 비번은 auth_ref 화이트리스트 해소(환경변수 이름 =
//  process.env · gcp-sm:/aws-sm: = 시크릿 저장소, #1764 · lively:<소스 이름> = 라이블리 금고, #5999), host 는 pinHost 로 IP 핀(DNS 리바인딩 차단 — allowed_db_hosts 면
//  사설도 허용). pg resolvePgPoolSpec 미러. freshSecret = 기억한 시크릿을 건너뛰고 다시 읽는다(인증 실패 뒤).
async function resolveMysqlPoolOptions(src: DbSource, freshSecret = false): Promise<MysqlResolved> {
  if (src.authMode !== "password") {
    throw new Error(`db source '${src.name}' auth_mode '${src.authMode}' 미지원 — 1차 password 만(iam/mtls/vault 후속)`);
  }
  if (!src.url) throw new Error(`db source '${src.name}' url 미설정`);
  const mi = inspectMysqlUrl(src.url);
  if (!mi.ok || !mi.host) throw new Error(`db source '${src.name}' url 불량: ${mi.error ?? "host 없음"}`);

  const rc = await getRuntimeConfig(); // 시크릿참조·host 화이트리스트 — pg 와 공용 경계
  const storeRef = isSecretStoreRef(src.secretSource) ? src.secretSource : null;
  let password: string | undefined;
  if (src.secretSource) {
    assertSecretRefUsable(src.name, src.secretSource, rc.allowed_db_secret_refs); // 허용 목록 또는 lively:<이 소스 이름>(#5999) — pg 와 한 판정
    if (!storeRef) password = process.env[src.secretSource] || undefined;
  }
  const ip = await pinHost(mi.host, rc.allowed_db_hosts); // 검증 + IP 핀
  const port = mi.port ?? 3306;

  // 저장소 참조 — 주소 · host 검증 뒤에 읽는다(형식 오류가 네트워크보다 먼저). 사용자 이름은 주소에 없을 때만 시크릿에서.
  let user = mi.user;
  let credKey = "";
  if (storeRef) {
    const s = await readSourceSecret(src.name, storeRef, freshSecret, sourceHostOf("mysql", src.url));
    password = s.password;
    if (!user && s.username) user = s.username;
    credKey = crypto.createHash("sha256").update(`${user ?? ""}\0${s.password}`).digest("hex");
  }

  const opts: mysql.PoolOptions = {
    host: ip,
    port,
    user,
    database: mi.database, // 커넥션을 소스 스키마로 고정 — 미수식 테이블이 이 스키마로 해석(firewall 전제)
    password,
    connectionLimit: 10,
    multipleStatements: false, // 기본값이지만 명시(다중문 차단 — firewall 과 이중)
  };
  // TLS(#743): sslMode 별 옵션 조립(buildMysqlSsl). verify-identity 는 서버 hostname 을 인증서(CN/SAN)와 대조하는데,
  //  mysql2 는 servername 을 config.host 에서만 계산하고(IP 면 undefined → 검증 무력화) ssl.servername 을 무시한다.
  //  → host 는 원 호스트명으로 두고, 실제 TCP 는 pinHost 로 검증한 IP 로 여는 stream 팩토리를 주입한다(IP 핀=DNS
  //  리바인딩 방어 유지 + hostname 검증 동시 — pg resolveConnectionString 의 servername 트릭과 등가). require/
  //  verify-ca 는 hostname 을 안 보므로(servername 무관) host 를 IP 로 핀한 채 둔다.
  opts.ssl = buildMysqlSsl(mi.sslMode);
  if (mi.sslMode === "verify-identity") {
    opts.host = mi.host;
    opts.stream = () => {
      const s = net.connect(port, ip); // 검증된 IP 로만 연결(재resolve 없음 — DNS 리바인딩 차단)
      s.setNoDelay(true); // stream 팩토리 경로는 mysql2 가 setNoDelay 를 자동 안 함(base/connection.js) — pg TCP_NODELAY 등가
      return s;
    };
  }
  return { options: opts, credKey };
}

// ssl 모드 → mysql2 ssl 옵션 (#743, 순수 함수·단위테스트). require=전송 암호화만(CA 미검증 — #715 잠정, 하위호환) /
//  verify-ca=RDS CA 번들로 서버 인증서 체인 검증 / verify-identity=CA + 서버 hostname 대조(MITM 방어 최강).
//  CA 는 aws-ssl-profiles(mysql2 정규 의존성 — RDS/Aurora 전 리전 CA 번들, mysql2 팀이 자동 최신 관리)를 쓴다.
//  별도 .pem 배포·env 불요(박스 npm ci 로 설치). rejectUnauthorized 는 verify 계열에서만 true(require 는 false).
export function buildMysqlSsl(mode: MysqlSslMode | undefined): mysql.PoolOptions["ssl"] {
  if (!mode) return undefined; // ssl 파라미터 없음 = 평문
  if (mode === "require") return { rejectUnauthorized: false };
  return {
    ca: awsSslProfiles.ca,
    rejectUnauthorized: true, // CA 체인 검증(미검증이면 핸드셰이크 실패)
    verifyIdentity: mode === "verify-identity", // 서버 hostname(인증서 CN/SAN) 대조
  };
}

// ── 읽기 실행 — 목 주입 가능한 최소 표면(tools/db.test.ts 가 pg execReadQuery 와 동일 패턴으로 검증) ──
export interface MysqlRowStream {
  on(event: "fields", cb: (fields: unknown) => void): unknown;
  on(event: "result", cb: (row: unknown) => void): unknown;
  on(event: "error", cb: (e: Error) => void): unknown;
  on(event: "end", cb: () => void): unknown;
}
export interface MysqlConnLike {
  query(sql: string): Promise<[unknown, unknown]>;
  /** mysql2 promise 연결이 감싼 콜백 연결 — 콜백 없이 부르면 행을 모으지 않고 이벤트로 흘린다. */
  connection: {
    query(opts: { sql: string; rowsAsArray: boolean; timeout: number }): MysqlRowStream;
    stream: { destroy(): void };
    once(event: "error", cb: (e: Error) => void): unknown;
    off(event: "error", cb: (e: Error) => void): unknown;
  };
  release(): void;
  destroy(): void;
}
export interface MysqlPoolLike {
  getConnection(): Promise<MysqlConnLike>;
}

export interface MysqlReadResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  fields: FieldMeta[]; // srcKey = `${orgTable}.${orgName}`(lower) | null(표현식·무출처·스키마 불일치)
}

interface RawField {
  name?: unknown;
  orgName?: unknown;
  orgTable?: unknown;
  schema?: unknown;
  db?: unknown;
}

/** 행을 하나씩 capped 에 담고 필드 메타를 돌려준다. 상한에 닿으면 남은 행을 기다리지 않고 끝낸다(연결은 호출자가 끊는다). */
function readCapped(
  conn: MysqlConnLike,
  opts: { sql: string; rowsAsArray: boolean; timeout: number },
  capped: CappedRows,
): Promise<unknown> {
  let lost: (e: Error) => void;
  return new Promise<unknown>((resolve, reject) => {
    let fields: unknown;
    lost = reject;
    conn.connection.once("error", lost); // 도중에 끊긴 연결은 mysql2 가 콜백 없는 조회가 아니라 연결에만 알린다
    const q = conn.connection.query(opts);
    q.on("error", reject);
    q.on("fields", (f) => { fields ??= f; });
    q.on("result", (row) => { if (Array.isArray(row) && !capped.add(row)) resolve(fields); });
    q.on("end", () => resolve(fields));
  }).finally(() => conn.connection.off("error", lost));
}

// ── 서버 쪽 제한 시간 — MySQL 은 max_execution_time(ms), MariaDB 는 max_statement_time(초). ──
//  MariaDB 는 같은 프로토콜로 붙지만 앞의 변수를 몰라 1193(ER_UNKNOWN_SYSTEM_VARIABLE)을 낸다(실측 11.4 · 11.8). 버전 문자열을 해석하지 않고
//   서버의 답으로 가른다 — 프록시가 버전을 바꿔 알려도 맞는다. 1193 이 아닌 실패는 그대로 던진다: 제한 없이 조회하지 않는다.
const mariadbPools = new WeakSet<object>();
async function setStatementTimeout(pool: MysqlPoolLike, conn: MysqlConnLike, ms: number): Promise<void> {
  if (!mariadbPools.has(pool)) {
    try {
      await conn.query(`SET SESSION max_execution_time=${ms}`);
      return;
    } catch (e) {
      if ((e as { errno?: unknown } | null)?.errno !== 1193) throw e;
    }
  }
  await conn.query(`SET SESSION max_statement_time=${ms / 1000}`);
  mariadbPools.add(pool);
}

// 읽기 전용 트랜잭션 한 사이클: 제한 시간 → START TRANSACTION READ ONLY → 사용자 SELECT
//  (rowsAsArray + 클라 timeout) → ROLLBACK. 오류(타임아웃 포함)거나 결과가 상한에서 잘리면 커넥션 destroy — tx 상태
//  불명이거나 남은 행이 아직 오는 커넥션을 풀로 되돌리지 않고, 소켓 종료로 서버측 실행 중단을 유도한다.
export async function execReadQueryMysql(
  pool: MysqlPoolLike,
  cfg: { timeoutMs: number; maxRows: number; database: string | null },
  sql: string,
): Promise<MysqlReadResult> {
  const conn = await pool.getConnection();
  let ok = false;
  try {
    const ms = Math.max(1, Math.floor(cfg.timeoutMs));
    await setStatementTimeout(pool, conn, ms);
    await conn.query("START TRANSACTION READ ONLY");
    const capped = new CappedRows(cfg.maxRows);
    const rawFields = await readCapped(conn, { sql, rowsAsArray: true, timeout: ms + 1000 }, capped);
    if (!capped.truncated) {
      await conn.query("ROLLBACK"); // 읽기 전용 → 항상 롤백
      ok = true;
    }

    const { rows, truncated } = capped;
    const dbLower = (cfg.database ?? "").toLowerCase();
    const fields: FieldMeta[] = (Array.isArray(rawFields) ? (rawFields as RawField[]) : []).map((f) => {
      const name = typeof f.name === "string" ? f.name : "";
      const orgTable = typeof f.orgTable === "string" ? f.orgTable : "";
      const orgName = typeof f.orgName === "string" ? f.orgName : "";
      const schema = typeof f.schema === "string" && f.schema !== "" ? f.schema : typeof f.db === "string" ? f.db : "";
      let srcKey: string | null = orgTable && orgName ? `${orgTable.toLowerCase()}.${orgName.toLowerCase()}` : null;
      if (srcKey && dbLower && schema && schema.toLowerCase() !== dbLower) srcKey = null; // 스키마 불일치 — fail-closed
      return { name, srcKey };
    });
    return { columns: fields.map((f) => f.name), rows, rowCount: rows.length, truncated, fields };
  } finally {
    if (ok) conn.release();
    else {
      conn.destroy();
      // mysql2 의 destroy 는 보내는 쪽만 닫아(stream.end) 서버가 남은 행을 끝까지 보내고 우리가 다 받는다 — 소켓을 직접 닫는다.
      conn.connection.stream.destroy();
    }
  }
}
