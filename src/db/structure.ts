// 표 구조 한 번에 읽기 (#6921) — 자동 수집(connectors/database.ts)이 표마다 자료 한 건을 만들 때 쓴다.
//  catalog.ts 의 listTableNames · listColumnsMeta 는 화면과 db_schema 가 표 하나씩 묻는 길이고, 이쪽은 설명 · 기본키 · 외래키 · 어림 줄 수까지
//   표 전체를 몇 번의 조회로 읽는다(표가 수백 개여도 조회 수가 늘지 않는다). 줄의 값은 읽지 않는다.
//  무엇을 내보낼지(차단한 표 · 가린 칸)는 부르는 쪽이 정한다 — 여기는 받은 이름의 표만 읽는다.
import { getPool } from "./pool.js";
import { getMysqlPool } from "./mysql-engine.js";
import { getSourceConfig } from "./sources.js";

export interface StructureColumn { name: string; type: string; nullable: boolean; comment: string | null; values: string[] | null }
export interface StructureForeignKey { columns: string[]; table: string; refColumns: string[] }
export interface TableStructure {
  name: string;
  view: boolean;
  comment: string | null;
  /** 통계가 어림한 줄 수 — 뷰이거나 통계가 없으면 null. */
  rows: number | null;
  columns: StructureColumn[];
  primaryKey: string[];
  foreignKeys: StructureForeignKey[];
}

type Row = Record<string, unknown>;
type Ask = (sql: string, values: unknown[]) => Promise<Row[]>;
const text = (v: unknown): string | null => { const s = String(v ?? "").trim(); return s || null; };
const count = (v: unknown): number | null => { const n = Number(v); return v == null || !Number.isFinite(n) || n < 0 ? null : Math.round(n); };

