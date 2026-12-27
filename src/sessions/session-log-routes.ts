// 세션이력 회수·수집 라우트(#905 C1 슬2b) — 트랜스크립트 델타를 중앙에 offset-CAS append + 읽기.
//  캡처 훅(kit 번들, 슬2c)이 여기로 델타를 POST 한다. 저장 척추는 v6/session-log-store.ts(offset-CAS).
//
//  ── 게이트(설계 §5) ──
//   ① 조직 스위치: session_share.enabled 가 꺼져 있으면 **아무것도 안 받는다**(403) — 구 훅이 남아 있어도 조용히 저장되지 않는다.
//   ② 하네스: session_share.harnesses 에 없는 하네스는 거부(정책 밖 수집 차단).
//   ③ 소유자: 로그는 **첫 append 한 멤버**가 소유(session.owner). 이후 그 사람만 append — 남이 남의 세션 로그를 오염 못 함.
//      (세션 uuid 는 사실상 유일하지만, 위조 방어로 명시 게이트를 둔다.)
//   회수(GET)는 슬2d(웹뷰)에서 열람권한(view_policy)까지 붙인다 — 이 슬라이스는 append 를 위한 최소 GET(watermark)만.
import { logger } from "../log.js";
import type express from "express";
import { sessionOrBearer } from "../auth/http-auth.js";
import type { BearerVerifier } from "../auth/bearer.js";
import type { LivelyUser } from "../context.js";
import { wrap, HttpError } from "../http/rest-util.js";
import { getRuntimeConfig, getLivProfile } from "../org/store.js";
import { auditOrgContent } from "../v6/content-audit.js";
import { sessionFootprint, purgeFootprint, type PurgeSelection } from "../v6/session-footprint-store.js";
import { projectDirOnThisHost } from "../terminal/session-project.js";   // #1850 — 완전 삭제한 프로젝트의 폴더(첨부·자료 파일)
import { rm as fsRm } from "node:fs/promises";   // #1850 P2 — 이 세션이 남긴 것   // #1850 — 삭제 '사실'만 남긴다(내용 없이)
import { appendOrAdoptSessionLog, adoptVerifiedTo, stampTaskSession, firstUserPromptTitle, sessionLogWatermark, sessionLogPlace, sessionOwner, sessionRegistryOwner, sessionParent, sessionHarness, sessionTitle, readSessionLog, listSessionsForOwnerPage, listSessionsForProject, listSubagentsForSession, purgeSessionLog, isSessionPurged, isConversationPurged, type SessionListRow } from "../v6/session-log-store.js";
import { helperIdsOf, helperLogKeys, markHelperRows } from "./connect-helper.js";   // #5999 — 연결 도우미의 기록 줄도 숨긴다
import { trashMapFor } from "./session-trash.js";   // #1851 — 내 세션 목록에 휴지통 표식
import { sessionConvsFor, convsTakenByOtherSession, convUuidsForBoxes, nodeSessionMapFor } from "./session-state.js";   // #2233 — 한 박스가 갈아탄 대화 사슬
import { stitchBoxChain } from "./box-chain-stitch.js";   // #6308 — 옛 대화 이어 붙이기 + «앞이 잘렸나»
import { headTitleHeader } from "../terminal/harness-io/conv-chain.js";   // #6308 — «처음» 제목 헤더 꼴
import { currentTenant } from "../org/tenant-context.js";   // #1875 — 세션 목록 워크스페이스 격리
import { PRIMARY_TENANT_ID } from "../org/tenancy/registry.js";
import { harnessIo } from "../terminal/harness-io/adapter.js";        // #1746 — 하네스별 파서로 공통 ChatLine
import { readAlignedWindow } from "../terminal/harness-io/window.js";
import { parseWindow } from "../terminal/harness-io/parse-cache.js";
import { toNdjson, toThinNdjson, THIN_MAX_BYTES } from "../terminal/harness-io/chat-line.js";
import { sessionInvitesMember, isProjectMember, recordSessionProject, latestProjectForSession } from "../v6/project-session-store.js";   // #1313 R21 — 세션 바인딩만(PM 스토어 전체 미적재)
import { executionSessionProject } from "../v6/execution-session-store.js";
import { searchConversations, searchConvMessages, sessionHits, convIndexPending, sweepConvIndex, scheduleConvIndex } from "../v6/conv-index-store.js";   // #4517 — ⌘K 대화 검색 · #4553 맞은 말 단위
import { sessionJournal } from "../v6/session-journal-store.js";   // #4553 — 세션 이력 앱 «작업 일지»
import { parseJournalRange } from "../v6/session-journal.js";
import { parseConvSort, parseSessionIds, SESSION_ID_RE } from "../v6/conv-search.js";
import { logSearch, searchLogSummary } from "../v6/search-log-store.js";   // #4530 검색 품질 — 무엇을 쳤고 무엇을 열었나
import { isAdmin } from "../capabilities/principal.js";
import { checkAppendGate, type AppendGateInput } from "./session-log-gate.js";
import { modeFromHeaders, sessionFromHeaders, captureMode, SESSION_ID_RE as BOX_ID_RE, type SessionMode } from "../org/auth/agent-identity.js";   // #5048 — 읽기전용·인코그니토 대화는 받지 않는다
export { captureMode };

/** 실행 바인딩이 있으면 detach(null)까지 그 값이 권위다. legacy query는 실행 행 자체가 없을 때만 쓴다. */
export function sessionLogProjectClaim(
  current: { project_id: number | null; binding_epoch: number } | null,
  legacyProject: number,
): { projectId: number | null; bindingEpoch: number | undefined } | null {
  if (current) return { projectId: current.project_id, bindingEpoch: current.binding_epoch };
  return Number.isInteger(legacyProject) && legacyProject > 0
    ? { projectId: legacyProject, bindingEpoch: undefined }
    : null;
}
import { renderTranscript, firstTranscriptCwd, transcriptHarnessHint, materializeTranscriptIfMissing, deleteTranscriptFiles } from "../terminal/terminal-transcript.js";
import { createSession, editSession, sharedRoot } from "../terminal/terminal-sessions.js";
import { ensureMemberOsUser } from "../terminal/profiles.js";   // #6302 — 중앙 codex 대화를 그 사람 자리에서 잇는다
import { ensureCodexRollout, forkHomes } from "../terminal/session-fork-copy.js";
import { autoNameUnnamedSession } from "./session-autoname.js";
import { nodeRpc, nodeOnline, nodeSupports, isGuestNode, isSelfNode, liveNodes, memberNode, nodeSessionGone, nodeSessionRow } from "../node/registry.js";
import { getNode } from "../node/store.js";
import { guestEnded } from "../node/guest.js";
import { nodeOpenTo, nodeHostProfile } from "../node/node-access.js";
import { launchSession } from "../terminal/session-launch.js";   // #6089 — 기록만 남은 대화를 원래 컴퓨터(노드)에서 잇는다
import { createKeyedSerializer } from "../terminal/restore-adopt.js";
import { restoreKey, restoreSerial } from "../terminal/restore-line.js";
import { archivedResumeStart, archivedResumeDecide, askable, openLiveReply, pickProbeTargets, RESUMABLE_ON_NODE, type NodeFacts, type ProbeAnswer, type Refusal } from "./archived-resume.js";
import path from "node:path";
import { getSessionState, sessionStateByClaudeUuid, updateSessionStateMeta, setClaudeSessionId, setNodeSessionMap } from "./session-state.js";
import { transcriptRange } from "./transcript-range.js";   // #1719 — 창 읽기(대화창)

export const MAX_DELTA = 8 * 1024 * 1024;   // 한 번에 받는 델타 상한(8MB) — 큰 트랜스크립트도 청크로 나눠 보내게.

export { checkAppendGate, type AppendGateInput };

type CaptureRow = { read_only: boolean; incognito: boolean; owner: string; node_id?: string | null };
/**
 * 보낸 실행 세션이 정하는 세 가지 — 받아도 되는 모드인가(#5048), 어느 컴퓨터의 기록인가(#6820), 그 세션이 이미 떠난 자리에서 왔나(#6706).
 *  격리 실행 안의 훅은 제 컴퓨터의 이름을 몰라 빈 이름, 곧 중앙의 이름으로 보낸다. 그대로 쌓으면 옮기기와 이어받기가 그 컴퓨터의 이름으로 찾다가
 *  기록이 없다고 본다. 어디서 도는지는 세션 행이 안다. 훅이 밝힌 이름(given)이 먼저이고, 남의 세션이면 채우지 않는다.
 *  left — 격리 실행의 훅은 세션이 옮겨 가도 죽지 않는 토큰을 쓴다(guest = 그 토큰이 심긴 격리 실행). 중앙이 이어받을 때 옛 자리는 지킴이가 멈춰 세우지만
 *   (node/lease-guard.ts), 그것이 늦으면 옛 자리의 답이 뒤늦게 온다. 받으면 지금 자리의 기록 뒤에 섞이거나, 이름을 밝힌 것이면 그 기록을 가져간다. 그 둘째 겹이다.
 *  조회 실패는 삼키지 않는다(fail-closed) — 프라이버시 게이트라 «모르겠으니 normal» 로 받으면 안 된다. 500 이면 훅이
 *   다음 턴에 다시 보내고 offset-CAS 가 이어 준다. lookup · nameOf 는 테스트 주입용.
 */
export async function requestCapture(
  req: Pick<express.Request, "headers">, requester: string, given: string, guest?: string,
  lookup: (id: string) => Promise<CaptureRow | undefined> = getSessionState,
  nameOf: (nodeId: string | null | undefined) => string = memberNode,
): Promise<{ mode: SessionMode; nodeId: string; left: boolean }> {
  const execution = sessionFromHeaders(req.headers);
  const state = execution ? await lookup(execution) : undefined;
  const at = state?.owner === requester ? nameOf(state.node_id) : null;   // 그 세션이 지금 있는 곳('' = 중앙). 모르면 null
  return { mode: captureMode(modeFromHeaders(req.headers), state), nodeId: given || (at && NODE_RE.test(at) ? at : ""), left: !!guest && at !== null && at !== guest };
}

/**
 * 읽을 기록의 자리. 물은 이름에 기록이 없으면 그 대화가 있는 곳이다. 공유 주소에는 컴퓨터 이름이 없고(#6706), 화면은 세션이 도는 컴퓨터의 이름으로 묻는데 훅이
 *  이름을 모르고 올렸거나 대화가 컴퓨터를 옮겼으면 이름이 다르다(#6827). 대화 번호가 같으면 같은 대화다. 볼 수 있는지, 지울 수 있는지는 부르는 쪽이 찾은 기록의
 *  주인으로 가린다. 물은 이름의 기록을 완전히 지웠으면 다른 이름에 남은 것을 대신 주지 않는다. 지운 사람에게는 지운 대화가 다시 나온 것이다.
 */
async function recordAt(given: string, sessionId: string, requester: string): Promise<{ nodeId: string; owner: string | null }> {
  const found = await sessionLogPlace(sessionId, requester, given);
  const nodeId = found !== given && await isSessionPurged(given, sessionId) ? given : found;
  return { nodeId, owner: await sessionOwner(nodeId, sessionId) };
}

