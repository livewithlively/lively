// 저장된 개인 토큰을 앱에 다시 물어보고 결과를 적는다 (#6921) — 규칙은 token-check.ts, 여기는 금고와 네트워크를 잇는 자리다.
//  부르는 곳 둘: 사람 · AI 가 누른 확인(me_credential_verify) · 연결 상태를 읽을 때 때가 된 것(member-collect).
import { logger } from "../../log.js";
import { optionalAppGate } from "../../apps/optional-package-gate.js";
import { verifyCredential, type VerifyResult } from "./credential-verify.js";
import { getMemberSecret, recordTokenCheck, type MemberSecretPublic, type MemberSecretResolved } from "./member-secret-store.js";
import { checkDue, isCheckedToken, nextCheck, tokenCheckOf } from "./token-check.js";

export async function recheckToken(cred: MemberSecretResolved): Promise<VerifyResult> {
  if (!isCheckedToken(cred.kind, cred.meta)) {
    //  [GitHub 연결]의 토큰 묶음 — 도구 · 수집과 같은 길로 꺼내(만료면 갱신) 묻기만 하고, 결과는 적지 않는다(끊김은 앱 연결 쪽이 말한다).
    let token = cred.secret ?? "";
    if (cred.kind === "github_pat" && token) {
      try { token = await (await import("./oauth-proxy-auth.js")).resolveProxyBearer(cred, cred.kind); }
      catch { return { ok: null, message: "GitHub 연결을 아직 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요." }; }
    }
    return verifyCredential(cred.kind, token, cred.scope_key);
  }
  const r = await verifyCredential(cred.kind, cred.secret ?? "", cred.scope_key);
  await recordTokenCheck(cred, nextCheck(tokenCheckOf(cred.meta), r, new Date()))
    .catch((e) => logger.warn({ err: (e as Error)?.message, kind: cred.kind }, "토큰 확인 결과를 적지 못했다"));
  return r;
}

/**
 * 다시 물을 때가 된 토큰만 — 연결 상태를 읽는 자리가 **기다리지 않고** 부른다(화면이 몇 초마다 다시 읽으므로 다음 번에 보인다).
 *  묻기 전에 때를 먼저 적는다 — 안 그러면 답을 기다리는 동안 다시 읽을 때마다 같은 것을 또 묻는다.
 */
export async function recheckDueTokens(rows: ReadonlyArray<MemberSecretPublic>, kind: string): Promise<void> {
  const now = new Date();
  for (const row of rows) {
    if (row.kind !== kind || !row.has_secret || !isCheckedToken(kind, row.meta)) continue;
    const prev = tokenCheckOf(row.meta);
    if (!checkDue(prev, now.getTime())) continue;
    // 연결 화면이 저장된 상태를 읽을 때 앱이 꺼져 있으면 재확인 시각도 그대로 둔다.
    if (!await optionalAppGate.connectOn()) return;
    const cred = await getMemberSecret(row.owner, row.kind, row.scope_key);
    if (!cred?.secret) continue;
    if (!await recordTokenCheck(cred, { ...(prev ?? { state: "untested", message: "" }), at: now.toISOString() })) continue;
    await recheckToken(cred);
  }
}
