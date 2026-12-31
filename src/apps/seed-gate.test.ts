// 시더 ↔ 워크스페이스 스위치에 묶인 빌트인 앱(#5827) — 꺼진 워크스페이스에는 깔지 않고, 켜는 자리에서는 그 앱만 깐다. 가짜 스토어로 한 바퀴 돌려 **배선**을 못박는다
//  (판정 함수만 재면 시더에서 그 호출을 지워도 초록이다 — seed-override.test.ts 와 같은 까닭).
//  이게 틀리면: 써 보지 않은 「에이전트」 앱이 모든 워크스페이스의 앱 목록에 깔리거나, 스위치를 켠 자리에서 관계없는 빌트인을 다시 깔고 은퇴한 앱을 지운다.
//  실제 스위치(DB) · 실제 패키지로 도는 것은 capabilities/record-switch.pg-test.mjs 의 W7 · W11 · W14 가 본다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   G1 스위치에 묶인 앱 + 꺼짐 — 설치하지 않는다 · 스토어를 읽지도 않는다 · skipped
//   G2 스위치에 묶인 앱 + 켜짐 — 설치한다 · seeded
//   G3 스위치 읽기가 던짐 — 그 앱은 건너뛰고(skipped) 다른 앱은 그대로 깐다 · 시더는 던지지 않는다
//   G4 스위치에 묶이지 않은 앱 — 스위치가 무엇이든 깐다(실제 판정 builtinAppOn 은 묶이지 않은 id 에 늘 참)
//   G5 only — 그 id 의 앱만 본다(다른 앱은 스토어도 안 읽는다) · 은퇴한 앱 회수를 하지 않는다
//   G6 only 가 없으면 종전대로 은퇴한 앱을 회수한다
//   G7 only 에 적힌 앱이 꺼져 있으면 only 여도 깔지 않는다
//   G8 실제 판정 — agile · passwords(#5918 암호 관리) 만 스위치에 묶여 있다(다른 실제 빌트인 id 는 묶이지 않았다). agent-record 는 세션 화면이 든 필수 앱이라 스위치와 상관없이 깐다(#6933)
import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { builtinAppOn, seedBuiltinApps, type SeedDeps } from "./seed.js";
import { builtinAppsRoot } from "./builtin-root.js";
import { AGENT_RECORD_APP_ID, AGILE_APP_ID } from "../v6/record/enabled.js";
import { VAULT_APP_ID } from "../vault/enabled.js";

/** 가짜 세계 — 무엇이 불렸나를 부작용으로 적는다. installed = 이미 깔려 있는 앱(id → source). */
function fake(on: (id: string) => Promise<boolean>, installed: Record<string, unknown> = {}): SeedDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    builtinAppOn: async (id) => { calls.push(`on:${id}`); return on(id); },
    getApp: async (id) => { calls.push(`getApp:${id}`); return id in installed ? ({ id, source: installed[id], content_hash: "old", status: "active" } as never) : null; },
    installLoadedApp: async (loaded) => { calls.push(`install:${loaded.manifest.id}`); return { id: loaded.manifest.id, created: true, components: 0 }; },
    setAppBuiltinVersion: async () => { /* 판 번호 기록 — 여기서는 재지 않는다 */ },
    persistUiAssets: async () => { calls.push("persistUi"); },
    persistRuntimeAsset: async () => { calls.push("persistRuntime"); },
    withAppInstallLock: async (_id, fn) => fn(),
    removeInstalledApp: async (app) => { calls.push(`remove:${(app as { id: string }).id}`); return { components: 0, snapshot: null, app_folder: { archived: null } }; },
    appInUse: async () => false,
  } as SeedDeps & { calls: string[] };
}

