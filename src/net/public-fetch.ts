// 남이 준 주소로 나가는 요청 한 벌 — 범용 수집기(HTTP · RSS)와 링크 미리보기가 함께 쓴다 (#6677).
//
//  셋을 한자리에서 한다. 하나라도 빠지면 나머지를 돌아갈 수 있다.
//   ① 이름이 아니라 **풀린 IP** 로 판정한다(ssrf.isBlockedIp).
//   ② 판정한 **그 IP 로만** 붙는다. 전역 fetch 는 연결할 때 이름을 다시 풀어서, 검사 뒤에 답이 바뀌면 다른 곳으로 간다.
//   ③ 리다이렉트를 손으로 따라가며 홉마다 ①②를 다시 한다. 다른 곳으로 넘어가면 자격이 든 헤더를 싣지 않는다.
//
//  전역 fetch 와 맞춘 것: 기본 헤더 · 압축 풀기 · 리다이렉트 뒤 메서드 바꾸기 · 계정 정보가 든 주소 거절. 쓰던 수집기가 그대로 돌아야 한다.
//  상류 MCP 는 따로 둔다(mcp-ssrf-fetch.ts) — https 전용 · 쿠키 재시도 · 장수명 스트림이라 규칙이 다르다.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { lookup as dnsLookup } from "node:dns/promises";
import { pipeline, Readable } from "node:stream";
import { isBlockedIp, SsrfError } from "./ssrf.js";

export interface PublicFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** 사설 · 내부 주소도 연다 — 자가호스팅에서 사람이 명시적으로 켰을 때만. 기본은 막는다. */
  allowPrivate?: boolean;
  /** 따라갈 리다이렉트 수. */
  maxRedirects?: number;
  /** 홉마다(첫 주소 포함) 나가기 전에 부른다 — 호출자가 더 막을 주소가 있으면 던진다. */
  checkUrl?: (url: URL) => void;
}
export interface HostAddress { address: string; family: number }
export interface HopInit { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
/** 바깥과 닿는 두 자리 — 시험이 끼운다. */
export interface PublicFetchDeps {
  lookup: (host: string) => Promise<HostAddress[]>;
  send: (url: URL, hop: HopInit, addresses: HostAddress[]) => Promise<Response>;
}

export type PublicFetchErrorCode = "bad-url" | "unresolved" | "forbidden-address" | "too-many-redirects";
/** 나가지 않은 까닭. code 로 갈라 호출자가 제 화면의 말로 바꾼다. */
export class PublicFetchError extends SsrfError {
  constructor(readonly code: PublicFetchErrorCode, message: string, readonly address?: string) { super(message); }
}

const MAX_REDIRECTS = 10;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([204, 205, 304]);
/** 전역 fetch 가 붙이던 값 — 없으면 거절하는 서버가 있다. */
const DEFAULT_HEADERS = { accept: "*/*", "accept-language": "*", "accept-encoding": "gzip, br", "user-agent": "node" };
/** 연결이 정하는 값이라 호출자의 것을 쓰지 않는다. */
const HOP_HEADERS = ["host", "content-length", "transfer-encoding", "connection"];
/** 다른 곳으로 넘어가도 싣는 헤더. 나머지는 이름이 무엇이든 자격일 수 있어 뗀다. */
const PORTABLE_HEADERS = new Set([...Object.keys(DEFAULT_HEADERS), "content-type"]);

function parseHttpUrl(raw: string | URL, base?: URL): URL {
  let u: URL;
  try { u = new URL(String(raw), base); } catch { throw new PublicFetchError("bad-url", `주소 형식이 아닙니다: ${String(raw).slice(0, 120)}`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PublicFetchError("bad-url", `http(s) 주소만 됩니다: ${u.protocol}`);
  if (u.username || u.password) throw new PublicFetchError("bad-url", "주소에 계정 정보(아이디:비밀번호@)를 넣을 수 없습니다");
  return u;
}

/** 붙을 주소를 정한다 — 하나라도 내부 주소면 나가지 않는다(여러 답 중 한쪽만 내부인 속임수). */
async function resolveHost(u: URL, allowPrivate: boolean, lookup: PublicFetchDeps["lookup"]): Promise<HostAddress[]> {
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const literal = net.isIP(host);
  const found = literal ? [{ address: host, family: literal }] : await lookup(host).catch(() => []);
  if (!found.length) throw new PublicFetchError("unresolved", `호스트를 찾을 수 없습니다: ${host}`);
  const inner = allowPrivate ? undefined : found.find((a) => isBlockedIp(a.address));
  if (inner) throw new PublicFetchError("forbidden-address", `사설 · 내부 주소로는 나가지 않습니다: ${host}`, inner.address);
  return found;
}

/** 자격을 그대로 들고 가도 되는 이동인가 — 같은 출처, 또는 같은 호스트의 http → https 승격(기본 포트). */
function staysHome(from: URL, to: URL): boolean {
  if (from.origin === to.origin) return true;
  return from.hostname === to.hostname && from.protocol === "http:" && to.protocol === "https:" && !from.port && !to.port;
}

/** 머리말의 글자는 바이트 하나를 한 글자로 읽은 것이다 — 한글이 그대로 든 Location 을 UTF-8 로 되돌린다. */
const headerText = (v: string): string => (/[^\x00-\x7f]/.test(v) ? Buffer.from(v, "latin1").toString("utf8") : v);

/** 끝이 조금 잘린 압축도 읽힌 데까지 돌려준다 — 그렇게 보내는 서버가 있고, 전역 fetch 도 받아 준다. */
const GZIP_LENIENT = { flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
const BROTLI_LENIENT = { flush: zlib.constants.BROTLI_OPERATION_FLUSH, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH };

/** 압축을 푼 본문 스트림. 모르는 방식이면 받은 그대로 둔다. */
function decodedBody(res: http.IncomingMessage): Readable {
  const enc = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder = enc === "gzip" || enc === "x-gzip" ? zlib.createGunzip(GZIP_LENIENT)
    : enc === "br" ? zlib.createBrotliDecompress(BROTLI_LENIENT)
    : enc === "deflate" ? zlib.createInflate() : null;
  return decoder ? pipeline(res, decoder, () => { /* 실패는 decoder 의 오류로 읽는 쪽에 간다 */ }) : res;
}

function toResponse(res: http.IncomingMessage, method: string): Response {
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    for (const x of Array.isArray(v) ? v : v == null ? [] : [v]) {
      try { headers.append(k, x); } catch { /* 규격 밖 머리말 하나 때문에 응답을 버리지 않는다 */ }
    }
  }
  const raw = res.statusCode ?? 0;
  const init = { status: raw >= 200 && raw <= 599 ? raw : 502, headers };   // Response 는 200~599 만 받는다
  if (method === "HEAD" || NULL_BODY.has(raw)) { res.resume(); return new Response(null, init); }
  return new Response(Readable.toWeb(decodedBody(res)) as unknown as ReadableStream<Uint8Array>, init);
}

/** 한 홉을 보낸다 — 이름을 다시 풀지 않고 넘겨받은 주소로 붙는다. Host 와 인증서 확인은 원래 이름으로 한다. */
export function sendPinned(url: URL, hop: HopInit, addresses: HostAddress[]): Promise<Response> {
  const lookup = (_host: string, options: { all?: boolean } | undefined, cb: (...args: unknown[]) => void): void => {
    if (options?.all) cb(null, addresses);
    else cb(null, addresses[0].address, addresses[0].family);
  };
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: hop.method, headers: hop.headers, signal: hop.signal,
      agent: false,   // 다른 호출이 열어 둔 연결을 물려받지 않는다 — 그 연결은 여기서 판정한 주소가 아닐 수 있다
      lookup: lookup as unknown as undefined,
    }, (res) => { try { resolve(toResponse(res, hop.method)); } catch (e) { res.destroy(); reject(e); } });
    req.on("error", reject);
    req.end(hop.body);
  });
}

