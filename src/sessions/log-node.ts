// 대화 기록이 어느 컴퓨터의 것인가 (#6706). 기록의 열쇠는 (노드 이름, 대화 번호)이고 빈 이름은 중앙이다.
import { getSessionState, nodeSessionMapFor } from "./session-state.js";
import { isSessionPurged, sessionLogWatermark } from "../v6/session-log-store.js";

const LOOK = {
  state: getSessionState,
  mapped: async (box: string): Promise<string | null> => (await nodeSessionMapFor([box])).get(box)?.conv_uuid ?? null,
  has: async (node: string, id: string): Promise<boolean> => await sessionLogWatermark(node, id) > 0,
  purged: isSessionPurged,
};

/**
 * 훅이 올리는 기록의 이름을 정한다. 격리 실행(게스트) 안의 훅은 제 이름을 몰라 빈 이름으로 올린다. 그대로 두면 세션은 그 컴퓨터에 있는데 기록은 중앙에 있어,
 *  저장 지점을 만들지 못하고 옮기지도 이어받지도 못한다. 어느 격리 실행인지는 그 안에 심은 토큰이 말해 준다(LivelyUser.guestNode).
 *  null이면 받지 않는다. 다른 컴퓨터로 옮겨 간 대화면 되살아난 옛 자리의 기록이 지금 자리의 것에 섞이거나 그 이름을 가져가면 안 되고, 완전 삭제한 대화는
 *  빈 이름에 묘비가 남아 있어 새 이름으로 되살리면 안 된다.
 */
export async function logNodeOf(o: { said: string; guest?: string; owner: string; box?: string | null; id: string; parent?: string | null }, look: typeof LOOK = LOOK): Promise<string | null> {
  if (!o.guest || (o.said && o.said !== o.guest)) return o.said;
  const s = o.box ? await look.state(o.box) : undefined;
  const talk = s?.owner === o.owner ? s.claude_session_id ?? await look.mapped(o.box!) : null;
  const main = !!talk && talk === o.id, own = main || (!!talk && talk === o.parent);
  if (own && s!.node_id !== o.guest || await look.purged("", own ? talk : o.id)) return null;
  // 그 세션의 대화는 앞서 빈 이름으로 쌓였어도 제 이름으로 받는다. 저장소가 끝까지 견줘 옮겨 잇는다(session-log-store).
  if (main || await look.has(o.guest, o.id)) return o.guest;
  // 나머지는 이미 있는 자리를 따른다. 서브에이전트의 자리를 물을 때는 부모를 말하지 않으므로, 올릴 때도 같은 답이 나와야 한다. 부모를 옮길 때 함께 간다.
  // 명령줄 도구(lively resume)는 격리 실행 안에서도 중앙의 대화를 빈 이름으로 찾는다.
  return !o.said && await look.has("", o.id) ? "" : o.guest;
}
