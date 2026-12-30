// 가져오기의 AI 세션 — 연결을 맡길 세션을 연다(#5999 · 2026-12-12 상민 «리브는 제품에서 사라졌다»).
//
//  가져오기 화면(apps/builtin/connect/ui/app.ts)은 앱 연결을 AI 세션에 맡긴다 — 그 AI 가 옆 브라우저를 조작하고, 사람은 로그인만 한다.
//   종전엔 그 세션이 «리브 세션»(사람마다 하나 · 좌표 liv_profile.liv_session — me_liv_open)이었다. 리브가 제품에서 걷힌 뒤에도 좌표는
//   남아 있어, 좌표의 세션이 멈춰 있으면(회수 · 오래전 세션) 서버는 말을 넣지 못하고(delivered:false) 화면은 그 말을 **숨은** 대화창
//   입력칸에 넣어 둔 채 «리니어 가져오는 중 — AI가 하고 있어요» 를 띄웠다. 아무도 [보내기]를 누르지 않으니 영영 돌지 않았다
//   (2026-12-12 상민 실측 — 9월에 열린 리브 세션 box-sangmin-yoon-6f55bc80 · restorable). 처음 한 번은 새로 열리니 되지만, 그 세션이
//   회수된 뒤의 두 번째 가져오기부터는 누구에게나 같은 일이 난다.
//
//  그래서 가져오기는 리브 좌표를 읽지도 쓰지도 않는다:
//   · 화면이 이번 차례의 세션(session_id)을 주면 그 세션에 넣는다.
//   · 안 주면 이 사람이 최근에 연 가져오기 세션(게이트웨이 메모리)에 넣는다 — 단추를 두 번 누르거나 탭을 오가도 세션이 둘 서지 않게.
//   · 그 세션이 멈췄거나 없으면(받는 쪽이 stopped · 404) 새로 연다 — 그 말이 첫 지시다(created:true).
//   · 멈춤 밖의 실패(그 컴퓨터가 답하지 않음 · 권한 · 서버 고장)는 던진다 — 화면이 «시작하지 못했어요» 를 말한다.
//     넣지 못한 말을 넣은 척하지 않는다(delivered:false 를 돌려주지 않는다).
//  새 세션은 리브 세션과 같은 문(openLivSession — 로그인한 AI · 오토모드 · 첫 지시는 아웃박스)으로 열되 리브 좌표로 적지 않는다.
//
//  실행 컴퓨터를 지정했다면 그대로 따른다. 자동일 때는 로그인된 내 컴퓨터 중 연결을 누른 컴퓨터가 먼저다.
//  브라우저를 띄울 위치와 AI 를 실행할 위치는 별개다. 이번 차례에 이미 보낸 세션은 명시적으로 재시도할 때만 갈아탄다.
//
//  (2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») 도우미는 사람마다 하나라, 화면이 새 칸(다른 앱)을 맡길 때 그 세션에는
//   앞 일이 걸어 둔 물음(«이번에 연결할 RDS 는 어느 것인가요?»)이 열린 채 남아 있다 — 조테로 창 아래에 그 물음이 그대로 떴다. 화면이 clear_asks 를 주면
//   **말을 넣기 전에** 그 세션의 열린 물음을 내린다(canceled). 넣은 뒤엔 새 말을 받은 AI 가 새로 건 물음과 가를 수 없어서다.

import { z } from "zod";
import type { Capability } from "../types.js";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { restRead } from "./shared.js";
import { livInstruction, livSessionHref, markWelcomeSession, pickLivHarness } from "./liv-chat.js";
import { currentTenant } from "../../org/tenant-context.js";
import { logger } from "../../log.js";
import { CONNECT_HELPER_LABEL } from "../../sessions/connect-helper.js";   // #5999 — 대기 알림이 같은 이름으로 알아본다
import { closeMyHelper, helperGate, noteHelperSent, type MyHelperClose } from "../../sessions/connect-helper-close.js";   // #5999 — 연결이 끝나면 닫는다
//  (상민 2026-12-17) 창이 맡긴 칸 · 도우미가 알린 칸의 끝 · 턴 끝 판정 — 머리말은 sessions/connect-step.ts
import {
  cleanStep, connectHoldReason, connectTurnVerdict, dropStep, noteStepEnded, noteStepSent, sameStepApp, stepKey, stepStateOf, STEP_WHY_MAX,
  type StepOutcome,
} from "../../sessions/connect-step.js";
import { handoffWaiting } from "../../sessions/handoff-wait.js";
import type { CapabilityCtx } from "../types.js";

/**
 * 가져오기 세션의 이름 — 사람마다 하나인 «연결 도우미»(#5999 · 2026-12-12 상민 «연결 하나당 세션 하나씩 뜨기보다 연결 돕는 에이전트 하나»).
 *  세션이 멈춰 새로 열어도 같은 도우미다 — 자리는 사람별 기록(liv_profile.connect_helper)에 남고, 세션 목록이 그 세션들에 «도우미» 표시를 달아
 *  사이드바에서 뺀다(가져오기 창이 그 창이다).
 */
export const CONNECT_RUN_LABEL = CONNECT_HELPER_LABEL;
/** 도우미 자리에 남기는 세션 수(지금 것 + 지난 것) — 지난 도우미 세션도 사이드바에 다시 서지 않게. */
export const CONNECT_HELPER_KEEP = 10;

/** (순수) 도우미 자리를 새 세션으로 — 지금 것을 맨 앞에, 겹치면 하나로, CONNECT_HELPER_KEEP 개까지. */
export function nextHelperRef(
  cur: { ids?: readonly string[] | null } | null | undefined, id: string, node: string, at: string,
): { id: string; node: string; at: string; ids: string[] } {
  const ids = [id, ...((cur?.ids ?? []).filter((x) => !!x && x !== id))].slice(0, CONNECT_HELPER_KEEP);
  return { id, node, at, ids };
}


/** 화면이 주는 세션 id · 노드 id 의 꼴 — 박스 세션(box-…) · 노드 세션 · 노드. 값은 넣기 통로 · 노드 판정이 다시 본다(주인 · 생사). */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** «실행 컴퓨터» 설정값 중 «늘 중앙» — 화면 run-prefs 의 NODE_CENTRAL 과 같은 값. '' = 자동 · 그 밖 = 노드 id. */
export const PLACE_CENTRAL = "central";

/** 기억한 세션의 컴퓨터를 모른다(화면이 준 세션에 넣었다) — 어떤 자리('' · 노드 id)와도 같지 않다. */
export const NODE_UNKNOWN = "?";

/** 가져오기 세션을 띄울 후보 컴퓨터 — 이 사람이 쓸 수 있는 것(내 것 · 공유)만. 세션 호스트 · 게이트웨이 자신 · 꺼 둔 노드는 빠진 채로 온다. */
export interface PlaceNode {
  id: string; name: string;
  /** 내 소유인가(공유 여부와 따로 — 내 노드를 관리자가 공유로 지정할 수 있다). */
  mine: boolean;
  online: boolean;
  /** 그 컴퓨터에서 지금 도는 세션 수 — 내 컴퓨터끼리 동률일 때 «내가 실제로 쓰는 곳». */
  sessions: number;
  /** 지금 연결이 붙은 시각(ms) — 꺼져 있으면 null. */
  connectedAt: number | null;
  /** 그 컴퓨터가 띄울 수 있는 하네스(노드가 보고한 것 · 미보고면 기준선). */
  harnesses: readonly string[];
  /** (#6237) 그 컴퓨터의 AI 로그인 표(노드 보고 — 하네스 키 → 참 · 거짓, 없는 키 = 모름). null · 생략 = 구 번들(모름). */
  logins?: Readonly<Record<string, boolean>> | null;
  /** #6707 — 내 컴퓨터 안의 격리 실행. hostNode = 그것이 들어 있는, 직접 도는 컴퓨터. */
  guest?: boolean;
  hostNode?: string | null;
  /** 준비해 쓴 격리 실행이고 사람이 꺼 두지 않았다. 지금 못 쓰더라도 말없이 직접 실행으로 바꾸지 않는다. */
  kept?: boolean;
}