function fixtureRoot(ids: string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "seed-gate-"));
  for (const id of ids) {
    mkdirSync(path.join(root, id), { recursive: true });
    writeFileSync(path.join(root, id, "lively-app.json"), JSON.stringify({ id, title: id, version: "1.0.0", permissions: { scopes: [], tools: [] } }));
  }
  return root;
}
const withRoot = async (ids: string[], fn: (root: string) => Promise<void>): Promise<void> => {
  const root = fixtureRoot(ids);
  try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test("[G1] 스위치에 묶인 앱이 꺼져 있으면 설치하지 않는다 — 스토어도 읽지 않는다", () => withRoot(["gated", "plain"], async (root) => {
  const d = fake(async (id) => id !== "gated");
  const r = await seedBuiltinApps(root, d);
  assert.deepEqual(r.skipped, ["gated"]);
  assert.deepEqual(r.seeded, ["plain"]);
  assert.ok(!d.calls.includes("install:gated") && !d.calls.includes("getApp:gated"), d.calls.join(" · "));
  assert.ok(d.calls.includes("on:gated") && d.calls.includes("install:plain"), d.calls.join(" · "));
}));

test("[G2] 스위치에 묶인 앱이 켜져 있으면 설치한다", () => withRoot(["gated"], async (root) => {
  const d = fake(async () => true);
  const r = await seedBuiltinApps(root, d);
  assert.deepEqual(r.seeded, ["gated"]);
  assert.ok(d.calls.includes("install:gated"), d.calls.join(" · "));
}));

test("[G3] 스위치 읽기가 던지면 그 앱은 건너뛰고 다른 앱은 그대로 깐다 — 시더는 던지지 않는다", () => withRoot(["gated", "plain"], async (root) => {
  const d = fake(async (id) => { if (id === "gated") throw new Error("읽기 실패"); return true; });
  const r = await seedBuiltinApps(root, d);
  assert.deepEqual(r.skipped, ["gated"]);
  assert.deepEqual(r.seeded, ["plain"]);
  assert.ok(!d.calls.includes("install:gated"), d.calls.join(" · "));
}));

test("[G4] 스위치를 주지 않으면 실제 판정을 쓴다 — 묶이지 않은 id 는 DB 없이 깔린다", () => withRoot(["plain"], async (root) => {
  const d = fake(async () => false);
  delete (d as Partial<SeedDeps>).builtinAppOn;
  const r = await seedBuiltinApps(root, d);
  assert.deepEqual(r.seeded, ["plain"]);
}));

test("[G5] only — 그 id 의 앱만 보고 은퇴한 앱 회수를 하지 않는다", () => withRoot(["gated", "plain"], async (root) => {
  const d = fake(async () => true, { hello: { kind: "builtin" } });   // hello = 은퇴 목록의 앱이 깔려 있다
  const r = await seedBuiltinApps(root, d, { only: ["gated"] });
  assert.deepEqual(r, { seeded: ["gated"], skipped: [], updated: [], retired: [] });
  assert.deepEqual(d.calls.filter((c) => !c.startsWith("persist")), ["on:gated", "getApp:gated", "install:gated"]);
}));

test("[G6] only 가 없으면 종전대로 은퇴한 앱을 회수한다", () => withRoot(["plain"], async (root) => {
  const d = fake(async () => true, { hello: { kind: "builtin" } });
  const r = await seedBuiltinApps(root, d);
  assert.deepEqual(r.retired, ["hello"]);
  assert.ok(d.calls.includes("remove:hello"), d.calls.join(" · "));
}));

test("[G7] only 에 적힌 앱이 꺼져 있으면 only 여도 깔지 않는다", () => withRoot(["gated"], async (root) => {
  const d = fake(async () => false);
  const r = await seedBuiltinApps(root, d, { only: ["gated"] });
  assert.deepEqual(r, { seeded: [], skipped: ["gated"], updated: [], retired: [] });
  assert.ok(!d.calls.includes("install:gated"), d.calls.join(" · "));
}));

test("[G8] 실제 판정 — 스위치에 묶인 빌트인은 agile · passwords 둘이다(agent-record 를 비롯한 다른 실제 빌트인은 DB 없이 참)", async () => {
  const ids = readdirSync(builtinAppsRoot(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const gated = [AGILE_APP_ID, VAULT_APP_ID];   // agile(#5975)은 제 스위치가 따로 있다
  assert.ok([AGENT_RECORD_APP_ID, ...gated].every((g) => ids.includes(g)) && ids.length >= 10, ids.join(","));
  //  묶이지 않은 앱은 DB 를 읽지 않고 참이다 — 이 시험에는 DB 가 없으므로, 묶인 앱이 하나 더 생기면 여기서 연결 오류로 드러난다.
  for (const id of ids.filter((x) => !gated.includes(x))) assert.equal(await builtinAppOn(id), true, id);
});
