// 같은 열쇠의 새 요청이 오면 앞 요청의 DB 문장을 끊는다 — 브라우저가 fetch 를 abort 해도 서버의 Postgres 문장은 끝까지 돈다.
//  화면이 글자마다 다시 묻는 검색은 버려진 문장이 쌓여 CPU 를 나눠 먹고 서로를 statement_timeout 까지 늘린다.
import pg from "pg";
import { boundTenantId, itemsPool, itemsPoolConfig } from "../db/client.js";
import { HttpError } from "../http-error.js";

export type SqlExec = (sql: string, params: unknown[]) => Promise<any[]>;   // eslint-disable-line @typescript-eslint/no-explicit-any

type InFlight = { pid: number; cancelling?: Promise<unknown> };

const latestTicket = new Map<string, number>();
const inFlight = new Map<string, InFlight>();
let tickets = 0;

const QUERY_CANCELED = "57014";
export const CANCEL_WAIT_MS = 2_000;
const superseded = (): HttpError => new HttpError(409, "같은 사람의 새 검색이 이 검색을 대신했습니다.");

//  취소를 공유 풀로 보내면 풀이 찼을 때 취소가 슬롯을 기다리고, 끊길 쪽은 연결을 쥔 채 그 취소를 기다린다(hold-and-wait).
let cancelPool: pg.Pool | null = null;
function cancelVia(): pg.Pool {
  if (!cancelPool) {
    cancelPool = new pg.Pool({ ...itemsPoolConfig(), max: 2, connectionTimeoutMillis: CANCEL_WAIT_MS, query_timeout: CANCEL_WAIT_MS });
    cancelPool.on("error", () => { /* 유휴 연결이 끊긴 것 — 다음 취소가 새로 연다 */ });
  }
  return cancelPool;
}

let lastCancelWarn = 0;
/** pid 의 지금 문장을 끊는 신호를 보낸다(던지지 않는다). 신호는 pid 에 가므로, 부른 쪽은 이 약속을 기다린 뒤 그 연결을 버려야 한다. */
export function cancelBackend(pid: number): Promise<unknown> {
  return cancelVia().query("SELECT pg_cancel_backend($1)", [pid]).catch((e: { code?: string; message?: string }) => {
    if (Date.now() - lastCancelWarn < 60_000) return;
    lastCancelWarn = Date.now();
    console.warn(`[db-cancel] 문장 취소 실패 — 그 문장은 끝까지 돈다: ${e?.code ?? ""} ${e?.message ?? ""}`);
  });
}
function cancel(r: InFlight): void {
  r.cancelling ??= cancelBackend(r.pid);
}

function discard(client: pg.PoolClient): void {
  client.release(new Error("superseded"));
}

/**
 * 열쇠의 새 차례를 연다 — 부르는 순간 앞 차례의 문장을 끊는다. 요청 처음에 부르고, 돌려받은 exec 로 무거운 문장 하나만 돌린다.
 * exec 는 문장 직전에 자기가 아직 최신인지 다시 보고, 아니면 연결을 꺼내지 않고 409 로 끝난다. 앞 차례가 끊기면 그쪽 exec 도 409 다.
 * 차례는 워크스페이스마다 따로다 — 한 프로세스가 워크스페이스 여럿을 받는 배포(등록부 · 매니지드)에서 구성원 id 는 워크스페이스를 가르지 못한다
 *  (등록부는 신원이 박스 전역, 매니지드는 워크스페이스마다 이메일 앞부분으로 만든다 — capabilities/delivery/members.ts uniqueMemberId).
 *  가르지 않으면 다른 워크스페이스의 같은 id 가 서로의 문장을 끊는다. 풀이 거는 테넌트(boundTenantId)로 가른다 — 문장이 도는 워크스페이스가 곧 그 값이다.
 */
export function latestQuery(key: string): SqlExec {
  const lane = `${boundTenantId() ?? ""}\u0000${key}`;
  const ticket = ++tickets;
  latestTicket.set(lane, ticket);
  const prev = inFlight.get(lane);
  if (prev) cancel(prev);
  const isLatest = (): boolean => latestTicket.get(lane) === ticket;

  return async (sql, params) => {
    if (!isLatest()) throw superseded();
    const client = await itemsPool.connect();
    if (!isLatest()) { client.release(); throw superseded(); }
    const pid = (client as unknown as { processID?: number }).processID;
    const me: InFlight | null = pid ? { pid } : null;
    if (me) inFlight.set(lane, me);
    try {
      return (await client.query(sql, params as never[])).rows;
    } catch (e) {
      if (!me?.cancelling) throw e;
      const err = e as { code?: string; message?: string };
      if (err?.code !== QUERY_CANCELED) console.warn(`[latest-query] 끊으려던 문장이 다른 오류로 끝났다(409 로 돌려준다): ${err?.code ?? ""} ${err?.message ?? ""}`);
      throw superseded();
    } finally {
      if (me && inFlight.get(lane) === me) inFlight.delete(lane);
      if (isLatest()) latestTicket.delete(lane);
      if (me?.cancelling) {
        //  취소 신호는 pid 에 간다 — 신호가 끝나기 전에 연결을 놓으면 늦게 닿은 신호가 그 pid 의 다음 문장을 끊는다. 기다린 뒤 버린다.
        await me.cancelling;
        discard(client);
      } else {
        client.release();
      }
    }
  };
}
