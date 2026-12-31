// 기본 앱의 서버 코드를 불러와 등록하고, 코어가 앱을 부르는 자리(#6759). 게이트웨이에서 앱 코드를 불러오는 파일은 여기 하나다.
//  코어는 앱의 이름을 모른다: 사건을 알리고(emitToApps), 이름 붙은 것을 묻고(askApp), 정기 작업을 맡기고(appJob), 부팅 때 할 일을 시킨다(runAppBoot).
//  앱이 꺼져 있으면(org_app.enabled = false) 답이 «없음» 이고 부르는 쪽은 그대로 돈다. 설치 기록이 없는 앱은 켜진 것으로 본다 —
//   업데이트 직후에는 새 앱이 아직 깔리지 않은 워크스페이스가 있고, 그때 꺼진 것으로 보면 돌던 일이 멈춘다.
//  수집 자식 프로세스(connectors/run-sync)처럼 게이트웨이 부팅을 거치지 않는 자리도 있어, 부르는 함수마다 먼저 불러오기를 기다린다(한 번만 돈다).
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AppLog } from "../../public/sdk/lively-server.mjs";
import { itemsPool } from "../db/client.js";
import * as client from "../db/client.js";
import { providerDatabase } from "../db/data-client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { CronActionRun } from "../scheduler/registry.js";
import type {
  AppEvents, AppFunctions, BuiltinAppServer, BuiltinLively, CreateBuiltinServer, EventAnswer, EventPayload, FunctionInput, FunctionOutput,
} from "./builtin-contract.js";
import { builtinAppsRoot } from "./builtin-root.js";
import { optionalAtInstall, packageOf, productStopped } from "./product-packages.js";
import { standsAlone } from "./product-keys.js";
import { appOff } from "./providers/job.js";
import { optionalAppsStartDisabled } from "./install-defaults.js";
import { bootAppData } from "./app-data-boot.js";
import type { DataProgress } from "../db/app-data.js";

export interface LoadedServer { readonly id: string; readonly server: BuiltinAppServer }

//  앱 코드는 scripts/build-apps.mjs 가 dist/builtin-apps/<앱>/ 에 짓는다. `npm run dev`(tsx)는 지은 것 없이 원본을 바로 읽는다.
const FROM_SOURCE = import.meta.url.endsWith(".ts");
const BUILT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "builtin-apps");

/** 서버가 있는 기본 앱과 불러올 파일. 원본과 지은 파일 가운데 하나만 있으면 던진다 — 도구와 정기 작업이 조용히 빠진 채 뜨지 않게. */
function serverEntries(): Array<{ id: string; file: string }> {
  const root = builtinAppsRoot();
  if (!existsSync(root)) {
    if (!FROM_SOURCE && existsSync(BUILT_ROOT)) throw new Error(`기본 앱 폴더가 없습니다: ${root}`);
    return [];
  }
  return readdirSync(root).sort().flatMap((id) => {
    const source = path.join(root, id, "server", "index.ts");
    if (!existsSync(source)) return [];
    const file = FROM_SOURCE ? source : path.join(BUILT_ROOT, id, "server", "index.js");
    if (!existsSync(file)) throw new Error(`기본 앱 ${id} 의 서버 코드가 빌드되지 않았습니다: ${file}`);
    return [{ id, file }];
  });
}

/** 로그 모듈은 맨 위의 err 칸만 오류로 풀어 적는다. 다른 칸에 든 오류는 {} 로 남는다. */
function logFields(detail: unknown): Record<string, unknown> {
  if (detail instanceof Error) return { err: detail };
  const { err, ...rest } = (detail ?? {}) as { err?: unknown };
  return err instanceof Error ? { err, detail: rest } : { detail };
}
export function appLog(app: string): AppLog {
  const at = (level: "info" | "warn" | "error") => (message: string, detail?: unknown): void => { logger[level]({ app, ...logFields(detail) }, message); };
  return { info: at("info"), warn: at("warn"), error: at("error") };
}

/** 앱에 건네는 손잡이. 앱의 시험도 이것을 받아 쓴다. */
export async function livelyFor(app: string): Promise<BuiltinLively> {
  const { coreFeaturesFor } = await import("./core-features.js");   // 코어 기능이 다시 이 파일을 부르므로(사건 · 조회) 늦게 가져온다
  const owner = packageOf({ kind: "builtin", id: app })?.key ?? app;
  return {
    app, log: appLog(app), isOn: () => appIsOn(app),
    error: (status, message, body) => new HttpError(status, message, { body }),
    ...coreFeaturesFor(owner),
    ...providerDatabase(owner, client),
  };
}

/** 한 이름에 답하는 앱은 하나다(정기 작업 · 조회). 둘이면 어느 쪽이 불릴지 모르므로 던진다. */
export function assertNoOverlap(servers: readonly LoadedServer[]): void {
  const owner = new Map<string, string>();
  for (const { id, server } of servers) {
    for (const name of [...Object.keys(server.jobs ?? {}).map((k) => `정기 작업 ${k}`), ...Object.keys(server.functions ?? {}).map((k) => `조회 ${k}`)]) {
      const had = owner.get(name);
      if (had) throw new Error(`${name} 을(를) 두 앱이 맡았습니다: ${had}, ${id}`);
      owner.set(name, id);
    }
  }
}

