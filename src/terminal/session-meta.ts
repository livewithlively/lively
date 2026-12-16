// 세션 하나의 메타(GET /api/ui/terminal/sessions/:id) 중 **죽은 세션이 '복원 가능'이라고 말하는 자리** (#1820).
//
// 왜 라우트에서 꺼냈나 — 이 응답의 `restorable`/`canRestore` 는 화면이 "열기 = 복원"을 판정하는 **유일한 신호**다.
//  이 신호가 빠지면 터미널 페이지의 goneMode 가 'end'(그냥 끝난 세션)로 떨어져 **어떤 진입점에서도 복원이 안 된다**.
//  실제로 그런 회귀가 6일간 있었다(2026-08-14 ~ 08-20): #109(3be85ae)가 ownerMeta 를 desired(DB) 우선으로 바꾸면서
//  **죽은 박스 세션도 canAttach 를 통과**하게 됐고, 라우트는 그 뒤 tmux 에서 라벨을 읽어 `{label:"", projectId:0}` 만
//  돌려줬다 — restorable 이 통째로 빠진 응답이다. 라우트 한복판의 인라인 분기라 이걸 지키는 테스트가 없었다.
//  그래서 판정을 순수 함수로 꺼내 표로 고정한다(session-meta.test.ts).
//
// ⚠ DB·tmux·express 를 부르지 않는다(순수) — 그래야 표가 테스트로 고정된다.
import { endNoteForRow, type SessionEndNote, type SessionEndForRow } from "../sessions/session-end.js";   // #4783 — 순수 모듈

/** 복원 판정에 필요한 desired-state 필드만(= org_session_state 의 부분집합). */
export interface DeadSessionStateLike {
  kind?: string | null;
  creation_origin?: import("../sessions/session-creation.js").SessionCreationOrigin;
  owner: string;
  label?: string | null;
  project_id?: number | null;
  /** 실행 폴더 — 초대자의 감춘 프로젝트 판정 재료(#2116 · sessionVisible). */
  dir?: string | null;
  /** 초대받은 사람(@box_invites) — #5598 부터 소유자 · 관리자 밖의 사람이 메타를 보는 유일한 근거다. */
  invites?: string[] | null;
  harness?: string | null;
  exited_at?: string | null;
  exit_reason?: string | null;
  /** #2231 — 이 세션이 이어진 새 id. 있으면 '되살릴 세션'이 아니라 **이정표**다(아래 kind:"moved"). */
  superseded_by?: string | null;
  /** #4783 — 이 판이 왜 끝났나(sessions/session-end.ts). 터미널 화면이 끝 배너의 말을 사실대로 고르는 재료다. */
  end_note?: SessionEndNote | null;
  /** #4695 T5 — 끄기 전에 남긴 쪽지. 메타엔 **사유(why)만** 싣는다(쓰다 만 글·질문은 대화창 몫). */
  stop_note?: { why?: string } | null;
  /** #4783 후속 — 마지막 관측 실행 상태(session-state.ts last_run_state). */
  last_run_state?: { at: number; run: "working" | "done" | "asking" | "bg" | "scheduled" } | null;
}

/** 죽은 세션의 메타 응답 본문. `restorable: true` 가 곧 "박스에 없다 = 되살릴 수 있다". */
export interface DeadSessionMeta {
  kind?: string;
  creationOrigin?: import("../sessions/session-creation.js").SessionCreationOrigin;
  id: string;
  label: string;
  projectId: number;
  restorable: true;
  /** 되살릴 수 있는 사람인가 — 소유자·admin 만. 프로젝트 세션은 남에게도 **보이되** 복원은 소유자 몫(#1059). */
  canRestore: boolean;
  /** 사용자가 직접 끝냈나(/exit·logout). 화면 문구를 가른다 — 자동 복원 여부를 가르지는 않는다(#1820). */
  exitedByUser: boolean;
  /** 메모리 부족으로 OS 가 끝냈나(#1251). exited_at 이 있으면 그쪽이 이긴다(확정 > 추정). */
  oomKilled: boolean;
  /** 하네스(claude·codex·shell…) — 이어받기 문구와 복원 인자를 가른다. */
  harness: string;
  /** #4783 — 왜 끝났나(끝낸 자리가 적은 것 — sessions/session-end.ts). 없음 = 모름. 화면은 끝 배너의 말을 이것으로 고른다. */
  endNote?: SessionEndForRow;
  /** #4695 T5 — 하네스 종료 규칙이 끄며 남긴 쪽지의 사유(done·asking·exited). 쪽지 본문은 싣지 않는다. */
  stopWhy?: string;
  /** #4783 후속 — 마지막 관측 실행 상태(session-state.ts last_run_state). endNote 가 빌 때 화면이 «꺼질 때 무슨 상태였나» 를 그린다. */
  lastRun?: { at: number; run: "working" | "done" | "asking" | "bg" | "scheduled" };
}

