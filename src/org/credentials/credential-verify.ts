// 자격 연결 확인 (#1881 F9) — 붙여넣은 토큰이 **실제로 되는지** 그 자리에서 한 번 쳐 본다.
//
// ── 왜 필요한가 ────────────────────────────────────────────────────────────────────────
//  컴맹의 실패는 "못 하는 것"이 아니라 **"틀렸는지 모른 채 넘어가는 것"** 이다. 토큰은 붙여넣는 순간
//  형식 검사도 없이 저장되고, 오타·잘린 값·만료·허용범위 누락은 **한참 뒤 수집이 조용히 실패할 때** 드러난다.
//  실측(2026-08-26): 피그마 PAT 에 허용범위 하나가 빠져 팀 열거가 403 이었는데, 저장은 성공했고 화면은 멀쩡했다.
//  그런데 상류는 대개 **무엇이 잘못됐는지 정확히 말해 준다** — 피그마는 응답 본문에 빠진 스코프 이름을 적어 준다.
//  그 문장을 사람 말로 옮겨 저장 직후에 보여주면, 사용자는 남에게 묻지 않고 혼자 고친다.
//
// ── 규약 ───────────────────────────────────────────────────────────────────────────────
//  · 확인 호출은 **읽기 전용·부작용 없음**만 쓴다(/v1/me 처럼). 저장 검증이 남의 데이터를 건드리면 안 된다.
//  · 표에 없는 kind 는 'unsupported' — 저장은 정상이고 확인만 건너뛴다(모르는 것을 실패로 보이게 하지 않는다).
//  · 진단 문구는 **다음 행동**까지 말한다("다시 만들 때 그 항목을 켜 주세요"). 증상만 말하면 사용자는 멈춘다.

import { CODEX_AUTH_KIND, describeCodexAuth, parseCodexAuth } from "./codex-auth.js";

export type TokenVerdict = "accepted" | "rejected";
export interface VerifyResult {
  /** true=상류가 이 토큰을 받아들였다. false=거부. null=확인 경로가 없거나 확인하지 못함(=판정 보류). */
  ok: boolean | null;
  /** 사람이 읽는 한 줄. 성공이면 누구인지, 실패면 무엇을 어떻게 고치는지. */
  message: string;
  /** 성공 시 연결된 계정 표시(있으면). */
  who?: string | null;
  /**
   * (#6921) 상류가 **이 토큰 자체를** 어떻게 봤나 — accepted=살아 있는 토큰 · rejected=새 토큰이 필요하다 · 없으면 모른다(못 물어봤다).
   *  ok 와 따로 있는 까닭: 피그마 토큰에 계정 조회 범위만 빠지면 ok=false 지만 살아 있고 코멘트도 읽힌다.
   *  연결 상태는 이 칸으로 «연결됨» 을 정한다(token-check.ts).
   */
  token?: TokenVerdict;
}

/** 상류가 본문에 적어 준 '빠진 스코프' 이름들 — 피그마는 `Invalid scope(s): a, b. This endpoint requires the X scope` 로 준다. */
export function missingScopesFrom(text: string): string[] {
  const m = /requires? the ([a-z_:]+) scope/i.exec(text);
  return m ? [m[1]] : [];
}

/**
 * 피그마 응답 → 사람 말. **순수 함수**라 테스트가 상태코드×본문 표를 그대로 돈다.
 *  200 은 호출부가 다루고, 여기는 실패만 옮긴다.
 */
export function diagnoseFigma(status: number, text: string): string {
  if (status === 401 || /invalid_token|not_valid/i.test(text)) {
    return "토큰이 거부됐어요. 만료됐거나 삭제된 토큰입니다. Figma에서 새로 만들어 다시 넣어 주세요.";
  }
  const missing = missingScopesFrom(text);
  if (missing.length) {
    return `토큰에 허용범위 ${missing.join(", ")} 가 없어요 — Figma 에서 토큰을 새로 만들 때 그 항목을 켜 주세요(기존 토큰은 범위를 나중에 바꿀 수 없습니다).`;
  }
  if (status === 403) {
    return "토큰이 이 계정 정보를 읽을 권한이 없어요 — 토큰을 만들 때 current_user:read 를 켰는지 확인해 주세요.";
  }
  if (status === 429) return "Figma 가 잠시 요청을 제한하고 있어요 — 잠깐 뒤 다시 시도해 주세요.";
  return `Figma 가 응답을 거부했어요(${status}). 토큰을 다시 확인해 주세요.`;
}

