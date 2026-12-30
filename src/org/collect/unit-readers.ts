// 인증 후보 줄(#5999) — **단위 관리 수집기**(인증 하나에 수집기 하나)가 수집 단위 표와 만나는 자리.
//
//  ── 왜 ──
//  구성원 토큰으로 모으는 수집기는 늘 «그 사람이 볼 수 있는 범위» 만 읽는다. 그래서 앱마다 수집기를 하나만 두면(종전)
//   ① 다른 구성원만 볼 수 있는 그릇(저장소·폴더·팀)은 빠지고 ② 토큰 주인만 볼 수 있는 것까지 모여 전원에게 열렸다.
//  여기서는 인증마다 수집기를 따로 두고(구성원마다 하나), 단위 표가 «단위마다 누가 읽나» 를 하나로 정한다:
//   · 목록 — 그 수집기의 토큰으로 «무엇이 보이나» 를 훑어 단위 · 후보 줄(collect_unit_reader) · 볼 수 있는 사람을 올린다.
//   · 담당 — 단위마다 켜져 있고 끊기지 않은 첫 수집기(unit-plan.planUnit). 그 수집기만 그 단위를 읽는다(겹쳐 읽지 않는다).
//   · 저장 — 수집기가 넣는 자료를 단위에 잇고, 단위의 공개범위(나만 · 볼 수 있는 사람만 · 모두)대로 연다.
//
//  ── 읽은 위치 ──
//  수집기의 읽은 위치(connector_state)는 수집기마다 하나다. 그래서 담당이 바뀐 단위는 그 단위만 «단위의 읽은 위치» 부터 따로
//   한 번 읽는다(connectors/unit-scope.ts 가 판을 나눈다). 누가 마지막으로 읽었나는 collect_unit.read_by 가 말한다 —
//   지금 수집기가 아니면 새로 맡은 단위다. 실행이 성공하면 맡은 단위 전부에 «여기까지 읽었다» 를 적는다(markCollectorRead).
//
//  ── 볼 수 있는 사람 ──
//  구성원 토큰 수집기가 단위를 봤으면 그 토큰 주인은 그 단위의 확인된 볼 수 있는 사람이다(via 'collector' · ai=false —
//   AI 계정 후보 줄에는 서지 않는다). 조직 토큰(봇 등)은 «읽을 수 있다» 만 증명하고 누가 보는지는 말하지 못한다 —
//   그래서 조직 토큰 수집기가 넣은 자료는 종전대로 수집기 쪽 정책(조직 공개범위 정책)만 따른다.
import { dataStores } from "../../db/data-stores.js";
import type pg from "pg";
import { itemsPool } from "../../db/client.js";
import type { RawItem } from "../../items/store.js";
import type { SourceMirrorHook } from "../../v6/mirror/mirror-source.js";
import type { WriteCtx } from "../../v6/content-audit.js";
import { normalizeExternalInstance } from "../ingest/external-identity.js";
import {
  CONTAINER_KIND, UnitError, applySourceAudience, loadUnits, normalizeAppKey, planUnits, syncUnitAudience,
} from "./unit-store.js";
import { MAIL_APPS, canonicalCoord, collectorDefaultVisibility, normalizeListing, type UnitKind } from "./unit-plan.js";

