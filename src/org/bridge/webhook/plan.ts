// 다리 — 웹훅 받는 코드의 순수 판정. 검증(보낸 쪽이 비밀을 아나) · 경로 읽기 · 거르기(무엇을 넘기나) · 작업 본문 · 웹훅 다리 칸 검사.
//  입구는 route.ts(POST /hooks/bridge/<id>) · 그 뒤는 공통 받기 코어(../core.ts).
//
// ── 왜 서비스마다 코드를 더하지 않나(상민 2026-12-02) ─────────────────────────────────────────────────────
//  웹훅은 HTTP POST 하나다. 서비스마다 다른 것은 «어떻게 검증하나»(쿼리 토큰 · 머리 토큰 · HMAC 서명) 와 «본문의 어느 칸이 무엇인가»(종류 · 열쇠 ·
//   누가 · 어디서) 뿐이라, 둘 다 다리 한 줄의 데이터(config.verify · config.shape)로 받는다. 채널톡 · 깃허브 · 리니어 · 사내 시스템을 코어 수정 없이 붙인다.
//  예 — 채널톡: verify { kind: token_query, name: token } · shape { type: "type", key: "entity.id", actor: "entity.personId", actor_type: "entity.personType",
//   member_types: ["manager"], bot_types: ["bot"], place: "entity.chatId", system: "channeltalk" }(필드 이름은 받은 본문으로 확인한다).
//
// ── 믿는 것과 믿지 않는 것 ─────────────────────────────────────────────────────────────────────────────
//  검증을 통과한 요청만 «그 서비스가 보낸 것» 이다. 그 본문이 말하는 actor 는 그 서비스의 말이다 — 구성원으로 바꾸는 것은 관리자가 확인한
//   신원 표(person_identity · system)만 믿는다. 신원 표에 없는 member 는 넘기지 않고, 바깥 사람 · 봇은 run_as 로만 돈다(자동화).
import crypto from "node:crypto";
import {
  BRIDGE_BOT_IDS_MAX, BRIDGE_EVENTS_MAX, BRIDGE_PLACES_MAX, bad, foreignPersonalRef, parseTokenRef, strOf,
  type BridgeInput, type BridgeRow, type CommonInput, type InboundActor, type InboundVerdict, type TokenRef, type WebhookConfig, type WebhookShape, type WebhookVerify,
} from "../plan.js";
import { DEFAULT_SETTINGS } from "../../../messenger/decide.js";

export const WEBHOOK_VERIFY_KINDS = ["token_query", "token_header", "hmac_sha256"] as const;
/** 본문 상한 — 웹훅 페이로드는 보통 수 KB. 1MB 면 넉넉하고 남용 반경은 닫는다(수집기 웹훅과 같다). */
export const WEBHOOK_BODY_MAX = 1_000_000;
export const DEFAULT_WEBHOOK_EVENTS = ["*"];
/** 웹훅의 events · places · bot_ids · ignore_actors 값 한 칸 — 그 서비스의 값 그대로(제어 문자 없는 글). */
const VALUE_MAX = 200;
const TYPES_MAX = 20;
const IGNORE_MAX = 50;
/** 경로 한 칸 — 객체 키 · 배열 번호. 프로토타입 칸은 받지 않는다(읽기도 자기 칸만 본다). */
const SEG = "[A-Za-z0-9_$@-]{1,64}";
const PATH_RE = new RegExp(`^(?:header:[a-z0-9-]{1,64}|${SEG}(?:\\.${SEG}){0,9})$`);
const PROTO_SEGS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const QUERY_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const HEADER_NAME_RE = /^[a-z0-9-]{1,64}$/;
const SYSTEM_RE = /^[a-z0-9][a-z0-9_.-]{0,39}$/;
const PRINTABLE_RE = /^[\x20-\x7e]*$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

