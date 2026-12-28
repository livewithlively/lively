// 공유 원본에 붙인 작업 폴더의 git 등록을 지키는 규칙(#6973). 까닭은 kit/cli/repo-worktree-core.mjs의 LOCK과 provablyGone에 적었다.
//  키트는 서버와 따로 배포되어 같은 규칙이 거기와 kit/setup/work.mjs에도 있다. 고칠 때는 셋을 함께 고친다.
//  노드 에이전트에도 묶이므로 노드 내장 모듈만 쓴다.
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";

export const LOCK = "lively: 다른 세션이 쓰는 작업 폴더일 수 있어 잠가 두었습니다. 지우려면 먼저 git worktree unlock <폴더> 를 실행하세요.";
/** 등록을 잠그는 git 인자. 이미 잠겨 있으면 git이 거절하므로 사람이 적은 까닭을 덮지 않는다. */
export const lockArgs = (dir: string): string[] => ["worktree", "lock", "--reason", LOCK, dir];
/** git이 지우기를 거절하면서 보여 준 까닭이 우리가 건 잠금인가. */
export const lockedByUs = (stderr: string): boolean => /\blively: /.test(stderr);

const diskOf = (p: string): number | null => { try { return statSync(p).dev; } catch { return null; } };
/** 폴더가 지워진 것이 확실한가. base(원본)를 주지 않으면 부모 폴더만 본다. 지금 만들 자리에만 그렇게 쓴다. */
export const provablyGone = (p: string, base?: string): boolean => !existsSync(p) && existsSync(dirname(p))
  && !(base !== undefined && process.platform === "linux" && diskOf(dirname(p)) === diskOf("/") && diskOf(base) !== diskOf("/"));
