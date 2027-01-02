// 개인용 계정은 한 사람이 고른 채널 전체를 한 번에 저장한다.
// 도중에 권한이나 이름이 바뀌어 하나라도 저장할 수 없으면 모두 원상태로 둔다.
import { itemsPool } from "../../db/client.js";
import { dataStores } from "../../db/data-stores.js";
import { auditOrgContent } from "../../v6/content-audit.js";
import { roomChoices, validSelection, type Room } from "./personal-scope.js";
import { visibilityChangeError } from "./unit-plan.js";
import { loadUnits, syncUnitAudience } from "./unit-store.js";
import type { CollectProvider } from "./run-provider.js";

type Consent = {
  provider: CollectProvider; ids: number[]; shown: Room[]; since: Date;
  expires: number; direct: boolean; channel?: string;
};
export async function commitRooms(member: string, consent: Consent | null): Promise<boolean> {
  const client = await itemsPool.connect();
  const ctx = { actor: member, source: "personal-liv" };
  const ids = consent?.ids ?? [];
  let previous: number[] = [];
  let committed = false;
  try {
    await client.query("BEGIN");
    const cfg = (await client.query(
      `SELECT personal_liv_sources, personal_liv_added, personal_liv_member, personal_liv_provider, personal_liv_channel,
              personal_liv_source_provider, visibility_axes
       FROM org_runtime_config WHERE id=1 FOR UPDATE`)).rows[0];
    if (!cfg || (cfg.personal_liv_member && cfg.personal_liv_member !== member)) return false;
    if (consent) {
      // 초대 전의 선택 화면과 이미 연결한 사람의 변경 화면은 서로 대신 쓸 수 없다.
      if (consent.channel ? cfg.personal_liv_member !== member || cfg.personal_liv_channel !== consent.channel ||
          cfg.personal_liv_source_provider !== consent.provider : cfg.personal_liv_member || cfg.personal_liv_channel) return false;
      if (cfg.personal_liv_provider !== consent.provider || cfg.visibility_axes?.source === false ||
          !ids.length || Date.now() >= consent.expires) return false;
    }
    const people = await client.query("SELECT id FROM org_member WHERE kind='human' AND state='active' FOR SHARE");
    if (!people.rows.some(p => p.id === member)) return false;
    if (people.rows.length !== 1 && (consent || cfg.personal_liv_member !== member)) return false;
    previous = cfg.personal_liv_sources ?? [];
    const added = new Set<number>(cfg.personal_liv_added ?? []);
    const locked = [...new Set([...ids, ...added])].sort((a,b) => a-b);
    await client.query("SELECT id FROM collect_unit WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [locked]);
    await client.query("SELECT unit_id FROM collect_unit_member WHERE unit_id=ANY($1::int[]) ORDER BY unit_id,member_id FOR SHARE", [locked]);
    const rows = await loadUnits(client,"u.id=ANY($1::int[])",[locked]);
    const stop = [...added].filter(id => !ids.includes(id));
    if (consent) {
      const allowed = roomChoices(rows, member, consent.provider, consent.since);
      if (!validSelection(ids, consent.shown, allowed)) return false;
      for (const u of rows.filter(u => ids.includes(u.id))) {
        if (visibilityChangeError({...u, owner:u.owner_member}, "me", member, false)) return false;
        if (u.state !== "active") added.add(u.id);
      }
      // 앱을 처음 열고 동의한 시점부터 들어온 글은 초대를 기다리는 중이라도 첫 검사에 포함한다.
      await dataStores.agents(client).query(
        `UPDATE org_runtime_config SET personal_liv_sources=$1,personal_liv_added=$2,personal_liv_source_provider=$3,
           personal_liv_cursor=CASE WHEN cardinality(personal_liv_sources)>0 AND personal_liv_source_provider=$3
             THEN personal_liv_cursor ELSE coalesce((SELECT max(id) FROM source WHERE external_system='slack'),0) END,
           personal_liv_checked=NULL,personal_liv_scope_id=gen_random_uuid()
         WHERE id=1`, [ids, [...added].filter(id => ids.includes(id)), consent.provider]);
      // 직접 연결일 때만 5분으로 정한다. 이미 켜져 있던 채널은 본인이 정한 주기를 유지한다.
      await dataStores.brain(client).query(
        `UPDATE collect_unit SET state='active', visibility='me', owner_member=$2,
           next_at=CASE WHEN state='active' THEN next_at ELSE NULL END,
           interval_auto=CASE WHEN state<>'active' AND $3 THEN false ELSE interval_auto END,
           interval_sec=CASE WHEN state<>'active' AND $3 THEN 300 ELSE interval_sec END,
           updated_at=now(),updated_by=$2 WHERE id=ANY($1::int[])`, [ids,member,consent.direct]);
      const changed = rows.filter(u => ids.includes(u.id) && u.visibility !== "me").map(u => u.id);
      await syncUnitAudience(client,changed,ctx);
    } else {
      await dataStores.agents(client).query(`UPDATE org_runtime_config SET personal_liv_member=NULL,personal_liv_channel=NULL,
        personal_liv_provider=NULL,personal_liv_rule=NULL,personal_liv_saved_rule=NULL,personal_liv_cursor=0,
        personal_liv_checked=NULL,personal_liv_scope_id=NULL,personal_liv_sources='{}',personal_liv_added='{}',personal_liv_source_provider=NULL WHERE id=1`);
    }
    // 예전부터 다른 연결로 읽던 채널과 기존 기록은 그대로 둔다.
    if (stop.length) await dataStores.brain(client).query(
      `UPDATE collect_unit SET state='candidate',updated_by=$2,updated_at=now()
       WHERE id=ANY($1::int[]) AND owner_member=$2 AND visibility='me' AND state='active'
         AND app='slack' AND route='member_ai'`,[stop,member]);
    await client.query("COMMIT");
    committed=true;
  } finally {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
  await auditOrgContent("collect_unit", "personal-liv", "update",
    { units: previous }, { units: ids, provider: consent?.provider ?? null }, ctx).catch(() => undefined);
  return true;
}
