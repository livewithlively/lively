// 구성원 홈에서 직접 수집에 필요한 접근 자격만 빌린다. 자료 정리용 비밀이나 게이트웨이 공용 홈은 읽지 않는다.
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { execTopology } from "../exec-topology.js";
import { HttpError } from "../http-error.js";
import { jwtPayload } from "../org/credentials/codex-auth.js";
import { loginFileOf } from "../org/collect/direct/login.js";
import type { CollectProvider } from "../org/collect/run-provider.js";
import { dropLoginSession, loginShQuote, spawnAtLoginSeat } from "./ai-login-run.js";
import { tenantSlug } from "./catalog.js";
import { claudeSessionAccessToken, LEASE_SEAT_KEY, refreshLoginScript, sessionLeaseRefreshing } from "./session-login-lease.js";
import { memberSlug, osUsername } from "./terminal-isolation.js";
import { memberNodeJson } from "./terminal-member-fs.js";

const LOGIN_MAX = 64 * 1024;   // lvly-cloud collect 프로필 자격 한 칸 상한
const REFRESH_TIMEOUT_MS = 150_000;
const CODEX_LOCK_WAIT_SEC = 5;
const CODEX_RPC_TIMEOUT_MS = 12_000;
const CODEX_REFRESH_TIMEOUT_MS = CODEX_LOCK_WAIT_SEC * 1000 + CODEX_RPC_TIMEOUT_MS + 4000;
/** (#6533) 매니지드의 코덱스 갱신 자리 — Claude 갱신(`lease-claude`) · 앱 확인(`ac-codex`) · 대화형 로그인(`codex`) 자리와 섞지 않는다. */
const CODEX_LEASE_SEAT_KEY = "lease-codex";
/** 매니지드의 갱신 요청 하나의 상한 — 막 띄운 컨테이너에서 코덱스가 처음 뜨는 시간을 넉넉히 본다. */
const CODEX_SEAT_RPC_TIMEOUT_MS = 45_000;

// 파일을 통째로 중계하지 않는다. Linux에서는 디렉터리 fd를 붙잡아 두어 검사 뒤 링크로 교체돼도 따라가지 않는다.
const ACCESS_FILE_JS = String.raw`
const fs = require("node:fs"), path = require("node:path");
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const max = ${LOGIN_MAX};
const str = (value) => typeof value === "string" && value.trim() ? value : undefined;
const at = (fd, dir) => process.platform === "linux" ? "/proc/self/fd/" + fd : dir;

function readAuth(home, provider, ownerOnly = false) {
  const opened = [];
  const open = (file, flags) => {
    const fd = fs.openSync(file, flags | O_RDONLY | O_NOFOLLOW);
    opened.push(fd);
    if (ownerOnly && fs.fstatSync(fd).uid !== process.getuid()) throw new Error();
    return fd;
  };
  try {
    if (fs.realpathSync(home) !== home) throw new Error();
    const claude = provider === "claude";
    const homeFd = open(home, O_DIRECTORY);
    const config = path.join(at(homeFd, home), claude ? ".claude" : ".codex");
    const configFd = open(config, O_DIRECTORY);
    const file = path.join(at(configFd, config), claude ? ".credentials.json" : "auth.json");
    const fd = open(file, O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > max) throw new Error();
    const buf = Buffer.alloc(st.size + 1);
    let read = 0;
    while (read < buf.length) {
      const got = fs.readSync(fd, buf, read, buf.length - read, null);
      if (!got) break;
      read += got;
    }
    if (read !== st.size) throw new Error();
    return JSON.parse(buf.toString("utf8", 0, read));
  } catch { return null; }
  finally { for (const fd of opened.reverse()) fs.closeSync(fd); }
}

function accessOnly(raw, provider) {
  if (provider === "claude") {
    const o = raw?.claudeAiOauth;
    if (str(o?.accessToken)) return { claudeAiOauth: {
      accessToken: o.accessToken, expiresAt: Number.isFinite(o.expiresAt) ? o.expiresAt : undefined,
      scopes: Array.isArray(o.scopes) ? o.scopes.filter(str) : [],
      subscriptionType: str(o.subscriptionType), rateLimitTier: str(o.rateLimitTier),
    } };
  } else if (raw?.auth_mode === "chatgpt" && str(raw.tokens?.access_token) && str(raw.tokens?.id_token)) {
    const t = raw.tokens;
    return { auth_mode: "chatgpt", tokens: {
      access_token: t.access_token, id_token: t.id_token, account_id: str(t.account_id),
    } };
  }
  return null;
}

function respond(run) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", async () => {
    let access = null;
    try { access = await run(JSON.parse(input)); } catch { /* 예외에 자격이나 계정 응답이 들어갈 수 있다. */ }
    process.stdout.write(JSON.stringify(access));
  });
}
`;
const READ_ACCESS_JS = ACCESS_FILE_JS + `
respond(({ home, provider }) => accessOnly(readAuth(home, provider), provider));
`;

