// 대화 사슬(conv-chain.ts) — 「세션 = 대화 여럿」(#2233) 을 실제 파일 모양 위에서 실측한다.
//
//  재현하는 사고: 한 박스가 살면서 대화를 갈아탄다(/clear·resume·포크·압축 롤오버). 매핑은 last-write-wins 라
//  화면은 마지막 파일 하나만 읽었고, 그 앞의 질문이 통째로 사라졌다(실측 box-jang-ebdb3a82: 파일 5개·질문 43개 → 1개).
//  시나리오는 사양의 엣지 표(17행)를 그대로 옮긴 것이다 — 빠진 행이 곧 못 잡는 버그다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeIo } from "./claude.js";
import { codexIo } from "./codex.js";
import { antigravityIo } from "./antigravity.js";
import { localTranscriptFs, type TranscriptFs } from "./transcript-fs.js";
import { resolveConvChain, readThinChain, convUuidsInDir, knownConvFiles, trailHeadCut, headTitleHeader } from "./conv-chain.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "convchain-"));
const u = (n: number): string => `0000000${n}-0000-4000-8000-00000000000${n}`;
const MB = 1024 * 1024;

/** 사람 질문 n 개짜리 대화 파일. head 를 주면 그 줄이 첫 줄(압축 경계 등). mtime 이 사슬의 차례를 정한다. */
function conv(dir: string, uuid: string, says: string[], opts?: { head?: unknown; mtime?: number }): string {
  const lines: string[] = [];
  if (opts?.head) lines.push(JSON.stringify(opts.head));
  says.forEach((s, i) => {
    lines.push(JSON.stringify({ type: "user", uuid: `${uuid}-m${i}`, timestamp: `2026-08-2${1 + i}T00:00:00.000Z`, message: { role: "user", content: s } }));
    lines.push(JSON.stringify({ type: "assistant", uuid: `${uuid}-a${i}`, timestamp: `2026-08-2${1 + i}T00:00:01.000Z`, message: { role: "assistant", content: [{ type: "text", text: "네" }] } }));
  });
  const file = path.join(dir, `${uuid}.jsonl`);
  fs.writeFileSync(file, lines.length ? lines.join("\n") + "\n" : "");
  if (opts?.mtime) fs.utimesSync(file, opts.mtime, opts.mtime);
  return file;
}
const sizeOf = (f: string): number => fs.statSync(f).size;
/** 얇은 판 ndjson → 사람이 던진 질문만(오는 차례 그대로). */
const saysOf = (nd: string): string[] => nd.split("\n").filter(Boolean).map((l) => JSON.parse(l))
  .filter((o) => o.type === "user").map((o) => String(o.message.content[0].text));

// ── 판 하나: 오래된 → 최신 (A, B, C=압축으로 시작, cur) ───────────────────────
const dir = path.join(tmp, "main"); fs.mkdirSync(dir);
conv(dir, u(1), ["첫 질문", "둘째 질문"], { mtime: 1000 });
conv(dir, u(2), ["셋째 질문"], { mtime: 2000 });
const fC = conv(dir, u(3), ["넷째 질문"], { mtime: 3000, head: { type: "system", subtype: "compact_boundary", logicalParentUuid: `${u(2)}-m0`, timestamp: "2026-08-25T00:00:00.000Z" } });
const fCur = conv(dir, u(4), ["지금 질문"], { mtime: 4000 });
const base = { curFile: fCur, curUuid: u(4), curSize: sizeOf(fCur), budget: 8 * MB };
const ids = async (o: Partial<Parameters<typeof resolveConvChain>[2]> & { exclusive: boolean }, tfs: TranscriptFs = localTranscriptFs): Promise<string[]> =>
  (await resolveConvChain(claudeIo, tfs, { ...base, ...o })).map((c) => c.uuid);

await t("[1] 단독 폴더 — 폴더의 대화가 전부, 오래된 → 최신, 지금 대화가 마지막", async () => {
  assert.deepEqual(await ids({ exclusive: true }), [u(1), u(2), u(3), u(4)]);
});

