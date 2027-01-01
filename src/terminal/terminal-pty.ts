// 중앙 박스 — WebSocket ↔ node-pty 브리지. /terminal/ws?session=<id> 업그레이드를 받아
// ticket 쿠키(userId 보유)로 인증 + 세션 소유권 확인 후, node-pty 로 tmux 를 스폰해 브라우저 xterm.js 와 연결.
//
// 기본은 tmux "control mode"(`-CC`) — tmux 가 화면을 그려주는 대신 텍스트 프로토콜(%output/%begin…)로
//  pane 출력을 보내고, 브라우저(xterm.js)가 직접 렌더 + 스크롤백을 소유한다(= iTerm 처럼 휠 스크롤이
//  로컬 스크롤백을 직접 오르내림, resume/재출력이 신선하게 반영). 입력/리사이즈/백필은 클라가 "의도"만
//  보내고 서버가 안전한 tmux 명령(send-keys -H / refresh-client -C / capture-pane)으로 번역한다 —
//  클라가 임의 tmux 명령(kill-server 등)을 주입하지 못하게 명령 구성을 서버에 가둔다.
// TERMINAL_LEGACY_ATTACH=1 이면 옛 방식(plain `tmux attach`, tmux 가 화면 painting + copy-mode 스크롤)으로 폴백.
// ws 종료 = attach 클라만 종료(tmux 세션은 영속). 셸 미경유(argv).
import { spawn as ptySpawn } from "node-pty";
import { spawn as cpSpawn, execFile as cpExecFile } from "node:child_process";   // psmux 파이프 attach 백엔드(#1541) + 유령 attach detach-client
import { promisify } from "node:util";
import { logger } from "../log.js";
import os from "node:os";
import path from "node:path";
import { accessSync, constants as fsConstants } from "node:fs";
import { TMUX_BIN } from "./terminal-sessions.js";
import { isPsmuxBin } from "./catalog.js";   // #1791 — 정의가 catalog(leaf)로 내려갔다(위 재수출과 짝)
import { codexPaneScrollbackOption, tmuxExecArgv } from "./tmux-exec.js";
import { muxAttachPrefix } from "./mux-generations.js";   // #4931 — 노드 tmux 세대(그 세션이 사는 서버로 붙는다)
import { onNode, tmuxArgvFor } from "../exec-topology.js";   // #3545 — 소유 프로세스가 죽은 뒤엔 argv 를 슬러그로 **다시** 지어야 한다(렉시컬 캡처가 같이 사라졌다)
import { noticeUnusable } from "./window-heal.js";

// attach 가 실제로 쓰는 소켓 표면 — 게이트웨이 로컬은 실 WebSocket, 노드 에이전트(#869)는 게이트웨이행
//  단일 WSS 위의 '채널 어댑터'가 이 인터페이스를 구현해 같은 attach 로직(tmux -CC · 큐잉 · 정리)을 재사용한다.
export interface AttachSocket {
  send(data: Buffer | string): void;
  close(code?: number, reason?: string): void;
  on(event: "message" | "close" | "error" | "pong", listener: (...args: any[]) => void): void;
}

export type TicketLookup = (cookieHeader?: string) => { userId: string } | null;

const CONTROL_MODE = process.env.TERMINAL_LEGACY_ATTACH !== "1"; // 기본 control mode, =1 이면 plain attach 폴백
/** #4931 — attach 전 세대 찾기(has-session)의 호출 하나 상한. 로컬 유닉스 소켓이라 tmux-exec 의 로컬 상한과 같은 값이다. */
const ATTACH_LOCATE_TIMEOUT_MS = 5_000;
/** #4931 — attach 를 띄우기 전에 온 메시지를 쥐는 상한. 첫 크기·몇 글자 입력이면 충분하다 — 넘치면 버린다(무한히 쌓이지 않게). */
const EARLY_MSG_MAX = 256;
const execFileP = promisify(cpExecFile);

