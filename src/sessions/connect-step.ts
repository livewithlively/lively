// connect-step.ts — 가져오기 창이 맡긴 «연결 한 칸» 의 끝을 도우미가 알리고, 창 · 턴 끝 훅이 그것을 읽는다(상민 2026-12-17).
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────────────────────────────
//  가져오기 창(apps/builtin/connect/ui/app.ts)은 고른 앱을 **한 칸씩** 연결 도우미 세션에 맡긴다. 다음 칸으로 넘어가는 때는 둘뿐이었다 —
//  서버 상태가 «연결됨» 이 되거나, 사람이 차례의 [건너뛰기] 를 누를 때. 그런데 도우미가 그 앱을 끝내는 길은 하나 더 있다:
//  사람이 «여기서 멈출게요» 를 골랐거나 · [못 해요] 를 눌렀거나 · 막혀서 더 못 할 때. 그때 도우미는 말로만 «멈췄어요» 하고 턴을 끝냈고,
//  창은 그 칸을 «확인이 필요해요» 로 둔 채 멈췄다 — 뒤에 MySQL · Cloud SQL · RDS 가 남아 있었는데(2026-12-17 상민 실측: PostgreSQL 칸).
//  또 도우미가 사람에게 물을 것을 대화 글로만 쓰고 턴을 끝내면(«접속 정보 네 가지를 알려 주세요»), 사람에게는 답할 칸이 없었다 —
//  사람은 가져오기 창만 보고 대화는 숨겨져 있다(같은 날 MySQL 칸).
//
// ── 무엇을 하나 ──────────────────────────────────────────────────────────────────────────────────
//  · 창이 칸을 맡길 때(me_connect_open { step }) — 그 세션에 «지금 칸» 을 적는다(이름 · 남은 칸 이름 · 시각).
//  · 도우미가 칸을 끝낼 때(session_connect_step { outcome }) — «끝» 을 적는다. 창이 읽어 건너뜀이면 다음 칸을 곧바로 맡긴다.
//  · 턴 끝 훅(org_hook connect-turn-guard)이 «이 턴을 이대로 끝내도 되나» 를 묻는다 — 지금 칸이 있는데 끝도 · 열린 물음(요청 카드)도 ·
//    로그인 넘김 대기도 없으면 «붙든다»(hold). 그 판정이 connectTurnVerdict 다(순수).
//
// ── 한계 ─────────────────────────────────────────────────────────────────────────────────────────
//  · 프로세스 메모리다(«방금 맡김» 기억 · 넘김 대기 표시와 같다 — connect-helper-close.ts · handoff-wait.ts). 게이트웨이가 다시 뜨면
//    기억이 없다 — 그때는 종전과 같다(창은 [건너뛰기] 를 기다리고, 훅은 붙들지 않는다). 모르면 붙들지 않는 쪽으로 틀린다.
//  잎 모듈이다(가져오는 것 없음) — 능력 층(connect-run.ts)이 쓴다.

/** 칸 이름 · 남은 칸 이름의 상한 — 화면이 보내는 값이라 길이를 자른다. */
export const STEP_LABEL_MAX = 60;
/** 남은 칸 이름을 몇 개까지 적나. */
export const STEP_LEFT_MAX = 20;
/** 끝의 까닭 한 줄 상한. */
export const STEP_WHY_MAX = 300;
/** 이만큼 지난 칸 · 끝은 잊는다 — 하루 안에 끝나는 연결이다. 영영 쌓이지 않게. */
export const STEP_MEMO_MS = 6 * 60 * 60_000;

export type StepOutcome = "done" | "skipped";
export interface StepNow { label: string; left: string[]; at: number }
export interface StepEnd { outcome: StepOutcome; why: string; label: string | null; at: number }

interface Entry { step: StepNow | null; ended: StepEnd | null; touched: number }
/** 열쇠 = 워크스페이스 | 사람 | 세션 — 남의 세션의 칸은 읽지도 쓰지도 못한다(문이 부른 사람으로 열쇠를 만든다). */
const memo = new Map<string, Entry>();
export const stepKey = (tenant: string, member: string, sessionId: string): string => `${tenant}|${member}|${sessionId}`;

