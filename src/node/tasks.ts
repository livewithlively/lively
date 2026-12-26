// 위탁 태스크 러너(P2 #869) — 중앙(게이트웨이=내장 노드)과 원격 노드 에이전트가 **공유**하는 실행 헬퍼.
// 태스크 = 워커 세션(tmux) 1개: 프롬프트 파일 → `claude -p "$(cat prompt)" > result.json; echo $? > exit; exec $SHELL`.
//  - 프롬프트는 파일로만 전달(셸 문자열에 사용자 텍스트 미포함 = 인젝션 차단, 경로는 숫자 taskId 로만 구성).
//  - 세션은 완료 후에도 셸로 남아(웹터미널로 사후 검시 가능) — 성공 수집 후 스케줄러가 종료, 실패는 보존.
//  - 완료 감지 = exit 파일 등장(폴링) — 화면 파싱보다 견고(F5).
//  - v1 제약: 워크스페이스는 공유 루트(rootKey=shared)만 — 격리(700) 개인 홈엔 게이트웨이/에이전트가 파일을 못 쓴다.
import { SESSION_KIND_ENV } from "../sessions/session-kind.js";
import { gatewayCapability } from "../sessions/gateway-capabilities.js";   // #4687 — 작업 폴더 공개범위 판정(게이트웨이에서만 등록)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants as fsConstants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { nodeCodexBin } from "../terminal/node-codex-bin.js";
import os from "node:os";
import crypto from "node:crypto";
import type { LivelyUser } from "../context.js";
import {
  TMUX_BIN, PANE_LOCALE, HARNESSES, resolveRootPath, resolveProfileConfigDir, profileConfigDir, sessionPrefix, ensureMemberOsUser,
} from "../terminal/terminal-sessions.js";
import { wrapAsMember, isolationInfraReady, memberExecConfigured, fileOpsAtMemberBoundary, SCOPE_WITHOUT_CAPS } from "../terminal/terminal-isolation.js";
import { sessionMaxFileEnvArgs } from "../terminal/session-file-limit.js";
import { ensureProfileKitWired } from "../terminal/profile-kit-seed.js";   // #4135 — 프로필 dir 은 mkdir 만으론 빈 껍데기다
import { memberRm, memberWriteFile, memberWriteSecretFile, memberNodeJson } from "../terminal/terminal-member-fs.js";   // 저장소 분리 배포의 작업 폴더 op(아래 TaskFs)
import { LEASE_ENV_NAME, redactTaskError, taskSecretValues } from "./task-secrets.js";   // #4422 — 리스 값은 명령줄·오류 문장에 안 싣는다
import { CODEX_LOGIN_LEASE, codexRunHome } from "./codex-run-home.js";   // #6830 — 빌린 Codex 로그인은 그 판만의 폴더에서
import { provisionTaskRepo, type RepoProvisionAuth } from "../project/project-provision.js";
// 공유폴더 그룹쓰기 계약(2770/660) — 위탁 작업 폴더도 격리 워커(box_<멤버>)가 써야 하므로 같은 계약을 적용한다.
import { grantSharedGroupWrite, SHARED_FILE_MODE } from "../project/project-fs.js";
import type { NodeResources } from "./protocol.js";
import { deriveWriteCap } from "../terminal/terminal-sessions.js";
import { muxGenerationsActive, muxTmux } from "../terminal/mux-generations.js";   // #4931 — 노드 tmux 세대
import { tmuxCliEnv } from "../terminal/tmux-exec.js";   // #6218 — tmux CLI env 한 벌(노드가 PATH 를 다시 만들면 거기에 넣는다)
import { LOGIN_PROBES } from "./harness-login.js";   // #6237 — 이 PC 의 AI 로그인을 재는 명령과 출력 읽기
import { memAvailableMb } from "../ops/host-mem.js"; // #1059 공용 메모리 지표(백필 게이트와 단일 소스)
import { saysUsageLimit } from "../scheduler/actions/quota-hold.js";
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
//  ⚠ 판정은 `--version` 1회(네 하네스 모두 무부작용). 노드가 붙을 때(hello)와, 붙은 뒤 새 AI 의 실행 파일이 보일 때(#6218 — only 에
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
    try {
      await execFileAsync(h.bin, ["--version"], { timeout: 5000, shell: process.platform === "win32" });
      out.push(h.key);
    } catch { /* 없거나 못 뜬다 → 이 노드에선 못 연다. 목록에서 빠지는 것이 곧 사실이다(추측해서 넣지 않는다) */ }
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

// ── 태스크 스폰 ──
export interface RunTaskInput {
  user: LivelyUser;            // 의뢰자(과금·귀속 신원 — D1: 의뢰자 시트)
  // 작업 폴더 이름이 되는 id. 위탁은 org_task 의 숫자 id, 리브 계열 헤드리스 턴(프로젝트 대화·처음 설정 분석)은 문자열 턴 id 다
  //  (턴은 org_task 행을 만들지 않는다 — 배치 의미(재시도·용량·타임아웃)가 채팅 한 턴에 안 맞는다).
  taskId: number | string;
  rootKey: string;             // v1: 'shared' 만 허용(검증은 호출부)
  subpath: string;             // 공유 루트 하위 작업 폴더(비우면 delegated/<id>)
  prompt: string;
  harness: string;             // v1: 'claude' 만
  repo?: string | null;        // 지정 시 게이트웨이가 공유 base clone→worktree 자동 provision, cwd=worktree(#458 재사용)
  gitRef?: string | null;      // worktree 분기 기준 브랜치(origin/<ref>) — 없으면 base HEAD
  flags?: Record<string, string>;  // 화이트리스트(--model/--effort)만 적용
  // **사람이 준 값이 아니라 코드가 만든 인자**를 화이트리스트 밖으로 싣는 축 — 리브 계열 헤드리스 턴(--disallowedTools 거부 목록 ·
  //  --session-id/--resume)과 증류 배치 위탁(#6114 — claude 기본 도구 닫기 `--disallowedTools …`, 스케줄러가 붙인다).
  //  그 밖의 위탁은 안 쓴다(undefined). 샌드박스 판(sandbox-task.ts)도 같은 값을 받는다.
  //  ⚠ 여기 사람 텍스트를 넣지 마라 — 이 배열은 셸 명령줄에 그대로 펼쳐진다. 사람 텍스트는 프롬프트 파일뿐이다.
  extraFlags?: string[];
  // 승인 우회(기본 true = 위탁). 리브는 false — 사람이 화면에서 보고 있다(taskScript 주석 참조).
  bypassPermissions?: boolean;
  // 세션 목록에 보일 이름(@box_label). 없으면 `위탁 #<taskId>`. 프로젝트 화면의 리브 대화(#1757)는 턴이 도는 몇 초 동안
  //  사이드바에 그 프로젝트의 세션으로 잠깐 보이므로 사람 말로 이름을 준다("리브 · 프로젝트 대화").
  label?: string;
  // 시스템 프롬프트에 **덧붙일** 지문(#1757 프로젝트 도우미 역할). 코드가 만든 텍스트만 — 사람 텍스트 금지(프롬프트 파일로).
  //  claude — 턴 폴더에 system.md 로 쓰고 `--append-system-prompt-file <path>` 로 싣는다(셸 인용 없음 — 경로만 인자에 간다).
  //  codex — `-c developer_instructions=<TOML 문자열>`(#6302 · 같은 «덧붙이기» 뜻 — codexDeveloperInstructions 머리말). 상한을 넘으면 던진다.
  //  그 밖의 하네스는 무시하고 경고만 남긴다(실측하지 않은 플래그를 추측해 넣지 않는다).
  systemPrompt?: string;
  env?: Record<string, string>;    // 자격 리스(CLAUDE_CODE_OAUTH_TOKEN 등) — 값은 명령줄이 아니라 0600 자격 파일로 가고, 워커 셸이 읽어 하네스 env 로만 올린다(#4422)
  // 레포 provision 주입(#905 C4) — **노드엔 DB 가 없다**. 게이트웨이가 레지스트리 git_url + (의뢰자 본인) git 자격을
  //  조회해 실어 보낸다. 없으면 노드는 종전대로 DB 를 읽으려다 실패하고 "레지스트리에 없다"는 오진을 낸다.
  //  중앙(게이트웨이 내장 노드) 실행 시엔 미설정 — 거기선 DB 를 직접 읽는 게 정상이다.
  repoAuth?: RepoProvisionAuth;
  // ★ 이 위탁을 낸 **게이트웨이의 주소·워크스페이스** (#4012 T5). 판 안의 하네스·MCP·훅이 **어디에 붙을지**다.
  //  왜 필요(2026-09-16 실사고): 한 박스에 게이트웨이가 둘 있거나(맥미니 olddev + 매니지드 노드) 앱 로그인이 다른
  //   곳을 가리키면, 판이 `~/.lively/gateway-url` 을 읽어 **남의 워크스페이스에 붙었다** — olddev 의 83개 테넌트
  //   증류 배치가 운영 워크스페이스 자료를 읽고 지식을 썼다. 대화형 세션은 이미 LVLY_TENANT_SLUG 를 싣는데
  //   위탁 판만 둘 다 빠져 있었다.
  //  ⚠ 노드엔 DB 가 없으므로 여기서 조회하지 않는다 — **보낸 쪽(게이트웨이)이 안다.** 없으면 안 싣는다(구 게이트웨이 무회귀).
  gatewayUrl?: string | null;
  tenantSlug?: string | null;
  // 저장소 정책 session_max_file_gb · session_disk_freeze_enabled — 노드엔 DB 가 없어 보내는 쪽이 싣는다.
  maxFileGb?: number;
  freezableScope?: boolean;
}

