import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { createPasskeyChooser, siteHome } from "./browser-auth.mjs";

const preload = readFileSync(new URL("../preload/proton-web.cjs", import.meta.url), "utf8");
const ua = "Mozilla/5.0 lively-desktop/1 Chrome/150.0.0.0 Electron/43.10.0 Safari/537.36";
function page(origin, userAgent = ua) {
  const navigator = { userAgent };
  const pageWorld = vm.createContext({ navigator });
  const contextBridge = { executeInMainWorld({ func }) { vm.runInContext(`(${func})()`, pageWorld); } };
  vm.runInNewContext(preload, { location: { origin }, require: () => ({ contextBridge }) });
  return navigator.userAgent;
}

test("프로톤 웹의 계정과 메일, 캘린더만 웹 클라이언트로 분류된다", () => {
  for (const host of ["account", "mail", "calendar"]) {
    const origin = `https://${host}.proton.me`;
    assert.equal(page(origin), ua.replace(" Electron/43.10.0", ""));
    assert.equal(page(origin, "Lively"), "Lively");
  }
  for (const origin of ["https://mail.proton.me.example", "https://proton.me", "http://mail.proton.me",
    "https://account.proton.me:444", "https://example.org", "null"]) assert.equal(page(origin), ua);
});

const owner = { isFocused: () => true, isDestroyed: () => false };
const request = () => ({ frame: {}, relyingPartyId: "example.org", accounts: [
  { credentialId: "first", name: "첫 번째" }, { credentialId: "second", displayName: "다음\n계정" },
] });
test("사람이 선택한 계정만 응답하고 취소, 창 닫힘, 이동, 실패는 한 번만 취소한다", async () => {
  for (const action of ["select", "cancel", "gone", "moved", "error", "unfocused"]) {
    const details = request();
    const calls = [];
    const win = { isFocused: () => action !== "unfocused", isDestroyed: () => action === "gone" };
    let spec;
    const choose = createPasskeyChooser(() => win, async (_owner, opts) => {
      spec = opts;
      if (action === "error") throw Error();
      if (action === "moved") details.frame = null;
      return { response: action === "cancel" ? opts.cancelId : 1 };
    });
    await choose({}, details, id => calls.push(id));
    assert.deepEqual(calls, [action === "select" ? "second" : undefined]);
    if (action === "unfocused") assert.equal(spec, undefined);
    else {
      assert.deepEqual(spec.buttons, ["1. 첫 번째", "2. 다음 계정", "취소"]);
      assert.equal(spec.defaultId, spec.cancelId);
      assert.match(spec.message, /example\.org/);
    }
  }
});
test("한 창에서 동시에 들어온 요청은 대화상자를 겹쳐 띄우지 않는다", async () => {
  let count = 0;
  const choose = createPasskeyChooser(() => owner, async () => { count++; return { response: 0 }; });
  const calls = [];
  const run = () => choose({}, request(), id => calls.push(id));
  await Promise.all([run(), run()]);
  assert.equal(count, 1);
  assert.deepEqual(calls, [undefined, "first"]);
});
test("기본 브라우저에는 보안 연결의 첫 주소만 보낸다", () => {
  assert.equal(siteHome("https://example.org:8443/login/code?state=test#data"), "https://example.org:8443/");
  for (const u of ["https://name@example.org", "file:///tmp", "http://example.org", "javascript:void(0)", "invalid"]) assert.equal(siteHome(u), null);
});

const windowsPreload = readFileSync(new URL("../preload/windows-passkey.cjs", import.meta.url), "utf8");
// 웹 칸의 문서 하나를 흉내 낸다 — 운영체제로 가는 길(원래 get · create)이 몇 번 · 무엇으로 불렸는지 센다.
function passkeyPage(platform, { secure = true, protocol = "https:", source = windowsPreload } = {}) {
  const os = [];
  const direct = () => "native";
  const key = {
    isConditionalMediationAvailable: async () => true,
    getClientCapabilities: async function () {
      assert.equal(this, key);
      return { conditionalGet: true, conditionalCreate: true, hybridTransport: true };
    },
    isUserVerifyingPlatformAuthenticatorAvailable: direct,
  };
  class CredentialsContainer {
    get(options) { os.push({ self: this, options }); return "os-get"; }
    create(options) { os.push({ self: this, options, create: true }); return "os-create"; }
  }
  const native = { get: CredentialsContainer.prototype.get, create: CredentialsContainer.prototype.create };
  const credentials = new CredentialsContainer();
  const pageWorld = vm.createContext({ window: { PublicKeyCredential: key, CredentialsContainer }, navigator: { credentials } });
  const contextBridge = { executeInMainWorld({ func }) { vm.runInContext(`(${func})()`, pageWorld); } };
  vm.runInNewContext(source, { process: { platform }, window: { isSecureContext: secure }, location: { protocol }, require: () => ({ contextBridge }) });
  return { key, credentials, os, native, CredentialsContainer, direct };
}
const settled = (promise, ms = 30) => Promise.race([
  Promise.resolve(promise).then((v) => ({ value: v }), (e) => ({ error: e })),
  new Promise((r) => setTimeout(() => r("pending"), ms)),
]);
const pk = { challenge: new Uint8Array(32), rpId: "example.org", allowCredentials: [] };

