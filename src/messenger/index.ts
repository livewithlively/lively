// 메신저 모듈의 바깥 문(#6668) — 연결은 부팅의 연결 파일(#6667) 한 곳이 한다. 이 모듈은 스스로 등록하지 않는다.
//   connectRuntime(port)      실행 코어를 꽂는다. 꽂히기 전에는 대화 방식을 켤 수 없다
//   stopMessenger()           프로세스가 꺼질 때 하던 일을 마치고 자리를 놓는다(src/index.ts 의 SIGTERM)
//   messengerPorts            실행 코어가 사건을 보낼 자리(registerMessenger)
//   messengerFunctions        다른 앱이 부르는 공개 기능(registerAppFunction) — messenger.send
export { connectRuntime, runtimePort } from "./runtime.js";
export { stopMessenger, sweepMessenger } from "./engine.js";
export { messengerFunctions } from "./send.js";
import type { MessengerPort } from "../agent-runtime/contract.js";
import { slackMessengerPort } from "./engine.js";

export const messengerPorts: readonly MessengerPort[] = [slackMessengerPort];
