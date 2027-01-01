// 실행에 지정한 웍스 자산은 시작할 때 준비한 것만 보인다. 설치된 개인 파일과 다른 대화는 보존한다.
import crypto from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { constants, promises as fsp, type BigIntStats } from "node:fs";
import { sessionIsolationReason, supportsSessionIsolation, type SessionAssetScope } from "../agent-runtime/session-asset-plan.js";
import type { ExecAt } from "./terminal-member-fs.js";
import { HARNESS_EXIT } from "./catalog.js";

interface SessionHomeInput {
  harness: string;
  home: string;
  sessionId?: string;
  profile?: string | null;
  workspace?: string | null;
  manifestHome?: string;
  scope?: Partial<Pick<SessionAssetScope, "sharedHome" | "fileKinds" | "activeHookIds" | "requiredHooks" | "requiredEvents" | "requiredByEvent">>;
  platform?: NodeJS.Platform;
}

const digest = (...parts: (string | null)[]) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const viewPath = (home: string, workspace: string, id: string, nonce: string) =>
  path.join(home, ".lively", "session-views", digest(workspace, id, nonce).slice(0, 32));

export function sessionHarnessHome({ harness, home, sessionId, profile, workspace, manifestHome, scope, platform = process.platform }: SessionHomeInput) {
  // 고른 것이 없는 대화는 구성원의 설정 폴더를 그대로 쓴다. 꼭 실행할 훅만 있는 대화도 같다.
  if (!scope || scope.sharedHome) return null;
  // 설치본은 세션 선택표에 없을 수 있다. 시작 뒤 목록을 못 받아도 실행기가 차단할 짝훅만 인정한다.
  // 구판은 이벤트가 하나일 때만 필수 훅과 이벤트의 대응을 알 수 있다.
  const { fileKinds: kinds = [], activeHookIds = [], requiredHooks = [], requiredEvents = [], requiredByEvent } = scope;
  const requiredPairs = activeHookIds.filter(id => requiredHooks.includes(id) && (requiredByEvent
    ? requiredEvents.some(event => requiredByEvent[event]?.includes(id))
    : requiredEvents.length === 1));
  if (!supportsSessionIsolation(harness)) throw new Error(sessionIsolationReason);
  const source = profile || path.join(home, "." + harness);
  const key = harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const nonce = crypto.randomBytes(16).toString("hex");
  return {
    key, home, source, harness, kinds, requiredPairs, workspace: workspace || "primary",
    history: path.join(source, harness === "claude" ? "projects" : "sessions"),
    // 클로드는 로그인을 갱신할 때 파일을 새로 바꿔 넣으므로 링크로는 원래 자리에 남지 않는다. 로그인할 자리만 따로 알린다.
    // 맥의 키체인은 폴더를 정하지 않은 것과 기본 폴더를 적은 것을 서로 다른 항목으로 본다. 프로필이 없으면 빈 값을 준다.
    login: harness !== "claude" ? undefined : !profile && platform === "darwin" ? "" : source,
    claudeState: path.join(profile || home, ".claude.json"),
    manifest: path.join(manifestHome || home, ".lively", "managed-harness-assets.json"),
    nonce, dir: viewPath(home, workspace || "primary", sessionId || "", nonce),
  };
}
type Home = NonNullable<ReturnType<typeof sessionHarnessHome>>;
export type SessionHome = Home | null;
export const sessionHomeEnv = (view: Home) => [view.key + "=" + view.dir, "LIVELY_SESSION_HISTORY_ROOT=" + view.history, "LIVELY_NO_AUTO_UPDATE=1",
  ...(view.login === undefined ? [] : ["CLAUDE_SECURESTORAGE_CONFIG_DIR=" + view.login])];

/** 노드에서는 판을 띄우기 전에 중앙에서 발급한 전용 훅으로 공개 번호를 정한다.
 *  인증용 해시와 다른 값이다. 자격 전체를 확인하기 전에는 신원을 판정하는 데 쓸 수 없다. */
export const hookReportId = (hook?: string | null): string => hook ? digest("session-end", hook).slice(0, 32) : "";

