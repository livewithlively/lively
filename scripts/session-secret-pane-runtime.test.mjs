// #6811 — [환경설정 ▸ 비밀값] 을 실제 크롬에서 돌린다(진짜 설정 창 · 가짜 서버).
//  사양(«상태 × 기대»):
//   비었음                → 그 사실 한 줄과 [추가] 하나
//   있음                 → 줄마다 이름 · 종류 · [수정] 하나. AI 계정과 겹치는 이름은 그 상태를 말한다
//   추가(환경변수)          → 적은 이름 · 종류 · 값으로 한 번 저장 · 목록이 새로 보이고 칸이 닫힌다 · 값은 화면에 남지 않는다
//   추가(파일)            → 여러 줄을 받는다. 종류를 바꿔도 적던 값이 남는다
//   수정                 → 이름은 못 바꾼다 · 값 칸은 비어 있다(서버가 값을 돌려주지 않는다)
//   지우기                → 한 번 더 묻고, 누르면 그 이름으로 한 번 지운다. [취소]면 부르지 않는다
//   이름이나 값이 비었음      → 서버를 부르지 않고 그 칸으로 간다
//   추가인데 이미 있는 이름    → 새 이름만 받으라고(add) 보낸다. 서버의 까닭을 보이고 적던 값이 남는다. 수정은 add 없이 보낸다
//   서버가 거절            → 그 까닭이 칸 안에 보이고 적던 값이 남는다 · 다시 누를 수 있다
//   목록을 못 읽음          → 오류를 말한다
//   64자 이름             → 줄 안에서 접히고 단추는 옆에 있다(좁은 화면에서도)
//   모든 장면             → 가로로 넘치지 않는다 · 글자 13px 이상 · 채운 파란 단추는 많아야 하나(390 · 768 · 1440)
// 실행: npm run build && node scripts/session-secret-pane-runtime.test.mjs      (SHOT=<폴더> 를 주면 장면마다 페이지를 남긴다)
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "02-shell.css", "03-components.css", "13-projects.css", "40-v2.css", "46-v2-me.css", "57-settings-ui.css", "90-dark.css"].map((f) => path.join(ROOT, "public/styles", f));
const bundle = buildSync({
  stdin: { contents: "import { openMeModal } from './web/v2/me-modal.ts'; import { state } from './web/core.ts'; export { openMeModal, state };", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "UI", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

function PAGE_SETUP() {
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  window.sec = (name, type, auto) => ({ name, type: type || "env", auto: auto !== false, updated_at: "2026-12-24T00:00:00Z" });
  window.fetch = async (url, init) => {
    const p = new URL(String(url), location.href).pathname, b = init && init.method === "POST" ? JSON.parse(init.body) : null;
    if (!p.startsWith("/api/ui/me/session-secret")) return J({ ok: true });
    if (b) window.calls.push([p.replace("/api/ui/me/session-secret", ""), b]);
    if (window.srv.fail) return J({ error: window.srv.fail }, 400);
    if (b && b.add && window.srv.list.some((s) => s.name === b.name)) return J({ error: "이미 있는 이름입니다. 목록에서 수정해 주세요." }, 400);
    const rest = window.srv.list.filter((s) => b && s.name !== b.name);
    if (p.endsWith("/delete")) { window.srv.list = rest; return J({ deleted: true }); }
    if (b) { window.srv.list = [...rest, sec(b.name, b.type)].sort((x, y) => (x.name < y.name ? -1 : 1)); return J({ secret: sec(b.name, b.type) }); }
    return J({ secrets: window.srv.list });
  };
  UI.state.me = { userId: "me", name: "시험", role: "member", scopes: [] };
  window.sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  window.txt = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : null);
  window.pane = () => [...document.querySelectorAll(".v2me-pane")].find((x) => !x.hidden && txt(x.querySelector("h2")) === "비밀값");
  window.$$ = (s) => [...pane().querySelectorAll(s)];
  window.press = async (t) => { const b = $$("button").filter((x) => txt(x) === t).pop(); b.click(); await sleep(80); };
  window.fld = (label) => pane().querySelector(`[aria-label="${label}"]`);
  window.type = (label, v) => { const f = fld(label); f.value = v; f.dispatchEvent(new Event(f.tagName === "SELECT" ? "change" : "input", { bubbles: true })); };
  window.scene = async (list, fail) => {
    document.querySelector(".v2me-x, [aria-label='닫기']")?.click(); await sleep(30);
    if (pane()) throw new Error("앞 장면의 창이 남아 있다");
    window.srv = { list: list || [], fail }; window.calls = [];
    UI.openMeModal({ tab: "secret" });
    for (let i = 0; i < 400 && (!pane() || pane().querySelector(".loading-caption, .skeleton, [aria-busy=true]")); i++) await sleep(25);
    await sleep(60);
  };
  window.some = () => [sec("GCP_KEY", "file"), sec("NPM_TOKEN"), sec("OPENAI_API_KEY", "env", false)];
}
async function PAGE_MAIN() {
  const R = {}, look = () => {
    const c = document.querySelector(".v2me-cont") || pane();
    return {
      rows: $$(".v2ac-rw").map((r) => [txt(r.querySelector("b")), txt(r.querySelector(".v2ac-ml")), txt(r.querySelector(".v2ac-st")), [...r.querySelectorAll("button")].map(txt)]),
      foot: $$(".v2ac-ft").map((f) => [txt(f.querySelector("b")), txt(f.querySelector("button"))]), box: $$(".v2ac-sub").length, buttons: $$(".v2ac-sub button").map(txt),
      over: c.scrollWidth - c.clientWidth, blue: $$(".btn-primary").length,
      small: $$("*").filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 13).map(txt),
    };
  };
  const step = async (k, f) => { try { R[k] = await f(); } catch (e) { R[k] = { err: String((e && e.stack) || e).slice(0, 400) }; } };
  const field = (l) => { const f = fld(l); return f && [f.tagName, f.type, f.value, f.disabled]; };
  await step("empty", async () => { await scene(); return look(); });
  await step("list", async () => { await scene(some()); return look(); });
  await step("long", async () => { await scene([sec("N".repeat(64), "env", false)]); const r = pane().querySelector(".v2ac-rw").getBoundingClientRect(), b = $$(".v2ac-rw button")[0].getBoundingClientRect(); return { ...look(), inside: b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom, beside: b.left >= pane().querySelector(".v2ac-tx").getBoundingClientRect().right }; });
  await step("add", async () => {
    await scene(some()); await press("추가"); const form = look(), at = document.activeElement === fld("이름"), v = field("값"), line = getComputedStyle(pane().querySelector(".v2ac-bx > :last-child")).borderTopWidth, gap = pane().querySelector(".v2ac-sub").getBoundingClientRect().top - pane().querySelector(".v2ac-bx > :last-child").getBoundingClientRect().top;
    type("이름", " DEPLOY_KEY "); type("값", "  s3cret  "); await press("저장");
    return { form, at, v, line, gap, calls: window.calls, after: look(), leak: pane().innerHTML.includes("s3cret") };
  });
  await step("file", async () => {
    await scene(); await press("추가"); type("이름", "CERT"); type("값", "첫 줄"); type("종류", "file"); const kept = field("값");
    type("값", "첫 줄\n둘째 줄"); const form = look(); await press("저장"); return { kept, form, calls: window.calls };
  });
  await step("edit", async () => {
    await scene(some()); await $$(".v2ac-rw button")[0].click(); await sleep(60); const form = look(), f = [field("이름"), field("종류"), field("값")];
    type("값", "새 값"); await press("저장"); return { form, f, calls: window.calls };
  });
  await step("remove", async () => {
    await scene(some()); $$(".v2ac-rw button")[1].click(); await sleep(60); await press("지우기"); const ask = look(); await press("취소"); const none = window.calls.length, back = look();
    $$(".v2ac-rw button")[1].click(); await sleep(60); await press("지우기"); await press("지우기"); return { ask, none, back: back.box, calls: window.calls, after: look().rows.map((r) => r[0]) };
  });
  await step("blank", async () => {
    await scene(); await press("추가"); await press("저장"); const a = document.activeElement === fld("이름"); type("이름", "A"); type("값", "  "); await press("저장");
    return { a, b: document.activeElement === fld("값"), calls: window.calls };
  });
  await step("taken", async () => {
    await scene(some()); await press("추가"); type("이름", " NPM_TOKEN "); type("값", "새 값"); await press("저장");
    const say = txt(pane().querySelector(".v2ac-say")), kept = [field("이름")[2], field("값")[2]]; type("이름", "NPM_TOKEN_2"); await press("저장");
    return { say, kept, calls: window.calls.map((c) => [c[1].name, c[1].add]), after: look().box };
  });
  await step("refused", async () => {
    await scene(some()); await press("추가"); type("이름", "PATH"); type("값", "x"); window.srv.fail = "PATH 은(는) 세션이 쓰는 이름입니다"; await press("저장");
    const say = txt(pane().querySelector(".v2ac-say")), kept = [field("이름")[2], field("값")[2]]; window.srv.fail = null; type("이름", "OK_NAME"); await press("저장");
    return { say, kept, calls: window.calls.map((c) => c[1].name), after: look().box };
  });
  await step("down", async () => { await scene([], "x"); return { said: /불러오지 못했습니다/.test(txt(pane())), buttons: $$("button").map(txt) }; });
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}
const links = CSS.map((f) => `<link rel=stylesheet href="${path.basename(f)}">`).join("");
const html = (main) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">${links}<body><pre id=out hidden></pre><div id=toasts></div><script>${bundle.replaceAll("</script", "<\\/script")}</script><script>(${PAGE_SETUP})();${main}</script>`;
if (process.env.SHOT) {
  mkdirSync(process.env.SHOT, { recursive: true });
  for (const f of CSS) writeFileSync(path.join(process.env.SHOT, path.basename(f)), readFileSync(f));
  const S = { empty: "scene()", long: "scene([sec('N'.repeat(64), 'env', false), ...some()])", list: "scene(some())", add: "scene(some()).then(() => press('추가'))", edit: "scene(some()).then(() => $$('.v2ac-rw button')[0].click())", remove: "scene(some()).then(() => { $$('.v2ac-rw button')[1].click(); return press('지우기'); })" };
  for (const [k, js] of Object.entries(S)) writeFileSync(path.join(process.env.SHOT, `${k}.html`), html(js));
}

for (const size of ["390,844", "768,1000", "1440,900"]) {
  const got = readOut(await dumpDom(chrome, { html: html(`(${PAGE_MAIN})()`), serve: true, copy: CSS, prefix: "session-secret-", virtualTimeBudget: 30000, args: [`--window-size=${size}`], timeoutMs: 90000 }));
  assert.ok(got.text, `결과가 없다(${size}): ${got.out}`);
  const R = JSON.parse(got.text), at = (name) => `${name} (${size})`;
  for (const [k, v] of Object.entries(R)) assert.equal(v.err, undefined, at(k));
  const rows = [["GCP_KEY", "파일", null, ["수정"]], ["NPM_TOKEN", "환경변수", null, ["수정"]], ["OPENAI_API_KEY", "환경변수", "AI 계정과 겹쳐 자동으로 전달하지 않음", ["수정"]]];
  assert.deepEqual([R.empty.rows, R.empty.foot], [[], [["저장한 비밀값이 없습니다", "추가"]]], at("비었음"));
  assert.deepEqual([R.list.rows, R.list.foot, R.list.box], [rows, [["", "추가"]], 0], at("있음"));
  assert.deepEqual([R.long.inside, R.long.beside], [true, true], at("64자 이름 — 단추가 이름 옆에 있다"));
  assert.deepEqual([R.add.form.buttons, R.add.form.foot, R.add.at, R.add.v], [["취소", "저장"], [], true, ["INPUT", "password", "", false]], at("추가 — 칸"));
  assert.ok(R.add.line === "1px" && R.add.gap >= 12, `${at("추가 — 칸이 윗줄과 나뉜다")} 선 ${R.add.line} · 사이 ${R.add.gap}px`);
  assert.deepEqual([R.add.calls, R.add.after.rows.map((r) => r[0]), R.add.after.box, R.add.leak], [[["", { name: "DEPLOY_KEY", type: "env", value: "  s3cret  ", add: true }]], ["DEPLOY_KEY", "GCP_KEY", "NPM_TOKEN", "OPENAI_API_KEY"], 0, false], at("추가 — 저장"));
  assert.deepEqual([R.file.kept, R.file.calls], [["TEXTAREA", "textarea", "첫 줄", false], [["", { name: "CERT", type: "file", value: "첫 줄\n둘째 줄", add: true }]]], at("파일"));
  assert.deepEqual([R.edit.f, R.edit.form.buttons, R.edit.calls], [[["INPUT", "text", "GCP_KEY", true], ["SELECT", "select-one", "file", false], ["TEXTAREA", "textarea", "", false]], ["지우기", "취소", "저장"], [["", { name: "GCP_KEY", type: "file", value: "새 값", add: false }]]], at("수정"));
  assert.deepEqual([R.remove.ask.buttons, R.remove.none, R.remove.back, R.remove.calls, R.remove.after], [["취소", "지우기"], 0, 0, [["/delete", { name: "NPM_TOKEN" }]], ["GCP_KEY", "OPENAI_API_KEY"]], at("지우기"));
  assert.deepEqual(R.blank, { a: true, b: true, calls: [] }, at("비운 채 저장"));
  assert.deepEqual(R.taken, { say: "이미 있는 이름입니다. 목록에서 수정해 주세요.", kept: [" NPM_TOKEN ", "새 값"], calls: [["NPM_TOKEN", true], ["NPM_TOKEN_2", true]], after: 0 }, at("이미 있는 이름"));
  assert.deepEqual(R.refused, { say: "PATH 은(는) 세션이 쓰는 이름입니다", kept: ["PATH", "x"], calls: ["PATH", "OK_NAME"], after: 0 }, at("거절"));
  assert.deepEqual(R.down, { said: true, buttons: [] }, at("못 읽음"));
  for (const [k, v] of Object.entries({ empty: R.empty, list: R.list, long: R.long, add: R.add.form, file: R.file.form, edit: R.edit.form, remove: R.remove.ask })) {
    assert.ok(v.over <= 0 && v.blue <= 1 && !v.small.length, `${at(k)} 넘침 ${v.over}px · 파란 단추 ${v.blue} · 작은 글자 ${v.small}`);
  }
  console.log(`ok  ${size} — 장면 ${Object.keys(R).length}개`);
}
