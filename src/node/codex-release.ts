// 중앙 운영 반영을 마친 버전만 내려받는다. 사용자 전역 설치·셸·CODEX_HOME에는 쓰지 않는다.
// 노드마다 하나인 에이전트가 다음 실행에 쓸 절대경로를 선택한다. 이미 실행 중인 판의 폴더는 유지한다.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const VERSION = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/;
const DIGEST = /^sha512-[a-zA-Z0-9+/]{86}==$/;
const REGISTRY = "https://registry.npmjs.org/@openai/codex/-/codex-";
const MAX_BYTES = 256 * 1024 * 1024;

export function releaseFeed(gateway: string): string | null {
  // 대상 호스트는 코드에 고정한다. 자체 호스팅·임의 게이트웨이에는 적용하지 않는다.
  if (/^https:\/\/[a-z0-9-]+\.app\.lvly\.io\/?$/i.test(gateway)) return "https://app.lvly.io/cli/node-codex.json";
  if (/^https:\/\/[a-z0-9-]+\.qa\.lvly\.io\/?$/i.test(gateway)) return "https://qa.lvly.io/cli/node-codex.json";
  return null;
}

export function codexPlatform(os: string, arch: string) {
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null;
  const target = os === "darwin" ? "apple-darwin" : os === "linux" ? "unknown-linux-musl" : os === "win32" ? "pc-windows-msvc" : null;
  if (!cpu || !target) return null;
  return { key: os + "-" + arch, triple: cpu + "-" + target, name: os === "win32" ? "codex.exe" : "codex" };
}
type Platform = NonNullable<ReturnType<typeof codexPlatform>>;
type Release = { version: string; integrity: string };
export type Selection = Release & { bin: string };

export function parseRelease(raw: unknown, platform: Platform): Release {
  const data = raw as { schema?: unknown; version?: unknown; integrity?: Record<string, unknown> };
  const integrity = data?.integrity?.[platform.key];
  if (data?.schema !== 1 || typeof data.version !== "string" || !VERSION.test(data.version)
    || typeof integrity !== "string" || !DIGEST.test(integrity)) throw new Error("invalid Codex release");
  return { version: data.version, integrity };
}

function older(a: string, b: string): boolean {
  const right = b.split(".").map(Number);
  for (const [i, n] of a.split(".").map(Number).entries()) if (n !== right[i]) return n < right[i]!;
  return false;
}

// 공식 독립 설치의 수동 고정은 current가 가리키는 판과 자동 갱신 표식으로 구별한다.
// 표식이 없거나 설치 중간 상태라 알 수 없으면 건드리지 않는다. npm 등은 별도 경로에 그대로 남는다.
export async function userPinned(home: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (env.LIVELY_CODEX_AUTO_UPDATE === "0" || (env.CODEX_RELEASE && env.CODEX_RELEASE !== "latest")) return true;
  const dir = path.join(env.CODEX_HOME || path.join(home, ".codex"), "packages", "standalone");
  try { await fs.lstat(dir); }
  catch (err) { return (err as NodeJS.ErrnoException).code !== "ENOENT"; }
  try {
    const selected = path.basename(await fs.realpath(path.join(dir, "current")));
    return selected !== (await fs.readFile(path.join(dir, "auto-update-version"), "utf8")).trim();
  } catch { return true; }
}

function binary(root: string, p: Platform) {
  return path.join(root, "package", "vendor", p.triple, "bin", p.name);
}

async function probe(bin: string, version: string) {
  const options = { timeout: 60_000, windowsHide: true };  // 첫 실행에 운영체제의 서명 검사 시간이 든다.
  const { stdout } = await exec(bin, ["--version"], options);
  if (stdout.trim() !== "codex-cli " + version) throw new Error("Codex version mismatch");
  // 라이블리 터미널은 공유 서버에 붙지 않아야 한다. 이 인자를 못 받는 판은 선택하지 않는다.
  await exec(bin, ["--no-daemon", "--help"], options);
}

async function recorded(root: string, p: Platform): Promise<Selection | null> {
  try {
    const { version, integrity, dir } = JSON.parse(await fs.readFile(path.join(root, "active.json"), "utf8"));
    if (typeof version !== "string" || !VERSION.test(version) || typeof integrity !== "string" || !DIGEST.test(integrity)
      || typeof dir !== "string" || !/^release-[a-zA-Z0-9]{6}$/.test(dir)) return null;
    const bin = binary(path.join(root, dir), p);
    return { version, integrity, bin };
  } catch { return null; }
}

async function usable(selection: Selection) {
  try { await probe(selection.bin, selection.version); return true; }
  catch { return false; }
}

export async function installed(root: string, p: Platform) {
  const saved = await recorded(root, p);
  return saved && await usable(saved) ? saved : null;
}

async function download(url: string, to: string, expected: string, get: typeof fetch) {
  const response = await get(url, { redirect: "error", signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error("Codex download " + response.status);
  const hash = createHash("sha512");
  let size = 0;
  const stream = response.body;
  async function* chunks() {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        size += value.length;
        if (size > MAX_BYTES) throw new Error("Codex archive too large");
        hash.update(value);
        yield value;
      }
    } finally { await reader.cancel().catch(() => {}); }
  }
  await pipeline(chunks(), createWriteStream(to, { flags: "wx", mode: 0o600 }));
  if ("sha512-" + hash.digest("base64") !== expected) throw new Error("Codex integrity mismatch");
}

