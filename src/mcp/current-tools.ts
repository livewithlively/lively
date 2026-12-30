// 기본 도구의 현재 상태를 목록·세션 설정·이미 열린 연결에서 같이 본다.
// 실행 토큰의 자료 범위와 사람 확인은 각 도구를 호출할 때 별도로 다시 판정한다.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { listBuiltinOverrides } from "../org/store/tools.js";
import { forbiddenToolsFor } from "../org/store/harness-rules.js";
import { APP_ONLY_TOOLS, RUN_ONLY_TOOLS } from "../agent-runtime/contract.js";
import { gatedOffToolNames, withToolsOff } from "./mcp-surface.js";
import { namesTool } from "./tool-names.js";

export function boundSession(user: LivelyUser, claimed: string | null | undefined): string | undefined {
  const bound = user.sessionCredential?.sessionId;
  if (bound && claimed && bound !== claimed) {
    throw new HttpError(403,"이 자격을 발급한 대화에서 호출해 주세요.",{body:{code:"session_mismatch"}});
  }
  return bound ?? claimed ?? undefined;
}

export async function currentOverrides(user?: LivelyUser, listing = false): Promise<ReadonlyMap<string,boolean>> {
  // 초기 연결 자체는 목록 설정을 읽지 못하더라도 열 수 있다. 실행과 연결 재사용 때의 검사는 생략하지 않는다.
  const [overrides, gated, forbidden, move] = await Promise.all([
    listBuiltinOverrides().catch(e => { if (!listing) throw e; return new Map<string,boolean>(); }),
    gatedOffToolNames(),forbiddenToolsFor(user).catch(e => { if (!listing) throw e; return []; }),
    import("../agent-runtime/transfer-control.js").then(m=>m.transferEnabled()),
  ]);
  // 확인 절차가 있는 일부 기본 도구는 초기값으로만 꺼져 있다. 관리자의 명시적 해제는 유지한다.
  if (user?.run && user.toolCeiling?.some(name=>overrides.get(name)===false)) {
    const { offUntilConfirmed } = await import("../v6/record/member-tools.js");
    const defaults = await offUntilConfirmed();
    for (const name of user.toolCeiling) if (defaults.has(name)) overrides.set(name,true);
  }
  if (!move) gated.add("session_move");
  if (!user?.run) for (const name of RUN_ONLY_TOOLS) gated.add(name);
  if (!user?.appId) for (const name of APP_ONLY_TOOLS) gated.add(name);
  for (const name of forbidden) gated.add(name);
  return withToolsOff(overrides,gated) ?? overrides;
}

export async function currentTools(user: LivelyUser, surface: "rest" | "mcp" = "mcp", requested?: string) {
  const { sessionToolFilter } = await import("../agent-runtime/session-assets.js");
  const [current, session] = await Promise.all([currentOverrides(user),sessionToolFilter(user, surface, requested)]);
  return (name: string, appId?: string | null) => current.get(name)!==false &&
    (user.toolCeiling == null || namesTool(user.toolCeiling,name)) && session(name,appId ?? user.appId);
}
