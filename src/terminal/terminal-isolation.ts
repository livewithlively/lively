// 중앙 박스 — 구성원별 OS-유저 격리(#524). 세션의 셸/하네스를 그 멤버의 OS 계정(box_<slug>)으로
//  내려서(drop-priv) 자격증명(claude .credentials.json·lively 토큰 등)을 **커널 uid 경계**로 격리한다.
//  단일 OS 유저(ssm-user)에선 파일 권한 600 도 소유자가 같아 격벽이 안 된다 → 서로 다른 uid 만이 실질 격리.
//
//  메커니즘: 게이트웨이는 **비-root 서비스 유저**(lively)로 돌고, 잠긴 sudoers 로 **고정 wrapper 하나**만
//   그 멤버 계정으로 실행할 수 있다 —  sudo -n -u box_<slug> -- <wrapper> [harness...].
//   (setuid C 헬퍼 대신 sudo+wrapper: 커스텀 setuid 바이너리의 root-exploit 위험 회피 + arch-무관 prebuilt
//    릴리스에 컴파일 불요 + 표준·감사 용이. runas 를 box_members 그룹으로 제한 → 멤버 추가 시 sudoers 무수정.)
//
//  ⚠ Linux 전용. 기본 off(LIVELY_MEMBER_ISOLATION 미설정/≠os) → 기존 단일-유저 동작(무회귀·롤아웃 kill-switch).
//     'os' 로 켠 박스에서도, **프로비저닝된 멤버(box_<slug> 존재)만** 격리 적용 — 미프로비저닝=공유 폴백(#346 패턴 답습).
//     격리 시 CLAUDE_CONFIG_DIR 주입 불요: 멤버가 자기 $HOME/.claude 를 uid 로 네이티브 격리(#346 을 흡수).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { execTopology, onNode } from "../exec-topology.js";   // #2599 T2 — 배포 훅·경로·킬스위치의 단일 출처

const execFileAsync = promisify(execFile);

// OS 계정 이름 = box_<slug>. slug 는 terminal-sessions.userSlug 와 **동일 규칙**(호출자가 계산해 넘김 — 순환 import 회피).
//  userSlug 산출물은 [a-z0-9-]{1,24} 라 box_<slug> 는 아래 SAFE_OS_USER 를 항상 만족한다.
export const OS_USER_PREFIX = "box_";
const SAFE_OS_USER = /^box_[a-z0-9-]+$/;
/** 멤버 id → OS 계정 슬러그. **useradd 가 실제로 만드는 이름의 정본**(24자·소문자·비영숫자→`-`).
 *  여기(leaf)에 두는 이유: 홈 경로를 만드는 쪽(harness-io/locate.ownerHomes)이 profiles.ts 를 못 가져온다(순환).
 *  두 곳이 각자 규칙을 적으면 긴 멤버 id 에서 조용히 어긋난다 — 실측 2026-08-25(#1884): 대화창이 404. */
export const memberSlug = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "user";

export function osUsername(slug: string): string { return `${OS_USER_PREFIX}${slug}`; }

// 격리 활성 여부 — **secure-by-default**: 기본 활성. 실제 격리는 "인프라(box-spawn) 설치됨 AND 그 멤버 provision됨"
//  일 때만 일어나므로(resolveMemberOsUser), 미설치 박스·코드만 업데이트한 박스는 아무 변화 없이 공유 폴백(폴백-세이프).
//  ⚠ 그래서 "업데이트=코드"는 동작을 안 바꾸고, "install-isolation + provision=셋업"이 곧 활성 신호가 된다.
//  LIVELY_MEMBER_ISOLATION=off 면 하드 비활성(킬스위치 — 긴급 롤백). 그 외 값(unset 포함)은 활성.
export function isolationEnabled(): boolean {
  return execTopology().isolation !== "none";
}

