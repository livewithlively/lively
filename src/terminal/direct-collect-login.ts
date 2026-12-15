// 구성원 홈에서 직접 수집에 필요한 접근 자격만 빌린다. 자료 정리용 비밀이나 게이트웨이 공용 홈은 읽지 않는다.
import path from "node:path";
import type { LivelyUser } from "../context.js";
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

// 파일을 통째로 중계하지 않는다. Linux에서는 디렉터리 fd를 붙잡아 두어 검사 뒤 링크로 교체돼도 따라가지 않는다.
const READ_ACCESS_JS = String.raw`
const fs = require("node:fs"), path = require("node:path");
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const max = ${LOGIN_MAX};
const str = (value) => typeof value === "string" && value.trim() ? value : undefined;
const at = (fd, dir) => process.platform === "linux" ? "/proc/self/fd/" + fd : dir;
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const opened = [];
  const open = (file, flags) => {
    const fd = fs.openSync(file, flags | O_RDONLY | O_NOFOLLOW);
    opened.push(fd);
    return fd;
  };
  let access = null;
  try {
    const { home, provider } = JSON.parse(input);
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
    const raw = JSON.parse(buf.toString("utf8", 0, read));
    if (claude) {
      const o = raw?.claudeAiOauth;
      if (str(o?.accessToken)) access = { claudeAiOauth: {
        accessToken: o.accessToken, expiresAt: Number.isFinite(o.expiresAt) ? o.expiresAt : undefined,
        scopes: Array.isArray(o.scopes) ? o.scopes.filter(str) : [],
        subscriptionType: str(o.subscriptionType), rateLimitTier: str(o.rateLimitTier),
      } };
    } else if (raw?.auth_mode === "chatgpt" && str(raw.tokens?.access_token) && str(raw.tokens?.id_token)) {
      const t = raw.tokens;
      access = { auth_mode: "chatgpt", tokens: {
        access_token: t.access_token, id_token: t.id_token, account_id: str(t.account_id),
      } };
    }
  } catch { /* 자격 파일, 예외 본문, 원문을 출력하지 않는다. */ }
  finally { for (const fd of opened.reverse()) fs.closeSync(fd); }
  process.stdout.write(JSON.stringify(access));
});
`;

type Access = {
  claudeAiOauth?: { expiresAt?: number };
  auth_mode?: string;
  tokens?: { access_token?: string };
};

export interface DirectCollectLoginDeps {
  read: typeof memberNodeJson;
  mayBorrow(memberId: string, managed: boolean): Promise<boolean>;
  refresh(user: LivelyUser, osUser: string, home: string): Promise<void>;
  now(): number;
}

async function refreshOwnerLogin(user: LivelyUser, osUser: string, home: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // 실제 홈의 설정과 갱신 잠금을 쓰고, 게이트웨이·세션에 주입된 인증 환경변수를 물려주지 않는다.
    const script = `env -i PATH="$PATH" sh -c ${loginShQuote(refreshLoginScript(home))}`;
    await Promise.race([
      spawnAtLoginSeat(user, osUser, LEASE_SEAT_KEY, script),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, REFRESH_TIMEOUT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
    await dropLoginSession(user, LEASE_SEAT_KEY).catch(() => undefined);
  }
}

const defaults: DirectCollectLoginDeps = {
  read: memberNodeJson,
  async mayBorrow(id, managed) {
    const { getMember, workspacePersonIds } = await import("../org/store/members.js");
    const member = await getMember(id);
    if (member?.kind !== "human" || member.state !== "active") return false;
    // OS 계정 이름은 24자로 줄어든다. 실제 구성원 둘이 같은 홈에 대응하면 그 홈의 소유자를 확정할 수 없다.
    const slug = memberSlug(id);
    return ![...await workspacePersonIds({ managed })].some((other) => other !== id && memberSlug(other) === slug);
  },
  refresh: refreshOwnerLogin,
  now: Date.now,
};

function codexExpiresAt(raw: Access): number | null {
  const exp = jwtPayload(raw.tokens?.access_token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp * 1000) ? exp * 1000 : null;
}

export async function borrowDirectCollectLogin(
  user: LivelyUser, seat: { osUser: string; home: string; managed: boolean },
  provider: CollectProvider, requiredMs: number, d: DirectCollectLoginDeps = defaults,
): Promise<Buffer> {
  const member = user.userId;
  if (!member || seat.osUser !== osUsername(memberSlug(member)) || !path.isAbsolute(seat.home)
    || path.basename(seat.home) !== seat.osUser || !(await d.mayBorrow(member, seat.managed).catch(() => false))) {
    throw new HttpError(403, "직접 수집에 쓸 구성원 전용 로그인 홈을 확인하지 못했습니다");
  }
  // lease-claude를 쓰는 자료 정리와 같은 키를 써서 갱신을 겹치지 않게 한다.
  const key = `${tenantSlug() ?? ""}|${member}`;
  const read = async (): Promise<Access | null> =>
    d.read<Access | null>(seat.osUser, READ_ACCESS_JS, { home: seat.home, provider }, { timeoutMs: 10_000 }).catch(() => null);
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
          await d.refresh(user, seat.osUser, seat.home).catch(() => undefined);
        }
      },
    }, key);
    raw = await read();
  }
  const file = loginFileOf(provider, raw, d.now());
  if (!raw || !file || (provider === "chatgpt" && raw.auth_mode !== "chatgpt")) {
    throw new HttpError(409, "직접 수집에 필요한 구성원 AI 로그인을 찾지 못했습니다");
  }
  const expiresAt = provider === "chatgpt" ? codexExpiresAt(raw) : null;
  if (file.expired || (provider === "claude" ? needsRefresh(raw) : expiresAt != null && expiresAt <= d.now() + requiredMs)) {
    throw new HttpError(409, "구성원 AI 로그인의 남은 시간이 수집 실행에 부족합니다");
  }
  const login = Buffer.from(file.text, "utf8");
  if (login.length <= LOGIN_MAX) return login;
  login.fill(0);
  throw new HttpError(409, "구성원 AI 로그인 파일이 수집 실행의 크기 상한을 넘었습니다");
}
