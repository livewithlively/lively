// 떠 있는 세션에 글자(프롬프트)를 넣는 **한 통로** — POST /api/ui/terminal/sessions/:id/prompt 의 본체(#1664)이자,
// 서버가 스스로 세션에 지시를 넣을 때(리브 2턴 #1631)도 여길 탄다. 통로를 늘리지 않는다.
//
//  판정 순서(실측 근거는 각 분기 주석):
//   ① codex app-server 모드 — 글자를 화면에 '넣는' 대신 프로토콜로 보낸다(#2055). 실패는 사람에게 돌려준다.
//   ② 이 박스의 세션 — 아웃박스(#1753): 로그인·대화상자에 멈춘 세션이면 글자가 조용히 사라지므로 곧바로 send-keys 하지 않는다.
//   ③ 노드(멤버 PC) 세션 — 파일·tmux 가 그 컴퓨터에 있어 아웃박스 배달자가 닿지 않는다. 릴레이(injectPrompt).
//  접근 판정(canAttach·nodeCanAttach)은 **여기 없다** — 라우트(사람 요청)가 한다. 서버 내부 호출은 이미 그 세션의 주인을 안다.
import { gatewayCapability } from "../sessions/gateway-capabilities.js";
import { HttpError } from "../http/rest-util.js";
import { logger } from "../log.js";
import { codexChatMode, CODEX_STAMP_APP_SERVER, CODEX_STAMP_TMUX } from "./codex-chat-mode.js";
import type { SessionInfo } from "./catalog.js";
import { sessionRuntimeMode } from "./session-runtime-mode.js";

/**
 * 노드 세션의 대화 런타임을 **켜나** — `LIVELY_NODE_CHAT=1` (#2439).
 *
 *  ⚠ 기본은 **꺼짐**이다. 두 번이나 «화면으로 확인 안 하고 기본을 바꿔» 세션을 죽였다
 *   (2026-09-01). 이 경로는 노드에서 프로세스를 띄우는 새 길이라, 실제 세션에 말을 걸어
 *   답이 오는 것까지 눈으로 본 뒤에 기본으로 만든다.
 *  ⚠ 켜도 **실패하면 종전 릴레이로 내려간다** — 폴백이 없으면 새 경로가 곧 장애다.
 */
function chatOnNodeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.LIVELY_NODE_CHAT || "").trim() === "1";
}   // #2439 — chat 런타임 세션 분기
import { rememberCodexThread } from "./codex-chat-thread.js";
import { sessionDir, sessionGone, sessionOsUser } from "./terminal-sessions.js";
import { getSessionState } from "../sessions/session-state.js";

/**
 * 그 세션이 **어느 모드로 떴나**(tmux 옵션 `@box_runtime`) — #2439 · #4135.
 *  ⚠ 모르면 undefined 다(«terminal» 이 아니다). 그래야 각 축이 «표식 없음» 을 제 규칙으로 읽는다 —
 *   하네스 무관 런타임은 배포 기본을, codex 는 이 변경 전 기본(app-server)을 따른다.
 */
/**
 * 그 세션의 모드 표식 **원시값** (#4135) — codex 축은 "app-server"|"terminal" 을 쓴다(위 세 값으로 접으면 잃는다).
 *  ⚠ 모르면 undefined 다 — codex 판정이 «표식 없음 = 이 변경 전 세션(app-server)» 으로 읽는다(codex-chat-mode.ts).
 */
async function sessionRuntimeStamp(id: string): Promise<string | undefined> {
  //  #5332 — «안 적힘»(undefined → 표식 이전 세션)과 «못 읽음»(CODEX_STAMP_UNREAD)을 가른다(codex-chat-mode 머리말).
  const { getOptStrict } = await import("./tmux-exec.js");
  const { CODEX_STAMP_UNREAD } = await import("./codex-chat-mode.js");
  try {
    const v = String((await getOptStrict(id, "@box_runtime")) || "").trim();
    return v || undefined;
  } catch { return CODEX_STAMP_UNREAD; }
}

/**
 * 노드 세션의 모드 표식 (#4135) — 그 노드가 올린 스냅샷 행에서 읽는다(왕복 없음, 메모리 레지스트리).
 *  ⚠ 옛 번들 노드의 행엔 이 값이 없다 → undefined → codex 축이 «이 변경 전 세션(app-server)» 으로 읽는다.
 *   그 노드가 실제로 만드는 세션도 app-server 이므로 그 답이 맞다(번들이 갱신되면 그때부터 표식이 붙는다).
 */
