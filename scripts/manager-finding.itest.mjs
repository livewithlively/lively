// 관리기 발견 멱등·반려영속 통합검증(#1419 T5) — 버릴 pg 컨테이너에 실제 테이블 올려 진짜 ON CONFLICT 를 때린다.
//  ⚠ **수동 실행**(docker 필요) — npm test CI 체인엔 DB 가 없다. 순수 판정은 dist/builtin-apps/distill/server/manage/manager-pure.test.js 가 본다.
//  실행:  cd <repo> && npm run build && node scripts/manager-finding.itest.mjs   (docker 데몬 필요, 라이브 DB 무접촉)
//
//  왜 실 DB 여야 하나: 이 태스크에서 가장 중요한 두 불변식이 **SQL 안에** 있다 —
//   ① 멱등: 같은 (관리기, 대상, dedup_key) 는 한 행이고 재발견은 카운트만 오른다.
//      아니면 큐가 같은 항목의 사본으로 뒤덮여 아무도 안 본다.
//   ② 반려 영속: 사람이 '오탐'이라 한 것은 다음 주기에 되살아나지 않는다.
//      되살리면 관리기가 사람과 싸우고, "아니라니까"가 매 주기 무시당하면 큐 전체의 신뢰가 무너진다.
//  둘 다 ON CONFLICT ... DO UPDATE 의 CASE 식이라 모킹으로는 증명이 안 된다.
//  사양 엣지 표: <스크래치패드>/spec-t5.md (M1~M10, M15)
import { execFileSync, execSync } from "node:child_process";
import assert from "node:assert/strict";

const PORT = 59471;
const CNAME = "co-manager-finding-itest";
const url = `postgres://postgres:pw@127.0.0.1:${PORT}/postgres`;
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const sh = (c) => execSync(c, { stdio: ["ignore", "pipe", "pipe"] }).toString();

try { sh(`docker rm -f -v ${CNAME} 2>/dev/null`); } catch { /* */ }
console.log("· pg 컨테이너 기동…");
execFileSync("docker", ["run", "-d", "--name", CNAME, "-e", "POSTGRES_PASSWORD=pw",
  "-p", `${PORT}:5432`, "postgres:16-alpine"], { stdio: "ignore" });