export async function syncRelease(root: string, p: Platform, feed: string, current: Selection | null,
  get: typeof fetch = fetch): Promise<Selection> {
  const res = await get(feed, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error("Codex manifest " + res.status);
  const release = parseRelease(await res.json(), p);
  if (current) {
    if (older(release.version, current.version)) throw new Error("Codex downgrade refused");
    if (release.version === current.version) {
      if (release.integrity !== current.integrity) throw new Error("Codex release changed");
      if (await usable(current)) return current;
      // 실행 파일이 유실됐으면 같은 공식 배포본을 새 폴더에 복구한다.
    }
  }

  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(root, "release-"));
  let active = false;
  try {
    const archive = path.join(staging, "package.tgz");
    await download(REGISTRY + release.version + "-" + p.key + ".tgz", archive, release.integrity, get);
    // npm 에서 검사값이 일치한 공식 플랫폼 패키지만 푼다. npm 스크립트를 실행하지 않는다.
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
      : existsSync("/usr/bin/tar") ? "/usr/bin/tar" : "/bin/tar";
    await exec(tar, ["-xzf", "package.tgz"], { cwd: staging, windowsHide: true, timeout: 90_000, env: { ...process.env, TAR_OPTIONS: "" } });
    await fs.unlink(archive);
    const bin = binary(staging, p);
    await probe(bin, release.version);
    const state = path.join(staging, "selection.json");
    await fs.writeFile(state, JSON.stringify({ ...release, dir: path.basename(staging) }), { flag: "wx", mode: 0o600 });
    await fs.writeFile(path.join(staging, "lively-release"), release.version, { flag: "wx", mode: 0o600 });
    await fs.rename(state, path.join(root, "active.json"));
    active = true;
    return { ...release, bin };
  } finally {
    if (!active) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

// 우리가 만든 복사본만 대상으로 한다. 실행 중인 세션이 없을 때에만 현재판과 직전판을 남긴다.
// 새로 받은 후보는 보호하고, 세션 목록을 읽지 못한 경우에도 정리하지 않는다.
export async function retireOldCopies(root: string, p: Platform, active: string, idle: () => Promise<boolean>) {
  const copies: Array<{ dir: string; age: number }> = [];
  for (const item of await fs.readdir(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !/^release-[a-zA-Z0-9]{6}$/.test(item.name)) continue;
    const dir = path.join(root, item.name);
    if (binary(dir, p) === active) continue;
    try {
      const mark = path.join(dir, "lively-release");
      if (VERSION.test(await fs.readFile(mark, "utf8"))) copies.push({ dir, age: Date.now() - (await fs.stat(mark)).mtimeMs });
    } catch { /* 모르는 폴더 또는 아직 설치 중 */ }
  }
  const expired = copies.sort((a, b) => a.age - b.age).slice(1).filter(c => c.age > 24 * 3600_000);
  if (!expired.length || !await idle()) return;
  const state = JSON.parse(await fs.readFile(path.join(root, "active.json"), "utf8"));
  if (binary(path.join(root, state.dir), p) !== active) return;
  for (const copy of expired) await fs.rm(copy.dir, { recursive: true });
}

// 연결이 끊겨도 진행 중인 다운로드는 한 번만 끝낸다. 재접속·새 설치·장기 연결 모두 같은 검사로 간다.
export function codexUpdater(options: {
  gateway: string; local: boolean; home: string; root: string; env: NodeJS.ProcessEnv;
  idle?: () => Promise<boolean>;
  select: (bin?: string, version?: string) => void; report: (version: string) => void; failed: (err: unknown) => void;
  get?: typeof fetch; now?: () => number;
}) {
  const p = codexPlatform(process.platform, process.arch);
  const feed = options.local && releaseFeed(options.gateway);
  let next = 0;
  let running = false;
  let current: Selection | null = null;
  const now = options.now ?? Date.now;
  const pinned = () => userPinned(options.home, options.env);
  return async (available: boolean, connected = false): Promise<void> => {
    if (!p || !feed || !available || running || (!connected && now() < next)) return;
    running = true;
    next = now() + 5 * 60_000;
    try {
      if (await pinned()) {
        options.select(undefined);
        current = null;
        return;
      }
      if (!current) {
        current = await recorded(options.root, p);
        if (current && await usable(current)) options.select(current.bin, current.version);
      }
      const selected = await syncRelease(options.root, p, feed, current, options.get);
      if (await pinned()) {
        options.select(undefined);
        current = null;
        return;
      }
      options.select(selected.bin, selected.version);
      current = selected;
      next = now() + 30 * 60_000;
      options.report(current.version);
      if (options.idle) await retireOldCopies(options.root, p, selected.bin, options.idle).catch(() => {});
    } catch (err) {
      // 운영판을 못 읽어도 기존 관리본이 정상이라면 계속 쓴다. 손상됐다면 PATH로
      // 복귀하되 다음 검사에서 하향 설치하지 않도록 current의 버전·검사값은 유지한다.
      if (current && !await usable(current)) options.select(undefined);
      options.failed(err);
    } finally {
      running = false;
    }
  };
}
