// 부족한 권한을 청하고 · 판정하고 · 거두기(#6666). 규칙은 access-spec.ts(순수), 표는 schema/agent-policy.ts, 부를 때의 검사는 run-gate.ts.
//
//  지키는 것
//   · 청한 쪽은 정하지 못한다. 요청은 에이전트가 내고 판정은 사람이 한다. 누른 순간의 자격을 다시 본다 — 버튼을 보낸 뒤 책임자가 바뀌었으면 앞 책임자의 판정은 받지 않는다.
//   · 허용은 요청자 · 에이전트 · 대화(또는 실행) · 도구 · 대상 · 답을 볼 사람에 묶인다. 하나라도 다르면 없는 허용이다.
//   · 판정은 한 번이다. 뒤에 누른 답 · 오래된 버튼 · 끝난 실행의 버튼은 아무것도 바꾸지 않는다.
//   · 거절한 같은 요청은 그 대화에서 다시 묻지 않는다. 같은 요청이 겹치면 하나로 합친다.
//   · 볼 수 없는 자료는 «없는 자료» 와 같은 말로 답한다 — 권한을 청해 보는 것으로 무엇이 있는지 알아내지 못하게.
//   · 계속 허용은 여기서 저장하지 않는다. 기존 변경안 판정(agent_define)을 거쳐 그 에이전트의 손발 · 쓰기 범위가 바뀐다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, withTx } from "../../db/client.js";
import { logger } from "../../log.js";
import { getMember } from "../../org/store/members.js";
import { isSlackTransport } from "../../org/bridge/plan.js";
import { effectiveScopes, grantsField, runGrants } from "../../auth/permissions.js";
import { DANGEROUS_SCOPES } from "../../auth/scopes.js";
import type { LivelyUser } from "../../context.js";
import { HttpError } from "../../http-error.js";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
import { allNamesOf, currentToolName } from "../../mcp/tool-names.js";
import { ASK_DETAIL_MAX, type ActorRef, type ApprovalAsk, type ApprovalChoice, type Audience, type AuthorizeInput, type AuthorizeResult, type DecideResult } from "../../agent-runtime/contract.js";
import {
  josa, nameText, REASON_WITHHELD, ANY, PENDING_MAX, PUBLISH, GRANT_TTL_MS, REQUEST_TTL_MS, actorKey, audienceKey, audienceText, choicesOf, cleanReason, isLent, isOnlyMember, kindOfAccess, onlyMember,
  confirmerOf, DM_ONLY, SPONSOR_PENDING_MAX, SPONSOR_TTL_MS, isBrowserCapability, parseResource, provenMember, toolsOfCapability, unattended, withinPlace, type AccessKind,
} from "./access-spec.js";
import { mayWrite, normalizeWrites } from "./agent-spec.js";
import { whyLeftOut } from "./agent-tools.js";
import { ceilingOf, grantableTools, OUTSIDE_WRITE } from "./ceiling.js";
import { entrusterOf } from "./member-tools.js";
import { inputRefusal } from "./agent-limits.js";
import { CANCEL_LABEL, CONFIRM_LABEL, CONFIRM_ONLY, REFUSE_LABEL, confirmActOf, confirmFor, unseen, type ConfirmCard, type ConfirmNeed } from "./confirm-tools.js";
import { agentById, loadRun, setOutput, type RunRow } from "./run-store.js";
import type { Row } from "./service.js";

export interface Grant {
  id: string; kind: AccessKind; lifetime: "once" | "conversation"; runId: string | null; conversationId: string | null; agentId: number; requesterKey: string;
  capability: string; resource: string; audience: Audience; lender: string | null; grantedBy: string; expiresAt: string;
}
const G_COLS = `id, kind, lifetime, run_id, conversation_id, agent_id, requester_key, capability, resource, audience, lender, granted_by, expires_at`;
const iso = (d: unknown): string => new Date(d as string).toISOString();
const grantOf = (r: Row): Grant => ({
  id: String(r.id), kind: r.kind, lifetime: r.lifetime, runId: r.run_id ?? null, conversationId: r.conversation_id ?? null, agentId: Number(r.agent_id), requesterKey: r.requester_key,
  capability: currentToolName(r.capability), resource: r.resource, audience: r.audience, lender: r.lender ?? null, grantedBy: r.granted_by, expiresAt: iso(r.expires_at),
});
/** 요청 번호는 실행 · 대화의 번호처럼 앞 글자를 붙인 글이다(«a12»). */
const approvalId = (id: unknown): string => `a${String(id)}`;
const rowIdOf = (approval: string): number | null => { const m = /^a([1-9]\d{0,14})$/.exec(String(approval)); return m ? Number(m[1]) : null; };

type RunScope = Pick<RunRow, "runId" | "conversationId" | "agentId" | "requesterKey" | "requesterMember">;
//  살아 있는 허용 — 만료 · 철회를 표에서 그때그때 읽는다. 다른 요청자 · 다른 대화 · 다른 실행의 것은 이 조건에서 걸러진다.
//   빌려준 것이면 빌려준 사람이 지금의 요청자여야 한다 — 같은 메신저 계정이 다른 구성원에게 다시 이어졌거나 본인 확인이 풀렸으면 앞 사람의 열람권을 쓰지 못한다.
const LIVE_SQL = `ended_at IS NULL AND expires_at > now() AND agent_id = $1 AND requester_key = $2
  AND ((lifetime = 'once' AND run_id = $3) OR (lifetime = 'conversation' AND conversation_id = $4)) AND (lender IS NULL OR lender = $5)`;
const scopeArgs = (r: RunScope): unknown[] => [r.agentId, r.requesterKey, r.runId, r.conversationId, r.requesterMember];

/** 이 실행에 지금 살아 있는 허용 전부. */
export async function liveGrants(run: RunScope): Promise<Grant[]> {
  return ((await itemsPool.query(`SELECT ${G_COLS} FROM agent_access_grant WHERE ${LIVE_SQL} ORDER BY id`, scopeArgs(run))).rows as Row[]).map(grantOf);
}
/** 번호로 — 이 실행의 것이고 지금 살아 있을 때만. */
export async function liveGrantById(id: string, run: RunScope): Promise<Grant | null> {
  if (!/^[1-9]\d{0,14}$/.test(id)) return null;
  const r = (await itemsPool.query(`SELECT ${G_COLS} FROM agent_access_grant WHERE ${LIVE_SQL} AND id = $6`, [...scopeArgs(run), id])).rows[0] as Row | undefined;
  return r ? grantOf(r) : null;
}
/**
 * 이 실행이 그 도구로 그 대상을 여는 허용 — 답을 볼 사람이 «이 자리» 이거나 «본인만» 인 것 가운데, 이 자리의 것을 먼저 쓴다(본인만의 허용을 쓰면 답이 그 사람에게만 간다).
 */
export async function findGrant(run: RunScope & Pick<RunRow, "audience">, capability: string, resource: string): Promise<Grant | null> {
  const place = audienceKey(run.audience);
  const own = run.requesterMember ? audienceKey(onlyMember(run.requesterMember)) : place;
  const r = (await itemsPool.query(
    `SELECT ${G_COLS} FROM agent_access_grant WHERE ${LIVE_SQL} AND capability = ANY($6) AND resource = $7 AND audience_key = ANY($8) ORDER BY (audience_key = $9) DESC, id DESC LIMIT 1`,
    [...scopeArgs(run), allNamesOf(capability), resource, [place, own], place])).rows[0] as Row | undefined;
  return r ? grantOf(r) : null;
}
/** 바깥 자리에 쓰는 허용이 있나 — bridge_post 가 그 에이전트의 쓰기 범위 밖일 때 묻는다. */
export async function hasWriteGrant(runId: string, bridge: string, channel: string): Promise<boolean> {
  const run = await loadRun(runId);
  if (!run || run.closed) return false;
  const r = (await itemsPool.query(`SELECT 1 FROM agent_access_grant WHERE ${LIVE_SQL} AND kind = 'external_write' AND resource = $6 LIMIT 1`, [...scopeArgs(run), `bridge:${bridge}/${channel}`])).rows[0];
  return !!r;
}
export async function markGrantUsed(id: string): Promise<void> {
  await dataStores.agents(itemsPool).query(`UPDATE agent_access_grant SET used_at = now(), used_n = used_n + 1 WHERE id = $1`, [id]);
}

