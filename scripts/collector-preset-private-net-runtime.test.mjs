#!/usr/bin/env node
// [설정 ▸ 수집 방식] — «사내망 주소 허용» 은 그 배포에서 켤 수 있을 때만 보인다 (#6677)
//
//  1 켤 수 있는 배포(자가호스팅) — 체크박스가 HTTP · RSS 폼에 하나씩 보이고, 켠 값이 그대로 저장된다
//  2 켤 수 없는 배포(매니지드) — 체크박스가 없고 까닭을 말한다. 이미 켜진 방식을 열어 저장하면 끈 값으로 나간다
//  3 매니지드는 변환 코드가 미리보기에서 안 돈다고 말하고, 자가호스팅은 그 말을 하지 않는다
//  4 서버가 값을 안 주면(옛 서버) 종전 화면 그대로다 · 화면에 «null» 이 새지 않는다
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 수집 방식 화면 미실행"); process.exit(0); }
const bundle = execFileSync(path.join(ROOT, "node_modules/.bin/esbuild"), [
  path.join(ROOT, "web/admin-collector-presets.ts"), "--bundle", "--format=iife", "--global-name=CP", "--platform=browser", "--log-level=error",
], { encoding: "utf8" });

const PAGE = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="d"></div><pre id="out">PENDING</pre>
<script>
  window.__flag = undefined; window.__posts = [];
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const preset = { id: 1, key: 'intra', label: '사내 공지', driver: 'http', enabled: true, builtin: false,
    driverConfig: { url: 'http://10.0.0.5/x', map: { external_id: '$.id' }, allowPrivateNetwork: true } };
  window.fetch = async (url, o = {}) => {
    if ((o.method || 'GET') === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ preset }); }
    return json({ collectors: [], presets: [preset], canEdit: true, private_network: window.__flag });
  };
</script>
<script>${bundle}</script>
<script>
(async () => {
  const R = {};
  const until = async (f) => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return null; };
  const button = (t) => [...document.querySelectorAll('#d button')].find((b) => b.textContent.trim() === t);
  for (const [name, flag] of [['self', true], ['managed', false], ['old', undefined]]) {
    window.__flag = flag; window.__posts = [];
    const d = document.getElementById('d');
    await CP.collectorPresetEditor(d);
    if (button('설정 열기')) button('설정 열기').click();
    const save = await until(() => button('저장'));
    const text = d.textContent;
    R[name] = { boxes: (text.match(/사내망 주소 허용/g) || []).length, publicOnly: text.includes('인터넷에서 열리는 주소만'),
      previewNote: text.includes('미리보기에서는 실행되지 않습니다'), leak: /null|undefined/.test(text) };
    save.click();
    await until(() => window.__posts.length);
    R[name].saved = window.__posts[0] && window.__posts[0].driver_config.allowPrivateNetwork;
    await until(() => button('설정 열기'));
  }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})().catch((e) => { document.getElementById('out').textContent = JSON.stringify({ error: String(e && e.stack || e) }) + 'ENDRESULT'; });
</script>`;

const { text, out } = readOut(await dumpDom(chrome, { html: PAGE, prefix: "collector-preset-" }));
if (!text) { console.error(`FAIL  화면이 결과를 안 냈다 — ${out}`); process.exit(1); }
const R = JSON.parse(text);
const same = { boxes: 2, publicOnly: false, previewNote: false, leak: false, saved: true };
const want = { self: same, managed: { boxes: 0, publicOnly: true, previewNote: true, leak: false, saved: false }, old: same };
let bad = 0;
for (const k of Object.keys(want)) {
  const ok = JSON.stringify(R[k]) === JSON.stringify(want[k]);
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${k}${ok ? "" : ` — 기대 ${JSON.stringify(want[k])} / 실제 ${JSON.stringify(R[k] ?? R)}`}`);
}
process.exit(bad ? 1 : 0);
