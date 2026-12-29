// 라이블리의 슬랙 앱 설치(#6668) — 관리자가 시작하고, 계정 서버가 슬랙과 교환한 응답을 넘겨주면 여기서 다리를 세운다.
//  통합 설치를 선택하면 슬랙 자료도 연결한다. 봇 토큰은 이 워크스페이스의 금고에만 둔다 — 계정 서버는 지나 보내기만 하고 적지 않는다.
//  한 슬랙 팀은 한 워크스페이스에만 이어진다(계정 서버가 지킨다): 같은 앱 · 같은 팀의 봇 토큰은 하나라, 둘에 이으면 한 글에 두 회사의 리브가 답한다.
import crypto from "node:crypto";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { prepareSlackDataInstall, signState, verifyState } from "../../org/credentials/oauth-broker.js";
import { missingAgentScopes, parseSlackAgentInstall, parseUnifiedSlackInstall } from "../../org/credentials/slack-agent-app.js";
import { relayStartUrl } from "../../org/credentials/slack-oauth.js";
import { GATEWAY_OWNER, getMemberSecretPublic, setMemberSecret } from "../../org/credentials/member-secret-store.js";
import { getOrgProfile } from "../../org/store/profile.js";
import { liveBridgeDeps, reconcileBridges } from "../../org/bridge/manager.js";
import { shortError, type BridgeInput } from "../../org/bridge/plan.js";
import { botAuthTest } from "../../org/bridge/slack/api.js";
import { DEFAULT_BRIDGE_EVENTS } from "../../org/bridge/slack/plan.js";
import { getBridge, upsertBridge } from "../../org/bridge/store.js";
import { DEFAULT_SETTINGS } from "../decide.js";
import { openInstallation } from "../installation.js";
import { installerLinkText, notReadyWhy } from "../link.js";
import { runtimePort } from "../runtime.js";
import { HELLO, HELLO_NOT_READY } from "../texts.js";
import { clearSlackInstallations } from "./installation.js";

/** state 의 쓰임 — 다른 연결의 state 를 설치에 쓰지 못한다. */
const PURPOSE = "slack-agent";
const WITH_DATA = "slack-agent-with-data";
const relay = (): string | null => process.env.SLACK_AGENT_RELAY_URL?.trim() || null;
/** 라이블리의 슬랙 앱으로 설치할 수 있는 배포인가 — 아니면 관리자가 자기 슬랙 앱을 만들어 다리로 잇는다(org_bridges 의 setup). */
export const slackAgentInstallable = (): boolean => relay() !== null;

export const slackUnified = (): boolean => slackAgentInstallable() && process.env.SLACK_UNIFIED_APP === "1";

export async function startSlackAgentInstall(memberId: string, withData = false): Promise<{ authorization_url: string }> {
  const base = relay();
  if (!base) throw new HttpError(409, "이 배포에는 라이블리의 슬랙 앱이 없습니다 — 슬랙 앱을 직접 만들어 다리로 이으세요(org_bridges 의 setup.slack_http · slack_socket)");
  if (!runtimePort()) throw new HttpError(409, "대화를 실행할 기능이 아직 연결되지 않아 설치할 수 없습니다");
  //  k 에 이 워크스페이스를 묶는다 — 설치는 시작한 워크스페이스에서만 마칠 수 있다.
  if (withData) {
    if (!slackUnified()) throw new HttpError(409, "슬랙 통합 설치가 꺼져 있습니다.");
    await prepareSlackDataInstall(memberId);
  }
  const state = signState({ m: memberId, s: withData ? WITH_DATA : PURPOSE, k: currentWorkspaceId(), n: crypto.randomBytes(16).toString("base64url") });
  const url = new URL(relayStartUrl(base, state, (await getOrgProfile()).gateway_url ?? ""));
  if (withData) url.searchParams.set("with_data", "1");
  return { authorization_url: url.toString() };
}

/** 이 팀의 다리 id — 다시 설치해도 같은 다리다. */
export const agentBridgeId = (teamId: string): string => `liv-${teamId.toLowerCase()}`;

export interface AgentInstallResult { bridge_id: string; app_id: string; team_id: string; team_name: string | null; created: boolean; missing_scopes: string[]; greeted: boolean }

