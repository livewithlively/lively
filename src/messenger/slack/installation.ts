// 메신저 설치 — 슬랙(#6668). 다리 한 줄을 열어 어댑터와 신원 찾기를 만든다. 소켓이 붙어 있지 않아도(다른 프로세스가 쥐었거나 HTTP 로 받는 다리) 열린다 —
//  답을 보이는 일은 받는 연결과 무관하다.
import { dataStores } from "../../db/data-stores.js";
import crypto from "node:crypto";
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { logger } from "../../log.js";
import type { ActorRef } from "../../agent-runtime/contract.js";
import { liveBridgeDeps } from "../../org/bridge/live.js";
import { memberByIdentity, memberGate, receiverKey, receiverOf, setError, tenantKeyOf } from "../../org/bridge/core.js";
import { botAuthTest } from "../../org/bridge/slack/api.js";
import { memberBySlackEmail, memberBySlackLogin, type SlackPersonCtx } from "../../org/bridge/slack/person.js";
import { isBotToken, type BotIdentity } from "../../org/bridge/slack/plan.js";
import { isSlackTransport, shortError, type BridgeRow } from "../../org/bridge/plan.js";
import * as bridges from "../../org/bridge/store.js";
import { getMemberSecretPublic } from "../../org/credentials/member-secret-store.js";
import { getMember } from "../../org/store/members.js";
import { currentTenant } from "../../org/tenant-context.js";
import type { Installation } from "../installation.js";
import { slackChatUrl } from "./chat-url.js";
import { replyProfile } from "./profile.js";
import { assignSlack } from "./assignment.js";
import { SlackMessenger } from "./adapter.js";

const OPEN_MS = 10_000, BOT_MS = 60 * 60_000;
const opened = new Map<string, { at: number; stamp: string; inst: Installation }>();
/** 토큰 지문 → 봇 신원. 토큰이 바뀌면 다시 묻는다. */
const bots = new Map<string, { at: number; bot: BotIdentity }>();
export function clearSlackInstallations(): void { opened.clear(); bots.clear(); }

/** 봇 자신이 누구인가 — 설치할 때 적어 둔 것, 없으면 슬랙에 묻는다. 모르면 봇 자신의 글을 거를 수 없으므로 던진다. */
export async function slackBotOf(row: BridgeRow, token: string): Promise<BotIdentity> {
  const a = row.slack_app;
  if (a?.bot_user_id && a.team_id) return { user_id: a.bot_user_id, bot_id: a.bot_id, team_id: a.team_id };
  const d = liveBridgeDeps(), k = crypto.createHash("sha256").update(token).digest("hex");
  const hit = bots.get(k);
  if (hit && d.now() - hit.at < BOT_MS) return hit.bot;
  const t = await botAuthTest(token, d.api);
  const bot = { user_id: t.user_id, bot_id: t.bot_id, team_id: t.team_id };
  if (bots.size > 1000) bots.clear();
  bots.set(k, { at: d.now(), bot });
  return bot;
}

/** 다리 상태에 남긴다 — 이 프로세스가 받는 쪽을 쥐었으면 그 상태에, 아니면 다리 행에. */
function noteProblem(id: string, why: string): void {
  const r = receiverOf(id);
  if (r) { setError(r, why); return; }
  void dataStores.connect(itemsPool).query(`UPDATE org_slack_bridge SET status = status || jsonb_build_object('last_error', $2::text, 'last_error_at', $3::text) WHERE id = $1`, [id, why.slice(0, 300), new Date().toISOString()])
    .catch((e) => logger.warn({ bridge: id, err: shortError(e) }, "[messenger] 다리 상태를 적지 못했다"));
}

