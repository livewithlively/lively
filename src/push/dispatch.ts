// 휴대폰 푸시 — **무엇을** 보내나 (#6197, 상민님 2026-12-14 «데스크탑 앱 기준 알림 가는 것들만 푸시로»).
//
//  데스크톱 앱이 배너를 띄우는 사건은 두 갈래다(desktop/main/main.mjs):
//   · 세션 — 실시간 스트림의 단계 전이(확인 대기 · 작업 완료). 판정 = client-core streamEvent.
//   · 사람 — 30초마다 받는 사람 알림 피드(멘션 · 댓글 · 세션 초대 · 앱 알림). 판정 = client-core pickPersonEvents.
//  휴대폰은 앱이 꺼져 있어도 받아야 하므로 **같은 판정을 서버가 대신 돈다** — 같은 함수(kit/client-core)를 같은 입력으로:
//   · 세션 — 데스크톱 스트림에 싣는 바로 그 자리(terminal/routes.ts notifyPhaseChange)에서 같은 사건으로.
//   · 사람 — 데스크톱이 부르는 바로 그 피드 함수(v6/notify-feed.ts notifyFeedFor)를, 휴대폰이 묶인 사람마다 돌린다.
//  설정도 같은 한 벌(member_notify_pref) — 데스크톱에서 끈 종류는 휴대폰에도 안 온다. 문구도 같다(client-core bannerFor).
//
//  ⚠ 휴대폰이 묶인 계정만 일을 한다(relay.pushAccounts) — 휴대폰 없는 사람의 사건은 IO 없이 지나간다.
//  ⚠ 중복은 두 겹으로 막는다: 사람 알림은 여기의 본 것(seen)으로, 그리고 계정 서버가 (계정 · 열쇠)로 한 번만 보낸다
//   (재시작 · 게이트웨이 교대로 같은 사건을 다시 만나도 휴대폰에는 한 번).
import { pickPersonEvents, rememberSeen, streamEvent, phaseEventKind, SEEN_MAX, type NotifyPrefsLike, type WsLabelInput } from "../../kit/client-core/notify.mjs";
import { pushAlertOf } from "../../kit/client-core/push.mjs";
import { logger } from "../log.js";
import { currentTenant, withTenant, type TenantContext } from "../org/tenant-context.js";
import { pushAccounts, pushRelayTarget, sendPush, pushTenantKey, type TenantPushTarget } from "./relay.js";

// ── 세션 ────────────────────────────────────────────────────────────────────

/**
 * 세션 단계 전이 한 건 → 휴대폰 한 통(데스크톱 스트림 배너와 같은 사건일 때만).
 *  notifyPhaseChange(terminal/routes.ts)가 데스크톱 스트림에 싣는 publishNotify 바로 뒤에 부른다 — 같은 사건 · 같은 열쇠.
 *  던지지 않는다(훅 보고의 꼬리다).
 */
export async function pushSessionPhase(o: { id: string; owner: string; name: string; prev: string | null; phase: string; key: string }): Promise<void> {
  try {
    if (!phaseEventKind(o.prev, o.phase)) return;            // 데스크톱도 안 띄우는 전이 — IO 없이 끝(대부분의 보고가 여기서 끝난다)
    const t = await pushRelayTarget();
    if (!t) return;
    const accounts = await pushAccounts(t);
    if (!accounts.size) return;
    const { notifyAccountOf } = await import("../v6/notify-scope.js");
    const account = (await notifyAccountOf(o.owner))?.toLowerCase() ?? "";
    if (!account || !accounts.has(account)) return;
    const { getNotifyPrefs } = await import("../v6/notify-pref-store.js");
    const prefs = await getNotifyPrefs(o.owner).catch(() => null);
    const ws = await workspaceLabel(t);
    const ev = streamEvent({ type: "session", id: o.id, name: o.name, prev: o.prev, phase: o.phase, key: o.key, ws }, null, prefs);
    const alert = pushAlertOf(ev);
    if (alert) await sendPush(t, account, alert);
  } catch (err) {
    logger.warn({ err, id: o.id }, "푸시: 세션 알림 실패(비치명)");
  }
}

