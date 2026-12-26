// 빌드 채널(#6074) — 운영 앱 옆에 깔리는 시험용 앱(QA 번들)의 판정과 배선.
//  실행: node desktop/main/channel.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  두 가지를 못박는다:
//   ① 채널 칸이 없으면(= 운영 번들 · 개발 실행) **아무것도 달라지지 않는다** — 주소 · 스킴 · 앱 식별자 · 업데이트 · CLI env · CLI 찾기.
//   ② 채널 칸이 있으면 그 값이 **한꺼번에** 먹는다 — 하나라도 틀리면 통째로 운영 값이다(반쪽 QA 앱 금지).
//  Electron 을 띄우지 않는다. 패키지 안 package.json 을 읽는 길은 임시 폴더에 번들과 같은 모양(main/*.mjs + package.json)을 만들어 본다.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PROD_CHANNEL, CHANNEL, channelFrom, readChannelMeta, isProdChannel, channelHomeEnv, homeBoundElsewhere, channelNodeBlock, channelTitle, channelTrayItems } from "./channel.mjs";
import { cloudUrl, argvFor, DEFAULT_CLOUD_URL } from "./ipc-contract.mjs";
import { DEEP_LINK_SCHEME } from "./deep-link.mjs";
import { shouldCheckForUpdates, updateStatusNote } from "./update-policy.mjs";
import { cliCandidates, locateCli } from "./cli-locate.mjs";
import { APP_ID, APP_GUID, UNINSTALLER_NAME, uuidV5, pickStaleInstalls } from "./win-stale-install.mjs";

let pass = 0;
const t = (n, fn) => { fn(); pass++; console.log(`ok  ${n}`); };
const ta = async (n, fn) => { await fn(); pass++; console.log(`ok  ${n}`); };

const HERE = fileURLToPath(new URL(".", import.meta.url));
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
/** 주석 줄을 뺀 실제 줄만 — 주석에 적은 «하지 않는 일» 이 단언에 걸리지 않게. */
const codeOf = (text, mark) => text.split(/\r?\n/).filter((l) => !mark.test(l)).join("\n");
const pkg = JSON.parse(read("../package.json"));
const require = createRequire(import.meta.url);

/** 시험용 채널 칸 — QA 빌드 설정과 같은 모양이지만 값은 이 파일의 것이다(설정 파일의 값은 Q 절이 따로 본다). */
const META = { channel: "qa", cloudUrl: "https://qa.example.test", scheme: "lively-qa", appId: "io.lvly.desktop.qa", label: "QA", home: ".lively-qa-home" };
const QA = channelFrom(META);

// ── C. 채널 판정 ─────────────────────────────────────────────────────────────

t("C1 ★ 채널 칸이 없으면 운영 값 — 그리고 그 값은 다른 모듈의 상수와 같다", () => {
  for (const none of [undefined, null, "", "qa", 0, [], [META]]) assert.equal(channelFrom(none), PROD_CHANNEL, JSON.stringify(none));
  assert.equal(channelFrom({ ...META, channel: "prod" }), PROD_CHANNEL, "channel: prod 는 나머지 칸이 무엇이든 운영이다");
  assert.deepEqual({ ...PROD_CHANNEL }, { channel: "prod", cloudUrl: "https://app.lvly.io", scheme: "lively", appId: "io.lvly.desktop", label: "", home: "" });
  // 운영 값이 갈리면 «칸이 없을 때 지금까지와 같다» 가 깨진다 — 정본들과 대 본다.
  assert.equal(PROD_CHANNEL.cloudUrl, DEFAULT_CLOUD_URL);
  assert.equal(PROD_CHANNEL.appId, pkg.build.appId);
  assert.equal(PROD_CHANNEL.appId, APP_ID);
  assert.ok(pkg.build.protocols.some((p) => p.schemes.includes(PROD_CHANNEL.scheme)));
  // 이 소스 트리(= 운영 번들 · 개발 실행)의 package.json 에는 칸이 없다.
  assert.equal(pkg.lively, undefined, "desktop/package.json 에 채널 칸이 생겼다 — 운영 번들이 운영이 아니게 된다");
  assert.equal(readChannelMeta(), null);
  assert.equal(CHANNEL, PROD_CHANNEL);
  assert.equal(isProdChannel(), true);
  assert.equal(DEEP_LINK_SCHEME, "lively");
});

t("C2 올바른 칸이면 그 값 — 주소의 끝 슬래시는 떼고, 모르는 칸은 버린다", () => {
  assert.deepEqual({ ...QA }, META);
  assert.equal(isProdChannel(QA), false);
  assert.ok(Object.isFrozen(QA));
  assert.equal(channelFrom({ ...META, cloudUrl: "https://qa.example.test///" }).cloudUrl, "https://qa.example.test");
  assert.deepEqual({ ...channelFrom({ ...META, extra: "x", updater: true }) }, META);
  // 개발용 계정 서버(http · 포트)도 같은 자로 받는다(ipc-contract cloudUrl 과 같은 규칙).
  assert.equal(channelFrom({ ...META, cloudUrl: "http://127.0.0.1:9999" }).cloudUrl, "http://127.0.0.1:9999");
  // 경계 — 가장 짧고 가장 긴 이름은 통과한다(바로 밖은 C3).
  assert.equal(channelFrom({ ...META, channel: "qa", scheme: "lq" }).scheme, "lq");
  assert.equal(channelFrom({ ...META, scheme: "l" + "q".repeat(30) }).scheme.length, 31);
  assert.equal(channelFrom({ ...META, label: "Q" }).label, "Q");
  assert.equal(channelFrom({ ...META, label: "Q".repeat(16) }).label.length, 16);
  assert.equal(channelFrom({ ...META, home: ".qa" }).home, ".qa");
});

t("C3 ★ 칸 하나라도 틀리면 **통째로** 운영 값 — 반쪽 QA 앱은 없다", () => {
  const bad = {
    channel: [undefined, "", "QA", "q", "qa channel", "1qa", "qa;rm", 7, "q".repeat(32)],
    cloudUrl: [undefined, "", "qa.example.test", "ftp://qa.example.test", "https://qa.example.test/$(id)", "https://qa example.test", "https://qa.example.test;x", "https://a`b`", 'https://a"b', 1],
    //  운영과 같은 스킴이면 옆에 깔린 운영 앱의 `lively://` 를 가로챈다.
    scheme: [undefined, "", "lively", "Lively-QA", "lively_qa", "lively qa", "-qa", "l", "lively-qa:", "l" + "q".repeat(31), {}],
    //  운영과 같은 앱 식별자면 Windows 알림 · 설치 등록이 운영 앱과 섞인다.
    appId: [undefined, "", "io.lvly.desktop", "IO.LVLY.DESKTOP", "qa", "io lvly qa", "io.lvly.desktop.qa!", ".io.lvly", "io..qa", `io.${"a".repeat(130)}`],
    label: [undefined, "", " QA", "QA<b>", "라벨", "Q".repeat(17), "[QA]", 3],
    //  홈은 사용자 홈 바로 아래의 점 폴더 하나다 — 구분자 · 상위 폴더 · 절대경로를 받지 않는다.
    home: [undefined, "", "lively-qa-home", ".", "..", "../x", ".lively/qa", ".lively\\qa", "/tmp/x", ".x", "~/.qa", ".QA-HOME", null],
  };
  let n = 0;
  for (const [field, values] of Object.entries(bad)) {
    for (const v of values) {
      const got = channelFrom({ ...META, [field]: v });
      assert.equal(got, PROD_CHANNEL, `${field}=${JSON.stringify(v)} 가 통과했다 → ${JSON.stringify(got)}`);
      n++;
    }
    const { [field]: _dropped, ...rest } = META;
    assert.equal(channelFrom(rest), PROD_CHANNEL, `${field} 칸이 빠졌는데 통과했다`);
  }
  assert.ok(n > 50);
});