//  주소 모양 — `src/gateway-url.ts` 의 SAFE_GATEWAY_URL 과 같은 자. 그 모듈은 DB 를 끌어와 노드 번들에 못 들인다.
const TASK_GW_URL = /^https?:\/\/[A-Za-z0-9._-]+(:\d{1,5})?$/;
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
export interface RunTaskResult { sessionId: string; taskDir: string; workspace: string }

// 플래그 화이트리스트는 **그 하네스의 것**이다(#1710) — 종전엔 claude 것 하나로 모든 위탁을 검사해,
//  다른 하네스의 유효한 값이 거부되거나 그 하네스에 없는 플래그가 통과할 수 있었다.
const flagWhitelist = (key: string): Map<string, { name: string; type: string; choices?: string[]; label: string }> =>
  new Map((HARNESSES.find((h) => h.key === key)?.flags ?? []).map((f) => [f.name, f]));

/** 플래그 맵(--model/--effort) → 그 하네스의 argv 조각. 순수 함수 — 엣지 표로 검증한다(task-flags.test).
 *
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
  const whitelist = flagWhitelist(harnessKey);
  const out: string[] = [];
  for (const [name, raw] of Object.entries(flags ?? {})) {
    const def = whitelist.get(name);
    const v = String(raw ?? "");
    if (!def || !v || (def.choices && !def.choices.includes(v))) continue;
    if (harnessKey === "codex" && name === "--effort") out.push("--config", `model_reasoning_effort=${v}`);
    else out.push(name, v);
  }
  return out;
}

// ── 위탁 헤드리스 규약(#1710) ────────────────────────────────────────────────────────
// 위탁은 대화형 세션이 아니라 **한 번의 헤드리스 실행**이라, 세션 카탈로그(catalog.ts)의 축과 다른 것이 필요하다:
//  ① 프롬프트를 어떻게 넣나(stdin ↔ argv) ② 진행 스트림을 어떤 형식으로 뱉나 ③ 최종 텍스트를 어디서 뽑나.
// 종전엔 이 셋이 전부 claude 규약으로 스크립트 한 줄에 박혀 있었고, 그래서 `harness.key !== "claude"` 로
// 위탁 자체를 막고 있었다(v1). 아래 값은 전부 실측이다(2026-08-14, 각 하네스 --help + 실제 1회 실행):
//
//  claude       `claude -p … --output-format stream-json --verbose` · stdin ○ · `{type:"result", result:"…"}`
//  codex        `codex exec --json …`                                · stdin ○ · `{type:"item.completed", item:{type:"agent_message", text}}`
//  antigravity  `agy --print "<프롬프트>" --output-format stream-json` · stdin **✗**(flag needs an argument) · `{event:"result", result:{response}}`
//  grok         `grok --prompt-file <p> --output-format streaming-messages-json` · stdin ✗ 대신 **--prompt-file**(argv 상한 무관) · `{type:"result", result:"…"}`
//  opencode     `opencode run --format json "<메시지>"`                · **표에 없다** — 아래 참조
//
// ⚠ opencode 를 넣지 않은 이유(정직 표기): 규약(`run` 서브커맨드 · `--format json`)은 --help 로 알지만,
//  이 머신에서 실제로 돌려 보니 **25분 넘게 stdout·stderr 한 바이트도 없이 매달렸다**(자격·모델 미설정 추정).
//  그 상태로 위탁을 열면 워커가 조용히 매달려 타임아웃(1h)까지 '실행 중'이 된다 — 위탁에서 가장 나쁜 실패다.
//  스키마를 실측하고 응답을 받아 본 뒤에 한 줄 추가하면 열린다(그때 task-script.test 의 S4·S5·S10 도 함께).
//
// ⚠ stdin 을 못 받는 하네스는 프롬프트가 argv 로 간다 → 리눅스 MAX_ARG_STRLEN(131,072B) 상한에 걸린다.
//  그 실패는 **하네스가 실행조차 안 되는** 형태라 조용하다(stream 0줄·배치 무한 재시도, #1289 사고와 동형).
//  그래서 그런 하네스는 접수 시점에 크기를 재서 **미리 거부**한다(spawnTaskSession) — 뒤늦게 죽게 두지 않는다.
export interface HeadlessSpec {
  /** 하네스 실행 부분(리다이렉션 앞까지). promptPath 는 숫자 taskId 로만 구성된 화이트리스트 경로다.
   *  bypass = 승인 우회 플래그 조각(**앞 공백 포함**, 또는 빈 문자열) — taskScript 가 만들어 넣는다. */
  run: (bin: string, flags: string, promptPath: string, bypass: string) => string;
  /** 사람이 안 보는 배치에서 승인을 우회하는 플래그 — **하네스마다 이름이 다르다.**
   *  종전엔 이 플래그가 각 run 문자열에 박혀 있어 "우회는 항상 켜짐"이 구조였다. 위탁(배치)에는 맞지만
   *  **리브(#1631)처럼 사람이 화면에서 보고 있는 대화형**에는 그대로 쓰면 안 된다 — 승인 없이 셸·파일을
   *  만지는 에이전트를 사람 앞에 앉히는 꼴이다. 그래서 우회 여부를 **호출자가 정하게** 축으로 세웠다
   *  (taskScript 의 bypassPermissions). 우회를 끄는 쪽은 대신 허용 도구를 좁혀서 위험을 줄인다. */
  bypassFlag: string;
  /** 진행 스트림(JSONL)에서 최종 응답 텍스트를 뽑는다 — 스키마가 하네스마다 다르다. */
  extract: (jsonl: string) => string;
  /** 하네스가 말한 실패의 까닭 — 최종 응답과 다른 줄에 적는 하네스만 둔다. 없으면 extract 가 까닭까지 준다(claude 의 result 줄). */
  failure?: (jsonl: string) => string;
  /** 도중에 끊긴 위탁을 이을 때 읽는 것(#6830) — 그럴 수 있는 하네스만 둔다. 둘 다 스트림의 한 줄을 받는다. */
  trace?: {
    /** 대화의 번호. 하네스가 그 컴퓨터에 남긴 기록의 파일 이름에 든다. */
    conversation: (ev: Record<string, unknown>) => unknown;
    /** 하네스가 판을 실패로 끝내며 한 말. AI 가 쓴 글이나 스스로 되살아난 끊김은 아니다. */
    stop: (ev: Record<string, unknown>) => unknown;
  };
  /** 프롬프트가 argv 로 가는 하네스인가(=크기 상한이 걸린다). */
  promptViaArgv?: boolean;
}
// 뒤에서부터 첫 매치를 찾는다 — 최종 결과는 항상 스트림 끝에 있고, 중간에 같은 모양이 반복될 수 있다.
const lastMatch = (jsonl: string, pick: (ev: Record<string, unknown>) => string | null): string => {
  const lines = jsonl.split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const got = pick(JSON.parse(lines[i]) as Record<string, unknown>);
      if (got != null) return got;
    } catch { /* 부분 줄·비JSON 무시 */ }
  }
  return "";
};
export const HEADLESS: Record<string, HeadlessSpec> = {
  claude: {
    run: (bin, f, p, bypass) => `${bin} -p ${f} --output-format stream-json --verbose${bypass} < "${p}"`,
    bypassFlag: "--dangerously-skip-permissions",
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
    trace: { conversation: (ev) => ev.session_id, stop: (ev) => (ev.type === "result" && ev.is_error !== false ? ev.result : null) },
  },
  codex: {
    // exec = codex 의 헤드리스 서브커맨드. `--json` 이 진행 이벤트를 JSONL 로 뱉고, 프롬프트는 stdin 으로 받는다
    //  ("instructions are read from stdin" — --help). 승인 우회는 대화형 세션 플래그와 별개로 이 플래그다.
    run: (bin, f, p, bypass) => `${bin} exec --json${bypass} ${f} < "${p}"`,
    bypassFlag: "--dangerously-bypass-approvals-and-sandbox",
    extract: (j) => lastMatch(j, (ev) => {
      const it = ev.item as { type?: string; text?: string } | undefined;
      if (ev.type === "item.completed" && it?.type === "agent_message" && typeof it.text === "string") return it.text;
      //  한도에 닿으면 답 없이 `turn.failed` 로 끝나고 stderr 에는 «Reading prompt from stdin...» 뿐이다. 이 문장을 안 읽으면 한도인 줄 모르고
      //   10분마다 다시 낸다(2026-12-24 — 증류가 2시간 반에 47번 실패). 한도만 읽는다: 요약은 인증 실패 판정(task-failure.ts)도 보는데,
      //   다른 실패 문장까지 실으면 토큰 갱신이 겹친 잠깐의 401 에도 업무가 꺼진다.
      const failed = ev.type === "turn.failed" ? (ev.error as { message?: unknown } | undefined)?.message : null;
      return typeof failed === "string" && saysUsageLimit(failed) ? failed : null;
    }),
    //  `error` 는 스스로 되살아난 끊김에도 적힌다 — 그것을 마지막 까닭으로 읽으면 다른 일로 끝난 판이 로그인 탓이 된다. 끝을 말하는 turn.failed 를 먼저 본다.
    failure: (j) => {
      const said = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
      return lastMatch(j, (ev) => (ev.type === "turn.failed" ? said((ev.error as { message?: unknown } | undefined)?.message) : null)) || lastMatch(j, (ev) => (ev.type === "error" ? said(ev.message) : null));
    },
    trace: { conversation: (ev) => (ev.type === "thread.started" ? ev.thread_id : null), stop: (ev) => (ev.type === "turn.failed" ? (ev.error as { message?: unknown } | undefined)?.message : null) },
  },
  antigravity: {
    // ⚠ agy 는 `--print` 가 **값을 요구**한다(`--print < file` 은 "flag needs an argument" 로 exit 2). 그래서
    //  프롬프트를 명령치환으로 넣는다 — 큰따옴표 안이라 셸이 내용을 재해석하지 않는다(단어분할·글롭 없음).
    //  ⚠ `[ -s ]` 가드는 장식이 아니다: stdin 리다이렉션(`< file`)은 파일이 없으면 **셸이 그 자리에서 실패**시키는데,
    //   명령치환은 cat 이 실패해도 **빈 프롬프트로 하네스가 그냥 돌아** exit 0 이 된다 → 빈 배치가 '성공'으로 집계된다.
    //   그 무증상 성공은 실패보다 나쁘다(#1289 의 교훈: 실패는 반드시 exit 에 남아야 한다).
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} --print "$(cat "${p}")" ${f} --output-format stream-json${bypass}`,
    bypassFlag: "--dangerously-skip-permissions",
    extract: (j) => lastMatch(j, (ev) => {
      const r = ev.result as { response?: string } | undefined;
      return ev.event === "result" && typeof r?.response === "string" ? r.response : null;
    }),
    promptViaArgv: true,
  },
  grok: {
    // grok 헤드리스는 **stdin 프롬프트를 읽지 않지만**(문서·#1701 실측) `--prompt-file` 이 있어 argv 상한도
    //  안 걸린다(경로만 argv 로 간다). streaming-messages-json 은 Messages 호환 JSONL 로 진행을 뱉고 마지막 줄이
    //  `{type:"result", subtype:"success", result:"…"}` — claude 의 stream-json 과 같은 추출 스키마다
    //  (실측 2026-08-14, grok 1.0.3 실계정 1회 실행). `[ -s ]` 가드는 antigravity 와 같은 이유: 빈/부재 프롬프트로
    //  하네스가 그냥 돌아 exit 0 이 되는 무증상 성공을 막는다(실패는 반드시 exit 에 남아야 한다 — #1289).
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} --prompt-file "${p}" ${f} --output-format streaming-messages-json${bypass}`,
    bypassFlag: "--always-approve",
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" ? (typeof ev.result === "string" ? ev.result : JSON.stringify(ev)) : null)),
  },
  cursor: {
    // Cursor 공식 print 모드는 stdin 프롬프트와 stream-json 결과를 지원한다.
    // --force 는 배치에 사람 승인자가 없을 때만 호출자가 요청한 경우 붙인다.
    run: (bin, f, p, bypass) => `[ -s "${p}" ] && ${bin} -p --output-format stream-json --trust${bypass} ${f} < "${p}"`,
    bypassFlag: "--force",
    extract: (j) => lastMatch(j, (ev) => (ev.type === "result" && typeof ev.result === "string" ? ev.result : null)),
  },
};
// argv 로 프롬프트를 넘기는 하네스의 상한 — 실측 상한(131,072B)에서 인자·환경 몫을 빼고 여유를 둔다.
export const ARGV_PROMPT_MAX = 100_000;

