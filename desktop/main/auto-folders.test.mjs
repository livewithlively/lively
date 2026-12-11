// 자동으로 가져올 폴더(#6065) — 목록 · 훑기 · 읽기의 판정과, 메인 · preload 배선.
//  실행: node --test desktop/main/auto-folders.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//  훑기 · 읽기는 진짜 임시 폴더로 본다(mkdtemp). 심볼릭 링크 시험은 링크를 못 만드는 판(권한 없는 윈도우)에선 건너뛴다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync, utimesSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  wsKeyOf, ignoredName, folderName, folderPathOf, parseFolders, serializeFolders, foldersOf, registeredFolder, addFolder, removeFolder,
  watchPlan, loadFoldersFile, saveFoldersFile, relSegments, insideRoot, scanFolder, readFolderFile, changeMatters,
  FOLDERS_PER_WS, SCAN_MAX_FILES, READ_MAX_BYTES,
} from "./auto-folders.mjs";
import { IPC_WEB } from "./ipc-contract.mjs";

const ROOT = path.resolve(path.sep, "data", "work");
const OTHER = path.resolve(path.sep, "data", "other");
const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), "lv-autofolders-")));
const put = (root, rel, body = "x") => { const p = path.join(root, ...rel.split("/")); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, body); return p; };
const canLink = (() => { const d = tmp(); try { symlinkSync(d, path.join(d, "l"), "dir"); return true; } catch { return false; } finally { rmSync(d, { recursive: true, force: true }); } })();

// ── A. 목록 ─────────────────────────────────────────────────────────────────

test("A1 워크스페이스 열쇠 — 정한 글자 1~80자만", () => {
  for (const ok of ["ws1", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "acme.app:main", "A_b-9", "x".repeat(80)]) assert.equal(wsKeyOf(ok), ok);
  for (const bad of ["", " ", "a/b", "../x", "a b", "x".repeat(81), null, 5, {}, "한글"]) assert.equal(wsKeyOf(bad), null, String(bad));
});

test("A2 더하기 — 절대 경로만, 같은 경로는 한 번만(같은 칸을 돌려준다), 워크스페이스끼리 섞이지 않는다", () => {
  let m = {};
  const a = addFolder(m, "w1", ROOT + path.sep);
  assert.equal(a.added, true);
  assert.deepEqual(a.entry, { path: ROOT, name: "work" });
  m = a.map;
  const again = addFolder(m, "w1", ROOT);
  assert.equal(again.added, false); assert.deepEqual(again.entry, { path: ROOT, name: "work" }); assert.equal(again.map, m);
  assert.deepEqual(foldersOf(m, "w1"), [{ path: ROOT, name: "work" }]);
  assert.deepEqual(foldersOf(m, "w2"), []);
  assert.equal(addFolder(m, "w1", "relative/dir").entry, null);
  assert.equal(addFolder(m, "bad key", OTHER).entry, null);
  assert.deepEqual(foldersOf(addFolder(m, "w2", ROOT).map, "w2"), [{ path: ROOT, name: "work" }]);
  assert.deepEqual(Object.keys(m), ["w1"], "원본 목록을 고쳤다");
});

test("A3 상한 — 한 워크스페이스에 정한 수까지(경계: 정확히 상한까지는 된다)", () => {
  let m = {};
  for (let i = 0; i < FOLDERS_PER_WS; i++) { const r = addFolder(m, "w", path.join(ROOT, `d${i}`)); assert.equal(r.added, true, `${i}`); m = r.map; }
  assert.equal(foldersOf(m, "w").length, FOLDERS_PER_WS);
  const r = addFolder(m, "w", path.join(ROOT, "one-more"));
  assert.equal(r.entry, null); assert.equal(r.full, true);
  assert.equal(addFolder(m, "w", path.join(ROOT, "d3")).entry.path, path.join(ROOT, "d3"), "꽉 찬 목록에서 이미 있는 폴더를 다시 고르면 그 칸을 준다");
});

