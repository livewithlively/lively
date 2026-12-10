// 폴더 내려받기(#6005) — zip 흘려 쓰기(writeZipStream)를 **남의 풀개로** 잰다(파이썬 zipfile · Info-ZIP unzip — 있으면).
//  실행: npm run build && node --test dist/files/zip-stream.test.js
//
//  ── 엣지 표(사양 Z) ──────────────────────────────────────────────────────────
//   Z1  한글 NFD 이름 · md                    → 풀개가 읽음 · 이름 NFC · 내용 · CRC · UTF-8 플래그
//   Z2  빈 파일                               → 항목 있음 · 크기 0
//   Z3  빈 폴더 항목                           → `이름/` · 폴더
//   Z4  .mp4(무작위) / .md(반복)               → 수준 0(압축 크기 ≥ 원래) / 눌림(< 절반)
//   Z5  첫 바이트 전 읽기 실패                  → 그 항목만 skipped · 나머지 정상
//   Z6  바이트가 나간 뒤 읽기 실패               → 그 오류로 거절(정상 zip 으로 끝내지 않는다)
//   Z7  받는 쪽이 중간에 닫음                   → ZipAbortedError · 매달리지 않는다 · 원본 읽기도 멈춘다
//   Z8  ZIP64 로컬(경계를 낮춤)                 → 로컬 덧붙임 0x0001 · 24바이트 서술자 · 풀개 OK
//   Z9  오프셋이 32비트 경계 이상(경계를 낮춤)    → 중앙 zip64 오프셋 · 끝 레코드 64 · 풀개 OK
//   Z10 개수가 정확히 16비트 경계               → 0xFFFF + 끝 레코드 64 의 실제 개수
//   Z11 겹치는 이름(NFC/NFD · 대소문자 · 폴더)    → « (2)»
//   Z12 시간대 -540                            → DOS 시각 = 서울 시각 · UT = 유닉스 초
//   Z13 작다고 걷혔는데 실제로 32비트 경계 이상   → ZipEntryTooLargeError
//   Z14 느린 받는 쪽(역압) 3MB                  → 끝까지 · 내용 같음
//   Z15 1980 이전 · NaN 시각                    → 1980-01-01
//   Z16 2108 이후 시각                          → 2107-12-31 23:59:58 (전체 실패 아님)
//   Z17 이름 > 65535바이트                      → 그 항목만 빠진다
//   Z18 skippedNote                            → 빠진 게 있으면 목록 파일 · 없으면 없음
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { writeZipStream, zipEntryName, zipLevelFor, dosDateTime, ZipAbortedError, ZipEntryTooLargeError, type ZipStreamEntry, type ZipStreamOptions } from "./zip-stream.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zip-stream-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const HAS_PY = spawnSync("python3", ["-c", "import zipfile"]).status === 0;
const HAS_UNZIP = spawnSync("unzip", ["-v"]).status === 0;

/** 내용을 조각으로 흘리는 항목. */
const file = (name: string, data: Buffer | string, mtime = Date.UTC(2026, 11, 9, 0, 0, 0), chunk = 64 * 1024): ZipStreamEntry => {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  return {
    name, mtime, size: buf.length,
    //  pipeTo 계약(store.readTo 와 같다): dest 가 먼저 닫히면 멈추고 끝난다.
    pipeTo: async (dest) => {
      for (let i = 0; i < buf.length; i += chunk) {
        if (dest.destroyed) return;
        if (!dest.write(buf.subarray(i, i + chunk))) await new Promise((r) => { dest.once("drain", r); dest.once("close", r); });
      }
      if (!dest.destroyed) dest.end();
    },
  };
};

/** zip 을 메모리로 받는다. */
async function zipOf(entries: ZipStreamEntry[], opts?: ZipStreamOptions): Promise<{ buf: Buffer; r: Awaited<ReturnType<typeof writeZipStream>> }> {
  const chunks: Buffer[] = [];
  const out = new Writable({ write(c, _e, cb) { chunks.push(c as Buffer); cb(); } });
  const r = await writeZipStream(out, entries, opts);
  out.end();
  return { buf: Buffer.concat(chunks), r };
}

