#!/usr/bin/env node
// 창 안 버튼에서 연 팝오버가 그 창 위에 보인다 — 런타임(실제 크롬 · 실제 스타일).
//
// 신고 사례: 프로젝트 팝업(.pjv-pm-back, z 210) 안의 [공유] 버튼이 dashPopover 계열을 쓰는데, 팝오버(.dash-pop, 80)가 팝업 뒤에 깔렸다.
//
//  사양 표:
//   P1  앵커가 z-index 를 가진 고정 창 안에 있으면 팝오버가 그 창 위에 보인다(팝오버 가운데 지점의 맨 위 요소가 팝오버 또는 그 자손).
//       z-index 를 가진 조상이 여러 겹이면 가장 바깥 조상보다 위
//   P2  앵커가 그런 층 밖(일반 페이지)이면 종전 그대로 — 인라인 z-index 없음 · 스타일 기본값
//   P3  팝오버 기본 z-index 가 이미 앵커 층보다 높으면 바꾸지 않는다
//   P4  창 안 팝오버에서 연 서브메뉴는 그 팝오버 위에 보인다
//   P5  같은 팝오버 요소를 층 밖에서 다시 열면 앞서 붙인 값이 남지 않는다
//   P6  세 진입점(anchoredPopover · dashPopover · dashSubMenu)이 모두 P1 을 만족한다
//
//  가짜는 서버(fetch)뿐이다. 팝오버 모듈과 public/styles/*.css(이름 순 전부 — 앱과 같은 순서)는 실제 것을 싣는다.
//  fail-first: `SRC_ROOT=<옛 트리>` 로 옛 코드를 물린다. 크롬이 없으면 조용히 건너뛴다.
import { readdirSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

import { livelyNames } from "./app-ui-load.mjs";
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 팝오버 층 런타임 검증 미실행"); process.exit(0); }

const STYLES = path.join(ROOT, "public/styles");
const CSS = readdirSync(STYLES).filter((f) => f.endsWith(".css")).sort().map((f) => path.join(STYLES, f));
const js = buildSync({
  stdin: { contents: `export { anchoredPopover } from './web/lib/overlay.ts'; export { dashPopover, dashSubMenu } from './apps/builtin/dashboard/ui/chrome.ts';`, resolveDir: ROOT, loader: "ts" },
  alias: livelyNames(ROOT), define: { "import.meta.url": "location.href" },
  bundle: true, format: "iife", globalName: "PO", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {}, pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  window.fetch = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  const PO = (new Function(document.getElementById("src").textContent + "\n;return PO;"))();

  const cleanup = [];
  const button = (parent, text) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; parent.append(b); return b; };
  /** 프로젝트 팝업과 같은 창 — 실제 스타일의 .pjv-pm-back(화면 전체를 덮는 고정 층) 안 카드에 단추 하나. */
  const projectModal = () => {
    const back = document.createElement("div"); back.className = "pjv-pm-back";
    const card = document.createElement("div"); card.style.cssText = "background:#fff;padding:24px;width:420px;height:300px";
    back.append(card); document.body.append(back); cleanup.push(back);
    return button(card, "공유");
  };
  /** 화면 전체를 덮는 고정 층(인라인 z) — 그 안에 단추. */
  const layer = (z, parent = document.body) => {
    const d = document.createElement("div"); d.style.cssText = `position:fixed;inset:0;background:#eee;z-index:${z}`;
    parent.append(d); if (parent === document.body) cleanup.push(d);
    return d;
  };
  const plainAnchor = () => { const wrap = document.createElement("div"); wrap.style.cssText = "padding:40px"; document.body.append(wrap); cleanup.push(wrap); return button(wrap, "일반"); };
  const panel = (text, w = 200, h = 100) => { const p = document.createElement("div"); p.textContent = text; p.style.width = w + "px"; p.style.height = h + "px"; p.style.background = "#fff"; return p; };
  /** 팝오버 가운데 지점의 맨 위 요소가 팝오버(또는 자손)인가 — 사람 눈에 보이느냐. */
  const onTop = (p) => {
    if (!p.isConnected) return "붙지 않음";
    const r = p.getBoundingClientRect();
    if (!r.width || !r.height) return "크기 없음";
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && p.contains(hit);
  };
  /** 층 밖 판정 — [인라인 z-index, 계산된 z-index]. */
  const zOf = (p) => [p.style.zIndex, getComputedStyle(p).zIndex];
  const reset = async (closers) => { for (const c of closers) { try { c(); } catch (_) { /* 이미 닫혔다 */ } } while (cleanup.length) cleanup.pop().remove(); await sleep(20); };

  try {
    let p, c;
    // P1 · P6 — 세 진입점 각각, 프로젝트 팝업 안 단추에서 연다
    p = panel("anchored"); c = PO.anchoredPopover(projectModal(), p); await sleep(20);
    R.p1Anchored = onTop(p); await reset([c]);
    p = panel("dash"); c = PO.dashPopover(projectModal(), p); await sleep(20);
    R.p6Dash = onTop(p); await reset([c]);
    p = panel("sub", 160, 80); c = PO.dashSubMenu(projectModal(), p); await sleep(20);
    R.p6Sub = onTop(p); await reset([c]);

    // P1 — 여러 겹: 바깥 층 z 300 안에 안쪽 층 z 250. 가장 바깥(300)보다 위여야 보인다
    {
      const outer = layer(300);
      const inner = document.createElement("div"); inner.style.cssText = "position:relative;z-index:250;margin:200px;padding:20px;background:#ddd";
      outer.append(inner);
      p = panel("nested"); c = PO.anchoredPopover(button(inner, "안쪽"), p); await sleep(20);
      R.p1Nested = onTop(p); await reset([c]);
    }

    // P2 — 층 밖(일반 페이지) — 세 진입점 각각
    p = panel("plain-a"); c = PO.anchoredPopover(plainAnchor(), p); await sleep(20);
    R.p2Anchored = zOf(p); await reset([c]);
    p = panel("plain-d"); c = PO.dashPopover(plainAnchor(), p); await sleep(20);
    R.p2Dash = zOf(p); await reset([c]);
    p = panel("plain-s", 160, 80); c = PO.dashSubMenu(plainAnchor(), p); await sleep(20);
    R.p2Sub = zOf(p); await reset([c]);

    // P3 — 앵커 층(z 50)이 팝오버 기본값(80)보다 낮다
    {
      const low = layer(50);
      const wrap = document.createElement("div"); wrap.style.cssText = "padding:40px"; low.append(wrap);
      p = panel("low"); c = PO.anchoredPopover(button(wrap, "낮은 층"), p); await sleep(20);
      R.p3 = [...zOf(p), onTop(p)]; await reset([c]);
    }

    // P4 — 프로젝트 팝업 안 팝오버, 그 팝오버 안 단추에서 서브메뉴
    {
      const pop = panel("parent", 240, 160);
      const subAnchor = button(pop, "상태");
      const c1 = PO.dashPopover(projectModal(), pop); await sleep(20);
      const sub = panel("child", 160, 80);
      const c2 = PO.dashSubMenu(subAnchor, sub); await sleep(20);
      R.p4 = [onTop(sub), pop.isConnected]; await reset([c2, c1]);
    }

    // P5 — 같은 요소를 창 안에서 열었다 닫고, 층 밖에서 다시 연다
    {
      const same = panel("same");
      c = PO.anchoredPopover(projectModal(), same); await sleep(20); c(); await reset([]);
      c = PO.anchoredPopover(plainAnchor(), same); await sleep(20);
      R.p5Anchored = zOf(same); await reset([c]);
      const sameD = panel("same-d");
      c = PO.dashPopover(projectModal(), sameD); await sleep(20); c(); await reset([]);
      c = PO.dashPopover(plainAnchor(), sameD); await sleep(20);
      R.p5Dash = zOf(sameD); await reset([c]);
    }
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}[hidden]{display:none!important}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${js.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "popover-over-modal-", virtualTimeBudget: 15000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${JSON.stringify(got)}`); } };
const is = (got, want, n) => check(JSON.stringify(got) === JSON.stringify(want), n, got);
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
is(R.p1Anchored, true, "★ P1 프로젝트 팝업 안 단추에서 연 팝오버(anchoredPopover)가 팝업 위에 보인다");
is(R.p1Nested, true, "★ P1 z-index 조상이 여러 겹이면 가장 바깥 층(300)보다 위에 보인다(안쪽 250 만 넘으면 가린다)");
is(R.p6Dash, true, "★ P6 dashPopover 도 프로젝트 팝업 위에 보인다(신고 사례 — [공유])");
is(R.p6Sub, true, "★ P6 dashSubMenu 도 프로젝트 팝업 위에 보인다");
is(R.p2Anchored, ["", "80"], "P2 일반 페이지의 anchoredPopover — 인라인 z-index 없음 · 스타일 기본값 80");
is(R.p2Dash, ["", "80"], "P2 일반 페이지의 dashPopover — 인라인 z-index 없음 · 스타일 기본값 80");
is(R.p2Sub, ["", "90"], "P2 일반 페이지의 dashSubMenu — 인라인 z-index 없음 · 스타일 기본값 90");
is(R.p3, ["", "80", true], "P3 앵커 층(50)이 기본값(80)보다 낮으면 그대로 둔다 · 그래도 보인다");
is(R.p4, [true, true], "★ P4 팝업 안 팝오버에서 연 서브메뉴가 그 팝오버 위에 보인다(부모 팝오버는 남아 있다)");
is(R.p5Anchored, ["", "80"], "P5 같은 요소를 층 밖에서 다시 연 anchoredPopover — 앞서 붙인 값이 남지 않는다");
is(R.p5Dash, ["", "80"], "P5 같은 요소를 층 밖에서 다시 연 dashPopover — 앞서 붙인 값이 남지 않는다");
check(!(R.pageErrors || []).length, "W 페이지 예외 없음", R.pageErrors);
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
