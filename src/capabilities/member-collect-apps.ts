// 토글 하나로 켜지는 «모아 두기» 앱 표(#2247) — 피그마·ClickUp. 슬랙·노션·구글은 각자 파일(OAuth 동의·봇 등 앱 고유 흐름).
//  새 앱을 붙일 때: ① CONNECTOR_SPECS 에 token_source 필드 ② config.ts 에 해소 훅 ③ 여기 표 한 줄 ④ 웹 카드.
import { makeMemberTokenCollect } from "./member-collect.js";
import { FIGMA_TOKEN_KIND } from "../org/credentials/figma-token-source.js";
import { CLICKUP_TOKEN_KIND, ZOTERO_TOKEN_KIND } from "../org/credentials/plain-token-source.js";
import { permits } from "../auth/permissions.js";
import { GITHUB_TOKEN_KIND } from "../org/credentials/github-token-source.js";
import { parseRepoList } from "../connectors/github-repos.js";
import { GITLAB_TOKEN_KIND, pickGitlabSlot } from "../org/credentials/gitlab-token-source.js";
import { listMemberSecretsPublic, memberOwner, getMemberSecret } from "../org/credentials/member-secret-store.js";
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { LINEAR_APP_KIND } from "../org/credentials/linear-oauth.js";
import { startLinearAppConsent, completeLinearAppInstall, linearAppReady } from "../org/credentials/oauth-broker.js";
import { collectScopeOptions, scopeOptionsSupported } from "../org/collect-scope-options.js";
import { MICROSOFT_KIND } from "../org/credentials/microsoft-oauth.js";
import { startMicrosoftConsent, completeMicrosoftInstall, microsoftReady, microsoftAdminConsentLink, onMicrosoftInstalled } from "../org/credentials/oauth-broker.js";
import { ensureHttpToolPresetGroup } from "../org/delivery/http-tool-preset-apply.js";
import { managedMode } from "../org/tenancy/state.js";
import { completeFileAppInstall, fileAppReady, onFileAppInstalled, startFileAppConsent } from "../org/credentials/oauth-broker.js";
import { FILE_APP_LIST, FILE_APPS, type FileAppId } from "../org/credentials/file-app-oauth.js";

/** 토글이 만드는 인스턴스 키 — 관리탭에서 손으로 만든 것('_' 등)과 겹치지 않게 고정 이름. */
export const MEMBER_INSTANCE = "lively-member";

export const figmaCollectCapabilities = makeMemberTokenCollect({
  system: "figma", preset: "figma", instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: FIGMA_TOKEN_KIND, appLabel: "Figma",
  label: "Figma — 내 파일의 코멘트",
  note: "[Figma 자료 가져오기] 토글로 만들어진 가져오기 — 켠 사람의 Figma 토큰으로 고른 파일의 코멘트를 모읍니다(#2247). 토큰 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ Figma]에서 개인 액세스 토큰을 저장하세요",
  scopeKeys: ["file_keys", "team_ids"], requireScope: true,
  scopeHint: "모을 피그마 파일 링크(또는 팀 id)를 하나는 넣어 주세요 — 피그마엔 목록이 없어서 링크로 범위를 정합니다.",
  outcome: "고른 파일의 코멘트가 자료함에 들어오고, 코멘트 증류 업무가 함께 준비된다(처음이면 켜진 채로 — 이미 있으면 그대로).",
});

