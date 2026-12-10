// 앱 자격 — 관리 도구 셋(org_app_credentials · org_app_credential_set · org_app_credential_remove)과 앱 서버가 부르는 app_credential_call.
//  판정은 apps/app-credential/plan.ts · 행은 store.ts · 부르기는 call.ts.
//
//  app_credential_call 을 앱 서버만 부르게 한 까닭(슬랙 다리 slack_bridge_call 과 같다): ① 브라우저 쪽 앱 코드가 서비스 자격으로 바깥을 부르지 않게
//   ② 앱 화면 다리(org_app_tool_call)는 인자를 호출 기록에 남긴다 — 보낸 본문이 기록에 남지 않게. MCP 에도 올리지 않는다(구성원 모두의 도구 목록에 보이지 않게).
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import type { LivelyUser } from "../context.js";
import { getApp } from "../org/store/apps.js";
import { serverDeclOf } from "../apps/app-server-config.js";
import {
  CALL_METHODS, CRED_HEADERS_MAX, CRED_HOSTS_MAX, CRED_ID_RE, credentialCallPlan, normalizeCredentialInput, shortCallError,
  type AppCredentialRow, type CallInput, type SecretRef,
} from "../apps/app-credential/plan.js";
import * as store from "../apps/app-credential/store.js";
import { callWithCredential, readCredentialSecret } from "../apps/app-credential/call.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";

/** 사람이 보는 자격 한 줄 — 금고 값은 없다(금고 칸 참조만). */
const viewOf = (r: AppCredentialRow): Record<string, unknown> => ({
  id: r.id, app_id: r.app_id, enabled: r.enabled, hosts: r.hosts,
  headers: r.headers.map((h) => ({ name: h.name, prefix: h.prefix, secret_ref: h.secret_ref })),
  note: r.note, created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by,
});
const refLabel = (ref: SecretRef): string => `${ref.owner === "gateway" ? "" : ref.owner + " · "}${ref.kind}${ref.scope_key ? ":" + ref.scope_key : ""}`;

const SETUP = [
  "1) 바깥 서비스에서 자격을 발급한다(예: 채널톡 ▸ 설정 ▸ API 인증 및 관리 ▸ Access Key · Access Secret, 노션 ▸ 통합 ▸ 내부 통합 토큰).",
  "2) 금고에 넣기 — org_credential_set { kind: \"channeltalk_key\", scope_key: \"<이름>\", secret: \"…\" } (헤더마다 칸 하나).",
  "3) 자격 만들기 — org_app_credential_set { id, app_id, hosts: [\"api.channel.io\"], headers: [{ name: \"x-access-key\", secret_ref: \"channeltalk_key:<이름>\" }, { name: \"x-access-secret\", secret_ref: \"channeltalk_secret:<이름>\" }] }. Bearer 토큰이면 { name: \"Authorization\", secret_ref, prefix: \"Bearer \" }.",
  "4) 앱은 permissions.tools 에 app_credential_call 을 선언하고(쓰는 사람은 앱에 동의), 서버 코드에서 POST /api/ui/app-credential/call { credential, method, url, query?, headers?, json? } 으로 부른다.",
];

// ── 관리 ────────────────────────────────────────────────────────────────────────────────
const refSchema = z.union([
  z.string().max(200),
  z.object({ owner: z.string().max(140).optional(), kind: z.string().max(40), scope_key: z.string().max(120).optional() }),
]);
const credSetInput = {
  id: z.string().max(40).describe("자격 id(소문자 · 숫자 · - · 예 channeltalk). 앱이 부를 때 credential 로 쓴다. 있으면 고친다 — 생략한 칸은 그대로"),
  app_id: z.string().max(32).optional().describe("이 자격을 쓸 앱(설치된 앱 id). 그 앱의 서버만 부를 수 있다. 새로 만들 때 필수"),
  hosts: z.array(z.string().max(253)).max(CRED_HOSTS_MAX).optional().describe(
    `부를 호스트(https · 기본 포트만) — "api.channel.io" 는 그 호스트만, ".notion.com" 은 notion.com 과 그 아래. IP · localhost · 별표는 받지 않는다. ${CRED_HOSTS_MAX}개까지. 새로 만들 때 필수`),
  headers: z.array(z.object({
    name: z.string().max(64).describe("헤더 이름(예 Authorization · x-access-key)"),
    secret_ref: refSchema.describe("값이 든 금고 칸 — \"kind:scope_key\" 또는 { kind, scope_key?, owner? }. owner 는 조직 금고(gateway, 기본) 또는 고치는 본인(member:<본인>)만"),
    prefix: z.string().max(32).optional().describe("값 앞에 붙일 글(예 \"Bearer \"). 기본 없음"),
  })).max(CRED_HEADERS_MAX).optional().describe(`게이트웨이가 실을 자격 헤더(${CRED_HEADERS_MAX}개까지) — 값은 금고에서 읽어 «prefix + 값» 으로 싣는다. 앱은 이 헤더를 보지도 바꾸지도 못한다. 새로 만들 때 필수`),
  enabled: z.boolean().optional().describe("켜기(기본 true). 끄면 앱의 호출이 409"),
  note: z.string().max(500).nullable().optional().describe("메모"),
};
type CredSetInput = z.infer<z.ZodObject<typeof credSetInput>>;
const pickSet = (b: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(credSetInput)) if (b[k] !== undefined) out[k] = b[k];
  return out;
};

