// 세션의 **첫 지시**를 하네스 입력창이 뜬 뒤에 넣는다 (#1719 홈 입력창).
//
//  왜 따로 있나: 홈에서 프롬프트를 치고 Enter 를 누르면 세션이 **막 뜨는 중**이다. 하네스(Claude Code)는 부팅에 수 초가
//  걸리고, 새 폴더면 그 앞에 **신뢰 대화상자**("Do you trust the files in this folder?")까지 뜬다. 그 사이에 send-keys 로
//  글자를 밀어 넣으면 ⓐ TUI 가 raw 모드로 바뀌기 전 tty 라인버퍼에 남거나 ⓑ 대화상자의 선택지로 흡수돼 **조용히 사라진다**.
//  그래서 '보이는 것'을 보고 넣는다 — 입력창이 화면에 그려진 뒤에만 텍스트를 넣고 제출한다.
//
//  판정은 순수 함수(firstPromptStep)로 떼어 표로 못박고, 실행부(injectFirstPrompt)는 그 판정을 폴링할 뿐이다.
//  실행부는 응답을 막지 않는다(createSession 이 `void` 로 띄운다) — 화면은 세션 대화창으로 먼저 가고,
//  거기서 대화 파일에 내 말이 나타나는 걸 따라간다(session-chat.ts). 못 넣으면 warn 로그만 남긴다 — 세션은 살아 있고,
//  사람이 대화창·터미널에서 다시 치면 된다(조용한 실패가 아니라 화면이 '아직 기록에 안 나타났다'고 말한다).
//
//  ⚠ 신뢰 대화상자 자동 수락은 **세션 전용 폴더일 때만**(라이블리가 방금 만든 빈 폴더 — 신뢰할 파일 자체가 없다).
//   사람이 고른 폴더는 그 사람의 판단이라 대신 누르지 않는다(대화창의 '확인 대기' 배너가 Enter 를 대신 눌러 준다).
import { SHELL_CMDS } from "./phase.js";
import { harnessIo } from "./harness-io/adapter.js";
import { codexComposerState, codexIo } from "./harness-io/codex.js";
import { tmux, isTmuxCallCutOff } from "./tmux-exec.js";
import { sendKeysToSession, SendKeysNotStarted, sendKeyToSession, sendDownToSession, pastesFor, oneLineOf, startsWithKey, codexNotice, type SessionInput, type SendKeysOpts } from "./send-keys.js";
import { inputHolds, submitGuard, SUBMIT_POLL_MS } from "./submit-check.js";   // #4818 — 넣은 뒤 입력칸에 우리 글이 남았나

export type FirstPromptStep = "wait" | "accept-trust" | "dismiss-update" | "send" | "give-up";

// 하단 라이브 UI 영역만 본다(phase.ts detectAwaiting 과 같은 이유 — 전사(과거 대화)가 위에 남아 있다).
const TAIL_LINES = 14;
// Claude Code 입력창이 떠 있다는 표식(phase.ts INPUT_BOX 와 같은 문구 — 두 군데가 같은 화면을 본다).
const INPUT_BOX = /\b(auto|manual|plan|accept edits|bypass permissions) mode on\b|\? for shortcuts|shift\+tab to cycle/i;
// 새 폴더 신뢰 대화상자 — 하네스마다, 그리고 **버전마다** 문구가 다르다.
//  ⚠ 기본 선택도 버전마다 다르다 — 2.1.263 은 **«No, exit» 이 기본**이다(#3626 실측). 그래서 '기본을 Enter 로'
//   가 아니라 **화면에서 Yes 를 찾아 그리로 옮긴 뒤** 누른다(trustAcceptDowns).
//  · Claude Code(구): "Do you trust the files in this folder?"
//  · Claude Code 2.1.245(현행, 실측 2026-08-25): "Quick safety check: Is this a project you created or one you trust?"
//    + 선택지 "❯ 1. Yes, I trust this folder"
//  · Codex 0.153.4(실측 2026-09-24): "Do you trust the contents of this directory?" + "› 1. Yes, continue / 2. No, quit"
//    — 문안은 위 ①에 걸리지만 **커서 글자가 `›`** 라 선택지 판정(TRUST_OPTION)에 그 글자를 넣어야 눌러진다.
//  · Codex 0.157.0(실측 2026-09-25 — 하루 만에 판이 바뀌었다): "Folder access … **Trust this folder?**" +
//    "› 1. Trust and continue / 2. Back to Agent Command Center" + "enter continue · esc back".
//    문구도 선택지 낱말도 통째로 바뀐다 — 그래서 **낱말 두 벌(Yes·Trust / No·Back)** 을 다 받는다. 판이 또 바뀌면
//    선택지를 못 읽어 null 이 되고(아무것도 안 누름), 화면 판정(codex.screen)이 번호 메뉴 모양으로 대화상자를 잡는다.
//  · Antigravity: "Do you trust the contents of this project?" (실측 2026-08-18 — 종전 정규식이 못 잡아
//    ⓐ 세션 전용 폴더인데 자동 수락이 안 됐고 ⓑ 6초 뒤 '하네스가 떴다'로 오판해 첫 지시를 대화상자에 밀어 넣었다).
//  ⚠ 문구 하나만 알면 하네스가 문안을 바꾸는 순간 **첫 지시가 조용히 유실된다**(90초 give-up) — 실제로 그렇게 됐다
//   (2026-08-25 dev 노드 프로젝트 세션: 대화상자에서 멈춘 채 첫 지시가 통째로 사라졌다). 그래서 세 축으로 잡는다:
//   ①구 claude 문안 ②"is this a project you created/trust" ③**선택지 줄** `[❯>] N. Yes, … trust …`(문안이 바뀌어도
//   '기본 선택 Yes' 는 남는다). ③은 줄머리에 앵커돼 있어 본문이 trust 를 언급하는 것만으로는 안 걸린다(오탐 방지).
const TRUST_DIALOG = /trust the (files|contents) (in|of) this (folder|directory|project)|is this a project you (created|trust)|\bTrust this folder\b|(^|\n)[ \t]*[❯›>]?[ \t]*\d*[.)]?[ \t]*(Yes,[^\n]*\btrust\b|Trust and continue)/i;
// codex 시작 «업데이트 하시겠습니까» 창 — **Enter 를 절대 보내면 안 되는 창**(실측 2026-09-26, 매니지드 라이브 pane):
//
//      ✨ Update available! 0.149.1 -> 0.157.1
//    › 1. Update now (runs `npm install -g @openai/codex`)
//      2. Skip
//      3. Skip until next version
//      Press enter to continue
//
//  커서가 **1번**에 있다. Enter 면 `npm install -g` 가 돌고, 테넌트 이미지의 전역 prefix 는 root 소유라
//  EACCES(exit 243)로 실패한 뒤 **codex 가 그대로 끝난다** → pane 이 셸이 되고 사람은 «내가 직접 codex 라고
//  쳐야 실행된다» 를 본다. 실측으로 **Escape** 는 창만 닫고 codex 를 그대로 띄운다(입력칸 준비됨).
//  ⚠ 창이 아예 안 뜨게 하는 것이 첫 겹이다(codex-update-check.ts — 설정 루트 키). 이 층은 그 키가 아직
//   안 심긴 홈·사람이 되돌린 홈을 위한 **두 번째 겹**이다.
//  ⚠ 판정은 **번호 선택지 줄**로만 한다(TRUST_DIALOG 와 같은 교리) — standalone 설치본은 같은 문안을
//   «비차단 배너» 로만 띄우고 입력칸이 살아 있다(실측). 배너에 Escape 를 쏘면 사람이 치던 것이 지워질 수 있다.
const UPDATE_OPTION = /^[ \t]*[❯›>]?[ \t]*\d+[.)][ \t]*(Update now|Skip until next version)\b/im;
// 하네스가 아직 뜨는 중인데 화면에 아무 표식이 없을 때, 비-Claude 하네스에 쓰는 보수적 대기(입력창 문구를 모르는 하네스).
const OTHER_HARNESS_SETTLE_MS = 6000;

