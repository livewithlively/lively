// 메신저에 보이는 문장(#6668) — 한 곳에. 실패의 까닭은 실행 코어의 문장을 그대로 쓰지 않고 여기 고정 문장으로 옮긴다:
//  대화에는 다른 사람이 있을 수 있어, 누구의 계정인지 · 어떤 로그인인지가 새지 않아야 한다(상민 2026-12-21).
import type { ApprovalChoice, RefusalCode } from "../agent-runtime/contract.js";

export const SORRY = "요청을 처리하지 못했어요. 잠시 뒤 다시 말씀해 주세요.";
export const RUN_ENDED = "이미 끝난 작업이에요.";
export const PAST_ITEM = "지난 항목이에요. 필요하면 새로 요청해 주세요.";
export const ALREADY_ANSWERED = "이미 답한 항목이에요.";
export const NOT_YOURS = "이 항목에 답할 수 있는 분이 아니에요.";
export const PICK_FIRST = "하나 이상 골라 주세요.";
export const SAY_SOMETHING = "무엇을 도와드릴까요? 할 일을 적어 주세요.";
export const CANCELLED = "작업을 중단했어요.";
export const STOPPED_BY_SYSTEM = "작업이 멈췄어요. 필요하면 다시 요청해 주세요.";
/** 지울 수 없는 글에 대신 남기는 말. */
export const TAKEN_BACK = "이 글은 거뒀어요.";
export const EMPTY_ANSWER = "작업을 마쳤지만 남긴 답이 없어요.";
export const SENT_PRIVATELY = "이 답은 요청하신 분만 볼 수 있어 본인에게 따로 보냈어요.";
export const PRIVATE_UNSENT = "이 답은 이 대화에 보일 수 없는 내용이라 올리지 않았어요. 라이블리에서 확인해 주세요.";
export const READ_THREAD = "(이 스레드에서 불렀다. 덧붙인 말은 없다.)";

// ── 계정 연결(#6709) — 이메일이 같으면 저절로 이어지고, 다르면 본인에게만 보이는 링크와 번호로 잇는다.
const NOT_STARTED = "아직 라이블리 계정과 연결되지 않아 시작하지 않았어요.";
/** 연결 링크를 줄 수 없는 사람(다른 회사 · 손님)이거나 공개 주소를 모를 때. */
export const NOT_LINKED = `${NOT_STARTED} 워크스페이스 관리자에게 슬랙 계정 연결을 부탁해 주세요.`;
const linkTo = (url: string, minutes: number): string => `[계정 연결하기](${url})를 눌러 주세요. 링크는 ${minutes}분 동안 쓸 수 있고, 지나면 저에게 «계정 연결» 이라고 보내 주세요.`;
export const NOT_LINKED_YET = (url: string, minutes: number): string => `${NOT_STARTED} ${linkTo(url, minutes)} 연결한 뒤 다시 불러 주세요. 라이블리 계정이 없으면 관리자에게 초대를 부탁해 주세요.`;
export const LINK_HERE = (url: string, minutes: number): string => `라이블리 계정이 있으면 연결해 주세요. 내 설정과 권한으로 일할 수 있어요. ${linkTo(url, minutes)}`;
export const LINKED_TO = (name: string): string => `라이블리의 ${literal(name)} 님 계정과 연결했어요.`;
export const LINK_TAKEN = "이 슬랙 계정은 라이블리의 다른 구성원 계정과 이어져 있어 연결하지 못했어요. 관리자에게 알려 주세요.";
export const LINK_FAILED = "계정을 연결하지 못했어요. 저에게 «계정 연결» 이라고 보내 새 링크를 받아 주세요.";
export const CODE_WRONG = "번호가 맞지 않아요. 라이블리 화면에 보이는 여섯 자리를 다시 보내 주세요.";
export const CODE_SPENT = "번호를 여러 번 틀려 더 쓸 수 없어요. 저에게 «계정 연결» 이라고 보내 새 링크를 받아 주세요.";

const HOW_TO_ASK = "이 대화에 할 일을 적어 주세요. 채널에서는 저를 초대한 뒤 이름을 불러 주시면 그 글 아래에서 답할게요. 멈추고 싶을 때는 «중단» 이라고 써 주세요.";
/** 첫 인사 — 설치한 사람의 1:1 대화에 한 번. 실행할 계정이 없으면 할 수 있는 척하지 않는다. */
export const HELLO = `안녕하세요, 리브예요. ${HOW_TO_ASK}`;
const NOT_READY = (why: string): string => `다만 아직 일을 시작할 수 없어요. ${why}`;
export const HELLO_NOT_READY = (why: string): string => `리브를 설치했어요. ${NOT_READY(why)}`;
/** 설치한 사람이 아직 라이블리 계정과 이어지지 않았을 때의 첫 인사 — 이메일이 다르면 첫 요청부터 막히므로 연결부터 권한다. */
export const HELLO_LINK = (url: string, minutes: number): string => `안녕하세요, 리브예요. 먼저 라이블리 계정을 연결해 주세요. ${linkTo(url, minutes)}`;
/** 연결한 뒤 — 이제 무엇을 하면 되는지. why 는 아직 일을 시작할 수 없는 까닭. */
export const LINKED_NOW = (name: string, why: string | null): string => `${LINKED_TO(name)} ${why === null ? HOW_TO_ASK : NOT_READY(why)}`;

