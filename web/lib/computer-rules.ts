// computer-rules.ts — 설정 «이 컴퓨터» 의 **판정**(#5965 «창은 하나»). DOM · 다리(livelyDesktop)를 모른다(표로 테스트한다).
//
//  데스크톱 앱이 따로 띄우던 창(«웹에서 이 컴퓨터를 쓸 수 있습니다» — 설치 · 연결 상태 · 점검)을 없애고, 그 일을 워크스페이스 화면의
//  설정 칸이 한다. 앱은 상태(ComputerState — desktop/main/computer-bridge.mjs computerStateOf)를 주고, 화면은 그걸 읽어
//  «지금 무엇을 말하고 무엇을 권할까» 를 정한다. 그 판정이 여기다.

export interface ComputerTool { id: string; label: string; detected: boolean; installed: boolean }
export interface ComputerState {
  workspaceLink?: 'connected' | 'available';
  canLink?: boolean;
  multiple?: boolean;
  appVersion: string;
  kitVersion: string | null;
  cli: { found: boolean; outdated: boolean; broken: boolean };
  setup: { done: boolean; skipped: boolean };
  tools: ComputerTool[];
  /** running = 이 컴퓨터를 웹에서 쓰게 하는 연결이 도는가 · connected = 워크스페이스가 보는 연결(null = 모름). */
  node: { running: boolean; connected: boolean | null; id: string | null };
  autolaunch: boolean;
  /** 이 컴퓨터가 매인 워크스페이스 주소 — 지금 화면이 보는 워크스페이스와 다를 수 있다. */
  gatewayUrl: string | null;
  account: string | null;
  /** 지금 도는 작업의 이름. 없으면 null. */
  busy: string | null;
}

const bool = (v: unknown): boolean => v === true;
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * 앱이 준 값을 화면이 쓸 모양으로 읽는다 — 객체가 아니거나 도구 목록이 없으면 null(상태를 모른다).
 *  빠진 칸은 «아니다 · 모른다» 쪽으로 채운다(연결됐다 · 끝났다고 거짓말하지 않는다).
 */
export function readComputerState(raw: unknown): ComputerState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.tools)) return null;
  const cli = obj(o.cli), setup = obj(o.setup), node = obj(o.node);
  const tools: ComputerTool[] = [];
  for (const t of o.tools) {
    const r = obj(t);
    if (typeof r.id !== 'string' || !r.id) continue;
    tools.push({ id: r.id, label: typeof r.label === 'string' && r.label ? r.label : r.id, detected: bool(r.detected), installed: bool(r.installed) });
  }
  return {
    ...(o.workspaceLink === 'connected' || o.workspaceLink === 'available' ? {
      workspaceLink: o.workspaceLink, canLink: bool(o.canLink), multiple: bool(o.multiple),
    } : {}),
    appVersion: typeof o.appVersion === 'string' ? o.appVersion : '',
    kitVersion: strOrNull(o.kitVersion),
    cli: { found: bool(cli.found), outdated: bool(cli.outdated), broken: bool(cli.broken) },
    setup: { done: bool(setup.done), skipped: bool(setup.skipped) },
    tools,
    //  id — 내 컴퓨터 목록에서 «이 PC» 를 찾는 열쇠(#5965). 구 앱은 싣지 않는다 → null(표시 없이 그린다).
    node: { running: bool(node.running), connected: typeof node.connected === 'boolean' ? node.connected : null, id: strOrNull(node.id) },
    autolaunch: bool(o.autolaunch),
    gatewayUrl: strOrNull(o.gatewayUrl),
    account: strOrNull(o.account),
    busy: strOrNull(o.busy),
  };
}

/** 주소의 출처(scheme://host[:port]) — 못 읽으면 null. */
function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).origin; } catch { return null; }
}
/**
 * 이 컴퓨터가 매인 워크스페이스가 지금 화면의 워크스페이스인가.
 *  매인 곳을 모르면(아직 설정 전 · 주소가 깨짐) «다르다» 고 하지 않는다 — 모르는 것을 경고로 띄우지 않는다.
 */
export function boundElsewhere(gatewayUrl: string | null, hereOrigin: string): boolean {
  const g = originOf(gatewayUrl), h = originOf(hereOrigin);
  return !!g && !!h && g !== h;
}