// 게이트웨이가 sudoers 로 그 멤버 계정에서 실행하도록 허용된 **고정 wrapper**(root 소유·멤버 비쓰기).
//  sudoers 의 Cmnd 경로와 **문자열이 일치**해야 한다(불변식). 배포가 /opt/lively/libexec/box-spawn 로 설치.
export const BOX_SPAWN = execTopology().hooks.boxSpawn;

// per-session cgroup 메모리 격리(#1059 D)의 root wrapper. 게이트웨이가 root 로 이것만 호출해 systemd-run
//  --scope 로 세션을 MemoryHigh/Max scope 에 가둔다(claude 는 네이티브라 힙제한 불가 → cgroup 이 유일 수단,
//  비-root 게이트웨이는 polkit 때문에 cgroup 불가 → root wrapper). sudoers Cmnd·설치경로와 문자열 일치(불변식).
export const BOX_CGSPAWN = execTopology().hooks.boxCgspawn;

// 세션 scope 동결 래퍼(디스크 위험 — ops/session-disk-freeze.ts 가 부른다). sudoers Cmnd · install-isolation.sh 설치 경로와 문자열 일치(불변식).
//  여기(노드 번들에 실리는 이 파일)에 두는 이유: wrapAsMember 가 «이 호스트에서 동결이 일어날 수 있나» 를 이 래퍼의 설치로 판정한다.
export const BOX_CGFREEZE = "/opt/lively/libexec/box-cgfreeze";

// 세션을 **어디에 담아 띄울지**를 배포자가 갈아끼우는 확장점(선택). 설정되면 위 두 경로보다 우선한다.
//
//  기본 배포에서는 비어 있고 아무것도 바뀌지 않는다. 값을 주면 세션 프로세스를 그 실행파일에 맡긴다 —
//  예: 세션 하나를 컨테이너/마이크로VM 안에서 띄우는 배포.
//
//  ⚠ 왜 box-cgspawn 을 재사용하지 않고 별도 훅인가. 그렇게 해봤고, 두 가지가 걸렸다:
//   ① box-cgspawn 갈래는 `cg`(메모리 캡)가 있을 때만 탄다 — 컨테이너로 띄우려는 배포가 메모리 캡을
//      안 쓰면 훅이 **영영 호출되지 않는다**. 캡을 켜려고 더미 값을 심어 두는 편법이 생긴다.
//   ② box-cgspawn 은 `existsSync` 게이트가 있어 설치 경로까지 흉내내야 한다.
//  둘 다 "cgroup 을 건다"는 원래 의미와 무관한 우회다. 의도가 다르면 훅도 달라야 한다.
//
//  ⚠ **권한 강하는 이 실행파일의 책임이다.** 게이트웨이 권한으로 실행되므로, 훅이 uid 를 안 낮추면
//   세션이 게이트웨이 권한으로 돈다(= 멤버 격리 없음). 인자로 osUser 를 받는 이유가 그것이다.
//
//  ⚠ **세션에만 적용된다**(wrapAsMember 의 opts.session). wrapAsMember 는 세션 spawn 말고도
//   파일 브리지(profiles 의 존재 확인·삭제, terminal-member-fs 의 탐색기 op)에서 불리는데, 그건
//   멤버 uid 로 잠깐 도는 일회성 exec 이지 "세션"이 아니다. 처음엔 이 구분 없이 전부 훅으로 보냈다가
//   파일 op 마다 세션 컨테이너를 띄우려 해서 깨졌다(실측). 훅을 쓰는 배포가 "세션 하나 = 컨테이너 하나"
//   같은 무거운 일을 한다면, 그 무거운 일이 파일 존재 확인에서도 벌어지면 안 된다.
//  ⚠ 위 둘과 달리 **함수**로 둔다 — 다만 종전의 근거(«프로세스 수명 중 바뀔 수 있는 값»)는 #2599 T2 로
//   무효가 됐다. 프로덕션에서는 토폴로지가 부팅에 확정되므로 이 함수도 **매번 같은 값**을 준다.
//   함수로 남기는 실익은 하나뿐이다: 시험이 모듈 캐시를 안 건드리고 표면을 갈아끼울 수 있다.
export function sessionSpawnPath(): string { return execTopology().hooks.sessionSpawn; }

