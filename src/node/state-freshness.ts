// 노드 상태 보고의 **신선도 계약** — 순수 술어 셋 (#2600 T2 d6).
//
// ── 왜 있나 (2026-09-09 매니지드 실측) ──────────────────────────────────────
// 게이트웨이의 목록 소유 판정(`self-node.sessionHostVerdict`)은 «12초 안에 관측된 스냅샷»을 요구한다
//  (`registry.STATE_STALE_MS`, 그 주석이 «상태 push 3초 기준» 이라고 적어 둔 그 신선도다). 그런데 에이전트는
//  3초마다 tmux 를 보고도 **결과가 지난번과 같으면 아무것도 보내지 않았다.** 그래서 한가한 테넌트에서는
//  재연결 직후 12초 창에서만 소유가 참이고 그 뒤엔 영영 `stale` 이었다 —
//  카나리아 `sangmin-yoon-fb29` 실측: 게이트웨이가 살아 있고 호스트도 붙어 있는데 정본 `reported_at` 이
//  09:44:49 에 **133초째** 멈춰 있었다(무변경이라도 60초마다 쓰는 `STATE_WRITE_MIN_MS` 규칙이 있으므로,
//  상태 메시지 자체가 안 온 것이다). 같은 시각 판정 인구조사는 `stale` 5 · `ok` 0 이었다.
//
// ── 고친 방향: 침묵이 아니라 **신호** ───────────────────────────────────────
// «봤는데 그대로다» 는 관측이다 — 다시 실어 보낼 내용이 없을 뿐이다. 그래서 그 경우엔 내용 없는 박동(beat)을
//  보내 스냅샷의 나이만 되돌린다. 반대로 «못 봤다»(`listSessionsRaw` 실패)는 관측이 아니므로 **아무것도 보내지
//  않는다** — 스냅샷이 늙어 게이트웨이가 소유를 되찾는다(fail-closed). 이 레포의 «못 봤다 ≠ 없다» 교리
//  (#835·#1251·#2154·#2544)가 여기서는 «못 봤다 ≠ 신선하다» 로 선다.
import type { NodeOp } from "./protocol.js";

/** 이번 주기에 무엇을 보낼까 — 내용을 실은 `state` 인가, 나이만 되돌리는 `beat` 인가. */
export type PushKind = "state" | "beat";

/**
 * 관측에 성공한 주기에 보낼 것(순수).
 *
 * ⚠ **관측에 실패한 주기는 여기 오지 않는다.** 호출부(`agent.pushState`)의 catch 가 그 경우를 삼키고
 *  아무것도 보내지 않는다 — 그게 fail-closed 의 자리다. 이 함수에 «안 보낸다» 라는 답이 없는 것은 그래서다.
 */
export function statePushKind(o: { force: boolean; changed: boolean; tracked: number }): PushKind {
  if (o.force || o.changed) return "state";
  //  위탁 태스크를 보는 중이면 같은 주기에 taskdone 을 얹어야 하므로 내용을 실어 보낸다(종전 계약).
  if (o.tracked > 0) return "state";
  return "beat";
}

/** 앞 판이 이만큼 안 끝나면 멈춘 것으로 보고 새 판을 띄운다 — 답 없는 한 판이 보고를 영영 막지 않게(정상 판은 길어야 tmux 상한 몇 번이다). */
export const PUSH_STUCK_MS = 60_000;

/**
 * 상태 보고를 **한 번에 한 판만** 돌린다 (#6728).
 *
 * 종전엔 3초마다 앞 판이 끝났든 말든 새 목록 조회를 띄웠다. 조회가 3초를 넘는 컴퓨터에서는 조회가 겹쳐 쌓이고, 겹친 만큼 서로를 더
 *  늦춘다 — 실측 2026-12-22(윈도우 노드): 80초에 목록 조회 156번 · 같은 시각에 8개가 떠 있었고, 한 시간에 831번이 5초 상한에 끊겼다.
 *  그 여파로 같은 mux 를 쓰는 첫 지시 전달까지 끊겨 사람의 지시가 사라졌다.
 * · 도는 중에 온 주기 판은 건너뛴다(다음 주기가 곧 온다).
 * · 도는 중에 온 강제 판(RPC 뒤)은 버리지 않는다 — 앞 판은 그 변경 전을 봤을 수 있으므로 끝난 뒤 **한 번** 더 돈다(여럿이면 하나로 모은다).
 */