const orgAppCredentials: Capability = {
  name: "org_app_credentials",
  title: "앱 자격 목록",
  description:
    "앱 자격 — 관리자가 금고 칸을 한 앱의 서버에 빌려준 것(그 앱이 정한 호스트로만 부른다). 자격마다 앱 · 호스트 · 실을 헤더(금고 칸 참조)와 최근 호출 기록(메서드 · 호스트 · 경로 · 상태)을 준다. " +
    "app_id 를 주면 그 앱의 것만. setup = 만드는 순서. 금고 값은 주지 않는다.",
  scope: "admin",
  input: { app_id: z.string().max(32).optional().describe("이 앱의 자격만") },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/app-credentials"], parse: (req) => ({ app_id: typeof req.query?.app_id === "string" ? req.query.app_id : undefined }) }] },
  handler: async (input: { app_id?: unknown }) => {
    const appId = typeof input.app_id === "string" && input.app_id.trim() ? input.app_id.trim() : undefined;
    const rows = await store.listAppCredentials(appId ? { appId } : {});
    const credentials = await Promise.all(rows.map(async (r) => ({ ...viewOf(r), recent_calls: await store.recentCredentialCalls(r.id, 5) })));
    return { credentials, count: credentials.length, setup: SETUP, methods: [...CALL_METHODS] };
  },
};

const orgAppCredentialSet: Capability = {
  name: "org_app_credential_set",
  title: "앱 자격 만들기 · 고치기",
  description:
    "앱 자격을 만들거나 고친다(admin) — 금고 칸을 한 앱의 서버에 빌려준다. 그 앱의 서버는 app_credential_call 로 hosts 안의 https 주소를 부르고, 게이트웨이가 headers 의 금고 값을 실어 보낸다. " +
    "앱은 값을 보지 못한다(응답에 값이 돌아와도 가린다). 무엇을 부를 수 있나(메서드 · 경로)는 가리지 않는다 — 경계는 그 서비스에서 발급한 자격의 권한과 hosts 다. " +
    "⚠ 조직 금고의 어떤 칸이든 묶을 수 있고 그 값은 hosts 로 나간다 — 그 서비스에서 발급한 자격만 묶는다. 앞 점 칸(.x.com)에 공용 접미사(github.io · co.kr · amazonaws.com …)와 그 아래 칸은 받지 않는다(정확한 호스트로 적는다). " +
    "토큰 값은 받지 않는다 — secret_ref 는 org_credential_set 으로 먼저 넣은 금고 칸을 가리킨다. 응답의 warnings 는 저장은 됐지만 그대로면 동작하지 않을 것들이다.",
  scope: "admin",
  input: credSetInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/app-credential"], parse: (req) => pickSet((req.body ?? {}) as Record<string, unknown>) }] },
  handler: async (input: CredSetInput, user: LivelyUser) => {
    const raw = input as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
    if (!CRED_ID_RE.test(id)) throw new HttpError(400, "id 는 소문자 · 숫자 · - 1~40자입니다(소문자 · 숫자로 시작 — 예 channeltalk)");
    const prev = await store.getAppCredential(id);
    const c = normalizeCredentialInput(raw, prev, user.userId);
    const warnings: string[] = [];
    const app = await getApp(c.app_id);
    if (!app) throw new HttpError(400, `앱 없음: ${c.app_id} — 설치된 앱 id 를 적으세요(org_apps)`);
    if (app.status !== "active" || !app.enabled) warnings.push(`앱 '${c.app_id}' 이 꺼져 있습니다`);
    if (!serverDeclOf(app.manifest)) warnings.push(`앱 '${c.app_id}' 은 서버(web.server)를 선언하지 않았습니다 — app_credential_call 은 앱 서버만 부른다`);
    const tools = (app.manifest as { permissions?: { tools?: unknown } } | null)?.permissions?.tools;
    if (!Array.isArray(tools) || !tools.some((t) => t === "app_credential_call" || t === "*")) {
      warnings.push(`앱 '${c.app_id}' 이 permissions.tools 에 app_credential_call 을 선언하지 않았습니다 — 선언하고 구성원이 동의해야 앱이 부를 수 있습니다`);
    }
    if (c.enabled) {
      for (const h of c.headers) {
        let v: string | null;
        try { v = await readCredentialSecret(h.secret_ref); } catch (e) { throw new HttpError(500, `금고 칸(${refLabel(h.secret_ref)})을 읽지 못했습니다: ${shortCallError(e)}`); }
        if (!v) throw new HttpError(400, `${h.name} — 금고 칸(${refLabel(h.secret_ref)})에 값이 없습니다. org_credential_set { kind: "${h.secret_ref.kind}", scope_key: "${h.secret_ref.scope_key}", secret } 으로 먼저 넣으세요`);
      }
    }
    const saved = await store.upsertAppCredential(c, user.userId);
    logger.info({ credential: saved.id, app: saved.app_id, hosts: saved.hosts, by: user.userId }, "[app-credential] 저장");
    return { credential: viewOf(saved), created: !prev, warnings };
  },
};

