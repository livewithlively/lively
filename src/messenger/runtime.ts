// 실행 코어를 꽂는 자리(#6668) — B 의 연결 파일이 부팅 때 한 번 부른다. 꽂히기 전에는 대화 방식을 켤 수 없고, 켜 둔 다리도 종전 경로로 돈다.
import type { RuntimePort } from "../agent-runtime/contract.js";

let port: RuntimePort | null = null;
export function connectRuntime(p: RuntimePort | null): void { port = p; }
export const runtimePort = (): RuntimePort | null => port;
