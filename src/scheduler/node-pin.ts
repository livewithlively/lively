// 노드 지정 잡(#6097) — 실행 신원 규칙과 «울릴 때 먼저 본다» 판정. **순수 함수만** 둔다(DB·연결은 호출부가 읽어 넘긴다).
//
//  ── 신원 규칙(상민님 2026-12-11) ──
//   1. 개인 노드(`shared = false` — 종류 무관): 그 노드를 지정한 잡은 **노드 소유자만** 만들고·고치고·켜고·실행한다.
//      실행 신원 = 소유자. 끄기·삭제(좁히는 방향)는 소유자 ∪ 관리자 ∪ 그 잡의 requester.
//   2. 공유 노드(`shared = true`): 게이트웨이에서 도는 자동화와 같은 규칙. 저장·배정 판정은 위탁과 같은 술어
//      `remoteDelegateAllowed(node, requester, 리스)` — 노드 주인은 리스·하네스와 무관하게 통과, 남은 claude 리스가 있어야 한다.
//   3. 공유 → 개인 전이: 소유자가 켜지 않은 잡(`enabled_by ≠ 소유자`)은 끈다(node-pin-store.ts).
//   · `enabled_by` 는 **서버만** 쓴다 — 입력값은 버린다. 입력으로 적게 두면 공유 노드에 requester=<주인> · enabled_by=<주인> 을
//     함께 적어 3번 전이를 피해 간다.
//   · 대상 = action ∈ {agent_headless, node_action} ∧ params.node 가 원격 노드. 증류 잡의 node 칸은 대상이 아니다 —
//     증류의 실행 신원은 레인 설정이 잡보다 앞서고 크론 밖에서도 돌아 이 규칙이 성립하지 않는다(기존 문제 · 할 일 #6105).
//   · 노드 지정이 없는 잡의 신원 구멍(requester 칸에 남을 적기)은 이 설계 이전부터의 문제라 여기서 다루지 않는다(#6105).
//
//  ── 울릴 때 먼저 본다 ──
//   큐에 넣기 **전에** 판정한다. node_pref 가 강제라(task-store matchNode) 배정 불가 잡을 넣으면 회차마다 10분 대기 → 실패가
//   쌓이고, 크론 겉상태는 «접수 ok» 라 브레이커에 안 닿는다. 그래서 결과를 일시적·영구적으로 가른다:
//    · 일시적 → skip(브레이커 중립): 오프라인. (run_once 는 defer — 엔진은 deferred 가 아니면 기록 뒤 run_once 를 끈다.)
//    · 영구적 → error(브레이커가 세다가 끈다): 노드 없음·꺼짐 · 신원 규칙 위반 · 공유 노드 자격 없음 · 하네스가 노드 선언에 없음.
import { remoteDelegateAllowed } from "../node/node-access.js";

/** 노드 지정 규칙이 걸리는 액션. */
export const NODE_PIN_ACTIONS: ReadonlySet<string> = new Set(["agent_headless", "node_action"]);

/** `enabled_by` 의 «기본으로 켜졌다» 표식 — 노드 작업 기본 켬(D1)이 깐 잡에만 쓴다. */
export const ENABLED_BY_DEFAULT = "default";

/** 이 잡이 노드 지정 잡이면 그 노드 id, 아니면 null. `central` 은 노드 판정 대상이 아니다(게이트웨이 박스). */
export function nodePinTarget(action: string | null | undefined, params: Record<string, unknown> | null | undefined): string | null {
  if (!action || !NODE_PIN_ACTIONS.has(action)) return null;
  const v = typeof params?.node === "string" ? params.node.trim() : "";
  if (!v || v === "central") return null;
  return v;
}

/** 판정에 필요한 노드 사실(org_node 의 일부). */
export interface PinNode {
  id: string;
  owner_member: string | null;
  shared?: boolean | null;
  enabled?: boolean | null;
  /** #6707 — 고객 기기의 격리 실행이면 참. */
  guest?: boolean;
}
/** 격리 실행에서는 위탁 · 예약 작업이 돌지 못한다(task-scheduler candidatesFor). */
const GUEST_NO_JOBS = "격리 실행에서는 예약 작업을 돌릴 수 없습니다. 중앙 컴퓨터나 다른 컴퓨터를 골라 주세요.";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export type PinSaveVerdict =
  | { ok: true; params: Record<string, unknown> }
  | { ok: false; status: 400 | 403; message: string };

