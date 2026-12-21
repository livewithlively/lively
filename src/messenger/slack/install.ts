// 라이블리의 슬랙 앱 설치(#6668) — 관리자가 시작하고, 계정 서버가 슬랙과 교환한 응답을 넘겨주면 여기서 다리를 세운다.
//  봇 권한만 받는다(개인 자료를 읽는 [Slack 연결] 과 앱도 동의도 따로다). 봇 토큰은 이 워크스페이스의 금고에만 둔다 — 계정 서버는 지나 보내기만 하고 적지 않는다.
//  한 슬랙 팀은 한 워크스페이스에만 이어진다(계정 서버가 지킨다): 같은 앱 · 같은 팀의 봇 토큰은 하나라, 둘에 이으면 한 글에 두 회사의 리브가 답한다.
import crypto from "node:crypto";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { signState, verifyState } from "../../org/credentials/oauth-broker.js";
import { missingAgentScopes, parseSlackAgentInstall } from "../../org/credentials/slack-agent-app.js";
import { relayStartUrl } from "../../org/credentials/slack-oauth.js";
import { GATEWAY_OWNER, setMemberSecret } from "../../org/credentials/member-secret-store.js";
import { getOrgProfile } from "../../org/store/profile.js";
import { liveBridgeDeps, reconcileBridges } from "../../org/bridge/manager.js";
import { shortError, type BridgeInput } from "../../org/bridge/plan.js";
import { botAuthTest } from "../../org/bridge/slack/api.js";
import { DEFAULT_BRIDGE_EVENTS } from "../../org/bridge/slack/plan.js";
import { getBridge, upsertBridge } from "../../org/bridge/store.js";
import { DEFAULT_SETTINGS } from "../decide.js";
import { openInstallation } from "../installation.js";
import { runtimePort } from "../runtime.js";
import { accountText, HELLO, HELLO_NOT_READY, SORRY } from "../texts.js";
import { clearSlackInstallations } from "./installation.js";

/** state 의 쓰임 — 다른 연결의 state 를 설치에 쓰지 못한다. */
const PURPOSE = "slack-agent";
const relay = (): string | null => process.env.SLACK_AGENT_RELAY_URL?.trim() || null;
/** 라이블리의 슬랙 앱으로 설치할 수 있는 배포인가 — 아니면 관리자가 자기 슬랙 앱을 만들어 다리로 잇는다(org_bridges 의 setup). */
export const slackAgentInstallable = (): boolean => relay() !== null;

export async function startSlackAgentInstall(memberId: string): Promise<{ authorization_url: string }> {
  const base = relay();
  if (!base) throw new HttpError(409, "이 배포에는 라이블리의 슬랙 앱이 없습니다 — 슬랙 앱을 직접 만들어 다리로 이으세요(org_bridges 의 setup.slack_http · slack_socket)");
  if (!runtimePort()) throw new HttpError(409, "대화를 실행할 기능이 아직 연결되지 않아 설치할 수 없습니다");
  //  k 에 이 워크스페이스를 묶는다 — 서명 열쇠는 한 게이트웨이의 모든 워크스페이스가 같이 쓴다. 묶지 않으면 남이 제 요청의 돌아갈 주소만 바꿔 자기 슬랙을 이 워크스페이스에 붙인다.
  const state = signState({ m: memberId, s: PURPOSE, k: currentWorkspaceId(), n: crypto.randomBytes(16).toString("base64url") });
  return { authorization_url: relayStartUrl(base, state, (await getOrgProfile()).gateway_url ?? "") };
}

/** 이 팀의 다리 id — 다시 설치해도 같은 다리다. */
export const agentBridgeId = (teamId: string): string => `liv-${teamId.toLowerCase()}`;

export interface AgentInstallResult { bridge_id: string; app_id: string; team_id: string; team_name: string | null; created: boolean; missing_scopes: string[]; greeted: boolean }