export const clickupCollectCapabilities = makeMemberTokenCollect({
  system: "clickup", preset: "clickup", instance: MEMBER_INSTANCE, credKind: CLICKUP_TOKEN_KIND, appLabel: "ClickUp",
  label: "ClickUp — 내 워크스페이스",
  note: "[ClickUp 자료 가져오기] 토글로 만들어진 가져오기 — 켠 사람의 ClickUp 토큰으로 워크스페이스의 작업·댓글을 가져옵니다(#2247). API Token 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ ClickUp]에서 API 토큰을 저장하세요",
  // ClickUp 은 구조 엔티티(스페이스·리스트·작업)라 자료함이 아니라 **프로젝트 탭의 미러**로 들어온다 — 문구가 그것을 말해야 한다.
  scopeKeys: ["include_list_ids", "exclude_list_ids"],
  outcome: "작업·댓글·시간기록이 프로젝트 탭의 미러로 들어온다(자료함이 아니다 — 구조 엔티티는 output_mode 로 못 바꾼다).",
});

//  Zotero — 수집기가 **사람마다 하나**다(perMember). 모으는 것이 그 사람의 라이브러리라, 워크스페이스에 하나만 두면
//   둘째 연구자가 켜는 순간 첫째의 수집이 멈춘다(불변식 ①의 «갈아끼우기»가 여기선 틀린 동작이다).
//   종류 옵션은 커넥터 기본값과 짝이다 — 주석·노트 on, 전문 색인·자동 태그 off(화면은 저장값이 없으면 이 기본값을 보인다).
export const zoteroCollectCapabilities = makeMemberTokenCollect({
  system: "zotero", preset: "zotero", instance: MEMBER_INSTANCE, perMember: true, credKind: ZOTERO_TOKEN_KIND, appLabel: "Zotero",
  label: "Zotero — 내 라이브러리",
  note: "[Zotero 자료 가져오기] 토글로 만들어진 가져오기 — 켠 사람의 Zotero API 키로 그 사람의 라이브러리(개인·그룹)에서 논문마다 서지·주석·노트를 모읍니다. 사람마다 하나씩 생깁니다. 키 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ Zotero]에서 API 키를 저장하세요",
  //  비면 전체 — 이 키가 읽을 수 있는 라이브러리 전부(키가 울타리다). 좁히기는 라이브러리·컬렉션으로.
  scopeKeys: ["libraries", "collections"],
  optionKeys: ["include_annotations", "include_notes", "include_fulltext", "include_auto_tags"],
  scopeHint: "비워 두면 이 키가 읽을 수 있는 라이브러리 전부(내 라이브러리 + 키에 열린 그룹)를 가져옵니다 — 좁히려면 users/<id>·groups/<id> 나 컬렉션 key 를 넣으세요.",
  outcome: "논문마다 서지·초록·주석(하이라이트·코멘트)·노트를 한 자료로 묶어 자료함에 넣고, 논문 증류 업무가 함께 준비된다(처음이면 켜진 채로 — 이미 있으면 그대로). 개인·그룹 라이브러리 자료 모두 워크스페이스 구성원이 함께 본다(조직의 자료 공개범위 정책이 있으면 그것을 따른다).",
});

export const githubCollectCapabilities = makeMemberTokenCollect({
  system: "github", preset: "github", instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: GITHUB_TOKEN_KIND, credAnyScope: true, appLabel: "GitHub",
  label: "GitHub — 내 저장소의 이슈·PR",
  note: "[GitHub 자료 가져오기] 토글로 만들어진 가져오기 — 켠 사람의 GitHub 연결로 고른 저장소의 이슈·PR 대화와 릴리스를 모읍니다(#2247). 토큰 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ GitHub]에서 계정을 연결하거나 토큰을 저장하세요",
  //  #2232 — requireScope 를 걷었다: 범위가 비면 커넥터가 «이 토큰이 보는 전부»를 열거한다(비공개 포함).
  //  고르기는 옵션이다 — 화면은 org_collect_scope_options 목록으로 좁히기를 «원하는 사람에게만» 보여 준다.
  scopeKeys: ["repos"],
  scopeError: (scope) => {
    const repos = String(scope.repos ?? "").trim();
    return repos && !parseRepoList(repos).length ? "저장소를 소유자/저장소 형식이나 깃허브 주소로 입력해 주세요." : null;
  },
  //  #2243 3차 — 사람이 정하는 «무엇을·언제부터». 범위(repos)와 달리 비어 있어도 켜진다(커넥터 기본값 = 전부 켬).
  optionKeys: ["include_prs", "include_releases", "backfill_since"],
  scopeHint: "비워 두면 이 연결이 볼 수 있는 저장소 전부를 가져옵니다 — 좁히려면 owner/repo 를 넣으세요.",
  //  #2232 — defaultScope(설치에 열린 저장소로 자동 채움)를 걷었다: «비면 전체»가 기본이 된 뒤로 이 자동 채움은
  //  오히려 범위를 몰래 좁히는 손이 된다(조직 설치의 선택이 개인 PAT 수집을 제한할 이유가 없다). 좁히기는 사람이 목록에서 한다.
  outcome: "이슈·PR 본문과 댓글, 릴리스 노트가 자료함에 들어오고, 이슈·PR 증류 업무가 함께 준비된다(처음이면 켜진 채로 — 이미 있으면 그대로).",
});