/** 사용자 전환 이후의 하네스에만 대화 설정과 공개 번호를 준다. 자격과 범위는 파일에만 둔다. */
export function sessionHomeLaunch(view: SessionHome, launch: string[], attempt = "", reportId = ""): string[] {
  if (!view && ((!attempt && !reportId) || !launch.length)) return launch; // 빈 명령은 box-spawn이 여는 로그인 셸이다.
  if (!launch.length || attempt && !/^[A-Za-z0-9_.:-]{1,128}$/.test(attempt) || reportId && !/^[0-9a-f]{32}$/.test(reportId))
    throw new Error("대화 실행 명령과 시도 번호를 확인해 주세요.");
  return ["env", ...(view ? [...sessionHomeEnv(view), "LIVELY_SESSION_ASSET_FILE=1"] : []),
    ...(reportId ? ["LIVELY_SESSION_REPORT_ID=" + reportId] : []),
    ...(attempt ? ["LIVELY_SESSION_ATTEMPT=" + attempt] : []), ...launch];
}

// 명시 종료와 하네스 자체 종료는 같은 실경로와 표식을 대조한다. 표식은 폴더를 만들 때 그 폴더와 상위 폴더에 적는 임의의 값이다.
// 관리형 서버의 대화 컨테이너와 파일 도우미는 같은 폴더의 장치·파일 번호를 다르게 보고, 다른 대화에서 같은 번호가 다시 나온다.
const DISPOSE = String.raw`function stamp(dir, name) {
  if (!fs.lstatSync(dir).isDirectory()) throw { code: "REPLACED" };
  return fs.realpathSync(dir) + "\n" + fs.readFileSync(path.join(dir, name), "utf8");
}
const stampBase = dir => stamp(path.dirname(dir), ".lively-views");
function dispose(dir, created, checkOnly) {
  // 상위 경로가 사라졌거나 바뀐 경우, 권한 오류, 연결 실패는 «이 실행의 경로가 없다»는 증거가 아니다.
  const base = stampBase(dir);
  if (!created.endsWith("\n" + base)) return { removed: false };
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return { absent: base === stampBase(dir) };
  if (checkOnly || created !== ["v2", stamp(dir, ".lively-view"), base].join("\n")) return { removed: false };
  fs.rmSync(dir, { recursive: true });
  return { removed: true };
}`;

// 하네스가 스스로 끝나면 그 파일을 읽던 계정이 직접 정리한다. 서버에 삭제를 요청하거나
// 종료 보고의 사용자·경로를 신뢰하지 않는다. 실행기가 준비한 값은 셸 구문과 분리한다.
// 관리형 서버의 중계는 4,096자를 넘는 인자를 거절한다. 정리 코드를 런처 본문에 합치면 그 길이를 넘어 대화가 열리지 않으므로 인자 하나로 따로 넘긴다.
// ⚠ 끝에 «;» 를 붙이지 않는다. tmux 는 «;» 로 끝나는 인자를 명령의 끝으로 읽는다.
const onExit = (made: { id: string; key: string; dir: string; created: string }) => String.raw`const fs = require("node:fs"), path = require("node:path");
${DISPOSE}
const { id, key, dir, created } = ${JSON.stringify(made)};
if (process.env.LIVELY_SESSION_ID === id && process.env[key] === dir) dispose(dir, created)`;
const EXIT_WITH_CLEANUP = `on_exit=$1; shift
lively_finish() { node -e "$on_exit" >/dev/null 2>&1 || :; exit "$1"; }`;

export function bindSessionHomeExit(args: string[], launch: readonly string[], id: string, view: SessionHome, created?: string) {
  if (!created || !view || viewPath(view.home, view.workspace, id, view.nonce) !== view.dir ||
      launch[0] !== "sh" || launch[1] !== "-c" || launch[3] !== "lively-launch" || !launch[2]?.includes(HARNESS_EXIT)) return args;
  const at = args.findIndex((arg, i) => arg === launch[2] && args[i - 1] === "-c" && args[i - 2] === "sh" && args[i + 1] === "lively-launch");
  if (at < 0) return args;
  const wrapped = args.slice();
  wrapped[at] = launch[2].replace(HARNESS_EXIT, () => EXIT_WITH_CLEANUP);
  wrapped.splice(at + 2, 0, onExit({ id, key: view.key, dir: view.dir, created }));   // «lively-launch» 바로 뒤가 본문의 $1 이다
  return wrapped;
}

