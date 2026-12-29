// 데이터베이스 수집(#6921) — 등록한 DB 소스 하나의 구조를 자료로 만들고, 관리자가 고른 표와 저장한 조회만 줄까지 가져온다.
//  · 기본은 구조뿐이다: 표마다 한 건(설명 · 칸 · 기본키 · 관계 · 대략의 줄 수)과 소스 전체를 요약한 한 건.
//  · 줄은 언제나 db_query 와 같은 길(tools/db.runReadQuery — 표 정책 · 안전 SELECT · 읽기 전용 · 칸 가림 · 접근 기록)로만 읽는다.
//    부르는 신원은 그 소스에만 열린 `collector:<id>` 라 사람에게 준 원본 열람 허가가 섞이지 않는다.
//  · 모은 구조는 읽을거리일 뿐이다. 표 정책과 가림은 늘 실제 스키마로 집행하고 이 사본을 쓰지 않는다(#186).
//  · 자료는 그 소스를 조회할 수 있는 사람만 본다(org/collect/db-audience.ts).
//  · 사라진 표나 막힌 표의 자료는 내용을 비운다(v6/mirror/retire-sources.ts). 접속이나 목록 조회가 실패하면 비우지 않는다.
//  · 항목에 시각을 싣지 않는다. 커서가 생기지 않아 매번 전부 읽고, 실제로 달라진 것만 미러가 «바뀜» 으로 본다.
import { createHash } from "node:crypto";
import type { LivelyUser } from "../context.js";
import type { Connector, RawItem } from "./types.js";
import { boundCollector, resolveConnectorConfig } from "./config.js";
import { listTableNames } from "../db/catalog.js";
import { isSystemDeniedTable, type SourcePolicy } from "../db/firewall.js";
import { getMaskStyleMap, getSourcePolicy, refreshPolicy } from "../db/policy.js";
import { SELF_SOURCE } from "../db/self-source.js";
import { getSourceConfig, refreshSources } from "../db/sources.js";
import { readTableStructures, type TableStructure } from "../db/structure.js";
import { ee } from "../enterprise/registry.js";
import { alignDbSourceAudience } from "../org/collect/db-audience.js";
import { runReadQuery } from "../tools/db.js";
import { retiredSourceItems } from "../v6/mirror/retire-sources.js";

export const DATABASE_SYSTEM = "database";
export const MAX_TABLES = 500;
export const DEFAULT_ROW_LIMIT = 100;
export const MAX_ROW_LIMIT = 500;
const MAX_CELL = 200;
const MAX_BODY = 60_000;
const MAX_QUERIES = 20;

export interface SavedQuery { title: string; sql: string }
export interface DatabaseCollectConfig { source: string; tables: string[]; rowTables: string[]; queries: SavedQuery[]; rowLimit: number }

