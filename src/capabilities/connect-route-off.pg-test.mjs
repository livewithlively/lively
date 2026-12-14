// #5999 구성원이 끄는 «내 AI 계정으로 모으기» — 도구(me_connect_route_set) → 저장 → 길 상태 → **집행**(담당 판정 · 수집 실행 · 확인 읽기)이
//  실제 표로 이어지는지. **실제 Postgres 필요**(기본 npm test 체인 밖). CI 의 pg 잡에서, 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/connect-route-off.pg-test.mjs
//
// 왜 이 계층인가(윤상민 2026-12-14 «클로드로 연결돼 있는데 해제 왜 못하냐»): 이 기능의 약속은 «꺼 둔 사람의 계정으로는 그 앱을 모으지 않는다» 다.
//  유닛(unit-member-off.test · connect-routes.test)은 판정에 사실을 손으로 넣는다 — 화면이 «꺼 둠» 인데 실제 칸을 아무도 읽지 않으면
//  유닛은 초록인 채로 그 사람 메일함이 계속 모인다. 그래서 도구로 끄고, 담당 판정 · 수집 실행의 문 · 확인 읽기 대기를 **되읽어** 판정한다.
//
//  사양 행
//   R1 줄 없음 = 종전 — 길은 «연결됨» · 맡은 단위에 그 메일함이 있다
//   R2 끄기 — changed:true · 같은 값은 changed:false · 칸에 {claude}
//   R3 ★ 끈 뒤 길 상태 = off · member · 권하는 길이 아니다 · 다른 앱(슬랙 · 노션) · 다른 사람의 응답은 글자까지 같다
//   R4 ★ 워크스페이스 정책이 막으면 blocked 가 먼저다(본인이 껐어도)
//   R5 ★ 집행 — «나만» 메일함 단위: 끈 주인은 담당이 아니다 · 맡은 단위에서 빠진다 · 단위는 «모을 사람 없음»(끊김이 아니다)
//   R6 ★ 집행 — 여럿이 보는 단위: 끈 1순위를 건너뛰고 2순위가 담당 · 끄지 않은 앱의 단위는 그대로
//   R7 ★ 이미 모은 자료 · 단위 · 읽은 위치 · «볼 수 있는 사람» 줄은 건드리지 않는다
//   R8 ★ 수집 실행의 문 — 끈 앱의 목록 실행 · 수집 실행은 409 와 한국어 사유 · 끄지 않은 앱 · 점검 판은 지난다 · 설정을 못 읽으면 503
//   R9 ★ 확인 읽기 — 끈 사람의 그 앱 대기는 판에 실리지 않고 주기 판도 그 사람을 고르지 않는다(대기 줄은 남는다)
//   R10 담당 판정은 받은 연결(트랜잭션)로도 같은 답을 낸다
//   R11 다시 켜기 — changed:true · 길 · 담당 · 확인 대기가 돌아온다(이어서 모은다)
//   R12 «내 계정으로 직접 사용»(tools_off)과 한 줄에 함께 산다 — 서로 덮지 않는다
//   R13 ChatGPT 길 — 스위치가 켜진 곳에서 따로 끈다(Claude 길은 그대로) · 꺼진 곳에서는 그 길이 없다(404)
//   R14 문 — 모르는 앱 · ai 길이 없는 앱 404
//   R15 ★ 다시 켠 호출만 경고(warning)를 받는다 — 끄는 호출 · 이미 켜져 있던 길을 켜는 호출에는 없다
for (const k of ["LIVELY_TENANT_HEADER_SECRET", "GOOGLE_OAUTH_RELAY_URL", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "SLACK_OAUTH_RELAY_URL", "NOTION_OAUTH_RELAY_URL"]) delete process.env[k];

