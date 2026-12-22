// #6759 — 같은 앱 서버 코드를 게이트웨이 안(함수로 바로)과 따로 띄운 서버($PORT)에서 돌려, 같은 요청에 같은 답이 오는지 견준다.
//  앱 코드는 apps/fixtures/notes 하나다. 게이트웨이 쪽은 제품이 쓰는 그 길(dist/apps/builtin-routes.js)로 걸고, 다른 쪽은 커스텀 앱이 쓰는 SDK 의 명령으로 띄운다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import express from "express";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { mountAppRoutes } = await import(pathToFileURL(path.join(root, "dist/apps/builtin-routes.js")).href);
const { HttpError } = await import(pathToFileURL(path.join(root, "dist/http-error.js")).href);
const MEMBER = "홍길동";
const USER = { userId: MEMBER, email: "someone@example.com", scopes: [], projects: [] };

/** [이름, 메서드, 주소, 본문?, 머리글?] */
const CASES = [
  ["목록 · 사람 · 물음표 뒤의 값", "GET", "/notes?q=%ED%95%9C%EA%B8%80&q=2"],
  ["먼저 적은 고정 주소", "GET", "/notes/new"],
  ["주소 속 값(한글)", "GET", "/notes/%EA%B0%80%EB%82%98"],
  ["끝의 빗금", "GET", "/notes/7/"],
  ["앱이 정한 오류 · 함께 실은 값", "GET", "/notes/none"],
  ["만들기 201 · 머리글", "POST", "/notes", { title: "  첫   메모 " }],
  ["본문 없이 만들기", "POST", "/notes"],
  ["JSON 이 아닌 본문은 앱에 닿지 않는다", "POST", "/notes", "title=x", { "content-type": "text/plain" }],
  ["답 없음 204", "DELETE", "/notes/7"],
  ["바이트", "GET", "/file"],
  ["로그인 값은 앱에 주지 않는다", "GET", "/headers", undefined, { cookie: "sid=1", authorization: "Bearer x", "x-probe": "1" }],
  ["모르는 오류는 500 이고 글이 새지 않는다", "GET", "/broken"],
  ["앱이 정한 500 대", "GET", "/down"],
  ["쿠키 둘", "GET", "/cookies"],
  ["HEAD 는 GET 라우트가 받는다", "HEAD", "/notes/7"],
  ["JSON 과 이름이 비슷한 형식", "POST", "/notes", '{"title":"x"}', { "content-type": "application/json-patch+json" }],
];

function call(port, prefix, [, method, url, body, headers = {}]) {
  const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: "127.0.0.1", method, path: prefix + url, headers: {
      ...(data ? { "content-type": "application/json", "content-length": data.length } : {}), "x-lively-member": encodeURIComponent(MEMBER), ...headers,
    } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c)).on("end", () => resolve({
        status: res.statusCode, type: res.headers["content-type"] ?? null, note: res.headers["x-note"] ?? null, cookies: res.headers["set-cookie"] ?? null, cache: res.headers["cache-control"], body: Buffer.concat(chunks).toString("latin1"),
      }));
    });
    req.on("error", reject).end(data);
  });
}