const words = (v: string | undefined): string[] => [...new Set(String(v ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

/** 저장한 조회 목록을 읽고 검사한다 — JSON 배열 [{title, sql}]. 제목이 자료의 이름표라 겹치면 안 된다. */
export function parseSavedQueries(raw: unknown): SavedQuery[] {
  if (raw == null || raw === "") return [];
  let list: unknown = raw;
  if (typeof raw === "string") {
    try { list = JSON.parse(raw); } catch { throw new Error('저장한 조회를 읽지 못했습니다. [{"title":"제목","sql":"SELECT …"}] 꼴이어야 합니다'); }
  }
  if (!Array.isArray(list)) throw new Error("저장한 조회는 목록이어야 합니다");
  if (list.length > MAX_QUERIES) throw new Error(`저장한 조회는 ${MAX_QUERIES}개까지입니다`);
  const seen = new Set<string>();
  return list.map((q) => {
    const title = String((q as SavedQuery)?.title ?? "").trim().slice(0, 120);
    const sql = String((q as SavedQuery)?.sql ?? "").trim();
    if (!title || !sql) throw new Error("저장한 조회마다 제목과 SELECT 문이 있어야 합니다");
    if (seen.has(title)) throw new Error(`저장한 조회의 제목이 겹칩니다: ${title}`);
    seen.add(title);
    return { title, sql };
  });
}

export function parseDatabaseConfig(raw: Record<string, string | undefined>): DatabaseCollectConfig {
  const limit = raw.row_limit ? Number(raw.row_limit) : DEFAULT_ROW_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROW_LIMIT) throw new Error(`줄 수 상한은 1에서 ${MAX_ROW_LIMIT} 사이여야 합니다`);
  return { source: String(raw.source ?? "").trim(), tables: words(raw.tables), rowTables: words(raw.row_tables), queries: parseSavedQueries(raw.queries), rowLimit: limit };
}

/** 이름이 목록의 무늬 가운데 하나와 맞나 — `*` 만 특별하고 대소문자는 가리지 않는다. */
export function matchesTable(name: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => new RegExp(`^${p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i").test(name));
}

/** 조회가 허용된 표인가 — db_query 가 쓰는 정책 그대로. */
export function tableAllowed(name: string, policy: Pick<SourcePolicy, "tableDefault" | "tableMode">): boolean {
  return !isSystemDeniedTable(name) && (policy.tableMode.get(name.toLowerCase()) ?? policy.tableDefault) === "allow";
}

/** 줄 수를 자릿수 구간으로 — 어림값이 조금 움직일 때마다 자료가 «바뀜» 이 되지 않게 한다. */
export function rowBand(rows: number | null): string {
  if (rows == null) return "알 수 없음";
  if (rows < 10) return "10줄 미만";
  const low = 10 ** Math.floor(Math.log10(rows));
  return `${low.toLocaleString("en-US")}줄 이상 ${(low * 10).toLocaleString("en-US")}줄 미만`;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const cell = (s: string): string => oneLine(s).replace(/\|/g, "\\|");
/** 이름을 그대로 쓰지 않는다 — 막힌 표의 이름이 자료의 좌표에 남지 않게. */
export const itemId = (kind: "table" | "rows" | "query", name: string): string => `${kind}:${createHash("sha256").update(name).digest("hex").slice(0, 32)}`;
export const SUMMARY_ID = "schema:_";

function capBody(body: string): string {
  return body.length <= MAX_BODY ? body : `${body.slice(0, body.lastIndexOf("\n", MAX_BODY))}\n\n(길어서 여기까지만 담았습니다)`;
}

function item(source: string, id: string, title: string, body: string, fields: Record<string, unknown>, audience: string[]): RawItem {
  return {
    type: "note",
    provenance: { category: "db", system: DATABASE_SYSTEM, instance: source, external_id: id },
    container_ref: source, container_name: source, title, body: capBody(body), fields: { db_source: source, ...fields }, audience,
  };
}

/** 표 한 개의 구조 — masked 는 이 표에서 가린 칸(소문자), allowed 는 이름을 적어도 되는 표(소문자). */
export function structureBody(source: string, t: TableStructure, masked: ReadonlySet<string>, allowed: ReadonlySet<string>): string {
  const refs = t.foreignKeys.filter((f) => allowed.has(f.table.toLowerCase()));
  const lines = [`데이터베이스 ${source}의 ${t.view ? "뷰" : "표"} ${t.name}`];
  if (t.comment) lines.push("", `설명: ${oneLine(t.comment)}`);
  if (!t.view) lines.push("", `줄 수(어림): ${rowBand(t.rows)}`);
  lines.push("", "| 칸 | 형 | 비울 수 있음 | 설명 |", "| --- | --- | --- | --- |");
  for (const c of t.columns) {
    const hidden = masked.has(c.name.toLowerCase());
    const notes = [t.primaryKey.includes(c.name) ? "기본키" : "", hidden ? "가린 칸" : "", c.comment ?? "", !hidden && c.values?.length ? `값: ${c.values.join(", ")}` : ""];
    lines.push(`| ${cell(c.name)} | ${cell(c.type)} | ${c.nullable ? "예" : "아니요"} | ${cell(notes.filter(Boolean).join(" · "))} |`);
  }
  if (refs.length) lines.push("", "관계", ...refs.map((f) => `- ${f.columns.join(", ")} → ${f.table}(${f.refColumns.join(", ")})`));
  return lines.join("\n");
}

export function summaryBody(source: string, tables: readonly TableStructure[], allowed: ReadonlySet<string>): string {
  const rel = tables.flatMap((t) => t.foreignKeys.filter((f) => allowed.has(f.table.toLowerCase())).map((f) => `- ${t.name}(${f.columns.join(", ")}) → ${f.table}(${f.refColumns.join(", ")})`));
  return [`데이터베이스 ${source}에서 조회할 수 있는 표와 뷰 ${tables.length}개`, "", "| 이름 | 종류 | 줄 수(어림) | 설명 |", "| --- | --- | --- | --- |",
    ...tables.map((t) => `| ${cell(t.name)} | ${t.view ? "뷰" : "표"} | ${t.view ? "-" : rowBand(t.rows)} | ${cell(t.comment ?? "")} |`),
    ...(rel.length ? ["", "표 사이의 관계", ...rel] : [])].join("\n");
}

const two = (n: number): string => String(n).padStart(2, "0");
const dateOnly = (d: Date): boolean => !(d.getHours() || d.getMinutes() || d.getSeconds() || d.getMilliseconds());
//  두 드라이버는 DATE 와 시간대 없는 시각을 이 프로세스 시간대의 Date 로 준다. UTC 로 적으면 날짜가 하루 밀린다.
function dateText(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  const day = `${String(d.getFullYear()).padStart(4, "0")}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return dateOnly(d) ? day : `${day} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function cellText(v: unknown): string {
  if (v == null) return "";
  const s = v instanceof Date ? dateText(v) : Buffer.isBuffer(v) ? `(이진 자료 ${v.length}바이트)` : typeof v === "object" ? JSON.stringify(v) : String(v);
  return cell(s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s);
}

/** 조회 결과를 표로 — 상한에서 잘렸으면 그렇게 적는다. EE 가 있으면 남은 개인정보 꼴도 한 번 더 지운다. */
export function rowsBody(intro: string, r: { columns: string[]; rows: unknown[][] }, limit: number, more: boolean): string {
  const timed = r.rows.some((row) => row.some((v) => v instanceof Date && !dateOnly(v)));
  const zone = timed ? ` 시간대가 있는 칸의 시각은 ${new Intl.DateTimeFormat().resolvedOptions().timeZone} 기준입니다.` : "";
  const text = [intro, "", (more ? `${r.rows.length}줄만 담았습니다(상한 ${limit}줄). 전체가 아닙니다.` : `모두 ${r.rows.length}줄입니다.`) + zone, "",
    `| ${r.columns.map(cell).join(" | ")} |`, `| ${r.columns.map(() => "---").join(" | ")} |`, ...r.rows.map((row) => `| ${row.map(cellText).join(" | ")} |`)].join("\n");
  const pii = ee().pii;
  return pii ? pii.scrubPii(text).text : text;
}

/** 표에서 줄을 읽는 SELECT — 상한보다 한 줄 더 읽어 잘렸는지 안다. 가린 기본키로는 정렬하지 않는다(정렬이 가린 값의 순서를 드러낸다). */
export function rowsSql(t: TableStructure, driver: "postgres" | "mysql", limit: number, masked: ReadonlySet<string>): string {
  const q = (n: string): string => (driver === "mysql" ? `\`${n.replace(/`/g, "``")}\`` : `"${n.replace(/"/g, '""')}"`);
  const order = t.primaryKey.length && !t.primaryKey.some((k) => masked.has(k.toLowerCase())) ? ` ORDER BY ${t.primaryKey.map((k) => `${q(k)} DESC`).join(", ")}` : "";
  return `SELECT * FROM ${q(t.name)}${order} LIMIT ${limit + 1}`;
}

