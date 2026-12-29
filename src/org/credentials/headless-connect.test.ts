// 헤드리스 자격 — 저장 · 기본 실행 멤버 · 실패 표시 · 실패 알림의 계약 (#4051). DB 없이 주입 seam 으로 잰다.
//  행 번호(S1… P1… N1…)는 스크래치패드 spec.md 의 엣지 표다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  decideRunnerFill, validateHeadlessSecret, storeHeadlessCredential, pickFailures, headlessNotice,
  notifyHeadlessCredentialProblem, HEADLESS_NOTICE_COOLDOWN_MS, HEADLESS_NOTICE_HREF, HEADLESS_NOTICE_APP,
  isActiveAdminMember, memberIsAdminNow, headlessAdminFor, claimRunnerFromScreen, hasHeadlessCredential, headlessCredentialRow,
  headlessAdminBasis, adminFromBasis, HEADLESS_ADMIN_BASES, headlessNeedOf, sessionFailingOf, SESSION_FAIL_WINDOW_MS,
  replaceRunnerFromScreen, aiUseOf, CONTEXT_JOB_ACTIONS, separateLoginOf,
  type StoreDeps, type ClaimDeps,
} from "./headless-connect.js";
import { PLAN_LABEL } from "../../node/task-failure.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const TOKEN = "sk-ant-oat01-" + "Qq7_-".repeat(18) + "endAA";
const CODEX = JSON.stringify({ tokens: { access_token: "a", refresh_token: "r", account_id: "acc-9" }, last_refresh: "2026-09-17T00:00:00Z" });

/** 기록하는 가짜 의존성 — 무엇이 **실제로 불렸나**로 단언한다. */
function fakeDeps(o: {
  current?: { label: string | null; meta: Record<string, unknown> } | null;
  policy?: { current: string | null; source: "db" | "env" | "default" } | (() => never);
  fillResult?: boolean;
  storeThrows?: Error;
} = {}) {
  const calls = { store: [] as unknown[][], fill: [] as unknown[][], policy: 0 };
  const deps: StoreDeps = {
    current: async () => o.current ?? null,
    store: async (...a) => { calls.store.push(a); if (o.storeThrows) throw o.storeThrows; },
    policy: async () => {
      calls.policy++;
      if (typeof o.policy === "function") return o.policy();
      return o.policy ?? { current: null, source: "default" };
    },
    fillRunner: async (...a) => { calls.fill.push(a); return o.fillResult ?? true; },
    now: () => new Date("2026-09-17T01:02:03.000Z"),
  };
  return { deps, calls };
}

await t("★ S1 관리자 · 정해진 적 없음 → 그 사람 비밀로 저장하고 실행 멤버로 채운다(기존 이름·부속 보존)", async () => {
  const { deps, calls } = fakeDeps({ current: { label: "내 토큰", meta: { note: "keep" } } });
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: `  ${TOKEN}\n`, actor: "kim", isAdmin: true }, deps);
  assert.deepEqual(r, { ok: true, kind: "claude_setup_token", runner: "filled" });
  assert.equal(calls.store.length, 1);
  const [owner, kind, secret, label, meta, actor] = calls.store[0] as [string, string, string, string | null, Record<string, unknown>, string];
  assert.equal(owner, "member:kim", "판이 찾는 주인 이름(member:<실행 멤버 id>)");
  assert.equal(kind, "claude_setup_token");
  assert.equal(secret, TOKEN, "앞뒤 공백은 걷고 저장한다");
  assert.equal(label, "내 토큰", "사람이 붙인 이름을 지우지 않는다");
  assert.deepEqual(meta, { note: "keep", issued_via: "screen", issued_at: "2026-09-17T01:02:03.000Z" });
  assert.equal(actor, "kim");
  assert.deepEqual(calls.fill, [["kim", "kim"]]);
});

await t("★ S2 관리자가 아니면 워크스페이스 기본값을 건드리지 않는다(저장은 한다)", async () => {
  const { deps, calls } = fakeDeps();
  const r = await storeHeadlessCredential({ memberId: "lee", harness: "claude", secret: TOKEN, actor: "lee", isAdmin: false }, deps);
  assert.deepEqual(r, { ok: true, kind: "claude_setup_token", runner: "not-admin" });
  assert.equal(calls.store.length, 1);
  assert.equal(calls.fill.length, 0, "채우기를 부르지 않는다");
});

await t("★ S3 관리자가 비워 둔 것(명시 null)은 결정이다 — 되살리지 않는다", async () => {
  const { deps, calls } = fakeDeps({ policy: { current: null, source: "db" } });
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: TOKEN, actor: "kim", isAdmin: true }, deps);
  assert.equal(r.ok && r.runner, "cleared");
  assert.equal(calls.fill.length, 0);
});

await t("★ S4 이미 정해져 있으면(누구든) 그대로 둔다", async () => {
  for (const policy of [{ current: "park", source: "db" as const }, { current: "kim", source: "db" as const }, { current: "env-man", source: "env" as const }]) {
    const { deps, calls } = fakeDeps({ policy });
    const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: TOKEN, actor: "kim", isAdmin: true }, deps);
    assert.equal(r.ok && r.runner, "already-set", JSON.stringify(policy));
    assert.equal(calls.fill.length, 0);
  }
});

await t("★ S5 동시에 채우다 지면(원자적 쓰기가 0행) «이미 정해짐» 으로 말한다", async () => {
  const { deps, calls } = fakeDeps({ fillResult: false });
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: TOKEN, actor: "kim", isAdmin: true }, deps);
  assert.equal(r.ok && r.runner, "already-set");
  assert.equal(calls.fill.length, 1);
});

