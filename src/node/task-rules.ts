//  위탁 하나에 딸린 규칙(#6744) — 그 판이 부를 수 있는 도구 · 하네스 실행 인자 · 지식 저장 규약. 작업 행(org_task.run_rules)에 적혀 있다.
//
//  왜 행에 적나: 종전엔 게이트웨이가 «이 표식의 크론 잡이 증류인가» 를 세 곳에서 따로 물어 증류의 규칙을 걸었다. 규칙이 코어에 박혀 있어
//   증류를 앱으로 떼어 낼 수 없었다. 이제 일을 내는 쪽이 규칙을 정해 행에 적고, 코어는 무슨 일인지 모른 채 적힌 대로 건다.
//
//  규칙을 적는 길은 게이트웨이 코드(enqueueHeadlessTask 의 runRules)뿐이다 — 사람 · AI 가 부르는 위탁(delegate_run)은 이 칸을 받지 않는다.
//  규칙은 좁히기뿐이다. 읽지 못하면(조회 실패 · 모양이 다름) 걸지 않는다 — 일이 도는 것을 막지 않는다.
//  칸이 빈 행은 이 칸이 생기기 전에 접수된 것이거나 규칙이 없는 일이다. 앞의 것도 전처럼 돌게 표식으로 한 번 더 본다(rulesOfRow).
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import { askApp } from "../apps/builtin-servers.js";
import { currentToolName, namesTool } from "../mcp/tool-names.js";

/** 이 판이 지식을 저장할 때 지킬 것. 거절 문구는 label 로 부른다(«증류 배치에서는 …»). */
export interface TaskSaveRules {
  label: string;
  /** 저장마다 근거 자료(derived_from)를 싣는다. */
  requireSource?: boolean;
  /** 이미 있는 지식은 덧붙이기 · 부분 고치기만 — 전체 교체를 받지 않는다. */
  noReplace?: boolean;
  /** 저장 응답은 다음 행동에 쓰이는 칸만 돌려준다. */
  shortReply?: boolean;
  /** 잠긴 자료를 이을 때 이 판이 쓴 지식만 좁힌다 — 남의 지식을 좁히는 연결은 거절한다. */
  narrowOwnOnly?: boolean;
}

export interface TaskRules {
  /** 부를 수 있는 라이블리 도구. 이 도구들은 상시 로드로 싣는다. 없으면 제한 없음. */
  mcpTools?: readonly string[];
  /** 하네스 이름 → 그 하네스 명령줄에 덧붙일 인자. */
  harnessArgs?: Readonly<Record<string, readonly string[]>>;
  save?: TaskSaveRules;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);
//  인자는 셸 명령줄에 그대로 펼쳐진다(tasks.ts · sandbox-task.ts 의 extraFlags) — 공백 · 따옴표 · 셸 문자가 든 것은 쓰지 않는다.
const SAFE_ARG = /^[A-Za-z0-9_.,:=@/-]+$/;

/** 행에 적힌 값 → 규칙. 모양이 다른 칸은 없는 것으로 본다. */
export function parseTaskRules(v: unknown): TaskRules | null {
  const o = obj(v);
  if (!o) return null;
  const out: TaskRules = {};
  const tools = strings(o.mcpTools);
  if (tools) out.mcpTools = tools;
  const args = Object.entries(obj(o.harnessArgs) ?? {}).flatMap(([h, a]): Array<[string, string[]]> => {
    const xs = strings(a);
    return xs?.length && xs.every((x) => SAFE_ARG.test(x)) ? [[h, xs]] : [];
  });
  if (args.length) out.harnessArgs = Object.fromEntries(args);
  const s = obj(o.save);
  if (s && typeof s.label === "string" && s.label) {
    out.save = { label: s.label, requireSource: s.requireSource === true, noReplace: s.noReplace === true, shortReply: s.shortReply === true, narrowOwnOnly: s.narrowOwnOnly === true };
  }
  return out;
}

/** 규칙을 읽는 데 쓰는 행의 칸. */
export interface RuleRow { run_rules?: unknown; requester_session?: string | null }

/** 이 위탁의 규칙 — 없으면 null. 던지지 않는다. */
async function rulesOfRow(t: RuleRow, legacy: Lookups["legacy"]): Promise<TaskRules | null> {
  return t.run_rules == null ? await legacy(t.requester_session) : parseTaskRules(t.run_rules);
}

/** 이 위탁을 띄울 때 하네스 명령줄에 덧붙일 인자. 없으면 빈 배열. */
export async function taskHarnessArgs(t: RuleRow & { harness?: string | null }, d: Lookups = live): Promise<string[]> {
  return [...((await rulesOfRow(t, d.legacy))?.harnessArgs?.[t.harness ?? ""] ?? [])];
}

// ── 게이트웨이로 들어온 요청이 어느 위탁의 판인가 ────────────────────────────────
//  적힌 규칙은 판이 도는 동안 바뀌지 않는다 — 짧게 담아 둔다(MCP 요청 · 저장마다 DB 를 치지 않게).
//  ⚠ 열쇠에 워크스페이스를 넣는다 — 한 게이트웨이가 여러 워크스페이스를 받는다.
const CEILING_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 60_000;
const MAX_ENTRIES = 2000;
type Hit<T> = { v: T; at: number };
type TaskRow = RuleRow & { requester: string | null };
export interface SessionTaskRules { rules: TaskRules; since: Date }
const taskRows = new Map<string, Hit<TaskRow | null>>();
const sessions = new Map<string, Hit<SessionTaskRules>>();
function remember<T>(m: Map<string, Hit<T>>, k: string, v: T, now: number): T {
  if (m.size >= MAX_ENTRIES) m.clear();
  m.set(k, { v, at: now });
  return v;
}