// ── codex 의 시스템 프롬프트 = `-c developer_instructions=<TOML 문자열>` (#6302) ──────────────────────────────
//  claude 는 `--append-system-prompt-file <파일>` 로 기본 시스템 프롬프트 **뒤에 덧붙인다**. codex 에서 같은 뜻의 자리는 설정 키
//   `developer_instructions` 다 — 그 판에 developer 메시지 하나를 더하고 codex 자신의 기본 지시(도구·샌드박스 안내)는 그대로 둔다
//   (codex-rs rust-v0.172.0 config_toml.rs · core config/mod.rs 원문 — 0.177.4 까지 같다. 실측 0.172.0: `-c developer_instructions=[1,2]`
//   → «invalid type: sequence, expected a string in `developer_instructions`» — 최상위 문자열 키로 읽힌다). 종전엔 이 자리가 없어,
//   claude 가 아닌 위탁의 systemPrompt 는 tmux 판에선 경고 한 줄과 함께, 샌드박스 판에선 아무 말 없이 버려졌다.
//  ⓘ claude 와 다른 한 가지: `-c` 는 같은 키를 **대체**한다(«~/.codex/config.toml 에서 읽었을 값을 덮는다» — codex exec --help). 멤버 PC 의
//   ~/.codex/config.toml 에 자기 developer_instructions 를 둔 사람이면 이 판에선 그 값 대신 이 값이 실린다(병합 없음). 샌드박스 판은 빈
//   CODEX_HOME 이라 해당 없다. 그 파일을 읽어 합치지 않는다 — 노드가 멤버의 하네스 설정을 열어 볼 일이 아니다.
//  ⚠ 이웃 키를 쓰지 마라: `instructions` · `model_instructions_file` 은 기본 지시를 **갈아 끼운다**(우선순위 base_instructions > file >
//   instructions). claude `--system-prompt`(교체)에 가까워 보이지만 codex 의 도구·샌드박스 안내가 통째로 빠져 판이 망가진다 — 교체를 원하는
//   호출자가 생겨도 codex 엔 안전한 짝이 없으니 덧붙이기로 싣는다.
//  ⚠ 파일로 받는 키가 없다(`developer_instructions_file` 없음 · `experimental_instructions_file` 은 0.172 에 없다) → 본문이 codex 의 **실행
//   인자 하나**가 된다 → 인자 하나의 벽(리눅스 MAX_ARG_STRLEN 131,072B — argv 프롬프트와 같은 벽)에 걸린다. 그래서 ARGV_PROMPT_MAX 를 넘으면
//   **자르지 않고 접수에서 던진다**(잘린 지시는 무증상으로 다른 판을 만든다 · 넘긴 채 띄우면 exec 이 E2BIG — #1289 의 «실행조차 안 됨»).
//   실측 크기: 지금 유일한 생산자(프로젝트 대화 리브 지문 — projectChatPersona)는 ≈2.4KB, 가장 큰 지시 축(에이전트 실행 지시
//   RUN_INSTRUCTIONS_MAX 20,000자)도 한글 전부여도 ≈60KB 라 상한 안이다. macOS 는 인자 하나의 상한이 없다(ARG_MAX 1MB 가 전부).
//   윈도우 노드는 명령줄 전체가 32,767자라 그보다 먼저 막힐 수 있다(미실측) — 그때는 exec 이 실패해 exit≠0 과 stderr.log 로 남는다(조용하지 않다).
//  ⚠ `-c key=value` 의 value 는 TOML 로 읽고 **못 읽으면 날 문자열을 그대로** 쓴다(codex exec --help) — 이스케이프가 틀리면 실패가 아니라
//   «\n 이 글자로 박힌» 지시가 조용히 들어간다. 그래서 JSON.stringify 를 빌리지 않는다: JSON 은 U+007F 를 날로 두고(TOML 은 금지)
//   외톨이 서로게이트를 `\ud800` 으로 낸다(TOML 의 \u 는 스칼라 값만). 실측(codex-cli 0.172.0 의 `-c` 파서): 둘 다 TOML 로 못 읽혀 날 문자열로
//   떨어지고, 아래 tomlBasicString 의 `\u007F` 는 읽힌다.