/**
 * 웹뷰 열람 인가 판정(순수, #905 C1 슬2d) — 트랜스크립트 **전문**이 나가므로 프라이버시 게이트. ok면 null.
 *
 * ★ #1876 S2 — `attach` 분기가 «프로젝트 멤버» 에서 **«그 세션에 초대된 사람»** 으로 바뀌었다.
 *  목록·입장과 같은 축이다(소유자 + 명시 초대). 노브 `view_policy` 는 이름을 그대로 두고 뜻만 정확해졌다 —
 *  attach = "그 세션에 들어갈 수 있는 사람", 그리고 이제 그 말이 실제로 참이다(관리탭 문구 "세션 입장 가능자").
 *
 *  · 신원부재 → 403(라우트가 404 로 옮긴다 — S3). · 소유자면 항상 허용(view_policy 무관 — 자기 로그).
 *  · invited 는 라우트가 DB 로 채운다(attach 이고 비소유자일 때만 필요 — 소유자면 조회조차 안 함).
 */
export interface ViewGateInput {
  requester: string; owner: string | null; viewPolicy: string; invited: boolean;
  /**
   * 레지스트리가 아는 이 세션의 주인(#1631). `owner` 는 **첫 append 한 멤버**라 기록이 한 줄도 없으면 null 인데,
   *  그러면 소유자 검사가 통째로 건너뛰어져 **자기 세션을 연 사람에게 «권한이 없습니다»** 가 나갔다
   *  (실측 2026-08-31: 온보딩 직후 착지하는 그 화면이 정확히 이 모양이었다). 호출자가 알면 넘긴다 — 모르면 생략.
   */
  registryOwner?: string | null;
}
export function checkViewGate(g: ViewGateInput): { status: number; message: string } | null {
  if (!g.requester) return { status: 403, message: "사용자 신원이 없습니다" };
  if (g.owner && g.owner === g.requester) return null;                    // 소유자는 언제나 자기 로그를 본다
  //  ★ 기록이 아직 없는 자기 세션(#1631) — 「기록이 없다」와 「볼 권한이 없다」는 다른 사실이다.
  //   기록 축(owner)이 비었을 때만 레지스트리 축을 본다. 기록이 있는데 주인이 다르면 그 답이 정본이다
  //   (레지스트리로 덮으면 남의 기록을 자기 세션 id 로 열 수 있다).
  if (!g.owner && g.registryOwner && g.registryOwner === g.requester) return null;
  if (g.viewPolicy === "attach" && g.invited) return null;                // 초대된 사람(미러 기반 — 죽은 세션도)
  return { status: 403, message: "이 세션 로그를 볼 권한이 없습니다" };
}
// 완전 삭제 인가 판정(순수, #1850) — 개인정보 삭제요구권의 이행 경로라 게이트를 좁게 잡는다. ok면 null.
//  · **소유자 본인만**. 열람(checkViewGate)은 프로젝트 멤버까지 넓지만, 지우는 것은 그 대화를 말한 사람의 권한이다 —
//    남의 프로젝트 멤버가 남의 대화를 지울 수 있으면 그건 삭제권이 아니라 검열이다.
//  · 관리자 특권도 두지 않는다(이 슬라이스 범위 밖). 조직 차원의 일괄 파기는 보존기간(reap)이 담당한다.
//  · 기록이 아예 없으면 404 — "지웠다"고 거짓말하지 않는다(#1582 규약: 확인창은 실제로 일어난 일만 말한다).
export function checkPurgeGate(g: { requester: string; owner: string | null }): { status: number; message: string } | null {
  if (!g.requester) return { status: 403, message: "사용자 신원이 없습니다" };
  if (!g.owner) return { status: 404, message: "중앙에 기록된 세션이 없습니다" };
  if (g.owner !== g.requester) return { status: 403, message: "이 세션 기록을 지울 수 없습니다(소유자만 가능)." };
  return null;
}
const userOf = (req: express.Request): LivelyUser => (req.auth?.extra ?? {}) as unknown as LivelyUser;
const idOf = (u: LivelyUser): string => u.userId || u.email || "";
// 세션 uuid 형식(claude/codex) — 경로 인젝션·잡값 차단. 관대하게: 영숫자·-·_ (40자 이하).
const SID_RE = SESSION_ID_RE;   // 세션 id 의 꼴 — 맞은 말 검색의 `sessions`(conv-search.ts parseSessionIds)와 한 벌
const NODE_RE = /^[A-Za-z0-9._-]{0,64}$/;   // 빈 문자열('' = 게이트웨이 로컬) 허용

// ── #6089 기록만 남은 대화를 원래 컴퓨터에서 잇기 — 라우트 쪽 재료 모으기(판정은 archived-resume.ts) ──
/** 기록에 컴퓨터가 없을 때 묻는 켜진 노드의 상한 — 한 사람이 쓰는 컴퓨터는 몇 대다. 묻기는 동시에 간다. */
const RESUME_PROBE_MAX_NODES = 8;

/** 거절 판정 → 응답. 화면이 «대화 없이 새 세션 열기» 를 보일지(canNewSession)와 그 컴퓨터(node)를 함께 싣는다. */
const refusalError = (r: Refusal): HttpError =>
  new HttpError(r.status, r.message, { body: { canNewSession: r.canNewSession, ...(r.node ? { node: r.node } : {}) } });

/** 노드 RPC 실패를 사람 말로 — 응답에 그대로 실린다(«…확인하지 못했어요(이유)»). */
function probeFailWords(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (m === "node-offline") return "연결이 끊겼습니다";
  if (m === "node-rpc-timeout") return "응답 시간이 지났습니다";
  if (m.startsWith("node-unsupported-op")) return "이 기능을 모르는 판입니다";
  return m.slice(0, 200);
}

type ResumeNode = NodeFacts & { hostProfile: boolean; own: boolean };

/** 후보 노드 하나에 대해 게이트웨이가 아는 사실(묻기 전). hostProfile 은 **세션을 띄울 때와 같은 값**이다(launchSession 에 그대로 넘긴다). */
async function resumeNodeBase(id: string, requester: string): Promise<ResumeNode> {
  const n = await getNode(id).catch(() => undefined);
  return {
    id, name: String(n?.name || id).replace(/\.local$/i, "") || id,
    known: !!n && n.enabled, open: !!n && nodeOpenTo(n, requester), self: isSelfNode(id),
    online: nodeOnline(id), probeable: nodeOnline(id) && nodeSupports(id, "convProbe"),
    hostProfile: !!n && nodeHostProfile(n, requester), own: !!n && n.owner_member === requester,
  };
}

/**
 * 이 대화를 격리 실행에서 아직 쥐고 있을 수 있는 세션(#6827). 격리 실행에는 대화를 물을 수 없어(convProbe 를 하지 않는다) 이것이 그 답을 대신한다.
 *  어디서 도는지는 기록의 이름이 아니라 세션 행으로 본다 — 훅이 제 컴퓨터를 몰라 중앙의 이름으로 올린 기록이 있다(#6820).
 *  live=false 는 모른다는 뜻이다(그 컴퓨터가 잠들었거나 답이 없다). 그런 세션이 없거나, 끝났거나, 그 격리 실행을 껐거나 지웠으면 null 이다.
 *  혼자 사라져 그 자리에서 다시 여는 중이면(agent-runtime/reopen-in-place.ts) 끝나기를 기다린다 — 그 사이 다른 자리에서 이으면 같은 대화가 둘이 된다.
 */
async function guestHolder(convId: string): Promise<{ node: string; id: string; live: boolean } | null> {
  const find = async () => { const s = await sessionStateByClaudeUuid(convId), node = s?.node_id ?? ""; return s && isGuestNode(node) ? { s, node } : null; };
  const was = await find();
  if (!was) return null;
  await restoreSerial.run(restoreKey(was.s.id), async () => undefined);
  const now = await find();
  if (!now || guestEnded(now.node, await getNode(now.node), nodeOnline(now.node))) return null;
  const { s, node } = now, held = (live: boolean) => ({ node, id: s.id, live }), seen = nodeOnline(node) ? nodeSessionRow(node, s.id) : undefined;
  if (seen) return seen.agentState === "exited" ? null : held(true);
  if (s.exited_at || s.end_note?.why) return null;
  const gone = await nodeSessionGone(node, s.id);
  return gone === true ? null : held(gone === false);
}

/**
 * 그 노드에 묻는다(convProbe) — 물을 수 있는 노드(askable)이고 하네스 규약을 알 때만. 묻지 않았으면 사실만 그대로 돌려준다.
 *  hostProfile 을 함께 실어 그 사람의 하네스 자리(대화 파일을 찾는 곳)를 세션을 띄울 때와 같게 맞춘다.
 */
async function probeResumeNode(f: ResumeNode, requester: string, q: { harness: string; cwd: string; convId: string }): Promise<ResumeNode> {
  if (!askable(f) || !RESUMABLE_ON_NODE.has(q.harness)) return f;
  const id = f.id;
  try {
    const a = await nodeRpc<Partial<ProbeAnswer>>(id, "convProbe", {
      user: { userId: requester }, harness: q.harness, cwd: q.cwd, convId: q.convId, hostProfile: f.hostProfile,
    });
    const probe: ProbeAnswer = {
      present: typeof a?.present === "boolean" ? a.present : null,
      running: a?.running && Number(a.running.pid) > 0
        ? { pid: Number(a.running.pid), ...(typeof a.running.name === "string" && a.running.name ? { name: a.running.name.slice(0, 40) } : {}),
            //  #6123 — 그 프로세스가 도는 라이블리 세션 id(새 번들만 싣는다). 꼴이 아니면 버린다 — 화면이 그 주소로 옮겨 가므로.
            ...(typeof a.running.box === "string" && BOX_ID_RE.test(a.running.box) ? { box: a.running.box } : {}) } : null,
      runningUnknown: a?.runningUnknown === true,
      //  #6101 — 새 번들은 cwd 칸을 늘 싣는다(null 이어도). 없으면 이전 판(#6089)의 답이다.
      legacy: !!a && typeof a === "object" && !("cwd" in a),
      coord: a?.coord && typeof a.coord.rootKey === "string" && typeof a.coord.subpath === "string"
        ? { rootKey: a.coord.rootKey, subpath: a.coord.subpath } : null,
      dirExists: a?.dirExists === true,
      //  #6101 — 그 컴퓨터가 찾은 폴더(절대 경로만) · 그 하네스를 띄울 수 있나(옛 번들은 이 칸이 없다 = 모른다)
      cwd: typeof a?.cwd === "string" && (path.posix.isAbsolute(a.cwd) || path.win32.isAbsolute(a.cwd)) ? a.cwd : null,   // 윈도우 노드도 있다
      harnessReady: typeof a?.harnessReady === "boolean" ? a.harnessReady : null,
      harnessNote: typeof a?.harnessNote === "string" ? a.harnessNote.slice(0, 200) : null,
    };
    return { ...f, probe };
  } catch (e) {
    //  이전 판 노드는 폴더 없이 물으면 «작업 폴더는 절대 경로여야» 로 던진다(Cursor 는 폴더를 노드가 찾아야 한다) — 그건 실패가 아니라 이전 판이다.
    const words = probeFailWords(e);
    if (q.harness !== "claude" && /작업 폴더는 절대 경로여야/.test(words)) {
      return { ...f, probe: { present: null, running: null, coord: null, dirExists: false, legacy: true } };
    }
    return { ...f, probe: { error: words } };
  }
}