// 같은 코드를 실제로 읽을 사용자 권한으로 실행한다. 입력은 셸 명령이나 환경에 넣지 않는다.
// 멤버 중계에는 입력 종료 신호가 없으므로 JSON 한 줄을 받은 즉시 응답한다.
const PREPARE = String.raw`const fs = require("node:fs");
const path = require("node:path");
const { join } = path;

function read(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

// 링크를 따라가거나 같은 이름으로 교체된 파일을 다시 열지 않는다. 권한을 확인한
// 시점의 바이트만 새 대화에 쓴다. 홈 자체는 프로필 링크일 수 있다.
function assetBytes(root, file) {
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  const expected = join(fs.realpathSync(root), path.relative(root, file));
  const original = fs.lstatSync(file, { bigint: true });
  if (!original.isFile() || original.nlink !== 1n || original.size > 8_388_608n ||
      (process.geteuid && original.uid !== BigInt(process.geteuid())) || fs.realpathSync(file) !== expected) return null;
  const same = st => st.dev === original.dev && st.ino === original.ino && st.size === original.size &&
    st.mtimeNs === original.mtimeNs && st.ctimeNs === original.ctimeNs;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    if (!same(fs.fstatSync(fd, { bigint: true }))) return null;
    const result = Buffer.alloc(Number(original.size));
    let offset = 0;
    while (offset < result.length) {
      const n = fs.readSync(fd, result, offset, result.length - offset, offset);
      if (!n) return null;
      offset += n;
    }
    return same(fs.fstatSync(fd, { bigint: true })) && same(fs.lstatSync(file, { bigint: true })) &&
      fs.realpathSync(file) === expected ? result : null;
  } finally { fs.closeSync(fd); }
}

function inventory(plan) {
  const files = new Map();
  if (!fs.existsSync(plan.manifest)) return files;
  try {
    const raw = assetBytes(path.dirname(path.dirname(plan.manifest)), plan.manifest);
    if (!raw) throw Error();
    const entries = JSON.parse(raw.toString("utf8"))[plan.harness] ?? {};
    for (const [id, entry] of Object.entries(entries)) {
      if (typeof entry?.file === "string") files.set(path.resolve(entry.file), { ...entry, id });
    }
  } catch { throw { code: "MANIFEST" }; }
  return files;
}

function selected(entry, id, kinds, plan) {
  if (entry.id !== id || entry.ws !== plan.workspace || !kinds.includes(entry.kind) || plan.kinds.includes(entry.kind)) return false;
  return !(entry.paired || entry.pairedHookId) || plan.requiredPairs.includes(entry.pairedHookId);
}

function link(from, to) {
  const dir = fs.statSync(from).isDirectory();
  fs.symlinkSync(from, to, dir ? (process.platform === "win32" ? "junction" : "dir") : "file");
}

function assets(plan, name, kinds, files) {
  const src = join(plan.source, name), dest = join(plan.dir, name), skill = name === "skills";
  fs.mkdirSync(dest, { mode: 0o700 });
  if (!fs.existsSync(src) || !fs.lstatSync(src).isDirectory()) return;
  for (const leaf of fs.readdirSync(src, { withFileTypes: true })) {
    const origin = join(src, leaf.name), target = join(dest, leaf.name);
    if (leaf.name.startsWith(".lively-asset-") || leaf.isSymbolicLink() || !fs.existsSync(origin)) continue;
    const file = skill ? join(origin, "SKILL.md") : origin;
    if (skill ? !leaf.isDirectory() : !leaf.isFile() || !/\.(md|toml)$/i.test(leaf.name)) {
      link(origin, target);
      continue;
    }
    const entry = files.get(path.resolve(file));
    const id = skill ? leaf.name : path.parse(leaf.name).name;
    if (entry && !selected(entry, id, kinds, plan)) continue;
    if (skill && !fs.existsSync(file)) {
      // 빈 개인 폴더에 다음 일반 배포가 SKILL.md를 넣어도 이 대화에서는 보이지 않아야 한다.
      if (entry) continue;
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) { link(origin, target); continue; }
      fs.mkdirSync(target, { mode: 0o700 });
      for (const child of fs.readdirSync(origin)) {
        if (child !== "SKILL.md" && !child.startsWith(".lively-asset-")) link(join(origin, child), join(target, child));
      }
      continue;
    }
    let bytes;
    try { bytes = assetBytes(plan.source, file); } catch { continue; }
    if (!bytes) continue;
    // sync-harness-assets.mjs의 출처 표식이 남고 목록 저장이 실패한 사본도 개인 파일로 보지 않는다.
    const managed = /^(?:<!-- |# )라이블리가 materialize 한 사본입니다\./m.test(bytes.toString("utf8"));
    if (!entry && !managed) { link(origin, target); continue; }
    if (!entry || !managed || require("node:crypto").createHash("sha256").update(bytes).digest("hex") !== entry.materializedHash) continue;
    if (skill) fs.mkdirSync(target, { mode: 0o700 });
    fs.writeFileSync(skill ? join(target, "SKILL.md") : target, bytes, { mode: 0o600, flag: "wx" });
  }
}

// 구판 설치기는 자격 파일 표식을 env_vars에 싣지 않았다. 이 판의 설정 사본에서만
// 라이블리 두 서버에 필요한 이름을 추가한다. 설정에는 실제 자격 값을 쓰지 않는다.
function codexServers(text) {
  const names = ["LIVELY_SESSION_ID", "LIVELY_MCP_TOKEN", "LIVELY_SESSION_ASSET_FILE", "LIVELY_ASSET_SCOPE", "LIVELY_HOME"];
  return text.split(/(?=^[ \t]*\[)/m).map(block => {
    if (!/^[ \t]*\[mcp_servers\.["']?lively(?:-local)?["']?\]/.test(block)) return block;
    if (/^[ \t]*url\s*=/m.test(block)) throw { code: "DIRECT" };
    if (!/^[ \t]*env_vars\s*=/m.test(block)) return block.trimEnd() + "\nenv_vars = " + JSON.stringify(names) + "\n";
    const line = /^([ \t]*env_vars[ \t]*=[ \t]*)(\[[^\n]*\])/m;
    if (!line.test(block)) throw { code: "VARS" };
    return block.replace(line, (_, prefix, list) => {
      try {
        const original = JSON.parse(list);
        return prefix + JSON.stringify([...new Set([...original, ...names])]);
      } catch { throw { code: "VARS" }; }
    });
  }).join("");
}

// 코덱스는 설정 파일의 경로를 훅 상태의 키에 넣는다. 윈도우의 역슬래시는
// TOML 큰따옴표 안에서만 이스케이프된다. 기존 지문·비활성 설정과 다른 프로필은 그대로 둔다.
function codexHookState(text, source, dir) {
  const roots = [source, fs.realpathSync(source)].map(root => root + path.sep);
  const header = /^([ \t]*\[[ \t]*hooks[ \t]*\.[ \t]*state[ \t]*\.[ \t]*)("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')([ \t]*\][ \t]*(?:#[^\r\n]*)?\r?)$/gm;
  return text.replace(header, (line, start, quoted, end) => {
    const literal = quoted[0] === "'";
    let key;
    try { key = literal ? quoted.slice(1, -1) : JSON.parse(quoted); }
    catch { return line; }
    const root = roots.find(prefix => key.startsWith(prefix));
    if (!root) return line;
    const moved = dir + path.sep + key.slice(root.length);
    const name = literal && !/['\x00-\x1f\x7f]/.test(moved) ? "'" + moved + "'" : JSON.stringify(moved);
    return start + name + end;
  });
}

function populate(plan) {
  const { harness, source, dir } = plan;
  const files = inventory(plan);
  const claude = harness === "claude";
  assets(plan, "skills", claude ? ["skill"] : ["skill", "command"], files);
  assets(plan, "agents", ["subagent"], files);
  if (claude) assets(plan, "commands", ["command"], files);

  // 대화는 하네스의 원래 기록 위치에 남아야 이어 열 수 있다. 첫 대화일 때만 빈 기록 폴더를 만든다.
  // 플러그인도 원래 자리에 받는다. 이 폴더에만 받으면 대화마다 다시 내려받는다.
  for (const name of claude ? ["projects", "plugins"] : ["sessions"]) fs.mkdirSync(join(source, name), { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(source)) {
    if (["skills", "agents", "commands", "tmp", "locks", ".claude.json"].includes(name)) continue;
    const from = join(source, name), to = join(dir, name);
    if (!fs.existsSync(from)) continue;
    if (claude && name === "settings.json") {
      // 다른 프로필을 연결하거나 훅을 갱신해도 이미 시작한 대화의 설정은 그대로 둔다.
      fs.writeFileSync(to, read(from), { mode: 0o600, flag: "wx" });
    } else if (!claude && name === "config.toml") {
      const body = codexHookState(codexServers(read(from)), source, dir);
      fs.writeFileSync(to, body, { mode: 0o600, flag: "wx" });
    } else link(from, to);
  }
  if (claude && fs.existsSync(plan.claudeState)) link(plan.claudeState, join(dir, ".claude.json"));
  // 코덱스는 링크를 따라가 저장한다. 아직 로그인하지 않았으면 이 대화에서 로그인한 값이 원래 자리에 생기게 미리 잇는다.
  if (!claude && !fs.existsSync(join(source, "auth.json"))) {
    try { fs.symlinkSync(join(source, "auth.json"), join(dir, "auth.json"), "file"); } catch {} // 링크를 만들 수 없는 컴퓨터는 이 대화에만 로그인한다.
  }
}

${DISPOSE}

// 표식이 없던 때의 기록은 만들 때 적은 장치·파일 번호와 생성 시각으로 대조한다.
function disposeOld(dir, created, checkOnly) {
  const number = at => {
    const st = fs.lstatSync(at, { bigint: true });
    if (!st.isDirectory()) throw { code: "REPLACED" };
    return [fs.realpathSync(at), String(st.dev), String(st.ino), String(st.birthtimeNs)].join("\n");
  };
  const parent = path.dirname(dir), base = number(parent), sameParent = created.endsWith("\n" + base);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return { absent: sameParent && base === number(parent) };
  if (checkOnly || number(dir) + (sameParent ? "\n" + base : "") !== created) return { removed: false };
  fs.rmSync(dir, { recursive: true });
  return { removed: true };
}

// 상위 폴더의 표식은 처음 만든 값을 계속 쓴다. 동시에 연 다른 대화가 아직 적는 중이면 잠깐 기다린다.
function markBase(base) {
  const file = join(base, ".lively-views");
  const token = require("node:crypto").randomBytes(16).toString("hex");
  try { fs.writeFileSync(file, token, { mode: 0o600, flag: "wx" }); return; }
  catch (e) { if (e.code !== "EEXIST") throw e; }
  const written = () => /^[0-9a-f]{32}$/.test(read(file) ?? "");
  for (let i = 0; i < 50 && !written(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  if (!written()) fs.writeFileSync(file, token, { mode: 0o600 });
}

function run({ plan, created, checkOnly }) {
  const { dir } = plan, base = path.dirname(dir);
  if (created) return (created.startsWith("v2\n") ? dispose : disposeOld)(dir, created, checkOnly);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(base).isDirectory()) throw { code: "REPLACED" };
  markBase(base);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(join(dir, ".lively-view"), require("node:crypto").randomBytes(16).toString("hex"), { mode: 0o600, flag: "wx" });
  const proof = ["v2", stamp(dir, ".lively-view"), stampBase(dir)].join("\n");
  try {
    populate(plan);
    return { created: proof };
  } catch (e) {
    run({ plan, created: proof });
    throw e;
  }
}

require("node:readline").createInterface({ input: process.stdin }).once("line", line => {
  let result;
  try { result = run(JSON.parse(line)); }
  catch (e) { result = { error: e.code || "UNKNOWN" }; }
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
});`;

