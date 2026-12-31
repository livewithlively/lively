// 메신저 대화 — 행 읽고 쓰기만(#6668). 판정은 decide.ts · view.ts, 흐름은 inbound.ts · display.ts 가 한다.
//  모든 조회는 지금 요청의 워크스페이스(RLS)로 좁혀진다 — 타이머에서 부를 때는 쥐어 둔 워크스페이스 문맥으로 감싸서 부른다(engine.ts).
import { dataStores } from "../db/data-stores.js";
import crypto from "node:crypto";
import type pg from "pg";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { emptyRunView, type ContextLine, type ProgressStage, type RunView } from "../agent-runtime/contract.js";
import type { ConversationFacts, OpenPrompt, OpenRun } from "./decide.js";
import type { Signal, SignalPlace } from "./signal.js";
import { routeRevision } from "../org/bridge/agent-plan.js";
import { emptyShown, type Finale, type Shown } from "./view.js";

const T_CONV = "org_messenger_conversation", T_IN = "org_messenger_inbox", T_RUN = "org_messenger_run", T_ASK = "org_messenger_prompt";
const T_EVENT = "org_slack_bridge_event";
export type Row = Record<string, unknown>;
const rows = async (sql: string, params: unknown[] = [], db: Db = itemsPool): Promise<Row[]> => (await dataStores.agents(db).query(sql, params)).rows as Row[];
const linkRows = async (sql:string, params:unknown[]):Promise<Row[]> => (await dataStores.connect(itemsPool).query(sql,params)).rows as Row[];
const ms = (v: unknown): number | null => (v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
export const newToken = (): string => crypto.randomBytes(24).toString("base64url");

// ── 받은 일 ─────────────────────────────────────────────────────────────────────────────────
export interface Conv { install: string; key: string }
/** 받은 일과 받을 때 이미 정한 것. agentKey = 다리 경로가 고른 에이전트 · outside = 라이블리 구성원이 아닌 사람의 요청도 받는 경로인가. */
/** byRoute = 부르지 않은 글을 경로가 골랐다 — 받지 못해도 쓴 사람에게 안내하지 않는다(채널의 보통 글이다). */
export interface Inbound { signal: Signal; agentKey: string | null; outside: boolean; routeSeq?: number; routeVersion?: string; task?: Task; byRoute?: true }
/**
 * 대화가 아니라 그 에이전트의 업무를 깨우는 글 — routine 은 에이전트 설정의 업무 key(없으면 이 글을 할 일로 준다). 봇 글(sender.bot)이면 신호, 사람의 글이면 그 사람이 깨운 것이다.
 *  own = 관리자가 경로에 «이 봇» 이라고 못 박은 봇의 글 — 그 에이전트 자신의 일로 친다. 자신의 일에는 셸까지 켜지므로, 정하지 않은 봇의 글에는 붙이지 않는다.
 *  maker = 정하지 않은 봇의 글일 때, 그 경로를 만든 관리자. 깨워도 된다고 허락한 사람일 뿐이다 — 그 사람의 도구 · 컴퓨터 · 계정은 쓰지 않고, 떠났으면 받지 않는다(정책이 본다).
 */
export interface Task { routine: string | null; own?: true; maker?: string }
export interface InboxRow extends Conv { id: number; eventKey: string; inbound: Inbound; attempts: number; nextAt: number }

/**
 * 한 번만 받기 — 이벤트 열쇠(다리와 같은 표 · 대화 방식을 켜고 꺼도 같은 이벤트를 다시 처리하지 않는다)와 받은 일을 한 트랜잭션에 적는다.
 *  열쇠만 남고 일이 사라지거나(다시 와도 «이미 받음»), 일만 남고 열쇠가 없는(두 번 처리) 상태가 생기지 않는다.
 *  altKey — 같은 글을 다른 이벤트로도 보내는 메신저의 둘째 열쇠. opens 면 대화 행을 함께 만든다(바로 뒤에 온 답글이 이 대화의 것임을 알게).
 */
export async function claimAndPut(c: Conv, key: string, altKey: string | null, kind: string, inbound: Inbound | null, opens: boolean): Promise<"stored" | "duplicate" | "filtered"> {
  return withTx(async (db) => {
    const claim = async (k: string, outcome: string | null): Promise<boolean> => ((await dataStores.connect(db).query(
      `INSERT INTO ${T_EVENT}(bridge_id, event_key, kind, outcome) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, bridge_id, event_key) DO NOTHING RETURNING id`, [c.install, k, kind, outcome])).rowCount ?? 0) > 0;
    if (!(await claim(key, inbound ? "conversation" : "filtered:담당 은퇴"))) return "duplicate";
    if (altKey && !(await claim(altKey, null))) {
      await dataStores.connect(db).query(`UPDATE ${T_EVENT} SET outcome = 'duplicate:같은 글' WHERE bridge_id = $1 AND event_key = $2`, [c.install, key]);
      return "duplicate";
    }
    if (!inbound) return "stored";  // 중단한 호출은 사건 번호만 보존하고 대화·본문을 저장하지 않는다.
    // 규칙을 고른 직후에 변경됐으면 본문·대화는 적지 않는다. 같은 사건을 다시 받아도 재배정하지 않는다.
    if (inbound.agentKey && !await checkRoute(db, c.install, inbound)) {
      await dataStores.connect(db).query(`UPDATE ${T_EVENT} SET outcome='filtered:호출 중단' WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND bridge_id=$1 AND event_key=$2`, [c.install,key]);
      return "filtered";
    }
    if (opens) await dataStores.agents(db).query(`INSERT INTO ${T_CONV}(installation_id, conversation_key) VALUES ($1,$2) ON CONFLICT (tenant_id, installation_id, conversation_key) DO NOTHING`, [c.install, c.key]);
    const p = inbound.signal.place;
    const route = inbound.routeSeq && await countsRoutes(db) ? [inbound.agentKey, inbound.routeSeq] : [];
    await dataStores.agents(db).query(
      `INSERT INTO ${T_IN}(installation_id, event_key, conversation_key, channel, ts, root, scope, sender, signal${route.length ? ", agent_key, route_seq" : ""}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb${route.length ? ",$10,$11" : ""})
       ON CONFLICT (tenant_id, installation_id, event_key) DO NOTHING`,
      [c.install, key, c.key, p.channel, p.ts, p.root, p.scope, inbound.signal.sender.externalId, JSON.stringify(inbound), ...route]);   // 봇 글이면 보낸 쪽은 그 봇의 id 다
    return "stored";
  });
}
/** 어느 규칙의 글인지 적는 칸이 있나 — 배포 중에는 칸을 만들기 전의 표로 먼저 돈다. 그때도 글은 받는다. 한 번 보이면 다시 묻지 않는다. */
let routeColumns = false;
const countsRoutes = async (db: Db): Promise<boolean> => (routeColumns ||= ((await db.query(
  `SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('${T_IN}') AND attname = 'route_seq' AND NOT attisdropped`)).rowCount ?? 0) > 0);
/** 규칙을 선택한 뒤 수신함에 넣기 전과 실제 실행 직전에 확인한다.
 * 구판에서 이미 받은 요청은 규칙 번호·판이 없을 수 있으므로 생성 시각과 당시의 외부 허용도 대조한다. */
async function checkRoute(db: Db, install: string, inbound: Inbound, row?: InboxRow): Promise<boolean> {
  const { agentKey, routeSeq, routeVersion, task, outside } = inbound;
  if (!agentKey) return true;
  if (!row && (!routeSeq || !routeVersion)) return false;
  const found = await rows(`SELECT r.bridge_id, r.seq, r.agent_key, r.match, r.routine, r.external, r.enabled, r.created_by,
      extract(epoch FROM r.created_at)::text AS created_epoch
    FROM org_slack_bridge b JOIN org_bridge_agent_route r ON r.bridge_id=b.id AND r.tenant_id=b.tenant_id
    LEFT JOIN agent a ON a.key=r.agent_key AND a.tenant_id=r.tenant_id
    WHERE b.tenant_id=${TENANT_DEFAULT_EXPR} AND b.id=$1 AND b.enabled AND r.enabled AND r.agent_key=$2 AND ($3::int IS NULL OR r.seq=$3)
      AND r.routine IS NOT DISTINCT FROM $4::text AND r.external=$5 AND a.stage IS DISTINCT FROM 'retired'
      AND ($6::bigint IS NULL OR EXISTS (SELECT 1 FROM ${T_IN} i
        WHERE i.id=$6 AND i.tenant_id=b.tenant_id AND i.installation_id=b.id AND i.event_key=$7
          AND i.done_at IS NULL AND r.created_at<=i.created_at))
    LIMIT 1 ${row ? "" : "FOR SHARE OF r,b"}`,
    [install,agentKey,routeSeq ?? null,task?.routine ?? null,outside,row?.id ?? null,row?.eventKey ?? null],db);
  return !!found[0] && (!routeVersion || routeRevision(found[0]) === routeVersion);
}
export const routeStillAssigned = (row: InboxRow): Promise<boolean> => checkRoute(itemsPool,row.install,row.inbound,row);

/** 안내에 적을 에이전트 이름. */
export const agentName = async (key: string): Promise<string> => str((await rows(`SELECT name FROM agent WHERE key = $1`, [key]))[0]?.name) ?? key;

export async function conversationExists(c: Conv): Promise<boolean> {
  return (await rows(`SELECT 1 FROM ${T_CONV} WHERE installation_id = $1 AND conversation_key = $2`, [c.install, c.key])).length > 0;
}

/** 이 대화의 받은 일을 처리할 자리를 잡는다 — 다른 프로세스가 처리하는 중이면 false. */
export async function leaseConversation(c: Conv, by: string, sec: number): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO ${T_CONV}(installation_id, conversation_key, lease_until, lease_by) VALUES ($1,$2, now() + make_interval(secs => $4::int), $3)
     ON CONFLICT (tenant_id, installation_id, conversation_key) DO UPDATE SET lease_until = EXCLUDED.lease_until, lease_by = EXCLUDED.lease_by
       WHERE ${T_CONV}.lease_until IS NULL OR ${T_CONV}.lease_until < now() OR ${T_CONV}.lease_by = EXCLUDED.lease_by RETURNING id`, [c.install, c.key, by, sec]);
  return (r.rowCount ?? 0) > 0;
}
export async function releaseConversation(c: Conv, by: string): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_CONV} SET lease_until = NULL, lease_by = NULL WHERE installation_id = $1 AND conversation_key = $2 AND lease_by = $3`, [c.install, c.key, by]);
}
/** 자리가 풀리기까지 남은 시간(ms) — 그사이 풀렸으면 0(꺼지는 쪽은 놓기만 하고 남은 일을 보지 않는다), 그 줄이 없으면 null. */
const HELD_MS = "GREATEST(0, EXTRACT(EPOCH FROM (lease_until - now())) * 1000)::float8";
const heldFor = (r: Row[]): number | null => (r[0] ? Number(r[0].ms) : null);
export async function conversationHeldFor(c: Conv): Promise<number | null> {
  return heldFor(await rows(`SELECT ${HELD_MS} AS ms FROM ${T_CONV} WHERE installation_id = $1 AND conversation_key = $2`, [c.install, c.key]));
}
/** 다음에 처리할 일 — 앞의 것이 다시 해 보기를 기다리면 뒤의 것도 기다린다(차례를 지킨다). */
export async function nextInbox(c: Conv): Promise<InboxRow | null> {
  const x = (await rows(`SELECT id, event_key, signal, attempts, next_at FROM ${T_IN} WHERE installation_id = $1 AND conversation_key = $2 AND done_at IS NULL ORDER BY id LIMIT 1`, [c.install, c.key]))[0];
  return x ? { ...c, id: Number(x.id), eventKey: String(x.event_key), inbound: x.signal as Inbound, attempts: Number(x.attempts), nextAt: ms(x.next_at) ?? 0 } : null;
}
/** 끝난 일 — 사람의 말은 지우고 어떻게 끝났나만 남긴다. */
export async function finishInbox(row: InboxRow, outcome: string): Promise<void> {
  const o = outcome.slice(0, 300);
  await dataStores.agents(itemsPool).query(`UPDATE ${T_IN} SET done_at = now(), signal = NULL, outcome = $2 WHERE id = $1`, [row.id, o]);
  await dataStores.connect(itemsPool).query(`UPDATE ${T_EVENT} SET outcome = $3 WHERE bridge_id = $1 AND event_key = $2`, [row.install, row.eventKey, o]);
}
export async function retryInbox(id: number, afterMs: number, why: string): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_IN} SET attempts = attempts + 1, next_at = now() + make_interval(secs => $2::double precision), outcome = $3 WHERE id = $1`, [id, afterMs / 1000, why.slice(0, 300)]);
}
export async function openInboxes(limit: number): Promise<Conv[]> {
  return (await rows(`SELECT DISTINCT installation_id, conversation_key FROM ${T_IN} WHERE done_at IS NULL AND next_at <= now() LIMIT $1`, [limit]))
    .map((x) => ({ install: String(x.installation_id), key: String(x.conversation_key) }));
}
/** 그 이벤트가 온 자리 — 실행 코어가 «이 이벤트에서 난 실행» 이라고 알려 줄 때 답할 자리를 찾는다. sender 는 봇 글일 수도 있다. */
export async function placeOfEvent(c: Conv, eventKey: string): Promise<(Pick<SignalPlace, "channel" | "ts" | "root" | "scope"> & { sender: string }) | null> {
  const x = (await rows(`SELECT channel, ts, root, scope, sender FROM ${T_IN} WHERE installation_id = $1 AND conversation_key = $2 AND event_key = $3`, [c.install, c.key, eventKey]))[0];
  return x ? { channel: String(x.channel), ts: str(x.ts), root: str(x.root), scope: (str(x.scope) as SignalPlace["scope"]) ?? null, sender: String(x.sender) } : null;
}

// ── 대화 ────────────────────────────────────────────────────────────────────────────────────
const CONV_LINES = 30, CONV_CHARS = 12_000;
/** (순수) 앞 글을 줄 · 글자 상한 안으로 — 최근 것을 남긴다. */
export function trimLines(lines: ContextLine[], max = CONV_LINES, chars = CONV_CHARS): ContextLine[] {
  const out: ContextLine[] = [];
  let left = chars;
  for (let n = lines.length - 1; n >= 0 && out.length < max; n--) {
    const text = lines[n]!.text.slice(0, 2000);
    if ((left -= text.length + 40) < 0) break;
    out.unshift({ ...lines[n]!, text });
  }
  return out;
}
export async function rememberLine(c: Conv, line: ContextLine): Promise<void> {
  await withTx(async (db) => {
    const x = (await rows(`SELECT ahead_lines FROM ${T_CONV} WHERE installation_id = $1 AND conversation_key = $2 FOR UPDATE`, [c.install, c.key], db))[0];
    if (!x) return;
    await dataStores.agents(db).query(`UPDATE ${T_CONV} SET ahead_lines = $3::jsonb, updated_at = now() WHERE installation_id = $1 AND conversation_key = $2`,
      [c.install, c.key, JSON.stringify(trimLines([...(x.ahead_lines as ContextLine[]), line]))]);
  });
}
export async function aheadLines(c: Conv): Promise<{ lines: ContextLine[]; started: boolean }> {
  const x = (await rows(`SELECT ahead_lines, runtime_id FROM ${T_CONV} WHERE installation_id = $1 AND conversation_key = $2`, [c.install, c.key]))[0];
  return { lines: (x?.ahead_lines as ContextLine[] | undefined) ?? [], started: !!x?.runtime_id };
}
/** 실행 코어가 요청을 받았다 — 대화 번호 · 맡긴 사람을 적고, 함께 넘긴 앞 글을 비운다. */
export async function conversationTook(c: Conv, runtimeId: string, requester: string | null): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_CONV} SET runtime_id = $3, last_requester = COALESCE($4, last_requester), ahead_lines = '[]'::jsonb, updated_at = now() WHERE installation_id = $1 AND conversation_key = $2`, [c.install, c.key, runtimeId, requester]);
}
/** 시작하지 못한 대화의 앞 글을 지운다. */
export async function forgetUnstarted(c: Conv): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_CONV} SET ahead_lines = '[]'::jsonb WHERE installation_id = $1 AND conversation_key = $2 AND runtime_id IS NULL`, [c.install, c.key]);
}

export async function factsOf(c: Conv): Promise<ConversationFacts> {
  const [conv, runs, asks] = await Promise.all([
    rows(`SELECT last_requester, last_ended_at, runtime_id FROM ${T_CONV} WHERE installation_id = $1 AND conversation_key = $2`, [c.install, c.key]),
    rows(`SELECT run_id, requester, thread, stage FROM ${T_RUN} WHERE installation_id = $1 AND conversation_key = $2 AND ended_at IS NULL ORDER BY id`, [c.install, c.key]),
    rows(`SELECT * FROM ${T_ASK} WHERE installation_id = $1 AND conversation_key = $2 AND closed_at IS NULL AND state = 'open' AND (expires_at IS NULL OR expires_at > now()) ORDER BY id`, [c.install, c.key]),
  ]);
  const v = conv[0];
  const open: OpenRun[] = runs.map((x) => ({ runId: String(x.run_id), requesterExt: str(x.requester) ?? "", threadTs: str(x.thread), stage: String(x.stage) as ProgressStage }));
  //  따로 물은 것(private)은 대화의 글로 답할 수 없다 — 물은 자리의 단추로만 받는다(away).
  const prompts: OpenPrompt[] = asks.map(promptOf).map((p) => ({ ...(p.private ? { away: true as const } : {}),
    token: p.token, runId: p.runId, kind: p.kind, threadTs: p.thread, options: p.options, multiple: p.multiple, allowText: p.allowText, answerers: p.answerers, pressOnly: p.body?.confirm === true,
  }));
  return { known: !!v, open, prompts, last: v?.last_requester && ms(v.last_ended_at) !== null ? { requesterExt: String(v.last_requester), endedAt: ms(v.last_ended_at)! } : null };
}

// ── 실행 ────────────────────────────────────────────────────────────────────────────────────
/** 실행의 모습 — ends 는 부분 답변이 다음 답으로 넘어간 자리들(답이 여럿일 때만). */
export type SeenView = RunView & { ends?: number[] };
export interface RunRow extends Conv {
  runId: string; channel: string; thread: string | null; sourceTs: string | null; scope: "person" | "group" | "channel"; outside: boolean;
  requester: string | null; title: string | null; ahead: number; stopToken: string;
  view: SeenView; finale: Finale | null; shown: Shown; capsOff: string[]; rev: number; attempts: number; error: string | null; nextAt: number; createdAt: number; endedAt: number | null; settled: boolean;
}
const runOf = (x: Row): RunRow => ({
  install: String(x.installation_id), key: String(x.conversation_key), runId: String(x.run_id), channel: String(x.channel), thread: str(x.thread), sourceTs: str(x.source_ts),
  scope: String(x.scope) as RunRow["scope"], outside: x.outside === true, requester: str(x.requester), title: str(x.title), ahead: Number(x.ahead), stopToken: String(x.stop_token),
  view: x.view as SeenView, finale: (x.finale as Finale | null) ?? null, shown: { ...emptyShown(), ...(x.shown as Shown) }, capsOff: (x.caps_off as string[]) ?? [],
  rev: Number(x.rev), attempts: Number(x.attempts), error: str(x.error), nextAt: ms(x.next_at) ?? 0, createdAt: ms(x.created_at) ?? 0, endedAt: ms(x.ended_at), settled: x.settled_at !== null,
});
export interface NewRun extends Conv { runId: string; channel: string; thread: string | null; sourceTs: string | null; scope: RunRow["scope"]; outside: boolean; requester: string | null; title: string | null }

/** 실행의 답할 자리를 적는다 — 이미 있으면 그대로 둔다(사건이 먼저 와서 만들었을 수 있다). */
export async function ensureRun(r: NewRun, db: Db = itemsPool): Promise<void> {
  await dataStores.agents(db).query(
    `INSERT INTO ${T_RUN}(run_id, installation_id, conversation_key, channel, thread, source_ts, scope, outside, requester, title, stop_token, view, shown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb) ON CONFLICT (tenant_id, run_id) DO UPDATE SET title = COALESCE(${T_RUN}.title, EXCLUDED.title), requester = COALESCE(${T_RUN}.requester, EXCLUDED.requester)`,
    [r.runId, r.install, r.key, r.channel, r.thread, r.sourceTs, r.scope, r.outside, r.requester, r.title, newToken(), JSON.stringify(emptyRunView(r.runId)), JSON.stringify(emptyShown())]);
}
export async function lockRun(db: pg.PoolClient, runId: string): Promise<RunRow | null> {
  const x = (await rows(`SELECT * FROM ${T_RUN} WHERE run_id = $1 FOR UPDATE`, [runId], db))[0];
  return x ? runOf(x) : null;
}
export async function getRun(runId: string): Promise<RunRow | null> {
  const x = (await rows(`SELECT * FROM ${T_RUN} WHERE run_id = $1`, [runId]))[0];
  return x ? runOf(x) : null;
}
export async function runByStopToken(install: string, token: string): Promise<RunRow | null> {
  const x = (await rows(`SELECT * FROM ${T_RUN} WHERE installation_id = $1 AND stop_token = $2`, [install, token]))[0];
  return x ? runOf(x) : null;
}
/** 다시 그리게 한다 — 막혀서 쉬는 중(attempts)이면 그때까지 기다린다. */
const WAKE = `rev = rev + 1, next_at = CASE WHEN attempts > 0 THEN GREATEST(next_at, now()) ELSE now() END`;
/** 사건을 적용한 모습을 적고 다시 그리게 한다(막혀서 쉬는 중이면 그때까지 기다린다). 끝났으면 대화에 마지막으로 끝난 때를 남긴다. */
export async function saveView(db: pg.PoolClient, r: RunRow, view: SeenView, o: { finale?: Finale | null; ahead?: number } = {}): Promise<void> {
  const ended = view.ended !== null && r.endedAt === null;
  await dataStores.agents(db).query(
    `UPDATE ${T_RUN} SET view = $2::jsonb, stage = $3, finale = COALESCE($4::jsonb, finale), ahead = COALESCE($5, ahead), ${WAKE}, updated_at = now(),
            ended_at = CASE WHEN $6 THEN now() ELSE ended_at END WHERE run_id = $1`,
    [r.runId, JSON.stringify(view), view.stage, o.finale ? JSON.stringify(o.finale) : null, o.ahead ?? null, ended]);
  if (ended) await dataStores.agents(db).query(`UPDATE ${T_CONV} SET last_ended_at = now(), last_requester = COALESCE($3, last_requester), updated_at = now() WHERE installation_id = $1 AND conversation_key = $2`, [r.install, r.key, r.requester]);
}
/** 중단 요청을 넘겼다 — 멈춘 것이 확인되기 전까지 «중단하고 있다» 로 보인다. */
export async function markCancelling(runId: string): Promise<void> {
  await withTx(async (db) => {
    const r = await lockRun(db, runId);
    if (r && !r.view.ended) await saveView(db, r, { ...r.view, stage: "cancelling" });
  });
}

/** 그릴 자리를 잡는다 — 다른 프로세스가 그리는 중이거나 다 그렸으면 null. */
export async function leaseRun(runId: string, by: string, sec: number): Promise<RunRow | null> {
  const x = (await rows(
    `UPDATE ${T_RUN} SET lease_until = now() + make_interval(secs => $3::int), lease_by = $2 WHERE run_id = $1 AND settled_at IS NULL
        AND (lease_until IS NULL OR lease_until < now() OR lease_by = $2) RETURNING *`, [runId, by, sec]))[0];
  return x ? runOf(x) : null;
}
/** 이 실행을 그리는 자리가 풀리기까지 — 다 보인 실행이면 null. */
export async function runHeldFor(runId: string): Promise<number | null> {
  return heldFor(await rows(`SELECT ${HELD_MS} AS ms FROM ${T_RUN} WHERE run_id = $1 AND settled_at IS NULL`, [runId]));
}
export interface DrawnPatch { shown?: Shown; capsOff?: string[]; attempts?: number; error?: string | null }
/** 그린 만큼 적는다(자리를 쥔 쪽만 쓴다). */
export async function saveDrawn(runId: string, by: string, p: DrawnPatch): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE ${T_RUN} SET shown = COALESCE($3::jsonb, shown), caps_off = COALESCE($4::jsonb, caps_off), attempts = COALESCE($5, attempts), error = CASE WHEN $6 THEN $7 ELSE error END, updated_at = now()
      WHERE run_id = $1 AND lease_by = $2`,
    [runId, by, p.shown ? JSON.stringify(p.shown) : null, p.capsOff ? JSON.stringify(p.capsOff) : null, p.attempts ?? null, p.error !== undefined, p.error ?? null]);
  return (r.rowCount ?? 0) > 0;
}
/** 자리를 놓고 다음에 깨울 때를 적는다. 돌려주는 수(rev)가 그리기 시작할 때와 다르면 그사이 새 일이 왔다 — 곧바로 다시 그린다. */
export async function releaseRun(runId: string, by: string, nextAt: number | null): Promise<number | null> {
  const x = (await rows(`UPDATE ${T_RUN} SET lease_until = NULL, lease_by = NULL, next_at = COALESCE(to_timestamp($3::double precision / 1000), next_at) WHERE run_id = $1 AND lease_by = $2 RETURNING rev`, [runId, by, nextAt]))[0];
  return x ? Number(x.rev) : null;
}
/** 끝까지 보였다(또는 더 보일 수 없다) — 글은 지우고 올린 글의 자리만 남긴다(답의 정본은 실행 코어에 있다). 그사이 새 일이 왔으면 닫지 않는다(false). */
export async function settleRun(r: RunRow, by: string, error: string | null): Promise<boolean> {
  const shown: Shown = { ...r.shown, text: "", pending: null, note: null, layout: null, done: true };
  const x = await dataStores.agents(itemsPool).query(
    `UPDATE ${T_RUN} SET settled_at = now(), lease_until = NULL, lease_by = NULL, error = $4, finale = NULL, title = NULL,
            shown = $5::jsonb, view = view || '{"text":"","note":""}'::jsonb, updated_at = now() WHERE run_id = $1 AND lease_by = $2 AND rev = $3`,
    [r.runId, by, r.rev, error?.slice(0, 300) ?? null, JSON.stringify(shown)]);
  return (x.rowCount ?? 0) > 0;
}
/** 같은 자리(스레드)에 아직 끝나지 않은 다른 실행이 있나 — 있으면 처리 중 표시를 풀지 않는다. */
export async function othersOpen(r: RunRow): Promise<boolean> {
  return (await rows(`SELECT 1 FROM ${T_RUN} WHERE installation_id = $1 AND channel = $2 AND thread IS NOT DISTINCT FROM $3 AND run_id <> $4 AND ended_at IS NULL LIMIT 1`, [r.install, r.channel, r.thread, r.runId])).length > 0;
}
/** 깨울 때가 된 실행 — 다른 프로세스가 쥔 것도 준다(그쪽이 꺼졌으면 자리가 풀리는 때에 이어받는다). */
export async function dueRuns(limit: number): Promise<string[]> {
  return (await rows(`SELECT run_id FROM ${T_RUN} WHERE settled_at IS NULL AND next_at <= now() ORDER BY next_at LIMIT $1`, [limit])).map((x) => String(x.run_id));
}
/**
 * 한동안 사건이 없는 열린 실행 — 놓친 사건을 실행 코어에 묻는다. 물은 때를 적어 돌아가며 보고, 오래 조용한 것일수록 뜸하게 본다(조용한 지 두 시간이면 12분마다 · 길어도 30분마다):
 *  답을 기다리느라 며칠씩 조용한 실행이 많아도 방금 놓친 실행의 차례가 밀리지 않게.
 */
