// #6830 버전 없는 모델 이름을 다루는 두 화면 — «내 컴퓨터에서 작업»(명령 만들기)과 증류기 · 관리기의 AI 고르기. 실제 모듈을 헤드리스 크롬에 세워 본다.
//
//  카탈로그의 모델 이름에는 버전이 없다(gpt-sol). 라이블리가 여는 세션은 서버가 그 컴퓨터의 버전으로 바꿔 주지만, «내 컴퓨터에서 작업» 이 만드는 명령은
//   사람이 자기 터미널에 붙여 넣는다 — 이름이 그 컴퓨터의 AI 에 그대로 넘어가므로, 버전 없는 이름이 섞이면 그 AI 가 거절한다.
//  엣지 표
//   L1 내 컴퓨터가 목록을 알렸다      → Codex 칸은 그 목록 · 고른 것이 명령에 실린다
//   L2 프로젝트 기본값이 버전 없는 이름 → 그 목록의 가장 새 버전으로 골라지고 명령에 실린다
//   L3 알려진 목록이 없다             → Codex 는 «기본» 뿐이고, 기본값이 gpt-sol 이어도 명령에 모델이 없다
//   L4 Claude 는 이름을 스스로 푼다   → 카탈로그의 별칭 그대로
//   L5 남이 함께 쓰라고 둔 컴퓨터가 알린 목록 → 쓰지 않는다(다른 계정이다). L1 ~ L3 의 장면에 늘 두 대가 있다(옛 게이트웨이는 mine 을 주지 않는다)
//   D1 버전까지 적어 저장한 증류기     → 그 값이 고른 채 보이고, 저장하면 그대로다
//   D2 버전 없는 이름                  → 그대로 · D3 모르는 이름 → «자동» · D4 AI 를 바꾸면 모델을 비운다
//   E1 페이지 오류 없음
import path from "node:path";
import { buildSync } from "esbuild";
import { livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 모델 칸 런타임 검증 미실행"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { openLocalWorkModal } from './web/projects/detail-local-work.ts'; export { runConfig } from './apps/builtin/distill/ui/run-config.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "MF", write: false, platform: "browser", target: "es2020", logLevel: "silent", alias: livelyNames(ROOT),
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const SRC = document.getElementById("rpsrc").textContent;
  const model = (choices) => ({ name: "--model", label: "모델", type: "select", choices }), effort = { name: "--effort", label: "추론강도", type: "select", choices: ["", "low", "medium", "high"] };
  const harnesses = [
    { key: "claude", label: "Claude Code", bin: "claude", flags: [model(["", "opus", "sonnet"]), effort] },
    { key: "codex", label: "Codex", bin: "codex", flags: [model(["", "gpt-sol", "gpt-luna"]), effort] },
  ];
  let mine = true;
  const theirs = [{ id: "imac", name: "남의 iMac", mine: false, shared: true }, { id: "office", name: "사무실 PC", shared: true }].map((n) => ({ ...n, models: { codex: { models: ["gpt-9-sol", "gpt-9-nova"], efforts: {} } } }));
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (url) => {
    const u = new URL(url, location.href);
    if (u.pathname === "/api/ui/terminal/config") return J({ harnesses, nodes: [...theirs, { id: "old", name: "옛 PC" }, ...(mine ? [{ id: "mac", name: "맥미니", mine: true, shared: true, models: { codex: { models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"], efforts: {} } } }] : [])] });
    return J({});
  };
  localStorage.setItem("lively_ui_token", "t");
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const MF = (new Function(SRC + "\n;return MF;"))();
  const opts = (s) => [...s.options].map((o) => o.value);
  const local = async (o, pick) => {
    document.querySelectorAll(".ov-back, .ov-box").forEach((x) => x.remove());
    MF.openLocalWorkModal(7, { name: "시험", repos: [] }, o); await sleep(120);
    const form = [...document.querySelectorAll(".lw")].at(-1), sel = form.querySelectorAll("select")[1];
    if (pick) { sel.value = pick; sel.dispatchEvent(new Event("change")); await sleep(20); }
    return { models: opts(sel), now: sel.value, cmd: form.querySelector("code").textContent };
  };
  const duty = async (cur, to) => {
    const c = MF.runConfig(cur, ""); document.body.append(c.harnessSel, c.modelSel, c.effortSel); await sleep(80);
    if (to) { c.harnessSel.value = to; c.harnessSel.dispatchEvent(new Event("change")); }
    return { models: opts(c.modelSel), value: c.value() };
  };
  try {
    R.L1 = await local({ harness: "codex" }, "gpt-6-luna");
    R.L2 = await local({ harness: "codex", model: "gpt-sol" });
    R.L4 = await local({ harness: "claude", model: "opus" });
    mine = false;
    R.L3 = await local({ harness: "codex", model: "gpt-sol" });
    R.D1 = await duty({ harness: "codex", model: "gpt-6.2-sol", effort: "high" });
    R.D2 = await duty({ harness: "codex", model: "gpt-luna", effort: null });
    R.D3 = await duty({ harness: "codex", model: "gpt-4-nope", effort: null });
    R.D4 = await duty({ harness: "codex", model: "gpt-6.2-sol", effort: "high" }, "claude");
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const PAGE = `<!doctype html><html><meta charset="utf-8"><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="rpsrc">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: PAGE, prefix: "model-forms-", virtualTimeBudget: 30000, serve: true, timeoutMs: 30000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 1500)); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (n, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — 실제 ${JSON.stringify(got)} · 기대 ${JSON.stringify(want)}`); } };
for (const k of ["err", "fatal"]) if (R[k]) { fail++; console.error(`FAIL  장면이 던졌다(${k}) — ${R[k].split("\n")[0]}`); }
const mac = ["", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"], line = ["", "gpt-sol", "gpt-luna"];
check("L1 Codex 칸은 내 컴퓨터가 알린 목록이고, 고른 것이 명령에 실린다", R.L1, { models: mac, now: "gpt-6-luna", cmd: "lively run 7 --harness codex --model gpt-6-luna" });
check("L2 ★ 버전 없는 기본값은 그 목록의 가장 새 버전으로 실린다", R.L2, { models: mac, now: "gpt-6.2-sol", cmd: "lively run 7 --harness codex --model gpt-6.2-sol" });
check("L3 · L5 ★ 내 컴퓨터가 알린 목록이 없으면 버전 없는 이름을 명령에 싣지 않는다", R.L3, { models: [""], now: "", cmd: "lively run 7 --harness codex" });
check("L4 Claude 는 별칭 그대로", R.L4, { models: ["", "opus", "sonnet"], now: "opus", cmd: "lively run 7 --harness claude --model opus" });
check("D1 ★ 버전까지 적어 저장한 것도 고른 채 보이고 그대로 저장된다", R.D1, { models: [...line, "gpt-6.2-sol"], value: { harness: "codex", model: "gpt-6.2-sol", effort: "high" } });
check("D2 버전 없는 이름", R.D2, { models: line, value: { harness: "codex", model: "gpt-luna", effort: null } });
check("D3 그 AI 가 모르는 이름은 «자동»", R.D3, { models: line, value: { harness: "codex", model: null, effort: null } });
check("D4 AI 를 바꾸면 모델과 강도를 비운다", R.D4, { models: ["", "opus", "sonnet"], value: { harness: "claude", model: null, effort: null } });
check("E1 페이지 오류 없음", R.pageErrors, []);
console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\nmodel-forms: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
