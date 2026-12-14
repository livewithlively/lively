#!/usr/bin/env node
// 대화창의 글은 칸 폭에서 꺾이고, 줄을 못 바꾸는 것(코드 · 표)만 제 덩이에서 가로로 굴린다 (#6240, 2026-12-15, 런타임 — 헤드리스 크롬).
//
//  신고(상민님 2026-12-14): «대화창에서 가로가 짤려서 안보여» · «pc, 모바일 다그럼» · «표같은건 어쩔수없다해도 글은 잘리지말자..
//   그리고 어쩔수없이잘려도 가로스크롤로보이게해야지».
//  원인: 가로 flex(.sc-chat) 안의 대화창 틀(.livc-wrap)이 min-width:auto(= 내용 폭)였다. 줄을 안 바꾸는 것(코드 블록 · tui 표 줄 —
//   white-space: pre) 하나가 칸보다 길면 틀 전체가 그 폭으로 늘어나, 글도 그 넓은 폭에서 꺾여 오른쪽이 통째로 잘렸다
//   (매니지드 실화면 실측: 412px 폰에서 긴 코드 한 줄 → 틀 1146px · 글줄 131개 중 93개가 화면 밖).
//  고침: .livc-wrap { min-width: 0 }(35-liv.css) · tui 상자 표를 한 덩이(.tui-tbl, overflow-x: auto)에 담는다(web/chat-view.ts tuiTable).
//
//  엣지 표(사양: 틀 폭 = 칸 폭 · 글줄은 칸 안에서 꺾임 · 넓은 것은 제 덩이에서 가로 스크롤 · 목록은 가로로 안 넘침):
//   W1  400px 칸 · 220자 코드 한 줄 + 문단 (journal · desktop · tui) — 코드 덩이는 가로로 굴릴 수 있다
//   W2  (tui) 숨은 칸(터미널을 보는 동안 — 폭을 못 재 80칸)에서 그린 표 → 400px 로 드러남 — 틀 · 글줄은 칸 안, 표는 보이는 칸 수로
//       다시 그린다(이 행은 크기 관찰자가 배달됐을 때만 단언한다 — 헤드리스 가상 시간은 배달을 보장하지 않는다. chat-stick-bottom S3 과 같은 규약)
//   W3  (tui) 150px 칸 — 가장 좁은 꼴(20칸)도 안 들어감 — 표 줄 전부가 한 덩이에 담겨 그 덩이만 가로로 굴린다
//   W4  경계 (tui) 400px 칸 · 칸에 들어가는 상자 표 — 그 덩이에 쓸데없는 가로 스크롤이 없고 세로로 잘린 줄도 없다
//   W5  새 덩이 부재 (tui) 400px 칸 · 상자에 안 들어가 세로꼴로 그리는 표 — 세로꼴 글줄도 칸 안에서 꺾인다
//   W6  넓은 것 없음 (tui) 400px 칸 · 글만
//  fail-first: `SRC_ROOT=<옛 트리>`(web/ · public/styles 가 있는 곳)로 옛 코드를 물리면 W1(세 문법) · W3 이 빨갛다.
//   크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 대화창 넓은 내용 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "35-liv.css", "36-chat.css", "38-chat-tui.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { createChatView } from './web/chat-view.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "CV", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const STYLES = ["journal", "desktop", "tui"];

