// 프로젝트 폴더 저장소 (#4064) — 사양 표 S1(자리 고르기)·S2(멤버 한 줄 = 로컬)·S3(이관)·S6(멤버 op)·S7(배선)을 행마다 잠근다.
//
// 왜: 매니지드(저장소 분리 배포)에서 같은 `project/<id>` 가 두 디렉터리로 풀렸다 — 세션·공유 브라우즈는 멤버 저장소,
//  곁칸 [자료]·AGENTS.md·자료 원본·노드 업로드 정본·첫 지시 첨부는 게이트웨이 로컬. 세션이 만든 파일은 곁칸에 안 떴고
//  곁칸에 올린 파일은 세션이 못 읽었다(2026-09-17 실측). 이 시험은 ① 고르는 규칙 ② 멤버 쪽 한 줄이 로컬 구현과 같은
//  답을 내는지 ③ 가짜 중계를 끼워 모든 op 가 **정말 멤버 경계를 거치는지** ④ 옛 파일 이관이 덮어쓰지 않고·되살리지
//  않고·실패를 삼키지 않는지 ⑤ 소비처가 그 저장소를 실제로 지나는지를 잠근다.
// 실행: npm run build && node --test dist/project/project-storage.test.js
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PassThrough, Readable } from "node:stream";
import type { LivelyUser } from "../context.js";

// ── 두 루트 — 모듈이 로드 때 읽으므로 import 전에 정한다 ──
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "co-projstore-"));
const LOCAL_ROOT = path.join(TMP, "gw");        // 게이트웨이 로컬 공유 루트(TERMINAL_ROOT_SHARED)
const MEMBER_ROOT = path.join(TMP, "member");   // 격리 멤버 공유 루트(LIVELY_SHARED_DIR — 매니지드의 /work/shared)
process.env.TERMINAL_ROOT_SHARED = LOCAL_ROOT;
process.env.LIVELY_SHARED_DIR = MEMBER_ROOT;
for (const k of ["LIVELY_MEMBER_EXEC", "LIVELY_MEMBER_ISOLATION", "LIVELY_TENANT_ROOT_TEMPLATE", "LIVELY_TENANCY_MODE"]) delete process.env[k];

const S = await import("./project-storage.js");
const { manifestFiles } = await import("./project-manifest.js");
const { fileOpsAtMemberBoundary } = await import("../terminal/terminal-isolation.js");
const { taskFsIsMember } = await import("../node/tasks.js");
const { RULES_MARK, GENERATED_BANNER, agentsMdHeader } = await import("../v6/agents-md-rules.js");

after(() => { delete process.env.LIVELY_MEMBER_EXEC; fs.rmSync(TMP, { recursive: true, force: true }); });

// ── 가짜 중계: `<중계> <osUser> -- argv…` 를 받아 argv 를 이 기계에서 그대로 돌리고, 누구로 불렸는지 적는다 ──
const RELAY_LOG = path.join(TMP, "relay.log");
const RELAY = path.join(TMP, "relay.cjs");
fs.writeFileSync(RELAY, [
  "const { spawnSync } = require('child_process'); const fs = require('fs');",
  "const i = process.argv.indexOf('--'); const argv = process.argv.slice(i + 1);",
  `fs.appendFileSync(${JSON.stringify(RELAY_LOG)}, process.argv[2] + ' ' + argv[0] + '\\n');`,
  "const r = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' }); process.exit(r.status == null ? 1 : r.status);",
].join("\n"));
const relayOn = (): void => { process.env.LIVELY_MEMBER_EXEC = `${process.execPath} ${RELAY}`; };
const relayOff = (): void => { delete process.env.LIVELY_MEMBER_EXEC; };
const relayCalls = (): string[] => (fs.existsSync(RELAY_LOG) ? fs.readFileSync(RELAY_LOG, "utf8").split("\n").filter(Boolean) : []);

