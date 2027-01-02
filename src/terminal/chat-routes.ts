// 세션 대화창 라우트(#1719) — 새 셸(v2)의 세션 화면이 **터미널 대신 말풍선**으로 라이브 세션을 보이기 위한 두 통로.
//
//  ── 왜 ──
//  세션 화면의 가운데는 지금까지 웹터미널(xterm iframe)이었다. 리브(#1631)가 터미널을 걷어낸 이유가 여기에도 그대로
//  적용된다 — 까만 화면은 라이블리를 모르는 사람에게 무섭고, 대화의 구조(무엇을 물었고 무엇을 했나)가 안 보인다.
//  하네스들은 대화를 디스크에 **블록 단위로 즉시** append 하므로(claude jsonl · grok updates.jsonl · agy 스텝 로그 …), 그 파일을
//  오프셋부터 이어 읽으면 터미널을 안 보고도 같은 대화를 라이브로 따라갈 수 있다. 리브 turn 파일을 당겨 읽는 방식(web/liv-chat.ts
//  POLL_MS)과 같은 원리다.
//
//  ── 무엇 ──
//   GET  /api/ui/terminal/sessions/:id/transcript?from=&to=&tail=  — 이 박스의 대화 파일 창을 **공통 ChatLine ndjson** 으로. 화면이 렌더.
//   POST /api/ui/terminal/sessions/:id/keys {action}                — approve(승인·기본 선택) / deny(거부) / interrupt(중단) 한 동작.
//   글자(프롬프트)를 보내는 건 기존 POST …/prompt(#1664)를 그대로 쓴다 — 통로를 늘리지 않는다.
//
//  ── 하네스 무관(#1746) ──
//  파일이 어디 있고 어떻게 생겼고 승인이 어떤 키인지는 이 파일이 모른다 — 전부 harness-io/adapter.ts 의 어댑터가 답한다:
//   · 위치: 훅이 보고한 transcript_path(org_session_state, 세션 안에서 보고) 1급 → 소유자 뿌리 안인지 검증(locate.ts) → 없으면 규약 폴백.
//   · 모양: 어댑터 parse 가 원문을 공통 ChatLine 으로(줄 경계 정렬은 window.ts, 창 사이 파서 상태는 parse-cache.ts).
//   · 승인: 어댑터 answer 가 동작→키. 없는 하네스는 409 — 화면이 버튼을 안 그린다(SessionInfo.chat 능력 요약).
//  종전엔 이 세 축이 claude 하드코딩이라 비-Claude 세션은 404→빈 화면이었다([[session-chat-harness-parity-gap-1719]]).
//
//  ── 인가 ──
//  둘 다 **canAttach 와 동급**(입장할 수 있으면 터미널에서 직접 읽고 칠 수 있는 것과 같은 일이라 더 좁힐 이유가 없고,
//  더 넓히면 남의 대화를 읽거나 남의 AI 에게 Enter 를 치는 통로가 된다). tmux 에 없는(죽은) 세션의 기록 읽기는
//  세션 상세(GET …/sessions/:id)의 restorable 규칙과 같다 — 소유자·admin, 프로젝트 세션이면 전원(#452).
//
//  ── 안 하는 것 ──
//  · 노드(멤버 PC) 세션은 gateway가 보관한 thread id로 노드의 하네스 기록을 제한 청크로 읽는다(#3982·#3870).
//    Codex app-server 턴에는 Stop 훅이 돌지 않고, Claude도 노드 파일이 중앙에 없는 동안엔 중앙 기록이 빌 수 있어
//    그 폴백만으로는 Windows·macOS 모두 답과 런타임 모델·추론강도가 사라진다.
//  · 대화 id 를 **추측하지 않는다**(sessions.ts restore 원칙) — work-flag 훅이 보고한 매핑이 없으면 404.
//
//  ── 파일이 어디 있나(#1437 ②) ──
//  박스 세션의 파일도 게이트웨이 로컬 fs 가 아닐 수 있다 — 매니지드(중앙 게이트웨이·마운트 0)에선 실행 노드의 멤버 홈이다.
//  그래서 여기서 fsp 를 직접 부르지 않고 harness-io/transcript-fs 파사드(로컬 | 멤버 실행환경 중계)를 탄다 — 파일 API 가
//  memberSpawn seam 을 타는 것과 같은 자리·같은 교리. 중계가 없는 배포는 종전 로컬 읽기 그대로다.
import type express from "express";
import type { LivelyUser } from "../context.js";
import { wrap, HttpError } from "../http/rest-util.js";
import { canAttach, sessionGone } from "./terminal-sessions.js";
import { sessionVisible } from "./write-cap.js";
import { hiddenProjects } from "../v6/visibility.js";
import { getSessionState, sessionConvsFor, dirSharedWithOtherSession, convsTakenByOtherSession, nodeSessionMapFor } from "../sessions/session-state.js";
import { isChatKey, sendKeyToSession, type ChatKey } from "./send-keys.js";
import type { OutboxStepOutcome } from "./outbox-host-step.js";
import { nodeOfSession, nodeCanAttach, nodeSupports, nodeRpc, remoteNodeOfSession, nodeSessionHarness, isSelfNode, isSessionHostNode } from "../node/registry.js";
import { markSessionSeen } from "./phase.js";
import { markViewing, viewersOf, terminalViewersOf, leaveViewing, pushViewers, sweepPresence } from "./session-presence.js";   // #2116 — "지금 보고 있는 사람"(구글 문서식 얼굴 줄)
import { clientFingerprint } from "./attach-client-id.js";
import { logger } from "../log.js";
import { listMembers } from "../org/store.js";
import { currentTenant } from "../org/tenant-context.js";
import { transcriptRange } from "../sessions/transcript-range.js";
import { harnessIo, isChatAction, type ChatAction } from "./harness-io/adapter.js";
import { CONVERT_TARGETS } from "./harness-io/transcript-convert.js";
import { readAlignedWindow, type AlignedWindow } from "./harness-io/window.js";
import { parseWindow } from "./harness-io/parse-cache.js";
import { toNdjson, THIN_MAX_BYTES, THIN_CHAIN_MAX_BYTES } from "./harness-io/chat-line.js";
import { resolveConvChain, readThinChain, convUuidsInDir, knownConvFiles, headTitleHeader, type ConvChainReport } from "./harness-io/conv-chain.js";
import { ownerHomes } from "./harness-io/locate.js";   // #6302 — 기록된 대화 경로는 그 주인의 뿌리 안일 때만 믿는다
import { ownedSessionTitle, ownedSessionHasLog } from "../v6/session-log-store.js";   // #6308 — 앞이 잘린 얇은 판의 «처음» 제목
import { harnessOf, resolveTranscript } from "./transcript-locate.js";   // #3699 — «어느 파일인가» 는 한 벌
import { readNodeTranscript } from "./node-chat-transcript.js";

