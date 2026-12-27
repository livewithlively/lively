// 앱 자격 — 앱 서버가 금고의 자격으로 바깥 API 를 부른다(판정만 · 순수). 저장은 store.ts · 부르기는 call.ts · 능력은 capabilities/app-credential.ts.
//
// ── 왜 있나(상민 2026-11-23 제안 승인 → 2026-12-01 «보내기랑 거르기까지 해») ─────────────────────────────────────────────
//  슬랙 다리(#1782)의 «보내기» 를 슬랙 밖으로 넓힌 것이다. 관리자가 «앱 X 는 금고 칸 Y 를 이 호스트에만 쓴다» 를 정하면, 앱 서버는 값을 보지 않고
//   그 자격으로 부른다 — 게이트웨이는 자격 헤더를 싣고 · 호스트를 제한하고 · 기록만 한다. 채널톡 Open API · 노션 · 리니어 같은 서비스를 코어 수정 없이 쓴다.
//  기존 http_proxy 조직 도구로 안 되던 까닭(이슈 #1782 «지금 막히는 곳» 5): 조직 도구는 모든 구성원의 도구 목록에 보이고, 쓰기 등급은 부른 사람 본인의
//   금고만 쓴다(사칭 방지) — 관리자가 넣은 서비스 자격을 «한 앱의 서버 코드» 에만 빌려줄 자리가 없었다.
//
// ── 경계 ──────────────────────────────────────────────────────────────────────────────────────
//  · 누가: 그 자격을 받은 앱의 서버만(앱 서버 토큰 + 사람/작업 신원). 앱은 permissions.tools 에 app_credential_call 을 선언하고 부르는 사람이 동의해야 한다.
//  · 어디로: 자격의 hosts 안의 https 주소만(기본 포트) — 리디렉트도 safeFetch 가 호스트를 다시 보고, 다른 호스트로 가면 자격 헤더를 뗀다 · 사설 IP 차단.
//  · 무엇을: 그 서비스의 API 라면 무엇이든(메서드 · 경로를 가리지 않는다) — 경계는 관리자가 그 서비스에서 발급한 자격의 권한이다.
//  · 값: 금고 값은 앱에 가지 않는다. 받은 응답에 값이 그대로 돌아오면 가린다.
import { HttpError } from "../../http-error.js";
import { isReservedKind } from "../../org/credentials/member-secret-rules.js";

/** 금고 칸 하나를 가리키는 참조 — 값은 여기 없다(org/credentials/member-secret-store getMemberSecret 이 읽는다). */
export interface SecretRef { owner: string; kind: string; scope_key: string }
/** 자격 헤더 하나 — 게이트웨이가 «prefix + 금고 값» 을 그 이름으로 싣는다. */
export interface CredHeader { name: string; secret_ref: SecretRef; prefix: string }

/** 앱 자격 한 줄(org_app_credential). */
export interface AppCredentialRow {
  id: string;
  app_id: string;
  enabled: boolean;
  hosts: string[];
  headers: CredHeader[];
  note: string | null;
  created_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}
export interface AppCredentialInput { id: string; app_id: string; enabled: boolean; hosts: string[]; headers: CredHeader[]; note: string | null }

export const CRED_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const KIND_RE = /^[a-z0-9_]{1,40}$/;              // member-secret-rules.KIND_RE 와 같은 꼴
const SCOPE_RE = /^[A-Za-z0-9._:-]{0,120}$/;      // member-secret-rules.SCOPE_RE 와 같은 꼴
/** HTTP 헤더 이름(token) — RFC 9110 tchar. */
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
export const CRED_HOSTS_MAX = 10;
export const CRED_HEADERS_MAX = 4;
export const CRED_PREFIX_MAX = 32;
export const CRED_NOTE_MAX = 500;
/** 앱이 싣는 요청 — 헤더 수 · 값 크기 · 본문 크기 · 응답 상한 · 시간. */
export const CALL_HEADERS_MAX = 20;
export const CALL_HEADER_VALUE_MAX = 8 * 1024;
export const CALL_BODY_MAX = 1024 * 1024;
export const CALL_RESPONSE_MAX = 2 * 1024 * 1024;
export const CALL_TIMEOUT_MS = 20_000;
export const CALL_URL_MAX = 4096;
export const CALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type CallMethod = (typeof CALL_METHODS)[number];

