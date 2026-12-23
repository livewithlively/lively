// 분산 노드 에이전트(#869) — 멤버 PC/워커에서 도는 단일 프로세스. DB·웹 UI 없이 부팅한다.
// 연결은 항상 아웃바운드(노드 → 게이트웨이 WSS /node/ws, Bearer 노드토큰) — 포트를 열지 않는다(F1).
// 역할: 게이트웨이의 타입드 ops(list/create/kill/edit/gone/label — 임의 셸 없음)를 로컬 tmux 에 실행하고,
//  3s 주기로 세션 상태 스냅샷을 push 하며, attach 채널을 로컬 tmux -CC(node-pty)로 브리지한다.
// 실행(설치 스크립트가 데몬으로 등록) — **게이트웨이가 서빙하는 단일 번들**을 돌린다:
//   LIVELY_GATEWAY_URL=https://gw LIVELY_NODE_TOKEN=lvk_... node dist/node-agent/agent.mjs
//   (tsc 원본 dist/node/agent.js 를 돌리면 자기해시 agentVer 가 서빙 번들과 영영 안 맞아 '구버전' 오판 — #905 C4)
import "./workspace-env.js";   // 세션 모듈이 홈과 소켓을 고정하기 전에 적용
import { codexUpdater } from "./codex-release.js";
import { selectNodeCodex } from "../terminal/node-codex-bin.js";
import { pcAiJobs, memberAiJobs, type Provider } from "./pc-ai.js";
import { guestFiles, guestOps } from "./guest-files.js";
import { lendLogin, launchOnGuest } from "./guest-login.js";   // #6745 중앙이 빌려준 로그인
import { guestMember, guestLogins, dropGuestSeat, isGuestSeat, sweepGuestSeats, warmGuest } from "./guest-ai.js";   // #6707 고객 기기의 게스트 — 로그인 CLI 는 세션 컨테이너 안에서 돈다
import { guestKitDeps } from "./guest-kit.js";   // #6707 — 게스트의 구성원 홈에 심을 키트
import { registerGatewayCapabilities } from "../sessions/gateway-capabilities.js";
import { pcAccountIdentity } from "./ai-account-identity.js";
import WebSocket from "ws";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import { spawnSync, execFile } from "node:child_process";   // #1713 자가 갱신 — 받은 tar.gz 해제 · #6218 레지스트리 PATH 읽기
import { promisify } from "node:util";
import { linkIsStale, LINK_CHECK_MS, LINK_STALE_MS } from "./link-liveness.js";   // #1541 — 클라이언트 쪽 생존 감시
import { startKeepAwake, isAwakeMode, detectPowerHardware, withPowerHardware, type AwakeMode, type PowerHardware } from "./keep-awake.js";        // #1849 — 이 PC 가 자지 않게 붙잡는다 · #6555 배터리 · 덮개
import { reconnectDelayMs } from "./reconnect-delay.js";   // #1865 — 재연결 지연(두 구간)
import {
  listSessionsRaw, killEmptyTmuxServer, sessionDir, sharedRoot,
} from "../terminal/terminal-sessions.js";
import { sweepPsmuxRegistry } from "../terminal/psmux-registry-sweep.js";   // #6728 — 끝난 세션이 남긴 psmux 등록 파일
import { sweepSessionTokenFiles, sessionTokenFileIds, envCarriesSessionToken, sessionTokenPresence } from "../terminal/session-token-file.js";   // #4135 — 죽은 세션의 세션 토큰 파일 정리 · 세션별 신원 보유 보고
import { tmux, tmuxCliEnv } from "../terminal/tmux-exec.js";   // #4135 — pane env 에 세션 신원이 실려 떴는지(세션당 한 번) · #6218 tmux CLI env 의 PATH
import { type AttachSocket } from "../terminal/terminal-pty.js";
// #2600 T1 — 세션을 소유하는 살림과 세션 op 는 **코어 한 곳**이다. 이 파일에 남는 것은 WS 중계 전송뿐.
import { SessionHost } from "../terminal/session-host.js";
import { isSessionOp, runSessionOp } from "../terminal/session-ops.js";
import type { LivelyUser } from "../context.js";
import { sessionPrompts } from "../terminal/terminal-transcript.js";
import { isConfined, probeLocal } from "../terminal/path-jail.js";   // #3668 T1 — 심링크 해소 뒤 봉쇄(게이트웨이 파일 API 와 같은 사양)
import {
  nodeWsUrl, PROTO_VER, NODE_OPS, CLOSE_SELF_NODE, encodeChanFrame, decodeChanFrame, parseMsg,
  selfUpdateBlockedForever, actionCap,
  type GwToNodeMsg, type NodeToGwMsg, type NodeOp, type ReqMsg,
} from "./protocol.js";
import { execSeat } from "./exec-seat.js";   // #6704 — 실행 자리(시도 · 임대 · 이어 열기)
import { nodeSeatHost } from "./exec-host.js";
import { dropSeat } from "./member-files.js";
import { runPack } from "./workspace-jobs.js";
import { keepGuarded } from "./lease-guard.js";
import { seatOp } from "../terminal/local-seats.js";
import { RENEW_MS } from "../agent-runtime/lease-terms.js";
import { statePushKind, pushesStateAfter, singleFlightPush } from "./state-freshness.js";   // #2600 T2 d6 — «봤는데 그대로» 는 침묵이 아니라 박동 · 아웃박스 걸음은 강제 push 면제(#3773)
// 위탁 태스크(P2) — 러너/리소스 샘플러는 중앙(게이트웨이 내장 노드)과 공유(node/tasks.ts).
import { readModelMenus, codexModelsCacheFile } from "../terminal/harness-models.js";   // #5962 — 이 PC 의 codex 가 받아 둔 모델 목록(손으로 적는 카탈로그 대신)
import { sampleResources, detectDocker, detectHarnesses, detectLogins, spawnTaskSession, checkTask, tailTask, spawnActionSession, readActionArtifact, livelyCliPath, NODE_ACTION_KEY_RE, type TaskWatch, type RunTaskInput } from "./tasks.js";
import { provisionProjectRepos, markProvisionPending, type RepoSpec as ProvisionRepoSpec } from "../project/project-provision.js";
import { logger } from "../log.js";
import { freezeExecTopology, nodeChildEnv, tmuxNeedsTenantSlug } from "../exec-topology.js";   // #2599 T2 — 부팅 때 한 번 확정
import { installTenantSlugResolver, tenantSlugIsWellFormed, TENANT_SLUG_SHAPE, TMUX_BIN, HARNESSES, isPsmuxBin } from "../terminal/catalog.js";   // #2600 T2 — 매니지드 세션 호스트는 테넌트가 프로세스에 붙는다 · #4931 레거시 세대 바이너리
import { WorkerHost, WorkerBundleStager, type WorkerStartSpec, type WorkerStopReason } from "../apps/worker-host.js";
import { planNodeMux, ensurePinnedTmux, installedPinnedTmux, muxSocketDir, type MuxInstallDeps } from "./mux-install.js";   // #4931 — tmux 고정판·세대
import { configureMuxGenerations, liveGenerations, muxUnansweredSessionIds, muxDedicatedSessionsAlive, MUX_GENERATIONS_MARK } from "../terminal/mux-generations.js";
import { tmuxPinAssetFor } from "../terminal/mux-pin.js";
import { decodeConsole, envGet, expandWinVars, freshPath, mergeReported, pathDirs, presentBins, regPathValue, setEnvPath, vendorBinDirs } from "./harness-path.js";   // #6218 — 새로 깔린 AI 를 다시 안다
import { LOGIN_POKE_FILE, loginProbeKeys, mergeLogins, nextLoginCheckIn, sameLogins } from "./harness-login.js";   // #6237 — 이 PC 의 AI 로그인을 알린다

const GW_URL = process.env.LIVELY_GATEWAY_URL || "";
const TOPOLOGY = freezeExecTopology();   // #2599 T2 — 노드 진입점에서 토폴로지를 확정한다(이 프로세스는 sessionHost="node")
const TOKEN = TOPOLOGY.nodeToken;
const NODE_ID = process.env.LIVELY_NODE_ID || ""; // 표시용 — 신원은 서버가 토큰으로 특정한다
let workerStateSocket: WebSocket | null = null;
const chatSubscribed = new Set<string>();   // #2439 — 세션마다 한 번만 구독한다(두 번이면 사건이 두 번 올라간다)
const nodeWorkerHost = new WorkerHost({ onSnapshot: (snapshot) => {
  const ws = workerStateSocket;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "workerState", snapshot } satisfies NodeToGwMsg));
} });

/**
 * 노드에서 도는 **대화 런타임의 사건**을 게이트웨이로 올린다 (#2439).
 *
 *  ⚠ 소켓이 없거나 끊겼으면 **조용히 버린다.** 사건은 흐르는 것이고, 붙어 있지 않은 동안의 것을
 *   쌓아 두면 재접속 때 옛 «도는 중» 이 한꺼번에 쏟아진다. 재접속하면 런타임이 스냅샷을 다시 준다.
 *  ⚠ 그렇다고 **승인·선택지까지 버리는 것은 아니다** — 그건 노드의 버스가 쥐고 있고,
 *   게이트웨이가 다시 붙으면 pendingAsks 로 되그린다(runtime-bus 의 그 규약이 여기서도 산다).
 */
let chatEventSocket: WebSocket | null = null;
function pushChatEvent(session: string, ev: unknown): void {
  const ws = chatEventSocket;
  if (ws?.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify({ t: "chatEvent", session, ev } satisfies NodeToGwMsg)); }
    catch { /* 끊겼다 — 다음 사건은 재접속 뒤에 간다 */ }
  }
}

// 도는 번들 자신의 지문(#905 C4) — 키트 kit-version 과 같은 모델: **실행 중인 바이트가 곧 버전**이라
//  사람이 숫자를 올릴 필요도, 빠뜨릴 일도 없다. 게이트웨이가 서빙본 지문과 비교해 이 노드가 최신인지 안다.
//  argv[1] = 이 파일(esbuild 단일 번들 agent.mjs). 읽기 실패는 치명이 아니다 — 그냥 '모름'(null)으로 보고한다.
//  ⚠ null 이면 게이트웨이는 최신 여부를 판정하지 않는다(모르면 안 건드림). agent_ver 가 NULL 로 남던 게 이 과업의 발단이다.
const AGENT_VER: string | null = (() => {
  try {
    const self = process.argv[1];
    if (!self) return null;
    return crypto.createHash("sha256").update(fs.readFileSync(self)).digest("hex").slice(0, 12);
  } catch { return null; }
})();
// ── 자가 갱신(#1713) ─────────────────────────────────────────────────────────────────
// 왜: 런처(launchd KeepAlive · systemd Restart)는 `lively node` CLI 가 아니라 **받아 둔 agent.mjs 를 직접**
//  실행한다 → 재시작해도 번들 pull 이 일어나지 않아 노드가 영원히 옛 바이트로 돈다. 실측(2026-08-14):
//  라이브 노드 4대가 전부 옛 번들이라, 게이트웨이가 지원하는 하네스(antigravity)를 **그 PC 에서만** 못 골랐다
//  (세션 생성이 502 "허용되지 않은 하네스"). 사람이 눈치채기도 어렵다 — 노드는 멀쩡히 '연결됨'이니까.
// 그래서 게이트웨이가 hello 응답(helloOk)으로 서빙 지문을 알려주고, 다르면 여기서 스스로 받아 교체한 뒤
//  종료한다. 런처가 즉시 되살리므로 다음 프로세스는 새 바이트로 뜬다(tmux 세션은 별도 프로세스라 보존된다).
// 안전장치 — 자가 갱신은 잘못 만들면 재시작 스톰이 된다:
//  ① 지문이 같거나 모르면 아무것도 안 한다  ② 받은 바이트를 **해시로 검증**하고 다르면 교체하지 않는다
//  ③ 시도 쿨다운 10분(플래그 mtime) — 서버가 계속 다른 지문을 줘도 재시작이 분당 반복되지 않는다
//  ④ 교체는 임시파일 → rename(원자적). node_modules/node-pty 는 **건드리지 않는다**(네이티브 로드 중 교체 위험).
//  ⑤ **코드 디렉터리에 못 쓰는 배포에서는 아예 하지 않는다** (#3720) — 아래 selfUpdateDisabled.
const SELF_UPDATE_COOLDOWN_MS = 10 * 60 * 1000;
let selfUpdating = false;
/**
 * 이 배포에서 **자가 갱신을 접었나** (#3720).
 *
 * ── 왜 이 스위치가 필요한가 (실측 2026-09-08~09) ──────────────────────────────
 * 매니지드 세션 호스트는 테넌트 uid 로 돌고 코드 디렉터리(`/opt/lvly-sesshost/<slug>`)는 **root 소유**다.
 *  그건 사고가 아니라 **의도**다 — 테넌트 uid 가 자기 실행 코드를 바꿀 수 있으면 격리가 뜻을 잃는다
 *  (#3711 의 판단, #3696 이 소유를 root 로 되돌리며 재확인). 그래서 아래 `tryFlag` 쓰기가 EACCES 로
 *  죽는데, **플래그가 안 써지므로 쿨다운(③)이 영영 안 걸린다** — 재접속마다 다시 시도하고 다시 죽는다.
 *  실측: 그 로그가 24시간에 **25건**. 고쳐지지도 않고 멈추지도 않는, 이 레포가 제일 싫어하는 모양이다.
 *
 * ★ 답은 «권한을 준다» 가 아니라 «**갱신 주체를 옮긴다**» 이다. 이 배포에서 갱신은 설치자(root)가
 *  하고(`deploy/lvly-sesshost-update.timer`), 이 프로세스는 **한 번 말하고 그만둔다.**
 *  ⚠ 그렇다고 **감춰지지는 않는다** — 낡았다는 사실은 `agentVer` 로 계속 게이트웨이에 보고되고,
 *   그게 롤의 되읽기가 보는 값이다. 여기서 접는 것은 «시도» 이지 «보고» 가 아니다.
 */