// ── U. 채널이 바꾸는 것 ──────────────────────────────────────────────────────

t("U1 ★ 계정 서버 주소의 기본값이 채널을 따른다 — env LIVELY_CLOUD_URL 은 여전히 이긴다", () => {
  assert.equal(cloudUrl({}), DEFAULT_CLOUD_URL, "운영 번들의 기본값이 바뀌었다");
  assert.equal(cloudUrl({}, PROD_CHANNEL), DEFAULT_CLOUD_URL);
  assert.equal(cloudUrl({}, QA), "https://qa.example.test");
  assert.equal(cloudUrl({ LIVELY_CLOUD_URL: "  " }, QA), "https://qa.example.test", "빈 덮어쓰기는 없는 것이다");
  assert.equal(cloudUrl({ LIVELY_CLOUD_URL: "http://127.0.0.1:9999/" }, QA), "http://127.0.0.1:9999");
  assert.equal(cloudUrl({ LIVELY_CLOUD_URL: "http://127.0.0.1:9999/" }, PROD_CHANNEL), "http://127.0.0.1:9999");
  assert.throws(() => cloudUrl({ LIVELY_CLOUD_URL: "https://x/$(id)" }, QA), /형식/);
});

t("U2 ★ setup-cloud — 운영 아닌 채널은 계정 서버 주소를 **늘** 인자로 넘긴다(CLI 의 기본값은 운영이다)", () => {
  const saved = process.env.LIVELY_CLOUD_URL;
  try {
    delete process.env.LIVELY_CLOUD_URL;
    assert.deepEqual(argvFor("setup-cloud", {}), ["setup", "--cloud"], "운영 번들의 argv 가 바뀌었다");
    assert.deepEqual(argvFor("setup-cloud", {}, PROD_CHANNEL), ["setup", "--cloud"]);
    assert.deepEqual(argvFor("setup-cloud", {}, QA), ["setup", "--cloud", "https://qa.example.test"]);
    assert.deepEqual(argvFor("setup-cloud", { harness: "claude" }, QA), ["setup", "--cloud", "https://qa.example.test", "--harness", "claude"]);
    //  화면이 준 값은 여전히 못 들어온다(주소는 채널 · env 만 정한다).
    assert.deepEqual(argvFor("setup-cloud", { cloud: "https://evil.example", gateway: "https://evil.example" }, QA), ["setup", "--cloud", "https://qa.example.test"]);
    process.env.LIVELY_CLOUD_URL = "http://127.0.0.1:9999";
    assert.deepEqual(argvFor("setup-cloud", {}, QA), ["setup", "--cloud", "http://127.0.0.1:9999"], "env 덮어쓰기가 채널에 졌다");
    assert.deepEqual(argvFor("setup-cloud", {}, PROD_CHANNEL), ["setup", "--cloud", "http://127.0.0.1:9999"]);
    //  다른 작업의 argv 는 채널과 무관하다.
    assert.deepEqual(argvFor("node-start", {}, QA), argvFor("node-start", {}));
    assert.deepEqual(argvFor("install-multi", { harnesses: ["claude"] }, QA), argvFor("install-multi", { harnesses: ["claude"] }));
  } finally {
    if (saved === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = saved;
  }
});

t("U3 ★ 자동 업데이트 — 운영 아닌 채널은 확인하지 않고, 왜인지 사람 말로 남긴다", () => {
  const UOK = { packaged: true, platform: "win32", hasPublishConfig: true, macSigned: true, optOut: "" };
  assert.deepEqual(shouldCheckForUpdates(UOK), { ok: true, reason: "ok" }, "채널을 안 넘기면 종전과 같다");
  assert.deepEqual(shouldCheckForUpdates({ ...UOK, channel: "prod" }), { ok: true, reason: "ok" });
  assert.deepEqual(shouldCheckForUpdates({ ...UOK, channel: "" }), { ok: true, reason: "ok" });
  for (const platform of ["win32", "darwin", "linux"]) {
    assert.deepEqual(shouldCheckForUpdates({ ...UOK, platform, channel: "qa" }), { ok: false, reason: "channel" }, platform);
  }
  //  배포처가 박혀 있어도(설정 실수) 하지 않는다 — 운영 릴리스로 덮이면 QA 앱이 운영 앱이 된다.
  assert.equal(shouldCheckForUpdates({ ...UOK, hasPublishConfig: true, channel: "qa" }).ok, false);
  //  끈 것 · 개발 실행은 종전 사유 그대로(더 앞선 사유다).
  assert.equal(shouldCheckForUpdates({ ...UOK, channel: "qa", optOut: "1" }).reason, "opt-out");
  assert.equal(shouldCheckForUpdates({ ...UOK, channel: "qa", packaged: false }).reason, "dev-run");
  const note = updateStatusNote("channel");
  assert.notEqual(note, updateStatusNote("no-such-reason"), "사유 문구가 없다(기본 문구로 떨어졌다)");
  for (const other of ["ok", "opt-out", "dev-run", "no-publish-config", "mac-unsigned"]) assert.notEqual(note, updateStatusNote(other));
});

t("U4 ★ CLI 홈 — 운영 아닌 채널이 «다른 서버에 묶인 계정» 에서만 LIVELY_HOME 을 준다, 이미 있는 값은 건드리지 않는다", () => {
  assert.deepEqual(channelHomeEnv({}, "/Users/yoon"), {}, "운영 번들이 CLI 홈을 돌렸다");
  assert.deepEqual(channelHomeEnv({}, "/Users/yoon", PROD_CHANNEL), {});
  assert.deepEqual(channelHomeEnv({}, "/Users/yoon", PROD_CHANNEL, true), {}, "운영 번들은 어느 경우에도 돌리지 않는다");
  //  ★ 깨끗한 계정(또는 이 채널이 전에 묶어 둔 계정) — 운영 앱과 똑같이 진짜 홈을 쓴다. 노드 · AI 도구 세션이 진짜 홈을 보기 때문이다.
  assert.deepEqual(channelHomeEnv({}, "/Users/yoon", QA, false), {}, "깨끗한 계정에서 홈을 돌렸다 — 노드 세션이 QA 훅을 못 본다");
  //  묶였는지 모르면(인자를 안 주면) 따로 둔다 — 운영 연결을 덮는 쪽보다 낫다.
  assert.deepEqual(channelHomeEnv({}, "/Users/yoon", QA), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") }, "기본은 따로 둔다");
  assert.deepEqual(channelHomeEnv({ PATH: "/usr/bin" }, "/Users/yoon", QA), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") });
  assert.deepEqual(channelHomeEnv({ LIVELY_HOME: "   " }, "/Users/yoon", QA), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") }, "빈 값은 없는 것이다");
  assert.deepEqual(channelHomeEnv({ LIVELY_HOME: "/tmp/sandbox" }, "/Users/yoon", QA), {}, "시험 샌드박스가 정한 홈을 덮었다");
  assert.deepEqual(channelHomeEnv(undefined, "/Users/yoon", QA), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") });
  assert.deepEqual(channelHomeEnv({}, "", QA), {}, "사용자 홈을 모르면 만들지 않는다");
  //  입력을 바꾸지 않는다(얼린 env 로 불러도 던지지 않는다).
  const env = Object.freeze({ PATH: "/usr/bin" });
  assert.deepEqual(channelHomeEnv(env, "/Users/yoon", QA), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") });
  assert.deepEqual({ ...env }, { PATH: "/usr/bin" });
});

t("U9 ★ 다른 서버에 묶인 계정인가 — 흔적이 없으면 아니다, 이 채널의 계정 서버(그 아래 워크스페이스)면 아니다, 그 밖은 그렇다", () => {
  //  깨끗한 계정
  assert.equal(homeBoundElsewhere({}, QA), false);
  assert.equal(homeBoundElsewhere(undefined, QA), false);
  assert.equal(homeBoundElsewhere({ gatewayUrl: "  " }, QA), false);
  //  이 채널이 묶어 둔 계정 — 계정 서버 자신 · 그 아래 워크스페이스
  for (const gw of ["https://qa.example.test", "https://acme.qa.example.test", "https://acme.qa.example.test/", "HTTPS://ACME.QA.EXAMPLE.TEST"]) {
    assert.equal(homeBoundElsewhere({ gatewayUrl: gw, hasToken: true, hasNodeEnv: true }, QA), false, gw);
  }
  //  ★ 다른 서버 — 운영 워크스페이스 · 운영 계정 서버 · 셀프호스트 · 이름만 닮은 다른 서버
  for (const gw of ["https://lively-46e3.app.lvly.io", "https://app.lvly.io", "https://olddev.lvly.io", "https://qa.example.test.evil.test",
    "https://evilqa.example.test", "http://localhost:8080"]) {
    assert.equal(homeBoundElsewhere({ gatewayUrl: gw }, QA), true, gw);
  }
  //  ★ 주소를 모르는데 토큰 · 노드 접속정보가 있다 — 누구 것인지 모르니 운영 것으로 본다
  assert.equal(homeBoundElsewhere({ hasToken: true }, QA), true);
  assert.equal(homeBoundElsewhere({ hasNodeEnv: true }, QA), true);
  assert.equal(homeBoundElsewhere({ gatewayUrl: "not a url", hasToken: false }, QA), true, "읽을 수 없는 주소는 모르는 것이다");
  //  운영 번들은 이 판정을 쓰지 않는다
  assert.equal(homeBoundElsewhere({ gatewayUrl: "https://lively-46e3.app.lvly.io", hasToken: true }, PROD_CHANNEL), false);
});

t("U5 ★ CLI 찾기 — 운영 아닌 채널은 **자기 홈의 CLI 하나만** 본다(다른 자리의 CLI 는 운영 것이다)", () => {
  const MAC = { HOME: "/Users/yoon" };
  const WIN = { USERPROFILE: "C:\\Users\\yoon", LOCALAPPDATA: "C:\\Users\\yoon\\AppData\\Local" };
  //  운영: 종전 목록 그대로.
  assert.deepEqual(cliCandidates("darwin", MAC), ["/Users/yoon/.lively/bin/lively", "/Users/yoon/.local/bin/lively", "/usr/local/bin/lively", "/opt/homebrew/bin/lively"]);
  assert.deepEqual(cliCandidates("darwin", MAC, PROD_CHANNEL), cliCandidates("darwin", MAC));
  assert.deepEqual(cliCandidates("win32", WIN, PROD_CHANNEL), ["C:\\Users\\yoon\\.lively\\bin\\lively.cmd", "C:\\Users\\yoon\\AppData\\Local\\Programs\\lively\\lively.cmd"]);
  assert.deepEqual(cliCandidates("darwin", { ...MAC, LIVELY_HOME: "/tmp/box" }, PROD_CHANNEL)[0], "/tmp/box/.lively/bin/lively");
  //  QA: 자기 홈의 자리 하나뿐 — 홈을 돌렸으면(LIVELY_HOME · main 이 다른 서버에 묶인 계정에서 넣는다) 그 홈, 아니면 진짜 홈.
  //   진짜 홈의 다른 자리(~/.local/bin · /usr/local/bin …)는 보지 않는다 — 거기 CLI 는 운영 것이다.
  assert.deepEqual(cliCandidates("darwin", MAC, QA), ["/Users/yoon/.lively/bin/lively"]);
  assert.deepEqual(cliCandidates("win32", WIN, QA), ["C:\\Users\\yoon\\.lively\\bin\\lively.cmd"]);
  assert.deepEqual(cliCandidates("darwin", { ...MAC, LIVELY_HOME: "/Users/yoon/.lively-qa-home" }, QA), ["/Users/yoon/.lively-qa-home/.lively/bin/lively"]);
  assert.deepEqual(cliCandidates("darwin", { ...MAC, LIVELY_HOME: "/tmp/box" }, QA), ["/tmp/box/.lively/bin/lively"], "시험 샌드박스의 홈을 따르지 않는다");
  assert.deepEqual(cliCandidates("darwin", {}, QA), [], "홈을 모르면 후보가 없다(운영 자리로 떨어지지 않는다)");
  //  운영에 묶인 PC — main 이 홈을 돌려 두므로 QA 앱은 «CLI 없음» 으로 본다(그래야 자기 것을 새로 받는다).
  const prodOnly = new Set(["/Users/yoon/.lively/bin/lively", "/usr/local/bin/lively"]);
  assert.equal(locateCli((p) => prodOnly.has(p), "darwin", MAC), "/Users/yoon/.lively/bin/lively");
  assert.equal(locateCli((p) => prodOnly.has(p), "darwin", { ...MAC, LIVELY_HOME: "/Users/yoon/.lively-qa-home" }, QA), null);
  assert.equal(locateCli((p) => p === "/usr/local/bin/lively", "darwin", MAC, QA), null, "진짜 홈 밖의 CLI 를 집었다");
  //  개발의 지목(LIVELY_CLI)은 채널보다 앞선다(종전 규칙).
  assert.deepEqual(cliCandidates("darwin", { ...MAC, LIVELY_CLI: "/tmp/build/lively" }, QA), ["/tmp/build/lively"]);
});

t("U6 사람이 두 앱을 가려 본다 — 창 제목 · 트레이에 표시, 운영은 그대로", () => {
  assert.equal(channelTitle("라이블리"), "라이블리");
  assert.equal(channelTitle("라이블리", PROD_CHANNEL), "라이블리");
  assert.equal(channelTitle("라이블리", QA), "[QA] 라이블리");
  assert.equal(channelTitle(undefined, QA), "[QA] ");
  assert.deepEqual(channelTrayItems(), []);
  assert.deepEqual(channelTrayItems(PROD_CHANNEL), []);
  const items = channelTrayItems(QA);
  assert.equal(items.length, 2);
  assert.equal(items[0].enabled, false, "정보 줄이 눌린다");
  assert.ok(items[0].label.includes("QA") && items[0].label.includes("qa.example.test"), items[0].label);
  assert.deepEqual(items[1], { type: "separator" });
});

t("U7 ★ 운영 앱은 옆에 깔린 QA 앱을 «다른 자리의 옛 설치본» 으로 보지 않는다(지우자고 하지 않는다)", () => {
  //  Windows 설치 등록의 열쇠(GUID)는 앱 식별자에서 나오고, 삭제기 이름은 제품 이름에서 나온다 — 둘 다 QA 는 다르다.
  const cfg = require("../electron-builder.qa.cjs");
  const qaGuid = uuidV5(cfg.appId, "50e065bc-3134-11e6-9bab-38c9862bdaf3");
  assert.notEqual(qaGuid, APP_GUID);
  const qaUninstaller = `Uninstall ${cfg.productName}.exe`;
  assert.notEqual(qaUninstaller.toLowerCase(), UNINSTALLER_NAME.toLowerCase());
  const dir = `C:\\Users\\yoon\\AppData\\Local\\Programs\\${cfg.extraMetadata.name}`;
  const qaEntry = {
    key: qaGuid, name: `${cfg.productName} 0.1.400`, hive: "HKEY_CURRENT_USER", version: "0.1.400", location: dir,
    uninstall: `"${dir}\\${qaUninstaller}" /currentuser`, quiet: "",
  };
  const own = "C:\\Users\\yoon\\AppData\\Local\\Programs\\lively-desktop\\Lively.exe";
  assert.deepEqual(pickStaleInstalls([qaEntry], own), []);
  //  배선 확인 — 같은 줄이 운영 설치본이면 잡힌다(위 단언이 «아무것도 안 잡는 함수» 라서 통과한 게 아니다).
  const prodElsewhere = { ...qaEntry, key: APP_GUID, name: "Lively 0.1.320", location: "C:\\Program Files\\Lively", uninstall: `"C:\\Program Files\\Lively\\${UNINSTALLER_NAME}" /allusers` };
  assert.equal(pickStaleInstalls([prodElsewhere], own).length, 1);
});

t("U8 ★ 노드 켜기 · 끄기 — 운영 노드가 등록된 컴퓨터의 시험용 앱만 막는다(서비스 이름이 운영과 같다)", () => {
  //  운영 번들은 어떤 조합에서도 막지 않는다.
  for (const kind of ["node-start", "node-stop", "setup", "logout"]) for (const reg of [true, false]) {
    assert.equal(channelNodeBlock(kind, reg), null, `운영 번들이 ${kind} 를 막았다`);
    assert.equal(channelNodeBlock(kind, reg, PROD_CHANNEL), null);
  }
  //  QA: 운영 노드가 있을 때 켜기 · 끄기만.
  for (const kind of ["node-start", "node-stop"]) {
    assert.equal(typeof channelNodeBlock(kind, true, QA), "string", `${kind} 를 막지 않았다 — 운영 노드의 서비스를 갈아치운다`);
    assert.ok(channelNodeBlock(kind, true, QA).length > 20);
    assert.equal(channelNodeBlock(kind, false, QA), null, "운영 노드가 없는 컴퓨터에서도 막았다");
    assert.equal(channelNodeBlock(kind, undefined, QA), null);
  }
  //  그 밖의 작업(설치 · 로그인 · 점검 …)은 운영 노드가 있어도 막지 않는다.
  for (const kind of ["setup", "setup-cloud", "login", "login-token", "logout", "install", "install-multi", "work-root-add", "update", "status", "doctor"]) {
    assert.equal(channelNodeBlock(kind, true, QA), null, kind);
  }
});

// ── W. main.mjs 배선 — 판단은 위 순수 함수, 여기는 «그 값을 쓰는가» ───────────────

t("W1 ★ main — CLI 홈을 LIVELY_DIR 보다 **먼저** process.env 에 넣고, CLI · 부트스트랩이 그 env 를 물려받는다", () => {
  const main = read("./main.mjs");
  const put = main.indexOf("Object.assign(process.env, channelHomeEnv(process.env, homedir(), CHANNEL, homeBoundElsewhere({");
  const dir = main.indexOf('const LIVELY_DIR = join(process.env.LIVELY_HOME || homedir(), ".lively")');
  assert.ok(put > 0, "CLI 홈을 process.env 에 넣지 않는다");
  //  ★ 묶였나는 진짜 홈의 .lively 세 흔적으로 잰다 — CLI 가 쓰는 이름 그대로(kit/cli/lively.mjs · cmd-node.mjs)
  const start = main.lastIndexOf("if (!isProdChannel()) {", put);
  assert.ok(start > 0 && put - start < 600, "운영 번들도 진짜 홈을 읽는다 — 묶임 판정은 운영 아닌 채널의 블록 안에서만 돈다");
  const judge = main.slice(start, main.indexOf("const LIVELY_DIR", put));
  for (const f of ['"gateway-url"', '"token"', '"node-agent.env"']) assert.ok(judge.includes(f), `묶임 판정이 ${f} 를 보지 않는다`);
  assert.ok(dir > put, "LIVELY_DIR 을 CLI 홈보다 먼저 정한다 — 앱이 운영 ~/.lively 의 토큰 · 주소를 읽는다");
  //  앱이 띄우는 CLI 는 전부 process.env 를 편 것을 받는다(자리마다 env 를 새로 짓지 않는다).
  const envs = [...main.matchAll(/runCli\(\{[\s\S]{0,200}?env: (\{[^}]*\})/g)].map((m) => m[1]);
  assert.equal(envs.length, 2, "runCli 호출 자리가 바뀌었다 — 새 자리도 process.env 를 물려주는지 볼 것");
  for (const e of envs) assert.match(e, /^\{ \.\.\.process\.env\b/, `CLI env 가 process.env 를 물려주지 않는다: ${e}`);
  assert.equal((main.match(/\brunCli\(/g) || []).length, 2);
  //  부트스트랩은 env 를 안 주면 process.env 를 쓴다(bootstrap.mjs) — main 이 따로 env 를 주지 않는다.
  const boots = [...main.matchAll(/runBootstrap\(\{[^\n]*/g)].map((m) => m[0]);
  assert.equal(boots.length, 1);
  assert.ok(!/\benv:/.test(boots[0]), "부트스트랩에 env 를 따로 준다 — CLI 홈이 빠질 수 있다");
  assert.match(read("./bootstrap.mjs"), /env: o\.env \|\| process\.env/);
  //  CLI 찾기는 전부 기본 인자(= process.env · 이 앱의 채널)로 부른다.
  assert.ok(!/locateCli\(existsSync,/.test(main), "locateCli 에 env · 채널을 따로 넘기는 자리가 생겼다");
});

t("W2 main — 스킴 · 앱 식별자 · 업데이트 · 옛 설치본 정리 · 노드 · 표시가 채널을 본다", () => {
  const main = read("./main.mjs");
  assert.match(main, /\nconst APP_ID = CHANNEL\.appId;\n/, "Windows 알림이 운영 앱과 한 묶음이 된다");
  assert.match(main, /app\.setAppUserModelId\(APP_ID\)/);
  assert.ok(!/import \{[^}]*\bAPP_ID\b[^}]*\} from/.test(main), "앱 식별자를 채널이 아닌 상수에서 가져온다");
  assert.match(main, /app\.setAsDefaultProtocolClient\(DEEP_LINK_SCHEME\)/);
  assert.match(read("./deep-link.mjs"), /export const DEEP_LINK_SCHEME = CHANNEL\.scheme;/);
  const check = main.slice(main.indexOf("async function checkUpdates()"), main.indexOf("function recordUpdateError("));
  assert.match(check, /channel: CHANNEL\.channel,/, "업데이트 판정에 채널을 넘기지 않는다");
  //  옛 설치본 감지 · 정리는 운영 앱만 한다 — QA 앱이 운영 설치본을 «옛 버전» 이라며 지우자고 하면 안 된다.
  const stale = main.slice(main.indexOf("async function detectStaleInstall("), main.indexOf("function repointToSelf("));
  assert.match(stale, /if \(!isProdChannel\(\)\) return;/);
  assert.ok(stale.indexOf("if (!isProdChannel()) return;") < stale.indexOf("STALE_QUERY_PS"), "레지스트리를 훑은 뒤에야 채널을 본다");
  const cleanup = main.slice(main.indexOf("async function cleanupStaleInstall("), main.indexOf("function isMacSigned("));
  assert.match(cleanup, /if \(!isProdChannel\(\)\) return /);
  assert.ok(cleanup.indexOf("if (!isProdChannel()) return ") < cleanup.indexOf("repointToSelf()"), "바로가기 · 자동 시작을 바꾼 뒤에야 채널을 본다");
  //  노드 — CLI 를 띄우기 **전에** 막는다.
  const start = main.slice(main.indexOf("async function start(kind, opts"), main.indexOf("async function ensureCli("));
  assert.match(start, /channelNodeBlock\(kind, prodDir !== LIVELY_DIR && existsSync\(join\(prodDir, "node-agent\.env"\)\)\)/);
  assert.ok(start.indexOf("channelNodeBlock(") < start.indexOf("runCli("), "CLI 를 띄운 뒤에 막는다");
  //  표시 — 트레이(말풍선 · 메뉴 첫 줄) · 창 제목 · 로그인 창.
  assert.match(main, /tray\.setToolTip\(`\$\{channelTitle\("라이블리"\)\} — /);
  assert.match(main, /\[\.\.\.channelTrayItems\(\), \.\.\.model\]/);
  assert.match(main, /channel: CHANNEL\.label \|\| null/);
  assert.equal((main.match(/title: channelTitle\("라이블리"\)/g) || []).length, 3, "창을 만드는 세 자리(로그인 · 워크스페이스 · 자식 창)의 제목");
  assert.match(main, /if \(CHANNEL\.label\) \{\n  app\.on\("browser-window-created"/, "페이지가 제목을 바꾸면 표시가 사라진다");
  assert.match(read("../renderer/app.js"), /view\.channel \? `라이블리 \$\{view\.channel\}` : "라이블리"/);
  assert.match(read("../renderer/index.html"), /<span id="brand-name">라이블리<\/span>/);
});

// ── P. 패키지 안 package.json 을 읽는 길 — 임시 폴더에 번들과 같은 모양을 만들어 본다 ─────────────

await ta("P1 ★ 번들의 package.json 에 칸이 있으면 스킴 · 주소 · argv · CLI 찾기가 한꺼번에 그 채널을 따른다", async () => {
  const box = mkdtempSync(join(tmpdir(), "lively-channel-"));
  const saved = process.env.LIVELY_CLOUD_URL;
  delete process.env.LIVELY_CLOUD_URL;
  try {
    /** 번들 모양(main/*.mjs + package.json)을 만들고 그 안의 모듈을 싣는 함수를 준다. */
    const stage = (name, pkgText) => {
      const root = join(box, name);
      mkdirSync(join(root, "main"), { recursive: true });
      for (const f of ["channel.mjs", "deep-link.mjs", "ipc-contract.mjs", "gateway-input.mjs", "cli-locate.mjs"]) cpSync(join(HERE, f), join(root, "main", f));
      writeFileSync(join(root, "package.json"), pkgText);
      return (f) => import(pathToFileURL(join(root, "main", f)).href);
    };
    const pkgWith = (lively) => JSON.stringify({ name: "lively-desktop-qa", type: "module", ...(lively === undefined ? {} : { lively }) });

    // QA 번들
    const qa = stage("qa", pkgWith(META));
    assert.deepEqual({ ...(await qa("channel.mjs")).CHANNEL }, META);
    const dl = await qa("deep-link.mjs");
    assert.equal(dl.DEEP_LINK_SCHEME, "lively-qa");
    assert.deepEqual(dl.parseDeepLink("lively-qa://open"), { kind: "open", ws: null, code: null, take: [] });
    assert.equal(dl.parseDeepLink("lively://open"), null, "QA 앱이 운영 앱의 주소를 받았다");
    assert.deepEqual(dl.deepLinkFromArgv(["C:\\x\\Lively QA.exe", "lively://open", "lively-qa://open"]), { kind: "open", ws: null, code: null, take: [] });
    assert.equal(dl.deepLinkFromArgv(["C:\\x\\Lively QA.exe", "lively://open"]), null);
    const ipc = await qa("ipc-contract.mjs");
    assert.equal(ipc.cloudUrl({}), "https://qa.example.test");
    assert.deepEqual(ipc.argvFor("setup-cloud", {}), ["setup", "--cloud", "https://qa.example.test"]);
    //  CLI 는 자기 홈의 자리 하나 — 깨끗한 계정은 진짜 홈, 운영에 묶인 계정은 main 이 넣은 LIVELY_HOME
    assert.deepEqual((await qa("cli-locate.mjs")).cliCandidates("darwin", { HOME: "/Users/yoon" }), ["/Users/yoon/.lively/bin/lively"]);
    assert.deepEqual((await qa("cli-locate.mjs")).cliCandidates("darwin", { HOME: "/Users/yoon", LIVELY_HOME: "/Users/yoon/.lively-qa-home" }), ["/Users/yoon/.lively-qa-home/.lively/bin/lively"]);
    const qch = await qa("channel.mjs");
    assert.equal(qch.homeBoundElsewhere({ gatewayUrl: "https://acme.qa.example.test" }), false, "번들의 채널로 자기 워크스페이스를 알아본다");
    assert.equal(qch.homeBoundElsewhere({ gatewayUrl: "https://lively-46e3.app.lvly.io" }), true);
    assert.deepEqual(qch.channelHomeEnv({}, "/Users/yoon", qch.CHANNEL, true), { LIVELY_HOME: join("/Users/yoon", ".lively-qa-home") });
    assert.deepEqual(qch.channelHomeEnv({}, "/Users/yoon", qch.CHANNEL, false), {});

    // 칸이 깨진 번들 — 통째로 운영 값(주소만 QA 인 앱이 되지 않는다)
    const broken = stage("broken", pkgWith({ ...META, scheme: "lively" }));
    assert.equal((await broken("channel.mjs")).CHANNEL.channel, "prod");
    assert.equal((await broken("deep-link.mjs")).DEEP_LINK_SCHEME, "lively");
    assert.equal((await broken("ipc-contract.mjs")).cloudUrl({}), DEFAULT_CLOUD_URL);
    assert.deepEqual((await broken("ipc-contract.mjs")).argvFor("setup-cloud", {}), ["setup", "--cloud"]);
    assert.equal((await broken("cli-locate.mjs")).cliCandidates("darwin", { HOME: "/Users/yoon" })[0], "/Users/yoon/.lively/bin/lively");

    // 칸이 없는 번들(운영) · package.json 이 깨진 번들 · package.json 이 없는 번들
    const prod = stage("prod", pkgWith(undefined));
    assert.equal((await prod("channel.mjs")).CHANNEL.channel, "prod");
    assert.equal((await prod("deep-link.mjs")).DEEP_LINK_SCHEME, "lively");
    assert.deepEqual((await prod("deep-link.mjs")).parseDeepLink("lively://open"), { kind: "open", ws: null, code: null, take: [] });
    const junk = stage("junk", "{ not json");
    assert.equal((await junk("channel.mjs")).CHANNEL.channel, "prod");
    const gone = stage("gone", "{}");
    rmSync(join(box, "gone", "package.json"));
    assert.equal((await gone("channel.mjs")).CHANNEL.channel, "prod");
  } finally {
    if (saved === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = saved;
    rmSync(box, { recursive: true, force: true });
  }
});

// ── Q. QA 빌드 설정 · 삭제기 · 워크플로 ────────────────────────────────────────

t("Q1 ★ QA 빌드 설정 — 운영 설정을 물려받되 이름 · 식별자 · 스킴 · 산출물 · 배포처가 운영과 다르다", () => {
  const cfg = require("../electron-builder.qa.cjs");
  const base = pkg.build;
  // 채널 칸 — 앱이 받아들이는 꼴이어야 한다(안 받으면 그 번들은 조용히 운영 앱이다).
  const meta = cfg.extraMetadata.lively;
  const ch = channelFrom(meta);
  assert.equal(ch.channel, "qa", `QA 빌드 설정의 채널 칸을 앱이 받지 않는다: ${JSON.stringify(meta)}`);
  assert.deepEqual({ ...ch }, meta);
  assert.equal(new URL(ch.cloudUrl).protocol, "https:");
  assert.notEqual(new URL(ch.cloudUrl).host, new URL(DEFAULT_CLOUD_URL).host);
  // 설치본의 식별자 · 스킴이 앱이 뜰 때 쓰는 값과 같다(다르면 알림 설정 · 앱 주소 등록이 갈린다).
  assert.equal(cfg.appId, ch.appId);
  assert.notEqual(cfg.appId, base.appId);
  assert.deepEqual(cfg.protocols.flatMap((p) => p.schemes), [ch.scheme]);
  // 이름 — 제품 이름(앱 · 삭제기 · 바로가기)과 패키지 이름(앱 데이터 폴더 · 설치 폴더 · 키체인)이 둘 다 운영과 다르다.
  assert.equal(cfg.productName, "Lively QA");
  assert.notEqual(cfg.productName, base.productName);
  assert.equal(cfg.extraMetadata.name, "lively-desktop-qa");
  assert.notEqual(cfg.extraMetadata.name, pkg.name);
  // 산출물 — 운영 release/ 와 섞이지 않고, 이름이 고정이다(버전 없음 · GitHub 이 바꾸지 않는 글자).
  assert.equal(cfg.directories.output, "release-qa");
  assert.deepEqual(cfg.mac.target, [{ target: "dmg", arch: ["universal"] }]);
  assert.deepEqual(cfg.win.target, ["nsis"]);
  assert.equal(cfg.linux, undefined);
  assert.equal(cfg.dmg.artifactName, "Lively-QA-universal.${ext}");
  assert.equal(cfg.nsis.artifactName, "Lively-QA-Setup.${ext}");
  // 자동 업데이트 없음 — 배포처를 비운다(app-update.yml · latest*.yml 이 안 생긴다).
  assert.equal(cfg.publish, null);
  // 물려받는 것 — 묶는 파일 · 서명 설정 · 설치 방식(win-signing.mjs configure 가 package.json 에 끼운 값도 이 길로 온다).
  assert.deepEqual(cfg.files, base.files);
  // 빌더는 다른 경로에서 가져오는 객체 앞뒤의 문자열 묶음을 역순으로 합친다.
  // 시험 파일 제외 규칙을 본체 파일과 같은 묶음의 마지막에 두어야 실제 묶음에서 빠진다.
  const appFiles=cfg.files.slice(0,cfg.files.findIndex(item=>typeof item!=="string"));
  assert.ok(appFiles.includes("main/**/*"));
  assert.equal(appFiles.at(-1),"!**/*.test.mjs");
  // 아이콘은 운영과 달라야 한다(두 앱이 독에 나란히 놓인다). 빌드가 부르는 생성기가 그 파일을 실제로 만든다.
  assert.equal(cfg.icon, "build/icon-qa.png");
  assert.notEqual(cfg.icon, base.icon);
  assert.equal(cfg.mac.icon, undefined); assert.equal(cfg.win.icon, undefined); assert.equal(cfg.nsis.installerIcon, undefined);
  assert.match(readFileSync(new URL("../tools-gen-icon.mjs", import.meta.url), "utf8"), /build\/icon-qa\.png/);
  // 로그인 창의 로고도 그 앱의 아이콘과 같은 색이다(원준 2026-12-25 «여기 화면 아직도 앱 로고 바뀐거 반영 안됐는데»).
  const hexOf = (name) => { const m = new RegExp(`const ${name} = \\[0x(..), 0x(..), 0x(..)\\]`).exec(readFileSync(new URL("../tools-gen-icon.mjs", import.meta.url), "utf8")); return "#" + m.slice(1, 4).join("").toUpperCase(); };
  const paint = /\$\("brand-tile"\)\.setAttribute\("fill", view\.channel \? "(#\w{6})" : "(#\w{6})"\)/.exec(readFileSync(new URL("../renderer/app.js", import.meta.url), "utf8"));
  assert.deepEqual([paint?.[1], paint?.[2]], [hexOf("QA"), hexOf("BRAND")]);
  assert.match(readFileSync(new URL("../renderer/index.html", import.meta.url), "utf8"), /<rect id="brand-tile"/);
  assert.equal(cfg.mac.hardenedRuntime, base.mac.hardenedRuntime);
  assert.deepEqual(cfg.win.signtoolOptions, base.win.signtoolOptions);
  assert.equal(cfg.nsis.oneClick, base.nsis.oneClick);
  assert.equal(cfg.nsis.perMachine, base.nsis.perMachine);
  // 운영 설정은 그대로다(이 파일이 package.json 을 고치지 않는다).
  assert.equal(base.appId, "io.lvly.desktop");
  assert.equal(base.directories.output, "release");
  assert.ok(base.linux && base.mac.target.some((x) => x.target === "zip"));
});

t("Q2 ★ QA 삭제기 — 운영 로그인은 늘 남기고, 시험용 앱이 쓴 자리(따로 둔 홈 · QA 서버에 묶인 진짜 홈)의 로그인만 지운다", () => {
  const cfg = require("../electron-builder.qa.cjs");
  assert.equal(cfg.nsis.include, "installer/uninstall-logout.qa.nsh");
  const qa = codeOf(read("../" + cfg.nsis.include), /^\s*;/);
  // 홈 이름 · 서버 호스트는 채널 칸과 같은 글자다 — 다르면 삭제기가 엉뚱한 폴더 · 서버를 보고 QA 로그인이 남는다.
  const home = /!define LIVELY_CHANNEL_HOME "([^"]+)"/.exec(qa)?.[1];
  assert.equal(home, cfg.extraMetadata.lively.home);
  const host = /!define LIVELY_CHANNEL_HOST "([^"]+)"/.exec(qa)?.[1];
  assert.equal(host, new URL(cfg.extraMetadata.lively.cloudUrl).hostname, "삭제기의 QA 서버 호스트가 채널 주소와 다르다");
  assert.match(qa, /!include "\$\{PROJECT_DIR\}\\installer\\uninstall-logout\.nsh"/, "운영과 같은 삭제 절차를 쓰지 않는다");
  assert.ok(qa.indexOf("!define LIVELY_CHANNEL_HOME") < qa.indexOf("!include") && qa.indexOf("!define LIVELY_CHANNEL_HOST") < qa.indexOf("!include"),
    "채널을 정하기 전에 절차를 포함한다");

  const shared = codeOf(read("../installer/uninstall-logout.nsh"), /^\s*;/);
  // 운영 삭제기는 채널 표시를 정하지 않는다(= 종전 그대로 LIVELY_HOME 또는 사용자 홈 하나).
  assert.ok(!shared.includes("!define LIVELY_CHANNEL_HOME") && !shared.includes("!define LIVELY_CHANNEL_HOST"));
  assert.equal(pkg.build.nsis.include, "installer/uninstall-logout.nsh");
  const macro = (name) => {
    const i = shared.indexOf(`!macro ${name}`);
    assert.ok(i >= 0, `삭제 절차에 !macro ${name} 가 없다`);
    return shared.slice(i, shared.indexOf("!macroend", i));
  };

  // 한 자리(.lively — $1)의 로그아웃 — 운영 · QA 가 같은 것을 쓴다. 여러 번 끼우므로 라벨이 없어야 한다(겹치면 컴파일이 깨진다).
  const one = macro("livelyLogoutDotLively");
  assert.ok(!/^\s*[A-Za-z_][\w.]*:\s*$/m.test(one), "여러 번 끼우는 매크로에 라벨이 있다");
  const inOne = (x) => { const i = one.indexOf(x); assert.ok(i >= 0, `로그아웃 매크로에 «${x}» 가 없다`); return i; };
  const steps = [inOne('${FileExists} "$1\\token"'), inOne('lively.cmd" logout'), inOne('Delete "$1\\token"'), inOne('Delete "$1\\desktop-last-workspace.json"')];
  assert.deepEqual([...steps].sort((a, b) => a - b), steps, "로그아웃 순서가 틀렸다(CLI → 토큰 → 지난 워크스페이스)");

  // customUnInstall — LIVELY_HOME 을 읽은 뒤 채널(QA) 갈래와 운영 갈래로 나뉜다.
  const un = macro("customUnInstall");
  const read0 = un.indexOf("ReadEnvStr $1 LIVELY_HOME"), ifq = un.indexOf("!ifdef LIVELY_CHANNEL_HOME", read0);
  const els = un.indexOf("!else", ifq), end = un.indexOf("!endif", els);
  assert.ok(read0 >= 0 && ifq > read0 && els > ifq && end > els, "LIVELY_HOME 을 읽고 갈래가 나뉘지 않는다");
  const prodPart = un.slice(els, end).replace(/\s+/g, " ");
  const qaPart = un.slice(ifq, els);
  // 운영 갈래 — 종전 그대로: LIVELY_HOME 이 없으면 사용자 홈, 그 .lively 하나.
  assert.match(prodPart, /\$\{if\} \$1 == "" StrCpy \$1 "\$PROFILE" \$\{endIf\} StrCpy \$1 "\$1\\\.lively" !insertmacro livelyLogoutDotLively/,
    "운영 삭제기의 홈 정하기가 바뀌었다");
  assert.ok(!prodPart.includes("SetEnvironmentVariable") && !prodPart.includes("livelyRealHomeOnChannel"), "운영 갈래가 채널 일을 한다");
  // QA 갈래 — LIVELY_HOME 이 없으면 ① 진짜 홈(이 서버에 묶였을 때만 · CLI 는 홈을 돌리지 않고) ② 따로 둔 홈(CLI 에도 그 홈).
  //  LIVELY_HOME 이 있으면(시험 · 샌드박스) 그 하나만.
  const at = (x, from = 0) => { const i = qaPart.indexOf(x, from); assert.ok(i >= 0, `QA 갈래에 «${x}» 가 없다`); return i; };
  const order = [
    at('${if} $1 == ""'), at("!insertmacro livelyRealHomeOnChannel"), at('${if} $R8 == "1"'), at('StrCpy $1 "$PROFILE\\.lively"'),
    at("!insertmacro livelyLogoutDotLively"), at('StrCpy $1 "$PROFILE\\${LIVELY_CHANNEL_HOME}"'),
    at("Kernel32::SetEnvironmentVariable(t, t)i (\"LIVELY_HOME\", \"$1\")"), at('StrCpy $1 "$1\\.lively"'),
  ];
  assert.deepEqual([...order].sort((a, b) => a - b), order, "QA 삭제의 순서가 틀렸다(진짜 홈은 홈을 돌리기 전에)");
  assert.equal(qaPart.split("!insertmacro livelyLogoutDotLively").length - 1, 2, "QA 갈래의 로그아웃은 두 자리다(진짜 홈 · 따로 둔 홈 또는 LIVELY_HOME)");
  // 진짜 홈 판정 — gateway-url 의 호스트가 채널 호스트이거나 «.채널 호스트» 로 끝날 때만(앱의 homeBoundElsewhere 와 같은 자).
  const judge = macro("livelyRealHomeOnChannel");
  for (const x of ['"$PROFILE\\.lively\\gateway-url"', '"://"', '== "${LIVELY_CHANNEL_HOST}"', '== ".${LIVELY_CHANNEL_HOST}"', 'StrCpy $R8 "0"']) {
    assert.ok(judge.includes(x), `진짜 홈 판정에 «${x}» 가 없다`);
  }
  assert.ok(judge.indexOf('StrCpy $R8 "0"') < judge.indexOf('StrCpy $R8 "1"'), "판정의 기본값이 «묶이지 않음» 이 아니다");
});

t("Q3 ★ QA 워크플로 — 굴러가는 사전 릴리스 하나에 고정 이름 둘만 올리고, 운영 릴리스 · 업데이트 재료는 건드리지 않는다", () => {
  const wf = codeOf(read("../../.github/workflows/desktop-qa.yml"), /^\s*#/);
  const on = wf.slice(wf.indexOf("\non:"), wf.indexOf("\npermissions:"));
  assert.match(on, /\n  workflow_dispatch:\n    inputs:\n      ref:/);
  assert.match(on, /\n  workflow_call:\n    inputs:\n      ref:/);
  //  브랜치 푸시로는 돌지 않는다 — 운영 서명으로 굽는 일은 사람이 고른 ref(수동 실행) · 운영 릴리스 태그로만 한다(리뷰 지적 · #6074).
  assert.doesNotMatch(on, /\n  push:/, "브랜치 푸시만으로 운영 서명 번들이 나간다");
  assert.ok(!/tags:/.test(on), "태그로 직접 돈다 — 태그 때는 release-desktop 이 부른다");
  // 올릴지는 두 부름 모두 `publish` 입력(기본 true)이 정한다. 한쪽에만 두면 다른 쪽에서는 null 이고, GitHub 표현식은 null 과 false 를
  //  모두 0 으로 바꿔 견주므로 `inputs.publish != false` 가 거짓이 된다 — 운영 릴리스 네 번(v0.1.461 ~ v0.1.464)이 굽기만 하고 올리지 않았다(#6880).
  const call = on.indexOf("\n  workflow_call:");
  for (const [how, part] of [["수동 실행", on.slice(0, call)], ["운영 릴리스가 부를 때", on.slice(call)]]) {
    assert.match(part, /\n      publish:[^\n]*\n(?:        description:[^\n]*\n)?        type: boolean\n        default: true(?:\n|$)/, `${how}: publish 입력(기본 true)이 없다`);
  }
  const publish = wf.slice(wf.indexOf("\n  publish:\n"));
  assert.match(publish, /^\n  publish:\n    needs: build\n    if: inputs\.publish *(?:#[^\n]*)?\n/, "올리는 잡의 조건이 publish 입력 하나가 아니다");
  // 빌드 — QA 설정으로만, 게시 없이.
  const builds = [...wf.matchAll(/npx electron-builder [^\n]*/g)].map((m) => m[0]);
  assert.equal(builds.length, 3, "빌드 줄 수가 바뀌었다(mac 서명 · mac ad-hoc · win)");
  for (const b of builds) {
    assert.ok(b.includes("--config electron-builder.qa.cjs"), `QA 설정 없이 빌드한다(운영 번들이 나온다): ${b}`);
    assert.ok(b.includes("--publish never"), `게시를 끄지 않았다: ${b}`);
  }
  assert.equal(builds.filter((b) => b.includes("--mac")).length, 2);
  assert.equal(builds.filter((b) => b.includes("--win")).length, 1);
  assert.match(wf, /node main\/desktop-core\.test\.mjs/);
  assert.match(wf, /node main\/channel\.test\.mjs/);
  assert.match(wf, /node win-signing\.mjs configure/);
  assert.ok(wf.indexOf("node win-signing.mjs configure") < wf.indexOf("npx electron-builder --win"), "서명 설정을 끼우기 전에 빌드한다");
  assert.match(wf, /codesign --verify --deep --strict/);
  assert.match(wf, /node win-signing\.mjs verify-files "release-qa\/Lively-QA-Setup\.exe" "release-qa\/win-unpacked\/Lively QA\.exe"/);
  // 패키지된 앱이 그 채널로 뜨는지 본 뒤에만 넘긴다 — 실패를 삼키지 않는다.
  assert.ok(wf.indexOf("node verify-qa-bundle.mjs") > wf.indexOf("npx electron-builder --win"), "빌드 전에 번들을 확인한다");
  assert.ok(wf.indexOf("node verify-qa-bundle.mjs") < wf.indexOf("actions/upload-artifact"), "번들 확인 전에 산출물을 넘긴다");
  assert.ok(!/continue-on-error:\s*true/.test(wf), "실패를 삼키는 스텝이 있다 — 깨진 번들이 올라간다");
  // 게시 — 사전 릴리스 desktop-qa 하나. «최신 릴리스» 가 되지 않는다(운영 업데이터 · 내려받기 중계가 집지 않게).
  assert.match(wf, /\n\s+RELEASE_TAG: desktop-qa\n/);
  assert.match(wf, /gh release create "\$RELEASE_TAG"[^\n]*--prerelease --latest=false/);
  assert.match(wf, /gh release edit "\$RELEASE_TAG"[^\n]*--prerelease --latest=false/);
  const uploads = [...wf.matchAll(/gh release upload ([^\n]+)/g)].map((m) => m[1]);
  assert.deepEqual(uploads, ['"$RELEASE_TAG" qa-out/Lively-QA-universal.dmg qa-out/Lively-QA-Setup.exe --repo "$GITHUB_REPOSITORY" --clobber']);
  // 잡 사이로 넘기는 것도 고정 이름 하나씩이다(폴더를 통째로 넘기지 않는다).
  assert.match(wf, /\n\s+path: desktop\/release-qa\/\$\{\{ matrix\.asset \}\}\n/);
  assert.deepEqual([...wf.matchAll(/\n\s+asset: (\S+)/g)].map((m) => m[1]).sort(), ["Lively-QA-Setup.exe", "Lively-QA-universal.dmg"]);
  // 운영 릴리스(v*)를 건드리는 도구 · 업데이트 재료를 올리는 글롭이 없다.
  assert.ok(!/softprops\/action-gh-release/.test(wf), "릴리스 액션을 쓴다 — 태그 문맥에서 돌면 v* 릴리스에 올린다");
  for (const banned of ["latest*", "latest.yml", "latest-mac", "blockmap", ".zip", ".yml", "release/", "release-qa/*", "*.dmg", "*.exe"]) {
    assert.ok(!wf.includes(banned), `올리면 안 되는 것: ${banned}`);
  }
  assert.ok(!/gh release (create|edit|upload|delete)(?! "\$RELEASE_TAG")/.test(wf), "desktop-qa 가 아닌 릴리스를 건드린다");
  // 설정의 고정 이름과 워크플로가 올리는 이름이 같다.
  const cfg = require("../electron-builder.qa.cjs");
  assert.ok(uploads[0].includes(`qa-out/${cfg.dmg.artifactName.replace("${ext}", "dmg")} `));
  assert.ok(uploads[0].includes(`qa-out/${cfg.nsis.artifactName.replace("${ext}", "exe")} `));
  assert.ok(wf.includes(`release-qa/win-unpacked/${cfg.productName}.exe`));
});

t("Q4 운영 릴리스 워크플로 — 태그 때 QA 워크플로를 부르고, 종전 업로드 글롭은 그대로다", () => {
  const rel = read("../../.github/workflows/release-desktop.yml");
  const i = rel.indexOf("\n  qa:\n");
  assert.ok(i > 0, "release-desktop 에 qa 잡이 없다");
  const job = rel.slice(i);
  assert.match(job, /\n    if: startsWith\(github\.ref, 'refs\/tags\/'\)\n/);
  assert.match(job, /\n    uses: \.\/\.github\/workflows\/desktop-qa\.yml\n/);
  assert.match(job, /\n      ref: \$\{\{ github\.ref_name \}\}\n/);
  assert.match(job, /\n    secrets: inherit\n/);
  assert.ok(!/\n      publish:/.test(job), "운영 릴리스가 QA 번들의 게시를 바꾼다 — 기본값(올린다)을 쓴다");
  assert.ok(!/\n    needs:/.test(job), "QA 잡이 운영 빌드에 매였다 — 서로 막지 않아야 한다");
  assert.ok(!/\n    needs:[^\n]*\bqa\b/.test(rel), "운영 빌드가 QA 잡을 기다린다");
  for (const line of [
    "desktop/release/*.dmg", "desktop/release/*.zip", "desktop/release/*.exe", "desktop/release/*.AppImage", "desktop/release/*.blockmap", "desktop/release/latest*.yml",
    "npx electron-builder --mac --publish never          # 진짜 인증서", "npx electron-builder --win --publish never\n", "name: lively-desktop-${{ matrix.name }}",
  ]) assert.ok(rel.includes(line), `release-desktop 의 종전 줄이 바뀌었다: ${line}`);
  assert.ok(!rel.slice(0, i).includes("electron-builder.qa.cjs"), "운영 빌드가 QA 설정을 쓴다");
});

console.log(`\n${pass} passed`);