await t("[2] 공유 폴더 — 폴더를 안 믿는다. 증거가 없으면 지금 대화뿐", async () => {
  assert.deepEqual(await ids({ exclusive: false }), [u(4)]);
});

await t("[3] 공유 폴더 — 압축 경계는 파일 안의 증거라 부모가 딸려 온다", async () => {
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, {
    curFile: fC, curUuid: u(3), curSize: sizeOf(fC), budget: 8 * MB, exclusive: false,
  });
  assert.deepEqual(chain.map((c) => c.uuid), [u(2), u(3)]);
});

await t("[4] 공유 폴더 — 기록된 사슬(known)은 확정이라 그대로 실린다", async () => {
  assert.deepEqual(await ids({ exclusive: false, known: [u(1)] }), [u(1), u(4)]);
});

await t("[5] 다른 박스가 가진 대화(taken)는 단독 폴더에서도 안 섞인다", async () => {
  assert.deepEqual(await ids({ exclusive: true, taken: new Set([u(2), u(3)]) }), [u(1), u(4)]);
  assert.deepEqual(await ids({ exclusive: false, known: [u(1)], taken: new Set([u(1)]) }), [u(4)], "known 이어도 남의 것이면 뺀다");
});

await t("[6] 예산은 **지금 대화까지 포함한 총량** — 딱 맞으면 담기고, 1바이트 모자라면 거기서 끊긴다", async () => {
  assert.deepEqual(await ids({ exclusive: true, budget: base.curSize + sizeOf(fC) }), [u(3), u(4)]);
  //  fB 는 fC 보다 작아서 남은 예산에는 들어가지만, fC 를 건너뛰고 담으면 사슬 가운데가 빈다 — 그래서 안 담는다.
  assert.deepEqual(await ids({ exclusive: true, budget: base.curSize + sizeOf(fC) - 1 }), [u(4)], "안 들어가면 그 앞은 통째로 잘린다");
  assert.deepEqual(await ids({ exclusive: true, budget: base.curSize }), [u(4)], "지금 대화가 예산을 다 쓰면 옛 대화는 없다");
});

await t("[7] 예산 0 — 지금 대화는 예산과 무관하게 남는다(화면이 비지 않는다)", async () => {
  assert.deepEqual(await ids({ exclusive: true, budget: 0 }), [u(4)]);
});

await t("[8] known 에 폴더에 없는 대화가 섞여도 조용히 건너뛴다", async () => {
  assert.deepEqual(await ids({ exclusive: false, known: [u(1), "99999999-0000-4000-8000-000000000099"] }), [u(1), u(4)]);
});

await t("[9] 폴더를 못 읽어도 화면이 비지 않는다 — 지금 대화는 늘 선다", async () => {
  const blind: TranscriptFs = { ...localTranscriptFs, listDir: async () => { throw new Error("nope"); } };
  assert.deepEqual(await ids({ exclusive: true, known: [u(1)] }, blind), [u(4)]);
});

await t("[10] 0바이트 옛 대화는 사슬에 안 담는다(읽을 것이 없다)", async () => {
  const d = path.join(tmp, "zero"); fs.mkdirSync(d);
  const empty = conv(d, u(1), [], { mtime: 1000 });
  assert.equal(sizeOf(empty), 0);
  const live = conv(d, u(2), ["옛 질문"], { mtime: 2000 });
  const cur = conv(d, u(3), ["지금"], { mtime: 3000 });
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { curFile: cur, curUuid: u(3), curSize: sizeOf(cur), budget: 8 * MB, exclusive: true });
  assert.deepEqual(chain.map((c) => c.uuid), [u(2), u(3)]);
  assert.ok(live);
});

await t("[11] 파일 수 상한 경계값 — maxFiles=2 면 옛 것 1 + 지금", async () => {
  assert.deepEqual(await ids({ exclusive: true, maxFiles: 2 }), [u(3), u(4)]);
  assert.deepEqual(await ids({ exclusive: true, maxFiles: 1 }), [u(4)]);
});

