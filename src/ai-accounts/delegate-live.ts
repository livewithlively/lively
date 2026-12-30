// 위탁의 계정 이어 가기(#6830) — delegate.ts 의 규칙을 저장소 · 로그인 · 컴퓨터 표에 잇는다.
//  스케줄러(node/task-scheduler)가 두 번 부른다 — 계정 탓에 끝난 판을 닫기 전에 «이을 계정이 있나», 그 위탁을 다시 띄울 때 «지금 어느 계정인가». 그 사이에 바뀐 것(한도 · 승격 · 다시 로그인)을 다시 본다.
import { CODEX_LEASE_CAP } from "../node/protocol.js";
import { getNode } from "../node/store.js";
import { cronJobIdFromMarker } from "../node/task-failure.js";
import type { DelegateTask } from "../node/task-store.js";
import { CLAUDE_AI_CONNECTORS_OFF_ENV } from "../terminal/claude-ai-connectors-off.js";
import { accountId, parseAccount, providerOfHarness, type Candidate, type Provider, type Why } from "./choose.js";
import { delegateCandidates, type DelegateAsk } from "./delegate.js";
import { firstReady } from "./duty.js";
import { lease, source, type DutyLease } from "./duty-live.js";
import { activeHuman, isAdmin, livePicker } from "./live.js";
import { logins } from "./logins.js";
import * as store from "./store.js";

/** ready = 이 계정의 토큰으로 돈다 · later = 토큰을 새로 받거나 확인하는 중 · none = 이을 계정이 없다(refuses = 있는데 그 컴퓨터에 보내지 못한다). from = 어느 자리의 계정인가(누구의 것인지는 밖에 적지 않는다). */
export type NextAccount = { state: "ready"; account: string; from: Why; env: Record<string, string> } | { state: "later" } | { state: "none"; refuses?: Refuses };
/** 컴퓨터가 빌린 Codex 로그인을 받지 못하는 까닭 — outdated = 라이블리가 오래됐다(업데이트하면 받는다) · windows = 윈도우는 그 판만의 폴더를 만들지 못한다(node/codex-run-home). */
type Refuses = "outdated" | "windows";

/** 판이 도는 컴퓨터(node 가 null 이면 셀프호스팅의 중앙). 보낼 수 없는 컴퓨터면 null. */
async function placeOf(node: string | null, requester: string, provider: Provider): Promise<{ place: DelegateAsk["place"]; refuses?: Refuses } | null> {
  //  셀프호스팅의 중앙은 시킨 사람의 터미널과 같은 자리다 — 그 사람의 컴퓨터로 본다.
  if (node === null) return { place: { owner: requester, ownerIsAdmin: await isAdmin(requester) } };
  const n = await getNode(node);
  if (!n?.owner_member) return null;
  //  이 능력이 없는 컴퓨터는 빌린 Codex 로그인을 받아도 그 컴퓨터의 로그인으로 돈다 — 돌지도 않은 계정에 막힘이 적힌다.
  const takes = provider !== "openai" || n.agent_caps?.includes(CODEX_LEASE_CAP);
  return { place: { owner: n.owner_member, ownerIsAdmin: await isAdmin(n.owner_member) }, ...(takes ? {} : { refuses: n.platform === "win32" ? "windows" : "outdated" }) };
}

