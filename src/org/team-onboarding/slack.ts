import { runtimePort } from "../../messenger/runtime.js";
import { agentBridgeId, SIGNUP_INSTALL, slackAgentInstallable } from "../../messenger/slack/install.js";
import type { BridgeRow } from "../bridge/plan.js";
import { listBridges } from "../bridge/store.js";
import { GATEWAY_OWNER, getMemberSecretPublic, memberOwner } from "../credentials/member-secret-store.js";
import { TEAM_BRIDGE_APP_KIND, TEAM_BRIDGE_BOT_KIND, TEAM_BRIDGE_ID } from "./plan.js";

export interface ManagedSlack {
  teamId: string | null;
  teamName: string | null;
  ready: boolean;
}

/** 자료 앱이 연결된 팀을 우선한다. 자료 연결을 건너뛴 경우 이번 관리자가 설치한 대화 앱 하나만 고를 수 있다. */
export async function managedSlack(member: string): Promise<ManagedSlack | null> {
  if (!slackAgentInstallable()) return null;
  const [app, bot, data] = await Promise.all([
    getMemberSecretPublic(GATEWAY_OWNER, TEAM_BRIDGE_APP_KIND, TEAM_BRIDGE_ID),
    getMemberSecretPublic(GATEWAY_OWNER, TEAM_BRIDGE_BOT_KIND, TEAM_BRIDGE_ID),
    getMemberSecretPublic(memberOwner(member), "slack_oauth", ""),
  ]);
  // 개별 앱을 이미 만들던 중이면 같은 앱으로 마친다.
  if (app?.has_secret || bot?.has_secret) return null;
  const ready = !!runtimePort();
  if (data?.has_secret && typeof data.meta.team_id === "string" && /^T[A-Z0-9]+$/.test(data.meta.team_id)) {
    return { teamId: data.meta.team_id, teamName: typeof data.meta.team_name === "string" ? data.meta.team_name : null, ready };
  }
  const installed = (await listBridges({ transport: "slack_http" })).filter(b => b.slack_app?.mode === "relay");
  if (!installed.length) return { teamId: null, teamName: null, ready };
  const one = installed.length === 1 ? installed[0] : null;
  const meta = one && await getMemberSecretPublic(GATEWAY_OWNER, TEAM_BRIDGE_BOT_KIND, one.id);
  const mine = meta?.has_secret && meta.updated_by === member && meta.meta.team_id === one?.slack_app?.team_id;
  return { teamId: mine ? one?.slack_app?.team_id ?? null : null, teamName: null, ready: ready && !!mine };
}

/** (#6783) 이 사람이 가입하면서 추가한 앱인가 — 앱을 열기 전에 슬랙에서 안내를 보고 허용까지 마쳤다. 온보딩은 앱 추가 단계를 다시 세우지 않고, AI 로그인이 끝나면 바로 마무리한다. */
export async function signupInstall(bridgeId: string, member: string): Promise<boolean> {
  const bot = await getMemberSecretPublic(GATEWAY_OWNER, TEAM_BRIDGE_BOT_KIND, bridgeId);
  return !!bot?.has_secret && bot.updated_by === member && bot.meta.via === SIGNUP_INSTALL;
}

/** 설치 주소로 돌아온 사실만으로 완료 처리하지 않는다. 대화하는 봇과 실제 팀이 모두 맞아야 한다. */
export function isInstalledLiv(b: BridgeRow | null, teamId: string | null): b is BridgeRow {
  return !!teamId && !!b && b.id === agentBridgeId(teamId) && b.enabled && b.transport === "slack_http"
    && b.slack_app?.mode === "relay" && b.slack_app.team_id === teamId && !!b.slack_app.app_id && b.conversation.enabled
    && b.bot_token_ref?.owner === GATEWAY_OWNER && b.bot_token_ref.kind === TEAM_BRIDGE_BOT_KIND && b.bot_token_ref.scope_key === b.id;
}
