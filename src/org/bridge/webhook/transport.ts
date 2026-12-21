// 다리 — 웹훅 받는 코드의 흐름. 입구(route.ts)가 읽은 요청 하나를: 다리 찾기 → 검증 → 거르기 → 열쇠 → 처리 줄(공통 코어)로 넘기고, 보낸 쪽에 돌려줄 답을 정한다.
//  express 를 모른다(시험이 요청 모양을 그대로 넣는다).
//
// ── 답(보낸 쪽이 재시도를 가른다) ──────────────────────────────────────────────────────────────
//  202 받아 줄에 넣음 · 200 거름(forwarded:false — 재시도하지 않게) · 200 같은 이벤트(duplicate) · 401 검증 실패 · 404 없는 · 꺼진 · 웹훅이 아닌 다리 ·
//   413 앱 작업 본문 상한을 넘음 · 429 분당 상한 · 503 우리 쪽 일시 문제(검증 비밀 없음 · 줄 가득 · DB) — 보낸 쪽이 다시 보내 주는 편이 잃는 것보다 낫다.
//  401 · 503 의 본문은 일반 글이다 — 무엇이 틀렸는지(머리 이름 · 접두 · 허용 시각)는 관리자 상태(org_bridges 의 last_rejected · last_error)에만 남긴다.
//   (켜진 웹훅 다리가 있다는 것은 401 로 드러난다 — 검증 비밀 없이는 아무것도 하지 못한다.)
//  전달은 최대 한 번이다 — 202 를 준 뒤 게이트웨이가 넘기던 중에 죽으면 그 이벤트는 다시 오지 않는다(슬랙 소켓 모드의 ack 와 같다).
//
// ── 상한(무인증 입구 — 격리 리뷰 막을 것 1) ────────────────────────────────────────────────────────────
//  ① id 꼴이 아니면 곧바로 404(상한 표 · DB 를 건드리지 않는다).
//  ② 워크스페이스마다 분당 **실패**(없는 다리 404 · 검증 실패 401) 상한 — 세는 것은 실패뿐이고, 본문을 읽기 전에는 «이번 1분 실패가 상한에 닿았나» 만 본다.
//   진짜 트래픽(검증 통과)은 이 몫을 쓰지 않는다(바쁜 다리가 여럿이어도 서로 막지 않는다). 남이 무작위 id · 틀린 토큰으로 몰아치면 상한에 닿은 뒤 그
//   워크스페이스의 웹훅이 1분 동안 검증 전에 429 를 받는다 — **받아들인 위험**이다: 보낸 쪽 IP 는 앞단(매니지드 라우터 · 셀프호스트 프록시) 설정 없이
//   믿을 수 없어 사람마다 가르지 못한다. 그 대신 이 입구의 DB · 금고 조회와 본문 읽기는 몰아쳐도 이 상한에 묶인다.
//   계정 서버가 넘긴 슬랙 요청은 이 상한에서 뺀다(looksRelayed — 그 머리는 공개 라우터가 바깥 요청에서 떼므로 남이 붙일 수 없다).
//  ③ 다리마다 분당 상한은 **검증을 통과한 요청만** 센다 — 검증 실패가 진짜 보낸 쪽의 몫을 깎으면, id 를 아는 누구나 그 보낸 쪽을 429 로 막을 수 있다
//   (채널톡은 100번 잇따라 실패하면 웹훅을 막는다). 상한 표는 열쇠마다 숫자 둘이고, 치우기는 30초에 한 번만 한다.
import { currentTenant } from "../../tenant-context.js";
import { logger } from "../../../log.js";
import { appServerPolicy } from "../../../apps/app-server-store.js";
import * as store from "../store.js";
import { BRIDGE_ID_RE, refLabel, shortError, WEBHOOK_BRIDGE_JOB_SOURCE, type BridgeRow } from "../plan.js";
import {
  claimKeys, countReceived, enqueue, failed, filtered, newReceiver, queueHasRoom, receiverOf, rejected, setError, setReceiver,
  type BridgeTransportHooks, type CoreDeps, type Receiver, type WorkItem,
} from "../core.js";
import type { SlackDeps } from "../slack/transport.js";
import { looksRelayed, relaySecret } from "../slack/http-plan.js";
import {
  MinuteCounter, parseWebhookBody, safeHeadersOf, verifyWebhook, webhookJobBody, webhookJobLabel, webhookVerdict, type WebhookActor, type WebhookVerdict,
} from "./plan.js";

interface WebhookMeta { verdict: WebhookVerdict; body: unknown; headers: Record<string, string> }

export const webhookHooks: BridgeTransportHooks<WebhookMeta> = {
  transport: "webhook",
  jobSource: WEBHOOK_BRIDGE_JOB_SOURCE,
  identitySystem: (b) => b.webhook?.shape.system ?? null,
  jobBody: (r, item, actor) => webhookJobBody(item.meta.verdict, r.bridge.id,
    { external_id: actor.external_id, type: actor.type, kind: actor.kind, member: actor.member, via: actor.via as WebhookActor["via"] },
    new Date(item.receivedAt), { body: item.meta.body, headers: item.meta.headers }),
  jobLabel: (item) => webhookJobLabel(item.meta.verdict),
};

