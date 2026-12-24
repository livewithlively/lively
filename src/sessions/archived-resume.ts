// 기록만 남은 세션의 [이어서 대화하기] — **어디서 이어 열지** 정하는 판정 (#6089, 순수).
//
// ── 무엇이 문제였나 ─────────────────────────────────────────────────────────
//  상민님 신고(2026-12-11): 맥미니 터미널에서 연 Claude 세션이 사이드바에 «기록만 남은 세션이에요 — 대화는 그대로
//   이어받을 수 있어요» 로 뜨고, [이어서 대화하기]를 누르면 **중앙에 대화 없는 새 세션**(«새 세션(원본 기반)»)이 열렸다.
//   원본 대화 파일은 맥미니에 그대로 있었고, 그 대화는 그때 맥미니 터미널에서 돌고 있기까지 했다.
//  종전 `/resume` 은 원본이 중앙이고 폴더가 공유 루트 아래일 때만 대화를 이었다. 그 밖은 같은 프로젝트 폴더에 중앙 새 세션을
//   **말없이** 만들었다 — 노드로 보내는 길이 없었다(#905 C1 as-built · 2026-08-20 진단 node-session-web-resume-409-진단).
//
// ── 이제 ────────────────────────────────────────────────────────────────────
//  ① 원본이 중앙(공유 루트 아래)  → 종전 그대로 중앙에서 잇는다.
//  ② 원본이 노드로 적혀 있다      → 그 노드에 묻고(convProbe) 그 노드의 **원래 폴더**에서 `--resume` 한다.
//  ③ 원본이 중앙으로 적혔는데 폴더가 공유 루트 밖 → 그 사람의 켜진 컴퓨터들에 물어 **그 대화 파일을 가진 한 곳**을 찾는다.
//     터미널에서 직접 연 세션은 훅이 노드 id 를 몰라 '' 로 적었다(맥미니 실측 4건 — 캡처 훅도 함께 고쳤지만 이미 적힌 행이 있다).
//  ④ 못 열면 **이유를 말하고 멈춘다.** 대화 없는 새 세션은 사람이 명시로 청할 때만(newSession) 만든다.
//  ⚠ 같은 대화를 두 곳에서 잇지 않는다 — 그 컴퓨터에서 지금 그 대화를 쥔 하네스 프로세스가 있으면 열지 않는다.
//  ⚠ 다른 컴퓨터로 **옮겨** 여는 것(기록 복사)은 하지 않는다 — 그건 «다른 컴퓨터에서 이어 열기»(#6025, 보류)의 몫이다.
//
// 이 파일은 판정만 한다(입력 = 사실, 출력 = 할 일). 노드에 묻기·세션 만들기는 라우트(session-log-routes.ts)가 한다.

import { CURSOR_BIN } from "../terminal/catalog.js";   // #6120 — Cursor 이어 열기 안내의 명령 이름

/** 그 컴퓨터(convProbe)가 돌려준 사실 — node/conv-probe.ts ConvProbeReply 와 같은 꼴(게이트웨이는 노드 코드를 import 하지 않는다). */
export interface ProbeAnswer {
  present: boolean | null;
  /** box(#6123) — 그 프로세스가 도는 라이블리 세션 id(그 컴퓨터가 프로세스 env 에서 읽었다). 새 번들만 싣는다. */
  running: { pid: number; name?: string; box?: string } | null;
  /** #6101 — 그 컴퓨터가 «열려 있나» 를 재지 못했다(Windows · lsof 도 /proc 도 없음) — 열되 경고를 싣는다 */
  runningUnknown?: boolean;
  /** #6101 — 이 판정이 생기기 전의 노드 번들이 답했다(새 칸이 없다) — Claude 밖 하네스는 그 답을 믿을 수 없다 */
  legacy?: boolean;
  coord: { rootKey: string; subpath: string } | null;
  dirExists: boolean;
  /** #6101 — 그 컴퓨터가 쓴(게이트웨이가 몰랐으면 찾아낸) 그 대화의 폴더 */
  cwd?: string | null;
  /** #6101 — 그 컴퓨터에서 그 하네스를 실제로 띄울 수 있나(false = 다른 프로그램이 뜬다 · null = 모른다) */
  harnessReady?: boolean | null;
  harnessNote?: string | null;
}

