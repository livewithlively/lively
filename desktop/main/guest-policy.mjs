// 이 컴퓨터의 격리 실행(#6707) — 판단만 모은 순수 함수. 파일, 프로세스, Electron 을 쓰지 않는다.
import { createHash } from "node:crypto";

export const REASON_TEXT = Object.freeze({
  "mac-intel": "애플 실리콘 맥에서만 쓸 수 있습니다.",
  "macos-too-old": "macOS 13 이상이 필요합니다.",
  "windows-too-old": "Windows 10 버전 2004 이상이 필요합니다.",
  "windows-arm64": "ARM 방식의 Windows는 아직 지원하지 않습니다.",
  "firmware-virtualization-off": "이 컴퓨터의 가상화 기능이 꺼져 있습니다. 컴퓨터 제조사의 안내에 따라 BIOS 설정에서 켤 수 있습니다.",
  "cpu-too-old": "이 컴퓨터의 CPU가 필요한 가상화 기능을 지원하지 않습니다.",
  "virtualization-unavailable": "이 컴퓨터에서 가상화를 쓸 수 없습니다. 가상 머신 안이거나 회사 정책으로 막혔을 수 있습니다.",
  "memory-low": "메모리가 8GB 이상이어야 합니다.",
  "disk-low": "디스크에 여유 공간이 12GB 이상 있어야 합니다.",
  "server-here": "라이블리 서버가 이 컴퓨터에서 돌고 있어 쓸 수 없습니다.",
  "platform-off": "Windows의 가상화 기능을 켜야 합니다. 관리자 승인이 한 번 필요합니다.",
  "not-enabled": "아직 준비하지 않았습니다.",
  download: "필요한 파일을 받고 있습니다.",
  starting: "켜고 있습니다.",
  harness: "AI 도구를 설치하고 있습니다.",
  "download-failed": "필요한 파일을 받지 못했습니다. 인터넷 연결을 확인해 주세요.",
  "server-unreachable": "격리 실행에서 라이블리 서버에 연결하지 못했습니다. 네트워크 연결을 확인해 주세요.",
  "start-failed": "격리 실행을 켜지 못했습니다.",
  "disk-damaged": "격리 실행의 저장 공간이 손상돼 열 수 없습니다. «이 컴퓨터에서 지우기»로 지운 다음 다시 준비해 주세요. 연결한 폴더의 파일은 그대로 있고, 격리 실행 안에만 둔 파일은 되살릴 수 없습니다.",
  "signed-out": "로그인하면 다시 쓸 수 있습니다.",
  disabled: "사용하지 않도록 설정했습니다.",
  cut: "이 컴퓨터의 연결을 끊었습니다. 위 목록에서 다시 허용하면 쓸 수 있습니다.",
  sleeping: "컴퓨터가 잠자기에 들어갔습니다.",
  quit: "라이블리 앱이 종료됐습니다.",
});
/** 윈도우에서 도는 가상 머신 프로그램의 이름. 보안 프로그램이 이 이름으로 인터넷 접속을 허용할지 묻는다. */
export const SANDBOX_EXE = "LivelySandbox.exe";
export const ALLOW_SANDBOX = `보안 프로그램이 «${SANDBOX_EXE}»의 인터넷 접속을 물으면 허용해 주세요. 격리 실행이 쓰는 라이블리의 프로그램입니다.`;
export const reasonText = (r, platform) => (REASON_TEXT[r] ?? "") + (r === "server-unreachable" && platform === "win32" ? ` ${ALLOW_SANDBOX}` : "");
/** 켜지 못한 까닭. 내려받기와 서버 연결은 네트워크가 돌아오면 풀리므로 앱이 스스로 다시 해 본다(RETRY_REASONS). */
export const failureOf = (e) => (e?.at === "download" ? "download-failed" : e?.at === "disk" ? "disk-damaged" : e?.at === "server" || e?.status >= 500 || /agent-unavailable|agent-offline|no-network|fetch failed|timeout|aborted due to/i.test(String(e?.message)) ? "server-unreachable" : "start-failed");
export const RETRY_REASONS = ["download-failed", "server-unreachable"];
export const retryDelay = (tries) => Math.min(10 * 60_000, 30_000 * 2 ** tries);

/** 실행기의 준비 확인 결과와 이 컴퓨터의 사정으로, 지금 무엇이 필요한지 정한다. ready 는 «켤 수 있다» 는 뜻이다. */
export function readinessOf(raw, { platform, arch, release, freeDiskMb } = {}) {
  const no = (reason) => ({ state: "unsupported", reason });
  if (platform === "darwin") {
    if (arch !== "arm64") return no("mac-intel");
    if (Number(String(release).split(".")[0]) < 22) return no("macos-too-old");
  } else if (platform !== "win32") return no("virtualization-unavailable");
  if (!raw) return no("virtualization-unavailable");
  if (raw.state === "unsupported") return no(raw.reason || "virtualization-unavailable");
  if (raw.memoryMb < 7000) return no("memory-low");
  if (Number.isFinite(freeDiskMb) && freeDiskMb < 12_000) return no("disk-low");
  if (raw.state === "needs-reboot") return { state: "needs-reboot", reason: null };
  if (raw.state === "needs-consent") return { state: "needs-consent", reason: "platform-off" };
  return raw.state === "ready" ? { state: "ready", reason: null } : no("virtualization-unavailable");
}