// ── 얼마나 기다리나(injectFirstPrompt) ─────────────────────────────────────────────────────────────
//  부팅 창 — 이 안에서는 촘촘히(0.4s) 보고, 입력창을 **못 알아보는** 하네스의 추정 전송(아래 폴백)도 이 안에서만 한다.
export const FIRST_PROMPT_BOOT_MS = 90_000;
//  사람을 기다리는 창 — 입력창을 알아볼 수 있는 하네스는 이만큼 들고 있다가 뜨는 순간 넣는다.
//  🔴 왜 90초가 아닌가(실측 2026-09-22, 원준님 맥미니 노드 box-wonjoon-jang-676fd1b9): 새로 생긴 멤버 프로필
//   (CLAUDE_CONFIG_DIR 빈 폴더)에서 Claude Code 는 **첫 실행 안내**(글자 스타일 → 로그인 방법 → 로그인 → 보안 안내 →
//   bypass 경고)를 차례로 띄우고 전부 사람 입력을 기다린다. 사람이 그걸 넘기는 데 90초가 넘게 걸렸고, 그 사이 이 함수가
//   포기해 홈에서 [시키기]로 보낸 지시가 **통째로 사라졌다** — 사람에겐 «시켰는데 세션이 아무것도 안 한다» 로 보였다.
//   게이트웨이 경로(아웃박스)는 같은 이유로 이미 2시간을 든다(session-outbox NOT_READY_TTL_MS, #2154) — 노드 경로만
//   90초였다. 같은 교리를 쓴다: 지시를 들고 있는 목적이 바로 **사람이 화면을 넘기고 돌아올 때까지**다.
//  ⚠ 이 창이 길어도 **입력창이 보이기 전에는 절대 안 넣는다**(firstPromptStep 이 그대로 지킨다) — 기다림만 길어진다.
export const FIRST_PROMPT_HOLD_MS = 2 * 60 * 60_000;
//  부팅 창을 넘긴 뒤의 폴 간격 — 사람이 화면을 넘기면 2초 안에 들어간다. 2시간 × 0.4s 폴은 tmux 를 괜히 두드린다.
const HOLD_POLL_MS = 2_000;
// 새 세션을 만든 직후 tmux pane 이 아직 조회되지 않거나 capture-pane/display-message 중 하나가 순간 실패할 수 있다.
// 첫 조회 실패를 곧바로 «세션이 사라졌다»로 해석하면, 게이트웨이가 이미 성공 응답을 준 첫 지시가 조용히 유실된다.
// 연속 조회 실패만 이 창만큼 허용하고, 그 사이 한 번이라도 다시 읽히면 정상 판정 루프로 돌아간다.
export const FIRST_PROMPT_PEEK_GRACE_MS = 15_000;
//  #6728 — 조회가 **시간 초과로 끊긴** 것은 «세션이 없다» 가 아니라 «그 컴퓨터가 느리다» 다. 이어서 이만큼 끊길 때까지는 지시를 들고 있는다.
//   실측 2026-12-22(윈도우 노드): psmux 명령 하나가 0.8~6.2초라 5초 상한에 걸렸고, 그 한 번에 홈의 첫 지시가 버려졌다.
export const FIRST_PROMPT_SLOW_GRACE_MS = 10 * 60_000;
//  화면 한 번 보는 데 이보다 오래 걸리면 느린 컴퓨터다 — 부른 쪽(RPC 상한 15초)을 붙잡지 않고 뒤에서 넣는다.
const SLOW_PEEK_MS = 3_000;

