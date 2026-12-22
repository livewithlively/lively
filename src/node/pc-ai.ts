// A job belongs to one connection and one provider. Never forward raw CLI output.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { memberAiEnv, memberHomes, memberProfilesRoot, prepareMemberHomes } from "./member-ai.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { nodeChildEnv } from "../exec-topology.js";
import { aiLoginArgv, parseAiLogin } from "../terminal/ai-login-flow.js";
import { exactProfileDirectory, pcAccountIdentity } from "./ai-account-identity.js";

export type Provider = "claude" | "codex";
type Action = "install" | "login" | "logout";
type Progress = { state: "running" | "done" | "failed" | "busy" | "expired"; url?: string; code?: string; paste?: boolean };
type Job = {
  id: string; ai: Provider; action: Action; result: Progress;
  child?: ChildProcessWithoutNullStreams; timeout?: NodeJS.Timeout; submitted?: boolean;
};
export function validPcAction(a: Record<string, unknown>): boolean {
  return (a.ai === "claude" || a.ai === "codex") && typeof a.id === "string" && /^[a-f0-9]{32}$/.test(a.id)
    && (a.action === "install" || a.action === "login" || a.action === "logout" || a.action === "poll" || a.action === "cancel"
      || (a.action === "submit" && a.ai === "claude" && typeof a.code === "string" && /^[\x21-\x7e]{1,2048}$/.test(a.code)));
}

export function deviceAuthUrl(ai: Provider, raw?: string): string | undefined {
  if (!raw || raw.length > 8192) return;
  try {
    const u = new URL(raw);
    const hosts = ai === "claude" ? ["https://claude.ai", "https://claude.com", "https://console.anthropic.com", "https://platform.claude.com"] : ["https://auth.openai.com", "https://chatgpt.com"];
    if (!u.username && !u.password && hosts.includes(u.origin)) return u.href;
  } catch { /* Not a sign-in link. */ }
}

export function launchPcAction(ai: Provider, action: Action, profile?: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  // Arguments are a fixed list. Codes only go to the waiting Claude process via stdin.
  const home = process.env.LIVELY_MACHINE_HOME || process.env.LIVELY_HOME || os.homedir();
  const cli = path.join(home, ".lively", "lib", "lively.mjs");
  const env = action === "install" || !profile ? nodeChildEnv() : profile;
  if (action === "install" && env.LIVELY_MACHINE_HOME) {
    env.LIVELY_HOME = home;
    delete env.LIVELY_LINK_KEY;
    delete env.LIVELY_GATEWAY_URL;
  }
  const [bin, ...args] = action === "install" ? [process.execPath, cli, "install", "--harness", ai, "--only", "--yes"]
    : action === "logout" ? ai === "claude" ? ["claude", "auth", "logout"] : ["codex", "logout"]
    : aiLoginArgv(ai);
  return spawn(bin!, args, {
    cwd: action === "install" ? os.homedir() : profile?.CODEX_HOME ?? os.homedir(), windowsHide: true, shell: action !== "install" && process.platform === "win32",
    env: { ...env, NO_OPEN_BROWSER: "1", BROWSER: "none", NO_COLOR: "1" },
  });
}