/** 후보 컴퓨터 하나에 대해 게이트웨이가 아는 것 + (물었으면) 그 답. */
export interface NodeFacts {
  id: string;
  /** 사람에게 보일 이름(없으면 id) */
  name: string;
  /** 등록돼 있고 켜 둔(enabled) 노드인가 */
  known: boolean;
  /** 이 사람이 거기서 세션을 열 수 있나(본인 등록 또는 공유 — nodeOpenTo) */
  open: boolean;
  /** 이 게이트웨이 자신인가(isSelfNode — 세션을 노드로 보낼 수 없다) */
  self: boolean;
  online: boolean;
  /** convProbe 를 선언했나(옛 번들이면 거짓) */
  probeable: boolean;
  /** 물어본 답 · 물었는데 실패했으면 error · 안 물었으면 없음 */
  probe?: ProbeAnswer | { error: string };
}

export type Refusal = { kind: "refuse"; status: number; message: string; canNewSession: boolean; node?: { id: string; name: string } };

/** 첫 판정 — 노드에 묻기 전에 정할 수 있는 것. */
export type StartPlan =
  | { kind: "central" }
  | { kind: "newSession" }
  | { kind: "probe"; scope: "origin" | "mine" }
  | Refusal;

export type NodePlan =
  | { kind: "node"; nodeId: string; nodeName: string; coord: { rootKey: string; subpath: string }; cwd: string; warning?: string }
  //  #6123 — 그 대화는 이미 그 컴퓨터의 라이블리 세션(sessionId) 안에서 돌고 있다 → 새로 띄우지 않고 **그 세션을 연다**.
  //   라우트가 그 세션이 이 사람의 것인지 재고, 아니면 fallback(종전의 «열려 있어요» 거절)을 던진다.
  | { kind: "open"; nodeId: string; nodeName: string; sessionId: string; fallback: Refusal }
  | Refusal;

const refuse = (status: number, message: string, canNewSession: boolean, node?: { id: string; name: string }): Refusal =>
  ({ kind: "refuse", status, message, canNewSession, ...(node ? { node } : {}) });

/**
 * 노드에 묻기 전의 판정.
 * @param f.nodeId 기록이 적힌 자리('' = 중앙) · f.guestOff 그 자리가 끝난 격리 실행인가(guestEnded — 폴더가 중앙과 같은 자리라 중앙에서 잇는다) · f.cwd 대화가 열렸던 폴더(기록 첫 줄에서) · f.underShared 그 폴더가 중앙 공유 루트 아래인가
 *  · f.newSession 사람이 «대화 없이 새 세션» 을 명시로 청했나 · f.canNewSession 그 새 세션을 둘 프로젝트 폴더가 있나
 */
export function archivedResumeStart(f: {
  nodeId: string; guestOff?: boolean; cwd: string | null; underShared: boolean; newSession: boolean; canNewSession: boolean;
  /** 그 대화를 연 하네스(중앙 기록의 harness — 옛 기록은 비어 있고 그건 claude 다) */
  harness?: string | null;
}): StartPlan {
  if (f.newSession) {
    return f.canNewSession ? { kind: "newSession" }
      : refuse(409, "이 대화에 연결된 프로젝트가 없어 새 세션을 만들 자리가 없어요.", false);
  }
  const harness = f.harness || "claude";
  if ((f.nodeId === "" || f.guestOff) && f.underShared && f.cwd) {
    //  #6101 — 중앙에서 잇는 길은 대화 파일을 **그 하네스의 자리**에 되살려 이어 여는 것이다. Claude 는 `~/.claude/projects/<폴더>/<id>.jsonl`
    //   (materializeTranscriptIfMissing), #6302 부터 Codex 는 그 사람의 `<홈>/.codex/sessions/Y/M/D/rollout-…-<id>.jsonl`
    //   (session-fork-copy ensureCodexRollout — 그 id 의 rollout 이 이미 있으면 안 건드린다)에 두고 `codex resume <id>` 로 연다.
    //   ⚠ 라우트는 하네스마다 **제 자리**에 되살려야 한다 — Codex 대화를 Claude 자리로 보내면 rollout 바이트가 Claude 대화 파일로 놓인다.
    if (CENTRAL_RESUMABLE.has(harness)) return { kind: "central" };
    return refuse(409, `중앙 컴퓨터에서 연 ${harnessLabel(harness)} 대화는 아직 이어 열지 못해요.`, f.canNewSession);
  }
  //  폴더를 모르면 — 그 컴퓨터가 대화 id 로 폴더를 찾을 수 있는 하네스만 묻는다(Cursor 는 대화 파일에 폴더를 안 적는다).
  if (!f.cwd && !NODE_FINDS_CWD.has(harness)) return refuse(409, "이 대화를 연 폴더가 기록에 없어 이어 열 수 없어요.", f.canNewSession);
  return { kind: "probe", scope: f.nodeId ? "origin" : "mine" };
}