export async function quietRuns(limit: number): Promise<Array<{ runId: string; lastSeq: number; install: string; key: string }>> {
  return (await rows(
    `UPDATE ${T_RUN} SET checked_at = now() WHERE id IN (
       SELECT id FROM ${T_RUN} WHERE ended_at IS NULL AND settled_at IS NULL AND updated_at < now() - interval '2 minutes'
          AND (checked_at IS NULL OR checked_at < updated_at OR checked_at < now() - LEAST(interval '30 minutes', GREATEST(interval '2 minutes', (now() - updated_at) / 10)))
        ORDER BY GREATEST(updated_at, checked_at) LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING run_id, installation_id, conversation_key, (view->>'lastSeq')::int AS seq`, [limit]))
    .map((x) => ({ runId: String(x.run_id), lastSeq: Number(x.seq ?? 0), install: String(x.installation_id), key: String(x.conversation_key) }));
}

// ── 물음(선택 · 승인) ────────────────────────────────────────────────────────────────────────
export interface PromptPost { channel: string; ref: string }
/** confirm = 본인 확인 카드 — 되돌리기 어려운 일이라 단추로만 받는다 */
export interface PromptBody { text: string; fields?: Array<{ name: string; value: string }>; confirm?: true }
export interface PromptRow extends Conv {
  id: number; token: string; runId: string; kind: "choice" | "approval"; waitId: string; approvalId: string | null; body: PromptBody | null;
  options: Array<{ id: string; label: string; description?: string }>; multiple: boolean; allowText: boolean; answerers: string[]; private: boolean; thread: string | null;
  posts: PromptPost[]; state: "new" | "open" | "sending" | "answered" | "closed"; answer: string | null; answeredBy: string | null; expiresAt: number | null; drawn: boolean;
  /** 올리려 한 적이 있다 — 있으면 다시 올리기 전에 먼저 찾아본다 */
  tried: boolean; createdAt: number;
}
const promptOf = (x: Row): PromptRow => ({
  install: String(x.installation_id), key: String(x.conversation_key), id: Number(x.id), token: String(x.token), runId: String(x.run_id), kind: x.kind === "approval" ? "approval" : "choice",
  waitId: String(x.wait_id), approvalId: str(x.approval_id), body: (x.body as PromptBody | null) ?? null, options: (x.options as PromptRow["options"]) ?? [],
  multiple: x.multiple === true, allowText: x.allow_text === true, answerers: (x.answerers as string[]) ?? [], private: x.private === true, thread: str(x.thread),
  posts: (x.posts as PromptPost[]) ?? [], state: String(x.state) as PromptRow["state"], answer: str(x.answer), answeredBy: str(x.answered_by), expiresAt: ms(x.expires_at), drawn: x.drawn === true,
  tried: x.tried_at !== null, createdAt: ms(x.created_at) ?? 0,
});
export async function addPrompt(db: pg.PoolClient, r: RunRow, p: {
  kind: "choice" | "approval"; waitId: string; approvalId: string | null; body: PromptBody; options: PromptRow["options"]; multiple: boolean; allowText: boolean;
  answerers: string[]; private: boolean; expiresAt: string | null;
}): Promise<void> {
  await dataStores.agents(db).query(
    `INSERT INTO ${T_ASK}(token, run_id, installation_id, conversation_key, kind, wait_id, approval_id, body, options, multiple, allow_text, answerers, private, thread, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12::text[],$13,$14,$15) ON CONFLICT (tenant_id, run_id, wait_id) DO NOTHING`,
    [newToken(), r.runId, r.install, r.key, p.kind, p.waitId, p.approvalId, JSON.stringify(p.body), JSON.stringify(p.options), p.multiple, p.allowText, p.answerers, p.private, r.thread, p.expiresAt]);
}
export async function promptByToken(install: string, token: string): Promise<PromptRow | null> {
  const x = (await rows(`SELECT * FROM ${T_ASK} WHERE installation_id = $1 AND token = $2`, [install, token]))[0];
  return x ? promptOf(x) : null;
}
/** 본인에게만 물은 것이 걸려 있나 — 있으면 그 종류. */
export async function privateAsk(runId: string): Promise<{ kind: "choice" | "approval"; answerers: string[] } | null> {
  const x = (await rows(`SELECT kind, answerers FROM ${T_ASK} WHERE run_id = $1 AND private AND closed_at IS NULL AND answerers <> '{}' ORDER BY id DESC LIMIT 1`, [runId]))[0];
  return x ? { kind: x.kind === "approval" ? "approval" : "choice", answerers: (x.answerers as string[]) ?? [] } : null;
}
/** 그 스레드에 그때 뒤로 사람이 쓴 글이 있나 — 끝 글을 진행 글 자리에 바꿔 쓰면 그 글 위에 놓인다. 단추 누름(i:)과 메신저의 중단 단추(ts 없음)는 글이 아니다. */
export async function saidAfter(r: Pick<RunRow, "install" | "key" | "channel" | "thread">, at: number): Promise<boolean> {
  return (await rows(`SELECT 1 FROM ${T_IN} WHERE installation_id = $1 AND conversation_key = $2 AND channel = $3 AND ts IS NOT NULL AND COALESCE(root, ts) = $4 AND event_key NOT LIKE 'i:%'
    AND created_at > to_timestamp($5::double precision / 1000) LIMIT 1`, [r.install, r.key, r.channel, r.thread, at])).length > 0;
}
/** 아직 그리지 않은 물음 — 새 것은 올리고, 답했거나 닫힌 것은 올린 글을 고친다. */
export async function undrawnPrompts(runId: string): Promise<PromptRow[]> {
  return (await rows(`SELECT * FROM ${T_ASK} WHERE run_id = $1 AND NOT drawn ORDER BY id`, [runId])).map(promptOf);
}
/** 올리기 전에 적는다 — 올린 뒤 적기 전에 죽어도 다음에 찾아보게. */
export async function promptTrying(id: number): Promise<void> { await dataStores.agents(itemsPool).query(`UPDATE ${T_ASK} SET tried_at = now() WHERE id = $1`, [id]); }
export async function promptPosted(id: number, posts: PromptPost[], done: boolean): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_ASK} SET posts = $2::jsonb, drawn = CASE WHEN state IN ('new','open','sending') THEN $3 ELSE false END, state = CASE WHEN state = 'new' AND $3 THEN 'open' ELSE state END WHERE id = $1`, [id, JSON.stringify(posts), done]);
}
/** 고친 글까지 마쳤다 — 물음의 글은 지운다. */
export async function promptRedrawn(id: number): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE ${T_ASK} SET drawn = true, body = NULL, closed_at = COALESCE(closed_at, now()) WHERE id = $1`, [id]);
}
/**
 * 답을 넘길 자리를 잡는다 — 그사이 지난 항목이 되지 않게. 한 대화의 일은 한 번에 하나만 처리하므로(leaseConversation), 이미 «넘기는 중» 이면 앞 시도가 죽은 것이다:
 *  같은 이벤트 번호로 다시 넘기고, 실행 코어가 이미 받았으면 duplicate 로 알려 준다.
 */