test("A4 빼기 · 등록 확인 — 그 워크스페이스에 올라 있는 경로만", () => {
  let m = addFolder({}, "w1", ROOT).map;
  m = addFolder(m, "w1", OTHER).map;
  assert.ok(registeredFolder(m, "w1", ROOT));
  assert.equal(registeredFolder(m, "w2", ROOT), null, "다른 워크스페이스의 폴더를 등록된 것으로 본다");
  assert.equal(registeredFolder(addFolder(m, "w2", path.join(ROOT, "x")).map, "w2", ROOT), null, "자기 목록이 있는 다른 워크스페이스가 남의 폴더를 쓴다");
  assert.equal(registeredFolder(m, "w1", path.join(ROOT, "sub")), null, "등록된 폴더의 하위를 등록된 것으로 본다");
  assert.equal(registeredFolder(m, "w1", ROOT + path.sep + ".." + path.sep + "x"), null);
  assert.equal(removeFolder(m, "w2", ROOT).removed, false);
  const r = removeFolder(m, "w1", ROOT);
  assert.equal(r.removed, true); assert.deepEqual(foldersOf(r.map, "w1"), [{ path: OTHER, name: "other" }]);
  assert.equal(foldersOf(m, "w1").length, 2, "원본 목록을 고쳤다");
  const r2 = removeFolder(r.map, "w1", OTHER);
  assert.deepEqual(r2.map, {}, "빈 워크스페이스 칸이 남는다");
});

test("A5 파일 읽기 — 깨진 파일 · 꼴이 아닌 칸은 버리고 나머지는 남긴다", () => {
  assert.deepEqual(parseFolders("{not json"), {});
  assert.deepEqual(parseFolders("[]"), {});
  const m = parseFolders(JSON.stringify({ w1: [{ path: ROOT }, { path: "rel" }, { path: ROOT }, null, { path: OTHER, name: "내 폴더" }], "bad key": [{ path: ROOT }], w2: "x" }));
  assert.deepEqual(m, { w1: [{ path: ROOT, name: "work" }, { path: OTHER, name: "내 폴더" }] });
  assert.deepEqual(parseFolders(serializeFolders(m)), m);
});