/** (순수) TOML 1.0 basic string — `"` 로 감싸고 `"` · `\` · 제어문자(U+0000–U+001F · U+007F)를 이스케이프한다. 그 밖(한글·이모지·U+2028)은 그대로.
 *  외톨이 서로게이트는 TOML 이 나타낼 수 없어(UTF-8 로도 \u 로도) U+FFFD 로 바꾼다 — claude 의 system.md 를 utf8 로 쓸 때 Node 가 하는 것과 같다. */
export function tomlBasicString(s: string): string {
  let out = '"';
  for (const ch of s) {   // 코드 포인트 단위 — 짝 맞은 서로게이트(이모지)는 한 덩이로 온다
    const cp = ch.codePointAt(0) as number;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (cp < 0x20 || cp === 0x7f) out += `\\u${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    else if (cp >= 0xd800 && cp <= 0xdfff) out += "\uFFFD";
    else out += ch;
  }
  return out + '"';
}

/** codex 의 `-c` 값 한 덩이 — `developer_instructions=<TOML basic string>`. 상한(ARGV_PROMPT_MAX, UTF-8 바이트)을 넘으면 던진다(자르지도 버리지도 않는다). */
export function codexDeveloperInstructions(systemPrompt: string): string {
  const kv = `developer_instructions=${tomlBasicString(systemPrompt)}`;
  const bytes = Buffer.byteLength(kv, "utf8");
  if (bytes > ARGV_PROMPT_MAX) {
    throw new Error(`시스템 프롬프트가 codex 위탁 상한을 넘습니다(${bytes.toLocaleString()}B > ${ARGV_PROMPT_MAX.toLocaleString()}B) — codex 는 시스템 프롬프트를 실행 인자 하나(-c developer_instructions=…)로만 받습니다(파일로 받는 키가 없음). 시스템 프롬프트를 줄이거나 claude 로 위탁하세요.`);
  }
  return kv;
}

export interface TaskScriptOpts {
  /** 승인을 우회할까. **기본 true = 종전 위탁 동작**(사람이 안 보는 배치라 우회가 맞다).
   *  false 는 사람이 화면에서 보고 있는 대화형(리브 #1631) — 우회 없이 돌고, 허용 도구를 좁혀 위험을 줄인다. */
  bypassPermissions?: boolean;
  /** 자격 리스 env **이름**(#4422) — 값은 작업 폴더의 자격 파일(taskLeaseFile)에 있다. 스크립트가 읽어 하네스 env 로 올리고 지운다.
   *  비었거나 없으면 종전 스크립트와 바이트 동일하다. 이름은 스크립트에 그대로 박히므로 LEASE_ENV_NAME 밖이면 던진다. */
  leaseEnv?: readonly string[];
  /** spawn 마다 새로 뽑는 1회용 값(SPAWN_NONCE) — 주면 자격 파일 이름에 붙는다(taskLeaseFile). 쓰는 쪽과 **같은 값**이어야 한다. */
  spawnNonce?: string;
}

/** 자격 파일 자리(#4422) — 작업 폴더 바로 아래, 이름 하나에 파일 하나(값을 가공 없이 그대로 담는다 — 셸 인용이 필요 없다).
 *  tag = spawn 마다 새로 뽑는 1회용 값(spawnNonce). 같은 태스크를 두 판이 함께 띄우면(두 게이트웨이가 겹치는 배포 구간) 둘이 같은 작업 폴더를
 *  쓰는데, 태그가 없으면 같은 파일 하나를 두고 한쪽이 읽고 지운 뒤 다른 쪽이 «cat: 없음» 으로 죽는다. */
export function taskLeaseFile(taskDir: string, name: string, tag?: string): string {
  return path.join(taskDir, tag !== undefined ? `.lease-${tag}-${name}` : `.lease-${name}`);
}
/** spawnNonce 규칙 — 스크립트 문자열에 그대로 박히므로 소문자 16진수만. */
export const SPAWN_NONCE = /^[0-9a-f]{8,32}$/;
/** 이보다 오래된 자격 파일은 읽힐 일이 없다 — 정상 판은 뜨자마자(수 초 안에) 읽고 지운다. 남은 것은 판 안의 첫 명령이 죽은 잔재다. */
export const LEASE_STALE_MS = 10 * 60_000;

/**
 * 자격 파일을 **워커 uid 소유 0600** 으로 쓴다(#4422). 워커만 읽는다 — 다른 멤버도 여는 공유 작업 폴더라 그룹 권한(660)이면 안 된다.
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

export function taskScript(harnessKey: string, bin: string, flags: string[], taskDir: string, opts?: TaskScriptOpts): string {
  // 사용자 텍스트는 프롬프트 파일 안에만 있다 — 이 문자열의 가변부는 숫자/화이트리스트 경로뿐.
  //  stream-json = 진행 이벤트를 stream.jsonl 에 줄단위 append → logs tail(파일 오프셋)로 실시간 미러(§11).
  //  최종 결과(type=result)도 그 마지막 줄에 온다. exec $SHELL 로 세션 잔존(실패 시 사후 검시).
  //
  // ⚠ 프롬프트는 **stdin 리다이렉션**으로 넣는다(`< prompt.txt`). 종전엔 `-p "$(cat prompt.txt)"` 로 argv 에
  //  펼쳤는데, 리눅스는 인자 하나가 MAX_ARG_STRLEN(32×4096 = 131,072B)을 넘으면 exec 이 E2BIG 으로 죽는다
  //  (실측 2026-07-31: 130,998B exit=0 / 135,000B exit=126 "Argument list too long"). 그 실패는 특히 고약하다 —
  //  claude 가 **실행조차 안 되므로** stream.jsonl 이 0줄이고, 위탁은 exit≠0 으로 실패하며, 배치 롤백 때문에
  //  같은 프롬프트가 영원히 재시도된다(진행 0). 프롬프트에 자료 본문을 싣기 시작하면서(#1289) 현실적 위험이 됐다.
  //  파이프(`cat … | bin`)가 아니라 리다이렉션인 이유: 파이프라인의 $? 는 마지막 명령의 것이라 cat 실패가
  //  통째로 가려진다. `< file` 은 파일이 없으면 셸이 그 자리에서 실패시키고 그 코드가 그대로 exit 에 남는다.
  const f = flags.join(" ");
  const spec = HEADLESS[harnessKey];
  if (!spec) throw new Error(`위탁을 지원하지 않는 하네스입니다: ${harnessKey}`);
  // 우회 조각은 **앞 공백을 여기서 붙인다** — 끄면 빈 문자열이라 이중 공백이 안 생기고,
  //  켜면 종전 스크립트와 바이트 동일하다(위탁의 기존 동작을 한 글자도 안 바꾼다는 것이 이 리팩터의 계약).
  const bypass = opts?.bypassPermissions === false ? "" : ` ${spec.bypassFlag}`;
  // 자격 리스(#4422) — 파일에서 읽어 **이 셸의 env 로만** 올리고, 하네스를 띄우기 전에 지운다. 값은 이 문자열에 없다(이름·경로뿐).
  //  · 읽기 실패(파일 없음) → `&&` 사슬이 끊겨 하네스가 안 뜨고 비0 이 exit 에 남는다(조용한 성공 금지 — #1289). 그 이유는 stderr.log 에.
  //  · 끝나면 한 번 더 지우고(cd 실패 등 사슬이 앞에서 끊긴 경우) env 에서 내린다 — 사후 검시 셸(`exec $SHELL`)에 값이 남지 않게.
  //  ⚠ `$(…)` 는 끝 개행을 떨어뜨린다 — 토큰 값엔 없고, 있었다면 인증을 깨는 쪽이었다.
  const names = opts?.leaseEnv ?? [];
  for (const n of names) if (!LEASE_ENV_NAME.test(n)) throw new Error(`자격 리스 이름이 규칙 밖입니다: ${JSON.stringify(n)}`);
  const tag = opts?.spawnNonce;
  if (tag !== undefined && !SPAWN_NONCE.test(tag)) throw new Error(`자격 리스 spawnNonce 가 규칙 밖입니다: ${JSON.stringify(tag)}`);
  const leaseAt = (n: string): string => taskLeaseFile(taskDir, n, tag);   // 쓰는 쪽(spawnTaskSession)과 **같은 함수** — 둘이 갈리면 모든 위탁이 «cat: 없음» 으로 죽는다
  const load = names.filter((n) => n !== CODEX_LOGIN_LEASE).map((n) => `${n}=$(cat "${leaseAt(n)}" 2> "${taskDir}/stderr.log") && export ${n} && rm -f "${leaseAt(n)}" && `).join("");
  const unload = names.length ? `rm -f ${names.map((n) => `"${leaseAt(n)}"`).join(" ")}; unset ${names.join(" ")}; ` : "";
  const out = ` > "${taskDir}/stream.jsonl" 2> "${taskDir}/stderr.log"`, prompt = `${taskDir}/prompt.txt`, shell = `exec "\${SHELL:-sh}"`;
  //  Codex 의 로그인은 env 로 받지 않는다 — 그 판만의 폴더에 파일로 둔다(codex-run-home.ts).
  if (harnessKey === "codex" && names.includes(CODEX_LOGIN_LEASE)) {
    if (!tag) throw new Error("Codex 로그인을 빌리는 판은 spawnNonce 가 있어야 합니다 — 폴더 이름이 겹친다");
    const h = codexRunHome(leaseAt(CODEX_LOGIN_LEASE), tag);
    return `${h.setup}lv_cut() { ${h.close}; ${unload}exit 129; }; trap lv_cut HUP INT TERM; cd "$LIVELY_TASK_WS" && ${load}${h.open} 2> "${taskDir}/stderr.log" && ${h.env}${spec.run(bin, f + h.flags, prompt, bypass)}${out}; lv_rc=$?; ${h.close} 2>> "${taskDir}/stderr.log"; echo $lv_rc > "${taskDir}/exit"; ${unload}${shell}`;
  }
  return `cd "$LIVELY_TASK_WS" && ${load}${spec.run(bin, f, prompt, bypass)}${out}; echo $? > "${taskDir}/exit"; ${unload}${shell}`;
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
  writeFile(p: string, data: string): Promise<void>;
  rm(p: string): Promise<void>;
  /** 여러 파일을 **한 번에** 읽는다. 없으면 그 키는 null. ⚠ 멤버 경계는 호출마다 프로세스 왕복이고 스케줄러가 틱마다 부른다. */
  readMany(reqs: TaskReadReq[]): Promise<Record<string, TaskRead | null>>;
  exists(paths: string[]): Promise<boolean[]>;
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
  async writeFile(p, data) {
    await fsp.writeFile(p, data, { mode: 0o660 });
    await fsp.chmod(p, SHARED_FILE_MODE).catch(() => { /* best-effort */ });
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
  async exists(paths) {
    return Promise.all(paths.map((p) => fsp.access(p).then(() => true, () => false)));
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
//  sweepStaleLeases 의 멤버 경계판 — localTaskFs 와 **같은 규칙**(task-lease-tag.test 행위 7·8 이 두 구현을 같은 폴더에 대조한다).
//   못 지운 파일의 경고는 여기선 내지 않는다 — 성공 종료면 memberNodeJson 이 stderr 를 버린다.
export const TASK_SWEEP_LEASES_JS =
  "const fs=require('fs'),path=require('path');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{" +
  "const q=JSON.parse(d);const cut=Date.now()-q.olderThanMs;let n=0;let names=[];try{names=fs.readdirSync(q.dir);}catch(e){}" +
  "for(const name of names){if(!name.startsWith('.lease-'))continue;const p=path.join(q.dir,name);" +
  "try{const st=fs.lstatSync(p);if(st.isFile()&&st.mtimeMs<cut){fs.rmSync(p,{force:true});n++;}}catch(e){}}" +
  "process.stdout.write(JSON.stringify(n));});";
export const TASK_EXISTS_JS =
  "const fs=require('fs');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{" +
  "process.stdout.write(JSON.stringify(JSON.parse(d||'[]').map(p=>{try{fs.accessSync(p);return true;}catch(e){return false;}})));});";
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
    writeFile: (p, data) => memberWriteFile(osUser, p, data, SHARED_FILE_MODE),
    rm: (p) => memberRm(osUser, p),
    async readMany(reqs) {
      const raw = await memberNodeJson<Record<string, { size: number; b64: string } | null>>(osUser, TASK_READ_JS, reqs);
      const out: Record<string, TaskRead | null> = {};
      for (const r of reqs) { const v = raw?.[r.key]; out[r.key] = v ? { size: v.size, buf: Buffer.from(v.b64, "base64") } : null; }
      return out;
    },
    exists: (paths) => memberNodeJson<boolean[]>(osUser, TASK_EXISTS_JS, paths),
    sweepStaleLeases: (dir, olderThanMs) => memberNodeJson<number>(osUser, TASK_SWEEP_LEASES_JS, { dir, olderThanMs }),
  };
}

export function taskFsFor(osUser: string | null | undefined): TaskFs {
  return taskFsIsMember(osUser, memberExecConfigured()) ? memberTaskFs(osUser as string) : localTaskFs;
}

// 위탁 작업 폴더(.lively-task/<id>) 준비 — 워커가 결과를 쓸 수 있는 상태로 만든다. 테스트 seam(tasks.test).
//
// ⚠ 이 함수의 존재 이유는 **권한**이다. `mkdir` 의 mode 는 umask 에 깎인다(중앙 박스 umask 022 → 0o770 이 0750).
//  워커는 box_<멤버> uid 로 돌고 이 폴더는 게이트웨이(lively) 소유라, 그룹 쓰기가 빠지면 taskScript 의 리다이렉트가
//  전부 EACCES 로 죽는다:
//   · `> stream.jsonl` 실패 → **claude 가 아예 실행되지 않는다**
//   · `2> stderr.log` 도 같은 폴더 → **그 실패조차 어디에도 안 남는다**
//   · `echo $? > exit` 실패 → 종결 신호가 없어 작업이 **타임아웃(1h)까지 '실행 중'으로 매달린다**(무증상 무한대기)
//  실측(고객사 A 실박스, 2026-07-30): 그 박스의 위탁 태스크 2건 모두 stream.jsonl·exit 부재로 이 상태였다 —
//  헤드리스 위탁이 **한 번도 성공한 적이 없었다**. 크론 요약의 status=ok 는 '접수 성공'이라 실패가 조용히 묻혔다.
//  공유폴더(createProjectFolder)·프로젝트 경로는 이미 같은 이유로 2770 을 별도 chmod 로 보장하는데
//  (project-fs.ts — "chmod 는 umask 에 안 깎이게 별도") 위탁 경로만 그 계약에서 빠져 있었다.
export async function prepareTaskDir(
  baseWs: string, sharedBase: string, taskId: number | string, prompt: string, osUser?: string | null,
): Promise<string> {
  const tfs = taskFsFor(osUser);   // 저장소 분리 배포면 멤버 경계 — 위 TaskFs 머리말
  const taskDir = path.join(baseWs, ".lively-task", String(taskId));
  await tfs.mkdirp(taskDir, sharedBase);
  //  판 안의 첫 명령이 죽어 읽히지 못한 자격 파일을 치운다 — 이름이 spawn 마다 달라 재시도가 덮어쓰지 않는다. 실패해도 진행한다.
  await tfs.sweepStaleLeases(taskDir, LEASE_STALE_MS)
    .catch((e) => console.warn(`[tasks] 오래된 자격 파일 정리 실패(${taskDir}): ${(e as Error)?.message ?? e}`));
  // 재시도(같은 taskId 재큐) 대비 — 이전 시도의 종결 파일이 남아 있으면 즉시 '가짜 완료'로 오감지된다.
  for (const f of ["exit", "stream.jsonl", "stderr.log"]) await tfs.rm(path.join(taskDir, f)).catch(() => { /* noop */ });
  await tfs.writeFile(path.join(taskDir, "prompt.txt"), prompt);
  return taskDir;
}

/**
 * 위탁 판을 띄운다. 실패 오류는 **가려서** 던진다(#4422) — 이 오류 문장은 org_task.last_assign·위탁 응답·크론 요약·게이트웨이 로그·
 *  (노드면) RPC 응답으로 그대로 나간다. 리스 값·레포 자격은 리터럴로, 그 밖은 비밀 모양으로 가린다(task-secrets.ts).
 */
export async function spawnTaskSession(input: RunTaskInput): Promise<RunTaskResult> {
  try {
    return await spawnTaskSessionUnguarded(input);
  } catch (e) {
    const git = input.repoAuth?.secret;
    throw redactTaskError(e, taskSecretValues(input.env, { t: git?.https_token, k: git?.ssh_private_key }));
  }
}

async function spawnTaskSessionUnguarded(input: RunTaskInput): Promise<RunTaskResult> {
  // 루트 축 — 위탁(delegate)은 **공유 루트**다: 결과물이 남고 팀이 본다.
  //  **개인 루트**(<개인 루트>/liv)는 처음 설정 분석(me_welcome_analyze — #6237 에서 걷었다)이 쓰던 자리다. 받는 값으로는 남겨 둔다.
  //  (홈 리브의 대화 턴도 여기였다 — #4032 에서 진짜 세션(org/liv/session.ts)으로 옮겼다. 이 함수의 tmux 는 게이트웨이가 도는
  //   기계의 것이라, 세션을 노드의 세션 컨테이너에 띄우는 매니지드에서는 판이 뜨지 않는다.)
  //  그 외 값은 계속 막는다 — 임의 루트를 여는 순간 이 함수가 범용 실행기가 된다.
  if (input.rootKey !== "shared" && input.rootKey !== "personal") {
    throw new Error(`위탁 워크스페이스 루트는 shared·personal 만 지원합니다: ${input.rootKey}`);
  }
  const harness = HARNESSES.find((h) => h.key === input.harness);
  // #1710 — 위탁 가능 여부는 '헤드리스 규약을 아는가'(HEADLESS 표)로 판정한다. 종전엔 `!== "claude"` 로 잠겨 있어,
  //  세션은 네 하네스로 열리는데 **위탁만 claude 전용**이었다. 표에 없는 하네스는 규약을 실측하지 않은 것이므로
  //  추측해서 열지 않는다 — 무엇을 지원하는지 이름으로 알려준다.
  const spec = harness ? HEADLESS[harness.key] : undefined;
  if (!harness || !spec) {
    throw new Error(`위탁을 지원하지 않는 하네스입니다: ${input.harness}(지원: ${Object.keys(HEADLESS).join(", ")})`);
  }
  // ⚠ 프롬프트가 argv 로 가는 하네스(agy 등)는 exec 인자 상한에 걸린다. 그 실패는 **하네스가 실행조차 안 되는**
  //  형태라 조용하다(stream 0줄 → 배치가 같은 프롬프트를 영원히 재시도). 접수 시점에 재서 미리 거절한다.
  if (spec.promptViaArgv) {
    const bytes = Buffer.byteLength(input.prompt ?? "", "utf8");
    if (bytes > ARGV_PROMPT_MAX) {
      throw new Error(`프롬프트가 ${harness.label} 위탁 상한을 넘습니다(${bytes.toLocaleString()}B > ${ARGV_PROMPT_MAX.toLocaleString()}B) — 이 하네스는 프롬프트를 실행 인자로만 받습니다(stdin 미지원). 프롬프트를 줄이거나 claude·codex 로 위탁하세요.`);
    }
  }
  //  #6302 — codex 의 시스템 프롬프트도 실행 인자 하나로 간다(codexDeveloperInstructions). 같은 규율로 판·폴더를 만들기 **전에** 재서 던진다.
  const codexSystem = harness.key === "codex" && input.systemPrompt ? codexDeveloperInstructions(input.systemPrompt) : null;
  const user = input.user;
  const id = `${sessionPrefix(user)}${crypto.randomBytes(4).toString("hex")}`; // box-<slug>-hex — 세션 목록/가시성 규칙에 그대로 편입
  // 격리 게이트 — createSession 과 동일 seam(#524): Linux+인프라면 box_ 유저로 drop, 아니면 null(비격리 폴백).
  const osUser = await ensureMemberOsUser(user).catch(() => null);
  const sub = (input.subpath || "").trim() || `delegated/task-${input.taskId}`;
  const { base: sharedBase, abs: baseWs } = await resolveRootPath(user, input.rootKey, sub, osUser ?? null);
  // #4687 — 위탁 워커도 작업 폴더 아래를 보는 셸이다. createSession 을 안 타는 «두 번째 문»이라 같은 작업 폴더 판정을 여기서 건다.
  //  레포 준비·작업 폴더 만들기 **전**에 본다. 게이트웨이 능력이라 노드에는 등록이 없어 건너뛴다(노드 위탁의 subpath 는 그 컴퓨터 경로).
  const assertCwdVisible = gatewayCapability("assertSessionCwdVisible");
  if (assertCwdVisible) await assertCwdVisible(user, input.rootKey, sub);
  // 레포 지정(#458 재사용) — 공유 base clone→worktree 자동 provision, 워커 cwd=worktree. .lively-task 는 worktree 밖(baseWs)에
  //  둬 레포를 오염시키지 않는다(untracked). 미지정이면 빈 워크스페이스(cwd=baseWs, 프롬프트가 알아서 준비).
  let workspace = baseWs;
  if (input.repo) {
    // 레포 준비는 **위탁 전용 경로**다(리브 계열 턴은 레포를 안 쓴다). 그쪽 id 는 org_task 의 숫자라
    //  여기서 그 계약을 명시적으로 지킨다 — 문자열 id 가 흘러들면 조용히 NaN 폴더가 생기는 대신 여기서 멈춘다.
    const numericTaskId = Number(input.taskId);
    if (!Number.isInteger(numericTaskId)) {
      throw new Error(`레포를 준비하는 작업은 숫자 taskId 가 필요합니다(위탁 전용): ${input.taskId}`);
    }
    workspace = await provisionTaskRepo(
      baseWs, numericTaskId, String(input.repo), input.gitRef ?? null, (user.userId || user.email || null),
      input.repoAuth,   // 노드 실행이면 게이트웨이가 실어 보낸 주입(없으면 중앙 실행 → DB 직접 읽기)
    );
  }
  const taskDir = await prepareTaskDir(baseWs, sharedBase, input.taskId, input.prompt, osUser);

  // 플래그 화이트리스트(--model/--effort, 카탈로그 choices 만) — createSession 과 동일 원칙. **그 하네스의 표**로
  //  검사하고(#1710), 그 하네스의 argv 문법으로 옮긴다(codex 의 --effort → --config, harnessFlagArgs 주석 참조).
  const flags = harnessFlagArgs(harness.key, input.flags);
  // 화이트리스트 밖 인자(리브 전용). ⚠ 리브의 거부 목록은 **가변인자**(<tools...>)라 뒤에 오는 첫 `--플래그`
  //  에서 끊긴다 — 목록이 배열 끝에 오면 taskScript 가 뒤에 붙이는 --output-format 까지 도구 이름으로 먹혀
  //  **안전선이 조용히 반쪽이 된다**(그래도 실행은 되고 답도 나온다 = 무증상). 그래서 livTurnArgs 가 거부 목록
  //  **다음에** --session-id/--resume 를 두어 그 자리에서 끊고, 그 순서를 liv-turn.test 가 고정한다.
  if (input.extraFlags?.length) flags.push(...input.extraFlags);
  // 시스템 프롬프트 조각(#1757) — 파일로 두고 경로만 인자에. extraFlags **뒤**에 둔다(리브 거부 목록의 가변인자를
  //  --session-id/--resume 가 이미 끊은 뒤라 안전). 파일 권한은 prompt.txt 와 같다(워커 uid 가 읽어야 한다).
  if (input.systemPrompt) {
    if (harness.key === "claude") {
      const sp = path.join(taskDir, "system.md");
      await taskFsFor(osUser).writeFile(sp, input.systemPrompt);
      flags.push("--append-system-prompt-file", `"${sp}"`);
    } else if (codexSystem) {
      // #6302 codex — `-c developer_instructions=<TOML>`(claude 의 덧붙이기와 같은 뜻 — codexDeveloperInstructions 머리말).
      //  본문은 tmux 명령줄에 싣지 않는다: tmux 는 명령 전체가 16KB(MAX_IMSGSIZE) 남짓을 넘으면 «command too long» 으로 판을 못 띄운다
      //  (실측 tmux 3.6a: 15,000B 성공 · 17,000B 거절). claude 처럼 작업 폴더의 파일로 두고, 판 안 셸이 읽어 인자 하나로 넘긴다
      //  (큰따옴표 안 명령치환 — 단어분할·글롭·$·` 재해석 없음. 자격 리스의 `$(cat …)` 와 같은 자리).
      //  ★ 파일엔 `developer_instructions=…` **한 덩이 통째**를 둔다. 못 읽으면 `-c ""` 가 되고 codex 는 «Invalid override (missing '=')»
      //   로 **뜨지 않는다**(exit 1). 값만 두면 `-c developer_instructions=` 가 되어 빈 지시로 **조용히 돈다**(둘 다 실측 0.172.0).
      const sp = path.join(taskDir, "system.toml");
      await taskFsFor(osUser).writeFile(sp, codexSystem);
      flags.push("-c", `"$(cat "${sp}")"`);
    } else {
      // 다른 하네스의 대응 플래그는 실측하지 않았다 — 추측해 넣지 않되 **조용히 버리지도 않는다**(#1884). 이 파일엔
      //  logger 가 없다(노드 번들 공용) — console 로 남겨 stderr 에서 보이게 한다.
      console.warn(`[tasks] systemPrompt 은 claude·codex 만 지원 — ${harness.key} 에선 무시됨(task ${input.taskId})`);
    }
  }

  const args = ["new-session", "-d", "-s", id];
  args.push("-e", `LANG=${PANE_LOCALE}`, "-e", `LC_CTYPE=${PANE_LOCALE}`, "-e", `LC_ALL=${PANE_LOCALE}`);
  args.push("-e", `LIVELY_TASK_WS=${workspace}`, "-e", `LIVELY_TASK_ID=${input.taskId}`);
  // #2162 — 위탁 워커는 `createSession` 을 안 타는 **두 번째 문**이라, 종류를 여기서 직접 싣는다.
  //  이 한 줄이 없으면 훅이 다시 `LIVELY_TASK_WS`(작업 폴더라는 제 뜻이 따로 있는 값)를 스니핑해야 한다.
  args.push("-e", `${SESSION_KIND_ENV}=task`);
  // #1291 v2 — 위탁 세션도 세션 신원과 기록 범위를 갖는다. 지금까지 LIVELY_SESSION_ID 조차 안 실어
  //  이 경로의 AI 는 **항상 전체 공개로** 기록했다(잠긴 프로젝트를 위탁해도 마찬가지였다).
  //  세션 id 를 실어야 게이트웨이가 캡을 조회할 수 있고, 캡은 tmux 옵션(아래)이 권위다.
  args.push("-e", `LIVELY_SESSION_ID=${id}`);
  // #4012 T5 — 이 판이 붙을 게이트웨이·워크스페이스. 안 실으면 판이 `~/.lively/gateway-url` 을 읽어 남의 워크스페이스에 붙는다.
  args.push(...taskGatewayEnvArgs(input.gatewayUrl, input.tenantSlug));
  args.push(...sessionMaxFileEnvArgs(input.maxFileGb));
  // 자격 리스(§8-3) — setup-token 등. 리스가 없으면 노드 로컬 프로필/자격 폴백(중앙=box_ 홈, 멤버 PC=본인 ~/.claude).
  //  ★ 값은 **명령줄에 싣지 않는다**(#4422). 종전엔 `-e K=V` 로 펼쳤고, 그래서 ① 판 생성이 실패하면 execFile 오류 문장
  //   ("Command failed: <argv 전체>")에 토큰이 통째로 실려 last_assign·위탁 응답·게이트웨이 로그로 샜다(2026-09-22 윈도우 노드
  //   psmux 실측 — delegate_status 로 읽혔다) ② 성공해도 그 컴퓨터의 프로세스 목록에 보였다.
  //   이제 작업 폴더의 0600 자격 파일(워커 uid 소유)로 두고, 워커 스크립트가 읽어 하네스 env 로 올린 뒤 곧바로 지운다(taskScript).
  //   샌드박스 판(sandbox-task.ts)의 $CREDENTIALS_DIRECTORY 와 같은 원칙이다. 이름은 스크립트에 박히므로 규칙 밖이면 버린다.
  //  ⓘ 값이 env 로 sudo 를 건너지 않으므로 격리 박스의 sudoers env_keep(session-env-contract «자격 리스»)에 더는 기대지 않는다 —
  //   워커 uid 안에서 읽는다. 그 선언을 거두는 건 sudoers 재생성이 따르는 별건이라 여기서 건드리지 않는다(남아 있어도 무해).
  const lease = Object.entries(input.env ?? {}).filter((kv): kv is [string, string] => LEASE_ENV_NAME.test(kv[0]) && typeof kv[1] === "string");
  const spawnNonce = crypto.randomBytes(8).toString("hex");
  const selected = harness.key === "codex" ? nodeCodexBin() : harness.bin;
  const executable = selected === harness.bin ? harness.bin : "'" + selected.replaceAll("'", "'\"'\"'") + "'";
  const script = taskScript(harness.key, executable, flags, taskDir, { bypassPermissions: input.bypassPermissions, leaseEnv: lease.map(([k]) => k), spawnNonce });
  if (osUser) {
    args.push(...wrapAsMember(osUser, ["sh", "-lc", script], workspace, input.freezableScope ? SCOPE_WITHOUT_CAPS : undefined));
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
      if (profileDir && !(input.env && input.env.CLAUDE_CODE_OAUTH_TOKEN)) args.push("-e", `CLAUDE_CONFIG_DIR=${profileDir}`);
    }
    args.push("-c", workspace, "sh", "-lc", script);
  }
  //  자격 파일은 **판을 띄우기 직전에** 쓴다 — 그 앞 단계(프로필 준비 등)가 실패해도 파일이 남지 않게. 스폰이 실패로 끝나면
  //   (판 생성이든 그 뒤 set-option 이든) 아래 catch 가 지운다 — 스크립트가 못 돈 판의 파일은 아무도 안 지운다.
  //  ⚠ 스폰은 성공했는데 판 안의 첫 명령(sudo·중계)이 죽으면 스크립트가 못 돌아 파일이 남는다 — 워커 uid 0600 이라 그 멤버만 읽고,
  //   이름이 spawn 마다 달라 재시도가 덮어쓰지 않으므로 다음 prepareTaskDir 가 오래된 것을 치운다(sweepStaleLeases).
  const leaseFiles: string[] = [];
  try {
    for (const [k, v] of lease) { const p = taskLeaseFile(taskDir, k, spawnNonce); leaseFiles.push(p); await writeTaskSecret(p, v, osUser); }
    await tmux(args);
    const ownerId = user.userId || user.email || "";
    await tmux(["set-option", "-t", id, "@box_owner", ownerId]);
    await tmux(["set-option", "-t", id, "@box_kind", "task"]);   // #2162 — 세션 목록·화면이 «배치»를 알아본다
    await tmux(["set-option", "-t", id, "@box_label", input.label?.trim() || `위탁 #${input.taskId}`]);
    await tmux(["set-option", "-t", id, "@box_harness", harness.key]);
    await tmux(["set-option", "-t", id, "@box_dir", workspace]);
    await tmux(["set-option", "-t", id, "@box_auto", "1"]);
    await tmux(["set-option", "-t", id, "@box_task", String(input.taskId)]);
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
    await removeTaskSecrets(leaseFiles, osUser);
    throw e;
  }
  return { sessionId: id, taskDir, workspace };
}

