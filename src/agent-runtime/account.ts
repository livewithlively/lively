// 에이전트의 실행 계정 — 지정 · 허락 · 막힘의 저장과 한 판정(#6667). 설정 화면 · 첫 인사 전 검사 · 메신저 안내 · 실제 실행이 모두 judge 하나로 묻는다.
//  · 지정은 그 에이전트의 책임자 · 관리자가, 개인 계정의 허락은 그 계정의 주인이 한다. 계정을 바꾸면 앞의 허락은 사라진다.
//  · 한도 · 로그인 만료는 실행이 그 까닭으로 끝났을 때 계정에 적고(note), 다음 실행을 띄우기 전에 본다.
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import type { AccountChoice, AccountRef, AccountUse, AgentAccountPort, AgentAccountView, ExecutionAvailability, Requester, RunAccountRef } from "./contract.js";
import { linkedSource } from "../ai-runs/plan.js";
import { accountKey, accountRefError, ACCOUNT_USES, DEFAULT_ACCOUNT, judgeAccount, sameAccount, SHARED_ACCOUNT, sharedRefusal, stopReason, troubleOf } from "./account-plan.js";

export interface AccountDeps {
  /** 사람 홈 없이 에이전트를 띄울 자리가 있는 배포인가. */
  surface(): Promise<boolean>;
  /** 공용 키가 있나 · 언제 등록했나(ms). 실패한 뒤에 바꾼 키는 앞의 실패를 잇지 않는다. */
  workspaceKey(): Promise<{ has: boolean; since: number | null }>;
  /** 공용 키로 에이전트가 오늘 쓸 수 있는 양을 다 썼으면 풀리는 때(ms). 아니면 null. */
  dailyLimitUntil(): Promise<number | null>;
  /** 이 워크스페이스의 활성 사람 구성원인가. */
  activeHuman(memberId: string): Promise<boolean>;
  /** 공용 구독으로 쓸 수 있는 계정인가(관리자 승인 · 본인 동의 · 활성 · 기본 권한). */
  seatOn(memberId: string): Promise<boolean>;
  seats(): Promise<string[]>;
  /** 공용 구독의 id — 관리자가 정한 차례대로. */
  shared(): Promise<string[]>;
  dropLinks?(memberId: string, actor: string): Promise<void>;
  sharedEligible?(agentKey: string, id: string): Promise<boolean>;
  /** 그 사람의 Claude 로그인을 빌릴 수 있나(읽기만). */
  loggedIn(memberId: string, provider: RunAccountRef["provider"]): Promise<boolean>;
  /** 그 에이전트가 없으면 null, 있으면 이 사람이 책임자 · 관리자인가. */
  manages(memberId: string, agentKey: string): Promise<boolean | null>;
  defaultAgent(): Promise<string | null>;
  nameOf(memberId: string): Promise<string>;
  audit(c: Db, agentKey: string, op: string, before: unknown, after: unknown, actor: string): Promise<void>;
  /** 허락이 거둬졌거나 계정이 바뀌었다 — 도는 실행을 곧바로 다시 본다. */
  recheck(): void;
  now(): number;
}

export interface Judged { account: AccountRef; use: RunAccountRef | null; availability: ExecutionAvailability }
const seatRef = (memberId: string): RunAccountRef => ({ kind: "service_seat", provider: linkedSource(memberId) === "codex" ? "openai" : "anthropic", memberId });
interface AccountRow { account: AccountRef; uses: AccountUse[]; consentAt: string | null; version: number }
const missingTable = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");

