// 설계 connector-direct-reader-design-5999 §10 — 중앙 Claude 로그인으로 수집하는 본인에게 보내는 알림.
import type { notifyMember } from "../../apps/notify.js";
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { logger } from "../../log.js";
import type { ClaudeLoginExpiry } from "../../terminal/login-ends.js";
import type { ClaudeCollectDependence } from "../collect/unit-store.js";

const DAY = 24 * 60 * 60_000;
const LOOK_AGAIN_MS = 3 * 60 * 60_000;
const READ_CONCURRENCY = 4;
const NOTICE_KEY_PREFIX = "ai-login-ends:claude:";
const DATED_STAGE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):([123])$/;
export type ExpiryStage = 1 | 2 | 3;

export function stageOf(login: ClaudeLoginExpiry | null, work: ClaudeCollectDependence, now: number): ExpiryStage | null {
  if (!login) return null;
  if (login.timeLimit) {
    return work.stopped && (login.endsAt !== null || work.stoppedSince !== undefined) ? 3 : null;
  }
  if (login.endsAt === null) return null;
  const left = login.endsAt - now;
  if (left <= 0) {
    return work.stopped && (login.accessUntil === null || login.accessUntil <= now) ? 3 : null;
  }
  if (!work.assigned || !login.renewable) return null;
  return left <= DAY ? 2 : left <= 7 * DAY ? 1 : null;
}

export function loginExpiryNotice(stage: ExpiryStage, login: ClaudeLoginExpiry, now: number, tz: string) {
  const ends = login.endsAt === null ? null : new Date(login.endsAt);
  const params = new URLSearchParams({ login: "claude", why: stage === 3 ? "ended" : "soon" });
  // 공급자가 기한보다 일찍 끊으면 정확한 종료일을 알 수 없다. 가져오기 창에 기한을 종료일로 넘기지 않는다.
  if (ends && (stage !== 3 || (!login.timeLimit && ends.getTime() <= now))) params.set("ends", ends.toISOString());
  const href = `#/connect/_ai?${params}`;
  if (stage === 3) {
    return { title: "클로드 로그인이 끝났어요", body: "로그인이 끝나 자료 모으기가 멈췄어요. 다시 로그인하면 이어서 모아요.", href };
  }
  if (!ends) throw new Error("종료 기한이 있는 로그인에만 사전 알림을 보낼 수 있습니다.");
  const day = new Intl.DateTimeFormat("ko-KR", { timeZone: tz, month: "long", day: "numeric" }).format(ends);
  return {
    title: stage === 2 ? "클로드 로그인이 하루 안에 끝나요" : "클로드 로그인이 곧 끝나요",
    body: `늦어도 ${day}에 로그인이 끝나요. 그 전에 다시 로그인하면 자료 모으기를 이어갈 수 있어요.`,
    href,
  };
}

export async function reliantMembers(now: number): Promise<Map<string, ClaudeCollectDependence>> {
  const { scheduleOff } = await import("../collect/collect-schedule.js");
  const { memberAiConnectorsPolicy } = await import("../store/member-ai-connectors.js");
  if (scheduleOff() || (await memberAiConnectorsPolicy()) !== "allowed") return new Map();
  return (await import("../collect/unit-store.js")).claudeCollectMembers(now);
}

interface LoginExpiryDeps {
  now(): number;
  reliant(now: number): Promise<Map<string, ClaudeCollectDependence>>;
  read(memberId: string): Promise<ClaudeLoginExpiry | null>;
  send: typeof notifyMember;
}

const liveDeps: LoginExpiryDeps = {
  now: () => Date.now(),
  reliant: reliantMembers,
  read: async (id) => (await import("../../terminal/login-ends.js")).readMemberClaudeLoginExpiry(id),
  send: async (notice, commit) => (await import("../../apps/notify.js")).notifyMember(notice, commit),
};

/** 여러 게이트웨이가 돌더라도 한 쪽만 홈을 본다. 읽다가 멈춘 판은 다음 정비에서 잇는다. */
async function claimLook(memberId: string, at: Date): Promise<boolean> {
  const r = await itemsPool.query(
    `INSERT INTO member_ai_login_notice AS n (member_id, provider, looked_at) VALUES($1, 'claude', $2)
     ON CONFLICT (tenant_id, member_id, provider) DO UPDATE SET looked_at = EXCLUDED.looked_at
       WHERE n.looked_at <= $3
     RETURNING 1`, [memberId, at, new Date(at.getTime() - LOOK_AGAIN_MS)]);
  return r.rowCount === 1;
}

