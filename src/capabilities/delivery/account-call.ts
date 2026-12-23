// 계정 서버의 창구를 이 워크스페이스로 부른다(#6128). 답이 오래 걸리는 창구를 위한 것이라, 시간 상한과 따로 «살아 있나» 를 본다.
//  계정 서버는 모델을 기다리는 동안 몇 초마다 빈 줄을 보내고 끝에 JSON 하나를 보낸다. idleMs 동안 아무것도 오지 않으면 끊긴 것이다.
//  그 상한이 없으면, 도중에 사라진 계정 서버를 전체 상한까지 기다린다.
//  셀프호스팅에는 계정 서버가 없다 — null.
import { pushRelayTarget, type PushRelayTarget } from "../../push/relay.js";

export interface AccountReply { status: number; body: unknown }
export interface AccountCallOpts { timeoutMs: number; idleMs?: number; signal?: AbortSignal }
/** 이 길로 부르는 창구. */
export type AccountPath = "/api/tenant/plan" | "/api/tenant/distill/step";
const MAX_REPLY = 32 * 1024 * 1024;

/** 답을 못 받았다(끊김 · 시간 초과 · 답이 JSON 이 아님). 상태 코드로 온 거절은 던지지 않고 그대로 돌려준다. */
export class AccountCallError extends Error { override name = "AccountCallError"; }

export async function callAccountServer(
  path: AccountPath, body: unknown, o: AccountCallOpts, target: () => Promise<PushRelayTarget | null> = pushRelayTarget,
): Promise<AccountReply | null> {
  const t = await target();
  if (!t) return null;
  const quiet = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const alive = (): void => {
    clearTimeout(timer);
    if (o.idleMs) timer = setTimeout(() => quiet.abort(new Error(`${o.idleMs}ms 동안 아무것도 오지 않았다`)), o.idleMs);
  };
  try {
    alive();
    const res = await fetch(`${t.base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-lively-tenant-auth": t.secret, "x-lively-tenant": t.slug },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs), quiet.signal, ...(o.signal ? [o.signal] : [])]),
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of res.body ?? []) {
      alive(); chunks.push(c as Uint8Array);
      if ((size += (c as Uint8Array).length) > MAX_REPLY) throw new Error("답이 너무 크다");
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    //  JSON.parse 의 오류 글에는 답의 일부가 실린다. 이 글은 기록에 남으므로 쓰지 않는다.
    try { return { status: res.status, body: JSON.parse(text) }; }
    catch { if (!res.ok) return { status: res.status, body: null }; throw new Error("답이 JSON 이 아니다"); }
  } catch (e) {
    throw new AccountCallError(`계정 서버 ${path}: ${quiet.signal.aborted ? (quiet.signal.reason as Error).message : (e as Error)?.message ?? e}`, { cause: e });
  } finally { clearTimeout(timer); }
}
