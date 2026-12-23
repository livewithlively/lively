// 기본 앱의 라우트를 게이트웨이에 건다(#6759). 네트워크를 거치지 않고 앱의 함수를 바로 부른다.
//  라우트 찾기 · 요청 모양 · 답 만들기는 커스텀 앱이 쓰는 SDK(public/sdk/lively-server.mjs)와 한 벌이다.
import express from "express";
import { answerOf, matchRoute, requestOf, routesOf } from "../../public/sdk/lively-server.mjs";
import type { Scope } from "../capabilities/scopes.js";
import type { LivelyUser } from "../context.js";
import { wrap } from "../http/rest-util.js";
import type { BuiltinRequest } from "./builtin-contract.js";
import { appLog, type LoadedServer } from "./builtin-servers.js";

export interface RouteGate {
  /** 로그인과 권한을 보는 미들웨어(web.ts mw). */
  auth(scope: Scope | null): express.RequestHandler[];
  user(req: express.Request): LivelyUser;
}

/** JSON 본문이 왔나. express.json 은 본문이 없어도 {} 를 남기므로 머리글로 가른다. */
const hasJson = (req: express.Request): boolean => !!req.is("application/json") && req.headers["content-length"] !== "0";

const baseOf = ({ id, server }: LoadedServer): string => server.base ?? `/api/ui/app/${id}`;

/** 큰 본문을 받는 자리의 JSON 파서. 전역 1MB 파서보다 먼저 건다 — 먼저 읽은 쪽이 이긴다. */
export function mountAppBodies(app: express.Express, servers: readonly LoadedServer[]): void {
  for (const one of servers) for (const { path, limit, refuse } of one.server.bodies ?? []) {
    app.use(baseOf(one) + path, (req, res, next) => { const why = refuse(req); if (why === null) next(); else res.status(401).json({ error: why }); }, express.json({ limit }));
  }
}

export function mountAppRoutes(app: express.Express, servers: readonly LoadedServer[], gate: RouteGate): void {
  for (const { id, server } of servers) {
    const routes = routesOf<BuiltinRequest>(server);
    if (!routes.length) continue;
    const auth = gate.auth(server.scope ?? null);
    app.use(baseOf({ id, server }), (req, res, next) => {
      const hit = matchRoute(routes, req.method, req.url);
      if (!hit) { next(); return; }   // 같은 자리의 다른 주소는 종전 라우터가 받는다
      res.setHeader("Cache-Control", "no-store");   // 거절과 오류의 답까지
      const run = wrap(async () => {
        const user = gate.user(req);
        const base = requestOf({ method: req.method, url: req.url, headers: req.headers, params: hit.params, body: hasJson(req) ? req.body : undefined, member: { id: user.userId }, guarded: false });
        const own = Object.fromEntries((server.headers ?? []).flatMap((h) => { const v = req.headers[h]; return typeof v === "string" ? [[h, v]] : []; }));
        const out = await answerOf(hit.route, { ...base, headers: { ...base.headers, ...own }, user }, appLog(id));
        //  res.set 은 형식에 글자셋을 덧붙인다 — 앱이 정한 그대로 낸다. 길이를 알리지 않으면 압축기가 몇 바이트짜리 답도 압축한다.
        res.writeHead(out.status, { ...(out.body ? { "content-length": out.body.length } : {}), ...out.headers });
        res.end(out.body);
      });
      const step = (i: number): void => { const mw = auth[i]; if (mw) mw(req, res, (err?: unknown) => { if (err) next(err); else step(i + 1); }); else run(req, res, next); };
      step(0);
    });
  }
}