/**
 * 앱도 · 자격도 쓸 수 없는 헤더 — 연결을 정하는 것(host · content-length · transfer-encoding …), 프록시 자격, 쿠키.
 *  자격 헤더(관리자)로도 금지한다: host 를 바꾸면 허용 호스트 검사를 비켜 가고, 쿠키 · 프록시 자격은 다른 길의 자격이다.
 */
const FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
  "host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive", "expect", "cookie", "cookie2",
]);
const isForbiddenHeader = (lower: string): boolean => FORBIDDEN_HEADERS.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-");
/**
 * 앱이 싣지 않는 헤더 — 위 + accept-encoding(압축을 청하면 safeFetch 가 풀지 않아 본문이 깨진다). 자격 헤더(관리자)에는 걸지 않는다.
 */
const isForbiddenAppHeader = (lower: string): boolean => isForbiddenHeader(lower) || lower === "accept-encoding";
/**
 * 남들이 저마다 아래 이름을 받는 공용 접미사 — 앞 점(".x") 칸으로 허용하면 그 아래 아무나의 서버로 자격이 나간다. 정확한 호스트("myapp.github.io")는 된다.
 *  전부가 아니다(Public Suffix List 는 수천 줄) — 자주 쓰이는 것만. 그 아래 칸(.s3.amazonaws.com)도 앞 점으로는 받지 않는다(정확한 호스트는 된다).
 *  두 칸짜리 국가 도메인(co.kr · go.kr …)은 아래 규칙이 따로 잡는다.
 */
export const SHARED_SUFFIXES: ReadonlySet<string> = new Set([
  "github.io", "gitlab.io", "herokuapp.com", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "appspot.com", "web.app", "firebaseapp.com",
  "cloudfront.net", "amazonaws.com", "azurewebsites.net", "blob.core.windows.net", "onrender.com", "fly.dev", "glitch.me", "repl.co", "ngrok.io",
  "ngrok-free.app", "trycloudflare.com", "blogspot.com", "wordpress.com", "ondigitalocean.app", "railway.app", "deno.dev", "supabase.co",
]);
/** 두 칸 국가 도메인의 둘째 칸(co.kr · or.jp · com.au …) — ".co.kr" 처럼 앞 점 칸으로 쓰면 그 나라의 아무 회사나다. */
export const SECOND_LEVEL = /^(co|or|go|ne|re|pe|ac|ed|gov|mil|com|net|org|edu)\.[a-z]{2}$/;

const bad = (msg: string): HttpError => new HttpError(400, msg);
const strOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const hasCtl = (s: string): boolean => /[\u0000-\u001f\u007f]/.test(s);

// ── 관리자 입력 ────────────────────────────────────────────────────────────────────────────
/**
 * 금고 참조 — { owner?, kind, scope_key? } 또는 "kind" · "kind:scope_key". owner 는 조직 금고(gateway, 기본) 또는 고치는 관리자 본인 칸(member:<본인>)만 —
 *  남의 개인 금고를 앱에 걸면 그 사람이 모르는 사이에 그 사람의 자격으로 바깥을 부르게 된다(슬랙 다리 parseTokenRef 와 같은 규칙).
 */
export function parseSecretRef(raw: unknown, field: string, actor: string): SecretRef {
  let owner = "gateway", kind = "", scope = "";
  if (typeof raw === "string") {
    const s = raw.trim();
    const i = s.indexOf(":");
    kind = (i < 0 ? s : s.slice(0, i)).trim().toLowerCase();
    scope = i < 0 ? "" : s.slice(i + 1).trim();
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    owner = strOf(o.owner) || "gateway";
    kind = strOf(o.kind).toLowerCase();
    scope = strOf(o.scope_key);
  } else {
    throw bad(`${field} 는 금고 칸 참조입니다 — { kind, scope_key?, owner? } 또는 "kind:scope_key"(조직 금고 · org_credential_set 으로 넣은 칸)`);
  }
  if (!KIND_RE.test(kind)) throw bad(`${field}.kind 는 금고 칸의 종류(소문자 · 숫자 · _ 1~40자)입니다`);
  //  예약 kind(#5999 — DB 소스 비밀번호 등)는 앱에 빌려줄 수 없다: 그 값이 앱이 고른 호스트의 머리에 실려 나간다. 금고 저장소도 이 kind 를
  //   일반 읽기에서 거절하지만(값 없음으로 답한다) 그러면 «칸이 비었습니다» 로 보인다 — 등록할 때 까닭을 말한다.
  if (isReservedKind(kind)) throw bad(`${field}.kind '${kind}' 는 앱 자격으로 빌려줄 수 없는 금고 칸입니다(라이블리가 전용 길로만 쓰는 종류)`);
  if (!SCOPE_RE.test(scope)) throw bad(`${field}.scope_key 형식이 아닙니다(영문 · 숫자 · . _ : - 120자까지)`);
  if (owner !== "gateway" && owner !== `member:${actor}`) {
    throw bad(`${field}.owner 는 조직 금고(gateway) 또는 고치는 본인의 칸(member:${actor})만 가리킬 수 있습니다 — 남의 개인 금고는 그 사람 모르게 쓰이게 됩니다`);
  }
  return { owner, kind, scope_key: scope };
}

