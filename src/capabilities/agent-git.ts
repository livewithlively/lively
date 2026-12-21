// 에이전트의 코드 저장소 자격(#6667 서버 · #6666 화면) — 책임자나 관리자가 그 에이전트 자신의 git 자격(HTTPS 토큰 · SSH 키)을 넣고 지운다.
//  · 받는 쪽은 agent-runtime/job-bridge.conversationKit 이다: 그 에이전트가 제 컴퓨터(작업 컨테이너)에서 도는 일의 새 홈에만 싣는다. 앱이 부탁한 일에는 싣지 않는다 —
//    답을 앱이 받아 가므로, 앱을 만든 사람이 부탁 글로 토큰을 꺼낼 수 있다(누가 꺼냈는지도 남지 않는다).
//  · 셸을 쓰는 에이전트에게 주는 것이라, 일을 맡길 수 있는 사람이면 누구나 간접으로 쓰게 된다. 그래서 보는 것까지 책임자 · 관리자가 화면에서만 한다. 세션의 AI · 앱 · 실행 토큰은 받지 않는다.
//  · 토큰 · 개인키는 넣을 때 말고는 어디에도 나오지 않는다(응답 · 목록 · 감사 기록). 에이전트가 물러나면 지운다(v6/record/service — 같은 트랜잭션).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { audit } from "../org/store/audit.js";
import { deleteGitCredential, getGitCredentialPublic, listGitCredentialsPublic, memberOwner, type GitCredentialPublic } from "../org/credentials/git-credential-store.js";
import { secretsEnabled } from "../org/credentials/secret-box.js";
import { ensureAgentMember, memberOfAgentKey } from "../v6/record/agent-member.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { applyGitCredential, parseGitHost } from "./delivery/git-credentials.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { HttpError } from "./rest-util.js";

