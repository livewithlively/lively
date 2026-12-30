// 내 컴퓨터의 격리 실행(#6707)에 중앙의 AI 로그인을 빌려준다(#6745) — 중앙에 한 번 로그인해 두면 내 컴퓨터의 격리 실행도 그 계정으로 돈다.
//  · 보내는 것은 접근 토큰뿐이다. 갱신 토큰은 중앙에 있고 갱신도 중앙이 한다. 그 사람의 컴퓨터에 그 사람의 로그인만 보낸다.
//  · 사람이 그 격리 실행에서 직접 로그인했으면 그것을 쓴다(node/guest-login 이 덮지 않는다).
//  · Claude 는 중앙이 갱신하는 순간 앞 토큰이 끊긴다(실측 2026-12-23). 도구는 2초쯤만 다시 해 보므로, 갱신할 때가 되면 1초마다 보고 새 토큰을 곧바로 보낸다.
//  언제 주나: 게스트가 붙을 때 · 세션을 만들기 직전 · 토큰이 끝나 갈 때 · 중앙에서 로그인하거나 로그아웃했을 때 · 빌려준 것이 게스트에서 지워졌을 때. 꺼진 게스트에는 다음에 붙을 때 준다.
import { createHash } from "node:crypto";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { LentAi, LentState } from "../node/guest-login.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import type { Provider } from "./choose.js";

export interface GuestLoginDeps {
  /** 그 사람의 중앙 로그인에서 접근 토큰만 든 파일. needMs 보다 적게 남았으면 갱신을 시도한다. 로그인이 없으면 null, 잠깐 읽지 못하면 던진다. */
  file(memberId: string, provider: Provider, needMs: number): Promise<{ text: string; token: string; until: number | null } | null>;
  send(nodeId: string, ai: LentAi, file: string | null, member: string): Promise<LentState>;
  /** 붙어 있고, 로그인을 받을 줄 아는 게스트인가. */
  online(nodeId: string): boolean;
  /** 꺼진 동안에도 화면이 말할 수 있게 남긴다. */
  remember(nodeId: string, lent: Partial<Record<LentAi, LentState>>): Promise<void>;
  workspace(): string;
  later(fn: () => Promise<void>, ms: number): void;
  now(): number;
}
const PROVIDER: Readonly<Record<LentAi, Provider>> = Object.freeze({ claude: "anthropic", codex: "openai" });
export const LENT_AIS = ["claude", "codex"] as const;
/** 이만큼 남으면 갱신을 시도한다 — Claude Code 는 5분쯤 남아야 갱신한다. ChatGPT 는 아무 때나 되고 열흘쯤 간다. */
const RENEW_MS: Readonly<Record<LentAi, number>> = Object.freeze({ claude: 4.5 * 60_000, codex: 30 * 60_000 });
/** 그 사람의 중앙 세션이 먼저 갱신할 수 있다 — 갱신할 때보다 조금 앞에서부터 자주 본다. */
const WATCH_MS = 90_000, WATCH_EVERY_MS = 1_000, RETRY_MS = 30_000;

/**
 * 격리 실행에 두는 ChatGPT 로그인은 «다른 프로그램이 준 토큰» 이라고 적는다(#6999).
 *  중앙의 파일대로 "chatgpt" 라고 두면 코덱스가 제 로그인으로 안다. 거기서 로그아웃하거나 다른 계정으로 로그인을 시작하는 순간 그 토큰을 OpenAI 에서 거두고, 중앙의 갱신 토큰까지 무효가 되어 그 사람의 코덱스가 모두 멈춘다.
 *  "chatgptAuthTokens" 는 거두지 않는다. 모델 요청 · 토큰이 끝난 뒤 파일을 다시 읽는 것 · 이어 열기는 같다. 문서에 없는 동작이라 코덱스 판이 바뀌면 다시 잰다(scripts/harness-probe/login-token/codex-revoke.mjs).
 *  여기서만 바꾼다. 같은 파일을 빌리는 에이전트 실행(agent-runtime/job-bridge)은 "chatgpt" 만 받는다.
 */