export const gitlabCollectCapabilities = makeMemberTokenCollect({
  system: "gitlab", preset: "gitlab", instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: GITLAB_TOKEN_KIND, credAnyScope: true, appLabel: "GitLab",
  label: "GitLab — 내 프로젝트의 이슈·MR",
  note: "[GitLab 자료 가져오기] 토글로 만들어진 가져오기 — 켠 사람의 개인 토큰(read_api)으로 고른 프로젝트의 이슈·MR 대화와 릴리스를 모읍니다(#2247). 토큰 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ GitLab]에서 개인 액세스 토큰(read_api)을 저장하세요 — 계정 로그인 토큰으로는 GitLab 이 자료 읽기를 막습니다",
  scopeKeys: ["projects"],   // #2232 — github 와 같은 결정: 비면 전체(membership=true 열거)
  optionKeys: ["include_mrs", "include_releases", "backfill_since"],
  scopeHint: "비워 두면 내 계정이 구성원인 프로젝트 전부를 가져옵니다 — 좁히려면 group/project 를 넣으세요(주소 그대로도 됩니다).",
  // 호스트는 그 사람 토큰의 scope_key(회사 GitLab)를 따른다 — 두 번 적게 하지 않는다.
  extraConfig: async (actor): Promise<Record<string, string>> => {
    const rows = await listMemberSecretsPublic(memberOwner(actor)).catch(() => []);
    const slot = pickGitlabSlot(rows, undefined);
    return { host: (slot?.scope_key || "gitlab.com").toLowerCase() };
  },
  outcome: "이슈·MR 본문과 노트, 릴리스 노트가 자료함에 들어오고, 코드 호스트 이슈 증류 업무가 함께 준비된다(처음이면 켜진 채로 — 이미 있으면 그대로).",
});

export const linearCollectCapabilities = makeMemberTokenCollect({
  system: "linear", preset: "linear", instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: LINEAR_APP_KIND, appLabel: "Linear",
  label: "Linear — 워크스페이스 이슈·문서",
  note: "[Linear 자료 가져오기] 토글로 만들어진 수집기 — 켠 사람의 라이블리 Linear 앱 연결로 이슈·댓글·문서를 모읍니다(#2247). 토큰 칸은 비워 두세요.",
  connectHint: "[가져오기 ▸ Linear ▸ 자료 가져오기]를 켜서 Linear 화면에서 [허용]하세요",
  scopeKeys: ["teams"],
  optionKeys: ["include_documents", "backfill_since"],
  outcome: "이슈·댓글·문서가 자료함에 들어오고, 이슈 대화 증류 업무가 함께 준비된다(처음이면 켜진 채로 — 이미 있으면 그대로). 자격이 없으면 needs_connect 와 함께 Linear 동의 URL 을 준다(토글이 곧 연결).",
  connectStart: async (actor) => { const c = await startLinearAppConsent(actor); return { authorization_url: c.authorizationUrl ?? "" }; },
  // 라이블리 Linear 앱(client id/secret)이 아직 없으면 화면이 «앱 등록 칸»을 먼저 보여 준다 — 그게 없으면 [허용] 화면조차 못 연다.
  extraState: async () => ({ app_ready: await linearAppReady() }),
});

