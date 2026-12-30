// #6759 — 커스텀 앱의 뼈대(create-lively-app.mjs)와 묶기(pack-lively-app.mjs). 기본 앱의 폴더를 그대로 커스텀 앱으로 설치할 수 있다.
//  화면은 설치된 앱과 같은 조건(액자에 글로 실은 한 장 · 같은 CSP)으로 크롬에서 돌린다. 크롬이 없으면 그 시험만 건너뛴다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";
import { BREATHE_URL, dumpDom, findChrome, readOut } from "./headless-chrome.mjs";
import { packApp } from "./pack-lively-app.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const dist = (f) => import(pathToFileURL(path.join(ROOT, "dist", f)).href);
const { loadAppPackage } = await dist("apps/loader.js");
const csp = (await dist("apps/app-front-page.js")).appPageCsp().replaceAll("'self'", "'none'");   // 액자에 글로 싣는 화면의 규칙(web/v2/app-ui.ts buildCsp)
const tmp = mkdtempSync(path.join(tmpdir(), "pack-app-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const chrome = findChrome(), needsChrome = { skip: chrome ? false : "크롬을 못 찾았다(CHROME_BIN)" };

const create = (id, ...more) => { const dir = path.join(tmp, id); execFileSync(process.execPath, [path.join(ROOT, "scripts/create-lively-app.mjs"), id, dir, ...more]); return dir; };
const tsc = (dir) => execFileSync(process.execPath, [path.join(ROOT, "node_modules/typescript-native/bin/tsc"), "-p", dir], { stdio: ["ignore", "inherit", "inherit"] });
const edit = (file, f) => writeFileSync(file, f(readFileSync(file, "utf8")));
/** 기본 앱 폴더를 복사해 id 를 바꾸고 화면 자리를 적는다. */
const asCustom = (builtin, id) => {
  const dir = path.join(tmp, id);
  cpSync(path.join(ROOT, "apps/builtin", builtin), dir, { recursive: true });
  edit(path.join(dir, "lively-app.json"), (s) => JSON.stringify({ ...JSON.parse(s), id, system: undefined, ui: { pages: [{ key: "main", title: "안내", entry: "dist/index.html" }] } }));
  return dir;
};
/** 설치된 화면을 라이블리처럼 액자에 글로 실어 연다(web/v2/app-ui.ts srcdocFrame). fake = window.lively 를 만드는 글 · probe = 화면이 선 뒤 재는 함수. */
async function open(html, fake, probe) {
  const head = `<meta http-equiv="Content-Security-Policy" content="${csp}"><script>window.lively = ${fake}; window.ERR = []; addEventListener("error", (e) => ERR.push(e.message)); addEventListener("unhandledrejection", (e) => ERR.push(String(e.reason)));
    addEventListener("load", async () => { let r; try { r = await (${probe})(); } catch (e) { r = { threw: String(e.stack) }; } parent.postMessage(JSON.stringify({ ...r, errors: ERR }), "*"); });</script>`;
  const doc = html.replace(/<!doctype[^>]*>/i, (m) => m + head).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const page = `<!doctype html><meta charset="utf-8"><pre id="out">기다리는 중</pre><script>let done = false; addEventListener("message", (e) => { done = true; document.getElementById("out").textContent = e.data + "END" + "RESULT"; });
    (async () => { for (let i = 0; i < 400 && !done; i++) { await new Promise((ok) => setTimeout(ok, 20)); await fetch("${BREATHE_URL}"); } })();</script>
    <iframe sandbox="allow-scripts allow-forms" style="width:1280px;height:800px" srcdoc="${doc}"></iframe>`;
  const { text, out } = readOut(await dumpDom(chrome, { html: page, prefix: "pack-app-" }));
  assert.ok(text, `화면이 결과를 내지 않았다: ${out}`);
  return JSON.parse(text);
}

test("뼈대는 기본 앱과 같은 모양이고, 만들자마자 설치된다", async () => {
  const dir = create("todo-a"), app = await loadAppPackage(dir);
  for (const f of ["lively-app.json", "ui/index.html", "ui/main.ts", "README.md"]) assert.ok(existsSync(path.join(dir, f)) && existsSync(path.join(ROOT, "apps/builtin/learn", f)), f);
  assert.ok(!existsSync(path.join(dir, "server")) && !app.manifest.web);
  const [page] = app.uiAssets;
  assert.equal(page.entry, "dist/index.html");
  assert.doesNotMatch(page.html, /(?:src|href)="\.|from ?"/);   // 한 장이다
});

test("뼈대의 코드는 함께 넣어 준 타입으로 검사를 지난다", () => {
  const dir = create("todo-types", "--server");
  tsc(dir);
});

const TODO = `{ ready: Promise.resolve({}), store: { rows: [{ id: 1, body: "앞의 일", done: true }], async query() { return this.rows; }, async insert(_t, r) { this.rows = [...this.rows, { id: 2, ...r }]; } } }`;
const useTodo = async () => {
  const wait = () => new Promise((ok) => setTimeout(ok, 50)), list = () => [...document.querySelectorAll("li span")].map((s) => [s.textContent, s.className]);
  await wait();
  const before = list();
  document.querySelector("input").value = " 새 일 ";
  document.querySelector("form").requestSubmit();
  await wait();
  return { before, after: list() };
};
const TODO_OK = { before: [["앞의 일", "done"]], after: [["앞의 일", "done"], ["새 일", ""]], errors: [] };

test("뼈대의 화면이 설치된 조건에서 할 일을 보여 주고 더한다", needsChrome, async () => {
  const [page] = (await loadAppPackage(create("todo-run"))).uiAssets;
  assert.deepEqual(await open(page.html, TODO, useTodo), TODO_OK);
});

test("코드에 HTML 글자가 있거나 틀에 주석이 있어도 화면이 뜬다", needsChrome, async () => {
  const dir = create("todo-html");
  edit(path.join(dir, "ui/main.ts"), (s) => `${s}\n(window as unknown as { S: unknown }).S = ['<!--<script>', /<!--/u.test('<!--'), '</script>', "$&"];\n`);
  edit(path.join(dir, "ui/app.css"), (s) => `${s}\nh1::after { content: "</style>"; }\n`);
  edit(path.join(dir, "ui/index.html"), (s) => s.replace('<div id="root">', `<!-- <script type="module">old()</script> <img src="old.png"> -->\n<div id="root">`).replace('<link rel="stylesheet" href="./main.css">', "<link href='./main.css' rel='stylesheet' />"));
  await packApp(dir);
  const r = await open(readFileSync(path.join(dir, "dist/index.html"), "utf8"), TODO, `async () => ({ ...await (${useTodo})(), S, color: getComputedStyle(document.querySelector("form button")).backgroundColor })`);
  assert.deepEqual(r, { ...TODO_OK, S: ["<!--<script>", true, "</script>", "$&"], color: "rgb(45, 107, 240)" });
});

test("링크는 앱이 먼저 다루고, 앱이 뜨는 중이거나 target=_self 여도 앱 안에서 옮긴다", needsChrome, async () => {
  const dir = create("todo-links");
  edit(path.join(dir, "ui/main.ts"), (s) => `${s}\naddEventListener('click', (e) => { if ((e.target as Element).id === 'mine') e.preventDefault(); });\nawait new Promise(() => {});\n`);
  edit(path.join(dir, "ui/index.html"), (s) => s.replace('<div id="root">', '<a id="mine" href="#/mine">가</a><a id="self" target="_self" href="#/self">나</a>\n<div id="root">'));
  await packApp(dir);
  const r = await open(readFileSync(path.join(dir, "dist/index.html"), "utf8"), TODO, async () => {
    const go = async (id) => { document.getElementById(id).click(); await new Promise((ok) => setTimeout(ok, 50)); return location.hash; };
    return { mine: await go("mine"), self: await go("self") };
  });
  assert.deepEqual(r, { mine: "", self: "#/self", errors: [] });
});

test("서버가 있는 뼈대는 한 서버가 화면과 주소를 함께 낸다", async () => {
  const dir = create("todo-b", "--server"), app = await loadAppPackage(dir);
  const [cmd, ...args] = app.manifest.web.server.start.split(" ");
  assert.equal(cmd, "node");
  const child = spawn(process.execPath, args, { cwd: dir, env: { ...process.env, PORT: "0", LIVELY_GUARD_KEY: "" }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const port = await new Promise((ok, no) => { child.once("exit", (c) => no(new Error(`서버가 끝났다(${c})`))); child.stdout.on("data", (d) => { const m = /"port":(\d+)/.exec(d); if (m) ok(m[1]); }); });
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { headers: { "x-lively-member": "hana" } }); return [r.status, r.headers.get("content-type"), await r.text()]; };
    assert.deepEqual(await get("/"), [200, "text/html; charset=utf-8", readFileSync(path.join(dir, "dist/index.html"), "utf8")]);
    assert.deepEqual(await get("/hello"), [200, "application/json; charset=utf-8", '{"hello":"hana"}']);
    assert.equal((await get("/none"))[0], 404);
  } finally { child.kill(); }
});

test("기본 앱 «사용 가이드» 폴더를 id 만 바꿔 커스텀 앱으로 묶으면 화면이 뜬다", needsChrome, async () => {
  const dir = asCustom("learn", "guide-copy");
  await packApp(dir);
  const [page] = (await loadAppPackage(dir)).uiAssets;
  const r = await open(page.html, "{ ready: Promise.resolve({}) }", async () => {
    await new Promise((ok) => setTimeout(ok, 200));
    const top = document.querySelector("#root .gd-top");
    //  #6917 가이드를 다시 지은 뒤: 첫 화면에서 「설명서」 갈래로 간 다음 문서 하나를 연다(앱 안 이동 두 번).
    const title = () => document.querySelector("#root .gd-h1")?.textContent;
    document.querySelector('#root a.gd-tab[href="#/learn/docs"]').click();
    await new Promise((ok) => setTimeout(ok, 200));
    const index = title();
    document.querySelector('#root a[href="#/learn/docs/wiki"]').click();
    await new Promise((ok) => setTimeout(ok, 200));
    //  문서의 절은 접힌 채로 그려진다. 접힌 본문은 보이는 글에 들지 않으므로, 절 하나를 눌러 펼친 뒤에 글이 늘었는지 본다.
    const secs = [...document.querySelectorAll("#root details.gd-sec")];
    const seen = () => document.querySelector("#root").innerText.length;
    const folded = secs.length > 3 && secs.every((d) => !d.open);
    const before = seen();
    secs[0]?.querySelector("summary")?.click();
    await new Promise((ok) => setTimeout(ok, 100));
    return { moved: [index, location.hash, title()], folded, opened: !!secs[0]?.open && seen() > before + 50,
      appStyle: top && getComputedStyle(top).height, kitStyle: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() !== "" };
  });
  assert.deepEqual(r, { moved: ["설명서", "#/learn/docs/wiki", "위키"], folded: true, opened: true, appStyle: "52px", kitStyle: true, errors: [] });
});

test("설치 파일에 만든 사람의 폴더 이름이 남지 않는다", async (t) => {
  const dir = create("todo-names", "--server");
  for (const at of ["ui/main.ts", "server/index.ts"]) {
    const lib = path.join(dir, path.dirname(at), "lib.cjs");
    writeFileSync(lib, "module.exports = { one: 1 };\n");
    edit(path.join(dir, at), (s) => `import lib from './lib.cjs';\n${at === "ui/main.ts" ? "import { el } from '@lively/ui';\nvoid el('p', {});\n" : ""}${s}\nconsole.log(lib.one);\n`);
  }
  const linkRoot = mkdtempSync(path.join(tmpdir(), "pack-app-link-"));
  t.after(() => rmSync(linkRoot, { recursive: true, force: true }));
  const linkedParent = path.join(linkRoot, "app-parent");
  symlinkSync(realpathSync(tmp), linkedParent, "junction");
  for (const [label, input] of [["원래 경로", dir], ["상위 폴더의 별칭 경로", path.join(linkedParent, path.basename(dir))]]) {
    await t.test(label, async () => {
      const files = await packApp(input);
      assert.ok(files.includes("server.mjs"), "서버 설치 파일을 만들지 않았다");
      for (const f of files) {
        const made = readFileSync(path.join(dir, "dist", f), "utf8");
        for (const word of [path.basename(tmp), path.basename(linkRoot), "todo-names/", path.basename(ROOT) + "/", "web/lib/"]) assert.ok(!made.includes(word), `${f}: ${word}`);
      }
    });
  }
});

test("묶을 수 없으면 까닭을 말하고 앞의 dist 를 그대로 둔다", async () => {
  const dir = create("todo-c"), main = path.join(dir, "ui/main.ts"), html = path.join(dir, "ui/index.html"), manifest = path.join(dir, "lively-app.json");
  const made = readFileSync(path.join(dir, "dist/index.html"), "utf8"), good = Object.fromEntries([main, html, manifest].map((f) => [f, readFileSync(f, "utf8")]));
  const refuses = async (file, f, why) => { edit(file, f); await assert.rejects(packApp(dir), why); writeFileSync(file, good[file]); assert.equal(readFileSync(path.join(dir, "dist/index.html"), "utf8"), made); };
  await refuses(main, (s) => `import { api } from '@lively/shell';\nvoid api;\n${s}`, /기본 앱만 쓸 수 있습니다/);
  await refuses(html, (s) => s.replace("<div", '<script src="./extra.js"></script><div'), /extra\.js/);
  await refuses(html, (s) => s.replace("./main.css", "./other.css"), /main\.css/);
  await refuses(html, (s) => s.replace("<div", "<img src='logo.png'><div"), /logo\.png/);
  await refuses(html, (s) => s.replace("</html>", "<script type='module'>import './main.js';</script></html>"), /하나씩/);
  await refuses(manifest, (s) => s.replace("dist/index.html", "ui/index.html"), /dist\/index\.html/);
  await refuses(manifest, (s) => s.replace('"ui"', '"web": { "server": { "start": "node dist/lively-server.mjs dist/server.mjs" } },\n  "ui"'), /server\/index\.ts/);
  writeFileSync(path.join(dir, "ui/main.css"), "");
  await refuses(main, (s) => s, /ui\/main\.css/);
});

test("서버가 틀리면 화면도 새로 쓰지 않고, 서버를 뺀 앱에는 옛 서버가 남지 않는다", async () => {
  const dir = create("todo-d", "--server"), page = () => readFileSync(path.join(dir, "dist/index.html"), "utf8"), made = page();
  edit(path.join(dir, "ui/app.css"), (s) => s + "p { margin: 7px; }\n");
  edit(path.join(dir, "server/index.ts"), (s) => s + "}");
  await assert.rejects(packApp(dir));
  assert.equal(page(), made);
  rmSync(path.join(dir, "server"), { recursive: true });
  edit(path.join(dir, "lively-app.json"), (s) => JSON.stringify({ ...JSON.parse(s), web: undefined }));
  assert.deepEqual(await packApp(dir), ["index.html"]);
  assert.notEqual(page(), made);
  assert.deepEqual(["server.mjs", "lively-server.mjs"].filter((f) => existsSync(path.join(dir, "dist", f))), []);
});

test("만들어진 앱에서 @lively/ui 를 가져와도 타입 검사를 지난다", () => {
  const dir = create("todo-kit");
  edit(path.join(dir, "ui/main.ts"), (s) => `import { toast } from '@lively/ui';\n${s}\ntoast('안녕');\n`);
  tsc(dir);
});
