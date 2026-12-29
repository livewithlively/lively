// delivery ▸ db-collect — 데이터베이스 자동 수집 상태 · 켜기/끄기(관리자, #6921). 화면은 가져오기 ▸ 데이터베이스의 «자동 수집» 이다.
import { z } from "zod";
import type { Capability } from "../types.js";
import type { LivelyUser } from "../../context.js";
import { HttpError } from "../rest-util.js";
import { COLLECT_INTERVALS, normalizeInterval } from "../member-collect.js";
import { DATABASE_SYSTEM, MAX_ROW_LIMIT, parseDatabaseConfig, parseSavedQueries } from "../../connectors/database.js";
import { resetConnectorConfigCache } from "../../connectors/config.js";
import { assertSafeSelect } from "../../db/firewall.js";
import { getSourcePolicy, refreshPolicy } from "../../db/policy.js";
import { SELF_SOURCE } from "../../db/self-source.js";
import { getSourceConfig, refreshSources, type DbSource } from "../../db/sources.js";
import { announceCollectEnabled } from "../../org/collect/announce.js";
import { alignDbSourceAudience } from "../../org/collect/db-audience.js";
import { findDbCollector } from "../../org/collect/db-collect.js";
import { collectorStallNote, upsertCollector } from "../../org/store/collectors.js";
import { actorOf, restOnly, slug, str } from "./shared.js";

const DAY = 86_400;

async function stateOf(source: string): Promise<Record<string, unknown>> {
  const c = await findDbCollector(source);
  const cfg = parseDatabaseConfig(c?.config ?? {});
  return {
    source, enabled: !!c?.enabled, collector_id: c?.id ?? null, sync_interval_sec: c?.sync_interval_sec ?? DAY,
    tables: cfg.tables, row_tables: cfg.rowTables, row_limit: cfg.rowLimit, queries: cfg.queries,
    last_run: c?.last_run ?? null, stalled: c ? collectorStallNote(c) : null,
  };
}

async function requireSource(raw: unknown): Promise<{ name: string; cfg: DbSource }> {
  const name = slug(raw, "source");
  await refreshSources(true);
  const cfg = getSourceConfig(name);
  if (name === SELF_SOURCE) throw new HttpError(400, "라이블리 자체 데이터베이스는 수집하지 않습니다");
  if (!cfg) throw new HttpError(404, `등록돼 있지 않거나 꺼진 데이터베이스입니다: ${name}`);
  return { name, cfg };
}

const names = (v: unknown, what: string): string | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new HttpError(400, `${what} 는 목록이어야 합니다`);
  return [...new Set(v.map((x) => str(x, `${what}[]`, 200).trim()).filter(Boolean))].join(" ");
};

