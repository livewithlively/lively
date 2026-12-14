// 폴더 내려받기(#6005) — 계획(planProjectZip) · 이름(zipDownloadName) · 배선을 **실제 폴더**로 잰다.
//  실행: npm run build && node --test dist/project/project-zip.test.js
//
//  ── 엣지 표(사양 P · N · W) ───────────────────────────────────────────────────
//   P1  폴더(숨김 · git 레포 · 안쪽 링크 파일/폴더 포함)  → `폴더/…` · 숨김/레포/링크 없음
//   P2  밖을 가리키는 링크 폴더를 고름                   → 400
//   P3  `../`                                         → 400
//   P4  없는 경로                                      → 404
//   P5  `""`(전체)                                     → 맨 위 = 프로젝트 이름
//   P6  여럿(파일+폴더) 하위 폴더에서 / 맨 위에서         → 둘 다 맨 위 · 기본 이름 = 든 폴더 / 프로젝트 이름
//   P7  상한 3 · 파일 4 / 정확히 3                      → 413 · 읽기 0 / 통과
//   P8  빈 폴더                                        → 폴더 항목 하나
//   P9  끝까지(계획 → 쓰기 → 파이썬 zipfile)             → 내용 같음
//   P10 멤버 한 줄 매니페스트(under) = 로컬 manifestFiles(under)
//   P11 0개 · 201개 고름                                → 400
//   N1  zipDownloadName — 경로 문자 · 빈 값 · .zip 중복
//   N2  zipPicks — 없음 · 하나 · 여럿 · qs 객체(21개 이상)
//   N3  takeZipSlot — 사람당 동시 2개 · 놓기
//   P12 숨김 파일 · 코드 레포를 시작점으로                → 400 (레포 안 보통 폴더는 막지 않음 — 경계)
//   P13 걷은 뒤 링크로 바꿔치기(로컬)                    → 그 항목만 빠지고 _빠진 파일.txt
//   W1  라우트: projStore → planProjectZip → 머리 X-Zip-* → writeZipStream · 끊김은 조용히 · 그 밖은 destroy
//   W2  멤버 저장소 manifest 가 `base: under ?? base`
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "proj-zip-"));
const LOCAL_ROOT = path.join(TMP, "gw");
process.env.TERMINAL_ROOT_SHARED = LOCAL_ROOT;
process.env.LIVELY_SHARED_DIR = path.join(TMP, "member");
for (const k of ["LIVELY_MEMBER_EXEC", "LIVELY_MEMBER_ISOLATION", "LIVELY_TENANT_ROOT_TEMPLATE", "LIVELY_TENANCY_MODE"]) delete process.env[k];
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const S = await import("./project-storage.js");
const { manifestFiles } = await import("./project-manifest.js");
const { planProjectZip, zipDownloadName, zipPicks, takeZipSlot, ZIP_MAX_PICKS } = await import("./project-routes.js");
const { writeZipStream } = await import("../files/zip-stream.js");

const put = (p: string, data: string | Buffer = ""): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const HAS_PY = spawnSync("python3", ["-c", "import zipfile"]).status === 0;

//  프로젝트 91 — 자료 칸이 보는 모양 그대로
const store = await S.projectStorage("project/91", null);
const B = store.base;
put(path.join(B, "보고서", "회의록.md"), "# 회의록");
put(path.join(B, "보고서", "그림", "a.png"), Buffer.from([137, 80, 78, 71]));
put(path.join(B, "보고서", ".숨김.txt"), "숨김");                                   // 숨김
put(path.join(B, "보고서", "lively-core", ".git"), "gitdir: /x");                  // 워크트리(레포)
put(path.join(B, "보고서", "lively-core", "src", "index.ts"), "code");
put(path.join(TMP, "outside", "secret.txt"), "밖");
fs.symlinkSync(path.join(TMP, "outside", "secret.txt"), path.join(B, "보고서", "밖파일.txt"));   // 안쪽 링크(파일)
fs.symlinkSync(path.join(TMP, "outside"), path.join(B, "보고서", "밖폴더"));                    // 안쪽 링크(폴더)
fs.symlinkSync(path.join(TMP, "outside"), path.join(B, "링크폴더"));                            // 맨 위 링크(폴더)
fs.mkdirSync(path.join(B, "빈폴더"), { recursive: true });
put(path.join(B, "메모.txt"), "메모");
put(path.join(B, "넷", "1.txt"), "1"); put(path.join(B, "넷", "2.txt"), "2"); put(path.join(B, "넷", "3.txt"), "3"); put(path.join(B, "넷", "4.txt"), "4");