// ── Outlook(#4211) — [Outlook 연결] 한 번이 곧 계정 연결(Microsoft 365 회사 계정 · outlook.com 개인 계정). ──
//  Linear 와 같은 모양(토글이 곧 연결 — 자격이 없으면 needs_connect + 동의 URL)이고, 다른 점은 하나: **회사 계정은 그 회사
//  관리자가 먼저 허용해야 한다**(Microsoft 관리형 기본 동의 정책이 Mail.Read·Calendars.Read 의 사용자 동의를 막는다).
//  그래서 상태에 «관리자에게 보낼 링크»를 늘 싣는다 — Microsoft 는 막힌 사람을 우리 콜백으로 돌려보내지 않는 일이 많아서,
//  오류를 기다렸다가 안내하면 늦는다(그 사람은 Microsoft 화면에 갇혀 있다).
export const outlookCollectCapabilities = makeMemberTokenCollect({
  system: "outlook", preset: "outlook", instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: MICROSOFT_KIND, appLabel: "Outlook",
  label: "Outlook — 내 메일",
  note: "[Outlook 자료 가져오기] 토글로 만들어진 수집기 — 켠 사람의 Outlook 연결로 메일을 모읍니다(#4211). 토큰 칸은 없습니다.",
  connectHint: "[가져오기 ▸ Outlook]에서 [Outlook 연결]을 눌러 Microsoft 화면에서 [허용]하세요",
  optionKeys: ["backfill_since"],
  outcome: "받은 메일·보낸 메일을 자료함에 모으고 아웃룩 대화를 정리하는 증류 업무를 준비한다. 지운 편지함·정크·임시 보관함은 제외한다. 자격이 없으면 needs_connect 와 함께 Microsoft 동의 URL 을 준다(토글이 곧 연결).",
  connectStart: async (actor) => { const c = await startMicrosoftConsent(actor); return { authorization_url: c.authorizationUrl ?? "" }; },
  extraState: async () => {
    const ready = await microsoftReady();
    //  managed — 매니지드는 앱을 CP 가 쥔다. 준비 전이라도 구성원에게 «Entra 앱을 직접 등록하세요» 칸을 내밀면 안 된다
    //   (그건 셀프호스팅 관리자의 일이다). 화면은 이 값으로 등록 칸 대신 «준비 중»을 말한다.
    return { app_ready: ready, managed: managedMode(), admin_consent_url: ready ? await microsoftAdminConsentLink().catch(() => null) : null };
  },
});

/** 켜진 연결의 계정 표시(회사/개인) — 관리자 허용 안내를 회사 계정에만 강하게 내밀기 위한 사실. 토큰은 읽지 않는다(meta 만). */
async function outlookAccountOf(memberId: string): Promise<{ email: string | null; type: string | null; tenant_id: string | null } | null> {
  const r = await getMemberSecret(memberOwner(memberId), MICROSOFT_KIND, "").catch(() => null);
  if (!r?.secret) return null;
  const m = r.meta ?? {};
  const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  return { email: s(m.ms_email), type: s(m.account_type), tenant_id: s(m.ms_tenant_id) };
}

