// lively-server — 라이블리 앱의 서버 입구(#6759). 앱은 `server/index` 에서 앱 서버를 만드는 함수 하나를 기본으로 내보낸다.
//  같은 함수를 두 자리에서 띄운다: 커스텀 앱은 아래 serve() 가 $PORT 서버로, 기본 앱은 게이트웨이가 자기 프로세스 안에서 부른다
//  (라이블리 레포 src/apps/builtin-routes.ts). 라우트 찾기 · 요청 모양 · 답 만들기는 이 파일 한 벌을 양쪽이 쓴다 — 그래서 답이 같다.
//  이 파일 하나를 앱 프로젝트에 넣는다(설치할 것 없음). 받는 곳: <게이트웨이>/ui/sdk/lively-server.mjs · 타입은 옆의 lively-server.d.mts.
//
//  쓰는 법:
//    // server/index.js
//    export default (lively) => ({
//      routes: [
//        { method: "GET", path: "/notes/:id", handle: async (req) => ({ id: req.params.id, by: req.member?.id ?? null }) },
//        { method: "POST", path: "/notes", handle: async (req) => {
//          if (!req.body?.title) throw lively.error(400, "제목이 필요합니다");
//          return Response.json({ title: req.body.title }, { status: 201 });
//        } },
//      ],
//    });
//    // package.json → "start": "node lively-server.mjs server/index.js"
//
//  답: 값을 돌려주면 200 JSON, 아무것도 돌려주지 않으면 204, 상태 · 머리글 · 파일을 정하려면 표준 Response 를 돌려준다.
//  오류: lively.error(상태, 글) 을 던지면 그 상태의 JSON { error } 다. 그 밖의 오류는 500 이고 글은 밖으로 나가지 않는다.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LIVELY_SERVER_SDK_VERSION = "1";
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const BODY_MAX = 1024 * 1024;   // 게이트웨이의 JSON 본문 상한과 같다
/** 앱에 주지 않는 머리글 — 로그인 값이다. 누가 불렀는지는 req.member 로 안다. */
const HIDDEN_HEADER = /^(?:authorization|proxy-authorization|cookie|x-api-key)$/;
/** 라이블리가 붙이는 머리글. 따로 띄운 앱에는 앞단이 남의 값을 지우고 다시 붙여 준다(lively-db.mjs 가 읽는다). 게이트웨이 안에는 그 앞단이 없어 브라우저가 지어낸 값일 수 있으므로 뺀다. */
const LIVELY_HEADER = /^x-(?:lively|lvly)-/;

/** 상태를 정해 던지는 오류. body 는 답에 함께 실을 값이다(error 칸은 늘 message 다). */
export function appError(status, message, body) {
  return Object.assign(new Error(message), { status, ...(body ? { body } : {}) });
}

const partsOf = (p) => p.split("/").filter(Boolean);
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** 앱 서버의 라우트 표를 읽어 둔다. 모양이 틀리거나 같은 자리가 둘이면 던진다(뜰 때 알게). */
export function routesOf(app) {
  const seen = new Set();
  return (app?.routes ?? []).map((r) => {
    if (!METHODS.has(r?.method) || typeof r.path !== "string" || !r.path.startsWith("/") || typeof r.handle !== "function") {
      throw new Error(`라우트는 { method, path: "/…", handle } 꼴이어야 합니다: ${r?.method} ${r?.path}`);
    }
    const key = `${r.method} /${partsOf(r.path).map((s) => (s.startsWith(":") ? ":" : s)).join("/")}`;
    if (seen.has(key)) throw new Error(`같은 라우트가 둘입니다: ${r.method} ${r.path}`);
    seen.add(key);
    return { method: r.method, parts: partsOf(r.path), route: r };
  });
}

/** 적은 순서대로 찾는다. 없으면 null. HEAD 는 GET 라우트가 받는다(본문은 node 가 뺀다). */
export function matchRoute(routes, method, url) {
  const got = partsOf(new URL(url, "http://app.invalid").pathname).map(decode);
  const want = method === "HEAD" ? "GET" : method;
  for (const { method: m, parts, route } of routes) {
    if (m !== want || parts.length !== got.length) continue;
    const params = {};
    if (parts.every((p, i) => (p.startsWith(":") ? ((params[p.slice(1)] = got[i]), true) : p === got[i]))) return { route, params };
  }
  return null;
}

