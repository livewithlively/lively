// 내 컴퓨터의 격리 실행에서 에이전트의 작업을 돌린다 (#6707 · 상민 2026-12-23 «에이전트가 실행되는 작업 컨테이너는 샌드박스에서»).
//  격리 실행 안은 중앙 노드와 같은 모양이다: 같은 브로커 · 같은 세션 이미지 · localhost:8080 이 워크스페이스로 이어진다. 그래서 중앙의 작업 컨테이너를 그대로 띄운다.
//  사람의 홈을 붙이지 않고(전용 계정 · 빈 홈) 에이전트의 폴더에서 돈다. 보통 노드의 판(job-pane.ts)은 그 사람의 계정으로 돌지만, 여기서는 그 사람의 파일도 로그인도 보이지 않는다.
//  앱은 도는 컨테이너가 있으면 가상 머신을 끄지 않는다. 작업이 끝나면 판이 빠지고 브로커가 컨테이너를 걷는다.
import { HOMELESS_OS_USER, agentFolder } from "../agent-jobs/plan.js";
import { homelessEnsureMismatch, jobEnsureRequest, jobTmuxArgv, killJobContainer, redactSecret } from "../agent-jobs/job-container.js";
import { orgTimezone } from "../org/timezone.js";
import { PANE_LOCALE, tenantSlug } from "../terminal/catalog.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, type SessionEnsureRequest } from "../terminal/session-tmux.js";
import { BOX_SPAWN } from "../terminal/terminal-isolation.js";
import { tmux } from "../terminal/tmux-exec.js";
import { checkJobPane, type JobPaneInput } from "./job-pane.js";

export interface GuestJobDeps {
  slug: string | null; tz(): Promise<string>;
  ensure(slug: string, req: SessionEnsureRequest): Promise<Record<string, unknown>>;
  tmux(args: string[]): Promise<unknown>;
}
const live = (): GuestJobDeps => ({ slug: tenantSlug(), tz: orgTimezone, tmux,
  ensure: async (slug, req) => ({ ...await ensureSessionContainerViaRelay(sessionEnsureArgv(slug), req) }) });

/** 띄운다. 메모리는 정하지 않는다(0) — 이 컴퓨터의 크기에 맞춘 브로커의 기본값을 쓴다(세션과 같다). */
export async function spawnGuestJob(i: Pick<JobPaneInput, "jobId" | "sessionId" | "boot" | "agentKey" | "conversation">, d: GuestJobDeps = live()): Promise<{ sessionId: string; dir: string }> {
  const { conversation } = checkJobPane(i), dir = agentFolder(i.agentKey, conversation);
  if (!d.slug) throw new Error("격리 실행이 워크스페이스에 붙지 않았습니다");
  const made = await d.ensure(d.slug, jobEnsureRequest({ session_id: i.sessionId, cwd: dir, app_id: null, project_id: null, homeless: true }, { osUser: HOMELESS_OS_USER, memMb: 0, memRequestMb: 0 }));
  const skew = homelessEnsureMismatch(true, made);   // 이 칸을 모르는 옛 브로커는 사람의 홈을 붙인다. 거기에는 띄우지 않는다
  if (skew) throw new Error(skew);
  try { await d.tmux(jobTmuxArgv({ sessionId: i.sessionId, jobId: i.jobId, bootSecret: i.boot, cwd: dir, tz: await d.tz(), slug: d.slug, locale: PANE_LOCALE, boxSpawn: BOX_SPAWN })); }
  catch (e) { throw new Error(redactSecret((e as Error)?.message ?? String(e), i.boot).slice(0, 400)); }
  return { sessionId: i.sessionId, dir };
}
/** 걷는다. 이미 끝났으면 조용히. */
export async function stopGuestJob(sessionId: string): Promise<{ ok: true }> { await killJobContainer(sessionId); return { ok: true }; }
