// 세션 파일 크기 상한(RLIMIT_FSIZE)의 env — 상한은 deploy/linux/box-spawn 이 건다.
//  ⚠ 노드 번들(node/tasks.ts)도 쓴다 — DB · 정책 모듈을 import 하지 마라(scripts/node-agent-allowed-modules.json 경계).

/** 세션 판 env 이름 — sudo 를 건너야 하므로 session-env-contract 의 보존 목록에 함께 있다. 값은 GB 정수. */
export const SESSION_MAX_FILE_ENV = "LIVELY_SESSION_MAX_FILE_GB";

/** 정책 값(GB) → tmux `-e` 인자. 0 · 음수 · 정수가 아니면 싣지 않는다(box-spawn 은 env 가 없으면 상한을 걸지 않는다). */
export function sessionMaxFileEnvArgs(gb: number | null | undefined): string[] {
  return typeof gb === "number" && Number.isInteger(gb) && gb > 0 ? ["-e", `${SESSION_MAX_FILE_ENV}=${gb}`] : [];
}
