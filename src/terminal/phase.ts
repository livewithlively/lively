// 중앙 박스 — 에이전트 실행 단계(phase) 관측·판정. terminal-sessions.ts 분할(#1313 R15).
//  두 출처가 있다: ① 하네스 훅 보고(#1221, @box_state — 주신호) ② 화면 스크래핑(스피너·capture-pane — 레거시 폴백).
//  우선순위는 resolveAgentPhase(순수 함수)가 표로 못박는다. 활동 시각 기록(markSessionActive)도 여기(보고 수신자).
import type { ScreenState, ScreenRun } from "./harness-io/adapter.js";   // #4135 — 화면 판정은 하네스가 답한다(타입만: 순환 방지)
import { askOnScreen, type AskRule } from "./harness-io/term-ui.js";   // #6787 — 잎 모듈(이 파일을 물지 않는다)
import { touchSessionBusy } from "../sessions/session-state.js"; // #1059 E — 세션 desired-state DB 미러(재부팅 복원)
import { tmux, tmuxQuiet, getOpt, setLastBusy, tmuxViaRelay } from "./tmux-exec.js";
import { tenantSlug } from "./catalog.js";
import { currentTenant } from "../org/tenant-context.js";
import { onNode } from "../exec-topology.js";

// pane_title(=Claude Code 가 써두는 '지금 하는 일' 요약) → 표시용 제목. 상태 글리프(✳/스피너 등) 제거, 기본 셸 타이틀(user@host:path)·셸 세션은 무시.
export function sessionActivityTitle(paneTitle: string, harness: string): string {
  if (!paneTitle || harness === "shell") return "";
  const raw = paneTitle.trim();
  if (/^[\w.-]+@[\w.-]+:/.test(raw)) return "";           // 기본 셸 프롬프트 타이틀 → 무시
  return raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();       // 앞의 상태 글리프·스피너·공백 제거 → 첫 글자(문자/숫자)부터
}

// 에이전트 실행 상태 판정(#req). busy 는 Claude Code 가 pane_title 앞에 그리는 '스피너 글리프'로 본다.
//  ⚠ CPU·session_activity 는 신뢰 불가 — CPU 는 API 왕복 중 0 으로 떨어져 작업중↔대기중 깜빡이고, activity 는 스피너를 활동으로 안 잡음.
//  Claude Code 는 턴 진행 내내 브라유 스피너(U+2801~28FF, ⠂⠙⣾…)를 타이틀에 애니메이션하고, 끝나 프롬프트로 돌아가면 정적 별 '✳'(U+2733) 로 바꾼다 → 이게 '진짜 작동중' 신호.
export const SHELL_CMDS = new Set(["sh", "-sh", "bash", "-bash", "zsh", "-zsh", "fish", "-fish", "dash", "-dash", "tcsh", "-tcsh", "ksh", "-ksh", "csh", "-csh", "login", "-login"]);
// 타이틀 첫 글자가 브라유(스피너)면 작업중. 공백 브라유(U+2800)는 제외. 정적 별(✳ U+2733)·문자면 아님.
export function isSpinning(paneTitle: string): boolean {
  const c = (paneTitle || "").replace(/^\s+/, "").codePointAt(0);
  return c !== undefined && c > 0x2800 && c <= 0x28ff;
}
// AI 미실행 = 포그라운드가 셸(하네스 종료)이거나 셸 하네스 세션 → offline.
// 이 세션이 AI 하네스로 만들어졌나(셸·미지정이 아닌가). 셸 세션은 AI 관측 대상이 아니다.
export function r_harnessIsAgent(harness: string): boolean { return !!harness && harness !== "shell"; }
export function isAgentOffline(harness: string, paneCmd: string): boolean {
  return !harness || harness === "shell" || SHELL_CMDS.has((paneCmd || "").trim());
}

/** 목록 한 줄의 실행 관측 네 값 — `observeAgentRun` 의 결과. */
export interface AgentRunObservation {
  /** AI 가 안 돈다(셸 하네스이거나 pane 포그라운드가 셸). */
  offline: boolean;
  /** 스피너가 돈다(AI 가 돌 때만 본다). */
  busy: boolean;
  /** 신선한 하네스 보고(#1221) — AI 가 돌 때만 읽는다. */
  reportedFresh: { phase: ReportedPhase; at: number } | null;
  /** 셸 세션에서 무언가 실행 중이다(#1059 — 회수 판정용 활동 신호, 셸 하네스 전용). */
  shellWorking: boolean;
}

/**
 * 실행 관측(순수) — **해소된 하네스**로 잰다 (#3892).
 *
 * ⚠ `harness` 에 tmux 원시 `@box_harness` 를 넘기지 마라. 그 옵션이 빈 세션(생성이 판과 표식 사이에서 끊긴 세션)은
 *  «빈 하네스 = 셸» 로 읽혀 offline 도 참(AI 종료)이고 shellWorking 도 참(pane 에서 claude 가 돈다)이 된다.
 *  목록은 그 행을 `agentState:"exited"` + `working:true` 로 내고, 화면(session-status.ts)은 exited 를 working 보다 먼저
 *  «셸» 로 접어 **돌고 있는 세션이 회색 셸 점으로 서고 「지금 볼 것」 에 안 오른다**(실측 2026-09-11 매니지드 —
 *  box-sangmin-yoon-d78e541c · box-wonjoon-jang-39d499af, 둘 다 DB 하네스는 claude).
 *  해소된 하네스(DB desired → tmux 폴백)로 재면 «AI 가 돈다» 와 «셸 작업» 은 원리상 배타다 — 에이전트 하네스면
 *  shellWorking 이 늘 거짓, 셸 하네스면 offline 이 늘 참.
 */