/**
 * 이어지는 실패를 얼마나 참나 — 끊긴 답(느림)과 그 밖의 실패(세션이 없을 수 있다)를 따로 잰다.
 *  `miss` 는 아직 참을 만하면 null, 넘겼으면 그동안의 ms. 느림이 한 번 끼면 «없다» 쪽 시계는 처음부터 다시 간다.
 */
function patience(now: () => number, goneMs: number): { ok: () => void; miss: (e: unknown) => number | null } {
  let goneSince: number | null = null;
  let since: number | null = null;
  return {
    ok: () => { goneSince = null; since = null; },
    miss: (e) => {
      const t = now();
      since ??= t;
      if (isTmuxCallCutOff(e instanceof SendKeysNotStarted ? e.cause : e)) goneSince = null; else goneSince ??= t;
      if (goneSince !== null && t - goneSince > goneMs) return t - goneSince;
      return t - since > FIRST_PROMPT_SLOW_GRACE_MS ? t - since : null;
    },
  };
}

// 신뢰 대화상자의 **선택지 줄** — `❯ No, exit` · `  Yes, I trust this folder` · 구판 `❯ 1. Yes, …` 를 함께 잡는다.
//  줄머리 앵커 + Yes/No 로 시작하는 것만 = 본문이 trust 를 언급하는 것만으로는 안 걸린다(TRUST_DIALOG 와 같은 교리).
//  ⚠ 커서 글자는 하네스마다 다르다 — claude `❯` · codex `›`(U+203A, 실측 2026-09-24) · 일부 판은 `>`.
//   codex 를 안 넣었더니 선택지 두 줄을 읽고도 «커서를 못 찾았다»(null)로 떨어져, 신뢰 대화상자에서 아무것도 안 눌렀다.
//  #5332 — codex 0.157.1·0.166.0 의 신뢰 창 두 번째 줄은 «2. Quit» 이다(실측 2026-11-06 — «Back to …» 이 아니다). 그 낱말을 몰라
//   선택지를 한 줄만 읽고 null(아무것도 안 누름)로 떨어졌다. Quit 은 Trust·Back 처럼 커서·번호가 붙은 줄에서만 센다.
const TRUST_OPTION = /^[ \t]*([❯›>])?[ \t]*(\d+[.)])?[ \t]*(Yes|No|Trust|Back|Quit)\b(.*)$/i;

/**
 * 신뢰 대화상자에서 **«Yes» 까지 몇 칸 내려가야 하나** (순수) — 못 읽으면 `null`.
 *
 * 🔴 왜 세느냐 (#3626, 2026-09-07 실측): 종전엔 그냥 **Enter 한 방**이었고, 그 근거는 이 파일에 적혀 있던
 *  «기본 선택은 전부 Yes» 였다. 그 전제가 **현행 Claude Code 에서 뒤집혔다** — 2.1.263 의 화면은
 *
 *      ❯ No, exit
 *        Yes, I trust this folder
 *
 *  라 기본 선택이 **«No, exit»** 다(hammurabi 실측 캡처). 그래서 그 Enter 가 하네스를 **종료**시켰다.
 *  윈도우 노드엔 하네스 런처 폴백이 없어(catalog.harnessLaunchArgv) pane 이 통째로 사라지고, 화면의 부팅
 *  게이트가 그 죽음을 보고 복원으로 가 **인자 없는 `claude --resume`(후보 0건 피커)** 가 떴다
 *  (상민님 신고: 홈에서 [시키기] → «멈춰 있는 세션이에요» → «이어받기 세션을 열었어요» → 빈 피커).
 *
 * ⚠ **못 읽으면 아무것도 누르지 않는다**(null). 맹목적 Enter 는 이 사고의 원인이고, 잘못 누르는 것은
 *  안 누르는 것보다 나쁘다 — 안 누르면 대화상자가 남아 사람이 답할 수 있지만(대화창의 '확인 대기' 배너),
 *  잘못 누르면 세션이 죽는다. 문안·순서가 또 바뀌어도 이 함수는 **조용히 위험해지지 않는다**.
 * ⚠ 위로는 안 간다 — 랩어라운드를 보장하는 TUI 규약이 없다. 커서가 Yes 보다 아래면 null 이다.
 */
export function trustAcceptDowns(tail: string[]): number | null {
  const opts: Array<{ cursor: boolean; yes: boolean; text: string }> = [];
  for (const line of tail) {
    const m = TRUST_OPTION.exec(line);
    if (!m) continue;
    //  #4135 — 판마다 선택지 낱말이 다르다: claude·codex 0.153.4 는 «Yes/No», codex 0.157.0 은 «Trust and continue /
    //   Back to …». 수락은 Yes·Trust, 거절은 No·Back 이다(실측 2026-09-24·25).
    //  ⚠ 다만 Trust·Back 은 **본문에도 흔한 낱말**이다 — 0.157.0 의 설명문이 "Trust this folder? Codex can read…"
    //   로 시작한다. 그 줄을 선택지로 세면 커서보다 위에 «수락» 이 하나 생겨 판정이 null 이 되고(실측: 이 시험이
    //   빨간불이었다) 아무것도 못 누른다. 그래서 그 두 낱말은 **커서나 번호가 앞에 붙은 줄**에서만 선택지로 본다.
    //   Yes·No 는 종전 그대로 둔다(본문이 그 낱말로 시작하는 일은 드물고, 번호 없는 실측 화면이 있다 — V263).
    const marked = !!m[1] || !!m[2];
    const word = m[3];
    if (/^(trust|back|quit)$/i.test(word) && !marked) continue;
    opts.push({ cursor: !!m[1], yes: /^(yes|trust)$/i.test(word), text: line.trim() });
  }
  if (opts.length < 2) return null;                       // 선택지를 못 읽었다
  const cursor = opts.findIndex((o) => o.cursor);
  const yes = opts.findIndex((o) => o.yes);
  if (cursor < 0 || yes < 0) return null;                 // 커서·Yes 중 하나를 못 찾았다
  return yes >= cursor ? yes - cursor : null;             // 위로 올라가야 하면 모른다고 답한다
}