await t("[12] 폴더의 잡파일은 대화가 아니다(어댑터 규약이 가른다)", async () => {
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  fs.writeFileSync(path.join(dir, "README.md"), "x");
  assert.deepEqual((await convUuidsInDir(claudeIo, localTranscriptFs, fCur)).slice().sort(), [u(1), u(2), u(3), u(4)]);
  assert.deepEqual(await ids({ exclusive: true }), [u(1), u(2), u(3), u(4)]);
});

await t("[13] 압축 사슬 2단 — 조상을 끝까지 따라간다(공유 폴더에서도)", async () => {
  const d = path.join(tmp, "compact2"); fs.mkdirSync(d);
  const root = conv(d, u(1), ["뿌리 질문"], { mtime: 1000 });
  conv(d, u(2), ["가운데 질문"], { mtime: 2000, head: { type: "system", subtype: "compact_boundary", logicalParentUuid: `${u(1)}-m0` } });
  const cur = conv(d, u(3), ["지금"], { mtime: 3000, head: { type: "system", subtype: "compact_boundary", logicalParentUuid: `${u(2)}-m0` } });
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { curFile: cur, curUuid: u(3), curSize: sizeOf(cur), budget: 8 * MB, exclusive: false });
  assert.deepEqual(chain.map((c) => c.uuid), [u(1), u(2), u(3)]);
  assert.ok(root);
});

await t("[14] 압축 부모가 서로를 가리켜도(순환) 끝난다", async () => {
  const d = path.join(tmp, "cycle"); fs.mkdirSync(d);
  conv(d, u(1), ["하나"], { mtime: 1000, head: { type: "system", subtype: "compact_boundary", logicalParentUuid: `${u(2)}-m0` } });
  const cur = conv(d, u(2), ["둘"], { mtime: 2000, head: { type: "system", subtype: "compact_boundary", logicalParentUuid: `${u(1)}-m0` } });
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { curFile: cur, curUuid: u(2), curSize: sizeOf(cur), budget: 8 * MB, exclusive: false });
  assert.deepEqual(chain.map((c) => c.uuid), [u(1), u(2)]);
});

await t("[15] 사슬을 읽으면 **모든 대화의 질문**이 오래된 순으로 한 판에 담긴다", async () => {
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true });
  const { ndjson, from } = await readThinChain(claudeIo, localTranscriptFs, chain, 8 * MB, "t15");
  assert.deepEqual(saysOf(ndjson), ["첫 질문", "둘째 질문", "셋째 질문", "넷째 질문", "지금 질문"]);
  assert.equal(from, 0, "안 잘렸으면 0");
});

await t("[16] 파일 상한에 걸리면 꼬리부터 — from 이 그 사실을 알린다", async () => {
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true });
  //  상한을 지금 대화 크기에 맞추면 지금 대화는 온전하고, 그보다 큰 가장 오래된 대화만 꼬리부터 읽힌다.
  const { ndjson, from } = await readThinChain(claudeIo, localTranscriptFs, chain, base.curSize, "t16");
  assert.ok(from > 0, `가장 오래된 파일의 앞머리가 잘렸다(from=${from})`);
  assert.ok(saysOf(ndjson).includes("지금 질문"), "잘려도 지금 대화는 온전하다");
});

await t("[17] 끝난 대화는 두 번 읽어도 같은 답(캐시가 답을 바꾸지 않는다)", async () => {
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true });
  const a = await readThinChain(claudeIo, localTranscriptFs, chain, 8 * MB, "t17");
  const b = await readThinChain(claudeIo, localTranscriptFs, chain, 8 * MB, "t17");
  assert.deepEqual(saysOf(b.ndjson), saysOf(a.ndjson));
});

