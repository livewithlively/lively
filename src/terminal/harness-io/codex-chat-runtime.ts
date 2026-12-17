// codex 세션의 **대화 런타임** (#2055 P2) — 세션 하나당 app-server 하나를 쥐고 산다.
//
//  ── 무엇을 대체하나 ──
//  종전 쓰기 축은 tmux send-keys(아웃박스 경유)였다. 그 경로는 세션이 로그인 화면·대화상자에 걸려 있으면
//  **글자가 조용히 사라진다**(화면에 안 들어가고 에러도 없다). 여기서는 `turn/start` 로 보내고 **실패가 값으로** 온다.
//  읽기 축은 당장 안 바꾼다 — app-server 가 턴을 돌려도 codex 는 **여전히 rollout 파일에 쓴다**(실측: 15→26줄).
//  그래서 화면의 기존 읽기 경로가 그대로 살아 있고, 이벤트 스트림(onLine)은 '지금 쓰는 중' 표시 같은 고도화에 쓴다.
//
//  ── 경계 ──
//  · 프로세스는 **그 세션의 실행 경계 안에서** 뜬다 — 매니지드면 memberSpawnArgv 로 감싸 그 멤버의 컨테이너에서 돈다.
//    게이트웨이에서 그냥 띄우면 남의 테넌트와 같은 컨테이너에서 에이전트가 명령을 실행하게 된다(격리 붕괴).
//  · ★ 스레드당 writer 는 하나다 — 우리가 쥐면 그 세션의 TUI 는 그 스레드를 못 연다. 그래서 codex 세션의
//    터미널 탭은 셸이고, 사람이 TUI 로 이어가고 싶으면 release() 로 **프로세스를 내려** 넘긴다
//    (unsubscribe 로는 안 풀린다 — 실측).
//  · 무엇이든 잘못되면 **CodexChatUnavailable 을 던진다** — 호출자가 그걸 보고 종전 경로로 폴백한다.
//    app-server 는 실험적이라(공식 문서) 폴백이 없으면 그 자체가 장애가 된다.
import fs from "node:fs";
import { nodeCodexBin } from "../node-codex-bin.js";
import os from "node:os";
import path from "node:path";
import { CodexAppServer, type AppServerTransport, type ApprovalDecision, type ApprovalRequest } from "./codex-app-server.js";
import { detachedStartSh, localRolloutPath, portAlive, sessionPort, spawnDetachedLocal, waitPort, wsTransport } from "./codex-app-server-daemon.js";
import { spawn } from "node:child_process";
import { memberShOut, memberSpawnArgv, memberWriteFile } from "../terminal-member-fs.js";   // 파일 op·멤버 자리 실행
import { MEMBER_HOME_BASE } from "../terminal-transcript.js";
import { SUPERVISOR_JS, sessionSockName, supervisorStartSh } from "./codex-as-supervisor.js";
import { sessionExecConfigured, sessionSpawnArgv } from "../session-exec.js";   // 프로세스는 세션 경계
import { harnessStateEnv, sessionPrivacyEnv } from "../catalog.js";   // #5648 — 컨테이너 안 SQLite 자리(단일 출처)
import { CODEX_APPS_FEATURE } from "../claude-ai-connectors-off.js";
import { memberAiConnectorsBlocked } from "../claude-ai-connectors-policy.js";
import type { ChatLine } from "./chat-line.js";
import { logger } from "../../log.js";
import { codexAppServerEvent } from "./codex-stream.js";              // #2439 — 하네스 무관 어휘로도 흘린다
import { emitSessionEvent, settleAll as settleBusAsks } from "./runtime-bus.js";

/** 이 세션에서는 app-server 경로를 못 쓴다 — 호출자는 종전(send-keys) 경로로 폴백한다. */
export class CodexChatUnavailable extends Error {
  /**
   * **한 글자도 안 갔나**(#2169). 기본 true — 이 오류는 대부분 서버를 못 띄운 자리에서 난다.
   *
   *  왜 이 구분이 필요한가: 호출자가 큐(아웃박스)라면 "되돌려도 되는 실패"와 "이미 갔을 수 있는 실패"의
   *  결말이 정반대다. 앞의 것은 다시 보내야 지시가 안 사라지고, 뒤의 것은 다시 보내면 같은 말이 두 번 간다.
   *  종전엔 둘이 한 타입이라 호출자가 구별할 길이 없었다 — #2154 의 `SendKeysNotStarted` 와 같은 축이다.
   *  `startTurn` 이 던진 경우만 false 다(요청이 서버에 닿은 뒤 응답이 실패했을 수 있다).
   */
  readonly notStarted: boolean;
  constructor(message: string, readonly cause?: unknown, notStarted = true) {
    super(message); this.name = "CodexChatUnavailable"; this.notStarted = notStarted;
  }
}

