// 컴퍼니 브레인가 제공하는 처리기다. 공동 모듈은 이 앱이 선언한 기능만 등록한다.
import type { Install } from "../registration.js";
import { contextCapabilities } from "../../../capabilities/context.js";
import { deliveryCapabilities } from "../../../capabilities/delivery.js";
import { domainmapCurationCapabilities } from "../../../capabilities/domainmap-curation.js";
import { domainmapIngestCapabilities } from "../../../capabilities/domainmap-ingest.js";
import { categoryCapabilities } from "../../../capabilities/categories.js";
import { knowledgeCapabilities } from "../../../capabilities/knowledge.js";
import { knowledgeReviewCapabilities } from "../../../capabilities/product-review.js";
import { sourceCapabilities } from "../../../capabilities/source.js";
import { projectV6Capabilities } from "../../../capabilities/projects-v6.js";
import { feedTargetCapabilities } from "../../../capabilities/feed-targets.js";
import { mappingCapabilities } from "../../../capabilities/mapping.js";
import { collectRunCapabilities } from "../../../capabilities/collect-run.js";
import { collectUnitCapabilities } from "../../../capabilities/collect-units.js";
import { memberAiConnectorCapabilities } from "../../../capabilities/member-ai-connectors.js";
import { recallCapabilities } from "../../../capabilities/recall.js";
import { slackConnectCapabilities } from "../../../capabilities/slack-connect.js";
import { notionConnectCapabilities } from "../../../capabilities/notion-connect.js";
import { googleConnectCapabilities } from "../../../capabilities/google-connect.js";
import { memberCollectAppCapabilities } from "../../../capabilities/member-collect-apps.js";

export function install({ add }: Install) {
  add(30, contextCapabilities);
  add(40, domainmapCurationCapabilities);
  add(60, domainmapIngestCapabilities);
  add(70, deliveryCapabilities);
  add(90, categoryCapabilities);
  add(110, knowledgeCapabilities);
  add(111, knowledgeReviewCapabilities);
  add(120, sourceCapabilities);
  add(130, projectV6Capabilities);
  add(300, feedTargetCapabilities);
  add(330, mappingCapabilities);
  add(410, collectRunCapabilities);
  add(420, collectUnitCapabilities);
  add(430, memberAiConnectorCapabilities);
  add(510, recallCapabilities);
  add(560, slackConnectCapabilities);
  add(590, notionConnectCapabilities);
  add(630, memberCollectAppCapabilities);
  add(640, googleConnectCapabilities);
}