let selfUpdateDisabled = false;
async function maybeSelfUpdate(latest: string | null | undefined): Promise<void> {
  if (selfUpdating || selfUpdateDisabled || !latest || !AGENT_VER || latest === AGENT_VER) return;
  const self = process.argv[1];
  if (!self) return;
  const tryFlag = `${self}.update-try`;
  try {
    const st = fs.statSync(tryFlag);
    if (Date.now() - st.mtimeMs < SELF_UPDATE_COOLDOWN_MS) return;   // 최근에 시도했다 — 스톰 방지
  } catch { /* 첫 시도 */ }
  selfUpdating = true;
  try {
    try {
      fs.writeFileSync(tryFlag, "");
    } catch (e) {
      //  쓸 수 없는 것이 **권한·파일시스템** 때문이면 다음 연결에도 똑같이 실패한다. 「다시 시도」는
      //   거짓말이므로 하지 않는다 — 접고, 그 사실을 **한 번** 남긴다.
      //  ⚠ 다른 오류(ENOSPC 등)는 일시적일 수 있으니 접지 않고 종전대로 아래 catch 로 흘린다.
      const code = (e as NodeJS.ErrnoException)?.code;
      if (selfUpdateBlockedForever(code)) {
        selfUpdateDisabled = true;
        logger.warn({ have: AGENT_VER, want: latest, dir: path.dirname(self), code },
          "자가 갱신을 접는다 — 코드 디렉터리에 쓸 수 없다(설치자가 갱신하는 배포다). 다시 시도하지 않는다");
        return;
      }
      throw e;
    }
    logger.info({ have: AGENT_VER, want: latest }, "노드 프로그램이 낡았다 — 새 번들을 받는다");
    const res = await fetch(`${GW_URL.replace(/\/$/, "")}/node/agent-bundle`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    if (!res.ok) { logger.warn({ status: res.status }, "번들 다운로드 실패 — 다음 연결에 다시 시도"); return; }
    const tgz = Buffer.from(await res.arrayBuffer());
    const tmpDir = fs.mkdtempSync(path.join(path.dirname(self), ".update-"));
    try {
      const tar = spawnSync("tar", ["-xzf", "-"], { cwd: tmpDir, input: tgz });
      if (tar.status !== 0) { logger.warn({ status: tar.status }, "번들 해제 실패 — 교체하지 않는다"); return; }
      const got = path.join(tmpDir, path.basename(self));
      const ver = crypto.createHash("sha256").update(fs.readFileSync(got)).digest("hex").slice(0, 12);
      if (ver !== latest) { logger.warn({ got: ver, want: latest }, "받은 번들 지문이 다르다 — 교체하지 않는다"); return; }
      //  #4931 — **tmux 세대를 모르는 번들로는 내려가지 않는다**(전용 세대에 세션이 살아 있을 때). 자가 갱신은 지문만 보므로 게이트웨이를
      //   되돌리면 노드도 따라 내려간다. 옛 번들은 기본 소켓만 봐서 전용 세대 세션을 «끝났다» 로 답하고, 화면은 그 세션을 자동 복원해
      //   같은 대화에 하네스가 둘 붙는다. 여기서 멈추면 노드는 지금 번들로 계속 돈다(낡았다는 사실은 agentVer 로 계속 보고된다).
      if ((process.env.LIVELY_LINK_KEY && !fs.readFileSync(got, "utf8").includes(
        process.platform === "win32" ? "workspace-isolation-win-v1" : "workspace-isolation-v1"))
        || !fs.readFileSync(got, "utf8").includes(MUX_GENERATIONS_MARK)
        && await muxDedicatedSessionsAlive({ timeoutMs: 5_000, env: process.env })) {
        logger.warn({ have: AGENT_VER, want: latest },
          "받은 번들은 tmux 세대를 모른다 — 전용 세대(tmux -L lively-mux-*)에 세션이 살아 있어 교체하지 않는다(그 세션들이 끝나면 다음 연결에 받는다)");
        return;
      }
      fs.renameSync(got, self);   // 같은 파일시스템 → 원자적
      logger.info({ ver }, "노드 프로그램 갱신 완료 — 다시 시작한다(런처가 되살린다)");
      setTimeout(() => { void nodeWorkerHost.shutdown().finally(() => process.exit(0)); }, 300); // worker 회수 뒤 런처가 되살린다
    } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  } catch (e) {
    logger.warn({ err: (e as Error)?.message }, "자가 갱신 실패 — 다음 연결에 다시 시도");
  } finally { selfUpdating = false; }
}

if (!GW_URL || !TOKEN) {
  console.error("LIVELY_GATEWAY_URL / LIVELY_NODE_TOKEN 이 필요합니다");
  process.exit(2);
}

// ── 매니지드 세션 호스트 — 이 프로세스가 **어느 테넌트의** 세션을 소유하나 (#2600 T2) ──────
//  멤버 PC 의 노드는 tmux 가 로컬이라 여기 안 걸린다(`tmux={kind:"socket"}`). 걸리는 것은 tmux 가
//  **중계 너머**인 배포 — 매니지드 노드 박스에서 브로커 옆에 서는 세션 호스트다. 그 자리에서 tmux 대상은
//  «그 테넌트의 브로커 소켓» 이고, 코어는 `{slug}` 치환으로 그걸 고른다(`tmuxArgvFor`).
//  ⚠ 슬러그가 요청이 아니라 **프로세스**에 붙는다: 이 프로세스는 테넌트 하나만 본다. 그게 브로커의
//   «소켓 하나 = 테넌트 하나» 를 그대로 복제한 격리이고, T1 이 남긴 불변식(«한 프로세스에 세션 호스트
//   하나»)과도 같은 방향이다 — 여러 테넌트를 한 프로세스에 담으려면 프로세스를 갈라야 한다.
//  ⚠ **부팅에서 선다.** 안 그러면 첫 attach 가 올 때까지 멀쩡해 보이다가 거기서 던진다.
//  ⚠ **형식까지 여기서 본다.** `tenantSlug()` 는 형식을 통과 못 한 값을 «없음»(null)으로 접는데,
//   그러면 슬러그를 실어 줬는데도 attach 에서 «컨텍스트가 필요합니다» 로 던진다 — 부팅 가드를 둔
//   이유가 정확히 그 증상을 없애는 것이라, 비었나만 보면 그 목적이 샌다(공백이 든 값은 치환 뒤
//   `split(/\s+/)` 에서 argv 길이까지 바꾼다).
if (tmuxNeedsTenantSlug(TOPOLOGY.tmux)) {
  const slug = (process.env.LVLY_TENANT_SLUG || "").trim();
  //  `installTenantSlugResolver` 는 **공급**(누가 슬러그를 답하나)이고, 격리는 그 답이 프로세스
  //   수명 내내 상수라는 데서 온다 — 아래처럼 닫힌 값을 돌려주면 요청에 따라 갈릴 자리가 없다.
  if (!slug || !tenantSlugIsWellFormed(slug)) {
    console.error(`이 배포의 tmux 는 테넌트 중계입니다 — LVLY_TENANT_SLUG 가 필요합니다(형식: ${TENANT_SLUG_SHAPE}). 받은 값: ${slug ? JSON.stringify(slug) : "(없음)"}`);
    process.exit(2);
  }
  installTenantSlugResolver(() => slug);
}

// 중앙 세션 호스트는 이미지로 관리한다. 사용자 PC에서만 로컬 코덱스를 선택한다.
let activeNodeCodex: string | undefined;
const checkNodeCodex = codexUpdater({
  gateway: GW_URL,
  local: TOPOLOGY.tmux.kind === "socket" && TOPOLOGY.tmux.socket === null && !TOPOLOGY.hooks.sessionExec,
  home: os.homedir(), root: path.join(process.env.LIVELY_HOME || os.homedir(), ".lively", "node-codex"),
  env: process.env,
  idle: async () => !(await listSessionsRaw({ strict: true })).length && !muxUnansweredSessionIds().size,
  select: (bin, version) => { selectNodeCodex(bin); activeNodeCodex = version; },
  report: (version) => logger.info({ version }, "중앙 검증을 마친 코덱스를 새 노드 세션에 적용"),
  failed: (err) => logger.warn({ err: (err as Error).message }, "코덱스 갱신 실패 — 기존 설치를 유지하고 5분 뒤 재시도"),
});

const STATE_PUSH_MS = 3_000;
// 재연결 지연은 reconnect-delay.ts 가 계산한다(#1865) — 왜 두 구간(촘촘/느슨)으로 갈랐는지는 그 파일 머리말.
//  ⚠ 상수를 여기 다시 두지 마라: 종전엔 여기 하나뿐이라 '재배포 직후'와 '오래 죽어 있음'을 같은 곡선으로 다뤘고,
//   그래서 게이트웨이가 살아난 뒤에도 노드가 8~16초를 더 기다렸다.

// 세션 호스트(#2600 T1) — attach 를 소유하는 살림은 attach 워커와 **같은 모듈**이다.
//  ⚠ 이름을 `attachHost` 로 둔 이유: 토폴로지 필드 `execTopology().sessionHost` 는 «세션이 **어디서**
//   도나»(`"node"|"local"|"relay"`)를 뜻해서, 같은 낱말을 이 객체에도 쓰면 한 파일에서 두 뜻이 된다. 이 파일에 남는 것은
//  전송(아래 ChanSocket · open/ctl/close)뿐이다. 수명은 토폴로지가 정한다: 이 프로세스는 `sessionHost="node"`
//  라 `resident` 로 파생돼 유휴 자진 종료가 안 걸린다(노드 데몬은 붙은 세션이 없어도 지시를 기다려야 한다).
//  누수 지표 보고(onStat)도 안 건다 — 그건 게이트웨이가 자기 워커를 합산하는 통로다(#687).
const attachHost = new SessionHost();

// ── attach 채널 어댑터 — 게이트웨이행 단일 WSS 위의 가상 채널을 AttachSocket 으로 위장해
//    terminal-pty.attachSession(tmux -CC · 큐잉 · 정리)을 그대로 재사용한다. ──
class ChanSocket implements AttachSocket {
  private listeners = new Map<string, Array<(...args: any[]) => void>>();
  private closed = false;
  constructor(private readonly ws: WebSocket, private readonly chan: number, private readonly onGone: (chan: number) => void) {}
  send(data: Buffer | string): void {
    if (this.closed) return;
    // attachSession 은 raw Buffer(pty 출력)만 send 한다 — 채널 프레임으로 감싸 무디코드 릴레이.
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    try { this.ws.send(encodeChanFrame(this.chan, buf)); } catch { /* 게이트웨이 끊김 — close 에서 정리 */ }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.ws.send(JSON.stringify({ t: "close", chan: this.chan } satisfies NodeToGwMsg)); } catch { /* noop */ }
    this.emit("close");
    this.onGone(this.chan);
  }
  on(event: string, listener: (...args: any[]) => void): void {
    const arr = this.listeners.get(event) ?? [];
    arr.push(listener);
    this.listeners.set(event, arr);
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) { try { fn(...args); } catch { /* listener 오류는 채널만 */ } }
  }
  // 게이트웨이발 제어(ctl)/종료(close) 주입.
  feedControl(m: Record<string, unknown>): void { this.emit("message", JSON.stringify(m)); }
  feedClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close"); // attachSession cleanup(term.kill) 경로
    this.onGone(this.chan);
  }
}