export interface CodexChatOpts {
  sessionId: string;
  /** 턴이 도는 작업 폴더(세션의 cwd). */
  cwd: string;
  /** 격리 멤버 OS 계정. null 이면 이 배포는 비격리 — 게이트웨이 uid 로 그냥 띄운다. */
  osUser: string | null;
  /** 이어 열 스레드(있으면 resume, 없으면 새로 시작). */
  threadId?: string | null;
  approvalPolicy?: string;
  sandbox?: string;
  readOnly?: boolean;
  incognito?: boolean;
  onLine?: (line: ChatLine) => void;
  onDelta?: (delta: string) => void;
  /** 승인 정책 — 주지 않으면 클라이언트 기본값(전부 decline)이 적용된다. */
  onApproval?: (req: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
  /** 테스트 seam — 전송을 갈아 끼운다(기본: 멤버 경계 stdio). */
  transportFactory?: (argv: string[], cwd: string) => AppServerTransport;
}

interface Entry {
  server: CodexAppServer;
  threadId: string;
  cwd: string;
  osUser: string | null;
  startedAt: number;
  /** 지금 턴이 도는 중인가 — 도는 중에 온 말은 새 턴이 아니라 **얹는다**(turn/steer). */
  running: boolean;
}

/**
 * 세션별 **실시간 통로** (#2055) — 화면이 SSE 로 구독한다.
 *  왜 필요한가: rollout 파일은 턴이 **끝나야** 답을 담는다. 그래서 파일만 보면 화면은 몇 초~몇 분을 빈 채로 기다리고,
 *  더 나쁜 건 **승인 요청**이다 — 서버가 우리에게 물어보는데 사람에게 전할 길이 없으면 전부 거부되고(fail-closed 기본)
 *  codex 는 아무 명령도 못 돌린다. 이 버스가 그 두 가지(글자 조각·승인)를 화면까지 나른다.
 */
export type ChatEvent =
  | { kind: "delta"; text: string }
  | { kind: "line"; line: ChatLine }
  | { kind: "status"; running: boolean }
  | { kind: "approval"; id: string; title: string; detail: string; kindHint: string }
  | { kind: "approval-done"; id: string; decision: string }
  | { kind: "usage"; totalTokens?: number; usedPercent?: number };

type Listener = (e: ChatEvent) => void;
const listeners = new Map<string, Set<Listener>>();

/** 대기 중 승인 — 화면이 답할 때까지 서버 턴이 그 자리에 서 있다. */
interface Pending { id: string; title: string; detail: string; kindHint: string; settle: (d: ApprovalDecision) => void; at: number }
const pendings = new Map<string, Map<string, Pending>>();

/** 승인을 사람이 안 보는 채로 영원히 세워 두지 않는다 — 이 시간이 지나면 거부로 닫는다(fail-closed). */
const APPROVAL_TTL_MS = 10 * 60_000;

export function onChatEvent(sessionId: string, fn: Listener): () => void {
  const set = listeners.get(sessionId) ?? new Set<Listener>();
  set.add(fn); listeners.set(sessionId, set);
  return () => { set.delete(fn); if (!set.size) listeners.delete(sessionId); };
}

function emit(sessionId: string, e: ChatEvent): void {
  if (e.kind === "usage") keepUsage(sessionId, e);
  for (const fn of listeners.get(sessionId) ?? []) { try { fn(e); } catch { /* 한 구독자의 실패가 나머지를 막지 않는다 */ } }
}

//  ── 마지막 사용량 — 다시 붙는 화면에 준다 (#5398) ─────────────────────────────────────────────────
//  화면은 숨으면 이 통로를 끊는다(web/session-codex-live.ts ★ — 평문 http 의 6연결 한도). 그 사이 온 사용량은 못 받았으니
//   붙는 순간 마지막 값을 다시 준다(routes.ts codex-chat/events). 토큰 수와 한도 % 는 따로 오므로 **겹친다**(화면도 따로 쥔다).
const usageKept = new Map<string, { totalTokens?: number; usedPercent?: number }>();
const USAGE_KEPT_MAX = 500;
function keepUsage(sessionId: string, e: { totalTokens?: number; usedPercent?: number }): void {
  const next = { ...(usageKept.get(sessionId) ?? {}) };
  if (Number.isFinite(e.totalTokens)) next.totalTokens = Number(e.totalTokens);
  if (Number.isFinite(e.usedPercent)) next.usedPercent = Number(e.usedPercent);
  usageKept.delete(sessionId);
  usageKept.set(sessionId, next);
  //  끝날 때 비우지만(dropSession · releaseCodexChat) 그 길을 안 탄 세션이 쌓이지 않게 가장 오래 안 바뀐 것부터 놓는다.
  while (usageKept.size > USAGE_KEPT_MAX) {
    const first = usageKept.keys().next();
    if (first.done) break;
    usageKept.delete(first.value);
  }
}
/** 이 세션의 마지막 사용량(토큰 수 · 한도 %). 받은 적이 없으면 null. */
export function codexChatUsage(sessionId: string): { totalTokens?: number; usedPercent?: number } | null {
  const u = usageKept.get(sessionId);
  return u && (u.totalTokens !== undefined || u.usedPercent !== undefined) ? { ...u } : null;
}

/**
 * 화면이 이 세션의 codex 통로에 **붙는 순간** 줄 머리 (#5398) — 라우트(routes.ts codex-chat/events)가 그대로 보낸다.
 *  hello(지금 턴이 도나 · 지금 걸린 승인 id 전부) → 걸린 승인 하나하나 → 마지막 사용량.
 *  running 은 **지금 턴이 도나**다 — 런타임이 있나(alive)가 아니다. 섞으면 조용한 세션이 영영 '작업 중'이 된다.
 *  approvals 는 끊긴 동안(숨은 화면 · 재접속) 닫힌 승인의 카드를 화면이 접는 근거다(approval-done 을 못 받았다).
 */
export function codexConnectHead(sessionId: string): Array<{ kind: string; [k: string]: unknown }> {
  const approvals = pendingApprovals(sessionId);
  const out: Array<{ kind: string; [k: string]: unknown }> = [
    { kind: "hello", running: !!codexChatStatus(sessionId)?.running, approvals: approvals.map((a) => a.id) },
  ];
  for (const a of approvals) out.push({ kind: "approval", ...a });
  const usage = codexChatUsage(sessionId);
  if (usage) out.push({ kind: "usage", ...usage });
  return out;
}

/** (테스트 seam) 런타임 없이 이 세션의 실시간 사건을 흘린다 — 운영 경로는 app-server 알림이 emit 을 부른다. */
export function _emitCodexChatEventForTest(sessionId: string, e: ChatEvent): void {
  emit(sessionId, e);
}

/** 아직 답을 기다리는 승인들(화면이 새로 붙었을 때 되살린다 — 새로고침에 승인이 사라지면 턴이 영영 선다). */
/**
 * #2439 — 이 세션의 codex 런타임이 끝났다: **새 버스의 대기도 함께 마감**한다.
 *  기존 승인(pendings)은 이 파일이 TTL 로 닫지만, 버스 쪽 대기는 그 규율 밖이다.
 *  통로가 둘이어도 «답 없이 매달린 요청은 없다» 는 불변식은 하나여야 한다.
 */
export function settleCodexBusAsks(sessionId: string, reason: string): number {
  return settleBusAsks(sessionId, reason);
}

export function pendingApprovals(sessionId: string): Array<{ id: string; title: string; detail: string; kindHint: string }> {
  return [...(pendings.get(sessionId)?.values() ?? [])].map((p) => ({ id: p.id, title: p.title, detail: p.detail, kindHint: p.kindHint }));
}

/**
 * (테스트 seam) 서버가 올린 승인 요청을 그대로 태워 본다 — 문구 계약을 하네스 없이 잡기 위해서다.
 *  제품 경로는 CodexAppServer 의 onApproval 이 부르고, 그 인자가 바로 이 모양이다.
 */
export function askApproval(sessionId: string, method: string, params: Record<string, unknown>): Promise<ApprovalDecision> {
  return askHuman(sessionId, { method, params });
}

/** 화면이 고른 결정을 그 승인에 전달한다. 없는 id 면 false(이미 처리됐거나 만료). */
export function answerApproval(sessionId: string, id: string, decision: ApprovalDecision): boolean {
  const p = pendings.get(sessionId)?.get(id);
  if (!p) return false;
  pendings.get(sessionId)?.delete(id);
  p.settle(decision);
  emit(sessionId, { kind: "approval-done", id, decision });
  return true;
}

/**
 * 서버가 올린 승인 요청 → 사람에게 물어본다. 답이 올 때까지 기다리고, 안 오면 거부로 닫는다.
 *
 *  ★ 제목은 **codex 가 쓴 말(reason)을 그대로** 쓴다 — 실측(2026-08-26, dev 실서버):
 *    `item/commandExecution/requestApproval` 은 `reason` 에 이미 사람에게 물을 문장을 담아 온다
 *    ("요청하신 /tmp/x.txt 파일을 생성하도록 허용하시겠습니까?"). 그걸 버리고 우리 문구("명령을
 *    실행할까요?")로 덮으면, **왜 지금 묻는지**라는 유일한 단서를 잃는다(명령줄만으로는 그게 왜
 *    에스컬레이션인지 안 보인다 — 같은 echo 라도 쓰는 자리에 따라 갈린다). reason 이 없을 때만 우리 문구.
 *  본문은 실행하려는 것 **원문 그대로**다 — 요약된 명령을 허용하는 것은 허용이 아니다.
 */
function askHuman(sessionId: string, req: ApprovalRequest): Promise<ApprovalDecision> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const p = req.params as Record<string, any>;
  const command = String(p?.command ?? "");
  const reason = String(p?.reason ?? "").trim();
  const kindHint = /commandExecution|execCommand/i.test(req.method) ? "command"
    : /applyPatch|fileChange/i.test(req.method) ? "patch"
    : /permission/i.test(req.method) ? "permission" : "other";
  const title = reason || (kindHint === "command" ? "명령을 실행할까요?"
    : kindHint === "patch" ? "파일을 고칠까요?"
    : kindHint === "permission" ? "권한을 허용할까요?" : "이 작업을 허용할까요?");
  // 본문 — 명령이 있으면 명령(+ 어느 폴더에서 도는지), 없으면 그 요청이 가진 것으로.
  const cwd = String(p?.cwd ?? "").trim();
  const detail = command ? (cwd ? `${command}\n\n(작업 폴더: ${cwd})` : command)
    : (reason && reason !== title ? reason : "") || pretty(p?.changes ?? p?.fileChange ?? "") || req.method;
  return new Promise<ApprovalDecision>((resolve) => {
    const map = pendings.get(sessionId) ?? new Map<string, Pending>();
    let done = false;
    const settle = (d: ApprovalDecision): void => { if (done) return; done = true; clearTimeout(timer); resolve(d); };
    const timer = setTimeout(() => {
      map.delete(id);
      emit(sessionId, { kind: "approval-done", id, decision: "decline" });
      settle("decline");                                  // 아무도 안 봤다 = 허용하지 않는다
    }, APPROVAL_TTL_MS);
    map.set(id, { id, title, detail, kindHint, settle, at: Date.now() });
    pendings.set(sessionId, map);
    emit(sessionId, { kind: "approval", id, title, detail, kindHint });
  });
}

