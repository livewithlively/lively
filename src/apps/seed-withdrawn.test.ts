// 기본 앱에서 뺀 앱(#6805 · 「장표 수정」) — 새로 깔지 않고, 손댄 적이 없는 워크스페이스에서만 거둔다.
//  «손댄 적이 있나»(app-in-use.ts)가 실제 DB 에서 무엇을 세는지는 seed-withdrawn.pg-test.mjs 가 본다. 여기는 시더의 배선이다.
//  이게 틀리면: 고객이 쓰던 문서를 못 열게 되거나, 우리 워크스페이스가 고쳐 쓰는 앱이 배포 한 번에 사라지거나, 뺐다는 앱이 새 워크스페이스에 계속 깔린다.
//
//  사양 엣지 표
//   W1 깔려 있지 않음 — 깔지 않는다(skipped) · 거둘 것도 없다
//   W2 깔려 있고 손댄 적 없음 — 거둔다(retired) · 입구 이름은 retire
//   W3 깔려 있고 쓰고 있음 — 거두지 않는다 · 다른 기본 앱처럼 릴리스를 따라간다(updated)
//   W4 고쳐 쓰는 곳(overrides_builtin) — 다시 깔지 않는다 · 릴리스 판 번호는 계속 적는다
//   W5 같은 id 로 직접 깐 앱(builtin 아님) — 그대로
//   W6 쓰고 있는지 읽지 못함 — 거두지 않는다 · 시더는 던지지 않는다
//   W7 락을 기다리는 사이 쓰기 시작했거나(a) 고쳤음(b) — 거두지 않는다
//   W8 only(한 앱만 보는 호출) — 거두지 않는다
//   W9 배선 — 「장표 수정」이 목록에 있고 · 패키지 폴더는 남아 있고(아이콘 · 머리줄의 받침) · 은퇴 목록에는 없다
import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RETIRED_BUILTIN_APPS, WITHDRAWN_BUILTIN_APPS, seedBuiltinApps, withdrawCandidate, type SeedDeps } from "./seed.js";

const ID = "deck-edit";
const PLAIN = { kind: "builtin" };
const OVERRIDE = { kind: "builtin", overrides_builtin: true, builtin_id: ID };

/** source = 깔려 있는 앱의 출처(없으면 안 깔림 · 함수면 읽을 때마다의 답) · inUse = 부를 때마다 «쓰고 있나» 의 답. */
function fake(source: unknown, inUse: () => Promise<boolean>): SeedDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    builtinAppOn: async () => true,
    getApp: async (id) => {
      const src = typeof source === "function" ? (source as () => unknown)() : source;
      return id === ID && src !== undefined ? ({ id, source: src, content_hash: "old", status: "active" } as never) : null;
    },
    installLoadedApp: async (loaded) => { calls.push(`install:${loaded.manifest.id}`); return { id: loaded.manifest.id, created: loaded.manifest.id !== ID, components: 0 }; },
    setAppBuiltinVersion: async (id, version) => { if (id === ID) calls.push(`version:${version}`); },
    persistUiAssets: async () => { /* 여기서는 재지 않는다 */ },
    persistRuntimeAsset: async () => { /* 〃 */ },
    withAppInstallLock: async (_id, fn) => { calls.push("lock"); return fn(); },
    removeInstalledApp: async (app, _ctx, entry) => { calls.push(`remove:${app.id}:${entry}`); return { components: 0, snapshot: null, app_folder: { archived: null } }; },
    appInUse: async () => { calls.push("inUse"); return inUse(); },
  } as SeedDeps & { calls: string[] };
}
async function run(d: SeedDeps, opts: { only?: readonly string[] } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "seed-withdrawn-"));
  for (const id of [ID, "plain"]) {
    mkdirSync(path.join(root, id));
    writeFileSync(path.join(root, id, "lively-app.json"), JSON.stringify({ id, title: id, version: "1.0.0", permissions: { scopes: [], tools: [] } }));
  }
  try { return await seedBuiltinApps(root, d, opts); } finally { rmSync(root, { recursive: true, force: true }); }
}
const no = async (): Promise<boolean> => false, yes = async (): Promise<boolean> => true;

