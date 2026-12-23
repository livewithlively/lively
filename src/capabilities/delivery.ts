// delivery(전달/관리) capabilities — workflow-std 흡수의 게이트웨이 표면.
// 비개발자 관리자가 org-content(강제규칙·회사맥락·메모리·구성원·게이트웨이주소)를 웹에서 편집/발행하고
// 구성원 토큰을 발급한다. admin/runtime scope — REST(웹) + MCP(에이전트) 양쪽 노출(#549).
//  과거엔 expose.mcp=false 로 에이전트를 원천 차단했으나(정책 변경 금지), 에이전트가 관리탭 기능을 직접
//  다뤄야 하는 상황이 실제로 생겨 MCP 로도 연다(#549). 안전판은 유지된다:
//   ① 회수 가능한 DB 토큰만(B5: 정적 토큰은 admin/runtime 거부 — web.ts:85, MCP 는 sanitize 로 admin scope 자체 제거),
//   ② 유효 scope = intersection(토큰, 멤버 LIVE) — 강등·퇴사 즉시 무효(store.ts computeEffectiveScopes),
//   ③ 모든 쓰기는 org_content_audit 에 누가(actor_kind: 사람/AI)·경로(channel: mcp/web)·before/after 감사(조회: org_audit_list).
// 모든 응답에 '구성원에게 미치는 효과'(meaning) 가이드를 함께 실어 UI 가 의미를 인지시킨다.
// 도메인 분할(#1313 R26): op 정의는 ./delivery/*.ts 에 있고, 여기는 **현 표면 순서 그대로**의 concat 조립자다.
//  (tools/list 순서가 표면 스냅샷에 잡히므로 아래 spread 순서를 바꾸지 마라.)
import type { Capability } from "./types.js";
import { overviewCapabilities } from "./delivery/overview.js";
import { orgContentReadCapabilities, orgContentCapabilities } from "./delivery/org-content.js";
import { membersReadCapabilities, membersCapabilities } from "./delivery/members.js";
import { tokensReadCapabilities, tokenMintCapabilities, deviceAuthCapabilities, tokenRevokeCapabilities, oauthClientCapabilities } from "./delivery/tokens-devices.js";
import { connectorsReadCapabilities, connectorsCapabilities, connectorMembersCapabilities } from "./delivery/connectors.js";
import { collectorsReadCapabilities, collectorsCapabilities } from "./delivery/collectors.js"; // #1419 T1 — 수집기 n개 축
import { classifiersCapabilities } from "./delivery/classifiers.js"; // #1419 T4 — 분류기 n개 축
import { managersCapabilities } from "./delivery/managers.js"; // #1419 T5 — 관리기 4종 + 발견 큐
import { pipelineCapabilities } from "./delivery/pipeline.js"; // #1419 T6 — 파이프라인 현황 한 번에
import { livCapabilities } from "./delivery/liv.js"; // #1631 — 리브 홈 현황(모드 + 지금 손볼 것)
import { livChatCapabilities } from "./delivery/liv-chat.js"; // #1631 · #4032 · #4970 — 리브 세션 찾기 · 리브에게 일 맡기기(입구 하나 — 레일 [리브] · [연결할게요] · [연결 도와줘]) · 물음 접기
import { connectRunCapabilities } from "./delivery/connect-run.js"; // #5999 — 가져오기에 일 맡기기(리브 좌표 대신 가져오기 세션 — 멈췄으면 새로 연다)
import { welcomeCapabilities } from "./delivery/welcome.js";       // #1813 — 처음 설정(#/welcome)의 실측·LLM 분석·반영
import { projectChatCapabilities } from "./delivery/project-chat.js"; // #1757 — 프로젝트 화면의 리브 대화(프로젝트 폴더에서 한 턴)
import { meProfileCapabilities, meSelfCapabilities } from "./delivery/me-self.js";
import { meAccountDeleteCapabilities } from "./delivery/me-account-delete.js";   // #1876 탈퇴를 앱 안에서
import { gitCredentialCapabilities } from "./delivery/git-credentials.js";
import { runtimeConfigCapabilities } from "./delivery/runtime-config.js";
import { autoRunsCapabilities } from "./delivery/auto-runs.js";   // #4172 — 맥락 관리 ▸ 현황 「자동 실행」 패널
import { boxStatusCapabilities } from "./delivery/box-status.js";
import { workspaceCapabilities } from "./delivery/workspace.js";
import { embeddingsCapabilities } from "./delivery/embeddings.js";
import { mcpServersCapabilities } from "./delivery/mcp-servers.js";
import { ingestDistillersCapabilities } from "./delivery/ingest-distillers.js";
import { ingestPolicyCapabilities } from "./delivery/ingest-policies.js";
import { hooksCapabilities } from "./delivery/hooks.js";
import { toolsCapabilities } from "./delivery/tools.js";
import { canaryCapabilities } from "./delivery/canary.js";
import { harnessAssetsCapabilities } from "./delivery/harness-assets.js";
import { harnessRulesCapabilities } from "./delivery/harness-rules.js";   // #6666 신원별 배정
import { dbSourcesCapabilities } from "./delivery/db-sources.js";
import { auditCapabilities } from "./delivery/audit.js";
import { workspaceLinkCapabilities } from "./delivery/workspace-link.js"; // #1750 — 연결한 팀 워크스페이스 + 개인→팀 승격
import { workspaceRegistryCapabilities } from "./delivery/workspace-registry.js"; // #1750 S1 — 셀프호스트 다중 워크스페이스 CRUD
export { resolveHookSource, resolveHookMatcher } from "./delivery/hooks.js"; // hook-source-resolve.test.ts 계약

