// 세션이 뜰 자리의 모델 목록 — 아는 것을 주고(knownMenu), 모르거나 오래됐으면 그 자리의 도구에게 묻는다(askModelMenu). #5962 · #6830
//
//  codex 는 서버에서 받은 목록을 홈의 models_cache.json 에 둔다(harness-models.ts 머리말). 세션이 실제로 쓰는 홈과 같은 자리를 읽는다(sessions.ts 의
//   codex 설정 자리와 같은 규칙): 격리면 `<MEMBER_HOME_BASE>/<osUser>` 를 멤버 경계 너머로(memberShOut — 왕복 0.5~1초), 여럿이 쓰는 컴퓨터면 그 사람의
//   codex 홈, 아니면 이 프로세스의 자리(CODEX_HOME → 홈). 노드 에이전트 안에서 불리면 그 PC 다.
//  다른 도구는 그런 파일이 없다. 물어 들은 것을 기억한다.
//  기억 규칙(지난 값을 바로 주며 갱신 · 읽기 하나만 · timeout 뒤 지난 값)은 harness-models makeMenuMemo — 거기서 시험한다.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { MODEL_LIST, modelNames, splitModel } from "../node/model-line.js";
import { cleanModelMenu, codexModelsCacheFile, makeMenuMemo, menuIsFresh, parseCodexModelsCache, readModelMenus, type ModelMenu, type ModelMenus } from "./harness-models.js";
import { nodeCodexBin } from "./node-codex-bin.js";
import { memberShOut } from "./terminal-member-fs.js";
import { MEMBER_HOME_BASE } from "./terminal-transcript.js";
import { resolveWinLaunchArgv, winLaunchFs } from "./win-launch.js";
import { perTenantState } from "../org/tenant-context.js";

const q = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
const readLocal = (f: string): Promise<string | null> => fsp.readFile(f, "utf8").catch(() => null);

const menus = perTenantState(() => makeMenuMemo((osUser) => {   // 격리 계정 이름은 워크스페이스마다 겹친다
  //  격리 멤버면 그 홈. 아니면 이 프로세스의 자리 — 세션은 이 프로세스의 환경을 물려받고, 노드 에이전트의 보고(hello)도 같은 자리를 읽는다.
  const read = osUser ? (f: string) => memberShOut(osUser, `cat ${q(f)} 2>/dev/null || true`).then((s) => s || null) : readLocal;
  return readModelMenus(read, osUser ? `${MEMBER_HOME_BASE}/${osUser}` : undefined);
}));
const told = perTenantState(() => new Map<string, ModelMenus>());
/** 그 자리의 도구에게 물어 들은 목록(codex 말고). */
export const toldMenus = (osUser?: string | null): ModelMenus => told().get(osUser || "") ?? {};

/** 그 홈의 하네스별 모델 목록 — osUser 가 있으면 그 멤버 홈(중계), 없으면 이 프로세스의 자리. 모르면 null(카탈로그로). */
export async function memberModelMenus(osUser: string | null, o: Parameters<ReturnType<typeof makeMenuMemo>>[1] = {}): Promise<ModelMenus | null> {
  const all = { ...toldMenus(osUser), ...await menus()(osUser || "", o) };
  return Object.keys(all).length ? all : null;
}

/** 세션이 뜰 자리. 다 비었으면 이 프로세스의 자리다. */
export interface ModelSeat {
  osUser?: string | null;
  /** 매니지드는 도구가 세션 컨테이너 안에만 있다 — 물으려면 그 세션이 서 있어야 한다. */
  sessionId?: string;
  /** 여럿이 쓰는 컴퓨터에서 그 사람의 환경(node/member-ai memberAiEnv). 비면 이 프로세스의 것이다. */
  env?: NodeJS.ProcessEnv;
}

/** 도구에게 물어 알 수 있나. 아니면 적힌 이름을 그대로 쓴다. */
export const canAskModels = (harness: string): boolean => Object.hasOwn(MODEL_LIST, harness);

/** 그 자리에서 이미 아는 목록 — 모르면 null. 구성원의 자리는 왕복이 있어 기억한 것을 준다. 기억이 오래됐거나 want 가 거기 없으면 다시 읽는다(방금 생긴 모델일 수 있다). */
export async function knownMenu(harness: string, seat: ModelSeat, want: string): Promise<ModelMenu | null> {
  if (harness !== "codex") return toldMenus(seat.osUser)[harness] ?? null;
  if (!seat.osUser) return parseCodexModelsCache(await readLocal(codexModelsCacheFile(undefined, seat.env)));   // 이 프로세스가 바로 읽는다 — 기억하면 그새 없어진 모델로 뜬다
  const has = (m: ModelMenu): boolean => !want || m.models.some((n) => n === want || splitModel(n).line === want);
  const known = await memberModelMenus(seat.osUser, { fresh: (m) => !m?.codex || !menuIsFresh(m.codex) || !has(m.codex) }).catch(() => null);
  return known?.codex ?? null;
}

