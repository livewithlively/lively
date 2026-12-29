// 넘기면 버리기로 한 문장의 시간 상한 — statement_timeout 이 아니라 취소로 끊는다.
//  statement_timeout 으로 끊으면 DB 로그에 «canceling statement due to statement timeout» 이 남아, 그 문구를 세는 운영 감시가
//  예정된 포기를 실패로 알린다. 취소는 «due to user request» 로 남아 갈린다.
import type pg from "pg";
import { itemsPool } from "../db/client.js";
import { CANCEL_WAIT_MS, cancelBackend } from "./latest-query.js";

export interface StatementBudget {
  /** 상한 감시를 끝낸다 — 취소를 보냈으면 true. 그때 연결은 풀에 돌려주지 말고 버린다(늦게 닿은 신호가 다음 문장을 끊는다). */
  end(): Promise<boolean>;
}

/** 열린 트랜잭션의 client 가 지금부터 ms 안에 끝나지 않으면 그 문장을 끊는다. 취소가 닿지 못할 때만 statement_timeout 이 대신 끊는다. */
export async function startStatementBudget(client: pg.PoolClient, ms: number): Promise<StatementBudget> {
  const limit = Math.max(1, Math.floor(ms));
  await client.query(`SET LOCAL statement_timeout = ${limit + CANCEL_WAIT_MS}`);
  const pid = (client as unknown as { processID: number }).processID;
  let cancelling: Promise<unknown> | null = null;
  const timer = setTimeout(() => { cancelling = cancelBackend(pid); }, limit);
  return {
    async end() {
      clearTimeout(timer);
      if (!cancelling) return false;
      await cancelling;
      return true;
    },
  };
}

/** 읽기 문장 하나를 ms 안에서 돌린다. 넘으면 57014 로 던진다 — 부른 쪽은 그 결과 없이 답한다. */
export async function queryWithinBudget(sql: string, params: unknown[], ms: number): Promise<pg.QueryResult> {
  const client = await itemsPool.connect();
  let budget: StatementBudget | null = null;
  try {
    await client.query("BEGIN");
    budget = await startStatementBudget(client, ms);
    return await client.query(sql, params);
  } finally {
    if (await budget?.end()) client.release(new Error("statement budget"));
    else client.release(await client.query("ROLLBACK").then(() => undefined, (e: Error) => e));
  }
}
