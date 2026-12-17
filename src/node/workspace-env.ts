// 단일 설치와 첫 연결은 종전 소켓·폴더를 계속 쓴다. 추가 연결은 전용 경로 외에는 기동하지 않는다.
import fs from "node:fs";
import { onNode } from "../exec-topology.js";
import path from "node:path";

export function workspaceEnv(key: string, entry: string, uid: number): NodeJS.ProcessEnv {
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
    TMUX_TMPDIR: "/tmp/lvly-" + uid + "-" + key,
  };
}

if (process.env.LIVELY_LINK_KEY && onNode()) {
  if (process.platform === "win32" || !process.getuid) throw new Error("이 시스템에서 연결별 터미널 분리를 지원하지 않습니다.");
  const uid = process.getuid();
  const isolated = workspaceEnv(process.env.LIVELY_LINK_KEY, process.argv[1]!, uid);
  for (const key of ["LIVELY_HOME", "LIVELY_MACHINE_HOME", "LIVELY_PROFILES_ROOT"]) {
    if (process.env[key] !== isolated[key]) throw new Error("연결 전용 폴더를 확인할 수 없습니다.");
  }
  const sockets = isolated.TMUX_TMPDIR!;
  fs.mkdirSync(sockets, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(sockets);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error("전용 터미널 폴더의 소유자와 권한을 확인해 주세요.");
  delete process.env.TMUX;
  delete process.env.TMUX_PANE;
  process.env.TMUX_TMPDIR = sockets;
  process.env.TERMINAL_ROOT_SHARED = isolated.TERMINAL_ROOT_SHARED!;
  process.env.TERMINAL_ROOT_PERSONAL = isolated.TERMINAL_ROOT_PERSONAL!;
  process.env.TERMINAL_ROOT_APPS = isolated.TERMINAL_ROOT_APPS!;
}