/** 설치를 마친다 — state 는 이 게이트웨이가 서명한 것(누가 시작했나), access 는 슬랙 응답 원문. */
export async function completeSlackAgentInstall(stateToken: string, access: unknown, withData = false): Promise<AgentInstallResult> {
  const st = verifyState(stateToken);
  if (st.s !== (withData ? WITH_DATA : PURPOSE) || (withData && !slackUnified())) throw new HttpError(400, "슬랙 앱 설치의 요청이 아닙니다");
  if (st.k !== currentWorkspaceId()) throw new HttpError(400, "다른 워크스페이스에서 시작한 설치입니다 — 설치할 워크스페이스에서 다시 시작하세요");
  if (!runtimePort()) throw new HttpError(409, "대화를 실행할 기능이 아직 연결되지 않아 설치할 수 없습니다");
  return finishInstall(st.m, access, withData);
}

/**
 * (#6783) 구성원을 지목해 설치를 마친다 — 가입하며 슬랙에 앱을 추가한 사람은 그때 워크스페이스가 없어 서명한 state 를 받지 못했다. 누구의 설치인지는 계정 서버가
 *  구성원 id 로 말하고, 그 사람이 설치할 수 있는 사람인지는 부르는 쪽(capabilities/messenger)이 본다. 다시 불러도 같은 다리다(계정 서버가 답을 못 들으면 같은 응답을 또 보낸다).
 */
export async function installSlackAgentFor(memberId: string, access: unknown, withData: boolean): Promise<AgentInstallResult> {
  if (withData ? !slackUnified() : !slackAgentInstallable()) throw new HttpError(409, "이 배포에서는 라이블리의 슬랙 앱으로 설치할 수 없습니다");
  if (!runtimePort()) throw new HttpError(503, "대화를 실행할 기능이 아직 연결되지 않았습니다 — 잠시 뒤 다시 부르세요");
  return withData ? finishInstall(memberId, access, true, SIGNUP_INSTALL) : finishInstall(memberId, access, false);
}

/** 가입하며 슬랙에 앱을 추가한 설치의 표시(봇 토큰 칸의 meta.via) — 팀 온보딩이 앱 추가 단계를 다시 세우지 않는 근거다(org/team-onboarding/slack.ts signupInstall). */
export const SIGNUP_INSTALL = "slack_signup_install";