/**
 * 팀 온보딩이 끝나기 전에 불렀는데 AI 계정이 아직 하나도 없다(#6783) — 채널의 모두가 볼 수 있으므로 누가 연결하면 되는지만 말한다. 이름을 모르면 이름 없이 말한다.
 */
export const WAITING_FOR_AI = (name: string | null): string => `아직 일을 시작할 수 없어요.\n${name ? `${literal(name)} 님이 ` : ""}Lively 앱에서 AI 계정을 연결하면 바로 답할게요.`;
/** 그 답으로 바꿀 수 있는 까닭 — 쓸 계정이 없거나, 에이전트가 아직 준비되지 않은 워크스페이스다. */
const WAITING_CODES: ReadonlySet<string> = new Set(["no_account", "login_required", "account_unavailable", "off", "policy_denied"]);
export const mayBeWaiting = (code: string): boolean => WAITING_CODES.has(code);

const ACCOUNT_DOWN = "지금 AI 실행 계정을 쓸 수 없어 작업을 하지 못했어요. 관리자에게 알려 주세요.";
const ACCOUNT_LOGIN = "지금 쓸 수 있는 AI 계정이 없어 작업을 하지 못했어요. 라이블리 환경설정의 AI 계정에서 로그인하거나 관리자에게 알려 주세요.";
const ACCOUNT_LIMIT = "AI 실행 계정의 사용 한도가 찼어요. 잠시 뒤 다시 요청하거나 관리자에게 알려 주세요.";
const NO_EXECUTOR = "지금 작업을 실행할 수 없는 상태예요. 관리자에게 알려 주세요.";
const ACCOUNT_TEXT: Readonly<Record<string, string>> = {
  account_unavailable: ACCOUNT_DOWN, no_account: ACCOUNT_LOGIN, consent_required: ACCOUNT_DOWN, use_not_allowed: ACCOUNT_DOWN, login_required: ACCOUNT_LOGIN,
  unsupported: ACCOUNT_DOWN, limit_reached: ACCOUNT_LIMIT, executor_off: NO_EXECUTOR, unknown: SORRY,
  account_changed: "AI 실행 계정 설정이 바뀌어 작업을 멈췄어요. 다시 요청해 주세요.",
};
/** 실행 계정에 관한 까닭이면 보일 문장, 아니면 null. */
export const accountText = (code: string): string | null => ACCOUNT_TEXT[code] ?? null;

/** 받은 문장을 그대로 보여도 되는 까닭 — 규약이 «요청한 사람에게 보여도 되는 문장» 이라고 정한 것(PolicyResult)과 실행 코어의 차례 · 자격 안내뿐이다. 여기 없는 까닭은 고정 문장으로만 말한다. */
const SAID_TO_REQUESTER: ReadonlySet<string> = new Set(["policy_denied", "policy_unavailable", "not_allowed", "not_requester", "limit", "off"]);
/** 받지 않은 요청에 보일 문장 — 그 사람에게만 보인다. */
export function refusalText(code: RefusalCode, message: string): string {
  return accountText(code) ?? (SAID_TO_REQUESTER.has(code) && message.trim() ? message : SORRY);
}
const NOT_PERMITTED = "이 요청은 지금 권한으로는 할 수 없어요. 라이블리에서 권한을 확인하거나 관리자에게 알려 주세요.";
const FAILED = "작업을 마치지 못했어요.";
const FAILURE_TEXT: Readonly<Record<string, string>> = {
  answer_timeout: "답을 기다리다 시간이 지나 멈췄어요.", timeout: "시간이 너무 오래 걸려 멈췄어요.", start_failed: "지금은 작업을 시작하지 못했어요.",
  executor_lost: "작업하던 곳과 연결이 끊겨 결과를 확인하지 못했어요. 어디까지 됐는지 먼저 확인해 주세요.", job_failed: FAILED,
};
/** 실패한 실행에 보일 문장 — 대화의 모두가 본다. alone(1:1 대화)일 때만 요청한 사람에게 보여도 되는 까닭을 그대로 옮긴다. */
export function failureText(code: string, message: string, retryable: boolean, alone: boolean): string {
  const account = accountText(code);
  if (account) return account;
  if (SAID_TO_REQUESTER.has(code)) return alone && message.trim() ? message : NOT_PERMITTED;
  return [FAILURE_TEXT[code] ?? FAILED, retryable ? "필요하면 다시 요청해 주세요." : ""].filter(Boolean).join(" ");
}

