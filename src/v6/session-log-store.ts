// 세션이력 저장 척추(#905 C1 슬라이스 1) — 트랜스크립트 델타를 중앙에 offset-CAS 로 무결하게 append + 회수.
//  설계: [[project-905-design-assetization]] §5. 스키마: v6/schema.ts(session·session_log·session_log_chunk).
//
//  ── 왜 offset-CAS 인가 (설계 §5 ①) ──
//   여러 tailer(재시작·중복 세션)가 같은 (node, session) 로그에 동시에 델타를 밀 수 있다. 상호배제 프리미티브가
//   없으면 tailer 중복(같은 바이트 두 번)·재시작 재push(껐다 켠 tailer 가 처음부터)·순서역전(늦은 델타가 먼저)이
//   전부 로그를 오염시킨다. **락을 새로 들이는 대신** append 를 조건부 UPDATE 로 만든다:
//     UPDATE session_log SET bytes=bytes+len WHERE (node,session)=… AND bytes=$atOffset
//   현재 워터마크와 정확히 이어질 때만(=atOffset==bytes) 1행이 갱신된다. 두 tailer 가 같은 offset 으로 오면
//   먼저 성공한 쪽이 워터마크를 올려 나머지의 WHERE 를 빗나가게 한다 — DB 가 원자적으로 직렬화(락 불요).
//
//  ⚠ **키는 (node_id, session_id) 복합.** 스칼라면 같은 session_id 를 쓰는 두 머신 로그가 한 줄로 병합되고
//   CAS 가 서로를 못 본다(설계 §5 ①). node_id='' = 게이트웨이 로컬(박스).
import { dataStores } from "../db/data-stores.js";
import { itemsPool, withTx } from "../db/client.js";
import { sessionNameFromPrompt } from "../terminal/session-name.js";
import { defaultWorkspaceId } from "../org/tenancy/registry.js";   // #1875·#3579 — 세션 목록 워크스페이스 필터의 «부재» 귀속값(배포 모드가 정한다)
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

// 무손실 압축 저장(#905 C1 슬②) — 청크 data 를 zstd 로 압축해 저장 공간을 줄인다. **무손실**이라 회수 시 원본 그대로
//  복원(resume/webview 충실성 유지) + 워터마크는 항상 원본 길이(raw_len) 기준(원본 바이트 불변식). 순수 함수라 단위검증.
//  · store="raw" 면 압축 안 함. · 작은/비압축성 청크는 압축 안 하고 원본 저장(codec=null). · 압축 예외는 원본 폴백.
const ZSTD_MIN_BYTES = 512;   // 이보다 작으면 압축 이득이 오버헤드보다 작다 → 원본 저장.
export function encodeChunk(raw: Buffer, store: "slim" | "raw" = "slim"): { data: Buffer; codec: string | null } {
  if (store === "raw" || raw.length < ZSTD_MIN_BYTES) return { data: raw, codec: null };
  try { const c = zstdCompressSync(raw); return c.length < raw.length ? { data: c, codec: "zstd" } : { data: raw, codec: null }; }
  catch { return { data: raw, codec: null }; }   // 압축 실패 → 원본 저장(비치명)
}
export function decodeChunk(data: Buffer, codec: string | null): Buffer {
  return codec === "zstd" ? zstdDecompressSync(data) : data;
}

// append 판정(순수) — 현재 워터마크 대비 들어온 [atOffset, atOffset+len) 이 어떤 상태인가. DB 없이 단위검증한다.
//  · append    : 정확히 이어짐(atOffset==current) → 커밋한다.
//  · duplicate : 이미 다 갖고 있음(atOffset+len<=current) → **멱등 성공**(재시작 재push 안전). 새로 안 쓴다.
//  · gap       : 사이가 비었음(atOffset>current) → 거절. 보낸 쪽이 current 부터 다시 보내야 한다.
//  · overlap   : 꼬리가 겹침(atOffset<current<atOffset+len) → 거절. 부분중복이라 그대로 쓰면 오염된다.
export type CasVerdict = "append" | "duplicate" | "gap" | "overlap";
export function casVerdict(current: number, atOffset: number, len: number): CasVerdict {
  if (atOffset === current) return "append";
  if (atOffset > current) return "gap";
  if (atOffset + len <= current) return "duplicate";
  return "overlap";
}

export interface AppendResult {
  ok: boolean;          // true = 이 델타의 바이트가 (지금 커밋됐든 이미 있든) 로그에 온전히 반영돼 있다.
  verdict: CasVerdict;
  bytes: number;        // 이 (node,session) 로그의 현재 총 바이트 = 다음에 보내야 할 offset(보낸 쪽 워터마크 정정용).
}

