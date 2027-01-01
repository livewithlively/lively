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
/**
 * 이 실행의 답을 볼 사람 — 볼 사람을 정해 둔 질문과 그 답은 이 사람이 볼 수 있는 것만 싣는다.
 *  null = 제 업무이고 결과가 실행 기록에만 남는다(책임자가 본다). "" = 여럿이 보거나 누가 볼지 모르는 자리다.
 */
export function answerReader(r: Pick<Requester, "actor" | "trigger">, audience: Audience, agentKey: string): string | null {
  if (audience.scope === "person") return audience.memberId ?? "";
  if (!unplaced(audience)) return "";
  if (isOwnWork(r, agentKey)) return null;
  const { kind, standing, assurance, memberId } = r.actor;
  return r.trigger === "manual" && kind === "person" && standing === "member" && assurance === "proven" ? memberId ?? "" : "";
}

/** 에이전트 설정의 실행 칸(agent.run_setup) — 정하지 않은 칸은 null 이고, 그때는 계정과 워크스페이스의 기본값이다. */
export interface RunChoice { model: string | null; effort: string | null; node: string | null }
/** 하네스가 받는 생각 깊이(agent-jobs/runner EFFORT_LEVELS 와 같다 — 시험이 견준다). */
export const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];
const MODEL = /^[A-Za-z0-9][A-Za-z0-9.\-[\]]{1,63}$/, NODE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const word = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v.trim()) ? v.trim() : null);
/** 저장된 값을 읽는다 — 꼴이 아닌 것은 정하지 않은 것으로 본다. */
export function runChoiceOf(raw: unknown): RunChoice {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return { model: word(o.model, MODEL), effort: word(o.effort, /^[a-z]{1,20}$/), node: word(o.node, NODE) };
}
/** 고를 수 있는 컴퓨터인가 — 워크스페이스가 함께 쓰는 것이거나 그 에이전트의 책임자가 주인인 것. 남의 컴퓨터에서 셸을 돌리게 하지 않는다. 실행기도 띄울 때 같은 자로 다시 본다. */
export interface NodeLite { id: string; name: string; owner_member: string; shared: boolean; enabled: boolean; session_host?: boolean }
export const nodeUsable = (n: NodeLite, sponsor: string): boolean => n.enabled && n.session_host !== true && (n.shared || n.owner_member === sponsor);
/**
 * 설정을 고친다 — 준 칸만 바꾸고 빈 글은 «기본값으로» 다. 틀린 값은 까닭과 함께 돌려준다(말없이 버리지 않는다).
 *  책임자가 바뀌면 전에 고른 컴퓨터가 남의 것이 될 수 있어 함께 본다.
 */