export function singleFlightPush(run: (force: boolean) => Promise<void>, now: () => number = Date.now): (force?: boolean) => Promise<void> {
  let flight: { at: number; done: Promise<void>; again: Promise<void> | null } | null = null;
  const start = (force: boolean): Promise<void> => {
    const mine: NonNullable<typeof flight> = { at: now(), done: Promise.resolve(), again: null };
    flight = mine;
    mine.done = run(force).finally(() => { if (flight === mine) flight = null; });
    return mine.done;
  };
  const push = (force = false): Promise<void> => {
    const cur = flight;
    if (!cur || now() - cur.at > PUSH_STUCK_MS) return start(force);
    if (!force) return cur.done;
    return cur.again ??= cur.done.catch(() => { /* 앞 판의 실패는 앞 판이 말한다 */ }).then(() => push(true));
  };
  return push;
}

/**
 * 박동을 받은 게이트웨이가 그 노드의 스냅샷 나이를 되돌려도 되나(순수).
 *
 * ⚠ 스냅샷이 **아직 없으면 안 된다.** 박동은 «지난번에 보낸 그 목록이 지금도 그대로» 라는 뜻인데,
 *  보낸 적이 없으면 가리킬 목록이 없다. 그때 나이를 0으로 만들면 «본 적 없는 것»이 신선해지고,
 *  판정이 빈 스냅샷으로 소유를 넘긴다 — `agent.pushState` 의 strict 규율이 막으려던 바로 그 사고다.
 */
export function beatRefreshes(prev: { ts: number } | null | undefined): boolean {
  return !!prev;
}

/**
 * 성공한 RPC 뒤에 상태를 **곧바로 전량** 보낼까(순수) — 아웃박스 걸음과 AI 계정 폴링은 제외한다 (#2600 T2 d6 · #3773).
 *
 * 에이전트는 성공한 RPC 마다 강제 push 를 한다(`agent` 의 응답 처리 → `statePushKind({ force: true })` = `state`). 만들기·죽이기
 *  같은 변경이 다음 3초 주기를 기다리지 않고 올라가는 자리이고, 그 한 번이 strict 세션 목록 + 자원 표본이다(`agent.pushState`).
 *  사람이 누른 만큼만 오는 op 에는 싸다.
 * 아웃박스 걸음은 사람 단위가 아니라 **폴 단위**로 온다 — 준비 판정은 500ms 마다 화면을 본다(`session-outbox` 의 waitReady).
 *  그 보기마다 강제 push 가 따라붙으면 걸음 하나가 목록 관측 한 판을 끌고 온다. 걸음은 세션을 만들거나 없애지 않으므로
 *  (보고·누르고·칠 뿐) 치기로 바뀌는 상태는 3초 주기 push 가 싣는다.
 * exec(#6704)도 대부분 묻고 옮겨 적는 걸음이다. 세션을 띄우고 끝낸 때만 에이전트가 따로 올린다(agent.ts).
 * pcAi 도 폴링하며 완료 때 자체적으로 AI 상태를 보고한다. 모르는 op 를 포함해 나머지는 **종전대로 보낸다** — 안 보내는 쪽으로 틀리면 변경이 늦게 보인다.
 */
const NO_FORCED_PUSH: ReadonlySet<string> = new Set<string>(["outboxStep", "pcAi", "pcAiMember", "resources", "exec"] satisfies NodeOp[]);

export function pushesStateAfter(op: string): boolean {
  return !NO_FORCED_PUSH.has(op);
}
