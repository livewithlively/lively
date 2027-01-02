import pkg from "node-sql-parser";

// node-sql-parser 는 CommonJS — ESM 에서는 default import 후 구조분해해야 한다.
const { Parser } = pkg;
const parser = new Parser();

// 방어선 1: 위험 키워드/함수 패턴 차단 (파서가 못 잡는 확장기능 포함)
const BLOCKED: RegExp[] = [
  /\bpg_read_file\b/i,
  /\bpg_ls_dir\b/i,
  /\blo_import\b/i,
  /\blo_export\b/i,
  /\bpg_sleep\b/i,
  /\bdblink\b/i,
  /\bcopy\b/i,
  /\bset\s+role\b/i,
  /\bset_config\b/i, // 게이트웨이가 주입한 RLS GUC(app.current_user 등) 덮어쓰기 방지
  /\bcurrent_setting\b/i,
  /\bcreate\b/i,
  /\balter\b/i,
  /\bdrop\b/i,
  /\bgrant\b/i,
  /\brevoke\b/i,
  /\binsert\b/i,
  /\bupdate\b/i,
  /\bdelete\b/i,
  /\btruncate\b/i,
];

// ── mysql dialect(#715) — MySQL(Aurora) 소스용 차단목록. pg 목록(BLOCKED)은 후방호환 위해 무변경. ──
//  파일 I/O(LOAD_FILE·INTO OUTFILE/DUMPFILE·LOAD DATA)·DoS(BENCHMARK·SLEEP·GET_LOCK)·세션변수(SET GLOBAL/
//  SESSION/@@ — 게이트웨이가 주입한 max_execution_time 무력화 방지)·프로시저/동적SQL(CALL·PREPARE·EXECUTE·
//  HANDLER)·복제/관리(KILL·MASTER_POS_WAIT) + 공통 DML/DDL. 정규식은 리터럴에도 매칭될 수 있으나 fail-closed(안전측).
const MYSQL_BLOCKED: RegExp[] = [
  /\bload_file\b/i,
  /\bload\s+data\b/i,
  /\binto\s+(outfile|dumpfile)\b/i,
  /\bbenchmark\b/i,
  /\bsleep\b/i,
  /\bget_lock\b/i,
  /\brelease_lock\b/i,
  /\bis_free_lock\b/i,
  /\bis_used_lock\b/i,
  /\bmaster_pos_wait\b/i,
  /\bwait_for_executed_gtid_set\b/i,
  /\bset\s+(global|session|persist|@@)/i, // 게이트웨이 주입 세션변수(max_execution_time) 덮어쓰기 방지
  /\bhandler\b/i,
  /\bprepare\b/i,
  /\bexecute\b/i,
  /\bcall\b/i,
  /\bkill\b/i,
  /\breplace\b/i, // REPLACE INTO(쓰기). 문자열함수 REPLACE() 도 걸리지만 fail-closed 수용
  /\block\s+tables\b/i,
  /\bcreate\b/i,
  /\balter\b/i,
  /\bdrop\b/i,
  /\bgrant\b/i,
  /\brevoke\b/i,
  /\binsert\b/i,
  /\bupdate\b/i,
  /\bdelete\b/i,
  /\btruncate\b/i,
];

// 방어선 2: AST 함수호출 차단목록. 정규식은 주석/스키마수식(pg_catalog.set_config)으로 우회 가능하므로,
// astify 결과를 walk 하여 CTE·서브쿼리까지 포함한 모든 function 노드를 검사한다 — RLS GUC 덮어쓰기/읽기와
// 파일·sleep 류를 SQL 한 줄로 무력화하지 못하게 하는 진짜 방어선.
const FORBIDDEN_FUNCTIONS = new Set([
  "set_config",
  "current_setting",
  "pg_read_file",
  "pg_ls_dir",
  "lo_import",
  "lo_export",
  "pg_sleep",
  "dblink",
  // SQL 문장이나 테이블 이름을 **인자(문자열)** 로 받아 실행하는 함수 — 그 안에서 읽는 테이블은 AST 에 테이블로 남지 않아
  //  테이블 게이트·마스킹 규칙이 닿지 않는다. 목록은 «아는 것» 일 뿐이다(확장이 더한 같은 부류는 못 막는다) —
  //  db_query 실행 역할의 권한이 마지막 선이다.
  "query_to_xml", "query_to_xmlschema", "query_to_xml_and_xmlschema",
  "cursor_to_xml", "cursor_to_xmlschema",
  "table_to_xml", "table_to_xmlschema", "table_to_xml_and_xmlschema",
  "schema_to_xml", "schema_to_xmlschema", "schema_to_xml_and_xmlschema",
  "database_to_xml", "database_to_xmlschema", "database_to_xml_and_xmlschema",
  "ts_stat", "ts_rewrite",
  "dblink_exec", "dblink_connect", "dblink_connect_u", "dblink_open", "dblink_fetch", "dblink_send_query", "dblink_get_result",
  // 서버 파일·대형 객체 읽기(pg_read_file 과 같은 부류)
  "pg_read_binary_file", "pg_stat_file", "pg_ls_logdir", "pg_ls_waldir", "pg_ls_tmpdir", "lo_get", "loread",
]);
// mysql AST 함수 차단(#715) — 주석 삽입(`SLEEP/**/(1)`) 등 정규식 우회 대비 2차 방어선.
const MYSQL_FORBIDDEN_FUNCTIONS = new Set([
  "load_file",
  "sleep",
  "benchmark",
  "get_lock",
  "release_lock",
  "is_free_lock",
  "is_used_lock",
  "master_pos_wait",
  "wait_for_executed_gtid_set",
]);

function assertNoForbiddenFunctions(ast: unknown, forbidden: Set<string> = FORBIDDEN_FUNCTIONS): void {
  const stack: unknown[] = [ast];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const el of node) stack.push(el);
      continue;
    }
    const n = node as Record<string, unknown>;
    if ((n.type === "function" || n.type === "aggr_func") && n.name !== null && typeof n.name === "object") {
      // node-sql-parser v5: name = { name: [{ value: 'set_config' }, ...] } — 스키마수식이면 여러 파트.
      const parts = (n.name as { name?: unknown }).name;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const v = (part as { value?: unknown } | null)?.value;
          if (typeof v === "string" && forbidden.has(v.toLowerCase())) {
            throw new Error(`Blocked function: ${v}`);
          }
        }
      }
    }
    for (const val of Object.values(n)) {
      if (val !== null && typeof val === "object") stack.push(val);
    }
  }
}

