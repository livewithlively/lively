// 웹터미널 세션 desired-state DB 미러(#1059 E) — org_session_state CRUD + touch.
//
// 왜(#1059): 세션 메타 SoT 는 tmux @box_* user-option 이라 **재부팅(tmux 서버 사망)에 통째로 증발**한다.
//  이 스토어가 그 desired-state 를 DB 에 미러해, 재부팅 후에도 세션이 '복원 가능(restorable)' 목록으로 남고
//  '열 때' lazy 하게 createSession(resume=<id>)로 재생성된다(terminal-sessions.listRestorableSessions / restore 엔드포인트).
//
// ⚠ **미러지 SoT 아님**: tmux 가 살아있으면 tmux 가 진실. 이 테이블은 재부팅 백업 + F(reaper) desired-state 보존처다.
//  그래서 upsert 는 세션 생성/수정 때 얇게 따라 붙고(best-effort — 실패해도 세션 생성은 안 막는다), 실제 가시성·상태는
//  listSessions(tmux) 가 판정한다. managed 세션은 여기 넣지 않는다(keep-alive 가 영속 소유 — createSession 이 skip).
//
// 관련: src/sessions/managed-sessions.ts(동형 desired-state 스토어) · src/terminal/terminal-sessions.ts(쓰기 배선·복원 병합) ·
//  src/sessions/session-reaper.ts(#1059 F — idle 회수 시 이 레코드를 보존해 restorable 로 남긴다).
//
// #1791 — **노드 세션(node_id 있음)도 여기 산다. 쓰는 쪽은 게이트웨이뿐이다.** 노드 에이전트 프로세스(멤버 PC·워커)에는
//  DB 가 없다 — 그래서 이 모듈의 쓰기·읽기는 노드에서 **조용히 no-op** 이다(아래 onNode()). 종전엔 노드의 createSession 이
//  같은 upsert 를 시도해 세션마다 "desired-state 미러 실패" 를 찍고, collectSessions 의 desired 조회가 3초마다 실패 로그를
//  남겼다(하루 9천 줄 — 실 오류를 가렸다). 노드 세션의 정본 행은 게이트웨이가 create 릴레이 직후 쓴다
//  (terminal/node-session-state.ts). 노드가 이 표를 읽지 않아도 되는 이유: 노드는 자기 tmux(@box_*)로 충분하고,
//  가시성·복원 판정은 전부 게이트웨이 몫이다(F7 정책/실행 분리).
import { dataStores } from "../db/data-stores.js";
import { changedRowsCache } from "../db/changed-rows.js";
import { boundTenantId, itemsPool, withTx, type Db } from "../db/client.js";
import { currentTenant } from "../org/tenant-context.js";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { creationOriginOf, type SessionCreationOrigin } from "./session-creation.js";
import { type LabelSource } from "./session-label-source.js";
// 노드 에이전트 프로세스 판별자 — #2599 T2 이후 실행 토폴로지가 그 판정의 단일 출처다(자리마다 되묻지 않는다).
import { onNode } from "../exec-topology.js";
// #4783 — 이 판이 왜 끝났나(끝낸 자리가 적는다). 모양·판정은 순수 모듈에 있다.
import { endNoteOf, buildEndNote, END_NOTE_LIFE_MARK, END_REPORT_CLOCK_SLACK_SEC, type SessionEndNote, type SessionEndInput } from "./session-end.js";

export interface SessionState {
  creation_origin?: SessionCreationOrigin;
  id: string;                 // 세션 id(box-<slug>-<hex>) = tmux 세션명 = claude --resume 인자(#905 C1)
  owner: string;              // @box_owner
  // #2162 — **이 세션을 누가·무엇을 위해 열었나**(human|task|managed|app|login). 종류 판정의 정본.
  //  종전엔 이 축이 없어 서버(managed·loginFor·appId)와 훅(env) 신호가 갈라져 있었고, 새 기계 세션
  //  경로가 말없이 '사람 세션'이 됐다(#1979 에서 두 번). NULL = 이 컬럼 이전 행 → `human` 으로 읽는다.
  kind?: string | null;
  label: string | null;
  // #1979 — 이 이름을 **누가 지었나**(id|rule|agent|human). 낮은 쪽이 높은 쪽을 못 덮는 걸쇠의 근거
  //  (표는 session-label-source.ts). 입력에선 선택 — 안 실어 보내면 이전 값 보존(upsert COALESCE).
  //  NULL = 이 컬럼 이전 행 → 읽는 쪽이 `rule` 로 정규화한다.
  label_source?: string | null;
  harness: string;            // claude·codex·shell
  dir: string | null;         // @box_dir(작업 절대경로)
  root_key: string | null;    // 재생성 좌표 — createSession(input.rootKey)
  subpath: string | null;     // 재생성 좌표 — createSession(input.subpath)
  flags: Record<string, string>; // @box_flags(적용된 하네스 플래그)
  auto_approve: boolean;
  invites: string[];          // @box_invites
  project_id: number | null;  // @box_project
  project_src: string | null; // @box_project_src(v6|org)
  app_id?: string | null;     // #1780 D4 — 이 세션이 어느 앱으로 떴나(@box_app 미러). null=일반 세션. 입력에선 선택(미전송=null).
  read_only: boolean;         // 실행 모드(#1007+)
  incognito: boolean;
  // #1291 v2 — 기록 범위(write cap)·read 축소. tmux 가 권위, 여기는 미러(재부팅 후 복원이 캡을 잃지 않게).
  //  입력에선 선택(안 실어 보내면 이전 값 보존 — 위 upsert 의 COALESCE 참고), 조회 결과에선 항상 채워진다.
  write_vis?: string | null;   // 'open'|'audience'|'private' / null=미설정(실행 폴더에서 재파생)
  restrict_read?: boolean;
  created: number | null;     // session_created(epoch초)
  last_busy: number | null;   // @box_last_busy(마지막 작업 epoch초) — restorable 카드 시간표시용
  last_seen: string | null;   // 마지막 라이브(tmux) 관측 시각(진단용)
  // #2022 — 이 행을 게이트웨이가 **노드 스냅샷에서 발견해** 적었나. true 면 workspace 좌표(root_key·subpath)를 모른다
  //  (그 컴퓨터에서 직접 띄운 세션이라 dir 만 있고, 그 경로를 좌표로 되돌리려면 그 노드의 루트 설정이 필요하다).
  //  목록엔 보이지만 복원은 거절한다 — 좌표를 추측하면 엉뚱한 폴더에서 되살아난다.
  discovered?: boolean;
  claude_session_id: string | null; // #1059 정밀복원 — 이 box 가 현재 도는 claude 세션 UUID(work-flag 훅 보고, last-write-wins). null=미상→picker.
                                    //  ⚠ 이름만 claude 다 — 값은 **그 하네스의 대화 id**(codex·opencode·agy·grok 어댑터가 자기 id 를 같은 통로로 보고, #1711).
  transcript_path: string | null;   // #1746 — 그 대화 파일의 절대경로(훅 페이로드 transcript_path, 세션 안에서 보고 → 어느 홈인지 서버가 짐작 안 함).
                                    //  대화창이 이걸로 읽는다(harness-io/locate.ts 가 소유자 뿌리 안인지 검증). null=미보고 → 규약 폴백.
  exited_at: string | null;   // #1059 — 사용자 정상 종료(/exit·logout) 표시. null=재부팅·회수(중단됨). 복원목록 라벨 구분용.
  exit_reason: string | null; // #1059 — 종료 사유(prompt_input_exit·logout, 진단용).
  // #1791 — 이 세션이 도는 노드 id(org_node.id). null = 게이트웨이 박스(중앙 tmux). 복원은 이 노드에 create 를 릴레이하고,
  //  목록은 이 값으로 '그 노드의 세션'임을 표시한다. 조회 결과엔 항상 있고, 입력에선 선택(없으면 박스).
  node_id?: string | null;
  // #2231 — 이 세션이 **이어진 새 세션의 id**(복원 성공 시 기록). null = 아직 이어지지 않음(= 되살릴 수 있는 행).
  //  옛 id 를 가리키던 화면·링크가 막다른 길이 되지 않게 하는 이정표다 — 목록에는 안 나오고(listAllSessionStates),
  //  옛 id 로 오는 복원·메타 조회만 이 값을 따라 새 세션으로 안내한다(terminal/routes.ts · session-meta.ts).
  superseded_by?: string | null;
  // #4695 T5 — 하네스를 끄기 전에 남긴 쪽지(보내지 않은 글·답을 기다리던 질문). 조회 결과에만 실린다(입력에선 안 받는다 —
  //  쓰는 자리는 setSessionStopNote 하나다). 모양은 session-stop-rule.ts StopNote.
  stop_note?: SessionStopNote | null;
  // #4783 — 이 판이 **왜 끝났나**(session-end.ts). 판이 태어날 때 {v:1} 이 찍히고, 끝낸 자리가 why 를 적는다. 조회 결과에만 실린다
  //  (쓰는 자리는 markSessionEnded·markSessionEndSeen 과 판 시작 upsert 뿐이다). null = 옛 판(사유를 모른다).
  end_note?: SessionEndNote | null;
  // #4783 후속 — **마지막으로 관측한 실행 상태**(종료 규칙 sweep 이 매 틱 관측할 때마다 적는다). end_note 가 빌 때의 폴백 —
  //  세션이 끝낸 자리를 안 거치고 꺼져도(노드 죽음·재시작·PC 꺼짐·고장) 꺼질 때 상태를 안다. 조회 결과에만 실린다.
  last_run_state?: SessionLastRunState | null;
}

/**
 * #4783 후속 — 종료 규칙이 마지막으로 관측한 이 세션의 실행 상태. 세션이 어떤 길로 꺼지든 이 값이 남아
 *  화면이 «꺼질 때 무슨 상태였나» 를 그린다(working 도중 끊김=고장 · asking=확인 필요 · done=완료).
 */
export interface SessionLastRunState {
  /** 관측 시각(epoch초) */
  at: number;
  /** working(턴·백그라운드 작업 전 작업 중) · done(턴 끝·기다리는 일 없음) · asking(승인·선택 대기) · bg(백그라운드 작업) · scheduled(예약 깨움 대기) */
  run: "working" | "done" | "asking" | "bg" | "scheduled";
}

/**
 * 하네스를 끄기 전에 남긴 쪽지(#4695 T5) — 대화창이 다음에 열 때 입력칸·답을 기다리는 질문으로 되돌린다.
 *  저장은 JSON 그대로다(이 모듈은 모양을 판정하지 않는다 — 쓰는 쪽이 session-stop-rule.ts, 읽는 쪽이 화면).
 */
export interface SessionStopNote {
  /** 끈 시각(epoch초) */
  at: number;
  /** 왜 껐나 — done(완료+안 봄) · asking(질의+안 봄) · exited(하네스가 끝나 셸만 남음) */
  why: "done" | "asking" | "exited";
  harness: string;
  /** 하네스 입력창에 쓰다 만 글 */
  draft?: string;
  /** 답을 기다리던 질문(화면에서 읽은 것) */
  question?: StopQuestion;
}
export interface StopQuestion {
  /** ask = 선택 질문(AskUserQuestion 류) · permission = 실행 승인 · plan = 계획 승인 · other = 그 밖의 대화상자 */
  kind: "ask" | "permission" | "plan" | "other";
  /** 질문 묶음 — 선택 질문은 여러 개일 수 있다(claude 탭). 승인은 하나. */
  //  multi = 여러 개 고르기 · free = 직접 써서 답할 수 있다(claude «Type something»).
  items: Array<{ header?: string; text: string; options: Array<{ n: number; label: string; desc?: string }>; multi?: boolean; free?: boolean }>;
  /** 승인이면 실행하려던 대상(명령·파일) */
  target?: string;
  /** 다시 열면 같은 창이 다시 뜨나(codex 실측 — 대화 파일에 그 요청이 남는다). 참이면 화면은 «다시 열고 그 창에서 답하기» 로 안내한다. */
  reappears?: boolean;
}