await t("[18] 지난 대화가 많아도 크기를 하나씩 묻지 않는다 — 폴더 목록이 준 크기를 쓴다(#6820 · 중계 배포에선 물음 하나가 프로세스 하나다)", async () => {
  const d = path.join(tmp, "many"); fs.mkdirSync(d);
  const id = (n: number): string => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
  for (let n = 1; n <= 40; n++) conv(d, id(n), [`질문 ${n}`], { mtime: 1000 + n });
  conv(d, id(41), [], { mtime: 2000 });                                    // 0바이트
  fs.symlinkSync(path.join(d, "없는-파일"), path.join(d, `${id(42)}.jsonl`)); // 끊어진 링크
  const cur = conv(d, id(43), ["지금"], { mtime: 3000 });
  const asked: string[] = [];
  const counting: TranscriptFs = { ...localTranscriptFs, stat: async (f) => { asked.push(path.basename(f)); return localTranscriptFs.stat(f); } };
  const report: { dropped: number; oldest?: string; omittedHead?: string } = { dropped: -1 };
  const chain = await resolveConvChain(claudeIo, counting, {
    curFile: cur, curUuid: id(43), curSize: sizeOf(cur), budget: 8 * MB, exclusive: true, known: [id(2), id(1)], taken: new Set([id(2)]), report,
  });
  assert.deepEqual(chain.map((c) => c.uuid), [...Array.from({ length: 11 }, (_, i) => id(30 + i)), id(43)], "최신 11개와 지금 대화 — 빈 파일 · 끊어진 링크는 안 담는다");
  for (const c of chain) assert.equal(c.size, sizeOf(c.file), "크기는 실물과 같다");
  assert.deepEqual([report.dropped, report.oldest, report.omittedHead], [28, id(1), id(2)], "버린 수 · 가장 오래된 대화 · 다른 박스가 가진 앞 대화도 같은 답");
  assert.deepEqual(asked, [], `파일마다 크기를 물었다(${asked.length}번)`);
});

// ── #6302 Codex — 대화 파일은 **날짜 칸**(`sessions/Y/M/D/rollout-<시각>-<대화 id>.jsonl`)에 쌓인다 ─────────────
//  그 칸은 작업 폴더가 아니라 **그날 그 홈의 모든 codex 대화**다(실측 2026-12-15 이 맥: 하루 칸 44벌 — 다른 프로젝트 세션 ·
//  승인 검토(guardian) · 보조 에이전트(forked_from_id) · codex exec 작업이 섞여 있다. 비격리 홈은 구성원 모두가 같은 칸을 쓴다).
//  종전 사슬은 파일 이름(`rollout-…-<id>`)을 그대로 대화 id 로 읽었다 — 그래서 기록된 지난 대화를 못 찾았고([C1]),
//  단독 작업 폴더면 그 칸의 **남의 대화를 전부** 이 세션 타임라인에 이어 붙였다([C2] — 배제 목록도 이름 꼴이 달라 못 걸렀다).
const home = path.join(tmp, "home");
const cxRoots = codexIo.roots([home], "yoon");
const cxDay = (d: string): string => path.join(cxRoots[0], "2026", "12", d);
const cx = (n: number): string => `01a2780${n}-0000-7000-8000-00000000000${n}`;
/** codex rollout 한 벌(0.172 실측 꼴 — session_meta 머리 + 사람 말은 response_item role=user). */
function rollout(dir: string, id: string, says: string[], opts: { mtime: number; at: string }): string {
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ timestamp: "2026-12-15T01:00:00.000Z", type: "session_meta", payload: { id, cwd: "/w/p", originator: "codex-tui", cli_version: "0.172.0", source: "cli" } })];
  says.forEach((s, i) => {
    lines.push(JSON.stringify({ timestamp: `2026-12-15T01:0${i}:00.000Z`, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: s }] } }));
    lines.push(JSON.stringify({ timestamp: `2026-12-15T01:0${i}:01.000Z`, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "네" }] } }));
  });
  const file = path.join(dir, `rollout-2026-12-${path.basename(dir)}T${opts.at}-${id}.jsonl`);
  fs.writeFileSync(file, lines.join("\n") + "\n");
  fs.utimesSync(file, opts.mtime, opts.mtime);
  return file;
}
const cxOld = rollout(cxDay("14"), cx(5), ["어제 질문"], { mtime: 500, at: "23-50-00" });           // 이 박스의 지난 대화 — **다른 날 칸**
const cxMine = rollout(cxDay("15"), cx(1), ["내 지난 질문"], { mtime: 1000, at: "09-00-00" });     // 이 박스의 지난 대화 — 같은 칸
rollout(cxDay("15"), cx(2), ["다른 박스의 질문"], { mtime: 2000, at: "09-10-00" });                // 다른 박스가 기록한 대화
rollout(cxDay("15"), cx(3), ["기록 없는 남의 질문"], { mtime: 3000, at: "09-20-00" });              // 어느 박스에도 기록 안 된 대화(승인 검토 · 남의 터미널)
const cxCur = rollout(cxDay("15"), cx(4), ["지금 질문"], { mtime: 4000, at: "09-30-00" });
const cxBase = { curFile: cxCur, curUuid: cx(4), curSize: sizeOf(cxCur), budget: 8 * MB };
const cxIds = async (o: Partial<Parameters<typeof resolveConvChain>[2]> & { exclusive: boolean }): Promise<string[]> =>
  (await resolveConvChain(codexIo, localTranscriptFs, { ...cxBase, ...o })).map((c) => c.uuid);