// per-session 메모리 한도(#1059 D) — MemoryHigh/Max(MB). 0/미지정 = 그 축 무제한(box-cgspawn 이 생략).
export interface CgroupLimit {
  highMb?: number;
  maxMb?: number;
  /** #2120 — 스케줄링 예약치(MB). 세션 spawn 훅을 쓰는 배포에서 노드 용량 심사가 쓴다(캡과 별개). */
  requestMb?: number;
  /**
   * #5082 — 스왑 상한(MB · MemorySwapMax). 0 = 스왑 없음. 주면 box-cgspawn 에 네 번째 값으로 넘긴다(없으면 종전 세 값 — 사람 세션 무회귀).
   *  MemoryMax 만 걸면 넘친 만큼 스왑으로 빠져 상한이 RAM 에만 걸린다(실측 2026-10-29 Ubuntu 24.04 · 스왑 8G: 상한 512MiB 작업이 스왑 1,696MiB).
   */
  swapMaxMb?: number;
  /**
   * #5082 — 판 안의 한 프로세스가 OOM-kill 됐을 때 scope 를 어떻게 하나(systemd OOMPolicy). "continue" = 그 프로세스만 끊기고 나머지는 산다 ·
   *  "stop"(systemd 기본) = scope 전체를 멈춘다. 주면 box-cgspawn 에 다섯 번째 값으로 넘긴다 — 그 자리는 스왑 값 뒤라, 스왑을 안 줬으면
   *  "infinity"(스왑 무제한 = 종전)를 앞에 채운다. 안 주면 래퍼가 continue 로 띄운다(#6705 — 사람 세션도 넘친 프로세스만 끊긴다).
   */
  oomPolicy?: "stop" | "continue";
}

export interface WrapOptions {
  /**
   * 이 argv 가 **사용자 세션**인가(터미널/하네스), 아니면 일회성 exec 인가(파일 존재 확인 등).
   * 세션 spawn 훅(LIVELY_SESSION_SPAWN)은 이게 true 일 때만 탄다 — 훅을 쓰는 배포는 세션마다
   * 무거운 일(컨테이너 기동 등)을 하므로, 파일 op 에서까지 그 비용을 치르면 안 된다.
   */
  session?: boolean;
}

/** 메모리 캡 없이 자기 scope 만 갖게 한다 — box-cgspawn 이 «0 0» 을 받아 캡을 생략한다. 동결이 이 호스트에서 일어날 수 있을 때만 쓰인다(memberSpawnArgv). */
export const SCOPE_WITHOUT_CAPS: CgroupLimit = Object.freeze({});

// cgroup 인프라 준비됨? (활성 + Linux + box-cgspawn 설치). systemd-run/cgroup2 실제 가용성은 box-cgspawn 이
//  런타임에 재확인(부재 시 runuser 폴백)하므로 여기선 wrapper 설치 여부만 본다(BOX_SPAWN 게이트와 동형).
//  → 미설치 박스(구버전·업데이트만 한 박스)는 false → wrapAsMember 가 종전 sudo 경로로 폴백(무회귀).
export function cgroupInfraReady(): boolean {
  return isolationEnabled() && process.platform === "linux" && existsSync(BOX_CGSPAWN);
}

// 메모리 MB(양의 정수) → systemd 값 "<n>M". 0·미지정·비정상 → "0"(=무제한, box-cgspawn 이 그 축 생략).
function memArg(mb?: number): string {
  return typeof mb === "number" && Number.isFinite(mb) && mb > 0 ? `${Math.round(mb)}M` : "0";
}