export async function takePrompt(id: number): Promise<boolean> {
  return ((await dataStores.agents(itemsPool).query(`UPDATE ${T_ASK} SET state = 'sending' WHERE id = $1 AND state IN ('open','sending')`, [id])).rowCount ?? 0) > 0;
}
export async function reopenPrompt(id: number): Promise<void> { await dataStores.agents(itemsPool).query(`UPDATE ${T_ASK} SET state = 'open' WHERE id = $1 AND state = 'sending'`, [id]); }
/** 물음을 닫고 그 실행을 다시 그리게 한다. answer 가 있으면 «이렇게 답했다» 로 고쳐 보인다. */
export async function closePrompt(p: PromptRow, answer: { text: string; by: string | null } | null): Promise<void> {
  await withTx(async (db) => {
    await dataStores.agents(db).query(`UPDATE ${T_ASK} SET state = $2, answer = $3, answered_by = $4, closed_at = now(), drawn = false WHERE id = $1`, [p.id, answer ? "answered" : "closed", answer?.text.slice(0, 500) ?? null, answer?.by ?? null]);
    await wakeRun(db, p.runId);
  });
}
/** 실행이 다시 돌거나 끝났다 — 남은 물음은 지난 것이다. */
export async function closePrompts(db: pg.PoolClient, runId: string): Promise<void> {
  await dataStores.agents(db).query(`UPDATE ${T_ASK} SET state = 'closed', closed_at = now(), drawn = false WHERE run_id = $1 AND state IN ('new','open')`, [runId]);
}
/** 기한이 지난 물음을 닫고 그 실행을 다시 그리게 한다 — 한 문장이라 사이에서 끊기지 않는다. */
export async function expirePrompts(): Promise<string[]> {
  return (await rows(
    `WITH late AS (UPDATE ${T_ASK} SET state = 'closed', closed_at = now(), drawn = false WHERE state IN ('new','open') AND expires_at <= now() RETURNING run_id)
     UPDATE ${T_RUN} SET ${WAKE}, settled_at = NULL WHERE run_id IN (SELECT run_id FROM late) RETURNING run_id`)).map((x) => String(x.run_id));
}
/** 다시 그리게 한다. 이미 다 보인 실행이면(끝난 뒤 물음 글만 고칠 일) 다시 연다. */
async function wakeRun(db: pg.PoolClient, runId: string): Promise<void> {
  await dataStores.agents(db).query(`UPDATE ${T_RUN} SET ${WAKE}, settled_at = NULL WHERE run_id = $1`, [runId]);
}

