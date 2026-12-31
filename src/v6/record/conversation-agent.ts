/** '기본 담당을 따름'은 저장할 때의 선택이다. 실행할 때는 지정 방식과 무관하게 현재 관계를 확인한다. */
export async function conversationAssignment(
  fixed: string | null, readDefault: () => Promise<string | null>, usable: (key:string) => Promise<boolean>,
) {
  const key = fixed ?? await readDefault();
  return { key, usable: !!key && await usable(key), followsDefault: fixed === null };
}

/** 저장한 담당으로 고른 앱 · 도구 · 폴더를 지금도 이어 쓸 수 있는가.
 * 기본 담당을 따르는 대화는 본인의 대화다. 그 담당이 멈추거나 뒤늦게 생겨도 본인 권한으로 이어가고 담당의 전용 자료만 뺀다.
 * 다른 담당으로 바뀌었거나 직접 고른 담당을 쓸 수 없으면 이어 쓰지 않는다. 담당 기능을 끈 웍스(off)에는 다시 고를 자리가 없어 이어간다. */
export function keepsSelection(stored: string | null,
  now: { key: string | null; usable: boolean; followsDefault: boolean; off?: boolean }): boolean {
  if (now.usable) return stored === now.key || now.followsDefault && stored === null;
  return now.followsDefault ? stored === null || stored === now.key : now.off === true && stored === now.key;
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
