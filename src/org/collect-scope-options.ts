// «모아 두기» 범위 선택지 — 그 사람의 자격으로 **외부 앱에 들어가지 않고** 고를 수 있는 목록을 만든다(#2243).
//
// ── 왜 필요한가 ────────────────────────────────────────────────────────────────
//  범위를 정하는 최소 단위(저장소·프로젝트·팀·파일·리스트·채널)는 앱마다 다른데, 그중 **동의 화면에서 고르게
//  해 주는 앱은 셋뿐**이다(노션 페이지 선택기 · GitHub 저장소 선택기 · ClickUp OAuth 워크스페이스).
//  나머지는 «전부 아니면 전무»로 동의하므로 «어디까지 모을지»는 우리 화면이 책임진다 — 그런데 지금은
//  사용자가 `owner/repo`·`group/project`·팀 키를 **외워서 손으로 친다**(조사 knowledge collector-scope-personalization-per-app-2243).
//  그래서 그 사람의 토큰으로 목록을 조회해 **토글로 고르게** 한다. 앱을 열어 id 를 복사해 오는 왕복을 없앤다.
//
// ── 규약 ───────────────────────────────────────────────────────────────────────
//  · 조회는 **읽기 전용**이고 그 사람이 이미 연결한 자격만 쓴다(우리가 권한을 넓히지 않는다).
//  · 목록을 못 만들면 **에러가 아니라 `freeform: true` + note** 다 — 화면은 텍스트 입력으로 떨어져 계속 쓸 수 있다
//    (피그마 팀 id 미지정처럼 «원래 불가능한» 경우가 실제로 있다).
//  · 반환 `key` 는 수집기 config 의 스코프 키와 같은 이름이다 — 화면이 그대로 `scope` 로 되돌려 보낸다.
import { resolveFigmaTokenSource, figmaVaultReader } from "./credentials/figma-token-source.js";
import { resolvePlainTokenSource, plainVaultReader, CLICKUP_TOKEN_KIND, CLICKUP_TOKEN_SPEC, ZOTERO_TOKEN_KIND, ZOTERO_TOKEN_SPEC } from "./credentials/plain-token-source.js";
import { accessibleLibraries, libraryPath, zoteroGet, type ZoteroKeyInfo } from "../connectors/zotero.js";
import { resolveGithubTokenSource, githubVaultDeps } from "./credentials/github-token-source.js";
import { resolveGitlabTokenSource, gitlabVaultDeps } from "./credentials/gitlab-token-source.js";
import { resolveLinearTokenSource, linearVaultDeps } from "./credentials/linear-token-source.js";
import { resolveSlackTokenSource, vaultReader as slackVaultReader } from "./credentials/slack-token-source.js";
import { listGitCredentialsPublic, memberOwner, GATEWAY_OWNER } from "./credentials/git-credential-store.js";
import { listGithub, listGitlab, type RepoOption } from "./repo-discover.js";
import { findMemberCollector, listCollectors } from "./store/collectors.js";
import { LINEAR_GRAPHQL_URL } from "./credentials/linear-oauth.js";

/** 고를 수 있는 한 칸. id 가 곧 저장되는 값(그 앱의 최소 단위). */
export interface ScopeOption { id: string; label: string; hint?: string; default_branch?: string }
export interface ScopeOptionsResult {
  /** 수집기 config 의 스코프 키 — 화면이 그대로 scope 로 되돌려 보낸다. */
  key: string;
  /** 사람이 읽는 단위 이름(«저장소»·«팀»). 화면 문구가 이걸 쓴다. */
  unit: string;
  options: ScopeOption[];
  host?: string;
  transport?: "ssh" | "https";
  truncated?: boolean;
  /** true = 목록을 못 만들었다 → 화면은 텍스트 입력으로. 이유는 note. */
  freeform: boolean;
  note?: string;
  /** 비우면 전체가 되는 앱인가(Linear 팀처럼). false 면 최소 하나를 골라야 한다. */
  emptyMeansAll: boolean;
}