export function observeAgentRun(i: { harness: string; paneCmd: string; paneTitle: string; stateRaw: string; nowSec: number }): AgentRunObservation {
  const offline = isAgentOffline(i.harness, i.paneCmd);
  const busy = !offline && isSpinning(i.paneTitle);
  const reported = offline ? null : parseReportedPhase(i.stateRaw);
  const reportedFresh = isPhaseFresh(reported, i.nowSec) ? reported : null;
  const shellWorking = !r_harnessIsAgent(i.harness) && !SHELL_CMDS.has((i.paneCmd || "").trim());
  return { offline, busy, reportedFresh, shellWorking };
}

// pane 화면 내용으로 '사용자 선택/승인 대기'(확인 필요) 감지. 2.5초 캐시(폴링 버스트 공유).
//
// ⚠ 화면 전체를 grep 하면 안 된다(#853 오탐). Claude Code 는 **과거 사용자 메시지도 '❯ ' 프리픽스로**
//   전사(transcript)에 그린다 → 사용자가 번호목록을 붙여넣은 세션엔 화면에 "❯ 1. 최근에 위키를…" 이
//   남아, 승인 메뉴 커서("❯ 1. Yes")와 구별되지 않아 이미 끝난 대화가 계속 '확인 필요' 빨강으로 떴다.
//
// 판정은 **하단 라이브 UI 영역**만 본다. 불변식: 다이얼로그(모달)가 뜨면 입력창이 감춰진다.
//   - 대기 아님(입력창 살아있음): "───" 틀 + "❯ " 입력줄 + 모드 푸터("⏵⏵ auto mode on …" / "⏸ manual mode on · ? for shortcuts")
//   - 승인 대기:  " Do you want to create hello.txt?" · " ❯ 1. Yes" · " Esc to cancel · Tab to amend"
//   - 질문 대기:  " ❯ 1. Red" · " Enter to select · ↑/↓ to navigate · Esc to cancel"
//   (승인 문구는 툴마다 다르다 — "Do you want to create X?" — 문구만 매칭하면 놓친다. 커서·힌트가 주신호.)
const TAIL_LINES = 14;                                      // 하단 라이브 UI 영역(입력창 또는 다이얼로그). 전사는 이 위에 있다.
const INPUT_BOX = /\b(auto|manual|plan|accept edits|bypass permissions) mode on\b|\? for shortcuts|shift\+tab to cycle/i;
const MENU_CURSOR = /^\s*[│┃|]?\s*❯\s*\d+[.)]\s/;           // 번호 선택지 위의 커서(다이얼로그 테두리 안일 수 있다)
//  Antigravity 는 힌트 문구가 다르다: "↑/↓ Navigate · enter Confirm"(신뢰 대화상자 실측 2026-08-18 — 종전 패턴이 못 잡아
//  '확인 필요' 배지가 안 떴다). 커서도 '❯' 가 아니라 '>' 라 커서 패턴은 못 쓴다(셸 프롬프트와 구별 불가) — 힌트·문구로만.
const MENU_HINT = /Enter to select|↑\/↓ to navigate|Esc to cancel|↑\/↓\s+Navigate|enter\s+Confirm/i;
//  ⚠ main 이 먼저 더해 둔 두 문구(«Action required» · «Press enter to continue»)는 그대로 둔다 — codex 화면을
//   휴리스틱으로도 조금 더 잡는다. 그 위에 **하네스가 답하는 길**을 얹는다(아래 screen).
const APPROVE_PHRASE = /Do you want to |Do you trust |Would you like to proceed|Select (an|the) option|Choose an option|Action required|Press enter to continue/i;
/**
 * @param screen 이 하네스가 선언한 화면 판정(#1719 계약 축 `HarnessSessionAdapter.screen`). 주면 **그것이 정본**이다.
 *
 *  ⚠ 아래 휴리스틱은 전부 **claude·antigravity 화면 문구**다(커서 `❯`, "Enter to select", "Do you want to …").
 *   codex 는 커서가 `›` 이고 꼬리가 "Press enter to confirm or esc to go back" 이라 대화상자가 통째로 안 잡혔다 —
 *   답을 기다리는 세션이 목록에서 «대기중» 으로 서고, 「지금 볼 것」 에도 안 올랐다(실측 2026-09-24, #4135).
 *   문구를 하나씩 더하는 것으로는 판이 바뀔 때마다 또 깨진다(0.153.4 → 0.157.0 에서 신뢰 창이 다시 쓰였다).
 *   그래서 하네스가 답할 수 있으면 **그 답을 쓴다**(codex 는 번호 메뉴 모양으로 대화상자를 잡는다).
 *  ⚠ 함수를 **받는다**(하네스 키가 아니라) — 이 모듈은 send-keys 가 import 하고 어댑터 표는 send-keys 의 타입을
 *   import 한다. 표를 여기서 직접 부르면 순환이 된다. 판정의 출처는 그대로 한 곳(어댑터)이다.
 */