export function tailOf(pane: string, n = TAIL_LINES): string[] {
  return pane.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "").slice(-n);
}

/**
 * 지금 화면으로 무엇을 할지(순수).
 *  - give-up: 시간 초과(하네스가 로그인 화면 등에 멈춰 입력창이 영영 안 뜬다).
 *  - accept-trust: 신뢰 대화상자가 떠 있고 자동 수락이 허용된 자리(세션 전용 폴더) — Enter 로 기본 선택(Yes)을 고른다.
 *  - send: 입력창이 보인다(Claude) / 하네스가 포그라운드로 자리 잡고 충분히 지났다(그 밖의 하네스).
 *  - wait: 아직.
 *
 *  `blindMaxMs` — 입력창을 **못 알아보는** 하네스(맨 아래 폴백: 포그라운드·경과 시간으로 추정)에 넣어도 되는 상한.
 *   이걸 넘기면 그 추정은 포기한다: 오래 지나서 포그라운드가 셸이 아닌 것은 «하네스가 떴다» 가 아니라 사람이 셸에서 딴
 *   프로그램을 켠 것일 수 있다. 입력창을 **알아보는** 하네스(claude · screen 판정)는 maxMs 까지 기다린다. 생략하면 제한 없음
 *   (아웃박스처럼 maxMs 가 원래 짧은 호출자).
 */
export function firstPromptStep(i: { pane: string; harness: string; paneCmd: string; elapsedMs: number; maxMs: number; trustOk: boolean; blindMaxMs?: number }): FirstPromptStep {
  if (i.elapsedMs > i.maxMs) return "give-up";
  const tail = tailOf(i.pane);
  const tailText = tail.join("\n");
  //  ★ 업데이트 창을 **신뢰 대화상자보다 먼저** 본다 — codex 는 그 둘을 이 순서로 띄운다(실측). trustOk 와
  //   무관하다: 여기서 하는 답은 «업데이트 안 함» 이고, 그건 사람의 보안 결정이 아니라 우리가 이미 내린 결정이다
  //   (이미지의 계약은 «업데이트 = 이미지 재빌드» 다). 그리고 그 창을 그냥 두면 첫 지시가 영영 안 들어간다.
  if (UPDATE_OPTION.test(tailText)) return "dismiss-update";
  if (TRUST_DIALOG.test(tailText)) return i.trustOk ? "accept-trust" : "wait";
  // 하네스가 화면 판정을 선언했으면(#1719 계약 축 screen) 그것이 정본이다 — 휴리스틱보다 먼저.
  //  auth(로그인·인증 검증)에 넣으면 거부돼 사라지고(antigravity 실측 — "아직 인증 확인중" 거부), dialog 에 넣으면
  //  대화상자가 삼킨다. busy 는 큐잉 보장이 없으면 기다렸다 넣는다. 판정 불가(null)면 아래 폴백으로.
  const scr = harnessIo(i.harness)?.screen?.(tail) ?? null;
  if (scr === "ready") return "send";
  if (scr === "auth" || scr === "busy") return "wait";
  if (scr === "dialog") return "wait";                        // 신뢰 대화상자는 위에서 이미 갈랐다 — 그 밖의 대화상자는 대신 안 누른다
  if (i.harness === "claude") return tail.some((l) => INPUT_BOX.test(l)) ? "send" : "wait";
  // 그 밖의 하네스 — 입력창 문구를 모른다. 포그라운드가 셸이 아니게 된 뒤(하네스가 떴다) 조금 기다렸다 넣는다.
  if (i.blindMaxMs !== undefined && i.elapsedMs > i.blindMaxMs) return "give-up";
  const fg = (i.paneCmd || "").trim();
  if (!fg || SHELL_CMDS.has(fg)) return "wait";
  return i.elapsedMs >= OTHER_HARNESS_SETTLE_MS ? "send" : "wait";
}

