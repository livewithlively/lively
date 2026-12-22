// 격리 실행에 필요한 파일을 받아 확인한다 (#6707).
//  무엇을 받을지와 해시는 서명된 앱 안의 명세가 정한다. 끊기면 이어받고, 해시가 맞은 파일만 제 이름을 얻는다.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const TRIES = 6;
const sizeOf = (f) => stat(f).then((s) => s.size, () => 0);
const wait = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener("abort", () => { clearTimeout(t); no(signal.reason); }, { once: true }); });

/** 윈도우에서는 백신이 방금 만든 파일을 잠깐 잡고 있어 이름 바꾸기가 거절될 수 있다. 그때만 조금씩 기다렸다 다시 한다. */
async function renameSoon(from, to, signal) {
  for (let i = 0; ; i++) {
    try { return await rename(from, to); }
    catch (e) { if (!["EPERM", "EACCES", "EBUSY"].includes(e.code) || i >= 40) throw e; await wait(Math.min(1000, 50 * (i + 1)), signal); }
  }
}

async function fetchFile({ url, to, size, sha256, signal, request, onBytes }) {
  const part = `${to}.part`;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const hash = createHash("sha256");
      let have = await sizeOf(part);
      if (have > size) { await rm(part, { force: true }); have = 0; }
      if (have) for await (const b of createReadStream(part)) hash.update(b);
      onBytes(have);
      if (have < size) {
        const res = await request(url, { signal, headers: { "accept-encoding": "identity", ...(have ? { range: `bytes=${have}-` } : {}) } });
        if (have && res.status === 200) { await res.body?.cancel(); await rm(part, { force: true }); continue; }   // 이어받기를 모르는 서버
        if (res.status !== (have ? 206 : 200) || !res.body) { await res.body?.cancel(); throw Object.assign(Error(`download ${res.status}`), { final: res.status === 404 || res.status === 403 }); }
        let got = have;
        await pipeline(Readable.fromWeb(res.body), new Transform({ transform(b, _e, next) {
          got += b.length;
          if (got > size) return next(Object.assign(Error("oversized"), { wrong: true }));   // 다른 파일이다. 끝없이 오는 답으로 디스크를 채우지 않는다
          hash.update(b); onBytes(got); next(null, b);
        } }), createWriteStream(part, { flags: have ? "a" : "w", mode: 0o600 }), { signal });
        if (got < size) throw Error("short");
      }
      const h = await open(part, "r+"); try { await h.sync(); } finally { await h.close(); }   // 정전 뒤에 이름만 남고 속이 빈 파일이 되지 않게
      if (hash.digest("hex") !== sha256) { await rm(part, { force: true }); throw Object.assign(Error("checksum"), { final: attempt > 0 }); }
      await renameSoon(part, to, signal);
      return;
    } catch (e) {
      if (e.wrong) { await rm(part, { force: true }); e.final = attempt > 0; }
      if (signal?.aborted || e.final || attempt + 1 >= TRIES) throw e;
      await wait(Math.min(30_000, 1000 * 2 ** attempt), signal);
    }
  }
}