/** 값 하나를 사람이 읽을 글로 — 승인 본문에 명령이 없을 때(파일 변경 등) 쓴다. */
function pretty(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

/**
 * 이 resume 실패가 **'지킬 대화가 없음'** 인가(=새로 시작해도 잃을 것이 없다).
 *  두 갈래를 반드시 갈라야 한다:
 *   · 남이 쥐고 있다(`active writer`·`conflict`) → 그 대화는 **살아 있다**. 새로 파면 사람이 보던 것과
 *     다른 대화가 열린다 — 절대 안 된다.
 *   · 파일이 비었다·없다·못 읽는다 → 이어 붙일 대화가 애초에 없다. 여기서 막으면 그 세션은 영영
 *     아웃박스로만 돌고 사람은 되돌릴 방법이 없다.
 *  ⚠ 좁게 잡는다 — 모르는 실패는 **보수적으로**(덮지 않는다) 다룬다.
 */
function isGoneThread(e: unknown): boolean {
  const m = msg(e);
  if (/active writer|conflict/i.test(m)) return false;        // 살아 있는 대화 — 손대지 않는다
  return /is empty|not found|no such file|failed to read (session metadata|thread)/i.test(m);
}

const sessions = new Map<string, Entry>();
/** 같은 세션에 대한 ensure 가 겹쳐도 서버를 두 개 띄우지 않는다(둘째가 첫째의 writer 락에 걸린다). */
const starting = new Map<string, Promise<Entry>>();

/** 세션의 app-server 를 준비한다(이미 있으면 그대로 쓴다). 실패는 CodexChatUnavailable. */
export async function ensureCodexChat(o: CodexChatOpts): Promise<{ threadId: string; reused: boolean }> {
  const live = sessions.get(o.sessionId);
  if (live && !live.server.isClosed) return { threadId: live.threadId, reused: true };
  if (live) sessions.delete(o.sessionId);                     // 죽은 것은 지우고 새로 띄운다

  const inflight = starting.get(o.sessionId);
  if (inflight) return { threadId: (await inflight).threadId, reused: true };

  const p = start(o);
  starting.set(o.sessionId, p);
  try {
    const e = await p;
    return { threadId: e.threadId, reused: false };
  } finally {
    starting.delete(o.sessionId);
  }
}

/**
 * 그 세션의 app-server 를 **띄워 두고**(이미 있으면 그대로) 붙을 수 있는 전송을 돌려준다.
 *  ★ 프로세스는 게이트웨이의 자식이 아니다 — 게이트웨이가 재기동돼도 살아서 턴을 마치고 rollout 에 답을 쓴다.
 *   1차 구현(stdio 자식)은 재기동 때마다 돌던 턴이 통째로 유실됐다(실측 2026-08-26 dev).
 */
async function connect(o: CodexChatOpts): Promise<AppServerTransport> {
  const port = sessionPort(o.sessionId);
  const privacyEnv = sessionPrivacyEnv(o);
  // ── 매니지드: 서버는 **그 세션의 컨테이너** 안에서 detached 로 돈다(#2055 P3). ──
  //  ★ 멤버 경계(memberSpawnArgv)가 아니라 **세션 경계**다. 전자는 tmux 컨테이너로 들어가는데
  //   거기는 테넌트의 모든 멤버가 공유하고 `HOME=/` 이라 codex 가 자격을 못 찾는다(실측, session-exec.ts 머리말).
  //  게이트웨이는 그 컨테이너의 loopback 에 직접 못 닿으므로, 중계로 stdio 다리를 하나 놓아 붙는다.
  //  다리는 게이트웨이가 죽으면 같이 죽지만 **서버는 남는다** — 그게 이 구조의 요점이다.
  if (sessionExecConfigured()) {
    const log = `$HOME/.codex/lively-app-server-${o.sessionId}.log`;
    const out = await sessionSh(o.sessionId, detachedStartSh(port, log, { ...managedAppServerEnv(o.sessionId), ...privacyEnv })).catch((e: unknown) => {
      throw new CodexChatUnavailable(`세션 컨테이너에서 codex app-server 를 띄우지 못했습니다 — ${msg(e)}`, e);
    });
    if (!/started|already/.test(String(out ?? ""))) throw new CodexChatUnavailable(`codex app-server 기동 신호가 없습니다 — ${String(out ?? "").slice(0, 120)}`);
    return bridgeTransport(o.sessionId, port);
  }
  // ── 격리 리눅스 박스(#524): 멤버 uid 로 띄우고 **유닉스 소켓(0600)** 으로만 잇는다. ──
  //  포트를 쓰지 않는 이유와 codex 의 daemon/proxy 를 못 쓰는 이유는 codex-as-supervisor.ts 머리말이 정본이다.
  //  요점만: loopback 포트는 uid 를 안 가려서 **같은 박스의 다른 멤버가 남의 대화에 붙을 수 있다**.
  //  0600 소켓이면 그 자체로 경계가 서므로, «켤 때 동의를 받는 노브» 없이 대화 UI 를 기본으로 둘 수 있다.
  //  게이트웨이는 소켓을 직접 열지 않는다(다른 uid 라 못 연다) — 멤버 자리에서 도는 `connect` 자식의
  //  stdio 로만 말한다. 매니지드가 컨테이너 중계로 하는 것과 같은 모양이다.
  if (o.osUser) {
    const home = `${MEMBER_HOME_BASE}/${o.osUser}`;
    const script = `${home}/.codex/lively-as-supervisor.cjs`;
    const sock = `${home}/.codex/${sessionSockName(o.sessionId)}`;
    const log = `${home}/.codex/lively-app-server-${o.sessionId}.log`;
    // 감독자 원문을 멤버 소유로 심는다(멱등). 0700 — 남이 읽고 흉내 낼 이유가 없다.
    await memberWriteFile(o.osUser, script, SUPERVISOR_JS, 0o700).catch((e: unknown) => {
      throw new CodexChatUnavailable(`멤버 자리(${o.osUser})에 app-server 감독자를 심지 못했습니다 — ${msg(e)}`, e);
    });
    const out = await memberShOut(o.osUser, supervisorStartSh({ script, sock, log, env: { ...sessionEnv(o.sessionId), ...privacyEnv } }))
      .catch((e: unknown) => {
        throw new CodexChatUnavailable(`멤버 자리(${o.osUser})에서 codex app-server 를 띄우지 못했습니다 — ${msg(e)}`, e);
      });
    if (!/started|already/.test(String(out ?? ""))) {
      throw new CodexChatUnavailable(`codex app-server 기동 신호가 없습니다 — ${String(out ?? "").slice(0, 120)}`);
    }
    return childStdioTransport(memberSpawnArgv(o.osUser, ["node", script, "connect", sock]));
  }
  // ── 로컬(비격리·dev): detached + 로그파일. 이미 그 포트에 살아 있으면 그대로 붙는다. ──
  if (!(await portAlive(port))) {
    const logPath = path.join(os.tmpdir(), `lively-codex-as-${o.sessionId}.log`);
    let fd: number | undefined;
    try {
      fd = fs.openSync(logPath, "a");
      await spawnDetachedLocal({ bin: nodeCodexBin(), port, cwd: o.cwd, logFd: fd, env: { ...process.env, ...sessionEnv(o.sessionId), ...privacyEnv } });
    } catch (e) {
      throw new CodexChatUnavailable(`codex app-server 를 띄우지 못했습니다 — ${msg(e)}`, e);
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* */ } }
    }
    if (!(await waitPort(port))) throw new CodexChatUnavailable("codex app-server 가 포트를 열지 않았습니다(기동 실패)");
  }
  return wsTransport(`ws://127.0.0.1:${port}`);
}

