// 떠 있는 세션에 글자(프롬프트)를 넣는 **한 통로** — POST /api/ui/terminal/sessions/:id/prompt 의 본체(#1664)이자,
// 서버가 스스로 세션에 지시를 넣을 때(리브 2턴 #1631)도 여길 탄다. 통로를 늘리지 않는다.
//
//  판정 순서(실측 근거는 각 분기 주석):
//   ① 없앤 대화 모드로 열린 채 남은 세션 — 판이 셸이라 치지 않는다. 사람에게 사유를 돌려준다(legacy-chat-session.ts).
//   ② 이 박스의 세션 — 아웃박스(#1753): 로그인·대화상자에 멈춘 세션이면 글자가 조용히 사라지므로 곧바로 send-keys 하지 않는다.
//   ③ 노드(멤버 PC) 세션 — 파일·tmux 가 그 컴퓨터에 있어 아웃박스 배달자가 닿지 않는다. 릴레이(injectPrompt).
//  접근 판정(canAttach·nodeCanAttach)은 **여기 없다** — 라우트(사람 요청)가 한다. 서버 내부 호출은 이미 그 세션의 주인을 안다.
import { gatewayCapability } from "../sessions/gateway-capabilities.js";
import { HttpError } from "../http/rest-util.js";
import { CHAT_MODE_GONE, openedInChatMode, STAMP_TERMINAL, STAMP_UNREAD } from "./legacy-chat-session.js";
import type { SessionInfo } from "./catalog.js";
import { sessionGone } from "./terminal-sessions.js";
import { acceptPrompt, getSessionState } from "../sessions/session-state.js";
import { withNodeSend } from "./node-send-limit.js";
import type { OwnSource } from "../agent-runtime/dispatched-turn.js";

/**
 * 그 세션의 표식 **원시값**(tmux 옵션 `@box_runtime`) — «안 적힘»(undefined)과 «못 읽음»(STAMP_UNREAD)을 가른다(#5332).
 */
async function sessionRuntimeStamp(id: string): Promise<string | undefined> {
  const { getOptStrict } = await import("./tmux-exec.js");
  try {
    const v = String((await getOptStrict(id, "@box_runtime")) || "").trim();
    return v || undefined;
  } catch { return STAMP_UNREAD; }
}

/** 노드 세션의 표식 — 그 노드가 올린 스냅샷 행에서 읽는다(왕복 없음, 메모리 레지스트리). */
async function nodeSessionStamp(nodeId: string, sessionId: string, deps?: { row?: (n: string, s: string) => { row: boolean; stamp?: string }; sleep?: (ms: number) => Promise<void> }): Promise<string | undefined> {
  //  #5332 — 스냅샷에 그 **행이 아예 없으면**(갓 만든 · 갓 복원한 세션 — 노드가 다음 스냅샷을 올리기 전 몇 초) «표식 없음» 이 아니다.
  //   잠깐 기다려 보고, 그래도 없으면 «못 읽음» 이다. 옛 세션으로 오인하면 갓 연 세션의 첫 말이 막힌다.
  try {
    const { nodeSessionRuntimeRow } = await import("../node/registry.js");
    const look = deps?.row ?? nodeSessionRuntimeRow;
    const sleep = deps?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < 8; i++) {
      const r = look(nodeId, sessionId);
      if (r.row) return r.stamp;
      await sleep(500);
    }
    return STAMP_UNREAD;
  } catch { return undefined; }
}
export const __nodeSessionStampForTest = nodeSessionStamp;

/** #1683 후속2 — 그 세션이 어느 하네스로 떴나(tmux 세션 옵션 @box_harness). 모르면 빈 문자열. */
export async function sessionHarnessKey(id: string): Promise<string> {
  try { const { getOpt } = await import("./tmux-exec.js"); return String((await getOpt(id, "@box_harness")) || ""); }
  catch { return ""; }
}

export type DeliverResult = (
  | { ok: true; queued: true; outbox_id: number; seq: number; transport?: "outbox"; fallback?: string }
  | { ok: true }) & { run?: string };

/** 사람이 보낸 말은 그대로 보내고, 서버나 앱이 넣는 글(source)은 번호와 계기를 붙여 보낸다. */
const sendAs = async (sessionId: string, text: string, source: OwnSource | undefined, send: () => Promise<DeliverResult>): Promise<DeliverResult> =>
  source ? (await import("../agent-runtime/dispatched-turn.js")).dispatchOwn(sessionId, text, source, send) : send();

/**
 * 노드 세션에 말을 보내는 마지막 갈래. 없앤 대화 모드로 열린 세션의 판은 **셸**이라, 거기 치면 사람의 말이 zsh/PowerShell 명령이 된다(#3982).
 */