export type ComputerAction = 'link' | 'setup' | 'node-start' | 'kit-update';
export interface ComputerHead {
  /** ok = 다 됐다 · todo = 할 일이 남았다 · warn = 고쳐야 한다 · busy = 지금 도는 중. */
  tone: 'ok' | 'todo' | 'warn' | 'busy';
  title: string;
  body: string;
  /** 머리말 옆에 둘 주된 버튼. 없으면 null. */
  action: ComputerAction | null;
}

/**
 * 도는 작업의 이름(앱이 보낸 `busy` — desktop main 의 computerBusy · 도는 명령의 종류) → 사람에게 보일 글.
 *  종전엔 이름을 그대로 보였다(«setup»). 모르는 이름(새 앱의 새 동작)은 이름을 보이지 않고 기다려 달라고만 한다.
 */
const BUSY_TEXT: Record<string, string> = {
  'tool-install': '라이블리 도구를 설치하고 있습니다.',
  setup: '이 PC를 설정하고 있습니다.',
  'ai-login': 'AI 계정에 로그인하고 있습니다.',
  'ai-tool': 'AI 도구를 설치하고 있습니다.',
  doctor: '이 PC를 점검하고 있습니다.',
  'kit-update': '라이블리 도구를 업데이트하고 있습니다.',
  update: '라이블리 도구를 업데이트하고 있습니다.',
  'node-start': '웹에서 이 PC 쓰기를 켜고 있습니다.',
  'node-stop': '웹에서 이 PC 쓰기를 끄고 있습니다.',
};
export function busyText(busy: string): string {
  return Object.prototype.hasOwnProperty.call(BUSY_TEXT, busy) ? BUSY_TEXT[busy] : '잠시만 기다려 주세요.';
}

/**
 * 머리말 — 지금 이 컴퓨터의 상태를 **한 가지**로 말한다. 여러 가지가 겹치면 먼저 풀어야 하는 것부터(위에서 아래로):
 *   도는 중 → 도구가 없거나 망가짐 → 설정 전 → 다른 워크스페이스에 매임 → 도구가 낡음 → 연결됨 → 연결 중 → 꺼짐
 */
export function computerHead(s: ComputerState, hereOrigin: string): ComputerHead {
  if (s.busy) return { tone: 'busy', title: '작업하는 중입니다', body: busyText(s.busy), action: null };
  if (!s.cli.found || s.cli.broken) {
    return {
      tone: 'warn', action: 'setup',
      title: s.cli.broken ? '라이블리 도구가 손상됐습니다' : '라이블리 도구가 아직 설치되지 않았습니다',
      body: '이 PC의 AI 도구와 라이블리를 잇는 도구입니다. 설정을 시작하면 이 PC에 있는 AI 도구를 연결합니다.',
    };
  }
  if (s.workspaceLink === 'available') {
    if (!s.canLink) return { tone: 'warn', title: '라이블리 도구를 업데이트해 주세요',
      body: '기존 연결을 유지하면서 여기에 연결하려면 업데이트가 필요합니다.', action: 'kit-update' };
    return { tone: 'todo', title: '이 워크스페이스에서도 이 PC를 쓸 수 있습니다',
      body: '여기에 연결해도 다른 워크스페이스와 진행 중인 세션은 그대로 유지됩니다.', action: 'link' };
  }
  if (!s.setup.done && s.workspaceLink !== 'connected') {
    return {
      tone: 'todo', action: 'setup',
      title: s.setup.skipped ? '이 PC 설정을 미뤄 두셨습니다' : '이 PC 설정이 남아 있습니다',
      body: '설정을 시작하면 이 PC에 있는 AI 도구를 연결합니다. 연결한 AI는 라이블리의 지식과 프로젝트를 보고 일합니다.',
    };
  }
  if (boundElsewhere(s.gatewayUrl, hereOrigin)) {
    return { tone: 'warn', action: null, title: '데스크톱 앱을 업데이트해 주세요',
      body: '기존 연결을 유지하면서 여기에 연결하려면 최신 앱이 필요합니다.' };
  }
  if (s.cli.outdated) {
    return { tone: 'warn', action: 'kit-update', title: '라이블리 도구가 오래됐습니다', body: '새 버전으로 업데이트하면 이 PC의 AI 도구가 최신 기능을 씁니다.' };
  }
  if (s.node.running && s.node.connected === true) {
    return { tone: 'ok', action: null, title: '웹에서 이 PC를 쓸 수 있습니다', body: '이 PC가 켜져 있으면 다른 컴퓨터에서 로그인해도 이 PC의 AI를 쓸 수 있습니다.' };
  }
  if (s.node.running) {
    return { tone: 'todo', action: null, title: '워크스페이스에 연결하는 중입니다', body: '잠시 뒤에도 그대로면 아래 점검 · 업데이트에서 점검해 보세요.' };
  }
  return { tone: 'todo', action: 'node-start', title: '웹에서 이 PC 쓰기가 꺼져 있습니다', body: '켜면 다른 컴퓨터에서 로그인해도 이 PC의 AI를 쓸 수 있습니다.' };
}