// ── attach PTY 수명 관리(#687 PTY 누수) ──
// 배경: attach 는 브라우저 WS 하나당 node-pty(`tmux -CC attach`) 1개 = **PTY 1개**를 뜬다. 이건 term.kill() 로만
//  회수되고, kill 은 ws 의 'close'/'error' 에서만 돈다. 그런데 (1) 노트북 절전·네트워크 끊김·프록시 타임아웃으로
//  TCP 가 '반쯤 열린' 채 사라지면 서버 ws 는 'close' 를 영영 안 받아 PTY 가 좀비로 남고(프론트는 자동 재연결하며
//  새 PTY 를 또 뜬다 → 한 세션에 뷰어 수백), (2) 게이트웨이가 재시작되면 node-pty 자식들이 init(PPID 1)로
//  재부모화돼 살아남아 PTY 를 영구 점유한다. 실측(고객사 A 박스): 세션 ~30개에 좀비 attach 3164개 → PTY 고갈.
// 대응: ⓐ WS ping/pong heartbeat 로 죽은 소켓을 주기적으로 terminate(→ close → kill), ⓑ 종료 시 살아있는 PTY 일괄
//  kill(고아 방지), ⓒ 시작 시 이전 인스턴스가 남긴 고아 attach 회수.
// 후속(2026-07-27) — ⓐ~ⓒ 로 안 잡히는 축이 둘 더 있었다. 둘 다 '프로세스 개수'만 보면 안 보이고, 플랫폼별로 갈린다:
//  (3) **SIGHUP 무효(리눅스에서 발현)**: node-pty kill() 의 기본 시그널은 SIGHUP 인데 tmux control-mode(-CC)
//      클라이언트가 이를 무시한다(tmux 3.2a 실측 — SIGHUP=생존 / SIGTERM·SIGKILL=사망). 즉 ⓐ 는 죽은 소켓을
//      '검출'까지만 하고 '회수'에서 실패했다(고객사 A 박스: 라이브 WS 5개인데 attach 339개 생존). node-pty 는 kill
//      실패를 삼키므로 "보냈다=죽었다"로 가정할 수 없다 → cleanup 이 SIGTERM 을 **명시**한다(아래).
//  (4) **네이티브 fd 누수(macOS 에서 발현)**: node-pty 1.1.0 의 pty_posix_spawn(`#if __APPLE__`)이 부모가 연
//      slave fd 와 low_fds[0] 을 닫지 않아 attach 1회당 fd 가 2개씩 영구 잔류했다(dev 맥미니: ptmx 476 / revoked
//      462 → kern.tty.ptmx_max 511 소진 → ssh 조차 PTY 할당 실패). 자식은 정상 종료하므로 고아 프로세스가 0이라
//      ⓒ 에 안 걸리고, JS 로는 회수도 불가하다(kill·destroy 모두 무효 — 잔류 fd 2개 동일 실측). upstream 이
//      close(slave) + low_fds 정리 off-by-one 을 고친 **1.2.0-beta.10+** 로 올려 해결한다(package.json).
// ── attach 백엔드 (#1541) ─────────────────────────────────────────────────────
// tmux 는 `attach` 에 tty 를 요구하므로 node-pty 로 띄운다. 그런데 **Windows 노드의 멀티플렉서(psmux)는
//  정반대**다 — PTY 위에서 control mode 가 **아무것도 내보내지 않는다**(실측: 같은 node-pty 로 cmd.exe·
//  powershell·psmux plain attach 는 모두 데이터가 흐르는데 `-CC` 만 0바이트). 반면 **파이프로 붙이면 정상**이고
//  (`%begin`/`%end`/`%output` 수신 확인), psmux 는 attach 에 tty 를 요구하지도 않는다.
//  → 그 조합에서만 파이프로 붙인다. 인터페이스를 node-pty 와 같게 맞춰 **아래 attach 로직은 한 벌로** 유지한다.
//  ⚠ resize 가 갈린다: PTY 는 창 크기를 커널에 알려야 하지만, control mode 는 크기를 `refresh-client -C w,h`
//   명령으로 전달한다(resizeToRefresh). 그래서 파이프 백엔드의 resize 는 no-op 이 맞다 — 실제 통지는 이미
//   control 스트림으로 나간다.
export interface AttachTerm {
  onData(cb: (d: Buffer) => void): void;
  onExit(cb: () => void): void;
  write(s: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
/** psmux 판정 — 정의는 catalog.ts(leaf)로 내렸다(#1791, tmux-exec 의 sessionGone 도 쓴다). 종전 import 경로를 위해 재수출. */
export { isPsmuxBin } from "./catalog.js";

/** 이 디렉터리로 **들어갈 수 있나**(chdir 권한 = 디렉터리의 x 비트). 자식이 exec 직전에 할 일을 부모가 미리 묻는다. */
function dirEnterable(dir: string): boolean {
  try { accessSync(dir, fsConstants.X_OK); return true; } catch { return false; }
}

/**
 * attach pty 의 작업디렉터리 — **홈에 못 들어가면 루트로 떨어진다.**
 *
 * attach 는 tmux **클라이언트**일 뿐이라 이 cwd 는 세션 pane 에 아무 영향이 없다(attachSession 머리말).
 *  그래서 종전엔 «게이트웨이가 늘 접근 가능한 서버 홈» 이라는 전제로 `os.homedir()` 를 그냥 넘겼다.
 *
 * ⚠ 그 전제가 **세션 호스트에서 깨졌다**(실측 2026-09-08, 매니지드 lively-46e3 · #2600 T2 (d) d4):
 *  유닛이 준 홈 `/var/lib/lvly-sesshost/<slug>` 는 그 uid 소유였지만 **부모**가 root 0700 이라 통과(x)가
 *  안 됐다. 그러면 node-pty 자식이 exec 직전 `chdir` 에서 죽으며 pty 로 **`chdir(2) failed.: Permission denied`
 *  한 줄만 뱉는다** — 사람 화면엔 시도할 때마다 그 줄이 하나씩 쌓이고 세션은 영영 안 붙는다.
 *  서버 로그에는 아무것도 안 남는다(자식이 낸 문자열이라 이쪽은 «attach 가 곧 끝났다» 로만 보인다).
 *
 * 아무 의미도 없는 값 하나 때문에 attach 가 통째로 죽는 자리다 — **못 들어가면 포기하지 말고 내려간다.**
 *  같은 기제를 `tmux -c` 에서 한 번 밟았고(#524) 그때는 «주지 않는 것» 으로 고쳤다. 여기는 줘야 하는
 *  자리라 «들어갈 수 있는 것을 준다» 로 고친다.
 *
 * ⚠ 폴백이 **묻히지 않게** 호출부가 한 번 경고한다 — 이번 사고의 절반은 «진단이 아무 데도 안 남은 것» 이었다.
 */
export function attachCwd(home: string = os.homedir(), canEnter: (dir: string) => boolean = dirEnterable): string {
  if (home && canEnter(home)) return home;
  //  루트는 POSIX 에서 늘 통과 가능하고(윈도우도 드라이브 루트는 열려 있다), 무엇보다 **이 값이 무엇이든
  //   attach 의 의미는 안 바뀐다.** 진짜 cwd 를 고르는 자리가 아니라 «죽지 않을 값» 을 고르는 자리다.
  //  ⚠ 루트를 **홈에서 파생**한다 — `process.cwd()` 는 런타임 쓰기 경로 가드레일이 막는다(ops/state-dir).
  //   그 규칙이 아니어도 홈 쪽이 맞다: 그 홈이 앉은 볼륨의 루트라야 «같은 자리의 한 칸 위» 다.
  return path.parse(home || "").root || path.sep;
}

let attachCwdFellBack = false;   // 폴백 경고는 프로세스당 한 번(그 상태는 지속적이라 매 attach 마다 찍으면 로그가 덮인다)

function spawnAttachTerm(bin: string, args: string[], env: Record<string, string>): AttachTerm {
  const cwd = attachCwd();
  if (cwd !== os.homedir() && !attachCwdFellBack) {
    attachCwdFellBack = true;
    logger.warn({ home: os.homedir(), cwd }, "attach cwd: 홈에 들어갈 수 없어 루트로 떨어진다 — attach 는 계속된다(#524 계열)");
  }
  if (!isPsmuxBin(bin)) {
    // encoding:null → onData 가 Buffer(raw 바이트). 아래 relay 가 디코드하지 않는 이유는 attachSession 주석 참조.
    const t = ptySpawn(bin, args, { name: "xterm-256color", cols: 80, rows: 24, cwd, env, encoding: null });
    return {
      onData: (cb) => { t.onData((d) => cb(d as unknown as Buffer)); },
      onExit: (cb) => { t.onExit(() => cb()); },
      write: (s) => t.write(s),
      resize: (c, r) => { try { t.resize(c, r); } catch { /* 이미 종료 */ } },
      kill: (sig) => t.kill(sig),
    };
  }
  const c = cpSpawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let exited = false;
  const fire = new Set<() => void>();
  const done = (): void => { if (exited) return; exited = true; for (const f of fire) f(); };
  c.on("exit", done);
  c.on("error", done);
  return {
    onData: (cb) => { c.stdout?.on("data", (d: Buffer) => cb(d)); },
    onExit: (cb) => { fire.add(cb); if (exited) cb(); },
    write: (s) => { try { c.stdin?.write(s); } catch { /* 파이프 닫힘 */ } },
    resize: () => { /* control mode 가 refresh-client 로 통지한다 — 파이프엔 창 크기 개념이 없다 */ },
    kill: (sig) => { try { c.kill((sig as NodeJS.Signals) || "SIGTERM"); } catch { /* 이미 종료 */ } },
  };
}

const liveTerms = new Set<AttachTerm>();  // 이 인스턴스가 띄운 살아있는 attach 클라 — 종료 훅이 일괄 kill 한다.
// #3905 — 끊긴 중계를 다시 붙이려고 걸어 둔 타이머 → 그 소켓을 닫는 손(종료 훅이 한꺼번에 거둔다)과 «종료 중» 표지(아래 «끊긴 중계 흡수»).
const pendingReattach = new Map<NodeJS.Timeout, () => void>();
let attachShuttingDown = false;

// ── 유령 attach 정리(#2148) ────────────────────────────────────────────────
// **원격 tmux(매니지드)에서는 `term.kill()` 이 attach 클라이언트를 죽이지 못한다.**
//  중계(LIVELY_TMUX_EXEC)는 `docker exec` 로 tmux 컨테이너 **안에** attach 를 띄운다. WS 가 닫혀
//  중계 프로세스를 SIGTERM 하면 죽는 건 **중계뿐**이고, 컨테이너 안 `tmux -CC attach` 는 그대로 산다
//  (도커는 exec 클라이언트가 끊겨도 exec 을 죽이지 않고, control-mode 클라는 SIGHUP 을 무시한다 — 위 (3)).
//  그래서 탭이 재연결할 때마다 클라이언트가 하나씩 쌓인다.
//
//  실측(2026-08-27 app.lvly.io): 세션 하나에 `tmux -CC attach` 가 6~7개(경과 07:46~08:54로 흩어짐).
//  `session_attached` 가 영구히 >0 이 되어 **코어 리퍼의 불변식 ②(attached 면 제외)가 영원히 발동**했다 —
//  유휴 6~8시간 세션이 어느 회수 경로로도 안 걷혔다. #1445 의 'attach 방치'보다 나쁘다: 사람이 탭을
//  닫아도 안 풀린다.
//
//  고치는 자리는 여기다 — **그 세션의 마지막 WS 가 닫힐 때** 남은 클라이언트를 끊는다.
//  · 마지막일 때만 하는 이유: 세션 공유(session-share)로 두 사람이 같은 판을 볼 수 있다.
//    WS 가 하나라도 남아 있으면 그 클라이언트는 유령이 아니다.
//  · `detach-client -s <세션>` 은 그 세션의 **모든** 클라이언트를 끊는다 — WS 가 0인 시점이라 정확히 유령만 남는다.
//  · 로컬 tmux(셀프호스트)에서도 무해하다: term.kill 로 이미 클라가 사라졌으므로 끊을 대상이 없다(no-op).
const attachRefs = new Map<string, number>();

/** attach 시작 — 이 세션의 살아있는 WS 수를 1 늘린다. (테스트가 상태를 만들 수 있게 export) */
export function acquireAttachRef(id: string): void {
  attachRefs.set(id, (attachRefs.get(id) ?? 0) + 1);
}
/** attach 종료 — 1 줄이고, **이 세션의 마지막이었나**를 답한다(순수 카운팅, 테스트 대상). */
export function releaseAttachRef(id: string): boolean {
  const n = (attachRefs.get(id) ?? 1) - 1;
  if (n > 0) { attachRefs.set(id, n); return false; }
  attachRefs.delete(id);
  return true;
}
/** 테스트·진단용 — 지금 이 세션에 잡혀 있는 WS 수. */
export function attachRefCount(id: string): number { return attachRefs.get(id) ?? 0; }

/**
 * 남은 attach 클라이언트를 끊는다. **비치명**(실패해도 회수는 리퍼의 attach TTL 안전망이 받는다).
 * argv 는 attach 를 띄울 때 쓴 것을 **그대로 재사용**한다 — 중계 argv 는 요청 컨텍스트(테넌트 슬러그)를
 *  읽어 만들어지는데, ws 'close' 콜백은 그 컨텍스트 밖이라 여기서 다시 만들면 던진다.
 */
function detachGhostClients(bin: string, prefix: string[], id: string, env: Record<string, string>): void {
  void execFileP(bin, [...prefix, "detach-client", "-s", id], { timeout: 5000, env, windowsHide: true })
    //  #2625 T1 — **실패를 삼키지 않고 남긴다**(동작은 그대로 비치명). 종전엔 «안 불렸다» 와
    //   «불렸는데 중계가 404·타임아웃으로 죽었다» 가 둘 다 완전히 조용해, 유령이 쌓이는 20분을
    //   들여다봐도 어느 쪽인지 물어볼 자리가 없었다.
    //  #3545 — 다만 «끊을 것이 없었다» 는 **실패가 아니다**(아래 nothingToDetach). 그걸 warn 으로
    //   남기면 정상 경로가 매번 빨간 줄을 찍어, 진짜 실패가 그 잡음에 묻힌다(프로덕션 실측:
    //   워커가 죽으면 릴레이가 함께 죽어 이미 걷힌 뒤라, 이 자리는 거의 항상 «없음» 으로 온다).
    .catch((err) => {
      const msg = (err as Error)?.message ?? String(err);
      if (nothingToDetach(msg)) { logger.info({ id }, "유령 attach 정리 — 끊을 클라이언트가 없었다"); return; }
      logger.warn({ id, err: msg }, "유령 attach 정리 실패");
    });
}

/**
 * `detach-client` 가 «할 일이 없었다» 로 끝났나 (순수 — 표를 시험이 지킨다) (#3545).
 *
 * tmux 는 이 둘을 **비-0 종료코드**로 알린다. 그런데 둘 다 우리가 원하던 상태(그 세션에 붙어 있는
 *  클라이언트가 없다)라 **성공과 구별할 이유가 없다**:
 *   · `no current client`  — 그 세션에 클라이언트가 하나도 없다
 *   · `can't find session` / `session not found` — 세션 자체가 이미 갔다(유령도 함께 갔다)
 *
 * ⚠ 그 밖은 전부 warn 으로 남긴다 — 중계 404·타임아웃·권한처럼 **정말 못 끊은** 경우가 여기 온다.
 *  「모르면 시끄럽게」가 이 자리의 규율이다(#2625 T1 이 조용함 때문에 1년 가까이 못 본 자리다).
 */
export function nothingToDetach(errMessage: string): boolean {
  return /no current client|can'?t find session|session not found|no such session/i.test(errMessage);
}

/**
 * attach·유령정리가 쓰는 env. 게이트웨이가 launchd/nohup 로 떠 LANG 이 없으면 tmux 클라이언트가 utf8=0 으로
 *  잡혀 한글(멀티바이트) 렌더가 깨진다 — UTF-8 로케일을 강제한다(`tmux -u` 와 이중 보장).
 */
function attachEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  if (!/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || "")) {
    env.LANG = "en_US.UTF-8";
    env.LC_CTYPE = "en_US.UTF-8";
  }
  return env;
}

/**
 * 유령 attach 정리 — **소유 프로세스가 죽어 렉시컬 argv 가 남아 있지 않은 자리**용 진입점 (#3545).
 *
 * 위 `detachGhostClients` 는 attach 를 띄울 때 붙잡아 둔 argv 를 그대로 쓴다(그게 테넌트 격리 근거 ② 다 —
 *  `session-host.ts` 머리말). 그런데 attach 워커가 **소켓을 쥔 채 죽으면** 그 클로저도 같이 사라진다.
 *  그때 끊을 수 있는 것은 살아남은 게이트웨이뿐이고, 게이트웨이에는 argv 가 없다 — 그 세션의 **테넌트
 *  슬러그**로 다시 지어야 한다. 조립 규칙은 한 곳(`tmuxArgvFor`)이라 두 벌이 되지 않는다.
 *
 * ⚠ 중계 배포인데 슬러그가 없으면 `tmuxArgvFor` 는 **던진다**(배선 버그를 로컬 tmux 로 폴백해 숨기지
 *  않는다는 그쪽 규약). 여기는 비치명 경로라 잡아서 남기고 넘어간다 — 다만 **조용히**는 아니다.
 */
export function detachGhostClientsForSession(id: string, slug: string | null): void {
  let argv: string[];
  try { argv = tmuxArgvFor(slug, TMUX_BIN); }
  catch (err) {
    logger.warn({ id, slug: slug ?? "", err: (err as Error)?.message ?? String(err) }, "유령 attach 정리 불가 — tmux argv 조립 실패");
    return;
  }
  const [bin, ...prefix] = argv.length ? argv : [TMUX_BIN];
  detachGhostClients(bin!, prefix, id, attachEnv());
}

// 스폰 실패 폭주 차단(#869) — node-pty spawn 이 반복 실패하면(예: 노드에서 fd 고갈 EMFILE) 매 실패가 pty fd 를 새게 해
//  가속 붕괴한다(실측: 노드 에이전트 fd 1543개, 10K 실패). 세션별 최근 연속 실패를 세어 임계 초과 시 **스폰 자체를 건너뛰고**
//  즉시 닫는다 — 할당을 안 하니 누수 원천 차단(정상 스폰 1회로 스트릭 리셋). 브라우저 재연결은 하되 pty 는 안 뜬다.
const spawnFailStreak = new Map<string, { n: number; at: number }>();
const SPAWN_FAIL_WINDOW_MS = 60_000, SPAWN_FAIL_MAX = 8, SPAWN_COOLDOWN_MS = 30_000;