/** 다리마다(워크스페이스 · 다리 id) 분당 받는 이벤트 상한 — 검증을 통과한 요청만 센다. 앱 작업 줄을 지킨다. */
export const WEBHOOK_REQUESTS_PER_MIN = 600;
/** 워크스페이스마다 분당 실패(404 · 401) 상한 — 닿으면 그 1분 동안 검증 전에 429(무인증 입구의 DB · 금고 조회 · 본문 읽기를 묶는다). */
export const WEBHOOK_TENANT_FAILURES_PER_MIN = 3000;
let perBridge = WEBHOOK_REQUESTS_PER_MIN;
let perTenant = WEBHOOK_TENANT_FAILURES_PER_MIN;
/** 시험 전용 — 다리마다 분당 상한을 바꾼다(null 이면 되돌린다). */
export function setWebhookRateForTest(n: number | null): void { perBridge = n ?? WEBHOOK_REQUESTS_PER_MIN; }
/** 시험 전용 — 워크스페이스마다 분당 실패 상한을 바꾼다(null 이면 되돌린다 · 세던 수도 비운다). */
export function setWebhookTenantRateForTest(n: number | null): void { perTenant = n ?? WEBHOOK_TENANT_FAILURES_PER_MIN; tenantFailures.clear(); }

const onFull = (size: number): void => { logger.warn({ size }, "[bridge:webhook] 상한 표가 가득 차 비우고 다시 센다"); };
const tenantFailures = new MinuteCounter(10_000, onFull);
const bridgeCount = new MinuteCounter(10_000, onFull);
const tenantKey = (): string => currentTenant()?.id ?? "";
/** 실패 하나를 센다(없는 다리 · 검증 실패) — 워크스페이스 몫. */
const countFailure = (now: number): void => { tenantFailures.take(tenantKey(), Number.MAX_SAFE_INTEGER, now); };

/**
 * 입구의 첫 문(본문을 읽기 전) — id 꼴이 아니면 404, 이 워크스페이스의 이번 1분 실패가 상한에 닿았으면 429. 통과하면 null. 여기서는 세지 않는다.
 *  id 꼴을 먼저 본다 — 꼴이 틀린 id 는 상한 표에도 DB 에도 닿지 않는다.
 */
