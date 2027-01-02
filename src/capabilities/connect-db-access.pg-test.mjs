// 가져오기를 꺼도 이전 대상의 회수와 내부 자료 관리는 가능하다.
// 두 웍스의 실제 권한표와 관리 화면 핸들러를 사용한다. 외부 연결은 열지 않는다.
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("connect_db", async ({ W1, W2, chk, inW, sql, scopes }) => {
  const { dbSourcesCapabilities } = await import(D + "/capabilities/delivery/db-sources.js");
  const { dbGrantCapabilities } = await import(D + "/ee/capabilities/db-grant.js");
  const admin = { userId: "boss", scopes: [...scopes, "admin"], projects: ["*"] };
  const invoke = (name, data) => inW(W1, () => [...dbSourcesCapabilities, ...dbGrantCapabilities]
    .find(c => c.name === name).handler(data, admin, { source: "web" }));
  const set = (name, ...members) => invoke("org_db_source_access_set", { name, members });
  const unmask = source => invoke("db_unmask_grant_create", { member: "u1", table: "sales", column: "total", source });
  const members = async name => (await sql(W1, "SELECT subject_id FROM org_db_source_grant WHERE source=$1 ORDER BY subject_id", [name]))
    .map(row => row.subject_id).join(",");
  const blocked = async op => {
    try { await op(); } catch (e) { if (e.status === 409 && /가져오기/.test(e.message)) return true; throw e; }
    return false;
  };
  await sql(W1, "INSERT INTO org_db_source(name, url) VALUES ('remote', 'postgres://example.invalid/remote')");
  await sql(W1, `INSERT INTO org_app(id, source, status, enabled) VALUES ('connect','{"kind":"builtin"}','active',true)`);
  for (const name of ["remote", "*"]) await set(name, "u1", "u2");
  const prior = await unmask("remote");
  await sql(W1, "UPDATE org_app SET enabled=false WHERE id='connect'");
  for (const name of ["remote", "*"]) {
    await set(name, "u1");
    chk(name + " 조회 대상의 일부만 회수할 수 있다", await members(name) === "u1");
    chk(name + " 회수와 추가가 섞이면 전체를 거절하고 원래 대상을 보존한다",
      await blocked(() => set(name, "u2")) && await members(name) === "u1");
    await set(name);
    chk(name + " 모두 회수한 직후 이전 목록으로 새로 줄 수 없다",
      await blocked(() => set(name, "u1", "u2")) && await members(name) === "");
  }
  chk("외부 소스의 새 마스킹 해제를 막는다", await blocked(() => unmask("remote")));
  const revoked = await invoke("db_unmask_grant_revoke", { id: String(prior.grant.id) });
  chk("이미 준 마스킹 해제 권한은 회수한다", revoked.ok === true);
  await set("self", "u1");
  chk("내장 소스의 관리는 유지한다", await members("self") === "u1" && (await unmask("self")).ok === true);
  await sql(W1, "UPDATE org_app SET enabled=true WHERE id='connect'");
  await set("remote", "u2");
  chk("다시 켜면 명시적으로 부여할 수 있다", await members("remote") === "u2" && (await unmask("remote")).ok === true);
  chk("다른 웍스에 대상이 추가되지 않는다", !(await sql(W2, "SELECT 1 FROM org_db_source_grant WHERE source='remote'")).length);
});