/**
 * 저장(cron_set) 판정 — 이번 저장 뒤의 params 가 노드 지정 잡일 때.
 *  · `requesterForLease` 는 호출부가 리스를 조회할 때 쓴 requester 와 같아야 한다(`pinSaveRequester` 로 정한다).
 *  · 반환 params 는 서버가 다시 쓴 값이다(requester · enabled_by) — 호출부는 이걸 저장한다.
 */
export function pinSaveVerdict(o: {
  node: PinNode | null | undefined;
  actor: string;
  params: Record<string, unknown>;
  /** 이번 저장 뒤 잡이 켜져 있나(신규는 enabled 가 false 가 아니면 켜짐). */
  enabledAfter: boolean;
  /** 이번 호출이 잡을 켜는가(신규 켬 · 꺼진 잡을 켬). 켜는 사람이 enabled_by 가 된다. */
  enabling: boolean;
  /** 기존 행의 enabled_by(없으면 null). 켜지 않는 저장은 이 값을 지킨다. */
  existingEnabledBy: string | null;
  harness: string;
  /** 노드가 선언한 하네스(nodeHarnesses 로 기준선 보정한 값). */
  harnesses: readonly string[];
  /** 공유 노드에서 requester 의 리스(claude 셋업토큰)가 있나. 개인 노드에선 안 본다. */
  hasLease: boolean;
}): PinSaveVerdict {
  const n = o.node;
  if (!n) return { ok: false, status: 400, message: "지정한 노드가 없습니다 — 노드 목록에서 다시 고르세요" };
  if (n.guest) return { ok: false, status: 400, message: GUEST_NO_JOBS };
  if (!o.actor) return { ok: false, status: 403, message: "신원 없음 — 노드 지정 잡은 로그인한 사람만 저장할 수 있습니다" };
  if (!o.harness) return { ok: false, status: 400, message: "노드를 지정한 잡은 하네스를 명시해야 합니다 — 그 노드가 띄울 수 있는 하네스 중 하나를 고르세요" };
  if (!o.harnesses.includes(o.harness)) {
    return { ok: false, status: 400, message: `노드 '${n.id}' 는 하네스 ${o.harness} 를 띄울 수 없습니다(선언: ${o.harnesses.join(", ") || "없음"})` };
  }
  const shared = n.shared === true;
  let requester: string;
  if (!shared) {
    //  규칙 1 — 개인 노드: 소유자만. 실행 신원 = 소유자.
    if (!n.owner_member || o.actor !== n.owner_member) {
      return { ok: false, status: 403, message: "공유하지 않은 개인 컴퓨터에 거는 잡은 그 컴퓨터 주인만 만들고 고칠 수 있습니다" };
    }
    const asked = str(o.params.requester);
    if (asked && asked !== n.owner_member) {
      return { ok: false, status: 400, message: `개인 컴퓨터 '${n.id}' 의 잡은 주인(${n.owner_member}) 이름으로만 돕니다 — 의뢰자 칸을 비우거나 주인으로 두세요` };
    }
    requester = n.owner_member;
  } else {
    //  규칙 2 — 공유 노드: 위탁과 같은 술어. requester 는 입력 그대로(게이트웨이 자동화와 같은 수준) — 비우면 저장한 사람.
    requester = pinSaveRequester(o.params, o.actor);
    if (!remoteDelegateAllowed(n, requester, o.hasLease)) {
      return { ok: false, status: 400, message: `공유 노드 '${n.id}' 에서 ${requester} 이름으로 돌리려면 그 사람의 Claude 셋업토큰이 등록돼 있고 하네스가 claude 여야 합니다(노드 주인은 예외)` };
    }
  }
  const enabledBy = o.enabledAfter && o.enabling ? o.actor : (o.existingEnabledBy ?? (o.enabledAfter ? o.actor : null));
  const params: Record<string, unknown> = { ...o.params, requester };
  if (enabledBy) params.enabled_by = enabledBy; else delete params.enabled_by;
  return { ok: true, params };
}

/** 공유 노드 저장의 requester — 입력값(비우면 저장한 사람). 리스 조회와 판정이 같은 값을 보게 한 곳에서 정한다. */
export function pinSaveRequester(params: Record<string, unknown>, actor: string): string {
  return str(params.requester) || actor;
}

