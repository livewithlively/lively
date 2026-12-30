// #5999 가져오기의 ChatGPT 길 — org_connect_status 가 «출시 스위치 → 내 chatgpt 기록 → 길» 을 실제로 잇는지. **실제 Postgres 필요**
//  (기본 npm test 체인 밖). CI 의 pg 잡에서, 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/capabilities/connect-status-chatgpt.pg-test.mjs
//
// 왜 이 계층인가: 유닛(connect-routes.test · connect-status.test)은 판정 함수에 사실을 손으로 넣는다. «스위치가 꺼진 워크스페이스는
//  chatgpt 기록이 있어도 길이 안 나간다» · «켜지면 그 사람의 chatgpt 기록(Claude 기록이 아니라)이 길의 상태가 된다» 는 핸들러가
//  스위치 칸과 기록 표를 실제로 읽어야 보인다 — 배선이 빠지면 유닛은 초록인 채로 길이 영영 안 나가거나, 꺼진 곳에 나간다.
//
//  사양 행(스위치 × 내 chatgpt 기록 → 구글의 길):
//   P1 스위치 NULL(기본) · chatgpt 기록에 Gmail connected  → ChatGPT 길 없음(꺼진 동안은 없는 것) · 응답에 chatgpt 글자가 없다
//   P2 스위치 true · 기록 없음                              → 구글 맨 뒤에 ai/chatgpt «connect» + 화면 주소 · 다른 앱에는 없다
//   P3 스위치 true · Gmail connected                        → «connected»(모으는 중이 아니다) · Claude 기록은 ChatGPT 길을 바꾸지 않는다
//   P4 스위치 true · 마지막 확인이 not-logged-in            → needs chatgpt_login
//   P5 스위치 true 여도 앞 길 · 권하는 길 · 다른 앱은 스위치가 꺼졌을 때와 같다
//   P6 스위치 false(명시)                                   → 길 없음
//   P7 남의 chatgpt 기록은 내 길의 상태가 되지 않는다
//   P8 ChatGPT 에만 연결된 사람(Claude 는 연결 전)                → 권하는 길은 스위치가 꺼졌을 때와 같다(ChatGPT 길을 권하지 않는다)
//   P9 (#6546) 드롭박스 — Claude 기록 «claude.ai Dropbox» · chatgpt 기록 «Dropbox» connected → 두 길 모두 connected · 연결 전용 · 수집 중이 아니다
//   P10 (#6921) 아웃룩 — «나만» 공개범위 축이 켜진 곳만 Claude 길이 메일을 모은다(연결 전용이 아니다) · 축이 꺼지면 연결 전용 · ChatGPT 길은 늘 연결 전용
//   P11 (#6921) 아웃룩이 연결됐는데 못 모으는 까닭 — 마지막 실행이 «다른 메일함» 이면 그 말 · 맡은 단위가 멈춰 있으면 그 까닭 · 풀리면 사라진다
for (const k of ["LIVELY_TENANT_HEADER_SECRET", "GOOGLE_OAUTH_RELAY_URL", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "SLACK_OAUTH_RELAY_URL", "NOTION_OAUTH_RELAY_URL"]) delete process.env[k];

