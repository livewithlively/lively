// 시험용 번들(QA)이 **정말 그 채널로 뜨는지** 본다 (#6074) — 빌드 직후, 올리기 전(.github/workflows/desktop-qa.yml).
//   cd desktop && npx electron-builder --mac|--win --publish never --config electron-builder.qa.cjs && node verify-qa-bundle.mjs
//
// 왜: 채널은 패키지 안 package.json 의 `lively` 칸으로 정해진다(main/channel.mjs). 그 칸이 안 실렸거나 · 꼴이 어긋났거나 ·
//  앱이 패키지 안에서 그 파일을 못 읽으면, 앱은 **조용히 운영 값으로** 뜬다 — 이름만 «Lively QA» 인 운영 앱이다
//  (운영 계정 서버에 붙고, 그 사람의 운영 `~/.lively` 를 쓴다). 빌드는 성공으로 끝나고 화면으로는 표시 하나가 빠질 뿐이라
//  사람이 알아채기 어렵다. 그래서 올리기 전에 산출물로 판정한다.
//
// 어떻게: 패키지된 실행 파일을 `ELECTRON_RUN_AS_NODE=1` 로 띄운다 — 창도 앱도 뜨지 않고 Node 로만 돈다. 그 안에서 패키지(app.asar)의
//  모듈을 **그대로** 실어 값을 찍게 하고, 빌드 설정(electron-builder.qa.cjs)의 칸과 대 본다. 설정을 다시 읽어 흉내 내지 않는다 —
//  앱이 실제로 읽는 길(Electron 이 감싼 fs 로 app.asar 안의 package.json)을 지나야 뜻이 있다.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const cfg = createRequire(import.meta.url)("./electron-builder.qa.cjs");
const want = cfg.extraMetadata.lively;
const OUT = join(HERE, cfg.directories.output);

/** 산출물 폴더에서 패키지된 앱을 찾는다 — { bin, resources } 또는 null. 플랫폼 · 아키텍처마다 폴더 이름이 다르다. */
function findApp() {
  if (!existsSync(OUT)) return null;
  for (const d of readdirSync(OUT)) {
    const mac = join(OUT, d, `${cfg.productName}.app`, "Contents");
    if (existsSync(join(mac, "MacOS", cfg.productName))) return { bin: join(mac, "MacOS", cfg.productName), resources: join(mac, "Resources") };
    const win = join(OUT, d, `${cfg.productName}.exe`);
    if (existsSync(win)) return { bin: win, resources: join(OUT, d, "resources") };
  }
  return null;
}

const app = findApp();
if (!app) { console.error(`::error::${cfg.directories.output}/ 에 패키지된 앱(${cfg.productName})이 없다 — 먼저 QA 설정으로 빌드할 것`); process.exit(2); }

// 패키지 안에서 도는 글 — 앱의 모듈을 그대로 싣고 값만 찍는다. (맥 universal 이 asar 를 아키텍처별로 나눴으면 그쪽을 본다.)
const PROBE = `
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");
const { existsSync } = require("node:fs");
(async () => {
  const res = process.env.LIVELY_QA_PROBE_RESOURCES;
  const asar = [join(res, "app.asar"), join(res, "app-" + process.arch + ".asar")].find((p) => existsSync(join(p, "main", "channel.mjs")));
  if (!asar) throw new Error("app.asar 안에 main/channel.mjs 가 없다");
  const load = (f) => import(pathToFileURL(join(asar, "main", f)).href);
  const ch = await load("channel.mjs"), dl = await load("deep-link.mjs"), ipc = await load("ipc-contract.mjs"), loc = await load("cli-locate.mjs");
  process.stdout.write("LIVELY_QA_PROBE=" + JSON.stringify({
    channel: ch.CHANNEL,
    scheme: dl.DEEP_LINK_SCHEME,
    cloud: ipc.cloudUrl({}),
    setupCloud: ipc.argvFor("setup-cloud", {}),
    homeEnv: ch.channelHomeEnv({}, "/home/u", ch.CHANNEL, true),
    homeEnvClean: ch.channelHomeEnv({}, "/home/u", ch.CHANNEL, false),
    boundSelf: ch.homeBoundElsewhere({ gatewayUrl: "https://acme." + new URL(ch.CHANNEL.cloudUrl).hostname }),
    boundProd: ch.homeBoundElsewhere({ gatewayUrl: "https://lively-46e3.app.lvly.io" }),
    cli: loc.cliCandidates("darwin", { HOME: "/home/u", LIVELY_HOME: "/home/u/" + ch.CHANNEL.home }),
    cliClean: loc.cliCandidates("darwin", { HOME: "/home/u" }),
    pkgName: require(join(asar, "package.json")).name,
  }) + "\\n");
})().catch((e) => { console.error(String((e && e.stack) || e)); process.exit(1); });
`;