/**
 * **상태를 확인할 수 없는** 세션의 메타 본문 (#3752 ④) — «죽었다» 도 «살아 있다» 도 아니다.
 *
 * ★ `restorable` 을 **일부러 싣지 않는다**. 그건 "되살릴 수 있어요" 라는 약속인데(위 kind:"moved" 머리말과 같은
 *  규율), 여기선 아직 확답이 없다. 대신 «못 봤다» 를 그대로 말하고 화면이 **사람에게 고르게** 한다 — 그 선택은
 *  `POST …/restore?force=1` 로 온다(routes.ts 복원 갈래).
 *
 * 실측(#3688): 매니지드 세션 컨테이너가 wedged 되자 브로커가 503 `LVLY_STATE_UNKNOWN` 을 줬고, 게이트웨이는
 *  그걸 «살아 있음» 으로 접어 `{id,label,projectId}` 만 냈다. 사람은 «응답이 없다» 로만 겪고 복원은 막혔다.
 */
export interface UnknownStateSessionMeta {
  id: string;
  label: string;
  projectId: number;
  /** 이 세션이 있는 곳의 상태를 못 봤다 — 화면은 «상태를 확인할 수 없어요» + [강제로 되살리기] 를 그린다. */
  stateUnknown: true;
  /** 강제 복원을 할 수 있는 사람인가 — `DeadSessionMeta.canRestore` 와 같은 축(소유자·admin). */
  canRestore: boolean;
  harness: string;
}

export type DeadSessionMetaResult =
  | { kind: "ok"; body: DeadSessionMeta }
  /** desired-state 가 없다 = 되살릴 근거가 없는 '진짜 끝난 세션'. 호출자는 종전 흐름을 계속한다. */
  | { kind: "none" }
  /**
   * #2231 — 이 id 는 **이미 이어졌다**. 되살릴 것이 아니라 새 세션으로 보내야 한다.
   *  (여기서 restorable 을 내면 화면이 "이어받을 수 있어요"라고 약속한 뒤 404 를 받는다 — 그 약속을 하지 않는다.)
   */
  | { kind: "moved"; to: string }
  /** 남의 개인 세션 — 존재조차 알리지 않는다. 호출자는 403. */
  | { kind: "forbidden" };

/**
 * 죽은(박스/노드에 없는) 세션의 메타를 만든다.
 *
 * 노출 범위: 소유자·admin 은 메타를 보고 되살릴 수 있다. 초대받은 사람은 그 세션을 볼 수 있으면(viewerSees — sessionVisible)
 *  메타를 보되 되살리는 건 소유자 몫이다(canRestore=false → 화면이 '소유자만 열기'로 안내). 그 밖의 사람에겐 존재조차 알리지 않는다.
 *  (#5598 — 종전 «프로젝트 세션은 전원에게 보인다(#452)» 는 #1876 에서 폐기된 규칙이다.)
 *
 * ⭐ **'프로젝트 세션인가'는 `dir` 로 잰다 — `project_id` 가 아니다**(#2116, 2026-08-26 실측).
 *  이 함수만 `project_id > 0` 을 보고 나머지 게이트는 전부 cwd 를 봤다(`canSeeSession`·`canAttach`·
 *  `nodeSessionVisible`). 그 어긋남 때문에 **남의 개인 세션 링크를 열면 "되살릴 수 있음"이 떴다** — 정작
 *  들어가려 하면 403 인 세션인데. 개인 세션 홈(`<personal>/sessions/…`)에서 도는데 project_id 만 붙은 세션이
 *  268건 중 104건이라 드문 일도 아니었다. 재는 자를 하나로 맞춘다: **공유루트의 프로젝트 폴더에서 도는가.**
 *  ⚠ 판정은 주입한다(sharedByFolder) — 이 모듈은 순수하게 두고 fs 규약은 호출자(project-fs)가 안다.
 */
