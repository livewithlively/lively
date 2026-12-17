// «이 컴퓨터 설정» 다리 (#5965 2026-12-07 «창은 하나») — 워크스페이스 화면의 `livelyDesktop.computer` 가 부르는 동작의 **판단**(순수).
//
// 왜 생겼나: 종전엔 설치 · 노드 · 점검을 따로 뜨는 마법사 창이 했다. 이제 로그인된 사람은 워크스페이스 창만 본다 —
//  그 일은 그 화면의 설정 칸이 하고, 설정 칸은 원격 페이지(게이트웨이의 웹 UI)다. 원격 페이지에 이 컴퓨터를 움직이는
//  다리를 주는 것이라 규칙을 한 자리에 모아 표로 못박는다(desktop-core.test.mjs CB):
//   ① 페이지가 주는 값은 둘뿐이고 꼴을 강제한다 — AI 도구 id 목록(허용 목록) · 자동 시작의 켬/끔(boolean).
//      경로 · 명령 · 주소 · 토큰은 받지 않는다. 그런 칸이 섞여 와도 읽지 않는다.
//   ② 이 컴퓨터에 무언가를 **까는** 동작(설정 적용 · 키트 업데이트)과 이 컴퓨터를 웹에서 쓰게 **여는** 동작(노드 시작)은
//      메인이 네이티브 확인 창을 띄운다. 그 창의 글(무엇을 까는지)도 여기서 만든다 — 페이지가 준 글은 한 글자도 싣지 않는다.
//      기본 단추는 [취소] 다(엔터 한 번으로 설치가 시작되지 않게).
//   ③ 페이지로 돌려주는 상태(ComputerState)에는 토큰 · 세션 · 파일 경로가 없다.
//
// ⚠ 이 파일엔 Electron 이 없다 — main.mjs 가 이 판정을 그대로 배선한다(출처 확인 fromGateway 는 배선 쪽 일이다).
import { HARNESS_ORDER, HARNESS_LABEL } from "./harness-detect.mjs";
import { harnessList } from "./ipc-contract.mjs";
import { appReady, nodeStateOf } from "./web-shell.mjs";
import { CLI_LOGIN_TEXT } from "./cli-login.mjs";   // #6535 CLI 의 «`lively login` 을 실행하세요» 대신 보일 말 — 앱이 로그인을 맞추지 못한 까닭과 같은 표

/** 게이트웨이 출처가 아닌 프레임이 불렀을 때의 답 — 상태를 조금도 내주지 않는다. */
export const NOT_GATEWAY = "허용되지 않은 출처입니다.";
/** 다른 작업이 도는 중일 때의 답 — 다리의 동작은 한 번에 하나다(설치 둘이 겹치면 서로의 파일을 밟는다). */
export const COMPUTER_BUSY = "이미 진행 중인 작업이 있습니다.";
/** 트레이의 «이 컴퓨터 설정…» 이 웹에 보내는 값 — 웹은 이걸 받고 그 설정 칸을 연다. */
export const SETTINGS_COMPUTER = Object.freeze({ section: "computer" });
/** 그 알림을 들고 기다리는 시간 — 넘으면 버린다(한참 뒤에 화면이 실리면서 설정 칸이 느닷없이 열리지 않게). */
export const SETTINGS_WAIT_MS = 2 * 60_000;

/**
 * 다리의 IPC 처리기를 만든다 — **출처 확인이 먼저다**. 보낸 프레임이 게이트웨이 출처가 아니면 동작(fn)을 부르기도 전에
 *  거절한다(던진다 → 웹의 promise 가 거절된다). 상태도, 입력이 왜 틀렸는지도 알려 주지 않는다.
 *  main.mjs 는 computer 채널을 **전부** 이걸로 등록한다(desktop-core.test.mjs 가 못박는다) — 한 채널이라도 빠지면 그게 구멍이다.
 * @param {(e:object)=>boolean} isGateway  보낸 프레임이 워크스페이스 화면인가(main 의 fromWorkspace = computerSenderOk)
 * @param {(arg:any)=>any} fn  그 채널의 고정 동작
 */
export function computerHandler(isGateway, fn) {
  return async (e, arg) => {
    if (isGateway(e) !== true) throw new Error(NOT_GATEWAY);
    return fn(arg);
  };
}