export function pcAiJobs(
  verify: (ai: Provider, action: Action, current: () => boolean) => Promise<boolean>,
  // 게스트(#6707)는 컨테이너를 먼저 마련하느라 곧바로 돌려주지 못한다.
  launch: (ai: Provider, action: Action) => ChildProcessWithoutNullStreams | Promise<ChildProcessWithoutNullStreams> = launchPcAction,
  // 작업이 어떻게 끝나든 한 번 부른다(끝남 · 실패 · 취소 · 시간 초과). 게스트는 여기서 로그인에 쓴 컨테이너를 치운다.
  released: (ai: Provider) => void = () => {},
) {
  let job: Job | undefined;
  function finish(j: Job, ok: boolean) {
    if (job !== j || j.result.state !== "running") return;
    clearTimeout(j.timeout);
    j.result = { state: ok ? "done" : "failed" };
    j.child = undefined;
    released(j.ai);
  }
  function discard() {
    const old = job;
    job = undefined;
    if (!old) return;
    clearTimeout(old.timeout);
    if (old.child) stop(old.child);
    if (old.result.state === "running") released(old.ai);
  }
  function stop(child: ChildProcessWithoutNullStreams) {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
      } else child.kill();
    }
  }
  function handle(a: Record<string, unknown>): Progress {
    if (!validPcAction(a)) return { state: "failed" };
    const ai = a.ai as Provider, id = a.id as string;
    const same = job && job.id === id && job.ai === ai ? job : undefined;
    if (a.action === "cancel" || a.action === "poll" || a.action === "submit") {
      if (!same) return { state: "expired" };
      if (a.action === "cancel") { discard(); return { state: "expired" }; }
      if (a.action === "submit" && same.action === "login" && same.result.paste && !same.submitted && same.child?.stdin.writable) {
        same.submitted = true;
        same.result = { state: "running" };
        same.child.stdin.write(String(a.code) + "\n");
      }
      return same.result;
    }
    if (same) return same.action === a.action ? same.result : { state: "failed" };
    if (job?.result.state === "running") return { state: "busy" };
    const j: Job = { id, ai, action: a.action as Action, result: { state: "running" } };
    job = j;
    let started: ReturnType<typeof launch>;
    try { started = launch(ai, j.action); } catch { finish(j, false); return j.result; }
    j.timeout = setTimeout(discard, 10 * 60_000);
    j.timeout.unref();
    if (started instanceof Promise) {
      //  그사이 취소됐으면 released 는 자리가 뜨기 전에 이미 불렸다. 뒤늦게 뜬 자리가 남지 않게 한 번 더 부른다. 같은 AI 로 다시 시작했으면 그 작업의 자리다.
      const late = () => { if (!(job?.ai === ai && job.result.state === "running")) released(ai); };
      started.then((child) => { if (job === j) follow(j, child); else { stop(child); late(); } }, () => { if (job === j) finish(j, false); else late(); });
    } else follow(j, started);
    return j.result;
  }
  function follow(j: Job, child: ChildProcessWithoutNullStreams) {
    const ai = j.ai;
    j.child = child;
    let output = "";
    const read = (chunk: Buffer) => {
      if (j.action !== "login" || job !== j || j.submitted || j.result.state !== "running") return;
      output = (output + String(chunk)).slice(-32768);
      const parsed = parseAiLogin(ai, output);
      const url = deviceAuthUrl(ai, parsed.url);
      if (url) j.result = { state: "running", url, code: parsed.code, paste: parsed.needsPaste };
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.stdin.on("error", () => { /* closed by the vendor */ });
    child.on("error", () => finish(j, false));
    child.once("close", (code) => {
      output = "";
      if (job !== j || j.result.state !== "running") return;
      j.child = undefined;
      j.result = { state: "running" };
      if (code !== 0) { finish(j, false); return; }
      void verify(ai, j.action, () => job === j && j.result.state === "running").then(ok => finish(j, ok), () => finish(j, false));
    });
  }
  return { handle, discard };
}


// One map per connection. No member status is ever published as a host login.
export function memberAiJobs(
  installed: () => readonly string[],
  probe: (keys: readonly string[], env: NodeJS.ProcessEnv) => Promise<{ logins: Record<string, boolean | null> }>,
  verifyInstall: (ai: Provider, current: () => boolean) => Promise<boolean>,
  launch = launchPcAction,
  root?: string,
  identity = pcAccountIdentity,
) {
  function create(member: string) {
    const homes = memberHomes(member, root);
    let cached: { until: number; result: Promise<Record<string, boolean | null>> } | undefined;
    const jobs = pcAiJobs(async (ai, action, current) => {
      cached = undefined;
      if (action === "install") return verifyInstall(ai, current);
      const logins = await status();
      if (!current()) { cached = undefined; return false; }
      return logins[ai] === (action === "login");
    }, (ai, action) => {
      if (action === "install" && installed().includes(ai)) throw new Error("already installed");
      prepareMemberHomes(homes);
      return launch(ai, action, memberAiEnv(homes));
    });
    function status(): Record<string, boolean | null> | Promise<Record<string, boolean | null>> {
      if (!fs.existsSync(homes.claudeRoot) && !fs.existsSync(homes.codexHome)) return { claude: false, codex: false };
      if (cached && cached.until > Date.now()) return cached.result;
      prepareMemberHomes(homes);
      const keys = ["claude", "codex"].filter(k => installed().includes(k));
      const result = Promise.all(keys.map(key => probe([key], memberAiEnv(homes))))
        .then(replies => Object.assign({}, ...replies.map(r => r.logins)) as Record<string, boolean | null>);
      cached = { until: Date.now() + 15_000, result };
      return result;
    }
    return { jobs, status, touched: Date.now() };
  }
  const members = new Map<string, ReturnType<typeof create>>();
  function handle(a: Record<string, unknown>) {
    if (a.action === "identity" && typeof a.member === "string" && (a.ai === "claude" || a.ai === "codex")) {
      const profiles = root ?? memberProfilesRoot();
      const homes = memberHomes(a.member, profiles);
      const dir = a.ai === "claude" ? homes.claudeRoot : homes.codexHome;
      if (!exactProfileDirectory(profiles, dir, fs, path)) return { identity: null };
      return identity(a.ai, memberAiEnv(homes), true).then(value => ({ identity: value }));
    }
    if (typeof a.member !== "string" || (a.action !== "status" && !validPcAction(a))) return { state: "failed" };
    for (const [id, entry] of members) {
      if (Date.now() - entry.touched > 12 * 60_000) { entry.jobs.discard(); members.delete(id); }
    }
    const entry = members.get(a.member) ?? create(a.member);
    members.set(a.member, entry);
    entry.touched = Date.now();
    return a.action === "status" ? entry.status() : entry.jobs.handle(a);
  }
  function discard() {
    for (const entry of members.values()) entry.jobs.discard();
    members.clear();
  }
  return { handle, discard };
}
