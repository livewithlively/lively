// #1791 — **노드 세션의 desired-state 를 게이트웨이가 소유한다**(org_session_state.node_id).
//
// 왜: 노드 세션(멤버 PC·워커·매니지드 실행환경)은 노드 에이전트가 만드는데 노드엔 DB 가 없어 desired-state 행이 없었다.
//  그 tmux/psmux 가 죽으면 노드의 3초 상태 push 에서 빠지는 순간 **어디에도 흔적이 없어** 웹은 "세션을 찾을 수 없어요"
//  로 끝났다(2026-08-18 hammurabi — 세션 5개 동시 사망, 복원 카드조차 없음). #1059 E 가 정한 "DB = desired, 실행 표면 =
//  observed" 가 노드 세션에만 안 닿아 있던 갭이다.
// 어떻게: 게이트웨이가 노드 create 릴레이에 **성공한 직후** 행을 쓴다(노드는 DB 를 모른다 — session-state.ts ON_NODE).
//  행의 좌표(root_key·subpath)는 노드의 createSession 이 쓰는 규칙과 **같은 식**으로 게이트웨이가 계산한다
//  (sessions.ts createSession과 같은 rootKey/subpath) — 복원이 그 노드에 같은 좌표로 create 를
//  다시 릴레이한다. best-effort: 행을 못 써도 세션은 이미 떠 있다(박스 세션 미러와 같은 규약).
// 이 모듈은 **게이트웨이 전용**이다 — node/registry(WS 서버)를 import 하므로 노드 에이전트 번들에 들어가면 안 된다
//  (sessions.ts 가 이걸 import 하지 않는 이유. routes 가 부른다).
import type { CreateInput, SessionInfo } from "./catalog.js";
import { carriedLabelSource } from "../sessions/session-label-source.js";
import { upsertSessionState, insertDiscoveredSessionState, getSessionStates, clearSelfNodeSessionRows, mirrorSessionsBusy, type SessionStateInput } from "../sessions/session-state.js";
import { liveNodes, onNodeSessions, onSelfNodeJudged, isSelfNode } from "../node/registry.js";
import { selfNodeMessage } from "../node/self-node.js";
import { listNodes } from "../node/store.js";
import { createNodeSessionTokenBackfill } from "./node-session-token-backfill.js";   // #4135 — 토큰 없이 뜬 노드 세션에 자격을 나중에 심는다
import { logger } from "../log.js";
import { perTenantState } from "../org/tenant-context.js";

/**
 * 순수 — 노드 create 릴레이 결과(session) + 그 요청 입력(input) → desired-state 행.
 *  · id·label·harness·dir·flags·invites·created 는 노드가 실제로 적용한 값(응답)을 쓴다 — 요청과 다를 수 있다(라벨 기본값·플래그 화이트리스트).
 *  · root_key/subpath 는 노드가 안 돌려주므로 createSession 과 같은 workspace 좌표 규칙으로 계산한다.
 *  · project_id 는 응답 우선(노드가 폴더로 판정), 없으면 요청값.
 */
export function nodeSessionStateInput(session: SessionInfo, nodeId: string, input: CreateInput, ownerId: string): SessionStateInput {
  const rootKey = input.rootKey || "personal";
  const subpath = input.subpath || null;
  const projectId = session.projectId || input.projectId || null;
  return {
    id: session.id, owner: ownerId, label: session.label || input.label || null,
    harness: session.harness || input.harness || "claude", dir: session.dir || null,
    root_key: rootKey, subpath,
    flags: session.flags || {}, auto_approve: !!(session.autoApprove ?? input.autoApprove),
    invites: Array.isArray(session.invites) ? session.invites : [],
    project_id: projectId, project_src: projectId ? (input.projectSrc === "org" ? "org" : "v6") : null,
    read_only: !!input.readOnly, incognito: !!input.incognito,
    write_vis: input.writeVis ?? null, restrict_read: !!input.restrictRead,
    created: session.created || Math.floor(Date.now() / 1000), last_busy: null,
    node_id: nodeId,
    app_id: input.appId || null,
    //  #4418 — 세션의 종류(#2162). 종전엔 이 칸을 안 실어 노드 세션은 전부 human 으로 적혔다 — 노드 앱 세션을 되살리면(복원은 이 값을
    //   되살린다) 사람 세션으로 떠서 이름짓기 안내까지 받았다. 중앙 createSession 은 처음부터 싣는다(sessions.ts desiredRow).
    kind: input.kind,
    creation_origin: input.creationOrigin,
    //  #4632 — 사람이 준 이름(input.label)으로 만든 세션은 그 이름이 **사람 것**이다. 중앙 createSession 과 같은 판정(sessions.ts labelSource).
    //   종전엔 이 칸을 안 실어 노드 세션은 'rule' 로 읽혔다 — 만들 때 준 이름도 AI 의 session_rename(agent)이 걸쇠를 이겨 덮는다.
    //   앱빌더가 세션 이름 «"이름" 앱 제작» 을 만들 때 싣게 되면서(「회의록 기획카드」 로 덮인 것, 원준 2026-10-15) 이 구멍이 드러났다.
    //   이름을 안 줬으면 종전 그대로(칸 없음).
    //  #4418 — 복원·전환은 저장된 이름과 함께 원래 출처를 싣고 온다(input.labelSource) — 그대로 잇는다(규칙 이름이 사람 이름으로 굳지 않게).
    ...withLabelSource(carriedLabelSource(String(input.label ?? "").replace(/[\t\n\r]/g, " "), input.labelSource)),
  };
}