// ── 노드 작업 능력(#6097) — 이 PC 의 kit 이 아는 등록 작업을 `action:<key>@<v>` 로 선언한다. kit 은 번들과 따로(세션 시작 때
//  self-update · `lively update`) 갱신되므로 hello 한 번으로 끝내지 않고 10분마다 다시 보고, 달라지면 capsUpdate 로 알린다.
//  **절대경로**로 부른다 — 에이전트 PATH 와 판의 `sh -lc` PATH 가 다를 수 있다(cmd-node · tasks). 못 부르면 빈 목록(= 작업 모름).
let actionCaps: string[] = [];
async function probeActionCaps(): Promise<string[]> {
  //  윈도우는 노드 작업을 하지 않는다(kit 의 --list 도 비어 온다 — 작업 중 판정을 못 한다). 묻지도 않는다.
  if (process.platform === "win32") return [];
  return new Promise((resolve) => {
    import("node:child_process").then(({ execFile }) => {
      execFile(livelyCliPath(), ["node-action", "--list", "--json"], { timeout: 15_000, maxBuffer: 256 * 1024 }, (err, stdout) => {
        if (err) return resolve([]);
        try {
          const j = JSON.parse(String(stdout).trim().split("\n").pop() || "{}") as { actions?: Array<{ key?: unknown; versions?: unknown }> };
          const out: string[] = [];
          for (const a of j.actions ?? []) {
            const key = typeof a?.key === "string" ? a.key : "";
            if (!NODE_ACTION_KEY_RE.test(key) || !Array.isArray(a.versions)) continue;
            for (const v of a.versions) if (Number.isInteger(v) && v > 0) out.push(actionCap(key, v));
          }
          resolve(out.sort());
        } catch { resolve([]); }
      });
    }).catch(() => resolve([]));
  });
}
const ACTION_CAPS_RECHECK_MS = 10 * 60_000;

// 위탁 태스크 감시 목록(P2) — 상태 push 주기에 exit 파일을 확인해 taskdone 을 보고한다.
//  에이전트 재시작 시 비워지지만, 게이트웨이가 재연결 때 watchTask 로 재장전한다(복구 경로).
const trackedTasks = new Map<number, TaskWatch>();

// ── 프로젝트 provision 백그라운드 작업(#905 C4) — projectId 로 키잉. clone 은 분 단위라 RPC 로 못 기다린다. ──
//  provision op 는 여기 등록만 하고 즉답 → 게이트웨이가 provisionStatus 로 폴링. 멱등: 이미 있는 클론/워크트리는
//  재사용이라 재시작(맵 소실) 후 재-provision 도 안전하고 빠르다.
type ProvisionJob = { state: "running" | "done" | "error"; result?: unknown; error?: string; at: number };
const provisionJobs = new Map<number, ProvisionJob>();
const PROVISION_JOB_TTL_MS = 60 * 60 * 1000;   // done/error 는 1시간 뒤 정리(맵 무한증식 방지 — 프로젝트 수는 적다)

const workerBundleStages = new WorkerBundleStager();

// started:true = 새로 시작 · false = 이미 진행 중이라 이 요청 specs 를 안 받음(coalesce). 게이트웨이가 이 구분을 로그에 쓴다.
async function startProvision(args: Record<string, unknown>): Promise<{ started: boolean }> {
  const projectId = Number(args.projectId);
  const folder = String(args.folder ?? "");
  const specs = Array.isArray(args.specs) ? args.specs as ProvisionRepoSpec[] : [];
  const memberId = args.memberId ? String(args.memberId) : null;
  if (!projectId || !folder) throw new Error("provision: projectId·folder 필수");
  // 정리 — 오래된 종료 작업 제거.
  for (const [k, j] of provisionJobs) if (j.state !== "running" && Date.now() - j.at > PROVISION_JOB_TTL_MS) provisionJobs.delete(k);
  const cur = provisionJobs.get(projectId);
  // 🔴 started:false = 이미 돌고 있어 **이 요청의 specs 를 안 받았다**(coalesce). 게이트웨이가 로그로 알 수 있게 구분한다
  //  (항상 true 면 "다른 specs 로 조용히 끝남"을 아무도 모른다).
  if (cur?.state === "running") return { started: false };   // 진행 중이면 중복 시작 안 함(idempotent)
  // ⚠ 순서 보장(#1180) — 게이트웨이는 이 응답 직후 세션을 연다. '준비 중' 마커를 먼저 확정해야 그 세션의
  //  프리로드가 "받는 중"을 본다(중앙 startProjectProvision 과 같은 규율).
  await markProvisionPending(projectId, folder, specs).catch(() => { /* 마커 실패가 provision 을 막지 않는다 */ });
  const job: ProvisionJob = { state: "running", at: Date.now() };
  provisionJobs.set(projectId, job);
  // 백그라운드 실행 — await 하지 않는다(즉답). 결과/실패를 job 에 적어 폴링이 회수한다.
  //  failOpen(#1155) — 레포 하나 못 받았다고 세션 자체를 못 열면 사람이 그 자리에서 고칠 기회조차 없다. 실패는
  //   이 노드의 프로젝트 마커(repos_failed)에 남고, 그 폴더에서 뜨는 세션의 프리로드 훅이 AI 에게 알린다.
  void provisionProjectRepos(projectId, folder, specs, { clone: args.clone !== false, memberId, failOpen: true })
    .then((result) => { job.state = "done"; job.result = result; job.at = Date.now(); })
    .catch((e) => { job.state = "error"; job.error = e instanceof Error ? e.message : String(e); job.at = Date.now(); });
  return { started: true };
}

function provisionStatus(projectId: number): ProvisionJob & { known: boolean } {
  const j = provisionJobs.get(projectId);
  //  맵에 없음 = 이 노드가 재시작됐거나 애초에 안 받음 → known:false 로 알려 게이트웨이가 재-provision 하게 한다.
  if (!j) return { known: false, state: "error", error: "no-provision-job", at: 0 };
  return { known: true, ...j };
}

// 세션 작업폴더(@box_dir) 기준 안전 경로(#875) — .. 탈출 거부. requireSub 면 base 자체(빈 경로)는 파일 op 대상 불가로 거부.
// ⚠ 여기는 **tmux 가 유일한 진실**이다 — 게이트웨이 쪽은 desired(DB) 우선으로 바뀌었지만(session-desired.ts),
//  노드에는 DB 가 없다(설계: 노드에 DB 자격을 주지 않는다). resolveSessionDir 로 "통일"하지 마라 — 노드에서 그건 못 돈다.
async function nodeSessionAbs(id: string, sub: string, requireSub = false): Promise<{ base: string; abs: string }> {
  const base = path.resolve(await sessionDir(id));
  const rel = String(sub || "").replace(/^[/\\]+/, "");
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error("허용 경로를 벗어났습니다");
  if (requireSub && (rel === "" || abs === base)) throw new Error("경로가 필요합니다");
  //  글자 판정만으로는 심링크를 못 접는다(#3668 T1) — 게이트웨이 파일 API 와 **같은 사양**으로 해소 뒤 다시 본다.
  //  노드는 멤버 본인 머신이라 해소도 로컬 fs 로 한다(격리 uid 가 없다).
  if (!(await isConfined(base, abs, probeLocal))) throw new Error("허용 경로를 벗어났습니다");
  return { base, abs };
}

// ── #6704 실행 자리 — 시도 · 임대 · 멈춤 · 이어 열기(exec-seat 머리말) ──
const seat = execSeat(nodeSeatHost);
/** 새로 맡은 시도의 첫 갱신을 다음 주기까지 미루지 않는다. 지금 붙어 있는 연결이 건다. */
let renewSoon: (() => void) | null = null;
/** 임대를 맡은 세션이 있나. 있으면 끊긴 뒤에 다시 붙기를 서두른다. */
let holding = false;
async function runExec(args: Record<string, unknown>): Promise<unknown> {
  const user = (args.user ?? {}) as LivelyUser;
  switch (args.op) {
    case "adopt": { const r = await seat.adopt(args); if (r.ok) renewSoon?.(); return r; }
    case "prepareTransfer": return seat.prepareTransfer(args);
    case "resume": return seat.resume(args);
    case "read": return seat.read(args);
    case "stop": return seat.stop(args);
    case "put": return seat.put(args);
    case "commit": return seat.commit(args, user);
    case "start": { const r = await seat.start(args, user); if (r.state === "running") renewSoon?.(); return r; }
    case "observe": { const r = await seat.observe(args); return r.state === "running" ? { ...r, dir: await sessionDir(String(args.session)).catch(() => null) } : r; }
    case "files": case "filesStatus": return runPack(args.op, args, seat.files);
    case "release": await dropSeat(args); return seatOp(args.op, args);
    case "capabilities": case "reserve": return seatOp(args.op, args);
    default: throw new Error(`exec: 모르는 연산 ${String(args.op)}`);
  }
}

