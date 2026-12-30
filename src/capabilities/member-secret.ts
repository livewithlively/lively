// per-user 백엔드 자격 vault 표면(P1, #746) — 능동 커넥터 툴이 쓰는 자격의 등록/조회/삭제.
//  me/*(본인, scope=null 인증만) + org/*(게이트웨이 통합 자격, admin). git 자격(delivery.ts me_git_credential_*)의 일반화판.
//  시크릿은 절대 응답으로 나가지 않는다(has_secret 플래그·meta 만). 해소·복호는 커넥터 툴이 member-secret-store 로 직접.
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { secretsEnabled } from "../org/credentials/secret-box.js";
import {
  GATEWAY_OWNER, memberOwner, listMemberSecretsPublic, listSecretsByKindPublic,
  setMemberSecret, deleteMemberSecret, getMemberSecret, getMemberSecretPublic, type MemberSecretPublic,
} from "../org/credentials/member-secret-store.js";
import { selfCredentialTargetVerdict, isReservedKind, RESERVED_KIND_MESSAGE } from "../org/credentials/member-secret-rules.js";
import { verifyCredential, verifierExists } from "../org/credentials/credential-verify.js";
import { TOKEN_CHECK_KEY, firstCheck, isCheckedToken, tokenCheckOf, withoutTokenCheck } from "../org/credentials/token-check.js";
import { recheckToken } from "../org/credentials/token-recheck.js";
import { CODEX_AUTH_KIND, CREDENTIAL_SECRET_MAX, parseCodexAuth } from "../org/credentials/codex-auth.js";
import { lastAuthFailureFor } from "../node/auth-failure-response.js"; // #1675 ③ 자격 건강 상태
import { ensureHttpToolPresetGroup } from "../org/delivery/http-tool-preset-apply.js";
import { GITLAB_HOST } from "../org/credentials/oauth-proxy-auth.js";
import { logger } from "../log.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { isConnectAccount } from "../org/credentials/connect-account.js";

// 알려진 kind — 표면 문서/검증용(스토어는 형식만 검증하므로 신규 커넥터가 kind 를 늘려도 되지만, 오타 방지 힌트).
const KNOWN_KINDS = [
  "gitlab_pat", "github_pat", "slack_user_token", "google_oauth_refresh", "clickup_token",
  "notion_token", "aws_role_arn", "prometheus_bearer", "figma_token", "zotero_token", "claude_setup_token", CODEX_AUTH_KIND,
  "anthropic_api_key",   // #4488 워크스페이스 LLM 키(owner=gateway · org_credential_set) — 앱 AI 실행의 기본 실행 계정 · LLM 프록시
  "openrouter_api_key",  // #6183 자동 소환 v2 결정모델(reader=decision)의 워크스페이스 키(owner=gateway)
  "openrouter_management_key", // #6183 결정모델 예산 — OpenRouter 잔액(GET /v1/credits)만 읽는 관리 키(owner=gateway · v6/recall-v2-budget.ts)
];
const KIND_DESC = `자격 종류(예: ${KNOWN_KINDS.join(", ")} — 신규 커넥터가 확장 가능)`;