/** 출처가 정해졌을 때만 칸을 싣는다 — 안 실으면 행의 출처는 비어 있고(rule 로 읽힌다) 그 이름은 노드가 지은 것이다. */
const withLabelSource = (src: ReturnType<typeof carriedLabelSource>): Pick<SessionStateInput, "label_source"> => (src ? { label_source: src } : {});

/** 노드 create 릴레이 직후 — 행을 쓴다(best-effort). 실패해도 세션은 떠 있다(로그만). */
export async function mirrorNodeSession(session: SessionInfo, nodeId: string, input: CreateInput, ownerId: string): Promise<void> {
  forgetNodeBusy(session.id);   // #5577 — 이 upsert 가 행의 last_busy 를 비운다(새 판) — 적어 둔 기억도 잊어야 다음 push 가 다시 적는다
  try { await upsertSessionState(nodeSessionStateInput(session, nodeId, input, ownerId)); }
  catch (e) { logger.warn({ err: e, id: session.id, node: nodeId }, "노드 세션 desired-state 기록 실패(비치명 — 이 세션은 죽으면 복원 카드가 안 남는다)"); }
}

// ── 노드가 **스스로** 띄운 세션도 기억한다(#2022) ──────────────────────────────
//  #1791 이 채운 건 "게이트웨이가 create 를 릴레이한 노드 세션"까지다. 그런데 노드 에이전트는 3초마다
//  **자기 tmux 의 box-* 세션을 전부** 밀어 올린다(agent.ts listSessionsRaw) — 그 컴퓨터에서 사람이 직접 띄운
//  세션도 그 안에 있고, 그건 create 릴레이를 안 탔으니 행이 없다. 그래서:
//   · 그 노드가 꺼지면 스냅샷이 끊긴다 → 라이브 목록에도, 복원 목록에도 없다 = **어디에도 없는 세션**.
//   · 게이트웨이가 재배포되면 메모리 스냅샷이 비어 같은 상태가 된다(노드가 다시 붙을 때까지).
//   · 세션 창(app_instance)에 실어 보내는 정본(subject_label·subject_project_id)도 재료가 없어 비어 나간다.
//  ⇒ 처음 보는 id 는 그 자리에서 행을 적는다. **좌표(root_key·subpath)는 비운다** — 노드는 dir(제 파일시스템의
//   절대경로)만 보고하고, 그걸 좌표로 되돌리려면 그 노드의 루트 설정을 알아야 하는데 게이트웨이엔 없다.
//   대신 `discovered=true` 로 박아 **복원이 좌표를 추측하지 않게** 한다(terminal/routes.ts 가 거절한다).
//   '보이게 하는 것'과 '되살릴 수 있다고 말하는 것'은 다르다 — 앞의 것만 한다.
//
//  ⚠ 3초마다 DB 를 묻지 않는다: 이 프로세스가 이미 본 id 는 메모리에 남겨 두고, **처음 보는 id 가 있을 때만**
//   한 번의 일괄 조회를 한다. 정상 상태(새 세션 없음)에선 쿼리가 0 이다.
const seenNodeSessions = new Set<string>();