// 방어선 3(B18): db_query 가 민감 테이블을 읽지 못하게 한다.
//  db_query 는 게이트웨이 읽기풀(DATABASE_URL)을 쓰고 org-content 는 items 풀(ITEMS_DATABASE_URL)에 있어
//  배포에 따라 물리 분리될 수 있으나, 같은 DB/리플리카에 섞이는 배포에선 토큰 해시·감사·훅 소스코드·툴
//  정의가 자유 SELECT 로 새어나갈 수 있다 → 코드로 deny(배포 토폴로지와 무관한 방어). 운영 권장 보강:
//  db_query 리플리카에서 이 테이블들을 물리 제외 + 기동 시 자가검증 + RLS.
//  #604: admin 이 자기 items DB 를 직접 읽는 내장 self 소스(db/self-source.ts) 도입으로 items DB=콘텐츠+시크릿이
//   한 물리 DB 인 통합배포에서 자유 SELECT 노출면이 커졌다 → 시크릿/자격증명/세션/콜로그 테이블을 백스톱에 확대.
//   (self 소스는 default-deny allow-list 로도 막지만, 웹 table-policy 오작동에도 새지 않게 코드로 이중 차단.)
//   PII(person*/org_member)는 여기 넣지 않는다 — 고객이 등록한 제품 DB 에 동명 테이블이 있으면 정당한 조회를
//   막게 되므로. self 소스에서의 PII 차단은 allow-list(콘텐츠 미포함)로 처리한다.
const DENIED_TABLES = new Set([
  "brain_recovery", "project_recovery", // 앱별 복원 전용. 원문·과업 내용은 기존 접근 검사 뒤에만 되살린다.
  "auth_token", "org_content_audit", "org_hook", "org_tool", "org_harness_asset", "org_asset_pref", "org_mcp_server", "org_db_source",
  "member_credential", "web_session", "git_credential", "org_connector", "mcp_call_log",
  "db_access_log", "org_db_subject_key", // P5(#746) 감사 기록·감사 설정 — 조회는 전용 표면(db_audit_list)으로만
  "member_secret", // P1(#746) per-user 자격 vault(secret_enc) — git_credential 과 동급 시크릿 테이블(db_query 자유 SELECT·self 소스 정책우회 차단)
  "member_connect_pref", // #5999 구성원이 앱마다 끈 «내 계정으로 직접 사용»(tools_off) · «내 AI 계정으로 모으기»(ai_off) — 누가 무엇을 껐는지는 그 사람의 설정이다
  "member_channel_policy", // #1226 개인이 숨긴 대화 채널 — '누가 어떤 채널을 가렸는지'도 그 사람의 사생활(시크릿은 아니지만 열람 금지)
  "member_channel_meta",   // #1262 대화 종류 캐시 — '누가 어떤 대화(비공개 채널·DM)에 속해 있는지' 도 같은 급의 사생활
  "collect_unit",          // #4742 수집 단위 — 비공개 채널·DM·메일함의 이름·설명. 조회는 볼 수 있는 구성원 기준으로 거르는 collect_units 로만
  "collect_unit_member",   // #4742 볼 수 있는 구성원 — '누가 어떤 비공개 대화·메일함을 보는지' 는 member_channel_meta 와 같은 급의 사생활
  "collect_unit_reader",   // #5999 단위 × 수집기(인증) — '어느 구성원의 토큰이 어떤 비공개 그릇을 보나' 는 collect_unit_member 와 같은 급의 사생활
  "collect_run",           // #4213 T11 수집 실행 기록 — 계획(plan)에 구성원별로 읽은 단위 ref(비공개 채널·DM·메일함)가 남는다. 조회는 관리자 지표 표면으로만
  "collect_proof",         // #4213 T11 확인 대기 — '누가 어떤 비공개 대화에 들어가려 하나' 는 collect_unit_member 와 같은 급의 사생활
  "collect_link",          // #4744 수집한 글 속 앱 링크 — 비공개 채널·DM 글에 있던 주소가 남는다. 밖으로는 앱별 개수만(collect_units 의 link_suggestions)
  "vault_item", "vault_device", "vault_use", "vault_group", "vault_group_member", "vault_pair", "vault_mail", "vault_mail_gap", // #5918 암호 관리 — 잠근 로그인 값 · 기기 공개 열쇠 · 쓴 기록 · 공유 그룹(조회는 사람 화면 · vault_list 로만)
  "agent_run_policy", "agent_access_request", "agent_access_grant", "agent_personal_use", // #6666 누가 어떤 비공개 자료 · 계정을 에이전트에게 열려 했나 — 조회는 본인 · 책임자 · 관리자 화면(agent_access)으로만
  "agent_run_settings", "agent_work_trigger", "agent_event_queue", "agent_event_outbox", "agent_event_blocked", "session_entry", "session_run", "session_run_segment",
  "agent_memory_review", "knowledge_agent_memory", "agent_memory_leadership",
  "member_skill", "member_skill_device", // #7117 구성원이 직접 받은 스킬의 내용 · 본인만 보는 메모 · 컴퓨터 이름 — 조회는 본인 화면(me_skills)으로만
  "file_move",             // #4688 옛 경로 → 새 경로 — 잠긴 폴더·가려진 프로젝트 안의 파일 이름이 남는다. 읽기는 판정을 거치는 탐색기 «옛 링크 풀기» 로만
]);

// 게이트웨이 내부 테이블 절대 deny(B18) 여부 — 웹 정책과 무관하게 항상 차단(웹 UI·db_schema 가 정직하게 '시스템 차단'으로 표시하는 데 쓴다).
export function isSystemDeniedTable(name: string): boolean {
  return DENIED_TABLES.has(name.toLowerCase());
}

// ── 소스별 정책(#186) — 웹 관리 테이블 allow/deny + 컬럼 마스킹. src/db/policy.ts 가 조립해 넘긴다. ──
export interface SourcePolicy {
  tableDefault: "allow" | "deny"; // 정책행 없는 테이블의 기본자세
  tableMode: Map<string, "allow" | "deny">; // key: lower(table)
  maskedCols: Set<string>; // key: `${lower(table)}.${lower(col)}`
  maskedColNames: Set<string>; // lower(col) — 미수식 참조 보수적 매칭용
  hasMasks: boolean;
  ageCols?: Set<string>; // maskedCols 중 style=age(생년월일) — 월 첫날 기준 만나이 파생만 허용(ageDerivationRef)
}
// 게이트1 산출 — 게이트2(tools/db.ts) fail-closed 검증에 쓰는 '마스킹 출력 기대치'.
export interface QueryPlan {
  minMaskedOutputs: number; // 최상위 투영에 그대로 나온 마스킹 컬럼 수(하한)
  hasTopStarOverMaskedTable: boolean; // 최상위 * 가 마스킹 테이블을 덮는가
  tables?: string[]; // 참조 테이블 전수(lower, 조인/서브쿼리 포함) — db 접근 감사(P5, #746) 기록용. assertSafeSelect 가 채운다.
}
const EMPTY_PLAN: QueryPlan = { minMaskedOutputs: 0, hasTopStarOverMaskedTable: false };

// column_ref 노드에서 컬럼명 추출 — v5: column={expr:{value}} | "*" | (구버전) string.
function refColName(node: Record<string, unknown>): string | null {
  const c = node.column;
  if (c === "*") return "*";
  if (typeof c === "string") return c;
  if (c && typeof c === "object") {
    const e = (c as { expr?: { value?: unknown } }).expr;
    if (e && typeof e.value === "string") return e.value;
  }
  return null;
}
// column_ref 노드에서 테이블/별칭 추출 — table=null | "u" | {value:"u"}.
function refTableName(node: Record<string, unknown>): string | null {
  const t = node.table;
  if (t == null) return null;
  if (typeof t === "string") return t;
  if (typeof t === "object" && typeof (t as { value?: unknown }).value === "string") return (t as { value: string }).value;
  return null;
}
// ── age 스타일 — 생년월일 컬럼에 허용하는 유일한 파생:
//    TIMESTAMPDIFF(YEAR, DATE_FORMAT(<컬럼>, '%Y-%m-01'), <월 첫날 기준일>)
//  결과가 만나이 정수뿐이라 어디에 써도(투영·조건·정렬) 드러나는 정보가 같다. 양쪽을 월 첫날로 묶는 이유:
//  기준일을 하루씩 바꿔 가며 조회하면 나이가 바뀌는 날 = 생일이 드러난다. 기준일만 묶으면 «1일생인가» 1비트가 남아
//  생일 쪽도 묶는다 — 드러나는 건 출생 연·월까지다. 결과 마스킹(EE mask.ts ageAtMonthStart)과 같은 산식이다.
//  월 첫날로 인정하는 꼴은 'YYYY-MM-01' 리터럴과 DATE_FORMAT(<식>, '%Y-%m-01'|'%Y-01-01') 뿐이다 — 값이 늘 1일이라
//  기준일 쪽 <식> 이 무엇이든 안전하다(<식> 안의 마스킹 컬럼은 일반 규칙으로 따로 막힌다).
//  함수 이름은 수식 없는 것만 본다 — `s.timestampdiff(...)` 는 MySQL 에서 같은 이름의 저장 함수 호출이다.
//  단위가 origin 노드(YEAR 키워드)로 오는 건 mysql 파서뿐이다 — pg 에는 TIMESTAMPDIFF 가 없어 그대로 막힌다.
const MONTH_START_LITERAL = /^\d{4}-\d{2}-01$/;
const MONTH_START_FORMAT = /^%Y-(%m|0[1-9]|1[0-2])-01$/;
function fnName(node: Record<string, unknown>): string | null {
  if (node.type !== "function" || node.name === null || typeof node.name !== "object") return null;
  const { name: parts, schema } = node.name as { name?: unknown; schema?: unknown };
  if (schema != null || !Array.isArray(parts) || parts.length !== 1) return null;
  const v = (parts[0] as { value?: unknown } | null)?.value;
  return typeof v === "string" ? v.toLowerCase() : null;
}
function fnArgs(node: Record<string, unknown>): Record<string, unknown>[] {
  const a = (node.args as { value?: unknown } | null)?.value;
  return Array.isArray(a) ? (a as Record<string, unknown>[]) : [];
}
function isStringLit(node: Record<string, unknown> | undefined, re: RegExp): boolean {
  return !!node && (node.type === "single_quote_string" || node.type === "double_quote_string" || node.type === "string")
    && typeof node.value === "string" && re.test(node.value);
}
// DATE_FORMAT(<식>, '%Y-%m-01'|'%Y-01-01') 이면 <식> 노드를, 아니면 null.
function monthFloorInner(node: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!node || fnName(node) !== "date_format") return null;
  const args = fnArgs(node);
  return args.length === 2 && isStringLit(args[1], MONTH_START_FORMAT) ? args[0] : null;
}
function isMonthStart(node: Record<string, unknown> | undefined): boolean {
  return isStringLit(node, MONTH_START_LITERAL) || monthFloorInner(node) !== null;
}
// 만나이 파생이면 그 생년월일 column_ref 노드를, 아니면 null.
function ageDerivationRef(node: Record<string, unknown>): Record<string, unknown> | null {
  if (fnName(node) !== "timestampdiff") return null;
  const args = fnArgs(node);
  if (args.length !== 3) return null;
  const unit = args[0];
  if (unit?.type !== "origin" || typeof unit.value !== "string" || unit.value.toUpperCase() !== "YEAR") return null;
  const birth = monthFloorInner(args[1]);
  if (birth?.type !== "column_ref" || !isMonthStart(args[2])) return null;
  return birth;
}
function collectAgeDerivationRefs(root: unknown): Set<unknown> {
  const out = new Set<unknown>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) { for (const el of node) stack.push(el); continue; }
    const n = node as Record<string, unknown>;
    const ref = ageDerivationRef(n);
    if (ref) out.add(ref);
    for (const v of Object.values(n)) if (v !== null && typeof v === "object") stack.push(v);
  }
  return out;
}

