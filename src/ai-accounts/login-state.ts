// 이 세션이 쓰는 ChatGPT 로그인이 살아 있나 (#6999) — 세션 화면이 Codex 가 꺼진 것을 보고 묻는다(web/session-login-bar.ts).
//
//  어느 로그인인가: 중앙 컴퓨터의 세션은 중앙의 로그인으로 돈다. 내 컴퓨터의 격리 실행도 거기서 따로 로그인하지 않았으면 중앙의 것을 빌려 쓴다(guest-login).
//  그 밖의 내 컴퓨터는 그 컴퓨터의 로그인이다. 거기에 물을 길은 없어, 로그인 파일이 없다는 것만 안다.
//
//  확인에는 코덱스를 한 번 띄운다(3~11초 실측 — terminal/codex-login-probe.ts). 그동안 요청을 붙들지 않고 «확인 중» 으로 답하고, 다시 물으면 같은 확인을 이어서 기다린다.
//  사람이 다시 로그인하면 앞의 답을 버린다(forget) — 로그인을 마쳤는데 «끊겼습니다» 라고 하지 않는다.
import { randomUUID } from "node:crypto";
import type { LivelyUser } from "../context.js";
import { logger } from "../log.js";
import { guestOf } from "../node/guest.js";
import type { OrgNode } from "../node/store.js";
import { currentTenant } from "../org/tenant-context.js";
import type { AiLoginAlive } from "../terminal/codex-login-probe.js";

export interface SessionLogin {
  /** 이 화면이 로그인을 살필 수 있는 AI. 아니면 null. */
  ai: "codex" | null;
  state?: AiLoginAlive | "checking";
  /** 로그인할 자리 — 중앙 컴퓨터, 또는 이 세션이 도는 그 컴퓨터(node). */
  seat?: "central" | "device";
  node?: string;
}

/** (순수) 이 컴퓨터의 세션은 어느 로그인으로 도나. 빌려줄 수 없는 옛 판의 격리 실행은 거기에 로그인해야 한다. */
export function loginSeatFor(n: Pick<OrgNode, "guest" | "agent_caps">, ai: "codex"): "central" | "device" {
  const g = guestOf(n.guest);
  return g && n.agent_caps?.includes("lendLogin") && g.lent?.[ai] !== "own" ? "central" : "device";
}

export interface LoginStateDeps {
  /** 중앙 자리에서 코덱스에 묻는다. session 은 지금 떠 있을 수 있는 이 사람의 중앙 세션이다(그 자리에서 물으면 새 자리를 만들지 않는다). */
  ask(user: LivelyUser, session: string | null): Promise<AiLoginAlive>;
  workspace(): string;
  now(): number;
}

/** 한 요청이 기다리는 시간 · 답을 남겨 두는 시간(화면이 이어서 묻고, 같은 사람의 다른 세션이 함께 쓴다) · 모른다는 답을 남겨 두는 시간. */
const TIMES = { waitMs: 8_000, keepMs: 20_000, unknownMs: 5_000 };
interface Ask { p: Promise<AiLoginAlive>; got: { state: AiLoginAlive; at: number } | null }

export function createLoginState(d: LoginStateDeps, t: typeof TIMES = TIMES) {
  const asks = new Map<string, Ask>();
  const keyOf = (member: string): string => `${d.workspace()}|${member}`;
  const stale = (a: Ask): boolean => !!a.got && d.now() - a.got.at >= (a.got.state === "unknown" ? t.unknownMs : t.keepMs);
  return {
    /** 중앙의 로그인이 살아 있나. 확인이 길어지면 checking — 다시 부르면 같은 확인을 기다린다. */
    async central(user: LivelyUser, session: string | null): Promise<AiLoginAlive | "checking"> {
      const k = keyOf(user.userId);
      for (const [key, a] of asks) if (stale(a)) asks.delete(key);
      let a = asks.get(k);
      if (!a) {
        const mine: Ask = { p: d.ask(user, session).catch((e) => { logger.warn({ err: (e as Error)?.message }, "ChatGPT 로그인 상태를 확인하지 못했다"); return "unknown" as const; }), got: null };
        void mine.p.then((state) => { mine.got = { state, at: d.now() }; });
        asks.set(k, a = mine);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([a.p, new Promise<"checking">((r) => { timer = setTimeout(() => r("checking"), t.waitMs); })]); }
      finally { clearTimeout(timer); }
    },
    /** 그 사람이 중앙에 로그인하거나 로그아웃했다 — 앞의 답과, 그때 돌던 확인의 답을 쓰지 않는다. */
    forget(member: string): void { asks.delete(keyOf(member)); },
  };
}

