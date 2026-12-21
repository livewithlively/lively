// SSRF-안전 HTTP 클라이언트 (B13~B17, B24) — http_proxy 툴이 외부 API 를 호출할 때만 쓴다.
//  핵심: 호스트를 1회 resolve→공인 IP 만 통과→그 IP 로 connect 고정(node http.request 의 lookup 옵션).
//   → "검증 후 fetch" 의 2차 DNS 조회(rebinding)가 불가능. 모든 가드는 fail-CLOSED(불확실하면 차단).
//  의존성 무추가: node:https/http 의 lookup 옵션이 undici Agent.connect.lookup 과 동일한 IP-pin 을 제공.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";

export class SsrfError extends Error {}

export interface SafeFetchResult { status: number; headers: Record<string, string>; body: string; truncated: boolean; }
export interface SafeFetchOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  allowlist: string[];   // 허용 호스트(소문자). 비면 deny-all.
  selfHosts?: string[];  // 게이트웨이 자기 자신(차단 — confused-deputy 방지)
  maxBytes?: number;     // 기본 256KiB
  timeoutMs?: number;    // 기본 8s
  allowHttp?: boolean;   // 기본 false(https 전용)
  maxRedirects?: number; // 기본 2
  sensitiveHeaders?: string[]; // 크로스-오리진 리다이렉트 시 벗길 자격 헤더명(Authorization 외 — 예 PRIVATE-TOKEN). B14 확장(#746).
}

// 크로스-오리진 리다이렉트 시 제거할 자격 헤더 집합(소문자) — Authorization 항상 + 호출자 지정 민감 헤더(#746 커스텀 헤더명).
export function credentialHeaderNames(sensitive?: string[]): Set<string> {
  const s = new Set<string>(["authorization", "cookie", "proxy-authorization"]);
  for (const h of sensitive ?? []) { const n = String(h || "").trim().toLowerCase(); if (n) s.add(n); }
  return s;
}

/**
 * IPv6 글자를 16비트 여덟 칸으로 편다(순수). 표기(압축 · 전개 · 대소문자 · 점 표기 꼬리)가 달라도 같은 주소면 같은 값이다.
 *  영역 표지(%eth0)는 주소가 아니라서 뗀다. IPv6 가 아니면 null.
 */
export function ipv6Groups(ip: string): number[] | null {
  let s = String(ip ?? "").split("%")[0].toLowerCase();
  if (net.isIP(s) !== 6) return null;
  const tail = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (tail) {
    const [a, b, c, d] = tail.slice(2).map(Number);
    s = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = s.split("::");
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const gap = rest === undefined ? [] : new Array<string>(8 - left.length - right.length).fill("0");
  const g = [...left, ...gap, ...right].map((x) => parseInt(x, 16));
  return g.length === 8 ? g : null;
}

/** IPv6 판정 — 글자가 아니라 칸의 값으로 본다. */
function isBlockedV6(addr: string): boolean {
  const g = ipv6Groups(addr);
  if (!g) return true;
  const zeros = (from: number, to: number): boolean => g.slice(from, to).every((x) => x === 0);
  //  IPv4 를 그대로 품은 두 꼴은 안의 IPv4 로 판정한다 — 매핑(::ffff:0:0/96) · NAT64(64:ff9b::/96).
  const mapped = zeros(0, 5) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6);
  if (mapped || nat64) return isBlockedIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  //  그 밖에는 공인 유니캐스트(2000::/3)만 연다 — 루프백 · 미지정 · ULA · 링크로컬 · 사이트로컬 · 멀티캐스트 · 옛 IPv4 호환은 모두 이 밖이다.
  //   막을 것을 하나씩 적으면 빠뜨린 것이 열린다. 열 것을 적으면 빠뜨린 것이 막힌다.
  if ((g[0] & 0xe000) !== 0x2000) return true;
  return g[0] === 0x2002 || (g[0] === 0x2001 && g[1] === 0);   // 6to4 · Teredo — IPv4 를 감싸 나르는 터널이라 통째로 막는다
}

/**
 * 이 IP 로는 나가지 않는다 — 사설 · 루프백 · 링크로컬 · CGNAT · 메타데이터 · 멀티캐스트. IP 가 아니면(이름 · 빈 값) 막는다.
 *  ⚠ 남이 준 주소로 나가는 기능은 이 함수로 판정한다(요청까지 필요하면 public-fetch.ts). 기능마다 판정을 따로 두면 한쪽만 낡는다(#6677).
 */
export function isBlockedIp(ip: string): boolean {
  const addr = String(ip ?? "").replace(/^\[|\]$/g, "").split("%")[0]; // IPv6 리터럴 대괄호 · 영역 표지 제거
  const fam = net.isIP(addr);
  if (fam === 6) return isBlockedV6(addr);
  if (fam !== 4) return true;
  const [a, b] = addr.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;                 // link-local + 169.254.169.254 메타데이터
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;       // CGNAT
  return a >= 224;                                          // multicast/reserved
}

// 호스트명을 resolve 해 공인 IP 1개만 골라 connect 대상으로 고정한다(rebinding 차단).
//  node 20+ autoSelectFamily 는 lookup 을 all:true 로 호출 → 콜백은 [{address,family}] 배열을 기대.
//  all:false 면 (err,address,family) 단일 형. 둘 다 지원해야 http_proxy 가 실제로 연결된다(콜백 계약 준수).
function pinnedLookup(hostname: string, options: { all?: boolean } | undefined, cb: (...args: unknown[]) => void): void {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = (addrs as { address: string; family: number }[]).find((a) => !isBlockedIp(a.address));
    if (!ok) return cb(new SsrfError(`차단된 호스트(사설/메타데이터 IP): ${hostname}`));
    if (options && options.all) cb(null, [{ address: ok.address, family: ok.family }]);
    else cb(null, ok.address, ok.family);
  });
}

