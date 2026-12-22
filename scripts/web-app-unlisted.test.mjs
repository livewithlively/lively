// #6690 — 「웹 브라우저」는 앱 목록에 서지 않고, 웹은 세션 곁칸의 [웹] 에서만 연다.
//  원준 2026-12-22: "누가 우리 브라우저를 ai한테 시킬때도 아니고 메인으로 열 일이 있을거같음?" · "빼버려 걍 곁칸에만 둬도 될듯".
//   U1~U4  판정(lib/app-gate unlistedInstalled): 셸이 그리는 브라우저 · ai-session 은 빠지고, 같은 id 의 워크스페이스 앱과 그 밖의 앱은 남는다
//   L1~L5  실제 앱 찾기 · 최근 줄: 실은 매니페스트를 그대로 주고 그린다. 검색 · 옛 최근 기록으로도 안 선다
//   E1~E5  곁칸 [웹]: 확장을 더하고 빼는 문이 여기 있다(종전엔 웹 브라우저 앱에만 있었다). 다리가 없거나 가져오기의 임시 탭이면 없다
//   O1~O2  옛 주소(#/app/web · #/open/<앱>)와 열어 둔 탭은 그대로 열린다 · 가이드에서 앱 설명을 뺐다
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

// ───────────────────────── U. 판정
{
  const js = buildSync({ entryPoints: [path.join(root, "web/lib/app-gate.ts")], bundle: true, format: "esm", write: false, logLevel: "error" }).outputFiles[0].text;
  const { unlistedInstalled: un } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  const out = manifests.filter((m) => un({ id: m.id, system: m.system || null })).map((m) => m.id).sort();
  check(JSON.stringify(out) === JSON.stringify(["ai-session", "browser"]), "U1 ★ 실은 앱 가운데 빠지는 것은 ai-session 과 browser 둘뿐이다", JSON.stringify(out));
  check(un({ id: "browser", system: null }) === false && un({ id: "browser" }) === false, "U2 ★ 워크스페이스가 만든 앱은 id 가 browser 여도 남는다");
  check(un({ id: "x", system: { renderer: "browser" } }) === true, "U3 id 가 아니라 셸이 그리는 방식으로 가른다");
  check(un({ id: "x", system: { renderer: "classic" } }) === false && un({ id: "x", system: {} }) === false, "U4 다른 시스템 앱은 남는다");
}

// ───────────────────────── O. 옛 주소 · 가이드
{
  const main = read("web/v2/main.ts");
  check(/createAppInstance\('browser'/.test(main) && /browserSurface\(/.test(main), "O1 옛 주소와 열어 둔 탭은 그대로 웹 화면을 연다");
  const docs = read("web/docs-content.ts");
  check(!/\{#browser\}|\|\s*웹 브라우저\s*\|/.test(docs) && /\[확장 관리\]/.test(docs), "O2 가이드의 앱 표와 절에서 빠지고, 확장은 웹 탭 절에 있다");
}

// ───────────────────────── L · E. 실제 화면
const chrome = findChrome();
if (!chrome) console.log("skip  화면 절에는 크롬이 필요합니다.");
else {
  const bundle = buildSync({
    stdin: { contents: 'export { RECENT_STORE_KEY, openLaunchpad, primeInstalledApps, installedAppDefs, recentApps, noteInstalledAppOpened } from "./web/v2/apps.ts"; export { liveWebPart } from "./web/v2/panes-parts.ts"; export { openExtensions } from "./web/v2/browser-surface.ts"; export { collectCtx } from "./web/v2/ctx-registry.ts";', resolveDir: root },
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
    ok(!names().includes("웹 브라우저") && !names().includes("AI 세션"), "L1 ★ 앱 찾기에 웹 브라우저가 없다", names().join(","));
    ok(names().includes("팀 메모") && names().includes("자료"), "L2 다른 앱은 그대로 선다", names().join(","));
    const q = document.querySelector(".v2-pad-search");
    q.value = "브라우저"; q.dispatchEvent(new Event("input")); await wait();
    ok(!names().includes("웹 브라우저"), "L3 이름으로 찾아도 서지 않는다", names().join(","));
    const defs = B.installedAppDefs().map((a) => a.key), recent = B.recentApps(8).map((a) => a.key);
    ok(!defs.includes("i:browser") && !recent.includes("i:browser") && recent[0] === "i:team-memo", "L4 ★ 옛 최근 기록이 있어도 최근 줄 · 레일에 서지 않는다", recent.join(","));
    ok(await B.noteInstalledAppOpened("browser") === false && await B.noteInstalledAppOpened("team-memo") === true, "L5 옛 주소로 열어도 최근 기록에 적지 않는다");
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
  const out = readOut(await dumpDom(chrome, { html, copy: css, prefix: "web-app-unlisted-", serve: true, args: ["--window-size=1200,800"] }));
  if (!out.text) check(false, "화면 절의 결과", out.out || "결과 없음");
  else for (const [v, n, why] of JSON.parse(out.text)) check(v, n, why);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);