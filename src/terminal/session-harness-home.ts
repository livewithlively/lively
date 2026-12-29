// 실행에 지정한 웍스 자산은 시작할 때 준비한 것만 보인다. 설치된 개인 파일과 다른 대화는 보존한다.
import crypto from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { constants, promises as fsp, type BigIntStats } from "node:fs";
import type { SessionAssetScope } from "../agent-runtime/session-asset-plan.js";
import type { ExecAt } from "./terminal-member-fs.js";

interface SessionHomeInput {
  harness: string;
  home: string;
  sessionId?: string;
  profile?: string | null;
  workspace?: string | null;
  manifestHome?: string;
  scope?: Pick<SessionAssetScope, "fileKinds" | "activeHookIds">;
}

const digest = (...parts: (string | null)[]) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const viewPath = (home: string, workspace: string, id: string, nonce: string) =>
  path.join(home, ".lively", "session-views", digest(workspace, id, nonce).slice(0, 32));

export function sessionHarnessHome({ harness, home, sessionId, profile, workspace, manifestHome, scope }: SessionHomeInput) {
  const kinds = scope?.fileKinds ?? [], hooks = scope?.activeHookIds;
  // 코덱스는 프록시가 받을 env_vars도 현 세션의 설정 사본에만 보완한다.
  if (!kinds.length && !hooks && !(scope && harness === "codex")) return null;
  if (harness !== "claude" && harness !== "codex") {
    throw new Error("이 실행 도구에서는 대화별 스킬과 짝훅을 구분할 수 없습니다. 클로드나 코덱스로 열어 주세요.");
  }
  const source = profile || path.join(home, "." + harness);
  const key = harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const nonce = crypto.randomBytes(16).toString("hex");
  return {
    key, home, source, harness, kinds, hooks, workspace: workspace || "primary",
    claudeState: path.join(profile || home, ".claude.json"),
    manifest: path.join(manifestHome || home, ".lively", "managed-harness-assets.json"),
    nonce, dir: viewPath(home, workspace || "primary", sessionId || "", nonce),
  };
}
type Home = NonNullable<ReturnType<typeof sessionHarnessHome>>;
export type SessionHome = Home | null;
export const sessionHomeEnv = (view: Home) => [view.key + "=" + view.dir, "LIVELY_NO_AUTO_UPDATE=1"];

/** 격리 경계를 넘은 뒤에만 적용한다. sudoers로 사용자의 설정 경로를 넘기지 않는다. */
export const sessionHomeLaunch = (view: SessionHome, launch: string[]) =>
  view ? ["env", ...sessionHomeEnv(view), ...launch] : launch;