const forGuest = (ai: LentAi, text: string): string => (ai === "codex" ? JSON.stringify({ ...(JSON.parse(text) as Record<string, unknown>), auth_mode: "chatgptAuthTokens" }) : text);

interface Given { mark: string | null; until: number | null; state: LentState }
interface Seat { node: string; member: string; given: Partial<Record<LentAi, Given>>; going: Promise<void> | null; turn: number; renewing: Set<LentAi> }
type CheckCodex = () => Promise<import("../terminal/codex-login-probe.js").AiLoginAlive | "checking">;
export interface GuestLogins {
  /** 게스트가 붙었다 — 지금 로그인을 주고, 떠날 때까지 이어서 돌본다. */
  attached(nodeId: string, memberId: string): Promise<void>;
  /** 세션을 만들기 직전 — 줄 것이 있으면 준다. 새 격리에서 코덱스를 빌릴 때만 확인 실패를 알린다. */
  beforeSession(nodeId: string, memberId: string, checkCodex?: CheckCodex): Promise<void>;
  /** 그 사람이 중앙에서 로그인하거나 로그아웃했다. */
  changed(memberId: string): Promise<void>;
  /** 게스트의 로그인 표(AI → 있나) — 빌려준 것이 없어졌으면 곧바로 다시 준다. 다른 계정으로 로그인하려다 그만두면 도구가 앞 로그인을 지운 채 끝난다(#6999). */
  reported(nodeId: string, memberId: string, logins: Readonly<Record<string, boolean>>): Promise<void>;
  /** 그 사람이 게스트에서 로그아웃한다 — 빌려준 것이면 다음 세션까지 되돌리지 않는다. */
  signedOut(nodeId: string, ai: LentAi): void;
}

