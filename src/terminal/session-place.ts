// #6704. 세션을 다른 컴퓨터로 옮기면 열려 있던 화면과 링크가 든 좌표(?node=)는 옛 자리를 가리킨다.
// 그대로 물으면 «그런 세션이 없다»가 되므로, 옮긴 적이 있는 세션은 장부의 지금 자리로 바꿔 읽는다.
import { gatewayCapability } from "../sessions/gateway-capabilities.js";

/** 지금 자리의 노드 번호. 중앙이면 빈 글이고, 옮긴 적이 없으면 받은 좌표 그대로다. */
export const placedNode = async (sessionId: string, asked: string): Promise<string> =>
  (await gatewayCapability("trackedSession")?.movedTo(sessionId).catch(() => null)) ?? asked;