// 계정 응답과 진단은 멤버 프로세스 안에서만 처리한다. 공식 RPC는 모델 턴 없이 인증만 갱신한다.
// https://learn.chatgpt.com/docs/app-server#auth-endpoints
const REFRESH_CODEX_JS = ACCESS_FILE_JS + String.raw`
const { spawn, spawnSync } = require("node:child_process");

function refresh(home, lock, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn("codex", ["-c", 'cli_auth_credentials_store="file"', "app-server"], {
      cwd: home, detached: true, stdio: ["pipe", "pipe", "ignore", lock],
      env: {
        HOME: home, CODEX_HOME: path.join(home, ".codex"), PATH: process.env.PATH,
        LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LIVELY_OFF: "1", LIVELY_HOOKS_OFF: "1",
      },
    });
    let stopping = false, refreshed = false, killTimer, expected = 1, pending = "";
    const signal = (name) => {
      if (child.pid) try { process.kill(-child.pid, name); } catch { /* 이미 닫혔다. */ }
    };
    const stop = (ok) => {
      if (stopping) return;
      stopping = true;
      refreshed = ok;
      child.stdin.end();
      if (!ok) signal("SIGTERM");
      killTimer = setTimeout(() => {
        signal("SIGKILL");
        child.stdout.destroy();
      }, 750);
    };
    const cancel = () => stop(false);
    const timer = setTimeout(cancel, timeoutMs);
    process.once("SIGTERM", cancel);
    process.once("SIGINT", cancel);
    child.once("error", cancel);
    child.stdin.on("error", cancel);
    child.stdout.on("error", cancel);
    child.once("close", () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      process.off("SIGTERM", cancel);
      process.off("SIGINT", cancel);
      resolve(refreshed);
    });
    const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
    child.once("spawn", () => {
      if (!stopping) send({ method: "initialize", id: 1, params: { clientInfo: { name: "lively", title: "Lively", version: "1" } } });
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (stopping) return;
      pending += chunk;
      for (let nl; !stopping && (nl = pending.indexOf("\n")) >= 0;) {
        if (nl > max) return stop(false);
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        if (r?.id !== expected || r.method) continue;
        if (r.error != null || !r.result || typeof r.result !== "object") return stop(false);
        if (expected === 2) return stop(r.result.account?.type === "chatgpt");
        expected = 2;
        send({ method: "initialized" });
        send({ method: "account/read", id: 2, params: { refreshToken: true } });
      }
      if (pending.length > max) stop(false);
    });
  });
}

function claim(token, key) {
  const parts = token?.split(".");
  if (parts?.length !== 3) return undefined;
  try { return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))?.[key]; }
  catch { return undefined; }
}
function expiry(access) {
  const seconds = claim(access?.tokens.access_token, "exp");
  return typeof seconds === "number" && Number.isFinite(seconds * 1000) ? seconds * 1000 : null;
}

respond(async ({ home, minimumExpiry, rpcTimeoutMs }) => {
  if (process.env.HOME !== home || fs.realpathSync(home) !== home
      || fs.statSync(home).uid !== process.getuid() || !Number.isFinite(minimumExpiry)) return null;
  const { O_RDWR, O_CREAT } = fs.constants;
  const lock = fs.openSync(path.join(home, ".lively-direct-codex-refresh.lock"), O_RDWR | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    const st = fs.fstatSync(lock);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o077)) return null;
    // flock가 상속된 fd를 잠근다. fd를 닫을 때 풀리므로 중단된 프로세스의 잠금 파일도 다시 사용할 수 있다.
    const locked = spawnSync("flock", ["-x", "-w", "${CODEX_LOCK_WAIT_SEC}", "3"], {
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "ignore", "ignore", lock], timeout: ${CODEX_LOCK_WAIT_SEC * 1000 + 1000},
    });
    if (locked.status !== 0) return null;
    const original = readAuth(home, "chatgpt", true);
    const before = accessOnly(original, "chatgpt");
    const beforeExpiry = expiry(before);
    if (!before || beforeExpiry === null) return null;
    if (beforeExpiry > minimumExpiry) return before;
    if (!str(original.tokens?.refresh_token) || !await refresh(home, lock, rpcTimeoutMs)) return null;
    const after = accessOnly(readAuth(home, "chatgpt", true), "chatgpt");
    const afterExpiry = expiry(after);
    if (!after || afterExpiry === null || afterExpiry <= minimumExpiry
        || after.tokens.account_id !== before.tokens.account_id
        || claim(after.tokens.id_token, "sub") !== claim(before.tokens.id_token, "sub")) return null;
    return after;
  } finally { fs.closeSync(lock); }
});
`;