test("A6 저장은 원자적으로 — 임시 파일을 남기지 않고, 다시 읽으면 같다", () => {
  const d = tmp();
  try {
    const file = path.join(d, "sub", "auto-folders.json");
    const m = addFolder({}, "w1", ROOT).map;
    assert.equal(saveFoldersFile(file, m), true);
    assert.deepEqual(loadFoldersFile(file), m);
    assert.deepEqual(readdirSync(path.dirname(file)), ["auto-folders.json"], "임시 파일이 남았다");
    assert.deepEqual(loadFoldersFile(path.join(d, "none.json")), {});
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("A7 지켜보기 계획 — 같은 폴더는 하나만 지켜보고, 올린 워크스페이스를 모두 안다", () => {
  let m = addFolder({}, "w1", ROOT).map;
  m = addFolder(m, "w2", ROOT).map;
  m = addFolder(m, "w2", OTHER).map;
  const p = watchPlan(m);
  assert.deepEqual([...p.keys()].sort(), [OTHER, ROOT].sort());
  assert.deepEqual(p.get(ROOT), ["w1", "w2"]);
  assert.deepEqual(p.get(OTHER), ["w2"]);
});

test("A8 이름 — 마지막 칸(두 구분자 모두) · 경로 꼴 · 뿌리는 깎지 않는다", () => {
  assert.equal(folderName("/Users/me/Documents"), "Documents");
  assert.equal(folderName("C:\\Users\\me\\Desktop\\"), "Desktop");
  assert.equal(folderPathOf("x/y"), null);
  assert.equal(folderPathOf("/a\u0000b"), null);
  assert.equal(folderPathOf(path.parse(ROOT).root), path.parse(ROOT).root, "뿌리를 깎았다");
});

// ── B. 훑지 않는 이름 · rel 안전 ──────────────────────────────────────────────

test("B1 훑지 않는 이름 — 숨김 · 도구 폴더 · 시스템 파일 · 오피스 잠금 파일", () => {
  for (const n of [".git", ".DS_Store", ".env", "node_modules", "$RECYCLE.BIN", "System Volume Information", "~$보고서.docx", "Thumbs.db", "thumbs.db", ""]) assert.equal(ignoredName(n), true, n);
  for (const n of ["보고서.docx", "a.txt", "git", "modules", "~backup"]) assert.equal(ignoredName(n), false, n);
});

test("B2 ★ rel — 그 폴더 안으로만 풀리는 꼴만", () => {
  assert.deepEqual(relSegments("a/b/c.txt"), ["a", "b", "c.txt"]);
  assert.deepEqual(relSegments("보고서.pdf"), ["보고서.pdf"]);
  assert.deepEqual(relSegments("x".repeat(1024)), ["x".repeat(1024)], "경계: 상한 길이는 된다");
  for (const bad of ["", "/etc/passwd", "../x", "a/../../x", "a/./b", "a//b", "a/", ".ssh/id_rsa", "a/.git/config", "node_modules/x", "~$x.docx", "a\u0000b", "x".repeat(1025), null, 3]) {
    assert.equal(relSegments(bad), null, String(bad));
  }
  //  윈도우 — 역슬래시 · 드라이브 · 대체 스트림
  for (const bad of ["a\\..\\..\\x", "C:/x", "a.txt:secret", "C:x"]) assert.equal(relSegments(bad, "win32"), null, bad);
  assert.deepEqual(relSegments("a:b.txt", "darwin"), ["a:b.txt"], "맥 · 리눅스에선 쌍점은 이름의 글자다");
});

test("B3 안쪽 판정 — 같은 자리 · 이웃 이름 · 위로는 바깥", () => {
  assert.equal(insideRoot(ROOT, path.join(ROOT, "a", "b")), true);
  assert.equal(insideRoot(ROOT, path.join(ROOT, "..foo")), true, "'..' 로 시작하는 이름의 파일은 안쪽이다");
  assert.equal(insideRoot(ROOT, ROOT), false);
  assert.equal(insideRoot(ROOT, ROOT + "2"), false, "이름이 같은 글자로 시작하는 이웃 폴더를 안으로 본다");
  assert.equal(insideRoot(ROOT, path.dirname(ROOT)), false);
  assert.equal(insideRoot(ROOT, path.join(path.dirname(ROOT), "x")), false);
});

test("B4 지켜보기 소음 — 훑지 않는 자리의 변화는 알리지 않는다(이름을 모르면 알린다)", () => {
  assert.equal(changeMatters("a/b.txt"), true);
  assert.equal(changeMatters(null), true);
  assert.equal(changeMatters(".git/index"), false);
  assert.equal(changeMatters("sub\\node_modules\\x.js"), false);
  assert.equal(changeMatters("docs/~$a.docx"), false);
  assert.equal(changeMatters(".DS_Store"), false);
});

// ── C. 훑기 · 읽기(진짜 폴더) ─────────────────────────────────────────────────

test("C1 훑기 — 하위까지, / 구분, 훑지 않는 이름은 빼고, mtime 은 ms 정수", async () => {
  const d = tmp();
  try {
    put(d, "a.txt", "hello");
    put(d, "sub/deep/b.md", "bb");
    put(d, ".hidden/c.txt"); put(d, ".env"); put(d, "node_modules/x/index.js"); put(d, "sub/.git/HEAD"); put(d, "~$a.docx"); put(d, "Thumbs.db"); put(d, ".DS_Store");
    const t = new Date("2026-01-02T03:04:05.678Z");
    utimesSync(path.join(d, "a.txt"), t, t);
    const r = await scanFolder(d);
    assert.equal(r.truncated, false);
    assert.deepEqual(r.files.map((f) => f.rel).sort(), ["a.txt", "sub/deep/b.md"]);
    const a = r.files.find((f) => f.rel === "a.txt");
    assert.equal(a.size, 5);
    assert.ok(Number.isInteger(a.mtime) && Math.abs(a.mtime - t.getTime()) < 1000, String(a.mtime));
    //  훑은 rel 은 그대로 읽힌다(훑기와 읽기의 꼴이 같다)
    for (const f of r.files) assert.ok(await readFolderFile(d, f.rel), f.rel);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("C2 훑기 — 상한(경계: 정확히 상한이면 안 잘린다), 뿌리가 없으면 null", async () => {
  const d = tmp();
  try {
    for (let i = 0; i < 5; i++) put(d, `f${i}.txt`);
    const exact = await scanFolder(d, { maxFiles: 5 });
    assert.equal(exact.files.length, 5); assert.equal(exact.truncated, false, "정확히 상한인데 잘렸다고 한다");
    put(d, "f5.txt"); put(d, "sub/f6.txt");
    const r = await scanFolder(d, { maxFiles: 5 });
    assert.equal(r.files.length, 5); assert.equal(r.truncated, true);
    assert.equal(SCAN_MAX_FILES, 5000);
    assert.equal(await scanFolder(path.join(d, "none")), null);
    assert.equal(await scanFolder(path.join(d, "f0.txt")), null, "파일을 폴더로 훑는다");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("C3 ★ 훑기 — 심볼릭 링크는 따라가지도 싣지도 않는다", { skip: !canLink && "링크를 만들 수 없는 판" }, async () => {
  const d = tmp(), out = tmp();
  try {
    put(out, "secret.txt", "s");
    put(d, "in.txt");
    symlinkSync(out, path.join(d, "linkdir"), "dir");
    symlinkSync(path.join(out, "secret.txt"), path.join(d, "link.txt"), "file");
    const r = await scanFolder(d);
    assert.deepEqual(r.files.map((f) => f.rel), ["in.txt"]);
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
});

test("C4 읽기 — 안쪽 보통 파일은 ArrayBuffer 로(경계: 정확히 상한은 된다), 그 밖은 null", async () => {
  const d = tmp();
  try {
    put(d, "sub/b.md", "hello");
    put(d, ".env", "SECRET=1");
    mkdirSync(path.join(d, "emptydir"));
    const buf = await readFolderFile(d, "sub/b.md");
    assert.ok(buf instanceof ArrayBuffer);
    assert.equal(Buffer.from(buf).toString("utf8"), "hello");
    assert.equal(buf.byteLength, 5, "다른 버퍼의 조각까지 딸려 간다");
    assert.ok(await readFolderFile(d, "sub/b.md", { maxBytes: 5 }), "정확히 상한인 파일을 못 읽는다");
    assert.equal(await readFolderFile(d, "sub/b.md", { maxBytes: 4 }), null, "상한을 넘는 파일을 읽는다");
    assert.equal(await readFolderFile(d, ".env"), null, "숨김 파일을 읽는다");
    assert.equal(await readFolderFile(d, "emptydir"), null);
    assert.equal(await readFolderFile(d, "none.txt"), null);
    assert.equal(await readFolderFile(d, "../" + path.basename(d) + "/sub/b.md"), null);
    assert.equal(await readFolderFile(d, path.join(d, "sub", "b.md")), null, "절대 경로를 읽는다");
    assert.equal(READ_MAX_BYTES, 200 * 1024 * 1024);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("C5 ★ 읽기 — 링크로 바깥에 닿는 길(파일 링크 · 중간 폴더 링크)은 막힌다", { skip: !canLink && "링크를 만들 수 없는 판" }, async () => {
  const d = tmp(), out = tmp();
  try {
    put(out, "secret.txt", "s");
    symlinkSync(path.join(out, "secret.txt"), path.join(d, "link.txt"), "file");
    symlinkSync(out, path.join(d, "linkdir"), "dir");
    assert.equal(await readFolderFile(d, "link.txt"), null);
    assert.equal(await readFolderFile(d, "linkdir/secret.txt"), null);
    assert.ok(await readFolderFile(out, "secret.txt"), "관측 장치 — 바깥 파일 자체는 읽힌다");
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); }
});

// ── W. 배선(main.mjs · preload) ─────────────────────────────────────────────

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = readFileSync(path.join(HERE, "main.mjs"), "utf8");
const WEB = readFileSync(path.join(HERE, "..", "preload", "web.cjs"), "utf8");
const seg = (src, start, end) => { const i = src.indexOf(start); assert.ok(i >= 0, start); const j = src.indexOf(end, i + start.length); return src.slice(i, j < 0 ? undefined : j); };

test("W1 채널 — 계약의 이름 그대로", () => {
  assert.equal(IPC_WEB.FOLDERS_LIST, "lively-web:folders:list");
  assert.equal(IPC_WEB.FOLDERS_PICK, "lively-web:folders:pick");
  assert.equal(IPC_WEB.FOLDERS_REMOVE, "lively-web:folders:remove");
  assert.equal(IPC_WEB.FOLDERS_SCAN, "lively-web:folders:scan");
  assert.equal(IPC_WEB.FOLDERS_READ, "lively-web:folders:read");
  assert.equal(IPC_WEB.FOLDERS_CHANGE, "lively-web:folders:change");
});

test("W2 ★ 메인 — 다섯 처리기는 워크스페이스 화면에서 온 요청만, 경로는 목록에 올라 있는 것만", () => {
  for (const k of ["FOLDERS_LIST", "FOLDERS_PICK", "FOLDERS_REMOVE", "FOLDERS_SCAN", "FOLDERS_READ"]) {
    assert.equal(MAIN.split(`onFolders(IPC_WEB.${k},`).length - 1, 1, `${k} 가 onFolders 로 한 번 등록되지 않았다`);
    assert.ok(!new RegExp(`ipcMain\\.(handle|on|once|handleOnce)\\(IPC_WEB\\.${k}\\b`).test(MAIN), `${k} 를 출처 확인 없이 등록했다`);
  }
  assert.match(MAIN, /const onFolders = \(channel, fn, denied = null\) => ipcMain\.handle\(channel, \(e, \.\.\.a\) => \(fromWorkspace\(e\) \? fn\(e, \.\.\.a\) : denied\)\);/);
  assert.match(MAIN, /onFolders\(IPC_WEB\.FOLDERS_LIST, \(_e, ws\) => foldersOf\(autoFolders\(\), ws\), \[\]\);/, "목록이 거절될 때 배열이 아니다(계약: Array)");
  for (const k of ["FOLDERS_SCAN", "FOLDERS_READ", "FOLDERS_REMOVE"]) {
    const h = seg(MAIN, `onFolders(IPC_WEB.${k},`, "\n}");
    assert.match(h, /registeredFolder\(autoFolders\(\), /, `${k} 가 목록을 안 보고 페이지의 경로를 믿는다`);
  }
  //  더하기는 네이티브 선택창에서 사람이 고른 것만 — 페이지가 경로를 주는 길이 없다.
  const pick = seg(MAIN, "onFolders(IPC_WEB.FOLDERS_PICK,", "\n}");
  assert.match(pick, /dialog\.showOpenDialog\(/);
  assert.match(pick, /properties: \["openDirectory"\]/);
  assert.match(pick.split("\n")[0], /async \(e, ws\) => \{$/, "고르기가 워크스페이스 말고 다른 값(경로)을 받는다");
  //  알림은 워크스페이스 화면에만(이 컴퓨터의 경로다).
  assert.match(MAIN, /if \(ch === IPC_WEB\.FOLDERS_CHANGE && !computerSenderOk\(/);
  assert.match(MAIN, /sendWeb\(IPC_WEB\.FOLDERS_CHANGE, \{ ws, path: p \}\)/);
  //  지켜보기는 끝낼 때 닫는다.
  assert.match(MAIN, /app\.on\("before-quit", \(\) => \{[^\n]*stopFolderWatchers\(\);/);
});

test("W3 ★ preload — folders 의 모양이 계약 그대로, 페이지가 준 값은 글자로만 넘긴다", () => {
  const at = WEB.indexOf("  folders: {");
  assert.ok(at > 0, "웹 preload 에 folders 다리가 없다");
  const f = WEB.slice(at, WEB.indexOf("\n  },", at));
  assert.deepEqual([...f.matchAll(/^ {4}(\w+): /gm)].map((m) => m[1]).sort(), ["list", "onChange", "pick", "read", "remove", "scan"]);
  assert.match(f, /onChange: \(cb\) => subscribe\("lively-web:folders:change", cb\)/);
  for (const ch of ["list", "pick", "remove", "scan", "read"]) assert.ok(f.includes(`"lively-web:folders:${ch}"`), ch);
  //  페이지의 값을 그대로 넘기지 않는다 — 모든 인자는 str() 을 거친다.
  assert.match(WEB, /const str = \(v, max\) => \(typeof v === "string" \? v\.slice\(0, max\) : ""\);/);
  const calls = [...f.matchAll(/ipcRenderer\.invoke\("lively-web:folders:([a-z]+)"(.*?)\)(?:\.then|,?$)/gm)];
  assert.equal(calls.length, 5, "부르는 자리를 못 셌다");
  for (const m of calls) assert.match(m[2], /^(, str\([a-z]+, \d+\))+$/, `거르지 않은 인자: ${m[1]} ${m[2]}`);
});