// 하네스/셸 argv 를 그 멤버 OS 계정으로 내리는 drop-priv 래핑(**순수** — 테스트 대상).
//  기본 결과: ["sudo","-n","-u",osUser,"--",BOX_SPAWN, ("--cwd",cwd)?, ...argv]  (argv 빈 배열=셸 세션이면 wrapper 가 로그인 셸 실행).
//  cwd 를 주면 box-spawn 이 **멤버 uid 로 거기 cd** 한다(#524: tmux -c 는 게이트웨이 권한이라 멤버 700 홈 chdir 실패 → cwd 는 여기로).
//  -n: 비대화(NOPASSWD 라 프롬프트 없음 — 행 방지). '--': sudo 옵션 종료(뒤 토큰이 옵션으로 안 새게).
//  argv(하네스명·플래그)는 호출부에서 이미 화이트리스트(HARNESSES·SAFE_VALUE_RE)라 셸 인젝션 표면 없음.
//
//  cg(#1059 D — 메모리 한도)가 주어지고 cgroup 인프라가 설치돼 있으면 **box-cgspawn 경유**로 바꾼다:
//   ["sudo","-n","--",BOX_CGSPAWN, osUser, <high>, <max>, "--", BOX_SPAWN, ("--cwd",cwd)?, ...argv]
//   → root box-cgspawn 이 systemd-run --scope 로 세션을 메모리 scope 에 가두고, uid 강하는 그 안에서 setpriv 로 한다
//     (systemd-run --uid 는 scope 모드라 initgroups 를 안 해 멤버그룹 누락·root그룹 잔류 — box-cgspawn 헤더 참조).
//   cg 가 있으면 scope 에 넣는다 — SCOPE_WITHOUT_CAPS 는 캡 없이 scope 만(디스크 위험 동결 자리 · 동결이 일어날 수 있는 호스트에서만 — memberSpawnArgv).
//   cg 없음 또는 인프라 미설치면 sudo -u 경로.
export function wrapAsMember(osUser: string, argv: string[], cwd?: string, cg?: CgroupLimit, opts?: WrapOptions): string[] {
  if (opts?.session && sessionSpawnPath()) return sessionSpawnArgv(osUser, argv, cwd, cg);
  return memberSpawnArgv(osUser, argv, cwd, cg, LIVE_SPAWN_HOST);
}

/** wrapAsMember 가 묻는 이 호스트의 사정 — 시험이 플랫폼 · 파일 없이 갈아끼운다(memberSpawnArgv). */
export interface MemberSpawnHost {
  /** 노드 에이전트 프로세스인가 — 동결 틱(box-watch)은 게이트웨이에서만 돈다. */
  onNode(): boolean;
  /** cgroup 래퍼를 쓸 수 있나(cgroupInfraReady — 격리 켬 · linux · box-cgspawn 설치). */
  cgroupReady(): boolean;
  /** 동결 래퍼(BOX_CGFREEZE)가 설치돼 있나. */
  freezeWrapper(): boolean;
}
const LIVE_SPAWN_HOST: MemberSpawnHost = { onNode: () => onNode(), cgroupReady: () => cgroupInfraReady(), freezeWrapper: () => existsSync(BOX_CGFREEZE) };

