// 시험용 앱 서버(#6759). 같은 코드를 게이트웨이 안과 따로 띄운 서버에서 돌려 답을 견준다(scripts/app-server-two-ways.test.mjs). 배포에는 싣지 않는다.
import type { CreateAppServer } from "../../../../public/sdk/lively-server.mjs";
import { cleanTitle } from "../shared/title.js";

const createApp: CreateAppServer = (lively) => ({
  routes: [
    { method: "GET", path: "/notes", handle: (req) => ({ q: req.query.q ?? null, by: req.member?.id ?? null }) },
    { method: "GET", path: "/notes/new", handle: () => ({ title: "" }) },
    { method: "GET", path: "/notes/:id", handle: (req) => {
      if (req.params.id === "none") throw lively.error(404, "그런 메모가 여기 없네요", { id: req.params.id });
      return { id: req.params.id, path: req.path };
    } },
    { method: "POST", path: "/notes", handle: async (req) => {
      const title = cleanTitle((req.body as { title?: unknown } | undefined)?.title);
      if (!title) throw lively.error(400, "제목이 필요합니다");
      return Response.json({ title }, { status: 201, headers: { "x-note": "made" } });
    } },
    { method: "DELETE", path: "/notes/:id", handle: () => undefined },
    { method: "GET", path: "/file", handle: () => new Response(new Uint8Array([0, 1, 2, 255]), { headers: { "content-type": "application/octet-stream" } }) },
    { method: "GET", path: "/headers", handle: (req) => ({ cookie: req.headers.cookie ?? null, authorization: req.headers.authorization ?? null, claimed: req.headers["x-lively-member"] ?? null, probe: req.headers["x-probe"] ?? null }) },
    { method: "GET", path: "/broken", handle: () => { throw new Error("secret: 사용자 없음"); } },   // 코어 라우터는 «없음» 을 404 로 바꾼다 — 앱에서는 500
    { method: "GET", path: "/down", handle: () => { throw lively.error(503, "잠시 뒤 다시 해 주세요"); } },
    { method: "GET", path: "/cookies", handle: () => new Response("ok", { headers: [["set-cookie", "a=1"], ["set-cookie", "b=2"]] }) },
  ],
});
export default createApp;
