// 실행 정책(#6666) — 실행 코어가 묻는 여섯 가지에 답한다(agent-runtime/contract PolicyPort). 꽂는 것은 실행 코어의 연결 파일이다(여기서 스스로 꽂지 않는다).
//
//  resolvePolicy     이 부탁을 어느 에이전트가 · 누구의 권한으로 · 무슨 도구와 자산으로 하나. 답은 어디까지 보이나
//  authorize·decide  모자란 권한을 청하고 정하기(access.ts)
//  mintRunToken      그 실행만 쓰는 토큰
//  closeRun          끝난 실행의 «이번만» 허용과 토큰을 끊기
//
//  누구의 권한으로 도나
//   · 본인 확인이 끝난 사람과의 1:1 대화이고, 그 사람이 «내 권한으로 일해도 된다» 고 켜 두었으면 그 사람.
//   · 그 밖은 모두 에이전트 자신 — 채널 · 그룹 대화 · 자동화 · 이메일만 맞은 사람 · 동의하지 않은 사람. 대화에 있는 사람들의 권한을 모으지 않고, 책임자나 비용을 내는 사람의
//     권한으로 돌지도 않는다.
//  판정에 실패하면 돌지 않는다. 더 넓은 신원이나 «상한 없음» 으로 바꿔 답하지 않는다.
import { createHash } from "node:crypto";
import { itemsPool } from "../../db/client.js";
import { logger } from "../../log.js";
import { getMember } from "../../org/store/members.js";
import { clockOf } from "../../org/timezone.js";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
import { runModeOf, sameAudience, type ApprovalAsk, type Audience, type AuthorizeInput, type KitAbility, type PolicyInput, type PolicyPort, type PolicyResult, type RefusalCode, type Requester, type RunKit, type RunSkill } from "../../agent-runtime/contract.js";
import { DANGEROUS_SCOPES } from "../../auth/scopes.js";
import { effectiveScopes } from "../../auth/permissions.js";
import { resolveAsk, type ToolName } from "./ask-names.js";
import { ACCESS_TOOL, ALWAYS_TOOLS, actorKey, isPersonalCapability, josa, plainText, provenMember, toolsOfCapability, unattended } from "./access-spec.js";
import { carryChosen, selectedTools, workModelIssue, JOB_HOOK_UNAVAILABLE, type WorkScope } from "../../agent-runtime/work-settings.js";
import { providerOf } from "../../ai-accounts/choose.js";
import { settingsReport, settingsRevision } from "../../agent-runtime/settings-report.js";
import type { Routine } from "./agent-spec.js";
import { askConfirm, authorize, decide, endRunAccess, liveGrantById } from "./access.js";
import { appMayCall, effectiveRequesters, externalMayRequest, likesMember, personMayRequest, RUN_INSTRUCTIONS_MAX } from "./agent-spec.js";
import { AgentIdentityNotReady, ensureAgentMember, agentMemberId } from "./agent-member.js";
import { ceilingOf, readOnlyTools } from "./ceiling.js";
import { selectApplications } from "./assigned-tools.js";
import { CONFIRM_ONLY, type ConfirmCard } from "./confirm-tools.js";
import { chosenTexts, ensureDefaultAgent, readDefaultAgent } from "./default-agent.js";
import { agentRecordEnabled } from "./enabled.js";
import { askerOf } from "./member-tools.js";
import { composeInstructions } from "./run-instructions.js";
import { readGuide } from "../../agent-runtime/guide-store.js";
import { defaultGuide, explainGuide, type Guide, type GuidePart, type Purpose } from "../../agent-runtime/guidance.js";
import { agentGuidance, agentSettings } from "./guidance-memory.js";
import type { LaunchPlan } from "../../agent-runtime/launch-plan.js";
import type { Settings } from "../../agent-runtime/settings.js";
import { admittedWork } from "../../agent-runtime/admission.js";
import { runAssetsOf, runSkillsOf, withoutDefaultHooks } from "./run-assets.js";
import { kitOf } from "./run-kit.js";
import { runChoiceOf, setupOf } from "./run-setup.js";
import { agentById, closeRunRow, hasPersonalUse, loadRun, saveRun, type RunRow } from "./run-store.js";
import type { MemoryScope } from "./memory-scope.js";
import { agentMemorySkillsMd } from "./session-agent.js";
import { sameDelivery } from "../../agent-runtime/work-delivery.js";
import { scheduleRevision, workBrief, workSettings, workSettingError, workTaken } from "./work-brief.js";
import type { Row } from "./service.js";

