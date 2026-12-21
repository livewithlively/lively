// 에이전트의 실행 계정을 묻는 자리(#6666) — 설정 화면(계정 고르기 · 주인의 동의 · 쓸 수 있는지)과 첫 인사 전 검사가 여기로 묻는다.
//  계정의 지정 · 동의를 저장하고 «지금 돌 수 있나» 를 정하는 것은 실행 코어(agent-runtime)다. 그 판정 하나를 화면 · 첫 인사 · 메신저 안내 · 실제 실행이 함께 쓴다 —
//   여기서 따로 판정하면 화면은 «쓸 수 있음» 인데 실행은 거절되는 일이 생긴다.
//  ⚠ 계정 주인은 모델 비용을 내는 사람일 뿐이다. 에이전트의 책임자 · 실행 신원 · 도구 권한을 계정 주인에게서 짐작하지 않는다.
//
//  실행 코어가 아직 꽂히지 않은 판에서는 지금의 실행 규칙 그대로 답한다: 에이전트는 워크스페이스 API 키로만 돈다(ai-runs/service submitRun).
import type { AgentAccountPort, ExecutionAvailability, Requester } from "../../agent-runtime/contract.js";

export interface AgentExecution {
  accounts: AgentAccountPort;
  availability(q: { agentKey: string | null; requester: Requester | null }): Promise<ExecutionAvailability>;
}

let connected: AgentExecution | null = null;
/** 실행 코어의 판정을 꽂는다 — 부르는 곳은 agent-runtime 의 연결 파일 하나다(여기서 스스로 꽂지 않는다). null 이면 뺀다. */
export function connectAgentExecution(x: AgentExecution | null): void { connected = x; }
/** 계정 지정 창구 — 아직 꽂히지 않았으면 null(화면은 고를 수 없는 것으로 보인다). */
export const agentAccounts = (): AgentAccountPort | null => connected?.accounts ?? null;

/**
 * 이 에이전트에 쓸 계정이 준비돼 있나. agentKey 가 없으면 기본 에이전트.
 *  묻다가 실패하면 «확인하지 못함» 으로 답한다 — 있다고도 없다고도 하지 않는다(부르는 쪽은 일을 벌이지 않는다).
 */
export async function executionAvailability(agentKey: string | null): Promise<ExecutionAvailability> {
  try {
    if (connected) return await connected.availability({ agentKey, requester: null });
    const { workspaceApiKey } = await import("../../ai-runs/live.js");
    if (await workspaceApiKey()) return { available: true, code: "ready", message: "워크스페이스 API 키로 돕니다", fix: null, until: null };
    return { available: false, code: "no_account", message: "이 에이전트는 워크스페이스 API 키로 도는데 지금은 등록된 키가 없습니다",
      fix: { who: "admin", text: "관리자가 키를 등록합니다(org_credential_set { kind: \"anthropic_api_key\" } 또는 관리 화면의 서비스 로그인)" }, until: null };
  } catch {
    return { available: false, code: "unknown", message: "에이전트를 돌릴 계정이 준비됐는지 확인하지 못했습니다", fix: null, until: null };
  }
}