/** Zotero 키의 주인(userID·username) — 키 원문은 돌려받아도 버린다. 실패는 null(저장은 그대로 성공이다). */
async function zoteroKeyOwner(key: string): Promise<{ user_id: string; username: string } | null> {
  const res = await fetch("https://api.zotero.org/keys/current", {
    headers: { "Zotero-API-Key": key, "Zotero-API-Version": "3" }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const b = (await res.json().catch(() => null)) as { userID?: unknown; username?: unknown } | null;
  return b?.userID != null ? { user_id: String(b.userID), username: typeof b.username === "string" ? b.username : "" } : null;
}

function s(v: unknown, max = 4096): string {
  if (v === undefined || v === null) return "";
  const t = String(v);
  if (t.length > max) throw new HttpError(400, `값이 ${max}자를 초과합니다`);
  return t;
}
/**
 * 저장할 시크릿 검사(#4012 T2) — 없으면 null(=기존 유지). **자르지 않고 거절한다.**
 *  · 상한은 CREDENTIAL_SECRET_MAX(16KB) — 다른 입력칸의 4096 자보다 넓다. codex 로그인 파일(auth.json)은
 *    JWT 두 개가 들어가 4KB 를 넘을 수 있어, 종전 상한에서는 등록 자체가 막혔다.
 *  · codex 자격은 **형식을 본다** — 다른 파일·잘린 JSON 을 저장해 두면 한참 뒤 판이 조용히 인증 실패로 멈춘다.
 */
export function validateMemberSecret(kind: string, secret: unknown): string | null {
  if (secret === undefined || secret === null) return null;
  const v = String(secret);
  if (v.length > CREDENTIAL_SECRET_MAX) throw new HttpError(400, `시크릿이 ${CREDENTIAL_SECRET_MAX}자를 초과합니다`);
  if (kind.trim().toLowerCase() === CODEX_AUTH_KIND && v.trim() && !parseCodexAuth(v)) {
    throw new HttpError(400,
      "Codex 로그인 파일(auth.json)의 내용이 아닙니다. codex login을 실행한 뒤 ~/.codex/auth.json의 내용을 모두 붙여 넣어 주세요. ChatGPT 로그인이면 tokens, API 키 방식이면 OPENAI_API_KEY가 들어 있어야 합니다.");
  }
  return v;
}

/**
 * 예약 kind(#5999 — DB 소스 비밀번호 등)는 이 파일의 어느 도구로도 다루지 못한다 — 전용 길만 닿는다(member-secret-rules.ts RESERVED_KINDS).
 *  저장소(member-secret-store.ts)가 같은 것을 다시 막지만, 거기서는 500 으로 나간다. 여기서 400 과 갈 곳을 말한다.
 */
function assertNotReservedKind(kind: unknown): void {
  if (isReservedKind(kind)) throw new HttpError(400, RESERVED_KIND_MESSAGE);
}

function metaOf(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "meta 는 객체여야 합니다");
  return v as Record<string, unknown>;
}

/** AI 로그인을 바꾸거나 지웠으면 그 계정에 적힌 막힘을 지운다(#6830). 자격은 이미 저장했거나 지웠다 — 이것이 안 돼도 그 일은 끝난 것이다. */
const aiLoginChanged = async (memberId: string, kind: unknown, scopeKey: unknown): Promise<void> => {
  await import("../ai-accounts/live.js").then((m) => m.storedLoginChanged(memberId, kind, scopeKey)).catch((e) => logger.warn({ memberId, err: (e as Error)?.message }, "바뀐 AI 로그인의 막힘을 지우지 못했다"));
};

/**
 * 본인 금고에 자격을 넣는 **유일한 길** — me_credential_set 과 세션 요청의 안전 입력칸(session_ask_submit — asks/kinds/secret.ts)이 같이 부른다.
 *  두 입구가 따로 저장하면 값 검사·암호화 키 확인·저장 뒤 부작용(Zotero 도구 묶음) 중 하나가 한쪽에서 빠진다.
 *  owner 는 인자로 받지 않는다 — 언제나 memberId 본인 칸이다(남의 칸에 넣는 건 관리자 org_credential_set 의 일). 에이전트의 칸은 책임자가 화면에서
 *   넣는다(agent-accounts — 누가 넣었는지는 actor 로 남긴다).
 *  meta 는 교체다(병합 아님). 값만 바꾸려는 호출자는 기존 meta·label 을 읽어 넘긴다.
 */
export async function saveOwnCredential(
  memberId: string,
  i: { kind: unknown; scope_key?: unknown; secret?: unknown; meta: Record<string, unknown>; label: string | null },
  actor: string = memberId,
): Promise<{ credential: MemberSecretPublic }> {
  const v = selfCredentialTargetVerdict(i.kind, i.scope_key);
  if (!v.ok) {
    if (v.reason === "no-kind") throw new HttpError(400, "kind 는 필수입니다");
    if (v.reason === "reserved") throw new HttpError(400, RESERVED_KIND_MESSAGE);
    // ⚠ aws_role_arn 은 멤버 개인 등록 금지(관리자 org_credential 전용) — 게이트웨이 공용 신원이 가정할 role 을
    //  멤버가 지정하면 confused-deputy/권한상승. AWS 단기자격은 me_aws_credentials 로 발급받는다(role 은 org 만).
    if (v.reason === "admin-only") {
      throw new HttpError(403, `${String(i.kind).trim().toLowerCase()}은(는) 개인 인증 정보로 등록할 수 없습니다. 관리자가 [공용 로그인]에 등록해야 합니다. AWS 임시 인증 정보는 AI에게 발급을 요청해 주세요.`);
    }
    throw new HttpError(400, v.reason === "bad-kind"
      ? "자격 kind 형식 오류(소문자·숫자·_ 1~40자)"
      : "자격 scope_key 형식 오류(영숫자·._:- 120자 이내)");
  }
  //  ⚠ 형식·길이 검사가 **암호화 키 확인보다 먼저**다 — 틀린 값은 어떤 배포에서든 틀린 값이다.
  const secret = validateMemberSecret(v.kind, i.secret);
  if (isConnectAccount(v.kind)) await optionalAppGate.assertConnect();
  if (secret !== null && secret.trim() && !secretsEnabled()) {
    throw new HttpError(400, "라이블리 서버에 암호화 키(CONNECTOR_SECRET_KEY)가 설정되지 않아 인증 정보를 저장할 수 없습니다. 관리자에게 서버 설정을 요청해 주세요.");
  }
  const owner = memberOwner(memberId);
  //  (#6921) 앱 토큰은 **저장하기 전에** 그 앱에 물어 결과를 함께 적는다 — 저장한 뒤에 적으면 그 사이의 연결 상태가 «연결됨» 이고,
  //   가져오기 창은 그 한순간을 보고 다음 앱으로 넘어간다. 거절돼도 저장은 한다(#1881 F9). 값 없이 이름표만 고치면 앞의 결과를 잇는다.
  const meta = withoutTokenCheck(i.meta);
  if (isCheckedToken(v.kind, meta)) {
    const check = secret?.trim() ? firstCheck(await verifyCredential(v.kind, secret.trim(), v.scope_key), new Date())
      : tokenCheckOf((await getMemberSecretPublic(owner, v.kind, v.scope_key))?.meta);
    // 상류가 응답하는 사이 가져오기를 껐을 수 있다. 이전 열쇠는 그대로 둔다.
    await optionalAppGate.assertConnect();
    if (check) meta[TOKEN_CHECK_KEY] = check;
  }
  const cred = await setMemberSecret(owner, v.kind, v.scope_key, { secret, meta, label: i.label }, actor);
  if (secret) await aiLoginChanged(memberId, v.kind, v.scope_key);
  //  키를 저장한 순간 그 키를 쓰는 AI 도구가 있게 한다 — Zotero 는 원격 MCP 가 없어 이 REST 묶음이 «내 계정으로 직접 사용»의 전부다.
  //   없으면 키 칸은 수집에만 쓰이는 반쪽 표면이 된다(피그마 #1881 이 한 번 겪은 «토큰 칸은 있는데 도구 0개»).
  //   Outlook 이 연결 직후 묶음을 심는 것(#4211)과 같은 함수 — 관리자가 꺼 둔 도구는 되살리지 않는다. best-effort.
  if (v.kind === "github_pat" && secret && (!v.scope_key || v.scope_key.toLowerCase() === "github.com")) {
    try { await ensureHttpToolPresetGroup("github", { actor, source: "github-token" }); }
    catch { logger.warn("깃허브 개인 토큰 저장 후 도구 준비 실패"); }
  }
  //  (#6921) 피그마 · 깃랩 · 클릭업도 같다 — 도구 묶음이나 허용 주소가 빠진 워크스페이스에서는 토큰을 넣어도 AI 가 쓸 도구가 없었다.
  //   깃랩 묶음은 gitlab.com 고정이라 회사 깃랩(다른 호스트)의 토큰에는 심지 않는다.
  const group = v.kind === "figma_token" ? "figma" : v.kind === "clickup_token" ? "clickup"
    : v.kind === "gitlab_pat" && (!v.scope_key || v.scope_key.toLowerCase() === GITLAB_HOST) ? "gitlab" : null;
  if (group && secret) {
    try { await ensureHttpToolPresetGroup(group, { actor, source: `${group}-token` }); }
    catch (e) { logger.warn({ err: (e as Error)?.message, group }, "개인 토큰 저장 후 도구 준비 실패 — org_http_tool_preset_apply 로 다시 심을 수 있다"); }
  }
  if (v.kind === "zotero_token" && secret) {
    try { await ensureHttpToolPresetGroup("zotero", { actor, source: "zotero-key" }); }
    catch (e) { logger.warn({ err: (e as Error)?.message }, "Zotero 도구 묶음 준비 실패(무시) — org_http_tool_preset_apply {key:'zotero'} 로 다시 심을 수 있다"); }
    //  Zotero 도구는 개인 라이브러리를 userID 로 부른다(users/<id>/…). 그 id 를 아는 길은 `/keys/current` 뿐인데 그 응답엔
    //   키 원문이 실려 도구로 낼 수 없다 — 그래서 저장하는 이 자리에서 한 번 물어 비밀 아닌 meta 에 id·이름만 남긴다.
    const who = await optionalAppGate.connectOn() ? await zoteroKeyOwner(secret).catch(() => null) : null;
    if (who) {
      const again = await setMemberSecret(owner, v.kind, v.scope_key,
        { secret, meta: { ...meta, user_id: who.user_id, username: who.username }, label: i.label }, actor);
      return { credential: again };
    }
  }
  return { credential: cred };
}

const SET_INPUT = {
  kind: z.string().describe(KIND_DESC),
  scope_key: z.string().optional().describe("같은 kind 다중 대상 구분(예 gitlab host). 단일이면 생략"),
  secret: z.string().optional().describe("시크릿 값(토큰·refresh token 등). 생략 시 기존 유지 — meta/label 만 갱신"),
  meta: z.record(z.any()).optional().describe("비밀 아닌 부속정보(oauth client_id·aws account/region 등). ⚠ 평문 저장·admin 열람가능 — 토큰/시크릿은 절대 meta 에 넣지 말고 secret 에 넣을 것(secret 만 암호화·비노출)"),
  label: z.string().optional(),
};
const DEL_INPUT = { kind: z.string().describe(KIND_DESC), scope_key: z.string().optional() };

// ── me/* — 본인 자격(인증만) ──
const meCredentials: Capability = {
  name: "me_credentials", title: "내 백엔드 자격 목록",
  description: "현재 로그인/토큰 구성원의 등록된 백엔드 자격(kind·scope_key·meta·존재 플래그) 목록. 시크릿 값은 절대 반환하지 않는다. 커넥터 툴(gitlab·slack·aws…)이 write·raw 접근 시 이 자격을 쓴다.",
  scope: null, input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/me/credentials"], parse: () => ({}) }] },
  handler: async (_input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    // #1675 ③ — 헤드리스 자격이 **지금 살아 있나**. last_used_at 만으로는 성공/실패가 구분되지 않아,
    //  토큰이 폐기돼도 화면은 멀쩡해 보였다(사고 때 사람이 그걸 알 방법이 알림 하나뿐이었다).
    const authFailure = await lastAuthFailureFor(user.userId).catch(() => null);
    const credentials = await listMemberSecretsPublic(memberOwner(user.userId));
    const off = credentials.some(c => isConnectAccount(c.kind)) && !await optionalAppGate.connectOn();
    return {
      credentials: off ? credentials.map(c => isConnectAccount(c.kind) ? { ...c, off: true } : c) : credentials,
      encryption_ready: secretsEnabled(),
      headless_auth_failure: authFailure,
    };
  },
};
const meCredentialSet: Capability = {
  name: "me_credential_set", title: "내 백엔드 자격 등록",
  description: "본인 백엔드 자격을 등록/갱신한다(secret 봉투 암호화 저장). secret 생략 시 meta/label 만 갱신. 이 자격은 나의 세션 툴 호출에만 쓰이고 타 구성원에게 노출되지 않는다.",
  scope: null, input: SET_INPUT,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/credential"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = (input ?? {}) as Record<string, unknown>;
    return saveOwnCredential(user.userId, {
      kind: s(i.kind), scope_key: i.scope_key, secret: i.secret, meta: metaOf(i.meta), label: s(i.label, 200) || null,
    });
  },
};
// #1881 F9 — 붙여넣은 토큰이 **실제로 되는지** 저장 직후 한 번 물어본다.
//  왜: 토큰은 형식 검사도 없이 저장되고, 오타·만료·허용범위 누락은 한참 뒤 수집이 조용히 실패할 때야 드러난다.
//  상류는 대개 무엇이 잘못됐는지 정확히 말해 주므로(피그마는 빠진 스코프 이름을 본문에 적어 준다),
//  그 문장을 사람 말로 옮겨 그 자리에서 보여주면 사용자가 혼자 고친다.
const meCredentialVerify: Capability = {
  name: "me_credential_verify", title: "내 자격 연결 확인",
  description:
    "저장해 둔 내 자격으로 상류에 **읽기 전용 호출을 한 번** 해서 실제로 통하는지 확인한다(부작용 없음). " +
    "성공하면 연결된 계정을, 실패하면 무엇을 어떻게 고쳐야 하는지 사람 말로 돌려준다(예: 빠진 허용범위 이름). " +
    "token=rejected 면 그 앱이 토큰을 받지 않은 것이라 새 토큰을 넣어야 하고, 연결 상태도 연결로 세지 않는다. ok=null 이면 확인하지 못한 것이다(네트워크 · 요청 제한 · 확인 경로가 없는 종류) — 토큰이 틀렸다고 말하지 않는다.",
  scope: null,
  input: {
    kind: z.string().describe(KIND_DESC),
    scope_key: z.string().optional().describe("같은 종류를 여러 개 쓸 때의 구분값(예: GitLab 호스트). 기본은 빈 문자열."),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/credential/verify"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = (input ?? {}) as Record<string, unknown>;
    const kind = s(i.kind);
    if (!kind) throw new HttpError(400, "kind 는 필수입니다");
    assertNotReservedKind(kind);
    if (isConnectAccount(kind)) await optionalAppGate.assertConnect();
    if (!verifierExists(kind)) return { ok: null, supported: false, message: "이 종류는 자동 확인을 지원하지 않아요 — 저장은 정상입니다." };
    const cred = await getMemberSecret(memberOwner(user.userId), kind, s(i.scope_key) || "");
    if (!cred?.secret) return { ok: false, supported: true, message: "저장된 토큰이 없어요 — 먼저 토큰을 저장해 주세요." };
    const r = await recheckToken(cred);
    return { ...r, supported: true };
  },
};
const meCredentialDelete: Capability = {
  name: "me_credential_delete", title: "내 백엔드 자격 삭제",
  description: "본인 백엔드 자격을 삭제한다(kind·scope_key 지정).",
  scope: null, input: DEL_INPUT,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/credential/delete"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = (input ?? {}) as Record<string, unknown>;
    if (!s(i.kind)) throw new HttpError(400, "kind 는 필수입니다");
    assertNotReservedKind(i.kind);
    const deleted = await deleteMemberSecret(memberOwner(user.userId), i.kind, i.scope_key);
    if (deleted) await aiLoginChanged(user.userId, i.kind, i.scope_key);
    return { deleted };
  },
};

