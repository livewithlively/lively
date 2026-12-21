// 다리 — 웹훅 입구 POST /hooks/bridge/<id>. 바깥 서비스가 우리에게 밀어 넣는 자리라 **무인증**이다(그 서비스는 우리 토큰이 없다) —
//  인증 대신 다리마다의 검증 비밀(쿼리 토큰 · 머리 토큰 · HMAC 서명 — webhook/plan.verifyWebhook)과 분당 상한 · 본문 상한으로 막는다.
//
//  ⚠ 붙이는 자리(index.ts): 테넌트 미들웨어 **뒤**(매니지드 라우터가 워크스페이스 주소로 온 요청에 워크스페이스 머리를 붙인다 · 셀프호스트 다중 워크스페이스는
//   ?lvly_ws=<slug>) · 전역 express.json() **앞**(서명은 파싱 전 바이트로 잰다 — 전역 파서가 먼저 먹으면 검증이 늘 실패한다).
//  ⚠ 본문은 express.raw 로 읽는다 — req 의 data · end 이벤트를 직접 받으면 그 콜백에서 워크스페이스 컨텍스트(AsyncLocalStorage)가 사라진다
//   (2026-12-02 실측: 'end' 안에서 getStore() = null · express.json/raw 를 거친 뒤에는 남는다 — body-parser 가 이어 준다).
import express from "express";
import { logger } from "../../../log.js";
import { shortError } from "../plan.js";
import { liveBridgeDeps } from "../manager.js";
import { looksRelayed, RELAY_HEADER, relaySecret } from "../slack/http-plan.js";
import { WEBHOOK_BODY_MAX } from "./plan.js";
import { acceptWebhook, admitWebhook } from "./transport.js";

const firstOf = (v: unknown): string | undefined => (Array.isArray(v) ? (typeof v[0] === "string" ? v[0] : undefined) : typeof v === "string" ? v : undefined);

export function bridgeWebhookRouter(): express.Router {
  const router = express.Router();
  router.post("/:id",
    //  첫 문 — 본문을 읽기 전에: id 꼴이 아니면 404 · 워크스페이스 분당 상한을 넘으면 429(transport.ts «상한» 머리말).
    (req, res, next) => {
      const stop = admitWebhook(String(req.params.id ?? ""), Date.now(), looksRelayed(relaySecret(), { [RELAY_HEADER]: firstOf(req.headers[RELAY_HEADER]) }));
      if (stop) { res.status(stop.status).json(stop.body); return; }
      next();
    },
    express.raw({ type: () => true, limit: WEBHOOK_BODY_MAX }),
    async (req, res) => {
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = firstOf(v);
      const query: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.query ?? {})) query[k] = firstOf(v);
      try {
        const out = await acceptWebhook({ id: String(req.params.id ?? ""), rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), headers, query }, liveBridgeDeps());
        if (out.body === null) res.status(out.status).end(); else res.status(out.status).json(out.body);
      } catch (e) {
        logger.error({ bridge: req.params.id, err: shortError(e) }, "[bridge:webhook] 받기 실패");
        res.status(503).json({ error: "일시적으로 받을 수 없습니다 — 다시 보내 주세요" });
      }
    });
  //  본문 상한 · 깨진 본문 — express 기본 오류 화면(HTML) 대신 짧은 JSON.
  router.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    const e = err as { type?: string; status?: number };
    if (e?.type === "entity.too.large") { res.status(413).json({ error: `본문이 너무 큽니다(${WEBHOOK_BODY_MAX}바이트까지)` }); return; }
    if (e?.status && e.status >= 400 && e.status < 500) { res.status(e.status).json({ error: "본문을 읽지 못했습니다" }); return; }
    next(err);
  });
  return router;
}
