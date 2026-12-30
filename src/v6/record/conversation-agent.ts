/** '기본 담당을 따름'은 저장할 때의 선택이다. 실행할 때는 지정 방식과 무관하게 현재 관계를 확인한다. */
export async function conversationAssignment(
  fixed: string | null, readDefault: () => Promise<string | null>, usable: (key:string) => Promise<boolean>,
) {
  const key = fixed ?? await readDefault();
  return { key, usable: !!key && await usable(key), followsDefault: fixed === null };
}

interface RequestOrigin {
  actor: { system:string; externalId?:string; kind?:string; assurance?:string };
  trigger: string;
  appId?: string | null;
  signalId?: string;
}

/** 앱의 직접 요청이나 메신저에서 보낸 수동 요청에는 자기 업무 편집권을 주지 않는다. */
export function ownWorkRequest(request: RequestOrigin, agent: string, mode: string, identity: string): boolean {
  const { trigger, actor, appId, signalId } = request;
  if (mode !== "autonomous" || identity !== "agent" || appId || actor.system !== "lively") return false;
  if (trigger === "manual") return actor.assurance === "proven";
  if (trigger !== "schedule" && !(trigger === "event" && /^work:[a-f0-9]{64}$/.test(signalId ?? ""))) return false;
  return actor.kind === "automation" && actor.externalId === "agent:" + agent;
}
