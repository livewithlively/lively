// 가져오기가 제공하는 처리기다. 공동 모듈은 이 앱이 선언한 기능만 등록한다.
import type { Install } from "../registration.js";
import { deliveryCapabilities } from "../../../capabilities/delivery.js";
import { memberAiConnectorCapabilities } from "../../../capabilities/member-ai-connectors.js";
import { memberSecretCapabilities } from "../../../capabilities/member-secret.js";
import { awsCredentialCapabilities } from "../../../capabilities/aws-credentials.js";
import { oauthConnectCapabilities } from "../../../capabilities/oauth-connect.js";
import { slackConnectCapabilities } from "../../../capabilities/slack-connect.js";
import { bridgeCapabilities } from "../../../capabilities/bridge.js";
import { messengerCapabilities } from "../../../capabilities/messenger.js";
import { notionConnectCapabilities } from "../../../capabilities/notion-connect.js";
import { githubConnectCapabilities } from "../../../capabilities/github-connect.js";
import { googleConnectCapabilities } from "../../../capabilities/google-connect.js";
import { connectStatusCapabilities } from "../../../capabilities/connect-status.js";
import { connectRegisterCapabilities } from "../../../capabilities/connect-register.js";
import { connectedFileCapabilities } from "../../../capabilities/connected-file.js";
import { memberCollectAppCapabilities } from "../../../capabilities/member-collect-apps.js";
import { channelPolicyCapabilities } from "../../../capabilities/channel-policy.js";
import "../../../capabilities/connect-autostart-wire.js";
import "../../../capabilities/connect-mcp-tools.js";

export function install({ add }: Install) {
  add(70, deliveryCapabilities);
  add(430, memberAiConnectorCapabilities);
  add(520, memberSecretCapabilities);
  add(530, awsCredentialCapabilities);
  add(550, oauthConnectCapabilities);
  add(560, slackConnectCapabilities);
  add(570, bridgeCapabilities);
  add(590, notionConnectCapabilities);
  add(600, githubConnectCapabilities);
  add(625, connectedFileCapabilities);
  add(630, memberCollectAppCapabilities);
  add(640, googleConnectCapabilities);
  add(650, connectRegisterCapabilities);
  add(660, connectStatusCapabilities);
  add(700, channelPolicyCapabilities);
  add(1080, messengerCapabilities);
}
