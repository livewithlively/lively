// AI 계정 고르기 — 사실을 모아 규칙(choose.ts)에 묻는 한 곳(#6745). 대화 · 에이전트의 정기 업무(agent-runtime)와 앱의 AI 실행(ai-runs)이 함께 부른다.
//  · 목록 — 요청자의 계정 · 에이전트에 할당된 계정 · 워크스페이스 계정을 저장소에서 읽는다. 구성원이 중앙에 해 둔 로그인과 워크스페이스 API 키는 적힌 행이 없어도 있다.
//  · 형편 — 로그인이 있나 · 한도가 찼나 · 할당한 뒤 다른 계정으로 바뀌었나. 차례가 온 계정만 본다(로그인 확인은 그 사람의 자리에서 파일을 읽어 비싸다).
//  실제 의존은 live.ts 가 잇는다. 여기는 DB 를 모른다.
import { accountId, candidates, choose, refusalOf, stuckOwners, WORKSPACE_KEY, type Account, type AccountBlock, type AccountState, type Ask, type Asker, type Assigned, type Candidate, type Listed, type PassedCode, type Pools, type Provider, type Refusal, type StuckOwner, type Why } from "./choose.js";
import type { AccountRow, AssignedRow } from "./store.js";

/** 예전 방식의 지정(org_agent_account) — 새로 할당하기 전까지 그 범위에서만 쓴다. shared = 공용 구독을 골라 둔 것 — 그 구독들은 이제 워크스페이스 계정이다. */
export type OldChoice = { kind: "member" | "service_seat"; provider: Provider; memberId: string; ownSchedules: boolean } | { kind: "shared" };

export interface PickDeps {
  workspaceRows(): Promise<AccountRow[]>;
  ownedRows(memberId: string): Promise<AccountRow[]>;
  assignedRows(agentKey: string): Promise<AssignedRow[]>;
  oldChoice(agentKey: string): Promise<OldChoice | null>;
  /** 이 에이전트가 워크스페이스 API 키를 써도 되는지 관리자가 정한 값. 정하지 않았으면 null. */
  keysSetting(agentKey: string): Promise<boolean | null>;
  /** 이 워크스페이스의 활성 사람 구성원인가. */
  activeHuman(memberId: string): Promise<boolean>;
  /** 예전 공용 시트가 두 동의와 기본 권한을 갖췄나. */
  seatOn(memberId: string): Promise<boolean>;
  /** 워크스페이스 API 키 — 있나 · 언제 등록했나(ms). 실패한 뒤에 바꾼 키는 앞의 실패를 잇지 않는다. */
  workspaceKey(): Promise<{ has: boolean; since: number | null }>;
  /** 에이전트가 오늘 워크스페이스 API 키로 쓸 수 있는 양을 다 썼으면 풀리는 때(ms). */
  dailyLimitUntil(): Promise<number | null>;
  /** 그 로그인으로 지금 돌 수 있나(읽기만 · 갱신을 일으키지 않는다). */
  loggedIn(a: Account): Promise<boolean>;
  /** 지금 로그인해 둔 계정의 표지. 알 수 없으면 null. */
  refOf(a: Account): Promise<string | null>;
  /** 실행이 남긴 막힘. */
  block(a: Account): Promise<AccountBlock>;
  now(): number;
}

export interface PickAsk {
  asker: Asker;
  agentKey: string | null;
  provider: Provider;
  autoPersonal?: boolean;
  scheduleBy?: string | null;
  place?: Ask["place"];
  usable?: Ask["usable"];
  /** 이 실행에서 이미 실패한 계정(accountId). */
  tried?: readonly string[];
}
/** 실행 기록에 남기는 것 — 무엇으로 돌았고 왜 그것인지 · 앞에서 넘긴 계정과 까닭. */
export interface AccountNote { account: Account; why: Why; passed: Array<{ account: Account; why: Why; code: PassedCode; until: number | null }> }
export interface Picked { use: Candidate | null; note: AccountNote | null; refusal: Refusal | null; /** 쓸 계정이 없을 때 — 주인이 고쳐야 하는 계정의 주인들(ai-accounts/stopped). */ expired?: StuckOwner[] }