const picker = livePicker({ dailyLimitUntil: async () => null });
type Asked = Pick<DelegateTask, "requester" | "requester_session" | "harness" | "timeout_sec" | "agent_key">;
/** 이 위탁을 그 컴퓨터에서 이어 갈 수 있는 계정들(차례대로). null = 시킨 사람이 비활성이거나, 계정을 보낼 수 없는 컴퓨터다. */
async function ladder(t: Asked, node: string | null): Promise<{ list: Candidate[]; refuses?: Refuses } | null> {
  const provider = providerOfHarness(t.harness), at = (await activeHuman(t.requester)) ? await placeOf(node, t.requester, provider) : null;
  if (!at) return null;
  const cron = cronJobIdFromMarker(t.requester_session) !== null;
  const [{ sessionAgentOf }, { defaultAgentKey }] = await Promise.all([import("../v6/record/session-agent.js"), import("../agent-runtime/live.js")]);
  //  정리 업무는 맡은 에이전트가 행에 적혀 있다. 그 밖에는 위탁을 시킨 세션을 맡은 에이전트다. 붙인 에이전트가 없는 세션과 정기 작업은 기본 에이전트의 일이다.
  const agentKey = t.agent_key ?? (cron ? null : await sessionAgentOf(t.requester_session, t.requester)) ?? (await defaultAgentKey());
  const { pools } = await picker.pools({ asker: cron ? { kind: "none" } : { kind: "person", memberId: t.requester }, agentKey });
  return { list: delegateCandidates(pools, { requester: t.requester, cron, provider, place: at.place }), refuses: at.refuses };
}
/** 남의 계정일 수 있다 — 그 계정에 연결해 둔 앱(메일 · 드라이브)이 판에 뜨지 않게 한다. Codex 는 실행 인자로 끈다(node/tasks). */
const lent = (harness: string, env: Record<string, string>): Record<string, string> => (providerOfHarness(harness) === "anthropic" ? { ...env, ...CLAUDE_AI_CONNECTORS_OFF_ENV } : env);
/** 이 위탁을 이어 갈 계정. first = 첫 판이 쓴 자격(그 토큰을 든 계정은 건너뛴다 · 비어 있으면 그 자리의 로그인으로 돈 것이다) · waitMs = 토큰 갱신을 기다리는 시간. 저장소를 읽지 못하면 던진다. */
export async function nextAccount(t: Asked, node: string | null, o: { first?: Record<string, string>; waitMs?: number } = {}): Promise<NextAccount> {
  const at = await ladder(t, node);
  if (!at) return { state: "none" };
  const used = Object.values(o.first ?? {});
  let env: Record<string, string> = {};
  const { use, passed } = await firstReady({
    block: (a) => store.blockOf(a), source, refOf: (a) => logins.refOf(a), now: () => Date.now(),
    ready: async (a, src) => {
      //  중앙에서 실은 토큰 없이 돈 첫 판은 시킨 사람의 중앙 로그인으로 돈 것이다. 그 사람의 컴퓨터에서 막힌 것은 그 컴퓨터의 로그인이라 중앙 로그인은 다른 계정이다.
      if (node === null && src === "home" && a.id === t.requester && !used.length) return "login";
      if (at.refuses) return "yes";   // 보내지 않는다 — 이을 계정이 있기는 한지만 본다
      const l = await lease(a, src, false, { waitMs: o.waitMs, sec: t.timeout_sec });
      if (l.state !== "ready") return l.state;
      if (Object.values(l.env).some((v) => used.includes(v))) return "login";   // 첫 판이 이 토큰으로 막혔다
      env = l.env;
      return "yes";
    },
  }, at.list, (c) => c.why === "requester");
  if (at.refuses) return { state: "none", ...(use ? { refuses: at.refuses } : {}) };
  if (!use) return { state: passed.some((x) => x.code === "unknown") ? "later" : "none" };
  return { state: "ready", account: accountId(use.account), from: use.why, env: lent(t.harness, env) };
}

/** 그 판이 쓰기로 한 계정(ai_account)의 토큰 — 판의 첫 말과, 도는 중에 끝나 가는 토큰을 가는 때. 그 사이 할당이나 승격이 풀렸으면 login 이다. 확인하지 못하면 던진다. */
export async function leaseChosen(t: Asked & Pick<DelegateTask, "ai_account">, node: string | null, waitMs: number): Promise<DutyLease> {
  const a = parseAccount(t.ai_account ?? ""), at = a && (await ladder(t, node));
  const src = a && at?.list.some((c) => accountId(c.account) === t.ai_account) ? await source(a, false) : null;
  if (!a || !src) return { state: "login" };
  const l = await lease(a, src, false, { waitMs, sec: t.timeout_sec });
  return l.state === "ready" ? { ...l, env: lent(t.harness, l.env) } : l;
}