interface Response { created?: string; removed?: boolean; absent?: boolean; error?: string }
type Cleanup = (checkOnly?: boolean) => Promise<boolean>;

async function run(plan: Home | Pick<Home, "dir">, at: ExecAt | null, created?: string, checkOnly = false): Promise<Response> {
  const input = { plan, created, checkOnly };
  if (at) {
    const { nodeJsonAt } = await import("./terminal-member-fs.js");
    return nodeJsonAt<Response>(at, PREPARE, input, { timeoutMs: 20_000 });
  }
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ["-e", PREPARE], { timeout: 20_000, windowsHide: true }, (error, stdout) => {
      if (error) { reject(error); return; }
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify(input) + "\n");
  });
}

export async function prepareSessionHome(plan: Home, at: ExecAt | null): Promise<Cleanup & { created: string }> {
  const result = await run(plan, at).catch(() => null);
  const created = result?.created;
  if (!created) {
    if (result?.error === "MANIFEST") throw new Error("설치된 웍스 스킬 목록을 읽을 수 없습니다. 라이블리 키트를 다시 동기화해 주세요.");
    if (result?.error === "DIRECT") throw new Error("코덱스가 공용 로그인으로 직접 연결되어 이 대화의 권한을 적용할 수 없습니다. 라이블리 키트에서 도구 프록시를 사용하도록 다시 연결해 주세요.");
    if (result?.error === "VARS") throw new Error("코덱스의 라이블리 도구 설정에서 대화별 자격을 전달할 수 없습니다. 라이블리 키트를 업데이트해 주세요.");
    if (result?.error === "EPERM" || result?.error === "EACCES") throw new Error("이 컴퓨터에서 대화 설정 폴더와 개인 파일을 연결할 권한이 없습니다. 폴더 읽기와 링크 생성 권한을 확인해 주세요.");
    throw new Error("이 대화의 스킬과 훅을 분리할 설정 폴더를 만들지 못했습니다. 실행 컴퓨터의 라이블리 폴더와 남은 공간을 확인해 주세요.");
  }
  // 판이 이미 사라졌어도 공유된 구성원 홈은 해당 사용자로 정리할 수 있다.
  const owner = at && typeof at !== "string" ? at.osUser : at;
  return Object.assign((checkOnly = false) => removePrepared(plan.dir, owner, created, undefined, checkOnly), { created });
}

