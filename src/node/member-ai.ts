// Shared computers run the account CLI and user sessions against the same profile.
// The gateway supplies the authenticated member ID. Never turn a display name into a path.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function memberProfilesRoot(): string {
  return process.env.LIVELY_PROFILES_ROOT || path.join(os.homedir(), ".lively", "profiles");
}

export const MEMBER_CODEX_FILE_CONFIG = 'cli_auth_credentials_store = "file"';

function profilePaths(member: string, root = memberProfilesRoot()) {
  if (!member || typeof member !== "string" || member.length > 512) throw new Error("missing member");
  const key = createHash("sha256").update(JSON.stringify([process.env.LIVELY_GATEWAY_URL, member])).digest("hex");
  const base = path.join(root, "shared-ai", key);
  const homes = { claudeRoot: path.join(base, "claude"), codexHome: path.join(base, "codex") };
  // The old slug was lossy. Only consider an exact, unmodified member ID,
  // and never supersede a new profile (even if it is currently signed out).
  if (!process.env.LIVELY_GATEWAY_URL || member.length > 24 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(member)
      || fs.lstatSync(homes.claudeRoot, { throwIfNoEntry: false })) return { homes };
  const parent = path.join(root, member);
  const dir = path.join(parent, "claude");
  if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()
      || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { homes };
  return { homes, legacy: { dir, marker: path.join(dir, ".lively-member-key"), key } };
}

// Node-local migration only, after independently confirming ownership. Never expose
// this through a member RPC or infer ownership from login status / directory names.
export function bindVerifiedClaudeProfile(member: string, root?: string) {
  const { legacy } = profilePaths(member, root);
  if (!legacy) throw new Error("no eligible personal Claude profile");
  fs.writeFileSync(legacy.marker, legacy.key, { flag: "wx", mode: 0o600 });
}

export function memberHomes(member: string, root?: string) {
  const { homes, legacy } = profilePaths(member, root);
  if (!legacy) return homes;
  const marker = fs.lstatSync(legacy.marker, { throwIfNoEntry: false });
  if (marker?.isFile() && marker.size === legacy.key.length &&
      fs.readFileSync(legacy.marker, "utf8") === legacy.key) {
    return { ...homes, claudeRoot: legacy.dir };
  }
  return homes;
}

export function prepareMemberHomes(homes: ReturnType<typeof memberHomes>) {
  for (const dir of [homes.claudeRoot, homes.codexHome]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("invalid profile");
  }
  // Explicit file storage keeps Codex credentials inside this CODEX_HOME, including on macOS.
  try {
    fs.writeFileSync(path.join(homes.codexHome, "config.toml"), MEMBER_CODEX_FILE_CONFIG + "\n", { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
}

export function memberAiEnv(homes: ReturnType<typeof memberHomes>, source = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(PATH|HOME|USER|LOGNAME|LANG|LC_ALL|TMPDIR|TMP|TEMP|SystemRoot|ComSpec|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|ProgramData|NODE_EXTRA_CA_CERTS)$/i.test(key)) env[key] = value;
  }
  return { ...env, CLAUDE_CONFIG_DIR: homes.claudeRoot, CODEX_HOME: homes.codexHome };
}