await t("★ S6·S10 모양이 틀린 값은 저장하지 않는다", async () => {
  for (const [harness, secret] of [["claude", "sk-ant-api03-" + "x".repeat(90)], ["claude", ""], ["claude", `${TOKEN} extra`],
    ["codex", "{not json"], ["codex", JSON.stringify({ hello: 1 })]] as const) {
    const { deps, calls } = fakeDeps();
    const r = await storeHeadlessCredential({ memberId: "kim", harness, secret, actor: "kim", isAdmin: true }, deps);
    assert.equal(r.ok, false, `${harness}:${secret.slice(0, 20)}`);
    assert.equal(calls.store.length, 0, "저장을 부르지 않는다");
    assert.equal(calls.fill.length, 0);
  }
  assert.equal(validateHeadlessSecret("claude", TOKEN).ok, true);
  assert.equal(validateHeadlessSecret("codex", CODEX).ok, true);
});

await t("★ S7 저장이 실패하면 한 줄로 말하되 값은 싣지 않는다", async () => {
  const { deps, calls } = fakeDeps({ storeThrows: new Error(`encryption key missing near ${TOKEN.slice(0, 5)}`) });
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: TOKEN, actor: "kim", isAdmin: true }, deps);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && !r.error.includes(TOKEN), "비밀값이 문장에 없다");
  assert.ok(!r.ok && r.error.length > 0);
  assert.equal(calls.fill.length, 0, "저장 못 했으면 실행 멤버도 채우지 않는다");
});

await t("★ S8 설정을 못 읽어도 저장 성공은 뒤집지 않는다", async () => {
  const { deps } = fakeDeps({ policy: () => { throw new Error("db down"); } });
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "claude", secret: TOKEN, actor: "kim", isAdmin: true }, deps);
  assert.deepEqual(r, { ok: true, kind: "claude_setup_token", runner: "error" });
});

await t("★ S9 codex 는 codex_auth_json 으로 저장한다", async () => {
  const { deps, calls } = fakeDeps();
  const r = await storeHeadlessCredential({ memberId: "kim", harness: "codex", secret: CODEX, actor: "kim", isAdmin: false }, deps);
  assert.equal(r.ok && r.kind, "codex_auth_json");
  assert.equal((calls.store[0] as unknown[])[1], "codex_auth_json");
  assert.equal((calls.store[0] as unknown[])[2], CODEX);
});

await t("★ S(표) 채울지 판정 — 네 갈래", () => {
  assert.equal(decideRunnerFill({ current: null, source: "default", isAdmin: true }), "fill");
  assert.equal(decideRunnerFill({ current: null, source: "default", isAdmin: false }), "not-admin");
  assert.equal(decideRunnerFill({ current: null, source: "db", isAdmin: true }), "cleared");
  assert.equal(decideRunnerFill({ current: "x", source: "default", isAdmin: true }), "already-set");
  assert.equal(decideRunnerFill({ current: "x", source: "db", isAdmin: false }), "already-set");
});

await t("★ P1~P6 실패 표시 — 하네스별 최신 1건, 다시 연결하면 지운다, 경계는 연결이 이긴다", () => {
  const rows = [
    { id: 9, harness: "claude", finished_at: "2026-09-17T05:00:00Z", reason: "no_credential", auth_label: null },
    { id: 8, harness: "claude", finished_at: "2026-09-17T04:00:00Z", reason: null, auth_label: "토큰 폐기(revoked)" },
    { id: 7, harness: "codex", finished_at: "2026-09-16T10:00:00Z", reason: null, auth_label: "401" },
    { id: 6, harness: "grok", finished_at: "2026-09-17T06:00:00Z", reason: "no_credential", auth_label: null },
    { id: 5, harness: "codex", finished_at: null, reason: "no_credential", auth_label: null },
  ];
  //  P1·P3 — 연결 기록이 없으면 최신 1건씩.
  const a = pickFailures(rows, {});
  assert.equal(a.claude?.task_id, 9);
  assert.equal(a.claude?.reason, "no_credential");
  assert.equal(a.codex?.task_id, 7, "시각 없는 행(P5)은 건너뛰고 그 다음 행");
  assert.equal(a.codex?.reason, "auth_failure");
  assert.ok(!("grok" in a), "모르는 하네스(P5)는 건너뛴다");
  //  P2 — 실패 뒤에 다시 연결했으면 사라진다(claude 는 05:00 실패, 06:00 연결).
  const b = pickFailures(rows, { claude: "2026-09-17T06:00:00Z", codex: "2026-09-16T09:00:00Z" });
  assert.equal(b.claude, undefined);
  assert.equal(b.codex?.task_id, 7, "연결 뒤에 난 실패는 남는다(P3)");
  //  P4 — 경계: 실패 시각 == 연결 시각이면 연결이 이긴다.
  const c = pickFailures(rows, { claude: "2026-09-17T05:00:00Z" });
  assert.equal(c.claude, undefined);
  //  P6 — 사유별 문장.
  assert.match(String(a.claude?.message), /연결돼 있지 않아/);
  const d = pickFailures([rows[1]], {});
  assert.match(String(d.claude?.message), /인증에 실패/);
  assert.match(String(d.claude?.message), /토큰 폐기\(revoked\)/, "인증 실패는 그 이름표를 함께 말한다");
});

await t("★ P7 구독을 쓸 수 없는 것은 인증 실패라고 하지 않는다 — 다시 로그인해도 풀리지 않는다(#6830)", () => {
  const row = (harness: string, auth_label: string | null, reason: string | null = null) => ({ id: 1, harness, finished_at: "2026-12-28T04:00:00Z", reason, auth_label });
  for (const [harness, name] of [["claude", "Claude"], ["codex", "ChatGPT\\(Codex\\)"]] as const) {
    const f = pickFailures([row(harness, PLAN_LABEL)], {})[harness]!; assert.equal(f.reason, "auth_failure"); assert.equal(f.plan, true); assert.match(f.message, new RegExp(`${name} 구독을 쓸 수 없`)); assert.match(f.message, /결제/); assert.doesNotMatch(f.message, /인증에 실패/);
    const n = headlessNotice({ harness, reason: "auth_failure", label: PLAN_LABEL }); assert.match(n.body, new RegExp(`${name} 구독을 쓸 수 없`)); assert.match(n.body, /결제가 밀렸는지.*고친 뒤에는/); assert.doesNotMatch(n.body, /인증에 실패/); assert.ok(n.body.length <= 400);
    assert.notEqual(n.dedupe_key, headlessNotice({ harness, reason: "auth_failure", label: "401" }).dedupe_key, "로그인이 풀린 알림과 서로 막지 않는다");
  }
  assert.ok(!("plan" in pickFailures([row("claude", "401")], {}).claude!)); assert.ok(!("plan" in pickFailures([row("claude", PLAN_LABEL, "no_credential")], {}).claude!), "로그인이 없는 것이 먼저다");
});