export function detectAwaiting(pane: string, screen?: ((tail: string[]) => ScreenState | null) | null): boolean {
  const lines = pane.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
  const tail = lines.slice(-TAIL_LINES);
  const declared = screen ? screen(tail) : null;
  if (declared) return declared === "dialog";               // 하네스가 답했다 — 추측하지 않는다
  if (tail.some((l) => INPUT_BOX.test(l))) return false;    // 입력창이 떠 있다 = 모달 없음 = 대기 아님
  const tailText = tail.join("\n");
  return tail.some((l) => MENU_CURSOR.test(l)) || MENU_HINT.test(tailText) || APPROVE_PHRASE.test(tailText);
}
// #4502 — 화면이 말하는 실행 상태(adapter.ts ScreenRun). 판정은 하네스가 한다(run) — 여기는 꼬리를 자르기만 한다.
//  꼬리를 대기 판정(14줄)보다 길게 잡는 이유: 입력창에 여러 줄을 쳐 두면 상태줄(완료·스피너 줄)이 14줄 밖으로 밀린다.
const RUN_TAIL_LINES = 30;
export function detectRun(pane: string, run?: ((tail: string[]) => ScreenRun | null) | null): ScreenRun | null {
  if (!run) return null;
  const lines = pane.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
  return run(lines.slice(-RUN_TAIL_LINES));
}
type ScreenIo = { screen: ((tail: string[]) => ScreenState | null) | null; run: ((tail: string[]) => ScreenRun | null) | null; term?: { ask: AskRule | null } };
/**
 * 한 화면에서 두 판정(확인 필요 · 실행 상태)을 낸다(순수). **사람이 답할 화면이면 실행 상태를 내지 않는다** — 두 판정기는 같은
 *  화면을 따로 읽으므로(detectAwaiting · 하네스 run) 둘 다 참일 수 있고, 그대로 두면 한 행이 «확인 필요» 이면서 «작업 중» ·
 *  마지막 작업 시각 갱신 · 회수 무상한 보호까지 받는다(격리 리뷰 지적). 답을 기다리는 세션은 일하는 중이 아니다.
 *  · answered(#6787) — 묻는 창이 **없다고 화면이 확실히 말한다**(입력칸이 돌아왔다). waiting 의 반대가 아니다: 모르는 화면은 둘 다 거짓이다.
 *    낡은 waiting 보고를 누르는 유일한 재료라(resolveAgentPhase 1번) 맨 아래 몇 줄의 양성 증거만 받는다.
 */
export function readScreen(pane: string, io?: ScreenIo | null): { waiting: boolean; run: ScreenRun | null; answered: boolean } {
  const waiting = detectAwaiting(pane, io?.screen);
  const answered = !waiting && askOnScreen(pane.split("\n"), io?.term?.ask) === "none";
  return { waiting, run: waiting ? null : detectRun(pane, io?.run), answered };
}
type PaneResult = ReturnType<typeof readScreen>;

// #6412 목록·알림·상태 점검이 같은 화면을 동시에 요청한다. 진행 중인 읽기도 합친다.
// 대기열에는 깨우는 함수만 넣는다. tmux 호출은 반드시 원래 요청의 테넌트 컨텍스트에서 실행한다.
export function createPaneReader(capture: (id: string) => Promise<string>, limit: number, now = Date.now) {
  if (!(limit > 0)) throw new RangeError("화면 조회 동시 실행 수는 양수여야 합니다.");
  const cache = new Map<string, { at: number; result: PaneResult }>();
  const pending = new Map<string, Promise<PaneResult>>();
  const queue: Array<() => void> = [];
  let running = 0, started = 0, joined = 0, failed = 0, peakQueue = 0;

  async function run(id: string, key: string, io?: ScreenIo | null): Promise<PaneResult> {
    if (running >= limit) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        peakQueue = Math.max(peakQueue, queue.length);
      });
    } else {
      running++;
    }
    try {
      started++;
      const at = now();
      let result: PaneResult;
      try { result = readScreen(await capture(id), io); }
      catch { failed++; result = { waiting: false, run: null, answered: false }; }  // 종전 실패 처리 유지 · 못 읽은 화면은 «답했다» 의 증거가 아니다
      // 판정만 기억한다. 오래된 세션이 계속 쌓이지 않게 생성 순서대로 제한한다.
      cache.delete(key);
      if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
      cache.set(key, { at, result });
      return result;
    } finally {
      const wake = queue.shift();
      if (wake) wake();   // 다음 읽기에 슬롯 양도
      else running--;
    }
  }

  function read(id: string, io?: ScreenIo | null, generation = ""): Promise<PaneResult> {
    const key = JSON.stringify([currentTenant()?.id, tenantSlug(), id, generation]);
    const hit = cache.get(key);
    if (hit && now() - hit.at < 2500) return Promise.resolve(hit.result);
    const prev = pending.get(key);
    if (prev) { joined++; return prev; }
    const task = run(id, key, io).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }

  function takeStats() {
    const out = { running, queued: queue.length, peakQueue, started, joined, failed };
    started = joined = failed = 0;
    peakQueue = queue.length;
    return out;
  }
  return { read, takeStats };
}