await t("[C1] codex — 기록된 지난 대화가 같은 날 칸에 있으면 이어 붙는다(종전: 이름 꼴이 달라 빠졌다)", async () => {
  assert.deepEqual(await cxIds({ exclusive: false, known: [cx(1)] }), [cx(1), cx(4)]);
});

await t("[C2] codex — 작업 폴더를 이 박스만 써도 날짜 칸의 **남의 대화는 안 섞인다**(종전: 칸의 rollout 전부가 섞였다)", async () => {
  //  라우트는 단독 폴더면 배제 목록을 폴더 이름들로 묻는다 — 종전엔 그 이름이 대화 id 꼴이 아니라 배제가 빈손이었다. 빈 배제를 그대로 준다.
  assert.deepEqual(await cxIds({ exclusive: true, known: [cx(1)], taken: new Set() }), [cx(1), cx(4)]);
  assert.deepEqual(await cxIds({ exclusive: true }), [cx(4)], "기록이 없으면 지금 대화뿐 — 칸의 형제를 이 박스의 것으로 추측하지 않는다");
});

await t("[C3] codex — 다른 날 칸의 지난 대화는 **기록된 경로**로 찾는다(오래된 → 최신)", async () => {
  const knownFiles = knownConvFiles(codexIo, [{ conv_uuid: cx(5), transcript_path: cxOld }, { conv_uuid: cx(1), transcript_path: cxMine }], cxRoots);
  assert.deepEqual(await cxIds({ exclusive: false, known: [cx(5), cx(1)], knownFiles }), [cx(5), cx(1), cx(4)]);
  assert.deepEqual(await cxIds({ exclusive: false, known: [cx(5), cx(1)], knownFiles, taken: new Set([cx(5)]) }), [cx(1), cx(4)], "남이 가진 대화는 경로가 있어도 뺀다");
});

await t("[C4] 기록된 경로는 믿을 것만 — 그 주인의 뿌리 밖 · 다른 대화의 이름 · 규약 밖 이름은 버린다", () => {
  const outside = path.join(tmp, "elsewhere", path.basename(cxOld));
  const files = knownConvFiles(codexIo, [
    { conv_uuid: cx(5), transcript_path: cxOld },                                   // 믿는다
    { conv_uuid: cx(6), transcript_path: outside.replace(cx(5), cx(6)) },           // 뿌리 밖
    { conv_uuid: cx(7), transcript_path: cxMine },                                  // 이름은 cx(1) 의 것 — 짝이 안 맞는다
    { conv_uuid: cx(8), transcript_path: path.join(cxDay("15"), `${cx(8)}.jsonl`) }, // codex 대화 파일 이름이 아니다
    { conv_uuid: cx(9), transcript_path: null },
    { conv_uuid: cx(1), transcript_path: `${cxDay("15")}/../15/${path.basename(cxMine)}` }, // 정규화 안 된 경로
  ], cxRoots);
  assert.deepEqual([...files.entries()], [[cx(5), cxOld]]);
});

