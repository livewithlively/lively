// 에이전트의 작업을 노드(사람이 연결한 컴퓨터)에 띄우고 걷는 자리(#6667) — 에이전트 설정이 «이 컴퓨터에서» 라고 정했을 때만 온다.
//  판 · 첫 말 · 박동 · 결과는 작업 컨테이너와 같다(service.ts). 다른 것은 판을 세우는 곳뿐이다: 노드 에이전트에게 띄우라고 하고(node/job-pane), 판은 게이트웨이의 바깥 주소로 말한다.
//  그 컴퓨터가 꺼져 있으면 멈추고 알린다 — 다른 곳에서 돌리지 않는다.
import type { AgentJobRow } from "./store.js";
import type { PaneView } from "./surface.js";
import { JobLaunchError } from "./launch.js";
import { JOB_SESSION_ID_RE, agentOfFolder } from "./plan.js";
import { JOB_DIR_PLACEHOLDER, RUNNER_GATEWAY_URL } from "./runner.js";
import { nodeOpenTo, type NodeAccessFacts } from "../node/node-access.js";

export interface NodeLaunchDeps {
  rpc(nodeId: string, op: "runJob" | "stopJob", args: Record<string, unknown>): Promise<unknown>;
  gatewayUrl(): Promise<string | null>;
  workspace(): string | null;
  /** 지금도 이 작업을 그 컴퓨터에서 돌려도 되나 — 접수 뒤 줄을 서는 사이 공유가 풀리거나 주인 · 책임자가 바뀌었을 수 있다. 안 되면 까닭. */
  refusal(job: AgentJobRow, nodeId: string, agentKey: string): Promise<string | null>;
}
export const NODE_OFF = "이 에이전트가 도는 컴퓨터가 연결돼 있지 않습니다";
export const NODE_OLD = "이 에이전트가 도는 컴퓨터의 라이블리가 옛 판입니다 — 그 컴퓨터에서 lively update 를 해 주세요";

export async function launchNodeJob(job: AgentJobRow, bootSecret: string, o: { nodeId: string; agentKey: string }, d: NodeLaunchDeps): Promise<{ container: string }> {
  const sid = job.session_id;
  if (!sid || !JOB_SESSION_ID_RE.test(sid)) throw new JobLaunchError("세션 id 가 없는 작업입니다");
  //  작업 폴더의 이름만 읽는다 — 그 컴퓨터의 어디인지는 노드가 정한다. 이 구간만의 빈 폴더에서 도는 작업이면 앱 폴더가 적혀 있다(folder = null).
  const folder = agentOfFolder(job.cwd);
  if (folder && folder.agentKey !== o.agentKey) throw new JobLaunchError("이 작업의 폴더가 그 에이전트의 것이 아닙니다");
  const no = await d.refusal(job, o.nodeId, o.agentKey);
  if (no) throw new JobLaunchError(no);
  const gatewayUrl = await d.gatewayUrl();
  if (!gatewayUrl) throw new JobLaunchError("게이트웨이의 바깥 주소를 몰라 그 컴퓨터에서 띄울 수 없습니다 — 관리 화면의 워크스페이스 주소를 정해 주세요");
  try { await d.rpc(o.nodeId, "runJob", { jobId: job.id, sessionId: sid, boot: bootSecret, gatewayUrl, workspace: d.workspace(), agentKey: o.agentKey, conversation: folder?.conversation ?? null, label: job.label }); }
  catch (e) {
    const why = String((e as Error)?.message ?? e).split(bootSecret).join("***").slice(0, 300);
    if (/^node-unsupported-op:/.test(why)) throw new JobLaunchError(NODE_OLD);
    //  꺼져 있음 · 연결이 잠깐 끊김(배포 · 네트워크)은 가르지 못한다 — 몇 번 더 해 보고, 그래도 안 되면 이 까닭으로 끝난다.
    throw new JobLaunchError(/node-offline/.test(why) ? NODE_OFF : `그 컴퓨터에서 판을 띄우지 못했습니다 — ${why}`, true);
  }
  return { container: `${o.nodeId}:${sid}` };
}
export const killNodeJob = async (sessionId: string, nodeId: string, d: Pick<NodeLaunchDeps, "rpc">): Promise<void> => { await d.rpc(nodeId, "stopJob", { sessionId }); };
/** 판이 보는 자리. inside(내 컴퓨터의 격리 실행 #6707)면 중앙의 작업 컨테이너와 같다: 에이전트의 폴더에서, 컨테이너 안의 주소로 말한다. */
export async function nodePaneView(d: Pick<NodeLaunchDeps, "gatewayUrl">, inside: string | null = null): Promise<PaneView> {
  if (inside) return { cwd: inside, gateway: RUNNER_GATEWAY_URL, workspace: null };
  const gateway = await d.gatewayUrl();
  if (!gateway) throw new Error("게이트웨이의 바깥 주소를 모릅니다");
  return { cwd: JOB_DIR_PLACEHOLDER, gateway: gateway.replace(/\/+$/, ""), workspace: null };
}

/**
 * (순수) 이 에이전트의 이 구간을 그 컴퓨터에서 돌려도 되나 — 안 되면 까닭.
 *  · 컴퓨터는 그 에이전트의 책임자가 주인이거나 함께 쓰는 노드여야 한다(남의 컴퓨터에서 셸을 돌리지 않는다).
 *  · 모델 계정의 토큰은 그 컴퓨터의 주인이 볼 수 있다 — 주인이 있는 로그인은 그 주인의 컴퓨터로만, 주인이 없는 워크스페이스 로그인은 관리자의 컴퓨터로만 보낸다. 공용 키는 중계를 지나 키가 나가지 않는다.
 */
export function nodeRunRefusal(node: (NodeAccessFacts & { enabled?: boolean; session_host?: boolean }) | null, o: { sponsor: string | null; account: { kind: string; memberId?: string | null }; ownerIsAdmin: boolean }): string | null {
  if (!node) return "이 에이전트에 정해 둔 컴퓨터가 없어졌어요. 에이전트 설정에서 다시 골라 주세요.";
  if (node.enabled === false || node.session_host === true) return "이 에이전트에 정해 둔 컴퓨터를 지금은 쓸 수 없어요. 에이전트 설정에서 다시 골라 주세요.";
  if (!nodeOpenTo(node, o.sponsor ?? "")) return "이 에이전트의 책임자가 쓸 수 있는 컴퓨터가 아니에요. 에이전트 설정에서 다시 골라 주세요.";
  if (o.account.kind === "workspace_key") return null;
  if (o.account.kind === "member" && o.account.memberId !== node.owner_member) return "개인 계정으로 도는 에이전트는 그 계정 주인의 컴퓨터에서만 돌 수 있어요.";
  if (o.account.kind !== "member" && !o.ownerIsAdmin) return "사람이 주인이 아닌 워크스페이스 계정은 관리자의 컴퓨터에서만 쓸 수 있어요.";
  return null;
}