const orgAppCredentialRemove: Capability = {
  name: "org_app_credential_remove",
  title: "앱 자격 지우기",
  description: "앱 자격을 지운다(admin) — 그 앱은 더 부르지 못한다. 금고 칸은 그대로 둔다(org_credential_delete 로 따로 지운다). 호출 기록은 보존 기간(30일)까지 남는다.",
  scope: "admin",
  input: { id: z.string().max(40).describe("지울 자격 id") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/app-credential/remove"], parse: (req) => ({ id: (req.body ?? {}).id }) }] },
  handler: async (input: { id?: unknown }) => {
    const id = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
    if (!CRED_ID_RE.test(id)) throw new HttpError(400, "id 는 자격 id 입니다");
    if (!(await store.removeAppCredential(id))) throw new HttpError(404, `자격 없음: ${id}`);
    return { removed: true, id };
  },
};

// ── 앱 서버의 호출 ─────────────────────────────────────────────────────────────────────────
export const CREDENTIAL_CALLS_PER_MIN = 300;
const callWindow = new Map<string, number[]>();
/**
 * 분당 상한 — 열쇠는 «워크스페이스 · 자격 id»(매니지드는 한 프로세스가 워크스페이스 여럿을 돌린다 · 자격 id 는 워크스페이스마다 같을 수 있다).
 *  기억이 커지면 1분 지난 열쇠만 치운다(남의 셈을 지우지 않게).
 */
function takeCall(credId: string, now: number): boolean {
  const key = `${currentTenant()?.id ?? ""}|${credId}`;
  const arr = (callWindow.get(key) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= CREDENTIAL_CALLS_PER_MIN) { callWindow.set(key, arr); return false; }
  arr.push(now);
  callWindow.set(key, arr);
  if (callWindow.size > 5000) for (const [k, ts] of callWindow) if (!ts.some((t) => now - t < 60_000)) callWindow.delete(k);
  return true;
}

const credCallInput = {
  credential: z.string().max(40).describe("자격 id — 관리자가 이 앱에 만들어 준 것(org_app_credentials)"),
  method: z.string().max(10).optional().describe(`HTTP 메서드(${CALL_METHODS.join(" · ")} — 기본 GET)`),
  url: z.string().max(4096).describe("부를 https 주소(자격의 hosts 안 · 기본 포트) — 예 https://api.channel.io/open/v5/user-chats"),
  query: z.record(z.unknown()).optional().describe("주소에 붙일 쿼리 { 이름: 값 | 값 배열 }"),
  headers: z.record(z.string()).optional().describe("더 실을 헤더(예 Notion-Version). 자격 헤더 · host · cookie · 연결 헤더는 못 싣는다"),
  json: z.unknown().optional().describe("JSON 본문(Content-Type: application/json) — json · form · body 중 하나"),
  form: z.record(z.unknown()).optional().describe("form 본문(application/x-www-form-urlencoded)"),
  body: z.string().optional().describe("글 본문(Content-Type 은 headers 로)"),
};

const appCredentialCall: Capability = {
  name: "app_credential_call",
  title: "앱 자격으로 바깥 API 부르기(앱 서버)",
  description:
    "앱 서버가 관리자가 이 앱에 빌려준 자격(org_app_credential_set)으로 바깥 API 를 부른다 — 게이트웨이가 금고 값을 자격 헤더로 싣고, 값은 앱에 가지 않는다. 그 자격의 앱(app_id)인 앱 서버만 부를 수 있다" +
    "(앱이 permissions.tools 에 app_credential_call 을 선언하고 · 부르는 사람이 동의했어야 한다 — 앱 작업 안에서는 작업 돌기 신원 그대로). " +
    "주소는 자격의 hosts 안의 https(기본 포트)만 — 리디렉트도 hosts 안만 따라가고, 다른 호스트로 가면 자격 헤더를 뗀다. 사설 IP · 게이트웨이 자신은 막는다. " +
    `자격마다 분당 ${CREDENTIAL_CALLS_PER_MIN}회 · 본문 1MB · 응답 2MB(넘으면 truncated:true) · 20초(느리게 흘러오는 응답은 25초까지). ` +
    "답: { ok, status, headers, body, truncated, binary } — body 는 JSON 응답이면 객체, 글이면 글, 글이 아닌 응답(이미지 · PDF · 압축)은 null 에 binary:true. " +
    "받은 쪽의 실패(4xx · 5xx)는 던지지 않고 ok:false · status 로 돌려준다 — ok 를 꼭 확인한다. " +
    "응답에 금고 값이 그대로 돌아오면 [REDACTED] 로 가린다. 호출마다 메서드 · 호스트 · 경로(쿼리 없음) · 상태를 기록한다(본문은 남기지 않는다).",
  scope: null,
  input: credCallInput,
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/app-credential/call"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      return { credential: b.credential, method: b.method, url: b.url, query: b.query, headers: b.headers, json: b.json, form: b.form, body: b.body };
    } }],
  },
  handler: async (input: CallInput, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (!user.appId || user.appServer !== true) {
      throw new HttpError(403, "app_credential_call 은 앱 서버만 부릅니다 — 자격을 받은 앱의 서버 코드가 앱 서버 토큰 + 사람(또는 작업) 신원으로 부르세요");
    }
    const id = typeof input.credential === "string" ? input.credential.trim().toLowerCase() : "";
    const cred = CRED_ID_RE.test(id) ? await store.getAppCredential(id) : null;
    //  남의 앱의 자격은 «없음» 과 같다(있는지도 말하지 않는다).
    if (!cred || cred.app_id !== user.appId) throw new HttpError(404, `자격 없음: ${id || "(빈 값)"}`);
    if (!cred.enabled) throw new HttpError(409, `자격 '${cred.id}' 이 꺼져 있습니다`);
    const plan = credentialCallPlan(input, cred);
    if (!takeCall(cred.id, Date.now())) {
      logger.warn({ credential: cred.id, app: cred.app_id, member: user.userId }, "[app-credential] 분당 상한에 걸렸다");
      throw new HttpError(429, `자격 '${cred.id}' 의 호출이 분당 ${CREDENTIAL_CALLS_PER_MIN}회를 넘었습니다 — 잠시 뒤 다시 하세요`);
    }
    const rec = { credential_id: cred.id, app_id: cred.app_id, member: user.userId, job_id: user.appJobId ?? null, method: plan.method, host: plan.host, path: plan.path };
    let out;
    try {
      out = await callWithCredential(cred, plan);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 502;
      await store.logCredentialCall({ ...rec, status: null, ok: false, error: shortCallError(e), ms: null })
        .catch((x) => logger.warn({ credential: cred.id, err: shortCallError(x) }, "[app-credential] 호출 기록 실패(비치명)"));
      if (e instanceof HttpError) throw e;
      throw new HttpError(status, shortCallError(e));
    }
    const { result, ms } = out;
    await store.logCredentialCall({ ...rec, status: result.status, ok: result.ok, error: result.ok ? null : `HTTP ${result.status}`, ms })
      .catch((x) => logger.warn({ credential: cred.id, err: shortCallError(x) }, "[app-credential] 호출 기록 실패(비치명)"));
    return result;
  },
};

export const appCredentialCapabilities: Capability[] = [orgAppCredentials, orgAppCredentialSet, orgAppCredentialRemove, appCredentialCall];
