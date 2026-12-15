// 설계 connector-direct-reader-design-5999 §10 — 중앙 Claude 로그인으로 수집하는 본인에게 보내는 알림.
import type { notifyMember } from "../../apps/notify.js";
import { itemsPool, withTx } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { logger } from "../../log.js";
import type { ClaudeLoginExpiry } from "../../terminal/login-ends.js";
import type { ClaudeCollectDependence } from "../collect/unit-store.js";

const DAY = 24 * 60 * 60_000;
const LOOK_AGAIN_MS = 3 * 60 * 60_000;
const READ_CONCURRENCY = 4;
export type ExpiryStage = 1 | 2 | 3;

export function stageOf(login: ClaudeLoginExpiry | null, work: ClaudeCollectDependence, now: number): ExpiryStage | null {
  if (!login) return null;
  const left = login.endsAt - now;
  if (login.timeLimit || left <= 0) {
    return work.stopped && (login.accessUntil === null || login.accessUntil <= now) ? 3 : null;
  }
  if (!work.assigned || !login.renewable) return null;
  return left <= DAY ? 2 : left <= 7 * DAY ? 1 : null;
}

export function loginExpiryNotice(stage: ExpiryStage, login: ClaudeLoginExpiry, now: number, tz: string) {
  const iso = new Date(login.endsAt).toISOString();
  const params = new URLSearchParams({ login: "claude", why: stage === 3 ? "ended" : "soon" });
  // 공급자가 기한보다 일찍 끊으면 정확한 종료일을 알 수 없다. 가져오기 창에 기한을 종료일로 넘기지 않는다.
  if (stage !== 3 || (!login.timeLimit && login.endsAt <= now)) params.set("ends", iso);
  const href = `#/connect/_ai?${params}`;
  const dedupe_key = `ai-login-ends:claude:${iso}:${stage}`;
  if (stage === 3) {
    return { title: "클로드 로그인이 끝났어요", body: "로그인이 끝나 자료 모으기가 멈췄어요. 다시 로그인하면 이어서 모아요.", href, dedupe_key };
  }
  const day = new Intl.DateTimeFormat("ko-KR", { timeZone: tz, month: "long", day: "numeric" }).format(login.endsAt);
  return {
    title: stage === 2 ? "클로드 로그인이 하루 안에 끝나요" : "클로드 로그인이 곧 끝나요",
    body: `늦어도 ${day}에 로그인이 끝나요. 그 전에 다시 로그인하면 자료 모으기를 이어갈 수 있어요.`,
    href, dedupe_key,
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
      const notice = loginExpiryNotice(stage, login, now, tz);
      const r = await d.send({ appId: HEADLESS_NOTICE_APP, memberId: id, ...notice }, (insert) => withTx(async (client) => {
        // 끝나는 시각으로 로그인을 구별한다. 뒤 정비가 홈을 다시 봤으면 이전 조회 결과는 버린다.
        const updated = await client.query(
          `UPDATE member_ai_login_notice SET ends_at=$3, stage=$4
            WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND member_id=$1 AND provider='claude'
              AND looked_at=$2 AND (ends_at IS DISTINCT FROM $3 OR stage < $4)
            RETURNING 1`, [id, at, new Date(login.endsAt), stage]);
        // 알림 쓰기가 실패하면 단계 변경도 롤백된다. 앞 단계로 되돌리는 별도 쓰기가 필요 없다.
        return updated.rowCount === 1 ? insert(client) : null;
      }));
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