/**
 * 이 다리를 부른 화면이 **워크스페이스 화면**인가 — 보낸 프레임의 출처가 지금 보는 게이트웨이의 출처와 같고, 그게 계정 서버가 아닐 때만 참.
 *  ⚠ 계정 홈을 보이는 동안엔 «지금 보는 곳» 이 계정 서버다(main 의 selectedGatewayUrl = cloudUrl()). 그 화면엔 설정 칸이 없고,
 *   계정 서버의 페이지가 이 컴퓨터의 상태를 읽거나 · 노드를 끄거나 · 자동 시작을 바꾸면 안 된다 — 그래서 계정 서버 출처는 늘 거절한다.
 *  http(s) 가 아니거나 읽을 수 없는 주소 · 빈 값은 거절한다. 계정 서버 주소를 모르면(null) 그 조건만 빼고 본다(회사 서버에 직접 로그인한 판).
 * @param {{ sender:string, gateway:string|null|undefined, cloud:string|null|undefined }} o
 * @returns {boolean}
 */
export function computerSenderOk({ sender, gateway, cloud } = {}) {
  const origin = (u) => { try { const x = new URL(String(u || "")); return x.protocol === "https:" || x.protocol === "http:" ? x.origin : null; } catch { return null; } };
  const s = origin(sender), g = origin(gateway);
  if (!s || !g || s !== g) return false;
  const c = origin(cloud);
  return !(c && c === s);
}

/**
 * 트레이의 «이 컴퓨터 설정…» 알림을 지금 보낼까 — 워크스페이스 화면이 다 실렸을 때만 보낸다.
 *  "send" 지금 보낸다 · "wait" 아직(싣는 중 · 계정 홈 · 다른 사이트를 싣고 있다) · "drop" 너무 오래됐다 — 버린다.
 *  ⚠ 계정 홈(워크스페이스를 아직 안 골랐다)에는 설정 칸이 없다 — 워크스페이스에 들어간 뒤에 보낸다.
 */
export function openSettingsPlan({ pendingAt, now, loading, pageUrl, gatewayOrigin, onAccountHome }) {
  if (!Number.isFinite(pendingAt) || !Number.isFinite(now) || now - pendingAt > SETTINGS_WAIT_MS) return "drop";
  if (loading || onAccountHome || !gatewayOrigin) return "wait";
  let origin = null;
  try { origin = new URL(String(pageUrl || "")).origin; } catch { return "wait"; }
  return origin === gatewayOrigin ? "send" : "wait";
}

const label = (id) => HARNESS_LABEL[id] || id;

/**
 * 메인의 상태 → 웹이 받는 ComputerState. **모양이 계약이다**(웹의 설정 칸이 이 칸 이름을 그대로 읽는다).
 *  · tools[].detected = 그 AI 도구가 이 컴퓨터에 깔려 있나(실행 파일을 찾았다) · installed = 그 도구에 라이블리가 연결돼 있나(`lively status` 의 wired).
 *    못 잰 것은 false 다(연결됐다고 거짓말하지 않는다).
 *  · node.running = 노드가 도는가(게이트웨이가 «붙어 있다» 고 보면 프로브가 못 봐도 true — web-shell.nodeStateOf).
 *    node.connected = 게이트웨이가 보는 연결(true/false/null=모름). 돌지만 안 붙어 있으면 running:true · connected:false 다.
 *  · gatewayUrl = **이 컴퓨터(CLI · 노드)가 매인** 워크스페이스 주소. 지금 화면이 보는 워크스페이스와 다를 수 있다(웹이 견줘 본다).
 * @param {{ state:object, detected?:string[], busy?:string|null, account?:string|null }} o
 */
export function computerStateOf({ state, detected, busy, account }) {
  const st = state || {};
  const wired = st.harnessWired && typeof st.harnessWired === "object" ? st.harnessWired : {};
  const found = Array.isArray(detected) ? detected : [];
  const ns = nodeStateOf(st);
  const done = appReady(st);
  return {
    appVersion: typeof st.appVersion === "string" ? st.appVersion : "",
    kitVersion: typeof st.kitVersion === "string" && st.kitVersion ? st.kitVersion : null,
    cli: { found: !!st.cliFound, outdated: !!st.cliOutdated, broken: !!st.cliBroken },
    //  끝났으면 «건너뜀» 이 아니다 — 건너뛴 표시가 남아 있어도 설정을 마친 사람에게 «건너뛰었다» 고 말하지 않는다.
    setup: { done, skipped: !done && !!st.setupSkipped },
    tools: HARNESS_ORDER.map((id) => ({ id, label: label(id), detected: found.includes(id), installed: wired[id] === true })),
    //  id(#5965 설정 «내 컴퓨터») — 내 컴퓨터 목록에서 «이 PC» 를 찾는 열쇠. 구 앱은 이 칸이 없다(화면은 표시 없이 그린다).
    node: { running: ns === "running" || ns === "zombie", connected: typeof st.nodeConnected === "boolean" ? st.nodeConnected : null, id: typeof st.nodeId === "string" && st.nodeId ? st.nodeId : null },
    autolaunch: st.appAutoLaunch === true,
    gatewayUrl: typeof st.gatewayUrl === "string" && st.gatewayUrl ? st.gatewayUrl : null,
    account: typeof account === "string" && account ? account : null,
    busy: typeof busy === "string" && busy ? busy : null,
  };
}