// ── 노드 작업 판(#6097) — 등록 작업을 tmux 판으로 띄운다. 위탁 판(spawnTaskSession)과 같은 종결 계약(exit 파일 · stream.jsonl ·
//  trackedTasks → taskdone)을 탄다. 하네스·프롬프트·레포·자격 리스가 없고, 명령은 kit 러너 `lively node-action <key>` 다.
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
export interface TaskOutcome { taskId: number; ok: boolean; exit: number | null; summary?: string; error?: string; metrics?: RunMetrics | null; /** 하네스가 말한 실패의 까닭(extractFailure). 중앙 샌드박스의 판만 싣는다. */ failure?: string }

export const SUMMARY_CAP = 8 * 1024;

// 진행 스트림에서 최종 텍스트를 뽑는다 — **하네스별 스키마**(HEADLESS.extract)로(#1710).
//  종전엔 claude 의 `type=result` 하나만 알아서, 다른 하네스로 돌린 위탁은 요약이 통째로 빈 값이 됐다.
//  못 찾으면 마지막 비어있지 않은 줄(진행 중 크래시 등) — 요약 목적이라 근사로 충분.
export function extractResult(streamJsonl: string, harnessKey?: string): string {
  //  #6097 노드 작업(harness "action")은 표에 없어 claude 규칙으로 읽힌다 — 러너의 마지막 `{"type":"result",…}` 줄엔 문자열 result 칸이
  //   없으므로 그 줄 JSON 전체가 요약이 된다(수치만 — markFinished 가 nodeActionFeedback 으로 읽는다). node-action.test [X1~X4] 가 지킨다.
  const spec = HEADLESS[harnessKey || "claude"] ?? HEADLESS.claude;
  const got = spec.extract(streamJsonl);
  if (got) return got;
  const lines = streamJsonl.split("\n").filter((l) => l.trim());
  return lines.length ? lines[lines.length - 1] : "";
}
/** 하네스가 말한 실패의 까닭(한도 초과 · 로그인 거절 …). 따로 적지 않는 하네스면 빈 글. 요약과 오류에 섞지 않는다 — 두 글은 업무를 끄는 자격 실패 판정이 읽는다(#6745). */
export function extractFailure(streamJsonl: string, harnessKey?: string): string {
  return (HEADLESS[harnessKey || "claude"]?.failure?.(streamJsonl) ?? "").slice(0, 1000);
}

