// 폴더 내려받기(#6005) — zip 을 **흘려서** 쓴다. 다 만든 뒤 보내지 않고, 파일을 읽는 대로 응답에 싣는다.
//
// 왜 transfer/zip.ts(writeZip)를 쓰지 않나: 그건 항목을 전부 메모리에 쥔 뒤 한 덩어리를 만든다(옮기기 묶음 상한 100MB 라 맞다).
//  자료 폴더는 영상 몇 개만 들어도 수 GB 다 — 게이트웨이 메모리에 올리면 안 된다. 그래서 여기서는
//  ① 항목마다 로컬 머리 → 내용(deflate 흘림) → 데이터 서술자(CRC · 크기)를 차례로 쓰고(일반 목적 비트 3 — 크기·CRC 를 미리 몰라도 된다)
//  ② 중앙 목록은 끝에 쓴다(항목당 수십 바이트만 쥔다).
//  ③ 4GB · 65,535개를 넘으면 ZIP64 로 적는다(PKWARE APPNOTE 4.3.9 · 4.3.14~16 · 4.5.3).
//
// 압축: 모든 항목이 deflate(방식 8)다. 이미 눌린 종류(그림 · 영상 · 소리 · 압축 파일 · 오피스 문서)는 수준 0(눌림 없이 블록만 —
//  CPU 를 쓰지 않는다), 나머지는 수준 6. 방식을 store(0)로 섞지 않는 까닭: «store + 데이터 서술자» 는 일부 풀개(자바 ZipInputStream 등)가
//  항목 끝을 못 찾는다 — deflate 는 스스로 끝을 안다.
//
// 이름: UTF-8 플래그(비트 11) · NFC 로 맞춘다 — 맥에서 올린 파일 이름은 NFD 일 수 있는데, NFD 한글은 윈도에서 자모가 풀려 보인다
//  («앱 한글 자모분리» 와 같은 축). NFC 로 맞춰 같은 이름이 둘이 되면 뒤엣것에 « (2)» 를 붙인다(조용히 덮이지 않게).
// 시각: DOS 시각은 받는 사람의 시간대로(tzOffsetMin — 브라우저 getTimezoneOffset) — 윈도 탐색기는 이것만 본다.
//  유닉스 시각 덧붙임(0x5455 «UT»)도 단다 — 맥 · Info-ZIP 은 이쪽을 본다.
//
// 읽기 실패: 첫 바이트가 나오기 전에 실패하면(걷은 뒤 지워짐 등) 그 항목만 빼고 이어 간다 — 머리를 내용이 나온 뒤에야 쓰기 때문에
//  흔적이 남지 않는다. 바이트가 나간 뒤 실패하면 **전체를 끊는다**(던진다) — 반쯤 든 파일을 정상 zip 으로 끝내면 조용한 손상이다.
// 받는 쪽이 끊으면(close) 더 쓰지 않고 ZipAbortedError 로 끝난다(쓰기 대기가 영원히 매달리지 않게).
import { createDeflateRaw, crc32 } from "node:zlib";
import { PassThrough, type Writable } from "node:stream";

export interface ZipStreamFile {
  /** zip 안 경로 — `/` 구분 상대경로(앞 `/` 없음). */
  name: string;
  /** 수정 시각(ms). */
  mtime: number;
  /** 걷을 때 잰 크기 — ZIP64 머리를 미리 달지 정하는 데만 쓴다(실제 크기는 읽으면서 잰다). */
  size: number;
  /** 내용을 dest 로 흘리고 끝나면 dest 를 닫는다. dest 가 먼저 닫히면(받는 쪽 끊김 · 실패) 읽기를 멈추고 끝난다
   *  — 매달리지 않는다(store.readTo 계약). */
  pipeTo(dest: Writable): Promise<void>;
}
/** 빈 폴더 — 이름은 `/` 로 끝난다. */
export interface ZipStreamDir { name: string; mtime: number; dir: true }
export type ZipStreamEntry = ZipStreamFile | ZipStreamDir;