// (순수 — 테스트 seam) 세션 훅이 없을 때의 멤버 argv — cgroup 래퍼 경유냐 sudo -u 직행이냐를 고른다. 호스트 판정은 host 로 받는다.
//  캡 없는 scope(SCOPE_WITHOUT_CAPS)는 동결이 이 호스트에서 실제로 일어날 수 있을 때만 scope 로 간다 — 노드가 아니고(동결 틱은 게이트웨이
//   box-watch 에서만 돈다) 동결 래퍼가 설치돼 있을 때. 아니면 scope 를 만들 까닭이 없으니 캡 없는 세션의 종전 경로(sudo -u)다.
//   캡이 있는 cg(메모리 정책 · 수집 세션 · 작업 상한)는 종전 그대로 cgroup 래퍼만 본다.
export function memberSpawnArgv(osUser: string, argv: string[], cwd: string | undefined, cg: CgroupLimit | undefined, host: MemberSpawnHost): string[] {
  if (cg && host.cgroupReady() && (cg !== SCOPE_WITHOUT_CAPS || (!host.onNode() && host.freezeWrapper()))) return cgspawnArgv(osUser, argv, cwd, cg);
  const pre = cwd ? ["--cwd", cwd] : [];
  return ["sudo", "-n", "-u", osUser, "--", BOX_SPAWN, ...pre, ...argv];
}

// (순수 — 테스트 seam) 세션 spawn 훅 argv 조립.
//  결과: [SESSION_SPAWN, osUser, <high>, <max>, (<request>)?, "--", ("--cwd",cwd)?, ...argv]
//  메모리 인자는 캡이 없으면 "0"(무제한) — box-cgspawn 과 **같은 인자 순서**라 기존 래퍼를 그대로 쓸 수 있다.
//
//  #2120 — 예약치(request)는 **설정됐을 때만** 하나 더 끼운다. 늘 보내면 그 인자를 모르는 구버전 훅이
//   "4번째가 '--' 가 아니다"로 죽어 세션이 아예 안 뜬다(훅은 이미지 안에 있어 코어와 따로 굴러간다).
//   미설정(0)이면 argv 가 종전과 **바이트 단위로 같다** — 그게 무회귀의 근거다.
export function sessionSpawnArgv(osUser: string, argv: string[], cwd: string | undefined, cg?: CgroupLimit): string[] {
  const pre = cwd ? ["--cwd", cwd] : [];
  const req = cg?.requestMb && cg.requestMb > 0 ? [memArg(cg.requestMb)] : [];
  return [sessionSpawnPath(), osUser, memArg(cg?.highMb), memArg(cg?.maxMb), ...req, "--", ...pre, ...argv];
}

// (순수 — 테스트 seam) box-cgspawn 경유 argv 조립. 게이트(cgroupInfraReady: platform·existsSync 의존)와 분리해
//  shape 를 결정적으로 단위테스트한다. wrapAsMember 가 인프라 준비됐을 때만 이걸 쓴다.
//  결과: ["sudo","-n","--",BOX_CGSPAWN, osUser, <high>, <max>, (<swap>, (<oom>)?)?, "--", BOX_SPAWN, ("--cwd",cwd)?, ...argv]
export function cgspawnArgv(osUser: string, argv: string[], cwd: string | undefined, cg: CgroupLimit): string[] {
  const pre = cwd ? ["--cwd", cwd] : [];
  //  스왑 값은 «0 = 스왑 없음» 이다(MemoryHigh · Max 의 «0 = 무제한» 과 뜻이 다르다 — box-cgspawn 머리말).
  const oom = cg.oomPolicy === "stop" || cg.oomPolicy === "continue" ? [cg.oomPolicy] : [];
  const swap = typeof cg.swapMaxMb === "number" && Number.isFinite(cg.swapMaxMb) && cg.swapMaxMb >= 0
    ? [cg.swapMaxMb > 0 ? `${Math.round(cg.swapMaxMb)}M` : "0"]
    : oom.length ? ["infinity"] : [];
  return ["sudo", "-n", "--", BOX_CGSPAWN, osUser, memArg(cg.highMb), memArg(cg.maxMb), ...swap, ...oom, "--", BOX_SPAWN, ...pre, ...argv];
}

// OS 유저 존재 확인(= 프로비저닝됨). Linux: `id -u <user>` 성공. 실패/미존재/비Linux(맥 등) → false(공유 폴백).
//  execFile(셸 미경유) + 형식 가드 → 인젝션 불가. 세션 생성당 1회(가벼움).
export async function osUserExists(osUser: string): Promise<boolean> {
  if (!SAFE_OS_USER.test(osUser)) return false;
  try { await execFileAsync("id", ["-u", osUser], { timeout: 4000 }); return true; }
  catch { return false; }
}