export interface CollectorListingInput {
  collector_id: number;
  app: string;
  instance?: string | null;
  /** 그 수집기의 토큰 주인 — 구성원 토큰이면 그 사람(볼 수 있는 사람으로 확인된다) · 조직 토큰이면 null. */
  member: string | null;
  items: ReadonlyArray<{ ref?: unknown; name?: unknown; kind?: unknown }>;
  /**
   * 이 앱·인스턴스에서 이 토큰이 볼 수 있는 것 **전부**인가 — 그렇다면 목록에 없는 단위에서 이 수집기(와 그 주인)를 뺀다.
   *  보이는 것이 하나도 없으면(items·also_visible 모두 빔) 무시한다 — 빈 답은 «다 빠졌다» 보다 «못 읽었다» 일 때가 많다.
   */
  complete?: boolean;
  /**
   * 보이지만 이 수집기가 읽지 않기로 한 그릇의 ref(사람이 수집기 설정에서 범위를 좁힘). 이 수집기는 그 단위의 후보 줄에서 빠지지만
   *  주인은 볼 수 있는 사람으로 남는다 — 범위를 좁혔다고 이미 모인 자료를 못 보게 되면 안 된다(원래 앱에서는 여전히 본다).
   */
  also_visible?: readonly string[];
  /**
   * 그 토큰으로 «무엇이 보이나» 를 훑은 목록인가 — true 면 이 수집기를 «목록을 올리는 수집기» 로 적는다(org_collector.unit_listed_at).
   *  그 뒤로 이 수집기는 후보 줄에 있는 단위만 읽을 수 있는 것으로 본다. 읽은 글 한 건으로 단위를 올리는 것(자료 훅)은 false 다.
   */
  authoritative?: boolean;
}
export interface CollectorListingResult {
  created: number; readers_added: number; viewers_added: number; left: number; audience_changed: number; unit_ids: number[];
}

const LISTING_ACTOR = "system:collector-listing";

/**
 * 사람이 손대지 않은 옛 수집기 단위 — 이관(syncCollectorUnits)이 종류별 첫 제안으로 «볼 수 있는 사람만» 을 적어 둔 채 그대로인 것.
 *  그 값은 지금까지 수집기 자료에 쓰인 적이 없다(수집기 자료는 수집기 쪽 정책 — 기본 열림). 새 구조가 그 값을 그대로 쓰면
 *  잘 돌던 워크스페이스에서 새로 모이는 자료가 갑자기 잠긴다. 그래서 이 단위는 토큰 수집기의 기본(모두)으로 다시 정한다.
 *  ⚠ 이 단위가 공개범위를 정하는 자료가 하나라도 있으면(수집기가 끊겨 구성원 AI 계정이 이어 모은 자료) 건드리지 않는다 —
 *   넓히면 이미 잠겨 있던 자료가 소급해 열린다. 사람이 정한 단위(updated_by 가 사람)도 건드리지 않는다.
 */
const UNTOUCHED = `(collect_unit.route IN ('lively_collector','liv_direct') AND collect_unit.visibility = 'viewers'
  AND collect_unit.updated_by LIKE 'system:%'
  AND NOT EXISTS (SELECT 1 FROM collect_unit_source us WHERE us.unit_id = collect_unit.id AND us.audience))`;

/**
 * 수집기 한 대가 제 토큰으로 본 «무엇이 있나» 를 표에 반영한다(멱등).
 *  · 새 단위는 곧바로 «수집 중(active)» · 수집기 경로로 생긴다 — 연결하고 켠 것이 곧 «보이는 것을 모은다» 는 뜻이다.
 *    사람이 «모으지 않기(excluded)» 로 둔 단위는 그대로 둔다. AI 계정 목록이 먼저 올려 둔 후보 단위는 수집 중으로 올린다(수집기 1순위).
 *  · 공개범위는 처음 생길 때만 정한다 — **기본은 모두**(unit-plan.collectorDefaultVisibility: 메일함·DM 만 나만 · 비공개 채널만
 *    볼 수 있는 사람만). 이미 있는 단위는 그대로 — 사람이 손대지 않은 옛 이관 단위만 같은 기본으로 다시 정한다(UNTOUCHED).
 *  · 수집기는 그 단위의 인증 후보 줄에 선다(확인됨). 구성원 토큰이면 주인이 확인된 볼 수 있는 사람이 된다.
 *  · complete 면 목록에 없는 단위에서 이 수집기를 빼고, 주인이 수집기로만 확인됐던 단위에서는 주인도 뺀다(더는 못 본다).
 */
