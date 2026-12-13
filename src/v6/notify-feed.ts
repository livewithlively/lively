// 사람 알림 피드 한 판(#1842 → #6197) — **데스크톱 앱의 폴링(`/api/ui/notify/feed`)과 휴대폰 푸시(src/push)가 같은 함수를 부른다.**
//
//  종전엔 이 조립(표시 이름 → 목록 → 문구 → 설정 → 워크스페이스 표시)이 capabilities/notify.ts 의 핸들러 안에 있었다.
//  휴대폰 푸시는 «데스크톱에 배너가 뜨는 사람 알림만» 보내야 하는데(상민님 #6197: «데스크탑 앱 기준 알림 가는 것들만»),
//  같은 조립을 푸시 쪽에 다시 적으면 한쪽만 고쳐지는 날 배너와 푸시가 서로 다른 것에 운다. 그래서 여기 한 벌로 뺐다.
//  판정·문구 본문은 notify-store.ts(무엇이 알림인가) · kit/client-core/notify.mjs(무엇을 띄우나)에 있고, 여기는 순서만 쥔다.
import { getMember } from "../org/store.js";
import { listMyNotifications, notifyText, type NotifyItem } from "./notify-store.js";
import { getNotifyPrefs, type NotifyPrefs } from "./notify-pref-store.js";
import { hereWorkspaceLabel } from "./notify-scope.js";
import type { NotifyWorkspace } from "./notify-bus.js";
import type { Viewer } from "./visibility.js";

export interface NotifyFeedPage {
  items: Array<NotifyItem & { text: { title: string; body: string } }>;
  /** 이 사람의 알림 설정 — 못 읽으면 null(받는 쪽은 기본값 = 전부 켜짐으로 본다). */
  prefs: NotifyPrefs | null;
  /** 이 피드가 어느 워크스페이스의 것인지(#4054). 못 읽으면 null. */
  workspace: NotifyWorkspace | null;
  now: string;
}

/**
 * 나에게 온 사람 알림 한 판.
 * @param me 받는 사람(구성원 아이디) — 빈 값이면 빈 판(신원 없이 남의 알림을 주는 길을 두지 않는다)
 * @param viewer 공개범위 판정 주체(#1291 규약 — 요청이면 그 신원, 푸시 스윕이면 받는 사람 자신)
 */
export async function notifyFeedFor(me: string, opts: { since?: string | null; limit?: number }, viewer: Viewer | undefined): Promise<NotifyFeedPage> {
  if (!me) return { items: [], prefs: null, workspace: null, now: new Date().toISOString() };
  // 멘션 표기는 이름으로도 쓰인다(`@장원준`) — 화면과 같은 규칙을 보려면 표시 이름이 필요하다.
  let displayName: string | null = null;
  try { displayName = (await getMember(me))?.display_name ?? null; } catch { /* 못 읽어도 아이디 멘션은 잡힌다 */ }
  const items = await listMyNotifications(me, { since: opts.since ?? null, limit: opts.limit, displayName }, viewer);
  // 문구를 서버가 붙여 보낸다 — 앱·화면이 각자 문장을 조립하면 같은 사건이 자리마다 다르게 읽힌다.
  //  설정도 함께 싣는다(#1842): 앱은 이 폴링에서 받은 값을 캐시로 쓰므로 왕복이 하나 더 늘지 않는다.
  const prefs = await getNotifyPrefs(me).catch(() => null);
  //  #4054 — 이 피드가 어느 워크스페이스의 것인지. 앱이 폴링·사람 알림 배너 윗줄에 이름을 적는다(실시간 스트림은 사건마다 싣는다).
  const workspace = await hereWorkspaceLabel().catch(() => null);
  return { items: items.map((it) => ({ ...it, text: notifyText(it) })), prefs, workspace, now: new Date().toISOString() };
}
