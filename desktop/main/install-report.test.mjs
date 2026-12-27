// 설치가 끝났다고 받기 화면에 알리기 (#6783)
//  실행: node --test desktop/main/install-report.test.mjs
//   Z1 ★ Zone.Identifier 의 주소가 우리 서버의 윈도우 받기 주소일 때만 번호를 읽는다 — 다른 서버 · 다른 경로 · 번호 없음 · 꼴이 다른 번호는 버린다
//   Z2 운영은 app.lvly.io(기계 주소)를 알고, 사람은 lvly.io 에서 받는다 — 받은 그 주소로 알린다
//   R1 ★ 방금 받은 설치 파일의 번호로 한 번, 번호와 끝났다는 것만 보낸다. 가장 최근 것을 고른다
//   R2 한 시간이 지난 것 · 다른 이름의 파일 · 표시가 없는 파일 · 폴더 없음 · 서버 실패에는 조용하다
//   R3 ★ 맥 · 리눅스에서는 다운로드 폴더를 읽지 않는다(맥은 폴더 접근을 묻는 창이 뜬다)
//   W1 앱이 뜰 때 설치본에서만 부른다
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { reportInstalled, reportTarget } from "./install-report.mjs";

const QA = "https://qa.lvly.io", P = "abcdefghij0123456789wxyz", P2 = "zyxw9876543210jihgfedcba";
const zone = (url, ref = "") => `[ZoneTransfer]\r\nZoneId=3\r\n${ref ? `ReferrerUrl=${ref}\r\n` : ""}HostUrl=${url}\r\n`;
const url = (pid = P, host = "qa.lvly.io") => `https://${host}/dl/desktop/win?pid=${pid}`;

test("Z1 ★ 우리 서버의 윈도우 받기 주소에서만 번호를 읽는다", () => {
  assert.deepEqual(reportTarget(zone(url(), "https://qa.lvly.io/ready"), QA), { origin: QA, pid: P });
  for (const bad of [url(P, "qa.lvly.io.evil.test"), url(P, "evil.test"), url(P, "lvly.io"), url().replace("https", "http"), url().replace("/win", "/mac"), url().replace("/dl/desktop/win", "/x"), "https://qa.lvly.io/dl/desktop/win", url("short"), url("a b"), "about:internet", "https://"])
    assert.equal(reportTarget(zone(bad), QA), null, bad);
  for (const none of ["", null, undefined, "[ZoneTransfer]\r\nZoneId=3\r\n"]) assert.equal(reportTarget(none, QA), null);
  assert.equal(reportTarget(zone(url()), "아님"), null);
});

test("Z2 운영 — 사람이 받은 주소로 알린다", () => {
  assert.deepEqual(reportTarget(zone(url(P, "lvly.io")), "https://app.lvly.io"), { origin: "https://lvly.io", pid: P });
  assert.deepEqual(reportTarget(zone(url(P, "app.lvly.io")), "https://app.lvly.io"), { origin: "https://app.lvly.io", pid: P });
  assert.equal(reportTarget(zone(url()), "https://app.lvly.io"), null, "★ 운영 앱이 시험 서버에 알린다");
});

const NOW = 1_800_000_000_000, MIN = 60_000;
/** files: { 이름: [몇 분 전, Zone.Identifier] } */
const rig = (files, o = {}) => {
  const sent = [], reads = [], base = (f) => f.split(/[\\/]/).pop();
  return { sent, reads, run: () => reportInstalled({ platform: "win32", downloads: "/d", cloudUrl: QA, now: NOW,
    readdir: (d) => { reads.push(d); if (o.noDir) throw new Error("ENOENT"); return Object.keys(files); },
    stat: (f) => { const t = NOW - files[base(f)][0] * MIN; return { mtimeMs: t, birthtimeMs: t }; },
    read: (f) => { const n = base(f).replace(/:Zone\.Identifier$/, ""), z = files[n][1]; assert.ok(f.endsWith(":Zone.Identifier")); if (z == null) throw new Error("ENOENT"); return z; },
    post: async (u, init) => { sent.push([u, init.method, init.body]); if (o.down) throw new Error("offline"); return { ok: !o.unknown }; }, ...o.over }) };
};

test("R1 ★ 가장 최근에 받은 설치 파일의 번호로 한 번 알린다", async () => {
  const r = rig({ "Lively-QA-Setup.exe": [9, zone(url(P2))], "Lively-QA-Setup (1).exe": [2, zone(url(P))], "report.pdf": [1, zone(url(P2))] });
  assert.equal(await r.run(), true);
  assert.deepEqual(r.sent, [[`${QA}/dl/install`, "POST", JSON.stringify({ pid: P, phase: "done", pct: 100 })]]);
  const skip = rig({ "Lively-Setup.exe": [2, null], "Lively-Setup(1).exe": [3, zone(url(P2))] });
  assert.equal(await skip.run(), true); assert.equal(JSON.parse(skip.sent[0][2]).pid, P2, "표시가 없는 파일에서 멈췄다");
});

test("R2 알릴 것이 없거나 못 알려도 조용하다", async () => {
  for (const f of [{}, { "Lively-Setup.exe": [61, zone(url())] }, { "Lively-Setup-0.1.465.exe": [1, zone(url())] }, { "My-Lively-Setup.exe": [1, zone(url())] }, { "Lively-Setup.exe": [1, null] }]) {
    const r = rig(f); assert.equal(await r.run(), false); assert.deepEqual(r.sent, [], JSON.stringify(f));
  }
  assert.equal(await rig({}, { noDir: true }).run(), false);
  const down = rig({ "Lively-Setup.exe": [1, zone(url())] }, { down: true }); assert.equal(await down.run(), false); assert.equal(down.sent.length, 1);
  assert.equal(await rig({ "Lively-Setup.exe": [1, zone(url())] }, { unknown: true }).run(), false);
});

test("R3 ★ 맥 · 리눅스에서는 다운로드 폴더를 읽지 않는다", async () => {
  for (const platform of ["darwin", "linux"]) { const r = rig({ "Lively-Setup.exe": [1, zone(url())] }, { over: { platform } }); assert.equal(await r.run(), false); assert.deepEqual([r.reads, r.sent], [[], []]); }
});

test("W1 앱이 뜰 때 설치본에서만 부른다", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /try \{ if \(app\.isPackaged\) void reportInstalled\(\{ platform: process\.platform, downloads: app\.getPath\("downloads"\), cloudUrl: cloudUrl\(\) \}\);/);
  assert.equal(main.match(/reportInstalled\(/g).length, 1);
});