const userOf = (req: express.Request): LivelyUser => (req.auth?.extra ?? {}) as unknown as LivelyUser;
const idOf = (u: LivelyUser): string => u.userId || u.email || "";

// 세션에 붙을 수 있나(라이브) 또는 죽었어도 그 기록을 볼 수 있나. 못 보면 throw.
//  ★ #5598(2026-11-22) — 대화는 **세션을 볼 수 있는 사람만** 읽는다(#1876: 주인 · 초대받은 사람, 관리자 예외 없음).
//   종전엔 «주인 · 관리자 · 프로젝트에 묶인 세션(project_id>0)» 이면 통과했다 — #1876 이전(#452 공동 세션) 규칙이 이 한 곳에 남아,
//   세션 화면은 막히는데 이 주소로는 초대받지 않은 구성원이 프로젝트 세션의 대화 전체를, 관리자는 모든 세션의 대화를 읽었다
//   (세션 id 는 태스크 상세의 sessions 에 그대로 나온다). 그 프로젝트가 나에게 감춰져 있어도 통과했다.
//   죽은 세션도 같은 자(sessionVisible — 목록 · 입장과 한 벌)로 잰다. 관리자는 메타(이름 · 상태)와 멈추기 · 회수만 한다.
async function gateRead(id: string, req: express.Request, allowRemoteNode = false): Promise<string | null> {
  const u = userOf(req); const uid = idOf(u);
  if (!uid) throw new HttpError(403, "사용자 신원이 없습니다");
  // ⚠ '노드에 등록됨'과 '파일이 저쪽에 있음'은 다르다(#2055 실측 2026-08-26): 게이트웨이 박스가 노드로도
  //  등록돼 있으면 **이 박스의 로컬 세션까지** 노드 스냅샷에 잡힌다(applyLiveTheme·prompt 라우트가 이미 같은
  //  함정을 겪었다). 그때 여기서 409 로 물러나면 화면은 중앙 기록으로 폴백하는데, 그 기록은 아직 비어 있어
  //  **대화창이 통째로 빈 채로 남는다**. 이 박스의 세션이면 로컬 파일로 답한다.
  //  #2600 T2 d6 — «정말 저쪽인가» 는 `remoteNodeOfSession` 한 곳이 답한다: 세션 호스트 좌표는 같은 tmux 라
  //   묻지 않고, 소유가 넘어간 테넌트면 호스트 스냅샷으로 답한다(종전엔 대화창을 열 때마다 has-session — 분당 10).
  const nodeId = await remoteNodeOfSession(id, sessionGone);
  if (nodeId) {
    const v = await nodeCanAttach(nodeId, id, uid);
    if (v.ok) {
      if (allowRemoteNode) return nodeId;
      throw new HttpError(409, "node");
    }
    // 종료 확답은 기록 삭제가 아니다. 읽기만 저장된 세션의 권한으로 다시 판정한다.
    if (!allowRemoteNode || v.code !== 4410) throw new HttpError(v.code === 4410 ? 404 : v.code === 4462 ? 503 : 403, v.reason);
  }
  const st = await getSessionState(id);
  // canAttach는 저장된 소유권으로도 true다. 그것을 로컬 실행의 증거로 쓰지 않는다.
  if (allowRemoteNode && st?.node_id && !isSelfNode(st.node_id) && !isSessionHostNode(st.node_id)) {
    if (await deadSessionReadable(st, uid)) return st.node_id;
    throw new HttpError(403, "세션에 접근할 수 없습니다");
  }
  if (await canAttach(id, uid)) return null;
  if (st && await deadSessionReadable(st, uid)) return null;
  throw new HttpError(403, "세션에 접근할 수 없습니다");
}

