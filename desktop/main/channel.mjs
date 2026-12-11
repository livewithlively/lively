// 빌드 채널 (#6074) — 같은 소스에서 **운영 앱**과 **시험용 앱(QA)** 을 낸다. 이 모듈이 «지금 어느 쪽인가» 의 단일 출처다.
//
//  왜: 매니지드(클라우드) 쪽 변경을 운영에 올리기 전에 볼 자리가 없었다. 계정 서버 주소를 바꾸는 길은 env
//   `LIVELY_CLOUD_URL` 뿐이라 개발자만 쓸 수 있고, 그렇게 띄운 앱은 운영 앱과 로그인 · 설정 · CLI 를 전부 나눠 쓴다.
//   그래서 운영 앱 **옆에** 깔리고 시험 서버하고만 말하는 번들을 따로 낸다.
//
//  어떻게: 채널은 **패키징할 때** 정해진다. 시험용 빌드 설정(desktop/electron-builder.qa.cjs)이 패키지 안 package.json 에
//   `lively` 칸을 끼우고(electron-builder extraMetadata), 여기서 그 칸을 읽는다. 칸이 없으면 지금까지의 운영 앱 그대로다.
//   ⚠ 시험 서버의 주소 · 이름은 **이 소스 어디에도 없다** — 그 빌드 설정에만 있다. 운영 앱에 시험 서버로 가는 길을 남기지 않는다.
//
//  채널이 바꾸는 것(바꾸는 자리마다 이 모듈의 값을 본다):
//   · 계정 서버 주소의 기본값(ipc-contract cloudUrl · argvFor "setup-cloud") — env LIVELY_CLOUD_URL 은 여전히 이긴다
//   · 앱 주소 스킴(deep-link DEEP_LINK_SCHEME) · Windows AppUserModelID(main)
//   · CLI 의 홈(channelHomeEnv · cli-locate cliCandidates) — 운영 라이블리에 묶인 계정이면 따로 둔다(운영 CLI · AI 도구 설정을
//     건드리지 않게), 깨끗한 계정이면 운영 앱과 똑같이 진짜 홈을 쓴다(homeBoundElsewhere)
//   · 자동 업데이트(update-policy shouldCheckForUpdates) — 운영 아닌 채널은 하지 않는다(새 번들을 다시 받는다)
//   · 노드 켜기 · 끄기(channelNodeBlock) — 운영 노드가 있는 컴퓨터에서는 하지 않는다(서비스 이름이 운영과 같다)
//   · 사람이 두 앱을 가려 보게 하는 표시(channelTitle · channelTrayItems)
//
//  ⚠ 값은 하나라도 틀리면 **통째로 운영 값**이다(channelFrom) — 주소만 시험 서버이고 스킴 · 홈은 운영인 «반쪽» 앱이
//   운영 앱의 링크를 가로채거나 운영 CLI 를 시험 서버에 묶는 것이 가장 나쁜 고장이다.
//  ⚠ 순수 모듈이다(Electron 없음). 파일은 패키지의 package.json 하나만 읽는다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 운영 값 — 다른 모듈의 상수와 **같아야** 한다(channel.test.mjs 가 못박는다):
 *  cloudUrl = ipc-contract DEFAULT_CLOUD_URL · scheme = package.json build.protocols · appId = package.json build.appId.
 *  label · home 이 비어 있다 = 표시도 홈 돌리기도 없다.
 */
export const PROD_CHANNEL = Object.freeze({
  channel: "prod", cloudUrl: "https://app.lvly.io", scheme: "lively", appId: "io.lvly.desktop", label: "", home: "",
});

/** 채널 이름 · 앱 주소 스킴 — 소문자로 시작하는 짧은 이름. */
const NAME = /^[a-z][a-z0-9-]{1,30}$/;
/** 계정 서버 주소 — ipc-contract cloudUrl() 과 같은 자다(이 값도 부트스트랩의 `sh -c` 문자열에 들어간다). */
const CLOUD_URL = /^https?:\/\/[^\s"'`;|&$()<>\\]+$/i;
/** 앱 식별자(역방향 도메인) — Windows AppUserModelID 로도 쓴다(공백 없음 · 128자까지). */
const APP_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+){1,6}$/i;
/** 사람에게 보이는 표시(창 제목 · 트레이) — 짧은 글자만. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,15}$/;
/** CLI 홈으로 쓸 폴더 이름 — 사용자 홈 바로 아래의 점 폴더 하나(구분자 · `..` 없음). */
const HOME_DIR = /^\.[a-z0-9][a-z0-9._-]{1,40}$/;

/**
 * package.json 의 `lively` 칸 → 채널. **순수**.
 *  칸이 없거나 · `channel: "prod"` 이거나 · 값이 하나라도 꼴에 안 맞으면 PROD_CHANNEL(통째로).
 *  운영과 겹치는 스킴 · 앱 식별자도 받지 않는다 — 옆에 깔린 운영 앱과 주소 · 알림 · 설치 등록이 섞인다.
 * @returns {Readonly<{channel:string, cloudUrl:string, scheme:string, appId:string, label:string, home:string}>}
 */