const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registry } = await import(`${DIST}/capabilities/index.js`);
const st = await import(`${DIST}/org/store/member-ai-connectors.js`);
const { chatgptWorkAppOfKey } = await import(`${DIST}/org/collect/chatgpt-apps.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const P = "__cs5999_";
const ME = `${P}me`, OTHER = `${P}other`, GPT_ONLY = `${P}gptonly`;
const user = (id) => ({ userId: id, email: `${id}@example.invalid`, scopes: ["memory"], projects: ["*"], tokenSource: "db" });
const STATUS = registry.get("org_connect_status");
if (!STATUS) throw new Error("registry 에 org_connect_status 가 없다");
const read = async (id = ME) => {
  const r = await STATUS.handler({}, user(id));
  const by = Object.fromEntries(r.apps.map((a) => [a.app, a]));
  return { r, by, google: by.google, gpt: (by.google.routes ?? []).find((x) => x.provider === "chatgpt") ?? null };
};
const setSwitch = (v) => itemsPool.query(`UPDATE org_runtime_config SET collect_chatgpt_enabled=$1 WHERE id=1`, [v]);
const S = (name, status) => ({ name, status });
const { recordUnitListing } = await import(`${DIST}/org/collect/unit-store.js`);
const { invalidateVisAxes, setVisAxes } = await import(`${DIST}/v6/visibility-axes.js`);

const ORIGINAL = (await itemsPool.query(`SELECT collect_chatgpt_enabled, visibility_axes FROM org_runtime_config WHERE id=1`)).rows[0] ?? {};
async function cleanup() {
  await itemsPool.query(`DELETE FROM member_ai_connector WHERE left(member_id, $2) = $1`, [P, P.length]);
  await itemsPool.query(`DELETE FROM member_ai_connector_scan WHERE left(member_id, $2) = $1`, [P, P.length]);
  await itemsPool.query(`DELETE FROM collect_unit WHERE app IN ('gmail', 'outlook') AND ref=$1`, [user(GPT_ONLY).email]);
  await itemsPool.query(`DELETE FROM collect_run WHERE left(member_id, $2) = $1`, [P, P.length]);
  await itemsPool.query(`DELETE FROM org_member WHERE id=$1`, [GPT_ONLY]);
  await setSwitch(ORIGINAL.collect_chatgpt_enabled ?? null);
  await itemsPool.query(`UPDATE org_runtime_config SET visibility_axes=$1::jsonb WHERE id=1`, [JSON.stringify(ORIGINAL.visibility_axes ?? {})]);
  invalidateVisAxes();
}

try {
  await cleanup();
  const URL_GMAIL = chatgptWorkAppOfKey("gmail").installUrl;

  // ── P1 스위치 NULL — 기록이 있어도 길이 없다 ──
  await setSwitch(null);
  await st.recordMemberAiConnectors({ memberId: ME, provider: "chatgpt", origin: "probe", servers: [S("Gmail", "connected")] });
  const off = await read();
  chk("P1 배선 — 구글의 길을 읽었다(조회 실패가 아니다)", Array.isArray(off.google.routes) && off.google.routes.length >= 2, JSON.stringify(off.google));
  chk("P1 스위치가 꺼졌으면 chatgpt 기록이 있어도 ChatGPT 길이 없다", off.gpt === null, JSON.stringify(off.google.routes));
  chk("P1 응답 전체에 chatgpt 가 없다(종전 응답)", !JSON.stringify(off.r.apps.map((a) => a.routes)).includes("chatgpt"));
  await itemsPool.query(`DELETE FROM member_ai_connector WHERE member_id=$1`, [ME]);
  await itemsPool.query(`DELETE FROM member_ai_connector_scan WHERE member_id=$1`, [ME]);

  // ── P2 스위치 true · 기록 없음 ──
  await setSwitch(true);
  await setVisAxes({ source: true });
  const fresh = await read();
  chk("P2 ★ 구글에 ChatGPT 길 «connect» — 맨 뒤 · 지메일 수집 가능 · 화면 주소", JSON.stringify(fresh.gpt) === JSON.stringify({ kind: "ai", provider: "chatgpt", state: "connect", ai_app: "gmail", ai_collect: true, ai_connect_url: URL_GMAIL })
    && fresh.google.routes[fresh.google.routes.length - 1] === fresh.gpt, JSON.stringify(fresh.google.routes));
  const withoutGpt = (a) => !["google", "slack", "outlook", "onedrive", "dropbox"].includes(a.app);
  chk("P2 지원하지 않는 앱에는 ChatGPT 길이 없다", fresh.r.apps.filter(withoutGpt).every((a) => !JSON.stringify(a.routes).includes("chatgpt")));
  for (const name of ["onedrive", "dropbox"]) {
    const app = fresh.r.apps.find((a) => a.app === name);
    const ai = app?.routes?.filter(r => r.kind === "ai");
    chk("P2 " + name + " 두 제공자 연결 전용", ai?.length === 2 && !ai[0].provider && ai[1].provider === "chatgpt"
      && ai.every(r => r.connection_only && r.state === "connect" && r.ai_collect === undefined), JSON.stringify(ai));
  }
  {
    const aiOf = (r) => (r.by.outlook?.routes ?? []).filter((x) => x.kind === "ai");
    const [claude, gpt] = aiOf(fresh);
    chk("P10 ★ 아웃룩 — Claude 길은 메일을 모으는 길 · ChatGPT 길은 연결 전용", aiOf(fresh).length === 2
      && !claude.provider && claude.state === "connect" && claude.connection_only === undefined
      && gpt.provider === "chatgpt" && gpt.connection_only === true && gpt.ai_collect === undefined, JSON.stringify(aiOf(fresh)));
    await setVisAxes({ source: false });
    const shut = aiOf(await read());
    await setVisAxes({ source: true });
    chk("P10 ★ 아웃룩 — «나만» 을 지킬 수 없으면 Claude 길도 연결 전용", shut.length === 2 && shut.every((x) => x.connection_only === true), JSON.stringify(shut));
  }
  //  (#6533) 슬랙 — 맨 뒤에 ChatGPT 길이 서고 모을 수 있다고 한다. 앞 길 · 권하는 길은 스위치가 꺼졌을 때와 같다.
  {
    const slack = fresh.by.slack, was = off.by.slack, gpt = slack.routes.at(-1);
    chk("P2 ★ 슬랙에 ChatGPT 길 «connect» — 맨 뒤 · 수집 가능 · 화면 주소", JSON.stringify(gpt) === JSON.stringify({ kind: "ai", provider: "chatgpt", state: "connect", ai_app: "slack", ai_collect: true,
      ai_connect_url: chatgptWorkAppOfKey("slack").installUrl }), JSON.stringify(slack.routes));
    chk("P5 슬랙의 앞 길 · 권하는 길은 그대로", JSON.stringify(slack.routes.slice(0, -1)) === JSON.stringify(was.routes) && slack.recommended === was.recommended
      && JSON.stringify(slack.blocked_before) === JSON.stringify(was.blocked_before), `${JSON.stringify(slack)} vs ${JSON.stringify(was)}`);
  }
  //  (#6546) 드롭박스의 ChatGPT 설치 주소는 잰 적이 없다 — 길에 주소를 싣지 않는다(스킬이 ChatGPT 의 앱 메뉴에서 이름으로 찾는다).
  {
    const gptDb = fresh.r.apps.find((a) => a.app === "dropbox")?.routes?.find((r) => r.provider === "chatgpt");
    chk("P2 드롭박스 ChatGPT 길 — ai_app dropbox · 설치 주소 없음", gptDb?.ai_app === "dropbox" && (gptDb.ai_connect_url ?? null) === null, JSON.stringify(gptDb));
  }

  // ── P5 앞 길 · 권하는 길 · 다른 앱은 스위치와 무관하게 같다 ──
  chk("P5 구글의 앞 길은 그대로", JSON.stringify(fresh.google.routes.slice(0, -1)) === JSON.stringify(off.google.routes), `${JSON.stringify(fresh.google.routes)} vs ${JSON.stringify(off.google.routes)}`);
  chk("P5 구글의 권하는 길 · 막힌 길은 그대로", fresh.google.recommended === off.google.recommended && JSON.stringify(fresh.google.blocked_before) === JSON.stringify(off.google.blocked_before));
  chk("P5 ★ 다른 앱의 응답은 글자까지 같다", JSON.stringify(fresh.r.apps.filter(withoutGpt)) === JSON.stringify(off.r.apps.filter(withoutGpt)));

  // ── P3 Gmail connected → connected · Claude 기록은 ChatGPT 길을 바꾸지 않는다 ──
  await st.recordMemberAiConnectors({ memberId: ME, provider: "claude", origin: "probe", servers: [S("claude.ai Gmail", "connected")] });
  const claudeOnly = await read();
  chk("P3 Claude 기록의 Gmail 은 ChatGPT 길의 상태가 아니다", claudeOnly.gpt?.state === "connect", JSON.stringify(claudeOnly.gpt));
  chk("P3 (배선) 그 Claude 기록은 Claude 길에 닿는다", claudeOnly.google.routes.find((x) => x.kind === "ai" && !x.provider)?.state === "connected", JSON.stringify(claudeOnly.google.routes));
  await st.recordMemberAiConnectors({ memberId: ME, provider: "chatgpt", origin: "probe", servers: [S("Gmail", "connected")] });
  const linked = await read();
  chk("P3 ★ chatgpt 기록의 Gmail connected → «connected»(collecting 이 아니다)", linked.gpt?.state === "connected" && linked.gpt.needs === undefined, JSON.stringify(linked.gpt));
  chk("P3 ChatGPT 에 연결돼도 권하는 길은 그대로(Claude 길)", linked.google.recommended === claudeOnly.google.recommended && linked.google.routes[linked.google.recommended].provider === undefined,
    JSON.stringify({ rec: linked.google.recommended, routes: linked.google.routes }));

  // ── P9 (#6546) 드롭박스 — 실제 기록 표를 지나 두 길에 닿는다(앞의 지메일 기록은 그대로 둔다) ──
  await st.recordMemberAiConnectors({ memberId: ME, provider: "claude", origin: "probe", servers: [S("claude.ai Gmail", "connected"), S("claude.ai Dropbox", "connected")] });
  await st.recordMemberAiConnectors({ memberId: ME, provider: "chatgpt", origin: "probe", servers: [S("Gmail", "connected"), S("Dropbox", "connected")] });
  {
    const db = (await read()).by.dropbox;
    const ai = (db?.routes ?? []).filter((r) => r.kind === "ai");
    chk("P9 ★ 드롭박스 — Claude · ChatGPT 기록의 Dropbox 가 두 길의 connected 로 닿는다",
      JSON.stringify(ai.map((r) => `${r.provider ?? "claude"}:${r.state}`)) === JSON.stringify(["claude:connected", "chatgpt:connected"]), JSON.stringify(db?.routes));
    chk("P9 드롭박스 — 두 길 모두 연결 전용 · 수집 중이 아니다 · 수집기 없음", ai.length === 2 && ai.every((r) => r.connection_only === true && r.state !== "collecting") && db.collecting === false, JSON.stringify(db));
  }

  // ── P8 ChatGPT 에만 연결된 사람 — 권하는 길은 그대로 ──
  await st.recordMemberAiConnectors({ memberId: GPT_ONLY, provider: "chatgpt", origin: "probe", servers: [S("Gmail", "connected")] });
  const only = await read(GPT_ONLY);
  chk("P8 (배선) 그 사람의 ChatGPT 길은 연결됨 · Claude 길은 연결 전", only.gpt?.state === "connected" && only.google.routes.find((x) => x.kind === "ai" && !x.provider)?.state === "connect", JSON.stringify(only.google.routes));
  chk("P8 ★ ChatGPT 에만 연결돼도 권하는 길은 스위치가 꺼졌을 때와 같다 — ChatGPT 길을 권하지 않는다",
    only.google.recommended === off.google.recommended && only.google.routes[only.google.recommended].provider === undefined,
    JSON.stringify({ rec: only.google.recommended, off: off.google.recommended, routes: only.google.routes }));

  // ── P9 읽을 수 있는 본인 메일함이 있고 직접 켜 둔 경우 ──
  const mailbox = user(GPT_ONLY).email;
  await itemsPool.query(`INSERT INTO org_member(id,email,display_name) VALUES($1,$2,$1)`, [GPT_ONLY, mailbox]);
  await recordUnitListing({ member: GPT_ONLY, app: "gmail", connector: "Gmail", instance: "", provider: "chatgpt",
    items: [{ ref: mailbox, kind: "mailbox", name: "시험 메일함" }], verified: true });
  await itemsPool.query(`UPDATE collect_unit SET state='active' WHERE app='gmail' AND ref=$1`, [mailbox]);
  const active = await read(GPT_ONLY);
  chk("P9 ChatGPT 계정이 맡은 지메일은 수집 중으로 권한다", active.gpt?.state === "collecting" && active.google.routes[active.google.recommended] === active.gpt,
    JSON.stringify(active.google.routes));
  const priorEnsure = process.env.LIVELY_SESSION_ENSURE;
  process.env.LIVELY_SESSION_ENSURE = "qa-hosted-fixture";
  try {
    const hosted = await read(GPT_ONLY);
    //  (#6533) 사양이 바뀌었다 — 종전엔 «매니지드에서는 연결 상태만 표시하고 신규 수집은 열지 않는다» 였다(윤상민 2026-12-17 «매니지드에서 되게해»).
    chk("P10 매니지드에서도 ChatGPT 지메일 수집을 연다 — 맡은 지메일은 수집 중 · 권하는 길",
      hosted.gpt?.state === "collecting" && hosted.gpt.ai_collect === true && hosted.google.routes[hosted.google.recommended] === hosted.gpt,
      JSON.stringify(hosted.gpt));
  } finally {
    if (priorEnsure === undefined) delete process.env.LIVELY_SESSION_ENSURE;
    else process.env.LIVELY_SESSION_ENSURE = priorEnsure;
  }
  await setVisAxes({ source: false });
  const unprotected = await read(GPT_ONLY);
  chk("P9 자료 공개범위를 사용할 수 없으면 연결 상태까지만 보인다", unprotected.gpt?.state === "connected" && unprotected.gpt.ai_collect === undefined,
    JSON.stringify(unprotected.gpt));
  await setVisAxes({ source: true });

  // ── P11 연결됐는데 못 모으는 까닭 ──
  {
    const ol = async (id = GPT_ONLY) => ((await read(id)).by.outlook?.routes ?? []).find((x) => x.kind === "ai" && !x.provider);
    const run = (n, mode, ingest, id = GPT_ONLY) => itemsPool.query(
      `INSERT INTO collect_run(run_id, member_id, started_at, ended_at, mode, outcome, apps, ingest, plan) VALUES($1,$2,now() - make_interval(mins => $3::int),now(),$4,'ok',$5,$6::jsonb,'{"execution":"direct"}'::jsonb)`,
      [`${P}run${n}`, id, 60 - n, mode, ["Microsoft 365"], JSON.stringify(ingest)]);
    await st.recordMemberAiConnectors({ memberId: GPT_ONLY, provider: "claude", origin: "probe", servers: [S("claude.ai Microsoft 365", "connected")] });
    const plain = await ol();
    chk("P11 (배선) 연결된 아웃룩 — 까닭이 없으면 칸도 없다", plain?.state === "connected" && plain.trouble === undefined, JSON.stringify(plain));
    await run(1, "listing", { state: "failed", mailbox: "other" });
    const wrong = await ol();
    chk("P11 ★ 다른 메일함이면 그 사실을 길에 싣는다", wrong?.trouble?.code === "mailbox" && /라이블리 이메일과 다릅니다/.test(wrong.trouble.text), JSON.stringify(wrong));
    await run(2, "listing", { state: "done", listed: 1 });
    chk("P11 다시 연결해 목록이 되면 사라진다", (await ol())?.trouble === undefined);
    await recordUnitListing({ member: GPT_ONLY, app: "outlook", connector: "Microsoft 365", instance: "", items: [{ ref: mailbox, kind: "mailbox", name: "시험 메일함" }], verified: true });
    await itemsPool.query(`UPDATE collect_unit SET state='active', sched='{"halted":"메일 1통을 못 읽음"}'::jsonb WHERE app='outlook' AND ref=$1`, [mailbox]);
    const halted = await ol();
    chk("P11 ★ 맡은 메일함이 멈춰 있으면 까닭과 함께 싣는다", halted?.trouble?.code === "stuck" && halted.trouble.text.includes("메일 1통을 못 읽음"), JSON.stringify(halted));
    await itemsPool.query(`UPDATE collect_unit SET state='excluded' WHERE app='outlook' AND ref=$1`, [mailbox]);
    chk("P11 모으지 않기로 한 메일함의 멈춤은 말하지 않는다", (await ol())?.trouble === undefined);
  }

  // ── P7 남의 기록 ──
  const other = await read(OTHER);
  chk("P7 남의 chatgpt 기록은 내 길의 상태가 되지 않는다", other.gpt?.state === "connect", JSON.stringify(other.gpt));

  // ── P4 마지막 확인이 not-logged-in → 로그인부터 ──
  await st.recordMemberAiConnectors({ memberId: OTHER, provider: "chatgpt", origin: "probe", servers: null, error: "not-logged-in" });
  const noLogin = await read(OTHER);
  chk("P4 ★ ChatGPT 로그인이 없으면 needs chatgpt_login", noLogin.gpt?.state === "connect" && noLogin.gpt.needs === "chatgpt_login", JSON.stringify(noLogin.gpt));
  await st.recordMemberAiConnectors({ memberId: OTHER, provider: "chatgpt", origin: "probe", servers: null, error: "timeout" });
  chk("P4 시간 초과는 로그인 탓이 아니다 — 로그인하라고 시키지 않는다", (await read(OTHER)).gpt?.needs === undefined);

  // ── P6 스위치 false(명시) ──
  await setSwitch(false);
  chk("P6 명시로 끈 워크스페이스는 길이 없다", (await read()).gpt === null);
} catch (e) {
  bad("실행 중 예외", String(e?.stack || e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