// 로컬 게이트웨이의 목록 캡처만 제한한다. 중계와 노드는 실행 경로와 대기 상한이 다르다.
// 토폴로지는 부팅 때 설정되므로 최초 사용 때 읽는다.
let reader: ReturnType<typeof createPaneReader> | undefined;
function paneReader() {
  return reader ??= createPaneReader(
    (id) => tmux(["capture-pane", "-t", id, "-p"]),
    onNode() || tmuxViaRelay() ? Infinity : 8,
  );
}
export function scrapePane(sessionId: string, io?: ScreenIo | null, generation = ""): Promise<PaneResult> {
  return paneReader().read(sessionId, io, generation);
}
export function takePaneStats() { return reader?.takeStats(); }

/**
 * #4502 — 화면 실행 상태가 목록 행에 무엇을 주나(순수 — 표는 screen-run.test E 행).
 *  · turn       → 작업 중(working · agentState busy) · 하네스가 말하는 작업 중(harnessWorking — 회수 무상한 보호) · 마지막 작업 시각 갱신.
 *                 스피너·신선한 훅 busy 와 같은 급이다(Esc 로 끊을 수 있다는 그 하네스의 안내).
 *  · background → **background 표식 하나만.** 사이드바 점(web/session-status.ts)만 이걸 «작업 중» 으로 그린다. working 에 넣지 않는 이유:
 *                 working 을 읽는 자리가 점 말고도 넷이다 — 리브 2턴(«1턴이 도는 중» 이면 TTL 없이 기다린다 · second-turn.ts) ·
 *                 대화창(마지막 턴을 «도는 중» 으로 그린다 · session-chat.ts) · 회수 · CP 유휴 판정. 백그라운드에 남은 게 dev 서버 같은
 *                 상주 프로세스면 그 넷이 영원히 «돈다» 로 굳는다. 마지막 작업 시각도 안 민다(AI 가 일한 마지막은 턴이 끝난 때다).
 *                 살아 있는 백그라운드 작업 자체는 회수 ⑥(#2652 — 프로세스 표)이 따로 지킨다.
 *  · stopped    → **낡은 busy 보고를 누른다**(#3870). 사람이 끊은 턴엔 Stop 훅이 안 떠 마지막 보고가 busy 로 남는다 — 그 보고가
 *                 working · harnessWorking · 실행 단계(busy)를 만료까지 붙들던 것을 푼다. 그 밖엔 아무것도 안 준다(대기와 같다).
 *  · app-server 세션은 화면이 아니라 런타임이 정본이다(pane 은 셸) — 아무것도 주지 않는다.
 */
export function screenRunEffects(run: ScreenRun | null, appServer: boolean): { turn: boolean; background: boolean; stopped: boolean } {
  if (appServer || !run) return { turn: false, background: false, stopped: false };
  return { turn: run === "turn", background: run === "background", stopped: run === "stopped" };
}

/**
 * #3870 — 이 행의 화면을 **무엇을 알려고** 읽나(순수 — 표는 screen-run.test Q 행).
 *  · full    — 보고가 없거나 idle · 만료: 대기 판정과 실행 상태를 다 읽는다(종전 그대로).
 *  · stopped — 신선한 busy 보고가 있다: **«사람이 턴을 끊었나» 하나만** 읽는다. 종전엔 이 행들을 아예 안 읽었다(#1221 — 보고가
 *              있으면 화면을 볼 까닭이 없었다). 그런데 끊긴 턴엔 Stop 훅이 안 떠서, 낡은 busy 보고를 누를 수 있는 건 화면뿐이다.
 *              ⚠ 대기 판정은 안 받는다 — 도는 턴의 전사에 남은 «❯ » 를 승인 메뉴로 읽던 오탐(#853)을 busy 보고가 막고 있다.
 *              ⚠ 보고가 **방금 것이면**(STOPPED_SETTLE_SEC 안) 안 읽는다. 끊은 직후 새 턴이 시작되면 «Interrupted» 줄이 아직 입력창
 *                바로 위에 있을 수 있고, 입력창에 글자가 있으면 스피너 · 푸터 안내도 없어(claude.ts) 그 화면만으론 도는 턴과 못 가른다.
 *                도는 턴은 그 시간 안에 줄을 그려 «Interrupted» 를 밀어 올리고, 훅이 걸린 도구를 쓰면 보고도 새로 온다.
 *                틀리는 방향을 고른 것이다: 끊은 세션의 점이 몇 초 더 깜빡이는 쪽 ↔ 도는 세션이 «대기» 로 보이는 쪽.
 *  · answered — 신선한 waiting 보고가 있다: **«사람이 이미 답했나» 를** 읽는다(#6787). 종전엔 «보고가 화면보다 단단하다» 며 안 읽었다. 그런데
 *              답을 고른 순간엔 훅이 안 뜬다 — 다음 보고는 그 도구가 **끝나야**(PostToolUse) 오고, 훅이 안 걸린 도구(윈도의 PowerShell ·
 *              WebFetch · 질문 창)였거나 거절했으면 턴이 끝날 때까지 안 온다. 그동안 답한 세션이 최대 10분을 «확인 필요» 로 섰다
 *              (원준 2026-12-23 «고르고 나서 다른 데 있다가 와도 주황불이 기준 없이 계속»). 화면은 그 답을 1초 안에 안다.
 *              ⚠ 보고 직후(WAITING_SETTLE_SEC 안)는 안 읽는다 — codex 의 PermissionRequest 훅은 창을 그리기 **전에** 뜬다.
 *  · none    — 꺼진 세션 · 스피너가 도는 세션 · 방금 온 busy · waiting 보고.
 */