/** pane 화면·포그라운드 명령을 한 번 읽는다(세션이 사라졌으면 throw). */
async function peek(id: string): Promise<{ pane: string; paneCmd: string }> {
  const [pane, paneCmd] = await Promise.all([
    tmux(["capture-pane", "-t", id, "-p"]),
    tmux(["display-message", "-p", "-t", id, "#{pane_current_command}"]),
  ]);
  return { pane, paneCmd: paneCmd.trim() };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 실행부 의존성 — 운영에서는 tmux/실제 시계를 쓰고, 시험에서는 시작 직후 pane 조회 실패를 재현한다. */
export interface FirstPromptRuntime {
  peek: (id: string) => Promise<{ pane: string; paneCmd: string }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** 일반 키 입력과 붙여넣기, 코덱스 자동 안내를 구분한다. */
  send: (id: string, text: string, opts?: SendKeysOpts) => Promise<void>;
  trustKeys: TrustKeys;
}

/**
 * 신뢰 대화상자에 보낼 키 — 시험은 tmux 없이 이걸 바꿔 끼운다.
 *  `esc` 는 **없어도 된다**(#4135 후속) — 아웃박스의 원격 호스트 칸은 키 RPC 모양이 «내리기+Enter» 로 고정이고
 *  (호스트 번들은 따로 갱신된다), 모르는 걸음을 보내면 그 칸이 통째로 게이트웨이로 강등된다. 없으면 종전대로
 *  기다린다 — 그 세션은 codex 설정 층(codex-update-check.ts)이 애초에 그 창을 안 띄운다.
 */
export interface TrustKeys {
  down: (id: string, times: number) => Promise<void>;
  enter: (id: string) => Promise<void>;
  esc?: (id: string) => Promise<void>;
}
/** 이 호스트의 tmux 로 누르는 키 — 아웃박스 실행 자리의 게이트웨이 칸도 같은 키를 쓴다(`sessions/outbox-exec`, #3773). */
export const TMUX_TRUST_KEYS: TrustKeys = {
  down: sendDownToSession,
  enter: (id) => sendKeyToSession(id, "Enter"),
  esc: (id) => sendKeyToSession(id, "Escape"),
};

/** 업데이트 창을 닫을 때 Escape 를 보내는 횟수 상한 — 판이 바뀌어 안 닫히면 폴마다 쏘지 않는다(빈 입력칸 Escape 는 무해하지만 무의미하다). */
export const UPDATE_ESC_MAX = 2;

/**
 * codex 시작 «업데이트» 창을 **Escape 로** 닫는다 (#4135 후속 · 실측 2026-09-26).
 *  Enter 를 보내지 않는 이유는 UPDATE_OPTION 머리말에 있다(1번 = npm 설치 = 그 자리에서 codex 즉사).
 * @returns `dismissed` — 키를 보냈다(결과는 다음 폴에서 화면으로 본다) · `unsupported` — 이 자리엔 Escape 걸음이 없다.
 */
export async function dismissUpdatePrompt(id: string, keys: TrustKeys = TMUX_TRUST_KEYS): Promise<"dismissed" | "unsupported"> {
  if (!keys.esc) return "unsupported";
  await keys.esc(id).catch(() => { /* 다음 폴에서 다시 본다 */ });
  return "dismissed";
}

/**
 * 신뢰 대화상자를 **화면을 읽고** 수락한다 — «Yes» 까지 내린 뒤 Enter (#3626 · #3949).
 *  첫 지시(`injectFirstPrompt`)와 아웃박스(`session-outbox` 의 준비 판정)가 **둘 다 이 함수**를 부른다.
 *  #3626 은 첫 지시 쪽만 고쳤는데, 게이트웨이에서 만든 세션의 첫 지시가 실제로 들어가는 곳은 아웃박스였고
 *  거기는 계속 맹목 Enter 를 눌렀다(#3949) — 같은 판단이 두 자리에 있으면 한쪽만 고쳐진다.
 *
 * @returns `accepted` — 키를 보냈다. 결과는 다음 폴에서 화면으로 본다(키 실패도 삼킨다 — 다음 폴이 다시 판단한다).
 *          `unreadable` — 선택지를 못 읽어 **아무것도 안 눌렀다**. 잘못 누르면 하네스가 꺼진다(trustAcceptDowns 머리말).
 */
export async function acceptTrustDialog(id: string, pane: string, keys: TrustKeys = TMUX_TRUST_KEYS): Promise<"accepted" | "unreadable"> {
  const downs = trustAcceptDowns(tailOf(pane));
  if (downs === null) return "unreadable";
  if (downs > 0) await keys.down(id, downs).catch(() => { /* 다음 폴에서 다시 본다 */ });
  await keys.enter(id).catch(() => { /* 다음 폴에서 다시 본다 */ });
  return "accepted";
}

/**
 * 첫 지시를 넣는다 — 입력창이 뜰 때까지 폴링하고, 신뢰 대화상자면 수락하고, 뜨면 넣는다.
 *  부팅 창(FIRST_PROMPT_BOOT_MS) 안에서는 0.4s, 그 뒤로는 사람이 첫 실행 안내·로그인을 넘기길 기다리며 2s 로 본다.
 *  maxMs(기본 FIRST_PROMPT_HOLD_MS)를 넘기면 포기한다(warn). 세션이 그새 사라져도(사용자가 닫음) 조용히 끝난다.
 *  ⚠ 자동 수락(trustOk)은 세션 전용 폴더에서만 참으로 넘긴다(파일 머리말).
 */
export async function injectFirstPrompt(id: string, harness: string, text: string, opts?: { maxMs?: number; pollMs?: number; trustOk?: boolean }): Promise<boolean> {
  return injectFirstPromptWithRuntime(id, harness, text, opts);
}

/** `injectFirstPrompt`의 실행부. runtime은 시작 직후 tmux 조회 실패까지 결정론적으로 시험하기 위한 경계다. */
export async function injectFirstPromptWithRuntime(
  id: string,
  harness: string,
  text: string,
  opts?: { maxMs?: number; pollMs?: number; trustOk?: boolean; peekGraceMs?: number },
  runtime: FirstPromptRuntime = {
    peek,
    sleep,
    now: Date.now,
    send: sendKeysToSession,
    trustKeys: TMUX_TRUST_KEYS,
  },
): Promise<boolean> {
  const maxMs = opts?.maxMs ?? FIRST_PROMPT_HOLD_MS;
  const pollMs = opts?.pollMs ?? 400;
  const trustOk = opts?.trustOk ?? false;
  const peekGraceMs = opts?.peekGraceMs ?? FIRST_PROMPT_PEEK_GRACE_MS;
  const t0 = runtime.now();
  const peeks = patience(runtime.now, peekGraceMs);
  const sends = patience(runtime.now, peekGraceMs);
  let saidRetry = false;
  let acceptedTrust = false;
  let escPressed = 0;        // #4135 후속 — 업데이트 창에 보낸 Escape 횟수(UPDATE_ESC_MAX 까지)
  let saidHolding = false;
  let saidUnreadable = false;
  for (;;) {
    let seen: { pane: string; paneCmd: string };
    try {
      seen = await runtime.peek(id);
      peeks.ok();
    } catch (e) {
      const missingMs = peeks.miss(e);
      // 정확히 경계인 순간에도 한 번 더 읽는다. pane 생성과 이 폴이 같은 시각에 맞물려 첫 지시를 버리지 않기 위해서다.
      if (missingMs === null) {
        await runtime.sleep(pollMs);
        continue;
      }
      console.warn(`[terminal] 첫 지시를 넣지 못했다(${id}) — 세션 화면을 ${Math.round(missingMs / 1000)}초 동안 읽지 못했다.`);
      return false;
    }
    const elapsedMs = runtime.now() - t0;
    const step = firstPromptStep({ ...seen, harness, elapsedMs, maxMs, trustOk, blindMaxMs: FIRST_PROMPT_BOOT_MS });
    if (step === "give-up") { console.warn(`[terminal] 첫 지시를 넣지 못했다(${id}) — ${Math.round(elapsedMs / 1000)}초 동안 입력창이 안 떴다(로그인·오류 화면일 수 있다).`); return false; }
    const booting = elapsedMs < FIRST_PROMPT_BOOT_MS;
    if (!booting && !saidHolding) {
      saidHolding = true;
      console.warn(`[terminal] 첫 지시 대기 중(${id}) — ${Math.round(FIRST_PROMPT_BOOT_MS / 1000)}초 안에 입력창이 안 떴다. 첫 실행 안내·로그인이 끝나 입력창이 뜨면 넣는다(최대 ${Math.round(maxMs / 60_000)}분).`);
    }
    if (step === "dismiss-update" && escPressed < UPDATE_ESC_MAX) {
      //  ★ #4135 후속 — 이 창엔 **Escape** 다(실측). Enter 면 «1. Update now» 가 골라지고 npm 설치가 실패해
      //   codex 가 그 자리에서 끝난다. 상한을 두는 이유는 판이 바뀌어 안 닫힐 때 폴마다 쏘지 않기 위해서다.
      escPressed++;
      if (escPressed === 1) console.warn(`[terminal] codex 업데이트 창을 닫는다(${id}) — Escape(업데이트 안 함). 이미지 계약상 세션 안에서 업데이트하지 않는다.`);
      await dismissUpdatePrompt(id, runtime.trustKeys);
      await runtime.sleep(pollMs);
      continue;
    }
    if (step === "accept-trust" && !acceptedTrust) {
      //  ★ #3626 — **화면을 읽고** «Yes» 로 옮긴 뒤 Enter(acceptTrustDialog — 아웃박스와 같은 함수, #3949).
      //   기본 선택이 Yes 라는 전제는 틀렸다. 못 읽으면 **아무것도 안 누르고** 기다린다 — 잘못 누르면 하네스가 종료되고
      //   그 세션이 통째로 사라진다.
      if ((await acceptTrustDialog(id, seen.pane, runtime.trustKeys)) === "unreadable") {
        //  한 번만 말한다 — 이제 2시간을 기다리므로 폴마다 남기면 로그가 그 줄로 덮인다.
        if (!saidUnreadable) console.warn(`[terminal] 신뢰 대화상자의 선택지를 못 읽었다(${id}) — 대신 누르지 않는다(사람이 답할 수 있게 남긴다).`);
        saidUnreadable = true;
        await runtime.sleep(booting ? pollMs : HOLD_POLL_MS);
        continue;
      }
      acceptedTrust = true;
      await runtime.sleep(pollMs);
      continue;
    }
    if (step === "send") {
      const notice = codexNotice(harness, text);
      if (notice && !codexReady(seen.pane, seen.paneCmd)) {
        await runtime.sleep(booting ? pollMs : HOLD_POLL_MS);
        continue;
      }
      try { await runtime.send(id, text, notice ? { codexNotice: true } : pastesFor(harness) ? { paste: true } : undefined); }
      catch (e) {
        //  #6728 — 세션 확인에서 멈췄으면 **한 글자도 안 갔다**(SendKeysNotStarted). 다시 화면부터 보고 넣는다. 종전엔 여기서 지시를 버렸다.
        //   글자를 싣다 멈춘 실패는 그대로 던진다 — 다시 치면 두 번 간다.
        if (!(e instanceof SendKeysNotStarted) || sends.miss(e) !== null) throw e;
        if (!saidRetry) console.warn(`[terminal] 첫 지시를 아직 못 넣었다(${id}) — 세션 확인이 실패해 다시 넣는다: ${e.message.trim()}`);
        saidRetry = true;
        await runtime.sleep(booting ? pollMs : HOLD_POLL_MS);
        continue;
      }
      if (harness === "claude") await watchSubmit(id, text, runtime);
      if (notice) await checkCodexNotice(id, text, runtime);
      return true;
    }
    await runtime.sleep(booting ? pollMs : HOLD_POLL_MS);
  }
}

/** 첫 지시를 넣은 뒤 입력칸을 지켜보는 시간(#4818) — 아웃박스의 에코 창 하나와 같다. 응답을 막지 않는다(createSession 이 `void` 로 띄운다). */
export const FIRST_SUBMIT_WATCH_MS = 15_000;

/** 지금 이 화면에 치면 입력칸으로 들어가나(순수) — 꼬리 안내가 보이거나, 가로줄 사이 입력칸이 보인다(기본 권한 모드는 글이 있으면 안내를 감춘다). */
export function claudeInputReady(pane: string): boolean {
  if (firstPromptStep({ pane, harness: "claude", paneCmd: "", elapsedMs: 0, maxMs: 1, trustOk: false }) === "send") return true;
  const hold = inputHolds(pane, "");
  return hold === "empty" || hold === "other";
}

// #7101. 준비된 입력칸과 과거 대화 모두 ›로 시작할 수 있다. 번호 메뉴와 작업 중 표시는 제외한다.
function shellForeground(command: string): boolean {
  const name = command.trim().split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
  return SHELL_CMDS.has(name) || /^(cmd|powershell|pwsh)$/.test(name);
}

function codexReady(pane: string, command: string): boolean {
  return !shellForeground(command) && codexIo.screen?.(tailOf(pane)) === "ready" && codexComposerState(pane) === "empty";
}

// 윈도우 코덱스 0.180.0에서 Enter가 줄바꿈이 된 경우만 복구한다.
// 두 번 모두 현재 입력칸 전체와 끝의 빈 줄이 일치해야 한다. 본문을 다시 넣지는 않는다.
async function checkCodexNotice(id: string, text: string, runtime: FirstPromptRuntime): Promise<void> {
  const line = oneLineOf(text);
  for (let n = 0; n < 2; n++) {
    await runtime.sleep(SUBMIT_POLL_MS);
    const seen = await runtime.peek(id).catch(() => null);
    if (!seen || shellForeground(seen.paneCmd) || !codexNoticeLeft(seen.pane, line)) return;
  }
  await runtime.trustKeys.enter(id).catch(() => {});
}

function codexNoticeLeft(pane: string, line: string): boolean {
  const rows = pane.split("\n").map(row => row.trimEnd());
  let start = rows.length - 1;
  while (start >= 0 && !/^›(?: |$)/.test(rows[start])) start--;
  const rule = /^─{3,}$/;
  if (start < 1 || !rule.test(rows[start - 1]) || codexIo.screen?.(rows.slice(Math.max(0, start - 3))) !== "ready") return false;
  let rest = line;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    if (!row) return !rest && rule.test(rows[i + 1] ?? "");
    if (i !== start && !row.startsWith("  ")) return false;
    const part = row.slice(2);
    // 화면 끝에서 사라진 공백 한 칸만 허용한다. 문장 안의 공백을 지워서 비교하지 않는다.
    if (i !== start && rest.startsWith(" ") && !rest.startsWith(part)) rest = rest.slice(1);
    if (!part || !rest.startsWith(part)) return false;
    rest = rest.slice(part.length);
  }
  return false;
}

