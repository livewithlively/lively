// account.mjs 의 타입 — 함수 본문은 account.mjs 하나뿐이다.

export declare function workspaceEnterRequest(raw: unknown, cloudOrigin: string): { id: string; hash: string | null } | null;
export declare function workspaceExchange(raw: unknown, cloudOrigin: string): { exchangeUrl: string; gatewayUrl: string; uiUrl: string } | null;
export declare function accountHomeNavigation(raw: unknown, cloudOrigin: string): boolean;
export declare function accountLoginNavigation(raw: unknown, cloudOrigins: string | string[]): boolean;
export declare function pickWorkspace(o?: {
  wanted?: string | null;
  last?: string | null;
  list?: Array<{ id: string; last_entered_at?: string | null }> | null;
}): { id: string; from: "wanted" | "last" | "only" | "recent" } | null;
export declare function parseLastWorkspace(text: unknown): { id: string; gateway: string | null } | null;
export declare function enterUrl(base: string, id: unknown, hash?: string | null): string | null;

export declare const APP_LINK_SCHEME: string;
export declare const MOBILE_LOGIN_PATH: string;
export declare const MOBILE_SESSION_PATH: string;
export declare const INSTALL_TOKEN_PATH: string;
export declare const INSTALL_REMOVE_PATH: string;
export declare const INSTALLATION_ID_RE: RegExp;
export declare const INSTALLATION_SECRET_RE: RegExp;

export declare function mobileLoginUrl(o: { base: string; challenge: string; state: string }): string | null;
export declare function parseAppLink(raw: unknown, scheme?: string):
  | { type: "auth"; code: string; state: string }
  | { type: "open"; ws: string | null }
  | null;
export declare function sameText(a: unknown, b: unknown): boolean;