export const STOPPED_SETTLE_SEC = 20;
export const WAITING_SETTLE_SEC = 5;
export function screenReadPlan(i: { offline: boolean; spinning: boolean; reported: { phase: ReportedPhase; at: number } | null; nowSec: number }): "full" | "stopped" | "answered" | "none" {
  if (i.offline || i.spinning) return "none";
  const fresh = isPhaseFresh(i.reported, i.nowSec) ? i.reported : null;
  if (fresh?.phase === "waiting") return i.nowSec - fresh.at >= WAITING_SETTLE_SEC ? "answered" : "none";
  if (fresh?.phase === "busy") return i.nowSec - fresh.at >= STOPPED_SETTLE_SEC ? "stopped" : "none";
  return "full";
}

// ── 하네스 보고 상태(#1221) — 화면 스크래핑을 대체하는 주신호 ─────────────────────────────────
// 위의 두 관측(스피너·capture-pane)은 **게이트웨이가 Claude Code 화면을 훔쳐보는 휴리스틱**이다. 그래서 ① UI 가
//  바뀌면 조용히 깨지고(#853 오탐 이력 — 과거 사용자 메시지의 '❯ ' 를 승인 메뉴로 오인) ② 폴링 스냅샷이라 tick
//  사이의 짧은 상태 변화를 놓치고 ③ 하네스마다 다시 구현해야 한다(코덱스는 브라유 스피너를 안 그려 **busy 가
//  영영 안 잡힌다**). #1059 가 '활동 시각'을 훅 보고로 옮긴 것과 같은 경로로, 실행 단계 자체를 하네스가 알린다.
//  훅은 추측이 아니다 — 턴 시작(UserPromptSubmit)·승인 대기(Notification)·턴 종료(Stop)에 실제로 실행된다.
export type ReportedPhase = "busy" | "waiting" | "idle";
const PHASES = new Set<string>(["busy", "waiting", "idle"]);
export function isReportedPhase(v: unknown): v is ReportedPhase { return typeof v === "string" && PHASES.has(v); }

// 보고가 언제까지 유효한가. 훅은 데몬이 아니라 **이벤트가 나야 실행된다** — 도구 하나가 10분을 도는 동안엔 아무
//  이벤트도 없어 보고가 갱신되지 않는다. 그래서 TTL 은 넉넉해야 하고(짧으면 긴 도구 실행이 매번 만료된다),
//  그럼에도 무한이면 안 된다(Stop 훅이 못 뜬 세션이 영원히 '작업 중'으로 굳어 회수도 안 되고 색도 틀린다).
//  만료돼도 손실은 없다 — 아래 폴백(스피너·capture-pane)이 종전과 똑같이 답한다.
export const PHASE_TTL_SEC = 10 * 60;

// "<phase> <epoch초>[ bg=<n>][ wake=<epoch초> cron=<n>]" → 파싱. 형식이 깨졌거나 모르는 phase 면 null(= 보고 없음 = 폴백).
//  phase 와 시각을 **한 옵션에 묶은** 이유: 따로 쓰면 두 write 사이에 목록 조회가 끼어 '옛 상태 + 새 시각'이라는
//  있을 수 없는 조합이 나온다(그 조합은 만료 판정을 속인다). 한 문자열이면 원자적이다.
//  #4588 — 세 번째 토큰 `bg=<n>` 은 턴 끝(idle)에 하네스가 센 «대화가 띄우고 아직 안 끝난 백그라운드 작업 수»다(formatReportedPhase).
//   옛 파서는 앞의 둘만 읽어 이 토큰을 모른 채 지나간다(무회귀). 없으면 bg 키가 없다(= 모른다).
//  #4695 T5 — 그 뒤 `wake=<epoch초>`(다음 예약 깨움, 0 = 없음)·`cron=<n>`(열린 반복 예약 수)는 턴 끝에 하네스가 센 «AI 가 스스로 다시 깨기로 한
//   약속»이다(kit/hooks/bg-jobs.mjs openWork). 하네스 종료 규칙이 이 둘이 있으면 «완료» 로 보지 않는다. **둘은 한 벌로만 실린다** —
//   wake 토큰이 있다는 것 자체가 «예약을 셌다»(sched) 이고, 없으면 «모른다»(옛 훅·옛 세션 호스트·못 셈)다. 옛 파서는 세 번째 토큰만 보므로
//   bg 를 세 번째에 그대로 둔다(무회귀).
export interface ReportedState { phase: ReportedPhase; at: number; bg?: number; wake?: number; cron?: number }
export function parseReportedPhase(raw: string): ReportedState | null {
  const [p, t, ...rest] = String(raw || "").trim().split(/\s+/);
  const at = Number(t);
  if (!isReportedPhase(p) || !Number.isFinite(at) || at <= 0) return null;
  const out: ReportedState = { phase: p, at };
  if (p !== "idle") return out;
  const bg = /^bg=(\d{1,4})$/.exec(rest[0] || "")?.[1];
  if (bg !== undefined) out.bg = Number(bg);
  //  예약 둘은 **함께 있을 때만** 받는다 — 한쪽만 있는 줄은 깨진 보고다(«셌다» 를 반만 믿으면 안 된다).
  const kv = new Map(rest.map((x) => x.split("=") as [string, string]).filter(([k, v]) => !!k && v !== undefined));
  const wake = kv.get("wake"), cron = kv.get("cron");
  if (wake !== undefined && cron !== undefined && /^\d{1,12}$/.test(wake) && /^\d{1,4}$/.test(cron)) {
    out.wake = Number(wake);
    out.cron = Number(cron);
  }
  return out;
}
/** 턴 끝에 하네스가 센 예약(#4695 T5) — 다음 깨움 시각(epoch초, 0 = 없음)과 열린 반복 예약 수. */
export interface ReportedSched { wake: number; cron: number }
/** 예약 보고가 쓸 만한가 — wake 는 0 또는 epoch초(상한 12자리), cron 은 0~9999. */
export function isReportedSched(v: unknown): v is ReportedSched {
  if (!v || typeof v !== "object") return false;
  const { wake, cron } = v as Record<string, unknown>;
  return typeof wake === "number" && Number.isInteger(wake) && wake >= 0 && wake < 1e12 && isBgCount(cron);
}
/** parseReportedPhase 의 짝. bg·예약은 idle 에만 싣는다 — 도는 턴·대기의 작업 수는 턴이 끝나야 정해진다. */
export function formatReportedPhase(phase: ReportedPhase, nowSec: number, bg?: number | null, sched?: ReportedSched | null): string {
  if (phase !== "idle") return `${phase} ${nowSec}`;
  const parts = [`${phase} ${nowSec}`];
  if (isBgCount(bg)) parts.push(`bg=${bg}`);
  if (isReportedSched(sched)) parts.push(`wake=${sched.wake}`, `cron=${sched.cron}`);
  return parts.join(" ");
}
/** 보고에 실린 작업 수가 쓸 만한가(0 이상 정수 · 상한 9999 — 형식은 `bg=\d{1,4}`). */
export function isBgCount(v: unknown): v is number { return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 9999; }

