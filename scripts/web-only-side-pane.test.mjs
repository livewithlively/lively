// #6690 — 「웹 브라우저」 앱은 없다. 웹은 세션 곁칸의 [웹] 에서만 연다.
//  원준 2026-12-22: "누가 우리 브라우저를 ai한테 시킬때도 아니고 메인으로 열 일이 있을거같음?" · 2026-12-23: "웹 브라우저 앱 없애 걍 메인에도 다. 그냥 곁칸에만 존재하면됨".
//   O1~O4  제품에 앱 패키지가 없고, 셸 본문에 웹을 그리는 길이 없고, 옛 주소는 홈으로 간다 · 가이드에서 앱 설명을 뺐다
//   O5     회수 전인 앱의 옛 탭도 본문에 열리지 않는다
//   L1~L3  앱이 걷힌 워크스페이스: 옛 최근 기록이 남아 있어도 앱 찾기 · 최근 줄 · 레일에 서지 않는다
//   E1~E5  곁칸 [웹]: 확장을 더하고 빼는 문이 여기 있다(종전엔 웹 브라우저 앱에만 있었다). 다리가 없거나 가져오기의 임시 탭이면 없다
//  이미 깔린 워크스페이스에서 앱을 걷는 것은 src/apps/seed-retire.test.ts 가 잰다.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");
let pass = 0, fail = 0;
const check = (cond, n, why = "") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n}${why ? ` — ${why}` : ""}`); } };

const manifests = readdirSync(path.join(root, "apps/builtin"), { withFileTypes: true }).filter((d) => d.isDirectory())
  .map((d) => JSON.parse(read(`apps/builtin/${d.name}/lively-app.json`)));

// ───────────────────────── O. 앱 · 본문 · 옛 주소 · 가이드
{
  check(manifests.length > 5 && !manifests.some((m) => m.id === "browser" || m.system?.renderer === "browser"), "O1 ★ 제품에 실린 앱 가운데 웹 브라우저가 없다", manifests.map((m) => m.id).join(","));
  const main = read("web/v2/main.ts");
  check(!/browserSurface\(|createAppInstance\('browser'|'webview'/.test(main), "O2 ★ 셸 본문은 웹을 그리지 않는다");
  const old = main.slice(main.indexOf("if (segs[1] === 'web') {")).split("\n      }\n")[0];
  check(/const to = '#\/';/.test(old) && /renderRoute\(tab\);\n        return;$/.test(old), "O3 옛 주소(#/app/web)는 홈으로 넘긴다", old);
  const inst = main.slice(main.indexOf("instance = await getAppInstance("));
  const guard = inst.indexOf("system?.renderer === 'browser') {\n        const to = '#/';");
  check(guard > 0 && guard < inst.indexOf("mountAppUiFrame("), "O5 ★ 아직 걷히지 않은 앱의 인스턴스(#/i/<id>)도 화면을 띄우기 전에 홈으로 넘긴다");
  const docs = read("apps/builtin/learn/ui/docs-content.ts");
  check(!/\{#browser\}|\|\s*웹 브라우저\s*\|/.test(docs) && /\[확장 관리\]/.test(docs), "O4 가이드의 앱 표와 절에서 빠지고, 확장은 웹 탭 절에 있다");
}

// ───────────────────────── L · E. 실제 화면
const chrome = findChrome();
if (!chrome) console.log("skip  화면 절에는 크롬이 필요합니다.");
else {
  const bundle = buildSync({
    stdin: { contents: 'export { RECENT_STORE_KEY, openLaunchpad, primeInstalledApps, installedAppDefs, recentApps } from "./web/v2/apps.ts"; export { liveWebPart } from "./web/v2/panes-parts.ts"; export { openExtensions } from "./web/v2/browser-surface.ts"; export { collectCtx } from "./web/v2/ctx-registry.ts";', resolveDir: root },
    bundle: true, format: "iife", logLevel: "error", globalName: "B", write: false, platform: "browser", target: "es2020",
  }).outputFiles[0].text.replace(/<\/script/g, "<\\/script");
  const apps = [...manifests.map((m) => ({ id: m.id, title: m.title, version: m.version, status: "active", enabled: true, manifest: m, source: { kind: "builtin" } })),
    { id: "team-memo", title: "팀 메모", version: "1.0.0", status: "active", enabled: true, source: { kind: "inline" }, manifest: { id: "team-memo", title: "팀 메모", ui: { pages: [{ key: "main", title: "메모" }] } } }];

  async function run() {
    const res = [];
    const ok = (v, n, why) => res.push([!!v, n, why || ""]);
    const wait = () => new Promise((r) => setTimeout(r, 30));
    const names = () => [...document.querySelectorAll(".v2-pad .v2-pad-item b")].map((b) => b.textContent);
    localStorage.setItem(B.RECENT_STORE_KEY, JSON.stringify(["i:browser", "i:team-memo"]));
    await B.primeInstalledApps();
    B.openLaunchpad(); await wait();
    ok(names().includes("팀 메모") && names().includes("자료") && !names().includes("웹 브라우저"), "L1 앱 찾기에 다른 앱은 서고 웹 브라우저는 없다", names().join(","));
    const q = document.querySelector(".v2-pad-search");
    q.value = "브라우저"; q.dispatchEvent(new Event("input")); await wait();
    ok(!names().includes("웹 브라우저"), "L2 이름으로 찾아도 없다", names().join(","));
    const defs = B.installedAppDefs().map((a) => a.key), recent = B.recentApps(8).map((a) => a.key);
    ok(!defs.includes("i:browser") && !recent.includes("i:browser") && recent[0] === "i:team-memo", "L3 ★ 옛 최근 기록이 있어도 최근 줄 · 레일에 서지 않는다", recent.join(","));
    document.querySelectorAll(".v2-pad").forEach((n) => n.remove());

    const pane = document.createElement("div");
    pane.style.cssText = "position:fixed;left:0;top:0;width:360px;height:400px";
    document.body.append(pane);
    const mount = (key, opt) => { const p = B.liveWebPart({ slotKey: () => key, paneRoot: () => pane, onSession: () => () => {} }, opt); pane.append(p.root); return p; };
    const extBtn = () => [...document.querySelectorAll(".pn-web-empty button")].find((b) => b.textContent === "확장 관리");
    const rows = (p) => { const c = B.collectCtx(p.root, { root: document.body, x: 0, y: 0, target: p.root }); return (c ? c.rows : []).map((r) => r.label); };
    let p = mount("box-a");
    ok(!!extBtn() && rows(p).includes("확장 관리"), "E1 ★ 빈 웹 탭과 우클릭 메뉴에 [확장 관리] 가 있다", rows(p).join(","));
    ok(getComputedStyle(extBtn()).pointerEvents === "auto", "E2 안내 판이 클릭을 통과시켜도 이 단추는 눌린다");
    extBtn().click(); await wait();
    const pop = document.querySelector(".v2-bs-ext");
    ok(pop && pop.textContent.includes("광고 차단 1.2") && pop.textContent.includes("확장 파일 고르기"), "E2b ★ 누르면 설치된 확장과 설치 단추가 뜬다", pop && pop.textContent);
    pop && pop.remove(); p.destroy(); p.root.remove();
    p = mount("connect-tmp", { temporary: true });
    ok(!extBtn() && !rows(p).includes("확장 관리"), "E3 가져오기의 임시 탭에는 없다");
    p.destroy(); p.root.remove();
    //  창 맨 아래 단추에서 열기 — 빈 채로 띄우면 아래로 열려 설치 단추가 창 밖으로 나갔다.
    const low = document.createElement("button");
    low.style.cssText = "position:fixed;left:20px;bottom:40px;height:20px";
    document.body.append(low);
    await B.openExtensions(low, window.livelyDesktop.browserExtensions); await wait();
    const at = document.querySelector(".v2-bs-ext").getBoundingClientRect();
    ok(at.height > 60 && at.top >= 0 && at.bottom <= innerHeight, "E5 ★ 창 아래쪽에서 열어도 설치 단추가 창 안에 있다", `${at.top}~${at.bottom} / ${innerHeight}`);
    document.querySelector(".v2-bs-ext").remove(); low.remove();
    delete window.livelyDesktop.browserExtensions;
    p = mount("box-b");
    ok(!extBtn() && !rows(p).includes("확장 관리"), "E4 확장 다리가 없는 앱에서는 그리지 않는다");
    p.destroy();
    return res;
  }

  const css = ["01-base.css", "03-components.css", "20-dashboard.css", "40-v2.css", "42-v2-panes.css"].map((f) => path.join(root, "public/styles", f));
  const html = `<!doctype html><meta charset="utf-8">