interface Verifier {
  label: string;
  /** 물어볼 주소 — 회사 서버가 있는 앱(깃허브 · 깃랩)은 그 호스트로 묻는다. host 는 소문자이고 비면 공용 서비스다. */
  url: string | ((host: string) => string);
  headers: (token: string) => Record<string, string>;
  /** 200 응답 → 표시할 계정 이름(없으면 null). */
  who: (body: unknown) => string | null;
  diagnose: (status: number, text: string) => string;
  /**
   * 200 이 아닌 답이 토큰에 대해 말해 주는 것. null = 토큰 얘기가 아니다(요청 제한 · 장애 · 주소가 다른 서버) — 거부로 말하지 않는다.
   *  기본은 401 만 거부다.
   */
  judge?: (status: number, text: string) => TokenVerdict | null;
  /** 200 이어도 사람이 알아야 할 것(예: Zotero 키에 노트 권한이 꺼짐) — 있으면 연결 문장 뒤에 붙는다. */
  caveat?: (body: unknown) => string | null;
}

// 확장 지점 — kind 를 늘릴 땐 여기 한 줄. ⚠ 실제로 쳐 보고 넣어라(문서만 보고 넣으면 이 기능이 거짓말을 한다).
const VERIFIERS: Record<string, Verifier> = {
  figma_token: {
    label: "Figma",
    url: "https://api.figma.com/v1/me",   // current_user:read 만 필요한 최소 호출(부작용 없음)
    headers: (t) => ({ "X-Figma-Token": t }),
    who: (b) => {
      const o = (b ?? {}) as { handle?: unknown; email?: unknown };
      const handle = typeof o.handle === "string" && o.handle ? o.handle : null;
      const email = typeof o.email === "string" && o.email ? o.email : null;
      if (handle && email) return `${handle} (${email})`;
      return handle ?? email;
    },
    diagnose: diagnoseFigma,
    //  403 은 범위가 빠진 것이지 틀린 토큰이 아니다 — 틀린 토큰은 401 «Invalid token» 이다(실측 2026-12-28).
    judge: (status, text) => (status === 401 || /invalid_token|not_valid/i.test(text) ? "rejected" : status === 403 ? "accepted" : null),
  },
};

