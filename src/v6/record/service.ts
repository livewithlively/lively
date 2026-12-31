// 에이전트 기록 서비스(#5827) — 목적 · 지표 · 결정 · 질문 · 검토를 «행위 하나 = 호출 하나 = 트랜잭션 하나» 로 읽고 쓴다.
//  표는 v6/schema/record.ts. 도구(능력)는 capabilities/record.ts 가 이 서비스의 call() 을 부른다.
//
// ── 규칙(전부 이 층에서 지킨다 — 어느 표면으로 들어오든 같다) ─────────────────────────────────────
//  · 바로 적는 것(결정 · 결과 · 질문과 답 · 관측 · 검토 · 새 지표)과 변경안으로 내는 것(목적 · 목표치 · 계산법 · 지표 연결 · 경계 ·
//    결정권 · 에이전트의 역할과 단계)을 가른다. 다스려지는 상태가 바뀌는 길은 applyChange 하나이고, 반영마다 판(state_release)이 오른다.
//  · 믿음과 에이전트의 원칙은 새로 적지 않는다(#6933) — 배운 것은 에이전트의 기억에 둔다. 옛 기록은 읽고, 대기 중이던 변경안은 그대로 판정한다.
//  · 판정은 사람의 손이거나 결정권 표다. 세션의 AI 는 승인하지 못한다(예외: 결정권 표에 승인 주체로 적힌 «다른» 에이전트).
//  · 결정권은 유형마다 네 층 — forbidden | pre_approval | post_review | sole. 표에 없는 유형은 사전 승인 + 책임자(닫힌 기본값).
//  · 에이전트는 자기 목적 · 자기를 재는 잣대 · 자기 권한을 스스로 확정하지 못한다(NEVER_SOLE).
//  · 지우는 길은 없다. 닫힌 판 · 접은 결정 · 기각된 후보 · 거둔 변경안이 까닭과 함께 남는다.
//  · 쓰는 도구는 모두 op_key(재시도 열쇠)를 받는다 — 같은 열쇠로 다시 부르면 처음의 응답을 돌려준다.
//  · 정의에 없는 입력은 거절한다. 오류 문구만 보고 고칠 수 있게 쓸 수 있는 값을 문구에 싣는다(표의 제약에 걸려도 그 정의를 문구로 돌려준다).
//
// ── 부르는 쪽(RecordCtx) ──────────────────────────────────────────────────────────────────────
//  surface  'mcp'    세션 안의 AI 가 불렀다(에이전트가 붙은 세션 · 에이전트의 작업이면 그 에이전트로, 아니면 구성원의 손으로)
//           'web'    사람이 화면에서 눌렀다(identity.ts 의 사람 표면 판정을 지난 요청)
//           'system' 정기 작업 · 서버 안에서 부른 것
//  member   구성원 id          admin  관리자인가          agent  이 호출의 에이전트(표의 행) — 없으면 null
//  session_id · agent_job_id · session_reads(그 세션의 지식 찾기 기록 — 결정을 정할 때 «본 것» 으로 옮긴다)
import { dataStores } from "../../db/data-stores.js";
import { dataClient } from "../../db/data-client.js";
import { runChoiceOf, withChoice } from "./run-setup.js";
import { checkDutyNodes, needsDutyNodeApproval } from "./duty-node.js";
import { taskLinksAllowed } from "./duty-task.js";
import { addPrinciple, adoptBelief, agentGuidance, principleStatement, retirePrinciple, setAgentGuidance } from "./guidance-memory.js";
import { FEEDBACK_MAX } from "./agent-spec.js";
import type { MemoryScope } from "./memory-scope.js";
import { createHash } from "node:crypto";
import pg from "pg";
import { itemsPool, withTx } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { RECORD_TABLES } from "../schema/record.js";
import { insertMetricDef, ensureMeasureCron } from "./measure.js";
import { recordSessionApplyEnabled } from "./enabled.js";

/** 동적 SQL 이 돌려주는 행 · 도구가 받는 입력 — 칸 이름은 스키마(v6/schema/record.ts)와 도구 정의(spec.ts)가 정한다. 이 모듈 밖으로는 이 꼴을 내보내지 않는다. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Input = Row;

export type Surface = "mcp" | "web" | "system";
export interface SessionRead { how: string; ref_kind?: string; knowledge_name?: string | null; source_id?: number | null; query?: string | null; rank?: number | null }
export interface RecordCtx {
  surface: Surface;
  member: string | null;
  admin: boolean;
  agent: Row | null;
  /** 중계 서버에서 이 호출의 구성원 역할과 도구 권한을 함께 확인했을 때만 참이다. */
  can_manage_plan?: true;
  session_id?: string | null;
  agent_job_id?: number | null;
  /** #5827 4단계 — 사람이 대화(세션)에서 이 에이전트로 일한다(그 사람). 기록은 에이전트의 이름으로 적히지만 결정권의 바로 확정 · 판정은 쓰지 않는다. */
  steered_by?: string | null;
  /** #6745 지금 이 부탁을 하는 본인 — 화면이나 자기 세션에서 부르면 그 사람, 에이전트의 실행이면 그 실행을 시킨 구성원(본인으로 증명됐을 때만). 앱 · 정기 업무 · 신호면 비운다. */
  asker?: string | null;
  /** #6802 — 에이전트의 정기 업무(또는 «지금 깨우기»)가 도는 중에 스스로 한 호출이다. 메신저의 말 · 앱 · 봇의 글로 시작한 실행이면 아니다. 자기 일정을 바로 바꿀 수 있는지를 가를 때만 쓴다. */
  self_run?: boolean;
  /** 이 실행의 시작 글로 이미 보낸 글. agent_brief 가 같은 글을 되풀이하지 않는 데만 쓴다. */
  start_text?: string | null;
  /** 에이전트 본인의 독립 실행이 읽을 수 있는 제 기억의 범위(capabilities/knowledge/memory). 고정 기억을 싣는 데만 쓴다. */
  memory?: MemoryScope | null;
  session_reads?: SessionRead[];
  /**
   * #6584 — 팀 랜딩 온보딩 도구(capabilities/team-onboarding)가 낸 호출이다. 그 도구가 만드는 **새 에이전트 하나**(agent_change 의 create)만
   *  조직 설정 «관리자 세션의 바로 확정» 없이 확정한다. 그 밖의 변경(기존 에이전트 고치기 · 결정권 · 목적 …)에는 아무 뜻이 없다.
   *  이 칸은 그 도구가 계정 서버의 표시 · 관리자 · 아직 끝나지 않음을 확인한 뒤에만 켠다 — 능력의 입력이나 세션에서는 켤 수 없다(recordCtxOf 는 이 칸을 채우지 않는다).
   */
  team_onboarding?: boolean;
  /** 자료 공개범위를 거르지 않는다 — 코어의 판정이 «거를 필요 없음» 일 때(공개범위 축이 꺼졌거나 긴급 열람 중 — v6/source-store resolveSourceViewer). */
  src_all?: boolean;
  now: string;
  /** 커밋 뒤에 할 일 — 도구가 밀어 넣으면 call() 이 트랜잭션이 끝난 뒤 차례로 부른다(실패해도 호출의 결과는 그대로다). */
  after: Array<() => Promise<unknown>>;
}
/** call() 이 받는 맥락 — agent 는 key 로 받아 트랜잭션 안에서 행으로 바꾼다. now 는 시험이 날짜를 고정할 때만 준다. */
export type RecordCallCtx = Omit<RecordCtx, "agent" | "now" | "after"> & { agent?: string | null; now?: string };

const STATUS: Record<string, number> = {
  not_found: 404,
  human_only: 403, forbidden: 403, not_judge: 403, not_visible: 403, not_yours: 403, self_review: 403, not_measurer: 403, agent_stopped: 403,
  bad_state: 409, exists: 409, immutable: 409, op_key_reused: 409, stale: 409,
};
/** 기록 서비스의 오류 — code 는 기계가 가르는 이름, 문구는 사람과 AI 가 읽고 고칠 수 있게 쓴다. REST 는 status · body.code 로, MCP 는 문구로 나간다. */
export class RecordError extends HttpError {
  readonly code: string;
  readonly extra: Row;
  constructor(code: string, message: string, extra: Row = {}) {
    super(STATUS[code] ?? 400, message, { body: { code, ...extra } });
    this.name = "RecordError";
    this.code = code;
    this.extra = extra;
  }
}
export const fail = (code: string, message: string, extra?: Row): never => { throw new RecordError(code, message, extra); };
export async function checkTaskLinks(c:RecordCtx, before:Row|null, patch:Row, request?:Row):Promise<void> {
  if (!await taskLinksAllowed(c,before,patch,request))
    fail("forbidden","요청자와 담당이 열어 볼 수 있는 과업을 지정해 주세요.");
}
export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

// ---------- DB 감싸개: 칸 자료형에 맞춰 값을 넣는다 ----------
type ColTypes = Record<string, Record<string, string>>;
export interface TraceRow { tool: string; table: string; col: string }
let TRACE: TraceRow[] | null = null;
/** 시험용 — «어느 도구가 어느 칸에 썼나» 를 모은다(칸마다 쓰는 길이 있는지 세는 시험이 쓴다). null 을 주면 끈다. */
export function traceRecordWrites(sink: TraceRow[] | null): void { TRACE = sink; }