type Access = {
  claudeAiOauth?: { expiresAt?: number };
  auth_mode?: string;
  tokens?: { access_token?: string; account_id?: string };
};

/**
 * (#6533 · 순수) 매니지드에서 그 사람 자리의 코덱스가 스스로 로그인을 갱신하게 하는 셸. 갱신은 로컬과 같은 스크립트(REFRESH_CODEX_JS — 잠금 ·
 *  만료 확인 · 계정이 그대로인지)가 한다. **자격은 출력으로 내보내지 않는다**(버린다) — 갱신됐는지는 로그인 파일을 종전 읽기 통로로 다시 읽어 판정한다.
 *  세션에 주입된 인증 환경변수는 물려주지 않는다.
 */
export function codexSeatRefreshScript(home: string, minimumExpiry: number, rpcTimeoutMs = CODEX_SEAT_RPC_TIMEOUT_MS): string {
  const input = JSON.stringify({ home, minimumExpiry, rpcTimeoutMs });
  return [
    `export HOME=${loginShQuote(home)}`,
    "command -v node >/dev/null 2>&1 && command -v codex >/dev/null 2>&1 || { echo '@@nocli'; exit 0; }",
    `printf '%s' ${loginShQuote(input)} | env -i HOME="$HOME" PATH="$PATH" node -e ${loginShQuote(REFRESH_CODEX_JS)} >/dev/null 2>&1`,
    'echo "@@exit $?"',
  ].join("\n");
}

/**
 * (#6533) 로그인 탓일 수 있는 거절. closeRefusedStart 가 이것으로 «로그인 끊김» 을 정한다(담당 건강 · «다시 로그인» 알림).
 *  · absent    — 쓸 로그인이 없다(없음 · 다른 방식). 다시 로그인해야만 풀린다.
 *  · unrenewed — 이미 끝난 로그인인데 갱신해도 그대로다. 갱신 자격이 끊긴 것과 인증 서버의 잠깐 장애가 여기서는 같아 보여, **이어서 두 번째일 때만** 끊김이다.
 *  홈을 못 읽음 · 갱신 자리를 못 얻음 · 남은 시간이 모자람 · 그 사이 바뀐 계정은 넣지 않는다 — 다음 판에 풀릴 수 있다.
 */