// createSession 이 넘기는 desired-state(생성/재생성 시 upsert). last_seen 은 서버가 now(), claude_session_id·exited_at·
//  exit_reason 은 생성 시점엔 미상(훅이 세션 시작/종료 때 사후 채움) — 전부 입력에서 제외(생성 시 NULL).
export type SessionStateInput = Omit<SessionState, "last_seen" | "claude_session_id" | "transcript_path" | "exited_at" | "exit_reason" | "stop_note" | "end_note"> & {
  /**
   * #4783 — 이 판의 pane 이 **끝을 보고하는 런처**(catalog LAUNCH_STOP_SH)로 뜨나. 참이면 판 시작 표식 {v:1} 을 찍는다 — 그 판은
   *  끝내는 자리가 전부 사유를 적으므로 사유 없이 사라지면 고장으로 확인할 수 있다(session-end-lost). 거짓이면(셸 세션 · grok·opencode ·
   *  대화 런타임·app-server pane · 셀프호스트 · 노드) 표식이 없다 — 정상 종료를 적는 자리가 없어 «사유 없음» 이 고장의 표시가 아니다.
   */
  end_mark?: boolean;
  /** 종료 보고의 공개 번호. 생성·복원할 때마다 달라진다. 종료 규칙 표식(v)과 별개다. */
  end_report_id?: string;
  end_report_shared?: boolean;
};

// export: session-desired.ts 가 자기 쿼리 결과를 같은 규칙으로 해석해야 한다(파싱이 두 벌이 되면 갈린다).
export function rowToState(r: Record<string, any>): SessionState {
  return {
    creation_origin: creationOriginOf(r.creation_origin),
    id: r.id, owner: r.owner, kind: (r.kind as string | null) ?? null, label: r.label ?? null, label_source: (r.label_source as string | null) ?? null, harness: r.harness || "claude",
    dir: r.dir ?? null, root_key: r.root_key ?? null, subpath: r.subpath ?? null,
    flags: (r.flags && typeof r.flags === "object" && !Array.isArray(r.flags)) ? r.flags : {},
    auto_approve: !!r.auto_approve,
    invites: Array.isArray(r.invites) ? r.invites.filter((x: unknown): x is string => typeof x === "string") : [],
    project_id: r.project_id != null ? Number(r.project_id) : null,
    project_src: r.project_src ?? null,
    app_id: r.app_id ?? null,   // #1780 D4

    read_only: !!r.read_only, incognito: !!r.incognito,
    write_vis: (r.write_vis as string | null) ?? null, restrict_read: !!r.restrict_read,
    created: r.created != null ? Number(r.created) : null,
    last_busy: r.last_busy != null ? Number(r.last_busy) : null,
    last_seen: r.last_seen ? new Date(r.last_seen).toISOString() : null,
    claude_session_id: r.claude_session_id ?? null,
    transcript_path: r.transcript_path ?? null,
    exited_at: r.exited_at ? new Date(r.exited_at).toISOString() : null,
    exit_reason: r.exit_reason ?? null,
    node_id: (r.node_id as string | null) ?? null,
    discovered: !!r.discovered,   // #2022 — 노드 스냅샷에서 발견한 행(좌표 미상)
    superseded_by: (r.superseded_by as string | null) ?? null,   // #2231 — 이어진 새 세션 id(이정표)
    stop_note: stopNoteOf(r.stop_note),                            // #4695 T5 — 끄기 전에 남긴 쪽지(모양이 틀리면 없음)
    end_note: endNoteOf(r.end_note),                               // #4783 — 이 판이 왜 끝났나(모양이 틀리면 없음 = 모름)
    last_run_state: lastRunStateOf(r.last_run_state),              // #4783 후속 — 마지막 관측 실행 상태(end_note 가 빌 때의 폴백)
  };
}

/** #4783 후속 — DB 의 last_run_state 를 읽는다. 시각·run 이 없거나 모르는 값이면 없음(손으로 넣은 값·깨진 행이 화면에 새지 않게). */
export function lastRunStateOf(v: unknown): SessionLastRunState | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const n = v as Record<string, unknown>;
  if (typeof n.at !== "number" || !Number.isFinite(n.at)) return null;
  if (n.run !== "working" && n.run !== "done" && n.run !== "asking" && n.run !== "bg" && n.run !== "scheduled") return null;
  return { at: n.at, run: n.run };
}

/** #4695 T5 — DB 의 쪽지를 읽는다. 끈 시각·사유가 없는 값은 쪽지가 아니다(손으로 넣은 값·깨진 행이 화면에 새지 않게). */
export function stopNoteOf(v: unknown): SessionStopNote | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const n = v as Record<string, unknown>;
  if (typeof n.at !== "number" || !Number.isFinite(n.at)) return null;
  if (n.why !== "done" && n.why !== "asking" && n.why !== "exited") return null;
  return n as unknown as SessionStopNote;
}

/** #4695 T5 — 하네스를 끄기 전에 쪽지를 남긴다(덮어쓴다). 행이 없으면 아무 일도 없다 — 반환은 «적었나». best-effort. */
export async function setSessionStopNote(id: string, note: SessionStopNote): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query("UPDATE org_session_state SET stop_note=$2::jsonb, updated_at=now() WHERE id=$1", [id, JSON.stringify(note)]);
  return (r.rowCount ?? 0) > 0;
}

/** #4695 T5 — 쪽지를 지운다(다음 턴이 돌기 시작했다 — 쪽지는 지난 일이다). 쪽지가 없는 행은 안 건드린다. */
export async function clearSessionStopNote(id: string): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query("UPDATE org_session_state SET stop_note=NULL WHERE id=$1 AND stop_note IS NOT NULL", [id]);
  return (r.rowCount ?? 0) > 0;
}

// #1059 정밀복원 — work-flag 훅이 (box-id, claude session UUID)를 보고. **owner-gated**(호출자가 그 box 소유자일 때만) +
//  레코드 존재 시에만 갱신(UPDATE, INSERT 안 함 — 미러 없는 세션엔 안 만든다). last-write-wins(UUID 변경 시 최신으로).
//  반환 rowCount>0 = 갱신됨(권한·존재 확인 결과). best-effort 호출(실패 무해).
//  #1746 — transcript_path(그 대화 파일의 절대경로)를 함께 받는다. 안 주면(구 훅) 기존 값을 보존하고, 주면 덮는다(같은 대화 id 라도
//  파일 위치가 바뀔 수 있다 — /clear·resume 은 uuid 자체가 바뀌므로 어차피 새 보고). 검증(뿌리 안인지)은 읽는 쪽(locate.ts)이 한다 —
//  저장은 문자열일 뿐이고, 읽을 때 소유자·하네스 기준으로 걸러야 뜻이 있다.
export async function setClaudeSessionId(id: string, claudeUuid: string, owner: string, transcriptPath?: string | null): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    "UPDATE org_session_state SET claude_session_id=$2, transcript_path=COALESCE($4, transcript_path), updated_at=now() WHERE id=$1 AND owner=$3",
    [id, claudeUuid, owner, transcriptPath ?? null],
  );
  invalidateDisplayRead();
  const ok = (r.rowCount ?? 0) > 0;
  // #2233 — 덮어쓴 옛 uuid 를 잃지 않게 사슬에도 쌓는다. 갱신된 행(= 소유자 확인됨)일 때만.
  if (ok) await recordSessionConv(id, claudeUuid, owner, transcriptPath ?? null).catch(() => false);
  return ok;
}

const NODE_MAP_UPSERT = `INSERT INTO org_node_session_map(box_id, node_id, conv_uuid, owner, transcript_path, updated_at)
     VALUES($1,$2,$3,$4,$5,now())
     ON CONFLICT (tenant_id, box_id) DO UPDATE SET
       node_id=EXCLUDED.node_id, conv_uuid=EXCLUDED.conv_uuid,
       transcript_path=COALESCE(EXCLUDED.transcript_path, org_node_session_map.transcript_path), updated_at=now()
     WHERE org_node_session_map.owner = EXCLUDED.owner`;

// ── #1752 갭2 — **노드 세션**의 box-id ↔ 대화 uuid 매핑(org_node_session_map). ──
//  노드 세션은 org_session_state 행이 없어(노드가 DB 없이 생성) 위 setClaudeSessionId 가 0행 UPDATE 로 끝났다 —
//  그 순간 훅이 보고한 대화 uuid 가 증발해, 채팅창이 그 세션의 중앙 기록(session_log — 키가 곧 이 uuid)에 못 닿았다.
//  이 매핑이 있으면: 라이브 노드 세션 = 목록 행에 claudeSessionId 가 실려 채팅창이 중앙 기록으로 폴백하고,
//  노드가 꺼진 뒤 = 기록 행(session_log)으로 계속 읽힌다. 스키마 근거: org/schema/node-session-map.ts.
//  owner 가드: 첫 보고자가 owner 로 고정되고, 이후 갱신은 같은 owner 일 때만(남의 box_id 를 가로채 남의 채팅창을
//  엉뚱한 대화로 보내는 오염 차단 — setClaudeSessionId 의 owner-gate 와 같은 이유). last-write-wins(uuid 변경 시 최신).
export async function setNodeSessionMap(
  boxId: string, nodeId: string, convUuid: string, owner: string, transcriptPath?: string | null,
): Promise<boolean> {
  const r = await dataStores.runtime(itemsPool).query(NODE_MAP_UPSERT, [boxId, nodeId, convUuid, owner, transcriptPath ?? null]);
  const ok = (r.rowCount ?? 0) > 0;
  if (ok) await recordSessionConv(boxId, convUuid, owner, transcriptPath ?? null, nodeId).catch(() => false);   // #2233 사슬
  return ok;
}

// 목록 보강용 일괄 조회 — box_id → {node_id, conv_uuid}. 박스 세션의 대화 uuid 는 sessionListRowsFor 가 준다(이것은 노드 세션판).
export async function nodeSessionMapFor(ids: string[]): Promise<Map<string, { node_id: string; conv_uuid: string }>> {
  const out = new Map<string, { node_id: string; conv_uuid: string }>();
  if (!ids.length) return out;
  const r = await itemsPool.query(
    "SELECT box_id, node_id, conv_uuid FROM org_node_session_map WHERE box_id = ANY($1::text[])",
    [ids],
  );
  for (const row of r.rows) out.set(String(row.box_id), { node_id: String(row.node_id), conv_uuid: String(row.conv_uuid) });
  return out;
}