function prune(nowMs: number): void {
  for (const [k, e] of memo) if (nowMs - e.touched >= STEP_MEMO_MS) memo.delete(k);
}

/** (순수) 화면이 보낸 칸을 다듬는다 — 이름이 없으면 null(칸으로 치지 않는다). 남은 칸은 문자열만 · 빈 값 빼고 · 상한까지. */
export function cleanStep(raw: unknown): { label: string; left: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { label?: unknown; left?: unknown };
  const clip = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, STEP_LABEL_MAX) : "");
  const label = clip(r.label);
  if (!label) return null;
  const left = (Array.isArray(r.left) ? r.left : []).map(clip).filter(Boolean).slice(0, STEP_LEFT_MAX);
  return { label, left };
}

/** 창이 그 세션에 칸을 맡겼다 — 지금 칸을 새로 적는다(앞 칸의 끝은 그대로 두지만, 이 칸보다 이르니 이 칸의 끝으로 읽히지 않는다). */
export function noteStepSent(key: string, step: { label: string; left: string[] }, nowMs: number = Date.now()): void {
  prune(nowMs);
  const e = memo.get(key) ?? { step: null, ended: null, touched: nowMs };
  e.step = { label: step.label, left: [...step.left], at: nowMs };
  e.touched = nowMs;
  memo.set(key, e);
}

/** 도우미가 칸을 끝냈다 — 끝을 적는다. 지금 칸이 있으면 그 이름을 함께 적는다(창이 «어느 칸의 끝» 인지 보인다). */
export function noteStepEnded(key: string, end: { outcome: StepOutcome; why?: string | null }, nowMs: number = Date.now()): StepEnd {
  prune(nowMs);
  const e = memo.get(key) ?? { step: null, ended: null, touched: nowMs };
  const why = String(end.why ?? "").replace(/\s+/g, " ").trim().slice(0, STEP_WHY_MAX);
  e.ended = { outcome: end.outcome, why, label: e.step?.label ?? null, at: nowMs };
  e.touched = nowMs;
  memo.set(key, e);
  return e.ended;
}

/** 그 세션의 지금 칸과 **그 칸의** 끝 — 끝이 지금 칸보다 이르면(앞 칸의 끝) 없는 것으로 준다. 칸이 없으면 끝도 없다(어느 칸의 끝인지 모른다). */
export function stepStateOf(key: string, nowMs: number = Date.now()): { step: StepNow | null; ended: StepEnd | null } {
  prune(nowMs);
  const e = memo.get(key);
  if (!e || !e.step) return { step: null, ended: null };
  const ended = e.ended && e.ended.at >= e.step.at ? e.ended : null;
  return { step: { ...e.step, left: [...e.step.left] }, ended: ended ? { ...ended } : null };
}

/**
 * 그 세션의 칸을 걷는다 — 가져오기가 아닌 다음 지시가 들어갔다(처음 설정의 정리 지시 2턴 — org/liv/second-turn-sweep.ts).
 *  걷지 않으면 창이 «연결됨» 으로 스스로 넘긴(도우미가 끝을 알리지 않은) 마지막 칸이 열린 채 남아, 정리 지시를 하는 턴의 끝을 그 칸으로 붙든다.
 */
export function dropStep(key: string): void { memo.delete(key); }

/** 시험용 — 기억을 비운다. */
export function resetConnectSteps(): void { memo.clear(); }

/**
 * (순수) 알린 앱 이름이 지금 칸과 같은 앱인가 — 띄어쓰기 · 문장부호 · 대소문자만 걷고 **똑같아야** 같다.
 *  한쪽이 다른 쪽을 품는 것으로 같다고 치지 않는다(격리 리뷰 2026-12-17): 창의 칸 닫기(closeStep)는 다음 칸을 맡기는 말보다 늦게 닿을 수 있어,
 *  «PostgreSQL» 의 끝이 «Cloud SQL for PostgreSQL» 같은 다음 칸에 붙으면 창이 그 칸까지 건너뛴다. 도우미가 이름을 줄여 주면 409 와 정확한 이름을 받는다.
 *  이름이 비었으면(다 걷혔다) 같지 않다.
 */