export function urlHostAllowed(url: URL, allowlist: string[]): boolean {
  const h = url.hostname.toLowerCase();
  const effectivePort = url.port || (url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "");
  return allowlist.some((raw) => {
    const e = raw.toLowerCase().trim();
    if (!e) return false;
    const match = /^(.*?)(?::(\d+))?$/.exec(e);
    const allowedHost = match?.[1] ?? e;
    const allowedPort = match?.[2] ?? "";
    if (allowedPort && allowedPort !== effectivePort) return false;
    if (allowedHost.startsWith(".")) return h === allowedHost.slice(1) || h.endsWith(allowedHost); // ".example.com" = 서브도메인 허용
    return h === allowedHost;
  });
}

function once(url: string, opts: SafeFetchOpts, redirectsLeft: number): Promise<SafeFetchResult> {
  return new Promise<SafeFetchResult>((resolve, reject) => {
    let u: URL;
    try { u = new URL(url); } catch { return reject(new SsrfError(`잘못된 URL: ${url}`)); }
    const scheme = u.protocol;
    if (scheme !== "https:" && !(opts.allowHttp && scheme === "http:")) {
      return reject(new SsrfError(`허용되지 않은 scheme: ${scheme} (https 전용)`));
    }
    const host = u.hostname.toLowerCase();
    if (opts.selfHosts?.some((s) => s.toLowerCase() === host)) return reject(new SsrfError(`게이트웨이 자기 자신 호출 금지: ${host}`));
    if (!urlHostAllowed(u, opts.allowlist)) return reject(new SsrfError(`허용 목록(url_allowlist)에 없는 호스트: ${host}`));
    const hostBare = host.replace(/^\[|\]$/g, ""); // IPv6 리터럴은 hostname 에 대괄호 포함 → 제거 후 isIP 검사
    if (net.isIP(hostBare) && isBlockedIp(hostBare)) return reject(new SsrfError(`차단된 IP: ${host}`));

    const max = opts.maxBytes ?? 256 * 1024;
    const timeoutMs = opts.timeoutMs ?? 8000;
    const lib = scheme === "https:" ? https : http;
    let done = false;
    const finish = (r: SafeFetchResult): void => { if (!done) { done = true; resolve(r); } };
    const fail = (e: Error): void => { if (!done) { done = true; reject(e); } };

    const req = lib.request(u, { method: (opts.method || "GET").toUpperCase(), headers: opts.headers, lookup: pinnedLookup as unknown as undefined, timeout: timeoutMs }, (res) => {
      const status = res.statusCode ?? 0;
      // 리디렉트 수동 처리(B14): 자동 추적 금지 — Location 재검증 후 cross-origin 이면 Authorization 드롭.
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return fail(new SsrfError("리디렉트 횟수 초과"));
        let loc: string;
        try { loc = new URL(res.headers.location, u).toString(); } catch { return fail(new SsrfError("잘못된 리디렉트 Location")); }
        const nextHeaders = { ...(opts.headers ?? {}) };
        if (new URL(loc).hostname.toLowerCase() !== host) {
          // 크로스-오리진 → 모든 자격 헤더 제거(대소문자 무관). Authorization 뿐 아니라 커스텀 헤더명(PRIVATE-TOKEN 등)도(#746).
          const drop = credentialHeaderNames(opts.sensitiveHeaders);
          for (const k of Object.keys(nextHeaders)) if (drop.has(k.toLowerCase())) delete nextHeaders[k];
        }
        once(loc, { ...opts, headers: nextHeaders }, redirectsLeft - 1).then(finish, fail);
        return;
      }
      const clen = Number(res.headers["content-length"] ?? "");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (k.toLowerCase() === "set-cookie" || k.toLowerCase() === "authorization") continue; // 응답 시크릿 미반환
        headers[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
      }
      if (Number.isFinite(clen) && clen > max) { res.destroy(); req.destroy(); return finish({ status, headers, body: "", truncated: true }); }
      const chunks: Buffer[] = [];
      let len = 0;
      res.on("data", (c: Buffer) => {
        if (done) return;
        len += c.length;
        if (len > max) { chunks.push(c); res.destroy(); req.destroy(); finish({ status, headers, body: Buffer.concat(chunks).toString("utf8").slice(0, max), truncated: true }); return; }
        chunks.push(c);
      });
      res.on("end", () => finish({ status, headers, body: Buffer.concat(chunks).toString("utf8"), truncated: false }));
      res.on("error", fail);
    });
    req.on("timeout", () => req.destroy(new SsrfError("요청 타임아웃")));
    req.on("error", (e) => fail(e instanceof SsrfError ? e : new SsrfError(`네트워크 오류: ${e.message}`)));
    const deadline = setTimeout(() => req.destroy(new SsrfError("요청 데드라인 초과")), timeoutMs + 5000);
    req.on("close", () => clearTimeout(deadline));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export async function safeFetch(url: string, opts: SafeFetchOpts): Promise<SafeFetchResult> {
  return once(url, opts, opts.maxRedirects ?? 2);
}
