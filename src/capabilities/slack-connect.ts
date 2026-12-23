// "자료 가져오기"(#1881) — 슬랙 수집기를 **토큰 복사 없이** 켠다.
//
//  구성원이 [Slack 연결](me_oauth_connect, auth_kind=slack_oauth)을 마치면 그 사람 금고에 유저 토큰, 조직 슬롯에 봇 토큰이
//  이미 있다. 관리자가 토글 하나를 켜면 이 capability 가 수집기 인스턴스를 만들고 token_source 로 금고를 가리킨다 —
//  관리탭 ▸ 외부 자료 수집 에 가서 xoxp 를 붙여 넣는 단계가 사라진다(컴맹 페르소나의 탈락 지점이 그 단계였다).
//
//  인스턴스(#1531 상보 규약 — 커서가 갈려 서로 안 민다):
//   · `lively-search[:<구성원>]` — 켠 사람의 유저 토큰으로 공개채널 기록 스윕(token_source=member:<id>, #5040).
//      (#5999) **구성원마다 하나**다(인증 하나에 수집기 하나 · 단위 관리 수집기). 종전에는 워크스페이스에 하나를 두고 켜는 사람의
//      연결로 갈아끼웠다. 어느 채널을 누가 읽을지는 수집 단위 표가 정한다 — 봇이 초대된 채널은 봇이, 나머지 공개 채널은
//      그 채널을 본 구성원 수집기 하나가 읽는다(org/collect/unit-readers.ts). 옛 단일 수집기(`lively-search`)는 지금 주인의 것으로 남는다.
//   · `lively-bot`    — 라이블리 앱 봇 토큰으로 봇 초대 채널(비공개 포함) 스윕(token_source=bot). 봇 토큰이 있을 때만 켠다. 워크스페이스에 하나.
//  끄면 enabled=false 로 남긴다(삭제 아님 — 커서·자료가 남고 다시 켜면 이어받는다).
import { announceCollectEnabled } from "../org/collect/announce.js";
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { findMemberCollector, listCollectors, unitManagedOnSave, upsertCollector, type CollectorView } from "../org/store/collectors.js";
import { isAdmin, canManageWorkspace } from "./principal.js";
import { deleteMemberSecret, getMemberSecret, listSecretsByKindPublic, memberOwner, GATEWAY_OWNER } from "../org/credentials/member-secret-store.js";
import { slackOffPlan, usesSlackBot, usesSlackLogin, type SlackOffPlan } from "../org/slack-disconnect.js";
import { getMember } from "../org/store/members.js";
import { SLACK_BOT_KIND, buildSlackAppManifest, slackAppCreateUrl, slackManifestProblems } from "../org/credentials/slack-oauth.js";
import { getOrgProfile } from "../org/store.js";
import { completeSlackInstall, slackAppReady } from "../org/credentials/oauth-broker.js";
import { COLLECT_INTERVALS, normalizeInterval } from "./member-collect.js";
import { pruneUntouchedShells } from "../org/collector-shells.js";
import { logger } from "../log.js";

export const SEARCH_INSTANCE = "lively-search";
export const BOT_INSTANCE = "lively-bot";

function findInstance(all: CollectorView[], instanceKey: string): CollectorView | undefined {
  return all.find((c) => c.preset_key === "slack" && c.instance_key === instanceKey);
}
function tokenSourceMember(c: CollectorView | undefined): string | null {
  const ts = c?.config?.token_source ?? "";
  return ts.startsWith("member:") ? ts.slice("member:".length) : null;
}

export interface SlackCollectState {
  /** 검색 수집기(공개채널) — 켜져 있으면 누구의 연결로 도는지. */
  search: { enabled: boolean; collector_id: number | null; member: string | null; member_connected: boolean | null };
  /** 봇 수집기(초대 채널·비공개) — 봇 토큰이 있어야 켤 수 있다. */
  bot: { enabled: boolean; collector_id: number | null; available: boolean; team_ids: string[] };
  /** 호출자 본인이 Slack 을 연결해 뒀는가 — 켜기 버튼의 활성 조건. */
  me_connected: boolean;
  /** 지금 저장된 «모을 채널»(공백 구분, 비면 전체). #2243 — 화면이 토글 목록을 미리 체크하는 근거. */
  channels: string;
  /** #2243 3차 — 얼마나 자주 다시 읽는지(초, 검색 수집기 기준). */
  sync_interval_sec: number | null;
  /** #2243 3차 — 언제부터 읽는지(YYYY-MM-DD, 비면 활동이 있는 과거 전체). */
  backfill_since: string;
  /** 마지막으로 실제 읽은 때. */
  last_run: { status: string; started_at: string; finished_at: string | null } | null;
  /** 슬랙 앱이 준비됐는가 — 매니지드 = CP 릴레이, 셀프호스트 = 관리자가 등록한 Slack 앱 client(#4970, 다른 앱의 app_ready 와 같은 뜻). */
  app_ready: boolean;
}