export interface AgentAccounts {
  port: AgentAccountPort;
  /**
   * 지정된 계정(account)과, 이 요청에 지금 쓸 수 있나. agentKey 가 없으면 기본 에이전트. use = 실제로 로그인할 계정 하나 — 공용 구독이면 앞에서부터 지금 쓸 수 있는 것이고, 없으면 null.
   *  not = 이 실행에서 이미 실패한 공용 구독(다시 고르지 않는다).
   */
  judge(q: { agentKey: string | null; requester: Requester | null; not?: readonly string[] }): Promise<Judged>;
  /** 이 계정으로 도는 실행을 멈춰야 하나 — 멈춰야 하면 까닭. */
  stopReason(agentKey: string, account: RunAccountRef): Promise<string | null>;
  /** 실행이 끝났다 — 실패 글이 계정 탓이면 적고, 성공이면 적힌 막힘을 지운다. */
  note(account: RunAccountRef, o: { ok: boolean; text: string | null }): Promise<void>;
  /** 공용 구독에 마지막으로 난 막힘(목록 화면) — 성공하거나 다시 로그인하면 지워진다. */
  seatState(memberId: string): Promise<{ limitedUntil: number | null; loginFailedAt: number | null }>;
  /** 그 계정에 다시 로그인했다 — 적힌 막힘을 지운다. */
  forget(account: RunAccountRef): Promise<void>;
  /** 주인이 비활성이 됐다 — 허락을 지운다(다시 활성이 돼도 되살아나지 않게). 지운 수. */
  dropOwner(memberId: string, actor: string): Promise<number>;
}