// ── ops 디스패치 — 게이트웨이가 이미 정책(소유·초대 검증)을 끝냈다는 전제의 기계적 실행. ──
//  user 는 게이트웨이가 넘긴 신원 그대로 tmux 메타(@box_owner)·소유자 확인(assertManage)에 쓰인다.
//
//  ★ #2600 T1 — **세션 op 는 여기서 구현하지 않는다.** `terminal/session-ops.ts` 한 곳이 갖고, 이 파일은
//   봉투를 그대로 넘기는 전송 어댑터다. 아래 남은 case 들은 노드 전용(그 PC 의 파일·위탁 태스크·앱 워커·
//   provision·대화 런타임)이라 세션 호스트의 몫이 아니다.
/** #6707 고객 기기의 게스트면 파일과 대화를 그 사람의 파일 도우미로 다룬다. 못 하는 연산은 서버에 알리지 않고, 와도 하지 않는다. */
const guest = guestMember() ? guestFiles() : null;
const nodeOps: readonly NodeOp[] = guest ? guestOps(NODE_OPS) : NODE_OPS.filter((o) => o !== "lendLogin");   // 보통 노드는 그 컴퓨터의 로그인을 쓴다
/** 로그인 파일이 바뀌었다 — 붙어 있으면 곧바로 다시 재서 알린다. */
let loginsChanged: () => void = () => { /* 붙으면 스스로 잰다 */ };
async function runOp(op: string, args: Record<string, unknown>, pcAi: ReturnType<typeof pcAiJobs>, memberAi: ReturnType<typeof memberAiJobs>): Promise<unknown> {
  const atGuest = guest?.ops[op as NodeOp];
  if (atGuest) return atGuest(args);
  if (guest && !nodeOps.includes(op as NodeOp)) throw new Error(`unknown op: ${op}`);
  if (guest && op === "list") return (await listSessionsRaw()).filter((s) => !isGuestSeat(s));   // 로그인에 쓰는 임시 자리는 보고할 때처럼 뺀다
  if (isSessionOp(op)) return runSessionOp(op, args);
  switch (op) {
    case "setKeepAwake": return changeKeepAwake(args.mode);
    //  #6745 — 중앙에서 빌린 로그인을 둔다. 게스트만 할 줄 안다고 알린다(nodeOps). 보통 노드에 와도 그 컴퓨터의 로그인을 건드리지 않는다.
    case "lendLogin": { if (!guest) throw new Error(`unknown op: ${op}`); const r = await lendLogin(args); loginsChanged(); return r; }
    case "pcAi": return args.action === "identity" && (args.ai === "claude" || args.ai === "codex")
      ? { identity: guestMember() ? null : await pcAccountIdentity(args.ai, nodeChildEnv()) } : pcAi.handle(args);
    case "pcAiMember": return memberAi.handle(args);
    case "stageWorkerChunk": return workerBundleStages.stage(args);
    case "startWorker": {
      const runId = String(args.runId ?? "");
      const codeHash = String(args.codeHash ?? "");
      const spec: WorkerStartSpec = {
        runId, appId: String(args.appId ?? ""), instanceId: String(args.instanceId ?? ""),
        entry: String(args.entry ?? ""), code: workerBundleStages.take(runId, codeHash), codeHash,
        memoryMb: Number(args.memoryMb), idleTimeoutSec: Number(args.idleTimeoutSec),
        allowedHosts: Array.isArray(args.allowedHosts) ? args.allowedHosts.map(String) : [],
        selfHosts: Array.isArray(args.selfHosts) ? args.selfHosts.map(String) : [],
        // 조직 예산(#1780 Stage B) — 구 게이트웨이는 이 필드를 안 보내므로 부재 시 0(감시 끔)이다.
        //  숫자가 아니면 0으로 접는다: 감시를 못 켜는 것이 멀쩡한 worker 를 잘못된 값으로 죽이는 것보다 낫다.
        cpuPercentMax: Number.isFinite(Number(args.cpuPercentMax)) ? Math.max(0, Number(args.cpuPercentMax)) : 0,
        maxWallSec: Number.isFinite(Number(args.maxWallSec)) ? Math.max(0, Number(args.maxWallSec)) : 0,
      };
      return nodeWorkerHost.start(spec);
    }
    case "workerStatus": return nodeWorkerHost.status(String(args.runId ?? ""));
    case "stopWorker": {
      const runId = String(args.runId ?? "");
      workerBundleStages.delete(runId);
      return nodeWorkerHost.stop(runId, String(args.reason ?? "explicit") as WorkerStopReason);
    }
    case "runTask": {
      const input = args as unknown as RunTaskInput;
      //  #4012 T5 — 구 게이트웨이는 주소를 안 싣는다. 그때는 **이 노드가 붙어 있는 게이트웨이**가 곧 이 위탁을 낸
      //   곳이므로 그 주소를 쓴다(로컬 `~/.lively/gateway-url` 로 흘러 남의 워크스페이스에 붙지 않게).
      if (!input.gatewayUrl && GW_URL) input.gatewayUrl = GW_URL;
      const r = await spawnTaskSession(input);
      // 노드가 받는 runTask 는 **위탁뿐**이고 그 id 는 org_task 의 숫자다(리브 대화 턴은 이 op 를 안 탄다 —
      //  게이트웨이 로컬에서 spawnTaskSession 을 직접 부른다). 추적 맵은 그 숫자 계약 위에 있으므로 여기서 좁힌다.
      const taskId = Number(input.taskId);
      trackedTasks.set(taskId, { taskId, sessionId: r.sessionId, taskDir: r.taskDir, harness: input.harness });   // #1710 — 결과 스키마가 하네스별이라함께 들고 있어야 요약을 뽑는다
      return r;
    }
    case "watchTask": {
      const w = { taskId: Number(args.taskId), sessionId: String(args.sessionId), taskDir: String(args.taskDir), harness: args.harness ? String(args.harness) : undefined };   // #1710
      if (w.taskId && w.taskDir) trackedTasks.set(w.taskId, w);
      return { ok: true };
    }
    case "tailTask": return tailTask(String(args.taskDir), Number(args.from) || 0);
    //  #6097 노드 작업 — 등록 작업을 tmux 판으로 띄운다(위탁과 같은 종결 계약 · trackedTasks → taskdone).
    //   kit 이 그 작업을 모르면(갱신 지연) 한 번 다시 묻고, 그래도 모르면 `kit_outdated:` 로 던진다 — 게이트웨이가 즉시 실패로 닫고
    //   노드 줄에 «lively update 필요» 를 띄운다.
    case "runAction": {
      const action = String(args.action ?? "");
      const taskId = Number(args.taskId);
      const knows = () => actionCaps.some((c) => c.startsWith(`action:${action}@`));
      if (!knows()) { actionCaps = await probeActionCaps(); }
      if (!knows()) throw new Error(`kit_outdated: 이 컴퓨터의 lively 가 노드 작업 ${action} 을 모릅니다 — lively update`);
      const params = args.params && typeof args.params === "object" ? args.params as Record<string, unknown> : {};
      //  이 노드에 배정돼 도는 위탁의 폴더 — 러너가 작업 중으로 본다(위탁 워크트리의 바로 위 폴더 = 작업 폴더의 할아버지).
      const openTaskDirs = [...trackedTasks.values()].flatMap((w) => (w.taskDir ? [w.taskDir, path.dirname(path.dirname(w.taskDir))] : []));
      const r = await spawnActionSession({
        user: args.user as LivelyUser, taskId, action, params, openTaskDirs,
        gatewayUrl: typeof args.gatewayUrl === "string" ? args.gatewayUrl : GW_URL, tenantSlug: typeof args.tenantSlug === "string" ? args.tenantSlug : null,
      });
      trackedTasks.set(taskId, { taskId, sessionId: r.sessionId, taskDir: r.taskDir, harness: "action" });
      return r;
    }
    //  #6667 에이전트의 작업 — 게이트웨이가 «이 컴퓨터에서» 라고 정한 실행. 판이 스스로 게이트웨이에 말하므로 여기서 지켜보지 않는다.
    case "runJob": {
      const input = { jobId: Number(args.jobId), sessionId: String(args.sessionId ?? ""), boot: String(args.boot ?? ""), gatewayUrl: String(args.gatewayUrl || GW_URL), workspace: typeof args.workspace === "string" ? args.workspace : null,
        agentKey: String(args.agentKey ?? ""), conversation: typeof args.conversation === "string" ? args.conversation : null };
      if (guest) return (await import("./guest-job.js")).spawnGuestJob(input);   // #6707 격리 실행에서는 작업 컨테이너로 돈다
      return (await import("./job-pane.js")).spawnJobPane(input);
    }
    //  #6704 — 세션을 다른 컴퓨터로 옮기거나 이 컴퓨터가 끊겼을 때 멈추는 연산(exec@1). 판정은 게이트웨이, 여기는 실행만 한다.
    case "exec": return runExec(args);
    case "stopJob": { if (guest) return (await import("./guest-job.js")).stopGuestJob(String(args.sessionId ?? "")); const { stopJobPane } = await import("./job-pane.js"); return stopJobPane(String(args.sessionId ?? "")); }
    case "actionArtifact": return { content: await readActionArtifact(String(args.action ?? ""), Number(args.taskId), String(args.name ?? "")) };
    // 프로젝트 레포 provision(#905 C4) — clone 은 RPC 15s 를 넘기므로 **백그라운드로 시작만 하고 즉답**한다.
    //  게이트웨이가 provisionStatus 로 폴링해 완료를 기다린다. 게이트웨이가 레지스트리 git_url·자격을 spec.inject 로
    //  실어 보내므로(노드엔 DB 없음) provisionProjectRepos 가 그대로 돈다 — 경로모델(PROJECT_SHARED_BASE·
    //  confineToWorkspace·assertDiskWritable)은 노드 자기 workspace 기준으로 동작한다.
    case "provision": return startProvision(args);
    case "provisionStatus": return provisionStatus(Number(args.projectId));
    //  ★ #2439 — **노드에서 대화 런타임을 돌린다.** 그 세션의 tmux 가 여기 있으니 런타임도 여기서
    //   돌아야 승인·선택지·작업 목록이 생긴다. 사건은 chatEvent 로 게이트웨이에 올라가고,
    //   게이트웨이는 그것을 자기 버스에 흘린다 — 화면·SSE 는 한 줄도 안 바뀐다.
    case "chatSend": {
      const id = String(args.id ?? "");
      const text = String(args.text ?? "");
      if (!id || !text.trim()) return { ok: false, error: "세션 id 와 보낼 내용이 필요합니다" };
      const { onSessionEvent } = await import("../terminal/harness-io/runtime-bus.js");
      //  구독은 **세션마다 한 번**만 건다(같은 세션에 두 번 걸면 사건이 두 번 올라간다).
      if (!chatSubscribed.has(id)) {
        chatSubscribed.add(id);
        onSessionEvent(id, (ev) => pushChatEvent(id, ev));
      }
      const { deliverChatOnNode } = await import("./chat-on-node.js");
      return await deliverChatOnNode(id, text, String(args.harness || ""));
    }
    //  ★ 그 런타임에 걸린 물음에 답한다 — chatSend 의 짝. 갈리면 «카드는 뜨는데 눌러도 안 가는» 상태가 된다.
    case "chatAnswer": {
      const { answer } = await import("../terminal/harness-io/runtime-bus.js");
      const ok = answer(String(args.id ?? ""), String(args.askId ?? ""), args.value);
      return { ok, stale: !ok };
    }
    // #5043 — 원격 PC 하네스 종료 규칙의 한 걸음(화면·키·작업 판정·직접 붙은 클라이언트·한도 대기·안 본 결과). 판정은 게이트웨이가 한다.
    //  하네스에 넣는 키는 질문 탭 넘기기(→) 하나뿐이다(stop-step.ts STOP_STEP_KEYS) — 그 밖의 입력·셸은 이 걸음에 없다.
    case "stopStep": {
      const { runStopStep } = await import("./stop-step.js");
      return runStopStep(args);
    }
    // #6089 — 기록만 남은 대화를 이 PC 에서 이어 열어도 되나(파일 · 실행 중 · 좌표 · 폴더). 읽기만 한다 — 판정은 게이트웨이.
    case "convProbe": {
      const { runConvProbe } = await import("./conv-probe.js");
      return runConvProbe((args.user ?? {}) as LivelyUser, args);
    }
    // 실제 답은 이 노드의 하네스 대화 파일에 남는다. 게이트웨이가 보관한 threadId만 받고, session id를
    // 이 노드의 tmux 메타와 다시 결합해 제한 청크를 돌려준다 — 사용자 입력 경로나 셸은 이 표면에 없다(#3982·#3870).
    case "chatTranscript":
    case "chatTranscriptStored": {
      const id = String(args.id ?? "");
      const { readLocalSessionTranscriptChunk, storedTranscriptSession } = await import("./local-chat-transcript.js");
      const session = op === "chatTranscriptStored" ? storedTranscriptSession(args.session)
        : (await listSessionsRaw({ strict: true })).find((s) => s.id === id);
      return readLocalSessionTranscriptChunk(
        session,
        String(args.threadId ?? ""),
        Number(args.offset) || 0,
        Number(args.len) || 0,
        guest?.transcripts,
      );
    }
    // 노드 세션 파일 릴레이(#875) — @box_dir 봉쇄(.. 탈출 거부). 노드는 멤버 본인 머신(단일 유저)이라 OS-유저 격리 없이
    //  plain fs. 인가는 게이트웨이(nodeCanAttach)가 이미 끝냈다는 전제(F7 — runOp 는 기계적 실행만).
    case "fsLs": {
      const { base, abs } = await nodeSessionAbs(String(args.id), String(args.sub ?? ""));
      let ents; try { ents = await fsp.readdir(abs, { withFileTypes: true }); } catch { throw new Error("디렉터리 없음"); }
      // 심링크는 **따라가서** 실효 종류를 정한다(#1744 — 게이트웨이 terminal-files.readDirItems 와 같은 규칙).
      //  dirent.isDirectory() 는 링크에 언제나 false 라, 그대로 두면 폴더 링크(./project 등)가 '파일'로 나와 탐색기가 못 들어간다.
      const items: Array<{ name: string; type: "dir" | "file"; size: number; link?: boolean; linkTarget?: string }> = [];
      for (const e of ents) {
        if (e.name.startsWith(".")) continue;
        const link = e.isSymbolicLink();
        const full = path.join(abs, e.name);
        let isDir = e.isDirectory(); let size = 0; let linkTarget = "";
        try { const st = await fsp.stat(full); if (link) isDir = st.isDirectory(); if (!isDir) size = st.size; } catch { /* 끊어진 링크 — 아는 만큼만 */ }
        if (link) { try { linkTarget = await fsp.readlink(full); } catch { /* 목적지 생략 */ } }
        items.push({ name: e.name, type: isDir ? "dir" : "file", size, ...(link ? { link: true, linkTarget } : {}) });
      }
      items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
      const rel = path.relative(base, abs);
      //  root = 세션 작업폴더의 절대경로(#6694) — 붙여넣은 파일의 경로를 다 올리기 전에 입력창에 넣으려면 게이트웨이가 미리 알아야 한다(upload-root).
      return { path: rel, parent: rel ? (path.dirname(rel) === "." ? "" : path.dirname(rel)) : null, items, root: base };
    }
    case "fsRead": { // len=0 → stat만(크기 프리체크). 아니면 offset 부터 len 바이트 base64.
      const { abs } = await nodeSessionAbs(String(args.id), String(args.path ?? ""), true);
      let st; try { st = await fsp.stat(abs); } catch { throw new Error("파일 없음"); }
      if (!st.isFile()) throw new Error("파일이 아닙니다");
      const len = Number(args.len) || 0, offset = Number(args.offset) || 0;
      if (len === 0) return { size: st.size, eof: st.size === 0, data: "" };
      const fh = await fsp.open(abs, "r");
      try {
        const want = Math.min(len, Math.max(0, st.size - offset));
        const buf = Buffer.alloc(want);
        const { bytesRead } = want > 0 ? await fh.read(buf, 0, want, offset) : { bytesRead: 0 };
        return { size: st.size, data: buf.subarray(0, bytesRead).toString("base64"), eof: offset + bytesRead >= st.size };
      } finally { await fh.close(); }
    }
    case "fsWrite": { // 순차 청크 — offset 0=truncate write, >0=append.
      const { abs } = await nodeSessionAbs(String(args.id), String(args.path ?? ""), true);
      const buf = Buffer.from(String(args.data ?? ""), "base64");
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      if ((Number(args.offset) || 0) === 0) await fsp.writeFile(abs, buf); else await fsp.appendFile(abs, buf);
      return { ok: true, path: abs };
    }
    case "fsMkdir": {
      const { abs } = await nodeSessionAbs(String(args.id), String(args.sub ?? ""), true);
      await fsp.mkdir(abs, { recursive: true });
      return { ok: true };
    }
    case "prompts": // '내 질문'(#875 ③) — 노드 세션의 tmux 트랜스크립트에서 사용자 프롬프트 추출(노드 로컬 ~/.claude 등).
      return sessionPrompts(await sessionDir(String(args.id)), undefined, guest?.promptFiles);
    default: throw new Error(`unknown op: ${op}`);
  }
}