const names = (p: { entries: Array<{ name: string }> }): string[] => p.entries.map((e) => e.name).sort();
const status = async (fn: () => Promise<unknown>): Promise<number> => { try { await fn(); return 200; } catch (e) { return (e as { status?: number }).status ?? -1; } };

test("P1 폴더 하나 — `폴더/…` · 숨김 · 레포 · 링크(파일 · 폴더)는 안 든다", async () => {
  const p = await planProjectZip(store, ["보고서"], "프로젝트 91");
  assert.deepEqual(names(p), ["보고서/그림/a.png", "보고서/회의록.md"]);
  assert.equal(p.files, 2);
  assert.equal(p.bytes, Buffer.byteLength("# 회의록") + 4);
  assert.equal(p.defaultName, "보고서");
});

test("P2 · P3 · P4 — 밖을 가리키는 링크 폴더 400 · ../ 400 · 없는 경로 404", async () => {
  assert.equal(await status(() => planProjectZip(store, ["링크폴더"], "p")), 400, "링크로 폴더 밖을 고르면 봉쇄");
  assert.equal(await status(() => planProjectZip(store, ["보고서/밖파일.txt"], "p")), 400, "링크로 밖 파일을 고르면 봉쇄");
  assert.equal(await status(() => planProjectZip(store, ["메모.txt", "링크폴더"], "p")), 400, "여럿 중 둘째가 링크여도 봉쇄(고른 것마다 판정)");
  assert.equal(await status(() => planProjectZip(store, ["../92"], "p")), 400);
  assert.equal(await status(() => planProjectZip(store, ["없음"], "p")), 404);
});

test("P5 전체(`\"\"`) — 맨 위 이름 = 프로젝트 이름 · 링크 폴더는 안 든다", async () => {
  const p = await planProjectZip(store, [""], "세션 화면 UI 버그 모음");
  assert.equal(p.defaultName, "세션 화면 UI 버그 모음");
  assert.ok(names(p).every((n) => n.startsWith("세션 화면 UI 버그 모음/")));
  assert.ok(!names(p).some((n) => n.includes("링크폴더") || n.includes("secret") || n.includes("lively-core") || n.includes("숨김")));
  assert.ok(names(p).includes("세션 화면 UI 버그 모음/메모.txt"));
});

test("P6 여럿(파일 + 폴더) — 둘 다 맨 위 · 기본 이름 = 든 폴더 / 맨 위면 프로젝트 이름", async () => {
  const sub = await planProjectZip(store, ["보고서/회의록.md", "보고서/그림"], "p91");
  assert.deepEqual(names(sub), ["그림/a.png", "회의록.md"]);
  assert.equal(sub.defaultName, "보고서");
  const top = await planProjectZip(store, ["메모.txt", "넷"], "p91");
  assert.deepEqual(names(top), ["넷/1.txt", "넷/2.txt", "넷/3.txt", "넷/4.txt", "메모.txt"]);
  assert.equal(top.defaultName, "p91");
});

test("P7 상한 — 3개 상한에 4개면 보내기 전 413 · 읽기 0 / 정확히 3개면 통과", async () => {
  let reads = 0;
  const spy = { ...store, readTo: async (...a: Parameters<typeof store.readTo>) => { reads++; return store.readTo(...a); } } as typeof store;
  assert.equal(await status(() => planProjectZip(spy, ["넷"], "p", 3)), 413);
  assert.equal(await status(() => planProjectZip(spy, ["메모.txt", "넷"], "p", 4)), 413, "파일 하나 + 폴더 넷 = 5 > 4");
  assert.equal(reads, 0, "상한 판정은 아무것도 읽기 전이다");
  const ok = await planProjectZip(spy, ["넷"], "p", 4);
  assert.equal(ok.files, 4, "경계 — 정확히 상한");
});

test("P8 빈 폴더 — 폴더 항목 하나", async () => {
  const p = await planProjectZip(store, ["빈폴더"], "p");
  assert.deepEqual(p.entries.map((e) => [e.name, "dir" in e]), [["빈폴더/", true]]);
  assert.equal(p.files, 0);
});