// ── #2233 — 한 박스가 **살면서 돌린 대화 전부**(org_session_conv). 위 두 표는 last-write-wins 라 갈아탄 옛 대화가 증발한다. ──
//  왜 필요한가: /clear·resume·포크·압축 롤오버로 대화 uuid 가 바뀌면 그 전에 사람이 던진 질문이 세션 화면에서 사라졌다
//  (실측 2026-08-27 box-jang-ebdb3a82: 파일 5개·질문 43개인데 타임라인엔 1개). 보고를 덮지 않고 **쌓아** 그 사슬을 남긴다.
//  owner 가드는 setClaudeSessionId 와 같은 이유(남의 box_id 를 가로채 남의 대화를 매다는 오염 차단).
//  best-effort — 실패해도 호출부는 종전대로 간다(사슬이 한 칸 짧아질 뿐, 지금 대화는 늘 보인다).
//  ⚠ ON CONFLICT 에 **대상을 적지 않는다** — PK 는 테넌트화(db/tenant-column.ts)가 (tenant_id, …) 로 다시 쓰므로
//   배포 시점에 따라 모양이 다르다. 대상 없는 DO NOTHING 은 어느 모양에서도 서고, 소유자 가드는 뒤이은 UPDATE 가 쥔다.
//  훅은 툴을 쓸 때마다 보고하므로(60초 스로틀) 프로세스 안에서 같은 쌍은 잠깐 기억해 두고 건너뛴다 — 사슬을 만드는 데
//   필요한 것은 '그 쌍이 있었다'는 사실 하나이고, last_seen 의 분 단위 신선도는 아무도 안 본다.
const convMemo = new Map<string, number>();
const CONV_MEMO_MS = 10 * 60_000;
export async function recordSessionConv(
  boxId: string, convUuid: string, owner: string, transcriptPath?: string | null, nodeId?: string | null,
): Promise<boolean> {
  if (!boxId || !convUuid || !owner) return false;
  const memoKey = `${boxId}|${convUuid}|${owner}`;
  const seen = convMemo.get(memoKey);
  if (seen && Date.now() - seen < CONV_MEMO_MS) return true;
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_session_conv(box_id, conv_uuid, transcript_path, owner, node_id)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [boxId, convUuid, transcriptPath ?? null, owner, nodeId ?? null],
  );
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_conv SET last_seen=now(),
       transcript_path=COALESCE($3, transcript_path), node_id=COALESCE($5, node_id)
     WHERE box_id=$1 AND conv_uuid=$2 AND owner=$4`,
    [boxId, convUuid, transcriptPath ?? null, owner, nodeId ?? null],
  );
  const ok = (r.rowCount ?? 0) > 0;
  if (ok) { convMemo.set(memoKey, Date.now()); if (convMemo.size > 4000) convMemo.clear(); }
  return ok;
}

/**
 * #6254 — 같은 대화가 **새 id 로 옮겨 이어졌다**(org_session_conv.continues — 스키마 org/schema/session-conv.ts).
 *  Claude Code 는 사람이 보던 대화를 백그라운드 작업으로 옮길 때 새 대화 id 를 연다. 박스는 새 id 로 갈아타고(last-write-wins) 옛 id 의
 *  기록은 그대로 남는데, 두 기록은 **한 대화**다 — 사이드바가 따로 세우면 같은 세션이 두 줄이다(상민님 2026-12-15 신고).
 *  그래서 (박스, 새 대화) 행에 «무엇을 이어 갔나» 를 적는다. 훅이 두 파일의 증거가 맞물릴 때만 싣는다(kit/hooks/nested-run.mjs).
 *  ⚠ 그 옛 대화가 **같은 주인의 대화**일 때만 적는다 — 이 주인이 돌린 박스의 대화(org_session_conv)이거나 이 주인의 대화 기록(session).
 *   훅의 말만 믿고 남의 대화를 잇지 않는다. (박스, 새 대화) 행은 이 보고가 방금 쌓았다(setClaudeSessionId · setNodeSessionMap).
 *  반환 true = 적었다(이미 같은 값이면 false — 할 일이 없었다).
 */
export async function recordConvContinuation(boxId: string, convUuid: string, prevUuid: string, owner: string): Promise<boolean> {
  if (!boxId || !convUuid || !prevUuid || !owner || convUuid === prevUuid) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_conv c SET continues = $3
      WHERE c.box_id = $1 AND c.conv_uuid = $2 AND c.owner = $4 AND c.continues IS DISTINCT FROM $3
        AND (EXISTS (SELECT 1 FROM org_session_conv p WHERE p.conv_uuid = $3 AND p.owner = $4)
             OR EXISTS (SELECT 1 FROM session s WHERE s.session_id = $3 AND s.owner = $4))`,
    [boxId, convUuid, prevUuid, owner],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * (#5999) 여러 박스가 돌린 대화 uuid 전부(org_session_conv — 중앙 · 노드 모두 보고 때 쌓인다). 연결 도우미의 기록 줄을 알아보는 데 쓴다 —
 *  박스가 정리돼도 대화 기록은 남아 사이드바에 «기록» 줄로 선다(session-log-routes 의 /api/ui/v6/sessions).
 */
export async function convUuidsForBoxes(boxIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = boxIds.filter((x) => typeof x === "string" && !!x);
  if (!ids.length) return out;
  const r = await itemsPool.query("SELECT conv_uuid FROM org_session_conv WHERE box_id = ANY($1::text[]) LIMIT 1000", [ids]);
  for (const row of r.rows) if (row.conv_uuid) out.add(String(row.conv_uuid));
  return out;
}

/** carried = 이 대화의 내용을 뒤 대화의 파일이 통째로 담고 있다(#6520 AI 전환) — 이어 붙이면 같은 말이 두 번 보인다. */
export interface SessionConv { conv_uuid: string; transcript_path: string | null; first_seen: string; carried: boolean }
/** 이 박스가 돌린 대화들 — 오래된 순. 지금 붙어 있는 대화도 포함된다(보고 때 함께 쌓이므로). */
export async function sessionConvsFor(boxId: string): Promise<SessionConv[]> {
  if (!boxId) return [];
  const r = await itemsPool.query(
    `SELECT c.conv_uuid, c.transcript_path, c.first_seen,
            EXISTS (SELECT 1 FROM org_session_conv n WHERE n.box_id = c.box_id AND n.continues = c.conv_uuid AND n.whole) AS carried
       FROM org_session_conv c WHERE c.box_id=$1 ORDER BY c.first_seen ASC LIMIT 64`,
    [boxId],
  );
  return r.rows.map((row) => ({
    conv_uuid: String(row.conv_uuid),
    transcript_path: (row.transcript_path as string | null) ?? null,
    first_seen: row.first_seen ? new Date(row.first_seen).toISOString() : "",
    carried: row.carried === true,
  }));
}

/** #6520 — 이 대화가 AI 전환으로 이어 온 앞선 원본 기록들(오래된 순). 박스가 아니라 대화로 거슬러 간다 — 노드 세션은 되살릴 때 박스 id 가 바뀐다. */
export async function switchedFromFiles(convId: string, owner: string): Promise<string[]> {
  const r = await itemsPool.query(
    `WITH RECURSIVE up(conv, n) AS (
       SELECT continues, 1 FROM org_session_conv WHERE conv_uuid=$1 AND owner=$2 AND continues IS NOT NULL AND whole IS NOT NULL
       UNION SELECT c.continues, up.n + 1 FROM up JOIN org_session_conv c ON c.conv_uuid = up.conv AND c.owner=$2
        WHERE c.continues IS NOT NULL AND c.whole IS NOT NULL AND up.n < 8)
     SELECT c.transcript_path AS file, max(up.n) AS n FROM up JOIN org_session_conv c ON c.conv_uuid = up.conv AND c.owner=$2
      WHERE c.transcript_path IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
    [convId, owner],
  );
  return r.rows.map((x) => String(x.file));
}

/**
 * #6520 — 세션이 **무엇으로 도는가**를 바꾼다: AI · 그 설정 · 이어 열 대화. 다음 복원이 이 값으로 띄운다.
 *  옛 대화는 사슬에 남기고, 새 대화가 그것을 이었다고 적는다. 말을 하나도 안 빼고 담았을 때만 whole — 그때만 화면이 옛 대화를 따로 안 잇는다.
 *  부르기 전에 옛 AI 를 멈춰 둔다 — 살아 있으면 제 대화 id 를 다시 보고해 덮는다.
 *  ⚠ 한 트랜잭션이다 — 행만 새 AI 로 바뀌고 나머지가 실패하면, 부르는 쪽이 치운 기록을 가리킨 채 빈 대화로 열린다.
 *  false = 그 사이 행이 사라졌거나 다른 세션으로 이어졌다. false 와 던짐 모두 아무것도 안 바뀐 것이다.
 */
export async function switchSessionAi(id: string, owner: string, to: {
  harness: string; flags: Record<string, string>; convId: string; transcriptPath: string; nodeId: string | null; whole: boolean;
  prev: { convId: string; transcriptPath: string | null };
  confirmCopy?: (db: Db) => Promise<void>;
}): Promise<boolean> {
  if (onNode()) return false;
  const ok = await withTx(async (db) => {
    await to.confirmCopy?.(db);
    const r = await dataStores.agents(db).query(
      `UPDATE org_session_state SET harness=$3, flags=$4::jsonb, claude_session_id=$5, transcript_path=$6, updated_at=now()
        WHERE id=$1 AND owner=$2 AND superseded_by IS NULL`,
      [id, owner, to.harness, JSON.stringify(to.flags), to.convId, to.transcriptPath],
    );
    if (!(r.rowCount ?? 0)) return false;
    await dataStores.agents(db).query(
      `INSERT INTO org_session_conv(box_id, conv_uuid, transcript_path, owner, node_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [id, to.prev.convId, to.prev.transcriptPath, owner, to.nodeId],
    );
    await dataStores.agents(db).query(
      `INSERT INTO org_session_conv(box_id, conv_uuid, transcript_path, owner, node_id, continues, whole, first_seen) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp())`,
      [id, to.convId, to.transcriptPath, owner, to.nodeId, to.prev.convId, to.whole],
    );
    if (to.nodeId) await dataStores.runtime(db).query(NODE_MAP_UPSERT, [id, to.nodeId, to.convId, owner, to.transcriptPath]);
    return true;
  });
  if (ok) invalidateDisplayRead();
  return ok;
}

/**
 * 이 실행 폴더를 **다른 박스도** 쓰고 있나(#2233).
 *
 * 폴더 안의 대화 파일 전부를 이 세션의 것으로 볼 수 있는지를 가르는 유일한 기준이다. 박스 세션의 폴더
 *  (`~/box/<나>/sessions/<box-id>`)는 박스마다 따로라 늘 단독이고, 프로젝트 폴더는 한 프로젝트에 세션을
 *  여러 개 띄우면 공유된다(실측: project/1719 에 박스 11개). 공유 폴더에서 폴더째 합치면 **남의 질문이
 *  내 타임라인에 뜬다** — 없는 것보다 나쁘다. 그래서 공유면 기록된 사슬만 쓴다.
 * 조회 실패는 '공유'로 본다 — 모를 때는 섞지 않는 쪽이 안전하다.
 */
export async function dirSharedWithOtherSession(id: string, dir: string): Promise<boolean> {
  if (!id || !dir) return true;
  try {
    const r = await itemsPool.query("SELECT 1 FROM org_session_state WHERE dir=$1 AND id<>$2 LIMIT 1", [dir, id]);
    return (r.rowCount ?? 0) > 0;
  } catch { return true; }
}

/** 이 대화들을 **다른 박스가** 자기 것으로 갖고 있나 — 그런 대화는 어떤 경우에도 이 세션에 섞지 않는다. */
export async function convsTakenByOtherSession(id: string, convUuids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!id || !convUuids.length) return out;
  try {
    const r = await itemsPool.query(
      `SELECT conv_uuid FROM org_session_conv WHERE box_id<>$1 AND conv_uuid = ANY($2::text[])
       UNION SELECT claude_session_id AS conv_uuid FROM org_session_state WHERE id<>$1 AND claude_session_id = ANY($2::text[])
       UNION SELECT conv_uuid FROM org_node_session_map WHERE box_id<>$1 AND conv_uuid = ANY($2::text[])`,
      [id, convUuids],
    );
    for (const row of r.rows) if (row.conv_uuid) out.add(String(row.conv_uuid));
  } catch { /* 못 물어봤으면 아무것도 배제하지 않는다 — 폴더 단독 판정이 이미 앞을 막았다 */ }
  return out;
}

// ── #2197 — 사람이 **마지막으로 시킨 말**(org_session_state.last_prompt). work-flag 훅이 UserPromptSubmit 순간 보고한다. ──
//  사이드바 세션 행 둘째 줄의 정본. owner-gate 는 setClaudeSessionId 와 같은 이유(남의 세션 오염 차단). last-write-wins.
//  박스·노드 세션 모두 같은 행(#1791) — 노드로 릴레이하지 않는다(소비자가 중앙 목록뿐이라 중앙이 정본).
export async function setLastPrompt(id: string, prompt: string, owner: string): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    "UPDATE org_session_state SET last_prompt=$2, last_prompt_at=now(), updated_at=now() WHERE id=$1 AND owner=$3",
    [id, prompt, owner],
  );
  invalidateDisplayRead();
  return (r.rowCount ?? 0) > 0;
}