/**
 * 세션 컨테이너 안 ws 포트에 붙는 stdio 다리 — 중계(docker exec hijack) 한 겹 위에 줄 단위 전송을 얹는다.
 *
 *  ★ **WebSocket 클라이언트여야 한다.** `codex app-server --listen ws://…` 는 이름 그대로 WebSocket 을
 *   말한다 — 생 TCP 로 붙으면 서버가 `HTTP/1.1 400 Bad Request` 를 돌려주고 끝난다(실측 2026-08-26,
 *   매니지드 실박스에서 **롤 전에** 잡았다). 셀프호스트 경로는 처음부터 wsTransport(진짜 ws 클라이언트)라
 *   멀쩡했고 이 다리만 생 net.connect 였다 — 매니지드를 켠 적이 없어 아무도 안 밟았을 뿐이다.
 *
 *  왜 굳이 포트를 거치나(그냥 `codex app-server` 를 stdio 로 돌리면 다리도 포트도 필요 없다):
 *   그러면 서버가 이 exec 의 **자식**이라 게이트웨이가 재기동되면 같이 죽는다 — 돌던 턴이 통째로
 *   유실되는 그 회귀다(#2055 실측). 포트에 띄워 두면 다리만 끊기고 서버는 남아 턴을 마치고 답을 쓴다.
 *
 *  ⚠ 노드 22 의 전역 WebSocket 을 쓴다(테넌트 이미지 node v22.23.2 — 실측 확인).
 *   메시지는 JSONL 이라 개행을 보장해 내보낸다(받는 쪽이 줄 단위로 자른다).
 */
