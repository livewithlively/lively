// OAuth 콜백의 워크스페이스 문맥 — 콜백은 브라우저가 고정 주소로 돌아오는 요청이라 워크스페이스 신호가 없다. 연결을 시작한
//  워크스페이스를 서명된 state 에 싣고, 콜백이 그 문맥에서 돈다(withConsentWorkspace).
// 실행: npm run build && node dist/org/credentials/oauth-consent-workspace.test.js
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import * as broker from "./oauth-broker.js";
import { signState, verifyRelayState, verifyState, withConsentWorkspace } from "./oauth-broker.js";
import { currentTenant, withTenant } from "../tenant-context.js";

process.env.CONNECTOR_SECRET_KEY ||= "0".repeat(64);

let pass = 0;
const failed: string[] = [];
const t = (name: string, fn: () => Promise<void> | void): Promise<void> =>
  Promise.resolve().then(fn).then(
    () => { pass++; console.log(`ok  ${name}`); },
    (e) => { failed.push(name); console.log(`FAIL ${name}\n     ${String(e?.message ?? e).split("\n").join("\n     ")}`); },
  );

const WB = { id: "bbbbbbbb-0000-4000-8000-00000000000b", slug: "wb" };
const REGISTRY = { LIVELY_TENANCY_MODE: "registry" } as NodeJS.ProcessEnv;
const base = { m: "mem", s: "svc", k: "", n: "nonce" };
const lookupOnly = (known: { id: string; slug: string }[]) => async (slug: string) => known.find((w) => w.slug === slug) ?? null;
const slugInside = () => currentTenant()?.slug ?? null;

await t("signState: 워크스페이스 문맥 안에서 만들면 그 slug 를 싣고, 밖에서는 싣지 않는다", () => {
  assert.equal(verifyState(withTenant(WB, () => signState(base))).w, "wb");
  assert.equal(verifyState(withTenant(WB, () => signState(base))).wid, WB.id);
  assert.equal(verifyState(signState(base)).wid, undefined);
  assert.equal(verifyState(signState(base)).w, undefined);
});

await t("verifyState: w 는 서명 범위 안이다 — 다른 워크스페이스로 바꾸면 서명 불일치", () => {
  const tok = withTenant(WB, () => signState(base));
  const [body] = tok.split(".");
  const forged = JSON.parse(Buffer.from(body!, "base64url").toString("utf8"));
  forged.w = "primary-or-other";
  const forgedBody = Buffer.from(JSON.stringify(forged)).toString("base64url");
  assert.throws(() => verifyState(`${forgedBody}.${tok.split(".")[1]}`), /서명 불일치/);
  forged.w = WB.slug;
  forged.wid = "another-id";
  const replaced = Buffer.from(JSON.stringify(forged)).toString("base64url");
  assert.throws(() => verifyState(`${replaced}.${tok.split(".")[1]}`), /서명 불일치/);
});

function signedFixture(workspace: Record<string, unknown>): string {
  const key = Buffer.from(crypto.hkdfSync("sha256", Buffer.from("0".repeat(64), "hex"), Buffer.alloc(0), Buffer.from("lively-oauth-state-v1"), 32));
  const body = Buffer.from(JSON.stringify({ ...base, e: Math.floor(Date.now() / 1000) + 60, ...workspace })).toString("base64url");
  const mac = crypto.createHmac("sha256", key).update(body).digest().toString("base64url");
  return `${body}.${mac}`;
}

await t("verifyState: 주소나 번호가 잘못된 서명은 거절한다", () => {
  for (const bad of [{ w: 7 }, { w: WB.slug, wid: 7 }, { w: WB.slug, wid: " " }, { wid: WB.id }]) {
    assert.throws(() => verifyState(signedFixture(bad)), /필드 누락/);
  }
});

// 종전 동작: 콜백이 문맥 없이(primary) 돌아 둘째 워크스페이스에만 등록한 서버를 못 찾았다.
await t("withConsentWorkspace: state 의 워크스페이스 문맥에서 콜백 처리를 돈다", async () => {
  const st = withTenant(WB, () => signState(base));
  assert.equal(slugInside(), null);
  assert.equal(await withConsentWorkspace(st, async () => slugInside(), { lookup: lookupOnly([WB]), env: REGISTRY }), "wb");
});

await t("withConsentWorkspace: w 가 없는 state(primary·옛 state)는 지금 문맥 그대로", async () => {
  assert.equal(await withConsentWorkspace(signState(base), async () => slugInside(), { lookup: async () => { throw new Error("부르면 안 됨"); }, env: REGISTRY }), null);
});

await t("withConsentWorkspace: 등록부에 없는 워크스페이스면 처리하지 않고 던진다", async () => {
  const st = withTenant(WB, () => signState(base));
  let ran = false;
  await assert.rejects(withConsentWorkspace(st, async () => { ran = true; }, { lookup: lookupOnly([]), env: REGISTRY }), /찾지 못했습니다/);
  assert.equal(ran, false);
});

await t("withConsentWorkspace: 요청이 이미 다른 워크스페이스 문맥이면 처리하지 않고 던진다", async () => {
  const st = withTenant(WB, () => signState(base));
  let ran = false;
  await assert.rejects(withTenant({ id: "cccccccc-0000-4000-8000-00000000000c", slug: "wc" }, () =>
    withConsentWorkspace(st, async () => { ran = true; }, { lookup: lookupOnly([WB]), env: REGISTRY })), /워크스페이스가 다릅니다/);
  assert.equal(ran, false);
  assert.equal(await withTenant(WB, () => withConsentWorkspace(st, async () => slugInside(), { lookup: lookupOnly([]), env: REGISTRY })), "wb");
});