${css.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<pre id="out">PENDING</pre>
<script>
window.fetch = async (u) => new Response(JSON.stringify(String(u).includes("/api/ui/apps") ? ${JSON.stringify({ apps }).replace(/</g, "\\u003c")} : {}), { status: 200, headers: { "content-type": "application/json" } });
window.livelyDesktop = { browserSurface: { version: 1 }, browserNewTabs: { subscribe() { return () => {}; } },
  browserExtensions: { list: async () => ({ ok: true, items: [{ id: "a", name: "광고 차단", version: "1.2" }] }), install: async () => ({ ok: false, canceled: true }), remove: async () => ({ ok: true }) } };
</script>
<script>${bundle}</script>
<script>
(async () => {
  const o = document.getElementById("out");
  try { o.textContent = JSON.stringify(await (${run})()); } catch (e) { o.textContent = JSON.stringify([[false, "화면 절이 던졌다", String(e.stack || e)]]); }
  o.textContent += "\\nENDRESULT";
})();
</script>`;
  const out = readOut(await dumpDom(chrome, { html, copy: css, prefix: "web-only-side-pane-", serve: true, args: ["--window-size=1200,800"] }));
  if (!out.text) check(false, "화면 절의 결과", out.out || "결과 없음");
  else for (const [v, n, why] of JSON.parse(out.text)) check(v, n, why);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);