/** 스냅샷 한 판 — 처음 보는 세션만 골라 행을 적는다. best-effort(실패해도 다음 push 가 다시 본다). */
export async function discoverNodeSessions(nodeId: string, sessions: SessionInfo[]): Promise<number> {
  // ★ #2592 — 셀프 노드의 스냅샷은 **발견이 아니다.** 그 세션들은 게이트웨이 자신의 tmux 에 있는 중앙 세션이고,
  //  중앙 경로가 만든 것이면 이미 정확한 좌표를 가진 행이 있다. 여기서 적으면 «좌표 미상 + node_id=그 노드» 라는
  //  거짓 행이 생기고, 그건 되살릴 수 없는 채로 사이드바에 영원히 남는다(discovered 행은 복원 거절 — routes.ts).
  //  dev 실측(2026-09-03): 그렇게 쌓인 행 286개 중 72개가 «복원 불가 노드 세션» 으로 목록에 남아 있었다.
  //  판정이 서기 전 첫 스냅샷도 새지 않는다 — registry.applyState 가 판정 완결 뒤에 이 구독자를 부른다.
  if (isSelfNode(nodeId)) return 0;
  const fresh = sessions.filter((s) => s && s.id && !seenNodeSessions.has(s.id));
  if (!fresh.length) return 0;
  let wrote = 0;
  try {
    const have = await getSessionStates(fresh.map((s) => s.id));
    for (const s of fresh) {
      seenNodeSessions.add(s.id);          // 있든 없든 이 판에서 확인했다 — 다시 묻지 않는다
      if (have.has(s.id)) continue;
      const owner = String(s.owner || "").trim();
      if (!owner) continue;                // 주인을 모르는 행은 적지 않는다(가시성 판정의 재료가 owner 다)
      const ok = await insertDiscoveredSessionState({
        id: s.id, owner, label: s.label || null, harness: s.harness || "claude", dir: s.dir || null,
        root_key: null, subpath: null,     // ★ 모른다 — 추측하지 않는다(위 주석)
        flags: s.flags || {}, auto_approve: !!s.autoApprove,
        invites: Array.isArray(s.invites) ? s.invites : [],
        project_id: s.projectId || null, project_src: s.projectId ? "v6" : null,
        read_only: false, incognito: false, write_vis: null, restrict_read: false,
        created: s.created || Math.floor(Date.now() / 1000),
        last_busy: busySecOf(s.lastActive) || null,   // #5577 — 처음 본 때의 활동 시각부터(이 행이 서기 전에 온 미러는 갈 데가 없었다)
        node_id: nodeId, app_id: s.appId || null,
      });
      if (ok) wrote++;
    }
  } catch (e) {
    for (const s of fresh) seenNodeSessions.delete(s.id);   // 실패한 판은 안 본 것으로 — 다음 push 가 다시 본다
    logger.warn({ err: e, node: nodeId }, "노드 세션 발견 기록 실패(비치명 — 다음 상태 보고에 재시도)");
    return 0;
  }
  if (wrote) logger.info({ node: nodeId, wrote }, "노드가 직접 띄운 세션을 desired-state 에 기록(좌표 미상)");
  return wrote;
}

// ── #5577 노드 세션의 활동 시각을 DB 에 남긴다 ──────────────────────────────
//  노드 세션의 마지막 작업 시각(@box_last_busy)은 노드의 3초 상태 push 로만 온다 — 게이트웨이는 그걸 메모리에서 쓰고
//  DB 행(org_session_state.last_busy)에는 적지 않았다(touchSessionBusy 는 노드에서 부르면 아무것도 안 한다).
//  그래서 노드 세션이 꺼져 목록이 DB 행으로 서는 순간 시각이 비고, 화면은 «만든 때» 로 폴백했다 —
//  12/9 까지 일한 세션이 왼쪽 칸 12/4 자리에 섰다(원준 2026-12-11 신고 · 매니지드 실측: 꺼진 세션 44건, 전부 노드 세션).
//  ⇒ push 마다 **앞으로 간 값만** 골라 한 번에 적는다. 정상 상태(아무도 일 안 함)에선 쓰기가 0 이다.
//   일하는 세션은 관측마다 시각이 오르므로(3초) 중앙 경로와 같은 **30초 스로틀**을 둔다(sessions.ts markBusyNow — 격리 리뷰).
//   복원 카드 시간은 분 단위면 족하다. 처음 보는 세션은 바로 적는다.
//   셀프 노드(게이트웨이 자신의 tmux)는 중앙 경로(touchSessionBusy)가 이미 적으므로 건너뛴다.
const busyMirrored = new Map<string, number>();   // 세션 id → 마지막으로 적은(또는 적으려 한) 시각(초)
/** 중앙 경로(sessions.ts markBusyNow)와 같은 스로틀 — 이 만큼 앞으로 가야 다시 적는다. */
export const NODE_BUSY_MIRROR_STEP_SEC = 30;
/** 그 세션을 적어 둔 기억을 잊는다 — 행이 새로 서거나(upsert 가 last_busy 를 비운다) 되살아날 때. 다음 push 가 다시 적는다. */
export function forgetNodeBusy(id: string): void { busyMirrored.delete(id); }

