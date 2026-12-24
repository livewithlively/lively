// AI 계정의 로그인 — 있나 · 지금 어느 계정인가 · 실행에 넣을 짧은 토큰(#6745).
//  로그인은 중앙에 한 번만 해 둔다. 갱신 토큰은 중앙(그 사람의 홈 · 자격 저장소)에만 있고, 실행에는 접근 토큰만 나간다. 갱신은 늘 제공사의 공식 도구가 그 사람의 자리에서 한다.
//  자격은 두 곳에 있다.
//   · 자격 저장소(member_secret · 주인 member:<id>) — 자동 실행용으로 따로 연결한 것, 추가로 등록한 로그인, 워크스페이스에 바로 등록한 로그인.
//   · 그 사람의 중앙 홈 — 세션을 여는 데 쓰는 정식 로그인. 접근 토큰만 읽는다(terminal/direct-collect-login · session-login-lease).
//  한 사람에게 둘 다 있으면 나중에 로그인한 것이 그 사람의 계정이다 — 화면에서 계정을 바꿨는데 에이전트가 예전 것을 계속 쓰지 않게. 언제 로그인했는지 모르면 저장소의 것이다(종전과 같다).
//  매니지드의 정리 업무(증류 · 카테고리 붙이기 · 관리기)는 duty-live 를 거쳐 여기서 빌린다. 위탁 · 코드 분류와 셀프호스팅의 그 업무는 시킨 사람이나 정해 둔 사람의 로그인으로 시작하고, 막히면 delegate-live 를 거쳐 여기서 빌린다.
import { createHash } from "node:crypto";
import type { LivelyUser } from "../context.js";
import { logger } from "../log.js";
import { parseCodexAuth } from "../org/credentials/codex-auth.js";
import { currentTenant } from "../org/tenant-context.js";
import { BRAND, type Account, type Provider } from "./choose.js";

/** 저장소의 자격 종류와, 게이트웨이 안에서만 쓰는 env 이름(node/sandbox-credentials.SANDBOX_CREDS 와 같은 값). */
const SECRET: Readonly<Record<Provider, { kind: string; env: string }>> = Object.freeze({ anthropic: { kind: "claude_setup_token", env: "CLAUDE_CODE_OAUTH_TOKEN" }, openai: { kind: "codex_auth_json", env: "CODEX_AUTH_JSON" } });
/** 구성원 id 가 아니라 로그인 하나의 이름표 — own- = 그 사람이 더한 로그인 · shared- = 워크스페이스에 바로 등록한 로그인. */
const TAG_RE = /^(?:own-(?:claude|codex)-[0-9a-f]{16}|shared-claude-[0-9a-f]{8})$/;
export const isLoginTag = (id: string): boolean => TAG_RE.test(id);
const mark = (kind: string, v: string): string => `${kind}:${createHash("sha256").update(v).digest("hex").slice(0, 16)}`;

export interface HomeLogin { present: boolean; /** 계정의 표지(되돌릴 수 없는 짧은 값). 모르면 null. */ account: string | null }
export interface LoginDeps {
  /** issuedAt = 사람이 로그인한 때(ISO). updatedAt 은 토큰을 갱신해도 바뀐다. */
  secret(id: string, kind: string): Promise<{ value: string | null; updatedAt: string | null; issuedAt: string | null }>;
  /** 그 사람이 중앙 컴퓨터에서 마지막으로 로그인을 마친 때(ISO). 모르면 null. */
  homeLoginAt(memberId: string, provider: Provider): Promise<string | null>;
  /** 그 사람의 중앙 홈에 있는 로그인. 읽지 못하면 던진다. */
  home(memberId: string): Promise<Record<Provider, HomeLogin>>;
  /** 그 사람의 중앙 홈에서 접근 토큰을 빌린다. 로그인이 없거나 갱신되지 않으면 null. */
  borrow(memberId: string, provider: Provider, needMs: number): Promise<{ value: string; until: number | null } | null>;
  /** 저장소에만 있는 더한 ChatGPT 로그인을 갱신한다(ai-accounts/renew). 다시 로그인해야 하면 null, 잠깐 막혔으면 던진다. */
  renew(tag: string, needMs: number): Promise<{ value: string; until: number } | null>;
  workspace(): string;
  now(): number;
}