async function nodeSessionStamp(nodeId: string, sessionId: string, deps?: { row?: (n: string, s: string) => { row: boolean; stamp?: string }; sleep?: (ms: number) => Promise<void> }): Promise<string | undefined> {
  //  #5332 — 스냅샷에 그 **행이 아예 없으면**(갓 만든·갓 복원한 세션 — 노드가 다음 스냅샷을 올리기 전 몇 초) 표식 없음(=옛 번들 →
  //   app-server)으로 읽지 않는다. 잠깐 기다려 보고, 그래도 없으면 «못 읽음» 이다. 행은 있는데 표식만 없을 때가 옛 번들이다.
  //   실측 사고: 멈춘 노드 codex 세션에 말로 말을 걸면 복원 → 새 id 에 곧바로 말이 오는데, 그 순간 스냅샷에 행이 없어
  //   app-server(chatSend)로 갔다 — TUI 가 이어 연 대화에 두 번째 writer 가 붙는다.
  try {
    const { nodeSessionRuntimeRow } = await import("../node/registry.js");
    const { CODEX_STAMP_UNREAD } = await import("./codex-chat-mode.js");
    const look = deps?.row ?? nodeSessionRuntimeRow;
    const sleep = deps?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < 8; i++) {
      const r = look(nodeId, sessionId);
      if (r.row) return r.stamp;
      await sleep(500);
    }
    return CODEX_STAMP_UNREAD;
  } catch { return undefined; }
}
export const __nodeSessionStampForTest = nodeSessionStamp;

/** #1683 후속2 — 그 세션이 어느 하네스로 떴나(tmux 세션 옵션 @box_harness). 모르면 빈 문자열. */
export async function sessionHarnessKey(id: string): Promise<string> {
  try { const { getOpt } = await import("./tmux-exec.js"); return String((await getOpt(id, "@box_harness")) || ""); }
  catch { return ""; }
}

export type DeliverResult =
  | { ok: true; delivered: true; transport: "app-server" | "chat-runtime"; thread_id: string; steered: boolean }
  | { ok: true; queued: true; outbox_id: number; seq: number; transport?: "outbox"; fallback?: string }
  | { ok: true };

export interface NodePromptDeps {
  chatSend: () => Promise<{ ok?: boolean; convId?: string; steered?: boolean; error?: string }>;
  inject: () => Promise<void>;
  remember?: (convId: string) => Promise<void>;
  warn?: (message: string) => void;
}

function nodeDeliveryError(error: unknown): HttpError {
  const msg = (error as Error)?.message ?? String(error);
  if (msg === "node-offline") return new HttpError(503, "그 컴퓨터가 지금 연결돼 있지 않습니다.");
  if (msg.startsWith("node-unsupported-op:")) return new HttpError(409, "그 컴퓨터의 라이블리가 오래돼 대화 입력을 받지 못합니다. 업데이트가 필요합니다.");
  if (msg === "node-rpc-timeout") return new HttpError(504, "그 컴퓨터가 응답하지 않습니다.");
  return new HttpError(503, `그 컴퓨터의 Codex 대화 통로로 보내지 못했습니다 — ${msg}`);
}

/**
 * 노드 세션에 말을 보내는 마지막 갈래. Codex app-server 의 pane 은 **셸**이므로 프로토콜 실패를 PTY 입력으로
 * 폴백하면 사람의 프롬프트가 zsh/PowerShell 명령이 된다(#3982). 이 갈래만은 실패를 그대로 돌려주고,
 * 실제 TUI 가 pane 을 쥔 하네스만 종전 send-keys 폴백을 허용한다.
 */
export async function deliverPromptToNode(
  o: { harness: string; stamp?: string; env?: NodeJS.ProcessEnv }, deps: NodePromptDeps,
): Promise<DeliverResult> {
  //  #4135 — 그 세션이 **어느 모드로 떴나**는 노드의 tmux 표식이 안다. 게이트웨이는 그 값을 스냅샷 행에서 읽어 넘긴다
  //   (nodeSessionStamp). 안 넘기면 배포 기본으로 추측하게 되고, 기본을 뒤집는 순간 **이미 떠 있는 노드 세션**의
  //   판정이 같이 뒤집혀 app-server 세션(pane=셸)에 PTY 입력이 들어간다(#3982 — 사람의 말이 셸 명령이 된다).
  const codexAppServer = codexChatMode({ harness: o.harness, stamp: o.stamp }, o.env) === "app-server";
  const useChat = codexAppServer || chatOnNodeEnabled(o.env);
  if (useChat) {
    let failed: unknown = null;
    try {
      const r = await deps.chatSend();
      if (r?.ok) {
        const convId = r.convId ?? "";
        if (convId && deps.remember) await deps.remember(convId);
        return {
          ok: true, delivered: true, transport: codexAppServer ? "app-server" : "chat-runtime",
          thread_id: convId, steered: !!r.steered,
        };
      }
      failed = new Error(r?.error || "노드 대화 런타임이 입력을 받지 못했습니다");
    } catch (e) { failed = e; }
    if (codexAppServer) throw nodeDeliveryError(failed);
    deps.warn?.((failed as Error)?.message ?? String(failed));
  }
  await deps.inject();
  return { ok: true };
}

export const SESSION_NOT_FOUND = "없거나 접근할 수 없는 세션입니다";