/**
 * (#6535) 화면이 «이 PC 가 어디에 연결됐나» 를 읽는 칸 — gatewayUrl · workspaceLink · canLink · multiple. main computerState 가 computerStateOf 의 답에 얹는다.
 *  · live — 이 PC 에 살아 있는 연결이 있나(cli-login pcLinkLive).
 *    ★ 없으면(로그아웃이 남긴 gateway-url 한 줄뿐) 그 주소를 «이 PC 가 매인 곳» 으로 싣지 않고 workspaceLink 도 싣지 않는다. 실으면 화면이
 *     «다른 워크스페이스에 연결된 PC» 로 읽고 «라이블리 도구를 업데이트해 주세요» 를 권했다 — 그 업데이트는 옛 워크스페이스의 CLI 로그인을 요구해
 *     «먼저 `lively login` 을 실행하세요» 로 막혔다(윈도우 실측 2026-12-17). 연결이 없는 PC 는 «이 PC 설정» 을 권한다(web computerHead).
 *  · linked — 이 PC 의 연결이 지금 화면의 워크스페이스다(main: presentGateway() === 지금 보는 곳). present 는 그 주소.
 *  · account — 계정으로 들어온 워크스페이스 화면인가. 아니면(회사 서버 토큰 판) workspaceLink · canLink · multiple 을 싣지 않는다(종전 그대로).
 *  · links — 여러 곳 연결 목록(main pcLinks — 없으면 null, 있으면 배열) · caps — `lively status` 의 caps.
 * @param {{ live:boolean, linked:boolean, present:string, gatewayUrl:string|null, links:Array|null, account:boolean, caps?:string[] }} o
 * @returns {{ gatewayUrl:string|null, workspaceLink?:"connected"|"available", canLink?:boolean, multiple?:boolean }}
 */
export function computerLinkView({ live, linked, present, gatewayUrl, links, account, caps }) {
  const url = typeof gatewayUrl === "string" && gatewayUrl ? gatewayUrl : null;
  const out = { gatewayUrl: linked && present ? present : live === true ? url : null };
  if (account === true) {
    if (live === true && (url || links)) out.workspaceLink = linked ? "connected" : "available";
    out.canLink = Array.isArray(caps) && caps.includes("workspace-links");
    out.multiple = !!links;
  }
  return out;
}

/** `lively status --json` 의 harness 축 → { id: 연결됐나 }. 아는 도구만, 참일 때만 참(모름 · 구 CLI = 전부 false). */
export function harnessWiredFrom(result) {
  const h = result && typeof result === "object" && result.harness && typeof result.harness === "object" ? result.harness : {};
  const out = {};
  for (const id of HARNESS_ORDER) out[id] = !!(h[id] && h[id].wired === true);
  return out;
}

/**
 * setupApply 의 입력 — `{ tools: [id] }` 만 읽는다. 허용 목록에 없는 id 가 하나라도 있으면 **통째로 거절**한다
 *  (조용히 빼면 사람이 고른 것이 사라지고, 통과시키면 그 글이 argv 로 간다). 순서는 화면 순서(HARNESS_ORDER)로 정리한다.
 * @returns {{ok:true, tools:string[]} | {ok:false, error:string}}
 */
export function parseSetupTools(opts) {
  const bad = { ok: false, error: "연결할 AI 도구 목록이 올바르지 않습니다." };
  if (!opts || typeof opts !== "object" || Array.isArray(opts) || !Array.isArray(opts.tools)) return bad;
  if (opts.tools.length > 32 || !opts.tools.every((x) => typeof x === "string")) return bad;
  let list;
  try { list = harnessList(opts.tools); } catch (e) { return { ok: false, error: e.message }; }
  if (!list.length) return { ok: false, error: "연결할 AI 도구를 하나 이상 고르세요." };
  return { ok: true, tools: HARNESS_ORDER.filter((id) => list.includes(id)) };
}

/** setAutolaunch 의 입력 — `{ on: boolean }`. 참 · 거짓 **그 값**만 받는다("false" 같은 글을 참으로 읽지 않는다). */
export function parseAutolaunch(arg) {
  const on = arg && typeof arg === "object" && !Array.isArray(arg) ? arg.on : undefined;
  return typeof on === "boolean" ? { ok: true, on } : { ok: false, error: "자동 시작 값이 올바르지 않습니다." };
}

