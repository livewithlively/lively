#!/usr/bin/env node
// [외부 앱 연결] ▸ 깃랩 ▸ [토큰 넣기] — 저장할 때 확인한 결과에 따라 이어지는 화면 런타임 시험 (#6921).
//
// 사양(엣지 표 — 행마다 시나리오 하나):
//  T1 앱이 받았다(ok)          → 저장소 고르는 창이 이어서 열린다
//  T2 앱이 거절했다(rejected)  → 창이 안 열린다 · «토큰을 다시 입력해 주세요» · 알림에 «저장했습니다» 를 앞세우지 않는다
//  T3 못 물어봤다(unchecked)   → 창이 안 열린다 · «아직 확인하지 못했어요» · [다시 확인] · 확인 요청을 곧바로 또 보내지 않는다
//  T4 못 물어본 채 [저장소 선택] → «먼저 계정을 연결하세요» 가 아니라 확인이 안 끝났다고 말한다
//
// 왜 런타임인가: 규칙은 token-check.test.ts 가, 서버는 token-check.pg-test.mjs 가 본다. 여기는 저장 → 다시 그리기 → 다음 창의 접착부다.
//  (2026-12-28 QA) 못 물어본 토큰에도 저장소 창이 열려, 방금 토큰을 넣은 사람에게 «먼저 깃랩 계정을 연결하세요» 라고 했다.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BREATHE_URL, dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
import { livelyAlias } from "./app-ui-load.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 토큰 확인 화면 런타임 검증 미실행");
  process.exit(0);
}
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const bundle = execFileSync(ESBUILD, [
  "--bundle", "--format=iife", "--global-name=CN", "--platform=browser", "--log-level=error", ...livelyAlias(ROOT), "--loader=ts", "--sourcefile=entry.ts",
], {
  input: "export { state } from './web/lib/state.ts';\nexport { renderConnectApp } from './apps/builtin/connect/ui/detail.ts';\n",
  cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 27,
});

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<div id="toasts"></div><div id="host"></div>
<pre id="out">PENDING</pre>
<script>
  window.__calls = [];
  const realFetch = window.fetch.bind(window);
  window.__breathe = () => realFetch("${BREATHE_URL}").then((r) => r.text()).catch(() => '');
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  window.__next = 'ok'; window.__cred = null;
  const SAY = { ok: '시험 계정으로 연결됐어요.', rejected: '토큰이 거부됐어요.', unchecked: 'GitLab에 연결하지 못해 토큰을 아직 확인하지 못했어요.' };
  const check = () => (window.__cred ? window.__cred.meta.token_check : null);
  const bad = () => (check() && check().state !== 'ok' ? { state: check().state, message: check().message } : null);
  window.open = () => null;
  window.fetch = async (url, opts = {}) => {
    const u = String(url), method = (opts.method || 'GET').toUpperCase();
    window.__calls.push({ u, method, body: opts.body || null });
    if (u.indexOf('/api/ui/me/credential/verify') >= 0) {
      const s = check().state;
      return json({ supported: true, ok: s === 'ok' ? true : s === 'rejected' ? false : null, ...(s === 'ok' ? { token: 'accepted' } : s === 'rejected' ? { token: 'rejected' } : {}), message: SAY[s] });
    }
    if (method === 'POST' && u.indexOf('/api/ui/me/credential') >= 0) {
      window.__cred = { owner: 'member:me', kind: 'gitlab_pat', scope_key: '', has_secret: true, label: null,
        meta: { token_check: { state: window.__next, at: '2026-12-28T00:00:00Z', message: SAY[window.__next] } } };
      return json({ credential: window.__cred });
    }
    if (u.indexOf('/api/ui/me/credentials') >= 0) return json({ credentials: window.__cred ? [window.__cred] : [], encryption_ready: true });
    if (u.indexOf('/api/ui/me/oauth/connectors') >= 0) return json({ connectors: [] });
    if (u.indexOf('/api/ui/org/collectors') >= 0) return json({ collectors: [] });
    if (u.indexOf('/api/ui/org/gitlab/collect/options') >= 0) return json({ options: [], repos: [], can_register: true, can_collect: true });
    if (u.indexOf('/api/ui/org/gitlab/collect') >= 0) return json({ enabled: false, scope: {}, me_connected: !!window.__cred && !bad(), me_token_check: bad(), member: null, member_connected: null });
    if (u.indexOf('/api/ui/org/connect-status') >= 0) return json({ variant: 'selfhost', prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null,
      apps: [{ app: 'gitlab', label: '깃랩', app_ready: true, me_connected: !!window.__cred && !bad(), recommended: 0, blocked_before: [],
        routes: [{ kind: 'token', state: !window.__cred ? 'connect' : bad() ? 'reconnect' : 'set_scope', ...(bad() ? { token_check: bad().state, token_note: bad().message } : {}) }],
        can_register: true, can_edit_registration: false, connect_url: null, skill: 'liv-connect-gitlab', note: null }] });
    return json({});
  };