/** 정한 자리 — nodeId '' 면 중앙. fellBack = 설정값의 컴퓨터를 못 써서 규칙으로 돌아왔다(왜). */
export interface ConnectPlace {
  nodeId: string; nodeName: string | null; node: PlaceNode | null;
  fellBack: { id: string; why: "offline" | "gone" | "no-ai" | "resting"; name?: string } | null;
  /** 컴퓨터 목록을 못 읽어 자리를 모른다 — 중앙으로 열되, 기억한 세션은 «다른 자리» 로 가르지 않는다(격리 리뷰 2026-12-12). */
  unknown?: boolean;
}

const aiHarnessesOf = (n: PlaceNode): string[] => n.harnesses.filter((k) => !!k && k !== "shell");
/** (#6237) 그 컴퓨터에서 그 AI 가 로그인돼 있나 — 표가 없거나 그 AI 를 잴 줄 모르면 null(모름). */
const loginOn = (n: PlaceNode, k: string): boolean | null => (n.logins && typeof n.logins[k] === "boolean" ? n.logins[k] : null);
/** (#6237) 내 컴퓨터에 로그인됐거나 모르는 AI 가 하나라도 있나 — 깔린 AI 가 모두 «로그인 전» 이라고 알린 컴퓨터만 거짓. */
const readyAi = (n: PlaceNode): boolean => aiHarnessesOf(n).some((k) => loginOn(n, k) !== false);
/**
 * 이 컴퓨터에서 열 도우미를 맡을 격리 실행(#6707 상민 2026-12-23 — 앱과 웹에서 여는 세션은 격리 실행이 기본이다. 화면 run-prefs sandboxOf).
 *  도우미는 로그인을 물을 자리가 없으므로 AI 로그인이 확인된 것만 본다. 없으면 종전대로 직접 실행이다.
 *  준비해 둔 것을 잠깐 못 쓰는 때(앱을 껐다 등)에도 그것을 돌려준다. 그때는 직접 실행으로 바꾸지 않는다.
 */
const insideOf = (nodes: readonly PlaceNode[], n: PlaceNode): PlaceNode | undefined => {
  const inside = n.mine && !n.guest ? nodes.filter((g) => !!g.guest && g.mine && (g.online || !!g.kept) && g.hostNode === n.id && aiHarnessesOf(g).some((k) => loginOn(g, k) === true)) : [];
  return inside.find((g) => g.online) ?? inside[0];
};

/**
 * (순수) 연결을 맡길 컴퓨터를 정한다. localNode 는 데스크톱이 알린 힌트여서 내 컴퓨터 중에서만 쓴다.
 *  'central' → 중앙. 노드 id → 그 노드가 켜져 있고 AI 를 띄울 수 있으면 그것, 아니면 규칙으로 돌아오고 까닭을 남긴다.
 *  자동: 로그인 확인 → 모름 순으로 내 컴퓨터를 고른다. 같은 조건에서는 이 컴퓨터 → 세션 수 → 최근 접속 순서다.
 *  고른 컴퓨터에 격리 실행이 있으면 거기서 연다. direct 는 사람이 직접 실행을 골랐다는 뜻이다(#6707).
 *  그것을 지금 쓸 수 없으면 내 다른 컴퓨터나 중앙에서 열고 까닭(resting)을 남긴다. 공유 컴퓨터로 새지 않는다.
 */
export function chooseConnectPlace(nodes: readonly PlaceNode[], pref: string, localNode = "", direct = false): ConnectPlace {
  const central: ConnectPlace = { nodeId: "", nodeName: null, node: null, fellBack: null };
  if (pref === PLACE_CENTRAL) return central;
  const usableNode = (n: PlaceNode): boolean => n.online && aiHarnessesOf(n).length > 0;
  let fellBack: ConnectPlace["fellBack"] = null;
  if (pref) {
    const asked = nodes.find((x) => x.id === pref), n = asked && !direct ? insideOf(nodes, asked) ?? asked : asked;
    if (n && usableNode(n)) return { nodeId: n.id, nodeName: n.name, node: n, fellBack: null };
    fellBack = { id: pref, why: !n ? "gone" : !n.online ? "offline" : "no-ai" };
  }
  const rank = (n: PlaceNode): number => (n.mine ? 1 : 0);
  //  (#6237) AI 가 로그인된(또는 모르는) 내 컴퓨터가 있으면 그 가운데서 고른다 — 깔린 AI 가 모두 로그인 전인 PC 에서 열면 도우미가 로그인 화면에서 멈춘다.
  //   그런 내 컴퓨터가 없으면 종전 규칙 그대로다(내 것 먼저 — 그 다음 nodeHarnessFor 가 중앙으로 돌릴지 정한다. 공유 컴퓨터로 새지 않는다).
  const resting = nodes.map((n) => (usableNode(n) ? insideOf(nodes, n) : undefined)).find((g) => g && !g.online);
  const local = (n: PlaceNode): number => Number(n.mine && !!localNode && (n.id === localNode || n.hostNode === localNode));
  const load = (n: PlaceNode): number => n.sessions + (n.guest ? nodes.find((h) => !h.guest && h.id === n.hostNode)?.sessions ?? 0 : 0);
  const pick = (pool: PlaceNode[]): PlaceNode | undefined => {
    const mineReady = pool.filter((n) => n.mine && readyAi(n));
    const loggedIn = mineReady.filter((n) => aiHarnessesOf(n).some((k) => loginOn(n, k) === true));
    const candidates = loggedIn.length ? loggedIn : mineReady.length ? mineReady : pool;
    return candidates.slice().sort((a, b) =>
      rank(b) - rank(a)
      || local(b) - local(a)
      || (rank(a) === 1 ? load(b) - load(a) : 0)
      || (b.connectedAt ?? 0) - (a.connectedAt ?? 0))[0];
  };
  const pool = nodes.filter((n) => usableNode(n) && !insideOf(nodes, n) && (!resting || n.mine)), best = pick(pool);
  if (!fellBack && resting && pick([...pool, resting]) === resting) fellBack = { id: resting.id, name: `${nodes.find((h) => h.id === resting.hostNode)?.name ?? resting.name} (격리 실행)`, why: "resting" };
  return best ? { nodeId: best.id, nodeName: best.name, node: best, fellBack } : { ...central, fellBack };
}

/**
 * (순수) 노드에서 띄울 하네스. null 이면 부르는 쪽이 중앙으로 돌아간다(격리 리뷰 2026-12-12).
 *  · 공유 컴퓨터 — 이 사람이 (중앙에) 로그인한 순서대로 그 노드가 띄울 수 있는 첫째, 없으면 null(거기엔 내 자격이 없어 로그인에서 멈춘다 —
 *    node-access #1101, 멈춤 감시가 5분쯤 뒤에 죽인다).
 *  · 내 컴퓨터(#6237) — 그 PC 의 평소 로그인으로 돈다(#1541). 그래서 **그 PC 에 로그인된 AI** 가 먼저다(중앙 로그인 순서 → PC 순서).
 *    없으면 로그인을 모르는 AI(구 번들 · 잴 줄 모름)를 종전 규칙으로(중앙 로그인 순서 → PC 의 첫 AI).
 *    깔린 AI 가 모두 로그인 전이면: 중앙에 로그인한 AI 가 있으면 null(중앙에서 연다 — 바로 된다), 없으면 PC 의 첫 AI(세션 안에서 로그인을 묻는다).
 */
