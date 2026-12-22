// 기본 앱의 lively 손잡이에 붙는 코어 기능(#6759). 앱은 src/ 를 직접 가져오지 않고 여기 적힌 것만 쓴다.
//  앱을 옮기다 필요한 코어 기능이 생기면 여기에 한 줄을 더한다. 타입은 이 객체에서 나오므로 따로 적지 않는다.
//  여기에 워크스페이스의 상태를 담지 않는다. 게이트웨이 하나가 모든 워크스페이스를 처리하고, 지금 워크스페이스는 부를 때 정해진다.
import { itemsPool, withTx } from "../db/client.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";

export const coreFeatures = {
  /** 지금 워크스페이스의 데이터베이스. 앱 표는 자유롭게, 코어 표는 읽기만 한다. 코어 표에 쓰는 일은 코어 기능으로 한다. */
  db: itemsPool,
  withTx,
  workspaceId: currentWorkspaceId,
};
export type CoreFeatures = typeof coreFeatures;