/**
 * #6704 — 끊기면 중앙이 이어받는 세션의 말은 중앙에 먼저 적고 보낸다. 노드에만 보내면 그 컴퓨터가 꺼졌을 때 무엇을 부탁받았는지 알 수 없다.
 *  꺼진 컴퓨터의 쉬던 세션이면 이 말이 중앙이 이어받는 계기다. 그런 세션이 아니면 null.
 */
async function queueTracked(sessionId: string, text: string): Promise<DeliverResult | null> {
  const tracked = gatewayCapability("trackedSession"), at = await tracked?.at(sessionId).catch(() => null);
  if (!tracked || !at) return null;
  const [{ enqueuePrompt }, { nodeOnline }] = await Promise.all([import("../sessions/session-outbox.js"), import("../node/registry.js")]);
  const q = await enqueuePrompt(sessionId, text);
  if (at !== "moving" && !nodeOnline(at.node)) void tracked.lost(sessionId).catch(() => undefined);
  return { ok: true, queued: true, outbox_id: q.id, seq: q.seq };
}

/**
 * **사람 요청**으로 세션에 글을 넣는 한 통로 — POST …/sessions/:id/prompt 라우트와 앱 화면의 chat-send(#4594)가 같이 쓴다.
 *  접근 판정이 여기 있다(deliverPrompt 는 서버 내부 호출도 타므로 판정이 없다): «정말 저쪽 기계인가»(remoteNodeOfSession — #2600 T2 d6)로
 *  갈라 노드면 nodeCanAttach, 아니면 canAttach. 두 호출부가 판정을 따로 베끼면 하나만 고쳐지는 날이 온다 — 그래서 한 함수다.
 */
export async function deliverPromptForMember(sessionId: string, memberId: string, text: string): Promise<DeliverResult> {
  if (!text.trim()) throw new HttpError(400, "보낼 내용이 없습니다");
  const { remoteNodeOfSession, nodeCanAttach, nodeOnline } = await import("../node/registry.js");
  const { canAttach } = await import("./terminal-sessions.js");
  //  #6704 — 옮기는 사이이거나 그 컴퓨터가 꺼져 있으면 붙어 볼 세션이 없다. 거절하지 않고 적어 둔다 — 도착하거나 이어받은 자리에서 이 순서대로 전한다.
  const at = await gatewayCapability("trackedSession")?.at(sessionId).catch(() => null);
  if (at && (at === "moving" || !nodeOnline(at.node))) {
    const st = await getSessionState(sessionId);
    if (!st || (st.owner !== memberId && !(st.invites ?? []).includes(memberId))) throw new HttpError(404, SESSION_NOT_FOUND);
    return (await queueTracked(sessionId, text))!;
  }
  let nodeId = (await remoteNodeOfSession(sessionId, sessionGone)) ?? "";
  if (nodeId) {
    const v = await nodeCanAttach(nodeId, sessionId, memberId);
    if (!v.ok) throw new HttpError(v.code === 4410 ? 404 : v.code === 4462 ? 503 : 403, v.reason);
  } else if (!(await canAttach(sessionId, memberId))) {
    throw new HttpError(404, SESSION_NOT_FOUND);
  }
  //  #5620 — 멈춘 세션에 보낸 말을 큐에 묻지 않는다(promptStop 머리말). 접근 판정 **뒤에** 본다 — 못 붙는 사람에게 생사를 알리지 않는다.
  const deps = await promptStopDeps();
  const gate = await promptStop(sessionId, memberId, nodeId, deps);
  if (gate.verdict !== "deliver") throw promptStopError(gate);
  if (gate.nodeId) nodeId = gate.nodeId;   // 방금 연 세션이라 목록에 없었고, 그 컴퓨터가 살아 있다고 답했다
  try {
    return await deliverPrompt(sessionId, text, { owner: memberId, nodeId });
  } catch (e) {
    //  스냅샷엔 있었는데 넣지 못했다 — 세션이 방금 멈췄고 그 컴퓨터의 다음 보고가 아직 안 온 틈일 수 있다. 그때만 그 컴퓨터에 직접 묻는다.
    const after = nodeId ? await stoppedAfterNodeFailure(sessionId, memberId, nodeId, deps) : null;
    if (after) throw promptStopError(after);
    throw e;
  }
}