async function PAGE_MAIN() {
  const R = { errors: [] };
  window.addEventListener("error", (e) => R.errors.push(String(e.message || e)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const PARA = "글은 칸 폭에서 꺾여야 한다 — 이 문단은 칸보다 길어서 여러 줄로 접혀 보여야 하고, 오른쪽이 잘려 안 보이는 글자가 하나도 없어야 한다.";
  const LONG = "npx tsx scripts/some-very-long-command.ts " + Array.from({ length: 12 }, (_, i) => `--flag-${i}=value-${i}`).join(" ");
  const CODE_MSG = `${PARA}\n\n\`\`\`\n${LONG}\n\`\`\`\n\n${PARA}`;
  const TABLE_MSG = `${PARA}\n\n| 이름 | 무엇을 했나 | 상태 |\n|---|---|---|\n| PR #2070 | 가져오기의 ChatGPT 길 구글 지메일 연결까지 | 승인 |\n| PR #2074 | 연결이 끝나면 도우미 바로 닫기 | 진행 중 |\n\n${PARA}`;
  const TINY_TABLE_MSG = `짧은 글.\n\n| abcd | efghi |\n|---|---|\n| ab | cd |\n\n끝.`;
  const W = "연결이끝나면도우미바로닫기";   // 띄어 쓰지 않은 긴 낱말 — 칸마다 이것이면 상자에 안 들어간다(세로꼴)
  const VERTICAL_MSG = `${PARA}\n\n| 가 | 나 | 다 | 라 | 마 |\n|---|---|---|---|---|\n| ${W} | ${W} | ${W} | ${W} | ${W} |\n\n${PARA}`;
  const mount = (style, width) => {
    const wrap = document.createElement("div"); wrap.className = "sc-wrap";
    wrap.style.cssText = `height:600px;width:${width}px;display:flex;flex-direction:column;overflow:hidden;position:relative`;
    const host = document.createElement("div"); host.className = "sc-chat";
    wrap.append(host); document.body.append(wrap);
    const view = CV.createChatView(host, {
      who: { me: "나", ai: "AI" }, placeholder: "이 세션에 보내기", toolLabel: (n) => ({ label: n }), thinking: "fold", sendWhileBusy: true,
      onSend: () => {}, style,
    });
    return { wrap, host, view };
  };
  const say = (view, q, text, id) => {
    const t = view.turn(q);
    view.event(t, { type: "assistant", message: { id, content: [{ type: "text", text }] } });
    view.settle(t);
    return t;
  };
  //  글줄 — 코드 · 표 덩이 밖에서 글자를 품은 덩이(tui 글줄 · 문단 · 목록 줄 · 사람 말)
  const textRows = (list) => [...list.querySelectorAll(".livc-said .tui-ml:not(.tui-tl), .livc-said .md p, .livc-said .md li, .livc-ask-text")]
    .filter((e) => !e.closest("pre, .tui-tbl") && e.textContent.trim());
  const measure = (host, view) => {
    const list = view.list;
    const hostR = host.getBoundingClientRect();
    const rows = textRows(list);
    const box = view.list.querySelector(".tui-tbl");
    return {
      host: Math.round(hostR.width), wrapW: Math.round(host.querySelector(".livc-wrap").getBoundingClientRect().width),
      listClient: list.clientWidth, listScroll: list.scrollWidth,
      rows: rows.length, rowsPast: rows.filter((e) => e.getBoundingClientRect().right > hostR.right + 1).length,
      boxLines: list.querySelectorAll(".tui-tl").length,
      tbl: box ? { client: box.clientWidth, scroll: box.scrollWidth, clientH: box.clientHeight, scrollH: box.scrollHeight,
        ox: getComputedStyle(box).overflowX, lines: box.querySelectorAll(".tui-tl").length } : null,
    };
  };
  const run = async (key, style, width, q, msg, opts = {}) => {
    const { wrap, host, view } = mount(style, width);
    if (opts.hidden) host.hidden = true;   // .sc-chat[hidden] — 터미널을 보는 동안
    say(view, q, msg, "m-" + key);
    await sleep(opts.hidden ? 100 : 300);
    let colsHidden = null;
    let roSeen = false;
    if (opts.hidden) {
      colsHidden = view.list.querySelector("[data-cols]")?.dataset.cols ?? null;
      //  배선 — 헤드리스(가상 시간)는 화면을 안 그려 ResizeObserver 배달이 보장되지 않는다. 같은 목록에 관찰자를 하나 더 달아
      //   «드러난 뒤 크기 알림이 왔나» 를 적는다(대화창의 표 다시 그리기는 그 알림으로 돈다).
      try { new ResizeObserver((es) => { if (es.some((e) => e.contentRect.width > 0)) roSeen = true; }).observe(view.list); } catch (_) { /* */ }
      host.hidden = false; await sleep(600);
    }
    const r = measure(host, view);
    if (opts.hidden) {
      const cw = parseFloat(getComputedStyle(view.list).getPropertyValue("--tui-cw")) || 0;
      r.colsHidden = colsHidden; r.roSeen = roSeen;
      r.cols = view.list.querySelector("[data-cols]")?.dataset.cols ?? null;
      r.colsFit = cw > 0 ? Math.floor((r.host - 20) / cw) : null;   // 목록 안쪽 여백(4 + 16) 뒤 칸 수 — 다시 그린 표는 이보다 클 수 없다
    }
    const pre = view.list.querySelector(".livc-said pre");
    r.pre = pre ? { client: pre.clientWidth, scroll: pre.scrollWidth, ox: getComputedStyle(pre).overflowX } : null;
    R[key] = r;
    view.destroy(); wrap.remove();
  };
  for (const style of ["journal", "desktop", "tui"]) await run(`W1/${style}`, style, 400, "명령을 보여 주세요", CODE_MSG);
  await run("W2/tui", "tui", 400, "표로 보여 주세요", TABLE_MSG, { hidden: true });
  await run("W3/tui", "tui", 150, "표", TINY_TABLE_MSG);
  await run("W4/tui", "tui", 400, "표", TINY_TABLE_MSG);
  await run("W5/tui", "tui", 400, "세로꼴 표", VERTICAL_MSG);
  await run("W6/tui", "tui", 400, "글만", `${PARA}\n\n- ${PARA}\n- ${PARA}\n\n${PARA}`);
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0} .livc-turn{animation:none!important}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script>${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;

const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-wide-", virtualTimeBudget: 20000, timeoutMs: 120000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 300)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal).split("\n").slice(0, 3).join(" | ")}`); }
check(!R.errors || R.errors.length === 0, "페이지 오류 0", R.errors);
//  틀 · 목록 · 글줄 — 모든 행에 공통
const frame = (r, k) => {
  check(!!r && r.wrapW <= r.host + 1, `${k} — 대화창 틀 폭 = 칸 폭(내용 폭으로 안 늘어난다)`, r && { wrapW: r.wrapW, host: r.host });
  check(!!r && r.listScroll <= r.listClient + 1, `${k} — 목록이 가로로 안 넘친다(넓은 것은 제 덩이에서 굴린다)`, r && { client: r.listClient, scroll: r.listScroll });
  check(!!r && r.rows > 0 && r.rowsPast === 0, `${k} — 글줄이 전부 칸 안에서 꺾인다(전제: 글줄이 있다)`, r && { rows: r.rows, past: r.rowsPast });
};
for (const style of STYLES) {
  const k = `W1 ${style}`, r = R[`W1/${style}`];
  frame(r, k);
  check(!!r && !!r.pre && r.pre.scroll > r.pre.client + 50 && /auto|scroll/.test(r.pre.ox), `${k} — 긴 코드 줄은 코드 덩이 안에서 가로로 굴린다`, r && r.pre);
}
{
  const r = R["W2/tui"];
  check(!!r && r.colsHidden === "80", "W2 tui — 전제: 숨은 동안엔 폭을 못 재 80칸으로 그렸다", r && r.colsHidden);
  frame(r, "W2 tui");
  if (r && r.roSeen) check(r.colsFit !== null && Number(r.cols) <= r.colsFit, "W2 tui — 드러난 뒤 표를 보이는 칸 수로 다시 그렸다", { cols: r.cols, fit: r.colsFit });
  else console.log("skip  W2 tui 다시 그리기 — 헤드리스가 ResizeObserver 를 배달하지 않았다 · 실제 크롬에서만 재는 행");
}
{
  const r = R["W3/tui"];
  check(!!r && r.boxLines > 0, "W3 tui — 전제: 상자 표로 그렸다", r && r.boxLines);
  frame(r, "W3 tui");
  check(!!r && !!r.tbl && r.tbl.lines === r.boxLines && r.tbl.scroll > r.tbl.client && /auto|scroll/.test(r.tbl.ox),
    "W3 tui — 표 줄 전부가 한 덩이에 담겨 그 덩이만 가로로 굴린다", r && { tbl: r.tbl, lines: r.boxLines });
}
{
  const r = R["W4/tui"];
  check(!!r && r.boxLines > 0 && !!r.tbl && r.tbl.lines === r.boxLines, "W4 tui — 전제: 칸에 들어가는 상자 표(한 덩이)", r && { lines: r.boxLines, tbl: r.tbl });
  frame(r, "W4 tui");
  check(!!r && !!r.tbl && r.tbl.scroll <= r.tbl.client + 1 && r.tbl.scrollH <= r.tbl.clientH + 1, "W4 tui — 들어가는 표엔 가로 스크롤이 없고 세로로 잘린 줄도 없다", r && r.tbl);
}
{
  const r = R["W5/tui"];
  check(!!r && r.boxLines === 0, "W5 tui — 전제: 상자에 안 들어가 세로꼴로 그렸다", r && r.boxLines);
  frame(r, "W5 tui");
}
frame(R["W6/tui"], "W6 tui");
console.log(`\n${fail ? "✗" : "✓"} chat-wide-content-runtime: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
