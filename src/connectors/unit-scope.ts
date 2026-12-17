import { parseProjectList } from "./gitlab-projects.js";
import { parseRepoList } from "./github-repos.js";
import { installationRepos } from "../org/credentials/github-installation-repos.js";
// 단위 관리 수집기의 실행 범위(#5999) — «이 수집기가 이번 실행에 무엇을 읽나» 를 수집 단위 표의 담당 판정으로 정한다.
//
//  종전: 수집기 하나가 제 설정 범위(비면 토큰이 보는 전부)를 읽은 위치 하나로 통째로 훑었다.
//  지금(단위 관리 수집기만): 인증마다 수집기가 따로 있고, 같은 그릇을 여러 토큰이 볼 수 있다. 그래서
//   ① 목록 — 그 토큰으로 보이는 그릇을 훑어 단위 표에 올린다(org/collect/unit-readers.recordCollectorListing).
//   ② 담당 — 단위마다 수집기 하나. 이 수집기가 담당인 단위만 읽는다(겹쳐 읽지 않는다).
//   ③ 판 나누기 — 수집기의 읽은 위치는 하나라, 마지막으로 읽은 쪽이 이 수집기가 아닌 단위(새로 맡은 단위 · 담당이 넘어온 단위)는
//      그 단위들만 **단위의 읽은 위치부터** 따로 한 번 읽는다. 한 판으로 묶어 가장 이른 위치부터 읽으면 새 채널 하나 때문에
//      워크스페이스 전체를 처음부터 다시 읽게 된다.
//
//  커넥터 모듈은 손대지 않는다 — 범위는 설정 해소 단계에서 덮는다(config.setScopeOverride). 목록을 훑을 수 있는 앱(그 토큰이
//  «무엇이 보이나» 를 한 번에 답하는 앱)만 ②③ 을 한다. 그 밖(드라이브·피그마·메일)은 종전대로 보이는 것을 다 읽고,
//  단위와 볼 수 있는 사람은 읽은 글이 올린다(자료 훅 — makeCollectorSourceLinker). 같은 글을 두 토큰이 읽어도 자료는 한 건이다.
import type { UnitKind } from "../org/collect/unit-plan.js";
import type { CollectorUnit } from "../org/collect/unit-readers.js";

export interface VisibleUnit { ref: string; name: string | null; kind: UnitKind }
export interface UnitListing {
  /** 단위의 외부 인스턴스 — 그 앱의 자료가 쓰는 provenance.instance 와 같은 값(슬랙 팀 · 깃허브 호스트 · 리니어 조직). */
  instance: string;
  items: VisibleUnit[];
  /** 그 토큰이 볼 수 있는 것 전부인가 — 잘렸으면(상한) false. 전부일 때만 «목록에 없는 단위에서 뺀다» 를 한다. */
  complete: boolean;
}