const ASK_SEC = 10;   // 사람이 기다린다. codex 0.9초 · grok 0.6초 · antigravity 4.3초(실측)
/** 중계가 멈추면 안쪽 상한은 소용이 없다 — 이만큼만 기다린다. */
const giveUp = (p: Promise<string>): Promise<string> => { let t: NodeJS.Timeout; return Promise.race([p, new Promise<string>((ok) => { t = setTimeout(ok, (ASK_SEC + 5) * 1000, ""); })]).catch(() => "").finally(() => clearTimeout(t)); };
/** 이 프로세스의 자리에서 도구를 띄워 답을 받는다. 실패는 빈 글이다. */
const ask = (argv: string[], env: NodeJS.ProcessEnv): Promise<string> => new Promise((resolve) => {
  const [bin, ...args] = process.platform === "win32" ? resolveWinLaunchArgv(argv, env, winLaunchFs) : argv;
  const child = execFile(bin!, args, { env, timeout: ASK_SEC * 1000, killSignal: "SIGKILL", maxBuffer: 1 << 26, windowsHide: true }, (e, out) => resolve(e ? "" : out));
  child.stdin?.on("error", () => undefined).end();   // 열어 두면 antigravity 가 끝나지 않는다
});

/**
 * 그 자리의 도구에게 지금 쓸 수 있는 모델을 묻는다. 답을 못 들으면 null.
 *  codex 는 답보다 파일을 믿는다: 서버에 닿으면 목록 파일을 새로 쓰지만, 닿지 못하면(로그인이 끊겼을 때도) 종료 코드 0 으로 프로그램에 든 목록을 답한다.
 *  거기에는 없어진 gpt-5.6-sol 이 남아 있다(실측 2026-12-30, 0.180.0). 그 답은 받아 둔 파일이 없을 때만 쓴다.
 */
export async function askModelMenu(h: { key: string; bin: string }, { osUser, sessionId, env = process.env }: ModelSeat = {}): Promise<ModelMenu | null> {
  if (!canAskModels(h.key)) return null;
  const args = MODEL_LIST[h.key]!, codex = h.key === "codex", home = osUser ? `${MEMBER_HOME_BASE}/${osUser}` : undefined, file = codexModelsCacheFile(home, env);
  const out = home   // HOME 을 적는 까닭은 profiles.ts runAtSeat 머리말
    ? await giveUp(memberShOut({ osUser: osUser!, sessionId }, `HOME=${q(home)} timeout -k 2 ${ASK_SEC} ${h.bin} ${args.join(" ")} </dev/null 2>/dev/null${codex ? `; printf '\\f'; cat ${q(file)} 2>/dev/null || true` : ""}`))
    : await ask([codex ? nodeCodexBin() : h.bin, ...args], env);
  if (codex) {
    const [said, kept] = home ? out.split("\f") : [out, await readLocal(file)], own = parseCodexModelsCache(said);
    return parseCodexModelsCache(kept) ?? (own && { ...own, builtin: true });
  }
  const menu = cleanModelMenu({ models: modelNames(out) }, Infinity);   // opencode 는 연결한 회사마다 수백 개를 답할 수 있다
  if (!menu) return null;
  const now = { ...menu, at: Date.now() };
  told().set(osUser || "", { ...toldMenus(osUser), [h.key]: now });
  return now;
}

/** 그 자리의 목록 — 아는 것이 없거나 오래됐으면 묻는다. 물어도 답이 없으면 아는 것이라도 준다. */
export async function menuAtSeat(h: { key: string; bin: string }, seat: ModelSeat, want: string): Promise<ModelMenu | null> {
  const known = await knownMenu(h.key, seat, want);
  return menuIsFresh(known) ? known : await askModelMenu(h, seat) ?? known;
}

/** 새 격리에 빌려주는 계정의 목록이다. 전용 홈이 없으면 서버의 공용 홈으로 대신하지 않는다. */
export async function lentCodexMenu(memberId: string) {
  const { memberSlug, resolveMemberOsUser } = await import("./terminal-isolation.js");
  const osUser = await resolveMemberOsUser(memberSlug(memberId)).catch(() => null);
  return osUser ? (await memberModelMenus(osUser))?.codex ?? null : null;
}
