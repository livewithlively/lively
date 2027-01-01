// 새 연결을 받는 소켓을 여럿 둔다(#6706).
//  Node 20.3부터(libuv 1.45) 이벤트 루프는 듣는 소켓 하나에서 한 바퀴에 새 연결을 하나씩만 받는다. 일이 몰려 한 바퀴가 0.1초가 되면 1초에 열 개밖에 못 받는다.
//  게이트웨이가 다시 뜨면 브라우저 · 노드 · AI 도구가 한꺼번에 붙는다. 그 줄을 하나씩 받느라 답이 몇 초씩 밀린다.
//  그동안에도 타이머는 제때 돌아 `게이트웨이 타이머 지연`에는 남지 않는다. 같은 포트를 듣는 소켓을 N개 두면 한 바퀴에 N개까지 받는다.
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { logger } from "../log.js";

const SOCKETS = 32, MAX_SOCKETS = 256;

/** 듣는 소켓을 몇 개 둘까. 리눅스가 아니면 한 포트를 나눠 듣지 못한다. */
export function listenSockets(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): number {
  if (platform !== "linux") return 1;
  const n = Number((env.LIVELY_LISTEN_SOCKETS || "").trim() || SOCKETS);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SOCKETS ? n : SOCKETS;
}

/** `server.listen(port, host)`와 같다. 실패는 server의 "error"로, 준비는 "listening"으로 알린다. */
export function listenMany(server: http.Server, port: number, host: string, count = listenSockets()): void {
  if (count <= 1) { server.listen(port, host); return; }
  // 나눠 듣는 포트는 잘못 띄운 둘째 게이트웨이도 조용히 함께 들어 요청을 나눠 갖는다. 먼저 혼자 들어 보고, 누가 듣고 있으면 지금처럼 실패한다.
  const alone = net.createServer();
  alone.once("error", (err) => server.emit("error", err));
  alone.listen({ port, host }, () => {
    const at = (alone.address() as AddressInfo).port;
    alone.close(() => {
      server.once("listening", () => addSockets(server, at, host, count - 1));
      server.listen({ port: at, host, reusePort: true } as net.ListenOptions);
    });
  });
}

function addSockets(server: http.Server, port: number, host: string, more: number): void {
  let up = 1, left = more;
  const settled = (): void => { if (!--left) logger.info({ port, sockets: up }, up > 1 ? "새 연결을 여러 소켓으로 받는다" : "새 연결을 소켓 하나로 받는다 — 이 Node는 한 포트를 나눠 듣지 못한다(22.12부터 된다)"); };
  const rest = Array.from({ length: more }, () => {
    // http 서버가 스스로 듣는 소켓과 같은 설정이다. 받은 연결은 그 서버에 넘긴다(http "connection" 이벤트 문서의 쓰임).
    const s = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) => server.emit("connection", socket));
    s.once("error", settled); // 나눠 듣지 못하면 첫 소켓만으로 돈다.
    return s.listen({ port, host, reusePort: true } as net.ListenOptions, () => { up++; settled(); });
  });
  // 넘겨받은 연결은 server가 세지 않는다. 닫을 때는 나머지 소켓도 함께 닫고, 그쪽 연결까지 끝난 다음 알린다.
  const close = server.close.bind(server);
  server.close = (done) => {
    const others = Promise.all(rest.map((s) => new Promise<void>((ok) => { s.close(() => ok()); })));
    return close(done && ((err) => { void others.then(() => done(err)); }));
  };
}