export async function deliverPromptToNode(o: { harness: string; stamp?: string }, inject: () => Promise<void>): Promise<DeliverResult> {
  if (openedInChatMode(o)) throw new HttpError(409, CHAT_MODE_GONE);
  await inject();
  return { ok: true };
}

export const SESSION_NOT_FOUND = "없거나 접근할 수 없는 세션입니다";

/**
 * #6704 — 끊기면 중앙이 이어받는 세션의 말은 중앙에 먼저 적고 보낸다. 노드에만 보내면 그 컴퓨터가 꺼졌을 때 무엇을 부탁받았는지 알 수 없다.
 *  꺼진 컴퓨터의 쉬던 세션이면 이 말이 중앙이 이어받는 계기다. 그런 세션이 아니면 null.
 */
async function queueTracked(sessionId: string, text: string, source?: OwnSource): Promise<DeliverResult | null> {
  const tracked = gatewayCapability("trackedSession"), at = await tracked?.at(sessionId).catch(() => null);
  if (!tracked || !at) return null;
  const [{ enqueuePrompt }, { nodeOnline }] = await Promise.all([import("../sessions/session-outbox.js"), import("../node/registry.js")]);
  return sendAs(sessionId, text, source, async () => {
    const q = await enqueuePrompt(sessionId, text);
    if (at !== "moving" && !nodeOnline(at.node)) void tracked.lost(sessionId).catch(() => undefined);
    return { ok: true, queued: true, outbox_id: q.id, seq: q.seq };
  });
}

/**
 * **사람 요청**으로 세션에 글을 넣는 한 통로 — POST …/sessions/:id/prompt 라우트와 앱 화면의 chat-send(#4594)가 같이 쓴다.
 *  접근 판정이 여기 있다(deliverPrompt 는 서버 내부 호출도 타므로 판정이 없다): «정말 저쪽 기계인가»(remoteNodeOfSession — #2600 T2 d6)로
 *  갈라 노드면 nodeCanAttach, 아니면 canAttach. 두 호출부가 판정을 따로 베끼면 하나만 고쳐지는 날이 온다 — 그래서 한 함수다.
 */