// ── FROM 항목의 모양 ──
//  파서(node-sql-parser 5.4)가 FROM 자리에 주는 모양은 아래가 전부다. 테이블 수집·별칭 바인딩·CTE 판정이 저마다
//  «FROM 의 직계 table» 만 보면 괄호로 묶은 조인 안의 테이블이 통째로 빠지므로 모양 해석을 한 곳에 둔다.
//   table   { db, table, as, … }                              실제 테이블(또는 CTE 이름)
//   derived { expr: { ast, … }, as }                          파생 테이블(서브쿼리) — 안쪽은 자기 범위에서 따로 판정된다
//   group   pg    { expr: { type: "tables", expr: [항목…] }, as }
//           mysql { expr: [항목…], joins: [항목…] }             괄호로 묶은 조인 — 안쪽 항목도 같은 범위의 FROM 항목이다.
//                 mysql 은 FROM 이 괄호 조인으로 시작하면 from 자체를 이 객체로 주고, 뒤따르는 조인을 joins 에 싣는다.
//   opaque  함수형({ type: "expr", expr: { type: "function" | "tablefunc" } }) · VALUES · dual
//           테이블을 직접 가리키지 않는다(인자·값 안의 서브쿼리는 일반 순회가 훑는다).
//  그 밖의 모양은 무엇을 읽는지 알 수 없으므로 assertKnownFromShapes 가 거부한다(fail-closed).
type FromShape =
  | { kind: "table"; table: string }
  | { kind: "derived" }
  | { kind: "group"; items: unknown[] }
  | { kind: "opaque" };
function fromShape(item: unknown): FromShape | null {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
  const f = item as Record<string, unknown>;
  if (typeof f.table === "string") return { kind: "table", table: f.table };
  if (f.type === "dual") return { kind: "opaque" };
  const e = f.expr;
  if (Array.isArray(e)) {
    if (f.joins !== undefined && f.joins !== null && !Array.isArray(f.joins)) return null;
    return { kind: "group", items: [...e, ...(Array.isArray(f.joins) ? f.joins : [])] };
  }
  if (e === null || typeof e !== "object") return null;
  const eo = e as Record<string, unknown>;
  if (eo.ast !== null && typeof eo.ast === "object") return { kind: "derived" };
  if (eo.type === "tables" && Array.isArray(eo.expr)) return { kind: "group", items: eo.expr };
  if (eo.type === "values") return { kind: "opaque" };
  if (f.type === "expr" && (eo.type === "function" || eo.type === "tablefunc")) return { kind: "opaque" };
  return null;
}
// SELECT 노드의 from → 항목 목록(FROM 없음 = 빈 목록, mysql 의 «괄호 조인으로 시작하는 FROM» = 그 래퍼 하나).
function fromItemsOf(from: unknown): unknown[] {
  if (from === null || from === undefined) return [];
  return Array.isArray(from) ? from : [from];
}
// 한 SELECT 의 FROM 이 그 범위에 들이는 항목 전부 — 괄호 조인은 래퍼와 안쪽 항목을 함께 낸다(파생 테이블 안쪽은 다른 범위).
function scopeFromItems(from: unknown): Array<{ item: Record<string, unknown>; shape: FromShape | null }> {
  const out: Array<{ item: Record<string, unknown>; shape: FromShape | null }> = [];
  const visit = (it: unknown): void => {
    if (it === null || typeof it !== "object" || Array.isArray(it)) return;
    const shape = fromShape(it);
    out.push({ item: it as Record<string, unknown>, shape });
    if (shape?.kind === "group") for (const child of shape.items) visit(child);
  };
  for (const it of fromItemsOf(from)) visit(it);
  return out;
}
// function 노드의 이름 파트(스키마 수식이면 여러 개) — v5: name = { name: [{ value }, …] }.
function functionNameParts(node: unknown): string[] {
  const parts = (node as { name?: { name?: unknown } } | null)?.name?.name;
  if (!Array.isArray(parts)) return [];
  return parts.map((p) => (p as { value?: unknown } | null)?.value).filter((v): v is string => typeof v === "string");
}
// pg 는 `FROM ONLY t` · `FROM ONLY (t)` 로 t 를 읽는데, 파서는 ONLY 를 테이블 이름(t 는 별칭)이나 함수 호출로 읽는다 —
//  실제로 읽는 테이블이 AST 에 테이블로 남지 않는다. ONLY 는 pg 예약어라 인용하지 않은 테이블·함수 이름일 수 없다.
function readsAsOnly(item: unknown, shape: FromShape): boolean {
  if (shape.kind === "table") return shape.table.toLowerCase() === "only";
  if (shape.kind !== "opaque") return false;
  return functionNameParts((item as { expr?: unknown }).expr).some((p) => p.toLowerCase() === "only");
}
/**
 * FROM 항목의 구조 검사(순수) — 모든 SELECT 의 FROM 항목이 위의 아는 모양인지 본다. 모르는 모양은 그 안에서 어떤 테이블을
 *  읽는지 알 수 없어 테이블 게이트도 마스킹 규칙도 걸 수 없으므로 거부한다. 정책 유무와 무관하다(시스템 차단 테이블도 같은 길).
 */
export function assertKnownFromShapes(root: unknown, dialect: SqlDialect): void {
  const check = (item: unknown): void => {
    const shape = fromShape(item);
    if (shape === null) throw new Error("Blocked: 해석할 수 없는 FROM 항목입니다 — 테이블·서브쿼리·조인으로 풀어 쓰세요");
    if (dialect === "postgresql" && readsAsOnly(item, shape)) throw new Error("Blocked: FROM ONLY 는 쓸 수 없습니다 — ONLY 를 빼고 테이블 이름만 쓰세요");
    if (shape.kind === "group") for (const child of shape.items) check(child);
  };
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const el of node) stack.push(el);
      continue;
    }
    const n = node as Record<string, unknown>;
    for (const item of fromItemsOf(n.from)) check(item);
    for (const val of Object.values(n)) {
      if (val !== null && typeof val === "object") stack.push(val);
    }
  }
}

// 별칭 바인딩 — 수식 이름(lower) → 그 이름이 가리킬 수 있는 실제 테이블들(lower). 파생 테이블(FROM 서브쿼리)
//  별칭은 빈 집합이다(그 컬럼은 안쪽 SELECT 의 출력이고, 안쪽의 원본 참조는 그 자리에서 따로 판정된다).
//  UNRESOLVED 가 든 집합은 «이 이름이 무엇의 컬럼을 가리키는지 알 수 없다» 는 뜻이다(함수형 FROM·VALUES 의 별칭) —
//  빈 집합(해석된 파생 테이블)과 달리 컬럼 이름으로 보수 판정해야 한다. NUL 은 테이블 이름에 올 수 없어 겹치지 않는다.
type AliasBindings = Map<string, Set<string>>;
const UNRESOLVED = "\u0000";
interface ScopedRef { ref: Record<string, unknown>; scope: AliasBindings }
interface ScopedRefScan { refs: ScopedRef[]; usingCols: string[]; naturalJoin: boolean; columnAliasList: boolean; rootScope: AliasBindings | null }

// 별칭 문자열에서 이름만 — pg 파서는 컬럼 별칭 목록을 별칭에 붙여 "a(x, y)" 로 준다.
function aliasName(as: string): string {
  return as.split("(")[0].trim();
}
// 반환값 = 실제 테이블에 FROM 컬럼 별칭 목록(`t AS a(x, y)`)이 붙어 있는가. pg 파서는 이걸 별칭 문자열 "a(x, y)" 로
//  주므로 별칭도 컬럼 이름 바뀜도 해석할 수 없다. 파생 테이블·VALUES 의 `v(a, b)` 는 안쪽 SELECT 가 따로 판정돼 해당 없다.
//  괄호 조인 안의 항목도 같은 범위에 묶는다 — 안쪽에서만 정의된 별칭이 바깥 범위의 동명 별칭으로 해석되지 않게.
function bindFrom(from: unknown, into: AliasBindings): boolean {
  let columnAliasList = false;
  const bind = (name: string, real: string | null): void => {
    const key = name.toLowerCase();
    const set = into.get(key) ?? new Set<string>();
    if (real) set.add(real);
    into.set(key, set);
  };
  for (const { item, shape } of scopeFromItems(from)) {
    const alias = typeof item.as === "string" && item.as ? item.as : null;
    if (shape?.kind === "table") {
      const rt = shape.table.toLowerCase();
      bind(rt, rt);
      if (alias?.includes("(")) columnAliasList = true;
      else if (alias) bind(alias, rt);
    } else if (shape?.kind === "derived") {
      if (alias) bind(alias, null);
    } else if (shape?.kind === "group") {
      // 괄호 조인에 붙인 별칭(pg `(a JOIN b) AS j`)은 안쪽 테이블들의 컬럼을 가리킨다. 테이블이 아닌 항목이 섞여 있으면
      //  그 컬럼의 출처는 알 수 없다.
      if (!alias) continue;
      const inner = scopeFromItems(shape.items);
      const tables = inner.flatMap((x) => (x.shape?.kind === "table" ? [x.shape.table.toLowerCase()] : []));
      if (alias.includes("(") && tables.length > 0) columnAliasList = true;
      bind(aliasName(alias), null);
      for (const t of tables) bind(aliasName(alias), t);
      if (inner.some((x) => x.shape?.kind !== "table" && x.shape?.kind !== "derived" && x.shape?.kind !== "group")) bind(aliasName(alias), UNRESOLVED);
    } else {
      // 함수형 FROM·VALUES — tablefunc 는 별칭을 expr.as(함수 꼴)로 준다.
      const name = alias ? aliasName(alias) : functionNameParts((item.expr as { as?: unknown } | null | undefined)?.as)[0];
      if (name) bind(name, UNRESOLVED);
    }
  }
  return columnAliasList;
}

