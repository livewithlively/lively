// #6759 — 앱 화면을 불러오는 파일(web/app-ui.ts)과 앱 화면 빌드(app-ui-build.mjs)의 약속.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { buildAppUi } from "./app-ui-build.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(tmpdir(), "app-ui-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// ── 불러오기 — 앱 모듈과 화면 요소는 흉내, 규칙은 진짜 파일 ──
const APP = "globalThis.T.from = import.meta.url; await globalThis.T.gate; if (globalThis.T.fail) throw new Error('끊김'); export const mount = (...a) => globalThis.T.mount(...a), titleOf = (r) => '창 ' + r, start = () => { globalThis.T.starts++; };";
const ASKED = "export const mount = () => () => {}, start = () => { globalThis.T.starts++; }, functions = { vaultComputer: async () => ({ ok: true, saves: false }) };";
const SCREENS = /const SCREENS = \[([^\]]*)\]/.exec(readFileSync(path.join(root, "web/app-ui.ts"), "utf8"))[1].match(/[\w-]+/g);
const PLAIN = "export const mount = () => () => {};";   // 화면만 있는 앱
const STUB = {
  "./app-kit.js": "",
  "./lib/state.js": "export const state = { get me() { return globalThis.T.me; } };",
  "./lib/widgets.js": "export const errorNote = (e, lead) => lead + ': ' + e.message;",
  "./v2/welcome-film.js": "export const FILMS = ['영상'], openWelcomeFilm = () => {};",
};
async function loader(files = {}) {   // 부를 때마다 새 모듈(받아 둔 것이 없는 상태). files 의 null 은 아직 받을 수 없는 앱
  const { outputFiles } = await build({ entryPoints: [path.join(root, "web/app-ui.ts")], bundle: true, format: "esm", write: false, splitting: false, supported: { "dynamic-import": true },
    plugins: [{ name: "stub", setup(b) {
      b.onResolve({ filter: /./ }, (a) => a.path in STUB ? { path: a.path, namespace: "stub" } : undefined);
      b.onLoad({ filter: /./, namespace: "stub" }, (a) => ({ contents: STUB[a.path] }));
    } }] });
  const dir = mkdtempSync(path.join(tmp, "l-"));
  const put = (id, js) => { mkdirSync(path.join(dir, `apps/${id}/ui`), { recursive: true }); writeFileSync(path.join(dir, `apps/${id}/ui/main.js`), js); };
  for (const [id, js] of Object.entries({ ...Object.fromEntries(SCREENS.map((id) => [id, PLAIN])), learn: APP, passwords: ASKED, distill: "export const mount = () => () => {}, functions = { confirmDistillRun: async (job) => ({ job }) };", ...files })) if (js) put(id, js);
  writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(dir, "app-ui.mjs"), outputFiles[0].text);
  return { ...await import(pathToFileURL(path.join(dir, "app-ui.mjs")).href + "?v=abc"), put };
}
const rootEl = () => ({ kids: [], get firstChild() { return this.kids[0] ?? null; }, replaceChildren(...k) { this.kids = k; } });
const at = (route) => ({ route: () => route, classic: false });
let T, styles, focus;
beforeEach(() => {
  T = globalThis.T = { gate: Promise.resolve(), fail: false, mounts: [], offs: 0, starts: 0, me: { developer_preview: true },
    mount(el, lively) { T.app = lively.app; T.shell = lively.shell; T.mounts.push(lively.shell.route()); el.replaceChildren({ app: T.mounts.length }); return () => { T.offs++; }; } };
  styles = [];
  globalThis.requestIdleCallback = (f) => queueMicrotask(f);
  focus = [];
  globalThis.window = { addEventListener: (_n, f) => { focus.push(f); } };
  globalThis.document = { body: { classList: Object.assign(new Set(["team-boot"]), { remove(c) { this.delete(c); } }) }, createElement: () => Object.assign(rootEl(), { style: {}, remove() {} }), querySelector: () => ({ before: (l) => { styles.push(l.href); queueMicrotask(l.onload); } }) };
});