await t("★ N1 알림 한 건 — 창 주소 · 하네스×사유 중복키 · 반나절 억제 · 알림 권한 빌트인", async () => {
  const sent: Record<string, unknown>[] = [];
  const ok = await notifyHeadlessCredentialProblem({ memberId: "kim", harness: "claude", reason: "no_credential" },
    async (i) => { sent.push(i); return { ok: true }; });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].memberId, "kim");
  assert.equal(sent[0].appId, HEADLESS_NOTICE_APP);
  assert.equal(sent[0].href, "#/me/ai", "H1 «내 계정» 탭 — 다시 로그인하는 자리가 거기다(#6830)");
  assert.equal(sent[0].href, HEADLESS_NOTICE_HREF);
  assert.equal(sent[0].dedupe_key, "headless-cred:claude:no_credential");
  assert.equal(sent[0].cooldownMs, 12 * 60 * 60_000);
  assert.equal(HEADLESS_NOTICE_COOLDOWN_MS, 12 * 60 * 60_000);
  const n2 = headlessNotice({ harness: "codex", reason: "auth_failure", label: "401" });
  assert.equal(n2.dedupe_key, "headless-cred:codex:auth_failure", "사유가 다르면 따로 울린다");
  assert.match(n2.body, /401/);
  assert.ok(n2.title.length <= 120 && n2.body.length <= 400, "앱 알림 길이 상한 안");
  //  빌트인 매니페스트가 실제로 알림 권한을 선언하나(안 하면 조용히 거부된다).
  const manifest = JSON.parse(readFileSync(new URL(`../../../apps/builtin/${HEADLESS_NOTICE_APP}/lively-app.json`, import.meta.url).pathname.replace("/dist/", "/"), "utf8"));
  assert.equal(manifest.permissions?.notifications, true);
});

await t("★ N2·N3 알림은 던지지 않고, 받을 사람이 없으면 부르지 않는다", async () => {
  let called = 0;
  const boom = async () => { called++; throw new Error("down"); };
  assert.equal(await notifyHeadlessCredentialProblem({ memberId: "kim", harness: "claude", reason: "auth_failure" }, boom), false);
  assert.equal(called, 1);
  assert.equal(await notifyHeadlessCredentialProblem({ memberId: "", harness: "claude", reason: "no_credential" }, boom), false);
  assert.equal(called, 1, "빈 멤버에게는 호출 0");
  const denied = async () => ({ ok: false });
  assert.equal(await notifyHeadlessCredentialProblem({ memberId: "kim", harness: "claude", reason: "no_credential" }, denied), false);
});

// ── 배선(소스 계약) — DB·스케줄러를 띄우지 않고 «그 자리에 그 호출이 있나» 를 본다 ──
const src = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*")).join("\n");

await t("★ N4·N5 스케줄러 — 판 자격 표에 있는 하네스만 · 맥락 잡의 인증 실패만 멤버에게 알린다", () => {
  const s = code(src("../../node/task-scheduler.ts"));
  const i = s.indexOf('reason: "no_credential", last_assign');
  assert.ok(i > 0, "자격 없음 종결 자리를 찾았다");
  const branch = s.slice(i, i + 600);
  assert.match(branch, /if \(cred\) await notifyHeadless\(\{ memberId: t\.requester, harness: t\.harness, reason: "no_credential" \}\)/);
  //  #6830 — 고른 AI 계정으로 돈 판은 뺀다: 거절된 것이 이 멤버의 로그인이 아닐 수 있다(동작은 ai-accounts/duty.pg-test 의 C2 · C5 · delegate.pg-test 의 G1 · G2).
  assert.match(s, /broken = !account \? auth : auth && stuck && first && first\.code !== "limit" \?/);
  assert.match(s, /if \(broken && isContextJob\(t\)\) await notifyHeadless\(\{ memberId: t\.requester, harness: t\.harness, reason: "auth_failure", label: broken\.label \}\)/);
  assert.match(s, /async function notifyHeadless[^]*?try \{[^]*?notifyHeadlessCredentialProblem\(o\)[^]*?\} catch/, "알림 실패가 tick 을 깨지 않는다");
});