/** 로그인 확인은 그 사람의 자리에서 파일을 읽어 비싸다 — 이만큼 기억한다. 못 읽은 것은 기억하지 않는다. */
export const FACT_TTL_MS = 60_000;
/** 토큰을 이만큼 기다린다. 갱신이 더 걸리면 «곧 된다» 로 답하고 뒤에서 마친다. */
export const LEASE_WAIT_MS = 10_000;
/** 이미 뜬 작업이 토큰을 받을 때는 더 기다린다 — 여기서 못 받으면 그 작업은 실패한다(그 사람의 자리를 새로 띄우고 갱신하는 데 20초쯤 걸릴 수 있다). */
export const BOOT_WAIT_MS = 40_000;
/** 도는 작업의 박동이 새 토큰을 기다리는 시간 — 판은 20초 안에 답을 못 받으면 그 답을 버린다(추가 말과 취소도 함께 실린다). 갱신은 뒤에서 이어지고, 판이 20초 뒤 다시 청할 때 받는다. */
export const TICK_WAIT_MS = 5_000;
/** 갱신이 늦어 시작하지 못한 작업의 까닭 — 로그인이 풀린 것이 아니다. 계정 탓으로 읽히면 안 된다(agent-runtime/account-plan.troubleOf). */
export const LATE_LOGIN = "AI 계정의 토큰을 새로 받는 데 시간이 걸려 시작하지 못했습니다. 잠시 뒤 다시 시도해 주세요";
/** Claude Code 는 남은 시간이 5분쯤 아래로 떨어져야 갱신한다(2.1.353 실측 — 4분은 갱신, 9분은 안 함). 그보다 많이 남은 토큰은 그대로 빌려주고, 도는 중에 끝나가면 새 토큰으로 바꾼다. */
export const CLAUDE_NEED_MS = 4 * 60_000;
/** 이 일에 빌릴 토큰에 남아 있어야 하는 시간. Codex 실행은 도중에 바꾸지 않으므로 끝날 때까지 버텨야 한다(갱신은 아무 때나 된다). */
export const needMsOf = (provider: Provider, timeoutSec: number): number => (provider === "openai" ? (timeoutSec + 120) * 1000 : CLAUDE_NEED_MS);
/** none = 로그인이 없거나 갱신되지 않는다(다시 로그인해야 한다) · pending = 갱신하는 중이거나 잠깐 확인하지 못했다(조금 뒤 다시 하면 된다). */
export type Lease = { state: "ready"; env: Record<string, string>; /** 이 토큰이 끝나는 때(ms). 오래가는 것이거나 모르면 null. */ until: number | null } | { state: "pending" | "none" };
/** 다시 로그인해야만 풀리는 거절인가 — 로그인이 없다 · 갱신해도 그대로다 · 그 사람의 자리가 아니다. 그 밖은 잠깐 막힌 것으로 본다. */
const needsLogin = (e: unknown): boolean => ["absent", "unrenewed"].includes(String((e as { kind?: unknown })?.kind)) || (e as { status?: unknown })?.status === 403;

export interface Logins {
  loggedIn(a: Account): Promise<boolean>;
  /** 그 사람의 중앙 홈에 로그인이 있나 — 홈에서 도는 실행은 홈의 로그인만 쓴다(저장해 둔 것은 보지 않는다). */
  atHome(a: Account): Promise<boolean>;
  /** 지금 쓰는 로그인이 어디 있나 — home 이면 그 사람의 중앙 홈이라 계정의 이메일을 물어볼 수 있다. */
  sourceOf(a: Account): Promise<"stored" | "home" | null>;
  /** 지금 로그인해 둔 계정의 표지 — 할당 · 승격할 때 적어 두고, 다른 계정으로 바뀌었는지 볼 때 견준다. 알 수 없으면 null. */
  refOf(a: Account): Promise<string | null>;
  /** 이만큼 쓸 수 있는 짧은 토큰을 빌린다. waitMs = 기다리는 시간(기본 LEASE_WAIT_MS). */
  lease(a: Account, needMs: number, waitMs?: number): Promise<Lease>;
  /** 로그인하거나 로그아웃했다 — 기억한 것을 버린다. */
  forget(memberId: string): void;
}