/** 정비가 볼 것이 있나 — 대부분의 워크스페이스는 없다(30초마다 조회 하나로 끝낸다). */
export async function hasOpenWork(): Promise<boolean> {
  return (await rows(`SELECT EXISTS(SELECT 1 FROM ${T_IN} WHERE done_at IS NULL) OR EXISTS(SELECT 1 FROM ${T_RUN} WHERE settled_at IS NULL) AS open`))[0]?.open === true;
}

// ── 정비 ────────────────────────────────────────────────────────────────────────────────────
/** 보존 — 받은 일 · 부르지 않은 앞 글 7일 · 실행 · 물음 · 발송 30일 · 대화의 자리 180일 · 계정 연결 1일. */
export async function pruneMessenger(): Promise<void> {
  //  실행 코어가 끝을 알려 주지 못한 실행 — 두 주 동안 아무 일이 없으면 닫고 글을 지운다(물음의 기한은 이보다 짧다).
  await dataStores.agents(itemsPool).query(
    `UPDATE ${T_RUN} SET ended_at = COALESCE(ended_at, now()), settled_at = now(), lease_until = NULL, lease_by = NULL, title = NULL, finale = NULL, error = '오래 소식이 없어 닫았습니다',
            view = view || '{"text":"","note":""}'::jsonb, shown = shown || '{"text":"","pending":null,"layout":null,"done":true}'::jsonb
      WHERE settled_at IS NULL AND updated_at < now() - interval '14 days'`);
  await dataStores.agents(itemsPool).query(`UPDATE ${T_CONV} SET ahead_lines = '[]'::jsonb WHERE ahead_lines <> '[]'::jsonb AND updated_at < now() - interval '7 days'`);
  await dataStores.agents(itemsPool).query(`DELETE FROM ${T_IN} WHERE created_at < now() - interval '7 days'`);
  await dataStores.agents(itemsPool).query(`DELETE FROM ${T_ASK} WHERE created_at < now() - interval '30 days'`);
  await dataStores.agents(itemsPool).query(`DELETE FROM ${T_RUN} WHERE created_at < now() - interval '30 days' AND (settled_at IS NOT NULL OR ended_at IS NOT NULL)`);
  await dataStores.agents(itemsPool).query(`DELETE FROM org_messenger_send WHERE created_at < now() - interval '30 days'`);
  await dataStores.connect(itemsPool).query(`DELETE FROM org_messenger_link WHERE expires_at < now() - interval '1 day'`);
  await dataStores.agents(itemsPool).query(`DELETE FROM ${T_CONV} WHERE updated_at < now() - interval '180 days' AND (lease_until IS NULL OR lease_until < now())`);
}
/** 다리를 지웠다 — 그 설치의 대화 기록을 모두 지운다. */
export async function forgetInstallation(install: string): Promise<void> {
  for (const t of [T_IN, T_ASK, T_RUN, T_CONV, "org_messenger_send", "org_messenger_contact", "org_messenger_link"]) await (t==="org_messenger_link"?dataStores.connect:dataStores.agents)(itemsPool).query(`DELETE FROM ${t} WHERE installation_id = $1`, [install]);
}