// AST 하위 전 column_ref 를 **그 참조에서 보이는 별칭 바인딩**과 함께 수집(CTE·서브쿼리·표현식·set-op 전수, 노드 아이덴티티 보존).
//  바인딩은 자기 SELECT 와 감싸는 SELECT 들의 FROM 을 **합친** 것이다 — SQL 의 '가장 안쪽 우선' 해석보다 넓게 잡아서,
//  범위 모델이 DB 와 어긋나도(LATERAL·UNION 형제 분기·파생 테이블의 바깥 참조) 마스킹 테이블 후보를 놓치지 않는다.
//  넓게 잡은 대가는 같은 별칭을 다른 테이블에 겹쳐 쓴 드문 쿼리의 과잉 차단뿐이다(fail-closed).
function collectScopedRefs(root: unknown): ScopedRefScan {
  const refs: ScopedRef[] = [];
  const usingCols: string[] = [];
  let naturalJoin = false;
  let columnAliasList = false;
  let rootScope: AliasBindings | null = null;
  const walk = (node: unknown, scope: AliasBindings): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const el of node) walk(el, scope); return; }
    const n = node as Record<string, unknown>;
    if (n.type === "column_ref") refs.push({ ref: n, scope });
    let inner = scope;
    if (n.from !== null && typeof n.from === "object") {
      inner = new Map([...scope].map(([k, v]) => [k, new Set(v)]));
      if (bindFrom(n.from, inner)) columnAliasList = true;
      if (n === root) rootScope = inner;
      for (const { item: f } of scopeFromItems(n.from)) {
        // pg 파서는 `t NATURAL JOIN u` 의 NATURAL 을 t 의 별칭으로 읽고 조인키를 남기지 않는다 — AST 가 원문과 다르다.
        const as = f.as;
        if (typeof as === "string" && as.toLowerCase() === "natural") naturalJoin = true;
        const using = f.using;
        if (!Array.isArray(using)) continue;
        for (const u of using) {
          const v = typeof u === "string" ? u : (u as { value?: unknown } | null)?.value;
          if (typeof v === "string") usingCols.push(v.toLowerCase());
        }
      }
    }
    for (const v of Object.values(n)) if (v !== null && typeof v === "object") walk(v, inner);
  };
  walk(root, new Map());
  return { refs, usingCols, naturalJoin, columnAliasList, rootScope };
}

// 최상위 ORDER BY / GROUP BY / DISTINCT ON 의 위치 번호(`ORDER BY 2`) — 투영의 몇 번째 컬럼을 가리키는지(1-based).
//  pg 는 DISTINCT ON 의 식을 ORDER BY 와 같은 규칙으로 읽고, GROUP BY 의 ROLLUP(…)·CUBE(…) 안의 번호도 위치 번호로 읽는다.
function positionalRefs(stmt: Record<string, unknown>): number[] {
  const out: number[] = [];
  const add = (e: unknown, inGroupBy: boolean): void => {
    const x = e as { type?: unknown; value?: unknown; args?: unknown } | null;
    if (x?.type === "number" && typeof x.value === "number") out.push(x.value);
    else if (!inGroupBy) return;
    else if (x?.type === "expr_list" && Array.isArray(x.value)) for (const v of x.value) add(v, true);
    else if (x?.type === "function" && functionNameParts(x).some((p) => /^(rollup|cube)$/i.test(p))) add(x.args, true);
  };
  const g = stmt.groupby;
  const groupItems = Array.isArray(g) ? g : (g && typeof g === "object" ? (g as { columns?: unknown }).columns : null);
  for (const e of Array.isArray(groupItems) ? groupItems : []) add(e, true);
  for (const o of Array.isArray(stmt.orderby) ? stmt.orderby : []) add((o as { expr?: unknown } | null)?.expr, false);
  const distinctOn = (stmt.distinct as { columns?: unknown } | null | undefined)?.columns;
  for (const d of Array.isArray(distinctOn) ? distinctOn : []) add((d as { expr?: unknown } | null)?.expr, false);
  return out;
}

/**
 * 게이트1(#186) — 소스 정책 집행(테이블 allow/deny + 마스킹-파생 차단). 순수(라이브 스키마 불요).
 *  진짜 마스킹은 게이트2(tools/db.ts, 실행 후 출처기반)가 하고, 여기선 '마스킹 원본이 출력에 새는 경로'를 원천 차단한다:
 *  마스킹 컬럼은 최상위 SELECT 투영에 그대로(또는 최상위 *)만 허용 — 표현식/WHERE/JOIN/ORDER/서브쿼리/CTE/UNION 참조는 거부.
 *  그러면 마스킹 원본이 출력에 도달하는 경로는 '최상위 직접 투영/스타'뿐 → 출처가 확실 → 게이트2가 반드시 마스킹(건전).
 */