export interface ZipStreamOptions {
  /** 받는 사람 시간대 — Date.getTimezoneOffset() 값(분, 서울 = -540). 없으면 UTC. */
  tzOffsetMin?: number;
  /** ZIP64 경계 — 시험이 낮춰 경로를 연다. 운영은 기본값(형식의 경계). */
  limits?: Partial<Zip64Limits>;
  /** 빠진 항목(읽기 실패 · 이름이 너무 긺)이 있으면 이 이름의 글 파일로 zip 맨 끝에 목록을 싣는다 — 받은 사람이 «다 들었다» 고
   *  믿지 않게(응답 머리는 이미 나갔으니 알릴 자리가 zip 안밖에 없다). 없으면 싣지 않는다(목록은 결과 skipped 에만). */
  skippedNote?: string;
}
export interface Zip64Limits {
  /** 이 크기 이상으로 걷힌 항목은 로컬 머리에 ZIP64 덧붙임을 단다. 압축 수준 0 은 64KB 마다 5바이트를 더하므로 4GB 보다 여유 있게. */
  entrySize: number;
  /** 32비트 칸의 경계(크기 · 오프셋 — 이 값 이상이면 0xFFFFFFFF 를 적고 ZIP64 덧붙임에 싣는다). */
  u32: number;
  /** 16비트 칸의 경계(항목 수). */
  u16: number;
}
const DEFAULT_LIMITS: Zip64Limits = { entrySize: 0xf000_0000, u32: 0xffff_ffff, u16: 0xffff };

export interface ZipStreamResult { files: number; dirs: number; bytes: number; skipped: string[] }

export class ZipAbortedError extends Error { constructor() { super("받는 쪽이 끊었습니다"); this.name = "ZipAbortedError"; } }
export class ZipEntryTooLargeError extends Error {}

const SIG_LOCAL = 0x04034b50, SIG_DESC = 0x08074b50, SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50, SIG_END64 = 0x06064b50, SIG_LOC64 = 0x07064b50;
const FLAG_DESC = 0x0008, FLAG_UTF8 = 0x0800;
const METHOD_DEFLATE = 8;
const EXTRA_ZIP64 = 0x0001, EXTRA_UT = 0x5455;

/** 이미 눌린 종류 — 다시 눌러 봐야 줄지 않고 CPU 만 쓴다. */
const STORED_EXT = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif",
  "mp4", "m4v", "mov", "webm", "mkv", "avi", "mp3", "m4a", "aac", "ogg", "oga", "ogv", "opus", "flac",
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst",
  "docx", "xlsx", "pptx", "hwpx", "odt", "ods", "odp", "key", "pages", "numbers", "epub", "jar", "apk", "woff", "woff2",
]);
/** 이 이름에 쓸 deflate 수준(순수). */
export function zipLevelFor(name: string): 0 | 6 {
  const i = name.lastIndexOf(".");
  return i > 0 && STORED_EXT.has(name.slice(i + 1).toLowerCase()) ? 0 : 6;
}

/** ms 시각 → DOS 날짜·시각(받는 사람 시간대). 칸이 담는 1980-01-01 ~ 2107-12-31 23:59:58 밖은 그 끝으로 붙인다
 *  (해 칸은 7비트 — 2108 년 이후 시각이 한 파일이라도 있으면 16비트 칸이 넘쳐 폴더 전체가 실패하던 자리, 리뷰 B1). */
