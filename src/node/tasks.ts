// 위탁의 판과 노드 작업이 함께 쓰는 실행 부품 — 게이트웨이(내장 노드)와 노드 에이전트가 공유한다.
//  위탁의 판(work-pane.ts)이 쓰는 것 — 자리(폴더 · 저장소 · 격리 계정) 만들기, 작업 폴더 준비, tmux 판 열고 닫기. 판은 스스로 게이트웨이에 보고한다.
//  노드 작업(AI 가 아닌 컴퓨터 정리 #6097)은 여기서 띄우고, exit 파일이 생기면 끝난 것으로 본다(checkTask). 앞 버전이 띄워 아직 도는 위탁도 같은 판정을 받는다.
//  위탁의 작업 폴더는 공유 루트(shared)에만 둔다 — 격리(700) 개인 홈엔 게이트웨이/에이전트가 파일을 못 쓴다.
import { SESSION_KIND_ENV } from "../sessions/session-kind.js";
import { gatewayCapability } from "../sessions/gateway-capabilities.js";   // #4687 — 작업 폴더 공개범위 판정(게이트웨이에서만 등록)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants as fsConstants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import type { LivelyUser } from "../context.js";
import {
  TMUX_BIN, PANE_LOCALE, HARNESSES, resolveRootPath, resolveProfileConfigDir, profileConfigDir, sessionPrefix, ensureMemberOsUser,
} from "../terminal/terminal-sessions.js";
import { paneLaunchArgv } from "../terminal/catalog.js";
import { wrapAsMember, isolationInfraReady, memberExecConfigured, fileOpsAtMemberBoundary, SCOPE_WITHOUT_CAPS } from "../terminal/terminal-isolation.js";
import { sessionMaxFileEnvArgs } from "../terminal/session-file-limit.js";
import { ensureProfileKitWired } from "../terminal/profile-kit-seed.js";   // #4135 — 프로필 dir 은 mkdir 만으론 빈 껍데기다
import { memberRm, memberWriteSecretFile, memberNodeJson } from "../terminal/terminal-member-fs.js";   // 저장소 분리 배포의 작업 폴더 op(아래 TaskFs)
import { provisionTaskRepo, type RepoProvisionAuth } from "../project/project-provision.js";
// 공유폴더 그룹쓰기 계약(2770/660) — 위탁 작업 폴더도 격리 워커(box_<멤버>)가 써야 하므로 같은 계약을 적용한다.
import { grantSharedGroupWrite } from "../project/project-fs.js";
import type { NodeResources } from "./protocol.js";
import { deriveWriteCap } from "../terminal/terminal-sessions.js";
import { flagAccepts } from "../terminal/catalog.js";
import { muxGenerationsActive, muxTmux } from "../terminal/mux-generations.js";   // #4931 — 노드 tmux 세대
import { tmuxCliEnv } from "../terminal/tmux-exec.js";   // #6218 — tmux CLI env 한 벌(노드가 PATH 를 다시 만들면 거기에 넣는다)
import { LOGIN_PROBES } from "./harness-login.js";   // #6237 — 이 PC 의 AI 로그인을 재는 명령과 출력 읽기
import { memAvailableMb } from "../ops/host-mem.js"; // #1059 공용 메모리 지표(백필 게이트와 단일 소스)
import { SUMMARY_CAP, extractResult } from "./headless.js";
import { tryRunMetrics, type RunMetrics } from "./run-metrics.js";   // #6111 판 하나의 실행 기록(토큰 · 비용 · 왕복 · 도구 호출)

const execFileAsync = promisify(execFile);

// tmux CLI 호출의 env — terminal 쪽(tmux-exec.ts TMUX_ENV)과 **같은 한 벌**을 쓴다(UTF-8 강제 — 로케일 사고 방지, 런북 불변식).
//  종전엔 여기에 같은 내용의 사본이 따로 있었다. #6218 — 노드는 새로 깔린 AI 를 찾으면 PATH 를 다시 만들어 그 env 에도 넣는데
//   (첫 tmux 서버가 그 PATH 로 떠야 pane 이 새 AI 를 찾는다), 사본이 둘이면 위탁 세션이 띄운 서버만 옛 PATH 로 남는다.
async function tmux(args: string[]): Promise<string> {
  //  #4931 — 노드(멤버 PC)면 세대 규칙으로: 새 위탁 세션은 고정판 전용 소켓에, 옛 세션 정리는 그 세션이 사는 서버로.
  //   게이트웨이(중앙 위탁)에선 거짓이라 종전 그대로다.
  if (muxGenerationsActive()) return muxTmux(args, { timeoutMs: 8000, env: tmuxCliEnv() });
  const { stdout } = await execFileAsync(TMUX_BIN, args, { timeout: 8000, env: tmuxCliEnv() });
  return stdout;
}

// 가용 메모리(MB) 산출은 host-mem.ts 로 추출됨(#1059 — 임베딩 백필 pre-flight 게이트와 공용, 로직 단일화). memAvailableMb import.

// ── 리소스 스냅샷(§10) — 상태 push 동봉용. disk 는 주어진 루트(공유 워크스페이스) 기준. ──
export async function sampleResources(diskRoot: string): Promise<NodeResources> {
  let disk = { total: 0, free: 0 };
  try {
    const s = await fsp.statfs(diskRoot);
    disk = { total: (s.blocks * s.bsize) / 1048576, free: (s.bavail * s.bsize) / 1048576 };
  } catch { /* 루트 미존재 등 — 0 으로(스케줄러가 disk 요구 태스크를 안 보냄) */ }
  return {
    cpus: os.cpus().length || 1,
    load1: Math.round((os.loadavg()[0] || 0) * 100) / 100,
    mem_total_mb: Math.round(os.totalmem() / 1048576),
    mem_free_mb: await memAvailableMb(),
    disk_total_mb: Math.round(disk.total),
    disk_free_mb: Math.round(disk.free),
  };
}

export async function detectDocker(): Promise<boolean> {
  try { await execFileAsync("docker", ["--version"], { timeout: 3000 }); return true; }
  catch { return false; }
}

