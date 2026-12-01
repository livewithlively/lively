// 앱 자격 — 부르기. 금고 값은 이 함수 안에서만 산다(헤더에 싣고, 받은 응답에서 가리고, 오류 글에서 가린다). 판정은 plan.ts · 행은 store.ts.
//  바깥 호출은 net/ssrf.safeFetch — 허용 호스트 다시 검사 · DNS 를 한 번 풀어 그 IP 로 고정(rebinding 불가) · 사설 IP 차단 · 리디렉트를 손으로 따라가며
//   다른 호스트로 가면 자격 헤더를 뗀다 · 게이트웨이 자기 자신 차단. 시험은 fetch 를 바꿔 끼운다(로컬 가짜 서버는 사설 IP 라 safeFetch 가 막는다).
import { getMemberSecret } from "../../org/credentials/member-secret-store.js";
import { getOrgProfile } from "../../org/store/profile.js";
import { safeFetch, type SafeFetchOpts, type SafeFetchResult } from "../../net/ssrf.js";
import { HttpError } from "../../http-error.js";
import {
  CALL_RESPONSE_MAX, CALL_TIMEOUT_MS, credentialAllowlist, isTextContentType, scrubSecrets, shortCallError, type AppCredentialRow, type CallPlan, type SecretRef,
} from "./plan.js";

export type CredentialFetch = (url: string, opts: SafeFetchOpts) => Promise<SafeFetchResult>;
let fetchOverride: CredentialFetch | null = null;
/** 시험 전용 — 가짜 바깥 서버를 꽂는다. null 이면 되돌린다. 운영 코드는 부르지 않는다. */
export function setAppCredentialFetchForTest(f: CredentialFetch | null): void { fetchOverride = f; }

export async function readCredentialSecret(ref: SecretRef): Promise<string | null> {
  const r = await getMemberSecret(ref.owner, ref.kind, ref.scope_key);
  return r?.secret ? r.secret.trim() : null;
}

export interface CredentialCallResult {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  /** JSON 응답이면 객체 · 배열, 아니면 글. 상한을 넘었으면 앞부분 글. 글이 아닌 응답(이미지 · PDF 등)은 null. */
  body: unknown;
  truncated: boolean;
  /** 글이 아닌 응답이라 본문을 돌려주지 않았다(글로 바꾸면 깨진다) */
  binary: boolean;
}

/** 돌려줄 응답 헤더 — 연결 · 쿠키 · 자격은 뺀다(safeFetch 가 set-cookie · authorization 을 이미 뺐다). */
const DROP_RESPONSE_HEADERS: ReadonlySet<string> = new Set(["set-cookie", "authorization", "proxy-authenticate", "www-authenticate", "connection", "transfer-encoding", "keep-alive"]);

/**
 * 자격으로 부른다 — 금고 값을 읽어(없으면 409) 자격 헤더를 싣고 safeFetch 로 부른다. 받은 쪽의 실패(4xx · 5xx)는 던지지 않고 ok:false 로 돌려준다.
 *  닿지 못함(호스트 밖 리디렉트 · 사설 IP · 시간 초과 · 연결 실패)은 502 로 던진다(금고 값 없는 글로).
 */
export async function callWithCredential(cred: AppCredentialRow, plan: CallPlan): Promise<{ result: CredentialCallResult; ms: number }> {
  const secrets: string[] = [];
  const headers: Record<string, string> = { "User-Agent": "lively-app-credential", ...plan.headers };
  for (const h of cred.headers) {
    let v: string | null;
    try { v = await readCredentialSecret(h.secret_ref); } catch (e) { throw new HttpError(500, `자격 '${cred.id}' 의 금고 칸을 읽지 못했습니다: ${shortCallError(e)}`); }
    if (!v) throw new HttpError(409, `자격 '${cred.id}' 의 금고 칸(${h.secret_ref.kind}${h.secret_ref.scope_key ? ":" + h.secret_ref.scope_key : ""})이 비었습니다 — 관리자가 채워야 합니다`);
    secrets.push(v);
    headers[h.name] = `${h.prefix}${v}`;
  }
  const selfHosts: string[] = [];
  try {
    const p = await getOrgProfile();
    if (p.gateway_url) selfHosts.push(new URL(p.gateway_url).hostname.toLowerCase());
  } catch { /* 프로필 없음 — 자기 자신 막기는 비운다(허용 호스트 검사는 그대로) */ }
  const started = Date.now();
  let r: SafeFetchResult;
  try {
    r = await (fetchOverride ?? safeFetch)(plan.url, {
      method: plan.method, headers, ...(plan.body !== null ? { body: plan.body } : {}),
      allowlist: credentialAllowlist(cred.hosts), selfHosts, maxBytes: CALL_RESPONSE_MAX, timeoutMs: CALL_TIMEOUT_MS, maxRedirects: 2,
      sensitiveHeaders: cred.headers.map((h) => h.name),
    });
  } catch (e) {
    throw new HttpError(502, `${plan.host} 에 닿지 못했습니다: ${shortCallError(e, secrets)}`);
  }
  const ms = Date.now() - started;
  const outHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) {
    if (DROP_RESPONSE_HEADERS.has(k.toLowerCase())) continue;
    outHeaders[k.toLowerCase()] = scrubSecrets(String(v), secrets);
  }
  const ok = r.status >= 200 && r.status < 300;
  const ct = outHeaders["content-type"];
  if (!isTextContentType(ct)) return { result: { ok, status: r.status, headers: outHeaders, body: null, truncated: r.truncated, binary: true }, ms };
  //  ⚠ 상한에서 잘린 응답은 끝에 걸친 값 조각을 가리지 못할 수 있다(잘린 앞부분만 돌려준다).
  const text = scrubSecrets(r.body ?? "", secrets);
  let body: unknown = text;
  if (!r.truncated && /\bjson\b/i.test(ct ?? "") && text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  return { result: { ok, status: r.status, headers: outHeaders, body, truncated: r.truncated, binary: false }, ms };
}
