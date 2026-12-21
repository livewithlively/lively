// 다리 — 슬랙 사람 → 라이블리 구성원(신원 표 다음의 덧길 둘). 소켓 · HTTP 로 받은 이벤트와 메신저 대화(#6668)가 같은 규칙을 쓴다.
//  ① [Slack 연결] 한 계정의 증명 — 그 사람의 토큰으로 슬랙에 물어 맞을 때만(proven)  ② 슬랙 이메일 = 구성원 이메일(matched — 본인 증명은 아니다)
import { itemsPool } from "../../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../../db/tenant-column.js";
import { getMember } from "../../store/members.js";
import { getMemberSecret } from "../../credentials/member-secret-store.js";
import { shortError } from "../plan.js";
import { slackCall, slackOk, slackUserFacts, type SlackApiDeps } from "./api.js";

/** 어느 설치로 묻나. key 는 기억을 가르는 열쇠(워크스페이스 · 다리). */
export interface SlackPersonCtx { key: string; api: SlackApiDeps; botToken: string; teamId: string | null; now(): number }

const CACHE_MS = 10 * 60_000;
/** 슬랙 사람 → 이메일의 짧은 기억(같은 사람의 글이 몰려도 users.info 를 매번 부르지 않게). */
const factsCache = new Map<string, { at: number; email: string | null; bad: string | null }>();
/** [Slack 연결] 칸이 그 사람의 것인가(맞음 · 아님 모두). */
const proofCache = new Map<string, { at: number; ok: boolean }>();
export function clearSlackPersonCaches(): void { factsCache.clear(); proofCache.clear(); }

/**
 * [Slack 연결] 한 계정 — 금고 slack_oauth 칸. ⚠ 그 칸의 meta 는 구성원이 me_credential_set 으로 마음대로 적을 수 있다(격리 리뷰 막을 것 1) —
 *  meta 의 slack_user_id 는 «후보» 일 뿐이다. 그 칸의 토큰으로 슬랙에 물어(auth.test) 정말 이 사람 · 이 워크스페이스의 토큰일 때만 믿는다.
 */
export async function memberBySlackLogin(c: SlackPersonCtx, su: string): Promise<string | null> {
  const so = await itemsPool.query(
    `SELECT DISTINCT owner FROM member_secret WHERE kind = 'slack_oauth' AND scope_key = '' AND meta->>'slack_user_id' = $1 AND owner LIKE 'member:%' ORDER BY owner LIMIT 10`, [su]);
  const proven: string[] = [];
  for (const row of so.rows as Array<{ owner: string }>) {
    if (await loginProves(c, row.owner, su)) proven.push(row.owner.slice("member:".length));
  }
  if (proven.length !== 1) return null;
  const m = await getMember(proven[0]!);
  return m && m.state === "active" ? proven[0]! : null;
}

/** 칸의 토큰으로 auth.test(같은 사람 · 같은 워크스페이스). 못 물으면 아님. */
async function loginProves(c: SlackPersonCtx, owner: string, su: string): Promise<boolean> {
  const k = `${c.key}|${owner}|${su}`;
  const hit = proofCache.get(k);
  if (hit && c.now() - hit.at < CACHE_MS) return hit.ok;
  let ok = false;
  try {
    const sec = await getMemberSecret(owner, "slack_oauth", "");
    let token: string | null = null;
    if (sec?.secret) { try { const t = JSON.parse(sec.secret) as { access_token?: unknown }; token = typeof t.access_token === "string" ? t.access_token : null; } catch { token = sec.secret.startsWith("xox") ? sec.secret : null; } }
    if (token) {
      const a = await slackCall(token, "auth.test", {}, { json: false }, c.api);
      const b = a.body ?? {};
      ok = slackOk(a) && b.user_id === su && (!c.teamId || b.team_id === c.teamId);
    }
  } catch { ok = false; }
  if (proofCache.size > 5000) proofCache.clear();
  proofCache.set(k, { at: c.now(), ok });
  return ok;
}

/** 슬랙 이메일 = 구성원 이메일(하나일 때만). quiet 면 안내하지 않을 까닭이다(비활성 · 봇 · 확인되지 않은 이메일). */
export async function memberBySlackEmail(c: SlackPersonCtx, su: string): Promise<{ member: string } | { error: string; quiet: boolean }> {
  const ck = `${c.key}|${su}`;
  let facts = factsCache.get(ck);
  if (!facts || c.now() - facts.at > CACHE_MS) {
    try {
      const f = await slackUserFacts(c.botToken, su, c.api);
      const badWhy = f.deleted ? "슬랙에서 비활성화된 사람" : f.is_bot ? "봇 계정" : f.email_confirmed === false ? "슬랙 이메일이 확인되지 않은 사람" : null;
      facts = { at: c.now(), email: f.email, bad: badWhy };
    } catch (e) {
      return { error: `슬랙 사람 정보를 읽지 못했습니다: ${shortError(e)}`, quiet: false };
    }
    if (factsCache.size > 5000) factsCache.clear();
    factsCache.set(ck, facts);
  }
  if (facts.bad) return { error: facts.bad, quiet: true };
  if (!facts.email) return { error: "구성원 매핑 없음(슬랙 이메일을 읽지 못함 — 봇에 users:read.email 이 있나)", quiet: false };
  const em = await itemsPool.query(
    `SELECT id FROM org_member WHERE lower(email) = $1 AND email <> '' AND state = 'active' AND kind = 'human' AND tenant_id = ${TENANT_DEFAULT_EXPR} LIMIT 2`, [facts.email]);
  if (em.rows.length === 1) return { member: String((em.rows[0] as { id: string }).id) };
  return { error: em.rows.length > 1 ? "같은 이메일의 구성원이 둘 이상" : "구성원 매핑 없음", quiet: false };
}