interface PyEntry { name: string; size: number; csize: number; crc: number; dt: number[]; dir: boolean; flags: number; method: number; extra: string; sha: string | null; version: number }
/** 파이썬 zipfile 로 읽은 결과(목록 · 내용 지문 · testzip). */
function py(buf: Buffer): { entries: PyEntry[]; bad: string | null; count: number } {
  const p = path.join(TMP, crypto.randomBytes(6).toString("hex") + ".zip");
  fs.writeFileSync(p, buf);
  const code = [
    "import zipfile,json,sys,hashlib",
    "z=zipfile.ZipFile(sys.argv[1])",
    "out=[]",
    "for i in z.infolist():",
    "  d=None if i.is_dir() else hashlib.sha256(z.read(i)).hexdigest()",
    "  out.append(dict(name=i.filename,size=i.file_size,csize=i.compress_size,crc=i.CRC,dt=list(i.date_time),dir=i.is_dir(),flags=i.flag_bits,method=i.compress_type,extra=i.extra.hex(),sha=d,version=i.extract_version))",
    "print(json.dumps(dict(entries=out,bad=z.testzip(),count=len(z.infolist()))))",
  ].join("\n");
  const r = spawnSync("python3", ["-I", "-c", code, p], { encoding: "utf8" });
  assert.equal(r.status, 0, "파이썬 zipfile 이 못 읽었다: " + r.stderr);
  return JSON.parse(r.stdout);
}
function unzipOk(buf: Buffer): void {
  if (!HAS_UNZIP) return;
  const p = path.join(TMP, crypto.randomBytes(6).toString("hex") + ".zip");
  fs.writeFileSync(p, buf);
  const r = spawnSync("unzip", ["-tq", p], { encoding: "utf8" });
  assert.equal(r.status, 0, "unzip -t 가 실패했다: " + r.stdout + r.stderr);
}
const sha = (b: Buffer | string): string => crypto.createHash("sha256").update(b).digest("hex");
const skip = !HAS_PY ? "python3 가 없어 남의 풀개로 잴 수 없다" : false;

test("Z1 한글 NFD 이름 · md — 풀개가 읽고 이름은 NFC · 내용 · CRC · UTF-8 플래그", { skip }, async () => {
  const nfd = "보고서/회의록.md".normalize("NFD");
  const body = "# 회의록\n" + "내용 ".repeat(200);
  const used = new Set<string>();
  const { buf } = await zipOf([file(zipEntryName(nfd, used), body)]);
  const z = py(buf);
  assert.equal(z.bad, null);
  assert.equal(z.entries.length, 1);
  assert.equal(z.entries[0].name, "보고서/회의록.md".normalize("NFC"));
  assert.notEqual(z.entries[0].name, nfd, "NFD 그대로면 윈도에서 자모가 풀린다");
  assert.equal(z.entries[0].sha, sha(body));
  assert.ok(z.entries[0].flags & 0x800, "UTF-8 플래그(비트 11)");
  assert.ok(z.entries[0].flags & 0x8, "데이터 서술자(비트 3)");
  assert.equal(z.entries[0].method, 8);
  unzipOk(buf);
});

test("Z2 빈 파일 · Z3 빈 폴더 항목", { skip }, async () => {
  const { buf, r } = await zipOf([file("a/빈.txt", ""), { name: "b/", mtime: Date.UTC(2026, 0, 1), dir: true }]);
  const z = py(buf);
  assert.equal(z.bad, null);
  const byName = Object.fromEntries(z.entries.map((e) => [e.name, e]));
  assert.equal(byName["a/빈.txt"].size, 0);
  assert.equal(byName["a/빈.txt"].sha, sha(""));
  assert.equal(byName["b/"].dir, true);
  assert.deepEqual([r.files, r.dirs], [1, 1]);
  unzipOk(buf);
});