async function memberConnected(memberId: string): Promise<boolean> {
  const r = await getMemberSecret(memberOwner(memberId), "slack_oauth", "").catch(() => null);
  return !!r?.secret;
}
async function botTeams(): Promise<string[]> {
  const rows = await listSecretsByKindPublic(SLACK_BOT_KIND).catch(() => []);
  return rows.filter((r) => r.owner === GATEWAY_OWNER && r.has_secret).map((r) => r.scope_key);
}

export async function slackCollectState(callerId: string): Promise<SlackCollectState> {
  const all = await listCollectors();
  //  (#5999) 공개채널 수집기는 구성원마다 하나 — 부른 사람의 것만 본다.
  const search = findMemberCollector(all, "slack", SEARCH_INSTANCE, callerId);
  const bot = findInstance(all, BOT_INSTANCE);
  const member = tokenSourceMember(search);
  const teams = await botTeams();
  return {
    search: {
      enabled: !!search?.enabled, collector_id: search?.id ?? null, member,
      member_connected: member ? await memberConnected(member) : null,
    },
    bot: { enabled: !!bot?.enabled, collector_id: bot?.id ?? null, available: teams.length > 0, team_ids: teams },
    me_connected: await memberConnected(callerId),
    channels: String(search?.config?.channels ?? bot?.config?.channels ?? ""),
    sync_interval_sec: search?.sync_interval_sec ?? bot?.sync_interval_sec ?? null,
    backfill_since: String(search?.config?.backfill_since ?? bot?.config?.backfill_since ?? ""),
    last_run: search?.last_run
      ? { status: search.last_run.status, started_at: search.last_run.started_at, finished_at: search.last_run.finished_at }
      : null,
    app_ready: await slackAppReady().catch(() => false),
  };
}

const orgSlackCollect: Capability = {
  name: "org_slack_collect", title: "슬랙 자료 가져오기 상태",
  description: "\"자료 가져오기\" 상태 — 공개채널 수집기(켠 관리자의 연결로 돈다 — 초대 불필요)와 봇 수집기(초대 채널·비공개)의 켜짐 여부, 봇 토큰 유무, 내 연결 여부, 슬랙 앱 준비 여부(app_ready). 토글은 org_slack_collect_set.",
  scope: "memory", input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/slack/collect"], parse: () => ({}) }] },
  handler: async (_input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    return slackCollectState(user.userId);
  },
};

