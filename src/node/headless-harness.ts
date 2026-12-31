// 헤드리스 하네스 선택(#1884) — 위탁·크론(증류·분류·관리·agent_headless)·delegate_run 이 **어느 CLI 로 돌지** 정한다.
//
// 왜 필요한가: 헤드리스 잡은 여태 org_task.harness 를 안 쓰고 DB 기본값 'claude' 로 떴다. 매니지드 테넌트에서
//  **codex 로만** 로그인한 멤버가 파이프라인을 켜면(T9 관문은 #1884 로 codex 로그인도 인정한다) 모든 잡이 자격 없는
//  `claude -p` 로 떠서 무출력 hang(#1101 부류) → stall 종결이 됐다. 로그인 판정과 실행 하네스가 어긋나 있었다.
//
// 규칙(순서가 전부다):
//  ① 명시(잡 params.harness · delegate_run harness) — 유효하면 그대로, 헤드리스 불가 하네스면 **던진다**(조용히 바꾸지 않는다).
//  ② 의뢰자가 로그인한 하네스 ∩ 헤드리스 규약을 아는 하네스(tasks.ts HEADLESS 표) [∩ 노드가 띄울 수 있는 것]
//     — 둘 이상이면 **사람이 고른 기본 AI**(#6657 환경설정 «AI 계정») → claude → HEADLESS 표 순(로그인 나열 순이 아니다 — 결정적).
//  ②' 고른 AI 가 사용 한도에 걸려 쉬는 중이면 연결된 다른 AI(claude · codex)로 넘어간다(#6657 — 그 사람이 넘어가기를 껐으면 안 넘어간다).
//     명시(①)에는 적용하지 않는다 — 그 일은 그 AI 로 돌리기로 정한 것이다.
//  ②'' 로그인이 하나도 안 보이는 맥락 잡은 맡겨 둔 로그인이나 이어서 쓸 워크스페이스 계정의 AI 로 낸다(#6830 — entrusted).
//  ③ 아무것도 모르면 claude(종전 기본 — 프로브 실패·미프로비저닝·비격리 박스의 '모름'을 전부 여기로 접는다).
//
// ⚠ 게이트웨이 전용이다 — profiles(DB·drop-priv)를 읽는다. 노드 번들(tasks.ts 가 끌려가는 쪽)에서 import 하지 말 것.
import { HEADLESS } from "./tasks.js";
import { memberLoggedInHarnessesAny, memberUsableHarnesses } from "../terminal/profiles.js";   // #1631 — 자격 파일 없는 하네스(제미나이)를 잃지 않는다
import { logger } from "../log.js";

/** 헤드리스 규약을 아는 하네스 — 표 순서가 곧 동률 판정 순서다(claude, codex, antigravity, grok, cursor). */
export const HEADLESS_KEYS: readonly string[] = Object.keys(HEADLESS);

/** (순수 — 테스트 seam) 선택 규칙 그 자체. 프로브는 하지 않는다. */
export function pickHeadlessHarness(i: {
  explicit?: string | null; loggedIn: readonly string[]; nodeSupports?: readonly string[] | null;
  /** 사람이 고른 기본 AI(없으면 claude 먼저) · 지금 한도에 걸려 쉬는 AI(org/credentials/headless-choice). */
  preferred?: string | null; held?: readonly string[];
}): string {
  const explicit = String(i.explicit ?? "").trim();
  if (explicit) {
    if (!HEADLESS_KEYS.includes(explicit)) {
      throw new Error(`위탁을 지원하지 않는 하네스입니다: ${explicit}(지원: ${HEADLESS_KEYS.join(", ")})`);
    }
    return explicit;
  }
  const logged = new Set(i.loggedIn);
  const node = i.nodeSupports == null ? null : new Set(i.nodeSupports);
  const candidates = HEADLESS_KEYS.filter((k) => logged.has(k) && (!node || node.has(k)));
  if (!candidates.length) return "claude";
  const first = i.preferred && candidates.includes(i.preferred) ? i.preferred : candidates.includes("claude") ? "claude" : candidates[0];
  const held = i.held ?? [];
  if (!held.includes(first)) return first;
  //  넘어갈 곳이 없으면 첫 선택 그대로 — 접수 단계가 «한도 소진 — 풀릴 때까지 대기» 로 말한다(_headless.enqueueHeadlessTask).
  return LIMIT_FALLBACK_KEYS.find((k) => candidates.includes(k) && !held.includes(k)) ?? first;
}

