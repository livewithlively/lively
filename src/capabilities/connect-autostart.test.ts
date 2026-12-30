// 연결을 허용하면 기본 범위로 수집을 켠다(#5999 · 2026-12-12 상민 «기본 범위로 바로 수집 켜기로 가») — 판정과 흐름.
//  의존을 주입해 **부작용(켜기 호출 기록)** 으로 잰다 — 무엇을 어떤 입력으로 켰고, 무엇은 건드리지 않았나.
//  실행: npm run build && node dist/capabilities/connect-autostart.test.js
//  red 입증(신규 판정이라 mutation): «이미 있으면 그대로» · 권한 확인 · 메일 공개범위 · 봇 수집기 · 구글 켜진 것 유지를 각각 빼면
//   A2 · A3 · A7 · B2 · C3 이 빨갛다.
//
//  엣지 표(행마다 단언)
//   A1 ★ 수집 권한이 있고 내 수집기가 없다 → 기본 범위({enabled:true})로 켠다 · started
//   A2 ★ 내 수집기가 이미 있다(꺼 둔 것) → 켜기를 부르지 않는다 · kept(재연결이 꺼 둔 수집을 되살리지 않는다)
//   A3 ★ 수집 권한이 없다 → 상태도 켜기도 부르지 않는다 · no-permission(권한을 넓히지 않는다)
//   A4 구성원을 못 찾는다 → no-member · 아무것도 부르지 않는다
//   A5 켜기가 못 켰다고 답한다 → needs_connect not-connected · needs_scope needs-scope · 그 밖 refused
//   A6 의존이 던지면 그대로 올린다(부른 쪽이 삼키고 로그로 남긴다 — 여기서 삼키면 실패가 «켰다» 처럼 보인다)
//   A7 ★ 메일(아웃룩) — 공개범위를 적용하지 않는 워크스페이스면 켜지 않는다(mail-open) · 적용하면 켠다
//   A8 앱마다 제 창구만 부른다(리니어 연결이 슬랙을 켜지 않는다)
//   B1 슬랙 — 내 공개 채널 수집기도 봇 수집기도 없다 → {enabled:true, bot:true} · 채널은 넣지 않는다
//   B2 ★ 슬랙 — 봇 수집기가 이미 있다 → bot:false(관리자가 꺼 둔 봇 수집 · 정해 둔 봇 채널을 건드리지 않는다)
//   B3 슬랙 — 내 공개 채널 수집기가 이미 있다 → kept
//   C1 구글 — 드라이브만 허용 · 수집기 없음 → services ["drive"]
//   C2 ★ 구글 — 드라이브+지메일 허용 · 공개범위 미적용 → 드라이브만 · 적용 → 둘 다
//   C3 ★ 구글 — 지메일이 이미 켜져 있고 드라이브가 새로 닿는다 → 지메일을 함께 실어 그대로 둔다(안 실으면 꺼진다)
//   C4 ★ 구글 — 드라이브를 꺼 뒀고 새로 닿는 것이 없다 → kept(되살리지 않는다)
//   C5 구글 — 새로 닿는 것이 지메일뿐인데 공개범위 미적용 → mail-open
//   C6 구글 — 닿는 범위가 없고 수집기도 없다 → nothing
//   C7 구글 — 지금 팔지 않는 서비스(offered:false)는 켜지 않는다
//   C8 ★ 구글 — 드라이브를 꺼 뒀고 지메일이 새로 닿는다 → 지메일만(꺼 둔 드라이브는 싣지 않는다)
//   D  켜기 응답 풀이 — ok+enabled 만 started · 빈 값 · 문자열은 refused
//   E1 ★ 활성인 사람 구성원만 — 비활성 · 사람이 아닌 구성원 · 없는 구성원의 연결로는 켜지 않는다(웹 로그인과 같은 조건)
//   E2 ★ 메일 — 공개범위를 적용해도 구성원 이메일(메일함 주인)을 모르면 켜지 않는다 · 흐름에서도 mail-open
//   E3 ★ 상태를 못 읽었거나 꼴이 다르다(collector_id 칸이 없다) → 켜지 않는다(«없다» 로 읽어 늘 켜지 않게)
//   E4 시간 제한 — 빨리 끝나면 값 · 오래 걸리면 «아직» 으로 돌아오고 일은 뒤에서 끝까지 간다 · 경계(딱 그 시간)
//   W  배선(소스) — 사람의 허용이 끝난 일곱 자리에서만 고리를 부르고 토큰 갱신 길에서는 부르지 않는다 · 켜기 출처 · 권한 · 공개범위 축
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  autostartCollect, eligibleMember, googlePlan, mailAllowed, memberAppPlan, outcomeOfEnable, slackPlan, withinTime,
  type AutostartApp, type AutostartDeps, type AutostartPlan,
} from "./connect-autostart.js";