/**
 * 같은 대화를 **두 번 띄우지 않는다** — 묻기와 띄우기를 대화마다 한 줄로 세우고, 방금 띄운 세션은 잠깐 기억해 둔다.
 *  왜 기억까지: 띄운 claude 가 제 실행 기록(`~/.claude/sessions/<pid>.json`)을 적기까지 몇 초가 걸린다. 그 사이 다른 탭에서
 *   다시 누르면 convProbe 는 «열려 있지 않다» 고 답해 같은 대화가 두 곳에서 돈다(격리 리뷰 지적). 그 창에는 방금 띄운 세션으로 보낸다.
 *  기억은 그 세션이 살아 있는 동안만 쓴다(nodeSessionGone 이 «끝났다» 고 확답하면 버린다).
 */
const resumeSerial = createKeyedSerializer();
const RECENT_RESUME_MS = 120_000;
const recentNodeResumes = new Map<string, { at: number; nodeId: string; sessionId: string; body: Record<string, unknown> }>();
function rememberNodeResume(key: string, v: { nodeId: string; sessionId: string; body: Record<string, unknown> }): void {
  const now = Date.now();
  for (const [k, r] of recentNodeResumes) if (now - r.at > RECENT_RESUME_MS) recentNodeResumes.delete(k);
  recentNodeResumes.set(key, { at: now, ...v });
}

// raw 바디를 Buffer 로 수집(상한 초과 시 413). 이 라우트는 octet-stream 전용(핸들러가 content-type 게이트)이라 전역
//  express.json 이 스트림을 소진하지 않는다. 그래도 방어적으로 처리한다:
//   ① 상위 미들웨어가 이미 스트림을 다 읽었으면(readableEnded) 'data'/'end' 가 다시 안 온다 → **매달리지 말고** 즉시 종료.
//   ② 상한 초과 시 소켓을 **죽이지 않는다**(pause 만) — 죽이면 413 응답을 보낼 상대가 사라진다(upload-file.ts 선례).
export function readRawBody(req: express.Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let n = 0; let done = false;
    const fin = (fn: () => void) => { if (!done) { done = true; fn(); } };
    // ⚠ readableEnded 일 때만 즉시 종료(=스트림이 실제로 소진됨, 예: 전역 json 파서가 이미 읽음). complete 는 쓰지 않는다:
    //   작은 본문은 auth(비동기 토큰조회) 사이에 전부 버퍼되어 complete=true 가 되지만 **아직 안 읽힌** 상태 —
    //   그걸 소진으로 오인해 조기 종료하면 본문을 통째로 잃는다(작은 델타·서브에이전트 캡처 유실. #905 C1 실버그).
    if (req.readableEnded) { resolve(Buffer.concat(chunks)); return; }
    req.on("data", (c: Buffer) => {
      if (done) return;
      n += c.length;
      if (n > limit) { req.pause(); fin(() => reject(new HttpError(413, `델타가 너무 큽니다(${limit} 바이트 이하로 나눠 보내세요)`))); return; }
      chunks.push(c);
    });
    req.on("end", () => fin(() => resolve(Buffer.concat(chunks))));
    req.on("error", (e) => fin(() => reject(e)));
  });
}

/**
 * 완전히 지운 대화인가. 이름 없이 온 것은 어느 이름으로 지웠든 다시 받지 않는다(#6827). 이름은 그때 도는 자리로 채우므로, 지운 뒤에 세션이 자리를 옮기거나
 *  행이 지워지면 달라진다. 그 자리에 쌓이는 기록이 있으면(owner) 그 이름으로 지운 것만 본다. 떠난 자리에 남은 것을 지웠다고 도는 세션의 기록을 멈추지 않는다.
 */
const purgedAt = async (given: string, nodeId: string, sessionId: string, owner: string | null): Promise<boolean> =>
  await isSessionPurged(nodeId, sessionId) || (!given && !owner && await isConversationPurged(sessionId));