export function nodeHarnessFor(n: PlaceNode, usable: readonly string[], preferred = ""): string | null {
  const ai = aiHarnessesOf(n);
  const order = [...new Set([...usable.filter((k) => k !== "shell" && ai.includes(k)), ...ai])];
  if (!n.mine) return order.find((k) => usable.includes(k)) ?? null;
  // 새 세션에서 마지막으로 고른 AI 는 이 컴퓨터에서 로그인이 확인된 경우에만 앞세운다.
  if (ai.includes(preferred) && loginOn(n, preferred) === true) return preferred;
  const ok = order.find((k) => loginOn(n, k) === true);
  if (ok) return ok;
  const unknown = order.find((k) => loginOn(n, k) === null);
  if (unknown) return unknown;
  return usable.some((k) => k !== "shell") ? null : (ai[0] ?? null);
}

/** 최근에 연 가져오기 세션을 기억하는 시간 — 그 사이 다시 맡기면 같은 세션에 넣는다(멈췄으면 새로 연다). */
export const CONNECT_RUN_MEMO_MS = 12 * 60 * 60_000;

export type ConnectRunResult =
  | { ai: false; reason: "ai-not-connected" }
  | {
    ai: true; session_id: string; href: string;
    /** true — 이번에 새로 열었다(그 말이 첫 지시) · false — 있던 세션에 넣었다. 어느 쪽이든 말은 들어갔다. */
    created: boolean;
    harness?: string; session?: unknown; initialPrompt?: string;
    /** 멈춰 있어(또는 다른 컴퓨터에 있어) 갈음한 세션(있으면) — 화면이 옛 세션의 칸을 걷는 데 쓴다. */
    replaced?: string;
    /** 새로 연 세션이 도는 컴퓨터 — null 이면 중앙. 있던 세션에 넣었으면 없다. */
    node?: { id: string; name: string | null } | null;
    /** «실행 컴퓨터» 설정값의 컴퓨터를 못 써서 규칙으로 돌아왔다 — 화면이 그 사실을 말할 수 있게. */
    node_fell_back?: ConnectPlace["fellBack"] & object;
    /** clear_asks 로 내린 앞 일의 물음 id(있으면) — 화면이 그 물음 카드를 곧바로 걷는다(다시 읽기를 기다리지 않는다). */
    canceled_asks?: string[];
  };

/** 의존(시험 seam) — 실제 구현은 아래 realDeps. */
export interface ConnectRunDeps {
  /** 떠 있는 세션에 말을 넣는다(사람이 보낸 것과 같은 통로 — 주인 · 생사 판정 포함). 못 넣으면 던진다. */
  deliver: (sessionId: string, userId: string, text: string) => Promise<unknown>;
  /** 새 가져오기 세션을 그 말을 첫 지시로 연다(리브 좌표로 적지 않는다). nodeId '' = 중앙. */
  open: (user: LivelyUser, text: string, harness: string, nodeId: string) => Promise<{ session_id: string; harness: string; session?: unknown }>;
  /** 이 사람이 쓸 수 있는 컴퓨터(내 것 · 공유 — 세션 호스트 · 게이트웨이 자신 · 꺼 둔 노드 제외). */
  nodes: (userId: string) => Promise<PlaceNode[]>;
  /** 이 사람이 로그인한 하네스(순서 그대로). */
  usable: (userId: string) => Promise<string[]>;
  /** 세션으로 띄울 수 있는 하네스. */
  launchable: () => Promise<readonly string[]>;
  /** 연결 도우미 자리(사람별 기록 — 게이트웨이가 다시 떠도 남는다). 기억(memo)이 비었을 때 읽고, 새로 열면 적는다. */
  helper: {
    get: (userId: string) => Promise<{ id: string; node: string } | null>;
    put: (userId: string, id: string, node: string) => Promise<void>;
  };
  /** 최근에 연 가져오기 세션 기억(열쇠 = 워크스페이스 | 사람) — 그 세션이 도는 컴퓨터(nodeOf — '' 중앙)도 함께. */
  memo: { get(key: string): string | null; nodeOf(key: string): string | null; set(key: string, id: string, node?: string): void; drop(key: string): void };
  /** 그 세션에 걸린 이 사람의 열린 물음을 내린다(clear_asks) — 내린 id. 물음을 보던 화면에도 알린다. */
  asks: { cancel: (userId: string, sessionId: string) => Promise<string[]> };
  /** 워크스페이스 열쇠 — 게이트웨이 한 프로세스가 여러 워크스페이스를 받는다. */
  tenant: () => string;
}

/**
 * (순수) 넣기 실패가 «그 세션이 멈췄거나 없다» 인가 — 그때만 새로 연다. 넣기 통로(deliverPromptForMember)는 멈춘 세션에
 *  409 { stopped:true } 를, 못 붙는(없는 · 남의) 세션에 404 를 던진다. 그 밖(409 stopped:false = 그 컴퓨터가 답하지 않음 · 403 · 5xx)은 아니다.
 */
export function stoppedOrGone(e: unknown): boolean {
  if (!(e instanceof HttpError)) return false;
  if (e.status === 404) return true;
  return e.status === 409 && e.body?.stopped === true;
}

/** (순수) 최근 세션 기억 — 열쇠마다 id 와 적은 시각. 오래된 것은 읽을 때 걷는다. */
export function connectRunMemo(now: () => number = Date.now, ttl: number = CONNECT_RUN_MEMO_MS): ConnectRunDeps["memo"] {
  const at = new Map<string, { id: string; node: string; t: number }>();
  const live = (key: string) => {
    const v = at.get(key);
    if (!v) return null;
    if (now() - v.t >= ttl) { at.delete(key); return null; }
    return v;
  };
  return {
    get: (key) => live(key)?.id ?? null,
    nodeOf: (key) => live(key)?.node ?? null,
    set: (key, id, node = "") => { at.set(key, { id, node, t: now() }); },
    drop: (key) => { at.delete(key); },
  };
}

/**
 * 같은 사람의 가져오기 세션 열기를 한 줄로 — 두 요청이 겹쳐도 세션이 둘 서지 않게(뒤 요청은 앞이 연 세션에 넣는다).
 *  (#5999 · 2026-12-14) 도우미 닫기(문 me_connect_close · 조용한 도우미 정비)와 **같은 줄**이다(sessions/connect-helper-close.ts helperGate) —
 *  맡기는 사이에 닫히거나, 닫는 사이에 맡겨지지 않게.
 */
const opening = helperGate;

/**
 * 가져오기에 일 맡기기 — 판정 순서: 말 검사 → (맡길 세션: 화면이 준 것 → 기억한 것) 에 넣기 → 멈췄거나 없으면 새로 열기.
 *  말은 text 로 주거나 job 으로 고른다(job 은 connect 하나 — 앱을 정하지 않은 «가져오기 도와줘»).
 */