export class DirectCollectLoginError extends HttpError {
  constructor(message: string, readonly kind: "absent" | "unrenewed") { super(409, message); }
}

/** (순수) 갱신 셸의 출력 → 끝까지 돌았나. 자리를 못 얻음 · 도구 없음(@@nocli) · 시간 상한(timeout 의 124)은 돌지 못한 것이다 — 로그인 탓이라 하지 않는다. */
export function seatRefreshRan(out: unknown): boolean {
  const m = typeof out === "string" ? /^@@exit (\d+)\s*$/m.exec(out) : null;
  return !!m && m[1] !== "124";
}

export interface DirectCollectLoginDeps {
  read: typeof memberNodeJson;
  /**
   * (#6533) 매니지드의 읽기 — 그 사람 홈이 게이트웨이 호스트에 없어 구성원 중계(runAtLoginSeatSh)로 같은 스크립트를 돌린다.
   *  자료 정리의 로그인 빌리기(session-login-lease)와 같은 통로다. 없으면 read 를 쓴다(시험).
   */
  readSeat?: typeof memberNodeJson;
  mayBorrow(memberId: string, managed: boolean): Promise<boolean>;
  /** 돌려주는 값 = 갱신이 끝까지 돌았나(seatRefreshRan). 갱신됐는지는 로그인 파일을 다시 읽어 판정한다. */
  refresh(user: LivelyUser, osUser: string, home: string): Promise<boolean | void>;
  /** (#6533) 매니지드의 ChatGPT 로그인 갱신 — 그 사람 자리의 코덱스가 한다. 돌려주는 값은 refresh 와 같다. 없으면 갱신하지 않는다. */
  refreshCodexSeat?(user: LivelyUser, osUser: string, home: string, minimumExpiry: number): Promise<boolean | void>;
  now(): number;
}

async function refreshOwnerLogin(user: LivelyUser, osUser: string, home: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // 실제 홈의 설정과 갱신 잠금을 쓰고, 게이트웨이·세션에 주입된 인증 환경변수를 물려주지 않는다.
    const script = `env -i PATH="$PATH" sh -c ${loginShQuote(refreshLoginScript(home))}`;
    return seatRefreshRan(await Promise.race([
      spawnAtLoginSeat(user, osUser, LEASE_SEAT_KEY, script),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, REFRESH_TIMEOUT_MS); }),
    ]));
  } finally {
    clearTimeout(timer);
    await dropLoginSession(user, LEASE_SEAT_KEY).catch(() => undefined);
  }
}

/** 그 사람 자리(세션 컨테이너)에서 코덱스 갱신 스크립트를 돌리고 자리를 치운다. key — 겹쳐도 서로의 자리를 치우지 않게 쓰임마다 이름을 가른다. */
export async function refreshCodexAtSeat(user: LivelyUser, osUser: string, script: string, key: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return seatRefreshRan(await Promise.race([
      spawnAtLoginSeat(user, osUser, key, script),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, REFRESH_TIMEOUT_MS); }),
    ]));
  } finally {
    clearTimeout(timer);
    await dropLoginSession(user, key).catch(() => undefined);
  }
}

/**
 * (#6533) 구성원 중계로 node 스크립트를 돌려 JSON 을 받는다 — memberNodeJson 과 같은 계약(입력은 표준 입력 JSON · 출력은 JSON 한 줄).
 *  node 가 없는 자리면 null(빌릴 로그인이 없는 것으로 접힌다 — 파일을 통째로 읽는 길로 물러나지 않는다).
 */