/**
 * #4588 — 화면의 «백그라운드 작업이 남았다»(screen run = background)를 사이드바 점에 실을지.
 *  화면 숫자(Claude Code 의 «… · 1 shell still running»)는 AI 가 기다리는 작업과 어긋날 수 있다. 실측(2026-10-06, 맥미니 2.1.289
 *  세션 둘): 대화가 띄운 작업이 전부 완료 알림을 받았는데 화면은 몇 시간째 «1 shell still running» 이었고, AI 는 사람의 답을
 *  기다린다고 말했다 — 점은 그동안 «작업 중» 으로 깜빡였다. AI 가 스스로 이어 가는 근거는 알림이고 알림은 대화가 띄운 작업에만
 *  오므로, 턴 끝에 하네스가 대화 기록으로 센 수(bg)가 정본이다.
 *  · 마지막 보고가 idle 이고 bg=0 → 기다릴 작업이 없다 → 끈다. **만료(TTL)를 보지 않는다** — idle 보고는 다음 이벤트까지 사실이다.
 *    (작업이 끝나면 알림이 새 턴을 열어 busy→idle 로 다시 센다. 사람이 작업 관리 창에서 직접 끄면 화면이 먼저 «still running» 을 지운다.)
 *  · bg 가 없거나(구 훅 · 못 셈) 1 이상 → 종전대로 화면을 믿는다. 틀리는 방향을 «한 번 더 깜빡인다» 쪽에 둔다.
 */
export function backgroundHolds(screenBackground: boolean, reported: { phase: ReportedPhase; bg?: number } | null): boolean {
  if (!screenBackground) return false;
  return !(reported?.phase === "idle" && reported.bg === 0);
}
// ⚠ 미래 시각도 만료로 본다 — 노드(#869)의 훅은 **멤버 PC 시계**로 찍히므로 스큐가 있으면 now-at 이 음수가 되어
//  "영원히 신선한" 보고가 굳는다. 60초 여유는 정상 스큐 흡수용.
export function isPhaseFresh(r: { at: number } | null, nowSec: number): boolean {
  return !!r && r.at <= nowSec + 60 && nowSec - r.at <= PHASE_TTL_SEC;
}

/**
 * #3894 — **하네스가 스스로 말하는 작업 중**인가. 회수 상한(busy_idle_minutes)이 «pane 포그라운드 추정» 과 가르는 값이다.
 *
 *  ⚠ 왜 observeAgentRun 의 busy·보고와 따로 재나: 그 둘은 offline 에 묶여 있다. **셸 하네스 세션은 늘 offline** 이라,
 *   그 안에서 `lively run` 으로 도는 AI 의 스피너·훅 busy 는 버려지고 pane 포그라운드 추정(shellWorking)만 남는다.
 *   회수 상한은 그 추정에만 걸리므로, 거기서 버리면 살아 있는 AI 를 «사람이 안 봤다» 로 걷게 된다 — 그래서 하네스 종류와
 *   무관하게 잰다. (같은 날 적대검토가 잡은 더 큰 모양 — tmux 표식이 빈 claude 세션이 exited·working 으로 보이던 것 — 은
 *   #3892 가 관측을 해소된 하네스로 옮겨 닫았다. 이 판정은 그 수정과 무관하게 성립한다.)
 *  · 스피너 — 포그라운드가 **셸이 아닐 때만** 센다. 셸이면 그 글리프는 끝난 하네스가 남긴 제목일 수 있다(busy 가 offline 을
 *    보는 것과 같은 이유다).
 *  · 훅 보고 — 신선한(PHASE_TTL_SEC 안) busy 만 센다. 만료가 있어 멈춘 보고가 영구 보호가 되지 않는다.
 */
