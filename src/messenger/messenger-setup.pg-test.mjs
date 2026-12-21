// 메신저 대화 — 붙이기: 슬랙 앱 설치 · 첫 인사 · 본인 확인 · 다른 앱의 보내기 · 다리 설정(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-setup.pg-test.mjs
//  이게 틀리면: 남의 설치 응답으로 다리가 서고 · 토큰이 응답 · 표에 남고 · 실행할 계정이 없는데 «시켜 보세요» 라고 인사하고 · 남의 메신저 계정이 내 권한으로 이어지고 ·
//   앱의 보내기가 같은 글을 두 번 보내거나 아무 채널에나 쓴다.
//  표
//   I1 설치 — state 는 이 워크스페이스에서 시작한 설치용만 · 봇 토큰은 금고에만 · 다리가 서고 대화가 켜진다 · 받지 못한 권한을 알린다   I2 첫 인사 한 번 · 실행할 수 없으면 그렇다고(누구의 계정인지 없이)
//   I3 다시 설치하면 같은 다리 · 설정은 지킨다 · 다시 인사하지 않는다   I4 다른 용도의 같은 이름 다리 · 다른 팀의 토큰 · 준비되지 않은 배포는 거절
//   L1 이메일이 같은 본인만 잇는다 · 확인 전에는 matched, 뒤에는 proven   L2 남이 연 링크 · 다시 쓴 링크 · 지난 링크는 잇지 않는다   L3 앱 · 에이전트의 토큰으로는 못 한다
//   M1 보내기 — 구성원은 1:1 로 · 누가 · 어느 앱이 보냈는지 적힌다   M2 같은 부름은 한 번   M3 주소록에 없는 채널 · 모르는 사람은 거절   M4 답을 못 들으면 다시 보내지 않는다   M5 속도 제한은 기다렸다 보낸다
//   B1 대화 방식은 실행 코어가 있을 때만 켠다 · 관리자가 적은 다른 칸은 그대로   B2 슬랙 HTTP 다리를 관리 도구로 만든다(서명 비밀이 있어야 · 팀 번호는 슬랙에 묻는다)
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mu", async ({ chk, slack, rt, engine, bridges, owner, T1, T2, W1, BOT, SIGN, connectRuntime, withTenant, dm, last, waitReq, quiet, conv, ON }) => {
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
    chk("L1 · L2 본인이면 먼저 보이고 누르면 이어진다 · 링크는 한 번", look.status === "ready" && yes.status === "linked" && twice.status === "expired", [look.status, yes.status, twice.status]);
    await dm("U0000005", "이제 내 권한으로"); await waitReq(n + 2); chk("L1 이은 뒤에는 proven", last().actorRef.assurance === "proven" && last().actorRef.memberId === "u5", last().actorRef);
    await dm("U0000005", "또"); await waitReq(n + 3); await quiet(); chk("L1 한 번 권하고 거듭 권하지 않는다", slack.texts("D0000005").filter((x) => x.includes("messenger-link")).length === 1); }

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