const orgOutlookConnect: Capability = {
  name: "org_outlook_connect", title: "Outlook 연결(Microsoft 동의) 시작",
  description:
    "Microsoft 동의를 시작한다(구성원) — 반환된 authorization_url 을 열어 [허용]하면 내 금고(microsoft_oauth)에 저장되고, Outlook 도구(outlook_*)가 " +
    "이 워크스페이스에 준비된다. 회사 계정(Microsoft 365)은 그 회사 관리자가 먼저 «조직 전체 허용»을 해야 한다 — 그 링크는 admin_consent_url " +
    "(org_outlook_admin_consent 와 같은 값)이다. 이미 연결돼 있어도 다시 동의할 수 있다(계정 바꾸기).",
  scope: "memory", input: {},
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/outlook/connect"], parse: () => ({}) }] },
  handler: async (_input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    try {
      const c = await startMicrosoftConsent(user.userId);
      return {
        ok: true, authorization_url: c.authorizationUrl, admin_consent_url: await microsoftAdminConsentLink().catch(() => null),
        message: "이 URL 의 Microsoft 화면에서 [허용]하세요. «관리자 승인 필요»가 뜨면 admin_consent_url 을 회사 관리자에게 보내세요.",
      };
    } catch (err) { throw new HttpError(409, (err as Error).message); }
  },
};

const orgOutlookAdminConsent: Capability = {
  name: "org_outlook_admin_consent", title: "Outlook 관리자 허용 링크",
  description:
    "회사 관리자에게 보낼 «조직 전체 허용» 링크. 회사 Microsoft 365 계정은 Mail.Read·Calendars.Read 를 본인이 허용할 수 없어서(Microsoft 관리형 " +
    "기본 동의 정책) 관리자가 이 링크를 한 번 열어 [수락]해야 구성원이 연결된다. 관리자는 라이블리 계정이 없어도 된다. " +
    "개인 outlook.com 계정은 필요 없다. app 을 onedrive 로 주면 원드라이브 파일 읽기(Files.Read)를 허용하는 링크다. url=null 이면 아직 Microsoft 앱이 준비되지 않았다.",
  scope: null, input: { app: z.literal("onedrive").optional().describe("비우면 아웃룩, onedrive 면 원드라이브") },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/outlook/admin-consent"], parse: (req) => (req.query.app === "onedrive" ? { app: "onedrive" } : {}) }] },
  handler: async (input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const account = await outlookAccountOf(user.userId);
    //  이미 회사 계정으로 붙어 있으면 그 회사로 겨눈다(관리자가 다른 회사 계정으로 로그인해 엉뚱한 곳을 허용하는 일을 줄인다).
    const tenant = account?.type === "work" ? account.tenant_id : null;
    return { url: await microsoftAdminConsentLink(tenant, (input as { app?: "onedrive" }).app).catch(() => null), ready: await microsoftReady().catch(() => false), account };
  },
};

// 매니지드 릴레이 완료(#4211) — CP 가 admin 토큰으로 부른다. state 검증·저장은 브로커. 응답에 토큰 없음.
const orgOutlookOauthComplete: Capability = {
  name: "org_outlook_oauth_complete", title: "Outlook OAuth 릴레이 완료(CP 전용)",
  description: "라이블리 컨트롤플레인이 Microsoft 와 교환한 토큰 응답을 이 게이트웨이의 서명 state 와 함께 넣는다. 연결자의 금고 슬롯(microsoft_oauth)에 저장한다. 사람이 직접 부를 일은 없다.",
  scope: "admin",
  input: { state: z.string().describe("이 게이트웨이가 발급한 서명 state"), token: z.record(z.unknown()).describe("Microsoft 토큰 엔드포인트 응답 JSON 원문") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/outlook/oauth-complete"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    const i = (input ?? {}) as { state?: unknown; token?: unknown };
    if (typeof i.state !== "string" || !i.state) throw new HttpError(400, "state 는 필수입니다");
    if (!i.token || typeof i.token !== "object") throw new HttpError(400, "token(Microsoft 응답)은 필수입니다");
    try {
      const r = await completeMicrosoftInstall(i.state, i.token, user?.userId ?? "cp-relay");
      return { ok: true, member: r.memberId, email: r.email, account_type: r.account_type };
    } catch (err) { throw new HttpError(400, (err as Error).message); }
  },
};