test("[W1] 깔려 있지 않으면 깔지 않는다 — 다른 기본 앱은 그대로 깐다", async () => {
  const d = fake(undefined, no), r = await run(d);
  assert.deepEqual(r, { seeded: ["plain"], skipped: [ID], updated: [], retired: [] });
  assert.deepEqual(d.calls, ["install:plain"]);
});

test("[W2] 손댄 적이 없으면 거둔다", async () => {
  const d = fake(PLAIN, no), r = await run(d);
  assert.deepEqual(r.retired, [ID]);
  assert.ok(d.calls.includes(`remove:${ID}:retire`), d.calls.join(" · "));
});

test("[W3] 쓰고 있으면 거두지 않고, 다른 기본 앱처럼 릴리스를 따라간다 — 낡은 판에 묶이지 않게", async () => {
  const d = fake(PLAIN, yes), r = await run(d);
  assert.deepEqual(r, { seeded: ["plain"], skipped: [], updated: [ID], retired: [] });
  assert.deepEqual(d.calls, [`install:${ID}`, "version:1.0.0", "install:plain", "inUse"]);
});

test("[W4] 고쳐 쓰는 워크스페이스의 앱은 다시 깔지도 거두지도 않는다 — 릴리스 판 번호는 계속 적는다", async () => {
  const d = fake(OVERRIDE, no), r = await run(d);
  assert.deepEqual(r, { seeded: ["plain"], skipped: [ID], updated: [], retired: [] });
  assert.deepEqual(d.calls, ["version:1.0.0", "install:plain"]);
});

test("[W5] 같은 id 로 직접 깐 앱은 그 워크스페이스의 것이다", async () => {
  for (const source of [{ kind: "inline" }, { kind: "git" }, { kind: "path" }, null]) {
    const d = fake(source, no);
    assert.deepEqual((await run(d)).retired, [], JSON.stringify(source));
    assert.deepEqual(d.calls, ["install:plain"], JSON.stringify(source));
  }
});

test("[W6] 쓰고 있는지 읽지 못하면 거두지 않는다 — 시더는 던지지 않는다", async () => {
  const d = fake(PLAIN, async () => { throw new Error("읽기 실패"); }), r = await run(d);
  assert.deepEqual(r.retired, []);
  assert.ok(!d.calls.some((c) => c.startsWith("remove")), d.calls.join(" · "));
});

test("[W7a] 락을 기다리는 사이 쓰기 시작했으면 거두지 않는다", async () => {
  let n = 0;
  const d = fake(PLAIN, async () => ++n > 1), r = await run(d);
  assert.deepEqual(r.retired, []);
  assert.deepEqual(d.calls.slice(-3), ["inUse", "lock", "inUse"]);
});

test("[W7b] 락을 기다리는 사이 고쳤으면 거두지 않는다", async () => {
  let locked = false;
  const d = fake(() => (locked ? OVERRIDE : PLAIN), no);
  d.withAppInstallLock = async (_id, fn) => { locked = true; return fn(); };
  assert.deepEqual((await run(d)).retired, []);
  assert.ok(!d.calls.some((c) => c.startsWith("remove")), d.calls.join(" · "));
});

test("[W8] 한 앱만 보는 호출에서는 거두지 않는다", async () => {
  const d = fake(PLAIN, no), r = await run(d, { only: ["plain"] });
  assert.deepEqual(r.retired, []);
  assert.deepEqual(d.calls, ["install:plain"]);
});

test("[W9] 「장표 수정」은 기본에서 뺀 앱이다 — 패키지는 받침으로 남고, 데이터를 보지 않는 은퇴 목록에는 넣지 않는다", () => {
  assert.deepEqual([...WITHDRAWN_BUILTIN_APPS], [ID]);
  assert.ok(existsSync(`apps/builtin/${ID}/lively-app.json`));
  assert.ok(!RETIRED_BUILTIN_APPS.includes(ID));
  assert.equal(withdrawCandidate("sources", { source: PLAIN }), false);
});
