// 떠 있는 세션이 도는 컴퓨터의 모델 목록(게이트웨이 전용) — 모델 바꾸기 · AI 전환 · 리브의 2턴이 쓴다.
import { guestOf } from "../node/guest.js";
import { getNode } from "../node/store.js";
import type { LivelyUser } from "../context.js";
import type { Harness } from "./catalog.js";
import type { ModelMenu } from "./harness-models.js";
import { canAskModels, knownMenu, lentCodexMenu, menuAtSeat } from "./member-model-menus.js";

/**
 * #5962 떠 있는 세션이 도는 컴퓨터의 그 하네스 모델 목록 — 노드면 그 노드의 보고, 중앙이면 세션 주인의 자리. 목록을 모르면 null(카탈로그 그대로).
 *  want = 고르려는 모델. askIn = 그 세션의 id — 주면, 아는 목록이 없거나 오래됐을 때 그 세션의 자리에서 도구에게 묻는다.
 */
export async function sessionModelMenu(h: Pick<Harness, "key" | "bin">, nodeId: string, owner: string | null | undefined, want: string, askIn = ""): Promise<ModelMenu | null> {
  const harnessKey = h.key;
  if (!canAskModels(harnessKey)) return null;
  if (nodeId) {
    const { nodeModelMenus } = await import("../node/registry.js");
    const local = nodeModelMenus(nodeId)?.[harnessKey];
    if (local || !owner || harnessKey !== "codex") return local ?? null;
    const n = await getNode(nodeId);
    if (!n || n.owner_member !== owner || !n.agent_caps?.includes("lendLogin")) return null;
    const guest = guestOf(n.guest);
    if (!guest || !(await (await import("../ai-accounts/guest-login.js")).lentAis(owner, guest.lent)).includes("codex")) return null;
    return lentCodexMenu(owner).catch(() => null);
  }
  if (!owner) return null;
  const { resolveMemberOsUser } = await import("./terminal-isolation.js");
  const { userSlug } = await import("./profiles.js");
  const osUser = await resolveMemberOsUser(userSlug({ userId: owner } as LivelyUser)).catch(() => null);
  return askIn ? menuAtSeat(h, { osUser, sessionId: askIn }, want) : knownMenu(harnessKey, { osUser }, want);
}