// 컨트롤 명령 전송 함수 타입. 시작 레이스(아래) 때문에 'term 직접 쓰기'가 아니라 attach 가 주는 버퍼링 send 를 쓴다.
type SendCmd = (line: string) => void;

// ── 클라 의도 → 안전한 tmux 명령(순수 함수, 테스트 대상). d/c/r/n 은 모두 서버가 검증·인코딩 →
//  클라가 임의 tmux 명령(kill-server 등)을 주입할 수 없다(입력은 hex 로만 인코딩되어 개행/공백 인젝션 불가).
// 입력 d: UTF-8 바이트로 hex 인코딩해 `send-keys -H`(과도하게 긴 명령줄 방지 위해 512B 청크 → 명령 배열).
/**
 * attach 요청을 닫아야 하는가, 닫는다면 어떤 코드로(순수 — 표를 테스트가 지킨다).
 *
 * 두 축이 **따로** 논다는 게 요점이다:
 *  · `ok`   = 붙을 **권한**이 있나(canAttach). 이 판정은 DB desired-state 우선이라 **죽은 세션도 통과**한다.
 *  · `gone` = 그 세션이 정말 **끝났나**(tmux 확답 — 판정 불가는 false, #835).
 *
 * 그래서 권한만 보고 붙이면 죽은 세션에 붙으러 온 클라가 종료 확답을 못 받아 영원히 재연결한다
 * (2026-08-26 실측: 화면에 "can't find session" 한 줄, 새로고침해야 복원). 둘 다 봐야 한다.
 *
 * 반환 null = 통과. 4410 = 세션 종료 확답(클라는 재연결을 멈추고 복원으로 간다).
 * 4403 = 권한 없음 **또는 판정 불가**(클라는 몇 번 더 재시도 — 살아있는 세션을 '종료됨'으로
 * 오인하는 건 재연결 반복보다 나쁘다).
 */
export function attachClose(ok: boolean, gone: boolean): { code: number; reason: string } | null {
  if (ok && !gone) return null;
  return gone ? { code: 4410, reason: "session-gone" } : { code: 4403, reason: "no-access" };
}

export function inputToSendKeys(d: string): string[] {
  const bytes = Buffer.from(d, "utf8");
  const cmds: string[] = [];
  for (let i = 0; i < bytes.length; i += 512) {
    const hex = bytes.subarray(i, i + 512).toString("hex").replace(/(..)/g, "$1 ").trim();
    if (hex) cmds.push(`send-keys -H ${hex}`);
  }
  return cmds;
}
// ── psmux 입력 경로 (#1541 · #3904) — 같은 의도를 **다른 표면**으로 보낸다 ─────────────────
// psmux 3.3.7 은 `send-keys -H`(hex 바이트)를 **받지 않는다**(`-H 41 42 43` → 화면에 `41 42 43` 리터럴 — 3.3.8 에서
//  구현됐다, 업스트림 688db46). 그래서 tmux 표준 키 표기 `0xNN` 을 쓰는데 **인코딩 단위가 바이트가 아니라 코드포인트**여야 한다:
//   UTF-8 바이트(`한`=ed 95 9c) → `íU\` 로 깨짐 ❌ / 코드포인트(`한`=0xd55c) → `한` ✅ (BMP 밖 이모지도 정상)
// 인젝션 안전성 — 값이 전부 `0x…` 토큰이라 `;kill-server;` 를 쳐도 서버가 살고 화면엔 리터럴로만 도달한다(실측).
//  `-l`(리터럴)로 바꿔 보안 경계를 새로 그릴 필요 **없다**.
const SENDKEYS_CHUNK = 512;    // 한 명령에 싣는 키 토큰 수 — 토큰 최대 8자라 ~4.6KB(Windows 명령줄 한도 32767자 대비 여유)
/**
 * 입력 d → `psmux send-keys` **argv 배열들**(순수 함수). 셸을 안 거치므로 argv 요소는 인용 불요.
 *
 * ⚠ 토큰 폭은 **2자리 이상**으로 고정한다. 실측에서 통과가 확인된 형태는 `0x0d`·ASCII 자연폭(2자리)·
 *  `0xd55c`·`0x1f680` 뿐이고 1자리(`0x3`)는 미검증이다 — Ctrl-C(0x03)·Tab(0x09) 이 안 먹으면 터미널을
 *  통째로 못 쓴다. 검증된 폭 안에 머무는 게 맞다.
 */
export function inputToSendKeysArgv(id: string, d: string): string[][] {
  const toks: string[] = [];
  for (const ch of d) toks.push("0x" + (ch.codePointAt(0) as number).toString(16).padStart(2, "0")); // for..of = 코드포인트 단위(서로게이트 쌍 보존)
  const out: string[][] = [];
  for (let i = 0; i < toks.length; i += SENDKEYS_CHUNK) out.push(["send-keys", "-t", id, ...toks.slice(i, i + SENDKEYS_CHUNK)]);
  return out;
}
/**
 * 입력 d → psmux **제어 스트림에 쓸 줄들**(순수 함수). 프로세스를 띄우지 않는다(#3904).
 *
 * 종전(#1541)엔 0xff 를 넘는 토큰(한글·이모지)이 섞인 입력만 `psmux send-keys` **CLI 프로세스**로 보냈다.
 *  «제어 스트림은 4자리 hex 를 못 받는다»는 실측 때문이었는데, 원인은 파서가 아니라 제어 모드의 **send 합치기**
 *  (`coalesce_send_commands`)였다. 3.3.7 은 합친 바이트를 글자 하나씩 latin-1 로 옮겨 `send -lt '<…>'` 로 다시
 *  파싱하므로 UTF-8 이 한 번 더 인코딩된다(`send 0x4e2d` → `ä¸­` — 업스트림 688db46 이 3.3.8 에서 고친 결함).
 *  0xff 이하는 latin-1 과 같아서 멀쩡했고, 그래서 **영문은 빠른데 한글만 느린** 입력이 됐다(Windows 프로세스 기동이
 *  글자마다 끼었다).
 * 합치기는 `-N`·`-R`·`-X`·`-p` 가 붙은 send 를 **건너뛴다**(3.3.7·3.3.8 `decode_send_command` 동일). 건너뛴 명령은
 *  일반 send-keys 처리기로 가는데, 거기는 `0xNNNN` 을 곧장 글자로 바꿔 한 번에 쓴다. 그래서 0xff 를 넘는 토큰이 실린
 *  줄에만 `-N 1`(반복 1회 = 뜻이 안 바뀐다)을 붙인다. 0xff 이하만 실린 줄은 종전 형식 그대로다(#1541 이후 실사용 경로).
 * ⚠ 형식을 바꾸면 실기기(psmux)에서 다시 재야 한다 — `scripts/psmux-input-probe.mjs` 가 이 함수와 같은 줄을 보낸다.
 */
export function psmuxInputLines(id: string, d: string): string[] {
  return inputToSendKeysArgv(id, d).map(([cmd, flag, target, ...toks]) =>
    (toks.some((tk) => tk.length > 4) ? [cmd, "-N", "1", flag, target, ...toks] : [cmd, flag, target, ...toks]).join(" "));
}
/**
 * psmux 입력 싱크 — 입력을 받은 즉시 제어 스트림에 쓴다(#3904). 타이머·체인·프로세스가 없다.
 *  tmux 경로(`send-keys -H`)와 같은 모양이라 입력과 백필·상태 명령이 **부른 순서대로** 나간다.
 *  (종전 입력 펌프의 16ms 디바운스·직렬 체인은 비동기 CLI 호출의 순서를 지키려던 것이라 CLI 와 함께 걷었다.)
 */
export function psmuxInputSink(id: string, write: SendCmd): { sendInput(d: string): void } {
  return { sendInput: (d) => { for (const line of psmuxInputLines(id, d)) write(line); } };
}

