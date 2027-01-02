// 직접 받은 스킬(#7117) API PG 통합 테스트 — 실제 Postgres 필요.
//  로컬: npm run build && ITEMS_DATABASE_URL=… node src/capabilities/delivery/me-skills.pg-test.mjs
import assert from "node:assert/strict";
const DIST = new URL("../../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { meSkillsCapabilities } = await import(`${DIST}/capabilities/delivery/me-skills.js`);
const { meSelfCapabilities } = await import(`${DIST}/capabilities/delivery/me-self.js`);
const { harnessAssetsCapabilities } = await import(`${DIST}/capabilities/delivery/harness-assets.js`);
const { removeMember } = await import(`${DIST}/org/store/members.js`);
const { inlineAssetFiles, getOrgHarnessAsset } = await import(`${DIST}/org/store/harness-assets.js`);

const A = "mskill-pg-a", B = "mskill-pg-b", T = "mskill-pg-layout";
const user = (id, x = {}) => ({ userId: id, email: "", scopes: ["runtime"], projects: [], ...x });
const call = (name, who, input = {}) => [...meSkillsCapabilities, ...meSelfCapabilities, ...harnessAssetsCapabilities].find((c) => c.name === name).handler(input, typeof who === "string" ? user(who) : who, { source: "web" });
const fails = async (p) => { try { await p; return "ok"; } catch (e) { return e.body?.code ?? e.status ?? String(e); } };
const b64 = (t) => Buffer.from(t).toString("base64");
const files = (v) => [{ path: "SKILL.md", data: b64(`---\nname: x\ndescription: 설명 ${v}\nlicense: MIT\n---\n\n${v}\n`) }, { path: "grouping.md", data: b64(`묶기 ${v}`) }];
const up = (who, v, base = null, id = T, m = "m1") => call("me_skills_upload", who, { id, base, machine_id: m, host: "h1", files: files(v) });
const plan = async (who, m = "m1") => (await call("me_skills_plan", who, { machine_id: m })).skills.find((s) => s.id === T);
const mine = async (who) => (await call("me_skills", who)).skills.find((s) => s.id === T);
const pool = async (who) => (await call("me_skills", who)).shared.find((s) => s.id === T);
const clean = async () => {
  await itemsPool.query(`DELETE FROM member_skill WHERE member_id LIKE 'mskill-pg-%'`); await itemsPool.query(`DELETE FROM member_skill_device WHERE member_id LIKE 'mskill-pg-%'`);
  await itemsPool.query(`DELETE FROM org_harness_asset WHERE id LIKE 'mskill-pg-%'`); await itemsPool.query(`DELETE FROM org_member WHERE id LIKE 'mskill-pg-%'`);
};
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
try {
  await clean();
  for (const [id, name] of [[A, "가람"], [B, "나래"]]) await itemsPool.query(`INSERT INTO org_member(id, display_name, updated_by) VALUES($1,$2,'pg-test')`, [id, name]);

  let h1, h2;
  await t("S1 저장하고 다른 컴퓨터가 받는다", async () => {
    h1 = (await up(A, "v1")).hash;
    assert.deepEqual(await plan(A, "m2"), { id: T, hash: h1, on: true, deleted_at: null });
    const got = await call("me_skills_files", A, { id: T });
    assert.deepEqual([got.hash, got.files.map((f) => f.path)], [h1, ["SKILL.md", "grouping.md"]]);
    const s = await mine(A);
    assert.deepEqual([s.description, s.origin_host, s.paths, s.memo, s.source], ["설명 v1", "h1", ["SKILL.md", "grouping.md"], "설명 v1", null]);
  });
  await t("S2 그사이 바뀌었으면 덮지 않는다 · 같은 내용은 통과", async () => {
    h2 = (await up(A, "v2", h1)).hash;
    assert.equal(await fails(up(A, "v3", h1)), "skill_changed");
    assert.equal(await fails(up(A, "v3")), "skill_changed");
    assert.equal((await up(A, "v2", "아무거나")).hash, h2);
    assert.equal((await plan(A)).hash, h2);
  });
  await t("S3 처음 올리기가 겹치면 하나만 들어간다", async () => {
    const r = await Promise.all(["p", "q", "r"].map((v) => fails(up(B, v, null, "mskill-pg-race", v))));
    assert.deepEqual(r.sort(), ["ok", "skill_changed", "skill_changed"]);
  });
  await t("S4 남의 스킬은 보이지 않고 바꿀 수 없다", async () => {
    assert.equal(await mine(B), undefined); assert.equal(await pool(B), undefined);
    assert.equal(await fails(call("me_skills_files", B, { id: T })), 404);
    assert.equal(await fails(call("me_skill_file", B, { id: T, owner: A, path: "SKILL.md" })), 404);
    assert.equal(await fails(call("me_skill_take", B, { id: T, owner: A })), 404);
    assert.equal(await fails(call("me_skill_update", B, { id: T, deleted: true })), 404);
    assert.equal(await fails(call("me_skill_promote", B, { id: T, owner: A })), 404);
    for (const x of [{ appId: "app" }, { appServer: true }, { run: { id: 1 } }]) assert.equal(await fails(call("me_skills", user(A, x))), 403);
  });
  await t("S5 메모 · 켜기와 끄기 · 컴퓨터별", async () => {
    await call("me_skill_update", A, { id: T, memo: " 발표 자료용 " }); assert.equal((await mine(A)).memo, "발표 자료용");
    await call("me_skill_update", A, { id: T, memo: "" }); for (const v of ["v2b", "v2"]) await up(A, v, (await plan(A)).hash); assert.equal((await mine(A)).memo, ""); await call("me_skill_update", A, { id: T, memo: "발표 자료용" });
    await call("me_skill_update", A, { id: T, machine_id: "m1", machine_on: false }); await call("me_skill_update", A, { id: T, machine_id: "m1", machine_on: false });
    assert.deepEqual([(await plan(A, "m1")).on, (await plan(A, "m2")).on, (await mine(A)).off_machines], [false, true, ["m1"]]);
    await call("me_skill_update", A, { id: T, enabled: false }); assert.equal((await plan(A, "m2")).on, false);
    await call("me_skill_update", A, { id: T, enabled: true }); await call("me_skill_update", A, { id: T, machine_id: "m1", machine_on: true });
    assert.equal((await plan(A, "m1")).on, true);
    assert.equal(await fails(call("me_skill_update", A, { id: T })), 400);
    assert.equal(await fails(call("me_skill_update", A, { id: T, memo: "gh" + "p_" + "a".repeat(30) })), "secret_in_content");
  });
  await t("S6 컴퓨터가 알린 상태", async () => {
    await call("me_skill_update", A, { id: T, machine_id: "m1", use: "account" }); assert.equal((await plan(A, "m1")).use, "account");
    await call("me_skills_state", A, { machine_id: "m1", host: "iMac", items: { [T]: { s: "ok" }, "mskill-pg-bad": { s: "blocked", why: "secret" }, "mskill-pg-no": { s: "엉뚱" } }, removed: [], restored: [] });
    assert.equal((await plan(A, "m1")).use, undefined);
    const d = (await call("me_skills", A)).devices.find((x) => x.machine_id === "m1");
    assert.deepEqual([d.host, d.items], ["iMac", { [T]: { s: "ok" }, "mskill-pg-bad": { s: "blocked", why: "secret" } }]);
    await call("me_skills_state", A, { machine_id: "m1", items: {}, removed: [T], restored: [] }); assert.equal((await plan(A, "m1")).on, false);
    await call("me_skills_state", A, { machine_id: "m1", items: {}, removed: [], restored: [T] }); assert.equal((await plan(A, "m1")).on, true);
    await call("me_harness_machine_remove", A, { machine_id: "m1" }); assert.deepEqual((await call("me_skills", A)).devices, []);
  });
  await t("S7 공유 · 받기 · 업데이트", async () => {
    await call("me_skill_update", A, { id: T, shared: true, note: "화면 배치" });
    const p = await pool(B);
    assert.deepEqual([p.owner_name, p.note, p.state, (await pool(A)).state, "memo" in p], ["가람", "화면 배치", "new", "own", false]);
    assert.equal((await call("me_skill_file", B, { id: T, owner: A, path: "grouping.md" })).text, "묶기 v2");
    assert.equal(await fails(call("me_skill_take", A, { id: T, owner: A })), 400);
    assert.equal(await mine(B), undefined);   // 받기를 누르기 전에는 아무것도 들어가지 않는다
    await call("me_skill_take", B, { id: T, owner: A });
    const m = await mine(B); assert.deepEqual([m.source, m.memo, m.shared_at, (await pool(B)).state], [{ member: A, name: "가람" }, "화면 배치", null, "taken"]);
    await up(A, "v3", h2); assert.deepEqual([(await pool(B)).state, (await plan(B)).hash], ["update", h2]);
    await call("me_skill_take", B, { id: T, owner: A }); assert.equal((await pool(B)).state, "taken"); assert.notEqual((await plan(B)).hash, h2);
  });
  await t("S8 내가 고친 것과 이름이 같은 것은 묻고 바꾼다", async () => {
    const had = (await plan(B)).hash; await up(B, "내가 고침", had); await up(A, "v4", (await plan(A)).hash);
    assert.equal(await fails(call("me_skill_take", B, { id: T, owner: A })), "skill_edited");
    await call("me_skill_take", B, { id: T, owner: A, replace: true }); assert.equal((await plan(B)).hash, (await plan(A)).hash);
    await call("me_skill_update", B, { id: T, deleted: true }); await up(B, "다른 것");
    assert.equal((await pool(B)).state, "name"); assert.equal(await fails(call("me_skill_take", B, { id: T, owner: A })), "skill_name");
    await call("me_skill_take", B, { id: T, owner: A, replace: true }); assert.equal((await pool(B)).state, "taken");
  });
  await t("S9 공유를 멈추거나 지워도 받은 사람은 계속 쓴다", async () => {
    await call("me_skill_update", A, { id: T, shared: false }); assert.equal(await pool(B), undefined); assert.equal((await plan(B)).on, true);
    await call("me_skill_update", A, { id: T, shared: true, note: "" });
    await itemsPool.query(`UPDATE org_member SET state='inactive' WHERE id=$1`, [A]); assert.equal(await pool(B), undefined);
    await itemsPool.query(`UPDATE org_member SET state='active' WHERE id=$1`, [A]);
  });
  await t("S10 팀 스킬로 올리면 딸린 파일까지 배포된다", async () => {
    await call("me_skill_promote", B, { id: T, owner: A });
    const a = (await call("org_runner_assets", B, { harness: "codex" })).assets.find((x) => x.id === T);
    assert.deepEqual([a.kind, a.harness, a.description, a.frontmatter, a.body, a.file_count], ["skill", "all", "설명 v4", { license: "MIT" }, "v4\n", 1]);
    const f = await call("org_runner_asset_files", B, { id: T }); assert.deepEqual([f.content_hash, f.files.map((x) => x.path)], [a.content_hash, ["grouping.md"]]);
    assert.equal(await fails(call("me_skill_promote", B, { id: T, owner: A })), "team_skill_name");
    //  파일만 바뀌어도 판의 지문이 바뀐다 — 안 바뀌면 구성원 컴퓨터가 새 파일을 받지 않는다.
    await call("me_skills_upload", A, { id: T, base: (await plan(A)).hash, machine_id: "m1", files: [files("v4")[0], { path: "grouping.md", data: b64("묶기 새로") }] });
    await call("me_skill_promote", B, { id: T, owner: A, replace: true });
    const b = await getOrgHarnessAsset(T); assert.notEqual(b.content_hash, a.content_hash); assert.equal(b.version, 2);
    //  관리자가 본문만 고쳐도 딸린 파일은 남는다.
    await call("org_harness_asset_upsert", B, { id: T, body: "고침" }); assert.equal((await getOrgHarnessAsset(T)).file_count, 1);
    const [i] = await inlineAssetFiles([await getOrgHarnessAsset(T)], (x) => !!x.file_count); assert.ok(i.body.includes("묶기 새로") && i.body.startsWith("고침"));
    await call("org_harness_asset_upsert", B, { id: T, enabled: false }); assert.equal(await fails(call("org_runner_asset_files", B, { id: T })), 404);
  });
  await t("S11 지우면 내용과 메모가 남지 않고, 지웠다는 것만 남는다", async () => {
    await call("me_skill_update", A, { id: T, deleted: true });
    assert.equal(await mine(A), undefined); assert.ok((await plan(A)).deleted_at);
    assert.deepEqual((await itemsPool.query(`SELECT files, memo, shared_at FROM member_skill WHERE member_id=$1 AND id=$2`, [A, T])).rows, [{ files: [], memo: "", shared_at: null }]);
    assert.equal(await fails(call("me_skill_update", A, { id: T, enabled: true })), 404);
    await up(A, "다시"); assert.deepEqual([(await plan(A)).deleted_at, (await mine(A)).description], [null, "설명 다시"]);
  });
  await t("S12 Claude 와 Codex 의 보고가 서로 지우지 않고, 꺼 둔 것도 목록에 남는다", async () => {
    const rep = (harness, ids) => call("me_harness_report", A, { harness, host: "iMac", machine_id: "mm", assets: ids.map((id) => ({ id, kind: "skill", managed: false })) });
    await rep("claude", ["aa", "cc"]); await rep("codex", ["bb", "cc"]);
    const list = async () => Object.fromEntries((await call("me_harness_get", A)).machines.find((m) => m.machine_id === "mm").assets.map((x) => [x.id, [x.ai.sort().join(), x.disabled]]));
    assert.deepEqual(await list(), { bb: ["codex", false], cc: ["claude,codex", false], aa: ["claude", false] });
    await call("me_harness_local_pref", A, { machine_id: "mm", kind: "skill", id: "aa", disabled: true }); await rep("claude", ["cc"]);
    assert.deepEqual(await list(), { cc: ["claude,codex", false], bb: ["codex", false], aa: ["", true] });
    await rep("claude", []); assert.deepEqual(Object.keys(await list()).sort(), ["aa", "bb", "cc"]);
  });
  await t("S13 지우는 사이에 고쳐 올린 것은 되살리지 않고, 새로 받은 것만 되살린다", async () => {
    await up(A, "지울 것", (await plan(A)).hash); const h = (await plan(A)).hash; await call("me_skill_update", A, { id: T, deleted: true });
    const send = (base) => call("me_skills_upload", A, { id: T, base, machine_id: "m1", files: [{ path: "SKILL.md", data: Buffer.from("---\nname: x\ndescription: 늦게\n---\n").toString("base64") }] });
    assert.equal(await fails(send(h)), "skill_changed"); assert.ok((await plan(A)).deleted_at);
    await send(null); assert.equal((await plan(A)).deleted_at, null);
  });
  await t("S14 윈도우에서 고쳐 올려도 실행 권한이 남는다", async () => {
    const f = (x, body = "1") => [{ path: "SKILL.md", data: Buffer.from("---\nname: x\ndescription: d\n---\n" + body).toString("base64") }, { path: "run.sh", data: "QQ==", ...(x ? { x: true } : {}) }];
    const send = async (files, more = {}) => call("me_skills_upload", A, { id: T, base: (await plan(A)).hash, machine_id: "m1", files, ...more });
    const x = async () => (await call("me_skills_files", A, { id: T })).files.find((v) => v.path === "run.sh").x ?? null;
    await send(f(true)); await send(f(false, "2"), { no_mode: true }); assert.equal(await x(), true);
    await send(f(false, "3")); assert.equal(await x(), null);
  });
  await t("S15 같은 내용을 이미 갖고 있어도 받으면 받은 것이 된다", async () => {
    await call("me_skill_update", A, { id: T, shared: true, note: "n" });
    const { files } = await call("me_skills_files", A, { id: T });
    await call("me_skill_update", B, { id: T, deleted: true }).catch(() => {});
    await call("me_skills_upload", B, { id: T, base: null, machine_id: "mb", files });
    const st = async () => (await pool(B)).state; assert.equal(await st(), "name");
    await call("me_skill_take", B, { id: T, owner: A }); assert.equal(await st(), "taken");
  });
  await t("S17 적용했다고 알리면 상태가 달라도 고른 것을 비운다", async () => {
    await call("me_skill_update", A, { id: T, machine_id: "m1", use: "account" }); await call("me_skills_state", A, { machine_id: "m1", items: { [T]: { s: "diff" } }, removed: [], restored: [] });
    assert.equal((await plan(A, "m1")).use, "account");
    await call("me_skills_state", A, { machine_id: "m1", items: { [T]: { s: "diff" } }, removed: [], restored: [], used: [T] }); assert.equal((await plan(A, "m1")).use, undefined);
  });
  await t("S16 구성원을 지우면 그 사람의 스킬도 지우고, 나간 사람의 공유는 받을 수 없다", async () => {
    await itemsPool.query(`UPDATE org_member SET state = 'inactive' WHERE id = $1`, [A]);
    assert.equal(await fails(call("me_skill_take", B, { id: T, owner: A })), 404);
    await removeMember(A, "t"); assert.equal((await itemsPool.query(`SELECT 1 FROM member_skill WHERE member_id = $1`, [A])).rowCount, 0);
  });
  console.log(`\n통과 — ${n}`);
} finally { await clean(); await itemsPool.end(); }
