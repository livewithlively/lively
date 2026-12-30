// #7029 · Node 22의 --test-reporter로 호출한다. 시험 이름과 원문·계정 정보는 출력하지 않는다.
import { relative, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export default async function* report(source) {
  const counts = new Map();
  const done = new Map();
  const row = file => JSON.stringify({ file, passed: done.get(file), tap: counts.get(file) ?? null }) + "\n";
  for await (const { type, data } of source) {
    if (!data.file) continue;
    const file = relative(process.cwd(), data.file).replaceAll("\\", "/");
    if (!/^dist\/[^/]+\.test\.js$/.test(file)) continue;
    if (type === "test:summary") {
      const { tests, passed: pass, failed: fail, cancelled, skipped, todo } = data.counts;
      counts.set(file, { tests, pass, fail, cancelled, skipped, todo });
    } else if (type === "test:complete" && data.nesting === 0 && resolve(data.name) === resolve(data.file)) {
      // 개별 항목의 완료와 구분한다. 파일 자체는 테스트 러너가 준 절대 경로와 이름이 같다.
      if (done.has(file)) throw Error("파일 완료 중복 " + file);
      done.set(file, data.details.passed);
    } else continue;
    // 병렬 시험의 완료와 집계는 순서가 정해져 있지 않다. 두 쪽을 모두 받아야 결과를 확정한다.
    if (done.has(file) && counts.has(file)) {
      yield row(file);
      done.delete(file);
      counts.delete(file);
    }
  }
  // 불러오지 못한 파일이나 파일 자체로 끝나는 시험은 집계가 없다.
  for (const file of done.keys()) yield row(file);
}

async function storage({ runStorageSnapshot, StorageSnapshotError }) {
  const done = new Set(), writes = [], measured = [];
  let first;
  const deps = {
    tenants: async () => ["shared", "missing", "removed", "regular"].map(slug =>
      ({ id: slug, slug, state: slug === "removed" ? "deleting" : "active" })),
    dbBytes: async ({ slug }) => slug === "shared" ? 0 : 100,
    knownFolderBytes: async () => new Map([["shared", 42]]),
    folderBytes: async ({ slug }) => { measured.push(slug); return 17; },
    persist: async ({ slug }, date, db, files) => {
      if (slug === "missing" && !first) throw new Error("write failed");
      writes.push({ slug, date, db, files });
    },
  };
  const now = Date.parse("2026-01-01T15:03:00Z");
  try { await runStorageSnapshot(deps, now, done); }
  catch (e) {
    if (!(e instanceof StorageSnapshotError)) throw e;
    first = e.result;
  }
  if (!first) throw new Error("저장 오류가 호출자에게 전달되지 않았습니다.");
  return { first, retry: await runStorageSnapshot(deps, now, done), writes, measured };
}

async function quota({ applyAppFolderQuotas }) {
  const quotaList = "| /demo/apps/docs | 1 GiB | 512 MiB | 50% |\n| /demo/apps/old | 2 GiB | 1 GiB | 50% |";
  const run = async (rows, maxActions, fail = false) => {
    const effects = [];
    const tenants = [
      { slug: "demo", listDirs: async () => ["docs", "news", "old", "news"],
        limits: async () => new Map([["docs", 1], ["news", 2], ["future", 3]]),
        report: async usage => { effects.push({ usage }); } },
      { slug: "legacy", limits: async () => null },
    ];
    const result = await applyAppFolderQuotas("mock", rows, tenants, async args => {
      effects.push({ args });
      if (fail && args[1] === "set") throw new Error("quota failed");
      return "";
    }, { maxActions, concurrency: 1 });
    return { result, effects };
  };
  return { noList: await run(null, 5), success: await run(quotaList, 5),
    deferred: await run(quotaList, 1), failed: await run(quotaList, 5, true) };
}

async function detach({ releaseAppsHolder }) {
  const run = async mode => {
    const calls = [];
    const result = await releaseAppsHolder("own", {
      holderRoot: "/fixture", host: {
        mountinfo: async () => {
          if (mode === "unknown") throw new Error("not available");
          return "1 2 3 / /fixture/own/docs\n1 2 3 / /fixture/other/notes";
        },
        umountLazy: async path => {
          calls.push(["detach", path]);
          if (mode === "busy") throw new Error("busy");
        },
      },
      holder: { exists: async () => mode !== "gone", list: async () => ["docs", ".gitignore"],
        rmdir: async path => { calls.push(["directory", path]); },
        unlinkFile: async path => { calls.push(["file", path]); } },
    });
    return { result, calls };
  };
  return { success: await run("ok"), unknown: await run("unknown"), busy: await run("busy"), gone: await run("gone") };
}

export async function controlEffects(controlRoot) {
  const load = name => import(pathToFileURL(resolve(controlRoot, "dist", name + ".js")).href);
  const { endOf } = await load("sessionend");
  const end = (panic = "", pids = "", memory = "") => endOf({ panic, pids, memory });
  return {
    storage: await storage(await load("meter")), quotas: await quota(await load("appfolderquota")),
    detach: await detach(await load("sessionapps")),
    ends: { regular: end(), memory: end("", "", "oom_kill 1"), processes: end("panic: stopped", "max 3", "oom_kill 1"),
      crash: end("panic: stopped") },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , root, out] = process.argv;
  if (!root || !out) throw new Error("제어 서버 사본 경로와 새 결과 경로가 필요합니다.");
  const effects = await controlEffects(root);
  writeFileSync(out, JSON.stringify(effects, null, 2) + "\n", { flag: "wx" });
}
