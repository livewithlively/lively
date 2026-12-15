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

interface StopEpisode {
  units: Record<string, number>;
  /** 발송한 종료 알림에 아직 기한을 연결하지 않았다. */
  pendingDate: boolean;
}
const RECOVERED: StopEpisode = { units: {}, pendingDate: false };

export function stageOf(login: ClaudeLoginExpiry | null, work: ClaudeCollectDependence, now: number): ExpiryStage | null {
  if (!login) return null;
  if (login.timeLimit) {
    return work.stopped && (login.endsAt !== null || Object.keys(work.stoppedUnits ?? {}).length > 0) ? 3 : null;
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

/** 홈을 보기 전에 작업 중단의 변화를 남긴다. 홈 조회가 실패해도 옛 알림을 새 기한에 연결하면 안 된다. */
async function claimLook(memberId: string, at: Date, stoppedUnits: Record<string, number> = {}): Promise<boolean> {
  const r = await itemsPool.query(
    `INSERT INTO member_ai_login_notice AS n (member_id, provider, looked_at) VALUES($1, 'claude', $2)
     ON CONFLICT (tenant_id, member_id, provider) DO UPDATE SET
       looked_at = EXCLUDED.looked_at,
       stop_episode = CASE
         WHEN n.stop_episode->>'pendingDate' = 'true' AND EXISTS (
           SELECT 1 FROM jsonb_each($4::jsonb) AS observed(unit_id, since)
             WHERE n.stop_episode->'units'->observed.unit_id IS DISTINCT FROM observed.since
         ) THEN jsonb_set(n.stop_episode, '{pendingDate}', 'false'::jsonb)
         ELSE n.stop_episode END
       WHERE n.looked_at <= $3
     RETURNING 1`, [memberId, at, new Date(at.getTime() - LOOK_AGAIN_MS), stoppedUnits]);
  return r.rowCount === 1;
}

/** 새 단계는 알림 삽입과 같은 트랜잭션에서 기록한다. 새 조회가 시작됐으면 이전 결과는 버린다. */
async function recordStage(db: Db, memberId: string, appId: string, at: Date, notice: {
  stage: ExpiryStage; expiryKey: string | null; stoppedUnits?: Record<string, number>;
}): Promise<boolean> {
  const { rows: [row] } = await db.query<{
    ends_at: Date | null; stage: number; sent_stages: Record<string, number>; stop_episode: StopEpisode | null;
  }>(
    `SELECT ends_at, stage, sent_stages, stop_episode FROM member_ai_login_notice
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
  const { stage, expiryKey } = notice;
  const advance = expiryKey !== null && (history[expiryKey] ?? 0) < stage;
  let alreadySent = expiryKey !== null && !advance;
  let episode: StopEpisode | null = null;
  if (stage === 3) {
    const units = notice.stoppedUnits ?? {};
    const stops = Object.entries(units);
    const prior = row.stop_episode;
    const continuing = prior !== null && stops.some(([id, since]) => prior.units[id] === since);
    const legacyKeys = prior === null
      ? [...new Set(Object.values(units).map((since) => `stopped:${since}`).filter((key) => history[key] === 3))]
      : [];
    let pendingDate = continuing && prior.pendingDate;
    if (stops.length === 1 && legacyKeys.length && !Object.entries(history).some(([key, value]) => value === 3 && !key.startsWith("stopped:"))) {
      // 옛 중단 키로는 단위 하나의 실패만 가리킬 수 있다. 날짜 없는 실제 발송도 확인한다.
      const sent = await db.query(
        `SELECT 1 FROM org_app_notification WHERE tenant_id=${TENANT_DEFAULT_EXPR}
          AND member_id=$1 AND app_id=$2 AND dedupe_key=ANY($3::text[]) LIMIT 1`,
        [memberId, appId, legacyKeys.map((key) => `${NOTICE_KEY_PREFIX}${key}:3`)]);
      pendingDate = sent.rowCount === 1;
    }
    if (expiryKey === null) {
      alreadySent = continuing || legacyKeys.length > 0;
      episode = { units, pendingDate: !alreadySent || pendingDate };
    } else {
      // 같은 사건의 날짜 없는 발송만 이 기한에 연결한다. 이미 아는 두 기한은 독립이다.
      alreadySent ||= pendingDate;
      episode = { units, pendingDate: false };
    }
  }
  if (advance) history[expiryKey] = stage;
  if (migrate || advance || episode) {
    await db.query(
      `UPDATE member_ai_login_notice SET sent_stages=$2, stop_episode=COALESCE($3::jsonb, stop_episode)
        WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude'
          AND (sent_stages IS DISTINCT FROM $2 OR stop_episode IS DISTINCT FROM COALESCE($3::jsonb, stop_episode))`,
      [memberId, history, episode]);
  }
  return !alreadySent;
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
      if (!(await claimLook(id, at, work.stoppedUnits))) return;
      out.looked++;
      const login = await d.read(id);
      const now = d.now();
      if (login && !login.timeLimit && login.renewable && login.endsAt !== null && login.endsAt > now) {
        // 새로 유효한 로그인을 관측하면 옛 중단과 이후 중단을 이어 붙이지 않는다.
        await itemsPool.query(
          `UPDATE member_ai_login_notice SET stop_episode=$3
            WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude' AND looked_at=$2
              AND stop_episode IS DISTINCT FROM $3`, [id, at, RECOVERED]);
      }
      const stage = stageOf(login, work, now);
      if (!login || !stage) return;
      const expiryKey = login.endsAt === null ? null : new Date(login.endsAt).toISOString();
      const notice = loginExpiryNotice(stage, login, now, tz);
      const dedupe_key = `${NOTICE_KEY_PREFIX}${expiryKey ?? `episode:${at.getTime()}`}:${stage}`;
      const r = await d.send({ appId: HEADLESS_NOTICE_APP, memberId: id, ...notice, dedupe_key }, (insert) => withTx(async (client) =>
        (await recordStage(client, id, HEADLESS_NOTICE_APP, at, { stage, expiryKey, stoppedUnits: work.stoppedUnits }))
          ? insert(client) : null));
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
