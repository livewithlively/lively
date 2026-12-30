// 에이전트의 바깥 앱 계정(#6818) — 책임자나 관리자가 그 에이전트의 이름으로 바깥 앱에 로그인하거나 열쇠를 넣고, 끊는다. 다룰 수 있는 사람은 코드 저장소 자격과 같다(agent-owned).
//  · 워크스페이스에 켜진 바깥 앱 도구만 늘어놓는다. 넣어 둔 뒤에 꺼진 앱의 계정은 보이고 끊을 수만 있다(다시 켜면 그 계정으로 쓴다). 공용 계정이 있으면 에이전트는 그것으로 읽고, 바깥에 쓰는 도구(L2)는 제 계정이 있어야 쓴다(mcp/dynamic-tools.proxyAuthFallback).
//  · 로그인은 구성원과 같은 길이다(oauth-broker.startConsent) — 서명된 state 가 이 에이전트의 구성원을 싣고, 허용하면 그 구성원의 칸에 저장된다. 사람이 아니라서 수집은 켜지지 않는다(connect-autostart.eligibleMember).
//  · 세션의 AI 와 에이전트 자신은 부르지 못한다. 열쇠 값은 넣을 때 말고는 어디에도 나오지 않는다(응답 · 목록 · 감사 기록). 에이전트가 물러나면 지운다(v6/record/service — 같은 트랜잭션).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { audit } from "../org/store/audit.js";
import { listEnabledProxyTools, listMcpServers } from "../org/store.js";
import { deleteMemberSecret, GATEWAY_OWNER, getMemberSecret, listMemberSecretsPublic, memberOwner, type MemberSecretPublic } from "../org/credentials/member-secret-store.js";
import { startConsent } from "../org/credentials/oauth-broker.js";
import { selfCredentialTargetVerdict } from "../org/credentials/member-secret-rules.js";
import { secretsEnabled } from "../org/credentials/secret-box.js";
import { verifierExists, verifyCredential } from "../org/credentials/credential-verify.js";
import { CODEX_AUTH_KIND } from "../org/credentials/codex-auth.js";
import { GOOGLE_KIND, GOOGLE_SERVER } from "../org/credentials/google-oauth.js";
import { FILE_APP_LIST } from "../org/credentials/file-app-oauth.js";
import { MICROSOFT_KIND, MICROSOFT_SERVER } from "../org/credentials/microsoft-oauth.js";
import { serverWrites } from "../mcp/mcp-proxy.js";
import { ensureAgentMember, memberOfAgentKey } from "../v6/record/agent-member.js";
import { agentForOwner, retiredMeanwhile, retiredRefusal, type OwnedAgent } from "./agent-owned.js";
import { saveOwnCredential } from "./member-secret.js";
import { resolveOAuthConnectors } from "./oauth-connect.js";
import { HttpError } from "./rest-util.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { isConnectAccount } from "../org/credentials/connect-account.js";

const ENTITY = "agent_account", WHAT = "바깥 앱 계정";
const agentFor = (input: { agent?: unknown }, user: LivelyUser, ctx: CapabilityCtx | undefined): Promise<OwnedAgent> => agentForOwner(input, user, ctx, WHAT);

/** 바깥 앱 하나 — 그 도구들이 쓰는 자격 한 칸이다. server 가 있으면 로그인, 없으면 열쇠를 넣는다. off 는 계정을 넣어 둔 뒤에 꺼진 앱이다. */
interface OutsideApp { server: string | null; /** 열쇠로 붙는 외부 도구 서버의 등록 이름 — 화면이 모르는 종류일 때 보인다 */ name?: string; kind: string; scope_key: string; aliases: string[]; tools: number; writes: number; off?: true; /** 공용 자격을 쓰는 도구가 있나 — 사람마다 로그인하는 서버의 도구는 쓰지 않는다 */ sharable: boolean }