const LIVE: PublicFetchDeps = { lookup: (host) => dnsLookup(host, { all: true }), send: sendPinned };

/** 공개 인터넷으로만 나가는 fetch. url 은 리다이렉트를 따라간 끝 주소다. 나가지 않은 까닭은 PublicFetchError. */
export async function fetchPublic(input: string, init: PublicFetchInit = {}, deps: PublicFetchDeps = LIVE): Promise<{ res: Response; url: string }> {
  const headers = new Headers(DEFAULT_HEADERS);
  for (const [k, v] of Object.entries(init.headers ?? {})) headers.set(k, v);
  for (const k of HOP_HEADERS) headers.delete(k);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  let url = parseHttpUrl(input);

  for (let left = init.maxRedirects ?? MAX_REDIRECTS; ; left--) {
    init.checkUrl?.(url);
    const addresses = await resolveHost(url, init.allowPrivate === true, deps.lookup);
    const res = await deps.send(url, { method, headers: Object.fromEntries(headers), body, signal: init.signal }, addresses);
    const location = REDIRECT.has(res.status) ? res.headers.get("location") : null;
    if (!location) return { res, url: url.toString() };
    await res.body?.cancel().catch(() => { /* 이미 닫힌 본문 */ });
    if (left <= 0) throw new PublicFetchError("too-many-redirects", "리다이렉트가 너무 많습니다");

    const next = parseHttpUrl(headerText(location), url);
    if ((res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET"; body = undefined; headers.delete("content-type");
    }
    if (!staysHome(url, next)) for (const k of [...headers.keys()]) if (!PORTABLE_HEADERS.has(k)) headers.delete(k);
    url = next;
  }
}
