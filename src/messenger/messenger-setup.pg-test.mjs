// 메신저 대화 — 붙이기: 슬랙 앱 설치 · 첫 인사 · 본인 확인 · 다른 앱의 보내기 · 다리 설정(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-setup.pg-test.mjs
//  이게 틀리면: 남의 설치 응답으로 다리가 서고 · 토큰이 응답 · 표에 남고 · 실행할 계정이 없는데 «시켜 보세요» 라고 인사하고 · 남의 메신저 계정이 내 권한으로 이어지고 ·
//   앱의 보내기가 같은 글을 두 번 보내거나 아무 채널에나 쓴다.
//  표
//   I1 설치 — state 는 이 워크스페이스에서 시작한 설치용만 · 봇 토큰은 금고에만 · 다리가 서고 대화가 켜진다 · 받지 못한 권한을 알린다   I2 첫 인사 한 번 · 실행할 수 없으면 그렇다고(누구의 계정인지 없이)
//   I3 다시 설치하면 같은 다리 · 설정은 지킨다 · 다시 인사하지 않는다   I4 다른 용도의 같은 이름 다리 · 다른 팀의 토큰 · 준비되지 않은 배포는 거절
//   L1 이메일이 같은 본인만 잇는다 · 확인 전에는 matched, 뒤에는 proven   L2 남이 연 링크 · 다시 쓴 링크 · 지난 링크는 잇지 않는다   L3 앱 · 에이전트의 토큰으로는 못 한다
//   C 이메일이 다른 사람(#6709) — 링크를 열어 받은 번호를 그 슬랙 계정이 보내야 이어진다 · 넘겨받은 링크 · 남이 보낸 번호 · 다섯 번 틀린 번호 · 지난 번호로는 이어지지 않는다
//   S 설치한 사람(#6709) — 이메일이 다르면 연결부터 권한다 · 설치를 시작한 구성원에게 저절로 잇지 않는다(대신 허용한 슬랙 관리자)
//   U5 계정 서버가 구성원을 지목해 설치를 마친다(#6783) — 활성 관리자만 · 같은 응답이 두 번 와도 같은 다리 · 토큰은 답에 없다
//   W 팀 온보딩이 끝나기 전(#6783) — AI 계정이 하나도 없으면 누가 연결해야 하는지 말한다 · 끝난 곳 · 대상이 아닌 곳 · 이미 연결한 곳의 답은 그대로
//   M1 보내기 — 구성원은 1:1 로 · 누가 · 어느 앱이 보냈는지 적힌다   M2 같은 부름은 한 번   M3 주소록에 없는 채널 · 모르는 사람은 거절   M4 답을 못 들으면 다시 보내지 않는다   M5 속도 제한은 기다렸다 보낸다
//   B1 대화 방식은 실행 코어가 있을 때만 켠다 · 관리자가 적은 다른 칸은 그대로   B2 슬랙 HTTP 다리를 관리 도구로 만든다(서명 비밀이 있어야 · 팀 번호는 슬랙에 묻는다)
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mu", async ({ chk, slack, rt, engine, bridges, owner, T1, T2, W1, BOT, SIGN, connectRuntime, withTenant, dm, last, waitReq, quiet, conv, ON, mention, URL0, signRelay }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
  const { signState } = await import(`${D}/org/credentials/oauth-broker.js`);
  const { messengerFunctions } = await import(`${D}/messenger/index.js`);
  const { registry } = await import(`${D}/capabilities/index.js`);
  const { GATEWAY_OWNER, getMemberSecret, setMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
  const inT = (fn) => withTenant(T1, fn), cap = (n, i, u) => inT(async () => registry.get(n).handler(i, u, {}));
  const err = async (p) => { try { await p; return null; } catch (e) { return e; } };
  const admin = { userId: "u1", email: "", scopes: ["memory", "admin"], projects: ["*"] }, u5 = { userId: "u5", email: "five@corp.example", scopes: ["memory"], projects: ["*"] };
  process.env.PUBLIC_URL = "https://w1.example"; process.env.SLACK_AGENT_RELAY_URL = "https://cp.example/oauth/slack-agent/start";

  // ── B 다리 설정 ──
  { const no = await err(cap("org_bridge_set", { id: "liv", conversation: { enabled: true } }, admin)); chk("B1 실행 코어가 없으면 대화 방식을 켤 수 없다", no?.status === 409, no?.message);
    connectRuntime(rt); const before = await inT(() => bridges.getBridge("liv"));
    const r = await cap("org_bridge_set", { id: "liv", conversation: { colleagues: true } }, admin); const after = await inT(() => bridges.getBridge("liv"));
    chk("B1 한 칸만 고친다 — 나머지는 그대로 · 위험은 알린다", after.conversation.enabled && after.conversation.colleagues && after.conversation.thread_replies === "requester" && J(after.events) === J(before.events) && r.warnings.some((w) => w.includes("가입하지 않은")), r.warnings);
    const off = await cap("org_bridge_set", { id: "liv", conversation: null }, admin); chk("B1 null 이면 끈다", off.bridge.conversation.enabled === false && !J(off).includes("xoxb-") && !J(off).includes(SIGN)); await conv({});
    await inT(() => setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "made", { secret: BOT, meta: {} }, "pgt"));
    const want = { id: "made", transport: "slack_http", agent_only: true, bot_token_ref: "slack_bridge_bot:made", signing_secret_ref: "slack_signing:made" };
    const e1 = await err(cap("org_bridge_set", { ...want, signing_secret_ref: undefined }, admin)), e2 = await err(cap("org_bridge_set", want, admin));
    await inT(() => setMemberSecret(GATEWAY_OWNER, "slack_signing", "made", { secret: "s", meta: {} }, "pgt")); const made = await cap("org_bridge_set", want, admin), row = await inT(() => bridges.getBridge("made"));
    chk("B2 슬랙 HTTP 다리 — 서명 비밀이 있어야 만든다 · 팀과 봇 번호는 슬랙에 물어 채운다 · 슬랙에 적을 주소를 준다", e1?.status === 400 && e2?.status === 400 && row.slack_app.team_id === "T1" && row.slack_app.bot_user_id === "UBOT" && made.bridge.request_url === "https://w1.example/hooks/bridge/made", [e1?.message, e2?.message, row.slack_app, made.bridge.request_url]);
    const s = await err(cap("org_bridge_set", { id: "made", app_token_ref: "slack_bridge_app:made" }, admin)); chk("B2 소켓 모드의 칸은 받지 않는다", s?.status === 400);
    await cap("org_bridge_remove", { id: "made" }, admin); }

  // ── I 설치 ──
  const NEW = ["xoxb", "9", "installed"].join("-"); slack.bots[NEW] = { user_id: "UNEW", bot_id: "BNEW", team_id: "T77AB" };
  const access = (o = {}) => ({ ok: true, access_token: NEW, bot_user_id: "UNEW", app_id: "A77AB", scope: "assistant:write,chat:write", team: { id: "T77AB", name: "새 팀" }, authed_user: { id: "U0000001" }, ...o });
  const state = (o = {}) => inT(async () => signState({ m: "u1", s: "slack-agent", k: W1, n: "x", ...o }));
  { const opts = { with_data: true };
    const off = await err(cap("org_messenger_install", opts, admin));
    chk("U4 통합 설정이 없으면 자료 동의를 시작하지 않는다", off?.status === 409);
    const { upsertMcpServer } = await import(`${D}/org/store/mcp-servers.js`);
    const { SLACK_USER_SCOPES, SLACK_BOT_SCOPES } = await import(`${D}/org/credentials/slack-oauth.js`);
    const { SLACK_AGENT_BOT_SCOPES } = await import(`${D}/org/credentials/slack-agent-app.js`);
    const { memberOwner } = await import(`${D}/org/credentials/member-secret-store.js`);
    await inT(() => upsertMcpServer({ name: "slack", transport: "http", mode: "proxy", url: "https://mcp.slack.com/mcp", auth_mode: "oauth", auth_kind: "slack_oauth" }, "u1"));
    process.env.SLACK_UNIFIED_APP = "1";
    const url = new URL((await cap("org_messenger_install", opts, admin)).authorization_url);
    const combined = { state: url.searchParams.get("state"), access: access({ scope: [...SLACK_AGENT_BOT_SCOPES, ...SLACK_BOT_SCOPES].join(","),
      authed_user: { id: "U0000001", scope: SLACK_USER_SCOPES.join(","), access_token: "test-user", token_type: "user" } }) };
    const finish = i => cap("org_messenger_install_complete", i, admin);
    chk("U4 서명한 설치 목적은 양방향으로 바꿀 수 없다", url.searchParams.get("with_data") === "1"
      && (await err(finish(combined)))?.status === 400 && (await err(finish({ ...combined, ...opts, state: await state() })))?.status === 400);
    const missing = await err(finish({ ...combined, ...opts, access: access() }));
    chk("U4 개인 동의가 없으면 다리도 세우지 않는다", missing?.status === 400 && !await inT(() => bridges.getBridge("liv-t77ab")));
    const r = await finish({ ...combined, ...opts });
    const has = (who, kind, key) => inT(async () => !!(await getMemberSecret(who, kind, key))?.secret);
    chk("U4 자료와 대화는 같은 팀에 연결하고 채널 선택 전 인사를 보내지 않는다", !r.greeted && r.team_id === "T77AB"
      && await has(memberOwner("u1"), "slack_oauth", "") && await has(GATEWAY_OWNER, "slack_bot", "T77AB")
      && await has(GATEWAY_OWNER, "slack_bridge_bot", "liv-t77ab") && (await inT(() => bridges.getBridge("liv-t77ab")))?.conversation.enabled);
    await cap("org_bridge_remove", { id: "liv-t77ab" }, admin);
    //  U5 — 가입하며 슬랙에 앱을 추가한 사람: 앱을 열기 전이라 서명한 state 가 없다. 계정 서버가 누구의 설치인지 구성원 id 로 말한다.
    const forWho = (member, o = {}) => cap("org_messenger_install_for", { member, access: combined.access, with_data: true, ...o }, { ...admin, userId: "cp-ops" });
    const none = () => inT(() => bridges.getBridge("liv-t77ab")).then((b) => b === null);
    const plain = await err(forWho("u1")), ghost = await err(forWho("nobody"));
    await owner(`UPDATE org_member SET scopes = '["memory","admin"]'::jsonb WHERE id = 'u1' AND tenant_id = $1`, [W1]);
    await owner(`UPDATE org_member SET state = 'inactive' WHERE id = 'u1' AND tenant_id = $1`, [W1]); const gone = await err(forWho("u1")); await owner(`UPDATE org_member SET state = 'active' WHERE id = 'u1' AND tenant_id = $1`, [W1]);
    await owner(`UPDATE org_member SET kind = 'agent' WHERE id = 'u1' AND tenant_id = $1`, [W1]); const robot = await err(forWho("u1")); await owner(`UPDATE org_member SET kind = 'human' WHERE id = 'u1' AND tenant_id = $1`, [W1]);
    chk("U5 없는 사람 · 관리자가 아닌 사람 · 멈춘 사람 · 사람이 아닌 구성원의 설치는 마치지 않는다", ghost?.status === 404 && plain?.status === 403 && gone?.status === 400 && robot?.status === 400 && await none(), [ghost?.message, plain?.message, gone?.message, robot?.message]);
    connectRuntime(null); const early = await err(forWho("u1")); connectRuntime(rt);
    delete process.env.SLACK_UNIFIED_APP; const offU = await err(forWho("u1")); process.env.SLACK_UNIFIED_APP = "1";
    chk("U5 실행 코어가 아직 없으면 다시 해 볼 수 있는 실패다 · 통합 앱이 꺼진 배포는 받지 않는다", early?.status === 503 && offU?.status === 409 && await none(), [early?.message, offU?.message]);
    const bent = await err(forWho("u1", { access: access() })), noAccess = await err(forWho("u1", { access: null }));
    chk("U5 개인 동의가 없는 응답 · 빈 응답은 받지 않는다", bent?.status === 400 && noAccess?.status === 400 && await none(), [bent?.message, noAccess?.message]);
    const hello = slack.visible("D0000001").length, f1 = await forWho("u1"), b1 = await inT(() => bridges.getBridge("liv-t77ab")), f2 = await forWho("u1"), b2 = await inT(() => bridges.getBridge("liv-t77ab"));
    chk("U5 서명한 state 로 마친 것과 같은 답 · 같은 연결이 된다", J(Object.keys(f1)) === J(Object.keys(r)) && f1.bridge_id === "liv-t77ab" && f1.app_id === "A77AB" && f1.team_id === "T77AB" && f1.created && b1.enabled && b1.conversation.enabled && b1.slack_app.mode === "relay"
      && await has(memberOwner("u1"), "slack_oauth", "") && await has(GATEWAY_OWNER, "slack_bridge_bot", "liv-t77ab"), f1);
    chk("U5 토큰은 답에 없고 첫 인사는 보내지 않는다(온보딩을 마칠 때 보낸다)", !J([f1, f2]).includes(NEW) && !J([f1, f2]).includes("test-user") && !f1.greeted && slack.visible("D0000001").length === hello);
    chk("U5 같은 응답이 두 번 와도 다리는 하나고 설정은 그대로다", !f2.created && f2.bridge_id === f1.bridge_id && J(b2.conversation) === J(b1.conversation) && J(b2.slack_app) === J(b1.slack_app), f2);
    // 공유 계정 없이 설치자 본인의 계정만 있는 팀. 첫 DM도 그 사람이 보낸 메시지와 같은 자격으로 확인한다.
    const { greetSlackInstaller } = await import(`${D}/messenger/slack/install.js`);
    const ready = rt.availability;
    rt.availability = async ({ requester: r }) => r?.trigger === "message" && r.actor.assurance === "proven" && r.actor.memberId === "u1" && r.actor.externalId === "U0000001"
      ? ready() : { available: false, code: "no_account" };
    await inT(() => greetSlackInstaller("liv-t77ab"));
    const greeting = slack.visible("D0000001").at(-1)?.text ?? "";
    chk("U5 개인 계정으로 답할 수 있으면 설치자에게 계정 없음 안내를 보내지 않는다", greeting.includes("할 일을 적어 주세요") && !greeting.includes("계정이 없어"), greeting);
    rt.availability = ready;
    const by = (await inT(async () => (await import(`${D}/org/credentials/member-secret-store.js`)).getMemberSecretPublic(GATEWAY_OWNER, "slack_bridge_bot", "liv-t77ab"))); chk("U5 설치한 사람은 지목한 구성원이다(계정 서버의 자격이 아니다)", by.updated_by === "u1" && by.meta.installer === "U0000001", by);
    const su = await inT(async () => { const { signupInstall } = await import(`${D}/org/team-onboarding/slack.js`); return [await signupInstall("liv-t77ab", "u1"), await signupInstall("liv-t77ab", "u2"), await signupInstall("liv-none", "u1")]; });
    chk("U5 가입하며 추가한 설치임을 온보딩이 안다 — 그 사람의 것일 때만", J(su) === J([true, false, false]), su);
    await owner(`UPDATE org_member SET scopes = '["memory"]'::jsonb WHERE id = 'u1' AND tenant_id = $1`, [W1]);
    await cap("org_bridge_remove", { id: "liv-t77ab" }, admin);
    delete process.env.SLACK_UNIFIED_APP;
  }
  { const start = await cap("org_messenger_install", {}, admin), u = new URL(start.authorization_url);
    chk("I1 설치 주소 — 계정 서버의 시작점 · 서명한 state · 이 워크스페이스의 주소", u.origin === "https://cp.example" && u.searchParams.get("state").includes(".") && u.searchParams.get("gw") !== null, start);
    const bad = [await err(cap("org_messenger_install_complete", { state: "x.y", access: access() }, admin)), await err(cap("org_messenger_install_complete", { state: await state({ s: "slack" }), access: access() }, admin)), await err(cap("org_messenger_install_complete", { state: await state(), access: access({ ok: false, error: "invalid_code" }) }, admin)), await err(cap("org_messenger_install_complete", { state: await state(), access: access({ team: { id: "T88XX" } }) }, admin))];
    chk("I1 · I4 위조한 state · 다른 연결의 state · 슬랙의 거절 · 다른 팀의 토큰은 받지 않는다", bad.every(Boolean) && (await inT(() => bridges.getBridge("liv-t77ab"))) === null, bad.map((e) => e?.message));
    const w2start = new URL((await withTenant(T2, () => registry.get("org_messenger_install").handler({}, { ...admin, userId: "w2u1" }, {}))).authorization_url).searchParams.get("state");
    const cross = await err(cap("org_messenger_install_complete", { state: w2start, access: access() }, admin)); chk("I1 다른 워크스페이스에서 시작한 설치로는 이 워크스페이스에 다리가 서지 않는다", cross?.status === 400 && cross.message.includes("다른 워크스페이스") && (await inT(() => bridges.getBridge("liv-t77ab"))) === null, cross?.message);
    rt.availability = async () => ({ available: false, code: "no_account", message: "유하나(hana@corp.example)의 키가 없습니다", fix: null, until: null });
    const r = await cap("org_messenger_install_complete", { state: await state(), access: access() }, admin), b = await inT(() => bridges.getBridge("liv-t77ab"));
    chk("I1 다리가 서고 대화가 켜진다 — 중계로 받고 · 에이전트만", r.bridge_id === "liv-t77ab" && b.enabled && b.conversation.enabled && b.slack_app.mode === "relay" && b.slack_app.team_id === "T77AB" && b.agent_only && r.created, r);
    chk("I1 봇 토큰은 금고에만 · 응답과 다리 행에는 없다", (await inT(() => getMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "liv-t77ab")))?.secret === NEW && !J([r, b]).includes(NEW));
    chk("I1 받지 못한 권한을 알린다", r.missing_scopes.includes("app_mentions:read") && !r.missing_scopes.includes("chat:write"), r.missing_scopes);
    const hi = slack.visible("D0000001").at(-1)?.text ?? ""; chk("I2 실행할 계정이 없으면 첫 인사에서 그렇다고 말한다 — 누구의 계정인지는 없다", r.greeted && hi.includes("아직 일을 시작할 수 없어요") && !/유하나|hana|키/.test(hi), hi);
    await inT(() => bridges.upsertBridge({ ...b, note: "우리 메모", conversation: { ...b.conversation, thread_replies: "mention" } }, "u1")); const n = slack.visible("D0000001").length;
    const again = await cap("org_messenger_install_complete", { state: await state(), access: access() }, admin), b2 = await inT(() => bridges.getBridge("liv-t77ab"));
    chk("I3 다시 설치하면 같은 다리 · 고친 설정은 지키고 · 다시 인사하지 않는다", !again.created && b2.note === "우리 메모" && b2.conversation.thread_replies === "mention" && slack.visible("D0000001").length === n, again);
    rt.availability = async () => ({ available: true, code: "ready", message: "", fix: null, until: null }); await inT(() => bridges.setBridgeEnabled("liv-t77ab", false, "t"));
    await cap("org_messenger_install_complete", { state: await state(), access: access() }, admin); const hello = slack.visible("D0000001").at(-1).text; chk("I2 지웠다 다시 설치하면 켜지고 인사한다", hello.includes("할 일을 적어 주세요") && (await inT(() => bridges.getBridge("liv-t77ab"))).enabled, hello);
    connectRuntime(null); const e = await err(cap("org_messenger_install", {}, admin)); chk("I4 실행 코어가 없으면 설치를 시작하지 않는다", e?.status === 409); connectRuntime(rt);
    delete process.env.SLACK_AGENT_RELAY_URL; const e2 = await err(cap("org_messenger_install", {}, admin)); chk("I4 라이블리의 슬랙 앱이 없는 배포는 다른 길을 알려 준다", e2?.status === 409 && e2.message.includes("org_bridges"));
    await inT(() => bridges.upsertBridge({ ...b, id: "liv-t77ab", slack_app: { ...b.slack_app, mode: "direct" } }, "u1")); const e3 = await err(cap("org_messenger_install_complete", { state: await state(), access: access() }, admin)); chk("I4 같은 이름의 다른 다리를 덮지 않는다", e3?.status === 409, e3?.message);
    await cap("org_bridge_remove", { id: "liv-t77ab" }, admin); }

  // ── W 팀 온보딩이 끝나기 전 ──
  { const { setTeamOnboardingFlagForTest } = await import(`${D}/org/team-onboarding/flag.js`), { patchTeamOnboarding } = await import(`${D}/org/team-onboarding/state.js`);
    const LINE1 = "아직 일을 시작할 수 없어요.", NAMED = `${LINE1}\n유하나 님이 Lively 앱에서 AI 계정을 연결하면 바로 답할게요.`, NAMELESS = `${LINE1}\nLively 앱에서 AI 계정을 연결하면 바로 답할게요.`;
    const asked = []; let who = "no_account";
    rt.availability = async (q) => { asked.push(q); return who === "ready" ? { available: true, code: "ready", message: "", fix: null, until: null } : { available: false, code: who, message: "유하나(hana@corp.example)의 구독이 없습니다", fix: null, until: null }; };
    const by = (id, installer = "U0000001") => inT(() => setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "w1-liv", { meta: { installer } }, id));
    let flag = true; setTeamOnboardingFlagForTest(async () => flag); await by("u1");
    const fail = async (code, say = () => dm("U0000001", "이번 주 할 일 알려 줘")) => { const n = rt.of(T1).length; await say(); await waitReq(n + 1); const id = `r${rt.n[W1]}`, at = rt.runs.get(`${W1}|${id}`).req.kind; await rt.emit(T1, id, "failed", { code, message: "유하나(hana@corp.example)의 구독이 없습니다", retryable: false }); await quiet(); return at; };
    const lastDm = () => slack.visible("D0000001").at(-1)?.text ?? "";
    await fail("no_account"); chk("W1 1:1 로 부르면 누가 AI 계정을 연결해야 하는지 말한다", lastDm() === NAMED, lastDm());
    chk("W1 설치한 구성원의 계정으로 잰다", asked.at(-1)?.requester?.actor?.memberId === "u1" && asked.at(-1)?.requester?.actor?.assurance === "proven", asked.at(-1));
    await fail("policy_denied"); chk("W1 에이전트가 아직 준비되지 않은 곳에서도 같은 답이다", lastDm() === NAMED, lastDm());
    { const ts = slack.newTs(); await fail("login_required", () => mention("U0000002", "회의록 정리해 줘", { ts })); const t = slack.texts("C1", ts); chk("W1 채널에서 불러도 그 글 아래에 한 번 답한다", J(t) === J([NAMED]), t); }
    { const n = rt.of(T1).length; await dm("U0000003", "안녕"); await until(() => slack.texts("D0000003").length); await quiet(); const t = slack.texts("D0000003"); chk("W2 아직 가입하지 않은 같은 팀 사람에게도 같은 답이다 — 계정을 연결하라고 하지 않는다", J(t) === J([NAMED]) && rt.of(T1).length === n, t); }
    { const before = slack.texts("D0000004").length; await dm("U0000004", "안녕"); await quiet(); const t = slack.texts("D0000004").slice(before).join(" "); chk("W2 손님에게는 설치한 사람의 이름을 알리지 않는다", !t.includes("유하나"), t); }
    await by("u5", ""); await owner(`UPDATE org_member SET display_name = 'five@corp.example' WHERE id = 'u5' AND tenant_id = $1`, [W1]);
    await fail("no_account"); chk("W3 이름을 모르면 이름 없는 문장이다 — 이메일을 싣지 않는다", lastDm() === NAMELESS, lastDm());
    await by("u5", "U0000002"); await fail("no_account"); chk("W3 구성원 이름이 이메일이면 슬랙의 이름을 쓴다", lastDm() === NAMED.replace("유하나", "유두리"), lastDm());
    await owner(`UPDATE org_member SET display_name = '이메일만' WHERE id = 'u5' AND tenant_id = $1`, [W1]); await by("u1");
    const OLD = (t) => t.includes("쓸 수 있는 AI 계정이 없어") && !t.includes("유하나");
    who = "ready"; await fail("no_account"); chk("W4 설치한 사람이 이미 AI 계정을 연결했으면 종전 답이다", OLD(lastDm()), lastDm()); who = "no_account";
    await fail("job_failed"); chk("W4 계정과 무관한 실패는 종전 답이다", lastDm().startsWith("작업을 마치지 못했어요."), lastDm());
    flag = false; await fail("no_account"); chk("W4 팀 온보딩 대상이 아닌 워크스페이스는 종전 답이다", OLD(lastDm()), lastDm()); flag = true;
    await inT(() => patchTeamOnboarding({ done_at: new Date().toISOString(), done_by: "u1" })); await fail("no_account"); chk("W4 온보딩을 마친 워크스페이스는 종전 답이다", OLD(lastDm()), lastDm());
    await inT(() => patchTeamOnboarding({ done_at: null, done_by: null })); setTeamOnboardingFlagForTest(null); await by("pgt", "");
    rt.availability = async () => ({ available: true, code: "ready", message: "", fix: null, until: null }); }

  // ── L 본인 확인 ──
  { const n = rt.of(T1).length; await dm("U0000005", "내 일정 정리해 줘"); await waitReq(n + 1); await until(() => slack.texts("D0000005").some((x) => x.includes("messenger-link"))); await quiet();
    const text = slack.texts("D0000005").find((x) => x.includes("messenger-link")) ?? "", token = /messenger-link\/([\w-]+)/.exec(text)?.[1] ?? "";
    chk("L1 이메일만 맞은 사람의 첫 1:1 대화 — 일은 시작하고 본인 확인을 권한다", last().actorRef.assurance === "matched" && token.length > 20, text);
    chk("L1 링크의 글은 표에 해시로만 있다", !J(await owner(`SELECT * FROM org_messenger_link`)).includes(token));
    const other = await cap("me_messenger_link", { token, confirm: true }, { ...u5, userId: "u2", email: "" }); chk("L2 다른 사람이 열면 잇지 않는다(남의 메신저가 내 권한으로 이어지지 않는다)", other.status === "email_mismatch" && (await owner(`SELECT 1 FROM person_identity WHERE external_id = 'U0000005'`)).length === 0, other);
    await owner(`UPDATE org_member SET email = 'two@corp.example' WHERE id = 'u2' AND tenant_id = $1`, [W1]); const mail = await cap("me_messenger_link", { token, confirm: true }, { ...u5, userId: "u2", email: "five@corp.example" });
    chk("L2 이메일이 있는 다른 구성원이 열어도 · 토큰에 적힌 이메일이 같다고 해도 잇지 않는다(구성원 표의 이메일을 본다)", mail.status === "email_mismatch" && (await owner(`SELECT 1 FROM person_identity WHERE external_id = 'U0000005'`)).length === 0, mail); await owner(`UPDATE org_member SET email = '' WHERE id = 'u2' AND tenant_id = $1`, [W1]);
    const app = await err(cap("me_messenger_link", { token, confirm: true }, { ...u5, appId: "x" })), agent = await err(cap("me_messenger_link", { token, confirm: true }, { ...u5, toolCeiling: [] })); chk("L3 앱 · 에이전트의 토큰으로는 이을 수 없다", app?.status === 403 && agent?.status === 403);
    const look = await cap("me_messenger_link", { token }, u5), yes = await cap("me_messenger_link", { token, confirm: true }, u5), twice = await cap("me_messenger_link", { token, confirm: true }, u5);
    const late = await cap("me_messenger_link", { token, confirm: true }, { ...u5, userId: "u2", email: "" });
    chk("L1 · L2 본인이면 먼저 보이고 누르면 이어진다 · 링크는 한 번 — 다시 열면 본인에게는 이어졌다고만, 남에게는 끝난 링크", look.status === "ready" && look.needs_code === false && yes.status === "linked" && twice.status === "linked" && late.status === "expired"
      && (await owner(`SELECT identities FROM org_member WHERE id = 'u5' AND tenant_id = $1`, [W1]))[0].identities.filter((x) => x.external_id === "U0000005").length === 1, [look.status, yes.status, twice.status, late.status]);
    await dm("U0000005", "이제 내 권한으로"); await waitReq(n + 2); chk("L1 이은 뒤에는 proven", last().actorRef.assurance === "proven" && last().actorRef.memberId === "u5", last().actorRef);
    await dm("U0000005", "또"); await waitReq(n + 3); await quiet(); chk("L1 한 번 권하고 거듭 권하지 않는다", slack.texts("D0000005").filter((x) => x.includes("messenger-link")).length === 1); }

  // ── C 이메일이 다른 사람(#6709) — U0000003(three@nowhere.example)이 라이블리의 u3(이메일이 다르다)으로 잇는다 ──
  { const D3 = "D0000003", ids = () => owner(`SELECT person_id FROM person_identity WHERE external_id = 'U0000003' AND state = 'confirmed'`), linkIn = () => /messenger-link\/([\w-]+)/.exec(slack.texts(D3).filter((x) => x.includes("messenger-link")).at(-1) ?? "")?.[1] ?? "";
    const { upsertMember } = await import(`${D}/org/store/members.js`);
    await inT(() => upsertMember({ id: "u3", kind: "human", display_name: "유세 *찬*", email: "sechan@corp.example" }, "pgt")); await inT(() => upsertMember({ id: "u6", kind: "human", display_name: "남", email: "six@corp.example" }, "pgt"));
    const u3 = { userId: "u3", email: "", scopes: ["memory"], projects: ["*"] }, u6 = { ...u3, userId: "u6" }, open = (token, u, confirm = false) => cap("me_messenger_link", { token, confirm }, u);
    const said = async (text, want) => { const k = slack.texts(D3).length; await dm("U0000003", text); await until(() => slack.texts(D3).slice(k).some((x) => x.includes(want)), 5000); return slack.texts(D3).slice(k).join("\n"); };
    await conv({}); const n = rt.of(T1).length;
    const first = await said("내 일정 정리해 줘", "messenger-link"), t1 = linkIn();
    chk("C1 연결되지 않은 같은 팀 사람 — 시작하지 않고 바로 누를 링크를 본인에게 준다 · 가져오기 화면으로 보내지 않는다", rt.of(T1).length === n && t1.length > 20 && first.includes("[계정 연결하기](https://w1.example/ui/#/messenger-link/") && !first.includes("가져오기"), first);
    const look = await open(t1, u3);
    chk("C2 열면 두 계정을 보이고 번호가 더 필요하다고 말한다 — 슬랙 이메일은 가린다", look.status === "ready" && look.needs_code === true && look.messenger_name === "유세찬" && look.messenger_email === "th•••@nowhere.example" && look.member_name === "유세 *찬*" && look.member_email === "sechan@corp.example" && !look.code, look);
    const got = await open(t1, u3, true), wait = await open(t1, u3);
    chk("C3 눌러도 곧바로 이어지지 않는다 — 번호는 만든 때 한 번만 보이고 표에는 해시만", got.status === "code" && /^\d{6}$/.test(got.code) && wait.status === "code" && wait.code === undefined && (await ids()).length === 0 && !J(await owner(`SELECT * FROM org_messenger_link`)).includes(got.code), [got, wait]);
    chk("C3 1:1 대화를 여는 주소", got.chat_url === null || got.chat_url.startsWith("https://slack.com/app_redirect?"), got.chat_url);
    const bad = got.code === "000000" ? "000001" : "000000", wrong = await said(bad, "번호가 맞지 않아요");
    chk("C4 틀린 번호는 잇지 않고 그렇다고 말한다 · 에이전트에게 넘기지 않는다", wrong.includes("번호가 맞지 않아요") && (await ids()).length === 0 && rt.of(T1).length === n, wrong);
    { const k = rt.of(T1).length; await dm("U0000001", got.code); await waitReq(k + 1); await quiet(); chk("C5 다른 슬랙 계정이 그 번호를 보내면 아무것도 잇지 않는다(번호를 본 남) — 그 사람에게는 보통 글이다", (await ids()).length === 0 && last().payload.text === got.code, last()?.payload); }
    await said("안녕", "messenger-link"); const mid = await open(t1, u3); chk("C6 번호를 보내기 전에 다른 말을 해도 받아 둔 번호는 살아 있다", mid.status === "code", mid);
    await owner(`ALTER TABLE person_identity ADD CONSTRAINT pgt_block CHECK (external_id <> 'U0000003') NOT VALID`); setTimeout(() => void owner(`ALTER TABLE person_identity DROP CONSTRAINT pgt_block`), 1500);   // 번호가 맞았는데 신원을 적지 못하는 동안
    const ready = rt.availability;
    rt.availability = async ({ requester: r }) => r?.actor.memberId === "u3" && r.actor.assurance === "proven" ? ready() : { available: false, code: "no_account" };
    const done = await said(`${got.code.slice(0, 3)} ${got.code.slice(3)}`, "연결했어요");
    rt.availability = ready;
    chk("C7 그 슬랙 계정이 번호를 보내면 이어진다(적다가 실패하면 같은 번호로 다시 한다) — 이름의 별표는 글자로 · 바로 무엇을 하면 되는지 말한다", J((await ids()).map((x) => x.person_id)) === J(["u3"]) && done.includes("유세 \\*찬\\* 님 계정과 연결했어요") && done.includes("할 일을 적어 주세요"), done);
    chk("C7 기다리던 화면은 이어졌다고 안다 · 남이 그 링크를 열면 끝난 링크", (await open(t1, u3)).status === "linked" && (await open(t1, u6, true)).status === "expired");
    { const k = rt.of(T1).length; await dm("U0000003", "이제 시작"); await waitReq(k + 1); chk("C8 이은 뒤의 요청은 그 구성원의 것이다", last().actorRef.memberId === "u3" && last().actorRef.assurance === "proven", last().actorRef);
      await dm("U0000003", got.code); await waitReq(k + 2); await dm("U0000003", "계정 연결해줘"); await waitReq(k + 3); chk("C8 이어진 사람의 여섯 자리 · «계정 연결» 은 보통 글이다", last().payload.text === "계정 연결해줘"); }

    // 갑(U0000003)이 제 링크를 을(u6)에게 넘긴 경우 · 다섯 번 틀림 · 다른 구성원의 이메일
    const off = async () => { await inT(async () => { const { getMember, unbindMemberIdentities } = await import(`${D}/org/store/members.js`); const m = await getMember("u3"); await upsertMember({ id: "u3", identities: [] }, "pgt"); await unbindMemberIdentities("u3", m.identities, [], "pgt"); }); };
    await off(); await said("계정 연결", "messenger-link"); const t2 = linkIn(), tricked = await open(t2, u6, true);
    chk("C9 넘겨받은 링크를 누른 남 — 번호는 그 사람의 화면에만 보이고 슬랙에는 오지 않는다. 이어지지 않는다", t2 !== t1 && tricked.status === "code" && (await ids()).length === 0 && !slack.texts(D3).some((x) => x.includes(tricked.code)));
    const miss = tricked.code === "111111" ? "222222" : "111111"; for (let i = 0; i < 4; i++) await said(miss, "번호가 맞지 않아요"); const spent = await said(miss, "여러 번 틀려");
    { const w = await said(tricked.code, "messenger-link"); chk("C10 다섯 번 틀리면 맞는 번호도 더는 통하지 않는다", spent.includes("여러 번 틀려") && w.includes("연결되지 않아") && (await ids()).length === 0 && (await open(t2, u6)).status === "expired", [spent, w]); }
    const t3 = linkIn(), a = await open(t3, u3, true), b = await open(t3, u3, true);
    { const w = a.code === b.code ? "번호가 맞지 않아요" : await said(a.code, "번호가 맞지 않아요"); chk("C11 다시 누르면 앞 번호는 끝난다", w.includes("번호가 맞지 않아요")); }
    await owner(`UPDATE org_messenger_link SET expires_at = now() - interval '1 second' WHERE external_id = 'U0000003' AND used_at IS NULL`); const old = await said(b.code, "messenger-link"); chk("C12 시간이 지난 번호는 통하지 않는다", old.includes("연결되지 않아") && (await ids()).length === 0, old);
    { const t4 = linkIn(); await open(t4, u3, true); const x = await open(t4, u6, true), y = await said(x.code, "연결했어요"); chk("C13 번호는 마지막에 누른 사람의 것이다 — 앞사람에게 이어지지 않는다", y.includes("남 님 계정") && J((await ids()).map((r) => r.person_id)) === J(["u6"]), y); }
    { const k = slack.whispers.length; await mention("U0000004", "저도요"); await until(() => slack.whispers.length > k); const w = slack.whispers.at(-1).text; chk("C14 바깥 손님에게는 링크를 주지 않고 관리자에게 부탁하라고 한다", !w.includes("messenger-link") && w.includes("관리자"), w); }
    { await conv({ conversation: { ...ON, colleagues: true } }); slack.people.U0000006 = { profile: { display_name: "여섯", email: "other@nowhere.example" } }; const k = rt.of(T1).length, links = () => slack.texts("D0000006").filter((x) => x.includes("messenger-link")).length;
      await dm("U0000006", "회의록 정리해 줘"); await waitReq(k + 1); await until(() => links() === 1, 5000); await dm("U0000006", "하나 더"); await waitReq(k + 2); await quiet(); chk("C15 가입하지 않은 사람을 받는 다리 — 일은 시작하고, 첫 1:1 요청에 한 번만 연결을 권한다", links() === 1 && last().actorRef.assurance === "none", slack.texts("D0000006"));
      rt.next.push(async () => ({ status: "refused", code: "policy_denied", message: "구성원만 할 수 있는 일이에요." })); await dm("U0000006", "내 비공개 자료 보여 줘"); chk("C15 자격이 모자라 거절되면 연결을 다시 권한다", await until(() => links() === 2, 5000), slack.texts("D0000006")); }
    chk("C16 가입하지 않은 사람을 받는 다리 — «계정 연결» 이라고 하면 링크를 준다", await (async () => { await conv({ conversation: { ...ON, colleagues: true } }); slack.people.U0000007 = { profile: { display_name: "새 동료", email: "seven@nowhere.example" } }; const k = rt.of(T1).length; await dm("U0000007", "계정 연결"); return await until(() => slack.texts("D0000007").some((x) => x.includes("messenger-link")), 5000) && rt.of(T1).length === k; })(), slack.texts("D0000007")); await conv({});
  }

  // ── S 설치한 사람(#6709) — 이메일이 다르면 첫 인사에서 연결부터 권한다 ──
  { process.env.SLACK_AGENT_RELAY_URL = "https://cp.example/oauth/slack-agent/start"; let evs = 0; const D8 = "D0000008", B = "liv-t77ab", ids = (x) => owner(`SELECT person_id FROM person_identity WHERE external_id = $1 AND state = 'confirmed'`, [x]);
    slack.people.U0000008 = { profile: { display_name: "dabetai", email: "da@nowhere.example" } }; const { upsertMember } = await import(`${D}/org/store/members.js`);
    await inT(() => upsertMember({ id: "u8", kind: "human", display_name: "윤팔", email: "eight@corp.example" }, "pgt")); await inT(() => upsertMember({ id: "u9", kind: "human", display_name: "윤구", email: "nine@corp.example" }, "pgt"));
    const setup = async (m, ext) => cap("org_messenger_install_complete", { state: await state({ m }), access: access({ authed_user: { id: ext } }) }, admin), as = (u) => ({ userId: u, email: "", scopes: ["memory"], projects: ["*"] });
    const token = (d) => /messenger-link\/([\w-]+)/.exec(slack.texts(d).filter((x) => x.includes("messenger-link")).at(-1) ?? "")?.[1] ?? "";
    const tell = async (user, text) => {   // 라이블리의 슬랙 앱은 계정 서버를 거쳐 온다 — 중계 서명
      const raw = J({ type: "event_callback", team_id: "T77AB", api_app_id: "A77AB", event_id: `EvS${++evs}`, event: { type: "message", channel: `D${user.slice(1)}`, channel_type: "im", user, ts: slack.newTs(), text } }), ts = Math.floor(Date.now() / 1000);
      const res = await fetch(`${URL0}/${B}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-test-ws": "w1", "x-lvly-tenant-slack-relay": signRelay("relay-shared-secret", { workspaceId: W1, bridgeId: B, ts }, Buffer.from(raw)) } });
      if (res.status !== 200) throw new Error(`이벤트 ${res.status} ${await res.text()}`);
    };
    const r = await setup("u8", "U0000008"), hi = slack.texts(D8).at(-1) ?? "";
    chk("S1 설치한 사람의 이메일이 다르면 첫 인사에서 연결부터 권한다 — 설치를 시작한 구성원에게 저절로 잇지 않는다", r.greeted && hi.startsWith("안녕하세요, 리브예요.") && hi.includes("[계정 연결하기](") && (await ids("U0000008")).length === 0 && !hi.includes("윤팔"), hi);
    const got = await cap("me_messenger_link", { token: token(D8), confirm: true }, as("u8")); await tell("U0000008", got.code); await until(async () => (await ids("U0000008")).length > 0, 5000);
    chk("S2 그 링크와 번호로 이어진다 · 1:1 대화를 여는 주소를 준다", J((await ids("U0000008")).map((x) => x.person_id)) === J(["u8"]) && got.chat_url === "https://slack.com/app_redirect?app=A77AB&team=T77AB", got);
    await until(() => slack.texts(D8).some((x) => x.includes("연결했어요")), 5000); const n = slack.texts(D8).length; await setup("u8", "U0000008"); chk("S3 이어진 뒤 다시 설치하면 말하지 않는다", slack.texts(D8).length === n);
    slack.people.U0000009 = { profile: { display_name: "슬랙 관리자", email: "adm@nowhere.example" } }; await setup("u8", "U0000009");
    chk("S4 설치 주소를 받아 대신 허용한 슬랙 관리자 — 설치를 시작한 구성원에게 이어지지 않고 그 이름도 말하지 않는다 · 이미 설치된 곳이어도 권한다", token("D0000009").length > 20 && (await ids("U0000009")).length === 0 && !J(slack.texts("D0000009")).includes("윤팔"), slack.texts("D0000009"));
    slack.people.U0000010 = { profile: { display_name: "구성원 구", email: "nine@corp.example" }, is_email_confirmed: true }; await inT(() => bridges.setBridgeEnabled(B, false, "t")); await setup("u8", "U0000010");
    chk("S5 이메일이 같은 구성원에게는 보통 첫 인사", slack.texts("D0000010").at(-1)?.includes("할 일을 적어 주세요") && !J(slack.texts("D0000010")).includes("messenger-link"), slack.texts("D0000010"));
    const ready = rt.availability;
    let recipient;
    rt.availability = async ({ requester }) => { recipient = requester?.actor; return { available: false, code: "no_account" }; };
    await inT(() => bridges.setBridgeEnabled(B, false, "t")); await setup("u8", "U0000010");
    const confirm = slack.texts("D0000010").at(-1) ?? "";
    chk("S5 이메일만 맞고 공유 계정이 없으면 설치를 시작한 사람 대신 실제 수신자에게 본인 확인을 안내한다", recipient?.memberId === "u9" && recipient.assurance === "matched" && confirm.includes("messenger-link") && !confirm.includes("계정이 없어"), confirm);
    rt.availability = ready;
    //  한 사람이 슬랙 팀 둘에 계정이 있을 때 — 승인 카드를 보낼 자리는 이 팀의 계정이다
    slack.people.U0000011 = { team_id: "T-OTHER", profile: { display_name: "다른 팀의 나" } }; await inT(async () => { const { getMember } = await import(`${D}/org/store/members.js`); const m = await getMember("u8"); await upsertMember({ id: "u8", identities: [{ system: "slack", external_id: "U0000011" }, ...m.identities] }, "pgt"); });
    const { openInstallation } = await import(`${D}/messenger/installation.js`); chk("S6 슬랙 계정이 팀마다 하나씩이면 이 팀의 것을 고른다", await inT(async () => (await openInstallation(B)).externalOf("u8")) === "U0000008");
    await cap("org_bridge_remove", { id: B }, admin); delete process.env.SLACK_AGENT_RELAY_URL; }

  // ── M 다른 앱의 보내기 ──
  { const send = messengerFunctions[0], call = (o, input) => inT(() => send.handle({ callId: "k1", workspaceId: W1, callerAppId: "ops", requesterMemberId: "u1", requestId: "q1", ...o }, input));
    const many = await err(call({ callId: "k0" }, { to: "u2", text: "어느 봇으로" })); chk("M3 보낼 연결이 여럿이면 짐작하지 않고 고르게 한다", many?.body?.code === "no_installation" && many.message.includes("via"), many?.message);
    for (const id of ["liv2", "relayed"]) await inT(() => bridges.setBridgeEnabled(id, false, "t"));
    const a = await call({}, { to: "u2", text: "**보고서**를 확인해 주세요" }), got = slack.visible("D0000002").at(-1);
    chk("M1 구성원에게는 1:1 대화로 · 누가 어느 앱으로 보냈는지 적힌다", got.text.startsWith("**보고서**를 확인해 주세요") && got.text.includes("유하나님 요청으로 «ops» 앱이 보냈습니다") && a.output.ok && a.output.via === "liv", a);
    const n = slack.visible("D0000002").length, b = await call({}, { to: "u2", text: "**보고서**를 확인해 주세요" }); chk("M2 같은 부름은 한 번만 보내고 같은 결과를 준다", slack.visible("D0000002").length === n && J(b.output.ref) === J(a.output.ref));
    const e = [await err(call({ callId: "k2" }, { to: "제품", text: "안녕" })), await err(call({ callId: "k3" }, { to: "nobody", text: "안녕" })), await err(call({ callId: "k4" }, { to: "u2", text: "" })), await err(call({ callId: "k5" }, { to: "u2", text: "x", via: "없는-다리" }))];
    chk("M3 주소록에 없는 채널 · 모르는 사람 · 빈 글 · 없는 연결은 거절", J(e.map((x) => x?.body?.code)) === J(["no_recipient", "no_recipient", "bad_input", "no_installation"]), e.map((x) => x?.message));
    const w = await err(cap("org_messenger_contact_set", { bridge: "liv", key: "제품", address: "#제품" }, admin)); await cap("org_messenger_contact_set", { bridge: "liv", key: "제품", address: "CPROD01", name: "제품 채널" }, admin); const list = await cap("org_messenger_contacts", { bridge: "liv" }, admin);
    const c = await call({ callId: "k6" }, { to: "제품", text: "<!channel> 배포했습니다", call: ["u2"] }), post = slack.visible("CPROD01").at(-1);
    chk("M3 관리자가 적은 채널로는 보낸다 — 채널 전체는 부르지 않고 고른 사람만 부른다", w?.status === 400 && list.contacts.length === 1 && c.output.name === "제품 채널" && post.text.startsWith("@channel 배포했습니다") && J(post.blocks).includes("<@U0000002>"), post);
    slack.fault("chat.postMessage", "lost", 1); const m = slack.visible("D0000002").length, x = await err(call({ callId: "k7" }, { to: "u2", text: "한 번만" })), y = await err(call({ callId: "k7" }, { to: "u2", text: "한 번만" }));
    chk("M4 답을 듣지 못하면 «모른다» 로 끝내고 다시 불러도 보내지 않는다", x?.body?.code === "unconfirmed" && y?.body?.code === "unconfirmed" && slack.visible("D0000002").length === m + 1, [x?.message, y?.message]);
    slack.fault("chat.postMessage", "limited", 1); const z = await call({ callId: "k8" }, { to: "u2", text: "기다렸다 보냄" }); chk("M5 속도 제한이면 기다렸다 보낸다", z.output.ok && slack.visible("D0000002").at(-1).text.startsWith("기다렸다 보냄"));
    chk("M1 보낸 글은 발송 표에 적지 않는다", !J(await owner(`SELECT * FROM org_messenger_send`)).includes("보고서")); }
  void engine; void ON;
});