export function dosDateTime(mtimeMs: number, tzOffsetMin = 0): { time: number; date: number } {
  const d = new Date((Number.isFinite(mtimeMs) ? mtimeMs : 0) - tzOffsetMin * 60_000);
  if (!(d.getUTCFullYear() >= 1980)) return { time: 0, date: (1 << 5) | 1 };
  if (d.getUTCFullYear() > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** zip 안 이름을 정한다(순수) — NFC · 역슬래시는 `_`(윈도 풀개가 경로 구분으로 읽는다) · 겹치면 « (n)». used 에 더한다. */
export function zipEntryName(raw: string, used: Set<string>): string {
  const isDir = raw.endsWith("/");
  const base = (isDir ? raw.slice(0, -1) : raw).normalize("NFC").replace(/\\/g, "_");
  const key = (s: string): string => (isDir ? s + "/" : s).toLowerCase();
  let name = base;
  for (let n = 2; used.has(key(name)); n++) {
    const slash = base.lastIndexOf("/");
    const dot = base.lastIndexOf(".");
    const cut = !isDir && dot > slash + 1 ? dot : base.length;
    name = `${base.slice(0, cut)} (${n})${base.slice(cut)}`;
  }
  used.add(key(name));
  return isDir ? name + "/" : name;
}

const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

function utExtra(mtimeMs: number): Buffer {
  const b = Buffer.alloc(9);
  b.writeUInt16LE(EXTRA_UT, 0);
  b.writeUInt16LE(5, 2);
  b.writeUInt8(1, 4);   // 수정 시각만
  b.writeInt32LE(Math.max(-0x8000_0000, Math.min(0x7fff_ffff, Math.floor(mtimeMs / 1000))), 5);
  return b;
}

interface CentralRec { name: Buffer; dir: boolean; crc: number; csize: number; usize: number; offset: number; time: number; date: number; mtime: number; zip64Local: boolean }

/**
 * entries 를 차례로 zip 으로 out 에 흘린다. out 은 끝내지 않는다(부르는 쪽이 end — 응답 머리·로그를 그쪽이 쥔다).
 *  out 이 받는 쪽에서 끊기면 ZipAbortedError. 항목을 읽다(첫 바이트 뒤) 실패하면 그 오류를 그대로 던진다.
 */
export async function writeZipStream(out: Writable, entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>, opts: ZipStreamOptions = {}): Promise<ZipStreamResult> {
  const L: Zip64Limits = { ...DEFAULT_LIMITS, ...(opts.limits || {}) };
  const tz = Number.isFinite(opts.tzOffsetMin) ? Math.max(-14 * 60, Math.min(14 * 60, opts.tzOffsetMin as number)) : 0;
  let written = 0;
  let closed = false;
  const onClose = (): void => { closed = true; };
  out.once("close", onClose);
  out.once("error", onClose);

  /** buf 를 쓰고 **그 buf 가 놓인 오프셋**을 돌려준다. 받는 쪽이 끊겼으면 ZipAbortedError. */
  const put: Put = async (buf) => {
    if (closed || out.destroyed || out.writableEnded) throw new ZipAbortedError();
    const at = written;
    written += buf.length;
    if (!out.write(buf)) await waitDrain(out, () => new ZipAbortedError());
    return at;
  };

  const centrals: CentralRec[] = [];
  const skipped: string[] = [];
  let files = 0, dirs = 0;
  try {
    for await (const e of entries as AsyncIterable<ZipStreamEntry>) {
      const name = Buffer.from(e.name, "utf8");
      //  이름 칸은 16비트 — 넘는 이름 하나가 폴더 전체를 망가뜨리지 않게 그 항목만 뺀다(리뷰 N8).
      if (name.length > 0xffff) { skipped.push(e.name.slice(0, 200) + "… (이름이 너무 깁니다)"); continue; }
      const { time, date } = dosDateTime(e.mtime, tz);
      const ut = utExtra(e.mtime);
      if ("dir" in e) {
        const offset = await put(Buffer.concat([localHeader(name, time, date, false, ut, true), name, ut]));
        centrals.push({ name, dir: true, crc: 0, csize: 0, usize: 0, offset, time, date, mtime: e.mtime, zip64Local: false });
        dirs++;
        continue;
      }
      const zip64Local = e.size >= L.entrySize;
      const extra = zip64Local ? Buffer.concat([zip64LocalExtra(), ut]) : ut;
      const head = Buffer.concat([localHeader(name, time, date, zip64Local, extra, false), name, extra]);
      const rec = await writeEntry(e, head, zip64Local, put, L);
      if (!rec) { skipped.push(e.name); continue; }
      centrals.push({ name, dir: false, ...rec, time, date, mtime: e.mtime, zip64Local });
      files++;
    }

    if (skipped.length && opts.skippedNote) {
      const note = Buffer.from("이 zip 에서 빠진 파일 — 읽는 중에 사라졌거나 읽을 수 없었습니다. 다시 받거나 따로 받아 주세요.\r\n\r\n"
        + skipped.map((n) => "- " + n).join("\r\n") + "\r\n", "utf8");
      const nn = Buffer.from(zipEntryName(opts.skippedNote, new Set(centrals.map((c) => c.name.toString("utf8").toLowerCase()))), "utf8");
      const now = Date.now();
      const { time, date } = dosDateTime(now, tz);
      const ut = utExtra(now);
      const head = Buffer.concat([localHeader(nn, time, date, false, ut, false), nn, ut]);
      const rec = await writeEntry({ name: nn.toString("utf8"), mtime: now, size: note.length, pipeTo: async (d) => { d.end(note); } }, head, false, put, L);
      if (rec) centrals.push({ name: nn, dir: false, ...rec, time, date, mtime: now, zip64Local: false });
    }

    // ── 중앙 목록 · 끝 레코드 ──
    const cdStart = written;
    for (const c of centrals) await put(centralHeader(c, L));
    const cdSize = written - cdStart;
    const count = centrals.length;
    const bigCount = count >= L.u16, bigSize = cdSize >= L.u32, bigStart = cdStart >= L.u32;
    if (bigCount || bigSize || bigStart) {
      const end64At = written;
      const r = Buffer.alloc(56);
      r.writeUInt32LE(SIG_END64, 0);
      r.writeBigUInt64LE(44n, 4);              // 이 레코드의 남은 길이(56 - 12)
      r.writeUInt16LE((3 << 8) | 45, 12);      // 만든 곳 UNIX · 판 4.5
      r.writeUInt16LE(45, 14);
      r.writeBigUInt64LE(BigInt(count), 24);
      r.writeBigUInt64LE(BigInt(count), 32);
      r.writeBigUInt64LE(BigInt(cdSize), 40);
      r.writeBigUInt64LE(BigInt(cdStart), 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(SIG_LOC64, 0);
      loc.writeBigUInt64LE(BigInt(end64At), 8);
      loc.writeUInt32LE(1, 16);                // 디스크 수
      await put(Buffer.concat([r, loc]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIG_END, 0);
    end.writeUInt16LE(bigCount ? 0xffff : count, 8);
    end.writeUInt16LE(bigCount ? 0xffff : count, 10);
    end.writeUInt32LE(bigSize ? 0xffff_ffff : cdSize, 12);
    end.writeUInt32LE(bigStart ? 0xffff_ffff : cdStart, 16);
    await put(end);
    return { files, dirs, bytes: written, skipped };
  } finally {
    out.off("close", onClose);
    out.off("error", onClose);
  }
}

type Put = (buf: Buffer) => Promise<number>;

/** drain 을 기다린다 — close · error 면 fail() 로 거절(받는 쪽이 끊기면 drain 은 영영 오지 않는다). */
function waitDrain(s: Writable, fail: () => Error): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const ok = (): void => { off(); resolve(); };
    const bad = (): void => { off(); reject(fail()); };
    const off = (): void => { s.off("drain", ok); s.off("close", bad); s.off("error", bad); };
    s.on("drain", ok); s.on("close", bad); s.on("error", bad);
    if (s.destroyed) bad();
  });
}

function zip64LocalExtra(): Buffer {
  const b = Buffer.alloc(20);
  b.writeUInt16LE(EXTRA_ZIP64, 0);
  b.writeUInt16LE(16, 2);   // 원래 크기 · 압축 크기 — 실제 값은 데이터 서술자가 싣는다(여기는 0)
  return b;
}

/** 로컬 머리. 파일은 비트 3(크기·CRC 는 뒤 서술자에) · deflate, 폴더는 내용 없음(방식 0 · 크기 0). */
function localHeader(name: Buffer, time: number, date: number, zip64: boolean, extra: Buffer, dir: boolean): Buffer {
  const h = Buffer.alloc(30);
  h.writeUInt32LE(SIG_LOCAL, 0);
  h.writeUInt16LE(zip64 ? 45 : 20, 4);
  h.writeUInt16LE(FLAG_UTF8 | (dir ? 0 : FLAG_DESC), 6);
  h.writeUInt16LE(dir ? 0 : METHOD_DEFLATE, 8);
  h.writeUInt16LE(time, 10);
  h.writeUInt16LE(date, 12);
  h.writeUInt32LE(0, 14);
  h.writeUInt32LE(zip64 ? 0xffff_ffff : 0, 18);
  h.writeUInt32LE(zip64 ? 0xffff_ffff : 0, 22);
  h.writeUInt16LE(name.length, 26);
  h.writeUInt16LE(extra.length, 28);
  return h;
}

/**
 * 한 파일 — 첫 바이트(빈 파일이면 정상 끝)가 오면 그때 머리를 쓰고, deflate 를 흘리고, 데이터 서술자로 닫는다.
 *  첫 바이트 전에 읽기가 실패하면 null — 이 항목은 빠지고 아무것도 쓰지 않았다.
 *  실패하면(받는 쪽 끊김 · deflate) 원본 스트림을 부순다 — 읽는 쪽(readTo)은 그걸 보고 파일 · `cat` 을 놓는다(20GB 영상을
 *   받다 끊어도 게이트웨이가 끝까지 읽지 않는다, 리뷰 N1).
 */
async function writeEntry(e: ZipStreamFile, head: Buffer, zip64Local: boolean, put: Put, L: Zip64Limits)
  : Promise<{ crc: number; csize: number; usize: number; offset: number } | null> {
  const src = new PassThrough({ highWaterMark: 1 << 20 });
  let readErr: Error | null = null;
  const reading = e.pipeTo(src).then(() => undefined, (err: unknown) => {
    readErr = err instanceof Error ? err : new Error(String(err || "읽기 실패"));
    src.destroy(readErr);
  });
  let def: Deflater | null = null;
  let pump: Promise<void> = Promise.resolve();
  let pumpErr: unknown = null;
  let offset = -1;
  let crc = 0, usize = 0, csize = 0;
  const begin = async (): Promise<Deflater> => {
    offset = await put(head);
    const d = createDeflateRaw({ level: zipLevelFor(e.name) });
    def = d;
    pump = (async () => { for await (const c of d) { csize += (c as Buffer).length; await put(c as Buffer); } })()
      .catch((err) => { pumpErr = err; d.destroy(); });
    return d;
  };
  try {
    for await (const chunk of src) {
      if (pumpErr) throw pumpErr;
      const d = def ?? (await begin());
      crc = crc32(chunk as Buffer, crc);
      usize += (chunk as Buffer).length;
      if (!d.write(chunk as Buffer)) await waitDrain(d, () => (pumpErr as Error) ?? new ZipAbortedError());
      if (pumpErr) throw pumpErr;
    }
  } catch (err) {
    //  for-await 를 나오면 src 가 부서지고, 읽는 쪽은 dest(src)가 닫힌 것을 보고 읽기를 멈춘다(pipeTo 계약) — 기다리지 않는다.
    if (readErr && !def) return null;   // 첫 바이트 전에 읽기가 실패했다 → 이 항목만 뺀다
    (def as Deflater | null)?.destroy();
    throw pumpErr ?? readErr ?? err;
  }
  await reading;
  if (readErr) {
    if (!def) return null;
    (def as Deflater).destroy();
    throw readErr;
  }
  const d = def ?? (await begin());
  d.end();
  await pump;
  if (pumpErr) throw pumpErr;
  if (!zip64Local && (usize >= L.u32 || csize >= L.u32)) {
    throw new ZipEntryTooLargeError(`${e.name} 이(가) 읽는 사이 4GB 를 넘게 커졌습니다 — 다시 받아 주세요`);
  }
  const desc = Buffer.alloc(zip64Local ? 24 : 16);
  desc.writeUInt32LE(SIG_DESC, 0);
  desc.writeUInt32LE(crc >>> 0, 4);
  if (zip64Local) { desc.writeBigUInt64LE(BigInt(csize), 8); desc.writeBigUInt64LE(BigInt(usize), 16); }
  else { desc.writeUInt32LE(csize, 8); desc.writeUInt32LE(usize, 12); }
  await put(desc);
  return { crc: crc >>> 0, csize, usize, offset };
}
type Deflater = ReturnType<typeof createDeflateRaw>;

/** 중앙 목록 한 줄 — 32비트 칸을 넘는 값(원래 크기 · 압축 크기 · 오프셋 순)만 ZIP64 덧붙임에 싣는다(APPNOTE 4.5.3). */
function centralHeader(c: CentralRec, L: Zip64Limits): Buffer {
  const big = (n: number): boolean => n >= L.u32;
  const fields: Buffer[] = [];
  if (!c.dir && big(c.usize)) fields.push(u64(c.usize));
  if (!c.dir && big(c.csize)) fields.push(u64(c.csize));
  if (big(c.offset)) fields.push(u64(c.offset));
  const z64 = fields.length ? Buffer.concat([Buffer.from([0x01, 0x00, fields.length * 8, 0x00]), ...fields]) : Buffer.alloc(0);
  const extra = Buffer.concat([z64, utExtra(c.mtime)]);
  const v = fields.length > 0 || c.zip64Local ? 45 : 20;
  const h = Buffer.alloc(46);
  h.writeUInt32LE(SIG_CENTRAL, 0);
  h.writeUInt16LE((3 << 8) | v, 4);         // 만든 곳 UNIX — 권한 비트를 외부 속성에 싣는다
  h.writeUInt16LE(v, 6);
  h.writeUInt16LE(FLAG_UTF8 | (c.dir ? 0 : FLAG_DESC), 8);
  h.writeUInt16LE(c.dir ? 0 : METHOD_DEFLATE, 10);
  h.writeUInt16LE(c.time, 12);
  h.writeUInt16LE(c.date, 14);
  h.writeUInt32LE(c.crc, 16);
  h.writeUInt32LE(!c.dir && big(c.csize) ? 0xffff_ffff : c.csize, 20);
  h.writeUInt32LE(!c.dir && big(c.usize) ? 0xffff_ffff : c.usize, 24);
  h.writeUInt16LE(c.name.length, 28);
  h.writeUInt16LE(extra.length, 30);
  //  설명 · 시작 디스크 · 내부 속성 = 0
  h.writeUInt32LE(c.dir ? (((0o040755 << 16) >>> 0) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, 38);   // 폴더는 DOS 폴더 비트(0x10)도
  h.writeUInt32LE(big(c.offset) ? 0xffff_ffff : c.offset, 42);
  return Buffer.concat([h, c.name, extra]);
}