// ── 사람 ────────────────────────────────────────────────────────────────────

/** 처음 보는 사람의 커서 — 이만큼 앞부터 본다. 게이트웨이를 다시 띄운 직후의 사건을 놓치지 않게(그 사이 이미 보낸 것은 계정 서버가 거른다). */
export const PERSON_COLD_WINDOW_MS = 2 * 60_000;
/** 커서를 이만큼 겹쳐 둔다 — 조회하던 순간에 쓰이고 있던 댓글이 다음 판의 «이후» 에서 빠지지 않게(본 것은 seen 이 거른다). */
export const PERSON_OVERLAP_MS = 10_000;
/** 기억하는 (워크스페이스 · 사람) 수 상한. */
export const PERSON_CURSORS_MAX = 5_000;

interface PersonCursor { since: string; seen: Set<string> }
const cursors = new Map<string, PersonCursor>();

/**
 * 한 사람의 피드 한 판을 고르고 보낸다(순수에 가까운 꼬리 — 시험이 피드 · 보내기를 갈아 끼운다).
 *  · 보낸 것(또는 계정 서버가 이미 보냈다고 한 것)만 seen 에 넣는다.
 *  · 하나라도 못 보냈으면 커서를 **옮기지 않는다** — 옮기면 그 사이 알림이 영영 사라진다(데스크톱 pollPersonFeed 와 같은 규율).
 * @returns 보낸 수와 다음 커서
 */
export async function pushPersonPage(
  cur: PersonCursor,
  page: { items: unknown; prefs: unknown; workspace: unknown },
  send: (alert: NonNullable<ReturnType<typeof pushAlertOf>>) => Promise<{ ok: boolean }>,
  startedAt: number,
): Promise<{ sent: number; failed: number; cursor: PersonCursor }> {
  const events = pickPersonEvents(page.items, cur.seen, page.prefs as NotifyPrefsLike | null, page.workspace as WsLabelInput | null);
  let sent = 0, failed = 0;
  const done: typeof events = [];
  for (const ev of events) {
    const alert = pushAlertOf(ev);
    if (!alert) { done.push(ev); continue; }                 // 보낼 모양이 아니다 — 다시 볼 까닭도 없다
    const r = await send(alert);
    if (r.ok) { sent++; done.push(ev); } else failed++;
  }
  rememberSeen(cur.seen, done, SEEN_MAX);
  const since = failed ? cur.since : new Date(startedAt - PERSON_OVERLAP_MS).toISOString();
  return { sent, failed, cursor: { since, seen: cur.seen } };
}

/**
 * 이 워크스페이스(테넌트 컨텍스트)에서 휴대폰이 묶인 사람들의 사람 알림을 한 판 돈다.
 *  요청 정비표(sessions/outbox-request-sweep.ts «push-person»)가 30초마다, 그리고 알림이 저장될 때(kickPersonPush) 부른다.
 */
export async function sweepPersonPush(now: number = Date.now()): Promise<{ members: number; sent: number }> {
  const t = await pushRelayTarget();
  if (!t) return { members: 0, sent: 0 };
  const accounts = await pushAccounts(t, now);
  if (!accounts.size) return { members: 0, sent: 0 };
  const { listMembers } = await import("../org/store.js");
  const { notifyFeedFor } = await import("../v6/notify-feed.js");
  let members = 0, sent = 0;
  for (const m of await listMembers()) {
    if (m.state !== "active") continue;
    const account = String((m.identities ?? []).find((i) => i.system === "lvly_account")?.external_id ?? "").trim().toLowerCase();
    if (!account || !accounts.has(account)) continue;
    members++;
    const key = `${pushTenantKey(t.tenantId, t.slug)}\u0000${m.id}`;
    const cur = cursors.get(key) ?? { since: new Date(now - PERSON_COLD_WINDOW_MS).toISOString(), seen: new Set<string>() };
    try {
      const startedAt = Date.now();
      //  데스크톱의 피드 폴링과 **같은 함수 · 같은 신원**(공개범위 판정도 그 사람으로)
      const page = await notifyFeedFor(m.id, { since: cur.since }, m.id);
      const r = await pushPersonPage(cur, page, (alert) => sendPush(t, account, alert), startedAt);
      sent += r.sent;
      if (!cursors.has(key) && cursors.size >= PERSON_CURSORS_MAX) cursors.delete(cursors.keys().next().value!);
      cursors.set(key, r.cursor);
    } catch (err) {
      logger.warn({ err, member: m.id }, "푸시: 사람 알림 판 실패(비치명 — 다음 판에 이어 본다)");
    }
  }
  return { members, sent };
}