export function sameStepApp(said: string, label: string): boolean {
  const n = (s: string): string => s.toLowerCase().normalize("NFKC").replace(/[\s·・.,:;!?'"«»()\[\]{}\-_/]+/g, "");
  const a = n(said), b = n(label);
  return !!a && a === b;
}

export type TurnKeepWhy = "no-step" | "ended" | "ask-open" | "handoff";
export type TurnVerdict = { hold: false; why: TurnKeepWhy } | { hold: true; why: "open-step" };

/**
 * (순수) 도우미가 이 턴을 이대로 끝내도 되나 — 위에서부터 먼저 걸리는 것이 답이다. 사양 엣지 표는 connect-step.test.ts T1~.
 *  · 창이 맡긴 칸이 없다(가져오기가 아니다 · 차례 없는 연결 · 기억을 잃었다) → 둔다.
 *  · 이 칸을 끝냈다고 알렸다(끝냄 · 건너뜀) → 둔다 — 창이 다음 칸으로 간다.
 *  · 사람에게 요청 카드(고르기 · 비밀 값 · 파일)를 걸어 두었다 → 둔다 — 창이 그 카드를 띄우고, 답이 이 세션에 들어온다.
 *  · 로그인 넘김을 기다린다 → 둔다 — 창이 [완료] · [못 해요] 를 띄운다.
 *  · 그 밖 → 붙든다 — 지금 끝내면 창은 «확인이 필요해요» 만 띄우고 남은 칸으로 넘어가지 못한다.
 */
export function connectTurnVerdict(f: { step: StepNow | null; ended: StepEnd | null; openAsks: number; handoffWait: boolean }): TurnVerdict {
  if (!f.step) return { hold: false, why: "no-step" };
  if (f.ended && f.ended.at >= f.step.at) return { hold: false, why: "ended" };
  if (f.openAsks > 0) return { hold: false, why: "ask-open" };
  if (f.handoffWait) return { hold: false, why: "handoff" };
  return { hold: true, why: "open-step" };
}

/** 붙들 때 도우미에게 돌려주는 말 — 무엇이 문제고(사람은 대화를 안 본다 · 남은 칸이 멈춘다) 무엇을 할지(셋 중 하나). */
export function connectHoldReason(step: Pick<StepNow, "label" | "left">): string {
  const left = step.left.length ? `남은 앱(${step.left.join(" · ")})으로 넘어가지 못한 채 멈춥니다` : "이 칸에서 멈춘 채 남습니다";
  return [
    `[라이블리 — 가져오기 연결 도우미] 이대로 턴을 끝내면 안 됩니다. 사람은 이 대화를 보지 않고 가져오기 창만 봅니다 — 지금 끝내면 창에는 «${step.label} — 확인이 필요해요» 만 뜨고 답할 칸이 없으며, ${left}.`,
    "턴을 끝내기 전에 셋 중 하나를 하세요.",
    "1. 사람이 고르거나 알려 줄 것이 있으면 대화 글로 묻지 말고 요청 카드로 거세요 — 고르기는 session_ask_choice(선택지 2~4개 · 목록에 없을 수 있으면 allow_other:true. 접속 주소 같은 짧은 글도 이 «직접 적기» 칸으로 받습니다), 비밀번호 · 토큰은 session_ask_secret, 파일은 session_ask_upload. 카드는 가져오기 창 브라우저 바로 아래에 뜨고, 사람이 답하면 그 답이 이 대화에 들어옵니다.",
    `2. ${step.label} 연결을 마쳤으면 session_connect_step { app:"${step.label}", outcome:"done" } 을 부르세요.`,
    `3. 사람이 멈추기 · 건너뛰기를 골랐거나, 막혀서 ${step.label} 을(를) 더 진행할 수 없으면 session_connect_step { app:"${step.label}", outcome:"skipped", why:"<한 줄>" } 을 부르세요 — 창이 이 앱을 «건너뜀» 으로 두고 남은 다음 앱을 곧바로 맡깁니다.`,
    "그 뒤 사람에게 한 줄로 알리고 턴을 끝내세요. (session_connect_step · session_ask_* 는 lively 도구입니다 — 목록에 안 보이면 도구 검색으로 불러오세요.)",
  ].join("\n");
}
