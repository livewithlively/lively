#!/usr/bin/env node
// 서버 주인만 여는 허용 목록 — 고칠 수 없는 배포(매니지드)에는 그 칸을 그리지 않는다 (#6677)
//
//  화면 셋: 사내 API 도구(환경변수 인증) · DB 데이터소스(내부 호스트 · 비밀번호 참조) · 외부 도구 서버(내부 호스트)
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
try {
  const R = {}, d = document.getElementById('d');
  P.state.admin = Object.assign(P.state.admin || {}, { toolSel: '__new__', dbSrcSel: '__new__', mcpSel: '__new__' });
  for (const [name, flag] of [['self', true], ['managed', false], ['old', undefined]]) {
    const data = { host_settings: flag, canEdit: true, tools: [], toolPolicy: { url_allowlist: ['a.example'], allowed_auth_envs: [] }, mcpServers: [], dbSources: [], envSources: [],
      runtimeConfig: { allowed_db_hosts: [], allowed_db_secret_refs: [], allowed_internal_hosts: [] }, meaning: { 'db-source': {} } };
    const seen = (panel) => { d.replaceChildren(); P[panel](d, data); return d.textContent; };
    const tools = seen('toolsEditor'), db = seen('dbSourceEditor'), mcp = seen('mcpEditor');
    R[name] = { auth_envs: tools.includes('allowed_auth_envs'), env_mode: tools.includes('조직 공용 (환경변수)'), url_list: tools.includes('url_allowlist'), kind_mode: tools.includes('구성원 개인 자격'),
      db_lists: /allowed_db_hosts|allowed_db_secret_refs/.test(db), vault_hint: db.includes('안전 입력칸'), mcp_list: mcp.includes('allowed_internal_hosts'), leak: /null|undefined/.test(tools + db + mcp) };
  }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
} catch (e) { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; }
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