// 같은 코드를 실제로 읽을 사용자 권한으로 실행한다. 입력은 셸 명령이나 환경에 넣지 않는다.
// 멤버 중계에는 입력 종료 신호가 없으므로 JSON 한 줄을 받은 즉시 응답한다.
const PREPARE = String.raw`const fs = require("node:fs");
const path = require("node:path");
const { join } = path;

function read(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

function inventory(plan) {
  const raw = read(plan.manifest);
  const files = new Map();
  if (!plan.kinds.length && !plan.hooks) return files;
  if (raw === null) return files;
  try {
    const entries = JSON.parse(raw)[plan.harness] ?? {};
    for (const entry of Object.values(entries)) {
      if (typeof entry?.file === "string") files.set(path.resolve(entry.file), entry);
    }
  } catch { throw { code: "MANIFEST" }; }
  return files;
}

// sync-harness-assets.mjs의 PROVENANCE_HEAD. 목록 쓰기 전 중단된 사본도 출처 표시로 구분한다.
function keep(file, kinds, files, plan) {
  if (!plan.kinds.length && !plan.hooks) return true;
  const entry = files.get(path.resolve(file));
  if (!entry) {
    const text = read(file);
    if (text === null) return false;
    if (!/^(?:<!-- |# )라이블리가 materialize 한 사본입니다\./m.test(text)) return true;
  }
  const possible = kinds.includes(entry?.kind) ? [entry.kind] : kinds;
  if (possible.some(kind => plan.kinds.includes(kind))) return false;
  if (!plan.hooks) return true;
  // 목록이 없거나 이전 판의 paired:true만 있으면 짝훅 유무와 이름을 확인할 수 없다.
  if (!entry) return false;
  if (!entry.paired && !entry.pairedHookId) return true;
  return entry.ws === plan.workspace && plan.hooks.includes(entry.pairedHookId);
}

function link(from, to) {
  const dir = fs.statSync(from).isDirectory();
  fs.symlinkSync(from, to, dir ? (process.platform === "win32" ? "junction" : "dir") : "file");
}

function assets(plan, name, kinds, files) {
  const src = join(plan.source, name), dest = join(plan.dir, name);
  fs.mkdirSync(dest, { mode: 0o700 });
  if (!fs.existsSync(src)) return;
  for (const leaf of fs.readdirSync(src)) {
    const origin = join(src, leaf);
    if (!fs.existsSync(origin)) continue;
    // 스킬 아래 개인 폴더(.system 등)는 그대로 둔다. 웍스 설치기는 바로 아래 한 칸만 쓴다.
    const folder = fs.statSync(origin).isDirectory();
    const file = name === "skills" ? join(origin, "SKILL.md") : origin;
    if (name === "skills" ? folder && fs.existsSync(file) : !folder && /\.(md|toml)$/i.test(leaf)) {
      if (!keep(file, kinds, files, plan)) continue;
    }
    link(origin, join(dest, leaf));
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

function populate(plan) {
  const { harness, source, dir } = plan;
  const files = inventory(plan);
  const claude = harness === "claude";
  assets(plan, "skills", claude ? ["skill"] : ["skill", "command"], files);
  assets(plan, "agents", ["subagent"], files);
  if (claude) assets(plan, "commands", ["command"], files);

  // 대화는 하네스의 원래 기록 위치에 남아야 이어 열 수 있다. 첫 대화일 때만 빈 기록 폴더를 만든다.
  fs.mkdirSync(join(source, claude ? "projects" : "sessions"), { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(source)) {
    if (["skills", "agents", "commands", "tmp", "locks", ".claude.json"].includes(name)) continue;
    const from = join(source, name), to = join(dir, name);
    if (!fs.existsSync(from)) continue;
    if (!claude && name === "config.toml") {
      // codex-run-home.ts의 규칙. 같은 훅의 이미 신뢰한 지문만 새 설정 경로로 옮긴다.
      const roots = [source, fs.realpathSync(source)].map(root => '[hooks.state."' + root + path.sep);
      const body = codexServers(read(from)).split("\n").map(line => {
        const prefix = roots.find(root => line.startsWith(root));
        return prefix ? '[hooks.state."' + dir + path.sep + line.slice(prefix.length) : line;
      }).join("\n");
      fs.writeFileSync(to, body, { mode: 0o600, flag: "wx" });
    } else link(from, to);
  }
  if (claude && fs.existsSync(plan.claudeState)) link(plan.claudeState, join(dir, ".claude.json"));
}

function stamp(dir) {
  const st = fs.lstatSync(dir, { bigint: true });
  if (!st.isDirectory()) throw { code: "REPLACED" };
  return [fs.realpathSync(dir), String(st.dev), String(st.ino), String(st.birthtimeNs)].join("\n");
}

function run({ plan, created }) {
  const { dir } = plan, base = path.dirname(dir);
  if (created) {
    if (!fs.existsSync(dir) || !fs.lstatSync(base).isDirectory() || stamp(dir) !== created) return { removed: false };
    fs.rmSync(dir, { recursive: true });
    return { removed: true };
  }
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(base).isDirectory()) throw { code: "REPLACED" };
  fs.mkdirSync(dir, { mode: 0o700 });
  const proof = stamp(dir);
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

interface Response { created?: string; removed?: boolean; error?: string }
type Cleanup = () => Promise<void>;

async function run(plan: Home | Pick<Home, "dir">, at: ExecAt | null, created?: string): Promise<Response> {
  const input = { plan, created };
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
  return Object.assign(() => removePrepared(plan.dir, owner, created), { created });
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
    return () => removePrepared(ref.dir, ref.actor, saved.created, receipt);
  } finally { await fd.close(); }
}

async function removePrepared(dir: string, owner: string | null, created: string, receipt?: Receipt) {
  const removed = await run({ dir }, owner, created).catch(() => null);
  if (removed?.removed && receipt) {
    try {
      const st = await fsp.lstat(receipt.file, { bigint: true });
      if (st.isFile() && receiptProof(st) === receipt.proof && await fsp.realpath(receipt.file) === receipt.file) {
        await fsp.unlink(receipt.file);
        await fsp.rmdir(path.dirname(receipt.file)); // 같은 대화의 다른 실행이 있으면 그대로 둔다.
      }
    } catch { /* 다른 실행이 시작되어 비어 있지 않거나 이미 정리된 경우 */ }
  }
  if (!removed || removed.error) console.warn("[terminal] 이번 실행의 임시 설정 폴더를 정리할 수 없습니다.");
}

const active = new Map<string, { cleanup: Cleanup; stamp?: string }>();
const activeKey = (id: string, r?: SessionHomeRecovery) => digest(r?.workspace || "", id);
export async function openSessionHome(id: string, plan: SessionHome, at: ExecAt | null, launch: () => Promise<unknown>, recovery?: SessionHomeRecovery) {
  const key = activeKey(id, recovery);
  const prepared = plan ? await prepareSessionHome(plan, at) : null;
  try { await launch(); }
  catch (e) { await prepared?.(); throw e; }
  // 다른 자리에서 같은 대화를 연 사실만으로 이전 판의 종료를 단정하지 않는다.
  if (!prepared || !plan) { active.delete(key); return; }
  const current: { cleanup: Cleanup; stamp?: string } = { cleanup: prepared };
  active.set(key, current);
  if (!recovery) return;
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
      current.cleanup = () => removePrepared(plan.dir, actor, prepared.created, receipt);
    } finally { await fd.close(); }
  } catch {
    // 임시 상태 보관 실패로 이미 시작된 판을 다시 띄우지 않는다.
    console.warn("[terminal] 실행기 재시작 뒤에 쓸 대화 설정 정리 기록을 저장하지 못했습니다.");
  }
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
  if (known && known === active.get(key)) active.delete(key);
  if (confirmed !== false) await cleanup?.(); // 이미 없거나 옮긴 판은 이 자리에서의 종료를 확인하지 못했다.
}
