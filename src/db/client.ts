// 전역 DB 클라이언트(#1313 R10) — 전역 pg 풀(itemsPool) + 최소 쿼리 헬퍼(q/one/withTx/endPool)의 단일 출처(leaf).
//  ⚠ 계층 계약: 이 파일은 pg 계열 외 **어떤 상위 계층도 import 하지 않는다**(items/·v6/·org/·domainmap/·capabilities/… 금지)
//   — 'DB 풀이 어디 있나'를 이름으로 찾게 하는 leaf 라, 여기서 위를 보면 허브 순환이 되살아난다.
//  기존 이원 경로의 원문 이동: 풀 생성부는 items/store.ts 에서, q/one/withTx/endPool 은 domainmap/db.ts 에서
//  로직·설정 불변으로 옮겼다. 두 파일의 동명 재수출은 구 소비자·스크립트 호환 shim — 신규 코드는 여기를 직결한다.
import pg from "pg";

// 통합 DB(P1): domainmap 엔진(itemsPool)도 이 풀을 공유한다 — withTx 장기점유 + 커넥터 ingest +
// activity_log 원자기록의 동시 부하를 감안해 max 명시(기본 10 → 20, 풀 고갈 방지).
//  ★ 클라이언트 대기 상한(#4638) — pg-pool 은 이 값이 없으면 풀이 찬 동안 **무기한** 줄을 세운다(이 값은 새 연결 맺기와
//   대기열 대기를 함께 끊는다). 2026-10-11 매니지드: 클라이언트를 쥔 채 서로를 기다리는 교착에 풀 20개가 다 잡혀 전
//   워크스페이스 API 가 재기동 전까지 멈췄다 — 상한이 있으면 기다리던 쪽이 실패로 풀려나며 쥔 것을 내려놓는다.
//   60초 = 정상 부하의 대기(밀리초)와 멀리 떨어진 값. 이만큼 못 얻으면 이미 고장이다.
export const POOL_CLIENT_WAIT_MS = 60_000;

const msFromEnv = (value: string | undefined, dflt: number): number => {
  const raw = (value ?? "").trim();
  if (raw === "") return dflt;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
};
const envMs = (name: string, dflt: number): number => msFromEnv(process.env[name], dflt);

/** 문장 상한(ms)을 env 에서 읽는 규칙 — 기본 0(끔). 스키마 자식 env 를 만드는 쪽(boot/housekeeping)도 부모 env 를 이 규칙으로 읽는다. */
export function statementTimeoutFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  return msFromEnv(env.LIVELY_DB_STATEMENT_TIMEOUT_MS, 0);
}

// 서버가 한 문장을 끊는 상한. 기본은 0(끔) — 운영자가 LIVELY_DB_STATEMENT_TIMEOUT_MS 로 켜지 않으면 문장 길이에 새 상한이 없다.
//  켰을 때 더 오래 걸려야 하는 경로는 트랜잭션 안에서 `SET LOCAL statement_timeout` 으로 올린다(그 값은 아래 QUERY_TIMEOUT_MS 보다 작아야 한다).
export const STATEMENT_TIMEOUT_MS = statementTimeoutFromEnv();
// 클라이언트가 응답을 기다리는 상한 — 서버가 답을 못 하는 연결(반쯤 끊긴 TCP)에서만 걸려야 한다.
//  이 풀에서 SET LOCAL 로 올리는 가장 긴 문장 상한보다 커야 한다. 작으면 서버가 정상으로 돌리는 문장을 클라이언트가
//  먼저 버리고, 서버 쪽 문장은 잠금을 쥔 채 계속 돈다(앱 표 DDL 상한과의 대소는 client-resilience.test 가 잡는다).
//  문장 상한이 꺼져 있으면(기본) 문장 길이에 상한이 없으므로, 응답 상한을 따로 주지 않았으면 응답 상한도 끈다 — 안 그러면 긴
//  문장이 330초에 클라이언트 쪽에서만 끊긴다. 문장 상한을 켜면 응답 상한 기본은 330초이고 문장 상한 + 15초 아래로 내려가지 않는다.
export const QUERY_TIMEOUT_MS = ((): number => {
  const q = envMs("LIVELY_DB_QUERY_TIMEOUT_MS", STATEMENT_TIMEOUT_MS === 0 ? 0 : 330_000);
  if (q === 0 || STATEMENT_TIMEOUT_MS === 0) return q;
  return Math.max(q, STATEMENT_TIMEOUT_MS + 15_000);
})();
// 유휴 TCP 의 생존 확인을 시작하기까지의 시간. 이 뒤 확인 간격·횟수는 OS·libuv 기본값을 따른다.
export const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/** items DB 풀 설정 — 게이트웨이와 그 자식 프로세스(커넥터 싱크·스키마 자식)가 이 모듈을 통해 같은 값을 쓴다. */
export function itemsPoolConfig(connectionString: string | undefined = process.env.ITEMS_DATABASE_URL): pg.PoolConfig {
  return {
    connectionString,
    max: 20,
    connectionTimeoutMillis: POOL_CLIENT_WAIT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
  };
}