export function createLogins(d: LoginDeps): Logins {
  const facts = new Map<string, { at: number; v: Promise<Record<Provider, HomeLogin>> }>(), going = new Map<string, Promise<Lease>>();
  const keyOf = (id: string): string => `${d.workspace()}|${id}`;
  function homeOf(id: string): Promise<Record<Provider, HomeLogin>> {
    const k = keyOf(id), hit = facts.get(k);
    if (hit && d.now() - hit.at < FACT_TTL_MS) return hit.v;
    const v = d.home(id);
    facts.set(k, { at: d.now(), v });
    v.catch(() => { if (facts.get(k)?.v === v) facts.delete(k); });
    return v;
  }
  /** 저장해 둔 자격 — 그 뒤에 중앙 컴퓨터에서 새로 로그인했고 그 로그인이 그대로 있으면 그쪽이 지금 계정이라 없는 것으로 본다. */
  async function stored(a: Account): Promise<{ value: string | null; updatedAt: string | null }> {
    const s = await d.secret(a.id, SECRET[a.provider].kind), at = s.value && !isLoginTag(a.id) ? await d.homeLoginAt(a.id, a.provider) : null;
    return at && at > (s.issuedAt ?? "") && (await homeOf(a.id))[a.provider].present ? { value: null, updatedAt: null } : s;
  }

  async function leaseNow(a: Account, needMs: number): Promise<Lease> {
    const s = await stored(a), env = SECRET[a.provider].env;
    //  저장해 둔 ChatGPT 로그인은 접근 토큰이 끝나 갈 수 있다 — 모자라면 그 사람의 홈에서 갱신해 빌린다.
    const exp = s.value && a.provider === "openai" ? parseCodexAuth(s.value)?.accessExp ?? 0 : null;
    if (s.value && (exp === null || exp > d.now() + needMs)) return { state: "ready", env: { [env]: s.value }, until: exp };
    const v = !isLoginTag(a.id) ? await d.borrow(a.id, a.provider, needMs) : s.value && a.provider === "openai" ? await d.renew(a.id, needMs) : null;
    return v ? { state: "ready", env: { [env]: v.value }, until: v.until } : { state: "none" };
  }
  return {
    async loggedIn(a) {
      if (a.kind !== "login") return false;
      if ((await stored(a)).value) return true;
      return isLoginTag(a.id) ? false : (await homeOf(a.id))[a.provider].present;
    },
    atHome: async (a) => a.kind === "login" && !isLoginTag(a.id) && (await homeOf(a.id))[a.provider].present,
    async sourceOf(a) {
      if (a.kind !== "login") return null;
      if ((await stored(a)).value) return "stored";
      return !isLoginTag(a.id) && (await homeOf(a.id))[a.provider].present ? "home" : null;
    },
    async refOf(a) {
      if (a.kind !== "login") return null;
      const s = await stored(a);
      if (s.value) {
        //  Claude 의 자동 실행용 토큰에서는 계정을 읽을 수 없다 — 언제 연결한 것인지로 가른다. ChatGPT 는 갱신할 때마다 저장 시각이 바뀌므로 계정으로 가른다.
        if (a.provider === "anthropic") return s.updatedAt ? `token:${s.updatedAt}` : null;
        const id = parseCodexAuth(s.value)?.accountId;
        return id ? mark("acct", id) : null;
      }
      if (isLoginTag(a.id)) return null;
      return (await homeOf(a.id))[a.provider].account;
    },
    async lease(a, needMs, waitMs = LEASE_WAIT_MS) {
      if (a.kind !== "login") return { state: "none" };
      const k = `${keyOf(a.id)}|${a.provider}`;
      let p = going.get(k);
      if (!p) {
        p = leaseNow(a, needMs).catch((e): Lease => {
          logger.warn({ account: a.id, provider: a.provider, err: (e as Error)?.message }, `[ai-accounts] ${BRAND[a.provider]} 토큰을 빌리지 못했다`);
          return { state: needsLogin(e) ? "none" : "pending" };
        }).finally(() => { going.delete(k); });
        going.set(k, p);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<Lease>((r) => { timer = setTimeout(() => r({ state: "pending" }), waitMs); });
      try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
    },
    forget(memberId) { facts.delete(keyOf(memberId)); },
  };
}

/** 그 사람의 홈에서 «있나» 와 계정의 표지만 꺼낸다. 토큰 · 이메일은 그 사람의 자리를 떠나지 않는다 — 깨진 파일의 오류 글에는 내용의 조각이 실려, 까닭을 밝히지 않고 던진다. */
export const HOME_FACTS_JS = `
const fs=require("fs"),c=require("crypto");let d="";process.stdin.on("data",x=>d+=x).on("end",()=>{const {home}=JSON.parse(d);
const J=f=>{try{return JSON.parse(fs.readFileSync(home+"/"+f,"utf8"))}catch(e){if(e&&e.code==="ENOENT")return null;throw Error("login file unreadable")}};
const m=v=>typeof v==="string"&&v?"acct:"+c.createHash("sha256").update(v).digest("hex").slice(0,16):null;
const o=J(".claude/.credentials.json")?.claudeAiOauth,x=J(".codex/auth.json");let a=null;try{a=J(".claude.json")?.oauthAccount?.accountUuid}catch(e){}
const on=!!(o&&(o.accessToken||o.refreshToken)),gpt=!!(x&&x.auth_mode==="chatgpt"&&x.tokens&&x.tokens.access_token);let g=x&&x.tokens&&x.tokens.account_id;
if(gpt)try{g=JSON.parse(Buffer.from(x.tokens.id_token.split(".")[1],"base64url").toString())["https://api.openai.com/auth"].chatgpt_account_id||g}catch(e){}
process.stdout.write(JSON.stringify({anthropic:{present:on,account:on?m(a):null},openai:{present:gpt,account:gpt?m(g):null}}))});`;

const stubUser = (memberId: string): LivelyUser => ({ userId: memberId, email: "", scopes: [], projects: [] }) as unknown as LivelyUser;
/** 그 사람의 홈이 따로 있는 배포(격리 박스 · 매니지드)면 그 자리. 없으면 null. */
async function seatOf(memberId: string): Promise<{ osUser: string; home: string; managed: boolean } | null> {
  const [{ memberSlug, resolveMemberOsUser }, { loginHomeOf }, { managedDirectCollection }] = await Promise.all([import("../terminal/terminal-isolation.js"), import("../terminal/ai-login-run.js"), import("../terminal/direct-collect-seat.js")]);
  const osUser = await resolveMemberOsUser(memberSlug(memberId));
  return osUser ? { osUser, home: loginHomeOf(osUser), managed: managedDirectCollection() } : null;
}

/** 중앙 홈의 로그인에서 접근 토큰만 든 파일의 글. 로그인이 없으면(다시 로그인해야 하면) 던진다 — needsLogin 이 가른다. */
async function homeFile(memberId: string, seat: { osUser: string; home: string; managed: boolean }, provider: Provider, needMs: number): Promise<{ text: string; token: string; until: number | null }> {
  const { borrowDirectCollectLogin } = await import("../terminal/direct-collect-login.js");
  const file = await borrowDirectCollectLogin(stubUser(memberId), seat, provider === "openai" ? "chatgpt" : "claude", needMs);
  try {
    const text = file.toString("utf8"), v = JSON.parse(text) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown }; tokens?: { access_token?: unknown } };
    const token = provider === "openai" ? v.tokens?.access_token : v.claudeAiOauth?.accessToken, exp = provider === "openai" ? parseCodexAuth(text)?.accessExp : v.claudeAiOauth?.expiresAt;
    return { text, token: typeof token === "string" ? token : "", until: typeof exp === "number" ? exp : null };
  } finally { file.fill(0); }
}
/** 내 컴퓨터의 격리 실행에 줄 로그인 파일(guest-login) — 갱신 토큰은 없다. 중앙에 로그인이 없으면 null, 잠깐 읽지 못하면 던진다. */
export async function centralLoginFile(memberId: string, provider: Provider, needMs: number): Promise<{ text: string; token: string; until: number | null } | null> {
  const seat = await seatOf(memberId);
  return seat ? homeFile(memberId, seat, provider, needMs).catch((e) => { if (needsLogin(e)) return null; throw e; }) : null;
}