export function admitWebhook(id: string, now: number, relayed = false): WebhookOut | null {
  if (!BRIDGE_ID_RE.test(id.trim())) return notFound();
  if (!relayed && tenantFailures.over(tenantKey(), perTenant, now)) return { status: 429, body: { error: "요청이 너무 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  return null;
}

/** 지금 워크스페이스의 그 웹훅 다리의 받는 쪽 — 없으면 만든다(웹훅 다리는 첫 요청 때 생긴다). 행은 늘 지금 읽은 것으로 바꾼다. */
function receiverFor(row: BridgeRow, deps: CoreDeps): Receiver {
  let r = receiverOf(row.id);
  if (!r || r.retired || r.bridge.transport !== "webhook") {
    r = newReceiver(row, webhookHooks as BridgeTransportHooks<never>, deps, null, "listening");
    setReceiver(r);
  }
  r.bridge = row;
  return r;
}

export interface WebhookIn {
  id: string;
  /** 받은 본문 바이트 그대로(서명은 이것으로 잰다) */
  rawBody: Buffer;
  /** 소문자 이름 → 값(여럿이면 첫 값) */
  headers: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
}
export interface WebhookOut { status: number; body: Record<string, unknown> | string | null }

const notFound = (): WebhookOut => ({ status: 404, body: { error: "not found" } });
const unauthorized = (): WebhookOut => ({ status: 401, body: { error: "검증에 실패했습니다" } });
const unavailable = (): WebhookOut => ({ status: 503, body: { error: "일시적으로 받을 수 없습니다 — 다시 보내 주세요" } });
/** 작업 본문의 크기를 가늠할 때 더하는 여유(바이트) — actor 의 구성원 id · 찾은 길은 열쇠를 쥔 뒤에 정해지므로 그 자리를 넉넉히 잡는다. */
const JOB_BODY_SLACK = 512;

/** 요청 하나를 받는다 — 답(상태 · 본문)을 돌려준다. 던지지 않는다(우리 쪽 오류는 503). */
export async function acceptWebhook(inp: WebhookIn, deps: CoreDeps & SlackDeps): Promise<WebhookOut> {
  const id = inp.id.trim();
  if (!BRIDGE_ID_RE.test(id)) { countFailure(deps.now()); return notFound(); }
  let row: BridgeRow | null;
  try {
    row = await store.getBridge(id);
  } catch (e) {
    //  DB 오류 글은 무인증 호출자에게 돌려주지 않는다 — 기록에만.
    logger.warn({ bridge: id, err: shortError(e) }, "[bridge:webhook] 다리를 읽지 못했다 — 503");
    return unavailable();
  }
  if (row?.enabled && row.transport === "slack_http") {
    const out = await (await import("../slack/http.js")).acceptSlackHttp(row, inp, deps);
    if (out.unverified && !looksRelayed(relaySecret(), inp.headers)) countFailure(deps.now());
    return { status: out.status, body: out.body };
  }
  //  없는 · 꺼진 · 웹훅이 아닌 다리는 똑같이 404 — 그중 무엇인지는 알려 주지 않는다. 워크스페이스 실패 몫에 센다.
  if (!row || !row.enabled || row.transport !== "webhook" || !row.webhook) { countFailure(deps.now()); return notFound(); }
  const r = receiverFor(row, deps);
  const verify = row.webhook.verify;
  let secret: string | null;
  try { secret = await deps.readSecret(verify.secret_ref); }
  catch (e) { setError(r, `검증 비밀을 금고에서 읽지 못했습니다: ${shortError(e)}`); return unavailable(); }
  if (!secret) {
    setError(r, `검증 비밀이 금고 칸(${refLabel(verify.secret_ref)})에 없습니다 — org_credential_set 으로 넣으세요`);
    return unavailable();
  }
  const v = verifyWebhook(verify, secret, { rawBody: inp.rawBody, headers: inp.headers, query: inp.query, nowSec: Math.floor(deps.now() / 1000) });
  if (!v.ok) { rejected(r, v.reason); countFailure(deps.now()); return unauthorized(); }
  //  다리마다 분당 상한 — 검증을 통과한 요청만 센다(검증 실패는 진짜 보낸 쪽의 몫을 깎지 않는다).
  if (!bridgeCount.take(`${currentTenant()?.id ?? ""}|${row.id}`, perBridge, deps.now())) {
    setError(r, `분당 받는 이벤트 상한(${perBridge})을 넘어 429 를 돌려줬습니다(보낸 쪽이 다시 보낸다)`);
    return { status: 429, body: { error: "요청이 너무 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  }

  countReceived(r);
  const rawText = inp.rawBody.toString("utf8");
  const body = parseWebhookBody(rawText, inp.headers["content-type"]);
  const verdict = webhookVerdict({ body, rawBody: inp.rawBody, headers: inp.headers }, row, row.webhook.shape);
  if (!verdict.forward) { filtered(r, verdict.reason ?? "거름"); return { status: 200, body: { ok: true, forwarded: false, reason: verdict.reason } }; }
  //  앱 작업 본문 상한(app_server_limits job_body_kb · 기본 256KB)을 넘으면 열쇠를 쥐기 전에 413 — 202 를 주고 작업 시작에서 떨어지면 조용히 잃는다
  //   (격리 리뷰 — 입구 상한 1MB 와 작업 상한이 다르다).
  const safe = safeHeadersOf(inp.headers, verify);
  const probe = webhookJobBody(verdict, row.id, { external_id: verdict.actor.external_id, type: verdict.actor.type, kind: verdict.actor.kind, member: "", via: "run_as" },
    new Date(deps.now()), { body, headers: safe });
  const policy = await appServerPolicy();
  const bytes = Buffer.byteLength(JSON.stringify(probe), "utf8");
  if (bytes + JOB_BODY_SLACK > policy.job_body_kb * 1024) {
    failed(r, `받은 이벤트가 앱 작업 본문 상한(${policy.job_body_kb}KB)을 넘어 413 을 돌려줬습니다(${Math.ceil(bytes / 1024)}KB)`);
    return { status: 413, body: { error: "본문이 이 다리가 넘길 수 있는 크기를 넘습니다" } };
  }
  //  줄에 자리가 없으면 열쇠를 쥐기 전에 503 — 쥔 뒤에 버리면 보낸 쪽의 재시도가 «같은 이벤트» 로 걸러져 잃는다.
  if (!queueHasRoom(r)) {
    setError(r, "처리 줄이 가득 차 웹훅을 받지 못했습니다(503 — 보낸 쪽이 다시 보낸다)");
    return { status: 503, body: { error: "지금 처리할 이벤트가 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  }
  try {
    if ((await claimKeys(r, verdict, "webhook")) === "duplicate") return { status: 200, body: { ok: true, duplicate: true } };
  } catch (e) {
    setError(r, `한 번만 넘기기 열쇠를 적지 못했습니다: ${shortError(e)}`);
    return unavailable();
  }
  const item: WorkItem<WebhookMeta> = { verdict, kind: "webhook", receivedAt: deps.now(), claimed: true, meta: { verdict, body, headers: safe } };
  if (!enqueue(r, item as WorkItem)) {
    await store.markBridgeEvent(row.id, verdict.key!, "failed:처리 줄 가득").catch(() => {});
    return { status: 503, body: { error: "지금 처리할 이벤트가 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  }
  return { status: 202, body: { ok: true, queued: true } };
}