/** 설치를 마친다 — state 는 이 게이트웨이가 서명한 것(누가 시작했나), access 는 슬랙 응답 원문. */
export async function completeSlackAgentInstall(stateToken: string, access: unknown): Promise<AgentInstallResult> {
  const st = verifyState(stateToken);
  if (st.s !== PURPOSE) throw new HttpError(400, "슬랙 앱 설치의 요청이 아닙니다");
  if (st.k !== currentWorkspaceId()) throw new HttpError(400, "다른 워크스페이스에서 시작한 설치입니다 — 설치할 워크스페이스에서 다시 시작하세요");
  if (!runtimePort()) throw new HttpError(409, "대화를 실행할 기능이 아직 연결되지 않아 설치할 수 없습니다");
  let i;
  try { i = parseSlackAgentInstall(access); } catch (e) { throw new HttpError(400, (e as Error).message); }
  const bot = await botAuthTest(i.botToken, liveBridgeDeps().api).catch((e) => { throw new HttpError(502, shortError(e)); });
  if (bot.team_id !== i.team.id) throw new HttpError(400, "슬랙이 준 봇 토큰의 팀이 설치한 팀과 다릅니다");
  const id = agentBridgeId(i.team.id), prev = await getBridge(id);
  if (prev && (prev.transport !== "slack_http" || prev.slack_app?.mode !== "relay")) throw new HttpError(409, `다리 '${id}' 를 다른 용도로 쓰고 있어 설치할 수 없습니다 — 그 다리를 지운 뒤 다시 설치하세요`);
  await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", id, { secret: i.botToken, meta: { team_id: i.team.id, team_name: i.team.name, app_id: i.appId, scope: i.scopes.join(","), via: "slack_agent_install" } }, st.m);
  const row: BridgeInput = {
    id, transport: "slack_http", app_id: prev?.app_id ?? "", route: prev?.route ?? "", enabled: true, app_token_ref: null, webhook: null,
    bot_token_ref: { owner: GATEWAY_OWNER, kind: "slack_bridge_bot", scope_key: id },
    slack_app: { mode: "relay", app_id: i.appId, team_id: i.team.id, bot_user_id: bot.user_id ?? i.botUserId, bot_id: bot.bot_id, signing_secret_ref: null },
    conversation: { ...(prev?.conversation ?? DEFAULT_SETTINGS), enabled: true },
    events: prev?.events ?? [...DEFAULT_BRIDGE_EVENTS], places: prev?.places ?? [], bot_events: prev?.bot_events ?? false, bot_ids: prev?.bot_ids ?? [], run_as: prev?.run_as ?? null,
    run_as_human: prev?.run_as_human ?? false, agent_only: prev?.agent_only ?? true, react: prev?.react ?? null, note: prev?.note ?? `라이블리 슬랙 앱 · ${i.team.name ?? i.team.id}`,
  };
  await upsertBridge(row, st.m);
  clearSlackInstallations();
  await reconcileBridges(undefined, { fresh: true }).catch(() => undefined);   // 다음 정비가 다시 한다
  logger.info({ bridge: id, team: i.team.id, by: st.m, again: !!prev }, "[messenger] 슬랙 앱을 설치했다");
  const greeted = i.installer && !prev?.enabled ? await greet(id, i.installer).catch((e) => { logger.warn({ bridge: id, err: shortError(e) }, "[messenger] 첫 인사를 보내지 못했다"); return false; }) : false;
  return { bridge_id: id, app_id: i.appId, team_id: i.team.id, team_name: i.team.name, created: !prev, missing_scopes: missingAgentScopes(i.scopes), greeted };
}

/** 첫 인사 — 지금 일을 시작할 수 있는지 실행 코어에 물어 그대로 말한다. 까닭은 누구의 계정인지 드러나지 않는 고정 문장만 쓴다. */
async function greet(bridgeId: string, installer: string): Promise<boolean> {
  const inst = await openInstallation(bridgeId), rt = runtimePort();
  if (!inst || !rt) return false;
  const a = await rt.availability({ agentKey: null, requester: null });
  await inst.adapter.direct(installer, { text: a.available ? HELLO : HELLO_NOT_READY(accountText(a.code) ?? SORRY) });
  return true;
}