/** 설치의 몸통 — memberId 는 설치한 구성원, access 는 슬랙 응답 원문. */
async function finishInstall(memberId: string, access: unknown, withData: boolean, via = "slack_agent_install"): Promise<AgentInstallResult> {
  let i, data;
  try {
    if (withData) ({ agent: i, data } = parseUnifiedSlackInstall(access));
    else i = parseSlackAgentInstall(access);
  } catch (e) { throw new HttpError(400, (e as Error).message); }
  const saveData = data ? await prepareSlackDataInstall(memberId) : null;
  const bot = await botAuthTest(i.botToken, liveBridgeDeps().api).catch((e) => { throw new HttpError(502, shortError(e)); });
  if (bot.team_id !== i.team.id) throw new HttpError(400, "슬랙이 준 봇 토큰의 팀이 설치한 팀과 다릅니다");
  const id = agentBridgeId(i.team.id), prev = await getBridge(id);
  if (prev && (prev.transport !== "slack_http" || prev.slack_app?.mode !== "relay")) throw new HttpError(409, `다리 '${id}' 를 다른 용도로 쓰고 있어 설치할 수 없습니다 — 그 다리를 지운 뒤 다시 설치하세요`);
  if (withData && (bot.user_id && bot.user_id !== i.botUserId || prev && (!prev.enabled || !prev.conversation.enabled
    || prev.slack_app?.app_id !== i.appId || prev.slack_app?.team_id !== i.team.id))) {
    throw new HttpError(409, "기존 대화 설정과 일치하지 않습니다. 연결된 앱과 대화 사용 설정을 확인해 주세요.");
  }
  await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", id, { secret: i.botToken, meta: { team_id: i.team.id, team_name: i.team.name, app_id: i.appId, scope: i.scopes.join(","), via, ...(i.installer ? { installer: i.installer } : {}) } }, memberId);
  const row: BridgeInput = {
    id, transport: "slack_http", app_id: prev?.app_id ?? "", route: prev?.route ?? "", enabled: true, app_token_ref: null, webhook: null,
    bot_token_ref: { owner: GATEWAY_OWNER, kind: "slack_bridge_bot", scope_key: id },
    slack_app: { mode: "relay", app_id: i.appId, team_id: i.team.id, bot_user_id: bot.user_id ?? i.botUserId, bot_id: bot.bot_id, signing_secret_ref: null },
    conversation: { ...(prev?.conversation ?? DEFAULT_SETTINGS), enabled: true },
    events: prev?.events ?? [...DEFAULT_BRIDGE_EVENTS], places: prev?.places ?? [], bot_events: prev?.bot_events ?? false, bot_ids: prev?.bot_ids ?? [], run_as: prev?.run_as ?? null,
    run_as_human: prev?.run_as_human ?? false, agent_only: prev?.agent_only ?? true, react: prev?.react ?? null, note: prev?.note ?? `라이블리 슬랙 앱 · ${i.team.name ?? i.team.id}`,
  };
  await upsertBridge(row, memberId);
  clearSlackInstallations();
  if (saveData && data) await saveData(data);
  await reconcileBridges(undefined, { fresh: true }).catch(() => undefined);   // 다음 정비가 다시 한다
  logger.info({ bridge: id, team: i.team.id, by: memberId, again: !!prev }, "[messenger] 슬랙 앱을 설치했다");
  const greeted = !withData && i.installer ? await greet(id, i.installer, !prev?.enabled).catch((e) => { logger.warn({ bridge: id, err: shortError(e) }, "[messenger] 첫 인사를 보내지 못했다"); return false; }) : false;
  return { bridge_id: id, app_id: i.appId, team_id: i.team.id, team_name: i.team.name, created: !prev, missing_scopes: missingAgentScopes(i.scopes), greeted };
}

/**
 * 첫 인사 — 지금 일을 시작할 수 있는지 실행 코어에 물어 그대로 말한다. 까닭은 누구의 계정인지 드러나지 않는 고정 문장만 쓴다.
 *  설치한 사람이 아직 라이블리 계정과 이어지지 않았으면 연결부터 권한다(#6709) — 이메일이 다르면 첫 요청부터 막힌다. 이때는 다시 설치한 것이어도 권한다.
 */
/**
 * (#6584) 자료와 함께 설치한 리브의 첫 인사 — 팀 랜딩 온보딩이 에이전트와 대화 설정을 마친 뒤에 부른다(설치 때는 보내지 않았다).
 *  설치한 사람에게 DM 한 번이다. 채널에는 올리지 않는다. 설치한 사람을 모르면(옛 설치) 보내지 않는다.
 */
export async function greetSlackInstaller(bridgeId: string): Promise<boolean> {
  const meta = (await getMemberSecretPublic(GATEWAY_OWNER, "slack_bridge_bot", bridgeId))?.meta;
  const installer = typeof meta?.installer === "string" && /^[UW][A-Z0-9]+$/.test(meta.installer) ? meta.installer : null;
  return installer ? greet(bridgeId, installer, true) : false;
}

async function greet(bridgeId: string, installer: string, first: boolean): Promise<boolean> {
  const inst = await openInstallation(bridgeId), rt = runtimePort();
  if (!inst || !rt) return false;
  const actor = await inst.actor(installer);
  const unlinked = actor.kind === "person" && !actor.memberId && actor.standing === "colleague" ? await installerLinkText(inst, actor) : null;
  if (unlinked) { await inst.adapter.direct(installer, { text: unlinked }); return true; }
  if (!first) return false;
  const why = await notReadyWhy(rt, actor);
  // 이메일만 일치하면 개인 계정을 쓸 수 없다. 공유 계정도 없다면 본인 확인부터 안내한다.
  const confirm = why && actor.assurance === "matched" ? await installerLinkText(inst, actor) : null;
  await inst.adapter.direct(installer, { text: confirm ?? (why === null ? HELLO : HELLO_NOT_READY(why)) });
  return true;
}