export function createGuestLogins(d: GuestLoginDeps): GuestLogins {
  const seats = new Map<string, Seat>(), keyOf = (node: string): string => `${d.workspace()}|${node}`;
  //  토큰으로 가른다 — 파일에는 읽은 시각도 들어 있어(ChatGPT), 글 전체로 가르면 볼 때마다 바뀐 것이 된다.
  const markOf = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 16);

  /** 바뀐 것만 보낸다. fresh = 게스트에 무엇이 있는지 모른다(막 붙었다 · 세션을 만든다) — 같은 것이라도 보낸다. */
  async function giveOne(s: Seat, ai: LentAi, needMs: number, fresh: boolean): Promise<void> {
    const f = await d.file(s.member, PROVIDER[ai], needMs), mark = f ? markOf(f.token) : null, was = s.given[ai];
    if (!fresh && was && was.mark === mark) { was.until = f?.until ?? null; return; }
    const state = await d.send(s.node, ai, f && forGuest(ai, f.text), s.member);
    s.given[ai] = { mark, until: f?.until ?? null, state };
    if (state !== was?.state) await d.remember(s.node, Object.fromEntries(LENT_AIS.flatMap((k) => (s.given[k] ? [[k, s.given[k]!.state]] : [])))).catch((e) => logger.warn({ node: s.node, err: (e as Error)?.message }, "[guest-login] 빌려준 것을 적지 못했다"));
    if (state === "lent" && mark !== was?.mark) logger.info({ node: s.node, ai, until: f?.until ? new Date(f.until).toISOString() : null }, "[guest-login] 격리 실행에 중앙의 로그인을 빌려줬다");
  }
  /** 하나가 안 돼도 다른 하나는 준다. 잠깐 읽지 못한 것이면 있던 것을 지우지 않는다. */
  const give = (s: Seat, fresh: boolean, ais: readonly LentAi[] = LENT_AIS): Promise<void> => (s.going ??= Promise.all(ais.map((ai) => giveOne(s, ai, fresh ? RENEW_MS[ai] : 0, fresh).catch((e) => {
    logger.warn({ node: s.node, ai, err: (e as Error)?.message }, "[guest-login] 중앙의 로그인을 격리 실행에 주지 못했다 — 조금 뒤 다시 본다");
  }))).then(() => undefined).finally(() => { s.going = null; }));

  /** 이 로그인을 다음에 볼 때까지(ms). 볼 일이 없으면 null — 로그인하면 changed 가, 다시 붙으면 attached 가 부른다. */
  function waitOf(s: Seat, ai: LentAi): number | null {
    const g = s.given[ai];
    if (!g) return RETRY_MS;   // 아직 주지 못했다
    if (g.state !== "lent" || g.until === null) return null;
    const left = g.until - RENEW_MS[ai] - WATCH_MS - d.now();
    return left > 0 ? left : d.now() < g.until + RETRY_MS ? WATCH_EVERY_MS : RETRY_MS;
  }
  function plan(s: Seat): void {
    const turn = ++s.turn, waits = LENT_AIS.flatMap((ai) => { const ms = waitOf(s, ai); return ms === null ? [] : [{ ai, at: d.now() + ms }]; });
    if (!waits.length) return;
    d.later(async () => {
      if (s.turn !== turn || seats.get(keyOf(s.node)) !== s) return;
      if (!d.online(s.node)) { seats.delete(keyOf(s.node)); return; }
      //  갱신은 뒤에서 한 번만 시킨다. 도구가 끝나기를 기다리지 않고 파일이 바뀌는 순간 보낸다.
      for (const ai of LENT_AIS) {
        const g = s.given[ai];
        if (g?.state !== "lent" || g.until === null || s.renewing.has(ai) || g.until - d.now() > RENEW_MS[ai]) continue;
        s.renewing.add(ai);
        void d.file(s.member, PROVIDER[ai], RENEW_MS[ai]).catch(() => undefined).finally(() => { d.later(async () => { s.renewing.delete(ai); }, RETRY_MS); });
      }
      //  때가 된 것만 읽는다 — 읽기 한 번이 그 사람의 자리에서 프로그램을 하나 띄운다.
      await give(s, false, waits.filter((x) => x.at <= d.now()).map((x) => x.ai)); plan(s);
    }, Math.min(...waits.map((x) => x.at)) - d.now());
  }
  const start = async (nodeId: string, memberId: string, again: boolean): Promise<LentState | undefined> => {
    const k = keyOf(nodeId), had = seats.get(k), s: Seat = !again && had?.member === memberId ? had : { node: nodeId, member: memberId, given: {}, going: null, turn: 0, renewing: new Set() };
    if (had && had !== s) had.turn++;
    seats.set(k, s);
    while (s.going) await s.going;
    if (seats.get(k) !== s) return;
    const prev = s.given.codex;
    await give(s, true);
    plan(s);
    // 이번 전달에 실패했다면 앞서 보관한 상태를 성공으로 오인하지 않는다.
    if (seats.get(k) === s && prev !== s.given.codex) return s.given.codex?.state;
  };
  return {
    attached: async (nodeId, memberId) => { await start(nodeId, memberId, true); },
    async beforeSession(nodeId, memberId, checkCodex) {
      if (!d.online(nodeId)) return;
      const deliver = async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([start(nodeId, memberId, false), new Promise<undefined>((r) => {
            timer = setTimeout(() => r(undefined), checkCodex ? 30_000 : 15_000);
          })]);
        } catch {
          logger.warn({ node: nodeId }, "[guest-login] 세션을 만들기 전에 로그인을 주지 못했다");
          return undefined;
        } finally { clearTimeout(timer); }
      };
      const state = await deliver();
      if (!checkCodex || state === "own" || state === "none") return;
      const failed = () => new HttpError(503, "분리된 공간에 ChatGPT 로그인을 전달하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      if (!state) throw failed();
      // 파일 만료 전에도 로그인이 취소될 수 있다. 중앙 확인 중 갱신된 파일까지 보낸 뒤 시작한다.
      let status = await checkCodex();
      // 같은 중앙 확인을 이어 기다린다(한 번에 최대 8초). 확인 지연과 로그인 거부는 구분한다.
      for (let i = 0; i < 2 && status === "checking"; i++) status = await checkCodex();
      if (status === "checking" || status === "unknown") throw new HttpError(503, "중앙 컴퓨터의 ChatGPT 로그인을 아직 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      if (status === "dead" || status === "none") throw new HttpError(409, "중앙 컴퓨터에서 ChatGPT에 다시 로그인한 뒤 분리된 공간을 열어 주세요.");
      const latest = await deliver();
      if (!latest || latest === "none") throw failed();
    },
    async changed(memberId) {
      const w = `${d.workspace()}|`;
      await Promise.all([...seats].filter(([k, s]) => k.startsWith(w) && s.member === memberId && d.online(s.node)).map(async ([, s]) => { await s.going; await give(s, false); plan(s); }));
    },
    async reported(nodeId, memberId, logins) {
      const s = seats.get(keyOf(nodeId)), gone = LENT_AIS.filter((ai) => logins[ai] === false && s?.given[ai]?.state === "lent");
      if (!s || s.member !== memberId || !gone.length || !d.online(nodeId)) return;
      await s.going;
      for (const ai of gone) delete s.given[ai];   // 되돌리지 못하면 plan 이 조금 뒤 다시 준다
      await give(s, true, gone); plan(s);
    },
    signedOut(nodeId, ai) { const g = seats.get(keyOf(nodeId))?.given[ai]; if (g?.state === "lent") g.state = "none"; },
  };
}