/**
 * 설정을 어느 워크스페이스에 · 어떤 로그인으로 걸지.
 *  · 계정으로 들어온 워크스페이스를 보고 있으면("account") 그 워크스페이스의 토큰을 계정 세션으로 받아 건다(app-first.grantToken).
 *  · 회사 서버에 직접 로그인한 사람이면("token") 이 컴퓨터에 있는 그 로그인으로 건다.
 *  · 계정 홈을 보고 있거나(워크스페이스를 아직 안 골랐다) 어느 워크스페이스인지 모르면 걸지 않는다 — 엉뚱한 곳에 이 컴퓨터를 붙이지 않는다.
 * @param {{ account:boolean, selected:string|null, cloud:string, workspaceId:string|null, gatewayUrl:string|null, hasToken:boolean }} o
 * @returns {{mode:"account", gateway:string, workspaceId:string} | {mode:"token", gateway:string} | {error:string}}
 */
export function setupTargetOf({ account, selected, cloud, workspaceId, gatewayUrl, hasToken }) {
  if (selected) {
    if (selected === cloud) return { error: "워크스페이스를 먼저 연 뒤에 설정하세요." };
    if (!account) return { error: "다시 로그인한 뒤에 설정하세요." };
    if (!workspaceId) return { error: "이 워크스페이스를 다시 연 뒤에 설정하세요." };
    return { mode: "account", gateway: selected, workspaceId };
  }
  if (hasToken && gatewayUrl) return { mode: "token", gateway: gatewayUrl };
  return { error: "먼저 로그인하세요." };
}

/** 설정이 밟을 걸음(줄) — 확인 창의 글과 진행 알림이 같은 목록을 쓴다(창에 안 적은 것을 깔지 않는다). */
/**
 *  toolsOnly(#6015) — AI 로그인에 그 도구가 없어 **도구만** 깔 때. 작업 폴더 · 노드 줄이 없다(그 일은 하지 않는다 — main applySetup 이
 *   줄이 있는 걸음만 밟는다). 사람이 누른 것은 «ChatGPT 연결» 이지 «이 컴퓨터를 웹에서 쓰기» 가 아니다.
 */
export function setupRows({ tools, detected, cliUsable, workRoot, node, toolsOnly }) {
  const found = Array.isArray(detected) ? detected : [];
  return [
    { id: "cli", label: cliUsable ? "라이블리 명령어 확인 · 로그인 저장" : "라이블리 명령어 설치 · 로그인 저장", status: "wait" },
    ...tools.filter((h) => !found.includes(h)).map((h) => ({ id: `install:${h}`, label: `${label(h)} 설치`, status: "wait", harness: h })),
    { id: "connect", label: `AI 도구 연결 · ${tools.map(label).join(", ")}`, status: "wait" },
    ...(toolsOnly ? [] : [{ id: "workroot", label: `작업 폴더 등록 · ${workRoot}`, status: "wait" }]),
    ...(node && !toolsOnly ? [{ id: "node", label: "웹에서 이 컴퓨터 쓰기 켜기", status: "wait" }] : []),
  ];
}

const CONFIRM_TAIL = "\n\n워크스페이스 화면이 요청한 작업입니다. 직접 누른 것이 아니라면 [취소] 를 누르세요.";
/** 네이티브 확인 창의 공통 꼴 — 기본 단추는 언제나 [취소](1)다. */
const confirmSpec = (ok, message, detail) => ({ type: "question", buttons: [ok, "취소"], defaultId: 1, cancelId: 1, noLink: true, message, detail: detail + CONFIRM_TAIL });

/**
 * 앱 주소(lively://open?code=…)로 **다른 계정**이 들어오려 할 때의 확인 창 — 링크는 누구나 만들어 보낼 수 있다(deep-link.accountSwitchPlan).
 *  새 계정의 이메일을 그대로 보이고, 기본 단추는 [취소] 다. current 를 모르면(못 물었다) «다른 계정» 이라고만 말한다.
 */
export function accountSwitchConfirmSpec({ current, next }) {
  const nxt = typeof next === "string" && next ? next.slice(0, 320) : "다른 계정";
  const cur = typeof current === "string" && current ? current.slice(0, 320) : null;
  return { type: "question", buttons: ["계정 바꾸기", "취소"], defaultId: 1, cancelId: 1, noLink: true,
    message: `${nxt} 계정으로 바꿀까요?`,
    detail: `이 앱은 지금 ${cur ? `${cur} 계정` : "다른 계정"}으로 로그인돼 있습니다. 바꾸면 워크스페이스 화면과 이 컴퓨터 설정이 새 계정을 따릅니다.\n\n방금 직접 [라이블리 앱 열기] 를 누른 것이 아니라면 [취소] 를 누르세요.` };
}