/** 승인 화면에 나가는 이름 — 남이 지은 제목이라 부름 · 링크로 읽히는 것을 걷는다. */
const named = (s: unknown): string => nameText(s, 120);

// ── 자료 ───────────────────────────────────────────────────────────────────────────────────
/** 그 자료가 있고 이 구성원에게 보이나. 이름표는 보이는 사람에게만 준다. */
export async function resourceSeenBy(resource: string, memberId: string): Promise<{ ok: boolean; label: string }> {
  const r = parseResource(resource);
  const none = { ok: false, label: "" };
  if (!r || r.type === "bridge") return none;
  const [{ canSeeKnowledge, canSeeProjectRow }, { canSeeSource }] = await Promise.all([import("../visibility.js"), import("../source-store.js")]);
  if (r.type === "knowledge") {
    const k = (await itemsPool.query(`SELECT title, name FROM knowledge WHERE name = $1`, [r.id])).rows[0] as { title: string | null; name: string } | undefined;
    return k && (await canSeeKnowledge(r.id, memberId)) ? { ok: true, label: `지식 «${named(k.title || k.name)}»` } : none;
  }
  if (r.type === "source") {
    const s = (await itemsPool.query(`SELECT title, name FROM source WHERE id = $1`, [Number(r.id)])).rows[0] as { title: string | null; name: string | null } | undefined;
    return s && (await canSeeSource(Number(r.id), memberId)) ? { ok: true, label: `자료 «${named(s.title || s.name || r.id)}»` } : none;
  }
  const p = (await itemsPool.query(`SELECT name, level FROM project WHERE id = $1`, [Number(r.id)])).rows[0] as { name: string; level: string | null } | undefined;
  return p && (await canSeeProjectRow(Number(r.id), memberId)) ? { ok: true, label: `${p.level === "project" || !p.level ? "프로젝트" : "태스크"} «${named(p.name)}»` } : none;
}
/** 긴급 열람 중인 사람의 열람권은 빌리지 않는다 — 잠깐 연 문으로 읽은 것이 에이전트의 답으로 나가지 않게. */
async function openedByEmergency(memberId: string): Promise<boolean> {
  const { activeBreakGlass } = await import("../visibility.js");
  return (await activeBreakGlass(memberId)).length > 0;
}

// ── 누가 정하나 ────────────────────────────────────────────────────────────────────────────
interface Person { id: string; name: string; admin: boolean }
/** 지금 판정할 수 있는 사람 구성원 — 활성이고 사람이고 이 워크스페이스에 들어올 수 있어야 한다. */
async function activePerson(id: string | null): Promise<Person | null> {
  if (!id) return null;
  const m = await getMember(id);
  if (!m || m.kind !== "human" || m.state !== "active") return null;
  const { workspaceAccessAllowed } = await import("../../org/tenancy/gate.js");
  if (!(await workspaceAccessAllowed(id))) return null;
  return { id, name: String((m.use_nickname && m.nickname) || m.display_name || id), admin: effectiveScopes(m).includes("admin") };
}
/** 그 에이전트의 손발을 정하는 사람 — 결정권 «권한» 의 승인 주체, 없으면 책임자. 그 사람이 떠났으면 관리자. 금지된 유형이면 null. */
async function toolJudge(agent: Row): Promise<string | null> {
  const right = (await itemsPool.query(`SELECT tier, ratifier FROM decision_right WHERE agent_id = $1 AND area = 'authority' AND valid_to IS NULL`, [agent.id])).rows[0] as { tier: string; ratifier: string | null } | undefined;
  if (right?.tier === "forbidden") return null;
  const { humanJudge } = await import("./service.js");
  const judge = humanJudge(right?.tier === "pre_approval" ? right.ratifier : null, "authority", String(agent.sponsor_member));
  return judge === "role:admin" || (await activePerson(judge)) ? judge : "role:admin";
}
const refOf = (p: Person): ActorRef => ({ system: "lively", externalId: p.id, kind: "person", memberId: p.id, standing: "member", assurance: "proven", displayName: p.name });
/** 승인할 수 있는 사람들. 요청한 본인이면 그 사람이 말한 자리의 신원을 그대로 준다(메신저가 다시 찾지 않게). */
async function approversOf(approver: string, requester: ActorRef): Promise<ActorRef[]> {
  if (approver === provenMember(requester)) return [requester];
  if (approver !== "role:admin") { const p = await activePerson(approver); return p ? [refOf(p)] : []; }
  const { listActiveAdminIds } = await import("../../org/store/members.js");
  const out: ActorRef[] = [];
  for (const id of await listActiveAdminIds()) { const p = await activePerson(id); if (p?.admin) out.push(refOf(p)); if (out.length >= 5) break; }
  return out;
}

const deny = (code: string, message: string): AuthorizeResult => ({ effect: "deny", code, message });
const NOT_FOUND = "그 자료를 찾지 못했습니다";
const PROVE_FIRST = "본인 확인이 된 구성원만 자기 자료 · 계정을 쓰게 할 수 있습니다. 라이블리에 이 메신저 계정을 연결한 뒤 다시 부탁해 주세요";