test("앱을 열면 그 앱의 화면과 스타일을 같은 ?v= 로 받고 지금 주소로 그린다", async () => {
  const ui = await loader(), el = rootEl();
  let route = "#/learn";
  const opening = ui.openAppScreen(el, "learn", { route: () => route, classic: false }, () => true);
  route = "#/learn/docs/wiki";   // 받는 사이 주소가 바뀌었다
  await opening;
  assert.deepEqual(T.mounts, ["#/learn/docs/wiki"]);
  assert.deepEqual([T.shell.films.list, typeof T.shell.films.open], [["영상"], "function"]);   // 사용 가이드가 다시 보는 문을 세우는 영상
  assert.match(T.from, /\/apps\/learn\/ui\/main\.js\?v=abc$/);
  assert.match(styles.join(), /\/apps\/learn\/ui\/main\.css\?v=abc$/);
});

test("컴퍼니 브레인·프로젝트·대시보드는 설치 앱의 입구에서 원래 화면을 연다", async () => {
  const ids = ["company-brain", "projects", "dashboard"];
  const ui = await loader(Object.fromEntries(ids.map(id => [id, APP])));
  T.me = { product_apps: ids.map(id => ({ id, enabled: true, modules: {} })) };
  const el = rootEl();
  for (const [i, route] of ["#/knowledge?cat=1", "#/projects2/t/12", "#/dashboard?tour=1"].entries()) {
    await ui.openAppScreen(el, ids[i], at(route), () => true);
    assert.equal(T.app, ids[i]);
    assert.equal(T.mounts[i], route);
    assert.ok(T.from.endsWith("/apps/" + ids[i] + "/ui/main.js?v=abc"));
  }
});

test("비동기 화면이 준비되기 전에 나가면 뒤늦은 응답이 다음 앱을 덮지 않는다", async () => {
  const ui = await loader({ projects: "export async function mount(...args) { globalThis.T.entered(); await globalThis.T.gate; return globalThis.T.mount(...args); }" });
  const el = rootEl();
  let release;
  T.gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { T.entered = resolve; });
  let current = true;
  const opening = ui.openAppScreen(el, "projects", at("#/projects2/p/12"), () => current);
  await entered;
  current = false;
  el.replaceChildren("다음 앱");
  release();
  await opening;
  assert.deepEqual(el.kids, ["다음 앱"]);
  assert.equal(T.offs, 1);
  assert.equal(ui.appScreenUp(el, "projects"), false);
});

test("받는 사이 칸이 다른 화면의 것이 됐으면 덮지 않는다", async () => {
  const ui = await loader(), el = rootEl();
  const opening = ui.openAppScreen(el, "learn", at("#/learn"), () => false);
  el.replaceChildren("다른 화면");
  await opening;
  assert.deepEqual([el.kids, T.mounts], [["다른 화면"], []]);
});

test("이미 서 있으면 두고, 다른 화면이 그 칸을 썼으면 치우고 다시 그린다", async () => {
  const ui = await loader(), el = rootEl();
  const open = () => ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  await open();
  el.kids[0].replaceChildren("앱이 스스로 다시 그린 화면");
  await open();
  assert.deepEqual([T.mounts.length, T.offs], [1, 0]);
  el.replaceChildren("다른 화면");
  await open();
  assert.deepEqual([T.mounts.length, T.offs, el.kids[0].kids], [2, 1, [{ app: 2 }]]);
});

test("받는 사이 같은 앱을 또 열어도 한 번만 그리고, 떠나면 남는 것이 없다", async () => {
  const ui = await loader(), el = rootEl();
  const open = () => ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  await Promise.all([open(), open()]);
  ui.leaveAppScreen(el);
  assert.deepEqual([T.mounts.length, T.offs], [1, 1]);
});

test("앱이 그리다 던지면 그 칸에 까닭을 말하고, 다시 열 수 있다", async () => {
  const ui = await loader(), el = rootEl(), good = T.mount;
  const open = () => ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  T.mount = () => { throw new Error("그리다 멈춤"); };
  await open();
  assert.match(String(el.kids[0]), /화면을 불러오지 못했습니다.*그리다 멈춤/);
  assert.equal(document.body.classList.has("team-boot"), false, "온보딩 덮개가 까닭을 가린 채 남는다(#6783)");
  T.mount = good;
  await open();
  assert.deepEqual([T.mounts.length, el.kids[0].kids], [1, [{ app: 1 }]]);
});

