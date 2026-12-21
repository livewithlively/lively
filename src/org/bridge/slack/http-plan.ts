// 다리 — 슬랙 HTTP 받는 코드의 순수 판정(#6668). 서명 확인 · 중계 서명 · 받은 본문을 소켓 모드와 같은 꼴(SocketEnvelope)로 바꾸기.
//  그 뒤(거르기 · 신원 · 대화 · 작업)는 소켓 모드와 똑같은 코드를 탄다 — 받는 길이 둘이어도 규칙은 하나다.
//
// ── 두 가지 길 ───────────────────────────────────────────────────────────────────────────────
//  direct — 슬랙이 이 게이트웨이로 곧장 보낸다(자기 슬랙 앱을 만든 자가호스팅). 슬랙 서명을 서명 비밀(금고 칸)로 확인한다.
//  relay  — 라이블리가 만든 슬랙 앱(워크스페이스 여럿이 함께 쓴다). 요청 주소가 앱에 하나뿐이라 계정 서버가 받아 슬랙 서명을 확인하고, 설치(팀)를 보고
//   그 워크스페이스로 넘긴다. 서명 비밀은 계정 서버에만 둔다 — 한 워크스페이스가 그 비밀을 알면 다른 워크스페이스의 이벤트를 지어낼 수 있다.
//   넘겨받은 요청은 계정 서버와 게이트웨이가 함께 아는 비밀로 만든 중계 서명으로 확인한다. 워크스페이스 · 다리 · 시각 · 본문이 모두 서명 안에 있어
//   다른 워크스페이스나 다른 다리로 옮겨 보낼 수 없다. 워크스페이스 관리자의 토큰으로는 만들 수 없다(남의 슬랙 글을 지어내 그 사람 권한을 쓰지 못하게).
import crypto from "node:crypto";
import type { WebhookVerify } from "../plan.js";
import { verifyWebhook } from "../webhook/plan.js";
import type { SocketEnvelope } from "./plan.js";

export type SlackHttpMode = "direct" | "relay";

type Headers = Record<string, string | undefined>;
type Verdict = { ok: true } | { ok: false; reason: string };

/** 슬랙 서명 v0 — `v0:<시각>:<본문>` 의 HMAC-SHA256. 5분을 넘은 요청은 받지 않는다(docs.slack.dev/authentication/verifying-requests-from-slack). */
const SLACK_V0: Omit<WebhookVerify, "secret_ref"> = {
  kind: "hmac_sha256", name: "x-slack-signature", prefix: "v0=", encoding: "hex",
  timestamp_header: "x-slack-request-timestamp", template: "v0:{timestamp}:{body}", tolerance_s: 300,
};
export const verifySlackSignature = (signingSecret: string | null, req: { rawBody: Buffer; headers: Headers; nowSec: number }): Verdict =>
  verifyWebhook({ ...SLACK_V0, secret_ref: { owner: "", kind: "", scope_key: "" } }, signingSecret, { ...req, query: {} });

// ── 중계 서명(계정 서버 → 게이트웨이) ─────────────────────────────────────────────────────────────
/** 이름이 x-lvly-tenant 로 시작하는 까닭: 매니지드의 공개 라우터가 바깥 요청에서 그 이름들을 모두 뗀다(lvly-cloud router.ts) — 게이트웨이에 닿은 이 머리는 계정 서버가 붙인 것이다. */
export const RELAY_HEADER = "x-lvly-tenant-slack-relay";
const RELAY_TOLERANCE_S = 300;
/** 중계 서명의 비밀 — 계정 서버와 게이트웨이가 함께 아는 값(워크스페이스 머리를 확인하는 그 비밀). 없는 배포에서는 중계를 받지 않는다. */
export const relaySecret = (): string | null => process.env.LIVELY_TENANT_HEADER_SECRET?.trim() || null;
/** 공유 비밀을 그대로 서명 열쇠로 쓰지 않는다 — 같은 비밀을 쓰는 다른 확인(워크스페이스 머리)과 섞이지 않게 쓰임 이름으로 한 번 갈라 쓴다. */
const relayKey = (secret: string): Buffer => crypto.createHmac("sha256", secret).update("lively-slack-relay/v1").digest();
const relayMac = (secret: string, o: { workspaceId: string; bridgeId: string; ts: number }, rawBody: Buffer): string =>
  crypto.createHmac("sha256", relayKey(secret)).update(`v1:${o.ts}:${o.workspaceId}:${o.bridgeId}:`).update(rawBody).digest("hex");
/** 계정 서버가 싣는 머리 값 — lvly-cloud control/src/slackagent.ts 가 같은 꼴로 만든다(두 쪽 시험이 같은 예시 값을 맞춘다). */
export const signRelay = (secret: string, o: { workspaceId: string; bridgeId: string; ts: number }, rawBody: Buffer): string => `t=${o.ts},v1=${relayMac(secret, o, rawBody)}`;

/**
 * 계정 서버가 넘긴 요청인가(본문을 읽기 전의 어림) — 무인증 입구의 실패 상한에서 뺀다: 남이 틀린 요청을 몰아쳐 그 상한을 채워도 진짜 이벤트는 들어온다.
 *  확인이 아니다 — 본문을 읽은 뒤 verifyRelay 로 똑같이 확인한다. 머리를 떼 주는 라우터가 없는 배포(비밀이 없다)에서는 늘 false 다.
 */
