import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { once } from "node:events";
import { listenMany, listenSockets } from "./listen.js";

const linux = process.platform === "linux", soon = { timeout: 15_000 }, only = { ...soon, skip: linux ? false : "한 포트를 나눠 듣는 것은 리눅스에서만 된다" };
const up = async (count: number, port = 0, handler: http.RequestListener = (_q, s) => { s.end("ok"); }) => {
  const server = http.createServer(handler), ready = once(server, "listening"); listenMany(server, port, "127.0.0.1", count); await ready;
  // 나머지 소켓은 첫 소켓이 선 다음에 선다.
  await new Promise((r) => setTimeout(r, 50));
  return { server, port: (server.address() as AddressInfo).port, down: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }) };
};
const ask = (port: number, more = "") => new Promise<string>((ok, no) => {
  const s = net.connect(port, "127.0.0.1", () => s.write(`GET / HTTP/1.1\r\nHost: x\r\n${more || "Connection: close\r\n"}\r\n`)); let got = "";
  s.on("data", (d) => { got += d; if (more) s.destroy(); }); s.on("close", () => ok(got)); s.on("error", no);
});

test("소켓 수 — 리눅스에서만 여럿이고, 잘못 적은 값은 기본값으로 돌린다", () => {
  const n = (v: string | undefined, p: NodeJS.Platform = "linux") => listenSockets({ LIVELY_LISTEN_SOCKETS: v } as NodeJS.ProcessEnv, p);
  assert.deepEqual([n(undefined), n("1"), n("64"), n(" 8 "), n("0"), n("-3"), n("2.5"), n("많이"), n("9999")], [32, 1, 64, 8, 32, 32, 32, 32, 32]);
  assert.deepEqual([n("64", "darwin"), n(undefined, "win32")], [1, 1]);
});

for (const count of [1, 8]) test(`소켓 ${count}개 — 요청과 업그레이드를 받고, 둘째 게이트웨이는 같은 포트에서 실패하고, 닫으면 포트가 빈다`, count > 1 ? only : soon, async () => {
  const a = await up(count); let upgraded = 0;
  a.server.on("upgrade", (_q, s) => { upgraded++; s.end("HTTP/1.1 101 Switching Protocols\r\n\r\n"); });
  for (const got of await Promise.all(Array.from({ length: 40 }, () => ask(a.port)))) assert.match(got, /^HTTP\/1\.1 200 [^]*ok/);
  await Promise.all(Array.from({ length: 24 }, () => ask(a.port, "Connection: Upgrade\r\nUpgrade: websocket\r\n"))); assert.equal(upgraded, 24);
  const second = http.createServer(), failed = once(second, "error"); listenMany(second, a.port, "127.0.0.1", count);
  assert.equal(((await failed)[0] as NodeJS.ErrnoException).code, "EADDRINUSE"); assert.equal(second.listening, false);
  // 연결이 남아 있어도 닫기 시작하면 새 연결은 받지 않는다. 다 닫혔다는 알림은 남은 연결이 끝난 다음이다. 첫 소켓이 받은 것은 server가 스스로 세므로, 나머지 소켓이 받은 것만 남겨 본다.
  const wait = () => new Promise((r) => setTimeout(r, 15)), own = () => new Promise<number>((ok) => a.server.getConnections((_e, n) => ok(n))), held: net.Socket[] = [];
  await wait();
  while (held.length < 4) {
    const before = await own(), s = net.connect(a.port, "127.0.0.1"); s.on("error", () => undefined); await once(s, "connect"); s.write("GET / HTTP/1.1\r\n"); await wait();
    if (count > 1 && await own() > before) { s.destroy(); await wait(); } else held.push(s);
  }
  let closed = false; a.server.close(() => { closed = true; }); await wait();
  await assert.rejects(ask(a.port), /ECONNREFUSED/); assert.equal(closed, false); for (const s of held) s.destroy(); while (!closed) await wait();
  const again = await up(count, a.port); assert.match(await ask(again.port), /200/); await again.down();
});

test("한 바퀴가 길어도 몰려온 연결을 몇 바퀴 안에 받는다", only, async () => {
  // 때가 아니라 바퀴 수로 본다. 한 바퀴마다 30ms를 쓰게 하고, 연결 60개를 다 받는 데 몇 바퀴가 들었는지 센다.
  const turns = async (count: number) => {
    let turn = 0, first = 0, last = 0, seen = 0, spin = true;
    const s = await up(count, 0, (_q, r) => { r.end("ok"); }); s.server.on("connection", () => { if (!seen++) first = turn; last = turn; });
    const loop = () => { turn++; const end = performance.now() + 30; while (performance.now() < end); if (spin) setImmediate(loop); };
    const { Worker } = await import("node:worker_threads"); // 보내는 쪽은 다른 스레드다. 같은 고리에서 보내면 보내는 것도 함께 느려진다.
    const w = new Worker(`const net=require("node:net"),{workerData:p,parentPort}=require("node:worker_threads");let left=60;parentPort.once("message",()=>{for(let i=0;i<60;i++){const s=net.connect(p,"127.0.0.1",()=>s.write("GET / HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\n\\r\\n"));s.resume();s.on("close",()=>{if(!--left)parentPort.postMessage("끝")});s.on("error",()=>undefined)}});`, { eval: true, workerData: s.port });
    try { await once(w, "online"); const done = once(w, "message"); loop(); w.postMessage("가"); await done; } finally { spin = false; await w.terminate(); await s.down(); }
    assert.equal(seen, 60); return last - first + 1;
  };
  const one = await turns(1), many = await turns(32);
  assert.ok(many * 3 <= one, `하나일 때 ${one}바퀴, 32개일 때 ${many}바퀴`);
});