test("P9 끝까지 — 계획 → 쓰기 → 파이썬 zipfile 이 같은 내용을 읽는다", { skip: !HAS_PY && "python3 없음" }, async () => {
  const p = await planProjectZip(store, ["보고서", "메모.txt"], "p");
  const chunks: Buffer[] = [];
  const out = new Writable({ write(c, _e, cb) { chunks.push(c as Buffer); cb(); } });
  const r = await writeZipStream(out, p.entries, { tzOffsetMin: -540 });
  assert.equal(r.files, 3);
  const zp = path.join(TMP, "out.zip");
  fs.writeFileSync(zp, Buffer.concat(chunks));
  const py = spawnSync("python3", ["-I", "-c", "import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({i.filename:z.read(i).decode('latin1') for i in z.infolist()}));assert z.testzip() is None", zp], { encoding: "utf8" });
  assert.equal(py.status, 0, py.stderr);
  const got = JSON.parse(py.stdout) as Record<string, string>;
  assert.deepEqual(Object.keys(got).sort(), ["메모.txt", "보고서/그림/a.png", "보고서/회의록.md"]);
  assert.equal(Buffer.from(got["보고서/회의록.md"], "latin1").toString("utf8"), "# 회의록");
});

test("P10 멤버 한 줄 매니페스트(under) = 로컬 manifestFiles(under)", async () => {
  const under = path.join(B, "보고서");
  const r = spawnSync(process.execPath, ["-e", S.PROJECT_MANIFEST_JS], { input: JSON.stringify({ base: under, limit: 100 }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const member = JSON.parse(r.stdout);
  const local = await manifestFiles(under, 100);
  const sortP = (m: { files: Array<{ path: string }> }) => m.files.map((f) => f.path).sort();
  assert.deepEqual(sortP(member), sortP(local));
  assert.deepEqual(sortP(local), ["그림/a.png", "회의록.md"]);
  //  로컬 저장소도 under 를 쓴다(새로 연 인자).
  assert.deepEqual(sortP(await store.manifest(100, under)), ["그림/a.png", "회의록.md"]);
});

test("P11 0개 · 상한 넘게 고르면 400", async () => {
  assert.equal(await status(() => planProjectZip(store, [], "p")), 400);
  assert.equal(await status(() => planProjectZip(store, Array.from({ length: ZIP_MAX_PICKS + 1 }, () => "메모.txt"), "p")), 400);
});

test("P12 숨김 · 코드 레포는 시작점으로도 안 받는다(자료 칸이 안 보여 주는 것)", async () => {
  assert.equal(await status(() => planProjectZip(store, ["보고서/.숨김.txt"], "p")), 400, "숨김 파일");
  assert.equal(await status(() => planProjectZip(store, ["보고서\\.숨김.txt"], "p")), 400, "역슬래시로 이어도 숨김");
  assert.equal(await status(() => planProjectZip(store, ["보고서/lively-core"], "p")), 400, "코드 레포 폴더");
  assert.equal(await status(() => planProjectZip(store, ["보고서/lively-core/src"], "p")), 200, "레포 안의 보통 폴더는(고를 길은 없지만) 막지 않는다 — 경계");
});

test("P13 걷은 뒤 파일이 밖을 가리키는 링크로 바뀌면 — 그 항목은 빠지고 «빠진 파일» 에 남는다(로컬 재봉쇄)", { skip: !HAS_PY && "python3 없음" }, async () => {
  put(path.join(B, "바꿔치기", "a.txt"), "원래");
  put(path.join(B, "바꿔치기", "b.txt"), "그대로");
  const p = await planProjectZip(store, ["바꿔치기"], "p");
  fs.rmSync(path.join(B, "바꿔치기", "a.txt"));
  fs.symlinkSync(path.join(TMP, "outside", "secret.txt"), path.join(B, "바꿔치기", "a.txt"));
  const chunks: Buffer[] = [];
  const out = new Writable({ write(c, _e, cb) { chunks.push(c as Buffer); cb(); } });
  const r = await writeZipStream(out, p.entries, { skippedNote: "_빠진 파일.txt" });
  assert.deepEqual(r.skipped, ["바꿔치기/a.txt"]);
  const zp = path.join(TMP, "swap.zip");
  fs.writeFileSync(zp, Buffer.concat(chunks));
  const py = spawnSync("python3", ["-I", "-c", "import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({i.filename:z.read(i).decode('utf8') for i in z.infolist()}))", zp], { encoding: "utf8" });
  const got = JSON.parse(py.stdout) as Record<string, string>;
  assert.deepEqual(Object.keys(got).sort(), ["_빠진 파일.txt", "바꿔치기/b.txt"]);
  assert.ok(!Object.values(got).some((v) => v.includes("밖")), "밖 파일 내용이 들지 않았다");
});

test("N3 takeZipSlot — 한 사람 동시 2개 · 놓으면 다시 · 두 번 놓아도 한 번", () => {
  const a = takeZipSlot("u1"), b = takeZipSlot("u1");
  assert.ok(a && b);
  assert.equal(takeZipSlot("u1"), null, "셋째는 거절");
  assert.ok(takeZipSlot("u2"), "다른 사람은 따로 센다");
  a!(); a!();
  const c = takeZipSlot("u1");
  assert.ok(c, "하나 놓으면 다시 잡힌다");
  assert.equal(takeZipSlot("u1"), null, "두 번 놓아도 한 자리만 풀렸다");
  b!(); c!();
});

test("N1 zipDownloadName — 경로 문자 · 빈 값 · .zip 중복 · NFC", () => {
  assert.equal(zipDownloadName("보고서"), "보고서.zip");
  assert.equal(zipDownloadName("a/b\\c:d"), "a_b_c_d.zip");
  assert.equal(zipDownloadName(""), "자료.zip");
  assert.equal(zipDownloadName(" .. "), "자료.zip");
  assert.equal(zipDownloadName("묶음.ZIP"), "묶음.ZIP");
  assert.equal(zipDownloadName("보고서".normalize("NFD")), "보고서.zip");
  assert.equal(zipDownloadName("가".repeat(300)).length, 124, "120자 + .zip");
});

test("N2 zipPicks — 없음 = 전체 · 하나 · 여럿 · qs 가 21개부터 주는 {0:…} 객체", () => {
  assert.deepEqual(zipPicks(undefined), [""]);
  assert.deepEqual(zipPicks("보고서"), ["보고서"]);
  assert.deepEqual(zipPicks(["a", "b"]), ["a", "b"]);
  const obj = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [String(i), `f${i}`]));
  assert.deepEqual(zipPicks(obj), Array.from({ length: 21 }, (_, i) => `f${i}`));
});

const SRC = (rel: string): string => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)).replace(/[/\\]dist[/\\]project$/, "/src/project"), rel), "utf8");