export interface AccountPicker {
  pools(q: Pick<PickAsk, "asker" | "agentKey">): Promise<{ pools: Pools; keys: boolean }>;
  state(c: Candidate): Promise<AccountState>;
  pick(q: PickAsk): Promise<Picked>;
  /** 이 계정이 지금도 이 일에 쓸 수 있는 목록에 있나 — 도는 동안 할당 · 승격이 거둬졌는지 볼 때 쓴다. 한도 · 로그인은 보지 않는다(실행이 스스로 실패한다). */
  entitled(a: Account, q: PickAsk): Promise<boolean>;
  /** 이 계정의 토큰을 지금 이 일에 줘도 되나 — entitled 에 더해, 할당 · 승격한 뒤 다른 계정으로 바꿔 로그인하지 않았는지 본다. 확인하지 못하면 던진다. */
  lendable(a: Account, q: PickAsk): Promise<boolean>;
}

/** 구성원이 중앙에 해 둔 로그인 — 적힌 행이 없어도 그 사람의 계정이다. */
export const primaryLogins = (memberId: string): Account[] => (["anthropic", "openai"] as const).map((provider) => ({ kind: "login", provider, id: memberId }));
const listed = (r: AccountRow, ref: string | null = null): Listed => ({ kind: r.kind, provider: r.provider, id: r.id, owner: r.owner, ref });

type PoolDeps = Pick<PickDeps, "workspaceRows" | "ownedRows" | "assignedRows" | "oldChoice" | "keysSetting" | "activeHuman" | "seatOn" | "workspaceKey">;

/** 실행과 사전 검사에서 같은 후보군을 만든다. 로그인 상태 조회·실행 계정 선택에 의존하지 않는다. */
export function createPoolReader(d: PoolDeps): AccountPicker["pools"] {
  /** 그 사람의 계정 — 정한 차례대로. 차례를 정하지 않은 것은 뒤에 선다. */
  async function mineOf(memberId: string): Promise<Listed[]> {
    if (!(await d.activeHuman(memberId))) return [];
    const rows = await d.ownedRows(memberId), out = rows.map((r) => listed(r));
    for (const a of primaryLogins(memberId)) if (!out.some((x) => accountId(x) === accountId(a))) out.push({ ...a, owner: memberId });
    const sorted = new Map(rows.filter((r) => r.mineSort !== null).map((r) => [accountId(r), r.mineSort!]));
    return out.map((x, i) => ({ x, i, at: sorted.get(accountId(x)) ?? Number.MAX_SAFE_INTEGER })).sort((a, b) => a.at - b.at || a.i - b.i).map((v) => v.x);
  }
  async function assignedTo(agentKey: string, old: OldChoice | null): Promise<Assigned[]> {
    const rows = await d.assignedRows(agentKey), out: Assigned[] = [];
    for (const r of rows) if (await d.activeHuman(r.owner)) out.push({ account: { kind: r.kind, provider: r.provider, id: r.id, owner: r.owner, ref: r.ref } });
    if (old && old.kind !== "shared" && (old.kind === "service_seat" ? await d.seatOn(old.memberId) : await d.activeHuman(old.memberId))) {
      const account: Listed = { kind: "login", provider: old.provider, id: old.memberId, owner: old.memberId };
      out.push(old.kind === "service_seat" ? { account } : { account, only: { owner: old.memberId, ownSchedules: old.ownSchedules } });
    }
    return out;
  }
  async function workspaceList(): Promise<Listed[]> {
    const rows = await d.workspaceRows(), out: Listed[] = [];
    for (const r of rows) if (!r.owner || (await d.activeHuman(r.owner))) out.push(listed(r, r.sharedRef));
    //  관리자가 등록한 API 키는 차례를 정하지 않았으면 맨 뒤다.
    if (!out.some((x) => x.kind === "key" && x.id === WORKSPACE_KEY) && (await d.workspaceKey()).has) out.push({ kind: "key", provider: "anthropic", id: WORKSPACE_KEY });
    return out;
  }
  async function pools(q: Pick<PickAsk, "asker" | "agentKey">): Promise<{ pools: Pools; keys: boolean }> {
    const who = q.asker.kind === "person" ? q.asker.memberId : null;
    const [set, old] = q.agentKey ? await Promise.all([d.keysSetting(q.agentKey), d.oldChoice(q.agentKey)]) : [null, null];
    const [mine, assigned, workspace] = await Promise.all([who ? mineOf(who) : [], q.agentKey ? assignedTo(q.agentKey, old) : [], workspaceList()]);
    //  API 키는 관리자가 켠 곳에서만 쓴다. 정하지 않았으면 — 구독을 지정해 둔 에이전트는 막혀도 키로 넘어가지 않았으니 그대로 두고, 나머지는 지금처럼 등록한 키를 쓴다.
    return { pools: { mine, assigned, workspace }, keys: set ?? !old };
  }

  return pools;
}