/** enum('a','b') · set('a','b') 의 값 목록. 그 밖의 형이면 null. 값 안의 작은따옴표는 '' 로 온다. */
export function mysqlEnumValues(columnType: string): string[] | null {
  if (!/^(enum|set)\(/i.test(columnType)) return null;
  return [...columnType.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
}

function assemble(tables: Row[], columns: Row[], keys: Row[], fks: Row[]): TableStructure[] {
  const out = new Map<string, TableStructure>();
  for (const t of tables) {
    out.set(String(t.name), { name: String(t.name), view: !!Number(t.is_view), comment: text(t.comment), rows: Number(t.is_view) ? null : count(t.row_estimate), columns: [], primaryKey: [], foreignKeys: [] });
  }
  for (const c of columns) {
    out.get(String(c.table_name))?.columns.push({ name: String(c.name), type: String(c.type), nullable: !!Number(c.nullable), comment: text(c.comment), values: Array.isArray(c.enum_values) ? c.enum_values.map(String) : null });
  }
  for (const k of keys) out.get(String(k.table_name))?.primaryKey.push(String(k.name));
  const byName = new Map<string, StructureForeignKey>();
  for (const f of fks) {
    const id = `${String(f.table_name)}\u0000${String(f.constraint_name)}`;
    let fk = byName.get(id);
    if (!fk) {
      fk = { columns: [], table: String(f.ref_table), refColumns: [] };
      byName.set(id, fk);
      out.get(String(f.table_name))?.foreignKeys.push(fk);
    }
    fk.columns.push(String(f.name)); fk.refColumns.push(String(f.ref_column));
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

//  쪼갠 표(파티션)의 조각은 뺀다 — 부모 표와 구조가 같고 달마다 늘어난다.
async function readPg(ask: Ask, names: readonly string[]): Promise<TableStructure[]> {
  const scope = `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'`;
  const mine = `c.relkind IN ('r','p','v','f') AND NOT c.relispartition AND c.relname = ANY($1::text[])`;
  const tables = await ask(`SELECT c.relname AS name, (c.relkind = 'v')::int AS is_view, obj_description(c.oid, 'pg_class') AS comment, c.reltuples AS row_estimate ${scope} WHERE ${mine}`, [names]);
  const columns = await ask(
    `SELECT c.relname AS table_name, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, (NOT a.attnotnull)::int AS nullable, col_description(c.oid, a.attnum) AS comment,
            (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = a.atttypid) AS enum_values
       ${scope} JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped WHERE ${mine} ORDER BY c.relname, a.attnum`, [names]);
  const keys = await ask(
    `SELECT c.relname AS table_name, a.attname AS name ${scope} JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'p'
       CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY AS u(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.attnum
      WHERE ${mine} ORDER BY c.relname, u.ord`, [names]);
  const fks = await ask(
    `SELECT c.relname AS table_name, k.conname AS constraint_name, a.attname AS name, rc.relname AS ref_table, ra.attname AS ref_column
       ${scope} JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'f' JOIN pg_class rc ON rc.oid = k.confrelid
       CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS u(attnum, refnum, ord)
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.attnum JOIN pg_attribute ra ON ra.attrelid = rc.oid AND ra.attnum = u.refnum
      WHERE ${mine} ORDER BY c.relname, k.conname, u.ord`, [names]);
  return assemble(tables, columns, keys, fks);
}

//  information_schema 의 칸 이름은 MySQL 이 대문자로 줄 수 있어 별칭으로 고정한다(catalog.ts 와 같은 까닭). 뷰의 TABLE_COMMENT 는 «VIEW» 라 버린다.
async function readMysql(ask: Ask, names: readonly string[]): Promise<TableStructure[]> {
  const mine = `t.table_schema = DATABASE() AND t.table_name IN (?)`;
  const tables = await ask(
    `SELECT t.table_name AS name, (t.table_type LIKE '%VIEW%') AS is_view, IF(t.table_type LIKE '%VIEW%', NULL, t.table_comment) AS comment, t.table_rows AS row_estimate
       FROM information_schema.tables t WHERE ${mine}`, [names]);
  const columns = (await ask(
    `SELECT t.table_name AS table_name, t.column_name AS name, t.column_type AS type, (t.is_nullable = 'YES') AS nullable, t.column_comment AS comment
       FROM information_schema.columns t WHERE ${mine} ORDER BY t.table_name, t.ordinal_position`, [names]))
    .map((c) => { const values = mysqlEnumValues(String(c.type)); return values ? { ...c, type: String(c.type).slice(0, String(c.type).indexOf("(")), enum_values: values } : c; });
  const keyRows = await ask(
    `SELECT t.table_name AS table_name, t.constraint_name AS constraint_name, t.column_name AS name, t.referenced_table_schema AS ref_schema,
            t.referenced_table_name AS ref_table, t.referenced_column_name AS ref_column, DATABASE() AS here
       FROM information_schema.key_column_usage t WHERE ${mine} ORDER BY t.table_name, t.constraint_name, t.ordinal_position`, [names]);
  return assemble(tables, columns, keyRows.filter((k) => String(k.constraint_name) === "PRIMARY"),
    keyRows.filter((k) => k.ref_table != null && String(k.ref_schema).toLowerCase() === String(k.here).toLowerCase()));
}

/** 받은 이름의 표 · 뷰 구조. 그새 지워진 표는 빠진다. */
export async function readTableStructures(source: string, names: readonly string[]): Promise<TableStructure[]> {
  const cfg = getSourceConfig(source);
  if (!cfg) throw new Error(`알 수 없는 db source '${source}'`);
  if (!names.length) return [];
  if (cfg.driver === "mysql") {
    const pool = await getMysqlPool(source);
    return readMysql(async (sql, values) => (await pool.query(sql, values))[0] as Row[], names);
  }
  const client = await (await getPool(source)).connect();
  try { return await readPg(async (sql, values) => (await client.query(sql, values)).rows as Row[], names); }
  finally { client.release(); }
}