// ── 엣지 표 (#6496 — 윈도우 웹 칸의 «Windows 보안 · 암호 키 선택» 자동 창) ─────────────────────
//  1 win32 · 자동 완성 요청(conditional + publicKey) · signal 없음   → 운영체제 0회 · 약속은 대기
//  2 win32 · 자동 완성 요청 · signal 이 나중에 취소                  → 운영체제 0회 · signal.reason 으로 거절
//  3 win32 · 자동 완성 요청 · signal 이 이미 취소                    → 운영체제 0회 · 곧바로 signal.reason 으로 거절
//  4 win32 · 직접 요청(mediation 없음 · optional · required)         → 운영체제 1회씩 · 같은 this · 같은 인자 · 반환값 그대로
//  5 win32 · conditional 인데 publicKey 가 없다(암호 등)              → 운영체제로 그대로
//  6 win32 · 등록(create) · 기능 조회 외 함수                         → 손대지 않는다
//  7 win32 · 기능 조회                                                → 자동 완성 «없음» · 다른 능력은 그대로
//  8 win32 · 바꾼 get 의 이름 · 인자 수 · toString                    → 이름 · 인자 수는 원래와 같고 toString 은 소스가 아닌 [native code]
//  9 맥 · 리눅스 · 보안 연결이 아님 · https 가 아님                   → 아무것도 바꾸지 않는다(자동 완성 요청도 운영체제로)
test("윈도우 웹 칸은 자동 완성용 패스키 요청을 운영체제에 넘기지 않는다 — 1·2·3", async () => {
  const p = passkeyPage("win32");
  assert.equal(await settled(p.credentials.get({ mediation: "conditional", publicKey: pk })), "pending", "1 signal 없는 자동 완성 요청이 끝나 버렸다");
  const later = new AbortController();
  const waiting = p.credentials.get({ mediation: "conditional", publicKey: pk, signal: later.signal });
  assert.equal(await settled(waiting), "pending", "2 취소 전인데 끝났다");
  later.abort();
  const two = await settled(waiting);
  assert.equal(two.error, later.signal.reason, "2 취소했는데 그 취소로 끝나지 않았다");
  const before = new AbortController(); before.abort(new Error("이미 취소"));
  const three = await settled(p.credentials.get({ mediation: "conditional", publicKey: pk, signal: before.signal }));
  assert.equal(three.error, before.signal.reason, "3 이미 취소된 요청이 곧바로 거절되지 않았다");
  assert.equal(p.os.length, 0, "★ 자동 완성 요청이 운영체제(윈도우 보안 창)까지 갔다");
});
test("직접 누른 패스키 요청과 다른 요청은 그대로 운영체제가 처리한다 — 4·5·6", () => {
  const p = passkeyPage("win32");
  const asked = [{ publicKey: pk }, { mediation: "optional", publicKey: pk }, { mediation: "required", publicKey: pk }, { mediation: "conditional", password: true }];
  for (const options of asked) assert.equal(p.credentials.get(options), "os-get");
  assert.deepEqual(p.os.map((c) => c.options), asked);
  assert.ok(p.os.every((c) => c.self === p.credentials), "운영체제로 가는 요청의 this 가 바뀌었다");
  assert.equal(p.credentials.create({ publicKey: pk }), "os-create");
  assert.equal(p.CredentialsContainer.prototype.create, p.native.create);
  assert.equal(p.key.isUserVerifyingPlatformAuthenticatorAvailable, p.direct);
});
test("윈도우에서 기능 조회는 자동 완성 없음으로 답하고 바꾼 함수는 원래 모양을 지킨다 — 7·8", async () => {
  const p = passkeyPage("win32");
  assert.equal(await p.key.isConditionalMediationAvailable(), false);
  assert.deepEqual({ ...await p.key.getClientCapabilities() }, { conditionalGet: false, conditionalCreate: true, hybridTransport: true });
  const get = p.CredentialsContainer.prototype.get;
  assert.notEqual(get, p.native.get);
  assert.deepEqual([get.name, get.length], [p.native.get.name, p.native.get.length]);
  assert.equal(Function.prototype.toString.call(get), "function () { [native code] }", "바꾼 get 의 소스가 페이지에 보인다");
  assert.equal(Function.prototype.toString.call(p.key.isConditionalMediationAvailable), "function () { [native code] }");
});
test("윈도우 보안 연결이 아니면 아무것도 바꾸지 않는다 — 9", async () => {
  for (const [platform, opts] of [["darwin"], ["linux"], ["win32", { secure: false }], ["win32", { protocol: "file:" }]]) {
    const p = passkeyPage(platform, opts);
    assert.equal(await p.key.isConditionalMediationAvailable(), true, `${platform} 기능 조회를 바꿨다`);
    assert.equal((await p.key.getClientCapabilities()).conditionalGet, true);
    assert.equal(p.CredentialsContainer.prototype.get, p.native.get, `${platform} get 을 바꿨다`);
    assert.equal(p.credentials.get({ mediation: "conditional", publicKey: pk }), "os-get");
    assert.equal(p.os.length, 1);
  }
});