/**
 * 손잡이 판정 — 노드 지정 잡을 만질 때(저장 · run_now · delete · 끄기).
 *  · kind=narrow : 끄기·삭제(좁히는 방향) — 개인 노드면 소유자 ∪ 관리자 ∪ 그 잡의 requester.
 *  · kind=widen  : run_now · 켜기 · 그 밖의 모든 변경 — 개인 노드면 소유자만.
 *  · 공유 노드: LLM 잡(agent_headless)은 종전대로(게이트웨이 자동화와 같은 수준 — 누구나), 노드 작업(node_action)은
 *    소유자 ∪ 관리자(게이트웨이 저장소 정책을 관리자가 정하는 것과 같은 수준).
 *  노드가 이미 없으면(지워짐) 좁히는 손잡이는 관리자 ∪ requester 에게 열고, 넓히는 손잡이는 막는다.
 */
export function pinHandleAllowed(o: {
  action: string; node: PinNode | null | undefined; actor: string; admin: boolean; requester: string; kind: "narrow" | "widen";
}): boolean {
  if (!o.actor) return false;
  const n = o.node;
  if (!n) return o.kind === "narrow" && (o.admin || o.actor === o.requester);
  const owner = n.owner_member ?? "";
  const isOwner = !!owner && o.actor === owner;
  if (n.shared === true) return o.action === "node_action" ? (isOwner || o.admin) : true;
  if (o.kind === "widen") return isOwner;
  return isOwner || o.admin || (!!o.requester && o.actor === o.requester);
}

export type PinFireVerdict =
  | { kind: "run"; requester: string }
  | { kind: "skip"; reason: string }
  | { kind: "defer"; reason: string }
  | { kind: "error"; reason: string };

/**
 * 울릴 때 판정 — 큐에 넣기 전에. 영구 불가를 먼저 보고(error), 그다음 일시적인 것(오프라인)을 본다.
 *  · `harnesses` 가 null 이면 하네스 검사를 하지 않는다(노드 작업 C 는 caps 로 따로 본다).
 *  · `hasLease` 는 공유 노드에서만 쓰인다.
 */
export function pinFireVerdict(o: {
  action: string;
  node: PinNode | null | undefined;
  online: boolean;
  runOnce: boolean;
  requester: string;
  enabledBy: string;
  harness: string;
  harnesses: readonly string[] | null;
  hasLease: boolean;
}): PinFireVerdict {
  const n = o.node;
  if (!n) return { kind: "error", reason: "지정한 노드가 없다(지워졌다) — 잡을 다른 노드로 옮기거나 지우세요" };
  if (n.guest) return { kind: "error", reason: GUEST_NO_JOBS };
  if (n.enabled === false) return { kind: "error", reason: `노드 '${n.id}' 가 꺼져(차단돼) 있다` };
  if (!o.requester) return { kind: "error", reason: "의뢰자(requester)가 비었다 — 노드를 지정한 잡은 다시 저장해야 한다" };
  if (n.shared !== true) {
    const owner = n.owner_member ?? "";
    if (!owner || o.requester !== owner) {
      return { kind: "error", reason: `개인 컴퓨터 '${n.id}' 의 잡은 주인(${owner || "?"}) 이름으로만 돈다 — 지금 의뢰자 ${o.requester}` };
    }
    const okBy = o.action === "node_action" ? [owner, ENABLED_BY_DEFAULT] : [owner];
    if (!okBy.includes(o.enabledBy)) {
      return { kind: "error", reason: `개인 컴퓨터 '${n.id}' 의 잡을 주인이 켜지 않았다(켠 사람: ${o.enabledBy || "모름"}) — 주인이 다시 켜야 돈다` };
    }
  } else if (o.action !== "node_action" && !remoteDelegateAllowed(n, o.requester, o.hasLease)) {
    return { kind: "error", reason: `공유 노드 '${n.id}' 에서 ${o.requester} 이름으로 돌 자격이 없다(Claude 셋업토큰 없음 · 하네스가 claude 가 아님)` };
  }
  if (o.harnesses && !o.harnesses.includes(o.harness)) {
    return { kind: "error", reason: `노드 '${n.id}' 는 하네스 ${o.harness || "(비어 있음)"} 를 띄울 수 없다(선언: ${o.harnesses.join(", ") || "없음"})` };
  }
  if (!o.online) {
    return o.runOnce
      ? { kind: "defer", reason: `노드 '${n.id}' 가 오프라인 — 1회성 잡이라 켜질 때까지 기다린다` }
      : { kind: "skip", reason: "node offline" };
  }
  return { kind: "run", requester: o.requester };
}