/** 중앙(공유 루트 아래)에서 연 대화를 중앙에서 이어 열 수 있는 하네스 — 대화 파일을 제 자리에 되살리는 길이 있는 것만(#6089 claude · #6302 codex). */
export const CENTRAL_RESUMABLE: ReadonlySet<string> = new Set(["claude", "codex"]);
/** 이 하네스의 대화를 원래 컴퓨터에서 이어 열 수 있나 — convProbe 가 대화 파일 자리를 아는 하네스만(#6089 claude · #6101 codex · cursor). */
export const RESUMABLE_ON_NODE: ReadonlySet<string> = new Set(["claude", "codex", "cursor"]);
/** 폴더를 몰라도 그 컴퓨터가 대화 id 로 폴더를 찾아내는 하네스 — Codex(대화 파일 첫 줄) · Cursor(chats/…/meta.json). */
export const NODE_FINDS_CWD: ReadonlySet<string> = new Set(["codex", "cursor"]);
const HARNESS_LABEL: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex", cursor: "Cursor", opencode: "OpenCode", grok: "Grok Build", antigravity: "Antigravity" };
export const harnessLabel = (h: string): string => HARNESS_LABEL[h] || h || "알 수 없는 AI";
/** 그 컴퓨터 터미널에서 직접 잇는 명령 — 카탈로그 resumeArgv 와 같은 모양(사람에게 안내하는 글이라 여기 적는다). */
const resumeHint = (h: string, id: string): string =>
  h === "codex" ? `codex resume ${id}` : h === "cursor" ? `${CURSOR_BIN} --resume=${id}` : `claude --resume ${id}`;

const isAnswer = (p: NodeFacts["probe"]): p is ProbeAnswer => !!p && !("error" in p);

/** 물어볼 수 있는 노드인가 — 등록·켜 둠 · 이 사람이 쓸 수 있음 · 게이트웨이 자신 아님 · 켜짐 · convProbe 를 앎. */
export const askable = (n: NodeFacts): boolean => n.known && n.open && !n.self && n.online && n.probeable;

/**
 * 기록에 컴퓨터가 없을 때(scope=mine) 물을 노드 — **물을 수 있는 노드만 고른 뒤에** 상한을 건다. 내 컴퓨터가 먼저다.
 *  ⚠ 상한을 먼저 걸면 켜진 노드가 많은 조직에서 남의 노드로 자리가 차, 정작 그 대화가 있는 내 컴퓨터를 안 묻는다(격리 리뷰 지적).
 */
export function pickProbeTargets(nodes: ReadonlyArray<NodeFacts & { own?: boolean }>, max: number): string[] {
  return nodes.filter(askable)
    .map((n, i) => ({ n, i }))
    .sort((a, b) => Number(!!b.n.own) - Number(!!a.n.own) || a.i - b.i)
    .slice(0, Math.max(0, max))
    .map(({ n }) => n.id);
}

/**
 * 노드에 물은 뒤의 판정. scope=origin 이면 nodes[0] 이 기록이 적힌 그 노드, scope=mine 이면 그 사람이 쓸 수 있는 노드 전부다.
 *  라우트는 «켜져 있고 · 열 수 있고 · convProbe 를 선언한» 노드에만 묻는다 — 그 밖의 노드는 probe 가 비어 온다.
 */