export function createAccounts(d: AccountDeps): AgentAccounts {
  const read = async (db: Db, agentKey: string, lock = false): Promise<AccountRow | null> => {
    const r = await one(db, `SELECT account, consent_uses, consent_at, version FROM org_agent_account WHERE agent_key=$1${lock ? " FOR UPDATE" : ""}`, [agentKey]);
    return r ? { account: r.account as AccountRef, uses: (r.consent_uses ?? []) as AccountUse[], consentAt: r.consent_at ? new Date(r.consent_at).toISOString() : null, version: Number(r.version) } : null;
  };
  //  표가 아직 없는 롤 창 — 지정이 있을 수 없으니 기본값이다.
  const rowOf = (agentKey: string): Promise<AccountRow | null> => read(itemsPool, agentKey).catch((e) => { if (missingTable(e)) return null; throw e; });
  const viewOf = (agentKey: string, r: AccountRow | null): AgentAccountView => ({
    agentKey, account: r?.account ?? DEFAULT_ACCOUNT, chosen: r !== null, version: r?.version ?? 0,
    consent: { required: r?.account.kind === "member", granted: !!r?.uses.length, uses: r?.uses ?? [], at: r?.consentAt ?? null },
  });
  const blockOf = async (a: AccountRef): Promise<{ limitedUntil: number | null; loginFailedAt: number | null }> => {
    const r = await one(itemsPool, `SELECT limited_until, login_failed_at FROM org_model_account_state WHERE account_key=$1`, [accountKey(a)]).catch((e) => { if (missingTable(e)) return null; throw e; });
    return { limitedUntil: r?.limited_until ? +new Date(r.limited_until) : null, loginFailedAt: r?.login_failed_at ? +new Date(r.login_failed_at) : null };
  };
  const unknown = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

  async function availabilityOf(account: RunAccountRef, uses: readonly AccountUse[], requester: Requester | null): Promise<ExecutionAvailability> {
    const who = account.kind === "workspace_key" ? null : account.memberId;
    const [surface, daily, key, ownerActive, seatOn, login, block] = await Promise.all([
      unknown(d.surface()), who ? null : d.dailyLimitUntil(), who ? null : unknown(d.workspaceKey()), account.kind === "member" ? unknown(d.activeHuman(who!)) : null,
      account.kind === "service_seat" ? unknown(d.seatOn(who!)) : null, who ? unknown(d.loggedIn(who, account.provider)) : null, blockOf(account)]);
    const limitedUntil = daily === null ? block.limitedUntil : Math.max(daily, block.limitedUntil ?? 0);
    const replaced = key?.since != null && block.loginFailedAt !== null && key.since > block.loginFailedAt;
    return judgeAccount({ account, uses, requester, surface, key: key?.has ?? null, ownerActive, seatOn, login, loginFailedAt: replaced ? null : block.loginFailedAt, limitedUntil, now: d.now() });
  }
  /** 공용 구독에서 앞에서부터 지금 쓸 수 있는 것. 없으면 왜 없는지. not 에 든 것은 고르지 않되 까닭을 말할 때는 센다. */
  async function pickShared(agentKey: string | null, requester: Requester | null, not: readonly string[] = []): Promise<Omit<Judged, "account">> {
    const seen: ExecutionAvailability[] = [];
    for (const m of await d.shared()) {
      if (agentKey && d.sharedEligible && !await d.sharedEligible(agentKey, m)) {
        seen.push({ available: false, code: "use_not_allowed", message: "이 에이전트의 실행 컴퓨터나 모델에 맞는 공용 구독이 없어요.", fix: null, until: null });
        continue;
      }
      const use = seatRef(m), availability = await availabilityOf(use, [], requester);
      if (availability.available && !not.includes(m)) return { use, availability };
      seen.push(availability);
    }
    return { use: null, availability: sharedRefusal(seen) };
  }
  async function judge(x: { agentKey: string | null; requester: Requester | null; not?: readonly string[] }): Promise<Judged> {
    const agentKey = x.agentKey ?? (await d.defaultAgent());
    const r = agentKey ? await rowOf(agentKey) : null;
    const account = r?.account ?? DEFAULT_ACCOUNT;
    if (account.kind === "shared") return { account, ...(await pickShared(agentKey, x.requester, x.not)) };
    return { account, use: account, availability: await availabilityOf(account, r?.uses ?? [], x.requester) };
  }

  async function assertManages(actor: string, agentKey: string): Promise<void> {
    const ok = await d.manages(actor, agentKey);
    if (ok === null) throw new HttpError(404, `에이전트 '${agentKey}' 가 없습니다`, { body: { code: "not_found" } });
    if (!ok) throw new HttpError(403, "실행 계정은 그 에이전트의 책임자나 관리자가 정합니다", { body: { code: "not_sponsor" } });
  }
  const usesOf = (uses: unknown): AccountUse[] => {
    const xs = Array.isArray(uses) ? [...new Set(uses)] : null;
    if (!xs || xs.some((u) => !ACCOUNT_USES.includes(u as AccountUse))) throw new HttpError(400, `uses 는 ${ACCOUNT_USES.join(" · ")} 가운데서 고릅니다`);
    return xs as AccountUse[];
  };

  /** 고치기 한 번 — 행을 잠그고 바꾼 뒤 같은 트랜잭션에서 감사를 남긴다. */
  async function change(agentKey: string, op: string, actor: string, fn: (cur: AccountRow | null) => Omit<AccountRow, "version" | "consentAt"> | null): Promise<AgentAccountView> {
    return withTx(async (c) => {
      const cur = await read(c, agentKey, true);
      const next = fn(cur);
      if (!next) return viewOf(agentKey, cur);
      const args = [agentKey, JSON.stringify(next.account), actor, next.uses];
      const done = cur
        ? await c.query(`UPDATE org_agent_account SET account=$2::jsonb, chosen_by=CASE WHEN account=$2::jsonb THEN chosen_by ELSE $3 END, chosen_at=CASE WHEN account=$2::jsonb THEN chosen_at ELSE now() END,
            consent_uses=$4::text[], consent_at=CASE WHEN cardinality($4::text[])>0 THEN now() END, version=version+1, updated_at=now() WHERE agent_key=$1`, args)
        : await c.query(`INSERT INTO org_agent_account(agent_key, account, chosen_by, consent_uses, consent_at) VALUES ($1,$2::jsonb,$3,$4::text[], CASE WHEN cardinality($4::text[])>0 THEN now() END) ON CONFLICT DO NOTHING`, args);
      if (!done.rowCount) throw stale();
      const after = (await read(c, agentKey))!;
      const slim = (r: AccountRow | null): unknown => (r ? { account: r.account, uses: r.uses } : null);
      await d.audit(c, agentKey, op, slim(cur), slim(after), actor);
      return viewOf(agentKey, after);
    });
  }
  const stale = (): HttpError => new HttpError(409, "그 사이 실행 계정이 바뀌었습니다 — 다시 읽고 고르세요", { body: { code: "stale" } });
  const mine = (cur: AccountRow | null, owner: string): AccountRow => {
    if (cur?.account.kind !== "member" || cur.account.memberId !== owner) throw new HttpError(403, "계정을 써도 된다는 허락은 그 계정의 주인만 하고 거둡니다", { body: { code: "not_owner" } });
    return cur;
  };

  const port: AgentAccountPort = {
    view: async (agentKey) => viewOf(agentKey, await rowOf(agentKey)),
    async choices(agentKey, actor) {
      const cur = await rowOf(agentKey);
      const list: Array<{ account: AccountRef; label: string }> = [{ account: DEFAULT_ACCOUNT, label: "워크스페이스 API 키" }, { account: SHARED_ACCOUNT, label: "공용 구독" }];
      for (const m of await d.seats()) list.push({ account: seatRef(m), label: `${await d.nameOf(m)} 님의 구독(공용으로 지정)` });
      if (await d.activeHuman(actor)) {
        list.push({ account: { kind: "member", provider: "anthropic", memberId: actor }, label: "내 Claude 계정" });
        list.push({ account: { kind: "member", provider: "openai", memberId: actor }, label: "내 ChatGPT 계정 · 내 컴퓨터의 정기 업무" });
      }
      if (cur && !list.some((x) => sameAccount(x.account, cur.account))) {
        const a = cur.account;
        list.push({ account: a, label: a.kind === "workspace_key" ? "워크스페이스 API 키" : a.kind === "shared" ? "공용 구독" : a.kind === "member" ? `개인 계정 · ${await d.nameOf(a.memberId)}` : `${await d.nameOf(a.memberId)} 님의 구독(공용으로 지정)` });
      }
      return Promise.all(list.map(async (x): Promise<AccountChoice> => {
        const uses = cur && sameAccount(cur.account, x.account) ? cur.uses : [];
        return { ...x, needsConsent: x.account.kind === "member" && !uses.length, availability: x.account.kind === "shared" ? (await pickShared(agentKey, null)).availability : await availabilityOf(x.account, uses, null) };
      }));
    },
    async choose(agentKey, account, actor, o) {
      const bad = accountRefError(account);
      if (bad) throw new HttpError(400, bad);
      if (account.kind === "service_seat" && linkedSource(account.memberId)) throw new HttpError(400, "팀으로 승격한 계정은 공용 구독에서만 쓸 수 있습니다");
      await assertManages(actor, agentKey);
      if (account.provider === "openai" && (account.kind !== "member" || account.memberId !== actor)) throw new HttpError(403, "본인 ChatGPT 계정만 선택할 수 있습니다");
      const uses = o.uses === undefined ? [] : usesOf(o.uses);
      if (account.provider === "openai" && (uses.length !== 1 || uses[0] !== "own_schedules")) throw new HttpError(400, "내 ChatGPT 계정은 내가 만든 정기 업무에만 쓸 수 있습니다");
      if (uses.length && !(account.kind === "member" && account.memberId === actor)) throw new HttpError(403, "계정을 써도 된다는 허락은 그 계정의 주인만 합니다", { body: { code: "not_owner" } });
      if (account.kind === "member" && !(await d.activeHuman(account.memberId))) throw new HttpError(400, "이 워크스페이스에서 활동 중인 사람의 계정만 지정할 수 있습니다", { body: { code: "not_active" } });
      if (account.kind === "service_seat" && !(await d.seatOn(account.memberId))) throw new HttpError(400, "공용 구독으로 켜진 계정이 아닙니다", { body: { code: "not_a_seat" } });
      if (account.kind === "shared" && !(await d.shared()).length) throw new HttpError(400, "연결된 공용 구독이 없습니다. 관리자가 환경설정의 AI 계정에서 먼저 연결합니다", { body: { code: "no_shared" } });
      const clean: AccountRef = account.kind === "workspace_key" || account.kind === "shared" ? { kind: account.kind, provider: account.provider } : { kind: account.kind, provider: account.provider, memberId: account.memberId };
      let moved = false;
      const v = await change(agentKey, "choose", actor, (cur) => {
        if ((cur?.version ?? 0) !== o.expectedVersion) throw stale();
        const same = sameAccount(cur?.account ?? null, clean);
        if (same && !uses.length) return null;
        moved = !sameAccount(cur?.account ?? DEFAULT_ACCOUNT, clean);
        return { account: clean, uses };
      });
      if (moved) d.recheck();   // 앞 계정으로 도는 실행을 멈춘다
      return v;
    },
    async consent(agentKey, owner, uses) {
      const xs = usesOf(uses);
      if (!xs.length) throw new HttpError(400, "허락할 쓰임을 하나 이상 고르세요");
      if (!(await d.activeHuman(owner))) throw new HttpError(403, "활동 중인 구성원만 허락할 수 있습니다", { body: { code: "not_active" } });
      return change(agentKey, "consent", owner, (cur) => {
        const account = mine(cur, owner).account;
        if (account.provider === "openai" && (xs.length !== 1 || xs[0] !== "own_schedules")) throw new HttpError(400, "내 ChatGPT 계정은 내가 만든 정기 업무에만 쓸 수 있습니다");
        return { account, uses: xs };
      });
    },
    async revoke(agentKey, owner) {
      const v = await change(agentKey, "revoke", owner, (cur) => (mine(cur, owner).uses.length ? { account: cur!.account, uses: [] } : null));
      d.recheck();
      return v;
    },
  };

  return {
    port, judge,
    async stopReason(agentKey, account) {
      if (account.kind === "workspace_key") return null;
      const r = await rowOf(agentKey);
      const seatOn = account.kind !== "service_seat" || await d.seatOn(account.memberId);
      return stopReason(account, {
        account: r?.account ?? DEFAULT_ACCOUNT, uses: r?.uses ?? [],
        ownerActive: account.kind === "member" ? await d.activeHuman(account.memberId) : true, seatOn,
        inShared: account.kind === "service_seat" && (await d.shared()).includes(account.memberId) && (!linkedSource(account.memberId) || seatOn),
      });
    },
    seatState: (memberId) => blockOf(seatRef(memberId)),
    async forget(account) { await itemsPool.query(`DELETE FROM org_model_account_state WHERE account_key=$1`, [accountKey(account)]).catch((e) => { if (!missingTable(e)) throw e; }); },
    async note(account, o) {
      const t = o.ok ? null : troubleOf(o.text, d.now());
      if (!o.ok && !t) return;
      const at = (ms: number | null): Date | null => (ms === null ? null : new Date(ms));
      try {
        if (o.ok) await itemsPool.query(`DELETE FROM org_model_account_state WHERE account_key=$1`, [accountKey(account)]);
        else {
          const args = [accountKey(account), at(t!.kind === "limit" ? t!.until : null), at(t!.kind === "login" ? d.now() : null)];
          const u = await itemsPool.query(`UPDATE org_model_account_state SET limited_until=$2, login_failed_at=$3, updated_at=now() WHERE account_key=$1`, args);
          if (!u.rowCount) await itemsPool.query(`INSERT INTO org_model_account_state(account_key, limited_until, login_failed_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, args);
        }
      } catch (e) { if (!missingTable(e)) throw e; }
    },
    async dropOwner(memberId, actor) {
      await d.dropLinks?.(memberId, actor);
      const rows = await q(itemsPool, `SELECT agent_key FROM org_agent_account WHERE account->>'kind'='member' AND account->>'memberId'=$1 AND cardinality(consent_uses)>0`, [memberId]).catch((e) => { if (missingTable(e)) return []; throw e; });
      for (const r of rows) await change(String(r.agent_key), "owner_inactive", actor, (cur) => (cur && cur.account.kind === "member" && cur.account.memberId === memberId ? { account: cur.account, uses: [] } : null));
      return rows.length;
    },
  };
}
