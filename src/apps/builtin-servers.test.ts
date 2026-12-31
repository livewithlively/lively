// #6759 — 코어가 앱을 부르는 자리: 꺼진 앱 · 설치 기록이 없는 앱 · 실패한 앱 · 겹친 이름. DB 는 org_app.enabled 를 읽는 한 문장만 흉내 낸다.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import pino from "pino";
import { logger } from "../log.js";
import { itemsPool } from "../db/client.js";
import type { BuiltinAppServer } from "./builtin-contract.js";
import type { CronJob } from "../scheduler/registry.js";
import { appJob, appLog, askApp, assertNoOverlap, emitToApps, loadBuiltinServers, runAppBoot, setBuiltinServersForTest } from "./builtin-servers.js";

let installed: Record<string, boolean> = {};
let appStatus = "active";
(itemsPool as unknown as { query: unknown }).query = async (sql: string, [ids]: [string[]]) => {
  assert.match(sql, /SELECT id, source, enabled, status FROM org_app WHERE id=ANY\(\$1::text\[\]\)/);
  assert.match(sql, /source->>'kind'\s*=\s*'builtin'/);
  assert.match(sql, /tenant_id=/);
  return { rows: ids.filter(id => id in installed).map(id => ({ id, source: { kind: "builtin" }, enabled: installed[id], status: appStatus })) };
};
beforeEach(() => { installed = {}; appStatus = "active"; });

//  규약의 이름 표(AppEvents · AppFunctions)는 비어 있다 — 시험은 이름을 빌려 쓴다.
const emit = emitToApps as unknown as (name: string, payload: unknown) => Promise<unknown[]>;
const ask = askApp as unknown as (name: string, input: unknown) => Promise<unknown>;
const use = (apps: Record<string, unknown>): void => setBuiltinServersForTest(Object.entries(apps).map(([id, server]) => ({ id, server: server as BuiltinAppServer })));
const job = { id: "j", action: "sweep", interval_sec: 60 } as CronJob;

test("설치가 실패하거나 중단된 기본 앱을 실행하지 않는다", async () => {
  installed = { a: true };
  use({ a: { functions: { count: async () => 1 } } });
  for (const status of ["failed", "disabled", "installing"]) {
    appStatus = status;
    assert.equal(await ask("count", null), null);
  }
});

test("설치 기록이 없으면 켜진 것으로 본다. 끈 기록이 있을 때만 «없음» 이다", async () => {
  use({ a: { events: { "x.made": async (p: number) => p + 1 }, functions: { "x.count": async () => 3 }, jobs: { sweep: async () => ({ status: "ok", summary: 1 }) } } });
  for (const state of [{}, { a: true }]) {
    installed = state as Record<string, boolean>;
    assert.deepEqual(await emit("x.made", 1), [2]);
    assert.equal(await ask("x.count", null), 3);
    assert.equal((await appJob("sweep")({}, job)).status, "ok");
  }
  installed = { a: false };   // 같은 등록 그대로 — 켜짐은 부를 때마다 본다
  assert.deepEqual(await emit("x.made", 1), []);
  assert.equal(await ask("x.count", null), null);
  assert.deepEqual(await appJob("sweep")({}, job), { status: "skipped", summary: { reason: "앱이 꺼져 있습니다", app: "a" } });
  assert.equal((await appJob("sweep")({}, { ...job, run_once: true })).status, "deferred", "한 번만 도는 작업은 다시 켤 때까지 기다린다");
});

test("whileOff 에 적은 사건과 조회는 꺼진 앱도 받는다. 적지 않은 것과 정기 작업은 멈춘다", async () => {
  const on = async (): Promise<string> => "a";
  use({ a: { events: { ready: on, made: on }, functions: { rules: on, count: on }, jobs: { sweep: async () => ({ status: "ok", summary: 1 }) }, whileOff: ["ready", "rules"] } });
  installed = { a: false };
  assert.deepEqual([await emit("ready", 0), await emit("made", 0), await ask("rules", 0), await ask("count", 0)], [["a"], [], "a", null]);
  assert.equal((await appJob("sweep")({}, job)).status, "skipped");
});

