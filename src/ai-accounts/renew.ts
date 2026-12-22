// 더한 ChatGPT 로그인의 갱신(#6745) — 자격 저장소에만 있는 로그인이라 갱신할 홈이 없다. 주인의 자리에 이 로그인만의 폴더를 잠깐 두고, 제공사의 공식 도구(Codex)가 거기서 갱신하게 한 뒤 되가져온다.
//  · 갱신 토큰은 한 번 쓰면 바뀐다 — 두 곳이 같은 것을 쓰면 로그인이 통째로 끊긴다. 그래서 이 로그인 하나를 잠그고, 잠근 뒤에 저장소를 다시 읽는다.
//  · 토큰은 명령줄에 싣지 않는다(파일은 표준 입력으로 쓴다). 폴더는 되든 안 되든 치운다.
//  · Claude 의 더한 로그인은 오래가는 토큰(claude setup-token)이라 갱신하지 않는다.
import { Writable } from "node:stream";
import type { LivelyUser } from "../context.js";
import { logger } from "../log.js";
import { parseCodexAuth } from "../org/credentials/codex-auth.js";
import { codexSeatRefreshScript } from "../terminal/direct-collect-login.js";

/** 다른 프로세스가 같은 로그인을 갱신하는 동안 기다리는 시간 — 그 뒤에는 «곧 된다» 로 답한다. */
export const RENEW_LOCK_WAIT_MS = 60_000;
export interface RenewSeat {
  home: string;
  mkdir(dir: string): Promise<void>;
  /** 표준 입력으로 쓴다(0600). */
  write(file: string, text: string): Promise<void>;
  /** 갱신 스크립트를 돌린다. 돌려주는 값 = 끝까지 돌았나(갱신됐는지는 파일을 다시 읽어 안다). */
  run(script: string): Promise<boolean>;
  read(file: string): Promise<string>;
  remove(dir: string): Promise<void>;
}
export interface RenewDeps {
  /** 이 로그인 하나를 잠근다. 시간 안에 못 잡으면 null. */
  lock(tag: string, waitMs: number): Promise<(() => Promise<void>) | null>;
  stored(tag: string): Promise<string | null>;
  save(tag: string, auth: string): Promise<void>;
  /** 주인의 자리. 구성원마다 홈이 따로 없는 배포면 null. */
  seat(owner: string): Promise<RenewSeat | null>;
  now(): number;
}

/** 이만큼 쓸 수 있는 로그인을 돌려준다. null = 다시 로그인해야 한다. 잠깐 막힌 것은 던진다. */
export async function renewChatgpt(tag: string, owner: string, needMs: number, d: RenewDeps = live): Promise<{ value: string; until: number } | null> {
  const release = await d.lock(tag, RENEW_LOCK_WAIT_MS);
  if (!release) throw new Error("다른 곳에서 이 로그인을 갱신하고 있습니다");
  try {
    const cur = await d.stored(tag), before = cur ? parseCodexAuth(cur) : null;
    if (!cur || !before) return null;
    if ((before.accessExp ?? 0) > d.now() + needMs) return { value: cur, until: before.accessExp! };   // 기다리는 사이 다른 곳이 갱신했다
    const seat = await d.seat(owner);
    if (!seat) return null;
    const dir = `${seat.home}/.lively-ai-login/${tag}`, codexHome = `${dir}/.codex`, file = `${codexHome}/auth.json`;
    try {
      await seat.mkdir(codexHome);
      await seat.write(file, cur);
      const ran = await seat.run(codexSeatRefreshScript(dir, d.now() + needMs)), text = (await seat.read(file)).trim(), after = parseCodexAuth(text), same = !!after && after.accountId === before.accountId;
      //  바뀌었으면 남은 시간이 모자라도 저장한다 — 앞의 갱신 토큰은 이미 쓰여 다시 통하지 않는다.
      if (same && text !== cur) await d.save(tag, text);
      if (same && (after!.accessExp ?? 0) > d.now() + needMs) return { value: text, until: after!.accessExp! };
      if (!ran) throw new Error("ChatGPT 로그인을 갱신하지 못했습니다");
      return null;
    } finally { await seat.remove(dir).catch((e) => logger.warn({ tag, err: (e as Error)?.message }, "[ai-accounts] 갱신에 쓴 폴더를 치우지 못했다")); }
  } finally { await release(); }
}

const live: RenewDeps = {
  now: () => Date.now(),
  async lock(tag, waitMs) {
    const [{ acquireSlotLock, slotLockKey }, { memberOwner }] = await Promise.all([import("../org/credentials/oauth-refresh-lock.js"), import("../org/credentials/member-secret-store.js")]);
    return acquireSlotLock(slotLockKey({ owner: memberOwner(tag), kind: "codex_auth_json", scope_key: "" }), waitMs);
  },
  async stored(tag) {
    const { getMemberSecret, memberOwner } = await import("../org/credentials/member-secret-store.js");
    return (await getMemberSecret(memberOwner(tag), "codex_auth_json", ""))?.secret?.trim() || null;
  },
  async save(tag, auth) {
    const { getMemberSecretPublic, memberOwner, setMemberSecret } = await import("../org/credentials/member-secret-store.js");
    const cur = await getMemberSecretPublic(memberOwner(tag), "codex_auth_json", "");   // 이름과 로그인한 때(issued_at)는 그대로 둔다 — 저장은 셋을 통째로 바꾼다
    await setMemberSecret(memberOwner(tag), "codex_auth_json", "", { secret: auth, label: cur?.label ?? null, meta: { ...(cur?.meta ?? {}), renewed_at: new Date().toISOString() } }, "ai-accounts");
  },
  async seat(owner) {
    const [{ memberSlug, resolveMemberOsUser }, { loginHomeOf }, { managedDirectCollection }, { refreshCodexAtSeat, seatRefreshRan }, fs] = await Promise.all([
      import("../terminal/terminal-isolation.js"), import("../terminal/ai-login-run.js"), import("../terminal/direct-collect-seat.js"), import("../terminal/direct-collect-login.js"), import("../terminal/terminal-member-fs.js")]);
    const osUser = await resolveMemberOsUser(memberSlug(owner));
    if (!osUser) return null;
    const user = { userId: owner, email: "", scopes: [], projects: [] } as unknown as LivelyUser;
    return {
      home: loginHomeOf(osUser), mkdir: (dir) => fs.memberMkdir(osUser, dir), write: (file, text) => fs.memberWriteSecretFile(osUser, file, text), remove: (dir) => fs.memberRm(osUser, dir),
      run: (script) => (managedDirectCollection() ? refreshCodexAtSeat(user, osUser, script, "lease-codex-extra") : fs.memberShOut(osUser, script).then(seatRefreshRan, () => false)),
      async read(file) {
        const parts: Buffer[] = [];
        await fs.memberReadTo(osUser, file, new Writable({ write(chunk, _enc, done) { parts.push(Buffer.from(chunk)); done(); } }));
        return Buffer.concat(parts).toString("utf8");
      },
    };
  },
};
