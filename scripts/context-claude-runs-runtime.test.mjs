#!/usr/bin/env node
// [수집 · 증류 ▸ 수집기 설정 ▸ Claude 커넥터 수집] «수집 방식» 칸 런타임 시험 (#6533).
//
// 사양(엣지 표 — 행마다 시나리오 하나):
//  U1 지금 값이 눌린 채로 선다 · 무엇이 다른지 한 줄로 말한다 · 다른 값을 누르면 {runner} 만 보내고 다시 읽는다
//  U2 지금 값을 다시 누르면 보내지 않는다      U3 직접 부를 자리가 없는 서버 — «직접 부르기» 를 고를 수 없고 까닭을 말한다
//  U4 옛 서버(runner 칸 없음) — 칸이 없다 · 다른 칸은 그대로 선다      U5 저장이 실패하면 까닭을 알리고 지금 값으로 다시 선다
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 수집 방식 칸 런타임 검증 미실행"); process.exit(0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const bundle = execFileSync(ESBUILD, ["--bundle", "--format=iife", "--global-name=CR", "--platform=browser", "--log-level=error", "--loader=ts", "--sourcefile=entry.ts"], {
  input: "export { state } from './web/lib/state.ts';\nexport { renderClaudeRunsScreen } from './web/context-claude-runs.ts';\n", cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 27,
});
const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="toasts"></div><div id="h"></div><pre id="out">PENDING</pre>
<script>
  window.__posts = []; window.__runner = { value: 'model', can_direct: true }; window.__fail = false;
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.indexOf('/api/ui/collect/session-policy') >= 0) { const b = JSON.parse(opts.body); window.__posts.push(b); if (window.__fail) return json({ error: '권한이 없습니다' }, 403); window.__runner = { ...window.__runner, value: b.runner }; return json({ ok: true, runner: b.runner }); }
    if (u.indexOf('/api/ui/collect/claude-run-stats') >= 0) return json({ policy: { max_mb: 1024, request_mb: 640, source: 'default' }, stats: { runs: 0, finished: 0 }, recent: [], ...(window.__runner ? { runner: window.__runner } : {}) });
    return json({});
  };
</script><script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
(async () => {
  const R = {}, h = document.getElementById('h'); CR.state.me = { userId: 'me', scopes: ['admin'] };
  const until = async (f) => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return null; };
  const card = () => Array.from(h.querySelectorAll('section')).find((x) => x.querySelector('h4')?.textContent === '수집 방식') || null;
  const btn = (t) => Array.from(card()?.querySelectorAll('button') ?? []).find((b) => b.textContent === t);
  const face = () => ({ on: Array.from(card().querySelectorAll('button[aria-pressed="true"]')).map((b) => b.textContent), text: card().textContent });
  const draw = async () => { await CR.renderClaudeRunsScreen(h); };
  await draw(); R.u1a = face();
  btn('모델이 부르기').click(); R.u2 = window.__posts.length;
  btn('직접 부르기').click(); await until(() => card() && btn('직접 부르기')?.getAttribute('aria-pressed') === 'true'); R.u1b = face(); R.u1posts = JSON.stringify(window.__posts);
  window.__fail = true; btn('모델이 부르기').click(); await until(() => window.__posts.length === 2); await until(() => document.getElementById('toasts').textContent.includes('권한이 없습니다') || document.body.textContent.includes('권한이 없습니다'));
  await until(() => card() && !btn('모델이 부르기').disabled); R.u5 = { ...face(), toast: document.body.textContent.includes('바꾸지 못했습니다 — 권한이 없습니다') };
  window.__fail = false; window.__runner = { value: 'model', can_direct: false }; await draw(); R.u3 = { ...face(), disabled: btn('직접 부르기').disabled };
  window.__runner = null; await draw(); R.u4 = { card: !!card(), size: h.textContent.includes('수집 세션 크기') };
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})().catch((e) => { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; });
</script></body></html>`;
const res = readOut(await dumpDom(chrome, { html: PAGE, prefix: "claude-runs-" }));
if (res.text == null) { console.error(`FAIL  화면이 결과를 내지 않았다 — ${res.out}`); process.exit(1); }
const R = JSON.parse(res.text);
let pass = 0, fail = 0;
const check = (c, m) => { if (c) { pass++; console.log(`ok  ${m}`); } else { fail++; console.error(`FAIL  ${m} — ${JSON.stringify(R)}`); } };
if (R.error) { console.error("FAIL  화면이 던졌다 — " + R.error); process.exit(1); }
const J = JSON.stringify;
check(J(R.u1a.on) === J(["모델이 부르기"]) && /사용 한도를 쓰고, 한도에 걸리면 수집이 멈춥니다/.test(R.u1a.text), "U1 지금 값(모델이 부르기)과 그 뜻");
check(R.u2 === 0, "U2 지금 값을 다시 누르면 보내지 않는다");
check(R.u1posts === J([{ runner: "direct" }]) && J(R.u1b.on) === J(["직접 부르기"]) && /읽는 데 Claude 사용 한도를 쓰지 않습니다/.test(R.u1b.text), "U1 ★ 직접 부르기로 바꾸면 runner 만 보내고 다시 읽어 그 값으로 선다");
check(J(R.u5.on) === J(["직접 부르기"]) && R.u5.toast, "U5 저장이 실패하면 까닭을 알리고 지금 값 그대로 선다");
check(R.u3.disabled === true && /직접 부르기를 돌릴 자리가 없어 고를 수 없습니다/.test(R.u3.text), "U3 자리가 없는 서버 — 고를 수 없고 까닭을 말한다");
check(R.u4.card === false && R.u4.size === true, "U4 옛 서버 — 칸이 없고 다른 칸은 그대로");
console.log(`\ncontext-claude-runs-runtime: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