/** 이 워크스페이스에 켜진 바깥 앱 — 자격이 필요한 것만. 사람의 단기 자격으로 서명하는 서버(sigv4)는 에이전트가 쓰지 않는다. */
async function outsideApps(): Promise<OutsideApp[]> {
  const [connectors, tools, servers] = await Promise.all([resolveOAuthConnectors(), listEnabledProxyTools(), listMcpServers()]);
  const apps = new Map<string, OutsideApp>(), slot = (kind: string, scope: string): string => `${kind} ${scope}`, of = new Map<string, string>();
  for (const c of connectors) {
    const id = slot(c.auth_kind, c.auth_scope_key ?? "");
    apps.set(id, { server: c.server, kind: c.auth_kind, scope_key: c.auth_scope_key ?? "", aliases: c.alias_kinds ?? [], tools: 0, writes: 0, sharable: false });
    for (const k of [c.auth_kind, ...(c.alias_kinds ?? [])]) of.set(k, id);
  }
  const count = (kind: string, scope: string, n: number, writes: number, sharable: boolean, name?: string): void => {
    //  관리자만 넣는 자격(AWS 역할 등)을 쓰는 도구는 늘어놓지 않는다 — 에이전트의 계정으로 이을 수 없다.
    if (!of.has(kind) && !selfCredentialTargetVerdict(kind, scope).ok) return;
    const id = of.get(kind) ?? slot(kind, scope), a = apps.get(id) ?? { server: null, kind, scope_key: scope, aliases: [], tools: 0, writes: 0, sharable: false };
    apps.set(id, { ...a, name: a.name ?? name, tools: a.tools + n, writes: a.writes + writes, sharable: a.sharable || sharable });
  };
  for (const t of tools) if (t.auth_kind) count(t.auth_kind, t.auth_scope_key ?? "", 1, t.level === "L2" ? 1 : 0, true);
  for (const s of servers) if (s.enabled && s.mode === "proxy" && s.auth_kind && s.auth_mode !== "sigv4") count(s.auth_kind, s.auth_scope_key ?? "", s.tools_snapshot?.length ?? 0, serverWrites(s), s.auth_mode !== "oauth", s.name);
  return [...apps.values()];
}
/** 기본 깃허브 도구는 이름 없는 칸과 github.com 칸을 함께 본다(oauth-proxy-auth.resolveOAuthMemberSecret). */
const sameSlot = (a: OutsideApp, c: MemberSecretPublic): boolean =>
  (c.kind === a.kind && (c.scope_key === a.scope_key || (a.kind === "github_pat" && !a.scope_key && c.scope_key.toLowerCase() === "github.com"))) || (a.aliases.includes(c.kind) && c.scope_key === "");
/** 에이전트를 돌리는 AI 계정의 열쇠 — 바깥 앱이 아니다. */
const RUN_KEYS: ReadonlySet<string> = new Set(["claude_setup_token", CODEX_AUTH_KIND]);
/** 이 에이전트에 넣어 둔 뒤에 꺼진 앱 — 자격은 남아 있어 보이고 끊을 수 있어야 한다. */
async function turnedOff(apps: readonly OutsideApp[], mine: readonly MemberSecretPublic[]): Promise<OutsideApp[]> {
  const left = mine.filter((c) => c.has_secret && !RUN_KEYS.has(c.kind) && selfCredentialTargetVerdict(c.kind, c.scope_key).ok && !apps.some((a) => sameSlot(a, c)));
  if (!left.length) return [];
  const servers = await listMcpServers(), DIRECT: Record<string, string> = { [GOOGLE_KIND]: GOOGLE_SERVER, [MICROSOFT_KIND]: MICROSOFT_SERVER, ...Object.fromEntries(FILE_APP_LIST.map((a) => [a.kind, a.server])) };
  return left.map((c) => {
    const s = servers.find((x) => x.auth_kind === c.kind && (x.auth_scope_key ?? "") === c.scope_key);
    return { server: DIRECT[c.kind] ?? (s?.auth_mode === "oauth" ? s.name : null), name: s?.name, kind: c.kind, scope_key: c.scope_key, aliases: [], tools: 0, writes: 0, off: true as const, sharable: false };
  });
}
/** 어느 계정으로 붙었나 — 로그인한 앱이 알려 준 이름. 모르면 null. */
function accountOf(meta: Record<string, unknown>): string | null {
  for (const k of ["ms_email", "google_email", "account_email", "username", "team_name"]) if (typeof meta[k] === "string" && meta[k]) return String(meta[k]);
  return null;
}
/** 부른 앱 — 켜져 있는 것만. mine 을 주면(끊기) 넣어 둔 뒤에 꺼진 앱도 받는다. */
const appOf = async (input: Record<string, unknown>, mine?: readonly MemberSecretPublic[]): Promise<OutsideApp> => {
  const kind = typeof input.kind === "string" ? input.kind.trim() : "", scope = typeof input.scope_key === "string" ? input.scope_key.trim() : "";
  const apps = await outsideApps(), a = [...apps, ...(mine ? await turnedOff(apps, mine) : [])].find((x) => x.kind === kind && x.scope_key === scope);
  if (!a) throw new HttpError(404, "이 워크스페이스에 켜져 있는 바깥 앱이 아닙니다");
  // 끊기만 저장된 칸(mine)을 넘긴다. 중지 중에는 새 로그인·저장·확인을 모두 막는다.
  if (!mine && isConnectAccount(a.kind, a.server ?? a.name)) await optionalAppGate.assertConnect();
  return a;
};
const facts = (a: OutsideApp, how: "login" | "key"): Record<string, unknown> => ({ kind: a.kind, scope_key: a.scope_key, how, ...(a.server ? { server: a.server } : {}) });
const entityKey = (agent: OwnedAgent, a: OutsideApp): string => `${agent.key}/${a.kind}${a.scope_key ? `/${a.scope_key}` : ""}`;