/**
 * 허용 호스트 한 칸 — "api.channel.io"(그 호스트만) 또는 ".notion.com"(notion.com 과 그 아래). 소문자로 고친다.
 *  점이 있는 DNS 이름만 — IP · localhost · 한 칸(".com") · 별표 · 포트는 받지 않는다(포트는 기본 443 만 부른다).
 */
export function normalizeHost(raw: unknown): string {
  const s = strOf(raw).toLowerCase().replace(/\.$/, "");
  const sub = s.startsWith(".");
  const name = sub ? s.slice(1) : s;
  if (!name) throw bad("hosts 의 칸이 비었습니다");
  if (name.includes("*")) throw bad(`hosts 에 별표는 쓰지 않습니다 — 아래 호스트까지 허용하려면 앞에 점을 붙입니다(예 .example.com): ${s}`);
  if (/[:/\s@?#[\]]/.test(name)) throw bad(`hosts 는 호스트 이름만 적습니다(주소 · 포트 · 경로 없이 — 예 api.channel.io): ${s.slice(0, 80)}`);
  if (/^[0-9.]+$/.test(name)) throw bad(`hosts 에 IP 주소는 쓰지 않습니다 — 서비스의 호스트 이름을 적으세요: ${s}`);
  const labels = name.split(".");
  if (labels.length < 2) throw bad(`hosts 는 점이 있는 호스트 이름입니다(예 api.channel.io · .notion.com): ${s}`);
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) throw bad(`hosts 의 호스트 이름 꼴이 아닙니다(영문 소문자 · 숫자 · - · 점 — 한글 주소는 xn-- 꼴로): ${s.slice(0, 80)}`);
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) throw bad(`hosts 에 내부 이름은 쓰지 않습니다: ${s}`);
  //  공용 접미사 그 자체(.github.io)뿐 아니라 그 아래 칸(.s3.amazonaws.com — 아무 버킷)도 — 앞 점 칸으로는 받지 않는다. 그 아래는 정확한 호스트로 적는다.
  const shared = [...SHARED_SUFFIXES].some((x) => name === x || name.endsWith(`.${x}`));
  if (sub && (shared || SECOND_LEVEL.test(name))) {
    throw bad(`hosts 의 '${s}' 는 남들도 저마다 아래 이름을 받는 공용 접미사입니다 — 그 아래 아무나의 서버로 자격이 나가게 됩니다. 서비스의 호스트를 정확히 적으세요(예 api.example.co.kr)`);
  }
  return sub ? `.${name}` : name;
}

function headerOf(raw: unknown, i: number, actor: string): CredHeader {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!o) throw bad(`headers[${i}] 는 { name, secret_ref, prefix? } 입니다`);
  const name = strOf(o.name);
  if (!HEADER_NAME_RE.test(name)) throw bad(`headers[${i}].name 은 HTTP 헤더 이름입니다(예 Authorization · x-access-key)`);
  if (isForbiddenHeader(name.toLowerCase())) throw bad(`headers[${i}].name '${name}' 은 자격 헤더로 쓰지 않습니다(연결 · 프록시 · 쿠키 헤더)`);
  const prefix = o.prefix === undefined || o.prefix === null ? "" : String(o.prefix);
  if (prefix.length > CRED_PREFIX_MAX) throw bad(`headers[${i}].prefix 는 ${CRED_PREFIX_MAX}자까지입니다(예 "Bearer ")`);
  if (hasCtl(prefix)) throw bad(`headers[${i}].prefix 에 줄바꿈 · 제어 문자를 넣지 않습니다`);
  return { name, secret_ref: parseSecretRef(o.secret_ref, `headers[${i}].secret_ref`, actor), prefix };
}