/** 범위 칸의 낱말 정규화 — unit-store.scopeToken 과 같은 규칙(앞 # 제거 · 소문자 · 하이픈 무시). */
const tok = (s: string): string => s.trim().replace(/^#/, "").toLowerCase().replace(/-/g, "");
const splitScope = (v: string | undefined): string[] => String(v ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

interface ScopeSpec {
  /** 포함 범위 칸(config 키). */
  key: string;
  /** 제외 범위 칸 — 사람이 «빼기» 로 적어 둔 것은 목록에서도 뺀다. */
  excludeKey?: string;
  /** 단위 → 그 칸에 넣을 낱말들. */
  tokens: (u: Pick<CollectorUnit, "ref" | "name">) => string[];
  sep: string;
}

/**
 * 목록을 훑을 수 있고 범위 칸이 «단위의 허용 목록» 으로 동작하는 앱.
 *  · slack — 유저 토큰의 공개 채널. 범위 칸은 채널 id·이름 둘 다 받는다(selectBotChannels) — 옛 검색 스윕은 이름으로만 거르므로 둘 다 넣는다.
 *  · github·gitlab — 저장소(owner/repo) · 프로젝트(group/project).
 *  · linear — 팀 키. 문서는 팀으로 거르지 않고 늘 읽는다(커넥터 동작 그대로 — 자료는 좌표로 합쳐진다).
 */
const SCOPE_SPECS: Record<string, ScopeSpec> = {
  slack: { key: "channels", excludeKey: "noise_exclude", tokens: (u) => [u.ref, ...(u.name ? [u.name.replace(/^#/, "")] : [])], sep: " " },
  github: { key: "repos", tokens: (u) => [u.ref], sep: " " },
  gitlab: { key: "projects", tokens: (u) => [u.ref], sep: " " },
  linear: { key: "teams", tokens: (u) => [u.ref], sep: " " },
};

/** 이 프리셋이 «맡은 단위만 읽기» 를 하는가(순수). */
export function unitScopeSupported(preset: string): boolean {
  return Object.prototype.hasOwnProperty.call(SCOPE_SPECS, preset);
}

/** 맡은 단위 → 범위 덮어쓰기 값(순수). 단위가 없으면 null — 빈 범위는 «전부» 로 읽히므로 그 판은 아예 돌리지 않는다. */
export function scopeOverlayFor(preset: string, units: ReadonlyArray<Pick<CollectorUnit, "ref" | "name">>): Record<string, string> | null {
  const spec = SCOPE_SPECS[preset];
  if (!spec || !units.length) return null;
  const out = new Set<string>();
  for (const u of units) for (const t of spec.tokens(u)) if (t && !/[\s,]/.test(t)) out.add(t);
  return out.size ? { [spec.key]: [...out].join(spec.sep) } : null;
}

/**
 * 사람이 수집기 설정에 적어 둔 범위로 목록을 거른다(순수) — 포함 칸이 비면 전부, 차 있으면 그 안만. 제외 칸은 늘 뺀다.
 *  wanted = 이 수집기가 읽기로 한 것 · rest = 보이지만 읽지 않기로 한 것(그 사람이 «볼 수 있다» 는 사실은 남긴다).
 */
export function splitByConfiguredScope(
  preset: string, cfg: Record<string, string | undefined>, items: readonly VisibleUnit[],
): { wanted: VisibleUnit[]; rest: VisibleUnit[] } {
  const spec = SCOPE_SPECS[preset];
  if (!spec) return { wanted: [...items], rest: [] };
  if (preset === "gitlab" && cfg.projects?.trim()) {
    const projects = new Set(parseProjectList(cfg.projects, cfg.host ?? "gitlab.com").map(s => s.toLowerCase()));
    const selected = (u: VisibleUnit) => projects.has(u.ref.toLowerCase());
    return { wanted: items.filter(selected), rest: items.filter(u => !selected(u)) };
  }
  if (preset === "github" && cfg.repos?.trim()) {
    const repos = new Set(parseRepoList(cfg.repos).map(r => r.full.toLowerCase()));
    const selected = (u: VisibleUnit) => repos.has(u.ref.toLowerCase());
    return { wanted: items.filter(selected), rest: items.filter(u => !selected(u)) };
  }
  const inc = new Set(splitScope(cfg[spec.key]).map(tok));
  const exc = new Set(spec.excludeKey ? splitScope(cfg[spec.excludeKey]).map(tok) : []);
  const wanted: VisibleUnit[] = [], rest: VisibleUnit[] = [];
  for (const it of items) {
    const keys = [tok(it.ref), ...(it.name ? [tok(it.name)] : [])];
    const ok = (inc.size === 0 || keys.some((k) => inc.has(k))) && !keys.some((k) => exc.has(k));
    (ok ? wanted : rest).push(it);
  }
  return { wanted, rest };
}

export function checkInstallationScope(preset: string, cfg: Record<string, string | undefined>, wanted: readonly VisibleUnit[]): void {
  // 다른 담당자에게 배정되어 실행이 없는 경우와 애초에 읽을 수 있는 범위가 없는 경우를 가른다.
  if (preset === "github" && cfg.github_installation_id && !wanted.length) {
    throw new Error("선택한 깃허브 계정에서 읽을 수 있는 저장소가 없습니다. 수집 범위를 확인해 주세요.");
  }
}

export interface UnitPass {
  /** 이 판에 읽을 단위. */
  units: CollectorUnit[];
  /** cursor = 수집기의 읽은 위치부터(종전 증분) · takeover = 단위의 읽은 위치부터(새로 맡은 단위). */
  kind: "cursor" | "takeover";
}

/**
 * 맡은 단위를 판으로 나눈다(순수).
 *  · 마지막으로 읽은 쪽이 이 수집기인 단위 — 수집기의 읽은 위치부터 한 판(cursor).
 *  · 넘어온 단위(다른 쪽이 읽던 것 — 읽은 위치가 있다) — 그 위치들 중 가장 이른 때부터 한 판(takeover).
 *  · 처음 읽는 단위(위치가 없다) — 처음부터 한 판(takeover). 넘어온 단위와 묶으면 넘어온 단위까지 처음부터 다시 읽는다.
 *  full(전체 다시 읽기)이면 전부 한 판(위치 없이).
 */
export function planUnitPasses(assigned: readonly CollectorUnit[], opts: { full?: boolean } = {}): UnitPass[] {
  if (!assigned.length) return [];
  if (opts.full) return [{ units: [...assigned], kind: "takeover" }];
  const mine = assigned.filter((u) => u.mine);
  const fresh = assigned.filter((u) => !u.mine);
  const moved = fresh.filter((u) => u.read_at || u.last_item_at);
  const first = fresh.filter((u) => !u.read_at && !u.last_item_at);
  const out: UnitPass[] = [];
  if (mine.length) out.push({ units: mine, kind: "cursor" });
  if (moved.length) out.push({ units: moved, kind: "takeover" });
  if (first.length) out.push({ units: first, kind: "takeover" });
  return out;
}

// ── 목록 — 그 토큰으로 «무엇이 보이나» ─────────────────────────────────────────

const GH_PAGE = 100, GH_MAX_PAGES = 50;

/**
 * 그 수집기의 자격으로 보이는 그릇을 훑는다. cfg = 그 수집기의 해소된 설정(토큰 포함 — resolveConnectorConfig).
 *  목록을 훑지 못하는 앱·자격이면 null(그 수집기는 종전대로 보이는 것을 다 읽는다).
 *  ⚠ 여기서 던진 오류는 실행 실패다 — 자격이 끊긴 수집기가 «맡은 단위 없음» 으로 조용히 끝나지 않게(끊김은 실행 실패로 드러나야
 *   담당이 다음 인증으로 넘어간다 — unit-store.loadCollectors 의 «끊겼나» 판정).
 */
export async function listVisibleUnits(preset: string, cfg: Record<string, string | undefined>): Promise<UnitListing | null> {
  if (preset === "slack") {
    const { decideUserSweep, fetchBotChannels, loadWorkspaceMeta } = await import("./slack.js");
    const token = cfg.user_token;
    if (!token) {
      //  봇 토큰 — 초대된 채널(비공개 포함)이 곧 볼 수 있는 전부다. 봇 수집기는 제 설정대로 그 채널을 다 읽지만(단위 관리 아님),
      //   목록은 올린다 — 그래야 봇이 없는 공개 채널이 «봇이 덮는다» 로 읽혀 아무도 안 읽는 일이 없다.
      const bot = cfg.bot_token;
      if (!bot) return null;
      const [meta, chans] = await Promise.all([loadWorkspaceMeta(bot), fetchBotChannels(bot)]);
      return {
        instance: meta.instance,
        items: chans.filter((c) => c.id && !c.is_im && !c.is_mpim)
          .map((c) => ({ ref: String(c.id), name: c.name ? String(c.name) : null, kind: c.is_private ? "private_channel" as const : "channel" as const })),
        complete: true,
      };
    }
    //  유저 토큰 — 공개 채널만(비공개·DM 은 이 수집기가 읽지 않는다 — 토큰 주인의 개인 대화가 조직 자료가 되지 않게).
    const d = await decideUserSweep(token);
    if (d.sweep !== "history") return null;             // 옛 검색 스윕(채널 목록 권한 없음) — 목록을 못 만든다
    return {
      instance: d.meta.instance,
      items: d.channels.filter((c) => c.id && !c.is_private && !c.is_im && !c.is_mpim)
        .map((c) => ({ ref: String(c.id), name: c.name ? String(c.name) : null, kind: "channel" as const })),
      complete: true,
    };
  }
  if (preset === "github") {
    const token = cfg.token;
    if (!token) return null;
    const host = String(cfg.host ?? "").trim().toLowerCase() || "github.com";
    if (cfg.github_installation_id) {
      const rows = await installationRepos(cfg.github_installation_id, token);
      return { instance: host, items: rows.map(r => ({ ref: r.full_name, name: r.full_name, kind: "repo" as const })), complete: true };
    }
    const base = host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
    const items: VisibleUnit[] = [];
    let complete = false;
    for (let page = 1; page <= GH_MAX_PAGES; page++) {
      //  커넥터가 «범위가 비면 전부» 에서 훑는 것과 같은 목록(affiliation 셋).
      const res = await fetch(
        `${base}/user/repos?per_page=${GH_PAGE}&page=${page}&affiliation=owner,collaborator,organization_member&sort=full_name`,
        { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
      if (!res.ok) throw new Error(`GitHub 저장소 목록 ${res.status}${res.status === 401 ? " Bad credentials" : ""}`);
      const rows = (await res.json()) as Array<{ full_name?: unknown }>;
      if (!Array.isArray(rows) || rows.length === 0) { complete = true; break; }
      for (const r of rows) {
        const full = String(r.full_name ?? "");
        if (full.split("/").length === 2) items.push({ ref: full, name: full, kind: "repo" });
      }
      if (rows.length < GH_PAGE) { complete = true; break; }
    }
    return { instance: host, items, complete };
  }
  if (preset === "gitlab") {
    const token = cfg.token;
    if (!token) return null;
    const host = String(cfg.host ?? "").trim().toLowerCase() || "gitlab.com";
    const items: VisibleUnit[] = [];
    let complete = false;
    for (let page = 1; page <= GH_MAX_PAGES; page++) {
      const res = await fetch(
        `https://${host}/api/v4/projects?membership=true&simple=true&order_by=path&sort=asc&per_page=${GH_PAGE}&page=${page}`,
        { headers: { "PRIVATE-TOKEN": token } });
      if (!res.ok) throw new Error(`GitLab 프로젝트 목록 ${res.status}${res.status === 401 ? " Unauthorized invalid token" : ""}`);
      const rows = (await res.json()) as Array<{ path_with_namespace?: unknown }>;
      if (!Array.isArray(rows) || rows.length === 0) { complete = true; break; }
      for (const r of rows) {
        const path = String(r.path_with_namespace ?? "").trim();
        if (path) items.push({ ref: path, name: path, kind: "project" });
      }
      if (rows.length < GH_PAGE) { complete = true; break; }
    }
    return { instance: host, items, complete };
  }
  if (preset === "linear") {
    const token = cfg.token;
    if (!token) return null;
    const { gql, VIEWER_QUERY } = await import("./linear.js");
    const viewer = await gql<{ viewer?: { organization?: { urlKey?: string; id?: string } } }>(token, VIEWER_QUERY, {});
    const instance = viewer.viewer?.organization?.urlKey || viewer.viewer?.organization?.id || "linear";
    const d = await gql<{ teams?: { nodes?: Array<{ key?: string; name?: string }>; pageInfo?: { hasNextPage?: boolean } } }>(
      token, "query Teams { teams(first: 250) { nodes { key name } pageInfo { hasNextPage } } }", {});
    const nodes = d.teams?.nodes ?? [];
    return {
      instance,
      items: nodes.filter((t) => t.key).map((t) => ({ ref: String(t.key), name: t.name ? `${t.name} (${t.key})` : String(t.key), kind: "team" as const })),
      complete: d.teams?.pageInfo?.hasNextPage !== true,
    };
  }
  return null;
}