export function harnessReportsBusy(i: {
  paneCmd: string; paneTitle: string; reported: { phase: ReportedPhase; at: number } | null; nowSec: number;
}): boolean {
  if (!SHELL_CMDS.has((i.paneCmd || "").trim()) && isSpinning(i.paneTitle)) return true;
  return isPhaseFresh(i.reported, i.nowSec) && i.reported?.phase === "busy";
}

// 실행 단계 판정 — **보고와 스크래핑 두 출처의 우선순위표**. 순수 함수라 표 자체를 테스트로 못박는다.
//  ⚠ 지금은 보고가 스크래핑을 **덮지 않고 더한다**(3·4번 규칙이 살아 있다). 훅 배선이 전 세션에 퍼지기 전까진
//   보고가 없는 세션(구 세션·incognito=LIVELY_OFF·훅 비활성)이 남고, 그 세션들은 종전 판정 그대로여야 하기 때문이다.
//   보고 경로가 실증되면 3·4번을 지우는 것으로 스크래핑을 은퇴시킨다(이 함수 밖은 손댈 필요 없다).
//  1) 신선한 waiting 보고 — **가장 단단한 사실**(승인 다이얼로그가 떴다고 하네스가 직접 말했다). 스피너보다 위에
//     두는 이유: 스피너는 글리프 추측이고, 이건 이벤트다.
//  2) 신선한 busy 보고 — 이게 스크래핑 waiting 보다 위라 #853 류 오탐(전사에 남은 '❯ ')이 턴 진행 중엔 무력화된다.
//  3) 스피너(레거시) — 보고가 없거나 만료됐을 때. 보고가 idle 이어도 스피너가 돌면 스피너를 믿는다(스피너가
//     돈다는 건 지금 실제로 돌고 있다는 강한 양성 신호다 — Stop 훅을 놓친 세션을 구제한다).
//  4) capture-pane 대기(레거시) — 위 어느 것도 아닐 때.
//  5) #4502 화면이 «턴이 돈다» 고 말한다(하네스 run = turn — 푸터 «esc to interrupt» · 스피너 줄). 보고가 idle 이어도 이긴다:
//     보고는 이벤트가 나야 갱신되는데(도구 하나가 10분 넘게 돌면 만료 · 훅이 안 걸린 도구만 쓰는 턴) 이건 지금의 화면이다.
//     스피너(3)의 후계다 — Claude Code 는 제목에 스피너를 더 이상 안 그린다. 대기(4) 밑인 건 사람이 답할 일을 먼저 보이려는 것.
//     ⚠ 턴이 끝나고 백그라운드 작업을 기다리는 화면(background)은 여기 안 든다 — 실행 단계가 아니다(screenRunEffects 머리말).
//  6) idle.
//  ⚠ #3870 화면이 «사람이 턴을 끊었다» 고 말하면(하네스 run = stopped) **2번의 busy 보고를 버린다** — 끊긴 턴엔 Stop 훅이 안 떠서
//     그 보고는 끝난 턴의 것이다. waiting 보고(1)와 스피너(3)는 그대로다(끊은 뒤에 실제로 벌어진 일일 수 있다).
//  ⚠ #6787 화면이 «묻는 창이 없다 — 입력칸이 돌아왔다» 고 확실히 말하면(answered) **1번의 waiting 보고를 버린다** — 답을 고른 순간엔 훅이
//     안 떠서 그 보고는 이미 답한 질문의 것이다. 모르는 화면(answered 거짓)에선 종전대로 보고를 믿는다. 버린 뒤는 아래 순서 그대로다:
//     턴이 돌고 있으면 5번이 «작업 중», 거절해서 멈췄으면 6번 idle.
export function resolveAgentPhase(i: {
  reported: { phase: ReportedPhase; at: number } | null; nowSec: number; spinning: boolean; scrapedWaiting: boolean;
  scrapedTurn?: boolean; scrapedStopped?: boolean; scrapedAnswered?: boolean;
}): ReportedPhase {
  const fresh = isPhaseFresh(i.reported, i.nowSec) ? i.reported : null;
  if (fresh?.phase === "waiting" && !i.scrapedAnswered) return "waiting";
  if (fresh?.phase === "busy" && !i.scrapedStopped) return "busy";
  if (i.spinning) return "busy";
  if (i.scrapedWaiting) return "waiting";
  if (i.scrapedTurn) return "busy";
  return "idle";
}

// 이 보고가 '일이 진행됐다'인가 — 활동 시각(lastActive)을 올릴지의 유일한 판정. 순수 함수로 뽑아 표를 고정한다.
//  lastActive 는 회수(idle TTL)와 '작업 완료(안 본 채 끝난 작업)' 배지가 **함께** 보는 값이라, 잘못 올리면 둘이
//  같이 망가진다 — 방치된 세션이 영원히 '방금 작업함'이 되어 회수도 안 되고 배지도 늘 켜져 있다.
//  · busy = 지금 돌고 있다 → 반복이어도 진행이다.
//  · 상태가 바뀐 순간 = 진행. **busy→idle 이 특히 중요하다**: 방금 턴이 끝난 그 시각이고, '작업 완료' 판정이
//    정확히 그 시각을 봐야 한다(종전엔 5분 폴링이 마지막으로 스피너를 본 때가 대신 찍혀 최대 5분 어긋났다).
//  · 같은 상태의 하트비트(idle→idle, waiting→waiting)는 진행이 아니다.
//  · phase 없음 = 구 훅의 활동 보고 → 종전 동작 그대로 올린다.
export function isActivityProgress(phase: ReportedPhase | undefined, prev: ReportedPhase | null): boolean {
  if (!phase) return true;
  return phase === "busy" || phase !== prev;
}