const rawPool = new pg.Pool(itemsPoolConfig());

// 유휴 연결 오류(DB 재시작·관리자 종료·DROP DATABASE … FORCE)는 풀이 'error' 이벤트로 알린다. 리스너가 없으면
//  Node 가 그 이벤트를 throw 로 바꿔 **프로세스가 통째로 죽는다** — 게이트웨이면 uncaughtException → 재기동(열린
//  터미널 attach 가 전부 끊긴다), 시험이면 크래시(#4501: app-sql-e2e.pg-test 가 항목 전부 ok 뒤 정리 단계에서 죽어
//  머지 대기열을 떨어뜨렸다 — pool.end() 는 소켓이 닫히기 전에 끝나 DROP DATABASE FORCE 가 그 연결을 끊는다).
//  pg-pool 은 오류 난 클라이언트를 이미 풀에서 뺐으므로 다음 요청은 새 연결을 맺는다 — 여기서는 기록만 한다.
//  ⚠ leaf 계약(R10)상 logger 를 import 하지 않는다 → console(게이트웨이 stdout/stderr = logs/gateway.log).
rawPool.on("error", (err: Error & { code?: string }) => {
  console.warn(`[db] 유휴 연결 오류 — 그 연결을 버리고 계속한다: ${err.code ?? ""} ${err.message}`.replace(/ {2,}/g, " "));
});

// ── DB 주소가 없으면 접속을 시도하지 않는다 (#2457) ──────────────────────────
//
// pg 는 connectionString 이 비면 **libpq 기본값(localhost:5432)** 으로 붙는다. 그래서 이 모듈을
//  import 하기만 한 유닛 테스트가 그 기계의 5432 상태에 시간을 의존했다 — 맥(포트 닫힘)은 즉시
//  ECONNREFUSED 로 fail-open, CI(services.postgres 가 5432에 살아 있음)는 **파일당 60초씩 대기**.
//  실측 2026-08-31: 같은 6개 파일이 맥 1.8초 / CI 363초(유닛 CPU 604초의 60%).
//
// 판정은 어차피 양쪽 다 fail-open 이라 같았고 바뀐 건 '기다렸다'뿐이다. 그러니 **주소가 없으면
//  기다리지 않고 즉시 실패**시킨다 — 호출부의 try/catch 는 그대로 두고 던지는 쪽만 빨라진다.
//  주소가 있으면 종전과 완전히 같다(아래 E4 무회귀 단언 — src/db/no-db-socket.test.ts).
const DB_URL = (process.env.ITEMS_DATABASE_URL ?? "").trim();
const NO_DB = DB_URL === "";

// ── 테넌트 바인딩 파사드 ─────────────────────────────────────────────────────
//
// **왜 풀을 감싸는가**: 이 코드베이스에는 `itemsPool.query(...)` 호출이 597개, 144개 파일에 있다.
//  멀티테넌트 배포에서 그 전부가 "지금 이 요청의 테넌트"를 DB 에 알려야 하는데, 597곳을 고치는 건
//  가능하지도 않고 **한 곳만 빠뜨리면 남의 데이터를 읽는다**. 그래서 호출부를 그대로 두고
//  풀의 입구에서 바인딩을 건다 — 빠뜨릴 곳이 존재하지 않게.
//
// ⚠ **바인딩이 꺼져 있으면(자가호스팅 기본) 이 파사드는 원래 풀을 그대로 위임한다.** 트랜잭션도
//  추가하지 않는다 — 종전과 바이트 단위로 같은 동작이어야 한다.
//
// 두 경로를 덮는다:
//  · `query()`      — 바인딩이 켜져 있으면 **그 한 문장을 트랜잭션으로 감싸** 바인딩을 건다(왕복 한 번 — BoundQuery).
//  · `connect()`    — 반환 클라이언트를 감싸 **`BEGIN` 직후 바인딩을 주입**한다. withTx 든 손으로 쓴
//                     트랜잭션이든 전부 덮인다(호출부는 BEGIN 을 원래대로 쓴다).
//
// 왜 트랜잭션인가는 tenant-binding.ts 머리말 참조 — `SET LOCAL` 은 커밋/롤백에서 Postgres 가
//  되돌리므로 **커넥션 재사용 누출이 구조적으로 불가능**하다.