/** (#5598) 끝난 세션의 대화를 이 사람이 읽어도 되나 — 목록 · 입장과 같은 술어. 감춘 프로젝트 판정을 못 하면 초대자에겐 닫는다(sessionVisible 머리말). */
export async function deadSessionReadable(
  st: { owner?: string | null; invites?: string[] | null; dir?: string | null; project_id?: number | null },
  uid: string,
): Promise<boolean> {
  if (!uid) return false;
  if (st.owner === uid) return true;
  const hidden = await hiddenProjects(uid).catch(() => undefined);
  return sessionVisible({ owner: st.owner, invites: st.invites, dir: st.dir, projectId: st.project_id }, uid, hidden);
}

// #2116 — 지금 이 세션을 보고 있는 사람(얼굴 줄). **열람 도장(/seen)의 응답에 얹어** 돌려준다:
//  화면은 이미 보는 동안 15초마다 그 도장을 찍으므로(web/v2/main.ts SEEN_EVERY_MS), presence 전용 폴링을
//  새로 만들 이유가 없다. 이름은 명부에서 붙인다 — 화면이 id 만 받으면 '누구'인지 그릴 수 없다.
//  명부 조회가 실패해도 얼굴은 나간다(id 를 이름 자리에 쓴다) — 부가 정보 하나 때문에 도장을 실패시키지 않는다.
//  ⚠ 명부는 잠깐 재사용한다 — 이 함수는 **보고 있는 사람 수 × 15초마다** 불린다. 매번 org_member 를 훑을 이유가
//   없고(이름은 그 사이 거의 안 바뀐다), 바뀌어도 1분 안에 따라온다.
//  ⚠ 명부 기억은 **워크스페이스마다** 따로다(#3870) — 매니지드 공유 게이트웨이는 한 프로세스가 전 워크스페이스를 서빙한다.
//   하나로 두면 먼저 부른 워크스페이스의 명부가 1분 동안 다른 워크스페이스의 얼굴 이름이 된다(#4031 계열).
const nameMemo = new Map<string, { at: number; m: Map<string, string> }>();
const NAME_TTL_MS = 60_000;
async function memberNames(): Promise<Map<string, string>> {
  const ws = currentTenant()?.id ?? "";
  const hit = nameMemo.get(ws);
  if (hit && Date.now() - hit.at < NAME_TTL_MS) return hit.m;
  const m = new Map((await listMembers().catch(() => [])).map((x) => [x.id, x.display_name || x.id]));
  if (m.size) nameMemo.set(ws, { at: Date.now(), m });   // 빈 결과(조회 실패)는 기억하지 않는다 — 1분 동안 이름을 잃는다
  return m;
}
async function viewerFaces(sessionId: string): Promise<Array<{ id: string; name: string; term: boolean }>> {
  if (!viewersOf(sessionId).length) return [];
  const names = await memberNames();
  //  ⚠ 줄은 명부를 **기다린 뒤에** 읽는다(#3870) — 이 줄을 곧바로 밀기 때문이다. 기다리기 전에 읽으면 거의 동시에 온
  //   다른 도장·떠남이 새 줄을 민 뒤에 이 요청이 옛 줄을 다시 밀어, 얼굴이 잠깐 빠지거나 자리가 바뀐다.
  //  #4996 — term = 터미널로 보고 있고 손길이 있다(session-presence Stamp.term). 들어오는 사람의 화면이 이걸 보고 대화창으로 비켜 선다.
  const onTerm = new Set(terminalViewersOf(sessionId));
  return viewersOf(sessionId).map((id) => ({ id, name: names.get(id) || id, term: onTerm.has(id) }));
}

/** #4996 열람 도장이 실어 온 «터미널로 보나 · 손길이 있나». 안 실어 왔으면(구 화면) undefined — 그 사람의 값을 건드리지 않는다. */
function termOfStamp(body: unknown): boolean | undefined {
  const b = (body && typeof body === "object") ? body as Record<string, unknown> : {};
  if (b.view !== "term" && b.view !== "chat") return undefined;
  return b.view === "term" && b.active === true;
}

// 구 화면(Enter|Escape 키 이름)도 받는다 — 하위호환. 뜻은 claude 대화상자 기준(Enter=승인, Esc=중단)이었으므로 그대로 옮긴다.
function actionOf(body: Record<string, unknown>): ChatAction | null {
  if (isChatAction(body.action)) return body.action;
  if (isChatKey(body.key)) return body.key === "Enter" ? "approve" : "interrupt";
  return null;
}

/** 사람의 컴퓨터에서 도는 세션에 키를 누른다(#6707). 그 tmux 는 그 컴퓨터만 만질 수 있다. 이 걸음을 모르는 옛 판은 아무것도 누르지 않고 거절한다. */
async function pressOnNode(nodeId: string, id: string, key: ChatKey): Promise<void> {
  const r = !nodeSupports(nodeId, "outboxStep") ? null : await nodeRpc<OutboxStepOutcome>(nodeId, "outboxStep", { step: "press", id, key }).catch(() => ({ ok: false as const }));
  if (r?.ok) return;
  if (!r || "unsupported" in r) throw new HttpError(409, "이 세션을 실행하는 컴퓨터의 라이블리가 옛 버전이라 여기서 승인하거나 중단할 수 없습니다. 터미널에서 직접 누르거나 그 컴퓨터에서 라이블리를 업데이트해 주세요.");
  if ("reach" in r && r.reach === "gone") throw new HttpError(404, "이미 끝난 세션이라 승인하거나 중단할 수 없습니다.");
  throw new HttpError(503, "그 컴퓨터가 응답하지 않아 승인이나 중단이 전달됐는지 확인하지 못했습니다. 화면에서 확인한 뒤 다시 시도해 주세요.");
}