/** 입력창을 기다리며 들고 있는 지시 — 세션마다 한 줄(먼저 온 말이 먼저 들어간다). */
const holding = new Map<string, Promise<void>>();

/**
 * 첫 지시가 아닌 지시를 넣는다(노드 sendKeys · 게이트웨이 로컬 주입) — **입력창이 보일 때만 친다**(#6591).
 *  종전엔 화면을 안 보고 쳤다. 막 되살린 세션은 아직 뜨는 중이거나 확인 창(폴더 신뢰 · 이어 열기 방식 고르기 …)이 떠 있을 수 있는데,
 *  그 창은 글자를 버리고 뒤따른 Enter 로 **기본 선택지를 누른다**: 말은 흔적 없이 사라지고 사람이 안 고른 일이 벌어진다
 *  (실측 2026-12-20, Claude Code 2.1.353: 폴더 신뢰 창에서 글은 사라지고 Enter 가 «No, exit» 을 눌러 세션이 꺼졌다).
 *  · 보이면 종전대로 곧바로 치고 `sent`. 아니면 뒤에서 들고 있다가 보이면 넣고 `held`(부른 쪽을 막지 않는다 — RPC 상한이 짧다).
 *  · 창에는 대신 답하지 않는다 — 사람이 터미널에서 고르면 그 뒤에 들어간다.
 *  · Claude Code와 코덱스 자동 안내에 적용한다. 다른 입력과 설정 명령은 종전대로 보낸다.
 *  · 코덱스 자동 안내는 입력칸을 읽을 수 없으면 기다린다. Claude Code는 화면을 못 읽으면 종전대로 친다 — 세션이 없으면 그 실패가 부른 쪽에 그대로 간다.
 *    단 **시간 초과로 끊긴** 것이면 안 친다(#6728): 느린 컴퓨터일 뿐이고, 막 되살린 세션이면 입력창 전이라 친 글이 흔적 없이 사라진다. 들고 있는다.
 *  ⚠ 설정 명령은 줄을 서지 않는다 — 들고 있는 말보다 먼저 들어갈 수 있다(종전과 같다).
 *  ⚠ 들고 있는 말은 이 프로세스의 메모리에만 있다 — 그사이 노드 에이전트가 다시 뜨면 잃는다.
 */
