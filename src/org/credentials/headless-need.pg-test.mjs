// 자료 정리 승인이 필요한가(#5999 결정 8) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/credentials/headless-need.pg-test.mjs
//
// 사양: 워크스페이스 실행 계정이 다른 사람이어도, 나를 실행 계정으로 **명시한** 켜진 레인이나 예약 작업이 있으면 내 승인이 필요하다
//  (그 명시가 워크스페이스 실행 계정보다 앞선다 — scheduler/actions/_headless).
//  N1 실행 계정이 다른 사람이고 나를 적은 것이 없다          → 필요 없음(runner 가 덮거나 · 준비 전)
//  N2 예약 작업의 params.requester 가 나(켜짐)              → 필요(lane_names_me) ★ 레인만 세면 놓친다
//  N3 그 작업이 꺼져 있다                                   → 필요 없음
//  N4 증류기 requester 가 나(앞뒤 공백 포함 · 켜짐)          → 필요
//  N5 실행 계정이 없다                                      → 필요(no_runner)
//  N6 그때 중앙 컴퓨터에 그 AI 의 내 로그인이 있다            → 필요 없음(session_login) — Claude 도 ChatGPT 도 같다(#6830)
//  N7 중앙 로그인을 이 일에 쓰지 않기로 한 워크스페이스        → N5 그대로
//  N8 그 로그인으로 돈 작업이 실패하고 있다                  → N5 그대로
//  N9 중앙을 확인하지 못했다 · 공용 로그인이다                → N5 그대로 ★ 모르면서 «필요 없음» 이라 하지 않는다
import { fakeRelay } from "../../terminal/test-relay.mjs";
const relay = fakeRelay();
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { headlessStatusFor } = await import(`${DIST}/org/credentials/headless-connect.js`);
const { forgetMemberOsStatus } = await import(`${DIST}/terminal/profiles.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const ME = "pgtest-hn-me", BOSS = "pgtest-hn-boss", JOB = "pgtest-hn-job", LANE = "pgtest-hn-lane";
const saved = (await itemsPool.query(`SELECT context_job_policy FROM org_runtime_config WHERE id=1`)).rows[0]?.context_job_policy ?? null;
const claude = async () => (await headlessStatusFor({ memberId: ME, isAdmin: false })).harnesses.find((h) => h.key === "claude");
//  이 시험은 로그인 파일을 서버 밖에서 바꾼다 — 화면들이 5초 동안 함께 쓰는 답(#6820)을 버리고 읽는다.
const both = async () => (forgetMemberOsStatus(ME), await headlessStatusFor({ memberId: ME, isAdmin: false })).harnesses.map((h) => `${h.key}:${h.needed ? "필요" : "아님"}:${h.need_reason}`).sort().join(" ");
const setRunner = (m) => itemsPool.query(`UPDATE org_runtime_config SET context_job_policy=$1::jsonb WHERE id=1`, [JSON.stringify(m ? { runner_member: m } : { runner_member: null })]);
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_cron WHERE id=$1`, [JOB]);
  await itemsPool.query(`DELETE FROM org_distiller WHERE key=$1`, [LANE]);
  await itemsPool.query(`DELETE FROM org_task WHERE requester=$1`, [ME]);
};

try {
  await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES(1) ON CONFLICT DO NOTHING`);
  await cleanup();
  await setRunner(BOSS);
  const n1 = await claude();
  chk("N1 실행 계정이 다른 사람이고 나를 적은 것이 없으면 내 승인은 필요 없다", n1.needed === false && ["runner_covers", "runner_not_ready"].includes(n1.need_reason), JSON.stringify(n1));

  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, enabled) VALUES($1,'t','distill_sources_headless',$2::jsonb,true)`, [JOB, JSON.stringify({ requester: ME })]);
  const n2 = await claude();
  chk("N2 켜진 예약 작업이 나를 실행 계정으로 적었으면 내 승인이 필요하다 — 워크스페이스 실행 계정이 따로 있어도", n2.needed === true && n2.need_reason === "lane_names_me", JSON.stringify(n2));

  await itemsPool.query(`UPDATE org_cron SET enabled=false WHERE id=$1`, [JOB]);
  const n3 = await claude();
  chk("N3 꺼진 작업은 세지 않는다", n3.needed === false, JSON.stringify(n3));

  await itemsPool.query(`INSERT INTO org_distiller(key, label, enabled, requester) VALUES($1,'t',true,$2)`, [LANE, ` ${ME} `]);
  const n4 = await claude();
  chk("N4 켜진 증류기가 나를 실행 계정으로 적었으면(앞뒤 공백이 있어도) 내 승인이 필요하다", n4.needed === true && n4.need_reason === "lane_names_me", JSON.stringify(n4));
  await itemsPool.query(`DELETE FROM org_distiller WHERE key=$1`, [LANE]);

  await setRunner(null);
  const n5 = await claude();
  chk("N5 실행 계정이 없으면 내 승인이 필요하다(잡을 만든 사람 계정으로 돈다)", n5.needed === true && n5.need_reason === "no_runner", JSON.stringify(n5));

  const NEED = "claude:필요:no_runner codex:필요:no_runner", seat = (await import(`${DIST}/terminal/terminal-isolation.js`)).osUsername((await import(`${DIST}/terminal/terminal-isolation.js`)).memberSlug(ME)), login = (v) => { for (const f of [".claude/.credentials.json", ".codex/auth.json"]) relay.put(seat, f, v ? "{}" : null); };
  relay.on();
  const none = await both(); login(true); const n6 = await both(); relay.put(seat, ".claude/.credentials.json", null); const gpt = await both(); login(true);
  chk("N6 ★ 중앙 컴퓨터에 해 둔 로그인이 있으면 그 AI 는 따로 연결할 것이 없다 — ChatGPT 도 Claude 와 같다", none === NEED && n6 === "claude:아님:session_login codex:아님:session_login" && gpt === "claude:필요:no_runner codex:아님:session_login", JSON.stringify({ none, n6, gpt }));
  const allow = (v) => itemsPool.query(`UPDATE org_runtime_config SET context_job_session_login=$1 WHERE id=1`, [v]);
  await allow(false); const n7 = await both(); await allow(true); chk("N7 중앙 로그인을 이 일에 쓰지 않기로 한 워크스페이스에서는 필요하다", n7 === NEED, n7);
  await itemsPool.query(`INSERT INTO org_task(requester, prompt, harness, status, result, finished_at) VALUES ($1, 'x', 'codex', 'failed', '{"auth_failure":{"label":"401 인증 거부"}}'::jsonb, now())`, [ME]);
  const n8 = await both(); await itemsPool.query(`DELETE FROM org_task WHERE requester=$1`, [ME]); chk("N8 그 로그인으로 돈 작업이 실패하고 있는 AI 만 필요하다", n8 === "claude:아님:session_login codex:필요:no_runner", n8);
  relay.broken(true); const n9 = await both(); relay.broken(false); relay.off(); const shared = await both();
  chk("N9 ★ 중앙을 확인하지 못했거나 구성원마다 홈이 따로 없으면(공용 로그인) 필요 없다고 하지 않는다", n9 === NEED && /codex:필요:no_runner/.test(shared), JSON.stringify({ n9, shared }));
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  try { await cleanup(); await itemsPool.query(`UPDATE org_runtime_config SET context_job_policy=$1::jsonb WHERE id=1`, [saved == null ? null : JSON.stringify(saved)]); } catch (e) { console.error("cleanup 실패", e?.message); }
  await itemsPool.end().catch(() => {}); relay.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