/** 받아 둔 판이면 그 폴더를, 아니면 null. 명세까지 함께 두므로 앱을 올린 뒤에도 예전 판을 켤 수 있다. */
export async function haveRelease(dir, version) {
  try { return JSON.parse(await readFile(join(dir, version, "release.json"), "utf8")); } catch { return null; }
}
/** 명세의 파일을 모두 갖춘다. 다 갖춘 다음에 release.json 을 쓴다. 이 파일이 있으면 완성본이다. */
export async function ensureRelease({ dir, release, signal, progress = () => {}, request = fetch, unpack = unpackArchive, firstRun = callOnce }) {
  const at = join(dir, release.version);
  if (await haveRelease(dir, release.version)) return at;
  await mkdir(at, { recursive: true, mode: 0o700 });
  let done = 0;
  for (const f of release.files) {
    const to = join(at, f.name), final = f.unpack ? join(at, f.unpack) : to;
    if (!(f.unpack ? await stat(final).then(() => true, () => false) : (await sizeOf(to)) === f.size)) {
      if ((await sizeOf(to)) !== f.size) await fetchFile({ url: new URL(f.asset ?? f.name, release.base).href, to, size: f.size, sha256: f.sha256, signal, request, onBytes: (n) => progress((done + n) / release.bytes) });
      if (f.unpack) {
        const tmp = `${final}.new`;
        await rm(tmp, { recursive: true, force: true }); await mkdir(tmp, { recursive: true, mode: 0o700 });
        await unpack(to, tmp, signal);
        await renameSoon(tmp, final, signal); await rm(to, { force: true });
      }
    }
    done += f.size; progress(done / release.bytes);
  }
  await writeFile(join(at, "release.json"), JSON.stringify(release), { mode: 0o600 });
  await firstRun(at, signal).catch(() => {});
  return at;
}
/** 방금 푼 프로그램을 한 번 불러 둔다. 윈도우의 백신은 처음 여는 파일을 검사한다. 미리 해 두지 않으면 세션을 열려고 깨울 때 그 시간을 기다린다(느린 컴퓨터에서 30초를 넘긴다). */
async function callOnce(at, signal) {
  if (process.platform !== "win32") return;
  const cwd = join(at, "qemu"); await promisify(execFile)(join(cwd, "qemu-system-x86_64.exe"), ["--version"], { cwd, signal, windowsHide: true, timeout: 5 * 60_000 });
}
/** 해시를 확인한 우리 묶음만 푼다. 운영체제에 들어 있는 tar 를 쓴다. 윈도우의 tar 는 한글 경로를 열지 못할 수 있어 그 폴더로 가서 이름만 넘긴다. */
async function unpackArchive(file, to, signal) {
  const tar = process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
  await promisify(execFile)(tar, ["-xzf", basename(file), "-C", basename(to)], { cwd: dirname(file), signal, windowsHide: true, timeout: 10 * 60_000 });
}
const hashOf = async (f) => { const h = createHash("sha256"); for await (const b of createReadStream(f)) h.update(b); return h.digest("hex"); };
/** 켜지지 않은 판을 의심한다. 해시가 틀린 파일과 푼 폴더를 지우고 «완성본» 표시를 뗀다. 다음 준비가 모자란 것만 다시 받는다. */
export async function doubtRelease(dir, release) {
  const at = join(dir, release.version);
  await rm(join(at, "release.json"), { force: true });
  for (const f of release.files) {
    if (f.unpack) await rm(join(at, f.unpack), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });   // 윈도우는 방금 끝난 프로그램의 파일을 잠시 못 지운다
    else if (await hashOf(join(at, f.name)).catch(() => "") !== f.sha256) await rm(join(at, f.name), { force: true });
  }
}
/** 쓰지 않는 판을 지운다. */
export async function pruneReleases(dir, keep) {
  for (const name of await readdir(dir).catch(() => [])) if (!keep.includes(name)) await rm(join(dir, name), { recursive: true, force: true }).catch(() => {});
}
/** 비어 있는 데이터 디스크. 맥은 희소 파일, 윈도우는 빈 qcow2(판 3)다. 이미 있으면 건드리지 않는다. */
export async function ensureDisk(file, platform, gib = 64) {
  if (await sizeOf(file)) return false;
  const size = BigInt(gib) * 2n ** 30n;
  if (platform !== "win32") {
    const h = await open(file, "wx", 0o600); await h.truncate(Number(size)); await h.close();
    return true;
  }
  const cluster = 65536, perL2 = cluster / 8;
  const l1 = Number((size + BigInt(cluster * perL2) - 1n) / BigInt(cluster * perL2)), l1Clusters = Math.max(1, Math.ceil(l1 * 8 / cluster));
  const clusters = 3 + l1Clusters, b = Buffer.alloc(clusters * cluster);
  b.write("QFI\xfb", 0, "latin1"); b.writeUInt32BE(3, 4); b.writeUInt32BE(16, 20); b.writeBigUInt64BE(size, 24); b.writeUInt32BE(l1, 36);
  b.writeBigUInt64BE(BigInt(3 * cluster), 40); b.writeBigUInt64BE(BigInt(cluster), 48); b.writeUInt32BE(1, 56); b.writeUInt32BE(4, 96); b.writeUInt32BE(104, 100);
  b.writeBigUInt64BE(BigInt(2 * cluster), cluster);
  for (let i = 0; i < clusters; i++) b.writeUInt16BE(1, 2 * cluster + i * 2);
  await writeFile(file, b, { flag: "wx", mode: 0o600 });
  return true;
}