export async function openSlackInstallation(id: string): Promise<Installation | null> {
  const d = liveBridgeDeps(), key = receiverKey(tenantKeyOf(currentTenant()), id);
  const hit = opened.get(key);
  if (hit && d.now() - hit.at < OPEN_MS) return hit.inst;
  const row = await bridges.getBridge(id);
  if (!row || !row.enabled || !isSlackTransport(row.transport) || !row.bot_token_ref) { opened.delete(key); return null; }
  const token = await d.readSecret(row.bot_token_ref);
  //  설치는 있는데 토큰이 잠깐 비었을 수 있다(갈아 끼우는 중) — «없는 설치» 로 닫지 않고 던져 다시 해 보게 한다.
  if (!token || !isBotToken(token)) { noteProblem(id, "봇 토큰이 금고에 없어 대화의 답을 보내지 못합니다"); throw new Error(`다리 '${id}' 의 봇 토큰이 금고에 없습니다`); }
  //  설정 · 토큰이 그대로면 어댑터를 이어 쓴다(그 안의 기억을 버리지 않는다).
  const stamp = crypto.createHash("sha256").update(JSON.stringify([row.updated_at, row.conversation, token])).digest("hex");
  if (hit && hit.stamp === stamp) { hit.at = d.now(); return hit.inst; }
  const ref = row.bot_token_ref;
  const meta = await getMemberSecretPublic(ref.owner, ref.kind, ref.scope_key).catch(() => null);
  const customize = String(meta?.meta?.scope ?? "").split(",").includes("chat:write.customize");
  const inst = build(row, token, await slackBotOf(row, token), key, customize);
  if (opened.size > 2000) opened.clear();
  opened.set(key, { at: d.now(), stamp, inst });
  return inst;
}

function build(row: BridgeRow, token: string, bot: BotIdentity, key: string, customize: boolean): Installation {
  const d = liveBridgeDeps();
  const adapter = new SlackMessenger({ install: key, token, bot, customize, api: d.api, now: d.now, onDisabled: (f, why) => { logger.info({ bridge: row.id, feature: f, why }, "[messenger] 슬랙 기능을 대체 표시로 바꾼다"); } });
  const ctx: SlackPersonCtx = { key, api: d.api, botToken: token, teamId: bot.team_id, now: d.now };

  /** proven = 관리자가 확인한 신원 표 · 본인 계정 증명 · matched = 같은 이메일. 어느 쪽도 아니면 연결되지 않은 사람이다. */
  const linked = async (ext: string): Promise<{ member: string; assurance: "proven" | "matched" } | null> => {
    const sure = (await memberByIdentity("slack", ext)) ?? (await memberBySlackLogin(ctx, ext));
    if (sure) return (await memberGate(sure)) ? null : { member: sure, assurance: "proven" };
    const mail = await memberBySlackEmail(ctx, ext);
    return "member" in mail && !(await memberGate(mail.member)) ? { member: mail.member, assurance: "matched" } : null;
  };
  //  신원은 기억하지 않고 부를 때마다 표를 본다 — 연결을 거두거나 구성원을 끈 것이 곧바로 듣게. 슬랙에 물은 답만 각자 짧게 기억한다.
  const actor = async (ext: string): Promise<ActorRef> => {
    const base = { system: "slack", externalId: ext, kind: "person" as const };
    const m = await linked(ext);
    if (m) return { ...base, memberId: m.member, standing: "member", assurance: m.assurance, displayName: (await getMember(m.member))?.display_name || m.member };
    const p = await adapter.person(ext).catch(() => null);
    if (!p) return { ...base, memberId: null, standing: "unknown", assurance: "none" };
    return { ...base, kind: p.bot ? "bot" : "person", memberId: null, standing: p.outside ? "external" : "colleague", assurance: "none", ...(p.name ? { displayName: p.name } : {}) };
  };
  return {
    id: row.id, settings: row.conversation, adapter, actor,
    profile: run => replyProfile(row.id, run),
    assign: (raw, prior) => assignSlack(bot.user_id, raw, prior),
    externalOf: async (memberId) => {
      const r = await itemsPool.query(
        `SELECT DISTINCT pi.external_id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id AND om.tenant_id = ${TENANT_DEFAULT_EXPR}
          WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND pi.person_id = $1 AND om.state = 'active' ORDER BY 1 LIMIT 10`, [memberId]);
      const ids = (r.rows as Array<{ external_id: string }>).map((x) => String(x.external_id));
      if (ids.length < 2) return ids[0] ?? null;
      //  슬랙 팀이 둘 이상인 사람은 계정도 팀마다 있다 — 이 설치의 팀에 있는 하나를 고른다. 하나로 정해지지 않으면 모른다고 한다.
      const here: string[] = [];
      for (const id of ids) { const p = await adapter.person(id).catch(() => null); if (p && p.active && !p.bot && !p.outside) here.push(id); }
      return here.length === 1 ? here[0]! : null;
    },
    chatUrl: slackChatUrl(row.slack_app?.app_id, bot.team_id),
    confirmUrl: async (ext, name) => (await import("../link.js")).confirmLinkFor(row.id, ext, name),
    problem: (why) => noteProblem(row.id, why),
  };
}
