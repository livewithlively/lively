// 에이전트의 실행 계정 — 고르기 · 할당 · 막힘(#6667 · #6745). 설정 화면 · 첫 인사 전 검사 · 메신저 안내 · 실제 실행이 모두 judge 하나로 묻는다.
//  · 고르는 차례는 ai-accounts/choose 가 정한다: 요청자의 계정 → 이 에이전트에 할당된 개인 계정 → 워크스페이스 계정.
//  · 할당은 계정 주인 본인이 한다 — 그 순간이 동의라 다시 묻지 않는다. 해제는 주인이나 그 에이전트의 책임자 · 관리자가 한다.
//  · 한도 · 로그인 끊김은 실행이 그 까닭으로 끝났을 때 계정에 적고(note), 다음 실행을 띄우기 전에 본다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, q, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { linkedSource } from "../ai-runs/plan.js";
import { accountId, BRAND, sameLogin, troubleShown, type Account, type Ask, type Candidate, type Provider, type StuckOwner } from "../ai-accounts/choose.js";
import type { AccountNote, AccountPicker, PickAsk } from "../ai-accounts/pick.js";
import * as store from "../ai-accounts/store.js";
import type { AccountRef, AccountTarget, AgentAccountEntry, AgentAccountPort, AgentAccountView, ExecutionAvailability, Requester, RunAccountRef } from "./contract.js";
import { aiAccountOf, askerOf, blockFrom, NO_SURFACE, READY, refused, runRefOf, UNSURE } from "./account-plan.js";

export interface AccountDeps {
  picker: AccountPicker;
  /** 사람 홈 없이 에이전트를 띄울 자리가 있는 배포인가. */
  surface(remote: boolean): Promise<boolean>;
  /** 이 에이전트가 어느 회사의 모델로, 누구의 컴퓨터에서 도나. */
  runsOn(agentKey: string | null, target?: AccountTarget): Promise<{ provider: Provider; modelUnset: boolean; place: Ask["place"] }>;
  /** 이 워크스페이스의 활성 사람 구성원인가. */
  activeHuman(memberId: string): Promise<boolean>;
  /** 그 로그인의 주인(구성원). 없는 계정이면 null. */
  ownerOf(a: Account): Promise<string | null>;
  loggedIn(a: Account): Promise<boolean>;
  refOf(a: Account): Promise<string | null>;
  /** 그 에이전트가 없으면 null, 있으면 이 사람이 책임자 · 관리자인가. */
  manages(memberId: string, agentKey: string): Promise<boolean | null>;
  isAdmin(memberId: string): Promise<boolean>;
  defaultAgent(): Promise<string | null>;
  audit(c: Db, agentKey: string, op: string, before: unknown, after: unknown, actor: string): Promise<void>;
  /** 할당이 풀렸다 — 그것으로 도는 실행을 곧바로 다시 본다. */
  recheck(): void;
  now(): number;
}

export interface Judged { account: AccountRef; use: RunAccountRef | null; note: AccountNote | null; availability: ExecutionAvailability; /** 주인이 고쳐야 하는 계정의 주인들 — 알림에만 쓴다. */ expired?: StuckOwner[] }

interface JudgeInput {
  agentKey: string | null;
  requester: Requester | null;
  not?: readonly string[];
  builtin?: boolean;
  /** 실행 정책이 확정한 모델과 컴퓨터. 휴면 상태나 설정 화면의 조회에는 없다. */
  target?: AccountTarget;
  /** 이어가는 실행에서는 첫 구간에서 고른 회사의 계정만 쓴다. */
  bound?: AccountRef | null;
}

