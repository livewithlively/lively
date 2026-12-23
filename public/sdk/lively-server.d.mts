// lively-server.mjs 의 타입(#6759). 앱 프로젝트에 lively-server.mjs 옆에 두면 TypeScript 가 읽는다.
import type { Server } from "node:http";

export declare const LIVELY_SERVER_SDK_VERSION: string;

/** 앱을 부른 사람. 이름과 얼굴은 화면에서 lively.people() 로 그린다. */
export interface AppMember { readonly id: string }

/** 앱이 받는 요청. 게이트웨이 안에서 돌든 따로 띄운 서버에서 돌든 같은 모양이다. */
export interface AppRequest {
  readonly method: string;
  /** 앱 안의 경로(라우트의 path 와 같은 기준). */
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  /** 물음표 뒤의 값. 같은 이름이 여럿이면 첫째. */
  readonly query: Readonly<Record<string, string>>;
  /** 소문자 이름. 로그인 값(authorization · cookie …)은 없다. x-lively-* 는 따로 띄운 앱에만 있고 lively-db.mjs 가 읽는다 — 앱은 req.member 를 쓴다. */
  readonly headers: Readonly<Record<string, string>>;
  /** 읽은 JSON 본문(객체나 배열). 본문이 없거나 JSON 이 아니면 undefined. */
  readonly body: unknown;
  readonly member: AppMember | null;
}

/** 라우트 하나. 값을 돌려주면 200 JSON, undefined 면 204, 표준 Response 면 그대로다. */
export interface AppRoute<R extends AppRequest = AppRequest> {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** "/notes/:id" 꼴. 적은 순서대로 찾는다. */
  readonly path: string;
  handle(req: R): unknown;
}

export interface AppLog {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

/** 서버 코드가 받는 손잡이. 기본 앱은 여기에 코어 기능이 더 붙는다(라이블리 레포 src/apps/builtin-contract.ts). */
export interface ServerLively {
  /** 이 앱의 id. */
  readonly app: string;
  readonly log: AppLog;
  /** 상태를 정해 던질 오류: `throw lively.error(404, "없는 메모입니다")`. */
  error(status: number, message: string, body?: Record<string, unknown>): Error;
}

export interface AppServer<R extends AppRequest = AppRequest> { readonly routes?: readonly AppRoute<R>[] }

/** `server/index` 가 기본으로 내보내는 함수. */
export type CreateAppServer = (lively: ServerLively) => AppServer | Promise<AppServer>;

/** 앱 서버를 $PORT 로 띄운다. */
export declare function serve(createApp: CreateAppServer, opts?: { app?: string; port?: number; host?: string }): Promise<Server>;

// ── 아래는 앱을 띄우는 쪽(serve · 게이트웨이)이 쓴다 ──
export interface CompiledRoute<R extends AppRequest = AppRequest> { readonly method: string; readonly parts: readonly string[]; readonly route: AppRoute<R> }
export interface AppAnswer { readonly status: number; readonly headers: Record<string, string | string[]>; readonly body: Buffer | null }
export declare function appError(status: number, message: string, body?: Record<string, unknown>): Error;
export declare function routesOf<R extends AppRequest>(app: AppServer<R>): CompiledRoute<R>[];
export declare function matchRoute<R extends AppRequest>(routes: readonly CompiledRoute<R>[], method: string, url: string): { route: AppRoute<R>; params: Record<string, string> } | null;
export declare function requestOf(i: { method: string; url: string; headers: Record<string, string | string[] | undefined>; params: Record<string, string>; body: unknown; member: AppMember | null; guarded: boolean }): AppRequest;
export declare function answerOf<R extends AppRequest>(route: AppRoute<R>, req: R, log: AppLog): Promise<AppAnswer>;
export declare function memberOf(headers: Record<string, string | string[] | undefined>, guardKey?: string): AppMember | null;