/**
 * 새 PC 에서 앱이 먼저 권하는 «라이블리 도구 설치» 의 확인 창(#6015 auto-tool.mjs) — 화면이 청한 일이 아니라 앱이 권하는 일이라
 *  CONFIRM_TAIL(«워크스페이스 화면이 요청한 작업») 을 붙이지 않는다. 링크로 로그인된 판이면 뒤의 앱 창에 그 워크스페이스가 떠 있다.
 *  ⚠ 단추 순서가 곧 답의 번호다 — auto-tool.mjs 의 ANSWER_INSTALL(0) · ANSWER_CANCEL(1) 과 같아야 한다(auto-tool.test.mjs C3 · B10).
 */
export function autoToolConfirmSpec({ canCancel = true } = {}) {
  //  원준 2026-12-10 — 한 줄로 무엇이 되는지만. 작은 부연 글(detail)은 두지 않는다. [나중에] 는 없다.
  //  canCancel — 앱 주소(링크)로 로그인된 계정일 때만 [취소] 를 준다(auto-tool.mjs 머리말 ⚠). 그때는 Enter · Esc 가 [취소] 다.
  const message = "이 PC에서 라이블리 AI를 쓸 수 있게 설정합니다";
  return canCancel
    ? { type: "question", buttons: ["설정하기", "취소"], defaultId: 1, cancelId: 1, noLink: true, message }
    : { type: "info", buttons: ["설정하기"], defaultId: 0, cancelId: 0, noLink: true, message };
}

/**
 * (#6095) 입장 직후 앱이 시작한 이 PC 설정(auto-tool)이 **실패했을 때** 띄우는 알림 창 — 실패가 아니면 null.
 *  왜: 종전엔 그 결과를 버려서(main kickAutoTool) 실패해도 아무 말이 없었고, 다음 실행에서 같은 확인 창만 다시 떴다
 *   (2026-12-11 새 Windows PC 실측 — psmux 를 깐 뒤 못 찾아 노드를 못 켰는데 사람은 이유를 볼 길이 없었다. 세션은 중앙에서 떴다).
 *  사유는 CLI 가 만든 글이라 토큰 꼴을 가린다(redact). 사유가 비었으면 그렇다고 말한다(빈 창을 띄우지 않는다).
 * @param {{ran?:boolean, ok?:boolean, error?:string}|null|undefined} r  autoTool.kick 의 답
 */
export function autoToolFailSpec(r) {
  if (!r || typeof r !== "object" || r.ran !== true || r.ok === true) return null;
  const reason = redact(typeof r.error === "string" ? r.error : "").trim() || "이유를 확인하지 못했습니다.";
  return {
    type: "warning", buttons: ["확인"], defaultId: 0, cancelId: 0, noLink: true,
    message: "이 PC 설정을 마치지 못했습니다",
    detail: `${reason}\n\n설정 > 내 컴퓨터에서 다시 켤 수 있습니다.`,
    reason,
  };
}
/** (#6095) 설정 실패를 남기는 기록 파일의 한 줄 — `<ISO 시각> <무엇> 실패: <사유 한 줄>`. 사유의 줄바꿈은 « / » 로 잇는다(한 줄 = 한 건). */
export function setupFailLogLine(at, what, error) {
  const iso = at instanceof Date && !Number.isNaN(at.getTime()) ? at.toISOString() : new Date(0).toISOString();
  const reason = redact(typeof error === "string" ? error : String(error ?? "")).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(" / ") || "이유 없음";
  return `${iso} ${String(what || "작업")} 실패: ${reason}\n`;
}
/** setupApply 전에 띄우는 확인 창 — **무엇을 까는지 전부** 적는다(줄 목록은 setupRows 와 같은 것). target = 연결할 워크스페이스 주소의 호스트. */
export function setupConfirmSpec({ rows, target }) {
  const lines = (rows || []).map((r) => `· ${r.label}`);
  return confirmSpec("설정하기", "이 컴퓨터에 라이블리를 설정할까요?",
    `${target ? `연결할 워크스페이스: ${target}\n\n` : ""}다음을 이 컴퓨터에 설치·변경합니다.\n${lines.join("\n")}`);
}
/**
 * (#6015) AI 로그인에 그 도구가 이 컴퓨터에 없을 때 띄우는 확인 창 — 무엇을 까는지 전부 적는다(줄 목록 = setupRows 의 toolsOnly).
 *  service = 사람이 연결하려는 것(ChatGPT) · tool = 깔 도구(Codex). 둘 다 메인의 고정 표에서 온다(ai-login-local AI_LOGIN_LOCAL).
 *  (#6220) 가져오기의 Claude [연결] 도 이 창으로 묻는다(표 AI_TOOL_ON_CONNECT · use:true).
 */