// #1059 — 사용자 **정상 종료** 표시(claude SessionEnd 훅 보고). setClaudeSessionId 와 **동형**: owner-gated(호출자가 그
//  box 소유자일 때만) + 레코드 존재 시에만 UPDATE(INSERT 안 함). 재부팅·강제kill·reaper 는 훅이 못 떠서 안 찍히고(중단됨),
//  이건 사용자가 명시적으로 나간 것만 찍힌다(→ 복원목록에서 '종료됨'으로 구분). 반환 rowCount>0 = 찍힘. best-effort(실패 무해).
export async function markSessionExited(id: string, owner: string, reason: string, db: Db = itemsPool): Promise<boolean> {
  const r = await dataStores.agents(db).query(
    "UPDATE org_session_state SET exited_at=now(), exit_reason=$3, updated_at=now() WHERE id=$1 AND owner=$2",
    [id, owner, reason || null],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * #1251 — **earlyoom(OS 보호장치)이 이 세션을 죽였다**고 기록한다. 사유만 남기고 `exited_at` 은 건드리지 않는다.
 *
 * ⚠ `exited_at` 을 세우면 안 된다 — 그건 **사용자 정상 종료** 전용 표시라, 세우는 순간 화면이 '종료됨(내가 끝냄)'이
 *  된다. OOM 은 사용자가 끝낸 게 아니라 **당한** 것이고, 사용자가 알아야 할 사실도 정반대다.
 * ⚠ `exited_at IS NULL` 조건으로 **사용자 종료 표시를 절대 덮지 않는다** — 사용자가 /exit 한 뒤 그 pid 가
 *  재사용됐을 수 있고, 그때는 사용자 종료가 더 확실한 사실이다(관측 추정이 확정 사실을 이기면 안 된다).
 * owner 게이트가 없는 이유: 사용자 요청이 아니라 **게이트웨이 자신의 관측**이다(box-watch 가 저널에서 읽는다).
 * 반환 false = 레코드 없음 또는 이미 사용자 종료로 찍힘(둘 다 정상 — 라벨을 안 붙일 뿐).
 */
export async function markSessionOomKilled(id: string): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    "UPDATE org_session_state SET exit_reason='oom', updated_at=now() WHERE id=$1 AND exited_at IS NULL",
    [id],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * #4783 — 이 판이 **왜 끝났나** 를 적는다(session-end.ts 머리말). 끝내는 자리가 **끄기 전에** 부른다.
 *
 *  ★ **그 판의 첫 사실이 이긴다** — why 가 이미 있으면 안 쓴다. 끄는 쪽(reclaim·stop)이 적고 tmux 를 죽이면 하네스가 신호를 받고
 *   끝나며 런처가 종료코드를 다시 보고한다(harness_*). 그 뒤늦은 보고가 앞의 사실을 덮으면 «시스템이 끈 세션» 이 «사람이 끝낸 세션»
 *   으로 둔갑한다. 판의 경계는 판 시작 upsert 가 긋는다(그 자리에서 why 가 지워진다).
 *  ★ 예외 하나 — **임시 사유**(prov: 기동 실패 뒤 셸이 남은 판)는 그 뒤의 사실이 덮는다: 사람의 멈춤(stop)은 언제나,
 *   그 밖은 **기록 뒤에 작업이 있었을 때만**(last_busy > at — 사람이 셸에서 하네스를 다시 띄워 일했다). 아무도 안 띄우고 꺼지면
 *   기동 실패가 그 판의 끝으로 남는다.
 *  · 옛 판(end_note 없음 — 이 규칙 전에 태어났거나 보고 런처 밖)에도 적는다 — 사유를 아는 자리가 적는 것은 지어내는 게 아니다.
 *  · `guard.owner` — 런처 보고처럼 **그 세션 자격으로 온 요청**은 주인 행만 고친다(markSessionExited 와 같은 게이트).
 *  · `guard.t0` — 런처가 하네스를 띄운 시각. 그 판보다 먼저 뜬 하네스의 보고(같은 id 복원 직후 옛 컨테이너가 걷히며 보낸 것)는
 *    지금 판의 사실이 아니다 — 장부의 판 시작(created)보다 앞서면 버린다(시계 여유 END_REPORT_CLOCK_SLACK_SEC).
 *  · `guard.created` — **확인한 그 판**에만 적는다(사라짐 확인처럼 목록을 읽고 한참 뒤에 적는 자리). 그 사이 같은 id 로 되살아났으면
 *    (판 시작이 바뀌었으면) 아무것도 안 바꾼다 — 안 그러면 옛 판의 확답이 살아 있는 새 판에 «고장» 으로 적힌다(격리 리뷰).
 *  반환 = 적었나(false: 행 없음 · 이미 적힘 · 남의 행 · 옛 판의 보고 · 다른 판). best-effort — 호출부는 실패해도 끄기를 계속한다.
 */
export async function markSessionEnded(id: string, e: SessionEndInput, guard: { owner?: string; t0?: number; created?: number } = {}, nowSec = Math.floor(Date.now() / 1000), db: Db = itemsPool): Promise<boolean> {
  if (onNode()) return false;   // 노드엔 DB 가 없다(노드 세션의 행은 게이트웨이가 고친다)
  const vals: unknown[] = [id, JSON.stringify(buildEndNote(e, nowSec)), e.why === "stop"];
  let where = `id=$1 AND (end_note IS NULL OR end_note->>'why' IS NULL
    OR (end_note->>'prov' = 'true' AND ($3::boolean OR COALESCE(last_busy, 0) > COALESCE((end_note->>'at')::bigint, 0))))`;
  if (guard.owner !== undefined) { vals.push(guard.owner); where += ` AND owner=$${vals.length}`; }
  if (guard.t0 !== undefined) { vals.push(Math.floor(guard.t0) + END_REPORT_CLOCK_SLACK_SEC); where += ` AND COALESCE(created, 0) <= $${vals.length}`; }
  if (guard.created !== undefined) { vals.push(Math.floor(guard.created)); where += ` AND COALESCE(created, 0) = $${vals.length}`; }
  // 런처 보고 뒤에 오는 정상 종료 훅도 같은 실행인지 확인할 수 있게 번호를 남긴다.
  const r = await dataStores.agents(db).query(`UPDATE org_session_state
      SET end_note=$2::jsonb || jsonb_strip_nulls(jsonb_build_object(
        'reportId',end_note->'reportId','reportShared',end_note->'reportShared')), updated_at=now()
      WHERE ${where}`, vals);
  return (r.rowCount ?? 0) > 0;
}

/**
 * #4783 — 끄기 전에 적은 사유를 **되돌린다**(끄기가 실패했다 — 세션이 살아 있다). 그 사유가 아직 내가 적은 그대로일 때만(같은 시각·같은 사유)
 *  판 표식만 남긴다. 안 되돌리면 살아 있는 판에 사유가 남아, 그 판의 진짜 끝이 «첫 사실» 에 막힌다(격리 리뷰).
 */
export async function revertSessionEnded(id: string, why: string, atSec: number): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET end_note = jsonb_strip_nulls(jsonb_build_object(
        'v', 1, 'reportId',end_note->'reportId','reportShared',end_note->'reportShared')), updated_at=now()
      WHERE id=$1 AND end_note->>'why' = $2 AND end_note->>'at' = $3`,
    [id, why, String(Math.floor(atSec))],
  );
  return (r.rowCount ?? 0) > 0;
}

// 되돌리기 전용으로 내부 보고 번호도 함께 보관한다. 화면과 외부에 주는 endNoteOf 값은 바꾸지 않는다.
type SavedEnd = SessionEndNote | { reportId: string; reportShared?: boolean };
export async function sessionEndForRestore(id: string): Promise<SavedEnd | null | undefined> {
  if (onNode()) return undefined;
  const row = (await itemsPool.query("SELECT end_note FROM org_session_state WHERE id=$1", [id])).rows[0];
  if (!row) return undefined;
  const note = endNoteOf(row.end_note), reportId = row.end_note?.reportId;
  if (typeof reportId !== "string" || !/^[0-9a-f]{32}$/.test(reportId)) return note;
  return { ...note, reportId, ...(row.end_note.reportShared === true ? { reportShared: true } : {}) };
}

/**
 * #4783 — 같은 id 되살리기가 **실패했을 때** 지난 판의 끝난 사유를 되돌린다(createSession dropOwnRow). 되살리기는 판 시작 upsert 로
 *  사유를 지우고 시작하는데, 컨테이너 확보가 실패하면 새 판은 없다 — 지운 채 두면 «사람이 끝낸 세션» 이 사유 없는 행이 되어 오류로 뒤집힌다.
 *  새 판이 그 사이 무언가를 적었으면(why 있음) 건드리지 않는다.
 */
export async function restoreSessionEndNote(id: string, prev: SavedEnd | null): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET end_note=$2::jsonb, updated_at=now() WHERE id=$1 AND (end_note IS NULL OR end_note->>'why' IS NULL)`,
    [id, prev ? JSON.stringify(prev) : null],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * #4783 — 꺼진 세션의 **안 본 결과를 봤다**(end_note.seen false → true). 화면이 그 꺼진 세션을 열어 보고 있을 때 부른다
 *  (/seen — 살아 있는 세션의 @box_last_seen 도장과 같은 자리). 안 본 결과가 남지 않은 행은 안 건드린다(멱등).
 */
export async function markSessionEndSeen(id: string): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET end_note = end_note || '{"seen":true}'::jsonb, updated_at=now()
      WHERE id=$1 AND end_note->>'why' IS NOT NULL AND end_note->>'seen' = 'false'`,
    [id],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * #4783 후속 — 종료 규칙 sweep 이 관측한 세션의 **마지막 실행 상태**를 적는다(덮어쓴다). 행이 없으면 아무 일도 없다.
 *  sweep 은 run 이 바뀌었을 때만 부른다(매 틱 전수 UPDATE 를 피한다). best-effort — 반환은 «적었나».
 */
export async function markSessionLastRunState(id: string, s: SessionLastRunState): Promise<boolean> {
  if (onNode()) return false;
  const r = await dataStores.agents(itemsPool).query(
    "UPDATE org_session_state SET last_run_state=$2::jsonb, updated_at=now() WHERE id=$1",
    [id, JSON.stringify({ at: Math.floor(s.at), run: s.run })],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * #4694 — **같은 id 로 다시 띄운 세션**의 «끝났다» 표식을 지운다(createSession reuseId 가 행을 다시 쓴 직후 부른다).
 *
 *  upsertSessionState 는 이 칸들을 일부러 안 건드린다(생성 시점엔 미상 — 훅이 사후에 채운다). 새 id 로 복원하던 때는
 *  새 행이라 늘 비어 있었지만, 같은 id 면 지난 판의 표식이 그대로 남는다:
 *   · `exited_at` — 브로커 장부가 이 세션을 «원한다» 가 아니라 «사람이 끝냈다(exited)» 로 읽는다(lvly-cloud sessionledger
 *     parseLedger) — 새로 뜬 컨테이너의 안이 아직 비어 있는 창(tmux 전)에 걷힐 수 있다. 목록도 «시작 중» 대신 «종료됨».
 *   · `exit_reason` — 'oom' 이면 화면이 «메모리 부족으로 죽은 세션» 으로 그린다.
 *   · `discovered` — 노드 스냅샷에서 발견한 행 표식(#2022). 게이트웨이가 좌표를 정해 다시 띄웠으니 더는 «좌표 미상» 이 아니다.
 *  `superseded_by` 는 건드리지 않는다 — 이어진 행은 복원 라우트가 먼저 그 이음으로 안내하고 여기까지 오지 않는다.
 *  반환 = 고친 행이 있었나(없으면 행이 없는 것 — 호출자는 그대로 진행한다).
 */
export async function reviveSessionState(id: string, owner: string): Promise<boolean> {
  if (onNode()) return false;   // 노드엔 DB 가 없다(같은 id 복원은 게이트웨이 박스 갈래뿐이다)
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET exited_at=NULL, exit_reason=NULL, discovered=false, updated_at=now()
      WHERE id=$1 AND owner=$2 AND superseded_by IS NULL`,
    [id, owner],
  );
  invalidateDisplayRead();
  return (r.rowCount ?? 0) > 0;
}

