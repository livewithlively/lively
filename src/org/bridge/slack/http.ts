// 다리 — 슬랙이 HTTP 로 보낸 요청 하나를 받는다(#6668). 입구는 웹훅과 같은 POST /hooks/bridge/<id>(webhook/route.ts)이고, 확인(서명 · 중계) → 이 설치의 것인가 →
//  적기 → 답 순서다. 적은 뒤에만 200 을 준다 — 적지 못했으면 503 으로 답해 슬랙이 다시 보내게 한다. 일은 답한 뒤에 한다.
//
// ── 답 ────────────────────────────────────────────────────────────────────────────────────
//  슬랙은 3초 안에 2xx 를 받지 못하면 이벤트를 세 번까지 다시 보낸다(곧바로 · 1분 · 5분). 버튼 · 명령은 다시 보내지 않고 누른 사람에게 오류를 보인다.
//  버튼 · 명령의 답 본문은 화면에 보일 수 있어 비운다. 확인하지 못한 요청은 까닭 없이 401 — 까닭은 다리 상태(last_rejected)에만 남긴다.
import { currentWorkspaceId } from "../../../agent-runtime/ports.js";
import { drain } from "../../../messenger/engine.js";
import { receiveSlack } from "../../../messenger/slack/receive.js";
import { logger } from "../../../log.js";
import { shortError, type BridgeRow } from "../plan.js";
import * as store from "../store.js";
import { claimKeys, countReceived, enqueue, filtered, queueHasRoom, receiverOf, rejected, scheduleFlush, setError, type Receiver, type WorkItem } from "../core.js";
import { ensureSlackHttp, slackIdentityOf, type SlackBridgeDeps } from "./transport.js";
import { installationEnded, readSlackBody, RELAY_HEADER, sameInstallation, verifyRelay, verifySlackSignature } from "./http-plan.js";
import { envelopeVerdict, toInbound } from "./plan.js";

export interface SlackHttpOut { status: number; body: Record<string, unknown> | string | null; /** 확인하지 못한 요청인가 — 입구의 실패 상한에 센다 */ unverified?: boolean }
const OK: SlackHttpOut = { status: 200, body: null };
const later: SlackHttpOut = { status: 503, body: { error: "일시적으로 받을 수 없습니다" } };

/** 중계 서명의 열쇠 — 계정 서버와 게이트웨이가 함께 아는 비밀(워크스페이스 머리를 확인하는 그 값에서 쓰임을 갈라 만든다 — http-plan). */
const relaySecret = (): string | null => process.env.LIVELY_TENANT_HEADER_SECRET?.trim() || null;

export async function acceptSlackHttp(row: BridgeRow, inp: { rawBody: Buffer; headers: Record<string, string | undefined> }, deps: SlackBridgeDeps): Promise<SlackHttpOut> {
  const app = row.slack_app;
  if (!app) return { status: 404, body: { error: "not found" }, unverified: true };
  const nowSec = Math.floor(deps.now() / 1000);
  let verdict: { ok: true } | { ok: false; reason: string };
  if (app.mode === "relay") verdict = verifyRelay(relaySecret(), { workspaceId: currentWorkspaceId(), bridgeId: row.id, header: inp.headers[RELAY_HEADER], nowSec }, inp.rawBody);
  else {
    let secret: string | null;
    try { secret = app.signing_secret_ref ? await deps.readSecret(app.signing_secret_ref) : null; }
    catch (e) { logger.warn({ bridge: row.id, err: shortError(e) }, "[bridge:slack-http] 서명 비밀을 읽지 못했다"); return later; }
    verdict = verifySlackSignature(secret, { rawBody: inp.rawBody, headers: inp.headers, nowSec });
  }
  if (!verdict.ok) {
    const r = receiverOf(row.id);
    if (r) rejected(r, verdict.reason);
    return { status: 401, body: { error: "검증에 실패했습니다" }, unverified: true };
  }

  const b = readSlackBody(inp.rawBody, inp.headers);
  if (b.kind === "challenge") return { status: 200, body: { challenge: b.challenge } };
  if (b.kind === "ssl_check") return OK;
  let r: Receiver;
  try { r = await ensureSlackHttp(row, deps); }
  catch (e) { logger.warn({ bridge: row.id, err: shortError(e) }, "[bridge:slack-http] 받을 준비를 하지 못했다"); return later; }
  countReceived(r);
  if (b.kind === "bad") { filtered(r, b.reason); return OK; }
  if (!sameInstallation(b, app)) { filtered(r, `이 설치의 이벤트가 아닙니다(팀 ${b.teamId ?? "없음"})`); return OK; }
  const ended = installationEnded(b.env);
  if (ended) {
    //  앱을 지웠다 — 다리를 끈다. 봇 토큰은 이미 쓸 수 없다. 다시 설치하면 같은 다리가 다시 켜진다.
    await store.setBridgeEnabled(row.id, false, `슬랙: ${ended}`);
    setError(r, ended);
    return OK;
  }

  try {
    const bot = slackIdentityOf(r);
    const got = await receiveSlack(row, bot, b.env);
    if (got.took) {
      if (got.conv) { r.status.forwarded = (r.status.forwarded ?? 0) + 1; drain(got.conv); } else if (got.why === "duplicate") r.status.duplicates = (r.status.duplicates ?? 0) + 1;
      scheduleFlush(r);
      return OK;
    }
    //  종전 경로 — 경로의 에이전트나 앱으로(대화 방식이 꺼졌거나 대화의 글이 아니다).
    const v = envelopeVerdict(b.env, row, bot);
    if (!v.forward) { filtered(r, v.reason ?? "거름"); return OK; }
    if (!queueHasRoom(r)) { setError(r, "처리 줄이 가득 차 슬랙 이벤트를 받지 못했습니다(슬랙이 다시 보낸다)"); return later; }
    if ((await claimKeys(r, toInbound(v), v.kind)) === "duplicate") return OK;
    enqueue(r, { verdict: toInbound(v), kind: v.kind, meta: { env: b.env, v }, receivedAt: deps.now(), claimed: true } as WorkItem);
    return OK;
  } catch (e) {
    setError(r, `슬랙 이벤트를 적지 못했습니다: ${shortError(e)}`);
    //  버튼 · 명령은 슬랙이 다시 보내지 않는다 — 503 이면 누른 사람이 오류를 보고 다시 누를 수 있다.
    return later;
  }
}