export function assertSourcePolicy(stmt: Record<string, unknown>, tableNames: string[], policy: SourcePolicy, dialect: SqlDialect = "postgresql"): QueryPlan {
  // ── 테이블 게이트 — 참조 테이블 전부 effective allow 여야 함(effective = 정책행 or table_default). ──
  for (const t of tableNames) {
    const mode = policy.tableMode.get(t) ?? policy.tableDefault;
    if (mode === "deny") {
      // blockedTable 은 호출측(tools/db.ts)이 '정책 deny 인가, 실은 없는 이름인가'를 카탈로그로 갈라
      //  답하는 데 쓴다(#1259). 문구 파싱에 의존하지 않도록 구조화해 실어 보낸다.
      throw Object.assign(
        new Error(`Blocked table: ${t} — 이 소스에서 조회가 허용되지 않은 테이블입니다(웹에서 허용 설정 필요)`),
        { blockedTable: t },
      );
    }
  }
  if (!policy.hasMasks) return EMPTY_PLAN;

  // 이 쿼리에 관련된 마스킹 컬럼명(참조 테이블에 걸린 것만)
  const relevantNames = new Set<string>();
  for (const key of policy.maskedCols) {
    const dot = key.indexOf(".");
    if (tableNames.includes(key.slice(0, dot))) relevantNames.add(key.slice(dot + 1));
  }
  if (relevantNames.size === 0) return EMPTY_PLAN;

  const tableHasMask = (t: string): boolean => {
    for (const key of policy.maskedCols) if (key.startsWith(t + ".")) return true;
    return false;
  };
  // 수식 참조는 그 참조에서 보이는 별칭 바인딩으로 실제 테이블을 찾는다. 바인딩이 없거나 해석 불가(UNRESOLVED)로
  //  표시된 수식은 미수식과 같이 이름으로 보수 매칭한다(fail-closed) — 이름 매칭은 이 쿼리의 테이블 전부를 후보로 본다.
  const isSensitive = (ref: Record<string, unknown>, cn: string, scope: AliasBindings): boolean => {
    const col = cn.toLowerCase();
    const tr = refTableName(ref);
    const bound = tr ? scope.get(tr.toLowerCase()) : undefined;
    if (bound && !bound.has(UNRESOLVED)) return [...bound].some((t) => policy.maskedCols.has(`${t}.${col}`));
    return relevantNames.has(col);
  };
  const scan = collectScopedRefs(stmt);
  if (scan.naturalJoin) throw new Error("Blocked: 마스킹 컬럼이 있는 소스에서는 NATURAL JOIN 을 쓸 수 없습니다 — 조인 조건을 ON 으로 명시하세요");
  if (scan.columnAliasList) throw new Error("Blocked: 마스킹 컬럼이 있는 소스에서는 FROM 컬럼 별칭 목록(t AS a(x, y))을 쓸 수 없습니다 — SELECT 목록에서 별칭을 주세요");
  // pg 는 미수식 테이블 이름·별칭을 그 행 전체 값으로 읽는다(`SELECT a FROM t a` · to_json(a)). 출처가 없어 게이트2 가 못 가리므로,
  //  마스킹 테이블에 바인딩된 이름이 미수식 컬럼처럼 쓰이면 어디서든 거부한다(동명 실컬럼이면 과잉 차단 — fail-closed).
  const isWholeRow = (ref: Record<string, unknown>, cn: string, scope: AliasBindings): boolean => {
    if (dialect !== "postgresql" || refTableName(ref) !== null) return false;
    const bound = scope.get(cn.toLowerCase());
    return !!bound && [...bound].some(tableHasMask);
  };
  const wholeRowMsg = (cn: string): string =>
    `Blocked: 마스킹 컬럼이 있는 테이블 '${cn}' 의 행 전체 참조는 쓸 수 없습니다 — 필요한 컬럼을 명시하세요`;
  const scopeOf = new Map(scan.refs.map((s) => [s.ref, s.scope] as const));
  const topScope: AliasBindings = new Map();
  bindFrom(stmt.from, topScope);
  // * 가 덮는 실제 테이블 — 수식이면 그 이름의 바인딩, 미수식이면 그 SELECT 에서 보이는 바인딩 전부.
  const starCovers = (ref: Record<string, unknown>, scope: AliasBindings): string[] => {
    const tr = refTableName(ref);
    if (tr) return [...(scope.get(tr.toLowerCase()) ?? new Set([tr.toLowerCase()]))];
    return [...new Set([...scope.values()].flatMap((v) => [...v]))];
  };
  const blockedMsg = (cn: string): string =>
    `Blocked: 마스킹 컬럼 '${cn}' 은 최상위 SELECT 투영에 그대로만 쓸 수 있습니다(표현식·WHERE·JOIN·ORDER·GROUP·서브쿼리 불가) — 개인정보 파생/필터 차단`;

  // JOIN … USING(col) 의 조인키는 column_ref 가 아니라 이름 목록으로 온다 — 이름으로 보수 판정.
  for (const u of scan.usingCols) if (relevantNames.has(u)) throw new Error(blockedMsg(u));

  // age 컬럼 판정 — isSensitive 와 같은 별칭 해석(그 참조에서 보이는 바인딩). 후보 테이블이 여럿이면 전부 age 여야 한다
  //  (하나라도 다른 스타일이면 아님 — 넓게 잡은 바인딩이 허용 쪽으로 새지 않게). 미수식은 이 쿼리 테이블의 같은 이름 마스킹 컬럼 전부로 본다.
  const ageCols = policy.ageCols ?? new Set<string>();
  const isAgeCol = (ref: Record<string, unknown>, cn: string, scope: AliasBindings): boolean => {
    if (ageCols.size === 0) return false;
    const col = cn.toLowerCase();
    const tr = refTableName(ref);
    const bound = tr ? scope.get(tr.toLowerCase()) : undefined;
    //  해석 불가(UNRESOLVED) 바인딩은 미수식과 같이 이름으로 본다 — isSensitive 와 같은 길이어야 «허용» 쪽으로 새지 않는다.
    const keys = bound && !bound.has(UNRESOLVED)
      ? [...bound].map((t) => `${t}.${col}`).filter((k) => policy.maskedCols.has(k))
      : [...policy.maskedCols].filter((k) => k.endsWith(`.${col}`) && tableNames.includes(k.slice(0, k.indexOf("."))));
    return keys.length > 0 && keys.every((k) => ageCols.has(k));
  };
  // pg 에는 TIMESTAMPDIFF 가 없고, 같은 이름 사용자 함수가 있으면 의미가 달라진다 — 허용 파생은 mysql 에서만.
  const ageDerived = dialect === "mysql" && ageCols.size > 0 ? collectAgeDerivationRefs(stmt) : new Set<unknown>();
  const allowedAgeRef = (ref: Record<string, unknown>, cn: string, scope: AliasBindings): boolean =>
    ageDerived.has(ref) && isAgeCol(ref, cn, scope);
  //  안내는 그 소스에서 실제로 되는 것만 말한다 — 허용 파생은 mysql 뿐이라 pg 소스에 TIMESTAMPDIFF 를 권하면 없는 길을 가리킨다.
  const AGE_HINT = dialect === "mysql"
    ? " — 생년월일(age) 컬럼은 TIMESTAMPDIFF(YEAR, DATE_FORMAT(<컬럼>, '%Y-%m-01'), <기준일>) 만나이로만 쓸 수 있고, 기준일은 'YYYY-MM-01' 또는 DATE_FORMAT(<날짜>, '%Y-%m-01') 처럼 월 첫날이어야 합니다"
    : " — 생년월일(age) 컬럼은 이 소스에서 SELECT 에 그대로만 쓸 수 있습니다(값은 만나이로 나갑니다). 나이로 거르거나 묶는 파생은 MySQL 소스에서만 됩니다";

  // 허용 위치 = 최상위 투영의 bare column_ref / star (노드 아이덴티티로 판정)
  const allowedRef = new Set<unknown>();
  const allowedStar = new Set<unknown>();
  if (Array.isArray(stmt.columns)) {
    for (const item of stmt.columns) {
      const e = (item as { expr?: Record<string, unknown> }).expr;
      if (e && e.type === "column_ref") {
        if (refColName(e) === "*") allowedStar.add(e); else allowedRef.add(e);
      }
    }
  }

  // set-op(UNION 등)이면 최상위 투영도 출처 신뢰 불가 → 마스킹 컬럼 관여 자체를 금지.
  if ((stmt as { _next?: unknown })._next) {
    for (const { ref, scope } of scan.refs) {
      const cn = refColName(ref);
      if (cn && cn !== "*" && isWholeRow(ref, cn, scope)) throw new Error(wholeRowMsg(cn));
      if (cn && cn !== "*" && isSensitive(ref, cn, scope) && !allowedAgeRef(ref, cn, scope)) throw new Error(`Blocked: 마스킹 컬럼 '${cn}' 은 집합연산(UNION 등)에 사용할 수 없습니다 — 단일 SELECT 로 직접 조회하세요`);
      if (cn === "*" && starCovers(ref, scope).some(tableHasMask)) throw new Error(`Blocked: 마스킹 테이블에 대한 '*' 은 집합연산에 사용할 수 없습니다`);
    }
    return EMPTY_PLAN;
  }

  // 최상위 투영에 그대로 나온 마스킹 컬럼의 출력 별칭 — ORDER BY·GROUP BY·HAVING 은 이 별칭으로 원값을 다시 참조할 수 있다.
  const maskedOutputAliases = new Set<string>();
  if (Array.isArray(stmt.columns)) {
    for (const item of stmt.columns) {
      const it = item as { expr?: Record<string, unknown>; as?: unknown };
      const e = it.expr;
      if (!e || e.type !== "column_ref") continue;
      const cn = refColName(e);
      if (!cn || cn === "*" || !isSensitive(e, cn, topScope)) continue;
      const as = typeof it.as === "string" ? it.as : (it.as as { value?: unknown } | null)?.value;
      if (typeof as === "string" && as) maskedOutputAliases.add(as.toLowerCase());
    }
  }

  // 게이트1 본체 — 모든 column_ref 를 훑어 마스킹 컬럼이 허용 위치 밖이면 거부.
  for (const { ref, scope } of scan.refs) {
    const cn = refColName(ref);
    if (cn === "*") {
      if (allowedStar.has(ref)) continue; // 최상위 투영 스타 — 게이트2가 출처로 마스킹
      throw new Error(`Blocked: '*' 는 서브쿼리 등 비최상위 위치에서 쓸 수 없습니다(마스킹 소스 보호) — 컬럼을 명시하세요`);
    }
    if (!cn) continue;
    if (isWholeRow(ref, cn, scope)) throw new Error(wholeRowMsg(cn));
    if (allowedRef.has(ref)) continue;
    // 출력 별칭은 최상위 SELECT 의 ORDER BY·GROUP BY·HAVING 에서만 보인다 — 서브쿼리 안 동명 참조는 별칭이 아니다.
    const viaAlias = scope === scan.rootScope && refTableName(ref) === null && maskedOutputAliases.has(cn.toLowerCase());
    if (viaAlias) throw new Error(blockedMsg(cn));
    if (isSensitive(ref, cn, scope) && !allowedAgeRef(ref, cn, scope)) {
      throw new Error(blockedMsg(cn) + (isAgeCol(ref, cn, scope) ? AGE_HINT : ""));
    }
  }

  let minMaskedOutputs = 0;
  for (const node of allowedRef) {
    const n = node as Record<string, unknown>;
    if (isSensitive(n, refColName(n) ?? "", scopeOf.get(n) ?? topScope)) minMaskedOutputs++;
  }
  let hasTopStarOverMaskedTable = false;
  for (const st of allowedStar) {
    if (starCovers(st as Record<string, unknown>, topScope).some(tableHasMask)) { hasTopStarOverMaskedTable = true; break; }
  }

  // 위치 번호 정렬·묶기는 그 번호의 투영 컬럼을 참조하는 것과 같다. * 가 있으면 몇 칸으로 펼쳐질지 몰라 번호→컬럼을
  //  알 수 없다. 그래도 * 가 마스킹 테이블을 덮지 않고 명시 컬럼에도 마스킹 컬럼이 없으면 어느 번호도 민감 컬럼에
  //  닿지 않으므로 통과시키고, 둘 중 하나라도 있으면 거부한다.
  const cols = Array.isArray(stmt.columns) ? stmt.columns : [];
  for (const pos of positionalRefs(stmt)) {
    if (hasTopStarOverMaskedTable || (allowedStar.size > 0 && minMaskedOutputs > 0)) throw new Error(`Blocked: '*' 가 있는 조회에서는 ORDER BY·GROUP BY·DISTINCT ON 위치 번호를 쓸 수 없습니다 — 컬럼 이름을 쓰세요`);
    const e = (cols[pos - 1] as { expr?: Record<string, unknown> } | undefined)?.expr;
    if (!e || e.type !== "column_ref") continue;
    const cn = refColName(e);
    if (cn && cn !== "*" && isSensitive(e, cn, topScope)) throw new Error(blockedMsg(cn));
  }
  return { minMaskedOutputs, hasTopStarOverMaskedTable };
}