// ── 칸 검사(관리자 입력) ────────────────────────────────────────────────────────────────────
function pathOf(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") throw bad(`${field} 는 경로 글입니다(예 "entity.personId" · "items.0.id" · "header:x-github-event")`);
  const s = raw.trim();
  const p = s.toLowerCase().startsWith("header:") ? `header:${s.slice(7).trim().toLowerCase()}` : s;
  if (!PATH_RE.test(p)) throw bad(`${field} 의 꼴이 아닙니다 — 점으로 이은 칸(영문 · 숫자 · _ $ @ -, 10칸까지) 또는 "header:<머리 이름>": ${s.slice(0, 80)}`);
  if (!p.startsWith("header:") && p.split(".").some((seg) => PROTO_SEGS.has(seg))) throw bad(`${field} 에 쓸 수 없는 칸 이름입니다(__proto__ · constructor · prototype)`);
  return p;
}

function valuesOf(raw: unknown, field: string, max: number): string[] | undefined {
  const list = listOfValues(raw, field);
  if (list === undefined) return undefined;
  if (list.length > max) throw bad(`${field} 는 ${max}개까지입니다`);
  for (const v of list) {
    if (v.length > VALUE_MAX || CONTROL_RE.test(v)) throw bad(`${field} 의 값은 제어 문자 없는 ${VALUE_MAX}자까지입니다: ${v.slice(0, 40)}`);
  }
  return list;
}
/** 웹훅 값 목록 — 쉼표 · 빈칸으로 나누지 않는다(그 서비스의 값에 빈칸이 있을 수 있다 · 배열로 받는다). 글 하나면 한 값. */
function listOfValues(raw: unknown, field: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return [];
  if (typeof raw === "string") return [raw.trim()].filter(Boolean);
  if (!Array.isArray(raw)) throw bad(`${field} 는 값 목록(배열)입니다`);
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" && typeof v !== "number") throw bad(`${field} 의 항목은 글이어야 합니다`);
    const s = String(v).trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** 검증 칸 — 고치기는 칸 단위로 덮는다(생략한 칸은 기존 값). secret_ref 를 생략하면 기존 칸을 그대로 잇는다. */
export function normalizeVerify(raw: unknown, prev: WebhookVerify | null, actor: string): WebhookVerify {
  if (raw === undefined || raw === null) {
    if (prev) return prev;
    throw bad(`verify(검증 — { kind: ${WEBHOOK_VERIFY_KINDS.join(" | ")}, secret_ref, name? … })가 필요합니다 — 검증 없이 받는 웹훅은 누구나 이벤트를 지어낼 수 있다`);
  }
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("verify 는 객체입니다");
  const o = raw as Record<string, unknown>;
  const kindRaw = o.kind === undefined ? prev?.kind : o.kind;
  if (!WEBHOOK_VERIFY_KINDS.includes(kindRaw as never)) throw bad(`verify.kind 는 ${WEBHOOK_VERIFY_KINDS.join(" · ")} 중 하나입니다`);
  const kind = kindRaw as WebhookVerify["kind"];
  const same = prev && prev.kind === kind ? prev : null;   // 종류가 바뀌면 이름 · 접두 · 템플릿은 이어 쓰지 않는다
  const secretRef: TokenRef | undefined = o.secret_ref === undefined ? prev?.secret_ref : parseTokenRef(o.secret_ref, "verify.secret_ref", actor);
  if (!secretRef) throw bad("verify.secret_ref(검증 비밀이 든 금고 칸 — org_credential_set 으로 넣는다)가 필요합니다");

  let name = o.name === undefined ? (same?.name ?? "") : strOf(o.name);
  if (kind === "token_query") {
    name = name || "token";
    if (!QUERY_NAME_RE.test(name)) throw bad("verify.name 은 쿼리 이름입니다(영문 · 숫자 · _ . - 64자까지 — 예 token)");
  } else {
    name = name.toLowerCase();
    if (!HEADER_NAME_RE.test(name)) throw bad(`verify.name(${kind === "hmac_sha256" ? "서명" : "토큰"}이 든 머리 이름 — 예 ${kind === "hmac_sha256" ? "x-hub-signature-256" : "x-gitlab-token"})이 필요합니다`);
  }
  const prefix = o.prefix === undefined ? (same?.prefix ?? "") : (o.prefix === null ? "" : String(o.prefix));
  if (prefix.length > 32 || !PRINTABLE_RE.test(prefix)) throw bad("verify.prefix 는 32자까지의 글입니다(예 \"sha256=\" · \"Bearer \")");
  if (kind === "token_query" && prefix) throw bad("verify.prefix 는 머리로 받는 검증(token_header · hmac_sha256)에만 씁니다");

  let encoding: WebhookVerify["encoding"] = "hex", template = "{body}", tsHeader: string | null = null, tolerance = 300;
  if (kind === "hmac_sha256") {
    const enc = o.encoding === undefined ? (same?.encoding ?? "hex") : o.encoding;
    if (enc !== "hex" && enc !== "base64") throw bad("verify.encoding 은 hex · base64 중 하나입니다");
    encoding = enc;
    template = o.template === undefined ? (same?.template ?? "{body}") : strOf(o.template);
    if (!template.includes("{body}") || template.length > 100 || !PRINTABLE_RE.test(template)) {
      throw bad("verify.template 은 {body}(받은 본문)를 품은 100자까지의 글입니다(예 \"{body}\" · \"v0:{timestamp}:{body}\")");
    }
    const tsRaw = o.timestamp_header === undefined ? same?.timestamp_header ?? null : (o.timestamp_header === null ? null : strOf(o.timestamp_header).toLowerCase() || null);
    if (template.includes("{timestamp}")) {
      if (!tsRaw || !HEADER_NAME_RE.test(tsRaw)) throw bad("verify.template 에 {timestamp} 가 있으면 verify.timestamp_header(시각이 든 머리 — 예 x-slack-request-timestamp)가 필요합니다");
      tsHeader = tsRaw;
    } else if (tsRaw) {
      throw bad("verify.timestamp_header 는 템플릿에 {timestamp} 가 있을 때만 씁니다");
    }
    const tol = o.tolerance_s === undefined ? (same?.tolerance_s ?? 300) : Number(o.tolerance_s);
    if (!Number.isInteger(tol) || tol < 30 || tol > 3600) throw bad("verify.tolerance_s 는 30~3600 초입니다");
    tolerance = tol;
  } else {
    for (const k of ["encoding", "template", "timestamp_header", "tolerance_s"] as const) {
      if (o[k] !== undefined && o[k] !== null) throw bad(`verify.${k} 는 hmac_sha256 검증에만 씁니다`);
    }
  }
  return { kind, name, prefix, encoding, timestamp_header: tsHeader, template, tolerance_s: tolerance, secret_ref: secretRef };
}

/** 모양 칸 — 칸 단위로 덮는다(생략한 칸은 기존 값 · null 이면 지운다). */
export function normalizeShape(raw: unknown, prev: WebhookShape | null): WebhookShape {
  const p: WebhookShape = prev ?? { system: null, type: null, key: null, actor: null, actor_type: null, member_types: [], bot_types: [], place: null, ignore_actors: [] };
  if (raw === undefined || raw === null) return p;
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("shape 는 객체입니다");
  const o = raw as Record<string, unknown>;
  const path = (k: "type" | "key" | "actor" | "actor_type" | "place"): string | null => (o[k] === undefined ? p[k] : pathOf(o[k], `shape.${k}`));
  let system = p.system;
  if (o.system !== undefined) {
    const s = o.system === null ? "" : strOf(o.system).toLowerCase();
    if (s && !SYSTEM_RE.test(s)) throw bad("shape.system 은 신원 표의 system 이름입니다(소문자 · 숫자 · _ . - 40자까지 — 예 channeltalk)");
    system = s || null;
  }
  const out: WebhookShape = {
    system, type: path("type"), key: path("key"), actor: path("actor"), actor_type: path("actor_type"), place: path("place"),
    member_types: valuesOf(o.member_types, "shape.member_types", TYPES_MAX) ?? p.member_types,
    bot_types: valuesOf(o.bot_types, "shape.bot_types", TYPES_MAX) ?? p.bot_types,
    ignore_actors: valuesOf(o.ignore_actors, "shape.ignore_actors", IGNORE_MAX) ?? p.ignore_actors,
  };
  const anyMember = out.member_types.includes("*");
  if (out.member_types.length) {
    if (!out.system) throw bad("shape.member_types 를 쓰려면 shape.system(구성원 신원 표의 system — 예 channeltalk)이 필요합니다 — 그 사람을 신원 표에서 찾는다");
    if (!out.actor) throw bad("shape.member_types 를 쓰려면 shape.actor(그 사람의 id 경로)가 필요합니다");
    if (!anyMember && !out.actor_type) throw bad("shape.member_types 로 종류를 가르려면 shape.actor_type(종류 경로)이 필요합니다 — 모두를 구성원으로 찾으려면 [\"*\"]");
  }
  if (out.bot_types.length && !out.actor_type) throw bad("shape.bot_types 를 쓰려면 shape.actor_type(종류 경로)이 필요합니다");
  if (out.bot_types.includes("*")) throw bad("shape.bot_types 에 \"*\" 는 쓰지 않습니다 — 봇으로 볼 종류를 적으세요");
  const both = out.member_types.filter((t) => out.bot_types.includes(t));
  if (both.length) throw bad(`shape 의 같은 종류가 member_types 와 bot_types 양쪽에 있습니다: ${both.join(", ")}`);
  if (out.ignore_actors.length && !out.actor) throw bad("shape.ignore_actors 를 쓰려면 shape.actor(그 사람의 id 경로)가 필요합니다");
  return out;
}

/**
 * 웹훅 다리의 칸 — 공통 칸 위에 검증 · 모양 · 이벤트 종류 값 · 자리 값 · 봇(actor) id. 슬랙 칸(app_token_ref · bot_token_ref · react)은 받지 않는다.
 *  run_as_human 은 받지 않는다 — 웹훅의 run_as 작업(바깥 사람 · 봇)은 늘 자동화로 돈다(개인 구독을 바깥 요청에 쓰지 않는다).
 */
export function normalizeWebhookInput(input: Record<string, unknown>, prev: BridgeRow | null, actor: string, c: CommonInput): BridgeInput {
  for (const k of ["app_token_ref", "bot_token_ref", "app_token", "bot_token", "react"] as const) {
    if (input[k] !== undefined && input[k] !== null) throw bad(`${k} 는 슬랙 소켓 모드 다리의 칸입니다 — 웹훅 다리는 verify · shape 로 받습니다`);
  }
  for (const k of ["conversation", "signing_secret_ref"] as const) {
    if (input[k] !== undefined && input[k] !== null) throw bad(`${k} 는 슬랙 다리의 칸입니다`);
  }
  if (input.run_as_human === true || input.run_as_human === "true") throw bad("run_as_human 은 슬랙 다리에만 씁니다 — 웹훅 다리의 run_as 작업은 자동화로 돈다(공용 시트 · 워크스페이스 API 키)");
  const verify = normalizeVerify(input.verify, prev?.webhook?.verify ?? null, actor);
  //  이어 쓴 검증 비밀(이번 입력에 secret_ref 가 없다)이 다른 관리자의 개인 칸이면 다리의 앱은 바꾸지 못한다(슬랙 토큰 칸과 같은 까닭).
  const givenRef = !!input.verify && typeof input.verify === "object" && (input.verify as Record<string, unknown>).secret_ref !== undefined;
  if (prev && c.app_id !== prev.app_id && !givenRef && foreignPersonalRef(verify.secret_ref, actor)) {
    throw bad(`이 다리의 verify.secret_ref 는 다른 사람의 개인 금고 칸(${verify.secret_ref.owner})을 가리킵니다 — app_id 를 바꾸려면 verify.secret_ref 를 조직 금고나 본인 칸으로 다시 적으세요`);
  }
  const shape = normalizeShape(input.shape, prev?.webhook?.shape ?? null);
  const events = valuesOf(input.events, "events", BRIDGE_EVENTS_MAX) ?? prev?.events ?? [...DEFAULT_WEBHOOK_EVENTS];
  if (!events.length) throw bad("events 가 비었습니다 — 넘길 종류(shape.type 의 값)를 하나 이상 고르세요. 다 받으려면 \"*\"");
  if (!shape.type && events.some((e) => e !== "*" && e !== "webhook")) throw bad("events 로 종류를 고르려면 shape.type(종류 경로)이 필요합니다 — 경로가 없으면 모든 이벤트의 종류가 \"webhook\" 이다");
  const places = valuesOf(input.places, "places", BRIDGE_PLACES_MAX) ?? prev?.places ?? [];
  if (places.length && !shape.place) throw bad("places 로 자리를 고르려면 shape.place(자리 경로)가 필요합니다");
  const botIds = valuesOf(input.bot_ids, "bot_ids", BRIDGE_BOT_IDS_MAX) ?? prev?.bot_ids ?? [];
  if (botIds.length && !shape.actor) throw bad("bot_ids 로 봇을 고르려면 shape.actor(그 봇의 id 경로)가 필요합니다");
  return {
    ...c, app_token_ref: null, bot_token_ref: null, webhook: { verify, shape }, slack_app: null, conversation: { ...DEFAULT_SETTINGS },
    events, places, bot_ids: botIds, run_as_human: false, agent_only: false, react: null,
  };
}

// ── 검증 ────────────────────────────────────────────────────────────────────────────────────
export interface WebhookRequest {
  /** 받은 본문 바이트 그대로(글로 바꾸면 깨진 UTF-8 이 서명을 바꾼다 — 입구는 Buffer 를 넘긴다) */
  rawBody: Buffer | string;
  /** 소문자 이름 → 값(여럿이면 첫 값) */
  headers: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
  /** 지금(초) — 시각 검사용 */
  nowSec: number;
}

/** 같은가(시간 상수) — 길이가 다른 글도 sha256 으로 같은 길이로 만들어 비교한다(길이로 먼저 끊으면 걸린 시간이 길이를 알려 준다). */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * 보낸 쪽이 검증 비밀을 아나(순수). 비밀이 비면 늘 실패한다. 실패 까닭은 보낸 쪽에 돌려줘도 되는 글이다(비밀 · 기대한 서명은 싣지 않는다).
 *  hmac 은 받은 본문 바이트 그대로(JSON 을 다시 만들면 키 순서 · 빈칸이 달라져 정상 요청이 떨어진다) — route.ts 가 파싱 전 글을 넘긴다.
 */
export function verifyWebhook(v: WebhookVerify, secret: string | null, req: WebhookRequest): { ok: true } | { ok: false; reason: string } {
  if (!secret) return { ok: false, reason: "이 다리의 검증 비밀이 비었습니다" };
  if (v.kind === "token_query") {
    const got = req.query[v.name];
    if (!got) return { ok: false, reason: `토큰(${v.name})이 없습니다` };
    return safeEqual(got, secret) ? { ok: true } : { ok: false, reason: "토큰이 맞지 않습니다" };
  }
  const raw = req.headers[v.name];
  if (!raw) return { ok: false, reason: `${v.kind === "hmac_sha256" ? "서명" : "토큰"} 머리(${v.name})가 없습니다` };
  let got = raw.trim();
  if (v.prefix) {
    if (!got.startsWith(v.prefix)) return { ok: false, reason: `${v.name} 의 값이 '${v.prefix.trim()}' 로 시작하지 않습니다` };
    got = got.slice(v.prefix.length);
  }
  if (v.kind === "token_header") return safeEqual(got, secret) ? { ok: true } : { ok: false, reason: "토큰이 맞지 않습니다" };
  let content = v.template;
  if (v.template.includes("{timestamp}")) {
    const ts = (req.headers[v.timestamp_header ?? ""] ?? "").trim();
    if (!/^\d{1,13}$/.test(ts)) return { ok: false, reason: `시각 머리(${v.timestamp_header})가 없거나 숫자가 아닙니다` };
    const sec = ts.length > 10 ? Math.floor(Number(ts) / 1000) : Number(ts);
    if (Math.abs(req.nowSec - sec) > v.tolerance_s) return { ok: false, reason: `시각이 허용 범위(${v.tolerance_s}초) 밖입니다 — 다시 보낸 옛 요청일 수 있다` };
    content = content.split("{timestamp}").join(ts);
  }
  //  {body} 는 마지막에 넣는다 — 본문에 "{timestamp}" 글이 있어도 바뀌지 않게.
  const i = content.indexOf("{body}");
  const bodyBuf = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(req.rawBody, "utf8");
  const signed = Buffer.concat([Buffer.from(content.slice(0, i), "utf8"), bodyBuf, Buffer.from(content.slice(i + 6), "utf8")]);
  const mac = crypto.createHmac("sha256", secret).update(signed);
  const expected = v.encoding === "base64" ? mac.digest("base64") : mac.digest("hex");
  const given = v.encoding === "hex" ? got.toLowerCase() : got;
  return safeEqual(given, expected) ? { ok: true } : { ok: false, reason: "서명이 맞지 않습니다" };
}

// ── 경로 읽기 · 거르기 ────────────────────────────────────────────────────────────────────────
const own = (o: unknown, k: string): unknown =>
  o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined;

/** 경로의 값(순수) — 글 · 숫자 · 참거짓만(객체 · 배열은 null). 자기 칸만 본다(프로토타입을 타지 않는다). 글은 200자까지. */
export function readPath(path: string | null, body: unknown, headers: Record<string, string | undefined>): string | null {
  if (!path) return null;
  let v: unknown;
  if (path.startsWith("header:")) v = headers[path.slice(7)];
  else {
    v = body;
    for (const seg of path.split(".")) {
      if (Array.isArray(v)) v = /^\d+$/.test(seg) ? v[Number(seg)] : undefined;
      else v = own(v, seg);
      if (v === undefined || v === null) return null;
    }
  }
  if (typeof v === "string") return v ? v.slice(0, VALUE_MAX) : null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return String(v);
  return null;
}

export interface WebhookVerdict extends InboundVerdict { place: string | null }

const sha256 = (s: Buffer | string): string => (Buffer.isBuffer(s) ? crypto.createHash("sha256").update(s) : crypto.createHash("sha256").update(s, "utf8")).digest("hex");

/**
 * 받은 요청 하나를 넘기나(순수) — 검증을 통과한 뒤에 부른다. 순서: 종류(events) → 자리(places) → 늘 거를 actor → 봇(bot_events · bot_ids) → member 인데 누군지 모름 → 열쇠.
 *  신원(구성원 매핑) · run_as 유무 · 동의는 여기서 보지 않는다 — 공통 코어(../core.ts)가 DB 로 본다.
 */
export function webhookVerdict(
  req: { body: unknown; rawBody: Buffer | string; headers: Record<string, string | undefined> },
  bridge: Pick<BridgeRow, "events" | "places" | "bot_events" | "bot_ids">, shape: WebhookShape,
): WebhookVerdict {
  const type = shape.type ? readPath(shape.type, req.body, req.headers) ?? "" : "webhook";
  const place = readPath(shape.place, req.body, req.headers);
  const actorId = readPath(shape.actor, req.body, req.headers);
  const actorType = readPath(shape.actor_type, req.body, req.headers);
  const kind: InboundActor["kind"] = actorType && shape.bot_types.includes(actorType) ? "bot"
    : shape.member_types.includes("*") || (actorType && shape.member_types.includes(actorType)) ? "member" : "external";
  const keyVal = readPath(shape.key, req.body, req.headers);
  const base: WebhookVerdict = {
    forward: false, reason: null, type: type || null, key: keyVal ? `k:${type}:${keyVal}` : `h:${sha256(req.rawBody)}`, alt_key: null,
    actor: { kind, external_id: actorId, type: actorType }, explicit: false, place,
  };
  const drop = (reason: string): WebhookVerdict => ({ ...base, reason });
  if (!type) return drop(`종류를 읽지 못했습니다(shape.type ${shape.type} 에 값이 없음)`);
  if (!bridge.events.includes("*") && !bridge.events.includes(type)) return drop(`고르지 않은 종류(${type.slice(0, 80)})`);
  if (bridge.places.length && (!place || !bridge.places.includes(place))) return drop(`고르지 않은 자리(${place ? place.slice(0, 80) : "자리 없음"})`);
  if (actorId && shape.ignore_actors.includes(actorId)) return drop(`이 다리가 늘 거르는 actor(${actorId.slice(0, 80)} — 앱 자신의 답)`);
  if (kind === "bot") {
    if (!bridge.bot_events) return drop(`봇 · 자동화가 한 이벤트(bot_events 꺼짐 · ${actorType})`);
    if (bridge.bot_ids.length && (!actorId || !bridge.bot_ids.includes(actorId))) return drop(`고르지 않은 봇의 이벤트(${actorId ?? "actor 없음"})`);
  }
  if (kind === "member" && !actorId) return drop(`누가 했는지 알 수 없는 이벤트(shape.actor ${shape.actor} 에 값이 없음)`);
  return { ...base, forward: true };
}

/**
 * 분 단위 셈 — 열쇠마다 «이번 1분의 시작 · 센 수» 숫자 둘(시각 배열을 쥐지 않는다). 1분 지난 열쇠는 30초에 한 번만 치운다(요청마다 표를 훑지 않는다).
 *  열쇠는 남이 지어낼 수 없는 것만 쓴다(워크스페이스 id · 검증을 통과한 다리) — 그래도 표가 상한을 넘으면 비우고 다시 센다(막는 쪽보다 여는 쪽 — onFull 로 알린다).
 */
export class MinuteCounter {
  private readonly m = new Map<string, { start: number; n: number }>();
  private lastSweep = 0;
  constructor(private readonly maxKeys = 10_000, private readonly onFull: (size: number) => void = () => {}) {}
  take(key: string, limit: number, now: number): boolean {
    if (now - this.lastSweep >= 30_000) {
      this.lastSweep = now;
      for (const [k, e] of this.m) if (now - e.start >= 60_000) this.m.delete(k);
    }
    let e = this.m.get(key);
    if (!e || now - e.start >= 60_000) {
      if (!e && this.m.size >= this.maxKeys) { this.onFull(this.m.size); this.m.clear(); }
      e = { start: now, n: 0 };
      this.m.set(key, e);
    }
    if (e.n >= limit) return false;
    e.n++;
    return true;
  }
  /** 세지 않고 이번 1분에 상한에 닿았나만 본다. */
  over(key: string, limit: number, now: number): boolean {
    const e = this.m.get(key);
    return !!e && now - e.start < 60_000 && e.n >= limit;
  }
  get size(): number { return this.m.size; }
  clear(): void { this.m.clear(); this.lastSweep = 0; }
}

// ── 앱에 넘기는 것 ─────────────────────────────────────────────────────────────────────────────
/**
 * 앱에 넘길 머리 — 자격 · 연결 · 앞단 머리는 뺀다. ★ x-lvly-*(매니지드 라우터가 붙이는 워크스페이스 머리 — x-lvly-tenant-auth 는 라우터와
 *  게이트웨이의 공유 비밀이다) · x-lively-* 는 절대 넘기지 않는다(앱 서버 입구 apps/app-front-server 와 같은 규칙). 검증에 쓴 머리(토큰 · 서명)도 뺀다.
 */
const DROP_HEADERS: ReadonlySet<string> = new Set([
  "host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "expect", "via", "forwarded",
  "x-real-ip", "true-client-ip", "proxy-authorization", "authorization", "cookie", "set-cookie",
]);
const SECRETISH = /authorization|cookie|signature|token|secret|api-?key|password|passwd|credential/i;
export function safeHeadersOf(headers: Record<string, string | undefined>, verify: WebhookVerify | null): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k0, v] of Object.entries(headers)) {
    const k = k0.toLowerCase();
    if (v === undefined || DROP_HEADERS.has(k) || SECRETISH.test(k)) continue;
    if (k.startsWith("x-lvly-") || k.startsWith("x-lively-") || k.startsWith("x-forwarded-") || k.startsWith("cf-") || k.startsWith("sec-")) continue;
    if (verify && verify.kind !== "token_query" && k === verify.name) continue;
    out[k] = String(v).slice(0, 500);
    if (++n >= 50) break;
  }
  return out;
}