/**
 * 사람이 보낸 말을 **지금 넣을 수 있나** — 세션이 멈췄으면 «넣지 않고 되살리라» 고 답한다 (#5620).
 *
 * ── 왜 (실측 2026-11-19, 매니지드 · 멤버 PC 세션) ─────────────────────────────────────────
 *  세션이 멈춘 뒤 **약 15초 동안** 세션 목록은 그 세션을 여전히 «살아 있다» 로 낸다(그 컴퓨터의 다음 스냅샷 전).
 *  그 틈에 사람이 «아래에 말을 걸면 이어서 열려요» 를 보고 말을 치면 화면은 되살리기 대신 이 라우트로 보냈고,
 *  종전엔 여기서 **조용히 큐에 넣었다**(`queued:true`) — 그런데 멈춘 세션의 큐는 아무도 되살리지 않아 24시간 재시도만
 *  돌고(session-outbox stallAction), 멤버 PC 세션이면 게이트웨이 큐가 애초에 그 컴퓨터에 닿지 않는다(outbox-exec).
 *  화면엔 «그 컴퓨터로 전달했어요» 가 떴다. 사람은 같은 말을 **한 번 더** 쳐야 했다(신고: «재시동 걸 때 치는 말을 무시해서 두 번 쳐야 해»).
 *
 * ★ 판정(행마다 근거가 다르다 — 시험 deliver-prompt-stop.test.ts 의 표):
 *  · desired-state 행이 없다 → deliver(종전 그대로 — 되살릴 좌표가 없는 세션은 이 판정의 대상이 아니다).
 *  · 이미 다른 세션으로 이어졌다(superseded_by) → stopped·moved — 복원 라우트가 이어진 id 를 돌려준다(#2231).
 *  · 스냅샷 좌표가 있다(nodeId) → deliver — 평소 길에 왕복을 더하지 않는다. 넣다가 실패하면 그때 묻는다(stoppedAfterNodeFailure).
 *  · 행의 좌표가 멤버 PC 인데 스냅샷에 없다 → 그 컴퓨터에 **직접** 묻는다: 끝남 확답이면 stopped. 끝나지 않았다고 하면 방금 연
 *    세션일 수 있다(이어 열기 직후의 말이 그 컴퓨터의 다음 보고보다 먼저 온다). 목록을 다시 받아 거기 있으면 넣는다. 그 밖에는 unreachable
 *    (게이트웨이 큐는 그 컴퓨터에 닿지 않는다 — 넣으면 조용히 사라진다. 차라리 못 넣었다고 말한다).
 *  · 중앙 세션 → 끝난 사유(end_note.why)가 적힌 판만 tmux 에 묻고, 확답(sessionGoneVerdict)이 «없다» 면 stopped. «모른다»(null)·살아 있음은
 *    deliver(#835 — 확답만 믿는다). ⚠ 사유가 없는 판은 묻지 않는다 — 매니지드의 tmux 한 번은 중계 왕복 0.5~1초다(#3537 실측). 사유는 끄는 자리가
 *    **끄기 전에** 적고 판이 다시 설 때 지워지므로(session-state markSessionEnded) 살아 있는 판의 말은 왕복 없이 종전 길로 간다.
 *  canRevive = 내 세션이고 되살릴 작업 폴더 좌표가 있다(복원 라우트의 판정과 같은 축 — 노드 직접생성 행은 못 되살린다 #2022).
 */
export type PromptStop =
  | { verdict: "deliver"; nodeId?: string }
  | { verdict: "stopped"; canRevive: boolean; moved: boolean }
  | { verdict: "unreachable" };

/** promptStop 의 재료 — 시험이 바꿔 끼운다(진짜 것은 promptStopDeps). */
export interface PromptStopDeps {
  state: (id: string) => Promise<{ owner: string; node_id?: string | null; superseded_by?: string | null; discovered?: boolean; root_key?: string | null; end_note?: { why?: string } | null } | undefined>;
  /** 행의 node_id 가 **멤버 PC** 를 가리키면 그 노드 id(셀프 노드·세션 호스트는 중앙이다 — 빈 값) */
  memberPcNode: (raw: string | null | undefined) => string;
  /** 그 컴퓨터에 직접 묻는다 — true 끝남 · false 살아 있음 · null 모름(오프라인·무응답). 스냅샷을 믿지 않는다. */
  nodeGone: (nodeId: string, id: string) => Promise<boolean | null>;
  /** 그 컴퓨터의 목록을 다시 받아 이 세션이 있나 본다. 있으면 스냅샷에도 들어가 보통 길로 넣을 수 있다. */
  relist: (nodeId: string, id: string) => Promise<boolean>;
  /** 이 게이트웨이 tmux 의 확답 — true 없음 · false 있음 · null 모름(sessionGoneVerdict) */
  centralGone: (id: string) => Promise<boolean | null>;
}

const DELIVER: PromptStop = { verdict: "deliver" };

type PromptStopped = Extract<PromptStop, { verdict: "stopped" }>;

function stoppedOf(st: { owner: string; discovered?: boolean; root_key?: string | null }, memberId: string, moved: boolean): PromptStopped {
  const mine = st.owner === memberId;
  return { verdict: "stopped", canRevive: mine && (moved || !(st.discovered && !st.root_key)), moved };
}

