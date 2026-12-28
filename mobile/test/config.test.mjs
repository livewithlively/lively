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
  assert.match(read("android/app/src/main/java/io/lvly/app/LivelyShellPlugin.java"), /injectScriptBeforeLoad\("lively-shell\.js"\)/);
  assert.match(read("www/index.html"), /<script src="lively-shell\.js"><\/script>/);
});

test("F5 안드로이드 — 셸 플러그인을 브리지가 서기 전에 등록한다(super.onCreate 앞)", () => {
  const src = read("android/app/src/main/java/io/lvly/app/MainActivity.java");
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

test("F8 공유 창(#6565) — 키체인 묶음 · 다리 이름 · 사건 이름 · 공유 화면 주소가 iOS · 안드로이드 · 웹에서 같다", () => {
  const groups = (f) => read(f).match(/<key>keychain-access-groups<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1].match(/<string>[^<]+<\/string>/g);
  const own = groups("ios/App/App/App.entitlements");
  assert.deepEqual(own, ["<string>$(AppIdentifierPrefix)io.lvly.app.shared</string>"], "App.entitlements 의 함께 쓰는 키체인 묶음(맨 앞이 새 항목의 자리다)");
  assert.deepEqual(groups("ios/App/ShareExtension/ShareExtension.entitlements"), own, "확장도 같은 묶음");
  const store = read("ios/App/App/ShareStore.swift");
  assert.ok(!/kSecAttrAccessGroup|UserDefaults/.test(store), "묶음 이름을 코드에 적지 않고, 확장이 못 보는 자리에 두지 않는다");
  for (const f of ["ios/App/App/App.entitlements", "ios/App/ShareExtension/ShareExtension.entitlements"]) assert.ok(!read(f).includes("<key>com.apple.security.application-groups</key>"), "앱 그룹은 프로파일에 없다 — 넣으면 배포 서명이 깨진다: " + f);

  //  앱이 옮겨 두는 플러그인 — 등록하지 않거나 이름이 어긋나면 셸의 호출이 말없이 실패하고(catch) 공유 창은 늘 «먼저 로그인해 주세요» 다.
  const plugin = read("ios/App/App/LivelySharePlugin.swift"), shell = read("src/shell/main.mjs");
  assert.match(read("ios/App/App/LivelyBridgeViewController.swift"), /^\s*bridge\?\.registerPluginInstance\(LivelySharePlugin\(\)\)/m);
  assert.match(plugin, /jsName = "LivelyShare"/);
  assert.match(shell, /registerPlugin\("LivelyShare"\)/);
  assert.match(plugin, /override func load\(\) \{[\s\S]*?ShareStore\.clear\(\)[\s\S]*?\n    \}/, "다시 깐 앱의 첫 실행에 옛 로그인을 지운다");
  //  셸이 넘기는 열쇠를 네이티브가 버리지 않는다 — 두 곳의 규칙을 같은 열쇠로 대 본다.
  const js = new RegExp(shell.match(/const SHARE_PREFS = \/(.+)\/;/)[1]);
  const rule = plugin.match(/func isPrefsKey[\s\S]*?\n    \}/)[0];
  const same = [...rule.matchAll(/k == "([^"]+)"/g)].map((m) => m[1]), head = [...rule.matchAll(/k\.hasPrefix\("([^"]+)"\)/g)].map((m) => m[1]);
  for (const [k, want] of [["lively_term_create_prefs", true], ["lively_term_create_prefs::m-1", true], ["lively-central-notice-skip:m-1", true], ["lively_term_create_prefs_x", false], ["lively-central-notice", false], ["lively_ui_token", false]]) {
    assert.equal(js.test(k), want, "셸 " + k);
    assert.equal(same.includes(k) || head.some((p) => k.startsWith(p)), want, "네이티브 " + k);
  }

  const ext = read("ios/App/ShareExtension/ShareViewController.swift");
  const activity = read("android/app/src/main/java/io/lvly/app/ShareActivity.java");
  const web = readFileSync(new URL("../../web/v2/share-sheet.ts", import.meta.url), "utf8");
  //  문서 → 앱 다리
  assert.match(ext, /name: "livelyShare"\)/);
  assert.match(web, /messageHandlers\.livelyShare\b/);
  assert.match(activity, /addJavascriptInterface\(new Bridge\(\), "livelyShareAndroid"\)/);
  assert.match(web, /w\.livelyShareAndroid\b/);
  //  앱 → 문서 사건 · 받은 것
  for (const src of [ext, activity]) assert.match(src, /new CustomEvent\('lively:share'/);
  assert.match(web, /addEventListener\('lively:share'/);
  assert.match(ext, /'__livelyShare'/);
  assert.match(web, /w\.__livelyShare\b/);
  //  못 받은 파일의 수 — 말없이 빠지지 않게 iOS 가 세어 넘기고 웹이 말한다
  assert.match(ext, /else \{ missed \+= 1 \}/);
  assert.match(ext, /"missed": missed/);
  assert.match(web, /missed: /);
  //  공유 화면 주소 표지
  assert.match(ext, /URLQueryItem\(name: "share", value: "1"\)/);
  assert.match(activity, /appendQueryParameter\("share", "1"\)/);
  assert.match(web, /get\('share'\) === '1'/);
});

test("F9 공유 창(#6565) — iOS 확장이 앱에 실리고 공유 시트에 서며, 안드로이드는 보내기(하나 · 여럿)를 받는다", () => {
  const pbx = read("ios/App/App.xcodeproj/project.pbxproj");
  assert.match(pbx, /productType = "com\.apple\.product-type\.app-extension";/);
  assert.match(pbx, /ShareExtension\.appex in Embed Foundation Extensions/);
  assert.match(pbx, /dstSubfolderSpec = 13;/, "확장은 PlugIns 폴더(13)에 담긴다");
  assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = io\.lvly\.app\.share;/, "확장 번들은 앱 번들 아래");
  assert.match(pbx, /ShareStore\.swift in Sources/);
  const plist = read("ios/App/ShareExtension/Info.plist");
  assert.match(plist, /<string>com\.apple\.share-services<\/string>/);
  assert.match(plist, /\$\(PRODUCT_MODULE_NAME\)\.ShareViewController/);
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  const act = manifest.slice(manifest.indexOf('android:name=".ShareActivity"'));
  assert.ok(manifest.includes('android:name=".ShareActivity"'), "ShareActivity 를 선언했다");
  assert.match(act.slice(0, act.indexOf("</activity>")), /android\.intent\.action\.SEND"[\s\S]*android\.intent\.action\.SEND_MULTIPLE"/);
});

