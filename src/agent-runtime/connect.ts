// 대화 · 실행의 연결(#6667) — 신원과 승인(#6666 v6/record) · 메신저(#6668 messenger) · 실행 코어를 이 한 곳에서 잇는다. 부팅(index.ts)이 HTTP 를 듣기 전에 한 번 부른다:
//  먼저 온 이벤트가 종전 경로로 가면 «이미 받음» 으로 적혀 대화로는 다시 오지 않는다.
//  각 모듈은 스스로 꽂지 않는다. 여기서 빠진 자리는 닫혀 있다(ports.closedPolicy) — 정책 없이 도는 실행이 생기지 않는다.
//  이었다고 새 길이 켜지는 것은 아니다. 켜고 끄는 것은 다리마다의 «대화 방식» 이고(org_bridge_set), 끄면 그 다리는 종전 경로로 돈다.
import { agentAccounts, agentRuntime, connectDefaultAgent } from "./live.js";
import { registerAppFunction, registerMessenger, registerPolicy } from "./ports.js";
import { LIVELY } from "./runtime.js";
import { isTerminalKind } from "./contract.js";

export async function connectAgentRuntime(): Promise<void> {
  const [{ agentPolicyPort }, { onAccessDecided }, { connectAgentExecution }, { readDefaultAgent }, messenger, accounts, runtime] = await Promise.all([
    import("../v6/record/policy.js"), import("../v6/record/access.js"), import("../v6/record/agent-account.js"), import("../v6/record/default-agent.js"), import("../messenger/index.js"), agentAccounts(), agentRuntime(),
  ]);
  registerPolicy(agentPolicyPort);
  //  도는 에이전트가 모자란 권한을 청했다 → 그 실행을 기다리게 하고 정할 사람에게 묻는다.
  agentPolicyPort.onApprovalRequested(async (runId, ask) => { await runtime.askApproval(runId, ask); });
  //  메신저가 아니라 웹의 판정함에서 정했다 → 기다리던 실행을 잇는다. 기한이 지난 것은 알려 오지 않는다 — 실행 코어의 정비가 그 물음을 닫는다.
  onAccessDecided(async (_runId, approvalId, r) => {
    if (r.status === "granted") await runtime.approvalDecided(approvalId, r.choice);
    else if (r.status === "denied") await runtime.approvalDecided(approvalId, "deny");
  });
  connectDefaultAgent(async () => (await readDefaultAgent())?.key ?? null);
  connectAgentExecution({ accounts: accounts.port, availability: async (q) => (await accounts.judge(q)).availability });
  for (const m of messenger.messengerPorts) registerMessenger(m);
  // 메신저가 없는 업무도 완료 사건을 통해 원래 맡긴 쪽에 결과를 연결한다.
  // 책임자 알림을 켰다면 같은 사건 번호로 이력을 안내한다.
  registerMessenger({ system: LIVELY, deliver: async (_to, e) => {
    if (!isTerminalKind(e.kind)) return;
    const [{ onAgentRunEnded }, { liveAiRunDeps }] = await Promise.all([import("../ai-runs/agent-handle.js"), import("../ai-runs/live.js")]);
    await onAgentRunEnded(e.runId, await liveAiRunDeps());
    if (e.kind==="completed") await (await import("./work-delivery.js")).notifyWorkResult(e.runId);
    await (await import("./review-request.js")).notifyReviewEnded(e.runId);
  } });
  for (const f of messenger.messengerFunctions) registerAppFunction(f);
  messenger.connectRuntime(runtime);
}