export async function sendWhenInputReady(
  id: string, text: string, input: SessionInput,
  runtime: FirstPromptRuntime = { peek, sleep, now: Date.now, send: sendKeysToSession, trustKeys: TMUX_TRUST_KEYS },
): Promise<"sent" | "held"> {
  const notice = codexNotice(input, text);
  const paste = input === "claude";
  const ready = notice ? codexReady : claudeInputReady;
  const type = async (): Promise<void> => {
    await runtime.send(id, text, notice ? { codexNotice: true } : { paste });
    if (notice) void checkCodexNotice(id, text, runtime);
    else void guardAfterSend(id, text, paste, runtime);
  };
  if ((!notice && !paste) || startsWithKey(text)) { await type(); return "sent"; }
  const ahead = holding.get(id);
  if (!ahead) {
    const t0 = runtime.now();
    let slow = false;
    const seen = await runtime.peek(id).catch((e) => { slow = isTmuxCallCutOff(e); return null; });
    slow ||= runtime.now() - t0 > SLOW_PEEK_MS;
    //  보는 사이에 다른 말이 줄을 섰으면 그 뒤에 선다.
    if (!slow && !holding.has(id) && (seen ? ready(seen.pane, seen.paneCmd) : !notice)) {
      try { await type(); return "sent"; }
      catch (e) { if (!(e instanceof SendKeysNotStarted && isTmuxCallCutOff(e.cause))) throw e; }   // 한 글자도 안 갔고 느렸을 뿐이다 — 들고 있는다
    }
  }
  const mine = (holding.get(id) ?? Promise.resolve()).then(async () => {
    const sends = patience(runtime.now, FIRST_PROMPT_PEEK_GRACE_MS);
    while (await waitInputReady(id, runtime, ready)) {
      try { await type(); return; }
      catch (e) { if (!(e instanceof SendKeysNotStarted) || sends.miss(e) !== null) throw e; }   // 한 글자도 안 갔다 — 화면부터 다시 본다(#6728)
      await runtime.sleep(HOLD_POLL_MS);
    }
  }).catch((e) => { console.warn(`[terminal] 들고 있던 지시를 넣지 못했다(${id}): ${(e as Error)?.message ?? e}`); });
  holding.set(id, mine);
  void mine.then(() => { if (holding.get(id) === mine) holding.delete(id); });
  return "held";
}