test("사건: 한 앱이 실패해도 다른 앱의 답은 온다. 듣는 앱이 없으면 빈 답이다", async () => {
  use({ a: { events: { e: async () => { throw new Error("x"); } } }, b: { events: { e: async () => "b" } }, c: {} });
  assert.deepEqual(await emit("e", null), ["b"]);
  assert.deepEqual(await emit("nobody", null), []);
});

test("조회: 답할 앱이 없으면 null 이고, 앱의 오류는 부른 쪽이 받는다", async () => {
  use({ a: { functions: { f: async () => { throw new Error("깨짐"); } } } });
  assert.equal(await ask("nobody", null), null);
  await assert.rejects(ask("f", null), /깨짐/);
});

test("정기 작업: 처리기에 받은 값을 그대로 넘기고, 맡은 앱이 없으면 실패로 남는다", async () => {
  use({ a: { jobs: { sweep: async (...args: unknown[]) => ({ status: "ok", summary: args }) } } });
  assert.deepEqual((await appJob("sweep")({ n: 1 }, job)).summary, [{ n: 1 }, job]);
  await assert.rejects(appJob("gone")({}, job), /맡은 앱이 없습니다/);
});

test("같은 이름을 두 앱이 맡으면 뜰 때 멈춘다. 사건은 여럿이 들어도 된다", () => {
  const f = async (): Promise<never> => { throw new Error(); };
  const two = (server: unknown): void => assertNoOverlap([{ id: "a", server: server as BuiltinAppServer }, { id: "b", server: server as BuiltinAppServer }]);
  assert.throws(() => two({ jobs: { sweep: f } }), /정기 작업 sweep.*a, b/);
  assert.throws(() => two({ functions: { q: f } }), /조회 q/);
  two({ events: { e: f } });
});

test("부팅: 단계마다 있는 앱만 순서대로 부르고, 꺼진 앱의 표도 만든다. 실패하면 부팅이 안다", async () => {
  const ran: string[] = [];
  installed = { b: false };
  use({ a: { boot: { migrate: async () => { ran.push("a.migrate"); } } }, b: { boot: { schema: async () => { ran.push("b.schema"); }, migrate: async () => { ran.push("b.migrate"); } } } });
  await runAppBoot("schema");
  await runAppBoot("migrate");
  assert.deepEqual(ran, ["b.schema", "a.migrate", "b.migrate"]);
  use({ a: { boot: { schema: async () => { throw new Error("표를 못 만들었다"); } } } });
  await assert.rejects(runAppBoot("schema"), /표를 못 만들었다/);
});

test("실제 기본 앱의 서버 코드가 모두 불러와진다", async () => {
  setBuiltinServersForTest(null);
  await loadBuiltinServers();
});

test("앱이 넘긴 오류의 까닭이 기록에 남는다", () => {
  const out = (logger as unknown as Record<symbol, { write(line: string): unknown }>)[pino.symbols.streamSym as symbol]!, real = out.write;
  const lines: Array<{ app: string; err?: { message: string }; detail?: unknown }> = [];
  out.write = (line) => { lines.push(JSON.parse(line)); return true; };
  try {
    const log = appLog("notes");
    log.warn("실패", new Error("디스크가 찼다")); log.warn("실패", { err: new Error("끊김"), lane: 3 }); log.warn("참고", { lane: 3 }); log.warn("참고");
  } finally { out.write = real; }
  assert.deepEqual(lines.map((l) => [l.app, l.err?.message, l.detail]), [["notes", "디스크가 찼다", undefined], ["notes", "끊김", { lane: 3 }], ["notes", undefined, { lane: 3 }], ["notes", undefined, undefined]]);
});

test("제품과 내부 기능 중 어느 하나가 꺼져도 그 기능으로 다시 시작하지 않는다. 필수 앱에 남은 끔 기록은 막지 않는다", async () => {
  const states = [[false,true], [true,false], [true,true]];
  use({ passwords: { functions: { run: async () => "ok" } } });
  for (const [browser, passwords] of states) {
    installed = { browser, passwords };
    assert.equal(await ask("run",null), browser && passwords ? "ok" : null);
  }
  use({ distill: { functions: { run: async () => "ok" } } });
  for (const [brain, distill] of states) {
    installed = { "company-brain": brain, distill };
    assert.equal(await ask("run",null), distill ? "ok" : null);
  }
});
