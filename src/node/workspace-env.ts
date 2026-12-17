// 단일 설치와 첫 연결은 종전 소켓·폴더를 계속 쓴다. 추가 연결은 전용 경로 외에는 기동하지 않는다.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { onNode } from "../exec-topology.js";
import path from "node:path";

export function workspaceEnv(key: string, entry: string, uid: number | undefined): NodeJS.ProcessEnv {
  const home = path.resolve(path.dirname(entry), "../..");
  const machine = path.resolve(home, "../../..");
  if (!/^[a-f0-9]{24}$/.test(key) ||
      home !== path.join(machine, ".lively", "workspace-links", key) ||
      entry !== path.join(home, ".lively", "node-agent", "agent.mjs"))
    throw new Error("workspace-isolation-v1: 연결 경로를 확인해 주세요.");
  return {
    LIVELY_HOME: home, LIVELY_MACHINE_HOME: machine, LIVELY_LINK_KEY: key,
    LIVELY_PROFILES_ROOT: path.join(home, ".lively", "profiles"),
    TERMINAL_ROOT_SHARED: path.join(home, "workspace"),
    TERMINAL_ROOT_PERSONAL: path.join(home, "box"),
    TERMINAL_ROOT_APPS: path.join(home, "apps"),
    // tmux의 소켓 경로 길이 제한을 넘지 않도록 짧게 유지한다.
    ...(process.platform === "win32" ? {
      PSMUX_DATA_DIR: path.join(home, ".lively", "psmux-data"),
      TMUX_BIN: path.join(home, ".lively", "bin", "psmux", "psmux.exe"),
    } : { TMUX_TMPDIR: "/tmp/lvly-" + uid + "-" + key }),
  };
}

if (process.env.LIVELY_LINK_KEY && onNode()) {
  const uid = process.getuid?.();
  const isolated = workspaceEnv(process.env.LIVELY_LINK_KEY, process.argv[1]!, uid);
  for (const key of ["LIVELY_HOME", "LIVELY_MACHINE_HOME", "LIVELY_PROFILES_ROOT"]) {
    if (process.env[key] !== isolated[key]) throw new Error("연결 전용 폴더를 확인할 수 없습니다.");
  }
  delete process.env.TMUX;
  delete process.env.TMUX_PANE;
  if (process.platform === "win32") {
    // 구버전은 PSMUX_DATA_DIR을 무시한다. 설치 때 검증한 실행 파일만 허용한다.
    const bin = isolated.TMUX_BIN!;
    if (process.env.TMUX_BIN !== bin ||
        createHash("sha256").update(fs.readFileSync(bin)).digest("hex") !== process.env.LIVELY_PSMUX_SHA256)
      throw new Error("workspace-isolation-win-v1: 이 워크스페이스의 터미널을 다시 설치해 주세요.");
    const data = isolated.PSMUX_DATA_DIR!;
    fs.mkdirSync(data, { recursive: true });
    if (!fs.lstatSync(data).isDirectory()) throw new Error("연결 전용 터미널 폴더를 확인해 주세요.");
    for (const name of ["PSMUX_SOCKET_PATH", "PSMUX_SESSION", "PSMUX_ACTIVE", "PSMUX_TARGET_SESSION", "PSMUX_TARGET_FULL"])
      delete process.env[name];
    process.env.PSMUX_DATA_DIR = data;
  } else {
    if (uid === undefined) throw new Error("이 시스템에서 연결별 터미널 분리를 지원하지 않습니다.");
    const sockets = isolated.TMUX_TMPDIR!;
    fs.mkdirSync(sockets, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(sockets);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
      throw new Error("전용 터미널 폴더의 소유자와 권한을 확인해 주세요.");
    process.env.TMUX_TMPDIR = sockets;
  }
  process.env.TERMINAL_ROOT_SHARED = isolated.TERMINAL_ROOT_SHARED!;
  process.env.TERMINAL_ROOT_PERSONAL = isolated.TERMINAL_ROOT_PERSONAL!;
  process.env.TERMINAL_ROOT_APPS = isolated.TERMINAL_ROOT_APPS!;
}
