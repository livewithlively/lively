// 위탁의 계정 이어 가기(#6830) — 계정 탓에 끝난 위탁을 다음 AI 계정으로 잇는 규칙. 순수 — 저장소 · 로그인 · 컴퓨터 표는 delegate-live.ts 가 잇는다.
//  첫 판은 지금까지처럼 시킨 사람의 자격으로 돈다(맡겨 둔 토큰이나 그 컴퓨터의 로그인). 그 판이 한도나 로그인, 구독 때문에 끝났으면 같은 컴퓨터의 같은 폴더에서 다음 계정으로 다시 돈다.
//   시작도 못 한 판      받은 지시로 처음부터 돈다.
//   일을 하다 끊긴 판    새 대화로 이어 간다. 어디까지 됐는지 확인하고 이어서 하라는 안내(resumeNote)를 지시 앞에 붙인다 — 그냥 다시 돌리면 이미 한 일(커밋 · 보낸 메시지)을 되풀이한다.
//  차례는 에이전트의 실행과 같다(choose.ts).
//   사람이 시킨 것      시킨 사람의 계정 → 맡은 에이전트에 할당된 계정 → 워크스페이스 계정
//   정기 작업이 낸 것   할당된 계정 → 워크스페이스 계정 → 돌리기로 정해 둔 사람의 기본 로그인(예비 — duty.ts 와 같다)
//  API 키는 쓰지 않는다(duty.ts 와 같은 까닭). 고르는 것은 비용을 낼 계정뿐이다 — 누구의 권한으로 일하는지는 그대로 시킨 사람이다.
import { candidates, type AccountBlock, type Ask, type Candidate, type Listed, type Pools, type Provider } from "./choose.js";
import { primaryLogins } from "./pick.js";

/** 한 위탁이 넘어가는 횟수의 상한. */
export const MAX_MOVES = 4;
/** 이어 갈 수 있는 하네스 — AI 계정 목록에 있는 두 회사의 것. */
const HARNESSES: readonly string[] = ["claude", "codex"];

/** 넘어간 까닭 하나. 위탁의 결과(account_moves)에 남아 시킨 사람이 본다 — 누구의 계정이었는지는 적지 않는다. */
export interface Move {
  code: "limit" | "login" | "plan";
  /** 한도가 풀리는 때(ISO). */
  until: string | null;
  /** 하네스가 한 말. */
  said: string | null;
  /** 일을 하다 끊겼다. */
  midway?: true;
  /** 일을 하다 끊긴 판의 대화 번호 — 그 컴퓨터에 남은 기록을 찾는 데 쓴다. 읽지 못했으면 null. */
  conversation?: string | null;
}
export function movesOf(result: unknown): Move[] {
  const v = (result as { account_moves?: unknown } | null | undefined)?.account_moves;
  return Array.isArray(v) ? v as Move[] : [];
}

/**
 * 다음 계정으로 이을 수 있는 종류의 위탁인가. ai_account 칸이 없는 행이면 계정을 적을 데가 없다 — 배포 중에는 새 게이트웨이가 스키마보다 먼저 뜬다.
 *  정리 업무(context)도 잇는다. 중앙 샌드박스에서 돈 판(sandboxed)은 접수할 때 고른 계정으로 돈 것만 잇는다 — 에이전트의 실행으로 돌지 않으면 다음 차례가 다시 고른다. 앱의 실행과 노드 작업은 이 길이 아니다.
 */
export const movableKind = (t: { harness: string; exec_profile?: string | null; ai_account?: string | null; agent_run?: number | string | null }, sandboxed: boolean): boolean =>
  (!sandboxed || (!!t.agent_run && !!t.ai_account)) && (!t.exec_profile || t.exec_profile === "context") && t.ai_account !== undefined && HARNESSES.includes(t.harness);
/** 아직 더 넘어갈 수 있나. */
export const canMove = (t: Parameters<typeof movableKind>[0] & { result?: unknown }, sandboxed: boolean): boolean => movableKind(t, sandboxed) && movesOf(t.result).length < MAX_MOVES;

/**
 * 끝난 판이 일을 했나. tools = 쓴 도구의 수(재지 못했으면 null). 재지 못한 판은 하네스가 한 줄이라도 냈으면 일을 한 것으로 본다 — 로그인하지 않은 Codex 는 한 줄도 내지 않는다.
 *  null = 하네스가 끝낸 판이 아니다. 시간 상한 · 무출력 · 노드 유실로 닫는 판에는 요약이 아예 없다.
 */