const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", LIVELY_QA_PROBE_RESOURCES: app.resources };
delete env.LIVELY_CLOUD_URL; delete env.LIVELY_HOME;   // 덮어쓰기가 켜진 채로 재면 채널 값이 아니라 그 값을 재게 된다
const r = spawnSync(app.bin, ["-e", PROBE], { env, encoding: "utf8", timeout: 60_000 });
const line = String(r.stdout || "").split(/\r?\n/).find((l) => l.startsWith("LIVELY_QA_PROBE="));
if (r.status !== 0 || !line) {
  console.error(`::error::패키지된 앱에서 채널을 읽지 못했다 (종료 ${r.status}${r.error ? ` · ${r.error.message}` : ""})`);
  console.error(String(r.stderr || r.stdout || "").slice(0, 2000));
  process.exit(1);
}
const got = JSON.parse(line.slice("LIVELY_QA_PROBE=".length));

let fail = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const chk = (ok, label, detail = "") => { console.log(`[${ok ? "PASS" : "FAIL"}] ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };
chk(same(got.channel, want), "① 채널 칸이 패키지에 실렸고 앱이 그대로 읽는다", JSON.stringify(got.channel));
chk(got.scheme === want.scheme && cfg.protocols.some((p) => p.schemes.includes(got.scheme)), "② 앱 주소 스킴 = 설치본이 등록하는 스킴", got.scheme);
chk(got.cloud === want.cloudUrl, "③ 계정 서버 기본 주소", got.cloud);
chk(same(got.setupCloud, ["setup", "--cloud", want.cloudUrl]), "④ 클라우드 설치가 그 주소를 CLI 에 넘긴다", JSON.stringify(got.setupCloud));
chk(typeof got.homeEnv.LIVELY_HOME === "string" && got.homeEnv.LIVELY_HOME.endsWith(want.home), "⑤ 운영에 묶인 계정에서는 CLI 홈을 돌린다", JSON.stringify(got.homeEnv));
chk(same(got.homeEnvClean, {}), "⑤b 깨끗한 계정에서는 돌리지 않는다(운영 앱과 똑같이 돈다)", JSON.stringify(got.homeEnvClean));
chk(got.boundSelf === false && got.boundProd === true, "⑤c 자기 서버의 워크스페이스와 운영 연결을 가른다", JSON.stringify([got.boundSelf, got.boundProd]));
chk(got.cli.length === 1 && got.cli[0].includes(want.home), "⑥ 돌린 홈에서는 그 홈의 CLI 하나만 찾는다", JSON.stringify(got.cli));
chk(same(got.cliClean, ["/home/u/.lively/bin/lively"]), "⑥b 깨끗한 계정에서는 진짜 홈의 CLI 하나만(다른 자리의 운영 CLI 는 보지 않는다)", JSON.stringify(got.cliClean));
chk(got.pkgName === cfg.extraMetadata.name, "⑦ 앱 이름(앱 데이터 폴더)이 운영과 다르다", got.pkgName);
chk(!existsSync(join(app.resources, "app-update.yml")), "⑧ 자동 업데이트 설정(app-update.yml)이 번들에 없다");
console.log(`\n${fail === 0 ? "✓ QA 번들 채널 확인" : `✗ ${fail}건 실패`}  (${app.bin})`);
process.exit(fail ? 1 : 0);
