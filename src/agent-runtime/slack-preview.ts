// 슬랙에서 본인이 요청한 대화의 자리만 빌려 새 DM·멘션을 검사한다.
// 채널·보낸 사람·연결·받는 범위는 입력으로 받지 않는다. 진행 중인 질문과 응답 정보도 돌려주지 않는다.
import { randomUUID } from "node:crypto";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { dataStores } from "../db/data-stores.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { decidePost, isStopText } from "../messenger/decide.js";
import { factsOf } from "../messenger/store.js";
import { codeIn } from "../messenger/link.js";
import { fromSlackText, mentionedIds } from "../messenger/slack/text.js";
import { READ_THREAD } from "../messenger/texts.js";
import { parseConversationKey, placeKeyOf } from "../messenger/keys.js";
import { assignSlack } from "../messenger/slack/assignment.js";
import { conversationOn, slackConversationRoute } from "../messenger/slack/receive.js";
import { agentRoutesOf } from "../org/bridge/agent.js";
import { routeHoldNow } from "../org/bridge/route-use.js";
import { memberByIdentity, memberGate } from "../org/bridge/core.js";
import { isSlackTransport } from "../org/bridge/plan.js";
import { SLACK_CHANNEL_RE } from "../org/bridge/slack/plan.js";
import { getBridge } from "../org/bridge/store.js";
import { previewPolicy } from "../v6/record/policy.js";
import { accountLimitation, previewAccount } from "./account-preview.js";
import { runModeOf, sameAudience, type Audience, type Requester } from "./contract.js";
import { joinGuide, type Guide } from "./guidance.js";
import { unavailable } from "./launch-preview.js";
import { inId, MAX_OPEN_PER_CONVERSATION, outId } from "./plan.js";
import { currentWorkspaceId } from "./ports.js";
import { followupStartsRun, overAsked } from "./runtime.js";
import { evaluateSettings } from "./settings-evaluation.js";

interface Origin {
  conversation_id: string; installation_id: string; conversation_key: string; agent_key: string | null;
  channel: string; thread: string; source_ts: string; sender: string;
  scope: Audience["scope"]; outside: boolean; audience: Audience;
  mode: "personal" | "shared"; pending: string[];
}

async function slackOrigin(user: LivelyUser, runId: string) {
  const id = inId("r", runId);
  if (!id) return null;
  const { rows } = await dataStores.agents(itemsPool).query<Origin>(`
    SELECT c.id AS conversation_id, c.installation_id, c.conversation_key, c.agent_key, r.audience, r.mode,
           m.channel, m.thread, m.source_ts, m.scope, m.outside, m.requester AS sender,
           ARRAY(SELECT active.id::text FROM org_agent_run active WHERE active.tenant_id=c.tenant_id
              AND active.conversation_id=c.id AND active.ended_at IS NULL) AS pending
      FROM org_agent_run r
      JOIN org_agent_conversation c ON c.id=r.conversation_id AND c.tenant_id=r.tenant_id
      JOIN org_messenger_run m ON m.tenant_id=c.tenant_id AND m.installation_id=c.installation_id
           AND m.conversation_key=c.conversation_key AND m.run_id=$2
     WHERE r.tenant_id=${TENANT_DEFAULT_EXPR} AND r.id=$1 AND r.requester_member=$3 AND c.system='slack'
       AND r.audience=c.audience AND r.requester->>'createdBy' IS NULL AND r.requester->>'appId' IS NULL
       AND r.mode IN ('personal','shared') AND r.work IS NULL AND r.requester->>'trigger'='message'
       AND r.requester#>>'{actor,system}'='slack' AND r.requester#>>'{actor,memberId}'=$3
       AND r.requester#>>'{actor,externalId}'=m.requester AND r.requester_key='slack:'||m.requester
       AND r.requester#>>'{actor,kind}'='person' AND r.requester#>>'{actor,standing}'='member'
       AND r.requester#>>'{actor,assurance}'='proven' AND m.scope IN ('person','group','channel')`,
    [id, runId, user.userId]);
  const row = rows[0];
  if (rows.length !== 1 || !row?.sender || !row.source_ts || !row.thread) return null;
  const place = parseConversationKey(row.conversation_key);
  const dm = row.scope === "person";
  if (place?.system !== "slack" || !SLACK_CHANNEL_RE.test(row.channel) || place.channel !== row.channel || dm !== (place.scope === "dm")
      || dm !== row.channel.startsWith("D") || (dm ? row.outside : place.root !== row.thread)
      || !sameAudience(row.audience, {
        scope: row.scope, placeKey: placeKeyOf("slack", row.scope, row.channel),
        memberId: dm ? user.userId : null, hasExternal: row.outside,
      })) return null;
  const bridge = await getBridge(row.installation_id);
  if (!bridge?.enabled || !isSlackTransport(bridge.transport) || !bridge.bot_token_ref || !conversationOn(bridge)
      || (bridge.places.length && !bridge.places.includes(row.channel))) return null;
  if (bridge.transport === "slack_socket" ? !bridge.app_token_ref
    : bridge.slack_app?.mode !== "relay" && !bridge.slack_app?.signing_secret_ref) return null;
  // 이메일·로그인 메타데이터만으로 대리 요청을 허용하지 않는다. 슬랙에 인증 확인을 요청하지도 않는다.
  if (await memberByIdentity("slack", row.sender) !== user.userId || await memberGate(user.userId)) return null;
  const requester: Requester = {
    actor: { system: "slack", externalId: row.sender, memberId: user.userId, kind: "person", standing: "member", assurance: "proven" },
    trigger: "message", appId: null, createdBy: null,
  };
  if (runModeOf(requester, row.audience) !== row.mode) return null;
  return { row, bridge, dm, requester };
}