const BROKEN_SOCKET_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH"]);

/**
 * 이 오류 뒤에 그 연결을 다시 쓰면 안 되는가. 서버가 답한 SQL 오류(57014 문장 시간 초과 포함)는 연결이 멀쩡하다.
 *  `Query read timeout` 은 pg 가 응답 없이 기다리다 포기한 것이라, 그 연결은 앞 문장이 끝나지 않은 채로 남는다.
 */
export function connectionSuspect(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  const code = typeof err?.code === "string" ? err.code : "";
  if (code.startsWith("08") || code === "57P01" || code === "57P02" || code === "57P03") return true;
  if (BROKEN_SOCKET_CODES.has(code)) return true;
  const msg = typeof err?.message === "string" ? err.message : "";
  return /Query read timeout|Connection terminated|not queryable/i.test(msg);
}

function returnsPromise(args: unknown[]): boolean {
  if (typeof args[args.length - 1] === "function") return false;
  const first = args[0] as { callback?: unknown; submit?: unknown } | null | undefined;
  if (typeof first === "string") return true;
  return !!first && typeof first === "object" && typeof first.callback !== "function" && typeof first.submit !== "function";
}

/**
 * 체크아웃한 클라이언트가 연결 이상을 겪었으면 반납할 때 그 오류를 넘겨 풀에서 버리게 한다.
 *  호출부가 `release()` 만 불러도 깨진 연결이 다음 차례로 가지 않는다.
 *  체크아웃 동안에는 pg-pool 의 유휴 리스너가 빠져 있어, 쿼리 사이에 연결이 끊기면 pg Client 의 'error' 를 받을
 *  곳이 없고 Node 가 그걸 throw 로 바꿔 프로세스가 죽는다. 그래서 반납 때까지 여기서 받는다.
 */