test("Z4 이미 눌린 종류는 수준 0 · 글은 눌린다", { skip }, async () => {
  assert.equal(zipLevelFor("영상.MP4"), 0);
  assert.equal(zipLevelFor("문서.md"), 6);
  assert.equal(zipLevelFor(".mp4"), 6, "점으로 시작하는 이름은 확장자가 아니다");
  const rnd = crypto.randomBytes(300_000);
  const text = "같은 줄이 계속 나온다\n".repeat(20_000);
  const { buf } = await zipOf([file("v.mp4", rnd), file("t.md", text)]);
  const z = py(buf);
  const v = z.entries.find((e) => e.name === "v.mp4")!, t = z.entries.find((e) => e.name === "t.md")!;
  assert.ok(v.csize >= v.size, `수준 0 이면 압축 크기 ≥ 원래(${v.csize} vs ${v.size})`);
  assert.ok(v.csize < v.size * 1.01, "블록 머리만 더해진다");
  assert.ok(t.csize < t.size / 2, `글은 눌린다(${t.csize} vs ${t.size})`);
  assert.equal(v.sha, sha(rnd));
  assert.equal(t.sha, sha(text));
});

test("Z5 첫 바이트 전에 읽기가 실패하면 그 항목만 빠진다", { skip }, async () => {
  const gone: ZipStreamEntry = { name: "x/지워짐.txt", mtime: 0, size: 10, pipeTo: async () => { throw new Error("ENOENT"); } };
  const { buf, r } = await zipOf([file("x/앞.txt", "앞"), gone, file("x/뒤.txt", "뒤")]);
  assert.deepEqual(r.skipped, ["x/지워짐.txt"]);
  const z = py(buf);
  assert.equal(z.bad, null);
  assert.deepEqual(z.entries.map((e) => e.name), ["x/앞.txt", "x/뒤.txt"]);
  assert.equal(z.entries[1].sha, sha("뒤"));
  unzipOk(buf);
});

test("Z6 바이트가 나간 뒤 읽기가 실패하면 전체를 끊는다", async () => {
  const half: ZipStreamEntry = {
    name: "반.bin", mtime: 0, size: 100,
    pipeTo: async (dest) => { dest.write(Buffer.alloc(50, 1)); await new Promise((r) => setTimeout(r, 5)); throw new Error("디스크 오류"); },
  };
  const out = new Writable({ write(_c, _e, cb) { cb(); } });
  await assert.rejects(writeZipStream(out, [file("a.txt", "a"), half, file("b.txt", "b")]), (e: Error) => {
    assert.ok(!(e instanceof ZipAbortedError));
    assert.match(e.message, /디스크 오류/);
    return true;
  });
});

test("Z7 받는 쪽이 중간에 닫으면 ZipAbortedError 로 끝난다(매달리지 않는다)", async () => {
  let wrote = 0;
  const out = new Writable({
    highWaterMark: 1024,
    write(c, _e, cb) { wrote += (c as Buffer).length; if (wrote > 200_000) { cb(); this.destroy(); return; } setTimeout(cb, 1); },
  });
  let tail = 0, stopped = false;
  const big: ZipStreamEntry = {
    name: "큰.bin", mtime: 0, size: 5_000_000,
    pipeTo: async (dest) => {
      const b = crypto.randomBytes(5_000_000);
      for (let i = 0; i < b.length; i += 65536) {
        if (dest.destroyed) { stopped = true; return; }
        if (!dest.write(b.subarray(i, i + 65536))) await new Promise((r) => { dest.once("drain", r); dest.once("close", r); });
        tail = i;
      }
      dest.end();
    },
  };
  const t0 = Date.now();
  await assert.rejects(Promise.race([
    writeZipStream(out, [big, file("다음.txt", "다음")]),
    new Promise((_, rej) => setTimeout(() => rej(new Error("매달렸다(3초)")), 3000)),
  ]), ZipAbortedError);
  assert.ok(Date.now() - t0 < 3000);
  //  끊기면 원본을 부순다 — 읽는 쪽은 그걸 보고 멈춘다(20GB 를 끝까지 읽지 않는다, 리뷰 N1). 잠깐 뒤에도 끝까지 가지 않았다.
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(stopped, "읽는 쪽이 dest 닫힘을 보고 멈췄다");
  assert.ok(tail < 5_000_000 - 65536, `원본을 끝까지 읽지 않았다(${tail})`);
});