/** ClickUp 응답 → 사람 말. 실측(2026-08-28): 틀린 토큰은 401 {"err":"Token invalid","ECODE":"OAUTH_0xx"}. */
export function diagnoseClickup(status: number, text: string): string {
  if (status === 401 || /token invalid|OAUTH_0/i.test(text)) {
    return "토큰이 거부됐어요. 앞뒤가 잘렸거나 이미 바뀐 토큰입니다. ClickUp의 Settings, Apps에서 API Token을 복사해 다시 넣어 주세요.";
  }
  if (status === 429) return "ClickUp 이 잠시 요청을 제한하고 있어요 — 잠깐 뒤 다시 시도해 주세요.";
  return `ClickUp 이 응답을 거부했어요(${status}). 토큰을 다시 확인해 주세요.`;
}
/** Zotero 응답 → 사람 말. 실측(2026-10-26): 틀린 키·지운 키는 /keys/current 가 403 «Forbidden» 이다(401 이 아니다). */
export function diagnoseZotero(status: number, _text: string): string {
  if (status === 403 || status === 401) {
    return "키가 거부됐어요. 지웠거나 앞뒤가 잘린 키입니다. zotero.org/settings/keys에서 새 키를 만들어 다시 넣어 주세요.";
  }
  if (status === 429) return "Zotero 가 잠시 요청을 제한하고 있어요 — 잠깐 뒤 다시 시도해 주세요.";
  return `Zotero 가 응답을 거부했어요(${status}). 키를 다시 확인해 주세요.`;
}
/** 키 권한 중 수집에 빠지면 안 되는 것 — 노트 읽기(키를 만들 때 따로 켜는 칸이다). 개인 라이브러리가 열려 있을 때만 본다. */
export function zoteroCaveat(body: unknown): string | null {
  const a = ((body ?? {}) as { access?: { user?: { library?: unknown; notes?: unknown }; groups?: Record<string, unknown> } }).access ?? {};
  const lib = !!a.user?.library;
  const groups = Object.keys(a.groups ?? {}).length > 0;
  if (!lib && !groups) return "다만 이 키로는 읽을 수 있는 라이브러리가 없어요 — 키를 만들 때 «Allow library access» 나 그룹 읽기 권한을 켜 주세요.";
  if (lib && a.user?.notes !== true) return "다만 이 키에 «Allow notes access» 가 꺼져 있어 노트는 못 읽어요 — 노트도 모으려면 키 설정에서 켜 주세요.";
  return null;
}
VERIFIERS.zotero_token = {
  label: "Zotero",
  url: "https://api.zotero.org/keys/current",   // 키의 주인·권한 — 읽기 전용·부작용 없음(zotero/dataserver Key::toJSON)
  headers: (t) => ({ "Zotero-API-Key": t, "Zotero-API-Version": "3" }),
  who: (b) => {
    const o = (b ?? {}) as { username?: unknown; displayName?: unknown };
    const name = typeof o.displayName === "string" && o.displayName ? o.displayName : null;
    const user = typeof o.username === "string" && o.username ? o.username : null;
    if (name && user && name !== user) return `${name} (${user})`;
    return name ?? user;
  },
  diagnose: diagnoseZotero,
  judge: (status) => (status === 401 || status === 403 ? "rejected" : null),
  caveat: zoteroCaveat,
};
VERIFIERS.clickup_token = {
  label: "ClickUp",
  url: "https://api.clickup.com/api/v2/user",   // 토큰의 주인 — 읽기 전용·부작용 없음
  headers: (t) => ({ Authorization: t }),         // ClickUp 개인 토큰은 Bearer 접두 없이 그대로
  who: (b) => {
    const u = ((b ?? {}) as { user?: { username?: unknown; email?: unknown } }).user ?? {};
    const name = typeof u.username === "string" && u.username ? u.username : null;
    const email = typeof u.email === "string" && u.email ? u.email : null;
    if (name && email) return `${name} (${email})`;
    return name ?? email;
  },
  diagnose: diagnoseClickup,
};

/** GitHub 응답 → 사람 말. 실측(2026-12-28): 지어낸 토큰은 401 {"message":"Bad credentials"}. */
export function diagnoseGithub(status: number, _text: string): string {
  if (status === 401) return "토큰이 거부됐어요. 만료됐거나 지웠거나 앞뒤가 잘린 토큰입니다. GitHub에서 새로 만들어 다시 넣어 주세요.";
  if (status === 403 || status === 429) return "GitHub가 지금은 확인해 주지 않아요. 요청이 잠시 제한됐거나 회사 로그인(SSO) 승인이 필요한 토큰일 수 있어요.";
  return `GitHub가 응답하지 않았어요(${status}). 잠시 뒤 다시 확인할게요.`;
}
/**
 * GitLab 응답 → 사람 말. 실측(2026-12-28): 지어낸 토큰은 401 {"message":"401 Unauthorized"}.
 *  권한이 모자란 토큰은 403 insufficient_scope 다(GitLab REST 문서). read_api 가 없으면 자료를 한 줄도 못 읽으니 새 토큰이 필요하다.
 */
const gitlabLacksScope = (status: number, text: string): boolean => status === 403 && /insufficient_scope/i.test(text);
export function diagnoseGitlab(status: number, text: string): string {
  if (status === 401) return "토큰이 거부됐어요. 만료됐거나 지웠거나 앞뒤가 잘린 토큰입니다. GitLab에서 새로 만들어 다시 넣어 주세요. 회사 GitLab의 토큰이면 회사 주소도 함께 넣어 주세요.";
  if (gitlabLacksScope(status, text)) return "토큰에 read_api 권한이 없어요. GitLab에서 read_api를 켠 토큰을 새로 만들어 다시 넣어 주세요.";
  if (status === 429) return "GitLab이 잠시 요청을 제한하고 있어요. 잠시 뒤 다시 확인할게요.";
  return `GitLab이 응답하지 않았어요(${status}). 회사 GitLab이면 주소가 맞는지 확인해 주세요.`;
}
VERIFIERS.github_pat = {
  label: "GitHub",
  //  회사 서버(GHE)의 API 는 /api/v3 아래다 — connectors/github.ts apiBase 와 같은 규칙.
  url: (host) => (!host || host === "github.com" ? "https://api.github.com/user" : `https://${host}/api/v3/user`),
  headers: (t) => ({ Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "User-Agent": "lively" }),
  who: (b) => { const o = (b ?? {}) as { login?: unknown }; return typeof o.login === "string" && o.login ? o.login : null; },
  diagnose: diagnoseGithub,
};
VERIFIERS.gitlab_pat = {
  label: "GitLab",
  url: (host) => `https://${host || "gitlab.com"}/api/v4/user`,
  headers: (t) => ({ "PRIVATE-TOKEN": t }),
  who: (b) => { const o = (b ?? {}) as { username?: unknown }; return typeof o.username === "string" && o.username ? o.username : null; },
  diagnose: diagnoseGitlab,
  judge: (status, text) => (status === 401 || gitlabLacksScope(status, text) ? "rejected" : null),
};