export function trackClient(client: pg.PoolClient): pg.PoolClient {
  let suspect: Error | undefined;
  const onError = (err: Error & { code?: string }) => {
    suspect ??= err;
    console.warn(`[db] 사용 중 연결 오류 — 반납 때 그 연결을 버린다: ${err.code ?? ""} ${err.message}`.replace(/ {2,}/g, " "));
  };
  client.on("error", onError);
  const origQuery = client.query.bind(client) as (...a: unknown[]) => unknown;
  const query = (...args: unknown[]) => {
    // 의심 연결에 보낸 쿼리는 앞 문장이 안 끝나 줄만 선 채 응답 상한을 한 번 더 기다린다.
    //  프라미스로 결과를 받는 꼴(문자열 또는 콜백·submit 없는 설정 객체)만 즉시 실패시킨다 — 콜백형은 거절을 못 받는다.
    if (suspect && returnsPromise(args)) return Promise.reject(suspect);
    const out = origQuery(...args);
    if (out && typeof (out as { then?: unknown }).then === "function") {
      (out as Promise<unknown>).then(undefined, (e: unknown) => { if (!suspect && connectionSuspect(e)) suspect = e as Error; });
    }
    return out;
  };
  // 이 판을 받은 쪽이 `client.query = spy` 로 바꿔 끼우면 그것을 돌려준다 — spy 는 앞서 꺼낸 query(이 추적판)를 감싸므로
  //  추적은 유지된다. 바꿔 끼운 것을 무시하면 감싸는 쪽(쿼리 기록·장애 주입)이 조용히 빠진다.
  let replaced: unknown;
  return new Proxy(client, {
    set(target, prop, value, recv) {
      if (prop === "query") { replaced = value; return true; }
      return Reflect.set(target, prop, value, recv);
    },
    defineProperty(target, prop, desc) {
      if (prop === "query" && "value" in desc) { replaced = desc.value; return true; }
      return Reflect.defineProperty(target, prop, desc);
    },
    deleteProperty(target, prop) {
      if (prop === "query") { replaced = undefined; return true; }
      return Reflect.deleteProperty(target, prop);
    },
    get(target, prop, recv) {
      if (prop === "query") return replaced ?? query;
      if (prop === "release") {
        return (err?: Error | boolean) => {
          target.removeListener("error", onError);
          return (Reflect.get(target, prop, recv) as (e?: Error | boolean) => void).call(target, err || suspect);
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as pg.PoolClient;
}

/**
 * 이 풀에서 빌려 간 연결이 끊겨도 프로세스가 죽지 않게 한다 — trackClient 를 거치지 않는 풀(외부 DB 소스 · 앱 SQL)이 쓴다.
 *  pg-pool 은 빌려주면서 유휴 리스너를 떼므로 그동안의 'error' 는 여기서 받는다. 돌던 문장은 pg 가 그 오류로 끝내고,
 *  반납하면 pg-pool 이 그 연결을 버린다.
 */
export function onBorrowedError(pool: pg.Pool, listener: (err: Error) => void): void {
  pool.on("acquire", (client) => { client.on("error", listener); });
  pool.on("release", (_err, client) => { client.removeListener("error", listener); });
}

/** 트랜잭션 오류 뒤 정리 — 연결이 멀쩡하면 ROLLBACK 하고, 깨졌거나 ROLLBACK 이 실패하면 반납 때 버릴 오류를 돌려준다. */
async function rollbackOrBreak(client: pg.PoolClient, e: unknown): Promise<Error | undefined> {
  if (connectionSuspect(e)) return e as Error;
  try {
    await client.query("ROLLBACK");
    return undefined;
  } catch (rb) {
    return rb as Error;
  }
}

export function wrapClient(client: pg.PoolClient): pg.PoolClient {
  const origQuery = client.query.bind(client);
  const runRaw = origQuery as unknown as (s: string, p?: unknown[]) => Promise<unknown>;
  // 이 체크아웃에서 세션 바인딩을 이미 걸었나(1회). 아래 ★ 참조.
  let sessionBound = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const patched: any = (...args: any[]) => {
    const first = args[0];
    const text = typeof first === "string" ? first : (first && typeof first === "object" ? String(first.text ?? "") : "");
    // ★★ 체크아웃 **첫 쿼리 앞에** 세션 스코프로 한 번 건다 — 트랜잭션 밖 쿼리까지 덮기 위해.
    //
    //  왜 BEGIN 만으로는 부족한가(2026-08-25 실측): 체크아웃한 클라이언트를 **트랜잭션 없이** 쓰는 호출부가
    //   있다(items/store.ts 의 ingestItems 가 그렇다 — 아이템마다 조회·미러를 그냥 던진다). 그 쿼리들은
    //   바인딩 없이 나가고, 거기서 두 가지가 갈린다:
    //    · 그 커넥션이 **처음** 쓰이면 GUC 는 NULL → 컬럼 기본값 COALESCE 가 primary 로 채운다
    //      = **남의 워크스페이스에 조용히 쓴다**(가장 나쁜 결말).
    //    · 앞서 그 커넥션에서 트랜잭션이 한 번이라도 돌았으면, SET LOCAL 이 커밋에서 되돌아가며 GUC 가
    //      **빈 문자열('')로 남는다**(unset 이 아니다 — 커스텀 GUC 의 reset 값이 ''다). 그러면 엄격 정책
    //      `current_setting('app.tenant_id')::uuid` 가 `invalid input syntax for type uuid: ""` 로 죽는다.
    //      실측: 노션 수집이 페이지를 다 받아 놓고 이 오류로 전량 유실됐다.
    //
    //  그래서 바인딩 범위를 **트랜잭션이 아니라 체크아웃**으로 넓힌다(세션 스코프 = set_config 3번째 인자 false).
    //  누출 걱정은 아래 release 초기화가 받는다. BEGIN 의 SET LOCAL 은 그대로 두고(중복이지만 무해),
    //  트랜잭션 안팎 어느 경로로 와도 같은 값이 걸리게 한다.
    if (!sessionBound) {
      const sb = bindingSql(false);
      if (sb) {
        sessionBound = true;
        // await 하지 않는다 — pg 클라이언트는 쿼리를 **FIFO 로 직렬화**하므로 먼저 던진 이 문장이 먼저 실행된다.
        //  실패는 삼킨다: 그러면 뒤 쿼리가 정책에서 시끄럽게 죽는다(조용한 오귀속보다 낫다).
        void runRaw(sb.sql, sb.params).catch(() => { /* 아래 실제 쿼리가 드러낸다 */ });
      }
    }
    const out = origQuery(...(args as Parameters<typeof origQuery>));
    // BEGIN 직후에 바인딩을 건다. 반환 프라미스를 이어 붙여야 순서가 보장된다 —
    //  호출부가 await 하기 전에 다른 쿼리를 던져도 이 체인이 먼저 실행된다.
    if (/^\s*(BEGIN|START\s+TRANSACTION)\b/i.test(text)) {
      const bind = tenantBindingSql();
      // pg 의 query 는 콜백 오버로드가 있어 반환형이 void 를 포함한다 — 프라미스일 때만 이어 붙인다.
      //  (콜백 스타일로 BEGIN 을 치는 코드는 이 코드베이스에 없다. 있으면 바인딩이 안 걸리므로
      //   정책이 오류를 내서 조용히 새지 않는다 — 실패 방향이 안전한 쪽이다.)
      if (bind && out && typeof (out as { then?: unknown }).then === "function") {
        return (out as Promise<unknown>).then(async (r) => {
          await (origQuery as (s: string, p: unknown[]) => Promise<unknown>)(bind.sql, bind.params);
          return r;
        }) as never;
      }
    }
    return out;
  };
  return new Proxy(client, {
    get(target, prop, recv) {
      if (prop === "query") return patched;
      // 반납 전에 세션 값을 지운다 — 이 커넥션이 다음 차례에게 **남의 테넌트를 물려주지 않게**.
      //  ''(빈 값)로 되돌리는 건 unset 과 같은 자리다(커스텀 GUC 의 reset 값이 ''): 다음 借主가 바인딩 없이
      //  쓰면 엄격 정책이 곧바로 죽는다 = fail-closed. release 는 동기 API 라 결과를 기다리지 않지만,
      //  pg 의 쿼리 큐가 직렬이라 다음 차례의 쿼리는 이 초기화 뒤에 실행된다.
      if (prop === "release" && sessionBound) {
        return (...a: unknown[]) => {
          void runRaw("SELECT set_config('app.tenant_id', '', false)").catch(() => { /* 반납은 막지 않는다 */ });
          return (Reflect.get(target, prop, recv) as (...x: unknown[]) => unknown).apply(target, a);
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as pg.PoolClient;
}

// ── 문장 하나는 왕복 한 번으로 (#6820) ────────────────────────────────────────
//
// 바인딩을 걸려면 트랜잭션이 필요해서 조회 한 번이 BEGIN · 바인딩 · 본문 · COMMIT 네 번을 오갔다. 그 사이마다 이 프로세스가 다음 문장을
//  보낼 차례를 기다리는데, 그동안에도 연결은 잡혀 있다. 2026-12-24 매니지드에서 표본을 뜨니 연결을 쥔 시간의 80%가 넘게 그 기다림이었고,
//  연결 20개가 모두 차서 조회가 줄을 섰다(분당 최대 대기 — 중앙값 15 · 95% 136).
//
// 그래서 바인딩과 본문을 한 묶음으로 보낸다. 확장 프로토콜의 메시지는 Sync 하나로 끝나는 데까지가 **한 트랜잭션**이라, Postgres 가 Sync 에서
//  커밋하고 도중에 오류가 났으면 전부 되돌린다. `set_config(…, true)` 도 그 트랜잭션과 함께 되돌아가므로 아래 «왜 트랜잭션 스코프인가» 의
//  안전 근거는 그대로다. 종전과 다른 것은 하나다 — 받은 행을 해석하다 던지면(던지는 타입 파서를 등록했을 때. 지금은 없다) 쓰기는 이미 커밋돼 있다.

/** pg 의 Query 가 연결에 쓰는 자리와 응답을 받는 자리 — @types/pg 에는 없다. pg 를 올리면 client-one-trip.pg-test 가 이 짝을 확인한다. */
interface WireConnection {
  parse(m: { text: string }): void;
  bind(m: { values: unknown[] }): void;
  execute(m: object): void;
}
interface WireQuery extends pg.Submittable {
  prepare(con: WireConnection): void;
  handleDataRow(msg: unknown): void;
  handleCommandComplete(msg: unknown, con: WireConnection): void;
}
type QueryDone = (err: Error | undefined, result: pg.QueryResult) => void;
const PgQuery = pg.Query as unknown as new (config: object, done: QueryDone) => WireQuery;
const { prepareValue } = (pg as unknown as { utils: { prepareValue(v: unknown): unknown } }).utils;

class BoundQuery extends PgQuery {
  readonly #binding: TenantBindingSql;
  /** 바인딩의 응답을 다 받았나 — 그 전에 온 행과 완료는 본문의 것이 아니다. */
  #bound = false;

  constructor(binding: TenantBindingSql, text: string, values: unknown[], done: QueryDone) {
    // 값은 보내기 전에 옮긴다 — pg 에 맡기면 옮길 수 없는 값(순환 객체 등)이 메시지를 쓰던 도중에 던져져, 쓰다 만 글이 다음 조회에 섞인다.
    super({ text, values: values.map((v) => prepareValue(v)), queryMode: "extended" }, done);
    this.#binding = binding;
  }

  override prepare(con: WireConnection): void {
    con.parse({ text: this.#binding.sql });
    con.bind({ values: this.#binding.params });
    con.execute({});
    super.prepare(con); // 본문의 Parse · Bind · Describe · Execute 와 Sync
  }

  override handleDataRow(msg: unknown): void {
    if (this.#bound) super.handleDataRow(msg);
  }

  override handleCommandComplete(msg: unknown, con: WireConnection): void {
    if (this.#bound) super.handleCommandComplete(msg, con);
    else this.#bound = true;
  }
}

/**
 * 한 묶음으로 보낼 수 있는 호출이면 그 문장과 값, 아니면 null(= 종전대로 BEGIN 으로 감싼다).
 *  조회·쓰기 문장 하나만이다. 값이 없으면 pg 가 여러 문장을 받는 단순 프로토콜로 보내던 것이라 `;` 이 더 없는지 본다 —
 *  따옴표나 주석 안의 `;` 도 여러 문장으로 친다(느린 길로 갈 뿐 틀리지 않는다). DDL · LOCK 처럼 트랜잭션 블록을 요구할 수 있는 것도 종전 길이다.
 */
export function singleStatement(args: readonly unknown[]): { text: string; values: unknown[] } | null {
  const [text, values = []] = args;
  if (args.length > 2 || typeof text !== "string" || !Array.isArray(values)) return null;
  if (!/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|VALUES)\b/i.test(text)) return null;
  return values.length || !text.replace(/;\s*$/, "").includes(";") ? { text, values } : null;
}

function queryBound(client: pg.PoolClient, binding: TenantBindingSql, one: { text: string; values: unknown[] }): Promise<pg.QueryResult> {
  return new Promise<pg.QueryResult>((resolve, reject) => {
    client.query(new BoundQuery(binding, one.text, one.values, (err, result) => (err ? reject(err) : resolve(result))));
  }).catch((err: Error) => {
    // pg 의 프라미스 꼴과 같게 — 스택이 소켓 읽기가 아니라 부른 쪽을 가리킨다.
    Error.captureStackTrace(err);
    throw err;
  });
}

export const itemsPool: pg.Pool = new Proxy(rawPool, {
  get(target, prop, recv) {
    // 주소가 없으면 소켓을 여는 두 경로(query·connect)만 막는다. end()·on() 등 나머지는 그대로
    //  위임한다 — 풀을 닫는 것은 접속이 아니다(CLI 종료 경로 endPool() 무회귀).
    //  ⚠ 목(mock)이 걸려 있으면 비켜선다 — 여러 유닛 테스트가 `(itemsPool as any).query = fake` 로 얇은 Db
    //   페이크를 심는다(v6/project-store.test · domainmap/core/reconcile.test). 그건 소켓을 열지 않으므로
    //   막을 이유가 없고, 가로채면 **가드가 테스트의 페이크를 무력화**한다(실측 2026-08-31에 그렇게 깨졌다).
    //   프로토타입 메서드일 때만(= 진짜 pg 풀의 것) 가드가 선다.
    if (NO_DB && (prop === "query" || prop === "connect") && !Object.hasOwn(target, prop)) {
      return async () => {
        throw new Error(
          "ITEMS_DATABASE_URL 이 설정되지 않았습니다 — DB 접속을 시도하지 않습니다(#2457). " +
          "DB 가 필요한 검증은 *.itest.mjs / *.pg-test.mjs 계층입니다(scripts/README.md).",
        );
      };
    }
    if (prop === "query" && tenantBindingActive()) {
      // 단문 조회 — 바인딩을 걸려면 트랜잭션이 필요하다(SET LOCAL 은 트랜잭션 스코프).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return async (...args: any[]) => {
        const client = trackClient(await rawPool.connect());
        let broken: Error | undefined, oneTrip = false;
        try {
          const bind = tenantBindingSql(), one = bind && singleStatement(args);
          if (one) {
            oneTrip = true;
            return await queryBound(client, bind, one);
          }
          await client.query("BEGIN");
          if (bind) await client.query(bind.sql, bind.params as never[]);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const r = await (client.query as any)(...args);
          await client.query("COMMIT");
          return r;
        } catch (e) {
          // 한 묶음으로 보낸 것은 서버가 이미 되돌렸다 — ROLLBACK 할 트랜잭션이 없다.
          broken = !oneTrip ? await rollbackOrBreak(client, e) : connectionSuspect(e) ? e as Error : undefined;
          throw e;
        } finally {
          client.release(broken);
        }
      };
    }
    if (prop === "connect" && tenantBindingActive()) {
      return async () => wrapClient(trackClient(await rawPool.connect()));
    }
    if (prop === "connect" && !Object.hasOwn(target, prop)) {
      // 꺼내는 시점의 진짜 메서드를 붙잡는다 — 나중에 `itemsPool.connect = spy` 로 감싼 쪽이 이 함수를 «원래 connect» 로
      //  부르므로, 여기서 rawPool.connect 를 다시 찾으면 그 spy 로 들어가 무한 재귀가 된다. 콜백 꼴은 그대로 넘긴다 —
      //  pg-pool 의 pool.query 가 내부에서 this.connect(cb) 로 부르고(spy 가 심겨 있으면 그 spy 를 거쳐 여기로 온다),
      //  그 클라이언트는 pg-pool 이 관리한다.
      const real = Reflect.get(target, prop, recv) as pg.Pool["connect"];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (...args: any[]) => (typeof args[0] === "function" ? (real as any).apply(target, args) : (real as () => Promise<pg.PoolClient>).call(target).then(trackClient));
    }
    const v = Reflect.get(target, prop, recv);
    return typeof v === "function" ? v.bind(target) : v;
  },
}) as pg.Pool;

// ── 테넌트 바인딩(주입형) ────────────────────────────────────────────────────
//
// ⚠ **여기 사는 이유**: 이 파일은 leaf 라 우리 모듈을 하나도 import 할 수 없다(레포의 import 경계 검사가
//  강제한다). 그래서 테넌트 컨텍스트를 여기서 읽지 않고, **상위가 주입한 리졸버**를 호출한다.
//  주입이 없으면(자가호스팅 기본) 바인딩은 꺼진 것이고 풀은 종전과 완전히 같이 동작한다.
//
// ── 왜 트랜잭션 스코프인가(설계의 핵심) ─────────────────────────────────────
// 커넥션 풀에서 테넌트를 세션 변수로 두면(`SET app.tenant_id = …`) **그 커넥션을 다음에 쓰는 요청이
//  남의 컨텍스트를 물려받는다.** 실무에서 실제로 나는 사고 유형이고, 안전이 "우리가 RESET 을
//  빠뜨리지 않는가"에 걸린다 — 즉 사람 규율에 의존한다.
//
// `SET LOCAL`(= `set_config(..., true)`)은 **트랜잭션이 끝나면 Postgres 가 되돌린다.** 우리가 무엇을
//  잊든 관계없다. 실측으로 확인했다: 같은 커넥션에서 A/B/A/B 로 번갈아 써도 섞이지 않는다.
//
// ⚠ 정책 쪽은 `current_setting('app.tenant_id')` 를 **missing_ok 없이** 읽는다 — 컨텍스트가 없으면
//  0행이 아니라 **오류**다. RLS 의 가장 큰 실무 고통("조용히 0행")을 그렇게 없앤다.

export interface TenantBindingSql {
  sql: string;
  params: unknown[];
}

/** 상위 계층이 주입하는 리졸버 — "지금 이 비동기 컨텍스트의 테넌트 id". 없으면 null. */
type TenantResolver = () => string | null;

let resolver: TenantResolver | null = null;

/**
 * 바인딩을 켠다. **멀티테넌트 배포의 부팅 경로만 부른다.**
 * 자가호스팅은 이걸 안 부르므로 아래 두 함수가 항상 "꺼짐"을 답하고, 풀은 종전과 같이 돈다.
 */
export function installTenantResolver(fn: TenantResolver): void {
  resolver = fn;
}

/** 테스트·정리용 — 주입을 해제한다. */
export function clearTenantResolver(): void {
  resolver = null;
}

/** 바인딩이 켜져 있는가(= 리졸버가 주입됐는가). 풀 파사드가 이걸로 경로를 가른다. */
export function tenantBindingActive(): boolean {
  return resolver !== null;
}

/**
 * 지금 걸어야 할 바인딩 문장. 리졸버가 없거나 테넌트를 못 찾으면 null(= 걸지 않는다).
 *
 * ⚠ 여기서 **던지지 않는다.** 컨텍스트 없는 접근을 막는 건 이 층의 일이 아니다 —
 *  막는 주체는 **DB 의 정책**이다(`''::uuid` 에서 오류가 난다). 이 층이 던지면 시스템 경로
 *  (부팅 스키마·마이그레이션)까지 막혀 기동 자체가 불가능해진다.
 */
function bindingSql(local: boolean): TenantBindingSql | null {
  const id = resolver?.() ?? null;
  if (!id) return null;
  //  local=true  → SET LOCAL 상당(트랜잭션이 끝나면 되돌아간다)
  //  local=false → 세션 스코프(이 커넥션이 반납될 때까지 유지) — 트랜잭션 밖 쿼리를 덮는 유일한 방법이다.
  return { sql: `SELECT set_config('app.tenant_id', $1, ${local ? "true" : "false"})`, params: [id] };
}

export function tenantBindingSql(): TenantBindingSql | null {
  return bindingSql(true);
}

/**
 * 지금 풀이 거는 테넌트 id(바인딩이 꺼져 있거나 못 찾으면 null) — 전역 풀 밖의 별도 풀(앱 자유 SQL 전용 풀, #4226)이
 *  **같은 값**으로 행 격리 설정을 걸 때 쓴다. 두 풀이 서로 다른 테넌트를 보는 일이 없게 리졸버를 한 곳에서 읽는다.
 */
export function boundTenantId(): string | null {
  return resolver?.() ?? null;
}

// ── ★★ 고정 바인딩은 **여기서 자가 설치**한다 ────────────────────────────────
//
// 실측으로 밟았다(E2E): 게이트웨이 부팅(`index.ts`)에서만 리졸버를 꽂았더니, **DB 를 만지는 다른
//  진입점**이 바인딩 없이 돌았다 — `deploy/bootstrap-admin.mjs` 가 그것이다. 그 스크립트는
//  게이트웨이가 아니라 별도 프로세스라 부팅 코드를 안 탄다. 결과:
//    error: unrecognized configuration parameter "app.tenant_id"
//  다행히 **시끄럽게** 실패했다(정책이 그렇게 설계됐다). 조용히 남의 데이터를 읽는 대신.
//
// 고정 모드는 env 하나로 결정되고 상위 계층이 필요 없다 → leaf 에서 스스로 켤 수 있다.
//  그러면 게이트웨이·부트스트랩·CLI 등 **모든 진입점**이 자동으로 덮인다.
//  (요청별 모드는 AsyncLocalStorage 가 필요해 상위가 주입한다 — 게이트웨이 부팅이 이걸 덮어쓴다.)
(() => {
  const mode = (process.env.LIVELY_TENANT_BINDING || "").trim().toLowerCase();
  if (mode !== "rls") return;
  const id = (process.env.LIVELY_TENANT_ID || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return;
  installTenantResolver(() => id);
})();

export type Db = pg.Pool | pg.PoolClient;

// store-core.mjs 의 q/one 과 동일한 헬퍼 — 단 db 를 첫 인자로 명시(기본 pool 숨김 의존 제거).
// db = 공유 풀(호출마다 auto-checkout) 또는 트랜잭션용으로 체크아웃한 단일 client.
export const q = async (db: Db, sql: string, params: unknown[] = []): Promise<any[]> =>
  (await db.query(sql, params as any[])).rows;
export const one = async (db: Db, sql: string, params: unknown[] = []): Promise<any> =>
  (await q(db, sql, params))[0];

// 단일 트랜잭션 헬퍼 — ingest/refresh/merge/sync 가 사용. store-core 의
// connect→BEGIN→COMMIT/ROLLBACK→release 패턴과 동일(중도 실패 시 전체 롤백).
export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await itemsPool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    broken = await rollbackOrBreak(client, e);
    throw e;
  } finally {
    client.release(broken);
  }
}

// CLI 전용 종료 — 게이트웨이 프로세스는 절대 호출 금지(공용 풀 닫힘 사고 방지).
// 통합 DB 단일 풀(itemsPool) — CLI 종료는 공용 itemsPool 을 닫는다(CLI 는 분리 프로세스라 안전;
// 게이트웨이가 부르면 공용 풀이 닫혀 사고. 호출처는 domainmap/cli.ts 종료 경로뿐).
export async function endPool(): Promise<void> {
  await itemsPool.end();
}