/** 로컬 머리들을 차례로 훑어 «이름 → 덧붙임 id 들» (형식 검사용). */
function localExtras(buf: Buffer): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let i = 0; i + 30 <= buf.length; i++) {
    if (buf.readUInt32LE(i) !== 0x04034b50) continue;
    const n = buf.readUInt16LE(i + 26), x = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + n).toString("utf8");
    const ids: number[] = [];
    for (let j = i + 30 + n; j < i + 30 + n + x; ) { ids.push(buf.readUInt16LE(j)); j += 4 + buf.readUInt16LE(j + 2); }
    out.set(name, ids);
  }
  return out;
}

test("Z8 ZIP64 로컬 머리(경계를 낮춤) — 덧붙임 · 24바이트 서술자 · 풀개 OK", { skip }, async () => {
  const a = crypto.randomBytes(5000), b = Buffer.from("작은 것");
  const { buf } = await zipOf([file("큰.bin", a), file("작은.txt", b)], { limits: { entrySize: 4096 } });
  const ex = localExtras(buf);
  assert.ok(ex.get("큰.bin")!.includes(0x0001), "큰 항목 로컬 머리에 ZIP64 덧붙임");
  assert.ok(!ex.get("작은.txt")!.includes(0x0001), "작은 항목은 아니다");
  //  서술자: 큰 항목 뒤 = 서명 + crc + 8 + 8
  const at = buf.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
  assert.ok(at > 0);
  assert.equal(buf.readBigUInt64LE(at + 16), BigInt(a.length), "24바이트 서술자의 원래 크기(8바이트)");
  const z = py(buf);
  assert.equal(z.bad, null);
  assert.equal(z.entries.find((e) => e.name === "큰.bin")!.sha, sha(a));
  assert.equal(z.entries.find((e) => e.name === "작은.txt")!.sha, sha(b));
  unzipOk(buf);
});

test("Z9 오프셋이 32비트 경계 이상(경계를 낮춤) — 중앙 zip64 오프셋 · 끝 레코드 64", { skip }, async () => {
  //  항목 하나는 경계(200)보다 작고(그래야 32비트 크기 칸 그대로) 넷의 오프셋은 경계를 넘는다.
  const files = Array.from({ length: 4 }, (_, i) => file(`f${i}.txt`, "가".repeat(10 + i)));
  const { buf } = await zipOf(files, { limits: { u32: 200 } });
  assert.ok(buf.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), "ZIP64 끝 레코드");
  assert.ok(buf.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])), "ZIP64 끝 위치");
  const z = py(buf);
  assert.equal(z.bad, null);
  assert.deepEqual(z.entries.map((e) => e.name), ["f0.txt", "f1.txt", "f2.txt", "f3.txt"]);
  for (let i = 0; i < 4; i++) assert.equal(z.entries[i].sha, sha("가".repeat(10 + i)));
  //  넷째 항목의 오프셋은 경계 이상 — 중앙 목록 그 줄에 ZIP64 덧붙임(0x0001)이 있어야 한다.
  assert.ok(Buffer.from(z.entries[3].extra, "hex").readUInt16LE(0) === 0x0001, "경계를 넘은 오프셋은 ZIP64 덧붙임에");
  unzipOk(buf);
});

