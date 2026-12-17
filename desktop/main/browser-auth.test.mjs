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
function capabilityPage(platform, secure = true, protocol = "https:") {
  const direct = () => "native";
  const key = {
    isConditionalMediationAvailable: async () => true,
    getClientCapabilities: async function () {
      assert.equal(this, key);
      return { conditionalGet: true, conditionalCreate: true, hybridTransport: true };
    },
    isUserVerifyingPlatformAuthenticatorAvailable: direct,
  };
  const pageWorld = vm.createContext({ window: { PublicKeyCredential: key }, navigator: { credentials: { get: direct, create: direct } } });
  const contextBridge = { executeInMainWorld({ func }) { vm.runInContext(`(${func})()`, pageWorld); } };
  vm.runInNewContext(windowsPreload, { process: { platform }, window: { isSecureContext: secure }, location: { protocol }, require: () => ({ contextBridge }) });
  assert.equal(pageWorld.navigator.credentials.get, direct);
  assert.equal(pageWorld.navigator.credentials.create, direct);
  assert.equal(key.isUserVerifyingPlatformAuthenticatorAvailable, direct);
  return key;
}
test("윈도우에서만 자동 입력 지원을 끄고 직접 인증과 다른 기능은 유지한다", async () => {
  const key = capabilityPage("win32");
  assert.equal(await key.isConditionalMediationAvailable(), false);
  assert.deepEqual({ ...await key.getClientCapabilities() }, { conditionalGet: false, conditionalCreate: true, hybridTransport: true });
  for (const other of [capabilityPage("darwin"), capabilityPage("linux"), capabilityPage("win32", false), capabilityPage("win32", true, "file:")]) {
    assert.equal(await other.isConditionalMediationAvailable(), true);
    assert.equal((await other.getClientCapabilities()).conditionalGet, true);
  }
});