export function aiToolInstallConfirmSpec({ rows, target, service, tool, use = false }) {
  const lines = (rows || []).map((r) => `· ${r.label}`);
  //  use(#6220) — 연결할 때 도구만 까는 길(Claude). 로그인은 이 컴퓨터에서 하지 않으므로 «로그인에 필요» 가 아니라 «이 컴퓨터에서 쓰려면» 이다.
  const why = use ? `${service}를 이 컴퓨터에서 쓰려면 ${tool}가 필요합니다.` : `${service} 로그인에 ${tool}가 필요합니다.`;
  return confirmSpec("설치", `${tool}를 설치할까요?`,
    `${why}\n\n${target ? `연결할 워크스페이스: ${target}\n\n` : ""}다음을 이 컴퓨터에 설치·변경합니다.\n${lines.join("\n")}`);
}
/**
 * (#6250) 이 PC 에 **있는데 라이블리와 이어지지 않은** AI 도구를 잇기 전에 띄우는 확인 창 — 설치는 하지 않는다(줄 목록에 «설치» 가 없다).
 *  라이블리를 깐 뒤에 도구를 따로 깔았거나 연결이 지워진 PC 다(라이블리를 깔 때 이미 있던 도구는 설치가 잇는다).
 */
export function aiToolWireConfirmSpec({ rows, target, service, tool }) {
  const lines = (rows || []).map((r) => `· ${r.label}`);
  return confirmSpec("연결", `${tool}를 라이블리와 연결할까요?`,
    `이 컴퓨터의 ${tool}가 아직 라이블리와 연결되어 있지 않습니다. ${service}를 라이블리에서 쓰려면 연결해야 합니다.\n\n${target ? `연결할 워크스페이스: ${target}\n\n` : ""}다음을 이 컴퓨터에 설치·변경합니다.\n${lines.join("\n")}`);
}
/**
 * kitUpdate 전에 띄우는 확인 창.
 *  loginTo(#6535) — 이 PC 의 라이블리 도구가 어디에도 로그인돼 있지 않아, 업데이트 전에 앱의 로그인으로 그 워크스페이스에 로그인할 때 그 주소.
 *   새로 잇는 일이라 창에 적는다(적지 않은 곳에 로그인하지 않는다 — main syncCliLogin 은 이 확인을 받은 뒤에만 한다).
 */
export function kitUpdateConfirmSpec({ kitVersion, loginTo = null }) {
  const login = typeof loginTo === "string" && loginTo ? `\n\n업데이트하기 전에 이 PC의 라이블리 도구를 앱의 로그인으로 ${loginTo.slice(0, 200)}에 연결합니다.` : "";
  return confirmSpec("업데이트", "라이블리 키트를 업데이트할까요?",
    `이 컴퓨터에 설치된 라이블리 키트(명령어 · 훅 · AI 도구 연결)를 최신으로 바꿉니다.${kitVersion ? `\n지금 버전: ${kitVersion}` : ""}${login}`);
}
/** nodeStart 전에 띄우는 확인 창 — 노드를 켜면 워크스페이스가 이 컴퓨터에서 세션(명령)을 돌릴 수 있다.
 *  끄는 쪽은 앱이 묻지 않는다(좁히는 동작) — 웹 설정 칸이 자기 확인 창을 띄운다(web/v2/me-computer.ts setNode).
 *  문구는 원준 2026-12-09 지정(워크스페이스 주소를 적지 않는다 — target 은 받기만 한다). */
export function nodeStartConfirmSpec({ loginTo = null } = {}) {
  //  (#6535) 켜기 전에 이 PC 의 라이블리 도구를 앱의 로그인으로 그 워크스페이스에 잇는 판이면 그 주소를 적는다 — 적지 않은 곳에 로그인하지 않는다
  //   (격리 리뷰 2026-12-17: 로그아웃 뒤의 PC 에서 [켜기] 가 새 워크스페이스에 잇는데 창이 어디인지 말하지 않았다). 그 밖엔 원준 지정 문구 그대로.
  const login = typeof loginTo === "string" && loginTo ? `\n\n켜기 전에 이 PC의 라이블리 도구를 앱의 로그인으로 ${loginTo.slice(0, 200)}에 연결합니다.` : "";
  return confirmSpec("켜기", "라이블리에서 이 PC를 사용할 수 있게 할까요?",
    `켜 두어야 라이블리의 워크스페이스에서 이 PC를 사용할 수 있습니다.${login}`);
}
/**
 * 앱이 물어볼 수 없는 종류의 CLI 질문에 돌려줄 답 — 답하지 않으면 CLI 가 매달린다.
 *  secret(토큰 받아 적기 — 브라우저 로그인을 모르는 구 서버): 빈 글. CLI 가 «토큰이 없다» 고 말하며 끝난다.
 *  그 밖: 아니오(false) — 모르는 질문에 «예» 라고 답하지 않는다.
 */