const AGENT = z.string().max(40).optional().describe("에이전트 key"), KIND = z.string().max(40).optional().describe("자격의 종류 — agent_accounts 가 준 값"), SCOPE = z.string().max(120).optional().describe("같은 종류를 가르는 값 — agent_accounts 가 준 값");
const body = (req: { body?: unknown; params?: unknown }): Record<string, unknown> => ({ ...((req.body ?? {}) as Record<string, unknown>), ...((req.params ?? {}) as Record<string, unknown>) });
const at = (rest: string): string => `/api/ui/record/agents/:agent/accounts${rest}`;

const list: Capability = {
  name: "agent_accounts",
  title: "에이전트의 바깥 앱 계정",
  description: "이 워크스페이스에 켜진 바깥 앱마다 이 에이전트가 어느 계정으로 쓰는지 돌려준다 — 에이전트의 이름으로 연결한 계정, 없으면 워크스페이스 공용 계정이 있는지. 계정을 넣어 둔 뒤에 꺼진 앱은 off 로 함께 온다. 열쇠 값은 돌려주지 않는다. 책임자 · 관리자가 화면에서만 본다.",
  scope: "memory", mutates: false, input: { agent: AGENT },
  expose: { mcp: false, rest: [{ method: "GET", paths: [at("")], parse: (req) => ({ agent: req.params?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx), member = await memberOfAgentKey(a.key);
    const [apps, mine, shared, connectOn] = await Promise.all([
      outsideApps(), member ? listMemberSecretsPublic(memberOwner(member)) : [],
      listMemberSecretsPublic(GATEWAY_OWNER), optionalAppGate.connectOn(),
    ]);
    // 구글 옛 칸·깃허브 호스트 칸이 있어도 원래의 연결 단위로 끊을 수 있도록 별칭을 유지한다.
    const accounts = [...apps, ...(await turnedOff(apps, mine))];
    return {
      agent: a.key, encryption_ready: secretsEnabled(),
      accounts: accounts.flatMap((x) => {
        const own = mine.find((c) => c.has_secret && sameSlot(x, c));
        const off = x.off === true || (!connectOn && isConnectAccount(x.kind, x.server ?? x.name));
        if (off && !own) return [];
        return { server: x.server, name: x.name ?? null, kind: x.kind, scope_key: x.scope_key,
          tools: off ? 0 : x.tools, writes: off ? 0 : x.writes, off,
          shared: !off && x.sharable && shared.some((c) => c.has_secret && sameSlot(x, c)),
          own: own ? { account: accountOf(own.meta), label: own.label, at: own.updated_at, last_used_at: own.last_used_at } : null };
      }),
    };
  },
};
const connect: Capability = {
  name: "agent_account_connect",
  title: "에이전트의 이름으로 바깥 앱에 로그인",
  description: "이 에이전트의 이름으로 바깥 앱에 로그인할 주소를 돌려준다. 그 주소를 열어 에이전트용 계정으로 허용하면 이 에이전트의 계정으로 저장된다. 책임자 · 관리자가 화면에서만 부른다.",
  scope: "memory", mutates: true, input: { agent: AGENT, kind: KIND, scope_key: SCOPE },
  expose: { mcp: false, rest: [{ method: "POST", paths: [at("/connect")], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx);
    if (a.stage === "retired") throw retiredRefusal(a, WHAT);
    const app = await appOf(input);
    if (!app.server) throw new HttpError(400, "로그인으로 연결하는 앱이 아닙니다. 열쇠를 넣어 연결합니다");
    if (!secretsEnabled()) throw new HttpError(503, "이 서버는 자격을 암호로 저장할 준비가 되지 않았습니다(CONNECTOR_SECRET_KEY)");
    const member = await ensureAgentMember(a), r = await startConsent(member, app.server, user.userId).catch((e: unknown) => { throw new HttpError(409, (e as Error)?.message ?? "로그인을 시작하지 못했습니다"); });
    await audit(ENTITY, entityKey(a, app), "update", null, { ...facts(app, "login"), started: true }, user.userId, ctx?.source ?? "web");
    return r.authorized ? { authorized: true } : { authorized: false, authorization_url: r.authorizationUrl };
  },
};
const key: Capability = {
  name: "agent_account_key_set",
  title: "에이전트의 바깥 앱 열쇠 넣기",
  description: "이 에이전트가 쓸 바깥 앱의 열쇠(토큰)를 넣는다. 켜져 있는 바깥 앱의 것만 받는다. 책임자 · 관리자가 화면에서만 부른다.",
  scope: "memory", mutates: true,
  input: { agent: AGENT, kind: KIND, scope_key: SCOPE, secret: z.string().optional().describe("열쇠 값"), meta: z.record(z.any()).optional().describe("비밀이 아닌 부속 값(열쇠를 싣는 헤더 이름 등)"), label: z.string().max(200).optional().describe("이름표(메모)") },
  expose: { mcp: false, rest: [{ method: "POST", paths: [at("/key")], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx);
    if (a.stage === "retired") throw retiredRefusal(a, WHAT);
    const app = await appOf(input);
    if (app.server) throw new HttpError(400, "로그인해서 연결하는 앱입니다");
    if (typeof input.secret !== "string" || !input.secret.trim()) throw new HttpError(400, "키를 입력해 주세요.");
    if (input.meta !== undefined && (input.meta === null || typeof input.meta !== "object" || Array.isArray(input.meta))) throw new HttpError(400, "meta 는 객체여야 합니다");
    const member = await ensureAgentMember(a), owner = memberOwner(member), had = (await listMemberSecretsPublic(owner)).some((c) => c.has_secret && sameSlot(app, c));
    await saveOwnCredential(member, { kind: app.kind, scope_key: app.scope_key, secret: input.secret, meta: (input.meta ?? {}) as Record<string, unknown>, label: typeof input.label === "string" && input.label.trim() ? input.label.trim() : null }, user.userId);
    if (await retiredMeanwhile(a)) { await deleteMemberSecret(owner, app.kind, app.scope_key); throw retiredRefusal(a, WHAT); }
    await audit(ENTITY, entityKey(a, app), had ? "update" : "insert", had ? facts(app, "key") : null, facts(app, "key"), user.userId, ctx?.source ?? "web");
    return { saved: true };
  },
};
const verify: Capability = {
  name: "agent_account_key_verify",
  title: "에이전트의 바깥 앱 열쇠 확인",
  description: "이 에이전트에 넣어 둔 열쇠로 그 앱에 읽기 호출을 한 번 해서 통하는지 본다. 확인하는 길이 없는 종류면 supported 가 false 다. 책임자 · 관리자가 화면에서만 부른다.",
  scope: "memory", input: { agent: AGENT, kind: KIND, scope_key: SCOPE },
  expose: { mcp: false, rest: [{ method: "POST", paths: [at("/key/verify")], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx), app = await appOf(input), member = await memberOfAgentKey(a.key);
    if (!verifierExists(app.kind)) return { ok: null, supported: false, message: "이 종류는 자동으로 확인하지 못해요. 저장은 됐어요." };
    const cred = member ? await getMemberSecret(memberOwner(member), app.kind, app.scope_key) : null;
    return cred?.secret ? { ...(await verifyCredential(app.kind, cred.secret, app.scope_key)), supported: true } : { ok: false, supported: true, message: "저장된 열쇠가 없어요." };
  },
};
const drop: Capability = {
  name: "agent_account_disconnect",
  title: "에이전트의 바깥 앱 계정 끊기",
  description: "이 에이전트의 이름으로 연결한 바깥 앱 계정이나 열쇠를 지운다. 도는 실행의 다음 도구 호출부터 쓰지 못한다. 책임자 · 관리자가 화면에서만 부른다.",
  scope: "memory", mutates: true, input: { agent: AGENT, kind: KIND, scope_key: SCOPE },
  expose: { mcp: false, rest: [{ method: "POST", paths: [at("/disconnect")], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx), member = await memberOfAgentKey(a.key), owner = memberOwner(member ?? ""), mine = member ? await listMemberSecretsPublic(owner) : [], app = await appOf(input, mine);
    let gone = false;
    //  같은 앱의 다른 칸(구글의 옛 종류 · 깃허브의 호스트 칸)도 함께 지운다 — 하나라도 남으면 끊은 뒤에도 계속 쓴다.
    for (const c of mine.filter((x) => sameSlot(app, x))) gone = (await deleteMemberSecret(owner, c.kind, c.scope_key)) || gone;
    if (gone) await audit(ENTITY, entityKey(a, app), "delete", facts(app, app.server ? "login" : "key"), null, user.userId, ctx?.source ?? "web");
    return { disconnected: gone };
  },
};
export const agentAccountCapabilities: Capability[] = [list, connect, key, verify, drop];
