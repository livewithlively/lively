// 수집기 실행 ↔ 수집 단위 표(#5999) — run-sync 가 실행 앞뒤로 부르는 얇은 접착층. 판정은 unit-scope.ts(순수) ·
//  저장은 org/collect/unit-readers.ts 가 한다. 여기는 «언제 무엇을 부르나» 만 정한다.
//
//  · 단위 관리 수집기(org_collector.unit_managed — 연결 화면 토글이 만든, 인증 하나에 하나인 수집기):
//      ① 자료 훅을 건다(넣는 자료를 단위에 잇고 단위의 공개범위대로 연다)
//      ② 목록을 훑을 수 있는 앱이면 목록 → 담당 → 판 나누기(맡은 단위만 읽는다)
//      ③ 성공하면 맡은 단위·읽은 단위에 «여기까지 읽었다» 를 적는다
//  · 그 밖의 수집기: 슬랙 봇만 목록을 올린다(초대된 채널이 곧 범위 — 다른 인증이 봇 없는 채널을 읽을 수 있게). 읽는 범위는 종전 그대로.
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { setSourceMirrorHook } from "../v6/mirror/mirror-source.js";
import { MAIL_APPS } from "../org/collect/unit-plan.js";
import {
  collectorAssignedUnits, makeCollectorSourceLinker, markCollectorRead, recordCollectorListing, takeoverSince,
} from "../org/collect/unit-readers.js";
import { resolveConnectorConfig, setScopeOverride } from "./config.js";
import { checkInstallationScope, listVisibleUnits, planUnitPasses, scopeOverlayFor, splitByConfiguredScope, unitScopeSupported } from "./unit-scope.js";

export interface UnitRunPass {
  /** 이 판의 범위 덮어쓰기(프리셋의 범위 칸 → 맡은 단위). */
  overlay: Record<string, string>;
  /** cursor = 수집기의 읽은 위치부터 · takeover = since 부터(null 이면 처음부터). */
  kind: "cursor" | "takeover";
  since: string | null;
  units: number;
}
export interface UnitRun {
  /** null = 범위를 덮지 않는다(종전대로 한 판). 빈 배열 = 맡은 단위가 없어 읽을 것이 없다. */
  passes: UnitRunPass[] | null;
  /** 실행이 끝난 뒤 — ok 면 읽은 위치를 적는다. 훅·범위 덮어쓰기는 늘 푼다. */
  finish(ok: boolean, runStartIso: string): Promise<void>;
}

const NOOP: UnitRun = { passes: null, finish: async () => undefined };

