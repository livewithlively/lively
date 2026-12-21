// 실행 정책이 «어떤 컴퓨터에서 도나» 를 돌려주는가(#6666) — 판정의 표는 run-setup.test 가 재고, 여기서는 진짜 정책 · 허용 · 저장된 설정과 이어지는지를 잰다. 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/run-setup.pg-test.mjs
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   T1  구성원이 채널에서 부탁 → 켬 · 제 홈 · 지시가 그렇게 말한다 / 1:1 → 켬 · 그 대화만의 홈
//   T2  가입하지 않은 사람의 부탁(그 에이전트가 받는다) → 끔 · 지시가 «이 자리에 없다» 고 말한다
//   T3  실행 도중 한 사람의 자료를 허락받음 → 다시 물으면 그 대화만의 홈으로 바뀌고 판도 바뀐다 · 거두어도 읽은 뒤면 돌아가지 않는다
//   T4  에이전트 설정의 모델 · 생각 깊이 · 컴퓨터 → 그대로 실린다 · 다른 에이전트에는 섞이지 않는다
//   T5  정해 둔 업무(그 에이전트 자신) → 켬 · 제 홈 / 다른 에이전트의 이름을 댄 업무 → 끔
//   T6  칸이 아직 없는 DB(롤 창) → 기본값으로 돈다
//   H1  모두에게 가는 훅 — 도구에 붙는 것만 기본 에이전트에게 실린다 · 세션의 시작과 끝에 붙는 것은 실리지 않는다 · 다른 에이전트는 배정받은 것만
//   H2  세션에 붙는 훅도 그 에이전트에게 따로 배정하면 실린다 · 금지하면 도구에 붙는 것도 빠진다 · 몇 사람만 받는 훅은 오지 않는다
//   H3  짝훅이 있는 스킬 — 컴퓨터를 쓰는 실행에는 훅과 함께 오고, 쓰지 않는 실행에는 오지 않는다 · 짝훅이 실리지 않으면 스킬도 오지 않는다
//   H4  컴퓨터를 쓰지 않는 실행(가입하지 않은 사람의 부탁) → 훅 · 서브에이전트 · 커맨드가 하나도 없다
//   H5  설정 화면이 같은 말을 한다 — 실리는 것과 까닭
//   H6  끝난 실행 · 없는 실행에는 주지 않는다
import { policyWorld } from "./test-world.mjs";