export async function previewSlack(user: LivelyUser, guide: Guide, runId: string, prompt?: string) {
  const origin = await slackOrigin(user, runId);
  if (!origin) return unavailable("본인이 요청한 슬랙 실행과 현재 연결, 대화의 공개 범위를 확인할 수 없습니다.");
  const { row, bridge, dm, requester } = origin;
  // 실제 수신처럼 원문으로 호출 규칙과 담당을 찾고, 봇 멘션을 뗀 글로 중단·빈 글을 판정한다.
  // 본인 확인을 마친 사람은 «계정 연결»도 일반 요청으로 보낸다. 연결 번호는 돌려주지 않는다.
  const raw = prompt ?? "";
  const id = bridge.slack_app?.bot_user_id ?? bridge.status.slack?.bot_user_id;
  const botUserId = id && /^[UWB][A-Z0-9]{1,30}$/.test(id) ? id : null;
  if (!botUserId && mentionedIds(raw).length) return unavailable("이 연결에서 봇을 확인할 수 없습니다. 멘션을 뺀 문장으로 확인해 주세요.");
  const readable = (value: string) => fromSlackText(value, { botUserId, names: new Map() });
  const body = readable(raw);
  if (isStopText(body) || codeIn(body)) {
    return unavailable("중단 요청이나 계정 연결 번호는 시험할 수 없습니다. 새로 맡길 일을 적어 주세요.");
  }
  const facts = await factsOf({ install: bridge.id, key: row.conversation_key });
  // 슬랙의 글마다 실행 쪽과 메신저 쪽에서 따로 끝을 기록한다. 한쪽만 끝났으면 이전 요청을 잘못 잇지 않는다.
  const pending = new Set(row.pending.map(id => outId("r", id)));
  if (pending.size !== facts.open.length || facts.open.some(run => !pending.has(run.runId))) {
    return unavailable("슬랙 대화와 실행의 진행 상태가 아직 일치하지 않습니다. 잠시 뒤 다시 확인해 주세요.");
  }
  // 채널에서 진행 중인 맨 첫 글을 다시 부를 때는 그 글의 스레드로 이어진다. 새 DM 글은 별개다.
  const reply = row.source_ts !== row.thread || !dm && facts.open.some(run => run.threadTs === row.thread);
  const root = reply ? row.thread : null;

  const route = slackConversationRoute(await agentRoutesOf(bridge.id, true), {
    on: dm ? "dm" : "mention", channel: row.channel, ts: row.source_ts, thread_ts: row.thread,
    in_thread: reply, top_level: !reply, from_bot: false, sender: row.sender, text: raw,
  }, true);
  if (route?.retired) return unavailable("이 대화를 맡았던 에이전트의 호출이 중단됐습니다.");
  if (route?.routine) return unavailable("이 호출은 담당 업무를 시작합니다. 해당 업무의 실행 설정에서 확인해 주세요.");
  // 실제 수신처럼 선택·승인·추가 지시를 먼저 판정한다. 물음과 답의 원문, 단추, 식별자는 반환하지 않는다.
  if (prompt === undefined && facts.prompts.some(p => !p.away && p.answerers.includes(row.sender)
      && (root === null || p.threadTs === root))) {
    return unavailable("답변을 기다리는 질문이 있습니다. 새 요청인지 확인할 문장을 입력해 주세요.");
  }
  const action = decidePost({
    kind: "post", sender: { externalId: row.sender }, called: true, forOthers: false, text: body, attachments: [],
    place: { channel: row.channel, ts: row.source_ts, root, scope: row.scope, external: row.outside },
  }, facts, bridge.conversation, Date.now());
  if (action.do === "reply") return unavailable("이 질문에는 슬랙의 단추를 눌러 답변해 주세요.");
  if (action.do !== "message" && action.do !== "followup") return unavailable("기존 질문에 대한 답변이나 승인으로 처리되는 글입니다. 슬랙에서 확인해 주세요.");
  if (prompt !== undefined && !body && !reply) return unavailable("봇을 부르는 표시 뒤에 맡길 일을 적어 주세요.");
  // 실행 중인 글에는 이전 담당을 자동으로 붙이지 않는다. 내부 대화에서 직접 지정한 담당만 해석한다.
  const choice = route || row.outside ? null : await assignSlack(botUserId, raw, reply && action.do === "message" ? {
    install: bridge.id, key: row.conversation_key, thread: row.thread, sender: row.sender, member: user.userId,
  } : null);
  if (choice && "problem" in choice) return unavailable(choice.problem);
  if (action.do === "followup") {
    // 시험의 출발점이 된 이력과 지금 추가 지시를 받을 실행은 다를 수 있다. 수신기가 고른 본인 실행만 확인한다.
    const { rows: [target] } = await dataStores.agents(itemsPool).query<Parameters<typeof followupStartsRun>[0]>(`
      SELECT ended_at, cancel_requested_at, requester_key, asked_agent, jsonb_build_object('key', agent->>'key') AS agent
        FROM org_agent_run
       WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND conversation_id=$1 AND id=$2 AND ended_at IS NULL
         AND requester_member=$3 AND requester_key='slack:'||$4`,
      [row.conversation_id, inId("r", action.runId), user.userId, row.sender]);
    if (!target) return unavailable("진행 중인 요청의 상태를 확인할 수 없습니다. 잠시 뒤 다시 확인해 주세요.");
    if (!followupStartsRun(target, requester.actor, choice?.key)) {
      return unavailable("진행 중인 요청에 대한 추가 지시입니다. 새 실행은 요청이 끝난 뒤 확인해 주세요.");
    }
  }
  // 새로 시작할 때만 호출 규칙의 기간·제외일·하루 횟수를 본다. 실제 수신과 같은 판정이다.
  const held = route && action.do === "message" ? await routeHoldNow(bridge.id, route.seq, route.agent_key) : null;
  if (held) return unavailable(held.why);
  if (pending.size >= MAX_OPEN_PER_CONVERSATION) return unavailable("이 대화에서 진행 중인 작업이 끝난 뒤 다시 확인해 주세요.");
  const limit = await overAsked(itemsPool, requester.actor, bridge.id);
  if (limit) return unavailable(limit);
  // 추가 지시가 새 실행으로 바뀌어도 새 멘션의 호출 규칙은 넘기지 않는다.
  const agentKey = choice?.key ?? (action.do === "message" ? route?.agent_key : null) ?? row.agent_key;
  const text = (choice ? readable(choice.text) : body) || (prompt === undefined ? "" : READ_THREAD);
  if (codeIn(text)) return unavailable("계정 연결 번호는 시험할 수 없습니다. 새로 맡길 일을 적어 주세요.");
  const { result, projection } = await previewPolicy({
    workspaceId: currentWorkspaceId(), runId: "preview:" + randomUUID(), installationId: bridge.id,
    conversationId: outId("c", row.conversation_id), audience: row.audience, mode: row.mode, requester,
    agentKey, input: { prompt: text, attachments: [] },
  }, guide);
  if (!result.ok || !projection) return unavailable("이 대화에서 담당 에이전트를 부를 수 있는지 확인해 주세요.");

  const { blocked } = await previewAccount(result.policy.agent.key, requester, result.policy.setup);
  if (blocked) return unavailable("이 대화에서 사용할 수 있는 AI 계정이 없습니다. 계정 설정과 사용 한도를 확인해 주세요.");

  // 실행 지시 전문에는 사람의 이름과 에이전트 전용 문구가 있다. 실제 전달되는 공통·목적 안내만 보여 준다.
  const publicPart = (p: { source: string }) => p.source === "workspace" || p.source === "product";
  const parts = projection.parts.filter(publicPart), excluded = projection.excluded.filter(publicPart);
  const { plan } = projection;
  const recipient = dm ? "슬랙 개인 대화" : (row.scope === "group" ? "슬랙 그룹 대화" : "슬랙 채널의 스레드")
    + (row.outside ? " (외부 구성원 포함)" : "");
  return { parts, excluded, text: [joinGuide(parts), text].filter(Boolean).join("\n\n"), decision: {
    ok: true, session_required: true, account_pending: true, tools: result.policy.tools, settings: evaluateSettings(plan.settings, projection.applied),
    agent: result.policy.agent.key, identity: plan.identity.kind, source: plan.source, recipient,
    revision: projection.settingsRevision, guide_revision: plan.revision,
    tool_sources: projection.tool_sources, asset_sources: projection.asset_sources,
    cost: "실제 요청을 받을 때 계정 사용 권한과 한도를 확인합니다.",
    limitations: [...projection.limitations,
      ...(prompt === undefined ? ["시험할 메시지를 생략해 새 일반 문장으로 다시 부를 때를 가정했습니다."] : []),
      accountLimitation,
      "이전 실행의 공개 범위에서 새 요청을 검사했습니다. 실제 수신할 때 채널 참여자와 연결 상태, 같은 사건의 재전송 여부를 확인합니다.",
      "이전 대화와 개인 기억, 담당 에이전트의 전용 문구는 표시하지 않습니다.",
    ],
  }};
}