export const APPROVAL_LABEL: Readonly<Record<ApprovalChoice, string>> = { once: "이번만 허용", conversation: "이 대화에서 허용", always: "계속 허용", deny: "거절" };
export const NOBODY_TO_ASK = "답할 분을 이 메신저에서 찾지 못했어요. 라이블리에서 답해 주세요.";
export const ASKED_APPROVAL = "담당자에게 따로 승인을 요청했어요. 답이 오면 이어서 할게요.";
/** 승인할 사람이 부탁한 본인일 때 — 어디를 보면 되는지 말한다. */
export const ASKED_YOUR_APPROVAL = "허락이 필요한 일이라 1:1 대화로 여쭤봤어요. 거기서 골라 주시면 이어서 할게요.";
/** 이미 도는 업무를 사람이 또 깨웠다. */
export const TASK_BUSY = "이 일은 이미 하고 있어요. 끝나면 결과가 올라와요.";
/** 같은 업무의 앞 실행이 아직 돈다 — 신호의 스레드에 남긴다. */
export const TASK_SKIPPED = "앞서 시작한 같은 일이 아직 끝나지 않아 이번에는 건너뛰었어요.";
/** 정해 둔 기간 · 제외일 · 하루 횟수라 신호로 업무를 시작하지 않았다 — 그 글의 스레드에 남긴다. */
export const taskHeld = (cause: string): string => `이번 일은 시작하지 않았어요. ${cause}`;
/** 봇 글 신호로 시작하려던 업무를 받지 못했다 — 부른 사람이 없으므로 그 글의 스레드에 남긴다(조용히 사라지지 않게). 누구나 보는 자리라 고정 문장만 쓴다. */
export function taskMissed(code: string): string {
  const account = accountText(code);
  const why = account !== null && account !== SORRY ? account
    : code === "limit" ? "지금 받을 수 있는 일의 수를 넘었어요. 나중에 다시 시켜 주세요."
    : SAID_TO_REQUESTER.has(code) || code === "bad_input" ? "라이블리의 에이전트 설정을 확인해 주세요." : "잠시 뒤 다시 시켜 주세요.";
  return `이번 일을 시작하지 못했어요. ${why}`;
}
/** 본인 확인 카드(지우기 · 공개범위 바꾸기)에 단추 대신 글로 답했을 때. */
export const PRESS_ONLY = "이 확인은 글로 받지 않아요. 카드의 단추를 눌러 주세요.";
/** 본인에게 따로 물은 것에 이 자리의 글로 답했을 때 — 어디를 누르면 되는지 말한다. */
export const PRESS_THERE = "이 답은 1:1 대화로 보낸 카드에서만 받아요. 그 카드의 단추를 눌러 주세요.";
/** 그 대화를 보지 못하는 분께 승인을 물을 때의 까닭 — 대화의 내용은 싣지 않는다. */
export const REASON_STAYS = "그 대화에 있는 사람만 볼 내용이라 싣지 않았어요. 필요하면 부탁한 분에게 물어봐 주세요.";
/** 보이지 않거나 글의 방향을 바꾸는 글자 — 이름에 섞이면 카드의 문장이 다르게 읽힌다. 이모지를 잇는 글자(U+200D)는 둔다. */
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
const LITERAL_MAX = 500;
/**
 * 글자 그대로 보일 말(자료 · 사람 이름이 든 제목) — 마크다운이 꾸밈으로 읽을 글자를 풀고 줄바꿈은 빈칸으로 바꾼다. 지울 것의 이름이 다르게 보이면 안 된다.
 *  낱말 가운데의 _ 는 꾸밈이 아니므로 둔다(주소가 깨지지 않게). 여는 꺾쇠 뒤와 줄 처음의 > # - 1. 앞에는 보이지 않는 글자를 둔다 — 메신저의 부르기 표기(<@…>)와 닮은 이름을
 *  뒤의 처리가 고쳐 쓰지 않게. 너무 길면 가운데를 줄인다: 앞의 이름과 끝의 «지울까요?» 가 모두 보이게.
 */
export function literal(s: string): string {
  const t = [...String(s ?? "").replace(UNSEEN, "").replace(/\s+/g, " ").trim()];
  const kept = t.length > LITERAL_MAX ? [...t.slice(0, LITERAL_MAX - 101), "…", ...t.slice(-100)] : t;
  return kept.join("").replace(/[\\`*~[\]<>]|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (c) => (c === "<" ? "\\<\u2060" : `\\${c}`)).replace(/^(?=\\?[>#+-]|\d+[.)])/, "\u2060");
}
/** 승인 카드에서 부탁한 글로 가는 줄. */
export const WHERE_ASKED = "부탁한 글";
const KIND_OF: Readonly<Record<string, string>> = { project: "프로젝트 #", source: "자료 #", knowledge: "지식 " };
/** 승인 대상 — 규약의 표기(project:12 · *)를 사람이 읽는 말로. 가릴 것이 없으면 빈 글(줄을 두지 않는다). */
export function resourceText(resource: string): string {
  const m = /^([a-z_]+):(.+)$/s.exec(resource.trim());
  if (!m) return resource.trim() === "*" ? "" : resource.trim();
  return m[1] === "bridge" ? "" : KIND_OF[m[1]!] ? `${KIND_OF[m[1]!]}${m[2]!.trim()}` : resource.trim();   // 바깥 자리(bridge)는 제목에 이름으로 적혀 온다
}
export const ASKED_PRIVATELY = "이 질문은 요청하신 분만 볼 수 있어 본인에게 따로 여쭤봤어요.";
