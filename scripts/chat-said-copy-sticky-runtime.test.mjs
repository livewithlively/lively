#!/usr/bin/env node
// 답 [복사] 단추가 긴 답을 읽는 동안에도 화면 안에 있다 (#5577, 2026-12-03, 런타임 — 헤드리스 크롬).
//
//  신고(원준님 2026-12-03): «AI가 한 대답 호버하면 복사 기능 뜨는거 … 어떨땐 뜨고 어떨땐 안뜨고 기준이 뭔지를 모르겠네».
//  원인: 단추가 답 덩이의 **맨 위 오른쪽 모서리**(position: absolute; top: 0)에 박혀 있었다. 긴 답의 아래를 읽으며 손을 올리면
//   단추는 이미 목록 칸 위로 스크롤되어 나가 있었다(짧은 답은 위아래가 한 화면이라 보였다).
//  고침: 단추를 답의 첫 자식인 붙는 줄(.livc-said-bar · sticky)에 매단다(web/chat-view.ts attachSaidCopy · 36/38 CSS).
//
//  엣지 표(세 문법 journal · desktop · tui × 답이 그려지는 세 길 event · stream · settle):
//   B0  전제: 답 덩이가 목록 칸보다 길다(스크롤해야 끝까지 읽힌다) · 단추는 한 덩이에 하나
//   B1  답의 위가 화면 안(칸 위에서 80px 아래) — 단추는 종전 자리 그대로(답의 위 모서리 ±1)
//   B2  답의 위가 칸 위로 300px 지나감(중간을 읽는 중) — 단추가 칸 안, 위 모서리에 붙는다(목록 안쪽 여백 + 붙는 자리 ±2) · tui 는 «사람 말 머리» 아래
//   B3  답의 끝만 칸 맨 위에 10px 남음 — 단추가 답 밖으로 삐져나가지 않는다(단추 아래 ≤ 답 아래 + 1)
//   B4  글 흐름은 그대로 — 본문의 위 = 답의 위(±1) (붙는 줄이 자리를 먹지 않는다)
//   B5  단추는 글 고르기에 안 섞인다(user-select: none) · 줄은 손을 안 받는다(pointer-events: none)
//  fail-first: `SRC_ROOT=<옛 트리>`(web/ · public/styles 가 있는 곳)로 옛 코드를 물리면 B2 · B5 가 빨갛다(세 문법 · 세 길 모두).
//   크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
//  ⚠ 페이지에서 턴 등장 움직임(.livc-turn livc-in — translateY(4px) → 0, 0.16초)을 끈다: 헤드리스의 가상 시간은 그 움직임을 첫 장면에
//   세워 두어 journal · desktop 의 모든 자리가 4px 아래로 재진다(실측 — 조상 transform matrix(…, 0, 4)). 실제 화면은 0.16초 뒤 0 이다.
import { existsSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 답 복사 단추 붙는 줄 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "35-liv.css", "36-chat.css", "38-chat-tui.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const sc = buildSync({
  stdin: { contents: "export { createChatView } from './web/chat-view.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "CV", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const STYLES = ["journal", "desktop", "tui"];
const PATHS = ["event", "stream", "settle"];

async function PAGE_MAIN() {
  const R = { errors: [] };
  window.addEventListener("error", (e) => R.errors.push(String(e.message || e)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const LONG = Array.from({ length: 70 }, (_, i) => `줄 ${i + 1} — 긴 답의 한 문단입니다. 아래를 읽다가 손을 올려도 복사 단추가 보여야 한다.`).join("\n\n");
  const filler = (view, n) => {
    for (let i = 0; i < n; i++) {
      const t = view.turn(`채움 질문 ${i}`);
      const d = document.createElement("div"); d.style.cssText = "height:60px"; d.textContent = `채움 답 ${i}`;
      t.work.append(d); view.settle(t);
    }
  };
  //  답이 그려지는 세 길 — 대화 파일(event) · 실시간 조각이 끝남(stream content_block_stop) · 조각이 끝나기 전에 턴이 닫힘(settle)
  const draw = (view, t, how) => {
    if (how === "event") { view.event(t, { type: "assistant", message: { id: "m-ev", content: [{ type: "text", text: LONG }] } }); view.settle(t); return; }
    view.stream(t, { event: { type: "message_start", message: { id: "m-" + how } } });
    view.stream(t, { event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
    view.stream(t, { event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: LONG } } });
    if (how === "stream") view.stream(t, { event: { type: "content_block_stop", index: 0 } });
    view.settle(t);
  };
  const rect = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
  for (const style of ["journal", "desktop", "tui"]) {
    for (const how of ["event", "stream", "settle"]) {
      const r = {};
      const wrap = document.createElement("div"); wrap.className = "sc-wrap";
      wrap.style.cssText = "height:420px;width:720px;display:flex;flex-direction:column;overflow:hidden;position:relative";
      const host = document.createElement("div"); host.className = "sc-chat";
      wrap.append(host); document.body.append(wrap);
      const view = CV.createChatView(host, {
        who: { me: "나", ai: "AI" }, placeholder: "이 세션에 보내기", toolLabel: (n) => ({ label: n }), thinking: "fold", sendWhileBusy: true,
        onSend: () => {}, style,
      });
      filler(view, 3);
      const t = view.turn("긴 답을 주세요");
      draw(view, t, how);
      filler(view, 10);   // 답 아래에도 칸 높이 이상이 있어야 답의 끝을 칸 맨 위까지 올릴 수 있다
      await sleep(30);
      const list = view.list;
      const said = t.work.querySelector(".livc-said");
      const btn = said && said.querySelector(".livc-said-copy");
      r.found = !!said && !!btn;
      if (!r.found) { R[style + "/" + how] = r; view.destroy(); wrap.remove(); continue; }
      const L = rect(list);
      const padTop = parseFloat(getComputedStyle(list).paddingTop) || 0;   // sticky top 은 목록의 안쪽 여백 아래부터 잰다
      r.btnCount = said.querySelectorAll(".livc-said-copy").length;
      r.longer = rect(said).height > L.height + 100;
      //  붙는 자리 — 줄이 있으면 그 sticky top(문법마다 다르다), 없으면(옛 코드) 문법 기본값으로 기대한다
      const bar = said.querySelector(".livc-said-bar");
      const stickTop = bar ? parseFloat(getComputedStyle(bar).top) || 0 : (style === "tui" ? 19 : 6);   // 옛 코드엔 줄이 없다 — 새 코드의 값으로 기대한다
      r.stickTop = stickTop + padTop;
      //  자리 잡기 — 대화창은 새 것이 붙거나 크기가 바뀌면 바닥을 따라간다(chat-stick-bottom). 사람의 휠 없이 자리만 옮기면 그 따라가기가
      //   살아 있어, 부하가 걸린 병렬 실행에서 늦게 온 크기 변화가 목록을 바닥으로 되돌렸다(실측: -j 6 에서 B1 단추가 답 위에서 2251px).
      //   그래서 사람처럼 휠을 먼저 굴려 따라가기를 풀고, 놓인 자리를 다시 재 한 번 더 맞춘다(놓인 자리는 결과에 싣고 행마다 전제로 본다).
      const place = async (saidTopFromListTop) => {
        list.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
        for (let i = 0; i < 2; i++) {
          const now = rect(said).top - L.top;
          list.scrollTop += now - saidTopFromListTop;
          list.dispatchEvent(new Event("scroll"));
          await sleep(60);
        }
        return rect(said).top - L.top;
      };
      //  B1 — 답의 위가 화면 안
      const at1 = await place(80);
      r.b1 = { btn: rect(btn).top - rect(said).top, placed: at1 };
      //  B2 — 답의 위가 칸 위로 300px 지나감
      const at2 = await place(-300);
      const B = rect(btn);
      const sticky = wrap.querySelector(".tui-sticky");
      const sv = sticky && !sticky.hidden ? rect(sticky) : null;
      r.b2 = { fromListTop: B.top - L.top, inList: B.top >= L.top && B.bottom <= L.bottom, saidTop: rect(said).top - L.top,
        stickyBottom: sv ? sv.bottom - L.top : null, placed: at2 };
      //  B3 — 답의 끝만 칸 맨 위에 10px 남음
      const S0 = rect(said);
      await place(-(S0.height - 10));
      r.b3 = { overhang: rect(btn).bottom - rect(said).bottom, saidBottom: rect(said).bottom - L.top };   // saidBottom ≈ 10 이 이 행의 전제
      //  B4 — 본문의 위 = 답의 위
      const body = said.querySelector(":scope > :not(.livc-said-bar):not(.livc-said-copy)");
      r.b4 = body ? Math.abs(rect(body).top - rect(said).top) : null;
      //  B5 — 글 고르기 · 손
      r.b5 = { userSelect: getComputedStyle(btn).userSelect, barPointer: bar ? getComputedStyle(bar).pointerEvents : null, btnPointer: getComputedStyle(btn).pointerEvents };
      R[style + "/" + how] = r;
      view.destroy(); wrap.remove();
    }
  }
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0} .livc-turn{animation:none!important}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script>${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;

const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "chat-said-copy-", virtualTimeBudget: 20000, timeoutMs: 120000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 300)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
if (R.fatal) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal).split("\n").slice(0, 3).join(" | ")}`); }
check(!R.errors || R.errors.length === 0, "페이지 오류 0", R.errors);
for (const style of STYLES) {
  for (const how of PATHS) {
    const k = `${style}/${how}`;
    const r = R[k] || {};
    check(r.found === true && r.btnCount === 1 && r.longer === true, `B0 ${k} — 전제: 답 덩이에 단추 하나 · 답이 칸보다 길다`, { found: r.found, n: r.btnCount, longer: r.longer });
    if (!r.found) continue;
    check(Math.abs(r.b1.placed - 80) <= 2 && Math.abs(r.b2.placed + 300) <= 2 && Math.abs(r.b3.saidBottom - 10) <= 2,
      `P ${k} — 전제: 답을 놓은 자리가 그대로다(대화창의 바닥 따라가기가 되돌리지 않았다)`, { b1: r.b1.placed, b2: r.b2.placed, b3: r.b3.saidBottom });
    check(Math.abs(r.b1.btn) <= 1, `B1 ${k} — 답의 위가 화면 안이면 단추는 답의 위 모서리 그대로`, r.b1);
    check(r.b2.inList && Math.abs(r.b2.fromListTop - r.stickTop) <= 2, `B2 ${k} — 답 중간을 읽는 중에도 단추가 칸 안 위 모서리(붙는 자리 ${r.stickTop}px)에 있다`, { ...r.b2, stickTop: r.stickTop });
    if (style === "tui") {
      check(r.b2.stickyBottom === null || r.b2.fromListTop >= r.b2.stickyBottom - 0.5, `B2 ${k} — 단추가 «사람 말 머리» 줄에 가리지 않는다`, r.b2);
    }
    check(r.b3.overhang <= 1, `B3 ${k} — 답의 끝에서 단추가 답 밖으로 삐져나가지 않는다`, r.b3);
    check(r.b4 !== null && r.b4 <= 1, `B4 ${k} — 붙는 줄이 글 흐름을 안 바꾼다(본문 위 = 답 위)`, r.b4);
    check(r.b5.userSelect === "none" && r.b5.barPointer === "none" && r.b5.btnPointer !== "none", `B5 ${k} — 단추는 글 고르기에 안 섞이고 · 줄은 손을 안 받고 · 단추는 받는다`, r.b5);
  }
}
console.log(`\n${fail ? "✗" : "✓"} chat-said-copy-sticky-runtime: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