const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registry } = await import(`${DIST}/capabilities/index.js`);
const st = await import(`${DIST}/org/store/member-ai-connectors.js`);
const pref = await import(`${DIST}/org/store/connect-pref.js`);
const store = await import(`${DIST}/org/collect/unit-store.js`);
const proof = await import(`${DIST}/org/collect/unit-proof.js`);
const { startCollectRun, refuseMemberOff } = await import(`${DIST}/terminal/collect-run.js`);
const { listConnectorRuns } = await import(`${DIST}/connectors/run-tracker.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const P = "__ro5999_";
const A = `${P}a`, B = `${P}b`;
const MEMBERS = [A, B];
const mail = (m) => `${m}@ro5999.test`;
const TEAM = "T_RO5999", NOTION_INST = "ro5999-notion";
const user = (id) => ({ userId: id, email: mail(id), scopes: ["memory"], projects: ["*"], tokenSource: "db" });
const STATUS = registry.get("org_connect_status");
const SET = registry.get("me_connect_route_set");
if (!STATUS || !SET) throw new Error("registry 에 org_connect_status · me_connect_route_set 이 없다");
const read = async (id = A) => {
  const r = await STATUS.handler({}, user(id));
  const by = Object.fromEntries(r.apps.map((a) => [a.app, a]));
  const ai = (app, provider) => (by[app].routes ?? []).find((x) => x.kind === "ai" && (provider === "chatgpt" ? x.provider === "chatgpt" : !x.provider)) ?? null;
  return { r, by, ai };
};
const setRoute = (id, input) => SET.handler(input, user(id));
const statusOf = async (fn) => { try { await fn(); return 200; } catch (e) { return e?.status ?? e?.statusCode ?? null; } };
const errOf = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const prefRow = async (m, app) => (await itemsPool.query(`SELECT tools_off, ai_off FROM member_connect_pref WHERE member_id=$1 AND app=$2`, [m, app])).rows[0] ?? null;
const S = (name, status) => ({ name, status });
const item = (ext, body = "본문") => ({
  type: "message", provenance: { category: "mail", system: "x", instance: "y", external_id: ext },
  title: null, body, occurred_at: "2026-12-14T01:00:00Z", fields: {},
});
const listing = (member, app, connector, instance, items) => store.recordUnitListing({ member, app, connector, instance, items, verified: true });
const unitBy = async (app, instance, ref) => (await itemsPool.query(`SELECT * FROM collect_unit WHERE app=$1 AND instance=$2 AND ref=$3`, [app, instance, ref])).rows[0];
const assigned = async (m) => (await store.listAssignedUnits(m)).map((u) => `${u.app}:${u.ref}`).sort();
const planOf = async (id) => { const u = await store.getUnit(id); return (await store.planUnits([u])).plans.get(id); };
/** 단위 쪽 사실의 지문 — 끄고 켜는 일이 건드리면 안 되는 것 전부. */
const fingerprint = async (unitIds) => JSON.stringify({
  units: (await itemsPool.query(`SELECT id, state, visibility, owner_member, cursor, read_at, read_by, last_item_at, next_at FROM collect_unit WHERE id = ANY($1::int[]) ORDER BY id`, [unitIds])).rows,
  members: (await itemsPool.query(`SELECT unit_id, member_id, priority, via, verified_at, ai, seen_via FROM collect_unit_member WHERE unit_id = ANY($1::int[]) ORDER BY unit_id, member_id`, [unitIds])).rows,
  sources: (await itemsPool.query(`SELECT us.unit_id, s.id, s.visibility FROM collect_unit_source us JOIN source s ON s.id = us.source_id WHERE us.unit_id = ANY($1::int[]) ORDER BY us.unit_id, s.id`, [unitIds])).rows,
  audience: (await itemsPool.query(`SELECT sm.source_id, sm.subject_kind, sm.member_id FROM source_member sm
                                     WHERE sm.source_id IN (SELECT source_id FROM collect_unit_source WHERE unit_id = ANY($1::int[])) ORDER BY 1, 2, 3`, [unitIds])).rows,
  proofs: (await itemsPool.query(`SELECT unit_id, member_id, attempts FROM collect_proof WHERE unit_id = ANY($1::int[]) ORDER BY 1, 2`, [unitIds])).rows,
});

const ORIGINAL = (await itemsPool.query(`SELECT collect_chatgpt_enabled, allow_member_ai_connectors FROM org_runtime_config WHERE id=1`)).rows[0] ?? {};
const setSwitch = (v) => itemsPool.query(`UPDATE org_runtime_config SET collect_chatgpt_enabled=$1 WHERE id=1`, [v]);
const setPolicy = (v) => itemsPool.query(`UPDATE org_runtime_config SET allow_member_ai_connectors=$1 WHERE id=1`, [v]);
async function cleanup() {
  await itemsPool.query(`DELETE FROM collect_unit WHERE (app='gmail' AND lower(ref) = ANY($1::text[])) OR (app='slack' AND instance=$2) OR (app='notion' AND instance=$3)`,
    [MEMBERS.map(mail), TEAM, NOTION_INST]);
  await itemsPool.query(`DELETE FROM source WHERE external_system='gmail' AND external_id LIKE 'ro5999-%'`);
  await itemsPool.query(`DELETE FROM collect_assignee_state WHERE member_id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`DELETE FROM member_connect_pref WHERE member_id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`DELETE FROM member_ai_connector WHERE member_id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`DELETE FROM member_ai_connector_scan WHERE member_id = ANY($1::text[])`, [MEMBERS]);
  await itemsPool.query(`DELETE FROM org_member WHERE id = ANY($1::text[])`, [MEMBERS]);
  await setSwitch(ORIGINAL.collect_chatgpt_enabled ?? null);
  await setPolicy(ORIGINAL.allow_member_ai_connectors ?? null);
  pref._resetConnectPrefCacheForTest();
}

