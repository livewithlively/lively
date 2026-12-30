// 로그인 파일이나 실제 자격을 열지 않고, 저장된 사실만으로 모든 실행 계정이 막혔는지 확인한다.
// 사용 가능하다고 확정하는 경로는 없다. 하나라도 미확인이면 실제 실행 시의 계정 판정을 기다린다.
import { candidates, troubleNow } from "../ai-accounts/choose.js";
import { activeHuman, oldChoice } from "../ai-accounts/live.js";
import { createPoolReader } from "../ai-accounts/pick.js";
import * as store from "../ai-accounts/store.js";
import { parseAccountSettings, serviceSeatConsented } from "../ai-runs/plan.js";
import { aiAccountRow } from "../ai-runs/store.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { askerOf } from "./account-plan.js";
import type { AccountTarget, Requester } from "./contract.js";
import { accountLocation } from "./live.js";

async function keyMetadata() {
  const { GATEWAY_OWNER, getMemberSecretPublic } = await import("../org/credentials/member-secret-store.js");
  const { ANTHROPIC_KEY_KIND } = await import("../ai-runs/live.js");
  const row = await getMemberSecretPublic(GATEWAY_OWNER, ANTHROPIC_KEY_KIND, "");
  return { has: !!row?.has_secret, since: row?.updated_at ? +new Date(row.updated_at) : null };
}

export async function allMessageAccountsBlocked(agentKey: string, requester: Requester, target?: AccountTarget): Promise<boolean> {
  if (!target) return false;
  const asker = askerOf(requester);
  const legacy = parseAccountSettings(await aiAccountRow());
  // 실제 후보 조회는 옛 공용 구독을 이전할 수도 있다. 미리보기에서는 이전하거나 없다고 가정하지 않는다.
  if (!legacy.shared_moved_at && legacy.shared_subscriptions?.length) return false;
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
  const list = candidates(pools, { asker, provider, keys, autoPersonal, place });
  for (const { account } of list) {
    const block = await store.blockOf(account);
    if (account.kind === "key") {
      const key = await workspaceKey();
      if (!key.has) continue;
      if (key.since !== null && block.refusedAt !== null && key.since > block.refusedAt) block.refusedAt = null;
    }
    const status = troubleNow({ ...block, present: null }, Date.now());
    if (!status || status.code === "unknown") return false;
  }
  return true;
}