// ── org/* — 게이트웨이 통합 자격(admin). 비-PII read 의 폴백(온보딩 0)으로 쓰인다. ──
const orgCredentials: Capability = {
  name: "org_credentials", title: "게이트웨이 통합 자격 목록",
  description: "게이트웨이(조직 통합) 백엔드 자격 목록. 비-PII read 커넥터에서 구성원 개인 자격이 없을 때 폴백으로 쓰인다. kind 를 주면 그 kind 의 전체 owner(구성원 포함) 개관. 시크릿 값은 반환하지 않는다.",
  scope: "admin", input: { kind: z.string().optional().describe("주면 그 kind 의 전 owner 개관(관리)") },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/credentials"], parse: (req) => ({ kind: req.query?.kind }) }] },
  handler: async (input) => {
    const kind = s((input as Record<string, unknown> | undefined)?.kind, 40);
    assertNotReservedKind(kind);   // 빈 목록으로 답하면 «없다» 로 읽힌다 — 이 길로 보는 것이 아니라고 말한다
    if (kind) return { kind, credentials: await listSecretsByKindPublic(kind) };
    return { credentials: await listMemberSecretsPublic(GATEWAY_OWNER), encryption_ready: secretsEnabled() };
  },
};
const orgCredentialSet: Capability = {
  name: "org_credential_set", title: "게이트웨이 통합/구성원 자격 등록",
  description: "백엔드 자격을 등록한다(admin). member 생략 시 조직 통합(기본, 전원 폴백); member 지정 시 그 구성원 개인 오버라이드(owner=member). aws_role_arn 오버라이드는 여기(admin)로만 — 멤버 self-set 은 거부(confused-deputy 방지). 오버라이드 role 에 write 권한이 있으면 그 구성원은 write 가능(인가 경계=IAM role).",
  scope: "admin", input: { ...SET_INPUT, member: z.string().optional().describe("지정 시 그 구성원 개인 오버라이드로 저장(owner=member:<id>). 생략 시 조직 통합 기본") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/credential"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    const i = (input ?? {}) as Record<string, unknown>;
    if (!s(i.kind)) throw new HttpError(400, "kind 는 필수입니다");
    assertNotReservedKind(i.kind);
    const target = s(i.member); // 지정 시 구성원 오버라이드, 아니면 조직 통합
    if (target && isConnectAccount(i.kind)) await optionalAppGate.assertConnect();
    if (i.secret !== undefined && s(i.secret) && !secretsEnabled()) {
      throw new HttpError(400, "라이블리 서버에 암호화 키(CONNECTOR_SECRET_KEY)가 설정되지 않아 인증 정보를 저장할 수 없습니다. 관리자에게 서버 설정을 요청해 주세요.");
    }
    const owner = target ? memberOwner(target) : GATEWAY_OWNER;
    const cred = await setMemberSecret(
      owner, i.kind, i.scope_key,
      { secret: i.secret === undefined ? null : s(i.secret), meta: metaOf(i.meta), label: s(i.label, 200) || null },
      user.userId,
    );
    if (target && s(i.secret)) await aiLoginChanged(target, i.kind, i.scope_key);
    return { credential: cred, owner };
  },
};
const orgCredentialDelete: Capability = {
  name: "org_credential_delete", title: "게이트웨이 통합/구성원 자격 삭제",
  description: "자격을 삭제한다(admin). member 지정 시 그 구성원 오버라이드 삭제(owner=member), 생략 시 조직 통합.",
  scope: "admin", input: { ...DEL_INPUT, member: z.string().optional().describe("지정 시 그 구성원 오버라이드 삭제") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/credential/delete"], parse: (req) => req.body ?? {} }] },
  handler: async (input) => {
    const i = (input ?? {}) as Record<string, unknown>;
    if (!s(i.kind)) throw new HttpError(400, "kind 는 필수입니다");
    assertNotReservedKind(i.kind);
    const target = s(i.member), deleted = await deleteMemberSecret(target ? memberOwner(target) : GATEWAY_OWNER, i.kind, i.scope_key);
    if (target && deleted) await aiLoginChanged(target, i.kind, i.scope_key);
    return { deleted };
  },
};

export const memberSecretCapabilities: Capability[] = [
  meCredentials, meCredentialSet, meCredentialVerify, meCredentialDelete,
  orgCredentials, orgCredentialSet, orgCredentialDelete,
];