/**
 * 관리자 입력 → 저장 모양. 생략한 칸은 기존 줄(prev)의 값, 없으면 기본값. 어긋나면 400.
 *  앱 · 금고 칸이 정말 있는지는 부르는 쪽(능력)이 DB 로 본다 — 여기는 모양만.
 */
export function normalizeCredentialInput(input: Record<string, unknown>, prev: AppCredentialRow | null, actor: string): AppCredentialInput {
  const id = strOf(input.id).toLowerCase();
  if (!CRED_ID_RE.test(id)) throw bad("id 는 소문자 · 숫자 · - 1~40자입니다(소문자 · 숫자로 시작 — 예 channeltalk)");
  const appId = input.app_id === undefined ? prev?.app_id ?? "" : strOf(input.app_id);
  if (!appId) throw bad("app_id(이 자격을 쓸 앱)가 필요합니다");
  if (!APP_ID_RE.test(appId)) throw bad("app_id 형식이 아닙니다(앱 id — 소문자 · 숫자 · -)");

  let hosts = prev?.hosts ?? [];
  if (input.hosts !== undefined) {
    const arr = Array.isArray(input.hosts) ? input.hosts : typeof input.hosts === "string" ? input.hosts.split(/[\s,]+/).filter(Boolean) : null;
    if (!arr) throw bad("hosts 는 목록(배열 또는 쉼표로 나눈 글)입니다");
    hosts = [];
    for (const h of arr) { const n = normalizeHost(h); if (!hosts.includes(n)) hosts.push(n); }
  }
  if (!hosts.length) throw bad("hosts(이 자격으로 부를 호스트 — 예 api.channel.io)가 하나 이상 필요합니다");
  if (hosts.length > CRED_HOSTS_MAX) throw bad(`hosts 는 ${CRED_HOSTS_MAX}개까지입니다`);

  let headers = prev?.headers ?? [];
  if (input.headers !== undefined) {
    if (!Array.isArray(input.headers)) throw bad("headers 는 [{ name, secret_ref, prefix? }] 목록입니다");
    headers = input.headers.map((h, i) => headerOf(h, i, actor));
  }
  if (!headers.length) throw bad("headers(게이트웨이가 실을 자격 헤더 — 예 [{ name: \"Authorization\", secret_ref: \"notion_api:prod\", prefix: \"Bearer \" }])가 하나 이상 필요합니다");
  //  이어 쓴 칸(headers 를 생략한 고치기)이 다른 관리자의 개인 칸이면, 값이 나가는 곳(hosts)이나 쓰는 앱(app_id)은 바꾸지 못한다 —
  //   바꾸면 그 사람의 값이 내가 고른 곳 · 앱으로 나간다. 끄기 · 메모 같은 고치기는 된다.
  if (prev && input.headers === undefined) {
    const foreign = headers.find((h) => h.secret_ref.owner !== "gateway" && h.secret_ref.owner !== `member:${actor}`);
    const moved = appId !== prev.app_id || hosts.join(",") !== prev.hosts.join(",");
    if (foreign && moved) {
      throw bad(`이 자격의 ${foreign.name} 은(는) 다른 사람의 개인 금고 칸(${foreign.secret_ref.owner})을 가리킵니다 — hosts · app_id 를 바꾸려면 headers 를 조직 금고나 본인 칸으로 다시 적으세요`);
    }
  }
  if (headers.length > CRED_HEADERS_MAX) throw bad(`headers 는 ${CRED_HEADERS_MAX}개까지입니다`);
  const names = headers.map((h) => h.name.toLowerCase());
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw bad(`headers 의 이름이 겹칩니다: ${dup}`);

  let note: string | null = prev?.note ?? null;
  if (input.note !== undefined) {
    const n = input.note === null ? "" : String(input.note).trim();
    if (n.length > CRED_NOTE_MAX) throw bad(`note 는 ${CRED_NOTE_MAX}자까지입니다`);
    note = n || null;
  }
  const enabled = input.enabled === undefined ? (prev?.enabled ?? true) : input.enabled === true || input.enabled === "true";
  return { id, app_id: appId, enabled, hosts, headers, note };
}