// 연결이 저장되면 Outlook 도구를 준비한다(빠진 것만 · 관리자가 꺼 둔 것은 그대로). 매니지드 CP 는 MCP 서버 행이 있는 묶음만
//  심어서 Outlook 도구가 저절로 생기지 않는다 — 첫 연결이 곧 준비 시점이다(oauth-broker onMicrosoftInstalled 주석).
onMicrosoftInstalled(async (memberId) => {
  await ensureHttpToolPresetGroup("outlook", { actor: memberId, source: "outlook-connect" });
});

// Linear 동의 시작(재연결·토큰 교체) + 매니지드 릴레이 완료 — 노션·구글의 connect/oauth_complete 와 같은 모양.
const orgLinearCollectConnect: Capability = {
  name: "org_linear_collect_connect", title: "Linear 연결(라이블리 앱 동의) 시작",
  description: "라이블리 Linear 앱 동의를 시작한다(구성원) — 반환된 authorization_url 을 열어 [허용]하면 내 금고(linear_app)에 저장되고, org_linear_collect_set 으로 켜면 그 연결로 수집기가 돈다. 이미 연결돼 있어도 다시 동의할 수 있다(토큰 교체).",
  scope: "memory", input: {},
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/linear/collect/connect"], parse: () => ({}) }] },
  handler: async (_input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    try {
      const c = await startLinearAppConsent(user.userId);
      return { ok: true, authorization_url: c.authorizationUrl, ready: await linearAppReady(), message: "이 URL 의 Linear 화면에서 [허용]하세요 — 완료되면 자동으로 저장됩니다." };
    } catch (err) { throw new HttpError(409, (err as Error).message); }
  },
};
const orgLinearOauthComplete: Capability = {
  name: "org_linear_oauth_complete", title: "Linear OAuth 릴레이 완료(CP 전용)",
  description: "라이블리 컨트롤플레인이 Linear 와 교환한 토큰 응답을 이 게이트웨이의 서명 state 와 함께 넣는다. 연결자의 금고 슬롯(linear_app)에 저장한다. 사람이 직접 부를 일은 없다.",
  scope: "admin",
  input: { state: z.string().describe("이 게이트웨이가 발급한 서명 state"), token: z.record(z.unknown()).describe("Linear 토큰 엔드포인트 응답 JSON 원문") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/linear/oauth-complete"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    const i = (input ?? {}) as { state?: unknown; token?: unknown };
    if (typeof i.state !== "string" || !i.state) throw new HttpError(400, "state 는 필수입니다");
    if (!i.token || typeof i.token !== "object") throw new HttpError(400, "token(Linear 응답)은 필수입니다");
    try { const r = await completeLinearAppInstall(i.state, i.token, user?.userId ?? "cp-relay"); return { ok: true, member: r.memberId }; }
    catch (err) { throw new HttpError(400, (err as Error).message); }
  },
};