await t("회신 도중 주소를 재사용하면 현재 요청과 등록부 양쪽에서 저장하기 전에 멈춘다", async () => {
  const st = withTenant(WB, () => signState(base));
  const next = { slug: WB.slug, id: "cccccccc-0000-4000-8000-00000000000c" };
  let ran = false;
  const save = async () => { ran = true; };
  await assert.rejects(withTenant(next, () => withConsentWorkspace(st, save)), /워크스페이스가 다릅니다/);
  await assert.rejects(withConsentWorkspace(st, save, { lookup: lookupOnly([next]), env: REGISTRY }), /워크스페이스가 다릅니다/);
  const previous = signedFixture({ w: WB.slug });
  assert.throws(() => withTenant(WB, () => verifyRelayState(previous)), /다시 시작/);
  await assert.rejects(withConsentWorkspace(previous, save, { lookup: lookupOnly([WB]), env: REGISTRY }), /다시 시작/);
  assert.equal(ran, false);
});

await t("직접 연결은 완료할 웍스 번호가 다르거나 사라지면 서버를 찾기 전에 멈춘다", async () => {
  const st = withTenant(WB, () => signState(base));
  const next = { slug: WB.slug, id: "cccccccc-0000-4000-8000-00000000000c" };
  await assert.rejects(withTenant(next, () => broker.finishConsent(st, "test")), /워크스페이스가 다릅니다/);
  await assert.rejects(broker.finishConsent(st, "test"), /워크스페이스가 다릅니다/);
  const absent = signState(base);
  await assert.rejects(withTenant(next, () => withConsentWorkspace(absent, async () => undefined)), /워크스페이스가 다릅니다/);
});

await t("withConsentWorkspace: 등록부 모드가 아니거나 매니지드면 등록부를 찾지 않는다", async () => {
  const st = withTenant(WB, () => signState(base));
  const never = async () => { throw new Error("부르면 안 됨"); };
  assert.equal(await withConsentWorkspace(st, async () => slugInside(), { lookup: never, env: {} as NodeJS.ProcessEnv }), null);
  assert.equal(await withConsentWorkspace(st, async () => slugInside(), { lookup: never, env: { ...REGISTRY, LIVELY_TENANT_HEADER_SECRET: "s" } as NodeJS.ProcessEnv }), null);
});

await t("withConsentWorkspace: 위조·만료 state 는 fn 에 맡긴다(fn 안의 verifyState 가 거절한다)", async () => {
  assert.equal(await withConsentWorkspace("garbage", async () => "ran", { lookup: async () => null, env: REGISTRY }), "ran");
});

// ── 계정 서버가 중계해 마치는 연결 ──
const WC = { id: "cccccccc-0000-4000-8000-00000000000c", slug: "wc" };
const src = readFileSync(new URL("../../../src/org/credentials/oauth-broker.ts", import.meta.url), "utf8");
const RELAYED = [...src.matchAll(/export async function (complete\w+Install)\(/g)].map((m) => m[1]!);
type Complete = (state: string, response: unknown, third?: unknown) => Promise<unknown>;

await t("중계로 마치는 연결: 일곱 개를 모두 잰다(새로 생기면 여기서 늘어난다)", () => {
  assert.deepEqual([...RELAYED].sort(), ["completeFileAppInstall", "completeGithubAppInstall", "completeGoogleInstall", "completeLinearAppInstall", "completeMicrosoftInstall", "completeNotionInstall", "completeSlackInstall"]);
  for (const name of RELAYED) {
    const body = src.slice(src.indexOf(`export async function ${name}(`)).split(/\n}\n/)[0]!;
    assert.ok(body.includes("verifyRelayState(stateToken)") && !body.includes("verifyState(stateToken)"), `${name} 이 시작한 워크스페이스를 보지 않는다`);
  }
});

for (const name of RELAYED) {
  await t(`중계로 마치는 연결(${name}): 다른 워크스페이스에서 시작한 것 · 문맥 없이 온 것은 아무것도 저장하지 않고 거절한다`, async () => {
    const complete = (broker as unknown as Record<string, Complete>)[name]!;
    const other = withTenant(WB, () => signState(base)), none = signState(base);
    await assert.rejects(withTenant(WC, () => complete(other, { ok: true, access_token: "x" }, "1")), /워크스페이스가 다릅니다/);
    await assert.rejects(withTenant({ ...WC, slug: WB.slug }, () => complete(other, { ok: true }, "1")),
      /워크스페이스가 다릅니다/, "주소는 같고 웍스 번호만 바뀌었다");
    await assert.rejects(withTenant(WC, () => complete(none, { ok: true, access_token: "x" }, "1")), /워크스페이스가 다릅니다/, "워크스페이스를 싣지 않은 state");
    await assert.rejects(complete(other, { ok: true, access_token: "x" }, "1"), /워크스페이스가 다릅니다/, "워크스페이스 문맥 없이 온 완료");
  });
}

await t("verifyRelayState: 시작한 워크스페이스에서는 통과한다 · 워크스페이스가 없는 배포는 종전대로", () => {
  assert.equal(withTenant(WB, () => verifyRelayState(signState(base))).m, "mem");
  assert.equal(verifyRelayState(signState(base)).m, "mem");
});

console.log(`\n${pass} passed, ${failed.length} failed`);
if (failed.length) process.exitCode = 1;