const runJs = (js: string, input: unknown): unknown => {
  const r = spawnSync(process.execPath, ["-e", js], { input: JSON.stringify(input), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const put = (p: string, data: string | Buffer = ""): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const read = (p: string): string | null => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const exists = (p: string): boolean => fs.existsSync(p);
const user = (id: string): LivelyUser => ({ userId: id, email: id ? `${id}@example.com` : "", scopes: [], projects: [] } as unknown as LivelyUser);
const byName = <T extends { name: string }>(xs: T[] | null): T[] | null => (xs ? [...xs].sort((a, b) => a.name.localeCompare(b.name)) : xs);
const walkNames = (dir: string): string[] => {
  const out: string[] = [];
  const go = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { out.push(e.name); if (e.isDirectory()) go(path.join(d, e.name)); } };
  if (exists(dir)) go(dir);
  return out;
};
const P = (id: number): { id: number; name: string } => ({ id, name: `프로젝트 ${id}` });
//  생성기 모양 그대로 — 머리(이 프로젝트) + 생성 문장 + digest + 규칙 표식
const agentsMd = (rules: string, digest: string, id: number, name = P(id).name): string =>
  `${agentsMdHeader({ id, name })}\n\n${GENERATED_BANNER}.\n${digest}\n\n${RULES_MARK}\n## 규칙\n${rules}\n`;
const actor = { memberId: "tester" };
//  소유 확인 — 실제로는 이 워크스페이스의 자료 표 조회다. 이 시험에선 이름이 «foreign» 으로 시작하는 파일만 남의 것으로 본다.
const ownCalls: Array<{ projectId: number; rels: string[] }> = [];
S.setMigrationOwnership(async (q) => {
  ownCalls.push(q);
  return new Set(q.rels.filter((r) => !path.posix.basename(r).startsWith("foreign")));
});
//  그 시각에 쓰던 이름 — 실제로는 이 워크스페이스 감사 기록 조회다(SQL 은 실 Postgres 로 따로 쟀다 — PR 본문).
//  이 시험에선 프로젝트별 시각표(이름을 붙인 시각)로 같은 뜻을 푼다: from 에 유효하던 이름 + (from, to] 에 붙인 이름.
const TIMELINE = new Map<number, Array<{ at: number; name: string }>>();
const nameCalls: Array<{ projectId: number; from: number; to: number }> = [];
const fakeNamesAt = async (q: { projectId: number; from: Date; to: Date }): Promise<string[]> => {
  const from = q.from.getTime();
  const to = q.to.getTime();
  nameCalls.push({ projectId: q.projectId, from, to });
  const tl = [...(TIMELINE.get(q.projectId) ?? [])].sort((a, b) => a.at - b.at);
  const inEffect = tl.filter((e) => e.at <= from).pop();
  return [...new Set([...(inEffect ? [inEffect.name] : []), ...tl.filter((e) => e.at > from && e.at <= to).map((e) => e.name)])];
};
S.setMigrationNamesAt(fakeNamesAt);
const DAY = 86_400_000;
const T_WRITE = Date.parse("2026-09-10T03:00:00Z");   // 게이트웨이 쪽 AGENTS.md 가 마지막으로 쓰인 시각(배포 전)
const stamp = (p: string, ms: number): void => { fs.utimesSync(p, ms / 1000, ms / 1000); };
const OS_USER = "box_tester";

// ═══ S1 자리 고르기 ═══════════════════════════════════════════════════════════

test("S1g 고르는 규칙은 하나 — 격리 사용자 && 저장소 분리일 때만 멤버 경계, 위탁 폴더와 같은 답", () => {
  for (const [u, d, want] of [["box_a", true, true], ["box_a", false, false], [null, true, false], [undefined, false, false], ["", true, false]] as const) {
    assert.equal(fileOpsAtMemberBoundary(u, d), want, `osUser=${String(u)} detached=${d}`);
    assert.equal(taskFsIsMember(u, d), want, "위탁 폴더와 프로젝트 폴더가 다른 답을 내면 한쪽만 고쳐진다");
  }
  relayOff();
  assert.equal(fileOpsAtMemberBoundary("box_a"), false, "기본값은 지금 배포를 따른다(저장소 붙음)");
  relayOn();
  try { assert.equal(fileOpsAtMemberBoundary("box_a"), true, "기본값은 지금 배포를 따른다(저장소 분리)"); }
  finally { relayOff(); }
});

test("S1a 저장소가 붙은 배포 — 게이트웨이 로컬 폴더, 신원 없어도 된다, 중계를 안 탄다", async () => {
  relayOff();
  const before = relayCalls().length;
  for (const a of [null, actor, { user: user("tester") }]) {
    const st = await S.projectStorage("project/77", a);
    assert.equal(st.base, path.join(LOCAL_ROOT, "project", "77"));
    assert.equal(st.localBase, st.base);
    assert.equal(st.osUser, null);
  }
  const st = await S.projectStorage("project/77", null);
  await st.writeText(path.join(st.base, "n.md"), "로컬");
  assert.equal(read(path.join(LOCAL_ROOT, "project", "77", "n.md")), "로컬");
  assert.equal(relayCalls().length, before, "저장소가 붙어 있으면 중계를 타면 안 된다");
});

test("S1b·S1d 저장소 분리 — 요청 사용자든 멤버 id 든 멤버 저장소, 그 멤버 경계", async () => {
  relayOn();
  try {
    for (const a of [{ user: user("tester") }, actor]) {
      const st = await S.projectStorage("project/78", a);
      assert.equal(st.base, path.join(MEMBER_ROOT, "project", "78"), "세션 cwd 와 같은 자리여야 곁칸이 세션 파일을 본다");
      assert.equal(st.localBase, path.join(LOCAL_ROOT, "project", "78"));
      assert.equal(st.osUser, OS_USER);
    }
  } finally { relayOff(); }
});

test("S1c ★ 저장소 분리인데 신원이 없으면 거절 — 게이트웨이 로컬로 폴백하지 않는다", async () => {
  relayOn();
  try {
    for (const a of [null, { memberId: "" }, { memberId: "  " }, { user: user("") }]) {
      await assert.rejects(S.projectStorage("project/79", a as never), `신원 ${JSON.stringify(a)} 로 자리를 정하면 안 된다`);
    }
    assert.equal(exists(path.join(LOCAL_ROOT, "project", "79")), false, "거절하면서 게이트웨이 쪽에 아무것도 만들지 않는다");
  } finally { relayOff(); }
});

test("S1e 격리 킬스위치(off)면 종전 게이트웨이 로컬로", async () => {
  relayOn();
  process.env.LIVELY_MEMBER_ISOLATION = "off";
  try {
    const st = await S.projectStorage("project/78", actor);
    assert.equal(st.osUser, null);
    assert.equal(st.base, path.join(LOCAL_ROOT, "project", "78"));
  } finally { delete process.env.LIVELY_MEMBER_ISOLATION; relayOff(); }
});

test("S1f 프로젝트 영역 밖 folder 는 두 모드 모두 거절", async () => {
  for (const on of [false, true]) {
    if (on) relayOn(); else relayOff();
    try {
      for (const f of ["../etc", "project/../../x", "repos/lively", "/etc"]) {
        await assert.rejects(S.projectStorage(f, actor), `${on ? "분리" : "붙음"}: ${f}`);
      }
      await S.projectStorage("legacy-project/5", actor);   // 보관 영역은 된다
    } finally { relayOff(); }
  }
});

// ═══ S2 멤버 쪽 한 줄 = 로컬 구현 ════════════════════════════════════════════

const TREE = path.join(TMP, "tree");
put(path.join(TREE, "a.txt"), "a");
put(path.join(TREE, ".hidden"), "h");
put(path.join(TREE, "Docs", "Report.MD"), "report");
put(path.join(TREE, "Docs", ".secret"), "s");
put(path.join(TREE, "onlyhidden", ".keep"), "");
fs.mkdirSync(path.join(TREE, "empty"), { recursive: true });
put(path.join(TREE, "repo", ".git"), "gitdir: /elsewhere");   // 워크트리 포인터 파일도 레포다
put(path.join(TREE, "repo", "src", "report.ts"), "x");
put(path.join(TREE, "deep", "1", "2", "3", "4", "5", "6", "7", "8", "9", "report-deep.txt"), "d");

test("S2a 목록 — 숨김 제외 · 종류 · repo · empty(진짜 빈 폴더·숨김만 든 폴더) · 내용 있는 폴더는 empty 아님", async () => {
  const local = await S.localList(TREE);
  const member = runJs(S.PROJECT_LIST_JS, { dir: TREE }) as typeof local;
  assert.deepEqual(byName(member), byName(local), "멤버 한 줄과 로컬 구현이 같은 답을 내야 한다");
  const m = new Map((local ?? []).map((e) => [e.name, e]));
  assert.deepEqual([...m.keys()].sort(), ["Docs", "a.txt", "deep", "empty", "onlyhidden", "repo"]);
  assert.equal(m.get("a.txt")?.type, "file");
  assert.equal(m.get("a.txt")?.size, 1);
  assert.equal(m.get("repo")?.repo, true);
  assert.equal(m.get("repo")?.empty, undefined, "레포는 비었는지 따지지 않는다");
  assert.equal(m.get("empty")?.empty, true);
  assert.equal(m.get("onlyhidden")?.empty, true, "숨김만 든 폴더는 빈 폴더로 그린다");
  assert.equal(m.get("Docs")?.empty, undefined);
  assert.equal(m.get("Docs")?.type, "dir");
});

test("S2b 없는 디렉터리는 null — 던지지 않는다(루트면 빈 폴더 판정으로 간다)", async () => {
  const missing = path.join(TREE, "nope");
  assert.equal(await S.localList(missing), null);
  assert.equal(runJs(S.PROJECT_LIST_JS, { dir: missing }), null);
});

test("S2c 검색 — 대소문자 무시 · 숨김 제외 · 깊이 상한 · 결과 상한", async () => {
  for (const [q, limit] of [["REPORT", 100], ["report", 1], ["secret", 100], ["nothing", 100]] as const) {
    const local = await S.localSearch(TREE, q, limit);
    const member = runJs(S.PROJECT_SEARCH_JS, { base: TREE, q, limit });
    assert.deepEqual(member, local, `q=${q} limit=${limit}`);
  }
  const hits = (await S.localSearch(TREE, "REPORT", 100)).map((h) => h.path).sort();
  assert.deepEqual(hits, ["Docs/Report.MD", "repo/src/report.ts"], "숨김·깊이 8 초과는 안 나온다");
  assert.equal((await S.localSearch(TREE, "report", 1)).length, 1);
  assert.deepEqual(await S.localSearch(TREE, "secret", 100), [], "숨김 파일은 이름이 맞아도 안 나온다");
});

test("S2c2 무거운 곳 건너뛰기(skipHeavy, #4562 터미널 경로 꼬리 찾기) — node_modules·git 레포 속은 안 걷는다 · 두 구현이 같다", async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), "pstore-heavy-"));
  for (const f of ["docs/a.md", "node_modules/pkg/a.md", "repo/.git/HEAD", "repo/src/a.md", "deep/x/a.md"]) {
    fs.mkdirSync(path.dirname(path.join(T, f)), { recursive: true });
    fs.writeFileSync(path.join(T, f), "x");
  }
  try {
    const all = (await S.localSearch(T, "a.md", 100)).map((h) => h.path).sort();
    assert.deepEqual(all, ["deep/x/a.md", "docs/a.md", "node_modules/pkg/a.md", "repo/src/a.md"], "옵션 없으면 종전대로 전부(자료 탭 검색)");
    const light = (await S.localSearch(T, "a.md", 100, true)).map((h) => h.path).sort();
    assert.deepEqual(light, ["deep/x/a.md", "docs/a.md"]);
    const member = (runJs(S.PROJECT_SEARCH_JS, { base: T, q: "a.md", limit: 100, skipHeavy: true }) as Array<{ path: string }>).map((h) => h.path).sort();
    assert.deepEqual(member, light, "멤버 저장소 구현도 같은 답");
    const memberAll = (runJs(S.PROJECT_SEARCH_JS, { base: T, q: "a.md", limit: 100 }) as Array<{ path: string }>).map((h) => h.path).sort();
    assert.deepEqual(memberAll, all);
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
});

