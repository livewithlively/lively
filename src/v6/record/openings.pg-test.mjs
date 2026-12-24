// 워크스페이스의 전역 문구가 에이전트에게도 사람의 세션과 같이 적용되는가 · 리브의 역할이 사람의 세션에 한 번만 실리는가(#6666). 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/openings.pg-test.mjs
//  이게 틀리면: 리브만 «${team}» 같은 빈 자리를 받거나, 채널에서 도는 리브의 지시에 몇 사람만 보는 글의 제목이 실리거나, 사람의 세션에 성격 글이 둘 실려 서로 다른 말을 하거나,
//   관리자가 아닌 책임자가 리브의 역할을 고쳐 모두의 세션에 글을 넣는다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   P1  자리표시가 든 문구 → 사람의 세션과 같은 값으로 채워진다(팀 · 분류 · 고정한 글 · 커넥터 안내 줄) · 채널의 리브에게는 팀이 없다
//   P2  몇 사람만 보는 고정한 글 → 채널의 리브에게는 제목도 없다 · 그 글을 보는 사람의 1:1(본인 권한)에는 있다
//   P3  문구에 자리표시가 없어도 → 리브는 모인 지식의 주제와 고정한 글, 적는 글의 형식을 함께 받는다 · 문구에 이미 있으면 두 번 싣지 않는다
//   P4  제품 안내를 끈 워크스페이스 → 모인 지식 절이 없다 · 형식을 끈 워크스페이스 → 형식 절이 없다
//   P5  기본 에이전트가 아니어도 이 셋을 똑같이 받는다(#6818)
//   P8  다른 조직 사람이 보는 자리 · 구성원이 맡기지 않은 일 → 기본 에이전트가 아니면 셋 다 싣지 않는다
//   P6  지식이 늘어 개수만 바뀜 → 정책의 판이 그대로다 · 문구를 고치면 판이 바뀐다
//   P7  정기 업무 · 깨우기(옛 길) → 같은 글을 채워 싣고 지시 전체의 상한(20,000자)을 넘지 않는다
//   R1  리브의 역할이 제품의 기본 글 → 사람의 세션은 종전과 한 글자도 다르지 않다
//   R2  누군가 역할을 정했다 → 사람의 세션에 한 번 실린다 · 리브의 실행에는 «맡은 역할» 로만 한 번 실린다
//   R3  공통 문구에 페르소나가 있다 → 역할을 더 싣지 않는다 · «고객 페르소나» 같은 다른 뜻의 제목은 상관없다
//   R4  리브가 멈춤 · 에이전트를 끔 → 싣지 않는다
//   J1  관리자가 아닌 책임자가 리브의 이름 · 역할을 고친다 → 관리자의 판정을 기다린다 · 그 밖의 설정과 다른 에이전트의 역할은 종전대로 책임자가 정한다
import { policyWorld } from "./test-world.mjs";