/** 대화 uuid → 그 대화를 돌린(돌리는) 박스의 desired-state. 훅이 보고한 매핑을 거꾸로 탄다(session-autoname #1808).
 *  같은 uuid 가 여러 박스에 붙어 있으면(복원으로 승계) **가장 최근에 본 것**이 정본이다. 없으면 undefined. */
export async function sessionStateByClaudeUuid(uuid: string): Promise<SessionState | undefined> {
  const u = String(uuid || "").trim();
  if (!u) return undefined;
  const r = await itemsPool.query(
    "SELECT * FROM org_session_state WHERE claude_session_id=$1 ORDER BY COALESCE(last_busy, created, 0) DESC LIMIT 1", [u]);
  return r.rows[0] ? rowToState(r.rows[0]) : undefined;
}

export async function getSessionState(id: string): Promise<SessionState | undefined> {
  const r = await itemsPool.query("SELECT * FROM org_session_state WHERE id=$1", [id]);
  return r.rows[0] ? rowToState(r.rows[0]) : undefined;
}

// 입력을 받거나 담당을 바꿀 때 한쪽이 먼저 시작했으면 같은 대화의 다른 쪽에서 결과를 재확인한다.
const promptWorkspace = () => boundTenantId() ?? SINGLE_TENANT_ID; // 실행 설정(session-asset-access.ts)과 같은 기준
const promptKey = (session: string) => JSON.stringify(["prompt", promptWorkspace(), session]);

export const reopenForAgent = () => new HttpError(409,
  "담당이 바뀌었습니다. 이 대화를 보관한 뒤 지난 세션에서 이어서 열고 다시 요청해 주세요.");

/** 노드 직접 전송은 큐에 흔적이 남지 않는다. 접수 중이면 끝나길 기다렸다가 담당을 바꾸지 않는다. */
export async function tryLockPromptChange(db: Db, session: string): Promise<boolean> {
  const { rows } = await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired", [promptKey(session)]);
  return rows[0]?.acquired === true;
}

/** 앞선 변경이 확정된 뒤 새 스냅샷으로 대기를 검사한다. 큐에 기록하거나 노드가 받을 때까지 잠금을 유지한다. */
export function acceptPrompt<T>(session: string, accept: (db: Db) => Promise<T>): Promise<T> {
  return withTx(async db => {
    const { rows } = await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0)),
      to_regclass('org_session_assets') IS NOT NULL AS supported`, [promptKey(session)]);
    if (rows[0]?.supported) {
      const pending = await db.query(`SELECT 1 FROM org_session_assets WHERE tenant_id=$1 AND session_id=$2
        AND applied->'agentHandoff' IS NOT NULL`, [promptWorkspace(), session]);
      if (pending.rowCount) throw reopenForAgent();
    }
    return accept(db);
  });
}

/** Explicit owner repair after checking creation evidence. Does not touch the process or its files. */
export async function markSessionAuxiliary(id: string, owner: string, origin: SessionCreationOrigin): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET kind='auxiliary', creation_origin=$3::jsonb, updated_at=now()
     WHERE id=$1 AND owner=$2 AND (kind IS NULL OR kind='human') AND harness='shell'
       AND app_id IS NULL AND creation_origin IS NULL AND superseded_by IS NULL`,
    [id, owner, JSON.stringify(origin)],
  );
  invalidateDisplayRead();
  return (r.rowCount ?? 0) > 0;
}

/**
 * #2022 — 노드 스냅샷에서 **발견한** 세션의 행을 적는다. `discovered=true` 로 박고 **없을 때만** 넣는다.
 *
 *  왜 upsert 가 아니라 insert-only 인가: 이 경로는 3초마다 도는 상태 push 에서 불린다. upsert 면 create 릴레이가
 *  방금 쓴 **정확한 좌표(root_key·subpath)** 를 그 다음 push 가 좌표 없는 값으로 덮어쓴다 — 되살릴 수 있던 세션이
 *  되살릴 수 없게 된다. 있으면 그대로 두는 것이 이 함수의 계약이다(ON CONFLICT DO NOTHING).
 */
export async function insertDiscoveredSessionState(s: SessionStateInput): Promise<boolean> {
  if (onNode()) return false;   // 노드엔 DB 가 없다(upsertSessionState 와 같은 규약)
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_session_state(id, owner, label, harness, dir, root_key, subpath, flags, auto_approve, invites,
       project_id, project_src, read_only, incognito, write_vis, restrict_read, created, last_busy, node_id, app_id,
       discovered, last_seen, updated_at)
     VALUES($1,$2,$3,COALESCE($4,'claude'),$5,$6,$7,COALESCE($8,'{}')::jsonb,COALESCE($9,false),COALESCE($10,'[]')::jsonb,
       $11,$12,COALESCE($13,false),COALESCE($14,false),$15,COALESCE($16,false),$17,$18,$19,$20,
       true, now(), now())
     ON CONFLICT (tenant_id, id) DO NOTHING`,
    [s.id, s.owner, s.label, s.harness, s.dir, s.root_key, s.subpath, JSON.stringify(s.flags ?? {}), s.auto_approve,
     JSON.stringify(s.invites ?? []), s.project_id, s.project_src, s.read_only, s.incognito, s.write_vis ?? null,
     s.restrict_read, s.created, s.last_busy, s.node_id ?? null, s.app_id ?? null]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * #2592 — **셀프 노드가 남긴 거짓 좌표를 치운다.** 멱등(몇 번 돌아도 결과가 같다).
 *
 * `node_id` 는 «이 세션을 그 컴퓨터로 릴레이하라»는 좌표다. 그런데 셀프 노드(게이트웨이가 도는 그 박스)의
 *  좌표가 붙은 행은 전부 **중앙 세션**이다 — 노드가 자기 tmux(=게이트웨이 tmux)를 훑어 올린 스냅샷이
 *  발견 기록으로 들어간 것이다(dev 실측 2026-09-03: 286행, 그중 72행이 «복원 불가 노드 세션»으로 사이드바에 잔류).
 *
 * 두 갈래로 나눈다 — 판정 기준은 **되살릴 수 있는가**다:
 *  ⓐ 좌표를 모르는 발견 행(`discovered AND root_key IS NULL`)이면서 지금 tmux 에도 없는 것 → **삭제**.
 *     이 행은 제품이 복원을 거절하고(terminal/routes.ts 409) 라이브도 아니므로, 남겨 둬야 사이드바에
 *     되살릴 수 없는 줄로만 남는다. 세션 기록(트랜스크립트 파일)은 이 행과 무관하게 디스크에 그대로 있다.
 *  ⓑ 그 밖(살아 있거나·좌표를 아는 행) → **좌표만 턴다**(`node_id=NULL`). 행은 중앙 세션의 desired-state 로
 *     그대로 쓸모가 있다(라벨·초대·마지막 프롬프트·대화 uuid). 지우면 그것들이 함께 사라진다.
 *
 * @param nodeId 셀프 노드로 판정된 노드 id
 * @param liveIds 지금 이 게이트웨이 tmux 에 **살아 있는** 세션 id — 못 봤으면 빈 집합이 아니라 호출하지 말 것
 *  (빈 집합을 주면 살아 있는 세션의 행까지 ⓐ 로 몰려 삭제된다).
 */
export async function clearSelfNodeSessionRows(
  nodeId: string, liveIds: ReadonlySet<string>,
): Promise<{ deleted: number; cleared: number }> {
  if (onNode()) return { deleted: 0, cleared: 0 };
  const live = [...liveIds];
  const del = await dataStores.agents(itemsPool).query(
    `DELETE FROM org_session_state
      WHERE node_id=$1 AND discovered=true AND root_key IS NULL AND NOT (id = ANY($2::text[]))`,
    [nodeId, live]);
  const upd = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET node_id=NULL, updated_at=now() WHERE node_id=$1`, [nodeId]);
  return { deleted: del.rowCount ?? 0, cleared: upd.rowCount ?? 0 };
}

/** 여러 세션의 desired-state 를 **한 번에**(#2022). 화면 하나가 세션 수십 개의 이름·소속을 물을 때
 *  건별 왕복(N+1)을 만들지 않기 위한 것 — 없는 id 는 결과 Map 에 그냥 빠진다. */
export async function getSessionStates(ids: string[]): Promise<Map<string, SessionState>> {
  const want = [...new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean))];
  const out = new Map<string, SessionState>();
  if (!want.length) return out;
  const r = await itemsPool.query("SELECT * FROM org_session_state WHERE id = ANY($1::text[])", [want]);
  for (const row of r.rows) { const st = rowToState(row); out.set(st.id, st); }
  return out;
}

// 한 소유자의 desired-state 전부(복원 목록의 원천 — 호출자가 tmux 라이브와 병합해 offline 만 남긴다).
//  ⚠ #2231 — **이어진 행(superseded_by)은 뺀다.** 이 목록의 뜻은 "지금 되살릴 수 있는 세션"이고, 이어진 행은
//   되살릴 대상이 아니라 **새 id 로 가는 이정표**다(옛 id 로 오는 조회만 getSessionState 로 그 값을 읽는다).
//   종전 DELETE 와 같은 가시성이라 목록·회수·정리 쪽 호출자는 동작이 그대로다.
export async function listSessionStatesForOwner(owner: string): Promise<SessionState[]> {
  const r = await itemsPool.query("SELECT * FROM org_session_state WHERE owner=$1 AND superseded_by IS NULL ORDER BY COALESCE(last_busy, created, 0) DESC", [owner]);
  return r.rows.map(rowToState);
}

//  정렬은 여기서 한다. SQL ORDER BY 로 되돌리지 마라 — 전 행(SELECT *)을 DB 가 정렬하면 work_mem 을 넘어 임시 파일을
//   쓴다. 행은 어차피 전부 받는다.
export async function listAllSessionStates(): Promise<SessionState[]> {
  const r = await itemsPool.query("SELECT * FROM org_session_state WHERE superseded_by IS NULL");
  return r.rows.map(rowToState).sort((a, b) => (b.last_busy ?? b.created ?? 0) - (a.last_busy ?? a.created ?? 0));
}

// #6412 백필은 id 존재 여부만 쓴다. 은퇴한 행의 처리 기준은 listAllSessionStates 와 같다.
export async function listCurrentSessionIds(): Promise<Array<{ id: string }>> {
  const r = await itemsPool.query<{ id: string }>("SELECT id FROM org_session_state WHERE superseded_by IS NULL");
  return r.rows;
}

// 회수기는 매번 새로 읽는다. 하네스 종료 규칙의 대상 판단까지 필요한 세 칸만 가져온다.
export async function listReapSessionStates() {
  const r = await itemsPool.query<Pick<SessionState, "id" | "kind" | "claude_session_id">>(
    "SELECT id, kind, claude_session_id FROM org_session_state WHERE superseded_by IS NULL"
  );
  return r.rows;
}

// ── 목록 화면이 되풀이해 읽는 행 (#6887) ──────────────────────────────────────
// 화면은 8초마다 이 표를 다시 묻는다. 이어지지 않은 행을 메모리에 두고 부를 때마다 바뀐 줄만 다시 받는다(db/changed-rows 머리말).
//  회수·종료용 쿼리는 매번 새로 읽는다. 사용자별 초대·프로젝트 공개 범위는 매 요청에서 판정한다 — 거른 목록을 공유하지 않는다.
export type DisplaySessionState = Pick<SessionState,
  "id" | "owner" | "label" | "harness" | "dir" | "root_key" | "flags" | "auto_approve" | "invites" | "project_id" |
  "app_id" | "created" | "last_busy" | "claude_session_id" | "exited_at" | "exit_reason" | "node_id" | "discovered" |
  "stop_note" | "end_note" | "last_run_state">;