export async function promptStop(sessionId: string, memberId: string, snapNodeId: string, deps: PromptStopDeps): Promise<PromptStop> {
  const st = await deps.state(sessionId).catch(() => undefined);
  if (!st) return DELIVER;
  if (st.superseded_by) return stoppedOf(st, memberId, true);
  if (snapNodeId) return DELIVER;
  const pc = deps.memberPcNode(st.node_id);
  if (pc) {
    const gone = await deps.nodeGone(pc, sessionId).catch(() => null);
    if (gone === true) return stoppedOf(st, memberId, false);
    return gone === false && await deps.relist(pc, sessionId).catch(() => false) ? { verdict: "deliver", nodeId: pc } : { verdict: "unreachable" };
  }
  if (!st.end_note?.why) return DELIVER;   // 끝난 사유가 없는 판 — 살아 있다(평소 길에 중계 왕복을 더하지 않는다)
  return (await deps.centralGone(sessionId).catch(() => null)) === true ? stoppedOf(st, memberId, false) : DELIVER;
}

/** 스냅샷 좌표로 넣다가 실패했다 — 그 컴퓨터가 «끝났다» 고 확답할 때만 stopped(그 밖의 실패는 원래 오류 그대로). */
export async function stoppedAfterNodeFailure(sessionId: string, memberId: string, nodeId: string, deps: PromptStopDeps): Promise<PromptStopped | null> {
  if ((await deps.nodeGone(nodeId, sessionId).catch(() => null)) !== true) return null;
  const st = await deps.state(sessionId).catch(() => undefined);
  return st ? stoppedOf(st, memberId, !!st.superseded_by) : null;
}

/** 화면이 읽는 409 — `stopped`·`canRevive` 를 본문에 싣는다(문구를 파싱하지 않게 — HttpError body 머리말). */
export function promptStopError(g: Exclude<PromptStop, { verdict: "deliver" }>): HttpError {
  if (g.verdict === "unreachable") {
    return new HttpError(409, "이 세션이 있는 컴퓨터가 세션 상태를 알려 주지 않아 말을 넣지 못했어요 — 잠시 후 다시 보내 주세요.", { body: { stopped: false } });
  }
  const msg = g.moved ? "이 세션은 이미 다른 세션으로 이어졌어요 — 이어진 세션에서 보내 주세요."
    : g.canRevive ? "멈춘 세션이에요 — 다시 띄운 뒤 이 말을 넣어야 합니다."
    : "멈춘 세션이에요 — 세션 주인만 다시 열 수 있어요.";
  return new HttpError(409, msg, { body: { stopped: true, canRevive: g.canRevive, moved: g.moved } });
}

async function promptStopDeps(): Promise<PromptStopDeps> {
  const reg = await import("../node/registry.js");
  const { relayNodeId } = await import("../node/self-node.js");
  const { sessionGoneVerdict } = await import("./tmux-exec.js");
  return {
    state: (id) => getSessionState(id),
    memberPcNode: (raw) => { const n = relayNodeId(raw, reg.isSelfNode); return n && !reg.isSessionHostNode(n) ? n : ""; },
    //  붙어 있으면 스냅샷을 믿지 않고 그 컴퓨터에 직접 묻는다. 끊겨 있으면 «모름» 이고, 꺼졌다고 알려 온 격리 실행만 «끝남» 이다(#6707).
    nodeGone: async (nodeId, id) => (reg.nodeOnline(nodeId) ? reg.nodeRpc<boolean>(nodeId, "gone", { id }).catch(() => null) : reg.nodeSessionGone(nodeId, id)),
    relist: (nodeId, id) => reg.nodeHasSession(nodeId, id),
    centralGone: (id) => sessionGoneVerdict(id),
  };
}

type CreatedNodeSession = Pick<SessionInfo, "id" | "harness" | "runtimeRaw">;

// 노드가 설정을 기록하는 도중 보낸 목록에는 하네스가 아직 shell로 보일 수 있다.
// 보류한 첫 입력에만, 방금 만든 바로 그 세션의 생성 응답으로 경로를 확정한다.
export function createdCodexStamp(sessionId: string, created?: CreatedNodeSession): string | undefined {
  if (created?.id !== sessionId || created.harness !== "codex") return undefined;
  const stamp = created.runtimeRaw;
  return stamp === CODEX_STAMP_TMUX || stamp === CODEX_STAMP_APP_SERVER ? stamp : undefined;
}