test("S2d 매니페스트 — 파일만 · 숨김 제외 · 레포 서브트리 제외", async () => {
  const local = await manifestFiles(TREE);
  assert.deepEqual(runJs(S.PROJECT_MANIFEST_JS, { base: TREE, limit: 5000 }), local);
  assert.deepEqual(local.files.map((f) => f.path).sort(),
    ["Docs/Report.MD", "a.txt", "deep/1/2/3/4/5/6/7/8/9/report-deep.txt"]);
  assert.equal(local.truncated, false);
});

// #6229: 디렉터리는 요청한 읽기 화면에만 포함하고, 동기화 파일 목록에는 섞지 않는다.
test("S2d2 검색 매니페스트 — 빈 중첩 폴더 포함, 숨김·레포 제외, 기본 응답 유지", async () => {
  const dir = path.join(TMP, "search-directories");
  fs.mkdirSync(path.join(dir, "자료", "빈 폴더"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".hidden", "nested"), { recursive: true });
  put(path.join(dir, "repo", ".git"), "gitdir: /unused");
  put(path.join(dir, "자료", "보고서.txt"), "hello");
  const legacy = await manifestFiles(dir);
  assert.equal(legacy.directories, undefined);
  const found = await manifestFiles(dir, 5000, true);
  assert.deepEqual(found.directories?.slice().sort(), ["자료", "자료/빈 폴더"]);
  assert.deepEqual(found.files, legacy.files);
  assert.deepEqual(runJs(S.PROJECT_MANIFEST_JS, { base: dir, limit: 5000, includeDirectories: true }), found);
});

test("S2d3 검색 매니페스트 — 폴더 상한 정확히 일치와 초과", async () => {
  const dir = path.join(TMP, "directory-cap");
  fs.mkdirSync(path.join(dir, "a"), { recursive: true });
  fs.mkdirSync(path.join(dir, "b"), { recursive: true });
  const exact = await manifestFiles(dir, 2, true);
  assert.equal(exact.directories?.length, 2);
  assert.equal(exact.truncated, false);
  fs.mkdirSync(path.join(dir, "c"));
  const over = await manifestFiles(dir, 2, true);
  assert.equal(over.directories?.length, 2);
  assert.equal(over.truncated, true);
  assert.deepEqual(runJs(S.PROJECT_MANIFEST_JS, { base: dir, limit: 2, includeDirectories: true }), over);
});

test("S2e 매니페스트 상한 경계 — 정확히 상한 개면 잘리지 않았고, 하나 더 있으면 잘렸다", async () => {
  const dir = path.join(TMP, "cap");
  for (const n of ["1", "2", "3"]) put(path.join(dir, `${n}.txt`), n);
  const exact = await manifestFiles(dir, 3);
  assert.equal(exact.truncated, false);
  assert.deepEqual(runJs(S.PROJECT_MANIFEST_JS, { base: dir, limit: 3 }), exact);
  put(path.join(dir, "4.txt"), "4");
  const over = await manifestFiles(dir, 3);
  assert.equal(over.truncated, true);
  assert.equal(over.files.length, 3);
  assert.deepEqual(runJs(S.PROJECT_MANIFEST_JS, { base: dir, limit: 3 }), over);
});

test("S2f 문서 읽기 — 없음·폴더·상한 초과는 null", async () => {
  relayOff();
  const st = await S.projectStorage("project/81", null);
  const big = path.join(st.base, "big.txt");
  put(big, Buffer.alloc(8 * 1024 * 1024 + 1, 97));
  assert.equal(await st.readText(big), null, "상한(8MB)을 넘는 문서는 통째로 올리지 않는다");
  assert.equal(await st.readText(path.join(st.base, "nope.md")), null);
  assert.equal(await st.readText(st.base), null);
  const f = path.join(TREE, "a.txt");
  assert.equal(runJs(S.PROJECT_READ_TEXT_JS, { path: f, max: 0 }), null, "멤버 한 줄도 상한을 지킨다");
  assert.equal(runJs(S.PROJECT_READ_TEXT_JS, { path: f, max: 1 }), "a", "정확히 상한 크기면 읽는다");
  assert.equal(runJs(S.PROJECT_READ_TEXT_JS, { path: TREE, max: 99 }), null);
  assert.equal(runJs(S.PROJECT_READ_TEXT_JS, { path: path.join(TREE, "nope"), max: 99 }), null);
});

// ═══ S6 멤버 모드 op — 가짜 중계로 끝까지 ════════════════════════════════════

test("★★ S6 저장소 분리면 모든 op 가 그 멤버 경계를 거친다 — 게이트웨이 fs 로 새지 않는다", async () => {
  relayOn();
  try {
    const st = await S.projectStorage("project/80", actor);
    const b = st.base;
    const before = relayCalls().length;

    await st.mkdirp(path.join(b, "a", "b"));                                            // O5
    assert.ok(fs.statSync(path.join(b, "a", "b")).isDirectory());

    await st.writeText(path.join(b, "x", "y.md"), "처음");                              // O2 — 부모까지
    await st.writeText(path.join(b, "x", "y.md"), "덮어씀");
    assert.equal(read(path.join(b, "x", "y.md")), "덮어씀");
    assert.deepEqual(fs.readdirSync(path.join(b, "x")), ["y.md"], "임시파일이 남으면 안 된다");
    assert.equal(await st.readText(path.join(b, "x", "y.md")), "덮어씀");
    assert.equal(await st.readText(path.join(b, "x", "none.md")), null);

    await st.writeBuffer(path.join(b, "n", "o", "p.bin"), Buffer.from([0, 1, 2, 255]));  // O3
    assert.deepEqual([...fs.readFileSync(path.join(b, "n", "o", "p.bin"))], [0, 1, 2, 255]);

    await st.receive(Readable.from([Buffer.from("업로드")]), path.join(b, "up", "q.txt"), 1024);   // O1
    assert.equal(read(path.join(b, "up", "q.txt")), "업로드");
    await assert.rejects(st.receive(Readable.from([Buffer.alloc(64)]), path.join(b, "up", "q.txt"), 10), "상한을 넘으면 실패한다");
    assert.equal(read(path.join(b, "up", "q.txt")), "업로드", "실패한 업로드가 목적지를 건드리면 안 된다");

    const q = path.join(b, "up", "q.txt");                                               // O6
    assert.deepEqual(await st.stat(q), { file: true, dir: false, size: Buffer.byteLength("업로드"), mtime: Math.floor(fs.statSync(q).mtimeMs) });
    assert.equal(await st.stat(path.join(b, "none")), null);
    assert.equal((await st.stat(path.join(b, "up")))?.dir, true);

    const sink = new PassThrough();
    const chunks: Buffer[] = [];
    sink.on("data", (c: Buffer) => chunks.push(c));
    await st.readTo(q, sink);
    assert.equal(Buffer.concat(chunks).toString(), "업로드");

    const listed = await st.list(b);
    assert.deepEqual((listed ?? []).map((e) => e.name).sort(), ["a", "n", "up", "x"]);
    assert.equal(await st.list(path.join(b, "none")), null);
    assert.deepEqual((await st.manifest()).files.map((f) => f.path).sort(), ["n/o/p.bin", "up/q.txt", "x/y.md"]);
    assert.deepEqual((await st.search("p.bin")).map((h) => h.path), ["n/o/p.bin"]);

    await st.move(path.join(b, "x", "y.md"), path.join(b, "a", "y.md"));                // O5
    assert.equal(read(path.join(b, "a", "y.md")), "덮어씀");
    await st.remove(path.join(b, "n"));
    assert.equal(exists(path.join(b, "n")), false);

    fs.mkdirSync(path.join(TMP, "outside"), { recursive: true });                         // O4
    fs.symlinkSync(path.join(TMP, "outside"), path.join(b, "out"));
    assert.equal(await st.confined(path.join(b, "out", "z.txt")), false, "밖을 가리키는 링크 아래는 봉쇄 밖이다");
    assert.equal(await st.confined(path.join(b, "a", "y.md")), true);
    assert.equal(await st.confined(path.join(b, "새 폴더", "새 파일.txt")), true, "아직 없는 꼬리는 안쪽이다");

    //  #6629 읽기 입구 — 봉쇄와 stat 이 중계 **한 번**. 밖을 가리키면 ok=false 이고 그 파일의 크기 · 시각을 말하지 않는다.
    fs.writeFileSync(path.join(TMP, "outside", "z.txt"), "밖");
    const n0 = relayCalls().length;
    assert.deepEqual(await st.statForRead(path.join(b, "a", "y.md")), { ok: true, st: await st.stat(path.join(b, "a", "y.md")) });
    assert.equal(relayCalls().length - n0, 2, "statForRead 는 중계 한 번(+ 견주려고 부른 stat 한 번)");
    assert.deepEqual(await st.statForRead(path.join(b, "out", "z.txt")), { ok: false, st: null });
    assert.deepEqual(await st.statForRead(path.join(b, "a", "없는 파일")), { ok: true, st: null }, "없는 파일은 봉쇄가 아니라 없음(404)이다");

    const calls = relayCalls().slice(before);                                             // O7
    assert.ok(calls.length >= 16, `멤버 경계 호출이 너무 적다(${calls.length}) — 로컬 fs 로 샌 op 가 있다`);
    assert.ok(calls.every((l) => l.startsWith(`${OS_USER} `)), "모든 op 가 그 멤버 이름으로 가야 한다");
  } finally { relayOff(); }
});