/** 입력창이 **두 번 이어서** 보일 때까지 기다린다(한 번은 창이 뜨기 직전의 화면일 수 있다). 시한이 지나거나 세션이 사라지면 false. */
async function waitInputReady(id: string, runtime: FirstPromptRuntime, isReady: (pane: string, command: string) => boolean): Promise<boolean> {
  const t0 = runtime.now();
  let ready = 0;
  const peeks = patience(runtime.now, FIRST_PROMPT_PEEK_GRACE_MS);
  for (;;) {
    const now = runtime.now();
    let lost = false;
    const seen = await runtime.peek(id).then((s) => { peeks.ok(); return s; }, (e) => { lost = peeks.miss(e) !== null; return null; });
    if (lost) { console.warn(`[terminal] 들고 있던 지시를 버린다(${id}) — 세션 화면을 읽을 수 없다.`); return false; }
    ready = seen && isReady(seen.pane, seen.paneCmd) ? ready + 1 : 0;
    if (ready >= 2) return true;
    if (now - t0 > FIRST_PROMPT_HOLD_MS) { console.warn(`[terminal] 들고 있던 지시를 버린다(${id}) — ${Math.round(FIRST_PROMPT_HOLD_MS / 60_000)}분 동안 입력창이 안 떴다.`); return false; }
    await runtime.sleep(ready || now - t0 < FIRST_PROMPT_BOOT_MS ? 400 : HOLD_POLL_MS);
  }
}

/**
 * 첫 지시가 아닌 지시도 넣은 뒤 지킨다(#4852) — 노드의 sendKeys(멤버 PC 세션에 대화창이 보낸 말 · 크론 주입)와 게이트웨이 로컬 주입은
 *  종전엔 치고 끝이었다. 보이지 않는 글자·제어 글자가 섞인 지시는 Claude Code 가 첫 Enter 를 «검토 후 Enter» 로 멈추는데(실측), 그 길엔
 *  지킴이가 없어 사람이 Enter 를 눌러야 했다. 같은 지킴이(watchSubmit)를 뒤에서 돌린다.
 *  · 붙여넣은 글(`pasted` — Claude Code 세션)만 지킨다 — 다른 하네스의 입력칸 문법은 모른다. 키로 시작하는 글(설정 명령)은 뺀다: 붙여넣지 않고
 *    쳤고(send-keys LEADING_KEY), 그 뒤의 확인창은 따로 본다(#4772).
 *  · 부른 쪽을 막지 않는다 — 돌려준 약속은 기다리지 않아도 된다(시험만 기다린다 · 지키지 않으면 null). 지킴이가 던져도 보낸 것은 되돌리지 않고 한 줄 남긴다.
 */
export function guardAfterSend(
  id: string, text: string, pasted: boolean,
  runtime: Pick<FirstPromptRuntime, "peek" | "sleep" | "now" | "trustKeys"> = { peek, sleep, now: Date.now, trustKeys: TMUX_TRUST_KEYS },
): Promise<void> | null {
  if (!pasted || startsWithKey(text)) return null;
  return watchSubmit(id, text, runtime).catch((e) => {
    console.warn(`[terminal] 넣은 지시를 지키다 멈췄다(${id}) — 보낸 것은 그대로다: ${(e as Error)?.message ?? e}`);
  });
}

/**
 * 넣은 뒤 FIRST_SUBMIT_WATCH_MS 동안 입력칸을 본다(#4818 — submit-check 머리말): 우리 글이 그대로 남아 있으면 Enter 를 더 누른다.
 *  아웃박스와 달리 에코 확인이 없어 «창 끝 Enter» 는 없다 — 화면이 우리 글을 보여 줄 때만 누른다.
 *  ⚠ 일찍 끝내지 않는다: 바쁜 Claude Code 는 글을 읽기 전까지 빈 입력칸을 그대로 보여 준다(«비었다» 가 «제출됐다» 가 아닌 구간).
 *  누르기 직전에 한 번 더 본다(confirmBeforePress — #4852): 본 때와 누를 때 사이(한 박자)에 사람이 제 글을 치기 시작했으면 그 글을 제출하지 않는다.
 *   걸음이 둘이 되지만 이 자리는 RPC 상한을 세지 않는다(아웃박스 지킴이는 한 박자 한 걸음 그대로).
 */
async function watchSubmit(id: string, text: string, runtime: Pick<FirstPromptRuntime, "peek" | "sleep" | "now" | "trustKeys">): Promise<void> {
  const guard = submitGuard({
    peek: async () => { try { return { ok: true, pane: (await runtime.peek(id)).pane }; } catch { return { ok: false }; } },
    enter: () => runtime.trustKeys.enter(id),
    now: runtime.now,
  }, oneLineOf(text), { confirmBeforePress: true });
  const until = runtime.now() + FIRST_SUBMIT_WATCH_MS;
  while (runtime.now() < until) {
    await runtime.sleep(SUBMIT_POLL_MS);
    await guard.tick();
  }
  if (guard.presses()) console.warn(`[terminal] 지시가 입력칸에 남아 Enter 를 ${guard.presses()}번 더 눌렀다(${id}) — 제출 확인 #4818`);
}