export function channelFrom(meta) {
  const m = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null;
  if (!m || m.channel === PROD_CHANNEL.channel) return PROD_CHANNEL;
  const str = (v) => (typeof v === "string" ? v : "");
  const channel = str(m.channel), scheme = str(m.scheme), appId = str(m.appId), label = str(m.label), home = str(m.home);
  const cloudUrl = str(m.cloudUrl).replace(/\/+$/, "");
  const ok = NAME.test(channel)
    && CLOUD_URL.test(cloudUrl)
    && NAME.test(scheme) && scheme !== PROD_CHANNEL.scheme
    && APP_ID.test(appId) && appId.length <= 128 && appId.toLowerCase() !== PROD_CHANNEL.appId
    && LABEL.test(label)
    && HOME_DIR.test(home);
  return ok ? Object.freeze({ channel, cloudUrl, scheme, appId, label, home }) : PROD_CHANNEL;
}

/** 패키지의 package.json 에서 `lively` 칸을 읽는다. 못 읽으면 null(= 운영). 개발 실행은 desktop/package.json 을 읽는다(칸이 없다). */
export function readChannelMeta(pkgFile = fileURLToPath(new URL("../package.json", import.meta.url))) {
  //  경로는 글자로 넘긴다 — 패키지 안(app.asar)의 파일은 Electron 이 fs 를 감싸서 읽어 준다.
  try { return JSON.parse(readFileSync(pkgFile, "utf8")).lively ?? null; } catch { return null; }
}

/** 이 앱의 채널 — 뜰 때 한 번 정해지고 바뀌지 않는다. */
export const CHANNEL = channelFrom(readChannelMeta());

/** 운영 채널인가. */
export const isProdChannel = (channel = CHANNEL) => channel.channel === PROD_CHANNEL.channel;

/**
 * 이 OS 사용자의 진짜 `~/.lively` 가 **다른 서버**에 묶여 있나(#6074) — 시험용 앱이 CLI 홈을 따로 둘지 정하는 재료. **순수**.
 *  재료는 CLI 가 남기는 세 흔적이다(kit/cli/lively.mjs · cmd-node.mjs): gateway-url(묶인 워크스페이스 주소) · token · node-agent.env.
 *   · 흔적이 하나도 없다 → false(깨끗한 계정)
 *   · gateway-url 이 이 채널의 계정 서버 자신이나 그 아래 워크스페이스(`<slug>.<계정 서버 호스트>`)다 → false(이 앱이 전에 묶어 둔 것)
 *   · 그 밖 — 다른 서버 · 읽을 수 없는 주소 · 주소 없이 토큰이나 노드 접속정보만 있다 → true(운영 연결로 본다 · 건드리지 않는다)
 *  운영 번들은 이 판정을 쓰지 않는다(늘 false).
 * @param {{ gatewayUrl?: string, hasToken?: boolean, hasNodeEnv?: boolean }} [found]
 */
export function homeBoundElsewhere(found = {}, channel = CHANNEL) {
  if (isProdChannel(channel)) return false;
  const f = found && typeof found === "object" ? found : {};
  const gw = String(f.gatewayUrl || "").trim();
  if (!gw) return !!(f.hasToken || f.hasNodeEnv);
  let host = "", own = "";
  try { host = new URL(gw).hostname.toLowerCase(); own = new URL(channel.cloudUrl).hostname.toLowerCase(); } catch { return true; }
  return !(host === own || host.endsWith("." + own));
}