test("★ S8 구간 읽기(#5480 — 미리보기 Range) — 로컬과 멤버 경계가 같은 바이트 · 마지막 1바이트 · 구간 부재면 전부", async () => {
  const data = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256));   // 파이프 버퍼(64KB)를 넘겨 스트리밍 경로를 탄다
  const collect = async (st: Awaited<ReturnType<typeof S.projectStorage>>, f: string, range?: { start: number; end: number } | null): Promise<Buffer> => {
    const sink = new PassThrough(); const parts: Buffer[] = [];
    sink.on("data", (c: Buffer) => parts.push(c));
    await st.readTo(f, sink, range);
    return Buffer.concat(parts);
  };
  const check = async (st: Awaited<ReturnType<typeof S.projectStorage>>, label: string): Promise<void> => {
    const f = path.join(st.base, "v", "clip.bin");
    put(f, data);
    assert.deepEqual(await collect(st, f, { start: 100, end: 199 }), data.subarray(100, 200), `${label} 가운데 구간`);
    assert.deepEqual(await collect(st, f, { start: 0, end: 0 }), data.subarray(0, 1), `${label} 첫 1바이트`);
    assert.deepEqual(await collect(st, f, { start: data.length - 1, end: data.length - 1 }), data.subarray(data.length - 1), `${label} 마지막 1바이트`);
    assert.deepEqual(await collect(st, f, { start: 1000, end: data.length - 1 }), data.subarray(1000), `${label} 열린 끝`);
    assert.deepEqual(await collect(st, f), data, `${label} 구간 부재 → 전부`);
    assert.deepEqual(await collect(st, f, null), data, `${label} 구간 null → 전부`);
  };
  relayOff();
  await check(await S.projectStorage("project/81", null), "로컬");
  relayOn();
  try {
    const st = await S.projectStorage("project/82", actor);
    const before = relayCalls().length;
    await check(st, "멤버");
    assert.ok(relayCalls().slice(before).every((l) => l.startsWith(`${OS_USER} `)), "구간 읽기도 멤버 경계를 거친다");
    assert.ok(relayCalls().length > before, "멤버 저장소의 읽기가 중계를 탔다(배선)");
  } finally { relayOff(); }
});

// ═══ S3 이관 ═══════════════════════════════════════════════════════════════════

const MTIME_S = Date.UTC(2020, 0, 2, 3, 4, 5) / 1000;

test("★★ S3 이관 — 없으면 복사 · 같으면 그대로 · 다르면 나란히 · 숨김·레포·생성물은 건드리지 않는다", async () => {
  const L = path.join(LOCAL_ROOT, "project", "90");
  const M = path.join(MEMBER_ROOT, "project", "90");
  put(path.join(L, "a.txt"), "alpha"); fs.utimesSync(path.join(L, "a.txt"), MTIME_S, MTIME_S);   // M1
  put(path.join(L, "same.txt"), "same"); put(path.join(M, "same.txt"), "same");                  // M2
  put(path.join(L, "diff.txt"), "local-version"); put(path.join(M, "diff.txt"), "member-version"); // M3
  put(path.join(L, "dup.txt"), "local-dup"); put(path.join(M, "dup.txt"), "member-dup");         // M4
  put(path.join(M, "dup (이관 사본).txt"), "other");
  put(path.join(L, "sub", "deep", "x.txt"), "x");                                                // M5
  fs.mkdirSync(path.join(L, "emptydir"), { recursive: true });                                   // M6
  put(path.join(L, ".lively", "project.json"), "{}"); put(path.join(L, ".hidden"), "h");         // M7
  put(path.join(L, "repo", ".git"), "gitdir: x"); put(path.join(L, "repo", "code.ts"), "code");  // M8
  put(path.join(L, "CLAUDE.md"), "@AGENTS.md\n"); put(path.join(M, "CLAUDE.md"), "# 사람 메모\n");  // M9
  put(path.join(L, "AGENTS.md"), agentsMd("규칙 R", "옛 digest", 90));                              // M10
  put(path.join(M, "AGENTS.md"), agentsMd("규칙 R", "새 digest", 90));
  put(path.join(L, "foreign.txt"), "남의 것"); put(path.join(L, "docs", "foreign-x.txt"), "남의 것 2");   // M17
  put(path.join(L, "docs", "mine.txt"), "내 것");
  relayOn();
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/90", actor, P(90));
    assert.equal(st.base, M);

    assert.equal(read(path.join(M, "a.txt")), "alpha", "M1 없는 파일은 복사한다");
    assert.equal(Math.floor(fs.statSync(path.join(M, "a.txt")).mtimeMs / 1000), MTIME_S, "M1 mtime 을 보존한다(동기화 원장 오판 방지)");
    assert.equal(read(path.join(M, "same.txt")), "same");
    assert.equal(exists(path.join(M, "same (이관 사본).txt")), false, "M2 같은 내용이면 사본을 만들지 않는다");
    assert.equal(read(path.join(M, "diff.txt")), "member-version", "M3 멤버 쪽 것을 덮지 않는다");
    assert.equal(read(path.join(M, "diff (이관 사본).txt")), "local-version", "M3 옛 것은 나란히 둔다");
    assert.equal(read(path.join(M, "dup.txt")), "member-dup");
    assert.equal(read(path.join(M, "dup (이관 사본).txt")), "other", "M4 이미 있는 사본도 덮지 않는다");
    assert.equal(read(path.join(M, "dup (이관 사본 2).txt")), "local-dup", "M4 다음 번호로 비켜 간다");
    assert.equal(read(path.join(M, "sub", "deep", "x.txt")), "x", "M5 하위 폴더째 옮긴다");
    assert.equal(exists(path.join(M, "emptydir")), false, "M6 빈 폴더는 누구 것인지 증명할 수 없어 옮기지 않는다");
    assert.equal(exists(path.join(M, ".hidden")), false, "M7 숨김은 옮기지 않는다");
    assert.equal(exists(path.join(M, ".lively")), false, "M7 호스트 마커는 옮기지 않는다(중앙 세션의 자기 pull 방지)");
    assert.equal(exists(path.join(M, "repo")), false, "M8 레포는 옮기지 않는다");
    assert.equal(read(path.join(M, "CLAUDE.md")), "# 사람 메모\n", "M9 사람이 쓴 CLAUDE.md 는 그대로");
    assert.equal(exists(path.join(M, "CLAUDE (이관 사본).md")), false, "M9 우리 import 한 줄은 사본으로 남길 정보가 없다");
    assert.equal(read(path.join(M, "AGENTS.md")), agentsMd("규칙 R", "새 digest", 90), "M10 규칙이 같으면 멤버 쪽 그대로");
    assert.equal(exists(path.join(M, "AGENTS (이관 사본).md")), false, "M10 digest 만 다른 사본은 소음이다");
    assert.deepEqual(walkNames(M).filter((n) => n.startsWith(".migrate-")), [], "임시파일이 남으면 안 된다");

    assert.equal(exists(path.join(M, "foreign.txt")), false, "M17 이 워크스페이스 자료가 아닌 파일은 옮기지 않는다");
    assert.equal(exists(path.join(M, "docs", "foreign-x.txt")), false, "M17 하위 폴더에서도 마찬가지");
    assert.equal(read(path.join(M, "docs", "mine.txt")), "내 것", "M17 같은 폴더의 내 파일은 옮긴다");
    assert.equal(read(path.join(L, "foreign.txt")), "남의 것", "M17 남의 것은 제자리에 둔다");
    assert.equal(read(path.join(L, "docs", "foreign-x.txt")), "남의 것 2");
    assert.equal(exists(path.join(L, ".lively", "migrated", "foreign.txt")), false, "M17 남의 것은 보관(이동)도 하지 않는다");
    assert.ok(exists(path.join(L, "docs")), "남의 파일이 남은 로컬 폴더는 걷지 않는다");
    assert.ok(exists(path.join(L, "emptydir")), "M6 옮기지 않은 빈 폴더는 그대로 둔다");
    assert.ok(ownCalls.some((c) => c.projectId === 90 && c.rels.includes("foreign.txt") && c.rels.includes("a.txt")), "소유 확인에 그 프로젝트 id 로 물어야 한다");
    assert.ok(ownCalls.every((c) => !c.rels.includes("AGENTS.md") && !c.rels.includes("CLAUDE.md")), "생성물은 자료 표가 아니라 내용으로 판정한다");

    for (const rel of ["a.txt", "same.txt", "diff.txt", "dup.txt", "sub/deep/x.txt", "docs/mine.txt", "CLAUDE.md", "AGENTS.md"]) {
      assert.equal(exists(path.join(L, rel)), false, `처리한 원본은 제자리에서 빠진다: ${rel}`);
      assert.ok(exists(path.join(L, ".lively", "migrated", rel)), `처리한 원본은 보관한다(지우지 않는다): ${rel}`);
    }
    assert.equal(read(path.join(L, ".lively", "migrated", "diff.txt")), "local-version");
    assert.equal(exists(path.join(L, "sub")), false, "M5 비워진 로컬 폴더는 걷힌다");
    assert.equal(read(path.join(L, ".hidden")), "h", "M7 숨김 원본은 그대로");
    assert.equal(read(path.join(L, ".lively", "project.json")), "{}", "M7 마커는 그대로");
    assert.equal(read(path.join(L, "repo", "code.ts")), "code", "M8 레포 원본은 그대로");

    //  M12 — 사람이 옮겨진 파일을 지운 뒤 다시 열어도 되살아나지 않는다.
    fs.rmSync(path.join(M, "a.txt"));
    S.resetMigrationMemo();
    await S.projectStorage("project/90", actor, P(90));
    assert.equal(exists(path.join(M, "a.txt")), false, "M12 지운 파일이 이관으로 되살아나면 안 된다");
    const again = await S.migrateLocalToMember(st);
    assert.deepEqual(again, { copied: 0, same: 0, renamed: 0, failed: 0, foreign: 2, more: false }, "M12 두 번째 이관은 내 할 일이 없다(남의 것 둘은 그대로 센다)");
  } finally { relayOff(); }
});