// 이 PC 에서 **실제로 세션을 띄울 수 있는** 하네스(#1713) — 이 번들의 카탈로그 ∩ PATH 에 있는 실행 파일.
//  게이트웨이는 남의 PC 에 무엇이 깔렸는지 알 방법이 없다. 그래서 노드가 hello 로 직접 답하고, 세션 폼이 그걸로
//  선택지를 거른다 — 종전엔 사용자가 [생성하기]를 누른 **뒤에야** 알았다(옛 번들이면 502 "허용되지 않은 하네스",
//  바이너리가 없으면 세션이 뜨자마자 즉사).
//  ⚠ 판정은 `--version` 1회. 노드가 붙을 때(hello)와, 붙은 뒤 새 AI 의 실행 파일이 보일 때(#6218 — only 에
//   아직 못 찾은 것만 실어 부른다) 돈다. 실행 파일은 **지금 이 프로세스의 PATH** 로 찾는다(env 를 따로 주지 않는다 — agent 가 다시 만든 PATH).
//  ⚠ Windows 는 claude·codex 가 .cmd 셰임이라 shell 없이는 ENOENT 다(work.mjs 가 같은 이유로 shell:true 를 쓴다).
export async function detectHarnesses(only?: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const h of HARNESSES) {
    if (only && !only.includes(h.key)) continue;
    if (!h.bin) { out.push(h.key); continue; }   // 셸 — 실행 파일이 필요 없다(어느 PC 에서나 열린다)
    //  #6707 — 고객 기기의 게스트에서는 세션이 격리 컨테이너 안에서 돈다. 실행 파일은 세션 이미지에 있어 이 프로세스의 PATH 로는 못 찾는다.
    const imageBin = process.env.LIVELY_HARNESS_BIN_DIR;
    if (imageBin) {
      if (await fsp.access(path.join(imageBin, h.bin), fsConstants.X_OK).then(() => true, () => false)) out.push(h.key);
      continue;
    }
    // Cursor는 버전 조회만으로도 cli-config.json을 생성한다. 이 확인에서 쓰는 설정은
    // 사람과 실행 중인 세션 어느 쪽에도 남기지 않는다. 로그인 확인에는 원래 환경을 쓴다.
    let probeDir: string | undefined;
    try {
      if (h.key === "cursor") probeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lively-cursor-version-"));
      await execFileAsync(h.bin, ["--version"], {
        timeout: 5000, shell: process.platform === "win32",
        ...(probeDir ? { env: { ...process.env, CURSOR_CONFIG_DIR: probeDir } } : {}),
      });
      out.push(h.key);
    } catch { /* 없거나 못 뜬다 → 이 노드에선 못 연다. 목록에서 빠지는 것이 곧 사실이다(추측해서 넣지 않는다) */ }
    finally { if (probeDir) await fsp.rm(probeDir, { recursive: true, force: true }).catch(() => {}); }
  }
  return out;
}