// 카탈로그(메타데이터) 스키마 — 여기를 SELECT 로 더듬는 건 '스키마를 알고 싶다'는 뜻이니 안내를 붙인다(#1259).
const CATALOG_SCHEMAS = new Set(["information_schema", "mysql", "sys", "performance_schema", "pg_catalog"]);

// 엔진별 SQL dialect(#715) — 파서·차단목록 선택. 기본 postgresql(후방호환).
export type SqlDialect = "postgresql" | "mysql";
export interface SafeSelectOpts {
  dialect?: SqlDialect;
  // mysql 전용: 소스가 고정된 스키마(=database). db-수식 참조(`otherdb.t`)가 이 스키마 밖이면 거부 —
  //  MySQL 계정은 여러 스키마를 SELECT 할 수 있어, 스키마 밖 참조를 허용하면 per-source 정책(테이블
  //  allow/deny·마스킹이 bare 테이블명 키)이 다른 스키마의 동명/이명 테이블로 우회된다(fail-open). 원천 차단.
  schema?: string | null;
}

// ── #1181 ②③ 파서가 모르는 pg 연산자 + 원문 스캔 ──
//  node-sql-parser 는 pg 연산자의 일부만 안다(실측 5.4.0). pgvector 거리연산자(<=> <-> <#> <+>)뿐 아니라
//  전문검색 @@ · 거듭제곱 ^ · starts-with ^@ · jsonpath @? · 비트 & | # · 시프트/범위 << >> <<= >>= &< &> -|- ·
//  기하 연산자가 전부 `Unparseable SQL … but ">" found` 류로 막혔다.
//  그래서 **파서에 넘길 사본에서만** 연산자 문자 런을 pg 렉싱 규칙대로 읽어 '파서가 아는 연산자면 그대로,
//  모르면 같은 길이의 산술연산자(`%`+공백)로 중화'한다 — 이항식 구조와 피연산자(테이블·컬럼 참조)가 그대로
//  남아 테이블/마스킹 게이트 판정은 원본과 동일하다. 특정 연산자 목록을 좇지 않으므로 앞으로 어떤 확장
//  연산자가 와도 SQL 이 파싱 단계에서 막히지 않는다.
//  실행되는 SQL 은 언제나 사용자 원본이고(이 모듈은 검증만 한다), 중화본은 검증 AST 전용이다.
//  문자열·주석·인용식별자 안은 건드리지 않는다. 스캐너가 오판해도 방향은 안전측이다 —
//   (a) 리터럴 안을 중화 → 검증 AST 의 리터럴 '값'만 달라짐(정책은 값을 보지 않는다),
//   (b) 리터럴 밖을 놓침 → 파싱 실패 → 거부(fail-closed).
//  ⚠ 한계: **단항** 위치의 미지원 연산자(`|/ 16`·`@ x`)는 중화해도 이항식이 안 되어 거부된다(fail-closed).
//  같이 뽑는 mixedCaseQuoted 는 CTE 이름 대소문자 폴딩 판정용(#1181 ①, collectTableRefs 주석 참조).
const OP_CHARS = "+-*/<>=~!@#%^&|?"; // pg 연산자 문자(백틱 제외 — 인용식별자와 충돌)
//  파서가 아는 연산자(실측) — 이것만 원본대로 두고 나머지 런은 중화한다.
//  JSONB·배열·정규식이 여기 있다 = 그 쿼리들은 원래 막혀 있지 않았다.
const PARSER_KNOWN_OPS = new Set([
  "=", "<>", "!=", "<", ">", "<=", ">=", // 비교
  "+", "-", "*", "/", "%", // 산술
  "->", "->>", "#>", "#>>", "@>", "<@", "?", "?|", "?&", "#-", // json·jsonb
  "&&", "||", // 배열 겹침 · 연결
  "~", "~*", "!~", "!~*", // 정규식
]);
const DOLLAR_TAG_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/; // 달러 인용 태그(숫자로 시작 불가 — $1 은 파라미터)
//  같은 스캔에서 **검증 파서와 DB 가 다르게 읽는 어휘 꼴**(lexHazard)도 찾는다. 파서가 «실패» 하면 거부로 끝나지만
//  «다르게 읽으면» 파서가 보지 못한 SQL 이 그대로 실행되므로, 그런 꼴은 파싱 전에 거부한다:
//   pg    · U&"…" / U&'…' — DB 는 유니코드 이스케이프를 풀어 다른 이름·값으로 읽는다.
//         · 문자열 안의 백슬래시+따옴표 — 일반 문자열에서 백슬래시는 글자인데(standard_conforming_strings) 파서는
//           이스케이프로 읽어 문자열이 끝나는 자리가 어긋난다. E'…' 도 함께 막는다(따옴표는 '' 로 쓸 수 있다).
//         · 인용 식별자 안의 백슬래시 — 같은 이유(DB 는 글자, 파서는 이스케이프).
//   mysql · 실행 주석(/*! … */ · /*M! … */) — 주석 꼴이지만 서버가 안의 SQL 을 실행한다.
//         · 공백 없는 `--` — 뒤에 공백·제어문자가 없으면 주석이 아니라 빼기 두 번인데 파서는 주석으로 읽는다.
//         · 줄 주석 안에 홀로 선 CR — 서버는 줄 주석을 LF 에서만 끝내는데 파서는 CR 에서도 끝낸다.
//  이 판정이 맞으려면 스캐너가 따옴표·주석 경계를 그 DB 처럼 읽어야 한다 — 그래서 mysql 에서는 "…" 를 문자열로,
//  # 을 줄 주석으로 읽고, 블록 주석은 겹치지 않으며(pg 만 겹친다), 줄 주석은 pg 에서 CR·LF, mysql 에서 LF 로 끝난다.
const LEX_HAZARD = {
  unicodeEscape: "Blocked: 유니코드 이스케이프 식별자·문자열(U&\"…\" · U&'…')은 쓸 수 없습니다 — 이름·값을 그대로 쓰세요",
  backslashQuote: "Blocked: 문자열 안의 백슬래시+따옴표(\\')는 쓸 수 없습니다 — 따옴표는 '' 로 겹쳐 쓰세요",
  backslashIdent: "Blocked: 인용 식별자 안의 백슬래시는 쓸 수 없습니다",
  executableComment: "Blocked: 실행 주석(/*! … */)은 쓸 수 없습니다",
  dashDash: "Blocked: '--' 바로 뒤에 공백이 없으면 주석이 아닙니다 — 주석은 '-- ' 로, 빼기는 띄어 쓰세요",
  commentCr: "Blocked: 줄 주석 안에 줄바꿈 없는 CR(\\r) 문자가 있습니다 — 줄 주석은 줄바꿈(\\n)으로 끝내세요",
} as const;
interface SqlTextScan {
  parseSql: string; // 파서에 넘길 사본(pg 에서만 중화 — 그 외엔 원본과 동일)
  mixedCaseQuoted: boolean; // 대문자를 포함한 인용식별자("Person" · `Person`)가 원문에 있는가
  lexHazard: string | null; // 검증 파서와 DB 가 다르게 읽는 어휘 꼴이 있으면 그 거부 문구(처음 만난 것)
}
function scanSqlText(sql: string, dialect: SqlDialect): SqlTextScan {
  const pg = dialect === "postgresql";
  const out = sql.split("");
  const n = sql.length;
  let mixedCaseQuoted = false;
  let lexHazard: string | null = null;
  let i = 0;
  const skipLineComment = (): void => {
    while (i < n && sql[i] !== "\n") {
      if (sql[i] === "\r") {
        if (pg) break;
        if (sql[i + 1] !== "\n") lexHazard ??= LEX_HAZARD.commentCr;
      }
      i++;
    }
  };
  while (i < n) {
    const c = sql[i];
    if (c === "-" && sql[i + 1] === "-") { // 줄 주석
      if (!pg && i + 2 < n && sql.charCodeAt(i + 2) > 32) lexHazard ??= LEX_HAZARD.dashDash;
      skipLineComment();
      continue;
    }
    if (!pg && c === "#") { // mysql 줄 주석
      skipLineComment();
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") { // 블록 주석(pg 는 중첩 허용, mysql 은 첫 */ 에서 끝난다)
      if (!pg && (sql[i + 2] === "!" || ((sql[i + 2] === "M" || sql[i + 2] === "m") && sql[i + 3] === "!"))) lexHazard ??= LEX_HAZARD.executableComment;
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (pg && sql[i] === "/" && sql[i + 1] === "*") { depth++; i += 2; continue; }
        if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; continue; }
        i++;
      }
      continue;
    }
    if (c === "'" || (!pg && c === "\"")) { // 문자열 리터럴(따옴표 더블링 · 백슬래시 이스케이프 — sql-scrub 과 같은 관대한 규칙). mysql 은 "…" 도 문자열
      const start = ++i;
      let end = n;
      while (i < n) {
        if (sql[i] === "\\") {
          if (pg && sql[i + 1] === c) lexHazard ??= LEX_HAZARD.backslashQuote;
          i += 2;
          continue;
        }
        if (sql[i] === c) { if (sql[i + 1] === c) { i += 2; continue; } end = i; i++; break; }
        i++;
      }
      // mysql 의 "…" 는 ANSI_QUOTES 에서 식별자다 — 대소문자 관측은 식별자일 때와 같게 유지한다.
      if (c === "\"" && sql.slice(start, end) !== sql.slice(start, end).toLowerCase()) mixedCaseQuoted = true;
      continue;
    }
    if (c === "\"" || c === "`") { // 인용 식별자 — 대소문자 보존 여부를 여기서 관측한다
      const close = c;
      const start = ++i;
      while (i < n) {
        if (sql[i] === close) { if (sql[i + 1] === close) { i += 2; continue; } break; }
        i++;
      }
      const ident = sql.slice(start, i);
      if (ident !== ident.toLowerCase()) mixedCaseQuoted = true;
      if (pg && ident.includes("\\")) lexHazard ??= LEX_HAZARD.backslashIdent;
      i++;
      continue;
    }
    if (pg && (c === "U" || c === "u") && sql[i + 1] === "&" && (sql[i + 2] === "\"" || sql[i + 2] === "'")) {
      lexHazard ??= LEX_HAZARD.unicodeEscape; // 따옴표·주석 밖에서만 여기에 온다
    }
    if (c === "$") { // 달러 인용 문자열($tag$…$tag$)
      const tag = DOLLAR_TAG_RE.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? n : end + tag.length;
        continue;
      }
      i++;
      continue;
    }
    if (pg && OP_CHARS.includes(c)) {
      // 연산자 문자 런을 통째로 읽는다 — 부분 매칭 금지(`#>>` 를 `#>` 로 자르면 남은 `>` 가 파싱을 깬다).
      let end = i;
      while (end < n && OP_CHARS.includes(sql[end])) {
        if (sql[end] === "-" && sql[end + 1] === "-") break; // 주석 시작 — 연산자 런은 여기서 끝난다
        if (sql[end] === "/" && sql[end + 1] === "*") break;
        end++;
      }
      if (end === i) { i++; continue; } // 방어(주석 경계와 겹치는 첫 글자) — 무한루프 방지
      let run = sql.slice(i, end);
      // pg 규칙: 다중문자 연산자는 `~!@#%^&|?` 를 하나도 안 가지면 끝의 +/- 를 포함하지 않는다(`<=>-1` = `<=>` 뒤 음수).
      if (run.length > 1 && !/[~!@#%^&|?]/.test(run)) {
        const trimmed = run.replace(/[+-]+$/, "");
        if (trimmed.length > 0) run = trimmed;
      }
      if (!PARSER_KNOWN_OPS.has(run)) {
        out[i] = "%"; // 길이 유지 — 파서 에러 위치가 원본 SQL 과 어긋나지 않게 한다
        for (let k = i + 1; k < i + run.length; k++) out[k] = " ";
      }
      i += run.length;
      continue;
    }
    i++;
  }
  return { parseSql: out.join(""), mixedCaseQuoted, lexHazard };
}