await t("★ N6 앱 토큰 알림은 서버 전용 칸을 넘기지 못한다 · 서버 호출은 억제 간격을 넘긴다", () => {
  const cap = code(src("../../capabilities/app-notifications.ts"));
  assert.ok(!/notifyMember\(\{[^}]*\.\.\.input/.test(cap), "입력을 통째로 펼치지 않는다");
  const request = cap.slice(cap.indexOf("const r = await notifyMember({"), cap.indexOf("if (!r.ok)"));
  assert.match(request, /title: input\.title, body: input\.body, href: input\.href, dedupe_key: input\.dedupe_key/);
  assert.doesNotMatch(request, /\b(?:now|cooldownMs|kind)\s*:/);
  assert.match(request, /actor: target !== me \? me : null/);
  const n = code(src("../../apps/notify.ts"));
  // #7038 같은 알림이 동시에 와도 한 건만 남기도록 저장 트랜잭션에서 억제 시간을 판단한다.
  const store = code(src("../store/app-notifications.ts"));
  assert.match(n, /return sendNormalized\(input\.appId, input\.memberId, norm\.value, \{[^}]*cooldownMs: input\.cooldownMs/);
  assert.match(n, /await store\.insertNotificationOnce\(\{ appId, memberId, \.\.\.v, \.\.\.o \}\)/);
  assert.match(store, /shouldSuppressDuplicate\(dedupeKey, last, input\.now \?\? Date\.now\(\), input\.cooldownMs\)/);
});

await t("★ S(원자성) 실행 멤버 채우기는 한 문장 — 이 워크스페이스 행 · 키가 없을 때만 · env 시드가 있으면 안 함", () => {
  const s = code(src("../store/runtime-config.ts"));
  const i = s.indexOf("export async function fillContextJobRunnerIfUnset");
  assert.ok(i > 0);
  const body = s.slice(i, i + 1200);
  assert.match(body, /WHERE id = 1 AND tenant_id = \$\{TENANT_DEFAULT_EXPR\}/);
  assert.match(body, /NOT \(COALESCE\(context_job_policy, '\{\}'::jsonb\) \? 'runner_member'\)/);
  assert.match(body, /contextJobPolicySource\(\{\}\) === "env"\) return false/);
  assert.match(body, /if \(!r\.rowCount\) return false/);
  assert.match(body, /await audit\(/, "바꿨으면 감사 기록을 남긴다");
});

// ── 관리자 판정 · 화면에서 실행 멤버 정하기 (M — 2026-09-17 실측 뒤) ──

await t("★ M1·M2·M3 관리자 판정은 구성원의 실제 역할 — 활성 + admin(로그인 토큰의 권한이 아니다)", async () => {
  assert.equal(isActiveAdminMember({ state: "active", scopes: ["items", "admin"] }), true, "M1");
  assert.equal(isActiveAdminMember({ state: "active", scopes: ["items", "context", "runtime"] }), false, "M2 역할에 admin 이 없다");
  assert.equal(isActiveAdminMember({ state: "disabled", scopes: ["admin"] }), false, "M3 비활성");
  assert.equal(isActiveAdminMember(null), false, "M3 없음");
  assert.equal(isActiveAdminMember({ state: "active", scopes: "admin" }), false, "모르는 모양은 아니다");
  const seen: string[] = [];
  const lookup = async (id: string) => {
    seen.push(id);
    return id === "boss" ? { state: "active", scopes: ["admin"] } : id === "staff" ? { state: "active", scopes: ["items"] } : null;
  };
  assert.equal(await memberIsAdminNow("boss", lookup), true);
  assert.equal(await memberIsAdminNow("staff", lookup), false);
  assert.equal(await memberIsAdminNow("ghost", lookup), false);
  assert.deepEqual(seen, ["boss", "staff", "ghost"], "배선 — 그 멤버의 기록을 실제로 읽었다");
});

await t("★ M4 구성원을 못 읽으면 관리자가 아니다(닫힌 쪽)", async () => {
  assert.equal(await memberIsAdminNow("x", async () => { throw new Error("db down"); }), false);
});

await t("★ M1·M2 헤드리스 경로의 관리자 판정 한 벌 — 토큰 admin 이거나 구성원 역할 admin · 정적·앱 토큰은 안 된다", async () => {
  const seen: string[] = [];
  const lookup = async (id: string) => { seen.push(id); return id === "boss" ? { state: "active", scopes: ["admin"] } : { state: "active", scopes: ["items"] }; };
  assert.equal(await headlessAdminFor({ tokenSource: "db", scopes: ["items", "code"] }, "boss", lookup), true,
    "M1 데스크톱 기기 토큰(admin 없음)이어도 구성원이 관리자면 관리자");
  assert.equal(await headlessAdminFor({ tokenSource: "db", scopes: ["items"] }, "staff", lookup), false, "M2 둘 다 아니면 아니다");
  assert.deepEqual(seen, ["boss", "staff"], "배선 — 토큰에 admin 이 없을 때 구성원 기록을 실제로 읽었다");
  seen.length = 0;
  assert.equal(await headlessAdminFor({ tokenSource: "session", scopes: ["admin"] }, "ghost", lookup), true,
    "토큰(세션) admin 이면 관리자 — 구성원 조회가 비어 오는 자리(보조 워크스페이스)에서도 종전보다 좁아지지 않는다");
  assert.deepEqual(seen, [], "토큰이 이미 관리자면 묻지 않는다");
  assert.equal(await headlessAdminFor({ tokenSource: "static", scopes: ["admin"] }, "boss", lookup), false,
    "회수할 수 없는 정적 토큰은 정책을 못 쓴다(web.ts B5 와 같은 선)");
  assert.equal(await headlessAdminFor({ tokenSource: "db", scopes: ["admin"], appId: "some-app" }, "boss", lookup), false,
    "앱 세션 토큰도 못 쓴다(requireAppTool 과 같은 선)");
  assert.equal(await headlessAdminFor({ scopes: "admin" }, "staff", lookup), false, "모르는 모양의 토큰 권한은 권한이 아니다");
});

await t("★ M6·M8 «연결됨» 한 벌 — 화면의 버튼 조건과 서버의 409 가 같은 규칙", () => {
  const row = (kind: string, o: { scope_key?: string | null; has_secret?: boolean } = {}) => ({ kind, scope_key: "", has_secret: true, ...o });
  assert.equal(hasHeadlessCredential([row("claude_setup_token")]), true);
  assert.equal(hasHeadlessCredential([row("codex_auth_json")]), true, "codex 만 있어도 판은 돈다");
  assert.equal(hasHeadlessCredential([row("claude_setup_token", { has_secret: false })]), false, "행만 있고 값이 없다");
  assert.equal(hasHeadlessCredential([row("claude_setup_token", { scope_key: "repo-x" })]), false, "기본 칸이 아니다(판은 기본 칸을 빌린다)");
  assert.equal(hasHeadlessCredential([row("anthropic_api_key")]), false, "판이 빌리는 종류가 아니다");
  assert.equal(hasHeadlessCredential([]), false);
  assert.equal(headlessCredentialRow([row("claude_setup_token", { scope_key: null })], "claude")?.kind, "claude_setup_token", "칸이 비어 온 행도 기본 칸이다");
  assert.equal(headlessCredentialRow([row("claude_setup_token")], "codex"), undefined);
});

/** 화면 정하기의 가짜 의존성 — 무엇이 불렸나를 센다. */
function claimDeps(o: { cred?: boolean; policy?: { current: string | null; source: "db" | "env" | "default" }; fillResult?: boolean } = {}) {
  const calls = { hasCredential: [] as string[], policy: 0, fill: [] as unknown[][] };
  const deps: ClaimDeps = {
    hasCredential: async (id) => { calls.hasCredential.push(id); return o.cred ?? true; },
    policy: async () => { calls.policy++; return o.policy ?? { current: null, source: "default" }; },
    fillRunner: async (...a) => { calls.fill.push(a); return o.fillResult ?? true; },
  };
  return { deps, calls };
}

await t("★ M6·M10 화면에서 정하기 — 관리자 · 자격 있음 · 미지정 → 요청한 본인으로 채운다", async () => {
  const { deps, calls } = claimDeps();
  assert.deepEqual(await claimRunnerFromScreen({ memberId: "boss", actor: "boss", isAdmin: true }, deps), { ok: true, runner: "filled" });
  assert.deepEqual(calls.fill, [["boss", "boss"]], "M10 대상은 요청한 본인");
  assert.deepEqual(calls.hasCredential, ["boss"], "배선 — 그 멤버의 자격을 실제로 물었다");
});

await t("★ M7·M8 비관리자는 403 · 자격이 없으면 409 — 둘 다 아무것도 바꾸지 않는다", async () => {
  const a = claimDeps();
  const r1 = await claimRunnerFromScreen({ memberId: "staff", actor: "staff", isAdmin: false }, a.deps);
  assert.equal(r1.ok === false && r1.status, 403);
  assert.deepEqual([a.calls.hasCredential.length, a.calls.policy, a.calls.fill.length], [0, 0, 0], "M7 아무것도 묻지도 쓰지도 않는다");
  const b = claimDeps({ cred: false });
  const r2 = await claimRunnerFromScreen({ memberId: "boss", actor: "boss", isAdmin: true }, b.deps);
  assert.equal(r2.ok === false && r2.status, 409);
  assert.match(r2.ok === false ? r2.error : "", /Claude 나 ChatGPT 에 로그인해 주세요/, "C4 무엇을 하면 되는지 말한다");
  assert.deepEqual([b.calls.policy, b.calls.fill.length], [0, 0], "M8 자격 없는 멤버를 앉히면 모든 맥락 잡이 멈춘다");
});

await t("★ M9 관리자가 비워 둔 자리 · 이미 정해진 자리는 그대로 — 결과로 말한다", async () => {
  const claim = (d: ClaimDeps) => claimRunnerFromScreen({ memberId: "boss", actor: "boss", isAdmin: true }, d);
  const cleared = claimDeps({ policy: { current: null, source: "db" } });
  assert.deepEqual(await claim(cleared.deps), { ok: true, runner: "cleared" });
  assert.equal(cleared.calls.fill.length, 0, "비운 것은 결정이다");
  const taken = claimDeps({ policy: { current: "other", source: "db" } });
  assert.deepEqual(await claim(taken.deps), { ok: true, runner: "already-set" });
  assert.equal(taken.calls.fill.length, 0);
  const raced = claimDeps({ fillResult: false });
  assert.deepEqual(await claim(raced.deps), { ok: true, runner: "already-set" }, "동시에 누가 먼저 채웠다");
});

await t("★ 배선 M1·M5·M10·M12 — 헤드리스 경로 셋이 판정 한 벌만 쓰고 · 정하기는 본인만 · 저장 결과를 로그에", () => {
  const r = code(src("../../terminal/routes.ts"));
  const from = r.indexOf('"/api/ui/me/headless-login/start"');
  const to = r.indexOf('app.post("/api/ui/me/ai-accounts/logout"');
  assert.ok(from > 0 && to > from, "헤드리스 경로 묶음을 찾았다");
  //  (#5965) 저장 · 상태 본문은 화면 경로와 AI 도구(me_headless_login)가 함께 쓰는 서비스로 옮겼다 — 경로 묶음 + 서비스가 한 벌.
  const block = r.slice(from, to) + "\n" + code(src("../../terminal/headless-login-service.ts"));
  assert.ok(block.includes("headlessLoginState(") && block.includes("headlessStatusOf("), "경로가 서비스 한 벌을 부른다");
  assert.equal((block.match(/await headlessAdminFor\((u|user|userOf\(req\)), me\)/g) || []).length, 4, "저장 · 상태 · 자세한 상태(#6657) · 정하기 네 자리 모두 한 벌");
  assert.ok(!/isAdmin\(|\.scopes\b|memberIsAdminNow\(/.test(block), "헤드리스 경로가 판정을 따로 만들지 않는다(토큰 권한·구성원 조회 직접 사용 금지)");
  assert.match(block, /secret: got\.captured, actor: me, isAdmin: await headlessAdminFor\((?:u|user), me\)/, "M1 저장");
  assert.match(block, /headlessStatusFor\(\{ memberId: me, isAdmin: await headlessAdminFor\((?:u|userOf\(req\)), me\) \}\)/, "M5 상태");
  const at = block.indexOf('app.post("/api/ui/me/headless/runner"');
  assert.ok(at > 0, "정하기 경로가 있다");
  const claim = block.slice(at, block.indexOf("}));", at));
  assert.match(claim, /claimRunnerFromScreen\(\{ memberId: me, actor: me, isAdmin: await headlessAdminFor\(userOf\(req\), me\) \}\)/);
  assert.ok(!/req\.(body|query|params)/.test(claim), "M10 요청에서 멤버를 읽지 않는다 — 대상은 인증된 본인");
  assert.match(claim, /throw new HttpError\(out\.status, out\.error\)/, "거절은 그 상태코드로");
  //  #6657 — 정해진 사람을 바꾸는 [내가 맡기] 도 대상은 본인뿐이고, 권한은 «로그인에 든 관리 권한» 만이다(구성원 역할만으로는 안 된다).
  const at2 = block.indexOf('app.post("/api/ui/me/headless/runner/replace"');
  const swap = block.slice(at2, block.indexOf("}));", at2));
  assert.match(swap, /replaceRunnerFromScreen\(\{ memberId: me, actor: me, basis: headlessAdminBasis\(userOf\(req\)\) \}\)/);
  assert.ok(!/req\.(body|query|params)|headlessAdminFor/.test(swap));
  assert.match(block, /logger\.info\(\{ member: me, harness: h, stored: r\.ok, runner: r\.ok \? r\.runner : null \}/, "M12");
  const hc = code(src("./headless-connect.ts"));
  assert.match(hc, /fillContextJobRunnerIfUnset\(memberId, actor, "headless-claim"\)/, "정하기의 감사 출처는 자동 채우기와 가른다");
  assert.match(hc, /fillContextJobRunnerIfUnset\(memberId, actor, "headless-connect"\)/);
  assert.match(hc, /hasCredential: async \(id\) => hasHeadlessCredential\(/, "409 판정은 «연결됨» 한 벌");
  assert.match(hc, /const c = headlessCredentialRow\(creds, h\);/, "화면의 «연결됨» 도 같은 한 벌");
});

await t("★ K29 관리자 근거(#4067) — 판의 결과는 토큰 없이 온다: 시작 때 근거를 적고 결과 때 잰다 · 근거로 잰 값 = 한 벌 판정", async () => {
  //  근거 표 — 토큰에서만 읽는다(구성원 조회 없음).
  assert.equal(headlessAdminBasis({ tokenSource: "static", scopes: ["admin"] }), "none");
  assert.equal(headlessAdminBasis({ tokenSource: "db", scopes: ["admin"], appId: "app-1" }), "none");
  assert.equal(headlessAdminBasis({ tokenSource: "session", scopes: ["admin"] }), "token");
  assert.equal(headlessAdminBasis({ tokenSource: "db", scopes: ["items"] }), "member");
  assert.equal(headlessAdminBasis({ scopes: "admin" }), "member", "모르는 모양의 권한은 토큰 근거가 아니다");
  assert.equal(headlessAdminBasis({}), "member");
  assert.deepEqual([...HEADLESS_ADMIN_BASES].sort(), ["member", "none", "token"], "DB CHECK 와 같은 셋");
  const SCHEMA = readFileSync(new URL("../schema/sessions-infra.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  assert.match(SCHEMA, /admin_basis TEXT NOT NULL DEFAULT 'none' CHECK \(admin_basis IN \('none','token','member'\)\)/,
    "모르면 관리자 아님(none)이 기본값");
  //  근거로 잰다 — member 는 **결과 때** 역할을 읽는다(시작과 결과 사이에 바뀐 역할이 이긴다).
  let role: string[] = ["admin"];
  const seen: string[] = [];
  const lookup = async (id: string) => { seen.push(id); return { state: "active", scopes: role }; };
  assert.equal(await adminFromBasis("member", "boss", lookup), true);
  role = ["items"];
  assert.equal(await adminFromBasis("member", "boss", lookup), false, "강등되면 결과 때 관리자가 아니다");
  assert.deepEqual(seen, ["boss", "boss"]);
  assert.equal(await adminFromBasis("token", "boss", lookup), true);
  assert.equal(await adminFromBasis("none", "boss", async () => ({ state: "active", scopes: ["admin"] })), false);
  for (const bad of [undefined, null, "", "admin", "TOKEN", 1, {}]) {
    assert.equal(await adminFromBasis(bad, "boss", async () => ({ state: "active", scopes: ["admin"] })), false, `모르는 근거 ${String(bad)} 는 닫힌 쪽`);
  }
  assert.equal(seen.length, 2, "token·none·모름은 구성원을 읽지 않는다");
  //  한 벌 — 같은 입력에서 (근거 → 판정) 과 종전 판정이 늘 같다.
  const users = [
    { tokenSource: "static", scopes: ["admin"] }, { tokenSource: "db", scopes: ["admin"], appId: "a" },
    { tokenSource: "session", scopes: ["admin"] }, { tokenSource: "db", scopes: ["items"] }, { scopes: "admin" },
  ];
  for (const who of ["boss", "staff"]) {
    const lk = async (id: string) => (id === "boss" ? { state: "active", scopes: ["admin"] } : { state: "active", scopes: [] });
    for (const u of users) {
      assert.equal(await adminFromBasis(headlessAdminBasis(u), who, lk), await headlessAdminFor(u, who, lk), `${who} ${JSON.stringify(u)}`);
    }
  }
});

// ── (#5999 결정 8) 구성원은 AI 로그인 한 번이면 된다 — 자료 정리 승인은 그 사람 계정으로 돌 때만 묻는다 ──
// 엣지 표(내 승인 × 워크스페이스 실행 계정 × 그 계정의 승인 × 나를 적은 레인 → 묻나 · 왜):
//  Q1 이미 승인됨                                   → 안 묻는다(stored)
//  Q2 승인됐지만 실패 중                             → 묻는다(failing) — 다시 받아야 풀린다
//  Q3 실행 계정 = 다른 사람 · 그 사람 승인 살아 있음   → 안 묻는다(runner_covers)
//  Q4 실행 계정 = 다른 사람 · 그 사람 승인 없음/실패   → 안 묻는다(runner_not_ready) — 내가 승인해도 소용없다
//  Q5 실행 계정 = 다른 사람 · 그 사람 상태를 못 읽음   → 안 묻는다(runner_not_ready) — «덮인다» 고 말하지 않는다
//  Q6 실행 계정 = 나                                 → 묻는다(i_am_runner)
//  Q7 실행 계정 없음                                 → 묻는다(no_runner) — 잡을 만든 사람 계정으로 돈다
//  Q8 나를 실행 계정으로 적은 레인·예약 작업이 켜져 있음 → 묻는다(lane_names_me) — 실행 계정이 따로 있어도
//  Q9 나를 적은 레인·작업이 있는지 못 읽음            → 묻는다(unknown) — 필요한 사람에게 «필요 없음» 이라 말하지 않는다
await t("Q1~Q8 자료 정리 승인이 필요한가 — 내 계정으로 돌 일이 없는 구성원에게는 묻지 않는다", () => {
  const base = { me: "kim", connected: false, failing: false, runner: "boss" as string | null, runnerReady: true as boolean | null, lanesNamingMe: 0 };
  assert.deepEqual(headlessNeedOf({ ...base, connected: true }), { needed: false, reason: "stored" });
  assert.deepEqual(headlessNeedOf({ ...base, connected: true, failing: true }), { needed: true, reason: "failing" });
  assert.deepEqual(headlessNeedOf(base), { needed: false, reason: "runner_covers" });
  assert.deepEqual(headlessNeedOf({ ...base, runnerReady: false }), { needed: false, reason: "runner_not_ready" });
  assert.deepEqual(headlessNeedOf({ ...base, runnerReady: null }), { needed: false, reason: "runner_not_ready" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "kim" }), { needed: true, reason: "i_am_runner" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: null }), { needed: true, reason: "no_runner" });
  assert.deepEqual(headlessNeedOf({ ...base, lanesNamingMe: 1 }), { needed: true, reason: "lane_names_me" });
  assert.deepEqual(headlessNeedOf({ ...base, lanesNamingMe: null }), { needed: true, reason: "unknown" }, "★ 못 읽었는데 «필요 없음» 이라 말한다");
  assert.deepEqual(headlessNeedOf({ ...base, connected: true, lanesNamingMe: null }), { needed: false, reason: "stored" }, "이미 승인된 사람은 못 읽어도 다시 묻지 않는다");
});

// ── (#5999 «B 방식») Claude 세션 로그인이 있으면 내 계정으로 도는 일도 따로 승인할 것이 없다 ──
//  Q10 실행 계정 없음 + 세션 로그인        → 안 묻는다(session_login)
//  Q11 내가 실행 계정 + 세션 로그인        → 안 묻는다(session_login)
//  Q12 나를 적은 레인 + 세션 로그인        → 안 묻는다(session_login)
//  Q13 못 읽음 + 세션 로그인              → 안 묻는다(session_login) — 무엇이 내 계정으로 돌든 그 로그인으로 돈다
//  Q14 세션 로그인을 모름(null) · 없음     → 종전 판정 그대로(묻는다)
//  Q15 실행 계정이 다른 사람               → 내 세션 로그인과 무관하게 그 사람 쪽 판정(runner_covers · runner_not_ready)
//  Q16 저장된 승인이 실패 중               → 세션 로그인이 있어도 묻는다(failing) — 승인이 늘 먼저 쓰이므로 그것을 고쳐야 한다
await t("Q10~Q16 세션 로그인이 있으면 두 번째 승인을 묻지 않는다 — 내 계정으로 도는 경우에만", () => {
  const base = { me: "kim", connected: false, failing: false, runner: null as string | null, runnerReady: null as boolean | null, lanesNamingMe: 0 as number | null, sessionLogin: true as boolean | null };
  assert.deepEqual(headlessNeedOf(base), { needed: false, reason: "session_login" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "kim" }), { needed: false, reason: "session_login" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "boss", lanesNamingMe: 2 }), { needed: false, reason: "session_login" });
  assert.deepEqual(headlessNeedOf({ ...base, lanesNamingMe: null }), { needed: false, reason: "session_login" });
  assert.deepEqual(headlessNeedOf({ ...base, sessionLogin: null }), { needed: true, reason: "no_runner" }, "★ 모르는데 «필요 없음» 이라 말한다");
  assert.deepEqual(headlessNeedOf({ ...base, sessionLogin: false, runner: "kim" }), { needed: true, reason: "i_am_runner" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "boss", runnerReady: true }), { needed: false, reason: "runner_covers" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "boss", runnerReady: false }), { needed: false, reason: "runner_not_ready" });
  assert.deepEqual(headlessNeedOf({ ...base, connected: true, failing: true }), { needed: true, reason: "failing" });
  //  Q17 ★ 세션 로그인으로 돈 작업이 자격 때문에 실패하고 있으면 «필요 없음» 이라 말하지 않는다 — 종전 판정으로 내려가 승인을 권한다.
  assert.deepEqual(headlessNeedOf({ ...base, sessionFailing: true }), { needed: true, reason: "no_runner" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "kim", sessionFailing: true }), { needed: true, reason: "i_am_runner" });
  assert.deepEqual(headlessNeedOf({ ...base, runner: "boss", lanesNamingMe: 1, sessionFailing: true }), { needed: true, reason: "lane_names_me" });
  //  실행 계정이 다른 사람이면 내 실패 여부와 무관하다(내 계정으로 도는 일이 아니다).
  assert.deepEqual(headlessNeedOf({ ...base, runner: "boss", runnerReady: true, sessionFailing: true }), { needed: false, reason: "runner_covers" });
  //  이미 승인된 사람은 레인·실행 계정과 무관하게 다시 묻지 않는다.
  assert.deepEqual(headlessNeedOf({ ...base, connected: true, runner: null, lanesNamingMe: 3 }), { needed: false, reason: "stored" });
});