test("Z10 개수가 정확히 16비트 경계 — 0xFFFF + 끝 레코드 64 의 실제 개수 · 경계 하나 아래는 32비트 그대로", { skip }, async () => {
  const at = await zipOf([file("a", "1"), file("b", "2"), file("c", "3")], { limits: { u16: 3 } });
  const end = at.buf.subarray(at.buf.length - 22);
  assert.equal(end.readUInt16LE(10), 0xffff, "경계와 같으면 0xFFFF");
  assert.equal(py(at.buf).count, 3);
  unzipOk(at.buf);
  const below = await zipOf([file("a", "1"), file("b", "2")], { limits: { u16: 3 } });
  assert.equal(below.buf.subarray(below.buf.length - 22).readUInt16LE(10), 2, "경계 아래는 그대로");
  assert.ok(!below.buf.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), "ZIP64 끝 레코드 없음");
});

test("Z11 겹치는 이름 — NFC/NFD · 대소문자 · 폴더는 « (2)»", () => {
  const used = new Set<string>();
  assert.equal(zipEntryName("자료/가.txt", used), "자료/가.txt");
  assert.equal(zipEntryName("자료/가.txt".normalize("NFD"), used), "자료/가 (2).txt");
  assert.equal(zipEntryName("자료/가.TXT", used), "자료/가 (3).TXT");
  assert.equal(zipEntryName("자료/", used), "자료/");
  assert.equal(zipEntryName("자료/", used), "자료 (2)/");
  assert.equal(zipEntryName("a\\b.txt", used), "a_b.txt", "역슬래시는 윈도 풀개에서 경로가 된다");
  assert.equal(zipEntryName("폴더/.숨김", used), "폴더/.숨김", "점으로 시작하는 이름은 확장자로 자르지 않는다");
  assert.equal(zipEntryName("폴더/.숨김", used), "폴더/.숨김 (2)");
});

test("Z12 시간대 -540 — DOS 시각은 서울 시각 · UT 는 유닉스 초", { skip }, async () => {
  const mtime = Date.UTC(2026, 11, 9, 0, 0, 0);
  const { buf } = await zipOf([file("t.txt", "t", mtime)], { tzOffsetMin: -540 });
  const z = py(buf);
  assert.deepEqual(z.entries[0].dt, [2026, 12, 9, 9, 0, 0]);
  //  중앙 덧붙임 — 0x5455 · 길이 5 · 플래그 1 · int32 초
  const ex = Buffer.from(z.entries[0].extra, "hex");
  const i = ex.indexOf(Buffer.from([0x55, 0x54, 0x05, 0x00]));
  assert.ok(i >= 0, "UT 덧붙임");
  assert.equal(ex.readInt32LE(i + 5), mtime / 1000);
});

test("Z13 작다고 걷혔는데 실제로 32비트 경계 이상 — ZipEntryTooLargeError", async () => {
  const liar: ZipStreamEntry = { ...file("거짓.bin", crypto.randomBytes(3000)), size: 10 };
  const out = new Writable({ write(_c, _e, cb) { cb(); } });
  await assert.rejects(writeZipStream(out, [liar], { limits: { u32: 1000, entrySize: 1 << 30 } }), ZipEntryTooLargeError);
});

test("Z14 느린 받는 쪽(역압) — 3MB 가 끝까지 · 내용 같음", { skip }, async () => {
  const data = crypto.randomBytes(3_000_000);
  const chunks: Buffer[] = [];
  const out = new Writable({ highWaterMark: 1024, write(c, _e, cb) { chunks.push(c as Buffer); setImmediate(cb); } });
  const r = await writeZipStream(out, [file("느림.mp4", data), file("둘.md", "둘")]);
  await new Promise<void>((res) => out.end(res));   // 받는 쪽이 다 받을 때까지(느린 쪽은 아직 쥐고 있다)
  const buf = Buffer.concat(chunks);
  assert.equal(r.bytes, buf.length, "센 바이트 = 실제로 쓴 바이트");
  const z = py(buf);
  assert.equal(z.entries[0].sha, sha(data));
  assert.equal(z.entries[1].sha, sha("둘"));
});

