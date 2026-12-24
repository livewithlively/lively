#!/usr/bin/env node
// 전체 설정 ▸ 서버 ▸ [에이전트 실행](web/admin-agent-jobs.ts, #6830) — 실제 브라우저에서 그리고 눌러 본다.
//  이게 틀리면: 서버 주인이 동시 실행 수를 바꾸지 못하거나, 바꿨다고 말하고 저장하지 않거나, 매니지드 고객에게 바꿀 수 없는 칸이 보인다.
//  1 지금 값 셋이 보인다 · 고친 것이 없으면 저장 줄이 없다   2 저장하면 고친 칸만 보내고 다시 읽는다   3 «전체» 보다 큰 값 · 빈칸 · 소수 · 범위 밖은 보내지 않고 까닭을 말한다
//  4 기본값으로 — 정해 둔 것이 있을 때만 서고, 셋을 비운다(적던 것도 버린다)   5 메모리 합을 고치는 대로 말한다   6 에이전트가 꺼진 서버면 먼저 그렇게 말한다   7 관리자가 아니면 읽기만 한다
//  8 저장이 거절되면 서버의 문장을 보이고 적던 값을 지우지 않는다   9 매니지드에서는 칸이 없다(관리 화면을 모두 연 워크스페이스에서도)   10 저장한 뒤 새 상태가 오는 사이에 또 고친 값은 남는다
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 에이전트 실행 화면 미실행"); process.exit(0); }
const entry = `export { state } from './web/core.js'; export { agentJobsSection } from './web/admin-agent-jobs.js'; export { sectionHidden } from './web/admin-shell.js';`;
const bundle = execFileSync(path.join(ROOT, "node_modules/.bin/esbuild"), ["--bundle", "--format=iife", "--global-name=P", "--platform=browser", "--log-level=error", "--loader=ts", "--sourcefile=entry.ts"], { cwd: ROOT, input: entry, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/<\/script>/g, "<\\/script>");

const PAGE = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="d"></div><pre id="out">PENDING</pre>
<script>
const D = { max_running: 5, max_running_per_member: 2, max_running_per_service_seat: 5 }, R0 = { max_running: [1, 20], max_running_per_member: [1, 20], max_running_per_service_seat: [1, 20] };
let row = {}, sent = [], fail = null, held = null, surface = { available: true, unavailable: null };
const J = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
window.fetch = async (u, o) => {
  if (!String(u).includes('/api/ui/agent-job-limits')) return J({});
  if (o && o.method === 'POST') { const b = JSON.parse(o.body); sent.push(b); if (fail) return J({ error: fail }, 403); for (const k in b) { if (b[k] === null) delete row[k]; else row[k] = b[k]; } return J({ ok: true }); }
  const now = J({ policy: { ...D, ...row, memory_max_mb: 3072 }, workspace_setting: { ...row }, defaults: D, range: R0, surface });
  if (held) await held; return now;
};
</script><script>${bundle}</script><script>
(async () => { try {
  const R = {}, d = document.getElementById('d'), until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); }, rest = () => new Promise((r) => setTimeout(r, 60));
  const open = async (o = {}) => { sent = []; document.getElementById('toasts').textContent = ''; await P.agentJobsSection(d, { canEdit: true, host_settings: true, ...o }); };
  const box = (k) => d.querySelector('[data-part="' + k + '"] input'), vals = () => Object.keys(D).map((k) => box(k).value), type = (k, v) => { box(k).value = v; box(k).dispatchEvent(new Event('input', { bubbles: true })); };
  const btn = (t) => [...d.querySelectorAll('button')].find((b) => b.textContent === t && !b.closest('[hidden]')), said = () => document.getElementById('toasts').textContent, text = () => d.textContent;
  const bar = () => { const b = d.querySelector('.st-svb'); return !!b && !b.hidden; };
  await open(); R.r1 = [vals(), bar(), !!btn('기본값으로'), text().includes('15GB'), d.querySelectorAll('h3').length];
  type('max_running', '8'); const mem = text().includes('24GB'); R.r5 = [mem, bar()]; btn('저장').click(); await until(() => btn('기본값으로')); R.r2 = [sent, vals(), bar(), said().includes('저장했습니다')];
  sent = []; const no = [];
  for (const [k, v] of [['max_running_per_member', '9'], ['max_running_per_member', ''], ['max_running_per_member', '0'], ['max_running_per_member', '2.5'], ['max_running', '21']]) { document.getElementById('toasts').textContent = ''; type(k, v); btn('저장').click(); await rest(); no.push(bar() && box(k).value === v && said().length > 5); type('max_running_per_member', '2'); }
  type('max_running', '8'); R.r3 = [no, sent.length, bar()];
  type('max_running', '9'); btn('기본값으로').click(); await until(() => !btn('기본값으로')); R.r4 = [sent, vals(), bar()];
  surface = { available: false, unavailable: '서버의 .env 에 LIVELY_AGENT_JOBS 를 적으세요' }; await open(); R.r6 = [text().includes('아직 에이전트가 돌지 않습니다'), text().includes('LIVELY_AGENT_JOBS')]; surface = { available: true, unavailable: null };
  row = { max_running: 7 }; await open({ canEdit: false }); R.r7 = [Object.keys(D).every((k) => box(k).disabled), !!btn('기본값으로'), bar()]; row = {};
  await open(); fail = '지금은 저장할 수 없습니다'; type('max_running', '7'); btn('저장').click(); await until(() => said().includes(fail)); R.r8 = [said().includes(fail), box('max_running').value, bar()]; fail = null;
  await open(); let go; type('max_running', '6'); held = new Promise((r) => { go = r; }); btn('저장').click(); await until(() => !bar()); type('max_running', '4'); go(); held = null; await rest(); R.r10 = [box('max_running').value, bar(), sent];
  P.state.me = { ui_profile: 'full', ui_mode: 'v2' }; const hid = (h, e = true) => P.sectionHidden('agent-jobs', { canEdit: e, host_settings: h }); R.r9 = [hid(true), hid(false), hid(undefined), hid(true, false)]; P.state.me = { ui_profile: 'personal', ui_mode: 'v2' }; R.r9.push(hid(true));
  R.leak = /null|undefined|NaN/.test(text());
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
} catch (e) { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; } })();
</script>`;

const { text, out } = readOut(await dumpDom(chrome, { html: PAGE, prefix: "agent-jobs-" }));
if (!text) { console.error(`FAIL  화면이 결과를 안 냈다 — ${out}`); process.exit(1); }
const R = JSON.parse(text), NUL = { max_running: null, max_running_per_member: null, max_running_per_service_seat: null };
const want = {
  r1: [["5", "2", "5"], false, false, true, 1], r5: [true, true], r2: [[{ max_running: 8 }], ["8", "2", "5"], false, true], r3: [[true, true, true, true, true], 0, false], r4: [[NUL], ["5", "2", "5"], false],
  r6: [true, true], r7: [true, false, false], r8: [true, "7", true], r10: ["4", true, [{ max_running: 6 }]], r9: [false, true, false, true, true], leak: false,
};
let bad = 0;
if (R.error) { console.error(`FAIL  ${R.error}`); bad++; }
for (const k of Object.keys(want)) { const ok = JSON.stringify(R[k]) === JSON.stringify(want[k]); if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"}  ${k}${ok ? "" : ` — 기대 ${JSON.stringify(want[k])} / 실제 ${JSON.stringify(R[k])}`}`); }
process.exit(bad ? 1 : 0);