// ── 파일 앱(#6921) — 원드라이브 · 드롭박스. 앱마다 같은 세 가지(모으기 · 연결 시작 · 중계 완료)를 FILE_APPS 표에서 만든다. ──
//  모인 파일은 켠 사람만 본다(collect/unit-plan.ts 의 개인 앱). AI 커넥터(Claude · ChatGPT)로 연결하는 길은 따로 그대로 있다.
const FILE_APP_CAPITAL: Record<FileAppId, string> = { onedrive: "OneDrive", dropbox: "Dropbox" };
const fileAppCollect = (app: FileAppId): Capability[] => {
  const a = FILE_APPS[app];
  return makeMemberTokenCollect({
    system: app, preset: app, instance: MEMBER_INSTANCE, perMember: true, unitManaged: true, credKind: a.kind, appLabel: FILE_APP_CAPITAL[app],
    label: `${FILE_APP_CAPITAL[app]} — 내 파일`,
    note: `[${a.label} 자료 가져오기] 토글로 만들어진 수집기 — 켠 사람의 ${a.label} 연결로 파일을 모읍니다(#6921). 토큰 칸은 없습니다.`,
    connectHint: `[가져오기 ▸ ${a.label}]에서 [${a.label} 연결]을 누르고 [허용]하세요`,
    scopeKeys: ["folders"],
    scopeHint: "비워 두면 내 파일 전부를 가져옵니다 — 좁히려면 폴더 경로를 한 줄에 하나씩 넣으세요(예: /기획/2026).",
    outcome: `내 ${a.label}의 파일을 글로 바꿔 자료함에 모으고(나만 본다) 파일을 정리하는 증류 업무를 준비한다. 고친 파일은 다시 읽고 지운 파일은 자료함에서도 지운다. 자격이 없으면 needs_connect 와 함께 동의 URL 을 준다(토글이 곧 연결).`,
    connectStart: async (actor) => ({ authorization_url: (await startFileAppConsent(actor, app)).authorizationUrl ?? "" }),
    extraState: async () => {
      const ready = await fileAppReady(app);
      return {
        app_ready: ready, managed: managedMode(),
        //  회사 Microsoft 계정은 관리자가 먼저 허용해야 할 수 있다(아웃룩과 같다 — 막힌 사람은 우리에게 돌아오지 않는다).
        ...(app === "onedrive" ? { admin_consent_url: ready ? await microsoftAdminConsentLink(null, app).catch(() => null) : null } : {}),
      };
    },
  });
};
export const fileAppCollectCapabilities: Readonly<Record<FileAppId, Capability[]>> = { onedrive: fileAppCollect("onedrive"), dropbox: fileAppCollect("dropbox") };

const fileAppConnectCapabilities: Capability[] = FILE_APP_LIST.flatMap((a): Capability[] => [
  {
    name: `org_${a.app}_connect`, title: `${a.label} 연결 시작`,
    description: `${a.label} 연결을 시작한다(구성원) — 반환된 authorization_url 을 열어 [허용]하면 내 금고(${a.kind})에 저장되고, 파일을 찾고 읽는 도구(${a.app}_*)가 준비된다. 읽기 권한만 받는다. 이미 연결돼 있어도 다시 연결할 수 있다(계정 바꾸기).`,
    scope: "memory", input: {},
    expose: { mcp: true, rest: [{ method: "POST", paths: [`/api/ui/org/${a.app}/connect`], parse: () => ({}) }] },
    handler: async (_input, user) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      try {
        const c = await startFileAppConsent(user.userId, a.app);
        return { ok: true, authorization_url: c.authorizationUrl, message: `이 URL 의 ${a.label} 화면에서 [허용]하세요.` };
      } catch (err) { throw new HttpError(409, (err as Error).message); }
    },
  },
  {
    //  매니지드 중계 완료 — 계정 서버가 admin 토큰으로 부른다. state 검증 · 저장은 브로커. 응답에 토큰 없음.
    name: `org_${a.app}_oauth_complete`, title: `${a.label} OAuth 릴레이 완료(CP 전용)`,
    description: `라이블리 컨트롤플레인이 ${a.label}와 교환한 토큰 응답을 이 게이트웨이의 서명 state 와 함께 넣는다. 연결자의 금고 슬롯(${a.kind})에 저장한다. 사람이 직접 부를 일은 없다.`,
    scope: "admin",
    input: { state: z.string().describe("이 게이트웨이가 발급한 서명 state"), token: z.record(z.unknown()).describe("토큰 엔드포인트 응답 JSON 원문") },
    expose: { mcp: false, rest: [{ method: "POST", paths: [`/api/ui/org/${a.app}/oauth-complete`], parse: (req) => req.body ?? {} }] },
    handler: async (input, user) => {
      const i = (input ?? {}) as { state?: unknown; token?: unknown };
      if (typeof i.state !== "string" || !i.state) throw new HttpError(400, "state 는 필수입니다");
      if (!i.token || typeof i.token !== "object") throw new HttpError(400, "token 은 필수입니다");
      try {
        const r = await completeFileAppInstall(i.state, i.token, a.app, user?.userId ?? "cp-relay");
        return { ok: true, member: r.memberId, email: r.email };
      } catch (err) { throw new HttpError(400, (err as Error).message); }
    },
  },
]);
//  첫 연결이 곧 도구 준비 시점이다(아웃룩과 같다).
onFileAppInstalled(async (app, memberId) => { await ensureHttpToolPresetGroup(app, { actor: memberId, source: `${app}-connect` }); });