interface Weighed { kind: AccessKind; /** 정할 사람에게 보이는 한 문장 */ label: string; /** 허용한 뒤의 목록에 쓰는 이름 */ what: string; approver: string; standing: boolean; lender: string | null }
/** 청한 것을 잰다 — 이미 되면 allow, 안 되는 것이면 deny, 사람이 정할 것이면 누가 정하는지. authorize 와 decide(누른 순간의 재확인)가 함께 쓴다. */
async function weigh(run: RunRow, agent: Row, capability: string, resource: string): Promise<AuthorizeResult | Weighed> {
  if (isBrowserCapability(capability)) {
    return deny("not_in_runs", "사람의 브라우저는 그 사람이 라이블리에서 열어 둔 작업 세션에서만 움직입니다. 여기서는 쓸 수 없으니, 필요한 내용을 직접 붙여 달라고 하거나 작업 세션에서 부탁해 달라고 답하세요");
  }
  //  확인 하나를 다시 재는 것 — 누른 순간에도 그 자리가 본인과의 1:1 이고, 그 도구가 여전히 확인받아 쓸 수 있는 것인가. 무엇을 하는지는 요청에 적힌 카드 그대로다.
  if (confirmActOf(resource) || CONFIRM_ONLY.has(capability)) {
    const me = confirmerOf(run);
    //  앞에 사람이 없는 실행이면 청할 것이 없다 — 그 도구를 바로 부르면 책임자의 판정함으로 간다(askSponsor).
    if (!me && !confirmActOf(resource) && unattended(run.requester) && (await ceilingOf(agent, run, capability)).tools.has(capability)) return { effect: "allow" };
    if (!me) return run.audience.scope === "person" && !run.audience.hasExternal ? deny("identity_not_proven", PROVE_FIRST) : deny("dm_only", DM_ONLY);
    if (!(await ceilingOf(agent, run, capability)).tools.has(capability)) return deny("not_delegable", `'${capability}' 은(는) 이 워크스페이스에서 이 에이전트가 할 수 없는 일입니다. 부탁한 분이 라이블리에서 직접 합니다`);
    return confirmActOf(resource) ? { kind: "act", label: "", what: "", approver: me, standing: false, lender: me } : { effect: "allow" };   // 도구 자체를 청했으면 바로 부르라고 답한다 — 부르면 확인 단추가 간다
  }
  const can = await grantableTools();
  const kind = kindOfAccess(capability, resource, (t) => can.has(t));
  //  늘 켜진 도구(기록 · 묻기)는 청할 수 있는 목록에 없다 — 이미 가진 것을 «줄 수 없다» 고 답하지 않는다.
  if (!kind && resource === ANY && (await ceilingOf(agent, run)).tools.has(capability)) return { effect: "allow" };
  if (!kind) return deny("not_delegable", `'${capability}' 은(는) 에이전트가 쓸 수 없는 도구입니다. ${whyLeftOut(currentToolName(capability)) ?? "완전히 지우기 · 구성원과 권한 · 비밀 값은 관리자가 라이블리에서 직접 합니다"}`);
  if (run.identity.kind === "member" && (kind === "external_write" || capability === OUTSIDE_WRITE)) {
    return deny("personal_run", "본인 권한으로 도는 1:1 대화에서는 바깥 채널에 글을 쓰지 않습니다. 보낼 글을 답으로 드리면 본인이 올리거나, 그 채널에서 다시 부탁할 수 있습니다");
  }
  const ceiling = await ceilingOf(agent, run);
  if (toolsOfCapability(capability).some((t) => ceiling.forbidden.has(t))) return deny("forbidden", "이 워크스페이스가 이 에이전트에게 금지한 일입니다");
  const name = named(agent.name), by = `«${name}»${josa(name, "이", "가")}`, me = run.requesterMember;
  if (kind === "tool") {
    if (ceiling.tools.has(capability) && !ceiling.resourceOnly.has(capability)) return { effect: "allow" };
    //  에이전트의 손발에는 있지만 본인 이름으로 쓰는 일이라 본인에게 묻는다 — «내 권한으로 읽게 하기» 는 읽는 것만의 동의다.
    if (ceiling.needsMe.has(capability)) {
      if (!me) return deny("identity_not_proven", PROVE_FIRST);
      const tool = await toolTitle(capability);
      return { kind: "act", label: `${by} 회원님 이름으로 ${tool} 도구를 쓰려고 합니다`, what: `본인 이름으로 ${tool} 도구 쓰기`, approver: me, standing: false, lender: me };
    }
    const judge = await toolJudge(agent);
    if (!judge) return deny("forbidden", "이 에이전트의 손발은 바꿀 수 없게 정해져 있습니다");
    //  손발을 아직 정하지 않은 옛 에이전트는 목록을 처음 적는 것이 종전 앱 작업의 도구를 지운다 — «계속» 은 설정 화면에서만 한다.
    const tool = await toolTitle(capability);
    return { kind, label: `${by} ${tool} 도구를 쓰려고 합니다`, what: `${tool} 도구 쓰기`, approver: judge, standing: Array.isArray(agent.tools), lender: null };
  }
  if (kind === "external_write") {
    const r = parseResource(resource)!, [bridge, channel] = r.id.split("/");
    if (mayWrite(agent.writes, bridge, channel) && ceiling.tools.has("bridge_post")) return { effect: "allow" };
    const place = await placeName(bridge, channel);
    return { kind, label: `${by} ${place}에 글을 쓰려고 합니다`, what: `${place}에 글쓰기`, approver: "role:admin", standing: ceiling.tools.has("bridge_post"), lender: null };
  }
  //  여기부터는 요청한 본인의 열람권 · 계정을 빌리는 일이다.
  if (kind === "data") {
    if (ceiling.tools.has(capability) && !ceiling.resourceOnly.has(capability) && (await resourceSeenBy(resource, run.identity.memberId)).ok) return { effect: "allow" };
    if (!me) return deny("identity_not_proven", PROVE_FIRST);
    const mine = await resourceSeenBy(resource, me);
    if (!mine.ok || (await openedByEmergency(me))) return deny("not_found", NOT_FOUND);
    return { kind, label: `${by} 회원님이 볼 수 있는 ${mine.label}${josa(mine.label, "을", "를")} 읽으려고 합니다`, what: `${mine.label} 읽기`, approver: me, standing: false, lender: me };
  }
  if (kind === "personal" && ceiling.tools.has(capability) && !ceiling.lentOnly.has(capability)) return { effect: "allow" };   // 워크스페이스의 공용 자격으로 이미 읽는다
  if (!me) return deny("identity_not_proven", PROVE_FIRST);
  if (kind === "personal") {
    //  허락해도 쓸 수 없는 것을 묻지 않는다 — 그 도구가 켜져 있고, 이 사람이 그 앱을 연결해 둔 때만.
    const { personalToolFor } = await import("../../mcp/dynamic-tools.js"), found = await personalToolFor(capability, me);
    if (found === "absent") return deny("not_found", `이 워크스페이스에는 '${capability}' 도구가 켜져 있지 않습니다`);
    if (found === "not_connected") return deny("not_connected", "부탁한 분이 그 앱을 라이블리에 연결하지 않았거나, AI 가 그 계정을 직접 쓰는 것을 꺼 두었습니다. 라이블리의 가져오기에서 연결한 뒤 다시 부탁해 달라고 답하세요");
    const tool = `«${named(found.title)}»`;
    return { kind, label: `${by} 회원님의 연결된 계정으로 ${tool} 도구를 쓰려고 합니다`, what: `본인 계정으로 ${tool} 도구 쓰기`, approver: me, standing: false, lender: me };
  }
  if (!run.privateOwner || audienceKey(run.output) === audienceKey(run.audience)) return { effect: "allow" };   // 좁혀 둔 답이 없다 — 공개를 따로 정할 것이 없다
  if (run.privateOwner !== me) return deny("forbidden", "이 답에 쓴 자료를 빌려준 사람만 공개를 정할 수 있습니다");
  return { kind, label: `${by} 회원님의 자료로 만든 답을 이 자리에 올리려고 합니다`, what: "본인 자료로 만든 답을 그 자리에 올리기", approver: me, standing: false, lender: me };
}
async function toolTitle(name: string): Promise<string> {
  const { toolCandidates } = await import("../../mcp/mcp-surface.js");
  const t = toolCandidates().find((c) => c.name === name);
  return `«${String(t?.title || name).replace(/\s*\(v\d+\)$/, "")}»`;
}
/**
 * 바깥 자리의 이름 — 정하는 사람이 번호만 보고 정하지 않게 공개 채널이면 이름을 보인다. 비공개 채널이면 번호만 보인다(청한 자리에 비공개 채널의 이름이 새지 않게).
 *  이름을 읽지 못하거나 오래 걸리면 번호로 묻는다 — 이름은 거들 뿐이고, 허용이 걸리는 것은 번호다.
 */
async function placeName(bridge: string, channel: string): Promise<string> {
  try {
    const [{ getBridge }, { readSecretOf }, { slackCall, slackOk, liveSlackApi }] = await Promise.all([import("../../org/bridge/store.js"), import("../../org/bridge/manager.js"), import("../../org/bridge/slack/api.js")]);
    const row = await getBridge(bridge);
    const token = row && isSlackTransport(row.transport) && row.bot_token_ref ? await readSecretOf(row.bot_token_ref) : null;
    if (token) {
      const res = await slackCall(token, "conversations.info", { channel }, { json: false }, { ...liveSlackApi(), timeoutMs: 2500 });
      const c = res.body?.channel as { name?: unknown; is_private?: unknown; is_channel?: unknown } | undefined;
      if (slackOk(res) && c?.is_channel === true && c.is_private !== true && typeof c.name === "string") return `슬랙 채널 «#${c.name}»`;
    }
  } catch { /* 번호로 묻는다 */ }
  return `다리 «${bridge}» 의 채널 ${channel}`;
}