const pgArray = (v: unknown[]): string => "{" + v.map((x) => '"' + String(x).replace(/(["\\])/g, "\\$1") + '"').join(",") + "}";
function encFor(type: string, v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (type === "_text") return pgArray(v as unknown[]);
  if (type === "jsonb") return JSON.stringify(v);
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

// node-pg 는 int8 을 글자로, date 를 «서버 시간대의 자정» 으로 돌려준다. 기록의 번호(bigserial) · 건수는 JS 정수 범위를 넘지 않고,
//  날짜(기한 · 기간)는 시간대와 무관한 달력 날짜다 — 그래서 이 모듈의 질의만 번호는 수로, 날짜는 UTC 자정으로 읽는다(전역 파서는 건드리지 않는다).
//  이렇게 해야 응답의 번호가 수로 나가고(입력으로 되받는 번호와 같은 꼴), 서버 시간대가 달라도 날짜가 하루 밀리지 않는다.
const OID_INT8: number = 20, OID_INT8_ARRAY: number = 1016, OID_DATE: number = 1082;
const parseInt8Array = pg.types.getTypeParser(OID_INT8_ARRAY, "text") as (v: string) => Array<string | null>;
const RECORD_TYPES = {
  getTypeParser(oid: number, format?: "text" | "binary"): (v: string) => unknown {
    if (format !== "binary") {
      if (oid === OID_INT8) return (v) => Number(v);
      if (oid === OID_INT8_ARRAY) return (v) => parseInt8Array(v).map((x) => (x === null ? null : Number(x)));
      if (oid === OID_DATE) return (v) => new Date(`${v}T00:00:00.000Z`);
    }
    return pg.types.getTypeParser(oid, format as "text") as (v: string) => unknown;
  },
} as unknown as pg.CustomTypesConfig;

/** 트랜잭션 하나에 묶인 질의 도구. 행은 코어의 db/client q · one 과 같이 느슨하게(any) 돌려준다 — 칸은 스키마가 정하고, 없는 행은 부르는 쪽이 `?? fail(...)` 로 가른다. */
export interface Q {
  /** 이 호출의 트랜잭션 연결 — 코어의 다른 저장 함수를 같은 트랜잭션에서 부를 때만 쓴다(그리기의 지식 저장). */
  readonly tx: pg.PoolClient;
  note(table: string, cols: string[]): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  all(sql: string, p?: unknown[]): Promise<any[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  one(sql: string, p?: unknown[]): Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ins(table: string, row: Row): Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  upd(table: string, where: Row, patch: Row): Promise<any>;
  del(table: string, where: Row): Promise<void>;
}
export function wrap(connection: pg.PoolClient, colTypes: ColTypes, tool: string, owner = "agent-record"): Q {
  const tx = dataClient(owner, connection);
  const typ = (t: string, c: string): string => { const x = colTypes[t]?.[c]; if (!x) throw Object.assign(new Error(`스키마에 없는 칸: ${t}.${c}`), { schemaGap: true }); return x; };
  const note = (table: string, cols: string[]): void => { if (TRACE) for (const col of cols) TRACE.push({ tool, table, col }); };
  const run = async (sql: string, p: unknown[]): Promise<Row[]> => (await tx.query({ text: sql, values: p as never[], types: RECORD_TYPES })).rows as Row[];
  return {
    tx,
    note,
    all: (sql, p = []) => run(sql, p),
    async one(sql, p = []) { return (await run(sql, p))[0] ?? null; },
    async ins(table, row) {
      const ks = Object.keys(row).filter((k) => row[k] !== undefined);
      const sql = `INSERT INTO ${table} (${ks.map((k) => `"${k}"`).join(",")}) VALUES (${ks.map((k, n) => `$${n + 1}::text::${typ(table, k)}`).join(",")}) RETURNING *`;
      const r = (await run(sql, ks.map((k) => encFor(typ(table, k), row[k]))))[0];
      note(table, ks.filter((k) => row[k] !== null));
      return r;
    },
    async upd(table, where, patch) {
      const ks = Object.keys(patch).filter((k) => patch[k] !== undefined);
      if (!ks.length) return null;
      const ws = Object.keys(where);
      const sql = `UPDATE ${table} SET ${ks.map((k, n) => `"${k}" = $${n + 1}::text::${typ(table, k)}`).join(", ")}
                    WHERE ${ws.map((k, n) => `"${k}" = $${ks.length + n + 1}::text::${typ(table, k)}`).join(" AND ")} RETURNING *`;
      const r = (await run(sql, [...ks.map((k) => encFor(typ(table, k), patch[k])), ...ws.map((k) => encFor(typ(table, k), where[k]))]))[0] ?? null;
      note(table, ks.filter((k) => patch[k] !== null));
      return r;
    },
    async del(table, where) {
      const ws = Object.keys(where);
      await run(`DELETE FROM ${table} WHERE ${ws.map((k, n) => `"${k}" = $${n + 1}::text::${typ(table, k)}`).join(" AND ")}`, ws.map((k) => encFor(typ(table, k), where[k])));
    },
  };
}

// ---------- 작은 도우미 ----------
export const pick = (o: Row | null | undefined, ks: readonly string[]): Row => Object.fromEntries(ks.filter((k) => o?.[k] !== undefined).map((k) => [k, (o as Row)[k]]));
export const num = (x: unknown): number | null => (x === null || x === undefined ? null : Number(x));
export const day = (x: unknown): string | null => (x ? new Date(x as string).toISOString().slice(0, 10) : null);
export const actorOf = (c: RecordCtx): string => (c.surface === "system" ? "system" : c.agent ? `agent:${c.agent.key}` : String(c.member));
export const viaOf = (c: RecordCtx): "system" | "agent" | "human" => (c.surface === "system" ? "system" : c.agent ? "agent" : "human");
/**
 * 사람이 대화에서 에이전트로 일하는 호출이면 그 사람(아니면 null). 결정권은 에이전트가 스스로 판단하라고 준 것이라 대화의 사람이 쥐지 않는다 —
 *  바로 확정 · 판정 · 남의 초안 잇기 · 남이 낸 것 거두기를 막는다(격리 리뷰 4단계 R1 F1).
 */
export const steeredBy = (c: RecordCtx): string | null => (c.agent && c.steered_by ? String(c.steered_by) : null);
/** 같은 열쇠(op_key)의 응답을 돌려줄 주체 — 대화에서 에이전트로 일하면 그 사람까지 본다(같은 에이전트를 붙인 다른 사람에게 응답이 재생되지 않게 · R1 F2). */
const opActorOf = (c: RecordCtx): string => (steeredBy(c) ? `${actorOf(c)}~${steeredBy(c)}` : actorOf(c));
interface Missing { field: string; why: string }
const list = (xs: Missing[]): string => xs.map((m) => `${m.field}${m.why ? `(${m.why})` : ""}`).join(" / ");
/** 빠진 것을 모았다가 한 번에 돌려준다 — 여섯이 빠졌으면 여섯을 한 번에. */
export function missing(): { xs: Missing[]; req(cond: unknown, field: string, why?: string): void; stop(what: string): void } {
  const xs: Missing[] = [];
  return {
    xs,
    req(cond, field, why = "") { if (!cond) xs.push({ field, why }); },
    stop(what) { if (xs.length) fail("incomplete", `${what} — 빠진 것 ${xs.length}가지: ${list(xs)}`, { missing: xs }); },
  };
}

export const agentByKey = async (q: Q, key: string): Promise<Row> => (await q.one(`SELECT * FROM agent WHERE key=$1`, [key])) ?? fail("not_found", `에이전트 '${key}' 없음`);
export const metricByKey = async (q: Q, key: string): Promise<Row> => (await q.one(`SELECT * FROM metric WHERE key=$1`, [key])) ?? fail("not_found", `지표 '${key}' 없음 — metric_define 으로 먼저 등록한다`);
export const openDef = (q: Q, metricId: unknown): Promise<Row | null> => q.one(`SELECT * FROM metric_def WHERE metric_id=$1 AND valid_to IS NULL`, [metricId]);
export const openVersion = (q: Q, beliefId: unknown): Promise<Row | null> => q.one(`SELECT * FROM belief_version WHERE belief_id=$1 AND valid_to IS NULL`, [beliefId]);
export const rightFor = (q: Q, agentId: unknown, area: unknown): Promise<Row | null> => q.one(`SELECT * FROM decision_right WHERE agent_id=$1 AND area=$2 AND valid_to IS NULL`, [agentId, area]);
export const maxRelease = async (q: Q): Promise<number | null> => num((await q.one(`SELECT max(id) AS id FROM state_release`))?.id);

// ---------- 공개범위 ----------
// 관리자도 건너뛰지 않는다 — 코어의 규칙 그대로다(capabilities/principal.ts — 관리자의 자동화가 잠긴 내용을 열린 글로 되뱉지 않게).
//  대상은 구성원이거나 팀이다(코어의 knowledge_member · source_member 와 같은 꼴 — 팀이면 team_member 로 푼다).
const subjectSql = (kindCol: string, idCol: string, p: number): string =>
  `((${kindCol}='member' AND ${idCol}=$${p}::text) OR (${kindCol}='team' AND EXISTS (SELECT 1 FROM team_member tm WHERE tm.team_id::text=${idCol} AND tm.member_id=$${p}::text)))`;
//  #5827 1단계 — 에이전트가 주인인 목적은 그 에이전트(구성원)가 늘 본다. 에이전트는 자기 신원으로 일하는데, 사람이 목적을 members 로 내면 대상은 낸 사람뿐이라
//   에이전트가 자기 목적 · 거기 딸린 결정을 못 읽었다(격리 리뷰 R4 F2). 칸이 아직 없는 롤 창은 to_jsonb 가 null 을 준다(아무도 더해지지 않는다).
const ownerAgentSql = (kind: string, alias: string, p: number): string => (kind === "goal"
  ? ` OR (${alias}.agent_id IS NOT NULL AND EXISTS (SELECT 1 FROM agent ag WHERE ag.id=${alias}.agent_id AND to_jsonb(ag)->>'member_id' = $${p}::text))`
  : "");
export async function canSeeRecord(q: Q, c: RecordCtx, kind: string, row: Row | null): Promise<boolean> {
  if (!row || row.visibility !== "members") return !!row;
  if (kind === "goal" && row.agent_id && c.member && (await q.one(`SELECT 1 FROM agent ag WHERE ag.id=$1 AND to_jsonb(ag)->>'member_id' = $2::text`, [row.agent_id, c.member]))) return true;
  return !!(await q.one(`SELECT 1 FROM record_audience ra WHERE ra.record_kind=$1 AND ra.record_id=$2 AND ${subjectSql("ra.subject_kind", "ra.subject_id", 3)}`, [kind, row.id, c.member]));
}
// 목록 조회에 붙이는 조건(별칭의 visibility 를 본다). $p 는 보는 사람의 구성원 id.
export const visSql = (_c: RecordCtx | null, kind: string, alias: string, p: number): string =>
  `(${alias}.visibility = 'open' OR EXISTS (SELECT 1 FROM record_audience ra WHERE ra.record_kind='${kind}' AND ra.record_id=${alias}.id AND ${subjectSql("ra.subject_kind", "ra.subject_id", p)})${ownerAgentSql(kind, alias, p)})`;
/**
 * 목적에 딸린 행(결정 · 검토 · 선)을 보는 사람의 공개범위로 거르는 조건 — 잠긴 목적에 딸린 것은 그 목적을 볼 수 있는 사람에게만, 목적이 없는 것은 누구에게나.
 *  alias 는 goal_id 칸이 있는 표의 별칭, $p 는 보는 사람의 구성원 id. 에이전트 자신의 실행도 그 실행을 돌리는 구성원의 공개범위를 따른다.
 */
export const goalVis = (c: RecordCtx | null, alias: string, p: number): string =>
  `(${alias}.goal_id IS NULL OR EXISTS (SELECT 1 FROM goal vg WHERE vg.id = ${alias}.goal_id AND ${visSql(c, "goal", "vg", p)}))`;
/** 질문을 보는 조건 — 옛 질문은 그 믿음의 자리를, 새 질문은 자기 공개범위를 따른다. members 는 물은 쪽 · 그 책임자 · 물음을 받은 사람이다. */
export const questionVis = (alias: string, p: number): string =>
  `(CASE WHEN ${alias}.belief_id IS NOT NULL THEN EXISTS (SELECT 1 FROM belief vb WHERE vb.id = ${alias}.belief_id AND ${visSql(null, "belief", "vb", p)})
     ELSE coalesce(to_jsonb(${alias})->>'visibility', 'open') = 'open' OR $${p}::text IN (${alias}.ask_whom, ${alias}.created_by)
       OR EXISTS (SELECT 1 FROM agent qa WHERE 'agent:' || qa.key = ${alias}.created_by AND $${p}::text IN (qa.sponsor_member, to_jsonb(qa)->>'member_id')) END)`;
/** 피드백을 보는 조건 — 질문의 답은 그 질문을, 뒤집은 결정의 이유는 그 결정을 볼 수 있는 사람과 쓴 사람만 본다. 그 밖의 피드백은 누구나 본다. */
export const feedbackVis = (alias: string, p: number): string => {
  const ref = (col: string): string => `(to_jsonb(${alias})->>'${col}')::bigint`;
  return `(${alias}.author_member = $${p}::text OR (
     (${ref("question_id")} IS NULL OR EXISTS (SELECT 1 FROM open_question vq WHERE vq.id = ${ref("question_id")} AND ${questionVis("vq", p)}))
     AND (${ref("decision_id")} IS NULL OR EXISTS (SELECT 1 FROM decision vd WHERE vd.id = ${ref("decision_id")} AND ${goalVis(null, "vd", p)}))))`;
};
//  자료(source)는 코어의 표 그대로 본다(v6/source-store sourceVisSql 과 같은 조건): visibility 가 'members' 면 source_member 에 그 구성원(또는 그 구성원의 팀)이 있어야 한다.
//  자료를 거르지 않는 맥락(src_all)에서도 $p 를 한 번은 가리킨다 — 안 쓰는 매개변수가 있으면 Postgres 가 문장을 받지 않는다.
export const srcVisSql = (c: RecordCtx, alias: string, p: number): string => (c.src_all
  ? `($${p}::text IS NULL OR TRUE)`
  : `(${alias}.source_id IS NULL OR EXISTS (SELECT 1 FROM source s WHERE s.id=${alias}.source_id AND (s.visibility IS DISTINCT FROM 'members' OR EXISTS (SELECT 1 FROM source_member sm WHERE sm.source_id=s.id AND ${subjectSql("sm.subject_kind", "sm.member_id", p)}))))`);

// ---------- 결정권: 누가 정하나 ----------
// 변경안 종류 → 결정 유형. 결정(decision)은 자기 area 를 그대로 쓴다.
export const AREA_OF_KIND: Readonly<Record<string, string>> = {
  goal_propose: "goal", goal_revise: "goal", goal_close: "goal", goal_objection: "goal", measure_set: "goal",
  metric_def_change: "metric_def", metric_retire: "metric_def", metric_link_change: "metric_link",
  boundary_change: "authority", right_change: "authority", agent_change: "authority", principle_promote: "authority",
  belief_add: "belief_adopt", belief_decision: "belief_adopt", belief_deprecate: "belief_adopt",
  principle_change: "principle",
};
// 에이전트가 스스로 확정하지 못하는 유형 — 자기 목적 · 자기를 재는 잣대 · 자기 권한. 결정권 표에 무엇이 적혀 있어도 사람이 판정한다.
export const NEVER_SOLE: ReadonlySet<string> = new Set(["goal", "metric_def", "authority"]);

export interface Gate { tier: string; right: Row | null; defaulted: boolean; forced: boolean; ratifier: string | null; monitor: string | null }
export async function gate(q: Q, agent: Row, area: string, { change = false }: { change?: boolean } = {}): Promise<Gate> {
  const r = await rightFor(q, agent.id, area);
  let tier: string = r?.tier ?? "pre_approval";
  const forced = change && NEVER_SOLE.has(area) && (tier === "sole" || tier === "post_review");
  if (forced) tier = "pre_approval";
  return { tier, right: r, defaulted: !r, forced, ratifier: tier === "pre_approval" ? humanJudge(r?.tier === "pre_approval" ? r.ratifier : null, area, agent.sponsor_member) : null, monitor: r?.monitor ?? null };
}
/**
 * 승인 주체 — 결정권에 적힌 주체, 없으면 책임자. 자기 목적 · 잣대 · 권한(NEVER_SOLE)의 변경은 승인 주체가 에이전트(agent:<key>)로 적혀 있어도
 *  사람(책임자)이 판정한다 — 두 에이전트가 서로의 승인 주체가 되어 서로의 권한을 넓히는 길을 막는다.
 */
export function humanJudge(ratifier: string | null | undefined, area: string | undefined, sponsor: string): string {
  if (!ratifier) return sponsor;
  return area && NEVER_SOLE.has(area) && String(ratifier).startsWith("agent:") ? sponsor : ratifier;
}

// 대기 중인 변경안을 누가 판정하나 — 결정권 표의 승인 주체 → 에이전트의 책임자 → 목적의 책임자 → 관리자.
export async function judgeOf(q: Q, cr: Row): Promise<string> {
  if (cr.kind==="agent_change" && cr.payload?.create && needsDutyNodeApproval(null,cr.payload.create)) return "role:admin";
  if (cr.kind === "agent_change" && cr.payload?.recommendation && cr.payload?.create) return "role:admin";
  const agent = cr.agent_id ? await q.one(`SELECT * FROM agent WHERE id=$1`, [cr.agent_id]) : null;
  if (agent) {
    let area: string | undefined = AREA_OF_KIND[cr.kind];
    if (cr.kind === "decision_approval") area = (await q.one(`SELECT area FROM decision WHERE id=$1`, [cr.target_id]))?.area;
    if (cr.kind === "right_change") {             // 승인 주체가 있는 유형의 결정권은 그 승인 주체가 바꾼다
      const cur = await rightFor(q, agent.id, cr.payload?.area);
      return humanJudge(cur?.ratifier, "authority", agent.sponsor_member);
    }
    //  #5827 2단계 — 바깥 앱 쓰기 범위(회사 봇으로 어느 채널에 쓰나)는 관리자가 판정한다 — 수집기의 채널 고르기와 같다(대표 결정 3).
    //   책임자 혼자 정하면 자기가 없는 비공개 채널에 회사 봇 이름으로 쓰게 할 수 있다(격리 리뷰 2단계 R1 F9).
    if (cr.kind === "agent_change" && cr.payload?.patch && Object.prototype.hasOwnProperty.call(cr.payload.patch, "writes")) return "role:admin";
    //  #6666 — 도는 컴퓨터를 바꾸면 그 컴퓨터의 셸을 쓰게 된다. 책임자 혼자 정하지 않는다. 모델 · 생각 깊이만 바꾸는 것은 종전대로 책임자가 정한다.
    if (cr.kind === "agent_change" && cr.payload?.patch && "run_setup" in cr.payload.patch && withChoice(agent.run_setup, cr.payload.patch.run_setup).node !== runChoiceOf(agent.run_setup).node) return "role:admin";
    if (cr.kind === "agent_change" && cr.payload?.patch && needsDutyNodeApproval(agent,cr.payload.patch)) return "role:admin";
    // 관리자가 끈 슬랙 호출을 다시 켜는 일은 관리자가 판정한다.
    if (cr.kind === "agent_change" && cr.payload?.slack_rule?.admin) return "role:admin";
    //  #6666 — 기본 에이전트의 이름 · 맡은 역할은 구성원 모두의 세션 첫머리에도 실린다(org/delivery/publish). 공통 문구를 고치는 것과 같은 일이라, 그것과 같이 관리자가 판정한다.
    if (cr.kind === "agent_change" && cr.payload?.patch && ["name", "charter_md"].some((k) => k in cr.payload.patch) && (await (await import("./default-agent.js")).isDefaultAgent(q, agent.id))) return "role:admin";
    const r = area ? await rightFor(q, agent.id, area) : null;
    return humanJudge(r?.tier === "pre_approval" ? r.ratifier : null, area, agent.sponsor_member);
  }
  if (cr.target_kind === "goal" && cr.target_id) {
    const g = await q.one(`SELECT sponsor_member, owner_member FROM goal WHERE id=$1`, [cr.target_id]);
    if (g?.sponsor_member || g?.owner_member) return g.sponsor_member ?? g.owner_member;
  }
  if (cr.target_kind === "metric" && cr.target_id) {    // 지표를 쓰는 목적의 책임자가 한 사람이면 그 사람
    const s = await q.all(`SELECT DISTINCT g.sponsor_member FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id
                            WHERE gm.metric_id=$1 AND gm.status='active' AND g.status IN ('agreed','active') AND g.sponsor_member IS NOT NULL`, [cr.target_id]);
    if (s.length === 1) return s[0].sponsor_member;
  }
  //  여기까지 온 것은 관리자가 판정한다 — 새 에이전트를 만드는 것도 그렇다(책임자가 아직 없다. 만들면서 고른 컴퓨터도 이 판정을 거친다).
  return "role:admin";
}

// ---------- 변경안: 내기 · 판정 · 반영 ----------
/** 기본 에이전트를 물러나게 하려 할 때의 거절 — 낼 때(agent_define)와 반영할 때(applyChange) 둘 다 본다. */
export const DEFAULT_KEEPS = "기본 에이전트는 물러나게 할 수 없다 — 이 워크스페이스의 대화가 맡길 곳을 잃는다. 잠시 쉬게 하려면 단계를 paused(멈춤)로 바꾼다";
/** 팀 랜딩 온보딩이 새 에이전트를 확정할 때 남기는 말 — 그 온보딩이 만든 에이전트인지 나중에 이 말로 알아본다(default-agent.ts). 바꾸면 이미 만든 것을 못 알아본다. */
export const ONBOARDING_CREATE_NOTE = "팀 랜딩 온보딩 도구가 기본 팀 에이전트를 바로 확정(관리자가 그 도구를 불렀다)";
export interface ProposeArgs {
  kind: string; target_kind?: string | null; target_id?: unknown; payload?: Row; reason?: string | null; agent?: Row | null;
  decision_id?: unknown; review_id?: unknown; task_id?: unknown; apply?: boolean; noAuto?: boolean;
  /** 에이전트가 자기 일정만 바꾸는 변경인가(#6802 tools-write.ownSchedule) — by 가 있으면 그 이름으로 바로 확정하고, 없으면 why 를 붙여 판정을 기다린다. */
  own_schedule?: { by: string | null; why: string; self?: boolean; duty?: string } | null;
}
/** 에이전트가 스스로 바꾼 일정을 확정한 이름 — 사람이 끈 것과 스스로 끈 것을 이 이름으로 가른다(tools-write.ownSchedule). 바꾸면 스스로 끈 리듬을 못 알아본다. */
export const OWN_SCHEDULE_REVIEWER = "policy:own-schedule";
/**
 * 뒤에 더한 칸과 함께 넣는다 — 값이 없으면(null · undefined) 그 칸을 넣지 않는다(옛 스키마에서도 그대로 넣힌다).
 *  값이 있으면 그 칸 없이 넣지 않는다: 칸 캐시가 낡았으면(schemaGap) 그대로 던져 call() 이 캐시를 다시 읽고 한 번 더 부르게 하고, DB 에 정말 없으면(롤 창)
 *  실패로 둔다 — 조종한 사람을 말없이 버리면 «에이전트가 스스로 낸 것» 과 구분되지 않아 결정권 막기가 그 행에서 풀린다(격리 리뷰 4단계 R2 N4).
 */
export async function insWithOptional(q: Q, table: string, row: Row, optional: Row): Promise<Row> {
  const extra = Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined && v !== null));
  return q.ins(table, Object.keys(extra).length ? { ...row, ...extra } : row);
}

/** 길면 자르고 줄였다고 밝힌다(전문은 원래 자리에 있다). */
export const clip = (text: unknown, max: number): string => { const t = String(text ?? "").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
/**
 * 사람이 에이전트의 결정을 뒤집은 이유를 그 에이전트의 피드백으로 남긴다 — 다음 실행에 한 번 전한다. 판정과 같은 트랜잭션이다.
 *  판정한 쪽이 사람이 아니거나 이유가 없으면, 사람이 대화에서 낸 결정이면 남기지 않는다. 같은 결정에 같은 글은 한 번만 남긴다.
 */
export async function tellOverride(q: Q, c: RecordCtx, d: Row | null, by: string, what: string, why: unknown): Promise<boolean> {
  if (c.agent || !c.member || by !== String(c.member) || !d?.agent_id || d.steered_by || !String(why ?? "").trim()) return false;
  const body = clip(`결정 «${clip(d.title, 200)}» — ${what}\n이유: ${String(why).trim()}`, FEEDBACK_MAX);
  if (await q.one(`SELECT 1 AS x FROM agent_feedback f WHERE f.agent_id=$1 AND f.body_md=$2 AND to_jsonb(f)->>'decision_id'=$3::text`, [d.agent_id, body, d.id])) return false;
  //  표를 고치기 전에도 판정은 된다. 그때는 어느 결정인지 적을 칸이 없어 공개범위를 걸 수 없으므로, 볼 사람을 정해 둔 목적의 결정이면 남기지 않는다.
  const linked = await hasColumn(q, "agent_feedback", "decision_id");
  if (!linked && (await q.one(`SELECT 1 AS x FROM goal WHERE id=$1 AND visibility='members'`, [d.goal_id ?? null]))) return false;
  await insWithOptional(q, "agent_feedback", { agent_id: d.agent_id, author_member: by, body_md: body, created_at: c.now }, linked ? { decision_id: d.id } : {});
  return true;
}

/** 뒤에 더한 칸이 DB 에 있나 — 새 서버가 먼저 뜨고 표를 고치기까지(롤 창)는 없다. */
export const hasColumn = async (q: Q, table: string, col: string): Promise<boolean> =>
  !!(await q.one(`SELECT 1 AS x FROM pg_attribute WHERE attrelid=to_regclass($1) AND attname=$2 AND NOT attisdropped`, [table, col]));
/** 그 칸 없이는 적을 수 없는 기록 — 아직 없으면 «준비 중» 으로 알린다. */
export async function needColumn(q: Q, table: string, col: string): Promise<void> {
  if (!(await hasColumn(q, table, col))) throw new HttpError(503, "새 버전을 적용하는 중이라 지금은 저장할 수 없습니다. 잠시 뒤 다시 시도해 주세요.", { body: { code: "not_ready" } });
}

/** 이 변경이 «기본 에이전트의 요청 관계에 바깥 사람을 더하는 것» 하나뿐인가 — 다른 칸을 함께 고치거나, 다른 에이전트이거나, 있던 관계를 빼면 아니다. */
async function onlyOpensExternal(q: Q, agentId: unknown, payload: Row | undefined): Promise<boolean> {
  const patch = payload?.patch as Row | undefined;
  if (!patch || Object.keys(patch).length !== 1 || !Array.isArray(patch.requesters)) return false;
  const [{ isDefaultAgent }, { effectiveRequesters }] = await Promise.all([import("./default-agent.js"), import("./agent-spec.js")]);
  if (!(await isDefaultAgent(q, agentId))) return false;
  const a = await q.one(`SELECT requesters FROM agent WHERE id = $1`, [agentId]);
  const keys = (xs: ReadonlyArray<{ kind: string; id?: string }>): string => xs.map((x) => `${x.kind}:${x.id ?? ""}`).sort().join("|");
  const before = effectiveRequesters(a?.requesters).filter((x) => x.kind !== "external");
  return keys(patch.requesters) === keys([...before, { kind: "external" }]);
}

/** 바로 확정을 요청한 사람에게만 적용한다. 미리보기에서도 같은 조건에서 같은 거절 사유를 돌려준다. */
export async function humanMayApply(c: RecordCtx, judge: string, onboarding = false): Promise<boolean> {
  if (c.surface !== "web") {
    // 내부 온보딩은 요청자 칸을 생략한다. 인증 계층이 null을 보냈다면 본인의 요청임을 확인하지 못했다.
    const ownRequest = !!c.member && (c.asker === undefined || c.asker === c.member);
    const adminSession = c.surface === "mcp" && !!c.admin && ownRequest && !c.agent
      && !c.steered_by && !c.self_run && c.agent_job_id == null;
    if (!adminSession) fail("human_only", "바로 확정은 화면이나 관리자의 대화 세션에서 된다 — 이 세션은 해당하지 않는다. apply 없이 내면 변경안으로 남는다");
    if (!onboarding && !(await recordSessionApplyEnabled())) {
      fail("human_only", "이 워크스페이스는 조직 설정 «관리자 세션의 바로 확정» 이 꺼져 있어 세션에서 바로 확정하지 못한다 — 관리자가 「에이전트 ▸ 판정함」 위에서 켤 수 있다. apply 없이 내면 변경안으로 남는다");
    }
  }
  return !!c.admin || c.member === judge;
}

export async function propose(q: Q, c: RecordCtx, { kind, target_kind, target_id, payload, reason, agent, decision_id, review_id, task_id, apply, noAuto, own_schedule }: ProposeArgs): Promise<Row> {
  const via = viaOf(c), by = actorOf(c), steered = steeredBy(c);
  const who = agent ?? c.agent;
  const newNode = kind==="agent_change" && needsDutyNodeApproval(payload?.create ? null : who ?? null,payload?.create ?? payload?.patch ?? {});
  let g: Gate | null = null;
  if (via === "agent" && kind !== "decision_approval" && who) {
    g = await gate(q, who, AREA_OF_KIND[kind], { change: true });
    if (g.tier === "forbidden") fail("forbidden", `이 에이전트에게 '${AREA_OF_KIND[kind]}' 유형의 변경은 금지돼 있다(결정권 ${g.right?.id}). 사람에게 넘긴다`);
  }
  const cr = await insWithOptional(q, "change_request", { kind, target_kind, target_id, payload, reason, proposed_by: by, proposed_via: via,
    agent_id: who?.id ?? null, decision_id, review_id, task_id, created_at: c.now }, { steered_by: steered });
  //  대화에서 사람이 에이전트로 낸 변경안은 결정권의 바로 확정을 타지 않는다 — 판정을 받는다(격리 리뷰 4단계 R1 F1).
  if (via === "agent" && !newNode && !own_schedule?.duty && !noAuto && !steered && g && g.right && (g.tier === "sole" || g.tier === "post_review")) {
    const r = await review(q, c, cr, { action: "approve", by: `right:${g.right.id}`, note: g.tier === "sole" ? "단독 결정 층" : "사후 검증 층 — 감시 주체가 뒤에 본다" });
    return { change_request_id: cr.id, by_right: g.right.id, tier: g.tier, monitor: g.monitor, ...r, status: "applied" };
  }
  //  (#6802) 자기 일정(때 · 켬 · 끔)은 판정을 기다리지 않는다. 책임자가 권한 유형을 «사전 승인» 으로 적어 두었으면 그대로 기다린다 — 스스로 바꾸지 못하게 하는 스위치다(«금지» 는 위에서 이미 막혔다).
  if (via === "agent" && !newNode && own_schedule?.by && g?.right?.tier !== "pre_approval") {
    const r = await review(q, c, cr, { action: "approve", by: own_schedule.by, note: own_schedule.why, schedule_only: { self: own_schedule.self === true, duty: own_schedule.duty } });
    if (own_schedule.duty) return { change_request_id: cr.id, ...r, status: "applied", note: own_schedule.why };
    return { change_request_id: cr.id, ...r, status: "applied", note: own_schedule.self ? "일정을 바꿨다 — 판정을 기다리지 않는다. 바꾼 때는 네가 마지막으로 일을 시작한 때에서 한 시간이 지난 뒤의 첫 때부터 돈다" : "일정을 바꿨다 — 판정을 기다리지 않는다" };
  }
  const judge = await judgeOf(q, cr);
  if (via === "human" && apply) {                 // 사람이 «바로 확정» — 그 변경의 판정 주체이거나 관리자일 때만
    //  화면(web)에서 한다. (#6107) 조직 설정 «관리자 세션의 바로 확정» 이 켜진 워크스페이스에서는 관리자의 대화 세션(에이전트로 일하지 않는 세션)도 —
    //   사람이 세션에 시킨 변경을 판정함에서 한 번 더 누르지 않게(상민 2026-12-11 «사람이 일일히 판정이 의무인 건 너무 별로»). 에이전트의 실행은 이 갈래에 오지 않는다(via agent).
    const fromSession = c.surface !== "web";
    //  (#6584) 팀 랜딩 온보딩 도구가 만드는 기본 팀 에이전트 — 새로 만드는 것 하나만 조직 설정 없이 확정한다(RecordCtx.team_onboarding 머리말).
    const onboardingCreate = fromSession && c.team_onboarding === true && kind === "agent_change" && !!payload?.create && !target_id;
    //  (#6666) 기본 에이전트가 이미 있는 워크스페이스의 온보딩 — 새로 만들지 않고 그 에이전트가 «바깥 사람» 의 요청도 받게만 한다(사람이 그 자리에서 동의했다). 그 한 가지뿐이다.
    const onboardingOpen = fromSession && c.team_onboarding === true && kind === "agent_change" && !!target_id && (await onlyOpensExternal(q, target_id, payload));
    if (await humanMayApply(c, judge, onboardingCreate || onboardingOpen)) {
      const r = await review(q, c, cr, { action: "approve", by: String(c.member),
        note: onboardingCreate ? ONBOARDING_CREATE_NOTE : onboardingOpen ? "팀 랜딩 온보딩 도구가 기본 에이전트의 바깥 사람 요청을 켬(관리자가 안내를 듣고 동의했다)"
          : fromSession ? "관리자가 대화 세션에서 바로 확정(조직 설정 «관리자 세션의 바로 확정»)" : "낸 사람이 바로 확정" });
      return { change_request_id: cr.id, ...r, status: "applied", ...(fromSession ? { confirmed_via: onboardingCreate || onboardingOpen ? "team_onboarding" : "session" } : {}) };
    }
    return { change_request_id: cr.id, status: "proposed", judge, note: "이 변경의 판정 주체가 아니어서 바로 확정하지 않고 판정을 기다린다" };
  }
  return { change_request_id: cr.id, status: "proposed", judge, tier: g?.tier ?? null,
    note: steered && g?.right && (g.tier === "sole" || g.tier === "post_review") ? "대화에서 사람이 이 에이전트로 낸 변경안은 결정권의 바로 확정을 쓰지 않는다 — 판정을 기다린다"
      : own_schedule && !own_schedule.by ? own_schedule.why
      : g?.forced ? "이 유형은 에이전트가 스스로 확정하지 못한다 — 사람의 판정을 기다린다" : g?.defaulted ? "이 유형에 정해진 결정권이 없어 사전 승인으로 처리했다" : undefined };
}

export interface ReviewArgs { action: "approve" | "reject"; by: string; note?: string | null; edits?: Row; /** 때 · 켬 · 끔만 바꾸는 확정(#6802) — 바뀐 리듬의 정기 작업 행만 맞춘다. */ schedule_only?: { self: boolean; duty?: string } }
export async function review(q: Q, c: RecordCtx, cr: Row, { action, by, note, edits = {}, schedule_only }: ReviewArgs): Promise<Row> {
  if (cr.status !== "proposed") fail("bad_state", `변경안 ${cr.id} 는 이미 ${cr.status} 상태다`);
  if (action === "reject") {
    if (!note) fail("reason_required", "반려에는 이유를 적는다 — 그 이유가 다음 판단의 재료가 된다");
    await q.upd("change_request", { id: cr.id }, { status: "rejected", reviewed_by: by, reviewed_at: c.now, decision_note: note });
    const p: Row = cr.payload ?? {};
    let next: string | undefined;
    if ((cr.kind === "belief_add" || cr.kind === "belief_decision") && p.candidate_id) {
      const cand = await q.upd("belief_candidate", { id: p.candidate_id }, { status: "rejected", decided_by: by, decided_at: c.now, decision_reason: note, change_request_id: cr.id });
      if (cr.kind === "belief_add" && cand) await q.upd("belief", { id: cand.belief_id }, { status: "deprecated" });
    } else if (cr.kind === "decision_approval") {
      const d = await q.upd("decision", { id: cr.target_id }, { status: "rejected", overridden: true, override_reason_md: note, approver: by, updated_at: c.now });
      if (await tellOverride(q, c, d, by, "승인하지 않았습니다.", note)) next = "이유를 에이전트의 다음 실행에 전한다";
    } else if (cr.kind === "goal_propose") {
      await q.upd("goal", { id: cr.target_id }, { status: "dropped", close_note: note, updated_at: c.now });
    }
    return { status: "rejected", next };
  }
  const applied = await applyChange(q, c, cr, by, edits, note ?? null, schedule_only);
  await q.upd("change_request", { id: cr.id }, { status: "applied", reviewed_by: by, reviewed_at: c.now, applied_at: c.now, decision_note: note });
  const rel = await q.ins("state_release", { change_request_id: cr.id, note: applied.note, released_at: c.now });
  return { status: "applied", release_id: rel.id, ...applied.out };
}

/** 판의 지지 · 반박 수를 다시 센다 — 같은 뿌리(lineage_key)의 근거는 한 번만. */
export async function recount(q: Q, versionId: unknown): Promise<void> {
  await q.all(`UPDATE belief_version v SET
      support_n = (SELECT count(DISTINCT coalesce(e.lineage_key, 'e:' || e.id)) FROM belief_evidence e
                    WHERE (e.version_id = v.id OR e.candidate_id = v.candidate_id) AND e.counted AND e.status = 'active' AND e.stance = 'support'),
      refute_n  = (SELECT count(DISTINCT coalesce(e.lineage_key, 'e:' || e.id)) FROM belief_evidence e
                    WHERE (e.version_id = v.id OR e.candidate_id = v.candidate_id) AND e.counted AND e.status = 'active' AND e.stance = 'refute')
    WHERE v.id = $1`, [versionId]);
  q.note("belief_version", ["support_n", "refute_n"]);
}

export async function insertMeasure(q: Q, goalId: unknown, m: Row, crId: unknown, now: string): Promise<Row> {
  const metric = await metricByKey(q, m.metric);
  return q.ins("goal_measure", { goal_id: goalId, metric_id: metric.id, role: m.role ?? "primary", proxy_rationale_md: m.proxy_rationale_md,
    baseline: m.baseline, target: m.target, low: m.low, high: m.high, direction: m.direction, due_on: m.due_on, milestones: m.milestones,
    target_rule_md: m.target_rule_md, change_request_id: crId, created_at: now });
}

// 잠긴 자료만을 근거로 채택한 믿음은 그 자료를 볼 수 있는 사람만 읽는다(여러 자료면 모두 볼 수 있는 사람만).
async function narrowBeliefVisibility(q: Q, beliefId: unknown, candidateId: unknown): Promise<boolean> {
  const ev = await q.all(`SELECT e.source_id, s.visibility FROM belief_evidence e LEFT JOIN source s ON s.id = e.source_id
                           WHERE e.candidate_id = $1 AND e.stance <> 'context'`, [candidateId]);
  if (!ev.length || ev.some((e) => !e.source_id || e.visibility !== "members")) return false;
  const ids = [...new Set(ev.map((e) => Number(e.source_id)))];
  const members = await q.all(`SELECT subject_kind, member_id FROM source_member WHERE source_id = ANY($1::int[]) AND subject_kind IN ('member','team')
                                GROUP BY subject_kind, member_id HAVING count(DISTINCT source_id) = $2`, [ids, ids.length]);
  await q.upd("belief", { id: beliefId }, { visibility: "members" });
  for (const m of members) await q.all(`INSERT INTO record_audience (record_kind, record_id, subject_kind, subject_id) VALUES ('belief', $1, $2, $3) ON CONFLICT DO NOTHING`, [beliefId, m.subject_kind, m.member_id]);
  q.note("record_audience", ["record_kind", "record_id", "subject_kind", "subject_id"]);
  return true;
}

// 판에 남기는 한 줄 설명에 쓰는 말(화면의 «달라진 것» 이 그대로 보여 준다 — 그래서 번호가 아니라 내용으로 적는다)
const quote = (text: unknown, max = 60): string => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return `«${t.length > max ? `${t.slice(0, max)}…` : t}»`; };
export const TIER_KO: Readonly<Record<string, string>> = { forbidden: "금지", pre_approval: "사전 승인", post_review: "사후 검증", sole: "단독 결정" };
const CLOSED_KO: Readonly<Record<string, string>> = { superseded: "새 판으로 바뀜", refuted: "틀린 것으로 판정", stale: "낡음" };
const SETTING_KO: Readonly<Record<string, string>> = { instructions_md: "일하는 방식", tools: "손발", like_member: "손발", tools_off: "손발", routines: "리듬", run_setup: "모델 · 컴퓨터" };
export const STAGE_KO: Readonly<Record<string, string>> = { learning: "파악하는 중", probation: "수습", working: "일하는 중", paused: "멈춤", retired: "물러남" };
const GOAL_END_KO: Readonly<Record<string, string>> = { closed: "닫음", dropped: "버림", carried_over: "다음 기간으로 넘김" };
/** 목적의 지표를 고칠 때 바꿀 수 있는 칸 — 도구 정의(measures_change)가 약속한 것만. 그 밖의 칸(goal_id · metric_id · status …)은 변경안에 실려도 쓰지 않는다. */
export const MEASURE_PATCH = ["baseline", "target", "low", "high", "direction", "due_on", "milestones", "target_rule_md", "proxy_rationale_md"] as const;
/**
 * 변경안이 번호로 가리키는 행이 «그 변경안의 대상에 속하는가» — 제안할 때와 반영할 때 둘 다 본다.
 *  목적 A 의 변경안이 목적 B 의 지표를 고치거나, 한 에이전트의 변경안이 다른 에이전트의 선 · 원칙을 내리지 못하게 한다(판정하는 사람은 변경안의 글만 본다).
 *  where 는 이 파일이 적는 고정 글이고, 값은 전부 매개변수로 간다.
 */
export async function assertOwned(q: Q, table: "goal_measure" | "boundary" | "principle", ids: readonly unknown[], where: string, params: readonly unknown[], what: string): Promise<void> {
  for (const id of ids) {
    if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) fail("invalid", `${what}의 번호 '${String(id)}' 가 수가 아니다`);
    if (!(await q.one(`SELECT 1 AS ok FROM ${table} WHERE id=$1 AND ${where}`, [id, ...params]))) fail("invalid", `${what} ${id} 은(는) 이 변경안의 대상에 속하지 않는다`);
  }
}
const GOAL_PATCH = ["statement", "criteria_md", "rationale_md", "expectation", "period_start", "period_end", "review_every", "visibility", "sponsor_member", "kind"] as const;

// 반영 — 판정이 난 변경안의 내용을 표에 옮긴다. 목적 · 목표치 · 계산법 · 경계 · 결정권 · 믿음 · 원칙이 바뀌는 길은 여기 하나다.
export async function applyChange(q: Q, c: RecordCtx, cr: Row, by: string, edits: Row, note: string | null, schedule_only?: { self: boolean; duty?: string }): Promise<{ out: Row; note: string }> {
  const p: Row = cr.payload ?? {}, now = c.now, out: Row = {};
  const setBefore = (before: unknown): Promise<Row | null> => q.upd("change_request", { id: cr.id }, { payload: { ...p, before } });
  let msg: string = cr.kind;
  switch (cr.kind) {
    case "goal_propose": {
      const g = (await q.one(`SELECT * FROM goal WHERE id=$1`, [cr.target_id])) ?? fail("not_found", `목적 ${cr.target_id} 없음`);
      if (g.status !== "proposed") fail("bad_state", `목적 ${g.id} 는 이미 ${g.status} 상태다`);
      const later = g.period_start && new Date(g.period_start) > new Date(now);
      await q.upd("goal", { id: g.id }, { status: later ? "agreed" : "active", agreed_at: now, updated_at: now });
      msg = `목적에 합의 — ${quote(g.statement)}`; break;
    }
    case "goal_revise": case "goal_objection": case "measure_set": {
      const g = (await q.one(`SELECT * FROM goal WHERE id=$1`, [cr.target_id])) ?? fail("not_found", `목적 ${cr.target_id} 없음`);
      const before: { goal: Row; measures: Array<Row | null> } = { goal: pick(g, Object.keys(p.patch ?? {})), measures: [] };
      const patch = { ...pick(p.patch ?? {}, GOAL_PATCH), ...pick(edits.patch ?? {}, GOAL_PATCH) };
      if (Object.keys(patch).length) await q.upd("goal", { id: g.id }, { ...patch, updated_at: now });
      for (const m of (p.measures_add ?? []) as Row[]) await insertMeasure(q, g.id, m, cr.id, now);
      await assertOwned(q, "goal_measure", [...((p.measures_change ?? []) as Row[]), ...((p.measures_drop ?? []) as Row[])].map((m) => m.id), "goal_id = $2", [g.id], "지표(goal_measure)");
      for (const m of (p.measures_change ?? []) as Row[]) {
        before.measures.push(await q.one(`SELECT id, baseline::float8 AS baseline, target::float8 AS target, low::float8 AS low, high::float8 AS high, due_on::text AS due_on FROM goal_measure WHERE id=$1`, [m.id]));
        await q.upd("goal_measure", { id: m.id }, { ...pick(m, MEASURE_PATCH), change_request_id: cr.id });
      }
      for (const m of (p.measures_drop ?? []) as Row[]) await q.upd("goal_measure", { id: m.id }, { status: "dropped", dropped_note: m.note, change_request_id: cr.id });
      for (const l of (p.links_add ?? []) as Row[]) {
        if (l.measure_id != null) await assertOwned(q, "goal_measure", [l.measure_id], "goal_id = $2", [l.to_goal_id], "위쪽 목적의 지표(goal_measure)");
        await insWithOptional(q, "goal_link", { from_goal_id: g.id, to_goal_id: l.to_goal_id, kind: l.kind, measure_id: l.measure_id, belief_id: l.belief_id, created_at: now }, { basis_md: l.basis_md });
      }
      if (g.status === "proposed") {      // 처음 제안이 고친 내용으로 확정됐다 → 대기 중이던 처음 제안의 변경안을 닫는다
        await q.upd("goal", { id: g.id }, { status: "active", agreed_at: now });
        for (const o of await q.all(`SELECT id FROM change_request WHERE target_kind='goal' AND target_id=$1 AND kind='goal_propose' AND status='proposed'`, [g.id]))
          await q.upd("change_request", { id: o.id }, { status: "withdrawn", decision_note: `변경안 ${cr.id} 의 내용으로 확정` });
      }
      await setBefore(before);
      msg = cr.kind === "goal_objection" ? "이의를 받아들여 목적을 고침" : cr.kind === "measure_set" ? "목적의 지표 · 목표치를 고침" : "목적을 고침"; break;
    }
    case "goal_close": {
      await q.upd("goal", { id: cr.target_id }, { status: p.status, closed_at: now, close_note: p.note, updated_at: now });
      msg = `목적을 ${GOAL_END_KO[p.status]}`; break;
    }
    case "metric_def_change": {
      const cur = await openDef(q, p.metric_id);
      if (cur) await q.upd("metric_def", { id: cur.id }, { valid_to: now });
      //  정한 신원은 변경안을 낸 쪽이다 — 시스템이 재는 계산법은 실행기가 이 신원의 권한으로 돌린다(#5827 3단계).
      const nd = await insertMetricDef(q, { metric_id: p.metric_id, ...pick(p.def, ["kind", "source", "query_sql", "how_md", "grain", "measured_by"]),
        valid_from: now, change_note: p.change_note, change_request_id: cr.id, created_at: now, defined_by: cr.proposed_by });
      if ((p.def?.measured_by ?? "system") === "system") await ensureMeasureCron(q, String(cr.proposed_by ?? "system"));
      await setBefore({ metric_def_id: cur?.id ?? null });
      out.metric_def_id = nd.id; msg = `지표 ${quote((await q.one(`SELECT label FROM metric WHERE id=$1`, [p.metric_id]))?.label)} 의 계산법을 바꿈`; break;
    }
    case "metric_link_change": {
      for (const l of (p.add ?? []) as Row[]) await insWithOptional(q, "metric_link", { ...pick(l, ["from_metric_id", "to_metric_id", "kind", "formula", "belief_id", "expected_lag_days"]), change_request_id: cr.id, created_at: now }, { basis_md: l.basis_md });
      for (const id of (p.retire ?? []) as unknown[]) await q.upd("metric_link", { id }, { status: "retired", change_request_id: cr.id });
      msg = "지표 사이의 연결을 고침"; break;
    }
    case "metric_retire": {
      await q.upd("metric", { id: p.metric_id }, { status: "retired", retired_note: p.note });
      const cur = await openDef(q, p.metric_id);
      if (cur) await q.upd("metric_def", { id: cur.id }, { valid_to: now });
      msg = `지표 ${quote((await q.one(`SELECT label FROM metric WHERE id=$1`, [p.metric_id]))?.label)} 을(를) 내림`; break;
    }
    case "boundary_change": {
      for (const b of (p.add ?? []) as Row[]) await q.ins("boundary", { ...pick(b, ["agent_id", "goal_id", "statement", "risk_md", "severity"]), status: "active", valid_from: now, change_request_id: cr.id, created_by: by, created_at: now });
      await assertOwned(q, "boundary", ((p.retire ?? []) as Row[]).map((b) => b.id), "agent_id IS NOT DISTINCT FROM $2::bigint", [cr.agent_id ?? null], "선(boundary)");
      for (const b of (p.retire ?? []) as Row[]) await q.upd("boundary", { id: b.id }, { status: "retired", valid_to: now });
      msg = (p.add ?? []).length ? `넘으면 안 되는 선을 더함 — ${quote((p.add as Row[])[0].statement)}${(p.add ?? []).length > 1 ? ` 외 ${(p.add ?? []).length - 1}` : ""}` : "넘으면 안 되는 선을 내림"; break;
    }
    case "right_change": {
      const cur = await rightFor(q, p.agent_id, p.area);
      if (cur) await q.upd("decision_right", { id: cur.id }, { valid_to: now });
      const nr = await q.ins("decision_right", { ...pick(p, ["agent_id", "area", "tier", "ratifier", "monitor", "limits", "basis_md"]), valid_from: now, change_request_id: cr.id, created_by: by, created_at: now });
      await setBefore(cur ? pick(cur, ["id", "tier", "ratifier", "monitor", "limits"]) : null);
      out.right_id = nr.id; msg = `결정권 ${p.area}: ${cur ? TIER_KO[cur.tier] : "정해지지 않음"} → ${TIER_KO[p.tier]}`; break;
    }
    case "belief_add": case "belief_decision": {
      const cand = p.candidate_id ? await q.one(`SELECT * FROM belief_candidate WHERE id=$1`, [p.candidate_id]) : null;
      const b = (await q.one(`SELECT * FROM belief WHERE id=$1`, [cand?.belief_id ?? p.belief_id])) ?? fail("not_found", `믿음 ${cand?.belief_id ?? p.belief_id} 없음`);
      if (b.status === "proposed") await q.upd("belief", { id: b.id }, { status: "active" });
      msg = `믿음의 자리를 엶 — ${quote(b.question)}`;
      if (!cand) break;
      if (cand.status !== "pending") fail("bad_state", `후보 ${cand.id} 는 이미 ${cand.status} 상태다`);
      if (p.action === "duplicate") {
        await q.upd("belief_candidate", { id: cand.id }, { status: "duplicate", duplicate_of: p.duplicate_of, decided_by: by, decided_at: now, decision_reason: note ?? cr.reason, change_request_id: cr.id });
        msg = `믿음의 후보를 중복으로 판정 — ${quote(cand.claim)}`; break;
      }
      const cur = await openVersion(q, b.id);
      const closeAs: string = edits.close_current_as ?? p.close_current_as ?? "superseded";
      if (cur) await q.upd("belief_version", { id: cur.id }, { valid_to: now, closed_as: closeAs, close_note: edits.close_note ?? p.close_note ?? cr.reason });
      await q.upd("belief_candidate", { id: cand.id }, { status: "adopted", decided_by: by, decided_at: now, decision_reason: note ?? cr.reason, change_request_id: cr.id });
      const v = await q.ins("belief_version", { belief_id: b.id, candidate_id: cand.id, state: cand.state, claim: edits.claim ?? cand.claim,
        confidence: edits.confidence ?? cand.confidence, last_tested_at: p.tested_at, valid_from: now, change_request_id: cr.id, created_by: by, created_at: now });
      await recount(q, v.id); if (cur) await recount(q, cur.id);
      for (const oq of await q.all(`SELECT id FROM open_question WHERE belief_id=$1 AND status IN ('open','asked')`, [b.id]))
        if (String(p.answers_question_id) === String(oq.id)) await q.upd("open_question", { id: oq.id }, { status: "answered", answer_candidate_id: cand.id, closed_at: now });
      out.narrowed = await narrowBeliefVisibility(q, b.id, cand.id);
      await adoptBelief(q,b.id,by);
      out.belief_version_id = v.id; out.closed_version_id = cur?.id ?? null;
      msg = cur ? `믿음을 고침 — ${quote(v.state === "unknown" ? "모름" : v.claim)}(앞의 것은 ${CLOSED_KO[closeAs]})` : `믿음을 받아들임 — ${quote(v.state === "unknown" ? "모름" : v.claim)}`; break;
    }
    case "belief_deprecate": {
      await q.upd("belief", { id: p.belief_id }, { status: "deprecated" });
      const cur = await openVersion(q, p.belief_id);
      if (cur) await q.upd("belief_version", { id: cur.id }, { valid_to: now, closed_as: "stale", close_note: p.note });
      await adoptBelief(q,p.belief_id,by);
      msg = "믿음의 자리를 닫음"; break;
    }
    case "principle_change": {
      const ids: unknown[] = [];
      //  내리거나 대신하는 원칙은 그 에이전트의 것(전사 원칙의 변경안이면 전사 원칙)이어야 한다. 경험을 덧붙이는 것(add_cases)은 전사 원칙에도 된다.
      const own = "agent_id IS NOT DISTINCT FROM $2::bigint", ownArgs = [p.agent_id ?? null];
      await assertOwned(q, "principle", [...((p.retire ?? []) as Row[]).map((r) => r.id), ...((p.add ?? []) as Row[]).filter((a) => a.supersedes_id != null).map((a) => a.supersedes_id)], own, ownArgs, "원칙");
      await assertOwned(q, "principle", ((p.add_cases ?? []) as Row[]).map((x) => x.principle_id), `(${own} OR agent_id IS NULL)`, ownArgs, "원칙");
      for (const a of (p.add ?? []) as Row[]) {
        const pr = await addPrinciple(q, { agent_id: p.agent_id ?? null, statement: a.statement, rationale_md: a.rationale_md, status: "active", supersedes_id: a.supersedes_id,
          valid_from: now, review_id: cr.review_id, change_request_id: cr.id, created_by: by, created_at: now });
        if (a.supersedes_id) await retirePrinciple(q,a.supersedes_id,now,by);
        for (const cs of (a.cases ?? []) as Row[]) await q.ins("principle_case", { principle_id: pr.id, decision_id: cs.decision_id, role: cs.role ?? "basis", note: cs.note });
        ids.push(pr.id);
      }
      for (const r of (p.retire ?? []) as Row[]) await retirePrinciple(q,r.id,now,by);
      for (const cs of (p.add_cases ?? []) as Row[]) await q.ins("principle_case", { principle_id: cs.principle_id, decision_id: cs.decision_id, role: cs.role, note: cs.note });
      out.principle_ids = ids;
      msg = (p.add ?? []).length ? `원칙을 더함 — ${quote((p.add as Row[])[0].statement)}${(p.add ?? []).length > 1 ? ` 외 ${(p.add ?? []).length - 1}` : ""}`
        : (p.retire ?? []).length ? `원칙을 내림(${(p.retire ?? []).length})` : "원칙에 경험을 덧붙임"; break;
    }
    case "principle_promote": {
      const src = (await q.one(`SELECT p.id,p.rationale_md,${principleStatement} AS statement FROM principle p WHERE p.id=$1`, [p.principle_id])) ?? fail("not_found", `원칙 ${p.principle_id} 없음`);
      const pr = await q.ins("principle", { agent_id: null, statement: edits.statement ?? src.statement, rationale_md: src.rationale_md, status: "active", promoted_from_id: src.id,
        valid_from: now, review_id: cr.review_id, change_request_id: cr.id, created_by: by, created_at: now });
      out.principle_id = pr.id; msg = `원칙을 전사 원칙으로 올림 — ${quote(pr.statement)}`; break;
    }
    case "decision_approval": {
      const d = (await q.one(`SELECT * FROM decision WHERE id=$1`, [cr.target_id])) ?? fail("not_found", `결정 ${cr.target_id} 없음`);
      if (d.status !== "proposed") fail("bad_state", `결정 ${d.id} 는 ${d.status} 상태다`);
      const patch: Row = { status: "decided", decided_at: now, approver: by, updated_at: now };
      if (edits.choose_seq) {             // 사람이 다른 선택지를 골랐다
        if (!edits.reason) fail("reason_required", "제안과 다르게 정하려면 이유를 적는다");
        const opt = (await q.one(`SELECT * FROM decision_option WHERE decision_id=$1 AND seq=$2`, [d.id, edits.choose_seq])) ?? fail("not_found", `결정 ${d.id} 에 선택지 ${edits.choose_seq} 없음`);
        for (const o of await q.all(`SELECT id, seq, label FROM decision_option WHERE decision_id=$1 ORDER BY chosen DESC`, [d.id]))
          if (Number(o.seq) !== Number(edits.choose_seq)) await q.upd("decision_option", { id: o.id }, { chosen: false });
        await q.upd("decision_option", { id: opt.id }, { chosen: true, rejected_reason_md: null });
        Object.assign(patch, { overridden: true, override_reason_md: edits.reason, chosen_md: opt.label });
        await tellOverride(q, c, d, by, `제안 대신 다른 선택지(«${clip(opt.label, 200)}»)를 골랐습니다.`, edits.reason);
      }
      await q.upd("decision", { id: d.id }, patch);
      msg = `결정을 승인${edits.choose_seq ? "(다른 선택지로)" : ""} — ${quote(d.title)}`; break;
    }
    case "agent_change": {
      if (p.recommendation) await (await import("./app-recommendation.js")).checkRecommendation(q, cr);
      if (p.work_trigger) {
        const { applyTriggerChange } = await import("./self-trigger.js");
        const applied = await applyTriggerChange(q, cr, by);
        await setBefore({ work_trigger: applied.before });
        return { out: { trigger: applied.after, agent_id: cr.target_id }, note: "업무 호출 규칙을 변경했습니다." };
      }
      if (p.slack_rule) {
        const applied = await (await import("./slack-rule.js")).applySlackRule(q, c, cr, by);
        await setBefore({ slack_rule: applied.before });
        return { out: { trigger: applied.after, agent_id: cr.target_id }, note: "슬랙 호출 규칙을 변경했습니다." };
      }
      //  설정 칸(일하는 방식 · 손발 · 리듬)도 여기서 반영한다 — 다음 실행부터 먹는다. 리듬은 정기 작업 행을 같은 트랜잭션에서 맞춘다(agent-run.syncRoutineCrons).
      const COLS = ["name", "sponsor_member", "stage", "charter_md", "app_id", "tools", "like_member", "tools_off", "routines", "requesters", "writes", "run_setup"];
      let a: Row, wasRetired = false, routinesBefore: Row[] = [];
      if (p.create) {
        //  롤 창 — 요청 관계 칸(requesters)이 아직 없으면 그 칸 없이 만든다. 단 «모두» 일 때만이다(null = 정하기 전 = 모두 · 같은 뜻 · #5827 1단계).
        //   좁힌 요청 관계를 버리고 만들면 말없이 «모두» 로 넓어진다 — 그때는 실패로 둔다(call 이 칸 자료형을 한 번 다시 읽고 다시 부른다).
        const row: Row = { ...pick(p.create, ["key", ...COLS]), created_by: cr.proposed_by, created_at: now, updated_at: now };
        (await import("./work-limits.js")).checkAgentModels(row);
        if (needsDutyNodeApproval(null,row) && (!c.admin || viaOf(c)==="agent")) fail("forbidden","업무에 새 컴퓨터를 지정하려면 관리자 승인이 필요합니다.");
        await checkDutyNodes(null,row);
        await checkTaskLinks(c,null,row,cr);
        const onlyAll = Array.isArray(row.requesters) && row.requesters.length === 1 && row.requesters[0]?.kind === "all";
        await q.all(`SAVEPOINT agent_create`);
        try {
          a = await q.ins("agent", row);
          await q.all(`RELEASE SAVEPOINT agent_create`);
        } catch (e) {
          const gap = (e as { code?: string })?.code === "42703" || (e as { schemaGap?: boolean })?.schemaGap === true;
          if (!gap || !onlyAll) throw e;
          await q.all(`ROLLBACK TO SAVEPOINT agent_create`);
          const { requesters: _drop, ...rest } = row as Row;
          a = await q.ins("agent", rest);
        }
        await q.upd("change_request", { id: cr.id }, { target_kind: "agent", target_id: a.id, agent_id: a.id });
        out.agent_id = a.id; msg = `에이전트를 만듦 — ${a.name}`;
      } else {
        const before = (await q.one(`SELECT * FROM agent WHERE id=$1 FOR NO KEY UPDATE`, [p.agent_id])) ?? fail("not_found", `에이전트 ${p.agent_id} 없음`);
        if (p.duty_revision && (await import("./self-duty.js")).dutyRevision(before) !== p.duty_revision) {
          fail("stale", "업무를 제안한 뒤 설정이 바뀌었습니다. 최신 판에서 다시 확인해 주세요.");
        }
        wasRetired = before.stage === "retired";
        if (p.duty_recommendation)
          await (await import("./app-recommendation.js")).checkDutyOffer(q,before,p.duty,p.duty_recommendation);
        routinesBefore = Array.isArray(before.routines) ? before.routines : [];
        if (p.patch?.stage === "retired" && (await (await import("./default-agent.js")).isDefaultAgent(q, before.id))) fail("bad_state", DEFAULT_KEEPS);
        //  앱의 일을 맡은 채로는 물러나지 못한다(#6744) — 맡을 이가 없어진 일이 말없이 멈추거나 다른 길로 새지 않게.
        if (p.patch?.stage === "retired") {
          const held = (await (await import("./duties.js")).retirementDuties(String(before.key))).filter((d) => d.on);
          if (held.length) fail("bad_state", `맡은 일이 ${held.length}개 있다(${held.slice(0, 5).map((d) => d.label).join(" · ")}${held.length > 5 ? " …" : ""}). 다른 에이전트에게 넘기거나 끈 뒤에 물러나게 한다`);
        }
        if (Object.hasOwn(p.patch,"instructions_md")) before.instructions_md=await agentGuidance(before,q.tx);
        await setBefore(pick(before, Object.keys(p.patch)));
        //  앞 판의 게이트웨이는 기본 에이전트의 이 스위치를 agent_default 에서 읽는다 — 롤 창이나 판을 되돌렸을 때 꺼 둔 것이 다시 켜지지 않게 함께 맞춘다.
        if (typeof p.patch?.like_member === "boolean") await q.all(`UPDATE agent_default SET like_member = $1 WHERE id = 1 AND agent_id = $2`, [p.patch.like_member, before.id]);
        const patch: Row = { ...pick(p.patch, COLS), ...("run_setup" in p.patch ? { run_setup: withChoice(before.run_setup, p.patch.run_setup) } : {}) };
        if (needsDutyNodeApproval(before,patch) && (!c.admin || viaOf(c)==="agent")) fail("forbidden","업무에 새 컴퓨터를 지정하려면 관리자 승인이 필요합니다.");
        await checkDutyNodes(before,patch,p.duty);
        await checkTaskLinks(c,before,patch,cr);
        if ("routines" in patch || "run_setup" in patch || ("stage" in patch && patch.stage !== "retired" && patch.stage !== "paused")) {
          const { checkDutyLimits } = await import("./self-trigger.js");
          const next = { ...before, ...patch };
          if (!p.duty) (await import("./work-limits.js")).checkAgentModels(next,before);
          await checkDutyLimits(q, next, p.duty, p.duty_triggers, p.duty ? undefined : before);
        }
        a = await q.upd("agent", { id: before.id }, { ...patch, updated_at: now });
        const what = Object.keys(p.patch);
        msg = p.patch.stage ? `단계: ${STAGE_KO[before.stage]} → ${STAGE_KO[p.patch.stage]}`
          : what.some((k) => SETTING_KO[k])
            ? `설정을 고침 — ${[...new Set(what.map((k) => SETTING_KO[k]).filter(Boolean))].join(" · ")}`
            : p.patch.app_id ? "에이전트에 앱을 이음" : "에이전트의 역할 · 책임자를 고침";
      }
      const settings=p.create ?? p.patch;
      if (settings && Object.hasOwn(settings,"instructions_md")) await setAgentGuidance(q,a.id,by,settings.instructions_md);
      //  #5827 4단계 — 붙은 대화 세션에 다시 싣는다(단계 · 요청 관계 · 역할이 바뀌면 그 세션의 글도 · 일할 수 있는지도 바뀐다 · 격리 리뷰 4단계 R2 N3).
      //   표 · 칸이 아직 없는 롤 창이면 건너뛴다(저장점 — 트랜잭션을 깨지 않는다).
      if (p.patch) {
        await q.all(`SAVEPOINT bump_sessions`);
        try {
          await (await import("./context-revision.js")).markAgentContextChanged(q.tx,a.key);
          await q.all(`RELEASE SAVEPOINT bump_sessions`);
        } catch (e) {
          if (!["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) throw e;
          await q.all(`ROLLBACK TO SAVEPOINT bump_sessions`);
        }
      }
      //  리듬 · 단계가 바뀌었거나 새로 만들 때만 정기 작업 행을 맞춘다 — 이름 · 역할만 고친 저장이 운영자가 끈 행 · 멈춘 행을 건드리지 않게(격리 리뷰 2026-12-01).
      if (p.create || (p.patch && ("routines" in p.patch || "stage" in p.patch))) {
        const { syncRoutineCrons } = await import("./agent-run.js");
        if (p.duty_triggers) {
          const { applyDutyTriggers } = await import("./self-trigger.js");
          const changed = await applyDutyTriggers(q,a,cr,by);
          await setBefore({ routines:routinesBefore, duty_triggers:changed.before });
          out.triggers=changed.after;
          msg="업무와 연결된 호출 규칙을 함께 변경했습니다.";
        }
        if (p.patch && (p.patch.stage === "retired" || p.patch.stage === "paused" || "routines" in p.patch)) {
          const { suspendTriggers } = await import("./self-trigger.js");
          await suspendTriggers(q, a, p.patch.stage === "retired");
        }
        const only = schedule_only ?? (p.duty ? { duty: String(p.duty), self: false } : undefined);
        await syncRoutineCrons(q, await q.one(`SELECT * FROM agent WHERE id=$1`, [a.id]), String(cr.proposed_by), only ? { before: routinesBefore as never[], self: only.self, duty: only.duty } : undefined);
      }
      //  물러나면 그 에이전트의 코드 저장소 자격(#6667)과 바깥 앱 계정(#6818)을 지운다 — 쓰지 않는 토큰 · 키가 남지 않게. 단계가 바뀌는 것과 한 트랜잭션이다. 다시 일하게 해도 돌아오지 않는다.
      //   다시 일하게 할 때 한 번 더 지운다 — 바깥 앱의 로그인 창을 열어 둔 사이에 물러났으면 그 뒤에 토큰이 들어와 있을 수 있다(oauth-broker 의 state 는 10분 산다).
      if (p.patch?.stage && (p.patch.stage === "retired" || wasRetired)) {
        await (await import("./duties.js")).retireAgentRoutes(q, String(a.key));
      }
      if (p.patch?.stage && a.member_id && (p.patch.stage === "retired" || wasRetired)) {
        const owner = `member:${a.member_id}`, gone = async (entity: string, key: string, was: Row): Promise<void> => (await import("../../org/store/audit.js")).audit(entity, `${a.key}/${key}`, "delete", was, null, c.member ?? undefined, "agent-record");
        for (const g of (await dataStores.auth(q.tx).query(`DELETE FROM git_credential WHERE owner = $1 RETURNING host, kind`, [owner])).rows) c.after.push(() => gone("agent_git_credential", String(g.host), { host: g.host, kind: g.kind }));
        for (const g of (await dataStores.auth(q.tx).query(`DELETE FROM member_secret WHERE owner = $1 RETURNING kind, scope_key`, [owner])).rows) c.after.push(() => gone("agent_account", `${g.kind}${g.scope_key ? `/${g.scope_key}` : ""}`, { kind: g.kind, scope_key: g.scope_key }));
      }
      //  단계가 바뀌면 이 에이전트에게 일을 맡긴 앱에 알린다(#6744) — 멈춘 동안 그 일을 쉬게 하고, 다시 일하면 잇는다.
      if (p.patch?.stage) {
        const stage = { agent: String(a.key), stage: String(a.stage) };
        c.after.push(async () => (await import("../../apps/builtin-servers.js")).emitToApps("agent.stage", stage));
      }
      //  에이전트 구성원(#5827 1단계) — 커밋 뒤에 만든다 · 이름 · 단계가 바뀌면 맞춘다. 기록 트랜잭션은 기록 표만 알고, 구성원 저장은 따로 커밋해서
      //   트랜잭션 안에서 만들면 되돌려질 때 고아 구성원이 남는다(격리 리뷰 R1 F1). 실패해도 반영은 그대로다 — 첫 실행 · 보기가 다시 보장한다.
      if (p.create || (p.patch && ("name" in p.patch || "stage" in p.patch))) {
        const agentRow = { id: a.id, key: String(a.key), name: String(a.name), stage: String(a.stage) };
        c.after.push(async () => {
          const { ensureAgentMember, AgentIdentityNotReady } = await import("./agent-member.js");
          try { await ensureAgentMember(agentRow); }
          catch (e) { if (!(e instanceof AgentIdentityNotReady)) logger.warn({ err: String(e), agent: agentRow.key }, "[record] 에이전트 구성원을 맞추지 못했다 — 첫 실행이 다시 보장한다"); }
        });
      }
      break;
    }
    default: fail("unknown_kind", cr.kind);
  }
  return { out, note: msg };
}

// ---------- 도구 등록부: 부를 때마다 트랜잭션 하나로 실행한다 ----------
export type ToolKind = "read" | "write";
export type ToolFn = (q: Q, c: RecordCtx, i: Input) => Promise<unknown>;
export interface ToolMeta { kind: ToolKind; surfaces: readonly Surface[] }
export type Def = (name: string, meta: ToolMeta, fn: ToolFn) => void;
interface Tool extends ToolMeta { name: string; fn: ToolFn; owner?: string }

const TOOLS = new Map<string, Tool>();
const ALLOW = new Map<string, ReadonlySet<string>>();
/** 도구 구현을 등록한다(tools-write · tools-read · draw 가 부른다). */
export function recordDefinition(owner: string): Def {
  return (name, meta, fn) => {
    const existing = TOOLS.get(name);
    if (existing && existing.owner !== owner) throw new Error("다른 앱에 이미 등록된 기록 도구입니다. " + name);
    TOOLS.set(name, { name, ...meta, fn, owner });
  };
}
export const def = recordDefinition("agent-record");
/** 도구마다 받는 입력의 이름(도구 정의에서 채운다). 채워져 있으면 그 밖의 이름은 거절한다 — 옛 이름 · 오타가 조용히 무시되지 않게. */
export function allowInputs(name: string, keys: Iterable<string>): void { ALLOW.set(name, new Set(keys)); }
export const toolNames = (): string[] => [...TOOLS.keys()];
export const toolMeta = (name: string): ToolMeta | undefined => TOOLS.get(name);
/** 시험용 — 도구 구현의 소스. 정의(record-spec)의 입력 이름과 구현이 읽는 입력 이름이 어긋나지 않는지 대조하는 시험이 읽는다. */
export const toolSource = (name: string): string | undefined => TOOLS.get(name)?.fn.toString();

let colTypesP: Promise<ColTypes> | null = null;
const TABLES = new Set<string>(RECORD_TABLES);
/** 도구가 쓰는 표 — 기록의 표와 앱이 얹은 표. */
export const recordTables = (): string[] => [...TABLES];
export function addRecordTables(names: readonly string[]): void { for (const n of names) TABLES.add(n); colTypesP = null; }
/** 칸의 자료형 — 스키마는 부팅 때만 바뀌므로 프로세스에서 한 번 읽는다. */
function loadColTypes(): Promise<ColTypes> {
  colTypesP ??= (async () => {
    const rows = (await itemsPool.query(
      `SELECT table_name, column_name, udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name = ANY($1)`,
      [recordTables()])).rows as Array<{ table_name: string; column_name: string; udt_name: string }>;
    const out: ColTypes = {};
    for (const r of rows) (out[r.table_name] ??= {})[r.column_name] = r.udt_name;
    return out;
  })().catch((e) => { colTypesP = null; throw e; });
  return colTypesP;
}
/** 시험용 — 스키마를 갈아 끼운 뒤 칸 자료형을 다시 읽게 한다. */
export function resetRecordColTypes(): void { colTypesP = null; }

const SURFACE_KO: Readonly<Record<Surface, string>> = { web: "사람이 화면에서", mcp: "세션에서", system: "정기 작업에서" };
const PG_CONSTRAINT_CODES: ReadonlySet<string> = new Set(["23514", "23502", "23503", "23505"]);

/** 도구 하나를 부른다 — 호출 하나가 트랜잭션 하나다. */
export async function call(name: string, ctx: RecordCallCtx, input: Input = {}): Promise<unknown> {
  const t = TOOLS.get(name) ?? fail("unknown_tool", `도구 '${name}' 없음`);
  if (!t.surfaces.includes(ctx.surface)) fail("human_only", `${name} 은(는) ${t.surfaces.map((s) => SURFACE_KO[s]).join(" · ")}만 부른다(지금: ${SURFACE_KO[ctx.surface]})`);
  const allow = ALLOW.get(name);
  if (allow) {
    const bad = Object.keys(input).filter((k) => input[k] !== undefined && !allow.has(k));
    if (bad.length) fail("unknown_input", `모르는 입력: ${bad.join(", ")} — ${name} 이(가) 받는 입력: ${[...allow].join(", ")}`);
  }
  return runTool(t, name, ctx, input);
}

/**
 * 서버 안에서만 하는 기록 하나(기본 에이전트 세우기) — 도구로 싣지 않는다. 트랜잭션 하나 · 커밋 뒤 작업 · 칸 자료형 다시 읽기는 call() 과 같다.
 *  부르는 쪽은 사람도 에이전트도 아니다(surface 'system').
 */
export async function callInternal<T>(name: string, fn: (q: Q, c: RecordCtx) => Promise<T>): Promise<T> {
  return (await runTool({ name, kind: "write", surfaces: ["system"], fn }, name, { surface: "system", member: null, admin: false }, {})) as T;
}

async function runTool(t: Tool, name: string, ctx: RecordCallCtx, input: Input): Promise<unknown> {
  //  칸 자료형은 처음 부를 때 한 번 읽어 둔다. 매니지드 롤은 새 게이트웨이가 먼저 뜨고 스키마 마이그레이션이 뒤에 돈다 — 그 사이 읽어 둔 표에는
  //   새 칸이 없어, 마이그레이션 뒤에도 그 칸을 쓰는 호출이 «스키마에 없는 칸» 으로 계속 깨진다(재시작 전까지). 그 오류면 한 번만 다시 읽고 다시 부른다
  //   (트랜잭션은 통째로 되돌려졌다 — 두 번 써지지 않는다). 다시 읽어도 없으면(아직 마이그레이션 전) 그대로 던진다.
  try { return await callOnce(t, name, ctx, input); }
  catch (e) {
    if (!(e as { schemaGap?: boolean })?.schemaGap) throw e;
    colTypesP = null;
    return await callOnce(t, name, ctx, input);
  }
}

async function callOnce(t: Tool, name: string, ctx: RecordCallCtx, input: Input): Promise<unknown> {
  const colTypes = await loadColTypes();
  const after: RecordCtx["after"] = [];
  try {
    const result = await withTx(async (tx) => {
      const q = wrap(tx, colTypes, name, t.owner);
      const c: RecordCtx = { ...ctx, after, now: ctx.now ?? new Date().toISOString(), agent: ctx.agent ? await agentByKey(q, ctx.agent) : null };
      if (t.kind === "write") {
        if (c.agent && ["paused", "retired"].includes(c.agent.stage)) fail("agent_stopped", `에이전트 '${c.agent.key}' 는 ${STAGE_KO[c.agent.stage]} 상태라 기록을 쓰지 못한다`);
        if (input.op_key) {               // 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려준다(재시도 안전). 지표 · 에이전트의 key 와 헷갈리지 않게 이름을 op_key 로 둔다
          // 같은 재시도가 동시에 도착해도 첫 응답이 확정되고 나서 읽는다.
          await q.all("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["record-op:" + input.op_key]);
          const hit = await q.one(`SELECT tool, actor, result FROM record_op WHERE op_key=$1`, [input.op_key]);
          if (hit && hit.tool !== name) fail("op_key_reused", `열쇠 '${input.op_key}' 는 다른 도구(${hit.tool})의 호출에 이미 쓰였다`);
          //  처음의 응답은 그 호출을 낸 주체에게만 돌려준다 — 남의 열쇠를 대면 그 사람의 응답이 보이고 내 쓰기는 조용히 건너뛰게 된다.
          if (hit && hit.actor !== opActorOf(c)) fail("op_key_reused", `열쇠 '${input.op_key}' 는 다른 주체의 호출에 이미 쓰였다 — 열쇠는 호출마다 새로 짓는다`);
          if (hit) return { ...(hit.result as Row), replayed: true };
        }
      }
      let out = await t.fn(q, c, input);
      //  #5827 4단계 — 대화에서 에이전트로 쓴 기록은 응답에 «누구로 적혔나» 를 싣는다. /clear 로 새 대화를 열었거나 그 에이전트의 글이 흐려졌어도
      //   세션의 AI 가 그 사실을 알게(격리 리뷰 4단계 R2 N1 · N3).
      if (t.kind === "write" && steeredBy(c) && out && typeof out === "object" && !Array.isArray(out)) {
        out = { ...(out as Row), recorded_as: { agent: c.agent!.key, by: steeredBy(c),
          note: `이 세션은 에이전트 «${c.agent!.name}»(${c.agent!.key})로 적힌다 — 그 에이전트의 글은 session_agent 로 다시 읽고, 원치 않으면 session_agent_detach 로 뗀다` } };
      }
      if (t.kind === "write" && input.op_key) {
        // 재시도 열쇠만 기록 서비스가 남긴다. 앱 자체에는 이 표의 변경 권한을 주지 않는다.
        await wrap(tx, colTypes, name).ins("record_op", { op_key: input.op_key, tool: name, actor: opActorOf(c), result: out, created_at: c.now });
      }
      return out;
    });
    for (const fn of after) await fn().catch((err: unknown) => logger.warn({ err: String(err), tool: name }, "record: 커밋 뒤 작업 실패(기록은 저장됐다)"));
    return result;
  } catch (e) {
    // 마지막 그물 — 도구가 미리 거르지 못한 값이 표의 제약에 걸리면, 그 제약의 정의(허용 값 포함)를 문구에 실어 돌려준다.
    //  도구는 입력을 미리 검사하는 것이 원칙이고, 이것은 빠뜨린 검사가 «고칠 수 없는 오류» 가 되지 않게 하는 것이다.
    const pe = e as { code?: string; constraint?: string; table?: string; column?: string; message?: string };
    if (e instanceof HttpError || !pe?.code || !PG_CONSTRAINT_CODES.has(pe.code)) throw e;
    //  같은 열쇠의 두 호출이 동시에 들어왔다 — 뒤의 것은 통째로 되돌려졌다. 다시 부르면 처음의 응답을 받는다.
    if (pe.code === "23505" && pe.table === "record_op") return fail("op_key_reused", "같은 열쇠의 호출이 지금 처리되고 있다 — 잠시 뒤 같은 열쇠로 다시 부르면 처음의 응답을 받는다", { retry: true });
    const defn = pe.constraint
      ? ((await itemsPool.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname=$1 LIMIT 1`, [pe.constraint])).rows[0] as { d?: string } | undefined)?.d
      : null;
    return fail("invalid", `입력이 표의 제약에 걸렸다 — ${[pe.table, pe.column].filter(Boolean).join(".")} ${pe.constraint ?? ""}: ${defn ?? pe.message}`, { constraint: pe.constraint });
  }
}