/**
 * 네트워크 없이 확인하는 종류(#4012 T2). codex 로그인 파일은 «어느 계정인지» 가 파일 안(토큰 페이로드)에 있고,
 *  상류에 물어볼 공개 확인 경로가 없다 — 파일을 해석해 계정·만료를 말해 준다.
 */
const LOCAL_VERIFIERS: Record<string, (token: string) => VerifyResult> = {
  [CODEX_AUTH_KIND]: (token) => describeCodexAuth(parseCodexAuth(token)),
};

/**
 * Claude setup-token 의 소속 조직. 관리 설정 forceLoginOrgUUID(회사 조직만 허용)를 켜면 조직 밖 토큰은 위탁 시작 단계에서
 *  거부된다 — 켜기 전에 본인이 자기 토큰의 조직을 확인할 수 있게 하려고 있다.
 *
 *  경로는 Claude Code 번들이 토큰의 조직을 얻을 때 쓰는 것을 그대로 따랐다 — POST·빈 body·Bearer·Content-Type: application/json,
 *  응답의 organization_uuid. 번들(2.1.327)은 forceLoginOrgUUID 검사에서 토큰 권한에 user:profile 이 없으면(setup-token 등) 이 경로를,
 *  있으면 프로필 조회를 쓴다. 메시지 생성은 부르지 않으니 구독 사용량을 쓰지 않고 부작용도 없다[미확인 — 번들 코드 읽기 기준].
 *  실측(2026-11-18, api.anthropic.com): 토큰 없음 401 «Missing Authorization header…» · 지어낸 토큰 401 «OAuth access token is
 *   invalid.» · GET 405 · 없는 경로 404 — 경로·호스트·메서드는 맞다. 유효한 로그인 토큰(Max · 권한에 user:profile 있음)은
 *   200 {organization_uuid} 만 돌려줬다(organization_name 없음). setup-token(user:profile 없음)의 200 은 아직 실측 전이다.
 *  ⚠ 거부를 단정하지 않는다: 200 + organization_uuid 만 ok=true 이고, 401/403 을 포함한 나머지는 전부 null 이다.
 *   문서 없는 경로의 401 이 «토큰이 틀렸다» 인지 «경로·헤더가 바뀌었다» 인지 모르는데 거부로 말하면 멀쩡한 토큰을 지우게 만든다.
 *   해제 조건: 유효한 토큰·깨진 토큰으로 각 1회 실측해 401 이 깨진 토큰에서만 나오면 401 을 false 로 올린다. 깨진 토큰 쪽과
 *   로그인 토큰 쪽은 위 실측으로 됐고, setup-token 의 200 이 남았다(권한이 달라 로그인 토큰 결과로 갈음하지 않는다).
 */
