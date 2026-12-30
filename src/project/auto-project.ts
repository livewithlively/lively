// 첫 지시 훅(project-auto-bind)이 만드는 프로젝트를 **만들면서 그 세션에 붙인다**.
//  훅은 제한시간이 짧아 응답을 못 받고 끊을 수 있다. 만들기와 붙이기가 두 요청이면 그때 아무 세션도 안 붙은 프로젝트가 남는다.
import { perTenantState } from "../org/tenant-context.js";

export interface AutoProjectDeps<P extends { id: number }> {
  /** 이 세션이 지금 붙어 있는 프로젝트(없으면 null). */
  current(): Promise<P | null>;
  create(): Promise<P>;
  bind(projectId: number): Promise<unknown>;
  remove(projectId: number): Promise<unknown>;
}
export interface AutoProjectResult<P> { project: P; bound: boolean; created: boolean }

const inflights = perTenantState(() => new Map<string, Promise<AutoProjectResult<{ id: number }>>>());   // 구성원 id 는 워크스페이스마다 겹친다

/** key 는 (소유자 · 세션)을 가르는 값이다. 비면 붙이지 않고 만들기만 한다. 같은 key 의 겹친 호출은 앞의 결과를 함께 받는다. */
export async function createAutoProject<P extends { id: number }>(
  key: string | null | undefined, deps: AutoProjectDeps<P>,
): Promise<AutoProjectResult<P>> {
  if (!key) return { project: await deps.create(), bound: false, created: true };
  const inflight = inflights();
  const running = inflight.get(key) as Promise<AutoProjectResult<P>> | undefined;
  if (running) return { ...(await running), created: false };
  const work = createAndBind(deps);
  inflight.set(key, work);
  try { return await work; } finally { inflight.delete(key); }
}

async function createAndBind<P extends { id: number }>(deps: AutoProjectDeps<P>): Promise<AutoProjectResult<P>> {
  const existing = await deps.current();
  if (existing) return { project: existing, bound: true, created: false };
  const project = await deps.create();
  try { await deps.bind(project.id); }
  catch (e) {
    //  붙이기는 소속을 먼저 커밋하고 뒷일(노드 적용 · 캐시)을 한다. 뒷일만 실패했으면 이미 붙은 프로젝트라 지우면 안 된다.
    const now = await deps.current().catch(() => undefined);
    if (now === undefined) return { project, bound: false, created: true };   // 모르면 남기고, 부른 쪽이 붙이기를 다시 부르게 한다
    if (now?.id === project.id) return { project, bound: true, created: true };
    await deps.remove(project.id).catch(() => { /* 원래 오류를 그대로 돌려준다 */ });
    throw e;
  }
  return { project, bound: true, created: true };
}