let pass = 0, fail = 0;
const t = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};

const APPS = ["slack", "linear", "github", "google", "outlook", "onedrive", "dropbox"] as const;
type App = (typeof APPS)[number];
const USER = { userId: "u1", email: "u1@example.invalid", scopes: ["memory"], projects: ["*"] } as never;

/** 호출 기록이 남는 가짜 의존. plans = 앱마다 계획(없으면 «수집기 없음 → 켠다») · enableSays = 켜기 응답. */
function fake(o: {
  member?: boolean; can?: boolean; vis?: boolean; plans?: Partial<Record<App, (mailOk: boolean) => AutostartPlan>>;
  enableSays?: unknown; planThrows?: boolean; email?: string;
} = {}) {
  const log = { principal: 0, plan: [] as App[], enable: [] as Array<{ app: App; input: Record<string, unknown> }>, vis: 0 };
  const mk = (app: App): AutostartApp => ({
    plan: async (_u, x) => {
      log.plan.push(app);
      if (o.planThrows) throw new Error("상태 DB 오류");
      return (o.plans?.[app] ?? (() => ({ input: { enabled: true } })))(x.mailOk);
    },
    enable: async (_u, input) => { log.enable.push({ app, input }); return o.enableSays ?? { ok: true, enabled: true }; },
  });
  const deps: AutostartDeps = {
    principal: async () => { log.principal++; return o.member === false ? null : (o.email === undefined ? USER : ({ ...(USER as object), email: o.email } as never)); },
    canCollect: () => o.can !== false,
    visibilityOn: async () => { log.vis++; return o.vis !== false; },
    apps: { slack: mk("slack"), linear: mk("linear"), github: mk("github"), google: mk("google"), outlook: mk("outlook"), onedrive: mk("onedrive"), dropbox: mk("dropbox") },
  };
  return { deps, log };
}

await t("A1 ★ 수집 권한이 있고 내 수집기가 없다 → 기본 범위로 켠다 · started", async () => {
  const { deps, log } = fake({ plans: { linear: () => memberAppPlan({ collector_id: null }, { mail: false, mailOk: true }) } });
  const r = await autostartCollect("linear", "u1", deps);
  assert.deepEqual(r, { app: "linear", member: "u1", outcome: "started" });
  assert.deepEqual(log.enable, [{ app: "linear", input: { enabled: true } }], "★ 기본 범위(범위 입력 없음)로 켜지 않았다");
});

await t("A2 ★ 내 수집기가 이미 있다(꺼 둔 것) → 켜기를 부르지 않는다 · kept", async () => {
  const { deps, log } = fake({ plans: { github: () => memberAppPlan({ collector_id: 7 }, { mail: false, mailOk: true }) } });
  const r = await autostartCollect("github", "u1", deps);
  assert.equal(r.outcome, "kept");
  assert.equal(log.enable.length, 0, "★ 이미 있는 수집기를 다시 켰다(사람이 꺼 둔 수집 · 정해 둔 범위가 되돌아간다)");
});

await t("A3 ★ 수집 권한이 없다 → 상태도 켜기도 부르지 않는다 · no-permission", async () => {
  const { deps, log } = fake({ can: false });
  const r = await autostartCollect("slack", "u1", deps);
  assert.equal(r.outcome, "no-permission");
  assert.deepEqual([log.plan.length, log.enable.length], [0, 0], "★ 권한 없는 사람의 연결로 수집을 켰다(권한을 넓혔다)");
});

await t("A4 구성원을 못 찾는다 → no-member · 아무것도 부르지 않는다", async () => {
  const { deps, log } = fake({ member: false });
  assert.equal((await autostartCollect("linear", "ghost", deps)).outcome, "no-member");
  assert.deepEqual([log.plan.length, log.enable.length], [0, 0]);
});

await t("A5 켜기가 못 켰다고 답한다 → not-connected · needs-scope · refused", async () => {
  const says = async (v: unknown) => (await autostartCollect("linear", "u1", fake({ enableSays: v }).deps)).outcome;
  assert.equal(await says({ ok: false, needs_connect: true }), "not-connected");
  assert.equal(await says({ ok: false, needs_scope: true }), "needs-scope");
  assert.equal(await says({ ok: false }), "refused");
  assert.equal(await says({ ok: true, enabled: false }), "refused", "켜지지 않았는데 켰다고 한다");
});