const live: LoginDeps = {
  now: () => Date.now(),
  workspace: () => currentTenant()?.id ?? "",
  async secret(id, kind) {
    const { getMemberSecret, getMemberSecretPublic, memberOwner } = await import("../org/credentials/member-secret-store.js");
    const pub = await getMemberSecretPublic(memberOwner(id), kind, "");
    if (!pub?.has_secret) return { value: null, updatedAt: null, issuedAt: null };
    const v = (await getMemberSecret(memberOwner(id), kind, ""))?.secret, updatedAt = pub.updated_at ? new Date(pub.updated_at).toISOString() : null, issued = (pub.meta as { issued_at?: unknown } | null)?.issued_at;
    //  손으로 넣은 Claude 토큰은 갱신되지 않으므로 저장한 때가 곧 로그인한 때다. ChatGPT 는 갱신할 때마다 저장 시각이 바뀌어 쓸 수 없다.
    return { value: typeof v === "string" && v.trim() ? v.trim() : null, updatedAt, issuedAt: typeof issued === "string" && issued ? issued : kind === SECRET.anthropic.kind ? updatedAt : null };
  },
  async homeLoginAt(memberId, provider) {
    const { centralLoginAt } = await import("../org/credentials/headless-choice.js");
    return centralLoginAt(memberId, provider === "openai" ? "codex" : "claude");
  },
  async home(memberId) {
    const seat = await seatOf(memberId);
    if (seat) {
      const [{ seatNodeJson }, { memberNodeJson }] = await Promise.all([import("../terminal/direct-collect-login.js"), import("../terminal/terminal-member-fs.js")]);
      return (seat.managed ? seatNodeJson : memberNodeJson)<Record<Provider, HomeLogin>>(seat.osUser, HOME_FACTS_JS, { home: seat.home }, { timeoutMs: seat.managed ? 20_000 : 10_000 });
    }
    //  홈이 따로 없는 배포 — Claude 만 그 사람의 설정 폴더에서 읽을 수 있다.
    const { claudeSessionLoginPresent } = await import("../terminal/session-login-lease.js");
    return { anthropic: { present: await claudeSessionLoginPresent(memberId), account: null }, openai: { present: false, account: null } };
  },
  async borrow(memberId, provider, needMs) {
    const seat = await seatOf(memberId);
    if (!seat) {
      if (provider !== "anthropic") return null;
      const { claudeSessionAccessToken } = await import("../terminal/session-login-lease.js"), v = await claudeSessionAccessToken(memberId);
      return v ? { value: v, until: null } : null;
    }
    const f = await homeFile(memberId, seat, provider, needMs);
    return f.token ? { value: provider === "openai" ? f.text : f.token, until: f.until } : null;
  },
  async renew(tag, needMs) {
    const owner = (await (await import("./store.js")).accountRow({ kind: "login", provider: "openai", id: tag }))?.owner;
    return owner ? (await import("./renew.js")).renewChatgpt(tag, owner, needMs) : null;
  },
};
/** 이 프로세스의 로그인 창구. 워크스페이스는 부를 때의 문맥에서 읽는다. */
export const logins: Logins = createLogins(live);