// 이 PC 의 AI 가 로그인돼 있나(#6237 — 표와 출력 읽기는 harness-login.ts). keys 는 깔린 AI 가운데 잴 것. 답 = 키 → 참 · 거짓 · 모름(null).
//  잴 줄 모르는 AI 는 답에 없다. 명령은 detectHarnesses 와 같이 **지금 이 프로세스의 env** 로 띄운다 — 내 PC 세션이 쓰는 그 평소 로그인이다(#1541).
//  ⚠ 원문(stdout · stderr)은 판정에만 쓰고 어디에도 남기지 않는다 — claude 의 답에는 이메일 · 조직이 있다.
//  slow — 시간 초과로 끊긴 AI(답은 «모름»). 부르는 쪽이 그 AI 는 오래 쉬었다 다시 잰다(harness-login nextLoginCheckIn).
export async function detectLogins(keys: readonly string[], env?: NodeJS.ProcessEnv): Promise<{ logins: Record<string, boolean | null>; slow: string[] }> {
  const logins: Record<string, boolean | null> = {};
  const slow: string[] = [];
  for (const k of keys) {
    const probe = Object.hasOwn(LOGIN_PROBES, k) ? LOGIN_PROBES[k] : undefined;
    const bin = HARNESSES.find((h) => h.key === k)?.bin;
    if (!probe || !bin) continue;
    try {
      const { stdout, stderr } = await execFileAsync(bin, [...probe.args], { env, cwd: env?.CODEX_HOME, timeout: 5000, shell: process.platform === "win32", windowsHide: true });
      logins[k] = probe.read({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    } catch (e) {
      //  0 이 아닌 끝도 여기로 온다(로그인 전 = 1). 못 띄웠거나 시간이 지났으면 code 가 숫자가 아니다 → 표가 «모름» 으로 읽는다.
      const err = e as { code?: unknown; stdout?: unknown; stderr?: unknown; killed?: unknown };
      if (err.killed === true) slow.push(k);
      logins[k] = probe.read({ code: typeof err.code === "number" ? err.code : null, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") });
    }
  }
  return { logins, slow };
}

// ── 위탁의 자리 ──
/** 위탁이 돌 자리를 정하는 값. 위탁은 **공유 루트**에서 돈다 — 결과물이 남고 팀이 본다. */
export interface TaskPlaceInput {
  user: LivelyUser;            // 의뢰자(과금·귀속 신원 — D1: 의뢰자 시트)
  taskId: number;              // org_task 의 id — 작업 폴더와 저장소 브랜치의 이름이 된다
  subpath: string;             // 공유 루트 하위 작업 폴더(비우면 delegated/task-<id>)
  repo?: string | null;        // 지정 시 게이트웨이가 공유 base clone→worktree 자동 provision, cwd=worktree(#458 재사용)
  gitRef?: string | null;      // worktree 분기 기준 브랜치(origin/<ref>) — 없으면 base HEAD
  // 레포 provision 주입(#905 C4) — **노드엔 DB 가 없다**. 게이트웨이가 레지스트리 git_url + (의뢰자 본인) git 자격을
  //  조회해 실어 보낸다. 없으면 노드는 종전대로 DB 를 읽으려다 실패하고 "레지스트리에 없다"는 오진을 낸다.
  //  중앙(게이트웨이 내장 노드) 실행 시엔 미설정 — 거기선 DB 를 직접 읽는 게 정상이다.
  repoAuth?: RepoProvisionAuth;
}

//  주소 모양 — `src/gateway-url.ts` 의 SAFE_GATEWAY_URL 과 같은 자. 그 모듈은 DB 를 끌어와 노드 번들에 못 들인다.
export const TASK_GW_URL = /^https?:\/\/[A-Za-z0-9._-]+(:\d{1,5})?$/;
//  슬러그 모양 — `terminal/catalog.ts` 의 SAFE_SLUG 와 같은 자.
const TASK_TENANT_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * 위탁 판에 싣는 «어디에 붙나» env (#4012 T5) — 순수 함수.
 *
 * 이 값은 tmux 명령줄(`-e K=V`)에 그대로 펼쳐지므로 **모양이 아니면 싣지 않는다**(조용히 뺀다 — 그러면 판은
 *  종전처럼 로컬 설정으로 간다. 이상한 값을 실어 명령줄을 여는 것보다 낫다).
 * 끝의 `/` 는 다듬는다 — 훅들이 base 에 경로를 이어 붙인다.
 */
export function taskGatewayEnvArgs(gatewayUrl: string | null | undefined, tenantSlug: string | null | undefined): string[] {
  const out: string[] = [];
  const u = typeof gatewayUrl === "string" ? gatewayUrl.trim().replace(/\/+$/, "") : "";
  if (u && TASK_GW_URL.test(u)) out.push("-e", `LIVELY_GATEWAY_URL=${u}`);
  const s = typeof tenantSlug === "string" ? tenantSlug.trim() : "";
  if (s && TASK_TENANT_SLUG.test(s)) out.push("-e", `LVLY_TENANT_SLUG=${s}`);
  return out;
}

/** 위탁의 적용값과 실제 전송 인자를 같은 허용 목록으로 정한다. */
export function acceptedTaskFlags(harnessKey: string, flags?: Record<string, string>): Record<string,string> {
  const out: Record<string,string> = {};
  for (const [name, raw] of Object.entries(flags ?? {})) {
    const v = String(raw ?? "");
    if (!flagAccepts(harnessKey, name, v)) continue;
    out[name] = v;
  }
  return out;
}

/** 플래그 맵(--model/--effort) → 그 하네스의 argv 조각. 순수 함수 — 엣지 표로 검증한다(task-flags.test).
 *
 *  화이트리스트는 **그 하네스의 것**이다(#1710, catalog.flagAccepts) — 종전엔 claude 것 하나로 모든 위탁을 검사해,
 *   다른 하네스의 유효한 값이 거부되거나 그 하네스에 없는 플래그가 통과할 수 있었다.
 *  ⚠ **하네스마다 argv 문법이 다르다.** codex 는 추론강도를 일반 플래그로 받지 않는다 — 실측
 *   (`codex exec --help`, CLI 0.149.1): `-m/--model <MODEL>` 은 있고 `--effort` 는 **없다**. 대신
 *   `-c/--config key=value` 로 `model_reasoning_effort` 를 준다. 세션 경로는 이 번역을 이미 하고 있었는데
 *   (terminal/sessions.ts — "Codex는 추론강도를 일반 CLI 플래그로 받지 않는다") **위탁 경로에만 빠져 있었다.**
 *   그래서 codex 로 뜬 위탁은 `codex exec --json --effort high` 로 실행돼 `unexpected argument '--effort'`
 *   로 즉사한다 — 그것도 고약한 방식으로: 하네스가 실행조차 안 되니 stream.jsonl 이 0줄이고, 배치 seen
 *   롤백 때문에 같은 프롬프트가 영원히 재시도된다(#1289 와 같은 실패 모양). 증류기·분류기에 effort 를
 *   박은 뒤부터는 codex 로그인 의뢰자의 배치가 전부 이 자리에서 죽는다.
 *   저장 상태(org_task.flags)는 다른 하네스와 같은 `--effort` 키를 유지한다 — 번역은 여기 한 곳에서만 한다.
 */
export function harnessFlagArgs(harnessKey: string, flags?: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [name, v] of Object.entries(acceptedTaskFlags(harnessKey,flags))) {
    if (harnessKey === "codex" && name === "--effort") out.push("--config", `model_reasoning_effort=${v}`);
    else out.push(name, v);
  }
  return out;
}

// 하네스 표와 결과 읽기는 headless.ts 에 있다 — 판 안에서 도는 본체도 그것을 쓴다(#6830). 쓰던 곳은 그대로 여기서 가져간다.
export { ARGV_PROMPT_MAX, HEADLESS, extractResult } from "./headless.js";

// ── 판만 읽는 파일 ──
//  판 프로그램과 설정(부트 비밀이 든다)은 명령줄에 싣지 않고 작업 폴더의 파일로 준다(#4422) — 명령줄에 실으면 판 생성이 실패할 때 오류 문장에 통째로 섞이고, 성공해도 프로세스 목록에 보인다.
/** 그 파일의 자리 — 작업 폴더 바로 아래. tag = 띄울 때마다 새로 뽑는 값. 같은 위탁을 두 판이 함께 띄우면(두 게이트웨이가 겹치는 배포 구간) 둘이 같은 작업 폴더를
 *  쓰는데, 이름이 같으면 한쪽이 읽고 지운 뒤 다른 쪽이 «없음» 으로 죽는다. */
export function taskLeaseFile(taskDir: string, name: string, tag: string): string {
  return path.join(taskDir, `.lease-${tag}-${name}`);
}
/** 이보다 오래된 것은 읽힐 일이 없다 — 정상 판은 뜨자마자(수 초 안에) 읽고 지운다. 남은 것은 판 안의 첫 명령이 죽은 잔재다. */
export const LEASE_STALE_MS = 10 * 60_000;

/**
 * 판만 읽는 파일(판의 프로그램과 부트 비밀이 든 설정)을 **워커 uid 소유 0600** 으로 쓴다(#4422). 다른 멤버도 여는 공유 작업 폴더라 그룹 권한(660)이면 안 된다.
 *  · 격리 사용자(osUser) — 멤버 경계로 쓴다. 저장소 분리 배포뿐 아니라 **셀프호스트 격리 박스도** 여기다: 그 박스의 작업 폴더 op 는
 *    게이트웨이 uid 로 쓰는데(localTaskFs), 그러면 0600 파일을 워커(box_<멤버>)가 못 읽는다.
 *  · 비격리(멤버 PC·워커 노드·비격리 중앙) — 게이트웨이/노드 프로세스가 곧 워커 uid 다.
 *  둘 다 **추측할 수 없는 임시 이름을 새로 만들고(O_EXCL) rename** 한다 — 작업 폴더는 남도 쓰는 곳이라, 같은 이름을 미리 심어 둔
 *   파일·링크에 비밀을 쓰는 일이 없게(memberWriteSecretFile 머리말).
 */
//  ⚠ 임시 이름은 p 뒤에 붙인다(`.lease-….<hex>.tmp`) — `.lease-` 로 시작해야 쓰다 죽은 잔재까지 sweepStaleLeases 가 치운다.
export async function writeTaskSecret(p: string, value: string, osUser?: string | null): Promise<void> {
  if (osUser) { await memberWriteSecretFile(osUser, p, value); return; }
  const tmp = `${p}.${crypto.randomBytes(12).toString("hex")}.tmp`;
  try {
    await fsp.writeFile(tmp, value, { mode: 0o600, flag: "wx" });
    await fsp.rename(tmp, p);
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => { /* 없으면 그만 */ }); throw e; }
}
async function removeTaskSecrets(paths: readonly string[], osUser?: string | null): Promise<void> {
  await Promise.all(paths.map((p) => (osUser ? memberRm(osUser, p) : fsp.rm(p, { force: true })).catch(() => { /* best-effort */ })));
}

// ── 작업 폴더 파일 op 의 자리 — 게이트웨이 fs 냐, 멤버 경계냐 ─────────────────────────────────
//  ★ 저장소 분리 배포(매니지드 = LIVELY_MEMBER_EXEC)에서는 **게이트웨이가 멤버 파일을 직접 만질 수 없다.**
//   격리 사용자의 공유 루트는 `/work/shared`(세션 컨테이너 안 경로)로 풀리는데, 게이트웨이가 도는 CP 호스트의
//   `/work/shared` 는 **비어 있는 다른 디렉터리**다([[worktree-admin-isolation-shared-base-3678]] 실측).
//   그래서 종전처럼 `fsp.mkdir` 로 작업 폴더를 만들면 중앙 위탁이 시작도 못 했고
//   (`ENOENT: mkdir '/work/shared/delegated'` — 2026-09-12 lively-46e3 · 2026-09-14 soltimal-adce 첫 증류),
//   만들기만 고쳐도 종료 파일·로그를 `fsp.readFile` 로 읽으면 **워커가 끝나도 못 봐서** 타임아웃까지 매달린다
//   (2026-07-30 #1289 와 같은 무증상 모양).
//  세션 파일 API(terminal-files·upload·sessions)는 이미 격리면 멤버 seam 으로 간다 — 작업 폴더만 그 규약에서 빠져 있었다.
//  고르는 규칙은 **하나**다: 격리 사용자 && 저장소 분리 → 멤버 경계. 그 밖(자체 호스팅 격리 박스·노드 에이전트·비격리)은
//   종전 로컬 fs 그대로다 — 거기선 게이트웨이가 그 폴더를 실제로 보고, 7월에 고친 그룹쓰기 계약이 이미 지킨다.
export interface TaskReadReq { key: string; path: string; max: number; from?: number; tail?: boolean }
export interface TaskRead { size: number; buf: Buffer }
export interface TaskFs {
  /** 작업 폴더를 **다른 위탁자도** 쓸 수 있게 만든다 — 만든 폴더부터 공유 루트 직전까지 2770(grantSharedGroupWrite 와 같은 규칙). */
  mkdirp(dir: string, sharedBase: string): Promise<void>;
  rm(p: string): Promise<void>;
  /** 여러 파일을 **한 번에** 읽는다. 없으면 그 키는 null. ⚠ 멤버 경계는 호출마다 프로세스 왕복이고 스케줄러가 틱마다 부른다. */
  readMany(reqs: TaskReadReq[]): Promise<Record<string, TaskRead | null>>;
  /** 작업 폴더 바로 아래의 `.lease-*` 중 mtime 이 olderThanMs 보다 오래된 것만 지우고 지운 수를 돌려준다.
   *  ⚠ 오래된 것만 — 막 쓴 파일을 지우면 함께 뜬 다른 판의 자격을 지워 «cat: 없음» 경합이 되살아난다. */
  sweepStaleLeases(dir: string, olderThanMs: number): Promise<number>;
}

/** (순수) 멤버 경계로 보낼 자리인가 — 격리 사용자 && 저장소 분리. */
export function taskFsIsMember(osUser: string | null | undefined, detached: boolean): boolean {
  return fileOpsAtMemberBoundary(osUser, detached);   // 프로젝트 폴더 저장소와 한 벌(#4064)
}

// 읽기 범위 규칙 — 로컬·멤버가 **같은 식**을 쓴다(task-fs.test 가 두 구현을 같은 파일에 대조한다).
//  tail = 끝에서 max 바이트, 아니면 from(파일 길이로 클램프)부터 max 바이트.
export const localTaskFs: TaskFs = {
  async mkdirp(dir, sharedBase) {
    await fsp.mkdir(dir, { recursive: true, mode: 0o770 });
    // chmod 는 umask 와 무관 — mkdir 이 깎인 만큼을 여기서 되돌린다. 체인 전체(sharedBase 미포함)를 훑으므로
    //  이전 배포가 남긴 750 폴더도 다음 실행에서 자가 복구된다(멱등·best-effort).
    await grantSharedGroupWrite(dir, sharedBase, "dir");
  },
  async rm(p) { await fsp.rm(p, { force: true }); },
  async readMany(reqs) {
    const out: Record<string, TaskRead | null> = {};
    for (const r of reqs) {
      try {
        const fh = await fsp.open(r.path, "r");
        try {
          const size = (await fh.stat()).size;
          const from = r.tail ? Math.max(0, size - r.max) : Math.max(0, Math.min(r.from ?? 0, size));
          const len = Math.max(0, Math.min(size - from, r.max));
          const buf = Buffer.alloc(len);
          let off = 0;
          while (off < len) { const { bytesRead } = await fh.read(buf, off, len - off, from + off); if (!bytesRead) break; off += bytesRead; }
          out[r.key] = { size, buf: buf.subarray(0, off) };
        } finally { await fh.close(); }
      } catch { out[r.key] = null; }
    }
    return out;
  },
  async sweepStaleLeases(dir, olderThanMs) {
    const cutoff = Date.now() - olderThanMs;
    let n = 0;
    for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
      if (!name.startsWith(".lease-")) continue;
      const p = path.join(dir, name);
      try {
        const st = await fsp.lstat(p);
        if (st.isFile() && st.mtimeMs < cutoff) { await fsp.rm(p, { force: true }); n++; }
      } catch (e) {
        //  그 사이 사라진 것(ENOENT)만 조용히 넘긴다 — 권한 등으로 못 지운 자격 파일은 그대로 남아 있으니 흔적을 남긴다
        //   (이 파일엔 logger 가 없다 — 노드 번들 공용이라 console 로). 지우기 판정·반환 수는 종전과 같다.
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") console.warn(`[tasks] 오래된 자격 파일을 치우지 못했다(${p}): ${(e as Error)?.message ?? e}`);
      }
    }
    return n;
  },
};

// 멤버 경계에서 도는 한 줄들 — **고정 리터럴**, 값은 전부 stdin JSON(memberNodeJson 계약: 인젝션 표면 없음).
export const TASK_READ_JS =
  "const fs=require('fs');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{" +
  "const o={};for(const r of JSON.parse(d||'[]')){try{const fd=fs.openSync(r.path,'r');try{const size=fs.fstatSync(fd).size;" +
  "const from=r.tail?Math.max(0,size-r.max):Math.max(0,Math.min(r.from||0,size));const len=Math.max(0,Math.min(size-from,r.max));" +
  "const b=Buffer.alloc(len);let off=0;while(off<len){const n=fs.readSync(fd,b,off,len-off,from+off);if(!n)break;off+=n;}" +
  "o[r.key]={size:size,b64:b.subarray(0,off).toString('base64')};}finally{fs.closeSync(fd);}}catch(e){o[r.key]=null;}}" +
  "process.stdout.write(JSON.stringify(o));});";
//  sweepStaleLeases 의 멤버 경계판 — localTaskFs 와 **같은 규칙**(task-lease-tag.test 행위 2·3 이 두 구현을 같은 폴더에 대조한다).
//   못 지운 파일의 경고는 여기선 내지 않는다 — 성공 종료면 memberNodeJson 이 stderr 를 버린다.
export const TASK_SWEEP_LEASES_JS =
  "const fs=require('fs'),path=require('path');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{" +
  "const q=JSON.parse(d);const cut=Date.now()-q.olderThanMs;let n=0;let names=[];try{names=fs.readdirSync(q.dir);}catch(e){}" +
  "for(const name of names){if(!name.startsWith('.lease-'))continue;const p=path.join(q.dir,name);" +
  "try{const st=fs.lstatSync(p);if(st.isFile()&&st.mtimeMs<cut){fs.rmSync(p,{force:true});n++;}}catch(e){}}" +
  "process.stdout.write(JSON.stringify(n));});";
//  mkdir -p 다음 grantSharedGroupWrite 와 **같은 규칙**: 만든 폴더부터 공유 루트(미포함) 직전까지 2770, 실패(남의 소유)는 조용히.
//  ★ 이게 없으면 **첫 위탁자가 `delegated/` 의 주인**이 되고 umask 로 그룹 쓰기가 빠져, 두 번째 사람부터 EACCES 다.
export const TASK_MKDIR_JS =
  "const fs=require('fs'),path=require('path');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{" +
  "const q=JSON.parse(d);fs.mkdirSync(q.dir,{recursive:true,mode:0o770});const stop=path.resolve(q.base);let cur=path.resolve(q.dir);" +
  "while(cur!==stop&&cur.startsWith(stop+path.sep)){try{fs.chmodSync(cur,0o2770);}catch(e){}cur=path.dirname(cur);}" +
  "process.stdout.write('true');});";

export function memberTaskFs(osUser: string): TaskFs {
  return {
    mkdirp: async (dir, sharedBase) => { await memberNodeJson<boolean>(osUser, TASK_MKDIR_JS, { dir, base: sharedBase }); },
    rm: (p) => memberRm(osUser, p),
    async readMany(reqs) {
      const raw = await memberNodeJson<Record<string, { size: number; b64: string } | null>>(osUser, TASK_READ_JS, reqs);
      const out: Record<string, TaskRead | null> = {};
      for (const r of reqs) { const v = raw?.[r.key]; out[r.key] = v ? { size: v.size, buf: Buffer.from(v.b64, "base64") } : null; }
      return out;
    },
    sweepStaleLeases: (dir, olderThanMs) => memberNodeJson<number>(osUser, TASK_SWEEP_LEASES_JS, { dir, olderThanMs }),
  };
}

export function taskFsFor(osUser: string | null | undefined): TaskFs {
  return taskFsIsMember(osUser, memberExecConfigured()) ? memberTaskFs(osUser as string) : localTaskFs;
}

// 위탁 작업 폴더(.lively-task/<id>) 준비 — 워커가 결과를 쓸 수 있는 상태로 만든다. 테스트 seam(tasks.test).
//
// ⚠ 이 함수의 존재 이유는 **권한**이다. `mkdir` 의 mode 는 umask 에 깎인다(중앙 박스 umask 022 → 0o770 이 0750).
//  워커는 box_<멤버> uid 로 돌고 이 폴더는 게이트웨이(lively) 소유라, 그룹 쓰기가 빠지면 판이 지시 · 스트림 · 오류를 이 폴더에 적지 못해 하네스가 뜨지 않는다.
//  실측(고객사 A 실박스, 2026-07-30): 그 박스의 위탁 태스크 2건 모두 stream.jsonl·exit 부재로 이 상태였다 —
//  헤드리스 위탁이 **한 번도 성공한 적이 없었다**. 크론 요약의 status=ok 는 '접수 성공'이라 실패가 조용히 묻혔다.
//  공유폴더(createProjectFolder)·프로젝트 경로는 이미 같은 이유로 2770 을 별도 chmod 로 보장하는데
//  (project-fs.ts — "chmod 는 umask 에 안 깎이게 별도") 위탁 경로만 그 계약에서 빠져 있었다.
export async function prepareTaskDir(
  baseWs: string, sharedBase: string, taskId: number, osUser?: string | null,
): Promise<string> {
  const tfs = taskFsFor(osUser);   // 저장소 분리 배포면 멤버 경계 — 위 TaskFs 머리말
  const taskDir = path.join(baseWs, ".lively-task", String(taskId));
  await tfs.mkdirp(taskDir, sharedBase);
  //  판 안의 첫 명령이 죽어 읽히지 못한 자격 파일을 치운다 — 이름이 spawn 마다 달라 재시도가 덮어쓰지 않는다. 실패해도 진행한다.
  await tfs.sweepStaleLeases(taskDir, LEASE_STALE_MS)
    .catch((e) => console.warn(`[tasks] 오래된 자격 파일 정리 실패(${taskDir}): ${(e as Error)?.message ?? e}`));
  // 재시도(같은 taskId 재큐) 대비 — 이전 시도의 종결 파일이 남아 있으면 즉시 '가짜 완료'로 오감지된다.
  //  지시(prompt.txt)는 판이 스스로 적는다 — 남의 계정이 적은 앞 시도의 파일이 남아 있으면 판이 덮어쓰지 못한다.
  for (const f of ["exit", "stream.jsonl", "stderr.log", "prompt.txt"]) await tfs.rm(path.join(taskDir, f)).catch(() => { /* noop */ });
  return taskDir;
}

/** 위탁이 도는 자리 — 그 사람의 OS 계정(격리 박스가 아니면 null)과 폴더들. workspace 는 하네스가 도는 곳(저장소를 정했으면 그 워크트리), baseWs 는 작업 폴더(.lively-task)를 두는 곳이다. */
export interface TaskPlace { osUser: string | null; sharedBase: string; baseWs: string; workspace: string }
/** 위탁이 돌 자리를 만든다. 저장소 준비까지 하므로 몇 분이 걸릴 수 있다. */
export async function prepareTaskPlace(input: TaskPlaceInput): Promise<TaskPlace> {
  const user = input.user;
  // 격리 게이트 — createSession 과 동일 seam(#524): Linux+인프라면 box_ 유저로 drop, 아니면 null(비격리 폴백).
  const osUser = await ensureMemberOsUser(user).catch(() => null);
  const sub = (input.subpath || "").trim() || `delegated/task-${input.taskId}`;
  const { base: sharedBase, abs: baseWs } = await resolveRootPath(user, "shared", sub, osUser ?? null);
  // #4687 — 위탁 워커도 작업 폴더 아래를 보는 셸이다. createSession 을 안 타는 «두 번째 문»이라 같은 작업 폴더 판정을 여기서 건다.
  //  레포 준비·작업 폴더 만들기 **전**에 본다. 게이트웨이 능력이라 노드에는 등록이 없어 건너뛴다(노드 위탁의 subpath 는 그 컴퓨터 경로).
  const assertCwdVisible = gatewayCapability("assertSessionCwdVisible");
  if (assertCwdVisible) await assertCwdVisible(user, "shared", sub);
  // 레포 지정(#458 재사용) — 공유 base clone→worktree 자동 provision, 워커 cwd=worktree. .lively-task 는 worktree 밖(baseWs)에
  //  둬 레포를 오염시키지 않는다(untracked). 미지정이면 빈 워크스페이스(cwd=baseWs, 프롬프트가 알아서 준비).
  let workspace = baseWs;
  if (input.repo) {
    workspace = await provisionTaskRepo(
      baseWs, input.taskId, String(input.repo), input.gitRef ?? null, (user.userId || user.email || null),
      input.repoAuth,   // 노드 실행이면 게이트웨이가 실어 보낸 주입(없으면 중앙 실행 → DB 직접 읽기)
    );
  }
  return { osUser, sharedBase, baseWs, workspace };
}

export interface TaskPane {
  /** 세션 번호 — `box-<사람>-<8자리>`. 세션 목록과 보이는 범위의 규칙을 그대로 받는다. */
  id: string;
  user: LivelyUser; osUser: string | null; workspace: string; taskId: number; harness: string;
  gatewayUrl?: string | null; tenantSlug?: string | null; maxFileGb?: number | null; freezableScope?: boolean;
  /** Claude 토큰을 빌려 도는 판인가 — 멤버의 컴퓨터에서 그 사람의 설정 폴더를 덮어 정하지 않는다. */
  borrowed: boolean;
  /** 판에서 돌릴 명령. */
  argv: string[];
  /** 판을 띄우기 직전에 0600 으로 쓰는 파일들 — 판이 읽고 지운다. */
  secrets: ReadonlyArray<readonly [file: string, value: string]>;
}
/** 위탁의 tmux 판을 연다 — 환경 · 설정 폴더 · 세션의 표시(@box_*)까지. 실패하면 써 둔 파일을 지우고 던진다. */
export async function openTaskPane(p: TaskPane): Promise<void> {
  const { id, user, osUser, workspace } = p;
  const args = ["new-session", "-d", "-s", id];
  args.push("-e", `LANG=${PANE_LOCALE}`, "-e", `LC_CTYPE=${PANE_LOCALE}`, "-e", `LC_ALL=${PANE_LOCALE}`);
  args.push("-e", `LIVELY_TASK_WS=${workspace}`, "-e", `LIVELY_TASK_ID=${p.taskId}`);
  // #2162 — 위탁 워커는 `createSession` 을 안 타는 **두 번째 문**이라, 종류를 여기서 직접 싣는다.
  //  이 한 줄이 없으면 훅이 다시 `LIVELY_TASK_WS`(작업 폴더라는 제 뜻이 따로 있는 값)를 스니핑해야 한다.
  args.push("-e", `${SESSION_KIND_ENV}=task`);
  // #1291 v2 — 위탁 세션도 세션 신원과 기록 범위를 갖는다. 지금까지 LIVELY_SESSION_ID 조차 안 실어
  //  이 경로의 AI 는 **항상 전체 공개로** 기록했다(잠긴 프로젝트를 위탁해도 마찬가지였다).
  //  세션 id 를 실어야 게이트웨이가 캡을 조회할 수 있고, 캡은 tmux 옵션(아래)이 권위다.
  args.push("-e", `LIVELY_SESSION_ID=${id}`);
  // #4012 T5 — 이 판이 붙을 게이트웨이·워크스페이스. 안 실으면 판이 `~/.lively/gateway-url` 을 읽어 남의 워크스페이스에 붙는다.
  args.push(...taskGatewayEnvArgs(p.gatewayUrl, p.tenantSlug));
  args.push(...sessionMaxFileEnvArgs(p.maxFileGb));
  if (osUser) {
    args.push(...wrapAsMember(osUser, p.argv, workspace, p.freezableScope ? SCOPE_WITHOUT_CAPS : undefined));
  } else {
    // #1014: 격리 인프라가 준비된 중앙(멀티유저) 박스에서는 비격리 폴백이 공유 $HOME/.claude.json(=설치 때 구워진
    //  남의 lively 토큰)을 읽지 못하게 — 항상 이 멤버 전용 dir 로 격리(공유 폴백 폐기).
    //  ⚠ CLAUDE_CONFIG_DIR(=claude 가 lively MCP 를 읽는 위치)은 CLAUDE_CODE_OAUTH_TOKEN(Anthropic 인증)과 **직교**다.
    //   그래서 중앙 박스 분기는 리스(setup-token)가 있어도 **무조건** 자기 dir 을 박는다 — 그러지 않으면 리스를 든
    //   요청자가 'central' 로 위탁할 때 공유 config(남의 신원)로 폴백하는 구멍이 남는다(리뷰 지적).
    //  워커 노드(멤버 PC=단일유저, 인프라 미준비)만 종전 로컬 폴백 + 리스 시 CLAUDE_CONFIG_DIR 생략($HOME/.claude=본인).
    if (isolationInfraReady() && process.env.LIVELY_MULTIPROFILE !== "0") {
      const profileDir = profileConfigDir(user);
      await fsp.mkdir(profileDir, { recursive: true, mode: 0o700 });
      await ensureProfileKitWired(profileDir);   // #4135 — 빈 프로필이면 워커 세션도 훅(업싱크·단계 보고) 없이 돈다. sessions.ts 와 같은 자리.
      args.push("-e", `CLAUDE_CONFIG_DIR=${profileDir}`);
    } else {
      const profileDir = await resolveProfileConfigDir(user);
      if (profileDir && !p.borrowed) args.push("-e", `CLAUDE_CONFIG_DIR=${profileDir}`);
    }
    args.push("-c", workspace, ...paneLaunchArgv(p.argv));   // #5366 — 윈도우의 psmux 는 경계(`--`)가 없으면 명령을 PowerShell 글로 합쳐 다시 쪼갠다
  }
  //  자격 파일은 **판을 띄우기 직전에** 쓴다 — 그 앞 단계(프로필 준비 등)가 실패해도 파일이 남지 않게. 스폰이 실패로 끝나면
  //   (판 생성이든 그 뒤 set-option 이든) 아래 catch 가 지운다 — 스크립트가 못 돈 판의 파일은 아무도 안 지운다.
  //  ⚠ 스폰은 성공했는데 판 안의 첫 명령(sudo·중계)이 죽으면 스크립트가 못 돌아 파일이 남는다 — 워커 uid 0600 이라 그 멤버만 읽고,
  //   이름이 spawn 마다 달라 재시도가 덮어쓰지 않으므로 다음 prepareTaskDir 가 오래된 것을 치운다(sweepStaleLeases).
  const written: string[] = [];
  try {
    for (const [file, value] of p.secrets) { written.push(file); await writeTaskSecret(file, value, osUser); }
    await tmux(args);
    const ownerId = user.userId || user.email || "";
    await tmux(["set-option", "-t", id, "@box_owner", ownerId]);
    await tmux(["set-option", "-t", id, "@box_kind", "task"]);   // #2162 — 세션 목록·화면이 «배치»를 알아본다
    await tmux(["set-option", "-t", id, "@box_label", `위탁 #${p.taskId}`]);
    await tmux(["set-option", "-t", id, "@box_harness", p.harness]);
    await tmux(["set-option", "-t", id, "@box_dir", workspace]);
    await tmux(["set-option", "-t", id, "@box_auto", "1"]);
    await tmux(["set-option", "-t", id, "@box_task", String(p.taskId)]);
    // 기록 범위(#1291 v2) — 작업 폴더에서 파생해 박는다. 잠긴 프로젝트를 위탁했으면 그 범위로 좁혀지고,
    //  공개 폴더면 종전대로 open 이다(비파괴). 실패해도 위탁 자체는 진행한다 — 그때는 게이트웨이가 조회 시 다시 파생한다.
    try {
      const cap = await deriveWriteCap(workspace);
      if (cap !== "open") await tmux(["set-option", "-t", id, "@box_write_vis", cap]);
    } catch { /* 비치명 — 조회 시점 파생으로 폴백 */ }
    // 위탁 세션은 초대 없음(의뢰자 전용). ⚠ 여기만 평문 "[]" 인 이유: 빈 배열엔 따옴표가 없어 psmux 에서도
    //  무손실이고(#1541), decodeOptJson 이 `[` 로 시작하는 값을 레거시 평문 경로로 정확히 읽는다. 이 한 값 때문에
    //  노드 번들에 tmux-exec 의존을 새로 들이지 않는다.
    await tmux(["set-option", "-t", id, "@box_invites", "[]"]);
  } catch (e) {
    //  스폰이 실패로 끝나면 이 시도는 버려진다(스케줄러가 새 세션으로 다시 한다) — **어느 단계에서** 깨졌든 자격 파일을 지운다.
    //   판이 떴다가 곧바로 죽은 경우(set-option 이 «no server running» — 2026-09-16 매니지드 53건의 모양)엔 스크립트가 못 돌아
    //   아무도 안 지운다(실제 tmux 스모크에서 남는 것을 봤다). 판이 살아 있었다면 스크립트가 이미 읽고 지웠거나, 못 읽고 비0 으로 끝난다.
    await removeTaskSecrets(written, osUser);
    throw e;
  }
}

// ── 노드 작업 판(#6097) — 등록 작업을 tmux 판으로 띄운다. 끝은 exit 파일로 안다(stream.jsonl · trackedTasks → taskdone).
//  하네스·프롬프트·레포·자격 리스가 없고, 명령은 kit 러너 `lively node-action <key>` 다.
//  ★ 세션 메타(@box_owner · @box_kind · @box_task)는 위탁 판과 같은 블록이다 — 모든 kill 이 assertManage 의 소유자 대조를 타므로
//   (sessions.ts) 메타가 빠지면 timeout · 경합 정리 · 실패 판 회수기가 전부 403 을 받는다.
//  ★ 작업 폴더는 `delegated/task-<id>` 가 아니라 `~/.lively/node-actions/<key>/runs/<taskId>/` — 30분 주기면 노드당 하루 48개가 쌓인다.
//   러너가 최근 회차만 남기고 정리한다(node-action-core pruneRuns).
//  ★ 디스크가 100% 면 판을 띄우기 전 쓰기(params · stream · exit)가 먼저 실패한다 — 예비 파일(64MB)을 **먼저** 지운 뒤 쓰고,
//   그래도 안 되면 `disk_full:` 로 던진다(게이트웨이가 timeout 까지 매달리지 않고 즉시 실패로 닫는다). 러너가 끝날 때 예비를 다시 만든다.
export const NODE_ACTION_KEY_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*$/;
export function nodeActionsRoot(): string { return path.join(os.homedir(), ".lively", "node-actions"); }
export function nodeActionRunDir(action: string, taskId: number): string { return path.join(nodeActionsRoot(), action, "runs", String(taskId)); }
export function livelyCliPath(): string { return path.join(os.homedir(), ".lively", "bin", "lively"); }

export async function spawnActionSession(input: {
  user: LivelyUser; taskId: number; action: string; params: Record<string, unknown>;
  /** 이 노드에 배정돼 도는 위탁 폴더(러너가 작업 중으로 본다). */
  openTaskDirs?: string[];
  gatewayUrl?: string | null; tenantSlug?: string | null;
}): Promise<{ sessionId: string; taskDir: string; workspace: string }> {
  if (!NODE_ACTION_KEY_RE.test(input.action)) throw new Error(`노드 작업 이름이 규칙 밖입니다: ${JSON.stringify(input.action)}`);
  if (!Number.isInteger(input.taskId) || input.taskId <= 0) throw new Error(`노드 작업은 숫자 taskId 가 필요합니다: ${input.taskId}`);
  const cli = livelyCliPath();
  try { await fsp.access(cli); } catch { throw new Error(`kit_outdated: 이 컴퓨터에 lively CLI 가 없습니다(${cli}) — lively update`); }
  await fsp.rm(path.join(nodeActionsRoot(), ".reserve"), { force: true }).catch(() => { /* 없음 */ });
  const runDir = nodeActionRunDir(input.action, input.taskId);
  try {
    await fsp.mkdir(runDir, { recursive: true, mode: 0o700 });
    await fsp.writeFile(path.join(runDir, "params.json"), JSON.stringify(input.params), { mode: 0o600 });
    for (const f of ["exit", "stream.jsonl", "stderr.log"]) await fsp.rm(path.join(runDir, f), { force: true });
  } catch (e) {
    throw new Error(`disk_full: 노드 작업 폴더를 쓰지 못했습니다(${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? e})`);
  }
  //  공유 루트 — 러너가 이 아래 project · legacy-project · delegated 만 본다(게이트웨이가 준 경로를 믿지 않는다).
  const { base: sharedBase } = await resolveRootPath(input.user, "shared", "", null);
  const user = input.user;
  const id = `${sessionPrefix(user)}${crypto.randomBytes(4).toString("hex")}`;
  const q = (v: string) => `"${v.replace(/(["\\$`])/g, "\\$1")}"`;
  // 완료는 결과 파일로 확인한다. 중앙이 접수 응답을 놓쳐도 대화형 셸을 남기지 않는다.
  const exitFile = path.join(runDir, "exit");
  const script = `${q(cli)} node-action ${input.action} --params ${q(path.join(runDir, "params.json"))} --json`
    + ` > ${q(path.join(runDir, "stream.jsonl"))} 2> ${q(path.join(runDir, "stderr.log"))}`
    + `; echo $? > ${q(exitFile + ".tmp")} && mv ${q(exitFile + ".tmp")} ${q(exitFile)}`;
  const args = ["new-session", "-d", "-s", id];
  args.push("-e", `LANG=${PANE_LOCALE}`, "-e", `LC_CTYPE=${PANE_LOCALE}`, "-e", `LC_ALL=${PANE_LOCALE}`);
  args.push("-e", `LIVELY_TASK_ID=${input.taskId}`, "-e", `${SESSION_KIND_ENV}=task`, "-e", `LIVELY_SESSION_ID=${id}`);
  args.push("-e", `LIVELY_NODE_SHARED_ROOT=${sharedBase}`);
  args.push("-e", `LIVELY_NODE_OPEN_TASK_DIRS=${JSON.stringify((input.openTaskDirs ?? []).filter((x) => typeof x === "string").slice(0, 200))}`);
  args.push(...taskGatewayEnvArgs(input.gatewayUrl, input.tenantSlug));
  args.push("-c", runDir, "sh", "-lc", script);
  const ownerId = user.userId || user.email || "";
  // 한 번에 시작하고 표식을 붙여 즉시 끝나는 회차도 별도 set-option 호출과 경합하지 않게 한다.
  args.push(";", "set-window-option", "-t", id + ":", "remain-on-exit", "off");
  for (const [name, value] of Object.entries({
    "@box_harness": "action", "@box_owner": ownerId, "@box_kind": "task",
    "@box_label": `노드 작업 ${input.action} #${input.taskId}`, "@box_dir": runDir,
    "@box_auto": "1", "@box_task": String(input.taskId), "@box_invites": "[]",
  })) args.push(";", "set-option", "-t", id, name, value);
  await tmux(args);
  return { sessionId: id, taskDir: runDir, workspace: runDir };
}

