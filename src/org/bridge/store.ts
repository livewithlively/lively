// 다리 — 행 읽고 쓰기만 한다. 판정은 plan.ts · slack/plan.ts · webhook/plan.ts · 흐름은 core.ts · manager.ts.
//  ⚠ 모든 조회는 요청 · 정비 컨텍스트(RLS)의 테넌트로 좁혀진다 — 소켓 콜백의 이벤트 처리도 그 연결을 연 테넌트로 감싸서 부른다(core.ts inTenant).
//
// ── 표 이름은 예전 그대로(org_slack_bridge · org_slack_bridge_event · org_slack_bridge_call) ────────────────────────────
//  다리는 받는 방식(transport)을 가리지 않게 됐지만(상민 2026-12-02) 표 이름은 바꾸지 않았다. 매니지드 롤은 새 게이트웨이가 공용 DB 마이그레이션보다
//   먼저 몇 분 돌고(roll-order-migrate-after-gw-swap-auth-outage-2026-10-20), 셀프호스트는 새 컨테이너가 마이그레이션하는 동안 옛 컨테이너가
//   서빙한다 — 표 이름을 바꾸면 어느 한쪽이 그 사이 표를 못 찾아 슬랙 연결을 놓는다. 칸을 더해 넓혔다: transport · config(웹훅 검증 · 모양).
//   물리 칸 channels = places · bot_messages = bot_events(API 이름).
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { isBridgeTransport, isSlackTransport, type BridgeInput, type BridgeRow, type BridgeStatus, type BridgeTransport, type SlackAppConfig, type TokenRef, type WebhookConfig, type WebhookShape, type WebhookVerify } from "./plan.js";
import { DEFAULT_SETTINGS, type ConversationSettings } from "../../messenger/decide.js";
import { HttpError } from "../../http-error.js";

const T_BRIDGE = "org_slack_bridge";
const T_EVENT = "org_slack_bridge_event";
const T_CALL = "org_slack_bridge_call";