export const deliveryCapabilities: Capability[] = [
  ...overviewCapabilities,
  ...orgContentReadCapabilities,
  ...membersReadCapabilities,
  ...tokensReadCapabilities,
  ...connectorsReadCapabilities,
  ...collectorsReadCapabilities,
  ...orgContentCapabilities,
  ...membersCapabilities,
  ...tokenMintCapabilities,
  ...meProfileCapabilities,
  ...meAccountDeleteCapabilities,
  ...deviceAuthCapabilities,
  ...meSelfCapabilities,
  ...gitCredentialCapabilities,
  ...tokenRevokeCapabilities,
  ...oauthClientCapabilities,   // #1473 T2 — OAuth 클라이언트 사전등록(static)·목록·해제
  ...runtimeConfigCapabilities,
  ...autoRunsCapabilities,
  ...boxStatusCapabilities,
  ...workspaceCapabilities,
  ...embeddingsCapabilities,
  ...mcpServersCapabilities,
  ...connectorsCapabilities,
  ...collectorsCapabilities,
  ...ingestPolicyCapabilities,
  ...ingestDistillersCapabilities,
  ...classifiersCapabilities,
  ...managersCapabilities,
  ...pipelineCapabilities,
  ...livCapabilities,
  ...livChatCapabilities,
  ...connectRunCapabilities,
  ...welcomeCapabilities,
  ...projectChatCapabilities,
  ...connectorMembersCapabilities,
  ...hooksCapabilities,
  ...toolsCapabilities,
  ...canaryCapabilities, // #1657: 상류 회귀 자동탐지(카나리) — 프로브 정의·현황·실행
  ...harnessAssetsCapabilities,
  ...harnessRulesCapabilities,
  ...dbSourcesCapabilities,
  ...auditCapabilities,
  ...workspaceLinkCapabilities, // #1750 — 연결한 워크스페이스 목록·등록·해제 + 승격(요청 큐·승인) — 맨 끝(표면 순서 보존)
  ...workspaceRegistryCapabilities, // #1750 S1 — 셀프호스트 다중 워크스페이스 셀프서브 CRUD(활성화·만들기·명부)
];
