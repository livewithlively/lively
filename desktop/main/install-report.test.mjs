// 설치가 끝났다고 받기 화면에 알리기 (#6783)
//  실행: node --test desktop/main/install-report.test.mjs
//   R1 ★ 가장 최근에 받은 설치 파일의 이름에 붙은 여덟 글자로 한 번, 그 글자와 끝났다는 것만 자기 서버에 보낸다
//   R2 한 시간이 지난 것 · 글자가 없는 이름 · 다른 파일 · 폴더 없음 · 서버 실패에는 조용하다
//   R3 ★ 맥 · 리눅스에서는 다운로드 폴더를 읽지 않는다(맥은 폴더 접근을 묻는 창이 뜬다)
//   W1 앱이 뜰 때 설치본에서만 부른다
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { reportInstalled } from "./install-report.mjs";

const NOW = 1_800_000_000_000, MIN = 60_000;
/** files: { 이름: 몇 분 전에 받았나 } */
const rig = (files, o = {}) => {
  const sent = [], reads = [], base = (f) => f.split(/[\\/]/).pop();
  return { sent, reads, run: () => reportInstalled({ platform: "win32", downloads: "/d", cloudUrl: "https://qa.lvly.io", now: NOW,
    readdir: (d) => { reads.push(d); if (o.noDir) throw new Error("ENOENT"); return Object.keys(files); },
    stat: (f) => { const m = files[base(f)]; if (m == null) throw new Error("ENOENT"); const t = NOW - m * MIN; return { mtimeMs: t, birthtimeMs: t }; },
    post: async (u, init) => { sent.push([u, init.method, init.body]); if (o.down) throw new Error("offline"); return { ok: !o.unknown }; }, ...o.over }) };
};

test("R1 ★ 가장 최근에 받은 설치 파일의 글자로 한 번 알린다", async () => {
  const r = rig({ "Lively-QA-Setup-old12345.exe": 9, "Lively-QA-Setup-ab12cd34.exe": 2, "report.pdf": 1, "Lively-QA-Setup.exe": 1 });
  assert.equal(await r.run(), true);
  assert.deepEqual(r.sent, [["https://qa.lvly.io/dl/install", "POST", JSON.stringify({ code: "ab12cd34", phase: "done" })]]);
  for (const n of ["Lively-Setup-ab12cd34.exe", "Lively-Setup-ab12cd34 (1).exe", "Lively-Setup-ab12cd34(2).exe"]) {
    const x = rig({ [n]: 3 }); assert.equal(await x.run(), true, n); assert.equal(JSON.parse(x.sent[0][2]).code, "ab12cd34", n);
  }
  const gone = rig({ "Lively-Setup-gone1234.exe": null, "Lively-Setup-ab12cd34.exe": 3 }); assert.equal(await gone.run(), true, "읽지 못한 파일에서 멈췄다");
});

test("R2 알릴 것이 없거나 못 알려도 조용하다", async () => {
  for (const f of [{}, { "Lively-Setup-ab12cd34.exe": 61 }, { "Lively-Setup.exe": 1 }, { "Lively-Setup-0.1.465.exe": 1 }, { "My-Lively-Setup-ab12cd34.exe": 1 }, { "Lively-Setup-ab12cd34.exe.crdownload": 1 }, { "Lively-Setup-ab12cd345.exe": 1 }]) {
    const r = rig(f); assert.equal(await r.run(), false); assert.deepEqual(r.sent, [], JSON.stringify(f));
  }
  assert.equal(await rig({}, { noDir: true }).run(), false);
  const down = rig({ "Lively-Setup-ab12cd34.exe": 1 }, { down: true }); assert.equal(await down.run(), false); assert.equal(down.sent.length, 1);
  assert.equal(await rig({ "Lively-Setup-ab12cd34.exe": 1 }, { unknown: true }).run(), false);
});

test("R3 ★ 맥 · 리눅스에서는 다운로드 폴더를 읽지 않는다", async () => {
  for (const platform of ["darwin", "linux"]) { const r = rig({ "Lively-Setup-ab12cd34.exe": 1 }, { over: { platform } }); assert.equal(await r.run(), false); assert.deepEqual([r.reads, r.sent], [[], []]); }
});

test("W1 앱이 뜰 때 설치본에서만 부른다", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /try \{ if \(app\.isPackaged\) void reportInstalled\(\{ platform: process\.platform, downloads: app\.getPath\("downloads"\), cloudUrl: cloudUrl\(\) \}\);/);
  assert.equal(main.match(/reportInstalled\(/g).length, 1);
});