/**
 * 멤버 파일 op 를 외부 중계로 실행하는가(LIVELY_MEMBER_EXEC).
 *
 * 게이트웨이가 파일이 있는 호스트와 **다른 호스트**에 있는 배포(예: 파일은 실행 노드, 게이트웨이는
 *  중앙 컨테이너)에서 켠다. 그때 파일 op 는 로컬 uid 강하(sudo box-spawn)가 아니라 지정한 중계
 *  프로그램으로 나간다 — 계약은 terminal-member-fs.memberExecArgv 참조.
 * #2599 T2 — 이 질문은 토폴로지의 «저장 지역성» 그 자체다(중계가 설정됐다 = 파일이 여기 없다).
 *  종전엔 이름 없는 사후 추론이었고, 지금은 필드 이름이 그 뜻을 말한다.
 */
export function memberExecConfigured(): boolean {
  return execTopology().storage === "detached";
}

/**
 * 파일 op 를 **멤버 경계**로 보낼 자리인가 — 격리 사용자 && 저장소가 분리된 배포(매니지드).
 *  그 밖(자체 호스팅 격리 박스·노드 에이전트·비격리)은 게이트웨이가 그 폴더를 실제로 보므로 로컬 fs 다.
 *  고르는 규칙은 하나다 — 위탁 작업 폴더(node/tasks.ts)와 프로젝트 폴더 저장소(project/project-storage.ts)가 같이 쓴다.
 */
export function fileOpsAtMemberBoundary(osUser: string | null | undefined, detached: boolean = memberExecConfigured()): boolean {
  return !!osUser && detached;
}

// 세션 격리 게이트 — 활성 && 인프라 설치됨(box-spawn) && 그 멤버 OS 유저 존재 → osUser 반환, 아니면 null(→ 공유 폴백).
//  createSession 이 이 값으로 분기: non-null 이면 wrapAsMember, null 이면 종전(#346 CLAUDE_CONFIG_DIR) 경로.
//  3중 게이트라 secure-by-default 여도 미설치/미프로비저닝 박스는 폴백-세이프(무회귀). Linux 전용.
export async function resolveMemberOsUser(slug: string): Promise<string | null> {
  if (!isolationEnabled()) return null;               // 하드 킬스위치(=off)
  // ── 원격 중계 배포(LIVELY_MEMBER_EXEC) — 로컬 게이트 3개를 건너뛴다 ──
  //  이 프로세스에는 box-spawn 도 멤버 passwd 항목도 없는 게 정상이다(파일과 실행 주체가 다른
  //  호스트에 있다). 로컬 존재 검사로 null 을 돌려주면 파일 op 가 "공유 폴백" = **존재하지 않는
  //  로컬 경로의 직접 fs** 로 떨어져 조용히 빈 목록이 된다 — 중계가 곧 인프라이므로 이름만 정한다.
  if (memberExecConfigured()) return osUsername(slug);
  if (process.platform !== "linux") return null;      // 격리는 Linux 전용(맥 개발환경 등 폴백)
  if (!existsSync(BOX_SPAWN)) return null;             // 인프라 미설치(install-isolation 안 함) → 공유 폴백
  const osUser = osUsername(slug);
  return (await osUserExists(osUser)) ? osUser : null; // 멤버 미프로비저닝 → 공유 폴백
}

// 격리 인프라 준비됨? (활성 + Linux + box-spawn 설치). UI 상태 표시용 — 이게 true 여야 provision 이 의미있다.
export function isolationInfraReady(): boolean {
  return isolationEnabled() && process.platform === "linux" && existsSync(BOX_SPAWN);
}