test("F7 iOS — 푸시 열쇠를 플러그인에 넘기는 두 함수 · 푸시 권한 · 셸 주입 화면을 쓴다", () => {
  const delegate = read("ios/App/App/AppDelegate.swift");
  assert.match(delegate, /capacitorDidRegisterForRemoteNotifications/);
  assert.match(delegate, /capacitorDidFailToRegisterForRemoteNotifications/);
  assert.match(read("ios/App/App/App.entitlements"), /aps-environment/);
  assert.match(read("ios/App/App/CapacitorView.swift"), /LivelyBridgeViewController\(\)/);
});

test("F10 켤 때의 화면(#6916) — 시스템 첫 화면 · 덮개 · 시작 화면이 같은 로고와 바탕으로 이어진다", () => {
  const cover = read("ios/App/App/LivelyLaunchCover.swift"), story = read("ios/App/App/Base.lproj/LaunchScreen.storyboard"), start = read("www/index.html");
  const project = read("ios/App/App.xcodeproj/project.pbxproj");
  assert.match(project, /LivelyLaunchCover\.swift in Sources \*\/,/);
  assert.match(read("ios/App/App/App.swift"), /LivelyLaunchCover\(\)/);
  assert.match(read("ios/App/App/LivelyBridgeViewController.swift"), /registerPluginInstance\(LivelyLaunchPlugin\(\)\)/);
  assert.match(cover, /jsName = "LivelyLaunch"/);
  assert.match(read("src/shell/main.mjs"), /registerPlugin\("LivelyLaunch"\)/);
  //  크기 — 한 곳만 바꾸면 넘어가는 순간 로고가 튄다.
  assert.match(cover, /logoSize = CGSize\(width: 168, height: 46\)/);
  assert.match(story, /firstAttribute="width" constant="168"/);
  assert.match(story, /firstAttribute="height" constant="46"/);
  assert.match(story, /image="LaunchMark"/);
  assert.match(start, /\.logo \{ [^}]*width: 168px; height: 46px;/);
  //  모양 — 시작 화면의 로고와 그림의 원본이 같다. 덮개가 그리는 점의 자리도 그 원본에서 나온다.
  const logo = read("assets/launch-logo.svg"), glyphs = /<g fill="#15233B">(.*?)<\/g>/.exec(logo)[1];
  assert.ok(start.includes(glyphs) && read("assets/launch-logo-dark.svg").includes(glyphs));
  const [, vx, vy, vw, vh] = /viewBox="(\S+) (\S+) (\S+) (\S+)"/.exec(logo).map(Number);
  const [, dx, dy, ds] = /translate\((\S+) (\S+)\) scale\((\S+)\)/.exec(logo).map(Number);
  assert.ok(start.includes(`viewBox="${vx} ${vy} ${vw} ${vh}"`) && start.includes(`translate(${dx} ${dy}) scale(${ds})`));
  const k = 168 / vw, [, ox, oy] = /dotOffset = CGPoint\(x: (\S+), y: (\S+)\)/.exec(cover).map(Number);
  assert.ok(Math.abs((dx + 50 * ds - vx - vw / 2) * k - ox) < 0.02 && Math.abs((dy + 50 * ds - vy - vh / 2) * k - oy) < 0.02, "점의 자리");
  assert.ok(cover.includes(`unit: CGFloat = ${ds} * 168 / ${vw}`));
  //  색 — 밝을 때와 어두울 때.
  const set = JSON.parse(read("ios/App/App/Assets.xcassets/LaunchBackground.colorset/Contents.json"));
  const hex = (c) => "#" + ["red", "green", "blue"].map((k) => c.color.components[k].slice(2)).join("");
  assert.deepEqual(set.colors.map(hex), ["#FFFFFF", "#111726"]);
  assert.deepEqual([...start.matchAll(/--bg: (#[0-9A-F]{6})/g)].map((m) => m[1]), ["#FFFFFF", "#111726"]);
  assert.deepEqual([...start.matchAll(/--mint: (#[0-9A-F]{6})/g)].map((m) => m[1]), ["#16C79A", "#36E0A8"]);
  //  로고 그림 — 크기와 색 공간. 색 공간이 새겨지지 않으면 넘어가는 순간 민트가 튄다(scripts/gen-launch-mark.swift 머리말).
  for (const set of ["LaunchMark", "LaunchLetters"]) {
    const { images } = JSON.parse(read(`ios/App/App/Assets.xcassets/${set}.imageset/Contents.json`));
    assert.equal(images.length, 6);
    for (const { filename, scale } of images) {
      const png = readFileSync(new URL(`../ios/App/App/Assets.xcassets/${set}.imageset/${filename}`, import.meta.url)), n = parseInt(scale, 10);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [168 * n, 46 * n], filename);
      assert.ok(png.includes("sRGB") || png.includes("iCCP"), `${filename}: 색 공간이 없다`);
    }
  }
});

test("F11 켤 때의 화면(#6916) — 네이티브의 한도는 셸의 한도를 모두 더한 것보다 길다(셸이 말할 틈을 준다)", async () => {
  const { STUCK_MS, SHOWN_MS } = await import("../src/shell/launch.mjs");
  const limit = Number(/static let limit: TimeInterval = (\d+)/.exec(read("ios/App/App/LivelyLaunchCover.swift"))[1]) * 1000;
  assert.ok(limit > STUCK_MS + SHOWN_MS, `${limit} > ${STUCK_MS} + ${SHOWN_MS}`);
});

test("F12 시작 화면(#6916) — 로고만 보이는 모습으로 서고, 로그인 화면은 셸이 정한 뒤에만 보인다", () => {
  const start = read("www/index.html");
  assert.match(start, /<html lang="ko" data-view="opening">/);
  assert.match(start, /html\[data-view="opening"\] #panel, [^{]*\{ display: none; \}/);
  for (const id of ["opening", "login", "retry", "status"]) assert.match(start, new RegExp(`id="${id}"`));
});

test("F13 웹의 신호(#6916) — 셸을 세우지 않고 끝나는 부팅(공유 창 · 연결 복귀 화면)은 booting 을 찍기 전에 갈린다", () => {
  //  찍고 나서 갈리면 ready 가 오지 않아, 다 그린 화면을 덮개가 10초 동안 가린다.
  const web = read("../web/v2/main.ts");
  const booting = web.indexOf("dataset.shell = 'booting'"), ready = web.indexOf("dataset.shell = 'ready'");
  assert.ok(booting > 0 && ready > booting);
  for (const early of ["renderShareSheet(root); return;", "renderRelayLanding(root, landing, team); return;"]) {
    const at = web.indexOf(early);
    assert.ok(at > 0 && at < booting, early);
  }
});

test("F14 번지는 원(#6916) — 가만히 선 로고에서 이어지고, 시작 화면과 덮개가 같은 값으로 움직인다", () => {
  const cover = read("ios/App/App/LivelyLaunchCover.swift"), start = read("www/index.html"), num = (re, from) => Number(re.exec(from)[1]);
  const core = num(/core: CGFloat = ([\d.]+)/, cover), reach = num(/reach: CGFloat = ([\d.]+)/, cover);
  assert.equal(num(/--ripple: ([\d.]+)s/, start), num(/ripple: CFTimeInterval = ([\d.]+)/, cover));
  for (const [ring, name] of [["r1", "--ring-1"], ["r2", "--ring-2"]]) {
    const radius = num(new RegExp(`class="${ring}" cx="50" cy="50" r="([\\d.]+)"`), start), css = new RegExp(`\\.${ring} \\{ (--from[^}]*)\\}`).exec(start)[1];
    const from = num(/--from: ([\d.]+)/, css), to = num(/--to: ([\d.]+)/, css), past = num(/--past: ([\d.]+)/, css), glow = num(new RegExp(`var\\(${name}\\) \\* ([\\d.]+)`), css);
    assert.ok(cover.includes(`(CAShapeLayer(), ${radius})`), `${ring}: 반지름`);
    assert.ok(Math.abs(from * radius - core) < 0.01 && Math.abs(to * radius - reach) < 0.01, `${ring}: 처음과 끝의 크기`);
    //  첫 순간 — 크기는 1-(1-t)², 진하기는 (1-t)³ 으로 변한다. 둘 다 가만히 선 로고의 값(1배)이어야 넘어가는 순간 튀지 않는다.
    const left = 1 - past;
    assert.ok(Math.abs(to - (to - from) * left ** 2 - 1) < 0.001, `${ring}: 첫 순간의 크기`);
    assert.ok(Math.abs(glow * left ** 3 - 1) < 0.001, `${ring}: 첫 순간의 진하기`);
  }
});

test("F15 (#6915) 아이폰 앱은 정식 Xcode 27.1 이상으로 짓는다 — 배포와 시뮬레이터 시험이 같은 맥 · 같은 고르기를 쓴다", () => {
  for (const name of ["release-mobile", "mobile-share-e2e"]) {
    const flow = read(`../.github/workflows/${name}.yml`);
    assert.match(flow, /runs-on: xcode-27\b/, name);
    assert.match(flow, /bash mobile\/scripts\/pick-xcode\.sh/, name);
    assert.doesNotMatch(flow, /Xcode_\d|macos-\d/, name);
  }
  const [, src] = /grep -E '([^']+)'/.exec(read("scripts/pick-xcode.sh"));
  const picks = ["27", "27.1", "27.2", "27.2.1", "27.10", "27.0", "27.3_Release_Candidate", "27.4_beta", "27.4_beta_2", "26.6"].filter((v) => new RegExp(src).test(`/Applications/Xcode_${v}.app`));
  assert.deepEqual(picks, ["27.1", "27.2", "27.2.1", "27.10"]);
  assert.match(read("scripts/prepare-ios-export.py"), />= \(27, 1\)/);
});