const CLAUDE_ORG_URL = "https://api.anthropic.com/api/oauth/org";
async function verifyClaudeSetupToken(token: string): Promise<VerifyResult> {
  const unknown = (why: string): VerifyResult => ({
    ok: null,
    message: `Claude 토큰의 조직을 확인하지 못했어요(${why}) — 확인되지 않은 경로라 토큰 문제로 단정하지 않습니다. 위탁이 실제로 시작되는지로 확인해 주세요.`,
  });
  let res: Response;
  try {
    res = await fetch(CLAUDE_ORG_URL, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: null, message: "Claude 에 연결하지 못했어요(네트워크) — 토큰 문제는 아닙니다. 잠시 뒤 다시 확인해 주세요." };
  }
  if (res.status === 401 || res.status === 403) return unknown(`거부 응답 ${res.status} 을 받음`);
  if (res.status === 429) return { ok: null, message: "Claude 가 잠시 요청을 제한하고 있어요 — 잠깐 뒤 다시 확인해 주세요." };
  if (res.status !== 200) return unknown(`응답 ${res.status}`);
  const body = (await res.json().catch(() => null)) as { organization_uuid?: unknown; organization_name?: unknown } | null;
  const uuid = typeof body?.organization_uuid === "string" && body.organization_uuid ? body.organization_uuid : null;
  if (!uuid) return unknown("응답 모양이 예상과 다름");
  // organization_name 은 번들이 읽는 필드가 아니고 실측 응답(2026-11-18)에도 없었다. 응답에 있으면 사람이 알아보기 쉬우라고 붙일 뿐, 판정은 uuid 로만 한다.
  const name = typeof body?.organization_name === "string" && body.organization_name ? body.organization_name : null;
  const who = name ? `${name} (${uuid})` : uuid;
  return { ok: true, who, message: `Claude 조직 ${who} 의 토큰이에요.` };
}

/** 표의 GET 판정 규칙을 따르지 않는 확인기 — 요청 모양·판정을 그 kind 가 직접 정한다. */
const PROBE_VERIFIERS: Record<string, (token: string) => Promise<VerifyResult>> = {
  claude_setup_token: verifyClaudeSetupToken,
};

export function verifierExists(kind: string): boolean {
  const k = String(kind ?? "").toLowerCase();
  return [VERIFIERS, LOCAL_VERIFIERS, PROBE_VERIFIERS].some((t) => Object.prototype.hasOwnProperty.call(t, k));
}

/**
 * 토큰 한 개를 상류에 실제로 물어본다. 네트워크 실패는 **거부와 구분**한다 —
 *  "우리가 못 물어본 것"을 "토큰이 틀린 것"으로 말하면 사용자가 멀쩡한 토큰을 지운다.
 */
export async function verifyCredential(kind: string, token: string, host = ""): Promise<VerifyResult> {
  const k = String(kind ?? "").toLowerCase();
  const own = (t: object): boolean => Object.prototype.hasOwnProperty.call(t, k);
  const local = own(LOCAL_VERIFIERS) ? LOCAL_VERIFIERS[k] : undefined;
  if (local) return token ? local(token) : { ok: false, message: "저장된 토큰이 없어요." };
  const probe = own(PROBE_VERIFIERS) ? PROBE_VERIFIERS[k] : undefined;
  if (probe) return token ? probe(token) : { ok: false, message: "저장된 토큰이 없어요." };
  const v = VERIFIERS[k];
  if (!v) return { ok: null, message: "이 종류는 자동 확인을 지원하지 않아요 — 저장은 정상입니다." };
  if (!token) return { ok: false, message: "저장된 토큰이 없어요." };

  let res: Response;
  try {
    const url = typeof v.url === "string" ? v.url : v.url(host.trim().toLowerCase());
    //  redirect: error — 회사 서버의 로그인 화면으로 넘기면 토큰이 다른 곳으로 따라간다(repo-discover 와 같은 규칙).
    res = await fetch(url, { headers: v.headers(token), redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    return { ok: null, message: `${v.label}에 연결하지 못해 토큰을 아직 확인하지 못했어요. 토큰은 그대로 있어요. 잠시 뒤 다시 확인할게요.` };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const message = v.diagnose(res.status, text);
    const token = v.judge ? v.judge(res.status, text) : res.status === 401 ? "rejected" as const : null;
    //  토큰 얘기가 아닌 답(요청 제한 · 장애)은 «우리가 못 물어본 것» 이다 — 거부로 말하지 않는다(위 머리말의 규칙).
    return token ? { ok: false, token, message } : { ok: null, message };
  }
  const body = await res.json().catch(() => null);
  const who = v.who(body);
  const caveat = v.caveat?.(body) ?? null;
  const base = who ? `${who} 계정으로 연결됐어요.` : `${v.label} 에 연결됐어요.`;
  return { ok: true, token: "accepted", who, message: caveat ? `${base} ${caveat}` : base };
}
