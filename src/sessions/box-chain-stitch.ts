// 노드 세션 얇은 판의 «옛 대화 이어 붙이기» 와 그 결과의 «앞이 잘렸나»(#6308).
//
//  #2233 — 얇은 판은 이 박스가 돌린 대화 전부다. 박스가 /clear · resume · 포크로 대화를 갈아타면 그 전 질문이 통째로 안 보였다.
//   사슬은 기록(org_session_conv)에서만 온다 — 노드에는 폴더가 없으니 추측할 여지가 없다. 열람 게이트는 대화마다 다시 건다.
//  #6308 — 그런데 이어 붙이기는 옛 대화를 **빼기도**(다른 박스도 가진 대화 · 열람 게이트 · 개수 상한) **앞을 잘라 담기도**(대화마다 상한) 한다.
//   응답의 from 은 지금 대화 창의 시작이라 그걸 모르고, 화면은 «처음부터 다 있다» 고 믿어 콘솔의 «처음 시킨 것» 에 남은 기록의 첫 말을 보였다
//   (실측 2026-12-15: 77.7MB 옛 대화가 빠지고 «처음 시킨 것» 이 옮긴 뒤 첫 말 «안녕»). 그래서 붙이면서 «앞까지 다 담은 대화» 를 세고,
//   이 박스가 기록한 가장 오래된 대화를 앞까지 담았나로 «앞이 잘렸나» 를 정한다(conv-chain trailHeadCut).
//  DB · 로그 읽기는 부르는 쪽(session-log-routes)이 넘긴다 — 판정을 실제 저장소 없이 시험할 수 있게(box-chain-stitch.test.ts).
import { trailHeadCut } from "../terminal/harness-io/conv-chain.js";

/** 옛 대화를 몇 개까지 붙이나 — 더 오래된 것은 버린다(그러면 앞이 잘린 것이다). */
export const STITCH_MAX_OLDER = 11;

export interface StitchDeps {
  /** 다른 박스가 자기 것으로 갖고 있는 대화 — 붙이지 않는다(#2233 마지막 안전핀). */
  taken: ReadonlySet<string>;
  /** 이 사람이 이 대화를 볼 수 있나 — 기록의 주인이 있고 열람 게이트를 통과한다. */
  viewable: (conv: string) => Promise<boolean>;
  /** 그 대화의 얇은 판. from = 읽기 시작한 자리(0 이면 앞까지 다 담았다). */
  readThin: (conv: string) => Promise<{ text: string; from: number }>;
  /** 그 대화에 기록이 한 바이트라도 있나. 기록이 없는 대화(첫 말 전에 갈아탄 빈 대화 · 아직 안 올라온 대화)는 «처음» 이 아니다 —
   *  그걸 가장 오래된 대화로 치면 앞을 다 담은 판도 늘 «잘렸다» 가 되어 콘솔이 발자취의 맞는 첫 말을 버린다(격리 리뷰). 모르면(조회 오류) 있다고 본다. */
  hasLog: (conv: string) => Promise<boolean>;
}

export interface Stitched {
  /** 지금 대화 앞에 붙일 옛 대화들의 얇은 판(오래된 → 최신). */
  heads: string;
  /** 이어 붙인 결과의 앞이 잘렸나 — 화면의 «처음 시킨 것» 이 발자취의 첫 말을 믿지 않게. */
  headCut: boolean;
  /** 이 박스가 기록한 옛 대화 중 기록이 있는 가장 오래된 것(없으면 null) — 앞이 잘렸을 때 «처음» 의 제목을 이 대화에서 찾는다. */
  headConv: string | null;
}

/**
 * known = 이 박스가 기록한 옛 대화(first_seen 오래된 순 · **지금 대화는 뺀다**). curFrom = 지금 대화 창의 시작.
 *  붙이는 규칙은 종전 그대로다(최근 STITCH_MAX_OLDER 개 · 다른 박스 것 빼기 · 볼 수 없는 것 빼기 · 못 읽거나 빈 것 빼기).
 */
export async function stitchBoxChain(known: readonly string[], curFrom: number, deps: StitchDeps, maxOlder = STITCH_MAX_OLDER): Promise<Stitched> {
  const list = known.filter((c) => !!c);
  const use = list.slice(-maxOlder);
  const parts: string[] = [];
  const whole = new Set<string>();
  for (const conv of use) {
    if (deps.taken.has(conv)) continue;
    if (!(await deps.viewable(conv).catch(() => false))) continue;
    const part = await deps.readThin(conv).catch(() => null);
    if (!part || !part.text) continue;
    parts.push(part.text);
    if (part.from === 0) whole.add(conv);
  }
  //  «처음» 은 기록이 있는 가장 오래된 옛 대화다(빈 대화는 건너뛴다 — StitchDeps.hasLog). 붙인 대화는 기록이 있다는 게 이미 드러났다.
  //   개수 상한으로 버린 옛 대화는 늘 앞쪽이라 그게 «처음» 이면 whole 에 없다 — 버린 수를 따로 셀 필요가 없다(아래 판정이 잘림으로 본다).
  let headConv: string | null = null;
  for (const conv of list) {
    if (whole.has(conv) || await deps.hasLog(conv).catch(() => true)) { headConv = conv; break; }
  }
  return { heads: parts.join(""), headCut: trailHeadCut({ oldest: headConv, whole, curFrom }), headConv };
}