/** 순수 — 활동 시각 값을 epoch 초로(ms 로 오면 초로). 없거나 0 이하 · 숫자가 아니면 0. */
export function busySecOf(v: unknown): number {
  const raw = Number(v);
  if (v == null || !Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
}

/** 순수 — 이번 스냅샷에서 활동 시각이 **앞으로 간**(처음 보거나 30초 이상) 세션만 고르고 prev 를 그 값으로 올린다. 값은 epoch 초(ms 로 오면 초로). */
export function nodeBusyAdvances(prev: Map<string, number>, sessions: ReadonlyArray<Pick<SessionInfo, "id" | "lastActive">>): Array<{ id: string; sec: number }> {
  const out: Array<{ id: string; sec: number }> = [];
  for (const s of sessions) {
    const sec = s && s.id ? busySecOf(s.lastActive) : 0;
    const had = prev.get(s.id);
    if (!sec || (had !== undefined && sec - had < NODE_BUSY_MIRROR_STEP_SEC)) continue;   // 뒤로 · 제자리 · 30초 안쪽은 건너뛴다
    prev.set(s.id, sec);
    out.push({ id: s.id, sec });
  }
  return out;
}

/** 스냅샷 한 판 — 앞으로 간 시각을 DB 에 적는다(best-effort). 실패하면 그 값들을 잊어 다음 push 가 다시 적는다. */
export async function mirrorNodeBusy(nodeId: string, sessions: ReadonlyArray<Pick<SessionInfo, "id" | "lastActive">>, deps: {
  write?: (rows: Array<{ id: string; sec: number }>) => Promise<unknown>;
  isSelf?: (nodeId: string) => boolean;
  prev?: Map<string, number>;
} = {}): Promise<number> {
  if ((deps.isSelf ?? isSelfNode)(nodeId)) return 0;
  const prev = deps.prev ?? busyMirrored;
  const before = new Map<string, number | undefined>();
  for (const s of sessions) if (s && s.id) before.set(s.id, prev.get(s.id));
  const rows = nodeBusyAdvances(prev, sessions);
  if (!rows.length) return 0;
  try { await (deps.write ?? mirrorSessionsBusy)(rows); }
  catch (e) {
    for (const r of rows) { const b = before.get(r.id); if (b === undefined) prev.delete(r.id); else prev.set(r.id, b); }
    logger.warn({ err: e, node: nodeId, n: rows.length }, "노드 세션 활동 시각 기록 실패(비치명 — 다음 상태 보고에 재시도)");
    return 0;
  }
  return rows.length;
}

/** 신원 되채우기의 기억 — 노드 번호는 워크스페이스마다 겹칠 수 있어 따로 둔다. */
export const tokenBackfill = perTenantState(() => createNodeSessionTokenBackfill());

/** 부팅 때 한 번 — 노드 상태 push 를 구독한다(registry 는 DB 를 모르므로 이쪽에서 건다). */
export function armNodeSessionDiscovery(): void {
  // #4135 — 같은 스냅샷으로 «토큰 없는 살아 있는 세션» 도 본다(registry 의 구독자는 하나라 여기서 함께 부른다).
  //  이 구독이 **실제로 불리는지** 를 로그로 남긴다 — 노드마다 부팅 뒤 첫 호출 한 번(2026-09-28: 매니지드에서 되채우기가 조용히
  //   안 도는데, 구독이 안 불리는 것인지 불려서 건너뛰는 것인지 가를 기록이 없었다).
  const firstCall = new Set<string>();
  onNodeSessions((nodeId, sessions) => {
    if (!firstCall.has(nodeId)) {
      firstCall.add(nodeId);
      logger.info({ node: nodeId, sessions: sessions.length, no_token: sessions.filter((x) => x?.hasSessionToken === false).length },
        "노드 세션 스냅샷 구독 — 부팅 뒤 첫 호출");
    }
    void discoverNodeSessions(nodeId, sessions);
    void mirrorNodeBusy(nodeId, sessions);   // #5577 — 꺼진 뒤에도 «마지막으로 일한 때» 가 남게
    void tokenBackfill().run(nodeId, sessions).catch((e) => logger.warn({ err: e, node: nodeId }, "노드 세션 토큰 되채우기 실패(비치명)"));
  });
  // #2592 — 판정이 **새로 설 때** 그 노드 이름으로 쌓인 거짓 좌표를 치운다. 부팅 훅이 아닌 이유: 판정은
  //  관측이라(같은 tmux 를 봐야 성립) 부팅 시점엔 아직 없다. 멱등이라 게이트웨이가 재배포될 때마다 다시 돌아도 무해.
  onSelfNodeJudged((nodeId) => cleanupSelfNodeRows(nodeId));
}

/**
 * 셀프 노드로 판정된 노드의 기존 행 정리(#2592). **살아 있는 세션 목록을 확답으로 얻었을 때만** 돈다 —
 *  tmux 를 못 본 판을 '세션 0' 으로 읽으면 살아 있는 세션의 행까지 삭제 갈래로 몰린다(clearSelfNodeSessionRows 계약).
 */
export async function cleanupSelfNodeRows(nodeId: string): Promise<void> {
  let liveIds: Set<string>;
  try {
    const { listSessionsRaw } = await import("./sessions.js");
    liveIds = new Set((await listSessionsRaw({ strict: true })).map((s) => s.id));
  } catch (e) {
    logger.warn({ err: e, node: nodeId }, "셀프 노드 기존 행 정리 보류 — 지금 살아 있는 세션을 확인하지 못했다(다음 판정에 재시도)");
    return;
  }
  try {
    const r = await clearSelfNodeSessionRows(nodeId, liveIds);
    if (r.deleted || r.cleared) {
      logger.warn({ node: nodeId, ...r }, `셀프 노드가 남긴 세션 행을 정리했습니다 — ${selfNodeMessage(nodeId)}`);
    }
  } catch (e) {
    logger.warn({ err: e, node: nodeId }, "셀프 노드 기존 행 정리 실패(비치명 — 다음 판정에 재시도)");
  }
}

/**
 * 복원 목록의 노드 행 보강 — listRestorableSessions 는 node_id 만 알아 `{id, name:id, online:false}` 자리표시자를 싣는다
 *  (그 모듈은 노드 번들에도 들어가 레지스트리를 못 본다). 여기서 레지스트리(연결·스냅샷)와 DB(이름)로 채운다. 제자리 수정.
 */
export async function decorateNodeRows(rows: SessionInfo[]): Promise<void> {
  // #2592 — **먼저** 거짓 좌표를 턴다. 이 행들의 좌표는 라이브 스냅샷이 아니라 DB(org_session_state.node_id)에서
  //  오므로, 아래 마이그레이션이 돌기 전(또는 다른 게이트웨이가 쓴 행)에는 셀프 노드 id 가 그대로 실려 온다.
  //  좌표가 붙은 채로 나가면 화면이 `&node=` 로 붙어 릴레이 경로를 다시 연다 — 목록만 고치고 여기를 빼면 새는 자리다.
  for (const r of rows) if (r.node && isSelfNode(r.node.id)) delete r.node;
  //  #4065 — «시작 중» 행(restorable 은 아니지만 역시 DB 에서 온 자리표시자)도 채운다. 안 채우면 막 만든 노드 세션이
  //   프로젝트 화면·세션 목록에서 «끊김»(online:false) 으로 보인다.
  //  #6909 — 되살릴 수 없는 행(노드에서 발견한 끝난 작업 등)도 자리표시자를 그대로 내보내면 연결된 컴퓨터를 «끊김» 이라고 말한다.
  //   라이브 행은 스냅샷이 이미 채웠으므로 자리표시자 모양인 것만 더한다.
  const blank = (r: SessionInfo): boolean => r.node!.name === r.node!.id && !r.node!.online;
  const need = rows.filter((r) => r.node && (r.restorable || r.starting || blank(r)));
  if (!need.length) return;
  const live = new Map(liveNodes().map((n) => [n.id, n]));
  let db: Map<string, { name: string; platform: string | null }> | null = null;
  const { rememberNodePlatform, nodeSettling } = await import("../node/registry.js");
  for (const r of need) {
    const id = r.node!.id;
    const settling = nodeSettling(id) ? { settling: true as const } : {};
    const l = live.get(id);
    if (!db) db = new Map((await listNodes().catch(() => [])).map((n) => [n.id, { name: n.name, platform: n.platform }]));
    const platform = db.get(id)?.platform ?? null;
    if (platform) rememberNodePlatform(id, platform);
    if (l) {
      // liveNodes 는 platform 을 안 들고, DB 행이 실행 OS 정본이다.
      r.node = { id, name: l.name || id, online: l.online, ...settling, platform };
      continue;
    }
    r.node = { id, name: db.get(id)?.name || id, online: false, ...settling, platform };
  }
}