/**
 * 이 도구가 «연결됨» 인가 — 이 PC 에 있고(detected) **그리고** 라이블리가 이어 뒀다(installed = `lively status` 의 wired).
 *  ★ #6173 배선만으로는 연결이 아니다. wired 는 «그 도구의 설정 파일에 라이블리 훅이 있다» 일 뿐이라, 도구가 없어도 참일 수 있다 —
 *   구 CLI 가 AI 가 하나도 없는 새 PC 의 키트 복구(`lively update`)에서 Claude Code 없이 ~/.claude 훅을 박았고, Codex 만 연결한 사람이
 *   «Claude Code 연결됨» 을 봤다(윈도우 실측 2026-12-13). 그 판의 배선은 다음 update 마다 되살아나므로 화면이 «있다» 를 함께 본다.
 */
export function isLinked(t: ComputerTool): boolean {
  return t.installed && t.detected;
}

/**
 * 설정을 시작할 때 미리 골라 둘 AI 도구 — **이 컴퓨터에 있는 것**. 이미 연결된 것도 고른 채로 둔다
 *  (빼고 시작하면 그 도구의 연결이 빠진 줄 안다 — 연결됨은 늘 «있음» 이라 함께 고른다). 하나도 못 찾았으면 아무것도 고르지 않는다(사람이 고른다).
 *  배선만 남고 이 PC 에 없는 도구(#6173)는 고르지 않는다 — 고르면 설정이 그 도구를 깐다.
 */
export function defaultToolPicks(s: ComputerState): string[] {
  return s.tools.filter((t) => t.detected).map((t) => t.id);
}

/**
 * 머리말 상자를 그릴까(#5965 원준 «초록 상자 뭔소린지 모르겠어» → 다 잘 될 때는 뺀다).
 *  연결됨(ok)은 목록의 «연결됨» 과 같은 말이라 빼고, 꺼짐(켜기)은 바로 아래 «웹에서 이 PC 쓰기» 토글이 같은 일을 해서 뺀다.
 *  고칠 것이 있거나(설치 · 설정 · 다른 워크스페이스 · 낡음) 도는 중 · 연결 중일 때만 선다.
 */
export function headShown(h: ComputerHead): boolean {
  return h.tone !== 'ok' && h.action !== 'node-start';
}

/**
 * 도구 한 줄의 할 일(#5965 «고른 도구로 다시 설정이 뭔소린지 모르겠다») — 체크 + 아래 단추를 걷고 줄마다 바로 할 일을 둔다.
 *  linked = 연결됨(표시만) · connect = 이 PC 에 있는데 안 이음 → [연결] · install = 이 PC 에 없음 → [설치하고 연결].
 *  ★ #6173 배선만 있고 이 PC 에 없는 도구는 install 이다(isLinked) — 종전엔 «연결돼 있으면 있음은 당연하다» 로 읽어 연결됨이라 했다.
 *   이 PC 에 실제로 있는데 앱이 못 찾은 드문 판이어도 [설치하고 연결] 은 안전하다 — CLI 가 있으면 깔지 않고 잇기만 한다.
 */