test("S3 M10b·M11 — 사람 규칙이 다른 AGENTS.md 는 나란히 · 멤버 쪽에 없으면 그대로 복사", async () => {
  const L1 = path.join(LOCAL_ROOT, "project", "91");
  const M1 = path.join(MEMBER_ROOT, "project", "91");
  put(path.join(L1, "AGENTS.md"), agentsMd("옛 규칙", "d1", 91));
  put(path.join(M1, "AGENTS.md"), agentsMd("다른 규칙", "d2", 91));
  const L2 = path.join(LOCAL_ROOT, "project", "92");
  put(path.join(L2, "AGENTS.md"), agentsMd("옛 규칙", "d1", 92));
  relayOn();
  try {
    S.resetMigrationMemo();
    await S.projectStorage("project/91", actor, P(91));
    assert.equal(read(path.join(M1, "AGENTS.md")), agentsMd("다른 규칙", "d2", 91), "M10b 멤버 쪽 규칙을 덮지 않는다");
    assert.equal(read(path.join(M1, "AGENTS (이관 사본).md")), agentsMd("옛 규칙", "d1", 91), "M10b 옛 규칙은 사본으로 보인다");
    await S.projectStorage("project/92", actor, P(92));
    assert.equal(read(path.join(MEMBER_ROOT, "project", "92", "AGENTS.md")), agentsMd("옛 규칙", "d1", 92), "M11 규칙이 든 AGENTS.md 가 건너간다");
  } finally { relayOff(); }
});

test("S3 M13 못 읽는 파일은 제자리에 남고 실패로 센다 — 고치면 다음 이관이 가져간다", { skip: process.getuid?.() === 0 ? "root 는 권한 비트를 무시한다" : false }, async () => {
  relayOn();
  try {
    const st = await S.projectStorage("project/93", actor, P(93));   // 로컬이 아직 비어 있을 때 연다(이관 할 일 0)
    const L = st.localBase;
    put(path.join(L, "ok.txt"), "ok");
    put(path.join(L, "locked.txt"), "secret");
    fs.chmodSync(path.join(L, "locked.txt"), 0o000);
    const r1 = await S.migrateLocalToMember(st);
    assert.equal(r1.copied, 1);
    assert.equal(r1.failed, 1, "실패를 삼키면 안 된다");
    assert.equal(exists(path.join(st.base, "locked.txt")), false);
    assert.ok(exists(path.join(L, "locked.txt")), "실패한 원본은 제자리에 남아야 다음에 다시 간다");
    assert.deepEqual(walkNames(st.base).filter((n) => n.startsWith(".migrate-")), [], "실패해도 임시파일을 남기지 않는다");
    fs.chmodSync(path.join(L, "locked.txt"), 0o644);
    const r2 = await S.migrateLocalToMember(st);
    assert.deepEqual(r2, { copied: 1, same: 0, renamed: 0, failed: 0, foreign: 0, more: false });
    assert.equal(read(path.join(st.base, "locked.txt")), "secret");
  } finally { relayOff(); }
});

test("S3 M14 게이트웨이 쪽 폴더가 없으면 할 일도 중계 호출도 없다", async () => {
  relayOn();
  try {
    const before = relayCalls().length;
    const st = await S.projectStorage("project/94", actor, P(94));
    assert.deepEqual(await S.migrateLocalToMember(st), { copied: 0, same: 0, renamed: 0, failed: 0, foreign: 0, more: false });
    assert.equal(relayCalls().length, before, "열기만 했는데 멤버 경계를 두드리면 안 된다");
  } finally { relayOff(); }
});

test("S3 M15 동시에 두 번 열어도 한 번만 옮긴다", async () => {
  put(path.join(LOCAL_ROOT, "project", "95", "c.txt"), "c");
  relayOn();
  try {
    S.resetMigrationMemo();
    await Promise.all([S.projectStorage("project/95", actor, P(95)), S.projectStorage("project/95", { user: user("tester") }, P(95))]);
    const M = path.join(MEMBER_ROOT, "project", "95");
    assert.equal(read(path.join(M, "c.txt")), "c");
    assert.deepEqual(fs.readdirSync(M).sort(), ["c.txt"], "경합으로 사본이 생기면 안 된다");
  } finally { relayOff(); }
});

test("S3 M16 한 번에 옮기는 수를 넘으면 나눠서 이어 간다", async () => {
  relayOn();
  try {
    const st = await S.projectStorage("project/96", actor, P(96));
    for (const n of ["1", "2", "3", "4", "5"]) put(path.join(st.localBase, `${n}.txt`), n);
    const r1 = await S.migrateLocalToMember(st, 2);
    assert.equal(r1.copied, 2);
    assert.equal(r1.more, true, "남은 것이 있다고 말해야 다음 열기가 이어 간다");
    const r2 = await S.migrateLocalToMember(st, 2);
    const r3 = await S.migrateLocalToMember(st, 2);
    assert.equal(r2.copied + r3.copied, 3);
    assert.equal(r3.more, false);
    assert.deepEqual(fs.readdirSync(st.base).sort(), ["1.txt", "2.txt", "3.txt", "4.txt", "5.txt"]);
  } finally { relayOff(); }
});

