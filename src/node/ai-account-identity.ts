import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseCodexAuth } from "../org/credentials/codex-auth.js";
import { CodexAppServer, stdioTransport } from "../terminal/harness-io/codex-app-server.js";
import { nodeCodexBin } from "../terminal/node-codex-bin.js";
import { LOGIN_PROBES } from "./harness-login.js";

export type IdentityProvider = "claude" | "codex";

export function accountIdentity(email: unknown, id?: unknown): string | null {
  if (typeof email === "string" && email.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) return email;
  if (typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return id;
  return null;
}

export function exactProfileDirectory(root: string, dir: string, io: typeof fs, paths: typeof path): boolean {
  try {
    const rel = paths.relative(root, dir);
    if (!rel || rel === ".." || rel.startsWith(".." + paths.sep) || paths.isAbsolute(rel)) return false;
    return io.realpathSync(dir) === paths.join(io.realpathSync(root), rel) && io.lstatSync(dir).isDirectory();
  } catch { return false; }
}

// These functions also run in the member file boundary. Only the identity leaves it.
function readJsonFile(file: string, io: typeof fs): string {
  const limit = 1024 * 1024;
  const entry = io.lstatSync(file);
  if (!entry.isFile() || entry.size > limit) return "";
  const fd = io.openSync(file, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW ?? 0) | (io.constants.O_NONBLOCK ?? 0));
  try {
    if (!io.fstatSync(fd).isFile()) return "";
    const bytes = Buffer.alloc(limit + 1);
    const length = io.readSync(fd, bytes, 0, bytes.length, 0);
    return length > limit ? "" : bytes.toString("utf8", 0, length);
  } finally { io.closeSync(fd); }
}

function claudeConfigIdentity(text: string): string | null {
  const account = JSON.parse(text)?.oauthAccount;
  return accountIdentity(account?.emailAddress, account?.accountUuid);
}

function codexFileIdentity(text: string): string | null {
  const auth = parseCodexAuth(text);
  return auth?.mode === "chatgpt" ? accountIdentity(auth.email, auth.accountId) : null;
}

export function fileAccountIdentity(ai: IdentityProvider, file: string, io: typeof fs): string | null {
  try {
    const text = readJsonFile(file, io);
    return ai === "claude" ? claudeConfigIdentity(text) : codexFileIdentity(text);
  } catch { return null; }
}

export function fileIdentitySource(codexParser: string): string {
  return [codexParser, accountIdentity, exactProfileDirectory, readJsonFile, claudeConfigIdentity, codexFileIdentity, fileAccountIdentity].join("\n");
}

const execFileAsync = promisify(execFile);

function codexAccountServer(env: NodeJS.ProcessEnv, cwd: string): CodexAppServer {
  // Ask the CLI which credential store it is using, including a system keyring.
  const bin = nodeCodexBin();
  return new CodexAppServer({
    transport: stdioTransport({ bin, env, cwd, shell: process.platform === "win32" && !bin.toLowerCase().endsWith(".exe") }),
    requestTimeoutMs: 2000,
  });
}

export async function codexAccountIdentity(server: Pick<CodexAppServer, "initialize" | "accountStorage" | "readAccount" | "close">,
  memberHome?: string): Promise<string | null> {
  try {
    const { codexHome } = await server.initialize();
    let expected: string | null = null;
    if (memberHome) {
      // Shared profiles keep OAuth in the member directory. Verify the CLI is
      // looking at that directory and using its file store before asking it.
      if (typeof codexHome !== "string" || fs.realpathSync(codexHome) !== fs.realpathSync(memberHome) || await server.accountStorage() !== "file") return null;
      expected = fileAccountIdentity("codex", path.join(memberHome, "auth.json"), fs);
      if (!expected) return null;
    }
    const { account, workspaceRouting } = await server.readAccount();
    const active = account?.type === "chatgpt" ? accountIdentity(account.email, workspaceRouting?.chatgptAccountId) : null;
    return !memberHome || active === expected ? active : null;
  } catch { return null; } finally { server.close(); }
}

export async function pcAccountIdentity(ai: IdentityProvider, env: NodeJS.ProcessEnv, memberProfile = false): Promise<string | null> {
  try {
    if (ai === "codex") {
      const home = memberProfile ? env.CODEX_HOME : undefined;
      if (memberProfile && !home) return null;
      return await codexAccountIdentity(codexAccountServer(env, home ?? os.homedir()), home);
    }
    const root = env.CLAUDE_CONFIG_DIR;
    const scoped = memberProfile && root && fs.lstatSync(root).isDirectory()
      ? fileAccountIdentity(ai, path.join(root, ".claude.json"), fs) : null;
    if (memberProfile && !scoped) return null;
    const { stdout } = await execFileAsync("claude", [...LOGIN_PROBES.claude!.args], {
      env, cwd: memberProfile ? root : os.homedir(), timeout: 5000, maxBuffer: 65536, shell: process.platform === "win32", windowsHide: true,
    });
    const start = stdout.indexOf("{"), end = stdout.lastIndexOf("}");
    const status = JSON.parse(stdout.slice(start, end + 1));
    if (status?.loggedIn !== true || status.authMethod !== "claude.ai") return null;
    const identity = accountIdentity(status.email, status.accountUuid);
    return !memberProfile || identity === scoped ? identity : null;
  } catch { return null; }
}