</script>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
(async function () {
  const R = {};
  const until = async (f, n = 200) => { for (let i = 0; i < n; i++) { const v = f(); if (v) return v; await window.__breathe(); } return null; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = document.getElementById('host');
  const btn = (root, text) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent.trim() === text);
  const picker = () => document.querySelector('.rc-picker');
  const verifies = () => window.__calls.filter((c) => c.u.indexOf('/credential/verify') >= 0).length;
  const card = () => (host.querySelector('.cn-rt-card') || {}).textContent || '';
  const put = async (next) => {
    document.querySelectorAll('.ov-back').forEach((x) => x.remove());
    document.getElementById('toasts').replaceChildren();
    window.__next = next; window.__cred = null; window.__calls = [];
    host.replaceChildren();
    await CN.renderConnectApp(host, 'gitlab');
    const go = await until(() => host.querySelector('.cn-rt-card') && btn(host.querySelector('.cn-rt-card'), '토큰 넣기'));
    if (!go) throw new Error('[토큰 넣기] 가 없다: ' + host.textContent.slice(0, 300));
    go.click();
    const inp = await until(() => document.querySelector('.ov-back input.secret-input'));
    inp.value = 'glpat-made-up'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    btn(inp.closest('.ov-back'), '저장').click();
    await until(() => window.__cred && !document.querySelector('.ov-back input.secret-input'));
    await until(() => (next === 'ok' ? picker() : /다시 입력해|확인하지 못했어요/.test(card())), 60);
    await sleep(300);
  };
  try {
    CN.state.me = { id: 'me', scopes: ['memory', 'admin'] };
    await put('ok');
    R.t1 = !!picker();
    await put('rejected');
    R.t2_picker = !picker();
    R.t2_card = /토큰을 다시 입력해 주세요/.test(card()) && !!btn(host, '토큰 다시 넣기');
    R.t2_toast = !/저장했습니다/.test(document.getElementById('toasts').textContent);
    await put('unchecked');
    R.t3_picker = !picker();
    R.t3_card = /아직 확인하지 못했어요/.test(card()) && !!btn(host, '다시 확인');
    R.t3_once = verifies() === 0;
    const pick = btn(host, '저장소 선택');
    if (pick) pick.click();
    const p = await until(() => picker() && !/불러오고 있어요/.test(picker().textContent) && picker());
    R.t4 = !!p && /아직 확인하지 못했어요/.test(p.textContent) && !/먼저/.test(p.textContent);
    R.said = p ? p.textContent.slice(0, 160) : null;
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script></body></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "connect-token-", virtualTimeBudget: 30000, timeoutMs: 60000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) console.error("페이지 예외:", R.error);
let fails = 0, total = 0;
const check = (k, why) => { total++; const ok = R[k] === true; console.log(`${ok ? "ok  " : "FAIL"}  ${k} — ${why}`); if (!ok) fails++; };
check("t1", "T1 앱이 받은 토큰 — 저장소 고르는 창이 이어서 열린다");
check("t2_picker", "★T2 거절된 토큰 — 저장소 창이 안 열린다");
check("t2_card", "★T2 거절된 토큰 — «토큰을 다시 입력해 주세요» 와 [토큰 다시 넣기]");
check("t2_toast", "★T2 거절된 토큰 — 알림이 «저장했습니다» 로 시작하지 않는다");
check("t3_picker", "★T3 못 물어본 토큰 — 저장소 창이 안 열린다");
check("t3_card", "★T3 못 물어본 토큰 — «아직 확인하지 못했어요» 와 [다시 확인]");
check("t3_once", "T3 못 물어본 토큰 — 저장하자마자 같은 확인을 또 보내지 않는다");
check("t4", "★T4 못 물어본 채 [저장소 선택] — «먼저 계정을 연결하세요» 라고 하지 않는다");
if (fails && R.said) console.log("창이 한 말:", R.said);
console.log(fails ? `\n${fails}건 실패` : `\n${total}건 통과`);
process.exit(fails ? 1 : 0);