// ── 발송 · 주소록(다른 앱이 부르는 보내기) ───────────────────────────────────────────────────────
export interface SendRow { state: "sending" | "sent" | "failed" | "unknown"; output: Record<string, unknown> | null; error: string | null }
/** 이 부름을 처음 적은 쪽만 null 을 받는다 — 이미 있으면 그 결과. */
export async function claimSend(s: { callId: string; app: string; requester: string; install: string; recipient: string }): Promise<SendRow | null> {
  const mine = await rows(`INSERT INTO org_messenger_send(call_id, caller_app, requester, installation_id, recipient) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, call_id) DO NOTHING RETURNING id`, [s.callId, s.app, s.requester, s.install, s.recipient]);
  if (mine.length) return null;
  const x = (await rows(`SELECT state, output, error FROM org_messenger_send WHERE call_id = $1`, [s.callId]))[0]!;
  return { state: String(x.state) as SendRow["state"], output: (x.output as Record<string, unknown> | null) ?? null, error: str(x.error) };
}
export async function finishSend(callId: string, r: SendRow): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE org_messenger_send SET state = $2, output = $3::jsonb, error = $4, updated_at = now() WHERE call_id = $1`, [callId, r.state, r.output ? JSON.stringify(r.output) : null, r.error?.slice(0, 300) ?? null]);
}
export interface Contact { key: string; kind: "person" | "place"; address: string; name: string | null }
export async function listContacts(install: string): Promise<Contact[]> {
  return (await rows(`SELECT key, kind, address, name FROM org_messenger_contact WHERE installation_id = $1 ORDER BY kind, key`, [install])).map((x) => ({ key: String(x.key), kind: x.kind === "place" ? "place" : "person", address: String(x.address), name: str(x.name) }));
}
export async function setContact(install: string, c: Contact, by: string): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_messenger_contact(installation_id, key, kind, address, name, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, installation_id, key) DO UPDATE SET kind = EXCLUDED.kind, address = EXCLUDED.address, name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = now()`, [install, c.key, c.kind, c.address, c.name, by]);
}
export async function removeContact(install: string, key: string): Promise<boolean> {
  return ((await dataStores.agents(itemsPool).query(`DELETE FROM org_messenger_contact WHERE installation_id = $1 AND key = $2`, [install, key])).rowCount ?? 0) > 0;
}