// 리사이즈: control-mode 클라 크기(= tmux 창 크기 결정). 1..2000 클램프.
// ⚠ 구분자가 백엔드마다 다르다(#1541 실측). tmux 는 `WxH`·`W,H` 를 **둘 다** 받지만(3.6a 확인),
//  **psmux 는 콤마만** 받고 `WxH` 는 **오류도 없이 조용히 무시**한다(psmux 3.3.7 실측:
//  `-C 120x40` → 창 그대로 120x30 / `-C 120,40` → 120x40). 조용한 무시라 종료코드·%error 로는 안 잡히고,
//  증상은 "웹터미널 크기가 브라우저를 안 따라간다"로만 나타난다.
//  콤마는 tmux 3.2 에서 도입됐다 — 우리는 tmux 하한을 못 박지 않았으므로(배포판이 주는 걸 쓴다: Debian 11=3.1c)
//  tmux 경로는 **손대지 않고** psmux 일 때만 콤마로 보낸다. 한쪽으로 통일하는 건 하한을 정한 뒤에 할 일이다.
export function resizeToRefresh(c: number, r: number, sep: "x" | "," = "x"): string {
  const cc = Math.min(Math.max(1, Math.trunc(c)), 2000), rr = Math.min(Math.max(1, Math.trunc(r)), 2000);
  return `refresh-client -C ${cc}${sep}${rr}`;
}
// 백필: -p stdout, -e 색/속성 이스케이프 보존, -q 조용히, -N 줄 끝 공백 보존(= 배경색으로 줄 끝까지
//  채운 셀을 유지 — Claude 프롬프트의 회색 배경 채움이 재접속 복원 때 잘리지 않게). -S -n ~ -E -: 히스토리~가시영역.
//  -J(#1117 버그B): 화면폭에 랩된 줄을 '논리적 한 줄'로 이어붙여 준다. 없으면 클라가 랩된 각 행을 별개 줄로 써서
//  xterm 이 isWrapped 를 못 매기고 → 백필된 문단을 드래그 복사하면 화면폭마다 가짜 개행이 박힌 텍스트가 클립보드에
//  들어간다(다른 창에 붙여넣으면 여러 줄로 깨짐 — 붙여넣기 오염 제보의 원인 축). -J 면 긴 줄을 클라 xterm 이 다시
//  랩하며 isWrapped 를 매겨 선택 복사가 원문 그대로 나온다(폭은 refresh-client -C 로 이미 클라와 일치).
export function captureCmd(n: number): string {
  const nn = Math.min(Math.max(0, Math.trunc(Number(n) || 0)), 100000);
  return `capture-pane -peqJN -S -${nn} -E -`;
}
// pane 실상태 질의 — capture-pane 백필은 '화면 텍스트'만 담고 DECSET(alt-screen 1049h·마우스모드 1003h)·커서위치는
//  담지 못한다. 그래서 클라(xterm)는 앱이 지금 alt-screen 인지·마우스모드인지·커서가 어디인지 '추측'할 수밖에 없어,
//  재접속 갭이나 다중 클라에서 앱의 mouse-off(1003l)·alt-off(1049l)를 놓치면 마우스가 stuck(이동마다 셸에 키 주입)
//  되거나 화면/커서가 어긋난다. tmux 는 pane 의 진짜 상태를 포맷 변수로 안다 → 마커 한 줄로 회수해 클라가 추측 대신
//  '동기화'하게 한다. 마커 프리픽스는 클라 control 파서가 '캡처 백필 블록'과 '상태 블록'을 구분하는 신호(화면 좌상단이
//  이 문자열로 시작할 확률=사실상 0). 출력 예: `__LTSTATE__ alt=1 any=1 btn=0 std=0 sgr=1 cx=39 cy=0 cmd=zsh`.
// cmd(#{pane_current_command}) 는 '지금 그 pane 의 foreground 프로세스' — 마우스 flag 가 **stale 인지** 가리는 유일한
//  단서다. tmux 는 앱이 켠 마우스모드를 앱이 죽어도 **영원히 안 지운다**(실측: 하드킬·미reset 후 셸로 돌아와도
//  mouse_any_flag=1 이 clear/명령실행에도 유지). 그래서 flag 만 믿고 클라 마우스모드를 되살리면, 앱이 없는 셸
//  프롬프트에 마우스 이동마다 리포트가 주입돼 garbage 가 쏟아지고 **새로고침해도 안 풀린다**(붙을 때마다 되살리므로).
//  셸은 마우스 트래킹을 켜는 일이 없다 → foreground 가 셸이면 그 flag 는 죽은 앱의 잔재다(클라가 이걸로 게이팅).
//  ⚠ cmd 는 반드시 **마지막** 토큰: 프로세스명에 공백이 있어도 앞 항목 파싱을 깨지 않는다.
export const STATE_MARKER = "__LTSTATE__";
const SHELL_EXE = String.raw`(?:powershell|pwsh|cmd|wsl|bash|zsh|sh|fish|dash|ksh|tcsh|csh|ash)(?:\.exe)?`;   // 클라 isShellCmd 와 같은 목록 + wsl
// mux= 는 **우리가 아는 사실**을 그대로 실어 보내는 리터럴이다(멀티플렉서가 그대로 되돌려준다).
//  왜 필요한가(실측 #1541): psmux 는 alt-screen 팬에 `capture-pane` 을 걸면 **제어 스트림 전체가 멈춘다**
//  (`%begin` 만 오고 `%end` 도, 그 뒤 어떤 `%output` 도 오지 않는다 — 실측 9초 무응답). 그러면 화면 복원은
//  물론이고 앱의 재그리기·리사이즈 응답까지 통째로 막혀 웹터미널이 하얀 화면으로 굳는다.
//  클라가 '이 백엔드에는 캡처를 걸면 안 된다'를 알아야 그 명령을 처음부터 보내지 않을 수 있다.
export function stateCmd(psmux = false): string {
  // psmux의 현재 명령은 Codex가 실행한 도구 프로세스로 바뀔 수 있다.
  // pane을 시작한 실행 파일이 Codex인지의 결과만 보낸다. 실행 인자는 브라우저에 보내지 않는다.
  const codexLaunch = psmux
    ? String.raw` codex_launch=#{m/ri:^(?:\x22(?:[^\x22]*[\\/])?codex(?:\.exe)?\x22|(?:[^\s\x22]*[\\/])?codex(?:\.exe)?)(?:\s|$),#{pane_start_command}}`
    : "";
  // #6739 — 같은 이유로 클로드도 도구를 실행하는 동안 현재 명령이 powershell 로 보고된다(psmux 3.4.0 실측).
  // 셸이 시작한 창(1)인지 앱이 직접 시작한 창(0)인지 알려야 클라가 «앱이 죽고 셸만 남았다» 와 가른다. 시작 명령이 비면 기본 셸이다. 한 문자열로 띄운 명령은 psmux 가 따옴표로 한 겹 더 싼다.
  const shellLaunch = psmux
    ? String.raw` shell_launch=#{m/ri:^\s*$|^\x22+(?:[^\x22]*[\\/])?${SHELL_EXE}(?:[\s\x22]|$)|^(?:[^\s\x22]*[\\/])?${SHELL_EXE}(?:\s|$),#{pane_start_command}}`
    : "";
  return `display-message -p '${STATE_MARKER} mux=${psmux ? "psmux" : "tmux"} alt=#{alternate_on} any=#{mouse_any_flag} btn=#{mouse_button_flag} std=#{mouse_standard_flag} sgr=#{mouse_sgr_flag} cx=#{cursor_x} cy=#{cursor_y}${codexLaunch}${shellLaunch} cmd=#{pane_current_command}'`;
}
// stale 마우스모드 복구 — tmux 가 아는 pane 상태 자체를 고친다(클라 게이팅은 이 클라의 garbage 만 막을 뿐,
//  tmux 의 잘못된 진실은 그대로라 다른 클라·실 터미널 attach 는 계속 flood 를 받는다).
//  pane 의 모드는 '그 pane 의 프로그램이 낸 출력'으로만 바뀐다 → tmux 명령으로는 손댈 수 없고, pane 의 tty 에
//  DECRST 를 직접 써야 한다. run-shell 이 #{pane_tty} 를 확장해주므로 제어스트림 한 줄로 가능(실측 확인:
//  any=1 sgr=1 → any=0 sgr=0, 화면 오염 0 — 비출력 시퀀스라 렌더에 아무것도 안 남는다).
//  ⚠ 클라 입력이 섞이지 않는 **고정 상수** 명령이다(주입면 없음). alt-screen(1049)은 건드리지 않는다 — 그건
//   화면 내용을 바꾸는 되돌리기 어려운 조작이라, 클라 표시 동기화(applyPaneState)로만 다룬다.
export function mouseResetCmd(): string {
  return `run-shell -b 'printf "\\033[?1000l\\033[?1002l\\033[?1003l\\033[?1005l\\033[?1006l\\033[?1015l" > #{pane_tty}'`;
}

// psmux: 주면 **그 백엔드용으로** 두 군데가 갈린다(#1541) — ① 입력은 `send-keys -H` 대신 그 싱크(psmuxInputSink —
//  코드포인트 줄)로, ② 리사이즈 구분자는 콤마. 둘 다 psmux 라는 **하나의 사실**에서 나오므로 인자 하나로 묶는다.
//  나머지(백필·상태·복구)는 두 경우 모두 control 스트림 그대로 — 응답(%begin/%end 블록)이 그 스트림으로
//  되돌아오므로 옮길 수 없다.
export type ControlMsg = { t?: string; d?: unknown; c?: unknown; r?: unknown; n?: unknown; st?: unknown };
export function handleControlMsg(send: SendCmd, msg: ControlMsg, psmux?: { sendInput(d: string): void }): void {
  if (msg.t === "i" && typeof msg.d === "string") {
    if (psmux) psmux.sendInput(msg.d);
    else for (const cmd of inputToSendKeys(msg.d)) send(cmd);
  } else if (msg.t === "r" && Number.isInteger(msg.c) && Number.isInteger(msg.r)) {
    //  #6174 — 터미널일 수 없는 크기(접힌 칸에서 잰 2×1 따위)는 받지 않는다. 받으면 window-size latest 인 tmux 가 **그 세션의 창 전체를** 그 크기로
    //   줄이고, 그 클라이언트가 떠난 뒤에도 그대로 남아 화면을 읽는 판정이 전부 눈이 먼다(window-heal.ts 머리말 · 운영 21일).
    //   선은 낮게 잡았다(10칸 · 2줄 미만) — 폰의 좁고 낮은 화면은 정상 통지다. 버린 통지는 화면이 모른다(그 칸은 어차피 못 쓰는 크기다).
    if (noticeUnusable(msg.c, msg.r)) return;
    send(resizeToRefresh(msg.c as number, msg.r as number, psmux ? "," : "x"));
  } else if (msg.t === "cap") {
    // 상태 블록은 '클라가 요청할 때만'(msg.st) 백필 직전에 보낸다. 옛 클라(캐시된 terminal.js)는 st 를 안 실어
    //  보내므로 상태 블록을 못 받고 → 마커(__LTSTATE__)를 화면에 출력하는 회귀가 없다(신·구 클라 버전 스큐 안전).
    if (msg.st) send(stateCmd(!!psmux));   // pane 실상태(alt/mouse/cursor/백엔드) → 클라가 동기화 후 렌더
    send(captureCmd(Number(msg.n)));
  } else if (msg.t === "st") {
    send(stateCmd(!!psmux));           // 상태만 동기화(재접속 시 — 스크롤백 truncate 없이 마우스/alt stuck·커서 어긋남 해소). 옛 클라는 st 를 안 보냄.
  } else if (msg.t === "mr") {
    // 클라가 'flag 는 마우스 ON 인데 foreground 는 셸' = stale 을 관측했을 때만 온다 → tmux 쪽 진실을 복구하고,
    //  고쳐진 상태를 곧바로 되돌려 클라가 확인(관측 없이 여는 경로 없음).
    send(mouseResetCmd());
    send(stateCmd(!!psmux));
  }
}

// 폴백(legacy plain attach): 옛 동작 — 입력 raw write, 리사이즈 pty.resize.
function handleLegacyMsg(term: AttachTerm, msg: { t?: string; d?: unknown; c?: unknown; r?: unknown }): void {
  if (msg.t === "i" && typeof msg.d === "string") term.write(msg.d);
  else if (msg.t === "r" && Number.isInteger(msg.c) && Number.isInteger(msg.r)) {
    try { term.resize(Math.max(1, msg.c as number), Math.max(1, msg.r as number)); } catch { /* race on close */ }
  }
}