const MEMBER = (id: string): string => `member:${id}`;

/**
 * 그 앱의 수집기 인스턴스에 저장된 config(범위·호스트 등) — 조회에 필요한 값(피그마 team_ids 등)을 얻는다.
 *  (#5999) 수집기가 사람마다 하나라 그 사람의 것을 먼저 본다(없으면 종전대로 그 앱의 아무 수집기).
 */
async function collectorConfig(preset: string, memberId?: string): Promise<Record<string, string>> {
  const all = await listCollectors().catch(() => []);
  const inst = (memberId ? findMemberCollector(all, preset, "lively-member", memberId) : undefined)
    ?? all.find((c) => c.preset_key === preset && c.instance_key === "lively-member")
    ?? all.find((c) => c.preset_key === preset);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(inst?.config ?? {})) if (typeof v === "string") out[k] = v;
  return out;
}

const free = (key: string, unit: string, note: string, emptyMeansAll = false): ScopeOptionsResult =>
  ({ key, unit, options: [], freeform: true, note, emptyMeansAll });

// 수집과 코드 등록이 같은 사람의 같은 저장소 목록을 사용한다. 주소에는 자격을 싣지 않는다.
async function repositoryOptions(memberId: string, host: string, key: string, unit: string,
  result: { options: Omit<RepoOption, "clone_url">[]; truncated: boolean }): Promise<ScopeOptionsResult> {
  const creds = await Promise.all([memberOwner(memberId), GATEWAY_OWNER].map(owner =>
    listGitCredentialsPublic(owner).catch(() => [])));
  const transport = creds.flat().find(c => c.host === host)?.kind === "ssh" ? "ssh" : "https";
  const { options, truncated } = result;
  return {
    key, unit, host, transport, truncated, emptyMeansAll: true, freeform: false,
    options: options.map(o => ({ id: o.full_path, label: o.full_path, hint: o.private ? "비공개" : undefined,
      ...(o.default_branch ? { default_branch: o.default_branch } : {}) })),
    note: truncated ? "목록에 일부 저장소만 표시돼요." : options.length ? undefined : "이 계정으로 볼 수 있는 저장소가 없어요. 접근 권한을 확인해 주세요.",
  };
}

async function githubOptions(memberId: string): Promise<ScopeOptionsResult> {
  const r = await resolveGithubTokenSource(MEMBER(memberId), "github.com", {
    ...githubVaultDeps, list: async owner => (await githubVaultDeps.list(owner)).filter(s => !s.scope_key || s.scope_key.toLowerCase() === "github.com"),
  });
  if (!r?.token) return free("repos", "저장소", "깃허브 계정 연결을 확인해 주세요.");
  return repositoryOptions(memberId, "github.com", "repos", "저장소", await listGithub("github.com", r.token, r.installationId));
}

async function gitlabOptions(memberId: string): Promise<ScopeOptionsResult> {
  // 저장 시 extraConfig 와 똑같이 내 토큰에 묶인 주소를 사용한다. 다른 사람의 수집기에서 주소를 빌리지 않는다.
  const r = await resolveGitlabTokenSource(MEMBER(memberId), undefined, gitlabVaultDeps);
  if (!r?.token || !r.host) return free("projects", "프로젝트", "깃랩 계정 연결을 확인해 주세요.");
  return repositoryOptions(memberId, r.host, "projects", "프로젝트", await listGitlab(r.host, r.token, true));
}

