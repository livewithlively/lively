// 앱이 넘긴 AI 로그인 받기 (#6015) — 가짜 저장 함수로 **부작용**을 본다(무엇이 어느 자리에 어떤 글로 갔나 · 안 갔나).
//  행 번호(I…)는 사양의 엣지 표다:
//   I1 codex 가 아닌 AI → 400, 저장 0건          I2 용도가 login·headless 가 아님 → 400, 저장 0건
//   I3 글이 아님 · 빈 글 → 400                    I4 JSON 객체가 아님(배열 · 깨진 글) → 400
//   I5 ChatGPT 로그인이 아님(API 키만 · 리프레시 토큰 없음 · 계정을 못 가름) → 400
//   I6 login → 멤버 홈 `.codex/auth.json` 에 한 번, 답은 { ok:true } 뿐    I7 headless → 자격 저장에 한 번(그 사람 · 그 글)
//   I8 자격 저장이 거절 → 422 그 사유             I9 멤버 홈 쓰기가 던짐 → 500, 값 없는 문장
//   I10 사람이 아닌 토큰 → 401 · 앱 토큰 → 403    I11 이 서버가 넘겨받지 않음 → 409, 저장 0건
//   I12 경계: 상한 바이트 그대로는 받고 +1 은 거절  I13 새로 들인 판정(usable)이 던지거나 참이 아닌 값 → 아니다(받지 않는다)
//   I14 API 키 칸은 비워서 저장한다(두 용도 다)    I15 목록 표시(aiLoginImportUsable): codex 만 · 못 재면 false
//   I16 자리 이름이 판의 표와 같다                 I17 배선: 라우트가 이 함수를 부르고 목록이 appLogin 을 싣는다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  importAiLogin, aiLoginImportUsable, checkCodexAuthImport, CODEX_AUTH_PATH, IMPORT_MAX, IMPORT_HARNESSES, type AiLoginImportDeps,
} from "./ai-login-import.js";
import { LOGIN_JOB_SPECS } from "./login-job-script.js";
import { HttpError } from "../http-error.js";
import type { LivelyUser } from "../context.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const httpErr = (status: number, re?: RegExp) => (e: unknown): boolean => {
  assert.ok(e instanceof HttpError, `HttpError 가 아니다: ${String(e)}`);
  assert.equal(e.status, status, `상태 ${e.status} ≠ ${status}: ${e.message}`);
  if (re) assert.match(e.message, re);
  return true;
};

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: unknown): string => `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
const ACCOUNT = "acct-1234";
const ID = jwt({ email: "person@example.com", "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT } });
const ACCESS = jwt({ exp: 1_900_000_000, "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT } });
const REFRESH = "rt_" + "r".repeat(40);
const API_KEY = "sk-proj-" + "K".repeat(40);
const authOf = (over: Record<string, unknown> = {}, tokens: Record<string, unknown> = {}): string => JSON.stringify({
  auth_mode: "chatgpt", OPENAI_API_KEY: API_KEY,
  tokens: { id_token: ID, access_token: ACCESS, refresh_token: REFRESH, account_id: ACCOUNT, ...tokens },
  last_refresh: "2026-12-09T08:00:00.000Z", ...over,
});
const GOOD = authOf();

const ME = { userId: "mem-wonjoon", scopes: [] } as unknown as LivelyUser;

interface World { d: AiLoginImportDeps; installs: unknown[]; stores: Array<{ memberId: string; harness: string; secret: string; user: LivelyUser }> }
function world(over: Partial<AiLoginImportDeps> = {}): World {
  const w: World = { installs: [], stores: [], d: null as unknown as AiLoginImportDeps };
  w.d = {
    usable: async () => true,
    installLogin: async (o) => { w.installs.push(o); },
    storeHeadless: async (o) => { w.stores.push(o); return { ok: true, runner: "filled" }; },
    ...over,
  };
  return w;
}
const untouched = (w: World): void => { assert.equal(w.installs.length, 0, "멤버 홈에 썼다"); assert.equal(w.stores.length, 0, "자격을 저장했다"); };

await t("I1 codex 가 아닌 AI 는 받지 않는다 — 저장 0건", async () => {
  for (const harness of ["claude", "grok", "", "codex ", null, undefined, ["codex"]]) {
    const w = world();
    await assert.rejects(importAiLogin(ME, { harness, purpose: "login", auth: GOOD }, w.d), httpErr(400));
    untouched(w);
  }
});

await t("I2 용도는 login · headless 뿐", async () => {
  for (const purpose of ["", "Login", "both", null, undefined, 1]) {
    const w = world();
    await assert.rejects(importAiLogin(ME, { harness: "codex", purpose, auth: GOOD }, w.d), httpErr(400));
    untouched(w);
  }
});

await t("I3 · I4 글이 아니거나 JSON 객체가 아니면 거절", async () => {
  for (const auth of [undefined, null, "", "   ", 12, { tokens: {} }, "[1,2]", "{", "\"text\"", "null"]) {
    const w = world();
    await assert.rejects(importAiLogin(ME, { harness: "codex", purpose: "login", auth }, w.d), httpErr(400));
    untouched(w);
  }
});

await t("I5 ChatGPT 계정 로그인이 아니면 거절(API 키만 · 리프레시 없음 · 액세스 없음 · 계정 모름)", async () => {
  const cases = [
    JSON.stringify({ OPENAI_API_KEY: API_KEY }),
    authOf({}, { refresh_token: "" }),
    authOf({}, { refresh_token: undefined }),
    authOf({}, { access_token: "" }),
    authOf({}, { id_token: "x.y.z", access_token: "not-a-jwt", account_id: "" }),
    JSON.stringify({ tokens: "nope" }),
  ];
  for (const auth of cases) {
    for (const purpose of ["login", "headless"]) {
      const w = world();
      await assert.rejects(importAiLogin(ME, { harness: "codex", purpose, auth }, w.d), httpErr(400));
      untouched(w);
    }
  }
});

await t("I6 login — 멤버 홈의 그 자리에 한 번, 답은 { ok:true } 뿐", async () => {
  const w = world();
  const out = await importAiLogin(ME, { harness: "codex", purpose: "login", auth: GOOD, path: "/etc/passwd", memberId: "someone-else" }, w.d);
  assert.deepEqual(out, { ok: true });
  assert.equal(w.stores.length, 0);
  assert.equal(w.installs.length, 1);
  const got = w.installs[0] as { memberId: string; harness: string; files: Array<{ path: string; content: string }>; account: unknown };
  assert.equal(got.memberId, "mem-wonjoon", "본문의 멤버 id 를 읽었다");
  assert.equal(got.harness, "codex");
  assert.equal(got.account, null);
  assert.deepEqual(got.files.map((f) => f.path), [CODEX_AUTH_PATH]);
  const saved = JSON.parse(got.files[0]!.content) as { tokens: Record<string, string>; last_refresh: string; auth_mode: string };
  assert.equal(saved.tokens.refresh_token, REFRESH);
  assert.equal(saved.tokens.access_token, ACCESS);
  assert.equal(saved.tokens.id_token, ID);
  assert.equal(saved.last_refresh, "2026-12-09T08:00:00.000Z");
  assert.equal(saved.auth_mode, "chatgpt");
});

await t("I7 headless — 자격 저장에 한 번(그 사람 · 그 글), 멤버 홈은 안 건드린다", async () => {
  const w = world();
  assert.deepEqual(await importAiLogin(ME, { harness: "codex", purpose: "headless", auth: GOOD }, w.d), { ok: true });
  assert.equal(w.installs.length, 0);
  assert.equal(w.stores.length, 1);
  assert.equal(w.stores[0]!.memberId, "mem-wonjoon");
  assert.equal(w.stores[0]!.harness, "codex");
  assert.equal(w.stores[0]!.user, ME, "관리자 판정에 쓸 사람을 넘기지 않았다");
  assert.equal((JSON.parse(w.stores[0]!.secret) as { tokens: { refresh_token: string } }).tokens.refresh_token, REFRESH);
});

await t("I8 자격 저장이 거절하면 422 — 그 사유를 전한다", async () => {
  const w = world({ storeHeadless: async () => ({ ok: false, error: "자격을 저장하지 못했어요 — 암호화 키 없음" }) });
  await assert.rejects(importAiLogin(ME, { harness: "codex", purpose: "headless", auth: GOOD }, w.d), httpErr(422, /암호화 키 없음/));
});

await t("I9 멤버 홈 쓰기가 던지면 500 — 문장에 값이 없다", async () => {
  const leak = "sk-ant-oat01-" + "Ab9_-".repeat(8);
  const w = world({ installLogin: async () => { throw new Error(`쓰기 실패 ${leak}`); } });
  await assert.rejects(importAiLogin(ME, { harness: "codex", purpose: "login", auth: GOOD }, w.d), (e: unknown) => {
    httpErr(500, /저장하지 못했습니다/)(e);
    assert.ok(!(e as Error).message.includes(leak), "토큰 꼴이 오류 문장에 남았다");
    assert.ok((e as Error).message.length < 240);
    return true;
  });
});

await t("I10 사람이 아닌 토큰은 401 · 앱 토큰 · 앱 서버는 403 — 저장 0건", async () => {
  const w = world();
  await assert.rejects(importAiLogin({ scopes: [] } as unknown as LivelyUser, { harness: "codex", purpose: "login", auth: GOOD }, w.d), httpErr(401));
  await assert.rejects(importAiLogin(null as unknown as LivelyUser, { harness: "codex", purpose: "login", auth: GOOD }, w.d), httpErr(401));
  //  앱 주체(relay.isAppPrincipal — 앱 토큰 · 앱 서버)는 그 사람의 userId 를 달고 온다. 그 토큰으로 그 사람의 AI 로그인을 바꿔 끼우지 못한다.
  for (const extra of [{ appId: "app-1" }, { appServer: true }]) {
    for (const purpose of ["login", "headless"]) {
      await assert.rejects(importAiLogin({ userId: "mem-wonjoon", scopes: ["write"], ...extra } as unknown as LivelyUser, { harness: "codex", purpose, auth: GOOD }, w.d), httpErr(403, /로그인/));
    }
  }
  untouched(w);
});

await t("I11 · I13 이 서버가 넘겨받지 않으면 409 — 판정이 던지거나 참이 아닌 값이어도 받지 않는다", async () => {
  const cases: Array<AiLoginImportDeps["usable"]> = [
    async () => false,
    async () => { throw new Error("op 불통"); },
    (async () => "yes") as unknown as AiLoginImportDeps["usable"],
    (async () => undefined) as unknown as AiLoginImportDeps["usable"],
  ];
  for (const usable of cases) {
    for (const purpose of ["login", "headless"]) {
      const w = world({ usable });
      await assert.rejects(importAiLogin(ME, { harness: "codex", purpose, auth: GOOD }, w.d), httpErr(409));
      untouched(w);
    }
  }
});

await t("I12 경계 — 상한 바이트 그대로는 받고 한 바이트 넘으면 거절", async () => {
  const pad = (n: number): string => authOf({ note: "x".repeat(n) });
  const base = Buffer.byteLength(pad(0), "utf8");
  const atMax = pad(IMPORT_MAX - base);
  assert.equal(Buffer.byteLength(atMax, "utf8"), IMPORT_MAX);
  assert.equal(checkCodexAuthImport(atMax).ok, true, "상한 그대로를 거절했다");
  assert.equal(checkCodexAuthImport(pad(IMPORT_MAX - base + 1)).ok, false, "상한을 넘겼는데 받았다");
  const w = world();
  await assert.rejects(importAiLogin(ME, { harness: "codex", purpose: "login", auth: pad(IMPORT_MAX - base + 1) }, w.d), httpErr(400));
  untouched(w);
});

await t("I12 경계 — 저장할 글은 상한을 넘지 않는다(상한 그대로 받은 파일이 자료 정리 쪽에서 거절되지 않게)", async () => {
  const pad = (n: number): string => authOf({ note: "x".repeat(n) });
  const atMax = pad(IMPORT_MAX - Buffer.byteLength(pad(0), "utf8"));
  const c = checkCodexAuthImport(atMax);
  assert.ok(c.ok);
  assert.ok(Buffer.byteLength(c.content, "utf8") <= IMPORT_MAX, `저장할 글이 상한을 넘었다(${Buffer.byteLength(c.content, "utf8")} > ${IMPORT_MAX})`);
  //  그 글은 자료 정리 자격의 진짜 검사(headless-connect.validateHeadlessSecret)를 통과한다 — 두 길이 같은 파일을 받는다.
  const { validateHeadlessSecret } = await import("../org/credentials/headless-connect.js");
  for (const text of [c.content, (checkCodexAuthImport(GOOD) as { content: string }).content]) {
    const v = validateHeadlessSecret("codex", text);
    assert.equal(v.ok, true, "자료 정리 쪽 검사가 거절했다");
    assert.equal((JSON.parse((v as { value: string }).value) as { tokens: { refresh_token: string } }).tokens.refresh_token, REFRESH);
  }
});

await t("I14 API 키 칸은 비워서 저장한다 — 두 용도 다, 원래 없던 파일엔 만들지 않는다", async () => {
  const w = world();
  await importAiLogin(ME, { harness: "codex", purpose: "login", auth: GOOD }, w.d);
  await importAiLogin(ME, { harness: "codex", purpose: "headless", auth: GOOD }, w.d);
  const a = (w.installs[0] as { files: Array<{ content: string }> }).files[0]!.content;
  const b = w.stores[0]!.secret;
  for (const text of [a, b]) {
    assert.ok(!text.includes(API_KEY), "API 키가 저장할 글에 남았다");
    assert.equal((JSON.parse(text) as { OPENAI_API_KEY: unknown }).OPENAI_API_KEY, null);
  }
  const none = checkCodexAuthImport(JSON.stringify({ tokens: { id_token: ID, access_token: ACCESS, refresh_token: REFRESH } }));
  assert.ok(none.ok);
  assert.ok(!("OPENAI_API_KEY" in (JSON.parse(none.content) as object)));
  assert.equal(none.account, "person@example.com");
});

await t("I15 목록 표시 — codex 만, 못 재면 false", async () => {
  assert.equal(await aiLoginImportUsable("codex", { usable: async () => true }), true);
  assert.equal(await aiLoginImportUsable("codex", { usable: async () => false }), false);
  assert.equal(await aiLoginImportUsable("codex", { usable: async () => { throw new Error("x"); } }), false);
  let asked = 0;
  assert.equal(await aiLoginImportUsable("claude", { usable: async () => { asked++; return true; } }), false);
  assert.equal(asked, 0, "받지 않는 AI 를 서버에 물었다");
});

await t("I16 자리 이름이 판의 표와 같다", () => {
  assert.deepEqual(LOGIN_JOB_SPECS["login:codex"]!.files, [CODEX_AUTH_PATH]);
  assert.deepEqual([...IMPORT_HARNESSES], ["codex"]);
});

await t("I17 배선 — 라우트가 인증 뒤 이 함수를 부르고 · 목록이 appLogin 을 싣고 · 앱 토큰을 거른다(I10)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = (f: string): string => readFileSync(path.join(here, "..", "..", "src", "terminal", f), "utf8");
  const routes = src("routes.ts");
  const at = routes.indexOf('app.post("/api/ui/me/ai-login/import", auth,');
  assert.ok(at > 0, "넘겨받기 라우트가 없다(또는 인증 없이 열렸다)");
  const body = routes.slice(at, at + 500);
  assert.match(body, /importAiLogin\(userOf\(req\), req\.body\)/);
  assert.match(body, /no-store/);
  assert.match(routes, /appLogin\.has\(a\.key\) \? \{ appLogin: true \} : \{\}/);
  assert.match(src("ai-login-import.ts"), /if \(isAppPrincipal\(user\)\) throw new HttpError\(403/);
  //  앱 토큰 판정이 입력 · 저장보다 먼저다.
  const imp = src("ai-login-import.ts");
  assert.ok(imp.indexOf("if (isAppPrincipal(user))") < imp.indexOf("const inp = inputOf(body);"), "앱 토큰을 거르기 전에 본문을 읽는다");
  assert.match(src("login-job.ts"), /export async function loginImportUsable/);
});

console.log(`\nai-login-import: ${pass} passed`);
