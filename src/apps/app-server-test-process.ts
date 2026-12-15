import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";

// 시험 서버가 listen(0)으로 받은 포트는 전용 파이프(fd 3)로 전한다.
export const REPORT_CJS_PORT = `function () { require("node:fs").writeSync(3, String(this.address().port) + "\\n"); }`;
export const GUARD_TEST_ENV = { LIVELY_GUARD_PORT: "65535", LIVELY_GUARD_HOST: "127.0.0.1" };
export const GUARD_LISTEN_REPORT = `"use strict";
{
  const http = require("node:http");
  const { writeSync } = require("node:fs");
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (port, ...args) {
    // 운영 검사 층에서 env를 읽어 listen에 넘기는 약속까지 확인한다.
    if (port !== ${Number(GUARD_TEST_ENV.LIVELY_GUARD_PORT)}) {
      writeSync(3, "LIVELY_GUARD_PORT: " + port + "\\n");
      throw new Error("검사 층이 받은 포트 설정을 사용하지 않았습니다");
    }
    this.once("listening", ${REPORT_CJS_PORT});
    this.once("error", (err) => writeSync(3, "listen " + err.code + "\\n"));
    return listen.call(this, 0, ...args);
  };
}
`;

/** 자식이 자리를 잡았다고 알릴 때까지 기다린다. 0은 포트를 열지 않는 표본 앱의 표식이다. */
export function childListenPort(child: ChildProcess, name: string, timeoutMs: number, allowUnbound = false): Promise<number> {
  return new Promise((resolve, reject) => {
    const report = child.stdio[3] as Readable;
    let buffer = "";
    const timer = setTimeout(() => finish(new Error("포트 알림 시간 초과")), timeoutMs);
    const spawnError = (error: Error): void => finish(error);
    const closed = (code: number | null, signal: NodeJS.Signals | null): void => finish(new Error(`포트 알림 없이 종료 (${code ?? signal})`));
    function finish(result: number | Error): void {
      clearTimeout(timer);
      report.off("data", read);
      report.off("error", spawnError);
      child.off("error", spawnError);
      child.off("close", closed);
      if (typeof result === "number") resolve(result);
      else reject(new Error(`${name}: ${result.message}`));
    }
    function read(chunk: string): void {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      const port = Number(line);
      if (/^\d{1,5}$/.test(line) && port >= (allowUnbound ? 0 : 1) && port <= 65535) finish(port);
      else finish(new Error(`잘못된 포트 알림 (${line})`));
    }
    report.setEncoding("utf8");
    report.on("data", read);
    report.once("error", spawnError);
    child.once("error", spawnError);
    child.once("close", closed);
  });
}

// 포트를 열지 않는 표본에서는 guard의 실제 TCP 준비 검사가 연결 거부를 받아야 한다.
const CLOSED_PORT = 1;
function verifyClosedPort(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(CLOSED_PORT, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      reject(new Error("포트를 열지 않는 표본이 쓸 127.0.0.1:1에 서버가 떠 있습니다"));
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve();
      else reject(error);
    });
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error("127.0.0.1:1의 연결 거부를 확인하지 못했습니다"));
    });
  });
}

export interface LocalAppTestProcess {
  app: ChildProcess;
  guard: ChildProcess;
  appPort: number;
  port: number;
  readonly log: string;
  stopApp(): void;
}

export async function startLocalAppTestProcess(code: string, guardFile: string, env: Record<string, string>): Promise<LocalAppTestProcess> {
  let log = "";
  const capture = (data: Buffer): void => { log = (log + data.toString("utf8")).slice(-20_000); };
  const app = spawn("/bin/sh", [path.join(code, env._HANDLER ?? "lively-run.sh")], {
    cwd: code, env: { ...env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe", "pipe"], detached: true,
  });
  // 시작 셸 아래에서 뜬 앱까지 닫는다.
  let appStopped = false;
  const stopApp = (): void => {
    if (appStopped || !app.pid) return;
    try { process.kill(-app.pid, "SIGKILL"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    appStopped = true;
  };
  app.stdout!.on("data", capture);
  app.stderr!.on("data", capture);
  let guard: ChildProcess | undefined;
  const deadline = Date.now() + 15_000;
  try {
    const appPort = await childListenPort(app, "시험 앱", 15_000, true);
    if (appPort === 0) await verifyClosedPort();
    const child = spawn(process.execPath, ["-e", GUARD_LISTEN_REPORT + "require(process.argv[1])", guardFile], {
      env: { ...env, ...GUARD_TEST_ENV, PORT: String(appPort || CLOSED_PORT) },
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    guard = child;
    child.stdout!.on("data", capture);
    child.stderr!.on("data", capture);
    const port = await childListenPort(child, "시험 검사 층", deadline - Date.now());
    return { app, guard: child, appPort, port, get log() { return log; }, stopApp };
  } catch (error) {
    guard?.kill("SIGKILL");
    stopApp();
    throw error;
  }
}
