// 게스트의 파일 · 대화 읽기(#6707). 파일 도우미 안에서 도는 글을 실제 node 로 돌린다. 연 자리를 /proc 로 확인하므로 리눅스에서만 돈다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lvly-guest-files-")));
process.env.LIVELY_MEMBER_HOME_BASE = path.join(top, "home");
process.env.LIVELY_GUEST_MEMBER = "kim";
const { guestFiles, guestOps, FILE_JS } = await import("./guest-files.js");
const { guestLogins } = await import("./guest-ai.js");
const { NODE_OPS } = await import("./protocol.js");
const { readLocalSessionTranscriptChunk } = await import("./local-chat-transcript.js");
const { sessionPrompts } = await import("../terminal/terminal-transcript.js");
const { harnessIo } = await import("../terminal/harness-io/adapter.js");
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

const linux = { skip: process.platform === "linux" ? false : "리눅스에서만 돈다" };
const shared = path.join(top, "work/shared"), home = path.join(top, "home/box_kim"), work = path.join(shared, "project/1"), outside = path.join(top, "바깥");
for (const d of [work, home, outside, path.join(shared, "project/2")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(outside, "비밀.txt"), "보면 안 된다"); fs.writeFileSync(path.join(shared, "project/2/남의 폴더.txt"), "다른 작업 폴더");

const asked: unknown[] = [];
const node = (_who: string, js: string, input: unknown): Promise<unknown> => new Promise((ok, no) => {
  asked.push(input); const c = spawn(process.execPath, ["-e", js], { stdio: ["pipe", "pipe", "inherit"], timeout: 10_000 }); let out = "";
  c.stdout.on("data", (d) => { out += d; }); c.on("close", () => { try { ok(JSON.parse(out)); } catch (e) { no(e as Error); } }); c.stdin.end(JSON.stringify(input));
});
const files = (dir = work, run = node) => guestFiles({ member: "kim", roots: [shared], dir: async () => dir, run, sh: async (_who, s) => execFileSync("sh", ["-c", s], { encoding: "utf8" }) });
const b64 = (s: string): string => Buffer.from(s).toString("base64");
const list = async (sub = "", dir = work) => (await files(dir).ops.fsLs!({ id: "box-1", sub })) as { path: string; parent: string | null; root: string; items: Array<{ name: string; type: string; size: number; linkTarget?: string }> };
const read = (p: string, offset = 0, len = 0, f = files()) => f.ops.fsRead!({ id: "box-1", path: p, offset, len }) as Promise<{ size: number; data: string; eof: boolean }>;
const write = (p: string, s: string, offset = 0, f = files()) => f.ops.fsWrite!({ id: "box-1", path: p, offset, data: b64(s) }) as Promise<{ ok: boolean; path: string }>;

test("쓰고 읽고 목록을 본다. 답의 모양은 보통 노드와 같다", linux, async () => {
  assert.deepEqual(await write("새 폴더/글.txt", "안녕"), { ok: true, path: path.join(work, "새 폴더/글.txt") }); await write("새 폴더/글.txt", "하세요", 6);
  assert.equal(fs.readFileSync(path.join(work, "새 폴더/글.txt"), "utf8"), "안녕하세요"); await write("새 폴더/글.txt", "다시"); assert.equal(fs.readFileSync(path.join(work, "새 폴더/글.txt"), "utf8"), "다시");
  assert.deepEqual(await read("새 폴더/글.txt"), { size: 6, data: "", eof: false }); assert.deepEqual(await read("새 폴더/글.txt", 3, 100), { size: 6, data: b64("시"), eof: true });
  await files().ops.fsMkdir!({ id: "box-1", sub: "가/나" }); fs.writeFileSync(path.join(work, ".숨김"), ""); fs.writeFileSync(path.join(work, "0.txt"), "0"); fs.symlinkSync("새 폴더", path.join(work, "링크"));
  const l = await list(); assert.deepEqual([l.path, l.parent, l.root], ["", null, work]); assert.deepEqual(l.items.map((x) => [x.name, x.type, x.size]), [["가", "dir", 0], ["링크", "dir", 0], ["새 폴더", "dir", 0], ["0.txt", "file", 1]]); assert.equal(l.items[1]!.linkTarget, "새 폴더");
  assert.deepEqual([(await list("가/나")).path, (await list("가/나")).parent, (await list("링크")).items.length], ["가/나", "가", 1]);
});
test("없는 것과 파일이 아닌 것을 가른다. 이름 붙은 파이프에 멈추지 않는다", linux, async () => {
  await assert.rejects(read("없음"), /파일 없음/); await assert.rejects(list("없음"), /디렉터리 없음/); await assert.rejects(read("가"), /파일이 아닙니다/); await assert.rejects(list("0.txt"), /디렉터리 없음/);
  await assert.rejects(read(""), /경로가 필요합니다/); execFileSync("mkfifo", [path.join(work, "관")]); await assert.rejects(read("관", 0, 10), /파일이 아닙니다/);
});
test("★ 세션이 작업 폴더를 바꿔 대도 세션이 보는 자리 밖은 다루지 않는다", linux, async () => {
  asked.length = 0; for (const dir of ["/run/lvly-linked", "/var/lib/lively-agent", outside, `${shared}-둘째`, path.join(shared, "../../바깥"), "/"]) await assert.rejects(files(dir).ops.fsLs!({ id: "box-1", sub: "" }), /허용 경로/, dir);
  assert.equal(asked.length, 0, "도우미에게 묻기 전에 막지 않는다"); await assert.rejects(list("../2"), /허용 경로/); await assert.rejects(write("../2/새것", "x"), /허용 경로/);
  fs.symlinkSync(outside, path.join(shared, "project/가짜")); await assert.rejects(list("", path.join(shared, "project/가짜")), /허용 경로/); await assert.rejects(write("새것", "x", 0, files(path.join(shared, "project/가짜"))), /허용 경로/); assert.deepEqual(fs.readdirSync(outside), ["비밀.txt"]);
  assert.equal((await list("", home)).root, home);
});
test("★ 바깥을 가리키는 링크로 읽거나 쓰지 않는다. 끊어진 링크에도 쓰지 않는다", linux, async () => {
  for (const [name, to] of [["밖", outside], ["옆", "../2"]] as const) { fs.symlinkSync(to, path.join(work, name)); await assert.rejects(list(name), /허용 경로/); await assert.rejects(write(`${name}/새것`, "x"), /허용 경로/); await assert.rejects(files().ops.fsMkdir!({ id: "box-1", sub: `${name}/a/b` }), /허용 경로/); }
  fs.symlinkSync(path.join(outside, "비밀.txt"), path.join(work, "비밀")); await assert.rejects(read("비밀", 0, 100), /허용 경로/); await assert.rejects(write("비밀", "x"), /허용 경로/);
  fs.symlinkSync(path.join(outside, "아직 없음"), path.join(work, "끊김")); await assert.rejects(write("끊김", "x")); assert.deepEqual(fs.readdirSync(outside), ["비밀.txt"]); assert.equal(fs.readFileSync(path.join(outside, "비밀.txt"), "utf8"), "보면 안 된다");
});
test("★ 확인한 다음 여는 사이에 링크로 바뀌어도 바깥을 열지 않는다", linux, async () => {
  const late = FILE_JS.replaceAll("fs.realpathSync(a.abs)", "a.abs").replaceAll("fs.realpathSync(up)", "up").replaceAll("fs.realpathSync(p)", "p"); assert.notEqual(late, FILE_JS); const f = files(work, (w, _js, i) => node(w, late, i));
  await assert.rejects(read("밖/비밀.txt", 0, 100, f), /허용 경로/); await assert.rejects(write("밖/비밀.txt", "x", 0, f)); fs.mkdirSync(path.join(outside, "안쪽")); await assert.rejects(write("밖/안쪽/새것", "x", 0, f), /허용 경로/); assert.equal(fs.readFileSync(path.join(outside, "비밀.txt"), "utf8"), "보면 안 된다"); assert.deepEqual(fs.readdirSync(path.join(outside, "안쪽")), []);
});
test("대화 기록 ★ 규약의 자리에서만 읽고, 찾은 자리를 기억한다. 없어지면 다시 찾는다", linux, async () => {
  const id = "3c4a47bf-e654-453a-80f8-b6c7a3a4c94c", s = { harness: "claude", dir: work, owner: "kim" }, t = files().transcripts, at = harnessIo("claude")!.pathFor!(harnessIo("claude")!.roots([home], "kim")[0]!, { cwd: work, convId: id })!;
  assert.equal((await readLocalSessionTranscriptChunk(s, id, 0, 0, t)).found, false); fs.mkdirSync(path.dirname(at), { recursive: true });
  const line = (o: object): string => JSON.stringify({ timestamp: "2026-12-22T01:00:00Z", ...o }) + "\n";
  fs.writeFileSync(at, line({ type: "user", message: { content: "첫 질문" } }) + line({ type: "user", message: { content: [{ type: "tool_result", content: "도구 결과" }] } }) + line({ type: "assistant", message: { content: "답" } }));
  const all = await readLocalSessionTranscriptChunk(s, id, 0, 1 << 20, t); assert.ok(all.found && all.eof); assert.match(Buffer.from(all.data, "base64").toString(), /첫 질문/); assert.deepEqual(await readLocalSessionTranscriptChunk(s, id, 3, 4, t), { found: true, size: all.size, offset: 3, data: Buffer.from(all.data, "base64").subarray(3, 7).toString("base64"), eof: false });
  asked.length = 0; await readLocalSessionTranscriptChunk(s, id, 0, 0, t); assert.equal(asked.length, 2); assert.deepEqual((await sessionPrompts(work, 10, files().promptFiles)).prompts.map((p) => p.text), ["첫 질문"]);
  fs.rmSync(at); assert.equal((await readLocalSessionTranscriptChunk(s, id, 0, 0, t)).found, false);
  const day = path.join(home, ".codex/sessions/2026/12/22"), c = { ...s, harness: "codex" }; assert.equal((await readLocalSessionTranscriptChunk(c, id, 0, 0, t)).found, false); fs.mkdirSync(day, { recursive: true }); fs.writeFileSync(path.join(day, `rollout-2026-12-22T01-00-00-${id}.jsonl`), "코덱스"); assert.equal(Buffer.from((await readLocalSessionTranscriptChunk(c, id, 0, 100, t)).data, "base64").toString(), "코덱스");
});
test("로그인 ★ 값은 도우미 밖으로 나오지 않는다. 없음 · 있음 · 모름을 가른다", linux, async () => {
  const seen: unknown[] = [], run = (async (w: string, js: string, i: unknown) => { const r = await node(w, js, i); seen.push(r); return r; }) as never; assert.deepEqual((await guestLogins(["claude", "codex", "grok"], run)).logins, { claude: false, codex: false });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true }); fs.writeFileSync(path.join(home, ".claude/.credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-비밀" } })); fs.writeFileSync(path.join(home, ".codex/auth.json"), "{깨짐");
  assert.deepEqual((await guestLogins(["claude", "codex"], run)).logins, { claude: true, codex: null }); assert.ok(!JSON.stringify(seen).includes("sk-비밀")); assert.deepEqual((await guestLogins(["claude"], (async () => { throw Error("도우미 없음"); }) as never)).logins, { claude: null });
});
test("컨테이너 밖에서 프로그램을 돌리는 연산은 못 한다고 알린다", () => {
  const can = guestOps(NODE_OPS); for (const o of ["runTask", "startWorker", "runAction", "provision", "setKeepAwake"]) assert.ok(!can.includes(o as never), o); for (const o of ["runJob", "stopJob", "list", "create", "fsLs", "chatTranscript", "resources", "pcAi", "stopStep", "forkStage"]) assert.ok(can.includes(o as never), o);
});