function bridgeTransport(sessionId: string, port: number): AppServerTransport {
  const BRIDGE = [
    `const ws=new WebSocket("ws://127.0.0.1:${port}");`,
    `let q=[],open=false;`,
    `ws.onopen=()=>{open=true;for(const m of q.splice(0))ws.send(m);};`,
    `ws.onmessage=e=>{const d=String(e.data);process.stdout.write(d.endsWith("\\n")?d:d+"\\n");};`,
    `ws.onerror=()=>{};`,
    `ws.onclose=()=>process.exit(0);`,
    `let buf="";process.stdin.on("data",c=>{buf+=c;let i;while((i=buf.indexOf("\\n"))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue;if(open)ws.send(l);else q.push(l);}});`,
  ].join("");
  return childStdioTransport(sessionSpawnArgv(sessionId, ["node", "-e", BRIDGE]));
}

/**
 * 자식 프로세스의 stdio 에 줄 단위 전송을 얹는다 — **다리의 공통 몸통**.
 *  매니지드(세션 컨테이너 안 ws 다리)와 격리(멤버 자리 유닉스 소켓 다리)가 같은 몸통을 쓴다:
 *  둘 다 «서버는 남고 다리만 끊긴다» 가 핵심이라 수명·종료 처리가 같아야 한다.
 */
function childStdioTransport(argv: string[]): AppServerTransport {
  const p = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let onLineCb: ((l: string) => void) | null = null;
  let onCloseCb: ((r: string) => void) | null = null;
  let errTail = "";
  p.stdout?.on("data", (c: Buffer) => {
    buf += c.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onLineCb?.(line); }
  });
  p.stderr?.on("data", (c: Buffer) => { errTail = (errTail + c.toString("utf8")).slice(-500); });
  p.on("exit", (code) => onCloseCb?.(`app-server 다리 종료(code=${code ?? "-"})${errTail ? ` — ${errTail.trim().slice(-200)}` : ""}`));
  p.on("error", (e) => onCloseCb?.(`app-server 다리 실행 실패 — ${e.message}`));
  return {
    send: (line) => { if (!p.killed) p.stdin?.write(line + "\n"); },
    onLine: (cb) => { onLineCb = cb; },
    onClose: (cb) => { onCloseCb = cb; },
    close: () => { try { p.kill(); } catch { /* */ } },   // 다리만 끊는다 — 서버는 남는다
  };
}

/**
 * 세션 컨테이너 안에서 셸 한 줄을 돌리고 stdout 을 돌려준다(짧은 명령용 — 기동 신호를 읽는다).
 *  ⚠ stdin 을 **닫는다**: 이건 요청-응답이다. 장수 양방향은 bridgeTransport 가 따로 한다.
 */
function sessionSh(sessionId: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const argv = sessionSpawnArgv(sessionId, ["sh", "-c", script]);
    if (!argv.length) return reject(new Error("세션 경계 중계가 설정되지 않았습니다"));
    const p = spawn(argv[0], argv.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; let err = "";
    p.stdout?.on("data", (c: Buffer) => { out += c.toString("utf8"); });
    p.stderr?.on("data", (c: Buffer) => { err = (err + c.toString("utf8")).slice(-500); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `세션 exec 종료코드 ${code}`))));
  });
}

