// 실행이 쓰는 컴퓨터(#6666 · 상민 2026-12-22 «등록 에이전트도 대화 세션과 똑같이, 그 에이전트의 권한과 신원 안에서 셸 · 파일 · 코드 · 웹 · 브라우저를 쓴다»). 순수하다.
//  여기서 정하는 것은 «켤지 · 어느 홈에서 돌지 · 어떤 모델로 어디에서 돌지» 뿐이다. 무엇을 읽고 바꿀 수 있는지는 도구 상한과 부를 때의 검사가 정한다 — 셸로 라이블리를 불러도 같은 토큰이라 같은 검사를 지난다.
//  셸은 게이트웨이의 도구 검사를 거치지 않고 바깥과 통신한다. 그래서 켜는 자리를 부탁한 쪽으로 가른다:
//   · 구성원이 부탁한 일 · 그 에이전트 자신의 정해 둔 업무(책임자나 관리자가 확정한 설정이다)만 켠다.
//   · 가입하지 않은 사람 · 누가 보냈는지 모르는 신호 · 다른 조직 사람이 보는 자리에서는 켜지 않는다 — 바깥의 글이 셸을 시키고, 답도 바깥에서 본다.
import { PLAIN_SETUP, type Audience, type Requester, type RunSetup } from "../../agent-runtime/contract.js";

/** 정기 업무 · 신호로 도는 일의 맡긴 쪽 — 그 에이전트 자신이다(부르는 쪽은 서버의 정기 작업 · 다리다. agent-runtime/contract.WorkRequest). */
export const selfKey = (agentKey: string): string => `agent:${agentKey}`;
/** 그 에이전트가 제 설정에 정해 둔 업무로 도나. */
export const isOwnWork = (r: Pick<Requester, "actor" | "trigger">, agentKey: string): boolean =>
  (r.trigger === "schedule" || r.trigger === "event") && r.actor.system === "lively" && r.actor.kind === "automation" && r.actor.externalId === selfKey(agentKey);

/** 답할 자리가 없는 일(정기 업무 · 깨우기)인가 — 결과는 라이블리의 실행 기록에만 남는다(agent-runtime/work). */
const unplaced = (a: Audience): boolean => a.placeKey.startsWith("lively:work:");

/** 에이전트 설정의 실행 칸(agent.run_setup) — 정하지 않은 칸은 null 이고, 그때는 계정과 워크스페이스의 기본값이다. */
export interface RunChoice { model: string | null; effort: string | null; node: string | null }
const word = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v.trim()) ? v.trim() : null);
/** 저장된 값을 읽는다 — 꼴이 아닌 것은 정하지 않은 것으로 본다. */
export function runChoiceOf(raw: unknown): RunChoice {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return { model: word(o.model, /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,79}$/), effort: word(o.effort, /^[a-z]{1,20}$/), node: word(o.node, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/) };
}

export interface SetupInput {
  agentKey: string;
  requester: Requester;
  audience: Audience;
  /** 구성원으로 확인된 부탁인가 — 지금도 활성인 사람인지까지 부르는 쪽이 본다. */
  byMember: boolean;
  /** 어느 신원으로 도나. */
  identity: "member" | "agent";
  /** 이 실행이 한 사람만 볼 자료를 읽었거나 읽을 허용을 가졌나. */
  holdsPrivate: boolean;
  choice: RunChoice;
}
export function setupOf(i: SetupInput): RunSetup {
  const builtin = !i.audience.hasExternal && (i.byMember || isOwnWork(i.requester, i.agentKey));
  //  에이전트의 홈은 그 에이전트의 다음 실행이 셸로 읽는다(파일 · 대화 기록). 그래서 모두가 보는 채널의 일과 그 에이전트의 업무만 제 홈에서 돌고,
  //   1:1 · 그룹 대화 · 비공개 채널 · 한 사람만 볼 자료를 가진 실행은 그 대화만의 홈에서 돈다 — 거기서 만든 파일을 다른 자리의 사람이 꺼내 보지 못하게. 같은 대화의 다음 말은 이어서 쓴다.
  const open = i.audience.scope === "channel" || unplaced(i.audience);
  const home = !builtin ? "fresh" : i.identity === "agent" && open && !i.holdsPrivate ? "own" : "conversation";
  return { ...PLAIN_SETUP, builtin, home, ...i.choice };
}