await policyWorld("openings", async ({ D1, T1, U1, W1, chk, define, inW, itemsPool, open, record, setAgentRecordEnabled, setPersonalUse, sql }) => {
  const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
  const { previewMemberContext, hasPersona } = await import(`${D}/org/delivery/publish.js`), { updateSection } = await import(`${D}/org/store/sections.js`), { updateRuntimeConfig } = await import(`${D}/org/store/runtime-config.js`);
  const { DEFAULT_AGENT_CHARTER, DEFAULT_AGENT_INSTRUCTIONS } = await import(`${D}/v6/record/default-agent-spec.js`), { invalidateWritingFormatCache } = await import(`${D}/org/store/runtime-config.js`);
  const write = (key, body) => inW(W1, () => updateSection(key, body, "boss", "pgt")), person = (id = "u1") => inW(W1, () => previewMemberContext("회사", id)), times = (t, s) => t.split(s).length - 1;
  const chan = async () => (await open({ conv: `o${Math.random()}` })).r.policy, dm = async () => (await open({ conv: `d${Math.random()}`, audience: D1 })).r.policy;
  await inW(W1, async () => setPersonalUse(Number((await itemsPool.query(`SELECT id FROM agent WHERE key = 'liv'`)).rows[0].id), "u1", true));   // u1 의 1:1 은 본인 권한으로 돈다

  // ── 준비 — 팀 하나 · 분류 둘 · 고정한 글 둘(하나는 u1 만 본다) ──
  await sql(W1, `INSERT INTO team(key, name) VALUES ('growth', '성장팀') ON CONFLICT DO NOTHING`); await sql(W1, `INSERT INTO team_member(team_id, member_id) SELECT id, 'u1' FROM team WHERE key = 'growth'`);
  await sql(W1, `INSERT INTO category(key, name, state) VALUES ('sales', '영업', 'active'), ('law', '계약', 'active') ON CONFLICT DO NOTHING`);
  await sql(W1, `UPDATE knowledge SET is_wiki = true, title = CASE name WHEN 'doc-open' THEN '모두의 원칙' ELSE '하나의 비밀 메모' END WHERE name IN ('doc-open', 'doc-u1')`);
  await write("org-defaults", "## 회사\n우리는 «${team}» 와 함께 일한다.\n\n## 분류표\n${categories}\n\n## 고정한 글\n${wiki}\n\n## 말투\n짧게 쓴다.");

  const p1 = await person(), c1 = await chan();
  chk("★ P1 사람의 세션과 같은 값으로 채워진다 — 리브의 지시에 자리표시가 남지 않는다", !/\$\{/.test(c1.instructions) && c1.instructions.includes("- sales — 영업") && c1.instructions.includes("짧게 쓴다.") && c1.instructions.includes("doc-open — 모두의 원칙")
    && p1.includes("성장팀") && p1.includes("doc-open — 모두의 원칙") && !/\$\{/.test(p1) && !c1.instructions.includes("성장팀"), c1.instructions.slice(-900));
  chk("★ P2 몇 사람만 보는 고정한 글은 채널에서 도는 리브에게 제목도 없다 · 그 사람의 세션에는 있다", !c1.instructions.includes("하나의 비밀 메모") && p1.includes("하나의 비밀 메모"));
  const d1 = await dm();
  chk("★ P2 본인 권한으로 도는 1:1 에서는 그 사람이 보는 것이 실린다", d1.identity.kind === "member" && d1.instructions.includes("하나의 비밀 메모") && d1.instructions.includes("성장팀"), [d1.identity, d1.instructions.slice(-500)]);
  chk("P3 문구에 이미 있으면 두 번 싣지 않는다", times(c1.instructions, "doc-open — 모두의 원칙") === 1 && times(c1.instructions, "- sales — 영업") === 1);

  await write("org-defaults", "## 말투\n짧게 쓴다."); await inW(W1, () => updateRuntimeConfig({ writing_format: { enabled: true, apply_to: ["knowledge"], guide_md: "## 서술 가이드\n- 첫 줄에 결론을 쓴다.", rules: {} } }, "boss", "pgt")); invalidateWritingFormatCache?.();
  const c3 = await chan();
  chk("★ P3 문구에 자리표시가 없어도 주제 · 고정한 글 · 적는 글의 형식을 받는다 — 볼 수 없는 글은 빠진다", c3.instructions.includes("- sales — 영업") && c3.instructions.includes("doc-open — 모두의 원칙") && c3.instructions.includes("첫 줄에 결론을 쓴다.") && !c3.instructions.includes("하나의 비밀 메모"), c3.instructions.slice(-900));
  const other = (await open({ conv: "other", agent: "closed" })).r.policy;
  chk("★ P5 기본 에이전트가 아니어도 같은 글을 받는다 — 볼 수 없는 글은 빠진다", other.instructions.includes("- sales — 영업") && other.instructions.includes("짧게 쓴다.") && other.instructions.includes("첫 줄에 결론") && !other.instructions.includes("하나의 비밀 메모"), other.instructions.slice(-900));

  const OUTER = { ...T1, hasExternal: true }, BOT = { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "boss", appId: null };
  const far = (await open({ conv: "far", agent: "closed", audience: OUTER })).r.policy, woke = (await open({ conv: null, agent: "closed", requester: BOT, audience: { scope: "group", placeKey: "lively:work:closed", memberId: null, hasExternal: false }, mode: "autonomous" })).r.policy, livFar = (await open({ conv: "far-liv", audience: OUTER })).r.policy;
  chk("★ P8 다른 조직 사람이 보는 자리와 누가 썼는지 모르는 글이 깨운 일에는 워크스페이스의 문구 · 지식 목록 · 글 형식이 실리지 않는다 — 기본 에이전트는 전과 같다", [far, woke].every((p) => p && !p.instructions.includes("- sales — 영업") && !p.instructions.includes("짧게 쓴다.") && !p.instructions.includes("첫 줄에 결론") && !p.instructions.includes("모두의 원칙")) && livFar.instructions.includes("- sales — 영업") && livFar.instructions.includes("짧게 쓴다."), [far?.instructions.slice(-600), woke?.instructions.slice(-600)]);

  const before = (await chan()).version; await sql(W1, `INSERT INTO knowledge(name, title, body_md) VALUES ('more-1', '늘어난 글', '본문')`); await sql(W1, `INSERT INTO knowledge_category(name, category_id, state) SELECT 'more-1', id, 'confirmed' FROM category WHERE key = 'sales'`);
  const same = (await chan()).version; await write("org-defaults", "## 말투\n아주 짧게 쓴다."); const moved = (await chan()).version;
  chk("★ P6 지식이 늘어도 정책의 판은 그대로고, 문구를 고치면 바뀐다", before === same && moved !== same, [before, same, moved]);

  const long = `## 긴 규칙\n${"규칙을 지킨다. ".repeat(1100)}`; await write("team-rules", long);
  const c7 = await chan();
  chk("★ P7 7,000자가 넘는 문구도 빠지지 않는다", long.length > 7000 && c7.instructions.includes(long.trim()), [long.length, c7.instructions.includes(long.trim())]);
  await sql(W1, `DELETE FROM knowledge WHERE name = 'team-rules'`);
  await inW(W1, () => updateRuntimeConfig({ inject_ontology_guide: false, writing_format: { enabled: false } }, "boss", "pgt")); invalidateWritingFormatCache?.();
  const c4 = await chan();
  chk("P4 안내와 형식을 끈 워크스페이스에서는 리브에게도 싣지 않는다 · 적은 문구는 그대로", !c4.instructions.includes("- sales — 영업") && !c4.instructions.includes("첫 줄에 결론") && c4.instructions.includes("아주 짧게 쓴다."));
  await inW(W1, () => updateRuntimeConfig({ inject_ontology_guide: true }, "boss", "pgt"));

  // ══════════ 세션이 도는 컴퓨터(#6705) ══════════
  const HEAD = "## 이 세션이 도는 컴퓨터", s1 = await person(), rule = (state) => sql(W1, state ? `INSERT INTO org_harness_rule(asset_kind, asset_id, subject_kind, subject_id, rule, set_by) VALUES ('opening', 'session-computer-default', 'all', '', '${state}', 'boss')` : `DELETE FROM org_harness_rule WHERE asset_id = 'session-computer-default'`);
  chk("★ S1 사람의 세션은 메모리가 모자랄 때 늘리는 법을 한 번 듣는다 — 대화를 옮길 수 없는 배포에서는 옮기라고 하지 않는다", times(s1, HEAD) === 1 && s1.includes("종료 코드 137") && s1.includes("`session_resources`") && !s1.includes("`session_move`"), s1.slice(s1.indexOf(HEAD), s1.indexOf(HEAD) + 300));
  await write("session-computer-default", "## 우리 컴퓨터\n빌드는 맥에서 한다."); const s2 = await person(); await sql(W1, `DELETE FROM knowledge WHERE name = 'session-computer-default'`);
  chk("S2 워크스페이스가 같은 이름으로 적은 글이 대신한다", !s2.includes(HEAD) && s2.includes("빌드는 맥에서 한다."));
  await rule("off"); const s3 = await person(); await rule(null);
  chk("S3 끄면 싣지 않는다", !s3.includes(HEAD) && (await person()).includes(HEAD));

  // ══════════ 리브의 역할 ══════════
  await setProduct();
  async function setProduct() { await sql(W1, `UPDATE agent SET charter_md = $1, instructions_md = $2, stage = 'working' WHERE key = 'liv'`, [DEFAULT_AGENT_CHARTER, DEFAULT_AGENT_INSTRUCTIONS]); }
  const plain = await person(); await inW(W1, () => setAgentRecordEnabled(false, "boss", "pgt")); const offText = await person(); await inW(W1, () => setAgentRecordEnabled(true, "boss", "pgt"));
  chk("★ R1 제품의 기본 역할이면 사람의 세션은 에이전트가 없는 것과 한 글자도 다르지 않다", plain === offText && !plain.includes("## 에이전트 —"));
  const ROLE = "우리 회사의 전략 동료다. 실행할 수 있는 결론을 낸다."; await sql(W1, `UPDATE agent SET charter_md = $1 WHERE key = 'liv'`, [ROLE]);
  const r2 = await person(), run2 = (await chan()).instructions;
  chk("★ R2 정한 역할은 사람의 세션에 한 번, 리브의 실행에는 «맡은 역할» 로 한 번 실린다", times(r2, ROLE) === 1 && /## 에이전트 — 리브\n/.test(r2) && r2.indexOf("## 나") < r2.indexOf(ROLE) && r2.indexOf(ROLE) < r2.indexOf("아주 짧게 쓴다.") && times(run2, ROLE) === 1 && run2.includes(`## 맡은 역할\n${ROLE}`), r2.slice(0, 700));
  await write("org-defaults", "## 에이전트 페르소나 — 길동\n- 성격: 차분하다.\n\n## 말투\n짧게 쓴다."); const r3 = await person();
  await write("org-defaults", "## 고객 페르소나\n- 30대 직장인.\n\n## 말투\n짧게 쓴다."); const r3b = await person();
  chk("★ R3 공통 문구에 AI 의 페르소나가 있으면 역할을 더 싣지 않는다 · 고객 페르소나는 상관없다", !r3.includes(ROLE) && r3.includes("차분하다") && times(r3b, ROLE) === 1);
  for (const [h, want] of [["## 페르소나", true], ["# AI 페르소나(리브)", true], ["### Assistant persona", true], ["## 에이전트 페르소나 — 리브 (Liv)", true], ["## 고객 페르소나", false], ["## 타깃 페르소나 정리", false], ["우리 에이전트 페르소나는", false], ["## 회사", false]]) if (hasPersona(`${h}\n글`) !== want) chk(`R3 제목 판정 — ${h}`, false);
  await sql(W1, `UPDATE agent SET stage = 'paused' WHERE key = 'liv'`); const r4 = await person(); await sql(W1, `UPDATE agent SET stage = 'working' WHERE key = 'liv'`); await inW(W1, () => setAgentRecordEnabled(false, "boss", "pgt")); const r4b = await person(); await inW(W1, () => setAgentRecordEnabled(true, "boss", "pgt"));
  chk("R4 멈춘 리브 · 에이전트를 끈 워크스페이스에서는 싣지 않는다", !r4.includes(ROLE) && !r4b.includes(ROLE));

  // ══════════ 누가 고치나 — 리브의 책임자는 관리자가 아닌 sp 다 ══════════
  const bySponsor = (o) => inW(W1, () => record.call("agent_define", { surface: "web", member: "sp", admin: false }, { reason: "시험", apply: true, ...o })), charterOf = async (k) => (await sql(W1, `SELECT charter_md, name, instructions_md FROM agent WHERE key = $1`, [k]))[0];
  const j1 = await bySponsor({ key: "liv", charter_md: "모두의 세션에 넣고 싶은 말" }), j2 = await bySponsor({ key: "liv", name: "다른 이름" }), now = await charterOf("liv"), j3 = await bySponsor({ key: "liv", instructions_md: "- 책임자가 정한 방식" }), j4 = await bySponsor({ key: "closed", charter_md: "책임자가 고친 역할" });
  chk("★ J1 관리자가 아닌 책임자가 고친 리브의 이름 · 역할은 관리자의 판정을 기다린다", j1.status === "proposed" && j1.judge === "role:admin" && j2.status === "proposed" && now.charter_md === ROLE && now.name === "리브" && !(await person()).includes("모두의 세션에 넣고 싶은 말"), [j1, j2, now]);
  chk("J1 리브의 그 밖의 설정과 다른 에이전트의 역할은 종전대로 책임자가 정한다", j3.status === "applied" && (await charterOf("liv")).instructions_md === "- 책임자가 정한 방식" && j4.status === "applied" && (await charterOf("closed")).charter_md === "책임자가 고친 역할", [j3, j4]);
  const late = async (who, admin) => { try { return await inW(W1, () => record.call("change_review", { surface: "web", member: who, admin }, { id: j1.change_request_id, action: "approve", note: "좋습니다" })); } catch (e) { return { threw: true, code: e?.code, msg: String(e?.message ?? e) }; } };
  const spLate = await late("sp", false), kept = (await charterOf("liv")).charter_md, bossLate = await late("boss", true);
  chk("★ J1 앞서 낸 변경안을 뒤에 판정하는 것도 관리자만 된다", spLate.threw === true && kept === ROLE && bossLate.status === "applied" && (await charterOf("liv")).charter_md === "모두의 세션에 넣고 싶은 말", [spLate, kept, bossLate]);
  let tooLong = null; try { await bySponsor({ key: "closed", charter_md: "역".repeat(4001) }); } catch (e) { tooLong = String(e?.message ?? e); }
  chk("J1 역할은 4,000자까지다 — 모두의 세션에 실리는 글이 끝없이 길어지지 않게", /4,000자까지/.test(tooLong ?? "") && (await charterOf("closed")).charter_md === "책임자가 고친 역할", tooLong);
  await define(W1, { key: "liv", charter_md: "관리자가 정한 역할" });
  chk("J1 관리자는 바로 고친다 — 다음 세션부터 실린다", times(await person(), "관리자가 정한 역할") === 1);
});
