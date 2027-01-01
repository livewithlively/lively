// #6921 틀린 토큰이 «연결됨» 으로 보이던 고장 — PG 통합 시험. **실제 Postgres 필요**(기본 npm test 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/token-check.pg-test.mjs
//  유닛(token-check.test)은 규칙만 본다. 여기서는 저장 → 금고의 칸 → 상태 도구 → 연결 상태 → 수집 켜기까지 실제로 잇는다.
//  앱의 답만 가짜다(fetch 를 바꿔 끼운다). 지어낸 토큰에 다섯 앱이 실제로 준 답을 쓴다(2026-12-28).
//   T1 다섯 앱 — 거절된 토큰은 저장되지만 연결이 아니고, 연결 상태는 reconnect · rejected, 수집은 켜지지 않는다
//   T2 통한 토큰으로 바꾸면 곧바로 연결이다
//   T3 못 물어본 토큰은 unchecked — 다시 확인하면 풀린다
//   T4 쓰던 토큰(기록 없음)은 종전대로 연결 · 다시 물었는데 닿지 못해도 그대로 · 거절되면 그때 바뀐다
//   T5 확인하는 사이 새 토큰을 넣으면 옛 토큰의 거절이 새 토큰에 붙지 않는다
//   T6 사용자가 meta 에 확인 결과를 지어 넣어도 버린다 · 값 없이 이름표만 고치면 결과를 잇는다
//   T7 확인 기록은 저장한 때(updated_at)를 바꾸지 않고, 토큰은 어느 답에도 없다
if (!process.env.CONNECTOR_SECRET_KEY?.trim()) process.env.CONNECTOR_SECRET_KEY = "6921".repeat(16);
for (const k of ["LIVELY_TENANT_HEADER_SECRET", "GITHUB_OAUTH_RELAY_URL"]) delete process.env[k];
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registry } = await import(`${DIST}/capabilities/index.js`);
const store = await import(`${DIST}/org/credentials/member-secret-store.js`);

