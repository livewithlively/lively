// 대화를 여는 권한과 그 대화가 프로젝트에 기록을 남길 권한을 별도로 확인한다.
import { permits } from "../auth/permissions.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { getSessionState } from "../sessions/session-state.js";
import { executionSessionProject } from "./execution-session-store.js";
import { canSeeProjectRow, effectiveViewer } from "./visibility.js";

type Mode = { readOnly?: boolean; incognito?: boolean };

export function mayWriteSessionTasks(user: LivelyUser, mode: Mode): boolean {
  return !mode.readOnly && !mode.incognito && permits(user, "memory", { perm: "content", level: "write" });
}

export function assertLaunchTasks(user: LivelyUser, mode: Mode): void {
  requireTaskWrite(mayWriteSessionTasks(user, mode));
}

// 실행 행을 먼저 기록했던 구버전도 같은 소유자·소속 확인을 거친다.
// 대화의 읽기 전용 설정은 다른 화면이나 도구에서 그 대화를 지정할 때도 지킨다.
export async function sessionTaskAccess(user: LivelyUser, sid: string, readOnly = false) {
  const owner = user.userId || user.email || "";
  const state = await getSessionState(sid);
  const missing = () => new HttpError(404, "이 프로젝트에서 내 세션을 찾을 수 없습니다.");
  if (!owner || (state && state.owner !== owner)) throw missing();
  if (state?.incognito || !permits(user, "memory", { perm: "content", level: "read" })) {
    throw new HttpError(403, "이 세션에서는 프로젝트 과업을 확인할 수 없습니다.");
  }
  const binding = await executionSessionProject(sid, owner);
  const projectId = binding?.project_id ?? null;
  if (projectId && !await canSeeProjectRow(projectId, await effectiveViewer(owner))) throw missing();
  const writable = !!projectId && mayWriteSessionTasks(user, { readOnly: readOnly || state?.read_only });
  return { projectId, state, writable };
}

export function requireTaskWrite(writable: boolean): void {
  if (!writable) throw new HttpError(403, "이 세션에서는 프로젝트 과업을 변경할 수 없습니다.");
}