export interface AgentAccounts {
  port: AgentAccountPort;
  /**
   * 이 요청에 지금 쓸 계정 하나와, 없으면 까닭. agentKey 가 없으면 기본 에이전트. not = 이 실행에서 이미 실패한 계정(seatKey) — 다시 고르지 않는다.
   *  builtin = 셸을 쓰는 실행인가. 아니면 에이전트에 정한 컴퓨터가 아니라 이 배포의 자리에서 돌아, 컴퓨터 주인을 가리지 않는다. 모르면 정한 컴퓨터에서 도는 것으로 본다.
   */
  judge(q: JudgeInput): Promise<Judged>;
  /** 이 계정으로 도는 실행을 멈춰야 하나 — 멈춰야 하면 사람에게 보일 까닭. 할당 · 승격이 풀렸거나 주인이 나갔거나 API 키 사용이 꺼진 것만 본다(한도 · 로그인은 실행이 스스로 실패한다). */
  stopReason(q: { agentKey: string; account: RunAccountRef; requester: Requester | null; /** 그 계정의 토큰을 주기 직전인가 — 할당 · 승격한 뒤 다른 계정으로 바꿔 로그인했는지도 본다. */ lending?: boolean }): Promise<string | null>;
  /** 실행이 끝났다 — 실패 글이 계정 탓이면 적고, 성공이면 적힌 막힘을 지운다. */
  note(account: RunAccountRef, o: { ok: boolean; text: string | null }): Promise<void>;
  /** 구성원이 비활성이 됐다 — 그 사람의 할당 · 승격 · 예전 허락을 지운다(다시 활성이 돼도 되살아나지 않게). 지운 수. */
  dropOwner(memberId: string, actor: string): Promise<number>;
}