const RUNS_IN: ReadonlySet<string> = new Set(["learning", "probation", "working"]);
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;
/** 실행 토큰의 수명 상한 — 실행 코어가 더 길게 달라고 해도 여기까지다(고아 토큰이 하루를 넘기지 않게). */
const TOKEN_TTL_MAX = 12 * 3600;
const sha = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const no = (code: RefusalCode, message: string): PolicyResult => ({ ok: false, code, message });
const byKey = async (key: string): Promise<Row | null> => ((await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as Row | undefined) ?? null;
const nameOf = async (id: string | null): Promise<string> => { const m = id ? await getMember(id) : null; return m ? String((m.use_nickname && m.nickname) || m.display_name || m.id) : ""; };

/** 활성인 사람 구성원이고 이 워크스페이스에 들어올 수 있나 — 떠난 사람 · 이 워크스페이스 밖의 사람의 이름으로 온 부탁을 받지 않는다. */
async function livePerson(id: string | null): Promise<boolean> {
  if (!id) return false;
  const m = await getMember(id);
  if (!m || m.kind !== "human" || m.state !== "active") return false;
  return (await import("../../org/tenancy/gate.js")).workspaceAccessAllowed(id);
}

/** 지금도 이 워크스페이스의 관리자인가. */
const adminNow = async (id: string): Promise<boolean> => { const m = (await livePerson(id)) ? await getMember(id) : null; return !!m && effectiveScopes(m).includes("admin"); };

/** 이 에이전트에게 이 일을 맡길 수 있나 — 안 되면 요청한 사람에게 보일 까닭. 사람마다 · 앱마다 책임자가 정한 «요청할 수 있는 사람» 을 본다. */
async function mayAsk(agent: Row, r: Requester): Promise<string | null> {
  const reqs = effectiveRequesters(agent.requesters);
  const { teamsOfMember } = await import("./agent-run.js");
  const person = async (id: string): Promise<boolean> => (await livePerson(id)) && personMayRequest(reqs, id, await teamsOfMember(id), String(agent.sponsor_member));
  const NOT_YOU = "이 에이전트에게 일을 맡길 수 있는 사람이 아닙니다. 에이전트의 책임자가 요청할 수 있는 사람을 넓혀야 합니다";
  if (r.trigger === "app_call") {
    if (!appMayCall(reqs, r.appId)) return "이 앱은 이 에이전트를 부를 수 있는 앱이 아닙니다";
    return r.actor.memberId && (await person(r.actor.memberId)) ? null : NOT_YOU;
  }
  if (r.trigger === "schedule" || r.trigger === "event") {
    //  정해 둔 업무 · 연결된 앱의 신호 — 사람이 누른 것이 아니라 그 업무 · 그 경로를 만든 사람이 허락한 일이다. 만든 사람이 떠났거나 더는 맡길 수 없으면 돌지 않는다.
    //   신호에서 만든 사람은 «깨워도 된다» 고 허락했을 뿐이다. 글을 쓴 것은 봇이라 그 사람의 도구도 컴퓨터도 빌려주지 않는다(member-tools.askerOf · run-setup.isOwnWork).
    //   만든 사람이 없는 것은 그 에이전트 자신의 리듬뿐이다(라이블리 안에서 확정된 변경안으로만 생긴다).
    //   신호의 경로는 관리자만 만든다. 지금도 관리자면, 책임자가 요청할 수 있는 사람을 좁혀 둔 에이전트여도 그 경로는 산다.
    if (r.trigger === "event" && r.createdBy) return (await person(r.createdBy)) || (await adminNow(r.createdBy)) ? null : "이 경로를 만든 사람이 더는 이 에이전트에게 일을 맡길 수 없습니다. 관리자가 경로를 다시 저장하면 됩니다";
    if (r.createdBy) return (await person(r.createdBy)) ? null : "이 업무를 만든 사람이 더는 이 에이전트에게 일을 맡길 수 없습니다";
    return r.actor.system === "lively" && r.actor.kind !== "person" ? null : r.trigger === "event" ? "누가 만든 경로인지 확인되지 않았습니다. 관리자가 경로를 다시 저장하면 됩니다" : "누가 만든 업무인지 확인되지 않았습니다";
  }
  if (r.actor.kind !== "person") return "사람이 부탁한 것이 아닙니다";
  if (r.actor.standing === "member") return r.actor.memberId && (await person(r.actor.memberId)) ? null : NOT_YOU;
  if (r.actor.standing === "colleague") return externalMayRequest(reqs) ? null : "이 에이전트는 라이블리에 가입한 사람의 요청만 받습니다";
  return "우리 조직 사람인지 확인되지 않아 받지 않았습니다";
}

/** 같은 실행을 다시 물을 때 — 요청자 · 에이전트 · 대화 · 자리 · 방식이 처음과 같은가. 다르면 다른 일이다(남의 실행 번호로 다른 권한을 얻지 못하게). */
function changed(run: RunRow, i: PolicyInput, agent: Row): string | null {
  if (run.requesterKey !== actorKey(i.requester.actor)) return "요청한 사람이 처음과 다릅니다";
  if (run.conversationId !== (i.conversationId ?? null)) return "대화가 처음과 다릅니다";
  if (run.agentId !== Number(agent.id)) return "에이전트가 처음과 다릅니다";
  if (run.mode !== i.mode) return "도는 방식이 처음과 다릅니다";
  const a = run.audience, b = i.audience;
  return a.scope !== b.scope || a.placeKey !== b.placeKey || a.memberId !== b.memberId ? "대화의 자리가 처음과 다릅니다" : null;
}

export async function resolvePolicy(i: PolicyInput): Promise<PolicyResult> {
  try { return await resolve(i); }
  catch (e) {
    if (e instanceof AgentIdentityNotReady) return no("policy_unavailable", "에이전트의 신원을 준비하고 있습니다. 잠시 뒤 다시 시도해 주세요");
    logger.error({ err: String((e as Error)?.stack ?? e), run: i?.runId }, "[policy] 실행 정책을 정하지 못했다 — 돌리지 않는다");
    return no("policy_unavailable", "에이전트의 권한을 확인하지 못해 시작하지 않았습니다. 잠시 뒤 다시 시도해 주세요");
  }
}

/** 구성원이 맡겼거나 스스로 하는 일이고, 다른 조직 사람이 보지 않는 자리인가 — 구성원과 같은 기본값은 여기서만 쓴다. */
const amongMembers = (agentKey: string, requester: Requester, audience: Audience): boolean => !audience.hasExternal && askerOf(requester, agentKey) !== "outside";
/**
 * 구성원과 같은 시작 문구 · 스킬 · 훅을 싣는 실행인가(#6818). 워크스페이스의 절차와 지식 목록이 든 글이라, 그 밖의 자리에서는 넓히기 전 그대로 그 에이전트에게 배정한 것만 싣는다.
 *  기본 에이전트는 전부터 어디서나 함께 받았다 — 그대로 둔다. 도구의 선은 따로 있다(ceiling · member-tools).
 */
const likesPeople = async (agent: Row, requester: Requester, audience: Audience): Promise<boolean> =>
  amongMembers(String(agent.key), requester, audience) || (await readDefaultAgent())?.id === Number(agent.id);

interface PolicyProjection {
  plan:LaunchPlan; applied:Settings; parts:GuidePart[]; settingsRevision:string;
  asset_sources:Array<{kind:string;id:string;required:boolean;app?:string}>;
  tool_sources:Array<{name:string;source:string;reason?:string;app?:string}>;
  limitations:string[];
  excluded:Array<Omit<GuidePart,"body"> & {reason:"empty"|"duplicate"|"length"}>;
}
interface PolicyPreview { guide:Guide; projection?:PolicyProjection; condition?:import("../../agent-runtime/work-trigger.js").TriggerSpec }

/** 실제 실행에서 쓰는 정책을 평가하되 담당 생성, 개인 기억 전달, 실행 저장과 토큰 발급은 하지 않는다. */
export async function previewPolicy(i:PolicyInput,guide:Guide,condition?:PolicyPreview["condition"]) {
  const preview:PolicyPreview={guide,condition};
  const result=await resolve(i,preview);
  return {result,projection:preview.projection};
}

async function resolve(i: PolicyInput,preview?:PolicyPreview): Promise<PolicyResult> {
  if (i.workspaceId !== currentWorkspaceId()) return no("wrong_workspace", "이 워크스페이스의 요청이 아닙니다");
  if (!RUN_ID_RE.test(String(i.runId ?? ""))) return no("bad_input", "실행 번호가 올바르지 않습니다");
  if (!(await agentRecordEnabled())) return no("off", "이 워크스페이스에는 에이전트가 켜져 있지 않습니다");
  const run = preview ? null : await loadRun(i.runId);
  if (run?.closed) return no("no_such_run", "이미 끝난 실행입니다");
  let agent: Row | null;
  if (i.agentKey) agent = await byKey(i.agentKey);
  else if (run) agent = await agentById(run.agentId);
  else { const d = preview ? await readDefaultAgent() : (await ensureDefaultAgent()).agent; agent = d ? await agentById(d.id) : null; }
  if (!agent) return no("policy_denied", i.agentKey ? "부탁한 에이전트가 이 워크스페이스에 없습니다" : "이 워크스페이스의 기본 에이전트가 아직 준비되지 않았습니다");
  if (!RUNS_IN.has(String(agent.stage))) { const name = plainText(agent.name, 120); return no("policy_denied", `«${name}»${josa(name, "은", "는")} 지금 멈춰 있습니다`); }
  const diff = run ? changed(run, i, agent) : null;
  if (diff) return no("policy_denied", `${diff}. 새로 부탁해 주세요`);
  if (run && run.requester.signalId !== i.requester.signalId) return no("policy_denied", "실행을 요청한 사건이 바뀌었습니다.");
  if (i.requester.signalId && !preview?.condition && !await (await import("../../agent-runtime/event-queue.js")).validSignal(i.requester.signalId, String(agent.key))) {
    return no("not_allowed", "호출 규칙이나 업무, 앱의 권한이 바뀌었습니다.");
  }
  const refusal = await mayAsk(agent, i.requester);
  if (refusal) return no("not_allowed", refusal);
  //  «개인» 은 여기서 다시 센다 — 부르는 쪽이 개인이라 했어도 본인 확인 · 혼자 보는 자리가 아니면 받지 않는다. 거꾸로(개인으로 볼 수 있는데 공유로 부름)는 더 좁은 것이라 그대로 둔다.
  if (i.mode === "personal" && runModeOf(i.requester, i.audience) !== "personal") return no("policy_denied", "본인 확인이 끝난 1:1 대화에서만 개인 권한을 쓸 수 있습니다");

  const agentMember = preview ? await agentMemberId(Number(agent.id))
    : await ensureAgentMember({ id: Number(agent.id), key: String(agent.key), name: String(agent.name), stage: String(agent.stage) });
  if(!agentMember) return no("policy_unavailable","담당 에이전트의 신원이 아직 준비되지 않았습니다.");
  const me = provenMember(i.requester.actor);
  const personal = i.mode === "personal" && me !== null && (await livePerson(me)) && (await hasPersonalUse(Number(agent.id), me));
  const identity = personal ? { kind: "member" as const, memberId: me! } : { kind: "agent" as const, memberId: agentMember };
  const requesterKey = actorKey(i.requester.actor);
  const requesterMember = me !== null && (await livePerson(me)) ? me : null;
  const facts = { runId: i.runId, conversationId: i.conversationId ?? null, agentId: Number(agent.id), requesterKey, identity, requesterMember, requester: i.requester, audience: i.audience };
  const [{ tools, confirm, borrows, applications, productGrants }, sponsorName, requesterName] = await Promise.all([ceilingOf(agent, facts), nameOf(String(agent.sponsor_member)), nameOf(i.requester.actor.memberId)]);
  const key = String(agent.key), likePeople = await likesPeople(agent, i.requester, i.audience);
  const duty = i.dutyId ? ((agent.routines ?? []) as Routine[]).find(r => r.key === i.dutyId) : null;
  if (i.dutyId && (!duty || (!duty.enabled && i.requester.trigger !== "manual"))) {
    return no("not_allowed", "맡았던 업무가 중지되었거나 보관되었습니다.");
  }
  const condition=preview?.condition ?? (i.requester.signalId
    ? await (await import("../../agent-runtime/event-queue.js")).signalRule(i.requester.signalId,key,i.dutyId ?? null) : undefined);
  //  맡긴 사람이 지금도 활성인지 · 맡길 수 있는지는 위(mayAsk)에서 봤다.
  const work = await workSettings(agent, duty, condition, i.requester, i.audience, identity.kind, borrows || !!run?.privateOwner,i.eventId).catch(workSettingError);
  if ("ok" in work) return work;
  if (i.delivery && (!work.delivery || !sameDelivery(work.delivery,i.delivery))) {
    return no("policy_denied","접수 뒤 업무 대화나 결과 수신자가 바뀌었습니다. 다시 요청해 주세요.");
  }
  const liv = i.requester.personalLiv;
  if (liv) {
    // 연결을 끊거나 계정을 바꾼 사이에 대기 중이던 일은 실행하지 않는다.
    if (i.audience.scope !== "person" || i.audience.memberId !== liv.member ||
        !i.audience.hasExternal || i.audience.placeKey !== "slack:channel:" + liv.channel ||
        i.dutyId || !(await livePerson(liv.member)) ||
        !(await itemsPool.query(
          `SELECT 1 FROM org_runtime_config WHERE id=1 AND personal_liv_member=$1
           AND personal_liv_channel=$2 AND personal_liv_provider=$3
           AND personal_liv_scope_id IS NOT DISTINCT FROM $4::uuid`,
          [liv.member, liv.channel, liv.provider === "openai" ? "chatgpt" : "claude", liv.scopeId ?? null])).rowCount)
      return no("policy_denied", "개인용 리브 연결을 다시 확인해 주세요.");
  }
  const modelIssue = workModelIssue(work);
  if (modelIssue) return no("policy_denied", modelIssue);
  const { setup, scope } = work;
  if (i.dutyRevision !== undefined) {
    if (!i.dutyRevision || i.dutyRevision !== await scheduleRevision(agent, duty, i, setup, adminNow)) {
      return no("not_allowed", "접수한 뒤 업무나 요청자가 바뀌었습니다. 새로 요청해 주세요.");
    }
  }
  const fixed=setup.model ? (providerOf(setup.model)==="openai" ? "codex" : "claude") : null;
  if (fixed && i.boundHarness && fixed!==i.boundHarness) return no("policy_denied","지정한 모델과 배정된 계정의 실행 도구가 다릅니다.");
  const requestedHarness=liv ? (liv.provider === "openai" ? "codex" : "claude") : fixed ?? i.boundHarness ?? null;
  if (requestedHarness==="codex" && !setup.builtin && !liv) return no("policy_denied","내장 도구를 사용할 수 없는 업무는 코덱스로 실행할 수 없습니다.");
  const can=requestedHarness ? {harness:requestedHarness,hooks:requestedHarness!=="codex"} : undefined;
  const carried=await kitAssets({key,member:personal ? me : null,computer:setup.builtin,likePeople,scope},can)
    .catch((error:unknown)=>{ if (error instanceof KitRefusal) return error; throw error; });
  if (carried instanceof KitRefusal) return no("policy_denied",carried.message);
  const {assets}=carried;
  const { runOpenings } = await import("../../org/delivery/publish.js");
  const [guide, authored, style] = await Promise.all([
    amongMembers(key, i.requester, i.audience) ? preview?.guide ?? readGuide() : defaultGuide(true),
    runOpenings(assets.filter((a) => a.kind === "opening"), identity.memberId, likePeople),
    agentGuidance(agent),
  ]);
  const guided={...agent,instructions_md:style};
  const role=String(agent.charter_md ?? "");
  const likeMember=likesMember(agent) && amongMembers(key,i.requester,i.audience);
  if (!liv) {
    if (productGrants) scope.productGrants=productGrants;
    selectApplications(applications,scope,tools);
  }
  const selected = liv ? [] : selectedTools(tools, scope, ALWAYS_TOOLS);
  const allowedTools = (scope.readOnly ? await readOnlyTools(selected,scope) : selected).sort();
  const decision = admittedWork({
    i, workspaceId: currentWorkspaceId(), key, agentMember, identity, guide, setup,
    tools: allowedTools, revision: guide.revision, previous: run ?? undefined,
    overrides: {
      ...work.layers,
      product:{...work.layers.product,contextBudget:RUN_INSTRUCTIONS_MAX},
      agent:{
        ...work.layers.agent,...(requestedHarness ? {harness:requestedHarness} : {}),...agentSettings(agent,role,style),memberDefaults:likeMember,
        requesters:effectiveRequesters(agent.requesters)
          .map(r=>[r.kind,r.id].filter(Boolean).join(":")),
        guidance:authored.map(a=>a.id).filter(id=>!!id && id.length<=512),
      },
      ...(duty ? {duty:{...work.layers.duty,owner:key}} : {}),
      ...(i.mode==="personal" ? {session:{consent:personal}} : {}),
    },
  });
  if (!decision.ok) return no("policy_denied", decision.code === "new_session"
    ? "실행 신원이나 대화의 공개 범위가 바뀌었습니다. 새 대화에서 부탁해 주세요."
    : "이 요청에 적용할 실행 설정을 확인하지 못했습니다.");
  const { plan } = decision;
  const v = plan.settings.values;
  const details = [
    ...(Array.isArray(v.goals) ? v.goals : []), v.completion, v.response,
  ].filter((x): x is string => typeof x === "string" && !!x.trim()).join("\n");
  const opening = explainGuide(guide, v.purpose as Purpose,
    details ? [...authored, { id: "업무 완료 기준과 답변 방식", body: details }] : authored,[role,style ?? ""]);
  const openings=opening.parts, skipped=new Set<GuidePart>();
  const list = v.tools as string[];
  const privateWork = i.mode==="autonomous" && identity.kind==="agent" && !i.requester.appId && !i.requester.outside &&
    i.requester.trigger!=="message" && i.requester.trigger!=="app_call" &&
    i.audience.scope==="group" && !i.audience.hasExternal && i.audience.placeKey==="lively:work:"+key;
  const opinions = !preview && privateWork && list.includes("agent_memory_feedback")
    ? await (await import("./memory-review.js")).unansweredFeedback(Number(agent.id), identity.memberId) : 0;
  // 고정한 기억은 본인의 독립 업무와, 본인 확인이 끝난 사람과의 1:1 대화에만 싣는다. 기억을 읽는 도구의 범위(memory-scope.runMemoryScope)와 같다.
  const memory = (member:string,own:string):MemoryScope => ({id:Number(agent!.id),key,member,personal:own,run:null,requester:own || null,review:false});
  const pinnedFor = preview ? null : privateWork ? memory(identity.memberId,"")
    : personal && !i.requester.appId && !i.requester.outside && (!run || sameAudience(run.output,i.audience)) && (run?.privateOwner ?? me)===me
      ? memory(me!,me!) : null;
  const memoryHint = (privateWork || personal) && list.includes("knowledge_search")
    ? list.includes("knowledge_save") ? "write" : "read" : undefined;
  const say = (extra: string, texts = openings): string => composeInstructions({
    agent: { key, name: String(agent!.name), stage: String(agent!.stage), charter_md: agent!.charter_md ?? null, instructions_md: style },
    sponsorName: sponsorName || String(agent!.sponsor_member), mode: i.mode, identity: identity.kind, requester: i.requester, requesterName: requesterName || i.requester.actor.displayName || "",
    audience: i.audience, openings:texts, chosen:chosenTexts(guided), extra, confirms: !confirm.size ? null : unattended(i.requester) ? "sponsor" : "me",
    likeMember,opinions,memory:memoryHint==="write",computer: setup.builtin ? setup.home : null, excluded:part=>skipped.add(part as GuidePart),
  });
  const room = RUN_INSTRUCTIONS_MAX - say("", []).length - 2;   // 시작 문구는 제 자리를 따로 쓴다
  // 자동 배정은 아직 계정이 정해지지 않았다. 어느 쪽에서든 열 수 있는 스킬만 미리 안내한다.
  const announced = requestedHarness ? assets : assets.filter(a => a.source && "asset" in a.source && a.source.asset.harness === "all");
  const extra = room > 400 ? await agentMemorySkillsMd(key, identity.memberId, { budget:room, where:"run",
    pinned:pinnedFor && {scope:pinnedFor,known:[role,style].filter(Boolean).join("\n")},
    memoryHint,
    installed:new Set((await runSkillsOf(key,null,setup.builtin,announced)).map(s=>s.id)) }) : "";
  const instructions = say(extra);
  // 정책 판에는 배정된 자산을 모두 남긴다. 적용 목록과 실제 파일은 실행 환경에서 허용한 것만 쓴다.
  const pub = carried.assigned.map(({ kind, id, version }) => ({ kind, id, version }));
  const version = sha({ agent: agent.id, identity, instructions, tools: list, assets: pub, mode: i.mode, setup,
    source: plan.source, duty: plan.dutyId, guide: plan.revision, scope, requestedHarness }).slice(0, 24);
  // 배정한 자산 중 하네스에 보낼 수 있는 것은 작업을 준비할 때 구간마다 확정한다.
  const ids=(kind:string)=>assets.filter(a=>!a.notCarried && a.kind===kind).map(a=>a.id);
  const applied:Settings={tools:list,apps:scope.assigned?.map(a=>a.id) ?? [],skills:ids("skill"),
    subagents:setup.builtin ? ids("subagent") : [],commands:setup.builtin ? ids("command") : [],
    hooks:setup.builtin ? ids("hook") : [],guidance:openings.filter(p=>!skipped.has(p)).map(p=>p.id),
    readOnly:!!scope.readOnly,approval:confirm.size ? "prompt" : "automatic",
    ...(work.delivery ? {groupBy:work.delivery.groupBy,resultTarget:work.delivery.resultTarget} : {resultTarget:"source"}),
    ...(requestedHarness ? {harness:requestedHarness} : {}),...await clockOf(v)};
  if(preview) {
    const excluded:PolicyProjection["excluded"]=[...opening.excluded];
    for(const {id,version,source} of skipped) excluded.push({id,version,source,reason:"length"});
    const {productAssetOwner,productToolOwner}=await import("../../apps/provider.js");
    const limitations=[...carried.limitations];
    if (!requestedHarness) limitations.push("배정할 계정을 확인한 뒤 전용 스킬과 훅을 확정합니다.");
    const appForTool=(name:string)=>applications.find(a=>scope.assigned?.some(s=>s.id===a.id) && a.tools.some(t=>t.name===name))?.id;
    // 이력의 settingsRevision과 같은 업무 설정만 비교한다. 발급 전 대화 번호와 요청 원문은 판에 넣지 않는다.
    preview.projection={plan,applied,settingsRevision:settingsRevision(work.effective),parts:openings.filter(p=>!skipped.has(p)),excluded,limitations,
      tool_sources:list.map(name=>({name,app:appForTool(name) ?? productToolOwner(name) ?? undefined,
        source:appForTool(name) ? "app" : identity.kind==="member" ? "member" : "role",
        ...(ALWAYS_TOOLS.includes(name) ? {reason:"실행과 승인을 위해 필요한 도구입니다."} : {})})),
      asset_sources:assets.filter(a=>!a.notCarried && a.kind!=="opening").map(a=>({
        kind:a.kind,id:a.id,required:!!a.must,app:productAssetOwner(a.kind,a.id) ?? undefined})),
    };
  }
  const settings = {
    ...settingsReport(plan,work.effective,{apps:scope.assigned?.length ?? 0,tools:list.length},applied),
    ...(!requestedHarness ? {pendingHarness:true} : {}),
    ...(work.requestedTimeout ? { requestedTimeout: work.requestedTimeout } : {}),
  };
  const saved = preview ? {output:i.audience} : await saveRun({ ...facts, execution:scope, settings, mode: i.mode, requester: i.requester, audience: i.audience, version });
  if (!saved) return no("no_such_run", "실행이 끝났거나 실행 범위가 바뀌었습니다. 새로 부탁해 주세요.");
  return { ok: true, policy: {
    agent: { key, name: String(agent.name), memberId: agentMember, sponsor: String(agent.sponsor_member) },
    identity, version, instructions, assets: pub, tools: list, output: saved.output, setup, kitHarness:requestedHarness,
  } };
}

/**
 * 그 실행만 쓰는 토큰 — 정책이 정한 신원과 지금의 도구 상한으로 굽는다. grantId 를 주면 그 허용을 빌려준 본인의 신원으로, 그 허용이 여는 도구만 된다(격리해서 돌릴 단계).
 *  상한은 구울 때 한 번 싣고, 부를 때마다 실행과 허용을 다시 본다(run-gate). 끝난 실행 · 거둔 허용으로는 굽지 않는다.
 */
export async function mintRunToken(i: Parameters<PolicyPort["mintRunToken"]>[0]): ReturnType<PolicyPort["mintRunToken"]> {
  const run = await loadRun(i.runId);
  const agent = run && !run.closed ? await agentById(run.agentId) : null;
  if (!run || !agent || !RUNS_IN.has(String(agent.stage))) throw new Error("열린 실행이 아니라 토큰을 굽지 않습니다");
  let member = run.identity.memberId, ceiling: string[];
  if (i.grantId !== undefined) {
    const g = await liveGrantById(i.grantId, run);
    if (!g?.lender || (g.kind !== "data" && g.kind !== "personal")) throw new Error("살아 있는 허용이 아니라 토큰을 굽지 않습니다");
    member = g.lender; ceiling = selectedTools(toolsOfCapability(g.capability),run.execution ?? {},ALWAYS_TOOLS);
  } else {
    if (run.identity.kind === "member" && !(await hasPersonalUse(run.agentId, member))) throw new Error("본인이 개인 권한 사용을 거둬 토큰을 굽지 않습니다");
    ceiling = selectedTools((await ceilingOf(agent, run)).tools, run.execution ?? {}, ALWAYS_TOOLS);
  }
  if (run.execution?.readOnly) ceiling = await readOnlyTools(ceiling,run.execution);
  const m = await getMember(member);
  if (!m || m.state !== "active") throw new Error("실행의 신원이 활성이 아니라 토큰을 굽지 않습니다");
  const ttl = Math.min(TOKEN_TTL_MAX, Math.max(60, Math.floor(Number(i.ttlSec) || 0)));
  const { mintToken } = await import("../../org/store/tokens.js");
  const t = await mintToken({
    //  권한은 그 신원의 지금 권한을 따른다 — 관리자가 줄이면 곧바로 듣는다. 관리 · 실행 환경 권한은 누구의 신원이어도 실리지 않는다(tokens.verifyDbToken 이 한 번 더 뺀다).
    userId: member, memberId: member, scopes: effectiveScopes(m).filter((s) => !DANGEROUS_SCOPES.has(s as never)), followMemberScopes: true, toolCeiling: ceiling, expiresInSec: ttl,
    label: `agent-run:${run.runId}`, runRef: { ws: currentWorkspaceId(), run: run.runId, ...(i.execution ? { execution: i.execution } : {}), ...(i.grantId !== undefined ? { grant: i.grantId } : {}) },
  }, "agent-run", "agent-policy");
  return { token: t.token, tokenHash: t.tokenHash, toolCount: new Set(ceiling).size };
}

/** 실행이 끝났다 — 먼저 닫고(그 순간부터 도구가 막힌다) 허용 · 기다리던 요청 · 토큰을 거둔다. 여러 번 불러도 같다. */
export async function closeRun(runId: string, why: string): Promise<void> {
  await closeRunRow(runId, why);
  await endRunAccess(runId);
  await (await import("../../org/store/tokens.js")).revokeRunTokens({ ws: currentWorkspaceId(), run: runId });
}

type AskListener = (runId: string, ask: ApprovalAsk) => Promise<void>;
let askListener: AskListener | null = null;
export function onApprovalRequested(fn: AskListener): void { askListener = fn; }

/**
 * 도는 에이전트가 도구(access_request)로 권한을 청했다 — 실행 코어에 알려 그 실행을 대기로 돌리게 한다. 요청자 · 자리는 실행에 적힌 것이다(에이전트가 적지 못한다).
 *  답을 본인만 보게 할지(show_to 'requester')는 에이전트가 고를 수 있다 — 더 좁은 쪽이다.
 */
/** 무엇을 청하는지 정해지지 않았다 — 아무에게도 묻지 않았고, 맞는 이름으로 다시 청하면 된다. */
export interface AskAgain { effect: "ask_again"; message: string; tools: ToolName[] }
export async function requestAccess(runId: string, i: { capability: string; resource?: string; reason: string; showTo?: "here" | "requester" }): Promise<Awaited<ReturnType<typeof authorize>> | AskAgain> {
  const run = await loadRun(runId);
  if (!run || run.closed) return { effect: "deny", code: "no_such_run", message: "이미 끝난 실행입니다" };
  const { onlyMember } = await import("./access-spec.js");
  const audience = i.showTo === "requester" && run.requesterMember ? onlyMember(run.requesterMember) : run.audience;
  const agent = await agentById(run.agentId);
  if (!agent) return { effect: "deny", code: "agent_stopped", message: "이 에이전트는 지금 멈춰 있습니다" };
  const [{ agentToolChoices }, { toolCandidates }, { forbidden, tools, resourceOnly }] = await Promise.all([import("./agent-tools.js"), import("../../mcp/mcp-surface.js"), ceilingOf(agent, run)]);
  //  이미 가진 것 — 이름이 어느 목록에 있든(바깥 앱의 도구 포함) 그대로 쓰라고 답한다.
  const held = i.capability.trim().replace(/^mcp__[a-z0-9-]+__/i, "");
  if (tools.has(held) && !resourceOnly.has(held) && !(i.resource ?? "").trim()) return { effect: "allow" };
  //  정해 둔 업무 · 신호는 앞에 사람이 없다 — 허락을 기다리며 서 있으면 다음 차례까지 막는다. 가진 권한으로 하고, 모자란 것은 책임자에게 남긴다.
  if (run.mode === "autonomous") return { effect: "deny", code: "unattended", message: "사람이 지켜보고 있지 않은 업무라 지금은 허락을 받을 수 없습니다. 가진 권한으로 할 수 있는 만큼 하고, 필요한 권한은 question_raise 로 책임자에게 남깁니다" };
  const real = new Map(toolCandidates().map((t) => [t.name, t])), line = (s: unknown): string => String(s ?? "").split("\n")[0].slice(0, 160);
  //  손발로 가질 수 있는 도구와, 부탁한 사람이 연결한 앱을 읽는 도구(그 사람이 허락해야 한다 — 빌려줄 수 없는 사람에게는 보이지 않는다). 금지된 것은 뺀다.
  const personal = run.requesterMember ? await (await import("../../mcp/dynamic-tools.js")).directProxyTools() : [];
  const can = [...(await agentToolChoices()).map((t) => ({ name: t.name, title: t.title, about: t.description, reads: real.get(t.name)?.mutates === false })),
    ...personal.filter((t) => t.level === "L0" && isPersonalCapability(t.name)).map((t) => ({ name: t.name, title: t.title || t.name, about: line(t.description), reads: true })),
    //  지우기 · 누가 보는지 바꾸기 — 하려는 일을 말로 적어도 맞는 이름을 찾게. 할 수 있는 자리인지는 authorize 가 답한다.
    ...toolCandidates().filter((t) => CONFIRM_ONLY.has(t.name)).map((t) => ({ name: t.name, title: t.title, about: line(t.description), reads: false })),
  ].filter((t) => !forbidden.has(t.name));
  const fit = resolveAsk(i.capability, i.resource ?? "", can, (t) => real.has(t));
  if (!fit.ok) return { effect: "ask_again", message: fit.message, tools: fit.tools };
  const input: AuthorizeInput = { runId, actorRef: run.requester.actor, capability: fit.capability, resource: fit.resource, audience, reason: i.reason };
  const out = await authorize(input);
  if (out.effect === "approval_required") {
    const { effect: _e, ...ask } = out;
    if (askListener) await askListener(runId, ask);
    else logger.warn({ run: runId, approval: ask.approvalId }, "[policy] 권한 요청을 받을 실행 코어가 꽂혀 있지 않다 — 「승인 요청」 화면에서만 정할 수 있다");
  }
  return out;
}

export { ACCESS_TOOL };
/** 도는 에이전트가 확인받을 일을 불렀다(run-gate) — 본인에게 물을 카드를 적고 실행 코어에 알려 그 실행을 대기로 돌린다. */
export async function requestConfirm(run: RunRow, me: string, tool: string, key: string, card: ConfirmCard): Promise<Awaited<ReturnType<typeof authorize>>> {
  const out = await askConfirm(run, me, tool, key, card);
  if (out.effect === "approval_required") {
    const { effect: _e, ...ask } = out;
    if (askListener) await askListener(run.runId, ask);
    else logger.warn({ run: run.runId, approval: ask.approvalId }, "[policy] 확인을 받을 실행 코어가 꽂혀 있지 않다 — 「승인 요청」 화면에서만 정할 수 있다");
  }
  return out;
}

/** 깔 것을 물은 실행 — 토큰처럼 열린 실행에만 준다. computer 는 구간을 띄울 때의 정책(resolve)과 같은 판정이다. */
async function kitRun(runId: string): Promise<{ key: string; member: string | null; computer: boolean; likePeople: boolean; scope: WorkScope }> {
  const run = await loadRun(runId), agent = run && !run.closed ? await agentById(run.agentId) : null;
  if (!run || !agent) throw new Error("열린 실행이 아니라 스킬 · 훅을 싣지 않습니다");
  const key = String(agent.key), { builtin } = setupOf({ agentKey: key, requester: run.requester, audience: run.audience, byMember: typeof askerOf(run.requester, key) === "object", identity: run.identity.kind, holdsPrivate: false, choice: runChoiceOf(null) });
  const computer = builtin && !run.execution?.readOnly;
  if (!computer && run.execution?.hooks?.length) throw new Error("이 업무의 실행 환경에서는 지정한 훅을 실행할 수 없습니다.");
  return { key, member: run.identity.kind === "member" ? run.identity.memberId : null, computer, scope: run.execution ?? {}, likePeople: await likesPeople(agent, run.requester, run.audience) };
}
class KitRefusal extends Error {}

/** 계정 배정·미리보기와 실제 파일 준비에서 같은 자료와 짝훅을 확인한다.
 * 하네스를 모르는 첫 판정은 직접 고른 훅의 배정까지만 확인한다. */
async function kitAssets({key,member,likePeople,scope,computer}:Awaited<ReturnType<typeof kitRun>>,can?:KitAbility) {
  const all=carryChosen(await runAssetsOf(key,member,likePeople,can?.harness),scope);
  const codex=can?.harness==="codex";
  if (scope.hooks?.length) {
    const granted=new Set(all.filter(a=>a.kind==="hook").map(a=>a.id));
    if (!computer || scope.hooks.some(id=>!granted.has(id))) {
      throw new KitRefusal("업무에 지정한 훅을 사용할 수 없습니다. 훅의 배정을 확인해 주세요.");
    }
  }
  const mandatory=all.some(a=>a.kind==="hook" && a.must);
  if (mandatory && codex) throw new KitRefusal(JOB_HOOK_UNAVAILABLE);
  if (mandatory && !computer && scope.dutyId) {
    throw new KitRefusal("이 업무는 필수 훅을 실행할 수 있는 환경에서만 시작할 수 있습니다.");
  }
  const chosen=codex || can?.hooks===false ? withoutDefaultHooks(all) : {assets:all,left:[]};
  const assets=chosen.assets.filter(a=>computer
    ? !codex || (a.kind!=="subagent" && a.kind!=="command")
    : a.kind==="opening" || (a.kind==="skill" && !a.pairedHook));
  // 하네스가 정해지면 잘못된 파일 이름·실행 조건 등으로 필수 훅을 쓸 수 없는 경우도 시작 전에 막는다.
  let prepared:RunKit|undefined;
  if (computer && can?.harness) {
    try { prepared=kitOf(assets); } catch { throw new KitRefusal("필수 훅을 적용할 수 없어 업무를 시작하지 않았습니다. 훅의 설정과 실행할 AI 도구를 확인해 주세요."); }
  }
  const limitations:string[]=[];
  const omitted=all.filter(a=>a.kind!=="opening" && (a.notCarried || !assets.includes(a)));
  if (omitted.some(a=>a.kind==="hook")) limitations.push("이 실행 도구와 업무에서 설정할 수 없는 기본 훅은 적용하지 않습니다.");
  if (omitted.some(a=>a.kind==="skill" && a.pairedHook)) limitations.push("함께 실행할 훅이 없는 스킬은 제외합니다.");
  if (omitted.some(a=>a.kind==="subagent" || a.kind==="command")) limitations.push("지금 실행 도구에서 읽을 수 없는 명령과 하위 에이전트는 제외합니다.");
  return {assigned:all,assets,left:chosen.left,limitations,prepared};
}
/** 그 실행의 신원에 배정된 스킬. */
export async function runSkills(runId: string, can?: KitAbility): Promise<RunSkill[]> { const run = await kitRun(runId); return runSkillsOf(run.key, run.member, run.computer, (await kitAssets(run, can)).assets); }
/** 컴퓨터를 쓰는 실행에 더 까는 서브에이전트 · 커맨드 · 훅. */
export async function runKit(runId: string, can?: KitAbility, options?: { includeSkills:true }): Promise<RunKit & { skills?:RunSkill[] }> {
  const run = await kitRun(runId);
  if (!run.computer) return { files: [], hooks: null };
  const { assets, left, prepared } = await kitAssets(run, can);
  const kit = prepared ?? kitOf(assets);
  const skills = options?.includeSkills ? await runSkillsOf(run.key, run.member, run.computer, assets) : undefined;
  return { ...kit, ...(skills ? { skills } : {}), ...(left.length ? { left } : {}) };
}

/** 지금 답을 볼 수 있는 범위 — 도구가 개인 자료를 읽는 순간 좁아진 값(run-gate usedLent)을 그대로 읽는다. 기억해 두지 않는다. */
export async function outputNow(runId: string): Promise<Audience | null> {
  const run = await loadRun(runId);
  return run && !run.closed ? run.output : null;
}

async function peers(requester: Requester) {
  const member = requester.actor.memberId;
  if (requester.trigger !== "message" || requester.actor.kind !== "person" || requester.actor.standing !== "member" || !member || !await livePerson(member)) return [];
  const { teamsOfMember } = await import("./agent-run.js");
  const teams = await teamsOfMember(member);
  const { rows } = await itemsPool.query("SELECT key, name, requesters, sponsor_member FROM agent WHERE stage = ANY($1::text[]) ORDER BY key", [[...RUNS_IN]]);
  return rows.filter(a => personMayRequest(effectiveRequesters(a.requesters), member, teams, a.sponsor_member))
    .map(a => ({ key: String(a.key), name: plainText(a.name, 100) }));
}

export const agentPolicyPort: PolicyPort = { peers, resolvePolicy, outputNow, authorize, decide, mintRunToken, runSkills, runKit, workBrief: i => workBrief(i, adminNow), workTaken, closeRun, onApprovalRequested };
