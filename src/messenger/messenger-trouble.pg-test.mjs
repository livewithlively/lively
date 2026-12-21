// 메신저 대화 — 느리고 고장 나는 메신저에서도 답은 하나(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-trouble.pg-test.mjs
//  이게 틀리면: 슬랙이 잠깐 느리거나 게이트웨이가 다시 뜰 때 답이 사라지거나 둘이 된다.
//  표
//   R1 속도 제한 · 답 없음(하고도 못 들음) · 답 없음(하지 않음) — 답은 하나   R2 보이다 죽은 프로세스를 정비가 잇는다   R3 사건이 두 번 · 늦게 와도 한 번
//   R4 실행 코어의 사건이 receive 의 답보다 먼저 와도 자리를 찾는다   R5 놓친 사건을 정비가 채운다 — 오래 조용한 실행이 스무 개 넘게 앞에 있어도
//   R6 이어 쓴 뒤 적기 전에 죽어도 같은 조각이 둘이 되지 않는다   R7 메신저가 오래 멈춰도 끝난 답을 버리지 않는다   R8 다리를 껐다 켜도 답이 온다
//   R9 우리 쪽 고장(금고에 토큰이 없다)은 간격을 늘려 다시 한다   R10 올린 뒤 적기 전에 죽은 물음 · 본인에게만 보낸 답도 하나   R11 지울 수 없는 자리에서도 좁은 답의 앞부분이 남지 않는다
//   R13 다른 프로세스가 자리를 쥔 채 꺼져도(배포 교대) 자리가 풀리면 스스로 잇는다 — 정비가 돌지 않아도: 매니지드의 조용한 워크스페이스에는 정비가 5분에 한 번 온다
//   R14 꺼질 때는 하던 걸음을 마치고 자리를 놓는다 · 끝낼 때를 넘기면 다음 걸음 앞에서 놓는다 · 꺼지는 중에 온 사건도 다음 프로세스가 잇는다
//   R12 한 번 막혔다 풀린 실행도 다음 사건을 곧바로 보인다
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("mt", async ({ chk, slack, rt, engine, port, bridges, owner, T1, W1, U1, BOT, connectRuntime, sweepMessenger, withTenant, dm, reply, waitReq, quiet, done, ask, choice, press }) => {
  connectRuntime(rt);
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), { clearSlackInstallations } = await import(`${D}/messenger/slack/installation.js`), { GATEWAY_OWNER, setMemberSecret, deleteMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
  const inT = (fn) => withTenant(T1, fn), sweep = async () => { await inT(() => sweepMessenger()); await quiet(); }, rowOf = async (id) => (await owner(`SELECT * FROM org_messenger_run WHERE run_id = $1 AND tenant_id = $2`, [id, W1]))[0];
  const due = async (id) => { await owner(`UPDATE org_messenger_run SET next_at = now(), lease_until = NULL WHERE run_id = $1 AND tenant_id = $2`, [id, W1]); await sweep(); };
  const MINE = { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false };
  // ── R 느리고 고장 나는 슬랙 ──
  { const run = async (name, setup, text) => { const { root, id } = await ask(name); await quiet(); setup(); await rt.emit(T1, id, "completed", done(text)); await until(() => slack.texts("C1", root).includes(text) && slack.sessions.get(`C1|${root}`) === "active", 20_000); await quiet(); return slack.texts("C1", root); };
    const [a, b, c] = await Promise.all([run("속도 제한", () => slack.fault("chat.postMessage", "limited", 1), "속도 제한 뒤의 답"), (async () => { await sleep(2500); return run("하고도 못 들음", () => slack.fault("chat.postMessage", "lost", 1), "올라갔지만 못 들은 답"); })(), (async () => { await sleep(6000); return run("하지 않음", () => slack.fault("chat.postMessage", "down", 1), "올라가지 않아 다시 올린 답"); })()]);
    chk("R1 속도 제한(429) — 기다렸다 한 번", J(a) === J(["속도 제한 뒤의 답"]), a); chk("R1 올리고도 답을 못 들었으면 찾아보고 다시 올리지 않는다", J(b) === J(["올라갔지만 못 들은 답"]), b); chk("R1 올라가지 않았으면 다시 올린다", J(c) === J(["올라가지 않아 다시 올린 답"]), c); }
  { const { root, id } = await ask("보이다 죽음"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "절반까지 보였습니다. " }); await until(() => slack.visible("C1", root).length === 1); await quiet();
    //  죽은 프로세스를 흉내 낸다 — 답은 적혔는데 그리는 고리 · 타이머가 사라지고, 자리는 죽은 쪽이 쥐고 있다.
    await owner(`UPDATE org_messenger_run SET lease_until = now() + interval '1 hour', lease_by = 'dead' WHERE run_id = $1 AND tenant_id = $2`, [id, W1]);
    await rt.emit(T1, id, "completed", done("절반까지 보였습니다. 나머지도 보입니다.")); await quiet(); engine.stopMessengerTimersForTest();
    const stuck = slack.texts("C1", root).join(""); await owner(`UPDATE org_messenger_run SET lease_until = now() - interval '1 second' WHERE run_id = $1`, [id]);
    await withTenant(T1, () => sweepMessenger()); await until(() => slack.texts("C1", root).join("").endsWith("나머지도 보입니다.")); await quiet();
    chk("R2 보이다 죽은 답을 정비가 이어서 마저 보인다(겹치지 않게)", !stuck.includes("나머지") && J(slack.texts("C1", root)) === J(["절반까지 보였습니다. 나머지도 보입니다."]), slack.texts("C1", root)); }
  { const { root, id } = await ask("사건이 겹침"); const e = await rt.emit(T1, id, "completed", done("한 번만 보이는 답")); const target = rt.runs.get(`${W1}|${id}`).target;
    await withTenant(T1, async () => { await port.deliver(target, e); await port.deliver(target, { ...e, seq: 9, kind: "failed", payload: { code: "x", message: "늦은 실패", retryable: false } }); await port.deliver(target, { ...e, seq: 10, kind: "text_delta", payload: { offset: 0, text: "늦은 조각" } }); });
    await until(() => slack.texts("C1", root).includes("한 번만 보이는 답")); await quiet(); chk("R3 같은 사건이 또 와도 · 끝난 뒤 늦게 와도 답은 하나", J(slack.texts("C1", root)) === J(["한 번만 보이는 답"]), slack.texts("C1", root)); }
  { const root = slack.newTs(), n = rt.of(T1).length;
    rt.next.push(async (req, k) => { const out = rt.open(req, k); await rt.emit(T1, out.runId, "accepted", { ahead: 0, agent: null, sourceEventId: req.eventId, requester: req.actorRef }); await rt.emit(T1, out.runId, "completed", done("번개 같은 답")); return out; });
    await dm("U0000001", "빨리", { ts: root }); await waitReq(n + 1); await until(() => slack.texts("D0000001", root).includes("번개 같은 답")); await quiet();
    chk("R4 사건이 접수 답보다 먼저 와도 부른 글의 스레드에 답한다", J(slack.texts("D0000001", root)) === J(["번개 같은 답"]), slack.texts("D0000001")); }
  { const { root, id } = await ask("놓친 사건"); await rt.emit(T1, id, "completed", done("정비가 찾아온 답"), { silent: true }); await owner(`UPDATE org_messenger_run SET updated_at = now() - interval '5 minutes' WHERE run_id = $1`, [id]);
    await withTenant(T1, () => sweepMessenger()); await until(() => slack.texts("C1", root).includes("정비가 찾아온 답")); await quiet(); chk("R5 전해지지 않은 사건을 정비가 실행 코어에 물어 채운다", J(slack.texts("C1", root)) === J(["정비가 찾아온 답"])); }
  // ── R13 · R14 배포 교대 ──
  { const { root, id } = await ask("교대와 겹친 일"); await quiet(); const held = (sec) => owner(`UPDATE org_messenger_run SET lease_until = now() + make_interval(secs => $3), lease_by = 'dead' WHERE run_id = $1 AND tenant_id = $2`, [id, W1, sec]);
    await held(2); const t0 = Date.now(); await rt.emit(T1, id, "completed", done("교대 뒤에 스스로 보인 답")); await quiet(); const early = slack.texts("C1", root).length;
    await until(() => slack.texts("C1", root).includes("교대 뒤에 스스로 보인 답"), 6000); await quiet(); const took = Date.now() - t0;
    chk("R13 꺼진 쪽이 쥔 자리가 풀리면 정비 없이 스스로 보인다", early === 0 && took > 1500 && took < 5000 && J(slack.texts("C1", root)) === J(["교대 뒤에 스스로 보인 답"]), [early, took, slack.texts("C1", root)]); }
  { const st = await import(`${D}/messenger/store.js`), { id } = await ask("막 풀린 자리"); await quiet(); const left = () => inT(() => st.runHeldFor(id)); const free = await left(); await owner(`UPDATE org_messenger_run SET lease_until = now() + interval '5 seconds', lease_by = 'dead' WHERE run_id = $1 AND tenant_id = $2`, [id, W1]); const held = await left();
    await owner(`UPDATE org_messenger_run SET lease_until = NULL, lease_by = NULL WHERE run_id = $1 AND tenant_id = $2`, [id, W1]); await rt.emit(T1, id, "completed", done("끝")); await until(async () => (await rowOf(id)).settled_at !== null); await quiet();
    chk("R13 못 잡은 사이에 풀린 자리는 곧바로 다시 잡아 본다 · 다 보인 실행은 깨우지 않는다", free === 0 && held > 4000 && held <= 5000 && (await left()) === null, [free, held, await left()]); }
  { const { root, id, n } = await ask("받는 자리도"); await quiet(); await owner(`UPDATE org_messenger_conversation SET lease_until = now() + interval '2 seconds', lease_by = 'dead' WHERE tenant_id = $1 AND conversation_key LIKE $2`, [W1, `%${root}%`]);
    const t0 = Date.now(); await reply("U0000001", "이것도 봐 줘", root); await sleep(300); const early = rt.of(T1).length; await until(() => rt.of(T1).length > n, 6000); const took = Date.now() - t0;
    chk("R13 꺼진 쪽이 쥔 대화의 새 말도 정비 없이 이어서 받는다", early === n && rt.of(T1).length === n + 1 && took > 1500 && took < 5000, [early, rt.of(T1).length, n, took]); await rt.emit(T1, id, "completed", done("끝")); await quiet(); }
  { const { root, id } = await ask("일찍 놓은 자리"); await quiet(); const hold = (sec) => owner(`UPDATE org_messenger_run SET lease_until = now() + make_interval(secs => $3), lease_by = 'old' WHERE run_id = $1 AND tenant_id = $2`, [id, W1, sec]);
    await hold(80); await rt.emit(T1, id, "completed", done("옛 쪽이 일찍 놓은 뒤의 답")); await quiet(); const early = slack.texts("C1", root).length; await owner(`UPDATE org_messenger_run SET lease_until = NULL, lease_by = NULL WHERE run_id = $1 AND tenant_id = $2`, [id, W1]);
    const t0 = Date.now(); await until(() => slack.texts("C1", root).length === 1, 9000); await quiet(); chk("R13 꺼지는 쪽이 일찍 놓으면 풀릴 때(80초)까지 기다리지 않는다", early === 0 && Date.now() - t0 < 8000 && J(slack.texts("C1", root)) === J(["옛 쪽이 일찍 놓은 뒤의 답"]), [early, Date.now() - t0, slack.texts("C1", root)]); }
  { const { root, id } = await ask("꺼지는 순간의 답"); await quiet(); let calling = false; slack.then("chat.postMessage", async () => { calling = true; await sleep(250); });
    try { await rt.emit(T1, id, "completed", done("꺼지면서 마친 답")); await until(() => calling); await inT(() => engine.stopMessenger(6_000)); const w = await rowOf(id);
      chk("R14 꺼질 때 하던 일을 마치고 자리를 놓는다", J(slack.texts("C1", root)) === J(["꺼지면서 마친 답"]) && w.lease_until === null && w.settled_at !== null, [slack.texts("C1", root), w.lease_until, w.settled_at]);
    } finally { engine.resumeMessengerForTest(); } }
  { const { root, id } = await ask("다 못 마치고 꺼짐"); await quiet(); let calling = false, answer; const answered = new Promise((r) => { answer = r; }); slack.then("chat.startStream", async () => { calling = true; await answered; });
    try { await rt.emit(T1, id, "text_delta", { offset: 0, text: "꺼지기 전에 보인 앞부분입니다. " }); await until(() => calling); await inT(() => engine.stopMessenger(150)); const mid = await rowOf(id); answer(); await quiet(); const w = await rowOf(id);
      await rt.emit(T1, id, "completed", done("꺼지기 전에 보인 앞부분입니다. 뒤는 다음 쪽이 보입니다.")); await quiet(); const off = slack.texts("C1", root).join("");
      chk("R14 부른 결과를 모르는 걸음의 자리는 그대로 두고, 결과를 적은 뒤에 놓는다 · 꺼진 쪽은 새로 그리지 않는다", mid.lease_until !== null && w.lease_until === null && new Date(w.next_at) <= new Date() && !off.includes("다음 쪽"), [mid.lease_until, w.lease_until, w.next_at, off]);
    } finally { answer(); engine.resumeMessengerForTest(); } await sweep(); await until(() => slack.texts("C1", root).join("").includes("다음 쪽"), 6000); await quiet();
    chk("R14 꺼지는 중에 온 사건까지 다음 프로세스의 첫 정비가 이어서 마친다 — 겹치지 않게", J(slack.texts("C1", root)) === J(["꺼지기 전에 보인 앞부분입니다. 뒤는 다음 쪽이 보입니다."]), slack.texts("C1", root)); }

  // ── R6 이어 쓴 뒤 적기 전에 죽음 ──
  { const { root, id } = await ask("이어 쓰다 죽음"), whole = "첫 문장을 보였습니다. 둘째 문장도 보였습니다. 셋째로 끝냅니다.";
    await rt.emit(T1, id, "text_delta", { offset: 0, text: "첫 문장을 보였습니다. " }); await until(() => slack.visible("C1", root).length === 1); await sleep(1300); await quiet();
    //  슬랙은 조각을 붙였는데 부른 프로세스가 죽었다 — 자리는 다른 쪽에 넘어갔고, 죽은 쪽은 아무것도 적지 못한다.
    let died = false; slack.then("chat.appendStream", async () => { died = true; await owner(`UPDATE org_messenger_run SET lease_by = 'dead', lease_until = now() - interval '1 second' WHERE run_id = $1`, [id]); });
    await rt.emit(T1, id, "text_delta", { offset: 13, text: "둘째 문장도 보였습니다. " }); await until(() => died, 6000); await quiet(); engine.stopMessengerTimersForTest();
    await sweep(); await sleep(1300); await rt.emit(T1, id, "completed", done(whole)); await until(() => slack.texts("C1", root).join("") === whole, 6000); await quiet();
    chk("R6 이어 쓴 뒤 적기 전에 죽어도 끝에 남는 답은 전문 하나", died && J(slack.texts("C1", root)) === J([whole]) && !slack.visible("C1", root)[0].streaming, [died, slack.texts("C1", root)]); }

  // ── R7 오래 멈춘 메신저 · R9 우리 쪽 고장 ──
  { const { root, id } = await ask("슬랙이 오래 멈춤"); await quiet(); await owner(`UPDATE org_messenger_run SET attempts = 40, next_at = now() WHERE run_id = $1`, [id]); slack.fault("chat.postMessage", "down", 1); await rt.emit(T1, id, "completed", done("몇 시간 뒤에라도 오는 답"));
    await until(async () => Number((await rowOf(id)).attempts) === 41, 5000); await quiet(); const w = await rowOf(id); chk("R7 마흔 번 넘게 안 됐어도 닫지 않고 뜸하게 다시 한다", w.settled_at === null && new Date(w.next_at) - Date.now() > 5 * 60_000 && slack.texts("C1", root).length === 0, [w.settled_at, w.next_at]);
    await due(id); await until(() => slack.texts("C1", root).length === 1); await quiet(); chk("R7 메신저가 돌아오면 답 하나", J(slack.texts("C1", root)) === J(["몇 시간 뒤에라도 오는 답"]), slack.texts("C1", root)); }
  { const { root, id } = await ask("토큰이 사라짐"); await quiet(); const secret = (v) => inT(async () => { if (v) await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "w1-liv", { secret: v, meta: {} }, "pgt"); else await deleteMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "w1-liv"); clearSlackInstallations(); });
    await secret(null); const e = await rt.emit(T1, id, "completed", done("토큰이 돌아온 뒤의 답"), { silent: true }); let refused = 0; await inT(() => port.deliver(rt.runs.get(`${W1}|${id}`).target, e)).catch(() => { refused++; });
    await owner(`UPDATE org_messenger_run SET next_at = now() WHERE run_id = $1`, [id]); const t = []; for (let i = 0; i < 3; i++) { await due(id); const w = await rowOf(id); t.push([Number(w.attempts), Math.round((new Date(w.next_at) - Date.now()) / 1000)]); }
    chk("R9 금고에 토큰이 없으면 던져서 다시 받고 · 다시 그리는 간격은 늘어난다", refused === 1 && t[2][0] === 3 && t[2][1] > t[0][1] && t[2][1] >= 6, [refused, t]);
    await secret(BOT); await inT(() => port.deliver(rt.runs.get(`${W1}|${id}`).target, e)); await until(() => slack.texts("C1", root).length === 1); await quiet(); chk("R9 토큰이 돌아오면 이어서 보인다", J(slack.texts("C1", root)) === J(["토큰이 돌아온 뒤의 답"]), slack.texts("C1", root)); }

  // ── R8 다리를 껐다 켬 ──
  { const { root, id } = await ask("도는 사이에 다리를 끔"); await quiet(); const power = (on) => inT(async () => { await bridges.setBridgeEnabled("liv", on, "t"); clearSlackInstallations(); });
    await power(false); await due(id); const e = await rt.emit(T1, id, "completed", done("다시 켠 뒤의 답"), { silent: true }); let thrown = null; await inT(() => port.deliver(rt.runs.get(`${W1}|${id}`).target, e)).catch((x) => { thrown = x; });
    const w = await rowOf(id); chk("R8 꺼져 있는 동안 — 실행을 닫지 않고, 온 사건은 던져서 다시 받는다", w.settled_at === null && !!thrown && slack.texts("C1", root).length === 0, [w.settled_at, String(thrown)]);
    await power(true); await inT(() => port.deliver(rt.runs.get(`${W1}|${id}`).target, e)); await until(() => slack.texts("C1", root).length === 1); await quiet(); chk("R8 다시 켜면 답이 온다", J(slack.texts("C1", root)) === J(["다시 켠 뒤의 답"]), slack.texts("C1", root)); }

  // ── R5b 조용한 실행이 많아도 ──
  { const { root, id } = await ask("뒤에서 놓친 사건"); await rt.emit(T1, id, "completed", done("스물다섯 개 뒤에서 찾아온 답"), { silent: true }); await quiet();
    await owner(`INSERT INTO org_messenger_run(tenant_id, run_id, installation_id, conversation_key, channel, thread, scope, stop_token, view, shown, stage, next_at, created_at, updated_at)
      SELECT $1, 'quiet' || n, 'liv', 'slack:thread:C1:9' || n || '.1', 'C1', '9' || n || '.1', 'channel', 'quiet-token-' || n, jsonb_set(view, '{runId}', to_jsonb('quiet' || n)), shown, 'waiting', now() + interval '1 day', now() - interval '3 hours', now() - interval '3 hours' FROM org_messenger_run, generate_series(1, 25) n WHERE run_id = $2 AND tenant_id = $1`, [W1, id]);
    await owner(`UPDATE org_messenger_run SET updated_at = now() - interval '3 minutes' WHERE run_id = $1`, [id]); const asked = []; const since = rt.eventsSince.bind(rt); rt.eventsSince = async (r, n) => { asked.push(r); return since(r, n); };
    await sweep(); await sweep(); await until(() => slack.texts("C1", root).length === 1, 4000); await quiet(); rt.eventsSince = since;
    chk("R5 오래 조용한 실행 스물다섯 개가 앞에 있어도 다음 정비에 차례가 온다 · 방금 물은 것은 또 묻지 않는다", J(slack.texts("C1", root)) === J(["스물다섯 개 뒤에서 찾아온 답"]) && new Set(asked).size === asked.length, [slack.texts("C1", root), asked.length, new Set(asked).size]);
    await owner(`DELETE FROM org_messenger_run WHERE run_id LIKE 'quiet%'`); }

  // ── R10 물음 · 본인에게만 보낸 답 ──
  { const { root, id } = await ask("물음을 올리다 죽음"); await rt.emit(T1, id, "choice_required", choice()); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    //  올린 뒤 적기 전에 죽은 모습 — 슬랙에는 있는데 표에는 «올리려 했다» 까지만 있다.
    await owner(`UPDATE org_messenger_prompt SET posts = '[]'::jsonb, state = 'new', drawn = false WHERE run_id = $1`, [id]); await owner(`UPDATE org_messenger_run SET rev = rev + 1 WHERE run_id = $1`, [id]); await due(id);
    const qs = slack.visible("C1", root).filter((m) => slack.buttons(m).length === 2); chk("R10 다시 뜬 쪽이 올려 둔 물음을 찾아 잇는다(둘이 아니다)", qs.length === 1, slack.texts("C1", root));
    const n = rt.of(T1).length; await press("U0000001", qs[0], slack.buttons(qs[0])[0]); await waitReq(n + 1); chk("R10 찾아 이은 물음의 단추가 듣는다", rt.of(T1).length === n + 1 && rt.of(T1).at(-1).kind === "choice"); await rt.emit(T1, id, "completed", done("골라 준 대로 했습니다.")); await quiet(); }
  { const { root, id } = await ask("본인에게만 보낼 답"), dms = () => slack.texts("D0000001").filter((x) => x.includes("연봉 표입니다")).length; await quiet(); slack.fault("chat.postMessage", "lost", 1); await rt.emit(T1, id, "completed", done("연봉 표입니다.", MINE));
    await until(() => slack.texts("C1", root).some((x) => x.includes("본인에게 따로")), 12_000); await quiet(); chk("R10 본인에게만 보낸 답 — 올렸는지 못 들었어도 1:1 자리에서 찾아보고 하나", dms() === 1 && !slack.texts("C1", root).join("").includes("연봉"), [dms(), slack.texts("C1", root)]); }

  // ── R12 막혔다 풀린 뒤 ──
  { const { root, id } = await ask("막혔다 풀린 뒤"); slack.fault("chat.startStream", "lost", 1); await rt.emit(T1, id, "text_delta", { offset: 0, text: "첫 결과를 적고 있습니다. " }); await until(() => slack.visible("C1", root).length === 1); await until(async () => Number((await rowOf(id)).attempts) === 0 && (await rowOf(id)).lease_by === null && (await rowOf(id)).shown.parts?.length === 1, 8000); await quiet();
    const w = await rowOf(id), t = Date.now(); await rt.emit(T1, id, "completed", done("첫 결과를 적고 있습니다. 끝났습니다.")); await until(() => slack.texts("C1", root).join("").endsWith("끝났습니다."), 5000); const ms = Date.now() - t; await quiet();
    chk("R12 한 번 막혔다 풀린 실행도 다음 사건을 곧바로 보인다(쉬는 때까지 미루지 않는다)", new Date(w.next_at) - t > 60_000 && ms < 3000 && J(slack.texts("C1", root)) === J(["첫 결과를 적고 있습니다. 끝났습니다."]), [ms, w.attempts, w.next_at, slack.texts("C1", root)]); }

  // ── R11 지울 수 없는 자리 ──
  { const { root, id } = await ask("좁은 답"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "이번 달 연봉 표를 정리했습니다. " }); await until(() => slack.texts("C1", root).join("").includes("연봉")); await quiet();
    slack.fault("chat.delete", "error:cant_delete_message", 1); await rt.emit(T1, id, "completed", done("이번 달 연봉 표를 정리했습니다. 합계는 비밀입니다.", MINE)); await until(() => slack.texts("C1", root).some((x) => x.includes("본인에게 따로")), 8000); await quiet();
    chk("R11 먼저 보인 앞부분을 지울 수 없으면 내용을 비운다", !slack.texts("C1", root).join("").includes("연봉") && slack.texts("D0000001").some((x) => x.includes("합계는 비밀입니다")), slack.texts("C1", root)); }
});