await policyWorld("run_setup", async ({ D1, P, U1, U3_COLLEAGUE, W1, ask, chk, decide, inW, itemsPool, open, own, sql }) => {
  const bare = { model: null, effort: null, node: null, timeoutMin: null }, eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const c1 = await open({ conv: "t1" }), d1 = await open({ conv: "t1d", audience: D1 });
  chk("★ T1 채널의 부탁은 제 홈, 1:1 은 그 대화만의 홈에서 컴퓨터를 쓴다 · 지시도 그렇게 말한다", eq(c1.r.policy.setup, { builtin: true, home: "own", ...bare }) && eq(d1.r.policy.setup, { builtin: true, home: "conversation", ...bare })
    && /다음 실행에도 남아/.test(c1.r.policy.instructions) && /이 대화의 것이다/.test(d1.r.policy.instructions), [c1.r.policy?.setup, d1.r.policy?.setup]);
  const c2 = await open({ conv: "t2", actor: U3_COLLEAGUE, agent: "open-out" });
  chk("★ T2 가입하지 않은 사람의 부탁에는 컴퓨터를 켜지 않는다", c2.r.ok && c2.r.policy.setup.builtin === false && c2.r.policy.setup.home === "fresh" && /이 자리에 없고 청해도 받을 수 없다/.test(c2.r.policy.instructions), c2.r.ok ? c2.r.policy.setup : c2.r);

  const t3 = await open({ conv: "t3" }), asked = await ask(t3.id, "knowledge_get", "knowledge:doc-u1"), given = await decide(asked.approvalId, U1, "once"), again = await inW(W1, () => P.resolvePolicy(t3.input));
  chk("★ T3 한 사람의 자료를 허락받으면 다음 구간은 그 대화만의 홈이고 판이 바뀐다", t3.r.policy.setup.home === "own" && given.status === "granted" && again.policy.setup.home === "conversation" && again.policy.setup.builtin === true && again.policy.version !== t3.r.policy.version, [asked, given, again.policy?.setup]);
  await sql(W1, `UPDATE agent_run_policy SET private_owner = 'u1' WHERE run_id = $1`, [t3.id]); await sql(W1, `UPDATE agent_access_grant SET ended_at = now(), ended_by = 'u1', ended_why = 'test' WHERE run_id = $1`, [t3.id]);
  chk("T3 읽은 뒤에는 허락을 거두어도 제 홈으로 돌아가지 않는다", (await inW(W1, () => P.resolvePolicy(t3.input))).policy.setup.home === "conversation");

  await sql(W1, `UPDATE agent SET run_setup = '{"model":"claude-opus-5-5","effort":"high","node":"macmini-1"}'::jsonb WHERE key = 'closed'`);
  const t4 = await open({ conv: "t4", agent: "closed" }), t4b = await open({ conv: "t4b" });
  chk("★ T4 설정의 모델 · 생각 깊이 · 컴퓨터가 그 에이전트에만 실린다", eq(t4.r.policy.setup, { builtin: true, home: "own", model: "claude-opus-5-5", effort: "high", node: "macmini-1", timeoutMin: null }) && eq(t4b.r.policy.setup, { builtin: true, home: "own", ...bare }), [t4.r.policy?.setup, t4b.r.policy?.setup]);

  const work = (key) => ({ actor: { system: "lively", externalId: `agent:${key}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null }), place = { scope: "group", placeKey: "lively:work:closed", memberId: null, hasExternal: false };
  const t5 = await open({ conv: "t5", agent: "closed", requester: work("closed"), audience: place, mode: "autonomous" }), t5b = await open({ conv: "t5b", agent: "closed", requester: work("liv"), audience: place, mode: "autonomous" });
  chk("★ T5 정해 둔 업무는 제 홈에서 컴퓨터를 쓴다 · 다른 에이전트의 이름을 댄 업무에는 켜지 않는다", t5.r.ok && t5.r.policy.setup.builtin && t5.r.policy.setup.home === "own" && (!t5b.r.ok || t5b.r.policy.setup.builtin === false), [t5.r.ok ? t5.r.policy.setup : t5.r, t5b.r.ok ? t5b.r.policy.setup : t5b.r]);

  // ══════════ 훅 · 서브에이전트 · 커맨드 ══════════
  const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, ""), { upsertOrgHook } = await import(`${D}/org/store/hooks.js`), { upsertOrgHarnessAsset } = await import(`${D}/org/store/harness-assets.js`), { setHarnessRule } = await import(`${D}/org/store/harness-rules.js`), { agentAssets } = await import(`${D}/v6/record/run-assets.js`);
  const ctx = { actor: "boss", source: "pgt" }, mkHook = (id, event, matcher, more = {}) => inW(W1, () => upsertOrgHook({ id, harness: "all", event, matcher, source_code: `process.exit(0); // ${id}`, enabled: true, ...more }, ctx)), mkAsset = (id, kind, more = {}) => inW(W1, () => upsertOrgHarnessAsset({ id, kind, description: `${id} 설명`, body: `${id} 본문`, enabled: true, ...more }, ctx));
  await mkHook("guard-shell", "PreToolUse", "Bash"); await mkHook("name-session", "SessionStart", null); await mkHook("few-only", "PreToolUse", "Bash", { target_members: ["u2"] }); await mkHook("codex-only", "PreToolUse", "Bash", { harness: "codex" });
  await mkAsset("reviewer", "subagent"); await mkAsset("greet", "command"); await mkAsset("danger", "skill", { paired_hook_id: "guard-shell" }); await mkAsset("loose", "skill", { paired_hook_id: "name-session" }); await mkAsset("plain", "skill");
  const rule = (kind, id, agent, r) => inW(W1, () => setHarnessRule({ kind, id, subject: { kind: "agent", id: agent } }, r, null, ctx)), kit = (id) => inW(W1, () => P.runKit(id)), skills = async (id) => (await inW(W1, () => P.runSkills(id))).map((s) => s.id).filter((x) => ["danger", "loose", "plain"].includes(x)).sort().join();
  const mine = (k) => k.files.map((f) => f.path).filter((p) => /guard-shell|name-session|few-only|codex-only|reviewer|greet/.test(p)).sort().join(" "), LIV = "agents/reviewer.md commands/greet.md hooks/guard-shell.mjs";
  const h1 = await open({ conv: "h1" }), k1 = await kit(h1.id), k1o = await kit((await open({ conv: "h1o", agent: "closed" })).id);
  chk("★ H1 기본 에이전트는 모두에게 가는 것 가운데 도구에 붙는 훅과 서브에이전트 · 커맨드를 싣는다 · 다른 에이전트는 배정받지 않은 것을 싣지 않는다", mine(k1) === LIV && k1.hooks.PreToolUse.some((e) => /guard-shell/.test(e.hooks[0].command) && e.matcher === ".*(?:Bash).*") && !k1.hooks.SessionStart && mine(k1o) === "", [mine(k1), mine(k1o)]);
  chk("★ H3 짝훅이 있는 스킬은 훅과 함께 온다 · 짝훅이 실리지 않는 스킬은 오지 않는다", (await skills(h1.id)) === "danger,plain", await skills(h1.id));
  await rule("hook", "name-session", "liv", "on"); const k2 = await kit(h1.id), s2 = await skills(h1.id); await rule("hook", "guard-shell", "liv", "forbid"); const k3 = await kit(h1.id), s3 = await skills(h1.id);
  chk("★ H2 세션에 붙는 훅도 따로 배정하면 실린다(그 훅을 기다리던 스킬도) · 금지한 훅은 빠지고 그 훅이 지키던 스킬도 빠진다", !!k2.hooks.SessionStart && /name-session/.test(mine(k2)) && s2 === "danger,loose,plain" && !/guard-shell/.test(mine(k3)) && s3 === "loose,plain", [mine(k2), s2, mine(k3), s3]);
  const view = Object.fromEntries((await inW(W1, () => agentAssets({ key: "liv", isDefault: true }))).assets.map((a) => [`${a.kind}:${a.id}`, `${a.on ? "받음" : "안 받음"} ${a.not_carried ?? "-"}`]));
  await rule("hook", "guard-shell", "liv", null); await rule("hook", "name-session", "liv", null);
  const view2 = Object.fromEntries((await inW(W1, () => agentAssets({ key: "liv", isDefault: true }))).assets.map((a) => [`${a.kind}:${a.id}`, `${a.on ? "받음" : "안 받음"} ${a.not_carried ?? "-"}`]));
  chk("★ H5 설정 화면이 실행과 같은 말을 한다", view["hook:guard-shell"].startsWith("안 받음") && view["hook:name-session"] === "받음 -" && view["skill:danger"].endsWith("paired_hook") && view2["hook:name-session"] === "받음 session_hook" && view2["hook:guard-shell"] === "받음 -" && view2["hook:codex-only"].endsWith("other_harness") && view2["skill:loose"] === "받음 paired_hook" && view2["subagent:reviewer"] === "받음 -" && view2["hook:few-only"].startsWith("안 받음"), [view, view2]);
  const h4 = await open({ conv: "h4", actor: U3_COLLEAGUE, agent: "open-out" }); for (const [k, id] of [["hook", "guard-shell"], ["subagent", "reviewer"], ["skill", "danger"], ["skill", "plain"]]) await rule(k, id, "open-out", "on");
  const k4 = await kit(h4.id), same4 = await kit((await open({ conv: "h4b", agent: "open-out" })).id);
  chk("★ H4 · H3 컴퓨터를 쓰지 않는 실행에는 훅 · 서브에이전트가 없고 짝훅이 있는 스킬도 오지 않는다 · 같은 에이전트라도 구성원의 부탁이면 온다", eq(k4, { files: [], hooks: null }) && (await skills(h4.id)) === "plain" && mine(same4) === "agents/reviewer.md hooks/guard-shell.mjs", [k4, await skills(h4.id), mine(same4)]);
  await inW(W1, () => P.closeRun(h1.id, "시험")); const gone = []; for (const id of [h1.id, "no-such-run"]) { try { await kit(id); gone.push("줌"); } catch { gone.push("거절"); } }
  chk("H6 끝난 실행 · 없는 실행에는 주지 않는다", gone.join() === "거절,거절", gone);

  await own.query(`ALTER TABLE agent DROP COLUMN run_setup`);
  const t6 = await open({ conv: "t6", agent: "closed" });
  chk("T6 칸이 아직 없는 DB 에서도 기본값으로 돈다", t6.r.ok && eq(t6.r.policy.setup, { builtin: true, home: "own", ...bare }), t6.r.ok ? t6.r.policy.setup : t6.r);
});
