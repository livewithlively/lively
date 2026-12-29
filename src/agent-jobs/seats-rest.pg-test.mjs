// 동시 실행 수를 누가 정하나(#6830) — 진짜 Express 길로 본다. 매니지드와 같은 꼴이다: 라우터가 붙이는 테넌트 헤더로 워크스페이스가 열리고, 계정 서버의 호출만 증명을 하나 더 싣는다.
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-jobs/seats-rest.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  이게 틀리면: 고객이 우리 서버의 자리를 늘리거나, 운영이 정한 값이 모두 거절된다. 칸마다의 규칙은 store.pg-test.mjs 의 J7 · J8 이, 증명의 식은 tenant-context.test.ts 가 본다.
import http from "node:http";
import express from "express";
import { flowTest, J } from "../messenger/test-world.mjs";

await flowTest("seats", async ({ chk, T1, T2 }) => {
  const at = (p) => import(new URL(`../../dist/${p}`, import.meta.url).href);
  const { registerWebUi } = await at("web.js"), { tenantContextMiddleware } = await at("org/tenant-middleware.js"), { OPERATOR_HEADER, operatorProof } = await at("org/tenant-context.js");
  const SECRET = process.env.LIVELY_TENANT_HEADER_SECRET, WANT = { max_running: 8, max_running_per_member: 3, max_running_per_service_seat: 8 };
  //  운영 계정의 이름으로 만든 토큰 — 계정 서버도, 그 이름으로 토큰을 만든 고객 관리자도 같은 사람으로 들어온다.
  const admin = { userId: "admin", email: "", scopes: ["items", "context", "memory", "admin", "runtime"], projects: ["*"], tokenSource: "db" };
  const app = express(); app.use(express.json()); app.use(tenantContextMiddleware());
  registerWebUi(app, { verifyAccessToken: async (token) => { if (token !== "tok") throw new Error("bad token"); return { token, clientId: "x", scopes: admin.scopes, expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: admin }; } });
  const server = http.createServer(app); await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const call = async (t, extra = {}, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/agent-job-limits`, { method: body ? "POST" : "GET", body: body && J(body),
      headers: { authorization: "Bearer tok", "content-type": "application/json", "x-lvly-tenant-auth": SECRET, "x-lvly-tenant": t.slug, "x-lvly-tenant-id": t.id, ...extra } });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const seats = async (t) => (await call(t)).json?.policy?.max_running, proof = operatorProof(SECRET, T1.id);
  try {
    const no = await call(T1, {}, WANT);
    chk("S1 ★ 고객의 요청 — 라우터가 붙인 헤더와 운영 계정 이름의 토큰이 있어도 바꾸지 못한다", no.status === 403 && no.json?.code === "seats_by_lively" && (await seats(T1)) === 5, no);
    const forged = [await call(T1, { [OPERATOR_HEADER]: SECRET }, WANT), await call(T1, { [OPERATOR_HEADER]: "admin" }, WANT), await call(T1, { [OPERATOR_HEADER]: operatorProof(SECRET, T2.id) }, WANT)];
    chk("S2 ★ 지어낸 증명과 다른 워크스페이스의 증명으로도 못 바꾼다", forged.every((r) => r.status === 403) && (await seats(T1)) === 5, forged.map((r) => r.status));
    const yes = await call(T1, { [OPERATOR_HEADER]: proof }, WANT), mine = await seats(T1), other = await seats(T2);
    chk("S3 ★ 계정 서버의 호출은 그 워크스페이스의 값만 바꾼다", yes.status === 200 && yes.json?.seats_by === "lively" && mine === 8 && other === 5, { status: yes.status, by: yes.json?.seats_by, mine, other });
  } finally { await new Promise((ok) => server.close(ok)); }
});