export function nextChoice(now: RunChoice, i: { model?: unknown; effort?: unknown; node?: unknown }, o: { sponsor: string; nodes: readonly NodeLite[] }): { choice: RunChoice; errors: string[] } {
  const errors: string[] = [], choice = { ...now };
  const put = (k: keyof RunChoice, ok: (v: string) => boolean, why: string): void => {
    if (i[k] === undefined) return;
    const v = i[k] === null ? "" : i[k];
    if (typeof v !== "string" || (v.trim() && !ok(v.trim()))) { errors.push(why); return; }
    choice[k] = v.trim() || null;
  };
  put("model", (v) => MODEL.test(v), "model 은 모델 이름이다(예: opus · gpt-sol) — 빈 글이면 계정의 기본값");
  put("effort", (v) => EFFORTS.includes(v), `effort 는 ${EFFORTS.join(" · ")} 가운데 하나다 — 빈 글이면 계정의 기본값`);
  const usable = (id: string): boolean => { const n = o.nodes.find((x) => x.id === id); return !!n && nodeUsable(n, o.sponsor); };
  put("node", usable, "node 는 워크스페이스가 함께 쓰는 컴퓨터이거나 책임자의 컴퓨터여야 한다 — 빈 글이면 워크스페이스의 실행 자리");
  if (i.node === undefined && choice.node && !usable(choice.node)) errors.push(`지금 정한 컴퓨터 '${choice.node}' 는 이 책임자가 쓸 수 있는 것이 아니다 — node 를 다시 정한다(빈 글이면 워크스페이스의 실행 자리)`);
  return { choice, errors };
}
const CHOICES = ["model", "effort", "node"] as const;
const given = (change: unknown): Record<string, unknown> => (change && typeof change === "object" && !Array.isArray(change) ? change as Record<string, unknown> : {});
/** 바뀐 칸만 — 변경안에는 이것만 담는다. */
export const choiceDiff = (now: RunChoice, next: RunChoice): Partial<RunChoice> => Object.fromEntries(CHOICES.filter((k) => now[k] !== next[k]).map((k) => [k, next[k]]));
/** 지금 설정에 바뀐 칸만 얹는다 — 확정을 기다리는 사이 다른 칸이 바뀌었어도, 늦게 확정된 변경안이 그것을 되돌리지 않는다. */
export function withChoice(now: unknown, change: unknown): RunChoice {
  const out = runChoiceOf(now), next = runChoiceOf(change), g = given(change);
  for (const k of CHOICES) if (k in g) out[k] = next[k];
  return out;
}
const EFFORT_WORD: Readonly<Record<string, string>> = { low: "얕게", medium: "보통", high: "깊게", xhigh: "더 깊게", max: "가장 깊게" };
/** 판정하는 사람이 읽는 말 — 바뀌는 칸만 적는다. known 이 거짓이면(판정이 끝나 앞의 값을 모른다) 바뀐 뒤 값만. 바뀌는 것이 없으면 null. */
export function choiceChange(before: unknown, change: unknown, known: boolean, nodeName: (id: string) => string): string | null {
  const a = runChoiceOf(before), b = withChoice(before, change), g = given(change);
  const word: Record<(typeof CHOICES)[number], (c: RunChoice) => string> = { model: (c) => c.model ?? "계정의 기본 모델", effort: (c) => (c.effort ? EFFORT_WORD[c.effort] ?? c.effort : "계정의 기본값"), node: (c) => (c.node ? nodeName(c.node) : "워크스페이스의 실행 자리") };
  const label = { model: "모델", effort: "생각 깊이", node: "도는 컴퓨터" };
  return CHOICES.filter((k) => k in g && (!known || a[k] !== b[k])).map((k) => `${label[k]} ${known ? `${word[k](a)} → ` : ""}${word[k](b)}`).join(" · ") || null;
}

export interface SetupInput {
  agentKey: string;
  requester: Requester;
  audience: Audience;
  /** 구성원의 부탁인가 — 지금도 활성인 사람인지까지 부르는 쪽이 본다. 이메일로만 이어진 사람도 든다: 도구와 같은 자(member-tools.askerOf)이고, 쓰는 것은 에이전트의 권한이라 그 사람의 것은 빌리지 않는다. */
  byMember: boolean;
  /** 어느 신원으로 도나. */
  identity: "member" | "agent";
  /** 이 실행이 한 사람만 볼 자료를 읽었거나 읽을 허용을 가졌나. */
  holdsPrivate: boolean;
  choice: RunChoice;
}
export function setupOf(i: SetupInput): RunSetup {
  const builtin = !i.audience.hasExternal && (i.byMember || isOwnWork(i.requester, i.agentKey));
  //  에이전트의 작업 폴더(own)는 그 에이전트의 다음 실행이 셸로 읽는다. 그래서 모두가 보는 채널의 일과 그 에이전트의 업무만 거기서 돌고,
  //   1:1 · 그룹 대화 · 비공개 채널 · 한 사람만 볼 자료를 가진 실행은 그 대화만의 폴더(conversation)에서 돈다 — 거기서 만든 파일을 다른 자리의 사람이 꺼내 보지 못하게. 같은 대화의 다음 말은 이어서 쓴다.
  //   남는 것은 이 폴더뿐이다. 홈과 하네스의 설정은 구간마다 새로 만든다(#6667) — 앞 실행이 남긴 설정이 다음 사람의 실행을 바꾸지 못하게.
  const open = i.audience.scope === "channel" || unplaced(i.audience);
  const home = !builtin ? "fresh" : i.identity === "agent" && open && !i.holdsPrivate ? "own" : "conversation";
  return { ...PLAIN_SETUP, builtin, home, ...i.choice };
}
