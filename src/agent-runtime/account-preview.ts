// 로그인 파일이나 실제 자격을 열지 않고, 저장된 사실만으로 모든 실행 계정이 막혔는지 확인한다.
// 사용 가능하다고 확정하는 경로는 없다. 하나라도 미확인이면 실제 실행 시의 계정 판정을 기다린다.
import { candidates, troubleNow } from "../ai-accounts/choose.js";
import { activeHuman, oldChoice } from "../ai-accounts/live.js";
import { createPoolReader } from "../ai-accounts/pick.js";
import * as store from "../ai-accounts/store.js";
import { parseAccountSettings, serviceSeatConsented } from "../ai-runs/plan.js";
import { aiAccountRow } from "../ai-runs/store.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { askerOf, runRefOf } from "./account-plan.js";
import type { AccountTarget, Requester, RunAccountRef } from "./contract.js";
import { accountLocation } from "./live.js";

async function keyMetadata() {
  const { GATEWAY_OWNER, getMemberSecretPublic } = await import("../org/credentials/member-secret-store.js");
  const { ANTHROPIC_KEY_KIND } = await import("../ai-runs/live.js");
  const row = await getMemberSecretPublic(GATEWAY_OWNER, ANTHROPIC_KEY_KIND, "");
  return { has: !!row?.has_secret, since: row?.updated_at ? +new Date(row.updated_at) : null };
}

export const accountLimitation = "실행할 때 확인한 계정에 따라 하네스와 사용할 수 있는 도구가 달라질 수 있습니다.";
const billing: Record<RunAccountRef["kind"], string> = {
  workspace_key: "웍스 API 사용량", service_seat: "배정된 서비스 계정의 사용량", member: "요청자의 AI 계정 사용량",
};

// 실제 계정 선택기는 옛 설정을 이전하고 로그인 상태를 확인한다. 여기서는 비용을 부담할 수 있는 종류만 읽는다.
async function possibleBilling(agentKey: string, requester: Requester, target?: AccountTarget) {
  if (!target) return null;
  const asker = askerOf(requester);
  const legacy = parseAccountSettings(await aiAccountRow());
  // 실제 후보 조회는 옛 공용 구독을 이전할 수도 있다. 미리보기에서는 이전하거나 없다고 가정하지 않는다.
  if (!legacy.shared_moved_at && legacy.shared_subscriptions?.length) return null;
  let metadata: ReturnType<typeof keyMetadata> | undefined;
  const workspaceKey = () => metadata ??= keyMetadata();
  const readPools = createPoolReader({
    ownedRows: id => store.ownedRows(id), assignedRows: key => store.assignedRows({ agentKey: key }),
    workspaceRows: () => store.workspaceRows(), keysSetting: key => store.keysSetting(key),
    oldChoice, activeHuman, workspaceKey,
    // 이전 방식의 공용 계정은 두 동의가 살아 있어도 실행 단계의 추가 검사를 받아야 한다.
    seatOn: async member => serviceSeatConsented(legacy, member) && await activeHuman(member),
  });
  const { provider, modelUnset, place } = await accountLocation(agentKey, target);
  const { pools, keys } = await readPools({ agentKey, asker });
  const autoPersonal = modelUnset && target.builtin !== false && requester.trigger === "message"
    && asker.kind === "person" && !!asker.memberId && agentKey === (await readDefaultAgent())?.key;
  const scheduleBy = requester.trigger === "schedule" ? requester.createdBy : null;
  const list = candidates(pools, { asker, provider, keys, autoPersonal, place, scheduleBy });
  const kinds = new Set<RunAccountRef["kind"]>();
  for (const candidate of list) {
    const { account } = candidate;
    const block = await store.blockOf(account);
    if (account.kind === "key") {
      const key = await workspaceKey();
      if (!key.has) continue;
      if (key.since !== null && block.refusedAt !== null && key.since > block.refusedAt) block.refusedAt = null;
    }
    const status = troubleNow({ ...block, present: null }, Date.now());
    if (!status || status.code === "unknown") kinds.add(runRefOf(candidate).kind);
  }
  return [...kinds];
}

export async function previewAccount(agentKey: string, requester: Requester, target?: AccountTarget) {
  const kinds = await possibleBilling(agentKey, requester, target).catch(() => null);
  const blocked = kinds?.length === 0;
  const cost = blocked ? "사용할 수 있는 AI 계정이 없습니다."
    : kinds?.length === 1 ? `실행할 수 있으면 ${billing[kinds[0]!]}을 따릅니다.`
    : "비용은 실행 시 선택한 AI 계정의 사용량을 따릅니다.";
  return { blocked, cost };
}