export function deadSessionMeta(
  id: string,
  st: DeadSessionStateLike | null | undefined,
  viewerId: string,
  isAdmin: boolean,
  viewerSees: (st: DeadSessionStateLike) => boolean,
): DeadSessionMetaResult {
  if (!st || !st.owner) return { kind: "none" };
  const mine = st.owner === viewerId || isAdmin;
  const projectId = Number(st.project_id ?? 0) || 0;
  //  ★ #5598 — 소유자 · 관리자 밖의 사람은 **그 세션을 볼 수 있을 때만**(초대받음 · 감춘 프로젝트 아님 — sessionVisible).
  //   종전엔 «프로젝트 폴더에서 돌았다» 만으로 누구에게나 이름(대개 첫 지시를 줄인 것) · 프로젝트를 내줬다(#452 공동 세션의 잔재).
  if (!mine && !viewerSees(st)) return { kind: "forbidden" };
  // #2231 — 이어진 세션. **접근권을 확인한 뒤에** 알린다(남의 세션의 새 id 를 흘리지 않는다).
  //  사슬 끝까지 따라가는 건 호출자 몫이다(DB 조회 — 이 모듈은 순수하게 둔다). 여기선 '이어졌다'는 사실만 말한다.
  if (st.superseded_by && st.superseded_by !== id) return { kind: "moved", to: st.superseded_by };
  return {
    kind: "ok",
    body: {
      id,
      kind: st.kind || "human",
      ...(mine && st.creation_origin ? { creationOrigin: st.creation_origin } : {}),
      label: st.label || id,
      projectId,
      restorable: true,
      canRestore: mine,
      exitedByUser: !!st.exited_at,
      oomKilled: !st.exited_at && st.exit_reason === "oom",
      harness: st.harness || "shell",
      //  #4783 — 왜 끝났나(끝낸 자리가 적은 것). 없으면 모름 — 화면은 사람이 끝냈다고 **단정하지 않는다**.
      ...(endNoteForRow(st.end_note) ? { endNote: endNoteForRow(st.end_note) } : {}),
      ...(st.stop_note && typeof st.stop_note.why === "string" ? { stopWhy: st.stop_note.why } : {}),
      ...(st.last_run_state ? { lastRun: { at: st.last_run_state.at, run: st.last_run_state.run } } : {}),
    },
  };
}

/**
/**
 * 노드 세션 메타의 갈래 — **'지금 살아 있나'를 먼저 묻는다**(2026-08-26 상민님 신고 두 건).
 *
 * 종전엔 desired-state 에 node_id 가 **있다는 것만 보고** 곧바로 deadSessionMeta(restorable=true)로 갔다.
 *  생사 확인이 `?node=` 를 받은 갈래에만 있었기 때문인데, 목록이 좌표를 떨어뜨리면(게이트웨이와 노드가 같은
 *  tmux 를 볼 때 — sessions/session-merge.ts) 화면은 좌표 없이 물어볼 수밖에 없다. 그러면 **지금 돌고 있는
 *  세션이 '죽었다'고 답해지고**, 그 오답을 받은 셸이 대화록 기반 이어받기로 흘러 빈 새 세션을 만든다
 *  (#2111 실측 dev: 프로젝트 하나에 「새 세션(원본 기반)」이 4개 쌓였다).
 *
 * 🔴 #2108 — **스냅샷에 없다는 것은 죽음의 근거가 아니다.** 노드 상태 push 는 3초 주기(agent STATE_PUSH_MS)라
 *  **방금 만든 살아있는 세션**이 그 창 동안 목록에서 통째로 빠진다. 종전엔 그 부재를 곧바로 dead 로 접었고,
 *  부팅 게이트(web maybeRestoreOnOpen, #1820)가 WS 도 붙이기 전에 그 메타로 판정하므로 **새 세션이 아예 안 열리고**
 *  복원으로 갔다 — 갓 만든 세션엔 이어받을 대화 id 가 없어 인자 없는 `--resume` = **후보 0건 피커**가 떴다
 *  (실측: hammurabi 5회 중 3회 재현 · macmini 오답 구간 45~143ms).
 *  그래서 스냅샷이 모르는 자리는 dead 가 아니라 **`ask`** 다 — 호출자가 노드에 확답을 구한다(#835 '확답 only').
 *
 * ⚠ 호출 규약 — 라우트는 `?node=` 를 받은 갈래에서 **이미 그 노드를 물어보고 못 찾았을 때** 여기로 온다.
 *  그래서 askedNode 가 stateNode 와 같으면 같은 스냅샷을 다시 보지 않는다(답이 같다). 그 경우 aliveOn 은
 *  아예 부르지 않는다 — 중복 조회를 막는 것이 이 갈래의 계약이다.
 *
 * 순수 — 스냅샷 조회는 aliveOn 으로 주입한다(위 머리말 '표를 테스트로 고정한다').
 */
export type NodeSessionMetaMode = "alive" | "ask" | "dead";
export function nodeSessionMetaMode(
  askedNode: string,
  stateNode: string,
  aliveOn: (nodeId: string) => boolean,
): NodeSessionMetaMode {
  if (!stateNode) return "dead";             // 노드 세션이 아니다 — 호출자가 이 갈래로 보내지 않는다(방어)
  if (askedNode === stateNode) return "ask"; // 이미 스냅샷은 봤다. 없다고 죽음은 아니다(#2108) — 노드에 물어라
  return aliveOn(stateNode) ? "alive" : "ask";
}

