// 앱 AI 실행의 계정 고르기(#6745) — 지정해 둔 실행 계정이 없거나 이 요청에는 쓸 수 없을 때, 대화 · 정기 업무와 같은 규칙(ai-accounts/choose)으로 고른다.
//  · 앱의 부탁은 앱을 쓴 사람의 일이다: 그 사람의 계정 → 워크스페이스 계정 → API 키. 사람이 시키지 않은 실행(앱 정기 작업 · 사람이 보지 않는 세션)은 워크스페이스 계정부터 쓴다.
//    누가 시켰는지 모르는 앱 서버의 호출은 구성원이 아닌 사람의 요청으로 본다 — API 키만 쓴다.
//  · 자리 — 앱 화면을 쓰는 본인의 로그인은 지금처럼 그 사람의 홈에서 돈다. 그 밖의 로그인(본인의 것이라도 홈에 없으면)은 접근 토큰만 빌려 홈 없는 자리에서 돈다(lent). 계정 주인의 홈 · 파일 · 연결한 앱은 붙지 않는다.
//  · 짧은 호출(단발)은 API 키가 있으면 키를 먼저 쓴다 — 키는 프록시로 1~2초에 답하고, 구독은 작업 컨테이너를 띄워야 한다(KEY_FIRST).
import { accountId, type Asker, type Listed, type Refusal, type StuckOwner } from "../ai-accounts/choose.js";
import type { AccountNote, AccountPicker } from "../ai-accounts/pick.js";
import type { AiAccount, RunKind, SessionTie } from "./plan.js";

/** 이 배포가 띄울 수 있는 자리 — 작업 컨테이너가 있나 · 사람 홈 없이도 띄우나. */
export interface RunSurface { jobs: boolean; homeless: boolean }
export interface RunWho { member: string; kind: "member" | "app_server" }
/** 실행 행에 남기는 것 — 고른 계정과 까닭, 넘긴 계정. 막혀서 다음 계정으로 이을 때 같은 물음을 다시 하려고 요청자도 적는다. jobs = 이 실행이 앞서 쓴 작업(옛것부터). */
export interface RunAccountNote extends AccountNote { asker: Asker; keys: boolean; jobs?: number[] }
export interface ChosenAccount { account: AiAccount; /** 홈 없는 자리에서 토큰만 빌린다. */ lent: boolean; note: RunAccountNote }

export interface ChooseInput {
  asker: Asker;
  who: RunWho;
  kind: RunKind;
  projectId: number | null;
  surface: RunSurface;
  /** 보낸 사람의 중앙 홈에 로그인이 있나 — 자동 실행용으로 저장해 둔 것뿐이면 홈에서는 돌 수 없어 토큰을 빌린다. 차례가 와야 묻는다(그 사람의 자리에서 파일을 읽는다). */
  atHome(): Promise<boolean>;
  /** API 키로 넘어가도 되나 — 구독을 지정해 둔 앱은 막혀도 키로 넘어가지 않는다. */
  keys: boolean;
  /** 게이트웨이가 보관한 대화를 잇는다 — 본인의 로그인도 홈 없는 자리에서 돈다(그 사람의 홈에는 그 대화가 없다). */
  carry?: boolean;
  tried?: readonly string[];
}

/** 이 요청을 시킨 쪽. active = 보낸 사람이 활성 구성원인가 · tie = 매인 세션(ctx.session) · alone = 사람이 시키지 않았거나 보지 않는 자리에서 온 앱 서버의 호출. */
export function askerOfRun(who: RunWho, f: { active: boolean; alone: boolean; tie: SessionTie | null }): Asker {
  if (!f.active) return { kind: "outsider" };
  const alone = who.kind === "app_server" ? f.alone : !!f.tie && (f.tie.owner === null || !f.tie.human);
  return alone ? { kind: "none" } : { kind: "person", memberId: who.member };
}

export async function chooseRunAccount(picker: AccountPicker, q: ChooseInput): Promise<ChosenAccount | { refusal: Refusal; /** 주인이 고쳐야 하는 계정의 주인들 — 알림에만 쓴다. */ expired: StuckOwner[] }> {
  const keyOk = q.keys && (q.kind === "single" ? !q.carry : q.surface.jobs), lend = q.surface.jobs && q.surface.homeless && q.projectId === null;
  const ask = { asker: q.asker, agentKey: null, provider: "anthropic" as const, ...(q.tried ? { tried: q.tried } : {}) };
  const first = q.kind === "single" && keyOk ? await picker.pick({ ...ask, usable: (x) => x.kind === "key" }) : null;
  //  확인하지 못했으면 홈에 있는 것으로 본다(종전과 같다).
  const home = !first?.use && !q.carry && q.who.kind === "member" && q.surface.jobs && (await q.atHome().catch(() => true));
  const own = (x: Pick<Listed, "kind" | "id">): boolean => home && x.kind === "login" && x.id === q.who.member;
  const got = first?.use ? first : await picker.pick({ ...ask, usable: (x) => (x.kind === "key" ? keyOk : q.surface.jobs && (own(x) || lend)) });
  if (!got.use) return { refusal: got.refusal!, expired: got.expired ?? [] };
  const a = got.use.account, note: RunAccountNote = { ...got.note!, asker: q.asker, keys: q.keys };
  return a.kind === "key" ? { account: { kind: "api_key" }, lent: false, note } : { account: { kind: "subscription", member: a.id }, lent: !own(a), note };
}

/** 이 실행에서 다시 고르지 않을 계정 — 방금 막힌 것과 그 앞에서 이미 넘긴 것. */
export const triedIn = (n: Pick<AccountNote, "account" | "passed">): string[] => [...n.passed.map((x) => accountId(x.account)), accountId(n.account)];
export const refusalText = (r: Refusal): string => [r.message, r.fix?.text].filter(Boolean).join(" ");
