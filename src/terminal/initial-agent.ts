// 새 세션의 담당은 첫 프롬프트를 보내기 전에 고정한다. 노드에는 권한 판정을 맡기지 않는다.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { itemsPool } from "../db/client.js";
import { sessionAgentWhyNot, forgetSessionAgentSection } from "../v6/record/session-agent.js";
import type { CreateInput } from "./catalog.js";
import { logger } from "../log.js";

/** 필드를 생략한 기존 요청은 원래 경로를 쓴다. 잘못 지정한 담당을 묵살하면 다른 에이전트가 일을 받게 된다. */
export function initialAgentKey(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || !raw.trim() || raw.trim().length > 40 || /[\x00-\x1f]/.test(raw)) {
    throw new HttpError(400, "담당 에이전트를 다시 선택해 주세요.");
  }
  return raw.trim();
}

export function checkAgentSession(user: LivelyUser, input: CreateInput): void {
  if (!input.agentKey) return;
  if (!user.userId || user.appId || user.appServer || user.toolCeiling != null) throw new HttpError(403, "대화를 여는 구성원만 담당을 선택할 수 있습니다.");
  // 앱이 연 대화에도 담당을 정한다. 도구 상한은 앱의 자격이 정하므로 담당에 따라 달라지지 않는다.
  if (input.kind !== (input.appId ? "app" : "human") || input.loginFor || input.reuseId || input.resume || input.incognito || input.harness === "shell") {
    throw new HttpError(400, "담당 에이전트는 라이블리를 사용하는 새 대화에서 선택할 수 있습니다.");
  }
}

interface AgentOpening {
  reserve(session: string, member: string, key: string, harness: string, node: string | null): Promise<void>;
  release(session: string, member: string, key: string): Promise<void>;
  whyNot(key: string, member: string): Promise<string | null>;
}
const opening: AgentOpening = {
  whyNot: sessionAgentWhyNot,
  async reserve(id, member, key, harness, node) {
    // 그러고 나서 실행 세션이 프로젝트에 묶이면 같은 행의 판이 한 번 더 오른다.
    const row = await dataStores.agents(itemsPool).query(
      `WITH fresh AS (
        INSERT INTO execution_session(id,owner,harness,managed_node_id,desired_revision)
        VALUES ($1,$2,COALESCE(NULLIF($4,''),'unknown'),$5,1)
        ON CONFLICT (tenant_id,id) DO NOTHING RETURNING id
      )
      INSERT INTO org_session_agent(session_id,member_id,agent_key)
        SELECT id,$2,$3 FROM fresh RETURNING session_id`, [id, member, key, harness, node]);
    if (!row.rowCount) throw new HttpError(409, "이미 사용 중인 세션입니다. 새 대화를 다시 열어 주세요.");
  },
  async release(id, member, key) {
    await dataStores.agents(itemsPool).query(
      `WITH dropped AS (
        UPDATE org_session_agent SET detached_at = now()
        WHERE session_id=$1 AND member_id=$2 AND agent_key=$3 AND detached_at IS NULL RETURNING session_id
      )
      DELETE FROM execution_session WHERE id IN (SELECT session_id FROM dropped) AND owner=$2
        AND desired_project_id IS NULL AND desired_revision=1 AND applied_revision=0`, [id, member, key]);
    forgetSessionAgentSection(id, member);
  },
};

/** 발급받은 세션 번호와 담당을 함께 예약한다. 되돌릴 때에도 이 요청이 만든 연결만 정리한다. */
export async function withInitialAgent<T extends { id: string }>(
  input: CreateInput, member: string, node: string | null, launch: () => Promise<T>,
  stop: (id: string) => Promise<unknown>, deps: AgentOpening = opening,
): Promise<T> {
  const key = input.agentKey;
  if (!key) return launch();
  const pre = input.preissued;
  if (!pre?.id || !pre.hookToken || !(pre.mcpToken || input.appId)) throw new HttpError(503, "대화를 여는 구성원의 신원을 확인하지 못했습니다.");
  const why = await deps.whyNot(key, member);
  if (why) throw new HttpError(403, "선택한 에이전트에게 지금 대화를 맡길 수 없습니다.");
  await deps.reserve(pre.id, member, key, input.harness, node);
  try {
    const session = await launch();
    if (session.id !== pre.id) {
      await stop(session.id);
      throw new HttpError(409, "세션 번호가 바뀌어 담당을 연결하지 못했습니다. 실행 컴퓨터를 업데이트해 주세요.");
    }
    return session;
  } catch (error) {
    await deps.release(pre.id, member, key).catch(() => logger.warn({ id: pre.id }, "시작하지 못한 세션의 담당 연결을 정리하지 못했습니다."));
    throw error;
  }
}
