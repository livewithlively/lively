// 구성원이 자기 컴퓨터에서 직접 연 대화(source='local'). 라이블리가 연 적이 없어 세션 행이 없고, 연결된 훅의 첫 보고에서 접수해 그 뒤의 요청과 단계를 이력에 적는다.
//  연결하기 전에 지나간 요청은 소급하지 않는다. 읽기 전용과 비공개로 둔 대화, 라이블리를 꺼 둔 폴더는 훅이 보고하지 않는다(kit/hooks/work-flag.mjs).
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { isExternalExecutionSessionId, modeFromHeaders, sessionFromHeaders } from "../org/auth/agent-identity.js";
import { applyNotice, closeTurns, eventRef, heardLocal, observeInput, openTurns, recordNotice } from "./session-ledger.js";

const HARNESS = { claude: "claude", codex: "codex", cursor: "cursor", opencode: "opencode", agy: "antigravity" } as const;
type Body = Record<string, unknown>;

/** 그 대화의 훅이 제 번호로 보낸 보고만 받는다. 앱, 업무 실행, 다른 세션의 자격으로는 적지 못한다. */
function reporter(id: string, user: LivelyUser, headers: Parameters<typeof sessionFromHeaders>[0]): string {
  if (!user.userId || user.appId || user.appServer || user.run || user.toolCeiling != null || user.sessionCredential || sessionFromHeaders(headers) !== id)
    throw new HttpError(403, "직접 연 대화는 그 대화의 훅만 보고할 수 있습니다");
  if (modeFromHeaders(headers) !== "normal") throw new HttpError(403, "읽기전용·인코그니토 세션은 지시를 기록하지 않습니다");
  return user.userId;
}

/** 직접 연 대화의 보고면 이력에 적고 true 다. 저장은 기다리지 않는다. 라이블리가 연 대화면 손대지 않고 false 다. */
export function reportLocal(id: string, user: LivelyUser, headers: Parameters<typeof sessionFromHeaders>[0], told: "asked" | "phase" | "ended", body: Body): boolean {
  if (!isExternalExecutionSessionId(id)) return false;
  const owner = reporter(id, user, headers), request = eventRef(body.request_ref);
  const harness = HARNESS[id.slice(0, id.indexOf("-")) as keyof typeof HARNESS];
  // 사람이 답변을 멈췄거나, 끝났다는 보고 없이 하네스가 새로 떴다. 닫는 일은 스스로 이 대화의 차례를 기다린다.
  const why = told === "phase" && body.state === "idle" && body.cut === true ? "stopped"
    : told === "ended" && (body.reason === "startup" || body.reason === "resume") ? "silent" : null;
  if (why) {
    void openTurns(id, { owner }).then((turns) => closeTurns(id, turns, "interrupted", why))
      .catch((e) => logger.warn({ session: id, err: (e as Error).message }, "직접 연 대화의 요청을 닫지 못했다"));
    return true;
  }
  void recordNotice(id, async () => {
    if (told === "asked") return observeInput({ id, owner, harness, node_id: null, invites: [], project_id: null, kind: "human",
      app_id: null, read_only: false, incognito: false }, body.input_ref, true, undefined, { request, cut: !request && body.cut === true });
    if (told === "ended") return void await applyNotice(id, owner, { action: "cancel" });
    const phase = String(body.state ?? "");
    if (phase !== "busy" && phase !== "waiting" && phase !== "idle") return;
    await heardLocal(id, owner);
    await applyNotice(id, owner, { action: "phase", phase, event: eventRef(body.input_ref), request,
      bg: phase === "idle" && Number.isSafeInteger(body.bg) && Number(body.bg) >= 0 ? Number(body.bg) : null, waits: body.waits !== false });
  });
  return true;
}
