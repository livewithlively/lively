// push.mjs 의 타입 — 함수 본문은 push.mjs 하나뿐이다.
import type { NotifyEvent, NotifyKind } from "./notify.mjs";

export declare const PUSH_CONTRACT: number;
export declare const PUSH_KEY_MAX: number;

/** 알림 한 통 — 게이트웨이가 짓고 계정 서버가 옮긴다. */
export interface PushAlert {
  v: number;
  key: string;
  kind: NotifyKind;
  /** 그 워크스페이스 안에서 열 화면 해시(`#/…`). 모르면 null — 앱은 그 워크스페이스만 연다. */
  target: string | null;
  /** 휴대폰 알림센터에서 묶는 열쇠(워크스페이스 slug). */
  thread: string | null;
  apple: { title: string; subtitle?: string; body: string };
  android: { title: string; body: string };
}

export declare function pushAlertOf(event: NotifyEvent | null | undefined): PushAlert | null;
export declare function cleanPushAlert(raw: unknown): PushAlert | null;
export declare function pushTapUrl(data: unknown, cfg: { cloudUrl: string; accountUrl?: string }): string | null;
