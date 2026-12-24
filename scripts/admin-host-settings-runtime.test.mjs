#!/usr/bin/env node
// 서버 주인만 여는 허용 목록 — 고칠 수 없는 배포(매니지드)에는 그 칸을 그리지 않는다 (#6677)
//
//  화면 셋: 직접 등록한 도구(환경변수 인증) · DB 데이터소스(내부 호스트 · 비밀번호 참조) · 외부 도구 서버(내부 호스트)
//  1 host_settings:true(자가호스팅) — 칸이 다 있다     2 false(매니지드) — 칸이 없고 대신 쓸 길을 말한다. 외부 호스트 목록은 남는다
//  3 값이 없으면(옛 서버) 종전 화면 그대로다           4 화면에 «null» 이 새지 않는다
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 서버 설정 화면 미실행"); process.exit(0); }
const entry = `export { state } from './web/core.js'; export { toolsEditor } from './web/admin-tools.js';
export { dbSourceEditor } from './web/admin-db-sources.js'; export { mcpEditor } from './web/admin-mcp-servers.js';`;
const bundle = execFileSync(path.join(ROOT, "node_modules/.bin/esbuild"),
  ["--bundle", "--format=iife", "--global-name=P", "--platform=browser", "--log-level=error", "--loader=ts", "--sourcefile=entry.ts"],
  { cwd: ROOT, input: entry, encoding: "utf8" });

const PAGE = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="d"></div><pre id="out">PENDING</pre>
<script>window.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });</script>
<script>${bundle}</script>
<script>
//  도구의 로그인 칸은 [도구 추가] 창의 탭 안에 있다(#6702) — 창을 띄워 탭을 모두 열어 본 글까지 함께 본다.
const tick = () => new Promise((r) => setTimeout(r, 0));
(async () => {
  const R = {}, d = document.getElementById('d');
  P.state.admin = P.state.admin || {};
  for (const [name, flag] of [['self', true], ['managed', false], ['old', undefined]]) {
    const data = { host_settings: flag, canEdit: true, tools: [], toolPolicy: { url_allowlist: ['a.example'], allowed_auth_envs: [] }, mcpServers: [], dbSources: [], envSources: [],
      runtimeConfig: { allowed_db_hosts: [], allowed_db_secret_refs: [], allowed_internal_hosts: [] }, meaning: { 'db-source': {} } };
    const seen = async (panel) => {
      Object.assign(P.state.admin, { toolSel: '__new__', dbSrcSel: '__new__' });
      d.replaceChildren(); P[panel](d, data); await tick();
      let t = d.textContent;
      const box = document.querySelector('.st-dbx');
      for (const b of box ? box.querySelectorAll('[role=tab]') : []) { b.click(); await tick(); t += ' ' + box.textContent; }
      if (panel === 'toolsEditor' && !box) throw new Error('도구 추가 창이 뜨지 않았다');
      for (const w of document.querySelectorAll('.st-back')) w.remove();
      return t;
    };
    const tools = await seen('toolsEditor'), db = await seen('dbSourceEditor'), mcp = await seen('mcpEditor');
    R[name] = { auth_envs: tools.includes('환경변수 이름'), env_mode: tools.includes('서버에 저장한 공용 값'), url_list: tools.includes('도구가 접속해도 되는 곳'), kind_mode: tools.includes('구성원 개인 계정'),
      db_lists: /allowed_db_hosts|allowed_db_secret_refs/.test(db), vault_hint: db.includes('안전 입력칸'), mcp_list: mcp.includes('연결해도 되는 내부 서버'), leak: /null|undefined/.test(tools + db + mcp) };
  }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})().catch((e) => { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; });
</script>`;

const { text, out } = readOut(await dumpDom(chrome, { html: PAGE, prefix: "host-settings-" }));
if (!text) { console.error(`FAIL  화면이 결과를 안 냈다 — ${out}`); process.exit(1); }
const R = JSON.parse(text);
const same = { auth_envs: true, env_mode: true, url_list: true, kind_mode: true, db_lists: true, vault_hint: false, mcp_list: true, leak: false };
const want = { self: same, managed: { auth_envs: false, env_mode: false, url_list: true, kind_mode: true, db_lists: false, vault_hint: true, mcp_list: false, leak: false }, old: same };
let bad = 0;
for (const k of Object.keys(want)) {
  const ok = JSON.stringify(R[k]) === JSON.stringify(want[k]);
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${k}${ok ? "" : ` — 기대 ${JSON.stringify(want[k])} / 실제 ${JSON.stringify(R[k] ?? R)}`}`);
}
process.exit(bad ? 1 : 0);