export function promptFallback(p) { return p && p.kind === "secret" ? "" : false; }
/** CLI 가 사람에게 묻는 예/아니오(confirm 프롬프트) — 종전엔 설치 창의 카드였다. 글은 CLI 가 만든 것이다. */
export function cliPromptSpec(p) {
  const def = !!(p && p.default);
  return { type: "question", buttons: ["예", "아니오"], defaultId: def ? 0 : 1, cancelId: 1, noLink: true, message: String((p && p.label) || "계속할까요?").slice(0, 600) };
}

const STATUS_TEXT = { start: "진행 중", run: "진행 중", done: "완료", fail: "실패", skip: "건너뜀" };
//  토큰 꼴의 글은 화면으로 보내기 전에 가린다 — CLI 가 토큰을 찍는 자리는 없지만, 원격 페이지로 가는 줄이라 한 번 더 막는다.
//  ⚠ 웹으로 가는 글은 **전부** 이 규칙을 거친다(진행 줄 · 실패 사유 · 점검 결과 · 로그 꼬리) — 한 갈래라도 빠지면 그게 구멍이다.
const TOKEN_LIKE = /\blv[a-z]?_[A-Za-z0-9_-]{12,}/g;
//  접두 없는 긴 비밀(계정 세션 서명 · 1회용 넘김 코드 = base64url 43자)도 가린다 — CLI 오류 줄에 섞여 화면으로 가지 않게(#5965 격리 리뷰).
//   43자 미만(git 커밋 40자 · uuid 36자)은 그대로 둔다.
const LONG_SECRET = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43,}(?![A-Za-z0-9_-])/g;
const mask = (s) => String(s || "").replace(TOKEN_LIKE, "lv…(가림)").replace(LONG_SECRET, "(가림)");
const redact = (s) => appWords(mask(s)).slice(0, 2000);

/**
 * (#6535) CLI 가 터미널의 사람에게 하는 «`lively login` 을 실행하세요» 를 앱 화면의 말로 바꾼다.
 *  앱이 부른 CLI 의 오류 · 점검 글은 그대로 원격 페이지(설정 «내 컴퓨터»)로 간다 — 그 글이 터미널 명령을 시키면 앱만 쓰는 사람은 할 수 있는 일이 없다
 *  (상민 2026-12-17 «지금 이게 뭐야 유저가 터미널 열고 LIVELY LOGIN하라고? 비개발자는뭔소린지 이해도못할텐데?»).
 *  빠진 로그인은 앱이 먼저 맞춘다(main syncCliLogin). 그래도 남은 글만 여기서 바꾼다. 점검 결과는 여러 줄이라 줄마다 보고, 들여쓰기는 둔다.
 *  ⚠ 웹으로 가는 글은 전부 redact 를 거친다(가림 규칙 머리말) — 그래서 이 바꿈도 거기 한 곳에 둔다. 진행 · 실패 · 점검 · 업데이트 결과가 다 여기를 지난다.
 */
const LOGIN_CMD = /lively\s+login/i;
export function appWords(s) {
  const text = String(s ?? "");
  if (!LOGIN_CMD.test(text)) return text;
  return text.split("\n").map((line) => {
    if (!LOGIN_CMD.test(line)) return line;
    const lead = /^\s*/.exec(line)[0];
    if (/^\s*→/.test(line)) return `${lead}→ ${CLI_LOGIN_TEXT.fix}`;   // 점검의 «고치는 법» 줄(doctorReport)
    if (/게이트웨이 주소/.test(line)) return lead + CLI_LOGIN_TEXT.notLinked;
    if (/유효하지 않|만료|해제/.test(line)) return lead + CLI_LOGIN_TEXT.expired;
    return lead + CLI_LOGIN_TEXT.notSignedIn;
  }).join("\n");
}

/** CLI 이벤트 → 웹에 보낼 진행 한 줄 `{ step, text }`. 진행이 아닌 이벤트(prompt · start · end · result)는 null. */
export function progressOfCliEvent(e) {
  if (!e || typeof e !== "object") return null;
  if (e.t === "step") {
    const st = STATUS_TEXT[e.status];
    return { step: String(e.id || "step").slice(0, 80), text: redact(`${e.label || e.id || ""}${st ? ` — ${st}` : ""}`) };
  }
  if (e.t === "notice" && e.message) return { step: "notice", text: redact(e.message) };
  return null;
}
/** 설정의 한 줄(setupRows) → 진행 한 줄. */
export function progressOfRow(row) {
  if (!row || !row.id) return null;
  const st = STATUS_TEXT[row.status];
  return { step: String(row.id), text: redact(`${row.label}${st ? ` — ${st}` : ""}${row.status === "fail" && row.reason ? `: ${row.reason}` : ""}`) };
}
/** 로그 한 줄(CLI 의 stderr · 앱의 알림 문장) → 진행 한 줄(step "log"). */
export function progressOfLog(l) {
  const line = l && typeof l === "object" ? l.line : l;
  return typeof line === "string" && line.trim() ? { step: "log", text: redact(line) } : null;
}
/** 다리 동작의 실패 사유 → 진행 한 줄(step "error"). 사유는 CLI · 예외가 만든 글이라 같은 규칙으로 가린다. 빈 사유는 null. */
export function progressOfError(err) {
  const text = redact(err && typeof err === "object" ? err.message : err);
  return text.trim() ? { step: "error", text } : null;
}
/** 노드 로그의 꼬리 → 웹에 줄 글. 길이는 log-view.tailText 가 이미 줄였다 — 여기서는 토큰 꼴만 가린다(자르지 않는다). */
export function logTailOf(text) { return mask(text); }

