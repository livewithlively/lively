// 곁칸 상태(#6256) — 멤버별 «곁칸에 무엇을 열어 두었나»의 정본.
//
// ── 무엇이 문제였나 (상민님 2026-12-15) ─────────────────────────────────────────
//  «세션 곁칸에 열린 앱들이랑 그 앱 안에서 열린 탭들(웹 앱 안에 열린 탭들 등)이 공유가 안 돼서
//   내 맥미니에서 열었던 게 맥북에는 안 보이고 그럼»
//  곁칸에 어떤 앱 · 어떤 탭이 떠 있나(배치), 세션마다 켜 둔 탭, 웹 탭의 주소 · 뷰어 탭의 파일 · 지식 문서 탭의 문서는
//   #2460 때 «이 창의 사실»로 분류돼 브라우저(localStorage)에만 남았다 — «노트북에서 연 탭이 사무실 데스크톱에서
//   되살아나면 그게 더 이상하다». 그 판단은 쓰는 사람의 실제 쓰임과 반대였다: 같은 사람이 맥미니 · 맥북 · 데스크톱 앱 ·
//   브라우저를 오가며 **같은 세션을 이어서** 본다. 그래서 곁칸의 «무엇이 열려 있나»를 계정에 묶는다.
//  화면 크기에 딸린 것(곁칸 폭 · 높이 · 접힘 · 배율 · 머리 줄 높이)은 그 기기의 화면 사실이라 여전히 기기에 남긴다.
//
// ── 모양 — 저장소(store) × 항목(k) 한 행 ─────────────────────────────────────────
//  셸 개인화(member_shell_pref)는 멤버당 한 덩어리 + 저장소 단위 병합이다. 곁칸 상태는 그 모양으로 못 담는다:
//   · 값이 길다(웹 주소 · 파일 경로 · 배치 객체) — 셸 개인화의 값은 64자 상한이다.
//   · **두 기기가 동시에 서로 다른 항목을 고친다** — 맥미니가 세션 A 의 웹 주소를, 맥북이 세션 B 의 뷰어를 고친다.
//     저장소 단위로 덮으면 한쪽의 고침이 다른 쪽의 낡은 사본에 덮인다. 항목 한 행이면 각자 자기 행만 쓴다.
//  그래서 (member_id, store, k) 한 행에 값 하나(jsonb). 저장은 항목 단위 upsert/삭제, 조회는 멤버의 전부.
//
// ── 무엇을 받나 — 이 표가 저장 스키마의 정본이다 ───────────────────────────────────
//  PANE_STATE_STORES 에 없는 저장소 · 모양이 틀린 값 · 상한을 넘는 값은 **조용히 버리고 개수만 알린다**(dropped).
//  ⚠ 웹 주소는 http(s) 만 받는다. 이 값은 곁칸 웹 칸의 iframe src 로 그대로 실린다 — 이 표는 그 사람의 토큰이면 누구든
//   (그 사람의 AI 세션 포함) 쓸 수 있으므로, `javascript:` 같은 주소가 들어오면 라이블리 화면 안에서 실행되는 문이 된다.
//   화면(web/v2/pane-sync.ts)도 같은 자를 한 번 더 댄다 — 옛 서버 · 손으로 고친 행이 있어도 싣지 않는다.
//
//  감사 대상 아님(개인 UI 상태) · scope=null(인증만) — 셸 개인화와 같다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, q } from "../db/client.js";

/** 저장소 하나의 규격 — 항목 상한 · 키 모양 · 값 정리(못 받으면 null). */
interface PaneStoreSpec {
  /** 멤버당 이 저장소의 항목 상한 — 넘치면 **오래 안 쓴 것**(updated_at)부터 지운다. */
  max: number;
  /** 키 모양. 없으면 일반 키(아래 KEY_RE). */
  key?: RegExp;
  /** 값을 정리한다 — 못 받으면 null. */
  value: (v: unknown) => unknown | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** 제어문자 없는 한 줄 문자열인가. */
const CTRL = /[\u0000-\u001f\u007f]/;
const line = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max && !CTRL.test(v) ? v : null);
/** 값이 너무 큰가 — 직렬화한 길이로 잰다(배치 객체처럼 모양이 열린 값의 상한). */
const fits = (v: unknown, max: number): boolean => { try { return JSON.stringify(v).length <= max; } catch { return false; } };
/** 탭 열쇠(`web` · `web:2` · `editor:3` — web/lib/tab-key.ts) 목록. */
const tabList = (v: unknown, maxItems: number): string[] | null => {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) { const s = line(x, 64); if (s && !out.includes(s)) out.push(s); if (out.length >= maxItems) break; }
  return out;
};

