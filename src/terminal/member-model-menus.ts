// #5962 중앙(이 프로세스가 세션을 띄우는 자리)의 모델 목록 — 그 멤버 홈의 codex 가 받아 둔 models_cache.json(harness-models.ts 머리말).
//
//  세션이 실제로 쓰는 홈과 같은 자리를 읽는다(sessions.ts 의 codex 설정 자리와 같은 규칙): 격리면 `<MEMBER_HOME_BASE>/<osUser>` 를
//   멤버 경계 너머로(memberShOut — 왕복 0.5~1초), 아니면 이 호스트의 자리(CODEX_HOME → 홈). 노드 에이전트 안에서 불리면 그 PC 의 홈이다.
//  생성폼(config)은 자주 부르므로 멤버별로 잠깐 기억한다. 서버 검사(fresh)는 기억을 건너뛴다 — 방금 생긴 모델을 화면이 보여 줬는데
//   검사가 낡은 기억으로 거절하면 안 된다(그 읽기는 카탈로그에 없는 모델일 때만 일어난다).
import fsp from "node:fs/promises";
import { readModelMenus, type ModelMenus } from "./harness-models.js";
import { memberShOut } from "./terminal-member-fs.js";
import { MEMBER_HOME_BASE } from "./terminal-transcript.js";

const TTL_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 3_000;
const memo = new Map<string, { at: number; v: ModelMenus | null }>();

const q = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** 그 홈의 하네스별 모델 목록 — osUser 가 있으면 그 멤버 홈(중계), 없으면 이 호스트의 홈. 못 읽으면 null(카탈로그로). */
export async function memberModelMenus(osUser: string | null, o: { fresh?: boolean } = {}): Promise<ModelMenus | null> {
  const key = osUser || "";
  const hit = memo.get(key);
  if (!o.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.v;
  //  격리 멤버면 그 홈. 아니면 이 프로세스의 자리(CODEX_HOME → 홈) — 세션은 이 프로세스의 환경을 물려받고, 노드 에이전트의 보고(hello)도 같은 자리를 읽는다.
  const home = osUser ? `${MEMBER_HOME_BASE}/${osUser}` : undefined;
  const read = osUser
    ? (f: string) => memberShOut(osUser, `cat ${q(f)} 2>/dev/null || true`).then((s) => s || null)
    : (f: string) => fsp.readFile(f, "utf8").catch(() => null);
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), READ_TIMEOUT_MS); });
  const v = await Promise.race([readModelMenus(read, home).catch(() => null), timedOut]).finally(() => clearTimeout(timer));
  if (v === "timeout") return hit?.v ?? null;   // 늦으면 지난 값(없으면 카탈로그) — 기억은 갱신하지 않는다
  memo.set(key, { at: Date.now(), v });
  return v;
}