export async function seatNodeJson<T>(osUser: string, js: string, input: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  const { runAtLoginSeatSh } = await import("./ai-login-run.js");
  const script = `command -v node >/dev/null 2>&1 || { echo null; exit 0; }\nprintf '%s' ${loginShQuote(JSON.stringify(input))} | node -e ${loginShQuote(js)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      runAtLoginSeatSh(osUser, script),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("member seat node: 시간 초과")), opts.timeoutMs ?? 15_000); }),
    ]);
    return JSON.parse(out.trim() || "null") as T;
  } finally { clearTimeout(timer); }
}

const defaults: DirectCollectLoginDeps = {
  read: memberNodeJson,
  readSeat: seatNodeJson,
  async mayBorrow(id, managed) {
    //  (#6533) 매니지드도 같은 판정으로 빌린다 — 활성 사람 구성원이고, 그 사람 홈에 대응하는 구성원이 하나뿐일 때만.
    const { getMember, workspacePersonIds } = await import("../org/store/members.js");
    const member = await getMember(id);
    if (member?.kind !== "human" || member.state !== "active") return false;
    // OS 계정 이름은 24자로 줄어든다. 실제 구성원 둘이 같은 홈에 대응하면 그 홈의 소유자를 확정할 수 없다.
    const slug = memberSlug(id);
    return ![...await workspacePersonIds({ managed })].some((other) => other !== id && memberSlug(other) === slug);
  },
  refresh: refreshOwnerLogin,
  refreshCodexSeat: (user, osUser, home, minimumExpiry) => refreshCodexAtSeat(user, osUser, codexSeatRefreshScript(home, minimumExpiry), CODEX_LEASE_SEAT_KEY),
  now: Date.now,
};

function codexExpiresAt(raw: Access): number | null {
  const exp = jwtPayload(raw.tokens?.access_token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp * 1000) ? exp * 1000 : null;
}

const codexRelogin = (managed: boolean): string => managed
  ? "ChatGPT 로그인이 없거나 곧 끝납니다. 라이블리 [가져오기]의 AI 계정에서 ChatGPT에 다시 로그인해 주세요"
  : "수집을 실행하는 컴퓨터의 코덱스에서 챗지피티 계정에 다시 로그인해 주세요";

export async function borrowDirectCollectLogin(
  user: LivelyUser, seat: { osUser: string; home: string; managed: boolean },
  provider: CollectProvider, requiredMs: number, d: DirectCollectLoginDeps = defaults,
): Promise<Buffer> {
  const member = user.userId;
  //  판정을 못 한 것(DB 가 잠깐 막힘)은 «안 된다» 가 아니다 — 로그인이 없다고 읽으면 도는 실행을 끝내고 빌려준 것을 거둔다(#6745).
  const may = await d.mayBorrow(member, seat.managed).catch(() => null);
  if (may === null) throw new HttpError(503, "구성원 AI 로그인을 지금 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요");
  if (!member || seat.osUser !== osUsername(memberSlug(member)) || !path.isAbsolute(seat.home)
    || path.basename(seat.home) !== seat.osUser || !may) {
    throw new HttpError(403, "직접 수집에 쓸 구성원 전용 로그인 홈을 확인하지 못했습니다");
  }
  // lease-claude를 쓰는 자료 정리와 같은 키를 써서 갱신을 겹치지 않게 한다.
  const key = `${tenantSlug() ?? ""}|${member}`;
  const readAt = seat.managed ? (d.readSeat ?? d.read) : d.read;
  let unread = false;   // 그 사람 홈에 묻지 못했다(중계 실패 · 시간 초과) — «로그인이 없다»(스크립트가 null 로 답한다)와 가른다
  const read = async (): Promise<Access | null> =>
    readAt<Access | null>(seat.osUser, READ_ACCESS_JS, { home: seat.home, provider }, { timeoutMs: seat.managed ? 20_000 : 10_000 })
      .then((v) => { unread = false; return v; }, () => { unread = true; return null; });
  /** 쓸 로그인이 없다 — kind 가 없으면 다음 판이 다시 볼 것이다. 홈을 못 읽었으면 로그인 탓이 아니다. */
  const refuse = (message: string, kind: DirectCollectLoginError["kind"] | null): HttpError => unread
    ? new HttpError(503, "구성원 AI 로그인을 지금 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요")
    : kind ? new DirectCollectLoginError(message, kind) : new HttpError(409, message);
  let ran = false;      // 갱신이 끝까지 돌았나 — 돌지 못했으면 만료를 로그인 탓이라 하지 않는다
  const needsRefresh = (raw: Access): boolean => {
    const exp = raw.claudeAiOauth?.expiresAt;
    return typeof exp !== "number" || !Number.isFinite(exp) || exp <= d.now() + requiredMs;
  };
  let raw = await read();
  if (provider === "claude" && raw && needsRefresh(raw) && !sessionLeaseRefreshing(key)) {
    await claudeSessionAccessToken(member, {
      now: d.now,
      read: async () => JSON.stringify(await read()),
      refresh: async () => {
        const latest = await read();
        if (latest && needsRefresh(latest) && !sessionLeaseRefreshing(key)) {
          ran = await d.refresh(user, seat.osUser, seat.home).catch(() => false) === true;
        }
      },
    }, key);
    raw = await read();
  }
  if (provider === "chatgpt") {
    if (raw?.auth_mode !== "chatgpt") throw refuse(codexRelogin(seat.managed), "absent");
    const exp = codexExpiresAt(raw);
    if (exp !== null && exp <= d.now() + requiredMs) {
      const account = raw.tokens?.account_id;
      const minimumExpiry = d.now() + requiredMs;
      if (seat.managed) {
        if (!d.refreshCodexSeat) throw refuse(codexRelogin(true), exp <= d.now() ? "unrenewed" : null);
        ran = await d.refreshCodexSeat(user, seat.osUser, seat.home, minimumExpiry).catch(() => false) === true;
        raw = await read();
      } else {
        const t = execTopology();
        if (t.sessionHost !== "local" || t.storage !== "colocated" || t.isolation !== "os-user" || t.hooks.sessionEnsure || process.env.LIVELY_CODE_ROOT) {
          throw refuse(codexRelogin(false), exp <= d.now() ? "unrenewed" : null);
        }
        raw = await d.read<Access | null>(seat.osUser, REFRESH_CODEX_JS, {
          home: seat.home, minimumExpiry, rpcTimeoutMs: CODEX_RPC_TIMEOUT_MS,
        }, { timeoutMs: CODEX_REFRESH_TIMEOUT_MS }).then((v) => { ran = true; return v; }, () => null);
      }
      const renewed = raw?.auth_mode === "chatgpt" ? codexExpiresAt(raw) : null;
      //  갱신 사이에 다른 계정으로 바뀐 로그인은 쓰지 않는다 — 이 판은 앞의 계정을 보고 시작했다.
      if (renewed === null || renewed <= d.now() + requiredMs || raw?.tokens?.account_id !== account) {
        throw refuse(codexRelogin(seat.managed), ran && (renewed ?? exp) <= d.now() ? "unrenewed" : null);
      }
    }
  }
  const file = loginFileOf(provider, raw, d.now());
  if (!raw || !file) {
    throw refuse(provider === "chatgpt" ? codexRelogin(seat.managed) : "직접 수집에 필요한 구성원 AI 로그인을 찾지 못했습니다", "absent");
  }
  if (file.expired || (provider === "claude" && needsRefresh(raw))) {
    throw refuse("구성원 AI 로그인의 남은 시간이 수집 실행에 부족합니다", file.expired && ran ? "unrenewed" : null);
  }
  const login = Buffer.from(file.text, "utf8");
  if (login.length <= LOGIN_MAX) return login;
  login.fill(0);
  throw new HttpError(409, "구성원 AI 로그인 파일이 수집 실행의 크기 상한을 넘었습니다");
}
