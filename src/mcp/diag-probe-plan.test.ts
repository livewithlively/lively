// 새로고침 진단 탐침이 자격을 어디로 싣나 (#5806, 순수 + 배선).
//
//  엣지 표:
//   T1 SigV4                      → 서버 주소 탐침 없음 · Gmail 진단도 없음(이름이 google-gmail 이어도) — AWS 비밀 키는 어디에도 싣지 않는다
//   T2 oauth                      → 서버 주소 탐침 없음 · google-gmail 이면 구글 고정 주소 진단만
//   T3 정적 토큰(비어 있음 · bearer) → 서버 주소 탐침(그 토큰은 연결 때 이미 같은 주소로 간다) · google-gmail 이면 Gmail 진단
//   T4 자격 없음                   → 아무 탐침도 없다
//   T5 배선 — 새로고침이 이 판정을 쓰고, 서버 주소 탐침은 그 판정의 url 일 때만 돈다(옛 조건 «gmail 이름 + 자격» 이 남아 있지 않다)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diagProbePlan } from "./mcp-proxy.js";

const SECRET = ["probe", "secret", "0123"].join("-");

test("T1 SigV4 — 아무 탐침도 없다", () => {
  assert.deepEqual(diagProbePlan({ name: "aws-docs", auth_mode: "sigv4" }, SECRET), { url: false, gmail: false });
  assert.deepEqual(diagProbePlan({ name: "google-gmail", auth_mode: "sigv4" }, SECRET), { url: false, gmail: false });
});

test("T2 oauth — 서버 주소 탐침 없음 · Gmail 은 구글 고정 주소 진단만", () => {
  assert.deepEqual(diagProbePlan({ name: "notion", auth_mode: "oauth" }, SECRET), { url: false, gmail: false });
  assert.deepEqual(diagProbePlan({ name: "google-gmail", auth_mode: "oauth" }, SECRET), { url: false, gmail: true });
});

test("T3 정적 토큰 — 서버 주소 탐침", () => {
  assert.deepEqual(diagProbePlan({ name: "acme", auth_mode: null }, SECRET), { url: true, gmail: false });
  assert.deepEqual(diagProbePlan({ name: "acme", auth_mode: "bearer" }, SECRET), { url: true, gmail: false });
  assert.deepEqual(diagProbePlan({ name: "google-gmail", auth_mode: "bearer" }, SECRET), { url: false, gmail: true });
});

test("T4 자격이 없으면 아무 탐침도 없다", () => {
  for (const auth_mode of [null, "bearer", "oauth", "sigv4"] as const) {
    assert.deepEqual(diagProbePlan({ name: "google-gmail", auth_mode }, null), { url: false, gmail: false }, String(auth_mode));
    assert.deepEqual(diagProbePlan({ name: "acme", auth_mode }, ""), { url: false, gmail: false }, String(auth_mode));
  }
});

test("T5 배선 — 새로고침이 이 판정을 쓴다", () => {
  const src = readFileSync(new URL("../../src/mcp/mcp-proxy.ts", import.meta.url).pathname.replace("/dist/", "/src/").replace("/src/src/", "/src/"), "utf8");
  const body = src.slice(src.indexOf("export async function refreshProxySnapshot"), src.indexOf("export { channelSystemOf }"));
  assert.ok(body.length > 500, "새로고침 본문을 찾았다(관측 장치)");
  assert.match(body, /const probe = diagProbePlan\(server, gwSecret\);/);
  assert.match(body, /if \(probe\.gmail\) \{/, "Gmail 쓰기 진단은 판정의 gmail 일 때만");
  assert.match(body, /if \(code === 403 && gwSecret && \(probe\.gmail \|\| probe\.url\)\) \{/, "403 진단은 판정이 허락할 때만");
  assert.doesNotMatch(body, /name === "google-gmail"/, "옛 조건(이름만 보고 자격을 싣는다)이 남아 있지 않다");
  //  서버 주소로 가는 탐침은 gmail 갈래의 else — 곧 probe.url 이다(판정이 gmail 이면 url 은 거짓)
  const i = body.indexOf("await probeFetch(server.url");
  assert.ok(i > 0, "서버 주소 탐침이 있다");
  assert.ok(body.lastIndexOf("if (probe.gmail) {", i) > body.indexOf("if (code === 403 && gwSecret && (probe.gmail || probe.url))"), "서버 주소 탐침은 403 진단 갈래 안에 있다");
});