async function load(): Promise<readonly LoadedServer[]> {
  const out: LoadedServer[] = [];
  for (const { id, file } of serverEntries()) {
    const create = ((await import(pathToFileURL(file).href)) as { default?: CreateBuiltinServer }).default;
    if (typeof create !== "function") throw new Error(`기본 앱 ${id} 의 server/index 가 앱 서버를 만드는 함수를 기본으로 내보내지 않았습니다`);
    out.push({ id, server: await create(await livelyFor(id)) });
  }
  assertNoOverlap(out);
  return out;
}

let loading: Promise<readonly LoadedServer[]> | null = null;
export function loadBuiltinServers(): Promise<readonly LoadedServer[]> { return (loading ??= load()); }
/** 시험이 앱을 꽂는다. null 이면 되돌린다. */
export function setBuiltinServersForTest(servers: readonly LoadedServer[] | null): void {
  if (servers) assertNoOverlap(servers);
  loading = servers ? Promise.resolve(servers) : null;
}

/** 지금 워크스페이스에서 이 앱이 켜져 있나. 부를 때마다 읽는다. 워크스페이스가 같은 id 로 직접 만든 앱은 이 앱이 아니다. */
export async function appIsOn(id: string): Promise<boolean> {
  const owner = packageOf({ kind: "builtin", id })?.key;
  const ids = owner && owner !== id && !standsAlone(id) ? [owner, id] : [id];
  // 꺼진 상위 앱의 하위 기능을 별도 식별자로 시작할 수 없다. 다른 웍스나 같은 키의 개인 앱 상태는 참조하지 않는다.
  const r = await itemsPool.query<{ id: string; source: unknown; enabled: boolean; status: string }>(
    `SELECT id, source, enabled, status FROM org_app WHERE id=ANY($1::text[]) AND source->>'kind'='builtin'
      AND tenant_id=${TENANT_DEFAULT_EXPR}`, [ids]);
  if (r.rows.some(productStopped)) return false;
  if (optionalAtInstall(id) && !r.rows.some(row => row.id === id)) return !await optionalAppsStartDisabled();
  return true;
}

/** 이 앱이 이 사건이나 조회를 지금 받나. */
const takes = async ({ id, server }: LoadedServer, name: keyof AppEvents | keyof AppFunctions): Promise<boolean> => !!server.whileOff?.includes(name) || appIsOn(id);

/** 사건을 알리고 켜진 앱들의 답을 모은다. 한 앱이 실패해도 나머지와 부른 쪽은 그대로 돈다(기록만 남긴다). */
export async function emitToApps<K extends keyof AppEvents>(name: K, payload: EventPayload<K>): Promise<Array<EventAnswer<K>>> {
  const answers: Array<EventAnswer<K>> = [];
  for (const app of await loadBuiltinServers()) {
    const { id, server } = app;
    const handle = server.events?.[name] as ((p: EventPayload<K>) => Promise<EventAnswer<K>>) | undefined;
    if (!handle || !(await takes(app, name))) continue;
    try { answers.push(await handle(payload)); }
    catch (err) { logger.warn({ err, app: id, event: name }, "앱이 사건을 처리하지 못했습니다"); }
  }
  return answers;
}

/** 이름 붙은 것을 앱에 묻는다. 답할 앱이 없거나 꺼져 있으면 null. 앱이 던진 오류는 그대로 던진다. */
export async function askApp<K extends keyof AppFunctions>(name: K, input: FunctionInput<K>): Promise<FunctionOutput<K> | null> {
  for (const app of await loadBuiltinServers()) {
    const handle = app.server.functions?.[name] as ((i: FunctionInput<K>) => Promise<FunctionOutput<K>>) | undefined;
    if (handle) return (await takes(app, name)) ? handle(input) : null;
  }
  return null;
}

const jobServer = async (kind: string) => (await loadBuiltinServers()).find(({ server }) => server.jobs?.[kind]);
/** 이 종류의 정기 작업을 맡은 앱. 코어가 직접 하는 일이면 null. */
export const jobServerId = async (kind: string): Promise<string | null> => (await jobServer(kind))?.id ?? null;

/** 정기 작업의 종류 하나를 앱에 맡긴다: `{ key: "distill_sources", …, run: appJob("distill_sources") }`. */
export const appJob = (kind: string): CronActionRun => async (params, job) => {
  const owner = await jobServer(kind);
  if (!owner) throw new Error(`정기 작업 ${kind} 을(를) 맡은 앱이 없습니다`);
  if (!(await appIsOn(owner.id))) return appOff(job, owner.id);
  return owner.server.jobs![kind]!(params, job);
};

/** 부팅 때 할 일. 앱을 끈 워크스페이스에서도 돈다 — 표가 없으면 다시 켤 때 깨진다. */
export async function runAppBoot(step: "schema" | "migrate", completed?: DataProgress): Promise<void> {
  await bootAppData(await loadBuiltinServers(), step, completed);
}