// ── Linear — 내가 속한 팀(비공개 팀은 애초에 토큰에 안 보인다). ──
async function linearOptions(memberId: string): Promise<ScopeOptionsResult> {
  const r = await resolveLinearTokenSource(MEMBER(memberId), linearVaultDeps);
  if (!r?.token) return free("teams", "팀", r?.warning ?? "Linear 연결이 없습니다.", true);
  const res = await fetch(LINEAR_GRAPHQL_URL, {
    method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${r.token}` },
    body: JSON.stringify({ query: "query Teams { teams(first: 250) { nodes { key name } } }" }),
  });
  if (!res.ok) return free("teams", "팀", `Linear 목록을 불러오지 못했습니다(${res.status}).`, true);
  const j = (await res.json()) as { data?: { teams?: { nodes?: Array<{ key?: string; name?: string }> } } };
  const nodes = j.data?.teams?.nodes ?? [];
  return {
    key: "teams", unit: "팀", emptyMeansAll: true, freeform: false,
    options: nodes.filter((t) => t.key).map((t) => ({ id: String(t.key), label: t.name ? `${t.name} (${t.key})` : String(t.key) })),
    note: nodes.length ? undefined : "속한 팀이 없습니다.",
  };
}

// ── Figma — 팀 id 를 아는 경우에만 그 팀의 파일을 나열할 수 있다(공개 OAuth 는 열거 자체가 금지, team_id 는 API 로 못 얻는다). ──
async function figmaOptions(memberId: string, teamIdArg?: string): Promise<ScopeOptionsResult> {
  const r = await resolveFigmaTokenSource(MEMBER(memberId), figmaVaultReader);
  if (!r?.token) return free("file_keys", "파일", r?.warning ?? "Figma 토큰이 없습니다.");
  const cfg = await collectorConfig("figma", memberId);
  //  #2232 — 화면이 team_id 를 인자로 주면 그것이 먼저다: 팀 주소를 «저장하기 전에» 그 팀의 파일 목록을
  //  미리 보여 줄 수 있어야 한다(저장부터 하면 고르기도 전에 팀 전체 수집이 시작된다).
  const teamIds = String(teamIdArg ?? "").trim()
    ? [String(teamIdArg).trim()]
    : String(cfg.team_ids ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  if (teamIds.length === 0) {
    return free("file_keys", "파일",
      "피그마는 팀 목록을 API 로 주지 않아요 — 팀 주소(figma.com/files/team/<id>/…)의 id 를 한 번 넣으면 그 팀의 파일을 여기서 고를 수 있어요. 그 전엔 파일 링크를 붙여넣으세요.");
  }
  const get = async <T>(path: string): Promise<T | null> => {
    const res = await fetch(`https://api.figma.com${path}`, { headers: { "X-Figma-Token": r.token as string } });
    return res.ok ? ((await res.json()) as T) : null;
  };
  const options: ScopeOption[] = [];
  for (const teamId of teamIds.slice(0, 5)) {
    const folders = await get<Record<string, unknown>>(`/v2/teams/${encodeURIComponent(teamId)}/folders`);
    const list = (folders?.folders ?? (folders?.meta as Record<string, unknown> | undefined)?.folders ?? []) as Array<Record<string, unknown>>;
    for (const f of Array.isArray(list) ? list.slice(0, 30) : []) {
      const fid = String(f.id ?? "");
      if (!fid) continue;
      const files = await get<Record<string, unknown>>(`/v2/folders/${encodeURIComponent(fid)}/files`);
      const fl = (files?.files ?? (files?.meta as Record<string, unknown> | undefined)?.files ?? []) as Array<Record<string, unknown>>;
      for (const file of Array.isArray(fl) ? fl : []) {
        const key = String(file.key ?? "");
        if (!key) continue;
        options.push({ id: key, label: String(file.name ?? key), hint: String(f.name ?? "") || undefined });
      }
    }
  }
  return {
    key: "file_keys", unit: "파일", emptyMeansAll: false, freeform: false, options,
    note: options.length ? undefined : "그 팀에서 파일을 찾지 못했습니다 — 토큰에 folders:read 허용범위가 있는지 확인해 주세요.",
  };
}

// ── ClickUp — 워크스페이스 → 스페이스 → (폴더) → 리스트. ──
async function clickupOptions(memberId: string): Promise<ScopeOptionsResult> {
  const r = await resolvePlainTokenSource(MEMBER(memberId), plainVaultReader(CLICKUP_TOKEN_KIND), CLICKUP_TOKEN_SPEC);
  if (!r?.token) return free("include_list_ids", "리스트", r?.warning ?? "ClickUp 토큰이 없습니다.", true);
  const api = async <T>(path: string): Promise<T | null> => {
    const res = await fetch(`https://api.clickup.com/api/v2${path}`, { headers: { Authorization: r.token as string } });
    return res.ok ? ((await res.json()) as T) : null;
  };
  const teams = await api<{ teams?: Array<{ id?: string; name?: string }> }>("/team");
  const team = teams?.teams?.[0];
  if (!team?.id) return free("include_list_ids", "리스트", "ClickUp 워크스페이스를 찾지 못했습니다.", true);
  const spaces = await api<{ spaces?: Array<{ id?: string; name?: string }> }>(`/team/${team.id}/space?archived=false`);
  const options: ScopeOption[] = [];
  for (const sp of (spaces?.spaces ?? []).slice(0, 20)) {
    if (!sp.id) continue;
    const direct = await api<{ lists?: Array<{ id?: string; name?: string }> }>(`/space/${sp.id}/list?archived=false`);
    for (const l of direct?.lists ?? []) if (l.id) options.push({ id: String(l.id), label: String(l.name ?? l.id), hint: sp.name ?? undefined });
    const folders = await api<{ folders?: Array<{ id?: string; name?: string; lists?: Array<{ id?: string; name?: string }> }> }>(`/space/${sp.id}/folder?archived=false`);
    for (const fo of folders?.folders ?? []) {
      for (const l of fo.lists ?? []) if (l.id) options.push({ id: String(l.id), label: String(l.name ?? l.id), hint: `${sp.name ?? ""} / ${fo.name ?? ""}`.trim() });
    }
  }
  return { key: "include_list_ids", unit: "리스트", emptyMeansAll: true, freeform: false, options,
    note: options.length ? undefined : "리스트가 없거나 토큰 권한이 부족합니다." };
}

// ── Slack — 그 사람이 볼 수 있는 공개 채널(수집은 공개 채널만 한다 — DM·비공개는 코드가 배제). ──
async function slackOptions(memberId: string): Promise<ScopeOptionsResult> {
  const r = await resolveSlackTokenSource(MEMBER(memberId), slackVaultReader);
  const token = r?.user_token;
  if (!token) return free("channels", "채널", r?.warning ?? "Slack 연결이 없습니다.", true);
  const options: ScopeOption[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page++) {
    const u = new URL("https://slack.com/api/conversations.list");
    u.searchParams.set("types", "public_channel");
    u.searchParams.set("exclude_archived", "true");
    u.searchParams.set("limit", "200");
    if (cursor) u.searchParams.set("cursor", cursor);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
    const j = (await res.json().catch(() => null)) as
      { ok?: boolean; error?: string; channels?: Array<{ id?: string; name?: string; num_members?: number }>; response_metadata?: { next_cursor?: string } } | null;
    if (!j?.ok) return free("channels", "채널", `슬랙 채널 목록을 불러오지 못했습니다(${j?.error ?? "알 수 없음"}).`, true);
    for (const c of j.channels ?? []) {
      if (!c.name) continue;
      options.push({ id: c.name, label: `#${c.name}`, hint: c.num_members ? `${c.num_members}명` : undefined });
    }
    cursor = j.response_metadata?.next_cursor ?? "";
    if (!cursor) break;
  }
  options.sort((a, b) => a.label.localeCompare(b.label));
  return { key: "channels", unit: "채널", emptyMeansAll: true, freeform: false, options };
}

// ── Zotero — 그 사람의 키로 읽을 수 있는 라이브러리(내 라이브러리 + 키에 열린 그룹). 비우면 전부다. ──
async function zoteroOptions(memberId: string): Promise<ScopeOptionsResult> {
  const r = await resolvePlainTokenSource(MEMBER(memberId), plainVaultReader(ZOTERO_TOKEN_KIND), ZOTERO_TOKEN_SPEC);
  if (!r?.token) return free("libraries", "라이브러리", r?.warning ?? "Zotero API 키가 없습니다.", true);
  const info = (await zoteroGet<ZoteroKeyInfo>(r.token, "/keys/current")).data;
  const libs = await accessibleLibraries(r.token, info);
  if (!libs.length) return free("libraries", "라이브러리", "이 키로 읽을 수 있는 라이브러리가 없습니다 — 키를 만들 때 «Allow library access» 나 그룹 읽기 권한을 켰는지 확인하세요.", true);
  return {
    key: "libraries", unit: "라이브러리", emptyMeansAll: true, freeform: false,
    options: libs.map((l) => ({ id: libraryPath(l), label: l.name || libraryPath(l), hint: l.kind === "users" ? "개인" : "그룹" })),
  };
}

const PROVIDERS: Record<string, (memberId: string, teamId?: string) => Promise<ScopeOptionsResult>> = {
  github: githubOptions, gitlab: gitlabOptions, linear: linearOptions,
  figma: figmaOptions, clickup: clickupOptions, slack: slackOptions, zotero: zoteroOptions,
};

/**
 * 앱별 «단위» 정의 — 조회가 실패해도 화면이 계속 저장할 수 있게, 실패 경로도 **같은 scope key** 를 돌려준다.
 * (여기서 key 를 비우면 화면은 텍스트를 받아 놓고 어디에도 못 넣는 막다른 길이 된다.)
 */
const UNITS: Record<string, { key: string; unit: string; emptyMeansAll: boolean }> = {
  github: { key: "repos", unit: "저장소", emptyMeansAll: true },   // #2232 — 비면 이 토큰이 보는 전부(비공개 포함)
  gitlab: { key: "projects", unit: "프로젝트", emptyMeansAll: true }, // #2232 — 비면 membership 전부
  linear: { key: "teams", unit: "팀", emptyMeansAll: true },
  figma: { key: "file_keys", unit: "파일", emptyMeansAll: false },
  clickup: { key: "include_list_ids", unit: "리스트", emptyMeansAll: true },
  slack: { key: "channels", unit: "채널", emptyMeansAll: true },
  zotero: { key: "libraries", unit: "라이브러리", emptyMeansAll: true },   // 비면 이 키가 읽을 수 있는 라이브러리 전부
};

export function scopeOptionsSupported(system: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, String(system ?? "").toLowerCase());
}

