// Shared computers run the account CLI and user sessions against the same profile.
// The gateway supplies the authenticated member ID. Never turn a display name into a path.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function memberHomes(member: string, root = process.env.LIVELY_PROFILES_ROOT || path.join(os.homedir(), ".lively", "profiles")) {
  if (!member || typeof member !== "string" || member.length > 512) throw new Error("missing member");
  const key = createHash("sha256").update(JSON.stringify([process.env.LIVELY_GATEWAY_URL, member])).digest("hex");
  const base = path.join(root, "shared-ai", key);
  return { claudeRoot: path.join(base, "claude"), codexHome: path.join(base, "codex") };
}

export function prepareMemberHomes(homes: ReturnType<typeof memberHomes>) {
  for (const dir of [homes.claudeRoot, homes.codexHome]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("invalid profile");
  }
  // Explicit file storage keeps Codex credentials inside this CODEX_HOME, including on macOS.
  try {
    fs.writeFileSync(path.join(homes.codexHome, "config.toml"), 'cli_auth_credentials_store = "file"\n', { flag: "wx", mode: 0o600 });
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
