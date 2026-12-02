// 다리 — 웹훅 받는 코드의 흐름. 입구(route.ts)가 읽은 요청 하나를: 다리 찾기 → 검증 → 거르기 → 열쇠 → 처리 줄(공통 코어)로 넘기고, 보낸 쪽에 돌려줄 답을 정한다.
//  express 를 모른다(시험이 요청 모양을 그대로 넣는다).
//
// ── 답(보낸 쪽이 재시도를 가른다) ──────────────────────────────────────────────────────────────
//  202 받아 줄에 넣음 · 200 거름(forwarded:false — 재시도하지 않게) · 200 같은 이벤트(duplicate) · 401 검증 실패 · 404 없는 · 꺼진 · 웹훅이 아닌 다리
//   (어느 id 가 있는지 알려 주지 않는다) · 429 분당 상한 · 503 우리 쪽 일시 문제(검증 비밀 없음 · 줄 가득 · DB) — 보낸 쪽이 다시 보내 주는 편이 잃는 것보다 낫다.
//  전달은 최대 한 번이다 — 202 를 준 뒤 게이트웨이가 넘기던 중에 죽으면 그 이벤트는 다시 오지 않는다(슬랙 소켓 모드의 ack 와 같다).
import { currentTenant } from "../../tenant-context.js";
import * as store from "../store.js";
import { BRIDGE_ID_RE, refLabel, shortError, WEBHOOK_BRIDGE_JOB_SOURCE, type BridgeRow } from "../plan.js";
import {
  claimKeys, countReceived, enqueue, filtered, newReceiver, queueHasRoom, receiverOf, rejected, setError, setReceiver,
  type BridgeTransportHooks, type CoreDeps, type Receiver, type WorkItem,
} from "../core.js";
import {
  parseWebhookBody, safeHeadersOf, verifyWebhook, webhookJobBody, webhookJobLabel, webhookVerdict, type WebhookActor, type WebhookVerdict,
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

/** 다리마다(워크스페이스 · 다리 id) 분당 받는 요청 상한 — 검증 실패도 센다(무인증 입구라 남이 비밀을 맞히려 두드리는 것까지 묶는다). */
export const WEBHOOK_REQUESTS_PER_MIN = 600;
let perMin = WEBHOOK_REQUESTS_PER_MIN;
/** 시험 전용 — 분당 상한을 바꾼다(null 이면 되돌린다). */
export function setWebhookRateForTest(n: number | null): void { perMin = n ?? WEBHOOK_REQUESTS_PER_MIN; }
const window = new Map<string, number[]>();
/** 분당 상한 — 열쇠는 «워크스페이스 · 다리 id». 받으면 true. 기억이 커지면 1분 지난 열쇠만 치운다. */
export function takeWebhookRequest(id: string, now: number): boolean {
  const key = `${currentTenant()?.id ?? ""}|${id}`;
  const arr = (window.get(key) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= perMin) { window.set(key, arr); return false; }
  arr.push(now);
  window.set(key, arr);
  if (window.size > 5000) for (const [k, ts] of window) if (!ts.some((t) => now - t < 60_000)) window.delete(k);
  return true;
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
export interface WebhookOut { status: number; body: Record<string, unknown> }

const notFound = (): WebhookOut => ({ status: 404, body: { error: "not found" } });

/** 요청 하나를 받는다 — 답(상태 · 본문)을 돌려준다. 던지지 않는다(우리 쪽 오류는 503). */
export async function acceptWebhook(inp: WebhookIn, deps: CoreDeps): Promise<WebhookOut> {
  const id = inp.id.trim();
  if (!BRIDGE_ID_RE.test(id)) return notFound();
  let row: BridgeRow | null;
  try {
    row = await store.getBridge(id);
  } catch (e) {
    return { status: 503, body: { error: `일시적으로 받을 수 없습니다 — 다시 보내 주세요(${shortError(e).slice(0, 80)})` } };
  }
  //  없는 · 꺼진 · 웹훅이 아닌 다리는 똑같이 404 — 어느 id 가 있는지 알려 주지 않는다.
  if (!row || !row.enabled || row.transport !== "webhook" || !row.webhook) return notFound();
  const r = receiverFor(row, deps);
  const verify = row.webhook.verify;
  let secret: string | null;
  try { secret = await deps.readSecret(verify.secret_ref); }
  catch (e) { setError(r, `검증 비밀을 금고에서 읽지 못했습니다: ${shortError(e)}`); return { status: 503, body: { error: "일시적으로 받을 수 없습니다 — 다시 보내 주세요" } }; }
  if (!secret) {
    setError(r, `검증 비밀이 금고 칸(${refLabel(verify.secret_ref)})에 없습니다 — org_credential_set 으로 넣으세요`);
    return { status: 503, body: { error: "이 다리는 아직 받을 준비가 되지 않았습니다(검증 비밀 없음)" } };
  }
  const v = verifyWebhook(verify, secret, { rawBody: inp.rawBody, headers: inp.headers, query: inp.query, nowSec: Math.floor(deps.now() / 1000) });
  if (!v.ok) { rejected(r, v.reason); return { status: 401, body: { error: v.reason } }; }

  countReceived(r);
  const rawText = inp.rawBody.toString("utf8");
  const body = parseWebhookBody(rawText, inp.headers["content-type"]);
  const verdict = webhookVerdict({ body, rawBody: inp.rawBody, headers: inp.headers }, row, row.webhook.shape);
  if (!verdict.forward) { filtered(r, verdict.reason ?? "거름"); return { status: 200, body: { ok: true, forwarded: false, reason: verdict.reason } }; }
  //  줄에 자리가 없으면 열쇠를 쥐기 전에 503 — 쥔 뒤에 버리면 보낸 쪽의 재시도가 «같은 이벤트» 로 걸러져 잃는다.
  if (!queueHasRoom(r)) {
    setError(r, "처리 줄이 가득 차 웹훅을 받지 못했습니다(503 — 보낸 쪽이 다시 보낸다)");
    return { status: 503, body: { error: "지금 처리할 이벤트가 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  }
  try {
    if ((await claimKeys(r, verdict, "webhook")) === "duplicate") return { status: 200, body: { ok: true, duplicate: true } };
  } catch (e) {
    setError(r, `한 번만 넘기기 열쇠를 적지 못했습니다: ${shortError(e)}`);
    return { status: 503, body: { error: "일시적으로 받을 수 없습니다 — 다시 보내 주세요" } };
  }
  const item: WorkItem<WebhookMeta> = {
    verdict, kind: "webhook", receivedAt: deps.now(), claimed: true,
    meta: { verdict, body, headers: safeHeadersOf(inp.headers, verify) },
  };
  if (!enqueue(r, item as WorkItem)) {
    await store.markBridgeEvent(row.id, verdict.key!, "failed:처리 줄 가득").catch(() => {});
    return { status: 503, body: { error: "지금 처리할 이벤트가 많습니다 — 잠시 뒤 다시 보내 주세요" } };
  }
  return { status: 202, body: { ok: true, queued: true } };
}
