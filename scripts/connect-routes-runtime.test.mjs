#!/usr/bin/env node
// [외부 앱 연결] «연결하는 길» 칸 · 목록 — 런타임 시험 (#4970 격리 리뷰 2차).
//
// 사양(엣지 표 — 행마다 시나리오 하나):
//  C1 서버 판정(dist/org/connect-routes.js decideRoutes)이 낼 수 있는 길·상태 전부를 상세 칸으로 그리면 —
//     어느 칸에도 글자 «null»·«undefined» 가 없고, 준비 중·꺼짐이 아닌 칸에는 단추·링크·입력이 하나는 있다(막다른 칸 없음).
//  C2 Claude 길 칸이 구성원·모으는 곳을 다 그린 뒤에도 «null» 이 없다(숨은 곳 0 — replaceChildren 에 null 을 넘기던 결함).
//  C3 접힌 «다른 길» 의 Claude 칸은 펼 때 불러온다(펼치기 전 구성원 조회 0건 → 펼친 뒤 1건 이상).
//  C4 슬랙 앱 등록 — 빈 칸으로 [등록] 하면 보내지 않고 «칸을 채워 주세요» · 채우면 POST /api/ui/org/connect/register {app, values} · 다시 그린다.
//     [슬랙 앱 만들기] 는 서버가 만든 링크(GET /api/ui/org/slack/app-manifest 의 create_url)를 연다.
//  C5 깃허브 앱 등록 — 키 파일(.pem)을 고르면 그 내용이 private_key 로 간다 · 키가 아닌 파일은 받지 않는다.
//  C6 상태를 못 읽은 앱 — [다시 불러오기] 단추가 있고 누르면 다시 그린다.
//  C7 목록 — 묶음 제목이 서고 «null» 이 없다 · 못 읽은 앱은 «상태를 불러오지 못했어요» 묶음.
//  C8 앱 등록 걸음은 번호가 붙는다(스타일시트를 실어 li 가 list-item 인지 본다 — li 를 flex 로 만들어 번호가 사라졌던 결함).
//  C9 길 목록에 원래 없는 앱(관리자가 등록한 앱)의 상세엔 길 칸을 세우지 않는다 · 상태를 통째로 못 읽었을 때만 «못 읽음» 칸.
//  C10 관리자가 등록한 «표에 없는 앱» 은 목록 «그 밖에 연결할 수 있는 앱» 에 선다 · 상태를 못 읽으면 앱마다 상세로 가는 줄.
//  (#4991 등록한 뒤 — 사양 G1~G10)
//  G1 can_edit_registration=true 면 라이블리 앱 칸에 «앱 등록 보기 · 바꾸기 · 지우기» 가 접혀 선다 · 펴기 전 등록 조회 0건.
//  G2 펴면 GET /api/ui/org/connect/registration?app=<앱> 1건 · 지금 등록(Client ID)이 보인다.
//  G3 [등록 값 바꾸기] → 서버가 준 «다른 앱으로 바꾸면» 문장 그대로 · [바꾸기] 칸(등록 단추가 아니다) · POST /register {app, values} · 다시 그린다.
//  G4 [등록 지우기] → 확인 창에 서버가 준 «지우면» 문장 전부 · [취소]면 보내지 않는다 · 확인하면 POST /unregister {app} · 다시 그린다.
//  G5 can_edit_registration 이 false 이거나 없으면(옛 서버) 칸이 없다.
//  G6 지금 등록이 서버 설정(env)이면 [등록 지우기] 없이 [등록 값 넣기].
//  G7 릴레이면 단추 없이 안내 한 줄.
//  G8 조회 실패 → «불러오지 못했어요» + [다시 불러오기] → 다시 조회해 그린다.
//  G9 이 칸들에 «null»·«undefined» 가 없다.  G10 등록 전 칸은 종전대로 [등록](바꾸기 모드가 새지 않는다).
//  G11 지운 결과마다 말이 다르다(지울 것 없음 · 서버 설정의 앱이 남음).  G12 확인 창 직전에 다시 읽어 그새 지워졌으면 묻지 않는다.
//  (#5999 ChatGPT 길 — 사양 H1~H8 · 2026-12-14 상민 «구글 같은 애가 클로드 커넥터로 되는 것처럼 챗지피티도»)
//  H1 ★ ChatGPT 길 칸 — 머리 «ChatGPT 앱» · 맡길 길이 있으면 [ChatGPT로 연결](주) + [ChatGPT에서 직접 열기 ↗](서버가 준 주소) + [다시 확인]
//  H2 ★ [ChatGPT로 연결] · [ChatGPT로 다시 연결] 은 aiVia('chatgpt') 를 부른다 — 그 앱의 [연결](aiConnect)을 부르지 않는다
//  H3 ★ 연결됨 칸에 «ChatGPT 로 모으기는 준비 중 … 수집은 아직 시작되지 않아요» 한 줄 · 연결 전 칸은 «연결은 지금 해 둘 수 있어요» · 꺼진 칸은 줄 없음
//  H4 로그인부터(needs chatgpt_login) → [ChatGPT 로그인하기] + [다시 확인](로그인 뒤 다시 재야 카드가 풀린다) · 꺼짐 → 단추 없음 · 웹(맡길 길 없음) → [ChatGPT에서 연결 ↗] 가 주 단추
//  H5 주소가 없으면 링크를 세우지 않는다 · https 가 아닌 주소(javascript:)도 세우지 않는다
//  H6 ★ ChatGPT 칸의 [다시 확인] 은 {provider:"chatgpt"} 로 묻고 건너뜀을 사람 말로 · Claude 칸의 [다시 확인] 은 종전대로 빈 본문
//  H7 ★ Claude 칸은 종전 그대로(머리 «Claude 커넥터» · 상태 말 · 단추 · «준비 중» 줄 없음) · ChatGPT 칸에는 Claude 의 구성원 표가 서지 않는다
//  H8 길 칸 자리 — ChatGPT 길이 없으면 chatgpt 자리가 비고 · Claude 길이 없는 앱에서 ChatGPT 길이 Claude 자리에 서지 않는다
//  H9 서버가 낼 수 있는 ChatGPT 길까지 넣은 전수(C1)에서도 막다른 칸 · «null» 이 없다
//  (#5999 내가 꺼 둔 길 — 사양 K1~K6 · 2026-12-14 상민 «클로드로 연결돼 있는데 해제 왜 못하냐»)
//  K1 ★ 내가 꺼 둔 Claude 길 칸 — «내가 꺼 둔 길이에요 …» · 길의 절차 대신 «다시 켜면 …» 한 줄 · 단추는 [다시 켜기] 하나(주) · 구성원 표가 서지 않는다
//  K2 ★ [다시 켜기] → POST /api/ui/me/connect/route {app, provider:"claude", enabled:true} · «다시 켰어요» · 다시 그린다
//  K3 ★ 내가 꺼 둔 ChatGPT 길 칸도 [다시 켜기] 하나 · {provider:"chatgpt"} 로 보낸다 · «준비 중» 줄을 붙이지 않는다
//  K4 ★ 관리자가 끈 길 · 못 읽은 길은 종전대로 단추가 없다(내가 켤 수 없는 길에 [다시 켜기] 를 내밀지 않는다) · «내가 꺼 둔» 이라 하지 않는다
//  K5 서버가 거절하면 «다시 켜지 못했습니다» + 서버 말 · 그래도 다시 그린다(단추가 «켜는 중…» 에 머물지 않는다)
//  K6 서버가 낼 수 있는 «내가 끈» 길을 넣은 전수에서도 «null» 이 없고, 그 칸에는 누를 것([다시 켜기])이 있다
//
// 왜 런타임인가: 결함은 DOM 쪽에서 나왔다(replaceChildren 에 null · li 를 flex 로 만들어 번호가 사라짐). 말 표 시험
//  (connect-routes-view.test.mjs)은 그것을 못 본다. 실제 화면 모듈(apps/builtin/connect/ui/routes.ts)을 묶어 진짜 DOM 에서 돌리고,
//  서버 자리(fetch)만 정해진 응답으로 바꾼다. 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BREATHE_URL, dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
import { livelyAlias } from "./app-ui-load.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 연결 길 화면 런타임 검증 미실행");
  process.exit(0);
}
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const ROUTES = path.join(ROOT, "dist/org/connect-routes.js");
const REG = path.join(ROOT, "dist/org/connect-registration.js");
if (!existsSync(ROUTES) || !existsSync(REG)) { console.error("FAIL  dist 가 없다 — npm run build 먼저"); process.exit(1); }
const { decideRoutes } = await import(pathToFileURL(ROUTES).href);
const { registrationView } = await import(pathToFileURL(REG).href);
const UNREG = path.join(ROOT, "dist/org/connect-unregister.js");
if (!existsSync(UNREG)) { console.error("FAIL  dist 가 없다(connect-unregister) — npm run build 먼저"); process.exit(1); }
const { registrationImpact } = await import(pathToFileURL(UNREG).href);