/** 그 사람의 자리에 닿지 않으면 이만큼은 다시 묻지 않는다 — 화면이 그릴 때마다 기다리지 않게. */
const unreached = new Map<string, number>();
/** 이 격리 실행이 중앙의 로그인으로 도는 AI — 화면이 묻는다. 거기서 직접 로그인한 것은 빼고, 중앙에 로그인해 둔 것이다(아직 깨우지 않았어도). 확인이 늦으면 남겨 둔 값으로 답한다. */
export async function lentAis(memberId: string, was: Record<string, string> | undefined): Promise<LentAi[]> {
  const { logins } = await import("./logins.js"), k = `${currentTenant()?.id ?? ""}|${memberId}`;
  const on = async (ai: LentAi): Promise<boolean> => {
    if (was?.[ai] === "own") return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const v = (unreached.get(k) ?? 0) > Date.now() ? null : await Promise.race([logins.atHome({ kind: "login", provider: PROVIDER[ai], id: memberId }).catch(() => null), new Promise<null>((r) => { timer = setTimeout(() => r(null), 1500); })]).finally(() => clearTimeout(timer));
    if (v === null) unreached.set(k, Math.max(unreached.get(k) ?? 0, Date.now() + 30_000));
    return v ?? was?.[ai] === "lent";
  };
  const got = await Promise.all(LENT_AIS.map(on));
  return LENT_AIS.filter((_, i) => got[i]);
}

let once: Promise<GuestLogins> | null = null;
/** 이 프로세스의 것. 워크스페이스는 부를 때의 문맥에서 읽는다. */
export const guestLogins = (): Promise<GuestLogins> => (once ??= (async () => {
  const [reg, { centralLoginFile }, { rememberGuestLent }] = await Promise.all([import("../node/registry.js"), import("./logins.js"), import("../node/guest.js")]);
  return createGuestLogins({
    file: centralLoginFile,
    send: async (nodeId, ai, file, member) => {
      const menu = ai === "codex" && file && !reg.nodeModelMenus(nodeId)?.codex
        ? await (await import("../terminal/member-model-menus.js")).lentCodexMenu(member).catch(() => null) : null;
      return (await reg.nodeRpc<{ state: LentState }>(nodeId, "lendLogin", { ai, file, menu }, 20_000)).state;
    },
    online: (id) => reg.nodeOnline(id) && reg.nodeSupports(id, "lendLogin"),
    remember: rememberGuestLent,
    workspace: () => currentTenant()?.id ?? "",
    later: (fn, ms) => { const t = currentTenant(), run = (): void => { void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn())).catch((e) => logger.warn({ err: (e as Error)?.message }, "[guest-login] 다시 보지 못했다")); }; setTimeout(run, ms).unref?.(); },
    now: () => Date.now(),
  });
})().catch((e) => { once = null; throw e; }));
