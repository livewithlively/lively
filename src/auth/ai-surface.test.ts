// AI 웹 칸의 세션은 사람이 아니다(#6238 · 상민 2026-12-14 «이번 작업에 넣기») — 사양 표(spec-failfirst).
//  데스크톱 앱이 그 칸에서 라이블리 주소로 가는 요청에 x-lively-surface 를 붙이고(desktop/main/browser-surface.mjs surfaceMarkTarget),
//  서버는 그 표시가 붙은 웹 세션을 «사람만» 판정에서 사람으로 보지 않는다.
//
//  AS1 표시 판정 — 머리줄이 있으면(값이 비어도) 참 · 없으면 거짓
//  AS2 세션 신원에 반영 — 표시가 있으면 tokenSource "surface"(원본은 그대로) · 없으면 그대로 "session"
//  AS3 ★ «사람만» 판정 셋이 surface 를 사람으로 보지 않는다 — 암호 관리 문(vault/gate) · 사람 화면(record-identity) · 구성원 따르는 토큰(grant-util)
//      (대조: 같은 신원이 session 이면 통과한다 — 판정이 살아 있다)
//  AS4 ★ 배선 — 세션 인증(http-auth)이 표시를 반영한다 · 회사 계정 잇기(시작 · 콜백)가 그 칸의 세션을 받지 않는다
//  AS5 ★ 외부 앱 연결 승인(OAuth 동의)에 진짜 요청 — 그 칸의 보기 · 로그인 · 승인 · 거부는 무엇을 읽기도 전에 403
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { fromAiSurface, AI_SURFACE_HEADER } from "./ai-surface.js";
import { surfaceMarked } from "./http-auth.js";
import { requireVaultHuman, HUMAN_ONLY } from "../vault/gate.js";
import { isHumanSurface } from "../capabilities/record-identity.js";
import { WEB_UI_CLIENT } from "../capabilities/writing-style.js";
import { credentialFollowsMember } from "../org/auth/grant-util.js";
import type { LivelyUser } from "../context.js";

test("AS1 표시 판정 — 머리줄이 있으면 AI 웹 칸이다(값은 보지 않는다)", () => {
  assert.equal(AI_SURFACE_HEADER, "x-lively-surface");
  assert.equal(fromAiSurface({ "x-lively-surface": "browser" }), true);
  assert.equal(fromAiSurface({ "x-lively-surface": "" }), true, "빈 값이면 사람으로 봤다(닫힌 쪽이어야 한다)");
  assert.equal(fromAiSurface({ "x-lively-surface": ["browser", "x"] }), true);
  assert.equal(fromAiSurface({ cookie: "lively_sess=x" }), false);
  assert.equal(fromAiSurface({}), false);
  assert.equal(fromAiSurface(undefined), false);
});

test("AS2 세션 신원에 표시를 반영 — surface 로 바꾸고 원본은 건드리지 않는다", () => {
  const user = { userId: "alice", email: "a@x", scopes: [], projects: ["*"], tokenSource: "session" as const };
  const marked = surfaceMarked(user, { "x-lively-surface": "browser" });
  assert.equal(marked.tokenSource, "surface");
  assert.equal(marked.userId, "alice", "신원은 그대로여야 한다(화면은 그대로 쓴다)");
  assert.equal(user.tokenSource, "session", "원본을 고쳤다");
  assert.equal(surfaceMarked(user, {}).tokenSource, "session");
});

const human = (tokenSource: LivelyUser["tokenSource"]): LivelyUser => ({ userId: "alice", email: "a@x", scopes: [], projects: ["*"], tokenSource });
const reqNoSig = { method: "GET", path: "/api/ui/vault/state", headers: {}, body: undefined } as never;

test("AS3 ★ «사람만» 판정은 AI 웹 칸의 세션(surface)을 사람으로 보지 않는다 — 같은 신원이 session 이면 통과", async () => {
  //  암호 관리 문 — 새 컴퓨터 등록 · 칸 보기 · 고치기가 모두 이 문을 지난다.
  await assert.rejects(requireVaultHuman(reqNoSig, human("surface")), (e: { status?: number; message?: string }) => e.status === 403 && e.message === HUMAN_ONLY);
  assert.equal((await requireVaultHuman(reqNoSig, human("session"))).via, "session", "대조가 죽었다 — session 도 막힌다");
  //  사람 화면 판정(기록 신원 등)
  assert.equal(await isHumanSurface(human("surface"), { source: "web", client: WEB_UI_CLIENT } as never), false);
  assert.equal(await isHumanSurface(human("session"), { source: "web", client: WEB_UI_CLIENT } as never), true);
  //  구성원 권한을 따르는 토큰을 굽는 자격(기기 로그인 승인 · 본인 발급)
  assert.equal(credentialFollowsMember(human("surface")), false);
  assert.equal(credentialFollowsMember(human("session")), true);
});

const src = (rel: string): string => readFileSync(new URL(`../../src/${rel}`, import.meta.url).pathname.replace("/dist/src/", "/src/").replace("/dist/", "/"), "utf8");
const code = (s: string): string => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

test("AS4 ★ 배선 — 세션 인증이 표시를 반영하고, 회사 계정 잇기(시작 · 콜백)가 그 칸의 세션을 받지 않는다", () => {
  const auth = code(src("auth/http-auth.ts"));
  assert.match(auth, /const user = surfaceMarked\(found, req\.headers\);/, "세션 인증이 AI 웹 칸 표시를 반영하지 않는다");
  const oidc = code(src("ee/auth/oidc-routes.ts"));
  assert.equal(oidc.split("const sid = fromAiSurface(req.headers) ? null : parseSessionCookie(req.headers.cookie);").length - 1, 2, "회사 계정 잇기의 시작 · 콜백이 AI 웹 칸의 세션을 받는다");
});

test("AS5 ★ 외부 앱 연결 승인(OAuth 동의) — AI 웹 칸에서 온 보기 · 로그인 · 승인은 무엇을 읽기도 전에 403", async () => {
  const { registerOAuthConsent, OAUTH_CONSENT_PATH } = await import("../org/auth/oauth-consent.js");
  const app = express();
  registerOAuthConsent(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${OAUTH_CONSENT_PATH}`;
  try {
    const view = await fetch(`${base}?rid=r_x`, { headers: { cookie: "lively_sess=lvs_x", "x-lively-surface": "browser" } });
    assert.equal(view.status, 403, "AI 웹 칸에 연결 승인 화면을 그렸다");
    assert.match(await view.text(), /AI 웹 칸에서는 이 일을 할 수 없습니다/);
    for (const action of ["approve", "login", "deny"]) {
      const post = await fetch(base, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: "lively_sess=lvs_x", "x-lively-surface": "browser" },
        body: new URLSearchParams({ rid: "r_x", action }).toString(), redirect: "manual",
      });
      assert.equal(post.status, 403, `AI 웹 칸의 ${action} 를 받았다`);
    }
  } finally { await new Promise((r) => server.close(() => r(undefined))); }
});