// ── 끊긴 중계 흡수 (#3905) ──────────────────────────────────────────────────────
// **무엇이 끊나.** 매니지드의 attach 는 tmux 를 직접 띄우지 않는다 — 중계(`LIVELY_TMUX_EXEC` = tmux-relay)가 노드 브로커의
//  exec 로 세션 컨테이너 안 `tmux -CC attach` 에 스트림을 잇는다. 그 스트림은 **브로커 프로세스를 지난다.** 그래서 브로커가
//  재기동하면(브로커가 싣는 파일을 바꾼 배포마다 전 노드) 중계가 소켓을 잃고 끝나고, 종전엔 그 끝이 곧 `ws.close()` 였다 —
//  사람의 탭이 끊기고 브라우저 재연결 루프가 다시 붙었다.
//  실측(2026-09-11, 세션 호스트 전 테넌트 켜기 뒤): 브로커를 재기동한 배포 두 판에서 노드 경로 attach 가 창 안 1건·2건 끊겼다.
//  브로커 자신은 Stopping→Started 가 약 30ms 다 — **끊긴 것은 세션이 아니라 스트림 하나**다.
//
// **그래서 흡수한다.** 소켓(브라우저 채널)은 연 채로 두고, 같은 argv 로 attach 를 다시 띄워 **같은 채널에 잇는다.**
//  tmux 세션은 컨테이너 안에서 멀쩡하므로 새 클라이언트가 붙을 뿐이다. 브라우저에 보이는 것은 잠깐의 멈춤이다.
//
// **끊김과 끝을 가르는 축은 종료코드가 아니다.** 중계는 브로커 소켓이 닫히면 exit 0 으로 끝나는데(tmux-relay.cjs 의
//  `socket.on("close") → exit(0)`), tmux 가 스스로 끝나도 같은 0 이다. 가르는 것은 스트림이다 — tmux control 클라이언트는
//  스스로 끝날 때(세션 종료·detach·서버 종료) 스트림에 `%exit` 를 남긴다. 끊긴 스트림에는 그게 안 온다.
//  ⚠ `%exit` 는 **존중한다** — 누군가 의도해서 뗀 클라이언트(detach-client)를 몰래 다시 붙이면 그 의도를 우회한다.
//
// **브라우저 쪽 계약(web/standalone/terminal.ts makeControl) 때문에 지키는 것 셋:**
//  ① 브라우저는 WS 연결마다 파서를 새로 만들고 도입자(`\x1bP1000p`)를 **연결 첫머리에서만** 기대한다 → 다시 붙은 스트림의
//     도입자는 **떼고** 보낸다. 도입자 앞에 온 것(중계·tmux 의 오류 문구)은 control 스트림이 아니므로 아예 안 보낸다.
//  ② 끊긴 스트림은 줄 중간에서 멎었을 수 있다 → 이어 붙이기 전에 줄을 닫는다(`\n`). 반쪽 줄은 그 줄만 버려진다. 반쯤 온
//     `%begin` 블록은 브라우저가 1.5초 뒤 스스로 빠져나와 다시 그린다(blockLost) — 여기서 가짜 `%end` 를 꽂지 않는다
//     (반쪽 캡처가 백필로 처리되면 화면·스크롤백이 지워진다).
//     ⚠ 그 1.5초는 **원래 `%begin` 부터** 센다 — 빨리(250ms) 다시 붙으면 그 창 안에 온 **새 세대의 출력도** 블록에 삼켜졌다가
//      넛지로 다시 그려진다. 끊김이 블록 한가운데 떨어질 확률이 작고(블록은 명령 응답이라 짧다) 복구가 넛지 한 번이라 받아들인다.
//  ③ **재연결 경로와 같은 복구만** 한다 — 마지막 크기(`refresh-client -C`)를 다시 보내고 팬 상태를 한 번 묻는다(`st`).
//     백필(capture)은 안 한다: 브라우저의 백필은 화면·스크롤백을 비우고 쓰므로, 스크롤백을 지키는 것이 흡수의 이유와 어긋난다.
//     끊긴 동안 나온 출력은 오늘의 재연결과 똑같이 놓친다 — 앱의 다음 그리기가 채운다.
//
// ⚠ **대상은 좁다** — control 모드 + 중계를 거치는 attach + tmux(psmux 아님)뿐이다. 로컬 tmux(셀프호스트·멤버 PC)엔 그
//  끊김원이 없고, 첫 attach 가 control 스트림을 한 번도 못 연 경우(스폰 실패·세션 없음)는 종전대로 닫는다.
// ⚠ **상한이 있다** — 끊김 하나에 30초·12회. 못 붙으면 종전처럼 닫는다(브라우저 재연결 루프가 받는다). 다시 붙은 스트림이
//  10초를 못 버티고 또 끊기면 **같은 끊김**으로 센다 — 요동하는 브로커에 attach 를 끝없이 띄우지 않게.
// ⚠ 게이트(lvly-cloud `deploy/attach-cut-probe.sh`)가 아래 두 메시지를 **글자 그대로** 센다 — 바꾸면 거기도 바꿔라.
//  두 메시지 어디에도 «종료» 를 넣지 마라: 게이트는 `ws attach 종료` 를 부분일치로 절단으로 센다.
export const ATTACH_ABSORBED_MSG = "ws attach 흡수";
export const ATTACH_ABSORB_GAVE_UP_MSG = "ws attach 흡수 포기";
export const RELAY_REATTACH_DELAYS_MS: readonly number[] = [250, 500, 1_000, 2_000, 3_000];
export const RELAY_REATTACH_BUDGET_MS = 30_000;
export const RELAY_REATTACH_MAX = 12;
/** 다시 붙은 스트림이 이만큼 버틴 뒤 끊기면 **새 끊김**으로 센다(예산을 새로). 그보다 빨리 끊기면 같은 끊김의 연장이다. */
export const RELAY_STABLE_MS = 10_000;
/** 흡수 중(control 모드에 다시 들어서기 전) 쥐고 있을 명령 수 상한 — 붙여넣기 한 번이 512B 청크 수백 개다. */
const CMD_QUEUE_MAX = 1_000;
const CONTROL_INTRO = Buffer.from("\x1bP1000p", "latin1");
const EMPTY_BUF = Buffer.alloc(0);
const PRE_TEXT_MAX = 2_048;
const STREAM_TAIL_MAX = 64;
/**
 * 다시 붙기가 **확정으로** 실패한 문구 — 세션(또는 그 컨테이너·tmux 서버)이 없다. 재시도해도 안 붙으므로 곧바로 닫는다.
 *  · tmux: `can't find session` · `no server running` · `error connecting to <소켓>`(서버 없음)
 *  · 중계: `attach 실패: 4xx`(exec-create 거절 — 컨테이너 없음 404·멈춤 409·권한 403) · `업그레이드되지 않음(4xx)`
 * ⚠ 그 밖(5xx·ECONNREFUSED·ENOENT — 브로커가 아직 안 섰다)은 **일시**다. 그게 흡수가 기다리는 바로 그 창이다.
 */
const RELAY_DEFINITIVE_RE = /can'?t find session|no server running|error connecting to|session not found|no such session|no sessions|attach 실패: 4\d\d\b|업그레이드되지 않음\(4\d\d\)/i;

export type RelayCloseReason = "not-relay" | "socket-closed" | "shutting-down" | "never-established" | "tmux-exit" | "session-gone" | "budget";
export type RelayLossDecision = { action: "reattach"; delayMs: number } | { action: "close"; reason: RelayCloseReason };
export interface RelayLossInput {
  /** 이 attach 가 흡수 대상인가 — control 모드 + 중계 + tmux. */
  absorb: boolean;
  socketOpen: boolean;
  shuttingDown?: boolean;
  /** 이 attach 가 control 스트림을 한 번이라도 열었나. */
  established: boolean;
  /** 방금 끝난 세대의 스트림이 `%exit` 로 끝났나. */
  sawExit: boolean;
  /** 방금 끝난 세대가 도입자 전에 낸 문구(다시 붙기 실패의 사유). */
  failureText: string;
  /** 이번 끊김 뒤 이미 시도한 다시 붙기 횟수. */
  attempts: number;
  /** 이번 끊김이 시작된 뒤 흐른 시간. */
  sinceLossMs: number;
  delaysMs?: readonly number[];
  budgetMs?: number;
  maxAttempts?: number;
}

/**
 * 이 끊김이 **새 끊김**인가 (순수) — 끊긴 적이 없었거나, 다시 붙은 스트림이 안정 시간 **이상** 버틴 뒤 끊겼다.
 *  그 밖(control 스트림을 못 연 세대 · 안정 시간 전에 또 끊긴 세대)은 같은 끊김의 연장이다 — 시도·경과를 이어 센다(요동 상한).
 */
export function relayLossIsNew(o: { lossAt: number; sawIntroThisGen: boolean; establishedAt: number; now: number; stableMs: number }): boolean {
  return o.lossAt === 0 || (o.sawIntroThisGen && o.now - o.establishedAt >= o.stableMs);
}

/**
 * 끊겼다 — 다시 붙을까, 종전처럼 닫을까 (순수 — 판정표는 terminal-pty-reattach.test 가 지킨다).
 *  ⚠ `socketOpen`·`shuttingDown` 은 오늘 호출부가 이미 거른다(onExit·reattach 가 closed·종료 표지를 먼저 본다). 여기서도 보는 것은
 *   판정표가 호출부의 순서에 기대지 않고 **혼자** 참이게 두려는 방어다 — 호출부를 옮기는 날 이 칸이 받는다.
 */
export function relayLossDecision(o: RelayLossInput): RelayLossDecision {
  if (!o.absorb) return { action: "close", reason: "not-relay" };
  if (o.shuttingDown) return { action: "close", reason: "shutting-down" };
  if (!o.socketOpen) return { action: "close", reason: "socket-closed" };
  if (!o.established) return { action: "close", reason: "never-established" };
  if (o.sawExit) return { action: "close", reason: "tmux-exit" };
  if (RELAY_DEFINITIVE_RE.test(o.failureText)) return { action: "close", reason: "session-gone" };
  if (o.attempts >= (o.maxAttempts ?? RELAY_REATTACH_MAX) || o.sinceLossMs >= (o.budgetMs ?? RELAY_REATTACH_BUDGET_MS)) {
    return { action: "close", reason: "budget" };
  }
  const delays = o.delaysMs?.length ? o.delaysMs : RELAY_REATTACH_DELAYS_MS;
  return { action: "reattach", delayMs: delays[Math.min(o.attempts, delays.length - 1)]! };
}

/**
 * attach 한 세대(term 하나)의 control 스트림에서 흡수에 필요한 사실만 뽑는다 (순수 — 조각 경계를 시험이 친다).
 *  · `strip=false`(첫 세대) — 바이트는 **종전 그대로** 흘리고 관찰만 한다.
 *  · `strip=true`(다시 붙은 세대) — 도입자 전은 쥐고(안 보낸다), 도입자는 떼고, 그 뒤만 보낸다(머리말 ①).
 */
export class ControlStreamWatch {
  /** 이 세대 스트림이 control 모드 도입자를 냈다. */
  sawIntro = false;
  private probe: Buffer = EMPTY_BUF;   // 도입자가 조각 경계에 걸칠 때를 위한 앞 조각 꼬리(도입자 길이-1 바이트까지)
  private pre: Buffer = EMPTY_BUF;     // 도입자 전 바이트(상한 PRE_TEXT_MAX) — 다시 붙기 실패의 사유
  private tail = "";                   // 도입자 뒤 스트림의 꼬리(latin1, 상한 STREAM_TAIL_MAX) — `%exit` 판별

  constructor(private readonly strip: boolean) {}

  /** 조각 하나 → 브라우저로 보낼 바이트. */
  feed(chunk: Buffer): Buffer {
    if (this.sawIntro) { this.keepTail(chunk); return chunk; }
    const joined = this.probe.length ? Buffer.concat([this.probe, chunk]) : chunk;
    const at = joined.indexOf(CONTROL_INTRO);
    if (at < 0) {
      this.keepPre(chunk);
      this.probe = joined.subarray(Math.max(0, joined.length - (CONTROL_INTRO.length - 1)));
      return this.strip ? EMPTY_BUF : chunk;
    }
    this.sawIntro = true;
    const introInChunk = at - this.probe.length;   // 이 조각에서 도입자가 시작한 자리(음수 = 앞 조각에서 시작했다)
    if (introInChunk > 0) this.keepPre(chunk.subarray(0, introInChunk));
    //  앞 조각에서 시작했으면 그 도입자 앞머리는 앞 조각 몫으로 이미 pre 에 들어갔다 — 떼어 낸다(실패 사유에 도입자 조각이 안 섞이게).
    //   ⚠ pre 가 상한에 닿았으면 그 바이트가 안 들어갔을 수 있어 떼지 않는다(사유는 앞머리가 중요하다 — 꼬리 몇 바이트는 무해).
    else if (introInChunk < 0 && this.pre.length < PRE_TEXT_MAX) this.pre = this.pre.subarray(0, Math.max(0, this.pre.length + introInChunk));
    const rest = chunk.subarray(introInChunk + CONTROL_INTRO.length);
    this.probe = EMPTY_BUF;
    this.keepTail(rest);
    return this.strip ? rest : chunk;
  }