/**
 * 파서 검증용 사본(순수) — pg 에서 파서가 모르는 연산자를 같은 길이로 중화한다(#1181 ②③). 실행 SQL 은 늘 원본.
 *  앱 자유 SQL(#4226 apps/app-sql.ts)이 같은 규칙으로 AST 를 얻도록 내보낸다. 그쪽은 백슬래시·주석·달러 인용을
 *  미리 거부하므로 이 스캐너의 관대한 리터럴 규칙과 Postgres 의 렉싱이 어긋날 자리가 없다.
 */
export function parserSafeCopy(sql: string): string {
  return scanSqlText(sql, "postgresql").parseSql;
}

// ── #1181 ① CTE(WITH) 는 테이블이 아니다 ──
//  parser.tableList 는 WITH 별칭도 테이블로 돌려주고 스코프도 구분하지 않는다 → allow-list 소스(self)에서
//  WITH 를 쓰는 분석 쿼리가 전부 `Blocked table: <CTE 이름>` 으로 막혔다. AST 를 스코프 인지로 훑어
//  'CTE 로만 참조된 이름'을 가려낸다. 안전 설계(우회 불가):
//   - 이름이 **어디서든 실제 테이블로도** 참조되면 그대로 게이트 대상 — 다른 스코프에 동명 CTE 를 만들어
//     바깥의 진짜 테이블을 가리는 shadow 우회가 통하지 않는다.
//   - 가시범위는 pg 규칙 — 비-RECURSIVE 는 앞서 정의된 CTE 만, RECURSIVE 는 자기 자신까지, 스코프 밖은 불가.
//   - 이 walk 가 무언가를 놓치면 그 이름은 tableList 에 남아 게이트를 받는다(과잉차단 = fail-closed).
interface TableRefScan {
  real: Set<string>; // 실제 테이블로 참조된 이름(lower)
  realEntries: Set<string>; // 같은 참조를 parser.tableList 와 같은 꼴("select::{db}::{table}")로 — 테이블 집합에 합친다
  cteRefs: Set<string>; // CTE 로 참조된 이름(lower)
  cteNames: Set<string>; // 정의된 CTE 이름 전부(lower) — 시스템 차단 테이블명 충돌 검사용
}
//  대소문자: pg/mysql 은 미인용 식별자를 소문자로 접는데, FROM 참조의 인용 여부는 AST 에 남지 않는다.
//  그래서 원문에 '대문자를 포함한 인용식별자'가 없을 때만(=대문자면 미인용 확정) 소문자 폴딩으로 비교하고,
//  있으면 소문자 이름끼리만 매칭한다 — 애매한 건 실제 테이블 취급(fail-closed).
function identKey(raw: string, quoted: boolean, fold: boolean): string | null {
  const name = quoted ? raw : raw.toLowerCase();
  if (fold) return name.toLowerCase();
  return name === name.toLowerCase() ? name : null;
}
function cteEntryName(entry: Record<string, unknown>): { raw: string; quoted: boolean } | null {
  const nm = entry.name;
  if (typeof nm === "string") return { raw: nm, quoted: false }; // 구버전 파서 호환
  if (nm !== null && typeof nm === "object") {
    const o = nm as { value?: unknown; type?: unknown };
    if (typeof o.value === "string") return { raw: o.value, quoted: o.type === "double_quote_string" };
  }
  return null;
}
function collectTableRefs(stmt: unknown, fold: boolean): TableRefScan {
  const acc: TableRefScan = { real: new Set(), realEntries: new Set(), cteRefs: new Set(), cteNames: new Set() };
  walkQueryScope(stmt, new Set<string>(), fold, acc);
  return acc;
}
function addRealTable(f: Record<string, unknown>, table: string, acc: TableRefScan): void {
  const db = [f.db, f.schema].filter((x): x is string => typeof x === "string" && x.length > 0).join(".");
  acc.real.add(table.toLowerCase());
  acc.realEntries.add(`select::${db || "null"}::${table}`);
}
function walkQueryScope(node: unknown, visible: ReadonlySet<string>, fold: boolean, acc: TableRefScan): void {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const el of node) walkQueryScope(el, visible, fold, acc);
    return;
  }
  const n = node as Record<string, unknown>;
  const withList = Array.isArray(n.with) ? (n.with as Record<string, unknown>[]) : null;
  if (withList === null && n.type !== "select") { // 쿼리 스코프가 아니면 가시범위를 그대로 물려 내려간다
    // FROM 자리 밖에서 만난 테이블 노드({db, table}) — 어떤 문법인지 모르므로 실제 테이블로 센다(게이트 대상, fail-closed).
    if (typeof n.table === "string" && "db" in n && n.type !== "column_ref") addRealTable(n, n.table, acc);
    for (const v of Object.values(n)) if (v !== null && typeof v === "object") walkQueryScope(v, visible, fold, acc);
    return;
  }
  let vis: ReadonlySet<string> = visible;
  if (withList) {
    const recursive = withList.some((e) => e.recursive === true); // WITH RECURSIVE — 자기참조가 CTE 다
    const scoped = new Set(visible);
    for (const entry of withList) {
      const nm = cteEntryName(entry);
      if (nm) acc.cteNames.add(nm.raw.toLowerCase());
      const key = nm ? identKey(nm.raw, nm.quoted, fold) : null;
      // 본문에서 보이는 건 '앞서 정의된 것' + (RECURSIVE 면) 자기 자신 — 뒤에 정의된 이름은 실제 테이블이다.
      walkQueryScope(entry.stmt, recursive && key !== null ? new Set(scoped).add(key) : scoped, fold, acc);
      if (key !== null) scoped.add(key);
    }
    vis = scoped;
  }
  const visitFrom = (item: unknown): void => {
    if (item === null || typeof item !== "object") return;
    const f = item as Record<string, unknown>;
    const shape = fromShape(item);
    if (shape?.kind === "table") {
      const t = shape.table;
      const db = f.db;
      const qualified = typeof db === "string" && db.length > 0 && db.toLowerCase() !== "null"; // 스키마 수식은 CTE 일 수 없다
      const key = qualified ? null : identKey(t, false, fold);
      if (key !== null && vis.has(key)) acc.cteRefs.add(t.toLowerCase());
      else addRealTable(f, t, acc);
    }
    // 괄호로 묶은 조인 — 안쪽 항목도 이 SELECT 의 FROM 항목이다(같은 가시범위에서 테이블·CTE 를 가린다).
    if (shape?.kind === "group") for (const child of shape.items) visitFrom(child);
    for (const [k, v] of Object.entries(f)) { // 조인 조건·파생테이블(서브쿼리)·함수 인자는 같은 가시범위로 계속 훑는다
      if (k === "table" || k === "db" || k === "as") continue;
      if (shape?.kind === "group" && (k === "expr" || k === "joins")) continue; // 위에서 항목으로 처리
      if (v !== null && typeof v === "object") walkQueryScope(v, vis, fold, acc);
    }
  };
  for (const item of fromItemsOf(n.from)) visitFrom(item);
  for (const [k, v] of Object.entries(n)) { // columns·where·orderby·_next(UNION) 등 — WITH 별칭이 보이는 범위
    if (k === "with" || k === "from") continue; // 위에서 처리
    if (v !== null && typeof v === "object") walkQueryScope(v, vis, fold, acc);
  }
}