export async function openConnectRun(
  user: LivelyUser,
  input: { text?: unknown; job?: unknown; session_id?: unknown; node?: unknown; direct?: unknown; local_node?: unknown; preferred_ai?: unknown; retry_with?: unknown; clear_asks?: unknown; step?: unknown } | null | undefined,
  d: ConnectRunDeps,
): Promise<ConnectRunResult> {
  const userId = String(user?.userId ?? "");
  if (!userId) throw new HttpError(401, "인증이 필요합니다");
  const hasText = input?.text !== undefined && input?.text !== null;
  const job = input?.job === undefined || input?.job === null || input?.job === "" ? "connect" : String(input.job);
  if (!hasText && job !== "connect") throw new HttpError(400, `가져오기가 맡는 일이 아닙니다: ${job}`);
  const text = livInstruction(hasText ? { text: input!.text } : { job: "connect" });
  const askedRaw = input?.session_id;
  const asked = typeof askedRaw === "string" ? askedRaw.trim() : "";
  if (askedRaw !== undefined && askedRaw !== null && askedRaw !== "" && !SESSION_ID_RE.test(asked)) {
    throw new HttpError(400, "session_id 꼴이 아닙니다");
  }
  const localNode = typeof input?.local_node === "string" ? input.local_node : "", direct = input?.direct === true;
  const preferred = typeof input?.preferred_ai === "string" ? input.preferred_ai : "";
  const retry = input?.retry_with === "codex";
  if (input?.retry_with !== undefined && (!retry || !asked)) throw new HttpError(400, "다시 시도할 세션과 AI를 확인해 주세요.");
  const clear = input?.clear_asks === true;
  const prefRaw = input?.node;
  const pref = typeof prefRaw === "string" ? prefRaw.trim() : "";
  if (prefRaw !== undefined && prefRaw !== null && prefRaw !== "" && (typeof prefRaw !== "string" || (pref !== PLACE_CENTRAL && !SESSION_ID_RE.test(pref)))) {
    throw new HttpError(400, "node 꼴이 아닙니다 — '' (자동) · 'central' · 노드 id");
  }
  //  (상민 2026-12-17) 차례 있는 연결의 한 칸이면 화면이 그 칸 이름과 남은 칸 이름을 준다 — 넣은 세션에 «지금 칸» 으로 적는다(connect-step.ts).
  //   차례 없는 연결(말 걸기 · [ChatGPT 로 연결])은 주지 않는다 — 그 세션의 턴은 붙들지 않는다.
  const step = cleanStep(input?.step);
  const key = `${d.tenant()}|${userId}`;
  //   차례 없는 말이 들어간 세션은 그 칸에서 벗어났다 — 남은 칸을 걷는다(격리 리뷰 2026-12-17: 걷지 않으면 그 말을 하는 턴의 끝을 훅이 지난 칸으로 붙든다).
  const sentStep = (sid: string): void => {
    const k = stepKey(d.tenant(), userId, sid);
    if (step) noteStepSent(k, step); else dropStep(k);
  };
  return await opening.run(key, async () => {
    //  자리는 한 번만 정한다(노드 목록 한 번) — 기억한 세션을 가를 때 · 새로 열 때 같은 답을 쓴다.
    let placeP: Promise<ConnectPlace> | null = null;
    const place = (): Promise<ConnectPlace> =>
      (placeP ??= d.nodes(userId).then((nodes) => {
        // 재시도는 로그인된 내 코덱스만 허용한다. 자동에서 내 PC에 없으면 중앙을 확인하고, 고정한 컴퓨터는 바꾸지 않는다.
        if (retry) {
          const ready = nodes.filter((n) => n.mine && (n.online || !!n.kept) && n.harnesses.includes("codex") && loginOn(n, "codex") === true);
          const at = chooseConnectPlace(ready, pref, localNode, direct);
          if (pref && pref !== PLACE_CENTRAL && (!at.node || at.fellBack)) {
            throw new HttpError(409, "실행할 컴퓨터에서 코덱스 로그인을 확인해 주세요.");
          }
          return at;
        }
        return chooseConnectPlace(nodes, pref, localNode, direct);
      }, (err) => {
        if (retry) throw new HttpError(503, "컴퓨터 연결 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
        logger.warn({ err, member: userId }, "가져오기 — 컴퓨터 목록을 못 읽어 중앙으로 정한다(기억한 세션은 그대로 둔다)");
        return { ...chooseConnectPlace([], ""), unknown: true };
      }));
    let replaced: string | undefined;
    let remembered = d.memo.get(key);
    //  (#5999) 기억이 비었으면(게이트웨이가 다시 떴다 · 12시간이 지났다) 도우미 자리에서 잇는다 — 사람에게 도우미는 하나다.
    if (!remembered) {
      const h = await d.helper.get(userId).catch((err) => { logger.warn({ err, member: userId }, "가져오기 — 도우미 자리를 못 읽음(새로 열 수 있다)"); return null; });
      if (h?.id) { d.memo.set(key, h.id, h.node ?? ""); remembered = h.id; }
    }
    // 같은 오류 창에서 두 번 눌러도 새 도우미는 하나다. 새 세션이 열리기 전까지 원래 자리를 유지한다.
    if (retry) {
      if (asked !== remembered) throw new HttpError(409, "이미 다른 연결을 시작했습니다. 가져오기 화면을 다시 열어 주세요.");
      replaced = asked;
    }
    //  기억한 세션이 지금 고른 자리와 다른 컴퓨터에 있으면 넣지 않는다(상민 2026-12-12). 화면이 준 이번 차례의 세션은 그대로 잇는다.
    //   자리를 모르면(목록 실패) 가르지 않는다 — 잠깐의 목록 실패로 내 컴퓨터의 세션을 버리고 중앙(로그인이 풀린 자리)에서 새로 열지 않게.
    if (remembered && remembered !== asked && !(await place()).unknown && (d.memo.nodeOf(key) ?? "") !== (await place()).nodeId) {
      logger.info({ member: userId, session: remembered, at: d.memo.nodeOf(key) || "central", want: (await place()).nodeId || "central" },
        "가져오기 — 기억한 세션이 다른 컴퓨터에 있어 새로 연다");
      d.memo.drop(key);
      replaced = remembered;
      remembered = null;
    }
    const tries = retry ? [] : [...new Set([asked, remembered].filter((x): x is string => !!x))];
    //  (2026-12-17) 내린 앞 일의 물음(clear_asks) — 멈춘 세션의 것도 함께 내린다(새 세션으로 갈음되면 그 물음은 답할 곳이 없다).
    const dropped: string[] = [];
    const dropAsks = async (sid: string): Promise<void> => {
      if (!clear) return;
      try { dropped.push(...await d.asks.cancel(userId, sid)); }
      catch (err) { logger.warn({ err, member: userId, session: sid }, "가져오기 — 앞 일의 물음을 내리지 못함(비치명 — 말은 그대로 맡긴다)"); }
    };
    const withDropped = (): { canceled_asks?: string[] } => (dropped.length ? { canceled_asks: dropped.slice() } : {});
    for (const sid of tries) {
      try {
        //  말을 넣기 **전에** 내린다 — 넣은 뒤엔 새 말을 받은 AI 가 새로 건 물음까지 내릴 수 있다(머리말).
        await dropAsks(sid);
        await d.deliver(sid, userId, text);
        //  기억을 새로 적는다(시각 갱신). 기억한 그 세션이면 자리도 그대로 · 화면이 준 다른 세션이면 «모르는 자리»(NODE_UNKNOWN) — 어느
        //   컴퓨터인지 여기서 모르니, 다음에 화면이 세션을 안 주면 거기 넣지 않고 지금 규칙의 자리에서 새로 연다(엉뚱한 곳에 넣는 것보다 낫다).
        d.memo.set(key, sid, sid === remembered ? (d.memo.nodeOf(key) ?? "") : NODE_UNKNOWN);
        noteHelperSent(key, sid);   // (#5999) 방금 맡겼다 — 닫기가 이 직후엔 물러난다
        sentStep(sid);
        return { ai: true, session_id: sid, href: livSessionHref(sid), created: false, ...withDropped() };
      } catch (e) {
        if (!stoppedOrGone(e)) throw e;
        if (remembered === sid) d.memo.drop(key);
        replaced = replaced ?? sid;
        logger.info({ member: userId, session: sid }, "가져오기 세션이 멈췄거나 없어 새로 연다");
      }
    }
    const [usable, launchable, at] = await Promise.all([d.usable(userId).catch(() => [] as string[]), d.launchable(), place()]);
    //  노드면 그 컴퓨터가 띄울 수 있는 하네스(이 사람이 로그인한 순서 → 내 PC 면 그 PC 의 첫 AI) · 중앙이면 로그인한 것 가운데 띄울 수 있는 첫째.
    //   공유 컴퓨터에 내 로그인이 없으면(null) 중앙으로 돌아간다 — 거기서 열면 로그인에서 멈춘다.
    const centralHarness = (): string | null => pickLivHarness(retry ? usable.filter((k) => k === "codex") : usable, launchable);
    let nodeId = at.nodeId, nodeName = at.nodeName;
    let harness = at.node ? nodeHarnessFor(at.node, usable, retry ? "codex" : preferred) : null;
    if (!harness) {
      if (at.node) logger.info({ member: userId, node: at.nodeId }, "가져오기 — 공유 컴퓨터에 내 AI 로그인이 없어 중앙에서 연다");
      nodeId = ""; nodeName = null; harness = centralHarness();
    }
    if (retry && harness !== "codex") throw new HttpError(409, "실행할 컴퓨터에서 코덱스 로그인을 확인해 주세요.");
    if (!harness) return { ai: false, reason: "ai-not-connected" };
    //  세션을 못 연 이유를 사람에게 그대로 말한다(#4032 — 500 «internal_error» 로 뭉개지면 원인을 못 찾는다).
    const failed = (e: unknown): never => {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, `가져오기를 시작하지 못했습니다. (${(e as Error)?.message ?? e})`, { cause: e });
    };
    let made: { session_id: string; harness: string; session?: unknown };
    try {
      made = await d.open(user, text, harness, nodeId);
    } catch (e) {
      //  목록과 여는 순간 사이에 그 컴퓨터가 꺼졌다(관문 404 · 409) — 중앙에서 한 번 더 연다(격리 리뷰 2026-12-12). 그 밖은 그대로 말한다.
      const fallback = !retry && nodeId && e instanceof HttpError && (e.status === 404 || e.status === 409) ? centralHarness() : null;
      if (!fallback) failed(e);
      logger.warn({ member: userId, node: nodeId, err: (e as Error)?.message }, "가져오기 — 고른 컴퓨터에서 열지 못해 중앙에서 연다");
      nodeId = ""; nodeName = null; harness = fallback!;
      try { made = await d.open(user, text, harness, ""); } catch (e2) { failed(e2); }
    }
    d.memo.set(key, made!.session_id, nodeId);
    noteHelperSent(key, made!.session_id);   // (#5999) 새로 연 세션은 목록에 오르기 전이다 — 닫기가 «없는 세션» 으로 읽지 않게
    sentStep(made!.session_id);
    //  도우미 자리를 새 세션으로 — 실패해도 맡기기는 끝났다(다음엔 기억에서 잇는다).
    await d.helper.put(userId, made!.session_id, nodeId).catch((err) => logger.warn({ err, member: userId }, "가져오기 — 도우미 자리를 못 적음(비치명)"));
    return {
      ai: true, session_id: made!.session_id, href: livSessionHref(made!.session_id), created: true,
      harness: made!.harness, session: made!.session, initialPrompt: text, ...(replaced ? { replaced } : {}),
      node: nodeId ? { id: nodeId, name: nodeName } : null,
      ...(at.fellBack ? { node_fell_back: at.fellBack } : {}),
      ...withDropped(),
    };
  });
}

