// AI 계정 — 저장소 · 로그인 · 구성원 표를 고르는 규칙에 잇는다(#6745). 대화 · 정기 업무(agent-runtime/live)와 앱의 AI 실행(ai-runs/live)이 여기서 고르개를 받는다.
import { itemsPool, one } from "../db/client.js";
import { effectiveScopes } from "../auth/permissions.js";
import type { RunAccountRef } from "../agent-runtime/contract.js";
import type { Account, Provider } from "./choose.js";
import { workspaceAccounts } from "./legacy.js";
import { isLoginTag, logins } from "./logins.js";
import { createPicker, type AccountPicker, type OldChoice } from "./pick.js";
import * as store from "./store.js";

/** 이 워크스페이스의 활성 사람 구성원인가. */
export async function activeHuman(memberId: string): Promise<boolean> {
  const { getMember } = await import("../org/store/members.js");
  const m = await getMember(memberId);
  return !!m && m.kind === "human" && m.state === "active";
}
export async function isAdmin(memberId: string): Promise<boolean> {
  const { getMember } = await import("../org/store/members.js");
  const m = await getMember(memberId);
  return !!m && m.kind === "human" && m.state === "active" && effectiveScopes(m).includes("admin");
}
/** 그 로그인의 주인. 워크스페이스에 바로 등록한 로그인 · API 키 · 모르는 계정이면 null. */
export async function ownerOf(a: Account): Promise<string | null> {
  if (a.kind !== "login") return null;
  if (isLoginTag(a.id)) return (await store.accountRow(a))?.owner ?? null;
  return (await activeHuman(a.id)) ? a.id : null;
}
/** 방금 로그인했다 — 앞에 난 막힘을 지우고, 기억해 둔 로그인의 사실을 버린다. */
export async function loggedInAgain(a: Account): Promise<void> { logins.forget(a.id); await store.setBlock(a, null); }
/** 자격 저장소의 로그인을 사람이 새로 넣거나 지웠다(#6830). 그 사람의 계정이 다른 로그인으로 바뀌었으니 앞에 난 막힘은 지난 일이다. AI 로그인이 아니면 아무 일도 하지 않는다. */
export async function storedLoginChanged(memberId: string, kind: unknown, scopeKey: unknown): Promise<void> {
  const k = String(kind ?? "").trim().toLowerCase(), provider = k === "claude_setup_token" ? "anthropic" : k === "codex_auth_json" ? "openai" : null;
  if (provider && !String(scopeKey ?? "").trim()) await loggedInAgain({ kind: "login", provider, id: memberId });
}
/** 워크스페이스 API 키 — 있나 · 언제 등록했나(ms). */
export async function workspaceKey(): Promise<{ has: boolean; since: number | null }> {
  const { workspaceApiKey, ANTHROPIC_KEY_KIND } = await import("../ai-runs/live.js");
  if (!(await workspaceApiKey())) return { has: false, since: null };
  const { getMemberSecretPublic, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
  const s = await getMemberSecretPublic(GATEWAY_OWNER, ANTHROPIC_KEY_KIND, "");
  return { has: true, since: s?.updated_at ? +new Date(s.updated_at) : null };
}
/** 예전에 에이전트마다 하나씩 지정해 둔 구독(org_agent_account). API 키를 골라 둔 것은 정하지 않은 것과 같다. */
export async function oldChoice(agentKey: string): Promise<OldChoice | null> {
  const r = await one(itemsPool, `SELECT account, consent_uses FROM org_agent_account WHERE agent_key=$1`, [agentKey]).catch((e) => { if (store.missingTable(e)) return null; throw e; });
  const a = r?.account as { kind?: string; provider?: Provider; memberId?: string } | undefined;
  if (a?.kind === "shared") return { kind: "shared" };
  if (!a?.memberId || (a.kind !== "member" && a.kind !== "service_seat")) return null;
  return { kind: a.kind, provider: a.provider ?? "anthropic", memberId: a.memberId, ownSchedules: ((r!.consent_uses ?? []) as string[]).includes("own_schedules") };
}
/** 예전 공용 시트가 두 동의(관리자 · 본인)와 기본 권한을 갖췄나. */
async function seatOn(memberId: string): Promise<boolean> {
  const [{ memberFactsOf }, plan, { aiAccountRow }] = await Promise.all([import("../ai-runs/live.js"), import("../ai-runs/plan.js"), import("../ai-runs/store.js")]);
  return plan.seatShared({ consented: plan.serviceSeatConsented(plan.parseAccountSettings(await aiAccountRow()), memberId), ...(await memberFactsOf(memberId)) });
}

/** dailyLimitUntil = 워크스페이스 API 키로 오늘 쓸 수 있는 양을 다 썼으면 풀리는 때(ms). 부르는 쪽(에이전트 · 앱)마다 세는 자가 다르다. */
export const livePicker = (o: { dailyLimitUntil(): Promise<number | null> }): AccountPicker => createPicker({
  workspaceRows: () => workspaceAccounts(), ownedRows: (m) => store.ownedRows(m), assignedRows: (agentKey) => store.assignedRows({ agentKey }),
  oldChoice, keysSetting: (k) => store.keysSetting(k), activeHuman, seatOn, workspaceKey, dailyLimitUntil: o.dailyLimitUntil,
  loggedIn: (a) => logins.loggedIn(a), refOf: (a) => logins.refOf(a), block: (a) => store.blockOf(a), now: () => Date.now(),
});
/** 실행 계정 → 컴퓨터(노드)로 보내도 되는지 볼 때의 꼴. member = 주인이 있는 로그인 · service_seat = 주인이 없는 워크스페이스 로그인. */
export async function placedAccount(a: RunAccountRef): Promise<{ kind: RunAccountRef["kind"]; memberId: string | null }> {
  if (a.kind === "workspace_key") return { kind: a.kind, memberId: null };
  const owner = await ownerOf({ kind: "login", provider: a.provider, id: a.memberId });
  return owner ? { kind: "member", memberId: owner } : { kind: "service_seat", memberId: a.memberId };
}