/** 앱이 받는 요청. url 은 경로와 물음표 뒤, body 는 읽은 JSON(없으면 undefined). */
export function requestOf({ method, url, headers, params, body, member, guarded }) {
  const u = new URL(url, "http://app.invalid");
  const query = {};
  for (const [k, v] of u.searchParams) if (!(k in query)) query[k] = v;
  const shown = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined && !HIDDEN_HEADER.test(k) && (guarded || !LIVELY_HEADER.test(k))) shown[k] = Array.isArray(v) ? v.join(", ") : String(v);
  return { method, path: u.pathname, params, query, headers: shown, body, member };
}

const json = (status, value) => ({ status, headers: { "content-type": "application/json; charset=utf-8" }, body: Buffer.from(JSON.stringify(value), "utf8") });

/** 라우트를 부르고 답을 만든다. 상태를 정하지 않은 오류는 500 이고 글을 밖으로 내지 않는다. 500 대는 모두 log 에 남긴다. */
export async function answerOf(route, req, log) {
  let out;
  try { out = await route.handle(req); }
  catch (e) {
    const known = Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599;
    if (!known || e.status >= 500) log.error("요청 처리 실패", { method: req.method, path: req.path, error: String(e?.stack ?? e), ...(e?.cause ? { cause: String(e.cause?.stack ?? e.cause) } : {}) });
    return known ? json(e.status, { ...(e.body ?? {}), error: e.message }) : json(500, { error: "internal_error" });
  }
  if (out instanceof Response) return { status: out.status, headers: { ...Object.fromEntries(out.headers), ...(out.headers.has("set-cookie") ? { "set-cookie": out.headers.getSetCookie() } : {}) }, body: Buffer.from(await out.arrayBuffer()) };
  return out === undefined ? { status: 204, headers: {}, body: null } : json(200, out);
}

/** 검사 층이 붙인 사람 머리글 → { id }. lively-db.mjs livelyMember 와 같은 규칙이다(열쇠가 있으면 열쇠부터 맞춘다). */
export function memberOf(headers, guardKey = process.env.LIVELY_GUARD_KEY ?? "") {
  if (guardKey) {
    const got = Buffer.from(String(headers["x-lively-guard-key"] ?? ""), "utf8"), want = Buffer.from(guardKey, "utf8");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  }
  const id = headers["x-lively-member"];
  return typeof id === "string" && id ? { id: decode(id) } : null;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > BODY_MAX) throw appError(413, "본문이 너무 큽니다(1MB 까지)", { code: "body_too_large" });
    chunks.push(c);
  }
  if (!size || !/^application\/json\s*(?:;|$)/i.test(String(req.headers["content-type"] ?? ""))) return undefined;
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* 아래에서 거절한다 */ }
  if (typeof body !== "object" || body === null) throw appError(400, "본문을 JSON 으로 읽지 못했습니다", { code: "bad_body" });   // 객체 · 배열만 — 게이트웨이의 파서와 같다
  return body;
}

/** 앱 서버를 $PORT 로 띄운다. 듣기 시작한 node 서버를 돌려준다. */
export async function serve(createApp, { app = process.env.LIVELY_APP_ID ?? "app", port = Number(process.env.PORT ?? 8080), host } = {}) {
  const plain = (_key, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v);   // JSON 은 오류를 {} 로 적는다
  const write = (level) => (message, detail) => console[level](JSON.stringify({ level, app, message, ...(detail === undefined ? {} : { detail }) }, plain));
  const lively = { app, log: { info: write("info"), warn: write("warn"), error: write("error") }, error: appError };
  const routes = routesOf(await createApp(lively));
  const server = createServer(async (req, res) => {
    let out;
    try {
      const hit = matchRoute(routes, req.method, req.url);
      if (!hit) out = json(404, { error: "없는 주소입니다" });
      else out = await answerOf(hit.route, requestOf({ method: req.method, url: req.url, headers: req.headers, params: hit.params, body: await readJson(req), member: memberOf(req.headers), guarded: true }), lively.log);
    } catch (e) {
      if (e?.status) out = json(e.status, { ...(e.body ?? {}), error: e.message });
      else { lively.log.error("요청 처리 실패", { path: req.url?.split("?")[0], error: String(e?.stack ?? e) }); out = json(500, { error: "internal_error" }); }
    }
    res.writeHead(out.status, { "cache-control": "no-store", ...out.headers });
    res.end(out.body);
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const entry = process.argv[2];
  if (!entry) { console.error("쓰는 법: node lively-server.mjs <앱 서버 파일>"); process.exit(2); }
  const mod = await import(pathToFileURL(path.resolve(entry)).href);
  if (typeof mod.default !== "function") { console.error(`${entry} 가 앱 서버를 만드는 함수를 기본으로 내보내지 않았습니다`); process.exit(2); }
  const server = await serve(mod.default);
  console.log(JSON.stringify({ level: "info", message: "앱 서버가 떴습니다", port: server.address().port }));
}