await t("[C5] codex — 폴더의 대화 id 는 rollout 이름의 대화 id 칸이다(배제 목록을 묻는 열쇠)", async () => {
  assert.deepEqual((await convUuidsInDir(codexIo, localTranscriptFs, cxCur)).slice().sort(), [cx(1), cx(2), cx(3), cx(4)]);
});

await t("[C6] codex — 사슬을 읽으면 이 박스의 질문만, 오래된 순으로", async () => {
  const knownFiles = knownConvFiles(codexIo, [{ conv_uuid: cx(5), transcript_path: cxOld }], cxRoots);
  const chain = await resolveConvChain(codexIo, localTranscriptFs, { ...cxBase, exclusive: true, known: [cx(5), cx(1)], knownFiles, taken: new Set() });
  const { ndjson } = await readThinChain(codexIo, localTranscriptFs, chain, 8 * MB, "c6");
  assert.deepEqual(saysOf(ndjson), ["어제 질문", "내 지난 질문", "지금 질문"]);
});

await t("[C7] 대화마다 폴더가 따로인 하네스(antigravity)는 폴더 형제를 사슬로 안 쓴다 — 같은 대화의 두 파일이 겹쳐 읽히지 않는다", async () => {
  //  antigravity 는 한 대화 폴더에 transcript.jsonl · transcript_full.jsonl 둘을 둘 수 있다(같은 대화의 두 판). 종전 사슬은 단독 폴더면
  //   둘 다 «이 박스의 대화» 로 이어 붙였다.
  const d = path.join(tmp, "agy", "conv-1", ".system_generated", "logs"); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "transcript.jsonl"), "{}\n"); fs.utimesSync(path.join(d, "transcript.jsonl"), 1000, 1000);
  const cur = path.join(d, "transcript_full.jsonl"); fs.writeFileSync(cur, "{}\n");
  const chain = await resolveConvChain(antigravityIo, localTranscriptFs, { curFile: cur, curUuid: "conv-1", curSize: sizeOf(cur), budget: 8 * MB, exclusive: true });
  assert.deepEqual(chain.map((c) => c.file), [cur]);
});

// ── #6308 «앞이 잘렸나»(trailHeadCut) — 스크래치 사양 F 표. 판정은 «이 박스가 기록한 가장 오래된 대화를 앞까지 담았나» 다 ──
//  실측(2026-12-15 #6254): 77.7MB 옛 대화가 사슬에서 빠졌는데 from 은 0 이라 화면이 «처음부터 다 있다» 고 믿고 «처음 시킨 것» 에 «안녕» 을 보였다.
const W = (...xs: string[]): Set<string> => new Set(xs);
await t("[F1] 옛 대화 기록 없음 · 지금 대화 안 잘림 → 안 잘림(종전)", () => {
  assert.equal(trailHeadCut({ oldest: null, whole: W(), curFrom: 0 }), false);
});
await t("[F2] 옛 대화 기록 없음 · 지금 대화 앞 잘림 → 잘림(종전)", () => {
  assert.equal(trailHeadCut({ oldest: null, whole: W(), curFrom: 4096 }), true);
});
await t("[F3] ★가장 오래된 기록 대화가 빠졌다(다른 박스도 가진 대화) — from 이 0 이어도 잘림", () => {
  assert.equal(trailHeadCut({ oldest: u(1), whole: W(u(2)), curFrom: 0 }), true);
});
await t("[F4] 가장 오래된 대화를 앞까지 담았다 · 지금 대화 창은 잘렸다(가운데) → 안 잘림", () => {
  assert.equal(trailHeadCut({ oldest: u(1), whole: W(u(1)), curFrom: 4096 }), false);
});
await t("[F5] 가장 오래된 대화를 담았지만 그 앞이 잘렸다(whole 에 없다) → 잘림", () => {
  assert.equal(trailHeadCut({ oldest: u(1), whole: W(u(2), u(3)), curFrom: 0 }), true);
});
await t("[F7] 예산 · 개수 상한으로 더 오래된 대화를 버렸다 → 잘림(가장 오래된 것을 담았다고 해도)", () => {
  assert.equal(trailHeadCut({ oldest: u(1), whole: W(u(1)), curFrom: 0, dropped: 1 }), true);
  assert.equal(trailHeadCut({ oldest: null, whole: W(), curFrom: 0, dropped: 2 }), true);
  assert.equal(trailHeadCut({ oldest: null, whole: W(), curFrom: 0, dropped: 0 }), false);
});
await t("[F9] (빈 값) 가장 오래된 대화 id 가 '' · undefined → 종전 판정(curFrom>0)", () => {
  assert.equal(trailHeadCut({ oldest: "", whole: W(), curFrom: 0 }), false);
  assert.equal(trailHeadCut({ oldest: undefined, whole: W(), curFrom: 1 }), true);
});