const BASE_COLS = `id, app_id, route, enabled, app_token_ref, bot_token_ref, events, channels, bot_messages, bot_ids, run_as, react, note, status, created_at, updated_at, updated_by`;
//  뒤에 더한 칸 — run_as_human(#1792) · transport · config(공통 다리). ★ 매니지드 롤 창(새 게이트웨이가 옛 스키마로 도는 몇 분)에는 칸이 아직 없다(42703).
//   칸 묶음에만 두면 그동안 다리 조회 · 맞추기(30초마다 · 워크스페이스마다)가 모두 실패해 새 게이트웨이가 슬랙 연결을 하나도 붙이지 못한다.
//   그래서 «칸 없음» 오류가 나면 실제로 있는 칸을 한 번 물어(information_schema · 30초 기억) 그 칸으로만 읽고 쓴다 — 칸이 일부만 있어도 짐작하지 않는다.
//   없는 칸은 없는 것으로 읽는다: transport 가 없으면 그 행은 slack_socket(그 칸이 생기기 전에는 슬랙 다리뿐이었다) · run_as_human 은 false.
//   저장은 있는 칸만으로 뜻이 같게 적을 수 있을 때만 적고, 아니면 503(몇 분 뒤 다시) — agent-jobs/store.ts SHARED_SEAT_COL 과 같은 까닭.
const OPTIONAL_COLS = ["run_as_human", "transport", "config", "agent_only"] as const;
type OptionalCol = (typeof OPTIONAL_COLS)[number];
const FULL_COLS = `${BASE_COLS}, ${OPTIONAL_COLS.join(", ")}`;
const undefinedColumn = (e: unknown): boolean => (e as { code?: string })?.code === "42703";
let colCache: { at: number; cols: ReadonlySet<OptionalCol> } | null = null;
let colProbes = 0;
/** 시험 전용 — 있는 칸을 information_schema 에 물은 횟수(롤 창 동안 요청마다 묻지 않는지 잰다). */
export const bridgeColumnProbesForTest = (): number => colProbes;
/** 지금 표에 있는 뒤 칸들 — «칸 없음» 오류 뒤에만 묻는다(평소에는 FULL_COLS 한 번이면 된다). */
async function presentOptionalCols(): Promise<ReadonlySet<OptionalCol>> {
  if (colCache && Date.now() - colCache.at < 30_000) return colCache.cols;
  colProbes++;
  const r = await itemsPool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = ANY($2::text[])`,
    [T_BRIDGE, [...OPTIONAL_COLS]]);
  const cols = new Set(r.rows.map((x) => x.column_name).filter((c): c is OptionalCol => (OPTIONAL_COLS as readonly string[]).includes(c)));
  colCache = { at: Date.now(), cols };
  return cols;
}
const colsOf = (present: ReadonlySet<OptionalCol>): string => [BASE_COLS, ...OPTIONAL_COLS.filter((c) => present.has(c))].join(", ");
/**
 * 있는 칸으로 한 번 해 본다 — 기억한 칸(30초 · 롤 창 동안 요청마다 information_schema 를 묻지 않게)으로 하고, 그래도 «칸 없음» 이면 기억이 낡은 것이니
 *  버리고 다시 물어 한 번 더 한다(그 사이 칸이 바뀌었다).
 */
async function withPresentCols<T>(fn: (present: ReadonlySet<OptionalCol>) => Promise<T>): Promise<T> {
  try {
    return await fn(await presentOptionalCols());
  } catch (e) {
    if (!undefinedColumn(e)) throw e;
    colCache = null;
    return fn(await presentOptionalCols());
  }
}

/** 다리 행 읽기 — 뒤 칸이 아직 없으면(롤 창) 있는 칸까지만 다시 읽는다(norm 이 기본값으로 채운다). */
async function readBridges(tail: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  try {
    return (await itemsPool.query(`SELECT ${FULL_COLS} FROM ${T_BRIDGE} ${tail}`, params)).rows as Record<string, unknown>[];
  } catch (e) {
    if (!undefinedColumn(e)) throw e;
  }
  return withPresentCols(async (present) => (await itemsPool.query(`SELECT ${colsOf(present)} FROM ${T_BRIDGE} ${tail}`, params)).rows as Record<string, unknown>[]);
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);
const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string" || typeof x === "number").map(String) : []);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const refOf = (v: unknown): TokenRef | null => {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return { owner: String(o.owner ?? "gateway"), kind: String(o.kind ?? ""), scope_key: String(o.scope_key ?? "") };
};

/** config → 웹훅 검증 · 모양(저장할 때 이미 검사한 모양 — 손으로 고친 행도 깨지지 않게 칸마다 기본값으로 채운다). 검증 비밀 칸이 없으면 null. */
function webhookConfigOf(raw: unknown): WebhookConfig | null {
  const c = objOf(raw);
  const v = objOf(c.verify);
  const secret = refOf(v.secret_ref);
  if (!secret) return null;
  const kind = v.kind === "token_header" || v.kind === "hmac_sha256" ? v.kind : "token_query";
  const verify: WebhookVerify = {
    kind, name: typeof v.name === "string" ? v.name : kind === "token_query" ? "token" : "", prefix: typeof v.prefix === "string" ? v.prefix : "",
    encoding: v.encoding === "base64" ? "base64" : "hex", timestamp_header: strOrNull(v.timestamp_header),
    template: typeof v.template === "string" && v.template.includes("{body}") ? v.template : "{body}",
    tolerance_s: Number.isInteger(v.tolerance_s) ? Number(v.tolerance_s) : 300, secret_ref: secret,
  };
  const s = objOf(c.shape);
  const shape: WebhookShape = {
    system: strOrNull(s.system), type: strOrNull(s.type), key: strOrNull(s.key), actor: strOrNull(s.actor), actor_type: strOrNull(s.actor_type),
    member_types: strs(s.member_types), bot_types: strs(s.bot_types), place: strOrNull(s.place), ignore_actors: strs(s.ignore_actors),
  };
  return { verify, shape };
}

/** config → 대화 방식. 켠 값만 켠 것으로 읽는다 — 옛 게이트웨이가 config 를 비워 저장했으면 꺼진 것이다(종전 경로). */
function conversationOf(raw: unknown): ConversationSettings {
  const c = objOf(objOf(raw).conversation);
  return { enabled: c.enabled === true, colleagues: c.colleagues === true, thread_replies: c.thread_replies === "mention" ? "mention" : DEFAULT_SETTINGS.thread_replies };
}
function slackAppOf(raw: unknown): SlackAppConfig {
  const c = objOf(objOf(raw).slack);
  return { mode: c.mode === "relay" ? "relay" : "direct", app_id: strOrNull(c.app_id), team_id: strOrNull(c.team_id), bot_user_id: strOrNull(c.bot_user_id), bot_id: strOrNull(c.bot_id), signing_secret_ref: refOf(c.signing_secret_ref) };
}

function norm(r: Record<string, unknown>): BridgeRow {
  const transport: BridgeTransport = isBridgeTransport(r.transport) ? r.transport : "slack_socket";
  return {
    id: String(r.id), transport, app_id: String(r.app_id), route: String(r.route), enabled: r.enabled === true,
    app_token_ref: transport === "slack_socket" ? refOf(r.app_token_ref) : null,
    bot_token_ref: isSlackTransport(transport) ? refOf(r.bot_token_ref) : null,
    webhook: transport === "webhook" ? webhookConfigOf(r.config) : null,
    slack_app: transport === "slack_http" ? slackAppOf(r.config) : null,
    conversation: isSlackTransport(transport) ? conversationOf(r.config) : { ...DEFAULT_SETTINGS },
    events: strs(r.events), places: strs(r.channels), bot_events: r.bot_messages === true, bot_ids: strs(r.bot_ids),
    run_as: strOrNull(r.run_as), run_as_human: r.run_as_human === true, agent_only: r.agent_only === true, react: strOrNull(r.react),
    note: strOrNull(r.note), status: (r.status && typeof r.status === "object" ? r.status : {}) as BridgeStatus,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at), updated_by: strOrNull(r.updated_by),
  };
}

export async function listBridges(o: { enabledOnly?: boolean; transport?: BridgeTransport } = {}): Promise<BridgeRow[]> {
  const rows = (await readBridges(`${o.enabledOnly ? "WHERE enabled" : ""} ORDER BY id`)).map(norm);
  return o.transport ? rows.filter((r) => r.transport === o.transport) : rows;
}

export async function getBridge(id: string): Promise<BridgeRow | null> {
  const row = (await readBridges(`WHERE id=$1`, [id]))[0];
  return row ? norm(row) : null;
}

/**
 * 저장 — 있으면 고치고(상태는 그대로) 없으면 만든다. 뒤 칸이 아직 없으면(롤 창 — 위 머리말) 있는 칸만으로 뜻이 같게 적을 수 있는 것만 적는다:
 *  transport 칸이 없으면 슬랙 다리만(웹훅 다리는 받는 방식 · 검증을 담을 자리가 없고, 옛 표는 토큰 칸이 비면 거절한다) · run_as_human 칸이 없으면 끈 값만.
 *  나머지는 503 으로 까닭을 말한다(칸 없이 적으면 조용히 다른 다리가 된다).
 */
export async function upsertBridge(b: BridgeInput, actor: string): Promise<BridgeRow> {
  const talk = conversationOf({ conversation: b.conversation });   // 안 준 칸은 꺼진 것이다
  const config = b.transport === "webhook" && b.webhook ? { verify: b.webhook.verify, shape: b.webhook.shape }
    : { ...(b.slack_app ? { slack: b.slack_app } : {}), ...(talk.enabled || talk.colleagues || talk.thread_replies !== DEFAULT_SETTINGS.thread_replies ? { conversation: talk } : {}) };
  const write = async (present: ReadonlySet<OptionalCol>): Promise<BridgeRow> => {
    const cols = ["id", "app_id", "route", "enabled", "app_token_ref", "bot_token_ref", "events", "channels", "bot_messages", "bot_ids", "run_as", "react", "note", "updated_by"];
    const casts = ["", "", "", "", "::jsonb", "::jsonb", "::text[]", "::text[]", "", "::text[]", "", "", "", ""];
    const vals: unknown[] = [b.id, b.app_id, b.route, b.enabled, b.app_token_ref ? JSON.stringify(b.app_token_ref) : null, b.bot_token_ref ? JSON.stringify(b.bot_token_ref) : null,
      b.events, b.places, b.bot_events, b.bot_ids, b.run_as, b.react, b.note, actor];
    if (present.has("run_as_human")) { cols.push("run_as_human"); casts.push(""); vals.push(b.run_as_human); }
    if (present.has("transport")) { cols.push("transport"); casts.push(""); vals.push(b.transport); }
    if (present.has("config")) { cols.push("config"); casts.push("::jsonb"); vals.push(JSON.stringify(config)); }
    if (present.has("agent_only")) { cols.push("agent_only"); casts.push(""); vals.push(b.agent_only === true); }
    const sets = cols.filter((c) => c !== "id").map((c) => `${c}=EXCLUDED.${c}`).join(", ");
    const placeholders = cols.map((_, i) => "$" + String(i + 1) + casts[i]).join(",");
    const r = await dataStores.connect(itemsPool).query(
      `INSERT INTO ${T_BRIDGE}(${cols.join(", ")}, updated_at) VALUES (${placeholders}, now())
       ON CONFLICT (tenant_id, id) DO UPDATE SET ${sets}, updated_at=now()
       RETURNING ${colsOf(present)}`, vals);
    return norm(r.rows[0] as Record<string, unknown>);
  };
  try {
    return await write(new Set(OPTIONAL_COLS));
  } catch (e) {
    if (!undefinedColumn(e)) throw e;
  }
  return withPresentCols(async (present) => {
    //  롤 창 — 있는 칸만으로 뜻이 같게 적을 수 없으면 적지 않고 까닭을 말한다(마이그레이션이 끝나면 된다).
    if (b.transport !== "slack_socket" && (!present.has("transport") || !present.has("config"))) {
      throw new HttpError(503, `지금은 ${b.transport === "webhook" ? "웹훅" : "슬랙 HTTP"} 다리를 저장할 수 없습니다(배포 중 — 새 칸이 아직 없습니다). 몇 분 뒤 다시 저장하세요`);
    }
    if (talk.enabled && !present.has("config")) throw new HttpError(503, "지금은 대화 방식을 켤 수 없습니다(배포 중 — 새 칸이 아직 없습니다). 몇 분 뒤 다시 저장하세요");
    if (b.run_as_human && !present.has("run_as_human")) throw new HttpError(503, "지금은 run_as_human 을 저장할 수 없습니다(배포 중 — 새 칸이 아직 없습니다). 몇 분 뒤 다시 저장하세요");
    if (b.agent_only && !present.has("agent_only")) throw new HttpError(503, "지금은 agent_only 를 저장할 수 없습니다(배포 중 — 새 칸이 아직 없습니다). 몇 분 뒤 다시 저장하세요");
    return write(present);
  });
}

/** 지운다 — 한 번만 넘기기 열쇠도 함께(같은 id 로 새 다리를 만들면 처음부터 받는다). 호출 기록은 보존 기간까지 남긴다(누가 무엇을 불렀나). */
export async function removeBridge(id: string): Promise<boolean> {
  const r = await dataStores.connect(itemsPool).query(`DELETE FROM ${T_BRIDGE} WHERE id=$1`, [id]);
  await dataStores.connect(itemsPool).query(`DELETE FROM ${T_EVENT} WHERE bridge_id=$1`, [id]);
  return (r.rowCount ?? 0) > 0;
}

/** 다리를 켜거나 끈다 — 바깥에서 설치가 끝났을 때(슬랙에서 앱을 지움). 다른 칸은 그대로 둔다. */
export async function setBridgeEnabled(id: string, enabled: boolean, by: string): Promise<void> {
  await dataStores.connect(itemsPool).query(`UPDATE ${T_BRIDGE} SET enabled = $2, updated_at = now(), updated_by = $3 WHERE id = $1`, [id, enabled, by.slice(0, 100)]);
}

/** 상태 — 받는 게이트웨이가 적는다(그 다리가 그새 지워졌으면 아무것도 안 한다). */
export async function saveBridgeStatus(id: string, status: BridgeStatus): Promise<void> {
  await dataStores.connect(itemsPool).query(`UPDATE ${T_BRIDGE} SET status=$2::jsonb WHERE id=$1`, [id, JSON.stringify(status)]);
}

/**
 * 한 번만 넘기기 — 이 열쇠를 처음 적은 쪽만 true. 같은 이벤트를 다시 받거나(슬랙 재전송 · 웹훅 재시도 · 다시 연결) 게이트웨이 둘이 같은 다리를 받아도 작업은 하나다.
 */
export async function claimBridgeEvent(bridgeId: string, key: string, kind: string): Promise<boolean> {
  const r = await dataStores.connect(itemsPool).query(
    `INSERT INTO ${T_EVENT}(bridge_id, event_key, kind) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, bridge_id, event_key) DO NOTHING RETURNING id`,
    [bridgeId, key, kind]);
  return (r.rowCount ?? 0) > 0;
}

/** 넘긴 결과(forwarded · filtered:<까닭> · failed:<까닭>)와 시작한 작업 번호를 그 열쇠에 남긴다. */
export async function markBridgeEvent(bridgeId: string, key: string, outcome: string, jobId: number | null = null): Promise<void> {
  await dataStores.connect(itemsPool).query(`UPDATE ${T_EVENT} SET outcome=$3, job_id=$4 WHERE bridge_id=$1 AND event_key=$2`, [bridgeId, key, outcome.slice(0, 300), jobId]);
}

export interface BridgeCallRecord {
  bridge_id: string; app_id: string; member: string | null; job_id: number | null; method: string;
  channel: string | null; ts: string | null; ok: boolean; error: string | null;
}
/** 낡은 slack_bridge_call 의 기록 — 메서드 · 채널 · ts · 결과만(보낸 글은 적지 않는다). 앱 자격 호출의 기록은 org_app_credential_call 이다. */
export async function logBridgeCall(c: BridgeCallRecord): Promise<void> {
  await dataStores.connect(itemsPool).query(
    `INSERT INTO ${T_CALL}(bridge_id, app_id, member, job_id, method, channel, ts, ok, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [c.bridge_id, c.app_id, c.member, c.job_id, c.method, c.channel, c.ts, c.ok, c.error ? c.error.slice(0, 300) : null]);
}