const orgSlackCollectSet: Capability = {
  name: "org_slack_collect_set", title: "슬랙 자료 가져오기 켜기/끄기",
  description:
    "\"자료 가져오기\" 토글(admin). enabled=true 면 호출자의 Slack 연결(금고)로 공개채널 수집기를 만들거나 켜고(token_source=member:<나>), " +
    "봇 토큰이 있으면 봇 수집기도 함께 켠다(비공개 채널은 그 채널에서 /invite @Lively 한 것만). 토큰을 복사하지 않는다. " +
    "false 면 둘 다 끈다(삭제 아님 — 커서·자료 보존). 켜려면 호출자가 먼저 me_oauth_connect 로 Slack 을 연결해야 한다.",
  scope: "memory",
  input: {
    enabled: z.boolean().describe("true=켜기(내 연결로) · false=끄기"),
    bot: z.boolean().optional().describe("봇 수집기도 함께(기본 true — 봇 토큰이 없으면 조용히 건너뛴다)"),
    channels: z.string().optional().describe("모을 채널(채널명·id, 공백·쉼표 구분). 비우면 전체. #2243 — 화면의 채널 토글이 이 값을 보낸다"),
    sync_interval_sec: z.number().int().optional().describe(`얼마나 자주 다시 읽을지(초): ${COLLECT_INTERVALS.join(" | ")}. 생략하면 유지`),
    backfill_since: z.string().optional().describe("언제부터 읽을지(YYYY-MM-DD). 비우면 활동이 있는 과거 전체. 생략하면 유지"),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/slack/collect"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user, ctx) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = (input ?? {}) as { enabled?: unknown; bot?: unknown; channels?: unknown; sync_interval_sec?: unknown; backfill_since?: unknown };
    const interval = i.sync_interval_sec === undefined ? undefined : (normalizeInterval(i.sync_interval_sec) ?? undefined);
    const backfill = i.backfill_since === undefined ? undefined : String(i.backfill_since ?? "").trim();
    const enabled = i.enabled === true;
    //  채널 지정은 «켜기»와 독립이다 — 이미 켜진 뒤 범위만 바꾸는 경로가 정상 사용이다.
    const channels = i.channels === undefined ? undefined : String(i.channels ?? "").trim();
    const withBot = i.bot !== false;
    const actor = user.userId;
    const source = ctx?.source ?? "web";
    const all = await listCollectors();
    const search = findMemberCollector(all, "slack", SEARCH_INSTANCE, actor);
    const bot = findInstance(all, BOT_INSTANCE);
    const changed: string[] = [];

    if (!enabled) {
      if (search?.enabled) { await upsertCollector({ id: search.id, enabled: false, ...(interval ? { sync_interval_sec: interval } : {}) }, actor, source); changed.push(SEARCH_INSTANCE); }
      //  (#5999) 봇 수집기는 워크스페이스의 것이다 — 구성원이 제 수집을 끈다고 함께 꺼지지 않는다. 관리자(워크스페이스 관리 권한)가 끌 때만 끈다.
      if (bot?.enabled && withBot && (isAdmin(user) || canManageWorkspace(user))) {
        await upsertCollector({ id: bot.id, enabled: false, ...(interval ? { sync_interval_sec: interval } : {}) }, actor, source); changed.push(BOT_INSTANCE);
      }
      return { ok: true, enabled: false, changed, state: await slackCollectState(actor) };
    }

    if (!(await memberConnected(actor))) {
      throw new HttpError(400, "먼저 [가져오기 ▸ Slack] 에서 내 계정을 연결하세요 — 자료 가져오기은 그 연결로 돕니다.");
    }
    // 공개채널 수집기 — (#5999) 호출자의 것을 만들거나 켠다(구성원마다 하나 · 단위 관리). 남의 수집기를 갈아끼우지 않는다.
    await upsertCollector({
      id: search?.id, preset_key: "slack", instance_key: `${SEARCH_INSTANCE}:${actor}`,
      label: search?.label ?? `Slack — 공개 채널 (${actor})`, enabled: true,
      ...unitManagedOnSave(search),   // 새로 만들 때만 — 이미 돌던 수집기는 종전 방식 그대로 둔다
      config: { ...(search?.config ?? {}), token_source: `member:${actor}`, ...(channels === undefined ? {} : { channels }), ...(backfill === undefined ? {} : { backfill_since: backfill }) },
      note: search?.note ?? "[Slack 연결] 토글로 만들어진 수집기 — 켠 사람의 연결로 전 공개채널을 수집합니다(#1881 · #5040 초대 불필요). 토큰 칸은 비워 두세요.",
      ...(interval ? { sync_interval_sec: interval } : {}),
    }, actor, source);
    changed.push(SEARCH_INSTANCE);
    const distiller = await announceCollectEnabled("slack", actor, source);

    if (withBot) {
      const teams = await botTeams();
      if (teams.length > 0) {
        const src = teams.length === 1 ? "bot" : (bot?.config?.token_source?.startsWith("bot:") ? bot.config.token_source : `bot:${teams[0]}`);
        await upsertCollector({
          id: bot?.id, preset_key: "slack", instance_key: BOT_INSTANCE,
          label: bot?.label ?? "Slack — Lively 봇이 초대된 채널", enabled: true,
          config: { ...(bot?.config ?? {}), token_source: src, ...(channels === undefined ? {} : { channels }), ...(backfill === undefined ? {} : { backfill_since: backfill }) },
          note: bot?.note ?? "[Slack 연결] 토글로 만들어진 수집기 — Lively 봇이 초대된 채널(비공개 포함)을 수집합니다. 채널에서 /invite @Lively 로 범위를 넓히세요(#1881).",
          ...(interval ? { sync_interval_sec: interval } : {}),
        }, actor, source);
        changed.push(BOT_INSTANCE);
      }
    }
    //  (#6533) 프로비저너가 심어 둔 «토큰 붙여넣기» 빈 칸은 이제 할 일이 없다 — 남으면 수집기 설정이 «토큰을 넣어 주세요» 로 서서
    //   가져오기 화면(«모으는 중»)과 말이 갈린다. 가져오기 연결보다 먼저 생긴, 손대지 않은 칸만 지운다(org/collector-shells.ts).
    //   정리 실패가 켜기를 되돌리지 않는다 — 남은 칸은 요청 정비(collector-shell-prune)가 다시 줍는다.
    const pruned = await pruneUntouchedShells({ presetKey: "slack", actor, source })
      .then((r) => r.removed.map((x) => x.id))
      .catch((err) => { logger.warn({ err }, "슬랙 빈 수집기 칸 정리 실패(비치명 — 요청 정비가 다시 줍는다)"); return [] as number[]; });
    return { ok: true, enabled: true, changed, distiller, pruned_shells: pruned, state: await slackCollectState(actor) };
  },
};