async function start(o: CodexChatOpts): Promise<Entry> {
  let server: CodexAppServer;
  try {
    const transport = o.transportFactory ? o.transportFactory([], o.cwd) : await connect(o);
    server = new CodexAppServer({
      transport,
      onLine: (l) => { o.onLine?.(l); emit(o.sessionId, { kind: "line", line: l }); },
      onDelta: (d) => { o.onDelta?.(d); emit(o.sessionId, { kind: "delta", text: d }); },
      // 승인은 **사람에게 물어본다**. 정책을 명시로 준 호출자(리브 같은 자동 경로)는 그쪽이 이긴다.
      onApproval: o.onApproval ?? ((req) => askHuman(o.sessionId, req)),
      onNotify: (method, params) => {
        //  #2439 — **같은 원문을 새 어휘로도 흘린다**(작업 도크·상태 통로가 그걸 그린다).
        //   기존 emit 은 한 줄도 안 바꾼다: 저건 codex 낱말을 그대로 나르는 화면(session-codex-live)의
        //   계약이고, 이건 하네스 무관 어휘다. 하나로 합치려면 그 화면까지 같이 옮겨야 하는데,
        //   **매니지드 프로덕션에서 도는 것을 리팩터와 함께 흔들지 않는다.** 두 통로는 나중에 합친다.
        //   ⚠ 번역이 던져도 여기서 삼킨다 — 새 어휘의 버그가 도는 codex 세션을 멈추게 하면 안 된다.
        //  ⚠ 이 파일은 **노드 에이전트 번들에 들어간다** — 그래서 새로 무는 모듈은 허용 목록에 올려야 한다
        //   (`scripts/node-agent-allowed-modules.json`, #2165 의 경계 가드가 실제로 이걸 잡았다).
        //   셋 다 순수 모듈이라(프로세스·자격·DB 무의존) 그 번들에 실려도 안전하다 —
        //   ⚠ 지연 import 로 피하려 해 봤지만 **안 된다**: esbuild 는 outfile 하나면 동적 import 도 인라인한다
        //   (그 테스트 머리말이 실측으로 못박아 둔 사실이다). 유일한 길은 «모듈을 가르거나 목록에 올리거나» 다.
        try {
          const ev = codexAppServerEvent({ method, params });
          if (ev) emitSessionEvent(o.sessionId, ev);
        } catch (err) {
          logger.warn({ sessionId: o.sessionId, method, err: (err as Error)?.message }, "codex → SessionEvent 번역 실패(무시)");
        }
        if (method === "turn/started") { mark(o.sessionId, true); emit(o.sessionId, { kind: "status", running: true }); }
        else if (method === "turn/completed") { mark(o.sessionId, false); emit(o.sessionId, { kind: "status", running: false }); }
        else if (method === "thread/tokenUsage/updated") {
          const t = (params as any)?.tokenUsage?.total?.totalTokens;
          if (Number.isFinite(t)) emit(o.sessionId, { kind: "usage", totalTokens: Number(t) });
        } else if (method === "account/rateLimits/updated") {
          const u = (params as any)?.rateLimits?.primary?.usedPercent;
          if (Number.isFinite(u)) emit(o.sessionId, { kind: "usage", usedPercent: Number(u) });
        }
      },
    });
    await server.initialize();
  } catch (e) {
    throw new CodexChatUnavailable(`codex app-server 를 열지 못했습니다 — ${msg(e)}`, e);
  }

  let threadId = "";
  try {
    // app-server는 세션의 TUI 실행 인자를 거치지 않는다. 새 대화와 복원 모두에 같은 조직 정책을 싣는다.
    const config = await memberAiConnectorsBlocked("codex") ? { [CODEX_APPS_FEATURE]: false } : undefined;
    // 이어 열기를 먼저 시도한다. 실패해도 **함부로 새 스레드로 덮지 않는다** — 그 실패의 대부분은
    //  'TUI 가 그 스레드를 쥐고 있다'이고, 그때 새 스레드를 파면 사람이 보던 대화와 다른 대화가 열린다.
    //  ★ 단, **읽을 대화가 아예 없는** 실패는 다르다(아래 isGoneThread) — 지킬 것이 없는데도 막으면
    //   그 세션은 영영 아웃박스로만 돌게 된다(회복 불가). 실측 2026-08-26 매니지드 e2e:
    //     `rollout at …/rollout-….jsonl is empty` → 대화가 영영 안 열림.
    //   프로덕션에도 같은 길이 있다: 대화 파일이 지워지거나 잘리면 그 세션이 그대로 막힌다.
    const startNew = (): Promise<{ threadId: string }> =>
      server.startThread({ cwd: o.cwd, approvalPolicy: o.approvalPolicy, sandbox: o.sandbox, config });
    if (!o.threadId) {
      threadId = (await startNew()).threadId;
    } else {
      try {
        threadId = (await server.resumeThread(o.threadId, config)).threadId;
      } catch (e) {
        if (!isGoneThread(e)) throw e;                // 남이 쥔 대화 — 덮지 않는다(그쪽이 정본이다)
        console.warn(`[codex-chat] 이어 열 대화가 비었거나 없다(${o.threadId}) — 새 대화로 시작한다: ${msg(e)}`);
        threadId = (await startNew()).threadId;
      }
    }
    if (!threadId) throw new Error("thread id 를 받지 못했습니다");
  } catch (e) {
    server.close();
    throw new CodexChatUnavailable(`codex 대화를 열지 못했습니다 — ${msg(e)}`, e);
  }

  const entry: Entry = { server, threadId, cwd: o.cwd, osUser: o.osUser, startedAt: Date.now(), running: false };
  sessions.set(o.sessionId, entry);
  return entry;
}

/** 턴 상태를 적어 둔다 — 다음 말을 새 턴으로 열지, 도는 턴에 얹을지의 근거다. */
function mark(sessionId: string, running: boolean): void {
  const e = sessions.get(sessionId);
  if (e) e.running = running;
}