const bundle = execFileSync(ESBUILD, [
  path.join(ROOT, "apps/builtin/connect/ui/routes.ts"), "--bundle", "--format=iife", "--global-name=CR", "--platform=browser", "--log-level=error", ...livelyAlias(ROOT),
], { encoding: "utf8", maxBuffer: 1 << 26 });   // 화면 모듈이 셸 코어(나 창 등)를 함께 묶어 1MB 를 넘는다

// ── 서버가 낼 수 있는 앱 상태(길 셋을 다 가진 앱 기준 — 조합 전수) ──
const B = [true, false];
const scen = [];
const seenKey = new Set();
for (const ready of B) for (const heldBy of ["lively", "workspace"]) for (const canRegister of B) for (const canCollect of B) for (const meConnected of B) for (const collecting of B)
  for (const policy of ["allowed", "blocked", "unknown"]) for (const mine of [null, "connected", "needs-auth"]) for (const login of [null, false])
    for (const tk of [{ canCollect, meConnected: false, collecting: false }, { canCollect, meConnected: true, collecting }]) {
     for (const gp of [null, { mine: null, login: null }, { mine: "connected", login: null }, { mine: "needs-auth", login: false }]) {   // (#5999 H9) ChatGPT 길까지
      const d = decideRoutes({ app: { ready, heldBy, canRegister, canCollect, meConnected, collecting }, ai: { aiApp: "slack", policy, mine, login }, token: tk,
        ...(gp ? { chatgpt: { aiApp: "slack", policy, ...gp, connectUrl: "https://chatgpt.com/apps/slack/x" } } : {}) });
      const key = JSON.stringify([ready, d.routes, d.recommended, d.blocked_before]);
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      const appRoute = d.routes.find((r) => r.kind === "app");
      const registration = appRoute && !ready && (appRoute.state === "register" || appRoute.state === "ask_admin")
        ? registrationView("slack", { callbackUrl: "https://lively.acme.example/oauth/callback", gatewayUrl: "https://lively.acme.example" }) : null;
      scen.push({ app: "slack", label: "슬랙", app_ready: ready, routes: d.routes, recommended: d.recommended, blocked_before: d.blocked_before,
        registration, can_register: canRegister, connect_url: "https://lively.acme.example/ui/#/connect/slack", skill: "liv-connect-slack", note: null });
     }
    }

// ── (#5999 K6) 서버가 낼 수 있는 «내가 끈» 길 — 같은 전수에 본인 끔을 입힌다(정책이 열려 있을 때만 member 가 된다) ──
const scenOff = [];
{
  const seenOff = new Set();
  for (const ready of B) for (const heldBy of ["lively", "workspace"]) for (const meConnected of B) for (const collecting of B)
    for (const mine of [null, "connected", "needs-auth"]) for (const login of [null, false]) for (const [offC, offG] of [[true, false], [false, true], [true, true]]) {
      const d = decideRoutes({ app: { ready, heldBy, canRegister: false, canCollect: true, meConnected, collecting }, ai: { aiApp: "slack", policy: "allowed", mine, login, memberOff: offC },
        chatgpt: { aiApp: "slack", policy: "allowed", mine, login, connectUrl: "https://chatgpt.com/apps/slack/x", memberOff: offG } });
      const key = JSON.stringify([ready, d.routes, d.recommended, d.blocked_before]);
      if (seenOff.has(key)) continue;
      seenOff.add(key);
      scenOff.push({ app: "slack", label: "슬랙", app_ready: ready, routes: d.routes, recommended: d.recommended, blocked_before: d.blocked_before,
        registration: null, can_register: false, connect_url: "https://lively.acme.example/ui/#/connect/slack", skill: "liv-connect-slack", note: null });
    }
}

const regApp = (app, label, opts = {}) => ({
  app, label, app_ready: false, routes: [{ kind: "app", state: "register" }], recommended: 0, blocked_before: [],
  registration: registrationView(app, { callbackUrl: opts.noAddr ? null : "https://lively.acme.example/oauth/callback", gatewayUrl: opts.noAddr ? null : "https://lively.acme.example" }),
  can_register: true, connect_url: `https://lively.acme.example/ui/#/connect/${app}`, skill: `liv-connect-${app}`, note: null,
});
const SLACK_REG = regApp("slack", "슬랙");
const GITHUB_REG = regApp("github", "깃허브");
const LAZY = { app: "slack", label: "슬랙", app_ready: true, routes: [{ kind: "app", state: "collecting" }, { kind: "ai", state: "connect", ai_app: "slack" }], recommended: 0, blocked_before: [],
  registration: null, can_register: true, connect_url: null, skill: "liv-connect-slack", note: null };
