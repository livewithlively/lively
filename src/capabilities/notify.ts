// 나에게 온 알림 (#1842) — 데스크톱 앱이 OS 배너를 띄우기 위해 부르는 단일 창구.
//  판정·문구는 전부 v6/notify-store.ts 에 있다(머리말에 "무엇이 알림인가"의 정의). 여기선 신원·페이지만 맡는다.
//  scope=memory — 프로젝트·댓글 축과 같다. 남의 알림은 어떤 인자로도 조회되지 않는다(수신자는 bearer 신원 고정).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { viewerOf } from "./principal.js";
import { getNotifyPrefs, setNotifyPrefs, NOTIFY_KINDS } from "../v6/notify-pref-store.js";
import { notifyFeedFor } from "../v6/notify-feed.js";

const notifyFeedInput = {
  since: z.string().optional().describe("이 시각 이후만(ISO 8601). 없으면 최근 24시간 — 앱이 처음 켜졌을 때 과거가 쏟아지지 않게 한다."),
  limit: z.number().int().min(1).max(200).optional().describe("최대 건수(기본 100)"),
};
type NotifyFeedInput = z.infer<z.ZodObject<typeof notifyFeedInput>>;

const notifyFeed: Capability = {
  name: "notify_feed",
  title: "나에게 온 알림",
  description: "사람이 나를 지목해서 한 행위만(멘션·댓글). since 이후 새로 생긴 것. AI 작업 로그·필드 변경·담당 지정은 알림이 아니라 제외된다.",
  scope: "memory",
  input: notifyFeedInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/notify/feed"],
      parse: (req: any) => ({
        since: req.query?.since ? String(req.query.since) : undefined,
        limit: req.query?.limit ? Number(req.query.limit) : undefined,
      }) }],
  },
  handler: async (input: NotifyFeedInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    const me = ctx?.actor ?? user?.userId ?? "";
    if (!me) return { items: [], now: new Date().toISOString() };
    //  #6197 — 조립은 v6/notify-feed.ts 한 벌이다. 휴대폰 푸시(src/push)가 같은 함수로 «데스크톱에 뜨는 사람 알림» 을 고른다.
    //   첫 폴은 콜드스타트라 어차피 배너를 만들지 않아, 그때 설정 기본값을 쓰는 것이 무해하다.
    return notifyFeedFor(me, { since: input.since ?? null, limit: input.limit }, viewerOf(user));
  },
};

// ── 알림 설정 (#1842) — 사람 단위. 웹 [내 정보 ▸ 알림]과 데스크톱 앱이 같은 값을 본다. ──
const notifyPrefsGet: Capability = {
  name: "notify_prefs",
  title: "내 알림 설정",
  description: "어떤 순간에 알림을 받을지(확인 대기·작업 완료·사람이 나를 부를 때). 기기가 아니라 사람 단위로 저장된다.",
  scope: "memory",
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/me/notify-prefs"], parse: () => ({}) }] },
  handler: async (_input: unknown, user: LivelyUser, ctx?: CapabilityCtx) => ({
    prefs: await getNotifyPrefs(ctx?.actor ?? user?.userId ?? ""),
  }),
};

const notifyPrefsSetInput = {
  ...(Object.fromEntries(NOTIFY_KINDS.map((k) => [k, z.boolean().optional()])) as Record<string, z.ZodOptional<z.ZodBoolean>>),
  //  #4769 앱마다 on/off — `{ apps: { talk: false } }`. 보낸 앱만 바뀐다(true 면 그 앱의 끔이 풀린다).
  apps: z.record(z.boolean()).optional().describe("앱 id → 받을지(false = 이 앱의 알림을 끈다). 보낸 앱만 바뀐다"),
};

const notifyPrefsSet: Capability = {
  name: "notify_prefs_set",
  title: "내 알림 설정 저장",
  description: "알림 종류별 on/off · 앱마다 on/off(apps). 보낸 항목만 바뀐다(부분 갱신).",
  scope: "memory",
  mutates: true,
  input: notifyPrefsSetInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/notify-prefs"], parse: (req: any) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => ({
    prefs: await setNotifyPrefs(ctx?.actor ?? user?.userId ?? "", input as Parameters<typeof setNotifyPrefs>[1]),
  }),
};

export const notifyCapabilities: Capability[] = [notifyFeed, notifyPrefsGet, notifyPrefsSet];