/**
 * 한 턴 보낸다. 준비가 안 됐으면 준비하고 보낸다(호출자는 ensure 를 따로 부를 필요가 없다).
 *
 *  ★ **도는 중에 온 말은 새 턴이 아니라 얹는다**(turn/steer). 대화창은 도는 동안에도 보낼 수 있는데
 *   (claude 세션이 큐로 받아 주므로 그렇게 만들었다), codex 에 그걸 turn/start 로 보내면 그 턴이 이미
 *   있다며 거부되거나 두 턴이 겹친다. steer 는 끊지 않고 방향만 바꾼다 — 사람이 기대하는 것이 그쪽이다
 *   ("아, 그거 말고 이거요"). steer 가 안 되는 판이면 그 실패를 삼키지 않고 새 턴으로 한 번 더 시도한다.
 */
export async function sendCodexChat(o: CodexChatOpts & { text: string }): Promise<{ threadId: string; steered?: boolean }> {
  const text = String(o.text ?? "");
  if (!text.trim()) throw new CodexChatUnavailable("빈 메시지는 보내지 않습니다");
  await ensureCodexChat(o);
  const e = sessions.get(o.sessionId);
  if (!e) throw new CodexChatUnavailable("codex 대화 런타임이 사라졌습니다");
  if (e.running) {
    try {
      await e.server.steer(e.threadId, text);
      return { threadId: e.threadId, steered: true };
    } catch { /* 이 판에서는 steer 를 못 쓴다 — 아래 새 턴으로 간다(그 실패는 값으로 온다) */ }
  }
  try {
    await e.server.startTurn(e.threadId, text);
    return { threadId: e.threadId };
  } catch (err) {
    // 보내기가 실패하면 그 서버는 못 믿는다 — 지우고 폴백시킨다(다음 호출이 새로 띄운다).
    //  ⚠ notStarted=false — 요청이 서버에 닿은 **뒤** 응답이 실패했을 수 있다. 큐가 이걸 되돌리면
    //   같은 말이 두 번 갈 수 있으므로, 여기서만 '되돌리면 안 된다'고 말한다(#2169).
    dropSession(o.sessionId);
    throw new CodexChatUnavailable(`codex 에 말을 전하지 못했습니다 — ${msg(err)}`, err, false);
  }
}

/** 돌고 있는 턴을 끊는다. 런타임이 없으면 조용히 false(호출자가 종전 경로로 Esc 를 보낸다). */
export async function interruptCodexChat(sessionId: string): Promise<boolean> {
  const e = sessions.get(sessionId);
  if (!e || e.server.isClosed) return false;
  try { await e.server.interrupt(e.threadId); return true; } catch { return false; }
}

/**
 * 스레드를 **놓아 준다** — 사람이 터미널에서 TUI 로 이어가고 싶을 때.
 *  프로세스를 내리는 것이 유일한 반납 수단이다(thread/unsubscribe 로는 writer 락이 안 풀린다 — 실측).
 *  돌려주는 threadId 로 `codex resume <id>` 를 안내하면 대화가 안 끊긴다.
 */
export function releaseCodexChat(sessionId: string): { threadId: string } | null {
  closePendings(sessionId);           // 터미널로 넘기는 마당에 대화창에 승인이 서 있으면 안 된다
  usageKept.delete(sessionId);        // #5398 — 놓은 런타임의 사용량을 다음에 붙는 화면에 되살리지 않는다
  const e = sessions.get(sessionId);
  if (!e) return null;
  sessions.delete(sessionId);
  try { e.server.close(); } catch { /* 이미 닫혔다 */ }
  // ★ 서버 **프로세스**까지 내린다 — 연결만 끊으면 writer 락이 안 풀려 TUI 가 그 대화를 못 연다(실측).
  //  이제 서버는 게이트웨이 자식이 아니라 별도 프로세스라, 종료를 명시적으로 시켜야 한다.
  void stopServer(sessionId);
  return { threadId: e.threadId };
}

/**
 * 그 세션의 app-server 프로세스를 내린다(터미널 인계용). 실패는 삼킨다 — 인계 안내는 이미 나갔다.
 *  ⚠ **세션 경계**로 죽인다 — 그 프로세스는 세션 컨테이너 안에 있다(멤버 경계는 tmux 컨테이너라 거기 없다).
 */
async function stopServer(sessionId: string): Promise<void> {
  const port = sessionPort(sessionId);
  const sh = `pids=$(pgrep -f "app-server --listen ws://127.0.0.1:${port}" 2>/dev/null || true); [ -n "$pids" ] && kill $pids 2>/dev/null; echo stopped`;
  try {
    if (sessionExecConfigured()) await sessionSh(sessionId, sh);
    else await new Promise<void>((resolve) => {
      const p = spawn("sh", ["-c", sh], { stdio: "ignore" });
      p.on("exit", () => resolve()); p.on("error", () => resolve());
    });
  } catch { /* 이미 없다 */ }
}

export function codexChatStatus(sessionId: string): { alive: boolean; running: boolean; threadId: string; startedAt: number } | null {
  const e = sessions.get(sessionId);
  // ⚠ alive(런타임이 있나)와 running(지금 턴이 도나)은 다르다. 붙는 화면에 alive 를 running 으로 주면
  //  **아무것도 안 도는 세션이 영영 '작업 중'** 으로 보인다(입력칸도 그 상태를 따라간다).
  return e ? { alive: !e.server.isClosed, running: e.running, threadId: e.threadId, startedAt: e.startedAt } : null;
}

/**
 * 이 세션이 **지금 사람을 기다리나 / 일하고 있나** — 목록의 상태 축이 읽는다(#2055).
 *
 *  ★ 왜 목록이 이걸 물어봐야 하나: app-server 세션의 pane 은 **셸**이다(설계). 그런데 종전 판정은
 *   "pane 에 하네스 프로세스가 도나"로 살아있음을 봤다 — 그래서 이 세션들이 전부 **'종료됨'** 으로
 *   잡혔고, 화면은 대화창 대신 '이어서 대화하기' 바를 띄웠다(=말을 걸 수 없다). 실측 2026-08-26.
 *   pane 이 아니라 **여기**가 그 세션의 AI 다.
 */