await t("Q18 «지금도 실패 중» — 가장 최근 자격 실패가 하루 안이고 그 뒤 성공이 없을 때만", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  assert.equal(sessionFailingOf({ at: at(1) }, null, NOW), true);
  assert.equal(sessionFailingOf({ at: at(1) }, at(5), NOW), true, "성공이 실패보다 앞이면 여전히 실패 중");
  assert.equal(sessionFailingOf({ at: at(5) }, at(1), NOW), false, "그 뒤에 성공했으면 풀린다");
  assert.equal(sessionFailingOf({ at: at(SESSION_FAIL_WINDOW_MS / 3_600_000 + 1) }, null, NOW), false, "하루 넘은 실패는 지난 일");
  assert.equal(sessionFailingOf(null, null, NOW), false);
  assert.equal(sessionFailingOf({ at: "garbage" }, null, NOW), false);
});

// ── #6657 — 자료 정리를 내가 맡기 · 한 AI 의 상태 ──
await t("★ T1 자료 정리를 내가 맡기 — 관리 권한이 든 로그인만 · 자격이 있어야 · 거절이면 아무것도 쓰지 않는다", async () => {
  const calls: string[] = [];
  const deps = (has: boolean) => ({ hasCredential: async () => has, setRunner: async (id: string) => { calls.push("set:" + id); }, clearJobs: async () => { calls.push("clear"); return 2; } });
  for (const basis of ["none", "member"] as const) {
    const r = await replaceRunnerFromScreen({ memberId: "kim", actor: "kim", basis }, deps(true));
    assert.equal(r.ok, false); assert.equal((r as { status: number }).status, 403, basis);
  }
  assert.equal(((await replaceRunnerFromScreen({ memberId: "kim", actor: "kim", basis: "token" }, deps(false))) as { status: number }).status, 409);
  assert.deepEqual(calls, []);
  assert.deepEqual(await replaceRunnerFromScreen({ memberId: "kim", actor: "kim", basis: "token" }, deps(true)), { ok: true, runner: "replaced", jobs: 2 });
  assert.deepEqual(calls, ["clear", "set:kim"], "비우기가 먼저 — 도중에 실패해도 다시 누를 수 있게");
});
await t("T2 비우는 예약은 실제로 있는 액션이고, 일반 에이전트 예약은 아니다", async () => {
  const { CRON_ACTION_ALLOWLIST } = await import("../schema/sessions-infra.js");
  for (const a of CONTEXT_JOB_ACTIONS) assert.ok((CRON_ACTION_ALLOWLIST as readonly string[]).includes(a), a);
  assert.ok(!CONTEXT_JOB_ACTIONS.includes("agent_headless"));
});
await t("T3 한 AI 의 상태 — 없음 · 쓸 수 있음 · 한도(읽은 시각만) · 인증 실패", () => {
  const base = { connected: true, viaLogin: false, failure: null, okAt: null, limit: null };
  const at = "2026-12-20T00:00:00.000Z", later = "2026-12-20T01:00:00.000Z";
  assert.deepEqual(aiUseOf({ ...base, connected: false }), { state: "none", until: null, via_login: false });
  assert.deepEqual(aiUseOf(base), { state: "ok", until: null, via_login: false });
  assert.deepEqual(aiUseOf({ ...base, connected: false, viaLogin: true }), { state: "ok", until: null, via_login: true });
  assert.equal(aiUseOf({ ...base, viaLogin: true }).via_login, false, "따로 연결한 자격이 먼저다");
  assert.equal(aiUseOf({ ...base, limit: { until: at, exact: true } }).until, at);
  assert.deepEqual(aiUseOf({ ...base, limit: { until: at, exact: false } }), { state: "limit", until: null, via_login: false });
  assert.equal(aiUseOf({ ...base, failure: { at } }).state, "expired");
  assert.equal(aiUseOf({ ...base, failure: { at }, okAt: later }).state, "ok", "그 뒤에 성공했으면 지난 일");
  assert.equal(aiUseOf({ ...base, failure: { at: later }, okAt: at }).state, "expired");
  assert.deepEqual([aiUseOf({ ...base, failure: { at, plan: true } }).state, aiUseOf({ ...base, failure: { at, plan: true }, okAt: later }).state, aiUseOf({ ...base, connected: false, failure: { at, plan: true } }).state], ["plan", "ok", "none"], "구독이 막힌 것은 인증 실패와 다르게 보인다(#6830)");
});

