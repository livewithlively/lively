// terminal/psmux-registry-sweep.ts — psmux(윈도우 노드)가 끝난 세션마다 남기는 등록 파일을 걷는다(리프). (#6728)
//
//  ── 왜 ── psmux 3.3.7 은 **모든 명령**의 시작에 `~/.psmux` 를 통째로 훑고 `.pid` 마다 짝 `.port` 가 있는지 본다(src/session.rs
//   read_tracked_registry). 그런데 세션이 강제로 끝나면 `.port`·`.key` 만 지워지고 `.pid`·`.sid` 는 남는다. 실측 2026-12-22(hammurabi):
//   `.pid` 3,930 · `.sid` 3,944 가 쌓여 훑기만 0.3~1.9초였고, 명령이 5초 상한에 걸려 사람의 지시가 버려졌다.
//  ── 무엇만 지우나 ── ① 이름이 라이블리 세션 id 꼴이고(사람의 psmux 세션·이름공간은 안 건드린다) ② 짝 `.port` 가 없고(= psmux 도
//   그 `.pid` 를 무시한다) ③ 한 시간 넘게 안 바뀐 것. 갓 뜨는 세션은 `.port` 보다 다른 파일이 먼저 보일 수 있어 ③ 이 필요하다.
//  ⚠ 노드 에이전트 번들에 실린다 — node 내장만 문다.
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SESSION_ID_RE } from "../org/auth/agent-identity.js";

export const PSMUX_LEFTOVER_MIN_AGE_MS = 60 * 60_000;

/** 걷는다. 돌려주는 값 = 지운 파일 수. 어떤 실패도 던지지 않는다. */
export async function sweepPsmuxRegistry(o: { dir?: string; now?: number } = {}): Promise<number> {
  const dir = o.dir ?? path.join(os.homedir(), ".psmux");   // psmux 도 USERPROFILE 아래를 쓴다
  const now = o.now ?? Date.now();
  let names: string[];
  try { names = await fsp.readdir(dir); } catch { return 0; }
  const live = new Set(names.filter((n) => n.endsWith(".port")).map((n) => n.slice(0, -".port".length)));
  let removed = 0;
  for (const name of names) {
    const id = /^(.+)\.(?:pid|sid)$/.exec(name)?.[1];
    if (!id || !SESSION_ID_RE.test(id) || live.has(id)) continue;
    const file = path.join(dir, name);
    try {
      if (now - (await fsp.stat(file)).mtimeMs < PSMUX_LEFTOVER_MIN_AGE_MS) continue;
      await fsp.rm(file, { force: true });
      removed++;
    } catch { /* 다음 판에 다시 */ }
  }
  return removed;
}