// ── 새로 깔린 AI 를 다시 안다 (#6218) — 판정은 harness-path.ts(순수), 여기는 배선 ─────────────────────────────────
//  노드는 붙을 때(hello) 한 번만 «띄울 수 있는 AI» 를 알렸다. 앱의 처음 설정은 노드를 먼저 켜고 AI 를 나중에 까므로 그 목록이
//   «셸만» 으로 굳어, 홈이 이 컴퓨터를 «AI를 못 찾음» 으로 잠그고 «자동» 을 중앙으로 풀었다(원준 2026-12-14 윈도우 실측).
//  그래서 ① 뜰 때 · 붙을 때 PATH 를 다시 만들고(윈도우 = 레지스트리 다시 읽기 + 설치 자리) ② 붙어 있는 동안 아직 못 찾은 AI 의 실행 파일이
//   설치 자리에 나타나는지 15초마다 보고(파일 확인 — 띄우지 않는다), 나타나면 PATH 를 다시 만들고 `--version` 으로 재서 알린다.
//   설치 자리 밖(npm · winget 등)으로 깔린 것은 5분마다 PATH 를 다시 만들어 못 찾은 것만 다시 잰다.
const execFileAsync = promisify(execFile);
const HARNESS_RECHECK_MS = 15_000;
const HARNESS_FULL_RECHECK_MS = 5 * 60_000;
/** 실행 파일은 보이는데 `--version` 이 아직 안 되는 AI 를 몇 번까지 15초 간격으로 다시 재나 — 설치기가 쓰는 도중이거나 백신이 붙잡고 있을 수 있다.
 *  넘으면 5분 판에 맡긴다(고장 난 설치 하나로 15초마다 프로세스를 띄우지 않는다). */
const HARNESS_BIN_TRIES = 4;
const REG_EXE = path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "reg.exe");

/** 레지스트리의 PATH 한 칸 — 못 읽으면 null. reg.exe 는 System32 절대경로로 부른다(빈약한 PATH 에서도 잡히고, 맨 이름이면 현재 폴더부터 뒤진다). */
async function readRegistryPath(hive: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(REG_EXE, ["query", hive, "/v", "Path"], { encoding: "buffer", timeout: 8000, windowsHide: true });
    const v = regPathValue(decodeConsole(stdout));
    return v === null ? null : expandWinVars(v, process.env);
  } catch { return null; }
}

/**
 * 이 프로세스의 PATH 를 다시 만든다 — 바뀌었으면 참. 바꾼 값은 tmux CLI env(한 벌 — tmux-exec tmuxCliEnv)에도 넣는다:
 *  pane 은 tmux 서버의 PATH 로 하네스를 찾고(sessions.ts killEmptyTmuxServer 머리말), 그 서버는 처음 띄운 tmux CLI 의 env 를 물려받는다.
 *  ⚠ 떠 있는 서버(세션이 있는)의 PATH 는 못 바꾼다 — 빈 서버만 내려 다음 새 세션이 새 PATH 로 서버를 띄우게 한다(부르는 쪽).
 */
async function applyFreshPath(why: string): Promise<boolean> {
  const platform = process.platform;
  const current = envGet(process.env, "PATH", platform) ?? "";
  const [machine, user] = platform === "win32"
    ? await Promise.all([
      readRegistryPath("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"),
      readRegistryPath("HKCU\\Environment"),
    ])
    : [null, null];
  const next = freshPath({ current, machine, user, vendor: vendorBinDirs(os.homedir(), process.env, platform), exists: fs.existsSync, platform });
  if (!next || next === current) return false;
  process.env.PATH = next;   // 윈도우의 process.env 는 대소문자를 가리지 않는다 — `Path` 가 바뀐다
  setEnvPath(tmuxCliEnv(), next, platform);
  const before = new Set(pathDirs(current, platform));
  logger.info({ why, added: pathDirs(next, platform).filter((d) => !before.has(d)) }, "PATH 를 다시 만들었다 — 새로 깔린 AI 를 찾고 세션에서 띄울 수 있게");
  return true;
}

let attempt = 0;