const R_COLS = `id, input, mark, run_id, conversation_id, agent_id, requester, requester_key, kind, capability, resource, audience, audience_key, title, reason, approver, choices, status, choice, decided_by, decided_at, created_at, expires_at`;
/** 사람이 본 카드와 지금의 카드가 같은 말인가 — 이름 · 함께 일어나는 일 · 글로 다 적지 못한 대상(mark)까지. */
const sameCard = (r: Row, c: ConfirmCard): boolean => r.title === c.title && r.reason === c.detail.slice(0, ASK_DETAIL_MAX) && (r.mark ?? null) === (c.mark ?? null);
async function askOf(r: Row): Promise<ApprovalAsk> {
  const requester = r.requester as ActorRef, act = confirmActOf(String(r.resource));
  //  확인 하나 — 카드가 제목과 덧붙임으로 다 말한다. 까닭 · 대상 · 답을 볼 사람은 비워 보낸다(본인과의 1:1 이라 본인만 본다).
  if (act) return {
    approvalId: approvalId(r.id), title: r.title, reason: "", resource: ANY, audienceText: "", detail: r.reason, labels: { once: CONFIRM_LABEL[act], deny: r.kind === "sponsor" ? REFUSE_LABEL : CANCEL_LABEL }, confirm: true,
    choices: r.choices as ApprovalChoice[], approvers: await approversOf(r.approver, requester), expiresAt: iso(r.expires_at), delivery: "private",
  };
  return {
    approvalId: approvalId(r.id), title: r.title, reason: r.reason, resource: r.resource, audienceText: audienceText(r.audience as Audience, provenMember(requester)),
    choices: r.choices as ApprovalChoice[], approvers: await approversOf(r.approver, requester), expiresAt: iso(r.expires_at),
    delivery: isLent(r.kind as AccessKind) ? "private" : "thread",
  };
}

/** 이 실행이 이 일을 해도 되나 — 되면 allow, 안 되면 deny, 사람이 정할 일이면 승인 요청을 하나 만든다(같은 것이 기다리고 있으면 그것). */
export async function authorize(i: AuthorizeInput): Promise<AuthorizeResult> {
  const run = await loadRun(i.runId);
  if (!run || run.closed) return deny("no_such_run", "이미 끝난 실행입니다");
  //  다른 사람의 말은 이 실행의 권한을 바꾸지 못한다 — 대화에 함께 있어도 요청한 사람이 아니면 청하지도 못한다.
  if (actorKey(i.actorRef) !== run.requesterKey) return deny("not_requester", "이 실행을 부탁한 사람의 요청이 아닙니다");
  if (!withinPlace(i.audience, run.audience, run.requesterMember)) return deny("audience", "이 대화의 자리나 요청한 본인에게만 보이게 정할 수 있습니다");
  const agent = await agentById(run.agentId);
  if (!agent || ["paused", "retired"].includes(String(agent.stage))) return deny("agent_stopped", "이 에이전트는 지금 멈춰 있습니다");
  const capability = currentToolName(String(i.capability ?? "").trim()), resource = String(i.resource ?? "").trim() || ANY;
  //  확인 하나의 열쇠는 서버가 만든다(askConfirm) — 에이전트가 적어 내면, 사람이 볼 카드 없이 그 일의 허락을 청하는 길이 된다.
  if (resource.startsWith("confirm:")) return deny("not_delegable", "확인은 이렇게 청하지 않습니다. 하려는 도구를 바로 부르면 본인에게 확인 단추가 갑니다");
  const w = await weigh(run, agent, capability, resource);
  if ("effect" in w) return w;
  if (await findGrant({ ...run, audience: i.audience }, capability, resource)) return { effect: "allow" };
  const said = cleanReason(i.reason);
  if (!said) return deny("reason_required", "왜 필요한지 한 문장으로 적어야 청할 수 있습니다");
  //  다른 사람(책임자 · 관리자)에게 묻는 이유에 개인 자료의 내용이 실려 나가지 않게 한다 — 답을 본인에게만 보내도 이유 글이 채널과 판정함에 올라가면 새는 것은 같다.
  const holdsPrivate = run.privateOwner !== null || run.identity.kind === "member" || run.audience.scope === "person";
  const reason = holdsPrivate && !isLent(w.kind) ? REASON_WITHHELD : said;
  const aKey = audienceKey(i.audience);
  const refused = (await itemsPool.query(
    `SELECT 1 FROM agent_access_request WHERE status = 'denied' AND agent_id = $1 AND requester_key = $2 AND capability = ANY($3) AND resource = $4 AND audience_key = $5
        AND (run_id = $6 OR conversation_id = $7) LIMIT 1`, [run.agentId, run.requesterKey, allNamesOf(capability), resource, aKey, run.runId, run.conversationId])).rows[0];
  if (refused) return deny("refused_before", "이 대화에서 이미 거절된 요청입니다. 다시 묻지 말고 지금 가진 권한으로 할 수 있는 방법을 찾으세요");
  const choices = choicesOf(w.kind, { conversation: run.conversationId !== null, external: i.audience.hasExternal, standing: w.standing });
  return putAsk(run, i.audience, { capability, resource, reason, choices, w });
}

/** 요청 한 줄을 적는다 — 같은 것이 기다리고 있으면 그것이고, 한 실행이 한꺼번에 기다리게 하는 수에는 끝이 있다. */
async function putAsk(run: RunRow, audience: Audience, x: { capability: string; resource: string; reason: string; choices: ApprovalChoice[]; w: Pick<Weighed, "kind" | "label" | "what" | "approver">; mark?: string }): Promise<AuthorizeResult> {
  const aKey = audienceKey(audience), { capability, resource, reason, choices, w, mark = null } = x;
  const ask = await withTx(async (tx) => {
    //  같은 실행의 요청을 한 줄로 세운다 — 동시에 여럿을 청해도 상한과 «같은 것은 하나» 가 지켜진다.
    await tx.query(`SELECT 1 FROM agent_run_policy WHERE run_id = $1 AND closed_at IS NULL FOR UPDATE`, [run.runId]);
    await dataStores.agents(tx).query(`UPDATE agent_access_request SET status = 'expired' WHERE run_id = $1 AND status = 'pending' AND expires_at <= now()`, [run.runId]);
    const same = (await tx.query(`SELECT ${R_COLS} FROM agent_access_request WHERE run_id = $1 AND capability = ANY($2) AND resource = $3 AND audience_key = $4 AND status = 'pending'`, [run.runId, allNamesOf(capability), resource, aKey])).rows[0] as Row | undefined;
    //  같은 확인인데 그 사이 대상의 이름이나 함께 일어나는 일이 달라졌으면 앞의 카드는 옛말이다 — 닫고 새로 묻는다.
    if (same && confirmActOf(resource) && (same.title !== w.label || same.reason !== reason || (same.mark ?? null) !== mark)) await dataStores.agents(tx).query(`UPDATE agent_access_request SET status = 'expired' WHERE id = $1`, [same.id]);
    else if (same) return same;
    const waiting = Number((await tx.query(`SELECT count(*)::int AS n FROM agent_access_request WHERE run_id = $1 AND status = 'pending'`, [run.runId])).rows[0].n);
    if (waiting >= PENDING_MAX) return null;
    return (await dataStores.agents(tx).query(
      `INSERT INTO agent_access_request(run_id, conversation_id, agent_id, requester, requester_key, kind, capability, resource, audience, audience_key, title, reason, approver, choices, expires_at, what, mark)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14::jsonb, now() + ($15::int * interval '1 second'), $16, $17) RETURNING ${R_COLS}`,
      [run.runId, run.conversationId, run.agentId, JSON.stringify(run.requester.actor), run.requesterKey, w.kind, capability, resource, JSON.stringify(audience), aKey, w.label, reason, w.approver,
        JSON.stringify(choices), Math.floor(REQUEST_TTL_MS / 1000), w.what, mark])).rows[0] as Row;
  });
  if (!ask) return deny("too_many", `한 번에 ${PENDING_MAX}개까지만 물을 수 있습니다. 앞서 물은 것의 답을 먼저 기다리세요`);
  return { effect: "approval_required", ...(await askOf(ask)) };
}

// ── 본인에게 확인받기 ───────────────────────────────────────────────────────────────────────
/**
 * 일 하나의 확인을 청한다(run-gate 가 부른다 — 에이전트가 적은 글은 싣지 않는다). 거절한 것은 그 실행에서만 다시 묻지 않는다: 취소한 뒤 그 사람이 다시 부탁하면 새 부탁이다.
 */