export function registerSessionLogRoutes(app: express.Express, verifier: BearerVerifier): void {
  const auth = sessionOrBearer(verifier);

  // 내 세션 목록(웹뷰 슬⑤b) — 소유자=요청자인 세션을 모든 노드에서. "어느 환경에서 만들었든 내 세션들"의 목록면.
  app.get("/api/ui/v6/sessions", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    res.setHeader("Cache-Control", "no-store");
    // #1851 휴지통 — 내 표식: 휴지통이면 trashed_at, 완전 삭제(purged)면 행을 뺀다(terminal/sessions 와 같은 규칙).
    //  #2022 후속 — 깊이를 호출자가 정한다(기본 200 = 종전). 화면은 매 틱 얕게, 이따금 깊게 부른다.
    //   상한(SESSION_LIST_MAX)은 스토어가 쥔다 — 여기서 두 번 정의하지 않는다.
    // #1875 — 세션 목록은 **지금 보고 있는 워크스페이스**의 것만. gw_session_map 부재 = primary(PRIMARY_TENANT_ID).
    //  이 필터가 없으면 owner(전역 신원)로만 걸러 개인 워크스페이스 사이드바에 박스 전체 세션 제목이 샜다(실측 신고).
    const wsId = currentTenant()?.id ?? PRIMARY_TENANT_ID;
    const page = await listSessionsForOwnerPage(requester, Number(req.query.limit ?? 200), wsId);
    let rows = page.rows;
    try {
      const marks = await trashMapFor(requester);
      if (marks.size) {
        rows = rows.filter((r) => {
          const m = marks.get(r.session_id);
          if (!m) return true;
          if (m.purged) return false;
          (r as SessionListRow & { trashed_at?: string; trashed_with?: number }).trashed_at = m.trashed_at;
          if (m.project_id != null) (r as SessionListRow & { trashed_with?: number }).trashed_with = m.project_id;
          return true;
        });
      }
    } catch { /* 표식 조회 실패 — 휴지통 없이 나간다 */ }
    //  (#5999) 연결 도우미 — 박스가 정리돼 대화 기록만 남아도 사이드바에 «기록» 줄로 다시 서지 않게, 보는 사람의 도우미 박스가
    //   돌린 대화에도 세션 목록과 같은 표시를 단다(화면은 한 술어로 거른다 — web/lib/proj-none.ts isHelperSessRow). 실패는 표시 없이.
    try {
      const ids = helperIdsOf((await getLivProfile(requester))?.connect_helper);
      if (ids.length) {
        //  대화 연결을 못 읽어도(빈 집합) 박스 id 로는 건다 — 연결이 아직 안 쌓인 박스의 줄도 숨는다.
        const convs = await convUuidsForBoxes(ids).catch(() => new Set<string>());
        markHelperRows(rows, helperLogKeys(ids, convs), (r) => r.session_id);
      }
    } catch (e) { logger.warn({ err: e }, "기록 목록 도우미 표시 실패 — 표시 없이 나간다(비치명)"); }
    //  truncated — **조용히 자르지 않는다**(이 목록이 8일치만 보여 주던 것이 이 버그였다). 화면이 '더 있다'를 말할 근거.
    res.json({ sessions: rows, truncated: page.truncated });
  }));

  // 세션 대화 검색(#4517, 원준 2026-09-30 «cmd+K 안에서 세션의 대화 내용으로도 세션을 찾고 싶어») — 통합검색이 부른다.
  //  찾는 곳은 중앙 기록에서 뽑아 둔 사람 말·AI 말 색인(v6/conv-index-store.ts). 볼 수 있는 세션 = 대화록 열람과 같은 축
  //  (주인 + view_policy=attach 면 초대받은 사람 — 초대받은 세션은 목록과 같은 sessionVisible 로 한 번 더) + 세션 목록과 같은
  //  워크스페이스 격리(#1875) + 주인의 휴지통 제외(#1851). 거르기는 전부 저장 쪽 SQL·판정 안에 있다(여기서 더 거르지 않는다).
  //  ⚠ 경로를 `/api/ui/v6/sessions/search` 로 두지 않는다 — 테넌트 미들웨어가 `/v6/sessions/<id>` 의 <id> 를 세션 id 로 읽어
  //   워크스페이스를 되찾는 폴백을 탄다(tenant-middleware sessionIdFromRequest). «search» 가 세션 id 로 읽히면 안 된다.
  app.get("/api/ui/v6/session-search", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const q = String(req.query.q ?? "").trim();
    res.setHeader("Cache-Control", "no-store");
    if (!q) { res.json({ results: [], total: 0, weak: 0, pending: 0, capped: false, loosened: [] }); return; }
    if (q.length > 200) throw new HttpError(400, "검색어가 너무 깁니다(200자 이하)");
    const since = req.query.since ? String(req.query.since) : null;
    if (since && !Number.isFinite(Date.parse(since))) throw new HttpError(400, "since 는 ISO 시각이어야 합니다");
    const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 50);
    const cfg = (await getRuntimeConfig()).session_share;
    const base = { requester, attach: cfg.view_policy === "attach", workspaceId: currentTenant()?.id ?? PRIMARY_TENANT_ID };
    let found: Awaited<ReturnType<typeof searchConversations>>;
    try {
      found = await searchConversations({ ...base, q, sort: parseConvSort(req.query.sort), since, limit });
    } catch (e) {
      //  시간 상한(statement_timeout → 57014)에 걸렸다 — «못 찾았다» 가 아니라 «끝까지 못 봤다» 다. 화면이 그 차이를 말한다.
      //   #4530 — 낱말을 더 넣으라고 하지 않는다: 낱말마다 «어디든 든 세션» 을 모으므로 낱말이 늘면 일이 늘어난다. 기간(since)은 줄인다.
      if ((e as { code?: string })?.code === "57014") throw new HttpError(503, "대화 검색이 시간 안에 끝나지 않았습니다 — 기간을 좁히거나 잠시 뒤 다시 찾아 주세요");
      throw e;
    }
    //  밀린 색인 수는 안내용이다 — 세지 못하면 null(모른다)로 준다. 0 으로 주면 «다 색인됐다» 는 거짓말이 된다.
    const pending = await convIndexPending(base).catch(() => null);
    //  밀린 색인이 있으면 이 요청에 얹어 정비를 한 번 깨운다(기다리지 않는다) — 배포 직후의 첫 검색이 곧 색인을 앞당긴다.
    if (pending) void sweepConvIndex().catch(() => { /* 다음 정비가 다시 집는다 */ });
    res.json({ results: found.results, total: found.total, weak: found.weak, pending, capped: found.capped, cap: found.cap, loosened: found.loosened });
  }));

  // 통합검색 기록(#4530 검색 품질, 원준 2026-10-05) — 한 번의 찾기에 한 줄(결과를 열었나 · 안 열고 닫았나). 화면이 닫히는 길에 보낸다.
  //  남기기는 누구나(제 것만 — member 는 요청자다), 요약은 관리자만(검색어는 그 사람이 찾던 것이다). 실패해도 화면에는 알리지 않는다
  //  (기록은 덤이다 — 검색을 막지 않는다).
  app.post("/api/ui/v6/search-log", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const counts = (b.counts && typeof b.counts === "object" ? b.counts : {}) as Record<string, unknown>;
    const opened = (b.opened && typeof b.opened === "object" ? b.opened : null) as Record<string, unknown> | null;
    const ok = await logSearch({
      member: requester, q: String(b.q ?? ""), tab: String(b.tab ?? "all"),
      sort: typeof b.sort === "string" ? b.sort : null, period: typeof b.period === "string" ? b.period : null,
      counts: { sess: counts.sess as number, weak: counts.weak as number, proj: counts.proj as number, know: counts.know as number, src: counts.src as number },
      action: b.action === "open" ? "open" : "close",
      opened: opened ? { kind: opened.kind as string, key: opened.key as string, rank: opened.rank as number, tier: opened.tier as string } : null,
      settleMs: b.settle_ms as number, loosened: Array.isArray(b.loosened) ? (b.loosened as string[]) : null,
    });
    res.json({ ok });
  }));
  app.get("/api/ui/v6/search-log/summary", auth, wrap(async (req, res) => {
    if (!isAdmin(userOf(req))) throw new HttpError(403, "관리자만 볼 수 있습니다");
    res.setHeader("Cache-Control", "no-store");
    res.json(await searchLogSummary(Number(req.query.days) || 14));
  }));

  // 세션 하나의 «맞은 말» — 통합검색 미리보기 칸(#4530 안 A). 목록 한 줄로는 «그 세션이 맞나» 를 못 가려 열어 봐야 했다.
  //  고른 세션의 맞은 말과 앞뒤 말 · 고친 파일 · 첫 지시를 준다. 볼 수 있는가는 검색과 같은 축(sessionHits 안) — 못 보면 404
  //  (있다·없다를 가르지 않는다). 검색어가 없으면 처음·마지막 말과 고친 파일만(이름으로만 맞은 세션의 미리보기).
  app.get("/api/ui/v6/session-search/hits", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.query.session_id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const nodeId = String(req.query.node_id ?? "");
    if (nodeId && !NODE_RE.test(nodeId)) throw new HttpError(400, "node 형식 오류");
    const q = String(req.query.q ?? "").trim();
    if (q.length > 200) throw new HttpError(400, "검색어가 너무 깁니다(200자 이하)");
    const since = req.query.since ? String(req.query.since) : null;
    if (since && !Number.isFinite(Date.parse(since))) throw new HttpError(400, "since 는 ISO 시각이어야 합니다");
    res.setHeader("Cache-Control", "no-store");
    const cfg = (await getRuntimeConfig()).session_share;
    let out: Awaited<ReturnType<typeof sessionHits>>;
    try {
      out = await sessionHits({
        requester, attach: cfg.view_policy === "attach", workspaceId: currentTenant()?.id ?? PRIMARY_TENANT_ID,
        nodeId, sessionId, q, since, limit: Number(req.query.limit) || undefined,
      });
    } catch (e) {
      if ((e as { code?: string })?.code === "57014") throw new HttpError(503, "미리보기를 시간 안에 만들지 못했습니다 — 잠시 뒤 다시 골라 주세요");
      throw e;
    }
    if (!out) throw new HttpError(404, "세션을 찾을 수 없습니다");
    res.json(out);
  }));

  // 맞은 말 단위 검색 — 세션 이력 앱 «대화 찾기»(#4553, 원준 2026-10-04). ⌘K 는 세션마다 한 줄이라 «그 말이 어디 있었나» 를
  //  못 짚는다. 이 채널은 맞은 말 하나가 한 줄이고 앞뒤 말을 함께 준다. 볼 수 있는 세션은 위 검색과 같은 축(저장 쪽 SQL·판정).
  //  거르개: since(기간) · role(말한 쪽) · project(지금 붙어 있는 프로젝트 id, 0 = 프로젝트 없음).
  //  POST 도 같은 일을 한다 — 인자를 본문(JSON)으로 받고, `sessions`(세션 id 목록)가 더 있다: 그 세션들 안에서만 찾는다
  //   (세션 이력 앱의 사이드바에서 고른 범위, #4553). 목록이 수백 개라 주소에 못 싣는다. 빈 목록은 결과 없음이다.
  const searchMessages = wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const post = req.method === "POST";
    const src: Record<string, unknown> = post ? (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) : req.query;
    const q = String(src.q ?? "").trim();
    res.setHeader("Cache-Control", "no-store");
    if (!q) { res.json({ hits: [], total: 0, sessions: 0, capped: false, words: [], pending: 0 }); return; }
    if (q.length > 200) throw new HttpError(400, "검색어가 너무 깁니다(200자 이하)");
    const since = src.since ? String(src.since) : null;
    if (since && !Number.isFinite(Date.parse(since))) throw new HttpError(400, "since 는 ISO 시각이어야 합니다");
    const roleRaw = String(src.role ?? "");
    if (roleRaw && roleRaw !== "user" && roleRaw !== "assistant") throw new HttpError(400, "role 은 user 또는 assistant 여야 합니다");
    let projectId: number | null = null;
    if (src.project !== undefined && String(src.project) !== "") {
      projectId = Number(src.project);
      if (!Number.isInteger(projectId) || projectId < 0) throw new HttpError(400, "project 는 0 이상 정수여야 합니다");
    }
    //  세션 거르개는 본문으로만 받는다(GET 의 주소에 실린 것은 읽지 않는다 — 종전 그대로).
    const only = post ? parseSessionIds(src.sessions) : { ok: true as const, ids: null };
    if (!only.ok) throw new HttpError(400, only.error);
    const sessionIds = only.ids;
    //  빈 목록 = 찾을 세션이 없다 — 저장 쪽에 묻지 않고 빈 답을 준다(저장 쪽도 같은 답을 한다).
    if (sessionIds && !sessionIds.length) { res.json({ hits: [], total: 0, sessions: 0, capped: false, words: [], pending: 0 }); return; }
    const cfg = (await getRuntimeConfig()).session_share;
    const base = { requester, attach: cfg.view_policy === "attach", workspaceId: currentTenant()?.id ?? PRIMARY_TENANT_ID };
    let found: Awaited<ReturnType<typeof searchConvMessages>>;
    try {
      found = await searchConvMessages({
        ...base, q, since, role: (roleRaw || null) as "user" | "assistant" | null, projectId, sessionIds,
        limit: Number(src.limit) || 30,
      });
    } catch (e) {
      if ((e as { code?: string })?.code === "57014") throw new HttpError(503, "대화 검색이 시간 안에 끝나지 않았습니다 — 기간을 좁히거나 잠시 뒤 다시 찾아 주세요");
      throw e;
    }
    const pending = await convIndexPending(base).catch(() => null);
    if (pending) void sweepConvIndex().catch(() => { /* 다음 정비가 다시 집는다 */ });
    res.json({ ...found, pending });
  });
  app.get("/api/ui/v6/session-search/messages", auth, searchMessages);
  app.post("/api/ui/v6/session-search/messages", auth, searchMessages);

  // 작업 일지 — 세션 이력 앱(#4553). 내 세션마다 «한 일»(그 세션이 적은 작업 기록)과 «남긴 것»(산출 지식 · 맡은 태스크 ·
  //  질문 수 · 고친 파일 수)을 한 번에 준다. **세션 주인만**(일지는 «내가 한 일» 이다) — 남의 세션은 session_id 로 물어도 404.
  //  기간은 마지막 활동 기준(since ≤ last_seen < until). session_id 를 주면 그 세션 한 줄만(기간 무시).
  //  ⚠ 경로를 `/v6/sessions/…` 아래에 두지 않는다 — 위 session-search 와 같은 까닭(테넌트 미들웨어가 세션 id 로 읽는다).
  //  시간 상한(statement_timeout → 57014)에 걸렸다 — «한 일이 없다» 가 아니라 «끝까지 못 읽었다» 다.
  const journalTimeout = (e: unknown): never => {
    if ((e as { code?: string })?.code === "57014") throw new HttpError(503, "작업 일지를 시간 안에 만들지 못했습니다 — 기간을 좁히거나 잠시 뒤 다시 열어 주세요");
    throw e;
  };
  app.get("/api/ui/v6/session-journal", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    res.setHeader("Cache-Control", "no-store");
    const workspaceId = currentTenant()?.id ?? PRIMARY_TENANT_ID;
    const sessionId = String(req.query.session_id ?? "");
    if (sessionId) {
      if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
      const nodeId = String(req.query.node_id ?? "");
      if (nodeId && !NODE_RE.test(nodeId)) throw new HttpError(400, "node 형식 오류");
      const one = await sessionJournal({ owner: requester, workspaceId, only: { nodeId, sessionId } }).catch(journalTimeout);
      if (!one.rows.length) throw new HttpError(404, "세션을 찾을 수 없습니다");
      res.json({ row: one.rows[0] });
      return;
    }
    for (const k of ["since", "until"] as const) {
      if (req.query[k] && !Number.isFinite(Date.parse(String(req.query[k])))) throw new HttpError(400, `${k} 는 ISO 시각이어야 합니다`);
    }
    const range = parseJournalRange(req.query.since, req.query.until);
    const out = await sessionJournal({ owner: requester, workspaceId, since: range.since, until: range.until, limit: Number(req.query.limit) || undefined }).catch(journalTimeout);
    res.json({ rows: out.rows, truncated: out.truncated });
  }));

  // 프로젝트 **세션이력** 목록(웹뷰 슬⑤b) — 이 프로젝트에 바인딩된 중앙 기록 세션(과거 포함).
  //  인가는 **두 겹**이다(#1876 S2): 프로젝트 멤버여야 이 창구를 열 수 있고(종전), 그 안에서 보이는 것은
  //  **내가 소유·초대받은 세션뿐**이다(신설). 종전엔 둘째가 없어 프로젝트 멤버가 남의 세션 제목·시각을 다 봤다.
  //  ⚠ 경로가 `/sessions` 가 아니라 `/session-logs` — `/projects/:id/sessions`(project-routes.ts)는 **살아있는
  //    tmux 세션**을 돌려주는 별개 엔드포인트라 충돌한다. 여기는 중앙 로그 이력(죽은 세션 포함)이라 개념도 다르다.
  app.get("/api/ui/v6/projects/:id/session-logs", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) throw new HttpError(400, "프로젝트 id 형식 오류");
    if (!(await isProjectMember(projectId, requester))) throw new HttpError(403, "이 프로젝트의 멤버가 아닙니다");
    res.setHeader("Cache-Control", "no-store");
    res.json({ sessions: await listSessionsForProject(projectId, requester) });
  }));

  // 델타 append — offset-CAS. at=현재 보낸 쪽 오프셋, node=실행 노드(비면 세션 행이 아는 컴퓨터 — requestCapture). 응답 {ok, verdict, bytes} 로 오프셋 정정.
  app.post("/api/ui/v6/sessions/:id/log", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    // 이 엔드포인트는 octet-stream 델타 전용. 다른 content-type(특히 application/json)은 전역 express.json 이
    //  먼저 스트림을 소진해 readRawBody 가 영원히 매달린다 → DB 접근 전에 415 로 일찍 막는다. 훅은 항상 octet-stream 전송.
    if (!req.is("application/octet-stream")) throw new HttpError(415, "본문은 application/octet-stream 이어야 합니다");
    const atOffset = Number(req.query.at);
    const harness = req.query.harness ? String(req.query.harness) : null;

    // 인가 게이트(순수 checkAppendGate) — enabled·하네스·소유자·오프셋. config·owner 는 DB 에서 채운다.
    const cfg = (await getRuntimeConfig()).session_share;
    const { mode, nodeId, left } = await requestCapture(req, requester, given, userOf(req).guestNode);
    if (left) throw new HttpError(409, "다른 컴퓨터로 옮겨 간 세션입니다");
    const owner = await sessionOwner(nodeId, sessionId);
    const purged = await purgedAt(given, nodeId, sessionId, owner);
    const denied = checkAppendGate({ enabled: cfg.enabled, harnesses: cfg.harnesses, requester, harness, owner, atOffset, purged, mode });
    if (denied) throw new HttpError(denied.status, denied.message);

    const data = await readRawBody(req, MAX_DELTA);
    // 서브에이전트 트리(#905 C1 슬⑥) — parent=부모(주) 세션 id. 최상위 목록엔 안 나오고 부모 대화록 아래에 붙는다.
    const parentSessionId = req.query.parent !== undefined && SID_RE.test(String(req.query.parent)) ? String(req.query.parent) : null;
    //  #6165 — 이 열쇠(노드 이름 · 대화)에 기록이 아직 없는데 같은 사람의 같은 대화 기록이 다른 노드 이름으로 있으면, 올라오는 조각을 그 기록과
    //   견줘 **끝까지 같을 때** 그 기록을 이 이름으로 옮겨 뒤만 잇는다(session-log-store «옮겨 잇기» 머리말). 훅은 응답의 bytes 를 다음 자리로 쓴다.
    const r = await appendOrAdoptSessionLog({
      nodeId, sessionId, atOffset, data, harness, owner: requester, store: cfg.store, parentSessionId, existingOwner: owner,
      scope: currentTenant()?.id ?? PRIMARY_TENANT_ID,
      onAdoptError: (e) => logger.warn({ err: e, node: nodeId, sessionId }, "session-log: 다른 노드 이름의 기록을 옮기지 못했다 — 따로 쌓는다(#6165)"),
    });
    if (r.adoptedFrom !== undefined) logger.info({ sessionId, from: r.adoptedFrom, to: nodeId, bytes: r.bytes, moved: r.moved }, "session-log: 다른 노드 이름으로 있던 같은 대화의 기록을 옮겨 잇는다(#6165)");
    //  #4517 — 방금 올라온 말이 곧바로 찾아지게 색인을 예약한다(2초 모아서 · 비동기). 서브에이전트 가지는 검색 대상이 아니다.
    if (r.ok && r.verdict === "append" && !parentSessionId) scheduleConvIndex(nodeId, sessionId);
    // 프로젝트 귀속(#905 C1 슬⑤b) — 대화 id(sessionId)와 실행 세션 id(execution)는 별개이므로,
    //  execution_session의 현재 DB 바인딩을 대화 이력에 투영한다. cwd·project.json은 보지 않는다.
    //  구 백필 클라이언트의 project query는 멤버십 검사 뒤에만 허용하는 전환 호환 경로다.
    // 세션 자동 이름(#1808) — 첫 청크에서 '처음 시킨 말'을 알아낸 순간, 아직 이름이 없는 박스에 그 이름을 붙인다.
    //  이름을 안 주고 만든 세션(= 새 세션 폼이 프로젝트명을 프리필하지 않게 된 뒤의 기본)이 여기서 이름을 얻는다.
    //  사람이 지은 이름은 손대지 않고(autoNameUnnamedSession 이 판정), 실패는 전부 삼킨다 — 대화 기록 저장이 먼저다.
    if (atOffset === 0 && data.length > 0) {
      const t = firstUserPromptTitle(data.toString("utf8"));
      if (t) {
        void autoNameUnnamedSession(sessionId, t, {
          lookup: (uuid) => sessionStateByClaudeUuid(uuid),
          // #1979 — 출처는 **rule**(첫 지시 앞부분을 자른 규칙 이름)이다. 기본값 human 을 쓰면 이 자동 이름이
          //  '사람이 지은 이름'으로 굳어져 그 세션이 스스로 짓는 이름(agent)을 영영 막는다.
          renameLocal: async (owner, id, label) => { await editSession({ userId: owner } as LivelyUser, id, { label }, { source: "rule" }); },
          renameNode: (nodeId2, owner, id, label) => nodeRpc(nodeId2, "edit", { user: { userId: owner }, id, patch: { label } }).then(() => undefined),
          saveLabel: (id, label) => updateSessionStateMeta(id, { label, label_source: "rule" }),
          warn: (msg, err) => console.warn(`[session-log] ${msg}:`, (err as Error)?.message ?? err),
        });
      }
    }
    const executionId = req.query.execution !== undefined ? String(req.query.execution) : "";
    const headerExecution = String(req.headers["x-lively-session"] ?? "");
    // 같은 소유자의 다른 실행 id를 대입해 귀속을 바꾸지 못하게, 전송 주체 헤더와 query가 같은 경우만 DB 바인딩을 쓴다.
    const currentBinding = executionId && executionId === headerExecution
      ? await executionSessionProject(executionId, requester).catch(() => null) : null;
    //  #4172 — 작업 상자(증류·카테고리 붙이기·점검·위탁)에서 돈 대화면 'task' 로 찍어 «내 세션 이력» 에서 뺀다. 비치명.
    if (executionId && executionId === headerExecution) void stampTaskSession(nodeId, sessionId, executionId).catch(() => {});
    const claim = sessionLogProjectClaim(currentBinding, req.query.project !== undefined ? Number(req.query.project) : NaN);
    if (claim) {
      try {
        if (currentBinding || (claim.projectId != null && await isProjectMember(claim.projectId, requester))) {
          await recordSessionProject(sessionId, claim.projectId, claim.bindingEpoch);
        }
      } catch { /* 귀속 실패는 비치명 — 로그 저장은 이미 끝났다 */ }
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(r);   // { ok, verdict, bytes } — 보낸 쪽이 bytes 로 로컬 오프셋을 정정한다.
  }));

  // 재연결 오프셋 고지 + 캡처 정책 — 캡처 훅이 **한 번의 GET**으로 "보내야 하나·어떻게·어디부터"를 다 받는다
  //  (로컬 오프셋 상태 파일 불요 — 서버 워터마크가 오프셋의 진실). append 와 같은 소유자 게이트.
  //  capture 는 비밀이 아닌 정책 플래그라 인증된 멤버에게 노출해도 안전(훅이 이걸로 조기 종료 판단).
  app.get("/api/ui/v6/sessions/:id/log/watermark", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    const { mode, nodeId: at, left } = await requestCapture(req, requester, given, userOf(req).guestNode);
    //  find=1 — 컴퓨터를 모르고 찾는 명령줄 도구(lively resume). 있는 자리를 node 로 알려 준다. 훅은 보내지 않는다(#6706). 열람과 같은 자리를 답한다.
    const find = req.query.find === "1";
    const { nodeId, owner } = find ? await recordAt(given, sessionId, requester) : { nodeId: at, owner: await sessionOwner(at, sessionId) };
    if (owner && owner !== requester) throw new HttpError(403, "이 세션 로그의 소유자가 아닙니다");
    // 묘비(#1850) — 완전 삭제된 좌표는 **capture.enabled=false** 로 답한다. 훅은 이 한 번의 GET 으로 "보낼지"를
    //  정하므로(`if (cap.enabled !== true) return`), 여기서 끄면 델타를 아예 만들지 않는다 — POST 로 와서
    //  410 을 맞는 것보다 조용하고 싸다. append 쪽 묘비 게이트는 그대로 둔다(구 훅·직접 호출 방어).
    //  읽기전용·인코그니토(#5048)도 같은 답이다 — 훅이 델타를 만들지 않게. append 쪽 모드 게이트가 둘째 겹. 세션이 떠난 자리(left)도 같다.
    if ((left && !find) || mode !== "normal" || await purgedAt(given, nodeId, sessionId, owner)) {
      res.setHeader("Cache-Control", "no-store");
      res.json({ bytes: 0, capture: { enabled: false, harnesses: [], scope: "main", store: "slim" } });
      return;
    }
    const c = (await getRuntimeConfig()).session_share;
    res.setHeader("Cache-Control", "no-store");
    //  #6165 — 이 열쇠에 기록이 아직 없고 다른 노드 이름의 같은 대화 기록과 견주는 중이면(appendOrAdoptSessionLog) 그 확인 자리를 답한다 —
    //   다음 훅 실행이 처음부터가 아니라 거기서 이어 간다. 확인 상태가 없으면 0(종전 그대로).
    const mark = await sessionLogWatermark(nodeId, sessionId);
    res.json({
      ...(find ? { node: nodeId } : {}),
      bytes: mark > 0 || owner ? mark : adoptVerifiedTo(currentTenant()?.id ?? PRIMARY_TENANT_ID, nodeId, sessionId),
      capture: { enabled: c.enabled, harnesses: c.harnesses, scope: c.scope, store: c.store },
    });
  }));

  // 트랜스크립트 회수(웹뷰, 슬2d) — from 바이트부터 끝까지 JSONL 원문을 돌려준다(렌더는 클라).
  //  열람권한: 소유자(항상) 또는 view_policy="attach" 면 이 세션이 바인딩됐던 프로젝트의 멤버(DB 기반 — 죽은 세션도).
  //  capture.enabled 와 **무관** — 이미 수집된 로그는 조직이 껐어도 소유자·멤버가 볼 수 있다(껐다고 과거를 못 보게 하진 않음).
  app.get("/api/ui/v6/sessions/:id/log", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    const from = req.query.from !== undefined ? Number(req.query.from) : 0;
    if (!Number.isFinite(from) || from < 0 || Math.floor(from) !== from) throw new HttpError(400, "from(오프셋)은 0 이상 정수여야 합니다");
    // #2233 — 이 대화가 딸린 **박스** id(선택). 있으면 얇은 판이 그 박스가 갈아탄 대화들까지 이어 붙인다.
    const boxId = String(req.query.box ?? "").trim();
    if (boxId && !SID_RE.test(boxId)) throw new HttpError(400, "box 형식 오류");

    // 열람 게이트(순수 checkViewGate) — owner·view_policy·멤버십. attach 이고 비소유자일 때만 멤버십 DB 조회.
    const cfg = (await getRuntimeConfig()).session_share;
    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    //  기록이 아직 없으면(첫 대화 전) owner 는 null 이다 — 그때만 레지스트리 축을 보조로 본다(#1631).
    const registryOwner = owner ? null : await sessionRegistryOwner(sessionId);
    const isOwner = (!!owner && owner === requester) || (!owner && !!registryOwner && registryOwner === requester);
    const invited = !isOwner && cfg.view_policy === "attach"
      ? await sessionInvitesMember(sessionId, requester) : false;
    const denied = checkViewGate({ requester, owner, registryOwner, viewPolicy: cfg.view_policy, invited });
    if (denied) throw new HttpError(denied.status, denied.message);

    // #1719 세션 대화창 — to/tail 이 오면 창(window)으로 읽는다(꼬리부터, 상한 4MB — transcript-range.ts).
    //  둘 다 없으면 종전대로 from 부터 끝까지(클래식 대화록 뷰어·이어받기가 전문을 쓴다 — 그 경로는 손대지 않는다).
    // #1746 — 창 읽기와 웹뷰 렌더는 **하네스 어댑터 파서**를 거친다: 저장은 원본 바이트(하네스마다 다른 스키마)지만 화면은 공통
    //  ChatLine 만 안다. 창은 줄 경계로 맞춰(window.ts) X-Log-From/To 를 준다 — 화면은 그 값을 다음 창의 경계로 그대로 쓴다.
    //  파서 없는 하네스(미보고 구 행 포함)는 종전대로 원본을 준다(claude 원본은 ChatLine 의 상위집합이라 화면이 그대로 그린다).
    //  ⚠ to/tail/fmt 없는 GET 은 **원본 바이트** 그대로다 — CLI(`lively resume`)가 그 바이트로 로컬 파일을 물질화한다. 대화창은
    //   증분 폴(from 만)에도 fmt=chat 을 붙여 공통 ChatLine 을 받는다.
    const windowed = req.query.to !== undefined || req.query.tail !== undefined;
    // fmt=thin(#1819) — 타임라인은 창이 아니라 **세션 전체**를 본다(덩치를 버린 같은 모양, 실측 2.24%).
    const thin = req.query.fmt === "thin";
    const chatFmt = windowed || thin || req.query.fmt === "chat";
    const io = harnessIo(await sessionHarness(nodeId, sessionId));
    let log: { from: number; bytes: number; data: Buffer };
    let winEnd: number | undefined;
    let ndjson: string | undefined;            // 어댑터를 거친 공통 ChatLine 본문(있으면 이걸 낸다)
    let headCut = false;                       // #6308 — 얇은 판의 앞이 잘렸나(X-Log-Head-Cut)
    let headTitleConv: string | null = null;   // 그때 «처음» 의 제목을 찾을 대화
    let headTitle: string | null = null;       // 그 제목(X-Log-Head-Title)
    if (chatFmt) {
      const total = await sessionLogWatermark(nodeId, sessionId);
      const rng = thin
        ? { start: Math.max(0, total - THIN_MAX_BYTES), end: total }
        : transcriptRange(total, { from: req.query.from, to: req.query.to, tail: req.query.tail });
      if (io?.parse) {
        const readThin = async (conv: string): Promise<{ text: string; from: number }> => {
          const t = await sessionLogWatermark(nodeId, conv);
          if (!t) return { text: "", from: 0 };
          const rd = { read: (s: number, e: number) => readSessionLog(nodeId, conv, s, e).then((r) => r.data) };
          const s0 = Math.max(0, t - THIN_MAX_BYTES);
          const w = await readAlignedWindow(rd, t, s0, t, false);
          const own = harnessIo(await sessionHarness(nodeId, conv))?.parse ?? io.parse!;   // #6520 — 앞 대화는 다른 AI 의 기록일 수 있다
          return { text: w.data.length ? toThinNdjson(parseWindow(own, `log|${nodeId}|${conv}`, w.from, w.to, w.data.toString("utf8"))) : "", from: w.from };
        };
        const reader = { read: (s: number, e: number) => readSessionLog(nodeId, sessionId, s, e).then((r) => r.data) };
        const win = rng.end > rng.start ? await readAlignedWindow(reader, total, rng.start, rng.end, !thin && req.query.to !== undefined) : { from: rng.start, to: rng.start, data: Buffer.alloc(0) };
        const lines = win.data.length ? parseWindow(io.parse, `log|${nodeId}|${sessionId}`, win.from, win.to, win.data.toString("utf8")) : [];
        ndjson = thin ? toThinNdjson(lines) : toNdjson(lines);
        headCut = win.from > 0;   // 옛 대화를 안 붙이면 종전 판정 그대로 — 지금 대화의 창이 잘렸나
        // ★ #2233 — 얇은 판은 **이 박스가 돌린 대화 전부**다. 박스가 /clear·resume·포크로 대화를 갈아타면 그 전 질문이
        //  통째로 안 보였다(박스 세션과 같은 결함, 같은 처방). box= 는 화면이 알려 주는 이 세션의 박스 id 이고,
        //  사슬은 기록(org_session_conv)에서만 온다 — 노드에는 폴더가 없으니 추측할 여지 자체가 없다.
        //  열람 게이트는 대화마다 다시 건다(같은 소유자·같은 정책일 때만 붙인다).
        //  #6308 — 붙이면서 «앞이 잘렸나» 와 그때 «처음» 의 제목을 찾을 대화를 함께 정한다(box-chain-stitch).
        if (thin && boxId) {
          const history = await sessionConvsFor(boxId).catch(() => []);
          // box= 는 요청에서 오므로 현재 대화와의 연결을 확인한 뒤에만 이력과 잘림 정보를 사용한다.
          // 이력 조회 상한에 지금 대화가 빠진 경우에는 현재 노드 매핑으로 확인한다.
          const linked = history.some((c) => c.conv_uuid === sessionId) ||
            (history.length > 0 && await nodeSessionMapFor([boxId]).then((maps) => {
              const mapped = maps.get(boxId);
              return (mapped?.node_id === nodeId || mapped?.node_id === given) && mapped?.conv_uuid === sessionId;
            }).catch(() => false));
          const known = linked ? history.filter((c) => !c.carried).map((c) => c.conv_uuid).filter((u) => !!u && u !== sessionId) : [];
          const taken = await convsTakenByOtherSession(boxId, known);
          const viewable = async (conv: string): Promise<boolean> => {
            const o = await sessionOwner(nodeId, conv);
            if (!o) return false;
            const mine = o === requester;
            const inv = !mine && cfg.view_policy === "attach" ? await sessionInvitesMember(conv, requester) : false;
            return !checkViewGate({ requester, owner: o, viewPolicy: cfg.view_policy, invited: inv });
          };
          const hasLog = async (conv: string): Promise<boolean> => (await sessionLogWatermark(nodeId, conv)) > 0;
          const st = await stitchBoxChain(known, win.from, { taken, viewable, readThin, hasLog });
          ndjson = st.heads + (ndjson ?? "");
          headCut = st.headCut;
          //  앞이 잘렸으면 «처음 시킨 것» 은 가장 오래된 옛 대화의 제목이다 — 그 대화를 이 사람이 볼 수 있을 때만 준다.
          //   (볼 수 없으면 제목을 주지 않는다 — 지금 대화의 제목으로 갈음하면 틀린 «처음» 이 된다.)
          if (headCut && st.headConv) headTitleConv = await viewable(st.headConv).catch(() => false) ? st.headConv : null;
          else if (headCut) headTitleConv = sessionId;
        } else if (thin && headCut) headTitleConv = sessionId;   // 옛 대화를 안 붙였다 — 앞이 잘린 대화는 지금 대화다(이미 열람 게이트를 넘었다)
        if (headTitleConv) headTitle = await sessionTitle(nodeId, headTitleConv).catch(() => null);
        log = { from: win.from, bytes: total, data: win.data }; winEnd = win.to;
      } else {
        log = await readSessionLog(nodeId, sessionId, rng.start, rng.end);
        winEnd = rng.end;
      }
    } else {
      log = await readSessionLog(nodeId, sessionId, from);
    }
    res.setHeader("Cache-Control", "no-store");
    if (req.query.view === "render") {   // 웹뷰: 사람이 읽을 항목으로 파싱(채널필터) — 툴결과·노이즈 제거.
      // 서브에이전트 트랜스크립트(#905 C1 슬⑥)는 전 줄이 isSidechain 이라, 서브에이전트일 때만 sidechain 포함해 렌더.
      const includeSidechain = !!(await sessionParent(nodeId, sessionId));
      // 비-claude 는 어댑터로 공통 ChatLine 을 만든 뒤 렌더(renderTranscript 는 ChatLine 문법을 읽는다). claude 는 원본 그대로.
      const text = (io && io.parse && io.key !== "claude") ? toNdjson(io.parse(log.data.toString("utf8"), {}).lines) : log.data.toString("utf8");
      // isOwner 를 함께 싣는다(#1850) — 대화록 화면이 [완전 삭제]를 **소유자에게만** 보이려면 이게 필요하다.
      //  이 화면은 공유 링크로도 열리고(view_policy=attach 면 프로젝트 멤버도 본다) 목록을 거치지 않을 수 있어,
      //  클라가 자기 신원만으로는 판정할 근거가 없다. 서버는 위에서 이미 계산해 뒀다.
      res.json({ from: log.from, bytes: log.bytes, isOwner, items: renderTranscript(text, 5000, { includeSidechain }) });
      return;
    }
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("X-Log-Bytes", String(log.bytes));   // 전체 워터마크 — UI 가 증분 tail 에 쓴다
    res.setHeader("X-Log-From", String(log.from));
    if (winEnd !== undefined) res.setHeader("X-Log-To", String(winEnd));
    if (io) res.setHeader("X-Harness", io.key);
    //  #6308 — 얇은 판의 앞이 잘렸나는 from 과 따로 준다(옛 대화를 빼거나 앞을 잘라 붙여도 from 은 지금 대화 창의 시작이다).
    //   파서가 있어 얇은 판을 만든 경우에만 판정이 있다 — 없으면 헤더를 싣지 않고 화면은 종전대로 from 을 본다.
    if (thin && ndjson !== undefined) {
      res.setHeader("X-Log-Head-Cut", headCut ? "1" : "0");
      const enc = headCut && headTitle ? headTitleHeader(headTitle) : null;
      if (enc) res.setHeader("X-Log-Head-Title", enc);
    }
    if (ndjson !== undefined) { res.end(ndjson); return; }
    res.end(log.data);
  }));

  // 서브에이전트 목록(#905 C1 슬⑥) — 이 (부모)세션이 스폰한 서브에이전트들(대화록 아래 트리). 열람 게이트는 log 회수와 동일.
  app.get("/api/ui/v6/sessions/:id/subagents", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    const cfg = (await getRuntimeConfig()).session_share;
    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    //  기록이 아직 없으면(첫 대화 전) owner 는 null 이다 — 그때만 레지스트리 축을 보조로 본다(#1631).
    const registryOwner = owner ? null : await sessionRegistryOwner(sessionId);
    const isOwner = (!!owner && owner === requester) || (!owner && !!registryOwner && registryOwner === requester);
    const invited = !isOwner && cfg.view_policy === "attach" ? await sessionInvitesMember(sessionId, requester) : false;
    const denied = checkViewGate({ requester, owner, registryOwner, viewPolicy: cfg.view_policy, invited });
    if (denied) throw new HttpError(denied.status, denied.message);
    res.setHeader("Cache-Control", "no-store");
    res.json({ subagents: await listSubagentsForSession(nodeId, sessionId) });
  }));

  // 이어 질문하기(#905 C1) · [이어서 대화하기](#6089) — 기록만 남은 대화를 **그 대화가 있던 자리**에서 잇는 새 터미널 세션을 만든다.
  //  소유자만(이어받기는 열람보다 강한 게이트). 어디서 열지는 archived-resume.ts 가 정한다:
  //   · 원본이 박스(node_id='')·cwd 가 공유 루트 아래 → 그 경로로 열어 로컬 기록을 잇는다(없으면 중앙본을 그 경로로 물질화) — 종전 그대로.
  //   · 원본이 노드 · 또는 중앙으로 적혔는데 cwd 가 공유 루트 밖(터미널에서 직접 연 노드 세션) → 그 컴퓨터에 묻고(convProbe)
  //     **그 컴퓨터의 원래 폴더**에서 `--resume` 한다(#6089 — 종전엔 중앙에 대화 없는 새 세션을 말없이 만들었다).
  //   · 못 열면 이유를 말하고 멈춘다(409 등 · body.canNewSession). 대화 없는 «새 세션(원본 기반)» 은 body.newSession=true 일 때만.
  app.post("/api/ui/v6/sessions/:id/resume", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const given = String(body.node ?? req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    // 소유자 게이트 — 이어받기는 소유자만.
    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    if (!owner) throw new HttpError(404, "세션 기록이 없습니다");
    if (owner !== requester) throw new HttpError(403, "이 세션을 이어받을 수 없습니다(소유자만 가능).");

    const log = await readSessionLog(nodeId, sessionId, 0);
    if (!log.bytes) throw new HttpError(404, "이어받을 중앙 기록이 없습니다(내용 0).");
    const logText = log.data.toString("utf8");
    const cwd = firstTranscriptCwd(logText);
    const proj = await latestProjectForSession(sessionId);
    const user = userOf(req);
    const sharedBase = sharedRoot().base;
    const underShared = !!cwd && (cwd === sharedBase || cwd.startsWith(sharedBase + "/"));
    //  #6089 — 대화 없는 새 세션은 사람이 명시로 청할 때만 만든다(화면의 «대화 없이 새 세션 열기»). 종전엔 이어 열지 못하는 모든 경우에 말없이 만들었다.
    const canNewSession = !!proj?.folder;
    //  #6101 — 하네스를 먼저 안다: 중앙에서 잇는 길은 Claude 대화 전용이고, 폴더를 몰라도 그 컴퓨터가 찾아내는 하네스(Codex · Cursor)가 있다.
    //  기록 내용이 Codex rollout 이면 그게 정본이다(transcriptHarnessHint 머리말 — harness 칸은 훅 env 기본값 "claude" 일 수 있다).
    const harness = transcriptHarnessHint(logText)
      || (await sessionHarness(nodeId, sessionId).catch(() => null))
      || (await getSessionState(sessionId).catch(() => undefined))?.harness || "claude";
    //  격리 실행에서 돌던 대화는 그것을 쥔 세션이 거기 없을 때만 중앙에서 잇는다(폴더가 중앙과 같은 자리다 — #6706 · #6827). 남아 있으면 아래에서 그 세션을 열거나, 모른다고 말하고 멈춘다.
    const held = body.newSession === true ? null : await guestHolder(sessionId), origin = held?.node ?? nodeId;
    const start = archivedResumeStart({ nodeId: origin, guestOff: !held && isGuestNode(nodeId), cwd: cwd || null, underShared, newSession: body.newSession === true, canNewSession, harness });
    if (start.kind === "refuse") throw refusalError(start);

    // 원본이 이 박스이고 cwd 가 공유 루트 아래 → 원본 경로에서 이어받기(로컬 없으면 중앙본 물질화).
    if (start.kind === "central" && cwd) {
      if (harness === "codex") {
        //  #6302 — Codex 대화는 Claude 자리가 아니라 **그 사람의 codex 자리**(<홈>/.codex/sessions/Y/M/D/rollout-…-<id>.jsonl)에서 잇는다.
        //   그 id 의 rollout 이 이미 있으면 안 건드리고(지금 쓰는 파일일 수 있다), 없으면 중앙본을 codex 가 찾는 이름으로 둔다.
        //   자리는 createSession 이 그 사람 세션을 띄우는 셈과 같다(forkHomes — 격리면 그 계정 홈 · 아니면 이 호스트 홈, CODEX_HOME 미주입).
        //   못 재면(권한 · 중계 실패) 사본을 만들지 않고 멈춘다 — 못 보는 자리에 한 벌 더 두면 같은 id 의 rollout 이 둘이 된다.
        const osUser = await ensureMemberOsUser(user);
        const nl = logText.indexOf("\n");
        const placed = await ensureCodexRollout(
          { size: log.data.length, read: async (a, z) => log.data.subarray(a, z) },
          { osUser, codexHome: forkHomes(user, osUser).codexHome }, sessionId, nl >= 0 ? logText.slice(0, nl) : logText,
        ).catch((e) => { throw new HttpError(503, "이 Codex 대화를 이어 열 자리에 되살리지 못했어요 — 잠시 뒤 다시 눌러 주세요.", { cause: e }); });
        logger.info({ sessionId, found: placed.found, created: placed.created }, "기록 이어 열기: codex 대화를 그 사람 자리에서 잇는다(#6302)");
      } else {
        await materializeTranscriptIfMissing(cwd, sessionId, log.data);
      }
      // 원본 세션의 모드·기록범위를 승계한다(#1291 v2) — 안 넘기면 읽기전용으로 만든 세션이 일반 모드로 환생하고,
      //  좁혀둔 기록 범위도 풀린다. '이어보기'는 그 세션을 잇는 것이지 새로 여는 게 아니다.
      const prev = await getSessionState(sessionId).catch(() => undefined);
      const session = await createSession(user, {
        kind: "human",   // #2162 — 사람이 기록을 이어 여는 세션
        label: `이어보기 · ${sessionId.slice(0, 8)}`, rootKey: "shared", subpath: path.relative(sharedBase, cwd),
        // #1711 — 원본 세션의 하네스로 연다. 종전엔 "claude" 고정이라, codex 로 만든 세션의 기록을 이어보면
        //  **다른 하네스로** 열리면서 resume id 도 그 하네스에서 무의미해졌다(모드·기록범위는 이미 승계 중이었다).
        //  #6302 — 기록 내용이 Codex 면 Codex 로 연다(위에서 그 자리에 대화를 두었다). sessionId 는 대화 id 라 prev(세션 행)는 대개 없다.
        harness: harness === "codex" ? "codex" : (prev?.harness || "claude"), flags: {}, autoApprove: false, resume: sessionId, projectId: proj?.id, projectSrc: "v6",
        readOnly: !!prev?.read_only, incognito: !!prev?.incognito,
        writeVis: prev?.write_vis ?? undefined, restrictRead: !!prev?.restrict_read,
      });
      res.setHeader("Cache-Control", "no-store");
      res.json({ mode: "resume", session, projectId: proj?.id ?? null, cwd });
      return;
    }

    // 사람이 명시로 청한 새 세션 — 같은 프로젝트에 '원본 기반' 새 세션(이력 없음). 프로젝트 폴더가 없으면 위에서 거절했다.
    if (start.kind === "newSession" && proj?.folder) {
      const prevF = await getSessionState(sessionId).catch(() => undefined);
      const session = await createSession(user, {
        kind: "human",   // #2162 — 사람이 원본을 바탕으로 새로 여는 세션
        label: `새 세션(원본 기반) · ${sessionId.slice(0, 8)}`, rootKey: "shared", subpath: proj.folder,
        harness: prevF?.harness || "claude", flags: {}, autoApprove: false, projectId: proj.id, projectSrc: "v6",   // #1711 — 원본 하네스 승계
        readOnly: !!prevF?.read_only, incognito: !!prevF?.incognito,
        writeVis: prevF?.write_vis ?? undefined, restrictRead: !!prevF?.restrict_read,
      });
      res.setHeader("Cache-Control", "no-store");
      res.json({ mode: "fallback", session, projectId: proj.id, reason: "같은 프로젝트에 대화 없는 새 세션을 만들었어요. 이전 대화는 이어지지 않아요." });
      return;
    }
    if (start.kind !== "probe") throw new HttpError(409, "이어 열 자리를 정하지 못했습니다.");   // 판정상 오지 않는 자리 — 말없이 새 세션을 만들지 않는다

    // #6089 — 원래 컴퓨터(노드)에서 잇는다. 기록이 노드로 적혀 있으면 그 노드에, 중앙으로 적혔는데 폴더가 공유 루트 밖이면
    //  이 사람이 쓸 수 있는 켜진 노드 전부에 묻는다(터미널에서 직접 연 세션 — 훅이 노드 id 를 몰라 '' 로 적었다).
    //  #6101 — 폴더를 모르면 비워 보낸다. Codex · Cursor 는 그 컴퓨터가 대화 id 로 폴더를 찾는다(archived-resume NODE_FINDS_CWD).
    const q = { harness, cwd: cwd || "", convId: sessionId };
    const key = `${currentTenant()?.id ?? ""}|${sessionId}`;
    const reply = await resumeSerial.run(key, async (): Promise<Record<string, unknown>> => {
      //  방금(이 대화로) 띄운 세션이 아직 살아 있으면 그리로 보낸다 — 두 번째 claude 를 띄우지 않는다(resumeSerial 머리말).
      const recent = recentNodeResumes.get(key);
      if (recent && Date.now() - recent.at < RECENT_RESUME_MS
        && (await nodeSessionGone(recent.nodeId, recent.sessionId).catch(() => null)) !== true) {
        return { ...recent.body, already: true };
      }
      //  묻기 전 사실 — origin 은 그 노드 하나, mine 은 켜진 노드 전부. mine 은 **물을 수 있는 노드만 고른 뒤** 상한을 건다(내 컴퓨터 먼저).
      const base = start.scope === "origin" ? [await resumeNodeBase(origin, requester)]
        : await Promise.all(liveNodes().filter((n) => n.online).map((n) => resumeNodeBase(n.id, requester)));
      const targets = new Set(start.scope === "origin" ? [origin] : pickProbeTargets(base, RESUME_PROBE_MAX_NODES));
      const facts = held ? base.map((f): ResumeNode => ({ ...f, probeable: true, probe: held.live ? { present: true, running: { pid: 0, box: held.id }, coord: null, dirExists: true } : { error: "답이 없었습니다" } }))
        : await Promise.all(base.map((f) => (targets.has(f.id) ? probeResumeNode(f, requester, q) : f)));
      const plan = archivedResumeDecide({ scope: start.scope, harness, convId: sessionId, cwd, canNewSession, nodes: facts });
      if (plan.kind === "refuse") throw refusalError(plan);
      //  #6123 — 그 대화는 이미 그 컴퓨터의 라이블리 세션 안에서 돈다 → 새로 띄우지 않고 **그 세션을 연다**. 그 세션이 이 사람의 것일 때만이다 —
      //   아니면(남의 세션 · 행 없음) 종전의 «열려 있어요» 거절을 던진다. 화면은 mode=open 이면 그 세션으로 옮겨 간다(session-chat · sessions.ts).
      if (plan.kind === "open") {
        const decided = openLiveReply(plan, await getSessionState(plan.sessionId).catch(() => undefined), requester, proj?.id ?? null);
        if (!decided.ok) throw refusalError(decided.refusal);
        return decided.body;
      }
      const at = facts.find((f) => f.id === plan.nodeId);
      const prev = await getSessionState(sessionId).catch(() => undefined);
      let session: Awaited<ReturnType<typeof launchSession>>;
      try {
        session = await launchSession(user, {
          kind: "human",   // #2162 — 사람이 기록을 이어 여는 세션
          label: `이어보기 · ${sessionId.slice(0, 8)}`, rootKey: plan.coord.rootKey, subpath: plan.coord.subpath,
          harness, flags: {}, autoApprove: false, resume: sessionId, projectId: proj?.id, projectSrc: "v6",
          readOnly: !!prev?.read_only, incognito: !!prev?.incognito,
          writeVis: prev?.write_vis ?? undefined, restrictRead: !!prev?.restrict_read,
        }, { nodeId: plan.nodeId, hostProfile: !!at?.hostProfile, invites: [] });
      } catch (e) {
        //  물은 뒤 띄우다 실패했다(그 사이 꺼짐 · 노드 실행 실패 …) — 앞의 거절과 같은 꼴로, 새 세션 선택지를 함께 싣는다.
        const status = e instanceof HttpError ? e.status : 502;
        const why = e instanceof Error ? e.message : String(e);
        throw new HttpError(status, `${plan.nodeName}에서 이 대화를 띄우지 못했어요(${why}).`, {
          body: { ...(e instanceof HttpError ? e.body ?? {} : {}), canNewSession, node: { id: plan.nodeId, name: plan.nodeName } },
        });
      }
      //  새 세션이 이 대화를 «돈다» 고 적어 둔다(복원 경로 #2122 와 같은 두 자리) — 그래야 목록이 이 기록과 새 세션을 한 줄로 잇고,
      //   새 세션이 멈춘 뒤 [이어서 열기]가 같은 대화로 정밀 복원된다. 실패해도 세션은 떠 있다(로그만).
      await setNodeSessionMap(session.id, plan.nodeId, sessionId, requester, null)
        .catch((e) => logger.warn({ err: e, id: session.id, convId: sessionId }, "resume(node): 내구 맵 기록 실패(비치명)"));
      await setClaudeSessionId(session.id, sessionId, requester, null)
        .catch((e) => logger.warn({ err: e, id: session.id, convId: sessionId }, "resume(node): 대화 id 기록 실패(비치명)"));
      const out = { mode: "resume", session, projectId: proj?.id ?? null, cwd: plan.cwd, node: { id: plan.nodeId, name: plan.nodeName },
        ...(plan.warning ? { warning: plan.warning } : {}) };
      rememberNodeResume(key, { nodeId: plan.nodeId, sessionId: session.id, body: out });
      return out;
    });
    res.setHeader("Cache-Control", "no-store");
    res.json(reply);
  }));

  // 이 세션이 조직에 남긴 것(#1850 P2) — 확인창이 "무엇을 지울지" 사람에게 고르게 하려면 먼저 보여줘야 한다.
  //  소유자만. 목록일 뿐이라 아무것도 바꾸지 않는다.
  app.get("/api/ui/v6/sessions/:id/footprint", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    const denied = checkPurgeGate({ requester, owner });
    if (denied) throw new HttpError(denied.status, denied.message);
    res.setHeader("Cache-Control", "no-store");
    res.json(await sessionFootprint(nodeId, sessionId, owner));
  }));

  // 고른 범위까지 함께 지운다(#1850 P2) — 대화 기록 + 이 세션이 만든 지식·프로젝트·작업 기록,
  //  그리고 이 세션이 **고친** 지식은 세션 직전 판으로 되돌린다.
  //  ⚠ DELETE(대화만)와 나눠 둔 이유: 지울 목록이 본문에 실려야 하고, 대화만 지우는 종전 경로를 깨지 않기 위해.
  app.post("/api/ui/v6/sessions/:id/purge", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");
    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    const denied = checkPurgeGate({ requester, owner });
    if (denied) throw new HttpError(denied.status, denied.message);

    const b = (req.body ?? {}) as Record<string, unknown>;
    const strArr = (v: unknown): string[] => Array.isArray(v) ? v.map(String).filter((x) => x.length > 0 && x.length <= 200).slice(0, 500) : [];
    const numArr = (v: unknown): number[] => Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500) : [];

    // ⚠ 사람이 고른 것만 지운다 — 그런데 그 목록을 **그대로 믿지 않는다**. 지금 다시 발자국을 조회해
    //  '이 세션이 실제로 남긴 것' 안에 있는 이름만 남긴다. 안 그러면 이 엔드포인트가 임의의 지식·프로젝트를
    //  지우는 통로가 된다(자기 세션 하나만 있으면 남의 지식 이름을 실어 보낼 수 있다).
    //  규칙 B(원준 2026-08-24) 도 여기서 **서버가** 지킨다 — 그 뒤에 남이 손댄 지식·프로젝트, 다른 세션이 붙은 프로젝트는
    //  화면이 못 고르게 하지만, 화면을 믿지 않고 한 번 더 거른다. 세션 하나를 버리며 남의 작업을 날릴 수는 없다.
    const fp = await sessionFootprint(nodeId, sessionId, owner);
    //  '만든 것'은 첫 감사 행의 actor 가 주인인 것만 온다(sessionFootprint) — 남의 문서는 애초에 이 집합에 없다(#1850 P4).
    //  others_during(창 안에 다른 사람 손이 닿은 것)은 규칙 B 의 반쪽 — 되돌리기·삭제 어느 쪽도 하지 않는다.
    const okCreated = new Set(fp.knowledge_created.filter((k) => !k.touched_after && !k.others_during).map((k) => k.name));
    const okEdited = new Set(fp.knowledge_edited.filter((k) => !k.touched_after && !k.others_during).map((k) => k.name));
    const okProjects = new Set(fp.projects.filter((p) => p.created_here && !p.touched_after && p.other_sessions === 0).map((p) => p.id));
    const knowledge = strArr(b.knowledge).filter((n) => okCreated.has(n));
    //  자료는 지식에 묶인다 — 지식에 붙은 자료(linked)는 **그 지식을 실제로 지울 때만** 함께 지운다. 종전엔 "만든 지식 지우기"를
    //  풀어도 자료가 지워져 인용은 남고 근거가 사라졌다. 안 붙은 자료(linked=false)는 그 자체로 대상.
    const okSources = new Set(fp.sources.filter((x) => !x.linked || knowledge.length > 0).map((x) => x.id));
    const okTasks = new Set(fp.tasks.map((t) => t.id));
    const okCategories = new Set(fp.categories.map((c) => c.id));
    const sel: PurgeSelection = {
      knowledge,
      revert: strArr(b.revert).filter((n) => okEdited.has(n)),
      projects: numArr(b.projects).filter((i) => okProjects.has(i)),
      sources: numArr(b.sources).filter((i) => okSources.has(i)),
      tasks: numArr(b.tasks).filter((i) => okTasks.has(i)),
      categories: numArr(b.categories).filter((i) => okCategories.has(i)),
      activities: b.activities === true,
    };

    const footprint = await purgeFootprint(sel, fp.tmux_session_id, fp.window?.from ?? null, requester);

    // 지운 프로젝트의 폴더 — DB 가 확정된 **뒤에** 디스크를 지운다(디스크는 롤백이 없다). 이 호스트에 없으면(원격 노드·
    //  이미 없음) 건너뛰고 개수로 말한다. 워크스페이스 밖 경로는 projectDirOnThisHost 가 null 을 준다(밖은 절대 안 지운다).
    let folders_deleted = 0;
    for (const folder of footprint.project_folders) {
      const abs = projectDirOnThisHost(folder);
      if (!abs) continue;
      try { await fsRm(abs, { recursive: true, force: true }); folders_deleted++; }
      catch (e) { logger.warn({ err: e, folder }, "완전 삭제 — 프로젝트 폴더 삭제 실패(비치명)"); }
    }

    // 대화 기록은 기본으로 함께 지운다(이 흐름의 출발점이다). log:false 면 남긴다.
    let log: Awaited<ReturnType<typeof purgeSessionLog>> | null = null;
    let localFiles = 0;
    if (b.log !== false) {
      let cwd: string | null = null;
      try { cwd = firstTranscriptCwd((await readSessionLog(nodeId, sessionId, 0, 256 * 1024)).data.toString("utf8")); }
      catch { /* 본문을 못 읽어도 중앙 삭제는 진행한다 */ }
      log = await purgeSessionLog(nodeId, sessionId, requester, given);
      if (nodeId === "" && cwd) { try { localFiles = await deleteTranscriptFiles(cwd, sessionId, requester); } catch { /* 권한 등 */ } }
    }

    // 감사 — 내용 없이 '무엇을 얼마나 지웠나'만(이 경로가 지우려는 게 바로 내용이다).
    await auditOrgContent("session_log", `${nodeId}|${sessionId}`, "delete", null,
      { bytes: log?.bytes ?? 0, chunks: log?.chunks ?? 0, subagents: log?.subagents ?? 0, local_files: localFiles, ...footprint },
      { actor: requester, source: "web" });

    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, log, localFiles, localPending: given || nodeId || null, ...footprint, folders_deleted });
  }));

  // 세션 기록 **완전 삭제**(#1850) — 소유자가 자기 대화 전문을 남김없이 지운다. 되돌릴 수 없다(휴지통 없음).
  //  왜 휴지통이 없나: 지식·프로젝트 삭제는 감사 스냅샷(org_content_audit.before)에 전문을 남겨 복원하지만,
  //  그 구조를 여기 그대로 쓰면 "지웠는데 내용이 감사 테이블에 그대로 있는" 상태가 된다 — 개인정보 파기 요구에
  //  대한 답이 못 된다. 그래서 이 경로만은 **스냅샷을 남기지 않는다**. 감사에는 '누가 언제 무엇을 지웠나'만.
  //  지우는 범위(세 겹):
  //   ① 중앙 — 대화 청크·워터마크·세션 레지스트리(제목 포함)·서브에이전트 대화록·프로젝트 귀속
  //   ② 로컬 — 이 박스의 대화 파일(<cwd 인코딩>/<uuid>.jsonl + 서브에이전트 폴더)
  //   ③ 앞으로 — 묘비를 세워 캡처 훅의 재수집을 거부(안 그러면 살아 있는 세션이 다음 턴에 전문을 다시 올린다)
  //  ⚠ 원격 노드(node_id≠'') 세션의 **로컬 파일은 그 컴퓨터에 있어 여기서 못 지운다** — 응답에 사실대로 싣는다.
  app.delete("/api/ui/v6/sessions/:id", auth, wrap(async (req, res) => {
    const requester = idOf(userOf(req));
    const sessionId = String(req.params.id ?? "");
    if (!SID_RE.test(sessionId)) throw new HttpError(400, "세션 id 형식 오류");
    const given = String(req.query.node ?? "");
    if (!NODE_RE.test(given)) throw new HttpError(400, "node 형식 오류");

    const { nodeId, owner } = await recordAt(given, sessionId, requester);
    const denied = checkPurgeGate({ requester, owner });
    if (denied) throw new HttpError(denied.status, denied.message);

    // 로컬 파일을 지우려면 그 세션의 cwd 가 필요한데, 그 값은 **로그 본문에만** 있다(session 행엔 없다).
    //  지우고 나면 알아낼 방법이 없으므로 반드시 먼저 회수한다. 앞부분만 읽으면 충분하다(cwd 는 첫 줄들에 있다).
    let cwd: string | null = null;
    try { cwd = firstTranscriptCwd((await readSessionLog(nodeId, sessionId, 0, 256 * 1024)).data.toString("utf8")); }
    catch { /* 본문을 못 읽어도 중앙 삭제는 진행한다 — 로컬 파일만 못 지운다(응답에 표시) */ }

    const purged = await purgeSessionLog(nodeId, sessionId, requester, given);

    // 로컬 파일 — 게이트웨이 로컬 세션(node_id='')만. 실패해도 중앙 삭제를 되돌리지 않는다(부분 성공을 사실대로 보고).
    let localFiles = 0;
    if (nodeId === "" && cwd) {
      try { localFiles = await deleteTranscriptFiles(cwd, sessionId, requester); }
      catch { /* 권한 등으로 못 지움 — localFiles=0 이 그대로 사실이다 */ }
    }

    // 감사 — before 는 **null**(스냅샷 없음, 위 주석). after 도 내용이 아니라 '얼마를 지웠나'뿐이다.
    await auditOrgContent("session_log", `${nodeId}|${sessionId}`, "delete", null,
      { bytes: purged.bytes, chunks: purged.chunks, subagents: purged.subagents, local_files: localFiles },
      { actor: requester, source: "web" });

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true, ...purged, localFiles,
      // 원격 노드면 그 컴퓨터의 파일은 남는다 — 화면이 이걸 그대로 사람에게 말한다(#1582: 실제로 일어난 일만).
      localPending: given || nodeId || null,
    });
  }));
}