await t("[F11] 중앙 사슬 — 예산에 걸려 버린 옛 대화 수(dropped)와 보여 줄 수 있었던 가장 오래된 대화(oldest)", async () => {
  const none: { dropped: number; oldest?: string } = { dropped: -1 };
  await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true, report: none });
  assert.deepEqual([none.dropped, none.oldest], [0, u(1)], "다 담으면 0 · 가장 오래된 것은 u1");
  //  예산 = 지금 대화 + 가장 최근 옛 대화(u3) 하나 → u1 · u2 를 버린다
  const tight: { dropped: number; oldest?: string } = { dropped: -1 };
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true, budget: base.curSize + sizeOf(fC), report: tight });
  assert.deepEqual(chain.map((c) => c.uuid), [u(3), u(4)]);
  assert.deepEqual([tight.dropped, tight.oldest], [2, u(1)], "u1 · u2 를 버렸다 · «처음» 은 버린 u1");
  assert.equal(trailHeadCut({ oldest: null, whole: new Set(), curFrom: 0, dropped: tight.dropped }), true, "그 판은 앞이 잘린 것이다(from 은 0)");
});

await t("[F11b] 중앙 사슬 — 남의 것 · 폴더에 없는 대화는 «보여 줄 수 있었던 대화» 가 아니다(빈 기록으로 늘 잘리지 않게)", async () => {
  //  u1 은 다른 박스 것 · 기록엔 폴더에 없는 대화(u9)도 있다 → 후보는 u2 · u3 · 지금 대화 — 다 담기면 안 잘림 · oldest = u2
  const r: { dropped: number; oldest?: string } = { dropped: -1 };
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true, known: [u(9)], taken: new Set([u(1)]), report: r });
  assert.deepEqual(chain.map((c) => c.uuid), [u(2), u(3), u(4)]);
  assert.deepEqual([r.dropped, r.oldest], [0, u(2)]);
  //  옛 대화 후보가 하나도 없다(공유 폴더 · 증거 없음) → oldest 는 지금 대화
  const solo: { dropped: number; oldest?: string } = { dropped: -1 };
  await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: false, report: solo });
  assert.deepEqual([solo.dropped, solo.oldest], [0, u(4)]);
});


await t("[F19a] 가장 오래된 기록이 다른 박스에도 있어 본문에서 빠지면 앞이 잘렸다", async () => {
  const report: { dropped: number; omittedHead?: string } = { dropped: 0 };
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, {
    ...base, exclusive: false, known: [u(1), u(2), u(4)], taken: new Set([u(1)]), report,
  });
  assert.deepEqual(chain.map((c) => c.uuid), [u(2), u(4)]);
  assert.equal(report.omittedHead, u(1));
});

await t("[F19b] 파일은 없지만 저장소에 내용이 있는 옛 대화는 빠진 앞부분이다", async () => {
  const report: { dropped: number; omittedHead?: string } = { dropped: 0 };
  const opts = {
    ...base, exclusive: false, known: [u(8), u(9), u(2), u(4)], report,
    hasArchivedLog: async (uuid: string) => uuid === u(9),
  };
  await resolveConvChain(claudeIo, localTranscriptFs, opts);
  assert.equal(report.omittedHead, u(9), "기록도 없는 u8은 건너뛴다");
  await resolveConvChain(claudeIo, localTranscriptFs, { ...opts, known: [u(2), u(9), u(4)] });
  assert.equal(report.omittedHead, undefined, "가운데 대화만 빠졌으면 앞 기록은 온전하다");
});