export function createPicker(d: PickDeps): AccountPicker {
  const pools = createPoolReader(d);

  async function state(c: Candidate): Promise<AccountState> {
    const a = c.account, block = await d.block(a);
    if (a.kind === "key") {
      const [key, daily] = await Promise.all([d.workspaceKey().catch(() => null), d.dailyLimitUntil()]);
      const replaced = key?.since != null && block.refusedAt !== null && key.since > block.refusedAt;
      return { present: key ? key.has : null, limitedUntil: daily === null ? block.limitedUntil : Math.max(daily, block.limitedUntil ?? 0), refusedAt: replaced ? null : block.refusedAt };
    }
    const present = await d.loggedIn(a).catch(() => null);
    if (present !== true || c.ref === null) return { present, ...block };
    //  표지를 읽지 못했으면 바뀌지 않았다고 말할 수 없다 — 확인하지 못한 것으로 둔다.
    const now = await d.refOf(a).catch(() => null);
    return { present: now === null ? null : true, changed: now !== null && now !== c.ref, ...block };
  }

  const askOf = (q: PickAsk, keys: boolean): Ask => ({ asker: q.asker, provider: q.provider, keys, ...(q.autoPersonal ? { autoPersonal: true } : {}), scheduleBy: q.scheduleBy ?? null, place: q.place ?? null, ...(q.usable ? { usable: q.usable } : {}) });
  const listedAs = async (a: Account, q: PickAsk): Promise<Candidate | null> => {
    const { pools: p, keys } = await pools(q);
    return candidates(p, askOf(q, keys)).find((c) => accountId(c.account) === accountId(a)) ?? null;
  };
  return {
    pools, state,
    async pick(q) {
      const { pools: p, keys } = await pools(q), a = askOf(q, keys);
      const got = await choose(candidates(p, a), state, { now: d.now(), ...(q.tried ? { tried: q.tried } : {}) });
      if (!got.use) return { use: null, note: null, refusal: refusalOf(p, a, got.passed), expired: stuckOwners(got.passed) };
      return { use: got.use, note: { account: got.use.account, why: got.use.why, passed: got.passed.map((x) => ({ account: x.account, why: x.why, code: x.code, until: x.until })) }, refusal: null };
    },
    entitled: async (a, q) => (await listedAs(a, q)) !== null,
    async lendable(a, q) {
      const c = await listedAs(a, q);
      if (!c || c.ref === null) return !!c;
      const now = await d.refOf(a);
      if (now === null) throw new Error("지금 로그인한 계정을 확인하지 못했습니다");
      return now === c.ref;
    },
  };
}