// 로그 소유자(첫 append 한 멤버) 조회 — 없으면 null(아직 아무도 안 씀). 엔드포인트가 owner-gate 에 쓴다.
export async function sessionOwner(nodeId: string, sessionId: string): Promise<string | null> {
  const r = await itemsPool.query(`SELECT owner FROM session WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  return (r.rows[0]?.owner as string | null) ?? null;
}

/**
 * **세션 레지스트리**가 아는 주인(#1631) — 기록(session.owner)과 다른 축이다.
 *
 *  왜 필요한가: 위 `sessionOwner` 는 «첫 append 한 멤버» 라 대화가 한 줄도 없으면 null 이다. 그런데 열람
 *   게이트가 그 값만 보면, 자기가 방금 연 세션을 여는 사람에게 «이 세션 로그를 볼 권한이 없습니다»(403)가
 *   나간다 — 온보딩 직후 착지하는 화면이 정확히 그랬다(실측 2026-08-31). 정직한 답은 «아직 기록이 없습니다» 다.
 *
 *  ⚠ 이건 **보조 축**이다: 기록 축이 답을 가지고 있으면 그쪽이 정본이다(checkViewGate 참조).
 *   여기서 덮으면 남의 기록을 자기 세션 id 로 여는 길이 생긴다.
 *  ⚠ 조회 실패는 null(모름) — 인가에서 모름은 허용이 아니다. 게이트가 그대로 막는다.
 */
export async function sessionRegistryOwner(sessionId: string): Promise<string | null> {
  try {
    const r = await itemsPool.query(`SELECT owner FROM org_session_state WHERE id=$1`, [sessionId]);
    return (r.rows[0]?.owner as string | null) ?? null;
  } catch { return null; }
}

// 이 기록을 남긴 하네스(캡처 훅이 보고, #1746) — 읽을 때 어느 어댑터 파서로 공통 ChatLine 을 만들지 정한다. 미보고(구 행)면 null.
export async function sessionHarness(nodeId: string, sessionId: string): Promise<string | null> {
  const r = await itemsPool.query(`SELECT harness FROM session WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  return (r.rows[0]?.harness as string | null) ?? null;
}

// #6308 — 대화 제목(첫 사람 발화 120자 · firstUserPromptTitle). 얇은 판이 앞을 다 담지 못했을 때 «처음 시킨 것» 으로 화면에 준다.
//  열람 판정은 부르는 쪽이 한다(노드 얇은 판은 그 대화의 열람 게이트를 통과했을 때만 부른다).
export async function sessionTitle(nodeId: string, sessionId: string): Promise<string | null> {
  const r = await itemsPool.query(`SELECT title FROM session WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  const t = String(r.rows[0]?.title ?? "").trim();
  return t || null;
}
// #6308 — 노드를 모르는 자리(중앙 박스의 얇은 판)에서 쓰는 판: **이 주인의 기록**에서만 찾는다 — 남의 대화 제목은 주지 않는다.
export async function ownedSessionTitle(sessionId: string, owner: string): Promise<string | null> {
  if (!sessionId || !owner) return null;
  const r = await itemsPool.query(
    `SELECT title FROM session WHERE session_id=$1 AND owner=$2 AND title IS NOT NULL ORDER BY last_seen DESC NULLS LAST LIMIT 1`,
    [sessionId, owner]);
  const t = String(r.rows[0]?.title ?? "").trim();
  return t || null;
}

/** 같은 주인의 캡처 기록에 내용이 있는가. 파일 없는 빈 대화와 누락된 기록을 구분한다(#6308). */
export async function ownedSessionHasLog(sessionId: string, owner: string): Promise<boolean> {
  if (!sessionId || !owner) return false;
  const r = await itemsPool.query(
    `SELECT 1 FROM session s
       JOIN session_log l ON l.tenant_id=s.tenant_id AND l.node_id=s.node_id AND l.session_id=s.session_id
       WHERE s.session_id=$1 AND s.owner=$2 AND l.bytes>0 LIMIT 1`,
    [sessionId, owner]);
  return (r.rowCount ?? 0) > 0;
}

// 부모 세션 id — 서브에이전트면 부모(주) 세션 id, 최상위면 null(#905 C1 슬⑥). 렌더 시 sidechain 포함 여부 판정에 쓴다.
export async function sessionParent(nodeId: string, sessionId: string): Promise<string | null> {
  const r = await itemsPool.query(`SELECT parent_session_id FROM session WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  return (r.rows[0]?.parent_session_id as string | null) ?? null;
}

// 제목 유도(#905 C1 슬⑤b) — 트랜스크립트 JSONL 에서 **첫 사람 발화**를 뽑아 세션 제목으로(uuid 대신 읽을 수 있게).
//  주입/툴결과/메타 라인은 건너뛴다. 첫 append(offset 0)에서만 계산해 COALESCE 로 굳힌다(한 번 정해지면 불변).
//  ⚠ 제목이 빈 세션을 나중에 다시 훑는 정비를 두지 않는다(#6839) — 같은 첫 조각에 같은 함수를 또 돌리는 일이라 새로 나올 제목이 없다.
//   종전 정비는 사람 말이 없는 대화(서브에이전트 등)를 한 번에 500개씩 쉬지 않고 파싱해, 배포 직후마다 게이트웨이를 5~6초 세웠다.
//  `[라이블리 자동 확인]`(#6174) — 라이블리가 넣는 확인 글(sessions/session-stop-rule.ts STALE_REMINDER_HEAD). 압축 뒤 새 대화 파일에서
//   첫 사람 말 자리에 올 수 있다 — 제목(과 그 제목으로 짓는 세션 이름)이 그 글로 굳지 않게 건너뛴다.
const TITLE_INJECTED = /^\s*(<command-name|<local-command-|<command-message|<command-args|<bash-|<task-notification|<system-reminder|\[Request interrupted|Caveat:|This session is being continued|\[라이블리 자동 확인\])/;
export function firstUserPromptTitle(jsonl: string): string | null {
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let o: { type?: string; isMeta?: boolean; isSidechain?: boolean; message?: { content?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.type !== "user" || o.isMeta || o.isSidechain) continue;
    const c = o.message && o.message.content;
    let text = "";
    if (typeof c === "string") text = c;
    else if (Array.isArray(c)) text = c.filter((x): x is { type: string; text?: string } => !!x && (x as { type?: string }).type === "text").map((x) => x.text || "").join(" ");
    //  NUL(\u0000)은 걷는다 — Postgres TEXT 가 못 받아 제목 INSERT 가 터지고, 그 append 가 통째로 실패해 **그 대화가 중앙에
    //   아예 안 올라간다**(#4517 DB 시험 D19 가 잡았다). 붙여 넣은 이진 글에 섞여 들어오는 일이 있다.
    text = (text || "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
    if (!text || TITLE_INJECTED.test(text)) continue;
    return text.length > 120 ? text.slice(0, 120) + "…" : text;
  }
  return null;
}

// 델타 append — offset-CAS. 성공/멱등이면 ok=true, gap/overlap 이면 ok=false(+정정용 현재 bytes).
/** 트랜스크립트 줄에서 읽어 낼 수 있는 '마지막 활동 시각'. 못 읽으면 null → 호출부가 now() 로 폴백한다.
 *
 *  왜 있나 (#2050): `session.last_seen` 은 종전에 **미러가 받은 시각**(`now()`)이었다. 목록이
 *   `ORDER BY last_seen DESC` 라, 몇 달 전 대화가 훅을 통해 **처음** 올라오는 순간 맨 위에 새것처럼 섰다.
 *   그게 세션 창이 저절로 남의 세션으로 넘어가던 사고의 방아쇠였다(화면 폴백이 '맨 위'를 골랐다).
 *
 *  ⚠ **미래는 믿지 않는다.** 보고하는 기계의 시계가 앞서 있으면 그 세션이 목록 맨 위에 영구히 박힌다.
 *   통상 시계 오차(SKEW)는 그대로 두고 그 밖은 null 로 떨어뜨린다 — 틀린 미래보다 '모르겠다'가 낫다.
 *  ⚠ **과거는 그대로 쓴다.** 오래된 대화를 제자리에 세우는 것이 이 함수의 목적이다.
 */
const ACTIVITY_SKEW_MS = 5 * 60_000;   // 통상 시계 오차 — 경계 포함(정확히 5분은 허용)
const ACTIVITY_TAIL_LINES = 400;       // 꼬리만 훑는다(큰 델타를 전수 파싱하지 않게)
export function lastActivityAt(jsonl: string, nowMs: number = Date.now()): Date | null {
  if (!jsonl) return null;
  const lines = jsonl.split("\n");
  const stop = Math.max(0, lines.length - ACTIVITY_TAIL_LINES);
  for (let i = lines.length - 1; i >= stop; i--) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    let o: { timestamp?: unknown };
    try { o = JSON.parse(line); } catch { continue; }
    const ts = o && typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
    if (!Number.isFinite(ts)) continue;
    if (ts > nowMs + ACTIVITY_SKEW_MS) return null;   // 시계가 앞선 보고 — 지어내지 않고 폴백에 맡긴다
    return new Date(ts);
  }
  return null;
}

export async function appendSessionLog(input: {
  nodeId: string; sessionId: string; atOffset: number; data: Buffer; harness?: string | null; owner?: string | null; store?: "slim" | "raw"; parentSessionId?: string | null;
}): Promise<AppendResult> {
  const { nodeId, sessionId, atOffset, data } = input;
  const len = data.length;
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    // 불멸 세션 레코드 보장(있으면 last_seen 만 갱신). owner 는 **최초 1회만** 굳는다(COALESCE — 첫 append 한
    //  멤버가 소유자로 고정, 이후 append 가 못 덮는다). 프라이버시 게이트라 라우트의 owner-검사와 함께 이중방어.
    //  제목은 첫 append(offset 0)의 첫 사람 발화에서 유도해 COALESCE 로 굳힌다(uuid 대신 읽을 수 있는 제목, 한 번만).
    const text = len > 0 ? data.toString("utf8") : "";
    const titleCand = atOffset === 0 && len > 0 ? firstUserPromptTitle(text) : null;
    // 이 델타가 말하는 마지막 활동 시각(#2050) — 못 읽으면 null 이고 SQL 이 now() 로 받는다.
    const activityAt = len > 0 ? lastActivityAt(text) : null;
    await dataStores.agents(client).query(
      `INSERT INTO session(node_id, session_id, harness, owner, title, parent_session_id, first_seen, last_seen)
       VALUES($1,$2,$3,$4,$5,$6, COALESCE($7::timestamptz, now()), COALESCE($7::timestamptz, now()))
       ON CONFLICT (tenant_id, node_id, session_id) DO UPDATE SET
         -- 대화가 **마지막으로 움직인** 시각. 못 읽으면 종전대로 수신 시각(now()).
         --  GREATEST: 같은 델타가 재전송돼도(멱등) 값이 과거로 되돌지 않는다.
         last_seen=GREATEST(session.last_seen, COALESCE($7::timestamptz, now())),
         harness=COALESCE(session.harness, EXCLUDED.harness),
         owner=COALESCE(session.owner, EXCLUDED.owner),
         title=COALESCE(session.title, EXCLUDED.title),
         parent_session_id=COALESCE(session.parent_session_id, EXCLUDED.parent_session_id)`,
      [nodeId, sessionId, input.harness ?? null, input.owner ?? null, titleCand, input.parentSessionId ?? null,
       activityAt ? activityAt.toISOString() : null]);
    await dataStores.agents(client).query(
      `INSERT INTO session_log(node_id, session_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [nodeId, sessionId]);

    if (len === 0) {
      // 빈 델타 — 워터마크만 조회해 돌려준다(하트비트/오프셋 확인용). 아무것도 안 쓴다.
      const r = await client.query(`SELECT bytes FROM session_log WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
      await client.query("COMMIT");
      const cur = Number(r.rows[0]?.bytes ?? 0);
      return { ok: atOffset <= cur, verdict: casVerdict(cur, atOffset, 0), bytes: cur };
    }

    // 🔑 offset-CAS — 정확히 이어질 때만 1행 갱신(원자적 직렬화, 락 불요).
    const upd = await dataStores.agents(client).query(
      `UPDATE session_log SET bytes = bytes + $3, updated_at = now()
        WHERE node_id=$1 AND session_id=$2 AND bytes = $4
        RETURNING bytes`,
      [nodeId, sessionId, len, atOffset]);

    if (upd.rowCount === 1) {
      // 무손실 압축 저장(#905 C1 슬②) — 저장은 압축본, 오프셋 회계는 원본(raw_len=len). CAS 는 원본 len 으로 이미 처리됨.
      const enc = encodeChunk(data, input.store ?? "slim");
      await dataStores.agents(client).query(
        `INSERT INTO session_log_chunk(node_id, session_id, at_offset, data, raw_len, codec) VALUES($1,$2,$3,$4,$5,$6)`,
        [nodeId, sessionId, atOffset, enc.data, len, enc.codec]);
      await client.query("COMMIT");
      return { ok: true, verdict: "append", bytes: Number(upd.rows[0].bytes) };
    }

    // CAS 빗나감 — 현재 워터마크로 사유 분류. duplicate 는 멱등 성공(재시작 재push 안전).
    const r = await client.query(`SELECT bytes FROM session_log WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
    await client.query("COMMIT");
    const cur = Number(r.rows[0]?.bytes ?? 0);
    const verdict = casVerdict(cur, atOffset, len);
    return { ok: verdict === "duplicate", verdict, bytes: cur };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => { /* noop */ });
    throw e;
  } finally {
    client.release();
  }
}

// ── 같은 대화가 **다른 노드 이름으로** 올라올 때 — 새 기록을 하나 더 쌓지 않고 있던 기록을 그 이름으로 옮겨 잇는다(#6165) ──
//
//  기록의 열쇠는 (노드 이름, 대화 id)다. 그런데 같은 컴퓨터의 같은 대화 파일인데 노드 이름만 바뀌는 때가 있다:
//   · 사람이 터미널에서 직접 연 하네스의 훅이 노드 이름을 모르고 '' 로 올리다가, 훅이 그 이름을 읽게 된 뒤 · 그 대화를 라이블리가
//     그 컴퓨터에서 이어 연 뒤(#6089)부터 그 이름으로 올린다 · 컴퓨터를 다른 노드 이름으로 다시 붙였다 · 셀프호스트 박스가 노드가 됐다.
//  종전엔 새 열쇠의 워터마크가 0 이라 훅이 **전문을 처음부터 다시 올려 기록이 한 벌 더** 생겼고, 옛 벌은 그 자리에서 멈췄다. 화면은 대화 하나에
//   기록 좌표 하나를 고르는데 멈춘 벌을 골라 꺼진 세션의 대화가 하루 전 답에서 끊겨 보였다(상민님 2026-12-12 신고 · 매니지드 실측 두 벌 7건).
//
//  이제 새 열쇠에 기록이 아직 없는 동안 훅이 처음부터 올려 보내는 조각을 **저장하지 않고 옛 기록의 같은 자리와 바이트로 견준다**(확인).
//   옛 기록의 **끝까지** 같았을 때에만 그 기록을 통째로(딸린 서브에이전트 기록 · 대화 검색 색인 · 요약 카드까지) 새 이름으로 옮기고,
//   마지막 조각에서 옛 기록보다 뒤쪽만 이어 붙인다. 훅은 응답의 bytes 를 다음 자리로 쓰므로 프로토콜은 그대로다(확인 중엔 «이미 있다» 로 답한다).
//  ★ 앞부분만 보고 옮기지 않는다(격리 리뷰): 같은 대화 id 의 파일이 두 곳에 있을 수 있고(낡은 사본 · 갈라진 사본), 앞 8MB 가 같다고 뒤까지
//   같다는 보장이 없다. 앞만 보고 옮기면 그 컴퓨터의 다른 꼬리가 옛 기록 뒤에 붙어 중앙 기록이 조용히 섞인다. 끝까지 같아야 «같은 파일» 이다.
//   한 바이트라도 다르면 그 열쇠는 종전대로 따로 쌓인다(두 벌 — 그건 정말 다른 내용이다). 옛 기록보다 짧은 사본은 끝에 닿지 못해 옮기지도,
//   쌓지도 않는다(그 사본은 옛 기록의 앞부분과 같다 — 더 자라 갈라지는 순간 따로 쌓인다).
//  확인이 어디까지 왔나는 이 프로세스의 메모리에 둔다(워터마크 조회가 그 자리를 답해 다음 훅 실행이 이어 간다). 프로세스가 바뀌면 처음부터
//   다시 확인한다 — 훅은 서버가 말한 자리를 따르므로 어긋나지 않는다. ⚠ 한 워크스페이스를 한 프로세스가 받는다는 전제다(매니지드 · 셀프호스트
//   둘 다 지금 그렇다). 여러 프로세스가 번갈아 받으면 잃는 것은 없지만 확인이 처음부터 되풀이될 수 있다 — 그때는 이 자리를 DB 로 옮긴다.
//  ⚠ 옮긴 뒤에도 옛 이름으로 올리는 훅이 살아 있으면(두 이름이 동시에 쓰이는 판) 옛 열쇠에 기록이 다시 쌓인다 — 종전 동작(두 벌)으로 물러날 뿐이다. 옮기지 않는 판: 주인이 다르다 · 새 이름의 기록이 이미 있다 · 있던 기록이
//   비었다 · 서브에이전트 조각이다 · 새 이름이 완전 삭제된 좌표다. 완전 삭제 묘비(session_purged)는 옮기지 않는다 — 그 약속은 그 좌표의 것이다.

/** 대화의 자리. 물은 이름(모르면 빈 이름, 곧 중앙)에 있으면 거기고, 없으면 보는 사람의 것, 그중 가장 큰 벌이 있는 곳이다. 어디에도 없으면 물은 이름이다. */
export async function sessionLogPlace(sessionId: string, viewer: string, asked = ""): Promise<string> {
  if (await sessionLogWatermark(asked, sessionId) > 0) return asked;
  const r = await itemsPool.query(
    `SELECT s.node_id FROM session s JOIN session_log l ON l.node_id = s.node_id AND l.session_id = s.session_id
      WHERE s.session_id = $1 AND l.bytes > 0 ORDER BY (s.owner = $2) DESC, l.bytes DESC, s.last_seen DESC LIMIT 1`, [sessionId, viewer]);
  return String(r.rows[0]?.node_id ?? asked);
}

/** 같은 대화의 기록이 **다른 노드 이름으로** 있나 — 같은 주인 · 최상위 대화 · 내용이 있는 것 중 가장 큰 벌. 없으면 null. */
export async function findSessionLogTwin(nodeId: string, sessionId: string, owner: string): Promise<{ nodeId: string; bytes: number } | null> {
  if (!owner) return null;
  const r = await itemsPool.query(
    `SELECT s.node_id, l.bytes FROM session s
       JOIN session_log l ON l.node_id = s.node_id AND l.session_id = s.session_id
      WHERE s.session_id = $1 AND s.node_id <> $2 AND s.owner = $3 AND s.parent_session_id IS NULL AND l.bytes > 0
      ORDER BY l.bytes DESC, s.last_seen DESC LIMIT 1`,
    [sessionId, nodeId, owner]);
  const row = r.rows[0];
  return row ? { nodeId: String(row.node_id ?? ""), bytes: Number(row.bytes) } : null;
}

/** 옮길 때 함께 가는 표 — (node_id, session_id) 로 그 기록에 딸린 것. 묘비(session_purged)는 뺀다(위 머리말). session 은 먼저 잠그고 맨 끝에 옮긴다. */
const SESSION_KEYED_TABLES = ["session_log_chunk", "session_log", "session_msg", "session_msg_cursor"] as const;

/**
 * from 열쇠의 기록을 to 열쇠로 통째로 옮긴다 — **부르는 쪽이 옛 기록 전체가 같은 내용임을 확인한 뒤에만** 부른다(appendOrAdoptSessionLog).
 *  expectBytes = 확인한 옛 기록의 길이. 그새 달라졌으면(옛 열쇠로 더 올라왔다 · 지워졌다) 옮기지 않는다(null).
 *  돌려줌: 옮긴 대화 수(본 대화 + 서브에이전트) · 못 옮겼으면 null.
 *  잠금 순서는 appendSessionLog 와 같다 — session 행 먼저, session_log 그다음(반대로 잡으면 옛 열쇠로 올라오는 조각과 교착한다 — 격리 리뷰).
 */
export async function moveSessionLogKey(input: { from: string; to: string; sessionId: string; owner: string; expectBytes: number }): Promise<{ moved: number } | null> {
  const { from, to, sessionId, owner, expectBytes } = input;
  if (!owner || from === to) return null;
  return withTx(async (client) => {
    const head = await client.query(
      `SELECT owner FROM session WHERE node_id=$1 AND session_id=$2 AND parent_session_id IS NULL FOR UPDATE`, [from, sessionId]);
    if (!head.rows.length || String(head.rows[0].owner ?? "") !== owner) return null;
    const src = await client.query(`SELECT bytes FROM session_log WHERE node_id=$1 AND session_id=$2 FOR UPDATE`, [from, sessionId]);
    if (!src.rows.length || Number(src.rows[0].bytes) !== expectBytes) return null;
    // 목적지 — 기록이 이미 있거나 완전 삭제된 좌표면 옮기지 않는다(묘비가 선 자리에 지운 것이 되살아나지 않게).
    const dst = await client.query(
      `SELECT 1 FROM session WHERE node_id=$1 AND session_id=$2
       UNION ALL SELECT 1 FROM session_log WHERE node_id=$1 AND session_id=$2
       UNION ALL SELECT 1 FROM session_purged WHERE node_id=$1 AND session_id=$2`, [to, sessionId]);
    if (dst.rows.length) return null;
    // 딸린 서브에이전트 기록도 함께 — 새 이름에 같은 id 가 이미 있는 것은 그대로 둔다(열쇠가 겹친다). id 순으로 잠근다.
    const subs = await client.query(
      `SELECT a.session_id FROM session a
        WHERE a.node_id=$1 AND a.parent_session_id=$2
          AND NOT EXISTS (SELECT 1 FROM session b WHERE b.node_id=$3 AND b.session_id=a.session_id)
        ORDER BY a.session_id FOR UPDATE OF a`,
      [from, sessionId, to]);
    const ids = [sessionId, ...subs.rows.map((x) => String(x.session_id))];
    for (const t of SESSION_KEYED_TABLES) {
      await dataStores.agents(client).query(`UPDATE ${t} SET node_id=$1 WHERE node_id=$2 AND session_id = ANY($3)`, [to, from, ids]);
    }
    // 요약 카드의 한 칸짜리 열쇠(card_id = 노드|세션 — session-card-store cardId)도 새 이름으로. 옛 값으로 두면 옛 열쇠에 기록이 다시 생길 때
    //  두 행이 같은 card_id 를 가져 임베딩 백필이 한 벡터를 두 행에 쓴다(격리 리뷰).
    await dataStores.agents(client).query(`UPDATE session_card SET node_id=$1, card_id=$1 || '|' || session_id WHERE node_id=$2 AND session_id = ANY($3)`, [to, from, ids]);
    await dataStores.agents(client).query(`UPDATE session SET node_id=$1 WHERE node_id=$2 AND session_id = ANY($3)`, [to, from, ids]);
    return { moved: ids.length };
  });
}

// 확인이 어디까지 왔나 — 열쇠(범위|노드|대화)마다 «옛 기록의 어디까지 같았나». 프로세스 메모리(위 머리말). 오래된 것은 버린다.
interface AdoptProgress { twin: string; to: number; at: number }
const ADOPT_TTL_MS = 6 * 60 * 60_000;
const ADOPT_MAX = 2000;
const adoptProgress = new Map<string, AdoptProgress>();
/** 확인하다 다른 내용을 만난 열쇠 — 그 뒤로는 견주지 않고 종전대로 쌓는다(같은 확인을 되풀이하지 않게). */
const adoptDeclined = new Map<string, number>();
const adoptKey = (scope: string, nodeId: string, sessionId: string): string => `${scope}|${nodeId}|${sessionId}`;
function adoptSweep(now: number): void {
  for (const m of [adoptProgress as Map<string, { at: number } | number>, adoptDeclined as Map<string, { at: number } | number>]) {
    if (m.size <= ADOPT_MAX) { for (const [k, v] of m) if (now - (typeof v === "number" ? v : v.at) > ADOPT_TTL_MS) m.delete(k); continue; }
    let drop = m.size - ADOPT_MAX;
    for (const k of m.keys()) { if (drop-- <= 0) break; m.delete(k); }   // 넣은 순서대로 — 오래된 것부터
  }
}
/** 이 열쇠의 확인이 어디까지 왔나(없으면 0) — 워터마크 조회가 기록이 없는 열쇠에 이 자리를 답해 훅이 이어 간다. */
export function adoptVerifiedTo(scope: string, nodeId: string, sessionId: string): number {
  const st = adoptProgress.get(adoptKey(scope, nodeId, sessionId));
  return st && Date.now() - st.at <= ADOPT_TTL_MS ? st.to : 0;
}
/** 시험용 — 프로세스 메모리의 확인 상태를 비운다(프로세스가 바뀐 판을 흉내 낸다). */
export function resetAdoptStateForTest(): void { adoptProgress.clear(); adoptDeclined.clear(); }

/**
 * 올리기의 한 걸음 — 위 «옮겨 잇기» 를 먼저 보고 덧붙인다(라우트가 부른다 · 판정과 덧붙이기를 한 자리에 둬 값으로 시험한다).
 *  확인을 보는 조건: 이 열쇠에 기록이 아직 없다(existingOwner 가 null) · 내용 있음 · 최상위 대화(서브에이전트 조각 아님) · 다른 이름의 쌍이 있다.
 *  · 조각이 확인 자리(자리 0 부터 차례로)와 맞고 옛 기록의 그 자리와 같다 → 저장하지 않고 «이미 있다»(duplicate) · bytes = 다음 자리 · verifying.
 *  · 그 조각으로 옛 기록의 끝에 닿았다 → 옮기고 뒤쪽만 덧붙인다 · adoptedFrom · bytes = 그 뒤의 끝.
 *  · 한 바이트라도 다르다 → 그 열쇠는 종전대로 쌓는다(자리 0 이면 곧바로 · 아니면 bytes 0 으로 답해 훅이 처음부터 다시 보낸다).
 *  · 조각의 자리가 확인 자리와 다르다(프로세스가 바뀌어 상태를 잃었다 등) → bytes = 지금의 확인 자리로 답한다(훅이 그 자리부터 다시 보낸다).
 *  옮기지 못하면(조회 오류 포함) 종전 그대로 덧붙인다 — 기록을 못 받는 것보다 한 벌 더 있는 것이 낫다.
 *  scope = 워크스페이스 id(확인 상태의 열쇠 — 한 프로세스가 여러 워크스페이스를 서빙한다).
 */
export async function appendOrAdoptSessionLog(input: Parameters<typeof appendSessionLog>[0] & { existingOwner: string | null; scope?: string; onAdoptError?: (e: unknown) => void }):
  Promise<AppendResult & { adoptedFrom?: string; moved?: number; verifying?: string }> {
  const { existingOwner, onAdoptError, scope = "", ...app } = input;
  const owner = String(app.owner ?? "");
  if (existingOwner !== null || app.parentSessionId || !owner || app.data.length === 0) return appendSessionLog(app);
  const key = adoptKey(scope, app.nodeId, app.sessionId);
  const now = Date.now();
  const declinedAt = adoptDeclined.get(key);
  if (declinedAt !== undefined && now - declinedAt <= ADOPT_TTL_MS) return appendSessionLog(app);
  try {
    const twin = await findSessionLogTwin(app.nodeId, app.sessionId, owner);
    if (!twin) { adoptProgress.delete(key); return appendSessionLog(app); }
    //  «이 열쇠에 기록이 없다» 는 주인 조회만으로 믿지 않는다 — 주인 칸이 빈 옛 행에 내용이 있을 수 있다. 내용이 있으면 종전대로 덧붙인다(격리 리뷰).
    if (await sessionLogWatermark(app.nodeId, app.sessionId) > 0) { adoptProgress.delete(key); return appendSessionLog(app); }
    const had = adoptProgress.get(key);
    // 자리 0 은 늘 «처음부터 다시» 다(훅이 처음부터 보낸다). 쌍이 바뀌었으면(더 큰 벌이 생겼다) 그것도 처음부터.
    const at = app.atOffset === 0 || !had || had.twin !== twin.nodeId ? 0 : had.to;
    if (app.atOffset !== at) {
      adoptProgress.set(key, { twin: twin.nodeId, to: at, at: now });
      return { ok: false, verdict: casVerdict(at, app.atOffset, app.data.length), bytes: at };
    }
    const end = Math.min(at + app.data.length, twin.bytes);
    const have = end > at ? await readSessionLog(twin.nodeId, app.sessionId, at, end) : null;
    const same = !have || (have.data.length === end - at && have.data.equals(app.data.subarray(0, end - at)));
    const decline = async (): Promise<AppendResult> => {
      adoptProgress.delete(key); adoptDeclined.set(key, now); adoptSweep(now);
      return app.atOffset === 0 ? appendSessionLog(app) : { ok: false, verdict: "gap", bytes: 0 };
    };
    if (!same) return decline();
    if (at + app.data.length < twin.bytes) {
      adoptProgress.set(key, { twin: twin.nodeId, to: at + app.data.length, at: now }); adoptSweep(now);
      return { ok: true, verdict: "duplicate", bytes: at + app.data.length, verifying: twin.nodeId };
    }
    // 옛 기록의 끝까지 같았다 — 옮기고 뒤쪽만 잇는다.
    const mv = await moveSessionLogKey({ from: twin.nodeId, to: app.nodeId, sessionId: app.sessionId, owner, expectBytes: twin.bytes });
    adoptProgress.delete(key);
    if (!mv) return decline();
    const r = await appendSessionLog({ ...app, atOffset: twin.bytes, data: app.data.subarray(twin.bytes - at) });
    return { ...r, adoptedFrom: twin.nodeId, moved: mv.moved };
  } catch (e) {
    //  잠깐의 오류(DB 조회 실패 등)는 «다른 내용» 이 아니다 — 거절로 굳히지 않는다. 확인 자리만 버리고, 자리 0 이면 종전대로 덧붙이고
    //   그 밖엔 처음(0)을 답해 훅이 다음에 다시 확인하게 한다(격리 리뷰).
    onAdoptError?.(e);
    adoptProgress.delete(key);
    return app.atOffset === 0 ? appendSessionLog(app) : { ok: false, verdict: "gap", bytes: 0 };
  }
}

// 재연결 오프셋 고지(설계 §5 ⑤) — 보낸 쪽이 "어디부터 보내야 하나"를 묻는다. 없으면 0.
export async function sessionLogWatermark(nodeId: string, sessionId: string): Promise<number> {
  const r = await itemsPool.query(`SELECT bytes FROM session_log WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  return Number(r.rows[0]?.bytes ?? 0);
}

// 회수(웹뷰·resume 슬라이스에서 사용) — from 바이트부터 이어붙여 반환. 청크가 at_offset 순서라 그대로 concat.
//  from 이 청크 경계 중간이면 그 청크의 해당 지점부터 자른다(경계 무관 요청 허용).
//  to(선택, #1719) — [from, to) 창만. 긴 기록(수십 MB)을 화면이 꼬리부터 창으로 읽을 때 쓴다. 없으면 종전대로 끝까지.
export async function readSessionLog(nodeId: string, sessionId: string, from = 0, to?: number): Promise<{ from: number; bytes: number; data: Buffer }> {
  const total = await sessionLogWatermark(nodeId, sessionId);
  const start = Math.max(0, Math.min(from, total));
  const end = to !== undefined && Number.isFinite(to) ? Math.max(start, Math.min(to, total)) : total;
  // 오프셋 회계는 **원본 길이**(raw_len) 기준 — 압축본 octet_length 가 아니라. 구청크(raw_len NULL)는 원본=octet_length(data).
  const r = await itemsPool.query(
    `SELECT at_offset, data, codec, COALESCE(raw_len, octet_length(data)) AS raw_len FROM session_log_chunk
      WHERE node_id=$1 AND session_id=$2 AND at_offset + COALESCE(raw_len, octet_length(data)) > $3 AND at_offset < $4
      ORDER BY at_offset`,
    [nodeId, sessionId, start, end]);
  const parts: Buffer[] = [];
  for (const row of r.rows) {
    const chunkAt = Number(row.at_offset);
    let buf: Buffer = decodeChunk(row.data as Buffer, (row.codec as string | null) ?? null);   // 압축본이면 원본 복원
    if (chunkAt + buf.length > end) buf = buf.subarray(0, end - chunkAt);   // 끝이 이 청크 중간이면 뒷부분 잘라낸다
    const skip = start > chunkAt ? start - chunkAt : 0;   // 시작이 이 청크 중간이면 원본 기준 앞부분 잘라낸다
    parts.push(skip > 0 ? buf.subarray(skip) : buf);
  }
  return { from: start, bytes: total, data: Buffer.concat(parts) };
}

// 내 세션 목록(#905 C1 슬⑤b 웹뷰) — 소유자=요청자인 세션을 **모든 노드에서**(환경 무관 "내 세션들").
//  회수 표면의 목록면: 어느 환경에서 만들었든 내 세션을 한 곳에서 본다. reap 된 세션도 남(bytes=0, session 불멸).
export interface SessionListRow {
  node_id: string; session_id: string; harness: string | null; title: string | null;
  //  ★ title 과 name 은 다르다(#2234). title 은 **대화 제목**(첫 사람 발화 120자, firstUserPromptTitle) —
  //   이력 화면에서 "그 대화가 무엇이었나"를 읽으라고 길게 남긴 값이다. name 은 **목록에 걸 이름**으로,
  //   세션 이름을 짓는 그 규칙(terminal/session-name.ts)을 통과시킨 값이다. 둘을 한 값으로 쓰면
  //   목록이 첫 지시 원문을 이름 자리에 건다 — 실측 2026-08-27(jang): 좌측 사이드바에
  //   「업데이트 준비가 완료되었습니다. 새 버전 0.1.358 다시 시작하여 반영하기 이거 사이드바 아래에서 …」(121자).
  name: string | null;
  owner: string | null; owner_name: string | null; first_seen: string; last_seen: string; bytes: number;
  project_id?: number | null; project_name?: string | null;   // 최근 바인딩 프로젝트(내 세션 목록에서만 채움, #905 C1)
  /** #6254 — 이 대화를 **옮겨 이어 간** 새 대화 id(같은 주인 · org_session_conv.continues). 없으면 null.
   *  Claude Code 가 사람이 보던 대화를 백그라운드 작업으로 옮기면 새 대화 id 가 생긴다 — 두 기록은 한 대화라 화면이 한 줄로 접는다
   *  (web/v2/sess-merge.ts). 내 세션 목록에서만 채운다. */
  continued_in?: string | null;
}
const SESSION_LIST_COLS = `s.node_id, s.session_id, s.harness, s.title, s.owner, m.display_name AS owner_name,
  s.first_seen, s.last_seen, COALESCE(l.bytes, 0)::bigint AS bytes`;
const mapSessionRow = (x: Record<string, unknown>): SessionListRow => ({
  node_id: x.node_id as string, session_id: x.session_id as string, harness: (x.harness as string) ?? null,
  title: (x.title as string) ?? null,
  //  이름은 **짓는 규칙 한 곳**을 그대로 탄다 — 살아 있는 박스가 자동 이름을 받는 그 규칙이다(#1808 · #2116).
  //   그래야 박스가 죽어 기록만 남아도 같은 세션이 같은 이름으로 서 있다(종전엔 죽는 순간 121자로 늘어났다).
  name: sessionNameFromPrompt(String(x.title ?? "")) || null,
  owner: (x.owner as string) ?? null, owner_name: (x.owner_name as string) ?? null,
  first_seen: x.first_seen as string, last_seen: x.last_seen as string, bytes: Number(x.bytes),
  project_id: x.project_id != null ? Number(x.project_id) : null, project_name: (x.project_name as string) ?? null,
  continued_in: (x.continued_in as string) ?? null,
});

// 내 세션 목록(웹뷰) — 소유자=요청자. 제목·소유자표시명·생성·마지막활동·크기 포함.
/** 이 목록의 상한(#2022 후속) — 종전 500 은 **말없이** 잘렸다. 실측 2026-08-26: 200행이 한 사람의
 *  7.7일치밖에 못 덮어(하루 ~26세션) 그보다 오래된 지난 세션이 트리에서 통째로 사라졌다. 상한을 올리되
 *  **잘렸다는 사실을 호출자에게 알린다**(listSessionsForOwnerPage) — 조용한 절단이 이 버그의 정체였다. */
export const SESSION_LIST_MAX = 2000;

/** 요청한 깊이를 상한 안으로 — **한 곳에서만** 정한다(종전엔 스토어 쿼리와 라우트가 각자 200/500 을 들고 있었다). */
export const clampSessionListLimit = (v: unknown): number => Math.min(Math.max(Number(v) || 200, 1), SESSION_LIST_MAX);

/** 목록 + **잘렸는지**. 화면이 '이게 전부'라고 오해하지 않게 truncated 를 함께 준다. */
export async function listSessionsForOwnerPage(owner: string, limit = 200, workspaceId?: string | null): Promise<{ rows: SessionListRow[]; truncated: boolean }> {
  const want = clampSessionListLimit(limit);
  const rows = await listSessionsForOwner(owner, want, workspaceId);
  //  요청한 만큼 꽉 찼다 = 그 뒤가 더 있을 수 있다. '정확히 want 개'인 경우도 truncated 로 본다(보수적 — 없다고 단정하지 않는다).
  return { rows, truncated: rows.length >= want };
}

/**
 * 내 세션 목록. `workspaceId` 를 주면 **그 워크스페이스에 속한 세션만**(#1875 격리): gw_session_map 부재/보관됨 =
 *  `defaultWorkspaceId(workspaceId)`. 안 주면 종전대로 owner 전체(내부 소비자·대시보드 등 — 워크스페이스 관심 없는 경로).
 *  ⚠ **두 자리 모두 라이브 목록과 같은 규칙이어야 한다**(#3579 — 2026-09-07 실측으로 둘 다 깨져 있었다):
 *   ① `LEFT JOIN gw_workspace` — 매니지드는 이 표가 **0행**이다(워크스페이스 축을 CP 가 테넌트로 갖는다).
 *     INNER 면 서브쿼리가 **항상 NULL** 이라 매핑이 멀쩡히 있어도 전부 «부재» 로 떨어진다. 조인의 목적은
 *     «보관된 워크스페이스 제외» 이지 «레코드 없는 배포 전멸» 이 아니다(registry.ts sessionWorkspaceIds 와 같은 말).
 *   ② «부재» 의 귀속은 상수가 아니라 `defaultWorkspaceId` — 상수(primary=all-zero)로 굳으면 현재 ws 가
 *     테넌트 uuid 인 매니지드에서 **절대** 안 맞아 이 목록이 항상 0건이 된다(`/api/ui/v6/sessions` 실측).
 *   ①②가 겹쳐 있어서 #3564 의 gw_session_map 백필 869건으로도 안 풀렸다 — 매핑이 있어도 INNER 에서 탈락했다.
 *  ⚠ 필터를 SQL 에 두는 이유: LIMIT 뒤에 JS 로 거르면 want 를 채우고도 잘려 나가 truncated 판정이 거짓이 된다.
 *  owner(org_member)는 워크스페이스를 넘나드는 전역 신원이라(IDENTITY_GLOBAL_TABLES) owner 만으로는 개인
 *  워크스페이스에 박스 전체 세션 제목이 샌다 — 실측(#1875, 2026-08-27 장원준 신고: 개인 ws 사이드바에 팀 세션 제목).
 */
// ── 자동 실행(작업 상자) 세션 가르기(#4172) ─────────────────────────────────────
//  작업 상자(org_task)는 증류·카테고리 붙이기·점검·위탁이 AI 를 **사람 대신** 돌리는 자리다. 그 대화도 세션 기록 캡처 훅이
//   요청자(레인의 실행 계정) 이름으로 올리므로, 그 사람의 «내 세션 이력» 에 사람이 연 적 없는 세션이 쌓였다.
//  판정 근거는 둘 — ① 업로드가 싣는 실행 id(LIVELY_SESSION_ID = 작업 상자 id) 가 org_task.session_id 인가(앞으로 · 확실),
//   ② 옛 행은 대화 첫 청크의 cwd 가 작업 폴더(`delegated/task-<id>` · 샌드박스 `/task/work`)인가(한 번만 보고 결과를 적는다).
const TASK_CWD_RE = /\/delegated\/task-\d+|\/task\/work(?:\/|"|$)/;

/** 업로드 쪽 — 실행 id 가 작업 상자면 이 대화를 'task' 로 찍는다(이미 찍혔으면 아무 일도 안 한다). */
export async function stampTaskSession(nodeId: string, sessionId: string, executionId: string): Promise<void> {
  if (!executionId) return;
  await dataStores.agents(itemsPool).query(
    `UPDATE session s SET run_kind='task'
      WHERE s.node_id=$1 AND s.session_id=$2 AND s.run_kind IS DISTINCT FROM 'task'
        AND EXISTS (SELECT 1 FROM org_task t WHERE t.session_id=$3)`,
    [nodeId, sessionId, executionId]);
}

/** 대화 첫 조각의 cwd 가 작업 폴더인가 — 클로드(`"cwd":"…"`)·코덱스(session_meta.payload.cwd) 모두 같은 키를 쓴다. */
export function isTaskTranscriptHead(head: string): boolean {
  const m = head.slice(0, 64 * 1024).match(/"cwd"\s*:\s*"([^"]+)"/);
  return !!m && TASK_CWD_RE.test(m[1] + '"');
}

/** 목록 쪽 — 이 소유자의 **아직 판정 안 된** 대화만 첫 청크를 풀어 한 번씩 판정해 적는다. 한 번의 조회 + 한 번의 갱신. */
async function backfillSessionRunKind(owner: string): Promise<void> {
  const r = await itemsPool.query(
    `SELECT s.node_id, s.session_id, c.data, c.codec
       FROM session s
       JOIN session_log_chunk c ON c.node_id = s.node_id AND c.session_id = s.session_id AND c.at_offset = 0
      WHERE s.owner = $1 AND s.run_kind IS NULL AND s.parent_session_id IS NULL
      LIMIT 400`, [owner]);
  if (!r.rows.length) return;
  const task: string[][] = [], human: string[][] = [];
  for (const row of r.rows as Array<{ node_id: string; session_id: string; data: Buffer; codec: string | null }>) {
    let head = "";
    try { head = decodeChunk(row.data, row.codec).subarray(0, 64 * 1024).toString("utf8"); } catch { head = ""; }
    (isTaskTranscriptHead(head) ? task : human).push([row.node_id, row.session_id]);
  }
  const mark = async (rows: string[][], kind: string): Promise<void> => {
    if (!rows.length) return;
    await dataStores.agents(itemsPool).query(
      `UPDATE session s SET run_kind=$1
         FROM unnest($2::text[], $3::text[]) AS v(node_id, session_id)
        WHERE s.node_id = v.node_id AND s.session_id = v.session_id AND s.run_kind IS NULL`,
      [kind, rows.map((x) => x[0]), rows.map((x) => x[1])]);
  };
  await mark(task, "task");
  await mark(human, "human");
}

/**
 * 세션 기록 행(별칭 s 의 session_id)이 **이 워크스페이스 것인가** — 목록(listSessionsForOwner)과 대화 검색(conv-index-store)이
 *  **같은 한 벌**을 쓴다(#4517 — 사본이 갈리면 한쪽만 샌다). params 에 두 값을 push 하고 절 문자열을 돌려준다.
 *  규칙은 위 docstring 의 ①②(#3579): LEFT JOIN gw_workspace(행이 없으면 «모름»이라 매핑을 그대로 · 보관된 것만 뺀다) ·
 *  맵 부재 귀속은 상수가 아니라 defaultWorkspaceId(배포 모드가 정한다).
 */
export function sessionWorkspaceWhere(params: unknown[], workspaceId: string, sessionIdExpr = "s.session_id"): string {
  params.push(workspaceId, defaultWorkspaceId(workspaceId));   // 현재 워크스페이스 · 맵 부재 시 귀속(배포 모드가 정한다)
  const cur = `$${params.length - 1}`, dflt = `$${params.length}`;
  return `COALESCE(
        (SELECT gm.workspace_id::text FROM gw_session_map gm
           LEFT JOIN gw_workspace w ON w.id = gm.workspace_id
          WHERE gm.session_id = ${sessionIdExpr} AND (w.id IS NULL OR w.state = 'active')),
        ${dflt}) = ${cur}`;
}

/**
 * 「이 대화의 지금 프로젝트」 번호를 내는 SQL 식(#4553, 원준 2026-10-05 «해결해») — 기록 목록 · 대화 검색(conv-index-store) ·
 *  작업 일지(session-journal-store)가 **같은 한 벌**을 쓴다. 사본이 갈리면 같은 세션이 화면마다 다른 프로젝트 밑에 선다.
 *  ① 대화 id 로 적힌 소속(session_project)이 하나라도 있으면 그 **마지막 구간**. 해제(NULL)면 프로젝트 없음이다(#1867 — 마지막
 *     non-null 을 현재로 연장하지 않는다). 이때는 박스를 보지 않는다.
 *  ② 한 번도 안 적혔고 **보는 사람이 그 기록의 주인이면**, 그 대화를 돌린 자기 박스 가운데 프로젝트가 붙은 것 — 여럿이면 그 대화를
 *     가장 늦게 본 박스(작업 일지가 박스를 고르는 잣대와 같다), 본 시각이 같으면 박스 id 순. 박스의 프로젝트는
 *     org_session_state.project_id 다(세션 목록이 읽는 그 값 — «지금» 의 것이라, 박스가 그 대화 뒤에 다른 프로젝트로 옮겨졌으면
 *     옛 대화도 지금 프로젝트로 읽힌다. 박스 상태에는 이력이 없다).
 *     옛 계열(project_src='org')의 번호는 project 표의 번호가 아니라 읽지 않는다. 프로젝트가 안 붙은 박스 · 지워진 프로젝트를
 *     가리키는 박스(이 열에는 FK 가 없다) · 휴지통에 든 프로젝트의 박스는 EXISTS 한 줄이 함께 건너뛴다 — 그 뒤의 박스에 프로젝트가
 *     있으면 그것을 읽는다.
 *  왜 ②가 있어야 하나: 대화 축에는 «기록을 올릴 때» 와 «세션을 옮길 때» 만 소속이 적힌다(session-log-routes append ·
 *   session-project-routes). 프로젝트를 달고 태어난 박스가 올린 옛 기록에는 한 번도 안 적혀서, 세션 목록에는 프로젝트가 서는데
 *   세션 이력 앱에서만 「기타 (미분류)」 로 섰다(실측 2026-10-06 원준 계정: 기록 323 가운데 72 — 대화 축 구간 0건).
 *  ⚠ ②는 **주인 본인에게만** 읽어 준다(viewerExpr = 보는 사람). 초대는 박스마다 따로라, 초대받은 사람이 보는 남의 대화에 ②를 쓰면
 *   그 사람을 초대하지 않은 박스의 프로젝트(그 사람에게 가려져 있을 수 있다)가 이름으로도 거르개로도 샌다(격리 리뷰가 재현).
 *   남의 기록은 종전대로 대화에 적힌 것만 읽는다 — 누가 무엇을 아는가는 이 식으로 바뀌지 않는다.
 *  배열로 감싸는 까닭: «구간이 없다»(NULL)와 «마지막 구간이 해제다»(ARRAY[NULL])를 COALESCE 가 가르게 한다. COALESCE 는 앞이
 *   NULL 일 때만 뒤를 셈하므로 박스 조회는 소속이 안 적힌 대화에만 돈다.
 *  ⚠ 안쪽 별칭(sp · oc · cur · own · b · st · bp)과 같은 이름의 식을 인자로 넘기지 않는다 — 안쪽 것이 바깥을 가린다.
 */
export function convProjectIdSql(viewerExpr: string, convExpr = "s.session_id", ownerExpr = "s.owner"): string {
  return `(COALESCE(
        (SELECT ARRAY[sp.project_id] FROM session_project sp
          WHERE sp.session_id = ${convExpr} ORDER BY sp.valid_from DESC LIMIT 1),
        (SELECT ARRAY[st.project_id]
           FROM (SELECT oc.box_id AS box, oc.last_seen AS at FROM org_session_conv oc
                  WHERE oc.conv_uuid = ${convExpr} AND oc.owner = ${ownerExpr}
                 UNION ALL
                 SELECT cur.id, cur.last_seen FROM org_session_state cur
                  WHERE cur.claude_session_id = ${convExpr} AND cur.owner = ${ownerExpr}
                 UNION ALL
                 SELECT own.id, own.last_seen FROM org_session_state own
                  WHERE own.id = ${convExpr} AND own.owner = ${ownerExpr}) b
           JOIN org_session_state st ON st.id = b.box AND st.owner = ${ownerExpr}
          WHERE ${ownerExpr} = ${viewerExpr}
            AND st.project_src IS DISTINCT FROM 'org'
            AND EXISTS (SELECT 1 FROM project bp WHERE bp.id = st.project_id AND bp.trashed_at IS NULL)
          ORDER BY b.at DESC, b.box
          LIMIT 1)))[1]`;
}

export async function listSessionsForOwner(owner: string, limit = 200, workspaceId?: string | null): Promise<SessionListRow[]> {
  if (!owner) return [];
  //  판정은 목록을 막지 않는다 — 실패하면 그 행은 다음에 다시 본다(NULL 로 남는다).
  await backfillSessionRunKind(owner).catch((e) => { console.warn("[session-log] 자동 실행 세션 판정 실패:", (e as Error)?.message ?? e); });
  const params: unknown[] = [owner, clampSessionListLimit(limit)];
  const wsClause = workspaceId ? "AND " + sessionWorkspaceWhere(params, workspaceId) : "";
  const r = await itemsPool.query(
    `SELECT ${SESSION_LIST_COLS}, proj.project_id, proj.project_name,
            -- #6254 이 대화를 옮겨 이어 간 새 대화(같은 주인). 여럿이면 가장 늦게 생긴 것 — 화면이 그 줄로 이 기록을 접는다.
            (SELECT c.conv_uuid FROM org_session_conv c
              WHERE c.continues = s.session_id AND c.owner = s.owner AND c.conv_uuid <> s.session_id
              ORDER BY c.first_seen DESC LIMIT 1) AS continued_in
       FROM session s
       JOIN session_log l ON l.node_id = s.node_id AND l.session_id = s.session_id
       LEFT JOIN org_member m ON m.id = s.owner
       LEFT JOIN LATERAL (
         -- 대화에 적힌 마지막 소속(해제면 없음 #1867) · 한 번도 안 적혔으면 그 대화를 돌린 박스의 소속(convProjectIdSql).
         SELECT p.id AS project_id, p.name AS project_name
           FROM project p WHERE p.id = ${convProjectIdSql("$1")}
       ) proj ON true
      WHERE s.owner = $1 AND l.bytes > 0 AND s.parent_session_id IS NULL AND s.run_kind IS DISTINCT FROM 'task' ${wsClause}
      ORDER BY s.last_seen DESC
      LIMIT $2`,
    params);
  return withNamedLabels(r.rows.map(mapSessionRow), owner);
}

// ── 사람·에이전트가 **지은** 이름을 기록 행에도(#2251) ──────────────────────────
//  `name` 의 기본값은 대화 제목에서 유도한 자동 이름이다(mapSessionRow) — 그건 '아직 아무도 안 지었을 때'의 값이다.
//  누가 실제로 이름을 지었으면(label_source 가 human·agent) 그게 정본이고, 목록도 그걸 걸어야 한다.
//  안 그러면 박스가 정리돼 기록만 남는 순간 사람이 고쳐 둔 이름이 **첫 지시 자동 이름으로 되돌아간다**
//  (원준 신고 2026-08-28: "이름을 수도 없이 고쳤는데 계속 되돌아간다" 의 나머지 절반 — 앞 절반은 노드 rename 이
//   게이트웨이 DB 에 안 닿던 것, terminal/routes.ts).
//  ⚠ 왕복을 행 수에 비례시키지 않는다 — 대화 uuid 배열 하나로 한 번만 묻는다(#2234 의 교훈).
//  ⚠ **owner 로 잠근다** — 목록과 같은 소유자의 행만 본다(대화 uuid 가 겹쳐도 남의 이름이 실리지 않게).
//  ⚠ rule·id 출처는 일부러 무시한다 — 그건 이 목록이 title 에서 이미 같은 규칙으로 만들어 내는 값이다.
//  작업 일지(session-journal-store.ts)도 같은 한 벌을 쓴다(#4553) — 목록과 일지에서 같은 세션의 이름이 갈리지 않게.
export async function withNamedLabels<T extends { session_id: string; name: string | null }>(rows: T[], owner: string): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r.session_id).filter(Boolean))];
  if (!ids.length) return rows;
  try {
    const r = await itemsPool.query(
      `SELECT claude_session_id, label FROM org_session_state
        WHERE owner = $1 AND claude_session_id = ANY($2::text[])
          AND label_source IN ('human','agent') AND label IS NOT NULL AND btrim(label) <> ''`,
      [owner, ids]);
    if (!r.rows.length) return rows;
    const named = new Map<string, string>(r.rows.map((x) => [String(x.claude_session_id), String(x.label).trim()]));
    return rows.map((row) => { const n = named.get(row.session_id); return n ? { ...row, name: n } : row; });
  } catch (e) {
    //  이름 하나 때문에 목록을 못 주지는 않는다 — 못 읽으면 종전대로 자동 이름이 선다.
    console.warn("[v6] 세션 목록 지어진 이름 조회 실패(비치명):", (e as Error)?.message ?? e);
    return rows;
  }
}