/** 서버가 이 컴퓨터 안에서만 보이는 주소에 있다. 가상 머신 안에서 그 주소는 가상 머신 자신이라 서버에 닿지 못한다. */
export function serverHere(gateway) {
  try { return /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(new URL(gateway).hostname); } catch { return false; }
}

/**
 * 가상 머신이 쓸 메모리(GB). 한 번 쓴 메모리는 가상 머신을 끌 때까지 이 컴퓨터로 돌아오지 않아서 일부만 준다.
 *  보통은 절반이고 32GB 를 넘지 않는다. 8GB 컴퓨터에서는 운영체제와 다른 앱이 쓸 만큼을 먼저 남긴다(#6824). 사람은 이 컴퓨터의 4분의 3까지 고를 수 있다.
 */
export function guestMemory(memoryMb) {
  const gb = memoryMb / 1024, usual = gb < 12 ? 3 : Math.min(32, Math.round(gb / 2));
  return { usual, choices: [...new Set([2, 3, 4, 5, 6].map((n) => Math.round(gb * n / 8)).filter((n) => n >= 3).concat(usual))].sort((a, b) => a - b) };
}
/**
 * 가상 머신의 크기. 쉬는 가상 CPU 는 비용이 거의 없어 넉넉히 준다. memoryGb 는 사람이 고른 메모리다. 이 컴퓨터에서 고를 수 있는 값이 아니면(메모리를 뺐다) 보통 값을 쓴다.
 *  sessionMemMb 는 보통 세션의 크기다. 세션 하나의 상한이 아니다. 상한은 게스트가 줄 수 있는 만큼 연다(lvly-cloud guestconfig brokerEnv).
 */
export function guestSize({ cpus, memoryMb }, memoryGb = null) {
  const n = Math.max(2, Math.min(32, cpus >= 6 ? cpus - 2 : cpus)), m = guestMemory(memoryMb);
  return { cpus: n, memoryMb: (m.choices.includes(memoryGb) ? memoryGb : m.usual) * 1024, sessionCpus: Math.min(4, n), sessionMemMb: 2048, reserveMb: 600 };
}
/** 이만큼을 잡지 못했을 때 다음으로 해 볼 크기(MB). 더 줄일 수 없으면 null. */
export const smallerMemory = (mb) => (mb > 3072 ? Math.max(3072, Math.floor(mb * 3 / 4096) * 1024) : null);

/** 계정마다 설정과 디스크를 따로 둔다. 같은 컴퓨터에서 계정을 바꿔도 앞 사람의 파일이 보이지 않는다. */
export const accountKey = (gateway, member) => createHash("sha256").update(`${new URL(gateway).origin}|${member}`).digest("hex").slice(0, 16);

/** 연결한 폴더가 세션에 보이는 이름. 겹치면 번호를 붙인다. */
export function folderName(path, taken = []) {
  const base = (String(path).split(/[\\/]/).filter(Boolean).pop() || "폴더").normalize("NFC").replace(/[\0-\x1f\x7f]/g, " ").replace(/^\.+/, "").trim().slice(0, 60) || "폴더";
  let name = base;
  for (let i = 2; taken.includes(name); i++) name = `${base} (${i})`;
  return name;
}

/** 켜 둘 까닭이 없어진 지 오래됐나. 세션이 하나라도 있으면 끄지 않는다. */
export const IDLE_STOP_MS = 10 * 60_000;
export function shouldStop({ sandboxes, busySince, now, idleMs = IDLE_STOP_MS }) {
  return sandboxes === 0 && Number.isFinite(busySince) && now - busySince >= idleMs;
}

const HEX = /^[0-9a-f]{64}$/;
/** 앱에 들어 있는 배포 명세를 읽는다. 이 기기의 것이 없거나 꼴이 틀리면 null 이다. */
export function readRelease(raw, key) {
  const p = raw?.platforms?.[key];
  const name = /^[a-z0-9][a-z0-9._-]{0,60}$/;
  if (!p || typeof raw.version !== "string" || !/^[a-z0-9][a-z0-9.-]{0,40}$/.test(raw.version)) return null;
  let base; try { base = new URL(raw.base); } catch { return null; }
  if (base.protocol !== "https:" || !base.pathname.endsWith("/")) return null;
  if (!Array.isArray(p.files) || !p.files.length || !p.files.every((f) => name.test(f.name) && (f.asset === undefined || name.test(f.asset)) && HEX.test(f.sha256) && Number.isSafeInteger(f.size) && f.size > 0 && (f.unpack === undefined || name.test(f.unpack)))) return null;
  if (!/^[a-z0-9]{8,16}$/.test(p.session) || !Array.isArray(p.harnesses)) return null;
  return { version: raw.version, base: base.href, key, session: p.session, files: p.files, harnesses: p.harnesses, bytes: p.files.reduce((n, f) => n + f.size, 0) };
}