// ── 본인 확인 링크 ─────────────────────────────────────────────────────────────────────────────
const hashOf = (token: string): string => crypto.createHash("sha256").update(token).digest("hex");
/** 새 링크를 만든다 — 같은 사람의 앞 링크는 곧바로 못 쓰게 한다. 돌려주는 글은 한 번만 볼 수 있다(표에는 해시만).
 *  번호를 받아 둔 링크는 두고 간다: 번호를 보내기 전에 다른 말을 먼저 해도 화면에 보인 번호가 그대로 통해야 한다. */
export async function newLink(install: string, externalId: string, name: string | null, minutes: number): Promise<string> {
  const token = newToken();
  await dataStores.connect(itemsPool).query(`UPDATE org_messenger_link SET expires_at = now() WHERE installation_id = $1 AND external_id = $2 AND used_at IS NULL AND expires_at > now() AND code_hash IS NULL`, [install, externalId]);
  await dataStores.connect(itemsPool).query(`INSERT INTO org_messenger_link(token_hash, installation_id, external_id, display_name, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5::int))`, [hashOf(token), install, externalId, name, minutes]);
  return token;
}
export interface LinkRow { install: string; externalId: string; name: string | null; /** 번호를 받아 간 구성원 */ codeFor: string | null }
const linkRow = (x: Record<string, unknown>): LinkRow => ({ install: String(x.installation_id), externalId: String(x.external_id), name: str(x.display_name), codeFor: x.code_hash ? str(x.code_member) : null });
export async function openLink(token: string): Promise<LinkRow | null> {
  const x = (await rows(`SELECT installation_id, external_id, display_name, code_hash, code_member FROM org_messenger_link WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()`, [hashOf(token)]))[0];
  return x ? linkRow(x) : null;
}
/** 이 구성원이 이미 쓴 링크인가 — 번호로 이어진 것을 화면이 되물을 때 본다. */
export async function linkUsedBy(token: string, member: string): Promise<LinkRow | null> {
  const x = (await rows(`SELECT installation_id, external_id, display_name, code_hash, code_member FROM org_messenger_link WHERE token_hash = $1 AND used_at IS NOT NULL AND member_id = $2`, [hashOf(token), member]))[0];
  return x ? linkRow(x) : null;
}
/** 링크를 쓴다 — 먼저 쓴 하나만 true. */
export async function useLink(token: string, member: string): Promise<boolean> {
  return ((await dataStores.connect(itemsPool).query(`UPDATE org_messenger_link SET used_at = now(), member_id = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()`, [hashOf(token), member])).rowCount ?? 0) > 0;
}

