// 작업 컨테이너를 다루는 조각 — 매니지드 서버(launch.ts)와 내 컴퓨터의 격리 실행(node/guest-job.ts #6707)이 함께 쓴다.
//  노드 에이전트의 번들에도 들어가므로 DB · 구성원 · 정책을 모른다. 그것이 필요한 일은 launch.ts 에 둔다.
import { logger } from "../log.js";
import type { SessionEnsureRequest } from "../terminal/session-tmux.js";
import { JOB_SESSION_ID_RE } from "./plan.js";
import { BOOT_SOURCE, JOB_BOOT_ENV, JOB_ID_ENV, TMUX_ARG_MAX } from "./runner.js";
import type { AgentJobRow } from "./store.js";

/**
 * (순수) 판 명령 tmux argv — 부트 비밀은 env(-e)로 한 번만 넘긴다. 부트가 브로커 인자 상한을 넘으면 던진다(판이 아예 안 뜬다).
 *  판 명령 꼬리(`<box-spawn> --cwd <작업 폴더> <명령>`)는 사람 세션의 session-tmux.sessionPaneArgv 와 같은 꼴이다 — launch.test 가 둘을 맞대 본다.
 */
export function jobTmuxArgv(o: { sessionId: string; jobId: number; bootSecret: string; cwd: string; tz: string; slug: string; locale: string; boxSpawn: string }): string[] {
  if (BOOT_SOURCE.length > TMUX_ARG_MAX) throw new Error(`판 부트가 tmux 인자 상한(${TMUX_ARG_MAX})을 넘는다: ${BOOT_SOURCE.length}`);
  return [
    "new-session", "-d", "-s", o.sessionId, "-x", "200", "-y", "50",
    "-e", `LANG=${o.locale}`, "-e", `LC_CTYPE=${o.locale}`, "-e", `LC_ALL=${o.locale}`,
    "-e", `TZ=${o.tz}`,
    "-e", `LVLY_TENANT_SLUG=${o.slug}`,
    //  기계 세션 표식 — 혹시 도는 훅이 있으면 사람 세션 일(프로젝트 자동 생성·이름짓기)을 하지 않게(session-kind.ts). 하네스 훅은 끈다(runner.claudeJobArgv).
    "-e", "LIVELY_SESSION_KIND=task",
    "-e", `${JOB_ID_ENV}=${o.jobId}`,
    "-e", `${JOB_BOOT_ENV}=${o.bootSecret}`,
    o.boxSpawn, "--cwd", o.cwd, "node", "-e", BOOT_SOURCE,
  ];
}

/**
 * (순수) 브로커 확보 요청(`/lvly/session/ensure` 본문) — 사람 세션(createSession)과 같은 꼴에 작업 컨테이너의 몫만 얹는다.
 *  · 프로젝트 폴더에서 도는 앱 작업이면 그 앱 폴더를 `<작업 폴더>/.lively/apps/<앱>` 에 붙인다(#4684 와 같은 길). 앱 폴더가 작업 폴더면 붙일 것이 없다.
 *  · `fresh` 를 싣지 않는다 — 그 필드는 «같은 id 복원 전용»(#4694)이고, 작업 세션 id 는 무작위 꼬리가 붙어 늘 처음 보는 id 다.
 *  · 홈 없는 작업(#4891)은 `homeless: true` — 계정은 전용 계정이어야 한다(브로커가 다시 본다).
 */
export function jobEnsureRequest(
  job: Pick<AgentJobRow, "session_id" | "cwd" | "app_id" | "project_id" | "homeless">,
  o: { osUser: string; memMb: number; memRequestMb: number },
): SessionEnsureRequest {
  const apps = job.app_id && job.project_id != null ? [job.app_id] : undefined;
  return {
    sessionId: job.session_id ?? "", osUser: o.osUser, cwd: job.cwd, memMb: o.memMb, memRequestMb: o.memRequestMb, tmux: "inside",
    ...(apps ? { apps } : {}),
    ...(job.homeless === true ? { homeless: true } : {}),
  };
}

/**
 * (순수) 홈 없는 확보를 요청했는데 브로커가 «홈 없이 만들었다»(`homeless: true`)고 답하지 않았으면 사유, 아니면 null (#4891).
 *  이 칸을 모르는 옛 브로커는 요청의 homeless 를 무시하고 멤버 홈 자리를 붙인다 — 그 컨테이너에는 판을 띄우지 않는다.
 */
export function homelessEnsureMismatch(requested: boolean, made: Record<string, unknown>): string | null {
  return requested && made.homeless !== true ? `브로커가 홈 없는 작업 컨테이너를 모른다(${String(made.container ?? "?")})` : null;
}

/** 실패 문장에서 비밀을 가린다 — tmux 실행 실패는 명령줄을 통째로 싣는다(execFile 의 «Command failed: …»). */
export function redactSecret(msg: string, secret: string): string {
  return secret ? String(msg).split(secret).join("***") : String(msg);
}

type TmuxRun = (args: string[]) => Promise<unknown>;
type GoneCheck = (err: unknown) => boolean;

/**
 * 작업 컨테이너를 걷는다 — kill-session 한 번(브로커 #4696 이 그 결과를 «끝났다» 신호로 받아 안이 비면 곧바로 철거한다).
 *  · `job-<id>-<8hex>` 꼴이 아니면 **보내지 않고 던진다** — 사람 세션(`box-`)을 끄는 길이 여기로 열리지 않게 하는 마지막 자리다.
 *  · 이미 없다는 **확답**(`can't find session` — 판이 먼저 빠져 tmux 가 끝났다)만 «걷힘» 으로 삼킨다.
 *  · 그 밖(중계 시간 초과 · 브로커 오류 · 목록을 못 봄)은 던진다 — 못 걷은 것을 «걷었다» 로 적으면 하네스가 구독으로 계속 돌고
 *    아무도 다시 걷지 않는다(격리 리뷰 blocking). 부르는 쪽(service.reapJob)이 다음 감시에 다시 걷는다.
 *  run·gone 은 시험이 바꿔 끼우는 자리다(기본은 tmux 중계와 그 확답 판정).
 */
export async function killJobContainer(sessionId: string, run?: TmuxRun, gone?: GoneCheck): Promise<void> {
  if (!JOB_SESSION_ID_RE.test(sessionId)) throw new Error(`작업 세션 id 꼴이 아니다 — 걷지 않는다: ${JSON.stringify(String(sessionId).slice(0, 80))}`);
  const t = run && gone ? null : await import("../terminal/tmux-exec.js");
  try {
    await (run ?? t!.tmux)(["kill-session", "-t", sessionId]);
  } catch (e) {
    if ((gone ?? ((err: unknown) => t!.isSessionGoneError(err)))(e)) {
      logger.debug?.({ session: sessionId }, "작업 컨테이너 kill-session — 이미 끝났다(확답)");
      return;
    }
    throw e;
  }
}