/** 재시작 후에도 종료를 확인한 한 판만 정리한다.
 *  제어 디렉터리는 실행기 자신의 상태 저장소다. 판이 보낸 값으로 사용자나 홈을 정하지 않는다.
 *  observe는 실제 tmux 서버·세션 번호·생성 시각과 이 판의 임의 번호를 함께 읽는다.
 */
interface Identity { home: string; actor: string | null }
export interface SessionHomeRecovery {
  workspace: string;
  control: string;
  observe(nonce?: string): Promise<string>;
  identity(): Promise<Identity | null>;
  psmux?: (argv: string[]) => Promise<string>;
}
export function sessionHomeRefArgv(id: string, nonce?: string) {
  const format = "#{session_name}:#{pid}:#{session_id}:#{session_created}:#{@box_home_ref}";
  return [...(nonce ? ["set-option", "-t", id, "@box_home_ref", nonce, ";"] : []),
    "display-message", "-p", "-t", id, format];
}

// 게이트웨이와 멤버 프로세스는 서로 다른 권한으로 실행될 수 있다. 각자 자기 계정 소유인
// 비공개 폴더만 쓴다. 이 조건을 확인할 수 없는 배포는 같은 프로세스 안의 정리만 지원한다.
async function receiptRoot(control: string, slot: string, create: boolean) {
  if (!process.geteuid || !path.isAbsolute(control)) return null;
  const uid = process.geteuid();
  const base = await fsp.lstat(control);
  if (!base.isDirectory() || base.uid !== uid || (base.mode & 0o022) || await fsp.realpath(control) !== control) return null;
  let root = control;
  for (const name of ["session-view-refs", slot]) {
    root = path.join(root, name);
    if (create) await fsp.mkdir(root, { mode: 0o700, recursive: true });
    const st = await fsp.lstat(root);
    if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o077)) return null;
  }
  return root;
}