/**
 * (순수) 처음 설정의 2턴(정리 지시)이 묶인 세션이 방금 갈음됐으면 새 세션으로 옮긴 welcome 을 돌려준다 — 아니면 null(그대로 둔다).
 *  2턴은 welcome.session_id 로 간다(org/liv/second-turn.ts). 처음 설정의 첫 칸이 연 세션이 멈춘 뒤 다음 칸이 새 세션을 열면, 묶음이 멈춘 세션에
 *  남아 2턴이 거기로 가려 한다(격리 리뷰 2026-12-12). 이미 2턴이 나갔으면(distill_at) 옮기지 않는다.
 */
export function welcomeRebindOf<W extends { flow?: string | null; session_id?: string | null; distill_at?: string | null }>(
  w: W | null | undefined, replaced: string | null | undefined, next: string | null | undefined,
): W | null {
  if (!w || !replaced || !next || replaced === next) return null;
  if (w.flow !== "connect" || w.distill_at || w.session_id !== replaced) return null;
  return { ...w, session_id: next };
}

/** 처음 설정 2턴의 묶음을 갈음된 세션에서 새 세션으로 옮긴다(welcomeRebindOf). 실패해도 맡기기는 끝났다(비치명 — 로그만). */
async function rebindWelcomeSession(userId: string, replaced: string, next: string): Promise<void> {
  try {
    const { getLivProfile, appendLivProfile } = await import("../../org/store.js");
    const w = welcomeRebindOf((await getLivProfile(userId))?.welcome, replaced, next);
    if (w) await appendLivProfile(userId, { welcome: w });
  } catch (err) {
    logger.warn({ err, member: userId, from: replaced, to: next }, "처음 설정 2턴 묶음을 새 가져오기 세션으로 옮기지 못함(비치명)");
  }
}

/** 가져오기 문이 받는 «도우미 닫기» 의 답 — closed: 닫았다(already = 이미 멈춰 있었다) · 아니면 까닭(why)과 다시 불러 볼 만한가(retry). */
export type ConnectCloseResult =
  | { closed: true; session_id: string; already?: true }
  | { closed: false; session_id: string | null; why: string; retry: boolean };

/** 잠깐 뒤 다시 부르면 닫힐 수 있는 까닭 — 화면이 이 값으로 다시 부를지 정한다(그 밖은 다시 불러도 같다). */
const CLOSE_RETRY_WHYS: ReadonlySet<string> = new Set([
  "unobserved", "working", "handoff", "background", "scheduled", "asking", "ask-open", "queued", "just-sent", "viewing", "view-unknown", "jobs", "jobs-unknown",
  "unseen", "unknown", "failed",
]);

/**
 * (#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨?») 내 연결 도우미를 닫는다 — 가져오기 창이 차례가 다 끝났을 때 부른다.
 *  (2026-12-15) 차례 없는 연결이 조용해졌을 때(30초) · 사람이 그 창을 닫았을 때도 부른다(apps/builtin/connect/ui/app.ts trackQuiet · shutTalk) — 판정은 같다.
 *  **이 사람의 도우미 기록에 든 세션만** 닫는다: session_id 를 줘도 기록에 없으면 403(남의 세션 · 일반 세션을 이 문으로 닫을 수 없다).
 *  일하는 중 · 로그인 넘김 대기 · 물음이 걸림 · 방금 말을 맡김이면 닫지 않고 까닭을 돌려준다(retry). 이미 멈춘 세션은 오류 없이 끝난다(already) —
 *  «없다» 는 확답을 받았을 때만이다(목록에 안 보일 뿐이면 unseen · 다시 부르기).
 *  닫아도 도우미 기록은 그대로다 — 그 세션은 세션 목록 · 기록 목록에서 계속 «도우미» 로 표시되고, 다음 맡기기가 새 세션을 연다.
 */
export async function closeConnectRun(
  user: LivelyUser,
  input: { session_id?: unknown } | null | undefined,
  d: { close: (userId: string, sessionId: string | null, key: string) => Promise<MyHelperClose>; tenant: () => string },
): Promise<ConnectCloseResult> {
  const userId = String(user?.userId ?? "");
  if (!userId) throw new HttpError(401, "인증이 필요합니다");
  const askedRaw = input?.session_id;
  const asked = typeof askedRaw === "string" ? askedRaw.trim() : "";
  if (askedRaw !== undefined && askedRaw !== null && askedRaw !== "" && !SESSION_ID_RE.test(asked)) {
    throw new HttpError(400, "session_id 꼴이 아닙니다");
  }
  const r = await d.close(userId, asked || null, `${d.tenant()}|${userId}`);
  if (r.why === "not-helper") throw new HttpError(403, "연결을 돕는 세션이 아닙니다. 여기서는 내 연결을 돕는 세션만 닫을 수 있습니다.");
  //  (상민 2026-12-17) 닫힌 도우미의 «지금 칸» 은 걷는다 — 같은 세션이 다시 쓰여도(이어 하기) 지난 칸으로 턴을 붙들지 않게(격리 리뷰).
  if ((r.closed || r.why === "gone") && r.id) dropStep(stepKey(d.tenant(), userId, r.id));
  if (r.closed) return { closed: true, session_id: r.id };
  if (r.why === "gone") return { closed: true, session_id: r.id, already: true };
  const why = String(r.why ?? "failed");
  return { closed: false, session_id: r.id || null, why, retry: CLOSE_RETRY_WHYS.has(why) };
}

// ── (상민 2026-12-17) 연결 한 칸의 끝 · 턴 끝 판정 — 머리말은 sessions/connect-step.ts ──────────────────────────────