export async function deliverPrompt(sessionId: string, text: string, opts?: {
  owner?: string | null; nodeId?: string | null; firstPromptTrustOk?: boolean;
  createdNodeSession?: CreatedNodeSession;
}): Promise<DeliverResult> {
  if (!text.trim()) throw new HttpError(400, "보낼 내용이 없습니다");
  const owner = opts?.owner ?? null;
  //  #2600 T2 d6 — 좌표를 안 준 호출(리브 2턴 등)도 «정말 저쪽 기계인가» 로 가른다(remoteNodeOfSession — 라우트와 같은 함수).
  //   세션 호스트 좌표를 노드로 읽으면 매니지드 세션의 말이 아웃박스를 건너뛴다(routes.ts 프롬프트 라우트 머리말).
  const nodeId = opts?.nodeId !== undefined
    ? (opts.nodeId || "")
    : ((await import("../node/registry.js").then(({ remoteNodeOfSession }) => remoteNodeOfSession(sessionId, sessionGone))) ?? "");
  let stateLoaded = false;
  let st: Awaited<ReturnType<typeof getSessionState>> | undefined;
  const loadState = async (): Promise<Awaited<ReturnType<typeof getSessionState>>> => {
    if (!stateLoaded) { st = await getSessionState(sessionId); stateLoaded = true; }
    return st;
  };
  // 로컬은 살아 있는 tmux 옵션이 정본이고, 원격 노드는 노드 스냅샷이 정본이다. 종전에는 원격 세션에도 로컬
  // tmux 옵션만 물어 빈 하네스를 얻었고, Codex app-server 분기를 건너뛰어 아래 send-keys 가 셸에 프롬프트를 쳤다.
  // 노드 스냅샷에 값이 있으면 DB를 읽지 않는다 — 원격 전달은 DB 장애 때도 기존처럼 동작해야 한다.
  const createdStamp = nodeId ? createdCodexStamp(sessionId, opts?.createdNodeSession) : undefined;
  const observedHarness = createdStamp ? "codex" : nodeId
    ? (await import("../node/registry.js")).nodeSessionHarness(nodeId, sessionId)
    : await sessionHarnessKey(sessionId);
  const harnessKey = observedHarness || (await loadState())?.harness || "";
  const localState = nodeId ? undefined : await loadState();
  // ── claude 대화 런타임(#2439) — chat 모드 세션은 stream-json 프로세스가 대화를 쥔다. ──
  //  왜 codex 분기보다 먼저 보나: 두 분기는 배타적이고(하네스가 다르다) 순서에 의미는 없지만,
  //  **판정 조건이 같은 모양**(모드 + 살아있음)이라 나란히 두면 다음 하네스를 얹을 자리가 분명해진다.
  //  ⚠ codex 와 같은 이유로 «이 박스의 tmux 에 그 세션이 실제로 있나» 로 가른다 — 노드 등록 여부로
  //   가르면 게이트웨이 박스가 노드로도 등록된 배포에서 이 분기가 통째로 무시된다(#2055 실측 함정).
  //  ★ #2439 — 그 세션이 **어느 모드로 떴는지**를 본다(@box_runtime). 배포 기본만 보면 생성 당시의
  //   결정과 갈리고, 갈리면 pane 은 셸인데 대화는 아무도 안 받는 세션이 된다(2026-09-01 실측).
  const runtimeStamp = nodeId ? undefined : await sessionRuntimeStamp(sessionId);
  const runtimeChoice = runtimeStamp === "chat" ? "chat" as const : runtimeStamp === "terminal" ? "terminal" as const : undefined;
  if (sessionRuntimeMode({ harness: harnessKey, choice: runtimeChoice }) === "chat"
      && !(await sessionGone(sessionId))) {
    const { sendClaudeChat, ClaudeChatUnavailable } = await import("./harness-io/claude-chat-runtime.js");
    try {
      const dir = await sessionDir(sessionId);
      const osUser = await sessionOsUser(sessionId);
      //  ⚠ 하네스를 **넘긴다** — 런타임은 하네스 무관이고 표에서 argv·번역·인코딩을 꺼낸다.
      //   안 넘기면 claude 로 폴백해 «codex 세션에 claude 를 띄우는» 사고가 난다.
      //  ⚠ opencode 는 **비동기 준비**가 필요한 유일한 하네스다(서버 기동 → 세션 생성 → SSE).
      //   그래서 문이 따로다 — 여기서 갈라야 그 세 단계가 실제로 돈다.
      let r: { convId: string };
      if (harnessKey === "cursor") {
        const { ensureCursorChat, sendCursorChat } = await import("./harness-io/claude-chat-runtime.js");
        const e = await ensureCursorChat({ sessionId, harness: harnessKey, cwd: dir, osUser, convId: localState?.claude_session_id || null, model: localState?.flags?.["--model"] });
        if (!sendCursorChat(e, text)) throw new ClaudeChatUnavailable("cursor 에 말을 걸지 못했습니다");
        r = { convId: e.convId };
      } else if (harnessKey === "grok") {
        //  ACP — 핸드셰이크(initialize→session/new)가 먼저다. 세션 id 없이 보내면 -32602 가 돌아온다.
        const { ensureGrokChat, sendGrokChat } = await import("./harness-io/claude-chat-runtime.js");
        const e = await ensureGrokChat({ sessionId, harness: harnessKey, cwd: dir, osUser, convId: localState?.claude_session_id || null });
        if (!sendGrokChat(e, text)) throw new ClaudeChatUnavailable("grok 에 말을 걸지 못했습니다");
        r = { convId: e.convId };
      } else if (harnessKey === "antigravity") {
        //  턴마다 프로세스 — 파이프가 계속 사는 게 아니라 이 호출이 한 턴을 돌린다.
        const { ensureAntigravityChat } = await import("./harness-io/claude-chat-runtime.js");
        const e = await ensureAntigravityChat({ sessionId, harness: harnessKey, cwd: dir, osUser, convId: localState?.claude_session_id || null });
        if (!e.conn.send(text)) throw new ClaudeChatUnavailable("antigravity 턴을 시작하지 못했습니다");
        r = { convId: e.convId };
      } else if (harnessKey === "opencode") {
        const { ensureOpencodeChat } = await import("./harness-io/claude-chat-runtime.js");
        const e = await ensureOpencodeChat({ sessionId, harness: harnessKey, cwd: dir, osUser, convId: localState?.claude_session_id || null });
        //  전송이 «줄» 을 REST 로 옮긴다(opencode 는 쓰기 주소가 따로다 — chat-transport 머리말).
        if (!e.conn.send(text)) throw new ClaudeChatUnavailable("opencode 에 말을 걸지 못했습니다");
        r = { convId: e.convId };
      } else {
        //  #4427 — 판(pane)의 claude 와 같은 판정(claude-ai-connectors-policy). 프로세스를 처음 띄울 때만 뜻이 있어,
        //   이미 살아 있는 런타임이면 정책을 다시 읽지 않는다(메시지마다 DB 왕복을 늘리지 않게).
        const { isClaudeChatLive } = await import("./harness-io/claude-chat-runtime.js");
        const { claudeAiConnectorsBlocked } = await import("./claude-ai-connectors-policy.js");
        const blockClaudeAiConnectors = !isClaudeChatLive(sessionId) && await claudeAiConnectorsBlocked(harnessKey);
        r = await sendClaudeChat({ sessionId, harness: harnessKey, text, cwd: dir, osUser, convId: localState?.claude_session_id || null, blockClaudeAiConnectors });
      }
      //  ★ **대화 id 를 적는다.** 화면이 대화 파일을 찾는 유일한 단서가 이 매핑이다(chat-routes:
      //   «매핑이 없으면 404 가 정답이다 — 폴더의 최신 파일을 집지 않는다»). 종전엔 세션 **안에서** 도는
      //   훅(work-flag)만 이 값을 보고했는데, 대화 런타임은 우리가 띄운 프로세스라 그 훅이 보고하기 전까지
      //   화면이 파일을 못 찾는다 — 보통 툴을 한 번 쓴 뒤에야 보고되므로 **그 사이의 중간 응답이 통째로
      //   안 보이고 최종 답만 뜬다**(2026-09-01 상민님 신고). 우리는 첫 줄에서 이미 그 id 를 안다.
      //  ⚠ best-effort 다 — 실패해도 배달은 성공이다(훅이 뒤늦게 같은 값을 보고한다).
      if (r.convId && r.convId !== localState?.claude_session_id && localState?.owner) {
        const { setClaudeSessionId } = await import("../sessions/session-state.js");
        void setClaudeSessionId(sessionId, r.convId, localState.owner).catch((err) =>
          logger.warn({ id: sessionId, err: (err as Error)?.message }, "대화 id 매핑 기록 실패 — 훅 보고를 기다린다"));
      }
      return { ok: true, delivered: true, transport: "chat-runtime", thread_id: r.convId, steered: false };
    } catch (e) {
      if (!(e instanceof ClaudeChatUnavailable)) throw e;
      //  ★ 실패하면 **반드시 종전 경로로 폴백**한다(codex 와 같은 규약). 대화 런타임은 새 경로라
      //   폴백이 없으면 그 자체가 장애가 된다. 폴백했다는 사실은 응답에 실어 화면이 이유를 말하게 한다.
      logger.warn({ id: sessionId, err: (e as Error).message }, "claude 대화 런타임 전송 실패 — 종전 경로로 폴백");
    }
  }

  // ── codex app-server 모드(#2055) — 글자를 화면에 '넣는' 대신 **프로토콜로 보낸다**. ──
  //  ⚠ **노드 판정보다 먼저** 본다(실측 2026-08-26, dev): 게이트웨이 박스가 노드로도 등록돼 있으면
  //   그 박스의 **로컬 세션까지 노드 스냅샷에 잡혀**(applyLiveTheme 주석과 같은 함정) 아래 노드 릴레이로
  //   빠져 이 분기가 통째로 무시됐다 — 응답이 `{ok:true}` 한 줄로 와서 겉으론 성공처럼 보인다.
  //   그래서 '노드에 등록됐나'가 아니라 **'이 박스의 tmux 에 그 세션이 실제로 있나'** 로 가른다.
  //  #4135 — **그 세션의 표식**으로 가른다(배포 기본이 아니라). 배포 기본만 보면 기본을 뒤집는 순간 이미 떠 있는
  //   세션의 판정까지 뒤집혀, app-server 세션(pane=셸)에 send-keys 가 들어간다 — 사람의 프롬프트가 셸 명령이 된다(#3982).
  if (!nodeId && codexChatMode({ harness: harnessKey, stamp: runtimeStamp }) === "app-server"
      && !(await sessionGone(sessionId))) {
    //  아웃박스+send-keys 는 pane 화면을 읽어 타이밍을 맞추는 경로라, 로그인·대화상자에 걸리면 배달이 지연되거나
    //  조용히 사라진다. app-server 는 turn/start 의 **응답으로 성공/실패가 온다** — 애매함이 없다.
    //  ⚠ 실패해도 아웃박스로 폴백하지 않는다. 이 모드의 pane 은 zsh/PowerShell 셸이라, 아웃박스의 send-keys는
    //   사람의 프롬프트를 셸 명령으로 실행한다(#3982). 실패를 응답으로 드러내야 재시도할 수 있다.
    const { sendCodexChat, CodexChatUnavailable } = await import("./harness-io/codex-chat-runtime.js");
    try {
      const dir = await sessionDir(sessionId);
      const osUser = await sessionOsUser(sessionId);
      const r = await sendCodexChat({
        sessionId, text, cwd: dir, osUser, threadId: localState?.claude_session_id || null,
        readOnly: localState?.read_only, incognito: localState?.incognito,
      });
      // 스레드 id **와 대화 파일 경로**를 세션 상태에 남긴다 — 게이트웨이가 재시작해도 같은 대화로 이어 붙고,
      //  화면이 대화를 읽는 유일한 단서가 남는다(app-server 턴에서는 세션 안 훅이 돌지 않는다, 실측 2026-08-26).
      await rememberCodexThread({
        sessionId, threadId: r.threadId, owner: owner ?? "", osUser,
        knownThreadId: localState?.claude_session_id, knownPath: localState?.transcript_path,
      });
      // steered = 새 턴이 아니라 **도는 턴에 얹었다**. 화면이 그 말풍선을 다르게 말할 수 있게 사실대로 싣는다.
      return { ok: true, delivered: true, transport: "app-server", thread_id: r.threadId, steered: !!r.steered };
    } catch (e) {
      if (!(e instanceof CodexChatUnavailable)) throw e;
      throw new HttpError(503, `Codex 대화 통로로 보내지 못했습니다 — ${(e as Error).message}`);
    }
  }
  if (!nodeId) {
    // 이 박스 세션 — 아웃박스(#1753)로. 곧바로 send-keys 하지 않는다: 로그인·대화상자에 멈춘 세션이면 글자가 조용히
    //  사라진다(실측). 배달자가 입력창을 확인하고 넣고, 트랜스크립트 에코로 delivered 를 확정한다. 화면은 seq 로 상태를 따라간다.
    const { enqueuePrompt } = await import("../sessions/session-outbox.js");
    const q = await enqueuePrompt(sessionId, text);
    return { ok: true, queued: true, outbox_id: q.id, seq: q.seq };
  }
  const kept = opts?.firstPromptTrustOk === undefined ? await queueTracked(sessionId, text) : null;
  if (kept) return kept;
  return sendToNode(nodeId, sessionId, text, { owner, harnessKey, createdStamp, firstPromptTrustOk: opts?.firstPromptTrustOk });
}