  /**
   * 스트림이 tmux 의 `%exit` 로 끝났나 — **줄 머리**에서만 본다. `%output` 값 안의 개행은 8진(`\012`)으로 오므로
   *  «개행 뒤 `%exit`» 는 값이 흉내 낼 수 없다. 줄 끝 CR 이 둘일 수 있다(매니지드는 PTY 가 두 층 — makeControl 주석).
   */
  endedWithExit(): boolean { return /(?:^|\n)%exit(?:[\s\x1b]|$)/.test(this.tail); }

  /** 도입자 전에 온 문구(utf8). */
  failureText(): string { return this.pre.toString("utf8"); }

  private keepTail(b: Buffer): void {
    if (!b.length) return;
    this.tail = (this.tail + b.subarray(Math.max(0, b.length - STREAM_TAIL_MAX)).toString("latin1")).slice(-STREAM_TAIL_MAX);
  }

  private keepPre(b: Buffer): void {
    if (!b.length || this.pre.length >= PRE_TEXT_MAX) return;
    this.pre = Buffer.concat([this.pre, b.subarray(0, PRE_TEXT_MAX - this.pre.length)]);
  }
}

/** through 만 제품이 넘긴다. 나머지는 attachSession 의 시험 전용 주입점이다. */
export interface AttachSessionOptions {
  /** 화면에서 온 메시지가 터미널에 닿기 전에 거치는 자리(submit-gate). 넘길 것만 pass 로 보낸다. */
  through?: (pass: (m: ControlMsg) => void) => (m: ControlMsg) => void;
  /** attach term 을 띄우는 자리. 기본은 제품 spawnAttachTerm. */
  spawn?: (bin: string, args: string[], env: Record<string, string>) => AttachTerm;
  /** tmux 중계 argv. 기본은 tmuxExecArgv. */
  relayArgv?: () => string[];
  reattachDelaysMs?: readonly number[];
  reattachBudgetMs?: number;
  stableMs?: number;
}