/**
 * 끝난 판의 스트림에서 대화의 번호와, 하네스가 실패로 끝내며 한 말(#6830). head = 앞부분(두 하네스 모두 첫 줄에 번호를 적는다) · tail = 끝부분.
 *  번호는 없거나 파일 이름으로 쓸 수 없는 꼴이면 null 이다 — 그대로 명령에 들어가는 글이 된다. 말이 없으면 빈 글이다(강제로 끝난 판).
 */
export function readTrace(ends: { head: string; tail: string }, harnessKey: string): { conversation: string | null; stop: string } {
  const spec = HEADLESS[harnessKey]?.trace;
  const first = (text: string, pick: (ev: Record<string, unknown>) => string | null): string | null => lastMatch(text.split("\n").reverse().join("\n"), pick) || null;
  return {
    conversation: spec ? first(ends.head, (ev) => { const id = spec.conversation(ev); return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(id) ? id : null; }) : null,
    stop: (spec ? lastMatch(ends.tail, (ev) => { const v = spec.stop(ev); return typeof v === "string" && v.trim() ? v.trim() : null; }) : "").slice(0, 1000),
  };
}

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
export const TAIL_CHUNK = 256 * 1024;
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

/**
 * 끝난 판의 스트림에서 앞부분과 끝부분(#6830) — 끝에는 하네스가 말한 까닭이, 앞에는 대화의 번호가 있다. read = 그 판이 돈 자리의 tailTask.
 *  새 연산을 두지 않고 있는 것만 쓴다 — 옛 컴퓨터에서도 읽힌다. 파일보다 뒤를 물으면 끝의 자리를 준다.
 */