// 프로젝트 세션 목록(#905 C1 슬⑤b) — 이 프로젝트에 **한 번이라도** 바인딩된 세션(시간구간 전체). 프로젝트 상세 탭용.
//  인가는 라우트에서(프로젝트 멤버). (node,session) 중복 제거 후 마지막활동 순.
/**
 * 이 프로젝트에 바인딩된 중앙 기록 세션 — **내가 볼 수 있는 것만**(#1876 S2).
 *
 * ⚠ 종전엔 «프로젝트 멤버면 그 프로젝트의 세션 기록 목록 전부» 였다. 라우트 게이트(isProjectMember)를
 *  통과한 사람에게 남의 세션 제목·시각이 통째로 나갔다 — 세션이 프라이빗이면 그 **존재와 제목**도
 *  프라이빗이어야 한다(D1). 그래서 술어를 목록·입장과 같은 축(소유자 + 명시 초대)으로 좁힌다.
 *
 * 초대는 박스 세션 축(`org_session_state.invites`)에 있고 이 표의 키는 대화 uuid 라, `org_session_conv`
 *  로 잇는다(양쪽 키 모두 대조 — 노드 세션·구 경로는 대화 uuid 가 곧 박스 id 인 경우가 있다).
 */
export async function listSessionsForProject(projectId: number, viewer: string, limit = 200): Promise<SessionListRow[]> {
  if (!projectId || !viewer) return [];
  const r = await itemsPool.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (s.node_id, s.session_id) ${SESSION_LIST_COLS}
         FROM session s
         JOIN session_project sp ON sp.session_id = s.session_id AND sp.project_id = $1
         JOIN session_log l ON l.node_id = s.node_id AND l.session_id = s.session_id
         LEFT JOIN org_member m ON m.id = s.owner
        WHERE l.bytes > 0 AND s.parent_session_id IS NULL
          AND (s.owner = $3 OR EXISTS(
                SELECT 1 FROM org_session_state st
                 WHERE (st.id = s.session_id
                        OR st.id IN (SELECT box_id FROM org_session_conv WHERE conv_uuid = s.session_id))
                   AND st.invites @> to_jsonb(ARRAY[$3::text])))
        ORDER BY s.node_id, s.session_id
     ) t ORDER BY t.last_seen DESC LIMIT $2`,
    [projectId, Math.min(Math.max(Number(limit) || 200, 1), 500), viewer]);
  return r.rows.map(mapSessionRow);
}

// 서브에이전트 목록(#905 C1 슬⑥) — 이 (부모)세션이 스폰한 서브에이전트 세션들. 대화록 아래 트리로 보여준다.
//  최상위 목록엔 안 나오고(부모의 parent_session_id IS NULL) 여기서만. 내용 있는(bytes>0) 것만, 시간순(오래된→최신).
export async function listSubagentsForSession(nodeId: string, parentSessionId: string, limit = 200): Promise<SessionListRow[]> {
  if (!parentSessionId) return [];
  const r = await itemsPool.query(
    `SELECT ${SESSION_LIST_COLS}
       FROM session s
       JOIN session_log l ON l.node_id = s.node_id AND l.session_id = s.session_id
       LEFT JOIN org_member m ON m.id = s.owner
      WHERE s.node_id = $1 AND s.parent_session_id = $2 AND l.bytes > 0
      ORDER BY s.first_seen ASC
      LIMIT $3`,
    [nodeId, parentSessionId, Math.min(Math.max(Number(limit) || 200, 1), 500)]);
  return r.rows.map(mapSessionRow);
}

// 보존 reap(설계 §5 ③) — retentionDays 지나도록 **손대지 않은**(updated_at 기준) 로그를 통째로 지운다.
//  · **세션 단위**로 지운다(청크만 부분삭제 금지 — offset 연속성이 깨져 회수가 구멍남). updated_at 은 마지막 append.
//  · retentionDays<=0 → 무제한(아무것도 안 지움). session 레코드는 **불멸**(로그·청크만 삭제, '있었다'는 남는다).
//  · 단일 문장(modifying CTE)이라 원자적 — 지운 세션의 청크만 정확히 함께 삭제(활성 세션의 옛 청크는 안 건드림).
export async function reapSessionLogs(retentionDays: number): Promise<{ logs: number; chunks: number }> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return { logs: 0, chunks: 0 };
  //  #5201 세션의 지식 찾기 기록도 이 보존기간을 넘기지 않는다(그 표 자체의 90일보다 짧을 때). 검색어는 대화에서 나온 글이다.
  await dataStores.brain(itemsPool).query(`DELETE FROM knowledge_search_log WHERE session_id IS NOT NULL AND ts < now() - ($1 * interval '1 day')`, [retentionDays]);
  const r = await dataStores.agents(itemsPool).query(
    `WITH reaped AS (
       DELETE FROM session_log WHERE updated_at < now() - ($1 * interval '1 day')
       RETURNING node_id, session_id
     ), delchunks AS (
       DELETE FROM session_log_chunk c USING reaped r
        WHERE c.node_id = r.node_id AND c.session_id = r.session_id
       RETURNING 1
     ), delmsgs AS (
       -- #4517 대화 검색 색인도 함께 — 남기면 보존기간이 지난 대화가 검색으로 읽힌다.
       DELETE FROM session_msg m USING reaped r
        WHERE m.node_id = r.node_id AND m.session_id = r.session_id
       RETURNING 1
     ), delcursor AS (
       DELETE FROM session_msg_cursor x USING reaped r
        WHERE x.node_id = r.node_id AND x.session_id = r.session_id
       RETURNING 1
     ), delcard AS (
       -- #4530 세션 요약 카드(대화에서 뽑은 글과 그 벡터)도 함께 — 남기면 지운 대화가 뜻 검색으로 걸린다.
       DELETE FROM session_card k USING reaped r
        WHERE k.node_id = r.node_id AND k.session_id = r.session_id
       RETURNING 1
     )
     -- delmsgs·delcursor·delcard 는 고르지 않아도 끝까지 돈다(WITH 안의 DELETE 는 늘 실행된다 — Postgres 규약).
     SELECT (SELECT count(*) FROM reaped)::int AS logs, (SELECT count(*) FROM delchunks)::int AS chunks`,
    [retentionDays]);
  return { logs: Number(r.rows[0]?.logs ?? 0), chunks: Number(r.rows[0]?.chunks ?? 0) };
}

// 개인 세션 기록 **완전 삭제**(#1850) — 소유자가 자기 세션 대화 전문을 중앙에서 남김없이 지운다.
//  ⚠ 보존 reap(위)과 목적이 다르다. reap 은 로그·청크만 지우고 `session` 레지스트리를 **불멸**로 남긴다
//   (그 세션이 '있었다'는 증언). 여기선 그 증언까지 지운다 — 근거 둘:
//    ① `session.title` 은 **첫 사람 발화에서 유도**한 값이다(firstUserPromptTitle). 개인정보를 지우겠다는
//       사람에게 "내용은 지웠지만 당신이 처음 뭐라고 말했는지는 목록에 남아 있다"는 삭제가 아니다.
//    ② 목록에 행이 남으면 사람은 안 지워졌다고 읽는다. '지웠다'가 화면에서 참이 되어야 한다(#1582 규약).
//  · 서브에이전트(parent_session_id=이 세션)의 대화록도 함께 지운다 — 같은 대화의 다른 절반이고,
//    부모만 지우면 그 내용이 고아로 남아 조회 표면에서 계속 읽힌다.
//  · session_project(프로젝트 귀속)도 함께 — 세션 행이 사라지면 남을 근거가 없다.
//  · **단일 트랜잭션** — 부분 삭제(내용은 지워졌는데 목록엔 남는 등)를 만들지 않는다. 실패하면 전부 롤백되고
//    호출자는 '안 지워졌다'를 사실대로 말할 수 있다.
//  · asked(#6827) — 화면이 물은 이름. 그 이름으로 찾다가 다른 이름의 기록을 지웠으면 둘 다 지운 것으로 적는다. 물은 이름을 두면 그 자리의
//    세션이 전문을 다시 올리고, 다른 이름에 남은 벌이 지운 대화 대신 화면에 나온다.
export async function purgeSessionLog(nodeId: string, sessionId: string, purgedBy = "", asked = nodeId): Promise<{ sessions: number; chunks: number; bytes: number; subagents: number }> {
  return withTx(async (client) => {
    // 지울 세션 = 이 세션 + 그 서브에이전트들(같은 노드). 한 번에 잡아 두고 그 목록으로만 지운다 —
    //  삭제 도중 새 서브에이전트가 끼어들어도 이 트랜잭션의 대상은 고정이다(재실행하면 그건 다음에 지워진다).
    const subs = await client.query(
      `SELECT session_id FROM session WHERE node_id=$1 AND parent_session_id=$2`, [nodeId, sessionId]);
    const ids = [sessionId, ...subs.rows.map((r) => String(r.session_id))];
    // 지운 양(사람에게 "얼마가 사라졌다"를 사실대로 말하기 위해) — 삭제 전에 잰다.
    const sz = await client.query(
      `SELECT COALESCE(SUM(bytes), 0)::bigint AS bytes FROM session_log WHERE node_id=$1 AND session_id = ANY($2)`,
      [nodeId, ids]);
    const chunks = await dataStores.agents(client).query(
      `DELETE FROM session_log_chunk WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    await dataStores.agents(client).query(`DELETE FROM session_log WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    // #4517 — 대화 검색 색인(사람 말·AI 말 사본)도 같은 트랜잭션에서. 남기면 지운 대화가 ⌘K 로 되살아난다.
    await dataStores.agents(client).query(`DELETE FROM session_msg WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    await dataStores.agents(client).query(`DELETE FROM session_msg_cursor WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    // #4530 — 세션 요약 카드(사람이 한 말을 모은 글과 그 벡터)도 같은 트랜잭션에서. 남기면 지운 대화가 뜻 검색으로 걸린다.
    await dataStores.agents(client).query(`DELETE FROM session_card WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    const sessions = await dataStores.agents(client).query(`DELETE FROM session WHERE node_id=$1 AND session_id = ANY($2)`, [nodeId, ids]);
    // session_project 는 (node 축이 없는) session_id 키다 — 같은 id 가 두 노드에 있으면 남은 쪽의 귀속까지
    //  지워질 수 있어, **다른 노드에 같은 session_id 가 남아 있지 않을 때만** 지운다.
    await dataStores.projects(client).query(
      `DELETE FROM session_project sp
        WHERE sp.session_id = ANY($1)
          AND NOT EXISTS (SELECT 1 FROM session s WHERE s.session_id = sp.session_id)`, [ids]);
    // #2233 — 대화 사슬(어느 박스가 이 대화를 돌렸나)도 함께 지운다. 남겨 두면 완전 삭제한 대화가 다른 세션
    //  화면의 사슬에 이름으로 남는다(내용은 이미 없지만, '있었다'는 사실 자체가 지우기로 한 것이다).
    // #5201 — 그 대화를 돌린 박스의 지식 찾기 기록(검색어)도. 그 표의 세션 칸은 대화가 아니라 박스라, 박스의 줄을 통째로 지운다(박스의 다른 대화 몫까지 지워져도 기록일 뿐이다).
    await dataStores.brain(client).query(`DELETE FROM knowledge_search_log WHERE session_id IN (SELECT box_id FROM org_session_conv WHERE conv_uuid = ANY($1))`, [ids]);
    // #6704 — 컴퓨터를 옮기거나 끊김에 대비해 둔 사본도. 대화 곁의 긴 도구 결과와 확정 지점이고, 파일 내용은 더 붙드는 것이 없으면 정리(gcBlobs)가 지운다.
    //  원문과 달라 따로 둔 옛 기록(box-driver syncLog 의 replaced:)도 같은 대화의 사본이다.
    //  배포 직후 이관이 끝나기 전에는 표가 없다 — 없는 표를 건드리면 이 삭제 전체가 되돌아간다.
    for (const t of ["org_execution_files", "org_execution_confirm"]) if ((await client.query("SELECT to_regclass($1) AS t", [t])).rows[0]?.t) await dataStores.agents(client).query(`DELETE FROM ${t} WHERE run_ref IN (SELECT box_id FROM org_session_conv WHERE conv_uuid = ANY($1))`, [ids]);
    for (const t of ["session_log_chunk", "session_log"]) await dataStores.agents(client).query(`DELETE FROM ${t} WHERE node_id LIKE 'replaced:%' AND session_id = ANY($1)`, [ids]);
    //  바깥 동작의 장부에는 명령의 앞부분이 남아 있다. 되풀이를 막는 지문은 두고 글만 지운다.
    if ((await client.query("SELECT to_regclass('org_execution_effect') AS t")).rows[0]?.t) await dataStores.agents(client).query(
      `UPDATE org_execution_effect SET label='' WHERE label <> '' AND run_ref IN (SELECT box_id FROM org_session_conv WHERE conv_uuid = ANY($1))`, [ids]);
    await dataStores.agents(client).query(`DELETE FROM org_session_conv WHERE conv_uuid = ANY($1)`, [ids]);
    // 묘비 — 이 좌표는 다시 받지 않는다. 없으면 워터마크가 0으로 돌아간 자리에 캡처 훅이 전문을 다시 올려
    //  지운 것이 부활한다(세션이 아직 살아 있을 때 특히). 서브에이전트 좌표도 각각 세운다(각자 append 대상이다).
    for (const at of new Set([nodeId, asked])) for (const id of ids) {
      // ⚠ ON CONFLICT 에 **제약 컬럼을 적지 않는다**. 이 배포의 PK 는 스키마 정의 그대로가 아니다 —
      //  멀티테넌시가 켜진 배포에선 부팅 마이그레이션(db/tenant-column.ts)이 모든 표에 tenant_id 를 붙이고
      //  PK 를 (tenant_id, …) 로 재작성한다. 컬럼을 적으면 그 배포에서 "매칭되는 제약이 없다"로 터지고
      //  (실측: 이 자리에서 500), 반대로 tenant_id 를 적으면 테넌시가 꺼진 배포에서 터진다.
      //  묘비는 **있기만 하면 되는** 표라 DO NOTHING 이면 충분하다 — 첫 삭제 시각을 덮을 이유도 없다.
      await dataStores.agents(client).query(
        `INSERT INTO session_purged(node_id, session_id, purged_by) VALUES($1,$2,$3)
           ON CONFLICT DO NOTHING`,
        [at, id, purgedBy || null]);
    }
    return {
      sessions: sessions.rowCount ?? 0,
      chunks: chunks.rowCount ?? 0,
      bytes: Number(sz.rows[0]?.bytes ?? 0),
      subagents: subs.rows.length,
    };
  });
}

// 이 좌표가 완전 삭제된 적 있나(#1850) — append·watermark 게이트가 재수집을 거부하는 근거.
//  ⚠ 조회는 (node, session) 정확일치. 묘비는 되살리지 않는다(복원 경로 없음 — 그게 '완전 삭제'의 뜻이다).
export async function isSessionPurged(nodeId: string, sessionId: string): Promise<boolean> {
  const r = await itemsPool.query(
    `SELECT 1 FROM session_purged WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  return r.rows.length > 0;
}
/** 어느 이름으로든 완전히 지운 적이 있는 대화인가(#6827). 이름을 모르고 온 기록을 받을지 정할 때만 쓴다. */
export async function isConversationPurged(sessionId: string): Promise<boolean> {
  return (await itemsPool.query("SELECT 1 FROM session_purged WHERE session_id=$1 LIMIT 1", [sessionId])).rows.length > 0;
}