/** 작업을 돌리는 사람 — via: identity(구성원 신원 표) · run_as(바깥 사람 · 봇). */
export interface WebhookActor { external_id: string | null; type: string | null; kind: InboundActor["kind"]; member: string; via: "identity" | "run_as" }

/**
 * 앱 라우트가 받는 작업 본문. body 는 JSON 이면 객체 · 배열, 아니면 글. 쿼리는 넘기지 않는다(token_query 의 비밀이 있다).
 *  event_key = 한 번만 넘기기 열쇠(shape.key 의 값 · 없으면 본문 sha256).
 */
export function webhookJobBody(
  v: WebhookVerdict, bridgeId: string, actor: WebhookActor, receivedAt: Date, req: { body: unknown; headers: Record<string, string> },
): Record<string, unknown> {
  return {
    kind: "webhook", transport: "webhook", bridge: bridgeId, received_at: receivedAt.toISOString(),
    event_type: v.type, event_key: v.key, place: v.place,
    actor: { external_id: actor.external_id, type: actor.type, kind: actor.kind, member: actor.member, via: actor.via },
    headers: req.headers, body: req.body,
  };
}

export const webhookJobLabel = (v: WebhookVerdict): string => `웹훅 ${(v.type ?? "webhook").slice(0, 60)}`;