/** 목록이 세션마다 덧붙이는 값까지 든 행. 여기 없는 칸(transcript_path · write_vis 등)이 필요하면 getSessionStates 로 읽는다. */
export type SessionListRow = DisplaySessionState & Pick<SessionState,
  "label_source" | "subpath" | "kind" | "creation_origin" | "read_only" | "incognito" | "superseded_by"> & {
  /** 마지막으로 시킨 말과 그때(epoch초, 모르면 0). */
  last_prompt: string | null; last_prompt_at: number;
};
const LIST_COLS = `id, owner, label, label_source, harness, dir, root_key, subpath, flags, auto_approve, invites, project_id, app_id,
            kind, creation_origin, read_only, incognito, created, last_busy, claude_session_id, exited_at, exit_reason, node_id, discovered,
            superseded_by, stop_note, end_note, last_run_state, last_prompt, FLOOR(EXTRACT(EPOCH FROM last_prompt_at))::bigint AS prompt_at`;
const listRow = (r: Record<string, any>): SessionListRow =>
  ({ ...rowToState(r), last_prompt: (r.last_prompt as string | null) || null, last_prompt_at: Number(r.prompt_at) || 0 });
const readCurrentRows = changedRowsCache<SessionListRow>({ table: "org_session_state", where: "superseded_by IS NULL", id: "id", cols: LIST_COLS, map: listRow });

const displayReads = new Map<string, { at: number; result: Promise<ReadonlyMap<string, SessionListRow>> }>();
const displayScope = () => JSON.stringify([boundTenantId(), currentTenant()?.id]);
function invalidateDisplayRead(): void { displayReads.delete(displayScope()); }

/** 이어지지 않은(현재) 세션 행 전부 — id → 행. 여러 요청이 함께 쓴다. 고치지 않는다. */
export function currentSessionRows(): Promise<ReadonlyMap<string, SessionListRow>> {
  const key = displayScope();
  const at = performance.now();
  const prev = displayReads.get(key);
  // 지연 중인 옛 요청에 새로고침이 계속 따라붙지 않게 같은 순간의 요청만 합친다.
  if (prev && at - prev.at < 100) return prev.result;
  const result = readCurrentRows(key).finally(() => {
    if (displayReads.get(key)?.result === result) displayReads.delete(key);
  });
  displayReads.set(key, { at, result });
  return result;
}

const displayOrder = new WeakMap<ReadonlyMap<string, SessionListRow>, readonly DisplaySessionState[]>();
/** 화면에 쓸 복원 후보 — 최근에 일한 것부터. 노드 정리 작업(action)은 뺀다. */
export async function listSessionStatesForDisplay(): Promise<readonly DisplaySessionState[]> {
  const rows = await currentSessionRows();
  let out = displayOrder.get(rows);
  if (!out) {
    out = [...rows.values()].filter((s) => s.harness !== "action")
      .sort((a, b) => (b.last_busy ?? b.created ?? 0) - (a.last_busy ?? a.created ?? 0));
    displayOrder.set(rows, out);
  }
  return out;
}

/**
 * 여러 세션의 목록용 행을 한 번에. 현재 행에 없는 id(이어진 옛 행)만 따로 묻는다. 행이 없거나 그 조회가 실패한 id 는 결과에 없다.
 *  current 는 방금 읽은 currentSessionRows() 의 답이다. 한 요청에서 여러 번 부를 때 넘기면 다시 읽지 않는다.
 */
export async function sessionListRowsFor(ids: readonly string[], current?: ReadonlyMap<string, SessionListRow>): Promise<Map<string, SessionListRow>> {
  const out = new Map<string, SessionListRow>();
  const want = [...new Set(ids.filter(Boolean))];
  if (!want.length) return out;
  const rows = current ?? await currentSessionRows();
  const rest: string[] = [];
  for (const id of want) { const s = rows.get(id); if (s) out.set(id, s); else rest.push(id); }
  if (!rest.length) return out;
  try {
    const r = await itemsPool.query(`SELECT ${LIST_COLS} FROM org_session_state WHERE id = ANY($1::text[])`, [rest]);
    for (const row of r.rows) out.set(String(row.id), listRow(row));
  } catch (e) { console.warn(`[session-state] 옛 세션 ${rest.length}건 조회 실패 — 찾은 행만 준다: ${(e as Error)?.message}`); }
  return out;
}

// #2544 — 세션 장부용 최소 열(브로커가 «원한다/은퇴했다» 를 가르는 데 필요한 것만). **superseded 행도 준다** —
//  listAllSessionStates 는 이어진 행을 빼는데(되살릴 목록이므로), 장부의 소비자는 그 행을 «은퇴했다» 로 읽어야 한다
//  (빼면 «행 없음» 이 되어 오늘의 합의 경로로 떨어질 뿐이지만, 은퇴를 은퇴라 말할 수 있어야 좀비 사본을 회수한다).
//  ★ `exited_at` 도 준다 (#3822). 이 행은 **사람이 /exit(·logout)로 끝낸 세션**이고, 그 표시는 하네스의 SessionEnd 훅이
//   `prompt_input_exit`·`logout` 두 사유에만 찍는다(work-flag.mjs — `clear` 는 안 찍는다). 즉 «이 세션은 끝났다» 의 확정
//   사실이다. 종전엔 이 열이 장부에 없어서 브로커가 그런 행을 **`wanted`(원한다)** 로 읽었고, 그러면 회수 ②가 영구 보류한다
//   (orphanPlan: wanted → keep). 그 컨테이너를 걷을 수 있는 것은 회수 ①(exec 유휴 10분)뿐인데 그 하나가 막히면
//   **아무도 안 걷는다** — 실측 2026-09-09 /ops/resources: `/exit` 한 세션 5개가 41분~4시간째 러닝(각 45~61MB)이었고
//   세션 예약(1,024MB)을 그대로 물어 노드 축소를 막고 있었다.
//  ⚠ 복원 좌표는 그대로다 — 이 열은 **행을 지우지 않는다.** 컨테이너만 걷고 desired-state 는 남아 '종료됨(대화 이어보기)'
//   그대로다(회수의 뜻은 파괴가 아니라 «메모리만 되찾기» — session-reaper.ts 머리말).
export interface SessionLedgerRow { id: string; superseded_by: string | null; node_id: string | null; exited_at: string | null }
export async function listSessionLedgerRows(): Promise<SessionLedgerRow[]> {
  if (onNode()) return [];
  const r = await itemsPool.query("SELECT id, superseded_by, node_id, exited_at FROM org_session_state");
  return r.rows.map((x: Record<string, unknown>) => ({
    id: String(x.id), superseded_by: (x.superseded_by as string | null) ?? null, node_id: (x.node_id as string | null) ?? null,
    exited_at: x.exited_at ? new Date(x.exited_at as string).toISOString() : null,
  }));
}

/**
 * #5522 · #5598 — 세션에 초대받은 사람을, 그 세션이 붙은 프로젝트가 **비공개(초안 · 초대제)** 면 그 프로젝트의 팀원으로 넣는다.
 *
 *  왜: 비공개 프로젝트는 만든 사람과 팀원만 본다(v6/visibility.ts). 세션 판정(sessionVisible)은 «숨은 프로젝트의 세션은
 *   초대받은 사람에게도 닫는다» 라, 팀원으로 안 넣으면 초대한 사람이 그 세션에 들어오지 못한다. 초대제(#5598)가 기본값이 되면서
 *   거의 모든 프로젝트 세션이 이 길을 탄다 — 그래서 화면도 세션 초대 자리에서 «프로젝트도 함께 보게 된다» 고 미리 말한다
 *   (web/lib/proj-access.ts sessionInviteProjectNote).
 *  어디서: 초대와 소속이 이 표(org_session_state)에 적히는 두 자리 — upsertSessionState(생성 · 복원) · updateSessionStateMeta
 *   (초대 변경 · 프로젝트 붙이기). 입구(터미널 · 노드 릴레이 · 세션 붙이기)마다 따로 두지 않는다.
 *  ⚠ 넣기만 한다. 초대를 거둬도 팀원에서는 빼지 않는다 — 그 사람이 다른 길(프로젝트 초대)로 들어온 것인지 가를 근거가
 *   없다. 프로젝트에서 빼려면 프로젝트의 [공유]에서 뺀다.
 *  ⚠ best-effort — 실패해도 세션 기록은 이미 끝났다. 공개 프로젝트에는 아무 일도 없다(JOIN 이 못 잡는다 — 이미 다 본다).
 *  «비공개» 조건은 v6/visibility.ts privateProjectSql 과 같은 말이다(이 모듈은 v6 를 정적으로 끌지 않아 글자로 옮겨 적는다 —
 *   한쪽을 고치면 다른 쪽도 고친다. project-invite-only.pg-test 가 두 조건을 다 잰다).
 */
async function syncPrivateInviteMembers(sessionId: string): Promise<void> {
  //  «비공개» 조건을 인자로 받는다 — 아래 롤 창 폴백이 초안만 보는 조건으로 한 번 더 돌린다.
  const run = (privateCond: string) => dataStores.projects(itemsPool).query(
    `INSERT INTO project_member(project_id, member_id, role, sort, added_at)
     SELECT p.id, inv.member_id, 'member', 100 + inv.ord::int, now()
       FROM org_session_state s
       JOIN project p ON p.id = s.project_id AND p.level = 'project' AND ${privateCond}
       CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(s.invites) = 'array' THEN s.invites ELSE '[]'::jsonb END) WITH ORDINALITY AS inv(member_id, ord)
      WHERE s.id = $1 AND inv.member_id <> '' AND inv.member_id IS DISTINCT FROM p.created_by
     ON CONFLICT (project_id, member_id) DO NOTHING`, [sessionId]);
  try {
    let r;
    try {
      r = await run("(p.draft OR p.invite_only)");
    } catch (e) {
      //  롤 창(#5598) — 매니지드 롤은 새 코드를 띄운 뒤에야 공용 DB 에 project.invite_only 칸을 만든다. 그 몇 분 동안은 칸이 없다
      //   (42703). 칸이 없으면 초대제 프로젝트도 없으니 초안만 보고 다시 돌린다 — 안 그러면 그 사이 초안 세션에 초대한 사람이
      //   못 들어온다. v6/project-invite-column.ts 의 가드를 쓰지 않는 까닭: 이 모듈은 노드 에이전트 번들에 실리고, 동적 import 도
      //   번들에 그대로 들어가 v6 를 끌고 온다(scripts/build-node-agent.mjs 가드).
      if ((e as { code?: string })?.code !== "42703") throw e;
      r = await run("p.draft");
    }
    //  팀원이 늘었으면 그 사람의 «숨은 프로젝트» 캐시(15초)를 버린다 — 안 버리면 초대 직후 잠깐 «없는 세션» 으로 보인다.
    //  동적 import: 이 모듈은 v6 를 정적으로 끌지 않는다(세션 상태는 v6 보다 아래 층이다).
    if ((r.rowCount ?? 0) > 0) await import("../v6/visibility.js").then((m) => m.invalidateVisibilityCache());
  } catch (e) {
    console.warn(`[session-state] 비공개 프로젝트 팀원 맞추기 실패(${sessionId}, 비치명):`, (e as Error)?.message ?? e);
  }
}

