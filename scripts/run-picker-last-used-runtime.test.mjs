// #6336 새 세션 피커 실제 DOM: 회원별 서버 기억, 하네스 분리, 선택 우선, 미실행/실패 제외, 모델별 fallback.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 모델 칸 런타임 검증 미실행"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { createRunPicker } from './web/v2/run-picker.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "RP", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const SRC = document.getElementById("rpsrc").textContent;
  const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
  const CODEX = {
    key: "codex", label: "Codex", bin: "codex", provider: { id: "openai", label: "OpenAI" },
    flags: [
      { name: "--model", label: "모델", type: "select", choices: ["", "gpt-sol", "gpt-luna"], default: "gpt-sol" },
      { name: "--effort", label: "추론강도", type: "select", choices: ["", "low", "medium", "high", "xhigh", "max", "ultra"], default: "medium" },
    ],
    effortsByModel: { "gpt-sol": ALL, "gpt-luna": ALL.slice(0, 5) },
  };
  const MAC = { codex: { models: ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol"], efforts: { "gpt-6.2-sol": ["low", "ultra"], "gpt-6.1-terra": ALL, "gpt-6-sol": ALL } } };
  const CENTRAL = { codex: { models: ["gpt-6.1-sol"], efforts: { "gpt-6.1-sol": ALL } } };
  const NODES = [
    { id: "mac", name: "맥미니", online: true, mine: true, harnesses: ["codex"], connectedAt: 2, sessions: 1, models: MAC },
    { id: "old", name: "옛 PC", online: true, mine: true, harnesses: ["codex"], connectedAt: 1, sessions: 0 },
  ];
  const CLAUDE = { key: 'claude', label: 'Claude', flags: [
    { name: '--model', choices: ['', 'opus', 'sonnet'], default: 'opus' },
    { name: '--effort', choices: ['', 'low', 'high'], default: 'high' },
  ] };
  for (const n of NODES) n.harnesses.push('claude');
  let used = { codex: { '--model': 'gpt-6.2-sol', '--effort': 'ultra' }, claude: { '--model': 'sonnet', '--effort': 'low' } };
  let writes = 0;
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (url, options) => {
    if (options?.method && options.method !== "GET") writes++;
    const u = new URL(url, location.href);
    if (u.pathname === "/api/ui/terminal/config") {
      return J({ harnesses: [CODEX, CLAUDE], nodes: NODES, members: [], central: { models: CENTRAL }, lastUsedModels: used });
    }
    return J({});
  };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

  const opts = (s) => [...s.options].map((o) => o.value);
  const mount = async () => {
    document.getElementById("host")?.remove();
    const host = document.createElement("div"); host.id = "host"; document.body.append(host);
    const RP = (new Function(SRC + "\n;return RP;"))();   // 모듈 캐시(config)를 장면마다 새로
    const picks = [];
    const p = RP.createRunPicker({ remember: true, onChange: (x) => picks.push(x) });
    host.append(p.el);
    for (let i = 0; i < 100 && host.querySelector(".v2-run-prov").disabled; i++) await sleep(20);
    const $ = (c) => host.querySelector(c);
    const choose = async (cls, v) => { const s = $(cls); s.value = v; s.dispatchEvent(new Event("change")); await sleep(30); };
    return { $, choose, picks, value: p.value };
  };
  const values = (m) => [m.$('.v2-run-model').value, m.$('.v2-run-effort').value];
  localStorage.setItem('lively_term_create_prefs', JSON.stringify({ harness: 'codex', flags: { '--model': 'gpt-6-luna', '--effort': 'max' } }));
  try {
    let m = await mount();
    R.successfulLaunch = values(m);
    await m.choose('.v2-run-prov', 'claude');
    R.separateClaude = values(m);
    await m.choose('.v2-run-prov', 'codex');
    R.separateCodex = values(m);
    await m.choose('.v2-run-model', 'gpt-6-sol');
    await m.choose('.v2-run-effort', 'high');
    await m.choose('.v2-run-prov', 'claude');
    await m.choose('.v2-run-prov', 'codex');
    R.currentSelection = values(m);
    // 아직 실행하지 않은 선택 또는 생성 실패는 서버의 사용값을 갱신하지 않는다.
    m = await mount();
    R.selectionAndFailedLaunch = values(m);
    used.codex = { '--model': 'gpt-6-sol', '--effort': 'xhigh' }; // 성공한 런타임 전환을 서버가 보고
    m = await mount();
    R.successfulSwitch = values(m);
    await m.choose('.v2-run-model', '');
    await m.choose('.v2-run-effort', '');
    await m.choose('.v2-run-prov', 'claude');
    await m.choose('.v2-run-prov', 'codex');
    R.explicitEmpty = values(m);
    used = {};
    m = await mount();
    R.noMemory = values(m);
    used = { codex: { '--model': 'missing-model', '--effort': 'medium' } };
    m = await mount();
    R.unavailable = values(m);
    used = { codex: { '--model': 'gpt-5.6-terra', '--effort': 'high' } };   // 회사가 없앤 버전 — 기본값이 아니라 같은 계열로 간다(#6830)
    m = await mount();
    R.retired = values(m);
    used = { codex: { '--model': 'gpt-6.2-sol', '--effort': 'max' } };
    m = await mount();
    R.unsupportedEffort = values(m);
    await m.choose('.v2-run-node', 'old');
    R.otherComputer = values(m);
    R.writes = writes;
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><meta charset="utf-8"><style>html,body{margin:0}</style><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="rpsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, prefix: "run-picker-models-", virtualTimeBudget: 30000, serve: true, timeoutMs: 30000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${JSON.stringify(got)}`); } };
for (const k of ["err", "fatal"]) if (R[k]) { fail++; console.error(`FAIL  장면이 던졌다(${k}) — ${R[k].split("\n")[0]}`); }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const [key, expected] of Object.entries({
  successfulLaunch: ['gpt-6.2-sol', 'ultra'], separateClaude: ['sonnet', 'low'], separateCodex: ['gpt-6.2-sol', 'ultra'],
  currentSelection: ['gpt-6-sol', 'high'], selectionAndFailedLaunch: ['gpt-6.2-sol', 'ultra'],
  successfulSwitch: ['gpt-6-sol', 'xhigh'], explicitEmpty: ['', ''], noMemory: ['gpt-6.2-sol', ''],
  unavailable: ['gpt-6.2-sol', ''], retired: ['gpt-6.1-terra', 'high'], unsupportedEffort: ['gpt-6.2-sol', ''], otherComputer: ['gpt-sol', 'max'],
})) check(eq(R[key], expected), key, R[key]);
check(R.writes === 0, '단순 선택은 서버에 쓰지 않는다', R.writes);
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음", R.pageErrors);
console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\nrun-picker-models: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