const PRIMARY_AI = { ...LAZY, routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect", ai_app: "slack" }], recommended: 1, blocked_before: [0] };
const ERR = { app: "notion", label: "노션", app_ready: null, routes: null, recommended: null, blocked_before: null, registration: null,
  can_register: false, connect_url: null, skill: "liv-connect-notion", note: null, error: "조회 실패" };
const STATUS = { prereq: { vault_ready: true, callback_url: "https://lively.acme.example/oauth/callback" }, can_collect: true, gateway_url: "https://lively.acme.example",
  apps: [PRIMARY_AI, { ...LAZY, app: "github", label: "깃허브", routes: [{ kind: "app", state: "set_scope" }, { kind: "token", state: "connect" }] }, ERR, { ...SLACK_REG, app: "linear", label: "리니어", registration: regApp("linear", "리니어").registration }] };
// ── (#4991) 등록한 뒤 — 서버가 낼 응답(문장은 실제 판정 registrationImpact 로 만든다) ──
const EDIT = { app: "notion", label: "노션", app_ready: true, routes: [{ kind: "app", state: "collecting" }, { kind: "ai", state: "connect", ai_app: "notion" }], recommended: 0, blocked_before: [],
  registration: null, can_register: true, can_edit_registration: true, connect_url: null, skill: "liv-connect-notion", note: null };
const NO_EDIT = { ...EDIT, can_edit_registration: false };
const REG_IMPACT = registrationImpact("notion", "노션", { members: { total: 0, expiring: 0 }, places: [{ id: "a1b2c3d4-0000", name: "위시스트" }], collecting: true, envFallback: false });
const REG_INFO = Object.fromEntries(["vault", "env", "relay"].map((source) => [source, {
  app: "notion", label: "노션",
  current: source === "vault" ? { source, client_id: "notion-client-abc", updated_at: "2026-10-25T03:00:00.000Z" } : { source, client_id: null, updated_at: null },
  impact: REG_IMPACT,
  registration: registrationView("notion", { callbackUrl: "https://lively.acme.example/oauth/callback", gatewayUrl: "https://lively.acme.example" }),
}]));
//  앱 등록 걸음 번호(C8)를 보려고 화면 스타일시트를 그대로 싣는다.
const CSS = readFileSync(path.join(ROOT, "public/styles/40-v2.css"), "utf8").replace(/<\/style/gi, "<\\/style");
const VIEW = { all: [{ key: "slack", label: "Slack" }, { key: "hubspot-crm", label: "Hubspot Crm", dynamic: true }, { key: "asana", label: "Asana", dynamic: true }],
  connected: [{ key: "hubspot-crm", label: "Hubspot Crm" }] };
//  키 판별 시험용 가짜 키 — 표지를 쪼개 이어 붙인다(파일에 키 모양 글자가 남으면 비밀 검사기 gitleaks private-key 가 진짜 키로 잡는다).
const PEM_MARK = (edge) => `-----${edge} RSA PRIVATE ` + "KEY-----";
const PEM = `${PEM_MARK("BEGIN")}\nZmFrZS1rZXktZm9yLWxpdmVseS1jb25uZWN0LXJ1bnRpbWUtdGVzdA==\n${PEM_MARK("END")}\n`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
<div id="toasts"></div><div id="all"></div><div id="ai"></div><div id="lazy"></div><div id="slack"></div><div id="gh"></div><div id="err"></div><div id="list"></div>
<div id="mg"></div><div id="mg5"></div><div id="mg6"></div><div id="mg7"></div><div id="mg8"></div><div id="mg10"></div><div id="mg11"></div><div id="mg12"></div>
<pre id="out">PENDING</pre>
<script>
  window.__calls = []; window.__opened = [];
  window.__regInfo = ${JSON.stringify(REG_INFO)}; window.__regSource = 'vault'; window.__regFail = false;
  //  진짜 비동기(파일 읽기)를 기다릴 때 가상 시계를 붙잡는 «숨 고르기» — 가짜 fetch 를 걸기 전에 진짜 fetch 를 쥐어 둔다(headless-chrome.mjs).
  const realFetch = window.fetch.bind(window);
  window.__breathe = () => realFetch("${BREATHE_URL}").then((r) => r.text()).catch(() => '');
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  window.open = (u) => { window.__opened.push(String(u)); return null; };
  window.fetch = async (url, opts = {}) => {
    const u = String(url), method = (opts.method || 'GET').toUpperCase();
    window.__calls.push({ u, method, body: opts.body || null });
    if (u.indexOf('/api/ui/org/slack/app-manifest') >= 0) return json({ create_url: 'https://api.slack.com/apps?new_app=1&manifest_json=%7B%7D', redirect_url: 'x' });
    //  보기(GET)·지우기를 등록보다 먼저 가른다 — 주소가 모두 /api/ui/org/connect/ 로 시작한다.
    if (u.indexOf('/api/ui/org/connect/registration') >= 0) return window.__regFail ? json({ error: '잠시 읽지 못했습니다' }, 500) : json(window.__regInfo[window.__regSource]);
    if (u.indexOf('/api/ui/org/connect/unregister') >= 0) return json({ ok: true, app: JSON.parse(opts.body).app, ...(window.__unregResult || { deleted: 1, app_ready: false }) });
    if (u.indexOf('/api/ui/org/connect/register') >= 0) return json({ ok: true, app: JSON.parse(opts.body).app });
    if (u.indexOf('/api/ui/me/connect/route') >= 0) return window.__routeFail ? json({ error: '잠시 저장하지 못했습니다' }, 500) : json({ ok: true, changed: true });
    if (u.indexOf('/api/ui/me/ai-connectors/refresh') >= 0) return json(window.__refresh || { ok: true, probed: true, record: { scan: { ok: true, error: null }, connectors: [] } });
    if (u.indexOf('/api/ui/member-ai-connectors') >= 0) return json({ policy: { state: 'allowed' }, members: [{ member_id: 'me', scan: { ok: true, error: null }, connectors: [{ app: 'Slack', status: 'connected' }] }] });
    if (u === '/api/ui/collect/units?app=gmail&mine=1') return json({ visibility_enforced: true, units: [
      { id: 2, app: 'gmail', kind: 'mailbox', name: '내 지메일', route: 'member_ai', state: 'active', visibility: 'me', access: 'full', assignee: { kind: 'member', member_id: 'me', provider: 'chatgpt' } },
      { id: 3, app: 'gmail', kind: 'mailbox', name: '다른 경로 메일함', route: 'member_ai', state: 'active', visibility: 'me', access: 'full', assignee: { kind: 'member', member_id: 'me', provider: 'claude' } },
    ] });
    if (u === '/api/ui/collect/units?app=slack&mine=1') return json({ visibility_enforced: true, units: [
      { id: 21, app: 'slack', kind: 'channel', name: '내 슬랙 채널', route: 'member_ai', state: 'active', visibility: 'all', access: 'full', assignee: { kind: 'member', member_id: 'me', provider: 'chatgpt' }, candidates: [] },
      { id: 22, app: 'slack', kind: 'channel', name: '수집기가 맡은 채널', route: 'lively_collector', state: 'active', visibility: 'all', access: 'full', assignee: { kind: 'collector', collector_id: 1 }, candidates: [] }] });
    if (u.indexOf('/api/ui/collect/units') >= 0) return json({ hidden: 0, visibility_enforced: true, units: [{ id: 1, app: 'slack', kind: 'channel', name: 'general', route: 'member_ai', state: 'active', visibility: 'all', access: 'full', candidates: [] }] });
    if (u.indexOf('/api/ui/org/members') >= 0) return json({ members: [{ id: 'me', display_name: '나', is_person: true, state: 'active' }] });
    if (u.indexOf('/api/ui/org/collectors') >= 0) return json({ collectors: [] });
    return json({});
  };
</script>
<script>${bundle}</script>
<script>
(async function () {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, n = 150) => { for (let i = 0; i < n; i++) { const v = f(); if (v) return v; await sleep(20); } return null; };
  const posts = () => window.__calls.filter((c) => c.method === 'POST' && c.u.indexOf('/api/ui/org/connect/register') >= 0);
  const memberCalls = () => window.__calls.filter((c) => c.u.indexOf('/api/ui/member-ai-connectors') >= 0).length;
  const toasts = () => document.body.innerText;
  let reloads = 0;
  //  다시 그리기는 칸마다 이름으로도 센다 — 앞 칸의 늦은 다시 그리기(실측: C5 의 것이 G1 중에 도착)가 공용 카운터를 올려
  //   뒤 칸이 자기 것을 기다리지 않고 지나가지 않게(#4991 G 칸들).
  const reloadLog = [];
  const ctx = (name = '') => ({ startAppConnect: () => {}, toCollect: () => {}, openToken: () => {}, reload: () => { reloads++; reloadLog.push(name); }, canManage: true });
  const reloadsOf = (name) => reloadLog.filter((n) => n === name).length;
  const bad = (t) => /\\bnull\\b|\\bundefined\\b/.test(t);
  try {
    // C1 — 전수
    const SC = ${JSON.stringify(scen)};
    const all = document.getElementById('all');
    let dead = [], nulls = [];
    for (const a of SC) {
      const sec = CR.routesSection(a, ctx());
      all.appendChild(sec);
      for (const card of sec.querySelectorAll('.cn-rt-card')) {
        const st = (card.querySelector('.cn-rt-st') || {}).textContent || '';
        const state = (Array.from(card.classList).find((c) => c.indexOf('s-') === 0) || '').slice(2);
        const act = card.querySelector('button, a, input, select');
        //  준비 중·꺼짐은 사람이 할 일이 없다 — 상태 문장만 있으면 된다. 그 밖의 칸은 누를 것이 하나는 있어야 한다.
        if (!st.trim() || (!act && state !== 'preparing' && state !== 'off')) dead.push(state + ' ' + JSON.stringify(a.routes));
      }
    }
    await sleep(400);
    if (bad(all.innerText)) nulls.push('all');
    R.c1_count = SC.length;
    R.c1_no_dead = dead.length === 0;
    R.c1_no_null = nulls.length === 0;
    R.c1_dead = dead.slice(0, 3);
    // A1 (#5999) — 맡길 길(aiConnect)이 있으면 «연결» 칸의 [연결] 은 세션에 맡기고, 직접 연결은 옆의 작은 단추로 남는다
    {
      const box = document.createElement('div'); document.body.appendChild(box);
      let aiN = 0, ownN = 0, tokN = 0, scopeN = 0;
      const actx = { ...ctx(), aiConnect: () => { aiN++; }, startAppConnect: () => { ownN++; }, openToken: () => { tokN++; }, toCollect: () => { scopeN++; } };
      const mk = (routes) => ({ app: 'x', label: '엑스', app_ready: true, routes, recommended: 0, blocked_before: [], can_register: false });
      const pa = CR.routeParts(mk([{ kind: 'app', state: 'connect' }]), actx);
      const pt = CR.routeParts(mk([{ kind: 'token', state: 'connect' }]), actx);
      const ps = CR.routeParts(mk([{ kind: 'app', state: 'set_scope' }]), actx);
      const pts = CR.routeParts(mk([{ kind: 'token', state: 'set_scope' }]), actx);
      const pn = CR.routeParts(mk([{ kind: 'app', state: 'connect' }]), ctx());
      const pl = CR.routeParts(mk([{ kind: 'app', state: 'collecting' }]), actx);
      for (const x of [pa, pt, ps, pts, pn, pl]) box.appendChild(x.connect);
      const names = (x) => Array.from(x.connect.querySelectorAll('.cn-rt-acts button')).map((b) => b.textContent);
      const primary = (x) => x.connect.querySelector('.cn-rt-acts .btn-primary');
      primary(pa).click(); primary(pt).click(); primary(ps).click(); primary(pts).click();
      const aiAfter = aiN;
      pa.connect.querySelectorAll('.cn-rt-acts button')[1].click(); pt.connect.querySelectorAll('.cn-rt-acts button')[1].click();
      R.a1 = { app: names(pa), token: names(pt), scope: names(ps), tokenScope: names(pts), plain: names(pn), linked: names(pl), aiAfter, aiN, ownN, tokN, scopeN,
        blurb: (pa.connect.querySelector('.cn-rt-bl') || {}).textContent || '', plainBlurb: (pn.connect.querySelector('.cn-rt-bl') || {}).textContent || '' };
      box.remove();
    }
    // H (#5999) — ChatGPT 길 칸
    {
      const box = document.createElement('div'); document.body.appendChild(box);
      const via = []; let claudeN = 0;
      const hctx = { ...ctx('gpt'), aiConnect: () => { claudeN++; }, aiVia: (p) => { via.push(p); } };
      const URL_G = 'https://chatgpt.com/apps/gmail/connector_x';
      const G = (state, o) => Object.assign({ kind: 'ai', provider: 'chatgpt', state, ai_app: 'gmail', ai_connect_url: URL_G }, o || {});
      const mk = (gptRoute) => ({ app: 'google', label: '구글', app_ready: false, routes: [{ kind: 'app', state: 'preparing' }, { kind: 'ai', state: 'connected', ai_app: 'gmail' }, gptRoute], recommended: 1, blocked_before: [0], can_register: false });
      const txt = (n, q) => { const x = n.querySelector(q); return x ? x.textContent : null; };
      const face = (n) => ({ head: txt(n, '.cn-rt-hd b'), st: txt(n, '.cn-rt-st'), bl: txt(n, '.cn-rt-bl'), soon: txt(n, '.cn-rt-soon'),
        btns: Array.from(n.querySelectorAll('.cn-rt-acts button, .cn-rt-acts a')).map((b) => b.textContent),
        primary: Array.from(n.querySelectorAll('.cn-rt-acts .btn-primary')).map((b) => b.textContent),
        hrefs: Array.from(n.querySelectorAll('.cn-rt-acts a')).map((a) => a.getAttribute('href')), who: !!n.querySelector('.cn-rt-who') });
      const pc = CR.routeParts(mk(G('connect')), hctx);
      const pr = CR.routeParts(mk(G('reconnect')), hctx);
      const pl = CR.routeParts(mk(G('connect', { needs: 'chatgpt_login' })), hctx);
      const pd = CR.routeParts(mk(G('connected')), hctx);
      const po = CR.routeParts(mk({ kind: 'ai', provider: 'chatgpt', state: 'off', ai_app: 'gmail', off_reason: 'blocked' }), hctx);
      const pw = CR.routeParts(mk(G('connect')), ctx('gptweb'));
      const pn = CR.routeParts(mk({ kind: 'ai', provider: 'chatgpt', state: 'connect', ai_app: 'gmail' }), hctx);
      const pj = CR.routeParts(mk(G('connect', { ai_connect_url: 'javascript:alert(1)' })), ctx('gptweb'));
      const none = CR.routeParts({ ...mk(G('connect')), routes: [{ kind: 'app', state: 'preparing' }, { kind: 'ai', state: 'connect', ai_app: 'gmail' }] }, hctx);
      const only = CR.routeParts({ ...mk(G('connect')), routes: [{ kind: 'app', state: 'preparing' }, G('connect')], recommended: 0, blocked_before: [] }, hctx);
      for (const x of [pc, pr, pl, pd, po, pw, pn, pj]) { box.appendChild(x.chatgpt.node); box.appendChild(x.claude.node); }
      //  칸의 얼굴은 누르기 전에 적는다 — [다시 확인] 은 누르면 «확인하는 중…» 으로 남고 화면이 다시 그려진다(종전 동작).
      const faces = { connect: face(pc.chatgpt.node), reconnect: face(pr.chatgpt.node), login: face(pl.chatgpt.node), linked: face(pd.chatgpt.node), off: face(po.chatgpt.node),
        web: face(pw.chatgpt.node), noUrl: face(pn.chatgpt.node), js: face(pj.chatgpt.node), claude: face(pc.claude.node), noNull: !bad(box.innerText) };
      const byText = (n, t) => Array.from(n.querySelectorAll('button')).find((b) => b.textContent === t);
      const c1 = byText(pc.chatgpt.node, 'ChatGPT로 연결'); if (c1) c1.click();
      const c2 = byText(pr.chatgpt.node, 'ChatGPT로 다시 연결'); if (c2) c2.click();
      const refreshCalls = () => window.__calls.filter((c) => c.u.indexOf('/api/ui/me/ai-connectors/refresh') >= 0);
      const n0 = refreshCalls().length;
      window.__refresh = { ok: true, probed: false, skipped: 'switch-off', record: null };
      const rb = byText(pd.chatgpt.node, '다시 확인'); if (rb) rb.click();
      const call = await until(() => refreshCalls()[n0]);
      await until(() => reloadsOf('gpt') > 0);
      const skipToast = toasts().indexOf('이 워크스페이스는 아직 ChatGPT 연결 방법을 쓰지 않습니다.') >= 0;
      window.__refresh = { ok: true, probed: true, record: { scan: { ok: false, error: 'not-logged-in' }, connectors: [] } };
      const n1 = refreshCalls().length, r1 = reloadsOf('gpt');
      const rb2 = byText(pc.chatgpt.node, '다시 확인'); if (rb2) rb2.click();
      await until(() => refreshCalls()[n1]); await until(() => reloadsOf('gpt') > r1);
      const errToast = toasts().indexOf('ChatGPT에 로그인되어 있지 않습니다') >= 0;
      window.__refresh = null;
      const n2 = refreshCalls().length, r2 = reloadsOf('gpt');
      const cb = byText(pc.claude.node, '다시 확인'); if (cb) cb.click();
      const call2 = await until(() => refreshCalls()[n2]);
      await until(() => reloadsOf('gpt') > r2);
      const ready = CR.routeParts(mk(G('connected', { ai_collect: true })), hctx).chatgpt;
      const collecting = CR.routeParts(mk(G('collecting', { ai_collect: true })), hctx).chatgpt;
      box.append(ready.node, collecting.node);
      const beforeStart = via.length;
      byText(ready.node, '지메일 모으기 시작')?.click();
      const startOk = via.length === beforeStart + 1 && via.at(-1) === 'chatgpt';
      collecting.load?.();
      await until(() => collecting.node.textContent.includes('내 지메일'), 8);
      const scope = collecting.node.textContent;
      //  (#6533) 슬랙 — 같은 칸이 슬랙의 말로 선다
      const S = (state) => ({ kind: 'ai', provider: 'chatgpt', state, ai_app: 'slack', ai_connect_url: 'https://chatgpt.com/apps/slack/asdk_x', ai_collect: true });
      const mkS = (r) => ({ app: 'slack', label: '슬랙', app_ready: true, routes: [{ kind: 'app', state: 'connect' }, { kind: 'ai', state: 'connect', ai_app: 'slack' }, r], recommended: 0, blocked_before: [], can_register: false });
      const sReady = CR.routeParts(mkS(S('connected')), hctx).chatgpt, sOn = CR.routeParts(mkS(S('collecting')), hctx).chatgpt;
      box.append(sReady.node, sOn.node);
      const beforeSlack = via.length;
      byText(sReady.node, '슬랙 모으기 시작')?.click();
      sOn.load?.();
      await until(() => sOn.node.textContent.includes('내 슬랙 채널'), 8);
      const slack = { start: via.length === beforeSlack + 1 && via.at(-1) === 'chatgpt', text: sReady.node.textContent + ' | ' + sOn.node.textContent };
      R.h = { ...faces, none: none.chatgpt === null && !!none.claude, only: only.claude === null && !!only.chatgpt, via: via.slice(0, beforeStart), claudeN,
        start: startOk, scope, slack,
        refreshBody: call ? call.body : null, claudeRefreshBody: call2 ? call2.body : null, skipToast, errToast, url: URL_G };
      box.remove();
    }
    // K (#5999) — 내가 꺼 둔 길 칸
    {
      const box = document.createElement('div'); document.body.appendChild(box);
      const mk = (routes) => ({ app: 'google', label: '구글', app_ready: false, routes: [{ kind: 'app', state: 'preparing' }, ...routes], recommended: 0, blocked_before: [], can_register: false });
      const txt = (n, q) => { const x = n.querySelector(q); return x ? x.textContent : null; };
      const face = (n) => ({ head: txt(n, '.cn-rt-hd b'), st: txt(n, '.cn-rt-st'), bl: txt(n, '.cn-rt-bl'), soon: txt(n, '.cn-rt-soon'),
        btns: Array.from(n.querySelectorAll('.cn-rt-acts button, .cn-rt-acts a')).map((b) => b.textContent),
        primary: Array.from(n.querySelectorAll('.cn-rt-acts .btn-primary')).map((b) => b.textContent), who: !!n.querySelector('.cn-rt-who'), load: null });
      const OFF = (reason, o) => Object.assign({ kind: 'ai', state: 'off', ai_app: 'gmail', off_reason: reason }, o || {});
      const pm = CR.routeParts(mk([OFF('member'), OFF('member', { provider: 'chatgpt' })]), ctx('off'));
      const pb = CR.routeParts(mk([OFF('blocked'), OFF('blocked', { provider: 'chatgpt' })]), ctx('off-b'));
      const pu = CR.routeParts(mk([OFF('unknown'), OFF('unknown', { provider: 'chatgpt' })]), ctx('off-u'));
      const pf = CR.routeParts(mk([OFF('member')]), ctx('off-f'));
      for (const x of [pm, pb, pu]) { box.appendChild(x.claude.node); box.appendChild(x.chatgpt.node); }
      box.appendChild(pf.claude.node);
      const faces = { claude: face(pm.claude.node), gpt: face(pm.chatgpt.node), blocked: face(pb.claude.node), blockedGpt: face(pb.chatgpt.node), unknown: face(pu.claude.node), unknownGpt: face(pu.chatgpt.node),
        claudeLoad: pm.claude.load === null, noNull: !bad(box.innerText) };
      const routeCalls = () => window.__calls.filter((c) => c.u.indexOf('/api/ui/me/connect/route') >= 0);
      const byText = (n, t) => Array.from(n.querySelectorAll('button')).find((b) => b.textContent === t);
      //  K2 — Claude 칸
      const n0 = routeCalls().length;
      const b1 = byText(pm.claude.node, '다시 켜기'); if (b1) b1.click();
      const c1 = await until(() => routeCalls()[n0]);
      const re1 = !!(await until(() => reloadsOf('off') > 0));
      const toast1 = toasts().indexOf('다시 켰습니다. 내 Claude 계정으로 구글 자료를 계속 모읍니다.') >= 0;
      //  K3 — ChatGPT 칸
      const n1 = routeCalls().length, r1 = reloadsOf('off');
      const b2 = byText(pm.chatgpt.node, '다시 켜기'); if (b2) b2.click();
      const c2 = await until(() => routeCalls()[n1]);
      await until(() => reloadsOf('off') > r1);
      //  K5 — 서버가 거절
      window.__routeFail = true;
      const n2 = routeCalls().length;
      const b3 = byText(pf.claude.node, '다시 켜기'); if (b3) b3.click();
      await until(() => routeCalls()[n2]);
      const re3 = !!(await until(() => reloadsOf('off-f') > 0));
      const failToast = toasts().indexOf('다시 켜지 못했습니다') >= 0 && toasts().indexOf('잠시 저장하지 못했습니다') >= 0;
      window.__routeFail = false;
      //  K6 — 서버가 낼 수 있는 «내가 끈» 길 전부(전수 장면에 본인 끔을 입힌 것)
      const KS = ${JSON.stringify(scenOff)};
      const dead = [];
      const all2 = document.createElement('div'); box.appendChild(all2);
      for (const a of KS) {
        const sec = CR.routesSection(a, ctx());
        all2.appendChild(sec);
        for (const card of sec.querySelectorAll('.cn-rt-card.s-off')) {
          const st = (card.querySelector('.cn-rt-st') || {}).textContent || '';
          if (!/꺼 둔 연결 방법입니다/.test(st) || !Array.from(card.querySelectorAll('button')).some((b) => b.textContent === '다시 켜기')) dead.push(st + ' ' + JSON.stringify(a.routes));
        }
      }
      R.k = { ...faces, method1: c1 ? c1.method : null, body1: c1 ? c1.body : null, body2: c2 ? c2.body : null, re1, toast1, re3, failToast,
        calls: routeCalls().length - n0, ksN: KS.length, ksCards: all2.querySelectorAll('.cn-rt-card.s-off').length, ksDead: dead.slice(0, 3), ksNoNull: !bad(all2.innerText) };
      box.remove();
    }
    // C2 — 권하는 Claude 길이 구성원·모으는 곳을 다 그린 뒤
    const ai = document.getElementById('ai');
    ai.appendChild(CR.routesSection(${JSON.stringify(PRIMARY_AI)}, ctx()));
    const got = await until(() => /general/.test(ai.innerText));
    R.c2_loaded = !!got;
    R.c2_no_null = !bad(ai.innerText);
    // C3 — 접힌 칸은 펼 때
    const before = memberCalls();
    const lazy = document.getElementById('lazy');
    lazy.appendChild(CR.routesSection(${JSON.stringify(LAZY)}, ctx()));
    await sleep(200);
    const closedCalls = memberCalls() - before;
    const det = lazy.querySelector('details.cn-rt-more');
    det.open = true;
    const opened = await until(() => memberCalls() - before > 0);
    R.c3_lazy = closedCalls === 0 && !!opened;
    // C4 — 슬랙 앱 등록
    const sl = document.getElementById('slack');
    reloads = 0;
    sl.appendChild(CR.routesSection(${JSON.stringify(SLACK_REG)}, ctx()));
    const steps = sl.querySelectorAll('ol.cn-reg-steps > li');
    R.c4_steps = steps.length === ${SLACK_REG.registration.steps.length};
    const mk = Array.from(sl.querySelectorAll('button')).find((b) => /슬랙 앱 만들기/.test(b.textContent));
    mk.click();
    R.c4_manifest = !!(await until(() => window.__opened.some((u) => u.indexOf('https://api.slack.com/apps?new_app=1') === 0)));
    const go = Array.from(sl.querySelectorAll('button')).find((b) => b.textContent === '등록');
    go.click();
    await sleep(80);
    R.c4_empty_blocked = posts().length === 0 && /칸을 채워 주세요/.test(toasts());
    const ins = Array.from(sl.querySelectorAll('.cn-reg-form input'));
    const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(ins[0], ' 123.456 '); set(ins[1], 'sec-abc');
    R.c4_secret_masked = ins[1].classList.contains('secret-input') && ins[1].type !== 'password' || ins[1].type === 'password';
    go.click();
    const p = await until(() => posts()[0]);
    R.c4_post = !!p && JSON.stringify(JSON.parse(p.body)) === JSON.stringify({ app: 'slack', values: { client_id: '123.456', client_secret: 'sec-abc' } });
    R.c4_reload = !!(await until(() => reloads > 0));
    // C5 — 깃허브 키 파일
    const gh = document.getElementById('gh');
    gh.appendChild(CR.routesSection(${JSON.stringify(GITHUB_REG)}, ctx()));
    const file = gh.querySelector('input[type=file]');
    //  파일 읽기(file.text())는 진짜 비동기라 가상 시계가 기다려 주지 않는다 — 결과 글이 바뀔 때까지 숨을 고르며 본다.
    const pick = async (name, text, want) => {
      const dt = new DataTransfer(); dt.items.add(new File([text], name)); file.files = dt.files; file.dispatchEvent(new Event('change'));
      for (let i = 0; i < 50 && !want.test(gh.innerText); i++) await window.__breathe();
    };
    await pick('cert.pem', '-----BEGIN CERTIFICATE-----\\nMII\\n-----END CERTIFICATE-----\\n', /키 파일이 아닙니다/);
    R.c5_rejects_cert = /키 파일이 아닙니다/.test(gh.innerText);
    await pick('lively.2026-10-23.private-key.pem', ${JSON.stringify(PEM)}, /골랐습니다/);
    R.c5_picked = /골랐습니다/.test(gh.innerText);
    const gins = Array.from(gh.querySelectorAll('.cn-reg-form input')).filter((i) => i.type !== 'file');
    const vals = { app_id: '123456', client_id: 'Iv1.abc', client_secret: 'gh-sec', app_slug: 'lively-acme' };
    const order = ${JSON.stringify(GITHUB_REG.registration.fields.filter((f) => !f.file).map((f) => f.key))};
    order.forEach((k, i) => set(gins[i], vals[k]));
    const before5 = posts().length;
    Array.from(gh.querySelectorAll('button')).find((b) => b.textContent === '등록').click();
    const p5 = await until(() => posts()[before5]);
    const body5 = p5 ? JSON.parse(p5.body) : null;
    R.c5_post = !!body5 && body5.app === 'github' && body5.values.private_key === ${JSON.stringify(PEM.trim())} && body5.values.app_slug === 'lively-acme' && body5.values.app_id === '123456';
    // C6 — 못 읽은 앱
    const er = document.getElementById('err');
    reloads = 0;
    er.appendChild(CR.routesSection(${JSON.stringify(ERR)}, ctx()));
    const rb = Array.from(er.querySelectorAll('button')).find((b) => /다시 불러오기/.test(b.textContent));
    if (rb) rb.click();
    R.c6_reload = !!rb && reloads === 1;
    // C7 — 목록
    const li = document.getElementById('list');
    li.appendChild(CR.appRows(${JSON.stringify(STATUS)}, ''));
    const heads = Array.from(li.querySelectorAll('.cn-gh b')).map((b) => b.textContent);
    R.c7_groups = heads.includes('바로 연결할 수 있습니다') && heads.includes('상태를 불러오지 못했습니다') && heads.includes('하나만 더 하면 됩니다');
    R.c7_no_null = !bad(li.innerText);
    R.heads = heads;
    // C8 — 걸음 번호
    const li0 = document.querySelector('#slack ol.cn-reg-steps > li');
    R.c8_numbered = !!li0 && getComputedStyle(li0).display === 'list-item' && !!li0.querySelector('.cn-reg-li');
    // C9 — 길 목록에 없는 앱 · 못 읽음
    const st9 = ${JSON.stringify(STATUS)};
    R.c9_unlisted_none = CR.routesAppFor(st9, 'asana', 'Asana') === null;
    R.c9_listed = (CR.routesAppFor(st9, 'slack', '슬랙') || {}).app === 'slack';
    const errApp = CR.routesAppFor(null, 'notion', 'Notion');
    R.c9_failed_error = !!errApp && !!errApp.error && errApp.routes === null;
    // C10 — 그 밖의 앱 · 못 읽음 폴백
    const v = ${JSON.stringify(VIEW)};
    const o1 = document.createElement('div'); o1.append(...CR.otherRows(v, st9, ''));
    const t1 = o1.innerText;
    R.c10_dynamic = /그 밖에 연결할 수 있는 앱/.test(t1) && /Hubspot Crm/.test(t1) && /Asana/.test(t1) && !/Slack/.test(t1) && /내 계정으로 연결됨/.test(t1);
    const o2 = document.createElement('div'); o2.append(...CR.otherRows(v, null, ''));
    const heads2 = Array.from(o2.querySelectorAll('.cn-gh b')).map((b) => b.textContent);
    R.c10_fallback = heads2.indexOf('앱') >= 0 && /Slack/.test(o2.innerText) && Array.from(o2.querySelectorAll('a.cn-row')).every((a) => (a.getAttribute('href') || '').indexOf('#/connect/') === 0);
    R.c10_search = CR.otherRows(v, st9, 'asana').length === 1 && !/Hubspot/.test(CR.otherRows(v, st9, 'asana')[0].innerText);
    // ── (#4991) 등록한 뒤 ──
    const regCalls = () => window.__calls.filter((c) => c.u.indexOf('/api/ui/org/connect/registration') >= 0);
    const unregPosts = () => window.__calls.filter((c) => c.method === 'POST' && c.u.indexOf('/api/ui/org/connect/unregister') >= 0);
    const mgr = (host) => Array.from(host.querySelectorAll('details')).find((d) => /앱 등록 보기/.test((d.querySelector('summary') || {}).textContent || ''));
    const btns = (host) => Array.from(host.querySelectorAll('button'));
    const EDIT = ${JSON.stringify(EDIT)};
    const IMP = ${JSON.stringify(REG_IMPACT)};
    // G1
    const mg = document.getElementById('mg');
    mg.appendChild(CR.routesSection(EDIT, ctx('g')));
    await sleep(150);
    const md = mgr(mg);
    R.g1_closed = !!md && !md.open && regCalls().length === 0;
    // G2
    md.open = true;
    const shown = await until(() => /notion-client-abc/.test(mg.innerText));
    R.g2_loaded = !!shown && regCalls().length === 1 && regCalls()[0].method === 'GET' && /[?&]app=notion(&|$)/.test(regCalls()[0].u);
    // G3
    btns(mg).find((b) => b.textContent === '등록 값 바꾸기').click();
    await sleep(60);
    const items = Array.from(mg.querySelectorAll('.cn-reg-impact li')).map((li) => li.textContent);
    R.g3_impact = items.length === IMP.replace.length && items.every((x, i) => x === IMP.replace[i]);
    const goSwap = btns(mg).find((b) => b.textContent === '바꾸기');
    const swapSteps = (mg.querySelector('.cn-reg-swap ol.cn-reg-steps') || {}).textContent || '';
    R.g3_swap_btn = !!goSwap && !btns(mg).some((b) => b.textContent === '등록')
      && swapSteps.indexOf('[바꾸기] 를 누릅니다') >= 0 && swapSteps.indexOf('[등록] 을') < 0;
    const sins = Array.from(mg.querySelectorAll('.cn-reg-form input'));
    set(sins[0], ' new-client '); set(sins[1], 'new-secret');
    const before3 = posts().length;
    const r3 = reloadsOf('g');
    goSwap.click();
    const p3 = await until(() => posts()[before3]);
    R.g3_post = !!p3 && JSON.stringify(JSON.parse(p3.body)) === JSON.stringify({ app: 'notion', values: { client_id: 'new-client', client_secret: 'new-secret' } });
    R.g3_reload = !!(await until(() => reloadsOf('g') > r3));
    // G4
    const r4 = reloadsOf('g');
    const delBtn = btns(mg).find((b) => b.textContent === '등록 지우기');
    delBtn.click();
    const dlg = await until(() => document.querySelector('.ov-confirm'));
    const lines = dlg ? Array.from(dlg.querySelectorAll('.ov-confirm-line')).map((x) => x.textContent) : [];
    R.g4_lines = lines.length === IMP.remove.length && lines.every((x, i) => x === IMP.remove[i]);
    btns(dlg).find((b) => b.textContent === '취소').click();
    await sleep(80);
    R.g4_cancel = unregPosts().length === 0 && !document.querySelector('.ov-confirm') && reloadsOf('g') === r4;
    delBtn.click();
    const dlg2 = await until(() => document.querySelector('.ov-confirm'));
    btns(dlg2).find((b) => b.textContent === '등록 지우기').click();
    const up = await until(() => unregPosts()[0]);
    R.g4_post = !!up && JSON.stringify(JSON.parse(up.body)) === JSON.stringify({ app: 'notion' });
    R.g4_reload = !!(await until(() => reloadsOf('g') > r4));
    // G5
    const m5 = document.getElementById('mg5');
    m5.appendChild(CR.routesSection(${JSON.stringify(NO_EDIT)}, ctx()));
    m5.appendChild(CR.routesSection(${JSON.stringify(LAZY)}, ctx()));
    R.g5_hidden = !mgr(m5) && m5.querySelectorAll('.cn-rt-card').length >= 2;
    // G6
    window.__regSource = 'env';
    const m6 = document.getElementById('mg6');
    m6.appendChild(CR.routesSection(EDIT, ctx()));
    mgr(m6).open = true;
    await until(() => /서버 설정/.test(m6.innerText));
    const b6 = btns(m6).map((b) => b.textContent);
    R.g6_env = b6.includes('등록 값 넣기') && !b6.includes('등록 지우기') && !b6.includes('등록 값 바꾸기');
    // G7
    window.__regSource = 'relay';
    const m7 = document.getElementById('mg7');
    m7.appendChild(CR.routesSection(EDIT, ctx()));
    mgr(m7).open = true;
    await until(() => /라이블리 클라우드/.test(m7.innerText));
    R.g7_relay = /라이블리 클라우드/.test(m7.innerText) && btns(m7.querySelector('.cn-reg-man')).length === 0;
    // G8
    window.__regSource = 'vault'; window.__regFail = true;
    const m8 = document.getElementById('mg8');
    m8.appendChild(CR.routesSection(EDIT, ctx()));
    mgr(m8).open = true;
    await until(() => /불러오지 못했어요/.test(m8.innerText));
    const c8 = regCalls().length;
    const retry = btns(m8).find((b) => b.textContent === '다시 불러오기');
    window.__regFail = false;
    if (retry) retry.click();
    const back = await until(() => /notion-client-abc/.test(m8.innerText));
    R.g8_retry = !!retry && !!back && regCalls().length === c8 + 1;
    // G9
    R.g9_no_null = !bad(mg.innerText + m5.innerText + m6.innerText + m7.innerText + m8.innerText);
    // G10
    const m10 = document.getElementById('mg10');
    m10.appendChild(CR.routesSection(${JSON.stringify(SLACK_REG)}, ctx()));
    R.g10_register = btns(m10).some((b) => b.textContent === '등록') && !btns(m10).some((b) => b.textContent === '바꾸기') && !mgr(m10);
    // G11 — 지운 결과마다 말이 다르다(지울 것 없음 · 서버 설정의 앱이 남음)
    const delOnce = async (host, result) => {
      window.__unregResult = result;
      const before = unregPosts().length;
      btns(host).find((b) => b.textContent === '등록 지우기').click();
      const dlg = await until(() => document.querySelector('.ov-confirm'));
      if (!dlg) return false;
      btns(dlg).find((b) => b.textContent === '등록 지우기').click();
      return !!(await until(() => unregPosts().length > before));
    };
    const m11 = document.getElementById('mg11');
    window.__regSource = 'vault';
    m11.appendChild(CR.routesSection(EDIT, ctx('g11')));
    mgr(m11).open = true;
    await until(() => /notion-client-abc/.test(m11.innerText));
    const sent0 = await delOnce(m11, { deleted: 0, app_ready: false });
    const said0 = !!(await until(() => /지울 앱 등록이 없었습니다/.test(document.body.innerText)));
    const sentEnv = await delOnce(m11, { deleted: 1, app_ready: true });
    //  ⚠ 이 줄은 템플릿 문자열 안이라 정규식의 \( 가 ( 로 풀린다 — 괄호가 든 글은 includes 로 본다.
    const saidEnv = !!(await until(() => document.body.innerText.includes('서버 설정(환경 변수)의 앱으로 계속 연결합니다')));
    R.g11_toasts = sent0 && said0 && sentEnv && saidEnv;
    R.g11_parts = [sent0, said0, sentEnv, saidEnv];
    window.__unregResult = null;
    // G12 — 칸을 편 뒤 누가 이미 지웠으면(다시 읽으니 vault 아님) 묻지도 보내지도 않고 다시 그린다
    const m12 = document.getElementById('mg12');
    m12.appendChild(CR.routesSection(EDIT, ctx('g12')));
    mgr(m12).open = true;
    await until(() => /notion-client-abc/.test(m12.innerText));
    window.__regSource = 'env';
    const p12 = unregPosts().length, r12 = reloadsOf('g12');
    btns(m12).find((b) => b.textContent === '등록 지우기').click();
    const reloaded12 = !!(await until(() => reloadsOf('g12') > r12));
    await sleep(60);
    R.g12_stale = reloaded12 && unregPosts().length === p12 && !document.querySelector('.ov-confirm');
    window.__regSource = 'vault';
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script></body></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "connect-routes-", virtualTimeBudget: 20000, timeoutMs: 40000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) console.error("페이지 예외:", R.error);
let fails = 0, total = 0;
const check = (k, why) => { total++; const ok = R[k] === true; console.log(`${ok ? "ok  " : "FAIL"}  ${k} — ${why}`); if (!ok) fails++; };
check("c1_no_dead", `C1 서버가 낼 수 있는 길·상태 ${R.c1_count}가지 — 칸마다 상태 문장 · 준비 중·꺼짐이 아니면 누를 것 하나`);
check("c1_no_null", "C1 어느 칸에도 «null» · «undefined» 글자가 없다");
{
  const a1 = R.a1 || {};
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  R.a1_app = same(a1.app, ["연결", "직접 연결"]) && same(a1.token, ["연결", "토큰 직접 넣기"]);
  R.a1_click = a1.aiAfter === 2 && a1.aiN === 2 && a1.ownN === 1 && a1.tokN === 1;
  R.a1_collect = same(a1.scope, ["수집 설정"]) && same(a1.tokenScope, ["수집 설정"]) && a1.scopeN === 2;
  R.a1_plain = same(a1.plain, ["연결"]) && same(a1.linked, []) && /AI가 옆 브라우저/.test(a1.blurb) && !/AI가 옆 브라우저/.test(a1.plainBlurb);
}
check("a1_app", `A1 ★ 맡길 길이 있으면 [연결] 이 앞이고 직접 연결은 옆에 남는다 — ${JSON.stringify([R.a1 && R.a1.app, R.a1 && R.a1.token, R.a1 && R.a1.scope])}`);
check("a1_click", "A1 ★ [연결] 은 세션에 맡기고(직접 연결을 부르지 않는다), 옆 단추는 종전의 직접 연결 · 토큰 창을 연다");
check("a1_collect", "A1 ★ 연결이 끝난 앱과 개인 토큰 길의 [수집 설정]은 범위 선택을 연다");
check("a1_plain", "A1 맡길 길이 없으면 종전 그대로 · 이미 이어진 칸에는 단추가 서지 않는다 · 맡길 때만 «AI가 대신» 을 말한다");
{
  const h = R.h || {};
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const f = (k) => h[k] || {};
  const SOON_ON = "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 돼 있지만 수집은 아직 시작되지 않습니다.";
  const SOON_OFF = "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 지금 해 둘 수 있습니다.";
  R.h1_card = f("connect").head === "ChatGPT 앱" && same(f("connect").btns, ["ChatGPT로 연결", "ChatGPT에서 직접 열기 ↗", "다시 확인"]) && same(f("connect").primary, ["ChatGPT로 연결"])
    && same(f("connect").hrefs, [h.url]) && /^\[ChatGPT로 연결\]을 누르면 AI가 옆 브라우저에서 ChatGPT에 대신 연결합니다\./.test(f("connect").bl || "")
    && same(f("reconnect").btns, ["ChatGPT로 다시 연결", "ChatGPT에서 직접 열기 ↗", "다시 확인"]) && f("connect").st === "ChatGPT에서 Gmail 앱을 연결하면 여기서 보입니다.";
  R.h2_via = same(h.via, ["chatgpt", "chatgpt"]) && h.claudeN === 0;
  R.h3_soon = f("linked").soon === SOON_ON && f("linked").st === "ChatGPT에 Gmail 앱이 연결돼 있습니다." && f("connect").soon === SOON_OFF && f("reconnect").soon === SOON_OFF
    && f("login").soon === SOON_OFF && f("off").soon === null && same(f("linked").btns, ["다시 확인"]);
  R.h4_states = same(f("login").btns, ["ChatGPT 로그인하기", "다시 확인"]) && same(f("login").primary, ["ChatGPT 로그인하기"]) && same(f("off").btns, []) && same(f("web").btns, ["ChatGPT에서 연결 ↗", "다시 확인"]) && same(f("web").primary, ["ChatGPT에서 연결 ↗"])
    && f("web").bl === "내 ChatGPT 계정에 Gmail 앱을 연결하는 방법입니다. 내가 볼 수 있는 것만 읽습니다.";
  R.h5_url = same(f("noUrl").btns, ["ChatGPT로 연결", "다시 확인"]) && same(f("noUrl").hrefs, []) && same(f("js").btns, ["다시 확인"]) && same(f("js").hrefs, []);
  R.h6_refresh = h.refreshBody === JSON.stringify({ provider: "chatgpt" }) && h.claudeRefreshBody === "{}" && h.skipToast === true && h.errToast === true;
  R.h7_claude = f("claude").head === "Claude 커넥터" && f("claude").st === "Claude에 Gmail 커넥터가 연결돼 있습니다." && same(f("claude").btns, ["다시 확인"]) && f("claude").soon === null
    && f("claude").who === true && ["connect", "reconnect", "login", "linked", "web"].every((k) => f(k).who === false) && h.noNull === true;
  R.h8_parts = h.none === true && h.only === true;
  R.h10_collect = h.start === true && /내 지메일/.test(h.scope || '') && !/다른 경로 메일함/.test(h.scope || '');
  const sl = h.slack || {};
  R.h11_slack = sl.start === true && /모으는 대화/.test(sl.text || '') && /내 슬랙 채널/.test(sl.text || '') && !/수집기가 맡은 채널|지메일|메일함/.test(sl.text || '');
}
{
  const k = R.k || {};
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const f = (name) => k[name] || {};
  const BL = "다시 켜면 그때부터 계속 모읍니다. 이미 모은 자료는 그대로 있습니다.";
  R.k1_card = f("claude").head === "Claude 커넥터" && f("claude").st === "꺼 둔 연결 방법입니다. 내 Claude 계정으로 Gmail 자료를 모으지 않습니다." && f("claude").bl === BL
    && same(f("claude").btns, ["다시 켜기"]) && same(f("claude").primary, ["다시 켜기"]) && f("claude").who === false && k.claudeLoad === true;
  R.k2_on = k.method1 === "POST" && k.body1 === JSON.stringify({ app: "google", provider: "claude", enabled: true }) && k.toast1 === true && k.re1 === true;
  R.k3_gpt = f("gpt").head === "ChatGPT 앱" && f("gpt").st === "꺼 둔 연결 방법입니다." && f("gpt").bl === BL && same(f("gpt").btns, ["다시 켜기"]) && f("gpt").soon === null
    && k.body2 === JSON.stringify({ app: "google", provider: "chatgpt", enabled: true });
  R.k4_others = ["blocked", "blockedGpt", "unknown", "unknownGpt"].every((n) => same(f(n).btns, []) && !/내가 꺼/.test(f(n).st || "") && f(n).bl !== BL)
    && f("blocked").st === "이 워크스페이스는 관리자 설정으로 이 연결 방법을 쓰지 않습니다." && f("unknown").st === "이 연결 방법의 설정을 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요.";
  R.k5_fail = k.failToast === true && k.re3 === true && k.calls === 3;
  R.k6_all = k.ksN > 0 && k.ksCards >= k.ksN && same(k.ksDead, []) && k.ksNoNull === true && k.noNull === true;
}
check("k1_card", `K1 ★ 내가 꺼 둔 Claude 길 칸 — «내가 꺼 둔 길이에요» · «다시 켜면 …» · [다시 켜기] 하나 · 구성원 표 없음 — ${JSON.stringify(R.k && R.k.claude)}`);
check("k2_on", `K2 ★ [다시 켜기] → POST /api/ui/me/connect/route {app, provider:"claude", enabled:true} · «다시 켰어요» · 다시 그린다 — ${JSON.stringify([R.k && R.k.method1, R.k && R.k.body1, R.k && R.k.toast1, R.k && R.k.re1])}`);
check("k3_gpt", `K3 ★ 내가 꺼 둔 ChatGPT 길 칸도 [다시 켜기] 하나 · provider chatgpt · «준비 중» 줄 없음 — ${JSON.stringify([R.k && R.k.gpt, R.k && R.k.body2])}`);
check("k4_others", `K4 ★ 관리자가 끈 길 · 못 읽은 길은 단추가 없고 «내가 꺼 둔» 이라 하지 않는다 — ${JSON.stringify([R.k && R.k.blocked, R.k && R.k.unknown])}`);
check("k5_fail", `K5 서버가 거절하면 «다시 켜지 못했습니다» + 서버 말 · 그래도 다시 그린다 — ${JSON.stringify([R.k && R.k.failToast, R.k && R.k.re3, R.k && R.k.calls])}`);
check("k6_all", `K6 서버가 낼 수 있는 «내가 끈» 길 전부 — «null» 없음 · 그 칸마다 [다시 켜기] — ${JSON.stringify([R.k && R.k.ksN, R.k && R.k.ksCards, R.k && R.k.ksDead])}`);
check("h1_card", `H1 ★ ChatGPT 길 칸 — «ChatGPT 앱» · [ChatGPT로 연결](주) · 서버가 준 주소의 직접 열기 · [다시 확인] — ${JSON.stringify(R.h && R.h.connect)}`);
check("h2_via", `H2 ★ [ChatGPT로 연결] 은 그 길을 맡기는 문(aiVia chatgpt)을 부르고, 그 앱의 [연결] 을 부르지 않는다 — ${JSON.stringify([R.h && R.h.via, R.h && R.h.claudeN])}`);
check("h3_soon", `H3 ★ 연결됨이어도 «ChatGPT 로 모으기는 준비 중 · 수집은 아직 시작되지 않아요» · 연결 전은 «연결은 지금 해 둘 수 있어요» · 꺼진 칸은 줄 없음 — ${JSON.stringify(R.h && R.h.linked)}`);
check("h4_states", `H4 로그인부터 → [ChatGPT 로그인하기] + [다시 확인] · 꺼짐 → 단추 없음 · 웹 → [ChatGPT에서 연결 ↗] 가 주 단추 — ${JSON.stringify([R.h && R.h.login, R.h && R.h.web])}`);
check("h5_url", `H5 주소가 없거나 https 가 아니면 링크를 세우지 않는다 — ${JSON.stringify([R.h && R.h.noUrl && R.h.noUrl.btns, R.h && R.h.js && R.h.js.btns])}`);
check("h6_refresh", `H6 ★ ChatGPT 칸의 [다시 확인] 은 {provider:"chatgpt"} · 건너뜀 · 사유를 사람 말로 / Claude 칸은 빈 본문 그대로 — ${JSON.stringify([R.h && R.h.refreshBody, R.h && R.h.claudeRefreshBody, R.h && R.h.skipToast, R.h && R.h.errToast])}`);
check("h7_claude", `H7 ★ Claude 칸은 종전 그대로 · ChatGPT 칸에 Claude 의 구성원 표가 서지 않는다 · «null» 없음 — ${JSON.stringify(R.h && R.h.claude)}`);
check("h8_parts", "H8 ChatGPT 길이 없으면 그 자리가 비고 · Claude 길이 없는 앱에서 ChatGPT 길이 Claude 자리에 서지 않는다");
check("h10_collect", "H10 지메일 수집 시작을 ChatGPT로 맡기고 이 연결이 맡은 메일함만 보여 준다");
check("h11_slack", `H11 ★ (#6533) 슬랙 칸은 슬랙의 말로 — [슬랙 모으기 시작] · 이 연결이 맡은 대화만 · 메일함 말이 없다 — ${JSON.stringify(R.h && R.h.slack)}`);
check("c2_loaded", "C2 (배선) 권하는 Claude 길이 구성원·모으는 곳을 실제로 그렸다");
check("c2_no_null", "★C2 다 그린 뒤에도 «null» 이 없다(숨은 곳 0)");
check("c3_lazy", "C3 접힌 «다른 길» 의 Claude 칸은 펼 때 불러온다");
check("c4_steps", "C4 슬랙 앱 등록 걸음 수 = 안내 데이터");
check("c4_manifest", "C4 [슬랙 앱 만들기] 는 서버가 만든 링크를 연다");
check("c4_empty_blocked", "C4 빈 칸으로 [등록] 하면 보내지 않고 «칸을 채워 주세요»");
check("c4_secret_masked", "C4 비밀 칸은 가린다(레포 도우미 secretInput)");
check("c4_post", "C4 채우면 POST /api/ui/org/connect/register {app, values} — 앞뒤 공백은 뗀다");
check("c4_reload", "C4 등록 뒤 다시 그린다");
check("c5_rejects_cert", "C5 키가 아닌 파일(인증서)은 받지 않는다");
check("c5_picked", "C5 키 파일을 고르면 «골랐습니다»");
check("c5_post", "C5 키 파일 내용이 private_key 로 간다(다섯 값)");
check("c6_reload", "C6 상태를 못 읽은 앱 — [다시 불러오기] 를 누르면 다시 그린다");
check("c7_groups", "C7 목록 묶음(바로 연결 · 하나만 더 · 못 읽음)");
check("c7_no_null", "C7 목록에 «null» 이 없다");
check("c8_numbered", "C8 앱 등록 걸음에 번호가 붙는다(스타일을 실어 li 가 list-item)");
check("c9_unlisted_none", "★C9 길 목록에 원래 없는 앱(관리자가 등록한 앱)은 길 칸을 세우지 않는다(가짜 «못 읽음» 없음)");
check("c9_listed", "C9 길 목록에 있는 앱은 그 앱");
check("c9_failed_error", "C9 상태를 통째로 못 읽었을 때만 «못 읽음» 칸");
check("c10_dynamic", "C10 표에 없는 앱은 «그 밖에 연결할 수 있는 앱» 에 선다(길 목록의 앱은 다시 세우지 않는다 · 연결됨 표시)");
check("c10_fallback", "C10 상태를 못 읽으면 앱마다 상세로 가는 줄");
check("c10_search", "C10 찾기 칸이 그 밖의 앱에도 먹는다");
check("g1_closed", "G1 등록한 앱 — «앱 등록 보기 · 바꾸기 · 지우기» 가 접혀 서고, 펴기 전엔 조회하지 않는다");
check("g2_loaded", "G2 펴면 GET …/registration?app=notion 한 번 · 지금 등록(Client ID)이 보인다");
check("g3_impact", "G3 [등록 값 바꾸기] — 서버가 준 «다른 앱으로 바꾸면» 문장을 그대로 보인다");
check("g3_swap_btn", "G3 바꾸기 칸의 단추는 [바꾸기](등록 단추가 아니다) · 걸음 글도 «[바꾸기] 를 누릅니다»");
check("g3_post", "G3 채우면 POST /api/ui/org/connect/register {app, values} — 앞뒤 공백은 뗀다");
check("g3_reload", "G3 바꾼 뒤 다시 그린다");
check("g4_lines", "★G4 [등록 지우기] — 확인 창에 서버가 준 «지우면» 문장이 전부 있다");
check("g4_cancel", "★G4 [취소] 면 지우지 않는다(POST 0건 · 창 닫힘 · 다시 그리지 않음)");
check("g4_post", "G4 확인하면 POST /api/ui/org/connect/unregister {app}");
check("g4_reload", "G4 지운 뒤 다시 그린다(등록 칸이 다시 선다)");
check("g5_hidden", "★G5 can_edit_registration 이 false 이거나 없으면(매니지드 · 옛 서버) 칸이 없다");
check("g6_env", "G6 서버 설정의 앱이면 [등록 값 넣기]만 — 지울 것이 없다");
check("g7_relay", "G7 릴레이면 단추 없이 안내 한 줄");
check("g8_retry", "G8 조회 실패 → [다시 불러오기] 로 다시 조회해 그린다");
check("g9_no_null", "G9 등록한 뒤 칸들에 «null» · «undefined» 가 없다");
check("g10_register", "G10 등록 전 칸은 종전대로 [등록] · 등록한 뒤 칸이 섞이지 않는다");
check("g11_toasts", "G11 지운 결과마다 말이 다르다 — 지울 것이 없었음 · 서버 설정의 앱으로 계속 연결");
check("g12_stale", "★G12 칸을 편 뒤 그새 지워졌으면(다시 읽으니 등록 없음) 묻지도 보내지도 않고 다시 그린다");
if (fails) console.log(JSON.stringify({ dead: R.c1_dead, heads: R.heads, g11: R.g11_parts, error: R.error || null }));
console.log(fails ? `\n${fails}건 실패` : `\n${total}건 통과`);
process.exit(fails ? 1 : 0);