/** 새 단계는 알림 삽입과 같은 트랜잭션에서 기록한다. 새 조회가 시작됐으면 이전 결과는 버린다. */
async function recordStage(db: Db, memberId: string, appId: string, at: Date, keys: string[], stage: ExpiryStage): Promise<boolean> {
  const { rows: [row] } = await db.query<{ ends_at: Date | null; stage: number; sent_stages: Record<string, number> }>(
    `SELECT ends_at, stage, sent_stages FROM member_ai_login_notice
      WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude' AND looked_at=$2
      FOR UPDATE`, [memberId, at]);
  if (!row) return false;
  const history = row.sent_stages;
  const migrate = row.ends_at !== null && Object.keys(history).length === 0;
  if (migrate && row.ends_at) {
    // 옛 장부에는 마지막 기한만 있다. 기존 알림에서 다른 기한에 전달한 단계도 복원한다.
    const { rows } = await db.query<{ dedupe_key: string }>(
      `SELECT dedupe_key FROM org_app_notification
        WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND app_id=$2 AND dedupe_key LIKE $3`,
      [memberId, appId, NOTICE_KEY_PREFIX + "%"]);
    for (const { dedupe_key } of rows) {
      const match = DATED_STAGE.exec(dedupe_key.slice(NOTICE_KEY_PREFIX.length));
      if (match) history[match[1]] = Math.max(history[match[1]] ?? 0, Number(match[2]));
    }
    const legacyKey = row.ends_at.toISOString();
    history[legacyKey] = Math.max(history[legacyKey] ?? 0, row.stage);
  }
  const previous = Math.max(0, ...keys.map((key) => history[key] ?? 0));
  const highest = Math.max(stage, previous);
  if (migrate || keys.some((key) => history[key] !== highest)) {
    // 종료 기한을 나중에 읽을 수 있게 돼도 같은 중단이면 두 키에 같은 단계를 남긴다.
    for (const key of keys) history[key] = highest;
    await db.query(
      `UPDATE member_ai_login_notice SET sent_stages=$2
        WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude'`, [memberId, history]);
  }
  return previous < stage;
}

export async function sweepLoginExpiry(inject: Partial<LoginExpiryDeps> = {}) {
  const d = { ...liveDeps, ...inject };
  const reliant = await d.reliant(d.now());
  const out = { reliant: reliant.size, looked: 0, sent: 0, failed: 0 };
  if (!reliant.size) return out;
  const { HEADLESS_NOTICE_APP } = await import("./headless-connect.js");
  const { getMember } = await import("../store/members.js");
  const { orgTimezone } = await import("../timezone.js");
  const tz = await orgTimezone();
  const look = async ([id, work]: [string, ClaudeCollectDependence]): Promise<void> => {
    try {
      const member = await getMember(id);
      if (member?.state !== "active" || member.kind !== "human") return;
      const at = new Date(d.now());
      if (!(await claimLook(id, at))) return;
      out.looked++;
      const login = await d.read(id);
      const now = d.now();
      const stage = stageOf(login, work, now);
      if (!login || !stage) return;
      const expiryKey = login.endsAt === null ? null : new Date(login.endsAt).toISOString();
      const stopKey = stage === 3 && work.stoppedSince !== undefined ? `stopped:${work.stoppedSince}` : null;
      const keys = [expiryKey, stopKey].filter((key) => key !== null);
      const notice = loginExpiryNotice(stage, login, now, tz);
      const dedupe_key = `${NOTICE_KEY_PREFIX}${keys[0]}:${stage}`;
      const r = await d.send({ appId: HEADLESS_NOTICE_APP, memberId: id, ...notice, dedupe_key }, (insert) => withTx(async (client) =>
        (await recordStage(client, id, HEADLESS_NOTICE_APP, at, keys, stage)) ? insert(client) : null));
      if (!r.ok) out.failed++;
      else if ("notification" in r) out.sent++;
    } catch {
      // 중계 오류는 구성원 홈 경로나 자격 파일 내용을 담을 수 있다. 오류 원문은 기록하지 않는다.
      out.failed++;
      logger.warn("[login-expiry] 로그인 만료 알림 처리를 마치지 못했습니다. 다음 점검에서 다시 확인합니다.");
    }
  };

  const targets = [...reliant];
  for (let start = 0; start < targets.length; start += READ_CONCURRENCY) {
    await Promise.all(targets.slice(start, start + READ_CONCURRENCY).map(look));
  }
  return out;
}