export interface AskSeat {
  /** 떠 있는 그 세션의 자리에서 묻는다. 거기서 물을 수 없으면 null. */
  inSession(session: string): Promise<string | null>;
  /** 이 이름의 자리를 새로 띄워 묻는다. */
  atSeat(seat: string): Promise<string>;
  drop(seat: string): Promise<void>;
}
/**
 * 떠 있는 세션에서 묻고, 안 되면 자리를 하나 띄워 묻는다. 정한 시간이 지나면 null.
 *  자리는 확인마다 따로 쓴다 — 다시 로그인하면 앞의 확인이 도는 중에 새 확인을 시작하는데, 같은 자리를 쓰면 앞의 것이 치우면서 새 확인을 죽인다.
 *  치우는 것은 답을 받은 뒤다 — 뜨는 중에 치우면 치울 것을 찾지 못해 남는다.
 */
export async function askInSeat(d: AskSeat, session: string | null, limitMs: number): Promise<string | null> {
  let over = false, timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => { over = true; r(null); }, limitMs); });
  const work = async (): Promise<string | null> => {
    const here = session ? await d.inSession(session).catch(() => null) : null;
    if (here !== null || over) return here;
    const seat = `codex-login-state-${randomUUID().slice(0, 8)}`;
    try { return await d.atSeat(seat); } finally { await d.drop(seat).catch(() => undefined); }
  };
  try { return await Promise.race([work(), late]); } finally { clearTimeout(timer); }
}

/** 코덱스가 답하는 상한(codex-login-probe PROBE_TIMEOUT_MS)에 자리를 띄우는 시간을 더한 값. */
const ASK_MS = 70_000;
async function askAtCentral(user: LivelyUser, session: string | null): Promise<AiLoginAlive> {
  const [{ loginSeatOf }, { memberOsState }, run, probe] = await Promise.all([import("../terminal/headless-login-service.js"), import("../terminal/profiles.js"), import("../terminal/ai-login-run.js"), import("../terminal/codex-login-probe.js")]);
  const osUser = await loginSeatOf(user);
  if (!osUser && await memberOsState(user) !== "none") return "none";   // 중앙에 이 사람의 자리가 아직 없다
  const script = probe.codexLoginProbeScript(run.loginHomeOf(osUser));
  return probe.readCodexLoginProbe(await askInSeat({
    inSession: (id) => run.runInSessionSh(id, script), atSeat: (seat) => run.spawnAtLoginSeat(user, osUser, seat, script), drop: (seat) => run.dropLoginSession(user, seat),
  }, session, ASK_MS));
}

export const loginState = createLoginState({ ask: askAtCentral, workspace: () => currentTenant()?.id ?? "", now: Date.now });

export interface SessionLoginDeps {
  node(id: string): Promise<Pick<OrgNode, "guest" | "agent_caps" | "owner_member"> | null | undefined>;
  /** 그 컴퓨터가 알려 온 로그인(파일이 있나). 꺼져 있거나 모르면 null. */
  logins(id: string): Promise<Record<string, boolean> | null | undefined>;
  central(user: LivelyUser, session: string | null): Promise<AiLoginAlive | "checking">;
}
const real: SessionLoginDeps = {
  node: async (id) => (await import("../node/store.js")).getNode(id),
  logins: async (id) => (await import("../node/registry.js")).liveNodes().find((n) => n.id === id)?.logins,
  central: (user, session) => loginState.central(user, session),
};
/** 세션 하나의 답. node 는 그 세션이 도는 컴퓨터(중앙이면 null)다. */
export async function sessionLogin(s: { id: string; harness: string; node: string | null }, user: LivelyUser, d: SessionLoginDeps = real): Promise<SessionLogin> {
  if (s.harness !== "codex") return { ai: null };
  if (!s.node) return { ai: "codex", state: await d.central(user, s.id), seat: "central" };
  const n = await d.node(s.node);
  if (n && loginSeatFor(n, "codex") === "central") return { ai: "codex", state: await d.central(user, null), seat: "central" };
  //  남의 컴퓨터가 알려 온 것은 그 주인의 로그인이다.
  const none = n?.owner_member === user.userId && (await d.logins(s.node))?.codex === false;
  return { ai: "codex", state: none ? "none" : "unknown", seat: "device", node: s.node };
}