/** 나 말고 슬랙을 연결해 둔 활성 구성원 수 — 나갔거나 꺼진 사람의 남은 칸은 세지 않는다(그 사람을 기다리느라 못 끊지 않게). */
async function otherSlackMembers(me: string): Promise<number> {
  let n = 0;
  for (const r of await listSecretsByKindPublic("slack_oauth")) {
    if (!r.has_secret || r.scope_key !== "" || !r.owner.startsWith("member:")) continue;
    const id = r.owner.slice("member:".length);
    if (id !== me && (await getMember(id))?.state === "active") n++;
  }
  return n;
}
/** 못 읽으면 던진다 — 모르는 채로 «나뿐» 이라 보면 남의 수집까지 걷는다. */
async function slackOffOf(me: string, canManage: boolean): Promise<SlackOffPlan & { others: number }> {
  const [others, own, bots, all] = await Promise.all([
    otherSlackMembers(me), getMemberSecret(memberOwner(me), "slack_oauth", ""), listSecretsByKindPublic(SLACK_BOT_KIND), listCollectors(),
  ]);
  const bot = bots.some((r) => r.owner === GATEWAY_OWNER) || all.some((c) => c.enabled && usesSlackBot(c));
  return { ...slackOffPlan({ mine: !!own?.secret, others, bot, canManage }), others };
}

const orgSlackDisconnect: Capability = {
  name: "org_slack_disconnect", title: "슬랙 연결 끊기",
  description:
    "슬랙 자료 연결을 끊는다. scope 없이 부르면 끊지 않고 어디까지 끊기는지만 준다 — scope: team(내 로그인 · 구성원 로그인과 봇으로 돌던 슬랙 수집 · 워크스페이스의 봇 연결을 모두 — 나 말고 연결한 구성원이 없고 워크스페이스를 관리할 수 있을 때) · " +
    "mine(내 로그인만) · none(끊을 것이 없음), left: 끊은 뒤 남는 것(others 다른 구성원의 연결 · bot 봇 수집). " +
    "끊으려면 받은 scope 를 그대로 보낸다 — 그사이 바뀌었으면 409. 이미 모은 자료 · 수집기와 읽은 위치 · 슬랙에 설치된 앱 · 리브와의 대화는 그대로다. ⚠ 사람이 확인한 뒤에 부른다. " +
    "REST 등가: POST /api/ui/org/slack/disconnect {scope?}.",
  //  로그인만 있으면 된다 — 자기 로그인을 지우는 일이고, 관리할 수 없는 사람도 «누가 끊을 수 있나» 를 들어야 한다. 워크스페이스의 것(team)은 핸들러가 관리 자격으로 가른다.
  scope: null, mutates: true,
  input: { scope: z.enum(["team", "mine"]).optional().describe("끊을 범위 — 앞서 받은 scope. 생략하면 보기만 한다") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/slack/disconnect"], parse: (req) => ({ scope: (req.body as { scope?: unknown } | undefined)?.scope }) }] },
  handler: async (input, user, ctx) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (user.appId || user.appServer || user.toolCeiling != null) throw new HttpError(403, "슬랙 연결은 사람이 직접 끊습니다 — 앱 · 에이전트의 토큰으로는 할 수 없습니다");
    const me = user.userId, want = (input as { scope?: unknown } | undefined)?.scope;
    const plan = await slackOffOf(me, canManageWorkspace(user));
    if (want === undefined) return { ...plan, disconnected: false };
    if (want !== "team" && want !== "mine") throw new HttpError(400, "scope 는 team · mine 중 하나입니다");
    if (plan.scope !== want) throw new HttpError(409, "그사이 슬랙 연결 상태가 바뀌었어요. 화면을 새로 열어 다시 확인해 주세요.");
    const stopped: number[] = [];
    if (want === "team") {
      //  수집기를 먼저 끈다 — 칸만 지우고 끄기가 실패하면 수집기가 «연결이 없습니다» 로 도는 채 남는다(노션 끊기와 같은 차례). 도중에 실패하면 다시 눌러 이어서 끊는다.
      //   구성원의 로그인으로 도는 것은 내 것만이 아니라 모두 끈다 — 여기서는 연결한 활성 구성원이 나뿐이라, 남은 것은 나갔거나 꺼진 사람의 것이다. 토큰을 직접 넣은 수집기는 둔다.
      for (const c of await listCollectors()) {
        if (!c.enabled || !(usesSlackBot(c) || usesSlackLogin(c))) continue;
        await upsertCollector({ id: c.id, enabled: false }, me, ctx?.source ?? "web");
        stopped.push(c.id);
      }
      for (const r of await listSecretsByKindPublic(SLACK_BOT_KIND)) if (r.owner === GATEWAY_OWNER) await deleteMemberSecret(GATEWAY_OWNER, SLACK_BOT_KIND, r.scope_key);
    }
    await deleteMemberSecret(memberOwner(me), "slack_oauth", "");   // 내 로그인으로 돌던 수집기는 이 지우기가 끈다(collector-orphans)
    logger.info({ by: me, scope: want, left: plan.left, stopped }, "슬랙 자료 연결을 끊었다");
    return { ...plan, disconnected: true, stopped };
  },
};