/** 한도에 걸렸을 때 넘어갈 수 있는 AI — 화면에서 연결하고 고를 수 있는 둘뿐이다. */
const LIMIT_FALLBACK_KEYS: readonly string[] = ["claude", "codex"];

/** 고를 것이 하나뿐이면 설정 · 한도를 묻지 않는다(어느 쪽이든 답이 같다). */
async function choiceFor(memberId: string, usable: readonly string[], context: boolean, load: LoadChoice): Promise<{ preferred: string | null; held: readonly string[] }> {
  if (usable.length < 2) return { preferred: null, held: [] };
  return load(memberId, context);
}
type LoadChoice = (memberId: string, context: boolean) => Promise<{ preferred: string | null; held: readonly string[] }>;
const defaultLoadChoice: LoadChoice = async (memberId, context) =>
  (await import("../org/credentials/headless-choice.js")).loadHeadlessChoice(memberId, context);

/**
 * 맥락 잡 **샌드박스 판**의 실행 하네스(#4052 후속) — 대화형 로그인을 재지 않고 **저장된 헤드리스 자격**으로 고른다.
 *
 *  왜: 샌드박스 판은 멤버의 대화형 로그인이 아니라 멤버 비밀(sandbox-credentials SANDBOX_CREDS)로 돈다(#4012 T2).
 *   그런데 종전엔 이 판도 resolveHeadlessHarness → memberUsableHarnesses 를 거쳤고, 로그인 파일이 없으면 **프로브**가 돌아
 *   그 멤버 자리에 «AI 로그인 (antigravity)» 세션을 띄웠다(ai-login-run.ensureHarnessSeat). 크론이 주기마다 부르니 사람이
 *   한 번도 안 들어온 새 워크스페이스에도 그 세션이 «일하는 중» 으로 남아 관리 서버가 테넌트를 재우지 못했다
 *   (실측 2026-09-17 sangmin-yoon-37de: 분류 잡이 돈 05:09·06:13 에 하나씩 · 절전 «busy» 보류). 자리 기억이 게이트웨이
 *   메모리라 교대마다 새 자리가 또 생긴다. 프로브의 전제(«사람이 AI 연결을 하려는 순간») 가 크론에선 성립하지 않는다.
 *  규칙: 명시가 있으면 종전처럼 검증만 한다. 없으면 자격이 있는 하네스 중 고르고(pickHeadlessHarness), 하나도 없으면 claude —
 *   그 경우 배정이 no_credential 로 정직하게 끝나고 멤버에게 알린다(task-scheduler, 종전과 같은 끝).
 *  자격 조회가 실패하면 그 하네스는 «자격 없음» 으로 본다(던지지 않는다 — 잡이 멈추지 않게).
 */
export async function resolveSandboxHarness(
  memberId: string,
  explicit?: string | null,
  hasCred: (memberId: string, harness: string) => Promise<boolean> = defaultHasSandboxCred,
  loadChoice: LoadChoice = defaultLoadChoice,
): Promise<string> {
  const ex = String(explicit ?? "").trim();
  if (ex) return pickHeadlessHarness({ explicit: ex, loggedIn: [] });
  const { SANDBOX_CREDS } = await import("./sandbox-credentials.js");
  const withCred: string[] = [];
  for (const h of Object.keys(SANDBOX_CREDS)) {
    if (await hasCred(memberId, h).catch(() => false)) withCred.push(h);
  }
  const picked = pickHeadlessHarness({ loggedIn: withCred, ...await choiceFor(memberId, withCred, true, loadChoice) });
  logger.debug({ member: memberId, harness: picked, withCred }, `샌드박스 판 하네스 선택: ${picked} — 저장된 자격 [${withCred.join(",")}]`);
  return picked;
}

