// 예전 «공용 구독»(#6667 — org_runtime_config.app_ai_account.shared_subscriptions)을 워크스페이스 계정으로 한 번 옮긴다(#6745).
//  · 차례와 이름을 그대로 잇는다. 관리자가 바로 등록한 로그인(shared-claude-…)은 주인 없는 워크스페이스 계정이 되고, 구성원이 승격한 것(linked-…)은 그 사람의 계정을 승격한 것이 된다.
//  · 승격한 뒤 연결이 바뀐 것은 예전에도 쓰이지 않았다 — 맞지 않는 표지로 옮겨, 다시 승격하기 전까지 쓰이지 않게 한다.
//  · 원래 목록은 지우지 않는다(옛 판으로 되돌리면 그 판이 읽는다). 옮겼다는 표시(shared_moved_at)만 남겨, 뺀 계정이 다시 살아나지 않게 한다.
//  · 매니지드는 새 판을 먼저 띄우고 표를 나중에 만든다 — 그 사이에는 예전 목록을 그대로 읽는다. 공용 구독으로 돌던 에이전트가 배포하는 동안 멈추지 않는다.
import { itemsPool, one } from "../db/client.js";
import { linkedSource, parseAccountSettings, type SharedSubscription } from "../ai-runs/plan.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import type { Account } from "./choose.js";
import { logins } from "./logins.js";
import * as store from "./store.js";

const moved = new Set<string>();
/** 워크스페이스 계정 — 정한 차례대로. 예전 공용 구독이 남아 있으면 먼저 옮긴다. */
export async function workspaceAccounts(): Promise<store.AccountRow[]> {
  if (await importSharedSubscriptions()) return store.workspaceRows();
  const { aiAccountRow } = await import("../ai-runs/store.js"), s = parseAccountSettings(await aiAccountRow());
  return s.shared_moved_at ? store.workspaceRows() : rowsOf(s.shared_subscriptions ?? [], 0);
}
/** 옮길 것이 없거나 옮겼으면 true. 표가 아직 없거나 옮기지 못했으면 false — 다음에 다시 한다. 한 번 끝난 워크스페이스는 기억한다. */
export async function importSharedSubscriptions(): Promise<boolean> {
  const ws = currentTenant()?.id ?? "";
  if (moved.has(ws)) return true;
  try {
    if (!(await one(itemsPool, `SELECT to_regclass('org_ai_account') AS t`))?.t) return false;
    await move();
    moved.add(ws);
    return true;
  } catch (e) { logger.warn({ err: (e as Error)?.message }, "[ai-accounts] 예전 공용 구독을 옮기지 못했다 — 다음에 다시 한다"); return false; }
}

async function move(): Promise<void> {
  const [{ aiAccountRow, updateAiAccountRow }, { audit }] = await Promise.all([import("../ai-runs/store.js"), import("../org/store/audit.js")]);
  const now = parseAccountSettings(await aiAccountRow());
  if (!now.shared_subscriptions?.length || now.shared_moved_at) return;
  await updateAiAccountRow(async (row, c) => {
    const s = parseAccountSettings(row), list = s.shared_subscriptions ?? [];
    if (!list.length || s.shared_moved_at) return { next: null, out: null };
    await store.lockAccounts(c);
    const team = await store.workspaceRows(c);
    for (const r of await rowsOf(list, team.length)) {
      if (team.some((x) => x.kind === r.kind && x.provider === r.provider && x.id === r.id)) continue;
      await store.putAccount(c, r, { workspaceSort: r.workspaceSort, name: r.name, sharedBy: r.sharedBy, sharedAt: r.sharedAt, ...(r.owner ? { owner: r.owner, sharedRef: r.sharedRef } : {}) });
    }
    await audit("org_ai_account", "*", "import_shared", null, { ids: list.map((x) => x.id) }, "system", "ai-accounts", c);
    return { next: { ...s, shared_moved_at: new Date().toISOString() }, out: null };
  });
}
/** 예전 목록 → 워크스페이스 계정의 줄. from = 앞에 이미 있는 줄의 수. */
const rowsOf = (list: readonly SharedSubscription[], from: number): Promise<store.AccountRow[]> => Promise.all(list.map(async (x, i): Promise<store.AccountRow> => {
  const source = linkedSource(x.id), a: Account = { kind: "login", provider: source === "codex" ? "openai" : "anthropic", id: source ? x.by : x.id };
  return { ...a, owner: source ? x.by : null, name: x.name, mineSort: null, workspaceSort: from + i, sharedRef: source ? await refNow(a, x.linkedAt ?? "") : null, sharedBy: x.by || null, sharedAt: x.at || null };
}));
/** 승격할 때와 같은 연결이면 지금 로그인의 표지, 아니면 어느 것과도 맞지 않는 표지. */
async function refNow(a: Account, linkedAt: string): Promise<string> {
  const { getMemberSecretPublic, memberOwner } = await import("../org/credentials/member-secret-store.js");
  const row = await getMemberSecretPublic(memberOwner(a.id), a.provider === "openai" ? "codex_auth_json" : "claude_setup_token", "");
  const same = !!row?.has_secret && !!row.updated_at && new Date(row.updated_at).toISOString() === linkedAt;
  return (same ? await logins.refOf(a).catch(() => null) : null) ?? `old:${linkedAt}`;
}
/** (시험용) 옮긴 기억을 비운다. */
export const _resetImportedForTest = (): void => { moved.clear(); };
