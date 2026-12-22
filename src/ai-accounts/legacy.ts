// 예전 «공용 구독»(#6667 — org_runtime_config.app_ai_account.shared_subscriptions)을 워크스페이스 계정으로 한 번 옮긴다(#6745).
//  · 차례와 이름을 그대로 잇는다. 관리자가 바로 등록한 로그인(shared-claude-…)은 주인 없는 워크스페이스 계정이 되고, 구성원이 승격한 것(linked-…)은 그 사람의 계정을 승격한 것이 된다.
//  · 승격한 뒤 연결이 바뀐 것은 예전에도 쓰이지 않았다 — 맞지 않는 표지로 옮겨, 다시 승격하기 전까지 쓰이지 않게 한다.
//  · 원래 목록은 지우지 않는다(옛 판으로 되돌리면 그 판이 읽는다). 옮겼다는 표시(shared_moved_at)만 남겨, 뺀 계정이 다시 살아나지 않게 한다.
import { linkedSource, parseAccountSettings } from "../ai-runs/plan.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import type { Account } from "./choose.js";
import { logins } from "./logins.js";
import * as store from "./store.js";

const moved = new Set<string>();
/** 고르거나 목록을 볼 때마다 부른다. 한 번 옮긴 워크스페이스는 기억한다. 실패해도 고르기를 막지 않는다 — 다음에 다시 해 본다. */
export async function importSharedSubscriptions(): Promise<void> {
  const ws = currentTenant()?.id ?? "";
  if (moved.has(ws)) return;
  try { await move(); moved.add(ws); }
  catch (e) { if (!store.missingTable(e)) logger.warn({ err: (e as Error)?.message }, "[ai-accounts] 예전 공용 구독을 옮기지 못했다 — 다음에 다시 한다"); }
}

async function move(): Promise<void> {
  const [{ aiAccountRow, updateAiAccountRow }, { audit }] = await Promise.all([import("../ai-runs/store.js"), import("../org/store/audit.js")]);
  const now = parseAccountSettings(await aiAccountRow());
  if (!now.shared_subscriptions?.length || now.shared_moved_at) return;
  await updateAiAccountRow(async (row, c) => {
    const s = parseAccountSettings(row), list = s.shared_subscriptions ?? [];
    if (!list.length || s.shared_moved_at) return { next: null, out: null };
    await store.lockAccounts(c);
    const taken = (await store.workspaceRows(c)).length;
    for (const [i, x] of list.entries()) {
      const source = linkedSource(x.id), a: Account = { kind: "login", provider: source === "codex" ? "openai" : "anthropic", id: source ? x.by : x.id };
      if ((await store.accountRow(a, c))?.workspaceSort != null) continue;
      await store.putAccount(c, a, { workspaceSort: taken + i, name: x.name, sharedBy: x.by || null, sharedAt: x.at || null, ...(source ? { owner: x.by, sharedRef: await refNow(a, x.linkedAt ?? "") } : {}) });
    }
    await audit("org_ai_account", "*", "import_shared", null, { ids: list.map((x) => x.id) }, "system", "ai-accounts", c);
    return { next: { ...s, shared_moved_at: new Date().toISOString() }, out: null };
  });
}
/** 승격할 때와 같은 연결이면 지금 로그인의 표지, 아니면 어느 것과도 맞지 않는 표지. */
async function refNow(a: Account, linkedAt: string): Promise<string> {
  const { getMemberSecretPublic, memberOwner } = await import("../org/credentials/member-secret-store.js");
  const row = await getMemberSecretPublic(memberOwner(a.id), a.provider === "openai" ? "codex_auth_json" : "claude_setup_token", "");
  const same = !!row?.has_secret && !!row.updated_at && new Date(row.updated_at).toISOString() === linkedAt;
  return (same ? await logins.refOf(a).catch(() => null) : null) ?? `old:${linkedAt}`;
}
/** (시험용) 옮긴 기억을 비운다. */
export const _resetImportedForTest = (): void => { moved.clear(); };