// 범위 선택지(#2243) — «외부 앱에 들어가지 않고» 우리 화면에서 토글로 고르게 하는 목록.
//  그 사람의 자격으로 조회하고, 실패는 freeform 으로 떨어뜨린다(막다른 길 금지 — collect-scope-options.ts 머리말).
const orgCollectScopeOptions: Capability = {
  name: "org_collect_scope_options", title: "가져올 자료 범위 선택지 조회",
  description:
    "그 앱에서 «고를 수 있는 것»(저장소·프로젝트·팀·파일·리스트·채널)을 **호출자 본인의 연결**로 조회한다 — 화면이 토글 목록으로 그린다. " +
    "지원: github(저장소) · gitlab(프로젝트) · linear(팀) · figma(파일, 팀 id 를 넣은 경우) · clickup(리스트) · slack(공개 채널) · zotero(라이브러리). " +
    "읽기 전용이고 권한을 넓히지 않는다. 목록을 못 만들면 에러가 아니라 freeform=true + note 로 답한다(화면은 텍스트 입력으로 떨어진다).",
  scope: "memory",
  //  #923 — REST 는 :system 경로 파라미터로 싣지만, 스키마에 안 적으면 zod 가 strip 해 MCP 로는 부를 수 없다.
  input: {
    system: z.enum(["github", "gitlab", "linear", "figma", "clickup", "slack", "zotero"]).describe("어느 앱의 «고를 수 있는 것»을 볼지"),
    //  #2232 — 피그마 전용: 팀 주소를 저장하기 «전에» 그 팀의 파일 목록을 미리 보려면 팀 id 를 실어 보낸다.
    team_id: z.string().optional().describe("figma 전용 — 이 팀의 파일을 나열(저장 전 미리보기)"),
  },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/:system/collect/options"], parse: (req) => ({
    system: String((req.params as Record<string, string>)?.system ?? ""),
    team_id: String((req.query as Record<string, unknown>)?.team_id ?? "") || undefined,
  }) }] },
  handler: async (input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = input as { system?: unknown; team_id?: unknown };
    const system = String(i?.system ?? "").toLowerCase();
    if (!scopeOptionsSupported(system)) throw new HttpError(404, `'${system}' 은 범위 목록 조회를 지원하지 않습니다`);
    const options = await collectScopeOptions(system, user.userId, typeof i?.team_id === "string" ? i.team_id : undefined);
    if (system === "github" || system === "gitlab") {
      return { ...options, can_collect: permits(user, "memory", { perm: "pipeline", level: "write" }),
        can_register: permits(user, "context", { perm: "code", level: "write" }) };
    }
    return options;
  },
};

export const memberCollectAppCapabilities = [...figmaCollectCapabilities, ...clickupCollectCapabilities, ...githubCollectCapabilities, ...gitlabCollectCapabilities, ...linearCollectCapabilities, orgLinearCollectConnect, orgLinearOauthComplete, orgCollectScopeOptions,
  ...outlookCollectCapabilities, orgOutlookConnect, orgOutlookAdminConsent, orgOutlookOauthComplete, ...zoteroCollectCapabilities,
  ...Object.values(fileAppCollectCapabilities).flat(), ...fileAppConnectCapabilities];
