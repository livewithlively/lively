// #6686. 권한·자격 확인이 끝난 직후, 외부 도구에 실제 쓰기를 전달하는 자리에서 호출한다.
import type { RunRef } from "../context.js";
import { HttpError } from "../http-error.js";

export interface ProxyCall { run?: RunRef; extra: unknown }

const stale = () => new HttpError(409, "현재 실행 시도와 동작 번호를 확인할 수 없어 외부 요청을 보내지 않았습니다.");
const uncertain = () => new HttpError(409, "이 외부 요청은 전송 중이거나 결과를 확인하지 못했습니다. 재전송하지 말고 처리 여부를 확인해 주세요.");

export async function externalWrite<T>(
  call: ProxyCall | undefined, tool: string, args: Record<string, unknown>,
  send: () => Promise<T>, confirmed: (response: T) => boolean,
): Promise<T> {
  const ref = call?.run;
  // 일반 세션은 같은 인수로 몇 번이든 호출할 수 있다. 별도 장부나 실행기를 조회하지 않는다.
  if (!ref?.execution) return send();
  const {requestId, sessionId} = (call?.extra ?? {}) as {requestId?: unknown; sessionId?: unknown};
  if (ref.grant || !(typeof requestId === "string" && requestId.length || typeof requestId === "number" && Number.isSafeInteger(requestId))) throw stale();
  const { resolveBoundOperation } = await import("./transfer-control.js");
  const { versionOf } = await import("./transfer-artifacts.js");
  const { claimTransferEffect, finishTransferEffect } = await import("./turn-transfer-store.js");
  // 번호는 실행기가 확인한다. 인수 해시는 같은 번호에 다른 내용을 실은 경우만 가려낸다.
  const session = ref.execution.session;
  const digest = versionOf([tool, args]);
  const verified = await resolveBoundOperation(ref.ws, ref.run, ref.execution, {
    session, tool, digest, requestId, transport: typeof sessionId === "string" ? sessionId : undefined,
  });
  if (!verified) throw stale();
  const {attempt, operation} = verified;
  switch (await claimTransferEffect(attempt, operation, {session, digest})) {
    case "blocked": throw stale();
    case "done": throw new HttpError(409, "이 실행에서 이미 처리한 외부 요청이라 다시 보내지 않았습니다.");
    case "uncertain": throw uncertain();
  }
  // 원격 응답이나 완료 기록 중 하나라도 불확실하면 미완료 상태로 둔다.
  // 장부가 있는 한 같은 요청과 인계를 모두 보류한다. 상류 오류 본문도 내보내지 않는다.
  try {
    const response = await send();
    if (confirmed(response) && await finishTransferEffect(attempt, operation, digest)) return response;
  } catch {
    throw uncertain();
  }
  throw uncertain();
}