/** 지금 칸을 맡긴 때보다 이만큼 앞에 건 물음도 이 칸의 물음으로 친다 — DB 시각과 게이트웨이 시각의 어긋남 · 맡김이 적히는 사이의 틈. */
export const ASK_SINCE_SLACK_MS = 5_000;
/**
 * (순수) sinceMs 뒤에 건 열린 물음만 센다 — 앞 칸에서 걸어 두고 답을 못 받은 카드가 이 칸의 턴을 «물음이 걸려 있다» 로 풀어 주지 않게(격리 리뷰).
 *  시각을 못 읽은 줄은 센다(모르면 붙들지 않는 쪽으로 틀린다).
 */
export function asksSince(rows: ReadonlyArray<{ created_at: string }>, sinceMs: number): number {
  return rows.filter((a) => { const t = Date.parse(a.created_at); return !Number.isFinite(t) || t >= sinceMs; }).length;
}
/** 칸의 끝 · 턴 판정의 의존(시험 seam) — 실제 구현은 아래 stepDeps. */
export interface ConnectStepDeps {
  tenant: () => string;
  /** 이 세션이 sinceMs 뒤에 건 열린 물음(session_ask_*) 수 — 앞 칸에서 걸어 두고 답을 못 받은 카드는 세지 않는다. 못 읽으면 던진다(부르는 쪽이 «모름» 으로 접는다). */
  openAsks: (member: string, sessionId: string, sinceMs: number) => Promise<number>;
  /** 이 세션이 로그인 넘김을 기다리는 중인가(handoff-wait.ts). */
  handoffWait: (sessionId: string) => boolean;
  /** 세션 안에서 띄운 다른 AI 의 호출인가(#6123 nested-caller) — 그 호출은 바깥 세션의 칸을 끝내지 않는다. */
  foreign?: (sessionId: string, ctx: CapabilityCtx | undefined) => Promise<{ note: string } | null>;
}