export const workedIn = (o: { tools: number | null; summary?: string | null }): boolean | null => (o.tools !== null ? o.tools > 0 : o.summary == null ? null : o.summary !== "");
/** 끝난 판이 계정 탓에 멈췄나. 아니면 null. block = 그 계정에 적을 막힘(duty-live.dutyBlock). */
export function moveCause(o: { block: AccountBlock | null | undefined; tools: number | null; summary?: string | null }): Pick<Move, "code" | "until" | "midway"> | null {
  const worked = workedIn(o);
  if (!o.block || worked === null) return null;
  const midway = worked ? { midway: true as const } : {};
  return o.block.limitedUntil !== null ? { code: "limit", until: new Date(o.block.limitedUntil).toISOString(), ...midway } : { code: o.block.plan ? "plan" : "login", until: null, ...midway };
}

/** 하네스가 대화를 남기는 자리(그 컴퓨터의 셸이 펼친다). 빌린 Codex 로그인으로 돈 판의 기록도 끝날 때 여기로 옮겨 둔다(node/codex-run-home). */
const RECORD: Readonly<Record<string, (id: string) => string>> = {
  claude: (id) => `\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/*/${id}.jsonl`,
  codex: (id) => `$HOME/.codex/sessions/*/*/*/rollout-*-${id}.jsonl`,
};
const CUT: Readonly<Record<Move["code"], string>> = { limit: "AI 계정의 사용 한도가 차서", login: "AI 계정의 로그인이 끊겨서", plan: "AI 계정의 구독을 쓸 수 없게 되어" };
/** 일을 하다 끊긴 위탁을 새 대화로 이을 때 지시 앞에 붙이는 안내. 끊긴 적이 없으면 null. 하네스가 읽는 글이라 사실과 할 일만 적는다. */
export function resumeNote(moves: readonly Move[], harness: string): string | null {
  const cut = moves.filter((m) => m.midway);
  if (!cut.length) return null;
  const records = cut.flatMap((m) => (m.conversation && Object.hasOwn(RECORD, harness) ? [`- ${RECORD[harness]!(m.conversation)}`] : []));
  return [
    `[라이블리] 앞에서 이 일을 하던 대화가 ${CUT[cut.at(-1)!.code]} 멈췄습니다. 같은 컴퓨터의 같은 작업 폴더에서 새 대화로 이어 갑니다.`,
    "먼저 작업 폴더의 상태와 앞 대화의 기록을 보고 어디까지 됐는지 확인한 다음, 남은 일만 하세요.",
    records.length ? `앞 대화의 기록입니다. 길 수 있으니 뒤에서부터 필요한 만큼만 읽으세요. 파일이 없으면 작업 폴더의 상태로 판단하세요.\n${records.join("\n")}` : "앞 대화의 기록은 찾지 못했습니다. 작업 폴더의 상태로 판단하세요.",
    "보낸 메시지, 올린 커밋, 배포처럼 바깥에 이미 반영됐을 수 있는 일은 다시 하기 전에 결과를 확인하고, 끝난 일은 되풀이하지 마세요. 앞 대화가 백그라운드로 돌리던 명령은 이어지지 않습니다.",
    "", "처음에 받은 지시입니다.",
  ].join("\n");
}

export interface DelegateAsk {
  /** 시킨 사람. 정기 작업이 낸 것이면 돌리기로 정해 둔 사람. */
  requester: string;
  /** 정기 작업이 냈나 — 요청자가 없는 일이다. */
  cron: boolean;
  provider: Provider;
  /** 판이 도는 컴퓨터. */
  place: NonNullable<Ask["place"]>;
}
/** 이어 갈 차례. 정기 작업이면 같은 로그인이 두 자리에 있을 수 있다(할당도 해 둔 예비) — 고르는 쪽(duty.firstReady)이 한 번만 본다. */
export function delegateCandidates(p: Pools, q: DelegateAsk): Candidate[] {
  const ask = { provider: q.provider, keys: false, place: q.place, usable: (x: Listed) => x.kind === "login" }, person = { ...ask, asker: { kind: "person" as const, memberId: q.requester } };
  if (!q.cron) return candidates(p, person);
  //  그 사람이 이 일에 내준 것은 기본 로그인뿐이다 — 나중에 더한 계정은 할당하거나 승격해야 쓴다.
  const own = primaryLogins(q.requester).map((a) => ({ ...a, owner: q.requester }));
  return [...candidates(p, { ...ask, asker: { kind: "none" } }), ...candidates({ mine: own, assigned: [], workspace: [] }, person)];
}