async function receiptFor(id: string, r: SessionHomeRecovery, opening?: { plan: Home; actor: string | null }) {
  // 이 대화의 폴더가 없으면 일반 대화다. 중계나 계정 조회를 더 하지 않는다.
  const root = await receiptRoot(r.control, digest(r.workspace, id), !!opening);
  if (!root) return;
  const stamp = (await r.observe(opening?.plan.nonce)).trim();
  const parts = stamp.split(":");
  if (parts.length !== 5 || parts[0] !== id || !/^\d+$/.test(parts[1]) || !/^\$\d+$/.test(parts[2])
    || !/^\d+$/.test(parts[3]) || !/^[a-f0-9]{32}$/.test(parts[4])) return;
  const nonce = parts[4];
  const who = opening ? { home: opening.plan.home, actor: opening.actor } : await r.identity();
  if (!who) return;
  const dir = viewPath(who.home, r.workspace, id, nonce);
  if (opening && (dir !== opening.plan.dir || nonce !== opening.plan.nonce)) return;
  // 현재의 신원으로 같은 이름을 만들 수 있어야 한다. 기록에 계정이나 실행 명령을 남기지 않는다.
  const file = path.join(root, digest(r.workspace, id, stamp, who.actor, dir) + ".json");
  return { file, dir, actor: who.actor, stamp };
}

