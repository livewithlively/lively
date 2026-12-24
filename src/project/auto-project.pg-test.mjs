// 첫 지시 자동 프로젝트(project_create_v6 의 자동 생성 분기) PG 통합 테스트 — 실제 Postgres 필요.
//  이름 기반 중복 차단과 세션 소속은 SQL 에 살아서, 가짜 저장소로는 분기에서 dedupe:false 를 지워도 초록이다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { projectV6Capabilities } = await import(`${DIST}/capabilities/projects-v6.js`);
const { AUTO_CREATED_MARK } = await import(`${DIST}/project/first-prompt-project.js`);
const { executionSessionProject } = await import(`${DIST}/v6/execution-session-store.js`);
const { deleteProject } = await import(`${DIST}/v6/project-store.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why ?? ""}`); } };

const ME = "__auto_pg__";
const NAME = "https://example.slack.com/a…";
const S1 = "claude-00000000-0000-4000-8000-00000000a001", S2 = "claude-00000000-0000-4000-8000-00000000a002";
const create = projectV6Capabilities.find((c) => c.name === "project_create_v6");
const call = (session) => create.handler({ name: NAME, description: `첫 지시\n${AUTO_CREATED_MARK}` },
  { userId: ME, email: "", scopes: [], projects: [] }, { source: "web", actor: ME, session, viewer: ME });
const mine = async () => (await itemsPool.query(`SELECT id, draft FROM project WHERE created_by=$1 ORDER BY id`, [ME])).rows;
const cleanup = async () => {
  for (const r of await mine()) await deleteProject(r.id, { actor: ME, source: "web" });
  await itemsPool.query(`DELETE FROM execution_session WHERE id = ANY($1)`, [[S1, S2]]);
};

try {
  await cleanup();
  const a = await call(S1), b = await call(S2);
  chk("같은 임시 이름이어도 세션마다 자기 프로젝트", a.project.id !== b.project.id, `${a.project.id} · ${b.project.id}`);
  chk("만들면서 붙는다", a.bound && (await executionSessionProject(S1, ME))?.project_id === a.project.id && (await executionSessionProject(S2, ME))?.project_id === b.project.id);
  const again = await call(S1);
  chk("같은 세션이 다시 부르면 그 프로젝트를 돌려준다", again.project.id === a.project.id && again.bound && again.created === false && (await mine()).length === 2);
  chk("초안으로 태어난다", (await mine()).every((r) => r.draft === true));
} catch (e) { chk("예외", false, e?.stack || String(e)); }
finally { await cleanup().catch(() => {}); await itemsPool.end().catch(() => {}); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