await t("A6 의존이 던지면 그대로 올린다(삼키면 실패가 «켰다» 처럼 보인다)", async () => {
  await assert.rejects(() => autostartCollect("linear", "u1", fake({ planThrows: true }).deps), /상태 DB 오류/);
});

await t("A7 ★ 메일(아웃룩) — 공개범위를 적용하지 않는 워크스페이스면 켜지 않는다 · 적용하면 켠다", async () => {
  const plans = { outlook: (mailOk: boolean) => memberAppPlan({ collector_id: null }, { mail: true, mailOk }) };
  const off = fake({ vis: false, plans });
  assert.equal((await autostartCollect("outlook", "u1", off.deps)).outcome, "mail-open");
  assert.equal(off.log.enable.length, 0, "★ 메일이 모두에게 보이는 워크스페이스에서 메일 수집을 저절로 켰다");
  const on = fake({ vis: true, plans });
  assert.equal((await autostartCollect("outlook", "u1", on.deps)).outcome, "started");
  //  메일이 아닌 앱은 공개범위와 무관하게 켠다
  assert.deepEqual(memberAppPlan({ collector_id: null }, { mail: false, mailOk: false }), { input: { enabled: true } });
});

await t("A8 앱마다 제 창구만 부른다", async () => {
  for (const app of APPS) {
    const { deps, log } = fake();
    await autostartCollect(app, "u1", deps);
    assert.deepEqual([log.plan, log.enable.map((e) => e.app)], [[app], [app]], `${app} 연결이 다른 앱의 창구를 불렀다`);
  }
});

await t("B1 슬랙 — 수집기가 하나도 없다 → {enabled:true, bot:true} · 채널은 넣지 않는다", () => {
  assert.deepEqual(slackPlan({ search: { collector_id: null }, bot: { collector_id: null } }), { input: { enabled: true, bot: true } });
});
await t("B2 ★ 슬랙 — 봇 수집기가 이미 있다 → bot:false", () => {
  assert.deepEqual(slackPlan({ search: { collector_id: null }, bot: { collector_id: 3 } }), { input: { enabled: true, bot: false } },
    "★ 이미 있는 봇 수집기(워크스페이스에 하나)를 구성원의 연결이 다시 켠다");
});
await t("B3 슬랙 — 내 공개 채널 수집기가 이미 있다 → kept", () => {
  assert.deepEqual(slackPlan({ search: { collector_id: 9 }, bot: { collector_id: null } }), { skip: "kept" });
});

const G = (service: string, o: Partial<{ enabled: boolean; collector_id: number | null; scope_ok: boolean; offered: boolean }> = {}) =>
  ({ service, enabled: false, collector_id: null, scope_ok: false, offered: true, ...o });