/**
 * 방금 누른 멈춤 — 세션마다 하나(#6844). 멈춤이 겹쳐 오면 첫 번째가 턴을 끊고 나머지는 빈 입력칸에 들어간다. Claude Code 는 빈 입력칸의 Esc 두 번을
 *  되감기(/rewind)로 받는다. 2026-12-24 에 한 세션이 1분 사이 여섯 번 눌렸다(무엇이 여섯 번 보냈는지는 기록이 없어 모른다). 그래서 이 요청이 들어온 뒤에
 *  누른 멈춤이 있으면 그것을 이 요청의 답으로 삼는다.
 */
const stops = new Map<string, { at: number; done: Promise<void> }>();
/** 누른 지 이만큼 안 된 멈춤도 같은 멈춤이다(연달아 누른 Esc). */
const STOP_AGAIN_MS = 1000;

/** 세션에 승인 · 거부 · 중단 키를 누른다 — 들어갈 수 있는 사람만. 대화창의 /keys 와 실행 목록의 멈춤(capabilities/runs)이 같이 쓴다. 누른 키를 돌려준다.
 *  from — 무엇으로 눌렀나. 기록에만 쓴다. */
export async function pressSessionKey(id: string, uid: string, action: ChatAction, from: Record<string, unknown> = {}): Promise<ChatKey> {
  const came = Date.now();
  //  ⚠ #2600 T2 d6 — «노드 좌표가 있다» 가 아니라 **«정말 저쪽 기계다»** 로 가른다(gateRead 와 같은 함수). 세션 호스트가
  //   상주하면 매니지드 세션 **전부**에 호스트 좌표가 붙어(스냅샷에서 되찾는다), 종전 `nodeOfSession(id)` 검사는 이
  //   게이트웨이의 세션에도 409 를 냈다 — 대화창의 승인·거부·중단이 전 테넌트 켜기(2026-09-11) 뒤로 전부 막히는 모양이다.
  const nodeId = await remoteNodeOfSession(id, sessionGone), v = nodeId ? await nodeCanAttach(nodeId, id, uid) : { ok: await canAttach(id, uid), code: 0 };
  if (!v.ok) throw v.code === 4410 ? new HttpError(404, "이미 끝난 세션이라 승인하거나 중단할 수 없습니다.") : v.code === 4462 ? new HttpError(503, "이 세션을 실행하는 컴퓨터가 꺼져 있거나 연결이 끊겼습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요.") : new HttpError(403, "세션에 접근할 수 없습니다");
  const st = await getSessionState(id);
  const harness = await harnessOf(id, st?.harness || (nodeId ? nodeSessionHarness(nodeId, id) : null));
  const io = harnessIo(harness);
  if (!io?.answer) throw new HttpError(409, `${io?.label || harness || "이"} 세션은 아직 이 화면에서 승인하거나 중단할 수 없습니다. 터미널에서 눌러 주세요.`);
  const key: ChatKey = io.answer(action);
  const press = (): Promise<void> => nodeId ? pressOnNode(nodeId, id, key) : sendKeyToSession(id, key);
  const seat = `${currentTenant()?.id ?? ""}|${id}`, last = action === "interrupt" ? stops.get(seat) : undefined, again = !!last && came < last.at + STOP_AGAIN_MS;
  logger.info({ id, userId: uid, action, again, waitMs: Date.now() - came, ...from }, "세션에 키를 누른다");
  if (again) { await last.done; return key; }
  //  하네스는 사람이 멈춘 것을 알려 오지 않는다(#6706). 거부도 도구 하나가 아니라 그 턴을 멈춘다.
  const watchStop = (): void => { void import("../agent-runtime/execution-watch.js").then((m) => m.stopPressed(id)).catch(() => { /* 턴이 끝났다는 보고가 뒤따른다 */ }); };
  if (action !== "interrupt") { stops.delete(seat); await press(); if (action === "deny") watchStop(); return key; }   // 승인 · 거부로 다시 돌기 시작한 것을 멈추는 것은 새 멈춤이다
  const stop = { at: Infinity, done: press() };   // 누르는 동안 들어온 것도 같은 멈춤이다
  stops.set(seat, stop);
  try { await stop.done; stop.at = Date.now(); } catch (err) { stops.delete(seat); throw err; }
  setTimeout(() => { if (stops.get(seat) === stop) stops.delete(seat); }, 60_000).unref();
  watchStop();
  return key;
}