// 세션 생성/재생성 시 desired-state 미러 upsert(#1059 E). id 충돌 시 전량 갱신 + last_seen=now.
//  ⚠ best-effort 로 호출된다(createSession 이 실패를 삼킴) — DB 가 죽어도 세션 생성 자체는 진행돼야 한다.
export async function upsertSessionState(s: SessionStateInput): Promise<void> {
  if (onNode()) return;   // #1791 — 노드엔 DB 가 없다. 노드 세션의 행은 게이트웨이가 릴레이 직후 쓴다(헤더).
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_session_state(id, owner, label, harness, dir, root_key, subpath, flags, auto_approve, invites, project_id, project_src, read_only, incognito, write_vis, restrict_read, created, last_busy, node_id, app_id, label_source, kind, end_note, creation_origin, last_seen, updated_at)
     VALUES($1,$2,$3,COALESCE($4,'claude'),$5,$6,$7,COALESCE($8,'{}')::jsonb,COALESCE($9,false),COALESCE($10,'[]')::jsonb,$11,$12,COALESCE($13,false),COALESCE($14,false),$15,COALESCE($16,false),$17,$18,$19,$20,$21,COALESCE($22,'human'),
       -- 자체 호스팅처럼 정상 종료 훅만 있는 실행은 내부 번호만 저장한다. v가 없으면 고장 판정 대상이 아니다.
       COALESCE((CASE WHEN $23::boolean THEN '${END_NOTE_LIFE_MARK}'::jsonb ELSE NULL END) || $25::jsonb,
                NULLIF($25::jsonb,'{}'::jsonb)), $24::jsonb,now(),now())
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       owner=EXCLUDED.owner, label=EXCLUDED.label, harness=EXCLUDED.harness, dir=EXCLUDED.dir,
       root_key=EXCLUDED.root_key, subpath=EXCLUDED.subpath, flags=EXCLUDED.flags, auto_approve=EXCLUDED.auto_approve,
       invites=EXCLUDED.invites, project_id=EXCLUDED.project_id, project_src=EXCLUDED.project_src,
       read_only=EXCLUDED.read_only, incognito=EXCLUDED.incognito,
       -- write_vis 는 **덮어쓰지 않는다**(COALESCE): 재생성 때 캡을 안 실어 보내도 이전에 좁혀둔 값이 살아남아야 한다.
       --  넓히는 방향으로 조용히 풀리면 그게 곧 사고다. 명시적으로 넓히려면 세션 편집 경로를 쓴다.
       write_vis=COALESCE(EXCLUDED.write_vis, org_session_state.write_vis),
       -- #1979 label_source 는 **이 경로로 절대 안 바뀐다**(INSERT 때만 정해진다). 이 upsert 는 생성·복원의
       --  미러인데, 복원(restore)은 createSession 을 다시 타면서 저장된 이름을 input.label 로 실어 보낸다
       --  (routes.ts 의 label: st.label || id) — 출처 계산만 보면 그건 '사람이 준 이름'이라 human 으로 승격되고,
       --  반대로 이름 없이 복원되면 rule 로 내려앉는다. 어느 쪽이든 **복원 한 번에 걸쇠가 풀린다.**
       --  이름의 출처가 바뀌는 자리는 개명(claimSessionLabel·updateSessionStateMeta) 하나뿐이다.
       -- #2162 kind 도 **이 경로로 안 바뀐다**(INSERT 때만). 세션의 종류는 태어날 때 정해지고 변하지 않는다 —
       --  복원이 원래 종류를 되살려 보내지만(routes.ts), 만에 하나 그게 비면 기존 값이 살아남아야 한다.
       -- #4418 — 단 **발견 행**(discovered)은 예외다. 노드는 세션을 띄우자마자 상태를 밀어 올리고, 그게 게이트웨이의 생성
       --  기록보다 먼저 닿으면 discoverNodeSessions 가 출처·종류 없는 자리표시 행을 먼저 적는다(node-session-state.ts).
       --  그 행에선 출처·종류가 «아직 아무도 안 정한 값» 이라 이 기록이 **처음으로 정하는 자리**다 — 안 채우면 사람이 준
       --  이름이 rule 로 읽혀 AI 의 이름짓기가 덮고, 앱 세션이 사람 세션으로 읽힌다(맥미니 노드 실측 2026-10-16: 태스크에서 연
       --  세션 넷의 출처가 비어 이름짓기가 이겼다). 좌표도 이 기록이 채우므로 발견 표식은 여기서 거둔다.
       label_source=CASE WHEN org_session_state.discovered THEN EXCLUDED.label_source ELSE org_session_state.label_source END,
       kind=CASE WHEN org_session_state.discovered THEN EXCLUDED.kind ELSE org_session_state.kind END,
       creation_origin=COALESCE(org_session_state.creation_origin, EXCLUDED.creation_origin),
       discovered=false,
       restrict_read=EXCLUDED.restrict_read,
       created=EXCLUDED.created,
       -- node_id 는 세션 정체성의 일부다(같은 id 가 다른 노드로 옮겨 가는 일은 없다) — 그래도 EXCLUDED 로 그대로 쓴다:
       --  백필(중앙 tmux 만 훑는다)이 박스 세션에 NULL 을 넣고, 노드 릴레이가 노드 세션에 그 노드를 넣는다. 둘이 한 id 를 두고
       --  다투는 경우는 id 가 무작위라 없다.
       node_id=EXCLUDED.node_id,
       -- #4783 — 이 upsert 는 **판이 새로 서는 자리**다(생성 · 같은 id 복원). 지난 판의 «끝난 사유» 를 지우고 새 판 표식(보고 런처 판만)을 찍는다 —
       --  안 지우면 «그 판의 첫 사실이 이긴다» 규칙(markSessionEnded)이 새 판의 끝을 지난 판의 사유로 막는다. 되살리기가 실패하면
       --  createSession 이 지난 판의 사유를 되돌린다(restoreSessionEndNote — 실패한 시도는 판이 아니다).
       end_note=EXCLUDED.end_note,
       -- #4783 후속 — 판이 새로 서면 지난 판의 «마지막 관측 상태» 도 지운다(새 판은 아직 관측 전이다). 다음 sweep 이 다시 채운다.
       last_run_state=NULL,
       last_busy=EXCLUDED.last_busy, app_id=EXCLUDED.app_id, last_seen=now(), updated_at=now()`,
    [s.id, s.owner, s.label, s.harness, s.dir, s.root_key, s.subpath, JSON.stringify(s.flags || {}),
     s.auto_approve, JSON.stringify(s.invites || []), s.project_id, s.project_src, s.read_only, s.incognito,
     s.write_vis ?? null, s.restrict_read ?? false,
     s.created, s.last_busy, s.node_id ?? null, s.app_id ?? null, s.label_source ?? null, s.kind ?? null, !!s.end_mark,
     s.creation_origin ? JSON.stringify(s.creation_origin) : null,
     JSON.stringify(s.end_report_id ? { reportId: s.end_report_id, ...(s.end_report_shared ? { reportShared: true } : {}) } : {})],
  );
  invalidateDisplayRead();
  if (s.project_id && (s.invites?.length ?? 0) > 0) await syncPrivateInviteMembers(s.id);   // #5522 · #5598
}

// 라벨/초대 변경(editSession) 미러. 레코드 없으면 no-op(구 세션은 다음 upsert 계기에 편입).
export async function updateSessionStateMeta(id: string, patch: { label?: string; label_source?: LabelSource; invites?: string[]; project_id?: number | null; project_src?: "v6" | "org" | null; flags?: Record<string, string> }): Promise<void> {
  if (onNode()) return;   // #1791 — 노드엔 DB 가 없다(게이트웨이가 릴레이 뒤 자기 행을 고친다)
  const sets: string[] = [];
  const vals: unknown[] = [id];
  if (patch.label !== undefined) { vals.push(patch.label); sets.push(`label=$${vals.length}`); }
  // #1979 — 이름과 **출처**는 같이 움직인다. 출처 없는 개명은 종전 호출자(웹 편집)뿐이라 human 으로 본다.
  if (patch.label !== undefined) { vals.push(patch.label_source ?? "human"); sets.push(`label_source=$${vals.length}`); }
  if (patch.invites !== undefined) { vals.push(JSON.stringify(patch.invites)); sets.push(`invites=$${vals.length}::jsonb`); }
  // #1719 — 프로젝트 소속 변경(session-project). 복원(restore)이 이 값으로 @box_project 를 되살린다. null = 뗌.
  if (patch.project_id !== undefined) { vals.push(patch.project_id); sets.push(`project_id=$${vals.length}`); vals.push(patch.project_id ? (patch.project_src ?? "v6") : null); sets.push(`project_src=$${vals.length}`); }
  //  #5332 — 실행 중에 바꾼 모델·추론강도(상단 드롭다운). 복원·이어 열기가 이 값으로 띄운다 — 안 적으면 바꾼 것이 다시 열 때 되돌아간다.
  if (patch.flags !== undefined) { vals.push(JSON.stringify(patch.flags)); sets.push(`flags=$${vals.length}::jsonb`); }
  if (!sets.length) return;
  sets.push("updated_at=now()");
  await dataStores.agents(itemsPool).query(`UPDATE org_session_state SET ${sets.join(", ")} WHERE id=$1`, vals);
  // #5522 — 초대가 바뀌었거나 프로젝트에 붙었으면, 그 프로젝트가 초안일 때 초대받은 사람을 팀원으로 맞춘다.
  invalidateDisplayRead();
  if ((patch.invites !== undefined && patch.invites.length > 0) || patch.project_id) await syncPrivateInviteMembers(id);
}

// #6444 회수된 세션에서는 이 행이 초대 명단의 정본이다. 확인한 주인·실행 위치·명단이 달라졌거나
// 복원으로 이어진 행이면 저장하지 않는다. 이름도 함께 요청했다면 한 문장에서 바꾼다.
export async function saveStoredSessionInvites(
  row: Pick<SessionState, "id" | "node_id" | "invites">, owner: string, invites: string[], label?: string,
): Promise<boolean> {
  if (onNode() || !owner) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET invites=$5::jsonb, updated_at=now(),
        label=COALESCE($6::text, label),
        label_source=CASE WHEN $6::text IS NULL THEN label_source ELSE 'human' END
      WHERE id=$1 AND owner=$2 AND node_id IS NOT DISTINCT FROM $3
        AND superseded_by IS NULL AND invites=$4::jsonb`,
    [row.id, owner, row.node_id ?? null, JSON.stringify(row.invites), JSON.stringify(invites), label ?? null],
  );
  if (!r.rowCount) return false;
  invalidateDisplayRead();
  if (invites.length) await syncPrivateInviteMembers(row.id);
  return true;
}