test("S3 M18 ★ 첫 줄이 이 프로젝트 머리가 아닌 AGENTS.md 는 남의 것일 수 있다 — 옮기지 않는다", async () => {
  const L = path.join(LOCAL_ROOT, "project", "97");
  put(path.join(L, "AGENTS.md"), agentsMd("남의 규칙", "d", 97, "다른 워크스페이스 프로젝트"));
  put(path.join(L, "CLAUDE.md"), "# 누군가의 메모\n");
  put(path.join(L, "ok.txt"), "ok");
  relayOn();
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/97", actor, P(97));
    assert.equal(exists(path.join(st.base, "AGENTS.md")), false, "남의 규칙이 이 프로젝트의 AGENTS.md 가 되면 안 된다");
    assert.equal(exists(path.join(st.base, "CLAUDE.md")), false, "import 한 줄이 아닌 CLAUDE.md 는 누구 것인지 모른다");
    assert.equal(read(path.join(st.base, "ok.txt")), "ok");
    assert.ok(exists(path.join(L, "AGENTS.md")) && exists(path.join(L, "CLAUDE.md")), "남의 것일 수 있는 원본은 제자리에 둔다");
  } finally { relayOff(); }
});

test("S3 M19 프로젝트를 모르고 연 저장소는 이관하지 않는다", async () => {
  const L = path.join(LOCAL_ROOT, "project", "98");
  put(path.join(L, "a.txt"), "a");
  relayOn();
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/98", actor);
    assert.equal(st.project, null);
    assert.equal(exists(path.join(st.base, "a.txt")), false);
    assert.equal(read(path.join(L, "a.txt")), "a");
    assert.deepEqual(await S.migrateLocalToMember(st), { copied: 0, same: 0, renamed: 0, failed: 0, foreign: 0, more: false });
  } finally { relayOff(); }
});

test("S3 M20 소유 확인이 실패하면 아무것도 옮기지 않는다 — 여는 것 자체는 된다", async () => {
  const L = path.join(LOCAL_ROOT, "project", "99");
  put(path.join(L, "a.txt"), "a");
  relayOn();
  S.setMigrationOwnership(async () => { throw new Error("db down"); });
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/99", actor, P(99));
    assert.equal(st.base, path.join(MEMBER_ROOT, "project", "99"), "이관이 실패해도 저장소는 열린다");
    assert.equal(exists(path.join(st.base, "a.txt")), false, "소유를 모르면 옮기지 않는다(fail-closed)");
    assert.equal(read(path.join(L, "a.txt")), "a");
  } finally {
    relayOff();
    S.setMigrationOwnership(async (q) => new Set(q.rels.filter((r) => !path.posix.basename(r).startsWith("foreign"))));
  }
});

test("S3 M21 ★ 이름을 바꾼 프로젝트 — 그 파일이 쓰인 시각에 쓰던 이름의 머리면 옮긴다(규칙 보존)", async () => {
  const L = path.join(LOCAL_ROOT, "project", "101");
  const old = agentsMd("옛 이름 시절 규칙", "d", 101, "옛 이름");
  put(path.join(L, "AGENTS.md"), old);
  stamp(path.join(L, "AGENTS.md"), T_WRITE);
  //  옛 이름은 파일을 쓰기 하루 전에 붙였고, 배포 뒤(하루 뒤) 새 이름으로 바꿨다 — 그 바꾸기가 첫 접촉이다
  TIMELINE.set(101, [{ at: T_WRITE - DAY, name: "옛 이름" }, { at: T_WRITE + DAY, name: "새 이름" }]);
  nameCalls.length = 0;
  relayOn();
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/101", actor, { id: 101, name: "새 이름" });
    assert.equal(read(path.join(st.base, "AGENTS.md")), old, "배포 뒤 첫 접촉이 이름 바꾸기여도 사람 규칙이 건너가야 한다");
    assert.equal(exists(path.join(L, "AGENTS.md")), false, "옮긴 원본은 보관으로 빠진다");
    assert.equal(read(path.join(L, ".lively", "migrated", "AGENTS.md")), old);
    assert.deepEqual(nameCalls, [{ projectId: 101, from: T_WRITE - S.NAME_CLOCK_SKEW_MS, to: T_WRITE + S.NAME_CLOCK_SKEW_MS }],
      "그 프로젝트 번호로, **그 파일이 쓰인 시각** 창을 물어야 한다");
  } finally { relayOff(); TIMELINE.delete(101); }
});

test("S3 M22 ★★ 이름을 바꿔 가며 사전을 쌓아도 소용없다 — 파일이 쓰인 뒤에 붙인 이름·그 전에 버린 이름은 증명이 아니다", async () => {
  //  번호가 겹친 남의 워크스페이스(여기선 102)가 배포 뒤 이름을 30번 바꿔 «우리 이름» 을 이력에 넣었다
  const L = path.join(LOCAL_ROOT, "project", "102");
  put(path.join(L, "AGENTS.md"), agentsMd("남의 규칙", "d", 102, "사전 17"));
  stamp(path.join(L, "AGENTS.md"), T_WRITE);
  TIMELINE.set(102, [
    { at: T_WRITE - 3 * DAY, name: "남의 워크스페이스 이름" },
    ...Array.from({ length: 30 }, (_, i) => ({ at: T_WRITE + DAY + i * 1000, name: `사전 ${i + 1}` })),
  ]);
  //  M22b — 파일이 쓰이기 **전에** 그 이름을 잠깐 달았다가 버렸다(쓰일 때는 다른 이름이었다)
  const L2 = path.join(LOCAL_ROOT, "project", "106");
  put(path.join(L2, "AGENTS.md"), agentsMd("남의 규칙", "d", 106, "잠깐 단 이름"));
  stamp(path.join(L2, "AGENTS.md"), T_WRITE);
  TIMELINE.set(106, [{ at: T_WRITE - 2 * DAY, name: "잠깐 단 이름" }, { at: T_WRITE - DAY, name: "쓰일 때 이름" }]);
  relayOn();
  try {
    S.resetMigrationMemo();
    const s102 = await S.projectStorage("project/102", actor, { id: 102, name: "사전 30" });
    const s106 = await S.projectStorage("project/106", actor, { id: 106, name: "지금 이름" });
    assert.equal(exists(path.join(s102.base, "AGENTS.md")), false, "M22 배포 뒤에 쌓은 이름으로 남의 AGENTS.md 를 끌어오면 안 된다");
    assert.equal(exists(path.join(s106.base, "AGENTS.md")), false, "M22b 쓰일 때의 이름이 아니다");
    assert.ok(exists(path.join(L, "AGENTS.md")) && exists(path.join(L2, "AGENTS.md")), "제자리에 둔다");
    //  재시작 뒤 다시 열어도(메모 초기화) 답이 같다 — 창은 과거에 닫혀 있다
    S.resetMigrationMemo();
    await S.projectStorage("project/102", actor, { id: 102, name: "사전 31" });
    assert.equal(exists(path.join(s102.base, "AGENTS.md")), false);
  } finally { relayOff(); TIMELINE.delete(102); TIMELINE.delete(106); }
});

test("S3 M23 이름은 맞아도 첫 줄의 번호가 다른 프로젝트면 옮기지 않는다(묻지도 않는다)", async () => {
  const L = path.join(LOCAL_ROOT, "project", "103");
  put(path.join(L, "AGENTS.md"), agentsMd("남의 규칙", "d", 7, "옛 이름 103"));
  stamp(path.join(L, "AGENTS.md"), T_WRITE);
  TIMELINE.set(103, [{ at: T_WRITE - DAY, name: "옛 이름 103" }]);
  nameCalls.length = 0;
  relayOn();
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/103", actor, { id: 103, name: "지금 이름" });
    assert.equal(exists(path.join(st.base, "AGENTS.md")), false);
    assert.ok(exists(path.join(L, "AGENTS.md")));
    assert.deepEqual(nameCalls, []);
  } finally { relayOff(); TIMELINE.delete(103); }
});

