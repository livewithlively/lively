// #7034. 신원은 요청을 인증한 구성원으로 정한다. 부분 수정도 저장된 대상을 함께 검사한다.
import { HttpError } from "../http-error.js";

interface ConnectionPatch {
  config?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  enabled?: boolean;
  preset_key?: string;
  output_mode?: string;
  output_config?: unknown;
  sync_interval_sec?: number;
}

function connectionOwner(config: unknown): string | null {
  const value = String((config as Record<string, unknown> | undefined)?.token_source ?? "").trim();
  return value.startsWith("member:") ? value.slice("member:".length).trim() : null;
}

export function requireConnectionOwner(member: string, patch: ConnectionPatch, previous: unknown): void {
  if (!member) throw new HttpError(401, "로그인이 필요합니다.");
  const owner = connectionOwner(patch.config);
  const previousOwner = connectionOwner(previous);
  const changesTarget = patch.enabled === true || patch.config !== undefined || patch.secrets !== undefined ||
    patch.preset_key !== undefined || patch.output_mode !== undefined || patch.output_config !== undefined ||
    patch.sync_interval_sec !== undefined;
  if ((owner !== null && owner !== member) || (previousOwner !== null && previousOwner !== member && changesTarget)) {
    throw new HttpError(403, "개인 계정으로 가져올 자료와 연결 설정은 그 계정을 연결한 구성원만 바꿀 수 있습니다.");
  }
}

type Job = { action?: string; params?: Record<string, unknown> | null; created_by?: string | null };

async function scheduleOwner(ref: string): Promise<string | null> {
  const { getManagedSession, managedAccount } = await import("../sessions/managed-sessions.js");
  const managed = await getManagedSession(ref);
  if (managed) return managedAccount(managed);
  return (await import("../apps/session-apps.js")).sessionOwnerStrict(ref);
}

export async function requireScheduleOwner(
  member: string, job: Job, lookup: (ref: string) => Promise<string | null> = scheduleOwner,
): Promise<void> {
  if (!member) throw new HttpError(401, "로그인이 필요합니다.");
  const requested = typeof job.params?.requester === "string" ? job.params.requester.trim() : "";
  const owner = requested || (job.action === "agent_headless" ? job.created_by : null);
  if (owner && owner !== member) throw new HttpError(403, "정기 작업은 본인의 실행 계정으로 설정해 주세요.");
  if (job.action === "agent_inject" || job.params?.session != null) {
    const session = String(job.params?.session ?? "");
    if (!session.trim() || await lookup(session) !== member) {
      throw new HttpError(403, "정기 작업에서 메시지를 보낼 세션은 본인이 소유한 세션으로 선택해 주세요.");
    }
  }
}
