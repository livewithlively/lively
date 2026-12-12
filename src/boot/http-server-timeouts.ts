import type { Server } from "node:http";

// 게이트웨이 앞 로드밸런서는 놀고 있는 백엔드 연결을 자기 idle timeout(AWS ALB 기본 60초)까지 재사용한다.
//  Node 기본 keepAliveTimeout(5초)이 그보다 짧으면 노드가 연결을 닫는 순간 LB 가 같은 연결에 요청을 실어 보내고,
//  LB 는 그 요청을 502 로 돌려준다 — 게이트웨이 로그에는 아무것도 남지 않는다. 그래서 LB 의 idle timeout 보다 길게 둔다.
//  LB idle timeout 을 60초보다 늘렸다면 LIVELY_HTTP_KEEPALIVE_MS 를 그보다 크게 준다.
export const DEFAULT_KEEPALIVE_MS = 65_000;

export function keepAliveMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.LIVELY_HTTP_KEEPALIVE_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_KEEPALIVE_MS;
}

export function applyServerTimeouts(server: Pick<Server, "keepAliveTimeout" | "requestTimeout">, keepAliveMs = keepAliveMsFromEnv()): void {
  server.keepAliveTimeout = keepAliveMs;
  // 대용량 업로드(#1870 — 파일 상한 1GB): Node 기본 requestTimeout(5분)은 느린 회선의 1GB PUT 본문을 중간에 끊는다.
  //  본문 정지는 receiveUpload 의 무진행 타이머(#1272)가 따로 잡으므로, 여기는 '진행 중인 큰 본문'만 살리는 값이다.
  server.requestTimeout = 60 * 60 * 1000;
}