/** 번호를 틀릴 수 있는 횟수. */
const CODE_TRIES = 5;
const codeHash = (install: string, externalId: string, code: string): string => hashOf(`${install}|${externalId}|${code}`);
/** 링크에 번호를 건다 — 그 메신저 계정이 이 번호를 보내면 member 에게 이어진다. 같은 사람의 다른 링크 · 앞 번호는 못 쓰게 한다. 링크가 끝났으면 false. */
export async function issueCode(token: string, l: LinkRow, member: string, code: string, minutes: number): Promise<boolean> {
  const id = (await linkRows(`UPDATE org_messenger_link SET code_hash = $2, code_member = $3, code_tries = 0, expires_at = now() + make_interval(mins => $4::int) WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING id`,
    [hashOf(token), codeHash(l.install, l.externalId, code), member, minutes]))[0]?.id;
  if (id === undefined) return false;
  await dataStores.connect(itemsPool).query(`UPDATE org_messenger_link SET expires_at = now() WHERE installation_id = $1 AND external_id = $2 AND used_at IS NULL AND expires_at > now() AND id <> $3`, [l.install, l.externalId, id]);
  return true;
}
/**
 * 그 메신저 계정이 보낸 번호를 맞춰 본다 — 걸린 번호가 없으면 none. 다섯 번 틀리면 그 번호는 끝난다.
 *  맞아도 아직 쓴 것으로 적지 않는다: 잇기 전에 죽으면 다시 처리할 때 같은 번호가 또 맞아야 한다. 이은 뒤에 finishCode 로 닫는다.
 */