await t("[F19c] 첫 파일 읽기에 실패하면 빠진 앞부분으로 알리고 다음에 재시도한다", async () => {
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...base, exclusive: true });
  const broken: TranscriptFs = {
    ...localTranscriptFs,
    async read(file, total, fn) {
      if (file === chain[0].file) throw new Error("fixture: file disappeared");
      return localTranscriptFs.read(file, total, fn);
    },
  };
  const cap = 8 * MB + 17;
  const first = await readThinChain(claudeIo, broken, chain, cap, "f19c");
  assert.equal(first.headReadFailed, true);
  assert.ok(saysOf(first.ndjson).includes("지금 질문"));
  const retry = await readThinChain(claudeIo, localTranscriptFs, chain, cap, "f19c");
  assert.equal(retry.headReadFailed, false);
  assert.equal(saysOf(retry.ndjson)[0], "첫 질문");
});

await t("[F13s] «처음» 제목 헤더 꼴 — 200 글자 · 서로게이트 쌍을 가르지 않는다 · 빈 제목은 싣지 않는다", () => {
  const emoji = "😀";   // 서로게이트 쌍 하나(UTF-16 두 칸)
  const long = "가".repeat(199) + emoji + "끝";
  const enc = headTitleHeader(long);
  assert.ok(enc !== null, "던지지 않고 실린다");
  assert.equal(decodeURIComponent(enc!), "가".repeat(199) + emoji, "200 글자에서 자르되 쌍을 가르지 않는다");
  assert.equal(headTitleHeader("  "), null);
  assert.equal(headTitleHeader(null), null);
  assert.equal(decodeURIComponent(headTitleHeader("처음 지시")!), "처음 지시");
});

await t("[#6520] AI 를 바꾼 세션 — 다른 AI 의 앞 대화도 그 AI 의 형식으로 읽어 잇는다", async () => {
  const sw = path.join(tmp, "switched"), home = path.join(sw, "sessions", "2026", "12", "24"); fs.mkdirSync(home, { recursive: true });
  const old = "01a0a3f3-8e21-7b41-a203-8b58dfbca1c5", file = path.join(home, `rollout-2026-12-24T01-00-00-${old}.jsonl`);
  const say = (role: string, type: string, text: string): string => JSON.stringify({ timestamp: "2026-12-24T01:00:00.000Z", type: "response_item", payload: { type: "message", role, content: [{ type, text }] } });
  fs.writeFileSync(file, [say("user", "input_text", "코덱스에게 물은 것"), say("assistant", "output_text", "네")].join("\n") + "\n");
  fs.utimesSync(file, 500, 500);
  const cur = conv(sw, u(7), ["클로드에게 물은 것"], { mtime: 4000 });
  const convs = [{ conv_uuid: old, transcript_path: file }], root = [path.join(sw, "sessions")];
  assert.equal(knownConvFiles(claudeIo, convs, root).size, 0, "클로드 규약으로는 못 믿는다");
  const foreignFiles = new Map([...knownConvFiles(codexIo, convs, root)].map(([c, f]) => [c, { file: f, io: codexIo }] as const));
  const o = { curFile: cur, curUuid: u(7), curSize: sizeOf(cur), budget: 8 * MB, exclusive: false, known: [old] };
  const without = await resolveConvChain(claudeIo, localTranscriptFs, o);
  assert.deepEqual(without.map((c) => c.uuid), [u(7)], "알려 주지 않으면 종전대로 빠진다");
  const chain = await resolveConvChain(claudeIo, localTranscriptFs, { ...o, foreignFiles });
  assert.deepEqual(saysOf((await readThinChain(claudeIo, localTranscriptFs, chain, 8 * MB, "sw")).ndjson), ["코덱스에게 물은 것", "클로드에게 물은 것"]);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`harness-io/conv-chain: ${pass} passed`);