await t("C1 구글 — 드라이브만 허용 · 수집기 없음 → [drive]", () => {
  assert.deepEqual(googlePlan({ collectors: [G("drive", { scope_ok: true }), G("gmail")] }, { mailOk: true }), { input: { enabled: true, services: ["drive"] } });
});
await t("C2 ★ 구글 — 드라이브+지메일 허용 · 공개범위 미적용 → 드라이브만 · 적용 → 둘 다", () => {
  const st = { collectors: [G("drive", { scope_ok: true }), G("gmail", { scope_ok: true })] };
  assert.deepEqual(googlePlan(st, { mailOk: false }), { input: { enabled: true, services: ["drive"] } }, "★ 모두에게 보이는 워크스페이스에서 메일을 저절로 켠다");
  assert.deepEqual(googlePlan(st, { mailOk: true }), { input: { enabled: true, services: ["drive", "gmail"] } });
});
await t("C3 ★ 구글 — 지메일이 이미 켜져 있고 드라이브가 새로 닿는다 → 지메일을 함께 싣는다", () => {
  const p = googlePlan({ collectors: [G("drive", { scope_ok: true }), G("gmail", { scope_ok: true, enabled: true, collector_id: 4 })] }, { mailOk: false });
  assert.deepEqual(p, { input: { enabled: true, services: ["gmail", "drive"] } }, "★ 켜져 있던 수집을 안 실어 꺼지게 한다(구글 켜기는 빠진 것을 끈다)");
});
await t("C4 ★ 구글 — 드라이브를 꺼 뒀고 새로 닿는 것이 없다 → kept", () => {
  assert.deepEqual(googlePlan({ collectors: [G("drive", { scope_ok: true, collector_id: 2 }), G("gmail")] }, { mailOk: true }), { skip: "kept" },
    "★ 꺼 둔 수집을 재연결이 되살린다");
});
await t("C5 구글 — 새로 닿는 것이 지메일뿐인데 공개범위 미적용 → mail-open", () => {
  assert.deepEqual(googlePlan({ collectors: [G("drive"), G("gmail", { scope_ok: true })] }, { mailOk: false }), { skip: "mail-open" });
});
await t("C6 구글 — 닿는 범위가 없고 수집기도 없다 → nothing", () => {
  assert.deepEqual(googlePlan({ collectors: [G("drive"), G("gmail")] }, { mailOk: true }), { skip: "nothing" });
  assert.deepEqual(googlePlan({ collectors: [] }, { mailOk: true }), { skip: "nothing" });
});
await t("C7 구글 — 지금 팔지 않는 서비스는 켜지 않는다", () => {
  assert.deepEqual(googlePlan({ collectors: [G("drive", { scope_ok: true, offered: false })] }, { mailOk: true }), { skip: "nothing" });
});
await t("C8 ★ 구글 — 드라이브를 꺼 뒀고 지메일이 새로 닿는다 → 지메일만", () => {
  const p = googlePlan({ collectors: [G("drive", { scope_ok: true, collector_id: 2 }), G("gmail", { scope_ok: true })] }, { mailOk: true });
  assert.deepEqual(p, { input: { enabled: true, services: ["gmail"] } }, "★ 꺼 둔 드라이브를 함께 켠다");
});

await t("C9 ★ 구글 캘린더(#6921) — 개인 일정이라 메일과 같은 조건이다: 공개범위 미적용이면 저절로 켜지 않는다", () => {
  const only = { collectors: [G("drive"), G("calendar", { scope_ok: true })] };
  assert.deepEqual(googlePlan(only, { mailOk: false }), { skip: "mail-open" }, "★ 모두에게 보이는 워크스페이스에서 일정을 저절로 켠다");
  assert.deepEqual(googlePlan(only, { mailOk: true }), { input: { enabled: true, services: ["calendar"] } });
});

await t("D 켜기 응답 풀이 — ok+enabled 만 started", () => {
  assert.equal(outcomeOfEnable({ ok: true, enabled: false, kept: true }), "kept");
  assert.equal(outcomeOfEnable({ ok: true, enabled: true }), "started");
  for (const v of [null, undefined, "ok", {}, { ok: true }, { enabled: true }]) assert.equal(outcomeOfEnable(v), "refused", JSON.stringify(v));
});

await t("E1 ★ 활성인 사람 구성원만 — 비활성 · 사람이 아닌 구성원 · 없는 구성원은 아니다", () => {
  assert.equal(eligibleMember({ state: "active", kind: "human" }), true);
  for (const m of [{ state: "inactive", kind: "human" }, { state: "active", kind: "agent" }, { state: "active" }, { kind: "human" }, {}, null, undefined]) {
    assert.equal(eligibleMember(m), false, `★ 켜면 안 되는 구성원을 받아 준다: ${JSON.stringify(m)}`);
  }
});

await t("E2 ★ 메일 — 공개범위를 적용해도 메일함 주인(구성원 이메일)을 모르면 켜지 않는다", async () => {
  assert.deepEqual([mailAllowed(true, "a@example.invalid"), mailAllowed(true, ""), mailAllowed(true, "  "), mailAllowed(true, null), mailAllowed(false, "a@example.invalid")],
    [true, false, false, false, false]);
  const plans = { outlook: (mailOk: boolean) => memberAppPlan({ collector_id: null }, { mail: true, mailOk }) };
  const noMail = fake({ vis: true, email: "", plans });
  assert.equal((await autostartCollect("outlook", "u1", noMail.deps)).outcome, "mail-open");
  assert.equal(noMail.log.enable.length, 0, "★ 주인을 모르는 메일함의 수집을 저절로 켰다(«나만» 에 잇지 못한다)");
});

await t("E3 ★ 상태를 못 읽었거나 꼴이 다르다 → 켜지 않는다", () => {
  for (const st of [null, undefined, {}, { id: 3 }]) {
    assert.deepEqual(memberAppPlan(st as never, { mail: false, mailOk: true }), { skip: "refused" }, `★ 상태 꼴이 다른데 «수집기 없음» 으로 읽어 켠다: ${JSON.stringify(st)}`);
  }
});