interface Receipt { file: string; proof: string }
const receiptProof = (st: BigIntStats) => [st.dev, st.ino, st.birthtimeNs, st.ctimeNs].join(":");

async function recover(id: string, r: SessionHomeRecovery): Promise<Cleanup | undefined> {
  const ref = await receiptFor(id, r);
  if (!ref) return;
  const fd = await fsp.open(ref.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat({ bigint: true });
    if (!st.isFile() || st.uid !== BigInt(process.geteuid!()) || st.nlink !== 1n || (st.mode & 0o077n) || st.size > 16_384n) return;
    const saved = JSON.parse(await fd.readFile("utf8"));
    // 원래 경로는 대조만 한다. 실행기에서 다시 계산한 경로 외에는 실행할 사용자에게 넘기지 않는다.
    if (saved.dir !== ref.dir || typeof saved.created !== "string" || !saved.created) return;
    const receipt = { file: ref.file, proof: receiptProof(st) };
    return checkOnly => removePrepared(ref.dir, ref.actor, saved.created, receipt, checkOnly);
  } finally { await fd.close(); }
}

async function removePrepared(dir: string, owner: string | null, created: string, receipt?: Receipt, checkOnly = false) {
  const result = await run({ dir }, owner, created, checkOnly).catch(() => null);
  if (!checkOnly && (!result || result.error)) console.warn("[terminal] 이번 실행의 임시 설정 폴더를 정리할 수 없습니다.");
  if (!(result?.absent === true || (!checkOnly && result?.removed === true))) return false;
  if (!receipt) return true;
  try {
    const st = await fsp.lstat(receipt.file, { bigint: true });
    if (!st.isFile() || receiptProof(st) !== receipt.proof || await fsp.realpath(receipt.file) !== receipt.file) return false;
    await fsp.unlink(receipt.file);
    await fsp.rmdir(path.dirname(receipt.file)).catch(() => {}); // 같은 대화의 다른 실행이 있으면 그대로 둔다.
    return true;
  } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
}

interface ActiveHome {
  id: string;
  workspace: string;
  nextProbe?: number;
  cleanup: Cleanup;
  stamp?: string;
  direct?: { id: string; pid: Promise<number | null> };
}
const active = new Map<string, ActiveHome>();
// 같은 번호가 다시 열려도 이전 실행 자체가 끝나야 그 기록을 지운다. 사용자의 홈은 열거하지 않는다.
const watching = new Set<ActiveHome>();
const probing = new Set<string>();

/** 실행기가 실제로 받은 목록에 없을 때 그 실행의 폴더가 이미 사라졌는지만 원래 계정으로 확인한다. */
export async function expireMissingSessionHomes(workspace: string, live: ReadonlySet<string>) {
  if (!watching.size || probing.has(workspace)) return;
  probing.add(workspace);
  try {
    for (const known of [...watching]) {
      if (known.workspace !== workspace || (known.nextProbe ?? 0) > Date.now()) continue;
      const key = digest(workspace, known.id);
      if (active.get(key) === known && live.has(known.id)) continue;
      if (await known.cleanup(true)) {
        watching.delete(known);
        if (active.get(key) === known) active.delete(key);
      } else known.nextProbe = Date.now() + 60_000;
    }
  } finally { probing.delete(workspace); }
}

// Windows의 psmux는 하네스를 셸 없이 직접 실행한다. 기동한 노드가 그 판의 실제
// 프로세스와 고유 설정 경로를 함께 확인할 때만 기억한다. 등록 파일이나 종료 보고는 쓰지 않는다.
async function directPanePid(read: NonNullable<SessionHomeRecovery["psmux"]>, id: string, view: Home) {
  const pane = async () => (await read(["list-panes", "-t", id, "-F", "#{session_name}\t#{pane_pid}"])).trim();
  const first = await pane();
  const fields = first.split("\t");
  if (fields.length !== 2 || fields[0] !== id || !/^[1-9]\d*$/.test(fields[1])) return null;
  const pid = Number(fields[1]);
  if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) return null;
  const setting = await read(["show-environment", "-t", id, view.key]);
  if (setting.trimEnd() !== view.key + "=" + view.dir || await pane() !== first) return null;
  process.kill(pid, 0); // 신호를 보내지 않고 지금 실제로 살아 있는 PID인지 확인한다.
  return pid;
}