// 셀프호스팅용 — 이 게이트웨이의 콜백이 박힌 Slack 앱 매니페스트 + 한 클릭 생성 링크(#1881 §4). 관리탭 슬랙 셋업이 연다.
const orgSlackAppManifest: Capability = {
  name: "org_slack_app_manifest", title: "Slack 앱 매니페스트(한 클릭 생성 링크)",
  description: "이 게이트웨이의 OAuth 콜백(org_profile.gateway_url + /oauth/callback)이 redirect 로 박힌 Slack 앱 매니페스트와 api.slack.com 생성 링크. 셀프호스팅 관리자는 링크를 열어 [Create] → Client ID/Secret 만 [AI 도구 ▸ Slack ▸ OAuth 클라이언트] 에 넣으면 된다(구 7단계 → 3단계).",
  scope: "memory", input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/slack/app-manifest"], parse: () => ({}) }] },
  handler: async () => {
    const p = await getOrgProfile();
    if (!p.gateway_url) throw new HttpError(400, "게이트웨이 URL(org_profile.gateway_url)이 없어 콜백을 만들 수 없습니다 — 관리탭 ▸ 조직 정보에서 먼저 설정하세요.");
    const redirect = new URL("/oauth/callback", p.gateway_url).toString();
    const manifest = buildSlackAppManifest([redirect]);
    //  손으로 고칠 수 없는 링크라(슬랙이 막는다) 규칙을 어긴 매니페스트는 링크로 내주지 않는다 — 깨진 링크보다 실패가 낫다.
    const problems = slackManifestProblems(manifest);
    if (problems.length) throw new HttpError(500, `Slack 앱 매니페스트가 슬랙 규칙에 맞지 않습니다: ${problems.join(" · ")}`);
    return { redirect_url: redirect, manifest, create_url: slackAppCreateUrl(manifest) };
  },
};

// 매니지드 릴레이 완료(#1881 T5) — CP 가 admin 토큰으로 부른다. state 검증·저장은 브로커(completeSlackInstall). 응답에 토큰 없음.
const orgSlackOauthComplete: Capability = {
  name: "org_slack_oauth_complete", title: "슬랙 OAuth 릴레이 완료(CP 전용)",
  description: "라이블리 컨트롤플레인이 슬랙과 교환한 oauth.v2.access 응답을 이 게이트웨이의 서명 state 와 함께 넣는다. state 가 가리키는 구성원 금고에 유저 토큰을, 조직 슬롯에 봇 토큰을 저장한다. 사람이 직접 부를 일은 없다.",
  scope: "admin", input: { state: z.string().describe("이 게이트웨이가 발급한 서명 state"), access: z.record(z.unknown()).describe("슬랙 oauth.v2.access 응답 JSON 원문") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/slack/oauth-complete"], parse: (req) => req.body ?? {} }] },
  handler: async (input, user) => {
    const i = (input ?? {}) as { state?: unknown; access?: unknown };
    if (typeof i.state !== "string" || !i.state) throw new HttpError(400, "state 는 필수입니다");
    if (!i.access || typeof i.access !== "object") throw new HttpError(400, "access(슬랙 응답)는 필수입니다");
    try {
      const r = await completeSlackInstall(i.state, i.access, user?.userId ?? "cp-relay");
      return { ok: true, member: r.memberId, server: r.serverName, team_id: r.team_id };
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  },
};

export const slackConnectCapabilities: Capability[] = [orgSlackCollect, orgSlackCollectSet, orgSlackDisconnect, orgSlackAppManifest, orgSlackOauthComplete];