export async function askConfirm(run: RunRow, me: string, tool: string, key: string, card: ConfirmCard): Promise<AuthorizeResult> {
  const refused = (await itemsPool.query(`SELECT 1 FROM agent_access_request WHERE status = 'denied' AND run_id = $1 AND capability = ANY($2) AND resource = $3 LIMIT 1`, [run.runId, allNamesOf(tool), key])).rows[0];
  if (refused) return deny("refused_before", "본인이 방금 취소한 일입니다. 다시 묻지 말고, 하지 않았다고 답하세요");
  return putAsk(run, run.audience, { capability: tool, resource: key, reason: card.detail.slice(0, ASK_DETAIL_MAX), choices: ["once", "deny"], w: { kind: "act", label: card.title, what: card.what, approver: me }, mark: card.mark });
}
/**
 * 본인이 확인한 그 일의 허용을 쓴다 — 한 번뿐이다. 쓰는 순간 한 문장으로 끝내므로, 같은 호출이 동시에 와도(두 게이트웨이여도) 하나만 받는다.
 *  사람이 본 카드와 지금의 카드가 다르면 쓰지 않는다: 그 사이 이름이나 함께 일어나는 일이 바뀌었으면 그 사람이 정한 것은 이 일이 아니다.
 */
export async function takeConfirm(run: RunRow, tool: string, key: string, card: ConfirmCard): Promise<"ok" | "changed" | null> {
  const g = (await itemsPool.query(
    `SELECT g.id, r.title, r.reason, r.mark FROM (SELECT * FROM agent_access_grant WHERE ${LIVE_SQL} AND kind = 'act' AND capability = ANY($6) AND resource = $7 AND audience_key = $8) g
       JOIN agent_access_request r ON r.id = g.request_id ORDER BY g.id LIMIT 1`, [...scopeArgs(run), allNamesOf(tool), key, audienceKey(run.audience)])).rows[0] as Row | undefined;
  if (!g) return null;
  const same = sameCard(g, card);
  const won = (await dataStores.agents(itemsPool).query(
    `UPDATE agent_access_grant SET ended_at = now(), ended_by = 'system', ended_why = $2, used_at = CASE WHEN $3 THEN now() ELSE used_at END, used_n = used_n + CASE WHEN $3 THEN 1 ELSE 0 END
      WHERE id = $1 AND ended_at IS NULL AND expires_at > now()`, [g.id, same ? "used" : "changed", same])).rowCount;
  return !won ? null : same ? "ok" : "changed";
}

// ── 책임자에게 남기기(#6818) ────────────────────────────────────────────────────────────────
//  정해 둔 업무 · 신호 · 깨우기 · 앱의 부탁은 앞에 사람이 없다. 되돌릴 수 없는 일 하나를 책임자의 판정함에 남기고 실행은 제 일을 이어 간다. 책임자가 허용하면 서버가
//   그 에이전트의 신원으로, 적어 둔 입력 그대로 한 번 한다 — 에이전트를 다시 깨우지 않으므로 허용이 다른 일에 쓰일 틈이 없다.
/** 그 에이전트의 구성원으로 이 도구 하나를 부르는 주체 — 관리자 권한은 싣지 않는다. */
async function agentCaller(memberId: string, tool: string, forWhom: string | null): Promise<LivelyUser | null> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active") return null;
  const g = grantsField(m).grants, grants = g ? runGrants(g) : undefined;
  return { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m).filter((s) => !DANGEROUS_SCOPES.has(s as never)), ...(grants ? { grants } : {}), projects: ["*"], tokenSource: "db", toolCeiling: [tool], confirmed: true, ...(forWhom ? { entrustedBy: forWhom } : {}) };
}
/** 정할 사람 — 책임자, 그 사람이 떠났으면 관리자. */
const sponsorJudge = async (agent: Row): Promise<string> => ((await activePerson(String(agent.sponsor_member))) ? String(agent.sponsor_member) : "role:admin");
/**
 * 이 사람이 정할 수 있는 일인가 — 그 사람 자신의 권한으로 잰다. 스스로 할 수 없는 일을 에이전트를 시켜 허락하지 못하고, 볼 수 없는 자료의 이름이 판정함에 나가지 않는다.
 *  남길 때 · 판정함에 보일 때 · 답할 때 다시 본다: 기다리는 며칠 사이에 책임자나 그 자료를 볼 사람이 바뀔 수 있다.
 */
async function canJudge(memberId: string, tool: string, input: unknown): Promise<boolean> {
  try {
    const [{ registry }, { capAllowed }] = await Promise.all([import("../../capabilities/index.js"), import("../../capabilities/cap-permission.js")]), m = await getMember(memberId), cap = registry.get(tool);
    if (!m || m.state !== "active" || m.kind !== "human" || !cap) return false;
    const grants = grantsField(m).grants, eyes: LivelyUser = { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...(grants ? { grants } : {}), projects: ["*"], tokenSource: "db" };
    if (!capAllowed(eyes, cap)) return false;
    const need = await confirmFor(tool, input, eyes.userId);
    return !unseen(need && typeof need === "object" ? await need.card(eyes) : need);
  } catch (e) { logger.warn({ tool, err: (e as Error)?.message }, "[access] 그 사람에게 보이는 일인지 재지 못해 보이지 않는 것으로 본다"); return false; }
}
async function anyJudge(judge: string, tool: string, input: unknown): Promise<boolean> {
  if (judge !== "role:admin") return canJudge(judge, tool, input);
  const { listActiveAdminIds } = await import("../../org/store/members.js");
  for (const id of await listActiveAdminIds()) if ((await activePerson(id)) && (await canJudge(id, tool, input))) return true;
  return false;
}
/**
 * 기다리는 것 가운데 허용해도 할 수 없게 된 일(사람이 이미 지웠다 …)을 접는다 — 책임자에게 보이지 않는 채로 자리를 차지해 새로 청하지 못하는 일이 없게.
 *  허용할 때와 같은 함수로 본다(workOf) — 맡긴 사람은 요청마다 다르다. 지금 부른 실행의 눈으로 보면 다른 사람이 맡긴 앱의 요청이 «없는 것» 이 된다.
 */
