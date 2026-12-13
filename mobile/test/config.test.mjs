// 앱 설정 — 레포의 capacitor.config.json 이 «운영값으로 지은 결과» 와 같은지, 웹뷰가 자기 안에서 여는 주소가 공유 코어의 규칙과
//  같은지, 셸 · 네이티브가 같은 파일 이름과 같은 스킴을 쓰는지 본다. 손으로 고친 설정 · 한쪽만 바꾼 이름을 잡는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { capacitorConfig } from "../scripts/gen-config.mjs";
import { appEnv, APP_SCHEMES } from "../scripts/app-env.mjs";
import { inAppHosts, isInAppUrl } from "../../kit/client-core/app-links.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("F1 레포의 capacitor.config.json = 운영값으로 지은 결과(손으로 고치면 여기서 잡힌다 — npm run config 로 다시 지을 것)", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.deepEqual(JSON.parse(read("capacitor.config.json")), capacitorConfig(appEnv({}, pkg.version)));
});

test("F2 allowNavigation = 공유 코어 inAppHosts, 그 호스트는 전부 isInAppUrl 이 우리 것으로 본다", () => {
  for (const env of [{}, { LIVELY_TARGET: "qa" }]) {
    const e = appEnv(env, "1.0.0");
    const hosts = capacitorConfig(e).server.allowNavigation;
    assert.deepEqual(hosts, inAppHosts(e));
    for (const h of hosts) {
      const sample = h.startsWith("*.") ? `https://ws1.${h.slice(2)}/ui/` : `https://${h}/`;
      assert.equal(isInAppUrl(sample, e), true, sample);
    }
  }
});

test("F3 빌드 환경 — 운영 · QA 값과 틀린 값 거절", () => {
  assert.deepEqual(appEnv({}, "1.2.3"), { cloudUrl: "https://app.lvly.io", accountUrl: "https://lvly.io", version: "1.2.3", pushEnv: "production", scheme: "lively" });
  assert.deepEqual(appEnv({ LIVELY_TARGET: "qa" }, "1.2.3"), { cloudUrl: "https://qa.lvly.io", accountUrl: "https://qa.lvly.io", version: "1.2.3", pushEnv: "sandbox", scheme: "lively-qa" });
  assert.equal(appEnv({ LIVELY_TARGET: "qa", LIVELY_PUSH_ENV: "production" }, "1.0.0").pushEnv, "production", "낱낱의 env 가 이긴다");
  assert.throws(() => appEnv({ LIVELY_CLOUD_URL: "http://app.lvly.io" }, "1.0.0"), /https/);
  assert.throws(() => appEnv({ LIVELY_CLOUD_URL: "https://app.lvly.io/x" }, "1.0.0"), /출처/);
  assert.throws(() => appEnv({ LIVELY_APP_SCHEME: "evil" }, "1.0.0"), /스킴/);
  assert.throws(() => appEnv({ LIVELY_APP_VERSION: "1.0" }, "1.0.0"), /판/);
  assert.equal(appEnv({ LIVELY_CLOUD_URL: "https://cp.example.com" }, "1.0.0").accountUrl, "https://cp.example.com", "계정 주소를 안 주면 기계 주소와 같다");
});

test("F4 셸 파일 이름 — 빌드 산출 · iOS 주입 · 안드로이드 주입 · 시작 화면이 같은 이름을 쓴다", () => {
  assert.match(read("scripts/build-shell.mjs"), /www\/lively-shell\.js/);
  assert.match(read("ios/App/App/LivelyBridgeViewController.swift"), /forResource: "lively-shell", withExtension: "js", subdirectory: "public"/);
  assert.match(read("android/app/src/main/java/io/lvly/mobile/LivelyShellPlugin.java"), /injectScriptBeforeLoad\("lively-shell\.js"\)/);
  assert.match(read("www/index.html"), /<script src="lively-shell\.js"><\/script>/);
});

test("F5 안드로이드 — 셸 플러그인을 브리지가 서기 전에 등록한다(super.onCreate 앞)", () => {
  const src = read("android/app/src/main/java/io/lvly/mobile/MainActivity.java");
  const reg = src.indexOf("registerPlugin(LivelyShellPlugin.class)"), sup = src.indexOf("super.onCreate(");
  assert.ok(reg >= 0 && sup >= 0 && reg < sup, "registerPlugin 이 super.onCreate 뒤로 가면 load() 의 주입이 무시된다");
});

test("F6 앱 주소 스킴 — 빌드가 받는 스킴(APP_SCHEMES)이 iOS · 안드로이드 설정에 전부 걸려 있다", () => {
  const plist = read("ios/App/App/Info.plist"), manifest = read("android/app/src/main/AndroidManifest.xml");
  for (const s of APP_SCHEMES) {
    assert.match(plist, new RegExp(`<string>${s}</string>`), `Info.plist 에 ${s}`);
    assert.match(manifest, new RegExp(`android:scheme="${s}"`), `AndroidManifest 에 ${s}`);
  }
});

test("F7 iOS — 푸시 열쇠를 플러그인에 넘기는 두 함수 · 푸시 권한 · 셸 주입 화면을 쓴다", () => {
  const delegate = read("ios/App/App/AppDelegate.swift");
  assert.match(delegate, /capacitorDidRegisterForRemoteNotifications/);
  assert.match(delegate, /capacitorDidFailToRegisterForRemoteNotifications/);
  assert.match(read("ios/App/App/App.entitlements"), /aps-environment/);
  assert.match(read("ios/App/App/CapacitorView.swift"), /LivelyBridgeViewController\(\)/);
});