export function archivedResumeDecide(f: {
  scope: "origin" | "mine"; harness: string; convId: string; cwd: string | null; canNewSession: boolean; nodes: NodeFacts[];
}): NodePlan {
  const later = f.canNewSession;
  if (f.scope === "origin") {
    const n = f.nodes[0];
    //  409 — 404 는 앞의 «세션 기록이 없습니다» 와 겹친다. 여기는 기록은 있는데 그 컴퓨터를 못 쓴다는 말이다.
    if (!n || !n.known) {
      return refuse(409, `이 대화가 있던 컴퓨터(${n?.name || "알 수 없음"})가 지금 등록돼 있지 않아 이어 열 수 없어요.`, later);
    }
    const who = { id: n.id, name: n.name };
    if (n.self) return refuse(409, `이 대화는 ${n.name}의 기록인데, 그 컴퓨터가 이 게이트웨이 자신이라 노드로 열 수 없어요.`, later, who);
    if (!n.open) return refuse(403, `${n.name}은(는) 본인이 등록한 컴퓨터도 공유 컴퓨터도 아니라서 거기서 이어 열 수 없어요.`, later, who);
    if (!n.online) return refuse(409, `이 대화는 ${n.name}에 있는데, 그 컴퓨터가 지금 꺼져 있어 이어 열 수 없어요. 그 컴퓨터가 켜지면 다시 눌러 주세요.`, later, who);
    if (!RESUMABLE_ON_NODE.has(f.harness)) return refuseHarness(f.harness, n, later);
    if (!n.probeable) {
      return refuse(409, `${n.name}의 라이블리가 이전 판이라 이 대화를 확인하지 못했어요. 그 컴퓨터에서 lively 노드를 다시 시작하면 새 판으로 바뀌어요.`, later, who);
    }
    if (!isAnswer(n.probe)) {
      const why = n.probe && "error" in n.probe ? n.probe.error : "답이 없었습니다";
      return refuse(502, `${n.name}에 이 대화를 확인하지 못했어요(${why}). 잠시 뒤 다시 눌러 주세요.`, later, who);
    }
    return judgeAnswer(n, n.probe, f);
  }
  //  scope=mine — 기록에 컴퓨터가 없다. 그 대화 파일을 **가진** 한 곳만 고른다(추측해서 다른 폴더·다른 컴퓨터에 열지 않는다).
  if (!RESUMABLE_ON_NODE.has(f.harness)) return refuseHarness(f.harness, null, later);
  const asked = f.nodes.filter(askable);
  if (!asked.length) {
    //  켜져 있는 내 컴퓨터가 있는데 이전 판이라 못 물었다 — «내 컴퓨터가 없다» 고 하면 거짓이다. 할 일(노드 다시 시작)을 말한다.
    const stale = f.nodes.filter((n) => n.known && n.open && !n.self && n.online && !n.probeable);
    if (stale.length) {
      return refuse(409, `켜져 있는 내 컴퓨터(${stale.map((n) => n.name).join(", ")})의 라이블리가 이전 판이라 이 대화를 찾지 못했어요. 그 컴퓨터에서 lively 노드를 다시 시작하면 새 판으로 바뀌어요.`, later);
    }
    return refuse(409, "이 대화가 어느 컴퓨터에 있는지 기록에 없고, 지금 켜져 있는 내 컴퓨터도 없어 이어 열 수 없어요. 대화가 있던 컴퓨터를 켠 뒤 다시 눌러 주세요.", later);
  }
  const hits = asked.filter((n) => isAnswer(n.probe) && n.probe.present === true);
  if (hits.length > 1) {
    return refuse(409, `같은 대화가 여러 컴퓨터(${hits.map((n) => n.name).join(", ")})에 있어 어디서 이을지 정하지 못했어요. 이을 컴퓨터의 터미널에서 claude --resume ${f.convId} 로 이어 주세요.`, later);
  }
  if (!hits.length) {
    const failed = asked.filter((n) => !isAnswer(n.probe));
    const tail = failed.length ? ` (${failed.map((n) => n.name).join(", ")}에는 묻지 못했어요.)` : "";
    return refuse(409, `켜져 있는 내 컴퓨터(${asked.map((n) => n.name).join(", ")})에서 이 대화를 찾지 못했어요. 대화가 있던 컴퓨터를 켠 뒤 다시 눌러 주세요.${tail}`, later);
  }
  const n = hits[0];
  return judgeAnswer(n, n.probe as ProbeAnswer, f);
}

/**
 * #6123 — «그 세션 열기» 의 마지막 칸: 그 대화를 돌리는 라이블리 세션이 **이 사람의 것일 때만** 연다.
 *  남의 세션 · 행 없음 · 신원 없음이면 종전의 «열려 있어요» 거절(plan.fallback)이다 — 남의 세션 주소를 알려 주지 않는다.
 *  라우트(session-log-routes.ts)가 세션 행을 읽어 넘기고, 이 답 그대로 응답하거나 거절을 던진다.
 */
export function openLiveReply(
  plan: Extract<NodePlan, { kind: "open" }>,
  live: { owner?: string | null; label?: string | null; project_id?: number | null } | null | undefined,
  requester: string, fallbackProjectId: number | null,
): { ok: true; body: { mode: "open"; open: { id: string; label: string | null }; projectId: number | null; node: { id: string; name: string } } } | { ok: false; refusal: Refusal } {
  if (!live || !requester || live.owner !== requester) return { ok: false, refusal: plan.fallback };
  return { ok: true, body: { mode: "open", open: { id: plan.sessionId, label: live.label ?? null },
    projectId: live.project_id ?? fallbackProjectId, node: { id: plan.nodeId, name: plan.nodeName } } };
}