export async function matchCode(install: string, externalId: string, code: string): Promise<{ state: "none" | "wrong" | "spent" } | { state: "ok"; id: string; member: string }> {
  const x = (await linkRows(
    `UPDATE org_messenger_link SET code_tries = code_tries + CASE WHEN code_hash = $3 THEN 0 ELSE 1 END,
        expires_at = CASE WHEN code_hash <> $3 AND code_tries + 1 >= $4 THEN now() ELSE expires_at END
      WHERE id = (SELECT id FROM org_messenger_link WHERE installation_id = $1 AND external_id = $2 AND code_hash IS NOT NULL AND used_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 1)
        AND used_at IS NULL AND code_tries < $4 RETURNING id, code_member, code_tries, code_hash = $3 AS hit`, [install, externalId, codeHash(install, externalId, code), CODE_TRIES]))[0];
  if (!x) return { state: "none" };
  return x.hit === true && x.code_member ? { state: "ok", id: String(x.id), member: String(x.code_member) } : { state: Number(x.code_tries) >= CODE_TRIES ? "spent" : "wrong" };
}
/** 맞은 번호를 닫는다 — 이은 뒤에(또는 이을 수 없다고 정해진 뒤에) 부른다. */
export async function finishCode(id: string, member: string): Promise<void> {
  await dataStores.connect(itemsPool).query(`UPDATE org_messenger_link SET used_at = now(), member_id = $2 WHERE id = $1 AND used_at IS NULL`, [id, member]);
}