/** 세션 id → pane env 에 세션 신원이 실려 떴나(#4135). 세션 수명 동안 안 바뀌므로 한 번만 묻는다. 재연결해도 유지한다. */
const envTokenKnown = new Map<string, boolean>();
const ENV_PROBE_PER_TICK = 6;
let envProbing = false;   // pane env 를 묻는 판이 돌고 있나 — 겹치는 판은 새로 묻지 않는다
function connect(): void {
  const url = nodeWsUrl(GW_URL);
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${TOKEN}` }, handshakeTimeout: 10_000 });
  const chans = new Map<number, ChanSocket>();
  let pusher: NodeJS.Timeout | null = null;
  let modelsWatch: NodeJS.Timeout | null = null;   // #5962 — 모델 목록 파일이 바뀌면 다시 보고한다
  let actionCapsWatch: NodeJS.Timeout | null = null;   // #6097 — kit 의 노드 작업 능력이 바뀌면 다시 알린다
  let connected = false;
  let harnessWatch: NodeJS.Timeout | null = null;   // #6218 — 붙은 뒤 새로 깔린 AI 를 알린다
  let reported: string[] = [];                       // 이 연결에서 게이트웨이에 알린 AI 목록(hello · harnesses)
  const binTries = new Map<string, number>();        // 실행 파일은 보이는데 아직 못 잰 AI → 다시 잰 횟수
  let lastFullCheck = 0;
  let harnessChecking = false;
  //  #6237 — 이 PC 의 AI 로그인(harness-login.ts 머리말). 알린 표 · AI 마다 다음에 잴 시각 · 이어서 «로그인 전 · 모름» 이었던 횟수.
  let loginsReported: Record<string, boolean> = {};
  const loginNext = new Map<string, number>();
  const loginMisses = new Map<string, number>();
  let loginChecking = false;
  let loginRevision = 0;
  //  앱이 이 PC 의 AI 를 깔았거나 로그인했다고 알리는 파일 — 바뀐 시각만 본다(내용은 읽지 않는다).
  const loginPokeFile = path.join(process.env.LIVELY_HOME || os.homedir(), ".lively", LOGIN_POKE_FILE);
  let loginPokeOn = false;
  let lastPushed = "";
  // 링크 생존 감시(#1541 · link-liveness.ts 머리말) — 게이트웨이는 10초마다 ping 한다. 그게(또는 어떤 메시지든) LINK_STALE_MS
  //  동안 안 오면 **우리가 먼저 끊는다**(terminate → close → 아래 teardown 의 재연결). 안 그러면 PC 절전 뒤 소켓이
  //  '연결됨' 인 채 영영 남아 게이트웨이엔 오프라인, 앱엔 실행 중, 런처는 살아 있으니 안 살리는 좀비가 된다(실측: 나흘).
  let lastBeat = Date.now();
  let watch: NodeJS.Timeout | null = null;
  ws.on("ping", () => { lastBeat = Date.now(); });
  ws.on("pong", () => { lastBeat = Date.now(); });

  // ── 세션별 신원 보유(#4135, 2026-09-28) ──────────────────────────────────────
  //  파일은 매 판 readdir 한 번. pane env 는 세션이 뜰 때 정해져 안 바뀌므로 **세션당 한 번만** 묻고 기억한다
  //  (3초마다 세션 수만큼 tmux 를 부르지 않는다 — 한 판에 새로 묻는 것은 ENV_PROBE_PER_TICK 개까지).
  //  못 물었으면(tmux 실패) 기억하지 않는다 = 그 세션은 «모름» 으로 올라가고 다음 판에 다시 묻는다.
  const withTokenPresence = async <T extends { id: string }>(list: T[]): Promise<Array<T & { hasSessionToken?: boolean }>> => {
    const files = await sessionTokenFileIds().catch(() => new Set<string>());
    const live = new Set(list.map((x) => x.id));
    for (const id of [...envTokenKnown.keys()]) if (!live.has(id)) envTokenKnown.delete(id);
    //  ⚠ 상태 push 는 3초마다 **앞 판이 끝났든 말든** 불린다. 묻는 일(tmux)이 느려지면(중계 끊김 — 한 번에 최대 22초) 판마다
    //   새 물음이 앞 판 위에 쌓인다(리뷰 지적). 묻는 중이면 이번 판은 새로 묻지 않고 아는 것만 싣는다.
    const mayProbe = !envProbing;
    if (mayProbe) envProbing = true;
    let probes = 0;
    const out: Array<T & { hasSessionToken?: boolean }> = [];
    try {
      for (const row of list) {
        let env = envTokenKnown.get(row.id);
        if (env === undefined && mayProbe && !files.has(row.id) && probes < ENV_PROBE_PER_TICK) {
          probes++;
          try { env = envCarriesSessionToken(await tmux(["show-environment", "-t", row.id])); envTokenKnown.set(row.id, env); }
          catch { env = undefined; }
        }
        const has = sessionTokenPresence(files.has(row.id), env);
        out.push(has === undefined ? row : { ...row, hasSessionToken: has });
      }
    } finally { if (mayProbe) envProbing = false; }
    return out;
  };

  const pushState = singleFlightPush(async (force) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      // 리소스 상시 노출(§10) + 세션 스냅샷. res 는 매 push 변하므로 dedup 은 세션 부분만 본다.
      //  ★ **strict** 다 (#2600 T2 d6). 이 목록은 게이트웨이가 «그 테넌트를 이 호스트에게 맡겨도 되나» 를
      //   판정하는 입력이다(`gatewayDefersToSessionHost`: 선언·온라인·**신선한 스냅샷**). strict 가 아니면
      //   `collectSessions` 가 «못 봤다»(중계 끊김·소켓 부재·타임아웃)를 **빈 배열로 접어** 올리고, 게이트웨이는
      //   그 빈 스냅샷을 «신선하다» 고 읽어 목록 소유를 넘긴다 — 그 순간 그 테넌트 목록이 통째로 빈다.
      //   서버 부재(«확답으로 없음»)는 strict 여도 빈 배열이라, 세션이 정말 0개인 노드는 종전 그대로다.
      //  ⇒ 못 봤으면 **아무것도 올리지 않는다.** 스냅샷이 낡으면 게이트웨이가 스스로 소유를 되찾는다(fail-closed).
      //   이 레포가 반복해 못박은 «못 봤다 ≠ 없다» 교리(#835·#1251·#2154·#2544)의 이 자리 판이다.
      const [allSessions, res] = await Promise.all([listSessionsRaw({ strict: true }), sampleResources(sharedRoot().base)]);
      const rawSessions = guestMember() ? allSessions.filter((s) => !isGuestSeat(s)) : allSessions;
      //  #4135 — 목록 밖의 세션 토큰 파일(~/.lively/session-tokens)은 죽은 세션의 것이다 — 걷는다(best-effort).
      //   ⚠ 빈 목록으로는 걷지 않는다(sweepSessionTokenFiles 머리말 — tmux 가 잠깐 못 받은 판에 전부 지워졌다).
      //  #4931 — tmux 세대가 켜진 노드는 목록이 **세대별로** 빠질 수 있다(한 세대가 잠깐 연결을 거부하면 그 세대 세션만 빠지고 목록은
      //   비지 않는다). 지난 목록에 답하지 못한 세대의 세션은 걷지 않는다. 세대가 꺼져 있으면 그 집합은 비어 종전과 같다.
      if (rawSessions.length) {
        const live = new Set(rawSessions.map((s) => s.id));
        for (const id of muxUnansweredSessionIds()) live.add(id);
        void sweepSessionTokenFiles(live).catch(() => { /* 다음 판에 다시 */ });
      }
      //  #4135 — 세션마다 «세션 신원을 갖고 있나» 를 실어 올린다. 게이트웨이는 이 값으로만 «발급은 했는데 거기엔 없다» 를 안다.
      const sessions = await withTokenPresence(rawSessions);
      // 게이트웨이의 기존 노드 현황에 실행 확인한 판만 남긴다. 세션이 그대로여도 전환 시 한 번 보고한다.
      if (activeNodeCodex) res.codex_version = activeNodeCodex;
      const sesKey = JSON.stringify([sessions, activeNodeCodex]);
      //  ★ 침묵하지 않는다 (#2600 T2 d6). 종전엔 «지난번과 같으면» 아무것도 안 보냈는데, 게이트웨이의 목록
      //   소유 판정은 **스냅샷의 나이**를 보므로(12초) 한가한 테넌트에서는 소유가 영영 안 넘어갔다. 실을 내용이
      //   없을 뿐 관측은 했으니 박동을 보낸다 — 근거·실측은 `state-freshness.ts` 머리말.
      //   못 봤을 때는 여기 오지 않는다(아래 catch 가 삼킨다) = fail-closed 는 그대로다.
      const kind = statePushKind({ force, changed: sesKey !== lastPushed, tracked: trackedTasks.size });
      lastPushed = sesKey;
      ws.send(JSON.stringify(kind === "state"
        ? ({ t: "state", sessions, res } satisfies NodeToGwMsg)
        : ({ t: "beat" } satisfies NodeToGwMsg)));
      // 위탁 태스크 완료 감지(P2) — exit 파일 등장 시 1회 보고 후 감시 해제(세션 정리는 게이트웨이 지시).
      for (const w of [...trackedTasks.values()]) {
        const out = await checkTask(w).catch(() => null);
        if (!out) continue;
        trackedTasks.delete(w.taskId);
        ws.send(JSON.stringify({ t: "taskdone", taskId: out.taskId, ok: out.ok, exit: out.exit, summary: out.summary, error: out.error, metrics: out.metrics ?? undefined, sessionId: w.sessionId } satisfies NodeToGwMsg));
      }
    } catch (err) {
      // 다음 주기에 재시도 — 조용히 삼키면 배치 불가 원인을 못 찾는다(e2e 교훈: freemem 과소보고 진단 지연).
      //  ★ 이 catch 가 곧 **fail-closed** 다 (#2600 T2 d6): 세션 목록을 «못 봤다» 면 여기로 떨어져
      //   **아무것도 올리지 않는다** → 게이트웨이의 스냅샷이 낡는다 → 소유 판정이 거짓이 된다 → 게이트웨이가
      //   목록을 다시 쥔다. 빈 배열을 올리는 것이 아니라 **안 올리는 것**이 이 자리의 안전한 쪽이다.
      logger.warn({ err: (err as Error)?.message }, "상태 push 실패(비치명)");
    }
  });

  //  #6218 — 붙은 뒤 새로 깔린 AI 를 알린다(머리말은 applyFreshPath 위). 15초 판은 파일 확인만 하고, 다시 잴 까닭이 있을 때만 띄운다:
  //   ① 아직 못 찾은 AI 의 실행 파일이 설치 자리에 보인다(지금까지 HARNESS_BIN_TRIES 번 미만으로 쟀다) ② 5분 판이 됐다.
  //  알린 목록은 더하기만 한다(mergeReported) — 한 번의 `--version` 실패로 잘 되던 컴퓨터를 잠그지 않는다.
  const recheckHarnesses = async (): Promise<void> => {
    if (harnessChecking || ws.readyState !== WebSocket.OPEN) return;
    harnessChecking = true;
    try {
      const missing = HARNESSES.filter((h) => !!h.bin && !reported.includes(h.key));
      if (!missing.length) return;
      const onDisk = presentBins(missing, vendorBinDirs(os.homedir(), process.env, process.platform), fs.existsSync, process.platform);
      for (const k of [...binTries.keys()]) if (!onDisk.includes(k)) binTries.delete(k);   // 사라졌으면 다음에 나타날 때 처음부터
      const retry = onDisk.filter((k) => (binTries.get(k) ?? 0) < HARNESS_BIN_TRIES);
      const due = Date.now() - lastFullCheck >= HARNESS_FULL_RECHECK_MS;
      if (!retry.length && !due) return;
      if (due) lastFullCheck = Date.now();
      const pathChanged = await applyFreshPath(due ? "periodic" : "new-ai-bin");
      const keys = due ? missing.map((h) => h.key) : retry;
      const found = await detectHarnesses(keys);
      for (const k of keys) if (!found.includes(k) && onDisk.includes(k)) binTries.set(k, (binTries.get(k) ?? 0) + 1);
      const next = mergeReported(reported, found, HARNESSES.map((h) => h.key));
      const listChanged = next.join("|") !== reported.join("|");
      //  재는 사이 끊겼으면 알리지 않는다 — 다음 연결의 hello 가 싣는다.
      if (listChanged && ws.readyState === WebSocket.OPEN) {
        reported = next;
        ws.send(JSON.stringify({ t: "harnesses", harnesses: next } satisfies NodeToGwMsg));
        logger.info({ harnesses: next, found, pathChanged }, "이 PC 에서 띄울 수 있는 AI 가 늘었다 — 게이트웨이에 알렸다");
      }
      //  PATH 가 바뀌었거나 새 AI 를 알렸으면 빈 tmux 서버는 내린다 — 다음 새 세션이 지금 PATH 로 서버를 띄워야 pane 이 새 자리의
      //   실행 파일을 찾는다(hello 자리와 같은 규칙). 세션이 있으면 그대로 둔다(무손실).
      if (listChanged || pathChanged) await killEmptyTmuxServer().catch(() => { /* 다음 새 세션이 서버를 띄운다 */ });
    } catch (err) {
      logger.warn({ err: (err as Error)?.message ?? String(err) }, "새로 깔린 AI 다시 재기 실패(비치명 — 다음 판에 다시)");
    } finally { harnessChecking = false; }
  };

  const loginsOf = guestMember() ? guestLogins : detectLogins;
  //  #6237 — 깔린 AI 의 로그인을 잰다. AI 마다 다음에 잴 시각을 정한다(로그인 전: 처음 여덟 번 15초 · 그 뒤 1분 / 로그인됨: 5분).
  const measureLogins = async (keys: readonly string[]): Promise<Record<string, boolean | null>> => {
    const { logins: got, slow } = await loginsOf(keys);
    const now = Date.now();
    for (const k of keys) {
      const v = Object.hasOwn(got, k) ? got[k] : null;
      const misses = v === true ? 0 : (loginMisses.get(k) ?? 0) + 1;
      loginMisses.set(k, misses);
      loginNext.set(k, now + nextLoginCheckIn(v, misses, slow.includes(k)));
    }
    return got;
  };
  //  15초 판 — 잴 때가 된 AI 만 잰다. 표가 바뀌었으면 게이트웨이에 알린다(로그인 · 로그아웃 · 새로 깔린 AI 의 첫 측정).
  //   이번에 «모름» 이면 앞서 알린 답을 지킨다(mergeLogins — 한 번의 시간 초과로 로그인된 PC 를 떨구지 않는다).
  const recheckLogins = async (): Promise<void> => {
    if (loginChecking || ws.readyState !== WebSocket.OPEN) return;
    loginChecking = true;
    try {
      const now = Date.now();
      const due = loginProbeKeys(reported).filter((k) => (loginNext.get(k) ?? 0) <= now);
      if (!due.length) return;
      const revision = loginRevision;
      const next = mergeLogins(loginsReported, await measureLogins(due), reported);
      if (revision !== loginRevision) return;
      if (!sameLogins(next, loginsReported) && ws.readyState === WebSocket.OPEN) {
        loginsReported = next;
        ws.send(JSON.stringify({ t: "logins", logins: next } satisfies NodeToGwMsg));
        logger.info({ logins: next }, "이 PC 의 AI 로그인이 바뀌었다 — 게이트웨이에 알렸다");
      }
    } catch (err) {
      logger.warn({ err: (err as Error)?.message ?? String(err) }, "AI 로그인 다시 재기 실패(비치명 — 다음 판에 다시)");
    } finally { loginChecking = false; }
  };
  //  앱이 AI 를 깔거나 로그인했다(LOGIN_POKE_FILE 이 바뀌었다) — 못 찾은 AI 와 로그인을 곧바로 다시 잰다(15초 판을 기다리지 않는다).
  const verifyInstalled = async (ai: Provider, current: () => boolean, refresh = true) => {
    // Re-probe on the target. The final status is sent on this very connection before the job completes.
    if (refresh) await applyFreshPath("pc-ai");
    if (!(await detectHarnesses([ai])).includes(ai)) return false;
    if (!current() || ws.readyState !== WebSocket.OPEN) return false;
    if (!reported.includes(ai)) {
      reported = mergeReported(reported, [ai], HARNESSES.map(h => h.key));
      ws.send(JSON.stringify({ t: "harnesses", harnesses: reported } satisfies NodeToGwMsg));
      void killEmptyTmuxServer().catch(() => {});
    }
    return true;
  };
  const memberAi = memberAiJobs(() => reported, detectLogins, verifyInstalled);
  const pcAi = pcAiJobs(async (ai, action, current) => {
    if (!await verifyInstalled(ai, current, action === "install")) return false;
    const { logins: got } = await loginsOf([ai]);
    if (!current() || ws.readyState !== WebSocket.OPEN) return false;
    loginRevision++;
    loginNext.delete(ai);
    loginsReported = mergeLogins(loginsReported, got, reported);
    ws.send(JSON.stringify({ t: "logins", logins: loginsReported } satisfies NodeToGwMsg));
    return action === "install" || got[ai] === (action === "login");
  }, guestMember() ? launchOnGuest : undefined, guestMember() ? (ai) => void dropGuestSeat(ai) : undefined);

  loginsChanged = () => { loginNext.clear(); void recheckLogins(); };
  const onLoginPoke = (cur: fs.Stats, prev: fs.Stats): void => {
    if (cur.mtimeMs === prev.mtimeMs) return;
    lastFullCheck = 0;
    loginNext.clear();
    void recheckHarnesses().then(() => recheckLogins());
    if (guest) warmGuest();
  };

  ws.on("open", () => {
    attempt = 0;
    workerStateSocket = ws;
    chatEventSocket = ws;   // #2439 — 대화 런타임 사건이 올라갈 통로
    lastBeat = Date.now();
    // 소켓 keepalive — 절전이 아니라 NAT 만료 같은 조용한 단절도 OS 가 알아채게(belt and braces).
    try { (ws as unknown as { _socket?: { setKeepAlive?: (on: boolean, ms: number) => void } })._socket?.setKeepAlive?.(true, 15_000); } catch { /* noop */ }
    if (watch) clearInterval(watch);
    watch = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!linkIsStale(lastBeat, Date.now(), LINK_STALE_MS)) return;
      logger.warn({ silentMs: Date.now() - lastBeat }, "게이트웨이 heartbeat 끊김 — 링크를 끊고 다시 잇는다");
      try { ws.terminate(); } catch { /* noop */ }
    }, LINK_CHECK_MS);
    logger.info({ url }, "게이트웨이 연결됨");
    void (async () => {
      const hasDocker = await detectDocker();
      //  #6218 — 재기 전에 PATH 를 다시 만든다(윈도우는 레지스트리 다시 읽기). 에이전트가 뜬 뒤 깔린 AI 도 hello 에 실리게.
      //   PATH 가 바뀌었으면 빈 tmux 서버를 내린다 — 옛 PATH 로 떠 있던 빈 서버가 새 세션의 pane 을 받지 않게(세션이 있으면 그대로).
      if (await applyFreshPath("hello").catch(() => false)) await killEmptyTmuxServer().catch(() => { /* 다음 새 세션이 서버를 띄운다 */ });
      const harnesses = await detectHarnesses();   // #1713 — 이 PC 에 실제로 있는 하네스(폼이 이걸로 선택지를 거른다)
      reported = [...harnesses];
      lastFullCheck = Date.now();
      binTries.clear();
      //  #6237 — 로그인은 hello 를 붙잡지 않는다(AI 가 느리게 뜨는 PC 에서 잴 때마다 hello 가 늦어진다 — 격리 리뷰). hello 뒤 곧바로 재서 logins 로
      //   알린다(라이블리를 깔기 전부터 로그인돼 있던 AI 는 붙자마자 «로그인됨» 이 된다). 그 사이 게이트웨이는 «모름»(null)이다.
      loginNext.clear(); loginMisses.clear(); loginsReported = {};
      //  #5962 — 이 PC 의 codex 가 서버에서 받아 둔 모델 목록(models_cache.json). 새 모델은 codex 를 올리지 않아도 생기므로
      //   손으로 적는 카탈로그가 늘 뒤처졌다(원준 «맥미니 기준 또 안뜬다 6.2sol»). 못 읽으면 안 보낸다 → 게이트웨이·화면은 카탈로그.
      const modelsFile = codexModelsCacheFile();
      const statMs = (): number => { try { return fs.statSync(modelsFile).mtimeMs; } catch { return 0; } };
      let modelsAt = statMs();
      const models = await readModelMenus((f) => fsp.readFile(f, "utf8"));
      actionCaps = await probeActionCaps();   // #6097 — 이 PC 의 kit 이 아는 노드 작업
      ws.send(JSON.stringify({
        t: "hello", ver: PROTO_VER, node: NODE_ID, platform: process.platform, host: os.hostname(), hasDocker,
        // agentVer = 이 번들의 지문 · caps = **이 빌드가 실제로 구현한 op**(protocol.NODE_OPS — 목록과 타입이 한 출처).
        //  둘 다 없으면 게이트웨이는 "이 노드가 무엇인지·무엇을 하는지" 알 방법이 없어, 미지원을 실패와 구별 못 한다.
        //  #6097 — 노드 작업 능력(`action:<key>@<v>`)도 함께 싣는다(kit 이 아는 것만).
        ...(AGENT_VER ? { agentVer: AGENT_VER } : {}), caps: [...nodeOps, ...actionCaps], harnesses,
        // #1849 — 잠자기 억제 결과. 못 막는 구멍(gaps)까지 보내야 화면이 "왜 아직 끊기나"를 말할 수 있다.
        keepAwake: keepAwake.status,
        ...(models ? { models } : {}),
      } satisfies NodeToGwMsg));
      //  codex 는 켤 때마다 목록을 새로 받는다(etag) — 파일이 바뀌면 그 목록을 다시 보낸다. 1분에 stat 한 번이라 값싸다.
      //  ⚠ 링크가 이미 닫혔으면 걸지 않는다 — teardown 이 먼저 돌았으면 아무도 이 타이머를 걷지 않는다.
      if (modelsWatch) clearInterval(modelsWatch);
      if (ws.readyState === WebSocket.OPEN) modelsWatch = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const at = statMs();
        if (at === modelsAt) return;
        void readModelMenus((f) => fsp.readFile(f, "utf8")).then((m) => {
          //  codex 가 쓰는 도중에 읽었으면(반쪽 JSON) 이번 판을 넘긴다 — mtime 을 안 옮겨 다음 틱에 다시 읽는다.
          //   종전 판은 «못 읽음» 을 보내 게이트웨이가 카탈로그로 물러났고, 파일이 또 바뀔 때까지 그대로였다(리뷰 지적).
          if (!m && at) return;
          modelsAt = at;
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "models", models: m ?? {} } satisfies NodeToGwMsg));
        });
      }, 60_000);
      //  #6097 — kit 이 갱신돼 노드 작업 능력이 바뀌면 다시 알린다(hello 는 연결 때 한 번뿐이다).
      if (actionCapsWatch) clearInterval(actionCapsWatch);
      if (ws.readyState === WebSocket.OPEN) actionCapsWatch = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        void probeActionCaps().then((caps) => {
          if (caps.join("|") === actionCaps.join("|")) return;
          actionCaps = caps;
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "capsUpdate", caps: [...nodeOps, ...actionCaps] } satisfies NodeToGwMsg));
        });
      }, ACTION_CAPS_RECHECK_MS);
      //  #6218 — 붙은 뒤 새로 깔린 AI 를 알린다(hello 는 연결 때 한 번뿐이다 — 앱의 처음 설정은 노드를 켠 뒤 AI 를 깐다).
      if (harnessWatch) clearInterval(harnessWatch);
      if (ws.readyState === WebSocket.OPEN) harnessWatch = setInterval(() => {
        void recheckHarnesses().then(() => recheckLogins());
        if (connected) void checkNodeCodex(reported.includes("codex"));
      }, HARNESS_RECHECK_MS);
      void recheckLogins();   // #6237 — hello 뒤 첫 측정(다시 잴 때가 비어 있어 깔린 AI 를 모두 잰다)
      //  #6237 — 앱이 알리는 파일을 2초마다 본다(stat 하나). 파일이 아직 없어도 된다 — 생기면 바뀐 것으로 본다.
      if (!loginPokeOn && ws.readyState === WebSocket.OPEN) { fs.watchFile(loginPokeFile, { interval: 2000, persistent: false }, onLoginPoke); loginPokeOn = true; }
      await pushState(true);
      pusher = setInterval(() => { void pushState(); }, STATE_PUSH_MS);
      void askLeases().catch(() => undefined);
      if (leaseTimer) clearInterval(leaseTimer);
      renewSoon = soon;
      soon();   // 다시 붙었다 — 끊긴 사이 다른 자리가 맡았는지 바로 묻는다
      if (ws.readyState === WebSocket.OPEN) leaseTimer = setInterval(() => { void askLeases().catch(() => undefined); }, RENEW_MS);
    })();
  });

  ws.on("message", (raw, isBinary) => {
    lastBeat = Date.now();
    if (isBinary) { decodeChanFrame(raw as Buffer); return; } // 현재 게이트웨이→노드 바이너리는 없음(제어는 ctl)
    const m = parseMsg<GwToNodeMsg>(raw);
    if (!m) return;
    // #1713 — 게이트웨이가 알려준 서빙 지문. 내가 낡았으면 스스로 받아 교체하고 종료한다(런처가 되살린다).
    if (m.t === "helloOk") {
      connected = true;
      if (m.lease !== true) void seat.park().catch(() => undefined);   // #6704 — 임대를 모르는 옛 서버다(protocol HelloOkMsg)
      void maybeSelfUpdate(m.agentVerLatest);
      if (!selfUpdating) void checkNodeCodex(reported.includes("codex"), true);
      return;
    }
    if (m.t === "req") {
      const req = m as ReqMsg;
      //  성공한 RPC 뒤엔 상태를 곧바로 전량 보낸다 — 단 아웃박스 걸음과 AI 상태 조회는 뺀다(#3773 · `pushesStateAfter` 머리말). 그 걸음은
      //   준비 판정의 폴 단위(500ms)로 오는데, 강제 push 한 번이 strict 세션 목록 + 자원 표본이다.
      void runOp(req.op, req.args ?? {}, pcAi, memberAi)
        .then((data) => { ws.send(JSON.stringify({ t: "res", id: req.id, ok: true, data } satisfies NodeToGwMsg)); if (pushesStateAfter(req.op)) void pushState(true); else if (req.op === "exec" && (req.args?.op === "start" || req.args?.op === "stop")) void pushState(true); })
        .catch((e) => { try { ws.send(JSON.stringify({ t: "res", id: req.id, ok: false, error: (e as Error)?.message ?? String(e) } satisfies NodeToGwMsg)); } catch { /* noop */ } });
      return;
    }
    //  #6704 — 임대 갱신의 답. 이 연결에서 방금 청한 것만 받는다 — 잠든 사이 쌓인 답이나 두 번 온 답으로 임대를 늘리지 않는다.
    if (m.t === "leased") {
      if (!leaseAsks.delete(m.at)) return;
      void (async () => {
        const ended = await seat.leaseAnswer(m.at, m);
        if (ended.length) { logger.info({ sessions: ended }, "다른 자리가 맡은 세션을 이 컴퓨터에서 끝냈다"); void pushState(true); }
      })().catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "임대 답 처리 실패 — 다음 갱신이 다시 한다"));
      return;
    }
    if (m.t === "open") {
      const sock = new ChanSocket(ws, m.chan, (chan) => chans.delete(chan));
      chans.set(m.chan, sock);
      try {
        // #2600 T1 — attach 소유는 세션 호스트가 한다(워커와 같은 모듈). 이 파일은 채널을 만들어 넘길 뿐.
        //  노드엔 테넌트 개념이 없어 컨텍스트 래퍼는 항등이다(기본값).
        //  호스트가 거절하면(종료 중) «열렸다» 가 아니라 실패로 답한다 — opened 직후 close 를 보내면
        //  게이트웨이가 «열렸다 끊겼다» 로 읽고 재시도 판단을 잘못한다.
        if (!attachHost.attach(sock, m.session)) {
          chans.delete(m.chan);
          ws.send(JSON.stringify({ t: "openfail", chan: m.chan, code: 4462, reason: "node-shutting-down" } satisfies NodeToGwMsg));
          return;
        }
        ws.send(JSON.stringify({ t: "opened", chan: m.chan } satisfies NodeToGwMsg));
      } catch (e) {
        chans.delete(m.chan);
        ws.send(JSON.stringify({ t: "openfail", chan: m.chan, code: 4403, reason: (e as Error)?.message ?? "attach-failed" } satisfies NodeToGwMsg));
      }
      return;
    }
    if (m.t === "ctl") { chans.get(m.chan)?.feedControl(m.m); return; }
    if (m.t === "close") { chans.get(m.chan)?.feedClose(); return; }
  });

  //  #6704 — 임대 갱신을 청한다. 맡은 시도가 없으면 아무것도 보내지 않는다.
  const leaseAsks = new Set<number>();
  const askLeases = async (): Promise<void> => {
    const seats = await seat.leaseAsk();
    holding = seats.length > 0;
    if (!holding) return;
    if (ws.readyState !== WebSocket.OPEN) return;
    const at = Date.now();
    leaseAsks.add(at);
    for (const old of leaseAsks) if (leaseAsks.size > 4) leaseAsks.delete(old);
    ws.send(JSON.stringify({ t: "lease", at, seats } satisfies NodeToGwMsg));
  };
  let leaseTimer: ReturnType<typeof setInterval> | null = null;
  const soon = (): void => { setTimeout(() => void askLeases().catch(() => undefined), 1_000).unref(); };

  const teardown = (code?: number, reason?: string): void => {
    if (leaseTimer) { clearInterval(leaseTimer); leaseTimer = null; }
    if (renewSoon === soon) renewSoon = null;
    leaseAsks.clear();
    pcAi.discard();
    memberAi.discard();
    if (workerStateSocket === ws) workerStateSocket = null;
    if (chatEventSocket === ws) chatEventSocket = null;
    if (pusher) { clearInterval(pusher); pusher = null; }
    if (modelsWatch) { clearInterval(modelsWatch); modelsWatch = null; }
    if (actionCapsWatch) { clearInterval(actionCapsWatch); actionCapsWatch = null; }
    if (harnessWatch) { clearInterval(harnessWatch); harnessWatch = null; }
    if (loginPokeOn) { fs.unwatchFile(loginPokeFile, onLoginPoke); loginPokeOn = false; }
    if (watch) { clearInterval(watch); watch = null; }
    for (const sock of chans.values()) sock.feedClose(); // attach pty 정리(#687 — 고아 방지)
    chans.clear();
    // 제어 링크가 끊긴 동안에는 앱 disable/grant 회수를 받을 수 없다. 옛 권한 봉투로 계속 HTTP broker를 쓰지 못하게
    // remote worker를 전부 fail-closed 정지한다. 재연결 뒤 명시 open이 같은 run 계약으로 다시 시작한다.
    void nodeWorkerHost.shutdown();
    workerBundleStages.clear();
    // ★ #2592 — **종결 코드는 재연결하지 않는다.** 이 PC 가 게이트웨이가 도는 그 박스면 게이트웨이는
    //  CLOSE_SELF_NODE 로 끊는다. 그건 «지금은 안 된다»(오프라인·재배포)가 아니라 «여기서는 영영 안 된다» 라,
    //  재연결 루프를 돌면 게이트웨이가 초당 한 번씩 인증·판정·거절을 반복할 뿐이다(구 번들에서 실제로 그렇게 된다).
    //  프로세스를 끝낸다 — 데몬 런처가 되살리더라도 그 주기(launchd 최소 10초)로 늦춰지고, 로그에 사유가 남는다.
    if (code === CLOSE_SELF_NODE) {
      logger.error({ code, reason },
        "이 컴퓨터에서는 노드를 띄우지 않습니다 — 게이트웨이가 도는 바로 그 컴퓨터입니다(같은 tmux)."
        + " 세션은 웹에서 '중앙 컴퓨터(기본)' 로 그대로 열립니다. 이 데몬은 `lively node stop` 으로 내려 주세요.");
      attachHost.shutdown();   // #2600 T1 — PTY 일괄 회수는 세션 호스트의 몫(워커와 같은 코드)
      try { keepAwake.stop(); } catch { /* noop */ }
      process.exit(0);
    }
    const delay = reconnectDelayMs(attempt++, undefined, holding);
    logger.warn({ delay }, "게이트웨이 연결 끊김 — 재연결 예약");
    // ⚠ unref 금지(#1541 실기기 로그로 확정): teardown 뒤엔 이 타이머가 이벤트 루프를 지탱하는 유일한 핸들이라,
    //  unref 면 **재연결이 실행되기 전에 프로세스가 끝난다**. hammurabi 로그의 모든 "연결 끊김 — 재연결 예약" 뒤에
    //  재연결이 아니라 +5초에 새 pid(런처 재기동)가 온다 — 예약된 재연결이 단 한 번도 돈 적이 없다.
    //  데몬은 런처가 우연히 가려 주지만, 포그라운드(lively node — 런처 없음)는 끊김 한 번에 노드가 통째로 죽는다.
    setTimeout(connect, delay);
  };
  ws.once("close", (code, reason) => teardown(Number(code), String(reason ?? "")));
  ws.once("error", (err) => { logger.warn({ err: (err as Error)?.message }, "노드 WSS 오류"); try { ws.terminate(); } catch { /* noop */ } });
}

// 잠자기 억제(#1849) — **connect() 보다 먼저** 건다: 이 PC 가 자면 아래 재연결 루프가 통째로 무의미해진다.
//  실패는 비치명(억제는 부가 기능이지 노드 동작의 전제가 아니다) — 상태만 남기고 그대로 진행한다.
//  hello 로 게이트웨이에 보고되고(HelloMsg.keepAwake), 게이트웨이가 CLI·웹·앱에 그대로 흘린다.
// 같은 PC의 다른 워크스페이스와 설정을 섞지 않는다. 경로에 외부 입력을 직접 쓰지 않는다.
const awakeKey = crypto.createHash("sha256").update(JSON.stringify([GW_URL, NODE_ID || TOKEN])).digest("hex");
const awakeFile = path.join(process.env.LIVELY_HOME || os.homedir(), ".lively", "keep-awake-" + awakeKey);
function savedAwakeMode(): AwakeMode {
  try {
    const value = fs.readFileSync(awakeFile, "utf8").trim();
    if (isAwakeMode(value)) return value;
  } catch { /* 최초 실행 */ }
  return "ac";
}
/** 억제 상태가 hello 뒤에 바뀌었을 때 게이트웨이에 다시 알린다(링크가 없으면 다음 hello 가 싣는다). */
function reportKeepAwake(): void {
  const ws = workerStateSocket;
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ t: "keepAwake", status: keepAwake.status } satisfies NodeToGwMsg));
  }
}
// #6555 — 배터리 · 덮개. 아래 감지가 끝나기 전엔 null(모름)이고, 설정을 바꿔 억제를 다시 걸 때도 이 값을 싣는다.
let powerHardware: PowerHardware | null = null;
function launchKeeper(mode: AwakeMode) {
  return startKeepAwake({
    mode,
    hardware: powerHardware,
    onLog: (level, msg, extra) => { if (level === "warn") logger.warn(extra ?? {}, msg); else logger.info(extra ?? {}, msg); },
    onFailure: reportKeepAwake,
  });
}
let keepAwake = launchKeeper(savedAwakeMode());
// #6555 — 배터리 · 덮개는 뜰 때 한 번 잰다(켜져 있는 동안 바뀌지 않는다). 억제 · 연결을 붙잡지 않게 뒤에서 재고,
//  다 재면 지금 상태에 싣는다. hello 전에 끝나면 hello 가 싣고, 뒤에 끝나면 keepAwake 로 한 번 더 알린다.
void detectPowerHardware().then((hw) => {
  if (!hw) return;
  powerHardware = hw;
  withPowerHardware(keepAwake.status, process.platform, hw);
  logger.info({ hardware: hw }, "전원 하드웨어 확인");
  reportKeepAwake();
}).catch(() => { /* 비치명 — 화면은 모름으로 그린다 */ });
async function changeKeepAwake(mode: unknown) {
  if (!isAwakeMode(mode) || (process.platform !== "darwin" && process.platform !== "win32")) throw new Error("unsupported-mode");
  // 파일 교체와 프로세스 교체 사이에 다른 변경이 끼어들지 않게 한다. 저장 실패 시 기존 상태를 보존한다.
  fs.mkdirSync(path.dirname(awakeFile), { recursive: true });
  const tmp = awakeFile + "." + crypto.randomUUID();
  fs.writeFileSync(tmp, mode, { flag: "wx", mode: 0o600 });
  try { fs.renameSync(tmp, awakeFile); }
  catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
  keepAwake.stop();
  const next = keepAwake = launchKeeper(mode);
  await next.ready;
  if (next !== keepAwake) throw new Error("setting-changed");
  return next.status;
}
// 종료 시 attach pty 일괄 회수(#687 — 게이트웨이와 동일 불변식: 자식이 init 로 재부모화돼 PTY 점유하지 않게).
//  잠자기 억제도 같이 푼다 — 자식은 부모 pid 를 감시해 스스로도 끝나지만(계약 ②), 여기서 끊으면 즉시 풀린다.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    attachHost.shutdown();   // #2600 T1 — 〃(워커의 SIGTERM 경로와 같은 불변식)
    try { keepAwake.stop(); } catch { /* noop */ }   // #1849 — 억제도 즉시 푼다(자식은 스스로도 끝난다)
    void nodeWorkerHost.shutdown().finally(() => setTimeout(() => process.exit(0), 50));
    setTimeout(() => process.exit(0), 1_500).unref();
  });
}

logger.info({ gw: GW_URL, node: NODE_ID || "(token-derived)" }, "노드 에이전트 시작");
if (guestMember()) {   // #6707 고객 기기의 게스트
  registerGatewayCapabilities({ kitSeedDeps: guestKitDeps({ gateway: GW_URL, nodeToken: TOKEN, member: guestMember() }) });
  void sweepGuestSeats(() => listSessionsRaw());
}

// ── tmux 세대 (#4931) — «새 세션은 어느 tmux 서버에» 를 정한다. ─────────────────────────────────────
//  **첫 tmux 호출 전에** 정한다(아래 빈 서버 정리부터 세대 규칙을 탄다). 떠 있는 세션은 그 세션이 사는 서버에서 끝까지 다뤄지고
//  (기본 소켓 포함), 새 세션만 고정판 전용 소켓에 선다 — 이행하면서 끊기는 세션이 없다(mux-generations 머리말).
//  ⚠ 부팅은 **이미 깔린 고정판만** 본다 — 내려받기는 연결을 막지 않게 뒤에서 하고, 받으면 현재 세대를 바꾼다. GitHub 가 막힌 망에서
//   재시작마다 노드가 상한만큼 꺼져 있지 않게(내려받기 자체는 0.3~0.5초 — 맥미니 실측). 못 받으면 30분마다 다시 시도한다.
const MUX_DOWNLOAD_TIMEOUT_MS = 20_000;
const MUX_RETRY_MS = 30 * 60 * 1000;
const muxDeps: MuxInstallDeps = {
  home: process.env.LIVELY_HOME || os.homedir(),
  platform: process.platform, arch: process.arch, osRelease: os.release(),
  fetch: (url, init) => fetch(url, init),
  downloadTimeoutMs: MUX_DOWNLOAD_TIMEOUT_MS,
};
function planMux(pinnedBin: string | null): ReturnType<typeof planNodeMux> {
  return planNodeMux({
    topology: TOPOLOGY, platform: process.platform, legacyBin: TMUX_BIN, pinnedBin,
    pinnedImpossible: "skip" in tmuxPinAssetFor(muxDeps.platform, muxDeps.arch, muxDeps.osRelease),
    home: muxDeps.home, socketDir: muxSocketDir(process.env, typeof process.getuid === "function" ? process.getuid() : 0),
  });
}
function applyMux(plan: ReturnType<typeof planNodeMux>): void {
  configureMuxGenerations(plan.setup);
  if (plan.setup) {
    logger.info({ current: plan.setup.current, legacy: plan.setup.legacy, generations: liveGenerations().map((g) => g.key) }, `tmux 세대 — ${plan.note}`);
  } else logger.info({ why: plan.note }, "tmux 세대를 쓰지 않는다(종전 경로)");
}
{
  const plan = planMux(installedPinnedTmux(muxDeps.home));
  applyMux(plan);
  if (plan.wantPinned) {
    const fetchPinned = async (): Promise<boolean> => {
      const r = await ensurePinnedTmux(muxDeps);
      if (!r.ok) { logger.warn({ why: r.why }, "tmux 고정판을 아직 못 얻었다 — 새 세션은 기본 소켓에 둔다(30분 뒤 다시 시도)"); return r.permanent; }
      applyMux(planMux(r.bin));
      logger.info({ bin: r.bin, fresh: r.fresh }, "tmux 고정판 확보 — 이제부터 새 세션은 고정판 전용 소켓에 선다(떠 있는 세션은 그대로)");
      return true;
    };
    //  ⚠ 여기서 던지면 노드가 죽는다(노드엔 unhandledRejection 처리기가 없다) — 실패는 남기고 다음 시도로 넘긴다.
    const attempt = (): Promise<boolean> => fetchPinned().catch((e) => {
      logger.warn({ err: (e as Error)?.message ?? String(e) }, "tmux 고정판 확보 중 예외 — 30분 뒤 다시 시도");
      return false;
    });
    void attempt().then((done) => {
      if (done) return;
      const retry = setInterval(() => { void attempt().then((ok) => { if (ok) clearInterval(retry); }); }, MUX_RETRY_MS);
      retry.unref();
    });
  }
}
// 부팅 자가치유(#869) — 과거 최소 PATH 로 뜬 stale tmux 서버가 빈 채 남아 있으면 죽인다(세션 0개일 때만 = 무손실).
//  이래야 첫 new-session 이 이 데몬의 PATH(env 파일에 baked 된 사용자 로그인 PATH)로 새 서버를 띄워 pane 이 claude 등을 찾는다.
//  #4931 — 세대가 켜져 있으면 전용 세대만 본다(기본 소켓은 사람·다른 게이트웨이의 서버일 수 있다).
//  #6218 — 그 전에 PATH 를 다시 만든다. 윈도우 런처의 `node --env-file` 은 env 파일의 PATH 를 쓰지 않으므로(이미 있는 변수는 안 덮는다)
//   이 프로세스의 PATH 는 런처가 뜬 때의 것이다 — 그 뒤 깔린 claude · codex 의 자리를 여기서 더한다.
await applyFreshPath("boot").catch(() => false);
await killEmptyTmuxServer();
// 임대 감시(#6704) — 연결과 무관하게 본다. 끊긴 채로 다시 뜬 에이전트도, 감시가 죽은 컴퓨터도 맡은 임대가 끝나면 그 세션을 멈춰야 한다.
const watchLeases = (): void => {
  if (nodeSeatHost.broker()) return;   // 컨테이너로 뜬 세션의 임대는 브로커가 본다
  void keepGuarded().then((ok) => { if (!ok) logger.warn("임대 감시를 띄우지 못했다 — 에이전트가 대신 본다"); }).catch(() => undefined);
};
watchLeases();
setInterval(watchLeases, 10_000).unref();

//  #6728 — 윈도우(psmux): 끝난 세션이 남긴 등록 파일을 부팅과 한 시간마다 걷는다. 쌓이면 모든 psmux 명령이 그만큼 느려진다.
if (process.platform === "win32" && isPsmuxBin(TMUX_BIN)) {
  const sweep = (): void => { void sweepPsmuxRegistry().then((n) => { if (n) logger.info({ removed: n }, "끝난 세션이 남긴 psmux 등록 파일을 걷었다"); }); };
  sweep();
  setInterval(sweep, 60 * 60_000).unref();
}
connect();