/** 설정이 끝났다 — 줄들의 결과를 `{ ok, error? }` 로. 실패한 줄이 있으면 그 사유를 모은다. */
export function setupResultOf(rows) {
  const failed = (rows || []).filter((r) => r.status === "fail");
  if (!failed.length) return { ok: true };
  return { ok: false, error: redact(failed.map((r) => `${r.label}: ${r.reason || "실패했습니다."}`).join("\n")) };
}

/** 설치 뒤 작업 폴더·노드에 필요한 파일을 확인하고, 빠졌으면 키트를 한 번 복구한다. */
export async function repairSetupKit(rows, hasFile, repair) {
  const hasRow = (id) => (rows || []).some((r) => r.id === id);
  const required = [
    ...(hasRow("workroot") ? [
      { file: "hooks/record-scope.mjs", label: "기록 범위" },
      { file: "hooks/stdio-launch.mjs", label: "기록 범위 보조 파일" },
    ] : []),
    ...(hasRow("node") ? [{ file: "lib/cmd-node.mjs", label: "노드" }] : []),
  ];
  const missing = () => required.filter((f) => !hasFile(f.file)).map((f) => f.label);
  const before = missing();
  if (!before.length) return [];
  try { await repair(before); } catch { /* 재검사 결과로 실패를 보고한다 */ }
  return missing();
}

/** `lively doctor --json` 의 결과 → `{ ok, text }`. 권고(advisory)는 실패로 세지 않는다(CLI 의 판정과 같다). */
export function doctorReport(r) {
  const checks = r && r.result && Array.isArray(r.result.checks) ? r.result.checks : null;
  if (!checks) return { ok: false, text: redact((r && r.error) || "점검 결과를 읽지 못했습니다.") };
  const bad = checks.filter((c) => c && !c.pass && !c.advisory);
  const lines = checks.filter(Boolean).map((c) => `${c.pass ? "✓" : c.advisory ? "!" : "✗"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}${!c.pass && c.fix ? `\n    → ${c.fix}` : ""}`);
  return { ok: !!r.ok && !bad.length, text: redact(lines.join("\n")) };
}
/** `lively update` 의 결과 → `{ ok, text }`. */
export function kitUpdateReport(r, kitVersion) {
  if (r && r.ok) return { ok: true, text: kitVersion ? `키트를 업데이트했습니다. (버전 ${kitVersion})` : "키트를 업데이트했습니다." };
  return { ok: false, text: redact((r && r.error) || "키트를 업데이트하지 못했습니다.") };
}

/**
 * 앱 업데이트 확인의 결과 → `{ status, version? }`.
 *  "ready"   받아 뒀고 지금 적용할 수 있다(적용은 livelyDesktop.update.apply)  · "staging" 받았고 설치 준비 중(mac 설치기 인계)
 *  "latest"  최신이다 · "disabled" 이 빌드는 자동 업데이트를 하지 않는다(개발 실행 · 서명 없음 · 끔) · "error" 확인하지 못했다
 */
export function updateCheckStatus({ enabled, ready, downloaded, failed }) {
  if (ready) return { status: "ready", version: String(ready) };
  if (downloaded) return { status: "staging", version: String(downloaded) };
  if (!enabled) return { status: "disabled" };
  return failed ? { status: "error" } : { status: "latest" };
}

// 등록 확인은 지금 보고 있는 연결에서만 한다. 기존 한 곳짜리 설치는 루트를 그대로 쓴다.
export function nodeRegistrationParts(links, gateway) {
  if (!links) return ["node-agent.env"];
  const link = links.find(l => l.gateway === gateway && l.active);
  if (!link) return null;
  if (link.original) return ["node-agent.env"];
  return /^[a-f0-9]{24}$/.test(link.id || "") ? ["workspace-links", link.id, ".lively", "node-agent.env"] : null;
}