try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { sh(`docker exec ${CNAME} pg_isready -U postgres`); ready = true; break; } catch { /* */ }
    execSync("sleep 0.5");
  }
  assert.ok(ready, "pg 준비 실패");
  execSync("sleep 0.5");

  process.env.ITEMS_DATABASE_URL = url;
  const { itemsPool } = await import("../dist/db/client.js");
  const { ensureTenantColumn } = await import("../dist/db/tenant-column.js");
  const { initManagerRegistry } = await import("../dist/org/schema/connectors-ingest.js");
  await (await import("../dist/apps/builtin-servers.js")).loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
  const store = await import("../dist/builtin-apps/distill/server/store/managers.js");

  // 감사 테이블 — upsertManager 가 변경을 남긴다(org_content_audit). 이 테스트의 관심사는 아니지만
  //  없으면 저장 자체가 실패하므로 최소 형태로 세운다(실제 스키마는 initOrgCore 가 만든다).
  await itemsPool.query(`
    CREATE TABLE IF NOT EXISTS org_content_audit(
      id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(),
      entity TEXT NOT NULL, entity_key TEXT, op TEXT NOT NULL,
      before JSONB, after JSONB, actor TEXT, actor_kind TEXT, actor_display TEXT,
      source TEXT, channel TEXT, token_hash_prefix TEXT, req_ip TEXT);
    -- audit() 이 actor_kind 를 org_member.kind 에서 파생 조인한다 — 없으면 INSERT 자체가 깨진다.
    CREATE TABLE IF NOT EXISTS org_member(id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'human');
    -- listFindings 가 대상 제목을 보여주려 knowledge 를 LEFT JOIN 하고, M15 가 분류 이동을 검증한다.
    --  실제 스키마(v6)는 훨씬 크지만 이 테스트가 만지는 컬럼만 세운다.
    CREATE TABLE IF NOT EXISTS category(id SERIAL PRIMARY KEY, key TEXT UNIQUE, name TEXT, state TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS knowledge(name TEXT PRIMARY KEY, title TEXT);
    CREATE TABLE IF NOT EXISTS knowledge_category(
      name TEXT NOT NULL REFERENCES knowledge(name), category_id INT NOT NULL REFERENCES category(id),
      mapped_by TEXT NOT NULL DEFAULT 'rule',
      confidence REAL, state TEXT NOT NULL DEFAULT 'proposed', evidence TEXT,
      created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(name, category_id));
    CREATE UNIQUE INDEX knowledge_category_single_uq ON knowledge_category(name);`);
  await initManagerRegistry(itemsPool);
  // 감사 대상인 구성원과 분류 연결에 실제 부팅과 같은 웍스 키를 적용한다.
  await ensureTenantColumn();
  ok("스키마 생성");

  // 관리기 2개 — 같은 대상을 서로 다른 관리기가 봐도 별개 행이어야 한다(M9).
  const m1 = await store.upsertManager({ key: "m-one", kind: "mismatch", enabled: true }, "itest");
  const m2 = await store.upsertManager({ key: "m-two", kind: "outdated", enabled: true }, "itest");
  ok("관리기 2개 생성");

  const F = (over = {}) => ({
    target_kind: "knowledge", target_ref: "k-알파", dedup_key: "",
    severity: "note", summary: "첫 요약", evidence: "첫 근거", ...over,
  });
  const countOf = async (ref) => Number((await itemsPool.query(
    `SELECT count(*)::int n FROM org_manager_finding WHERE target_ref=$1`, [ref])).rows[0].n);
  const rowOf = async (mid, ref, dk = "") => (await itemsPool.query(
    `SELECT * FROM org_manager_finding WHERE manager_id=$1 AND target_ref=$2 AND dedup_key=$3`, [mid, ref, dk])).rows[0];

  // ── M1 새 발견 ──
  assert.equal(await store.upsertFinding(m1.id, "mismatch", F()), "new");
  assert.equal(await countOf("k-알파"), 1);
  assert.equal((await rowOf(m1.id, "k-알파")).seen_count, 1);
  ok("M1 새 발견 — 행 1개, seen_count=1");

  // ── M2 같은 발견 재보고: 행이 늘지 않는다 ──
  assert.equal(await store.upsertFinding(m1.id, "mismatch", F()), "again");
  assert.equal(await countOf("k-알파"), 1, "재발견이 새 행을 만들었다 — 큐가 사본으로 덮인다");
  assert.equal((await rowOf(m1.id, "k-알파")).seen_count, 2);
  ok("M2 재발견 — 행 그대로, seen_count 만 증가");

  // ── M3 재보고 시 내용은 최신으로 ──
  await store.upsertFinding(m1.id, "mismatch", F({ summary: "새 요약", evidence: "새 근거", severity: "warn" }));
  const upd = await rowOf(m1.id, "k-알파");
  assert.equal(upd.summary, "새 요약");
  assert.equal(upd.evidence, "새 근거");
  assert.equal(upd.severity, "warn");
  ok("M3 재발견 — 요약·근거·심각도가 최신으로 갱신");

  // ── M8 같은 대상 + 다른 dedup_key = 별개 문제 ──
  assert.equal(await store.upsertFinding(m1.id, "mismatch", F({ dedup_key: "cat-a->cat-b" })), "new");
  assert.equal(await countOf("k-알파"), 2, "dedup_key 가 달라도 합쳐졌다 — 한 지식의 서로 다른 문제를 구분 못 한다");
  ok("M8 같은 대상 + 다른 dedup_key = 별개 행");

  // ── M9 다른 관리기 = 별개 행 ──
  assert.equal(await store.upsertFinding(m2.id, "outdated", F()), "new");
  assert.equal(await countOf("k-알파"), 3);
  ok("M9 다른 관리기 + 같은 대상 = 별개 행");

  // ── M10 반려 처리 ──
  const target = await rowOf(m1.id, "k-알파");
  const resolved = await store.resolveFinding(target.id, "rejected", "사람:윤상민", "오탐입니다");
  assert.equal(resolved.state, "rejected");
  assert.ok(resolved.resolved_at, "resolved_at 이 안 찍혔다");
  assert.equal(resolved.resolved_by, "사람:윤상민");
  ok("M10 반려 처리 — state·resolved_at·resolved_by 기록");

  // ── M4·M5 반려한 것은 되살아나지 않는다 (이 파일의 핵심) ──
  const before = await rowOf(m1.id, "k-알파");
  assert.equal(await store.upsertFinding(m1.id, "mismatch", F({ summary: "또 발견" })), "skipped");
  const after = await rowOf(m1.id, "k-알파");
  assert.equal(after.state, "rejected", "반려한 발견이 되살아났다 — 관리기가 사람 판단을 무시한다");
  assert.equal(Number(after.seen_count), Number(before.seen_count) + 1, "관측 자체는 남아야 한다");
  assert.ok(after.resolved_at, "반려 시각이 지워졌다");
  ok("M4·M5 반려는 영속 — 되살아나지 않고, 관측 카운트만 오른다");

  // ── M6 accepted 는 되살아난다(고쳤는데 또 발견 = 새 사실) ──
  const acc = await rowOf(m1.id, "k-알파", "cat-a->cat-b");
  await store.resolveFinding(acc.id, "accepted", "사람:윤상민");
  assert.equal((await rowOf(m1.id, "k-알파", "cat-a->cat-b")).state, "accepted");
  assert.equal(await store.upsertFinding(m1.id, "mismatch", F({ dedup_key: "cat-a->cat-b" })), "again");
  const reopened = await rowOf(m1.id, "k-알파", "cat-a->cat-b");
  assert.equal(reopened.state, "open", "accepted 후 재발견인데 안 열렸다 — 안 고쳐졌거나 재발한 것이다");
  assert.equal(reopened.resolved_at, null, "재개된 발견에 옛 처리시각이 남았다");
  ok("M6 accepted 후 재발견 — 다시 열린다");

  // ── M7 resolved 도 되살아난다 ──
  const res2 = await rowOf(m2.id, "k-알파");
  await store.resolveFinding(res2.id, "resolved", "사람:윤상민");
  assert.equal(await store.upsertFinding(m2.id, "outdated", F()), "again");
  assert.equal((await rowOf(m2.id, "k-알파")).state, "open");
  ok("M7 resolved 후 재발견 — 다시 열린다");

  // ── 목록: 기본은 열린 것만 ──
  const open = await store.listFindings({});
  assert.ok(open.every((f) => f.state === "open"), "기본 목록에 닫힌 발견이 섞였다");
  assert.ok(open.length >= 2);
  const rejected = await store.listFindings({ state: "rejected" });
  assert.equal(rejected.length, 1);
  ok("목록 — 기본은 열린 것만, state 지정 시 그것만");

  // ── 현황 집계 ──
  const ov = await store.managerOverview();
  assert.equal(ov.managers, 2);
  assert.equal(ov.enabled, 2);
  assert.equal(ov.open.total, open.length);
  ok("현황 집계 — 관리기 수·열린 발견 수");

  // ── M15 지식의 분류는 하나다. 옛 연결은 감사 기록에서 복구할 수 있어야 한다. ──
  await itemsPool.query(`INSERT INTO category(key, name) VALUES('cat-old','옛'),('cat-new','새')`);
  await itemsPool.query(`INSERT INTO knowledge(name) VALUES('k-이동')`);
  const oldId = (await itemsPool.query(`SELECT id FROM category WHERE key='cat-old'`)).rows[0].id;
  const newId = (await itemsPool.query(`SELECT id FROM category WHERE key='cat-new'`)).rows[0].id;
  await itemsPool.query(
    `INSERT INTO knowledge_category(name, category_id, state) VALUES('k-이동',$1,'confirmed')`, [oldId]);

  const { applyAction } = await import("../dist/builtin-apps/distill/server/manage/run-manager.js");
  const applied = await applyAction(
    { op: "move_category", name: "k-이동", from_category_id: oldId, to_category_id: newId }, "itest");
  assert.equal(applied, true, "분류 이동이 적용되지 않았다");
  const links = async () => (await itemsPool.query(
    `SELECT category_id, state, mapped_by FROM knowledge_category WHERE name='k-이동'`)).rows;
  const previous = { category_id: oldId, state: "confirmed", mapped_by: "rule" };
  const current = { category_id: newId, state: "confirmed", mapped_by: "rule" };
  assert.deepEqual(await links(), [current]);
  const log = await itemsPool.query(
    `SELECT before, after FROM org_content_audit
      WHERE entity='knowledge' AND entity_key='k-이동' AND op='link_category' AND actor='itest'`);
  assert.deepEqual(log.rows, [{ before: previous, after: current }]);
  const move = log.rows[0];
  const restored = await applyAction({
    op: "move_category", name: "k-이동",
    from_category_id: move.after.category_id, to_category_id: move.before.category_id,
  }, "itest");
  assert.equal(restored, true, "감사 기록에 남은 분류를 복구할 수 없다");
  assert.deepEqual(await links(), [previous]);
  ok("M15 분류 이동 — 새 연결 하나만 남고, 감사 기록으로 옛 분류를 복구한다");

  // ── M16 비가역 op 는 자동 적용하지 않는다 ──
  assert.equal(await applyAction({ op: "review_knowledge", name: "k-이동" }, "itest"), false);
  assert.equal(await applyAction({ op: "delete_knowledge", name: "k-이동" }, "itest"), false);
  assert.equal(await applyAction(null, "itest"), false);
  ok("M16·M17 비가역·미지 op 는 적용 안 함");

  console.log(`\n${pass} passed`);
  await itemsPool.end();
} finally {
  try { sh(`docker rm -f -v ${CNAME}`); } catch { /* */ }
}