/** 받침이 있으면 앞 것, 없으면 뒤 것 — 한글이 아니면(앱 이름이 영어) 뒤 것. «으로/로» 는 ㄹ 받침도 «로» 다. */
function josa(w: string, withJong: string, noJong: string, rieulNo = false): string {
  const c = w.charCodeAt(w.length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return noJong;
  const jong = (c - 0xac00) % 28;
  return jong === 0 || (rieulNo && jong === 8) ? noJong : withJong;
}

/** (순수) 칸을 끝낸 도우미에게 돌려줄 다음 할 일 — 창이 무엇을 하는지(건너뜀 → 다음 앱 · 끝냄 → 상태 확인)와 사람에게 할 말의 크기. */
export function stepEndNext(step: { label: string; left: readonly string[] } | null, outcome: StepOutcome): string {
  if (!step) return "가져오기 창이 차례로 맡긴 연결이 아니어서 창은 따로 넘기지 않습니다. 사람에게 한 줄로 알리고 끝내세요.";
  const name = `«${step.label}»`, next = step.left[0];
  if (outcome === "skipped") {
    return `가져오기 창이 ${name}${josa(step.label, "을", "를")} «건너뜀» 으로 두고 ${next ? `다음 앱 «${next}»${josa(next, "을", "를")} 곧 맡깁니다` : "차례를 마칩니다(남은 앱이 없습니다)"}. `
      + "사람에게 한 줄로 알리고 턴을 끝내세요 — 다음 앱 지시는 새 말로 들어옵니다.";
  }
  return `가져오기 창이 ${name} 연결 상태를 다시 확인하고 ${next ? `다음 앱 «${next}»${josa(next, "으로", "로", true)} 넘어갑니다` : "차례를 마칩니다"}. 결과를 세 줄 이내로 알리고 턴을 끝내세요.`;
}

export interface ConnectStepEndResult {
  ok: true; outcome: StepOutcome;
  /** 끝낸 칸의 이름 — 창이 맡긴 칸이 없으면 null. */
  app: string | null;
  /** 그 뒤에 남은 칸 이름(창이 맡길 때 준 것). */
  left: string[];
  /** 도우미가 다음에 할 일 한 줄. */
  next: string;
  /** 세션 안에서 띄운 다른 AI 의 호출이라 적용하지 않았다. */
  ignored?: true;
}

/**
 * 도우미가 가져오기 창이 맡긴 칸 하나를 끝낸다(session_connect_step) — 판정 순서: 인증 → outcome → 세션(머리글 · 명시) → 안쪽 실행 →
 *  지금 칸과 같은 앱인가(app 을 줬을 때만 — 다르면 409 와 지금 칸) → 끝을 적는다. 창이 그 끝을 읽어 건너뜀이면 다음 칸을 맡긴다(connectTurn).
 */
export async function endConnectStep(
  user: LivelyUser, input: { app?: unknown; outcome?: unknown; why?: unknown; session_id?: unknown } | null | undefined,
  ctx: CapabilityCtx | undefined, d: ConnectStepDeps,
): Promise<ConnectStepEndResult> {
  const userId = String(user?.userId ?? "");
  if (!userId) throw new HttpError(401, "인증이 필요합니다");
  const outcome = input?.outcome;
  if (outcome !== "done" && outcome !== "skipped") throw new HttpError(400, "outcome 은 done(연결을 마쳤다) 또는 skipped(이 앱은 건너뛴다)입니다");
  const asked = typeof input?.session_id === "string" ? input.session_id.trim() : "";
  if (asked && !SESSION_ID_RE.test(asked)) throw new HttpError(400, "session_id 꼴이 아닙니다");
  const sid = asked || String(ctx?.session ?? "").trim();
  if (!sid) throw new HttpError(400, "세션을 특정할 수 없습니다 — 가져오기 창이 맡긴 연결 도우미 세션 안에서 부르세요");
  const foreign = d.foreign ? await d.foreign(sid, ctx) : null;
  if (foreign) return { ok: true, outcome, app: null, left: [], next: foreign.note, ignored: true };
  const app = typeof input?.app === "string" ? input.app.trim() : "";
  //  앱 이름은 꼭 받는다 — 이름 없는 끝은 «어느 칸의 끝» 인지 가를 수 없다. 사람이 먼저 넘겨 창이 다음 칸을 맡긴 뒤에 늦게 온 끝이 다음 칸에 붙는다(격리 리뷰).
  if (!app) throw new HttpError(400, "app 이 필요합니다 — 끝내는 앱의 이름을 가져오기 창의 지시에 적힌 그대로 주세요");
  const key = stepKey(d.tenant(), userId, sid);
  const { step } = stepStateOf(key);
  //  지금 칸이 아닌 앱의 끝 — 사람이 그 칸을 이미 넘겨 창이 다음 칸을 맡긴 뒤다. 그 끝을 지금 칸에 적으면 창이 다음 칸까지 건너뛴다.
  if (step && !sameStepApp(app, step.label)) {
    throw new HttpError(409, `지금 가져오기 창의 차례는 «${step.label}» 입니다 — «${app}» 은(는) 그 이름과 다릅니다. `
      + `${step.label} 을(를) 끝내는 것이면 app:"${step.label}" 로 다시 부르세요. 다른 앱(사람이 이미 넘긴 칸)의 끝이면 알리지 말고 «${step.label}» 지시를 이어서 하세요.`);
  }
  noteStepEnded(key, { outcome, why: typeof input?.why === "string" ? input.why.slice(0, STEP_WHY_MAX) : "" });
  return { ok: true, outcome, app: step?.label ?? null, left: step?.left ?? [], next: stepEndNext(step, outcome) };
}

export interface ConnectTurnResult {
  /** 창이 이 세션에 맡긴 지금 칸 — 없으면 null(가져오기의 칸이 아니다 · 기억이 없다). */
  step: { label: string; left: string[] } | null;
  /** 지금 칸의 끝(도우미가 알렸다) — 없으면 null. */
  ended: { outcome: StepOutcome; why: string; label: string | null; at: number } | null;
  /** 도우미가 이 턴을 이대로 끝내면 안 되나(턴 끝 훅이 붙든다). */
  hold: boolean;
  why: "no-step" | "ended" | "ask-open" | "handoff" | "open-step" | "unknown";
  /** hold 일 때 도우미에게 돌려줄 말. */
  reason?: string;
}

/**
 * 가져오기 칸의 사정(me_connect_turn) — 창은 끝(ended)을 읽어 다음 칸으로 가고, 턴 끝 훅은 hold 를 읽어 턴을 붙든다.
 *  열린 물음 · 넘김 대기는 칸이 열려 있을 때만 잰다. 열린 물음을 못 읽으면 붙들지 않는다(«unknown» — 모르면 붙들지 않는 쪽으로 틀린다).
 *  부른 사람의 칸만 본다(열쇠 = 워크스페이스 | 사람 | 세션) — 남의 세션 id 를 주면 칸이 없다.
 */
export async function connectTurn(user: LivelyUser, input: { session_id?: unknown } | null | undefined, d: ConnectStepDeps): Promise<ConnectTurnResult> {
  const userId = String(user?.userId ?? "");
  if (!userId) throw new HttpError(401, "인증이 필요합니다");
  const sid = typeof input?.session_id === "string" ? input.session_id.trim() : "";
  if (!sid) throw new HttpError(400, "session_id 가 필요합니다");
  if (!SESSION_ID_RE.test(sid)) throw new HttpError(400, "session_id 꼴이 아닙니다");
  const { step, ended } = stepStateOf(stepKey(d.tenant(), userId, sid));
  const out = {
    step: step ? { label: step.label, left: step.left } : null,
    ended: ended ? { outcome: ended.outcome, why: ended.why, label: ended.label, at: ended.at } : null,
  };
  let openAsks = 0, handoffWait = false;
  if (step && !ended) {
    try { openAsks = await d.openAsks(userId, sid, step.at - ASK_SINCE_SLACK_MS); }
    catch (err) {
      logger.warn({ err, member: userId, session: sid }, "가져오기 칸 — 열린 물음을 못 읽어 붙들지 않는다");
      return { ...out, hold: false, why: "unknown" };
    }
    handoffWait = d.handoffWait(sid);
  }
  const v = connectTurnVerdict({ step, ended, openAsks, handoffWait });
  return { ...out, hold: v.hold, why: v.why, ...(v.hold && step ? { reason: connectHoldReason(step) } : {}) };
}

const memo = connectRunMemo();

const realDeps: ConnectRunDeps = {
  deliver: async (sessionId, userId, text) => {
    const { deliverPromptForMember } = await import("../../terminal/deliver-prompt.js");
    return deliverPromptForMember(sessionId, userId, text);
  },
  open: async (user, text, harness, nodeId) => {
    const { openLivSession } = await import("../../org/liv/session.js");
    //  모델은 하네스 기본 그대로 — 리브 대화 등급(sonnet · #6080)은 리브 대화에만. distill 등급이 곧 기본값이다(catalog.livSessionFlags).
    const made = await openLivSession(user, { prompt: text, label: CONNECT_RUN_LABEL, harness, recordAsLiv: false, nodeId, tier: "distill" });
    return { session_id: made.session_id, harness: made.harness, session: made.session };
  },
  nodes: async (userId) => {
    //  /api/ui/nodes?usable=1 과 같은 술어(켜 둔 · 내 것이거나 공유) + 세션을 띄울 대상이 아닌 것(세션 호스트 · 게이트웨이 자신) 제외.
    const [{ listNodes }, { liveNodes, isSelfNode }, { nodeOpenTo }, { nodeHarnesses }, { guestOf, guestStarting, guestWakeable }, { lentAis }] = await Promise.all([
      import("../../node/store.js"), import("../../node/registry.js"), import("../../node/node-access.js"), import("../../node/protocol.js"),
      import("../../node/guest.js"), import("../../ai-accounts/guest-login.js"),
    ]);
    const live = new Map(liveNodes().map((n) => [n.id, n]));
    return Promise.all((await listNodes())
      .filter((n) => n.enabled && !n.session_host && !isSelfNode(n.id) && nodeOpenTo(n, userId))
      .map(async (n) => {
        const lv = live.get(n.id), mine = n.owner_member === userId;
        //  #6707 — 쉬는 격리 실행도 세션을 열면 켜진다. 로그인은 마지막으로 알린 것과 중앙에서 빌려줄 것(#6745)을 본다(terminal/routes runNodesFor 와 같다).
        const guest = guestOf(n.guest), asleep = !lv?.online && (guestWakeable(guest) || (!!n.last_seen && guestStarting(guest)));
        const lent = guest && mine && n.agent_caps?.includes("lendLogin") ? await lentAis(userId, guest.lent) : [];
        return {
          id: n.id, name: n.name, mine, online: !!lv?.online || asleep, ...(guest ? { guest: true, hostNode: n.host_node ?? null, kept: !!n.last_seen && guest.reason !== "disabled" } : {}),
          sessions: lv?.sessions ?? 0, connectedAt: lv?.connectedAt ?? null, harnesses: nodeHarnesses(n.agent_harnesses),
          //  #6237 — 그 PC 의 AI 로그인(연결 중에만 안다)
          logins: !guest ? lv?.logins ?? null : { ...(lv?.online ? lv.logins : guest.logins), ...Object.fromEntries(lent.map((k) => [k, true])) },
        };
      }));
  },
  usable: async (userId) => {
    const { memberUsableHarnesses } = await import("../../terminal/profiles.js");
    return memberUsableHarnesses(userId);
  },
  launchable: async () => {
    const { HARNESSES } = await import("../../terminal/catalog.js");
    return HARNESSES.map((h) => h.key).filter((k) => k !== "shell");
  },
  helper: {
    get: async (userId) => {
      const { getLivProfile } = await import("../../org/store.js");
      const r = (await getLivProfile(userId))?.connect_helper;
      return r && typeof r.id === "string" && r.id ? { id: r.id, node: typeof r.node === "string" ? r.node : "" } : null;
    },
    put: async (userId, id, node) => {
      const { getLivProfile, setConnectHelper } = await import("../../org/store.js");
      const cur = (await getLivProfile(userId))?.connect_helper ?? null;
      await setConnectHelper(userId, nextHelperRef(cur, id, node, new Date().toISOString()));
    },
  },
  memo,
  asks: {
    //  세션 요청 표면(session_ask_status cancel)과 같은 길 — 그 세션의 열린 물음을 내리고, 그 물음을 보던 화면(가져오기 · 세션 곁칸)에 알린다.
    cancel: async (userId, sessionId) => {
      const [{ cancelOpenAsks }, { publishAsk }] = await Promise.all([import("../../asks/store.js"), import("../../asks/notify.js")]);
      const ids = await cancelOpenAsks(userId, sessionId);
      for (const id of ids) publishAsk(userId, { kind: "canceled", id, session: sessionId, ask_kind: "" });
      return ids;
    },
  },
  tenant: () => String(currentTenant()?.id ?? ""),
};

const stepDeps: ConnectStepDeps = {
  tenant: realDeps.tenant,
  openAsks: async (member, sid, sinceMs) => asksSince(await (await import("../../asks/store.js")).listOpenAsks(member, sid), sinceMs),
  handoffWait: (sid) => handoffWaiting(realDeps.tenant(), sid),
  foreign: async (sid, ctx) => (await import("../nested-caller.js")).foreignSessionCaller(sid, ctx),
};

/** 도우미가 칸을 끝내는 도구 — 가져오기 창이 맡긴 연결 도우미만 쓴다(그 밖에서 불러도 적기만 하고 창은 넘기지 않는다). */
const sessionConnectStep: Capability = {
  name: "session_connect_step",
  title: "가져오기 연결 한 칸 끝내기",
  description:
    "가져오기 창이 맡긴 연결 한 칸(앱 하나)을 끝낸다 — 대화가 «라이블리 liv-connect… 스킬로 ○○ 연결해 줘» 로 시작한 연결 도우미에서 쓴다. " +
    "연결을 마쳤으면 outcome:\"done\", 사람이 멈추기 · 건너뛰기를 골랐거나 [못 해요]를 눌렀거나 막혀서 더 진행할 수 없으면 outcome:\"skipped\"(why 에 한 줄). " +
    "창이 이 신호로 그 칸을 «완료 · 건너뜀» 으로 두고 남은 다음 앱을 곧바로 맡긴다 — 부르지 않고 말로만 «멈췄어요» 하고 턴을 끝내면 창은 «확인이 필요해요» 에서 멈춘다. " +
    "app 에는 지시에 적힌 앱 이름을 그대로 준다(지금 차례와 이름이 다르면 409 와 지금 차례의 정확한 이름을 돌려준다). 부른 뒤에는 사람에게 한 줄로 알리고 턴을 끝낸다. " +
    "REST 등가: POST /api/ui/me/connect/step {app, outcome, why?}.",
  scope: null,
  input: {
    app: z.string().describe("끝내는 앱 — 가져오기 창의 지시에 적힌 이름 그대로(예: PostgreSQL · 슬랙). 지금 차례와 이름이 다르면 409 와 정확한 이름을 돌려준다"),
    outcome: z.enum(["done", "skipped"]).describe("done = 이 앱 연결을 마쳤다 · skipped = 이 앱은 건너뛴다(사람이 멈추기를 골랐다 · [못 해요] · 막혀서 더 못 한다)"),
    // ⚠ zod .max() 를 두지 않는다 — 길이는 핸들러가 자른다.
    why: z.string().optional().describe("건너뛰는 까닭 한 줄(예: 데이터베이스가 회사 안에서만 접속을 받는다)"),
    session_id: z.string().optional().describe("대상 세션 — 보통 생략한다(기본 = 이 요청을 보낸 세션 자신)"),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/connect/step"], parse: (req) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => endConnectStep(user, input, ctx, stepDeps),
};

export const connectRunCapabilities: Capability[] = [
  restRead("me_connect_open", "가져오기에 일 맡기기",
    "가져오기 화면이 앱 연결을 AI 세션에 맡긴다 — 이번 차례의 세션(session_id)이나 이 사람이 최근에 연 가져오기 세션이 떠 있으면 그 세션에 말을 넣고" +
    "(created:false), 멈췄거나 없으면 그 말을 첫 지시로 새 세션을 연다(created:true · replaced = 갈음한 세션). 리브 좌표는 쓰지 않는다. " +
    "말은 text 로 주거나 job:connect(앱을 정하지 않은 가져오기). 실행 컴퓨터 설정을 따르며 자동이면 로그인된 내 컴퓨터 중 연결을 누른 곳을 우선한다. " +
    "clear_asks:true 면 말을 넣기 전에 그 세션에 걸린 열린 물음(앞 일의 것)을 내리고 canceled_asks 로 돌려준다. " +
    "로그인한 AI 가 없으면 열지 않고 ai:false. 넣지 못했으면(멈춤 밖의 실패) 던진다.",
    [{ method: "POST", paths: ["/api/ui/me/connect/open"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const r = await openConnectRun(user, input, realDeps);
      if (input?.from === "welcome" && r.ai) {
        const uid = String(user?.userId ?? "");
        //  갈음했으면 2턴 묶음을 새 세션으로 옮긴 뒤, 아직 안 묶였으면 묶는다(markWelcomeSession 은 이미 묶였으면 건드리지 않는다).
        if (r.created && r.replaced) await rebindWelcomeSession(uid, r.replaced, r.session_id);
        await markWelcomeSession(uid, r.session_id);
      }
      return r;
    },
    false,
    {
      text: z.string().optional().describe("AI 에게 맡길 말(주면 job 대신 이 말)"),
      job: z.enum(["connect"]).optional().describe("text 가 없을 때 — connect = 앱을 정하지 않은 가져오기"),
      // ⚠ zod .max() 를 두지 않는다 — 꼴 · 길이 판정은 핸들러가 사람이 읽는 말로 한다.
      session_id: z.string().optional().describe("이번 차례의 세션 — 떠 있으면 거기 넣고, 멈췄거나 없으면 새로 연다"),
      local_node: z.string().optional().describe("가져오기를 누른 컴퓨터의 노드 id — 자동 선택에만 사용"),
      preferred_ai: z.string().optional().describe("내 컴퓨터에서 로그인한 AI 중 우선할 하네스"),
      retry_with: z.literal("codex").optional().describe("클로드를 사용할 수 없을 때 session_id의 도우미 대신 코덱스로 다시 시작"),
      clear_asks: z.boolean().optional().describe("새 칸(다른 앱)을 맡긴다 — 말을 넣기 전에 그 세션에 걸린 열린 물음(앞 일의 것)을 내린다"),
      node: z.string().optional().describe("«실행 컴퓨터» 설정값 — '' 자동(켜 둔 내 컴퓨터 → 공유 → 중앙) · 'central' 늘 중앙 · 노드 id"),
      direct: z.boolean().optional().describe("node 를 격리하지 않고 직접 실행한다 — 사람이 «직접 실행» 을 골랐을 때만"),
      from: z.enum(["welcome"]).optional().describe("처음 설정에서 부를 때 — 이 세션이 연결을 마친 뒤 정리 지시(2턴)를 받는다"),
      step: z.object({ label: z.string().optional(), left: z.array(z.string()).optional() }).optional()
        .describe("(차례 있는 연결) 이번에 맡기는 칸 — label 그 칸의 앱 이름 · left 그 뒤에 남은 칸 이름들. 넣은 세션에 «지금 칸» 으로 적는다(me_connect_turn)"),
    }),
  sessionConnectStep,
  restRead("me_connect_turn", "가져오기 칸의 사정",
    "가져오기 창이 맡긴 지금 칸과 그 칸의 끝을 준다 — 창은 ended(도우미가 session_connect_step 으로 알린 끝)를 읽어 건너뜀이면 다음 칸을 맡기고, " +
    "턴 끝 훅(connect-turn-guard)은 hold 를 읽는다: 지금 칸이 있는데 끝도 · 열린 물음(요청 카드)도 · 로그인 넘김 대기도 없으면 hold:true 와 도우미에게 돌려줄 말(reason). " +
    "부른 사람의 세션만 본다(남의 세션이면 칸이 없다).",
    [{ method: "GET", paths: ["/api/ui/me/connect/turn"], parse: (req) => ({ session_id: req.query?.session_id }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => connectTurn(user, input, stepDeps),
    false,
    {
      session_id: z.string().optional().describe("그 세션 id(연결 도우미)"),
    }),
  restRead("me_connect_close", "연결 도우미 닫기",
    "가져오기 화면이 연결을 끝냈을 때(차례가 다 끝났다 · 차례 없는 연결이 조용해졌다 · 사람이 그 창을 닫았다) 내 연결 도우미 세션을 닫는다(보관 — 대화 기록과 «도우미» 표시는 남는다). " +
    "내 도우미 기록에 든 세션만 닫는다 — session_id 를 줘도 기록에 없으면 403. 일하는 중 · 물음이 걸려 있음 · 방금 말을 맡김이면 닫지 않고 " +
    "closed:false 와 까닭(why) · 다시 불러 볼 만한지(retry)를 준다. 이미 멈춘 세션은 closed:true · already. 다음 맡기기(me_connect_open)는 새 세션을 연다.",
    [{ method: "POST", paths: ["/api/ui/me/connect/close"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) =>
      closeConnectRun(user, input, { close: (userId, sessionId, key) => closeMyHelper(userId, sessionId, {}, key), tenant: realDeps.tenant }),
    false,
    {
      // ⚠ zod .max() 를 두지 않는다 — 꼴 판정은 핸들러가 사람이 읽는 말로 한다.
      session_id: z.string().optional().describe("닫을 세션 — 생략하면 지금 도우미. 내 도우미 기록에 없으면 403"),
    }),
];
