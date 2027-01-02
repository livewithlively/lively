// 비밀값(#6811)의 규칙 — DB 를 안 타는 순수 함수다. 저장소 · 서버 입구 · 입력칸(asks)이 같은 판정을 쓴다.
//
// 비밀값이란: 사람이 이름과 값을 한 번 저장하면 그 사람이 여는 모든 샌드박스 세션(매니지드 중앙 · 내 컴퓨터의 격리 실행)에 환경변수나
//  파일로 들어가는 것. 도구마다 로그인을 따로 옮기지 않으려고 있다(깃허브만 전용 길이 있다 — git-credential-lease.ts).
//
// ⚠ 이 모듈은 노드 에이전트 번들에도 실린다(org/delivery/liv-secret.ts 가 쓴다). 아무것도 import 하지 않는다.

export type SessionSecretType = "env" | "file";

/** 한 사람이 저장하는 수의 상한. 세션을 띄울 때마다 모두 받아 가므로 끝없이 늘지 않게 한다. */
export const SESSION_SECRET_LIMIT = 50;
/** 값의 상한(글자). 환경변수는 실행하는 모든 명령에 따라붙어서 작게 잡는다. 파일은 서비스 계정 열쇠(JSON)나 인증서 묶음이 들어간다. 앞뒤 빈칸과 빈 줄은 저장할 때 잘린다(member-secret-store). */
export const SESSION_SECRET_MAX: Readonly<Record<SessionSecretType, number>> = { env: 8192, file: 65536 };

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * 세션이나 셸이 스스로 정하는 이름. 바꾸면 세션이 제 도구를 못 찾거나 엉뚱한 코드가 먼저 돈다.
 *  대소문자를 가리지 않고 본다 — `path` 도 zsh 에서는 PATH 다.
 */
const OWNED_NAMES: ReadonlySet<string> = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "OLDPWD", "TERM", "TZ", "LANG", "LANGUAGE", "TMPDIR", "IFS", "ENV", "SHLVL",
  "SHELLOPTS", "PROMPT_COMMAND", "PS4", "ZDOTDIR", "NODE_OPTIONS", "NODE_PATH", "PYTHONSTARTUP", "PYTHONPATH", "PERL5OPT", "RUBYOPT",
  "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_HOME", "CODEX_SQLITE_HOME", "OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT",
  //  셸이 스스로 세거나 잠가 둔 것. 넣으면 셸이 멈추거나 값이 전해지지 않는다.
  "OPTIND", "UID", "EUID", "PPID", "GROUPS", "RANDOM", "SRANDOM", "SECONDS", "LINENO", "HISTCMD", "DIRSTACK", "FUNCNAME", "PIPESTATUS",
  "EPOCHSECONDS", "EPOCHREALTIME", "_",
]);
const OWNED_PREFIX = /^(LC_|LD_|DYLD_|BASH|TMUX|LIVELY_|LVLY_)/;

/**
 * AI 도구(claude · codex)가 로그인 대신 쓰는 이름. 저장은 되지만 세션에 저절로 넣지 않는다 — 넣으면 AI 도구가 그 사람의 구독이 아니라
 *  이 키로 돌고(요금이 따로 나간다), 주소를 바꾸는 이름이면 대화가 다른 서버로 간다. `lively env -- 명령` 으로 부른 명령에는 들어간다.
 */
const AI_NAMES: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY",
]);

/** 이름의 모양인가. 막는 이름은 나중에 늘 수 있어서, 이미 저장된 것을 다룰 때는 이것만 본다. */
export const isSessionSecretName = (name: unknown): name is string => typeof name === "string" && NAME_RE.test(name);

/** 저장할 수 있는 이름인가 — 안 되면 사람에게 보일 까닭 한 줄, 되면 null. */
export function sessionSecretNameProblem(name: unknown): string | null {
  if (!isSessionSecretName(name)) return "이름은 영문, 숫자, 밑줄(_)로 64자까지이고 숫자로 시작하지 않습니다";
  const upper = name.toUpperCase();
  return OWNED_NAMES.has(upper) || OWNED_PREFIX.test(upper) ? `세션이 쓰는 이름이라 저장할 수 없습니다(${name})` : null;
}

/** 이 이름의 값을 세션에 저절로 넣나. 저장한 뒤에 막은 이름도 넣지 않는다 — 세션이 못 뜬다. */
export const sessionSecretAuto = (name: string): boolean => !AI_NAMES.has(name.toUpperCase()) && !sessionSecretNameProblem(name);

/** 저장할 수 있는 값인가 — 안 되면 까닭 한 줄(값은 싣지 않는다), 되면 null. */
export function sessionSecretValueProblem(type: SessionSecretType, value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return "값이 비어 있습니다";
  if (value.includes("\0")) return "값에 쓸 수 없는 글자(NUL)가 있습니다";
  return value.length > SESSION_SECRET_MAX[type] ? `값이 너무 깁니다(${SESSION_SECRET_MAX[type].toLocaleString("en-US")}자까지)` : null;
}

/** 비었으면 환경변수다. 모르는 종류는 null. */
export const sessionSecretType = (raw: unknown): SessionSecretType | null =>
  raw === undefined || raw === null || raw === "" || raw === "env" ? "env" : raw === "file" ? "file" : null;