// attach 본체 — 게이트웨이 로컬(WebSocket)과 노드 에이전트(채널 어댑터 #869)가 공유한다.
export function attachSession(ws: AttachSocket, id: string, opts: AttachSessionOptions = {}): void {
  // 스폰 실패 폭주 차단(#869) — 이 세션 attach 가 최근 연속 실패했으면(예: node-pty 가 이 OS 에서 spawn 불가 = spawn-helper
  //  비호환) 스폰을 건너뛰고 즉시 닫는다. pty 할당 자체를 안 하므로 fd 누수가 원천 차단(정상 스폰 1회로 스트릭 리셋).
  const sf = spawnFailStreak.get(id);
  if (sf && sf.n >= SPAWN_FAIL_MAX && Date.now() - sf.at < SPAWN_COOLDOWN_MS) {
    logger.warn({ id, fails: sf.n }, "attach 스폰 반복 실패 — 쿨다운 스킵(fd 누수·핫루프 차단)");
    try { ws.close(4403, "attach-throttled"); } catch { /* noop */ }
    return;
  }
  let term: AttachTerm | undefined;
  // heartbeat(#687): 새 소켓은 살아있음으로 시작하고, 브라우저가 자동 응답하는 pong 을 받을 때마다 생존 표시.
  //  ping 은 WS 프로토콜 제어프레임이라 tmux 데이터와 무관 — 프론트 코드 변경 불요(브라우저가 투명하게 pong).
  //  (노드 어댑터는 pong 이 안 와 isAlive 가 안 갱신되지만, 노드 채널 생존은 노드 WSS 자체 heartbeat 가 담당.)
  (ws as { isAlive?: boolean }).isAlive = true;
  ws.on("pong", () => { (ws as { isAlive?: boolean }).isAlive = true; });
  // attach 는 tmux **클라이언트**일 뿐 — 그 cwd 는 세션 pane 에 영향 없다. 세션 작업디렉터리(격리 시 멤버 700 홈)로
  //  chdir 하면 게이트웨이가 못 들어가 'chdir(2) failed: Permission denied' 가 반복된다(격리 개인폴더 attach 버그 #524).
  //  게이트웨이가 늘 접근 가능한 서버 홈을 쓴다.
  //  #4931 — 노드(멤버 PC)는 attach 전에 **그 세션이 사는 tmux 세대**(판별 전용 소켓)를 찾는다(has-session 한두 번).
  //   그 사이 소켓이 먼저 닫히면 아래 close 처리기가 아직 안 걸려 있으므로, 여기서 먼저 표시해 두고 띄우지 않는다
  //   (안 그러면 아무도 회수하지 않는 attach 클라이언트가 남는다 — #687·#2148 이 막아 온 그 유령이다).
  //   같은 틈에 오는 **메시지**도 버리지 않는다 — 게이트웨이는 노드의 `opened` 를 기다리지 않고 브라우저의 첫 크기·입력을 흘리고,
  //   채널 어댑터는 처리기가 없으면 조용히 버린다. 그 첫 크기를 잃으면 판이 노드 PTY 기본값(80x24)으로 서고, 같은 페이지의 재연결엔
  //   다시 보내는 길이 없다. 그래서 처리기를 **먼저 하나** 걸어 두고, 띄운 뒤의 처리기로 넘기며 쌓인 것을 순서대로 재생한다.
  let closedBeforeSpawn = false;
  const markClosed = (): void => { closedBeforeSpawn = true; };
  ws.on("close", markClosed);
  ws.on("error", markClosed);
  let onMessage: ((raw: unknown) => void) | null = null;
  const early: unknown[] = [];
  ws.on("message", (raw) => {
    if (onMessage) { onMessage(raw); return; }
    if (early.length < EARLY_MSG_MAX) early.push(raw);
  });
  Promise.resolve()
    .then(() => (opts.relayArgv ? null : muxAttachPrefix(id, { timeoutMs: ATTACH_LOCATE_TIMEOUT_MS, env: attachEnv() })))
    .then((nodeMux) => {
      if (closedBeforeSpawn) return;
      //  종료 중이면 띄우지 않는다 — 세대를 찾는 사이 SIGTERM 이 와서 killAttachedPtys 가 이미 돌았다면, 지금 띄우는 PTY 는 아무도
      //   회수하지 않는 고아가 된다(노드엔 고아 attach 회수가 없다). 소켓은 닫아 브라우저가 다시 붙게 한다.
      if (attachShuttingDown) { try { ws.close(); } catch { /* already closed */ } return; }
      // 게이트웨이가 launchd/nohup 로 떠 LANG 이 없으면 tmux 클라이언트가 utf8=0 으로 잡혀 한글(멀티바이트)
      //  렌더가 깨진다. UTF-8 로케일을 강제(env) + `tmux -u`(로케일과 무관하게 UTF-8 출력)로 이중 보장.
      //  #4931 — 노드 세대면 세대가 준 env(노드 토큰·$TMUX 를 뺀 것 — mux-generations `muxClientEnv`)를 쓴다.
      const env = (nodeMux?.env as Record<string, string> | undefined) ?? attachEnv();
      // control mode: `-CC`(echo off) + `-u`(UTF-8). 폴백: plain attach.
      const args = CONTROL_MODE ? ["-u", "-CC", "attach", "-t", id] : ["-u", "attach", "-t", id];
      // 이미 떠 있는 맥 노드 세션도 다음 웹 연결부터 적용한다. tmux 가 현재 선택된 pane 을 직접 판정한다.
      if (onNode() && process.platform === "darwin") {
        args.push(";", "if-shell", "-F", "-t", id,
          "#{&&:#{==:#{@box_harness},codex},#{==:#{pane_current_command},codex}}",
          codexPaneScrollbackOption().join(" "));
      }
      // ⚠ 백엔드는 멀티플렉서가 고른다(#1541) — tmux=node-pty(tty 필수) · psmux=파이프(PTY 에선 -CC 가 침묵).
      // encoding:null → onData 가 Buffer(raw 바이트). 바이너리 프레임으로 그대로 relay하고 서버는 UTF-8 디코드를
      //  하지 않는다 — tmux 는 멀티바이트 UTF-8 문자를 %output 알림 경계에서 쪼갤 수 있어, 서버가 문자열로 디코드하면
      //  그 자리가 깨진다(�). 디코드/재조립은 클라가 바이트 레벨로 한다(terminal.js makeControl).
      // attach 실행 seam(#1437) — 기본은 로컬 tmux(설정 없으면 종전과 완전히 동일).
      //  ★ 명령형 tmux 는 tmux-exec 의 seam 이 덮지만 **attach 는 그 경로가 아니다**(장수 PTY 다).
      //   게이트웨이와 tmux 서버가 다른 곳에 있는 배포를 위해 여기도 갈아끼울 수 있어야 한다.
      //   계약은 같다: 지정한 프로그램에 tmux argv 를 그대로 이어 붙인다.
      const relay = (opts.relayArgv ?? tmuxExecArgv)();
      //  ⚠ 노드 세대 접두는 `relay` 에 섞지 않는다 — 아래 «끊긴 중계 흡수»(absorb)는 `relay.length` 로 켜지는 매니지드 전용 규칙이다.
      const [abin, ...aprefix] = relay.length ? relay : (nodeMux?.argv ?? [TMUX_BIN]);
      const spawn = opts.spawn ?? spawnAttachTerm;
      const attachArgv = [...aprefix, ...args];
      term = spawn(abin!, attachArgv, env);
      liveTerms.add(term); // 종료 훅이 회수할 수 있게 추적(#687 고아 방지)
      acquireAttachRef(id);  // #2148 — 마지막 WS 가 닫힐 때 유령 클라이언트를 끊기 위한 참조수
      spawnFailStreak.delete(id); // 정상 스폰 → 실패 스트릭 리셋(#869)
      // 시작 레이스 방지: tmux -CC 가 tty 를 no-echo 로 잡기 전에 명령을 쓰면 pty 가 그 명령을 '에코백'하고,
      //  그 에코가 control 도입자(\x1bP1000p)보다 먼저 도착해 클라가 raw 로 오인 → 명령 텍스트가 화면에 뜬다.
      //  → tmux 의 '첫 출력'(= control 모드 진입·no-echo 완료)이 오기 전까지 명령을 큐에 모았다가 그때 flush.
      //  #3905 — 끊긴 중계를 다시 붙이는 동안에도 같은 큐가 입력을 쥔다(잃지 않고 미룬다).
      let ready = false;
      const cmdQueue: string[] = [];
      //  #3905 — 다시 붙은 클라이언트에 **다시 보낼 크기**. 브라우저는 크기를 연결 때만 보내므로 여기서 기억하지 않으면
      //   새 클라이언트가 node-pty 기본값(80x24)으로 서서 창이 한 번 줄었다 늘어난다.
      let lastResize: string | null = null;
      const writeCmd: SendCmd = (line) => {
        if (line.startsWith("refresh-client -C ")) lastResize = line;
        if (!ready) { if (cmdQueue.length < CMD_QUEUE_MAX) cmdQueue.push(line); return; }
        try { term?.write(line + "\n"); } catch { /* socket closed */ }
      };
      // 입력 인코딩은 멀티플렉서가 가른다(#1541) — tmux 는 `send-keys -H`, psmux 는 코드포인트 줄. 둘 다 같은 control
      //  스트림에 곧장 쓴다(#3904 — psmux 도 입력 때문에 프로세스를 띄우지 않는다).
      const psmuxSink = isPsmuxBin(TMUX_BIN) ? psmuxInputSink(id, writeCmd) : undefined;

      // ── 끊긴 중계 흡수 (#3905 — 위 «끊긴 중계 흡수» 머리말) ──
      const absorb = CONTROL_MODE && relay.length > 0 && !psmuxSink;
      let closed = false;             // 소켓이 닫혔다(cleanup 이 돌았다) — 그 뒤엔 아무것도 띄우지 않는다
      let endsWithNewline = true;     // 브라우저로 마지막 보낸 바이트가 줄 끝인가 — 이어 붙일 때 줄을 닫을지(머리말 ②)
      let established = false;        // 이 attach 가 control 스트림을 한 번이라도 열었나
      let establishedAt = 0;          // 지금 세대가 control 스트림을 연 시각
      let lossAt = 0;                 // 이번 끊김이 시작된 시각(0 = 끊김이 없었다)
      let attempts = 0;               // 이번 끊김 뒤 다시 붙기를 시도한 횟수
      let reattachTimer: NodeJS.Timeout | null = null;
      const forward = (buf: Buffer): void => {
        if (!buf.length) return;
        endsWithNewline = buf[buf.length - 1] === 0x0a;
        try { ws.send(buf); } catch { /* socket closed */ }
      };
      //  세대 하나가 끝났다(또는 다시 띄우기가 던졌다) — 판정하고, 다시 붙거나 종전처럼 닫는다.
      const onLoss = (sawIntroThisGen: boolean, sawExit: boolean, failureText: string): void => {
        const now = Date.now();
        //  새 끊김이면 시도·경과를 새로 센다. 아니면 같은 끊김의 연장이다(요동 상한).
        if (relayLossIsNew({ lossAt, sawIntroThisGen, establishedAt, now, stableMs: opts.stableMs ?? RELAY_STABLE_MS })) { lossAt = now; attempts = 0; }
        const d = relayLossDecision({
          absorb, socketOpen: !closed, shuttingDown: attachShuttingDown, established, sawExit, failureText,
          attempts, sinceLossMs: now - lossAt, delaysMs: opts.reattachDelaysMs, budgetMs: opts.reattachBudgetMs,
        });
        if (d.action === "close") {
          //  «흡수 포기» 는 **다시 붙으려다 못 붙은** 경우뿐이다(세션 없음·예산). 다시 붙은 뒤 tmux 가 스스로 끝낸 것(%exit)이나
          //   소켓이 먼저 닫힌 것은 흡수의 실패가 아니다 — 그걸 포기로 남기면 게이트·사람이 흡수가 깨졌다고 읽는다.
          if (attempts > 0 && (d.reason === "session-gone" || d.reason === "budget")) {
            logger.warn({ id, attempts, reason: d.reason, gapMs: now - lossAt, detail: failureText.slice(0, 200) || undefined }, ATTACH_ABSORB_GAVE_UP_MSG);
          }
          try { ws.close(); } catch { /* already closed */ }
          return;
        }
        ready = false;   // 새 클라이언트가 control 모드에 들어설 때까지 명령을 쥔다
        attempts++;
        logger.info({ id, attempt: attempts, delayMs: d.delayMs }, "ws attach 중계 끊김 — 같은 채널로 다시 붙는다");
        const tm = setTimeout(() => {
          pendingReattach.delete(tm);
          if (reattachTimer === tm) reattachTimer = null;
          reattach();
        }, d.delayMs);
        reattachTimer = tm;
        pendingReattach.set(tm, () => { try { ws.close(); } catch { /* already closed */ } });
      };
      const bind = (t: AttachTerm, respawned: boolean): void => {
        const watch = new ControlStreamWatch(respawned);
        t.onData((d) => {
          if (t !== term || closed) return;   // 옛 세대 · 닫힌 소켓에 늦게 온 조각
          const out = watch.feed(d as unknown as Buffer);
          if (!respawned) {
            if (!ready) { ready = true; for (const q of cmdQueue) { try { t.write(q + "\n"); } catch { /* noop */ } } cmdQueue.length = 0; }
            if (watch.sawIntro && !established) { established = true; establishedAt = Date.now(); }
            forward(out);
            return;
          }
          if (!watch.sawIntro) return;         // 다시 붙는 중 — 도입자 전(중계·tmux 의 오류 문구)은 control 스트림이 아니다
          if (!ready) {
            //  다시 붙었다 — ② 줄을 닫고 ③ 크기 → 미룬 입력 → 팬 상태 순으로 보낸다(재연결 경로와 같은 복구).
            if (!endsWithNewline) forward(Buffer.from("\n"));
            ready = true;
            establishedAt = Date.now();
            const seq = [...(lastResize ? [lastResize] : []), ...cmdQueue.splice(0), stateCmd(false)];
            for (const q of seq) { try { t.write(q + "\n"); } catch { /* noop */ } }
            logger.info({ id, attempts, gapMs: establishedAt - lossAt }, ATTACH_ABSORBED_MSG);
          }
          forward(out);
        });
        t.onExit(() => {
          liveTerms.delete(t);
          if (t !== term || closed) return;    // 이미 다음 세대로 넘어갔거나 소켓이 먼저 닫혔다(cleanup 이 정리했다)
          onLoss(watch.sawIntro, watch.endedWithExit(), watch.failureText());
        });
      };
      const reattach = (): void => {
        if (closed || attachShuttingDown) return;
        let t: AttachTerm;
        try { t = spawn(abin!, attachArgv, env); }
        catch (err) { onLoss(false, false, (err as Error)?.message ?? String(err)); return; }
        term = t;
        liveTerms.add(t);
        bind(t, true);
      };
      bind(term, false);
      const pass = (msg: ControlMsg): void => {
        if (!term) return;
        if (CONTROL_MODE) handleControlMsg(writeCmd, msg, psmuxSink);
        else handleLegacyMsg(term, msg);
      };
      const take = opts.through?.(pass) ?? pass;
      onMessage = (raw) => {
        let msg: ControlMsg;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        take(msg);
      };
      for (const raw of early.splice(0)) onMessage(raw);   // 띄우기 전에 온 것 — 온 순서 그대로(명령은 writeCmd 가 준비될 때까지 쥔다)
      // 회수는 **SIGTERM 명시** — 기본 SIGHUP 은 tmux -CC 클라가 무시해 좀비로 남는다(위 (3)). 여기가 연결 단위
      //  회수의 유일한 관문이라(탭 종료·heartbeat terminate·에러 전부 이 경로) 시그널 하나가 곧 누수 여부다.
      // ⚠ 'close' 와 'error' 에 **둘 다** 걸리므로 두 번 불릴 수 있다 — 참조수를 두 번 빼면
      //  아직 보고 있는 다른 탭의 클라이언트까지 끊는다. 한 번만 풀리게 잠근다.
      let released = false;
      const cleanup = () => {
        closed = true;                        // #3905 — 이 뒤로는 끊긴 중계를 다시 붙이지 않는다
        if (reattachTimer) { clearTimeout(reattachTimer); pendingReattach.delete(reattachTimer); reattachTimer = null; }
        if (term) liveTerms.delete(term);
        try { term?.kill("SIGTERM"); } catch { /* already gone */ }
        if (released) return;
        released = true;
        // #2148 — 이 세션의 마지막 WS 였다면 컨테이너 안에 남은 유령 클라이언트를 끊는다(위 머리말).
        //  #2625 T1 — **불렸는지 아닌지가 로그에 남는다.** 종전엔 «안 불린 것»과 «불렸는데 실패한 것»을
        //   구별할 수단이 없었다(둘 다 조용하다). 남은 참조수를 함께 남겨 장부가 새는 것도 여기서 보인다.
        const last = releaseAttachRef(id);
        logger.info({ id, last, refs: attachRefCount(id) }, "ws attach 종료");
        if (last) detachGhostClients(abin!, aprefix, id, env);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    })
    .catch((err) => {
      // 실패 스트릭 증가(#869) — 임계 초과 시 위 서킷브레이커가 다음 attach 스폰을 건너뛴다(fd 누수·핫루프 상한).
      const now = Date.now();
      const s = spawnFailStreak.get(id);
      if (s && now - s.at < SPAWN_FAIL_WINDOW_MS) { s.n++; s.at = now; } else spawnFailStreak.set(id, { n: 1, at: now });
      logger.warn({ err, id, fails: spawnFailStreak.get(id)?.n }, "pty attach 실패");
      try { ws.close(); } catch { /* noop */ }
    });
}

// 게이트웨이 종료(SIGTERM 재배포·SIGINT·크래시) 시 이 인스턴스의 attach node-pty 를 전부 kill 한다(#687). 안 죽이면
//  자식이 init(PPID 1)로 재부모화돼 PTY 를 영구 점유(관측된 고아 3천 개의 원인). SIGKILL — 종료 경로라 유예 불요,
//  tmux '클라이언트'만 죽고 세션/서버는 영속(재접속 시 다시 attach). index.ts 의 시그널 핸들러가 호출한다.
/**
 * 이 인스턴스가 **지금 붙들고 있는** attach PTY 수. PTY 경보(box-watch)가 '시스템 PTY 사용량 vs 우리 몫'의
 * 갭을 보여줄 때 쓴다 — 갭이 크면 누수, 작으면 실사용이라 받는 사람이 조치를 바로 고를 수 있다.
 */
// ── attach 워커(#2228 C안) 누수-지표 합산 훅 ────────────────────────────────
// C안이 켜지면 attach 는 이 프로세스가 아니라 **워커**가 소유한다 — 그래서 게이트웨이의 liveTerms 는 비고,
//  ps 스캔의 attach 자식은 게이트웨이가 아니라 워커의 자식이 된다. 그대로 두면 PTY 누수 경보(#687)가
//  «장부 0·자식 0» 으로 보여 눈이 먼다. host(attach-worker-host)가 아래 provider 를 꽂아, liveAttachCount 는
//  워커 보고분을 더하고, ps 요약은 워커 pid 를 «우리 자식»으로 센다. 비활성(워커 0)이면 []·0 이라 오늘과 동일.
let workerTallyProvider: (() => number) | null = null;
let ownedPidsProvider: (() => number[]) | null = null;
/** host 가 꽂는다 — 워커들이 보고한 liveAttachCount 합. */
export function installAttachWorkerTally(fn: (() => number) | null): void { workerTallyProvider = fn; }
/** host 가 꽂는다 — attach 자식의 부모로 인정할 pid 집합(게이트웨이 + 살아있는 워커들). */
export function installAttachOwnedPids(fn: (() => number[]) | null): void { ownedPidsProvider = fn; }

export function liveAttachCount(): number {
  return liveTerms.size + (workerTallyProvider ? workerTallyProvider() : 0);
}

/**
 * #5043 — 우리 웹터미널 attach 클라이언트의 **부모**로 인정할 pid(이 프로세스 + attach 워커). 원격 PC 하네스 종료 규칙이 «그 PC 터미널에서
 *  사람이 직접 붙은 클라이언트» 를 가르는 근거다(node/stop-step.ts). 실측(2026-10-27 맥미니 노드): 웹 화면이 붙인 tmux 클라이언트는 전부
 *  ppid = 노드 에이전트 pid 였다. ⚠ 프로세스 시그니처(ATTACH_SIG)로는 못 가른다 — 사람이 친 `tmux attach -t box-…` 도 같은 모양이다.
 */
export function attachOwnerPids(): number[] {
  return [process.pid, ...(ownedPidsProvider ? ownedPidsProvider() : [])];
}

// 우리 웹터미널 attach 클라이언트의 프로세스 시그니처 — 스캔하는 쪽(관측)과 죽이는 쪽(회수)이 **같은 판정**을
//  써야 한다. 어긋나면 "안 세는 걸 0 으로 보여주거나(관측 사각지대)", "안 죽일 걸 죽인다(오탐 kill)".
const ATTACH_SIG = /tmux\b.*\battach\b.*\s-t\s+box-[a-z0-9-]+/;

/**
 * 하네스가 세션마다 띄우는 stdio MCP 서버의 시그니처 (#2213).
 *
 * 왜 여기서 같이 세나: 이 파일은 이미 `ps` 를 한 번 돌린다 — 축을 하나 얹는 비용이 0 이다.
 * 왜 세야 하나(2026-08-28 dev 맥미니 실측): 하네스가 죽어도 이 자식들이 안 죽어 **고아 19개가
 * CPU 1,540%(코어 9.4개)** 를 태우고 있었고, 최장 1일 11시간이었다. 그런데 **어떤 화면에도 안 떴다** —
 * 세션 회수(리퍼)는 tmux 세션만 세므로 그 바깥의 프로세스는 원리적으로 안 잡힌다.
 * 프로세스 자체의 자기종료가 1차 방어이고(kit/cli/lively-mcp-gateway.mjs §피어), 이 축은 그게
 * 새는지 보는 눈이다.
 *
 * ⚠ ATTACH_SIG 와 같은 규약 — 나중에 자동 회수를 붙이면 **반드시 이 상수를 그대로** 써야 한다.
 */
export const ORPHAN_MCP_SIG = /(?:lively\.mjs\s+mcp(?:-local)?\b|lively-mcp-(?:gateway|local)\.mjs\b)/;

/**
 * ps `etime`("[[dd-]hh:]mm:ss") → 초. 파싱 불가면 null.
 *
 * 리눅스 procps 의 `etimes`(초 단위)가 편하지만 **macOS ps 엔 없다** — 두 플랫폼 공통인 `etime` 을 파싱한다.
 */
export function parseEtimeSec(s: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [, d, h, mi, sec] = m;
  return ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(mi)) * 60 + Number(sec);
}

