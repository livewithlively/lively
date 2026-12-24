// 은퇴 시드 훅 회수(#6822 · seed-content.ts RETIRED_SEED_HOOKS) — 실제 Postgres 에서 «손 안 댄 행만 거둔다» 를 잰다.
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/org/delivery/seed-retired-hooks.pg-test.mjs
//  받은 DB 를 더럽히지 않게 그 서버에 임시 데이터베이스를 만들어 그 안에서 돌고 지운다(seed-sort-migrate 와 같은 꼴).
//
//  사양(행 하나 = 시나리오 하나). 옛 판이 심은 행 = id 는 은퇴 목록 · updated_by='system'.
//   R1 새 워크스페이스 — 은퇴한 훅이 하나도 심기지 않는다
//   R2 손 안 댄 행 여섯 — 전부 지우고 감사에 delete 가 남는다 · 남은 기본 훅은 그대로
//   R3 두 번째 시딩은 아무것도 하지 않는다(멱등)
//   R4 사람이 끈 행(updated_by=사람) — 남고 값도 그대로
//   R4b ★ updated_by 가 'system' 이어도 꺼진 행 · 대상이 정해진 행은 남는다(2026-08-20 ~ 12-15 판이 사람 이름을 덮은 행)
//   R4c ★ 껐다 다시 켠 행 — 값은 기본과 같아도 감사에 사람이 있으면 남는다
//   R5 구성원이 본인 것을 끈 행(org_asset_pref) — 남는다
//   R6 신원별 규칙이 걸린 행(org_harness_rule) — 남는다. 같은 이름의 «스킬» 규칙은 훅과 무관하므로 막지 않는다
//   R7 남은 행은 직접 만든 훅이 된다 — 러너 응답에 seed:false 로 실리고 조직이 지울 수 있다(지운 뒤 되살아나지 않는다)
//   R8 남은 project-push-start 의 본문은 project-push 가 새 판으로 바뀔 때 함께 바뀐다(켜짐·대상·손댄 사람은 그대로) · 승격 길에서도 같다
//   R9 조직이 본문을 고친 project-push-start 는 건드리지 않는다
//   R10 사라진 훅을 짝으로 가리키던 스킬은 짝이 비고, 훅이 남아 있으면 짝도 남는다 · 은퇴와 무관한 짝은 그대로
//   R11 옛 판이 다시 심어도(배포가 겹치는 동안) 다음 시딩이 다시 거둔다
//   R12 ★ guard 와 tracker 는 한 몸 — 어느 하나만 손댔어도 둘 다 남는다
//   R13 조직이 만든 스킬이 짝으로 쓰는 훅은 남는다
//   R14 따라오는 훅의 갱신이 실패하면 project-push 도 바꾸지 않고, 다음 시딩이 둘을 함께 바꾼다
//   R15 판정에 쓰는 표가 없으면(마이그레이션 전) 지우지 않고 시딩은 끝까지 간다
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL 이 필요합니다"); process.exit(1); }
const TMPDB = `lively_seed_retired_${process.pid}`;
const admin = new pg.Client({ connectionString: BASE });
await admin.connect();
await admin.query(`CREATE DATABASE ${TMPDB}`);
const tmpUrl = new URL(BASE); tmpUrl.pathname = `/${TMPDB}`;
process.env.ITEMS_DATABASE_URL = tmpUrl.toString();   // 아래 dist 모듈이 읽기 전에 바꾼다

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };

const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
let itemsPool;
try {
  ({ itemsPool } = await import(`${DIST}/db/client.js`));
  const { initAllSchemas } = await import(`${DIST}/boot/schemas.js`);
  const { seedDefaultContent, RETIRED_SEED_HOOKS } = await import(`${DIST}/org/delivery/seed-content.js`);
  const { DEFAULT_HOOKS } = await import(`${DIST}/org/delivery/default-content.js`);
  const { hooksCapabilities } = await import(`${DIST}/capabilities/delivery/hooks.js`);
  const cap = (name) => hooksCapabilities.find((c) => c.name === name);
  await initAllSchemas();

  const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
  const left = async () => (await q(`SELECT id FROM org_hook WHERE id = ANY($1) ORDER BY id`, [RETIRED_SEED_HOOKS])).map((r) => r.id);
  const row = async (id) => (await q(`SELECT id, source_code, enabled, target_members, updated_by, version FROM org_hook WHERE id=$1`, [id]))[0] ?? null;
  const pushNow = DEFAULT_HOOKS.find((h) => h.id === "project-push").source_code;
  // 옛 판이 심은 모양 — 본문은 아무 글이나 되지만 project-push-start 는 project-push 와 같은 본문이었다.
  const plant = async (ids = RETIRED_SEED_HOOKS, push = pushNow) => {
    for (const id of ids) {
      await itemsPool.query(
        `INSERT INTO org_hook(id,label,harness,event,source_code,timeout_sec,enabled,sort,version,content_hash,created_by,updated_at,updated_by)
           VALUES($1,$1,'all','UserPromptSubmit',$2,5,true,0,1,'h','system',now(),'system') ON CONFLICT (tenant_id, id) DO NOTHING`,
        [id, id === "project-push-start" ? push : `// ${id}\n`]);
    }
  };
  const reset = async () => {
    await itemsPool.query(`DELETE FROM org_hook WHERE id = ANY($1)`, [RETIRED_SEED_HOOKS]);
    await itemsPool.query(`DELETE FROM org_asset_pref`); await itemsPool.query(`DELETE FROM org_harness_rule`);
    await itemsPool.query(`DELETE FROM org_content_audit WHERE entity='org_hook' AND entity_key = ANY($1)`, [RETIRED_SEED_HOOKS]);
  };

  {
    await seedDefaultContent();
    chk("R1 새 워크스페이스에는 은퇴한 훅이 없다", (await left()).length === 0, JSON.stringify(await left()));
    const n = (await q(`SELECT count(*)::int AS n FROM org_hook`))[0].n;
    chk("R1b 기본 훅은 전부 심긴다", n === DEFAULT_HOOKS.length, `${n} != ${DEFAULT_HOOKS.length}`);
  }
  {
    await plant();
    chk("R2a (전제) 옛 행 여섯이 있다", (await left()).length === 6, JSON.stringify(await left()));
    const r = await seedDefaultContent();
    chk("R2 손 안 댄 행은 전부 지운다", (await left()).length === 0 && r.hooksRetired === 6, JSON.stringify([await left(), r]));
    const audited = (await q(`SELECT DISTINCT entity_key FROM org_content_audit WHERE entity='org_hook' AND op='delete'`)).map((x) => x.entity_key).sort();
    chk("R2b 감사에 delete 가 남는다", JSON.stringify(audited) === JSON.stringify([...RETIRED_SEED_HOOKS].sort()), JSON.stringify(audited));
    chk("R2c 남은 기본 훅은 그대로", (await q(`SELECT count(*)::int AS n FROM org_hook`))[0].n === DEFAULT_HOOKS.length);
    const again = await seedDefaultContent();
    chk("R3 두 번째 시딩은 아무것도 하지 않는다", !again.hooksRetired && !again.hooks, JSON.stringify(again));
  }
  const same = (got, want) => JSON.stringify([...got].sort()) === JSON.stringify([...want].sort());
  const PAIR = ["spec-blind-guard", "spec-blind-tracker"];
  {
    await reset(); await plant();
    await itemsPool.query(`UPDATE org_hook SET enabled=false, updated_by='alice' WHERE id='delegate-router'`);
    await seedDefaultContent();
    const off = await row("delegate-router");
    chk("R4 사람이 끈 행은 남고 값도 그대로", off?.enabled === false && off.updated_by === "alice" && same(await left(), ["delegate-router"]), JSON.stringify(await left()));
    await reset(); await plant();
    await itemsPool.query(`UPDATE org_hook SET enabled=false WHERE id='blind-diff-router'`);
    await itemsPool.query(`UPDATE org_hook SET target_members='["alice"]' WHERE id='next-session-handover-router'`);
    await seedDefaultContent();
    chk("R4b updated_by 가 system 이어도 꺼졌거나 대상이 정해진 행은 남는다", same(await left(), ["blind-diff-router", "next-session-handover-router"]), JSON.stringify(await left()));
    await reset(); await plant();
    await itemsPool.query(`INSERT INTO org_content_audit(entity, entity_key, op, actor, source) VALUES ('org_hook','delegate-router','update','alice','web'), ('org_hook','blind-diff-router','update','system','migration')`);
    await seedDefaultContent();
    chk("R4c 껐다 다시 켠 행은 감사로 알아보고 남긴다 · 시스템 기록은 손댄 것이 아니다", same(await left(), ["delegate-router"]), JSON.stringify(await left()));
  }
  {
    await reset(); await plant();
    await itemsPool.query(`INSERT INTO org_asset_pref(target_kind, ref_id, member_id, state) VALUES ('org_hook','blind-diff-router','alice',false)`);
    await itemsPool.query(`INSERT INTO org_harness_rule(asset_kind, asset_id, subject_kind, subject_id, rule) VALUES ('hook','spec-blind-tracker','member','alice','require'), ('skill','delegate-router','all','','off')`);
    await seedDefaultContent();
    const l = await left();
    chk("R5 구성원이 본인 것을 정한 행은 남는다", l.includes("blind-diff-router"), JSON.stringify(l));
    chk("R6 신원별 규칙이 걸린 훅은 남고, 같은 이름의 스킬 규칙은 막지 않는다", same(l, ["blind-diff-router", ...PAIR]), JSON.stringify(l));
  }
  {
    await reset(); await plant(["next-session-handover-router"]);
    await itemsPool.query(`UPDATE org_hook SET updated_by='alice' WHERE id='next-session-handover-router'`);
    await seedDefaultContent();
    const served = (await cap("org_runner_hooks").handler({ event: "UserPromptSubmit" }, { userId: null })).hooks.find((h) => h.id === "next-session-handover-router");
    chk("R7a 남은 행은 직접 만든 훅으로 실린다(seed:false)", served?.seed === false, JSON.stringify(served && { id: served.id, seed: served.seed }));
    await cap("org_hook_remove").handler({ id: "next-session-handover-router" }, { userId: "alice", scopes: ["admin", "runtime"] }, { source: "test" });
    await seedDefaultContent();
    chk("R7b 조직이 지울 수 있고 되살아나지 않는다", (await left()).length === 0, JSON.stringify(await left()));
  }
  {
    await reset(); const OLD = "// 옛 판 본문\n";
    await plant(["project-push-start"], OLD);
    await itemsPool.query(`UPDATE org_hook SET updated_by='alice', target_members='["alice"]' WHERE id='project-push-start'`);
    await itemsPool.query(`UPDATE org_hook SET source_code=$1 WHERE id='project-push'`, [OLD]);
    await seedDefaultContent();
    const s = await row("project-push-start");
    chk("R8 남은 세션 시작 판의 본문은 project-push 와 함께 새 판이 된다", s?.source_code === pushNow && (await row("project-push")).source_code === pushNow, s?.source_code?.slice(0, 40));
    chk("R8b 켜짐·대상·손댄 사람은 그대로", s?.enabled === true && s.updated_by === "alice" && JSON.stringify(s.target_members) === '["alice"]', JSON.stringify({ ...s, source_code: "" }));
    await itemsPool.query(`UPDATE org_hook SET source_code='// 조직이 고친 본문' WHERE id='project-push-start'`);
    await itemsPool.query(`UPDATE org_hook SET source_code=$1 WHERE id='project-push'`, [OLD]);
    await seedDefaultContent();
    chk("R9 조직이 본문을 고친 행은 건드리지 않는다", (await row("project-push-start"))?.source_code === "// 조직이 고친 본문");
    const split = async () => {   // 옛 판 — 둘의 본문이 같고 project-push 는 심은 그대로 꺼져 있다(승격 대상)
      await itemsPool.query(`UPDATE org_hook SET source_code=$1 WHERE id IN ('project-push','project-push-start')`, [OLD]);
      await itemsPool.query(`UPDATE org_hook SET enabled=false, updated_by='system' WHERE id='project-push'`);
    };
    await split(); await seedDefaultContent();
    chk("R8c 기본값 승격으로 바뀔 때도 함께 바뀐다", (await row("project-push-start"))?.source_code === pushNow && (await row("project-push"))?.enabled === true);
    await split();
    await itemsPool.query(`CREATE FUNCTION r14() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'r14'; END $$`);
    await itemsPool.query(`CREATE TRIGGER r14 BEFORE UPDATE ON org_hook FOR EACH ROW WHEN (OLD.id = 'project-push-start') EXECUTE FUNCTION r14()`);
    await seedDefaultContent();
    const stuck = [(await row("project-push")).source_code, (await row("project-push-start")).source_code];
    await itemsPool.query(`DROP TRIGGER r14 ON org_hook`); await itemsPool.query(`DROP FUNCTION r14()`);
    await seedDefaultContent();
    chk("R14 따라오는 훅이 실패하면 둘 다 옛 판에 남고, 다음 시딩이 함께 바꾼다", same(stuck, [OLD, OLD]) && (await row("project-push")).source_code === pushNow
      && (await row("project-push-start")).source_code === pushNow, JSON.stringify(stuck.map((x) => x.slice(0, 20))));
  }
  {
    await reset(); await plant(["blind-diff-router", "delegate-router"]);
    await itemsPool.query(`UPDATE org_hook SET updated_by='alice' WHERE id='delegate-router'`);
    const pair = (id, hook) => itemsPool.query(`UPDATE org_harness_asset SET paired_hook_id=$2 WHERE id=$1`, [id, hook]);
    await pair("blind-diff-review", "blind-diff-router"); await pair("delegate-heavy-work", "delegate-router"); await pair("chrome-ops", "my-own-guard");
    await seedDefaultContent();
    const p = Object.fromEntries((await q(`SELECT id, paired_hook_id FROM org_harness_asset WHERE id IN ('blind-diff-review','delegate-heavy-work','chrome-ops')`)).map((r) => [r.id, r.paired_hook_id]));
    chk("R10 사라진 훅의 짝만 비운다", p["blind-diff-review"] === null && p["delegate-heavy-work"] === "delegate-router" && p["chrome-ops"] === "my-own-guard", JSON.stringify(p));
  }
  {
    await reset(); await plant(["spec-blind-guard"]); await seedDefaultContent(); await plant(["spec-blind-guard"]); await seedDefaultContent();
    chk("R11 옛 판이 다시 심어도 다음 시딩이 거둔다", (await left()).length === 0, JSON.stringify(await left()));
  }
  for (const id of PAIR) {
    await reset(); await plant(PAIR);
    await itemsPool.query(`UPDATE org_hook SET updated_by='alice' WHERE id=$1`, [id]);
    await seedDefaultContent();
    chk(`R12 ${id} 만 손댔어도 짝이 함께 남는다`, same(await left(), PAIR), JSON.stringify(await left()));
  }
  {
    await reset(); await plant();
    await itemsPool.query(`INSERT INTO org_harness_asset(id, kind, body, paired_hook_id, created_by) VALUES ('my-skill','skill','x','next-session-handover-router','alice')`);
    await seedDefaultContent();
    const p = (await q(`SELECT paired_hook_id FROM org_harness_asset WHERE id='my-skill'`))[0]?.paired_hook_id;
    chk("R13 조직이 만든 스킬이 짝으로 쓰는 훅은 남고 짝도 그대로", same(await left(), ["next-session-handover-router"]) && p === "next-session-handover-router", JSON.stringify([await left(), p]));
    await itemsPool.query(`DELETE FROM org_harness_asset WHERE id='my-skill'`);
  }
  {
    await reset(); await plant();
    await itemsPool.query(`ALTER TABLE org_harness_rule RENAME TO org_harness_rule_off`);
    const r = await seedDefaultContent();
    const kept = await left();
    await itemsPool.query(`ALTER TABLE org_harness_rule_off RENAME TO org_harness_rule`);
    await seedDefaultContent();
    chk("R15 판정할 표가 없으면 지우지 않고, 표가 생기면 거둔다", kept.length === 6 && !r.hooksRetired && (await left()).length === 0, JSON.stringify([kept, await left()]));
  }
} catch (e) {
  chk("예외 없음", false, e?.stack || String(e));
} finally {
  await itemsPool?.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS ${TMPDB} WITH (FORCE)`).catch((e) => console.error(`임시 DB 정리 실패: ${e?.message ?? e}`));
  await admin.end().catch(() => {});
}
console.log(`\nseed-retired-hooks pg-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
