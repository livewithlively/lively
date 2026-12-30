// 실제 로그인 콜백을 받는 시험만 이 서버를 쓴다. 일부 환경에서는 OS가 임의로
// 배정하는 포트가 16000부터여서, 계정 서버가 받는 32768 이상을 다시 배정받는다.
// 포트 범위 밖의 거절과 바인딩 실패는 browser-login.test의 A14, A9에서 따로 확인한다.
import assert from "node:assert/strict";
import { createServer } from "node:http";

export function loginTestServer(handler) {
  const server = createServer(handler);
  const listen = server.listen.bind(server);
  server.listen = (port, host, ready) => {
    assert.equal(port, 0);
    assert.equal(host, "127.0.0.1");
    let attempts = 0;
    const bind = () => listen(0, host, () => {
      if (server.address().port >= 32768) return ready.call(server);
      server.close(() => {
        if (++attempts < 32) bind();
        else server.emit("error", new Error("로그인 시험용 임시 포트를 배정받지 못했습니다."));
      });
    });
    return bind();
  };
  return server;
}
