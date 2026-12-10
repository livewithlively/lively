// 인증 후보 줄(#5999) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=… node src/org/collect/unit-readers.pg-test.mjs
//
// 사양(프로젝트 #5999 «설계 방향 결정»):
//  ① 단위의 담당 후보는 구성원이 아니라 «인증 하나» 다 — 인증마다 수집기가 따로 있고(구성원 토큰은 사람마다 하나),
//     단위마다 읽을 수 있는 수집기 여럿 중 켜져 있고 끊기지 않은 첫 수집기 하나만 그 단위를 읽는다.
//  ② 구성원 토큰 수집기가 본 단위는 그 토큰 주인이 «볼 수 있는 사람» 이다. 수집기가 넣는 자료는 단위의 공개범위대로 열린다.
//  ③ 조직 토큰(봇)은 «읽을 수 있다» 만 증명한다 — 그 자료의 공개범위는 종전대로 수집기 쪽 정책이다.
//  ④ 범위를 좁혔다고(읽지 않기로 함) 볼 수 있는 사람에서 빠지지 않는다. 더는 보이지 않을 때만 빠진다.
//
// 엣지 표(행마다 시험 하나):
//  R1 두 구성원 토큰이 겹치는 그릇(X 둘 다 · Y A만 · Z B만)을 훑으면 단위 셋 · 후보 줄 · 볼 수 있는 사람이 본 대로 선다
//  R2 겹치는 단위 X 는 한 수집기만 맡는다(먼저 본 쪽) · 혼자 보는 단위는 그 수집기가 맡는다
//  R3 담당 수집기를 끄면 X 는 다른 수집기로 넘어가고 «새로 맡은 단위» 다(mine=false)
//  R4 읽은 위치는 지금 담당만 적는다 · 적은 뒤에는 mine=true
//  R5 수집기가 넣은 새 자료는 단위에 이어지고 «볼 수 있는 사람만» 단위면 확인된 구성원(A·B)만 본다
//  R5b 같은 자료를 다시 넣어도 한 행 · 대상 그대로
//  R6 범위를 좁힌 목록(also_visible)은 후보 줄에서만 빼고 볼 수 있는 사람은 남긴다 → X 는 B 수집기가 맡는다
//  R7 완전한 목록에서 사라진 그릇은 후보 줄·볼 수 있는 사람 둘 다 빠지고, 이미 모은 자료도 그 사람에게 닫힌다
//  R8 조직 토큰 수집기의 목록은 후보 줄만(볼 수 있는 사람 없음) · 그 자료는 잇기만 하고 공개범위를 건드리지 않는다
//  R9 줄이 있는 조직 토큰 수집기가 구성원 토큰보다 먼저 맡는다 · 설정 범위로만 덮는(목록을 올린 적 없는) 수집기는 맨 뒤다
//  R9b 목록을 올린 수집기는 줄이 없는 단위를 «설정 범위가 비었다» 는 이유로 덮지 않는다
//  R10 수집기가 전부 끊겨도 토큰으로만 확인된 사람(ai=false)은 AI 계정 담당이 되지 않는다
//  R11 메일 수집기 — 그릇 없는 항목이 자격 주인의 메일함 단위(«나만»)로 이어지고 주인만 본다
//  R12 새로 맡은 단위를 어디부터 읽나 — 위치가 다 있으면 가장 이른 때 · 하나라도 없으면 처음부터(null)
//  R13 «모두» 단위(공개 채널)의 새 자료는 잠기지 않는다
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const store = await import(`${DIST}/org/collect/unit-store.js`);
const readers = await import(`${DIST}/org/collect/unit-readers.js`);
const { mirrorSourceV6, setSourceMirrorHook } = await import(`${DIST}/v6/mirror/mirror-source.js`);
const { canSeeSource } = await import(`${DIST}/v6/source-store.js`);
const { invalidateSourceVisRules } = await import(`${DIST}/v6/source-vis-policy.js`);
const { invalidateVisAxes } = await import(`${DIST}/v6/visibility-axes.js`);
const { listConnectorRuns } = await import(`${DIST}/connectors/run-tracker.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const A = "__ur_pg_a__", B = "__ur_pg_b__", C = "__ur_pg_c__";
const MEMBERS = [A, B, C];
const HOST = "pgtest-ur.example";            // 깃허브 인스턴스(호스트) — 이 시험만 쓰는 값
const TEAM = "T_URPG";                        // 슬랙 팀(인스턴스)
const KEYS = ["pgtest-ur-gh-a", "pgtest-ur-gh-b", "pgtest-ur-gh-org", "pgtest-ur-gh-legacy", "pgtest-ur-gmail-c", "pgtest-ur-slack-a", "pgtest-ur-gh-new", "pgtest-ur-gh-org2"];
const emailOf = (m) => `${m}@urpg.test`;

const mkCollector = async (key, preset, member, o = {}) => Number((await itemsPool.query(
  `INSERT INTO org_collector(key, preset_key, instance_key, enabled, config, unit_managed)
   VALUES($1,$2,$1,$3,$4::jsonb,$5) RETURNING id`,
  [key, preset, o.enabled ?? true, JSON.stringify({ ...(member ? { token_source: `member:${member}` } : {}), ...(o.config ?? {}) }), o.managed ?? true])).rows[0].id);
const repo = (ref) => ({ ref, name: ref, kind: "repo" });
const unitBy = async (ref, app = "github", inst = HOST) => (await itemsPool.query(
  `SELECT * FROM collect_unit WHERE app=$1 AND instance=$2 AND ref=$3`, [app, inst, ref])).rows[0];
const readerIds = async (unitId) => (await itemsPool.query(
  `SELECT collector_id FROM collect_unit_reader WHERE unit_id=$1 ORDER BY collector_id`, [unitId])).rows.map((r) => Number(r.collector_id));
const viewers = async (unitId) => (await itemsPool.query(
  `SELECT member_id, via, ai, verified_at FROM collect_unit_member WHERE unit_id=$1 ORDER BY member_id`, [unitId])).rows;
const assignedRefs = async (cid) => (await readers.collectorAssignedUnits(cid)).map((u) => u.ref).sort();
const audience = async (sid) => (await itemsPool.query(
  `SELECT member_id FROM source_member WHERE source_id=$1 ORDER BY 1`, [sid])).rows.map((r) => r.member_id);
const srcRow = async (system, inst, ext) => (await itemsPool.query(
  `SELECT id, visibility FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id=$3`, [system, inst, ext])).rows;
const ghItem = (repoFull, n, body = "본문") => ({
  type: "message", provenance: { category: "vcs", system: "github", instance: HOST, external_id: `${repoFull}#${n}` },
  title: `이슈 ${n}`, body, occurred_at: "2026-12-01T01:00:00Z", fields: {}, container_ref: repoFull, container_name: repoFull,
});
/** 수집기 실행이 하는 대로 — 훅을 건 채 항목마다 트랜잭션 하나로 자료를 넣는다(connector-mirror.mirrorExternalToV6 의 뼈대). */
const mirrorWith = async (hook, system, items) => {
  setSourceMirrorHook(hook);
  const client = await itemsPool.connect();
  try {
    for (const it of items) {
      await client.query("BEGIN");
      try { await mirrorSourceV6(client, it, system, it.provenance.external_id); await client.query("COMMIT"); }
      catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
    }
  } finally { client.release(); setSourceMirrorHook(null); }
};