export async function streamEnds(read: (from: number) => Promise<TailResult>, tailBytes = 64 * 1024): Promise<{ head: string; tail: string }> {
  const first = await read(0);
  if (first.next < TAIL_CHUNK - 4) return { head: first.chunk, tail: first.chunk };   // 한 번에 다 읽었다(-4 = 잘린 글자를 뺀 몫)
  const end = (await read(Number.MAX_SAFE_INTEGER)).next;
  return { head: first.chunk, tail: end > first.next ? (await read(Math.max(first.next, end - tailBytes))).chunk : first.chunk };
}

/** 작업 폴더의 작은 파일 하나(턴의 `session` 표지 등). 없거나 못 읽으면 null. */
export async function readTaskText(taskDir: string, name: string, osUser?: string | null, max = 4096): Promise<string | null> {
  try {
    const g = await taskFsFor(osUser).readMany([{ key: "f", path: path.join(taskDir, name), max }]);
    return g.f ? g.f.buf.toString("utf8") : null;
  } catch { return null; }
}

/** 작업 폴더에 작은 표지 파일을 쓴다(턴의 `session` 등) — 읽기(readTaskText)와 **같은 경계**로. */
export async function writeTaskText(taskDir: string, name: string, data: string, osUser?: string | null): Promise<void> {
  await taskFsFor(osUser).writeFile(path.join(taskDir, name), data);
}

/** 그 작업이 끝났나 — null = 폴더가 없다(관측 불가) · false = 실행 중 · true = exit 파일이 있다. */
export async function taskDirDone(taskDir: string, osUser?: string | null): Promise<boolean | null> {
  const [dirOk, exitOk] = await taskFsFor(osUser).exists([taskDir, path.join(taskDir, "exit")]).catch(() => [false, false]);
  if (!dirOk) return null;
  return exitOk;
}

// 세션 강제 종료(수집 후 정리·타임아웃·취소). 없는 세션은 무시.
export async function killTaskSession(sessionId: string): Promise<void> {
  try { await tmux(["kill-session", "-t", sessionId]); } catch { /* 이미 없음 */ }
}
