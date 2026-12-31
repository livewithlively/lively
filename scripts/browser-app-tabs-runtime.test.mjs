// 웹 브라우저 앱과 곁칸 웹을 한 화면에 띄운다. 데스크톱의 게스트 동작과 알림만 흉내 낸다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { LIVELY_NAMES } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  웹 브라우저 앱 탭 시험에 크롬이 필요합니다."); process.exit(0); }
const root = path.resolve(import.meta.dirname, "..");
const bundle = buildSync({
  stdin: { contents: 'export * from "./web/v2/browser-surface.ts"; export * from "./web/v2/browser-tabs.ts"; export {state} from "./web/core.ts"; export {mount} from "./apps/builtin/passwords/ui/main.ts";', resolveDir: root },
  define: { "import.meta.url": "location.href" }, alias: LIVELY_NAMES, loader: { ".css": "empty" },
  bundle: true, format: "iife", logLevel: "error", globalName: "B", write: false, platform: "browser",
}).outputFiles[0].text.replace(/<\/script/g, "<\\/script");
const copy = ["01-base.css", "03-components.css", "40-v2.css"].map(f => path.join(root, "public/styles", f));

async function check() {
  // 가상 시계에서는 화면 갱신 시점이 일정하지 않아 폭 변경 알림만 직접 보낸다. 크기와 스크롤은 실제 DOM에서 잰다.
  let resized;
  window.ResizeObserver = class {
    constructor(fn) { resized = fn; }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const checks = [];
  function ok(value, what) { if (!value) throw new Error(what); checks.push(what); }
  const saved = [], routes = [], outside = [];
  let notify, subs = 0;
  window.livelyDesktop = {
    browserSurface: { version: 1 }, browserExtensions: {},
    browserNewTabs: { subscribe(fn) { notify = fn; subs++; return () => {}; } },
  };
  window.postMessage = msg => routes.push(msg);
  const calls = [];
  window.fetch = async (url) => {
    const path = new URL(url, location.href).pathname;
    calls.push(path);
    if (path === "/api/ui/vault/state") {
      return Response.json({ me: "tester", via: "web", this_device: null, groups: [], devices: [], items: [] });
    }
    return Response.json({ members: [] });
  };
  window.open = url => outside.push(url);
  B.state.me = { vault: true };
  const url = "https://a.example/";
  const app = B.browserSurface({ url, onUrl: u => saved.push(u) });
  document.body.append(app.root);
  const q = sel => app.root.querySelector(sel);
  const picks = () => [...app.root.querySelectorAll(".v2-bs-pick")];
  const current = () => q(".v2-bs-panel:not([hidden])");
  const active = () => q('.v2-bs-pick[aria-pressed="true"]').textContent;
  const first = current().querySelector("webview");
  first.getWebContentsId = () => 10;
  ok(active() === "a.example" && subs === 1, "앱만 열어도 새 탭 알림 수신");
  q(".v2-bs-acts button").click();
  // .pw-app 은 로딩·오류 화면에도 있다. 실제 로그인 목록과 상세가 완성된 뒤에만 탭을 바꾼다.
  const ready = () => current()?.querySelector(".pw-app .pw-list-col") && current()?.querySelector(".pw-app .pw-det-col");
  for (let i = 0; i < 200 && !ready(); i++) await new Promise(r => setTimeout(r, 20));
  ok(ready() && calls.includes("/api/ui/vault/state"), "브라우저 설정에 실제 암호 관리 화면을 연결한다");
  ok(!routes.some(r => r.type === "lively:open-route") && first.closest(".v2-bs-panel").hidden, "원래 탭을 남기고 별도 앱을 열지 않는다");
  q(".v2-bs-acts button").click();
  ok(current().querySelector("webview") === first && !q(".pw-app"), "암호 관리를 닫으면 같은 탭으로 돌아온다");
  q(".v2-bs-add").click();
  const addr = current().querySelector("input");
  ok(active() === "새 탭" && document.activeElement === addr && !addr.value, "새 탭에서 주소 입력");
  addr.value = "mail.example";
  addr.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  const mail = current().querySelector("webview");
  ok(mail.getAttribute("src") === "https://mail.example/" && !mail.hidden, "입력한 사이트 열기");
  Object.assign(mail, { getWebContentsId: () => 11, getURL: () => "https://mail.example/inbox",
    getTitle: () => "받은편지함", canGoBack: () => true, canGoForward: () => false });
  mail.dispatchEvent(new Event("did-navigate"));
  ok(active() === "받은편지함" && addr.value.endsWith("/inbox"), "탭 제목과 이동한 주소 표시");
  picks()[0].click();
  ok(current().contains(first) && mail.isConnected && !mail.offsetWidth && saved.at(-1) === url, "이전 탭 복귀와 원래 페이지 유지");
  mail.dispatchEvent(new Event("did-finish-load"));
  ok(saved.at(-1) === url && current().querySelector("button").disabled, "뒤 탭 사건은 현재 주소와 뒤로 버튼에 영향 없음");
  picks()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  ok(document.activeElement === picks()[1], "방향키로 탭 이동");
  ok(current().contains(mail) && !current().querySelector("button").disabled, "탭별 방문 기록 유지");
  notify({ guest: 11, url: "https://verify.example/" });
  ok(active() === "verify.example" && !outside.length, "새 탭 링크를 앱 안에서 열기");
  notify({ guest: 11, url: "https://background.example/", background: true });
  ok(picks().length === 4 && active() === "verify.example", "뒤에서 열기");
  notify({ guest: 11, url: "file:///etc/example" });
  ok(picks().length === 4 && !outside.length, "허용하지 않는 주소 거절");
  ok(!B.allTabs().length && !Object.keys(B.storedUrls()).length, "앱 탭이 곁칸 목록과 주소에 섞이지 않음");
  const side = B.ensureTab("side", url);
  side.view.getWebContentsId = () => 20;
  let claimed = 0;
  const off = B.onTabEvent(e => { if (e.type === "open" && e.from === "side") { claimed++; e.claimed = true; } });
  notify({ guest: 20, url: "https://other.example/" });
  ok(subs === 1 && claimed === 1 && picks().length === 4 && !outside.length, "곁칸 링크는 곁칸에서 한 번만 처리");
  off();
  B.destroyTab("side");
  for (const width of [300, 390, 768, 1440]) {
    app.root.style.width = width + "px";
    resized();
    const strip = q(".v2-bs-strip"), bar = current().querySelector(".v2-bs-bar");
    const link = bar.querySelector("a");
    ok(link.innerText.trim() === (width <= 480 ? "↗" : "기본 브라우저에서 열기 ↗"), width + "px 외부 열기");
    const box = q(".v2-bs-list").getBoundingClientRect();
    const selected = q('[aria-pressed="true"]').getBoundingClientRect();
    ok(selected.right <= box.right + 1 && selected.left >= box.left - 1, width + "px 선택 탭 노출");
    ok(strip.scrollWidth <= strip.clientWidth && bar.scrollWidth <= bar.clientWidth && q(".v2-bs-add").offsetWidth, width + "px 화면 폭");
  }
  q(".v2-bs-tab:last-child .v2-bs-close").click();
  ok(active() === "verify.example", "뒤 탭 닫기");
  picks()[2].dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
  ok(active() === "받은편지함", "활성 탭 닫기");
  notify({ guest: 10, url: "https://other.example/", background: true });
  notify({ guest: 11, url: "https://verify.example/" });
  q(".v2-bs-tab:last-child .v2-bs-close").click();
  ok(active() === "받은편지함", "다른 탭을 건너뛰고 링크를 연 탭으로 복귀");
  q(".v2-bs-tab:last-child .v2-bs-close").click();
  q(".v2-bs-close").click();
  q(".v2-bs-close").click();
  ok(picks().length === 1 && active() === "새 탭" && !mail.isConnected, "마지막 탭을 닫으면 빈 탭");
  const last = current().querySelector("webview");
  last.getWebContentsId = () => 12;
  app.destroy();
  notify({ guest: 12, url });
  ok(!app.root.isConnected && outside.length === 1, "앱 종료 시 링크 등록 해제");
  B.state.me = { vault: false };
  const disabled = B.browserSurface({ url });
  ok(!disabled.root.querySelector(".v2-bs-acts").textContent.includes("암호 관리"), "암호 관리 꺼짐 존중");
  disabled.destroy();
  delete window.livelyDesktop;
  const web = B.browserSurface({ url });
  ok(!web.root.querySelector("webview") && web.root.querySelector(".v2-bs-fallback a").href === url, "일반 웹에서 외부 열기 유지");
  web.destroy();
  return checks;
}

const html = `<!doctype html><meta charset="utf-8">
${copy.map(f => '<link rel="stylesheet" href="' + path.basename(f) + '">').join("")}
<pre id="out"></pre>
<script>${bundle}</script>
<script>
(async () => {
try { out.textContent = JSON.stringify(await (${check})()); }
catch (err) { out.textContent = JSON.stringify({ error: String(err.stack || err) }); }
out.textContent += "\\nENDRESULT";
})();
</script>`;
const assets = {
  "/apps/passwords/ui/main.js": "export const mount = window.B.mount;",
  "/apps/passwords/ui/main.css": readFileSync(path.join(root, "apps/builtin/passwords/ui/passwords.css")),
};
const out = readOut(await dumpDom(chrome, { html, copy, serve: true, assets, prefix: "browser-app-tabs-" }));
assert.ok(out.text, out.out || "결과 없음");
const results = JSON.parse(out.text);
assert.ok(Array.isArray(results), results.error);
console.log("웹 브라우저 앱 탭 " + results.length + "건 통과");