test("다른 화면으로 가거나 창을 닫으면 한 번 치우고, 같은 앱으로 가면 둔다", async () => {
  const ui = await loader(), el = rootEl();
  await ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  ui.leaveAppScreen(el, "learn"); assert.equal(T.offs, 0);
  ui.leaveAppScreen(el, "sources"); ui.leaveAppScreen(el); assert.equal(T.offs, 1);
});

test("사이드바는 코드와 스타일을 다 받으면 한 번 다시 그리라고 알리고, 받지 못했으면 다음에 그릴 때 또 받는다", async () => {
  T.side = [];
  let styled;
  document.querySelector = () => ({ before: (l) => { styled = l.onload; } });
  const ui = await loader({ sources: null }), drawn = [], rest = () => new Promise((r) => setTimeout(r, 50));
  const draw = () => ui.appScreenSide("sources", () => drawn.push("다시"));
  assert.equal(draw(), null);
  await rest();   // 못 받았다: 한 번만 알리고, 받을 때까지 실패로 남는다
  assert.deepEqual([drawn.splice(0), draw()], [["다시"], "failed"]);
  await rest();
  assert.deepEqual(drawn, []);
  ui.put("sources", PLAIN + " export const side = (redraw) => { globalThis.T.side.push(redraw); return { count: 3 }; };");
  assert.deepEqual([draw(), draw()], ["failed", "failed"]);
  await rest();   // 코드만 왔다
  assert.deepEqual([draw(), drawn, T.side.length], ["failed", [], 0]);
  styled();
  await rest();
  assert.deepEqual([drawn, draw()], [["다시"], { count: 3 }]);
  T.side[0](); assert.equal(drawn.length, 2);   // 앱이 스스로 다시 그리라고 할 때
  assert.equal(ui.appScreenSide("learn", () => {}), null);   // 제 사이드바가 없는 앱
});

test("새 판이 오면 선 앱에 알리고, 치운 앱과 다른 칸에는 알리지 않는다", async () => {
  const ui = await loader(), el = rootEl(), side = rootEl();
  let now = "첫 판", told = 0; const asked = [];
  const desk = { data: () => now, refresh() {}, aside: "오른쪽 칸" };
  const open = () => ui.openAppScreen(el, "learn", { ...at("#/learn"), desk }, () => true);
  ui.tellAppScreen(el);   // 아직 아무 앱도 없다
  await open();
  assert.deepEqual([T.shell.desk.data(), T.shell.desk.aside], ["첫 판", "오른쪽 칸"]);
  const stop = T.shell.desk.onData((again) => { told++; asked.push(again); });
  now = "다음 판"; ui.tellAppScreen(el); ui.tellAppScreen(side);
  assert.deepEqual([told, T.shell.desk.data()], [1, "다음 판"]);
  await open();   // 같은 앱을 또 열면 다시 세우지 않고 다시 열었다고 알린다
  assert.deepEqual([told, T.mounts.length, asked], [2, 1, [false, true]]);
  stop(); ui.tellAppScreen(el);
  assert.equal(told, 2);
  T.shell.desk.onData(() => { told++; });
  ui.leaveAppScreen(el); ui.tellAppScreen(el);
  assert.equal(told, 2);
  await ui.openAppScreen(el, "learn", at("#/learn"), () => true);   // 옛 화면은 desk 를 주지 않는다
  assert.equal(T.shell.desk, undefined);
});