async function foldSponsor(agent: Row): Promise<void> {
  for (const r of (await itemsPool.query(`SELECT ${R_COLS} FROM agent_access_request WHERE kind = 'sponsor' AND agent_id = $1 AND status = 'pending' AND expires_at > now()`, [agent.id])).rows as Row[]) {
    const why = await workOf({ ...r, capability: currentToolName(r.capability) }, agent).catch(() => null);
    if (typeof why === "string") await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = 'expired', outcome = $2 WHERE id = $1 AND status = 'pending'`, [r.id, why.slice(0, 500)]);
  }
}

/**
 * 책임자에게 남긴다. 카드는 이 일을 할 에이전트의 신원으로 쓰고, 정할 사람(책임자, 떠났으면 관리자 가운데 한 명)이 볼 수 없거나 할 수 없는 일이면 남기지 않는다.
 *  같은 일이 이미 기다리고 있으면 그것이고, 거절한 일은 한동안 다시 묻지 않는다 — 정기 업무는 같은 일을 날마다 다시 부른다.
 */
export async function askSponsor(run: RunRow, agent: Row, tool: string, need: ConfirmNeed, as: LivelyUser, folded = false): Promise<AuthorizeResult> {
  const judge = await sponsorJudge(agent), card = await need.card(as);
  if (typeof card === "string") return deny("cannot_do", card);
  if (!(await anyJudge(judge, tool, need.input))) return deny("sponsor_cannot_see", "책임자가 볼 수 없거나 할 수 없는 일이라 승인을 청할 수 없습니다. 그 자료를 볼 수 있는 사람이 라이블리에서 직접 합니다");
  const detail = card.detail.slice(0, ASK_DETAIL_MAX), names = allNamesOf(tool), audience = judge === "role:admin" ? run.audience : onlyMember(judge);
  let fresh = false;
  const ask = await withTx(async (tx) => {
    await tx.query(`SELECT 1 FROM agent WHERE id = $1 FOR UPDATE`, [run.agentId]);   // 같은 에이전트의 두 실행이 함께 남겨도 하나만
    const last = (await tx.query(`SELECT ${R_COLS} FROM agent_access_request WHERE kind = 'sponsor' AND agent_id = $1 AND capability = ANY($2) AND resource = $3 AND created_at > now() - ($4::int * interval '1 second') ORDER BY id DESC LIMIT 1`,
      [run.agentId, names, need.key, Math.floor(SPONSOR_TTL_MS / 1000)])).rows[0] as Row | undefined;
    const waits = last?.status === "pending" && new Date(last.expires_at).getTime() > Date.now();
    if (waits && sameCard(last!, card)) return last!;
    if (last?.status === "denied") return "refused" as const;
    if (last?.status === "pending") await dataStores.agents(tx).query(`UPDATE agent_access_request SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [last.id]);   // 대상이 달라졌다 — 새로 묻는다. 그 사이 누가 답했으면 그 답을 덮지 않는다
    const n = Number((await tx.query(`SELECT count(*)::int AS n FROM agent_access_request WHERE kind = 'sponsor' AND agent_id = $1 AND status = 'pending' AND expires_at > now()`, [run.agentId])).rows[0].n);
    if (n >= SPONSOR_PENDING_MAX) return "many" as const;
    fresh = true;
    return (await dataStores.agents(tx).query(
      `INSERT INTO agent_access_request(run_id, conversation_id, agent_id, requester, requester_key, kind, capability, resource, audience, audience_key, title, reason, approver, choices, expires_at, what, input, mark)
         VALUES ($1,$2,$3,$4::jsonb,$5,'sponsor',$6,$7,$8::jsonb,$9,$10,$11,$12,'["once","deny"]'::jsonb, now() + ($13::int * interval '1 second'), $14, $15::jsonb, $16) RETURNING ${R_COLS}`,
      [run.runId, run.conversationId, run.agentId, JSON.stringify(run.requester.actor), run.requesterKey, tool, need.key, JSON.stringify(audience), audienceKey(audience), card.title, detail, judge,
        Math.floor(SPONSOR_TTL_MS / 1000), card.what, JSON.stringify(need.input), card.mark ?? null])).rows[0] as Row;
  });
  if (ask === "refused") return deny("refused_before", "책임자가 거절한 일입니다. 다시 묻지 말고, 하지 않았다고 적습니다");
  if (ask === "many" && !folded) { await foldSponsor(agent); return askSponsor(run, agent, tool, need, as, true); }
  if (ask === "many") return deny("too_many", `책임자가 아직 정하지 않은 일이 ${SPONSOR_PENDING_MAX}개 있습니다. 더 남기지 말고, 정해지길 기다린다고 적습니다`);
  if (fresh) await tellSponsor(judge, agent, card.title);
  return { effect: "approval_required", ...(await askOf(ask)) };
}

/** 책임자(떠났으면 관리자들)에게 알린다 — 앞에 사람이 없던 일이라, 알리지 않으면 판정함을 열어 볼 때까지 아무도 모른다. 여럿을 남겨도 한 시간에 한 번이다. 알리지 못해도 요청은 남아 있다. */
async function tellSponsor(judge: string, agent: Row, title: string): Promise<void> {
  const note = { appId: "ai-session", title: `${agent.name}${josa(String(agent.name), "이", "가")} 승인을 기다려요`, href: "#/agents/inbox", dedupe_key: `agent-approval:${agent.key}`, cooldownMs: 3_600_000 };
  try {
    const { notifyAdmins, notifyMember } = await import("../../apps/notify.js");
    if (judge === "role:admin") await notifyAdmins({ ...note, body: "[승인 요청]에서 확인해 주세요." });
    else await notifyMember({ ...note, memberId: judge, body: title });
  } catch (e) { logger.warn({ agent: agent.key, err: (e as Error)?.message }, "[access] 책임자에게 알리지 못했다"); }
}

/**
 * 책임자에게 남긴 일을 지금 할 수 있나 — 할 수 있으면 그 일을 하는 함수, 아니면 까닭. 청할 때 되던 일이라고 넘어가지 않는다: 그 사이 책임자가 그 도구를 뺐거나, 금지로 배정됐거나, 맡긴 사람의 권한이 줄었으면 하지 않는다(ceilingOf).
 *  대상이나 함께 일어나는 일이 책임자가 본 카드와 달라졌어도 하지 않는다.
 */