// ── #6830 — 자료 정리용 로그인을 따로 해야 하나 ──
await t("★ T4 중앙 로그인을 이 일에 쓰지 않는 곳에서만 묻고, 그것이 없어 멈춰 있을 때만 필요하다고 말한다", () => {
  const EARLY = "2026-12-20T00:00:00.000Z", LATE = "2026-12-20T01:00:00.000Z", row = (o: { connected?: boolean; needed?: boolean; failed?: string } = {}) => ({ connected: false, needed: true, failure: o.failed ? { at: o.failed } : null, ...o });
  const of = (rows: Array<ReturnType<typeof row>>, o: { central?: "all" | "some" | "none" | null; lastOk?: string | null } = {}) => separateLoginOf({ central: "none", lastOk: null, ...o, rows });
  assert.equal(of([row(), row()], { central: "all" }), null, "중앙 로그인으로 도는 곳"); assert.equal(of([row(), row()], { central: null }), null, "확인하지 못했다");
  assert.deepEqual(of([row(), row()], { central: "some" }), { state: "none", needed: false }, "한 AI 라도 중앙 로그인으로 돌면 거기에 로그인하면 된다 — 먼저 말하지 않는다");
  assert.deepEqual(of([row(), row()]), { state: "none", needed: true });
  assert.equal(of([row({ connected: true, needed: false }), row()]), null, "쓸 수 있는 것을 하나 해 두었다");
  assert.equal(of([row({ connected: true, failed: LATE }), row({ connected: true, needed: false })]), null, "하나가 막혀도 다른 하나로 돈다");
  assert.deepEqual(of([row({ connected: true, failed: LATE }), row()]), { state: "expired", needed: true });
  assert.deepEqual(of([row({ connected: true, failed: LATE }), row({ needed: false })]), { state: "expired", needed: false }, "내 이름으로 도는 일이 없다");
  //  해 둔 것이 모두 구독 때문에 막혔을 때만 구독이라고 한다 — 하나라도 로그인이 풀렸으면 다시 로그인하는 것이 먼저다.
  const planned = { connected: true, needed: true, failure: { at: LATE, plan: true as const } }; assert.equal(of([planned, row()])!.state, "plan"); assert.equal(of([planned, row({ connected: true, failed: LATE })])!.state, "expired"); assert.equal(of([planned, planned])!.state, "plan");
  assert.deepEqual(of([row(), row()], { lastOk: LATE }), { state: "none", needed: false }, "다른 계정으로 잘 돌고 있다");
  assert.deepEqual(of([row({ failed: EARLY }), row()], { lastOk: LATE }), { state: "none", needed: false }, "막힌 뒤에 다시 잘 돌았다");
  assert.deepEqual(of([row({ failed: LATE }), row()], { lastOk: EARLY }), { state: "none", needed: true }, "잘 돌다가 막혔다");
});

console.log(`\n${pass} passed`);