/**
 * 자유 SQL 의 1차 방어선. 진짜 권한 경계는 DB의 읽기전용 role + RLS 다(이건 보조).
 * 단일 SELECT 만 통과시키고, 금지 함수(특히 set_config/current_setting)는 CTE·서브쿼리까지 차단한다.
 * policy 를 주면 소스별 테이블 allow/deny + 마스킹-파생 차단(게이트1)까지 집행하고, 게이트2용 QueryPlan 을 돌려준다.
 * opts.dialect="mysql" 이면 mysql 파서·차단목록 + 크로스-스키마 거부(opts.schema 기준)로 동작(#715).
 */
export function assertSafeSelect(sql: string, policy?: SourcePolicy, opts?: SafeSelectOpts): QueryPlan {
  const dialect: SqlDialect = opts?.dialect ?? "postgresql";
  const blocked = dialect === "mysql" ? MYSQL_BLOCKED : BLOCKED;
  for (const re of blocked) {
    if (re.test(sql)) throw new Error(`Blocked SQL pattern: ${re.source}`);
  }

  // 파서에 넘길 사본 — pgvector 연산자 중화(pg) + 인용식별자 대소문자 관측(#1181). 실행되는 SQL 은 언제나 원본.
  const scan = scanSqlText(sql, dialect);
  if (scan.lexHazard) throw new Error(scan.lexHazard);
  const parseSql = scan.parseSql;

  let ast: unknown;
  try {
    ast = parser.astify(parseSql, { database: dialect });
  } catch (e) {
    throw new Error(`Unparseable SQL: ${(e as Error).message}`);
  }

  const stmts = Array.isArray(ast) ? ast : [ast];
  if (stmts.length !== 1) throw new Error("Only a single statement is allowed");
  if ((stmts[0] as { type?: string }).type !== "select") {
    throw new Error("Only SELECT statements are allowed");
  }
  // CTE/서브쿼리 포함 전 함수 호출 검사 — pg: set_config/current_setting 등 / mysql: sleep·load_file 등(주석 우회 대비)
  assertNoForbiddenFunctions(stmts[0], dialect === "mysql" ? MYSQL_FORBIDDEN_FUNCTIONS : FORBIDDEN_FUNCTIONS);
  // FROM 항목이 아는 모양이 아니면 그 안의 테이블을 셀 수 없다 — 테이블 게이트보다 먼저 거부한다.
  assertKnownFromShapes(stmts[0], dialect);

  // #1181 ① — WITH 별칭은 테이블이 아니다. 스코프 인지로 훑어 'CTE 로만 참조된 이름'을 가려낸다.
  const refs = collectTableRefs(stmts[0], !scan.mixedCaseQuoted);
  for (const nm of refs.cteNames) {
    // 시스템 차단 테이블명을 CTE 이름으로 쓰는 건 실익이 없고 감사·shadow 판정만 흐린다 → 백스톱으로 거부.
    if (DENIED_TABLES.has(nm)) throw new Error(`Blocked: CTE 이름 '${nm}' — 시스템 차단 테이블명은 CTE 이름으로 쓸 수 없습니다`);
  }
  const cteOnly = new Set([...refs.cteRefs].filter((n) => !refs.real.has(n)));

  // 참조 테이블 deny — node-sql-parser 의 tableList: "{type}::{db}::{table}" (조인/서브쿼리 포함).
  //  tableList 는 괄호로 묶은 조인 안의 테이블을 싣지 않는다(mysql 은 괄호 조인 뒤에 이어진 조인도) — AST 를 직접 훑어
  //  모은 실제 테이블 참조와 합친 것이 시스템 차단·allow/deny·마스킹 관련성·감사 기록의 테이블 집합이다.
  let tables: string[];
  try {
    tables = [...new Set([...parser.tableList(parseSql, { database: dialect }), ...refs.realEntries])];
  } catch (e) {
    throw new Error(`Unparseable SQL: ${(e as Error).message}`);
  }
  const srcSchema = (opts?.schema ?? "").toLowerCase();
  const tableNames: string[] = [];
  try {
    for (const t of tables) {
      const segs = t.split("::");
      const name = segs[segs.length - 1]?.toLowerCase();
      if (!name) continue;
      const dbPart = segs.length >= 3 ? segs[1] : null;
      // #1181 ① WITH 별칭 — 실제 테이블이 아니므로 게이트도 감사(tables)도 대상이 아니다(스키마 수식이면 CTE 일 수 없다).
      if ((!dbPart || dbPart === "null") && cteOnly.has(name)) continue;
      if (!tableNames.includes(name)) tableNames.push(name); // 차단으로 throw 하더라도 감사(P5)가 '어떤 테이블을 건드리려 했나'를 알도록 먼저 수집
      // mysql 크로스-스키마 거부(#715) — db-수식 참조는 소스 스키마와 일치할 때만(미수식 'null' 은 통과 —
      //  커넥션이 소스 스키마로 고정돼 있어 미수식은 그 스키마로 해석된다). information_schema/mysql/sys 포함 전부 차단.
      if (dialect === "mysql" && dbPart && dbPart !== "null" && dbPart.toLowerCase() !== srcSchema) {
        // 카탈로그 스키마를 SELECT 로 더듬는 건 스키마 탐색 의도다 — 막기만 하면 이름을 추측하게 되므로
        //  올바른 경로(db_schema)를 함께 알려준다(#1259: information_schema 차단이 실패 177건 중 33건).
        const catalogHint = CATALOG_SCHEMAS.has(dbPart.toLowerCase())
          ? " — 테이블·컬럼 목록은 db_schema 툴로 조회하세요(db_schema({source, match:'<이름 일부>'})=테이블 목록, table 지정=컬럼)"
          : "";
        throw new Error(`Blocked: 다른 스키마(db) 참조 '${dbPart}.${name}' — 이 소스는 '${opts?.schema ?? ""}' 스키마만 조회할 수 있습니다${catalogHint}`);
      }
      if (DENIED_TABLES.has(name)) throw new Error(`Blocked table: ${name} — 민감 테이블은 db_query 로 조회할 수 없습니다`);
    }

    if (!policy) return { ...EMPTY_PLAN, tables: tableNames };
    return { ...assertSourcePolicy(stmts[0] as Record<string, unknown>, tableNames, policy, dialect), tables: tableNames };
  } catch (e) {
    // P5(#746) — 차단 에러에 참조 테이블을 실어 tools/db.ts 가 감사 행(tables)을 채우게 한다(구조화 필터 db_audit_list table= 대응).
    if (e instanceof Error) (e as Error & { tables?: string[] }).tables = tableNames;
    throw e;
  }
}