/** 노드 작업 판이 남긴 상세(plan · evicted · report)를 읽는다(#6097) — 자리는 노드가 정한다(게이트웨이는 작업·태스크·이름만 보낸다). */
export const NODE_ACTION_ARTIFACTS = ["plan", "evicted", "report"] as const;
export async function readActionArtifact(action: string, taskId: number, name: string): Promise<unknown> {
  if (!NODE_ACTION_KEY_RE.test(action)) throw new Error("노드 작업 이름이 규칙 밖입니다");
  if (!Number.isInteger(taskId) || taskId <= 0) throw new Error("taskId 가 숫자가 아닙니다");
  if (!(NODE_ACTION_ARTIFACTS as readonly string[]).includes(name)) throw new Error(`모르는 상세입니다: ${name}`);
  const file = path.join(nodeActionRunDir(action, taskId), `${name}.json`);
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return null;
  if (st.size > 2 * 1024 * 1024) throw new Error("상세가 너무 큽니다(2MB 초과)");
  return JSON.parse(await fsp.readFile(file, "utf8"));
}

// ── 완료 감지·수집 — exit 파일 등장 = 종결. 결과는 상한(8KB)으로 잘라 보고(전문은 taskDir 에 남는다). ──
//  harness — 결과 스키마가 하네스마다 다르므로 **무엇으로 돌렸는지**를 함께 들고 다녀야 최종 텍스트를 뽑을 수 있다(#1710).
//  구 레코드(값 없음)는 claude 로 본다 — 그때는 claude 전용이었으므로 그게 사실이다.
//  osUser — 작업 폴더를 읽을 경계. 격리 사용자면 넘긴다(저장소 분리 배포에선 게이트웨이가 그 폴더를 직접 못 본다).
export interface TaskWatch { taskId: number; sessionId: string; taskDir: string; harness?: string; osUser?: string | null }
//  metrics(#6111) — 스트림에서 잰 실행 기록(토큰 · 비용 · 왕복 · 도구 호출). 못 쟀으면 null, 구 노드는 칸 자체가 없다.
export interface TaskOutcome { taskId: number; ok: boolean; exit: number | null; summary?: string; error?: string; metrics?: RunMetrics | null }