// ── 앱의 호출 ──────────────────────────────────────────────────────────────────────────────
export interface CallInput {
  credential?: unknown; method?: unknown; url?: unknown; query?: unknown; headers?: unknown; json?: unknown; form?: unknown; body?: unknown;
}
export interface CallPlan {
  method: CallMethod;
  /** 쿼리까지 붙인 최종 주소 */
  url: string;
  host: string;
  /** 기록용 경로(쿼리 · 조각 없음) */
  path: string;
  /** 앱이 실은 헤더(자격 헤더 · 금지 헤더 없음) */
  headers: Record<string, string>;
  body: string | null;
  contentType: string | null;
}

/** 호스트가 허용 목록 안인가 — "api.x.com" 은 그 호스트만, ".x.com" 은 x.com 과 그 아래(net/ssrf.urlHostAllowed 와 같은 뜻 · 포트 없음). */
export function hostAllowed(host: string, hosts: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return hosts.some((e) => (e.startsWith(".") ? h === e.slice(1) || h.endsWith(e) : h === e));
}

function scalarOf(v: unknown, field: string): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  throw bad(`${field} 의 값은 글 · 숫자 · 참거짓입니다(목록은 같은 이름을 여러 번 — 값 배열)`);
}

/**
 * app_credential_call 입력 검사(순수) — 주소(https · 기본 포트 · 사용자 정보 없음 · 허용 호스트) · 메서드 · 쿼리 · 앱 헤더(자격 헤더 이름 · 금지 헤더 못 씀)
 *  · 본문(json · form · body 중 하나 · 1MB). 자격 헤더는 여기서 싣지 않는다(call.ts 가 금고 값을 읽어 싣는다).
 */