export function registerSessionChatRoutes(app: express.Express, auth: express.RequestHandler): void {
  app.get("/api/ui/terminal/sessions/:id/transcript", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    const nodeId = await gateRead(id, req, true);
    res.setHeader("Cache-Control", "no-store");
    // ?uuid= — 이 박스의 **다른 대화 파일**(맥락 압축 전 파일 — 아래 X-Prev-Session 으로 알려준 것). 같은 실행 폴더·같은 소유자 뿌리
    //  안에서만 찾으므로 남의 대화를 가리킬 수 없다(박스 인가는 위 gateRead 가 이미 했다).
    const want = String(req.query.uuid ?? "").trim();
    if (want && !/^[A-Za-z0-9._-]{1,128}$/.test(want)) throw new HttpError(400, "uuid 형식 오류");
    if (nodeId) {
      // 구 노드에는 새 op를 보내지 않는다. 기존 409 폴백을 유지하고, 최신 노드만 하네스의 영속 기록을 직접 읽는다.
      if (!nodeSupports(nodeId, "chatTranscript")) throw new HttpError(409, "node");
      const mapped = (await nodeSessionMapFor([id])).get(id);
      if (!mapped || mapped.node_id !== nodeId) throw new HttpError(404, "이 세션에는 아직 볼 수 있는 대화가 없습니다. 첫 대화를 주고받으면 나타납니다.");
      // PC 프로세스가 없어져도 대화 파일은 남는다. 요청자가 아닌 서버의 저장 메타만 전달한다.
      const st = await getSessionState(id);
      const stored = st?.node_id === nodeId && st.dir && nodeSupports(nodeId, "chatTranscriptStored")
        ? { harness: st.harness, dir: st.dir, owner: st.owner } : undefined;
      // ?uuid는 압축 전 대화를 읽는 표면이다. 원격 노드는 현재 매핑만 서버가 소유하므로 다른 id를 임의로 넘기지 않는다.
      if (want && want !== mapped.conv_uuid) throw new HttpError(404, "요청한 원격 대화 기록을 찾지 못했습니다.");
      const got = await readNodeTranscript({
        nodeId,
        sessionId: id,
        threadId: mapped.conv_uuid,
        harness: nodeSessionHarness(nodeId, id),
        ...(stored ? { harness: stored.harness, stored } : {}),
        query: req.query as Record<string, unknown>,
        rpc: (node, op, args) => nodeRpc(node, op, args),
      });
      if (!got) throw new HttpError(404, "대화 기록 파일을 찾지 못했습니다. 아직 대화가 없거나 그 컴퓨터에서 파일을 읽을 수 없습니다.");
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("X-Log-Bytes", String(got.bytes));
      res.setHeader("X-Log-From", String(got.from));
      res.setHeader("X-Log-To", String(got.to));
      res.setHeader("X-Session-Uuid", got.uuid);
      res.setHeader("X-Harness", got.harness);
      res.end(got.ndjson);
      return;
    }
    //  ★ 어느 파일인가의 계산은 **transcript-locate 한 벌**이다(#3699) — 대화 파일 감시자가 같은 답을
    //   써야 «화면이 읽는 파일» 과 «감시자가 지켜보는 파일» 이 안 갈린다. 말(상태·문장)은 여기서 한다.
    const t = await resolveTranscript(id, want);
    //  매핑이 없으면 **404 가 정답이다 — cwd 규약 폴더를 훑어 최신 파일을 집지 않는다**(#1719 회귀, 3b36df18 되돌림).
    //  대화 파일엔 어느 박스의 것인지가 안 적혀 있고(claude jsonl 은 자기 conv uuid 만 안다), 폴더는 cwd 로만 갈려
    //  프로젝트 폴더 하나를 세션 여럿이 공유한다 — mtime 최신은 '내 대화'가 아니라 '지금 제일 시끄러운 세션'이다.
    //  실측(2026-08-18 dev): 그렇게 집었더니 남의 세션 대화가 폴링마다 갈아끼워져 한 화면에 쏟아지고(화면은 uuid 변화를
    //  압축 경계로 읽어 매번 파일 전체를 되읽는다) transcript 요청이 분당 200건을 넘었다. 박스↔대화 결합을 아는 곳은
    //  세션 **안에서** 도는 훅뿐이다(work-flag → POST …/claude-uuid, 실패해도 60초 뒤 다음 툴 사용에 재시도).
    if (!t.ok && t.why === "no-uuid") throw new HttpError(404, "이 세션에는 아직 볼 수 있는 대화가 없습니다. 첫 대화를 주고받으면 나타납니다.");
    if (!t.ok && t.why === "unreadable") throw new HttpError(409, `${t.label}의 대화는 아직 여기서 볼 수 없습니다. 터미널에서 확인해 주세요.`);
    if (!t.ok) throw new HttpError(404, "대화 기록 파일을 찾지 못했습니다. 아직 대화가 없거나 중앙 컴퓨터에서 파일을 읽을 수 없습니다.");
    const { uuid, io, cwd, owner = "", tfs, found } = t;
    const q = req.query as Record<string, unknown>;
    // fmt=thin(#1819) — 타임라인은 창이 아니라 **세션 전체**를 본다. 덩치를 버린 같은 모양이라 20MB 가 455KB 가 된다.
    const thin = String(q.fmt ?? "") === "thin";
    // ★ #2233 — 그 '세션 전체'는 파일 하나가 아니다. 한 박스는 살면서 대화를 갈아탄다(/clear·resume·포크·압축 롤오버)
    //  — 그때마다 매핑이 덮여, 그 전에 사람이 던진 질문이 타임라인에서 통째로 사라졌다(실측: 43개 중 1개만 떴다).
    //  얇은 판은 **이 박스가 돌린 대화 전부**를 오래된 순으로 이어 붙여 낸다(무엇을 합칠지는 conv-chain.ts 가 가른다).
    //  창(비-thin)은 손대지 않는다 — 그건 대화창이 지금 대화를 이어 읽는 통로다.
    if (thin) {
      const history = await sessionConvsFor(id).catch(() => []);
      const convs = history.filter((c) => !c.carried);   // #6520 — 뒤 대화가 통째로 담은 옛 대화는 잇지 않는다(같은 질문이 두 번 보인다)
      const known = convs.map((c) => c.conv_uuid);
      //  #6302 — 지금 폴더 밖(codex 는 대화가 날마다 다른 칸에 쌓인다)의 지난 대화는 **기록된 경로**로 찾는다. 그 주인의 뿌리 안 ·
      //   그 대화의 이름일 때만 믿는다(knownConvFiles — 훅 보고 경로에 거는 검사와 같은 자).
      const knownFiles = knownConvFiles(io, convs, io.roots(ownerHomes(owner), owner));
      //  #6520 — AI 를 바꾼 세션은 앞 대화가 다른 AI 의 기록이다. 그 AI 의 규약 · 뿌리로 같은 검사를 한다.
      const foreignFiles = new Map(CONVERT_TARGETS.filter((h) => h !== io.key).map((h) => harnessIo(h)).filter((o) => !!o?.parse)
        .flatMap((o) => [...knownConvFiles(o!, convs, o!.roots(ownerHomes(owner), owner))].map(([conv, file]) => [conv, { file, io: o! }] as const)));
      //  #6302 — «이 작업 폴더를 이 박스만 쓴다» 가 «대화 폴더의 형제가 다 이 박스의 것» 이 되는 건 **대화 폴더가 작업 폴더의 칸일 때뿐**이다
      //   (siblings.perCwd). codex 의 날짜 칸엔 그날 그 홈의 모든 codex 대화가 있다 — 종전엔 그걸 다 이 세션 타임라인에 이었다.
      const exclusive = !!io.siblings?.perCwd && !!cwd && !(await dirSharedWithOtherSession(id, cwd));
      const requester = idOf(userOf(req));
      const report: ConvChainReport = { dropped: 0 };
      // 폴더에서 찾은 후보와 기록된 대화를 함께 확인한다. 파일이 옮겨진 기록도 다른 박스에 속할 수 있다.
      const candidates = exclusive ? [...new Set([...known, ...await convUuidsInDir(io, tfs, found.file)])] : known;
      const taken = new Set([...await convsTakenByOtherSession(id, candidates), ...history.filter((c) => c.carried).map((c) => c.conv_uuid)]);
      const chain = await resolveConvChain(io, tfs, {
        curFile: found.file, curUuid: uuid, curSize: found.size, exclusive, known, knownFiles, foreignFiles, taken,
        budget: THIN_CHAIN_MAX_BYTES,
        hasArchivedLog: (conv) => ownedSessionHasLog(conv, requester),
        report,
      });
      const { ndjson, from, headReadFailed } = await readThinChain(io, tfs, chain, THIN_MAX_BYTES, id);
      // 첫 대화가 빠지거나, 읽을 수 없거나, 상한에서 잘리면 후속 대화의 첫 말을 세션의 첫 지시로 표시하지 않는다.
      const headCut = !!report.omittedHead || report.dropped > 0 || from > 0 || headReadFailed;
      const headConv = report.omittedHead ?? report.oldest ?? uuid;
      const headTitle = headCut && !taken.has(headConv)
        ? await ownedSessionTitle(headConv, requester).catch(() => null)
        : null;
      const headTitleEnc = headCut ? headTitleHeader(headTitle) : null;
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("X-Log-Bytes", String(found.size));
      res.setHeader("X-Log-From", String(from));
      res.setHeader("X-Log-To", String(found.size));
      res.setHeader("X-Log-Head-Cut", headCut ? "1" : "0");
      if (headTitleEnc) res.setHeader("X-Log-Head-Title", headTitleEnc);
      res.setHeader("X-Session-Uuid", uuid);
      res.setHeader("X-Session-Convs", String(chain.length));   // 몇 개의 대화를 이어 붙였나(진단용)
      res.setHeader("X-Harness", io.key);
      res.end(ndjson);
      return;
    }
    const { start, end } = transcriptRange(found.size, q);
    // 창이 파일 머리(0)에 닿았고 그 파일이 압축으로 시작하면 이전 파일 uuid 를 함께 준다 — 화면이 [압축 전 대화 불러오기]를 낸다.
    //  (claude 의 compact_boundary 사슬 — 다른 하네스 파일엔 그 표식이 없어 null 이 돌아온다.)
    if (start === 0 && found.size > 0) {
      const prev = await tfs.prevTranscript(found.file);
      if (prev) res.setHeader("X-Prev-Session", prev);
    }
    const explicitTo = q.to !== undefined;
    let win: AlignedWindow = { from: start, to: start, data: Buffer.alloc(0) };
    if (end > start) win = await tfs.read(found.file, found.size, (r) => readAlignedWindow(r, found.size, start, end, explicitTo));
    const lines = win.data.length ? parseWindow(io.parse, `${id}|${found.file}`, win.from, win.to, win.data.toString("utf8")) : [];
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("X-Log-Bytes", String(found.size));   // 전체 워터마크(원문 바이트) — 화면이 증분 tail 에 쓴다(v6 log 와 같은 헤더)
    res.setHeader("X-Log-From", String(win.from));      // 줄 경계에 맞춘 창 — 화면은 이 값을 그대로 다음 창의 경계로 쓴다
    res.setHeader("X-Log-To", String(win.to));
    res.setHeader("X-Session-Uuid", uuid);
    res.setHeader("X-Harness", io.key);
    res.end(toNdjson(lines));
  }));

  app.post("/api/ui/terminal/sessions/:id/keys", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = actionOf(body);
    if (!action) throw new HttpError(400, "action 은 approve|deny|interrupt 만 허용됩니다");
    const by = typeof body.by === "string" ? body.by.replace(/[^\w:-]/g, "").slice(0, 40) : "";
    const key = await pressSessionKey(id, idOf(userOf(req)), action, { by, ...clientFingerprint(req) });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, action, key });
  }));

  // ── 열람 도장(#1954 3차) — "지금 이 세션 화면을 보고 있다". ────────────────────────────────────────
  //  왜 필요한가: '작업 완료(초록점)'는 `lastActive > 마지막 열람` 으로 판정하는데(web/session-status.ts),
  //   그 '마지막 열람'의 유일한 출처가 tmux `session_last_attached` 였다. 그건 클라이언트가 **붙는 순간**의
  //   도장이라, 탭 DOM 을 유지하는 새 셸에서는 세션당 평생 한 번뿐이다 — 이미 열어 둔 세션은 다시 눌러도
  //   attach 가 없어 초록점이 영영 안 꺼졌다(#1954 후속, 실측 배경은 tmux-exec.ts LIST_FMT 주석).
  //  게이트 = keys 와 같은 canAttach — **들어갈 수 있는 사람만** 봤다고 말할 수 있다.
  //  ⚠ 멱등·비파괴다(도장 하나 갱신). 화면이 보고 있는 동안 주기적으로 부르므로 실패는 조용히 삼킨다.
  app.post("/api/ui/terminal/sessions/:id/seen", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    const uid = idOf(userOf(req));
    if (!uid) throw new HttpError(403, "사용자 신원이 없습니다");
    res.setHeader("Cache-Control", "no-store");
    const nodeId = nodeOfSession(id);
    if (nodeId) {
      // 그 PC 의 tmux 에 사는 세션 — markActive 와 같은 릴레이. 인가는 노드가 아는 사실(소유·초대)로 먼저 묻는다.
      const v = await nodeCanAttach(nodeId, id, uid);
      if (!v.ok) throw new HttpError(v.code === 4410 ? 404 : v.code === 4462 ? 503 : 403, v.reason);
      //  ⭐ 얼굴 줄(#2116)은 **게이트웨이가 기록한다** — 보고 있는 사람은 그 노드가 아니라 여기에 붙은 브라우저다.
      //   그래서 구 노드(markSeen 미지원)여도, 노드 왕복이 실패해도 얼굴은 정확하다.
      markViewing(id, uid, Date.now(), termOfStamp(req.body));
      const faces = await viewerFaces(id);
      pushViewers(id, faces);   // 노드 왕복보다 먼저 — 얼굴은 게이트웨이의 사실이라 노드가 느려도 늦출 이유가 없다
      if (!nodeSupports(nodeId, "markSeen")) { res.json({ ok: true, applied: false, reason: "node-old", viewers: faces }); return; }
      await nodeRpc(nodeId, "markSeen", { id });
      res.json({ ok: true, applied: true, viewers: faces });
      return;
    }
    if (!(await canAttach(id, uid))) throw new HttpError(403, "세션에 접근할 수 없습니다");
    markViewing(id, uid, Date.now(), termOfStamp(req.body));
    const faces = await viewerFaces(id);
    pushViewers(id, faces);
    await markSessionSeen(id);
    //  #4783 — 꺼진 세션이면 tmux 도장은 갈 곳이 없다(위 줄은 조용히 넘어간다). 대신 장부의 «안 본 결과가 남은 채 꺼졌다» 표시를 걷는다 —
    //   화면이 꺼진 세션을 «작업 완료» 로 그리는 근거라, 열어 본 뒤에도 남으면 초록점이 영영 안 꺼진다. 살아 있는 세션엔 해당 행이 없어 아무 일도 없다.
    const { markSessionEndSeen } = await import("../sessions/session-state.js");
    await markSessionEndSeen(id).catch(() => false);
    res.json({ ok: true, applied: true, viewers: faces });
  }));

  // ── 떠남(#3870) — 이 세션 화면에서 다른 화면으로 옮겼다·창을 닫았다. TTL(45초)을 기다리지 않고 얼굴을 걷는다. ──
  //  게이트가 없다: 지우는 것은 **요청한 사람 자신의 도장**뿐이라 남의 무엇도 건드리지 못한다(없으면 아무 일도 없다).
  //  ⚠ 창이 숨은 것은 떠남이 아니다 — 화면은 이걸 다른 화면으로 옮겼을 때·창을 닫을 때만 부른다(web/v2/main.ts markViewedSessionSeen · pagehide).
  app.post("/api/ui/terminal/sessions/:id/leave", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    const uid = idOf(userOf(req));
    if (!uid) throw new HttpError(403, "사용자 신원이 없습니다");
    res.setHeader("Cache-Control", "no-store");
    if (leaveViewing(id, uid)) pushViewers(id, await viewerFaces(id));
    res.json({ ok: true });
  }));
  //  아무도 다시 안 보는 세션의 자리는 도장이 안 와서 스스로 안 걷힌다 — 가끔 쓸어 준다(게이트웨이 수명 내내 자라지 않게).
  setInterval(() => sweepPresence(), 10 * 60_000).unref();

  // ── 아웃박스(#1753) — 이 세션의 전달 대기·실패 프롬프트. 화면이 대기 말풍선(새로고침 생존)과 재시도·삭제를 그린다. ──
  //  게이트 = transcript 와 동일(gateRead — 입장할 수 있으면 어차피 터미널에서 볼 수 있는 내용이다).
  app.get("/api/ui/terminal/sessions/:id/outbox", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    //  #6704 — 큐는 중앙에 있다. 그 세션이 다른 컴퓨터에서 돌거나 그 컴퓨터가 꺼져 있어도 주인은 아직 안 간 말을 본다.
    if (!(await canAttach(id, idOf(userOf(req))))) await gateRead(id, req);
    //  #4819 — 15초 창이 «미확인» 이라고만 한 말은 기록과 다시 대조해, 이미 들어가 있으면 빼고 준다. 안 그러면 답까지 끝난 말이
    //   회수 뒤 다시 열 때 «보냈지만 세션 기록에서 확인되지 않았어요» 로 맨 아래에 또 그려진다(outbox-late-echo.ts 머리말).
    //   ⚠ 그래서 이 GET 은 행을 고쳐 쓴다('delivered·echo-late') — 기록에서 도출되고 멱등이며, 읽는 사람도 같은 기록을 볼 수 있다.
    //   대조는 2초까지만 기다리고 나머지는 뒤에서 마저 한다(3초 폴링이 중계 정체에 묶이지 않게).
    const { listOutboxReconciled } = await import("../sessions/outbox-late-echo.js");
    res.setHeader("Cache-Control", "no-store");
    res.json({ items: await listOutboxReconciled(id) });
  }));
  //  재시도·삭제는 **보내기와 동급 게이트**(canAttach) — 큐를 움직이는 건 세션에 입력하는 것과 같은 행동이다.
  app.post("/api/ui/terminal/sessions/:id/outbox/:oid/retry", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    if (!(await canAttach(id, idOf(userOf(req))))) throw new HttpError(403, "세션에 접근할 수 없습니다");
    const oid = Number(req.params.oid);
    if (!Number.isFinite(oid) || oid <= 0) throw new HttpError(400, "outbox id 형식 오류");
    const { retryOutbox } = await import("../sessions/session-outbox.js");
    res.json({ ok: await retryOutbox(id, oid) });
  }));
  app.post("/api/ui/terminal/sessions/:id/outbox/:oid/discard", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    if (!(await canAttach(id, idOf(userOf(req))))) throw new HttpError(403, "세션에 접근할 수 없습니다");
    const oid = Number(req.params.oid);
    if (!Number.isFinite(oid) || oid <= 0) throw new HttpError(400, "outbox id 형식 오류");
    const { discardOutbox } = await import("../sessions/session-outbox.js");
    res.json({ ok: await discardOutbox(id, oid) });
  }));
  //  취소(#5835) — 사람이 **명시로** 거둔 말(대화창의 Esc·멈춤 · 터미널에서 누른 Esc)은 그 뒤로 들어가지 않는다. [지우기]와 달리
  //   배달자가 이미 집은 행(sending)도 거둔다 — 배달자는 그 행이 없는 것을 보고 손을 뗀다(session-outbox cancelOutbox 머리말).
  //   body: { ids?: number[] — 그 행들만 · typed_only?: boolean — 이미 치기 시작한 것만(터미널 Esc) }
  //   답: { cancelled: [{ id, text, typed }] } — typed 면 글이 AI 입력칸에 닿았다(화면이 Escape 를 보낼지·글을 돌려줄지 가른다).
  //  게이트 = 재시도·삭제와 같다(canAttach).
  app.post("/api/ui/terminal/sessions/:id/outbox/cancel", auth, wrap(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    if (!(await canAttach(id, idOf(userOf(req))))) throw new HttpError(403, "세션에 접근할 수 없습니다");
    const body = (req.body ?? {}) as { ids?: unknown; typed_only?: unknown };
    let ids: number[] | undefined;
    if (body.ids !== undefined) {
      if (!Array.isArray(body.ids) || body.ids.length > 100 || body.ids.some((n) => !Number.isInteger(n) || (n as number) <= 0)) throw new HttpError(400, "ids 형식 오류");
      ids = body.ids as number[];
    }
    const { cancelOutbox } = await import("../sessions/session-outbox.js");
    res.json({ ok: true, cancelled: await cancelOutbox(id, { ids, typedOnly: body.typed_only === true }) });
  }));
}