try {
  await listConnectorRuns();   // connector_run 표는 첫 사용 때 만들어진다 — 시험 전에 보장
  await cleanup();
  await setPolicy(true);
  await setSwitch(null);
  for (const m of MEMBERS) await itemsPool.query(`INSERT INTO org_member(id, email, display_name) VALUES($1,$2,$1) ON CONFLICT DO NOTHING`, [m, mail(m)]);
  //  내 Claude 계정에 지메일 · 슬랙 · 노션이 연결돼 있다(가져오기가 «Claude로 연결됨» 이라 말하는 상태).
  for (const m of MEMBERS) {
    await st.recordMemberAiConnectors({ memberId: m, provider: "claude", origin: "probe", servers: [S("claude.ai Gmail", "connected"), S("claude.ai Slack", "connected"), S("claude.ai Notion", "connected")] });
  }
  //  단위 — 내 메일함(«나만») · 둘이 보는 슬랙 비공개 채널(A 가 1순위) · 노션 페이지(A 확인됨 · B 는 아직 확인 전 + 확인 대기).
  await listing(A, "gmail", "Gmail", "default", [{ ref: mail(A), kind: "mailbox", name: mail(A) }]);
  await listing(B, "gmail", "Gmail", "default", [{ ref: mail(B), kind: "mailbox", name: mail(B) }]);
  await listing(A, "slack", "Slack", TEAM, [{ ref: "C_RO1", kind: "private_channel", name: "#ro1" }]);
  await listing(B, "slack", "Slack", TEAM, [{ ref: "C_RO1", kind: "private_channel", name: "#ro1" }]);
  await listing(A, "notion", "Notion", NOTION_INST, [{ ref: "ro5999page0000000000000000000001", kind: "page", name: "로드맵" }]);
  const uMailA = await unitBy("gmail", "default", mail(A)), uMailB = await unitBy("gmail", "default", mail(B));
  const uSlack = await unitBy("slack", TEAM, "C_RO1"), uNotion = await unitBy("notion", NOTION_INST, "ro5999page0000000000000000000001");
  const UNITS = [uMailA.id, uMailB.id, uSlack.id, uNotion.id];
  await itemsPool.query(`UPDATE collect_unit SET state='active' WHERE id = ANY($1::int[])`, [UNITS]);
  await itemsPool.query(`INSERT INTO collect_unit_member(unit_id, member_id, priority, via) VALUES($1,$2,90,'listing')`, [uNotion.id, B]);
  await itemsPool.query(`INSERT INTO collect_proof(unit_id, member_id) VALUES($1,$2)`, [uNotion.id, B]);
  await store.storeUnitItems(uMailA.id, [item("ro5999-mail-1", "끄기 전에 모은 메일")], { member: A });
  await store.advanceUnitCursor(uMailA.id, { member: A }, { cursor: { after: "ro5999-mail-1" }, lastItemAt: "2026-12-14T01:00:00Z" });

  // ── R1 줄 없음 = 종전 ──
  const before = await read(A);
  const beforeB = await read(B);
  chk("R1 (배선) 구글의 Claude 길은 «연결됨» 이다", before.ai("google")?.state === "connected", JSON.stringify(before.by.google.routes));
  chk("R1 줄이 없으면 내 메일함은 내가 맡는다", (await assigned(A)).includes(`gmail:${mail(A)}`) && (await prefRow(A, "google")) === null, JSON.stringify(await assigned(A)));
  chk("R1 (전제) 슬랙 채널은 1순위 A 가 맡는다", (await planOf(uSlack.id)).assignee?.member_id === A, JSON.stringify(await planOf(uSlack.id)));
  const print0 = await fingerprint(UNITS);

  // ── R2 끄기 ──
  const off1 = await setRoute(A, { app: "google", enabled: false });
  const off2 = await setRoute(A, { app: " Google ", provider: "claude", enabled: false });
  chk("R2 끄면 changed:true · 같은 값은 changed:false · 칸에 {claude}",
    off1.ok === true && off1.changed === true && off1.provider === "claude" && off2.changed === false
      && JSON.stringify((await prefRow(A, "google"))?.ai_off) === JSON.stringify(["claude"]), JSON.stringify({ off1, off2, row: await prefRow(A, "google") }));

  // ── R3 길 상태 ──
  const after = await read(A);
  const aiOff = after.ai("google");
  chk("R3 ★ 끈 길은 off · member — 로그인 먼저(needs)를 싣지 않는다", JSON.stringify(aiOff) === JSON.stringify({ kind: "ai", state: "off", ai_app: "gmail", off_reason: "member" }), JSON.stringify(aiOff));
  chk("R3 ★ 끄기 전에는 그 길을 권했고(이어진 길) 끈 뒤에는 권하지 않는다",
    before.by.google.routes[before.by.google.recommended]?.kind === "ai"
      && (after.by.google.routes[after.by.google.recommended] !== aiOff || after.by.google.routes.every((x) => ["off", "preparing", "ask_admin"].includes(x.state))),
    JSON.stringify({ before: before.by.google, after: after.by.google }));
  chk("R3 ★ 다른 앱(슬랙 · 노션 …)의 응답은 글자까지 같다", JSON.stringify(after.r.apps.filter((a) => a.app !== "google")) === JSON.stringify(before.r.apps.filter((a) => a.app !== "google")));
  chk("R3 ★ 다른 사람의 응답은 글자까지 같다", JSON.stringify((await read(B)).r.apps) === JSON.stringify(beforeB.r.apps));

  // ── R4 정책이 먼저 ──
  await setPolicy(false);
  chk("R4 ★ 관리자가 막은 워크스페이스에서는 blocked 다(본인이 껐어도 «내가 꺼 둔 길» 이라 하지 않는다)", (await read(A)).ai("google")?.off_reason === "blocked", JSON.stringify((await read(A)).ai("google")));
  await setPolicy(true);

  // ── R5 집행 — «나만» 메일함 ──
  const pMail = await planOf(uMailA.id);
  chk("R5 ★ 끈 주인은 제 메일함의 담당이 아니다 — «모을 사람 없음»(끊김이 아니다)",
    pMail.assignee === null && pMail.reason === "no_viewer" && JSON.stringify(pMail.skipped) === JSON.stringify([{ member_id: A, state: "member_off", connector: "Gmail" }]), JSON.stringify(pMail));
  chk("R5 ★ 맡은 단위에서 빠진다 — 주기 틱이 그 메일함으로 판을 띄우지 않는다",
    !(await assigned(A)).includes(`gmail:${mail(A)}`) && !(await store.dueAssignments()).some((d) => d.unit_id === uMailA.id), JSON.stringify(await assigned(A)));
  chk("R5 다른 사람의 메일함은 그대로 그 사람이 맡는다", (await planOf(uMailB.id)).assignee?.member_id === B && (await assigned(B)).includes(`gmail:${mail(B)}`));
  chk("R5 ★ 끄지 않은 앱(슬랙 · 노션)은 그대로 내가 맡는다", (await assigned(A)).includes("slack:C_RO1") && (await planOf(uNotion.id)).assignee?.member_id === A, JSON.stringify(await assigned(A)));
  //  읽은 위치도 못 옮긴다 — 끄는 순간 돌고 있던 판이 늦게 끝나도 그 단위의 위치는 그대로다.
  const late = await store.advanceUnitCursor(uMailA.id, { member: A }, { cursor: { after: "늦게 끝난 판" } });
  chk("R5 끈 뒤 늦게 끝난 판은 읽은 위치를 옮기지 못한다", late.ok === false, JSON.stringify(late));

  // ── R6 집행 — 여럿이 보는 단위 ──
  await setRoute(A, { app: "slack", enabled: false });
  const pSlack = await planOf(uSlack.id);
  chk("R6 ★ 끈 1순위를 건너뛰고 2순위가 모은다", pSlack.assignee?.member_id === B && pSlack.reason === "ok" && pSlack.skipped[0]?.state === "member_off" && pSlack.skipped[0]?.member_id === A, JSON.stringify(pSlack));
  chk("R6 그 채널은 이제 B 의 맡은 단위다", (await assigned(B)).includes("slack:C_RO1") && !(await assigned(A)).includes("slack:C_RO1"));

  // ── R7 건드리지 않는 것 ──
  chk("R7 ★ 이미 모은 자료 · 단위 · 읽은 위치 · «볼 수 있는 사람» 줄 · 확인 대기 줄은 그대로다", (await fingerprint(UNITS)) === print0, `${await fingerprint(UNITS)}\n vs \n${print0}`);

  // ── R8 수집 실행의 문 ──
  const eList = await errOf(() => startCollectRun(user(A), { mode: "listing", app: "gmail" }));
  chk("R8 ★ 끈 앱의 목록 실행은 409 — 사유가 한국어로 · 대신 켜지 말라 · 켜는 도구 이름",
    eList?.status === 409 && /Claude/.test(eList.message) && /Gmail/.test(eList.message) && /꺼 두었습니다/.test(eList.message) && /대신 켜지 말고/.test(eList.message) && /me_connect_route_set/.test(eList.message),
    JSON.stringify({ status: eList?.status, message: eList?.message }));
  chk("R8 ★ 끈 앱을 정한 수집 실행도 409", (await statusOf(() => startCollectRun(user(A), { mode: "collect", app: "gmail" }))) === 409);
  chk("R8 끄지 않은 앱 · 점검 판 · 다른 사람은 이 문을 지난다",
    (await statusOf(() => refuseMemberOff(A, { mode: "listing", app: "notion" }, "claude"))) === 200
      && (await statusOf(() => refuseMemberOff(A, { mode: "probe", app: "gmail" }, "claude"))) === 200
      && (await statusOf(() => refuseMemberOff(B, { mode: "listing", app: "gmail" }, "claude"))) === 200
      && (await statusOf(() => refuseMemberOff(A, { mode: "collect" }, "claude"))) === 200);
  chk("R8 ★ 설정을 못 읽으면 띄우지 않는다(503) — «끈 것 없음» 으로 접지 않는다",
    (await statusOf(() => refuseMemberOff(B, { mode: "listing", app: "gmail" }, "claude", { query: async () => { throw new Error("가짜: 읽기 실패"); } }))) === 503);

  // ── R9 확인 읽기 ──
  chk("R9 (전제) B 의 노션 확인 대기가 판에 실린다", (await proof.pendingProofs(B, 5)).some((p) => p.unit_id === uNotion.id) && (await proof.proofDueMembers()).some((m) => m.member === B),
    JSON.stringify({ p: await proof.pendingProofs(B, 5), d: await proof.proofDueMembers() }));
  await setRoute(B, { app: "notion", enabled: false });
  chk("R9 ★ 끈 사람의 그 앱 확인 읽기는 판에 실리지 않고 주기 판도 그 사람을 고르지 않는다",
    !(await proof.pendingProofs(B, 5)).some((p) => p.unit_id === uNotion.id) && !(await proof.proofDueMembers()).some((m) => m.member === B),
    JSON.stringify({ p: await proof.pendingProofs(B, 5), d: await proof.proofDueMembers() }));
  chk("R9 대기 줄은 남는다(다시 켜면 이어서 확인한다)", (await itemsPool.query(`SELECT 1 FROM collect_proof WHERE unit_id=$1 AND member_id=$2`, [uNotion.id, B])).rowCount === 1);
  await setRoute(B, { app: "notion", enabled: true });
  chk("R9 다시 켜면 확인 대기가 돌아온다", (await proof.pendingProofs(B, 5)).some((p) => p.unit_id === uNotion.id) && (await proof.proofDueMembers()).some((m) => m.member === B));

  // ── R10 받은 연결(트랜잭션)로 ──
  {
    const c = await itemsPool.connect();
    try {
      await c.query("BEGIN");
      const units = await store.loadUnits(c, "u.id = ANY($1::int[])", [[uMailA.id, uSlack.id]]);
      const { plans } = await store.planUnits(units, c);
      const alive = (await c.query("SELECT 1 AS one")).rows[0]?.one === 1;   // 트랜잭션이 살아 있다(읽기가 그것을 깨지 않았다)
      await c.query("COMMIT");
      chk("R10 담당 판정은 받은 연결로도 같은 답을 낸다", plans.get(uMailA.id).assignee === null && plans.get(uSlack.id).assignee?.member_id === B && alive, JSON.stringify([...plans.values()]));
    } finally { c.release(); }
  }

  // ── R11 다시 켜기 ──
  const on1 = await setRoute(A, { app: "google", enabled: true });
  const on2 = await setRoute(A, { app: "google", enabled: true });
  await setRoute(A, { app: "slack", enabled: true });
  chk("R11 다시 켜면 changed:true · 같은 값은 false · 칸이 빈다", on1.changed === true && on2.changed === false && JSON.stringify((await prefRow(A, "google"))?.ai_off) === "[]", JSON.stringify({ on1, on2, row: await prefRow(A, "google") }));
  const back = await read(A);
  chk("R11 ★ 길 · 담당이 돌아온다 — 응답이 끄기 전과 글자까지 같다", JSON.stringify(back.r.apps) === JSON.stringify(before.r.apps), JSON.stringify(back.by.google.routes));
  chk("R11 ★ 이어서 모은다 — 내 메일함 · 슬랙을 다시 내가 맡고, 읽은 위치는 끄기 전 그대로다",
    (await assigned(A)).includes(`gmail:${mail(A)}`) && (await planOf(uSlack.id)).assignee?.member_id === A && (await fingerprint(UNITS)) === print0, JSON.stringify(await assigned(A)));
  chk("R11 줄이 없던 사람이 켜도 줄이 생기지 않는다", (await setRoute(B, { app: "google", enabled: true })).changed === false && (await prefRow(B, "google")) === null);

  // ── R12 tools_off 와 한 줄에 ──
  await pref.setMemberTools(A, "google", false);
  await setRoute(A, { app: "google", enabled: false });
  const both = await prefRow(A, "google");
  await pref.setMemberTools(A, "google", true);
  const toolsBack = await prefRow(A, "google");
  await pref.setMemberTools(A, "google", false);
  await setRoute(A, { app: "google", enabled: true });
  const routeBack = await prefRow(A, "google");
  chk("R12 «직접 사용» 과 «AI 계정으로 모으기» 는 한 줄에 함께 살고 서로 덮지 않는다",
    both?.tools_off === true && JSON.stringify(both.ai_off) === '["claude"]' && toolsBack.tools_off === false && JSON.stringify(toolsBack.ai_off) === '["claude"]'
      && routeBack.tools_off === true && JSON.stringify(routeBack.ai_off) === "[]", JSON.stringify({ both, toolsBack, routeBack }));
  chk("R12 «직접 사용» 만 끈 사람은 그대로 모은다(수집과 무관하다)", (await assigned(A)).includes(`gmail:${mail(A)}`) && (await read(A)).ai("google")?.state === "connected");
  await pref.setMemberTools(A, "google", true);

  // ── R13 ChatGPT 길 ──
  chk("R13 스위치가 꺼진 워크스페이스에서는 ChatGPT 길이 없는 길이다(404)", (await statusOf(() => setRoute(A, { app: "google", provider: "chatgpt", enabled: false }))) === 404);
  await setSwitch(true);
  await st.recordMemberAiConnectors({ memberId: A, provider: "chatgpt", origin: "probe", servers: [S("Gmail", "connected")] });
  const gptOff = await setRoute(A, { app: "google", provider: "chatgpt", enabled: false });
  const g = await read(A);
  chk("R13 ★ ChatGPT 길만 따로 끈다 — Claude 길은 «연결됨» 그대로 · 내 메일함도 그대로 내가 맡는다",
    gptOff.changed === true && JSON.stringify(g.ai("google", "chatgpt")) === JSON.stringify({ kind: "ai", provider: "chatgpt", state: "off", ai_app: "gmail", off_reason: "member" })
      && g.ai("google")?.state === "connected" && (await assigned(A)).includes(`gmail:${mail(A)}`), JSON.stringify(g.by.google.routes));
  await setRoute(A, { app: "google", enabled: false });
  chk("R13 둘 다 끄면 칸에 둘 다", JSON.stringify([...((await prefRow(A, "google"))?.ai_off ?? [])].sort()) === '["chatgpt","claude"]', JSON.stringify(await prefRow(A, "google")));
  await setRoute(A, { app: "google", provider: "chatgpt", enabled: true });
  chk("R13 한쪽만 다시 켜면 다른 쪽은 꺼진 채다", JSON.stringify((await prefRow(A, "google"))?.ai_off) === '["claude"]' && (await read(A)).ai("google")?.off_reason === "member");
  await setSwitch(null);

  // ── R15 다시 켠 호출만 경고를 받는다(#5999 · 윤상민 «AI 도 켤 수 있게. 단 AI 에게 경고 응답을 줘서 …») ──
  await setRoute(A, { app: "google", enabled: true });   // 깨끗한 바탕(켜짐)
  const offNow = await setRoute(A, { app: "google", enabled: false });
  const onAgain = await setRoute(A, { app: "google", enabled: true });
  const onTwice = await setRoute(A, { app: "google", enabled: true });
  chk("R15 끄는 호출에는 경고가 없다", offNow.changed === true && !("warning" in offNow), JSON.stringify(offNow));
  chk("R15 ★ 꺼 둔 길을 다시 켠 호출은 경고를 받는다 — 사람이 직접 껐던 길임 · 알리라는 지시",
    onAgain.changed === true && /직접 꺼 두었던 길/.test(onAgain.warning ?? "") && /반드시 알려라/.test(onAgain.warning ?? "") && /구글\(Gmail\)의 Claude 계정 연결을 다시 켰어요/.test(onAgain.warning ?? ""), JSON.stringify(onAgain));
  chk("R15 이미 켜져 있던 길을 켜는 호출에는 경고가 없다(바뀐 것이 없다)", onTwice.changed === false && !("warning" in onTwice), JSON.stringify(onTwice));
  chk("R15 켠 뒤 그 길은 다시 «연결됨» 이다", (await read(A)).ai("google")?.state === "connected");
  //  ChatGPT 길 — 아직 모으지 못하는 길이라 경고가 «수집이 시작되지 않는다» 고 말한다(«다시 모은다» 는 거짓이다).
  await setSwitch(true);
  await setRoute(A, { app: "google", provider: "chatgpt", enabled: false });
  const gptOn = await setRoute(A, { app: "google", provider: "chatgpt", enabled: true });
  chk("R15 ★ ChatGPT 길을 다시 켠 경고는 «수집이 시작되지 않는다» 고 말한다", gptOn.changed === true && /지금은 수집이 시작되지 않아요/.test(gptOn.warning ?? "") && !/다시 모(은다|아요)/.test(gptOn.warning ?? ""), JSON.stringify(gptOn));
  await setSwitch(null);

  // ── R14 문 ──
  chk("R14 모르는 앱 · ai 길이 없는 앱 · 단위의 앱 키는 404",
    (await statusOf(() => setRoute(A, { app: "nope", enabled: false }))) === 404 && (await statusOf(() => setRoute(A, { app: "github", enabled: false }))) === 404
      && (await statusOf(() => setRoute(A, { app: "gmail", enabled: false }))) === 404);
} catch (e) {
  bad("실행 중 예외", String(e?.stack || e));
} finally {
  await cleanup().catch((e) => console.error("cleanup 실패", e?.message));
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
