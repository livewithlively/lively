// 파일 앱 수집기가 함께 쓰는 HTTP 한 벌(#6921) — 요청 한도 · 일시 오류 · 만료 직전 토큰을 한 곳에서 다룬다.
//  · 토큰은 부를 때마다 해소한다(1시간짜리라 긴 첫 수집에서는 캐시한 토큰이 도중에 죽는다). 401 이면 한 번만 다시 해소해 본다.
//  · 429 · 503 은 Retry-After(초)를 따르고, 그 밖의 5xx 는 지수 백오프. 재시도를 다 쓰면 TransientError — 부르는 쪽이 «다음에 다시» 로 다룬다.
//  · signal 을 주면 재시도 대기까지 그 상한 안에서 끝난다.

/** 지금은 안 되지만 다시 하면 될 수 있는 실패(요청 한도 · 서버 오류 · 시간 초과). 영구 실패(404 · 403)와 가른다. */
export class TransientError extends Error { override name = "TransientError"; }

const MAX_RETRY = 5;
const BACKOFF_BASE_MS = 500;
/** 한 번에 기다리는 최대 — 러너의 정체 감지(무출력 15분)보다 짧게. 더 기다리라고 하면 이번 실행을 접고 다음 실행이 잇는다. */
export const MAX_RETRY_AFTER_MS = 300_000;

export function sleepWithin(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = (): void => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ApiFetchOpts {
  /** 오류 문장 앞에 붙는 앱 이름. */
  label: string;
  token: () => Promise<string>;
  init?: RequestInit;
  signal?: AbortSignal;
  /** 시험용 — 백오프의 첫 간격. */
  backoffMs?: number;
}

/** 응답을 그대로 돌려준다(성공 여부는 부르는 쪽이 본다). 던지는 것은 재시도를 다 쓴 일시 오류와 상한 초과뿐이다. */
export async function apiFetch(url: string, o: ApiFetchOpts): Promise<Response> {
  const base = o.backoffMs ?? BACKOFF_BASE_MS;
  const where = (() => { try { const u = new URL(url); return u.host + u.pathname; } catch { return "?"; } })();   // 쿼리엔 이어 읽기 표식이 든다 — 로그에 싣지 않는다
  let reauth = false;
  for (let attempt = 0; ; attempt++) {
    const headers = new Headers(o.init?.headers);
    headers.set("authorization", `Bearer ${await o.token()}`);
    let res: Response;
    try { res = await fetch(url, { ...o.init, headers, signal: o.signal }); }
    catch (e) {
      if (o.signal?.aborted) throw e;
      if (attempt >= MAX_RETRY) throw new TransientError(`${o.label} 연결 실패 ${where}: ${(e as Error).message}`, { cause: (e as Error).cause ?? e });
      await sleepWithin(base * 2 ** attempt, o.signal);
      continue;
    }
    if (res.status === 401 && !reauth) { reauth = true; await res.text().catch(() => ""); continue; }
    if (res.status !== 429 && res.status < 500) return res;
    const ra = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : base * 2 ** attempt;
    await res.text().catch(() => "");
    if (attempt >= MAX_RETRY || wait > MAX_RETRY_AFTER_MS) throw new TransientError(`${o.label} ${res.status} ${where} (재시도 소진)`);
    await sleepWithin(wait, o.signal);
  }
}

/** JSON 응답 — 실패는 상태와 본문 앞부분을 실어 던진다. */
export async function apiJson<T>(url: string, o: ApiFetchOpts): Promise<T> {
  const res = await apiFetch(url, o);
  if (!res.ok) throw await httpError(res, o.label);
  return (await res.json()) as T;
}

export class HttpStatusError extends Error {
  override name = "HttpStatusError";
  constructor(message: string, readonly status: number, readonly body: string) { super(message); }
}
export async function httpError(res: Response, label: string): Promise<HttpStatusError> {
  const body = await res.text().catch(() => "");
  return new HttpStatusError(`${label} ${res.status}: ${body.slice(0, 300)}`, res.status, body);
}