async function directPaneGone(direct: NonNullable<ActiveHome["direct"]>) {
  const pid = await direct.pid;
  if (pid == null) return false;
  try { process.kill(pid, 0); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** 노드가 정상적으로 읽은 목록에서 사라지고, 원래 프로세스도 끝났을 때만 이 실행의 사본을 정리한다. */
export async function closeEndedPsmuxHomes(live: ReadonlySet<string>, unknown: ReadonlySet<string>) {
  for (const [key, known] of [...active]) {
    const pane = known.direct;
    if (!pane || live.has(pane.id) || unknown.has(pane.id)) continue;
    if (!await directPaneGone(pane) || active.get(key) !== known) continue;
    active.delete(key);
    await known.cleanup();
  }
}
const activeKey = (id: string, r?: SessionHomeRecovery) => digest(r?.workspace || "", id);
export async function openSessionHome(id: string, plan: SessionHome, at: ExecAt | null, launch: (created?: string) => Promise<unknown>, recovery?: SessionHomeRecovery) {
  const key = activeKey(id, recovery);
  const prepared = plan ? await prepareSessionHome(plan, at) : null;
  try { await launch(prepared?.created); }
  catch (e) { await prepared?.(); throw e; }
  // 다른 자리에서 같은 대화를 연 사실만으로 이전 판의 종료를 단정하지 않는다.
  if (!prepared || !plan) { active.delete(key); return; }
  const current: ActiveHome = { id, workspace: recovery?.workspace || "", cleanup: prepared };
  active.set(key, current);
  if (!recovery) return;
  if (recovery.psmux && !at && plan.dir === viewPath(plan.home, recovery.workspace, id, plan.nonce)) {
    // psmux 조회는 첫 화면과 나란히 진행한다. 재시작 뒤에는 이 증거가 없으므로 추정하지 않는다.
    current.direct = { id, pid: directPanePid(recovery.psmux, id, plan).catch(() => null) };
    return;
  }
  try {
    const actor = at && typeof at !== "string" ? at.osUser : at;
    const ref = await receiptFor(id, recovery, { plan, actor });
    if (!ref || active.get(key) !== current) return;
    const data = { dir: ref.dir, created: prepared.created };
    const fd = await fsp.open(ref.file, "wx", 0o600);
    try {
      await fd.writeFile(JSON.stringify(data));
      const receipt = { file: ref.file, proof: receiptProof(await fd.stat({ bigint: true })) };
      current.stamp = ref.stamp;
      current.cleanup = checkOnly => removePrepared(plan.dir, actor, prepared.created, receipt, checkOnly);
    } finally { await fd.close(); }
  } catch {
    // 임시 상태 보관 실패로 이미 시작된 판을 다시 띄우지 않는다.
    console.warn("[terminal] 실행기 재시작 뒤에 쓸 대화 설정 정리 기록을 저장하지 못했습니다.");
  } finally { watching.add(current); }
}

export async function closeSessionHome(id: string, close: () => Promise<unknown>, recovery?: SessionHomeRecovery) {
  const key = activeKey(id, recovery);
  const known = active.get(key);
  // 종료 전에 이 판의 증거를 고정한다. 늦은 종료가 새로 열린 판의 설정을 지워서는 안 된다.
  let cleanup = known?.cleanup;
  if (recovery) {
    if (!known) cleanup = await recover(id, recovery).catch(() => undefined);
    else if (known.stamp && known.stamp !== (await recovery.observe().catch(() => "")).trim()) cleanup = undefined;
  }
  const confirmed = await close();
  if (known?.direct && (confirmed === false || !await directPaneGone(known.direct))) return;
  // «이미 없음»일 때는 이 요청에서 사용자 파일을 절대로 지우지 않는다.
  const done = cleanup ? await cleanup(confirmed === false) : false;
  if (known && done) watching.delete(known);
  if (known && known === active.get(key) && (done || confirmed !== false)) active.delete(key);
}