export function credentialCallPlan(input: CallInput, cred: Pick<AppCredentialRow, "hosts" | "headers">): CallPlan {
  const method = (strOf(input.method) || "GET").toUpperCase();
  if (!(CALL_METHODS as readonly string[]).includes(method)) throw bad(`method 는 ${CALL_METHODS.join(" · ")} 중 하나입니다`);
  const raw = strOf(input.url);
  if (!raw) throw bad("url(부를 주소 — 예 https://api.channel.io/open/v5/user-chats)이 필요합니다");
  if (raw.length > CALL_URL_MAX) throw bad(`url 이 너무 깁니다(${CALL_URL_MAX}자까지)`);
  let u: URL;
  try { u = new URL(raw); } catch { throw bad("url 이 주소 꼴이 아닙니다"); }
  if (u.protocol !== "https:") throw bad("url 은 https 주소만 부릅니다");
  if (u.username || u.password) throw bad("url 에 사용자 정보(아이디:비밀번호@)를 넣지 않습니다 — 자격은 게이트웨이가 싣습니다");
  if (u.port && u.port !== "443") throw bad("url 은 기본 포트(443)만 부릅니다");
  u.hash = "";
  if (!hostAllowed(u.hostname, cred.hosts)) {
    throw new HttpError(403, `이 자격은 ${cred.hosts.join(", ")} 만 부릅니다 — ${u.hostname} 은(는) 자격의 hosts 밖입니다(관리자가 org_app_credential_set 으로 정한다)`);
  }
  if (input.query !== undefined && input.query !== null) {
    const q = input.query;
    if (typeof q !== "object" || Array.isArray(q)) throw bad("query 는 { 이름: 값 } 객체입니다");
    for (const [k, v] of Object.entries(q as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, scalarOf(x, `query.${k}`));
      else u.searchParams.append(k, scalarOf(v, `query.${k}`));
    }
  }
  const credNames = new Set(cred.headers.map((h) => h.name.toLowerCase()));
  const headers: Record<string, string> = {};
  if (input.headers !== undefined && input.headers !== null) {
    const h = input.headers;
    if (typeof h !== "object" || Array.isArray(h)) throw bad("headers 는 { 이름: 값 } 객체입니다");
    const entries = Object.entries(h as Record<string, unknown>);
    if (entries.length > CALL_HEADERS_MAX) throw bad(`headers 는 ${CALL_HEADERS_MAX}개까지입니다`);
    for (const [k, v] of entries) {
      if (!HEADER_NAME_RE.test(k)) throw bad(`headers 의 '${k.slice(0, 64)}' 는 HTTP 헤더 이름이 아닙니다`);
      const lower = k.toLowerCase();
      if (credNames.has(lower)) throw bad(`headers 의 '${k}' 는 자격 헤더라 게이트웨이가 싣습니다 — 앱이 바꾸지 않습니다`);
      if (isForbiddenAppHeader(lower)) throw bad(`headers 의 '${k}' 는 앱이 싣지 않습니다(연결 · 프록시 · 쿠키 · 압축 요청 헤더)`);
      const val = scalarOf(v, `headers.${k}`);
      if (hasCtl(val)) throw bad(`headers 의 '${k}' 값에 줄바꿈 · 제어 문자를 넣지 않습니다`);
      if (val.length > CALL_HEADER_VALUE_MAX) throw bad(`headers 의 '${k}' 값이 너무 깁니다(${CALL_HEADER_VALUE_MAX}자까지)`);
      if (Object.keys(headers).some((x) => x.toLowerCase() === lower)) throw bad(`headers 의 이름이 겹칩니다: ${k}`);
      headers[k] = val;
    }
  }
  const given = [input.json !== undefined, input.form !== undefined, input.body !== undefined].filter(Boolean).length;
  if (given > 1) throw bad("본문은 json · form · body 중 하나만 싣습니다");
  let body: string | null = null;
  let contentType: string | null = null;
  if (input.json !== undefined) {
    try { body = JSON.stringify(input.json); } catch { throw bad("json 을 JSON 으로 만들 수 없습니다"); }
    contentType = "application/json; charset=utf-8";
  } else if (input.form !== undefined) {
    const f = input.form;
    if (!f || typeof f !== "object" || Array.isArray(f)) throw bad("form 은 { 이름: 값 } 객체입니다");
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) for (const x of v) p.append(k, scalarOf(x, `form.${k}`));
      else p.append(k, typeof v === "object" ? JSON.stringify(v) : scalarOf(v, `form.${k}`));
    }
    body = p.toString();
    contentType = "application/x-www-form-urlencoded";
  } else if (input.body !== undefined) {
    if (typeof input.body !== "string") throw bad("body 는 글입니다(객체는 json 에 싣는다)");
    body = input.body;
  }
  if (body !== null && Buffer.byteLength(body, "utf8") > CALL_BODY_MAX) throw bad(`본문이 너무 큽니다(${CALL_BODY_MAX}바이트까지)`);
  if (contentType && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = contentType;
  return { method: method as CallMethod, url: u.toString(), host: u.hostname.toLowerCase(), path: u.pathname, headers, body, contentType };
}

/**
 * safeFetch 에 넘길 허용 목록 — 호스트마다 443 을 박는다. 같은 호스트의 다른 포트로 리디렉트되면(같은 호스트라 자격 헤더를 떼지 않는다) 허용 목록에서 걸린다
 *  (net/ssrf.urlHostAllowed — 칸에 포트가 있으면 그 포트만).
 */
export const credentialAllowlist = (hosts: readonly string[]): string[] => hosts.map((h) => `${h}:443`);

/** 글로 돌려줄 응답인가 — 글 · JSON · XML · form · 자바스크립트 · GraphQL 이거나 종류가 없을 때. 나머지(이미지 · PDF · 압축)는 글로 바꾸면 깨진다. */
export const isTextContentType = (ct: string | undefined): boolean =>
  !ct || /^\s*(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|graphql|x-ndjson)|[^;]*\+(json|xml))/i.test(ct);

/** 받은 응답에서 금고 값을 가린다 — 서비스가 받은 자격을 그대로 돌려주는 경우(오류 글 · 디버그 응답). 짧은 값(8자 미만)은 오탐이 많아 가리지 않는다. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8 && out.includes(s)) out = out.split(s).join("[REDACTED]");
  return out;
}

/** 오류 글 — 기록 · 상태에 남길 짧은 글(금고 값은 가린다 · 300자). */
export function shortCallError(e: unknown, secrets: readonly string[] = []): string {
  return scrubSecrets(String((e as { message?: unknown })?.message ?? e ?? "오류"), secrets).slice(0, 300);
}