test("Z15 1980 이전 · NaN 시각은 1980-01-01", () => {
  assert.deepEqual(dosDateTime(Date.UTC(1970, 0, 1)), { time: 0, date: (1 << 5) | 1 });
  assert.deepEqual(dosDateTime(Number.NaN), { time: 0, date: (1 << 5) | 1 });
  const d = dosDateTime(Date.UTC(1980, 0, 1, 0, 0, 2));
  assert.deepEqual(d, { time: 1, date: (1 << 5) | 1 }, "경계 — 1980-01-01 00:00:02");
});

test("Z16 2108년 이후 시각 — 칸 끝(2107-12-31 23:59:58)으로 붙인다 · 폴더 전체가 실패하지 않는다", { skip }, async () => {
  assert.deepEqual(dosDateTime(Date.UTC(2108, 0, 1)), { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 });
  const d = dosDateTime(Date.UTC(2107, 11, 31, 23, 59, 58));
  assert.deepEqual(d, { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 }, "경계 — 2107-12-31 23:59:58 그대로");
  const { buf, r } = await zipOf([file("미래.txt", "미래", Date.UTC(2200, 5, 1)), file("지금.txt", "지금")]);
  assert.equal(r.files, 2);
  const z = py(buf);
  assert.deepEqual(z.entries[0].dt, [2107, 12, 31, 23, 59, 58]);
  assert.equal(z.bad, null);
});

test("Z17 이름이 16비트 칸(65535바이트)을 넘는 항목 — 그것만 빠진다", { skip }, async () => {
  const long = "가".repeat(22_000) + ".txt";   // 66004바이트
  const { buf, r } = await zipOf([file(long, "x"), file("멀쩡.txt", "멀쩡")]);
  assert.equal(r.files, 1);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0], /이름이 너무 깁니다/);
  assert.deepEqual(py(buf).entries.map((e) => e.name), ["멀쩡.txt"]);
});

test("Z18 빠진 파일 알림(skippedNote) — 빠진 것이 있으면 맨 끝에 목록 · 없으면 안 싣는다", { skip }, async () => {
  const gone: ZipStreamEntry = { name: "폴더/사라짐.md", mtime: 0, size: 3, pipeTo: async () => { throw new Error("ENOENT"); } };
  const { buf, r } = await zipOf([file("폴더/있음.md", "있음"), gone], { skippedNote: "_빠진 파일.txt" });
  assert.deepEqual(r.skipped, ["폴더/사라짐.md"]);
  const z = py(buf);
  assert.deepEqual(z.entries.map((e) => e.name), ["폴더/있음.md", "_빠진 파일.txt"]);
  unzipOk(buf);
  const p = path.join(TMP, "note.zip");
  fs.writeFileSync(p, buf);
  const t = spawnSync("python3", ["-I", "-c", "import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read('_빠진 파일.txt').decode('utf8'))", p], { encoding: "utf8" });
  assert.match(t.stdout, /- 폴더\/사라짐\.md/);
  //  빠진 것이 없으면 싣지 않는다.
  const ok = await zipOf([file("a.txt", "a")], { skippedNote: "_빠진 파일.txt" });
  assert.deepEqual(py(ok.buf).entries.map((e) => e.name), ["a.txt"]);
});

test("W 받는 쪽 끊김 · 스트림 PassThrough 도 같은 계약(배선)", async () => {
  //  응답 대신 PassThrough 를 받아도 된다 — 라우트가 res 를 넘기는 것과 같은 Writable 계약.
  const pt = new PassThrough();
  const got: Buffer[] = [];
  pt.on("data", (c) => got.push(c));
  const r = await writeZipStream(pt, [file("x.txt", "x")]);
  pt.end();
  assert.equal(Buffer.concat(got).length, r.bytes);
  assert.equal(Buffer.concat(got).readUInt32LE(0), 0x04034b50);
});
