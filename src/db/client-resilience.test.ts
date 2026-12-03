// items 풀 복원력 — 풀 설정(A)과 깨진 연결을 풀로 돌려보내지 않는 규칙(B).
//  실 Postgres 동작(유휴 끊김·문장 상한·반쯤 끊긴 TCP)은 items-pool-resilience.pg-test.mjs 가 본다.
import { EventEmitter } from "node:events";
import { strict as assert } from "node:assert";
import test from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type pg from "pg";
import {
  connectionSuspect, itemsPool, itemsPoolConfig, KEEPALIVE_INITIAL_DELAY_MS, POOL_CLIENT_WAIT_MS,
  QUERY_TIMEOUT_MS, STATEMENT_TIMEOUT_MS, trackClient, withTx,
} from "./client.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_URL = pathToFileURL(path.join(HERE, "client.js")).href;
const STORE_SCHEMA_URL = pathToFileURL(path.join(HERE, "..", "apps", "store-schema.js")).href;

interface ChildView {
  STATEMENT_TIMEOUT_MS: number; QUERY_TIMEOUT_MS: number; KEEPALIVE_INITIAL_DELAY_MS: number;
  POOL_CLIENT_WAIT_MS: number; DDL_STATEMENT_MS: number;
  cfg: Record<string, unknown>;
}