await t("E4 시간 제한 — 빨리 끝나면 값 · 오래 걸리면 «아직» 이고 일은 끝까지 간다", async () => {
  assert.deepEqual(await withinTime(Promise.resolve(7), 50), { done: true, value: 7 });
  let finished = false;
  const slow = new Promise<number>((res) => setTimeout(() => { finished = true; res(1); }, 120));
  const t0 = Date.now();
  assert.deepEqual(await withinTime(slow, 30), { done: false }, "오래 걸리는 일을 끝까지 기다렸다(콜백 화면이 멈춘다)");
  assert.ok(Date.now() - t0 < 110, "시간 제한보다 오래 붙잡았다");
  await slow;
  assert.equal(finished, true, "시간이 지났다고 일을 버렸다");
  await assert.rejects(() => withinTime(Promise.reject(new Error("boom")), 50), /boom/);
});

await t("W 배선 — 사람의 허용이 끝난 일곱 자리에서만 고리를 부르고 갱신 길에서는 안 부른다 · 켜기 출처 · 권한 · 공개범위 축", () => {
  const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
  const broker = src("org/credentials/oauth-broker.ts");
  const fires = [...broker.matchAll(/await fireAppConnected\("(\w+)", /g)].map((m) => m[1]).sort();
  assert.deepEqual(fires, ["github", "github", "google", "google", "linear", "outlook", "slack"], "고리를 부르는 자리가 달라졌다(직결 콜백 · 중계 완료)");
  //  구글 저장 함수는 토큰 갱신도 지나간다 — 그 안에서 부르면 갱신 때마다 꺼 둔 수집을 살피게 된다.
  const saveGoogle = /async function saveGoogleInstall\([\s\S]*?\n\}/.exec(broker)?.[0] ?? "";
  assert.ok(saveGoogle.length > 0 && !saveGoogle.includes("fireAppConnected"), "★ 구글 토큰 갱신 길에서 고리를 부른다");
  assert.match(broker, /await appConnectedHook\(app, memberId, chooseRepos\)\.catch\(/, "고리의 실패가 연결 저장을 막는다");
  assert.equal(broker.match(/await fireAppConnected\("github", p\.m, p\.chooseRepos\);/g)?.length, 2,
    "직결과 중계 모두 저장소 선택 모드에도 도구를 준비해야 한다");
  const wire = src("capabilities/connect-autostart-wire.ts");
  assert.match(wire, /const tools = prepareTools\(app,[\s\S]*ensureHttpToolPresetGroup\(key, \{ actor: memberId, source: AUTOSTART_SOURCE \}\)[\s\S]*const collection = chooseRepos \? undefined : autostartCollect/);
  assert.match(wire, /canCollect: \(user\) => canManageWorkspace\(user\),/, "★ 수집 권한을 워크스페이스 관리 권한으로 재지 않는다");
  assert.match(wire, /visibilityOn: \(\) => axisOn\("source"\),/, "메일 판정이 자료 공개범위 축을 보지 않는다");
  assert.match(wire, /c\.handler\(input, user, \{ source: AUTOSTART_SOURCE \}\)/, "켜기가 출처(connect-autostart)를 남기지 않는다");
  assert.match(wire, /outlook: memberApp\(outlookCollectCapabilities, "outlook", true\),/, "아웃룩을 메일로 다루지 않는다");
  assert.match(wire, /if \(!m \|\| !eligibleMember\(m\)\) return null;/, "★ 비활성 · 사람이 아닌 구성원을 주체로 만든다");
  assert.match(wire, /const r = await withinTime\(work, AUTOSTART_TIMEOUT_MS\);/, "콜백 응답이 수집 켜기를 한없이 기다린다");
  assert.match(src("capabilities/connect-autostart.ts"), /mailOk: mailAllowed\(await d\.visibilityOn\(\), user\.email\)/, "★ 메일 판정이 메일함 주인을 보지 않는다");
  assert.match(wire, /linear: memberApp\(linearCollectCapabilities, "linear", false\),[\s\S]*github: memberApp\(githubCollectCapabilities, "github", false\),/);
  assert.match(src("apps/providers/connect/capabilities.ts"), /import "\.\.\/\.\.\/\.\.\/capabilities\/connect-autostart-wire\.js";/, "★ 고리에 거는 모듈을 아무도 불러오지 않는다(켜기가 통째로 안 돈다)");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