const dir = mkdtempSync(path.join(tmpdir(), "lively-two-ways-"));
let child, gateway;
test.after(async () => {
  if (child && child.exitCode === null) await new Promise((r) => { child.once("exit", r); child.kill(); });   // 윈도우는 도는 프로세스의 폴더를 못 지운다
  gateway?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("같은 앱 서버가 두 자리에서 같은 답을 한다", async (t) => {
  await build({ entryPoints: ["server/index.ts", "shared/title.ts"].map((f) => path.join(root, "apps/fixtures/notes", f)), outdir: dir, outbase: path.join(root, "apps/fixtures/notes"), format: "esm" });
  cpSync(path.join(root, "public/sdk/lively-server.mjs"), path.join(dir, "lively-server.mjs"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));

  // 커스텀 앱의 길 — 앱 프로젝트가 쓰는 시작 명령 그대로. 포트는 비어 있는 것을 받는다(PORT=0).
  child = spawn(process.execPath, ["lively-server.mjs", "server/index.js"], { cwd: dir, env: { ...process.env, PORT: "0", LIVELY_APP_ID: "notes", LIVELY_GUARD_KEY: "" }, stdio: ["ignore", "pipe", "pipe"] });
  const alone = await new Promise((resolve, reject) => {
    let out = "", err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.stdout.on("data", (d) => { out += d; const line = out.split("\n").find((l) => l.includes('"port"')); if (line) resolve(JSON.parse(line).port); });
    child.on("exit", (code) => reject(new Error(`앱 서버가 뜨지 않았다(${code}): ${err}`)));
  });

  // 기본 앱의 길 — 게이트웨이의 전역 JSON 파서 뒤에 건다.
  const create = (await import(pathToFileURL(path.join(dir, "server/index.js")).href)).default;
  const lively = { app: "notes", log: { info() {}, warn() {}, error() {} }, error: (status, message, body) => new HttpError(status, message, { body }) };
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  mountAppRoutes(app, [{ id: "notes", server: create(lively) }], { auth: () => [(_q, _s, next) => next()], user: () => USER });
  app.get("/api/ui/app/notes/elsewhere", (_q, s) => s.json({ from: "종전 라우터" }));
  gateway = app.listen(0, "127.0.0.1");
  await new Promise((r) => gateway.once("listening", r));
  const inside = gateway.address().port;

  for (const c of CASES) await t.test(c[0], async () => {
    const [a, b] = await Promise.all([call(inside, "/api/ui/app/notes", c), call(alone, "", c)]);
    if (c[2] === "/headers") {
      //  앞단이 붙인 신원은 따로 띄운 앱에만 간다(lively-db.mjs 가 읽는다). 게이트웨이 안에서는 지어낸 값이라 앱이 보지 못한다.
      const [x, y] = [a, b].map((r) => JSON.parse(r.body));
      assert.deepEqual([x.claimed, y.claimed], [null, encodeURIComponent(MEMBER)]);
      a.body = b.body = JSON.stringify({ ...x, ...y, claimed: null });
    }
    assert.deepEqual(a, b);
    if (c[2] === "/broken") assert.ok(a.status === 500 && !a.body.includes("secret"), a.body);
    if (c[2] === "/cookies") assert.deepEqual(a.cookies, ["a=1", "b=2"]);
    if (c[2] === "/headers") assert.deepEqual(JSON.parse(a.body), { cookie: null, authorization: null, claimed: null, probe: "1" });
    if (c[2].startsWith("/notes?q")) assert.deepEqual(JSON.parse(Buffer.from(a.body, "latin1").toString("utf8")), { q: "한글", by: MEMBER });
    if (c[1] === "POST" && c[3]?.title) assert.deepEqual([a.status, a.note], [201, "made"]);
  });

  await t.test("점 두 개는 주소 속 값이 아니다(없는 주소의 글은 띄우는 쪽마다 다르다)", async () => {
    const c = ["", "GET", "/notes/.."];
    assert.deepEqual([(await call(inside, "/api/ui/app/notes", c)).status, (await call(alone, "", c)).status], [404, 404]);
  });
  await t.test("앱에 없는 주소는 종전 라우터가 받는다", async () => {
    assert.equal((await call(inside, "/api/ui/app/notes", ["", "GET", "/elsewhere"])).status, 200);
  });
});

test("사람을 읽는 규칙이 lively-db.mjs 와 같다(열쇠가 있으면 열쇠부터 맞춘다)", async () => {
  const [{ memberOf, requestOf }, { livelyMember }] = await Promise.all(["lively-server.mjs", "lively-db.mjs"].map((f) => import(pathToFileURL(path.join(root, "public/sdk", f)).href)));
  const had = process.env.LIVELY_GUARD_KEY;
  try {
    for (const key of ["", "k1"]) for (const headers of [{}, { "x-lively-member": encodeURIComponent(MEMBER) }, { "x-lively-member": "a", "x-lively-guard-key": "k1" }, { "x-lively-member": "a", "x-lively-guard-key": "k2" }]) {
      process.env.LIVELY_GUARD_KEY = key;
      const member = memberOf(headers), asked = { method: "GET", url: "/", headers, params: {}, body: undefined, member };
      assert.equal(member?.id, livelyMember({ headers })?.id, JSON.stringify({ key, headers }));
      assert.deepEqual(livelyMember(requestOf({ ...asked, guarded: true })), livelyMember({ headers }), "따로 띄운 앱은 건네받은 요청으로도 같은 사람을 읽는다");
      assert.equal(livelyMember(requestOf(asked)), null, "게이트웨이 안에서는 머리글로 사람을 읽을 수 없다");
    }
  } finally { if (had === undefined) delete process.env.LIVELY_GUARD_KEY; else process.env.LIVELY_GUARD_KEY = had; }
});

test("로그인을 통과하지 못하면 앱 함수가 불리지 않는다", async () => {
  let ran = 0;
  const app = express();
  mountAppRoutes(app, [{ id: "x", server: { scope: "memory", routes: [{ method: "GET", path: "/a", handle: () => { ran++; return {}; } }] } }], {
    auth: (scope) => [(_q, res) => { res.status(401).json({ scope }); }], user: () => USER,
  });
  const s = app.listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  try {
    const r = await call(s.address().port, "/api/ui/app/x", ["", "GET", "/a"]);
    assert.deepEqual([r.status, JSON.parse(r.body), ran], [401, { scope: "memory" }, 0]);
  } finally { s.close(); }
});