/** 노드 세션에 말을 보낸다 — 대화 런타임과 PTY 중 어느 쪽인지 위 헬퍼(deliverPromptToNode) 한 곳에서 가른다. */
export async function sendToNode(nodeId: string, sessionId: string, text: string, opts: { owner?: string | null; harnessKey?: string; createdStamp?: string; firstPromptTrustOk?: boolean } = {}): Promise<DeliverResult> {
  const { nodeRpc, nodeSessionHarness } = await import("../node/registry.js");
  const harnessKey = opts.harnessKey ?? (nodeSessionHarness(nodeId, sessionId) || (await getSessionState(sessionId))?.harness || "");
  const owner = opts.owner ?? null;
  const { injectPrompt } = await import("../node/session-inject.js");
  return deliverPromptToNode({ harness: harnessKey, stamp: opts.createdStamp ?? await nodeSessionStamp(nodeId, sessionId) }, {
    chatSend: () => nodeRpc(nodeId, "chatSend", { id: sessionId, text, harness: harnessKey }),
    inject: opts.firstPromptTrustOk === undefined
      ? () => injectPrompt(sessionId, text, { harness: harnessKey, nodeId })
      : async () => {
        await nodeRpc(nodeId, "injectFirstPrompt", {
          id: sessionId, harness: harnessKey, text, trustOk: opts.firstPromptTrustOk,
        });
      },
    remember: async (convId) => {
      if (!owner) return;
      const { setNodeSessionMap } = await import("../sessions/session-state.js");
      await setNodeSessionMap(sessionId, nodeId, convId, owner).catch(() => false);
    },
    warn: (error) => logger.warn({ id: sessionId, err: error }, "노드 대화 런타임 전송 실패 — 종전 릴레이로"),
  });
}