export async function checkTask(w: TaskWatch): Promise<TaskOutcome | null> {
  const tfs = taskFsFor(w.osUser);
  // 두 단계로 읽는다 — 실행 중인 틱마다 스트림 전체를 끌어오지 않게(멤버 경계면 그게 곧 왕복 크기다).
  //  조회 자체가 실패하면(중계 장애) «아직 실행 중» 으로 둔다 — 끝났다고 단정하면 멀쩡한 작업을 실패로 확정한다.
  let first: Record<string, TaskRead | null>;
  try { first = await tfs.readMany([{ key: "exit", path: path.join(w.taskDir, "exit"), max: 64 }]); }
  catch { return null; }
  if (!first.exit) return null; // 아직 실행 중
  const exitRaw = first.exit.buf.toString("utf8").trim();
  const exit = Number.parseInt(exitRaw, 10);
  const code = Number.isFinite(exit) ? exit : null;
  const rest = await tfs.readMany([
    { key: "stream", path: path.join(w.taskDir, "stream.jsonl"), max: Number.MAX_SAFE_INTEGER },
    { key: "stderr", path: path.join(w.taskDir, "stderr.log"), max: 16 * 1024, tail: true },
  ]).catch(() => ({} as Record<string, TaskRead | null>));   // 결과 없음 — 종결 판정은 이미 섰다
  const stream = rest.stream ? rest.stream.buf.toString("utf8") : "";
  const summary = extractResult(stream, w.harness).slice(0, SUMMARY_CAP);
  //  #6111 실행 기록 — 이미 끝까지 읽은 스트림에서 같이 잰다. 던지지 않는다(못 재면 null).
  const metrics = tryRunMetrics(stream, w.harness);
  if (code === 0) return { taskId: w.taskId, ok: true, exit: code, summary, metrics };
  const err = rest.stderr ? rest.stderr.buf.toString("utf8").slice(-2048) : "";
  return { taskId: w.taskId, ok: false, exit: code, summary, error: err || `exit=${exitRaw}`, metrics };
}