export async function deliverPromptForMember(sessionId: string, memberId: string, text: string, source?: OwnSource): Promise<DeliverResult> {
  if (!text.trim()) throw new HttpError(400, "보낼 내용이 없습니다");
  const { remoteNodeOfSession, nodeCanAttach, nodeOnline } = await import("../node/registry.js");
  const { canAttach } = await import("./terminal-sessions.js");
  const { requireAgentReady } = await import("../agent-runtime/session-agent-handoff.js");
  // 이전 실행을 보관했거나 위치가 아직 확인되지 않아도 본인에게는 이어서 여는 방법을 알린다.
  await requireAgentReady(sessionId, memberId);
  //  #6704 — 옮기는 사이이거나 그 컴퓨터가 꺼져 있으면 붙어 볼 세션이 없다. 거절하지 않고 적어 둔다 — 도착하거나 이어받은 자리에서 이 순서대로 전한다.
  const at = await gatewayCapability("trackedSession")?.at(sessionId).catch(() => null);
  if (at && (at === "moving" || !nodeOnline(at.node))) {
    const st = await getSessionState(sessionId);
    if (!st || (st.owner !== memberId && !(st.invites ?? []).includes(memberId))) throw new HttpError(404, SESSION_NOT_FOUND);
    const queued = await queueTracked(sessionId, text, source);
    if (queued) return queued;   // 그사이 고르기가 그만됐으면 평소 길로 보낸다
  }
  let nodeId = (await remoteNodeOfSession(sessionId, sessionGone)) ?? "";
  if (nodeId) {
    const v = await nodeCanAttach(nodeId, sessionId, memberId);
    if (!v.ok) throw v.code === 4462 ? new HttpError(503, "이 세션을 실행하는 컴퓨터가 꺼져 있거나 연결이 끊겼습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요.") : new HttpError(v.code === 4410 ? 404 : 403, v.reason);
  } else if (!(await canAttach(sessionId, memberId))) {
    throw new HttpError(404, SESSION_NOT_FOUND);
  }
  //  #5620 — 멈춘 세션에 보낸 말을 큐에 묻지 않는다(promptStop 머리말). 접근 판정 **뒤에** 본다 — 못 붙는 사람에게 생사를 알리지 않는다.
  const deps = await promptStopDeps();
  const gate = await promptStop(sessionId, memberId, nodeId, deps);
  if (gate.verdict !== "deliver") throw promptStopError(gate);
  if (gate.nodeId) nodeId = gate.nodeId;   // 방금 연 세션이라 목록에 없었고, 그 컴퓨터가 살아 있다고 답했다
  try {
    return await deliverPrompt(sessionId, text, { nodeId, source });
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
    return new HttpError(409, "이 세션을 실행하는 컴퓨터에서 세션 상태를 받지 못해 메시지를 전달하지 못했습니다. 잠시 뒤 다시 보내 주세요.", { body: { stopped: false } });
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
  return created.runtimeRaw === STAMP_TERMINAL ? STAMP_TERMINAL : undefined;
}

export async function deliverPrompt(sessionId: string, text: string, opts?: {
  nodeId?: string | null; firstPromptTrustOk?: boolean;
  createdNodeSession?: CreatedNodeSession;
  /** 사람이 아니라 서버나 앱이 넣는 글이면 그 계기. 실행 이력에 사람의 요청과 따로 적는다. */
  source?: OwnSource;
}): Promise<DeliverResult> {
  if (!text.trim()) throw new HttpError(400, "보낼 내용이 없습니다");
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
  // tmux 옵션만 물어 빈 하네스를 얻었다.
  // 노드 스냅샷에 값이 있으면 하네스 확인을 위해 장부를 다시 읽지 않는다. 담당은 전송 직전에 확인한다.
  const createdStamp = nodeId ? createdCodexStamp(sessionId, opts?.createdNodeSession) : undefined;
  const observedHarness = createdStamp ? "codex" : nodeId
    ? (await import("../node/registry.js")).nodeSessionHarness(nodeId, sessionId)
    : await sessionHarnessKey(sessionId);
  const harnessKey = observedHarness || (await loadState())?.harness || "";
  //  없앤 대화 모드로 열린 채 남은 세션이면 큐에 넣지 않고 곧바로 알린다 — 판이 셸이라 입력창이 영영 안 뜬다(legacy-chat-session.ts).
  if (!nodeId && openedInChatMode({ harness: harnessKey, stamp: await sessionRuntimeStamp(sessionId) })) throw new HttpError(409, CHAT_MODE_GONE);
  if (!nodeId) {
    // 이 박스 세션 — 아웃박스(#1753)로. 곧바로 send-keys 하지 않는다: 로그인·대화상자에 멈춘 세션이면 글자가 조용히
    //  사라진다(실측). 배달자가 입력창을 확인하고 넣고, 트랜스크립트 에코로 delivered 를 확정한다. 화면은 seq 로 상태를 따라간다.
    const { enqueuePrompt } = await import("../sessions/session-outbox.js");
    return sendAs(sessionId, text, opts?.source, async () => {
      const q = await enqueuePrompt(sessionId, text);
      return { ok: true, queued: true, outbox_id: q.id, seq: q.seq };
    });
  }
  const kept = opts?.firstPromptTrustOk === undefined ? await queueTracked(sessionId, text, opts?.source) : null;
  if (kept) return kept;
  return sendAs(sessionId, text, opts?.source, () => sendToNode(nodeId, sessionId, text, { harnessKey, createdStamp, firstPromptTrustOk: opts?.firstPromptTrustOk }));
}

/**
 * 노드 세션에 말을 보낸다 — 보내도 되는 세션인지는 위 헬퍼(deliverPromptToNode)가 가른다.
 *  컴퓨터에 보내기 전에 막힌 실패에는 nodeRpc 와 같은 «안 갔다»(sent=false)를 새긴다. 부르는 쪽은 이 표식이 있는 말만 다시 보낸다.
 */
export async function sendToNode(nodeId: string, sessionId: string, text: string, opts: { harnessKey?: string; createdStamp?: string; firstPromptTrustOk?: boolean } = {}): Promise<DeliverResult> {
  let handed = false;
  try {
    const { nodeRpc, nodeSessionHarness } = await import("../node/registry.js");
    const harnessKey = opts.harnessKey ?? (nodeSessionHarness(nodeId, sessionId) || (await getSessionState(sessionId))?.harness || "");
    const { injectPrompt } = await import("../node/session-inject.js");
    return await deliverPromptToNode({ harness: harnessKey, stamp: opts.createdStamp ?? await nodeSessionStamp(nodeId, sessionId) },
      () => withNodeSend(nodeId, () => acceptPrompt(sessionId, async () => {
        handed = true;
        if (opts.firstPromptTrustOk === undefined) {
          await injectPrompt(sessionId, text, { harness: harnessKey, nodeId });
        } else {
          await nodeRpc(nodeId, "injectFirstPrompt", { id: sessionId, harness: harnessKey, text, trustOk: opts.firstPromptTrustOk });
        }
      })));
  } catch (e) {
    if (!handed && e instanceof Error) Object.assign(e, { sent: false });
    throw e;
  }
}