export function createAccounts(d: AccountDeps): AgentAccounts {
  const askOf = (r: Requester | null): Pick<PickAsk, "asker" | "scheduleBy" | "usable"> => {
    // 전용 채널에서 확인한 사람의 선택은 사용료를 낼 계정에만 적용한다. 도구 권한은 그대로다.
    const link = r?.personalLiv;
    if (link) return {
      asker: { kind: "person", memberId: link.member },
      usable: x => x.kind === "login" && x.id === link.member && x.provider === link.provider,
    };
    return { asker: askerOf(r), scheduleBy: r?.trigger === "schedule" ? r.createdBy : null };
  };

  async function judge(x: JudgeInput): Promise<Judged> {
    const agentKey = x.agentKey ?? (await d.defaultAgent()), at = await d.runsOn(agentKey, x.target);
    const builtin = x.target?.builtin ?? x.builtin;
    const ask = askOf(x.requester);
    const link = x.requester?.personalLiv;
    const provider = link?.provider ?? (at.modelUnset && x.bound ? x.bound.provider : at.provider);
    const account: AccountRef = { kind: "auto", provider }, none = (availability: ExecutionAvailability): Judged => ({ account, use: null, note: null, availability });
    if (x.bound && x.bound.provider !== provider) {
      return none({ available: false, code: "use_not_allowed", message: "모델이 바뀌어 이전 실행을 이어갈 수 없습니다. 새로 요청해 주세요.", fix: null, until: null });
    }
    const surface = await d.surface(builtin !== false && !!at.place).catch(() => null);
    if (surface !== true) return none(surface === false ? NO_SURFACE : UNSURE);
    // 기본 에이전트에게 직접 보낸 메시지에만 적용한다. 첫인사는 실행 전이라 builtin이 아직 없다.
    const autoPersonal = at.modelUnset && !x.bound && builtin !== false && x.requester?.trigger === "message"
      && ask.asker.kind === "person" && !!ask.asker.memberId && !!agentKey && (!x.agentKey || agentKey === await d.defaultAgent());
    const got = await d.picker.pick({ ...ask, agentKey, provider, autoPersonal, place: builtin === false ? null : at.place, ...(x.not ? { tried: x.not } : {}) });
    if (link && got.use && (got.use.why !== "requester" || !ask.usable?.(got.use.account)))
      return none({ available: false, code: "use_not_allowed", message: "연결한 AI 계정을 확인해 주세요.", fix: null, until: null });
    return got.use ? { account: { kind: "auto", provider: got.use.account.provider }, use: runRefOf(got.use), note: got.note, availability: READY } : { ...none(refused(got.refusal!)), expired: got.expired ?? [] };
  }

  async function view(agentKey: string): Promise<AgentAccountView> {
    const [{ provider }, { pools, keys }, named] = await Promise.all([d.runsOn(agentKey), d.picker.pools({ asker: { kind: "none" }, agentKey }), store.workspaceRows()]);
    const entry = async (c: Candidate, schedulesOnly: boolean): Promise<AgentAccountEntry> => {
      const s = await d.picker.state(c).then((x) => troubleShown(x, d.now()), () => ({ code: "unknown" as const, until: null }));
      return { account: c.account, owner: c.owner, name: named.find((r) => sameLogin(r, c.account))?.name ?? null, schedulesOnly, state: { code: s?.code ?? "ready", until: s?.until ? new Date(s.until).toISOString() : null } };
    };
    const one = (x: Account & { owner?: string | null; ref?: string | null }, why: Candidate["why"]): Candidate => ({ account: { kind: x.kind, provider: x.provider, id: x.id }, why, owner: x.owner ?? null, ref: x.ref ?? null });
    return {
      agentKey, provider, keys,
      assigned: await Promise.all(pools.assigned.map((x) => entry(one(x.account, "assigned"), !!x.only))),
      workspace: await Promise.all(pools.workspace.map((x) => entry(one(x, "workspace"), false))),
    };
  }

  async function mustManage(actor: string, agentKey: string): Promise<boolean> {
    const ok = await d.manages(actor, agentKey);
    if (ok === null) throw new HttpError(404, `에이전트 '${agentKey}' 가 없습니다`, { body: { code: "not_found" } });
    return ok;
  }
  /** 예전에 지정해 둔 것 가운데 이 사람의 것을 지운다 — 새로 할당했거나 해제했다. 구독을 지정해 둔 에이전트는 API 키로 넘어가지 않았으므로, 지정이 없어진 뒤에도 관리자가 켜기 전까지 그대로 둔다. */
  const forgetOld = async (c: Db, agentKey: string, owner: string, actor: string): Promise<boolean> => {
    if (!(await dataStores.agents(c).query(`DELETE FROM org_agent_account WHERE agent_key=$1 AND account->>'memberId'=$2`, [agentKey, owner])).rowCount) return false;
    if ((await store.keysSetting(agentKey, c)) === null) await store.setKeys(c, agentKey, false, actor);
    return true;
  };

  const port: AgentAccountPort = {
    view,
    async assign(agentKey, account, owner) {
      await mustManage(owner, agentKey);
      if (account.kind !== "login" || (await d.ownerOf(account)) !== owner) throw new HttpError(403, "계정은 그 주인만 에이전트에 할당할 수 있습니다", { body: { code: "not_owner" } });
      if (!(await d.activeHuman(owner))) throw new HttpError(403, "활동 중인 구성원만 할당할 수 있습니다", { body: { code: "not_active" } });
      const { provider } = await d.runsOn(agentKey);
      if (account.provider !== provider) throw new HttpError(400, `이 에이전트의 모델은 ${BRAND[provider]}입니다. ${BRAND[provider]} 계정을 할당해 주세요`, { body: { code: "other_model" } });
      if (!(await d.loggedIn(account))) throw new HttpError(400, "먼저 이 계정에 로그인해 주세요", { body: { code: "login_required" } });
      const ref = await d.refOf(account);
      await withTx(async (c) => {
        await store.lockAccounts(c);
        await store.assignAccount(c, account, { agentKey, owner, ref });
        await forgetOld(c, agentKey, owner, owner);
        await d.audit(c, agentKey, "assign", null, { account: accountId(account), owner }, owner);
      });
      return view(agentKey);
    },
    async unassign(agentKey, account, actor) {
      const manages = await mustManage(actor, agentKey), owner = await d.ownerOf(account);
      if (!manages && owner !== actor) throw new HttpError(403, "할당은 계정 주인이나 그 에이전트의 책임자 · 관리자가 해제합니다", { body: { code: "not_owner" } });
      const gone = await withTx(async (c) => {
        await store.lockAccounts(c);
        const a = await store.unassignAccount(c, account, agentKey), b = await forgetOld(c, agentKey, account.id, actor);
        if (a || b) await d.audit(c, agentKey, "unassign", { account: accountId(account), owner }, null, actor);
        return a || b;
      });
      if (gone) d.recheck();
      return view(agentKey);
    },
    async setKeys(agentKey, on, actor) {
      await mustManage(actor, agentKey);
      if (!(await d.isAdmin(actor))) throw new HttpError(403, "워크스페이스 API 키를 쓰게 할지는 관리자가 정합니다", { body: { code: "not_admin" } });
      await withTx(async (c) => {
        await store.lockAccounts(c);
        const was = await store.keysSetting(agentKey, c);
        if (was === on) return;
        await store.setKeys(c, agentKey, on, actor);
        await d.audit(c, agentKey, "api_key", { on: was }, { on }, actor);
      });
      if (!on) d.recheck();
      return view(agentKey);
    },
  };

  return {
    port, judge,
    async stopReason(x) {
      const ask = { ...askOf(x.requester), agentKey: x.agentKey };
      if (x.requester?.personalLiv && (x.account.kind !== "member" || !ask.usable?.(aiAccountOf(x.account))))
        return "개인용 리브에 연결한 계정이 달라져 실행을 멈췄어요.";
      //  키가 지워지거나 바뀌었으면 다음 모델 호출이 실패한다 — 여기서는 관리자가 사용을 껐는지만 본다.
      if (x.account.kind === "workspace_key") return (await d.picker.pools(ask)).keys ? null : "이 에이전트의 API 키 사용이 꺼져 멈췄어요.";
      if (linkedSource(x.account.memberId)) return null;   // 이 규칙이 생기기 전에 예전 공용 구독의 이름표로 뜬 실행이다 — 끝까지 둔다
      //  그 사이 에이전트의 모델을 다른 회사 것으로 바꿨어도 도는 실행은 끝까지 둔다 — 그 계정을 쓸 자격만 본다.
      const a = aiAccountOf(x.account), q = { ...ask, provider: x.account.provider };
      if (!(await d.picker.entitled(a, q))) return "이 일에 쓰던 AI 계정의 할당이나 승격이 해제돼 멈췄어요.";
      return !x.lending || (await d.picker.lendable(a, q)) ? null : "이 작업에 쓰던 AI 계정이 다른 계정으로 바뀌어 작업을 멈췄습니다. 다시 실행해 주세요.";
    },
    async note(account, o) {
      const b = blockFrom(o, d.now());
      if (b !== undefined) await store.setBlock(aiAccountOf(account), b);
    },
    async dropOwner(memberId, actor) {
      const old = await q(itemsPool, `SELECT agent_key FROM org_agent_account WHERE account->>'memberId'=$1`, [memberId]).catch((e) => { if (store.missingTable(e)) return []; throw e; });
      const [given, owned] = await Promise.all([store.assignedRows({ owner: memberId }), store.ownedRows(memberId)]), shared = owned.filter((r) => r.workspaceSort !== null);
      if (!old.length && !given.length && !shared.length) return 0;
      await withTx(async (c) => {
        await store.lockAccounts(c);
        for (const r of old) await forgetOld(c, String(r.agent_key), memberId, actor);
        for (const r of given) await store.unassignAccount(c, r, r.agentKey);
        for (const r of shared) await store.putAccount(c, r, { workspaceSort: null, sharedRef: null, sharedBy: null, sharedAt: null });
        for (const k of new Set([...old.map((r) => String(r.agent_key)), ...given.map((r) => r.agentKey), ...(shared.length ? ["*"] : [])])) await d.audit(c, k, "owner_inactive", { owner: memberId }, null, actor);
      });
      d.recheck();
      return old.length + given.length + shared.length;
    },
  };
}
