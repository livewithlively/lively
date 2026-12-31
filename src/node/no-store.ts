// 실행 노드에는 회원·업무 자료를 직접 바꾸는 저장소가 없다. 서버에 요청해야 한다.
// 서버의 구현은 번들에 싣지 않고 호출 규격만 맞춘다.
type Server = typeof import("../db/data-stores.js");
function denied():never {
  throw new Error("실행 노드에서 웍스 자료를 직접 변경할 수 없습니다.");
}
export const dataStores:Server["dataStores"]=new Proxy({} as Server["dataStores"],{get:()=>denied});
export const registeredTable:Server["registeredTable"]=denied;