export const dbCollectCapabilities: Capability[] = [
  restOnly("org_db_source_collect", "데이터베이스 자동 수집 상태",
    "등록한 DB 소스의 자동 수집이 켜져 있는지, 얼마나 자주 모으는지, 줄까지 모으는 표와 저장한 조회가 무엇인지, 마지막 실행이 어땠는지 준다. 바꾸기는 org_db_source_collect_set.",
    [{ method: "GET", paths: ["/api/ui/org/db-source/collect"], parse: (req) => ({ source: req.query?.source == null ? undefined : String(req.query.source) }) }],
    async (input: Record<string, unknown>) => stateOf((await requireSource(input.source)).name),
    { source: z.string().describe("DB 소스 이름") }),
  restOnly("org_db_source_collect_set", "데이터베이스 자동 수집 켜기/끄기",
    "DB 소스의 자동 수집을 켜고 끄고 고친다(관리자). 기본은 **구조만** 모은다 — 조회가 허용된 표의 설명 · 칸 · 기본키 · 관계 · 대략의 줄 수. " +
    "줄은 row_tables 에 적은 표와 queries 에 저장한 조회만 row_limit 줄까지 가져오고, 표 정책과 칸 가림을 그대로 지난다. 줄을 모을 표는 사람에게 확인받고 적어라. " +
    "모은 자료는 그 데이터베이스를 조회할 수 있는 사람에게만 보인다 — 조회할 수 있는 사람이 없으면 켜지지 않는다(org_db_source_access_set 먼저). 끄면 새로 모으지 않고 모은 자료는 남는다.",
    [{ method: "POST", paths: ["/api/ui/org/db-source/collect"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const { name, cfg } = await requireSource(input.source);
      const actor = actorOf(user);
      const existing = await findDbCollector(name);
      const enabled = input.enabled === true;
      if (input.only_if_new === true && existing) return { ok: true, kept: true, enabled: existing.enabled, state: await stateOf(name) };
      let queries: string | undefined;
      if (input.queries !== undefined) {
        const list = parseSavedQueriesOr400(input.queries);
        await refreshPolicy(true);
        for (const q of list) {
          try { assertSafeSelect(q.sql, getSourcePolicy(name), cfg.driver === "mysql" ? { dialect: "mysql", schema: cfg.database } : undefined); }
          catch (e) { throw new HttpError(400, `저장한 조회 «${q.title}» 을 쓸 수 없습니다: ${(e as Error).message}`); }
        }
        queries = list.length ? JSON.stringify(list) : "";
      }
      const config: Record<string, string> = { source: name };
      const put = (k: string, v: string | undefined): void => { if (v !== undefined) config[k] = v; };
      put("tables", names(input.tables, "tables"));
      put("row_tables", names(input.row_tables, "row_tables"));
      put("row_limit", input.row_limit === undefined ? undefined : String(input.row_limit));
      put("queries", queries);
      let merged: ReturnType<typeof parseDatabaseConfig>;
      try { merged = parseDatabaseConfig({ ...(existing?.config ?? {}), ...config }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      if (cfg.rls && (merged.rowTables.length || merged.queries.length)) throw new HttpError(400, "사람마다 보이는 줄이 다르게 설정된 데이터베이스라 줄은 가져올 수 없습니다");
      const interval = input.sync_interval_sec === undefined ? undefined : normalizeInterval(input.sync_interval_sec);
      if (interval === null) throw new HttpError(400, `주기는 ${COLLECT_INTERVALS.join(" · ")} 가운데 하나입니다`);
      if (!enabled && !existing) return { ok: true, enabled: false, state: await stateOf(name) };
      if (enabled) { try { await alignDbSourceAudience(name); } catch (e) { return { ok: false, needs_access: true, message: (e as Error).message, state: await stateOf(name) }; } }
      await upsertCollector({
        id: existing?.id, preset_key: DATABASE_SYSTEM, instance_key: name, label: existing?.label ?? `데이터베이스 ${name}`, enabled, config,
        sync_interval_sec: interval ?? existing?.sync_interval_sec ?? DAY,
      }, actor, "db-source-collect");
      resetConnectorConfigCache();
      const distiller = enabled ? await announceCollectEnabled(DATABASE_SYSTEM, actor, "db-source-collect") : null;
      return { ok: true, enabled, distiller, state: await stateOf(name) };
    }, {
      source: z.string().describe("DB 소스 이름"),
      enabled: z.boolean().describe("true=켜기 · false=끄기(설정과 모은 자료는 남는다)"),
      only_if_new: z.boolean().optional().describe("처음 연결할 때만 켠다. 이미 수집 설정이 있으면 그대로 둔다"),
      tables: z.array(z.string()).optional().describe("구조를 모을 표(* 무늬 가능). 빈 목록이면 조회가 허용된 표 전부. 생략하면 지금 값 유지"),
      row_tables: z.array(z.string()).optional().describe("줄까지 가져올 표(* 무늬 가능). 빈 목록이면 줄을 가져오지 않는다. 생략하면 지금 값 유지"),
      queries: z.array(z.object({ title: z.string(), sql: z.string() })).optional().describe("저장한 조회 — 결과를 자료로 모은다. 전체 교체, 생략하면 지금 값 유지"),
      row_limit: z.number().int().min(1).max(MAX_ROW_LIMIT).optional().describe(`표나 조회마다 가져올 줄 수 상한(기본 100, 최대 ${MAX_ROW_LIMIT})`),
      sync_interval_sec: z.number().int().optional().describe(`주기(초): ${COLLECT_INTERVALS.join(" | ")}. 기본 하루`),
    }),
];

function parseSavedQueriesOr400(raw: unknown): ReturnType<typeof parseSavedQueries> {
  try { return parseSavedQueries(raw); } catch (e) { throw new HttpError(400, (e as Error).message); }
}