export async function recordCollectorListing(input: CollectorListingInput, ctx?: WriteCtx): Promise<CollectorListingResult> {
  const collectorId = Number(input.collector_id);
  if (!Number.isInteger(collectorId) || collectorId <= 0) throw new UnitError(400, "수집기 id 가 없습니다");
  const app = normalizeAppKey(input.app);
  const instance = canonicalCoord(app, String(input.instance ?? "").slice(0, 200), "x").instance;
  const member = input.member ? String(input.member).trim() || null : null;
  const byRef = new Map<string, { ref: string; name: string | null; kind: UnitKind }>();
  for (const it of normalizeListing(input.items ?? [])) {
    const ref = canonicalCoord(app, instance, it.ref).ref;
    if (ref && !byRef.has(ref)) byRef.set(ref, { ...it, ref });
  }
  //  잠금 순서를 정렬로 고정한다 — 겹치는 목록 둘(같은 앱의 두 수집기)이 교착하지 않게.
  const items = [...byRef.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  const res: CollectorListingResult = { created: 0, readers_added: 0, viewers_added: 0, left: 0, audience_changed: 0, unit_ids: [] };
  const alsoVisible = [...new Set((input.also_visible ?? []).map((r) => canonicalCoord(app, instance, r).ref).filter(Boolean))];
  const complete = !!input.complete && (items.length > 0 || alsoVisible.length > 0);
  const run = async (): Promise<void> => {
    const client = await itemsPool.connect();
    const touched = new Set<number>();
    try {
      await client.query("BEGIN");
      for (const it of items) {
        const kind: UnitKind = MAIL_APPS.has(app) ? "mailbox" : it.kind;
        const first = collectorDefaultVisibility(kind, app);
        const vis = first === "me" && !member ? "viewers" : first;
        const up = await dataStores.brain(client).query(
          `INSERT INTO collect_unit(app, instance, ref, kind, name, route, collector_id, state, visibility, owner_member, updated_by)
           VALUES($1,$2,$3,$4,$5,'lively_collector',$6,'active',$7,$8,$9)
           ON CONFLICT (tenant_id, app, instance, ref) DO UPDATE SET
              route = CASE WHEN collect_unit.route = 'member_ai' THEN 'lively_collector' ELSE collect_unit.route END,
              collector_id = COALESCE(collect_unit.collector_id, EXCLUDED.collector_id),
              state = CASE WHEN collect_unit.state = 'candidate' THEN 'active' ELSE collect_unit.state END,
              name = COALESCE(collect_unit.name, EXCLUDED.name),
              kind = CASE WHEN collect_unit.kind = 'other' THEN EXCLUDED.kind ELSE collect_unit.kind END,
              visibility = CASE WHEN ${UNTOUCHED} THEN EXCLUDED.visibility ELSE collect_unit.visibility END,
              owner_member = CASE WHEN ${UNTOUCHED} THEN EXCLUDED.owner_member ELSE collect_unit.owner_member END
           RETURNING id, (xmax = 0) AS created`,
          [app, instance, it.ref, kind, it.name, collectorId, vis, vis === "me" ? member : null, LISTING_ACTOR]);
        const id = Number(up.rows[0].id);
        res.unit_ids.push(id);
        if (up.rows[0].created) res.created++;
        const rd = await dataStores.brain(client).query(
          `INSERT INTO collect_unit_reader(unit_id, collector_id, verified_at) VALUES($1,$2,now())
           ON CONFLICT (unit_id, collector_id) DO UPDATE SET seen_at = now(),
              verified_at = COALESCE(collect_unit_reader.verified_at, EXCLUDED.verified_at)
           RETURNING (xmax = 0) AS added`, [id, collectorId]);
        if (rd.rows[0].added) res.readers_added++;
        if (member) {
          const ins = await dataStores.brain(client).query(
            `INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at, ai)
             VALUES($1, $2, COALESCE((SELECT max(priority) FROM collect_unit_member WHERE unit_id=$1), 0) + 10, 'collector', now(), false)
             ON CONFLICT (unit_id, member_id) DO NOTHING RETURNING 1`, [id, member]);
          let fresh = ins.rows.length > 0;
          if (!fresh) {
            //  이미 있던 사람(AI 계정 목록 · 본인 신고) — 토큰으로 실제로 봤으니 확인됨으로 올린다. AI 후보 여부(ai)는 건드리지 않는다.
            const upd = await dataStores.brain(client).query(
              `UPDATE collect_unit_member SET seen_at = now(), verified_at = COALESCE(verified_at, now())
                WHERE unit_id = $1 AND member_id = $2 RETURNING (verified_at = now()) AS just`, [id, member]);
            fresh = upd.rows[0]?.just === true;
          }
          if (fresh) { res.viewers_added++; touched.add(id); }
        }
      }
      if (complete) {
        const refs = items.map((i) => i.ref);
        //  빠질 단위의 행을 먼저 잡는다(FOR UPDATE · id 순) — 진행 중인 저장(FOR SHARE)이 옛 구성원으로 계산한 대상이 뒤에 커밋되지 않게.
        await client.query(
          `SELECT u.id FROM collect_unit u JOIN collect_unit_reader r ON r.unit_id = u.id
            WHERE r.collector_id = $1 AND u.app = $2 AND u.instance = $3 AND NOT (u.ref = ANY($4::text[]))
            ORDER BY u.id FOR UPDATE OF u`, [collectorId, app, instance, refs]);
        const gone = await dataStores.brain(client).query(
          `DELETE FROM collect_unit_reader r USING collect_unit u
            WHERE r.unit_id = u.id AND r.collector_id = $1 AND u.app = $2 AND u.instance = $3 AND NOT (u.ref = ANY($4::text[]))
          RETURNING r.unit_id`, [collectorId, app, instance, refs]);
        res.left = gone.rows.length;
        if (member) {
          //  주인은 «더는 보이지 않는» 단위에서만 뺀다 — 읽지 않기로 했을 뿐 여전히 보이는 것(also_visible)에서는 남는다.
          const seen = [...refs, ...alsoVisible];
          await client.query(
            `SELECT u.id FROM collect_unit u JOIN collect_unit_member m ON m.unit_id = u.id
              WHERE m.member_id = $1 AND m.via = 'collector' AND u.app = $2 AND u.instance = $3 AND NOT (u.ref = ANY($4::text[]))
              ORDER BY u.id FOR UPDATE OF u`, [member, app, instance, seen]);
          const left = await dataStores.brain(client).query(
            `DELETE FROM collect_unit_member m USING collect_unit u
              WHERE m.unit_id = u.id AND m.member_id = $1 AND m.via = 'collector' AND u.app = $2 AND u.instance = $3
                AND NOT (u.ref = ANY($4::text[]))
            RETURNING m.unit_id, m.verified_at`, [member, app, instance, seen]);
          for (const r of left.rows as any[]) if (r.verified_at != null) touched.add(Number(r.unit_id));
        }
      }
      if (input.authoritative) await dataStores.brain(client).query(`UPDATE org_collector SET unit_listed_at = now() WHERE id = $1`, [collectorId]);
      res.audience_changed = await syncUnitAudience(client, [...touched], ctx);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  try { await run(); }
  catch (e) {
    if ((e as { code?: string })?.code !== "40P01") throw e;
    //  교착(다른 목록과 겹친 행) — 정렬로 드물지만 한 번 더 한다(목록 반영은 멱등이다).
    Object.assign(res, { created: 0, readers_added: 0, viewers_added: 0, left: 0, audience_changed: 0, unit_ids: [] });
    await run();
  }
  return res;
}

export interface CollectorUnit {
  id: number; app: string; instance: string; ref: string; name: string | null; kind: UnitKind;
  /** 이 단위를 어디까지 읽었나 — 마지막으로 읽은 쪽이 적은 시각 · 그 단위에서 본 가장 늦은 글. */
  read_at: string | null; last_item_at: string | null;
  /** 마지막으로 읽은 쪽이 이 수집기인가 — false 면 새로 맡은 단위다(그 단위만 단위의 읽은 위치부터 따로 읽는다). */
  mine: boolean;
}

/** 이 수집기가 **지금** 읽어야 할 단위 — 수집 중이고, 이 수집기가 후보 줄에 있고, 담당 판정이 이 수집기인 것. */
export async function collectorAssignedUnits(collectorId: number, now = Date.now()): Promise<CollectorUnit[]> {
  const units = await loadUnits(itemsPool,
    `u.state = 'active' AND EXISTS (SELECT 1 FROM collect_unit_reader x WHERE x.unit_id = u.id AND x.collector_id = $1)`, [collectorId]);
  if (!units.length) return [];
  const { plans } = await planUnits(units, itemsPool, now);
  const me = `collector:${collectorId}`;
  const assigned = units.filter((u) => {
    const a = plans.get(u.id)?.assignee;
    return a?.kind === "collector" && a.collector_id === collectorId;
  });
  //  «내가 읽던 단위» = 마지막으로 읽은 쪽이 나이고, **내 마지막 성공 실행까지** 읽은 단위다. 마지막으로 읽은 쪽이 나여도
  //   그 뒤 한동안 내 몫이 아니었던 단위(다른 수집기가 맡았다가 한 번도 못 읽고 돌아옴 · 사람이 뺐다가 되돌림 · 범위를 좁혔다 넓힘)는
  //   읽은 시각이 내 마지막 성공 실행보다 이르다 — 그 사이 내 읽은 위치는 다른 단위의 글로 앞서 갔으므로, 그 위치부터 읽으면
  //   그 구간이 영영 빠진다(격리 리뷰 2026-12-10 B2). 비교는 DB 에서 한다(JS Date 는 마이크로초를 자른다).
  const fresh = new Set<number>(assigned.length ? (await itemsPool.query(
    `SELECT u.id FROM collect_unit u JOIN org_collector c ON c.id = $1
      WHERE u.id = ANY($2::int[]) AND u.read_by = $3 AND (c.unit_read_at IS NULL OR u.read_at >= c.unit_read_at)`,
    [collectorId, assigned.map((u) => u.id), me])).rows.map((r: { id: number }) => Number(r.id)) : []);
  return assigned.map((u) => ({
    id: u.id, app: u.app, instance: u.instance, ref: u.ref, name: u.name, kind: u.kind,
    read_at: u.read_at, last_item_at: u.last_item_at, mine: fresh.has(u.id),
  }));
}

/**
 * 새로 맡은 단위를 어디부터 읽나(순수) — 앞서 읽은 쪽이 남긴 위치 중 **더 이른 쪽**(읽은 시각 · 가장 늦은 글)부터.
 *  하나라도 위치가 없는 단위가 있으면 null(처음부터 — 수집기 설정의 시작일이 하한이 된다). 겹쳐 읽어도 자료는 좌표로 합쳐진다.
 *  ⚠ 읽은 시각만 믿지 않는 까닭: AI 계정이 읽던 단위의 읽은 시각은 «그 판이 돈 때» 라 실제로 읽은 끝보다 늦을 수 있다.
 */
export function takeoverSince(units: ReadonlyArray<Pick<CollectorUnit, "read_at" | "last_item_at">>): string | null {
  let min = Number.POSITIVE_INFINITY;
  for (const u of units) {
    const ts = [u.read_at, u.last_item_at].map((v) => (v ? Date.parse(v) : NaN)).filter((n) => Number.isFinite(n));
    if (!ts.length) return null;
    min = Math.min(min, ...ts);
  }
  return Number.isFinite(min) ? new Date(min).toISOString() : null;
}

/**
 * 실행이 성공한 뒤 — 맡은 단위 전부에 «이 수집기가 여기까지 읽었다» 를 적는다. readAt = 그 실행이 시작한 시각(그 뒤의 글은 다음 실행 몫).
 *  담당이 그새 바뀐 단위는 적지 않는다(지금 담당만 읽은 위치를 옮긴다 — advanceUnitCursor 와 같은 규칙).
 */
export async function markCollectorRead(
  collectorId: number, unitIds: readonly number[], readAt: Date | string,
  /** stamp=false — 수집기의 «마지막 성공 실행» 은 옮기지 않는다(단위 관리로 처음 넘어오는 실행이 이미 읽은 그릇을 적을 때). */
  opts: { stamp?: boolean } = {},
): Promise<number> {
  const ids = [...new Set(unitIds)].filter((n) => Number.isInteger(n) && n > 0);
  let n = 0;
  if (ids.length) {
    const still = new Set((await collectorAssignedUnits(collectorId)).map((u) => u.id));
    const mine = ids.filter((id) => still.has(id));
    if (mine.length) {
      const r = await dataStores.brain(itemsPool).query(
        `UPDATE collect_unit SET
            read_at = GREATEST(COALESCE(read_at, $2::timestamptz), $2::timestamptz),
            read_by = $3, updated_at = now()
          WHERE id = ANY($1::int[])`, [mine, readAt, `collector:${collectorId}`]);
      n = r.rowCount ?? 0;
    }
  }
  //  맡은 단위가 없던 실행도 적는다 — «이 시각까지 내 몫은 다 읽었다» 가 기준이라, 그 뒤 돌아온 단위를 가려낸다.
  if (opts.stamp !== false) {
    await dataStores.brain(itemsPool).query(
      `UPDATE org_collector SET unit_read_at = GREATEST(COALESCE(unit_read_at, $2::timestamptz), $2::timestamptz) WHERE id = $1`, [collectorId, readAt]);
  }
  return n;
}

export interface CollectorLinkerOpts {
  collector_id: number;
  /** 그 수집기의 토큰 주인(구성원 토큰) — null 이면 조직 토큰이라 자료의 공개범위를 단위로 정하지 않는다(수집기 쪽 정책 그대로). */
  member: string | null;
  /** 메일 수집기 — 그 수집기의 메일함 단위(자격 주인의 주소). 메일 항목에는 그릇 좌표가 없어 전부 이 단위로 잇는다. */
  mailbox?: { ref: string; name?: string | null } | null;
}

interface LinkToken { unitId: number; visibility: string }

/**
 * 수집기 실행이 자료를 넣을 때 단위에 잇는 훅(mirror-source.setSourceMirrorHook) — 수집기 실행 프로세스(run-sync)에서만 건다.
 *  · before — 항목의 그릇(채널·저장소·폴더…)으로 단위를 찾고(없으면 만든다), 단위 행을 FOR SHARE 로 잡는다(잠금 순서 단위 → 자료).
 *    처음 보는 단위는 목록 반영과 같은 일을 한다(후보 줄 · 볼 수 있는 사람). 그릇이 없는 항목은 잇지 않는다.
 *  · after  — 자료를 단위에 잇고(collect_unit_source), 그 단위가 공개범위를 정하는 자료면 단위의 공개범위대로 맞춘다.
 *    새 자료 · 또는 이미 단위가 공개범위를 정하던 자료만이다 — 단위 체계 밖에서 먼저 들어와 있던 자료는 잇기만 한다(조용히 좁히지 않는다).
 *    «모두» 단위의 새 자료는 태어날 때의 정책 도장과 결과가 같아 다시 계산하지 않는다(공개 채널이 양의 대부분이다).
 */
export function makeCollectorSourceLinker(opts: CollectorLinkerOpts): SourceMirrorHook & { unitIds(): number[] } {
  const cache = new Map<string, number>();
  const ctx: WriteCtx = { actor: `collector:${opts.collector_id}`, source: "collector_unit_link" };
  const ensure = async (app: string, instance: string, ref: string, it: RawItem): Promise<number | null> => {
    const key = `${app}\u0000${instance}\u0000${ref}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const kind: UnitKind = opts.mailbox ? "mailbox"
      : app === "slack" && (it.fields as Record<string, unknown> | undefined)?.channel_is_private === true ? "private_channel"
      : (CONTAINER_KIND[app] ?? "other");
    const name = opts.mailbox ? (opts.mailbox.name ?? opts.mailbox.ref) : (it.container_name ?? null);
    const r = await recordCollectorListing({
      collector_id: opts.collector_id, app, instance, member: opts.member, items: [{ ref, name, kind }], complete: false,
    }, ctx);
    const id = r.unit_ids[0] ?? null;
    if (id) cache.set(key, id);
    return id;
  };
  return {
    unitIds: () => [...new Set(cache.values())],
    async before(client: pg.PoolClient, it: RawItem, system: string): Promise<unknown> {
      const app = normalizeAppKey(system);
      const rawRef = opts.mailbox ? opts.mailbox.ref : it.container_ref;
      //  그릇이 없는 항목(커넥터가 그릇을 안 준 글)만 잇지 않는다 — 그건 단위가 없는 자료라 정책 도장대로다.
      if (rawRef == null || String(rawRef).trim() === "") return null;
      const coord = canonicalCoord(app, normalizeExternalInstance(it.provenance.instance), rawRef);
      if (!coord.ref) return null;
      //  ⚠ 여기서부터의 실패는 **던진다**(닫는 쪽 — 격리 리뷰 2026-12-10 B1). 삼키고 자료만 넣으면 그 자료는 정책 도장(기본 열림)대로
      //   태어나고, 다음 실행은 «이미 있던 자료» 라 잇기만 하고 좁히지 않는다 — 메일함·비공개 그릇의 글이 영영 열린 채 남는다.
      //   던지면 그 항목의 적재가 통째로 되돌려지고(자료 행이 안 생긴다) 실행은 실패로 끝나 읽은 위치가 묶인다 → 다음 실행이 다시 넣는다.
      for (let attempt = 0; ; attempt++) {
        const unitId = await ensure(app, coord.instance, coord.ref, it);
        if (!unitId) throw new Error(`수집 단위를 만들지 못했습니다(${app} · ${coord.ref})`);
        const row = (await client.query(`SELECT visibility FROM collect_unit WHERE id=$1 FOR SHARE`, [unitId])).rows[0];
        if (row) return { unitId, visibility: String(row.visibility) } satisfies LinkToken;
        cache.clear();                                        // 그새 지워진 단위 — 한 번 다시 만든다
        if (attempt >= 1) throw new Error(`수집 단위 #${unitId} 가 사라졌습니다(${app} · ${coord.ref})`);
      }
    },
    async after(client: pg.PoolClient, token: unknown, src: { id: number; isInsert: boolean }): Promise<void> {
      const t = token as LinkToken | null;
      if (!t) return;
      //  조직 토큰 수집기 — 잇기만 한다(공개범위는 수집기 쪽 정책).
      //  ⚠ 그래서 **누가 먼저 넣었나** 로 갈린다: 조직 토큰 수집기(또는 단위 체계 밖의 옛 수집기)가 먼저 넣은 자료는 정책 도장대로
      //   남고, 나중에 구성원 토큰 수집기가 같은 글을 읽어도 좁히지 않는다(이미 열려 있던 것을 조용히 닫지 않는다 — storeUnitItems 와
      //   같은 규칙). 구성원 토큰 수집기가 먼저 넣은 자료는 단위 공개범위대로 닫히고, 뒤에 조직 토큰 수집기가 읽어도 그대로다.
      //   조직 토큰이 읽는 그릇을 좁히려면 조직 공개범위 정책(그 앱·그릇)을 건다 — 정책은 어느 쪽이 넣든 적용된다.
      const owned = !!opts.member && (src.isInsert
        || (await client.query(`SELECT 1 FROM collect_unit_source WHERE source_id=$1 AND audience LIMIT 1`, [src.id])).rows.length > 0);
      await dataStores.brain(client).query(
        `INSERT INTO collect_unit_source(unit_id, source_id, audience) VALUES($1,$2,$3)
         ON CONFLICT (unit_id, source_id) DO UPDATE SET audience = collect_unit_source.audience OR EXCLUDED.audience`,
        [t.unitId, src.id, owned]);
      if (owned && !(src.isInsert && t.visibility === "all")) await applySourceAudience(client, [src.id], ctx);
    },
  };
}