export async function beginUnitRun(o: {
  collectorId: number; system: string; full: boolean;
  /** 이 수집기의 읽은 위치(connector_state.max_updated_iso) — 단위 관리로 처음 바뀐 실행에서 «이미 읽은 단위» 를 가르는 데 쓴다. */
  cursorIso?: string | null;
}): Promise<UnitRun> {
  const row = (await itemsPool.query(
    `SELECT unit_managed, unit_read_at, config FROM org_collector WHERE id=$1`, [o.collectorId])).rows[0] as
    { unit_managed?: boolean; unit_read_at?: unknown; config?: Record<string, unknown> | null } | undefined;
  if (!row) return NOOP;
  const managed = row.unit_managed === true;
  const ts = String(row.config?.token_source ?? "");
  const member = ts.startsWith("member:") ? ts.slice("member:".length) || null : null;
  const cfg = await resolveConnectorConfig(o.system);

  if (!managed) {
    //  슬랙 봇 수집기만 — 목록만 올리고 끝(읽는 범위·저장은 종전 그대로).
    if (o.system !== "slack" || cfg.user_token || !cfg.bot_token) return NOOP;
    try {
      const listing = await listVisibleUnits(o.system, cfg);
      if (listing) {
        const { wanted, rest } = splitByConfiguredScope(o.system, cfg, listing.items);
        await recordCollectorListing({
          collector_id: o.collectorId, app: o.system, instance: listing.instance, member: null,
          items: wanted, also_visible: rest.map((r) => r.ref), complete: listing.complete, authoritative: true,
        });
      }
    } catch (e) {
      //  봇 목록 실패는 수집을 막지 않는다 — 수집 자체가 같은 자격으로 곧 같은 오류를 낸다(그쪽이 실행 실패로 드러난다).
      logger.warn({ collectorId: o.collectorId, err: (e as Error)?.message }, "[collect-unit] 봇 채널 목록을 단위 표에 올리지 못했다(수집은 계속한다)");
    }
    return NOOP;
  }

  // ── 단위 관리 수집기 ──
  let mailbox: { ref: string; name?: string | null } | null = null;
  if (MAIL_APPS.has(o.system)) {
    //  메일 항목에는 그릇 좌표가 없다 — 그 수집기의 메일함(자격 주인의 주소)이 단위다. 주인을 모르면 잇지 않는다(정책 도장대로).
    const email = member
      ? String((await itemsPool.query(`SELECT email FROM org_member WHERE id=$1`, [member])).rows[0]?.email ?? "").trim().toLowerCase()
      : "";
    mailbox = email ? { ref: email, name: email } : null;
  }
  const linker = (!MAIL_APPS.has(o.system) || mailbox)
    ? makeCollectorSourceLinker({ collector_id: o.collectorId, member, mailbox })
    : null;
  if (linker) setSourceMirrorHook(linker);

  let passes: UnitRunPass[] | null = null;
  let assignedIds: number[] = [];
  if (unitScopeSupported(o.system)) {
    //  목록 실패는 던진다(실행 실패) — 자격이 끊긴 수집기가 «맡은 단위 없음» 으로 조용히 성공하면 담당이 다음 인증으로 안 넘어간다.
    const listing = await listVisibleUnits(o.system, cfg);
    if (listing) {
      const { wanted, rest } = splitByConfiguredScope(o.system, cfg, listing.items);
      await recordCollectorListing({
        collector_id: o.collectorId, app: o.system, instance: listing.instance, member,
        items: wanted, also_visible: rest.map((r) => r.ref), complete: listing.complete, authoritative: true,
      });
      // 이전 설치의 담당과 열람자 기록은 빈 목록까지 반영한 다음에 범위 오류를 알린다.
      checkInstallationScope(o.system, cfg, wanted);
      let assigned = (await collectorAssignedUnits(o.collectorId))
        .filter((u) => u.app === o.system && u.instance === listing.instance);
      //  단위 관리로 넘어온 뒤 아직 한 번도 성공하지 못한 실행(읽은 위치는 있다) — 이 수집기는 그동안 제 범위를 통째로 읽어 왔다.
      //   «성공한 적 없음»(unit_read_at) 으로 가른다 — 넘어오는 실행이 중간에 실패해도 다음 실행이 같은 처리를 다시 한다(리뷰 N5).
      //   그 그릇들을 «새로 맡은 단위» 로 보면 전부 처음부터 다시 읽는다. 이미 자료가 모인 그릇은 이 수집기가 읽은 위치까지
      //   읽은 것으로 적는다(자료가 하나도 없는 그릇만 처음부터 읽는다 — 그건 싸다).
      if (row.unit_read_at == null && o.cursorIso && !o.full) {
        const fresh = assigned.filter((u) => !u.mine);
        if (fresh.length) {
          const have = new Set((await itemsPool.query(
            `SELECT fields->>'container_ref' AS ref FROM source
              WHERE external_system = $1 AND COALESCE(external_instance, '') = $2 AND fields->>'container_ref' = ANY($3::text[])
              GROUP BY 1`, [o.system, listing.instance, fresh.map((u) => u.ref)])).rows.map((r: { ref: string }) => String(r.ref)));
          const already = fresh.filter((u) => have.has(u.ref));
          if (already.length) {
            await markCollectorRead(o.collectorId, already.map((u) => u.id), o.cursorIso, { stamp: false });
            const ids = new Set(already.map((u) => u.id));
            assigned = assigned.map((u) => (ids.has(u.id) ? { ...u, mine: true } : u));
          }
        }
      }
      assignedIds = assigned.map((u) => u.id);
      passes = [];
      for (const p of planUnitPasses(assigned, { full: o.full })) {
        const overlay = scopeOverlayFor(o.system, p.units);
        if (!overlay) continue;
        passes.push({ overlay, kind: p.kind, since: p.kind === "takeover" && !o.full ? takeoverSince(p.units) : null, units: p.units.length });
      }
      logger.info({
        collectorId: o.collectorId, visible: listing.items.length, wanted: wanted.length, assigned: assigned.length,
        passes: passes.map((p) => `${p.kind}:${p.units}`),
      }, "단위 관리 수집기 — 목록 · 담당 판정");
    }
  }

  return {
    passes,
    async finish(ok: boolean, runStartIso: string): Promise<void> {
      setScopeOverride(null);
      setSourceMirrorHook(null);
      if (!ok) return;
      try {
        //  맡은 단위(범위를 덮은 앱) + 이번에 읽은 글이 올린 단위(범위를 덮지 않는 앱 — 드라이브·피그마·메일).
        await markCollectorRead(o.collectorId, [...assignedIds, ...(linker?.unitIds() ?? [])], runStartIso);
      } catch (e) {
        logger.warn({ collectorId: o.collectorId, err: (e as Error)?.message }, "[collect-unit] 읽은 위치를 단위에 적지 못했다 — 다음 실행이 그 단위를 한 번 더 읽는다(자료는 좌표로 합쳐진다)");
      }
    },
  };
}