export const looksRelayed = (secret: string | null, headers: Headers): boolean => !!secret && /^t=\d{1,12},v1=[0-9a-f]{64}$/.test((headers[RELAY_HEADER] ?? "").trim());

export function verifyRelay(secret: string | null, o: { workspaceId: string; bridgeId: string; header: string | undefined; nowSec: number }, rawBody: Buffer): Verdict {
  if (!secret) return { ok: false, reason: "중계 비밀이 없는 배포입니다 — 이 다리는 라이블리 매니지드에서만 받습니다" };
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec((o.header ?? "").trim());
  if (!m) return { ok: false, reason: "중계 서명이 없습니다" };
  const ts = Number(m[1]);
  if (Math.abs(o.nowSec - ts) > RELAY_TOLERANCE_S) return { ok: false, reason: "중계 서명의 시각이 허용 범위 밖입니다" };
  const want = Buffer.from(relayMac(secret, { workspaceId: o.workspaceId, bridgeId: o.bridgeId, ts }, rawBody), "hex");
  return crypto.timingSafeEqual(want, Buffer.from(m[2]!, "hex")) ? { ok: true } : { ok: false, reason: "중계 서명이 맞지 않습니다" };
}

// ── 본문 → envelope ──────────────────────────────────────────────────────────────────────────
const objOf = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const jsonOf = (s: string): Record<string, unknown> | null => { try { return objOf(JSON.parse(s)); } catch { return null; } };

export type SlackHttpBody =
  /** 요청 주소 확인 — 받은 값을 그대로 돌려준다 */
  | { kind: "challenge"; challenge: string }
  /** 슬래시 명령 주소의 인증서 확인 */
  | { kind: "ssl_check" }
  | { kind: "envelope"; env: SocketEnvelope; appId: string | null; teamId: string | null; /** 사람이 기다리는 요청(버튼 · 명령) — 답 본문이 화면에 보일 수 있어 비워 답한다 */ interactive: boolean }
  | { kind: "bad"; reason: string };

/** 받은 본문을 읽는다 — 이벤트는 JSON, 버튼은 form 의 payload 칸, 슬래시 명령은 form 그대로다. */
export function readSlackBody(rawBody: Buffer, headers: Headers): SlackHttpBody {
  const text = rawBody.toString("utf8");
  if (/\bjson\b/i.test(headers["content-type"] ?? "") || text.trimStart().startsWith("{")) {
    const b = jsonOf(text);
    if (!b) return { kind: "bad", reason: "본문이 JSON 이 아닙니다" };
    if (b.type === "url_verification") return typeof b.challenge === "string" ? { kind: "challenge", challenge: b.challenge.slice(0, 500) } : { kind: "bad", reason: "확인 값이 없습니다" };
    return {
      kind: "envelope", interactive: false, appId: sOf(b.api_app_id), teamId: sOf(b.team_id),
      env: { type: "events_api", payload: b, ...(headers["x-slack-retry-num"] ? { retry_attempt: Number(headers["x-slack-retry-num"]) || 0, retry_reason: headers["x-slack-retry-reason"] ?? "" } : {}) },
    };
  }
  const form = new URLSearchParams(text);
  if (form.get("ssl_check") === "1") return { kind: "ssl_check" };
  const raw = form.get("payload");
  if (raw !== null) {
    const p = jsonOf(raw);
    if (!p) return { kind: "bad", reason: "payload 가 JSON 이 아닙니다" };
    return { kind: "envelope", interactive: true, appId: sOf(p.api_app_id), teamId: sOf(objOf(p.team)?.id) ?? sOf(objOf(p.user)?.team_id), env: { type: "interactive", payload: p } };
  }
  if (form.get("command")) {
    const p = Object.fromEntries(form);
    return { kind: "envelope", interactive: true, appId: sOf(p.api_app_id), teamId: sOf(p.team_id), env: { type: "slash_commands", payload: p } };
  }
  return { kind: "bad", reason: "슬랙이 보내는 꼴이 아닙니다" };
}

/**
 * 이 설치의 이벤트인가 — 한 슬랙 앱을 여러 팀이 설치하므로 앱과 팀이 둘 다 맞아야 한다.
 *  앱을 적지 않은 본문(옛 꼴)은 팀만 본다. 팀을 적지 않았으면 받지 않는다(어느 설치인지 모른다).
 */
export function sameInstallation(got: { appId: string | null; teamId: string | null }, want: { app_id: string | null; team_id: string | null }): boolean {
  if (!got.teamId || !want.team_id || got.teamId !== want.team_id) return false;
  return !got.appId || !want.app_id || got.appId === want.app_id;
}

/** 설치가 끝났다는 이벤트인가 — 앱을 지웠거나 봇 토큰을 거뒀다. */
export function installationEnded(env: SocketEnvelope): string | null {
  const ev = objOf(objOf(env.payload)?.event);
  if (env.type !== "events_api" || !ev) return null;
  if (ev.type === "app_uninstalled") return "슬랙에서 앱을 지웠습니다";
  if (ev.type !== "tokens_revoked") return null;
  const bots = objOf(ev.tokens)?.bot;
  return Array.isArray(bots) && bots.length > 0 ? "슬랙에서 봇 권한을 거뒀습니다" : null;
}