test("셸은 새 판을 받을 때와 다시 읽은 뒤에 알리고, 지난 세션과 휴지통은 그때마다 다시 그린다", async () => {
  const main = readFileSync(path.join(root, "web/v2/main.ts"), "utf8");
  for (const from of ["function applyShell(): void {", "const relist = async ("]) {
    const body = main.slice(main.indexOf(from)); assert.match(body.slice(0, body.indexOf("\n}")), /tellAppScreen\(at\.center\)/, from);
  }
  for (const [id, draw] of [["archive", "renderPast"], ["trash", "renderTrash"]]) {
    const { outputFiles } = await build({ entryPoints: [path.join(root, `apps/builtin/${id}/ui/main.ts`)], bundle: true, format: "esm", write: false,
      plugins: [{ name: "stub", setup(b) {
        b.onResolve({ filter: /^@lively\/shell$/ }, () => ({ path: path.join(root, "web/lib/proj-none.ts") }));
        b.onResolve({ filter: /^\.\/(app\.js|.*\.css)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
        b.onLoad({ filter: /./, namespace: "stub" }, (a) => ({ contents: a.path === "./app.js" ? `export const ${draw} = (host, data, refresh, option) => { globalThis.T.drawn.push(data); globalThis.T.options.push(option); };` : "", loader: "js" }));
      } }] });
    const { mount } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
    const host = new EventTarget(), hear = new Set();
    let now = "첫 판", route = "#/" + id;
    T.drawn = []; T.options = [];
    const off = mount(host, { app: id, shell: { route: () => route,
      desk: { data: () => now, onData: (f) => { hear.add(f); return () => hear.delete(f); }, refresh() {}, aside: {} } } });
    if (id === "trash") {
      assert.equal(getEventListeners(host, "trash-tab").length, 1);
      route = "#/trash?tab=src";
    }
    now = "다음 판"; for (const f of hear) f();
    assert.deepEqual(T.drawn, ["첫 판", "다음 판"], id);
    if (id === "trash") assert.deepEqual(T.options, [undefined, "src"], "기존 휴지통과 원본 앱에서 지정한 탭을 구분한다");
    off(); assert.equal(hear.size, 0, id);
    assert.equal(getEventListeners(host, "trash-tab").length, 0, id);
  }
});

test("받지 못하면 그 칸에 까닭을 말하고, 스타일만 실패했으면 다시 열 때 다시 받는다", async () => {
  const ui = await loader(), el = rootEl();
  const good = globalThis.document.querySelector;
  globalThis.document.querySelector = () => ({ before: (l) => queueMicrotask(l.onerror) });
  await ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  assert.match(String(el.kids[0]), /화면을 불러오지 못했습니다/);
  globalThis.document.querySelector = good;
  await ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  assert.equal(T.mounts.length, 1);
});

test("창 이름은 앱을 받기 전엔 모른다고 하고, 받으면 알린다", async () => {
  const ui = await loader();
  const told = new Promise((ok) => ui.onAppScreenReady(ok));
  assert.equal(ui.appScreenTitle("learn", "#/learn"), null);
  await told;
  assert.equal(ui.appScreenTitle("learn", "#/learn"), "창 #/learn");
});

test("제품이 꺼진 화면과 승인되지 않은 개발 미리보기는 파일·속성·도구를 요청하지 않는다", async () => {
  T.me = { developer_preview: false, product_apps: [
    { id: "company-brain", enabled: true, modules: { distill: false, sources: true, taxonomy: false } },
    { id: "projects", enabled: true, modules: { agile: true } },
    { id: "agent-record", enabled: true, modules: { archive: true, automation: true } },
    { id: "browser", enabled: true, modules: { passwords: false } },
    { id: "builder", enabled: false, modules: {} },
  ] };
  const ui = await loader({ sources: APP, agile: APP, archive: APP, trash: APP });
  await ui.warmAppScreens();
  const warmed = styles.map(s => /\/apps\/([^/]+)\//.exec(s)[1]);
  assert.deepEqual(warmed.sort(), ["agent-record", "agile", "archive", "automation", "company-brain", "projects", "sources", "trash"]);
  const before = styles.length;
  assert.equal(ui.appScreenTitle("builder", "#/builder"), null);
  await ui.openAppScreen(rootEl(), "passwords", at("#/passwords"), () => true);
  await assert.rejects(ui.askAppUi("confirmDistillRun", "x"));
  assert.equal(styles.length, before);
  // 암호 관리의 켬·끔은 웹 브라우저와 별개다.
  ui.put("passwords", APP);
  Object.assign(T.me.product_apps.find(a => a.id === "browser"), { enabled: false, modules: { passwords: true } });
  await ui.openAppScreen(rootEl(), "passwords", at("#/passwords"), () => true);
  assert.equal(T.app, "browser");
  for (const [id, route, owner] of [
    ["sources", "#/sources", "company-brain"], ["agile", "#/agile", "projects"],
    ["archive", "#/archive", "agent-record"], ["trash", "#/trash?app=projects&tab=proj", "projects"],
  ]) {
    await ui.openAppScreen(rootEl(), id, at(route), () => true);
    assert.equal(T.app, owner);
  }
});

test("미리 받아 두면 열 때 더 받지 않고, 받지 못해도 셸로 던지지 않으며 열 때 다시 받는다", async () => {
  const ui = await loader(), el = rootEl();
  let redraws = 0; ui.onAppScreenReady(() => { redraws++; });
  const good = globalThis.document.querySelector;
  globalThis.document.querySelector = () => ({ before: (l) => queueMicrotask(l.onerror) });
  await ui.warmAppScreens();
  globalThis.document.querySelector = good;
  await ui.warmAppScreens();
  assert.deepEqual([styles.length, T.mounts.length, redraws], [SCREENS.length, 0, 0]);   // 창 이름을 물은 사람이 없으면 셸을 다시 그리지 않는다
  await ui.openAppScreen(el, "learn", at("#/learn"), () => true);
  assert.deepEqual([styles.length, T.mounts.length], [SCREENS.length, 1]);
});

test("화면 없이 도는 일은 셸의 본 창에서만, 앱마다 한 번 시작한다", async () => {
  const ui = await loader();
  await ui.openAppScreen(rootEl(), "learn", at("#/learn"), () => true);
  assert.equal(T.starts, 0);   // 떼어 낸 창 · 옛 화면은 앱을 열기만 한다
  await ui.warmAppScreens(); await ui.warmAppScreens();
  assert.equal(T.starts, 2);   // learn · passwords
});

test("본 창이 앱을 받지 못했으면 그 창에 돌아올 때 다시 받아 시작한다", async () => {
  const ui = await loader({ learn: null });
  await ui.warmAppScreens();
  assert.deepEqual([T.starts, focus.length], [1, 1]);   // 받은 앱(passwords)만 시작했다
  ui.put("learn", APP);
  for (const f of focus) f();
  await ui.openAppScreen(rootEl(), "learn", at("#/learn"), () => true);
  assert.equal(T.starts, 2);
});

test("스타일을 받지 못해도 화면 없이 도는 일은 시작하고 셸의 물음에 답한다", async () => {
  const ui = await loader();
  globalThis.document.querySelector = () => ({ before: (l) => queueMicrotask(l.onerror) });
  await ui.warmAppScreens();
  assert.deepEqual(await ui.askAppUi("vaultComputer"), { ok: true, saves: false });
  for (let i = 0; i < 1000 && T.starts < 2; i++) await new Promise((ok) => setTimeout(ok, 5));   // 스타일이 먼저 실패하면 코드는 조금 뒤에 온다
  assert.equal(T.starts, 2);   // learn · passwords
});

test("셸이 앱에 물으면 아직 받지 않은 앱도 받아서 답을 준다. 답할 것이 없거나 받지 못하면 던진다", async () => {
  const ui = await loader({ passwords: null });
  await assert.rejects(ui.askAppUi("vaultComputer"));
  ui.put("passwords", ASKED);
  assert.deepEqual(await ui.askAppUi("vaultComputer"), { ok: true, saves: false });
  await assert.rejects(ui.askAppUi("saveLogin", {}), /답하지 않습니다/);
  assert.deepEqual(await ui.askAppUi("confirmDistillRun", "distill-lanes"), { job: "distill-lanes" });
});

// ── 빌드 ──
test("앱 화면은 한 벌로 묶되 부품과 셸 기능은 셸의 app-kit · app-shell 을 상대 경로로 부른다", async () => {
  const from = path.join(tmp, "builtin"), out = path.join(tmp, "out");
  for (const [p, body] of Object.entries({ "a/ui/main.ts": 'import { el } from "@lively/ui";\nimport { api } from "@lively/shell";\nimport { x } from "./x.js";\nimport "./a.css";\nexport const mount = () => el(x, api);\n', "a/ui/x.ts": 'export const x: string = "안녕";\n', "a/ui/a.css": ".a { color: red; }\n",
    "b/ui/main.ts": "export const mount = () => 1;\n", "c/lively-app.json": "{}" })) { mkdirSync(path.dirname(path.join(from, p)), { recursive: true }); writeFileSync(path.join(from, p), body); }
  assert.deepEqual(await buildAppUi(from, out), ["a", "b"]);
  const js = readFileSync(path.join(out, "a/ui/main.js"), "utf8");
  assert.deepEqual([...js.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort(), ["../../../app-kit.js", "../../../app-shell.js"]);   // public/app/apps/a/ui/ → public/app/
  assert.match(js, /안녕/);
  assert.match(readFileSync(path.join(out, "a/ui/main.css"), "utf8"), /color: red/);
  assert.equal(readFileSync(path.join(out, "b/ui/main.css"), "utf8"), "");
});