// 상수는 import 시점 env 로 정해지므로 env 를 바꾼 값은 새 프로세스에서 읽는다.
function readInChild(env: Record<string, string | undefined>): ChildView {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const k of ["ITEMS_DATABASE_URL", "LIVELY_DB_STATEMENT_TIMEOUT_MS", "LIVELY_DB_QUERY_TIMEOUT_MS"]) delete base[k];
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete base[k]; else base[k] = v; }
  const body = `const c = await import(${JSON.stringify(CLIENT_URL)});
    const s = await import(${JSON.stringify(STORE_SCHEMA_URL)});
    const cfg = c.itemsPoolConfig("postgres://u:p@127.0.0.1:9/db");
    const plain = {};
    for (const k of Object.keys(cfg)) { const v = cfg[k]; if (v === null || ["number","string","boolean","undefined"].includes(typeof v)) plain[k] = v === undefined ? "__undef__" : v; else plain[k] = "__obj__"; }
    process.stdout.write(JSON.stringify({ STATEMENT_TIMEOUT_MS: c.STATEMENT_TIMEOUT_MS, QUERY_TIMEOUT_MS: c.QUERY_TIMEOUT_MS,
      KEEPALIVE_INITIAL_DELAY_MS: c.KEEPALIVE_INITIAL_DELAY_MS, POOL_CLIENT_WAIT_MS: c.POOL_CLIENT_WAIT_MS,
      DDL_STATEMENT_MS: s.DDL_STATEMENT_MS, cfg: plain }));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", body], { encoding: "utf8", timeout: 20_000, env: base as NodeJS.ProcessEnv });
  assert.equal(r.status, 0, `자식 실패\n${(r.stdout ?? "") + (r.stderr ?? "")}`.slice(0, 1200));
  return JSON.parse(r.stdout) as ChildView;
}

// ── A ────────────────────────────────────────────────────────────────────────

test("A1 — keepalive·연결 대기 상한(60000)을 걸고, 풀 설정의 문장·응답 상한은 상수를 따른다", () => {
  const cfg = itemsPoolConfig("postgres://u:p@127.0.0.1:9/db") as pg.PoolConfig & Record<string, unknown>;
  assert.equal(cfg.keepAlive, true);
  assert.equal(cfg.keepAliveInitialDelayMillis, KEEPALIVE_INITIAL_DELAY_MS);
  assert.equal(cfg.connectionTimeoutMillis, POOL_CLIENT_WAIT_MS);
  assert.equal(POOL_CLIENT_WAIT_MS, 60_000);
  assert.equal(cfg.statement_timeout, STATEMENT_TIMEOUT_MS);
  assert.equal(cfg.query_timeout, QUERY_TIMEOUT_MS);

  const d = readInChild({});
  assert.equal(d.POOL_CLIENT_WAIT_MS, 60_000);
  assert.equal(d.cfg.keepAlive, true);
  assert.equal(d.cfg.keepAliveInitialDelayMillis, d.KEEPALIVE_INITIAL_DELAY_MS);
  assert.equal(d.cfg.connectionTimeoutMillis, 60_000);
});

test("A2 — 문장 상한을 켜면(120000) 응답 상한 기본은 문장 상한보다, 앱 표 DDL 상한(5분)보다도 길다 · 끄면(기본) 응답 상한도 꺼진다", () => {
  const on = readInChild({ LIVELY_DB_STATEMENT_TIMEOUT_MS: "120000" });
  assert.equal(on.DDL_STATEMENT_MS, 300_000);
  assert.ok(on.QUERY_TIMEOUT_MS > on.STATEMENT_TIMEOUT_MS, `${on.QUERY_TIMEOUT_MS} <= ${on.STATEMENT_TIMEOUT_MS}`);
  assert.ok(on.QUERY_TIMEOUT_MS > on.DDL_STATEMENT_MS, `${on.QUERY_TIMEOUT_MS} <= ${on.DDL_STATEMENT_MS}`);
  const off = readInChild({});
  assert.equal(off.QUERY_TIMEOUT_MS, 0, "문장 상한이 꺼져 있으면 응답 상한도 꺼져 DDL(5분)을 클라이언트가 먼저 끊지 않는다");
});

// A3 — env 로 바꾼다 · 기본은 끔(0) · 0=끔 · 못 읽거나 음수=기본 · 응답 상한은 문장+15000 아래로 안 내려간다 ·
//  문장 상한이 꺼져 있으면(기본 포함) 응답 상한을 따로 안 줬을 때 응답 상한도 끈다(서버 쪽 문장은 끝까지 돌고 자동 커밋 DDL 은 커밋되므로
//  클라이언트가 먼저 버리면 안 된다 — 스키마 자식에 문장 상한 0 이 간 경우가 "0, 없음" 행이다). 행마다 시험 하나.
const A3_ROWS: Array<[string, string | undefined, string | undefined, number, number]> = [
  // [이름, 문장 env, 응답 env, 기대 문장, 기대 응답]
  ["G1 env 없음 → 문장 0 · 응답 0(기본은 끔)", undefined, undefined, 0, 0],
  ["G2 문장만 120000 → 응답 330000", "120000", undefined, 120_000, 330_000],
  ["G3 문장 0 · 응답 명시 1000 → 1000", "0", "1000", 0, 1000],
  ["문장 env 없음 · 응답 명시 100000 → 100000", undefined, "100000", 0, 100_000],
  ["문장 env 없음 · 응답 0 → 0", undefined, "0", 0, 0],
  ["문장·응답 빈 값 → 기본(끔)", "", "", 0, 0],
  ["문장·응답 못 읽는 값 → 기본(끔)", "abc", "xyz", 0, 0],
  ["문장·응답 음수 → 기본(끔)", "-5", "-1", 0, 0],
  ["문장 0 · 응답 없음 → 0", "0", undefined, 0, 0],
  ["문장 0 · 응답 빈 값 → 0", "0", "", 0, 0],
  ["문장 0 · 응답 못 읽는 값 → 0", "0", "abc", 0, 0],
  ["문장 0 · 응답 음수 → 0", "0", "-1", 0, 0],
  ["문장 0 · 응답 0 → 0", "0", "0", 0, 0],
  ["경계 — 문장 1(켜진 가장 작은 값) → 응답 330000", "1", undefined, 1, 330_000],
  ["문장 200000 → 응답 330000", "200000", undefined, 200_000, 330_000],
  ["문장 400000 → 응답은 문장+15000(415000)", "400000", undefined, 400_000, 415_000],
  ["문장 500 · 응답 1000 → 응답은 문장+15000(15500)", "500", "1000", 500, 15_500],
  ["문장 500 · 응답 15500 → 15500", "500", "15500", 500, 15_500],
  ["문장 500 · 응답 20000 → 20000", "500", "20000", 500, 20_000],
  ["문장 500 · 응답 0 → 0", "500", "0", 500, 0],
];
for (const [name, st, qt, eSt, eQt] of A3_ROWS) {
  test(`A3 ${name}`, () => {
    const d = readInChild({ LIVELY_DB_STATEMENT_TIMEOUT_MS: st, LIVELY_DB_QUERY_TIMEOUT_MS: qt });
    const label = `문장=${String(st)} 응답=${String(qt)}`;
    assert.equal(d.STATEMENT_TIMEOUT_MS, eSt, `${label}: STATEMENT_TIMEOUT_MS`);
    assert.equal(d.QUERY_TIMEOUT_MS, eQt, `${label}: QUERY_TIMEOUT_MS`);
    for (const [key, want] of [["statement_timeout", eSt], ["query_timeout", eQt]] as const) {
      const got = d.cfg[key];
      if (want === 0) assert.ok(got === 0 || got === false || got === "__undef__" || got === undefined, `${label}: ${key} 는 꺼져야 한다(${String(got)})`);
      else assert.equal(got, want, `${label}: cfg.${key}`);
    }
  });
}

test("A4 — 풀 설정은 ssl 키를 스스로 넣지 않는다(TLS 는 DSN 파라미터만 따른다)", () => {
  for (const dsn of [
    "postgres://u:p@127.0.0.1:9/db",
    "postgres://u:p@db.example:5432/db?sslmode=verify-full&sslrootcert=/nonexistent/ca.pem",
    "postgres://u:p@db.example:5432/db?sslmode=require",
  ]) {
    const cfg = itemsPoolConfig(dsn) as Record<string, unknown>;
    assert.ok(!("ssl" in cfg) || cfg.ssl === undefined, `${dsn}: ssl=${JSON.stringify(cfg.ssl)}`);
  }
  const d = readInChild({});
  assert.ok(!("ssl" in d.cfg) || d.cfg.ssl === "__undef__", `기본 설정에 ssl=${String(d.cfg.ssl)}`);
  assert.equal((itemsPool as unknown as { options: Record<string, unknown> }).options.ssl, undefined, "전역 풀 options.ssl");
});

// ── B ────────────────────────────────────────────────────────────────────────

const errWith = (message: string, code?: string): Error => Object.assign(new Error(message), code ? { code } : {});

test("B1 — connectionSuspect: 연결을 다시 쓰면 안 되는 오류만 true", () => {
  const yes: Array<[string, unknown]> = [
    ["Query read timeout", errWith("Query read timeout")],
    ["Connection terminated unexpectedly", errWith("Connection terminated unexpectedly")],
    ["Connection terminated due to connection timeout", errWith("Connection terminated due to connection timeout")],
    ["not queryable", errWith("Client has encountered a connection error and is not queryable")],
    ...["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH"]
      .map((c): [string, unknown] => [c, errWith(`socket ${c.toLowerCase()}`, c)]),
    ...["08000", "08003", "08006", "08001", "08004", "08P01"].map((c): [string, unknown] => [c, errWith("connection exception", c)]),
    ...["57P01", "57P02", "57P03"].map((c): [string, unknown] => [c, errWith("terminating connection", c)]),
  ];
  const no: Array<[string, unknown]> = [
    ["57014 문장 시간 초과", errWith("canceling statement due to statement timeout", "57014")],
    ["23505", errWith("duplicate key value violates unique constraint", "23505")],
    ["42601", errWith("syntax error at or near \"SELEC\"", "42601")],
    ["42P01", errWith("relation \"x\" does not exist", "42P01")],
    ["25006 읽기 전용 트랜잭션 안의 쓰기(멀쩡한 연결)", errWith("cannot execute INSERT in a read-only transaction", "25006")],
    ["null", null],
    ["undefined", undefined],
    ["문자열", "Connection terminated unexpectedly"],
    ["숫자", 8006],
  ];
  for (const [label, e] of yes) assert.equal(connectionSuspect(e), true, `true 여야: ${label}`);
  for (const [label, e] of no) assert.equal(connectionSuspect(e), false, `false 여야: ${label}`);
});

type Behavior = (sql: string) => Promise<unknown>;
function fakeClient(behavior: Behavior = async () => ({ rows: [] })) {
  const sent: string[] = [];
  const releases: unknown[][] = [];
  const client = Object.assign(new EventEmitter(), {
    query: (q: unknown) => {
      const sql = typeof q === "string" ? q : String((q as { text?: string })?.text ?? "");
      sent.push(sql);
      return behavior(sql);
    },
    release: (...args: unknown[]) => { releases.push(args); },
  });
  return { client: client as unknown as pg.PoolClient, emitter: client as EventEmitter, sent, releases };
}

const SUSPECT = (): Error => errWith("Connection terminated unexpectedly");
const SQL_ERR = (): Error => errWith("duplicate key value violates unique constraint", "23505");

async function runScript(t: pg.PoolClient, script: Array<"ok" | "suspect" | "sql">, errs: Error[]): Promise<void> {
  for (const step of script) {
    try { await t.query(`/*${step}*/ SELECT 1`); } catch (e) { errs.push(e as Error); }
  }
}
function scriptedBehavior(errs: { suspect: Error; sql: Error }): Behavior {
  return async (sql) => {
    if (sql.includes("/*suspect*/")) throw errs.suspect;
    if (sql.includes("/*sql*/")) throw errs.sql;
    return { rows: [{ x: 1 }] };
  };
}

test("B2 — 한 쿼리라도 연결 의심 오류로 실패했으면 인자 없는 release() 가 그 오류를 원래 release 로 넘긴다", async () => {
  const scripts: Array<Array<"ok" | "suspect" | "sql">> = [["suspect"], ["suspect", "ok"], ["ok", "sql", "suspect"], ["suspect", "sql"]];
  for (const script of scripts) {
    const suspect = SUSPECT(), sql = SQL_ERR();
    const f = fakeClient(scriptedBehavior({ suspect, sql }));
    const t = trackClient(f.client);
    const seen: Error[] = [];
    await runScript(t, script, seen);
    assert.ok(seen.includes(suspect), `${script.join(",")}: 의심 오류가 호출부로 전달돼야 한다`);
    t.release();
    assert.equal(f.releases.length, 1, `${script.join(",")}: release 는 한 번`);
    assert.equal(f.releases[0][0], suspect, `${script.join(",")}: release 인자=${String(f.releases[0][0])}`);
  }
});

test("B3 — SQL 오류만 겪었으면 release() 는 인자 없이(undefined) 원래 release 로 간다", async () => {
  const scripts: Array<Array<"ok" | "suspect" | "sql">> = [[], ["ok"], ["sql"], ["ok", "sql", "ok"]];
  for (const script of scripts) {
    const f = fakeClient(scriptedBehavior({ suspect: SUSPECT(), sql: SQL_ERR() }));
    const t = trackClient(f.client);
    await runScript(t, script, []);
    t.release();
    assert.equal(f.releases.length, 1, `[${script.join(",")}]: release 는 한 번`);
    assert.equal(f.releases[0][0], undefined, `[${script.join(",")}]: release 인자=${String(f.releases[0][0])}`);
  }
});

test("B4 — release(err) 로 직접 넘긴 오류는 그대로 간다", async () => {
  const scripts: Array<Array<"ok" | "suspect" | "sql">> = [[], ["sql"], ["suspect"]];
  for (const script of scripts) {
    const f = fakeClient(scriptedBehavior({ suspect: SUSPECT(), sql: SQL_ERR() }));
    const t = trackClient(f.client);
    await runScript(t, script, []);
    const mine = new Error("caller discards");
    t.release(mine);
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0][0], mine, `[${script.join(",")}]: 호출부 오류가 그대로 가야 한다`);
  }
});

test("B6 — 체크아웃 중 쿼리 사이에 온 연결 오류는 프로세스를 죽이지 않고, 반납 때 그 오류로 버린다", () => {
  const f = fakeClient();
  const t = trackClient(f.client);
  const dead = errWith("terminating connection due to administrator command", "57P01");
  assert.doesNotThrow(() => f.emitter.emit("error", dead), "리스너가 없으면 emit('error') 가 throw 한다");
  t.release();
  assert.equal(f.releases[0][0], dead);
  assert.equal(f.emitter.listenerCount("error"), 0, "반납 뒤에는 풀의 유휴 리스너만 남아야 한다");
});

test("B7 — 의심 오류를 겪은 뒤의 쿼리는 그 연결로 보내지 않고 즉시 그 오류로 실패한다", async () => {
  const suspect = SUSPECT();
  const f = fakeClient(scriptedBehavior({ suspect, sql: SQL_ERR() }));
  const t = trackClient(f.client);
  await assert.rejects(t.query("/*suspect*/ SELECT 1"));
  const sentBefore = f.sent.length;
  await assert.rejects(t.query("ROLLBACK"), (e) => e === suspect);
  assert.equal(f.sent.length, sentBefore, "막힌 연결에 문장을 더 보내면 응답 상한만큼 또 기다린다");
  t.query({ text: "SELECT 2", callback: () => undefined } as never);
  assert.equal(f.sent.length, sentBefore + 1, "콜백형 설정 객체는 거절을 받을 곳이 없으니 그대로 보낸다");
});

async function withFakeConnect<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  (itemsPool as unknown as { connect: unknown }).connect = async () => client;
  try { return await fn(); } finally { delete (itemsPool as unknown as { connect?: unknown }).connect; }
}

test("B5 — withTx: 성공·SQL 오류·연결 의심 오류·ROLLBACK 실패에서 보내는 문장과 반납 인자", async () => {
  // 성공
  {
    const f = fakeClient();
    const out = await withFakeConnect(f.client, () => withTx(async (c) => { await c.query("SELECT 1"); await c.query("SELECT 2"); return "done"; }));
    assert.equal(out, "done");
    assert.deepEqual(f.sent, ["BEGIN", "SELECT 1", "SELECT 2", "COMMIT"]);
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0][0], undefined, "성공은 인자 없이 반납");
  }
  // fn 이 SQL 오류로 던짐
  {
    const sql = SQL_ERR();
    const f = fakeClient(async (q) => { if (q === "INSERT x") throw sql; return { rows: [] }; });
    await assert.rejects(withFakeConnect(f.client, () => withTx(async (c) => { await c.query("INSERT x"); })), (e) => e === sql);
    assert.deepEqual(f.sent, ["BEGIN", "INSERT x", "ROLLBACK"]);
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0][0], undefined, "SQL 오류 뒤 연결은 재사용(인자 없이 반납)");
  }
  // fn 이 연결 의심 오류로 던짐 — 쿼리가 낸 것 / fn 이 직접 던진 것
  for (const via of ["query", "throw"] as const) {
    const suspect = errWith("Query read timeout");
    const f = fakeClient(async (q) => { if (q === "SELECT slow") throw suspect; return { rows: [] }; });
    await assert.rejects(
      withFakeConnect(f.client, () => withTx(async (c) => { if (via === "query") await c.query("SELECT slow"); else throw suspect; })),
      (e) => e === suspect,
    );
    assert.ok(!f.sent.includes("ROLLBACK"), `${via}: 깨진 연결에 ROLLBACK 을 보내면 안 된다 — ${f.sent.join(" · ")}`);
    assert.equal(f.sent[0], "BEGIN");
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0][0], suspect, `${via}: 그 오류로 반납해야 풀이 연결을 버린다`);
  }
  // ROLLBACK 자체가 실패
  {
    const sql = SQL_ERR();
    const rb = errWith("rollback failed");
    const f = fakeClient(async (q) => {
      if (q === "INSERT x") throw sql;
      if (q === "ROLLBACK") throw rb;
      return { rows: [] };
    });
    await assert.rejects(withFakeConnect(f.client, () => withTx(async (c) => { await c.query("INSERT x"); })), (e) => e === sql);
    assert.deepEqual(f.sent, ["BEGIN", "INSERT x", "ROLLBACK"]);
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0][0], rb, "상태 모르는 연결은 ROLLBACK 오류로 반납해 버린다");
  }
});

test("B8 — 추적 클라이언트에 바꿔 끼운 query 를 존중하고, 그 query 가 감싼 추적판으로 의심 오류 추적은 이어진다", async () => {
  const suspect = SUSPECT();
  const f = fakeClient(async (q) => { if (q === "SELECT slow") throw suspect; return { rows: [] }; });
  const t = trackClient(f.client);
  const inner = t.query;
  const seen: string[] = [];
  (t as unknown as { query: unknown }).query = (q: string) => { seen.push(q); return (inner as (s: string) => Promise<unknown>).call(t, q); };
  await t.query("SELECT 1");
  await assert.rejects(t.query("SELECT slow"), (e) => e === suspect);
  assert.deepEqual(seen, ["SELECT 1", "SELECT slow"], "바꿔 끼운 query 가 불려야 한다");
  assert.deepEqual(f.sent, ["SELECT 1", "SELECT slow"]);
  delete (t as unknown as { query?: unknown }).query;
  await assert.rejects(t.query("SELECT 2"), (e) => e === suspect, "지운 뒤에는 추적판으로 돌아가 의심 연결을 즉시 거절한다");
  assert.deepEqual(seen, ["SELECT 1", "SELECT slow"], "지운 뒤에는 spy 를 타지 않는다");
  assert.deepEqual(f.sent, ["SELECT 1", "SELECT slow"], "의심 연결로 보내지 않는다");
  t.release();
  assert.equal(f.releases[0][0], suspect, "감싼 경로로 겪은 의심 오류도 반납 때 넘어간다");
});

test("B9 — 감시 함수를 심기 전에 꺼낸 itemsPool.connect 는 그 감시 함수로 되돌아 들어가지 않는다(인자 있는 꼴 포함)", () => {
  // 닿지 않는 주소로 진짜 풀 경로를 탄다 — 재귀면 calls 가 늘고, 아니면 곧바로 연결 거부로 끝난다.
  const body = `const c = await import(${JSON.stringify(CLIENT_URL)});
    const pool = c.itemsPool; const connect = pool.connect; let calls = 0;
    pool.connect = function (...a) { if (++calls > 5) throw new Error("recursion"); return a.length ? connect.apply(pool, a) : connect.call(pool); };
    const promised = await pool.connect().then(() => "connected", (e) => String(e?.code ?? e?.message));
    const promisedCalls = calls; calls = 0;
    const viaCallback = await new Promise((res) => pool.connect((e) => res(String(e?.code ?? e?.message ?? "ok"))));
    process.stdout.write(JSON.stringify({ promised, promisedCalls, viaCallback, callbackCalls: calls }));
    await pool.end().catch(() => {}); process.exit(0);`;
  const env: Record<string, string | undefined> = { ...process.env, ITEMS_DATABASE_URL: "postgres://u:p@127.0.0.1:9/db" };
  delete env.LIVELY_TENANT_BINDING; delete env.LIVELY_TENANT_ID; // 바인딩이 켜진 경로는 다른 분기다(이 시험 밖)
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", body], { encoding: "utf8", timeout: 20_000, env: env as NodeJS.ProcessEnv });
  assert.equal(r.status, 0, `자식 실패\n${(r.stdout ?? "") + (r.stderr ?? "")}`.slice(0, 1200));
  const out = JSON.parse(r.stdout) as { promised: string; promisedCalls: number; viaCallback: string; callbackCalls: number };
  assert.equal(out.promisedCalls, 1, `프라미스 꼴이 감시 함수를 ${out.promisedCalls}번 탔다(${out.promised})`);
  assert.notEqual(out.promised, "recursion");
  assert.equal(out.callbackCalls, 1, `콜백 꼴이 감시 함수를 ${out.callbackCalls}번 탔다(${out.viaCallback})`);
  assert.notEqual(out.viaCallback, "recursion");
});