async function workOf(r: Row, agent: Row): Promise<(() => Promise<void>) | string> {
  const [{ registry }, { capAllowed }, { viewerOf }] = await Promise.all([import("../../capabilities/index.js"), import("../../capabilities/cap-permission.js"), import("../../capabilities/principal.js")]);
  const { ensureAgentMember } = await import("./agent-member.js");
  const run = await loadRun(String(r.run_id)), cap = registry.get(r.capability), cannot = "이 에이전트가 지금은 할 수 없는 일입니다";
  if (!run || !cap) return cannot;
  //  맡긴 사람은 그 실행에서 읽는다 — 에이전트가 만든 앱의 주인이 그 사람이다(책임자가 아닐 수 있다).
  const as = await agentCaller(await ensureAgentMember({ id: Number(agent.id), key: String(agent.key), name: String(agent.name), stage: String(agent.stage) }), r.capability, entrusterOf(run.requester, String(agent.key), String(agent.sponsor_member)));
  if (!as || !capAllowed(as, cap) || !(await ceilingOf(agent, run, r.capability)).tools.has(r.capability)) return cannot;
  const input = (r.input ?? {}) as Record<string, unknown>, no = await inputRefusal(r.capability, input, { memberId: as.userId, kind: "agent" });
  if (no) return no.message;
  const need = await confirmFor(r.capability, input, as.userId);
  const card = need && typeof need === "object" && need.key === r.resource ? await need.card(as) : "그 사이 대상이 달라졌습니다";
  if (typeof card === "string") return card;
  if (!sameCard(r, card)) return "그 사이 대상이나 함께 일어나는 일이 달라졌습니다. 에이전트가 다시 청하면 새로 봐 주세요";
  return async () => { await cap.handler(input as never, as, { source: "mcp", actor: as.userId, confirmed: true, viewer: viewerOf(as) }); };
}
/** 책임자의 답 — 자리를 잡은 한 사람의 «허용» 만 그 일을 한다. 하지 못했으면 허용으로 남기지 않는다. */
async function settleSponsor(id: number, r: Row, agent: Row, who: Person, choice: ApprovalChoice): Promise<DecideResult | null> {
  if (choice !== "deny" && ["paused", "retired"].includes(String(agent.stage))) return { status: "expired", message: "이 에이전트는 지금 멈춰 있습니다" };
  const won = (await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = $2, choice = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
    [id, choice === "deny" ? "denied" : "granted", choice, who.id])).rowCount;
  if (!won) return null;
  if (choice === "deny") return { status: "denied" };
  const why = await workOf(r, agent).then(async (work) => (typeof work === "string" ? work : (await work(), null))).catch((e: unknown) => {
    if (e instanceof HttpError && e.status < 500) return e.message;
    logger.error({ err: String((e as Error)?.stack ?? e), request: id }, "[access] 책임자가 허용한 일을 하지 못했다");
    return "하는 중에 오류가 났습니다";
  });
  if (why === null) return { status: "granted", choice, expiresAt: null };
  await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = 'expired', outcome = $2 WHERE id = $1`, [id, why.slice(0, 500)]);
  return { status: "expired", message: `허용했지만 하지 못했습니다. ${why}` };
}

// ── 판정 ───────────────────────────────────────────────────────────────────────────────────
export type DecidedListener = (runId: string, approvalId: string, result: DecideResult) => Promise<void>;
let decidedListener: DecidedListener | null = null;
/** 판정함(웹)에서 정한 것을 실행 코어가 알게 한다 — 메신저 버튼으로 온 판정은 실행 코어가 스스로 부른 것이라 여기로 알리지 않는다. */
export function onAccessDecided(fn: DecidedListener | null): void { decidedListener = fn; }

const EXPIRED = "지난 요청입니다. 필요하면 다시 부탁해 주세요";
const NOT_ALLOWED: DecideResult = { status: "not_allowed", message: "이 요청을 정할 수 있는 사람이 아닙니다" };

/**
 * 판정한다 — 누른 사람의 지금 자격을 보고, 한 번만 적는다. 자격이 없는 사람에게는 그 요청이 어떤 상태인지도 말하지 않는다.
 *  자격 · 상황은 먼저 읽고, 마지막에 «아직 기다리는 중일 때만» 바꾸는 한 문장으로 자리를 잡는다 — 동시에 누른 둘 가운데 하나만 잡는다. 읽는 동안 연결을 쥐고
 *  다른 연결을 기다리지 않는다(여럿이 한꺼번에 누르면 연결 풀이 서로를 기다리다 멈춘다).
 */
export async function decide(approval: string, verifiedActor: ActorRef, choice: ApprovalChoice): Promise<DecideResult> {
  const id = rowIdOf(approval);
  const who = await activePerson(provenMember(verifiedActor));
  if (id === null || !who) return NOT_ALLOWED;
  const read = async (): Promise<Row | undefined> => (await itemsPool.query(`SELECT ${R_COLS} FROM agent_access_request WHERE id = $1`, [id])).rows[0] as Row | undefined;
  const r = await read();
  const agent = r ? await agentById(Number(r.agent_id)) : null;
  if (!r || !agent) return NOT_ALLOWED;
  const kind = r.kind as AccessKind, lent = isLent(kind);
  r.capability = currentToolName(r.capability);   // 이름이 바뀌기 전에 청한 것도 지금 이름으로 정한다
  //  지금의 자격 — 빌려주는 것은 그 본인만(관리자도 남의 자료 · 계정을 빌려주지 못한다). 손발은 지금의 판정자나 관리자, 바깥 쓰기는 관리자.
  const judge = lent ? String(r.approver) : kind === "tool" ? await toolJudge(agent) : kind === "sponsor" ? await sponsorJudge(agent) : "role:admin";
  if (!(lent ? who.id === judge : who.admin || who.id === judge)) return NOT_ALLOWED;
  const settled = (x: Row): DecideResult | null => (x.status === "granted" ? { status: "already", message: "이미 허용한 요청입니다" } : x.status === "denied" ? { status: "already", message: "이미 거절한 요청입니다" }
    : x.status !== "pending" || new Date(x.expires_at).getTime() <= Date.now() ? { status: "expired", message: EXPIRED } : null);
  const expire = async (message: string): Promise<DecideResult> => { await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [id]); return { status: "expired", message }; };
  const before = settled(r);
  if (before) return before.status === "expired" ? expire(EXPIRED) : before;
  if (kind === "sponsor" && !(await canJudge(who.id, r.capability, r.input))) {
    //  보이지 않는 까닭이 둘이다 — 이제 없는 것이면(에이전트도 찾지 못한다) 그렇게 답하고, 이 사람에게만 안 보이는 것이면 아무것도 말하지 않는다.
    const gone = await workOf(r, agent).catch(() => null);
    return unseen(gone) ? expire(`허용해도 할 수 없는 일이 됐습니다. ${String(gone)}`) : NOT_ALLOWED;
  }
  if (!(r.choices as string[]).includes(choice)) return { status: "not_allowed", message: "이 요청에서는 고를 수 없는 답입니다" };
  if (kind === "sponsor") return await settleSponsor(id, r, agent, who, choice) ?? settled((await read()) ?? r) ?? { status: "expired", message: EXPIRED };
  const run = await loadRun(r.run_id);
  if (!run || run.closed) return expire(EXPIRED);
  if (choice !== "deny") {
    //  청할 때와 지금 사이에 바뀐 것 — 그 자료를 더는 못 보거나, 그 일이 금지됐거나, 에이전트가 멈췄으면 허용할 것이 없다.
    if (["paused", "retired"].includes(String(agent.stage))) return { status: "expired", message: "이 에이전트는 지금 멈춰 있습니다" };
    const w = await weigh(run, agent, r.capability, r.resource);
    if ("effect" in w && w.effect !== "allow") return expire("그 사이 상황이 바뀌어 허용할 수 없는 요청이 됐습니다");
  }
  //  자리를 잡는다 — 아직 기다리는 중이고, 기한 안이고, 실행이 열려 있을 때만.
  const claim = `UPDATE agent_access_request r SET status = $2, choice = $3, decided_by = $4, decided_at = now() WHERE r.id = $1 AND r.status = 'pending' AND r.expires_at > now()
    AND EXISTS (SELECT 1 FROM agent_run_policy p WHERE p.run_id = r.run_id AND p.tenant_id = r.tenant_id AND p.closed_at IS NULL) RETURNING r.id`;
  const lost = async (): Promise<DecideResult> => { const now = await read(); return (now && settled(now)) ?? { status: "expired", message: EXPIRED }; };
  if (choice === "deny") return (await itemsPool.query(claim, [id, "denied", choice, who.id])).rowCount ? { status: "denied" } : lost();
  if (choice === "always") {
    if (!(await itemsPool.query(claim, [id, "granted", choice, who.id])).rowCount) return lost();
    try {
      const change = await makeStanding(agent, kind, r.capability, r.resource, who, `${r.reason} (권한 요청 ${approval})`);
      await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET change_request_id = $2 WHERE id = $1`, [id, change]);
    } catch (e) {
      //  설정이 바뀌지 않았으면 허용한 것이 아니다 — 자리를 놓아 다시 정할 수 있게 한다.
      await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = 'pending', choice = NULL, decided_by = NULL, decided_at = NULL WHERE id = $1`, [id]);
      throw e;
    }
    return { status: "granted", choice, expiresAt: null };
  }
  const expires = new Date(Date.now() + GRANT_TTL_MS).toISOString();
  const won = await withTx(async (tx) => {
    if (!(await tx.query(claim, [id, "granted", choice, who.id])).rowCount) return false;
    await dataStores.agents(tx).query(
      `INSERT INTO agent_access_grant(request_id, lifetime, run_id, conversation_id, agent_id, requester_key, kind, capability, resource, audience, audience_key, lender, granted_by, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14)`,
      [id, choice, choice === "once" ? r.run_id : null, choice === "conversation" ? r.conversation_id : null, r.agent_id, r.requester_key, kind, r.capability, r.resource,
        JSON.stringify(r.audience), r.audience_key, lent ? who.id : null, who.id, expires]);
    return true;
  });
  if (!won) return lost();
  if (kind === "publish") await setOutput(run.runId, r.audience as Audience);
  return { status: "granted", choice, expiresAt: expires };
}

/** 계속 허용 — 기존 변경안 판정을 그대로 탄다(누른 사람이 그 변경의 판정 주체여야 확정된다). 그 에이전트의 다른 설정은 건드리지 않는다. */
async function makeStanding(agent: Row, kind: AccessKind, capability: string, resource: string, who: Person, reason: string): Promise<number | null> {
  const { call } = await import("./index.js");
  let patch: Row;
  if (kind === "external_write") {
    const [bridge, channel] = parseResource(resource)!.id.split("/");
    patch = { writes: normalizeWrites([...(Array.isArray(agent.writes) ? agent.writes : []), { bridge, places: [channel] }]).writes };
  } else patch = { tools: [...new Set([...(Array.isArray(agent.tools) ? (agent.tools as string[]) : []), capability])] };
  const out = (await call("agent_define", { surface: "web", member: who.id, admin: who.admin, agent: null }, { key: agent.key, ...patch, reason, apply: true })) as Row;
  if (out?.status !== "applied") throw new Error(`계속 허용이 확정되지 않았다(${String(out?.status)})`);
  return Number(out.change_request_id) || null;
}

/** 판정함(웹)에서 정한다 — 정한 뒤 실행 코어에 알려 기다리던 실행을 잇게 한다. */
export async function decideFromInbox(approval: string, memberId: string, choice: ApprovalChoice): Promise<DecideResult> {
  const p = await activePerson(memberId);
  if (!p) return NOT_ALLOWED;
  const out = await decide(approval, refOf(p), choice);
  if ((out.status === "granted" || out.status === "denied") && decidedListener) {
    const id = rowIdOf(approval);
    const run = (await itemsPool.query(`SELECT run_id FROM agent_access_request WHERE id = $1`, [id])).rows[0] as { run_id: string } | undefined;
    if (run) await decidedListener(run.run_id, approval, out).catch((err: unknown) => logger.warn({ err: String(err), approval }, "[access] 판정을 실행에 알리지 못했다(판정은 저장됐다)"));
  }
  return out;
}

// ── 철회 ───────────────────────────────────────────────────────────────────────────────────
/** 허용을 거둔다 — 빌려준 본인 · 허용한 사람 · 그 에이전트의 책임자 · 관리자. 거둔 직후의 다음 호출부터 막힌다. 그 허용으로 구운 좁은 토큰도 함께 죽는다. */
export async function revokeGrant(grantId: string, memberId: string): Promise<"revoked" | "already" | "not_found"> {
  if (!/^[1-9]\d{0,14}$/.test(grantId)) return "not_found";
  const who = await activePerson(memberId);
  const g = (await itemsPool.query(`SELECT g.*, a.sponsor_member FROM agent_access_grant g JOIN agent a ON a.id = g.agent_id WHERE g.id = $1`, [grantId])).rows[0] as Row | undefined;
  if (!who || !g || !(who.admin || [g.lender, g.granted_by, g.sponsor_member].includes(who.id))) return "not_found";   // 남의 허용은 있는지도 말하지 않는다
  return (await endGrants(`id = $1`, [grantId], who.id, "revoked")) > 0 ? "revoked" : "already";
}
/** 그 조건의 살아 있는 허용을 끝내고 그 허용의 토큰을 거둔다. */
async function endGrants(where: string, params: unknown[], by: string, why: string): Promise<number> {
  const rows = (await dataStores.agents(itemsPool).query(
    `UPDATE agent_access_grant SET ended_at = now(), ended_by = $${params.length + 1}, ended_why = $${params.length + 2} WHERE ended_at IS NULL AND ${where} RETURNING id`, [...params, by, why])).rows as Array<{ id: string }>;
  const { revokeRunTokens } = await import("../../org/store/tokens.js");
  for (const r of rows) await revokeRunTokens({ ws: currentWorkspaceId(), grant: String(r.id) });
  return rows.length;
}
/** 실행이 끝났다 — «이번만» 허용과 기다리던 요청을 끝낸다. 책임자에게 남긴 것은 실행이 끝나도 기다린다. */
export async function endRunAccess(runId: string): Promise<void> {
  await endGrants(`lifetime = 'once' AND run_id = $1`, [runId], "system", "run_closed");
  await dataStores.agents(itemsPool).query(`UPDATE agent_access_request SET status = 'expired' WHERE run_id = $1 AND status = 'pending' AND kind <> 'sponsor'`, [runId]);
}

// ── 보기 ───────────────────────────────────────────────────────────────────────────────────
export interface PendingAsk extends ApprovalAsk { agent: { key: string; name: string }; requester: string; /** 무엇으로 시작한 일인가 — 사람의 말 · 정해 둔 때 · 신호 · 깨우기 · 앱의 부탁 */ trigger: string; kind: AccessKind; askedAt: string }
/** 그 사람이 지금 정할 요청 — 판정함이 변경안과 함께 보인다. */
export async function pendingFor(memberId: string): Promise<PendingAsk[]> {
  const who = await activePerson(memberId);
  if (!who) return [];
  const rows = (await itemsPool.query(
    `SELECT ${R_COLS.split(", ").map((c) => `r.${c}`).join(", ")}, a.key AS agent_key, a.name AS agent_name, a.sponsor_member, p.requester ->> 'trigger' AS trigger
       FROM agent_access_request r JOIN agent a ON a.id = r.agent_id JOIN agent_run_policy p ON p.run_id = r.run_id AND p.tenant_id = r.tenant_id
      WHERE r.status = 'pending' AND r.expires_at > now() AND (p.closed_at IS NULL OR r.kind = 'sponsor') ORDER BY r.id`)).rows as Row[];
  const out: PendingAsk[] = [];
  for (const r of rows) {
    const lent = isLent(r.kind as AccessKind);
    const judge = lent ? r.approver : r.kind === "tool" ? await toolJudge((await agentById(Number(r.agent_id)))!) : r.kind === "sponsor" ? await sponsorJudge(r) : "role:admin";
    if (!(who.id === judge || (judge === "role:admin" && who.admin))) continue;
    if (r.kind === "sponsor" && !(await canJudge(who.id, currentToolName(r.capability), r.input))) continue;
    const requester = r.requester as ActorRef;
    out.push({ ...(await askOf(r)), agent: { key: r.agent_key, name: r.agent_name }, requester: requester.displayName || requester.memberId || requester.externalId, trigger: String(r.trigger ?? ""), kind: r.kind, askedAt: iso(r.created_at) });
  }
  return out;
}

export interface GrantView { id: string; agent: { key: string; name: string }; title: string; reason: string; kind: AccessKind; lifetime: "once" | "conversation"; audienceText: string; requester: string; lender: string | null; grantedBy: string; grantedAt: string; expiresAt: string; usedAt: string | null; used: number }
/** 살아 있는 허용 — 거둘 수 있는 사람에게만 보인다(빌려준 본인 · 허용한 사람 · 책임자 · 관리자). agentKey 를 주면 그 에이전트의 것만. */
export async function grantsFor(memberId: string, agentKey: string | null = null): Promise<GrantView[]> {
  const who = await activePerson(memberId);
  if (!who) return [];
  const rows = (await itemsPool.query(
    `SELECT g.*, r.what, r.reason, r.requester, a.key AS agent_key, a.name AS agent_name FROM agent_access_grant g JOIN agent_access_request r ON r.id = g.request_id JOIN agent a ON a.id = g.agent_id
      WHERE g.ended_at IS NULL AND g.expires_at > now() AND ($1::boolean OR g.lender = $2 OR g.granted_by = $2 OR a.sponsor_member = $2) AND ($3::text IS NULL OR a.key = $3) ORDER BY g.id DESC LIMIT 200`,
    [who.admin, who.id, agentKey])).rows as Row[];
  return rows.map((g) => {
    const requester = g.requester as ActorRef, mine = g.lender === who.id || g.granted_by === who.id || provenMember(requester) === who.id;
    //  남이 빌려준 자료의 이름은 책임자 · 관리자에게도 싣지 않는다 — 거둘 수 있을 만큼(누가 · 언제 · 어떤 종류)만 안다.
    const hide = isLent(g.kind as AccessKind) && !mine;
    return { id: String(g.id), agent: { key: g.agent_key, name: g.agent_name }, title: hide ? "본인이 빌려준 자료 · 계정" : g.what, reason: hide ? "" : g.reason, kind: g.kind, lifetime: g.lifetime,
      audienceText: audienceText(g.audience as Audience, provenMember(requester)), requester: requester.displayName || requester.memberId || requester.externalId, lender: g.lender ?? null, grantedBy: g.granted_by,
      grantedAt: iso(g.granted_at), expiresAt: iso(g.expires_at), usedAt: g.used_at ? iso(g.used_at) : null, used: Number(g.used_n) };
  });
}

/** 쓴 허용이 답을 볼 범위를 좁히는가 — 이 자리가 아니라 본인에게만 허용한 것이면 그렇다. */
export const narrowsTo = (g: Grant, run: Pick<RunRow, "audience">): boolean => audienceKey(g.audience) !== audienceKey(run.audience);
export { PUBLISH, isOnlyMember };