function refuseHarness(harness: string, n: NodeFacts | null, later: boolean): Refusal {
  const where = n ? `${n.name}에서` : "그 컴퓨터에서";
  return refuse(409, `이 대화는 ${harnessLabel(harness)}로 연 대화라 아직 원래 컴퓨터에서 이어 열지 못해요. ${where} 직접 이어 주세요.`, later,
    n ? { id: n.id, name: n.name } : undefined);
}

/** 그 컴퓨터의 답으로 정한다 — 열려 있으면 막고, 파일·폴더·좌표 중 하나라도 없으면 막는다. 그 하네스를 띄울 수 없는 PC 도 막는다. */
function judgeAnswer(n: NodeFacts, p: ProbeAnswer, f: { convId: string; cwd: string | null; harness: string; canNewSession: boolean }): NodePlan {
  const who = { id: n.id, name: n.name };
  const later = f.canNewSession;
  const label = harnessLabel(f.harness);
  //  그 컴퓨터가 찾은 폴더가 정본이다(게이트웨이가 몰랐던 Cursor · 대화 파일이 말하는 Codex). 둘 다 없으면 «그 폴더».
  const cwd = p.cwd || f.cwd || "";
  const at = cwd ? `(${cwd})` : "";
  //  이전 판 노드는 Claude 밖 하네스를 모른다(present=null · 빈 폴더면 던진다) — «파일이 없다» 로 읽으면 거짓이다(격리 리뷰 지적).
  if (p.legacy && f.harness !== "claude") {
    return refuse(409, `${n.name}의 라이블리가 이전 판이라 이 ${label} 대화를 확인하지 못했어요. 그 컴퓨터에서 lively 노드를 다시 시작하면 새 판으로 바뀌어요.`, later, who);
  }
  if (p.running) {
    const what = [p.running.name, p.running.pid ? `프로세스 ${p.running.pid}` : ""].filter(Boolean).join(" ");   // 격리 실행이면 번호를 모른다(#6827)
    const held = refuse(409, `이 대화는 지금 ${n.name}에서 열려 있어요${what ? `(${what})` : ""}. 같은 대화를 두 곳에서 이으면 기록이 섞이니, 열려 있는 그 창에서 이어 주세요.`, later, who);
    //  #6123 — 그 «창» 이 라이블리 세션이면(상민님 2026-12-12 신고 — 사이드바에 다른 이름으로 서 있던 자기 웹 터미널 세션) 막지 않고 그 세션을 연다.
    //   같은 대화를 두 곳에서 잇지 않는다는 원칙은 그대로다 — 새로 띄우는 게 아니라 이미 도는 그 자리로 가는 것이다.
    if (p.running.box) return { kind: "open", nodeId: n.id, nodeName: n.name, sessionId: p.running.box, fallback: held };
    return held;
  }
  if (p.present !== true) {
    return refuse(409, `${n.name}에서 이 ${label} 대화 파일을 찾지 못했어요. 오래된 대화는 지워졌을 수 있어요.`, later, who);
  }
  if (p.harnessReady === false) {
    return refuse(409, `${n.name}에서 ${label}를 띄울 수 없어요(${p.harnessNote || "실행 파일 확인 실패"}). 그 컴퓨터에 ${label}를 설치하거나 고친 뒤 다시 눌러 주세요.`, later, who);
  }
  if (!cwd) return refuse(409, `${n.name}에서 이 대화를 연 폴더를 찾지 못했어요.`, later, who);
  if (!p.dirExists) return refuse(409, `이 대화를 연 폴더${at}가 지금 ${n.name}에 없어요.`, later, who);
  if (!p.coord) {
    return refuse(409, `이 대화를 연 폴더${at}는 라이블리가 세션을 열 수 있는 폴더 밖이에요. ${n.name}의 터미널에서 그 폴더로 가서 ${resumeHint(f.harness, f.convId)} 로 이어 주세요.`, later, who);
  }
  //  열려 있는지 재지 못했으면 열되 사람에게 말한다 — 다른 창에서 같은 대화가 돌고 있으면 그 창을 닫아야 한다.
  const warning = p.runningUnknown ? `${n.name}에서 이 대화가 다른 창에 열려 있는지 확인하지 못했어요. 열려 있으면 한쪽을 닫아 주세요.` : undefined;
  return { kind: "node", nodeId: n.id, nodeName: n.name, coord: p.coord, cwd, ...(warning ? { warning } : {}) };
}
