// «내 계정으로 직접 사용» 스위치(#5999 결정 4) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/store/connect-pref.pg-test.mjs
//
// 사양: 구성원이 앱마다 AI 의 직접 사용(도구 호출)을 켜고 끈다. 연결(로그인)은 건드리지 않는다. 기본은 켬.
//  T1 줄이 없으면 켬 — 어느 앱이든 호출이 나간다
//  T2 끄면 그 사람 · 그 앱만 막힌다(다른 앱 · 다른 사람은 그대로) · 같은 값으로 다시 끄면 «바뀌지 않음»
//  T3 다시 켜면 풀린다
//  T4 도구 이름 · 대리 MCP 서버 이름 → 앱 — 스위치가 있는 앱만 · 모르는 도구는 막지 않는다
//  T5 신원이 없는 호출(조직 공용 도구) · 스위치가 없는 앱은 늘 나간다
//  T6 http_proxy 도구 호출 — 꺼 둔 사람의 호출은 밖으로 나가지 않고 안내 문장으로 끝난다(연결 토큰을 읽기도 전에)
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const P = await import(`${DIST}/org/store/connect-pref.js`);
const { runHttpProxyTool } = await import(`${DIST}/mcp/dynamic-tools.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const A = "pgtest-cp-a", B = "pgtest-cp-b";
const cleanup = () => itemsPool.query(`DELETE FROM member_connect_pref WHERE member_id = ANY($1::text[])`, [[A, B]]);

try {
  await cleanup(); P._resetConnectPrefCacheForTest();
  chk("T1 줄이 없으면 켬", (await P.memberToolsAllowed(A, "github")) && (await P.memberToolsAllowed(A, "slack")));

  const c1 = await P.setMemberTools(A, "GitHub ", false);
  const c1b = await P.setMemberTools(A, "github", false);
  chk("T2 끄면 그 사람 · 그 앱만 막힌다 · 같은 값은 «바뀌지 않음»",
    c1 === true && c1b === false && !(await P.memberToolsAllowed(A, "github")) && (await P.memberToolsAllowed(A, "slack")) && (await P.memberToolsAllowed(B, "github")),
    JSON.stringify({ c1, c1b }));

  //  T6 — 꺼 둔 사람의 http_proxy 호출은 나가지 않는다. url 은 닿을 수 없는 곳: 문이 먼저 막지 않으면 다른 오류(자격 없음 · 연결 실패)가 난다.
  const tool = { name: "github_get_issue", url: "https://127.0.0.1:9/never", method: "GET", auth_kind: "github_pat", level: "L0" };
  let msgA = "", msgB = "";
  try { await runHttpProxyTool(tool, {}, A); } catch (e) { msgA = String(e?.message || e); }
  try { await runHttpProxyTool(tool, {}, B); } catch (e) { msgB = String(e?.message || e); }
  chk("T6 꺼 둔 사람의 도구 호출은 안내 문장으로 끝난다 — 켜 둔 사람은 그 문에 걸리지 않는다",
    /꺼 두었습니다/.test(msgA) && !/꺼 두었습니다/.test(msgB), JSON.stringify({ msgA: msgA.slice(0, 80), msgB: msgB.slice(0, 80) }));

  const c3 = await P.setMemberTools(A, "github", true);
  chk("T3 다시 켜면 풀린다", c3 === true && (await P.memberToolsAllowed(A, "github")));

  chk("T4 도구 · 서버 이름 → 앱(스위치가 있는 앱만)",
    P.appOfToolName("github_create_issue") === "github" && P.appOfToolName("ext__linear__list_issues") === "linear"
    && P.appOfToolName("slack_send_message") === "slack" && P.appOfToolName("prom_query") === null && P.appOfToolName("knowledge_save") === null
    && P.appOfMcpServer("Notion") === "notion" && P.appOfMcpServer("internal-wiki") === null);

  await P.setMemberTools(A, "slack", false);
  chk("T5 신원이 없는 호출 · 스위치가 없는 앱은 늘 나간다",
    (await P.memberToolsAllowed(null, "slack")) && (await P.memberToolsAllowed(A, null)) && !(await P.memberToolsAllowed(A, "slack")));
  let threw = false;
  try { await P.setMemberTools(A, "prometheus", false); } catch { threw = true; }
  chk("T5b 스위치가 없는 앱은 끌 수 없다", threw);
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  try { await cleanup(); } catch (e) { console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
