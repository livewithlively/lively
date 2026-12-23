// #6565 — 아이폰 공유 창에서 세션을 보내고 앱으로 돌아오면 홈의 «최근 세션» 에 그 세션이 보인다.
//  종전엔 셸이 목록을 새로 받아도(화면 복귀 · 8초 틱 · 스트림) 홈만 다시 그리지 않아, 홈을 떠났다 와야 보였다(시뮬레이터 실행 51235575723).
//
//  | 새로 받은 목록            | 기대                                             |
//  | 없음 → 세션 하나          | «최근 세션» 이 «최근에 연 앱» 바로 위에 선다     |
//  | 셋 → 더 새것 하나         | 새것이 맨 위 · 여전히 세 줄                      |
//  | 그대로                    | 있던 줄을 갈지 않는다(누르던 줄이 사라지면 안 된다) |
//  | 같은 세션 · 글자만 다름   | 시각 · 이름 · 숫자만 고치고 줄 · 초점은 그대로다 |
//  | 있음 → 없음(휴지통)       | 칸이 사라진다                                    |
//  | 언제나                    | 쓰던 글 · 초점 · 입력칸이 그대로다               |
//  | 홈이 아닌 화면            | 아무것도 하지 않는다                             |
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const root = path.resolve(import.meta.dirname, "..");
//  배선 — 셸이 목록을 맞추는 한 자리(applyShell)가 홈도 맞춘다.
const main = readFileSync(path.join(root, "web/v2/main.ts"), "utf8");
const apply = main.slice(main.indexOf("\nfunction applyShell("), main.indexOf("\n}\n", main.indexOf("\nfunction applyShell(")));
assert.match(apply, /refreshHomeRecents\(at\.center, data\)/, "목록을 새로 받아도 홈의 «최근 세션» 은 그대로다");

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 홈 최근 세션 검증을 건너뜁니다"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { renderHome, refreshHomeRecents } from './web/v2/views.ts';", resolveDir: root },
  bundle: true, format: "iife", globalName: "Home", write: false, platform: "browser", target: "es2020",
  define: { "import.meta.url": "location.href" },
}).outputFiles[0].text;

async function exercise() {
  window.fetch = async () => new Response("{}", { headers: { "Content-Type": "application/json" } });
  const host = document.getElementById("home"), now = Date.now();
  const sess = (id, ago, more = {}) => ({ id, label: "세션 " + id, projectId: null, node: null, live: true, alive: true, owned: true,
    stateKey: "idle", stateLabel: "", lastSeen: now - ago * 60000, raw: { labelSource: "rule" }, ...more });
  const data = (sessions) => ({ sessions, projects: [], loadedAt: now });
  const rows = () => [...host.querySelectorAll(".v2-phone-home-session-title")].map((x) => x.textContent);
  Home.renderHome(host, data([]), { text: "쓰던 글", onChange() {} });
  await new Promise((r) => setTimeout(r, 60));
  const input = host.querySelector(".v2-launch-in"); input.focus();
  const r = { before: host.querySelectorAll(".v2-phone-home-recents").length };
  Home.refreshHomeRecents(host, data([sess("a", 1)]));
  r.one = rows(); r.nextIsApps = !!host.querySelector(".v2-phone-home-recents + .v2-home-apps");
  Home.refreshHomeRecents(host, data([sess("a", 10), sess("b", 20), sess("c", 30)]));
  const three = data([sess("a", 10), sess("b", 20), sess("c", 30)]), kept = host.querySelector(".v2-phone-home-session");
  Home.refreshHomeRecents(host, three);
  r.same = kept === host.querySelector(".v2-phone-home-session") && kept.isConnected;
  //  시간이 흘러 «N분 전» 과 이름만 바뀐 판 — 글자는 새것이고 줄(누르던 곳 · 초점)은 그대로다
  kept.focus(); const was = kept.querySelector("time").textContent;
  Home.refreshHomeRecents(host, data([sess("a", 15, { label: "새 이름" }), sess("b", 25), sess("c", 35, { stateKey: "busy" })]));
  r.later = kept.isConnected && document.activeElement === kept && kept.querySelector("time").textContent !== was && rows()[0] === "새 이름";
  r.laterBusy = host.querySelector(".v2-phone-home-statuses").textContent; input.focus();
  Home.refreshHomeRecents(host, data([...three.sessions, sess("new", 0, { stateKey: "busy" })]));
  r.added = rows(); r.sections = host.querySelectorAll(".v2-phone-home-recents").length;
  r.busy = host.querySelector(".v2-phone-home-statuses").textContent;
  Home.refreshHomeRecents(host, data([sess("a", 10, { trashedAt: "2026-12-23" })]));
  r.gone = host.querySelectorAll(".v2-phone-home-recents").length;
  r.input = input === host.querySelector(".v2-launch-in") && input.isConnected && input.value === "쓰던 글" && document.activeElement === input;
  const other = document.createElement("div"); other.innerHTML = "<p>다른 화면</p>";
  Home.refreshHomeRecents(other, data([sess("a", 1)])); r.other = other.innerHTML;
  return r;
}

const html = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="home"></div><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${exercise})().catch(e => ({ error: String(e.stack || e) })).then(r => {
  document.getElementById("out").textContent = JSON.stringify(r) + "ENDRESULT";
});</script>`;
const out = readOut(await dumpDom(chrome, { html, serve: true, prefix: "home-recents-" }));
assert.ok(out.text, out.out || "홈 최근 세션 결과 없음");
const r = JSON.parse(out.text);
assert.ok(!r.error, r.error);
assert.equal(r.before, 0, "처음엔 세션이 없어 칸도 없다");
assert.deepEqual(r.one, ["세션 a"]);
assert.ok(r.nextIsApps, "«최근 세션» 은 «최근에 연 앱» 바로 위에 선다");
assert.ok(r.same, "바뀐 것이 없으면 줄을 갈지 않는다");
assert.ok(r.later, "같은 세션들이면 글자만 고치고 줄은 두어야 한다 — 누르는 순간 줄이 갈리면 그 누름이 사라진다");
assert.match(r.laterBusy, /작업 중\s*1/);
assert.deepEqual(r.added, ["세션 new", "세션 a", "세션 b"]);
assert.equal(r.sections, 1);
assert.match(r.busy, /작업 중\s*1/);
assert.equal(r.gone, 0, "보일 세션이 없으면 칸을 걷는다");
assert.ok(r.input, "쓰던 글 · 초점이 그대로다");
assert.equal(r.other, "<p>다른 화면</p>");
console.log("ok  앱으로 돌아오면 홈의 최근 세션이 새 목록을 따라온다");