async function cleanup() {
  await itemsPool.query(`DELETE FROM collect_unit WHERE (app='github' AND instance=$1) OR (app='slack' AND instance=$2)
                           OR (app='gmail' AND lower(ref) = ANY($3::text[]))`, [HOST, TEAM, MEMBERS.map(emailOf)]);
  await itemsPool.query(`DELETE FROM source WHERE (external_system='github' AND external_instance=$1)
                           OR (external_system='slack' AND external_instance=$2)
                           OR (external_system='gmail' AND external_id LIKE 'urpg-%')`, [HOST, TEAM]);
  await itemsPool.query(`DELETE FROM connector_run WHERE collector_id IN (SELECT id FROM org_collector WHERE key = ANY($1::text[]))`, [KEYS]).catch(() => {});
  await itemsPool.query(`DELETE FROM org_collector WHERE key = ANY($1::text[])`, [KEYS]);
  await itemsPool.query(`DELETE FROM collect_assignee_state WHERE member_id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`DELETE FROM org_member WHERE id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`UPDATE org_runtime_config SET visibility_axes = visibility_axes - 'source' WHERE id=1`).catch(() => {});
  invalidateSourceVisRules(); invalidateVisAxes();
}

try {
  await listConnectorRuns();   // connector_run 표는 첫 사용 때 만들어진다
  await cleanup();
  for (const m of MEMBERS) {
    await itemsPool.query(`INSERT INTO org_member(id, email, display_name) VALUES($1,$2,$1) ON CONFLICT DO NOTHING`, [m, emailOf(m)]);
  }
  //  자료 공개범위 적용은 기본이 켜짐이다(끈 설정이 남아 있으면 걷는다) — «누가 보나» 를 canSeeSource 로 되읽으려면 읽기가 걸러야 한다.
  await itemsPool.query(`UPDATE org_runtime_config SET visibility_axes = visibility_axes - 'source' WHERE id=1`).catch(() => {});
  invalidateVisAxes();

  const colA = await mkCollector("pgtest-ur-gh-a", "github", A);
  const colB = await mkCollector("pgtest-ur-gh-b", "github", B);
  const listA = (items, o = {}) => readers.recordCollectorListing({ collector_id: colA, app: "github", instance: HOST, member: A, items, authoritative: true, ...o });
  const listB = (items, o = {}) => readers.recordCollectorListing({ collector_id: colB, app: "github", instance: HOST, member: B, items, authoritative: true, ...o });

  // ── R1 ──
  {
    const ra = await listA([repo("org/x"), repo("org/y")], { complete: true });
    const rb = await listB([repo("org/x"), repo("org/z")], { complete: true });
    const x = await unitBy("org/x"), y = await unitBy("org/y"), z = await unitBy("org/z");
    const vx = await viewers(x.id), vy = await viewers(y.id), vz = await viewers(z.id);
    chk("R1 두 구성원 토큰이 겹치는 그릇을 훑으면 단위 셋 · 수집 중 · 수집기 경로 · 첫 공개범위는 «모두»(수집기 자료의 종전 기본 그대로)",
      ra.created === 2 && rb.created === 1 && [x, y, z].every((u) => u.state === "active" && u.route === "lively_collector" && u.visibility === "all"),
      JSON.stringify({ ra, rb, x: { s: x?.state, r: x?.route, v: x?.visibility } }));
    chk("R1b 후보 줄 — X 는 두 수집기 · Y 는 A 수집기 · Z 는 B 수집기",
      JSON.stringify(await readerIds(x.id)) === JSON.stringify([colA, colB].sort((p, q) => p - q))
      && JSON.stringify(await readerIds(y.id)) === JSON.stringify([colA]) && JSON.stringify(await readerIds(z.id)) === JSON.stringify([colB]),
      JSON.stringify({ x: await readerIds(x.id), y: await readerIds(y.id), z: await readerIds(z.id) }));
    chk("R1c 볼 수 있는 사람 — 토큰 주인이 확인된 채로 선다(via collector · AI 후보 아님)",
      vx.length === 2 && vx.every((v) => v.via === "collector" && v.ai === false && v.verified_at != null)
      && vy.map((v) => v.member_id).join() === A && vz.map((v) => v.member_id).join() === B,
      JSON.stringify({ vx, vy, vz }));
    const lst = (await itemsPool.query(`SELECT unit_listed_at FROM org_collector WHERE id=$1`, [colA])).rows[0];
    chk("R1d 목록을 올린 수집기로 적힌다(unit_listed_at)", lst.unit_listed_at != null);
  }

  // ── R0 기본은 «모두» — 좁히지 않은 단위의 자료는 잠기지 않는다 · 사람이 좁힌 단위만 잠긴다 ──
  {
    const hook = readers.makeCollectorSourceLinker({ collector_id: colA, member: A });
    await mirrorWith(hook, "github", [ghItem("org/x", 900)]);
    const r = await srcRow("github", HOST, "org/x#900");
    chk("R0 좁히지 않은 저장소 단위의 새 자료는 열려 있다 — 그 그릇을 못 보는 구성원(C)도 본다(수집기 자료의 종전 기본)",
      r[0]?.visibility === "open" && (await audience(r[0].id)).length === 0 && (await canSeeSource(r[0].id, C)), JSON.stringify({ r }));
    //  아래 R5~R7·R18 은 «사람이 그 단위를 볼 수 있는 사람만 으로 좁힌 뒤» 의 동작을 본다.
    await itemsPool.query(`UPDATE collect_unit SET visibility='viewers', updated_by=$2 WHERE app='github' AND instance=$1 AND ref = ANY($3::text[])`,
      [HOST, A, ["org/x", "org/y", "org/z"]]);
  }

  // ── R2 ──
  {
    const a = await assignedRefs(colA), b = await assignedRefs(colB);
    chk("R2 겹치는 단위 X 는 한 수집기만 맡는다(먼저 본 A) · 혼자 보는 단위는 그 수집기가 맡는다",
      JSON.stringify(a) === JSON.stringify(["org/x", "org/y"]) && JSON.stringify(b) === JSON.stringify(["org/z"]), JSON.stringify({ a, b }));
  }

  // ── R4(읽은 위치) — R3 앞에 둔다: A 가 X·Y 를 읽었다고 적은 뒤 넘어가는 것을 본다 ──
  {
    const before = await readers.collectorAssignedUnits(colA);
    const x = await unitBy("org/x"), z = await unitBy("org/z");
    const n = await readers.markCollectorRead(colA, [x.id, (await unitBy("org/y")).id, z.id], "2026-12-05T00:00:00Z");
    const after = await readers.collectorAssignedUnits(colA);
    const zRow = await unitBy("org/z");
    chk("R4 읽은 위치는 지금 담당만 적는다(X·Y 둘 · 남의 단위 Z 는 그대로) · 적은 뒤에는 mine",
      before.every((u) => u.mine === false) && n === 2 && after.every((u) => u.mine === true) && zRow.read_by == null && zRow.read_at == null,
      JSON.stringify({ before: before.map((u) => u.mine), n, after: after.map((u) => u.mine), z: { by: zRow.read_by } }));
  }

  // ── R3 ──
  {
    await itemsPool.query(`UPDATE org_collector SET enabled=false WHERE id=$1`, [colA]);
    const b = await readers.collectorAssignedUnits(colB);
    const x = b.find((u) => u.ref === "org/x");
    const a = await assignedRefs(colA);
    chk("R3 담당 수집기를 끄면 X 는 다른 수집기(B)로 넘어가고 «새로 맡은 단위» 다(mine=false · 읽은 위치는 A 가 남긴 것)",
      !!x && x.mine === false && x.read_at === "2026-12-05T00:00:00.000Z" && a.length === 0 && !b.some((u) => u.ref === "org/y"),
      JSON.stringify({ b: b.map((u) => [u.ref, u.mine, u.read_at]), a }));
    chk("R12 새로 맡은 단위를 어디부터 읽나 — 위치가 다 있으면 가장 이른 때 · 하나라도 없으면 처음부터",
      readers.takeoverSince([{ read_at: "2026-12-05T00:00:00.000Z", last_item_at: "2026-12-03T00:00:00.000Z" }, { read_at: "2026-12-04T00:00:00.000Z", last_item_at: null }]) === "2026-12-03T00:00:00.000Z"
      && readers.takeoverSince([{ read_at: "2026-12-05T00:00:00.000Z", last_item_at: null }, { read_at: null, last_item_at: null }]) === null
      && readers.takeoverSince([]) === null);
    await itemsPool.query(`UPDATE org_collector SET enabled=true WHERE id=$1`, [colA]);
  }

  // ── R5 · R5b ──
  let sidX1;
  {
    const hook = readers.makeCollectorSourceLinker({ collector_id: colA, member: A });
    await mirrorWith(hook, "github", [ghItem("org/x", 1), ghItem("org/y", 1)]);
    const rx = await srcRow("github", HOST, "org/x#1"), ry = await srcRow("github", HOST, "org/y#1");
    sidX1 = rx[0]?.id;
    const x = await unitBy("org/x");
    const link = (await itemsPool.query(`SELECT audience FROM collect_unit_source WHERE unit_id=$1 AND source_id=$2`, [x.id, sidX1])).rows[0];
    chk("R5 수집기가 넣은 새 자료는 단위에 이어지고(공개범위를 단위가 정한다) 확인된 구성원만 본다 — X 는 A·B · Y 는 A",
      rx.length === 1 && link?.audience === true && rx[0].visibility === "members"
      && JSON.stringify(await audience(sidX1)) === JSON.stringify([A, B]) && JSON.stringify(await audience(ry[0].id)) === JSON.stringify([A]),
      JSON.stringify({ rx, link, ax: await audience(sidX1), ay: ry[0] && await audience(ry[0].id) }));
    chk("R5c 읽기도 그렇게 거른다 — X 의 자료를 A·B 는 보고 C 는 못 본다 · Y 의 자료를 B 는 못 본다",
      (await canSeeSource(sidX1, A)) && (await canSeeSource(sidX1, B)) && !(await canSeeSource(sidX1, C)) && !(await canSeeSource(ry[0].id, B)));
    await mirrorWith(hook, "github", [ghItem("org/x", 1, "고친 본문")]);
    const again = await srcRow("github", HOST, "org/x#1");
    chk("R5b 같은 자료를 다시 넣어도 한 행 · 대상 그대로",
      again.length === 1 && again[0].id === sidX1 && JSON.stringify(await audience(sidX1)) === JSON.stringify([A, B]), JSON.stringify({ again }));
    chk("R5d 훅이 이번에 본 단위를 돌려준다(읽은 위치를 적을 재료)", hook.unitIds().length === 2);
  }

  // ── R6 ──
  {
    const r = await listA([repo("org/y")], { complete: true, also_visible: ["org/x"] });
    const x = await unitBy("org/x");
    const vx = (await viewers(x.id)).map((v) => v.member_id);
    chk("R6 범위를 좁힌 목록은 후보 줄에서만 빼고 볼 수 있는 사람은 남긴다 → X 는 B 수집기가 맡는다 · A 는 여전히 X 의 자료를 본다",
      r.left === 1 && JSON.stringify(await readerIds(x.id)) === JSON.stringify([colB]) && vx.includes(A)
      && (await assignedRefs(colB)).includes("org/x") && !(await assignedRefs(colA)).includes("org/x") && (await canSeeSource(sidX1, A)),
      JSON.stringify({ r, readers: await readerIds(x.id), vx }));
  }

  // ── R7 ──
  {
    const r = await listA([repo("org/y")], { complete: true });     // X 가 A 에게 더는 보이지 않는다
    const x = await unitBy("org/x");
    const vx = (await viewers(x.id)).map((v) => v.member_id);
    chk("R7 완전한 목록에서 사라진 그릇은 볼 수 있는 사람에서도 빠지고, 이미 모은 자료도 그 사람에게 닫힌다(B 는 그대로 본다)",
      !vx.includes(A) && vx.includes(B) && JSON.stringify(await audience(sidX1)) === JSON.stringify([B])
      && !(await canSeeSource(sidX1, A)) && (await canSeeSource(sidX1, B)) && r.audience_changed >= 1,
      JSON.stringify({ r, vx, aud: await audience(sidX1) }));
    const empty = await listA([], { complete: true });               // 빈 답은 «다 빠졌다» 가 아니다
    const y = await unitBy("org/y");
    chk("R7b 빈 목록의 complete 는 무시한다 — 못 읽은 답으로 다 빠지지 않는다",
      empty.left === 0 && (await readerIds(y.id)).includes(colA) && (await viewers(y.id)).some((v) => v.member_id === A));
  }

  // ── R8 · R9 ──
  {
    //  조직 토큰 수집기는 단위 관리 수집기가 아니다(봇처럼 제 설정대로 다 읽는다) — 목록만 올린다. 그래서 «목록을 올렸다» 가 근거다.
    const colOrg = await mkCollector("pgtest-ur-gh-org", "github", null, { managed: false });
    const ro = await readers.recordCollectorListing({
      collector_id: colOrg, app: "github", instance: HOST, member: null, items: [repo("org/y"), repo("org/w")], complete: true, authoritative: true });
    const w = await unitBy("org/w"), y = await unitBy("org/y");
    chk("R8 조직 토큰 수집기의 목록은 후보 줄만 올린다 — 볼 수 있는 사람은 생기지 않는다(새 단위 W 는 볼 사람 0명)",
      ro.viewers_added === 0 && (await viewers(w.id)).length === 0 && (await readerIds(w.id)).join() === String(colOrg), JSON.stringify({ ro, vw: await viewers(w.id) }));
    const hook = readers.makeCollectorSourceLinker({ collector_id: colOrg, member: null });
    await mirrorWith(hook, "github", [ghItem("org/w", 7)]);
    const rw = await srcRow("github", HOST, "org/w#7");
    const link = (await itemsPool.query(`SELECT audience FROM collect_unit_source WHERE unit_id=$1 AND source_id=$2`, [w.id, rw[0].id])).rows[0];
    chk("R8b 조직 토큰 수집기의 자료는 잇기만 한다 — 공개범위는 수집기 쪽 정책 그대로(정책이 없으니 열림)",
      link?.audience === false && rw[0].visibility === "open" && (await audience(rw[0].id)).length === 0, JSON.stringify({ link, rw }));
    chk("R9 줄이 있는 조직 토큰 수집기가 구성원 토큰보다 먼저 맡는다(Y: 조직 수집기 · A 수집기는 Y 를 읽지 않는다)",
      (await assignedRefs(colOrg)).includes("org/y") && !(await assignedRefs(colA)).includes("org/y"),
      JSON.stringify({ org: await assignedRefs(colOrg), a: await assignedRefs(colA) }));

    //  목록을 올린 적 없는 옛 수집기(설정 범위가 비어 «전부 덮는다» 로 읽히는 것) — 실제로 본 수집기 뒤에 선다.
    const colLegacy = await mkCollector("pgtest-ur-gh-legacy", "github", null, { managed: false });
    const units = await store.loadUnits(itemsPool, `u.app='github' AND u.instance=$1`, [HOST]);
    const { plans } = await store.planUnits(units);
    const z = units.find((u) => u.ref === "org/z");
    chk("R9c 설정 범위로만 덮는 수집기는 맨 뒤다 — Z 는 실제로 본 B 수집기가 맡는다(옛 수집기가 가로채지 않는다)",
      plans.get(z.id)?.assignee?.kind === "collector" && plans.get(z.id).assignee.collector_id === colB, JSON.stringify(plans.get(z.id)));
    //  R9b — 조직 수집기는 목록을 올렸으므로 줄이 없는 Z 를 덮지 않는다: B 수집기를 끄면 Z 는 옛 수집기(설정 범위)로만 넘어간다.
    await itemsPool.query(`UPDATE org_collector SET enabled=false WHERE id=$1`, [colB]);
    const p2 = (await store.planUnits(await store.loadUnits(itemsPool, `u.id=$1`, [z.id]))).plans.get(z.id);
    chk("R9b 목록을 올린 수집기는 줄이 없는 단위를 덮지 않는다 — B 를 끄면 Z 는 (목록을 올린 조직 수집기가 아니라) 옛 수집기 몫이다",
      p2?.assignee?.kind === "collector" && p2.assignee.collector_id === colLegacy, JSON.stringify(p2));
    await itemsPool.query(`UPDATE org_collector SET enabled=true WHERE id=$1`, [colB]);
    await itemsPool.query(`DELETE FROM org_collector WHERE id = ANY($1::bigint[])`, [[colLegacy, colOrg]]);
  }

  // ── R10 ──
  {
    //  Z 의 수집기(B)가 자격 실패로 끊겼다 — 구성원 후보로 넘어가지만, B 는 토큰으로만 확인된 사람(ai=false)이라 AI 계정 담당이 아니다.
    await itemsPool.query(`INSERT INTO connector_run(system, status, finished_at, log, collector_id) VALUES('github','error',now(),$1,$2)`,
      ["GitHub 저장소 목록 401 Bad credentials", colB]);
    const z = await unitBy("org/z");
    const p = (await store.planUnits(await store.loadUnits(itemsPool, `u.id=$1`, [z.id]))).plans.get(z.id);
    const mine = (await store.listAssignedUnits(B)).map((u) => u.ref);
    chk("R10 수집기가 전부 끊겨도 토큰으로만 확인된 사람은 AI 계정 담당이 되지 않는다(담당 없음 · B 의 AI 실행에 Z 가 없다)",
      p?.assignee == null && p.reason === "no_viewer" && !mine.includes("org/z"), JSON.stringify({ p, mine }));
    await itemsPool.query(`DELETE FROM connector_run WHERE collector_id=$1`, [colB]);
  }

  // ── R14 · R15 끊김으로 보는 것 — 자동 정지 · 주인이 나감 · 자격이 없어짐 ──
  {
    const x = await unitBy("org/x");           // 후보 줄: B 수집기뿐(A 는 R6·R7 에서 빠졌다)
    await listA([repo("org/x"), repo("org/y")], { complete: true });   // A 가 다시 본다 → 후보 줄 B(먼저) · A
    const who = async () => (await store.planUnits(await store.loadUnits(itemsPool, `u.id=$1`, [x.id]))).plans.get(x.id)?.assignee?.collector_id;
    const w0 = await who();
    await itemsPool.query(
      `INSERT INTO org_cron(id, label, action, enabled, auto_disabled_at, auto_disabled_reason)
       VALUES($1,'pgtest-ur','connector_sync',false,now(),'연속 실패')
       ON CONFLICT (tenant_id, id) DO UPDATE SET enabled=false, auto_disabled_at=now()`, [`collector-${colB}`]);
    const stalledRow = (await itemsPool.query(`SELECT 1 FROM org_cron WHERE id=$1 AND enabled=false AND auto_disabled_at IS NOT NULL`, [`collector-${colB}`])).rows.length;
    const w1 = await who();
    chk("R14 담당 수집기의 자동 수집이 연속 실패로 멈추면(자동 정지) 끊김이다 — 그 단위는 다음 인증(A 수집기)이 이어받는다",
      w0 === colB && stalledRow === 1 && w1 === colA, JSON.stringify({ w0, stalledRow, w1, colA, colB }));
    await itemsPool.query(`DELETE FROM org_cron WHERE id=$1`, [`collector-${colB}`]);
    await itemsPool.query(`UPDATE org_member SET state='inactive' WHERE id=$1`, [B]);
    const w2 = await who();
    await itemsPool.query(`UPDATE org_member SET state='active' WHERE id=$1`, [B]);
    chk("R15 토큰 주인이 나가면(비활성 구성원) 그 수집기는 끊김이다 — 다음 인증이 이어받고, 돌아오면 다시 맡는다",
      w2 === colA && (await who()) === colB, JSON.stringify({ w2 }));
    await itemsPool.query(`INSERT INTO connector_run(system, status, finished_at, log, collector_id) VALUES('github','error',now(),$1,$2)`,
      [`${B} 의 GitHub 연결이 없습니다 [외부 앱 연결 ▸ GitHub]`, colB]);
    const w3 = await who();
    await itemsPool.query(`DELETE FROM connector_run WHERE collector_id=$1`, [colB]);
    chk("R15b 주인이 연결을 지워 «연결이 없습니다» 로 끝난 수집기도 끊김이다", w3 === colA, JSON.stringify({ w3 }));
  }

  // ── R19 사람이 손대지 않은 옛 이관 단위는 «모두» 로 다시 정한다 — 사람이 정한 단위 · 이미 잠긴 자료가 있는 단위는 그대로 ──
  {
    const mk = async (ref, by) => Number((await itemsPool.query(
      `INSERT INTO collect_unit(app, instance, ref, kind, name, route, state, visibility, updated_by)
       VALUES('github',$1,$2,'repo',$2,'lively_collector','active','viewers',$3) RETURNING id`, [HOST, ref, by])).rows[0].id);
    const old = await mk("org/old", "system:collect-unit-migrate");        // 옛 이관이 종류별 첫 제안으로 적어 둔 채 그대로
    const human = await mk("org/human", A);                                  // 사람이 «볼 수 있는 사람만» 으로 정했다
    const locked = await mk("org/locked", "system:collect-unit-migrate");  // 손대지 않았지만 이 단위가 잠근 자료가 이미 있다
    const seed = await srcRow("github", HOST, "org/x#900");
    await itemsPool.query(`INSERT INTO collect_unit_source(unit_id, source_id, audience) VALUES($1,$2,true)`, [locked, seed[0].id]);
    await listA([repo("org/y"), repo("org/s1"), repo("org/s2"), repo("org/old"), repo("org/human"), repo("org/locked")], { complete: true, also_visible: ["org/x"] });
    const v = async (id) => (await itemsPool.query(`SELECT visibility FROM collect_unit WHERE id=$1`, [id])).rows[0].visibility;
    chk("R19 손대지 않은 옛 이관 단위만 «모두» 로 — 잘 돌던 워크스페이스에서 새 자료가 갑자기 잠기지 않는다 · 사람이 정한 값과 이미 잠긴 자료는 건드리지 않는다",
      (await v(old)) === "all" && (await v(human)) === "viewers" && (await v(locked)) === "viewers",
      JSON.stringify({ old: await v(old), human: await v(human), locked: await v(locked) }));
    await itemsPool.query(`DELETE FROM collect_unit_source WHERE unit_id=$1`, [locked]);
  }

  // ── R16 훅이 실패하면 자료를 넣지 않는다(닫는 쪽) ──
  {
    //  없는 수집기 id → 단위의 후보 줄을 못 올린다(FK). 삼키고 자료만 넣으면 그 글은 정책 도장(열림)대로 태어나 영영 안 닫힌다.
    const hook = readers.makeCollectorSourceLinker({ collector_id: 2147480000, member: A });
    let threw = false;
    try { await mirrorWith(hook, "github", [ghItem("org/never", 1)]); } catch { threw = true; }
    const rows = await srcRow("github", HOST, "org/never#1");
    chk("R16 훅이 단위에 잇지 못하면 던지고, 그 항목의 자료 행은 생기지 않는다(열린 채 태어나지 않는다)", threw && rows.length === 0, JSON.stringify({ threw, rows }));
    const hook2 = readers.makeCollectorSourceLinker({ collector_id: colA, member: A });
    const noBox = { ...ghItem("org/x", 99), container_ref: undefined, provenance: { category: "vcs", system: "github", instance: HOST, external_id: "nobox#99" } };
    await mirrorWith(hook2, "github", [noBox]);
    chk("R16b 그릇이 없는 항목은 잇지 않고 그대로 넣는다(단위가 없는 자료 — 정책 도장대로)", (await srcRow("github", HOST, "nobox#99")).length === 1);
  }

  // ── R17 담당에서 빠졌다 돌아온 단위는 «내가 읽던 단위» 가 아니다 ──
  {
    await listA([repo("org/y"), repo("org/s1"), repo("org/s2")], { complete: true, also_visible: ["org/x"] });
    const s1 = await unitBy("org/s1"), s2 = await unitBy("org/s2");
    await readers.markCollectorRead(colA, [s1.id, s2.id], "2026-12-06T00:00:00Z");
    const m0 = (await readers.collectorAssignedUnits(colA)).filter((u) => u.ref.startsWith("org/s")).map((u) => [u.ref, u.mine]);
    await itemsPool.query(`UPDATE collect_unit SET state='excluded' WHERE id=$1`, [s1.id]);          // 사람이 s1 을 뺐다
    await readers.markCollectorRead(colA, [s2.id], "2026-12-08T00:00:00Z");                           // 그 사이 s2 만 읽으며 앞서 갔다
    await itemsPool.query(`UPDATE collect_unit SET state='active' WHERE id=$1`, [s1.id]);            // s1 을 되돌렸다
    const m1 = Object.fromEntries((await readers.collectorAssignedUnits(colA)).filter((u) => u.ref.startsWith("org/s")).map((u) => [u.ref, u]));
    chk("R17 한동안 내 몫이 아니었던 단위는 새로 맡은 단위로 본다 — 수집기의 읽은 위치가 아니라 그 단위의 읽은 위치(빠지기 전)부터 다시 읽는다",
      JSON.stringify(m0) === JSON.stringify([["org/s1", true], ["org/s2", true]])
      && m1["org/s1"]?.mine === false && m1["org/s1"]?.read_at === "2026-12-06T00:00:00.000Z" && m1["org/s2"]?.mine === true,
      JSON.stringify({ m0, s1: m1["org/s1"], s2: m1["org/s2"] }));
    const n0 = await readers.markCollectorRead(colA, [], "2026-12-09T00:00:00Z");
    const m2 = (await readers.collectorAssignedUnits(colA)).find((u) => u.ref === "org/s2");
    chk("R17b 맡은 단위를 하나도 안 적은 실행도 «마지막 성공 실행» 을 옮긴다 — 그 뒤로는 s2 도 그 실행에서 안 읽힌 단위다",
      n0 === 0 && m2?.mine === false, JSON.stringify({ n0, m2 }));
    const colN = await mkCollector("pgtest-ur-gh-new", "github", C);
    await readers.recordCollectorListing({ collector_id: colN, app: "github", instance: HOST, member: C, items: [repo("org/n1")], complete: true, authoritative: true });
    const n1 = await unitBy("org/n1");
    await readers.markCollectorRead(colN, [n1.id], "2026-12-01T00:00:00Z", { stamp: false });
    const stamp = (await itemsPool.query(`SELECT unit_read_at FROM org_collector WHERE id=$1`, [colN])).rows[0].unit_read_at;
    chk("R17c stamp:false 는 단위만 적고 수집기의 «마지막 성공 실행» 은 옮기지 않는다(단위 관리로 처음 넘어오는 실행)",
      stamp == null && (await readers.collectorAssignedUnits(colN))[0]?.mine === true, JSON.stringify({ stamp }));
  }

  // ── R18 누가 먼저 넣었나 — 조직 토큰이 먼저 넣은 자료는 구성원 토큰이 다시 읽어도 좁히지 않는다 ──
  {
    const colOrg2 = await mkCollector("pgtest-ur-gh-org2", "github", null, { managed: false });
    await mirrorWith(readers.makeCollectorSourceLinker({ collector_id: colOrg2, member: null }), "github", [ghItem("org/y", 50)]);
    await mirrorWith(readers.makeCollectorSourceLinker({ collector_id: colA, member: A }), "github", [ghItem("org/y", 50, "다시 읽음")]);
    const r = await srcRow("github", HOST, "org/y#50");
    chk("R18 조직 토큰 수집기가 먼저 넣은 자료는 열린 채 남는다 — 구성원 토큰 수집기가 다시 읽어도 조용히 닫지 않는다",
      r.length === 1 && r[0].visibility === "open" && (await canSeeSource(r[0].id, C)), JSON.stringify({ r }));
    await mirrorWith(readers.makeCollectorSourceLinker({ collector_id: colA, member: A }), "github", [ghItem("org/y", 51)]);
    await mirrorWith(readers.makeCollectorSourceLinker({ collector_id: colOrg2, member: null }), "github", [ghItem("org/y", 51, "조직이 다시 읽음")]);
    const r2 = await srcRow("github", HOST, "org/y#51");
    chk("R18b 구성원 토큰 수집기가 먼저 넣은 자료는 단위 공개범위대로 닫히고, 조직 토큰 수집기가 다시 읽어도 그대로다",
      r2.length === 1 && r2[0].visibility === "members" && !(await canSeeSource(r2[0].id, C)) && (await canSeeSource(r2[0].id, A)), JSON.stringify({ r2 }));
  }

  // ── R11 ──
  {
    const colMail = await mkCollector("pgtest-ur-gmail-c", "gmail", C);
    const hook = readers.makeCollectorSourceLinker({ collector_id: colMail, member: C, mailbox: { ref: emailOf(C).toUpperCase(), name: emailOf(C) } });
    const mail = { type: "message", provenance: { category: "mail", system: "gmail", instance: "default", external_id: "urpg-m1" },
      title: "메일 제목", body: "메일 본문", occurred_at: "2026-12-02T01:00:00Z", fields: {}, container_name: "INBOX" };
    await mirrorWith(hook, "gmail", [mail]);
    const u = await unitBy(emailOf(C), "gmail", "default");
    const r = await srcRow("gmail", "default", "urpg-m1");
    chk("R11 메일 수집기 — 그릇 없는 항목이 자격 주인의 메일함 단위(«나만» · 주소 소문자)로 이어지고 주인만 본다",
      !!u && u.kind === "mailbox" && u.visibility === "me" && u.owner_member === C && r[0]?.visibility === "members"
      && JSON.stringify(await audience(r[0].id)) === JSON.stringify([C]) && (await canSeeSource(r[0].id, C)) && !(await canSeeSource(r[0].id, A)),
      JSON.stringify({ u: u && { kind: u.kind, v: u.visibility, o: u.owner_member }, r, aud: r[0] && await audience(r[0].id) }));
  }

  // ── R13 ──
  {
    const colS = await mkCollector("pgtest-ur-slack-a", "slack", A);
    await readers.recordCollectorListing({ collector_id: colS, app: "slack", instance: TEAM, member: A,
      items: [{ ref: "C0PUB", name: "general", kind: "channel" }], complete: true, authoritative: true });
    const hook = readers.makeCollectorSourceLinker({ collector_id: colS, member: A });
    const msg = { type: "message", provenance: { category: "messenger", system: "slack", instance: TEAM, external_id: "C0PUB:1.1" },
      title: null, body: "공개 채널 글", occurred_at: "2026-12-02T01:00:00Z", fields: { channel_is_private: false }, container_ref: "C0PUB", container_name: "general" };
    await mirrorWith(hook, "slack", [msg]);
    const u = await unitBy("C0PUB", "slack", TEAM);
    const r = await srcRow("slack", TEAM, "C0PUB:1.1");
    chk("R13 «모두» 단위(공개 채널)의 새 자료는 잠기지 않는다 — 구성원 누구나 본다",
      u.visibility === "all" && r[0]?.visibility === "open" && (await canSeeSource(r[0].id, C)), JSON.stringify({ v: u?.visibility, r }));
    const priv = { ...msg, provenance: { ...msg.provenance, external_id: "G0PRIV:1.1" }, container_ref: "G0PRIV", container_name: "secret", fields: { channel_is_private: true } };
    await mirrorWith(hook, "slack", [priv]);
    const up = await unitBy("G0PRIV", "slack", TEAM);
    const rp = await srcRow("slack", TEAM, "G0PRIV:1.1");
    chk("R13b 목록에 없던 그릇의 글이 오면 단위가 그 자리에서 생긴다 — 비공개 채널은 «볼 수 있는 사람만» 이고 토큰 주인만 본다",
      up?.kind === "private_channel" && up.visibility === "viewers" && rp[0]?.visibility === "members"
      && JSON.stringify(await audience(rp[0].id)) === JSON.stringify([A]), JSON.stringify({ up: up && { k: up.kind, v: up.visibility }, rp }));
  }
} catch (e) {
  bad("예외", e?.stack ?? String(e));
} finally {
  setSourceMirrorHook(null);
  try { await cleanup(); } catch (e) { console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