/** 네트워크 실패(`fetch failed`)는 사람에게 아무 뜻이 없다 — 못 닿은 곳을 말해 준다. */
export function describeOptionsError(system: string, e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|network/i.test(msg)) {
    return system === "gitlab"
      ? "GitLab 서버에 닿지 못했습니다 — 사내망 전용 주소면 라이블리 서버에서는 목록을 못 불러옵니다. 아래에 직접 적어 주세요."
      : "서버에 닿지 못했습니다 — 잠시 뒤 다시 시도하거나, 아래에 직접 적어 주세요.";
  }
  return `목록을 불러오지 못했습니다 — ${msg}`;
}

/**
 * 그 사람의 자격으로 이 앱의 «고를 수 있는 것» 목록을 만든다.
 *  ⚠ 조회 실패는 던지지 않는다 — freeform 으로 떨어뜨려 화면이 텍스트 입력으로 계속 동작하게 한다
 *   (목록이 안 뜬다고 «범위를 못 정하는» 막다른 길이 되면 안 된다).
 */
export async function collectScopeOptions(system: string, memberId: string, teamId?: string): Promise<ScopeOptionsResult> {
  const key = String(system ?? "").toLowerCase();
  const fn = PROVIDERS[key];
  if (!fn) return free("", "", "이 앱은 목록 조회를 지원하지 않습니다.");
  const u = UNITS[key] ?? { key: "", unit: "", emptyMeansAll: false };
  try {
    return await fn(memberId, teamId);
  } catch (e) {
    return free(u.key, u.unit, describeOptionsError(key, e), u.emptyMeansAll);
  }
}