export function codexChatPhase(sessionId: string): "busy" | "waiting" | "idle" | null {
  const e = sessions.get(sessionId);
  if (!e || e.server.isClosed) return null;
  if ((pendings.get(sessionId)?.size ?? 0) > 0) return "waiting";   // 사람이 답해야 진행된다 — 무엇보다 먼저
  return e.running ? "busy" : "idle";
}

/** 세션이 끝났다 — 런타임도 같이 내린다(고아 프로세스 방지). */
export function dropSession(sessionId: string): void {
  closePendings(sessionId);                                   // 런타임이 없어지면 그 승인들도 갈 곳이 없다
  usageKept.delete(sessionId);                                // #5398 — 끝난 세션의 사용량을 다음에 붙는 화면에 되살리지 않는다
  const e = sessions.get(sessionId);
  if (!e) return;
  sessions.delete(sessionId);
  try { e.server.close(); } catch { /* 이미 죽었다 */ }
}

/**
 * 그 세션에 서 있던 승인들을 **거부로 닫는다**.
 *  왜 필요한가: 승인은 답이 올 때까지 서버 턴을 세워 두는 약속이다. 런타임이 사라지면 그 약속을 지킬
 *  주체가 없는데 promise 는 TTL(10분)까지 매달려 있고, 더 나쁜 건 **다음에 붙는 화면이 그 죽은 승인을
 *  되살려 보여 주는 것**이다(SSE 가 붙자마자 대기분을 재생한다) — 눌러도 아무 일도 안 일어나는 버튼이 된다.
 *  fail-closed 로 닫고 화면에도 그 사실을 알린다.
 */
function closePendings(sessionId: string): void {
  const map = pendings.get(sessionId);
  if (!map) return;
  pendings.delete(sessionId);
  for (const p of map.values()) {
    p.settle("decline");
    emit(sessionId, { kind: "approval-done", id: p.id, decision: "decline" });
  }
}

/** 테스트·종료 훅용 — 전부 내린다. */
export function dropAllCodexChats(): void {
  for (const id of [...sessions.keys()]) dropSession(id);
  for (const id of [...pendings.keys()]) closePendings(id);   // 런타임 없이 남은 승인(기동 실패 등)도 닫는다
}

/**
 * 서버 프로세스에 실을 **세션 신원** — 이게 없으면 훅이 대화 파일 경로를 게이트웨이에 보고하지 못해
 *  답이 파일에 있어도 **대화창이 비어 보인다**(실측 2026-08-26 — 사용자에겐 "답이 안 온다"로 나타났다).
 *  pane 세션이 `-e LIVELY_SESSION_ID` 로 받는 것과 **같은 값·같은 목적**이다(sessions.ts).
 */
export function sessionEnv(sessionId: string): Record<string, string> {
  return { LIVELY_SESSION_ID: sessionId, LIVELY_HARNESS: "codex" };
}

/**
 * 매니지드(세션 컨테이너) app-server 에 실을 env — 세션 신원 + **컨테이너 안 SQLite 자리**(#5648).
 *  멤버 홈(~/.codex)은 세션 컨테이너들이 9p 로 같이 붙는 공유 저장소라, 거기 둔 codex 의 WAL SQLite 는 다른 컨테이너의
 *  codex 와 동시에 쓰이면 깨진다(근거·실측은 catalog.ts harnessStateEnv). pane 은 tmux `-e` 로 받지만 이 서버는
 *  sessionSh 로 따로 뜨는 exec 이라 여기서 따로 싣는다. 격리·로컬 분기(sessionEnv 그대로)는 로컬 파일시스템이라 무변경.
 */
export function managedAppServerEnv(sessionId: string): Record<string, string> {
  return { ...sessionEnv(sessionId), ...harnessStateEnv("codex", { inSessionContainer: true }) };
}

/** (순수) 스레드 id → 대화 파일을 찾는 셸 한 줄. 파일명에 **시각**이 들어가 규약으로 못 만들고, 날짜 폴더도 갈린다. */
export function findRolloutSh(threadId: string): string {
  return `ls -t "$HOME"/.codex/sessions/*/*/*/rollout-*-${threadId}.jsonl 2>/dev/null | head -1`;
}

/**
 * 그 스레드의 rollout 파일 경로 — **화면이 대화를 읽는 유일한 단서**다.
 *
 *  ⚠ 왜 우리가 직접 찾나(실측 2026-08-26): 평소엔 세션 안에서 도는 훅(work-flag)이 `transcript_path` 를 보고해
 *   화면이 그 파일을 찾는다. 그런데 **app-server 턴에서는 그 훅이 돌지 않는다**(훅 신뢰가 이 실행에 없다 —
 *   app-server 에는 `--dangerously-bypass-hook-trust` 같은 표면도 없다). 그래서 답이 파일에 멀쩡히 쓰였는데도
 *   화면은 그 파일이 어디 있는지 몰라 **빈 채로 남았다**(사용자에게는 "답이 안 온다"로 보였다).
 *   우리는 threadId 를 알고 있으니 훅에 기대지 말고 **직접** 찾는다 — 의존이 하나 줄고 결정론적이다.
 */
export async function rolloutPath(osUser: string | null, threadId: string): Promise<string> {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(threadId)) return "";
  const sh = findRolloutSh(threadId);
  try {
    // ⚠ memberSh 가 아니라 memberShOut 이다 — memberSh 는 stdout 을 버리고 void 를 돌려줘서, 여기서 쓰면
    //  **항상 빈 경로**가 나온다(실측 2026-08-27: 격리·매니지드에서 화면이 답 파일을 못 찾던 원인).
    if (osUser) return String(await memberShOut(osUser, sh)).trim().split("\n")[0] ?? "";
    return await localRolloutPath(threadId);
  } catch { return ""; }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