test("S3 M24 ★ 이름 조회가 실패하면 옮기지 않고, 다음에 다시 간다 — 여는 것 자체는 된다", async () => {
  const L = path.join(LOCAL_ROOT, "project", "104");
  const old = agentsMd("규칙 104", "d", 104, "옛 이름 104");
  put(path.join(L, "AGENTS.md"), old);
  stamp(path.join(L, "AGENTS.md"), T_WRITE);
  relayOn();
  S.setMigrationNamesAt(async () => { throw new Error("db down"); });
  try {
    S.resetMigrationMemo();
    const st = await S.projectStorage("project/104", actor, { id: 104, name: "새 이름 104" });
    assert.equal(st.base, path.join(MEMBER_ROOT, "project", "104"), "조회가 실패해도 저장소는 열린다");
    assert.equal(exists(path.join(st.base, "AGENTS.md")), false, "소유를 모르면 옮기지 않는다(fail-closed)");
    await assert.rejects(S.ownsAgentsMd(old, { id: 104, name: "새 이름 104" }, T_WRITE), /db down/,
      "판정 실패를 «남의 것» 으로 삼키면 영영 안 옮긴다");
    //  조회가 살아나면 다시 간다(실패는 확정으로 기억하지 않는다)
    S.setMigrationNamesAt(fakeNamesAt);
    TIMELINE.set(104, [{ at: T_WRITE - DAY, name: "옛 이름 104" }]);
    const r = await S.migrateLocalToMember(st);
    assert.equal(r.copied, 1);
    assert.equal(read(path.join(st.base, "AGENTS.md")), old);
  } finally { relayOff(); S.setMigrationNamesAt(fakeNamesAt); TIMELINE.delete(104); }
});

test("S3 M25 조회 없이 끝나는 경우 — 지금 이름 · 번호 모양이 아님 · 쓰인 시각을 모름", async () => {
  nameCalls.length = 0;
  const p = { id: 105, name: "지금 이름" };
  TIMELINE.set(105, [{ at: T_WRITE - DAY, name: "옛 이름" }]);
  try {
    assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 105, "지금 이름"), p, T_WRITE), true);
    assert.equal(await S.ownsAgentsMd("# 사람이 쓴 문서\n\n내용\n", p, T_WRITE), false);
    assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 1050, "옛 이름"), p, T_WRITE), false, "번호 접미가 다른 머리(1050)는 105 가 아니다");
    assert.equal(await S.ownsAgentsMd("", p, T_WRITE), false);
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 105, "옛 이름"), p, bad), false, `쓰인 시각 ${bad} 로는 증명 못 한다`);
    }
    assert.deepEqual(nameCalls, [], "헛조회 — 답이 정해진 경우 DB 에 묻지 않는다");
    //  CRLF 머리도 같은 판정
    assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 105, "옛 이름").replace(/\n/g, "\r\n"), p, T_WRITE), true);
    assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 105, "옛 이름"), { id: 105, name: null }, T_WRITE), true,
      "지금 이름을 몰라도 그 시각의 이름이면 증명된다");
    assert.equal(await S.ownsAgentsMd(agentsMd("r", "d", 105, "옛 이름   (사본"), p, T_WRITE), false,
      "머리의 이름이 그 시각 이름으로 **시작**만 해서는 안 된다 — 이름 전체가 같아야 한다");
  } finally { TIMELINE.delete(105); }
});

test("S3 M26 시계 어긋남 경계 — 파일 시각 ±허용치 안에서 붙인 이름은 받고, 밖이면 안 받는다", async () => {
  const p = { id: 107, name: "지금 이름" };
  const K = S.NAME_CLOCK_SKEW_MS;
  const md = agentsMd("r", "d", 107, "바꾼 이름");
  const cases: Array<[string, number, boolean]> = [
    ["DB 시각이 파일보다 조금 늦게 찍힘(허용치 안)", T_WRITE + K - 1, true],
    ["정확히 +허용치", T_WRITE + K, true],
    ["+허용치 넘음", T_WRITE + K + 1, false],
    ["정확히 −허용치(그 시각에 유효)", T_WRITE - K, true],
    ["훨씬 전에 붙여 쓰일 때까지 유효", T_WRITE - 5 * DAY, true],
    //  허용치의 크기 — 상대값만 재면 0 이나 하루로 바꿔도 초록이다
    ["DB 시계가 30초 앞섬(이름 바꾸기 직후 재생성이 파일을 씀)", T_WRITE + 30_000, true],
    ["10분 뒤에 붙인 이름은 그 파일의 이름이 아니다", T_WRITE + 10 * 60_000, false],
  ];
  try {
    for (const [label, at, want] of cases) {
      TIMELINE.set(107, [{ at: T_WRITE - 10 * DAY, name: "처음 이름" }, { at, name: "바꾼 이름" }]);
      assert.equal(await S.ownsAgentsMd(md, p, T_WRITE), want, label);
    }
  } finally { TIMELINE.delete(107); }
});

// ═══ S7 배선 ═══════════════════════════════════════════════════════════════════