export type ToolAction = 'linked' | 'connect' | 'install';
export function toolAction(t: ComputerTool): ToolAction {
  if (isLinked(t)) return 'linked';
  return t.detected ? 'connect' : 'install';
}
/**
 * 한 도구를 [연결]할 때 setupApply 에 넘길 목록 — **이미 연결된 것 + 그 도구**, 화면 순서대로.
 *  그 도구 하나만 넘기면 설정이 «이것만 연결» 로 읽혀 다른 도구의 연결을 건드릴 수 있다 — 연결된 것을 함께 실어 그대로 둔다.
 */
export function connectTools(s: ComputerState, id: string): string[] {
  //  «연결된 것» 은 isLinked 다(#6173) — 배선만 남은 도구를 실으면 setupApply 가 그 도구(Claude Code)를 깐다.
  return s.tools.filter((t) => isLinked(t) || t.id === id).map((t) => t.id);
}

/**
 * 다리가 돌려준 결과를 한 가지 모양으로 — 사람이 그만둔 것(cancelled)은 실패가 아니다.
 *  답의 꼴은 동작마다 둘이다(desktop/main/ipc-contract.mjs IPC_WEB):
 *   · 결과로 답하는 동작(설정 · 점검 · 키트 업데이트) — `{ ok, error? | text?, cancelled? }`
 *   · **상태로** 답하는 동작(켜기 · 끄기 · 자동 시작 · 나중에) — ComputerState 그 자체(ok 칸이 없다). 받았다는 것이 곧 해냈다는 뜻이고,
 *     그 동작의 실패는 진행 알림(onProgress 의 step "error")으로 따로 온다. 그래서 «ok 가 없다» 를 실패로 읽지 않는다.
 *  던진 오류 · 그 밖의 꼴은 실패다.
 */
/**
 * (#6535) 터미널 명령(«`lively login` 을 실행하세요»)을 화면에 보이지 않는다 — 앱만 쓰는 사람은 그 말로 할 수 있는 일이 없다
 *  (상민 2026-12-17 «유저가 터미널 열고 LIVELY LOGIN하라고? 비개발자는 뭔 소린지 이해도 못 할 텐데»).
 *  새 앱은 CLI 로그인을 앱의 로그인으로 맞추고, 남은 글도 앱의 말로 바꿔 보낸다(desktop/main cli-login.mjs · computer-bridge appWords).
 *  그래서 이 글이 여기까지 왔다면 옛 앱(0.1.458 까지)이다 — CLI 의 글을 그대로 넘긴다. 앱을 업데이트하면 풀린다고 알린다.
 *  줄마다 본다(점검 결과는 여러 줄이다). 같은 뜻의 줄이 여럿이면 한 번만 말한다.
 */
const CLI_LOGIN_CMD = /lively\s+login/i;
export const OLD_APP_LOGIN_TEXT = '이 PC의 라이블리 도구가 로그인되어 있지 않습니다. 「앱 업데이트 확인」으로 앱을 최신 버전으로 업데이트하면 앱의 로그인으로 이 PC를 연결할 수 있습니다.';
export function appFacingText(text: string): string {
  if (!CLI_LOGIN_CMD.test(text)) return text;
  const out: string[] = [];
  let said = false;
  for (const line of text.split('\n')) {
    if (!CLI_LOGIN_CMD.test(line)) { out.push(line); continue; }
    const lead = /^\s*/.exec(line)?.[0] ?? '';
    if (/^\s*→/.test(line)) { out.push(`${lead}→ 앱을 최신 버전으로 업데이트해 주세요.`); continue; }   // 점검의 «고치는 법» 줄
    if (!said) { out.push(lead + OLD_APP_LOGIN_TEXT); said = true; }
  }
  return out.join('\n');
}

export function actionResult(r: unknown): { ok: boolean; cancelled: boolean; text: string } {
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    const o = r as { ok?: unknown; cancelled?: unknown; error?: unknown; text?: unknown; tools?: unknown };
    const text = appFacingText(typeof o.text === 'string' ? o.text : typeof o.error === 'string' ? o.error : '');
    if (o.cancelled === true) return { ok: false, cancelled: true, text };
    if (!('ok' in o) && Array.isArray(o.tools)) return { ok: true, cancelled: false, text: '' };
    return { ok: o.ok === true, cancelled: false, text };
  }
  return { ok: false, cancelled: false, text: '' };
}
