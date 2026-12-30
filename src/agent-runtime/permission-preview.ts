// 미리보기는 읽기지만, 지금 같은 신원과 호출 경로로 실제 작업을 시작할 수 있는지는 별도로 검사한다.
import { capAllowed, capNeed, needText } from "../capabilities/cap-permission.js";
import type { CapabilityCtx } from "../capabilities/types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { boundSession, currentTools } from "../mcp/current-tools.js";
import { requireSessionWriter } from "../sessions/session-identity-guard.js";

/** 한 요청 안에서만 현재 도구 판정을 공유한다. 다음 요청에는 변경·회수한 설정을 다시 읽는다. */
export function operationRestrictions(user: LivelyUser, ctx?: CapabilityCtx) {
  const surface = ctx?.source === "mcp" ? "mcp" : "rest";
  const session = boundSession(user, ctx?.session);
  let tools: ReturnType<typeof currentTools> | undefined;
  return async (name: string): Promise<string | null> => {
    // 조립 중인 등록부를 초기화 시점에 되부르지 않는다. 읽기 전용 예외도 실제 등록부의 판정을 따른다.
    const { registry, isReadOnlyBlocked } = await import("../capabilities/index.js");
    const cap = registry.get(name);
    if (!cap) return "이 작업의 실행 권한을 확인할 수 없습니다.";
    const writes = isReadOnlyBlocked(cap);
    if (ctx?.readOnly && writes) return "읽기 전용 요청에서는 이 작업을 시작하거나 설정을 변경할 수 없습니다.";
    if (!capAllowed(user, cap)) {
      const need = capNeed(cap);
      return user.grants && need ? needText(need) : "이 작업을 수행할 권한이 필요합니다.";
    }
    // 본인 웹 요청과 달리 세션 자격을 발급받은 REST와 모든 MCP 호출에 현재의 도구 설정을 적용한다.
    if (surface === "mcp" || user.sessionCredential) {
      const permitted = await (user.sessionCredential?.purpose === "hook"
        ? currentTools(user, surface, name) : tools ??= currentTools(user, surface));
      if (!permitted(name)) {
        if (user.sessionCredential) {
          const { sessionToolFilter } = await import("./session-assets.js");
          if (!(await sessionToolFilter(user, surface, name))(name)) return "이 대화에 허용된 도구로는 이 작업을 요청할 수 없습니다.";
        }
        return "웍스의 도구 설정에서 이 작업을 허용하지 않습니다.";
      }
    }
    if (session && writes) {
      try { await requireSessionWriter(user.userId, session); }
      catch (error) {
        if (error instanceof HttpError && error.status === 409) return "이 대화를 연 구성원의 권한으로 요청해 주세요.";
        throw error;
      }
    }
    return null;
  };
}