// #1059 — 이 세션이 **지금 활동했다**고 기록한다(하네스 훅 보고용). 회수 판정의 활동 시각은 tmux
//  `@box_last_busy` 가 SoT 다(reaper 가 보는 SessionInfo.lastActive 가 여기서 온다) — DB 만 갱신하면
//  reaper 가 못 본다. 그래서 tmux 메타 + DB 미러 둘 다 쓴다.
//  왜 훅이 필요한가: 종전 활동 관측은 게이트웨이가 5분마다 pane 제목 스피너를 훔쳐보는 방식이라
//   ① tick 사이에 짧게 끝나는 작업을 놓치고 ② Claude Code UI 가 바뀌면 조용히 깨진다(#853 오탐 이력).
//   훅은 툴을 쓸 때마다 실제로 실행되므로 추측이 아니다.
//  #1221 — phase 를 함께 받으면 실행 단계(busy·waiting·idle)도 tmux 메타에 싣는다. phase 없이 부르면 종전 그대로
//   활동 시각만 갱신한다(구 훅 호환 — 새 게이트웨이 + 구 훅 조합에서 무회귀).
//  #1842 — **전이(prev→phase)를 반환한다.** 이 함수가 곧 "지금 단계가 바뀌었다"를 아는 유일한 자리라서,
//   실시간 알림은 이 값 없이는 30초 폴링으로 같은 사실을 다시 발견해야 한다. 알림 관심사를 이 파일에
//   들이지 않으려고(여긴 tmux 계층이다) **판단은 하지 않고 사실만 돌려준다** — 무엇이 알림인지는 호출자가 정한다.
export async function markSessionActive(id: string, phase?: ReportedPhase, nowSec = Math.floor(Date.now() / 1000), bg?: number | null, sched?: ReportedSched | null): Promise<SessionPhaseChange | null> {
  let prev: ReportedPhase | null = null;
  if (phase) {
    prev = parseReportedPhase(await getOpt(id, "@box_state"))?.phase ?? null;   // 전이 여부 판정용(아래)
    //  #4588 idle 엔 bg=<n>. ⚠ bg 없는 idle 에 직전 bg 를 잇지 않는다 — 훅이 «못 셌다»(띄움 문구를 못 알아봄 등)고 말한 idle 에
    //   옛 bg=0 을 이으면 기다리는 세션의 점이 꺼진다(격리 리뷰). 새 훅은 모든 idle 보고에서 센다(work-flag).
    //  #4695 — 예약(wake·cron)도 같은 규율이다: 이번 보고에 없으면 안 싣는다(«모른다» — 하네스 종료 규칙이 그 세션을 끄지 않는다).
    await tmuxQuiet(["set-option", "-t", id, "@box_state", formatReportedPhase(phase, nowSec, bg, sched)]);
  }
  const changed = !!phase && phase !== prev;
  if (!isActivityProgress(phase, prev)) return changed ? { prev, phase: phase as ReportedPhase, at: nowSec } : null;   // 하트비트는 활동 시각을 올리지 않는다(위 표 참조)
  setLastBusy(id, nowSec);                                        // 이 프로세스 관측치도 함께 올린다
  await tmuxQuiet(["set-option", "-t", id, "@box_last_busy", String(nowSec)]);
  await touchSessionBusy(id, nowSec).catch(() => { /* 비치명 — 레코드 없음·DB 다운 */ });
  return changed ? { prev, phase: phase as ReportedPhase, at: nowSec } : null;
}

/** 단계가 실제로 **바뀐** 순간 (#1842). 같은 단계 재보고(하트비트)는 전이가 아니라 null 이다. */
export interface SessionPhaseChange { prev: ReportedPhase | null; phase: ReportedPhase; at: number }

/**
 * 이 세션 화면을 **지금 보고 있다**고 기록한다 (#1954 3차, `@box_last_seen`).
 *
 * markSessionActive 와 같은 자리(tmux 세션 옵션)에 두는 이유도 같다 — 게이트웨이가 재기동해도 살아남고,
 *  목록 조회가 어차피 읽는 한 줄에 딸려 온다. 다른 점은 **누가 찍느냐**다: 활동은 하네스 훅이, 열람은 화면이 찍는다.
 *
 * ⚠ 왜 tmux `session_last_attached` 로 안 되나: 그건 클라이언트가 **붙는 순간**의 도장이라 탭 DOM 을 유지하는
 *  새 셸에서는 세션당 평생 한 번뿐이다(자세한 배경은 tmux-exec.ts LIST_FMT 주석). '보고 있다'는 지속 상태라
 *  지속적으로 갱신되는 신호가 따로 있어야 한다.
 *
 * 실패해도 조용히 넘긴다 — 열람 도장을 못 찍은 최악의 결과는 '초록점이 좀 더 오래 켜져 있다'이지,
 *  사람이 보고 있는 화면을 망가뜨릴 일이 아니다.
 */
export async function markSessionSeen(id: string, nowSec = Math.floor(Date.now() / 1000)): Promise<void> {
  await tmuxQuiet(["set-option", "-t", id, "@box_last_seen", String(nowSec)]);
}