// 세션 이름 **걸쇠**(#1979) — `source` 가 지금 출처를 이길 때만 이름을 바꾸고, 이겼는지 돌려준다.
//
//  왜 SQL 한 방인가: 읽고-판정하고-쓰면 그 사이에 다른 쓰는 자리가 끼어든다(이름 쓰는 자리가 넷이다).
//   순위 비교를 UPDATE 의 WHERE 에 넣으면 판정과 쓰기가 한 문장이라 낄 틈이 없다. 순위표는
//   session-label-source.ts 의 RANK 와 **같은 값**이어야 한다 — 한쪽만 바꾸면 DB 와 코드가 다르게 판정한다.
//  반환 false 의 뜻은 셋이다: ⓐ 졌다(이미 같거나 높은 출처가 지었다) ⓑ 행이 없다(구 세션·미러 실패) ⓒ 내 세션이 아니다.
//  owner 게이트는 setClaudeSessionId 와 같은 규칙 — 호출자가 앞에서 한 번 더 막지만 쓰기 문장 자체가 닫혀 있어야 한다.
//   둘 다 **실패가 아니다** — 호출자는 지금 이름을 그대로 두면 된다(이름은 화면 장식이지 작업이 아니다).
export async function claimSessionLabel(id: string, label: string, source: LabelSource, owner: string): Promise<boolean> {
  if (onNode()) return false;   // #1791 — 노드엔 DB 가 없다. 걸쇠는 게이트웨이가 쥔다(노드는 tmux 반영만).
  const RANK = "CASE $4 WHEN 'human' THEN 4 WHEN 'agent' THEN 3 WHEN 'rule' THEN 2 ELSE 1 END";
  const CUR = "CASE COALESCE(label_source,'rule') WHEN 'human' THEN 4 WHEN 'agent' THEN 3 WHEN 'rule' THEN 2 ELSE 1 END";
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state SET label=$2, label_source=$3, updated_at=now()
      WHERE id=$1 AND owner=$5 AND ($3='human' OR ${RANK} > ${CUR})`,
    [id, label, source, source, owner],
  );
  invalidateDisplayRead();
  return (r.rowCount ?? 0) > 0;
}

// 마지막 작업 시각 갱신(#1059 E) — collectSessions 의 @box_last_busy 30초 스로틀 쓰기부에 편승(같은 주기).
//  restorable 카드의 '마지막 작업' 표시가 정확하도록. 레코드 없으면 no-op(비치명). last_seen 도 함께(라이브 관측).
export async function touchSessionBusy(id: string, lastBusy: number): Promise<void> {
  if (onNode()) return;   // #1791 — 노드엔 DB 가 없다(노드 세션의 last_busy 는 상태 push 로 게이트웨이가 알고 있다 → mirrorSessionsBusy)
  await dataStores.agents(itemsPool).query("UPDATE org_session_state SET last_busy=$2, last_seen=now(), updated_at=now() WHERE id=$1", [id, lastBusy]);
}

/** #5577 — 노드 세션의 활동 시각(상태 push 의 lastActive, epoch 초)을 한 번에 DB 에 적는다(node-session-state.ts mirrorNodeBusy 가 부른다).
 *  종전엔 그 값이 게이트웨이 메모리에만 있어, 노드 세션이 꺼지면 행의 last_busy 가 비어 목록이 «만든 때» 자리에 세웠다.
 *  ⚠ **더 늦은 값이 이미 있으면 덮지 않는다**(조건) — 늦게 도착한 옛 push 가 시각을 과거로 되돌리지 않게. 행을 새로 만들지 않는다. */
export async function mirrorSessionsBusy(rows: ReadonlyArray<{ id: string; sec: number }>): Promise<number> {
  if (onNode() || !rows.length) return 0;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_session_state s SET last_busy = v.b, updated_at = now()
       FROM unnest($1::text[], $2::bigint[]) AS v(id, b)
      WHERE s.id = v.id AND COALESCE(s.last_busy, 0) < v.b`,
    [rows.map((x) => x.id), rows.map((x) => x.sec)],
  );
  return r.rowCount ?? 0;
}

// #2231 — 복원이 성공했다: 옛 행을 **지우는 대신** 새 id 로 가는 이정표로 바꾼다.
//  종전(deleteSessionState)엔 옛 id 가 서버에서 통째로 사라져, 그 id 를 들고 있던 화면·탭·링크가 전부
//  `복원할 세션 상태가 없습니다`(404) 막다른 길이 됐다 — 대화는 새 id 로 멀쩡히 도는데 갈 길이 없었다.
//  이정표가 남으면 그 옛 주소들이 **영구히** 새 세션으로 이어진다(만료 없음 — 옛 링크는 나중에 눌릴수록 값지다).
//  ⚠ 목록에서 빠지는 건 종전과 같다(listAllSessionStates 가 superseded_by IS NULL 로 거른다).
export async function markSessionSuperseded(id: string, newId: string): Promise<boolean> {
  if (onNode()) return false;   // #1791 — 노드엔 DB 가 없다(복원은 게이트웨이가 하므로 노드에선 안 불린다)
  if (!id || !newId || id === newId) return false;   // 자기 자신을 가리키면 이정표가 아니라 무한고리다
  const r = await dataStores.agents(itemsPool).query("UPDATE org_session_state SET superseded_by=$2, updated_at=now() WHERE id=$1", [id, newId]);
  invalidateDisplayRead();
  return (r.rowCount ?? 0) > 0;
}

/**
 * #2231 — 옛 세션 id 가 **결국 어디로 이어졌나**(이정표 사슬의 끝).
 *
 *  한 세션이 여러 번 복원되면 사슬이 길어진다(A→B→C…). 옛 화면은 사슬 어디를 가리키고 있을지 모르므로
 *  **끝까지** 따라가 지금 살아 있는 id 를 준다. 사슬 중간이 사람 손으로 완전 삭제됐으면(행 없음) 거기서 멈춘다 —
 *  그 id 가 마지막으로 알려진 자리이고, 그 화면이 자기 사정을 다시 말해 준다(추측해서 더 가지 않는다).
 *
 *  ⚠ 고리 방어 — 이론상 A→B→A 가 생기면 영원히 돈다. 본 적 있는 id 를 만나면 멈춘다(hop 상한도 함께).
 */
export async function resolveSessionSuccessor(id: string, maxHops = 16): Promise<string | null> {
  if (onNode()) return null;
  const seen = new Set<string>([id]);
  let cur = id;
  let last: string | null = null;
  for (let i = 0; i < maxHops; i++) {
    const r = await itemsPool.query("SELECT superseded_by FROM org_session_state WHERE id=$1", [cur]);
    const next = (r.rows[0]?.superseded_by as string | null) ?? null;
    if (!next || seen.has(next)) break;
    seen.add(next);
    last = next;
    cur = next;
  }
  // 이정표가 없으면 **대화로 찾는다**(아래). 사슬 끝이 또 이정표 없는 죽은 자리일 수도 있으니 그 끝에서 이어 본다.
  return last ?? await successorByConversation(id);
}

/**
 * #2231 — 이정표가 **없는** 옛 id 를 대화로 되찾는다. 이 스킬의 핵심 안전망이다.
 *
 *  이정표(superseded_by)는 이 변경 이후의 복원에만 생긴다. 그런데 옛 행이 사라지는 길은 복원 말고도 있다 —
 *  사람이 완전 삭제, 휴지통 비우기, 워크스페이스 회수, 이 변경 이전에 이미 복원된 세션. 그 전부에서 화면은
 *  똑같이 막다른 길이 됐다. 그래서 **행이 없어도** 답할 수 있는 축이 필요하다: **대화 id**.
 *
 *  `org_node_session_map` 은 세션 수명과 무관하게 남는 표다(#1752) — box_id ↔ conv_uuid. 그래서 행이 지워진
 *  옛 세션도 "그 세션이 무슨 대화였는지"는 남아 있고, **같은 대화를 들고 있는 최신 세션**이 곧 갈 곳이다.
 *  (2026-08-27 실측: `box-jang-b830d01a` 는 행이 없지만 이 표에 대화가 남아 있어 `box-jang-fa34ad1e` 로 이어진다.)
 *
 *  ⚠ 소유자 스코프 — 남의 세션으로 보내지 않는다. 대화 id 는 세션 사이를 승계하지만 소유자는 승계되지 않는다.
 *  ⚠ 이어받기로 대화가 갈라져 후보가 여럿이면 **가장 최근**을 준다(사람이 마지막으로 쓰던 자리).
 */
async function successorByConversation(id: string): Promise<string | null> {
  const cur = await itemsPool.query(
    `SELECT COALESCE(s.claude_session_id, m.conv_uuid) AS conv, COALESCE(s.owner, m.owner) AS owner
       FROM (SELECT $1::text AS id) AS q
       LEFT JOIN org_session_state AS s ON s.id = q.id
       LEFT JOIN org_node_session_map AS m ON m.box_id = q.id`,
    [id],
  );
  const conv = (cur.rows[0]?.conv as string | null) ?? null;
  const owner = (cur.rows[0]?.owner as string | null) ?? null;
  if (!conv || !owner) return null;
  // 같은 대화를 들고 있는 다른 세션 — desired-state 행(살아있거나 되살릴 수 있는 것)을 먼저, 없으면 매핑 표에서.
  const byState = await itemsPool.query(
    `SELECT id FROM org_session_state
      WHERE claude_session_id=$1 AND owner=$2 AND id<>$3 AND superseded_by IS NULL
      ORDER BY COALESCE(last_busy, created, 0) DESC, created_at DESC LIMIT 1`,
    [conv, owner, id],
  );
  if (byState.rows[0]?.id) return String(byState.rows[0].id);
  const byMap = await itemsPool.query(
    `SELECT m.box_id FROM org_node_session_map AS m
      WHERE m.conv_uuid=$1 AND m.owner=$2 AND m.box_id<>$3
      ORDER BY m.updated_at DESC LIMIT 1`,
    [conv, owner, id],
  );
  return byMap.rows[0]?.box_id ? String(byMap.rows[0].box_id) : null;
}

/**
 * #3891 — 이 대화를 **같이 들고 있는 다른 세션** 후보(최근 순). 복원을 다시 불렀을 때 «이미 이어 도는 세션» 을 찾는 재료다
 *  (판정은 terminal/restore-adopt.ts — 여기는 행만 준다. 살아 있는지는 호출자가 확답으로 묻는다).
 *
 *  successorByConversation 과 같은 축(대화 id · 소유자 · 이정표 없음 · 최근 순)이되 둘이 다르다:
 *   · 여기는 **여럿**을 준다 — 최근 행이 죽은 껍데기여도 그 뒤의 산 세션을 놓치지 않게.
 *   · 사람이 끝낸 행(exited_at)은 뺀다 — 그 id 의 판은 다시 살아나지 않으니 물을 값어치가 없다.
 *  ⚠ 소유자 스코프 — 남의 세션으로 잇지 않는다(대화 id 는 승계되지만 소유자는 승계되지 않는다).
 */
export async function conversationPeers(oldId: string, conv: string, owner: string, limit = 3): Promise<Array<{ id: string; node_id: string | null }>> {
  if (onNode() || !oldId || !conv || !owner) return [];
  const r = await itemsPool.query(
    `SELECT id, node_id FROM org_session_state
      WHERE claude_session_id=$1 AND owner=$2 AND id<>$3 AND superseded_by IS NULL AND exited_at IS NULL
      ORDER BY COALESCE(last_busy, created, 0) DESC, created_at DESC LIMIT $4`,
    [conv, owner, oldId, Math.max(1, Math.min(10, limit))],
  );
  return r.rows.map((x: Record<string, unknown>) => ({ id: String(x.id), node_id: (x.node_id as string | null) ?? null }));
}

/**
 * #2231 후속 — 주어진 id 중 **이미 이어진(은퇴한)** 것만 돌려준다.
 *
 *  목록의 라이브 절반(tmux 관측 collectSessions · 노드 스냅샷)은 DB 를 안 본다. 그래서 이어진 뒤에도 그 tmux 가
 *  남아 있으면 옛 id 를 «살아 있는 세션»으로 다시 싣는다 — 목록만 «있다» 하고 개별 조회·복원은 전부 «이미
 *  이어졌다» 하는 막다른 행이 된다. 그 행을 목록에서 걷어내는 데 쓴다.
 *  ⚠ PK 조회다(전량 스캔 아님) — 목록 폴링에 얹어도 싸다.
 */
export async function retiredSessionIds(ids: string[]): Promise<Set<string>> {
  if (onNode() || !ids.length) return new Set();
  const r = await itemsPool.query(
    "SELECT id FROM org_session_state WHERE id = ANY($1) AND superseded_by IS NOT NULL",
    [ids],
  );
  return new Set(r.rows.map((x: Record<string, unknown>) => String(x.id)));
}

// desired-state 삭제 — 사용자가 **명시적으로 kill** 한 세션만(복원 안 함). reaper 회수는 보존(restorable) 하므로 호출 안 함.
export async function deleteSessionState(id: string, db: Db = itemsPool): Promise<void> {
  if (onNode()) return;   // #1791 — 노드엔 DB 가 없다(노드 세션 kill 은 게이트웨이 DELETE 라우트가 행을 지운다)
  await dataStores.agents(db).query("DELETE FROM org_session_state WHERE id=$1", [id]);
  invalidateDisplayRead();
}
