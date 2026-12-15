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
export type ExpiryStage = 1 | 2 | 3;

type StopEpisode = Record<string, number>;
const RECOVERED: StopEpisode = {};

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
async function recordStage(db: Db, memberId: string, at: Date, notice: {
  stage: ExpiryStage; expiryKey: string | null; stoppedUnits?: Record<string, number>;
}): Promise<boolean> {
  const { rows: [row] } = await db.query<{
    sent_stages: Record<string, number>; stop_episode: StopEpisode | null;
  }>(
    `SELECT sent_stages, stop_episode FROM member_ai_login_notice
      WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude' AND looked_at=$2
      FOR UPDATE`, [memberId, at]);
  if (!row) return false;
  const history = row.sent_stages;
  const { stage, expiryKey } = notice;
  const advance = expiryKey !== null && (history[expiryKey] ?? 0) < stage;
  const observed = stage === 3 ? Object.entries(notice.stoppedUnits ?? {}) : null;
  const prior = row.stop_episode;
  const continuing = observed?.filter(([id, since]) => prior?.[id] === since) ?? [];
  // 기한 없는 이전 로그인과 날짜가 확인된 로그인이 같은 것인지 알 수 없다. 확인한 날짜는 그 날짜의 발송 기록으로만 판단한다.
  const alreadySent = expiryKey !== null ? !advance : continuing.length > 0;
  // 알림을 보내는 경우에만 새 중단을 기록한다. 중복 조회는 이미 알렸고 계속 멈춘 단위만 남긴다.
  const episode = observed && !alreadySent ? Object.fromEntries(observed)
    : continuing.length ? Object.fromEntries(continuing) : null;
  if (advance) history[expiryKey] = stage;
  if (advance || episode) {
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
      if (!(await claimLook(id, at))) return;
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
        (await recordStage(client, id, at, { stage, expiryKey, stoppedUnits: work.stoppedUnits }))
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