const ENTITY = "agent_git_credential";
interface AgentRow { id: number; key: string; name: string; stage: string; sponsor_member: string }
/** 이 에이전트의 자격을 다룰 수 있는 사람인가 — 화면에 로그인한 책임자 본인이나 관리자. */
async function agentFor(input: { agent?: unknown }, user: LivelyUser, ctx: CapabilityCtx | undefined): Promise<AgentRow> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
  if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, "에이전트의 코드 저장소 자격은 사람이 화면에서 다룹니다", { body: { code: "human_only" } });
  const key = typeof input.agent === "string" ? input.agent.trim() : "", a = (await itemsPool.query(`SELECT id, key, name, stage, sponsor_member FROM agent WHERE key = $1`, [key])).rows[0] as AgentRow | undefined;
  if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`);
  if (!isAdmin(user) && a.sponsor_member !== user.userId) throw new HttpError(403, "코드 저장소 자격은 이 에이전트의 책임자나 관리자가 다룹니다", { body: { code: "not_sponsor" } });
  return a;
}
/** 화면에 보일 한 줄 — 누가 언제 넣었나는 지금 들어 있는 것의 기준이다(다시 넣으면 새 사람 · 새 때). */
const shown = (c: GitCredentialPublic): Record<string, unknown> => ({ host: c.host, kind: c.kind, label: c.label, username: c.https_username, ssh_public_key: c.ssh_public_key, created_by: c.updated_by, created_at: c.updated_at, last_used_at: c.last_used_at });
const facts = (c: Pick<GitCredentialPublic, "host" | "kind"> | null): { host: string; kind: string } | null => (c ? { host: c.host, kind: c.kind } : null);
const AGENT = z.string().max(40).optional().describe("에이전트 key");
const body = (req: { body?: unknown; params?: unknown }): Record<string, unknown> => ({ ...((req.body ?? {}) as Record<string, unknown>), ...((req.params ?? {}) as Record<string, unknown>) });

const list: Capability = {
  name: "agent_git_credentials",
  title: "에이전트의 코드 저장소 자격",
  description: "이 에이전트에 넣어 둔 git 자격(호스트 · 종류 · 이름표 · SSH 공개키 · 넣은 사람 · 때)을 돌려준다. 토큰 · 개인키는 돌려주지 않는다. 책임자 · 관리자가 화면에서만 본다.",
  scope: "memory", mutates: false, input: { agent: AGENT },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/agents/:agent/git-credential"], parse: (req) => ({ agent: req.params?.agent }) }] },
  handler: async (input: { agent?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx), member = await memberOfAgentKey(a.key);
    return { agent: a.key, credentials: member ? (await listGitCredentialsPublic(memberOwner(member))).map(shown) : [], encryption_ready: secretsEnabled() };
  },
};
const put: Capability = {
  name: "agent_git_credential_set",
  title: "에이전트의 코드 저장소 자격 넣기",
  description: "이 에이전트가 제 컴퓨터에서 레포를 받고 올릴 때 쓸 git 자격을 넣는다. kind=ssh 면 키를 새로 만들어 공개키만 돌려주고(그 레포에 배포 키로 등록한다), kind=https 면 토큰을 저장한다. 같은 host 에 다시 넣으면 앞의 것을 바꾼다. 책임자 · 관리자가 화면에서만 한다.",
  scope: "memory", mutates: true,
  input: {
    agent: AGENT, kind: z.enum(["ssh", "https"]).optional().describe("ssh | https"), host: z.string().optional().describe("git 호스트(기본 github.com)"), token: z.string().optional().describe("kind=https 의 토큰"),
    username: z.string().optional().describe("kind=https 의 사용자 이름(선택)"), label: z.string().optional().describe("이름표(메모)"),
  },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/git-credential"], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx);
    const retired = (): HttpError => new HttpError(409, `«${a.name}» 는 물러난 에이전트라 자격을 넣지 않습니다`, { body: { code: "retired" } });
    if (a.stage === "retired") throw retired();
    const host = parseGitHost(input), owner = memberOwner(await ensureAgentMember(a)), before = await getGitCredentialPublic(owner, host);
    const done = await applyGitCredential(owner, input, user.userId);
    //  넣는 사이에 물러났으면 거둔다 — 물러나는 트랜잭션이 이 줄을 쥐고 있으면 끝날 때까지 기다렸다가 본다(FOR SHARE). 그보다 늦게 물러나면 그쪽이 지운다.
    if ((await itemsPool.query(`SELECT stage FROM agent WHERE id = $1 FOR SHARE`, [a.id])).rows[0]?.stage === "retired") { await deleteGitCredential(owner, host); throw retired(); }
    await audit(ENTITY, `${a.key}/${host}`, before ? "update" : "create", facts(before), facts(done.credential), user.userId, ctx?.source ?? "web");
    return { agent: a.key, credential: shown(done.credential), ...(done.public_key ? { public_key: done.public_key } : {}) };
  },
};
const drop: Capability = {
  name: "agent_git_credential_delete",
  title: "에이전트의 코드 저장소 자격 지우기",
  description: "이 에이전트의 git 자격 하나를 지운다(host · 기본 github.com). 다음 실행부터 실리지 않는다 — 넣었던 토큰 · 배포 키는 그 서비스에서도 거둔다. 책임자 · 관리자가 화면에서만 한다.",
  scope: "memory", mutates: true, input: { agent: AGENT, host: z.string().optional().describe("지울 자격의 git 호스트(기본 github.com)") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/record/agents/:agent/git-credential/delete"], parse: body }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const a = await agentFor(input, user, ctx), host = parseGitHost(input), member = await memberOfAgentKey(a.key);
    const before = member ? await getGitCredentialPublic(memberOwner(member), host) : null, deleted = !!before && (await deleteGitCredential(memberOwner(member!), host));
    if (deleted) await audit(ENTITY, `${a.key}/${host}`, "delete", facts(before), null, user.userId, ctx?.source ?? "web");
    return { deleted };
  },
};
export const agentGitCapabilities: Capability[] = [list, put, drop];