export interface AttachProcs {
  /** 현 인스턴스의 **자식**인 살아있는 attach 클라 수 — 장부(liveTerms)와의 차이가 곧 회수 실패분. */
  children: number;
  /** 부모를 잃은(PPID=1) attach 클라 수 — 이전 인스턴스 잔재(#687 버그B 축). 자식이 아니라 `children` 엔 안 잡힌다. */
  orphans: number;
  /** 자식 중 **가장 오래된** attach 의 나이(초). 하나도 없거나 못 재면 null. */
  oldestChildSec: number | null;
  /** 부모를 잃은(PPID=1) stdio MCP 서버 수 (#2213). 0 이 아니면 그 자체로 릭이다 — 아무도 말을 걸 수 없는 프로세스다. */
  orphanMcp: number;
  /** 그 고아 MCP 중 가장 오래된 것의 나이(초). 나이가 길수록 «오래 안 보였다»는 뜻이라 경보 판정의 핵심. */
  oldestOrphanMcpSec: number | null;
}

/**
 * `ps -eo pid=,ppid=,etime=,args=` 출력 → attach 프로세스 요약. **순수 함수**(ps 를 띄우지 않아 테스트 가능).
 *
 * 세 값이 각각 왜 필요한가:
 * - `children` — `liveAttachCount()`(장부)와 비교하면 누수량이 그대로 나온다. `cleanup` 은 kill 성공 여부와
 *   **무관하게** 장부에서 먼저 지우므로, 시그널을 씹고 살아남은 놈은 **장부에 없고 프로세스로만 남는다**.
 * - `orphans` — 자식 게이트(`ppid===process.pid`)만 세면 고아는 **원리적으로 안 잡힌다**. 게이트웨이가
 *   크래시·SIGKILL 로 죽어 남은 잔재가 정확히 그 축(#687 버그B)이라, 안 세면 "0" 으로 보여 사람을 안심시킨다.
 * - `oldestChildSec` — 누수 0 의 **신뢰도**를 재는 값. 가동시간과 나란히 놓아야 "정말 안 샌다"와 "방금 재시작해
 *   아직 안 쌓였다"가 갈린다(가동 21h 인데 최고령 attach 3h37m = 그 사이 것들이 회수됐다는 직접 증거).
 *
 * ps 가 `etime` 컬럼을 안 주는 환경도 견딘다 — 3번째 토큰이 etime 으로 안 읽히면 거기부터 args 로 본다.
 */
export function summarizeAttachProcs(stdout: string, selfPid: number, ownedPids: readonly number[] = []): AttachProcs {
  // ownedPids = attach 자식의 부모로 인정할 pid(게이트웨이 자신 + attach 워커들, #2228 C안). 비면 종전과 동일.
  const owned = new Set<number>(ownedPids);
  let children = 0, orphans = 0, orphanMcp = 0;
  let oldestChildSec: number | null = null;
  let oldestOrphanMcpSec: number | null = null;
  for (const line of stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]);
    const ageSec = parseEtimeSec(m[3]);
    const cmd = ageSec === null ? `${m[3]} ${m[4]}` : m[4]; // etime 없는 ps → 3번째 토큰이 이미 args 의 첫 조각
    if (pid === selfPid) continue;
    // 고아 MCP 축 (#2213) — attach 와 **독립**이다(같은 ps 를 두 눈으로 본다).
    //  ppid===1 만 센다: 부모가 살아 있는 것은 지금 그 세션이 쓰는 중이라 정상이다.
    if (ppid === 1 && ORPHAN_MCP_SIG.test(cmd)) {
      orphanMcp++;
      if (ageSec !== null && (oldestOrphanMcpSec === null || ageSec > oldestOrphanMcpSec)) oldestOrphanMcpSec = ageSec;
    }
    if (!ATTACH_SIG.test(cmd)) continue;
    if (ppid === selfPid || owned.has(ppid)) {
      children++; // 게이트웨이의 자식 또는 attach 워커의 자식 — 둘 다 «우리 것»(누수 아님)
      if (ageSec !== null && (oldestChildSec === null || ageSec > oldestChildSec)) oldestChildSec = ageSec;
    } else if (ppid === 1) {
      orphans++; // 부모를 잃음 = 이전 게이트웨이/워커 세대의 잔재(#687 버그B)
    }
  }
  return { children, orphans, oldestChildSec, orphanMcp, oldestOrphanMcpSec };
}

/** 위 요약의 실측 판(ps 1회). 잴 수 없으면 null — 못 잰다고 경보하지 않는다(디스크·PTY 와 같은 규약). */
export async function scanAttachProcs(): Promise<AttachProcs | null> {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileP = promisify(execFile);
    const { stdout } = await execFileP("ps", ["-eo", "pid=,ppid=,etime=,args="], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
    return summarizeAttachProcs(stdout, process.pid, ownedPidsProvider ? ownedPidsProvider() : []);
  } catch {
    return null;
  }
}

/** 프로세스 축 누수 지표의 관측값(자식 수만). `scanAttachProcs()` 의 얇은 래퍼 — 기존 호출부 호환용. */
export async function countAttachChildren(): Promise<number | null> {
  const s = await scanAttachProcs();
  return s ? s.children : null;
}

export function killAttachedPtys(): void {
  //  #3905 — 종료 중에는 끊긴 중계를 다시 붙이지 않는다. 여기서 죽인 term 들의 exit 가 뒤이어 오는데, 흡수가 그걸
  //   «끊김» 으로 읽고 새 attach 를 띄우면 방금 회수한 PTY 가 도로 생긴다(#687 이 막는 바로 그 고아).
  //   호출부는 종료 경로뿐이다(index.ts 시그널 핸들러 · SessionHost.shutdown) — 표지를 되돌리는 길을 두지 않는다.
  attachShuttingDown = true;
  //   ⚠ 다시 붙기를 **기다리는** attach 는 살아 있는 term 이 없어 아래 kill 로는 소켓이 안 닫힌다(흡수 전엔 죽인 term 의 exit 가
  //    소켓을 닫았다). 그 소켓도 여기서 닫는다 — «종료가 소켓을 남기지 않는다» 는 종전 성질. 닫기가 cleanup 을 불러 표를 고치므로 사본을 돈다.
  const waiting = [...pendingReattach];
  pendingReattach.clear();
  for (const [tm, closeSocket] of waiting) { clearTimeout(tm); closeSocket(); }
  for (const t of liveTerms) { try { t.kill("SIGKILL"); } catch { /* noop */ } }
  liveTerms.clear();
}

// 시작 시 1회(#687) — 이전 게이트웨이 인스턴스가 남긴 '고아 attach 클라이언트'를 회수해 누적된 PTY 를 즉시 해제한다.
//  대상 판정(3중 게이트, 오탐 0 지향): (1) PPID===1(원부모 사망=고아 — 살아있는 부모 있는 건 절대 안 건드림. 현재
//  인스턴스가 방금 띄운 attach 는 우리 자식이라 PPID≠1 → 매칭 안 됨), (2) 우리 웹터미널 attach 시그니처(tmux …
//  attach … -t box-…), (3) 우리 uid 소유일 때만 kill 성공(타 uid 는 EPERM 로 skip). ps 는 리눅스·macOS 공통 포맷.
export async function reapOrphanAttachClients(): Promise<void> {   // #2165 — 〃
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileP = promisify(execFile);
    const { stdout } = await execFileP("ps", ["-eo", "pid=,ppid=,args="], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
    const victims: number[] = [];
    for (const line of stdout.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) continue;
      const pid = Number(m[1]), ppid = Number(m[2]), cmd = m[3];
      if (ppid !== 1 || pid === process.pid) continue;                    // 고아만 — 살아있는 부모가 있으면 스킵
      if (!ATTACH_SIG.test(cmd)) continue;                                // 우리 웹터미널 attach 시그니처만(관측과 동일 판정)
      victims.push(pid);
    }
    if (!victims.length) return;
    // ⚠ 페이싱(#687 후속): 수천 개를 한꺼번에 죽이면 tmux 서버가 동시 클라 해제로 순간 과부하되고, 그 사이 재접속
    //  클라의 canAttach(tmux show-options)가 5s 타임아웃→가짜 4403(입장거부)로 오인될 수 있다(대량 백로그 청소 시 실측).
    //  배치로 나눠 짧은 간격을 둬 tmux 부하를 분산한다(정상 운영 시 victims≈0 이라 즉시 끝남). 프론트도 4403 재시도로 이중방어.
    const BATCH = 50, GAP_MS = 150;
    let reaped = 0;
    for (let i = 0; i < victims.length; i += BATCH) {
      for (const pid of victims.slice(i, i + BATCH)) {
        try { process.kill(pid, "SIGKILL"); reaped++; } catch { /* 우리 소유 아님(EPERM) 등 — skip */ }
      }
      if (i + BATCH < victims.length) await new Promise((r) => setTimeout(r, GAP_MS));
    }
    logger.info({ reaped, victims: victims.length }, "고아 attach 클라이언트 회수(#687 페이싱 배치)");
  } catch (e) { logger.warn({ err: (e as Error)?.message ?? String(e) }, "고아 attach 회수 실패(비치명)"); }
}