/** 시험용 — 커서를 비운다. */
export function resetPersonCursors(): void { cursors.clear(); }

// ── 알림이 생긴 순간 곧바로 한 판 ───────────────────────────────────────────────
//  30초 정비만 기다리면 댓글이 휴대폰에 최대 30초 늦게 온다(데스크톱 피드 폴링과 같은 지연). 알림이 저장되는 자리
//  (apps/notify.ts sendNormalized — 댓글 · 언급 · 초대 · 앱 알림이 모두 지난다)가 이걸 부르면 곧바로 한 판을 돈다.
//  같은 워크스페이스에서 잇따라 오면 한 번으로 모은다(댓글 하나가 받는 사람 수만큼 저장을 부른다).
export const PERSON_KICK_DEBOUNCE_MS = 1_500;
const kicks = new Map<string, { timer: ReturnType<typeof setTimeout> | null; running: boolean; again: boolean }>();

export function kickPersonPush(): void {
  const t = currentTenant();
  if (!t) return;                                             // 테넌트를 모르는 자리(단일 배포) — 매니지드가 아니면 보낼 곳도 없다
  const key = pushTenantKey(t.id, t.slug);
  const k = kicks.get(key) ?? { timer: null, running: false, again: false };
  kicks.set(key, k);
  if (k.running) { k.again = true; return; }
  if (k.timer) return;
  k.timer = setTimeout(() => { k.timer = null; void runKick(t, k); }, PERSON_KICK_DEBOUNCE_MS);
  k.timer.unref?.();
}

async function runKick(t: TenantContext, k: { running: boolean; again: boolean }): Promise<void> {
  k.running = true;
  try { await withTenant(t, () => sweepPersonPush()); }
  catch (err) { logger.warn({ err, slug: t.slug }, "푸시: 곧바로 한 판 실패(비치명 — 정비가 다시 돈다)"); }
  finally {
    k.running = false;
    if (k.again) { k.again = false; kickPersonPushIn(t); }
    else kicks.delete(pushTenantKey(t.id, t.slug));
  }
}

function kickPersonPushIn(t: TenantContext): void { withTenant(t, () => kickPersonPush()); }

// ── 워크스페이스 표시 ──────────────────────────────────────────────────────────
//  알림 윗줄(제목)에 적을 워크스페이스 이름 — 데스크톱 배너와 같은 값(notify-scope hereWorkspaceLabel). 사건마다 조직 프로필을
//  읽지 않게 잠깐 기억한다.
const WS_LABEL_TTL_MS = 60_000;
const wsLabels = new Map<string, { label: WsLabelInput | null; at: number }>();

async function workspaceLabel(t: TenantPushTarget): Promise<WsLabelInput | null> {
  const key = pushTenantKey(t.tenantId, t.slug);
  const hit = wsLabels.get(key);
  if (hit && Date.now() - hit.at < WS_LABEL_TTL_MS) return hit.label;
  const { hereWorkspaceLabel } = await import("../v6/notify-scope.js");
  const label = await hereWorkspaceLabel().catch(() => null);
  if (wsLabels.size >= 2_000) wsLabels.delete(wsLabels.keys().next().value!);
  wsLabels.set(key, { label, at: Date.now() });
  return label;
}