const src = (rel: string): string => fs.readFileSync(new URL(rel, import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
const repoFile = (rel: string): string => fs.readFileSync(path.resolve(new URL("../../", import.meta.url).pathname.replace("/dist/", "/"), rel), "utf8");

/** 라우트 머리부터 다음 `app.` 등록 전까지 */
function routeBody(file: string, head: string): string {
  const at = file.indexOf(head);
  assert.ok(at >= 0, `라우트가 없다: ${head}`);
  const next = file.indexOf("app.", at + head.length);
  return file.slice(at, next < 0 ? undefined : next);
}

test("W1·W2 파일 라우트는 전부 요청자 권한의 저장소(projStore)를 지난다 · 라우트 파일은 node:fs 를 안 쓴다", () => {
  const routes = src("./project-routes.ts");
  for (const head of [
    "app.get(`${prefix}/:id/files`", "app.get(`${prefix}/:id/file`", "app.put(`${prefix}/:id/file`",
    "app.post(`${prefix}/:id/folder`", "app.post(`${prefix}/:id/file/rename`", "app.post(`${prefix}/:id/move`",
    "app.delete(`${prefix}/:id/file`", "app.get(`${prefix}/:id/shared/manifest`",
    "app.post(`${prefix}/:id/rules`", "app.get(`${prefix}/:id/agents`",
  ]) {
    const body = routeBody(routes, head);
    assert.match(body, /await projStore\(/, `${head} 가 저장소를 안 지난다 — 곁칸이 게이트웨이 로컬을 다시 읽게 된다`);
    assert.doesNotMatch(body, /projBase\(|projectAbsPath\(|\bfsp?\./, `${head} 가 게이트웨이 fs 를 직접 만진다`);
  }
  const rules=routes.slice(routes.indexOf("export async function projectRules("),routes.indexOf("export async function projectSessions("));
  assert.match(rules,/await visibleProject\(user,id,projectSource\)/);
  assert.match(rules,/await projectStorage\(project\.folder,\{user\}/);
  assert.match(rules,/readProjectAgentsMd\(store\)/);
  assert.doesNotMatch(routes, /from "node:fs(\/promises)?"/, "라우트 파일이 fs 를 가져오면 저장소를 우회하는 길이 생긴다");
  assert.match(routeBody(routes, "app.put(`${prefix}/:id/file`"), /osUser: store\.osUser/, "업로드 마무리가 바이트가 놓인 경계를 모른다");
});

test("W3 생성기·주입·자료 원본·노드 업로드 정본·첫 지시 첨부가 게이트웨이 로컬 경로로 파일을 만지지 않는다", () => {
  for (const rel of ["../v6/agents-md.ts", "../terminal/session-project-routes.ts", "../ingest/local-file.ts", "./attach-relocate.ts", "../terminal/terminal-files.ts"]) {
    assert.doesNotMatch(src(rel), /projectAbsPath/, `${rel} 이 게이트웨이 로컬 경로를 직접 푼다`);
  }
  const agents = src("../v6/agents-md.ts");
  assert.match(agents, /await st\.writeText\(file, content\)/, "AGENTS.md 를 저장소로 쓰지 않는다");
  //  #6793 — CLAUDE.md 는 폴더 만들기 · AGENTS.md 읽기와 함께 한 번만 읽고, 그 글로 사람 글 보존 판정을 한다.
  assert.match(agents, /Promise\.all\(\[st\.mkdirp\(st\.base\), st\.readText\(file\), st\.readText\(claude\)\]\)/, "CLAUDE.md 를 저장소로 읽지 않는다");
  assert.match(agents, /nextClaudeMd\(claudePrev, found\.from\)/, "CLAUDE.md 를 사람 글 보존 판정 없이 쓴다");
  assert.match(src("../terminal/terminal-files.ts"), /await gw\.store\.writeBuffer\(absGw, bodyBuf\)/, "노드 업로드 정본이 저장소를 안 지난다");
  assert.match(src("../terminal/terminal-files.ts"), /osUser: gw\.store\.osUser/, "노드 업로드 마무리가 경계를 모른다");
  assert.match(src("../terminal/session-project-routes.ts"), /projectStorage\(project\.folder, \{ user: u \}, /, "주입이 요청자 권한 저장소를 안 연다");
  assert.match(src("../ingest/local-file.ts"), /projectStorage\(row\.folder, /, "자료 원본이 저장소를 안 연다");
  assert.match(src("./attach-relocate.ts"), /projectStorage\(o\.folder, \{ memberId: o\.memberId \}, \{ id: o\.projectId, name: o\.projectName \?\? null \}\)/, "첫 지시 첨부가 저장소를 안 연다");
});

test("W4 곁칸 숨김 목록에 AGENTS.md·CLAUDE.md 가 없다(잡음 파일은 계속 숨긴다)", () => {
  const kit = repoFile("web/v2/panes-kit.ts");
  const m = kit.match(/export const MACHINE_FILES = new Set\(\[([^\]]*)\]\)/);
  assert.ok(m, "MACHINE_FILES 정의를 못 찾았다(모양이 바뀌었으면 이 시험을 먼저 고칠 것)");
  const names = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(!names.includes("AGENTS.md") && !names.includes("CLAUDE.md"), `일반 파일과 같아야 한다: ${names.join(", ")}`);
  assert.ok(names.includes(".DS_Store"), "잡음 파일 숨김까지 걷으면 안 된다");
});

test("W5 호스트 마커는 게이트웨이 쪽에만 — 멤버 저장소(중앙 세션 cwd)에 심지 않는다", () => {
  const agents = src("../v6/agents-md.ts");
  assert.match(agents, /await writeProjectMarker\(st\.localBase, p\)/);
  assert.doesNotMatch(agents, /writeProjectMarker\(st\.base/);
});


test("W7 ★ 목록 라우트도 목록을 읽기 **전에** 멤버 모드 링크 봉쇄를 건다(리뷰 blocking)", () => {
  const body = routeBody(src("./project-routes.ts"), "app.get(`${prefix}/:id/files`");
  const jail = body.indexOf("await jailIfMember(store, abs)");
  const list = body.indexOf("await store.list(abs)");
  assert.ok(jail > 0, "목록 라우트에 봉쇄가 없다 — 세션이 심은 링크로 폴더 밖 목록이 곁칸에 나간다");
  assert.ok(list > jail, "봉쇄가 목록을 읽은 뒤에 오면 소용없다");
  //  #6629 파일 읽기는 봉쇄와 stat 을 한 번에 묻는다(statForRead) — 밖이면 읽기 · 옮긴 기록 따라가기보다 **먼저** 던져야 한다.
  const file = routeBody(src("./project-routes.ts"), "app.get(`${prefix}/:id/file`");
  const gate = file.search(/const probed = await store\.statForRead\(abs\);\n\s*if \(!probed\.ok\) throw new HttpError\(400/);
  assert.ok(gate > 0, "파일 읽기 라우트에 봉쇄가 없다");
  assert.ok(file.indexOf("store.readTo(") > gate && file.indexOf("movedInProject(") > gate, "봉쇄가 읽은 뒤에 오면 소용없다");
  for (const head of ["app.post(`${prefix}/:id/file/rename`", "app.post(`${prefix}/:id/move`", "app.delete(`${prefix}/:id/file`"]) {
    assert.match(routeBody(src("./project-routes.ts"), head), /await jailIfMember\(store, /, `${head} 에 봉쇄가 없다`);
  }
  for (const head of ["app.put(`${prefix}/:id/file`", "app.post(`${prefix}/:id/folder`"]) {
    assert.match(routeBody(src("./project-routes.ts"), head), /await resolveInProject\(store, /, `${head} 가 쓰기 관문을 안 지난다`);
  }
});

test("W9 기본 소유 확인은 이 워크스페이스 자료 표에서 그 프로젝트 좌표를 찾는다 · 모든 입구가 프로젝트를 넘긴다", () => {
  const store = src("./project-storage.ts");
  assert.match(store, /localExternalId\(\{ kind: "project", id: projectId \}, r\)/, "자료 좌표를 다른 모양으로 만들면 아무것도 소유로 안 잡힌다");
  assert.match(store, /FROM source WHERE external_system=\$1 AND external_instance=\$2 AND external_id = ANY\(\$3::text\[\]\)/);
  assert.match(store, /if \(p\) await settleMigration\(store\);/, "프로젝트를 모르면 이관하지 않아야 한다");
  assert.match(src("./project-routes.ts"), /projectStorage\(project\.folder, \{ user: userOf\(req\) \}, \{ id: project\.id, name: project\.name \}\)/);
  assert.match(src("../v6/agents-md.ts"), /\{ id: p\.id, name: p\.name \?\? null \}/);
  assert.match(src("../terminal/session-project-routes.ts"), /projectStorage\(project\.folder, \{ user: u \}, \{ id: project\.id, name: project\.name \}\)/);
  assert.match(src("../ingest/local-file.ts"), /\{ id: row\.id, name: row\.name \}/);
  assert.match(src("../terminal/terminal-files.ts"), /projectStorage\(row\.folder, \{ memberId \}, \{ id: pid, name: row\.name \}\)/);
});

test("W10·W11 첫 지시 첨부도 프로젝트 이름을 넘긴다 · 기본 이름 이력은 이 워크스페이스 감사 기록의 before/after 이름이다", () => {
  assert.match(src("../terminal/routes.ts"), /relocateAttachmentsToProject\(\{[^}]*projectName: made\.name,/, "첫 지시 첨부가 이름 없이 저장소를 연다");
  assert.match(src("./first-prompt-project.ts"), /return \{ id: project\.id, folder, name: row\?\.name \?\? null \};/);
  const store = src("./project-storage.ts");
  //  그 시각에 유효하던 이름(가장 늦은 행 하나) + 창 안에서 붙인 이름(상한) — 이력 전체를 받으면 사전 대조 길이 열린다
  assert.match(store, /WHERE entity='project' AND entity_key=\$1 AND at <= \$2 AND after->>'name' IS NOT NULL\s+ORDER BY at DESC, id DESC LIMIT 1\)/);
  assert.match(store, /WHERE entity='project' AND entity_key=\$1 AND at > \$2 AND at <= \$3 AND after->>'name' IS NOT NULL\s+ORDER BY at ASC, id ASC LIMIT \$\{NAMES_IN_WINDOW_MAX\}\)/);
  assert.doesNotMatch(store, /before->>'name'/, "버린 이름(before)까지 받으면 그 시각의 이름이 아니다");
  assert.match(store, /\[String\(projectId\), from, to\]\);/, "감사 행의 entity_key 는 문자열 id 다(auditProject(String(id), …))");
  assert.match(store, /if \(t != null && \(await ownsAgentsMd\(t, project, f\.mtime\)\)\) out\.add\(f\.rel\);/, "이관이 그 파일의 시각으로 묻지 않는다");
  assert.match(src("../v6/project-store.ts"), /auditOrgContent\("project", entityKey, op, before, after, ctx\)/, "감사 기록의 entity 이름이 바뀌면 이력 조회가 빈손이 된다");
});