/** 보낸 쪽에 등록할 주소 — 게이트웨이 공개 주소 + /hooks/bridge/<id>(+ 셀프호스트 다중 워크스페이스면 ?lvly_ws=<slug>). 공개 주소를 모르면 null. */
export function webhookUrlOf(base: string | null, id: string, workspaceSlug: string | null): string | null {
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/hooks/bridge/${id}${workspaceSlug ? `?lvly_ws=${encodeURIComponent(workspaceSlug)}` : ""}`;
}

/** 검증이 쿼리 토큰이면 보낸 쪽에 등록할 주소의 꼴(값 자리는 비워 둔다 — 값은 금고에만). */
export function webhookUrlTemplate(url: string | null, cfg: WebhookConfig | null): string | null {
  if (!url || !cfg) return url;
  if (cfg.verify.kind !== "token_query") return url;
  return `${url}${url.includes("?") ? "&" : "?"}${encodeURIComponent(cfg.verify.name)}=<금고에 넣은 값>`;
}

/** 본문 — JSON 이면 파싱한 값, 아니면 글 그대로. */
export function parseWebhookBody(raw: string, contentType: string | undefined): unknown {
  const t = raw.trim();
  if (!t) return null;
  if (/\bjson\b/i.test(contentType ?? "") || t.startsWith("{") || t.startsWith("[")) {
    try { return JSON.parse(t) as unknown; } catch { /* JSON 아님 — 글로 */ }
  }
  return raw;
}