let pass = 0, fail = 0;
const chk = (n, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — 받음 ${g} · 기대 ${w}`); } };
const ME = { userId: "__pg6921__", email: "pg6921@example.invalid", scopes: ["memory", "admin"], projects: ["*"], tokenSource: "db" };
const OWNER = store.memberOwner(ME.userId);
const call = (name, input = {}) => registry.get(name).handler(input, ME);
const APPS = [
  { app: "figma", kind: "figma_token", scope: "", no: [401, { status: 401, err: "Invalid token" }], ok: { email: "a@example.invalid" } },
  { app: "clickup", kind: "clickup_token", scope: "", no: [401, { err: "Token invalid", ECODE: "OAUTH_025" }], ok: { user: { username: "kim" } } },
  { app: "zotero", kind: "zotero_token", scope: "", no: [403, "Invalid key"], ok: { userID: 1, username: "kim", access: { user: { library: true, notes: true } } } },
  { app: "github", kind: "github_pat", scope: "", no: [401, { message: "Bad credentials" }], ok: { login: "kim" } },
  { app: "gitlab", kind: "gitlab_pat", scope: "gitlab.example.org", no: [401, { message: "401 Unauthorized" }], ok: { username: "kim" } },
];
const BAD = "pg6921-made-up-token", GOOD = "pg6921-working-token";
const realFetch = globalThis.fetch;
let mode = "live", asked = 0, hold = null;
const res = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
globalThis.fetch = async (url, init) => {
  asked++;
  const h = String(url), sent = JSON.stringify(init?.headers ?? {});
  const a = APPS.find((x) => h.includes(x.app === "gitlab" ? x.scope : `api.${x.app}.`));
  if (!a) throw new TypeError("fetch failed");
  if (hold) { const w = hold; hold = null; await w(); }
  if (mode === "down") throw new TypeError("fetch failed");
  return sent.includes(GOOD) ? res(200, a.ok) : res(...a.no);
};
const clean = async () => { for (const a of APPS) await store.deleteMemberSecret(OWNER, a.kind, a.scope); };
const settle = () => new Promise((r) => setTimeout(r, 300));
const tokenRoute = async (app) => { const s = await call("org_connect_status"); const r = s.apps.find((x) => x.app === app); return (r.routes ?? []).find((x) => x.kind === "token") ?? { state: `없음(${r.error ?? ""})` }; };
const save = (a, secret, extra = {}) => call("me_credential_set", { kind: a.kind, scope_key: a.scope, secret, meta: {}, ...extra });
const checkOf = async (a) => (await store.getMemberSecretPublic(OWNER, a.kind, a.scope))?.meta?.token_check ?? null;
// 상태 조회는 확인을 예약한 뒤 바로 돌아온다. 확인 중인 표시(빈 메시지)가 결과로 바뀔 때까지 금고만 읽는다.
const waitForRecordedCheck = async (app) => {
  const deadline = Date.now() + 10_000;
  do {
    if ((await checkOf(app))?.message) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  throw new Error("백그라운드 확인 결과가 저장되지 않았습니다.");
};

try {
  await clean();
  for (const a of APPS) {
    const saved = await save(a, BAD);
    chk(`T1 ${a.app} 거절된 토큰도 저장은 된다`, [saved.credential.has_secret, saved.credential.meta.token_check.state], [true, "rejected"]);
    const st = await call(`org_${a.app}_collect`);
    chk(`T1 ${a.app} 연결이 아니다`, [st.me_connected, st.me_token_check?.state], [false, "rejected"]);
    const r = await tokenRoute(a.app);
    chk(`T1 ${a.app} 연결 상태`, [r.state, r.token_check, !!r.token_note], ["reconnect", "rejected", true]);
    const on = await call(`org_${a.app}_collect_set`, { enabled: true, only_if_new: true, scope: a.app === "figma" ? { file_keys: "Abcd123456" } : {} });
    chk(`T1 ${a.app} 수집은 켜지지 않는다`, [on.ok, on.needs_connect, on.state?.enabled], [false, true, false]);
    const v = await call("me_credential_verify", { kind: a.kind, scope_key: a.scope });
    chk(`T1 ${a.app} 확인 도구의 답`, [v.supported, v.ok, v.token], [true, false, "rejected"]);
    chk(`T7 ${a.app} 답에 토큰이 없다`, JSON.stringify([saved, st, r, on, v]).includes(BAD), false);

    await save(a, GOOD);
    const good = await tokenRoute(a.app);
    chk(`T2 ${a.app} 통한 토큰으로 바꾸면 연결이다`, [good.state, good.token_check ?? null, (await call(`org_${a.app}_collect`)).me_connected], ["set_scope", null, true]);
  }

  const a = APPS[0];
  mode = "down";
  chk("T3 못 물어본 새 토큰", (await save(a, GOOD)).credential.meta.token_check.state, "unchecked");
  const wait = await tokenRoute(a.app);
  chk("T3 아직 확인하지 못함으로 보인다", [wait.state, wait.token_check], ["reconnect", "unchecked"]);
  mode = "live";
  chk("T3 다시 확인하면 풀린다", [(await call("me_credential_verify", { kind: a.kind })).ok, (await tokenRoute(a.app)).state], [true, "set_scope"]);

  await store.setMemberSecret(OWNER, a.kind, a.scope, { secret: BAD, meta: {}, label: null }, ME.userId);
  mode = "down";
  chk("T4 기록 없는 토큰은 종전대로 연결", (await call(`org_${a.app}_collect`)).me_connected, true);
  await waitForRecordedCheck(a);
  chk("T4 다시 물었는데 닿지 못해도 연결은 그대로", [(await checkOf(a))?.state, (await call(`org_${a.app}_collect`)).me_connected], ["untested", true]);
  const n = asked;
  await call(`org_${a.app}_collect`); await settle();
  chk("T4 상태를 또 읽어도 곧바로 또 묻지 않는다", asked - n, 0);
  mode = "live";
  await store.setMemberSecret(OWNER, a.kind, a.scope, { secret: BAD, meta: {}, label: null }, ME.userId);
  await call(`org_${a.app}_collect`); await waitForRecordedCheck(a);
  chk("T4 앱이 거절하면 다음에 읽을 때 바뀌어 있다", (await tokenRoute(a.app)).token_check, "rejected");

  hold = async () => { await store.setMemberSecret(OWNER, a.kind, a.scope, { secret: GOOD, meta: {}, label: null }, ME.userId); };
  const late = await call("me_credential_verify", { kind: a.kind });
  chk("T5 옛 토큰의 거절이 새 토큰에 붙지 않는다", [late.token, await checkOf(a)], ["rejected", null]);

  chk("T6 지어 넣은 결과는 버린다", (await save(a, BAD, { meta: { token_check: { state: "ok", at: "", message: "" } } })).credential.meta.token_check.state, "rejected");
  chk("T6 이름표만 고치면 결과를 잇는다", (await call("me_credential_set", { kind: a.kind, label: "내 토큰", meta: {} })).credential.meta.token_check?.state, "rejected");

  const before = await store.getMemberSecretPublic(OWNER, a.kind, a.scope);
  await call("me_credential_verify", { kind: a.kind });
  const after = await store.getMemberSecretPublic(OWNER, a.kind, a.scope);
  chk("T7 확인 기록은 저장한 때를 바꾸지 않는다", [String(after.updated_at), after.meta.token_check.at !== before.meta.token_check.at], [String(before.updated_at), true]);
} catch (e) { fail++; console.error("예외", e?.stack || e); }
finally {
  globalThis.fetch = realFetch;
  await clean().catch((e) => console.error("정리 실패:", e?.message));
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