/**
 * CLI 의 홈을 돌리는 env(#6074) — 운영 아닌 채널이 **다른 서버에 묶인 계정**에서 돌 때만
 *  `{ LIVELY_HOME: <사용자 홈>/<channel.home> }`, 아니면 `{}`. **순수**.
 *
 *  CLI(kit/cli/lively.mjs)는 `~/.lively` 에 로그인 · 노드 접속정보를 두고 AI 도구 설정(`~/.claude` …)에 훅 · MCP 를 심는다.
 *  운영 라이블리를 쓰는 계정에서 시험용 앱이 그 자리를 그대로 쓰면 그 사람의 **운영** 연결이 시험 서버로 바뀐다 — 그래서 그때는
 *  홈을 돌린다. `LIVELY_HOME` 은 CLI 와 부트스트랩이 함께 지키는 «홈 돌리기» 다(kit/cli/lively.mjs 머리말 · bootstrap.sh · bootstrap.ps1).
 *  ★ 깨끗한 계정(또는 이 채널이 전에 묶어 둔 계정)에서는 돌리지 **않는다** — 운영 앱과 똑같이 돈다. 노드의 백그라운드 에이전트는
 *   이 env 를 물려받지 않고 진짜 홈으로 AI 도구 세션을 띄운다(kit/cli/cmd-node.mjs 의 node-agent.env · src/node/agent.ts 의 home).
 *   돌린 홈에 훅 · 로그인을 심어 두면 그 세션이 못 본다 — 시험이 운영에서는 나지 않는 고장을 보여 준다.
 *   그래서 처음 설정을 끝까지(노드 · AI 연결까지) 시험하려면 운영 라이블리를 쓰지 않는 OS 사용자 계정에서 쓴다.
 *   · 묶였는지 모르면(isolate 를 안 주면) 돌린다 — 운영 연결을 덮는 쪽보다 낫다.
 *   · 이미 `LIVELY_HOME` 이 있으면 그대로 둔다(개발 · 시험 샌드박스가 정한 값 — desktop/verify-packaged.mjs).
 *   · main.mjs 가 뜨자마자 이 값을 process.env 에 넣는다 — 앱이 띄우는 **모든** 자식(CLI · 부트스트랩)과 앱 자신의
 *     `.lively` 읽기(LIVELY_DIR)가 같은 홈을 본다. 자리마다 따로 넘기면 한 곳만 빠져도 운영 CLI 를 몬다.
 *  ⚠ 돌려도 안 갈리는 것이 있다 — OS 에 **이름으로** 등록되는 것(노드의 백그라운드 서비스 이름 등)은 운영과 같은 이름을 쓴다
 *   (kit/cli/cmd-node.mjs). 그래서 돌린 홈에서는 노드를 켜고 끄지 않는다(channelNodeBlock).
 * @param {boolean} [isolate] 진짜 홈이 다른 서버에 묶여 있나(homeBoundElsewhere) — 안 주면 true
 */
export function channelHomeEnv(env, osHome, channel = CHANNEL, isolate = true) {
  if (isProdChannel(channel) || !channel.home || !osHome || !isolate) return {};
  if (String((env && env.LIVELY_HOME) || "").trim()) return {};
  return { LIVELY_HOME: join(osHome, channel.home) };
}

/** 노드의 백그라운드 서비스를 켜고 끄는 작업 — 아래 channelNodeBlock 이 보는 종류(ipc-contract argvFor 의 이름). */
const NODE_SERVICE_KINDS = ["node-start", "node-stop"];

/**
 * 시험용 앱이 노드를 켜고 끄면 안 되는 사유 — 막을 일이 없으면 null. **순수**.
 *
 *  홈을 돌려도 노드의 백그라운드 서비스는 운영과 **같은 이름**으로 OS 에 앉는다(kit/cli/cmd-node.mjs — launchd `io.lvly.node-agent` ·
 *  작업 스케줄러 «Lively Node Agent» · systemd `lively-node-agent.service`). 그래서 운영 노드가 등록된 컴퓨터에서 시험용 앱이
 *  노드를 켜면 운영 서비스를 갈아치우거나 내리고, 끄면 운영 노드가 꺼진다 — 그 사람의 운영 세션이 끊긴다.
 *  그 이름은 CLI 의 계약이라 앱에서 못 바꾼다. 그래서 그 조합에서만 이 두 작업을 하지 않고 사유를 말한다.
 *  운영 노드가 없는 컴퓨터(시험용 PC · 가상 머신)에서는 막지 않는다.
 * @param {string} kind                 작업 종류
 * @param {boolean} prodNodeRegistered  운영 홈(`~/.lively`)에 노드 접속정보(node-agent.env)가 있나 — 이 앱의 홈과 다른 자리일 때만 참으로 준다
 * @returns {string|null}
 */
export function channelNodeBlock(kind, prodNodeRegistered, channel = CHANNEL) {
  if (isProdChannel(channel) || !prodNodeRegistered || !NODE_SERVICE_KINDS.includes(kind)) return null;
  return "이 컴퓨터에는 운영 라이블리의 컴퓨터 연결(노드)이 있습니다. 시험용 앱의 노드는 같은 이름의 백그라운드 서비스를 쓰기 때문에, "
    + "여기서 켜거나 끄면 운영 연결이 끊깁니다. 운영 연결이 없는 컴퓨터에서 시험해 주세요.";
}

/** 창 제목 · 트레이 말풍선에 붙이는 표시 — 운영은 그대로, 그 밖은 앞에 `[QA]` 처럼 붙인다(잘려도 보이게 앞에). */
export function channelTitle(title, channel = CHANNEL) {
  const t = String(title ?? "");
  return channel.label ? `[${channel.label}] ${t}` : t;
}

/** 트레이 메뉴 맨 위의 정보 줄 — 운영은 없다([]). 어느 서버를 보는 앱인지 한 줄로 말한다(누를 수 없다). */
export function channelTrayItems(channel = CHANNEL) {
  if (!channel.label) return [];
  let host = "";
  try { host = new URL(channel.cloudUrl).host; } catch { /* 꼴은 channelFrom 이 이미 봤다 */ }
  return [{ id: "channel", label: `${channel.label} 시험용 앱 — ${host}`, enabled: false }, { type: "separator" }];
}