/**
 * 🔴 그 갈래에서 **복원 신호(restorable·canRestore…)를 실을까** (#2108) — 확답 only(#835).
 *
 * | mode | 노드 확답 | 복원 신호 | 왜 |
 * |---|---|---|---|
 * | `alive` | — | 낸다(도달 안 함) | 위에서 라이브 메타로 이미 답했다 |
 * | `dead`  | — | 낸다 | 노드 세션이 아니다 — 판정 대상 밖 |
 * | `ask`   | `true` 없다 | 낸다 | 진짜 죽음 |
 * | `ask`   | `false` 있다 | **안 낸다** | 스냅샷만 늦었을 뿐 살아 있다 |
 * | `ask`   | `null` 무응답·오프라인 | 낸다 | **판정불가를 '살아있음'으로 접지 않는다** — 접으면 꺼진 노드의
 *   세션이 영영 복원 불가가 된다(#1791 보존). 복원 라우트가 다시 gone 을 물어 409 로 정직하게 멈추므로,
 *   조용한 빈 피커 대신 읽을 수 있는 이유가 남는다 |
 */
/**
 * 노드 세션이 **아직 뜨는 중**일 수 있는 창 (#3626). 이 안에서는 «못 봤다»·«아직 없다» 를 죽음으로 읽지 않는다.
 *
 * 왜 20초인가: 노드의 세션 기동은 폴더 생성 → mux 세션 → 하네스 부팅이고, 그 사이 노드 링크가 한 번
 *  끊기면(hammurabi 실측 2026-09-07: 연결이 median 344초마다 끊긴다) 게이트웨이는 아무것도 못 본다.
 *  하네스 부팅만 수 초이고 첫 지시 주입기도 90초를 기다린다 — 20초는 그 사이에서 «기동 중»과
 *  «진짜 죽었다»를 가르는 자리다. 넘기면 종전대로 정직하게 «중단됨» 이라고 말한다.
 */
export const NODE_STARTUP_GRACE_MS = 20_000;

export function nodeMetaRestorable(args: {
  mode: NodeSessionMetaMode;
  nodeGone: boolean | null;
  /** 이 세션이 만들어진 지 얼마나 됐나(ms). 모르면 null — 그 경우 종전 판정 그대로다(무회귀). */
  ageMs?: number | null;
}): boolean {
  if (args.mode !== "ask") return true;
  if (args.nodeGone === false) return false;                  // 살아있음 확답 — 복원 신호를 내지 않는다
  // 🔴 #3626 — **갓 만든 세션에는 «확답 없음»도 «아직 없음»도 죽음이 아니다.**
  //  이 자리가 화면 부팅 게이트(maybeRestoreOnOpen)의 유일한 입력이라, 여기서 한 번 잘못 내면 화면은
  //  WS 도 붙이기 전에 복원으로 간다. 그런데 갓 만든 세션엔 이어받을 대화가 없어 그 복원은 인자 없는
  //  `claude --resume` = **후보 0건 피커**로 끝난다(상민님 신고 2026-09-07, 같은 지문 6건).
  //  게이트웨이가 방금 만들었고 **노드가 생성을 확인해 준** 세션이다 — 그 세션을 몇 초 만에 «중단됨»
  //  이라고 부르는 것은 관측의 한계를 사실로 승격하는 것이고, 그건 이 코드베이스의 «확답 only»(#835)에
  //  정면으로 어긋난다. 창 안에서는 기다린다(화면은 그냥 붙는다). 창을 넘기면 종전 판정 그대로다.
  if (args.ageMs != null && args.ageMs < NODE_STARTUP_GRACE_MS) return false;
  return true;   // 여기 오면 nodeGone 은 true(죽음 확답) 또는 null(판정 불가) — 둘 다 종전대로 복원 신호를 낸다
}

/**
 * 상태 불명 본문을 만든다 (#3752 ④, 순수) — 죽은 세션 메타에서 **약속(restorable)만 뺀 것**.
 *  두 본문이 손으로 갈라지지 않게 여기서 파생시킨다(라벨·권한 축이 어긋나면 화면이 서로 다른 말을 한다).
 */
export function unknownStateMeta(dead: DeadSessionMeta): UnknownStateSessionMeta {
  return {
    id: dead.id, label: dead.label, projectId: dead.projectId,
    stateUnknown: true, canRestore: dead.canRestore, harness: dead.harness,
  };
}