export async function recentBridgeCalls(bridgeId: string, limit = 20): Promise<Array<Record<string, unknown>>> {
  const r = await itemsPool.query(
    `SELECT id, app_id, member, job_id, method, channel, ts, ok, error, at FROM ${T_CALL} WHERE bridge_id=$1 ORDER BY id DESC LIMIT $2`,
    [bridgeId, Math.max(1, Math.min(100, limit))]);
  return (r.rows as Record<string, unknown>[]).map((x) => ({ ...x, id: Number(x.id), job_id: x.job_id == null ? null : Number(x.job_id), at: iso(x.at) }));
}

/** 보존 — 한 번만 넘기기 열쇠는 7일(재전송은 길어야 몇 분이다), 호출 기록은 30일. 지운 수. */
export async function pruneBridgeRecords(eventDays = 7, callDays = 30): Promise<{ events: number; calls: number }> {
  const e = await dataStores.connect(itemsPool).query(`DELETE FROM ${T_EVENT} WHERE received_at < now() - make_interval(days => $1::int)`, [eventDays]);
  const c = await dataStores.connect(itemsPool).query(`DELETE FROM ${T_CALL} WHERE at < now() - make_interval(days => $1::int)`, [callDays]);
  return { events: e.rowCount ?? 0, calls: c.rowCount ?? 0 };
}
