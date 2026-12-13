// app-links.mjs 의 타입 — 함수 본문은 app-links.mjs 하나뿐이다.

export declare function isInAppUrl(url: unknown, cfg: { cloudUrl: string; accountUrl?: string }): boolean;
export declare function inAppHosts(cfg: { cloudUrl: string; accountUrl?: string }): string[];
