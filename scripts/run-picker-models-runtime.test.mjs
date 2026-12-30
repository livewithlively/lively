// #5962 새 세션 줄의 모델 칸이 **고른 컴퓨터의 목록**을 보여 주나 — 실제 run-picker 를 헤드리스 크롬에 세워 본다.
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 종전 모델 칸은 서버 카탈로그(손으로 적는 표)만 그렸다. 이제 config 의
//   nodes[].models(노드 보고) · central.models(내 홈의 codex 캐시)가 있으면 그 컴퓨터의 목록을 그린다(lib/model-menu).
//  엣지 표
//   K1 목록을 보고한 노드(맥미니)      → 칸 = '' + 그 노드의 목록(6.2-sol 포함 · 카탈로그의 버전 없는 이름은 없음) · 골라진 것 = 그 계열의 가장 새 버전(#6830)
//   K2 거기서 6.2-sol 을 고르면         → 강도 칸 = 그 노드가 말한 강도 · 고른 값이 생성 바디(onChange)로 간다
//   K3 보고 없는 노드(구 번들)          → 카탈로그 그대로(중앙 목록이 새지 않는다) · 고른 버전은 계열로 남는다(#6830 — 버전은 그 컴퓨터가 정한다)
//   K4 중앙                             → 중앙 목록(central.models) · 거기 없는 버전을 골라 두었으면 같은 계열의 그 컴퓨터 버전 · 강도를 말하지 않은 모델은 그 계열의 강도
//   K5 구 게이트웨이(central · models 없음) → 카탈로그 그대로 · 강도도 그 계열의 것
//   E1 페이지 오류 없음
//  fail-first: cur() 가 메뉴를 안 입히면(종전) K1 · K2 · K4 가 빨강, K3 · K5 는 초록(대조군).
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
  const MAC = { codex: { models: ["gpt-6.2-sol", "gpt-6-sol"], efforts: { "gpt-6.2-sol": ["low", "ultra"], "gpt-6-sol": ALL } } };
  const CENTRAL = { codex: { models: ["gpt-6.1-sol", "gpt-6-luna"], efforts: { "gpt-6.1-sol": ALL } } };
  const NODES = [
    { id: "mac", name: "맥미니", online: true, mine: true, harnesses: ["codex"], connectedAt: 2, sessions: 1, models: MAC },
    { id: "old", name: "옛 PC", online: true, mine: true, harnesses: ["codex"], connectedAt: 1, sessions: 0 },
  ];
  let withCentral = true;
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (url) => {
    const u = new URL(url, location.href);
    if (u.pathname === "/api/ui/terminal/config") {
      return J({ harnesses: [CODEX], nodes: withCentral ? NODES : NODES.map(({ models, ...n }) => n), members: [], ...(withCentral ? { central: { models: CENTRAL } } : {}) });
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
    const p = RP.createRunPicker({ remember: false, onChange: (x) => picks.push(x) });
    host.append(p.el);
    for (let i = 0; i < 100 && host.querySelector(".v2-run-prov").disabled; i++) await sleep(20);
    const $ = (c) => host.querySelector(c);
    const choose = async (cls, v) => { const s = $(cls); s.value = v; s.dispatchEvent(new Event("change")); await sleep(30); };
    return { $, choose, picks };
  };
  try {
    let m = await mount();
    await m.choose(".v2-run-node", "mac");
    R.K1 = { node: m.$(".v2-run-node").value, models: opts(m.$(".v2-run-model")), now: m.$(".v2-run-model").value };
    await m.choose(".v2-run-model", "gpt-6.2-sol");
    const last = m.picks[m.picks.length - 1] || null;
    R.K2 = { efforts: opts(m.$(".v2-run-effort")), model: last && last.flags && last.flags["--model"], node: last && last.node };
    await m.choose(".v2-run-node", "old");
    R.K3 = { models: opts(m.$(".v2-run-model")), now: m.$(".v2-run-model").value };
    await m.choose(".v2-run-node", "central");
    R.K4 = { models: opts(m.$(".v2-run-model")), now: m.$(".v2-run-model").value };
    await m.choose(".v2-run-model", "gpt-6-luna");
    R.K4.efforts = opts(m.$(".v2-run-effort"));
    withCentral = false;
    m = await mount();
    await m.choose(".v2-run-node", "central");
    const centralOld = opts(m.$(".v2-run-model"));
    await m.choose(".v2-run-node", "mac");
    R.K5 = { central: centralOld, mac: opts(m.$(".v2-run-model")), now: m.$(".v2-run-model").value };
    await m.choose(".v2-run-model", "gpt-luna");
    R.K5.efforts = opts(m.$(".v2-run-effort"));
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
check(!!R.K1 && R.K1.node === "mac" && eq(R.K1.models, ["", "gpt-6.2-sol", "gpt-6-sol"]) && R.K1.now === "gpt-6.2-sol", "K1 목록을 보고한 노드 → 그 노드의 모델(6.2-sol) · 카탈로그의 버전 없는 이름은 없음 · 가장 새 버전이 골라져 있다", R.K1);
check(!!R.K2 && eq(R.K2.efforts, ["", "low", "ultra"]) && R.K2.model === "gpt-6.2-sol" && R.K2.node === "mac", "K2 6.2-sol 을 고르면 그 노드가 말한 강도 · 생성 바디에 실린다", R.K2);
check(!!R.K3 && eq(R.K3.models, ["", "gpt-sol", "gpt-luna"]) && R.K3.now === "gpt-sol", "K3 보고 없는 노드 → 카탈로그 그대로(중앙 목록이 새지 않는다) · 고른 6.2-sol 은 그 계열로", R.K3);
check(!!R.K4 && eq(R.K4.models, ["", "gpt-6.1-sol", "gpt-6-luna"]) && R.K4.now === "gpt-6.1-sol" && eq(R.K4.efforts, ["", "low", "medium", "high", "xhigh", "max"]), "K4 중앙 → 내 홈의 codex 목록 · 같은 계열의 그 컴퓨터 버전 · 목록이 강도를 말하지 않은 모델은 그 계열의 강도", R.K4);
check(!!R.K5 && eq(R.K5.central, ["", "gpt-sol", "gpt-luna"]) && eq(R.K5.mac, ["", "gpt-sol", "gpt-luna"]) && R.K5.now === "gpt-sol" && eq(R.K5.efforts, ["", "low", "medium", "high", "xhigh", "max"]), "K5 구 게이트웨이(목록 없음) → 카탈로그 그대로 · 강도는 그 계열의 것", R.K5);
check(Array.isArray(R.pageErrors) && R.pageErrors.length === 0, "E1 페이지 오류 없음", R.pageErrors);
console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\nrun-picker-models: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