/** 시험이 DB 없이 판정을 잰다(주입). */
export interface Lookups {
  task(id: string): Promise<TaskRow | null>;
  /** 이 세션에서 돈 위탁 — 새것부터. */
  sessionTasks(sessionId: string): Promise<Array<RuleRow & { since: string | Date | null }>>;
  legacy(marker: unknown): Promise<TaskRules | null>;
  now(): number;
  /** 지금 요청의 워크스페이스. */
  tenant(): string;
}
const live: Lookups = {
  task: async (id) => ((await itemsPool.query(`SELECT requester, requester_session, run_rules FROM org_task WHERE id=$1`, [id])).rows[0] as TaskRow | undefined) ?? null,
  //  규칙이 있을 수 있는 행만 본다 — 크론 표식은 이 칸이 생기기 전 행을 위한 것이다.
  sessionTasks: async (sid) => (await itemsPool.query(
    `SELECT requester_session, run_rules, COALESCE(started_at, created_at) AS since FROM org_task
      WHERE session_id = $1 AND (run_rules IS NOT NULL OR requester_session LIKE 'cron:%') ORDER BY id DESC LIMIT 5`, [sid])).rows,
  //  크론 잡이 낸 위탁만 표식이 cron: 으로 시작한다. 그 밖의 위탁은 묻지 않는다.
  legacy: async (marker) => (typeof marker === "string" && marker.startsWith("cron:") ? askApp("distill.legacyTaskRules", { marker }) : null),
  now: () => Date.now(),
  tenant: () => currentTenant()?.id ?? "",
};

/**
 * MCP 요청의 도구 상한 — `x-lively-task` 머리글이 가리키는 위탁에 도구 목록이 적혀 있고, 그 위탁의 실행 계정이 요청 토큰의 주인일 때만.
 *  아니면(머리글 없음 · 모양 아님 · 다른 사람의 위탁 · 목록 없음 · 조회 실패) null — 제한 없음이다.
 *  머리글은 하네스 설정이 싣는다(sandbox-task.ts). 상한은 좁히기뿐이라 남이 실어도 자기 표면만 좁아진다.
 */
export async function taskToolCeiling(taskHeader: unknown, userId: string | null | undefined, d: Lookups = live): Promise<readonly string[] | null> {
  const raw = Array.isArray(taskHeader) ? taskHeader[0] : taskHeader;
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!/^[1-9]\d{0,17}$/.test(id) || !userId) return null;
  try {
    const now = d.now(), key = `${d.tenant()} ${id}`;
    const hit = taskRows.get(key);
    const t = hit && now - hit.at < CEILING_TTL_MS ? hit.v : remember(taskRows, key, await d.task(id), now);
    if (!t || t.requester !== userId) return null;
    return (await rulesOfRow(t, d.legacy))?.mcpTools ?? null;
  } catch { return null; }
}

/**
 * 이 세션이 규칙 있는 위탁의 판이면 그 규칙과 판의 시작 시각, 아니면 null.
 *  세션 id 는 하네스가 싣는 머리글(x-lively-session)이다 — 이 판정이 막는 것은 모델의 실수지 일부러 피하려는 사람이 아니다.
 *  상시 세션에 글을 넣는 작업은 위탁 행이 없어 걸리지 않는다(그 세션은 사람도 함께 쓴다).
 *  «아니다» 는 담아 두지 않는다 — 행에 세션이 조금 늦게 적힐 수 있다(markRunning).
 */
export async function sessionTaskRules(sessionId: string | null | undefined, d: Lookups = live): Promise<SessionTaskRules | null> {
  const sid = String(sessionId ?? "").trim();
  if (!sid) return null;
  try {
    const now = d.now(), key = `${d.tenant()} ${sid}`;
    const hit = sessions.get(key);
    if (hit && now - hit.at < SESSION_TTL_MS) return hit.v;
    for (const t of await d.sessionTasks(sid)) {
      const rules = await rulesOfRow(t, d.legacy);
      if (rules && t.since) return remember(sessions, key, { rules, since: new Date(t.since) }, now);
    }
    return null;
  } catch (e) {
    if ((e as { code?: string })?.code !== "42P01") logger.warn({ err: (e as Error)?.message }, "[task-rules] 세션의 위탁 규칙을 못 읽음 — 걸지 않는다");
    return null;
  }
}

/** 시험용 — 담아 둔 판정을 비운다. */
export function resetTaskRuleCache(): void { taskRows.clear(); sessions.clear(); }

// ── 도구 표면에 거는 법 ─────────────────────────────────────────────────────
/**
 * 상한에 든 도구는 상시 로드(anthropic/alwaysLoad)로 싣는다. base(조직의 상시 로드 설정)는 바꾸지 않고 새 Map 을 준다.
 *  왜(#6110 후속): 상한만 걸었더니 도구를 쓴 판마다 ToolSearch(불러오기)를 한 번 먼저 불렀다(5건 중 5건). 여는 도구가 몇 개뿐이라 처음부터
 *   실어도 앞부분이 크게 늘지 않는다. 조직이 «상시 로드 끔» 으로 둔 도구도 켠다 — 그 설정은 사람 세션의 맥락 예산을 위한 것이다.
 */
export function ceilingAlwaysLoad(base: ReadonlyMap<string, boolean> | undefined, ceiling: readonly string[]): Map<string, boolean> {
  const m = new Map(base ?? []);
  for (const name of ceiling) m.set(currentToolName(name), true);
  return m;
}

/** 두 상한을 합친다 — 둘 다 있으면 겹치는 것만(더 좁은 쪽), 하나만 있으면 그것, 없으면 null(상한 없음). */
export function mergeCeilings(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): readonly string[] | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return a.filter((x) => namesTool(b, x));
}