/** 곁칸 웹 칸에 실어도 되는 주소인가 — http(s) 만(머리말 ⚠). 화면의 같은 자는 web/v2/pane-sync.ts safeWebUrl. */
export function isPaneWebUrl(v: unknown): v is string {
  const s = line(v, 4096);
  if (!s || !/^https?:\/\//i.test(s)) return false;
  try { const u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; }
}

/**
 * 받아 주는 저장소와 그 규격. **여기 없는 저장소는 조용히 버린다** — 화면이 무엇을 보내든 이 표가 정본이다.
 *  화면 쪽 짝은 web/v2/pane-sync.ts 의 `PANE_SYNC_STORES` — 둘의 이름 집합이 같은지는 src/v6/pane-state.test.ts 가 잠근다.
 */
export const PANE_STATE_STORES: Readonly<Record<string, PaneStoreSpec>> = {
  //  프로젝트마다 곁칸 · 가운데 · 아래 칸에 떠 있는 탭(web/v2/panes.ts Layout). 키 `p:<프로젝트 id>` · 마지막으로 쓴 것 `last` ·
  //   한 번만 하는 이관 표식 `seeded`. 값은 화면이 방어적으로 다시 읽는다(parseLayout) — 여기선 객체인지와 크기만 본다.
  layout: { max: 400, key: /^(?:p:\d{1,12}|last|seeded)$/, value: (v) => (isObj(v) && fits(v, 16_000) ? v : null) },
  //  세션마다 마지막으로 켜 둔 탭(칸 → 탭 열쇠). 키 = 세션 id(없으면 p<프로젝트 id>).
  act: {
    max: 1000,
    value: (v) => {
      if (!isObj(v)) return null;
      const out: Record<string, string> = {};
      for (const z of ["main", "side", "bottom"]) { const s = line(v[z], 64); if (s) out[z] = s; }
      return Object.keys(out).length ? out : null;
    },
  },
  //  웹 탭의 주소 — 키 = 세션 id(+ `#n` 둘째 탭부터). http(s) 만.
  web: { max: 2000, value: (v) => (isPaneWebUrl(v) ? v : null) },
  //  뷰어 탭이 펴 둔 파일(프로젝트 공유 폴더 기준 경로) — 키는 웹 탭과 같은 규칙.
  viewer: { max: 2000, value: (v) => line(v, 2048) },
  //  세션마다 열어 둔 뷰어 탭 목록(#5577) — 키 = 세션 id.
  viewers: { max: 1000, value: (v) => tabList(v, 100) },
  //  지식 문서 탭이 펴 둔 문서 — 키 `<프로젝트 id>:<탭 열쇠>` · 값 { n: 지식 이름, t?: 마지막으로 본 제목 }.
  kdoc: {
    max: 2000,
    key: /^\d{1,12}:[A-Za-z0-9_:#-]{1,64}$/,   // = KDOC_KEY_RE(아래) — 화면의 같은 자는 web/lib/pane-sync-merge.ts KDOC_KEY_OK
    value: (v) => {
      if (!isObj(v)) return null;
      const n = line(v.n, 200);
      if (!n) return null;
      const t = line(v.t, 300);
      return t ? { n, t } : { n };
    },
  },
  //  사람이 더한 기본 앱(#5319 — 곁칸에 늘 열려 있는 앱). 키는 `list` 하나.
  apps: { max: 1, key: /^list$/, value: (v) => tabList(v, 40) },
};

/** 일반 키 — 세션 id · 슬롯 키(`<세션>#2`) · `p<프로젝트 id>`. 공백 · 제어문자 · 따옴표 · 꺾쇠 · 역슬래시는 받지 않는다
 *  (세션 id 의 모양은 박스 id · 대화 uuid · 노드 접두 등 여럿이라 좁게 잡지 않는다 — 키는 조회 열쇠로만 쓰인다).
 *  화면의 같은 자는 web/lib/pane-sync-merge.ts KEY_OK — 글자까지 같은지 pane-state.test.ts C2 가 잰다. */
export const KEY_RE = /^[^\s\p{Cc}<>"'`\\]{1,200}$/u;
/** 지식 문서 탭 키 `<프로젝트 id>:<탭 열쇠>`. */
export const KDOC_KEY_RE = PANE_STATE_STORES.kdoc.key!;

/** 저장소 → 키 → 값. */
export type PaneEntries = Record<string, Record<string, unknown>>;
/** 저장 요청 — set 은 넣거나 바꿀 항목, del 은 지울 항목. */
export interface PanePatch { set: PaneEntries; del: Record<string, string[]> }
/** 정리가 버린 개수(저장소 → 개수) — 값은 싣지 않는다. */
export type PaneDropped = Record<string, number>;

/** 항목 하나를 받을까 — 저장소 · 키 · 값 모두 규격에 맞을 때만. */
function acceptEntry(store: string, k: unknown, v: unknown): { k: string; v: unknown } | null {
  const spec = PANE_STATE_STORES[store];
  if (!spec || typeof k !== "string") return null;
  if (!(spec.key ?? KEY_RE).test(k)) return null;
  const clean = spec.value(v);
  return clean === null || clean === undefined ? null : { k, v: clean };
}

/**
 * 저장 요청을 정리한다(순수) — 허용목록 밖 저장소 · 규격 밖 항목을 버리고 무엇을 버렸는지 센다.
 *  같은 항목이 set 과 del 에 함께 있으면 set 이 이긴다(지우고 다시 넣은 것과 같다).
 */
export function normalizePanePatch(input: unknown): { patch: PanePatch; dropped: PaneDropped } {
  const src = isObj(input) ? input : {};
  const set: PaneEntries = {};
  const del: Record<string, string[]> = {};
  const dropped: PaneDropped = {};
  const bump = (s: string): void => { dropped[s] = (dropped[s] ?? 0) + 1; };
  const setIn = isObj(src.set) ? src.set : {};
  for (const [store, entries] of Object.entries(setIn)) {
    if (!PANE_STATE_STORES[store]) { bump(store); continue; }
    if (!isObj(entries)) { bump(store); continue; }
    for (const [k, v] of Object.entries(entries)) {
      const e = acceptEntry(store, k, v);
      if (!e) { bump(store); continue; }
      (set[store] ??= {})[e.k] = e.v;
    }
  }
  const delIn = isObj(src.del) ? src.del : {};
  for (const [store, keys] of Object.entries(delIn)) {
    const spec = PANE_STATE_STORES[store];
    if (!spec || !Array.isArray(keys)) { bump(store); continue; }
    for (const k of keys) {
      if (typeof k !== "string" || !(spec.key ?? KEY_RE).test(k)) { bump(store); continue; }
      if (set[store] && k in set[store]) continue;
      const list = (del[store] ??= []);
      if (!list.includes(k)) list.push(k);
    }
  }
  return { patch: { set, del }, dropped };
}

/** 저장된 행 → 화면에 돌려줄 값(순수). 읽을 때도 같은 자를 댄다 — 옛 판 · 손으로 고친 행이 규격 밖이면 싣지 않는다. */
export function entriesFromRows(rows: ReadonlyArray<{ store: string; k: string; v: unknown }>): PaneEntries {
  const out: PaneEntries = {};
  for (const r of rows) {
    const e = acceptEntry(r.store, r.k, r.v);
    if (e) (out[r.store] ??= {})[e.k] = e.v;
  }
  return out;
}

export interface PaneState {
  /** 저장소 → 키 → 값. 저장소 안의 키는 **오래 안 쓴 것부터** 늘어선다(화면의 상한이 오래된 것부터 접는 순서와 같다). */
  entries: PaneEntries;
  /** 이 멤버가 저장한 적이 있나 — 화면의 첫 이관(이 기기의 기억 → 서버) 판단. */
  saved: boolean;
}

/** 이 멤버의 곁칸 상태 전부.
 *  ⚠ 응답에 시각 같은 «매번 다른 값»을 싣지 않는다 — 화면은 창이 다시 보일 때마다 이걸 묻는데(조건부 다시 받기 · ETag),
 *   바뀐 게 없으면 본문 없는 304 로 끝나야 한다(web/lib/net.ts #4989). */
export async function getPaneState(memberId: string): Promise<PaneState> {
  if (!memberId) return { entries: {}, saved: false };
  const rows = await q(itemsPool, `SELECT store, k, v FROM member_pane_state WHERE member_id = $1 ORDER BY updated_at, store, k`, [memberId]);
  return { entries: entriesFromRows(rows as Array<{ store: string; k: string; v: unknown }>), saved: rows.length > 0 };
}

export interface PanePatchResult {
  ok: true;
  /** 저장이 끝난 시각(서버 ms) — 다른 기기에 미는 «바뀌었다» 사건에 같은 값이 실린다. 커밋 **뒤에** 찍는다. */
  rev: number;
  /** 넣거나 바꾼 항목 수 · 지운 항목 수 · 상한으로 접은 항목 수. */
  set: number;
  deleted: number;
  pruned: number;
  dropped?: PaneDropped;
}

/**
 * 항목 단위 저장 — set 은 upsert, del 은 삭제. 한 트랜잭션이다(반만 적힌 배치가 남지 않게).
 *  넘친 저장소는 **오래 안 쓴 항목부터** 접는다(이번에 건드린 저장소만 — 매 저장마다 전부 세지 않는다).
 */
/** 세션마다 적는 곁칸 저장소 — 열쇠가 세션 id(켜 둔 탭 act · 열어 둔 뷰어 탭 viewers) 또는 `<세션 id>` · `<세션 id>#n`(웹 주소 web · 뷰어 파일 viewer)다. */
export const SESSION_PANE_STORES: readonly string[] = ["act", "web", "viewer", "viewers"];

/**
 * #6256 후속(상민님 2026-12-15 «회수된 세션이 새 id로 이어질 때 곁칸 기억(웹 주소 등)을 함께 옮기는 수정도 해») —
 *  세션이 **새 id 로** 이어졌다(복원의 노드 · 강제 · 스위치 꺼짐 갈래, 끊긴 복원 이어 붙이기): 옛 id 에 적힌 곁칸 기억을 새 id 로 복사한다.
 *  안 하면 탭 목록(프로젝트마다)은 남는데 주소 · 파일(세션마다)은 옛 id 에 묶여, 이어진 세션의 웹 탭이 빈 페이지로 선다.
 *  · 그 세션을 본 **모든 사람**의 것을 옮긴다 — 곁칸 기억은 사람마다 따로라, 함께 보던 사람도 이어진 세션에서 같은 칸을 본다.
 *  · 새 id 에 이미 적힌 항목은 덮지 않는다(그 사이 이어진 세션에서 사람이 고친 것).
 *  · 옛 항목은 남긴다 — 옛 id 를 든 창 · 다른 기기가 아직 그걸 보고 있을 수 있다. 저장소 상한이 오래된 것부터 걷는다(아래에서도 한 번 접는다).
 *  · 열쇠는 같은 자(KEY_RE · 200자)를 지킨다 — 넘치는 열쇠는 옮기지 않는다.
 *  돌려주는 값: 옮긴 사람들과 줄 수 — 부르는 쪽이 그 사람들에게 «바뀌었다» 사건을 민다(열린 화면이 곧바로 받아 가게).
 */
export async function carryPaneStateToSession(oldId: string, newId: string): Promise<{ members: string[]; copied: number }> {
  if (!oldId || !newId || oldId === newId || !KEY_RE.test(oldId) || !KEY_RE.test(newId)) return { members: [], copied: 0 };
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    const r = await dataStores.shell(client).query(
      `INSERT INTO member_pane_state(member_id, store, k, v, updated_at)
         SELECT member_id, store, $2 || substr(k, length($1) + 1), v, now() FROM member_pane_state
          WHERE store = ANY($3::text[]) AND (k = $1 OR left(k, length($1) + 1) = $1 || '#')
            AND length($2) + length(k) - length($1) <= 200
       ON CONFLICT (tenant_id, member_id, store, k) DO NOTHING
       RETURNING member_id, store`,
      [oldId, newId, [...SESSION_PANE_STORES]]);
    const rows = r.rows as Array<{ member_id: string; store: string }>;
    const pairs = new Map<string, { member: string; store: string }>();
    for (const x of rows) pairs.set(`${x.member_id}\u0000${x.store}`, { member: x.member_id, store: x.store });
    for (const { member, store } of pairs.values()) {
      const max = PANE_STATE_STORES[store]?.max ?? 0;
      if (!max) continue;
      await dataStores.shell(client).query(
        `DELETE FROM member_pane_state WHERE member_id = $1 AND store = $2 AND k IN (
           SELECT k FROM member_pane_state WHERE member_id = $1 AND store = $2 ORDER BY updated_at DESC, k OFFSET $3)`,
        [member, store, max]);
    }
    await client.query("COMMIT");
    return { members: [...new Set(rows.map((x) => x.member_id))], copied: rows.length };
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* 연결이 이미 끊겼다 */ }
    throw e;
  } finally {
    client.release();
  }
}

export async function patchPaneState(memberId: string, input: unknown): Promise<PanePatchResult> {
  if (!memberId) throw new Error("no member");
  const { patch, dropped } = normalizePanePatch(input);
  const rows: Array<{ store: string; k: string; v: unknown }> = [];
  for (const [store, entries] of Object.entries(patch.set)) for (const [k, v] of Object.entries(entries)) rows.push({ store, k, v });
  const dels: Array<{ store: string; k: string }> = [];
  for (const [store, keys] of Object.entries(patch.del)) for (const k of keys) dels.push({ store, k });
  const touched = [...new Set([...rows.map((r) => r.store), ...dels.map((d) => d.store)])];
  let set = 0, deleted = 0, pruned = 0;
  if (rows.length || dels.length) {
    const client = await itemsPool.connect();
    try {
      await client.query("BEGIN");
      if (rows.length) {
        const r = await dataStores.shell(client).query(
          `INSERT INTO member_pane_state(member_id, store, k, v, updated_at)
             SELECT $1, x.store, x.k, x.v, now() FROM jsonb_to_recordset($2::jsonb) AS x(store text, k text, v jsonb)
           ON CONFLICT (tenant_id, member_id, store, k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()`,
          [memberId, JSON.stringify(rows)]);
        set = r.rowCount ?? rows.length;
      }
      if (dels.length) {
        const r = await dataStores.shell(client).query(
          `DELETE FROM member_pane_state t USING jsonb_to_recordset($2::jsonb) AS x(store text, k text)
            WHERE t.member_id = $1 AND t.store = x.store AND t.k = x.k`,
          [memberId, JSON.stringify(dels)]);
        deleted = r.rowCount ?? 0;
      }
      for (const store of touched) {
        const max = PANE_STATE_STORES[store]?.max ?? 0;
        if (!max) continue;
        const r = await dataStores.shell(client).query(
          `DELETE FROM member_pane_state WHERE member_id = $1 AND store = $2 AND k IN (
             SELECT k FROM member_pane_state WHERE member_id = $1 AND store = $2 ORDER BY updated_at DESC, k OFFSET $3)`,
          [memberId, store, max]);
        pruned += r.rowCount ?? 0;
      }
      await client.query("COMMIT");
    } catch (e) {
      try { await client.query("ROLLBACK"); } catch { /* 연결이 이미 끊겼다 */ }
      throw e;
    } finally {
      client.release();
    }
  }
  const rev = Date.now();
  const n = Object.values(dropped).reduce((a, b) => a + b, 0);
  if (n) console.warn(`[pane-state] ${memberId}: 규격 밖이라 버림 ${JSON.stringify(dropped)}`);
  return { ok: true, rev, set, deleted, pruned, ...(n ? { dropped } : {}) };
}