/** buf 끝에서 잘린 UTF-8 문자(멀티바이트 선두만 있고 뒤가 안 온 것)를 뺀 길이. 온전하면 buf.length.
 *  tailTask 는 바이트 상한(256KB)·쓰기 도중 시점으로 자르므로 한글(3바이트)이 경계에 걸리면, 조각마다 디코드할 때
 *  양쪽 조각에 U+FFFD 가 박혀 이어 붙여도 원문이 복원되지 않는다. 잘린 문자는 이번 조각에서 빼고 next 를 그 앞에 두면 다음 조각이 문자를 통째로 가져간다. */
export function utf8CompleteLength(buf: Uint8Array): number {
  const len = buf.length;
  for (let k = 1; k <= Math.min(3, len); k++) {
    const b = buf[len - k];
    if ((b & 0xc0) === 0x80) continue;                 // 이어지는 바이트 — 선두를 더 찾는다
    if (b < 0x80) return len;                          // ASCII 로 끝남 — 온전
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return k >= need ? len : len - k;                  // 선두 뒤 바이트가 모자라면 선두부터 뺀다
  }
  return len;                                          // 이어지는 바이트만 3개 — 4바이트 문자가 온전하거나 깨진 입력(그대로 둔다)
  // 깨진 입력을 잘라 내지 마라 — 끝 ≤3바이트만 보류해야 바이트가 하나라도 더 오면 풀린다. 더 넓게 자르면 next 가 from 에 묶여 tail 이 멈춘다.
}