/** 이 표의 가린 칸(소문자). */
function maskedOf(source: string): (table: string) => Set<string> {
  const keys = [...getMaskStyleMap(source).keys()];
  return (table) => new Set(keys.filter((k) => k.startsWith(`${table.toLowerCase()}.`)).map((k) => k.slice(table.length + 1)));
}

async function* collect(): AsyncIterable<RawItem> {
  const bound = boundCollector();
  if (bound?.presetKey !== DATABASE_SYSTEM) throw new Error("데이터베이스 수집은 수집기로만 실행합니다");
  //  지식으로 바로 넣는 길은 조회 대상 제한을 물려받지 못한다.
  if (bound.outputMode === "knowledge" || bound.outputMode === "both") throw new Error("데이터베이스 수집은 자료로만 저장할 수 있습니다. 수집기의 저장 방식을 기본값으로 바꿔 주세요");
  const cfg = parseDatabaseConfig(await resolveConnectorConfig(DATABASE_SYSTEM));
  await refreshSources(true);
  await refreshPolicy(true);
  const src = getSourceConfig(cfg.source);
  if (!cfg.source || cfg.source === SELF_SOURCE || !src) throw new Error(`수집할 데이터베이스가 등록돼 있지 않거나 꺼져 있습니다: ${cfg.source || "(이름 없음)"}`);
  const wantsRows = cfg.rowTables.length > 0 || cfg.queries.length > 0;
  if (wantsRows && src.rls) throw new Error("사람마다 보이는 줄이 다르게 설정된 데이터베이스라 줄은 가져올 수 없습니다. 줄을 가져올 표와 저장한 조회를 비워 주세요");

  const audience = await alignDbSourceAudience(cfg.source);
  const visible = await listTableNames(cfg.source);
  if (!visible.length) throw new Error("이 계정에 보이는 표가 없습니다. 데이터베이스 이름과 읽기 권한을 확인해 주세요");
  const policy = getSourcePolicy(cfg.source);
  const allowedNames = visible.filter((n) => tableAllowed(n, policy));
  const allowed = new Set(allowedNames.map((n) => n.toLowerCase()));
  const names = cfg.tables.length ? allowedNames.filter((n) => matchesTable(n, cfg.tables)) : allowedNames;
  if (names.length > MAX_TABLES) throw new Error(`모을 표가 ${names.length}개입니다. 한 번에 ${MAX_TABLES}개까지 모으니 모을 표를 적어 주세요`);

  const masked = maskedOf(cfg.source);
  const rowNames = allowedNames.filter((n) => matchesTable(n, cfg.rowTables));
  const all = await readTableStructures(cfg.source, [...new Set([...names, ...rowNames])]);
  const structures = all.filter((t) => names.includes(t.name));
  const seen: string[] = [];
  const emit = (id: string, title: string, body: string, fields: Record<string, unknown>): RawItem => { seen.push(id); return item(cfg.source, id, title, body, fields, audience); };

  if (structures.length) yield emit(SUMMARY_ID, `${cfg.source} 데이터베이스 구조`, summaryBody(cfg.source, structures, allowed), { db_item: "summary", tables: structures.map((t) => t.name) });
  for (const t of structures) {
    const refs = t.foreignKeys.map((f) => f.table).filter((n) => allowed.has(n.toLowerCase()));
    yield emit(itemId("table", t.name), `${t.name} ${t.view ? "뷰" : "표"} 구조 (${cfg.source})`, structureBody(cfg.source, t, masked(t.name), allowed),
      { db_item: "table", tables: [...new Set([t.name, ...refs])], row_estimate: t.rows });
  }

  //  줄 자료 하나가 실패해도 나머지는 가져온다. 실패한 것은 예전 자료를 그대로 두고, 실행은 끝에서 실패로 알린다.
  const user: LivelyUser = { userId: `collector:${bound.id}`, email: "", scopes: [`db:${cfg.source}`], projects: [] };
  const failed: string[] = [];
  const limit = Math.min(cfg.rowLimit, src.maxRows);
  const read = async (sql: string): Promise<{ columns: string[]; rows: unknown[][]; more: boolean }> => {
    const r = await runReadQuery(user, sql, cfg.source, "collector");
    return { columns: r.columns, rows: r.rows.slice(0, limit), more: r.truncated || r.rows.length > limit };
  };
  for (const t of all.filter((x) => rowNames.includes(x.name))) {
    const id = itemId("rows", t.name);
    try {
      const r = await read(rowsSql(t, src.driver, limit, masked(t.name)));
      yield emit(id, `${t.name} ${t.view ? "뷰" : "표"}의 줄 (${cfg.source})`, rowsBody(`데이터베이스 ${cfg.source}의 ${t.name}${t.comment ? ` — ${oneLine(t.comment)}` : ""}`, r, limit, r.more), { db_item: "rows", tables: [t.name] });
    } catch (e) { seen.push(id); failed.push(`${t.name}: ${(e as Error).message}`); }
  }
  for (const q of cfg.queries) {
    const id = itemId("query", q.title);
    try {
      const r = await read(q.sql);
      yield emit(id, `${q.title} (${cfg.source})`, rowsBody(`데이터베이스 ${cfg.source}에 저장한 조회: ${q.title}\n\n조회문: ${oneLine(q.sql)}`, r, limit, r.more), { db_item: "query" });
    } catch (e) { seen.push(id); failed.push(`${q.title}: ${(e as Error).message}`); }
  }

  yield* await retiredSourceItems(DATABASE_SYSTEM, cfg.source, { keep: seen });
  const missing = cfg.rowTables.filter((p) => !allowedNames.some((n) => matchesTable(n, [p])));
  if (missing.length) failed.push(`줄을 가져올 표가 없거나 조회가 막혀 있습니다: ${missing.join(", ")}`);
  if (!structures.length) throw new Error(cfg.tables.length ? "적어 둔 이름과 맞는 표가 없습니다" : "조회가 허용된 표가 없습니다. 표 정책에서 조회할 표를 허용해 주세요");
  if (failed.length) throw new Error(`구조는 가져왔지만 줄 자료 일부를 가져오지 못했습니다 — ${failed.join(" / ").slice(0, 1500)}`);
}

export const databaseConnector: Connector = { name: DATABASE_SYSTEM, backfill: () => collect() };