test("W1 라우트 배선 — projStore → planProjectZip → 머리 → writeZipStream · 끊김은 조용히 · 보낸 뒤 실패는 destroy", () => {
  const src = SRC("project-routes.ts");
  const at = src.indexOf("app.get(`${prefix}/:id/zip`");
  assert.ok(at > 0, "zip 라우트가 있다");
  const body = src.slice(at, src.indexOf("}));", at));
  assert.match(body, /await projStore\(Number\(req\.params\.id\), req\)/, "프로젝트 판정(공개범위 · 멤버 저장소)을 지난다");
  assert.match(body, /zipPicks\(req\.query\.path\)/, "고른 경로는 zipPicks 로");
  assert.match(body, /planProjectZip\(store, rels, project\.name\)[\s\S]*setHeader\("X-Zip-Files"[\s\S]*writeZipStream\(res, entries/, "계획 → 머리 → 쓰기 순서");
  assert.match(body, /instanceof ZipAbortedError\) return;/);
  assert.match(body, /res\.destroy\(e as Error\)/);
  assert.match(body, /req\.method === "HEAD"\) \{ res\.end\(\); return; \}/);
  assert.match(body, /takeZipSlot\(userOf\(req\)\.userId[\s\S]*HttpError\(429[\s\S]*res\.once\("close", release\)/, "동시 상한 · 끝나면 자리를 놓는다");
  assert.match(body, /skippedNote: "_빠진 파일\.txt"/, "빠진 파일 목록을 zip 에 싣는다");
});

test("W2 멤버 저장소 manifest 가 under 를 넘긴다", () => {
  assert.match(SRC("project-storage.ts"), /PROJECT_MANIFEST_JS, \{ base: under \?\? base, limit, includeDirectories \}/);
});

void crypto;