// 진행 로그 tail(§11) — stream.jsonl 을 from 바이트부터 읽어 청크 반환. done=exit 파일 존재.
//  중앙(로컬)·원격(노드 RPC 릴레이) 공용. 파일 미존재(claude 시작 전)면 빈 청크.
export interface TailResult { chunk: string; next: number; done: boolean; exit: number | null }
/** 한 번에 읽는 상한. */
const TAIL_CHUNK = 256 * 1024;
export async function tailTask(taskDir: string, from: number, osUser?: string | null): Promise<TailResult> {
  let chunk = "", next = from, exit: number | null = null, done = false;
  let got: Record<string, TaskRead | null>;
  //  스트림 조각과 종료 파일을 **한 번에** — 화면·CLI 가 초 단위로 부르는 자리다.
  try {
    //  ⚠ exit 를 **먼저** 읽는다(readMany 는 차례로 읽는다) — exit 는 하네스가 끝난 뒤에 생기므로 먼저 봤으면 뒤에 읽는 스트림은 최종본이다.
    //   거꾸로면 스트림을 읽은 직후 끝난 판에서 낡은 size 로 atFinalEof 가 서서 잘린 문자를 그대로 내준다.
    got = await taskFsFor(osUser).readMany([
      { key: "exit", path: path.join(taskDir, "exit"), max: 64 },
      { key: "stream", path: path.join(taskDir, "stream.jsonl"), from, max: TAIL_CHUNK },
    ]);
  } catch { return { chunk, next, done, exit }; }   // 조회 실패 = 모름(실행 중으로 둔다)
  const s = got.stream;
  if (s) {
    if (s.size > from) {
      // 파일 끝까지 다 읽었고 종료 파일이 있으면 더 올 바이트가 없다 — 깨진 꼬리라도 그대로 내줘야 소비자가 멈추지 않는다.
      const atFinalEof = !!got.exit && from + s.buf.length >= s.size;
      const n = atFinalEof ? s.buf.length : utf8CompleteLength(s.buf);
      chunk = s.buf.subarray(0, n).toString("utf8"); next = from + n;
    }
    else next = s.size < from ? s.size : from;        // 재시도로 파일이 짧아졌으면 리셋
  }
  if (got.exit) { const e = got.exit.buf.toString("utf8").trim(); done = true; exit = Number.isFinite(Number(e)) ? Number(e) : null; }
  return { chunk, next, done, exit };
}

// 세션 강제 종료(수집 후 정리·타임아웃·취소). 없는 세션은 무시.
export async function killTaskSession(sessionId: string): Promise<void> {
  try { await tmux(["kill-session", "-t", sessionId]); } catch { /* 이미 없음 */ }
}
/** 판을 닫는다 — 이미 없으면 조용히, 닫지 못했으면 던진다(부른 쪽이 다시 한다). */
export async function closeTaskPane(sessionId: string): Promise<void> {
  try { await tmux(["kill-session", "-t", sessionId]); }
  catch (e) { if (!/can't find session|session not found|no server running|error connecting to/i.test(String((e as Error)?.message ?? e))) throw e; }
}