async function defaultHasSandboxCred(memberId: string, harness: string): Promise<boolean> {
  //  «있나» 만 본다(sandboxCredPresent) — 빌려 주기는 세션 로그인 토큰의 갱신을 일으킬 수 있어 이 확인에 쓰지 않는다(#5999).
  const { sandboxCredPresent } = await import("./sandbox-credentials.js");
  return sandboxCredPresent({ requester: memberId, harness });
}

/**
 * 도는 자리에 로그인이 없는 사람의 정리 업무를 어느 AI 로 낼까(#6830) — 그 사람이 맡겨 둔 로그인, 없으면 이어서 쓸 워크스페이스 계정의 AI.
 *  첫 판은 로그인이 없어 바로 끝나고, 같은 AI 의 그 계정으로 이어진다(ai-accounts/delegate). 여기서 다른 AI 를 고르면 계정이 있는데도 영영 이어지지 않는다.
 */
async function entrusted(memberId: string): Promise<string[]> {
  const { SANDBOX_CREDS } = await import("./sandbox-credentials.js"), own: string[] = [];
  for (const h of Object.keys(SANDBOX_CREDS)) if (await defaultHasSandboxCred(memberId, h).catch(() => false)) own.push(h);
  if (own.length) return own;
  const spare = await (await import("../ai-accounts/duty-live.js")).spareHarness(memberId);
  return spare ? [spare] : [];
}

/** 저장된 로그인만 본다. 확인하려고 세션을 열지 않는다. 하나도 없으면 로그인하지 않은 것인지 알 수 없으므로 unsure 를 부른다. */
export const savedLogins = (unsure: () => void) => async (memberId: string): Promise<string[]> => {
  const list = await memberLoggedInHarnessesAny(memberId).catch(() => [] as string[]);
  if (!list.length) unsure();
  return list;
};

/**
 * 의뢰자(멤버 id/이메일) 기준으로 실행 하네스를 정한다. 명시가 있으면 프로브 없이 검증만 한다(무효면 던진다).
 *  프로브(로그인 확인)가 실패해도 던지지 않는다 — 종전 기본(claude)으로 접어 잡이 멈추지 않게 한다.
 *  context — 맥락 잡(증류 · 분류 · 관리)인가. 한도를 같은 부류의 지난 실행으로 읽는다(headless-choice.readLimits).
 *  logins — 무엇에 로그인했는지 보는 방법. 모의 실행은 savedLogins 를 준다.
 */
export async function resolveHeadlessHarness(memberId: string, explicit?: string | null, context = false, logins: (memberId: string) => Promise<string[]> = memberUsableHarnesses): Promise<string> {
  const ex = String(explicit ?? "").trim();
  if (ex) return pickHeadlessHarness({ explicit: ex, loggedIn: [] });
  let loggedIn: string[] = [];
  let why: string;
  try {
    loggedIn = await logins(memberId);
    why = loggedIn.length ? `로그인 [${loggedIn.join(",")}]` : "로그인 확인된 하네스 없음 → 기본";
  } catch (e) {
    why = `로그인 프로브 실패(${(e as Error)?.message ?? String(e)}) → 기본`;
  }
  if (context && !loggedIn.length) {
    loggedIn = await entrusted(memberId).catch(() => []);
    if (loggedIn.length) why += ` · 이어서 쓸 계정 [${loggedIn.join(",")}]`;
  }
  const picked = pickHeadlessHarness({ loggedIn, ...await choiceFor(memberId, loggedIn, context, defaultLoadChoice) });
  logger.debug({ member: memberId, harness: picked, loggedIn }, `헤드리스 하네스 선택: ${picked} — ${why}`);
  return picked;
}
