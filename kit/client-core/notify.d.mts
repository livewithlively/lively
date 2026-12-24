// notify.mjs 의 타입 — 서버(src/push, TypeScript)가 이 파일로 같은 함수를 부른다. 함수 본문은 notify.mjs 하나뿐이다.

export type NotifyKind = "session_waiting" | "session_done" | "person";

export declare const NOTIFY: { readonly WAITING: "session_waiting"; readonly DONE: "session_done"; readonly PERSON: "person" };
export declare const NOTIFY_DEFAULTS: Record<NotifyKind, boolean>;
export declare const MAX_BANNERS: number;
export declare const WS_NAME_MAX: number;
export declare const SEEN_MAX: number;
export declare const HASH_RE: RegExp;

/** 사람의 알림 설정 — 종류별 on/off(모르는 키는 무시된다). */
export type NotifyPrefsLike = Partial<Record<NotifyKind, boolean>> & Record<string, unknown>;

export interface WsLabel {
  slug: string;
  name: string;
  current: boolean;
  via: "same" | "header" | "enter";
  enter?: string;
  url?: string;
}

export interface WsLabelInput {
  slug?: unknown;
  name?: unknown;
  current?: unknown;
  via?: unknown;
  enter?: unknown;
  url?: unknown;
}

/** 배너 · 푸시가 쓰는 사건 하나. */
export interface NotifyEvent {
  kind: NotifyKind;
  id?: string | null;
  key?: string;
  name?: string;
  link?: string | null;
  title?: string;
  body?: string;
  ws?: WsLabel | WsLabelInput | null;
}

export interface Banner { title: string; subtitle?: string; body: string }

export interface SessionSnapshot { id: string; name: string; awaiting: boolean; working: boolean; helper?: boolean; machine?: boolean }

/** 실시간 스트림이 싣는 세션 전이(서버 notify-bus 의 NotifySessionEvent 와 같은 모양). */
export interface StreamSessionInput {
  type: string;
  id: string;
  name?: string;
  prev?: string | null;
  phase: string;
  key?: string;
  ws?: WsLabel | WsLabelInput | null;
}

/** 사람 알림 피드의 한 줄(서버 notify_feed 의 items + text). */
export interface PersonFeedItem {
  key: string;
  link?: string | null;
  text?: { title?: string; body?: string } | null;
  [k: string]: unknown;
}

export declare function sessionNotifyName(id: string, ...candidates: (string | null | undefined)[]): string;
export declare function snapshotSessions(sessions: unknown): Map<string, SessionSnapshot>;
export declare function diffSessions(prev: Map<string, SessionSnapshot> | null, next: Map<string, SessionSnapshot>, prefs?: NotifyPrefsLike | null, ws?: WsLabelInput | null): NotifyEvent[];
export declare function wsLabelOf(raw: unknown): WsLabel | null;
export declare function bannerFor(event: NotifyEvent, platform?: string): Banner;
export declare function digestFor(events: NotifyEvent[], platform?: string): Banner;
export declare function planBanners(events: NotifyEvent[], max?: number, platform?: string): Array<Banner & { event: NotifyEvent | null }>;
export declare function sessionHash(id: unknown): string | null;
export declare function pickPersonEvents(items: unknown, seen: Set<string> | null, prefs?: NotifyPrefsLike | null, ws?: WsLabelInput | null): NotifyEvent[];
export declare function rememberSeen(seen: Set<string>, events: Array<{ key?: string }>, max?: number): Set<string>;
export declare function personLink(link: unknown): string | null;
export declare function planPersonBanners(events: NotifyEvent[], max?: number, platform?: string): Array<Banner & { event: NotifyEvent | null }>;
export declare function phaseEventKind(prev: string | null | undefined, phase: string): NotifyKind | null;
export declare function streamEvent(ev: StreamSessionInput | null | undefined, seen: Set<string> | null, prefs?: NotifyPrefsLike | null): (NotifyEvent & { id: string; key: string; name: string }) | null;
export declare function parseSse(buffer: string): { events: unknown[]; rest: string };
export declare function reconnectDelay(attempt: number): number;
export declare function stableStream(connectedMs: number): boolean;
export declare function enterUrlWith(enter: unknown, hash: unknown, cpOrigins: string[]): string | null;
export declare function tenantUrlWith(url: unknown, slug: unknown, hash: unknown, gatewayUrl: unknown): string | null;
